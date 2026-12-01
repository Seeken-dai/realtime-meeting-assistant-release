"""线上会议双通道混音的无网络回归测试。"""

import queue
import threading
import time

import numpy as np

from online_audio_stream import (
    MicrophoneStreamError,
    OnlineMeetingStream,
    SystemAudioStreamError,
)


class FakeStream:
    def __init__(self, pcm, info=None):
        self.pcm = pcm
        self.info = info
        self.opened = False

    def __enter__(self):
        self.opened = True
        return self

    def __exit__(self, *_args):
        self.opened = False

    def frames(self):
        while self.opened:
            yield self.pcm


class FailingStream(FakeStream):
    def __init__(self, message):
        super().__init__(b"")
        self.message = message

    def __enter__(self):
        raise RuntimeError(self.message)


class RuntimeFailingStream(FakeStream):
    def __init__(self, pcm, message):
        super().__init__(pcm)
        self.message = message

    def frames(self):
        yield self.pcm
        raise RuntimeError(self.message)


class ShutdownCheckedStream(FakeStream):
    def __init__(self, pcm, info=None):
        super().__init__(pcm, info=info)
        self.pumping = threading.Event()
        self.closed_while_pumping = False

    def frames(self):
        self.pumping.set()
        try:
            while self.opened:
                yield self.pcm
        finally:
            self.pumping.clear()

    def __exit__(self, *_args):
        self.closed_while_pumping = self.pumping.is_set()
        super().__exit__(*_args)


class PacedStream(FakeStream):
    def __init__(self, pcm, interval=0.04, info=None):
        super().__init__(pcm, info=info)
        self.interval = interval

    def frames(self):
        # 首帧立即产出：真实 PortAudio 回调建流后马上就有第一块数据，
        # 这里若也先睡一拍，首帧会与消费端的 40ms 等待形成无谓竞态。
        first = True
        while self.opened:
            if first:
                first = False
                yield self.pcm
                continue
            time.sleep(self.interval)
            yield self.pcm


class NoFrameStream(FakeStream):
    def frames(self):
        while self.opened:
            time.sleep(0.1)
        if False:
            yield self.pcm


def test_channel_identity_and_mix():
    samples = 640
    mic_pcm = np.full(samples, 1000, dtype=np.int16).tobytes()
    system_pcm = np.full(samples, 2000, dtype=np.int16).tobytes()
    system = FakeStream(
        system_pcm,
        info={
            "index": 17,
            "name": "测试扬声器 [Loopback]",
            "channels": 2,
            "sampleRate": 48000,
        },
    )
    stream = OnlineMeetingStream(
        sample_rate=16000,
        frame_ms=40,
        mic_source=FakeStream(mic_pcm),
        system_source=system,
    )
    # FakeStream 产帧快于实时，会瞬间填满队列触发积压吸收；
    # 本测试只验证 1:1 透传恒等式，故关闭吸收。
    stream._system_backlog_limit = 0
    with stream:
        mixed, actual_mic, actual_system = next(stream.frames())
    assert actual_mic == mic_pcm
    assert actual_system == system_pcm
    assert np.all(np.frombuffer(mixed, dtype=np.int16) == 1500)
    assert stream.loopback_info["name"] == "测试扬声器 [Loopback]"


def test_open_failure_is_attributed_to_the_right_channel():
    working = FakeStream(bytes(640 * 2))
    try:
        with OnlineMeetingStream(
            mic_source=FailingStream("麦克风被占用"),
            system_source=working,
        ):
            pass
    except MicrophoneStreamError as exc:
        assert "被占用" in str(exc)
    else:
        raise AssertionError("麦克风启动失败没有被分类")

    try:
        with OnlineMeetingStream(
            mic_source=working,
            system_source=FailingStream("找不到默认回环设备"),
        ):
            pass
    except SystemAudioStreamError as exc:
        assert "回环设备" in str(exc)
    else:
        raise AssertionError("系统回环启动失败没有被分类")


def test_runtime_failure_degrades_only_the_failed_channel():
    samples = 640
    mic_pcm = np.full(samples, 1000, dtype=np.int16).tobytes()
    system_pcm = np.full(samples, 2000, dtype=np.int16).tobytes()
    stream = OnlineMeetingStream(
        sample_rate=16000,
        frame_ms=40,
        mic_source=RuntimeFailingStream(mic_pcm, "麦克风被拔出"),
        system_source=FakeStream(system_pcm),
    )
    # FakeStream 产帧快于实时，会瞬间填满队列触发积压吸收；
    # 本测试断言的是逐帧透传恒等式，故关闭吸收。
    stream._system_backlog_limit = 0
    with stream:
        frames = stream.frames()
        first = next(frames)
        second = next(frames)
        assert first[1] == mic_pcm
        assert first[2] == system_pcm
        # 麦克风源已结束，系统源和混音仍继续，失败通道用等长静音填充。
        assert second[1] == bytes(len(mic_pcm))
        assert second[2] == system_pcm
        assert np.all(np.frombuffer(second[0], dtype=np.int16) == 1000)
        errors = stream.drain_runtime_errors()
        assert errors == [
            {
                "channel": "microphone",
                "stage": "microphone",
                "message": "麦克风被拔出",
            }
        ]
        assert stream.source_status()["microphone"] == {
            "ok": False,
            "degraded": True,
        }
        assert stream.source_status()["system"]["ok"] is True


def test_pumps_stop_before_native_sources_close():
    samples = 640
    pcm = np.full(samples, 1000, dtype=np.int16).tobytes()
    mic = ShutdownCheckedStream(pcm)
    system = ShutdownCheckedStream(pcm, info={"name": "loopback"})
    with OnlineMeetingStream(
        sample_rate=16000,
        frame_ms=40,
        mic_source=mic,
        system_source=system,
    ) as stream:
        next(stream.frames())
    assert mic.closed_while_pumping is False
    assert system.closed_while_pumping is False


