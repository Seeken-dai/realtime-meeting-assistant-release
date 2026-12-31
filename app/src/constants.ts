import type {
  AsrProviderId,
  DisplayUtterance,
  FloatingPreferences,
  LlmProviderId,
  MeetingRecord,
  MeetingScene,
  PersistedState,
  UserRole,
  ResponseTone,
  ResponseToneMeta,
  Suggestion,
  SuggestionBatch,
  TranscriptItem,
} from "./types";

export const USER_ROLES: Record<UserRole, string> = {
  general: "不指定角色",
  product: "产品经理",
  engineering: "研发",
  qa: "测试",
  design: "设计",
  sales: "销售 / 售前",
  project: "项目经理",
  operations: "运营",
};

export const RESPONSE_TONE_META: Record<ResponseTone, ResponseToneMeta> = {
  direct: {
    label: "直率务实（产研内推）",
    short: "直率务实",
    description: "极简干货、直指技术与业务逻辑、直说方案漏洞与执行动作，不带客套寒暄。",
  },
  business: {
    label: "商务稳健（对外客户）",
    short: "商务稳健",
    description: "得体客气、留有余地、严控承诺边界、积极引导对方需求。",
  },
  challenger: {
    label: "敏锐质询（把关挑刺）",
    short: "敏锐质询",
    description: "以质疑、挑刺、找逻辑漏洞与异常边界为主，充当会议的风险守门人。",
  },
  collaborative: {
    label: "温和协调（推进共识）",
    short: "温和协调",
    description: "善于总结分歧、化解冲突、提出折中方案并明确下一步行动。",
  },
  custom: {
    label: "自定义风格",
    short: "自定义",
    description: "使用用户在后台填写的个性化角色与风格提示词。",
  },
};

/* ==========================================================================
   1. Meeting Scenes & Response Tones
   ========================================================================== */

export interface SceneMetaItem {
  id: MeetingScene;
  label: string;
  short: string;
  description: string;
  categories: string[];
}

export const SCENE_META: Record<MeetingScene, SceneMetaItem> = {
  general: {
    id: "general",
    label: "通用会议",
    short: "通用",
    description: "澄清问题、阶段总结、风险提醒与下一步动作。",
    categories: ["澄清", "总结", "风险", "下一步"],
  },
  sales: {
    id: "sales",
    label: "售前沟通",
    short: "售前",
    description: "聚焦客户目标、痛点、异议处理、能力边界与推进动作。",
    categories: ["客户目标", "客户痛点", "异议", "能力边界", "商务承诺", "推进动作"],
  },
  requirements: {
    id: "requirements",
    label: "需求评审",
    short: "评审",
    description: "聚焦范围界定、业务规则、数据接口、异常分支与验收标准。",
    categories: ["范围", "业务规则", "数据与接口", "异常分支", "验收标准", "责任人与待确认项"],
  },
};

export const SCENE_LIST: SceneMetaItem[] = [
  SCENE_META.general,
  SCENE_META.requirements,
  SCENE_META.sales,
];

/** Safe scene metadata lookup — never crashes on unknown or legacy scene strings. */
export function getSceneMeta(scene?: string | null): SceneMetaItem {
  if (scene && Object.prototype.hasOwnProperty.call(SCENE_META, scene)) {
    return SCENE_META[scene as MeetingScene];
  }
  return SCENE_META.general;
}

export const RESPONSE_TONE_LIST: Array<{
  id: ResponseTone;
  label: string;
  short: string;
  description: string;
}> = (
  ["direct", "business", "challenger", "collaborative", "custom"] as ResponseTone[]
).map((id) => ({
  id,
  ...RESPONSE_TONE_META[id],
}));

/* ==========================================================================
   2. ASR Providers & Models (aliyun, xfyun-llm, local)
   ========================================================================== */

export interface CredentialFieldMeta {
  key: string;
  label: string;
  hint?: string;
  placeholder?: string;
  optional?: boolean;
  /** False for non-sensitive identifiers (e.g., XFYUN_LLM_ASR_APP_ID) so UI shows plain text. */
  sensitive?: boolean;
}

