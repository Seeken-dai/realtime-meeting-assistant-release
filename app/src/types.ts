export type Screen =
  | "home"
  | "prepare"
  | "meeting"
  | "history"
  | "history-detail"
  | "projects"
  | "knowledge"
  | "glossary"
  | "settings";

export interface BackgroundTaskInfo {
  key: string;
  type: "minutes" | "diarize" | "test_llm" | "test_asr";
  targetId?: string;
  title?: string;
  status: "running" | "success" | "error";
  message?: string;
  startedAt: number;
}

export type UserRole = "general" | "product" | "engineering" | "qa" | "design" | "sales" | "project" | "operations";

export type MeetingScene = "general" | "sales" | "requirements";

export type ResponseTone =
  | "direct"
  | "business"
  | "challenger"
  | "collaborative"
  | "custom";

export type RewriteSuggestionMode = "shorter" | "softer" | "firmer";

export type AssistMode = "spec" | "gap" | "reply";

export interface ResponseToneMeta {
  label: string;
  short: string;
  description: string;
}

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

export interface SceneRecommendation {
  scene: MeetingScene;
  label: string;
  reason: string;
  confidence: "high" | "medium" | "low";
}

export interface RuntimeConfigSnapshot {
  provider: string;
  model: string;
  asrProvider: string;
  asrModel?: string;
  asrLang: string;
  timeoutSeconds: number;
  suggestionCount: number;
  silenceSeconds: number;
  glossaryStatus: string;
  glossaryCount: number;
  responseTone?: ResponseTone;
  customTonePrompt?: string;
}

export interface InputDevice {
  index: number;
  name: string;
  channels: number;
  sampleRate: number;
  isDefault: boolean;
}

export interface TranscriptItem {
  id: string;
  speaker: string;
  speakerId?: string | null;
  text: string;
  isFinal: boolean;
  at: number;
  /** 相对本场录音起点的毫秒数；用于回放跳转和播放跟随。 */
  audioStartMs?: number | null;
  audioEndMs?: number | null;
}

/**
 * 说话人档案。
 *
 * ⚠️ 归属存在 speakerId 上而不是每条发言里：重命名/合并要一次性
 * 作用于该说话人的【全部历史与后续发言】（PRD SPK-2）。
 * mergedInto 用于把误分的两个编号指向同一人，保留原编号以便撤销。
 */
export interface SpeakerProfile {
  id: string;
  name: string;
  isMe: boolean;
  mergedInto?: string | null;
}

export interface ReferenceHit {
  source: string;
  text: string;
}

export interface Suggestion {
  intent: string;
  script: string;
  grounded?: boolean;
  level?: "grounded" | "advisory" | "clarify";
  references?: string[];
  /** 已在本次检索候选原文中逐字核验通过的证据 */
  evidence?: Array<{ source: string; quote: string }>;
  /** 用户当时采纳了这条话术（每批单选） */
  adopted?: boolean;
  /** 程序化校验的改判理由（如"引用了未检索到的文档"），需展示给用户 */
  notice?: string;
  /** 命中内部资料/承诺性表述的提醒（标注而非拦截） */
  sensitive?: string;
  /** 场景化分类；缺省时按通用场景兼容渲染。 */
  category?: string;
  /** 建议卡片模式：spec 规格核对 / gap 缺口风险提醒 / reply 直接回应。 */
  assistMode?: AssistMode | "";
}

/**
 * 生成一批建议时实际送给模型的上下文范围。
 * wall* 使用 Unix 毫秒；audio* 使用本场录音起点的毫秒数。
 * 旧会议没有这个字段，界面会按批次生成时间回退到近似定位。
 */
export interface SuggestionContextRange {
  wallStartAt?: number | null;
  wallEndAt?: number | null;
  audioStartMs?: number | null;
  audioEndMs?: number | null;
  approximate?: boolean;
}

