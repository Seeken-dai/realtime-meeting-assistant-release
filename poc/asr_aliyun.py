"""
阿里云百炼（DashScope）实时语音识别适配器。

推荐模型：paraformer-realtime-v2（默认）、fun-asr-realtime、
qwen-audio-3.1-asr-flash-streaming（兼容传入 paraformer-realtime-8k-v2）。
鉴权：API Key（SDK 内部处理）

✅ 已确认（官方文档 + 本项目实测）：
   实时模型**不支持**实时说话人分离。
   方案 B 正是「实时不带分离 + 会后/本地区分说话人」的刻意选择。

官方：https://help.aliyun.com/zh/model-studio/real-time-speech-recognition-user-guide
"""

import tempfile
import threading
import time
from http import HTTPStatus
from pathlib import Path

import dashscope
from dashscope.audio.asr import Recognition, RecognitionCallback, RecognitionResult

from audio_dsp import Pcm16Downsampler
from base import ASRBase
from providers import DEFAULT_ALIYUN_ASR_MODEL, asr_capabilities, sanitize_option

_FREE_QUOTA_ERROR = "AllocationQuota.FreeTierOnly"
_FREE_QUOTA_MESSAGE = "阿里云拒绝了本次免费额度调用。请在百炼控制台核对该模型的剩余额度和 API Key 所属业务空间。"
_MODEL_8K = "paraformer-realtime-8k-v2"


def resolve_aliyun_language_hints(model: str, language_hints=None) -> list[str]:
    """按阿里云具体实时模型裁剪 language_hints，避免漏传或传非法多语种参数。

    - paraformer-realtime-v2：支持多语种提示（['zh'] / ['en'] / ['zh', 'en']）
    - fun-asr-realtime：最多支持 1 个语种提示；单语种传 ['zh'] / ['en']，中英混用省略
    - qwen-audio-3.1-asr-flash-streaming / paraformer-realtime-8k-v2：不支持 language_hints，省略
    """
    lower = (model or DEFAULT_ALIYUN_ASR_MODEL).strip().lower()
    hints = [str(item).strip() for item in (language_hints or []) if str(item).strip()]
    if lower == _MODEL_8K:
        return []
    if lower.startswith("paraformer"):
        return hints or ["zh", "en"]
    if lower.startswith("fun-asr"):
        return [hints[0]] if len(hints) == 1 else []
    return []


class _Callback(RecognitionCallback):
    def __init__(self, on_result, owner, debug=False):
        self._on_result = on_result
        self._owner = owner
        self._debug = debug

    def on_open(self):
        owner = self._owner
        if owner._quota_exhausted:
            return
        owner._connected = True
        owner._reconnect_attempts = 0
        owner._next_reconnect_at = 0.0
        if owner._reconnect_pending_open:
            # 重连会话已确认打开。⚠️ 时钟已在 _reconnect() 成功 start() 的
            # 那一刻同步重置（见 desktop_bridge 的 on_asr_state）—— 这里如果
            # 再发一次 "reconnected"，晚到的 on_open 会把新会话已发送的首帧
            # 时间轴再次归零，RecordingSampleClock 的映射从此全部错位。
            owner._reconnect_pending_open = False
            print("[阿里云] 重连会话已确认打开")
            return
        print("[阿里云] 连接已建立")
        owner._notify_state("connected", "阿里云 ASR 连接已建立")

    def on_close(self):
        self._owner._connected = False
        if self._owner._quota_exhausted:
            return
        if self._owner._running:
            self._owner._needs_reconnect = True
            print("[阿里云] 连接已断开（将自动平滑重连）")
            self._owner._notify_state("disconnected", "阿里云 ASR 连接断开，准备重连")
        else:
            print("[阿里云] 连接已关闭")

    def on_error(self, result):
        msg = (
            getattr(result, "message", None)
            or getattr(result, "status_message", None)
            or repr(result)
        )
        print(f"[阿里云] 错误: {msg}")
        owner = self._owner
        if owner._running:
            if getattr(result, "code", None) == _FREE_QUOTA_ERROR:
                owner._notify_state("failed", _FREE_QUOTA_MESSAGE, quota_exhausted=True)
            else:
                owner._needs_reconnect = True

    def on_event(self, result: RecognitionResult):
        sentence = result.get_sentence()
        if not sentence:
            return
        if self._debug:
            import json as _json

            print(
                f"\n\033[90m[原始返回] {_json.dumps(sentence, ensure_ascii=False)}\033[0m"
            )
        text = sentence.get("text", "")
        if not text:
            return
        # 实时模型不返回说话人；字段保留兜底，正常应为 None
        speaker = sentence.get("speaker_id")
        if speaker is None:
            words = sentence.get("words") or []
            if words and isinstance(words[0], dict):
                speaker = words[0].get("speaker_id")
        is_final = RecognitionResult.is_sentence_end(sentence)
        if is_final:
            owner = self._owner
            now = time.time()
            owner._last_final_at = now
            # 软轮换：会话超过 SOFT_ROTATE_SECONDS 且刚完成一句断句，
            # 在句间无感轮换；只有到 MAX_SESSION_SECONDS 仍未断句才硬切。
            if owner._connected and (
                now - owner._session_start_time > owner.SOFT_ROTATE_SECONDS
            ):
                owner._needs_reconnect = True
        end_ms = int(sentence.get("end_time") or 0)
        # begin_time / words 用于把一条长句按说话人切开（见 turn_split.py）：
        # 实时模型只在静音处断句，一条 final 能覆盖几十秒、跨好几次换人。
        # words 不是所有模型都给，缺了就退回按语音时长比例分配。
        begin_ms = sentence.get("begin_time")
        self._on_result(
            text=text,
            speaker=speaker,
            is_final=is_final,
            end_ms=end_ms,
            begin_ms=None if begin_ms is None else int(begin_ms),
            words=sentence.get("words") or None,
        )


