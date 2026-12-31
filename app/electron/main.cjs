const { app, BrowserWindow, ipcMain, dialog, shell, protocol, safeStorage, net, Menu, nativeTheme, screen, globalShortcut } = require("electron");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { renderExport, renderMinutesExport } = require("./meeting-export.cjs");
const {
  markMeetingCompleted,
  finalizeOrphanedMeetings,
  listMeetingRecords,
  listMeetingSummaries,
  deleteMeetingRecords,
  loadMeetingRecord,
  saveMeetingRecord,
  saveMeetingDelta,
  saveMeetingNotes,
  attachMeetingAudio,
  attachMeetingHotwords,
  attachMeetingError,
  clearMeetingError,
  listProjects,
  saveProject,
  deleteProject,
  listGlossaryTerms,
  saveGlossaryTerm,
  deleteGlossaryTerm,
  listGlossaryTermsForMeeting,
  listDocuments,
  listLibraryDocuments,
  listRegisteredDocumentPaths,
  getProjectDocumentIds,
  setProjectDocuments,
  addDocuments,
  removeDocument,
  removeMissingDocuments,
  saveMeetingDocuments,
  renameDocument,
  closeDatabase,
} = require("./meeting-store.cjs");
const {
  createWarmupContext,
  createWarmupCacheEntry,
  resolveWarmupVocabularyId,
  resolveStaleWarmupVocabularyId,
} = require("./meeting-startup.cjs");
const { recommendMeetingScene } = require("./meeting-scene.cjs");
const {
  SettingsStore,
  KNOWN_SECRET_KEYS,
  NON_SENSITIVE_SECRET_KEYS,
  PLAIN_CONFIG_ENV_MAP,
  ALL_CONFIG_PY_IMPORT_KEYS,
  DEFAULT_FLOATING_PREFS,
  sanitizeRuntimeConfigValue,
  normalizeFloatingPrefs,
  USER_ROLES,
  sanitizePersistedState,
  migrateSettingsV1ToV2,
} = require("./settings-store.cjs");
const { StartupRun, createJsonlWriter } = require("./startup-metrics.cjs");
const { allowedAudioPath, createMeetingAudioHandler } = require("./meeting-audio-protocol.cjs");
const { LocalAsrModels } = require("./local-asr-models.cjs");
const ALIYUN_FILE_ASR_MODELS = new Set(["paraformer-v2", "paraformer-8k-v2"]);
const THEME_CHROME = {
  dark: {
    backgroundColor: "#111518",
    overlayColor: "#111518",
    symbolColor: "#e6eaed",
  },
  light: {
    backgroundColor: "#f6f5f2",
    overlayColor: "#f6f5f2",
    symbolColor: "#1f252b",
  },
};
const FLOATING_DEFAULT_WIDTH = 560;
const FLOATING_EXPANDED_HEIGHT = 460;
const FLOATING_MIN_WIDTH = 380;
const FLOATING_MINI_WIDTH = 368;
const FLOATING_MINI_HEIGHT = 152;
const FLOATING_ASSIST_MODES = new Set(["spec", "gap", "reply"]);
const FLOATING_GLOBAL_SHORTCUTS = [
  { accelerator: "CommandOrControl+Alt+1", mode: "spec" },
  { accelerator: "CommandOrControl+Alt+2", mode: "reply" },
  { accelerator: "CommandOrControl+Alt+3", mode: "gap" },
];
let registeredFloatingShortcuts = [];
const FLOATING_MIN_EXPANDED_HEIGHT = 260;
const FLOATING_COLLAPSED_HEIGHT = 40;

protocol.registerSchemesAsPrivileged([
  {
    scheme: "meeting-audio",
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
  },
]);

let notesRendererReady = false;
let notesFlushResolver = null;
let notesFlushTimer = null;
let shutdownState = "idle"; // "idle" | "confirming" | "flushing" | "ready"
let cachedPersistedState = null;

function flushNotesFromRenderer() {
  if (!notesRendererReady || !mainWindow || mainWindow.isDestroyed()) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    notesFlushResolver = (ok) => {
      if (notesFlushTimer) {
        clearTimeout(notesFlushTimer);
        notesFlushTimer = null;
      }
      notesFlushResolver = null;
      resolve(Boolean(ok));
    };
    mainWindow.webContents.send("notes:flush-before-close");
    // 渲染进程崩溃/无响应时不能把窗口永久卡死：2 秒后放行关闭。
    notesFlushTimer = setTimeout(() => {
      notesFlushTimer = null;
      if (notesFlushResolver) notesFlushResolver(true);
    }, 2000);
  });
}

function hasActiveLiveMeeting() {
  return Boolean(bridgeProcess && (!preparedBridge || preparedBridge.activated));
}

function requestAppShutdown(event) {
  if (shutdownState === "ready") return;
  event.preventDefault();
  if (shutdownState !== "idle") return;
  shutdownState = "confirming";
  void (async () => {
    try {
      const liveMeeting = hasActiveLiveMeeting();
      const activeDownloads = localAsrModels.hasActiveOperations();
      const bgCount = confirmQuitBackgroundProcesses.size + (activeDownloads ? 1 : 0);
      if (liveMeeting || bgCount > 0) {
        const parent =
          mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
        const message =
          liveMeeting && bgCount > 0
            ? "当前有正在进行的会议录音和后台处理任务，确定要退出吗？"
            : liveMeeting
              ? "当前会议正在录音，确定要停止并退出吗？"
              : "当前有正在进行的后台任务，确定要中止并退出吗？";
        const detail = liveMeeting
          ? "退出前将尝试保存会议笔记并安全停止录音，以防音频和最后几句转写丢失。"
          : "退出将中止正在进行的纪要生成、会后处理或模型下载。";
        const answer = await dialog.showMessageBox(parent, {
          type: "warning",
          buttons: ["取消", "确认退出"],
          defaultId: 0,
          cancelId: 0,
          title: "确认退出应用",
          message,
          detail,
        });
        if (answer.response !== 1) {
          shutdownState = "idle";
          return;
        }
      }

      shutdownState = "flushing";
      const notesSaved = await flushNotesFromRenderer();
      if (!notesSaved) {
        // 笔记保存失败时取消本次退出，保留编辑器供用户重试。
        shutdownState = "idle";
        return;
      }

      // 正在录音或待命中的 Bridge：先发送协议化 stop 并等待落盘，超时再强杀。
      if (bridgeProcess) {
        try {
          bridgeProcess.stdin.write(`${JSON.stringify({ command: "stop" })}\n`);
        } catch {
          try { bridgeProcess.kill(); } catch { /* already gone */ }
        }
        const closed = await waitForBridgeClose(5000);
        if (!closed && bridgeProcess) {
          try { bridgeProcess.kill(); } catch { /* already gone */ }
        }
      }

      localAsrModels.cancelAll();
      if (deviceTestProcess) {
        try { deviceTestProcess.kill(); } catch { /* already gone */ }
        deviceTestProcess = undefined;
      }
      for (const child of backgroundChildProcesses) {
        try { child.kill(); } catch { /* already gone */ }
      }
      backgroundChildProcesses.clear();
      confirmQuitBackgroundProcesses.clear();
      enrollProcess = undefined;

      if (floatingWindow && !floatingWindow.isDestroyed()) {
        floatingWindow.destroy();
        floatingWindow = undefined;
      }
      unregisterFloatingShortcuts();

      await Promise.allSettled([
        settingsStore.flush(),
        startupMetricsWriter.flush(),
        recordWriteQueue.catch(() => undefined),
      ]);
      try {
        closeDatabase();
      } catch {
        /* ignore */
      }
      shutdownState = "ready";
      app.quit();
    } catch (error) {
      console.error("应用安全退出流程异常：", error);
      shutdownState = "ready";
      app.quit();
    }
  })();
}
let mainWindow;
let floatingWindow;
let floatingResizeSaveTimer = null;
let mainWindowMinimizedByFloating = false;
let bridgeProcess;
let preparedBridge = null;
let bridgeCloseWaiters = [];
let deviceTestProcess;
let bridgeBuffer = "";
let bridgeStderr = "";
let bridgeReportedFatalError = false;
let bridgeReportedEnded = false;
let recordWriteQueue = Promise.resolve();
const postProcessingMeetings = new Map();
let currentScopeFile;
let currentHotwordsFile;
let meetingWarmupCache = null;
// 悬浮窗重放窗口：保留最近 N 条策略/回答相关事件，did-finish-load 后按序补发，
// 避免窗口晚开错过当前应答状态。高频 audio_level 不进入该窗口。
const STRATEGY_EVENT_TYPES = new Set([
  "suggestions",
  "suggestion_item",
  "suggestion_status",
  "tone_changed",
  "suggestion_adopted",
  "suggestion_rewritten",
  "answer_status",
  "answer",
  "controls",
  "asr_connection",
]);
const LATEST_STRATEGY_EVENTS_MAX = 10;
let latestStrategyEvents = [];
let activeMeetingRecordId = null;
let activeMeetingHotwordContext = null;
let activeStartupRun = null;
let startupMeetingOrdinal = 0;
const PREPARED_BRIDGE_IDLE_MS = 10 * 60 * 1000;
const pendingMeetingHotwords = new Map();
// 声纹录制互斥：录制期间禁止再次录制、启动会议或测麦，避免同时抢占麦克风。
let enrollProcess;
let enrollCancelRequested = false;
let enrollActiveOutPath = null;
// 会后处理类子进程（纪要/分离/整理/声纹/诊断/预热）集中跟踪，
// 退出阶段统一回收，避免遗留孤儿 Python 进程占用录音设备。
// 仅用户主动触发的长任务（纪要/分离/校对/声纹录制）需要退出确认；
// 被动只读探测（服务状态检测/热词预热/文档预览）静默回收，不弹出阻断确认框。
const backgroundChildProcesses = new Set();
const confirmQuitBackgroundProcesses = new Set();

function trackBackgroundChild(child, { confirmOnQuit = false } = {}) {
  backgroundChildProcesses.add(child);
  if (confirmOnQuit) confirmQuitBackgroundProcesses.add(child);
  const cleanup = () => {
    backgroundChildProcesses.delete(child);
    confirmQuitBackgroundProcesses.delete(child);
  };
  child.on("close", cleanup);
  child.on("error", cleanup);
  return child;
}

// Keep the data directory stable across development, unpacked, and installed builds.
// Electron otherwise derives userData from productName in packaged builds, which would
// split existing meetings into %APPDATA%/实时会议话术助手 instead of the original
// %APPDATA%/meeting-copilot-desktop directory.
const stableUserDataPath = path.join(
  app.getPath("appData"),
  "meeting-copilot-desktop",
);
app.setPath("userData", stableUserDataPath);
const settingsStore = new SettingsStore(
  path.join(stableUserDataPath, "meeting-copilot-state.json"),
);
const startupMetricsWriter = createJsonlWriter(
  path.join(stableUserDataPath, "startup-metrics.jsonl"),
);

function finalizeStartupRun(status, details = {}) {
  if (!activeStartupRun) return;
  const record = activeStartupRun.finish(status, details);
  activeStartupRun = null;
  void startupMetricsWriter.append(record).catch((error) => {
    console.error("写入匿名启动计时失败：", error);
  });
}

// recording_file 可能先于渲染层的首个 records:save 到达；先暂存三路路径，
// 由首个档案快照合并，避免启动阶段的事件竞态丢掉音轨关联。
const pendingMeetingAudio = new Map();
const pendingMeetingErrors = new Map();

const HOTWORD_VOCABULARY_CACHE_MAX_ENTRIES = 20;

function hotwordVocabularyCachePath() {
  return path.join(app.getPath("userData"), "hotword-vocabulary-cache.json");
}

function readHotwordVocabularyCache() {
  try {
    const raw = JSON.parse(
      fsSync.readFileSync(hotwordVocabularyCachePath(), "utf8"),
    );
    const entries = Array.isArray(raw) ? raw : raw?.entries;
    if (!Array.isArray(entries)) return [];
    return entries.filter((entry) => entry && typeof entry === "object");
  } catch {
    return [];
  }
}

function rememberHotwordVocabulary(entry) {
  if (!entry?.vocabularyId) return;
  const entries = readHotwordVocabularyCache();
  const same = (item) =>
    String(item?.projectId || "") === String(entry.projectId || "") &&
    String(item?.asrProvider || "") === String(entry.asrProvider || "") &&
    String(item?.termFingerprint || "") === String(entry.termFingerprint || "");
  const next = [entry, ...entries.filter((item) => !same(item))].slice(
    0,
    HOTWORD_VOCABULARY_CACHE_MAX_ENTRIES,
  );
  const target = hotwordVocabularyCachePath();
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fsSync.writeFileSync(temp, JSON.stringify({ entries: next }), "utf8");
    fsSync.rmSync(target, { force: true });
    fsSync.renameSync(temp, target);
  } catch (error) {
    fsSync.rmSync(temp, { force: true });
    console.warn("[热词] 最近有效词表缓存写入失败：", error.message || error);
  }
}

function resolvePersistentHotwordVocabularyId(context, allowStale = false) {
  const entries = readHotwordVocabularyCache();
  for (const entry of entries) {
    const vocabularyId = allowStale
      ? resolveStaleWarmupVocabularyId(entry, context)
      : resolveWarmupVocabularyId(entry, context);
    if (vocabularyId) return { vocabularyId, entry };
  }
  return null;
}

