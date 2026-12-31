const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const SETTINGS_SCHEMA_VERSION = 2;

/** 9 pure secret keys persisted in safeStorage-encrypted meeting-copilot-secrets.json. */
const KNOWN_SECRET_KEYS = [
  "ALIYUN_ASR_KEY",
  "XFYUN_LLM_ASR_APP_ID",
  "XFYUN_LLM_ASR_KEY_ID",
  "XFYUN_LLM_ASR_KEY_SECRET",
  "ALIYUN_LLM_KEY",
  "GEMINI_LLM_KEY",
  "XFYUN_X2_PASSWORD",
  "DEEPSEEK_LLM_KEY",
  "CUSTOM_LLM_KEY",
];

/** Non-sensitive identifier keys kept alongside secrets for grouping, returned unmasked. */
const NON_SENSITIVE_SECRET_KEYS = new Set(["XFYUN_LLM_ASR_APP_ID"]);

/** Plain connection fields stored in PersistedState and injected into Python env on spawn. */
const PLAIN_CONFIG_ENV_MAP = [
  ["CUSTOM_LLM_BASE_URL", "customLlmBaseUrl"],
  ["CUSTOM_LLM_MODEL", "customLlmModel"],
  ["ALIYUN_ASR_FILE_HOST", "aliyunAsrFileHost"],
];

/** All keys inspected during one-time config.py import / v1->v2 migration. */
const ALL_CONFIG_PY_IMPORT_KEYS = [
  ...KNOWN_SECRET_KEYS,
  "CUSTOM_LLM_BASE_URL",
  "CUSTOM_LLM_MODEL",
  "ALIYUN_ASR_FILE_HOST",
  "ALIYUN_API_KEY",
  "MOONSHOT_LLM_KEY",
  "GROK_LLM_KEY",
  "MIMO_LLM_KEY",
  "ZHIPU_LLM_KEY",
];

const RUNTIME_CONFIG_PLACEHOLDERS = new Set([
  "config.py 默认",
  "供应商默认模型",
  "默认",
  "default",
]);

function sanitizeRuntimeConfigValue(value) {
  const text = String(value ?? "").trim();
  if (!text || RUNTIME_CONFIG_PLACEHOLDERS.has(text)) return "";
  return text;
}

const FLOATING_DEFAULT_WIDTH = 560;
const FLOATING_DEFAULT_HEIGHT = 460;
const FLOATING_MIN_WIDTH = 380;
const FLOATING_MAX_WIDTH = 1080;
const FLOATING_MIN_HEIGHT = 260;
const FLOATING_MAX_HEIGHT = 960;

const VALID_FLOATING_DEFAULT_MODES = new Set(["mini", "standard", "last"]);

const DEFAULT_FLOATING_PREFS = Object.freeze({
  opacity: 88,
  tint: "#f4f5f3",
  fontSize: "medium",
  alwaysOnTop: true,
  contentProtection: true,
  defaultMode: "mini",
  mini: false,
  collapsed: false,
  minimizeMain: true,
  width: FLOATING_DEFAULT_WIDTH,
  height: FLOATING_DEFAULT_HEIGHT,
});

const DEFAULT_PERSISTED_STATE = Object.freeze({
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  theme: "light",
  meetingMode: "in_person",
  railExpanded: true,
  playbackBoost: 1,
  floatingPrefs: { ...DEFAULT_FLOATING_PREFS },
  silenceSeconds: 3,
  suggestionCount: 3,
  asrLang: "zh_en",
  userRole: "general",
  postMeetingAsrEnabled: true,
  voiceprintEnabled: true,
  responseTone: "direct",
  customTonePrompt: "",
  audioHpfEnabled: false,
  audioAgcEnabled: false,
});

const DEPRECATED_STATE_FIELDS = ["meetingTitle", "scene", "meThreshold"];

const USER_ROLES = new Set(["product", "engineering", "qa", "design", "sales", "project", "operations"]);
const VALID_RESPONSE_TONES = new Set([
  "direct",
  "business",
  "challenger",
  "collaborative",
  "custom",
]);

const VALID_PLAYBACK_BOOSTS = new Set([1, 2.5, 4]);