class AliyunASR(ASRBase):
    name = "阿里云实时语音识别"

    # 会话轮换：阿里云服务端约 20 分钟断开连接。
    #   软轮换 17 分钟：一旦刚收到 is_final=True（句间断点）就在句间无感换新会话；
    #   硬轮换 19 分 30 秒：仍未断句也必须换，避免服务端主动掐线造成转写黑洞。
    SOFT_ROTATE_SECONDS = 17 * 60
    MAX_SESSION_SECONDS = 19 * 60 + 30
    # 重连最大冷却间隔（指数退避封顶），消除断网时的重连风暴
    MAX_RECONNECT_COOLDOWN = 15.0

    def __init__(
        self,
        api_key,
        sample_rate=16000,
        model=DEFAULT_ALIYUN_ASR_MODEL,
        language_hints=None,
        vocabulary_id=None,
        debug=False,
        **_ignored,
    ):
        # **_ignored：兼容旧调用方传入的 diarization / speaker_count，静默丢弃
        # vocabulary_id：预编译热词列表 ID（专有名词库同步后传入）。
        dashscope.api_key = api_key
        self.sample_rate = sample_rate
        self.model = sanitize_option(model) or DEFAULT_ALIYUN_ASR_MODEL
        self.output_sample_rate = 8000 if self.model == _MODEL_8K else sample_rate
        self._downsampler = None
        if self.model == _MODEL_8K and sample_rate != 8000:
            if sample_rate != 16000:
                raise ValueError("Paraformer 8 kHz 转写需要 8 kHz 或 16 kHz 单声道 PCM 输入")
            self._downsampler = Pcm16Downsampler()
        self.name = f"阿里云 {self.model}"
        caps = asr_capabilities("aliyun", self.model)
        self.supports_lang = caps["supports_lang"]
        self.supports_hotwords = caps["supports_hotwords"]
        self.language_hints = resolve_aliyun_language_hints(self.model, language_hints)
        self.vocabulary_id = sanitize_option(vocabulary_id) if self.supports_hotwords else None
        self.debug = debug
        self._recognition = None
        self._on_result = None
        self._on_state = None
        self._running = False
        self._connected = False
        self._quota_exhausted = False
        self._needs_reconnect = False
        self._reconnect_pending_open = False
        self._session_start_time = 0.0
        # 断网指数退避：失败后冷却 2^n 秒（封顶 15s），冷却期内 send() 快速
        # 返回，不再出现每秒 25~50 次的重连风暴。
        self._reconnect_attempts = 0
        self._next_reconnect_at = 0.0
        # 最近一次 is_final 的时刻（软轮换判据）
        self._last_final_at = 0.0
        self._lock = threading.Lock()
        self._state_lock = threading.Lock()

    def set_state_callback(self, callback):
        """注册连接状态回调，用于向用户展示转写连接状态并重置时钟。"""
        self._on_state = callback

    def _notify_state(self, state, message="", *, quota_exhausted=False):
        # SDK 的错误回调与发送线程可能同时上报状态，额度错误须保留到本场结束。
        with self._state_lock:
            if self._quota_exhausted:
                return
            self._quota_exhausted = quota_exhausted
            if self._on_state:
                try:
                    self._on_state(state, message)
                except Exception:
                    pass

    def _build_recognition(self):
        kw = dict(
            model=self.model,
            format="pcm",
            sample_rate=self.output_sample_rate,
            callback=_Callback(self._on_result, owner=self, debug=self.debug),
        )
        if self.language_hints:
            kw["language_hints"] = self.language_hints
        # 官方实时接口支持 vocabulary_id；部分 SDK 版本也认 phrase_id
        if self.vocabulary_id and self.supports_hotwords:
            kw["vocabulary_id"] = self.vocabulary_id
            kw["phrase_id"] = self.vocabulary_id
        return Recognition(**kw)

    def check_connection(self):
        """等待服务端完成一次合成静音识别，检测鉴权和模型额度。"""
        with tempfile.TemporaryDirectory() as directory:
            pcm = Path(directory) / "silence.pcm"
            pcm.write_bytes(bytes(self.output_sample_rate * 2 // 5))
            result = self._build_recognition().call(str(pcm))
        if result.status_code != HTTPStatus.OK:
            reason = (
                _FREE_QUOTA_MESSAGE if result.code == _FREE_QUOTA_ERROR
                else result.message or "阿里云转写检测失败"
            )
            details = [self.model, result.code]
            if result.request_id:
                details.append(f"请求 ID {result.request_id}")
            raise RuntimeError(f"{' · '.join(detail for detail in details if detail)}。{reason}")

    def start(self, on_result):
        with self._lock:
            self._on_result = on_result
            self._running = True
            self._quota_exhausted = False
            self._needs_reconnect = False
            self._reconnect_pending_open = False
            self._reconnect_attempts = 0
            self._next_reconnect_at = 0.0
            self._last_final_at = 0.0
            if self._downsampler is not None:
                self._downsampler.reset()
            self._recognition = self._build_recognition()
            self._session_start_time = time.time()
            try:
                self._recognition.start()
            except Exception:
                if not self._quota_exhausted:
                    raise

    def _reconnect(self):
        old_rec = self._recognition
        self._recognition = None
        self._notify_state("reconnecting", "正在重建阿里云 ASR 流式会话…")
        if old_rec:
            try:
                old_rec.stop()
            except Exception:
                pass
        if not self._running or not self._on_result:
            return
        attempt = self._reconnect_attempts
        print("[阿里云] 正在重建 ASR 流式会话...")
        try:
            if self._downsampler is not None:
                self._downsampler.reset()
            self._recognition = self._build_recognition()
            self._session_start_time = time.time()
            self._last_final_at = 0.0
            self._needs_reconnect = False
            self._recognition.start()
        except Exception as exc:
            if self._quota_exhausted:
                return
            self._reconnect_attempts = attempt + 1
            self._next_reconnect_at = time.time() + min(
                2.0 ** self._reconnect_attempts, self.MAX_RECONNECT_COOLDOWN
            )
            self._needs_reconnect = True
            print(f"[阿里云] 重建连接失败: {exc}")
            self._notify_state("failed", f"重建连接失败: {exc}")
            return
        # 成功：清零退避；并在此刻（新会话已 start、准备接收首帧）同步
        # 发出 "reconnected" —— 上层的 on_asr_state 会立即重置录音时钟，
        # 彻底避免 on_open 晚到时把新会话已发送帧的时间轴抹掉。
        self._reconnect_attempts = 0
        self._next_reconnect_at = 0.0
        self._reconnect_pending_open = True
        self._notify_state("reconnected", "阿里云 ASR 会话已平滑轮换，时间轴已对齐")

    def send(self, pcm_bytes):
        with self._lock:
            if not self._running or self._quota_exhausted:
                return
            now = time.time()
            if now < self._next_reconnect_at:
                # 退避冷却期内：快速丢弃音频帧，录音由上层完整落盘，
                # 绝不每秒发起几十次注定失败的重连。
                return
            session_age = now - self._session_start_time
            if self._needs_reconnect or session_age > self.MAX_SESSION_SECONDS:
                self._reconnect()

            if self._recognition is None or self._quota_exhausted:
                return

            try:
                if self._downsampler is not None:
                    pcm_bytes = self._downsampler.process_pcm(pcm_bytes)
                if pcm_bytes:
                    self._recognition.send_audio_frame(pcm_bytes)
            except Exception as exc:
                print(f"[阿里云] 发送音频帧异常: {exc}")
                self._needs_reconnect = True

    def stop(self):
        """结束会话。**已经停了再停不算错。**"""
        with self._lock:
            self._running = False
            self._connected = False
            self._needs_reconnect = False
            self._reconnect_pending_open = False
            if self._recognition is None:
                return
            try:
                self._recognition.stop()
            except Exception as exc:
                print(f"[阿里云] 停止时忽略：{exc}")
            finally:
                self._recognition = None
