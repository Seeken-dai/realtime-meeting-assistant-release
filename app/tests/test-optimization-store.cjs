const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  saveMeetingRecord,
  saveMeetingDelta,
  loadMeetingRecord,
  listMeetingSummaries,
  deleteMeetingRecords,
  closeDatabase,
} = require("../electron/meeting-store.cjs");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-optimization-store-"));
const dbPath = path.join(root, "scale.sqlite");

try {
  const base = {
    id: "long-meeting",
    title: "三小时合成会议",
    startedAt: 1_900_000_000_000,
    status: "active",
    scene: "general",
    meetingMode: "in_person",
    transcript: [],
    batches: [],
    speakers: [],
  };
  saveMeetingRecord(dbPath, base);
  const deltaStarted = performance.now();
  for (let index = 0; index < 600; index += 1) {
    saveMeetingDelta(dbPath, {
      meeting: { ...base, endedAt: undefined },
      transcriptsUpsert: [{
        id: `line-${index}`,
        speaker: index % 2 ? "我" : "对方",
        speakerId: index % 2 ? "me" : "other",
        text: `合成发言 ${index}`,
        isFinal: true,
        at: base.startedAt + index * 18_000,
        audioStartMs: index * 18_000,
        audioEndMs: index * 18_000 + 1_000,
      }],
      transcriptDeleteIds: [],
      batchesUpsert: index % 60 === 0 ? [{
        id: `batch-${index}`,
        elapsed: 0.1,
        at: base.startedAt + index * 18_000,
        hits: [],
        suggestions: [{ intent: "合成", script: `建议 ${index}`, references: [] }],
      }] : [],
      batchDeleteIds: [],
      ...(index === 0 ? { speakers: [
        { id: "me", name: "我", isMe: true },
        { id: "other", name: "对方", isMe: false },
      ] } : {}),
    });
  }
  const deltaElapsed = performance.now() - deltaStarted;
  let long = loadMeetingRecord(dbPath, base.id);
  assert.equal(long.transcript.length, 600);
  assert.equal(long.batches.length, 10);
  saveMeetingDelta(dbPath, {
    meeting: base,
    transcriptsUpsert: [{ ...long.transcript[0], text: "重复 ID 定点更新" }],
    transcriptDeleteIds: ["line-1"],
    batchesUpsert: [], batchDeleteIds: ["batch-0"],
  });
  long = loadMeetingRecord(dbPath, base.id);
  assert.equal(long.transcript.length, 599);
  assert.equal(long.transcript.find((item) => item.id === "line-0").text, "重复 ID 定点更新");
  assert.equal(long.batches.length, 9);

  const seedStarted = performance.now();
  for (let index = 0; index < 1000; index += 1) {
    saveMeetingRecord(dbPath, {
      ...base,
      id: `history-${String(index).padStart(4, "0")}`,
      title: index === 777 ? "智造云专项" : `历史会议 ${index}`,
      startedAt: base.startedAt - index - 1,
      status: "completed",
      transcript: [{
        id: "line", speaker: "对方", speakerId: "other",
        text: index === 555 ? "正文needle中文短词" : `普通正文 ${index}`,
        isFinal: true, at: base.startedAt - index,
      }],
      batches: [{
        id: "batch", elapsed: 0, at: base.startedAt - index,
        suggestions: [{ intent: "意图", script: index === 333 ? "建议needle" : "普通建议", references: [] }],
      }],
    });
  }
  const seedElapsed = performance.now() - seedStarted;
  const pageStarted = performance.now();
  const first = listMeetingSummaries(dbPath, { limit: 50 });
  const pageElapsed = performance.now() - pageStarted;
  assert.equal(first.records.length, 50);
  assert.ok(first.nextCursor);
  const second = listMeetingSummaries(dbPath, { limit: 50, cursor: first.nextCursor });
  assert.equal(second.records.length, 50);
  assert.equal(new Set([...first.records, ...second.records].map((item) => item.id)).size, 100);
  assert.equal(listMeetingSummaries(dbPath, { query: "智造云" }).records.length, 1);
  assert.equal(listMeetingSummaries(dbPath, { query: "正文needle" }).records.length, 1);
  assert.equal(listMeetingSummaries(dbPath, { query: "建议needle" }).records.length, 1);
  assert.ok(listMeetingSummaries(dbPath, { query: "" }).records.length > 0);
  deleteMeetingRecords(dbPath, ["history-0777"]);
  assert.equal(listMeetingSummaries(dbPath, { query: "智造云" }).records.length, 0);

  console.log(
    `ok: logical 3h incremental stream (600 events ${deltaElapsed.toFixed(1)}ms) + ` +
    `1000-record seed ${seedElapsed.toFixed(1)}ms + first page ${pageElapsed.toFixed(1)}ms + Chinese/body/suggestion search`,
  );
} finally {
  closeDatabase();
  fs.rmSync(root, { recursive: true, force: true });
}
