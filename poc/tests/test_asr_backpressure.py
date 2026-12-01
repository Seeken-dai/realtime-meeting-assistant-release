"""ASR backpressure must degrade transcription, never local recording."""

import threading

from audio_clock import RecordingSampleClock
from desktop_bridge import AsyncASRSender


class BlockingASR:
    def __init__(self):
        self.entered = threading.Event()
        self.release = threading.Event()
        self.frames = []

    def send(self, pcm):
        self.entered.set()
        self.release.wait(timeout=2)
        self.frames.append(pcm)


client = BlockingASR()
sender = AsyncASRSender(client, channel="system", max_frames=1)
clock = RecordingSampleClock(sample_rate=1000)
pcm = bytes(40 * 2)
recorded = []


def submit_frame(marker):
    # Production ordering: WAV is durable before ASR delivery.
    recorded.append(marker)
    accepted = sender.submit(
        pcm,
        before_enqueue=lambda: clock.advance(
            pcm,
            recorded=True,
            submitted=True,
        ),
    )
    if not accepted:
        clock.advance(pcm, recorded=True, submitted=False)
    return accepted


assert submit_frame(1) is True
assert client.entered.wait(timeout=1)
assert submit_frame(2) is True
assert submit_frame(3) is False
assert recorded == [1, 2, 3]
assert clock.recorded_ms == 120

client.release.set()
stats = sender.close(timeout=1)
assert stats["droppedFrames"] == 1
assert stats["workerStopped"] is True
assert len(client.frames) == 2
assert clock.map_ms(80) == 80
assert clock.recorded_ms == 120

print("ok: slow ASR drops transcription input without dropping WAV time")