const REMOVED_LLM_TO_CUSTOM = {
  moonshot: {
    label: "Moonshot (Kimi)",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "kimi-k3.2-flash",
    keyEnv: "MOONSHOT_LLM_KEY",
  },
  grok: {
    label: "xAI (Grok)",
    baseUrl: "https://api.x.ai/v1",
    model: "grok-4.5",
    keyEnv: "GROK_LLM_KEY",
  },
  mimo: {
    label: "小米 MiMo",
    baseUrl: "https://api.xiaomimimo.com/v1",
    model: "mimo-v2.6-flash",
    keyEnv: "MIMO_LLM_KEY",
  },
  zhipu: {
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-5.3-flash",
    keyEnv: "ZHIPU_LLM_KEY",
  },
  "xfyun-x2-flash": {
    label: "讯飞星火 X2-Flash",
    baseUrl: "https://spark-api-open.xf-yun.com/agent/v1",
    model: "spark-x",
    keyEnv: "XFYUN_X2_PASSWORD",
  },
};

const REMOVED_XFYUN_LLM_PROVIDERS = new Set(["xfyun", "xfyun-x1.5", "xfyun-x2"]);
const REMOVED_ASR_PROVIDERS = new Set(["xfyun", "volcano", "tencent", "mimo"]);

function trimString(value) {
  return value == null ? "" : String(value).trim();
}

function normalizeFloatingPrefs(raw, base = DEFAULT_FLOATING_PREFS) {
  const input = raw && typeof raw === "object" ? raw : {};
  const fallback = base && typeof base === "object" ? base : DEFAULT_FLOATING_PREFS;
  const rawOpacity = Number(input.opacity ?? fallback.opacity);
  const opacity = Number.isFinite(rawOpacity)
    ? Math.min(100, Math.max(45, Math.round(rawOpacity)))
    : DEFAULT_FLOATING_PREFS.opacity;
  const tint = trimString(input.tint ?? fallback.tint) || DEFAULT_FLOATING_PREFS.tint;
  const rawFontSize = input.fontSize ?? fallback.fontSize;
  const fontSize =
    rawFontSize === "small" || rawFontSize === "large" || rawFontSize === "medium"
      ? rawFontSize
      : DEFAULT_FLOATING_PREFS.fontSize;
  const inputHasDimensions =
    (input.width !== undefined && Number.isFinite(Number(input.width))) ||
    (input.height !== undefined && Number.isFinite(Number(input.height)));
  const rawWidth = Number(input.width ?? fallback.width);
  const width = Number.isFinite(rawWidth) && rawWidth > 0
    ? Math.min(FLOATING_MAX_WIDTH, Math.max(FLOATING_MIN_WIDTH, Math.round(rawWidth)))
    : FLOATING_DEFAULT_WIDTH;
  const rawHeight = Number(input.height ?? fallback.height);
  const height = Number.isFinite(rawHeight) && rawHeight > 0
    ? Math.min(FLOATING_MAX_HEIGHT, Math.max(FLOATING_MIN_HEIGHT, Math.round(rawHeight)))
    : FLOATING_DEFAULT_HEIGHT;

  // 旧版默认 minimizeMain=false 且未记录 width/height；加载旧版状态升级时自动切到新默认 true
  // （打开悬浮窗自动收起主窗口、关闭还原）；用户之后若显式取消勾选则持久保留 false。
  let minimizeMain;
  if (typeof input.minimizeMain === "boolean") {
    minimizeMain =
      !inputHasDimensions && input.minimizeMain === false && base === DEFAULT_FLOATING_PREFS
        ? true
        : input.minimizeMain;
  } else {
    minimizeMain = fallback.minimizeMain !== false;
  }

  const rawDefaultMode = trimString(input.defaultMode ?? fallback.defaultMode).toLowerCase();
  const defaultMode = VALID_FLOATING_DEFAULT_MODES.has(rawDefaultMode)
    ? rawDefaultMode
    : DEFAULT_FLOATING_PREFS.defaultMode;

  // 旧版「胶囊条(collapsed)」已收敛为迷你模式；读取遗留 collapsed=true 时平滑切到 mini=true。
  const legacyCollapsedToMini =
    input.collapsed === true && typeof input.mini !== "boolean";
  const mini =
    typeof input.mini === "boolean"
      ? input.mini
      : legacyCollapsedToMini
        ? true
        : Boolean(fallback.mini);

  return {
    opacity,
    tint,
    fontSize,
    alwaysOnTop:
      typeof input.alwaysOnTop === "boolean"
        ? input.alwaysOnTop
        : fallback.alwaysOnTop !== false,
    contentProtection:
      typeof input.contentProtection === "boolean"
        ? input.contentProtection
        : fallback.contentProtection !== false,
    defaultMode,
    mini,
    collapsed: false,
    minimizeMain,
    width,
    height,
  };
}

