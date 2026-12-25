"""Validate Paraformer file requests and the recording time axis without cloud calls."""

import io
import json
import tempfile
import wave
from email.parser import BytesParser
from email.policy import default
from pathlib import Path
from unittest.mock import patch

import httpx

from asr_aliyun_file import transcribe_recording


class BailianStub:
    upload_host = "https://dashscope-file-test.oss-cn-beijing.aliyuncs.com"
    result_url = "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/result.json"
    workspace = "test-space.cn-beijing.maas.aliyuncs.com"

    def __init__(self, model, *, limit_mb=100, submit_code=None, task_code=None):
        self.model = model
        self.limit_mb = limit_mb
        self.submit_code = submit_code
        self.task_code = task_code
        self.uploads = []
        self.polls = 0
        self.submits = 0
        self.object_key = None

    def __call__(self, request):
        url = request.url
        if url.path == "/api/v1/uploads":
            assert url.host == "dashscope.aliyuncs.com"
            assert request.headers["Authorization"] == "Bearer test-key"
            assert url.params["model"] == self.model and url.params["action"] == "getPolicy"
            return httpx.Response(200, json={"data": {
                "upload_host": self.upload_host,
                "upload_dir": "dashscope-instant/test/folder",
                "oss_access_key_id": "test-oss-key",
                "signature": "test-signature",
                "policy": "test-policy",
                "max_file_size_mb": self.limit_mb,
            }})
        if url.host == httpx.URL(self.upload_host).host:
            assert "Authorization" not in request.headers
            headers = f"Content-Type: {request.headers['Content-Type']}\r\n\r\n".encode()
            parts = {
                part.get_param("name", header="content-disposition"): part.get_payload(decode=True)
                for part in BytesParser(policy=default).parsebytes(headers + request.read()).iter_parts()
            }
            assert parts["x-oss-object-acl"] == b"private"
            assert b"private-meeting" not in parts["key"]
            self.object_key = parts["key"].decode()
            with wave.open(io.BytesIO(parts["file"]), "rb") as wav:
                self.uploads.append((wav.getframerate(), wav.getnframes()))
            return httpx.Response(200)
        if url.path == "/api/v1/services/audio/asr/transcription":
            assert url.host == self.workspace
            assert request.headers["Authorization"] == "Bearer test-key"
            assert request.headers["X-DashScope-Async"] == "enable"
            assert request.headers["X-DashScope-OssResourceResolve"] == "enable"
            body = json.loads(request.read())
            assert body["model"] == self.model
            assert body["input"]["file_urls"] == [f"oss://{self.object_key}"]
            assert body["parameters"]["timestamp_alignment_enabled"] is True
            assert ("language_hints" in body["parameters"]) == (self.model == "paraformer-v2")
            self.submits += 1
            if self.submit_code:
                return httpx.Response(403, json={"code": self.submit_code, "request_id": "quota-test"})
            return httpx.Response(200, json={"output": {"task_id": "task-1"}})
        if url.path == "/api/v1/tasks/task-1":
            assert url.host == self.workspace and request.method == "POST"
            self.polls += 1
            if self.polls == 1:
                return httpx.Response(200, json={"output": {"task_status": "RUNNING"}})
            result = {"subtask_status": "SUCCEEDED", "transcription_url": self.result_url}
            if self.task_code:
                result = {"subtask_status": "FAILED", "code": self.task_code}
            return httpx.Response(200, json={"request_id": "task-test", "output": {
                "task_status": "SUCCEEDED",
                "results": [result],
            }})
        assert str(url) == self.result_url and "Authorization" not in request.headers
        return httpx.Response(200, json={"transcripts": [{"sentences": [
            {"text": "你好。", "begin_time": 10, "end_time": 90},
        ]}]})


def run(stub, filename):
    client = httpx.Client(transport=httpx.MockTransport(stub))
    with (
        patch("asr_aliyun_file._cfg", side_effect=lambda name, *a, **kw: {
            "ALIYUN_ASR_KEY": "test-key",
            "ALIYUN_ASR_FILE_HOST": stub.workspace,
        }[name]),
        patch("asr_aliyun_file.httpx.Client", return_value=client),
        patch("asr_aliyun_file._POLL_SECONDS", 0),
    ):
        return transcribe_recording(stub.model, filename, 1000, speaker_id="me")


def assert_failure(stub, filename, *parts):
    try:
        run(stub, filename)
    except RuntimeError as exc:
        assert all(part in str(exc) for part in parts), exc
    else:
        raise AssertionError("阿里云错误被忽略")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        filename = Path(temp) / "private-meeting.wav"
        with wave.open(str(filename), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            wav.writeframes(b"\0\0" * 24000)
        original = filename.read_bytes()

        wideband = BailianStub("paraformer-v2")
        rows = run(wideband, filename)
        assert wideband.uploads == [(16000, 24000)]
        assert rows == [{
            "id": "post-me-1", "text": "你好。", "speaker": "我", "speakerId": "me",
            "isFinal": True, "at": 1090, "audioStartMs": 10, "audioEndMs": 90,
        }]

        narrowband = BailianStub("paraformer-8k-v2", limit_mb=0.02)
        rows = run(narrowband, filename)
        assert narrowband.uploads == [(8000, 8000), (8000, 4000)]
        assert [row["audioStartMs"] for row in rows] == [10, 1010]
        assert [row["at"] for row in rows] == [1090, 2090]
        assert filename.read_bytes() == original

        blocked = BailianStub("paraformer-v2", submit_code="AllocationQuota.FreeTierOnly")
        assert_failure(blocked, filename, "paraformer-v2", "AllocationQuota.FreeTierOnly", "quota-test")
        assert (blocked.submits, blocked.polls) == (1, 0)
        failed = BailianStub("paraformer-v2", task_code="InvalidFile.DownloadFailed")
        assert_failure(failed, filename, "InvalidFile.DownloadFailed", "task-test")
        silent = BailianStub("paraformer-v2", task_code="SUCCESS_WITH_NO_VALID_FRAGMENT")
        assert run(silent, filename) == []
    print("ok: Aliyun file uploads, model rates, task polling, recording offsets and quota errors")