// Chromium 不允许两个独立主进程同时占用同一个 userData 目录。
// 开发时重复执行 npm run dev，或双击启动两次，可能表现为 Electron 直接以 -1 退出。
// 第二次启动只唤醒已有窗口，避免争用 profile 与 SQLite/WAL 文件。
const ownsSingleInstanceLock = app.requestSingleInstanceLock();
if (!ownsSingleInstanceLock) {
  console.info("[startup] Another meeting copilot instance is already running.");
  app.exit(0);
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

// 开发态从仓库根目录取 Python/Poc；打包态从安装目录的 resources/runtime 取。
// runtime 放在 app.asar 外，避免 Python、ONNX 和动态库被压进 asar 后无法运行。
const projectRoot = app.isPackaged
  ? path.join(process.resourcesPath, "runtime")
  : path.resolve(__dirname, "..", "..");
const pocRoot = path.join(projectRoot, "poc");
const localAsrModels = new LocalAsrModels(
  path.join(stableUserDataPath, "local-asr-models"),
  require(path.join(pocRoot, "local_asr_models.json")),
  (url, options) => net.fetch(url, options),
  (id) => Boolean(
    (bridgeProcess && (bridgeProcess.localAsrModel === id || bridgeProcess.localAsrModel === undefined)) ||
    [...backgroundChildProcesses].some((child) => child.localAsrModel === id),
  ),
);
// 打包态优先用 package.ps1 组装的独立可移植运行时 poc/.python/python.exe；
// 开发态回落到常规 .venv。不存在 python.exe 的 .venv 会被打包流程排除。
const pythonPath = fsSync.existsSync(path.join(pocRoot, ".python", "python.exe"))
  ? path.join(pocRoot, ".python", "python.exe")
  : path.join(pocRoot, ".venv", "Scripts", "python.exe");
const bridgePath = path.join(pocRoot, "desktop_bridge.py");
const serviceCheckPath = path.join(pocRoot, "service_check.py");
const enrollVoicePath = path.join(pocRoot, "enroll_voice.py");
const diarizeOfflinePath = path.join(pocRoot, "diarize_offline.py");
const cleanTranscriptPath = path.join(pocRoot, "clean_transcript.py");
const generateMinutesPath = path.join(pocRoot, "generate_minutes.py");
const documentExtractPath = path.join(pocRoot, "document_extract.py");
const warmupPath = path.join(pocRoot, "warmup_meeting.py");

function voiceprintDir() {
  return path.join(app.getPath("userData"), "voiceprint");
}

function voiceprintFeatureCacheDir() {
  return path.join(app.getPath("userData"), "voiceprint-feature-cache");
}

function defaultEnrollWavPath() {
  return path.join(voiceprintDir(), "enroll_me.wav");
}

/**
 * 多段声纹样本。第 1 段沿用 enroll_me.wav（兼容旧数据），后续为
 * enroll_me-2.wav / -3.wav …。多次短录比一次长录更能覆盖音色变化 ——
 * 实测单次 20s 只切得出 3 段 embedding，样本太少。
 * 返回按序号排好的**已存在**样本路径。
 */
function enrollSampleIndexes() {
  // 扫目录而不是从 1 递增探测：后者遇到中间缺口会提前停，把后面的样本变成
  // 「当前不可见、下次录制填补缺口后又带着旧内容复活」的孤儿文件。
  const dir = voiceprintDir();
  if (!fsSync.existsSync(dir)) return [];
  const out = [];
  for (const name of fsSync.readdirSync(dir)) {
    if (name === "enroll_me.wav") out.push(1);
    else {
      const m = /^enroll_me-(\d+)\.wav$/.exec(name);
      if (m) out.push(Number(m[1]));
    }
  }
  return out.sort((a, b) => a - b);
}

function enrollSamplePathAt(index) {
  return index <= 1
    ? defaultEnrollWavPath()
    : path.join(voiceprintDir(), `enroll_me-${index}.wav`);
}

function enrollSamplePaths() {
  return enrollSampleIndexes().map(enrollSamplePathAt);
}

/** 下一个可写入的样本路径（追加录制用）——总是取现有最大序号 +1。 */
function nextEnrollSamplePath() {
  const idx = enrollSampleIndexes();
  return enrollSamplePathAt(idx.length ? idx[idx.length - 1] + 1 : 1);
}

/** 读 wav 头算时长；坏文件返回 0 而不是抛错。 */
function wavSeconds(p) {
  try {
    const st = fsSync.statSync(p);
    const fd = fsSync.openSync(p, "r");
    const buf = Buffer.alloc(44);
    fsSync.readSync(fd, buf, 0, 44, 0);
    fsSync.closeSync(fd);
    const sr = buf.readUInt32LE(24) || 16000;
    return Math.round((Math.max(0, st.size - 44) / 2 / sr) * 10) / 10;
  } catch {
    return 0;
  }
}

/**
 * 供应商密钥申请页的**精确**域名白名单（`shell:open-external` 用）。
 * 仅保留精简后的 4 家云服务控制台域名（阿里云、讯飞、Google AI Studio、DeepSeek）。
 *
 * 只列精确 host，不做父域名后缀匹配：登录跳转发生在系统浏览器里，
 * 不经过这个 handler，所以放行 `aliyun.com` 这类父域名只会白扩大攻击面。
 */
const ALLOWED_EXTERNAL_HOSTS = new Set([
  "www.xfyun.cn",
  "console.xfyun.cn",
  "bailian.console.aliyun.com",
  "aistudio.google.com",
  "platform.deepseek.com",
]);

function meetingDatabasePath() {
  return path.join(app.getPath("userData"), "meeting-copilot.sqlite");
}

function secretsPath() {
  return path.join(app.getPath("userData"), "meeting-copilot-secrets.json");
}

function isSecretsEncryptionAvailable() {
  try {
    return Boolean(safeStorage?.isEncryptionAvailable());
  } catch {
    return false;
  }
}

function loadSecretsSync() {
  try {
    const raw = JSON.parse(fsSync.readFileSync(secretsPath(), "utf8"));
    if (!raw || typeof raw !== "object") return {};
    if (raw.__encrypted === true) {
      const entries = raw.entries && typeof raw.entries === "object" ? raw.entries : {};
      if (!isSecretsEncryptionAvailable()) {
        console.warn("[密钥] 系统级加密当前不可用，已加密的密钥暂时无法解密。");
        return {};
      }
      const decrypted = {};
      for (const [key, cipher] of Object.entries(entries)) {
        try {
          decrypted[key] = safeStorage.decryptString(
            Buffer.from(String(cipher), "base64"),
          );
        } catch (error) {
          // 单条损坏不拖垮其它密钥；坏条目当作未配置。
          console.warn(`[密钥] 解密 ${key} 失败：`, error.message || error);
        }
      }
      return decrypted;
    }
    // 旧版明文 JSON：本次先平顺读取；下次保存会自动升级为加密态。
    return raw;
  } catch {
    return {};
  }
}

function maskSecret(value) {
  const k = String(value || "");
  if (!k) return "";
  return k.length > 10 ? `${k.slice(0, 4)}…${k.slice(-4)}（${k.length}位）` : "****";
}

function getPersistedStateSync() {
  if (cachedPersistedState) return cachedPersistedState;
  const loaded = settingsStore.loadSync();
  if (loaded && typeof loaded === "object") {
    cachedPersistedState = sanitizePersistedState(loaded);
  }
  return cachedPersistedState;
}

/**
 * 启动子进程时注入设置页保存的密钥与明文连接参数；覆盖同名环境变量，优先于 config.py。
 * 按角色收敛：纯本地离线子进程（文档解析、会后分离、声纹注册）传
 * `includeSecrets: false`，不注入任何云端 API 密钥，缩小密钥暴露面。
 */
function pythonProcessEnv(options = {}) {
  const env = { ...process.env };
  // 剥离外部注入的 PYTHONPATH / PYTHONHOME，防止宿主或系统其它 Python 版本污染内置运行时。
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === "PYTHONPATH" || upper === "PYTHONHOME") {
      delete env[key];
    }
  }
  env.PYTHONIOENCODING = "utf-8";
  env.PYTHONNOUSERSITE = "1";
  // 供 Python 侧把模型/缓存写到应用数据目录，而不是 CWD 或用户主目录。
  try {
    env.MEETING_COPILOT_USER_DATA = app.getPath("userData");
  } catch {
    /* app 未就绪时忽略 */
  }
  if (options.includeSecrets === false) return env;
  const secrets = loadSecretsSync();
  for (const [key, value] of Object.entries(secrets)) {
    if (options.secretKeys && !options.secretKeys.includes(key)) continue;
    if (value != null && String(value).trim() !== "") {
      env[key] = String(value);
    }
  }
  const state = getPersistedStateSync();
  if (state) {
    for (const [envKey, stateField] of PLAIN_CONFIG_ENV_MAP) {
      if (options.secretKeys && !options.secretKeys.includes(envKey)) continue;
      const val = state[stateField] != null ? String(state[stateField]).trim() : "";
      if (val) env[envKey] = val;
    }
  }
  return env;
}

async function writeSecrets(next) {
  const target = secretsPath();
  const temp = `${target}.${process.pid}-${crypto.randomUUID()}.tmp`;
  let payload;
  if (isSecretsEncryptionAvailable()) {
    const entries = {};
    for (const [key, value] of Object.entries(next || {})) {
      entries[key] = safeStorage.encryptString(String(value)).toString("base64");
    }
    payload = JSON.stringify({ __encrypted: true, entries }, null, 2);
  } else {
    payload = JSON.stringify(next || {}, null, 2);
  }
  try {
    await fs.writeFile(temp, payload, "utf8");
    await fs.rename(temp, target);
  } catch (error) {
    try { await fs.rm(temp, { force: true }); } catch { /* 已不存在 */ }
    throw error;
  }
}

/** 从 poc/config.py 读出已填字段（明文仅在主进程短暂使用，不回传渲染进程）。
 *  按 config.py 的 mtimeMs 做内存缓存：文件未变化时不再重复 spawn Python，
 *  打开设置页不会每次都付出一次进程启动开销。 */
let configPyCache = { mtimeMs: null, values: {} };
let configPyReadInFlight = null;

function readConfigPyValues() {
  const configPath = path.join(pocRoot, "config.py");
  let mtimeMs = null;
  try {
    mtimeMs = fsSync.statSync(configPath).mtimeMs;
  } catch {
    // config.py 不存在：没有可迁移的明文字段。
    return Promise.resolve({});
  }
  if (configPyCache.mtimeMs === mtimeMs) {
    return Promise.resolve(configPyCache.values);
  }
  if (configPyReadInFlight) return configPyReadInFlight;
  configPyReadInFlight = new Promise((resolve) => {
    const keysJson = JSON.stringify(ALL_CONFIG_PY_IMPORT_KEYS);
    const code = [
      "import json,sys",
      "keys=json.loads(sys.argv[1])",
      "try:",
      " import config",
      "except Exception:",
      " print('{}'); sys.exit(0)",
      "out={}",
      "for k in keys:",
      " v=getattr(config,k,None)",
      " if v is not None and str(v).strip()!='': out[k]=str(v)",
      "print(json.dumps(out,ensure_ascii=False))",
    ].join("\n");
    const child = spawn(pythonPath, ["-c", code, keysJson], {
      cwd: pocRoot,
      windowsHide: true,
      env: pythonProcessEnv({ includeSecrets: false }),
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk.toString("utf8")));
    child.on("error", () => resolve({}));
    child.on("close", () => {
      try {
        resolve(JSON.parse(stdout.trim() || "{}"));
      } catch {
        resolve({});
      }
    });
  }).then(
    (values) => {
      configPyCache = { mtimeMs, values };
      configPyReadInFlight = null;
      return values;
    },
    () => {
      configPyReadInFlight = null;
      return {};
    },
  );
  return configPyReadInFlight;
}

function sendMeetingEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("meeting:event", payload);
  }
  // 悬浮窗只关心策略/回答；高频 audio_level / voiceprint_enroll 对它没有意义，跳过省 IPC。
  if (
    floatingWindow &&
    !floatingWindow.isDestroyed() &&
    payload?.type !== "audio_level" &&
    payload?.type !== "voiceprint_enroll"
  ) {
    floatingWindow.webContents.send("meeting:event", payload);
  }
}

function rememberStrategyEvent(payload) {
  if (!STRATEGY_EVENT_TYPES.has(payload?.type)) return;
  if (payload.type === "suggestions" && payload.streamId) {
    latestStrategyEvents = latestStrategyEvents.filter(
      (ev) => !(ev?.type === "suggestion_item" && ev?.streamId === payload.streamId),
    );
  }
  latestStrategyEvents.push(payload);
  if (latestStrategyEvents.length > LATEST_STRATEGY_EVENTS_MAX) {
    latestStrategyEvents.splice(0, latestStrategyEvents.length - LATEST_STRATEGY_EVENTS_MAX);
  }
}

function meetingRecordingPaths(meetingId) {
  const safeId = String(meetingId).replace(/[^a-zA-Z0-9_-]/g, "");
  const root = path.join(app.getPath("userData"), "recordings");
  return {
    mixed: path.join(root, `${safeId}.wav`),
    mic: path.join(root, `${safeId}.mic.wav`),
    system: path.join(root, `${safeId}.system.wav`),
  };
}

function persistBridgeAudio(payload) {
  if (!activeMeetingRecordId) return;
  const tracks = {};
  if (payload?.type === "recording_file" && payload.path) {
    tracks.mixed = { path: String(payload.path) };
    for (const [name, track] of Object.entries(payload.tracks || {})) {
      if (track?.path && track.ok !== false) {
        tracks[name] = {
          path: String(track.path),
          seconds: Number(track.seconds),
        };
      }
    }
  } else if (payload?.type === "ended" && payload.audio) {
    const audio = payload.audio;
    if (audio.path && audio.tracks?.mixed?.ok !== false) {
      tracks.mixed = { path: String(audio.path), seconds: Number(audio.seconds) };
    }
    for (const [name, track] of Object.entries(audio.tracks || {})) {
      if (track?.path && track.ok !== false) {
        tracks[name] = {
          path: String(track.path),
          seconds: Number(track.seconds),
        };
      }
    }
  } else {
    return;
  }
  if (Object.keys(tracks).length) {
    const previous = pendingMeetingAudio.get(activeMeetingRecordId) || {};
    const merged = { ...previous };
    for (const [name, track] of Object.entries(tracks)) {
      if (!track?.path) continue;
      merged[name] = {
        ...(merged[name] || {}),
        ...track,
      };
    }
    const attached = attachMeetingAudio(
      meetingDatabasePath(),
      activeMeetingRecordId,
      merged,
    );
    if (attached.updated) pendingMeetingAudio.delete(activeMeetingRecordId);
    else pendingMeetingAudio.set(activeMeetingRecordId, merged);
  }
}

function persistBridgeHotwords(payload) {
  if (!activeMeetingRecordId) return;
  if (payload?.type !== "status" || payload.stage !== "hotwords") return;
  const allowed = new Set(["pending", "empty", "loaded", "degraded", "unsupported"]);
  const status = allowed.has(String(payload.hotwordStatus))
    ? String(payload.hotwordStatus)
    : "degraded";
  const hotwords = {
    status,
    count: Math.max(0, Math.round(Number(payload.hotwordCount) || 0)),
    vocabularyId: payload.vocabularyId ? String(payload.vocabularyId) : null,
    reason: payload.hotwordReason ? String(payload.hotwordReason) : null,
  };
  if (status === "loaded" && hotwords.vocabularyId && activeMeetingHotwordContext) {
    rememberHotwordVocabulary({
      ...activeMeetingHotwordContext,
      vocabularyId: hotwords.vocabularyId,
      at: Date.now(),
    });
  }
  const attached = attachMeetingHotwords(
    meetingDatabasePath(),
    activeMeetingRecordId,
    hotwords,
  );
  if (!attached.updated) {
    pendingMeetingHotwords.set(activeMeetingRecordId, hotwords);
  } else {
    pendingMeetingHotwords.delete(activeMeetingRecordId);
  }
}

function safePersistedErrorMessage(value) {
  return String(value || "")
    .replace(
      /(api[_ -]?key|access[_ -]?key|secret|token|password)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]",
    )
    .trim()
    .slice(0, 500);
}

/**
 * 单行严格校验：一行 stderr 是否属于已知的良性 ASR 关闭告警。
 * 只锚定整行（或明确的良性关闭行），绝不匹配含 Traceback 等未知异常的
 * 多行串 —— 会议中前期出现过良性告警，不能豁免后续真正的崩溃。
 */
function isBenignAsrShutdownLine(stage, line) {
  const normalized = String(line || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return false;
  // 真实异常痕迹绝不豁免：一行里哪怕混着良性告警前缀，只要带 Traceback /
  // 源文件帧 / raise，就整行视为未知异常。
  if (/Traceback|\bFile \"|\braise /i.test(normalized)) return false;
  if (stage === "bridge" || stage === "asr_stop") {
    if (/^\[(?:阿里云|讯飞|火山引擎|腾讯云)\]\s*连接已关闭[。.]?$/.test(normalized)) {
      return true;
    }
    if (
      /^(?:[A-Za-z_][\w.]*\.)?ClientConnectionResetError:\s*Cannot write to closing transport$/i.test(
        normalized,
      )
    ) {
      return true;
    }
  }
  if (
    stage === "bridge" &&
    /^\[(?:mic|system|sounddevice)\]\s*状态告警:/.test(normalized)
  ) {
    return true;
  }
  return false;
}

/** 单条错误消息只在「全部非空行都是良性关闭告警」时才算良性。 */
function isBenignAsrShutdownMessage(stage, message) {
  const lines = String(message || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return false;
  return lines.every((line) => isBenignAsrShutdownLine(stage, line));
}

function persistBridgeError(payload) {
  if (!activeMeetingRecordId || payload?.type !== "error") return;
  const stage = String(payload.stage || "meeting").slice(0, 80);
  const message = safePersistedErrorMessage(payload.message);
  if (!message) return;
  if (isBenignAsrShutdownMessage(stage, message)) return;
  const error = {
    stage,
    message,
    at: Date.now(),
  };
  const attached = attachMeetingError(
    meetingDatabasePath(),
    activeMeetingRecordId,
    error,
  );
  if (!attached.updated) {
    pendingMeetingErrors.set(activeMeetingRecordId, error);
  } else {
    pendingMeetingErrors.delete(activeMeetingRecordId);
  }
}

function recoverExpectedMeetingAudio(meetingId) {
  if (!meetingId) return;
  const paths = meetingRecordingPaths(meetingId);
  const tracks = {};
  for (const [name, audioPath] of Object.entries(paths)) {
    if (!fsSync.existsSync(audioPath)) continue;
    const bytes = fsSync.statSync(audioPath).size;
    if (bytes <= 44) continue;
    // 本应用固定写 16 kHz / 16-bit / 单声道 PCM WAV；44 字节为标准头。
    const seconds =
      bytes > 44 ? Math.round(((bytes - 44) / 32_000) * 10) / 10 : null;
    if (!(seconds > 0)) continue;
    tracks[name] = { path: audioPath, seconds };
  }
  if (Object.keys(tracks).length) {
    attachMeetingAudio(meetingDatabasePath(), meetingId, tracks);
  }
}

function consumeBridgeOutput(chunk) {
  bridgeBuffer += chunk.toString("utf8");
  const lines = bridgeBuffer.split(/\r?\n/);
  bridgeBuffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const payload = JSON.parse(line);
      if (activeStartupRun) {
        if (!activeStartupRun.events.some((item) => item.stage === "bridge_first_event")) {
          activeStartupRun.mark("bridge_first_event");
        }
        if (payload.type === "startup_timing" && payload.stage) {
          activeStartupRun.mark(`bridge_${String(payload.stage)}`, {
            localElapsedMs: Number(payload.localElapsedMs),
            durationMs: Number(payload.durationMs),
            documentCount: Number(payload.documentCount),
            chunkCount: Number(payload.chunkCount),
            enrollSamples: Number(payload.enrollSamples),
            enrollSegments: Number(payload.enrollSegments),
            hotwordCount: Number(payload.hotwordCount),
            cacheHit:
              typeof payload.cacheHit === "boolean" ? payload.cacheHit : undefined,
          });
          if (payload.stage === "first_final") finalizeStartupRun("completed");
        }
        if (payload.type === "error" && payload.fatal === true) {
          finalizeStartupRun("failed", { errorStage: String(payload.stage || "bridge") });
        } else if (payload.type === "status" && payload.stage === "cancelled") {
          finalizeStartupRun("cancelled");
        } else if (payload.type === "ended") {
          finalizeStartupRun("completed");
        }
      }
      if (payload.type === "ended") bridgeReportedEnded = true;
      rememberStrategyEvent(payload);
      if (payload.type === "error" && payload.fatal === true) {
        bridgeReportedFatalError = true;
      }
      if (preparedBridge && !preparedBridge.activated) {
        if (payload.type === "status" && payload.stage === "ready") {
          preparedBridge.ready = true;
        }
        preparedBridge.events.push(payload);
        if (preparedBridge.events.length > 100) preparedBridge.events.shift();
        sendMeetingEvent({
          ...payload,
          preparation: true,
          preparationKey: preparedBridge.key,
        });
        continue;
      }
      persistBridgeAudio(payload);
      persistBridgeHotwords(payload);
      persistBridgeError(payload);
      sendMeetingEvent(payload);
    } catch {
      sendMeetingEvent({ type: "diagnostic", message: line });
    }
  }
}

function waitForBridgeClose(timeoutMs = 10_000) {
  if (!bridgeProcess) return Promise.resolve(true);
  return new Promise((resolve) => {
    const waiter = (closed) => {
      clearTimeout(timer);
      resolve(closed);
    };
    const timer = setTimeout(() => {
      bridgeCloseWaiters = bridgeCloseWaiters.filter((item) => item !== waiter);
      resolve(false);
    }, timeoutMs);
    bridgeCloseWaiters.push(waiter);
  });
}

async function discardPreparedBridge() {
  if (!bridgeProcess || !preparedBridge || preparedBridge.activated) return false;
  const meetingId = preparedBridge.meetingId;
  try {
    bridgeProcess.stdin.write(`${JSON.stringify({ command: "stop" })}\n`);
  } catch {
    try { bridgeProcess.kill(); } catch { /* already closed */ }
  }
  const closed = await waitForBridgeClose();
  if (meetingId) {
    for (const audioPath of Object.values(meetingRecordingPaths(meetingId))) {
      fsSync.rmSync(audioPath, { force: true });
    }
  }
  return closed;
}

function loadRenderer(window, mode) {
  const query = mode ? `?mode=${encodeURIComponent(mode)}` : "";
  if (process.env.VITE_DEV_SERVER_URL) {
    window.loadURL(`${process.env.VITE_DEV_SERVER_URL}${query}`);
  } else if (!app.isPackaged) {
    window.loadURL(`http://127.0.0.1:5173${query}`);
  } else {
    window.loadFile(path.join(__dirname, "..", "dist", "index.html"), {
      query: mode ? { mode } : {},
    });
  }
}

// 渲染进程只应加载本地前端：开发态的 Vite 服务、打包态的 file://。
// 其余一律拒绝，防止被注入的页面把用户带去任意远端。
function isAllowedNavigationUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl));
    if (parsed.protocol === "file:") return true;
    if (parsed.protocol !== "http:") return false;
    const allowedOrigins = new Set(["http://127.0.0.1:5173"]);
    if (process.env.VITE_DEV_SERVER_URL) {
      allowedOrigins.add(new URL(process.env.VITE_DEV_SERVER_URL).origin);
    }
    return allowedOrigins.has(parsed.origin);
  } catch {
    return false;
  }
}

