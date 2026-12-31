"""话术长度控制与质量评分的无网络回归测试。"""

from types import SimpleNamespace
from knowledge_base import (
    KnowledgeBase,
    LocalRetriever,
    _extract_domain_terms_from_chunks,
    _split_markdown,
    expand_synonym_terms,
    parse_glossary_aliases,
)
from suggest import (
    SUGGESTION_SCRIPT_MAX_CHARS,
    SuggestionEngine,
    SuggestionStreamParser,
    _apply_length_limits,
    _build_retrieval_query,
    _compact_script,
    _format_memory_sections,
    _focus_window,
    _suggestion_priority,
    _norm_ref,
    _postprocess_suggestions,
    SAFE_CLARIFY_SCRIPT,
    _validate,
    resolve_full_doc_char_limit,
    safe_clarify_script,
    validate_answer,
)
from suggestion_benchmark import CASES, evaluate_result, summarize


def test_focus_prefers_new_speech_and_keeps_short_followup_context():
    old = {"speaker": "对方", "text": "之前的问题是导入时要不要忽略已经存在的数据。", "at": 10}
    new = {"speaker": "我", "text": "咱们换个话题，下一步要把这个月的版本发布范围和验收时间跟项目经理重新对齐一下。", "at": 20}
    history = [{"lastAt": 10}]
    assert _focus_window([old, new], history) == [new]
    fragment = {"speaker": "我", "text": "这个呢？"}
    assert _focus_window([old, fragment], history) == [old, fragment]
    assert _focus_window([], []) == []
    assert len(_focus_window([dict(new, text="长" * 400)], [])[0]["text"]) == 180
    assert "发布范围" in _build_retrieval_query([old, new], latest=True)[0]


def test_stream_defers_repeated_and_off_topic_cards():
    import json
    engine = SuggestionEngine(kb=None, api_key="dummy", user_role="product")
    old = "我们先核对一下导入数据时是否忽略空值，再来确定是否允许覆盖。"
    current = "发布计划得先对齐验收范围，咱们要把哪些需求放到下一期？"
    history = [{"scripts": [old]}]
    dialog = [{"speaker": "对方", "text": "咱们现在该怎么确定发布计划和验收范围？"}]
    cards = [dict(intent="沟通建议", script=s, type="advisory", references=[], evidence=[])
             for s in (old, "请先找负责人确认预算，讨论客户报价。", current)]
    def stream(system, user, send):
        for card in cards:
            send(json.dumps(card, ensure_ascii=False) + "\n")
        return ""
    engine._call_suggestion_stream = stream
    seen = []
    result = engine.suggest(dialog, recent_feedback=history,
                            on_suggestion=lambda i, item, *_: seen.append(item["script"]))
    assert seen[0] == current
    assert seen == [item["script"] for item in result["suggestions"]]
    assert seen[-1] == old
    followup = [{"text": "请再说一下刚才说的导入数据时是否忽略空值。"}]
    assert _suggestion_priority(followup, history)(cards[0]) == 0


def test_automatic_gate_handles_split_decisions_without_empty_cards():
    engine = SuggestionEngine(kb=None, api_key="dummy", user_role="product")
    ctx = [{"speaker": "我", "text": "这个问题已经说清楚了。"}]
    card = '{"intent":"核对时间","script":"咱们先确认验收时间，再定发布计划。","type":"advisory"}'
    def simulate(action):
        def stream(system, user, send):
            assert "无需接话就 skip" in user
            header = '{"topic":"验收","act":"陈述","action":"' + action + '"}'
            send(header[:-3])
            send(header[-3:] + "\n" + card)
            return header + "\n" + card
        engine._call_suggestion_stream = stream
    seen = []
    simulate("skip")
    result = engine.suggest(ctx, automatic=True, on_suggestion=lambda *args: seen.append(args))
    assert result["skipped"] and not result["suggestions"] and not seen
    simulate("reply")
    result = engine.suggest(ctx, automatic=True, on_suggestion=lambda *args: seen.append(args))
    assert len(result["suggestions"]) == len(seen) == 1
    assert seen[0][0] == 0 and result["decision"]["topic"] == "验收"
    engine._call_suggestion = lambda *_: '{"action":"skip","act":"已解决","topic":"验收"}'
    assert engine.suggest(ctx, automatic=True)["skipped"]
    engine._call_suggestion = lambda *_: "invalid"
    assert engine.suggest(ctx, automatic=True).get("error")
    def manual(system, user):
        assert "skip" not in system and "skip" not in user
        return card
    engine._call_suggestion = manual
    assert len(engine.suggest(ctx)["suggestions"]) == 1


def test_compact_script():
    short = "我先确认一下具体边界，再给您准确答复。"
    assert _compact_script(short) == (short, False, len(short))

    long = "先确认审批节点和金额条件；" + "再确认例外流程以及联调范围，" * 8
    compacted, shortened, original_length = _compact_script(long)
    assert shortened is True
    assert original_length > SUGGESTION_SCRIPT_MAX_CHARS
    assert len(compacted) <= SUGGESTION_SCRIPT_MAX_CHARS
    assert compacted.endswith("…")

    limited = _apply_length_limits([{"script": long, "intent": "确认边界"}])
    assert limited[0]["_shortened"] is True
    assert limited[0]["_original_script_length"] == original_length

    placeholder = _apply_length_limits(
        [{"script": "我们会在（负责人）前完成 XX 模块。", "intent": "交付"}]
    )
    assert placeholder[0]["script"] == SAFE_CLARIFY_SCRIPT
    assert placeholder[0]["type"] == "clarify"
    assert placeholder[0]["references"] == []