export interface AsrProviderMeta {
  id: AsrProviderId;
  label: string;
  shortLabel: string;
  description: string;
  defaultModel?: string;
  consoleUrl?: string;
  consoleLabel?: string;
  credentialFields: CredentialFieldMeta[];
  supportsHotwords: boolean;
  supportsLang: boolean;
  hotwordNote: string;
}

export const ASR_PROVIDERS: Record<AsrProviderId, AsrProviderMeta> = {
  aliyun: {
    id: "aliyun",
    label: "阿里云百炼（推荐）",
    shortLabel: "阿里云百炼",
    description: "低延迟云端实时转写，支持中英混说与词库热词同步。",
    defaultModel: "paraformer-realtime-v2",
    consoleUrl: "https://bailian.console.aliyun.com/",
    consoleLabel: "阿里云百炼控制台",
    credentialFields: [
      {
        key: "ALIYUN_ASR_KEY",
        label: "API Key",
        hint: "DashScope / 百炼 API Key（可与阿里云对话模型共用或分开配置）",
        sensitive: true,
      },
    ],
    supportsHotwords: true,
    supportsLang: true,
    hotwordNote:
      "开会时自动同步词库到阿里云预编译热词（Paraformer / FunASR 支持，约 500 词上限；Qwen-Audio 流式暂不支持热词）。",
  },
  "xfyun-llm": {
    id: "xfyun-llm",
    label: "讯飞实时语音转写大模型",
    shortLabel: "讯飞转写大模型",
    description: "讯飞新一代大模型实时转写，需配置应用 App ID 与服务认证密钥。",
    consoleUrl: "https://console.xfyun.cn/services/new_rta",
    consoleLabel: "讯飞控制台 · 转写大模型",
    credentialFields: [
      {
        key: "XFYUN_LLM_ASR_APP_ID",
        label: "应用 App ID",
        hint: "开放平台「我的应用」里的 APPID（明文显示，非敏感密钥）",
        sensitive: false,
      },
      {
        key: "XFYUN_LLM_ASR_KEY_ID",
        label: "Access Key ID",
        sensitive: true,
      },
      {
        key: "XFYUN_LLM_ASR_KEY_SECRET",
        label: "Access Key Secret",
        hint: "控制台 → 实时语音转写大模型 → 服务接口认证信息",
        sensitive: true,
      },
    ],
    supportsHotwords: false,
    supportsLang: true,
    hotwordNote: "当前版本不会将本地专有名词库同步到讯飞转写大模型。",
  },
  local: {
    id: "local",
    label: "本地离线模型（sherpa-onnx）",
    shortLabel: "本地离线",
    description: "纯本机 CPU 推理，无需云端 API Key，音频不出本机。",
    defaultModel: "qwen3-asr-0.6b-int8",
    credentialFields: [],
    supportsHotwords: false,
    supportsLang: false,
    hotwordNote: "本地离线模型暂不支持读取专有名词热词库。",
  },
};

export const ASR_PROVIDER_LIST: AsrProviderMeta[] = [
  ASR_PROVIDERS.aliyun,
  ASR_PROVIDERS["xfyun-llm"],
  ASR_PROVIDERS.local,
];

export function getAsrProviderMeta(id?: string | null): AsrProviderMeta {
  if (id && Object.prototype.hasOwnProperty.call(ASR_PROVIDERS, id)) {
    return ASR_PROVIDERS[id as AsrProviderId];
  }
  return ASR_PROVIDERS.aliyun;
}

export interface AliyunAsrModelMeta {
  id: string;
  label: string;
  badge?: string;
  description: string;
  supportsHotwords: boolean;
  supportsLang: boolean;
}