function hardenWindowContents(webContents) {
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  webContents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigationUrl(url)) event.preventDefault();
  });
}

function applyMainWindowTheme(rawTheme) {
  const theme = rawTheme === "dark" ? "dark" : "light";
  nativeTheme.themeSource = theme;
  const chrome = THEME_CHROME[theme];
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(chrome.backgroundColor);
    if (typeof mainWindow.setTitleBarOverlay === "function") {
      try {
        mainWindow.setTitleBarOverlay({
          color: chrome.overlayColor,
          symbolColor: chrome.symbolColor,
          height: 38,
        });
      } catch {
        /* 平台不支持 titleBarOverlay 时忽略 */
      }
    }
  }
  return theme;
}

function restoreMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  return { ok: true };
}

function createWindow() {
  const initialTheme = cachedPersistedState?.theme === "dark" ? "dark" : "light";
  const chrome = THEME_CHROME[initialTheme];
  nativeTheme.themeSource = initialTheme;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: chrome.backgroundColor,
    title: "实时会议话术助手",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: chrome.overlayColor,
      symbolColor: chrome.symbolColor,
      height: 38,
    },
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.on("close", requestAppShutdown);
  mainWindow.webContents.on("render-process-gone", () => {
    notesRendererReady = false;
    if (notesFlushResolver) notesFlushResolver(true);
  });
  hardenWindowContents(mainWindow.webContents);
  loadRenderer(mainWindow);
}

function clampFloatingDimensions(width, height) {

  let maxW = 1080;

  let maxH = 960;

  try {

    const workArea = screen?.getPrimaryDisplay?.()?.workAreaSize;

    if (workArea?.width) maxW = Math.min(maxW, Math.max(FLOATING_MIN_WIDTH, workArea.width - 40));

    if (workArea?.height) maxH = Math.min(maxH, Math.max(FLOATING_MIN_EXPANDED_HEIGHT, workArea.height - 40));

  } catch { /* ignore */ }

  const safeW = Math.min(maxW, Math.max(FLOATING_MIN_WIDTH, Math.round(Number(width) || FLOATING_DEFAULT_WIDTH)));

  const safeH = Math.min(maxH, Math.max(FLOATING_MIN_EXPANDED_HEIGHT, Math.round(Number(height) || FLOATING_EXPANDED_HEIGHT)));

  return { width: safeW, height: safeH };

}


function saveFloatingWindowSizeNow(width, height) {

  const clamped = clampFloatingDimensions(width, height);

  const currentState = cachedPersistedState || {};

  const currentPrefs = normalizeFloatingPrefs(currentState.floatingPrefs);

  if (currentPrefs.width === clamped.width && currentPrefs.height === clamped.height) {

    return;

  }

  const mergedPrefs = normalizeFloatingPrefs(

    { width: clamped.width, height: clamped.height },

    currentPrefs,

  );

  const nextState = sanitizePersistedState(

    { ...currentState, floatingPrefs: mergedPrefs },

  );

  cachedPersistedState = nextState;

  void settingsStore.save(nextState).catch(() => undefined);

}


function scheduleFloatingWindowSizeSave(width, height) {

  if (floatingResizeSaveTimer) {

    clearTimeout(floatingResizeSaveTimer);

    floatingResizeSaveTimer = null;

  }

  floatingResizeSaveTimer = setTimeout(() => {

    floatingResizeSaveTimer = null;

    saveFloatingWindowSizeNow(width, height);

  }, 260);

}


function triggerSuggestNow(mode) {
  if (!bridgeProcess) return { ok: false, reason: "会议尚未开始" };
  const validMode = FLOATING_ASSIST_MODES.has(String(mode || "").trim().toLowerCase())
    ? String(mode).trim().toLowerCase()
    : undefined;
  const payload = validMode
    ? { command: "suggest_now", mode: validMode }
    : { command: "suggest_now" };
  bridgeProcess.stdin.write(`${JSON.stringify(payload)}\n`);
  return { ok: true };
}

function unregisterFloatingShortcuts() {
  if (!registeredFloatingShortcuts.length) return;
  for (const accelerator of registeredFloatingShortcuts) {
    try {
      globalShortcut.unregister(accelerator);
    } catch {
      // ignore if app is already shutting down
    }
  }
  registeredFloatingShortcuts = [];
}

function registerFloatingShortcuts() {
  unregisterFloatingShortcuts();
  if (!globalShortcut || typeof globalShortcut.register !== "function") return;
  for (const item of FLOATING_GLOBAL_SHORTCUTS) {
    try {
      const ok = globalShortcut.register(item.accelerator, () => {
        if (!floatingWindow || floatingWindow.isDestroyed() || !bridgeProcess) return;
        triggerSuggestNow(item.mode);
      });
      if (ok) {
        registeredFloatingShortcuts.push(item.accelerator);
      }
    } catch {
      // ignore shortcut conflicts with other desktop apps
    }
  }
}

function createFloatingWindow() {

  if (floatingWindow && !floatingWindow.isDestroyed()) {

    floatingWindow.show();

    floatingWindow.focus();

    return floatingWindow;

  }

  const storedPrefs = normalizeFloatingPrefs(cachedPersistedState?.floatingPrefs);
  const startMini =
    storedPrefs.defaultMode === "mini"
      ? true
      : storedPrefs.defaultMode === "standard"
        ? false
        : Boolean(storedPrefs.mini);
  const prefs = normalizeFloatingPrefs(
    { mini: startMini, collapsed: false },
    storedPrefs,
  );
  if (
    !cachedPersistedState ||
    storedPrefs.mini !== prefs.mini ||
    storedPrefs.collapsed !== prefs.collapsed
  ) {
    cachedPersistedState = sanitizePersistedState({
      ...(cachedPersistedState || {}),
      floatingPrefs: prefs,
    });
  }
  const initialSize = clampFloatingDimensions(prefs.width, prefs.height);

  // Windows frameless transparent 窗口关闭原生 DWM hasShadow，避免方框边缘裁切；

  // 渲染层在透明根容器内留出 8-10px 内边距渲染圆角卡片与柔滑 CSS 阴影。

  floatingWindow = new BrowserWindow({

    width: prefs.mini ? FLOATING_MINI_WIDTH : initialSize.width,

    height: prefs.mini ? FLOATING_MINI_HEIGHT : initialSize.height,

    minWidth: prefs.mini ? FLOATING_MINI_WIDTH : FLOATING_MIN_WIDTH,

    minHeight: prefs.mini ? FLOATING_MINI_HEIGHT : FLOATING_MIN_EXPANDED_HEIGHT,

    frame: false,

    alwaysOnTop: prefs.alwaysOnTop,

    skipTaskbar: true,

    resizable: !prefs.mini,

    transparent: true,

    backgroundColor: "#00000000",

    hasShadow: false,


    title: "现场提词",

    webPreferences: {

      preload: path.join(__dirname, "preload.cjs"),

      contextIsolation: true,

      nodeIntegration: false,

      sandbox: true,

    },

  });

  floatingWindow.setAlwaysOnTop(prefs.alwaysOnTop, "floating");

  floatingWindow.setContentProtection(prefs.contentProtection);

  floatingWindow._expandedWidth = initialSize.width;

  floatingWindow._expandedHeight = initialSize.height;

  floatingWindow._programmaticResize = false;

  floatingWindow.on("resize", () => {

    if (!floatingWindow || floatingWindow.isDestroyed() || floatingWindow._programmaticResize) {

      return;

    }

    const bounds = floatingWindow.getBounds();

    const latestPrefs = normalizeFloatingPrefs(cachedPersistedState?.floatingPrefs);

    if (latestPrefs.mini) return;
    if (latestPrefs.collapsed) {

      // 折叠态只记住宽度调整，不把 52px 胶囊高度覆盖进展开高度。

      floatingWindow._expandedWidth = Math.max(FLOATING_MIN_WIDTH, bounds.width);

      scheduleFloatingWindowSizeSave(floatingWindow._expandedWidth, floatingWindow._expandedHeight || initialSize.height);

      return;

    }

    if (bounds.height >= FLOATING_MIN_EXPANDED_HEIGHT) {

      floatingWindow._expandedWidth = bounds.width;

      floatingWindow._expandedHeight = bounds.height;

      scheduleFloatingWindowSizeSave(bounds.width, bounds.height);

    }

  });

  floatingWindow.on("close", () => {

    if (floatingResizeSaveTimer) {

      clearTimeout(floatingResizeSaveTimer);

      floatingResizeSaveTimer = null;

    }

    if (floatingWindow && !floatingWindow.isDestroyed()) {

      saveFloatingWindowSizeNow(

        floatingWindow._expandedWidth || initialSize.width,

        floatingWindow._expandedHeight || initialSize.height,

      );

    }

  });

  floatingWindow.on("closed", () => {

    floatingWindow = undefined;

    unregisterFloatingShortcuts();

    const shouldRestoreMain = mainWindowMinimizedByFloating || (mainWindow && !mainWindow.isDestroyed() && mainWindow.isMinimized());

    mainWindowMinimizedByFloating = false;

    if (shutdownState === "idle" && mainWindow && !mainWindow.isDestroyed() && shouldRestoreMain) {

      restoreMainWindow();

    }

  });

  floatingWindow.webContents.on("did-finish-load", () => {

    if (floatingWindow && !floatingWindow.isDestroyed()) {

      // 按序重放最近 N 条策略/回答事件，悬浮窗不会因晚开错过当前应答状态。

      for (const payload of latestStrategyEvents) {

        floatingWindow.webContents.send("meeting:event", payload);

      }

    }

  });

  hardenWindowContents(floatingWindow.webContents);

  loadRenderer(floatingWindow, "floating");

  registerFloatingShortcuts();

  return floatingWindow;

}

async function pathExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

function runBridgeOnce(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonPath, [bridgePath, ...args], {
      cwd: pocRoot,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: pythonProcessEnv(),
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(stderr.trim() || `bridge exited ${code}`));
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      try {
        resolve(JSON.parse(lines.at(-1) || "{}"));
      } catch {
        reject(new Error("麦克风列表返回格式无法解析"));
      }
    });
  });
}

const DOCUMENT_EXTRACT_TIMEOUT_MS = 60_000;

function extractDocument(filePath, maxChars = 0) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const args = [documentExtractPath, String(filePath)];
    if (maxChars > 0) args.push("--max-chars", String(maxChars));
    // 文档解析是纯本地离线任务，不注入云端密钥。
    const child = trackBackgroundChild(
      spawn(pythonPath, args, {
        cwd: pocRoot,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: pythonProcessEnv({ includeSecrets: false }),
      }),
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* already gone */ }
      reject(new Error("文档解析超时（60 秒）"));
    }, DOCUMENT_EXTRACT_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `文档解析进程退出（${code}）`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim() || "{}"));
      } catch {
        reject(new Error("文档解析结果格式无效"));
      }
    });
  });
}

