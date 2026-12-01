import assert from "node:assert/strict";
import { buildMeetingDelta } from "../src/meeting-incremental.ts";
import type { MeetingRecord } from "../src/types.ts";

const base: MeetingRecord = {
  id: "m", title: "test", startedAt: 1, status: "active",
  transcript: [], batches: [], speakers: [],
};
const next: MeetingRecord = {
  ...base,
  transcript: [{ id: "a", speaker: "对方", text: "A", isFinal: true, at: 2 }],
};
assert.deepEqual(buildMeetingDelta(null, next).transcriptsUpsert.map((item) => item.id), ["a"]);
const edited: MeetingRecord = {
  ...next,
  transcript: [{ ...next.transcript[0], text: "edited" }],
  batches: [{ id: "b", elapsed: 0, at: 3, hits: [], suggestions: [] }],
};
const delta = buildMeetingDelta(next, edited);
assert.deepEqual(delta.transcriptsUpsert.map((item) => item.text), ["edited"]);
assert.deepEqual(delta.batchesUpsert.map((item) => item.id), ["b"]);
const removed = buildMeetingDelta(edited, base);
assert.deepEqual(removed.transcriptDeleteIds, ["a"]);
assert.deepEqual(removed.batchDeleteIds, ["b"]);
console.log("ok: renderer incremental upsert/edit/delete diff");
