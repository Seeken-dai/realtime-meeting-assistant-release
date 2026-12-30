"""Post-meeting ASR & local manifest dispatch tests (offline, no downloads)."""

import json
import sys
import tempfile
import types
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np

import asr_local
from asr_local import LocalASR, MODELS, _load_recognizer, local_model_status, transcribe_recording


class FakeAsr:
    def __init__(self, model):
        assert model == "chosen-model"
        self.frames = []

    def start(self, emit):
        self.emit = emit

    def send(self, pcm):
        self.frames.append(pcm)
        self.emit(text="草稿", is_final=False, begin_ms=0, end_ms=40)

    def stop(self):
        assert [len(chunk) for chunk in self.frames] == [1280, 1280, 320]
        assert max(np.frombuffer(self.frames[0], dtype="<i2")) > 500
        self.emit(text="最后一句", is_final=True, begin_ms=10, end_ms=90)


def test_local_manifest_schema_and_arch_dispatch():
    assert [m["id"] for m in MODELS] == [
        "qwen3-asr-0.6b-int8",
        "paraformer-bilingual-zh-en-int8",
    ]
    for entry in MODELS:
        assert entry["arch"] in ("qwen3_asr", "paraformer_online", "transducer_online")
        assert "https://huggingface.co" in entry["mirrors"]
        assert "https://hf-mirror.com" in entry["mirrors"]
        assert entry["files"]
        for file_entry in entry["files"]:
            assert len(file_entry["sha256"]) == 64 and file_entry["size"] > 0

    calls = []

    class FakeOnline:
        @classmethod
        def from_paraformer(cls, **kwargs):
            calls.append(("paraformer_online", kwargs))
            return "paraformer-recognizer"

        @classmethod
        def from_transducer(cls, **kwargs):
            calls.append(("transducer_online", kwargs))
            return "transducer-recognizer"

    class FakeOffline:
        @classmethod
        def from_qwen3_asr(cls, **kwargs):
            calls.append(("qwen3_asr", kwargs))
            return "qwen3-recognizer"

    fake_so = types.SimpleNamespace(OnlineRecognizer=FakeOnline, OfflineRecognizer=FakeOffline)
    _load_recognizer.cache_clear()
    with patch.dict(sys.modules, {"sherpa_onnx": fake_so}):
        rec1, _ = _load_recognizer(
            "paraformer_online",
            Path("/models/para"),
            ("encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"),
        )
        assert rec1 == "paraformer-recognizer"
        assert calls[-1][0] == "paraformer_online"
        assert calls[-1][1]["encoder"].endswith("encoder.int8.onnx")
        assert calls[-1][1]["decoder"].endswith("decoder.int8.onnx")

        rec2, _ = _load_recognizer(
            "transducer_online",
            Path("/models/zip"),
            (
                "encoder-epoch-99-avg-1.int8.onnx",
                "decoder-epoch-99-avg-1.int8.onnx",
                "joiner-epoch-99-avg-1.int8.onnx",
                "tokens.txt",
            ),
        )
        assert rec2 == "transducer-recognizer"
        assert calls[-1][0] == "transducer_online"
        assert calls[-1][1]["joiner"].endswith("joiner-epoch-99-avg-1.int8.onnx")

        rec3, _ = _load_recognizer(
            "qwen3_asr",
            Path("/models/qwen"),
            ("conv_frontend.onnx", "encoder.int8.onnx", "decoder.int8.onnx"),
        )
        assert rec3 == "qwen3-recognizer"
        assert calls[-1][0] == "qwen3_asr"
    _load_recognizer.cache_clear()


def test_legacy_zipformer_disk_backward_compat():
    # 旧版已下载到磁盘的 zipformer-zh-14m 仍应能被 local_model_status 识别并准备就绪
    legacy = asr_local._LEGACY_MODELS["zipformer-zh-14m"]
    with tempfile.TemporaryDirectory() as tmp:
        model_dir = Path(tmp) / "local-asr-models" / "zipformer-zh-14m"
        model_dir.mkdir(parents=True)
        (model_dir / ".revision").write_text(legacy["revision"], encoding="utf-8")
        # 用 mock stat 避免写几十 MB 假文件
        with (
            patch.dict("os.environ", {"MEETING_COPILOT_USER_DATA": tmp}),
            patch.object(
                asr_local,
                "_LEGACY_MODELS",
                {
                    "zipformer-zh-14m": {
                        **legacy,
                        "files": [{"path": "tokens.txt", "size": 4}],
                    }
                },
            ),
        ):
            (model_dir / "tokens.txt").write_bytes(b"abcd")
            meta, directory, ready = local_model_status("zipformer-zh-14m")
            assert ready is True
            assert meta["arch"] == "transducer_online"
            assert directory == model_dir


if __name__ == "__main__":
    test_local_manifest_schema_and_arch_dispatch()
    test_legacy_zipformer_disk_backward_compat()

    with tempfile.TemporaryDirectory() as tmp:
        audio = Path(tmp) / "quiet.wav"
        pcm = np.full(1440, 500, dtype="<i2").tobytes()
        with wave.open(str(audio), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            wav.writeframes(pcm)
        with patch("asr_local.LocalASR", FakeAsr):
            rows = transcribe_recording("chosen-model", audio, 1000, speaker_id="me")
        assert rows == [{
            "id": "post-me-1", "text": "最后一句", "speaker": "我", "speakerId": "me",
            "isFinal": True, "at": 1090, "audioStartMs": 10, "audioEndMs": 90,
        }]
        with wave.open(str(audio), "rb") as wav:
            assert wav.readframes(1440) == pcm
    print("ok: post-meeting PCM, local manifest arch dispatch, legacy compat and timestamps")
