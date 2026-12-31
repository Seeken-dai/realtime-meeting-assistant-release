"""Online diarization safety invariants without loading audio models."""

import inspect
import io
import json
import sys
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import Mock, patch

import diarize_offline

from diarize_offline import (
    align_online_transcript,
    coerce_online_remote_clusters,
    diarize_online,
)


def check_post_progress() -> None:
    # Use a file that exists, with all audio readers replaced by test doubles.
    for model, module in [("paraformer-v2", "asr_aliyun_file"), ("local", "asr_local")]:
        argv = ["diarize_offline", "--meeting-mode", "online", "--system-wav", __file__,
                "--mic-wav", __file__, "--started-at", "1000", "--asr-model", model]
        output, progress = io.StringIO(), io.StringIO()
        asr = Mock()
        asr.transcribe_recording.return_value = [{"text": "test"}]
        with (
            patch.object(sys, "argv", argv),
            patch.dict(sys.modules, {module: asr}),
            patch.object(diarize_offline, "diarize_online", return_value={"ok": True}),
            patch.object(diarize_offline, "align_online_transcript", return_value=[]),
            redirect_stdout(output), redirect_stderr(progress),
        ):
            diarize_offline.main()
        assert json.loads(output.getvalue())["ok"]
        assert progress.getvalue().splitlines() == [
            "MC_STAGE:audio", "MC_STAGE:mic", "MC_STAGE:speakers",
        ]


def main() -> None:
    check_post_progress()
    online_params = inspect.signature(diarize_online).parameters
    assert "speaker_count" in online_params
    assert "expected_speaker_count" not in online_params
    result = coerce_online_remote_clusters(
        {
            "ok": True,
            "durationSec": 12.0,
            "segments": [
                {"start": 0.0, "end": 4.0, "speakerId": "c0"},
                {"start": 4.0, "end": 8.0, "speakerId": "c1"},
                {"start": 8.0, "end": 12.0, "speakerId": "c2"},
            ],
            "speakers": [],
        },
        max_remote_clusters=2,
    )
    assert result["systemAudioOnly"] is True
    assert result["microphoneFixed"] == "me"
    assert result["remoteClusters"] == 2
    assert result["speakerCount"] == 3
    assert result["confidence"] == "coarse"
    assert all(item["speakerId"] != "me" for item in result["segments"])

    aligned = align_online_transcript(
        {
            **result,
            "segments": [
                {"start": 0.0, "end": 4.0, "speakerId": "remote-1"},
                {"start": 4.0, "end": 8.0, "speakerId": "remote-2"},
            ],
            "speakers": [
                {"id": "remote-1", "name": "远端1"},
                {"id": "remote-2", "name": "远端2"},
            ],
        },
        [
            {"id": "m", "speakerId": "me", "speaker": "我", "text": "本地", "isFinal": True, "at": 1_002_000},
            {"id": "r", "speakerId": "other", "speaker": "对方", "text": "远端", "isFinal": True, "at": 1_006_000},
        ],
        1_000_000,
        split=False,
    )
    assert aligned[0]["speakerId"] == "me"
    assert all(item["speakerId"] != "me" for item in aligned[1:])
    print("ok: online system-only diarization")


if __name__ == "__main__":
    main()
