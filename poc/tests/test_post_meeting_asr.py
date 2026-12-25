"""Post-meeting ASR feeds recorded samples and saves finals on the audio clock."""

import tempfile
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np

from asr_local import transcribe_recording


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


if __name__ == "__main__":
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
    print("ok: post-meeting PCM, microphone gain, final-only text and exact timestamps")
