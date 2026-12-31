"""服务探测与供应商配置回归测试（不联网、不读取真实凭证）。"""

import io
from contextlib import redirect_stdout
from unittest.mock import patch

import providers
import service_check
import suggest
from model_catalog import FALLBACK_MODEL_CANDIDATES


class _FakeModels:
    def __init__(self, items=None, error=None):
        self.items = items or []
        self.error = error

    def list(self):
        if self.error:
            raise RuntimeError(self.error)
        return {"data": self.items}


class _FakeClient:
    def __init__(self, models):
        self.models = models

    def with_options(self, **_kwargs):
        return self


class _FakeEngine:
    label = "Fake"

    def __init__(self, items=None, error=None):
        self.model = "gemini-3.6-flash"
        self._client = _FakeClient(_FakeModels(items, error))
        self.calls = []

    def _call(self, _system, _user):
        self.calls.append(self.model)
        if self.model == "gemini-2.5-flash":
            raise RuntimeError("model unavailable")
        return "正常"


def test_pruned_providers_and_defaults():
    assert providers.DEFAULT_ASR_PROVIDER == "aliyun"
    assert providers.DEFAULT_LLM_PROVIDER == "aliyun"
    assert providers.DEFAULT_ALIYUN_ASR_MODEL == "paraformer-realtime-v2"
    assert list(providers.ASR_PROVIDERS) == ["aliyun", "xfyun-llm", "local"]
    assert list(providers.ALIYUN_REALTIME_ASR_MODELS) == [
        "paraformer-realtime-v2",
        "fun-asr-realtime",
        "qwen3-asr-flash-realtime",
        "qwen-audio-3.1-asr-flash-streaming",
    ]
    assert list(suggest.PROVIDERS.keys()) == [
        "aliyun",
        "gemini",
        "deepseek",
        "custom",
    ]
    assert suggest.PROVIDERS["aliyun"]["model"] == "qwen-flash"
    assert suggest.PROVIDERS["gemini"]["model"] == "gemini-3.1-flash-lite"
    assert suggest.PROVIDERS["deepseek"]["model"] == "deepseek-flash"
    assert set(FALLBACK_MODEL_CANDIDATES.keys()) == set(suggest.PROVIDERS.keys())
    assert FALLBACK_MODEL_CANDIDATES["aliyun"] == [
        "qwen3.5-flash", "qwen-flash", "qwen-plus", "qwen-max"
    ]
    assert FALLBACK_MODEL_CANDIDATES["deepseek"] == ["deepseek-flash", "deepseek-v4-pro"]

    # sanitize_option 清理空值与占位符
    for raw in (None, "", "   ", "null", "NULL", "undefined", "None"):
        assert providers.sanitize_option(raw) is None
    assert providers.sanitize_option("  qwen-flash  ") == "qwen-flash"

    # 已移除供应商明确报错
    for removed_asr in ("xfyun", "volcano", "tencent", "mimo"):
        try:
            providers.build_asr(provider=removed_asr)
        except SystemExit as exc:
            assert removed_asr in str(exc)
        else:
            raise AssertionError(f"removed ASR {removed_asr} should fail")

    for removed_llm in ("xfyun", "xfyun-x1.5", "xfyun-x2", "xfyun-x2-flash", "mimo", "zhipu", "moonshot", "grok"):
        try:
            providers.build_llm(kb=None, provider=removed_llm)
        except SystemExit as exc:
            assert removed_llm in str(exc)
        else:
            raise AssertionError(f"removed LLM {removed_llm} should fail")

    # describe 支持 xfyun-llm 和 local
    for asr_id, expected in (
        ("aliyun", "阿里云"),
        ("xfyun-llm", "讯飞实时转写大模型"),
        ("local", "本地转写"),
    ):
        buf = io.StringIO()
        with patch.object(providers, "_cfg", side_effect=lambda k, *a, **kw: {
            "ASR_PROVIDER": asr_id,
            "LLM_PROVIDER": "aliyun",
        }.get(k, kw.get("default"))), redirect_stdout(buf):
            providers.describe()
        output = buf.getvalue()
        assert expected in output and "本地关键词" in output, output