export const ALIYUN_ASR_MODELS: AliyunAsrModelMeta[] = [
  {
    id: "paraformer-realtime-v2",
    label: "Paraformer 实时 v2（推荐）",
    badge: "默认 · 支持热词",
    description: "实测最稳，支持中英混说语种提示与专有名词热词同步。",
    supportsHotwords: true,
    supportsLang: true,
  },
  {
    id: "fun-asr-realtime",
    label: "FunASR 实时",
    badge: "方言与多语种",
    description: "支持多语种与方言，支持专有名词热词；单语种提示或自动识别。",
    supportsHotwords: true,
    supportsLang: true,
  },
  {
    id: "qwen3-asr-flash-realtime",
    label: "Qwen3-ASR 流式（新）",
    badge: "新一代端到端",
    description: "新一代 Qwen3 实时语音大模型，抗噪与口音泛化更强；暂不支持语种锁定与云端热词。",
    supportsHotwords: false,
    supportsLang: false,
  },
  {
    id: "qwen-audio-3.1-asr-flash-streaming",
    label: "Qwen-Audio 3.1 流式",
    badge: "端到端",
    description: "端到端语音大模型流式转写，当前不支持语种锁定与云端热词。",
    supportsHotwords: false,
    supportsLang: false,
  },
];

export interface PostMeetingAsrModelMeta {
  id: string;
  label: string;
  kind: "cloud" | "local";
  description: string;
}

export const POST_MEETING_ASR_MODELS: PostMeetingAsrModelMeta[] = [
  {
    id: "paraformer-v2",
    label: "阿里云 Paraformer v2（云端文件转写）",
    kind: "cloud",
    description: "整段文件高精度重转写，配合会后说话人聚类与逐行校对。",
  },
  {
    id: "qwen3-asr-0.6b-int8",
    label: "Qwen3-ASR 0.6B INT8（本地离线）",
    kind: "local",
    description: "本地多语种离线重转写，无需上传录音。",
  },
  {
    id: "paraformer-bilingual-zh-en-int8",
    label: "Paraformer 中英双语 INT8（本地离线）",
    kind: "local",
    description: "轻量本地中英双语模型，内存占用更低。",
  },
];

export const LOCAL_ASR_DEFAULT_MODEL = "qwen3-asr-0.6b-int8";

export const ASR_LANG_OPTIONS: Array<{
  value: "zh_en" | "zh" | "en";
  label: string;
  hint: string;
}> = [
  { value: "zh_en", label: "中英混用（默认）", hint: "中文为主夹杂英文术语" },
  { value: "zh", label: "仅中文", hint: "减少误识别为日文或英文" },
  { value: "en", label: "仅英文", hint: "全英文会议场景" },
];

export function getAsrHotwordSupport(
  provider?: string | null,
  model?: string | null,
): { supported: boolean; note: string } {
  const normalizedProvider = String(provider || "aliyun");
  if (normalizedProvider === "aliyun") {
    const normalizedModel = String(model || "paraformer-realtime-v2");
    const matched = ALIYUN_ASR_MODELS.find((m) => m.id === normalizedModel);
    if (matched && !matched.supportsHotwords) {
      return {
        supported: false,
        note: `当前所选 ${matched.label} 暂不支持云端热词；切换为 Paraformer 实时 v2 或 FunASR 实时即可生效。`,
      };
    }
    return {
      supported: true,
      note: "开会时自动同步「通用 + 本场项目」词库到阿里云热词表（约 500 词上限）。",
    };
  }
  const meta = getAsrProviderMeta(normalizedProvider);
  return {
    supported: meta.supportsHotwords,
    note: meta.hotwordNote,
  };
}

export function getHotwordReasonLabel(reason?: string | null): string {
  const value = String(reason || "").trim();
  if (value === "阿里热词同步失败或凭证未配置") {
    return "旧版本未记录具体失败原因";
  }
  return value;
}

/* ==========================================================================
   3. LLM Providers (3 Core Direct + Extensible OpenAI-Compatible Preset Pool)
   ========================================================================== */

export interface LlmProviderMeta {
  id: LlmProviderId;
  label: string;
  shortLabel: string;
  description: string;
  defaultModel: string;
  curatedModels: string[];
  recommendedTimeoutSeconds: number;
  consoleUrl?: string;
  consoleLabel?: string;
  credentialFields: CredentialFieldMeta[];
}

