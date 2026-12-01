function formatStamp(at) {
  return new Date(at).toLocaleString("zh-CN", { hour12: false });
}

/**
 * 渲染导出内容。
 *
 * 导出会包含建议及其分级与引用来源 —— 这些是判断"当时为什么这么说"的
 * 依据，会后复盘和交接时比转写本身更有价值，不能只导转写。
 */
function renderExport(record, ext) {
  const lines = [];
  const h = (level, text) => (ext === "md" ? `${"#".repeat(level)} ${text}` : text);

  lines.push(h(1, record.title), "");
  lines.push(`时间：${formatStamp(record.startedAt)}`);
  if (record.endedAt) lines.push(`结束：${formatStamp(record.endedAt)}`);
  if (record.projectName) lines.push(`项目：${record.projectName}`);
  if (record.documents?.length) {
    lines.push(
      `知识范围：${record.documents.map((d) => d.name).join("、")}`,
    );
  } else {
    lines.push("知识范围：未使用知识文档");
  }
  lines.push("");

  lines.push(h(2, "转写全文"), "");
  // 与会中界面一致的合并规则：
  // 1) 一方有说话人 ID、另一方没有时不强行按同名合并（ID 是权威身份）；
  // 2) 相邻两段间隔超过 3 秒时分段，保持阅读时的对话节奏。
  const MERGE_GAP_MS = 3000;
  const merged = [];
  let lastRaw = null;
  for (const item of record.transcript || []) {
    const prev = merged[merged.length - 1];
    const gapMs = lastRaw ? Number(item.at) - Number(lastRaw.at) : Infinity;
    const same =
      prev &&
      gapMs <= MERGE_GAP_MS &&
      ((item.speakerId && prev.speakerId && item.speakerId === prev.speakerId) ||
        (!item.speakerId && !prev.speakerId && item.speaker === prev.speaker));
    if (same) {
      const left = String(prev.text || "").trimEnd();
      const right = String(item.text || "").trimStart();
      const needSpace =
        /[A-Za-z0-9]$/.test(left) && /^[A-Za-z0-9]/.test(right);
      prev.text = needSpace ? `${left} ${right}` : `${left}${right}`;
    } else {
      merged.push({ ...item });
    }
    lastRaw = item;
  }
  for (const item of merged) {
    const stamp = new Date(item.at).toLocaleTimeString("zh-CN", { hour12: false });
    lines.push(
      ext === "md"
        ? `**${item.speaker}**（${stamp}）：${item.text}`
        : `[${stamp}] ${item.speaker}：${item.text}`,
    );
    lines.push("");
  }

  lines.push(h(2, "会议笔记"), "", record.notesMarkdown || "", "");

  if (record.minutes?.content) {
    lines.push(h(2, "会议纪要"), "");
    lines.push(record.minutes.content.trim(), "");
  }

  if (record.batches.length) {
    lines.push(h(2, "会中建议"), "");
    const levelLabel = {
      grounded: "有依据",
      advisory: "经验建议",
      clarify: "无依据·仅澄清",
    };
    for (const batch of [...record.batches].reverse()) {
      lines.push(h(3, `${formatStamp(batch.at)}`), "");
      batch.suggestions.forEach((suggestion, index) => {
        const level =
          levelLabel[suggestion.level] ||
          (suggestion.grounded === false ? "无依据" : "有依据");
        lines.push(`${index + 1}. [${level}] ${suggestion.intent}`);
        lines.push(`   话术：${suggestion.script}`);
        if (suggestion.references?.length) {
          lines.push(`   依据：${suggestion.references.join("、")}`);
        }
        if (suggestion.evidence?.length) {
          suggestion.evidence.forEach((evidence) => {
            lines.push(
              `   已核验原文（${evidence.source || "候选资料"}）：${evidence.quote}`,
            );
          });
        }
        lines.push("");
      });
    }
  }

  lines.push("---", "由「实时会议话术助手」导出。AI 建议仅供参考。");
  return lines.join("\n");
}

module.exports = { renderExport };
