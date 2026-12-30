const assert = require("node:assert/strict");
const {
  renderExport,
  renderMinutesExport,
  stripEvidenceMarkers,
} = require("../electron/meeting-export.cjs");

// 1. stripEvidenceMarkers removes all marker variants while preserving tasks and 【headings】
const rawMinutes = [
  "## 【一、核心结论】",
  "- 确认金额分档审批需要定制开发 [证据 id=t3 t=00:34]。",
  "- 需在周五前回收例外规则 [[证据 id=t3 t=00:34], [证据 id=t4 t=00:42]]",
  "- 接口文档待补充 ［证据 待确认］",
  "- 排期暂未承诺 【证据 id=t5 t=01:02】",
  "",
  "## 二、待办清单",
  "- [ ] 向客户收集金额区间表 [证据 id=t3 t=00:34]",
  "- [x] 已发出会议纪要初稿 [证据 待确认]",
].join("\n");

const cleaned = stripEvidenceMarkers(rawMinutes);
assert.ok(cleaned.includes("## 【一、核心结论】"), "normal Chinese brackets in headings must stay intact");
assert.ok(cleaned.includes("- [ ] 向客户收集金额区间表"), "unchecked task prefix must stay intact");
assert.ok(cleaned.includes("- [x] 已发出会议纪要初稿"), "checked task prefix must stay intact");
assert.ok(cleaned.includes("确认金额分档审批需要定制开发。"), "punctuation spacing must stay clean");
assert.doesNotMatch(cleaned, /证据\s+(?:id=|待确认)/, "no raw evidence markers may remain");
assert.doesNotMatch(
  cleaned.replace(/^(\s*[-*+]\s+\[[ xX]\]\s+)/gm, ""),
  /\[\s*\]/,
  "no empty leftover brackets may remain outside task checkboxes",
);

// 2. renderExport strips evidence markers and supports explicit transcriptVersion selection
const record = {
  id: "m-export",
  title: "审批流评审",
  startedAt: 1_700_000_000_000,
  endedAt: 1_700_001_800_000,
  projectName: "智造云二期",
  documents: [{ id: "d1", name: "产品清单.md", path: "D:/docs/产品清单.md" }],
  transcriptVersion: "offline",
  transcript: [
    { id: "off-1", speaker: "客户-张总", speakerId: "1", text: "这是会后分离版本正文", isFinal: true, at: 1_700_000_010_000 },
  ],
  transcriptVersions: {
    realtime: {
      generatedAt: 1_700_001_800_000,
      speakers: [],
      transcript: [
        { id: "rt-1", speaker: "对方", speakerId: "other", text: "这是实时转写版本正文", isFinal: true, at: 1_700_000_010_000 },
      ],
    },
    offline: {
      generatedAt: 1_700_001_900_000,
      speakers: [],
      transcript: [
        { id: "off-1", speaker: "客户-张总", speakerId: "1", text: "这是会后分离版本正文", isFinal: true, at: 1_700_000_010_000 },
      ],
    },
  },
  notesMarkdown: "- 关注例外规则",
  minutes: {
    content: rawMinutes,
    generatedAt: 1_700_002_000_000,
    sourceVersion: "offline",
  },
  batches: [],
};

// Default active version (offline)
const mdDefault = renderExport(record, "md");
assert.ok(mdDefault.includes("这是会后分离版本正文"));
assert.ok(!mdDefault.includes("这是实时转写版本正文"));
assert.ok(mdDefault.includes("转写版本：会后分离版"));
assert.doesNotMatch(mdDefault, /\[证据/);

// Explicit realtime version override
const txtRealtime = renderExport(record, "txt", { transcriptVersion: "realtime" });
assert.ok(txtRealtime.includes("这是实时转写版本正文"));
assert.ok(!txtRealtime.includes("这是会后分离版本正文"));
assert.ok(txtRealtime.includes("转写版本：实时转写版"));
assert.doesNotMatch(txtRealtime, /\[证据/);

// 3. renderMinutesExport standalone Markdown export
const minutesMd = renderMinutesExport(record);
assert.ok(minutesMd.startsWith("# 审批流评审 — 会议纪要"));
assert.ok(minutesMd.includes("来源版本：会后分离版"));
assert.ok(minutesMd.includes("## 【一、核心结论】"));
assert.ok(minutesMd.includes("- [ ] 向客户收集金额区间表"));
assert.doesNotMatch(minutesMd, /证据\s+(?:id=|待确认)/);
assert.equal(renderMinutesExport({ ...record, minutes: null }), "");

console.log("ok: meeting export evidence stripping, transcriptVersion selection, and standalone minutes export");