export interface SuggestionBatch {
  id: string;
  suggestions: Suggestion[];
  hits: ReferenceHit[];
  elapsed: number;
  at: number;
  /** 本批建议所依据的转写上下文范围（旧批次可缺省）。 */
  context?: SuggestionContextRange | null;
  /** 触发本批建议的对方核心原话锚点（≤48 字），用于会中一眼对应话题。 */
  triggerExcerpt?: string;
  /**
   * 本批生成失败（模型没吐出合法 JSON，重试后仍失败）。
   * ⚠️ 失败必须显式表达，绝不能把模型原始输出伪装成一条建议 —— 用户会
   *    照着念出去。raw 只进诊断区，不进话术位。
   */
  parseError?: {
    message: string;
    raw?: string;
    kind?: string;
    retryable?: boolean;
    attempts?: number;
    timeoutSeconds?: number | null;
    timeoutStage?: string | null;
    provider?: string;
    model?: string;
    cause?: string;
  };
  /** 流式渐进出卡中（已吐出部分建议，仍在接收剩余条数）。 */
  streaming?: boolean;
  /** 本批预期建议条数（用于流式出卡进度提示）。 */
  expectedCount?: number;
  /** 诊断用：实际模型、触发方式、超时阶段和生成期间合并的新上下文次数。 */
  runtime?: {
    provider?: string;
    model?: string;
    tone?: string;
    elapsed?: number;
    firstLatency?: number | null;
    streamedCount?: number;
    hasBrief?: boolean;
    hasNotes?: boolean;
    trigger?: string;
    timeoutStage?: string | null;
    errorKind?: string;
    retryable?: boolean;
    attempts?: number;
    timeoutSeconds?: number | null;
    mergeCount?: number;
    contextChars?: number;
  };
}

export interface Project {
  id: string;
  name: string;
  note: string;
  createdAt: number;
  updatedAt: number;
  documentCount: number;
  meetingCount: number;
}

export interface KnowledgeDocument {
  id: string;
  projectId: string | null;
  name: string;
  path: string;
  addedAt: number;
  exists: boolean;
  size: number;
  modifiedAt: number;
}

/**
 * 专有名词（ASR 热词）。
 * projectId === null → 通用词库；非空 → 绑定项目。
 * 开会时合并「通用 + 本场项目」；仅支持热词的 ASR/模型会实际下发。
 */
export interface GlossaryTerm {
  id: string;
  term: string;
  weight: number;
  projectId: string | null;
  note: string;
  createdAt: number;
  updatedAt: number;
  /** 开会合并结果里标记来源 */
  scope?: "general" | "project";
}

/** 会议知识范围快照（存路径，保证文档变动后历史仍可回溯） */
export interface MeetingDocument {
  id: string;
  name: string;
  path: string;
}

export type TranscriptVersionKind = "realtime" | "offline";

export interface MeetingTranscriptVersion {
  transcript: TranscriptItem[];
  speakers: SpeakerProfile[];
  generatedAt: number;
  asrModel?: string;
  /** 用户最后一次修改该版本正文的时间；用于判断既有纪要是否已过期。 */
  editedAt?: number;
  /** 会后可读性校对的可追溯结果；实时版本通常没有此字段。 */
  cleanup?: {
    status: "skipped" | "ok" | "failed";
    changed: number;
    fallbackChunks: number[];
    chunks: number;
    elapsedSec?: number | null;
    provider?: string | null;
    model?: string | null;
    reason?: string | null;
  };
}

export interface MeetingMinutes {
  notesUpdatedAt?: number | null;
  content: string;
  generatedAt: number;
  sourceVersion: TranscriptVersionKind;
}

