"""Deterministic capture tests without microphones, provider credentials or network."""
import threading
import tempfile
import wave
from pathlib import Path
from desktop_bridge import LiveCapture, AudioRecorder, StartupTimeline

for online in (True, False):
    with tempfile.TemporaryDirectory() as folder:
        begin, stop, paused, entered = (threading.Event() for _ in range(4))
        class Source:
            def __enter__(self):
                entered.set()
                return self
            def __exit__(self, *_):
                pass
            def frames(self):
                for value in (1, 2, 3):
                    (paused.set if value == 2 else paused.clear)()
                    data = tuple(bytes([value + offset, 0]) * 640 for offset in (0, 10, 20))
                    yield data if online else data[0]
        tracks = {name: str(Path(folder) / (name + ".wav"))
                  for name in (["mixed", "mic", "system"] if online else ["mixed"])}
        capture = LiveCapture(Source(), begin, stop, paused,
            lambda: AudioRecorder(tracks["mixed"], 16000, 1, track_paths=tracks),
            online, StartupTimeline(lambda *args, **kwargs: None))
        assert not entered.wait(.03) and not list(Path(folder).iterdir())
        begin.set()
        assert capture.done.wait(2) and not capture.error
        # Simulate delayed model initialization: consume only after all WAVs closed.
        frames = [(frame[0][0] if online else frame[0], capture.frame_paused) for frame in capture.frames()]
        assert frames == [(1, False), (0, True), (3, False)], frames
        for index, filename in enumerate(tracks.values()):
            with wave.open(filename) as wav:
                assert wav.getnframes() == 1280
                assert wav.readframes(1280)[::1280] == bytes([1+10*index, 3+10*index])
        assert capture.close()["seconds"] == .1  # Recorder metadata is rounded to tenths; frame count checked above.
print("ok: early recording, pause, deferred ASR and dual-track alignment")
