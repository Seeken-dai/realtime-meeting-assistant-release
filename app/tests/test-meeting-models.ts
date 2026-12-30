import assert from "node:assert/strict";
import { meetingModels } from "../src/meetingModels.ts";

// 1. Gemini: flash-lite MUST outrank flash and pro for low-latency live meetings.
const geminiRows = [
  "gemini-2.0-flash",
  "gemini-3.1-pro",
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-4-preview",
  "gemini-embedding",
  "gemini-3.6-flash-tts",
  "gemini-3.6-flash-image",
  "gemma-27b",
].map((model) => ({ model, ok: true }));

assert.deepEqual(
  meetingModels(geminiRows, "gemini", "").map((m) => m.model),
  ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.1-pro"],
  "Gemini must rank flash-lite ahead of flash and pro",
);
assert.equal(
  meetingModels(geminiRows, "gemini", geminiRows[0].model)[0],
  geminiRows[0],
  "Current selection stays reachable at index 0",
);

// 2. Aliyun: prioritize fast chat aliases and filter vision/coder/reasoning/ASR models.
const aliyunRows = [
  "qwen-max",
  "qwen-vl-max",
  "qwen-coder-plus",
  "qwq-32b",
  "qwen-plus",
  "qwen-turbo",
  "qwen-flash",
  "paraformer-realtime-v2",
  "wanx-v1",
  "qwen-omni-turbo",
].map((model) => ({ model, ok: true }));

assert.deepEqual(
  meetingModels(aliyunRows, "aliyun", "").map((m) => m.model),
  ["qwen-flash", "qwen-turbo", "qwen-plus", "qwen-max"],
  "Aliyun must prioritize qwen-flash/turbo/plus/max and exclude multimodal/coder/reasoning models",
);

// 3. DeepSeek: prioritize fast flash/chat and exclude slow reasoner/r1 models.
const deepseekRows = [
  "deepseek-reasoner",
  "deepseek-v4-pro",
  "deepseek-r1",
  "deepseek-chat",
  "deepseek-flash",
  "deepseek-coder",
].map((model) => ({ model, ok: true }));

assert.deepEqual(
  meetingModels(deepseekRows, "deepseek", "").map((m) => m.model),
  ["deepseek-flash", "deepseek-chat", "deepseek-v4-pro"],
  "DeepSeek must exclude reasoner/r1/coder and rank flash first",
);

// 4. xfyun-x2-flash: keep spark models only.
const xfyunRows = ["spark-x", "random-embedding"].map((model) => ({ model, ok: true }));
assert.deepEqual(
  meetingModels(xfyunRows, "xfyun-x2-flash", "").map((m) => m.model),
  ["spark-x"],
);

// 5. Custom: allow arbitrary user-hosted / OpenAI-compatible models while dropping failed rows.
assert.equal(meetingModels([{ model: "old", ok: false }], "custom", "").length, 0);
const customRows = [
  { model: "kimi-k3.2-flash", ok: true },
  { model: "glm-4.7-flash", ok: true },
  { model: "grok-4.5", ok: true },
];
assert.equal(meetingModels(customRows, "custom", "").length, 3);

console.log("ok: model shortlist ranking for all 5 retained LLM providers");
