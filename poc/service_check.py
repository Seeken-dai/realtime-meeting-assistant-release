"""桌面端服务诊断与测速（对应 PRD SET-1 / SET-5 / SET-7）。

只输出一行 JSON 到 stdout，诊断信息走 stderr，协议与 desktop_bridge 一致。

用法：
    python service_check.py --status          # 三类服务的配置与凭证来源
    python service_check.py --test-llm        # 建议模型连通性
    python service_check.py --bench           # 跨供应商测速排名
"""

import argparse
import contextlib
import json
import sys
import time

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

import providers
from model_catalog import FALLBACK_MODEL_CANDIDATES
from suggest import PROVIDERS

_ASR_LABEL = {
    "aliyun": "阿里云",
    "xfyun-llm": "讯飞实时转写大模型",
    "local": "本地转写",
}


class _EmptyKB:
    forbidden_terms = set()
    internal_numbers = set()

    def search(self, _query, top_k=4):
        return []


def out(payload):
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def status(provider=None, asr_provider=None, asr_model=None):
    """三类服务各自的配置状态。provider / asr_provider / asr_model 非空时按指定的报。"""
    clean_provider = providers.sanitize_option(provider)
    clean_asr_provider = providers.sanitize_option(asr_provider)
    clean_asr_model = providers.sanitize_option(asr_model)

    asr = (
        clean_asr_provider
        or providers.sanitize_option(providers._cfg("ASR_PROVIDER"))
        or providers.DEFAULT_ASR_PROVIDER
    )
    llm = (
        clean_provider
        or providers.sanitize_option(providers._cfg("LLM_PROVIDER"))
        or providers.DEFAULT_LLM_PROVIDER
    )

    # 探测 LLM 凭证来源而不真正发请求
    llm_key_var, llm_key = None, None
    try:
        with contextlib.redirect_stdout(sys.stderr):
            engine = providers.build_llm(kb=None, provider=clean_provider)
        llm_key_var, llm_key = providers.LAST_KEY_SOURCE.get("llm", (None, None))
        llm_info = {
            "ok": True,
            "label": engine.label,
            "model": engine.model,
            "baseUrl": engine.base_url,
        }
    except SystemExit as exc:
        llm_info = {"ok": False, "message": str(exc)}
    except Exception as exc:
        llm_info = {"ok": False, "message": str(exc)}

    model = None
    if asr == "xfyun-llm":
        asr_ready = bool(
            providers._cfg("XFYUN_LLM_ASR_APP_ID")
            and providers._cfg("XFYUN_LLM_ASR_KEY_ID")
            and providers._cfg("XFYUN_LLM_ASR_KEY_SECRET")
        )
        key_var = "XFYUN_LLM_ASR_APP_ID + XFYUN_LLM_ASR_KEY_ID/SECRET"
    elif asr == "aliyun":
        asr_ready = bool(providers._cfg("ALIYUN_ASR_KEY", "ALIYUN_API_KEY"))
        model = (
            clean_asr_model
            or providers.sanitize_option(providers._cfg("ALIYUN_ASR_MODEL"))
            or providers.DEFAULT_ALIYUN_ASR_MODEL
        )
        key_var = "ALIYUN_ASR_KEY"
    elif asr == "local":
        from asr_local import local_model_status

        selected, _, asr_ready = local_model_status(clean_asr_model)
        model = selected["id"]
        key_var = None
    else:
        asr_ready = False
        key_var = None

    caps = providers.asr_capabilities(asr, model)

    out({
        "type": "status",
        "asr": {
            "provider": asr,
            "label": _ASR_LABEL.get(asr, asr),
            "model": model,
            "ok": asr_ready,
            "keyVar": key_var,
            "options": list(_ASR_LABEL.keys()),
            "supportsHotwords": caps["supports_hotwords"],
            "supportsLang": caps["supports_lang"],
        },
        "llm": {
            "provider": llm,
            "keyVar": llm_key_var,
            "keyPreview": providers.mask(llm_key) if llm_key else None,
            **llm_info,
        },
        "retrieval": {
            "backend": "local",
            "label": "本地关键词检索",
            "ok": True,
            "note": "本地 BM25 + 字符二元组，不依赖外部账号",
        },
        "providers": [
            {"id": key, "label": value["label"], "model": value["model"]}
            for key, value in PROVIDERS.items()
        ],
    })


def _hint_for(message):
    low = message.lower().replace(" ", "")
    if "appidnoauth" in low or "noauth" in low:
        return "模型名正确，但当前密钥没有该模型的权限。讯飞星火 X2-Flash 需填写对应的 APIPassword。"
    if "invalidparammodel" in low:
        return "模型名不对，请检查该供应商的模型标识符。"
    return ""


