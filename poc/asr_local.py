"""On-device transcription using the desktop app's installed ONNX models."""

from __future__ import annotations

import json
import os
import threading
import wave
from functools import lru_cache
from pathlib import Path

import numpy as np

from audio_constants import SAMPLE_RATE
from base import ASRBase


MODELS = json.loads(Path(__file__).with_name("local_asr_models.json").read_text(encoding="utf-8"))

# 保留已从清单退场的旧模型定义，仅用于兼容用户升级前已在本地磁盘安装的目录。
_LEGACY_MODELS = {
    "zipformer-zh-14m": {
        "id": "zipformer-zh-14m",
        "arch": "transducer_online",
        "label": "Zipformer 14M INT8（旧版）",
        "description": "旧版中文流式模型（兼容已安装文件）",
        "repo": "csukuangfj/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23",
        "revision": "204ad334e2e683fd295359930cc16fc0432a23ac",
        "files": [
            {"path": "decoder-epoch-99-avg-1.int8.onnx", "size": 1888682},
            {"path": "encoder-epoch-99-avg-1.int8.onnx", "size": 21621684},
            {"path": "joiner-epoch-99-avg-1.int8.onnx", "size": 1795562},
            {"path": "tokens.txt", "size": 48697},
        ],
    },
}

_ONLINE_ARCHES = ("paraformer_online", "transducer_online")


def _model_arch(model: dict) -> str:
    arch = str(model.get("arch") or "").strip()
    if arch:
        return arch
    if model.get("id") == "zipformer-zh-14m":
        return "transducer_online"
    return "qwen3_asr"


def _find_manifest_file(files: tuple[str, ...], *, prefix: str = "", exact: str = "", default: str = "") -> str:
    if exact:
        for path in files:
            if path == exact or path.endswith(f"/{exact}"):
                return path
    if prefix:
        for path in files:
            name = path.rsplit("/", 1)[-1]
            if name.startswith(prefix) and name.endswith(".onnx"):
                return path
    return default


def local_model_status(model_id=None):
    target_id = (str(model_id).strip() if model_id is not None else "") or MODELS[0]["id"]
    model = next((item for item in MODELS if item["id"] == target_id), None)
    if model is None:
        model = _LEGACY_MODELS.get(target_id)
    if model is None:
        raise ValueError("本地转写模型无效")
    user_data = os.environ.get("MEETING_COPILOT_USER_DATA") or (
        Path(os.environ.get("APPDATA", Path.home())) / "meeting-copilot-desktop"
    )
    directory = Path(user_data) / "local-asr-models" / model["id"]
    try:
        ready = (directory / ".revision").read_text(encoding="utf-8") == model["revision"] and all(
            (directory / file["path"]).stat().st_size == file["size"] for file in model["files"]
        )
    except (OSError, ValueError):
        ready = False
    return model, directory, ready


