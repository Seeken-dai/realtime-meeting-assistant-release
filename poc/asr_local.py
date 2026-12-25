"""On-device transcription using the desktop app's installed ONNX models."""

from __future__ import annotations

import json
import os
import threading
import wave
from functools import lru_cache
from pathlib import Path

import numpy as np

from base import ASRBase


MODELS = json.loads(Path(__file__).with_name("local_asr_models.json").read_text(encoding="utf-8"))


def local_model_status(model_id=None):
    model = next((item for item in MODELS if item["id"] == (model_id or MODELS[0]["id"])), None)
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
def _load_recognizer(model_id, directory):
    import sherpa_onnx as so

    if model_id == "zipformer-zh-14m":
        recognizer = so.OnlineRecognizer.from_transducer(
            tokens=str(directory / "tokens.txt"),
            encoder=str(directory / "encoder-epoch-99-avg-1.int8.onnx"),
            decoder=str(directory / "decoder-epoch-99-avg-1.int8.onnx"),
            joiner=str(directory / "joiner-epoch-99-avg-1.int8.onnx"),
            num_threads=2,
            enable_endpoint_detection=True,
            rule2_min_trailing_silence=0.85,
            rule3_min_utterance_length=15.0,
        )
    else:
        recognizer = so.OfflineRecognizer.from_qwen3_asr(
            conv_frontend=str(directory / "conv_frontend.onnx"),
            encoder=str(directory / "encoder.int8.onnx"),
            decoder=str(directory / "decoder.int8.onnx"),
            tokenizer=str(directory / "tokenizer"),
            num_threads=4,
            max_new_tokens=256,
        )
    # 线上会议两个声道各自维护流状态，共享模型权重。
    return recognizer, threading.Lock()


class LocalASR(ASRBase):
    def __init__(self, model=None, sample_rate=16000):
        from speaker_me import SAMPLE_RATE

        if sample_rate != SAMPLE_RATE:
            raise ValueError("本地转写需要 16 kHz 单声道音频")
        model, directory, ready = local_model_status(model)
        if not ready:
            raise ValueError(f"请在「设置 → 实时转写」安装 {model['label']}")
        self.name = model["label"]
        self.model = model["id"]
        self._rate = sample_rate
        self._zipformer = self.model == "zipformer-zh-14m"
        self._recognizer, self._decode_lock = _load_recognizer(self.model, directory)
        self._lock = threading.Lock()
        self._on_result = None

    def check_connection(self):
        # 建立推理会话并解码一小段静音，不使用麦克风。
        samples = np.zeros(self._rate, dtype=np.float32)
        with self._decode_lock:
            stream = self._recognizer.create_stream()
            stream.accept_waveform(self._rate, samples)
            if self._zipformer:
                stream.input_finished()
                while self._recognizer.is_ready(stream):
                    self._recognizer.decode_stream(stream)
            else:
                self._recognizer.decode_stream(stream)

    def start(self, on_result):
        from speaker_me import DEFAULT_VAD_MODEL, _make_vad

        with self._lock:
            self._samples = 0
            self._draft = ""
            if self._zipformer:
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
            if self._zipformer:
                self._stream.accept_waveform(self._rate, samples)
                self._decode_zip()
                return
            self._buffer = np.concatenate((self._buffer, samples))
            while len(self._buffer) >= self._window:
                self._vad.accept_waveform(self._buffer[:self._window])
                self._buffer = self._buffer[self._window:]
                self._decode_vad()

    def _decode_zip(self, finished=False):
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
            return
        if final or text != self._draft:
            # Sherpa 的 token 时间相对于当前句，start_time 才是持续录音的时钟。
            begin = result.start_time + (result.timestamps[0] if result.timestamps else 0)
            end = (
                result.start_time + result.timestamps[-1] + 0.16
                if final and result.timestamps else self._samples / self._rate
            )
            self._emit(text, final, begin, end)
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
                if self._zipformer:
                    self._stream.accept_waveform(self._rate, np.zeros(self._rate // 2, dtype=np.float32))
                    self._stream.input_finished()
                    self._decode_zip(finished=True)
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
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (16000, 1, 2):
            raise ValueError("会后转写需要 16 kHz 单声道 PCM16 录音")
        asr = LocalASR(model=model_id)
        asr.start(collect)
        while chunk := wav.readframes(640):
            asr.send(preprocessing.process_pcm(chunk))
        asr.stop()
    return rows
