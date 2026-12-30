"""
服务工厂 —— 把「语音识别」「建议模型」「知识库检索」三类服务解耦。

设计原则：三者独立配置、独立故障。任一家欠费或宕机，只影响它那一环。
知识库检索固定使用本地 BM25 + 中文字符二元组，零云端 API 依赖。

优先级：环境变量（桌面端设置页注入）> config.py（可选）> 默认值。
"""

import os
import sys
import types

import audio_constants

try:
    import config
except ImportError:
    # 桌面端把密钥存在 userData，不再要求存在 poc/config.py
    config = types.SimpleNamespace(
        SAMPLE_RATE=audio_constants.SAMPLE_RATE,
        CHANNELS=audio_constants.CHANNELS,
        FRAME_MS=audio_constants.FRAME_MS,
    )

# 记录各服务实际使用的密钥来源变量，供诊断输出（不打印明文）
LAST_KEY_SOURCE = {}

_PLACEHOLDER_VALUES = {"none", "null", "undefined"}


def sanitize_option(value):
    """清洗配置/CLI 字符串：过滤空白与历史遗留占位值（null/undefined/none）。"""
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() in _PLACEHOLDER_VALUES:
        return None
    return text


def _read_value(key):
    """单键读取：环境变量优先（Electron 设置页写入后注入），再读可选 config.py。"""
    env = os.environ.get(key)
    if env is not None:
        cleaned = sanitize_option(env)
        if cleaned is not None:
            return cleaned
    val = getattr(config, key, None)
    if val is None:
        return None
    if isinstance(val, str):
        return sanitize_option(val)
    return val


def _cfg(name, *fallbacks, default=None):
    """读配置，支持旧字段名回退。"""
    for key in (name,) + fallbacks:
        val = _read_value(key)
        if val is not None and val != "":
            return val
    return default


def _cfg_traced(name, *fallbacks):
    """读配置并返回来源变量名。

    ⚠️ 密钥回退必须【可见】：静默回退到别的变量会让人误以为自己填的密钥在生效，
    实际用的是另一把。
    """
    for key in (name,) + fallbacks:
        val = _read_value(key)
        if val is not None and val != "":
            return val, key
    return None, None


def mask(key):
    """密钥打码预览，用于确认“到底用了哪一把”而不泄露完整值。"""
    if not key:
        return "(空)"
    k = str(key)
    return f"{k[:4]}…{k[-4:]}（{len(k)}位）" if len(k) > 10 else "****"


# ══════════════ ① 语音识别 ══════════════
DEFAULT_ASR_PROVIDER = "aliyun"
ASR_PROVIDERS = ("aliyun", "xfyun-llm", "local")
ASR_LANG_CHOICES = ("zh", "en", "zh_en")

# 阿里实时 ASR 模型：全链路统一引用这里的默认值，保证热词与转写绑定同一模型。
DEFAULT_ALIYUN_ASR_MODEL = "paraformer-realtime-v2"
ALIYUN_REALTIME_ASR_MODELS = (
    "paraformer-realtime-v2",
    "fun-asr-realtime",
    "qwen-audio-3.1-asr-flash-streaming",
)


def asr_capabilities(provider, model=None):
    """返回指定 ASR 供应商/模型的热词与语种参数支持能力。"""
    resolved_provider = sanitize_option(provider) or DEFAULT_ASR_PROVIDER
    if resolved_provider == "aliyun":
        resolved_model = (
            sanitize_option(model)
            or sanitize_option(_cfg("ALIYUN_ASR_MODEL"))
            or DEFAULT_ALIYUN_ASR_MODEL
        ).lower()
        if resolved_model == "paraformer-realtime-8k-v2":
            return {"supports_hotwords": True, "supports_lang": False}
        if resolved_model.startswith("paraformer") or resolved_model.startswith("fun-asr"):
            return {"supports_hotwords": True, "supports_lang": True}
        return {"supports_hotwords": False, "supports_lang": False}
    if resolved_provider == "xfyun-llm":
        return {"supports_hotwords": False, "supports_lang": True}
    return {"supports_hotwords": False, "supports_lang": False}


def normalize_asr_lang(lang=None):
    """把 UI / 配置 / 别名统一成 zh | en | zh_en。空则读 ASR_LANG，默认 zh_en。"""
    raw = (
        sanitize_option(lang)
        if lang is not None
        else sanitize_option(_cfg("ASR_LANG", default="zh_en"))
    ) or "zh_en"
    raw = str(raw).strip().lower().replace("-", "_")
    aliases = {
        "zh": "zh", "cn": "zh", "chinese": "zh", "中文": "zh",
        "en": "en", "english": "en", "英文": "en",
        "zh_en": "zh_en", "zh_cn_en": "zh_en", "cn_en": "zh_en",
        "mixed": "zh_en", "mix": "zh_en", "中英": "zh_en", "中英混用": "zh_en",
        "中英混合": "zh_en",
    }
    return aliases.get(raw, "zh_en")