export interface MeetingRecord {
  notesMarkdown?: string;
  notesUpdatedAt?: number;
  id: string;
  title: string;
  startedAt: number;
  endedAt?: number;
  /**
   * active 只在本次运行、桥接子进程还活着时成立。
   * interrupted = 上次运行没能正常结束、启动时被收尾的残留（见
   * meeting-store.cjs finalizeOrphanedMeetings）。
   */
  status: "active" | "completed" | "interrupted";
  /** 旧会议没有场景时按通用场景展示。 */
  scene?: MeetingScene;
  responseTone?: ResponseTone;
  customTonePrompt?: string;
  runtimeConfig?: RuntimeConfigSnapshot | null;
  /** 线上记录才使用独立麦克风/系统回环音轨；旧记录默认为线下兼容模式。 */
  meetingMode?: "in_person" | "online";
  projectId?: string | null;
  projectName?: string | null;
  transcript: TranscriptItem[];
  batches: SuggestionBatch[];
  documents?: MeetingDocument[];
  speakers?: SpeakerProfile[];
  /** 当前查看/编辑的转写版本；旧记录默认 realtime。 */
  transcriptVersion?: TranscriptVersionKind;
  /** 运行会后处理后才出现；两个版本各自保留人工改名、合并和逐段改派。 */
  transcriptVersions?: Partial<
    Record<TranscriptVersionKind, MeetingTranscriptVersion>
  >;
  /** AI 生成并本地持久化的 Markdown 会议纪要。 */
  minutes?: MeetingMinutes | null;
  /** 录音文件（边录边写，崩溃也不丢） */
  audioPath?: string | null;
  audioSeconds?: number | null;
  micAudioPath?: string | null;
  micAudioSeconds?: number | null;
  systemAudioPath?: string | null;
  systemAudioSeconds?: number | null;
  /** 本场热词同步结果；只存状态、词数和词表 ID，不存密钥。 */
  hotwords?: {
    status: "pending" | "empty" | "loaded" | "degraded" | "unsupported";
    count: number;
    vocabularyId?: string | null;
    reason?: string | null;
  };
  /** 最近一次桥接/音频/服务错误；用于异常退出后在历史页恢复上下文。 */
  lastError?: {
    stage: string;
    message: string;
    at: number;
    provider?: string;
    model?: string;
    kind?: string;
    timeoutStage?: string;
    cause?: string;
    attempts?: number;
    timeoutSeconds?: number;
    retryable?: boolean;
  };
  summary?: {
    transcriptCount: number;
    speakerCount: number;
    suggestionCount: number;
  };
}

export interface MeetingEvent {
  type: string;
  [key: string]: unknown;
}

export interface VoiceprintEnrollEvent {
  type: "voiceprint_enroll";
  event: "enroll_status" | "enroll_level" | string;
  status?: "starting" | "recording" | "completed" | "error";
  prompt?: string;
  elapsed?: number;
  total?: number;
  level?: number;
  path?: string;
  seconds?: number;
  peak?: number;
  mean?: number;
  enrollSegments?: number;
  warning?: string | null;
  message?: string;
}

export type FloatingDefaultMode = "mini" | "standard" | "last";

export interface FloatingPreferences {
  opacity: number;
  tint: string;
  fontSize: "small" | "medium" | "large";
  alwaysOnTop: boolean;
  contentProtection: boolean;
  /** 打开悬浮窗时的默认形态：mini 迷你模式 / standard 标准模式 / last 记住上次形态。 */
  defaultMode?: FloatingDefaultMode;
  mini: boolean;
  collapsed: boolean;
  /** 打开悬浮窗时是否自动收起主窗口，关闭悬浮窗后自动还原（默认 true）。 */
  minimizeMain?: boolean;
  /** 用户调整后记住的展开态宽度（默认 560）。 */
  width?: number;
  /** 用户调整后记住的展开态高度（默认 460）。 */
  height?: number;
}

export type AsrProviderId = "aliyun" | "xfyun-llm" | "local";
export type LlmProviderId =
  | "aliyun"
  | "gemini"
  | "deepseek"
  | "custom";