async function runStartupSettingsMigration() {
  try {
    const rawState = await settingsStore.load();
    const secretsFile = secretsPath();
    const secretsFileExists = fsSync.existsSync(secretsFile);
    const rawSecrets = secretsFileExists ? loadSecretsSync() : {};
    const configPyValues = secretsFileExists ? {} : await readConfigPyValues();
    const installedLocalModels = localAsrModels.isLegacyInstalled("zipformer-zh-14m")
      ? ["zipformer-zh-14m"]
      : [];
    const result = migrateSettingsV1ToV2({
      state: rawState,
      secrets: rawSecrets,
      configPyValues,
      secretsFileExists,
      installedLocalModels,
    });
    if (result.secretsChanged) {
      if (secretsFileExists && result.prunedLegacySecretKeys) {
        const backupPath = path.join(
          app.getPath("userData"),
          "meeting-copilot-secrets.v1.bak.json",
        );
        if (!fsSync.existsSync(backupPath)) {
          try {
            await fs.copyFile(secretsFile, backupPath);
          } catch (backupError) {
            console.warn("[迁移] 备份旧版密钥文件失败：", backupError.message || backupError);
          }
        }
      }
      await writeSecrets(result.secrets);
    }
    if (result.stateChanged && result.state) {
      await settingsStore.save(result.state);
      await settingsStore.flush();
    }
    cachedPersistedState = result.state;
  } catch (error) {
    console.error("[迁移] 启动配置迁移失败：", error);
  }
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  await runStartupSettingsMigration();
  protocol.handle(
    "meeting-audio",
    createMeetingAudioHandler({
      recordingsRoot: path.join(app.getPath("userData"), "recordings"),
      lookup: (id) => loadMeetingRecord(meetingDatabasePath(), id),
    }),
  );
  ipcMain.handle("runtime:status", async () => ({
    desktop: true,
    appVersion: app.getVersion(),
    pythonReady: await pathExists(pythonPath),
    bridgeReady: await pathExists(bridgePath),
    configPresent: await pathExists(path.join(pocRoot, "config.py")),
    activeMeetingId:
      bridgeProcess && (!preparedBridge || preparedBridge.activated)
        ? activeMeetingRecordId
        : null,
  }));

  ipcMain.handle("app:version", async () => ({
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    chromeVersion: process.versions.chrome,
  }));

  ipcMain.handle("meeting:get-active", async () => ({
    active: Boolean(bridgeProcess && (!preparedBridge || preparedBridge.activated)),
    meetingId:
      bridgeProcess && (!preparedBridge || preparedBridge.activated)
        ? activeMeetingRecordId
        : null,
  }));

  ipcMain.handle("floating:open", async () => {
    createFloatingWindow();
    const prefs = normalizeFloatingPrefs(cachedPersistedState?.floatingPrefs);
    if (prefs.minimizeMain !== false && mainWindow && !mainWindow.isDestroyed()) {
      mainWindowMinimizedByFloating = true;
      mainWindow.minimize();
    }
    return { ok: true };
  });

  ipcMain.handle("floating:close", async () => {
    if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow.close();
    return { ok: true };
  });

  ipcMain.handle("floating:restore-main", async () => restoreMainWindow());
  ipcMain.handle("window:restore-main", async () => restoreMainWindow());

  ipcMain.handle("floating:set-preferences", async (_event, preferences = {}) => {
    const currentState = cachedPersistedState || (await settingsStore.load()) || {};
    const mergedPrefs = normalizeFloatingPrefs(
      preferences,
      currentState.floatingPrefs || DEFAULT_FLOATING_PREFS,
    );
    const nextState = sanitizePersistedState({
      ...currentState,
      floatingPrefs: mergedPrefs,
    });
    cachedPersistedState = nextState;
    await settingsStore.save(nextState);
    if (floatingWindow && !floatingWindow.isDestroyed()) {
      if (typeof preferences.alwaysOnTop === "boolean") {
        floatingWindow.setAlwaysOnTop(mergedPrefs.alwaysOnTop, "floating");
      }
      if (typeof preferences.contentProtection === "boolean") {
        floatingWindow.setContentProtection(mergedPrefs.contentProtection);
      }
      if (typeof preferences.collapsed === "boolean" || typeof preferences.mini === "boolean") {
        const bounds = floatingWindow.getBounds();
        floatingWindow._programmaticResize = true;
        try {
          if (mergedPrefs.mini && bounds.height >= FLOATING_MIN_EXPANDED_HEIGHT) {
            floatingWindow._expandedWidth = Math.max(FLOATING_MIN_WIDTH, bounds.width);
            floatingWindow._expandedHeight = bounds.height;
          }
          floatingWindow.setResizable(true);
          floatingWindow.setMinimumSize(
            mergedPrefs.mini ? FLOATING_MINI_WIDTH : FLOATING_MIN_WIDTH,
            mergedPrefs.mini ? FLOATING_MINI_HEIGHT : FLOATING_MIN_EXPANDED_HEIGHT,
          );
          if (mergedPrefs.mini) {
            floatingWindow.setSize(FLOATING_MINI_WIDTH, FLOATING_MINI_HEIGHT);
            floatingWindow.setResizable(false);
          } else {
            const targetHeight = floatingWindow._expandedHeight || mergedPrefs.height || FLOATING_EXPANDED_HEIGHT;
            floatingWindow.setSize(floatingWindow._expandedWidth || mergedPrefs.width, targetHeight);
          }
        } finally {
          setTimeout(() => {
            if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow._programmaticResize = false;
          }, 60);
        }
      }
    }
    return {
      ok: true,
      alwaysOnTop: mergedPrefs.alwaysOnTop,
      preferences: mergedPrefs,
    };
  });

  ipcMain.handle("theme:set", async (_event, theme) => {
    const applied = applyMainWindowTheme(theme);
    return { ok: true, theme: applied };
  });

  ipcMain.handle("meeting:list-input-devices", async () => {
    return runBridgeOnce(["--list-devices"]);
  });

  ipcMain.handle("meeting:test-input-device", async (_event, device) => {
    if (preparedBridge && !preparedBridge.activated) {
      await discardPreparedBridge();
    }
    if (bridgeProcess) throw new Error("请先结束当前会议再测试麦克风");
    if (enrollProcess) throw new Error("声纹录制正在进行，请先结束录制");
    if (deviceTestProcess) throw new Error("麦克风测试正在进行");
    return new Promise((resolve, reject) => {
      const child = spawn(
        pythonPath,
        [bridgePath, "--test-device", String(device), "--test-duration", "6"],
        {
          cwd: pocRoot,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: pythonProcessEnv(),
        },
      );
      deviceTestProcess = child;
      let buffer = "";
      let deviceTestError = "";
      child.stdout.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const payload = JSON.parse(line);
            if (payload.type === "error") {
              deviceTestError = payload.message || "";
            }
            sendMeetingEvent(payload);
          } catch {
            sendMeetingEvent({ type: "diagnostic", message: line });
          }
        }
      });
      child.stderr.on("data", (chunk) => {
        sendMeetingEvent({
          type: "diagnostic",
          message: chunk.toString("utf8").trim(),
        });
      });
      child.on("error", (error) => {
        deviceTestProcess = undefined;
        reject(error);
      });
      child.on("close", (code) => {
        deviceTestProcess = undefined;
        if (code === 0) resolve({ ok: true });
        else {
          reject(
            new Error(
              deviceTestError || `麦克风测试失败（错误码 ${code}）`,
            ),
          );
        }
      });
    });
  });

  ipcMain.handle("meeting:recommend-scene", async (_event, input = {}) =>
    recommendMeetingScene(input));

  ipcMain.handle("meeting:warmup", async (_event, options = {}) => {
    if (!(await pathExists(pythonPath)) || !(await pathExists(warmupPath))) {
      return {
        ok: false,
        error: "本地 Python 或预热脚本不可用",
        steps: [],
      };
    }
    const args = [warmupPath];
    const asrProvider = options.asrProvider ? String(options.asrProvider) : "";
    if (asrProvider) args.push("--asr-provider", asrProvider);
    const asrModel = options.asrModel ? String(options.asrModel) : "";
    if (asrModel) args.push("--asr-model", asrModel);
    for (const p of enrollSamplePaths()) {
      args.push("--check-enroll", p);
    }
    let hotwordsFile;
    let warmupContext;
    try {
      const glossary = listGlossaryTermsForMeeting(
        meetingDatabasePath(),
        options.projectId || null,
      );
      warmupContext = createWarmupContext(options, glossary);
      const warmedVocabularyId = resolveWarmupVocabularyId(
        meetingWarmupCache,
        warmupContext,
      );
      const persistentVocabulary = warmedVocabularyId
        ? null
        : resolvePersistentHotwordVocabularyId(warmupContext, true);
      const cachedVocabularyId =
        warmedVocabularyId || persistentVocabulary?.vocabularyId || null;
      if (cachedVocabularyId) {
        const reused = Boolean(persistentVocabulary);
        return {
          ok: true,
          vocabularyId: cachedVocabularyId,
          termCount: glossary.length,
          elapsedMs: 0,
          steps: [
            {
              name: "hotwords",
              ok: true,
              message: reused
                ? "已复用最近有效词表，未重复请求阿里热词配额"
                : "已复用本次会话词表，未重复请求阿里热词配额",
              termCount: glossary.length,
              vocabularyId: cachedVocabularyId,
            },
          ],
          error: null,
          cached: true,
          reused,
          warning: reused
            ? "已复用最近有效词表，未重复请求阿里热词配额"
            : null,
        };
      }
      hotwordsFile = path.join(
        os.tmpdir(),
        `meeting-hotwords-warmup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`,
      );
      fsSync.writeFileSync(
        hotwordsFile,
        JSON.stringify({
          terms: glossary.map((item) => ({
            text: item.term,
            weight: item.weight,
            scope: item.scope,
          })),
          projectId: options.projectId || null,
        }),
        "utf8",
      );
      args.push("--hotwords-file", hotwordsFile);
    } catch (error) {
      return {
        ok: false,
        error: `专有名词预热失败：${error.message || error}`,
        steps: [],
      };
    }
    try {
      const result = await new Promise((resolve) => {
        const child = trackBackgroundChild(
          spawn(pythonPath, args, {
            cwd: pocRoot,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
            env: pythonProcessEnv(),
          }),
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString("utf8");
        });
        child.on("error", (error) => {
          resolve({
            ok: false,
            error: error.message,
            steps: [],
          });
        });
        child.on("close", (code) => {
          const line = stdout
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .at(-1);
          try {
            const parsed = line ? JSON.parse(line) : null;
            if (parsed && typeof parsed === "object") {
              resolve(parsed);
              return;
            }
          } catch {
            // fall through
          }
          resolve({
            ok: code === 0,
            error: stderr.trim() || `预热退出码 ${code}`,
            steps: [],
            raw: stdout.slice(0, 500),
          });
        });
      });
      let vocabularyId = result?.vocabularyId || null;
      let reused = false;
      if (vocabularyId) {
        meetingWarmupCache = createWarmupCacheEntry(
          result,
          warmupContext,
        );
        rememberHotwordVocabulary(meetingWarmupCache);
      } else {
        const fallback = resolvePersistentHotwordVocabularyId(
          warmupContext,
          true,
        );
        if (fallback?.vocabularyId) {
          vocabularyId = fallback.vocabularyId;
          reused = true;
        }
      }
      return {
        // 找到同一项目/同一词表指纹的最近有效云端词表后，本次会前准备仍可用；
        // 不应因为本次同步重试失败而让界面把它显示成不可用。
        ok: Boolean(result?.ok) || reused,
        vocabularyId,
        termCount: result?.termCount || 0,
        elapsedMs: result?.elapsedMs || 0,
        steps: Array.isArray(result?.steps) ? result.steps : [],
        error: reused ? null : result?.error || null,
        cached: Boolean(vocabularyId),
        reused,
        warning: reused
          ? "本次热词同步失败，已复用同一词表的最近有效版本"
          : result?.warning || null,
      };
    } finally {
      if (hotwordsFile) fsSync.rmSync(hotwordsFile, { force: true });
    }
  });

  ipcMain.handle("meeting:begin-recording", async () => {
    if (!bridgeProcess) return { ok: false, reason: "no-bridge" };
    if (preparedBridge && !preparedBridge.activated) {
      return { ok: false, reason: "preparation-not-activated" };
    }
    try {
      bridgeProcess.stdin.write(
        `${JSON.stringify({ command: "begin_recording" })}\n`,
      );
      activeStartupRun?.mark("begin_command_sent");
      return { ok: true };
    } catch (error) {
      finalizeStartupRun("failed", { errorStage: "begin_command" });
      return { ok: false, reason: error.message || "write-failed" };
    }
  });

  const launchMeetingBridge = async (
    options = {},
    { prepared = false, preparationKey = null } = {},
  ) => {
    if (bridgeProcess) throw new Error("已有会议正在运行");
    if (enrollProcess) throw new Error("声纹录制正在进行，请先结束录制");
    const localAsrModel = options.asrProvider === "local"
      ? localAsrModels.requireReady(options.asrModel)
      : options.asrProvider ? null : undefined;
    activeStartupRun = new StartupRun({
      initialStage: prepared ? "preparation_started" : "click_received",
      metadata: {
        online: options.meetingMode === "online",
        documentCount: Array.isArray(options.documents) ? options.documents.length : 0,
        enrollSamples: options.voiceprint === false ? 0 : enrollSamplePaths().length,
        warmupElapsedMs: Number(options.warmupElapsedMs),
        packaged: app.isPackaged,
        meetingOrdinal: ++startupMeetingOrdinal,
        prepared,
      },
    });
    if (Number.isFinite(Number(options.warmupElapsedMs))) {
      activeStartupRun.mark("warmup_completed", {
        durationMs: Number(options.warmupElapsedMs),
      });
    }
    try {
    latestStrategyEvents = [];
    activeMeetingHotwordContext = null;
    sendMeetingEvent({ type: "strategy_reset" });
    const args = [bridgePath];
    if (prepared) args.push("--require-begin");
    if (Number.isInteger(options.device)) args.push("--device", String(options.device));
    if (options.meetingMode === "online") {
      args.push("--meeting-mode", "online");
    }
    if (["general", "sales", "requirements"].includes(options.scene)) {
      args.push("--scene", String(options.scene));
    }
    if (USER_ROLES.has(options.userRole)) {
      args.push("--user-role", options.userRole);
    }
    if (
      ["direct", "business", "challenger", "collaborative", "custom"].includes(
        options.responseTone,
      )
    ) {
      args.push("--response-tone", String(options.responseTone));
    }
    if (
      options.customTonePrompt &&
      typeof options.customTonePrompt === "string" &&
      options.customTonePrompt.trim()
    ) {
      args.push("--custom-tone-prompt", options.customTonePrompt.trim());
    }
    // 供应商/模型均可由 UI 切换（此前只能改 config.py）
    if (options.provider) args.push("--provider", String(options.provider));
    if (options.llmModel) args.push("--llm-model", String(options.llmModel));
    if (options.asrProvider) args.push("--asr-provider", String(options.asrProvider));
    if (options.asrModel) args.push("--asr-model", String(options.asrModel));
    // 识别语种：zh / en / zh_en。限制自动识语种串出日文等
    if (options.asrLang) args.push("--asr-lang", String(options.asrLang));
    // 设置页「建议触发」。⚠️ 这两项在 2026-07-27 之前只存在于界面，从没传下来过
    const silence = Number(options.silenceSeconds);
    if (Number.isFinite(silence) && silence > 0 && silence <= 15) {
      args.push("--silence-seconds", String(silence));
    }
    const count = Number(options.suggestionCount);
    if (Number.isInteger(count) && count >= 1 && count <= 5) {
      args.push("--suggestion-count", String(count));
    }

    // 实验性收音优化（高通滤波与动态增益）
    if (options.audioHpfEnabled) {
      args.push("--audio-hpf");
    }
    if (options.audioAgcEnabled) {
      args.push("--audio-agc");
    }

    // 方案 D1：本地声纹认「我」。默认读 userData/voiceprint/ 下的全部样本。
    // ⚠️ 这里加的每个参数，desktop_bridge.py 的 argparse 都必须声明，
    //    否则 exit(2)，界面表现为「会议一开就结束」（踩过，见 HANDOFF §7）。
    const persistedForVoiceprint = getPersistedStateSync();
    const voiceprintAllowed =
      options.voiceprint !== undefined
        ? Boolean(options.voiceprint)
        : persistedForVoiceprint?.voiceprintEnabled !== false;
    const enrollWavs = options.enrollWav
      ? [options.enrollWav]
      : voiceprintAllowed
        ? enrollSamplePaths()
        : [];
    const usable = enrollWavs.filter((p) => p && fsSync.existsSync(p));
    if (usable.length && options.meetingMode !== "online") {
      for (const p of usable) args.push("--enroll-wav", p);
      args.push("--voiceprint-cache-dir", voiceprintFeatureCacheDir());
      const th = Number(options.meThreshold);
      if (Number.isFinite(th) && th > 0 && th < 1) {
        args.push("--me-threshold", String(th));
      }
    }

    // 知识范围隔离：把本场选中的文档路径落到临时文件再传给桥接层。
    // 用文件而非命令行参数，避免文档较多时超出 Windows 命令行长度限制。
    // ⚠️ 必须显式传递（哪怕是空数组），否则 Python 侧会回退到全局 docs/ 目录，
    //    造成跨项目串用资料。
    // 录音落盘：按会议 ID 存到 userData/recordings 下，边录边写防崩溃丢失
    if (options.meetingId) {
      const recordingPaths = meetingRecordingPaths(options.meetingId);
      args.push("--audio-out", recordingPaths.mixed);
      if (options.meetingMode === "online") {
        args.push("--mic-audio-out", recordingPaths.mic);
        args.push("--system-audio-out", recordingPaths.system);
      }
    }

    if (Array.isArray(options.documents)) {
      const paths = options.documents
        .map((doc) => String(doc?.path || ""))
        .filter(Boolean);
      const scopeFile = path.join(
        os.tmpdir(),
        `meeting-scope-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`,
      );
      fsSync.writeFileSync(scopeFile, JSON.stringify(paths), "utf8");
      args.push("--docs-file", scopeFile);
      currentScopeFile = scopeFile;
    }

    // 专有名词：通用 + 本场项目，写临时文件交给桥接层同步阿里热词。
    // 空数组也显式传递，避免旧进程残留。若预热缓存命中则带上 vocabulary_id 跳过云端同步。
    try {
      const glossary = listGlossaryTermsForMeeting(
        meetingDatabasePath(),
        options.projectId || null,
      );
      const warmupContext = createWarmupContext(options, glossary);
      activeMeetingHotwordContext = warmupContext;
      const hotwordsFile = path.join(
        os.tmpdir(),
        `meeting-hotwords-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`,
      );
      fsSync.writeFileSync(
        hotwordsFile,
        JSON.stringify({
          terms: glossary.map((item) => ({
            text: item.term,
            weight: item.weight,
            scope: item.scope,
          })),
          projectId: options.projectId || null,
        }),
        "utf8",
      );
      args.push("--hotwords-file", hotwordsFile);
      currentHotwordsFile = hotwordsFile;
      const warmedVocabularyId = resolveWarmupVocabularyId(
        meetingWarmupCache,
        warmupContext,
      );
      const persistentFallback = warmedVocabularyId
        ? null
        : resolvePersistentHotwordVocabularyId(warmupContext, true);
      const vocabularyId =
        warmedVocabularyId || persistentFallback?.vocabularyId || null;
      if (vocabularyId) {
        args.push("--vocabulary-id", vocabularyId);
        sendMeetingEvent({
          type: "diagnostic",
          message: persistentFallback
            ? "会前同步失败，复用最近有效的专有名词词表"
            : "使用会前预同步的专有名词词表",
        });
      }
    } catch (error) {
      sendMeetingEvent({
        type: "diagnostic",
        message: `专有名词加载失败，将不带热词开会：${error.message || error}`,
      });
    }

    bridgeBuffer = "";
    bridgeStderr = "";
    bridgeReportedFatalError = false;
    bridgeReportedEnded = false;
    activeMeetingRecordId = prepared
      ? null
      : options.meetingId
        ? String(options.meetingId)
        : null;
    if (activeMeetingRecordId) pendingMeetingHotwords.delete(activeMeetingRecordId);
    if (activeMeetingRecordId) pendingMeetingAudio.delete(activeMeetingRecordId);
    if (activeMeetingRecordId) pendingMeetingErrors.delete(activeMeetingRecordId);
    bridgeProcess = spawn(pythonPath, args, {
      cwd: pocRoot,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: pythonProcessEnv(),
    });
    bridgeProcess.localAsrModel = localAsrModel;
    if (prepared) {
      preparedBridge = {
        key: String(preparationKey || ""),
        meetingId: options.meetingId ? String(options.meetingId) : null,
        ready: false,
        activated: false,
        events: [],
        idleTimer: null,
      };
      preparedBridge.idleTimer = setTimeout(() => {
        if (preparedBridge && !preparedBridge.activated) {
          void discardPreparedBridge();
        }
      }, PREPARED_BRIDGE_IDLE_MS);
      preparedBridge.idleTimer.unref?.();
    }
    activeStartupRun.mark("spawn");
    bridgeProcess.stdout.on("data", consumeBridgeOutput);
    bridgeProcess.stderr.on("data", (chunk) => {
      const message = chunk.toString("utf8");
      bridgeStderr += message;
      sendMeetingEvent({ type: "diagnostic", message: message.trim() });
    });
    bridgeProcess.on("error", (error) => {
      bridgeReportedFatalError = true;
      finalizeStartupRun("failed", { errorStage: "spawn" });
      const message = safePersistedErrorMessage(error.message);
      persistBridgeError({ type: "error", stage: "bridge", message });
      sendMeetingEvent({
        type: "error",
        stage: "bridge",
        message: error.message,
        fatal: true,
        preparation: Boolean(preparedBridge && !preparedBridge.activated),
        preparationKey: preparedBridge?.key,
      });
      try {
        recoverExpectedMeetingAudio(activeMeetingRecordId);
      } catch (recoveryError) {
        sendMeetingEvent({
          type: "diagnostic",
          message: `录音档案关联失败：${recoveryError.message || recoveryError}`,
        });
      }
      // 保留 bridgeProcess 引用直到 close；否则 error 与 close 之间若收到新的
      // start 请求，旧 close 会误把新会议的 activeMeetingRecordId 清掉。
    });
    bridgeProcess.on("close", (code) => {
      const closingPreparation = preparedBridge;
      if (closingPreparation?.idleTimer) clearTimeout(closingPreparation.idleTimer);
      const closingMeetingRecordId = activeMeetingRecordId;
      if (activeStartupRun) {
        finalizeStartupRun(code === 0 ? "completed" : "failed", {
          errorStage: code === 0 ? undefined : "bridge_closed",
        });
      }
      try {
        // recording_file 可能早于渲染层首次建档，ended 也可能因窗口刷新而无人消费。
        // 进程退出时用确定性的文件名再补一次，保证 WAV 与会议档案最终一致。
        recoverExpectedMeetingAudio(closingMeetingRecordId);
      } catch (error) {
        sendMeetingEvent({
          type: "diagnostic",
          message: `录音档案关联失败：${error.message || error}`,
        });
      }
      // stderr 是整场会议累加的多行串：必须先按行拆分、逐行过滤良性关闭告警。
      // 只有全部行都是良性、且会议确实已结束（或处于待激活的准备态）时，
      // 非零退出码才豁免；夹带任何未知行（如 Traceback）都必须如实上报崩溃。
      const rawStderrLines = bridgeStderr
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const meaningfulStderrLines = rawStderrLines.filter(
        (line) => !isBenignAsrShutdownLine("bridge", line),
      );
      const benignShutdownStderr =
        rawStderrLines.length > 0 &&
        meaningfulStderrLines.length === 0 &&
        (bridgeReportedEnded ||
          Boolean(closingPreparation && !closingPreparation.activated));
      if (
        code !== 0 &&
        !bridgeReportedFatalError &&
        !bridgeReportedEnded &&
        !benignShutdownStderr
      ) {
        bridgeReportedFatalError = true;
        const message =
          meaningfulStderrLines.at(-1) || `本地服务异常退出（错误码 ${code}）`;
        persistBridgeError({ type: "error", stage: "bridge", message });
        sendMeetingEvent({
          type: "error",
          stage: "bridge",
          message,
          fatal: true,
          preparation: Boolean(closingPreparation && !closingPreparation.activated),
          preparationKey: closingPreparation?.key,
        });
      }
      if (
        closingMeetingRecordId &&
        !bridgeReportedFatalError &&
        (code === 0 || bridgeReportedEnded || benignShutdownStderr)
      ) {
        try {
          markMeetingCompleted(meetingDatabasePath(), closingMeetingRecordId, Date.now());
        } catch (error) {
          sendMeetingEvent({
            type: "diagnostic",
            message: `会议状态自动归档失败：${error.message || error}`,
          });
        }
      }
      sendMeetingEvent({
        type: "bridge_closed",
        code,
        preparation: Boolean(closingPreparation && !closingPreparation.activated),
        preparationKey: closingPreparation?.key,
      });
      bridgeProcess = undefined;
      preparedBridge = null;
      activeMeetingRecordId = null;
      activeMeetingHotwordContext = null;
      bridgeStderr = "";
      if (currentScopeFile) {
        fsSync.rmSync(currentScopeFile, { force: true });
        currentScopeFile = undefined;
      }
      if (currentHotwordsFile) {
        fsSync.rmSync(currentHotwordsFile, { force: true });
        currentHotwordsFile = undefined;
      }
      const waiters = bridgeCloseWaiters;
      bridgeCloseWaiters = [];
      for (const resolve of waiters) resolve(true);
    });
    return { ok: true };
    } catch (error) {
      finalizeStartupRun("failed", { errorStage: "main_prepare" });
      throw error;
    }
  };

  // A click may arrive while the standby child is still being spawned.
  let lifecycle = Promise.resolve();
  const serializeBridge = (handler) => (...args) => {
    const result = lifecycle.then(() => handler(...args));
    lifecycle = result.catch(() => {});
    return result;
  };

  ipcMain.handle("meeting:prepare", serializeBridge(async (_event, options = {}) => {
    const preparationKey = String(options.preparationKey || "");
    if (!preparationKey || !options.meetingId) {
      return { ok: false, reason: "invalid-preparation" };
    }
    if (bridgeProcess) {
      if (
        preparedBridge &&
        !preparedBridge.activated &&
        preparedBridge.key === preparationKey
      ) {
        return { ok: true, reused: true, ready: preparedBridge.ready };
      }
      if (preparedBridge && !preparedBridge.activated) {
        await discardPreparedBridge();
      } else {
        return { ok: false, reason: "meeting-active" };
      }
    }
    const result = await launchMeetingBridge(options, {
      prepared: true,
      preparationKey,
    });
    return { ...result, reused: false, ready: false };
  }));

  ipcMain.handle("meeting:discard-preparation", serializeBridge(async (_event, preparationKey) => {
    if (
      !preparedBridge ||
      preparedBridge.activated ||
      (preparationKey && preparedBridge.key !== String(preparationKey))
    ) {
      return { ok: true, discarded: false };
    }
    const closed = await discardPreparedBridge();
    return { ok: closed, discarded: true };
  }));

  ipcMain.handle("meeting:start", serializeBridge(async (_event, options = {}) => {
    const preparationKey = String(options.preparationKey || "");
    if (bridgeProcess && preparedBridge && !preparedBridge.activated) {
      if (preparedBridge.key !== preparationKey) {
        await discardPreparedBridge();
      } else {
        preparedBridge.activated = true;
        if (preparedBridge.idleTimer) clearTimeout(preparedBridge.idleTimer);
        activeMeetingRecordId = options.meetingId ? String(options.meetingId) : null;
        activeStartupRun?.mark("click_received");
        latestStrategyEvents = [];
        sendMeetingEvent({ type: "strategy_reset" });
        const replay = preparedBridge.events.slice();
        for (const event of replay) {
          persistBridgeAudio(event);
          persistBridgeHotwords(event);
          persistBridgeError(event);
          sendMeetingEvent({ ...event, replayed: true });
        }
        bridgeProcess.stdin.write(JSON.stringify({ command: "begin_recording" }) + "\n");
        return { ok: true, reused: true, ready: preparedBridge.ready };
      }
    }
    const result = await launchMeetingBridge(options);
    if (result.ok) bridgeProcess.stdin.write(JSON.stringify({ command: "begin_recording" }) + "\n");
    return result;
  }));

  ipcMain.handle("meeting:stop", async () => {
    // ⚠️ 必须如实回报"没有在跑的会议"。此前无论如何都返回 ok，渲染进程便
    //    以为停止指令已发出、坐等永远不会到来的 ended 事件 —— 应用重启后
    //    遗留的"进行中"会议因此根本停不掉。返回 false 让渲染进程改走本地收尾。
    if (!bridgeProcess) return { ok: false, reason: "no-bridge" };
    bridgeProcess.stdin.write(`${JSON.stringify({ command: "stop" })}\n`);
    return { ok: true };
  });

  ipcMain.handle("meeting:set-controls", async (_event, controls = {}) => {
    if (!bridgeProcess) throw new Error("会议尚未开始");
    bridgeProcess.stdin.write(
      `${JSON.stringify({
        command: "set_controls",
        recordingPaused: controls.recordingPaused,
        suggestionsPaused: controls.suggestionsPaused,
      })}\n`,
    );
    return { ok: true };
  });

  ipcMain.handle("meeting:ask", async (_event, question) => {
    if (!bridgeProcess) throw new Error("会议尚未开始");
    bridgeProcess.stdin.write(`${JSON.stringify({ command: "ask", question })}\n`);
    return { ok: true };
  });

  // 手动索取一批建议。自动建议受冷却/增量闸门限制（防刷屏），用户明确
  // 要的时候不该被那些闸门挡住，因此走独立命令绕过。
  ipcMain.handle("meeting:suggest-now", async (_event, mode) => {
    const res = triggerSuggestNow(mode);
    if (!res.ok) throw new Error(res.reason || "会议尚未开始");
    return { ok: true };
  });

  ipcMain.handle("meeting:set-tone", async (_event, tone, customTonePrompt) => {
    if (!bridgeProcess?.stdin?.writable) return { ok: false };
    const normalized = String(tone || "").trim();
    if (!["direct", "business", "challenger", "collaborative", "custom"].includes(normalized)) {
      return { ok: false };
    }
    bridgeProcess.stdin.write(
      `${JSON.stringify({ command: "set_tone", tone: normalized, customTonePrompt: customTonePrompt ?? undefined })}
`,
    );
    return { ok: true };
  });

  ipcMain.handle("meeting:adopt-suggestion", async (_event, payload = {}) => {
    if (!bridgeProcess?.stdin?.writable) return { ok: false };
    bridgeProcess.stdin.write(
      `${JSON.stringify({
        command: "adopt_suggestion",
        batchId: String(payload.batchId || ""),
        position: Number.isInteger(payload.position) ? payload.position : undefined,
        intent: String(payload.intent || ""),
        script: String(payload.script || ""),
      })}
`,
    );
    return { ok: true };
  });

  ipcMain.handle("meeting:rewrite-suggestion", async (_event, payload = {}) => {
    if (!bridgeProcess?.stdin?.writable) throw new Error("会议尚未开始");
    bridgeProcess.stdin.write(
      `${JSON.stringify({
        command: "rewrite_suggestion",
        batchId: String(payload.batchId || ""),
        position: Number(payload.position || 0),
        script: String(payload.script || ""),
        intent: String(payload.intent || ""),
        mode: String(payload.mode || "shorter"),
        level: String(payload.level || "advisory"),
        hits: Array.isArray(payload.hits) ? payload.hits : [],
        references: Array.isArray(payload.references) ? payload.references : [],
        evidence: Array.isArray(payload.evidence) ? payload.evidence : [],
      })}
`,
    );
    return { ok: true };
  });

  // 会中认领"我是几号"。角色编号要等真正开口才出现，无法会前指定。
  ipcMain.handle("meeting:set-me", async (_event, speakerId) => {
    if (!bridgeProcess) return { ok: false };
    bridgeProcess.stdin.write(
      `${JSON.stringify({ command: "set_me", speakerId })}\n`,
    );
    return { ok: true };
  });

  ipcMain.handle("meeting:correct-live-speaker", async (_event, meetingId, utteranceIds, isMe) => {
    if (
      !bridgeProcess?.stdin.writable || !meetingId || meetingId !== activeMeetingRecordId ||
      typeof isMe !== "boolean" || !Array.isArray(utteranceIds) ||
      !utteranceIds.length || !utteranceIds.every((id) => typeof id === "string" && /^live-\d+$/.test(id))
    ) return { ok: false };
    bridgeProcess.stdin.write(
      `${JSON.stringify({ command: "correct_live_speaker", utteranceIds, isMe })}\n`,
    );
    return { ok: true };
  });

  // ── 声纹注册（方案 D1）────────────────────────────────
  ipcMain.handle("voiceprint:status", async () => {
    const paths = enrollSamplePaths();
    if (!paths.length) {
      return { ok: false, path: defaultEnrollWavPath(), seconds: 0, bytes: 0, samples: [] };
    }
    try {
      const samples = paths.map((p, i) => ({
        index: i + 1,
        path: p,
        seconds: wavSeconds(p),
        bytes: fsSync.statSync(p).size,
        mtime: fsSync.statSync(p).mtimeMs,
      }));
      const totalSeconds =
        Math.round(samples.reduce((a, s) => a + s.seconds, 0) * 10) / 10;
      return {
        ok: true,
        path: paths[0],
        samples,
        sampleCount: samples.length,
        totalSeconds,
        // 旧字段：保持为「全部样本合计」，这样徽标不用改也显示总时长
        seconds: totalSeconds,
        bytes: samples.reduce((a, s) => a + s.bytes, 0),
        mtime: samples[samples.length - 1].mtime,
      };
    } catch (error) {
      return {
        ok: false,
        path: paths[0],
        samples: [],
        message: String(error.message || error),
      };
    }
  });

  ipcMain.handle("voiceprint:enroll", serializeBridge(async (_event, options = {}) => {
    const clip = options.clip;
    const liveChild = clip && activeMeetingRecordId && clip.meetingId === activeMeetingRecordId ? bridgeProcess : null;
    let input;
    if (clip) {
      const { meetingId, startMs, endMs } = clip;
      const record = loadMeetingRecord(meetingDatabasePath(), meetingId);
      input = meetingRecordingPaths(meetingId).mixed;
      if (!record?.audioPath || path.resolve(record.audioPath) !== path.resolve(input) ||
          record.meetingMode === "online" || !Number.isFinite(startMs) || !Number.isFinite(endMs) ||
          startMs < 0 || endMs - startMs < 3000 || endMs - startMs > 15000 || options.append === false)
        throw new Error("请选择至少 3 秒、有准确时间的线下原话");
      await discardPreparedBridge();
    }
    if (bridgeProcess && !liveChild) throw new Error("请先结束当前会议再录制声纹");
    if (deviceTestProcess) throw new Error("请先结束麦克风测试");
    if (enrollProcess) throw new Error("声纹录制正在进行，请勿重复录制");
    fsSync.mkdirSync(voiceprintDir(), { recursive: true });
    // append=true 追加一段样本；否则清空重来（旧行为）。
    // 默认改为追加：用户反馈"重复录制会删掉之前的"是反直觉的。
    if (options.append === false) {
      for (const p of enrollSamplePaths()) fsSync.rmSync(p, { force: true });
    }
    const outPath = options.append === false
      ? defaultEnrollWavPath()
      : nextEnrollSamplePath();
    const seconds = Math.min(60, Math.max(10, Number(options.seconds) || 20));
    const args = [enrollVoicePath, "--out", outPath, "--seconds", String(seconds)];
    if (clip) args.push("--clip", input, "--start-ms", String(clip.startMs), "--end-ms", String(clip.endMs));
    if (Number.isInteger(options.device)) {
      args.push("--device", String(options.device));
    }
    enrollCancelRequested = false;
    enrollActiveOutPath = outPath;
    return await new Promise((resolve, reject) => {
      // 声纹录制是纯本地离线任务，不注入云端密钥。
      enrollProcess = trackBackgroundChild(
        spawn(pythonPath, args, {
          cwd: pocRoot,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: pythonProcessEnv({ includeSecrets: false }),
        }),
        { confirmOnQuit: true },
      );
      const child = enrollProcess;
      let stdout = "";
      let lineBuf = "";
      let stderr = "";
      const emitEnrollLine = (line) => {
        if (!line.trim()) return;
        try {
          const evt = JSON.parse(line);
          const { type: enrollEvent, ...rest } = evt;
          sendMeetingEvent({
            ...rest,
            event: enrollEvent || "status",
            type: "voiceprint_enroll",
          });
        } catch (_) {
          /* ignore non-json */
        }
      };
      child.stdout.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        stdout += text;
        lineBuf += text;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() || "";
        for (const line of lines) emitEnrollLine(line);
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (error) => {
        enrollProcess = undefined;
        enrollActiveOutPath = null;
        enrollCancelRequested = false;
        reject(error);
      });
      child.on("close", (code) => {
        if (lineBuf.trim()) emitEnrollLine(lineBuf);
        const wasCancelled = enrollCancelRequested;
        enrollProcess = undefined;
        enrollActiveOutPath = null;
        enrollCancelRequested = false;
        if (wasCancelled) {
          fsSync.rmSync(outPath, { force: true });
          sendMeetingEvent({
            type: "voiceprint_enroll",
            event: "enroll_status",
            status: "error",
            message: "已取消声纹录制",
          });
          reject(new Error("已取消声纹录制"));
          return;
        }
        if (code === 0) {
          if (liveChild && bridgeProcess === liveChild && activeMeetingRecordId === clip.meetingId &&
              liveChild.stdin.writable && !liveChild.killed) {
            liveChild.stdin.write(JSON.stringify({ command: "reload_voiceprint", samples: enrollSamplePaths() }) + "\n");
          }
          resolve({ ok: true, path: outPath });
        } else {
          if (clip) {
            reject(new Error("这段声音不足以注册，请换一段清晰、连续的独白"));
            return;
          }
          reject(
            new Error(
              stderr.trim() ||
                stdout.trim() ||
                `声纹录制失败（退出码 ${code}）`,
            ),
          );
        }
      });
    });
  }));

  ipcMain.handle("voiceprint:cancel", async () => {
    if (!enrollProcess) return { ok: false, reason: "not-enrolling" };
    enrollCancelRequested = true;
    try {
      enrollProcess.kill();
    } catch {
      /* already closed */
    }
    if (enrollActiveOutPath) {
      fsSync.rmSync(enrollActiveOutPath, { force: true });
    }
    return { ok: true };
  });

  ipcMain.handle("voiceprint:clear", async () => {
    try {
      for (const p of enrollSamplePaths()) fsSync.rmSync(p, { force: true });
      fsSync.rmSync(voiceprintFeatureCacheDir(), { recursive: true, force: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, message: String(error.message || error) };
    }
  });

  // 删掉最后一段样本：某次录砸了（音量低/被打断）不必全部重来
  ipcMain.handle("voiceprint:remove-last", async () => {
    try {
      const paths = enrollSamplePaths();
      if (!paths.length) return { ok: false, message: "没有可删除的样本" };
      fsSync.rmSync(paths[paths.length - 1], { force: true });
      fsSync.rmSync(voiceprintFeatureCacheDir(), { recursive: true, force: true });
      return { ok: true, remaining: enrollSamplePaths().length };
    } catch (error) {
      return { ok: false, message: String(error.message || error) };
    }
  });

  // ── 服务诊断与测速（SET-1 / SET-5 / SET-7）──────────
  function runServiceCheck(flags, timeoutMs, localAsrModel = null) {
    const argv = Array.isArray(flags) ? flags : [flags];
    return new Promise((resolve, reject) => {
      const child = trackBackgroundChild(
        spawn(pythonPath, [serviceCheckPath, ...argv], {
          cwd: pocRoot,
          windowsHide: true,
          env: pythonProcessEnv({ includeSecrets: !localAsrModel }),
        }),
      );
      child.localAsrModel = localAsrModel;
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("服务检测超时"));
      }, timeoutMs);
      child.stdout.on("data", (chunk) => (stdout += chunk.toString("utf8")));
      child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")));
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", () => {
        clearTimeout(timer);
        const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
        if (!line) {
          return reject(new Error(stderr.trim().slice(-300) || "检测未返回结果"));
        }
        try {
          resolve(JSON.parse(line));
        } catch {
          reject(new Error("检测结果解析失败"));
        }
      });
    });
  }

  ipcMain.handle("services:status", async (_event, opts = {}) => {
    const argv = ["--status"];
    if (opts.provider) argv.push("--provider", String(opts.provider));
    if (opts.asrProvider) argv.push("--asr-provider", String(opts.asrProvider));
    if (opts.asrModel) argv.push("--asr-model", String(opts.asrModel));
    return runServiceCheck(argv, 30_000);
  });

  ipcMain.handle("services:test-llm", async (_event, options) => {
    const argv = ["--test-llm"];
    const provider = typeof options === "string" ? options : options?.provider;
    const model = typeof options === "object" ? options?.model : undefined;
    const scene = typeof options === "object" ? options?.scene : undefined;
    if (provider) argv.push("--provider", String(provider));
    if (model) argv.push("--llm-model", String(model));
    if (scene) argv.push("--scene", String(scene));
    return runServiceCheck(argv, 20_000);
  });

  // 探测某供应商可用的模型名
  ipcMain.handle("services:probe-llm", async (_event, provider) => {
    const argv = ["--probe-llm"];
    if (provider) argv.push("--provider", String(provider));
    return runServiceCheck(argv, 120_000);
  });

  // 测某 ASR 供应商连通性（可带识别语种与模型）
  ipcMain.handle("services:test-asr", async (_event, opts) => {
    const argv = ["--test-asr"];
    // 兼容旧调用：直接传字符串 provider
    const asrProvider =
      typeof opts === "string" ? opts : opts?.asrProvider || opts?.provider;
    const asrLang = typeof opts === "string" ? undefined : opts?.asrLang;
    const asrModel = typeof opts === "string" ? undefined : opts?.asrModel;
    if (asrProvider) argv.push("--asr-provider", String(asrProvider));
    if (asrModel) argv.push("--asr-model", String(asrModel));
    if (asrLang) argv.push("--asr-lang", String(asrLang));
    const localAsrModel = asrProvider === "local" ? localAsrModels.requireReady(asrModel) : null;
    return runServiceCheck(argv, 40_000, localAsrModel);
  });

  ipcMain.handle("services:local-asr-models", () => localAsrModels.list());
  ipcMain.handle("services:install-local-asr-model", (_event, id) => localAsrModels.install(id));
  ipcMain.handle("services:cancel-local-asr-model", (_event, id) => localAsrModels.cancelDownload(id));
  ipcMain.handle("services:uninstall-local-asr-model", (_event, id) => localAsrModels.uninstall(id));

  // 测速：默认当前供应商；opts.all=true 时对比全部已配置家
  ipcMain.handle("services:bench", async (_event, opts = {}) => {
    const argv = ["--bench", "--scene", opts.scene || "general", "--bench-tone", opts.tone || "direct"];
    if (opts && opts.all) {
      argv.push("--bench-all");
    } else {
      if (opts?.provider) argv.push("--provider", String(opts.provider));
      if (opts?.model) argv.push("--llm-model", String(opts.model));
    }
    // 全量对比要跑多家，给足超时；单家短一些
    return runServiceCheck(argv, opts?.all ? 1_500_000 : 130_000);
  });

  // ── 项目 ──────────────────────────────────────────
  ipcMain.handle("projects:list", async () =>
    listProjects(meetingDatabasePath()));

  ipcMain.handle("projects:save", async (_event, project) =>
    saveProject(meetingDatabasePath(), project));

  ipcMain.handle("projects:delete", async (_event, id) =>
    deleteProject(meetingDatabasePath(), id));

  // ── 专有名词 / ASR 热词 ────────────────────────────
  ipcMain.handle("glossary:list", async (_event, scope) =>
    listGlossaryTerms(meetingDatabasePath(), scope));

  ipcMain.handle("glossary:save", async (_event, term) =>
    saveGlossaryTerm(meetingDatabasePath(), term || {}));

  ipcMain.handle("glossary:delete", async (_event, id) =>
    deleteGlossaryTerm(meetingDatabasePath(), id));

  ipcMain.handle("glossary:for-meeting", async (_event, projectId) =>
    listGlossaryTermsForMeeting(meetingDatabasePath(), projectId || null));

  // ── 知识文档（路径引用）────────────────────────────
  ipcMain.handle("documents:list", async (_event, projectId) =>
    listDocuments(
      meetingDatabasePath(),
      projectId === undefined ? undefined : projectId || null,
    ));

  let lastDocumentPickDirectory = "";

  const MAX_DOCUMENT_SCAN_DEPTH = 8;
  const MAX_DISCOVERED_DOCUMENTS = 250;

  async function scanPathsForDocuments(inputPaths) {
    const supportedExts = new Set([".md", ".txt", ".docx", ".pdf"]);
    const ignoredDirNames = new Set([
      "node_modules",
      ".git",
      ".svn",
      ".vscode",
      ".idea",
      "__pycache__",
      ".next",
      "dist",
      "build",
    ]);
    const discovered = [];

    async function walk(targetPath, depth) {
      if (discovered.length >= MAX_DISCOVERED_DOCUMENTS) return;
      try {
        // lstat：符号链接本身不穿透，防止把用户指向系统目录的软链当普通目录递归。
        const stat = await fs.lstat(targetPath);
        if (stat.isSymbolicLink()) return;
        if (stat.isDirectory()) {
          if (depth >= MAX_DOCUMENT_SCAN_DEPTH) return;
          const baseName = path.basename(targetPath);
          if (ignoredDirNames.has(baseName) || baseName.startsWith(".")) {
            return;
          }
          const entries = await fs.readdir(targetPath);
          for (const entry of entries) {
            if (discovered.length >= MAX_DISCOVERED_DOCUMENTS) break;
            await walk(path.join(targetPath, entry), depth + 1);
          }
        } else if (stat.isFile()) {
          const ext = path.extname(targetPath).toLowerCase();
          const lowerName = path.basename(targetPath).toLowerCase();
          // 递归扫描文件夹时跳过常见第三方依赖许可证说明，避免无用大文本挤占全文直通预算
          if (
            depth > 0 &&
            (lowerName === "license.md" ||
              lowerName === "license.txt" ||
              lowerName === "notice.txt")
          ) {
            return;
          }
          if (supportedExts.has(ext)) {
            discovered.push(targetPath);
          }
        }
      } catch {
        // 忽略无权限或已移动的异常路径
      }
    }

    for (const rawPath of inputPaths || []) {
      if (!rawPath) continue;
      await walk(String(rawPath), 0);
    }
    return discovered;
  }

  async function processAndAddDocuments(scope, rawPaths) {
    const discoveredPaths = await scanPathsForDocuments(rawPaths);
    if (!discoveredPaths.length) {
      return {
        added: 0,
        discoveredCount: 0,
        documents:
          scope === undefined
            ? listLibraryDocuments(meetingDatabasePath())
            : listDocuments(meetingDatabasePath(), scope),
        errors: [],
      };
    }

    // 记忆最近使用目录
    const firstValid = discoveredPaths[0] || rawPaths[0];
    if (firstValid) {
      try {
        const stat = await fs.stat(firstValid);
        lastDocumentPickDirectory = stat.isDirectory()
          ? firstValid
          : path.dirname(firstValid);
      } catch {
        // ignore
      }
    }

    // 并发池（最多 4）替代无上限 Promise.all：几百个文档同时 spawn Python
    // 会瞬间打满 CPU/内存，也会让超时与进度都失控。
    const checked = new Array(discoveredPaths.length);
    let poolCursor = 0;
    const workerCount = Math.min(4, discoveredPaths.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (poolCursor < discoveredPaths.length) {
          const index = poolCursor++;
          const filePath = discoveredPaths[index];
          try {
            const parsed = await extractDocument(filePath, 1);
            checked[index] = parsed.ok
              ? { path: filePath, error: null }
              : { path: filePath, error: parsed.message || "无法解析" };
          } catch (error) {
            checked[index] = { path: filePath, error: error.message || String(error) };
          }
        }
      }),
    );
    const validPaths = checked
      .filter((item) => !item.error)
      .map((item) => item.path);
    const response = addDocuments(meetingDatabasePath(), scope, validPaths);
    return {
      ...response,
      discoveredCount: discoveredPaths.length,
      errors: checked
        .filter((item) => item.error)
        .map((item) => ({
          name: path.basename(item.path),
          message: item.error,
        })),
    };
  }

  ipcMain.handle("documents:pick", async (_event, projectId) => {
    // 只登记路径、不拷贝文件：用户在自己编辑器改完即刻生效。
    // projectId 省略（知识库页）→ 导入到全局库；给了则同时关联到该项目。
    const scope = projectId || undefined;
    const defaultPath =
      lastDocumentPickDirectory && (await pathExists(lastDocumentPickDirectory))
        ? lastDocumentPickDirectory
        : app.getPath("documents");
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择知识文档（支持多选）",
      defaultPath,
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "知识文档", extensions: ["md", "txt", "docx", "pdf"] },
      ],
    });
    if (result.canceled || !result.filePaths.length) {
      return {
        added: 0,
        documents:
          scope === undefined
            ? listLibraryDocuments(meetingDatabasePath())
            : listDocuments(meetingDatabasePath(), scope),
      };
    }
    return await processAndAddDocuments(scope, result.filePaths);
  });

  ipcMain.handle("documents:pick-folder", async (_event, projectId) => {
    const scope = projectId || undefined;
    const defaultPath =
      lastDocumentPickDirectory && (await pathExists(lastDocumentPickDirectory))
        ? lastDocumentPickDirectory
        : app.getPath("documents");
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择包含知识文档的文件夹（将递归扫描并导入所有文档）",
      defaultPath,
      properties: ["openDirectory", "multiSelections"],
    });
    if (result.canceled || !result.filePaths.length) {
      return {
        added: 0,
        documents:
          scope === undefined
            ? listLibraryDocuments(meetingDatabasePath())
            : listDocuments(meetingDatabasePath(), scope),
      };
    }
    return await processAndAddDocuments(scope, result.filePaths);
  });

  ipcMain.handle("documents:add-paths", async (_event, filePaths, projectId) => {
    const scope = projectId || undefined;
    return await processAndAddDocuments(scope, filePaths);
  });

  ipcMain.handle("documents:remove", async (_event, id) =>
    removeDocument(meetingDatabasePath(), id));

  ipcMain.handle("documents:clear-missing", async () =>
    removeMissingDocuments(meetingDatabasePath()));

  ipcMain.handle("documents:rename", async (_event, id, name) =>
    renameDocument(meetingDatabasePath(), id, name));

  // 项目↔文档 关联（可用资料维护）
  ipcMain.handle("projects:documents:get", async (_event, projectId) =>
    getProjectDocumentIds(meetingDatabasePath(), projectId));

  ipcMain.handle("projects:documents:set", async (_event, projectId, docIds) =>
    setProjectDocuments(meetingDatabasePath(), projectId, docIds));

  // 只返回按会议 ID 受限的流式协议 URL；协议层支持 Range，不经 IPC 搬运整段 Base64。
  ipcMain.handle("records:audio", async (_event, id) => {
    const record = loadMeetingRecord(meetingDatabasePath(), id);
    if (!record?.audioPath) return { ok: false, message: "本场会议没有录音" };
    const recordingsRoot = path.resolve(app.getPath("userData"), "recordings");
    const resolved = path.resolve(String(record.audioPath));
    const relative = path.relative(recordingsRoot, resolved);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      return { ok: false, message: "录音路径不在应用目录内" };
    }
    if (!fsSync.existsSync(resolved)) return { ok: false, message: "录音文件已丢失" };
    return {
      ok: true,
      audioUrl: `meeting-audio://record/${encodeURIComponent(String(id))}`,
      seconds: record.audioSeconds,
    };
  });


  ipcMain.handle("records:minutes:generate", async (_event, meetingId, opts = {}) => {
    // 版本切换和人工改派通过 records:save 排队写入；纪要必须等它们落库后再读，
    // 否则用户刚切到“会后分离”就点生成，可能仍拿到上一个版本。
    await recordWriteQueue.catch(() => undefined);
    const record = loadMeetingRecord(meetingDatabasePath(), meetingId);
    if (!record) return { ok: false, message: "找不到会议" };
    if (!(record.transcript || []).some((item) => item.isFinal)) {
      return { ok: false, message: "本场没有可用于生成纪要的最终转写" };
    }
    const tmpDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "mc-minutes-"));
    const inputFile = path.join(tmpDir, "input.json");
    const outFile = path.join(tmpDir, "result.json");
    try {
      fsSync.writeFileSync(
        inputFile,
        JSON.stringify({
          title: record.title,
          startedAt: record.startedAt,
          scene: record.scene || "general",
          transcript: record.transcript || [],
          notesMarkdown: record.notesMarkdown || "",
        }),
        "utf8",
      );
      const args = [
        generateMinutesPath,
        "--input",
        inputFile,
        "--out",
        outFile,
      ];
      const requestedProvider = sanitizeRuntimeConfigValue(opts.provider);
      const requestedModel = sanitizeRuntimeConfigValue(opts.model);
      if (requestedProvider) args.push("--provider", requestedProvider);
      if (requestedModel) args.push("--model", requestedModel);
      const result = await new Promise((resolve) => {
        const child = trackBackgroundChild(
          spawn(pythonPath, args, {
            cwd: pocRoot,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
            env: pythonProcessEnv(),
          }),
          { confirmOnQuit: true },
        );
        let stdout = "";
        let stderr = "";
        let settled = false;
        // 纪要生成受 5 分钟硬超时保护：卡死的 LLM 子进程不能一直占着设置页。
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { child.kill(); } catch { /* already gone */ }
          resolve({ code: -1, payload: null, stderr: "纪要生成超时（5 分钟）" });
        }, 5 * 60 * 1000);
        child.stdout.on("data", (chunk) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString("utf8");
        });
        child.on("close", (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          let payload = null;
          try {
            if (fsSync.existsSync(outFile)) {
              payload = JSON.parse(fsSync.readFileSync(outFile, "utf8"));
            } else {
              payload = JSON.parse(
                stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) || "{}",
              );
            }
          } catch {
            payload = null;
          }
          resolve({ code, payload, stderr });
        });
        child.on("error", (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ code: -1, payload: null, stderr: String(error.message || error) });
        });
      });
      if (!result.payload?.ok || !result.payload.content) {
        const diagnostic =
          result.payload?.diagnostic &&
          typeof result.payload.diagnostic === "object"
            ? result.payload.diagnostic
            : {};
        const message =
          result.payload?.error ||
          result.stderr.trim() ||
          `纪要生成失败（退出码 ${result.code}）`;
        let failedRecord;
        try {
          const errProvider =
            sanitizeRuntimeConfigValue(diagnostic.provider) ||
            requestedProvider ||
            sanitizeRuntimeConfigValue(record.runtimeConfig?.provider) ||
            undefined;
          const errModel =
            sanitizeRuntimeConfigValue(diagnostic.model) ||
            requestedModel ||
            sanitizeRuntimeConfigValue(record.runtimeConfig?.model) ||
            undefined;
          attachMeetingError(meetingDatabasePath(), meetingId, {
            ...diagnostic,
            stage: diagnostic.stage || "minutes",
            ...(errProvider ? { provider: errProvider } : {}),
            ...(errModel ? { model: errModel } : {}),
            message: safePersistedErrorMessage(message),
            at: Date.now(),
          });
          failedRecord = loadMeetingRecord(meetingDatabasePath(), meetingId);
        } catch (_) {
          /* 纪要失败本身不能被诊断落库失败遮住。 */
        }
        return {
          ok: false,
          message,
          diagnostic,
          ...(failedRecord ? { record: failedRecord } : {}),
        };
      }
      const databasePath = meetingDatabasePath();
      const latestRecord = loadMeetingRecord(databasePath, meetingId) || record;
      const updated = {
        ...latestRecord,
        minutes: {
          content: String(result.payload.content),
          generatedAt: Date.now(),
          sourceVersion:
            record.transcriptVersion === "offline" ? "offline" : "realtime",
          notesUpdatedAt: record.notesUpdatedAt || 0,
        },
      };
      // 与 records:save / saveMeetingDelta 共用同一写队列，避免并发整存覆盖。
      recordWriteQueue = recordWriteQueue
        .catch(() => undefined)
        .then(() => saveMeetingRecord(databasePath, updated));
      await recordWriteQueue;
      // 成功生成纪要后清掉本次纪要链路留下的旧超时诊断；其它阶段的
      // ASR/录音错误仍保留，避免“有内容但页面一直显示旧失败”。
      clearMeetingError(databasePath, meetingId, ["minutes", "facts", "final"]);
      const saved = loadMeetingRecord(databasePath, meetingId);
      return {
        ok: true,
        record: saved,
        summary: {
          elapsedSec: result.payload.elapsedSec,
          chunks: result.payload.chunks,
          provider: result.payload.provider,
          model: result.payload.model,
          timeoutSeconds: result.payload.timeoutSeconds,
          retryAttempts: result.payload.retryAttempts,
          evidenceMarkerCount: result.payload.evidenceMarkerCount,
          pendingEvidenceCount: result.payload.pendingEvidenceCount,
        },
      };
    } catch (error) {
      return { ok: false, message: String(error.message || error) };
    } finally {
      try {
        fsSync.rmSync(tmpDir, { recursive: true, force: true });
      } catch (_) {
        /* ignore */
      }
    }
  });

  // 会后重新转写（可选）并在本机分离说话人。
  function publishPostTask(task) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("records:post-progress", task);
    }
  }

  ipcMain.on("records:post-snapshot", (event) => {
    for (const task of postProcessingMeetings.values()) {
      event.sender.send("records:post-progress", task);
    }
  });

  ipcMain.handle("records:diarize", async (_event, meetingId, opts = {}) => {
    const active = postProcessingMeetings.get(meetingId);
    if (active) {
      publishPostTask(active);
      return { ok: false, busy: true, message: active.message };
    }
    try {
      const result = await processMeeting(meetingId, opts);
      const task = postProcessingMeetings.get(meetingId);
      if (task) publishPostTask({
        ...task,
        status: result.ok ? "success" : "error",
        message: result.ok ? "会后版已保存" : result.message,
      });
      return result;
    } finally {
      postProcessingMeetings.delete(meetingId);
    }
  });

  async function processMeeting(meetingId, opts) {
    const record = loadMeetingRecord(meetingDatabasePath(), meetingId);
    if (!record) return { ok: false, message: "找不到会议" };
    if (record.status === "active") return { ok: false, message: "请先结束录音" };
    if (!record.audioPath || !fsSync.existsSync(record.audioPath)) {
      return { ok: false, message: "本场没有可用录音，无法离线分离" };
    }
    const isOnline = record.meetingMode === "online";
    const requestedAsrModel = sanitizeRuntimeConfigValue(opts.asrModel);
    const normalizedAsrModel =
      requestedAsrModel === "paraformer-8k-v2" ? "paraformer-v2" : requestedAsrModel;
    const cloudAsr = ALIYUN_FILE_ASR_MODELS.has(normalizedAsrModel);
    let asrModel = normalizedAsrModel || null;
    if (asrModel && !cloudAsr) asrModel = localAsrModels.requireReady(asrModel);
    if (asrModel && isOnline && (!record.micAudioPath || !fsSync.existsSync(record.micAudioPath))) {
      return { ok: false, message: "本场缺少麦克风独立音轨，无法重新转写完整录音" };
    }
    if (isOnline && (!record.systemAudioPath || !fsSync.existsSync(record.systemAudioPath))) {
      return {
        ok: false,
        message:
          "本场线上会议只有历史混音，没有系统独立音轨；为避免把“我”重新猜错，已保留实时版，不执行破坏性会后分离。",
      };
    }
    if (cloudAsr) {
      const recordingsRoot = path.join(app.getPath("userData"), "recordings");
      const tracks = isOnline ? [record.systemAudioPath, record.micAudioPath] : [record.audioPath];
      if (tracks.some((track) => !allowedAudioPath(track, recordingsRoot))) {
        return { ok: false, message: "录音路径不在应用录音目录内，无法上传做会后转写" };
      }
    }
    const tmpDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "mc-diarize-"));
    const transcriptFile = path.join(tmpDir, "transcript.json");
    const outFile = path.join(tmpDir, "result.json");
    const cleanupInputFile = path.join(tmpDir, "cleanup-input.json");
    const cleanupOutFile = path.join(tmpDir, "cleanup-result.json");
    const startedAt = Date.now();
    const audioSteps = asrModel ? (isOnline ? 2 : 1) : 0;
    const total = audioSteps + 2 + Number(opts.cleanTranscript !== false);
    function report(step, stage) {
      const task = {
        key: "diarize:" + meetingId, type: "diarize", targetId: meetingId,
        title: record.title, status: "running", startedAt,
        message: (opts.automatic ? "自动" : "手动") + " · " +
          (step ? step + "/" + total + " " : "") + stage,
      };
      postProcessingMeetings.set(meetingId, task);
      publishPostTask(task);
    }
    try {
      report(0, "准备录音");
      // 会后分离永远从“实时转写”版本重新生成，不能拿上一次离线结果继续分，
      // 否则用户来回切换几次后两个版本会互相污染。
      const realtimeVersion = record.transcriptVersions?.realtime || {
        transcript: record.transcript || [],
        speakers: record.speakers || [],
        generatedAt: Number(record.endedAt || Date.now()),
      };
      fsSync.writeFileSync(
        transcriptFile,
        JSON.stringify(realtimeVersion.transcript || []),
        "utf8",
      );
      // startedAt 是用户点击开始的时刻；Python 服务和 WAV 写入器稍后才启动。
      // 真实会议两者可差 2.7–35.2 秒。会后对齐必须传录音真正的墙上零点，
      // 否则 VAD 音频轴与 transcript.at 会整场错位。
      const recordingStartedAt =
        record.status === "completed" &&
        Number(record.endedAt) > Number(record.startedAt) &&
        Number(record.audioSeconds) > 0
          ? Math.max(
              Number(record.startedAt),
              Number(record.endedAt) - Number(record.audioSeconds) * 1000,
            )
          : Number(record.startedAt || 0);
      const args = [diarizeOfflinePath];
      if (asrModel) args.push("--asr-model", asrModel);
      if (isOnline) {
        args.push(
          "--meeting-mode",
          "online",
          "--system-wav",
          record.systemAudioPath,
        );
        if (record.micAudioPath && fsSync.existsSync(record.micAudioPath)) {
          args.push("--mic-wav", record.micAudioPath);
        }
        const speakerCount = Number(opts.speakerCount);
        if (Number.isInteger(speakerCount) && speakerCount >= 2 && speakerCount <= 12) {
          args.push("--speaker-count", String(speakerCount));
        }
      } else {
        args.push("--wav", record.audioPath);
        const speakerCount = Number(opts.speakerCount);
        if (Number.isInteger(speakerCount) && speakerCount >= 2 && speakerCount <= 12) {
          args.push("--speaker-count", String(speakerCount));
        }
      }
      args.push(
        "--transcript-json",
        transcriptFile,
        "--started-at",
        String(recordingStartedAt),
        "--out-json",
        outFile,
      );
      // 会后分离遵循设置的 voiceprintEnabled 开关，并始终传入注册特征缓存目录。
      const persistedForDiarize = cachedPersistedState || (await settingsStore.load()) || {};
      const voiceprintAllowed =
        opts.voiceprint !== undefined
          ? Boolean(opts.voiceprint)
          : persistedForDiarize.voiceprintEnabled !== false;
      const enrollList = isOnline
        ? []
        : opts.enrollWav
        ? [opts.enrollWav]
        : voiceprintAllowed
          ? enrollSamplePaths()
          : [];
      for (const p of enrollList.filter((x) => x && fsSync.existsSync(x))) {
        args.push("--enroll", p);
      }
      args.push("--voiceprint-cache-dir", voiceprintFeatureCacheDir());
      const th = Number(opts.meThreshold);
      if (Number.isFinite(th) && th > 0 && th < 1) {
        args.push("--me-threshold", String(th));
      }
      const cth = Number(opts.clusterThreshold);
      if (Number.isFinite(cth) && cth > 0 && cth < 1) {
        args.push("--cluster-th", String(cth));
      }

      const { code, stdout, stderr } = await new Promise((resolve) => {
        const env = cloudAsr
          ? pythonProcessEnv({ secretKeys: ["ALIYUN_ASR_KEY", "ALIYUN_ASR_FILE_HOST"] })
          : pythonProcessEnv({ includeSecrets: false });
        const child = trackBackgroundChild(
          spawn(pythonPath, args, {
            cwd: pocRoot,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
            env,
          }),
          { confirmOnQuit: true },
        );
        if (!cloudAsr) child.localAsrModel = asrModel;
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (c) => {
          stdout += c.toString("utf8");
        });
        const lines = require("node:readline").createInterface({ input: child.stderr });
        lines.on("line", (line) => {
          if (line === "MC_STAGE:audio") report(1, isOnline ? "转写系统音轨" : "重新转写录音");
          else if (line === "MC_STAGE:mic") report(2, "转写麦克风音轨");
          else if (line === "MC_STAGE:speakers") report(audioSteps + 1, "区分说话人");
          else stderr += line + "\n";
        });
        child.on("close", (code) => resolve({ code, stdout, stderr }));
        child.on("error", (err) =>
          resolve({ code: -1, stdout: "", stderr: String(err.message || err) }),
        );
      });

      let result = null;
      if (fsSync.existsSync(outFile)) {
        result = JSON.parse(fsSync.readFileSync(outFile, "utf8"));
      } else {
        // fallback parse last json line
        const line = stdout
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .pop();
        if (line) result = JSON.parse(line);
      }
      if (!result?.ok || (asrModel && !result.transcript?.length)) {
        return {
          ok: false,
          message:
            (result && result.error) ||
            stderr.trim() ||
            `会后处理未返回有效结果（退出码 ${code}）`,
        };
      }

      // 回写会议档案
      const diarizedSpeakers = (result.speakers || []).map((s) => ({
        id: String(s.id),
        name: String(s.name || s.id),
        isMe: Boolean(s.isMe),
        mergedInto: null,
      }));
      const speakers = isOnline
        ? [
            { id: "me", name: "我", isMe: true, mergedInto: null },
            ...diarizedSpeakers.filter((speaker) => speaker.id !== "me"),
          ]
        : diarizedSpeakers;
      const transcript = Array.isArray(result.transcript)
        ? result.transcript.map((item) => ({
            ...item,
            speaker: item.speaker,
            speakerId: item.speakerId == null ? null : String(item.speakerId),
          }))
        : realtimeVersion.transcript;

      // 会后不应只重新贴说话人标签：实时 ASR 已经出现同音字/乱码时，
      // 用户看到的仍然是一段无法阅读的文字。这里保留 realtime 原文，
      // 再用当前配置的 LLM 做逐行、保守的可读性校对；校对失败不阻断
      // 会后分离，仍保存原始离线版本。
      let readableTranscript = transcript;
      let cleanupSummary = {
        status: "skipped",
        changed: 0,
        fallbackChunks: [],
        chunks: 0,
        elapsedSec: null,
        provider: null,
        model: null,
        reason: null,
      };
      if (opts.cleanTranscript !== false) try {
        report(total - 1, "整理转写文本");
        const glossaryTerms = listGlossaryTermsForMeeting(
          meetingDatabasePath(),
          record.projectId || null,
        ).map((item) => item.term);
        const documentNames = (Array.isArray(record.documents)
          ? record.documents
          : []
        )
          .map((item) => String(item?.name || "").trim())
          .filter(Boolean)
          .slice(0, 40);
        fsSync.writeFileSync(
          cleanupInputFile,
          JSON.stringify(
            {
              title: record.title,
              scene: record.scene || "general",
              startedAt: record.startedAt,
              glossaryTerms,
              documentNames,
              transcript,
            },
            null,
            2,
          ),
          "utf8",
        );
        const cleanupArgs = [
          cleanTranscriptPath,
          "--input",
          cleanupInputFile,
          "--out",
          cleanupOutFile,
        ];
        const cleanupProvider =
          sanitizeRuntimeConfigValue(opts.provider) ||
          sanitizeRuntimeConfigValue(record.runtimeConfig?.provider);
        const cleanupModel =
          sanitizeRuntimeConfigValue(opts.model) ||
          sanitizeRuntimeConfigValue(record.runtimeConfig?.model);
        if (cleanupProvider) cleanupArgs.push("--provider", cleanupProvider);
        if (cleanupModel) cleanupArgs.push("--model", cleanupModel);
        const cleanupResult = await new Promise((resolve) => {
          const child = trackBackgroundChild(
            spawn(pythonPath, cleanupArgs, {
              cwd: pocRoot,
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
              env: pythonProcessEnv(),
            }),
            { confirmOnQuit: true },
          );
          let stdout = "";
          let stderr = "";
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill();
            resolve({ code: -1, stdout, stderr: "会后转写整理超时" });
          }, 8 * 60 * 1000);
          child.stdout.on("data", (chunk) => {
            stdout += chunk.toString("utf8");
          });
          child.stderr.on("data", (chunk) => {
            stderr += chunk.toString("utf8");
          });
          child.on("close", (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ code, stdout, stderr });
          });
          child.on("error", (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({
              code: -1,
              stdout,
              stderr: String(error.message || error),
            });
          });
        });
        let cleanupPayload = null;
        if (fsSync.existsSync(cleanupOutFile)) {
          cleanupPayload = JSON.parse(fsSync.readFileSync(cleanupOutFile, "utf8"));
        } else {
          const line = cleanupResult.stdout
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .pop();
          if (line) cleanupPayload = JSON.parse(line);
        }
        if (cleanupPayload?.ok && Array.isArray(cleanupPayload.transcript)) {
          readableTranscript = cleanupPayload.transcript.map((item) => ({
            ...item,
            speaker: item.speaker,
            speakerId: item.speakerId == null ? null : String(item.speakerId),
          }));
          cleanupSummary = {
            status: "ok",
            changed: Number(cleanupPayload.changed || 0),
            fallbackChunks: Array.isArray(cleanupPayload.fallbackChunks)
              ? cleanupPayload.fallbackChunks
              : [],
            chunks: Number(cleanupPayload.chunks || 0),
            elapsedSec: cleanupPayload.elapsedSec ?? null,
            provider: cleanupPayload.provider || cleanupProvider || null,
            model: cleanupPayload.model || cleanupModel || null,
            reason: null,
          };
        } else {
          cleanupSummary = {
            ...cleanupSummary,
            status: "failed",
            provider: cleanupProvider || null,
            model: cleanupModel || null,
            reason: safePersistedErrorMessage(
              cleanupPayload?.error ||
                cleanupPayload?.diagnostic?.message ||
                cleanupResult.stderr ||
                `会后整理未返回有效结果（退出码 ${cleanupResult.code}）`,
            ),
          };
        }
      } catch (cleanupError) {
        cleanupSummary = {
          ...cleanupSummary,
          status: "failed",
          provider:
            sanitizeRuntimeConfigValue(opts.provider) ||
            sanitizeRuntimeConfigValue(record.runtimeConfig?.provider) ||
            null,
          model:
            sanitizeRuntimeConfigValue(opts.model) ||
            sanitizeRuntimeConfigValue(record.runtimeConfig?.model) ||
            null,
          reason: safePersistedErrorMessage(cleanupError.message || cleanupError),
        };
        console.warn("会后转写整理失败，保留原始离线转写：", cleanupError);
      }

      report(total, "保存会后版");
      const databasePath = meetingDatabasePath();
      // 与 records:save / 纪要生成共用同一写队列，避免并发整存覆盖。
      recordWriteQueue = recordWriteQueue
        .catch(() => undefined)
        .then(() => {
          const latest = loadMeetingRecord(databasePath, meetingId);
          if (!latest) throw new Error("该会议已删除");
          const offlineAsrLabel = asrModel
            ? cloudAsr
              ? asrModel
              : localAsrModels.isLegacyInstalled(asrModel) &&
                  !localAsrModels.list().some((m) => m.id === asrModel)
                ? asrModel
                : localAsrModels.model(asrModel).label
            : null;
          return saveMeetingRecord(databasePath, {
            ...latest,
            transcript: readableTranscript,
            speakers,
            transcriptVersion: "offline",
            transcriptVersions: {
              realtime: latest.transcriptVersions?.realtime || {
                ...realtimeVersion,
                transcript: latest.transcript,
                speakers: latest.speakers || [],
              },
              offline: {
                transcript: readableTranscript,
                speakers,
                generatedAt: Date.now(),
                ...(offlineAsrLabel ? { asrModel: offlineAsrLabel } : {}),
                ...(opts.cleanTranscript !== false ? { cleanup: cleanupSummary } : {}),
              },
            },
          });
        });
      const saved = await recordWriteQueue;
      return {
        ok: true,
        record: saved,
        summary: {
          speakerCount: result.speakerCount,
          segmentCount: result.segmentCount,
          otherClusters: result.otherClusters ?? result.remoteClusters,
          enrollUsed: result.enrollUsed,
          elapsedSec: result.elapsedSec,
          durationSec: result.durationSec,
          // 有多少条过长的 final 被按说话人切开了（见 diarize_offline.align_transcript）
          splitItems: result.splitItems,
          transcriptItems: result.transcriptItems,
          meDecision: result.meDecision || (isOnline ? "fixed_microphone" : undefined),
          confidence: result.quality?.status || result.confidence,
          qualityReasons: result.quality?.reasons || [],
          cleanupStatus: cleanupSummary.status,
          cleanupChanged: cleanupSummary.changed,
          cleanupFallbackChunks: cleanupSummary.fallbackChunks,
          cleanupChunks: cleanupSummary.chunks,
          cleanupElapsedSec: cleanupSummary.elapsedSec,
          cleanupProvider: cleanupSummary.provider,
          cleanupModel: cleanupSummary.model,
          cleanupReason: cleanupSummary.reason,
          systemAudioOnly: Boolean(result.systemAudioOnly),
          remoteClusters: result.remoteClusters,
          note: result.note,
        },
      };
    } catch (error) {
      return { ok: false, message: String(error.message || error) };
    } finally {
      try {
        fsSync.rmSync(tmpDir, { recursive: true, force: true });
      } catch (_) {
        /* ignore */
      }
    }
  }

  // documents 表 + 历史会议快照都算已登记；预览只放行这两类路径。
  function isRegisteredDocumentPath(candidate) {
    try {
      const requested = path.resolve(String(candidate)).toLowerCase();
      if (!requested) return false;
      return listRegisteredDocumentPaths(meetingDatabasePath()).some(
        (registered) =>
          registered &&
          path.resolve(registered).toLowerCase() === requested,
      );
    } catch {
      return false;
    }
  }

  ipcMain.handle("documents:preview", async (_event, filePath) => {
    try {
      if (!isRegisteredDocumentPath(filePath)) {
        return { ok: false, message: "未授权访问未登记到知识库的本地文件" };
      }
      return await extractDocument(String(filePath), 20000);
    } catch (error) {
      return { ok: false, message: `无法读取：${error.message}` };
    }
  });

  ipcMain.handle("records:list", async () => {
    return listMeetingRecords(meetingDatabasePath());
  });

  ipcMain.handle("records:summaries", async (_event, options = {}) => {
    return listMeetingSummaries(meetingDatabasePath(), options);
  });

  ipcMain.handle("records:delete", async (_event, rawIds) => {
    const ids = Array.from(
      new Set(
        (Array.isArray(rawIds) ? rawIds : [rawIds])
          .map((id) => String(id || "").trim())
          .filter(Boolean),
      ),
    );
    if (!ids.length) return { ok: false, canceled: true, deleted: 0 };
    if (activeMeetingRecordId && ids.includes(activeMeetingRecordId)) {
      throw new Error("进行中的会议不能删除，请先结束会议");
    }

    const records = ids
      .map((id) => loadMeetingRecord(meetingDatabasePath(), id))
      .filter(Boolean);
    if (!records.length) return { ok: true, deleted: 0 };
    const audioCount = records.filter((record) => record.audioPath).length;
    const answer = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      buttons: ["取消", records.length === 1 ? "确认删除" : `删除 ${records.length} 场`],
      defaultId: 0,
      cancelId: 0,
      title: records.length === 1 ? "删除会议记录" : "批量删除会议记录",
      message:
        records.length === 1
          ? `确定删除「${records[0].title}」吗？`
          : `确定永久删除选中的 ${records.length} 场会议吗？`,
      detail:
        `转写、建议、纪要${audioCount ? `和 ${audioCount} 份本地录音` : ""}将永久删除。` +
        "知识库原文件不会被删除，此操作不可撤销。",
    });
    if (answer.response !== 1) {
      return { ok: false, canceled: true, deleted: 0 };
    }

    recordWriteQueue = recordWriteQueue
      .catch(() => undefined)
      .then(() => deleteMeetingRecords(meetingDatabasePath(), ids));
    const result = await recordWriteQueue;

    // 数据库里的路径不能直接当删除目标。只允许清理本应用 recordings 目录内的文件；
    // 即使数据库被篡改，也不能借删除会议去删用户任意文件。
    const recordingsRoot = path.resolve(app.getPath("userData"), "recordings");
    const allowedPrefix = `${recordingsRoot}${path.sep}`.toLowerCase();
    const candidates = new Set(result.audioPaths || []);
    for (const id of ids) {
      const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "");
      candidates.add(path.join(recordingsRoot, `${safeId}.wav`));
      candidates.add(path.join(recordingsRoot, `${safeId}.mic.wav`));
      candidates.add(path.join(recordingsRoot, `${safeId}.system.wav`));
    }
    let audioDeleted = 0;
    for (const candidate of candidates) {
      const resolved = path.resolve(String(candidate));
      if (!resolved.toLowerCase().startsWith(allowedPrefix)) continue;
      try {
        if (fsSync.existsSync(resolved)) {
          fsSync.rmSync(resolved, { force: true });
          audioDeleted += 1;
        }
      } catch (error) {
        console.warn("删除会议录音失败：", resolved, error);
      }
    }
    return { ok: true, deleted: result.deleted, audioDeleted };
  });

  ipcMain.handle("records:save-documents", async (_event, meetingId, documents) =>
    saveMeetingDocuments(meetingDatabasePath(), meetingId, documents));

  // ── 数据设置（SET-4）────────────────────────────
  ipcMain.handle("data:info", async () => {
    const root = app.getPath("userData");
    const dbPath = meetingDatabasePath();
    const recordingsDir = path.join(root, "recordings");
    let dbBytes = 0;
    let audioBytes = 0;
    let audioCount = 0;
    try {
      dbBytes = fsSync.statSync(dbPath).size;
    } catch {}
    try {
      for (const file of fsSync.readdirSync(recordingsDir)) {
        audioBytes += fsSync.statSync(path.join(recordingsDir, file)).size;
        audioCount += 1;
      }
    } catch {}
    return { root, dbPath, recordingsDir, dbBytes, audioBytes, audioCount };
  });

  ipcMain.handle("data:reveal", async () => {
    shell.openPath(app.getPath("userData"));
    return { ok: true };
  });

  // 打开供应商密钥申请页。⚠️ 只放行白名单域名 + https：
  // 渲染进程若被注入，openExternal 会变成任意程序/URL 的启动器。
  ipcMain.handle("shell:open-external", async (_event, rawUrl) => {
    let parsed;
    try {
      parsed = new URL(String(rawUrl));
    } catch {
      throw new Error("地址无效");
    }
    if (parsed.protocol !== "https:") throw new Error("只允许 https 地址");
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_EXTERNAL_HOSTS.has(host)) {
      throw new Error(`未在白名单内的域名：${host}`);
    }
    await shell.openExternal(parsed.toString());
    return { ok: true };
  });

  ipcMain.handle("data:clear", async () => {
    // 二次确认放在主进程：渲染进程被绕过也不会误删
    const answer = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      buttons: ["取消", "确认清空"],
      defaultId: 0,
      cancelId: 0,
      title: "清空全部本地数据",
      message: "将删除所有会议记录、转写、建议与录音文件。",
      detail:
        "知识库中登记的文档只会解除登记，原文件保留在磁盘上。此操作不可撤销。",
    });
    if (answer.response !== 1) return { ok: false, canceled: true };
    if (bridgeProcess) throw new Error("请先结束当前会议再清空数据");
    closeDatabase();
    for (const target of [
      meetingDatabasePath(),
      `${meetingDatabasePath()}-wal`,
      `${meetingDatabasePath()}-shm`,
    ]) {
      fsSync.rmSync(target, { force: true });
    }
    fsSync.rmSync(path.join(app.getPath("userData"), "recordings"), {
      recursive: true,
      force: true,
    });
    // 清空数据同样要清掉这些派生缓存，避免"清空后启动还带着旧热词/声纹特征/计时"。
    for (const target of [
      hotwordVocabularyCachePath(),
      path.join(app.getPath("userData"), "startup-metrics.jsonl"),
      voiceprintFeatureCacheDir(),
    ]) {
      fsSync.rmSync(target, { recursive: true, force: true });
    }
    // 同时重置悬浮窗与界面偏好，避免残留旧窗口偏好或设备选择。
    const existingState = cachedPersistedState || (await settingsStore.load()) || {};
    const resetState = sanitizePersistedState({
      ...existingState,
      floatingPrefs: { ...DEFAULT_FLOATING_PREFS },
      railExpanded: true,
      playbackBoost: 1,
      selectedDevice: undefined,
      selectedDeviceName: undefined,
      migrationNotices: [],
    });
    cachedPersistedState = resetState;
    await settingsStore.save(resetState);
    if (floatingWindow && !floatingWindow.isDestroyed()) {
      floatingWindow.close();
    }
    return { ok: true };
  });

  ipcMain.handle("records:export", async (_event, id, format, options = {}) => {
    await recordWriteQueue;
    const record = loadMeetingRecord(meetingDatabasePath(), id);
    if (!record) throw new Error("找不到该会议记录");
    const ext = format === "txt" ? "txt" : "md";
    const safeTitle = String(record.title).replace(/[\\/:*?"<>|]/g, "_");
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "导出会议记录",
      defaultPath: `${safeTitle}.${ext}`,
      filters: [
        ext === "md"
          ? { name: "Markdown", extensions: ["md"] }
          : { name: "纯文本", extensions: ["txt"] },
      ],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    await fs.writeFile(result.filePath, renderExport(record, ext, options || {}), "utf8");
    return { ok: true, path: result.filePath };
  });

  ipcMain.handle("records:minutes:export", async (_event, meetingId) => {
    await recordWriteQueue;
    const record = loadMeetingRecord(meetingDatabasePath(), meetingId);
    if (!record) throw new Error("找不到会议");
    if (!record.minutes?.content) {
      return { ok: false, message: "本场会议还没有可导出的纪要" };
    }
    const safeTitle = String(record.title).replace(/[\\/:*?"<>|]/g, "_");
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "导出会议纪要",
      defaultPath: `${safeTitle}-纪要.md`,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    await fs.writeFile(result.filePath, renderMinutesExport(record), "utf8");
    return { ok: true, path: result.filePath };
  });

  ipcMain.handle("records:notes:save", (_event, meetingId, content) => {
    if (
      meetingId &&
      meetingId === activeMeetingRecordId &&
      bridgeProcess?.stdin?.writable
    ) {
      try {
        bridgeProcess.stdin.write(
          `${JSON.stringify({ command: "update_notes", markdown: String(content || "") })}
`,
        );
      } catch { /* ignore broken pipe */ }
    }
    recordWriteQueue = recordWriteQueue.catch(() => undefined)
      .then(() => saveMeetingNotes(meetingDatabasePath(), meetingId, content));
    return recordWriteQueue;
  });
  ipcMain.handle("records:notes:export", async (_event, meetingId) => {
    await recordWriteQueue;
    const record = loadMeetingRecord(meetingDatabasePath(), meetingId);
    if (!record) throw new Error("找不到会议");
    const safeTitle = String(record.title).replace(/[\\/:*?"<>|]/g, "_");
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "导出会议笔记", defaultPath: `${safeTitle}-笔记.md`,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    await fs.writeFile(result.filePath, record.notesMarkdown || "", "utf8");
    return { ok: true, path: result.filePath };
  });
  ipcMain.on("notes:ready", (event) => {
    if (event.sender === mainWindow?.webContents) notesRendererReady = true;
  });
  ipcMain.on("notes:close-result", (event, ok) => {
    if (event.sender !== mainWindow?.webContents) return;
    if (notesFlushResolver) notesFlushResolver(Boolean(ok));
  });

  ipcMain.handle("records:load", async (_event, id) => {
    return loadMeetingRecord(meetingDatabasePath(), id);
  });

  ipcMain.handle("records:save", async (_event, record) => {
    const pending = record?.id
      ? pendingMeetingHotwords.get(String(record.id))
      : undefined;
    const pendingAudio = record?.id
      ? pendingMeetingAudio.get(String(record.id))
      : undefined;
    const pendingError = record?.id
      ? pendingMeetingErrors.get(String(record.id))
      : undefined;
    const recordToSave = {
      ...(record || {}),
      ...(pending && !record?.hotwords ? { hotwords: pending } : {}),
      ...(pendingAudio
        ? {
            audioPath: record?.audioPath || pendingAudio.mixed?.path || null,
            audioSeconds:
              record?.audioSeconds ?? pendingAudio.mixed?.seconds ?? null,
            micAudioPath:
              record?.micAudioPath || pendingAudio.mic?.path || null,
            micAudioSeconds:
              record?.micAudioSeconds ?? pendingAudio.mic?.seconds ?? null,
            systemAudioPath:
              record?.systemAudioPath || pendingAudio.system?.path || null,
            systemAudioSeconds:
              record?.systemAudioSeconds ?? pendingAudio.system?.seconds ?? null,
          }
        : {}),
      ...(pendingError ? { lastError: pendingError } : {}),
    };
    recordWriteQueue = recordWriteQueue
      .catch(() => undefined)
      .then(() => {
        const saved = saveMeetingRecord(meetingDatabasePath(), recordToSave);
        if (pending) pendingMeetingHotwords.delete(String(record.id));
        if (pendingAudio) pendingMeetingAudio.delete(String(record.id));
        if (pendingError) pendingMeetingErrors.delete(String(record.id));
        return saved;
      });
    return recordWriteQueue;
  });

  ipcMain.handle("storage:load", async () => {
    if (cachedPersistedState) return cachedPersistedState;
    const loaded = await settingsStore.load();
    if (!loaded) return null;
    cachedPersistedState = sanitizePersistedState(loaded);
    return cachedPersistedState;
  });

  ipcMain.handle("records:save-delta", async (_event, delta) => {
    recordWriteQueue = recordWriteQueue
      .catch(() => undefined)
      .then(() => saveMeetingDelta(meetingDatabasePath(), delta));
    return recordWriteQueue;
  });

  ipcMain.handle("storage:save", async (_event, state) => {
    // The floating window owns its preferences. Main-window saves may carry an old snapshot.
    const sanitized = sanitizePersistedState({
      ...state,
      floatingPrefs: cachedPersistedState?.floatingPrefs ?? state.floatingPrefs,
    });
    cachedPersistedState = sanitized;
    return settingsStore.save(sanitized);
  });

  ipcMain.handle("storage:dismiss-migration-notices", async () => {
    const current = cachedPersistedState || (await settingsStore.load()) || {};
    const next = sanitizePersistedState({ ...current, migrationNotices: [] });
    cachedPersistedState = next;
    await settingsStore.save(next);
    return { ok: true };
  });

  // ── API 凭证（仅主进程存加密明文；敏感密钥只回传打码预览，非敏感 App ID 明文可见）────────
  ipcMain.handle("secrets:status", async () => {
    const appSecrets = loadSecretsSync();
    const configSecrets = await readConfigPyValues();
    const fields = {};
    for (const key of KNOWN_SECRET_KEYS) {
      const nonSensitive = NON_SENSITIVE_SECRET_KEYS.has(key);
      const appVal = appSecrets[key] != null ? String(appSecrets[key]).trim() : "";
      const cfgVal = configSecrets[key] != null ? String(configSecrets[key]).trim() : "";
      if (appVal) {
        fields[key] = {
          configured: true,
          preview: nonSensitive ? appVal : maskSecret(appVal),
          source: "app",
          sensitive: !nonSensitive,
          ...(nonSensitive ? { plainValue: appVal } : {}),
        };
      } else if (cfgVal) {
        fields[key] = {
          configured: true,
          preview: nonSensitive ? cfgVal : maskSecret(cfgVal),
          source: "config",
          sensitive: !nonSensitive,
          ...(nonSensitive ? { plainValue: cfgVal } : {}),
        };
      } else {
        fields[key] = {
          configured: false,
          preview: "",
          source: null,
          sensitive: !nonSensitive,
          ...(nonSensitive ? { plainValue: "" } : {}),
        };
      }
    }
    const encryptionAvailable = isSecretsEncryptionAvailable();
    return {
      encryptionAvailable,
      storageMode: encryptionAvailable ? "safeStorage" : "plaintext",
      fields,
    };
  });

  /**
   * 部分更新密钥。
   * - 传入非空字符串：写入/覆盖
   * - 传入空字符串：删除该键（回退到 config.py 若有）
   * - 未出现的键：保持不变
   */
  ipcMain.handle("secrets:save", async (_event, patch = {}) => {
    const current = loadSecretsSync();
    const next = {};
    for (const key of KNOWN_SECRET_KEYS) {
      if (current[key] != null && String(current[key]).trim() !== "") {
        next[key] = String(current[key]).trim();
      }
    }
    for (const [key, value] of Object.entries(patch || {})) {
      if (!KNOWN_SECRET_KEYS.includes(key)) continue;
      if (value == null || String(value).trim() === "") {
        delete next[key];
      } else {
        next[key] = String(value).trim();
      }
    }
    await writeSecrets(next);
    return { ok: true };
  });

  /** 把 config.py 里已有非空字段拷进设置页存储（纯密钥进 secrets，明文连接项进 PersistedState） */
  ipcMain.handle("secrets:import-config", async () => {
    const fromConfig = await readConfigPyValues();
    const currentSecrets = loadSecretsSync();
    const currentState = cachedPersistedState || (await settingsStore.load()) || {};
    const result = migrateSettingsV1ToV2({
      state: currentState,
      secrets: currentSecrets,
      configPyValues: fromConfig,
      secretsFileExists: false,
    });
    let imported = 0;
    for (const key of KNOWN_SECRET_KEYS) {
      if (result.secrets[key] && !currentSecrets[key]) imported += 1;
    }
    if (result.secretsChanged) {
      await writeSecrets(result.secrets);
    }
    if (result.stateChanged && result.state) {
      cachedPersistedState = result.state;
      await settingsStore.save(result.state);
    }
    return { ok: true, imported, total: Object.keys(fromConfig).length };
  });

  // 启动先按确定性的会议 ID 扫描三路录音，再收尾上次遗留的"进行中"会议。
  // 这样即使应用在 bridge close 回调之前突然退出，下一次启动仍能把已写 WAV
  // 关联回档案；必须赶在窗口加载前，否则渲染进程会先读到无录音/僵尸记录。
  try {
    let recoveryCursor = null;
    do {
      const page = listMeetingSummaries(meetingDatabasePath(), {
        limit: 200,
        cursor: recoveryCursor,
      });
      for (const record of page.records) {
        // 只有进行中的会议和没有音轨信息的记录需要磁盘扫描回挂；
        // 历史完结会议逐场 statSync 会让冷启动明显变慢。
        if (record.status !== "active" && record.audioPath) continue;
        try {
          recoverExpectedMeetingAudio(record.id);
        } catch (error) {
          console.error(`回挂会议 ${record.id} 的录音失败：`, error);
        }
      }
      recoveryCursor = page.nextCursor;
    } while (recoveryCursor);
  } catch (error) {
    console.error("启动扫描会议录音失败：", error);
  }
  try {
    finalizeOrphanedMeetings(meetingDatabasePath());
  } catch (error) {
    console.error("收尾遗留会议失败：", error);
  }

  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", (event) => {
  requestAppShutdown(event);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
