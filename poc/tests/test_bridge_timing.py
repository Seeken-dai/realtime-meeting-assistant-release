from pathlib import Path
from types import SimpleNamespace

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
            self.frames = []
            type(self).instances.append(self)

        def start(self):
            pass

        def send_audio_frame(self, pcm):
            self.frames.append(pcm)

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

        # SDK 在工作线程返回额度错误，随后仍会回调 close。
        asr_aliyun.Recognition = FakeRecognition
        states.clear()
        ali.start(lambda **kwargs: None)
        session_count = len(FakeRecognition.instances)
        blocked_session = FakeRecognition.instances[-1]
        callback = blocked_session.kwargs["callback"]
        callback.on_error(
            SimpleNamespace(
                code="AllocationQuota.FreeTierOnly",
                message="The free quota has been exhausted",
            )
        )
        callback.on_close()
        callback.on_open()
        for _ in range(3):
            ali.send(frame)
        assert states == ["failed"], states
        assert not blocked_session.frames, "额度耗尽后仍在发送音频帧"
        assert len(FakeRecognition.instances) == session_count, "额度耗尽后仍在重连"
        ali.stop()

        ali.start(lambda **kwargs: None)
        FakeRecognition.instances[-1].kwargs["callback"].on_open()
        assert states[-1] == "connected", "下一场会议必须重新尝试连接"
        ali.stop()

        class QuotaProbe(FakeRecognition):
            def call(self, _audio_path):
                return SimpleNamespace(
                    status_code=44,
                    code="AllocationQuota.FreeTierOnly",
                    request_id="test-request-id",
                    message="The free quota has been exhausted",
                )

        asr_aliyun.Recognition = QuotaProbe
        diagnostic = asr_aliyun.AliyunASR(api_key="k", model="paraformer-realtime-v2")
        try:
            diagnostic.check_connection()
        except RuntimeError as exc:
            assert all(field in str(exc) for field in (
                "paraformer-realtime-v2", "AllocationQuota.FreeTierOnly", "test-request-id",
            )), exc
        else:
            raise AssertionError("quota rejection should fail the test connection")

        class NarrowbandRecognition(FakeRecognition):
            def call(self, audio_path):
                assert Path(audio_path).read_bytes() == bytes(3200)
                return SimpleNamespace(status_code=200)

        asr_aliyun.Recognition = NarrowbandRecognition
        narrowband = asr_aliyun.AliyunASR(
            api_key="k",
            sample_rate=16000,
            model="paraformer-realtime-8k-v2",
            language_hints=["en"],
            vocabulary_id="test-vocabulary",
        )
        narrowband.check_connection()
        probe = FakeRecognition.instances[-1]
        assert probe.kwargs["model"] == "paraformer-realtime-8k-v2"
        assert probe.kwargs["sample_rate"] == 8000
        assert "language_hints" not in probe.kwargs
        assert probe.kwargs["vocabulary_id"] == "test-vocabulary"

        narrowband.start(lambda **kwargs: None)
        live = FakeRecognition.instances[-1]
        assert live.kwargs["sample_rate"] == 8000
        narrowband.send(bytes(1280))  # 40 ms of 16 kHz PCM
        assert live.frames == [bytes(640)]  # 40 ms of 8 kHz PCM
        narrowband.stop()

        # ── 阿里云多模型语种参数分流：paraformer / fun-asr / qwen-audio-3.1 ──
        asr_aliyun.Recognition = FakeRecognition
        para = asr_aliyun.AliyunASR(
            api_key="k", model="paraformer-realtime-v2",
            language_hints=["zh", "en"], vocabulary_id="v1",
        )
        para.start(lambda **kwargs: None)
        assert FakeRecognition.instances[-1].kwargs["language_hints"] == ["zh", "en"]
        assert FakeRecognition.instances[-1].kwargs["vocabulary_id"] == "v1"
        assert para.supports_lang is True and para.supports_hotwords is True
        para.stop()

        fun_zh = asr_aliyun.AliyunASR(
            api_key="k", model="fun-asr-realtime",
            language_hints=["zh"], vocabulary_id="v2",
        )
        fun_zh.start(lambda **kwargs: None)
        assert FakeRecognition.instances[-1].kwargs["language_hints"] == ["zh"]
        assert FakeRecognition.instances[-1].kwargs["vocabulary_id"] == "v2"
        fun_zh.stop()

        fun_mix = asr_aliyun.AliyunASR(
            api_key="k", model="fun-asr-realtime",
            language_hints=["zh", "en"],
        )
        fun_mix.start(lambda **kwargs: None)
        assert "language_hints" not in FakeRecognition.instances[-1].kwargs
        assert fun_mix.supports_lang is True and fun_mix.supports_hotwords is True
        fun_mix.stop()

        qwen = asr_aliyun.AliyunASR(
            api_key="k", model="qwen-audio-3.1-asr-flash-streaming",
            language_hints=["zh", "en"], vocabulary_id="ignored",
        )
        qwen.start(lambda **kwargs: None)
        assert "language_hints" not in FakeRecognition.instances[-1].kwargs
        assert "vocabulary_id" not in FakeRecognition.instances[-1].kwargs
        assert qwen.supports_lang is False and qwen.supports_hotwords is False
        qwen.stop()
    finally:
        asr_aliyun.Recognition = original_recognition

# ── 讯飞大模型 ASR 独立运行（无 asr_xfyun 依赖）、签名、角色切换与幂等 stop() ──
import asr_xfyun_llm

xf = asr_xfyun_llm.XfyunLlmASR(
    access_key_id="kid",
    access_key_secret="ksecret",
    app_id="appid123",
    lang="autodialect",
)
url = xf._build_url()
assert url.startswith("wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1?")
assert "appId=appid123" in url and "accessKeyId=kid" in url and "signature=" in url
parsed_events = []
xf._on_result = lambda **kw: parsed_events.append(kw)
xf._dispatch_message({
    "action": "result",
    "data": {
        "cn": {
            "st": {
                "type": 0,
                "ed": "1200",
                "rt": [{
                    "ws": [
                        {"cw": [{"w": "你好", "rl": "1"}]},
                        {"cw": [{"w": "世界", "rl": "0"}]},
                        {"cw": [{"w": "收到", "rl": "2"}]},
                    ]
                }],
            }
        }
    },
})
assert parsed_events == [
    {"text": "你好世界", "speaker": "1", "is_final": True, "end_ms": 1200},
    {"text": "收到", "speaker": "2", "is_final": True, "end_ms": 1200},
], parsed_events
xf.stop()
xf.stop()  # 幂等关闭不抛异常

print("ok: bridge transcript timing + Aliyun language hints + standalone XfyunLlmASR")