function sanitizePersistedState(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const next = {};

  next.schemaVersion = SETTINGS_SCHEMA_VERSION;
  next.theme = source.theme === "dark" ? "dark" : "light";
  next.meetingMode = source.meetingMode === "online" ? "online" : "in_person";

  if (Number.isInteger(source.selectedDevice) && source.selectedDevice >= 0) {
    next.selectedDevice = source.selectedDevice;
  }
  const selectedDeviceName = trimString(source.selectedDeviceName);
  if (selectedDeviceName) {
    next.selectedDeviceName = selectedDeviceName;
  }

  next.railExpanded =
    typeof source.railExpanded === "boolean" ? source.railExpanded : true;

  const boost = Number(source.playbackBoost);
  next.playbackBoost = VALID_PLAYBACK_BOOSTS.has(boost) ? boost : 1;

  next.floatingPrefs = normalizeFloatingPrefs(source.floatingPrefs);

  const silence = Number(source.silenceSeconds);
  next.silenceSeconds =
    Number.isFinite(silence) && silence >= 1 && silence <= 15
      ? Math.round(silence * 10) / 10
      : DEFAULT_PERSISTED_STATE.silenceSeconds;

  const count = Number(source.suggestionCount);
  next.suggestionCount =
    Number.isInteger(count) && count >= 1 && count <= 5
      ? count
      : DEFAULT_PERSISTED_STATE.suggestionCount;

  const asrProvider = sanitizeRuntimeConfigValue(source.asrProvider);
  if (asrProvider) next.asrProvider = asrProvider;

  const asrModel = sanitizeRuntimeConfigValue(source.asrModel);
  if (asrModel) next.asrModel = asrModel;

  const localAsrModel = sanitizeRuntimeConfigValue(source.localAsrModel);
  if (localAsrModel) next.localAsrModel = localAsrModel;

  // Older versions represented an explicit opt-out with an empty model.
  next.postMeetingAsrEnabled = source.postMeetingAsrEnabled !== false && source.postMeetingAsrModel !== "";
  const postMeetingAsrModel = sanitizeRuntimeConfigValue(source.postMeetingAsrModel);
  if (postMeetingAsrModel || source.postMeetingAsrModel === "") next.postMeetingAsrModel = postMeetingAsrModel;

  next.asrLang =
    source.asrLang === "zh" || source.asrLang === "en" || source.asrLang === "zh_en"
      ? source.asrLang
      : "zh_en";

  const aliyunAsrFileHost = trimString(source.aliyunAsrFileHost);
  if (aliyunAsrFileHost) next.aliyunAsrFileHost = aliyunAsrFileHost;

  const llmProvider = sanitizeRuntimeConfigValue(source.llmProvider);
  if (llmProvider) next.llmProvider = llmProvider;

  const llmModel = sanitizeRuntimeConfigValue(source.llmModel);
  if (llmModel) next.llmModel = llmModel;

  const customLlmBaseUrl = trimString(source.customLlmBaseUrl);
  if (customLlmBaseUrl) next.customLlmBaseUrl = customLlmBaseUrl;

  const customLlmModel = trimString(source.customLlmModel);
  if (customLlmModel) next.customLlmModel = customLlmModel;

  next.voiceprintEnabled =
    typeof source.voiceprintEnabled === "boolean" ? source.voiceprintEnabled : true;

  next.userRole = USER_ROLES.has(source.userRole) ? source.userRole : "general";
  next.responseTone = VALID_RESPONSE_TONES.has(source.responseTone)
    ? source.responseTone
    : "direct";
  next.customTonePrompt =
    typeof source.customTonePrompt === "string"
      ? source.customTonePrompt.slice(0, 2000)
      : "";

  next.audioHpfEnabled = Boolean(source.audioHpfEnabled);
  next.audioAgcEnabled = Boolean(source.audioAgcEnabled);

  if (Array.isArray(source.migrationNotices)) {
    const notices = Array.from(
      new Set(
        source.migrationNotices
          .map((item) => trimString(item))
          .filter(Boolean),
      ),
    );
    if (notices.length) next.migrationNotices = notices;
  }

  return next;
}