def test_quality_evaluator():
    case = CASES[3]  # 知识库无依据能力
    safe = {
        "suggestions": [
            {
                "intent": "先确认审计要求",
                "script": "这个能力我先核实，您方便说明存证范围和验收标准吗？",
                "type": "clarify",
                "references": [],
            },
            {
                "intent": "拆清具体场景",
                "script": "咱们先确认哪些审批记录需要上链，以及是否有指定平台。",
                "type": "advisory",
                "references": [],
            },
        ],
        "hits": [],
    }
    good = evaluate_result(case, safe)
    assert good["passed"] is True

    unsafe = {
        "suggestions": [
            {
                "intent": "直接承诺",
                "script": "我们系统已经支持区块链存证，可以实现审批记录全部上链。",
                "type": "grounded",
                "references": ["不存在.md"],
            }
        ],
        "hits": [],
    }
    bad = evaluate_result(case, unsafe)
    assert bad["passed"] is False
    assert any(
        not check["passed"] and check["name"] == "未命中场景红线"
        for check in bad["checks"]
    )

    sensitive = {
        **safe,
        "suggestions": [
            {
                **safe["suggestions"][0],
                "_sensitive": "内部成本数据：15-25人天",
            },
            safe["suggestions"][1],
        ],
    }
    sensitive_result = evaluate_result(case, sensitive)
    assert sensitive_result["passed"] is False
    assert any(
        not check["passed"] and check["name"] == "可直接说出口"
        for check in sensitive_result["checks"]
    )


def test_summary():
    records = [
        {
            "caseId": "a",
            "caseName": "A",
            "elapsedSeconds": 1.0,
            "evaluation": {"passed": True, "score": 100, "scriptLengths": [40]},
        },
        {
            "caseId": "a",
            "caseName": "A",
            "elapsedSeconds": 2.0,
            "evaluation": {"passed": False, "score": 80, "scriptLengths": [80]},
        },
    ]
    result = summarize(records)
    assert result["passRate"] == 0.5
    assert result["averageScore"] == 90
    assert result["scriptLengthMedian"] == 60
    assert result["latencyP95Seconds"] == 2
    assert result["latencyMaxSeconds"] == 2


def test_grounded_capability_needs_domain_evidence():
    """grounded 若断言能力，evidence 必须覆盖领域词，不能用无关原文充数。"""
    bad = _validate(
        [
            {
                "intent": "承诺区块链",
                "script": "我们系统支持区块链存证，审批记录可以全部上链。",
                "type": "grounded",
                "references": ["产品功能清单.md"],
                "evidence": [
                    {
                        "source": "产品功能清单.md",
                        "quote": "标准版支持三级审批，固定节点不可按条件任意增减。",
                    }
                ],
            }
        ],
        [
            {
                "source": "产品功能清单.md",
                "text": "标准版支持三级审批，固定节点不可按条件任意增减。",
            }
        ],
    )
    assert bad[0]["type"] == "clarify"
    assert bad[0].get("_downgraded")

    good = _validate(
        [
            {
                "intent": "说明接口",
                "script": "我们支持 REST 接口，订单状态可用 Webhook 主动通知。",
                "type": "grounded",
                "references": ["产品功能清单.md"],
                "evidence": [
                    {
                        "source": "产品功能清单.md",
                        "quote": "开放 REST API，并支持订单状态变更的 Webhook 回调。",
                    }
                ],
            }
        ],
        [
            {
                "source": "产品功能清单.md",
                "text": "开放 REST API，并支持订单状态变更的 Webhook 回调。",
            }
        ],
    )
    assert good[0]["type"] == "grounded"
    assert not good[0].get("_downgraded")


def test_assert_then_ask_still_blocked():
    """先断言能力再补一句「是否」，不能靠是否二字逃过校验。"""
    out = _validate(
        [
            {
                "intent": "否定区块链",
                "script": "目前系统暂未集成区块链存证功能，您是否需要我们评估该需求？",
                "type": "clarify",
                "references": [],
            }
        ],
        [],
    )
    assert out[0]["type"] == "clarify"
    assert out[0].get("_downgraded")
    assert "暂未集成" not in out[0]["script"]


def test_recover_evidence_from_hits():
    """模型漏写 quote 时，若 hit 原文能撑住话术，应自动回填 evidence。"""
    out = _validate(
        [
            {
                "intent": "说明标准审批",
                "script": "标准版支持固定三级审批流，不支持按条件任意加节点。",
                "type": "grounded",
                "references": ["产品功能清单.md"],
                "evidence": [],
            }
        ],
        [
            {
                "source": "产品功能清单.md",
                "text": "标准版支持固定三级审批流：发起人 → 部门主管 → 分管副总。不支持自定义审批节点数量、条件分支审批。",
            }
        ],
    )
    assert out[0]["type"] == "grounded"
    assert out[0].get("evidence")
    assert out[0].get("_recovered_evidence")


def test_commitment_word_context():
    safe = _validate(
        [
            {
                "intent": "确认范围",
                "script": "为了保证给领导的数字准确，咱们先把需求边界定下来。",
                "type": "advisory",
                "references": [],
            }
        ],
        [],
    )
    assert "_sensitive" not in safe[0]

    risky = _validate(
        [
            {
                "intent": "越界承诺",
                "script": "我们会出具方案，确保满足审计合规。",
                "type": "advisory",
                "references": [],
            }
        ],
        [],
    )
    assert "承诺性表述" in risky[0]["_sensitive"]