export interface PersistedState {
  schemaVersion?: number;
  theme: "light" | "dark";
  /** 线下：单麦克风 + 说话人识别；线上：麦克风/系统播放双通道。 */
  meetingMode?: "in_person" | "online";
  selectedDevice?: number;
  /** 优先按名称匹配麦克风，找不到时回退 selectedDevice 或系统默认。 */
  selectedDeviceName?: string;
  railExpanded?: boolean;
  playbackBoost?: 1 | 2.5 | 4;
  floatingPrefs?: FloatingPreferences;
  /** 对方停顿几秒触发自动建议，统一默认 3。 */
  silenceSeconds: number;
  /** 每批建议条数，默认 3。 */
  suggestionCount: number;
  /** 实时转写供应商：aliyun | xfyun-llm | local */
  asrProvider?: AsrProviderId | string;
  /** 实时转写模型（如 paraformer-realtime-v2 / fun-asr-realtime / qwen-audio-3.1-asr-flash-streaming） */
  asrModel?: string;
  localAsrModel?: string;
  postMeetingAsrEnabled?: boolean;
  postMeetingAsrModel?: string;
  /**
   * 识别语种：zh（中文）/ en（英文）/ zh_en（中英混用，默认）。
   * 限制自动识语种串出日文等；下场会议生效。
   */
  asrLang?: "zh" | "en" | "zh_en";
  /** 阿里云会后文件转写可选公网/内网文件服务地址（明文非密钥） */
  aliyunAsrFileHost?: string;
  /** 对话模型供应商：aliyun | deepseek | gemini | custom */
  llmProvider?: LlmProviderId | string;
  llmModel?: string;
  /** 自定义 OpenAI 兼容服务 Base URL（明文非密钥） */
  customLlmBaseUrl?: string;
  /** 自定义 OpenAI 兼容模型 ID（明文非密钥） */
  customLlmModel?: string;
  /** 会中/会后启用本地声纹认「我」（PRD SPK-6，默认 true） */
  voiceprintEnabled?: boolean;
  userRole?: UserRole;
  /** 话术应答风格 */
  responseTone?: ResponseTone;
  /** 自定义话术风格补充指令 */
  customTonePrompt?: string;
  /** 实验性：130Hz 数字高通滤波抗低频风噪（默认 false） */
  audioHpfEnabled?: boolean;
  /** 实验性：平滑自动增益控制（AGC）与软限幅（默认 false） */
  audioAgcEnabled?: boolean;
  /** v1 -> v2 自动迁移提示，用户确认后可清空 */
  migrationNotices?: string[];
}

/** 设置页凭证字段状态（敏感密钥只回传打码预览；非敏感 ID 如 App ID 明文可见） */
export interface SecretFieldStatus {
  configured: boolean;
  preview: string;
  source: "app" | "config" | null;
  sensitive?: boolean;
  plainValue?: string;
}

export interface SecretsStatus {
  encryptionAvailable: boolean;
  storageMode: "safeStorage" | "plaintext";
  fields: Record<string, SecretFieldStatus>;
}

/** 展示用：连续同说话人 final 合并后的气泡 */
export interface DisplayUtterance extends TranscriptItem {
  /** 合并进来的原始段落 id，改派时整组一起动 */
  segmentIds: string[];
  /**
   * 合并前的原始段落，按停顿分行渲染用。
   * ⚠️ 只合并文本会把"说了两句、中间停了 5 秒"压成一整坨，读的人分不出
   *    节奏。保留分段并携带时间，展示时才能按停顿断行。
   */
  segments: Array<{
    id: string;
    text: string;
    at: number;
    audioStartMs?: number | null;
    audioEndMs?: number | null;
  }>;
}

/** 三类服务各自的状态（PRD §6.0 要求分区诊断，故障能定位到具体环节） */
export interface ServiceStatus {
  asr: {
    provider: string;
    label: string;
    model?: string | null;
    ok: boolean;
    keyVar: string | null;
    /** 所有可选 ASR 供应商 id，供设置页下拉 */
    options?: string[];
    supportsHotwords?: boolean;
    supportsLang?: boolean;
  };
  llm: {
    provider: string;
    ok: boolean;
    label?: string;
    model?: string;
    baseUrl?: string;
    /** SET-7：实际生效的凭证变量名，避免静默回退误导用户 */
    keyVar: string | null;
    keyPreview: string | null;
    message?: string;
  };
  retrieval: { backend: string; label: string; ok: boolean; note: string };
  providers: Array<{ id: string; label: string; model: string | null }>;
}

export interface LlmTestResult {
  ok: boolean;
  verdict?: "pass" | "warning" | "high_risk";
  targetSeconds?: number;
  label?: string;
  model?: string;
  elapsed?: number;
  reply?: string;
  message?: string;
  hint?: string;
}

export interface BenchResult {
  /** current = 只测当前供应商；all = 对比全部已配置 */
  scope?: "current" | "all";
  results: Array<{
    provider: string;
    label: string;
    model: string;
    ok: boolean;
    score: number;
    timeouts: number;
    samples: number;
    passed: number;
    successes: number;
    avg: number | null;
    max: number | null;
    error: string | null;
  }>;
  fastest: { provider: string; label: string; avg: number } | null;
  targetSeconds: number;
}