export const LLM_PROVIDERS: Record<LlmProviderId, LlmProviderMeta> = {
  aliyun: {
    id: "aliyun",
    label: "阿里云百炼 · 通义千问（推荐）",
    shortLabel: "阿里云百炼",
    description: "响应极快、支持前缀缓存与自动关思考提速，与阿里云语音转写无缝搭配。",
    defaultModel: "qwen-flash",
    curatedModels: ["qwen3.5-flash", "qwen-flash", "qwen-plus", "qwen-max"],
    recommendedTimeoutSeconds: 12,
    consoleUrl: "https://bailian.console.aliyun.com/",
    consoleLabel: "阿里云百炼控制台",
    credentialFields: [
      {
        key: "ALIYUN_LLM_KEY",
        label: "API Key",
        hint: "DashScope / 百炼 API Key",
        sensitive: true,
      },
    ],
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    shortLabel: "DeepSeek",
    description: "高性价比中文理解、百万上下文与结构化总结能力。",
    defaultModel: "deepseek-flash",
    curatedModels: ["deepseek-flash", "deepseek-v4-pro"],
    recommendedTimeoutSeconds: 12,
    consoleUrl: "https://platform.deepseek.com/api_keys",
    consoleLabel: "DeepSeek 开放平台",
    credentialFields: [
      {
        key: "DEEPSEEK_LLM_KEY",
        label: "API Key",
        sensitive: true,
      },
    ],
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    shortLabel: "Gemini",
    description: "百万长上下文与多轮推理能力强，实时会中建议优先选用 flash-lite。",
    defaultModel: "gemini-3.1-flash-lite",
    curatedModels: ["gemini-3.1-flash-lite", "gemini-3.6-flash"],
    recommendedTimeoutSeconds: 22,
    consoleUrl: "https://aistudio.google.com/apikey",
    consoleLabel: "Google AI Studio",
    credentialFields: [
      {
        key: "GEMINI_LLM_KEY",
        label: "API Key",
        sensitive: true,
      },
    ],
  },
  custom: {
    id: "custom",
    label: "自定义 / 更多厂商（OpenAI 兼容）",
    shortLabel: "更多厂商",
    description: "一键接入火山豆包、智谱 GLM、Kimi、OpenRouter 或本地 Ollama / vLLM，支持动态拉取新模型。",
    defaultModel: "",
    curatedModels: [],
    recommendedTimeoutSeconds: 12,
    credentialFields: [
      {
        key: "CUSTOM_LLM_KEY",
        label: "API Key（本地服务可留空或填 not-needed）",
        optional: true,
        sensitive: true,
      },
    ],
  },
};

export const LLM_PROVIDER_LIST: LlmProviderMeta[] = [
  LLM_PROVIDERS.aliyun,
  LLM_PROVIDERS.deepseek,
  LLM_PROVIDERS.gemini,
  LLM_PROVIDERS.custom,
];

export function getLlmProviderMeta(id?: string | null): LlmProviderMeta {
  if (id && Object.prototype.hasOwnProperty.call(LLM_PROVIDERS, id)) {
    return LLM_PROVIDERS[id as LlmProviderId];
  }
  return LLM_PROVIDERS.aliyun;
}

export interface CustomLlmPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  keyHint?: string;
}

export const CUSTOM_LLM_PRESETS: CustomLlmPreset[] = [
  {
    id: "volcengine",
    label: "火山方舟 · 豆包",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-seed-2.0-lite",
    keyHint: "火山方舟 API Key；模型名可填官方 ID 或控制台创建的推理接入点 ID",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-5.3-flash",
  },
  {
    id: "moonshot",
    label: "Moonshot Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "kimi-k3.2-flash",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "google/gemini-3.1-flash-lite",
  },
  {
    id: "mimo",
    label: "小米 MiMo",
    baseUrl: "https://api.xiaomimimo.com/v1",
    model: "mimo-v2.6-flash",
  },
  {
    id: "ollama",
    label: "Ollama（本机）",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen3:8b",
    keyHint: "本地 Ollama 无需真实 Key，可填 not-needed",
  },
];

/* ==========================================================================
   4. UI & Playback Defaults
   ========================================================================== */

export const FLOATING_TINT_OPTIONS = [
  { value: "#f6f5f2", label: "纸白", dark: false },
  { value: "#faf1dc", label: "暖黄", dark: false },
  { value: "#e9eef2", label: "雾蓝", dark: false },
  { value: "#171d22", label: "深墨", dark: true },
] as const;