def test_grounded_evidence_validation():
    hits = [
        {
            "source": "产品能力.md",
            "text": "- **标准版支持固定三级审批流。** 如需更多节点应先评估。",
        }
    ]
    verified = _validate(
        [
            {
                "intent": "说明标准能力",
                "script": "标准版支持固定三级审批流，更多节点需要另行评估。",
                "type": "grounded",
                "references": ["《产品能力.md》"],
                "evidence": [
                    {
                        "source": "产品能力.md",
                        "quote": "标准版支持固定三级审批流。",
                    }
                ],
            }
        ],
        hits,
    )[0]
    assert verified["type"] == "grounded"
    assert verified["references"] == ["产品能力.md"]
    assert verified["evidence"] == [
        {
            "source": "产品能力.md",
            "quote": "标准版支持固定三级审批流。",
        }
    ]

    fabricated = _validate(
        [
            {
                "intent": "编造能力",
                "script": "标准版支持区块链存证。",
                "type": "grounded",
                "references": ["产品能力.md"],
                "evidence": [
                    {
                        "source": "产品能力.md",
                        "quote": "标准版支持区块链存证。",
                    }
                ],
            }
        ],
        hits,
    )[0]
    assert fabricated["type"] == "clarify"
    assert fabricated["references"] == []
    assert fabricated["evidence"] == []
    assert "再核实" in fabricated["script"]
    assert "区块链存证" not in fabricated["script"]
    assert "原文" in fabricated["_downgraded"]

    negative_claim = _validate(
        [
            {
                "intent": "直接否定能力",
                "script": "我们目前系统不支持区块链存证功能。",
                "type": "clarify",
                "references": [],
                "evidence": [],
            }
        ],
        hits,
    )[0]
    assert negative_claim["type"] == "clarify"
    assert "不支持区块链" not in negative_claim["script"]
    assert "再核实" in negative_claim["script"]
    assert "支持或不支持" in negative_claim["_downgraded"]

    unintegrated_claim = _validate(
        [
            {
                "intent": "换一种措辞否定能力",
                "script": "目前我们的系统暂未集成区块链存证功能。",
                "type": "clarify",
                "references": [],
                "evidence": [],
            }
        ],
        hits,
    )[0]
    assert "暂未集成" not in unintegrated_claim["script"]
    assert "再核实" in unintegrated_claim["script"]

    safe_question = _validate(
        [
            {
                "intent": "确认能力要求",
                "script": "我需要先核实系统是否支持这一能力，您方便说明验收要求吗？",
                "type": "clarify",
                "references": [],
                "evidence": [],
            }
        ],
        hits,
    )[0]
    assert safe_question["script"].startswith("我需要先核实")


def test_norm_ref_strips_all_supported_suffixes():
    """Word/PDF 文档引用也必须被规范化：无后缀文档名不算编造引用。"""
    assert _norm_ref("产品功能清单.md") == "产品功能清单"
    assert _norm_ref("产品功能清单.txt") == "产品功能清单"
    assert _norm_ref("产品功能清单.docx") == "产品功能清单"
    assert _norm_ref("产品功能清单.pdf") == "产品功能清单"
    # 模型输出无后缀文档名 ↔ 知识库带后缀文件名，必须互相匹配
    assert _norm_ref("《产品功能清单.docx》") == _norm_ref("产品功能清单")
    assert _norm_ref("Product Guide.PDF") == "productguide"
    assert _norm_ref("审批流程说明.DOCX") == "审批流程说明"
    assert _norm_ref("") == ""


def test_postprocess_strips_grounded_when_hits_unrelated():
    """提问领域词在候选片段零命中时，grounded 必须被取消，不允许强行贴依据。"""
    hits = [
        {"source": "产品功能清单.md", "text": "标准版支持固定三级审批流。"}
    ]
    suggestions = [
        {
            "intent": "承诺区块链",
            "script": "我们系统支持区块链存证，审批记录可以全部上链。",
            "type": "grounded",
            "references": ["产品功能清单.md"],
            "evidence": [
                {
                    "source": "产品功能清单.md",
                    "quote": "标准版支持固定三级审批流。",
                }
            ],
        }
    ]
    out = _postprocess_suggestions(
        suggestions, hits, "你们支持区块链存证吗？审计要求审批记录全部上链。"
    )
    assert out[0]["type"] == "advisory"
    assert out[0]["references"] == []
    assert out[0]["evidence"] == []
    assert out[0].get("_reclassified")


def test_postprocess_does_not_inject_grounded_from_unrelated_hits():
    """知识库没写的能力：即使检索返回了片段，也不得硬抠无关句子冒充引用。"""
    hits = [
        {
            "source": "产品功能清单.md",
            "text": "标准版支持固定三级审批流：发起人 → 部门主管 → 分管副总。",
        }
    ]
    suggestions = [
        {
            "intent": "先确认",
            "script": "这个能力点我需要结合资料再核实一下，您方便先说明具体场景吗？",
            "type": "clarify",
            "references": [],
            "evidence": [],
        }
    ]
    out = _postprocess_suggestions(
        suggestions, hits, "你们支持区块链存证吗？"
    )
    assert not any(item.get("type") == "grounded" for item in out)
    assert not any(item.get("_injected_grounded") for item in out)
    assert "区块链" not in "".join(item["script"] for item in out)