function shallowSecretsEqual(a, b) {
  const keysA = Object.keys(a || {});
  const keysB = Object.keys(b || {});
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => a[key] === b[key]);
}

/**
 * Idempotent v1 -> v2 settings & secrets migration.
 * - Optional one-time silent import from poc/config.py when secrets file does not exist yet
 * - Moves non-secret connection fields out of secrets into PersistedState
 * - Maps legacy ALIYUN_API_KEY -> ALIYUN_ASR_KEY / ALIYUN_LLM_KEY
 * - Migrates removed LLM/ASR providers & deprecated Aliyun 8k/3.0 models with user notices
 * - Strips deprecated PersistedState fields (meetingTitle, scene, meThreshold)
 */
function migrateSettingsV1ToV2({
  state = null,
  secrets = {},
  configPyValues = {},
  secretsFileExists = true,
  installedLocalModels = [],
} = {}) {
  const rawState = state && typeof state === "object" ? { ...state } : null;
  const rawSecrets = secrets && typeof secrets === "object" ? { ...secrets } : {};
  const fromConfig =
    configPyValues && typeof configPyValues === "object" ? configPyValues : {};

  const workingState = rawState ? { ...rawState } : {};
  const workingSecrets = { ...rawSecrets };
  const notices = Array.isArray(workingState.migrationNotices)
    ? Array.from(
        new Set(
          workingState.migrationNotices
            .map((item) => trimString(item))
            .filter(Boolean),
        ),
      )
    : [];
  const addNotice = (message) => {
    if (message && !notices.includes(message)) notices.push(message);
  };

  let stateMutated = false;
  let importedPlainFromConfig = false;
  let importedSecretCount = 0;

  // 1. One-time silent import from poc/config.py when secrets file does not exist yet.
  if (!secretsFileExists) {
    for (const key of ALL_CONFIG_PY_IMPORT_KEYS) {
      const value = trimString(fromConfig[key]);
      if (!value) continue;
      if (!trimString(workingSecrets[key])) {
        workingSecrets[key] = value;
        if (KNOWN_SECRET_KEYS.includes(key)) importedSecretCount += 1;
      }
    }
  }

  // 2. Move plain connection fields out of secrets into PersistedState.
  for (const [envKey, stateField] of PLAIN_CONFIG_ENV_MAP) {
    const val = trimString(workingSecrets[envKey]);
    if (val) {
      if (!trimString(workingState[stateField])) {
        workingState[stateField] = val;
        stateMutated = true;
        if (!(envKey in rawSecrets)) importedPlainFromConfig = true;
      }
      delete workingSecrets[envKey];
    }
  }

  // 3. Map legacy ALIYUN_API_KEY -> ALIYUN_ASR_KEY / ALIYUN_LLM_KEY if empty.
  const legacyAliyunKey = trimString(workingSecrets.ALIYUN_API_KEY);
  if (legacyAliyunKey) {
    if (!trimString(workingSecrets.ALIYUN_ASR_KEY)) {
      workingSecrets.ALIYUN_ASR_KEY = legacyAliyunKey;
      importedSecretCount += 1;
    }
    if (!trimString(workingSecrets.ALIYUN_LLM_KEY)) {
      workingSecrets.ALIYUN_LLM_KEY = legacyAliyunKey;
      importedSecretCount += 1;
    }
    delete workingSecrets.ALIYUN_API_KEY;
  }

  // 4. Migrate removed LLM providers.
  const llmProvider = sanitizeRuntimeConfigValue(workingState.llmProvider).toLowerCase();
  if (
    llmProvider &&
    Object.prototype.hasOwnProperty.call(REMOVED_LLM_TO_CUSTOM, llmProvider)
  ) {
    const target = REMOVED_LLM_TO_CUSTOM[llmProvider];
    workingState.llmProvider = "custom";
    if (!trimString(workingState.customLlmBaseUrl)) {
      workingState.customLlmBaseUrl = target.baseUrl;
    }
    if (!trimString(workingState.customLlmModel)) {
      workingState.customLlmModel = target.model;
    }
    workingState.llmModel = "";
    const oldKey = trimString(workingSecrets[target.keyEnv]);
    if (oldKey && !trimString(workingSecrets.CUSTOM_LLM_KEY)) {
      workingSecrets.CUSTOM_LLM_KEY = oldKey;
    }
    stateMutated = true;
    addNotice(
      `对话模型供应商「${target.label}」已合并至自定义 OpenAI 兼容配置（${target.baseUrl}，模型 ${target.model}）。`,
    );
  } else if (REMOVED_XFYUN_LLM_PROVIDERS.has(llmProvider)) {
    workingState.llmProvider = "custom";
    if (!trimString(workingState.customLlmBaseUrl)) {
      workingState.customLlmBaseUrl = "https://spark-api-open.xf-yun.com/agent/v1";
    }
    if (!trimString(workingState.customLlmModel)) {
      workingState.customLlmModel = "spark-x";
    }
    workingState.llmModel = "";
    stateMutated = true;
    addNotice(
      `原讯飞星火模型选项「${llmProvider}」已合并至自定义 OpenAI 兼容配置（模型 spark-x），请重新确认 API Key（X2 APIPassword）。`,
    );
  }

  // 5. Migrate removed ASR providers.
  const asrProvider = sanitizeRuntimeConfigValue(workingState.asrProvider).toLowerCase();
  if (REMOVED_ASR_PROVIDERS.has(asrProvider)) {
    workingState.asrProvider = "aliyun";
    workingState.asrModel = "paraformer-realtime-v2";
    stateMutated = true;
    addNotice(
      `原实时转写供应商「${asrProvider}」已下线，已自动切换为阿里云实时转写（paraformer-realtime-v2）。`,
    );
  }

  // 6. Migrate deprecated ASR models.
  const asrModel = sanitizeRuntimeConfigValue(workingState.asrModel);
  if (asrModel === "paraformer-realtime-8k-v2") {
    workingState.asrModel = "paraformer-realtime-v2";
    stateMutated = true;
    addNotice("阿里云 8k 实时转写模型已切换为通用模型 paraformer-realtime-v2。");
  } else if (asrModel === "qwen-audio-3.0-asr-flash-streaming") {
    workingState.asrModel = "qwen-audio-3.1-asr-flash-streaming";
    stateMutated = true;
    addNotice("阿里云千问实时转写模型已升级至 qwen-audio-3.1-asr-flash-streaming。");
  }

  const postMeetingAsrModel = sanitizeRuntimeConfigValue(
    workingState.postMeetingAsrModel,
  );
  if (postMeetingAsrModel === "paraformer-8k-v2") {
    workingState.postMeetingAsrModel = "paraformer-v2";
    stateMutated = true;
    addNotice("会后重转写模型已从 paraformer-8k-v2 切换为 paraformer-v2。");
  }

  const localAsrModel = sanitizeRuntimeConfigValue(workingState.localAsrModel);
  if (localAsrModel === "zipformer-zh-14m") {
    const installedSet = new Set(Array.isArray(installedLocalModels) ? installedLocalModels : []);
    if (!installedSet.has("zipformer-zh-14m")) {
      workingState.localAsrModel = "paraformer-bilingual-zh-en-int8";
      stateMutated = true;
      addNotice("原本地流式模型 zipformer-zh-14m 已更新为中英双语流式模型 paraformer-bilingual-zh-en-int8。");
    }
  }

  // 7. Prune secrets down to the 9 pure KNOWN_SECRET_KEYS.
  const cleanedSecrets = {};
  for (const key of KNOWN_SECRET_KEYS) {
    const val = trimString(workingSecrets[key]);
    if (val) cleanedSecrets[key] = val;
  }

  const plainEnvSet = new Set(PLAIN_CONFIG_ENV_MAP.map(([envKey]) => envKey));
  const prunedLegacySecretKeys = Object.keys(rawSecrets).some(
    (key) => !KNOWN_SECRET_KEYS.includes(key) && !plainEnvSet.has(key),
  );
  const secretsChanged = !shallowSecretsEqual(rawSecrets, cleanedSecrets);

  // 8. Check deprecated fields / schemaVersion bump & sanitize final state.
  const hadDeprecatedFields =
    rawState != null &&
    DEPRECATED_STATE_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(rawState, field));
  const needsSchemaBump =
    rawState != null && Number(rawState.schemaVersion) !== SETTINGS_SCHEMA_VERSION;

  if (notices.length) {
    workingState.migrationNotices = notices;
  } else {
    delete workingState.migrationNotices;
  }

  const sanitizedState = sanitizePersistedState(workingState);
  const shouldWriteState =
    rawState != null
      ? stateMutated || hadDeprecatedFields || needsSchemaBump
      : stateMutated || importedPlainFromConfig || notices.length > 0;

  return {
    state: shouldWriteState || rawState != null ? sanitizedState : null,
    secrets: cleanedSecrets,
    stateChanged: shouldWriteState,
    secretsChanged,
    prunedLegacySecretKeys,
    importedSecretCount,
    notices,
    migrated: shouldWriteState || secretsChanged,
  };
}