export const PLAYBACK_BOOST_OPTIONS = [
  { value: 1 as const, label: "原音 1x" },
  { value: 2.5 as const, label: "增强 2.5x" },
  { value: 4 as const, label: "更响 4x" },
] as const;

export const DEFAULT_FLOATING_PREFS: FloatingPreferences = {
  opacity: 90,
  tint: "#f6f5f2",
  fontSize: "medium",
  alwaysOnTop: true,
  contentProtection: true,
  defaultMode: "mini",
  mini: false,
  collapsed: false,
  minimizeMain: true,
  width: 560,
  height: 460,
};

export const DEFAULT_PERSISTED_STATE: PersistedState = {
  schemaVersion: 2,
  theme: "light",
  meetingMode: "in_person",
  railExpanded: true,
  playbackBoost: 1,
  floatingPrefs: DEFAULT_FLOATING_PREFS,
  silenceSeconds: 3,
  suggestionCount: 3,
  asrProvider: "aliyun",
  asrModel: "paraformer-realtime-v2",
  localAsrModel: LOCAL_ASR_DEFAULT_MODEL,
  userRole: "general",
  postMeetingAsrEnabled: true,
  postMeetingAsrModel: "paraformer-v2",
  asrLang: "zh_en",
  aliyunAsrFileHost: "",
  llmProvider: "aliyun",
  llmModel: "qwen-flash",
  customLlmBaseUrl: "",
  customLlmModel: "",
  voiceprintEnabled: true,
  responseTone: "direct",
  customTonePrompt: "",
  audioHpfEnabled: false,
  audioAgcEnabled: false,
  migrationNotices: [],
};

/* ==========================================================================
   5. Formatters & Time / Evidence Helpers
   ========================================================================== */

export function generateDefaultMeetingTitle(now = Date.now()): string {
  const d = new Date(now);
  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = String(d.getHours()).padStart(2, "0");
  const minutes = String(d.getMinutes()).padStart(2, "0");
  return `${year}年${month}月${day}日 ${hours}:${minutes}`;
}

export function formatClock(at: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(at);
}

export function formatShortClock(at: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(at);
}

export function formatTimecode(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const parts = [
    Math.floor(total / 3600),
    Math.floor(total / 60) % 60,
    total % 60,
  ];
  return parts.map((n) => String(n).padStart(2, "0")).join(":");
}

export function formatDateTime(at: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(at);
}

export function formatDateParts(at: number): {
  month: string;
  day: string;
  time: string;
} {
  const d = new Date(at);
  return {
    month: `${d.getMonth() + 1}月`,
    day: String(d.getDate()).padStart(2, "0"),
    time: formatShortClock(at),
  };
}