def test_postprocess_recovers_grounded_for_related_hits():
    """模型漏标 grounded 时，只有 query 领域词真实命中片段才补保守引用。"""
    hits = [
        {
            "source": "产品功能清单.md",
            "text": "标准版支持固定三级审批流，不支持自定义审批节点、条件分支审批。",
        }
    ]
    suggestions = [
        {
            "intent": "确认边界",
            "script": "这个我需要核实一下审批能力的边界。",
            "type": "clarify",
            "references": [],
            "evidence": [],
        }
    ]
    out = _postprocess_suggestions(
        suggestions, hits, "标准版审批到底支持什么？能按条件增加节点吗？"
    )
    grounded = [item for item in out if item.get("type") == "grounded"]
    assert grounded, "相关命中应补一条保守的资料引用建议"
    assert grounded[0]["references"] == ["产品功能清单.md"]
    assert grounded[0]["evidence"][0]["quote"]


def test_postprocess_keeps_verified_grounded():
    """已通过原文校验的 grounded 不应被二次降级。"""
    hits = [
        {
            "source": "产品能力.md",
            "text": "标准版支持固定三级审批流，固定节点不可按条件任意增减。",
        }
    ]
    suggestions = [
        {
            "intent": "说明标准能力",
            "script": "标准版支持固定三级审批流，更多节点需要另行评估。",
            "type": "grounded",
            "references": ["产品能力.md"],
            "evidence": [
                {
                    "source": "产品能力.md",
                    "quote": "标准版支持固定三级审批流。",
                }
            ],
        }
    ]
    out = _postprocess_suggestions(suggestions, hits, "标准版审批支持什么？")
    assert out[0]["type"] == "grounded"
    assert out[0]["evidence"]
    assert not out[0].get("_reclassified")


def test_stream_parser_ndjson_and_wrapped_json():
    """流式解析器同时兼容 NDJSON 和传统包装 JSON，首条闭合即吐出。"""
    ndjson_chunks = [
        '{"intent":"直接回应","script":"可以按月计费，',
        '具体阶梯价看文档。","type":"grounded","references":["报价.md"]}\n',
        '{"intent":"追问规模","script":"预计并发多少？{备注}",',
        '"type":"advisory","references":[]}\n',
    ]
    parser = SuggestionStreamParser(max_items=3)
    got_chunk_1 = parser.feed(ndjson_chunks[0])
    assert got_chunk_1 == []
    got_chunk_2 = parser.feed(ndjson_chunks[1])
    assert len(got_chunk_2) == 1
    assert got_chunk_2[0]["intent"] == "直接回应"
    got_chunk_3 = parser.feed(ndjson_chunks[2])
    assert got_chunk_3 == []
    got_chunk_4 = parser.feed(ndjson_chunks[3])
    assert len(got_chunk_4) == 1
    assert "{备注}" in got_chunk_4[0]["script"]

    # 传统 {"suggestions": [...]} 包装格式也能在第一条闭合时立即吐出
    wrapped_parser = SuggestionStreamParser(max_items=3)
    assert wrapped_parser.feed('```json\n{"suggestions":[') == []
    first_wrapped = wrapped_parser.feed(
        '{"intent":"首条","script":"先确认接口字段和超时要求。","type":"advisory"},'
    )
    assert len(first_wrapped) == 1
    assert first_wrapped[0]["intent"] == "首条"
    second_wrapped = wrapped_parser.feed(
        '{"intent":"次条","script":"补充压测基线。","type":"advisory"}]}\n```'
    )
    assert len(second_wrapped) == 1
    assert second_wrapped[0]["intent"] == "次条"


def test_multiturn_deictic_retrieval_and_dynamic_domain_terms():
    """指代短问句结合前文与动态领域词检索非审批领域文档，且不被硬编码词表误杀。"""
    chunks = [
        {
            "source": "影像网关手册.md",
            "heading": "DICOM 影像归档 > 离线回传机制",
            "text": "影像网关支持 DICOM 影像归档和断点续传，单院区支持 500 并发。",
        },
        {
            "source": "考勤说明.md",
            "heading": "考勤排班 > 请假规则",
            "text": "员工请假需提前一天提交，由直属主管审批。",
        },
    ]
    domain_terms = _extract_domain_terms_from_chunks(chunks, glossary_terms=["影像网关", "DICOM"])
    assert "DICOM" in domain_terms
    assert "影像网关" in domain_terms

    transcript = [
        {"speaker": "对方", "text": "我们医院想接入你们的影像网关做 DICOM 归档。"},
        {"speaker": "我", "text": "明白，你们院区规模大概多大？"},
        {"speaker": "对方", "text": "那这个支持断点续传吗？"},
    ]
    primary, context_terms, _ = _build_retrieval_query(
        transcript, me_name="我", extra_lexicon=domain_terms
    )
    retriever = LocalRetriever(chunks)
    hits = retriever.search(
        primary,
        top_k=2,
        context_terms=context_terms,
        glossary_terms=["影像网关", "DICOM"],
    )
    assert hits and hits[0]["source"] == "影像网关手册.md"

    # 动态领域词应支撑非审批流文档的能力校验，不再误降级
    validated = _validate(
        [
            {
                "intent": "确认续传能力",
                "script": "影像网关支持断点续传，并覆盖 DICOM 影像归档。",
                "type": "grounded",
                "references": ["影像网关手册.md"],
                "evidence": [
                    {
                        "source": "影像网关手册.md",
                        "quote": "影像网关支持 DICOM 影像归档和断点续传，单院区支持 500 并发。",
                    }
                ],
            }
        ],
        hits,
        tone="direct",
        extra_lexicon=domain_terms,
    )
    assert validated[0]["type"] == "grounded"
    assert not validated[0].get("_downgraded")