def test_status_honors_aliyun_asr_model_and_capabilities():
    payloads = []
    fake_cfg = {
        "ALIYUN_ASR_KEY": "test-asr-key",
        "ALIYUN_LLM_KEY": "test-llm-key",
        "ASR_PROVIDER": "aliyun",
        "LLM_PROVIDER": "aliyun",
    }

    def fake_cfg_fn(name, *fallbacks, default=None):
        for k in (name,) + fallbacks:
            if k in fake_cfg:
                return fake_cfg[k]
        return default

    with (
        patch.object(providers, "_cfg", side_effect=fake_cfg_fn),
        patch.object(providers, "_cfg_traced", side_effect=lambda name, *f: (fake_cfg_fn(name, *f), name)),
        patch.object(service_check, "out", side_effect=payloads.append),
    ):
        service_check.status(asr_provider="aliyun", asr_model="fun-asr-realtime")
        p1 = payloads[-1]
        assert p1["asr"]["provider"] == "aliyun"
        assert p1["asr"]["model"] == "fun-asr-realtime"
        assert p1["asr"]["ok"] is True
        assert p1["asr"]["supportsHotwords"] is True
        assert p1["asr"]["supportsLang"] is True
        assert p1["asr"]["options"] == ["aliyun", "xfyun-llm", "local"]
        assert p1["retrieval"]["backend"] == "local"
        assert [row["id"] for row in p1["providers"]] == [
            "aliyun", "gemini", "deepseek", "custom"
        ]

        service_check.status(asr_provider="aliyun", asr_model="qwen3-asr-flash-realtime")
        p2a = payloads[-1]
        assert p2a["asr"]["model"] == "qwen3-asr-flash-realtime"
        assert p2a["asr"]["supportsHotwords"] is False
        assert p2a["asr"]["supportsLang"] is False

        service_check.status(asr_provider="aliyun", asr_model="qwen-audio-3.1-asr-flash-streaming")
        p2 = payloads[-1]
        assert p2["asr"]["model"] == "qwen-audio-3.1-asr-flash-streaming"
        assert p2["asr"]["supportsHotwords"] is False
        assert p2["asr"]["supportsLang"] is False

        service_check.status(asr_provider="xfyun-llm")
        p3 = payloads[-1]
        assert p3["asr"]["provider"] == "xfyun-llm"
        assert p3["asr"]["ok"] is False
        assert p3["asr"]["supportsHotwords"] is False
        assert p3["asr"]["supportsLang"] is True


def test_catalog_is_dynamic_and_filters_non_text_models():
    engine = _FakeEngine([
        {"id": "gemini-3.6-flash"},
        {"id": "gemini-new-flash"},
        {"id": "gemini-embedding-2-preview"},
        {"id": "gemini-new-flash"},
    ])
    original_build = service_check.providers.build_llm
    original_out = service_check.out
    payloads = []
    try:
        service_check.providers.build_llm = lambda **_kwargs: engine
        service_check.out = payloads.append
        service_check.probe_llm("gemini")
    finally:
        service_check.providers.build_llm = original_build
        service_check.out = original_out

    payload = payloads[-1]
    assert payload["source"] == "catalog"
    assert [row["model"] for row in payload["results"]] == [
        "gemini-3.6-flash", "gemini-new-flash"
    ]
    assert payload["results"][0]["verified"] is True
    assert payload["results"][1]["verified"] is False
    assert engine.calls == ["gemini-3.6-flash"]


def test_catalog_failure_uses_runtime_fallback_candidates():
    engine = _FakeEngine(error="404 models endpoint")
    original_build = service_check.providers.build_llm
    original_out = service_check.out
    payloads = []
    try:
        service_check.providers.build_llm = lambda **_kwargs: engine
        service_check.out = payloads.append
        service_check.probe_llm("gemini")
    finally:
        service_check.providers.build_llm = original_build
        service_check.out = original_out

    payload = payloads[-1]
    assert payload["source"] == "fallback"
    assert payload["discoveryError"] == "404 models endpoint"
    expected = [engine.model] + [
        model for model in FALLBACK_MODEL_CANDIDATES["gemini"]
        if model != engine.model
    ]
    assert [row["model"] for row in payload["results"]] == expected
    assert all(row["source"] == "fallback" for row in payload["results"])


def test_meeting_benchmark():
    engine = suggest.SuggestionEngine(
        kb=service_check._BenchKB(),
        api_key="offline",
        provider="gemini",
        model="mock-model",
    )
    prompts = []

    def mock_call(system, user, timeout=None):
        prompts.append((system, user, timeout))
        if len(prompts) == 1:
            raise TimeoutError("timed out")
        return '{"suggestions":[{"intent":"确认","script":"先确认具体的审批要求。","type":"clarify"}]}'

    with (
        patch.object(service_check.providers, "build_llm", return_value=engine),
        patch.object(engine, "_call_once", side_effect=mock_call),
        patch.object(service_check, "out") as out,
    ):
        service_check.bench(provider="gemini", model="mock-model")
    row = out.call_args.args[0]["results"][0]
    assert len(prompts) == row["samples"] == 4
    assert row["timeouts"] == 1 and row["successes"] == 3 and not row["ok"]
    assert all("grounded" in system and len(user) > 1000 and timeout == 22 for system, user, timeout in prompts)
    assert "产品功能清单.md" in prompts[2][1]
    assert "产品功能清单.md" not in prompts[1][1]
    for claim in ["系统无区块链存证功能", "标准功能无区块链模块", "系统无内置区块链模块"]:
        result = suggest._validate([dict(type="advisory", script=claim)], [])
        assert result[0]["type"] == "clarify" and result[0]["script"] != claim


def main():
    test_pruned_providers_and_defaults()
    test_status_honors_aliyun_asr_model_and_capabilities()
    test_meeting_benchmark()
    test_catalog_is_dynamic_and_filters_non_text_models()
    test_catalog_failure_uses_runtime_fallback_candidates()
    print("service check tests passed")


if __name__ == "__main__":
    main()
