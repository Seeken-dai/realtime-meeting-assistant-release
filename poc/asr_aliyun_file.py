"""阿里云百炼 Paraformer 录音文件转写。"""

import re
import tempfile
import time
import wave
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import httpx

from audio_dsp import Pcm16Downsampler
from providers import _cfg, sanitize_option

DEFAULT_FILE_MODEL = "paraformer-v2"
FILE_MODELS = {"paraformer-v2": 16000}
# 已废弃的 8 kHz 窄带模型仅保留向后兼容回退，不再作为默认推荐项。
_LEGACY_FILE_MODELS = {"paraformer-8k-v2": 8000}
_PUBLIC_HOST = "dashscope.aliyuncs.com"
_POLL_SECONDS = 5
_MAX_WAIT_SECONDS = 45 * 60
_EMPTY_AUDIO_CODES = {"SUCCESS_WITH_NO_VALID_FRAGMENT", "ASR_RESPONSE_HAVE_NO_WORDS"}


def _api_base(host):
    host = str(host).strip().lower().removeprefix("https://").rstrip("/")
    if host != _PUBLIC_HOST and not re.fullmatch(r"[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com", host):
        raise ValueError("会后转写 API Host 需使用百炼北京入口或北京工作空间专属域名")
    return f"https://{host}/api/v1"


def _oss_url(value):
    url = urlsplit(value)
    if (
        url.scheme != "https" or not (url.hostname or "").endswith(".oss-cn-beijing.aliyuncs.com")
        or url.username or url.password or url.port not in (None, 443)
    ):
        raise RuntimeError("百炼返回的录音上传或结果下载地址无效")
    return value


class _FileTranscription:
    def __init__(self, http, model, api_key, host):
        self.http = http
        self.model = model
        self.base = _api_base(host)
        self.headers = {"Authorization": f"Bearer {api_key}"}

    def _error(self, step, *fields):
        detail = " · ".join(
            str(field) for field in fields
            if field and re.fullmatch(r"[\w.-]{1,128}", str(field))
        )
        if "AllocationQuota.FreeTierOnly" in fields:
            step += "，百炼拒绝了本次免费额度调用，请核对该模型额度和 API Key 所属工作空间"
        return RuntimeError(f"{self.model} · {step}" + (f"（{detail}）" if detail else ""))

    def _json(self, response, step):
        try:
            data = response.json()
        except ValueError:
            data = {}
        if response.is_success and isinstance(data, dict) and data:
            return data
        details = data if isinstance(data, dict) else {}
        raise self._error(step, response.status_code, details.get("code"), details.get("request_id"))

    def upload_policy(self):
        response = self.http.get(
            f"https://{_PUBLIC_HOST}/api/v1/uploads",
            headers=self.headers,
            params={"action": "getPolicy", "model": self.model},
        )
        return self._json(response, "获取录音上传凭证失败")["data"]

    def transcribe(self, wav_path, policy):
        name = f"{uuid4().hex}.wav"
        key = f"{policy['upload_dir'].rstrip('/')}/{name}"
        with wav_path.open("rb") as audio:
            response = self.http.post(
                _oss_url(policy["upload_host"]),
                data={
                    "OSSAccessKeyId": policy["oss_access_key_id"],
                    "Signature": policy["signature"],
                    "policy": policy["policy"],
                    "x-oss-object-acl": "private",
                    "x-oss-forbid-overwrite": "true",
                    "key": key,
                    "success_action_status": "200",
                },
                files={"file": (name, audio, "audio/wav")},
            )
        if not response.is_success:
            raise self._error("上传录音失败", response.status_code, response.headers.get("x-oss-request-id"))

        parameters = {"channel_id": [0], "timestamp_alignment_enabled": True}
        if self.model == "paraformer-v2":
            parameters["language_hints"] = ["zh", "en"]
        response = self.http.post(
            f"{self.base}/services/audio/asr/transcription",
            headers={
                **self.headers,
                "X-DashScope-Async": "enable",
                "X-DashScope-OssResourceResolve": "enable",
            },
            json={
                "model": self.model,
                "input": {"file_urls": [f"oss://{key}"]},
                "parameters": parameters,
            },
        )
        task = self._json(response, "提交会后转写失败")
        task_id = str(task.get("output", {}).get("task_id") or "")
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", task_id):
            raise self._error("百炼未返回转写任务 ID", task.get("request_id"))

        deadline = time.monotonic() + _MAX_WAIT_SECONDS
        while time.monotonic() < deadline:
            response = self.http.post(f"{self.base}/tasks/{task_id}", headers=self.headers)
            status = self._json(response, "查询会后转写失败")
            output = status.get("output", status)
            if output.get("task_status") not in ("PENDING", "RUNNING"):
                break
            time.sleep(_POLL_SECONDS)
        else:
            raise self._error("等待会后转写超时", task_id)

        result = next(iter(output.get("results") or []), {})
        code = result.get("code") or output.get("code") or status.get("code")
        if code in _EMPTY_AUDIO_CODES:
            return {"transcripts": []}
        if output.get("task_status") != "SUCCEEDED" or result.get("subtask_status") != "SUCCEEDED":
            raise self._error("会后转写任务失败", code, status.get("request_id"), task_id)
        response = self.http.get(_oss_url(result["transcription_url"]))
        return self._json(response, "下载会后转写结果失败")