export function formatDurationSeconds(seconds: number): string {
  const safeSec = Math.max(0, Math.round(seconds));
  if (safeSec < 60) return `${Math.max(1, safeSec)} 秒`;
  const minutes = Math.max(1, Math.round(safeSec / 60));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours} 小时 ${String(remMinutes).padStart(2, "0")} 分`;
}

/**
 * Formats meeting duration safely.
 * Interrupted or completed meetings without `endedAt` derive duration from
 * recorded audio length or last transcript segment — NEVER `Date.now()`.
 */
export function formatDuration(record: MeetingRecord): string {
  if (
    typeof record.endedAt === "number" &&
    Number.isFinite(record.endedAt) &&
    record.endedAt > record.startedAt
  ) {
    return formatDurationSeconds((record.endedAt - record.startedAt) / 1000);
  }

  if (record.status === "active") {
    const elapsedSec = Math.max(1, (Date.now() - record.startedAt) / 1000);
    return formatDurationSeconds(elapsedSec);
  }

  // Fallback 1: recorded audio seconds (merged / mic / system / recordedAudio.durationSec)
  const recordedDurationSec = (
    record as MeetingRecord & { recordedAudio?: { durationSec?: number } }
  ).recordedAudio?.durationSec;
  const audioCandidates = [
    recordedDurationSec,
    record.audioSeconds,
    record.micAudioSeconds,
    record.systemAudioSeconds,
  ].filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  if (audioCandidates.length > 0) {
    return formatDurationSeconds(Math.max(...audioCandidates));
  }

  // Fallback 2: active transcript version or root transcript last segment
  const activeTranscript =
    record.transcriptVersion && record.transcriptVersions?.[record.transcriptVersion]?.transcript?.length
      ? record.transcriptVersions[record.transcriptVersion]!.transcript
      : record.transcript;

  if (activeTranscript && activeTranscript.length > 0) {
    let maxAudioEndMs = 0;
    let maxAt = 0;
    for (const item of activeTranscript) {
      if (typeof item.audioEndMs === "number" && item.audioEndMs > maxAudioEndMs) {
        maxAudioEndMs = item.audioEndMs;
      }
      if (typeof item.at === "number" && item.at > maxAt) {
        maxAt = item.at;
      }
    }
    if (maxAudioEndMs > 0) {
      return formatDurationSeconds(maxAudioEndMs / 1000);
    }
    if (maxAt > record.startedAt) {
      return formatDurationSeconds((maxAt - record.startedAt) / 1000);
    }
  }

  return "不足 1 分钟";
}

export function formatSpeakerDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  return `${Math.floor(totalSeconds / 60)} 分 ${String(totalSeconds % 60).padStart(2, "0")} 秒`;
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = size;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = value >= 100 || index === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function normalizeEvidenceMarkers(text: string): string {
  let s = text
    .replace(/［/g, "[")
    .replace(/］/g, "]");

  // Only normalize full-width brackets that actually wrap an evidence marker,
  // preserving normal Chinese section headings like 【核心结论】.
  s = s.replace(/【(\s*证据\s+[^】]+)】/g, "[$1]");

  // Unwrap outer nested brackets wrapping one or more evidence markers
  s = s.replace(/\[\s*(?:\[证据\s+[^\]]+\]\s*[,，、]?\s*)+\]/g, (block) => {
    const items = block.match(/\[证据\s+[^\]]+\]/g);
    return items ? " " + items.join(" ") : block;
  });

  s = s.replace(/\[\s*(\[证据\s+[^\]]+\])\s*\]/g, " $1");
  return s;
}

/**
 * Strips inline `[证据 id=... t=...]` and `[证据 待确认]` markers for clean copy/export
 * while preserving Markdown task checkboxes (`- [ ] `) and `【标题】` headings.
 */
export function stripEvidenceMarkers(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const processedLines = lines.map((line) => {
    let prefix = "";
    let body = line;
    const taskMatch = line.match(/^(\s*[-*+]\s+\[[ xX]\]\s+)/);
    if (taskMatch) {
      prefix = taskMatch[1];
      body = line.slice(prefix.length);
    }

    let cleaned = normalizeEvidenceMarkers(body);
    cleaned = cleaned.replace(
      /(?:\[|［|【)证据\s+(?:id=[^\s\]］】]+(?:\s+t=[^\]］】]+)?|待确认)(?:\]|］|】)/g,
      " ",
    );
    while (/(?:\[|［)[\s,，、]*(?:\]|］)/.test(cleaned)) {
      cleaned = cleaned.replace(/(?:\[|［)[\s,，、]*(?:\]|］)/g, " ");
    }
    cleaned = cleaned
      .replace(/[ \t]+([，。；、：！？,.!?])/g, (_match, p1: string) => p1)
      .replace(/[ \t]+/g, " ")
      .trimEnd();

    return prefix + cleaned;
  });

  return processedLines.join("\n").replace(/^\n+|\n+$/g, "");
}

/* ==========================================================================
   6. Suggestion, Speaker & Transcript Pure Helpers
   ========================================================================== */

/** Conservative fallback: missing level defaults to `clarify`, never `grounded`. */
export function suggestionLevelOf(
  suggestion: Suggestion,
): "grounded" | "advisory" | "clarify" {
  if (
    suggestion.level === "grounded" ||
    suggestion.level === "advisory" ||
    suggestion.level === "clarify"
  ) {
    return suggestion.level;
  }
  if (suggestion.grounded === true) return "grounded";
  return "clarify";
}

/** Identifies a manual AskDock Q&A batch so UI renders a distinct QuestionAnswerCard. */
export function isAskAnswerBatch(batch: SuggestionBatch): boolean {
  if (batch.runtime?.trigger === "ask") return true;
  if (batch.id.startsWith("answer-")) return true;
  if (
    batch.suggestions.length === 1 &&
    /^你的问题[：:]/.test(batch.suggestions[0]?.intent || "")
  ) {
    return true;
  }
  return false;
}

export function extractAskQuestion(intent?: string): string {
  return String(intent || "")
    .replace(/^你的问题[：:]\s*/, "")
    .trim();
}

const SPEAKER_COLORS = [
  "var(--speaker-1)",
  "var(--speaker-2)",
  "var(--speaker-3)",
  "var(--speaker-4)",
  "var(--speaker-5)",
  "var(--speaker-6)",
];

export function speakerColor(
  key: string | null | undefined,
  isMine: boolean,
): string {
  if (isMine) return "var(--accent)";
  if (!key) return "var(--text-muted)";
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return SPEAKER_COLORS[hash % SPEAKER_COLORS.length];
}

export function meetingStats(record: MeetingRecord): {
  speakers: number;
  suggestions: number;
  transcript: number;
} {
  if (
    record.summary &&
    record.transcript.length === 0 &&
    record.batches.length === 0
  ) {
    return {
      speakers: record.summary.speakerCount,
      suggestions: record.summary.suggestionCount,
      transcript: record.summary.transcriptCount,
    };
  }
  const speakers = new Set(
    record.transcript
      .filter((item) => item.isFinal)
      .map((item) => item.speakerId || `name:${item.speaker}`),
  ).size;
  const suggestions = record.batches.reduce(
    (total, batch) => total + batch.suggestions.length,
    0,
  );
  return {
    speakers,
    suggestions,
    transcript: record.transcript.filter((item) => item.isFinal).length,
  };
}

export interface FixedMenuPosition {
  x: number;
  y: number;
  openAbove: boolean;
}

export function placeFixedMenu(
  rect: Pick<DOMRect, "left" | "top" | "bottom">,
  opts: { width?: number; estimatedHeight?: number } = {},
): FixedMenuPosition {
  const width = opts.width ?? 252;
  const estimatedHeight = opts.estimatedHeight ?? 240;
  const pad = 8;
  const x = Math.min(
    Math.max(pad, rect.left),
    Math.max(pad, window.innerWidth - width - pad),
  );
  const spaceBelow = window.innerHeight - rect.bottom - pad;
  const spaceAbove = rect.top - pad;
  const need = Math.min(estimatedHeight, window.innerHeight * 0.7);
  const openAbove =
    spaceBelow < Math.min(need, 190) && spaceAbove > spaceBelow;
  const y = openAbove ? Math.max(pad, rect.top - 4) : rect.bottom + 4;
  return { x, y, openAbove };
}

export function fixedMenuStyle(pos: FixedMenuPosition): {
  left: number;
  top: number;
  transform?: string;
  maxHeight?: string;
} {
  const maxAbove = Math.max(140, pos.y - 8);
  return {
    left: pos.x,
    top: pos.y,
    transform: pos.openAbove ? "translateY(-100%)" : undefined,
    maxHeight: pos.openAbove ? `min(70vh, ${maxAbove}px)` : undefined,
  };
}

const PAUSE_BREAK_MS = 3000;
const MS_PER_CHAR = 200;
const LINE_KEEP_ALONE_CHARS = 24;

export function joinSpeech(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  const needSpace =
    /[A-Za-z0-9]$/.test(left) && /^[A-Za-z0-9]/.test(right);
  return needSpace ? `${left} ${right}` : `${left}${right}`;
}

function hasPauseBetween(
  previous: { at: number },
  current: { at: number; text: string },
): boolean {
  const spoken = current.text.length * MS_PER_CHAR;
  return current.at - previous.at - spoken >= PAUSE_BREAK_MS;
}

export function mergeConsecutiveTranscript(
  items: TranscriptItem[],
  speakerKey: (item: TranscriptItem) => string = (item) =>
    item.speakerId || `name:${item.speaker}`,
): DisplayUtterance[] {
  const result: DisplayUtterance[] = [];
  const asSegment = (item: TranscriptItem) => ({
    id: item.id,
    text: item.text,
    at: item.at,
    audioStartMs: item.audioStartMs,
    audioEndMs: item.audioEndMs,
  });

  for (const item of items) {
    if (!item.isFinal) {
      result.push({
        ...item,
        segmentIds: [item.id],
        segments: [asSegment(item)],
      });
      continue;
    }
    const prev = result[result.length - 1];
    const curKey = speakerKey(item);
    const prevKey = prev ? speakerKey(prev) : null;
    if (prev?.isFinal && prevKey && prevKey === curKey) {
      prev.text = joinSpeech(prev.text, item.text);
      prev.segmentIds.push(item.id);
      prev.segments.push(asSegment(item));
      prev.speaker = item.speaker;
      prev.speakerId = item.speakerId;
    } else {
      result.push({
        ...item,
        segmentIds: [item.id],
        segments: [asSegment(item)],
      });
    }
  }
  return result;
}

export interface GroupedTranscriptLine {
  id: string;
  ids: string[];
  text: string;
  at: number;
  audioStartMs?: number | null;
  audioEndMs?: number | null;
}

export function groupSegmentsByPause(
  segments: DisplayUtterance["segments"],
): GroupedTranscriptLine[] {
  const lines: GroupedTranscriptLine[] = [];
  let previous: { at: number; text: string } | null = null;
  for (const segment of segments) {
    const last = lines[lines.length - 1];
    const substantial =
      segment.text.length >= LINE_KEEP_ALONE_CHARS ||
      (previous?.text.length ?? 0) >= LINE_KEEP_ALONE_CHARS;
    if (
      last &&
      previous &&
      !substantial &&
      !hasPauseBetween(previous, segment)
    ) {
      last.text = joinSpeech(last.text, segment.text);
      last.ids.push(segment.id);
      if (segment.audioStartMs != null) {
        last.audioStartMs =
          last.audioStartMs == null
            ? segment.audioStartMs
            : Math.min(last.audioStartMs, segment.audioStartMs);
      }
      if (segment.audioEndMs != null) {
        last.audioEndMs =
          last.audioEndMs == null
            ? segment.audioEndMs
            : Math.max(last.audioEndMs, segment.audioEndMs);
      }
    } else {
      lines.push({ ...segment, ids: [segment.id] });
    }
    previous = segment;
  }
  return lines;
}

export function replaceTranscriptLineText(
  items: TranscriptItem[],
  ids: string[],
  nextText: string,
): TranscriptItem[] {
  const idSet = new Set(ids);
  const selected = items.filter((item) => idSet.has(item.id));
  if (!selected.length) return items;
  const anchor = selected[0];
  const starts = selected
    .map((item) => item.audioStartMs)
    .filter((value): value is number => value != null && Number.isFinite(value));
  const ends = selected
    .map((item) => item.audioEndMs)
    .filter((value): value is number => value != null && Number.isFinite(value));
  const merged: TranscriptItem = {
    ...anchor,
    text: nextText,
    at: Math.max(...selected.map((item) => item.at)),
    audioStartMs: starts.length ? Math.min(...starts) : anchor.audioStartMs,
    audioEndMs: ends.length ? Math.max(...ends) : anchor.audioEndMs,
  };
  return items.flatMap((item) => {
    if (!idSet.has(item.id)) return [item];
    return item.id === anchor.id ? [merged] : [];
  });
}

export function preferredOtherSpeakerId(
  speakerIds: string[],
  names: Record<string, string>,
  meIds: Set<string>,
  currentId: string | null,
): string | null {
  const candidates = speakerIds.filter(
    (id) => id && id !== currentId && !meIds.has(id),
  );
  if (candidates.includes("other")) return "other";
  const namedOther = candidates.find(
    (id) => names[id] === "对方" || names[id] === "对方（系统）",
  );
  if (namedOther) return namedOther;
  return candidates[0] || null;
}