def _asr_lang_params(provider, lang):
    """按供应商把统一语种映射成适配器 kwargs。

    - 阿里 paraformer-realtime-v2：language_hints=['zh'] / ['en'] / ['zh', 'en']
    - 阿里 fun-asr-realtime：最多 1 个 language_hints，由 AliyunASR 适配器按模型裁剪
      （zh→['zh']，en→['en']，zh_en→省略走自动中英）
    - 阿里 qwen-audio-3.1-asr-flash-streaming：不支持 language_hints，由适配器自动省略
    - 讯飞大模型：英文用 en，中文与中英混用统一用 autodialect
    """
    mode = normalize_asr_lang(lang)
    if provider == "aliyun":
        hints = {"zh": ["zh"], "en": ["en"], "zh_en": ["zh", "en"]}[mode]
        return {"language_hints": hints}
    if provider == "xfyun-llm":
        return {"lang": "en" if mode == "en" else "autodialect"}
    return {}


def build_asr(provider=None, debug=False, model=None, lang=None, vocabulary_id=None):
    provider = sanitize_option(provider) or sanitize_option(_cfg("ASR_PROVIDER")) or DEFAULT_ASR_PROVIDER
    model = sanitize_option(model)
    lang = sanitize_option(lang)
    vocabulary_id = sanitize_option(vocabulary_id)
    sample_rate = int(_cfg("SAMPLE_RATE", default=audio_constants.SAMPLE_RATE) or audio_constants.SAMPLE_RATE)

    if provider == "local":
        from asr_local import LocalASR

        return LocalASR(model=model, sample_rate=sample_rate)

    lang_kw = _asr_lang_params(provider, lang)

    if provider == "xfyun-llm":
        from asr_xfyun_llm import XfyunLlmASR

        app_id = _cfg("XFYUN_LLM_ASR_APP_ID")
        kid = _cfg("XFYUN_LLM_ASR_KEY_ID")
        ksecret = _cfg("XFYUN_LLM_ASR_KEY_SECRET")
        if not (kid and ksecret):
            sys.exit(
                "请在设置页或 config.py 填入 XFYUN_LLM_ASR_KEY_ID / "
                "XFYUN_LLM_ASR_KEY_SECRET\n"
                "（讯飞「实时语音转写大模型」服务的 accessKeyId / accessKeySecret）"
            )
        if not app_id:
            sys.exit(
                "请在设置页或 config.py 填入 XFYUN_LLM_ASR_APP_ID\n"
                "（开放平台控制台「我的应用」里的 APPID，与 accessKeyId 不同）"
            )
        return XfyunLlmASR(
            access_key_id=kid,
            access_key_secret=ksecret,
            app_id=app_id,
            debug=debug,
            **lang_kw,
        )

    if provider == "aliyun":
        from asr_aliyun import AliyunASR

        key = _cfg("ALIYUN_ASR_KEY", "ALIYUN_API_KEY")
        if not key:
            sys.exit("请在设置页或 config.py 填入 ALIYUN_ASR_KEY")
        kw = dict(api_key=key, sample_rate=sample_rate, debug=debug, **lang_kw)
        kw["model"] = model or sanitize_option(_cfg("ALIYUN_ASR_MODEL")) or DEFAULT_ALIYUN_ASR_MODEL
        vocab = vocabulary_id or sanitize_option(_cfg("ALIYUN_VOCABULARY_ID"))
        if vocab:
            kw["vocabulary_id"] = vocab
        return AliyunASR(**kw)

    sys.exit(
        f"未知或已移除的 ASR 供应商: {provider}\n"
        f"可选：{' / '.join(ASR_PROVIDERS)}"
    )


# ══════════════ ② 建议模型 ══════════════
DEFAULT_LLM_PROVIDER = "aliyun"


