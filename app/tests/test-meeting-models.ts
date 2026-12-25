import assert from "node:assert/strict";
import { meetingModels } from "../src/meetingModels.ts";
const rows = ["gemini-2.0-flash","gemini-3.1-pro","gemini-3.1-flash-lite","gemini-3.2-flash",
 "gemini-4-preview","gemini-embedding","gemini-3.2-flash-tts","gemini-3.2-flash-image","gemma-27b"]
 .map(model => ({model,ok:true}));
assert.deepEqual(meetingModels(rows,"gemini","").map(m=>m.model),
 ["gemini-3.2-flash","gemini-3.1-flash-lite","gemini-3.1-pro"]);
assert.equal(meetingModels(rows,"gemini",rows[0].model)[0],rows[0]);
assert.equal(meetingModels([{model:"old",ok:false}], "custom","").length,0);
console.log("ok: model shortlist and current selection");