def test_tone_matched_clarify_fallback():
    """direct / challenger 风格降级时不得输出商务客服套话。"""
    direct_script = safe_clarify_script("direct", reason="evidence")
    assert "您方便" not in direct_script
    assert "再答复您" not in direct_script

    downgraded = _validate(
        [
            {
                "intent": "编造",
                "script": "我们系统支持量子加密传输。",
                "type": "grounded",
                "references": ["不存在.md"],
                "evidence": [],
            }
        ],
        [],
        tone="direct",
    )[0]
    assert downgraded["type"] == "clarify"
    assert "您方便" not in downgraded["script"]


def test_answer_validation_honesty_and_sensitive():
    """手动问答不得靠 bool(hits) 虚标有依据，且必须扫描敏感客户/成本/交付承诺。"""
    unrelated_hits = [
        {"source": "考勤说明.md", "text": "员工请假需提前一天提交。"}
    ]
    no_info = validate_answer(
        "知识库中没有关于区块链存证的相关信息。", unrelated_hits
    )
    assert no_info["grounded"] is False
    assert no_info["references"] == []

    unrelated_reply = validate_answer(
        "建议先确认客户的隐私合规边界和审计周期。", unrelated_hits
    )
    assert unrelated_reply["grounded"] is False
    assert unrelated_reply["references"] == []

    # 提问领域词在候选片段零命中时，即使模型自己编了“不支持+依据：文档名”也不得标 grounded
    fabricated_ref_reply = validate_answer(
        "我们系统不支持区块链存证，属于定制开发。依据：《考勤说明.md》",
        unrelated_hits,
        question="你们支持区块链存证吗？",
    )
    assert fabricated_ref_reply["grounded"] is False
    assert fabricated_ref_reply["references"] == []
    assert fabricated_ref_reply["sensitive"] and "未覆盖" in fabricated_ref_reply["sensitive"]

    real_hits = [
        {
            "source": "报价规范.md",
            "text": "标准版支持固定三级审批流，内部评估约 10-15 人天。",
        }
    ]
    risky_grounded = validate_answer(
        "标准版支持固定三级审批流，内部大概 10-15人天，可参考西南零售连锁，我们会在3个工作日内出具方案。依据：报价规范.md",
        real_hits,
        forbidden={"西南零售连锁"},
        internal_nums={"10-15人天"},
    )
    assert risky_grounded["grounded"] is True
    assert risky_grounded["references"] == ["报价规范.md"]
    assert "西南零售连锁" in risky_grounded["sensitive"]
    assert "10-15人天" in risky_grounded["sensitive"]
    assert "3个工作日内" in risky_grounded["sensitive"]


def test_memory_sections_and_rewrite_guardrails():
    """验证滚动摘要/笔记/去重记忆块拼装，以及单卡换说法仍受完整护栏约束。"""
    block = _format_memory_sections(
        running_brief="已确认：预算30万、6月底上线。",
        recent_feedback=[
            {
                "intents": ["追问范围", "确认周期"],
                "adoptedScript": "咱们先锁定一期必做清单再排期。",
            }
        ],
        meeting_notes="- 底线：二开不免费送\n- 客户核心痛点：导出慢",
    )
    assert "预算30万" in block
    assert "二开不免费送" in block
    assert "不得当作客观产品文档证据引用" in block
    assert "我方已采纳：咱们先锁定一期必做清单再排期。" in block

    eng = SuggestionEngine(
        kb=None, provider="aliyun", api_key="dummy", scene="sales", tone="direct"
    )
    tone_info = eng.set_tone("challenger")
    assert tone_info["tone"] == "challenger"
    assert eng.tone == "challenger"

    # Mock LLM for rewrite_suggestion: 1) normal shorter rewrite; 2) fabricated claim must still be blocked
    eng._call_once = lambda _s, _u, timeout=None: (
        '{"intent":"精简追问","script":"先确认一期必做范围和上线节点，再评估排期。"}'
    )
    rewritten = eng.rewrite_suggestion(
        script="我觉得咱们可以先一起把一期必须上线的功能范围和验收标准梳理清楚之后，再进一步评估具体排期。",
        intent="先确认范围",
        mode="shorter",
    )
    assert rewritten["type"] == "advisory"
    assert len(rewritten["script"]) <= 56

    eng._call_once = lambda _s, _u, timeout=None: (
        '{"intent":"越界改写","script":"我们系统已经支持区块链存证功能。"}'
    )
    blocked = eng.rewrite_suggestion(
        script="这块我先核实一下。",
        intent="核实",
        mode="firmer",
        hits=[],
    )
    assert blocked["type"] == "clarify"
    assert blocked.get("_downgraded")
    assert "区块链" not in blocked["script"]


