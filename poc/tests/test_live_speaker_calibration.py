"""Test live speaker correction with synthetic audio and a deterministic embedder."""

import io
import json
import tempfile
import threading
import wave
from collections import deque
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

import desktop_bridge
import speaker_me
from audio_clock import RecordingSampleClock


class FakeVad:
    def __init__(self):
        self.segments = deque()
        self.resets = 0

    @property
    def front(self):
        return self.segments[0]

    def empty(self):
        return not self.segments

    def pop(self):
        self.segments.popleft()

    def reset(self):
        self.resets += 1
        self.segments.clear()

    def accept_waveform(self, samples):
        pass

    def flush(self):
        pass


rate = speaker_me.SAMPLE_RATE
own = np.array([0.0, 1.0], dtype=np.float32)
other = np.array([1.0, 0.0], dtype=np.float32)


def embed(_extractor, samples):
    return own if samples.mean() < 0 else other


vad = FakeVad()
manager = SimpleNamespace(score=lambda *_: 0.70)
with (
    patch.object(speaker_me, "enroll_from_wav", return_value=(object(), manager, 1)),
    patch.object(speaker_me, "_make_vad", return_value=(vad, 512)),
    patch.object(speaker_me, "_embed_waveform", side_effect=embed),
    patch.object(desktop_bridge, "emit") as emit,
    tempfile.TemporaryDirectory() as temp,
):
    # A first enrollment during an ongoing meeting must use the existing WAV axis.
    live = desktop_bridge.BridgeSession(None, None)
    holder = {"session": live}
    desktop_bridge.command_loop(holder, threading.Event(), threading.Event(),
        input_stream=io.StringIO(json.dumps({"command": "reload_voiceprint", "samples": ["test.wav"]}) + "\n"))
    fresh = speaker_me.MeIdentifier(holder["reload_samples"], adaptive=False)
    try:
        live.activate_voiceprint(fresh, 37 * rate)
        assert live.voiceprint_mode and live.me_label == desktop_bridge.SPEAKER_ID_ME
        assert live.me_detector is fresh
        with patch.object(fresh._pcm_q, "put_nowait") as put:
            fresh.feed_pcm(bytes(1280))
            assert put.call_args.args[0][0] == 37 * rate
    finally:
        fresh.close()
    detector = speaker_me.MeIdentifier("test.wav", adaptive=False)
    try:
        with detector._lock:
            # A dropped queued block must not pull the next VAD region backwards.
            vad.segments.append(SimpleNamespace(start=6400, samples=np.ones(rate)))
            (_, begin, end), = detector._drain_vad_locked()
            assert (begin, end) == (6400, 6400 + rate)
        detector._process_pcm(rate * 2, bytes(1024))
        assert vad.resets == 1
        with detector._lock:
            vad.segments.append(SimpleNamespace(start=128, samples=np.ones(256)))
            (_, begin, end), = detector._drain_vad_locked()
            assert (begin, end) == (rate * 2 + 128, rate * 2 + 384)

        pcm = np.zeros(12 * rate, dtype=np.int16)
        for start, end, value in [
            (1, 1.9, 500), (2.1, 3, 500), (4, 6, 500),
            (7, 9, -500), (10, 11, 500), (11, 12, -500),
        ]:
            pcm[round(start * rate):round(end * rate)] = value
        path = str(Path(temp) / "test.wav")
        with wave.open(path, "wb") as wav:
            wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            wav.writeframes(pcm.tobytes())
        for start, end in [(1, 1.9), (2.1, 3), (4, 6), (7, 9), (10, 12)]:
            left, right = round(start * rate), round(end * rate)
            detector._finish_segment(pcm[left:right], left, right)
        clock = RecordingSampleClock(rate)
        clock.advance(pcm.tobytes(), recorded=True)
        session = desktop_bridge.BridgeSession(
            None, None, detector, voiceprint_mode=True, audio_clock=clock, voiceprint_audio_path=path,
        )
        session.set_suggestions_paused(True)

        def correct(utterance_id, is_me):
            command = json.dumps({
                "command": "correct_live_speaker", "utteranceIds": [utterance_id], "isMe": is_me,
            })
            desktop_bridge.command_loop(
                {"session": session}, threading.Event(), threading.Event(),
                input_stream=io.StringIO(command + "\n"),
            )

        session.on_transcript("误标的第一句", None, True, begin_ms=1000, end_ms=3000)
        assert session.transcript[0]["speakerId"] == "me"
        correct("live-1", False)
        emit.assert_called_with("speaker_calibration", status="applied")
        assert session.transcript[0]["speakerId"] == "other"
        assert detector.label_at(6000, 4000)[0] == "other"
        assert detector.spans_between(4000, 6000)[0].is_me is False
        assert detector.label_at(9000, 7000)[0] == "me"
        session.on_transcript("同一个人继续说", None, True, begin_ms=4000, end_ms=6000)
        assert session.transcript[-1]["speakerId"] == "other"

        session.on_transcript("混入两个人的一段", None, True, begin_ms=10000, end_ms=12000)
        correct("live-3", False)
        emit.assert_called_with("speaker_calibration", status="skipped", reason="inconsistent")
        assert set(detector._other_references) == {"live-1"}

        correct("live-1", True)
        emit.assert_called_with("speaker_calibration", status="removed")
        assert session.transcript[0]["speakerId"] == "me"
        assert detector.label_at(6000, 4000)[0] == "me"

        session.on_transcript("没有开始时间", None, True, end_ms=9400)
        correct("live-4", False)
        emit.assert_called_with("speaker_calibration", status="skipped", reason="unaligned")
        assert not detector._other_references
        # ASR 句子和 VAD 段可以有不同边界，只从用户选中的交集提取声纹。
        assert detector.remember_other("partial", path, 4250, 5900) == "applied"
        assert detector.forget_other("partial")
        assert detector.remember_other("short", path, 4000, 5100) == "too_short"
        correct("live-1", False)
        assert detector._other_references
    finally:
        detector.close()
    assert not detector._other_references

print("ok: live speaker calibration, timestamp alignment, sample quality and undo")
