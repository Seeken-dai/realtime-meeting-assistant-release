const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const store = require("../electron/meeting-store.cjs");
const { renderExport } = require("../electron/meeting-export.cjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-notes-test-"));
const dbPath = path.join(root, "legacy.sqlite");
try {
  const original = store.saveMeetingRecord(dbPath, { id: "meeting-notes-test", title: "需求会议", startedAt: 1000,
    transcript: [{ id: "line-1", text: "确认范围", speaker: "我", isFinal: true, at: 1000 }], batches: [] });
  store.closeDatabase();
  const legacy = new DatabaseSync(dbPath);
  legacy.exec("ALTER TABLE meetings DROP COLUMN notes_markdown; ALTER TABLE meetings DROP COLUMN notes_updated_at; ALTER TABLE meetings DROP COLUMN minutes_notes_updated_at;");
  legacy.prepare("INSERT INTO meeting_memory_items (meeting_id,id,kind,status,content,source,created_at,updated_at) VALUES (?,?,'decision','confirmed',?,'user',1,1)")
    .run(original.id, "legacy-memory", "旧条目不进入新笔记");
  legacy.prepare("INSERT INTO meeting_glossary_candidates (meeting_id,id,term,created_at,updated_at) VALUES (?,?,?,1,1)")
    .run(original.id, "legacy-term", "领域词");
  legacy.close();
  const migrated = store.loadMeetingRecord(dbPath, original.id);
  assert.equal(migrated.notesMarkdown, "");
  assert.equal(migrated.notesUpdatedAt, 0);
  assert.equal(migrated.memoryItems, undefined);
  const saved = store.saveMeetingNotes(dbPath, original.id, "# 细节\n\n- [ ] 周五跟进\n- [x] 已发送  ");
  const version = saved.notesUpdatedAt;
  store.saveMeetingRecord(dbPath, { ...original, notesMarkdown: "旧快照不得覆盖", notesUpdatedAt: 0 });
  assert.equal(store.loadMeetingRecord(dbPath, original.id).notesMarkdown, saved.notesMarkdown);
  assert.equal(store.saveMeetingNotes(dbPath, original.id, saved.notesMarkdown).notesUpdatedAt, version, "same text keeps revision");
  store.saveMeetingRecord(dbPath, { ...original, minutes: { content: "# 会议纪要", generatedAt: Date.now(), sourceVersion: "realtime", notesUpdatedAt: version } });
  const changed = store.saveMeetingNotes(dbPath, original.id, "生成期间又补充了一句");
  const record = store.loadMeetingRecord(dbPath, original.id);
  assert.ok(changed.notesUpdatedAt > record.minutes.notesUpdatedAt);
  for (const ext of ["md", "txt"]) {
    const exported = renderExport(record, ext);
    assert.ok(exported.includes("会议笔记"));
    assert.ok(exported.includes(changed.notesMarkdown));
    assert.ok(exported.includes("确认范围"));
    assert.ok(!exported.includes("旧条目不进入新笔记"));
  }
  store.saveMeetingNotes(dbPath, original.id, "");
  store.closeDatabase();
  assert.equal(store.loadMeetingRecord(dbPath, original.id).notesMarkdown, "");
  store.closeDatabase();
  const check = new DatabaseSync(dbPath);
  assert.equal(check.prepare("SELECT content FROM meeting_memory_items").get().content, "旧条目不进入新笔记");
  assert.equal(check.prepare("SELECT term FROM meeting_glossary_candidates").get().term, "领域词");
  check.close();
  assert.throws(() => store.saveMeetingNotes(dbPath, "missing-meeting", "草稿"), /找不到会议/);
  assert.throws(() => store.saveMeetingNotes(dbPath, original.id, null), /文本/);
  console.log("ok: notes legacy migration, preservation, clear/reopen, snapshot isolation, minutes revision and export");
} finally {
  store.closeDatabase();
  fs.rmSync(root, { recursive: true, force: true });
}