/** 读取供应商目录并验证当前模型；目录不可用时回退到候选模型探测。 */
export interface ProbeResult {
  provider: string;
  ok: boolean;
  label?: string;
  message?: string;
  source?: "catalog" | "fallback";
  catalogCount?: number;
  discoveryError?: string;
  results?: Array<{
    model: string;
    ok: boolean;
    elapsed?: number;
    verified?: boolean;
    source?: "catalog" | "probe" | "fallback";
    error?: string;
    hint?: string;
  }>;
  fastest?: { model: string; elapsed: number } | null;
}

export interface AsrTestResult {
  provider: string;
  ok: boolean;
  label?: string;
  elapsed?: number;
  message?: string;
}

export interface LocalAsrModelStatus {
  id: string;
  label: string;
  description: string;
  arch?: string | null;
  sizeBytes: number;
  installed: boolean;
  hasDownload: boolean;
  action: "installing" | "removing" | null;
  downloadedBytes: number;
  activeMirror?: string | null;
  inUse: boolean;
}

/** 本机数据占用情况（SET-4） */
export interface DataInfo {
  root: string;
  dbPath: string;
  recordingsDir: string;
  dbBytes: number;
  audioBytes: number;
  audioCount: number;
}

export interface AppVersionInfo {
  version: string;
  isPackaged?: boolean;
  platform?: string;
  arch?: string;
  electronVersion?: string;
  nodeVersion?: string;
  chromeVersion?: string;
}

