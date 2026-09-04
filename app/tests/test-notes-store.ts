import assert from "node:assert/strict";
import { NotesStore, insertNotePrefix } from "../src/notes-store.ts";
import type { NotesValue } from "../src/notes-store.ts";

const drafts = new Map<string, string>();
const storage = { getItem: (key: string) => drafts.get(key) ?? null,
  setItem: (key: string, value: string) => { drafts.set(key, value); },
  removeItem: (key: string) => { drafts.delete(key); } };
const writes: { id: string; content: string; resolve: (value: NotesValue) => void; reject: (error: Error) => void }[] = [];
const store = new NotesStore(storage, (id, content) => new Promise((resolve, reject) => writes.push({ id, content, resolve, reject })));
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

store.hydrate("meeting-a", { notesMarkdown: "旧笔记", notesUpdatedAt: 1 });
store.edit("meeting-a", "第一版");
const savingA = store.flush("meeting-a");
store.edit("meeting-a", "第二版\n- [ ] 周五跟进");
store.hydrate("meeting-a", { notesMarkdown: "后台旧快照", notesUpdatedAt: 1 });
assert.equal(writes.length, 1, "same meeting writes must be serialized");
store.edit("meeting-b", "另一场会议");
const savingB = store.flush("meeting-b");
assert.equal(writes.length, 2, "another meeting can save independently");
writes[0].resolve({ notesMarkdown: "第一版", notesUpdatedAt: 2 });
await tick();
assert.equal(store.get("meeting-a").notesMarkdown, "第二版\n- [ ] 周五跟进");
assert.equal(drafts.get("meeting-notes-draft:meeting-a"), "第二版\n- [ ] 周五跟进");
assert.equal(writes[2].content, "第二版\n- [ ] 周五跟进");
writes[2].resolve({ notesMarkdown: writes[2].content, notesUpdatedAt: 3 });
writes[1].resolve({ notesMarkdown: "另一场会议", notesUpdatedAt: 4 });
await Promise.all([savingA, savingB]);
assert.equal(drafts.size, 0);
assert.equal(store.get("meeting-a").status, "saved");

store.edit("meeting-a", "");
const failed = store.flush("meeting-a");
writes[3].reject(new Error("磁盘不可写"));
await assert.rejects(failed, /磁盘不可写/);
assert.equal(store.get("meeting-a").status, "error");
assert.equal(drafts.get("meeting-notes-draft:meeting-a"), "", "empty drafts must survive failure");
const recovered = new NotesStore(storage, async (_id, content) => ({ notesMarkdown: content, notesUpdatedAt: 5 }));
recovered.hydrate("meeting-a", { notesMarkdown: "旧正文", notesUpdatedAt: 3 });
assert.equal(recovered.get("meeting-a").notesMarkdown, "");
await recovered.flushAll();
assert.equal(recovered.get("meeting-a").status, "saved");
assert.equal(drafts.size, 0);

let debouncedWrites = 0;
const debounce = new NotesStore(storage, async (_id, content) => {
  debouncedWrites++;
  return { notesMarkdown: content, notesUpdatedAt: 10 };
});
debounce.edit("debounce", "甲");
debounce.edit("debounce", "甲乙");
assert.equal(debouncedWrites, 0);
await new Promise((resolve) => setTimeout(resolve, 550));
assert.equal(debouncedWrites, 1);
assert.equal(debounce.get("debounce").notesMarkdown, "甲乙");
debounce.edit("debounce", "退出前最后一句");
await debounce.flushAll();
assert.equal(debouncedWrites, 2, "flush must include input inside the debounce interval");
assert.equal(insertNotePrefix("细节", 2, 2, "- [ ] ").value, "细节\n- [ ] ");
assert.deepEqual(insertNotePrefix("跟进", 0, 2, "- "), { value: "- 跟进", cursor: 4 });
console.log("ok: notes debounce, concurrent edits, meeting isolation, stale snapshots, failed/empty draft recovery, shutdown flush");