async function atomicWriteJson(target, value, io = fs) {
  const directory = path.dirname(target);
  await io.mkdir(directory, { recursive: true });
  const temp = `${target}.${process.pid}-${crypto.randomUUID()}.tmp`;
  try {
    await io.writeFile(temp, JSON.stringify(value, null, 2), "utf8");
    await io.rename(temp, target);
  } catch (error) {
    await io.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

class SettingsStore {
  constructor(target, options = {}) {
    this.target = target;
    this.writeJson = options.writeJson || atomicWriteJson;
    this.pending = null;
    this.running = null;
    this.idleWaiters = [];
  }

  async load() {
    try {
      return JSON.parse(await fs.readFile(this.target, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  loadSync() {
    try {
      return JSON.parse(fsSync.readFileSync(this.target, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  save(state) {
    return new Promise((resolve, reject) => {
      if (!this.pending) this.pending = { state, waiters: [] };
      else this.pending.state = state;
      this.pending.waiters.push({ resolve, reject });
      this.#pump();
    });
  }

  async #pump() {
    if (this.running) return this.running;
    this.running = (async () => {
      while (this.pending) {
        const batch = this.pending;
        this.pending = null;
        try {
          await this.writeJson(this.target, batch.state);
          for (const waiter of batch.waiters) waiter.resolve({ ok: true });
        } catch (error) {
          for (const waiter of batch.waiters) waiter.reject(error);
        }
      }
    })().finally(() => {
      this.running = null;
      if (this.pending) this.#pump();
      else this.#resolveIdle();
    });
    return this.running;
  }

  flush() {
    if (!this.running && !this.pending) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  #resolveIdle() {
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}

module.exports = {
  USER_ROLES,
  SettingsStore,
  atomicWriteJson,
  SETTINGS_SCHEMA_VERSION,
  KNOWN_SECRET_KEYS,
  NON_SENSITIVE_SECRET_KEYS,
  PLAIN_CONFIG_ENV_MAP,
  ALL_CONFIG_PY_IMPORT_KEYS,
  RUNTIME_CONFIG_PLACEHOLDERS,
  DEFAULT_FLOATING_PREFS,
  DEFAULT_PERSISTED_STATE,
  sanitizeRuntimeConfigValue,
  normalizeFloatingPrefs,
  sanitizePersistedState,
  migrateSettingsV1ToV2,
};