export interface DesktopBridge {
  runtimeStatus(): Promise<{
    desktop: boolean;
    appVersion?: string;
    pythonReady: boolean;
    bridgeReady: boolean;
    configPresent: boolean;
    activeMeetingId?: string | null;
  }>;
  getAppVersion?(): Promise<AppVersionInfo>;
  getActiveMeeting?(): Promise<{ active: boolean; meetingId: string | null }>;
  listInputDevices(): Promise<{ type: "devices"; devices: InputDevice[] }>;
  testInputDevice(device: number): Promise<{ ok: boolean }>;
  startMeeting(options: {
    /** 用于决定录音落盘路径 */
    meetingId?: string;
    device?: number;
    meetingMode?: "in_person" | "online";
    scene?: MeetingScene;
    userRole?: UserRole;
    responseTone?: ResponseTone;
    customTonePrompt?: string;
    /** 本场归属项目：用于合并项目专有名词 */
    projectId?: string | null;
    provider?: string;
    llmModel?: string;
    asrProvider?: string;
    asrModel?: string;
    /** 识别语种：zh / en / zh_en */
    asrLang?: string;
    /** false 时不附带声纹注册文件 */
    voiceprint?: boolean;
    enrollWav?: string;
    /** 设置页「建议触发」：对方停顿多久后给建议 / 每批几条 */
    silenceSeconds?: number;
    suggestionCount?: number;
    /** 实验性收音优化 */
    audioHpfEnabled?: boolean;
    audioAgcEnabled?: boolean;
    /** 本场会议的知识范围。必须显式传（哪怕空数组），否则会退回全局库 */
    documents?: MeetingDocument[];
    /** 最近一次会前后台准备耗时，仅进入匿名启动指标。 */
    warmupElapsedMs?: number;
    /** 会前待命 Bridge 的作用域键；点击开始时必须与准备请求一致。 */
    preparationKey?: string;
  }): Promise<{ ok: boolean; reused?: boolean; ready?: boolean }>;
  /** 在会前页启动实际 Bridge 并停在 ready；不打开音频源、不开始计时。 */
  prepareMeeting?(options: Parameters<DesktopBridge["startMeeting"]>[0]): Promise<{
    ok: boolean;
    reason?: string;
    reused?: boolean;
    ready?: boolean;
  }>;
  discardMeetingPreparation?(preparationKey?: string): Promise<{
    ok: boolean;
    discarded?: boolean;
  }>;
  /** 会前预热：导入重依赖、预同步热词（不打开麦克风） */
  warmupMeeting(options?: {
    projectId?: string | null;
    asrProvider?: string;
    asrModel?: string;
  }): Promise<{
    ok: boolean;
    vocabularyId?: string | null;
    termCount?: number;
    elapsedMs?: number;
    steps?: Array<{ name: string; ok: boolean; message?: string }>;
    error?: string | null;
    cached?: boolean;
    reused?: boolean;
    warning?: string | null;
  }>;
  /** 准备完成后正式开麦/录音；会议计时应从此后的 listening 起算 */
  beginMeetingRecording(): Promise<{ ok: boolean; reason?: string }>;
  recommendMeetingScene(input: {
    title: string;
    projectName?: string | null;
    documentNames?: string[];
  }): Promise<SceneRecommendation>;
  setMeetingControls(controls: {
    recordingPaused?: boolean;
    suggestionsPaused?: boolean;
  }): Promise<{ ok: boolean }>;
  /** ok=false 表示没有在跑的桥接进程，调用方需自行做本地收尾 */
  stopMeeting(): Promise<{ ok: boolean; reason?: string }>;
  ask(question: string): Promise<{ ok: boolean }>;
  /** 手动索取一批建议，绕过自动建议的冷却/增量闸门；可选指定 spec/gap/reply 意图模式 */
  suggestNow(mode?: AssistMode): Promise<{ ok: boolean }>;
  /** 会中实时热切换应答风格 */
  setMeetingTone(
    tone: ResponseTone,
    customTonePrompt?: string,
  ): Promise<{ ok: boolean }>;
  /** 记录本轮已采纳话术（供下轮去重，并同步主窗口与悬浮窗） */
  adoptSuggestion(payload: {
    batchId: string;
    position: number;
    intent?: string;
    script?: string;
  }): Promise<{ ok: boolean }>;
  /** 单条话术快速换个说法（更精简/更委婉/更坚定） */
  rewriteSuggestion(payload: {
    batchId: string;
    position: number;
    script: string;
    intent?: string;
    mode: RewriteSuggestionMode;
    level?: Suggestion["level"];
    hits?: ReferenceHit[];
    references?: string[];
    evidence?: Suggestion["evidence"];
  }): Promise<{ ok: boolean }>;
  setMeSpeaker(speakerId: string | null): Promise<{ ok: boolean }>;
  correctLiveSpeaker(meetingId: string, utteranceIds: string[], isMe: boolean): Promise<{ ok: boolean }>;
  voiceprintStatus(): Promise<{
    ok: boolean;
    path?: string;
    /** 全部样本合计时长（多段注册） */
    seconds?: number;
    bytes?: number;
    mtime?: number;
    message?: string;
    samples?: Array<{
      index: number;
      path: string;
      seconds: number;
      bytes: number;
      mtime: number;
    }>;
    sampleCount?: number;
    totalSeconds?: number;
  }>;
  enrollVoiceprint(options?: {
    clip?: { meetingId: string; startMs: number; endMs: number };
    seconds?: number;
    device?: number;
    /** 默认追加一段；传 false 表示清空重来 */
    append?: boolean;
  }): Promise<{ ok: boolean; path?: string }>;
  cancelVoiceprintEnroll(): Promise<{ ok: boolean; reason?: string }>;
  clearVoiceprint(): Promise<{ ok: boolean; message?: string }>;
  removeLastVoiceprintSample(): Promise<{
    ok: boolean;
    remaining?: number;
    message?: string;
  }>;
  listMeetingRecords(): Promise<MeetingRecord[]>;
  listMeetingSummaries?(options?: {
    query?: string;
    limit?: number;
    cursor?: { startedAt: number; id: string } | null;
  }): Promise<{
    records: MeetingRecord[];
    nextCursor: { startedAt: number; id: string } | null;
  }>;
  loadMeetingRecord(id: string): Promise<MeetingRecord | null>;
  saveMeetingRecord(record: MeetingRecord): Promise<MeetingRecord>;
  saveMeetingDelta(
    delta: import("./meeting-incremental").MeetingDelta,
  ): Promise<{ ok: boolean }>;
  deleteMeetingRecords(ids: string[]): Promise<{
    ok: boolean;
    canceled?: boolean;
    deleted: number;
    audioDeleted?: number;
  }>;
  saveMeetingDocuments(
    meetingId: string,
    documents: MeetingDocument[],
  ): Promise<{ ok: boolean }>;
  exportMeetingRecord(
    id: string,
    format: "md" | "txt",
    options?: { transcriptVersion?: TranscriptVersionKind },
  ): Promise<{ ok: boolean; canceled?: boolean; path?: string }>;
  exportMeetingMinutes(
    id: string,
  ): Promise<{ ok: boolean; canceled?: boolean; path?: string; message?: string }>;
  listProjects(): Promise<Project[]>;
  saveProject(project: {
    id?: string;
    name: string;
    note?: string;
  }): Promise<Project>;
  deleteProject(id: string): Promise<{ ok: boolean }>;
  listGlossaryTerms(
    scope?: "general" | "all" | string,
  ): Promise<GlossaryTerm[]>;
  saveGlossaryTerm(term: {
    id?: string;
    term: string;
    weight?: number;
    projectId?: string | null;
    note?: string;
  }): Promise<GlossaryTerm>;
  deleteGlossaryTerm(id: string): Promise<{ ok: boolean }>;
  listGlossaryTermsForMeeting(
    projectId?: string | null,
  ): Promise<GlossaryTerm[]>;
  getProjectDocuments(projectId: string): Promise<string[]>;
  setProjectDocuments(
    projectId: string,
    docIds: string[],
  ): Promise<{ ok: boolean }>;
  listDocuments(projectId?: string | null): Promise<KnowledgeDocument[]>;
  pickDocuments(
    projectId?: string | null,
  ): Promise<{
    added: number;
    touchedIds?: string[];
    discoveredCount?: number;
    documents: KnowledgeDocument[];
    errors?: Array<{ name: string; message: string }>;
  }>;
  pickDocumentFolder(
    projectId?: string | null,
  ): Promise<{
    added: number;
    touchedIds?: string[];
    discoveredCount?: number;
    documents: KnowledgeDocument[];
    errors?: Array<{ name: string; message: string }>;
  }>;
  getPathForFile?(file: File): string;
  addDocumentPaths(
    filePaths: string[],
    projectId?: string | null,
  ): Promise<{
    added: number;
    touchedIds?: string[];
    discoveredCount?: number;
    documents: KnowledgeDocument[];
    errors?: Array<{ name: string; message: string }>;
  }>;
  removeDocument(id: string): Promise<{ ok: boolean }>;
  clearMissingDocuments?(): Promise<{ ok: boolean; removedCount: number }>;
  renameDocument(id: string, name: string): Promise<{ ok: boolean }>;
  loadMeetingAudio(
    id: string,
  ): Promise<{ ok: boolean; audioUrl?: string; seconds?: number; message?: string }>;
  onPostProgress(listener: (task: BackgroundTaskInfo) => void): () => void;
  diarizeMeeting(
    id: string,
    opts?: {
      automatic?: boolean;
      asrModel?: string;
      enrollWav?: string;
      voiceprint?: boolean;
      meThreshold?: number;
      clusterThreshold?: number;
      speakerCount?: number;
      /** 会后整理时覆盖会议保存的 LLM 配置；不传则沿用会议运行时配置。 */
      provider?: string;
      model?: string;
      cleanTranscript?: boolean;
    },
  ): Promise<{
    ok: boolean;
    message?: string;
    record?: MeetingRecord;
    busy?: boolean;
    summary?: {
      speakerCount?: number;
      segmentCount?: number;
      otherClusters?: number;
      enrollUsed?: boolean;
      elapsedSec?: number;
      durationSec?: number;
      /** 被按说话人切开的过长 final 条数 / 切完后的总条数 */
      splitItems?: number;
      transcriptItems?: number;
      /** cluster = 按簇均分认出「我」；threshold = 退回逐段阈值；none = 没注册声纹 */
      meDecision?: string;
      confidence?: string;
      qualityReasons?: string[];
      systemAudioOnly?: boolean;
      remoteClusters?: number;
      /** 会后逐行可读性校对结果。 */
      cleanupStatus?: "skipped" | "ok" | "failed";
      cleanupChanged?: number;
      cleanupFallbackChunks?: number[];
      cleanupChunks?: number;
      cleanupElapsedSec?: number | null;
      cleanupProvider?: string | null;
      cleanupModel?: string | null;
      cleanupReason?: string | null;
      note?: string;
    };
  }>;
  generateMeetingMinutes(
    id: string,
    opts?: { provider?: string; model?: string },
  ): Promise<{
    ok: boolean;
    message?: string;
    diagnostic?: {
      stage?: string;
      kind?: string;
      retryable?: boolean;
      attempts?: number;
      timeoutSeconds?: number | null;
      timeoutStage?: string | null;
      provider?: string;
      model?: string;
      cause?: string;
    };
    record?: MeetingRecord;
    summary?: {
      elapsedSec?: number;
      chunks?: number;
      provider?: string;
      model?: string;
      timeoutSeconds?: number;
      retryAttempts?: number;
      evidenceMarkerCount?: number;
      pendingEvidenceCount?: number;
    };
  }>;
  saveMeetingNotes(id: string, content: string): Promise<{ notesMarkdown: string; notesUpdatedAt: number }>;
  exportMeetingNotes(id: string): Promise<{ ok: boolean; canceled?: boolean; path?: string }>;
  onNotesFlushBeforeClose(callback: () => void): () => void;
  completeNotesClose(ok: boolean): void;
  openFloatingStrategy(): Promise<{ ok: boolean }>;
  closeFloatingStrategy(): Promise<{ ok: boolean }>;
  restoreMainWindow(): Promise<{ ok: boolean }>;
  setFloatingStrategyPreferences(
    preferences: Partial<FloatingPreferences>,
  ): Promise<{ ok: boolean; alwaysOnTop?: boolean; preferences?: FloatingPreferences }>;
  setTheme(theme: "light" | "dark"): Promise<{ ok: boolean; theme: "light" | "dark" }>;
  dataInfo(): Promise<DataInfo>;
  revealDataFolder(): Promise<{ ok: boolean }>;
  /** 用系统浏览器打开供应商密钥申请页；主进程有 https + 域名白名单校验 */
  openExternal(url: string): Promise<{ ok: boolean }>;
  clearAllData(): Promise<{ ok: boolean; canceled?: boolean }>;
  previewDocument(
    path: string,
  ): Promise<{ ok: boolean; text?: string; message?: string }>;
  serviceStatus(opts?: {
    provider?: string;
    asrProvider?: string;
    asrModel?: string;
  }): Promise<ServiceStatus>;
  testLlm(
    opts?: string | { provider?: string; model?: string; scene?: MeetingScene },
  ): Promise<LlmTestResult>;
  probeLlm(provider?: string): Promise<ProbeResult>;
  testAsr(
    opts?: string | { asrProvider?: string; asrLang?: string; asrModel?: string },
  ): Promise<AsrTestResult>;
  localAsrModels(): Promise<LocalAsrModelStatus[]>;
  installLocalAsrModel(id: string): Promise<void>;
  cancelLocalAsrModel(id: string): Promise<{ ok: boolean; reason?: string }>;
  uninstallLocalAsrModel(id: string): Promise<void>;
  benchmarkProviders(opts?: {
    scene?: MeetingScene;
    tone?: ResponseTone;
    all?: boolean;
    provider?: string;
    model?: string;
  }): Promise<BenchResult>;
  loadState(): Promise<PersistedState | null>;
  saveState(state: PersistedState): Promise<{ ok: boolean }>;
  dismissMigrationNotices(): Promise<{ ok: boolean }>;
  /** 凭证状态（含加密模式，敏感字段仅打码预览，非敏感 ID 明文回传） */
  secretsStatus(): Promise<SecretsStatus>;
  /** 部分写入/清除密钥（空字符串=清除该键） */
  saveSecrets(patch: Record<string, string>): Promise<{ ok: boolean }>;
  /** 从 poc/config.py 导入尚未在应用内配置的密钥 */
  importSecretsFromConfig(): Promise<{
    ok: boolean;
    imported: number;
    total: number;
  }>;
  onMeetingEvent(callback: (event: MeetingEvent) => void): () => void;
}

declare global {
  const __APP_VERSION__: string;
  interface Window {
    meetingCopilot?: DesktopBridge;
  }
}