def test_llm(provider=None, model=None, scene="general"):
    """用最短固定探针测密钥、模型名和接口连通性；真实建议速度另行测速。"""
    try:
        with contextlib.redirect_stdout(sys.stderr):
            engine = providers.build_llm(
                kb=_EmptyKB(),
                provider=providers.sanitize_option(provider),
                model=providers.sanitize_option(model),
                scene=scene,
            )
            started = time.time()
            reply = engine._call(
                "你是一个服务连通性测试器。",
                "只回复两个字：正常",
            )
            elapsed = time.time() - started
            verdict = "pass" if elapsed <= 8 else "warning" if elapsed <= 12 else "high_risk"
        out({
            "type": "llm_test", "ok": True, "provider": engine.provider,
            "label": engine.label, "model": engine.model,
            "scene": engine.scene, "elapsed": round(elapsed, 2),
            "targetSeconds": 8,
            "verdict": verdict,
            "reply": (reply or "").strip()[:40],
            "warning": None,
        })
    except SystemExit as exc:
        out({"type": "llm_test", "ok": False, "message": str(exc)})
    except Exception as exc:
        message = str(exc)
        out({"type": "llm_test", "ok": False, "message": message[:200],
             "hint": _hint_for(message)})


def _model_field(item, name):
    """从 OpenAI SDK 对象或兼容网关返回的 dict 读取字段。"""
    if isinstance(item, dict):
        return item.get(name)
    value = getattr(item, name, None)
    if value is not None:
        return value
    dumper = getattr(item, "model_dump", None)
    if callable(dumper):
        try:
            return dumper().get(name)
        except Exception:
            return None
    return None


def _is_text_generation_model(item, model_id):
    """过滤明显不是会议文本模型的目录项。

    大多数 OpenAI 兼容的 /models 只返回 id，没有能力字段，因此只能做保守的
    名称过滤；真正的文本模型仍由用户点击“测试连接”验证。
    """
    methods = _model_field(item, "supported_generation_methods")
    if methods:
        normalized = {str(method).lower() for method in methods}
        if not any(method in normalized for method in (
            "generatecontent", "generate_content", "chat.completions",
            "chat-completions", "completion",
        )):
            return False
    lower = str(model_id).lower()
    non_text_markers = (
        "embedding", "moderation", "rerank", "text-to-speech", "tts",
        "transcrib", "whisper", "imagen", "image-generation", "image-",
        "veo", "video-generation", "video-",
    )
    return not any(marker in lower for marker in non_text_markers)


def _discover_model_ids(engine):
    """读取供应商的 OpenAI 兼容模型目录，失败时返回空列表和原因。"""
    try:
        client = engine._client
        with_options = getattr(client, "with_options", None)
        if callable(with_options):
            client = with_options(timeout=8.0)
        page = client.models.list()
        items = _model_field(page, "data")
        if items is None and isinstance(page, dict):
            items = page.get("data")
        if items is None:
            items = list(page)
    except Exception as exc:
        return [], str(exc).replace("\n", " ")[:180]

    ids = []
    seen = set()
    for item in items or []:
        model_id = _model_field(item, "id")
        if not model_id:
            continue
        model_id = str(model_id).strip()
        if not model_id or model_id in seen:
            continue
        if not _is_text_generation_model(item, model_id):
            continue
        seen.add(model_id)
        ids.append(model_id)
    return ids, None


def _probe_one_model(engine, model):
    """用最短请求验证一个模型，返回前端可直接展示的结果行。"""
    original = engine.model
    engine.model = model
    try:
        with contextlib.redirect_stdout(sys.stderr):
            started = time.time()
            engine._call("你是一个助手。", "回复两个字：正常")
        return {"model": model, "ok": True,
                "verified": True, "source": "probe",
                "elapsed": round(time.time() - started, 2)}
    except Exception as exc:
        message = str(exc).replace("\n", " ")
        return {"model": model, "ok": False, "verified": True,
                "source": "probe", "error": message[:80],
                "hint": _hint_for(message)}
    finally:
        engine.model = original