@lru_cache(maxsize=2)
def _load_recognizer(arch, directory, file_paths):
    import sherpa_onnx as so

    if arch == "paraformer_online":
        tokens = _find_manifest_file(file_paths, exact="tokens.txt", default="tokens.txt")
        encoder = _find_manifest_file(file_paths, prefix="encoder", default="encoder.int8.onnx")
        decoder = _find_manifest_file(file_paths, prefix="decoder", default="decoder.int8.onnx")
        recognizer = so.OnlineRecognizer.from_paraformer(
            tokens=str(directory / tokens),
            encoder=str(directory / encoder),
            decoder=str(directory / decoder),
            num_threads=2,
            enable_endpoint_detection=True,
            rule2_min_trailing_silence=0.85,
            rule3_min_utterance_length=15.0,
        )
    elif arch == "transducer_online":
        tokens = _find_manifest_file(file_paths, exact="tokens.txt", default="tokens.txt")
        encoder = _find_manifest_file(file_paths, prefix="encoder", default="encoder-epoch-99-avg-1.int8.onnx")
        decoder = _find_manifest_file(file_paths, prefix="decoder", default="decoder-epoch-99-avg-1.int8.onnx")
        joiner = _find_manifest_file(file_paths, prefix="joiner", default="joiner-epoch-99-avg-1.int8.onnx")
        recognizer = so.OnlineRecognizer.from_transducer(
            tokens=str(directory / tokens),
            encoder=str(directory / encoder),
            decoder=str(directory / decoder),
            joiner=str(directory / joiner),
            num_threads=2,
            enable_endpoint_detection=True,
            rule2_min_trailing_silence=0.85,
            rule3_min_utterance_length=15.0,
        )
    elif arch == "qwen3_asr":
        conv_frontend = _find_manifest_file(file_paths, prefix="conv_frontend", default="conv_frontend.onnx")
        encoder = _find_manifest_file(file_paths, prefix="encoder", default="encoder.int8.onnx")
        decoder = _find_manifest_file(file_paths, prefix="decoder", default="decoder.int8.onnx")
        recognizer = so.OfflineRecognizer.from_qwen3_asr(
            conv_frontend=str(directory / conv_frontend),
            encoder=str(directory / encoder),
            decoder=str(directory / decoder),
            tokenizer=str(directory / "tokenizer"),
            num_threads=4,
            max_new_tokens=256,
        )
    else:
        raise ValueError(f"不支持的本地转写模型架构：{arch}")
    # 线上会议两个声道各自维护流状态，共享模型权重。
    return recognizer, threading.Lock()