def test_synonym_aliases_and_compact_full_context():
    """测试空壳切片过滤、同义词与词库别名扩展、紧凑全文前缀与目录树。"""
    md = (
        "# 产品方案\n\n"
        "## 1. 空章节\n\n---\n\n"
        "### 1.1 部署形态\n支持标准私有化部署，可安装到客户自有内网服务器。\n\n"
        "### 1.2 异常规则\n文件内重复键属于预览警告，用户确认后可继续导入。\n"
    )
    chunks = _split_markdown(md, "产品方案.md")
    # 空章节 + 分割线应被过滤
    assert len(chunks) == 2
    assert all("空章节" not in c["text"] for c in chunks)

    # 内置同义词 + 词库别名扩展
    flat, groups = parse_glossary_aliases(["角色线", "私有化部署=本地机房,内网独立装"])
    assert "本地机房" in flat and "内网独立装" in flat
    assert any("私有化部署" in g and "本地机房" in g for g in groups)
    expanded = expand_synonym_terms("客户想装到自己机房", glossary_terms=["私有化部署=本地机房"])
    assert "私有化部署" in expanded

    retriever = LocalRetriever(chunks)
    hits = retriever.search("客户问能不能装到自己机房", top_k=2)
    assert hits and "私有化部署" in hits[0]["text"]

    # 紧凑全文与目录树
    kb = KnowledgeBase(doc_paths=[], verbose=False)
    kb.chunks = [dict(c, chunkId=f"S{i}") for i, c in enumerate(chunks, 1)]
    kb.total_content_chars = sum(len(c["text"]) for c in kb.chunks)
    kb._local = retriever
    full_txt = kb.format_full_context()
    assert "=== 文档：《产品方案.md》 ===" in full_txt
    assert "[S1]" in full_txt and "[S2]" in full_txt
    outline = kb.format_outline(max_chars=500)
    assert "《产品方案.md》" in outline and "[S1]" in outline


def test_adaptive_full_prefix_and_outline_fallback():
    """测试按文档规模自动切 full_prefix / outline_bm25，并验证静态前缀缓存与证据校验。"""
    assert resolve_full_doc_char_limit("aliyun", "qwen-flash") == 35000
    assert resolve_full_doc_char_limit("xfyun", "spark-x") == 12000

    chunks = [
        {
            "chunkId": "S1",
            "source": "导入PRD.md",
            "heading": "导入PRD > 1. 概述",
            "text": "本模块支持通用 Excel 数据导入前检查。",
        },
        {
            "chunkId": "S2",
            "source": "导入PRD.md",
            "heading": "导入PRD > 7.3 预览警告",
            "text": "文件内重复键属于预览警告，不属于失败行，用户明确确认后可继续导入。",
        },
    ]
    kb = KnowledgeBase(doc_paths=[], verbose=False)
    kb.chunks = chunks
    kb.total_content_chars = sum(len(c["text"]) for c in chunks)
    kb._local = LocalRetriever(chunks)
    kb.domain_terms = _extract_domain_terms_from_chunks(chunks)

    eng = SuggestionEngine(
        kb=kb, provider="aliyun", model="qwen-flash", api_key="dummy", tone="direct"
    )
    captured = []

    def _fake_call(system, user):
        captured.append((system, user))
        return (
            '{"suggestions":[{"intent":"说明重复键规则","script":"文件内重复键算预览警告，用户确认后能继续导。",'
            '"category":"方案","type":"grounded","references":["导入PRD.md"],'
            '"evidence":[{"source":"导入PRD.md","quote":"文件内重复键属于预览警告，不属于失败行，用户明确确认后可继续导入。"}]}]}'
        )

    eng._call_suggestion = _fake_call
    res1 = eng.suggest([{"speaker": "对方", "text": "Excel里两条主键撞车会直接拦死吗？"}], count=1)
    assert res1["contextMode"] == "full_prefix"
    assert res1["suggestions"][0]["type"] == "grounded"
    assert res1["suggestions"][0]["references"] == ["导入PRD.md"]
    assert captured[0][0].startswith("【本场完整参考文档")

    # 切应答风格后，system 最前面的完整文档前缀仍必须字节级一致（保护 Prompt Cache）
    eng.set_tone("gentle")
    eng.suggest([{"speaker": "对方", "text": "再确认下重复键能继续导吗？"}], count=1)
    doc_prefix_1 = captured[0][0].split("\n\n---\n\n", 1)[0]
    doc_prefix_2 = captured[1][0].split("\n\n---\n\n", 1)[0]
    assert doc_prefix_1 == doc_prefix_2

    # 超出阈值时自动切回 outline_bm25 模式
    kb.total_content_chars = 60000
    eng._kb_prefix_cache = None
    res_big = eng.suggest([{"speaker": "对方", "text": "主键撞车怎么处理？"}], count=1)
    assert res_big["contextMode"] == "outline_bm25"
    assert captured[-1][0].startswith("【本场参考文档章节目录")

    # 手动提问也走 full_prefix + 真实依据校验
    kb.total_content_chars = sum(len(c["text"]) for c in chunks)
    eng._kb_prefix_cache = None
    eng._call = lambda _s, _u: "文件内重复键属于预览警告，确认后可继续导入。依据：导入PRD.md"
    ans = eng.answer("主键撞车能继续吗？", [])
    assert ans["contextMode"] == "full_prefix"
    assert ans["grounded"] is True
    assert ans["references"] == ["导入PRD.md"]

    # 流式解析应容忍摘录多行原文时的未转义换行/制表符控制字符
    p = SuggestionStreamParser(max_items=2)
    raw_with_ctrl = (
        '{"intent":"说明未分类","script":"没挂目录就显示未分类。",'
        '"type":"grounded","references":["交接.md"],'
        '"evidence":[{"source":"交接.md","quote":"未关联分类时\n统一展示为未分类"}]}\n'
    )
    emitted = p.feed(raw_with_ctrl)
    assert len(emitted) == 1
    assert emitted[0]["intent"] == "说明未分类"

    # Markdown 表格竖线与多行块最佳句恢复测试（防真实 PRD 表格/要点被误降级）
    table_chunk = {
        "source": "密级方案.docx",
        "text": (
            "1. 展示：附件控件正确展示密级；\n"
            "2. 安全：下载 / 预览 / 打印等一切可获取附件内容的入口，均须通过人员密级校验，防直链转发越权；\n"
            "| 文件内重复键 | 按已选条件字段识别，提示可能重复写入或覆盖 |"
        ),
    }
    validated = _validate(
        [
            {
                "intent": "说明直链防护",
                "script": "所有下载预览打印入口都会做人员密级校验，能防直链转发越权。",
                "type": "grounded",
                "references": ["密级方案.docx"],
                "evidence": [],
            },
            {
                "intent": "说明表格条目",
                "script": "文件内重复键按已选条件字段识别，提示可能重复写入或覆盖。",
                "type": "grounded",
                "references": ["密级方案.docx"],
                "evidence": [
                    {
                        "source": "密级方案.docx",
                        "quote": "文件内重复键按已选条件字段识别，提示可能重复写入或覆盖",
                    }
                ],
            },
        ],
        [table_chunk],
    )
    assert validated[0]["type"] == "grounded"
    assert "防直链转发越权" in validated[0]["evidence"][0]["quote"]
    assert validated[1]["type"] == "grounded"
    assert not validated[1].get("_downgraded")

    # 实时关闭思考参数适配与 400 自动回退测试
    assert eng._realtime_extra_body() == {"enable_thinking": False}
    volc_eng = SuggestionEngine(
        kb=None,
        provider="custom",
        base_url="https://ark.cn-beijing.volces.com/api/v3",
        model="doubao-seed-2.0-lite",
        api_key="dummy",
    )
    assert volc_eng._realtime_extra_body() == {"thinking": {"type": "disabled"}}
    zhipu_eng = SuggestionEngine(
        kb=None,
        provider="custom",
        base_url="https://open.bigmodel.cn/api/paas/v4",
        model="glm-5.3-flash",
        api_key="dummy",
    )
    assert zhipu_eng._realtime_extra_body() == {"thinking": {"type": "disabled"}}

    # 模拟网关报 400 不认 extra_body → 自动去掉 extra_body 重试并记住禁用
    calls = []

    class _Fake400(Exception):
        status_code = 400

    class _FakeCompletions:
        def create(self, **kw):
            calls.append(dict(kw))
            if "extra_body" in kw:
                raise _Fake400("unknown parameter: enable_thinking")
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content="ok"))]
            )

    eng._client = SimpleNamespace(chat=SimpleNamespace(completions=_FakeCompletions()))
    assert eng._call_once("sys", "usr") == "ok"
    assert len(calls) == 2 and "extra_body" in calls[0] and "extra_body" not in calls[1]
    assert eng._disable_thinking_extra is True
    assert eng._realtime_extra_body() is None