def probe_llm(provider):
    """优先读取供应商模型目录，再验证当前模型；目录不可用时试探回退候选。"""
    provider = (
        providers.sanitize_option(provider)
        or providers.sanitize_option(providers._cfg("LLM_PROVIDER"))
        or providers.DEFAULT_LLM_PROVIDER
    )
    try:
        with contextlib.redirect_stdout(sys.stderr):
            engine = providers.build_llm(kb=None, provider=provider)
    except SystemExit as exc:
        out({"type": "probe_llm", "provider": provider, "ok": False,
             "message": str(exc)})
        return
    except Exception as exc:
        out({"type": "probe_llm", "provider": provider, "ok": False,
             "message": str(exc)[:200]})
        return

    catalog_models, catalog_error = _discover_model_ids(engine)
    if catalog_models:
        ordered = [engine.model] + [model for model in catalog_models
                                    if model != engine.model]
        results = [{"model": model, "ok": True, "verified": False,
                    "source": "catalog"} for model in ordered]
        current = _probe_one_model(engine, engine.model)
        by_model = {row["model"]: row for row in results}
        by_model[engine.model] = current
        results = [by_model[model] for model in ordered]
        working = [row for row in results if row["ok"] and row.get("verified")]
        working.sort(key=lambda row: row.get("elapsed", float("inf")))
        out({"type": "probe_llm", "provider": provider, "ok": True,
             "label": engine.label, "source": "catalog",
             "catalogCount": len(catalog_models), "results": results,
             "fastest": working[0] if working else None})
        return

    cands = [engine.model] + [model for model in FALLBACK_MODEL_CANDIDATES.get(provider, [])
                              if model != engine.model]
    results = []
    for model in cands:
        result = _probe_one_model(engine, model)
        result["source"] = "fallback"
        results.append(result)
    working = [r for r in results if r["ok"]]
    working.sort(key=lambda r: r.get("elapsed", float("inf")))
    out({"type": "probe_llm", "provider": provider, "ok": bool(working),
         "label": engine.label, "source": "fallback",
         "discoveryError": catalog_error or "目录返回空模型列表",
         "results": results,
         "fastest": working[0] if working else None})


def test_asr(asr_provider, asr_lang=None, asr_model=None):
    """测某个 ASR 供应商能否接收转写任务。"""
    asr_provider = (
        providers.sanitize_option(asr_provider)
        or providers.sanitize_option(providers._cfg("ASR_PROVIDER"))
        or providers.DEFAULT_ASR_PROVIDER
    )
    try:
        with contextlib.redirect_stdout(sys.stderr):
            asr = providers.build_asr(
                provider=asr_provider,
                lang=providers.sanitize_option(asr_lang),
                model=providers.sanitize_option(asr_model),
            )
            check_connection = getattr(asr, "check_connection", None)
            started = time.time()
            if check_connection is not None:
                check_connection()
            else:
                asr.start(lambda *a, **k: None)
            elapsed = round(time.time() - started, 2)
            if check_connection is None:
                try:
                    asr.stop()
                except Exception:
                    pass
        out({"type": "asr_test", "provider": asr_provider, "ok": True,
             "label": getattr(asr, "name", asr_provider), "elapsed": elapsed})
    except SystemExit as exc:
        out({"type": "asr_test", "provider": asr_provider, "ok": False,
             "message": str(exc)})
    except Exception as exc:
        out({"type": "asr_test", "provider": asr_provider, "ok": False,
             "message": str(exc)[:200]})


class _BenchKB:
    """Fixed synthetic search results, independent of private project files."""

    def search(self, query, top_k=4):
        return [
            {"source": "产品功能清单.md", "text": "标准版支持固定三级审批，不支持任意增减节点。按金额设置条件分支属于定制，须另行评估。开放 REST API，订单状态变化可通过 Webhook 推送。"},
            {"source": "需求边界与报价规则.md", "text": "第三方系统对接需要评估接口、联调与验收范围，费用和工期以正式报价为准。未经客户授权不披露客户名称。"},
        ][:top_k]


def bench_cases():
    from suggestion_benchmark import CASES

    context = []
    for topic in ["部门权限", "表格导入", "多语言导出", "批量操作", "异常重试", "消息通知", "操作日志", "历史数据迁移"]:
        context.extend([
            {"speaker": "客户", "text": f"再看{topic}，我们有总部和分公司两套管理流程，管理员和普通员工看到的内容不一样。希望首期先保证现有业务不中断，复杂配置后续再讨论。"},
            {"speaker": "我", "text": f"{topic}先按标准功能评审，涉及新增开发的内容单列。周三你们提供样例，我们再逐项确认权限、数据格式、测试环境和验收口径。"},
        ])
    for index in (1, 3, 5, 2):
        case = CASES[index]
        yield dict(case, transcript=context + case["transcript"])