class LocalASR(ASRBase):
    def __init__(self, model=None, sample_rate=SAMPLE_RATE):
        if sample_rate != SAMPLE_RATE:
            raise ValueError("本地转写需要 16 kHz 单声道音频")
        model_meta, directory, ready = local_model_status(model)
        if not ready:
            raise ValueError(f"请在「设置 → 实时转写」安装 {model_meta['label']}")
        self.name = model_meta["label"]
        self.model = model_meta["id"]
        self._arch = _model_arch(model_meta)
        self._is_online = self._arch in _ONLINE_ARCHES
        self._rate = sample_rate
        file_paths = tuple(entry["path"] for entry in model_meta["files"])
        self._recognizer, self._decode_lock = _load_recognizer(
            self._arch, directory, file_paths
        )
        self._lock = threading.Lock()
        self._on_result = None

    def check_connection(self):
        # 建立推理会话并解码一小段静音，不使用麦克风。
        samples = np.zeros(self._rate, dtype=np.float32)
        with self._decode_lock:
            stream = self._recognizer.create_stream()
            stream.accept_waveform(self._rate, samples)
            if self._is_online:
                stream.input_finished()
                while self._recognizer.is_ready(stream):
                    self._recognizer.decode_stream(stream)
            else:
                self._recognizer.decode_stream(stream)

    def start(self, on_result):
        from speaker_me import DEFAULT_VAD_MODEL, _make_vad

        with self._lock:
            self._samples = 0
            self._segment_start = 0.0
            self._draft = ""
            if self._is_online:
                self._stream = self._recognizer.create_stream()
            else:
                self._vad, self._window = _make_vad(
                    DEFAULT_VAD_MODEL, min_silence_duration=0.55, max_speech_duration=12.0,
                )
                self._buffer = np.empty(0, dtype=np.float32)
            self._on_result = on_result

    def send(self, pcm_bytes):
        from speaker_me import pcm16_to_float32

        with self._lock:
            if self._on_result is None:
                return
            samples = pcm16_to_float32(pcm_bytes)
            self._samples += len(samples)
            if self._is_online:
                self._stream.accept_waveform(self._rate, samples)
                self._decode_online()
                return
            self._buffer = np.concatenate((self._buffer, samples))
            while len(self._buffer) >= self._window:
                self._vad.accept_waveform(self._buffer[:self._window])
                self._buffer = self._buffer[self._window:]
                self._decode_vad()

    def _decode_online(self, finished=False):
        recognizer, stream = self._recognizer, self._stream
        with self._decode_lock:
            decoded = False
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)
                decoded = True
            if not (decoded or finished):
                return
            final = finished or recognizer.is_endpoint(stream)
            result = recognizer.get_result_all(stream)
            if final and not finished:
                recognizer.reset(stream)
        text = result.text.strip()
        if not text:
            if final:
                self._segment_start = self._samples / self._rate
            return
        if final or text != self._draft:
            # Sherpa 的 token 时间相对于当前句，start_time 才是持续录音的时钟；
            # Paraformer 流式不提供词级 timestamps，缺失时以段起点与当前采样数兜底。
            timestamps = getattr(result, "timestamps", None) or []
            start_time = float(getattr(result, "start_time", 0.0) or 0.0)
            begin = start_time + (timestamps[0] if timestamps else 0.0)
            if begin <= 0.0 and self._segment_start > 0.0:
                begin = self._segment_start
            end = (
                start_time + timestamps[-1] + 0.16
                if final and timestamps else self._samples / self._rate
            )
            self._emit(text, final, begin, end)
        if final:
            self._segment_start = self._samples / self._rate
        self._draft = "" if final else text

    def _decode_vad(self):
        while not self._vad.empty():
            region = self._vad.front
            samples = np.array(region.samples, dtype=np.float32)
            start = region.start
            self._vad.pop()
            with self._decode_lock:
                stream = self._recognizer.create_stream()
                stream.accept_waveform(self._rate, samples)
                self._recognizer.decode_stream(stream)
                text = stream.result.text.strip()
            if text:
                self._emit(text, True, start / self._rate, (start + len(samples)) / self._rate)

    def _emit(self, text, final, begin, end):
        end_ms = round(min(end, self._samples / self._rate) * 1000)
        self._on_result(text=text, speaker=None, is_final=final,
                        begin_ms=max(0, min(round(begin * 1000), end_ms)), end_ms=end_ms)

    def stop(self):
        with self._lock:
            if self._on_result is None:
                return
            try:
                if self._is_online:
                    # Streaming Paraformer 需要较长尾部静音冲出右侧感受野的尾字
                    pad_samples = self._rate if self._arch == "paraformer_online" else self._rate // 2
                    self._stream.accept_waveform(self._rate, np.zeros(pad_samples, dtype=np.float32))
                    self._stream.input_finished()
                    self._decode_online(finished=True)
                else:
                    if len(self._buffer):
                        self._vad.accept_waveform(np.pad(self._buffer, (0, self._window - len(self._buffer))))
                    self._vad.flush()
                    self._decode_vad()
            finally:
                self._on_result = None


def transcribe_recording(model_id, filename, started_at, *, microphone=True, speaker_id=None):
    """Read the saved PCM at its own pace and retain its sample timestamps."""
    from audio_dsp import AudioPreprocessor

    rows = []
    preprocessing = AudioPreprocessor(enable_agc=microphone)
    label = "我" if speaker_id == "me" else "未知说话人"

    def collect(text, is_final, begin_ms, end_ms, **_):
        if is_final and end_ms > begin_ms:
            rows.append({
                "id": f"post-{speaker_id or 'mixed'}-{len(rows) + 1}",
                "text": text,
                "speaker": label,
                "speakerId": speaker_id,
                "isFinal": True,
                "at": started_at + end_ms,
                "audioStartMs": begin_ms,
                "audioEndMs": end_ms,
            })

    with wave.open(str(filename), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (SAMPLE_RATE, 1, 2):
            raise ValueError("会后转写需要 16 kHz 单声道 PCM16 录音")
        asr = LocalASR(model=model_id)
        asr.start(collect)
        while chunk := wav.readframes(640):
            asr.send(preprocessing.process_pcm(chunk))
        asr.stop()
    return rows
