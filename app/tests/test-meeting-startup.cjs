const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  WARMUP_CACHE_TTL_MS,
  createWarmupContext,
  createWarmupCacheEntry,
  resolveWarmupVocabularyId,
  resolveStaleWarmupVocabularyId,
} = require("../electron/meeting-startup.cjs");
const { recommendMeetingScene } = require("../electron/meeting-scene.cjs");

const now = 1_000_000;
const glossary = [{ term: "智造云", weight: 8, scope: "project" }];
const p1 = createWarmupContext(
  { projectId: "p1", asrProvider: "ALIYUN" },
  glossary,
);
const cache = createWarmupCacheEntry({ vocabularyId: "vocab-p1" }, p1, now);

assert.equal(resolveWarmupVocabularyId(cache, p1, now + 1), "vocab-p1");
assert.equal(
  resolveWarmupVocabularyId(
    cache,
    createWarmupContext({ projectId: "p2", asrProvider: "aliyun" }, glossary),
    now + 1,
  ),
  null,
  "a vocabulary must not cross project boundaries",
);
assert.equal(
  resolveWarmupVocabularyId(
    cache,
    createWarmupContext({ projectId: "p1", asrProvider: "xfyun" }, glossary),
    now + 1,
  ),
  null,
  "a vocabulary must not cross ASR providers",
);
assert.equal(
  resolveWarmupVocabularyId(
    cache,
    createWarmupContext(
      { projectId: "p1", asrProvider: "aliyun", asrModel: "qwen-audio-3.0-asr-flash-streaming" },
      glossary,
    ),
    now + 1,
  ),
  null,
  "a vocabulary must not cross ASR models",
);
assert.equal(
  resolveWarmupVocabularyId(
    cache,
    createWarmupContext(
      { projectId: "p1", asrProvider: "aliyun" },
      [{ term: "ERP", weight: 8, scope: "project" }],
    ),
    now + 1,
  ),
  null,
  "a vocabulary must be invalidated when terms change",
);
assert.equal(
  resolveWarmupVocabularyId(cache, p1, now + WARMUP_CACHE_TTL_MS),
  null,
  "the 15-minute TTL is exclusive",
);
assert.equal(
  resolveStaleWarmupVocabularyId(cache, p1, now + WARMUP_CACHE_TTL_MS + 1),
  "vocab-p1",
  "a matching stale vocabulary may be reused after the warmup TTL",
);
assert.equal(
  resolveStaleWarmupVocabularyId(cache, p1, now + 31 * 24 * 60 * 60 * 1000),
  null,
  "a stale vocabulary must eventually expire",
);

assert.deepEqual(recommendMeetingScene({ title: "XX 项目需求澄清会" }), {
  scene: "general",
  label: "通用会议",
  reason: "本场标题、项目和已选资料没有明显的业务信号，先使用通用会议。",
  confidence: "low",
});
assert.equal(
  recommendMeetingScene({ title: "客户报价与采购沟通" }).scene,
  "sales",
);
assert.equal(
  recommendMeetingScene({ title: "接口验收评审" }).scene,
  "requirements",
);
assert.equal(
  recommendMeetingScene({ title: "客户需求沟通" }).scene,
  "general",
  "conflicting signals should not silently pick one scene",
);
assert.equal(
  recommendMeetingScene({ documentNames: ["接口说明.md"] }).scene,
  "general",
  "a single weak document-name hit should keep the general scene",
);

const warmupScript = path.resolve(__dirname, "../../poc/warmup_meeting.py");
assert.equal(fs.existsSync(warmupScript), true, "warmup script must exist");
const mainSource = fs.readFileSync(
  path.resolve(__dirname, "../electron/main.cjs"),
  "utf8",
);
assert.match(
  mainSource,
  /const warmupPath = path\.join\(pocRoot, "warmup_meeting\.py"\)/,
  "Electron main must define the warmup script path",
);
assert.match(mainSource, /ipcMain\.handle\("meeting:prepare"/);
assert.match(mainSource, /ipcMain\.handle\("meeting:discard-preparation"/);
assert.match(mainSource, /if \(prepared\) args\.push\("--require-begin"\)/);
assert.match(mainSource, /preparedBridge\.events\.slice\(\)/);
assert.match(
  mainSource,
  /!bridgeReportedEnded\s*&&\s*!benignShutdownStderr/,
  "known ASR shutdown transport errors must not be promoted to fatal startup failures",
);
// 良性关闭判定必须逐行严格校验：绝不能把整段多行 stderr 一把正则豁免。
assert.match(
  mainSource,
  /function isBenignAsrShutdownLine\(/,
  "benign shutdown detection must validate single stderr lines, not multi-line strings",
);
assert.match(
  mainSource,
  /bridgeStderr\s*\n\s*\.split\(\/\\r\?\\n\/\)/,
  "the bridge close handler must split stderr into lines before filtering benign shutdown noise",
);
assert.match(
  mainSource,
  /rawStderrLines\.length > 0 &&[\s\S]{0,200}meaningfulStderrLines\.length === 0/,
  "stderr is only benign when every line is a known benign shutdown warning",
);
assert.doesNotMatch(
  mainSource,
  /isBenignAsrShutdownLine\(\s*"bridge"\s*,\s*bridgeStderr\s*\)/,
  "the accumulated multi-line stderr string must never be matched as a single benign message",
);
// 直接在 Node 里执行 main.cjs 中的逐行校验函数，
// 验证“良性告警 + 真实 Traceback 绝不判为良性”。
{
  const benignLineFn = mainSource.match(
    /function isBenignAsrShutdownLine\(stage, line\) \{[\s\S]*?\n\}/,
  );
  assert.ok(benignLineFn, "isBenignAsrShutdownLine must be defined in main.cjs");
  const evaluate = new Function(
    "stage",
    "line",
    `${benignLineFn[0]}; return isBenignAsrShutdownLine(stage, line);`,
  );
  assert.equal(
    evaluate("bridge", "[sounddevice] 状态告警: 设备暂时不可用"),
    true,
    "a known sounddevice status warning line stays benign",
  );
  assert.equal(
    evaluate(
      "bridge",
      "aiohttp.client_exceptions.ClientConnectionResetError: Cannot write to closing transport",
    ),
    true,
    "the known transport reset line stays benign",
  );
  assert.equal(
    evaluate("bridge", "Traceback (most recent call last):"),
    false,
    "a Python traceback line must never be treated as a benign shutdown warning",
  );
  assert.equal(
    evaluate(
      "bridge",
      "[sounddevice] 状态告警: 设备暂时不可用 Traceback (most recent call last): RuntimeError: boom",
    ),
    false,
    "a line mixing a benign warning and an exception must not be exempted",
  );
}

console.log("ok: warmup cache scope + scene recommendation + runtime path");