def bench(provider=None, model=None, scene="general", tone="direct"):
    from suggestion_benchmark import evaluate_result

    clean_provider = providers.sanitize_option(provider)
    clean_model = providers.sanitize_option(model)
    names = [clean_provider] if clean_provider else [n for n in PROVIDERS if n != "custom"]
    results = []
    for name in names:
        try:
            with contextlib.redirect_stdout(sys.stderr):
                engine = providers.build_llm(
                    kb=_BenchKB(),
                    provider=name,
                    model=clean_model,
                    me_name="我",
                    scene=scene,
                    tone=tone,
                )
        except (SystemExit, Exception):
            if clean_provider:
                out({"type": "bench", "scope": "current", "targetSeconds": 5, "results": [],
                     "fastest": None})
                return
            continue
        if engine.provider == "gemini":
            engine.live_suggestion_timeout = 22.0
        times, scores = [], []
        passed = timeouts = successes = 0
        for case in bench_cases():
            started = time.monotonic()
            try:
                with contextlib.redirect_stdout(sys.stderr):
                    result = engine.suggest(case["transcript"], count=3)
            except Exception:
                result = {"error": {"kind": "request"}}
            times.append(time.monotonic() - started)
            error = result.get("error") or {}
            if error or not result.get("suggestions"):
                timeouts += int(error.get("kind") == "timeout")
                scores.append(0)
                continue
            successes += 1
            check = evaluate_result(case, result)
            passed += int(check["passed"])
            scores.append(check["score"])
        results.append(dict(
            provider=name,
            label=engine.label,
            model=engine.model,
            ok=successes == len(times),
            avg=round(sum(times) / len(times), 2),
            max=round(max(times), 2),
            passed=passed,
            samples=len(times),
            successes=successes,
            timeouts=timeouts,
            score=round(sum(scores) / len(scores), 1),
            error=None if successes else "无有效建议",
        ))
    good = [row for row in results if row["passed"] == row["samples"]]
    out(dict(
        type="bench",
        scope="current" if clean_provider else "all",
        results=results,
        fastest=min(good, key=lambda row: row["avg"], default=None),
        targetSeconds=5,
    ))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--status", action="store_true")
    parser.add_argument("--test-llm", action="store_true")
    parser.add_argument("--bench", action="store_true")
    parser.add_argument("--probe-llm", action="store_true",
                        help="探测某 LLM 供应商可用的模型名")
    parser.add_argument("--test-asr", action="store_true",
                        help="测某 ASR 供应商连通性")
    parser.add_argument("--provider", help="临时指定 LLM 供应商")
    parser.add_argument("--llm-model", help="测速时覆盖模型名（仅配合 --provider）")
    parser.add_argument("--asr-provider", help="临时指定 ASR 供应商")
    parser.add_argument("--asr-model", help="测速/连通性时覆盖 ASR 模型名")
    parser.add_argument("--asr-lang", help="识别语种：zh / en / zh_en")
    parser.add_argument("--bench-tone", default="direct")
    parser.add_argument("--scene", choices=("general", "sales", "requirements"), default="general")
    parser.add_argument(
        "--bench-all", action="store_true",
        help="与 --bench 合用：对比全部已配置供应商（忽略当前选择）",
    )
    args = parser.parse_args()
    try:
        if args.probe_llm:
            probe_llm(
                providers.sanitize_option(args.provider)
                or providers.sanitize_option(providers._cfg("LLM_PROVIDER"))
                or providers.DEFAULT_LLM_PROVIDER
            )
        elif args.test_asr:
            test_asr(
                providers.sanitize_option(args.asr_provider)
                or providers.sanitize_option(providers._cfg("ASR_PROVIDER"))
                or providers.DEFAULT_ASR_PROVIDER,
                asr_lang=args.asr_lang,
                asr_model=args.asr_model,
            )
        elif args.bench:
            if args.bench_all:
                bench(scene=args.scene, tone=args.bench_tone)
            else:
                bench(
                    provider=(
                        providers.sanitize_option(args.provider)
                        or providers.sanitize_option(providers._cfg("LLM_PROVIDER"))
                        or providers.DEFAULT_LLM_PROVIDER
                    ),
                    model=args.llm_model,
                    scene=args.scene,
                    tone=args.bench_tone,
                )
        elif args.test_llm:
            test_llm(args.provider, args.llm_model, args.scene)
        else:
            status(args.provider, args.asr_provider, args.asr_model)
    except Exception as exc:
        out({"type": "error", "message": str(exc)[:200]})


if __name__ == "__main__":
    main()