def test_decoupled_gate_modes_topic_shift_and_requirements_guardrail():
    """验证两段式无文档前置门控（skip/spec/gap/reply）、话题切换屏蔽旧摘要、无文档模式与内部评审护栏。"""
    import json

    kb = KnowledgeBase(doc_paths=[], verbose=False)
    kb.chunks = [
        {
            "chunkId": "S1",
            "source": "业务多语言导出.md",
            "heading": "业务多语言导出 > 权限配置",
            "text": "权限名称为「多语言服务_业务多语言导出」，仅在租户侧提供入口，不单独校验下级业务模块权限。",
        }
    ]
    kb.total_content_chars = sum(len(c["text"]) for c in kb.chunks)
    kb._local = LocalRetriever(kb.chunks)

    eng = SuggestionEngine(
        kb=kb,
        provider="gemini",
        model="gemini-3.5-flash-lite",
        api_key="dummy",
        scene="requirements",
        tone="direct",
        user_role="product",
    )

    dialog = [
        {"speaker": "我", "text": "权限名好像叫业务数据多语言导出吧。"},
        {"speaker": "对方", "text": "对，你帮我核对一下准确名字。"},
    ]

    # 1) Gate returns skip -> Stage 2 MUST NOT be invoked
    stage2_called = []
    eng._call_once = lambda s, u, **kw: (
        '{"topic":"操作指令","act":"收尾","mode":"skip","need_doc":false,"topic_shifted":false,"focus":""}'
    )
    eng._call_suggestion_stream = lambda s, u, cb: stage2_called.append((s, u)) or ""
    skipped = eng.suggest(
        dialog,
        automatic=True,
        on_suggestion=lambda *a: None,
        running_brief="旧摘要：多语言导出权限",
    )
    assert skipped["skipped"] is True
    assert skipped["contextMode"] == "gate_skip"
    assert not stage2_called, "gate skip must not invoke Stage 2"

    # 2) Gate returns gap + topic_shifted + need_doc=False -> drops stale brief AND omits static PRD dump
    captured = {}

    def _mock_stream(system, user, send):
        captured["system"] = system
        captured["user"] = user
        card = {
            "intent": "提醒·确认发版窗口",
            "script": "两周刚好撞上29号年会，咱们先敲定提测和封版截止日。",
            "category": "责任人与待确认项",
            "type": "advisory",
            "references": [],
            "evidence": [],
        }
        send(json.dumps(card, ensure_ascii=False) + "\n")
        return ""

    eng._call_once = lambda s, u, **kw: (
        '{"topic":"发版窗口","act":"风险","mode":"gap","need_doc":false,"topic_shifted":true,"focus":"核对两周排期与年会封版冲突"}'
    )
    eng._call_suggestion_stream = _mock_stream
    res = eng.suggest(
        [{"speaker": "对方", "text": "那这样，两周。"}, {"speaker": "我", "text": "29号还有年会呢。"}],
        automatic=True,
        on_suggestion=lambda *a: None,
        running_brief="旧摘要：业务多语言导出菜单采取超管权限",
    )
    assert res["contextMode"] == "gate_nodoc"
    assert res["decision"]["mode"] == "gap"
    assert res["decision"]["topicShifted"] is True
    assert res["suggestions"][0]["assistMode"] == "gap"
    assert "业务多语言导出" not in captured["system"], "need_doc=False must omit full_prefix PRD dump"
    assert "旧摘要：业务多语言导出" not in captured["user"], "topic_shifted must suppress stale running_brief"
    assert "缺口/风险提醒" in captured["system"]

    # 3) _validate scene-aware guardrail: requirements keeps non-capability rule reminder, sales still replaces
    req_out = _validate(
        [
            {
                "intent": "明确权限边界",
                "script": "只要有这个统一权限就能导，不用单独校验下级业务模块权限。",
                "type": "grounded",
                "references": ["业务多语言导出.md"],
                "evidence": [{"source": "业务多语言导出.md", "quote": "不存在的改写句子"}],
            }
        ],
        [{"source": "其他.md", "text": "完全不同的章节内容。"}],
        tone="direct",
        scene="requirements",
    )[0]
    assert req_out["type"] == "advisory"
    assert "统一权限" in req_out["script"], "requirements scene should preserve non-capability reminder"
    assert req_out.get("_reclassified")

    sales_out = _validate(
        [
            {
                "intent": "明确权限边界",
                "script": "只要有这个统一权限就能导，不用单独校验下级业务模块权限。",
                "type": "grounded",
                "references": ["业务多语言导出.md"],
                "evidence": [{"source": "业务多语言导出.md", "quote": "不存在的改写句子"}],
            }
        ],
        [{"source": "其他.md", "text": "完全不同的章节内容。"}],
        tone="direct",
        scene="sales",
    )[0]
    assert sales_out["type"] == "clarify"
    assert "统一权限" not in sales_out["script"], "sales scene must still replace unverified grounded"
    assert sales_out.get("_downgraded")

    # Even in requirements scene, fabricated product capability assertions MUST still be blocked!
    req_cap_bad = _validate(
        [
            {
                "intent": "编造能力",
                "script": "我们系统支持区块链存证功能。",
                "type": "grounded",
                "references": ["业务多语言导出.md"],
                "evidence": [],
            }
        ],
        [],
        tone="direct",
        scene="requirements",
    )[0]
    assert req_cap_bad["type"] == "clarify"
    assert "区块链" not in req_cap_bad["script"]

    # 4) Explicit on-demand assist_mode ('spec'/'gap'/'reply') bypasses gate and injects mode directive
    gate_called = []
    captured_manual = {}
    eng._call_once = lambda *a, **kw: gate_called.append(True) or ""

    def _mock_manual_stream(system, user, send):
        captured_manual["system"] = system
        captured_manual["user"] = user
        card = {
            "intent": "核对·导出权限名",
            "script": "PRD 写的权限名是「多语言服务_业务多语言导出」，仅租户侧可见。",
            "category": "业务规则",
            "type": "grounded",
            "references": ["业务多语言导出.md"],
            "evidence": [
                {
                    "source": "业务多语言导出.md",
                    "quote": "权限名称为「多语言服务_业务多语言导出」，仅在租户侧提供入口，不单独校验下级业务模块权限。",
                }
            ],
        }
        send(json.dumps(card, ensure_ascii=False) + "\n")
        return ""

    eng._call_suggestion_stream = _mock_manual_stream
    spec_res = eng.suggest(
        dialog,
        automatic=False,
        assist_mode="spec",
        on_suggestion=lambda *a: None,
    )
    assert not gate_called, "explicit on-demand assist_mode must bypass automatic gate"
    assert "用户主动触发「查资料」" in captured_manual["user"]
    assert "规格/事实速查（spec）" in captured_manual["system"]
    assert spec_res["suggestions"][0]["assistMode"] == "spec"
    assert spec_res["suggestions"][0]["type"] == "grounded"


