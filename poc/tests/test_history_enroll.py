"""Exercise history enrollment without real recordings or writing user samples."""
import sys
import tempfile
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import enroll_voice

with tempfile.TemporaryDirectory() as folder:
    source, target = (Path(folder) / name for name in ("meeting.wav", "enroll.wav"))
    with wave.open(str(source), "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(b"\x00\x00" * 16000 + b"\x00\x03" * 48000)
    argv = ["enroll", "--clip", str(source), "--out", str(target),
            "--start-ms", "1000", "--end-ms", "4000"]
    def validate(path):
        with wave.open(path, "rb") as wav:
            assert wav.getnframes() == 48000 and wav.readframes(1) == b"\x00\x03"
        return None, None, 1
    with patch.dict(sys.modules, speaker_me=SimpleNamespace(enroll_from_wav=validate)), patch.object(sys, "argv", argv):
        # Windows must allow a read while the meeting writer still owns the WAV.
        with wave.open(str(source), "wb") as live:
            live.setparams((1, 2, 16000, 0, "NONE", ""))
            live.writeframes(b"\x00\x00" * 16000 + b"\x00\x03" * 48000)
            live.writeframes(bytes(1280))
            enroll_voice.main()
            live.writeframes(bytes(1280))
        assert target.exists()
        target.unlink()
        for start, end in [("0", "900"), ("0", "5000"), ("-1", "3000")]:
            argv[6], argv[8] = start, end
            try:
                enroll_voice.main()
                raise AssertionError("invalid range accepted")
            except ValueError:
                assert not target.exists()
print("ok: enrollment clip boundaries and publish after validation")