def transcribe_recording(model, filename, started_at, *, speaker_id=None, scratch_dir=None):
    """提交私有录音并把各分段的句级时间戳映射回完整录音。"""
    api_key = _cfg("ALIYUN_ASR_KEY", "ALIYUN_API_KEY")
    if not api_key:
        raise ValueError("请在设置中填写阿里云 API Key")
    host = _cfg("ALIYUN_ASR_FILE_HOST", default=_PUBLIC_HOST)
    model = sanitize_option(model) or DEFAULT_FILE_MODEL
    target_rate = FILE_MODELS.get(model) or _LEGACY_FILE_MODELS.get(model)
    if target_rate is None:
        raise ValueError(f"不支持的阿里云会后转写模型：{model}")
    filename = Path(filename)
    rows = []

    try:
        with (
            wave.open(str(filename), "rb") as source,
            httpx.Client(timeout=httpx.Timeout(60, connect=15)) as http,
            tempfile.TemporaryDirectory(dir=scratch_dir) as directory,
        ):
            source_rate = source.getframerate()
            source_fmt = source.getnchannels(), source.getsampwidth(), source_rate
            if source_fmt not in ((1, 2, 16000), (1, 2, 8000)):
                raise ValueError("阿里云会后转写需要 16 kHz 或 8 kHz 单声道 PCM16 录音")
            output_rate = min(target_rate, source_rate)
            resampler = Pcm16Downsampler() if output_rate < source_rate else None
            client = _FileTranscription(http, model, api_key, host)
            frames = source.getnframes()
            offset = 0
            while offset < frames:
                policy = client.upload_policy()
                limit_mb = float(policy.get("max_file_size_mb") or 1000)
                max_seconds = min(12 * 3600, int((min(limit_mb, 1000) * 1_000_000 - 44) / (2 * output_rate)))
                if max_seconds <= 0:
                    raise ValueError("百炼临时上传的文件大小限制无效")
                count = min(frames - offset, max_seconds * source_rate)
                if offset == 0 and count == frames and not resampler:
                    upload = filename
                else:
                    upload = Path(directory) / "track.wav"
                    with wave.open(str(upload), "wb") as clip:
                        clip.setparams((1, 2, output_rate, 0, "NONE", "not compressed"))
                        for start in range(0, count, source_rate):
                            pcm = source.readframes(min(source_rate, count - start))
                            clip.writeframesraw(resampler.process_pcm(pcm) if resampler else pcm)

                result = client.transcribe(upload, policy)
                offset_ms = round(1000 * offset / source_rate)
                duration_ms = round(1000 * count / source_rate)
                _append_sentences(rows, result, started_at, offset_ms, duration_ms, speaker_id)
                offset += count
    except httpx.RequestError as exc:
        raise RuntimeError(f"{model} · 阿里云会后转写网络请求失败（{type(exc).__name__}）") from None
    return rows


def _append_sentences(rows, result, started_at, offset_ms, duration_ms, speaker_id):
    for track in result["transcripts"]:
        for sentence in track.get("sentences") or []:
            text = (sentence.get("text") or "").strip()
            begin = sentence.get("begin_time")
            end = sentence.get("end_time")
            if not text or not isinstance(begin, (int, float)) or not isinstance(end, (int, float)):
                continue
            begin = max(0, round(begin))
            end = min(duration_ms, round(end))
            if end <= begin:
                continue
            rows.append({
                "id": f"post-{speaker_id or 'mixed'}-{len(rows) + 1}",
                "text": text,
                "speaker": "我" if speaker_id == "me" else "未知说话人",
                "speakerId": speaker_id,
                "isFinal": True,
                "at": started_at + offset_ms + end,
                "audioStartMs": offset_ms + begin,
                "audioEndMs": offset_ms + end,
            })
