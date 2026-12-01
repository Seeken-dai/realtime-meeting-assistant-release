import desktop_bridge
from audio_clock import RecordingSampleClock


events = []
desktop_bridge.emit = lambda event_type, **payload: events.append(
    {"type": event_type, **payload}
)

clock = RecordingSampleClock(sample_rate=1000)
clock.advance(bytes(2000 * 2), recorded=True)
clock.advance(bytes(1000 * 2), recorded=False)  # 暂停：ASR 走、WAV 不走
clock.advance(bytes(1000 * 2), recorded=True)

session = desktop_bridge.BridgeSession(
    engine=None,
    me_label=None,
    audio_clock=clock,
)
session._suggestions_paused = True

session.on_transcript(
    "第一段",
    speaker=None,
    is_final=True,
    begin_ms=3000,
    end_ms=3500,
    words=[{"text": "第一段", "begin_time": 3000, "end_time": 3500}],
)
first = next(event for event in events if event["type"] == "transcript")
assert first["audioStartMs"] == 2000
assert first["audioEndMs"] == 2500

# 只有 end 的供应商以前一条 final 的结束点作为下一段开头。
events.clear()
session.on_transcript(
    "第二段",
    speaker=None,
    is_final=True,
    end_ms=3900,
)
second = next(event for event in events if event["type"] == "transcript")
assert second["audioStartMs"] == 2500
assert second["audioEndMs"] == 2900

context = session._context_range(session.transcript)
assert context["wallStartAt"] <= context["wallEndAt"]
assert context["audioStartMs"] == 2000
assert context["audioEndMs"] == 2900
assert context["approximate"] is False

assert (
    desktop_bridge.classify_startup_error(
        "asr", SystemExit("请填入 ALIYUN_ASR_KEY")
    )
    == "asr_credentials"
)
assert (
    desktop_bridge.classify_startup_error(
        "llm", RuntimeError("No module named local_model")
    )
    == "model_load"
)
assert (
    desktop_bridge.classify_startup_error(
        "asr", RuntimeError("connection timed out")
    )
    == "asr_service"
)


# ── 阿里云重连：时钟归零竞态与退避冷却（不联网，Recognition 打桩） ──
try:
    import time as _time

    import asr_aliyun
except ImportError:
    asr_aliyun = None

if asr_aliyun is not None:
    class FakeRecognition:
        instances = []

        def __init__(self, **kwargs):
            self.kwargs = kwargs
            type(self).instances.append(self)

        def start(self):
            pass

        def send_audio_frame(self, pcm):
            pass

        def stop(self):
            pass

    original_recognition = asr_aliyun.Recognition
    try:
        asr_aliyun.Recognition = FakeRecognition

        reconnect_clock = RecordingSampleClock(sample_rate=1000)
        states = []
        ali = asr_aliyun.AliyunASR(
            api_key="k", sample_rate=1000, model="paraformer-realtime-v2"
        )

        def on_state(state, message):
            # 与 desktop_bridge.configure_asr 的 on_asr_state 完全同口径
            if state == "reconnected":
                reconnect_clock.reset_asr_session()
            elif state in ("disconnected", "reconnecting", "failed"):
                reconnect_clock.set_accepting_audio(False)
            states.append(state)

        ali.set_state_callback(on_state)
        ali.start(lambda **kwargs: None)

        frame = bytes(2000)  # 1000Hz 采样钟下恰好 1 秒
        for _ in range(2):
            reconnect_clock.advance(frame, recorded=True, submitted=True)
            ali.send(frame)
        assert reconnect_clock.map_ms(1500) == 1500

        # 连接断开：桌面端把时钟切到"只记录音"档
        callback = FakeRecognition.instances[-1].kwargs["callback"]
        callback.on_close()
        assert states[-1] == "disconnected"
        reconnect_clock.advance(frame, recorded=True, submitted=True)
        # 下一次 send 触发 _reconnect：必须【此刻同步】发 reconnected 并重置时钟，
        # 而不是等晚到的 on_open（那会把新会话已发送帧的映射抹成 0）。
        ali.send(frame)
        assert states[-1] == "reconnected"
        reconnect_clock.advance(frame, recorded=True, submitted=True)
        ali.send(frame)
        # 新会话 ms=500 → WAV 3.5s：断线期间录的 1s 没有丢，会话轴从 0 重启
        assert reconnect_clock.map_ms(500) == 3500, (
            "重连后时钟映射错位：RecordingSampleClock 未在 reconnected 当刻重置"
        )

        # 晚到的 on_open 绝不能再发一次 reconnected（二次归零竞态）
        new_callback = FakeRecognition.instances[-1].kwargs["callback"]
        new_callback.on_open()
        assert states.count("reconnected") == 1
        reconnect_clock.advance(frame, recorded=True, submitted=True)
        ali.send(frame)
        assert reconnect_clock.map_ms(1000) == 4000
        assert ali._reconnect_attempts == 0 and ali._next_reconnect_at == 0.0
        ali.stop()

        # ── 退避冷却：重建失败后 2^n 秒内 send() 必须快速返回 ──
        class FailingRecognition(FakeRecognition):
            attempts = 0

            def start(self):
                type(self).attempts += 1
                raise RuntimeError("network down")

        ali2 = asr_aliyun.AliyunASR(api_key="k", sample_rate=1000)
        ali2.set_state_callback(lambda state, message: None)
        ali2.start(lambda **kwargs: None)
        asr_aliyun.Recognition = FailingRecognition  # 只让“重连重建”失败
        ali2._needs_reconnect = True
        ali2.send(frame)
        assert FailingRecognition.attempts == 1
        assert ali2._reconnect_attempts == 1
        assert ali2._next_reconnect_at > _time.time(), "重建失败后未进入退避冷却"
        ali2._needs_reconnect = True
        ali2.send(frame)  # 冷却期内：快速丢弃帧，绝不重试
        assert FailingRecognition.attempts == 1, "冷却期内发生了重连（风暴未消除）"
        ali2.stop()
    finally:
        asr_aliyun.Recognition = original_recognition

print("ok: bridge transcript timing + suggestion context + startup error classification")
