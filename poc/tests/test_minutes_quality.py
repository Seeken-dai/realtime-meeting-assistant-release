"""Pure structure checks for generated minutes post-processing."""

from generate_minutes import (
    CANONICAL_EVIDENCE_MARKER_RE,
    FINAL_SYSTEM,
    PART_SYSTEM,
    build_evidence_catalog,
    build_final_prompt,
    ensure_minutes_sections,
    evidence_marker_stats,
    format_evidence_time,
    normalize_evidence_markers,
    normalize_evidence_tags,
)


def main() -> None:
    content = ensure_minutes_sections("## 一句话摘要\n- 讨论需求边界")
    assert content.startswith("# 会议纪要")
    assert "## 一句话摘要" in content
    assert "## 已确认结论" in content
    assert "## 待办事项" in content
    assert "## 需求与约束" in content
    assert "## 风险与待确认" in content
    assert "待确认" in content
    assert "```" not in content
    ret_content = ensure_minutes_sections(
        "会议纪要<ret>## 一句话摘要<ret>本次会议已确认范围。"
        "<ret><ret>## 已确认结论<ret>1. 采用方案 A。"
    )
    assert ret_content.startswith("# 会议纪要\n## 一句话摘要")
    assert "<ret>" not in ret_content
    assert "## 已确认结论\n1. 采用方案 A。" in ret_content
    normalized = normalize_evidence_markers(
        "结论 [证据 id=live-48 t=待确认]，其他 [证据 id=missing t=00:01]",
        [
            {
                "id": "live-48",
                "at": 1_012_000,
                "text": "已确认的事实",
                "isFinal": True,
            }
        ],
        1_000_000,
    )
    assert "[证据 id=live-48 t=00:12]" in normalized
    assert "[证据 id=missing" not in normalized
    assert normalized.endswith("[证据 待确认]")
    assert evidence_marker_stats(normalized) == {
        "evidenceMarkerCount": 1,
        "pendingEvidenceCount": 1,
    }

    # 全角【证据 …】与嵌套 [[证据 …], [证据 …]] 都要被规范化为标准单层格式
    ragged = normalize_evidence_tags(
        "结论【证据 id=a-1 t=01:02】待办[[证据 id=a-2 t=03:04], [证据 id=a-3 t=05:06]]"
    )
    assert "【" not in ragged and "】" not in ragged
    assert "[[证据" not in ragged
    assert "[证据 id=a-1 t=01:02]" in ragged
    assert "[证据 id=a-2 t=03:04]" in ragged
    assert "[证据 id=a-3 t=05:06]" in ragged
    assert "[证据 id=a-2 t=03:04] [证据 id=a-3 t=05:06]" in ragged

    # audioStartMs 有限非负时优先按录音轴计算
    assert format_evidence_time(1_012_000, 1_000_000, 3_700_000) == "61:40"
    assert format_evidence_time(None, 0, 0) == "00:00"
    # 缺失/非法时回退 (at - started_at) / 1000
    assert format_evidence_time(1_012_000, 1_000_000, None) == "00:12"
    assert format_evidence_time(1_012_000, 1_000_000, -5) == "00:12"
    assert format_evidence_time(1_012_000, 1_000_000, "abc") == "00:12"
    assert format_evidence_time(1_012_000, 1_000_000, float("inf")) == "00:12"
    assert format_evidence_time(1_012_000, 1_000_000) == "00:12"

    # 百分钟长会：三位分钟的时间戳必须能匹配标准证据标记
    assert CANONICAL_EVIDENCE_MARKER_RE.search("[证据 id=live-9 t=105:30]")
    assert CANONICAL_EVIDENCE_MARKER_RE.search("[证据 id=live-9 t=61:40]")
    assert not CANONICAL_EVIDENCE_MARKER_RE.search("[证据 id=live-9 t=1:30]")
    assert format_evidence_time(0, 0, 6_330_000) == "105:30"

    evidence_lines = [
        "[证据 id=line-1 t=00:01] [我] 确认采用方案",
        "[证据 id=line-2 t=00:02] [对方] 下周提交接口说明",
    ]
    assert build_evidence_catalog(evidence_lines) == "\n".join(evidence_lines)
    final_prompt = build_final_prompt(
        "长会",
        "- [ ] 周五整理接口",
        "【部分 1】事实摘要",
        "\n\n【完整证据目录】\n" + evidence_lines[0],
    )
    assert "[证据 id=line-1 t=00:01]" in final_prompt
    assert "原样复制" in PART_SYSTEM
    assert "完整证据目录" in FINAL_SYSTEM
    print("ok: minutes structure and safe missing sections")


if __name__ == "__main__":
    main()