def build_llm(
    kb,
    me_name="我",
    provider=None,
    model=None,
    scene="general",
    tone=None,
    custom_tone_prompt=None,
    timeout_seconds=None,
    retry_attempts=None,
):
    from suggest import PROVIDERS as _P, SuggestionEngine

    configured = sanitize_option(_cfg("LLM_PROVIDER")) or DEFAULT_LLM_PROVIDER
    requested_provider = sanitize_option(provider)
    explicit = requested_provider is not None and requested_provider != configured
    provider = requested_provider or configured
    tone = sanitize_option(tone) or sanitize_option(_cfg("RESPONSE_TONE")) or "direct"
    custom_tone_prompt = (
        custom_tone_prompt
        if custom_tone_prompt is not None
        else _cfg("CUSTOM_TONE_PROMPT", default="")
    )

    base_url = None
    # 模型名优先级：显式传入(UI 探测选中) > 显式切换供应商时用默认(None) > 未切换时读 config.LLM_MODEL。
    # 跨家切换不能沿用上一家的 LLM_MODEL —— 各家模型名互不通用。
    model = sanitize_option(model)
    if model is None:
        model = None if explicit else sanitize_option(_cfg("LLM_MODEL"))

    if provider == "aliyun":
        key, src = _cfg_traced("ALIYUN_LLM_KEY", "ALIYUN_API_KEY")
        LAST_KEY_SOURCE["llm"] = (src, key)
        if not key:
            sys.exit("请在设置页或 config.py 填入 ALIYUN_LLM_KEY")
    elif provider == "xfyun-x2-flash":
        key, src = _cfg_traced("XFYUN_X2_PASSWORD")
        LAST_KEY_SOURCE["llm"] = (src, key)
        if not key:
            sys.exit(
                "缺少讯飞星火 X2-Flash 的密钥。请在设置页填写 XFYUN_X2_PASSWORD，"
                "或在 config.py 添加：\n"
                '    XFYUN_X2_PASSWORD = "该模型的APIPassword"\n\n'
                "获取方式：https://console.xfyun.cn/ → 星火 X2-Flash → APIPassword\n"
                "⚠️ 讯飞每个模型的 APIPassword 独立，与语音转写大模型密钥不同。"
            )
    elif provider in ("gemini", "deepseek"):
        var = f"{provider.upper()}_LLM_KEY"
        key, src = _cfg_traced(var)
        LAST_KEY_SOURCE["llm"] = (src or var, key)
        if not key:
            urls = {
                "gemini": "https://aistudio.google.com/apikey",
                "deepseek": "https://platform.deepseek.com/api_keys",
            }
            sys.exit(f"请在设置页或 config.py 填入 {var}\n获取方式：{urls[provider]}")
    elif provider == "custom":
        key = _cfg("CUSTOM_LLM_KEY", default="not-needed")
        base_url = sanitize_option(_cfg("CUSTOM_LLM_BASE_URL"))
        model = model or sanitize_option(_cfg("CUSTOM_LLM_MODEL"))
        LAST_KEY_SOURCE["llm"] = ("CUSTOM_LLM_KEY", key)
        if not base_url:
            sys.exit(
                "自定义服务请在设置页填写 Base URL / 模型 / Key，或在 config.py 配置：\n"
                '    CUSTOM_LLM_BASE_URL = "http://localhost:11434/v1"\n'
                '    CUSTOM_LLM_MODEL    = "qwen2.5:14b"\n'
                '    CUSTOM_LLM_KEY      = "ollama"   # 本地服务可填任意值\n\n'
                "支持任何 OpenAI 兼容服务：Ollama / vLLM / one-api / LM Studio 等。"
            )
    else:
        sys.exit(
            f"未知或已移除的 LLM 供应商: {provider}\n"
            f"可选：{' / '.join(_P.keys())}"
        )

    return SuggestionEngine(
        kb,
        me_name=me_name,
        provider=provider,
        api_key=key,
        model=model,
        base_url=base_url,
        scene=scene,
        tone=tone,
        custom_tone_prompt=custom_tone_prompt,
        timeout_seconds=timeout_seconds if timeout_seconds is not None else 12.0,
        retry_attempts=retry_attempts if retry_attempts is not None else 2,
    )


# ══════════════ ③ 知识库检索（纯本地 BM25）══════════════
def build_kb(docs_dir="docs", verbose=True, doc_paths=None):
    """构建纯本地知识库（BM25 + 中文字符二元组 + 标题面包屑）。

    doc_paths 为显式文档路径列表时，只加载这些文件 —— 用于项目/会议级
    知识范围隔离（桌面端会把本场选中的文档路径传进来）。
    """
    from knowledge_base import KnowledgeBase

    return KnowledgeBase(
        docs_dir=docs_dir,
        verbose=verbose,
        doc_paths=doc_paths,
    ).build()


def describe():
    """打印当前的服务组合，让用户一眼看清用的是谁。"""
    from suggest import PROVIDERS

    asr = sanitize_option(_cfg("ASR_PROVIDER")) or DEFAULT_ASR_PROVIDER
    llm = sanitize_option(_cfg("LLM_PROVIDER")) or DEFAULT_LLM_PROVIDER
    names = {
        "aliyun": "阿里云",
        "xfyun-llm": "讯飞实时转写大模型",
        "local": "本地转写",
    }
    print(
        f"  语音识别：{names.get(asr, asr)}"
        f"　|　建议模型：{PROVIDERS.get(llm, {}).get('label', llm)}"
        "　|　检索：本地关键词"
    )
