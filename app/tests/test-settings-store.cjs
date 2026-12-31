const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  SettingsStore,
  SETTINGS_SCHEMA_VERSION,
  KNOWN_SECRET_KEYS,
  DEFAULT_FLOATING_PREFS,
  sanitizeRuntimeConfigValue,
  sanitizePersistedState,
  migrateSettingsV1ToV2,
} = require("../electron/settings-store.cjs");

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "meeting-settings-test-"));
  try {
    const target = path.join(root, "state.json");
    await fs.writeFile(target, JSON.stringify({ theme: "dark", marker: "old" }));

    let releaseRead;
    const slowRead = new Promise((resolve) => { releaseRead = resolve; });
    let loaded = false;
    const attempted = [];
    const guardedSave = (value) => {
      if (loaded) attempted.push(value);
    };
    guardedSave({ theme: "light", marker: "default" });
    const loading = (async () => {
      await slowRead;
      const saved = JSON.parse(await fs.readFile(target, "utf8"));
      loaded = true;
      guardedSave(saved);
    })();
    assert.equal(attempted.length, 0, "defaults must not save before bootstrap finishes");
    releaseRead();
    await loading;
    assert.equal(attempted.at(-1).marker, "old");

    const atomicStore = new SettingsStore(target);
    await atomicStore.save({ revision: -1 });
    await atomicStore.save({ revision: 0 });
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).revision, 0);
    assert.deepEqual(
      (await fs.readdir(root)).filter((name) => name.endsWith(".tmp")),
      [],
      "atomic replacement must not leave temporary files",
    );

    let writes = 0;
    const store = new SettingsStore(target, {
      writeJson: async (file, value) => {
        writes += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await fs.writeFile(file, JSON.stringify(value), "utf8");
      },
    });
    const saves = [];
    for (let index = 0; index < 30; index += 1) {
      saves.push(store.save({ revision: index }));
    }
    await Promise.all(saves);
    await store.flush();
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).revision, 29);
    assert.ok(writes < 30, "pending writes should be coalesced");

    let fail = true;
    const retryStore = new SettingsStore(target, {
      writeJson: async (file, value) => {
        if (fail) {
          fail = false;
          throw new Error("synthetic write failure");
        }
        await fs.writeFile(file, JSON.stringify(value), "utf8");
      },
    });
    await assert.rejects(retryStore.save({ revision: 30 }), /synthetic/);
    await retryStore.save({ revision: 31 });
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).revision, 31);

    // ── v2 schema, 9 pure secrets & runtime placeholder sanitization ──
    assert.equal(SETTINGS_SCHEMA_VERSION, 2);
    assert.deepEqual(KNOWN_SECRET_KEYS, [
      "ALIYUN_ASR_KEY",
      "XFYUN_LLM_ASR_APP_ID",
      "XFYUN_LLM_ASR_KEY_ID",
      "XFYUN_LLM_ASR_KEY_SECRET",
      "ALIYUN_LLM_KEY",
      "GEMINI_LLM_KEY",
      "XFYUN_X2_PASSWORD",
      "DEEPSEEK_LLM_KEY",
      "CUSTOM_LLM_KEY",
    ]);
    assert.equal(sanitizeRuntimeConfigValue("config.py 默认"), "");
    assert.equal(sanitizeRuntimeConfigValue("供应商默认模型"), "");
    assert.equal(sanitizeRuntimeConfigValue("qwen-flash"), "qwen-flash");

    // ── v1 -> v2 migration: moonshot -> custom + secrets split + deprecated fields stripped ──
    const moonshotMigrated = migrateSettingsV1ToV2({
      state: {
        meetingTitle: "旧标题",
        scene: "sales",
        meThreshold: 0.7,
        theme: "dark",
        llmProvider: "moonshot",
        llmModel: "moonshot-v1-8k",
        asrProvider: "volcano",
        asrModel: "paraformer-realtime-8k-v2",
        postMeetingAsrModel: "paraformer-8k-v2",
        localAsrModel: "zipformer-zh-14m",
      },
      secrets: {
        MOONSHOT_LLM_KEY: "sk-kimi-secret",
        ALIYUN_API_KEY: "sk-legacy-aliyun",
        ALIYUN_ASR_FILE_HOST: "https://files.example.com",
        VOLC_APP_KEY: "volc-legacy",
      },
      secretsFileExists: true,
    });
    assert.equal(moonshotMigrated.migrated, true);
    assert.equal(moonshotMigrated.stateChanged, true);
    assert.equal(moonshotMigrated.secretsChanged, true);
    assert.equal(moonshotMigrated.prunedLegacySecretKeys, true);
    assert.equal(moonshotMigrated.state.schemaVersion, 2);
    assert.equal(moonshotMigrated.state.llmProvider, "custom");
    assert.equal(moonshotMigrated.state.customLlmBaseUrl, "https://api.moonshot.cn/v1");
    assert.equal(moonshotMigrated.state.customLlmModel, "kimi-k3.2-flash");
    assert.equal(moonshotMigrated.state.llmModel, undefined);
    assert.equal(moonshotMigrated.state.asrProvider, "aliyun");
    assert.equal(moonshotMigrated.state.asrModel, "paraformer-realtime-v2");
    assert.equal(moonshotMigrated.state.postMeetingAsrModel, "paraformer-v2");
    assert.equal(moonshotMigrated.state.localAsrModel, "paraformer-bilingual-zh-en-int8");
    assert.equal(moonshotMigrated.state.aliyunAsrFileHost, "https://files.example.com");
    assert.equal("meetingTitle" in moonshotMigrated.state, false);
    assert.equal("scene" in moonshotMigrated.state, false);
    assert.equal("meThreshold" in moonshotMigrated.state, false);
    assert.equal(moonshotMigrated.state.silenceSeconds, 3);
    assert.equal(moonshotMigrated.state.suggestionCount, 3);
    assert.equal(moonshotMigrated.state.voiceprintEnabled, true);
    assert.equal(moonshotMigrated.state.audioHpfEnabled, false);
    assert.equal(moonshotMigrated.state.audioAgcEnabled, false);
    assert.deepEqual(moonshotMigrated.state.floatingPrefs, DEFAULT_FLOATING_PREFS);
    assert.equal(moonshotMigrated.secrets.CUSTOM_LLM_KEY, "sk-kimi-secret");
    assert.equal(moonshotMigrated.secrets.ALIYUN_ASR_KEY, "sk-legacy-aliyun");
    assert.equal(moonshotMigrated.secrets.ALIYUN_LLM_KEY, "sk-legacy-aliyun");
    assert.equal("ALIYUN_ASR_FILE_HOST" in moonshotMigrated.secrets, false);
    assert.equal("VOLC_APP_KEY" in moonshotMigrated.secrets, false);
    assert.ok(moonshotMigrated.notices.length >= 3);

    // Idempotency: re-running migration on migrated v2 state produces zero mutations or duplicate notices.
    const secondRun = migrateSettingsV1ToV2({
      state: moonshotMigrated.state,
      secrets: moonshotMigrated.secrets,
      secretsFileExists: true,
    });
    assert.equal(secondRun.migrated, false);
    assert.equal(secondRun.stateChanged, false);
    assert.equal(secondRun.secretsChanged, false);
    assert.deepEqual(secondRun.notices, moonshotMigrated.notices);

    // All other removed LLM providers -> custom
    for (const [oldProvider, expectedUrl, expectedModel, keyEnv] of [
      ["grok", "https://api.x.ai/v1", "grok-4.5", "GROK_LLM_KEY"],
      ["mimo", "https://api.xiaomimimo.com/v1", "mimo-v2.6-flash", "MIMO_LLM_KEY"],
      ["zhipu", "https://open.bigmodel.cn/api/paas/v4", "glm-5.3-flash", "ZHIPU_LLM_KEY"],
      ["xfyun-x2-flash", "https://spark-api-open.xf-yun.com/agent/v1", "spark-x", "XFYUN_X2_PASSWORD"],
    ]) {
      const m = migrateSettingsV1ToV2({
        state: { llmProvider: oldProvider },
        secrets: { [keyEnv]: `sk-${oldProvider}` },
        secretsFileExists: true,
      });
      assert.equal(m.state.llmProvider, "custom");
      assert.equal(m.state.customLlmBaseUrl, expectedUrl);
      assert.equal(m.state.customLlmModel, expectedModel);
      assert.equal(m.secrets.CUSTOM_LLM_KEY, `sk-${oldProvider}`);
    }

    // Do not overwrite existing CUSTOM_LLM_KEY on migration
    const keepCustomKey = migrateSettingsV1ToV2({
      state: { llmProvider: "moonshot" },
      secrets: { MOONSHOT_LLM_KEY: "sk-kimi", CUSTOM_LLM_KEY: "sk-keep" },
      secretsFileExists: true,
    });
    assert.equal(keepCustomKey.secrets.CUSTOM_LLM_KEY, "sk-keep");

    // Legacy xfyun / xfyun-x1.5 / xfyun-x2 -> custom spark-x (never silently copies classic spark password)
    for (const oldSpark of ["xfyun", "xfyun-x1.5", "xfyun-x2"]) {
      const m = migrateSettingsV1ToV2({
        state: { llmProvider: oldSpark, llmModel: "4.0Ultra" },
        secrets: { XFYUN_SPARK_PASSWORD: "classic-password" },
        secretsFileExists: true,
      });
      assert.equal(m.state.llmProvider, "custom");
      assert.equal(m.state.customLlmBaseUrl, "https://spark-api-open.xf-yun.com/agent/v1");
      assert.equal(m.state.customLlmModel, "spark-x");
      assert.equal(m.state.llmModel, undefined);
      assert.equal(m.secrets.CUSTOM_LLM_KEY, undefined);
    }

    // Removed ASR providers -> aliyun / paraformer-realtime-v2
    for (const oldAsr of ["xfyun", "volcano", "tencent", "mimo"]) {
      const m = migrateSettingsV1ToV2({
        state: { asrProvider: oldAsr, asrModel: "something-old" },
        secrets: {},
        secretsFileExists: true,
      });
      assert.equal(m.state.asrProvider, "aliyun");
      assert.equal(m.state.asrModel, "paraformer-realtime-v2");
    }

    // One-time silent config.py import when secrets file does NOT exist yet
    const configImport = migrateSettingsV1ToV2({
      state: null,
      secrets: {},
      configPyValues: {
        ALIYUN_API_KEY: "sk-from-config-py",
        CUSTOM_LLM_BASE_URL: "https://internal.llm/v1",
        CUSTOM_LLM_MODEL: "internal-7b",
      },
      secretsFileExists: false,
    });
    assert.equal(configImport.secretsChanged, true);
    assert.equal(configImport.secrets.ALIYUN_ASR_KEY, "sk-from-config-py");
    assert.equal(configImport.secrets.ALIYUN_LLM_KEY, "sk-from-config-py");
    assert.equal(configImport.stateChanged, true);
    assert.equal(configImport.state.customLlmBaseUrl, "https://internal.llm/v1");
    assert.equal(configImport.state.customLlmModel, "internal-7b");

    // Must NOT import config.py once secretsFileExists is true
    const noReimport = migrateSettingsV1ToV2({
      state: { schemaVersion: 2, theme: "light" },
      secrets: {},
      configPyValues: { ALIYUN_ASR_KEY: "should-not-import" },
      secretsFileExists: true,
    });
    assert.equal(noReimport.secretsChanged, false);
    assert.equal(noReimport.secrets.ALIYUN_ASR_KEY, undefined);

    // sanitizePersistedState strips deprecated fields & normalizes playbackBoost/floatingPrefs
    const cleaned = sanitizePersistedState({
      meetingTitle: "drop me",
      scene: "sales",
      meThreshold: 0.5,
      playbackBoost: 2.5,
      selectedDeviceName: "USB Mic",
      railExpanded: false,
      floatingPrefs: { opacity: 200, minimizeMain: true, fontSize: "large" },
    });
    assert.equal("meetingTitle" in cleaned, false);
    assert.equal("scene" in cleaned, false);
    assert.equal("meThreshold" in cleaned, false);
    assert.equal(cleaned.playbackBoost, 2.5);
    assert.equal(cleaned.selectedDeviceName, "USB Mic");
    assert.equal(cleaned.railExpanded, false);
    assert.equal(sanitizePersistedState({}).userRole, "general");
    assert.equal(sanitizePersistedState({ userRole: "invalid" }).userRole, "general");
    for (const userRole of ["product", "engineering", "qa", "design", "sales", "project", "operations"]) {
      const saved = sanitizePersistedState({ userRole, voiceprintEnabled: false });
      assert.equal(sanitizePersistedState(JSON.parse(JSON.stringify(saved))).userRole, userRole);
      assert.equal(saved.voiceprintEnabled, false);
    }
    assert.equal(cleaned.floatingPrefs.mini, false);
    const mini = sanitizePersistedState({
      postMeetingAsrModel: "",
      floatingPrefs: { mini: true, width: 720, height: 600 },
    });
    assert.equal(mini.postMeetingAsrModel, "");
    assert.equal(mini.postMeetingAsrEnabled, false);
    assert.equal(sanitizePersistedState({}).postMeetingAsrEnabled, true);
    const disabled = sanitizePersistedState({
      postMeetingAsrEnabled: false,
      postMeetingAsrModel: "qwen3-asr-0.6b-int8",
    });
    const restored = sanitizePersistedState(JSON.parse(JSON.stringify(disabled)));
    assert.equal(restored.postMeetingAsrEnabled, false);
    assert.equal(restored.postMeetingAsrModel, "qwen3-asr-0.6b-int8");
    const enabled = sanitizePersistedState({ ...restored, postMeetingAsrEnabled: true });
    assert.equal(enabled.postMeetingAsrEnabled, true);
    assert.equal(enabled.postMeetingAsrModel, restored.postMeetingAsrModel);
    assert.equal(mini.floatingPrefs.mini, true);
    assert.equal(mini.floatingPrefs.width, 720);
    assert.equal(mini.floatingPrefs.height, 600);
    assert.equal(cleaned.floatingPrefs.opacity, 100);
    assert.equal(cleaned.floatingPrefs.minimizeMain, true);
    assert.equal(cleaned.floatingPrefs.fontSize, "large");
    assert.equal(cleaned.floatingPrefs.width, 560);
    assert.equal(cleaned.floatingPrefs.height, 460);

    // Floating window size clamping & legacy minimizeMain=false upgrade vs explicit false preservation
    const legacyFloating = sanitizePersistedState({
      floatingPrefs: { opacity: 90, minimizeMain: false },
    });
    assert.equal(legacyFloating.floatingPrefs.minimizeMain, true);
    assert.equal(legacyFloating.floatingPrefs.width, 560);
    assert.equal(legacyFloating.floatingPrefs.height, 460);

    const customFloating = sanitizePersistedState({
      floatingPrefs: { width: 720, height: 600, minimizeMain: false },
    });
    assert.equal(customFloating.floatingPrefs.width, 720);
    assert.equal(customFloating.floatingPrefs.height, 600);
    assert.equal(customFloating.floatingPrefs.minimizeMain, false);

    const clampedFloating = sanitizePersistedState({
      floatingPrefs: { width: 120, height: 9999 },
    });
    assert.equal(clampedFloating.floatingPrefs.width, 380);
    assert.equal(clampedFloating.floatingPrefs.height, 960);
    assert.equal(clampedFloating.floatingPrefs.defaultMode, "mini");

    // Floating defaultMode validation & legacy collapsed=true migration to mini=true
    assert.equal(
      sanitizePersistedState({ floatingPrefs: { defaultMode: "standard" } }).floatingPrefs.defaultMode,
      "standard",
    );
    assert.equal(
      sanitizePersistedState({ floatingPrefs: { defaultMode: "last" } }).floatingPrefs.defaultMode,
      "last",
    );
    assert.equal(
      sanitizePersistedState({ floatingPrefs: { defaultMode: "invalid" } }).floatingPrefs.defaultMode,
      "mini",
    );
    const legacyCollapsed = sanitizePersistedState({
      floatingPrefs: { collapsed: true },
    });
    assert.equal(legacyCollapsed.floatingPrefs.mini, true);
    assert.equal(legacyCollapsed.floatingPrefs.collapsed, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log("ok: slow bootstrap gate + coalesced settings writes + visible retry + v1->v2 migration");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