def test_long_silent_loopback_is_reported_without_stopping_capture():
    samples = 640
    mic_pcm = np.full(samples, 1000, dtype=np.int16).tobytes()
    silence = bytes(samples * 2)
    stream = OnlineMeetingStream(
        sample_rate=16000,
        frame_ms=40,
        mic_source=FakeStream(mic_pcm),
        system_source=FakeStream(silence, info={"name": "silent-loopback"}),
    )
    stream._quality_frames = 1499
    stream._mic_active_frames = 100
    with stream:
        frames = stream.frames()
        next(frames)
        errors = stream.drain_runtime_errors()
        assert len(errors) == 1
        assert errors[0]["channel"] == "system"
        assert "连续 60 秒几乎静音" in errors[0]["message"]
        assert stream.source_status()["system"]["ok"] is True


def test_missing_channel_cannot_slow_the_recording_clock():
    samples = 640
    pcm = np.full(samples, 1000, dtype=np.int16).tobytes()
    stream = OnlineMeetingStream(
        sample_rate=16000,
        frame_ms=40,
        mic_source=PacedStream(pcm, interval=0.039),
        system_source=NoFrameStream(pcm, info={"name": "inactive-loopback"}),
    )
    started = time.monotonic()
    with stream:
        frames = stream.frames()
        for _ in range(10):
            mixed, actual_mic, actual_system = next(frames)
            assert actual_mic == pcm
            assert actual_system == bytes(len(pcm))
        elapsed = time.monotonic() - started
    assert elapsed < 0.75, f"10 x 40ms frames took {elapsed:.2f}s"


def _offline_stream(**kwargs):
    """构造一个不开泵线程的流：直接对 _next_system 做确定性单测。"""
    stream = OnlineMeetingStream(
        sample_rate=16000,
        frame_ms=40,
        mic_source=FakeStream(bytes(640 * 2)),
        system_source=FakeStream(bytes(640 * 2)),
    )
    for key, value in kwargs.items():
        setattr(stream, key, value)
    return stream


def test_silent_system_never_blocks_past_the_grace_window():
    """无播放声的回环（≥0.08s 没有真实帧）必须零等待返回静音。"""
    samples = 640
    pcm = np.full(samples, 3000, dtype=np.int16).tobytes()
    stream = _offline_stream()
    stream._last_system_frame_at = time.monotonic() - 1.0  # 抖动宽限早已过去
    started = time.monotonic()
    for _ in range(10):
        assert stream._next_system() == bytes(len(pcm))
    elapsed = time.monotonic() - started
    assert elapsed < 0.05, f"silent loopback cost {elapsed:.3f}s for 10 frames"


def test_jittery_callback_is_not_replaced_by_silence():
    """连续播放中的回调微抖动（队列暂空但 <0.08s 前刚来过帧）要等到真实帧。"""
    samples = 640
    pcm = np.full(samples, 2200, dtype=np.int16).tobytes()
    stream = _offline_stream()
    # 模拟 Windows 回调晚到 5ms：上一条真实帧 10ms 前刚到，队列暂时空着
    stream._last_system_frame_at = time.monotonic() - 0.01
    timer = threading.Timer(0.005, lambda: stream._system_q.put(pcm))
    timer.start()
    try:
        started = time.monotonic()
        assert stream._next_system() == pcm, "迟到的真实帧被静音顶掉了"
        assert time.monotonic() - started < 0.05
    finally:
        timer.join()


def test_backlog_is_absorbed_by_pairwise_resampling():
    """系统时钟偏快积压时，一次吃两帧平滑压回一帧，而不是丢整帧语音。"""
    frame_a = np.full(640, 800, dtype=np.int16).tobytes()
    frame_b = np.full(640, 2400, dtype=np.int16).tobytes()
    # [A|B] 拼接后相邻样本对平均：前半 320 个样本 = 800，后半 = 2400
    pair = np.frombuffer(frame_a + frame_b, dtype=np.int16)
    merged_frame = (
        np.rint(pair.astype(np.float64).reshape(-1, 2).mean(axis=1))
        .clip(-32768, 32767)
        .astype(np.int16)
        .tobytes()
    )
    assert len(merged_frame) == 640 * 2

    stream = _offline_stream()
    # 离线灌帧：扩容队列以便一次性放入足够触发 4 次吸收的积压
    stream._system_q = queue.Queue(maxsize=16)
    for index in range(12):
        stream._system_q.put_nowait((frame_a, frame_b)[index % 2])
    stream._last_system_frame_at = time.monotonic()
    for _ in range(4):
        system_pcm = stream._next_system()
        # 输出永远是标准 40ms 帧，不越界，且是两帧平滑压缩后的结果
        assert system_pcm == merged_frame
    assert stream._system_absorbed_frames == 4
    # 积压被吸收：12 帧吃掉 8 帧（4 次两帧合一），水位回落到阈值附近
    assert stream._system_q.qsize() == 4


if __name__ == "__main__":
    test_channel_identity_and_mix()
    test_open_failure_is_attributed_to_the_right_channel()
    test_runtime_failure_degrades_only_the_failed_channel()
    test_pumps_stop_before_native_sources_close()
    test_long_silent_loopback_is_reported_without_stopping_capture()
    test_missing_channel_cannot_slow_the_recording_clock()
    test_silent_system_never_blocks_past_the_grace_window()
    test_jittery_callback_is_not_replaced_by_silence()
    test_backlog_is_absorbed_by_pairwise_resampling()
    print("ok: online channels + mixing + startup/runtime failure attribution")