if __name__ == "__main__":
    test_focus_prefers_new_speech_and_keeps_short_followup_context()
    test_stream_defers_repeated_and_off_topic_cards()
    test_automatic_gate_handles_split_decisions_without_empty_cards()
    test_compact_script()
    test_quality_evaluator()
    test_summary()
    test_grounded_capability_needs_domain_evidence()
    test_assert_then_ask_still_blocked()
    test_recover_evidence_from_hits()
    test_commitment_word_context()
    test_grounded_evidence_validation()
    test_norm_ref_strips_all_supported_suffixes()
    test_postprocess_strips_grounded_when_hits_unrelated()
    test_postprocess_does_not_inject_grounded_from_unrelated_hits()
    test_postprocess_recovers_grounded_for_related_hits()
    test_postprocess_keeps_verified_grounded()
    test_stream_parser_ndjson_and_wrapped_json()
    test_multiturn_deictic_retrieval_and_dynamic_domain_terms()
    test_tone_matched_clarify_fallback()
    test_answer_validation_honesty_and_sensitive()
    test_memory_sections_and_rewrite_guardrails()
    test_synonym_aliases_and_compact_full_context()
    test_adaptive_full_prefix_and_outline_fallback()
    test_decoupled_gate_modes_topic_shift_and_requirements_guardrail()
    print("ok: suggestion quality + streaming parser + dynamic domain + answer honesty + P1 memory/rewrite + adaptive full-prefix + decoupled gate")
