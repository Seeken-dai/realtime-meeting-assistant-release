"""
讯飞「实时语音转写大模型」适配器（基于星火大模型）。

鉴权与端点：
  - 端点：wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1
  - 凭证：XFYUN_LLM_ASR_APP_ID + XFYUN_LLM_ASR_KEY_ID + XFYUN_LLM_ASR_KEY_SECRET
          （appId 是开放平台应用 ID，与 accessKeyId 不是同一个）
  - 签名：除 signature 外所有参数按名升序，键值分别 URL 编码后拼接，
          HmacSHA1(accessKeySecret) → Base64
  - 音频：16kHz / 16bit / 单声道 PCM；每 40ms 发送 1280 字节。

官方文档：https://www.xfyun.cn/doc/spark/asr_llm/rtasr_llm.html
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import quote, urlencode

import websocket  # websocket-client

from base import ASRBase

_HOST = "office-api-ast-dx.iflyaisol.com"
_PATH = "/ast/communicate/v1"
_BASE = f"wss://{_HOST}{_PATH}"
_MAX_RECONNECT = 8      # 指数退避后累计约 2 分钟，超过则判定为长时间断网

# 中国时区：文档示例 utc 使用 +0800，错误码 35013=时区格式错误
_TZ_CN = timezone(timedelta(hours=8))

# TLS 证书校验：优先用 certifi 的 CA 包，缺包时回退系统默认验证。
# ⚠️ 绝不允许 CERT_NONE —— 那会关掉证书校验，转写音频在中间人攻击下可被窃听。
try:
    import certifi
    _SSL_OPTIONS = {"ca_certs": certifi.where()}
except ImportError:  # pragma: no cover - 依赖安装完整时不可达
    _SSL_OPTIONS = {}

_ERROR_HINTS = {
    "35013": "时区格式错误，请核对本机系统时间是否准确。",
    "37000": (
        "参数错误，按以下顺序排查：\n"
        "   ① 确认 XFYUN_LLM_ASR_APP_ID（应用 App ID）与 XFYUN_LLM_ASR_KEY_ID（Access Key ID）没有填反；\n"
        "   ② 确认 XFYUN_LLM_ASR_KEY_ID / XFYUN_LLM_ASR_KEY_SECRET 取自「实时语音转写大模型」服务页；\n"
        "   ③ 确认填写值没有多余空格或换行。"
    ),
    "10105": "鉴权失败，请核对控制台是否已开通「实时语音转写大模型」及 IP 白名单设置。",
    "11200": "该应用没有权限调用此服务，或免费额度已用完。",
    "11201": "当日调用次数超限（免费额度用尽）。",
}


def _url_encode(value: str) -> str:
    """文档要求键和值都做 urlencode；空格用 %20 而非 +。"""
    return quote(str(value), safe="")


class XfyunLlmASR(ASRBase):
    name = "讯飞实时语音转写大模型"

    def __init__(
        self,
        access_key_id,
        access_key_secret,
        app_id="",
        role_separation=True,
        lang="autodialect",
        debug=False,
    ):
        # strip 防止复制粘贴带入空格/换行导致签名失败
        self.llm_app_id = (app_id or "").strip()
        self.access_key_id = (access_key_id or "").strip()
        self.access_key_secret = (access_key_secret or "").strip()
        self.role_separation = role_separation
        self.lang = lang or "autodialect"
        self.debug = debug
        self._ws = None
        self._on_result = None
        self._recv_thread = None
        self._running = False
        self._last_speaker = None   # rl=0 表示角色未切换，需沿用上一个
        self._reconnect_lock = threading.Lock()
        self._reconnecting = False
        self._on_state = None       # 连接状态回调，供上层展示提示
        self._session_id: str | None = None
        self._warned_no_rl = False

    def _utc_now(self) -> str:
        # 示例：2025-09-04T15:38:07+0800（注意无冒号的时区）
        return datetime.now(_TZ_CN).strftime("%Y-%m-%dT%H:%M:%S%z")

    def _business_params(self) -> dict:
        """参与签名的业务参数（不含 signature）。"""
        if not self.llm_app_id:
            raise RuntimeError(
                f"{self.name} 缺少 appId。请在设置页填写 XFYUN_LLM_ASR_APP_ID"
                "（开放平台应用 ID，与 Access Key ID 不同）。"
            )
        if not self.access_key_id or not self.access_key_secret:
            raise RuntimeError(
                f"{self.name} 缺少 accessKeyId / accessKeySecret。"
                "请在控制台「实时语音转写大模型」服务页获取。"
            )
        params = {
            "accessKeyId": self.access_key_id,
            "appId": self.llm_app_id,
            "uuid": uuid.uuid4().hex,
            "utc": self._utc_now(),
            "audio_encode": "pcm_s16le",
            "lang": self.lang or "autodialect",
            "samplerate": "16000",
        }
        if self.role_separation:
            params["role_type"] = "2"  # 实时角色分离（盲分）
        return params

    def _sign_params(self) -> dict:
        """
        signature 生成（官方）：
        1. 除 signature 外参数按参数名升序
        2. 键、值分别 URL 编码后按 key=value& 拼接
        3. HmacSHA1(accessKeySecret) → Base64
        """
        params = self._business_params()
        base_string = "&".join(
            f"{_url_encode(k)}={_url_encode(params[k])}"
            for k in sorted(params)
        )
        signature = base64.b64encode(
            hmac.new(
                self.access_key_secret.encode("utf-8"),
                base_string.encode("utf-8"),
                hashlib.sha1,
            ).digest()
        ).decode("utf-8")
        params["signature"] = signature
        if self.debug:
            print(f"[{self.name}] baseString={base_string}")
            print(f"[{self.name}] signature={signature}")
        return params

    def _build_url(self) -> str:
        # 查询串同样需要对键值编码（urlencode 默认 quote_via 会把空格变 +，用 quote）
        return f"{_BASE}?{urlencode(self._sign_params(), quote_via=quote)}"

    def _handshake_ok(self, handshake) -> bool:
        # 文档：action=started 表示握手；code 为 0 / "0" 也可
        if handshake.get("action") == "started":
            sid = handshake.get("sid") or handshake.get("sessionId")
            if sid:
                self._session_id = str(sid)
            return True
        if handshake.get("action") == "error":
            return False
        code = handshake.get("code")
        if code in (0, "0", None) and "error" not in handshake:
            sid = handshake.get("sid") or handshake.get("sessionId")
            if sid:
                self._session_id = str(sid)
            return True
        return False

    def start(self, on_result):
        self._on_result = on_result
        self._ws = websocket.create_connection(
            self._build_url(), sslopt=dict(_SSL_OPTIONS)
        )
        handshake = json.loads(self._ws.recv())
        if not self._handshake_ok(handshake):
            code = handshake.get("code")
            hint = _ERROR_HINTS.get(str(code), "")
            try:
                self._ws.close()
            except Exception:
                pass
            self._ws = None
            raise RuntimeError(
                f"{self.name} 握手失败: {handshake}"
                + (f"\n\n👉 排查建议：{hint}" if hint else "")
            )
        print(f"[{self.name}] 连接已建立")
        self._running = True
        self._recv_thread = threading.Thread(target=self._recv_loop, daemon=True)
        self._recv_thread.start()

    def _recv_loop(self):
        while self._running:
            ws = self._ws
            if ws is None:
                return
            try:
                raw = ws.recv()
            except Exception as exc:
                if self._running:
                    self._handle_disconnect(f"连接中断：{str(exc)[:60]}")
                return
            if not raw:
                continue
            reason = self._dispatch_message(json.loads(raw))
            if reason is not None:
                if self._running:
                    self._handle_disconnect(reason)
                return

    def _handle_disconnect(self, reason):
        """转写连接断开时自动重连（PRD TRS-6）。

        ⚠️ 录音绝不能因此中断 —— 上层的采集循环独立运行，
        这里只负责把转写通道拉回来。重连期间 send() 静默丢弃音频，
        断档部分转写会缺失，但录音文件完整，会后仍可补听。
        """
        with self._reconnect_lock:
            if self._reconnecting or not self._running:
                return
            self._reconnecting = True
        self._notify_state("disconnected", reason)
        threading.Thread(
            target=self._reconnect_loop,
            args=(reason,),
            daemon=True,
        ).start()

    def _reconnect_loop(self, _reason):
        delay = 1.0
        attempt = 0
        while self._running and attempt < _MAX_RECONNECT:
            attempt += 1
            time.sleep(delay)
            delay = min(delay * 2, 15)      # 指数退避，避免雪崩
            if not self._running:
                break
            try:
                ws = websocket.create_connection(
                    self._build_url(),
                    sslopt=dict(_SSL_OPTIONS),
                    timeout=10,
                )
                handshake = json.loads(ws.recv())
                if not self._handshake_ok(handshake):
                    ws.close()
                    raise RuntimeError(str(handshake))
                with self._reconnect_lock:
                    self._ws = ws
                    self._reconnecting = False
                self._notify_state("reconnected", f"第 {attempt} 次重连成功")
                self._recv_thread = threading.Thread(
                    target=self._recv_loop, daemon=True
                )
                self._recv_thread.start()
                return
            except Exception as exc:
                self._notify_state(
                    "reconnecting",
                    f"第 {attempt} 次重连失败（{str(exc)[:40]}），{delay:.0f}s 后重试",
                )
        with self._reconnect_lock:
            self._reconnecting = False
        self._notify_state("failed", f"重连 {attempt} 次仍失败，转写已停止（录音继续）")

    def _notify_state(self, state, message):
        print(f"[讯飞大模型] {state}: {message}")
        if self._on_state:
            try:
                self._on_state(state, message)
            except Exception:
                pass

    @staticmethod
    def _is_final_type(type_val):
        """type: 0=最终结果, 1=中间结果。

        大模型版线上常返回数字 0/1，部分版本为字符串 "0"/"1"。
        """
        return type_val in (0, "0") or str(type_val).strip() == "0"

    @staticmethod
    def _normalize_rl(rl):
        """角色编号：非 0 表示切换到该说话人；0/空表示沿用上一个。"""
        if rl is None or rl == "":
            return None
        try:
            n = int(float(rl))
        except (TypeError, ValueError):
            s = str(rl).strip()
            return s if s and s != "0" else None
        if n == 0:
            return None
        return str(n)

    def _parse_result(self, data_str):
        if not data_str:
            return
        if isinstance(data_str, dict):
            data = data_str
        else:
            data = json.loads(data_str)
        if self.debug:
            print(f"\n\033[90m[原始返回] {json.dumps(data, ensure_ascii=False)}\033[0m")
        cn = data.get("cn") if isinstance(data, dict) else None
        if not cn and isinstance(data, dict) and "st" in data:
            st = data.get("st") or {}
        else:
            st = (cn or {}).get("st") or {}
        is_final = self._is_final_type(st.get("type"))
        end_ms = int(st.get("ed") or 0)

        # 展平为 (词, 角色) 序列。每个 ws 里 cw[0] 是最优候选。
        # rl 优先取词级；部分返回会把角色挂在 ws 上。
        tokens = []
        for rt in st.get("rt", []) or []:
            for ws_ in rt.get("ws", []) or []:
                cw_list = ws_.get("cw") or []
                if not cw_list:
                    continue
                cw = cw_list[0]
                rl = cw.get("rl")
                if rl in (None, "", 0, "0"):
                    rl = ws_.get("rl")
                tokens.append((cw.get("w", ""), rl))

        # ⚠️ 关键：一个分段内部可能发生角色切换（rl 由 0 变为新编号），
        #    必须按切换点把分段拆成多段，否则切换前的字会被错误归给新说话人。
        runs = []            # [(speaker, text), ...]
        cur_speaker = self._last_speaker
        cur_text = []
        saw_explicit_role = False
        for word, rl in tokens:
            new_speaker = self._normalize_rl(rl)
            if new_speaker is not None:
                saw_explicit_role = True
                if new_speaker != cur_speaker and cur_text:
                    runs.append((cur_speaker, "".join(cur_text)))
                    cur_text = []
                cur_speaker = new_speaker
            cur_text.append(word)
        if cur_text:
            runs.append((cur_speaker, "".join(cur_text)))

        if cur_speaker is not None:
            if is_final or self._last_speaker is None or saw_explicit_role:
                self._last_speaker = cur_speaker

        for speaker, text in runs:
            text = text.strip()
            if text and self._on_result is not None:
                self._on_result(
                    text=text,
                    speaker=speaker,
                    is_final=is_final,
                    end_ms=end_ms,
                )

    def _dispatch_message(self, msg):
        """兼容 action / msg_type 两种封装。

        文档 2.3 表：action + data(string)；
        示例 JSON：msg_type/res_type + data(object)。
        """
        if not isinstance(msg, dict):
            return None
        action = msg.get("action") or msg.get("msg_type")
        res_type = msg.get("res_type")
        if action == "error" or res_type == "frc":
            print(f"[讯飞大模型] 错误: {msg}")
            code = msg.get("code") or ""
            desc = msg.get("desc") or msg.get("data", {})
            if isinstance(desc, dict):
                desc = desc.get("desc") or desc
            return f"服务端错误 {code}：{desc}"
        if action in ("result", "asr") or res_type == "asr":
            data = msg.get("data", "")
            if isinstance(data, str) and data.strip():
                try:
                    data = json.loads(data)
                except json.JSONDecodeError:
                    pass
            if isinstance(data, dict):
                self._parse_result(data)
            elif data:
                self._parse_result(data)
            if self.debug and isinstance(data, dict):
                st = (data.get("cn") or {}).get("st") or data.get("st") or {}
                rls = []
                for rt in st.get("rt") or []:
                    for ws_ in rt.get("ws") or []:
                        for cw in ws_.get("cw") or []:
                            if "rl" in cw:
                                rls.append(cw.get("rl"))
                if self.role_separation and not any(
                    self._normalize_rl(r) for r in rls
                ):
                    if not self._warned_no_rl:
                        self._warned_no_rl = True
                        print(
                            f"[{self.name}] 已开 role_type=2 但结果中未见有效 rl。"
                            "请确认控制台已开通角色分离；若仅一人说话属正常。"
                        )
        return None

    def set_state_callback(self, callback):
        """注册连接状态回调，用于向用户展示“转写已断开/重连中”。"""
        self._on_state = callback

    def send(self, pcm_bytes):
        # 重连期间静默丢弃：录音由上层独立保存，不受影响
        with self._reconnect_lock:
            if self._reconnecting or self._ws is None:
                return
            ws = self._ws
        try:
            ws.send(pcm_bytes, opcode=websocket.ABNF.OPCODE_BINARY)
        except Exception as exc:
            if self._running:
                self._handle_disconnect(f"发送失败：{str(exc)[:60]}")

    def stop(self):
        """幂等关闭连接；重复调用不抛异常。"""
        self._running = False
        with self._reconnect_lock:
            ws = self._ws
            self._ws = None
        if ws is None:
            return
        try:
            payload = {"end": True}
            if self._session_id:
                payload["sessionId"] = self._session_id
            ws.send(json.dumps(payload))
        except Exception:
            pass
        try:
            ws.close()
        except Exception:
            pass
