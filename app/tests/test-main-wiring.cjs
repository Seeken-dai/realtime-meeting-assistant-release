const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const store = require("../electron/meeting-store.cjs");

const mainSource = fs.readFileSync(
  path.resolve(__dirname, "../electron/main.cjs"),
  "utf8",
);
const preloadSource = fs.readFileSync(
  path.resolve(__dirname, "../electron/preload.cjs"),
  "utf8",
);

// 1. Every ipcRenderer.invoke(...) channel exposed in preload.cjs MUST have an ipcMain.handle(...) in main.cjs
const preloadChannels = [
  ...preloadSource.matchAll(/ipcRenderer\.invoke\("([^"]+)"/g),
].map((m) => m[1]);
assert.ok(preloadChannels.length > 30, "preload should expose desktop IPC channels");
for (const channel of preloadChannels) {
  assert.ok(
    mainSource.includes(`ipcMain.handle("${channel}"`),
    `IPC channel "${channel}" in preload.cjs must have a matching ipcMain.handle in main.cjs`,
  );
}

// 2. Pruned ALLOWED_EXTERNAL_HOSTS: removed vendors must not remain
for (const bannedHost of [
  "console.volcengine.com",
  "console.cloud.tencent.com",
  "mimo.mi.com",
  "open.bigmodel.cn",
  "platform.moonshot.cn",
  "console.x.ai",
]) {
  assert.ok(
    !mainSource.includes(bannedHost),
    `Retired external console host "${bannedHost}" must be removed from main.cjs`,
  );
}
for (const keptHost of [
  "www.xfyun.cn",
  "console.xfyun.cn",
  "bailian.console.aliyun.com",
  "aistudio.google.com",
  "platform.deepseek.com",
]) {
  assert.ok(
    mainSource.includes(keptHost),
    `Retained console host "${keptHost}" must stay in ALLOWED_EXTERNAL_HOSTS`,
  );
}

// 3. Modern Windows chrome + floating overlay + lifecycle invariants
assert.match(mainSource, /Menu\.setApplicationMenu\(null\)/);
assert.match(mainSource, /titleBarStyle:\s*"hidden"/);
assert.match(mainSource, /titleBarOverlay:\s*\{/);
assert.match(mainSource, /nativeTheme\.themeSource\s*=/);
assert.match(mainSource, /setContentProtection\(prefs\.contentProtection\)/);
assert.match(mainSource, /prefs\.minimizeMain !== false/);
assert.match(mainSource, /mainWindowMinimizedByFloating = true/);
assert.match(mainSource, /floatingWindow\.on\("resize"/);
assert.match(mainSource, /saveFloatingWindowSizeNow/);
assert.match(mainSource, /args\.push\("--voiceprint-cache-dir", voiceprintFeatureCacheDir\(\)\)/);
assert.doesNotMatch(mainSource, /args\.push\("--me",\s*String\(options\.me\)\)/);
assert.match(mainSource, /type:\s*"voiceprint_enroll"[\s\S]{0,20}\}\)/);
assert.match(mainSource, /await waitForBridgeClose\(5000\)/);
assert.match(mainSource, /storageMode:\s*encryptionAvailable \? "safeStorage" : "plaintext"/);
assert.match(mainSource, /if \(opts\.cleanTranscript !== false\)/);
assert.match(mainSource, /upper === "PYTHONPATH" \|\| upper === "PYTHONHOME"/);
assert.match(mainSource, /env\.PYTHONNOUSERSITE = "1"/);
assert.match(mainSource, /"suggestion_item"/);
assert.match(mainSource, /"tone_changed"/);
assert.match(mainSource, /"suggestion_adopted"/);
assert.match(mainSource, /"suggestion_rewritten"/);
assert.match(mainSource, /command:\s*"update_notes"/);
assert.match(mainSource, /registerFloatingShortcuts/);
assert.match(mainSource, /unregisterFloatingShortcuts/);
assert.match(mainSource, /CommandOrControl\+Alt\+1/);
assert.doesNotMatch(
  mainSource,
  /spawn\(pythonPath,[\s\S]{0,220}env:\s*\{\s*\.\.\.process\.env/,
  "All spawn(pythonPath, ...) calls must go through pythonProcessEnv()",
);

// 4. SQLite legacy placeholder sanitization (both on write and when reading existing legacy rows)
const root = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-wiring-test-"));
const dbPath = path.join(root, "legacy-runtime.sqlite");
try {
  store.saveMeetingRecord(dbPath, {
    id: "m-placeholder",
    title: "遗留占位符测试",
    startedAt: 1000,
    status: "completed",
    runtimeConfig: {
      provider: "config.py 默认",
      model: "供应商默认模型",
      asrProvider: "config.py 默认",
      asrModel: "供应商默认模型",
      asrLang: "zh_en",
      timeoutSeconds: 12,
      suggestionCount: 3,
      silenceSeconds: 3,
      glossaryStatus: "loaded",
      glossaryCount: 1,
    },
    lastError: {
      stage: "minutes",
      provider: "config.py 默认",
      model: "供应商默认模型",
      message: "超时",
      at: 2000,
    },
    transcript: [],
    batches: [],
  });
  const saved = store.loadMeetingRecord(dbPath, "m-placeholder");
  assert.equal(saved.runtimeConfig.provider, "");
  assert.equal(saved.runtimeConfig.model, "");
  assert.equal(saved.runtimeConfig.asrProvider, "");
  assert.equal(saved.runtimeConfig.asrModel, "");
  assert.equal(saved.lastError.provider, undefined);
  assert.equal(saved.lastError.model, undefined);

  // Simulate an old SQLite row written before this fix directly in DB
  store.closeDatabase();
  const rawDb = new DatabaseSync(dbPath);
  rawDb
    .prepare("UPDATE meetings SET runtime_config_json = ?, last_error_json = ? WHERE id = ?")
    .run(
      JSON.stringify({
        provider: "config.py 默认",
        model: "供应商默认模型",
        asrProvider: "aliyun",
        asrLang: "zh_en",
      }),
      JSON.stringify({
        stage: "minutes",
        provider: "config.py 默认",
        model: "供应商默认模型",
        message: "old error",
        at: 3000,
      }),
      "m-placeholder",
    );
  rawDb.close();
  const loadedLegacy = store.loadMeetingRecord(dbPath, "m-placeholder");
  assert.equal(loadedLegacy.runtimeConfig.provider, "");
  assert.equal(loadedLegacy.runtimeConfig.model, "");
  assert.equal(loadedLegacy.runtimeConfig.asrProvider, "aliyun");
  assert.equal(loadedLegacy.lastError.provider, undefined);
  assert.equal(loadedLegacy.lastError.model, undefined);
} finally {
  store.closeDatabase();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("ok: main.cjs/preload.cjs IPC parity, pruned hosts, chrome/lifecycle wiring & legacy placeholder sanitization");
