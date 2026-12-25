import { meetingModels } from "./meetingModels";
import {
  Archive,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  CircleStop,
  Clock3,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Gauge,
  Headphones,
  History,
  Home,
  Library,
  ListChecks,
  Lock,
  Maximize2,
  MessageSquareText,
  Mic2,
  MicOff,
  Minimize2,
  Moon,
  Pause,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  PictureInPicture2,
  Pin,
  PinOff,
  Play,
  Plus,
  Radio,
  Search,
  Send,
  Settings,
  ShieldAlert,
  Sparkles,
  Split,
  SlidersHorizontal,
  Sun,
  Tags,
  Trash2,
  Type,
  UploadCloud,
  FolderPlus,
  UserRoundCheck,
  Volume2,
  Wand2,
  Loader2,
  X,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createDemoData, demoBatch } from "./demo";
import { meetingNotes, downloadNotes, clearNotesDrafts } from "./meeting-notes";
import { insertNotePrefix } from "./notes-store";
import { meetingStartupAction } from "./meeting-startup";
import { shouldAutoApplySceneRecommendation } from "./meeting-scene";
import { ProjectDocumentRequestGate } from "./project-document-scope";
import { buildMeetingDelta } from "./meeting-incremental";
import type {
  AppVersionInfo,
  BackgroundTaskInfo,
  InputDevice,
  KnowledgeDocument,
  GlossaryTerm,
  MeetingDocument,
  MeetingRecord,
  MeetingEvent,
  PersistedState,
  Project,
  Screen,
  ReferenceHit,
  SpeakerProfile,
  ServiceStatus,
  LlmTestResult,
  BenchResult,
  ProbeResult,
  AsrTestResult,
  LocalAsrModelStatus,
  DataInfo,
  DisplayUtterance,
  SecretsStatus,
  Suggestion,
  SuggestionBatch,
  SuggestionContextRange,
  MeetingScene,
  ResponseTone,
  SceneRecommendation,
  RuntimeConfigSnapshot,
  TranscriptItem,
  DesktopBridge,
} from "./types";
import { RESPONSE_TONE_META } from "./types";
import {
  buildSpeakerDistribution,
  findNearestSuggestionBatchForTranscript,
  findTranscriptIdsForContext,
  getSuggestionContext,
} from "./timeline";

type MeetingStartOptions = Parameters<DesktopBridge["startMeeting"]>[0];
type DiarizeOptions = NonNullable<Parameters<DesktopBridge["diarizeMeeting"]>[1]>;

function getHotwordReasonLabel(reason?: string | null) {
  const value = String(reason || "").trim();
  return value === "阿里热词同步失败或凭证未配置"
    ? "旧版本未记录具体失败原因"
    : value;
}
import {
  buildPlaybackRanges,
  playbackRangeAt,
} from "./playback";
import type { PlaybackRange } from "./playback";

/**
 * 专有名词库始终可维护；这里只描述「本应用是否会把词库传给该 ASR」。
 * 厂商另有控制台热词能力（如讯飞）不代表会读我们本地词库。
 */
const ASR_GLOSSARY_SUPPORT: Record<
  string,
  { readsLibrary: boolean; note: string }
> = {
  aliyun: {
    readsLibrary: true,
    note: "开会时同步到阿里预编译热词（Paraformer，约 500 词上限）",
  },
  xfyun: {
    readsLibrary: false,
    note: "本版不会读取本地专有名词库；讯飞控制台可另配个性化热词，与本库无关",
  },
  "xfyun-llm": {
    readsLibrary: false,
    note: "本版不会读取本地专有名词库",
  },
  tencent: {
    readsLibrary: false,
    note: "厂商支持临时热词，本版尚未把本地词库接上，开会暂不生效",
  },
  volcano: {
    readsLibrary: false,
    note: "厂商支持热词直传，本版尚未把本地词库接上，开会暂不生效",
  },
  mimo: {
    readsLibrary: false,
    note: "无用户热词表接口；维护词库不影响该转写服务",
  },
};

/**
 * 已达生产标准的 ASR 供应商（完整验证过流式链路）。
 * ⚠️ volcano / tencent / mimo 尚未达到生产标准，只在后端保留能力，
 *    前端选项列表不再展示，避免用户选中后踩坑。
 */
const PRODUCTION_ASR_PROVIDERS = new Set(["aliyun", "xfyun", "xfyun-llm", "local"]);
const DEFAULT_LOCAL_ASR_MODEL = "qwen3-asr-0.6b-int8";
const ALIYUN_ASR_8K_MODEL = "paraformer-realtime-8k-v2";

function isAliyun8kAsr(provider?: string, model?: string) {
  return provider === "aliyun" && model === ALIYUN_ASR_8K_MODEL;
}

function selectedAsrModel(persisted: PersistedState) {
  return persisted.asrProvider === "local"
    ? persisted.localAsrModel || DEFAULT_LOCAL_ASR_MODEL
    : persisted.asrModel;
}

const ALIYUN_ASR_MODELS = [
  {
    id: "qwen-audio-3.0-asr-flash-streaming",
    label: "Qwen-Audio 3.0 流式（推荐）",
  },
  {
    id: "fun-asr-realtime",
    label: "FunASR 实时（多语种与方言）",
  },
  {
    id: "paraformer-realtime-v2",
    label: "paraformer-realtime-v2",
  },
  {
    id: ALIYUN_ASR_8K_MODEL,
    label: `${ALIYUN_ASR_8K_MODEL}（中文）`,
  },
];

const ALIYUN_FILE_ASR_MODELS = [
  { id: "paraformer-v2", label: "Paraformer 文件转写" },
  { id: "paraformer-8k-v2", label: "Paraformer 8 kHz（兼容旧配置）" },
];

function generateDefaultMeetingTitle() {
  const d = new Date();
  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = String(d.getHours()).padStart(2, "0");
  const minutes = String(d.getMinutes()).padStart(2, "0");
  return `${year}年${month}月${day}日${hours}:${minutes}`;
}

const initialState: PersistedState = {
  meetingTitle: "",
  scene: "general",
  responseTone: "direct",
  customTonePrompt: "",
  theme: "light",
  meetingMode: "in_person",
  silenceSeconds: 2,
  suggestionCount: 3,
  asrLang: "zh_en",
  audioHpfEnabled: false,
  audioAgcEnabled: false,
};

function mergePersistedState(saved: Partial<PersistedState>): PersistedState {
  const next = { ...initialState, ...saved };
  if (!next.responseTone) {
    next.responseTone = "direct";
  }
  if (
    !next.meetingTitle ||
    ["xx项目需求澄清会", "xx 项目需求澄清会"].includes(
      String(next.meetingTitle || "").trim().toLowerCase(),
    )
  ) {
    next.meetingTitle = generateDefaultMeetingTitle();
  }
  return next;
}

/**
 * 会议运行时配置快照。
 *
 * ⚠️ startMeeting 落库与会中增量保存必须共用这一份：以前增量保存自己拼的
 *    版本缺 responseTone / customTonePrompt / asrModel，把开场快照里完整
 *    的配置抹成了残缺版，历史页应答风格也因此显示不出来。
 */
function buildRuntimeConfigSnapshot(
  persisted: PersistedState,
  hotwordsStatus: MeetingRecord["hotwords"] | null | undefined,
): RuntimeConfigSnapshot {
  const asrModel = selectedAsrModel(persisted);
  let asrLang: string = persisted.asrLang || "zh_en";
  if (persisted.asrProvider === "local") {
    asrLang = asrModel === "zipformer-zh-14m" ? "zh" : "auto";
  } else if (isAliyun8kAsr(persisted.asrProvider, asrModel)) {
    asrLang = "zh";
  }
  return {
    provider: persisted.llmProvider || "config.py 默认",
    model: persisted.llmModel || "供应商默认模型",
    asrProvider: persisted.asrProvider || "config.py 默认",
    asrModel,
    asrLang,
    timeoutSeconds: persisted.llmProvider === "gemini" ? 22 : 12,
    suggestionCount: persisted.suggestionCount,
    silenceSeconds: persisted.silenceSeconds,
    responseTone: persisted.responseTone || "direct",
    customTonePrompt: persisted.customTonePrompt || "",
    glossaryStatus: hotwordsStatus?.status || "pending",
    glossaryCount: hotwordsStatus?.count || 0,
  };
}

const SCENE_META: Record<
  MeetingScene,
  { label: string; short: string; description: string; categories: string[] }
> = {
  general: {
    label: "通用会议",
    short: "通用",
    description: "澄清、总结、风险和下一步。",
    categories: ["澄清", "总结", "风险", "下一步"],
  },
  sales: {
    label: "售前沟通",
    short: "售前",
    description: "客户目标、痛点、异议、能力边界和推进动作。",
    categories: ["客户目标", "客户痛点", "异议", "能力边界", "商务承诺", "推进动作"],
  },
  requirements: {
    label: "需求评审",
    short: "评审",
    description: "范围、业务规则、接口、异常、验收和责任人。",
    categories: ["范围", "业务规则", "数据与接口", "异常分支", "验收标准", "责任人与待确认项"],
  },
};

/** 各供应商在设置页需要填写的凭证字段（键名与 config.py / 环境变量一致） */
type CredentialField = { key: string; label: string; hint?: string; optional?: boolean };

const ALIYUN_FILE_ASR_HOST_FIELD: CredentialField = {
  key: "ALIYUN_ASR_FILE_HOST",
  label: "会后转写 API Host（可选）",
  hint: "可以填写百炼北京工作空间的专属域名，留空使用北京公共入口。",
  optional: true,
};

const ASR_CREDENTIAL_FIELDS: Record<string, CredentialField[]> = {
  xfyun: [
    { key: "XFYUN_APP_ID", label: "App ID" },
    {
      key: "XFYUN_API_KEY",
      label: "API Key",
      hint: "「实时语音转写」服务下的 Key，不是星火密码",
    },
  ],
  "xfyun-llm": [
    {
      key: "XFYUN_LLM_ASR_APP_ID",
      label: "应用 App ID",
      hint: "开放平台「我的应用」里的 APPID；也可填标准版同一 App ID。与 Access Key 不是同一个",
    },
    { key: "XFYUN_LLM_ASR_KEY_ID", label: "Access Key ID" },
    {
      key: "XFYUN_LLM_ASR_KEY_SECRET",
      label: "Access Key Secret",
      hint: "控制台 → 实时语音转写大模型 → 服务接口认证信息",
    },
  ],
  aliyun: [{ key: "ALIYUN_ASR_KEY", label: "API Key" }],
  volcano: [
    { key: "VOLC_APP_KEY", label: "App Key" },
    { key: "VOLC_ACCESS_KEY", label: "Access Key" },
  ],
  tencent: [
    { key: "TENCENT_APP_ID", label: "App ID" },
    { key: "TENCENT_SECRET_ID", label: "Secret ID" },
    { key: "TENCENT_SECRET_KEY", label: "Secret Key" },
  ],
  mimo: [{ key: "MIMO_API_KEY", label: "API Key" }],
};

const LLM_CREDENTIAL_FIELDS: Record<
  string,
  Array<{ key: string; label: string; hint?: string }>
> = {
  xfyun: [
    {
      key: "XFYUN_SPARK_PASSWORD",
      label: "经典系列 APIPassword",
      hint: "4.0Ultra 等经典模型专用",
    },
  ],
  "xfyun-x2-flash": [
    {
      key: "XFYUN_X2_PASSWORD",
      label: "X2 / X2-Flash APIPassword",
      hint: "与经典系列密码相互独立",
    },
  ],
  "xfyun-x2": [{ key: "XFYUN_X2_PASSWORD", label: "X2 APIPassword" }],
  "xfyun-x1.5": [{ key: "XFYUN_X15_PASSWORD", label: "X1.5 APIPassword" }],
  aliyun: [{ key: "ALIYUN_LLM_KEY", label: "API Key" }],
  mimo: [{ key: "MIMO_LLM_KEY", label: "API Key" }],
  gemini: [{ key: "GEMINI_LLM_KEY", label: "API Key" }],
  zhipu: [{ key: "ZHIPU_LLM_KEY", label: "API Key" }],
  deepseek: [{ key: "DEEPSEEK_LLM_KEY", label: "API Key" }],
  moonshot: [{ key: "MOONSHOT_LLM_KEY", label: "API Key" }],
  grok: [{ key: "GROK_LLM_KEY", label: "API Key" }],
  custom: [
    { key: "CUSTOM_LLM_BASE_URL", label: "Base URL" },
    { key: "CUSTOM_LLM_MODEL", label: "模型名" },
    { key: "CUSTOM_LLM_KEY", label: "API Key（本地可填任意值）" },
  ],
};

/**
 * 各供应商的密钥申请 / 控制台地址（凭证区「去申请」按钮）。
 * ⚠️ 新增地址时必须同步在 `electron/main.cjs` 的 `ALLOWED_EXTERNAL_HOSTS`
 * 里加上域名，否则主进程会拒绝打开。
 */
type ProviderConsole = { url: string; label: string };

const ASR_CONSOLE: Record<string, ProviderConsole> = {
  xfyun: {
    url: "https://www.xfyun.cn/service/rtasr",
    label: "讯飞 · 实时语音转写",
  },
  "xfyun-llm": {
    url: "https://console.xfyun.cn/services/new_rta",
    label: "讯飞控制台 · 转写大模型",
  },
  aliyun: {
    url: "https://bailian.console.aliyun.com/",
    label: "阿里云百炼控制台",
  },
  volcano: {
    url: "https://console.volcengine.com/speech/app",
    label: "火山引擎 · 语音技术",
  },
  tencent: {
    url: "https://console.cloud.tencent.com/asr",
    label: "腾讯云 · 语音识别",
  },
  mimo: { url: "https://mimo.mi.com/", label: "小米 MiMo" },
};

const LLM_CONSOLE: Record<string, ProviderConsole> = {
  // 星火各系列的 APIPassword 在同一个控制台，进去后选对应模型服务
  xfyun: { url: "https://console.xfyun.cn/", label: "讯飞控制台 · 星火经典" },
  "xfyun-x2-flash": {
    url: "https://console.xfyun.cn/",
    label: "讯飞控制台 · 星火 X2",
  },
  "xfyun-x2": { url: "https://console.xfyun.cn/", label: "讯飞控制台 · 星火 X2" },
  "xfyun-x1.5": {
    url: "https://console.xfyun.cn/",
    label: "讯飞控制台 · 星火 X1.5",
  },
  aliyun: {
    url: "https://bailian.console.aliyun.com/",
    label: "阿里云百炼控制台",
  },
  mimo: { url: "https://mimo.mi.com/", label: "小米 MiMo" },
  gemini: { url: "https://aistudio.google.com/apikey", label: "Google AI Studio" },
  zhipu: { url: "https://open.bigmodel.cn/", label: "智谱开放平台" },
  deepseek: {
    url: "https://platform.deepseek.com/api_keys",
    label: "DeepSeek 开放平台",
  },
  moonshot: {
    url: "https://platform.moonshot.cn/console/api-keys",
    label: "月之暗面 Kimi",
  },
  grok: { url: "https://console.x.ai/", label: "xAI Console" },
  // custom 指向自建/本地端点（Ollama、vLLM、网关），没有统一申请地址
};

/** 中文为主：相邻片段直接拼接；拉丁字母之间补空格 */
/**
 * 音量电平的独立发布订阅。
 *
 * ⚠️ 不能放在 App 的 useState 里：电平每秒更新若干次，而 App 是整个界面的
 *    根组件，一次 setState 就要重渲染几百条转写 + 全部建议卡 + 提问输入框。
 *    真机验证中这表现为"会中打字很卡"。挪到外部 store 后，只有真正订阅它的
 *    音量条组件会重渲染，转写和输入框完全不受影响。
 */
const audioLevelStore = {
  value: 0.08,
  listeners: new Set<() => void>(),
  subscribe(listener: () => void) {
    audioLevelStore.listeners.add(listener);
    return () => {
      audioLevelStore.listeners.delete(listener);
    };
  },
  get() {
    return audioLevelStore.value;
  },
  set(next: number) {
    if (next === audioLevelStore.value) return;
    audioLevelStore.value = next;
    for (const listener of audioLevelStore.listeners) listener();
  },
};

function useAudioLevel() {
  return useSyncExternalStore(audioLevelStore.subscribe, audioLevelStore.get);
}

/**
 * 判定两段发言之间是否有值得断行的停顿。
 *
 * ⚠️ 只有 final 到达时刻 at，没有真实的起说时间，所以要先把后一段自己的
 *    说话时长扣掉，剩下的才近似是"停顿"。语速按每字约 200ms 估算 —— 粗糙，
 *    但阈值取到 3 秒以上时足够稳，不会把正常连说切碎。
 *    ASR 若日后能返回句首偏移（bg），把这里换成真实值即可。
 */
const PAUSE_BREAK_MS = 3000;
const MS_PER_CHAR = 200;

function hasPauseBetween(
  previous: { at: number },
  current: { at: number; text: string },
) {
  const spoken = current.text.length * MS_PER_CHAR;
  return current.at - previous.at - spoken >= PAUSE_BREAK_MS;
}

/**
 * 说话人配色。
 *
 * ⚠️ 必须按【解析后的】说话人 id 取色，而不是显示名：重命名之后颜色不能变，
 *    否则用户刚认出"蓝色是张工"，一改名颜色就跳，反而更难跟。
 *    「我」不参与轮转，固定用界面主色，保证一眼能分出敌我。
 */
const SPEAKER_COLORS = [
  "var(--speaker-1)",
  "var(--speaker-2)",
  "var(--speaker-3)",
  "var(--speaker-4)",
  "var(--speaker-5)",
  "var(--speaker-6)",
];

function speakerColor(key: string | null, isMine: boolean) {
  if (isMine) return "var(--brass)";
  if (!key) return "var(--graphite-3)";
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return SPEAKER_COLORS[hash % SPEAKER_COLORS.length];
}

/** 会前设备检测的音量条。自订阅电平，不牵动父组件重渲染。 */
function DeviceLevelBars() {
  const level = useAudioLevel();
  return (
    <div className="level-bars" aria-label="麦克风音量示意">
      {Array.from({ length: 20 }).map((_, index) => (
        <i key={index} className={index / 20 < level ? "on" : ""} />
      ))}
    </div>
  );
}

/** 会中顶栏的电平指示。同上，隔离在自己的重渲染域里。 */
function LiveMeter() {
  const level = useAudioLevel();
  return (
    <div className="live-meter">
      {Array.from({ length: 12 }).map((_, index) => (
        <i
          key={index}
          className={index / 12 < level ? "on" : ""}
          style={{ height: `${7 + ((index * 7) % 13)}px` }}
        />
      ))}
    </div>
  );
}

/**
 * 会中提问输入框。
 *
 * ⚠️ 输入内容【自己管】，不上抛到 App：受控输入放在根组件时，每敲一个字
 *    都会重渲染整棵树（几百条转写 + 全部建议卡）。真机验证里"录制过程中
 *    输入提问很卡"就是这么来的。只在提交时把值交出去。
 */
const AskDock = memo(function AskDock({
  onAsk,
}: {
  onAsk: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  function submit() {
    const trimmed = value.trim();
    if (!trimmed) return;
    setValue("");
    onAsk(trimmed);
  }
  return (
    <div className="ask-dock">
      <div className="ask-box">
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          placeholder="随时提问，会结合会议上下文与知识库"
        />
        <button onClick={submit} aria-label="发送问题">
          <Send size={17} />
        </button>
      </div>
      <span>AI 建议仅供参考，请结合实际判断</span>
    </div>
  );
});

/**
 * 一条转写气泡。
 *
 * memo 化：转写每来一段就要重渲染整个列表，长会议里会有几百条。属性都是
 * 稳定引用（合并结果由 useMemo 产出），因此 memo 能挡掉绝大部分无谓渲染。
 */
const Utterance = memo(function Utterance({
  item,
  shown,
  colorKey,
  onOpenSpeakerMenu,
  onLocateSuggestion,
  canLocateSuggestion = true,
  isLocated = false,
  onRegister,
}: {
  item: DisplayUtterance;
  shown: string;
  colorKey: string;
  onOpenSpeakerMenu: (
    speakerId: string,
    itemId: string,
    segmentIds: string[],
    rect: DOMRect,
    scope: "segment" | "speaker",
  ) => void;
  onLocateSuggestion?: (item: DisplayUtterance) => void;
  canLocateSuggestion?: boolean;
  isLocated?: boolean;
  /** 注册/注销气泡 DOM：按整组 segmentIds 登记，供定位与回放跟随使用 */
  onRegister?: (segmentIds: string[], node: HTMLElement | null) => void;
}) {
  const mine = shown === "我";
  const lines = useMemo(() => groupSegmentsByPause(item.segments), [item.segments]);
  // 每次渲染只创建一次 ref 回调；回调身份稳定后 React 不会反复 detach/attach
  const registerNode = useCallback(
    (node: HTMLElement | null) => onRegister?.(item.segmentIds, node),
    [onRegister, item.segmentIds],
  );
  return (
    <article
      className={`utterance ${mine ? "mine" : ""} ${item.isFinal ? "" : "interim"} ${
        isLocated ? "is-located" : ""
      }`}
      ref={registerNode}
      style={
        { "--speaker-color": speakerColor(colorKey, mine) } as React.CSSProperties
      }
    >
      <div className="utterance-meta">
        <button
          className="speaker-name actionable"
          onClick={(event) => {
            if (!item.speakerId) return;
            const rect = (event.target as HTMLElement).getBoundingClientRect();
            // 点名字 = 整人操作（重命名 / 标记我 / 全部改派）
            onOpenSpeakerMenu(
              item.speakerId,
              item.id,
              item.segmentIds,
              rect,
              "speaker",
            );
          }}
          title={item.speakerId ? "点击：调整这位说话人（全部发言）" : ""}
        >
          {shown}
          {mine && <UserRoundCheck size={13} />}
          {item.speakerId && <ChevronDown size={12} />}
        </button>
        <time>{formatTime(item.at)}</time>
        {onLocateSuggestion && (
          <button
            className="locate-suggestion-line-button"
            type="button"
            disabled={!canLocateSuggestion}
            title={
              canLocateSuggestion
                ? "定位相关话术"
                : "这段转写没有关联话术建议"
            }
            aria-label={canLocateSuggestion ? "定位相关话术" : "没有关联话术建议"}
            onClick={() => onLocateSuggestion(item)}
          >
            <MessageSquareText size={12} />
          </button>
        )}
      </div>
      {/*
        停顿分行：同一个人连着说的几段合成一条气泡，但中间停顿超过阈值的
        地方要断开。整坨压在一起时读的人分不出说话节奏（真机验证反馈）。

        每一行都可以单独点开改派 —— 声纹认错时错的往往只是其中一小段，
        只能整条气泡一起改的话，用户得先把对的那部分也改坏再改回来。
      */}
      <div className="utterance-body">
        {lines.map((line) => (
          <p
            className={`utterance-text ${item.isFinal ? "actionable-line" : ""}`}
            key={line.id}
            title={item.isFinal ? "点击调整归属或学习我的声纹" : ""}
            onClick={(event) => {
              if (!item.isFinal) return;
              const rect = (
                event.currentTarget as HTMLElement
              ).getBoundingClientRect();
              onOpenSpeakerMenu(
                item.speakerId ?? "",
                line.id,
                line.ids,
                rect,
                "segment",
              );
            }}
          >
            {line.text}
          </p>
        ))}
      </div>
    </article>
  );
});

function formatTimecode(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const parts = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  return parts.map((n) => String(n).padStart(2, "0")).join(":");
}

/**
 * 会议已进行时长。
 *
 * ⚠️ 这里原先是原型阶段写死的 "00:04:12"，从未实现过 —— 用户报的"计时到
 *    00:04:12 就不动了"其实是它压根没在走。
 *    暂停录制【不停表】：用户要知道的是这场会开了多久，而不是录了多久；
 *    录制状态已经由左侧红点单独表达了。
 */
function Timecode({
  startedAt,
  endedAt,
}: {
  startedAt: number | null;
  endedAt?: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt || endedAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt, endedAt]);
  if (!startedAt) return <div className="timecode">--:--:--</div>;
  return (
    <div className="timecode">
      {formatTimecode((endedAt || now) - startedAt)}
    </div>
  );
}

function joinSpeech(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  const needSpace =
    /[A-Za-z0-9]$/.test(left) && /^[A-Za-z0-9]/.test(right);
  return needSpace ? `${left} ${right}` : `${left}${right}`;
}

/**
 * 固定定位菜单：下方空间不够时改向上弹出。
 * 上翻时用 translateY(-100%) 把菜单底边贴在触发点上方，
 * 避免按「预估高度」反推 top 导致菜单飞到很远的地方。
 */
function placeFixedMenu(
  rect: DOMRect,
  opts: { width?: number; estimatedHeight?: number } = {},
): { x: number; y: number; openAbove: boolean } {
  const width = opts.width ?? 240;
  const estimatedHeight = opts.estimatedHeight ?? 220;
  const pad = 8;
  const x = Math.min(
    Math.max(pad, rect.left),
    Math.max(pad, window.innerWidth - width - pad),
  );
  const spaceBelow = window.innerHeight - rect.bottom - pad;
  const spaceAbove = rect.top - pad;
  const need = Math.min(estimatedHeight, window.innerHeight * 0.7);
  const openAbove = spaceBelow < Math.min(need, 180) && spaceAbove > spaceBelow;
  // 下翻：顶边贴在 rect 下方；上翻：底边贴在 rect 上方（配合 translateY(-100%)）
  const y = openAbove ? Math.max(pad, rect.top - 4) : rect.bottom + 4;
  return { x, y, openAbove };
}

function fixedMenuStyle(pos: {
  x: number;
  y: number;
  openAbove: boolean;
}): { left: number; top: number; transform?: string; maxHeight?: string } {
  // 上翻时底边贴触发点；同时把 max-height 压在触发点上方，避免顶出窗口
  const maxAbove = Math.max(120, pos.y - 8);
  return {
    left: pos.x,
    top: pos.y,
    transform: pos.openAbove ? "translateY(-100%)" : undefined,
    maxHeight: pos.openAbove ? `min(70vh, ${maxAbove}px)` : undefined,
  };
}

/** 气泡级改派时，优先落到已有「对方」，没有才允许新建。 */
function preferredOtherSpeakerId(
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
  if (candidates.length === 1) return candidates[0];
  return candidates[0] || null;
}

/**
 * 连续同一说话人的 final 合并成一条气泡（中间结果仍单独挂在末尾）。
 * 原始段落仍按条保存，只影响展示与「这段改派」。
 */
function mergeConsecutiveTranscript(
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
      result.push({ ...item, segmentIds: [item.id], segments: [asSegment(item)] });
      continue;
    }
    const prev = result[result.length - 1];
    const curKey = speakerKey(item);
    const prevKey = prev ? speakerKey(prev) : null;
    if (prev?.isFinal && prevKey && prevKey === curKey) {
      prev.text = joinSpeech(prev.text, item.text);
      prev.segmentIds.push(item.id);
      prev.segments.push(asSegment(item));
      // 保留首句时间；说话人字段以最新为准
      prev.speaker = item.speaker;
      prev.speakerId = item.speakerId;
    } else {
      result.push({ ...item, segmentIds: [item.id], segments: [asSegment(item)] });
    }
  }
  return result;
}

/**
 * 把一条气泡的原始分段按停顿归成若干行。
 * 同一行内的分段仍然拼接（正常连说不该被 ASR 的碎切割开）。
 *
 * ⚠️ 只拼接【碎片】。会后分离会把一条过长的 final 按说话人边界切成几条，
 *    那些是完整的句子，长度上限就是为了让用户能针对一小段单独改派——
 *    再按停顿把它们粘回去，等于把刚切开的段落又合上，界面重新变成一大坨。
 *    所以够长的分段一律自成一行。
 */
const LINE_KEEP_ALONE_CHARS = 24;

function groupSegmentsByPause(
  segments: DisplayUtterance["segments"],
): Array<{
  id: string;
  ids: string[];
  text: string;
  at: number;
  audioStartMs?: number | null;
  audioEndMs?: number | null;
}> {
  const lines: Array<{
    id: string;
    ids: string[];
    text: string;
    at: number;
    audioStartMs?: number | null;
    audioEndMs?: number | null;
  }> = [];
  // ⚠️ 停顿要跟【紧邻的上一段】比，不能跟当前行的首段比：行内已经拼了几段时，
  //    首段时间早得多，会把正常连说误判成长停顿。
  let previous: { at: number; text: string } | null = null;
  for (const segment of segments) {
    const last = lines[lines.length - 1];
    const substantial =
      segment.text.length >= LINE_KEEP_ALONE_CHARS ||
      (previous?.text.length ?? 0) >= LINE_KEEP_ALONE_CHARS;
    if (last && previous && !substantial && !hasPauseBetween(previous, segment)) {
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

/**
 * 把展示层合并的一行正文回写到底层转写。
 *
 * 一行可能由数个连续 ASR 碎片拼成。纠错后将它们收敛为首个片段，时间范围
 * 扩到整行、结束时刻沿用最后一片；否则只能把新文字硬拆回多个片段，
 * 导出时会出现半截词和重复说话人。
 */
function replaceTranscriptLineText(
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

const DEMO_AUDIO_SECONDS = 48;
const DEMO_AUDIO_WINDOWS = [
  [2, 8, 220],
  [10, 16, 277],
  [18, 26, 247],
  [27, 31, 247],
  [36, 42, 247],
] as const;

/** 网页演示用低音量测试音；只用于验证录音轴交互，不模拟真实语音。 */
function createDemoMeetingAudioUrl() {
  const sampleRate = 8000;
  const samples = sampleRate * DEMO_AUDIO_SECONDS;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let index = 0; index < samples; index += 1) {
    const second = index / sampleRate;
    const window = DEMO_AUDIO_WINDOWS.find(
      ([start, end]) => second >= start && second <= end,
    );
    const sample = window
      ? Math.sin(second * Math.PI * 2 * window[2]) * 0.035
      : 0;
    view.setInt16(44 + index * 2, Math.round(sample * 32767), true);
  }
  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

const navItems: Array<{
  screen: Screen;
  label: string;
  icon: typeof Home;
}> = [
  { screen: "home", label: "首页", icon: Home },
  { screen: "prepare", label: "新建会议", icon: Plus },
  { screen: "history", label: "会议历史", icon: History },
  { screen: "projects", label: "项目", icon: FolderKanban },
  { screen: "knowledge", label: "知识库", icon: Library },
  { screen: "glossary", label: "专有名词", icon: Tags },
];

function formatTime(at: number) {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(at);
}

/**
 * 建议的依据分级。
 *
 * ⚠️ 缺省值必须是最保守的 clarify，不能是 grounded。真机验证踩过这个坑：
 *    桥接层字段名对不上导致 level 恒为 undefined，兜底又默认"有依据"，
 *    于是一场没有关联任何文档的会议里，361 条建议全部显示"有依据"。
 *    分级缺失时宁可少说，也不能把无依据伪装成有依据。
 */
function levelOf(suggestion: Suggestion) {
  if (suggestion.level) return suggestion.level;
  if (suggestion.grounded === true) return "grounded";
  return "clarify";
}

function formatRecordDate(at: number) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(at);
}

function formatDuration(record: MeetingRecord) {
  const end = record.endedAt || Date.now();
  const minutes = Math.max(1, Math.round((end - record.startedAt) / 60_000));
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时 ${String(minutes % 60).padStart(2, "0")} 分`;
}

function meetingStats(record: MeetingRecord) {
  if (record.summary && record.transcript.length === 0 && record.batches.length === 0) {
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

function formatSpeakerDuration(ms: number) {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  return `${Math.floor(totalSeconds / 60)} 分 ${String(totalSeconds % 60).padStart(2, "0")} 秒`;
}

function SpeakerDistributionPopover({
  count,
  distribution,
}: {
  count: number;
  distribution: ReturnType<typeof buildSpeakerDistribution>;
}) {
  const [open, setOpen] = useState(false);
  const closeOnBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setOpen(false);
    }
  };
  return (
    <div
      className="speaker-summary-anchor"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={closeOnBlur}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        className="speaker-summary-trigger"
        aria-label={`${count} 位说话人，查看发言分布`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <strong>{count}</strong>
        <span>位说话人</span>
      </button>
      {open && (
        <div className="speaker-distribution-popover" role="dialog" aria-label="说话人分布">
          <header>
            <div>
              <strong>说话人分布</strong>
              <small>按有效发言时长计算</small>
            </div>
            <span>{formatSpeakerDuration(distribution.totalMs)}</span>
          </header>
          {distribution.rows.length === 0 ? (
            <div className="speaker-distribution-empty">
              <span>没有可用的发言时间数据</span>
              <small>新记录会在录音轴完整后显示分布。</small>
            </div>
          ) : (
            <div className="speaker-distribution-list">
              {distribution.rows.map((row) => {
                const color = speakerColor(row.key, row.name === "我");
                const duration = Math.max(distribution.recordingDurationMs, 1);
                return (
                  <div className="speaker-distribution-row" key={row.key}>
                    <div className="speaker-distribution-meta">
                      <span
                        className="speaker-distribution-swatch"
                        style={{ background: color }}
                      />
                      <strong title={row.name}>{row.name}</strong>
                      <span>{formatSpeakerDuration(row.durationMs)}</span>
                      <em>{row.percentage.toFixed(1)}%</em>
                    </div>
                    <div
                      className="speaker-distribution-timeline"
                      aria-label={`${row.name} 在整场录音中的发言时间轴`}
                    >
                      {row.segments.map((segment, index) => (
                        <i
                          key={`${row.key}-${segment.startMs}-${index}`}
                          style={{
                            left: `${Math.max(0, (segment.startMs / duration) * 100)}%`,
                            width: `${Math.max(
                              0.8,
                              ((segment.endMs - segment.startMs) / duration) * 100,
                            )}%`,
                            background: color,
                          }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {distribution.approximate && (
            <p className="speaker-distribution-note">部分时间为估算</p>
          )}
        </div>
      )}
    </div>
  );
}

function FloatingStrategyWindow() {
  const preferenceKey = "meeting-copilot-floating-preferences";
  const tintOptions = [
    { value: "#f4f5f3", label: "纸白" },
    { value: "#faf1dd", label: "暖黄" },
    { value: "#e9eef0", label: "雾蓝" },
    { value: "#182127", label: "深墨" },
  ];
  const [preferences, setPreferences] = useState<{
    opacity: number;
    tint: string;
    fontSize: "small" | "medium" | "large";
    alwaysOnTop: boolean;
    contentProtection: boolean;
    collapsed: boolean;
  }>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(preferenceKey) || "null");
      return {
        opacity: Math.min(100, Math.max(45, Number(saved?.opacity) || 88)),
        tint: String(saved?.tint || "#f4f5f3"),
        fontSize:
          saved?.fontSize === "small" || saved?.fontSize === "large"
            ? saved.fontSize
            : "medium",
        alwaysOnTop: saved?.alwaysOnTop !== false,
        contentProtection: saved?.contentProtection !== false,
        collapsed: Boolean(saved?.collapsed),
      };
    } catch {
      return {
        opacity: 88,
        tint: "#f4f5f3",
        fontSize: "medium",
        alwaysOnTop: true,
        contentProtection: true,
        collapsed: false,
      };
    }
  });

  const [batches, setBatches] = useState<SuggestionBatch[]>([]);
  const [selectedBatchIndex, setSelectedBatchIndex] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [hasNewPending, setHasNewPending] = useState(false);
  const [recordingPaused, setRecordingPaused] = useState(false);
  const [suggestionsPaused, setSuggestionsPaused] = useState(false);
  // 复制提示定时器：不清前一个的话，旧定时器会把新提示提前清掉
  const copiedTimerRef = useRef<number | undefined>(undefined);
  // 正在流式接收的手动提问回答 id；null 表示当前没有进行中的流式回答
  const floatingAnswerStreamIdRef = useRef<string | null>(null);
  const suggestionsPausedRef = useRef(suggestionsPaused);
  suggestionsPausedRef.current = suggestionsPaused;

  const hoverRef = useRef(false);
  hoverRef.current = isHovered;
  const appearancePanelRef = useRef<HTMLDivElement>(null);
  const appearanceButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!appearanceOpen) return;
    function handleClickOutside(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        appearancePanelRef.current &&
        appearancePanelRef.current.contains(target)
      ) {
        return;
      }
      if (
        appearanceButtonRef.current &&
        appearanceButtonRef.current.contains(target)
      ) {
        return;
      }
      setAppearanceOpen(false);
    }
    window.addEventListener("pointerdown", handleClickOutside);
    return () => {
      window.removeEventListener("pointerdown", handleClickOutside);
    };
  }, [appearanceOpen]);

  useEffect(() => {
    document.documentElement.dataset.window = "floating";
    return () => {
      delete document.documentElement.dataset.window;
    };
  }, []);

  useEffect(() => {
    localStorage.setItem(preferenceKey, JSON.stringify(preferences));
    void window.meetingCopilot?.setFloatingStrategyPreferences({
      alwaysOnTop: preferences.alwaysOnTop,
      contentProtection: preferences.contentProtection,
      collapsed: preferences.collapsed,
      fontSize: preferences.fontSize,
      tint: preferences.tint,
      opacity: preferences.opacity,
    });
  }, [preferences]);

  useEffect(() => {
    const bridge = window.meetingCopilot;
    if (!bridge) return;
    return bridge.onMeetingEvent((event) => {
      if (event.type === "strategy_reset") {
        setBatches([]);
        setSelectedBatchIndex(0);
        setGenerating(false);
        setHasNewPending(false);
        floatingAnswerStreamIdRef.current = null;
      }
      if (event.type === "controls") {
        setRecordingPaused(Boolean(event.recordingPaused));
        setSuggestionsPaused(Boolean(event.suggestionsPaused));
      }
      if (event.type === "status") {
        if (event.stage === "ended" || event.stage === "cancelled") {
          void window.meetingCopilot?.closeFloatingStrategy();
        }
      }
      if (event.type === "ended") {
        void window.meetingCopilot?.closeFloatingStrategy();
      }
      if (event.type === "suggestion_status") {
        setGenerating(event.status === "generating");
      }
      // 主窗口手动提问的流式回答也要同步到悬浮窗：
      // 先建占位卡，再逐段追加，answer 完成事件收尾并补上引用
      if (event.type === "answer_status" && event.status === "generating") {
        const id = `answer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        floatingAnswerStreamIdRef.current = id;
        setGenerating(true);
        const placeholder: SuggestionBatch = {
          id,
          suggestions: [
            {
              level: "clarify",
              grounded: false,
              intent: `你的问题：${String(event.question || "")}`,
              script: "",
              references: [],
            },
          ],
          hits: [],
          elapsed: 0,
          at: Date.now(),
        };
        setBatches((current) => [placeholder, ...current].slice(0, 10));
        setSelectedBatchIndex(0);
        setHasNewPending(false);
      }
      if (event.type === "answer_delta") {
        const id = floatingAnswerStreamIdRef.current;
        const delta = String(event.delta || "");
        if (!id || !delta) return;
        setBatches((current) =>
          current.map((batch) =>
            batch.id === id
              ? {
                  ...batch,
                  suggestions: [
                    {
                      ...batch.suggestions[0],
                      script: batch.suggestions[0].script + delta,
                    },
                  ],
                }
              : batch,
          ),
        );
      }
      if (event.type === "answer") {
        const id = floatingAnswerStreamIdRef.current;
        floatingAnswerStreamIdRef.current = null;
        setGenerating(false);
        const refs = ((event.hits || []) as Array<{ source?: string }>)
          .map((hit) => hit.source)
          .filter(Boolean) as string[];
        const hits = (event.hits || []) as ReferenceHit[];
        // 有检索结果才算"有依据"，否则标 advisory
        const answerLevel: Suggestion["level"] = hits.length
          ? "grounded"
          : "advisory";
        if (id) {
          setBatches((current) =>
            current.map((batch) =>
              batch.id === id
                ? {
                    ...batch,
                    hits,
                    elapsed: Number(event.elapsed || 0),
                    suggestions: [
                      {
                        ...batch.suggestions[0],
                        level: answerLevel,
                        grounded: hits.length > 0,
                        script: String(
                          event.answer || batch.suggestions[0].script,
                        ),
                        references: refs,
                      },
                    ],
                  }
                : batch,
            ),
          );
          setSelectedBatchIndex(0);
          return;
        }
        const answer: SuggestionBatch = {
          id: `answer-${Date.now()}`,
          suggestions: [
            {
              level: answerLevel,
              grounded: hits.length > 0,
              intent: `你的问题：${String(event.question || "")}`,
              script: String(event.answer || ""),
              references: refs,
            },
          ],
          hits,
          elapsed: Number(event.elapsed || 0),
          at: Date.now(),
        };
        setBatches((current) => [answer, ...current].slice(0, 10));
        setSelectedBatchIndex(0);
      }
      if (event.type === "suggestions") {
        setGenerating(false);
        const incoming = (event.suggestions || []) as Suggestion[];
        const newBatch: SuggestionBatch = {
          id: `batch-${Date.now()}`,
          suggestions: incoming,
          hits: (event.hits || []) as ReferenceHit[],
          elapsed: Number(event.elapsed || 0),
          at:
            Number(event.at || Date.now()) *
            (Number(event.at) < 10_000_000_000 ? 1000 : 1),
        };

        setBatches((current) => [newBatch, ...current].slice(0, 10));

        // 鼠标指向时防冲刷暂锁：若鼠标正停在悬浮窗内，暂不自动跳到最新批，避免正在阅读被顶替
        if (hoverRef.current) {
          setHasNewPending(true);
        } else {
          setSelectedBatchIndex(0);
          setHasNewPending(false);
        }
      }
    });
  }, []);

  const handleMouseEnter = useCallback(() => {
    setIsHovered(true);
  }, []);

  const handleMouseLeave = useCallback(() => {
    setIsHovered(false);
    // 鼠标移出后自动解冻，若有新策略则刷新至最新
    setHasNewPending((pending) => {
      if (pending) {
        setSelectedBatchIndex(0);
      }
      return false;
    });
  }, []);

  const handleSuggestNow = useCallback(async () => {
    if (generating || !window.meetingCopilot?.suggestNow) return;
    setGenerating(true);
    try {
      await window.meetingCopilot.suggestNow();
    } catch {
      setGenerating(false);
    }
  }, [generating]);

  const handleTogglePause = useCallback(async () => {
    if (!window.meetingCopilot?.setMeetingControls) return;
    const next = !recordingPaused;
    setRecordingPaused(next);
    await window.meetingCopilot.setMeetingControls({
      recordingPaused: next,
      // 暂停录制时建议同步暂停；恢复录制时保留此前手动暂停建议的状态
      suggestionsPaused: next ? true : suggestionsPausedRef.current,
    });
  }, [recordingPaused]);

  const handleStopMeeting = useCallback(async () => {
    if (!window.meetingCopilot?.stopMeeting) return;
    await window.meetingCopilot.stopMeeting();
    void window.meetingCopilot.closeFloatingStrategy();
  }, []);

  const copyScript = useCallback((script: string, key: string) => {
    void navigator.clipboard.writeText(script);
    setCopiedKey(key);
    if (copiedTimerRef.current !== undefined) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = undefined;
      setCopiedKey(null);
    }, 1400);
  }, []);

  const toggleCollapsed = useCallback(() => {
    setPreferences((current) => ({
      ...current,
      collapsed: !current.collapsed,
    }));
  }, []);

  const activeBatch = batches[selectedBatchIndex] || batches[0];
  const activeSuggestions = activeBatch ? activeBatch.suggestions : [];

  const fontSizeScale =
    preferences.fontSize === "small"
      ? 0.88
      : preferences.fontSize === "large"
        ? 1.15
        : 1;

  return (
    <div
      className={`floating-strategy-window ${
        preferences.tint === "#182127" ? "dark-tint" : ""
      } ${preferences.collapsed ? "is-collapsed" : ""} font-${preferences.fontSize}`}
      style={
        {
          "--floating-tint": preferences.tint,
          "--floating-opacity": `${preferences.opacity}%`,
          "--floating-font-scale": fontSizeScale,
        } as React.CSSProperties
      }
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <header className="floating-strategy-header">
        <div className="floating-header-left">
          <span className="channel-dot brass" />
          <strong className="floating-header-title">应答策略</strong>
          {!preferences.collapsed && batches.length > 1 && (
            <div className="floating-batch-nav">
              <button
                type="button"
                className="floating-nav-btn"
                disabled={selectedBatchIndex >= batches.length - 1}
                title="查看上一轮建议"
                onClick={() =>
                  setSelectedBatchIndex((i) =>
                    Math.min(batches.length - 1, i + 1),
                  )
                }
              >
                <ChevronLeft size={12} />
              </button>
              <span className="floating-batch-indicator">
                {selectedBatchIndex === 0
                  ? "最新"
                  : `前${selectedBatchIndex}轮`}
              </span>
              <button
                type="button"
                className="floating-nav-btn"
                disabled={selectedBatchIndex <= 0}
                title="查看更新的建议"
                onClick={() =>
                  setSelectedBatchIndex((i) => Math.max(0, i - 1))
                }
              >
                <ChevronRight size={12} />
              </button>
            </div>
          )}
          {generating && (
            <span className="floating-generating-badge" title="正在生成建议…">
              <Loader2 size={12} className="spin" />
              {!preferences.collapsed && <span>生成中</span>}
            </span>
          )}
          {recordingPaused && (
            <span className="floating-paused-badge" title="会议录制已暂停">
              <Pause size={10} /> 已暂停
            </span>
          )}
          {!preferences.collapsed && isHovered && (
            <span
              className="floating-hover-freeze-tag"
              title="鼠标停留中：已暂锁当前话术，移开后自动解冻"
            >
              <Lock size={10} /> 悬停锁存
            </span>
          )}
          {preferences.collapsed && activeSuggestions.length > 0 && (
            <span className="floating-collapsed-summary">
              {activeSuggestions[0]?.intent || activeSuggestions[0]?.script}
            </span>
          )}
        </div>

        <div className="floating-window-controls">
          <button
            className={`icon-button ${generating ? "is-busy" : ""}`}
            aria-label="立即生成最新建议"
            title={generating ? "正在生成中…" : "立即生成建议 (主动触发)"}
            disabled={generating}
            onClick={handleSuggestNow}
          >
            {generating ? (
              <Loader2 size={13} className="spin" />
            ) : (
              <Wand2 size={13} />
            )}
          </button>
          <button
            className={`icon-button ${recordingPaused ? "active" : ""}`}
            aria-label={recordingPaused ? "恢复会议录制" : "暂停会议录制"}
            title={recordingPaused ? "当前已暂停录制，点击恢复" : "暂停会议录制"}
            onClick={handleTogglePause}
          >
            {recordingPaused ? <Play size={13} /> : <Pause size={13} />}
          </button>
          <button
            className="icon-button floating-stop-btn"
            aria-label="结束会议"
            title="结束当前会议"
            onClick={handleStopMeeting}
          >
            <CircleStop size={13} />
          </button>
          <button
            className="icon-button"
            aria-label={preferences.collapsed ? "展开悬浮窗" : "收起为胶囊态"}
            title={preferences.collapsed ? "展开悬浮窗" : "收起为胶囊态"}
            onClick={toggleCollapsed}
          >
            {preferences.collapsed ? (
              <Maximize2 size={13} />
            ) : (
              <Minimize2 size={13} />
            )}
          </button>
          <button
            className={`icon-button ${preferences.alwaysOnTop ? "active" : ""}`}
            aria-label={preferences.alwaysOnTop ? "取消置顶" : "保持置顶"}
            title={preferences.alwaysOnTop ? "当前置顶，点击取消" : "点击保持置顶"}
            onClick={() =>
              setPreferences((current) => ({
                ...current,
                alwaysOnTop: !current.alwaysOnTop,
              }))
            }
          >
            {preferences.alwaysOnTop ? <Pin size={13} /> : <PinOff size={13} />}
          </button>
          <button
            ref={appearanceButtonRef}
            className={`icon-button ${appearanceOpen ? "active" : ""}`}
            aria-label="悬浮窗外观"
            title="背景与透明度"
            onClick={() => setAppearanceOpen((value) => !value)}
          >
            <SlidersHorizontal size={13} />
          </button>
          <button
            className="icon-button floating-close"
            aria-label="关闭悬浮窗"
            onClick={() => void window.meetingCopilot?.closeFloatingStrategy()}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {appearanceOpen && !preferences.collapsed && (
        <div ref={appearancePanelRef} className="floating-appearance-panel">
          <div className="floating-appearance-row">
            <span>背景</span>
            <div className="floating-tints">
              {tintOptions.map((option) => (
                <button
                  key={option.value}
                  className={preferences.tint === option.value ? "active" : ""}
                  style={{ background: option.value }}
                  title={option.label}
                  aria-label={option.label}
                  onClick={() =>
                    setPreferences((current) => ({
                      ...current,
                      tint: option.value,
                    }))
                  }
                />
              ))}
            </div>
          </div>
          <div className="floating-appearance-row">
            <span>字号</span>
            <div className="floating-font-buttons">
              {(["small", "medium", "large"] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  className={`floating-font-btn ${
                    preferences.fontSize === size ? "active" : ""
                  }`}
                  onClick={() =>
                    setPreferences((current) => ({
                      ...current,
                      fontSize: size,
                    }))
                  }
                >
                  {size === "small" ? "紧凑" : size === "large" ? "大字" : "标准"}
                </button>
              ))}
            </div>
          </div>
          <label className="floating-opacity-control">
            <span>透明度</span>
            <input
              type="range"
              min={45}
              max={100}
              step={1}
              value={preferences.opacity}
              onChange={(event) =>
                setPreferences((current) => ({
                  ...current,
                  opacity: Number(event.target.value),
                }))
              }
            />
            <em>{preferences.opacity}%</em>
          </label>
          <div className="floating-appearance-row floating-protection-row">
            <span>防投屏</span>
            <label
              className="floating-toggle-label"
              title="开启后，钉钉、腾讯会议等投屏/录屏时将自动隐藏悬浮窗（仅本机可见）"
            >
              <input
                type="checkbox"
                checked={preferences.contentProtection}
                onChange={(event) =>
                  setPreferences((current) => ({
                    ...current,
                    contentProtection: event.target.checked,
                  }))
                }
              />
              <span className="floating-toggle-text">
                {preferences.contentProtection
                  ? "隐形模式（投屏不显示）"
                  : "常规模式（投屏可见）"}
              </span>
            </label>
          </div>
        </div>
      )}

      {hasNewPending && !preferences.collapsed && (
        <div
          className="floating-new-badge-bar"
          onClick={() => {
            setSelectedBatchIndex(0);
            setHasNewPending(false);
          }}
          title="点击立即切换至最新建议"
        >
          <Sparkles size={12} />
          <span>新一轮策略已就绪，点击或移开鼠标自动更新</span>
        </div>
      )}

      {!preferences.collapsed && (
        <main className="floating-strategy-body">
          {activeSuggestions.length === 0 ? (
            generating ? (
              <div className="floating-skeleton-container">
                <div className="floating-skeleton-card">
                  <div className="skeleton-line short shimmer" />
                  <div className="skeleton-line long shimmer" />
                  <div className="skeleton-line medium shimmer" />
                </div>
                <div className="floating-skeleton-card">
                  <div className="skeleton-line short shimmer" />
                  <div className="skeleton-line long shimmer" />
                </div>
                <div className="floating-generating-hint">
                  <Loader2 size={13} className="spin" />
                  <span>正在结合对话上下文与知识库生成策略…</span>
                </div>
              </div>
            ) : (
              <div className="floating-empty">
                <Sparkles size={18} />
                <strong>等待下一轮建议</strong>
                <span>停顿约 2 秒后会自动给出建议，亦可点击右上角魔法棒立即生成。</span>
              </div>
            )
          ) : (
            activeSuggestions.map((suggestion, index) => {
              const level = levelOf(suggestion);
              const cardKey = `${activeBatch?.id || "cur"}-${suggestion.intent}-${index}`;
              const isCopied = copiedKey === cardKey;
              return (
                <article
                  className={`floating-strategy-card ${index === 0 ? "primary" : ""} ${level}`}
                  key={cardKey}
                >
                  <div className="floating-card-head">
                    <div className="floating-card-title-group">
                      <span className="floating-order-tag">
                        {index === 0 ? "优先回应" : `备选 ${index + 1}`}
                      </span>
                      {suggestion.category && (
                        <span className="floating-category-tag">
                          {suggestion.category}
                        </span>
                      )}
                      <span className={`floating-evidence-tag ${level}`}>
                        {level === "grounded" ? (
                          <>
                            <Check size={11} /> 有依据
                          </>
                        ) : level === "advisory" ? (
                          <>
                            <Sparkles size={11} /> 经验建议
                          </>
                        ) : (
                          <>
                            <ShieldAlert size={11} /> 仅澄清
                          </>
                        )}
                      </span>
                      <strong className="floating-intent-title">
                        {suggestion.intent}
                      </strong>
                    </div>

                    <button
                      className={`floating-copy-action-btn ${isCopied ? "copied" : ""}`}
                      aria-label="复制话术"
                      title="点击复制完整发言话术"
                      onClick={() => copyScript(suggestion.script, cardKey)}
                    >
                      {isCopied ? (
                        <>
                          <Check size={12} /> <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy size={12} /> <span>复制</span>
                        </>
                      )}
                    </button>
                  </div>

                  <p className="floating-script-text">{suggestion.script}</p>

                  {suggestion.sensitive && (
                    <div className="floating-card-alert sensitive">
                      <ShieldAlert size={12} />
                      <span>{suggestion.sensitive}</span>
                    </div>
                  )}

                  {suggestion.notice && (
                    <div className="floating-card-alert notice">
                      <ShieldAlert size={12} />
                      <span>{suggestion.notice}</span>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </main>
      )}
    </div>
  );
}

function formatMeetingStartupError(event: MeetingEvent) {
  const detail = String(event.message || "").trim();
  const stage = String(event.stage || "");
  const descriptions: Record<string, { title: string; action: string }> = {
    microphone: {
      title: "麦克风启动失败",
      action: "请确认设备仍已连接、未被其它程序独占，并在会前页重新测试麦克风。",
    },
    system_audio: {
      title: "系统声音捕获失败",
      action:
        "请确认会议软件使用 Windows 当前默认播放设备；切换耳机或扬声器后需重新开始会议。",
    },
    asr_credentials: {
      title: "语音转写服务启动失败",
      action: "请到设置 → 语音转写检查供应商、凭证和服务开通状态。",
    },
    asr_service: {
      title: "语音转写服务连接失败",
      action: "请检查网络和供应商服务状态；录音尚未开始，可修正后重新进入会议。",
    },
    llm_credentials: {
      title: "建议模型启动失败",
      action: "请到设置 → 话术建议检查供应商、模型名和对应凭证。",
    },
    llm_service: {
      title: "建议模型初始化失败",
      action: "请检查模型配置与本地兼容端点是否可访问。",
    },
    model_load: {
      title: "本地模型或知识库加载失败",
      action: "请检查本地模型文件与 Python 依赖；若只影响声纹，可关闭声纹后继续。",
    },
    voiceprint: {
      title: "声纹识别暂不可用",
      action: "本场将回退到普通说话人逻辑；会后仍可人工改名和改派。",
    },
    recording_file: {
      title: "录音文件写入失败",
      action: "转写与建议可继续，但本场可能没有可回放的录音，请检查数据目录。",
    },
    asr_stop: {
      title: "转写服务收尾异常",
      action: "会议记录仍会继续保存；请在历史详情确认音频与最后几段转写。",
    },
    asr_backpressure: {
      title: "实时转写发送速度落后",
      action: "本地录音仍会完整保存；会后可基于录音重新整理转写。",
    },
    audio: {
      title: "音频通道启动失败",
      action: "请重新测试麦克风；线上会议还需确认 Windows 默认播放设备可用。",
    },
    bridge: {
      title: "本地会议服务启动失败",
      action: "请先运行 M4 一键回归；若仍失败，保留启动窗口中的最后一条错误信息。",
    },
  };
  const description = descriptions[stage] || {
    title: "会议启动失败",
    action: "请根据错误信息检查设置后重试。",
  };
  return `${description.title}${detail ? `：${detail}` : ""} ${description.action}`;
}

export function App() {
  const mode = new URLSearchParams(window.location.search).get("mode");
  return mode === "floating" ? <FloatingStrategyWindow /> : <MainApp />;
}

function MainApp() {
  const [screen, setScreenState] = useState<Screen>("home");
  const setScreen = useCallback((next: Screen) => {
    void meetingNotes.flushAll().then(() => setScreenState(next)).catch(() => {
      notify("笔记保存失败，请重试后再切换页面");
    });
  }, []);
  useEffect(() => {
    const saved = (event: Event) => {
      const value = (event as CustomEvent).detail;
      setRecords((current) => current.map((record) => record.id === value.id &&
        (record.notesUpdatedAt || 0) <= value.notesUpdatedAt ? { ...record, ...value } : record));
    };
    window.addEventListener("meeting-notes-saved", saved);
    const unsubscribe = window.meetingCopilot?.onNotesFlushBeforeClose(() => {
      void meetingNotes.flushAll().then(() => window.meetingCopilot?.completeNotesClose(true))
        .catch(() => {
          notify("笔记保存失败，应用暂未关闭。请在会议笔记中重试。");
          window.meetingCopilot?.completeNotesClose(false);
        });
    });
    const beforeUnload = () => {
      // Browser unload cannot await promises. Drafts are already synchronously durable.
      void meetingNotes.flushAll().catch(() => undefined);
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      unsubscribe?.();
      window.removeEventListener("meeting-notes-saved", saved);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, []);
  const [railExpanded, setRailExpanded] = useState(true);
  const [persisted, setPersisted] = useState(initialState);
  const [persistedLoaded, setPersistedLoaded] = useState(false);
  const [runtime, setRuntime] = useState({
    desktop: false,
    pythonReady: false,
    bridgeReady: false,
    configPresent: false,
  });
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceError, setDeviceError] = useState("");
  const [meetingStatus, setMeetingStatus] = useState<
    "idle" | "starting" | "live" | "stopping" | "ended" | "error"
  >("idle");
  const [statusMessage, setStatusMessage] = useState("尚未开始");
  /** 会前预热（热词同步、依赖导入等） */
  const [warmupLabel, setWarmupLabel] = useState("尚未预热");
  const [meetingPreparationReady, setMeetingPreparationReady] = useState(false);
  const [recordingCue, setRecordingCue] = useState(false);
  const beginRecordingSent = useRef(false);
  const meetingStartRequestedRef = useRef(false);
  const draftOpen = useRef(false);
  const preparedMeetingRef = useRef<{
    signature: string;
    key: string;
    id: string;
    ready: boolean;
    options: MeetingStartOptions;
  } | null>(null);
  const warmupRequestIdRef = useRef(0);
  const lastWarmupElapsedMsRef = useRef<number | undefined>(undefined);
  const [transcript, setTranscript] = useState<TranscriptItem[]>([]);
  const [batches, setBatches] = useState<SuggestionBatch[]>([]);
  const [sceneRecommendation, setSceneRecommendation] = useState<SceneRecommendation | null>(null);
  const [sceneSelectionTouched, setSceneSelectionTouched] = useState(false);
  const [deviceTestStatus, setDeviceTestStatus] = useState<
    "idle" | "testing" | "success" | "error"
  >("idle");
  const [recordingPaused, setRecordingPaused] = useState(false);
  const [suggestionsPaused, setSuggestionsPaused] = useState(false);
  /**
   * 正在生成建议。
   *
   * ⚠️ 桥接层一直在发 `suggestion_status`，渲染层却从来没接过 ——
   *    表现就是点了「现在给建议」什么反应都没有，用户不知道点没点上，
   *    只能干等 6-8 秒（真机反馈）。这个状态就是为了把那段空白填上。
   */
  const [suggesting, setSuggesting] = useState(false);
  const [hotwordsStatus, setHotwordsStatus] = useState<
    NonNullable<MeetingRecord["hotwords"]> | null
  >(null);
  const [lastMeetingError, setLastMeetingError] = useState<
    MeetingRecord["lastError"]
  >(undefined);
  const [records, setRecords] = useState<MeetingRecord[]>([]);
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(null);
  const activeMeetingIdRef = useRef<string | null>(null);
  const [activeMeetingTitle, setActiveMeetingTitle] = useState<string>("");
  const activeMeetingTitleRef = useRef<string>("");
  const lastIncrementalRecordRef = useRef<MeetingRecord | null>(null);
  const pendingPostAsrRef = useRef<{ meetingId: string; model: string } | null>(null);
  const postAsrStartedRef = useRef<string | null>(null);
  const processingTranscriptsRef = useRef(new Set<string>());
  const incrementalDirtySinceRef = useRef<number | null>(null);
  const [meetingStartedAt, setMeetingStartedAt] = useState<number | null>(null);
  const [meetingEndedAt, setMeetingEndedAt] = useState<number | undefined>();
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  // toast 定时器：不清掉前一个的话，前序 setTimeout 会把刚弹出的新提示提前清空
  const toastTimerRef = useRef<number | undefined>(undefined);
  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== undefined) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = undefined;
      setToast("");
    }, 1800);
  }, []);
  // ── 知识范围（项目 / 文档 / 本场选择）──
  const [projects, setProjects] = useState<Project[]>([]);
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const projectDocumentGate = useRef(new ProjectDocumentRequestGate());
  const [projectDocumentsLoading, setProjectDocumentsLoading] = useState(false);
  // 本场会议勾选的文档 ID；只有这些会进入检索
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  // 说话人档案：id → 显示名 / 是否是我 / 是否已合并到别人
  const [speakers, setSpeakers] = useState<Record<string, SpeakerProfile>>({});
  // scope=segment：只改点中的气泡/行；scope=speaker：改这个说话人的全部发言
  const [speakerMenu, setSpeakerMenu] = useState<{
    scope: "segment" | "speaker";
    speakerId: string;
    itemId: string;
    segmentIds: string[];
    x: number;
    y: number;
    openAbove: boolean;
  } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(
    null,
  );
  // 本场录音落盘结果，会议结束时由桥接层回传
  const [recordedAudio, setRecordedAudio] = useState<{
    path: string;
    seconds: number;
    tracks?: Partial<
      Record<
        "mixed" | "mic" | "system",
        { path?: string; seconds?: number | null; ok?: boolean; error?: string }
      >
    >;
  } | null>(null);
  // 转写连接异常状态；为 null 表示正常
  const [asrConnection, setAsrConnection] = useState<{
    state: string;
    message: string;
  } | null>(null);
  const asrChannelErrors = useRef<
    Record<string, { state: string; message: string }>
  >({});
  // fatal error 后桥接进程通常紧接着退出。bridge_closed 不能再把明确错误
  // 覆盖成“会议已正常结束”，否则用户会失去唯一可操作的失败原因。
  const meetingFatalError = useRef(false);
  const idCounter = useRef(0);
  // 正在流式接收的回答卡片 id；null 表示当前没有进行中的流式回答
  const answerStreamId = useRef<string | null>(null);

  useEffect(() => {
    activeMeetingIdRef.current = activeMeetingId;
  }, [activeMeetingId]);

  // onMeetingEvent 只注册一次，但事件处理逻辑必须永远读到最新渲染的
  // 状态（persisted / activeProjectId / activeMeetingId 等）
  const handleMeetingEventRef = useRef(handleMeetingEvent);
  handleMeetingEventRef.current = handleMeetingEvent;
  // 挂载时恢复了活跃会议 → 初始化流程不得再把项目绑定重置为 null
  const restoringActiveMeetingRef = useRef(false);

  useEffect(() => {
    activeMeetingTitleRef.current = activeMeetingTitle;
  }, [activeMeetingTitle]);

  /** 顺着合并链找到最终归属的说话人（合并可能是链式的） */
  function resolveSpeakerId(
    id: string | null | undefined,
    table = speakers,
  ): string | null {
    if (!id) return null;
    let current = id;
    const seen = new Set<string>();
    while (table[current]?.mergedInto && !seen.has(current)) {
      seen.add(current);
      current = table[current].mergedInto!;
    }
    return current;
  }

  /** 某条发言最终显示的说话人名（重命名/合并/标记我都在此收敛） */
  function displaySpeaker(item: TranscriptItem): string {
    const resolved = resolveSpeakerId(item.speakerId);
    if (!resolved) return item.speaker;
    const profile = speakers[resolved];
    if (!profile) return item.speaker;
    return profile.isMe ? "我" : profile.name;
  }

  // 传给 memo 化子组件的回调必须引用稳定：ref 保住最新实现，useCallback
  // 保住同一个函数身份（避免长会议里每段转写都触发全列表重渲染）
  const displaySpeakerRef = useRef(displaySpeaker);
  displaySpeakerRef.current = displaySpeaker;
  const resolveSpeakerIdRef = useRef(resolveSpeakerId);
  resolveSpeakerIdRef.current = resolveSpeakerId;
  const stableDisplaySpeaker = useCallback(
    (item: TranscriptItem) => displaySpeakerRef.current(item),
    [],
  );
  const stableResolveSpeakerKey = useCallback(
    (item: TranscriptItem) =>
      resolveSpeakerIdRef.current(item.speakerId) || `name:${item.speaker}`,
    [],
  );
  const stableOnOpenSpeakerMenu = useCallback(
    (
      speakerId: string,
      itemId: string,
      segmentIds: string[],
      rect: DOMRect,
      scope: "segment" | "speaker",
    ) => {
      const pos = placeFixedMenu(rect, {
        width: 240,
        estimatedHeight: scope === "speaker" ? 280 : 220,
      });
      setSpeakerMenu({
        scope,
        speakerId,
        itemId,
        segmentIds,
        x: pos.x,
        y: pos.y,
        openAbove: pos.openAbove,
      });
    },
    [],
  );
  const stableOnCopy = useCallback((value: string) => {
    void navigator.clipboard.writeText(value);
    notify("话术已复制");
  }, []);
  const stableOnOpenFloating = useCallback(() => {
    void window.meetingCopilot?.openFloatingStrategy();
  }, []);

  const meSpeakerId = useMemo(
    () => Object.values(speakers).find((s) => s.isMe)?.id ?? null,
    [speakers],
  );

  /** 可作为合并/改派目标的说话人：排除自己和已被合并掉的 */
  function otherSpeakers(excludeId: string) {
    return Object.values(speakers).filter(
      (profile) => profile.id !== excludeId && !profile.mergedInto,
    );
  }

  /** 从一批发言中批量登记说话人（恢复历史会议、演示模式用） */
  function registerSpeakersFrom(items: TranscriptItem[], meId?: string | null) {
    setSpeakers((current) => {
      const next = { ...current };
      for (const item of items) {
        if (!item.speakerId || next[item.speakerId]) continue;
        next[item.speakerId] = {
          id: item.speakerId,
          name:
            item.speakerId === "me"
              ? "我"
              : item.speakerId === "other"
                ? "对方"
                : item.speaker && item.speaker !== "我"
                  ? item.speaker
                  : `说话人${item.speakerId}`,
          isMe:
            item.speakerId === "me" ||
            (meId ? item.speakerId === meId : item.speaker === "我"),
          mergedInto: null,
        };
      }
      return next;
    });
  }

  /** 收到新的角色编号时登记；已存在则保持用户改过的名字 */
  function ensureSpeaker(speakerId: string | null | undefined) {
    if (!speakerId) return;
    const defaultName =
      speakerId === "me"
        ? "我"
        : speakerId === "other"
          ? "对方"
          : `说话人${speakerId}`;
    setSpeakers((current) =>
      current[speakerId]
        ? current
        : {
            ...current,
            [speakerId]: {
              id: speakerId,
              name: defaultName,
              isMe: speakerId === "me",
              mergedInto: null,
            },
          },
    );
  }

  function renameSpeaker(id: string, name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSpeakers((current) => ({
      ...current,
      [id]: { ...current[id], name: trimmed },
    }));
    notify(`已重命名为「${trimmed}」，该说话人的全部发言同步更新`);
  }

  /** 标记为"我"。全场唯一，并同步告知桥接层以切换建议立场 */
  function markAsMe(id: string) {
    setSpeakers((current) => {
      const next: Record<string, SpeakerProfile> = {};
      for (const [key, profile] of Object.entries(current)) {
        next[key] = { ...profile, isMe: key === id };
      }
      return next;
    });
    void window.meetingCopilot?.setMeSpeaker(id).catch(() => undefined);
    notify("已标记为「我」，我说话时不再触发建议");
  }

  /**
   * 把 sourceId 的全部发言硬改派到 targetId。
   *
   * ⚠️ 以前只写 mergedInto 软链接：会中显示对了，但落库/重载后合并链丢失，
   *    历史「实时转写」归属会和会中完全对不上。这里直接改 speakerId。
   */
  function mergeSpeaker(sourceId: string, targetId: string) {
    if (sourceId === targetId) return;
    const source = speakers[sourceId];
    const target = speakers[targetId];
    // 全量改派的目标身份优先：把「我」改派给「对方」时，不能把目标
    // 反向升级成「我」。同时把历史脏数据里的 other.isMe=true 清掉。
    const targetIsMe = targetId !== "other" && Boolean(target?.isMe);
    const sourceWasMe = Boolean(source?.isMe);
    const targetName = targetIsMe ? "我" : target?.name || targetId;
    setTranscript((current) =>
      current.map((item) =>
        item.speakerId === sourceId
          ? { ...item, speakerId: targetId, speaker: targetName }
          : item,
      ),
    );
    setSpeakers((current) => {
      const next: Record<string, SpeakerProfile> = { ...current };
      if (target) {
        for (const [key, profile] of Object.entries(next)) {
          next[key] = {
            ...profile,
            isMe: key === targetId
              ? targetIsMe
              : profile.isMe && key !== sourceId,
          };
        }
      }
      delete next[sourceId];
      return next;
    });
    if (sourceWasMe && !targetIsMe) {
      // 当前「我」被明确改派到对方后，不要把对方继续当成我；
      // 后续可在正确的说话人菜单上重新标记「我」。
      void window.meetingCopilot?.setMeSpeaker(null).catch(() => undefined);
    } else if (targetIsMe) {
      void window.meetingCopilot?.setMeSpeaker(targetId).catch(() => undefined);
    }
    notify(
      `已将「${sourceWasMe ? "我" : source?.name || sourceId}」的全部发言归到「${targetName}」`,
    );
  }

  /** 采纳某批里的某条建议（每批单选，再点取消）。触发既有自动保存落库。 */
  function adoptSuggestion(batchId: string, position: number) {
    setBatches((current) =>
      current.map((batch) =>
        batch.id !== batchId
          ? batch
          : {
              ...batch,
              suggestions: batch.suggestions.map((s, i) => ({
                ...s,
                // 目标条 toggle；同批其它条一律清除（每批单选）
                adopted: i === position ? !s.adopted : false,
              })),
            },
      ),
    );
  }
  // 稳定引用版：传给 memo 化的建议卡/转写气泡，避免每次渲染都击穿 memo
  const adoptSuggestionRef = useRef(adoptSuggestion);
  adoptSuggestionRef.current = adoptSuggestion;
  const stableAdoptSuggestion = useCallback(
    (batchId: string, position: number) => adoptSuggestionRef.current(batchId, position),
    [],
  );

  const [liveLearning, setLiveLearning] = useState(false);
  const liveSample = speakerMenu?.scope === "segment" && meetingStatus === "live" &&
    persisted.meetingMode !== "online" && activeMeetingId
    ? transcript.filter(t => t.isFinal && speakerMenu.segmentIds.includes(t.id) &&
        t.audioStartMs != null && t.audioEndMs != null && t.audioEndMs - t.audioStartMs >= 3000)
      .sort((a,b) => (b.audioEndMs! - b.audioStartMs!) - (a.audioEndMs! - a.audioStartMs!))[0]
    : undefined;

  async function learnLiveSample(item: TranscriptItem) {
    const meetingId = activeMeetingId;
    if (!meetingId || !window.meetingCopilot || liveLearning) return;
    setSpeakerMenu(null);
    const startMs = item.audioStartMs!;
    const endMs = Math.min(startMs + 15000, item.audioEndMs!);
    if (!window.confirm(`确认这段只有你在说话？
「${item.text.slice(0, 70)}」
取开头 ${((endMs-startMs)/1000).toFixed(1)} 秒保存在本机，启用本场和以后线下会议的声纹识别。可在设置中撤回最近一段。`)) return;
    setLiveLearning(true);
    notify("正在学习你的声音，录音继续");
    try {
      await window.meetingCopilot.enrollVoiceprint({ append: true, clip: { meetingId, startMs, endMs } });
      setPersisted(current => ({ ...current, voiceprintEnabled: true }));
      if (activeMeetingIdRef.current === meetingId) reassignUtterance(item.id, "me", "我");
      notify("声纹已保存，正在更新本场识别");
    } catch (error) {
      notify(error instanceof Error ? error.message : "学习失败，请换一段清晰的独白");
    } finally { setLiveLearning(false); }
  }

  function sendSpeakerFeedback(ids: Set<string>, isMe: boolean) {
    if (meetingStatus !== "live" || !activeMeetingId) return;
    const utteranceIds = transcript
      .filter((item) => item.isFinal && ids.has(item.id))
      .map((item) => item.id);
    if (utteranceIds.length) {
      void window.meetingCopilot?.correctLiveSpeaker(activeMeetingId, utteranceIds, isMe)
        .catch(() => undefined);
    }
  }

  /**
   * 把选中的发言拆出来，归给一个新建的说话人。
   *
   * ⚠️ 这是「整人合并」的反向操作。仅用于确实出现第三人时；
   *    两人会里把误标成「我」的段落挪走，应优先改派给已有「对方」。
   *
   * 新说话人用 local- 前缀，避免与 ASR 返回的数字编号撞号。
   */
  function splitToNewSpeaker(itemIds: string[], label?: string) {
    if (!itemIds.length) return;
    const newId = `local-${Date.now().toString(36)}`;
    const ordinal =
      Object.values(speakers).filter((p) => !p.mergedInto).length + 1;
    const name = label || `说话人${ordinal}`;
    setSpeakers((current) => ({
      ...current,
      [newId]: {
        id: newId,
        name,
        isMe: false,
        mergedInto: null,
      },
    }));
    const idSet = new Set(itemIds);
    setTranscript((current) =>
      current.map((item) =>
        idSet.has(item.id)
          ? { ...item, speakerId: newId, speaker: name }
          : item,
      ),
    );
    sendSpeakerFeedback(idSet, false);
    notify(`已拆分为「${name}」，可再点名字重命名`);
  }

  /** 把一段（可含合并气泡内多条）发言改派给另一个说话人 */
  function reassignUtterance(
    itemIds: string | string[],
    targetSpeakerId: string,
    targetLabel?: string,
  ) {
    const idSet = new Set(Array.isArray(itemIds) ? itemIds : [itemIds]);
    const targetIsMe =
      targetSpeakerId !== "other" &&
      (targetSpeakerId === "me" || Boolean(speakers[targetSpeakerId]?.isMe));
    const label =
      targetLabel ||
      (targetIsMe
        ? "我"
        : speakers[targetSpeakerId]?.name || targetSpeakerId);
    setSpeakers((current) => ({
      ...current,
      [targetSpeakerId]: {
        ...(current[targetSpeakerId] || {}),
        id: targetSpeakerId,
        name: current[targetSpeakerId]?.name || (targetIsMe ? "我" : label),
        isMe: targetIsMe,
        mergedInto: current[targetSpeakerId]?.mergedInto || null,
      },
    }));
    setTranscript((current) =>
      current.map((item) =>
        idSet.has(item.id)
          ? { ...item, speakerId: targetSpeakerId, speaker: label }
          : item,
      ),
    );
    sendSpeakerFeedback(idSet, targetIsMe);
    notify(`已把这段改派给「${label}」`);
  }

  /** 气泡误标时：优先落到已有对方；没有则创建规范的 other，而不是 speaker-N */
  function reassignUtteranceToOther(itemIds: string | string[]) {
    const ids = Array.isArray(itemIds) ? itemIds : [itemIds];
    const meIds = new Set(
      Object.values(speakers)
        .filter((s) => s.isMe)
        .map((s) => s.id),
    );
    const preferred = preferredOtherSpeakerId(
      Object.keys(speakers),
      Object.fromEntries(
        Object.values(speakers).map((s) => [s.id, s.name]),
      ),
      meIds,
      speakerMenu?.speakerId || null,
    );
    if (preferred) {
      reassignUtterance(ids, preferred);
      return;
    }
    reassignUtterance(ids, "other", "对方");
  }

  // 当前项目挑选的"可用资料"文档 id（多对多关联，会前范围沿用这些）
  const [projectDocIds, setProjectDocIds] = useState<string[]>([]);

  /**
   * 本场可选文档：
   * - 有项目 → 该项目勾选的「可用资料」
   * - 无项目 → 全局知识库（会议可不属于任何项目）
   */
  const availableDocuments = useMemo(
    () =>
      activeProjectId
        ? documents.filter((doc) => projectDocIds.includes(doc.id))
        : documents,
    [documents, projectDocIds, activeProjectId],
  );

  async function refreshKnowledge() {
    if (!window.meetingCopilot) return;
    const [nextProjects, nextDocuments] = await Promise.all([
      window.meetingCopilot.listProjects(),
      window.meetingCopilot.listDocuments(), // 全局库
    ]);
    setProjects(nextProjects);
    setDocuments(nextDocuments);
    return { nextProjects, nextDocuments };
  }

  // 同项目刷新保留手动选择，只默认勾选新加入项目的资料。
  const previousScope = useRef<{ project: string | null; ids: string[] }>({ project: null, ids: [] });
  useEffect(() => {
    const request = projectDocumentGate.current.begin(activeProjectId);
    const previous = previousScope.current;
    const changed = previous.project !== activeProjectId;
    if (changed) {
      previousScope.current = { project: activeProjectId, ids: [] };
      setProjectDocIds([]);
      setSelectedDocIds([]);
    }
    if (!window.meetingCopilot || !activeProjectId) {
      setSelectedDocIds(current => current.filter(id => documents.some(doc => doc.id === id && doc.exists)));
      setProjectDocumentsLoading(false);
      return;
    }
    setProjectDocumentsLoading(true);
    void window.meetingCopilot
      .getProjectDocuments(activeProjectId)
      .then((ids) => {
        if (!projectDocumentGate.current.isCurrent(request)) return;
        const valid = documents.filter(doc => doc.exists && ids.includes(doc.id)).map(doc => doc.id);
        setSelectedDocIds(current => valid.filter(id => changed || !previous.ids.includes(id) || current.includes(id)));
        previousScope.current = { project: activeProjectId, ids: valid };
        setProjectDocIds(ids);
        setProjectDocumentsLoading(false);
      })
      .catch(() => {
        if (!projectDocumentGate.current.isCurrent(request)) return;
        setProjectDocIds([]);
        setProjectDocumentsLoading(false);
      });
  }, [activeProjectId, documents]);

  const selectedDevice = useMemo(
    () => devices.find((item) => item.index === persisted.selectedDevice),
    [devices, persisted.selectedDevice],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = persisted.theme;
  }, [persisted.theme]);

  useEffect(() => {
    let active = true;
    if (!window.meetingCopilot) return;
    // ⚠️ 必须经 ref 间接调用：handleMeetingEvent 每次渲染都是新闭包，直接
    //    注册的话引用的 persisted / activeProjectId / activeMeetingId 会永远
    //    冻结在首帧默认值（"in_person" / "general" / null）。
    const dispose = window.meetingCopilot.onMeetingEvent((event) =>
      handleMeetingEventRef.current(event),
    );
    async function bootstrap() {
      try {
        const [saved, status, meetingRecords] = await Promise.all([
          window.meetingCopilot!.loadState(),
          window.meetingCopilot!.runtimeStatus(),
          window.meetingCopilot!.listMeetingSummaries
            ? window.meetingCopilot!.listMeetingSummaries({ limit: 50 }).then((page) => page.records)
            : window.meetingCopilot!.listMeetingRecords(),
        ]);
        if (!active) return;
        if (saved) setPersisted(mergePersistedState(saved));
        setRuntime(status);
        setRecords(meetingRecords);
      // 若后台有正在进行的活跃会议且前端未连接，自动恢复会中状态
        if (status?.activeMeetingId) {
        const runningId = String(status.activeMeetingId);
        // ⚠️ 列表接口返回的是空壳摘要（transcript/batches 为空数组）。
        //    必须无条件加载完整档案，否则窗口重载后会"恢复"出一场
        //    转写和建议全被清空的假会议。
        restoringActiveMeetingRef.current = true;
        const currentRecord =
          (await window.meetingCopilot!.loadMeetingRecord(runningId)) ||
          meetingRecords.find((r) => r.id === runningId) ||
          null;
        if (currentRecord && active) {
          setActiveMeetingId(runningId);
          const runningTitle = currentRecord.title || "";
          setActiveMeetingTitle(runningTitle);
          activeMeetingTitleRef.current = runningTitle;
          setMeetingStartedAt(currentRecord.startedAt);
          setPersisted((cur) => ({
            ...cur,
            meetingTitle: runningTitle || cur.meetingTitle,
            scene: currentRecord.scene || cur.scene,
            meetingMode: currentRecord.meetingMode || cur.meetingMode,
          }));
          setMeetingStatus("live");
          setTranscript(currentRecord.transcript || []);
          setBatches(currentRecord.batches || []);
          setRecordedAudio({
            path: currentRecord.audioPath || "",
            seconds: currentRecord.audioSeconds || 0,
          });
          // 补齐完整会中状态：说话人、项目绑定、热词与最近错误
          const restoredSpeakers: Record<string, SpeakerProfile> = {};
          for (const profile of currentRecord.speakers || []) {
            restoredSpeakers[profile.id] = profile;
          }
          setSpeakers(restoredSpeakers);
          setActiveProjectId(currentRecord.projectId ?? null);
          setHotwordsStatus(currentRecord.hotwords ?? null);
          setLastMeetingError(currentRecord.lastError);
          setScreen("meeting");
          setStatusMessage("已自动恢复正在进行的会议");
        }
        }
      } catch (error) {
        if (active) notify(`本地初始化失败：${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (active) setPersistedLoaded(true);
      }
    }
    void bootstrap();
    return () => {
      active = false;
      dispose();
    };
  }, []);

  useEffect(() => {
    if (!persistedLoaded) return;
    let cancelled = false;
    let retryTimer: number | undefined;
    let debounceTimer: number | undefined;
    const save = async () => {
      if (cancelled) return;
      try {
        if (window.meetingCopilot) {
          await window.meetingCopilot.saveState(persisted);
        } else {
          localStorage.setItem("meeting-copilot-state", JSON.stringify(persisted));
        }
      } catch (error) {
        if (cancelled) return;
        notify(`设置保存失败，正在重试：${error instanceof Error ? error.message : String(error)}`);
        retryTimer = window.setTimeout(() => void save(), 1000);
      }
    };
    // 300ms 防抖：敲字/连点时不必每按一键就写一次本地存储
    debounceTimer = window.setTimeout(() => void save(), 300);
    return () => {
      cancelled = true;
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [persisted, persistedLoaded]);

  useEffect(() => {
    if (!window.meetingCopilot) {
      const saved = localStorage.getItem("meeting-copilot-state");
      if (saved) setPersisted(mergePersistedState(JSON.parse(saved)));
      const savedRecords = localStorage.getItem("meeting-copilot-records");
      if (savedRecords) setRecords(JSON.parse(savedRecords));
      setPersistedLoaded(true);
      return;
    }
    void (async () => {
      await refreshKnowledge();
      // 旧版本配置里可能残留 lastProjectId 字段，读取时直接忽略。
      // 新会议不再继承上场项目。
      // ⚠️ 挂载时恢复出了活跃会议（带项目绑定）→ 绝不能把它抹成 null，
      //    否则恢复的会议会丢失项目归属与项目词库。
      if (restoringActiveMeetingRef.current || activeMeetingIdRef.current) return;
      setActiveProjectId(null);
      setSelectedDocIds([]);
    })();
  }, []);



  useEffect(() => {
    if (screen !== "prepare") return;
    if (!persisted.meetingTitle) {
      setPersisted((cur) => ({ ...cur, meetingTitle: generateDefaultMeetingTitle() }));
    }
    if (projectDocumentsLoading || deviceTestStatus === "testing") return;
    const previous = preparedMeetingRef.current;
    if (previous?.signature === preparationSignature()) {
      setMeetingPreparationReady(previous.ready);
      if (previous.ready) setWarmupLabel("点击开始后将直接开录");
      return;
    }
    setMeetingPreparationReady(false);
    setWarmupLabel("正在准备会议服务…");
    const timer = window.setTimeout(() => {
      if (!meetingStartRequestedRef.current) void runMeetingWarmup();
    }, previous ? 450 : 60);
    return () => window.clearTimeout(timer);
  }, [
    deviceTestStatus,
    screen,
    activeProjectId,
    projectDocumentsLoading,
    availableDocuments,
    selectedDocIds,
    persisted.selectedDevice,
    persisted.meetingMode,
    persisted.scene,
    persisted.responseTone,
    persisted.customTonePrompt,
    persisted.llmProvider,
    persisted.llmModel,
    persisted.asrProvider,
    persisted.asrModel,
    persisted.localAsrModel,
    persisted.asrLang,
    persisted.voiceprintEnabled,
    persisted.meThreshold,
    persisted.silenceSeconds,
    persisted.suggestionCount,
    persisted.audioHpfEnabled,
    persisted.audioAgcEnabled,
  ]);

  useEffect(() => {
    // 凭据、声纹或热词可能改变，普通导航则保留待命进程。
    if (screen !== "settings" && screen !== "glossary") return;
    ++warmupRequestIdRef.current;
    if (meetingStartRequestedRef.current) return;
    const prepared = preparedMeetingRef.current;
    if (!prepared) return;
    preparedMeetingRef.current = null;
    setMeetingPreparationReady(false);
    void window.meetingCopilot?.discardMeetingPreparation?.(prepared.key);
  }, [screen]);

  useEffect(() => {
    if (screen !== "prepare") return;
    let active = true;
    const input = {
      title: persisted.meetingTitle,
      projectName: projects.find((project) => project.id === activeProjectId)?.name || null,
      documentNames: availableDocuments
        .filter((document) => selectedDocIds.includes(document.id))
        .map((document) => document.name),
    };
    if (!window.meetingCopilot) {
      const corpus = [input.title, input.projectName, ...input.documentNames].join(" ").toLowerCase();
      const scene: MeetingScene = /(需求|评审|澄清|接口|验收|业务规则|异常|范围|prd)/i.test(corpus)
        ? "requirements"
        : /(售前|客户|报价|商务|方案|招投标|采购|销售|预算)/i.test(corpus)
          ? "sales"
          : "general";
      if (active) {
        setSceneRecommendation({
          scene,
          label: SCENE_META[scene].label,
          reason: scene === "general" ? "没有明显的业务信号，先使用通用会议。" : `命中了${SCENE_META[scene].short}场景关键词。`,
          confidence: scene === "general" ? "low" : "medium",
        });
      }
      return () => {
        active = false;
      };
    }
    void window.meetingCopilot
      .recommendMeetingScene(input)
      .then((recommendation) => {
        if (active) setSceneRecommendation(recommendation);
      })
      .catch(() => {
        if (active) setSceneRecommendation(null);
      });
    return () => {
      active = false;
    };
  }, [
    activeProjectId,
    availableDocuments,
    persisted.meetingTitle,
    projects,
    screen,
    selectedDocIds,
  ]);

  // 新建会议默认跟随当前推荐；用户一旦手动点过场景，就尊重手动选择。
  useEffect(() => {
    if (
      screen !== "prepare" ||
      !sceneRecommendation ||
      !shouldAutoApplySceneRecommendation(
        sceneRecommendation,
        sceneSelectionTouched,
      )
    ) {
      return;
    }
    setPersisted((current) =>
      current.scene === sceneRecommendation.scene
        ? current
        : { ...current, scene: sceneRecommendation.scene },
    );
  }, [sceneRecommendation, sceneSelectionTouched, screen]);

  useEffect(() => {
    if (!activeMeetingId || !meetingStartedAt) return;
    if (meetingStatus === "idle") return;
    if (postAsrStartedRef.current === activeMeetingId) return;
    // 流式回答正在吐字时跳过：每来一个 delta 都触发一次全量 diff 太浪费，
    // 等 answer 完成事件更新 batches 后自然会再保存一次。
    // ⚠️ 会议已结束/出错时必须放行，否则最终状态（completed/error）
    //    会被卡住的流式 id 挡住，永远落不了库。
    if (
      answerStreamId.current !== null &&
      meetingStatus !== "ended" &&
      meetingStatus !== "error"
    ) {
      return;
    }
    const meetingTitleToSave =
      activeMeetingTitle.trim() ||
      persisted.meetingTitle.trim() ||
      "未命名会议";
    if (lastIncrementalRecordRef.current?.id !== activeMeetingId) {
      lastIncrementalRecordRef.current = null;
      incrementalDirtySinceRef.current = Date.now();
    }
    if (incrementalDirtySinceRef.current == null) {
      incrementalDirtySinceRef.current = Date.now();
    }
    const maxDelayRemaining = Math.max(
      0,
      2000 - (Date.now() - incrementalDirtySinceRef.current),
    );
    const timer = window.setTimeout(() => {
      // ⚠️ record 的构造移进 setTimeout：几百条转写/批次的归一化是
      //    O(L+N) 的工作，每次状态变化都同步做一遍会拖慢会中 UI。
      const record: MeetingRecord = {
        id: activeMeetingId,
        title: meetingTitleToSave,
        startedAt: meetingStartedAt,
        endedAt: meetingEndedAt,
        status:
          meetingStatus === "ended" || meetingStatus === "error"
            ? "completed"
            : "active",
        scene: persisted.scene || "general",
        runtimeConfig: buildRuntimeConfigSnapshot(persisted, hotwordsStatus),
        meetingMode: persisted.meetingMode || "in_person",
        projectId: activeProjectId,
        // 落库时固化合并链：speakerId 改写到最终归属，名字与会中显示一致；并确保 ID 唯一防冲突
        transcript: (() => {
          const seenIds = new Set<string>();
          const result: TranscriptItem[] = [];
          for (const item of transcript) {
            if (!item.isFinal) continue;
            const resolvedId = resolveSpeakerId(item.speakerId);
            let itemId = item.id;
            if (seenIds.has(itemId)) {
              itemId = `${itemId}-${result.length + 1}`;
            }
            seenIds.add(itemId);
            result.push({
              ...item,
              id: itemId,
              speakerId: resolvedId,
              speaker: displaySpeaker({ ...item, speakerId: resolvedId }),
            });
          }
          return result;
        })(),
        batches: (() => {
          const seenIds = new Set<string>();
          const result: SuggestionBatch[] = [];
          for (const b of batches) {
            let bId = b.id;
            if (seenIds.has(bId)) {
              bId = `${bId}-${result.length + 1}`;
            }
            seenIds.add(bId);
            result.push({ ...b, id: bId });
          }
          return result;
        })(),
        speakers: (() => {
          const seenIds = new Set<string>();
          const list = Object.values(speakers).filter((profile) => !profile.mergedInto);
          const result: typeof list = [];
          for (const sp of list) {
            const spId = String(sp.id);
            if (seenIds.has(spId)) continue;
            seenIds.add(spId);
            result.push(sp);
          }
          return result;
        })(),
        audioPath: recordedAudio?.path ?? null,
        audioSeconds: recordedAudio?.seconds ?? null,
        micAudioPath: recordedAudio?.tracks?.mic?.path ?? null,
        micAudioSeconds: recordedAudio?.tracks?.mic?.seconds ?? null,
        systemAudioPath: recordedAudio?.tracks?.system?.path ?? null,
        systemAudioSeconds: recordedAudio?.tracks?.system?.seconds ?? null,
        hotwords: hotwordsStatus || undefined,
        lastError: lastMeetingError,
        // 不在此处重复写快照：会中自动保存频繁触发，
        // 快照已在 startMeeting 时落库，数据层对空数组也不会覆写
        documents: [],
      };
      if (!window.meetingCopilot?.saveMeetingDelta) {
        void saveRecord(record).catch(() => notify("会议记录保存失败"));
        return;
      }
      const delta = buildMeetingDelta(lastIncrementalRecordRef.current, record);
      void window.meetingCopilot
        .saveMeetingDelta(delta)
        .then(() => {
          lastIncrementalRecordRef.current = record;
          incrementalDirtySinceRef.current = null;
          setRecords((current) => {
            const existing = current.find((item) => item.id === record.id);
            return [
              {
                ...record,
                // 增量保存不带笔记 / 纪要 / 知识范围快照；这些字段以
                // 内存中已有的为准，绝不能被会中保存抹掉
                documents: existing?.documents || record.documents,
                minutes: existing?.minutes || record.minutes,
                notesMarkdown: existing?.notesMarkdown,
                notesUpdatedAt: existing?.notesUpdatedAt,
              },
              ...current.filter((item) => item.id !== record.id),
            ].sort((a, b) => b.startedAt - a.startedAt);
          });
          const pending = pendingPostAsrRef.current;
          if (meetingStatus === "ended" && record.audioPath && pending?.meetingId === record.id) {
            pendingPostAsrRef.current = null;
            postAsrStartedRef.current = record.id;
            void runDiarizeMeeting(record.id, record.title, { asrModel: pending.model });
          }
        })
        .catch(() => notify("会议记录增量保存失败，将在下次变化时重试"));
    }, Math.min(250, maxDelayRemaining));
    return () => window.clearTimeout(timer);
  }, [
    activeMeetingId,
    activeMeetingTitle,
    activeProjectId,
    batches,
    meetingEndedAt,
    meetingStartedAt,
    meetingStatus,
    persisted.meetingMode,
    recordedAudio,
    hotwordsStatus,
    lastMeetingError,
    persisted.scene,
    persisted.meetingTitle,
    persisted.llmProvider,
    persisted.llmModel,
    persisted.asrProvider,
    persisted.asrModel,
    persisted.localAsrModel,
    persisted.asrLang,
    persisted.suggestionCount,
    persisted.silenceSeconds,
    persisted.responseTone,
    persisted.customTonePrompt,
    speakers,
    transcript,
  ]);

  function handleMeetingEvent(event: MeetingEvent) {
    if (event.preparation === true) {
      const prepared = preparedMeetingRef.current;
      if (!prepared || String(event.preparationKey || "") !== prepared.key) return;
      if (event.type === "status") {
        const stage = String(event.stage || "");
        if (stage === "ready") {
          prepared.ready = true;
          setMeetingPreparationReady(true);
          setWarmupLabel("会前准备就绪 · 点击开始后将直接开录");
        } else if (event.message) {
          setWarmupLabel(`会前准备：${String(event.message)}`);
        }
      } else if (event.type === "error" && event.fatal === true) {
        setMeetingPreparationReady(false);
        setWarmupLabel(`会前准备失败：${String(event.message || "本地服务异常")}`);
      } else if (event.type === "bridge_closed") {
        preparedMeetingRef.current = null;
        setMeetingPreparationReady(false);
        setWarmupLabel("待命已结束，点击开始会议可重新连接");
      }
      return;
    }
    // 转写连接状态（PRD TRS-6）：录音不中断，但必须让用户知道
    // 这段时间没有转写，否则他会误以为"没人说话"
    if (event.type === "knowledge_scope") {
      const parseErrors = Array.isArray(event.parseErrors)
        ? (event.parseErrors as Array<{ path?: string; message?: string }>)
        : [];
      if (parseErrors.length) {
        const first = parseErrors[0];
        const name = String(first.path || "")
          .replaceAll("\\", "/")
          .split("/")
          .at(-1);
        notify(
          `${parseErrors.length} 份知识文档未能解析：${name || "未知文档"}（${first.message || "无法解析"}）`,
        );
      }
      return;
    }
    if (event.type === "speaker_calibration") {
      if (event.status === "applied") notify("已改派发言，并用于本场声纹校准");
      if (event.status === "removed") notify("已改回「我」，并撤回这段声纹校准");
      if (event.status === "skipped") {
        const reasons: Record<string, string> = {
          unaligned: "这段转写缺少可靠的录音时间",
          no_speech: "这段还没有可用于校准的有效语音",
          too_short: "这段有效语音太短",
          inconsistent: "这段声音前后差异较大，可选一段同一人连续说的话",
          audio_unavailable: "暂时无法读取这段录音",
        };
        const reason = reasons[String(event.reason)];
        notify(`已改派发言。${reason || "所选语音暂未达到声纹校准条件"}`);
      }
      return;
    }
    if (event.type === "voiceprint_ready") {
      ensureSpeaker("me");
      ensureSpeaker("other");
      setSpeakers((current) => {
        const next: Record<string, SpeakerProfile> = { ...current };
        for (const [key, profile] of Object.entries(next)) {
          next[key] = { ...profile, isMe: key === "me" };
        }
        if (!next.me) {
          next.me = { id: "me", name: "我", isMe: true, mergedInto: null };
        } else {
          next.me = { ...next.me, isMe: true, name: next.me.name || "我" };
        }
        return next;
      });
      setStatusMessage("声纹认「我」已就绪");
      return;
    }
    if (event.type === "me_changed") {
      const sid = typeof event.speakerId === "string" ? event.speakerId : null;
      if (sid) {
        ensureSpeaker(sid);
        setSpeakers((current) => {
          const next: Record<string, SpeakerProfile> = {};
          for (const [key, profile] of Object.entries(current)) {
            next[key] = { ...profile, isMe: key === sid };
          }
          if (!next[sid]) {
            next[sid] = {
              id: sid,
              name: sid === "me" ? "我" : `说话人${sid}`,
              isMe: true,
              mergedInto: null,
            };
          }
          return next;
        });
      }
      return;
    }
    if (event.type === "asr_connection") {
      const state = String(event.state || "");
      const message = String(event.message || "");
      const channel = String(event.channel || "microphone");
      if (state === "connected" || state === "reconnected") {
        delete asrChannelErrors.current[channel];
      } else {
        asrChannelErrors.current[channel] = { state, message };
      }
      const failing = Object.entries(asrChannelErrors.current)[0];
      setAsrConnection(
        failing
          ? {
              state: failing[1].state,
              message: `${failing[0] === "system" ? "系统音频" : "麦克风"}：${failing[1].message}`,
            }
          : null,
      );
      if (state === "reconnected") notify("转写连接已恢复");
      return;
    }
    if (event.type === "ended" && event.audio) {
      const audio = event.audio as {
        path?: string;
        seconds?: number;
        tracks?: Record<
          string,
          { path?: string; seconds?: number | null; ok?: boolean; error?: string }
        >;
      };
      if (activeMeetingId && audio.path && persisted.postMeetingAsrModel) {
        pendingPostAsrRef.current = {
          meetingId: activeMeetingId,
          model: persisted.postMeetingAsrModel,
        };
      }
      setRecordedAudio((current) => ({
        path: String(audio.path || current?.path || ""),
        seconds: Number(audio.seconds ?? current?.seconds ?? 0),
        tracks: {
          ...(current?.tracks || {}),
          ...(audio.tracks || {}),
        },
      }));
    }
    if (event.type === "recording_file" && event.path) {
      const tracks = (event.tracks || {}) as Record<
        string,
        { path?: string; seconds?: number | null; ok?: boolean; error?: string }
      >;
      setRecordedAudio((current) => ({
        path: String(event.path),
        seconds: Number(current?.seconds || 0),
        tracks: { ...(current?.tracks || {}), ...tracks },
      }));
    }
    if (event.type === "status") {
      setStatusMessage(String(event.message || ""));
      if (event.stage === "asr_config" && event.message) {
        notify(String(event.message));
      }
      if (event.stage === "hotwords") {
        const allowed = new Set([
          "pending",
          "empty",
          "loaded",
          "degraded",
          "unsupported",
        ]);
        const status = String(event.hotwordStatus || "degraded");
        setHotwordsStatus({
          status: allowed.has(status)
            ? (status as NonNullable<MeetingRecord["hotwords"]>["status"])
            : "degraded",
          count: Math.max(0, Math.round(Number(event.hotwordCount) || 0)),
          vocabularyId: event.vocabularyId
            ? String(event.vocabularyId)
            : null,
          reason: event.hotwordReason ? String(event.hotwordReason) : null,
        });
      }
      // 会前 Bridge 已 ready；用户点击后立即开录，不再人为追加 150ms 等待。
      // 会议计时仍从 listening 起算，准备期不打开音频源。
      const startupAction = meetingStartupAction(
        String(event.stage || ""),
        beginRecordingSent.current,
        meetingStartRequestedRef.current,
      );
      if (startupAction.sendBeginRecording) {
        beginRecordingSent.current = true;
        setRecordingCue(true);
        setStatusMessage("准备完成，即将正式开始录制…");
        void window.meetingCopilot?.beginMeetingRecording?.().then((result) => {
          if (result && result.ok === false) {
            setStatusMessage(
              `无法正式开录：${result.reason || "未知错误"}，请结束并重试`,
            );
          }
        });
      }
      if (startupAction.startClock) {
        const liveAt = Date.now();
        setMeetingStartedAt(liveAt);
        setMeetingStatus("live");
        setRecordingCue(false);
        const mid = activeMeetingIdRef.current;
        if (mid && window.meetingCopilot) {
          // ⚠️ 绝不能用 saveMeetingRecord({ transcript: [], batches: [] })
          //    全量覆写：那会清掉已落库的转写、知识范围快照和配置。
          //    这里只更新元数据（标题 / 计时起点 / 项目 / 运行时配置）。
          const startSnapshot: MeetingRecord = {
            id: mid,
            title:
              activeMeetingTitleRef.current ||
              persisted.meetingTitle ||
              "未命名会议",
            startedAt: liveAt,
            status: "active",
            meetingMode: persisted.meetingMode || "in_person",
            scene: persisted.scene || "general",
            projectId: activeProjectId,
            runtimeConfig: buildRuntimeConfigSnapshot(persisted, hotwordsStatus),
            transcript: [],
            batches: [],
          };
          if (window.meetingCopilot.saveMeetingDelta) {
            void window.meetingCopilot
              .saveMeetingDelta({
                meeting: startSnapshot,
                transcriptsUpsert: [],
                transcriptDeleteIds: [],
                batchesUpsert: [],
                batchDeleteIds: [],
              })
              .catch(() => {
                // 会议档案不存在等异常：退回全量保存兜底
                void window.meetingCopilot!
                  .saveMeetingRecord(startSnapshot)
                  .catch(() => undefined);
              });
          } else {
            void window.meetingCopilot
              .saveMeetingRecord(startSnapshot)
              .catch(() => undefined);
          }
        }
      }
      if (startupAction.cancel) {
        setRecordingCue(false);
        setMeetingStatus("ended");
      }
      return;
    }
    if (event.type === "audio_level") {
      audioLevelStore.set(Number(event.level || 0));
      return;
    }
    if (event.type === "controls") {
      setRecordingPaused(Boolean(event.recordingPaused));
      setSuggestionsPaused(Boolean(event.suggestionsPaused));
      setStatusMessage(
        event.recordingPaused
          ? "录制已暂停，不会转写暂停期间的声音"
          : "麦克风已连接，正在听取会议",
      );
      return;
    }
    if (event.type === "device_test_status") {
      if (event.status === "listening") setDeviceTestStatus("testing");
      if (event.status === "completed") setDeviceTestStatus("success");
      return;
    }
    if (event.type === "transcript") {
      const item: TranscriptItem = {
        id: event.id ? String(event.id) : `live-${++idCounter.current}`,
        speaker: String(event.speaker || "未知说话人"),
        speakerId: event.speakerId ? String(event.speakerId) : null,
        text: String(event.text || ""),
        isFinal: Boolean(event.isFinal),
        at: Number(event.at || Date.now()) * (Number(event.at) < 10_000_000_000 ? 1000 : 1),
        audioStartMs:
          event.audioStartMs == null ? null : Number(event.audioStartMs),
        audioEndMs:
          event.audioEndMs == null ? null : Number(event.audioEndMs),
      };
      ensureSpeaker(item.speakerId);
      setTranscript((current) => {
        if (!item.isFinal) {
          return [...current.filter((entry) => entry.isFinal), item];
        }
        const filtered = current.filter(
          (entry) => entry.id !== item.id && entry.isFinal,
        );
        return [...filtered, item];
      });
      return;
    }
    if (event.type === "transcript_patch_last") {
      const append = String(event.append || "");
      if (!append) return;
      setTranscript((current) => {
        let lastFinalIndex = -1;
        for (let index = current.length - 1; index >= 0; index -= 1) {
          if (current[index].isFinal) {
            lastFinalIndex = index;
            break;
          }
        }
        if (lastFinalIndex < 0) return current;
        const updated = [...current];
        const target = updated[lastFinalIndex];
        updated[lastFinalIndex] = {
          ...target,
          text: target.text.endsWith(append)
            ? target.text
            : `${target.text}${append}`,
        };
        return updated;
      });
      return;
    }
    if (event.type === "suggestion_status") {
      if (event.status === "generating") {
        setSuggesting(true);
      } else {
        setSuggesting(false);
        // skipped 时桥接层会带一句原因（如"还没有转写内容"），别让点击悄无声息
        if (event.message) notify(String(event.message));
      }
      return;
    }
    if (event.type === "suggestions") {
      setSuggesting(false);
      setBatches((current) => [
        {
          id: `batch-${++idCounter.current}`,
          suggestions: (event.suggestions || []) as Suggestion[],
          hits: (event.hits || []) as SuggestionBatch["hits"],
          context:
            event.context && typeof event.context === "object"
              ? (event.context as SuggestionContextRange)
              : undefined,
          parseError:
            (event.parseError as SuggestionBatch["parseError"]) || undefined,
          runtime:
            event.runtime && typeof event.runtime === "object"
              ? (event.runtime as SuggestionBatch["runtime"])
              : {
                  provider: String(event.provider || ""),
                  model: String(event.model || ""),
                  elapsed: Number(event.elapsed || 0),
                  trigger: String(event.trigger || "auto"),
                },
          elapsed: Number(event.elapsed || 0),
          at: Number(event.at || Date.now()) * (Number(event.at) < 10_000_000_000 ? 1000 : 1),
        },
        ...current,
      ]);
      return;
    }
    // ASK-3 流式回答：先建占位卡，再逐段追加，首字尽快出现
    if (event.type === "answer_status" && event.status === "generating") {
      const id = `answer-${++idCounter.current}`;
      answerStreamId.current = id;
      const placeholder: SuggestionBatch = {
        id,
        suggestions: [
          {
            // 占位阶段还不知道检索结果，先按最保守的分级显示，
            // answer 事件到达时再按实际 hits 定级
            level: "clarify",
            grounded: false,
            intent: `你的问题：${String(event.question || "")}`,
            script: "",
            references: [],
          },
        ],
        hits: [],
        elapsed: 0,
        at: Date.now(),
      };
      setBatches((current) => [placeholder, ...current]);
      return;
    }
    if (event.type === "answer_delta") {
      const id = answerStreamId.current;
      const delta = String(event.delta || "");
      if (!id) return;
      setBatches((current) =>
        current.map((batch) =>
          batch.id === id
            ? {
                ...batch,
                suggestions: [
                  {
                    ...batch.suggestions[0],
                    script: batch.suggestions[0].script + delta,
                  },
                ],
              }
            : batch,
        ),
      );
      return;
    }
    if (event.type === "answer") {
      const id = answerStreamId.current;
      const refs = ((event.hits || []) as Array<{ source?: string }>)
        .map((hit) => hit.source)
        .filter(Boolean) as string[];
      const hits = (event.hits || []) as SuggestionBatch["hits"];
      // 依据分级由【实际检索结果】决定，不能硬编码。检索为空 = 回答里没有
      // 知识库依据，此时模型给的是经验判断，标 advisory 而非"有依据"。
      const answerLevel: Suggestion["level"] = hits.length
        ? "grounded"
        : "advisory";
      // 若走了流式，用最终文本收尾并补上引用；否则新建一张卡
      if (id) {
        setBatches((current) =>
          current.map((batch) =>
            batch.id === id
              ? {
                  ...batch,
                  hits,
                  context:
                    event.context && typeof event.context === "object"
                      ? (event.context as SuggestionContextRange)
                      : batch.context,
                  elapsed: Number(event.elapsed || 0),
                  suggestions: [
                    {
                      ...batch.suggestions[0],
                      level: answerLevel,
                      grounded: hits.length > 0,
                      script: String(event.answer || batch.suggestions[0].script),
                      references: refs,
                    },
                  ],
                }
              : batch,
          ),
        );
        answerStreamId.current = null;
        return;
      }
      const answer: SuggestionBatch = {
        id: `answer-${++idCounter.current}`,
        suggestions: [
          {
            level: answerLevel,
            grounded: hits.length > 0,
            intent: `你的问题：${String(event.question || "")}`,
            script: String(event.answer || ""),
            references: refs,
          },
        ],
        hits,
        context:
          event.context && typeof event.context === "object"
            ? (event.context as SuggestionContextRange)
            : undefined,
        elapsed: Number(event.elapsed || 0),
        at: Date.now(),
      };
      setBatches((current) => [answer, ...current]);
      return;
    }
    if (event.type === "error") {
      const errorMessage = String(event.message || "").trim();
      // 挂载注册的事件回调引用的是 ref 里的最新闭包，但恢复出来的活跃
      // 会议可能先于本轮渲染生效 —— 必须同时看 ref 里的当前会议 id，
      // 否则会中错误写不进 lastMeetingError。
      const currentMid = activeMeetingIdRef.current || activeMeetingId;
      if (currentMid && errorMessage && event.stage !== "device_test") {
        setLastMeetingError({
          stage: String(event.stage || "meeting"),
          message: errorMessage,
          at: Date.now(),
        });
      }
      if (event.stage === "device_test") {
        setDeviceTestStatus("error");
        return;
      }
      // 生成失败也要把"生成中"收掉，否则按钮会一直转
      if (event.stage === "suggestion") {
        setSuggesting(false);
        setStatusMessage(String(event.message || "建议生成失败"));
        return;
      }
      const nonFatalStages = new Set([
        "voiceprint",
        "recording_file",
        "asr_stop",
      ]);
      if (event.fatal === false || nonFatalStages.has(String(event.stage || ""))) {
        notify(formatMeetingStartupError(event));
        return;
      }
      meetingFatalError.current = true;
      setMeetingStatus("error");
      setMeetingEndedAt((current) => current || Date.now());
      setStatusMessage(formatMeetingStartupError(event));
      return;
    }
    if (event.type === "ended" || event.type === "bridge_closed") {
      if (event.type === "bridge_closed" && meetingFatalError.current) return;
      // 桥接已退出：流式回答不会再有 answer 收尾事件，别让卡住的
      // 流式 id 挡住最终一次增量保存
      answerStreamId.current = null;
      setSuggesting(false);
      setMeetingStatus("ended");
      setMeetingEndedAt((current) => current || Date.now());
      setStatusMessage("会议已结束，记录保存在本机");

    }
  }

  async function refreshDevices() {
    setDeviceError("");
    setDeviceTestStatus("idle");
    audioLevelStore.set(0);
    if (!window.meetingCopilot) {
      setDevices([
        {
          index: 0,
          name: "系统默认麦克风（浏览器演示）",
          channels: 1,
          sampleRate: 48_000,
          isDefault: true,
        },
      ]);
      setPersisted((current) => ({ ...current, selectedDevice: 0 }));
      return;
    }
    try {
      const result = await window.meetingCopilot.listInputDevices();
      setDevices(result.devices);
      const preferred =
        result.devices.find((device) => device.isDefault) || result.devices[0];
      if (preferred) {
        setPersisted((current) => ({
          ...current,
          selectedDevice: result.devices.some(
            (device) => device.index === current.selectedDevice,
          )
            ? current.selectedDevice
            : preferred.index,
        }));
      }
    } catch (error) {
      setDeviceError(error instanceof Error ? error.message : "无法读取麦克风");
    }
  }

  async function testInputDevice() {
    if (persisted.selectedDevice === undefined) return;
    setDeviceTestStatus("testing");
    audioLevelStore.set(0);
    if (!window.meetingCopilot) {
      audioLevelStore.set(0.55);
      window.setTimeout(() => setDeviceTestStatus("success"), 900);
      return;
    }
    try {
      ++warmupRequestIdRef.current;
      const prepared = preparedMeetingRef.current;
      preparedMeetingRef.current = null;
      setMeetingPreparationReady(false);
      if (prepared) {
        await window.meetingCopilot.discardMeetingPreparation?.(prepared.key);
      }
      await window.meetingCopilot.testInputDevice(persisted.selectedDevice);
      setDeviceTestStatus("success");
    } catch {
      setDeviceTestStatus("error");

    }
  }

  function selectedMeetingDocuments(): MeetingDocument[] {
    return availableDocuments
      .filter((doc) => selectedDocIds.includes(doc.id) && doc.exists)
      .map((doc) => ({ id: doc.id, name: doc.name, path: doc.path }));
  }

  function meetingBridgeOptions(
    meetingId: string,
    preparationKey?: string,
  ): MeetingStartOptions {
    const asrModel = selectedAsrModel(persisted);
    const usesLanguageSetting =
      persisted.asrProvider !== "local" && !isAliyun8kAsr(persisted.asrProvider, asrModel);
    return {
      meetingId,
      preparationKey,
      device: persisted.selectedDevice,
      meetingMode: persisted.meetingMode || "in_person",
      scene: persisted.scene || "general",
      responseTone: persisted.responseTone || "direct",
      customTonePrompt: persisted.customTonePrompt || "",
      projectId: activeProjectId,
      documents: selectedMeetingDocuments(),
      warmupElapsedMs: lastWarmupElapsedMsRef.current,
      provider: persisted.llmProvider,
      llmModel: persisted.llmModel,
      asrProvider: persisted.asrProvider,
      asrModel,
      asrLang: usesLanguageSetting ? persisted.asrLang || "zh_en" : undefined,
      voiceprint: persisted.voiceprintEnabled,
      meThreshold: persisted.meThreshold,
      silenceSeconds: persisted.silenceSeconds,
      suggestionCount: persisted.suggestionCount,
      audioHpfEnabled: persisted.audioHpfEnabled,
      audioAgcEnabled: persisted.audioAgcEnabled,
    };
  }

  function preparationSignature() {
    return JSON.stringify({
      ...meetingBridgeOptions(""),
      warmupElapsedMs: undefined,
      documents: availableDocuments.filter(doc => doc.exists && selectedDocIds.includes(doc.id))
        .map(({ id, name, path, size, modifiedAt }) => [id, name, path, size, modifiedAt]),
    });
  }

  async function runMeetingWarmup() {
    if (meetingStartRequestedRef.current || projectDocumentsLoading || deviceTestStatus === "testing") return;
    const requestId = ++warmupRequestIdRef.current;
    lastWarmupElapsedMsRef.current = undefined;
    setMeetingPreparationReady(false);
    const previous = preparedMeetingRef.current;
    preparedMeetingRef.current = null;
    if (previous && window.meetingCopilot?.discardMeetingPreparation) {
      try {
        await window.meetingCopilot.discardMeetingPreparation(previous.key);
      } catch {
        // prepare/start also discard stale processes by key.
      }
    }
    if (requestId !== warmupRequestIdRef.current) return;
    if (!window.meetingCopilot?.warmupMeeting) {
      if (requestId === warmupRequestIdRef.current) {
        setWarmupLabel("桌面服务未连接，跳过预热");
      }
      return;
    }
    setWarmupLabel("正在预热：专有名词 / 依赖…");
    try {
      const result = await window.meetingCopilot.warmupMeeting({
        projectId: activeProjectId,
        asrProvider: persisted.asrProvider,
        asrModel: selectedAsrModel(persisted),
      });
      if (requestId !== warmupRequestIdRef.current) return;
      lastWarmupElapsedMsRef.current = Number.isFinite(Number(result?.elapsedMs))
        ? Number(result?.elapsedMs)
        : undefined;
      let hot = "热词预热未完成";
      if (result?.ok) {
        const count = Number(result.termCount || 0);
        hot =
          count > 0
            ? result.reused
              ? `同步失败，已复用最近有效词表 ${count} 个`
              : result.vocabularyId
                ? result.warning
                  ? `同步受限，已复用已有词表 ${count} 个`
                  : `热词已预同步 ${count} 个`
                : `热词 ${count} 个（未拿到词表 ID）`
            : "无热词需同步";
        setWarmupLabel(`会前准备：${hot} · 正在启动模型与转写服务…`);
      } else {
        setWarmupLabel(
          `热词预热部分失败，继续准备本地服务：${result?.error || "未知原因"}`,
        );
      }
      if (!window.meetingCopilot.prepareMeeting) return;
      const createdAt = Date.now();
      const id = `meeting-${createdAt}-${Math.random().toString(36).slice(2, 8)}`;
      const key = `prepare-${createdAt}-${Math.random().toString(36).slice(2, 10)}`;
      const options = meetingBridgeOptions(id, key);
      const prepared = { key, id, ready: false, options, signature: preparationSignature() };
      preparedMeetingRef.current = prepared;
      const preparationResult = await window.meetingCopilot.prepareMeeting(options);
      if (
        requestId !== warmupRequestIdRef.current ||
        preparedMeetingRef.current?.key !== key
      ) return;
      if (!preparationResult.ok) {
        preparedMeetingRef.current = null;
        setWarmupLabel(`会前完整准备失败：${preparationResult.reason || "未知原因"}`);
      } else if (preparationResult.ready) {
        prepared.ready = true;
        setMeetingPreparationReady(true);
        setWarmupLabel("会前准备就绪 · 点击开始后将直接开录");
      }
    } catch (error) {
      if (requestId !== warmupRequestIdRef.current) return;
      preparedMeetingRef.current = null;
      setWarmupLabel(
        `会前预热失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function startMeeting() {
    if (projectDocumentsLoading) {
      notify("项目资料仍在加载，请稍候再开始会议");
      return;
    }
    const currentTitle =
      persisted.meetingTitle.trim() || generateDefaultMeetingTitle();
    setActiveMeetingTitle(currentTitle);
    activeMeetingTitleRef.current = currentTitle;
    // 优先激活会前已经初始化好的同一 Bridge；若准备失败则保留原有即时启动兜底。
    if (meetingStartRequestedRef.current || deviceTestStatus === "testing") return;
    ++warmupRequestIdRef.current;
    draftOpen.current = false;
    const candidate = preparedMeetingRef.current;
    const prepared = candidate?.signature === preparationSignature() ? candidate : null;
    preparedMeetingRef.current = null;
    setMeetingPreparationReady(false);
    const createdAt = Date.now();
    const recordId = prepared?.id || `meeting-${createdAt}-${Math.random().toString(36).slice(2, 8)}`;
    const scopeDocuments = selectedMeetingDocuments();
    const bridgeOptions = prepared?.options || meetingBridgeOptions(recordId);
    meetingStartRequestedRef.current = true;
    setScreen("meeting");
    setTranscript([]);
    setBatches([]);
    setActiveMeetingId(recordId);
    lastIncrementalRecordRef.current = null;
    incrementalDirtySinceRef.current = null;
    answerStreamId.current = null;
    setMeetingStartedAt(null);
    setMeetingEndedAt(undefined);
    setSelectedRecordId(null);
    setRecordingPaused(false);
    setSuggestionsPaused(false);
    setRecordedAudio(null);
    setRecordingCue(false);
    beginRecordingSent.current = true; // meeting:start 直接授权采集，无需等模型 ready。
    setHotwordsStatus({
      status: "pending",
      count: 0,
      vocabularyId: null,
      reason: null,
    });
    setLastMeetingError(undefined);
    setSpeakers({});
    asrChannelErrors.current = {};
    meetingFatalError.current = false;
    setAsrConnection(null);
    setMeetingStatus("starting");
    setStatusMessage("正在打开音频设备…");
    if (!window.meetingCopilot) {
      setTimeout(() => {
        const liveAt = Date.now();
        setMeetingStartedAt(liveAt);
        const freshDemo = createDemoData();
        const timedDemo = freshDemo.transcript.map((item, index) => {
          // 越界兜底：demo 文案条数变化时不得让解构 undefined 炸掉演示模式
          const window_ = DEMO_AUDIO_WINDOWS[index] || DEMO_AUDIO_WINDOWS.at(-1)!;
          const [audioStart, audioEnd] = window_;
          return {
            ...item,
            at: liveAt + audioEnd * 1000,
            audioStartMs: audioStart * 1000,
            audioEndMs: audioEnd * 1000,
          };
        });
        setTranscript(timedDemo);
        setBatches([freshDemo.batch]);
        // 演示模式同样登记说话人，保证说话人菜单行为与真实链路一致
        registerSpeakersFrom(timedDemo, "2");
        setMeetingStatus("live");
        setStatusMessage("演示模式：未连接桌面服务");
      }, 650);
      return;
    }
    try {
      await window.meetingCopilot.startMeeting(bridgeOptions);
      preparedMeetingRef.current = null;
      // 立刻落一次快照：即使会议异常中断，也能说清当时用了哪些资料
      // startedAt 先用创建时间占位，正式开录后会改写为 listening 时刻
      await window.meetingCopilot.saveMeetingRecord({
        id: recordId,
        title: currentTitle,
        startedAt: createdAt,
        status: "active",
        meetingMode: persisted.meetingMode || "in_person",
        scene: persisted.scene || "general",
        responseTone: persisted.responseTone || "direct",
        customTonePrompt: persisted.customTonePrompt || "",
        projectId: activeProjectId,
        runtimeConfig: buildRuntimeConfigSnapshot(persisted, {
          status: "pending",
          count: 0,
          vocabularyId: null,
          reason: null,
        }),
        hotwords: { status: "pending", count: 0 },
        transcript: [],
        batches: [],
        documents: scopeDocuments,
      });
    } catch (error) {
      meetingStartRequestedRef.current = false;
      meetingFatalError.current = true;
      setMeetingStatus("error");
      setMeetingEndedAt(Date.now());
      setStatusMessage(
        formatMeetingStartupError({
          type: "error",
          stage: "bridge",
          message: error instanceof Error ? error.message : "启动失败",
        }),
      );
    }
  }

  async function stopMeeting() {
    try { await meetingNotes.flushAll(); }
    catch { notify("笔记保存失败，草稿已保留；请稍后重试"); }

    setMeetingStatus("stopping");
    setStatusMessage("正在安全结束录音");
    if (!window.meetingCopilot) {
      setMeetingStatus("ended");
      setMeetingEndedAt(Date.now());
      setRecordedAudio({
        path: "browser-demo-playback.wav",
        seconds: DEMO_AUDIO_SECONDS,
      });
      setStatusMessage("演示会议已结束");
      return;
    }
    const result = await window.meetingCopilot.stopMeeting();
    // ⚠️ 桥接进程已经不在了（崩溃、或这条记录来自上次运行）：不会再有 ended
    //    事件回来，必须就地收尾。此前这里坐等事件，界面就永远卡在"正在结束"。
    if (!result.ok) {
      setMeetingStatus("ended");
      setMeetingEndedAt((current) => current || Date.now());
      setStatusMessage("会议已结束（后台服务此前已退出）");
    }
  }

  /**
   * 收尾一条遗留的"进行中"记录（不是本次运行开的那场）。
   *
   * 桥接进程随应用退出，所以这类记录不可能还在跑；直接改写状态即可。
   */
  async function finalizeStaleRecord(recordId: string) {
    const record =
      (window.meetingCopilot
        ? await window.meetingCopilot.loadMeetingRecord(recordId)
        : records.find((item) => item.id === recordId)) || null;
    if (!record) return notify("这条会议记录无法读取");
    const lastAt = record.transcript.at(-1)?.at;
    await saveRecord({
      ...record,
      status: "interrupted",
      endedAt: record.endedAt || lastAt || record.startedAt,
    });
    notify("已将这场会议标记为异常中断");
  }

  async function saveRecord(record: MeetingRecord) {
    setRecords((current) => {
      const existing = current.find((item) => item.id === record.id);
      const notes = existing ? { notesMarkdown: existing.notesMarkdown || "", notesUpdatedAt: existing.notesUpdatedAt || 0 } : {};
      if (!window.meetingCopilot) {
        const stored = JSON.parse(localStorage.getItem("meeting-copilot-records") || "[]") as MeetingRecord[];
        const latest = stored.find((item) => item.id === record.id);
        if (latest) Object.assign(notes, { notesMarkdown: latest.notesMarkdown || "", notesUpdatedAt: latest.notesUpdatedAt || 0 });
      }
      const next = [{ ...record, ...notes }, ...current.filter((item) => item.id !== record.id)].sort(
        (a, b) => b.startedAt - a.startedAt,
      );
      if (!window.meetingCopilot) {
        localStorage.setItem("meeting-copilot-records", JSON.stringify(next));
      }
      return next;
    });
    if (window.meetingCopilot) {
      const saved = await window.meetingCopilot.saveMeetingRecord(record);
      setRecords((current) =>
        [saved, ...current.filter((item) => item.id !== saved.id)].sort(
          (a, b) => b.startedAt - a.startedAt,
        ),
      );
    }
  }

  const [backgroundTasks, setBackgroundTasks] = useState<
    Record<string, BackgroundTaskInfo>
  >({});

  async function runGenerateMinutes(recordId: string, recordTitle: string) {
    try { await meetingNotes.flush(recordId); }
    catch { notify("笔记保存失败，请重试后再生成纪要"); return; }
    if (!window.meetingCopilot?.generateMeetingMinutes) {
      notify("当前环境不支持自动生成会议纪要");
      return;
    }
    const taskKey = `minutes:${recordId}`;
    setBackgroundTasks((prev) => ({
      ...prev,
      [taskKey]: {
        key: taskKey,
        type: "minutes",
        targetId: recordId,
        title: recordTitle,
        status: "running",
        message: "正在梳理结论、待办和风险…",
        startedAt: Date.now(),
      },
    }));
    notify(`已在后台开始为《${recordTitle || "会议"}》生成纪要…`);
    try {
      const result = await window.meetingCopilot.generateMeetingMinutes(
        recordId,
        {
          provider: persisted.llmProvider,
          model: persisted.llmModel,
        },
      );
      if (!result.ok || !result.record) {
        const errorMsg = result.message || "会议纪要生成失败";
        setBackgroundTasks((prev) => ({
          ...prev,
          [taskKey]: {
            ...prev[taskKey],
            status: "error",
            message: errorMsg,
          },
        }));
        notify(`《${recordTitle || "会议"}》纪要生成失败：${errorMsg}`);
        if (result.record) {
          setRecords((current) =>
            [result.record!, ...current.filter((item) => item.id !== result.record!.id)].sort(
              (a, b) => b.startedAt - a.startedAt,
            ),
          );
        }
        return;
      }
      if (result.record) {
        setRecords((current) =>
          [result.record!, ...current.filter((item) => item.id !== result.record!.id)].sort(
            (a, b) => b.startedAt - a.startedAt,
          ),
        );
      }
      const elapsed = result.summary?.elapsedSec;
      const successMsg = `已基于${
        result.record.minutes?.sourceVersion === "offline"
          ? "会后整理"
          : "实时转写"
      }生成${elapsed != null ? ` · ${elapsed}s` : ""}`;
      setBackgroundTasks((prev) => ({
        ...prev,
        [taskKey]: {
          ...prev[taskKey],
          status: "success",
          message: successMsg,
        },
      }));
      notify(`《${recordTitle || "会议"}》会议纪要已生成完成！`);
    } catch (error) {
      const errorMsg =
        error instanceof Error ? error.message : "会议纪要生成失败";
      setBackgroundTasks((prev) => ({
        ...prev,
        [taskKey]: {
          ...prev[taskKey],
          status: "error",
          message: errorMsg,
        },
      }));
      notify(`《${recordTitle || "会议"}》纪要生成失败：${errorMsg}`);
    }
  }

  async function runDiarizeMeeting(
    recordId: string,
    recordTitle: string,
    opts: DiarizeOptions,
  ) {
    if (!window.meetingCopilot?.diarizeMeeting) {
      notify("当前环境不支持说话人分离");
      return;
    }
    if (processingTranscriptsRef.current.has(recordId)) return;
    processingTranscriptsRef.current.add(recordId);
    const action = opts.asrModel ? "会后重新转写" : "会后整理";
    const taskKey = `diarize:${recordId}`;
    setBackgroundTasks((prev) => ({
      ...prev,
      [taskKey]: {
        key: taskKey,
        type: "diarize",
        targetId: recordId,
        title: recordTitle,
        status: "running",
        message: `正在${action}…`,
        startedAt: Date.now(),
      },
    }));
    notify(`《${recordTitle || "会议"}》正在后台${action}`);
    try {
      const result = await window.meetingCopilot.diarizeMeeting(recordId, opts);
      if (!result.ok || !result.record) {
        const errorMsg = result.message || "说话人分离失败";
        setBackgroundTasks((prev) => ({
          ...prev,
          [taskKey]: {
            ...prev[taskKey],
            status: "error",
            message: errorMsg,
          },
        }));
        notify(`《${recordTitle || "会议"}》${action}失败：${errorMsg}`);
        return;
      }
      setRecords((current) =>
        [result.record!, ...current.filter((item) => item.id !== result.record!.id)].sort(
          (a, b) => b.startedAt - a.startedAt,
        ),
      );
      const s = result.summary;
      // 离线分离的质量摘要：置信度降级、过长切开、文字整理与质量原因
      // 都要讲清楚，否则用户不知道该不该信这版归属
      const confidenceLabel =
        s?.confidence === "high"
          ? "高置信"
          : s?.confidence === "not_recommended"
            ? "不建议使用"
            : s?.confidence === "coarse"
              ? "粗分"
              : "";
      const successMsg =
        `完成：${s?.speakerCount ?? "?"} 人 · ${s?.segmentCount ?? "?"} 段语音` +
        (s?.splitItems
          ? ` · ${s.splitItems} 条过长转写已按说话人切开（共 ${s.transcriptItems ?? "?"} 段）`
          : "") +
        (s?.enrollUsed
          ? s?.meDecision === "threshold"
            ? " · 声纹按固定阈值认「我」（簇判据不成立）"
            : " · 已用声纹认「我」"
          : " · 未用声纹") +
        (s?.systemAudioOnly
          ? ` · 仅系统音轨${confidenceLabel ? ` · ${confidenceLabel}` : ""}`
          : "") +
        (!s?.systemAudioOnly && confidenceLabel ? ` · ${confidenceLabel}` : "") +
        (s?.cleanupStatus === "ok"
          ? ` · 已整理 ${s.cleanupChanged ?? 0} 段文字`
          : s?.cleanupStatus === "failed"
            ? ` · 文字整理失败，已保留原文${
                s.cleanupReason ? `（${s.cleanupReason.slice(0, 80)}）` : ""
              }`
            : "") +
        (s?.qualityReasons?.length ? `（${s.qualityReasons.join("；")}）` : "") +
        (s?.elapsedSec != null ? ` · ${s.elapsedSec}s` : "") +
        "。点说话人名字改名，点某一段可以单独改派。";
      setBackgroundTasks((prev) => ({
        ...prev,
        [taskKey]: {
          ...prev[taskKey],
          status: "success",
          message: successMsg,
        },
      }));
      notify(`《${recordTitle || "会议"}》${action}完成`);
    } catch (error) {
      const errorMsg =
        error instanceof Error ? error.message : "说话人分离失败";
      setBackgroundTasks((prev) => ({
        ...prev,
        [taskKey]: {
          ...prev[taskKey],
          status: "error",
          message: errorMsg,
        },
      }));
      notify(`《${recordTitle || "会议"}》${action}失败：${errorMsg}`);
    } finally {
      processingTranscriptsRef.current.delete(recordId);
    }
  }

  async function exportRecord(recordId: string, format: "md" | "txt") {
    if (!window.meetingCopilot) return notify("演示模式下无法导出");
    try {
      await meetingNotes.flush(recordId);
      const result = await window.meetingCopilot.exportMeetingRecord(
        recordId,
        format,
      );
      if (result.canceled) return;
      notify(result.ok ? `已导出到 ${result.path}` : "导出失败");
    } catch (error) {
      notify(error instanceof Error ? error.message : "导出失败");
    }
  }

  async function deleteRecords(recordIds: string[]) {
    const ids = Array.from(new Set(recordIds)).filter(Boolean);
    if (!ids.length) return false;
    try {
      await meetingNotes.flushAll();
      if (!window.meetingCopilot) {
        const confirmed = window.confirm(
          `确定永久删除选中的 ${ids.length} 场会议吗？转写、建议和演示录音将一并删除。`,
        );
        if (!confirmed) return false;
        setRecords((current) => {
          const next = current.filter((record) => !ids.includes(record.id));
          localStorage.setItem("meeting-copilot-records", JSON.stringify(next));
          return next;
        });
      } else {
        const result = await window.meetingCopilot.deleteMeetingRecords(ids);
        if (result.canceled) return false;
        if (!result.ok) {
          notify("会议删除失败");
          return false;
        }
        setRecords((current) =>
          current.filter((record) => !ids.includes(record.id)),
        );
      }
      meetingNotes.forget(ids);
      if (selectedRecordId && ids.includes(selectedRecordId)) {
        setSelectedRecordId(null);
        setScreen("history");
      }
      notify(ids.length === 1 ? "会议已删除" : `已删除 ${ids.length} 场会议`);
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : "会议删除失败");
      return false;
    }
  }

  /** 本次运行开着的会议还在跑吗（决定能否"返回"而不是"回看"） */
  const meetingInProgress =
    activeMeetingId !== null &&
    ["starting", "live", "stopping"].includes(meetingStatus);

  async function openRecord(recordId: string) {
    try { await meetingNotes.flushAll(); }
    catch { notify("笔记保存失败，请重试后再打开会议"); return; }
    // ⚠️ 正在进行的那场要回到【控制台】，不能进历史回看：历史页没有结束按钮，
    //    此前从侧栏点开任何其它页面后，这场会就成了没有入口的孤儿 —— 既回不去
    //    也停不掉。
    if (recordId === activeMeetingId && meetingInProgress) {
      setScreen("meeting");
      return;
    }
    let record = records.find((item) => item.id === recordId) || null;
    if (window.meetingCopilot) {
      record = await window.meetingCopilot.loadMeetingRecord(recordId);
      if (record) {
        setRecords((current) => [
          record!,
          ...current.filter((item) => item.id !== recordId),
        ]);
      }
    }
    if (!record) {
      notify("这条会议记录无法读取");
      return;
    }
    setSelectedRecordId(record.id);
    setScreen("history-detail");
  }

  async function toggleRecording() {
    const nextRecordingPaused = !recordingPaused;
    // 暂停录制时建议同步暂停；恢复录制时保留用户此前手动设置的建议暂停状态，
    // 不能硬编码 false 把"手动暂停建议"也一起解除了。
    const nextSuggestionsPaused = nextRecordingPaused ? true : suggestionsPaused;
    setRecordingPaused(nextRecordingPaused);
    setSuggestionsPaused(nextSuggestionsPaused);
    if (nextRecordingPaused) audioLevelStore.set(0);
    setStatusMessage(
      nextRecordingPaused
        ? "录制已暂停，不会转写暂停期间的声音"
        : "麦克风已连接，正在听取会议",
    );
    if (window.meetingCopilot) {
      try {
        await window.meetingCopilot.setMeetingControls({
          recordingPaused: nextRecordingPaused,
          suggestionsPaused: nextSuggestionsPaused,
        });
      } catch (error) {
        setRecordingPaused(!nextRecordingPaused);
        setSuggestionsPaused(suggestionsPaused);
        setStatusMessage(error instanceof Error ? error.message : "切换录制状态失败");
      }
    }
  }

  async function toggleSuggestions() {
    const nextSuggestionsPaused = !suggestionsPaused;
    setSuggestionsPaused(nextSuggestionsPaused);
    if (window.meetingCopilot) {
      try {
        await window.meetingCopilot.setMeetingControls({
          suggestionsPaused: nextSuggestionsPaused,
        });
      } catch {
        setSuggestionsPaused(!nextSuggestionsPaused);
      }
    }
  }

  /** 手动索取一批建议（绕过自动建议的冷却与增量闸门） */
  const suggestNow = useCallback(() => {
    if (!window.meetingCopilot) return notify("演示模式下无法生成建议");
    window.meetingCopilot
      .suggestNow()
      .catch((error) =>
        notify(error instanceof Error ? error.message : "生成建议失败"),
      );
  }, []);

  const sendQuestion = useCallback(async (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    if (window.meetingCopilot && meetingStatus === "live") {
      await window.meetingCopilot.ask(value);
      return;
    }
    setBatches((current) => [
      {
        ...demoBatch,
        id: `q-${Date.now()}`,
        at: Date.now(),
        suggestions: [
          {
            level: "grounded",
            grounded: true,
            intent: `你的问题：${value}`,
            script:
              "建议先确认审批规则是否需要业务人员自行维护，再决定采用配置化规则还是定制开发。",
            references: ["产品功能清单.md"],
          },
        ],
      },
      ...current,
    ]);
  }, [meetingStatus]);

  /** 本场草稿跨页面保留，开始过会议后才重置。 */
  function enterPrepare(mode?: "in_person" | "online") {
    if (draftOpen.current) {
      if (mode) setPersisted(current => ({ ...current, meetingMode: mode }));
      setScreen("prepare");
      return;
    }
    draftOpen.current = true;
    meetingStartRequestedRef.current = false;
    setActiveMeetingId(null);
    activeMeetingIdRef.current = null;
    setActiveMeetingTitle("");
    activeMeetingTitleRef.current = "";
    setMeetingStartedAt(null);
    setMeetingEndedAt(undefined);
    setTranscript([]);
    setBatches([]);
    setRecordedAudio(null);
    setLastMeetingError(undefined);
    setSpeakers({});
    setActiveProjectId(null);
    setProjectDocIds([]);
    setSelectedDocIds([]);
    setSceneRecommendation(null);
    setSceneSelectionTouched(false);
    setPersisted((current) => ({
      ...current,
      meetingTitle: generateDefaultMeetingTitle(),
      scene: "general",
      ...(mode ? { meetingMode: mode } : {}),
    }));
    setScreen("prepare");
  }

  const selectedRecord =
    records.find((record) => record.id === selectedRecordId) || null;

  return (
    <div className="app-shell">
      <aside className={`rail ${railExpanded ? "expanded" : ""}`} aria-label="主导航">
        <button
          className="brand-mark"
          onClick={() => setScreen("home")}
          aria-label="实时会议话术助手"
        >
          <span className="brand-glyph">话</span>
          <span className="rail-label">话术助手</span>
        </button>
        <div className="rail-nav">
          {/*
            会议进行中时常驻的返回入口。会议控制台不在 navItems 里（它没有
            常态入口），所以一旦切走就没有任何地方能回来 —— 这里补上。
          */}
          {meetingInProgress && (
            <button
              className={`rail-button live-return ${
                screen === "meeting" ? "active" : ""
              }`}
              onClick={() => setScreen("meeting")}
              title="返回进行中的会议"
              aria-label="返回进行中的会议"
            >
              <Radio size={19} strokeWidth={1.8} />
              <span className="rail-label">进行中的会议</span>
            </button>
          )}
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.screen}
                className={`rail-button ${
                  screen === item.screen ||
                  (item.screen === "history" && screen === "history-detail")
                    ? "active"
                    : ""
                }`}
                onClick={() =>
                  item.screen === "prepare"
                    ? enterPrepare()
                    : setScreen(item.screen)
                }
                title={item.label}
                aria-label={item.label}
              >
                <Icon size={19} strokeWidth={1.8} />
                <span className="rail-label">{item.label}</span>
              </button>
            );
          })}
        </div>
        <div className="rail-bottom">
          <button
            className={`rail-button ${screen === "settings" ? "active" : ""}`}
            onClick={() => setScreen("settings")}
            title="设置"
            aria-label="设置"
          >
            <Settings size={19} strokeWidth={1.8} />
            <span className="rail-label">设置</span>
          </button>
          <button
            className="rail-button"
            onClick={() =>
              setPersisted((current) => ({
                ...current,
                theme: current.theme === "light" ? "dark" : "light",
              }))
            }
            title="切换主题"
            aria-label="切换主题"
          >
            {persisted.theme === "light" ? (
              <Moon size={19} strokeWidth={1.8} />
            ) : (
              <Sun size={19} strokeWidth={1.8} />
            )}
            <span className="rail-label">切换主题</span>
          </button>
          <button
            className="rail-button"
            onClick={() => setRailExpanded((value) => !value)}
            title={railExpanded ? "收起导航" : "展开导航"}
            aria-label={railExpanded ? "收起导航" : "展开导航"}
          >
            {railExpanded ? (
              <PanelLeftClose size={19} strokeWidth={1.8} />
            ) : (
              <PanelLeftOpen size={19} strokeWidth={1.8} />
            )}
            <span className="rail-label">收起导航</span>
          </button>
        </div>
      </aside>

      <main
        className={`workspace ${
          screen === "history-detail" ? "detail-workspace" : ""
        }`}
      >
        {screen === "home" && (
          <HomeScreen
            runtime={runtime}
            records={records}
            onPrepare={() => enterPrepare()}
            onQuickStart={(mode) => enterPrepare(mode)}
            onOpenRecord={(id) => void openRecord(id)}
            onViewAll={() => setScreen("history")}
          />
        )}
        {screen === "prepare" && (
          <PrepareScreen
            persisted={persisted}
            devices={devices}
            deviceError={deviceError}
            onChange={setPersisted}
            onSelectScene={(scene) => {
              setSceneSelectionTouched(true);
              setPersisted((current) => ({ ...current, scene }));
            }}
            onSelectDevice={(device) => {
              setPersisted((current) => ({ ...current, selectedDevice: device }));
              setDeviceTestStatus("idle");
              audioLevelStore.set(0);
            }}
            onRefreshDevices={refreshDevices}
            onTestDevice={testInputDevice}
            deviceTestStatus={deviceTestStatus}
            onStart={startMeeting}
            sceneRecommendation={sceneRecommendation}
            projects={projects}
            activeProjectId={activeProjectId}
            onSelectProject={(id) => {
              setProjectDocIds([]);
              setSelectedDocIds([]);
              setProjectDocumentsLoading(Boolean(id));
              setActiveProjectId(id);
            }}
            documents={availableDocuments}
            selectedDocIds={selectedDocIds}
            onToggleDoc={(id) =>
              setSelectedDocIds((current) =>
                current.includes(id)
                  ? current.filter((item) => item !== id)
                  : [...current, id],
              )
            }
            onSelectAllDocs={() =>
              setSelectedDocIds(
                availableDocuments.filter((d) => d.exists).map((d) => d.id),
              )
            }
            onClearDocs={() => setSelectedDocIds([])}
            onManageKnowledge={() => setScreen("knowledge")}
            onManageProjects={() => setScreen("projects")}
            warmupLabel={warmupLabel}
            meetingPreparationReady={meetingPreparationReady}
            projectDocumentsLoading={projectDocumentsLoading}
            onWarmup={() => void runMeetingWarmup()}
          />
        )}
        {screen === "meeting" && (
          <MeetingScreen
            notesRecord={records.find((item) => item.id === activeMeetingId) || null}
            title={activeMeetingTitle || persisted.meetingTitle}
            status={meetingStatus}
            statusMessage={statusMessage}
            recordingCue={recordingCue}
            startedAt={meetingStartedAt}
            endedAt={meetingEndedAt}
            transcript={transcript}
            batches={batches}
            scene={persisted.scene || "general"}
            recordingPaused={recordingPaused}
            suggestionsPaused={suggestionsPaused}
            onAsk={sendQuestion}
            onSuggestNow={suggestNow}
            suggesting={suggesting}
            onOpenFloating={stableOnOpenFloating}
            onPauseRecording={toggleRecording}
            onPauseSuggestions={toggleSuggestions}
            onStop={stopMeeting}
            onCopy={stableOnCopy}
            onAdopt={stableAdoptSuggestion}
            asrConnection={asrConnection}
            resolveSpeakerName={stableDisplaySpeaker}
            resolveSpeakerKey={stableResolveSpeakerKey}
            onOpenSpeakerMenu={stableOnOpenSpeakerMenu}
          />
        )}
        {screen === "history" && (
          <HistoryScreen
            records={records}
            liveMeetingId={meetingInProgress ? activeMeetingId : null}
            onOpen={(id) => void openRecord(id)}
            onFinalizeStale={(id) => void finalizeStaleRecord(id)}
            onDelete={deleteRecords}
          />
        )}
        {screen === "history-detail" && selectedRecord && (
          <HistoryDetailScreen
            onVoiceLearned={() => setPersisted(current => ({ ...current, voiceprintEnabled: true }))}
            record={selectedRecord}
            onBack={() => setScreen("history")}
            onCopy={stableOnCopy}
            onExport={(format) => void exportRecord(selectedRecord.id, format)}
            onDelete={() => deleteRecords([selectedRecord.id])}
            onNotify={notify}
            onPersist={(updated) => {
              // saveRecord 会更新 records 状态，selectedRecord 随之重新派生
              void saveRecord(updated);
            }}
            llmProvider={persisted.llmProvider}
            llmModel={persisted.llmModel}
            postMeetingAsrModel={persisted.postMeetingAsrModel}
            backgroundTasks={backgroundTasks}
            onGenerateMinutes={runGenerateMinutes}
            onDiarizeMeeting={runDiarizeMeeting}
          />
        )}
        {screen === "projects" && (
          <ProjectsScreen
            projects={projects}
            documents={documents}
            activeProjectId={activeProjectId}
            onSelectProject={(id) => {
              setActiveProjectId(id);
            }}
            onRefresh={refreshKnowledge}
            onNotify={notify}
          />
        )}
        {screen === "knowledge" && (
          <KnowledgeScreen
            documents={documents}
            onRefresh={refreshKnowledge}
            onNotify={notify}
          />
        )}
        {screen === "glossary" && (
          <GlossaryScreen
            projects={projects}
            activeProjectId={activeProjectId}
            onSelectProject={(id) => {
              setActiveProjectId(id);
            }}
            onNotify={notify}
          />
        )}
        {screen === "settings" && (
          <SettingsScreen persisted={persisted} onChange={setPersisted} onNotify={notify} />
        )}
      </main>

      {speakerMenu && (
        <>
          <div
            className="menu-backdrop"
            onClick={() => {
              setSpeakerMenu(null);
              setRenaming(null);
            }}
          />
          <div
            className="speaker-menu"
            style={fixedMenuStyle(speakerMenu)}
          >
            {speakerMenu.scope === "speaker" ? (
              renaming?.id === speakerMenu.speakerId ? (
                <form
                  className="rename-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    renameSpeaker(speakerMenu.speakerId, renaming.value);
                    setRenaming(null);
                    setSpeakerMenu(null);
                  }}
                >
                  <input
                    autoFocus
                    value={renaming.value}
                    placeholder="如：客户-张总"
                    onChange={(event) =>
                      setRenaming({ ...renaming, value: event.target.value })
                    }
                  />
                  <button className="button primary small" type="submit">
                    保存
                  </button>
                </form>
              ) : (
                <>
                  <div className="menu-label">调整这位说话人的全部发言</div>
                  <button
                    onClick={() =>
                      setRenaming({
                        id: speakerMenu.speakerId,
                        value: speakers[speakerMenu.speakerId]?.name || "",
                      })
                    }
                  >
                    重命名说话人…
                  </button>
                  <button
                    onClick={() => {
                      markAsMe(speakerMenu.speakerId);
                      setSpeakerMenu(null);
                    }}
                    disabled={
                      meSpeakerId === speakerMenu.speakerId ||
                      speakerMenu.speakerId.startsWith("local-")
                    }
                    title={
                      speakerMenu.speakerId.startsWith("local-")
                        ? "拆分出来的说话人无法作为「我」，请在原始说话人上标记"
                        : ""
                    }
                  >
                    {meSpeakerId === speakerMenu.speakerId
                      ? "已标记为「我」"
                      : "标记为「我」"}
                  </button>
                  {otherSpeakers(speakerMenu.speakerId).length > 0 && (
                    <>
                      <div className="menu-divider" />
                      <div className="menu-label">
                        将该说话人的全部发言改派给
                      </div>
                      {otherSpeakers(speakerMenu.speakerId).map((profile) => (
                        <button
                          key={`merge-${profile.id}`}
                          onClick={() => {
                            mergeSpeaker(speakerMenu.speakerId, profile.id);
                            setSpeakerMenu(null);
                          }}
                        >
                          {profile.isMe ? "我" : profile.name}
                        </button>
                      ))}
                    </>
                  )}
                </>
              )
            ) : (
              <>
                {persisted.meetingMode !== "online" && meetingStatus === "live" && (
                  <button disabled={!liveSample || liveLearning}
                    onClick={() => liveSample && void learnLiveSample(liveSample)}>
                    {liveLearning ? "正在学习…" : liveSample ? "这是我 · 学习声纹" : "需有准确时间的 3 秒以上原话"}
                  </button>
                )}
                <div className="menu-label">只改这一段的归属</div>
                {otherSpeakers(speakerMenu.speakerId).map((profile) => (
                  <button
                    key={`reassign-${profile.id}`}
                    onClick={() => {
                      reassignUtterance(
                        speakerMenu.segmentIds.length
                          ? speakerMenu.segmentIds
                          : speakerMenu.itemId,
                        profile.id,
                      );
                      setSpeakerMenu(null);
                    }}
                  >
                    {profile.isMe ? "我" : profile.name}
                  </button>
                ))}
                {otherSpeakers(speakerMenu.speakerId).length === 0 && (
                  <button
                    onClick={() => {
                      reassignUtteranceToOther(
                        speakerMenu.segmentIds.length
                          ? speakerMenu.segmentIds
                          : speakerMenu.itemId,
                      );
                      setSpeakerMenu(null);
                    }}
                  >
                    对方
                  </button>
                )}
                <div className="menu-divider" />
                <button
                  onClick={() => {
                    splitToNewSpeaker(
                      speakerMenu.segmentIds.length
                        ? speakerMenu.segmentIds
                        : [speakerMenu.itemId],
                    );
                    setSpeakerMenu(null);
                  }}
                >
                  <Split size={13} /> 新建说话人（第三人）
                </button>
              </>
            )}
          </div>
        </>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function HomeScreen({
  runtime,
  records,
  onPrepare,
  onQuickStart,
  onOpenRecord,
  onViewAll,
}: {
  runtime: {
    desktop: boolean;
    pythonReady: boolean;
    bridgeReady: boolean;
    configPresent: boolean;
  };
  records: MeetingRecord[];
  onPrepare: () => void;
  onQuickStart: (mode: "in_person" | "online") => void;
  onOpenRecord: (id: string) => void;
  onViewAll: () => void;
}) {
  return (
    <div className="page home-page">
      <header className="page-heading">
        <div>
          <div className="eyebrow">会议工作台</div>
          <h1>每一场会议，都有依据可查、重点可回看。</h1>
          <p>实时转写、区分说话人、结合资料生成回应建议，并把关键内容留给会后复盘。</p>
        </div>
        <button className="button primary large" onClick={onPrepare}>
          <Mic2 size={18} /> 新建会议
        </button>
      </header>

      <section className="readiness-strip">
          <div className="readiness-title">
           <Radio size={18} />
           <div>
             <strong>本机服务状态</strong>
             <span>桌面端、语音服务和建议服务</span>
           </div>
         </div>
         <StatusPill ok={runtime.desktop} label="桌面端" />
         <StatusPill ok={runtime.pythonReady} label="语音服务" />
         <StatusPill ok={runtime.bridgeReady} label="建议服务" />
         <StatusPill ok={runtime.configPresent} label="本地配置" />
      </section>

      <div className="home-grid">
        <section className="recent-panel">
          <div className="section-heading">
            <div>
              <h2>最近会议</h2>
              <p>记录只保存在这台电脑上</p>
            </div>
            <button className="text-button" onClick={onViewAll}>
              查看全部 <ChevronRight size={15} />
            </button>
          </div>
          {records.length === 0 ? (
            <div className="recent-empty">
              <Archive size={20} />
              <strong>还没有会议记录</strong>
              <span>结束第一场会议后，转写和话术建议会出现在这里。</span>
            </div>
          ) : (
            records.slice(0, 3).map((record, index) => {
              const stats = meetingStats(record);
              const date = new Date(record.startedAt);
              return (
                <button
                  className="meeting-row"
                  key={record.id}
                  onClick={() => onOpenRecord(record.id)}
                >
                  <span className={`meeting-date ${index === 0 ? "" : "quiet"}`}>
                    <strong>{date.getDate()}</strong>
                    <small>{date.getMonth() + 1}月</small>
                  </span>
                  <span className="meeting-row-main">
                    <strong>{record.title}</strong>
                    <small>
                      {formatDuration(record)} · {stats.speakers} 位说话人 ·{" "}
                      {stats.suggestions} 条建议
                    </small>
                  </span>
                  <span className="meeting-row-tail">
                    {formatRecordDate(record.startedAt)}
                    <ChevronRight size={16} />
                  </span>
                </button>
              );
            })
          )}
        </section>

        <aside className="brief-panel quick-start-panel">
           <div className="section-heading">
             <div>
               <h2>快速开始</h2>
               <p>选择会议方式，马上进入会前准备</p>
             </div>
           </div>
           <button
             className="quick-start-option"
             onClick={() => onQuickStart("in_person")}
           >
             <Mic2 size={18} />
             <span>
               <strong>线下会议</strong>
               <small>一个麦克风，识别我与其他说话人。</small>
             </span>
             <ChevronRight size={15} />
           </button>
           <button
             className="quick-start-option"
             onClick={() => onQuickStart("online")}
           >
             <Headphones size={18} />
             <span>
               <strong>线上会议</strong>
               <small>分别采集麦克风与系统声音。</small>
             </span>
             <ChevronRight size={15} />
           </button>
           <button className="button secondary full" onClick={onPrepare}>
             自定义会前准备
           </button>
         </aside>
      </div>
    </div>
  );
}

function StatusPill({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`status-pill ${ok ? "ok" : "pending"}`}>
      {ok ? <Check size={13} /> : <Clock3 size={13} />}
      {label}
    </span>
  );
}

function PrepareScreen({
  persisted,
  devices,
  deviceError,
  onChange,
  onSelectScene,
  onSelectDevice,
  onRefreshDevices,
  onTestDevice,
  deviceTestStatus,
  onStart,
  sceneRecommendation,
  projects,
  activeProjectId,
  onSelectProject,
  documents,
  selectedDocIds,
  onToggleDoc,
  onSelectAllDocs,
  onClearDocs,
  onManageKnowledge,
  onManageProjects,
  warmupLabel,
  meetingPreparationReady,
  projectDocumentsLoading,
  onWarmup,
}: {
  persisted: PersistedState;
  devices: InputDevice[];
  deviceError: string;
  onChange: (state: PersistedState) => void;
  onSelectScene: (scene: MeetingScene) => void;
  onSelectDevice: (device: number) => void;
  onRefreshDevices: () => void;
  onTestDevice: () => void;
  deviceTestStatus: "idle" | "testing" | "success" | "error";
  onStart: () => void;
  sceneRecommendation: SceneRecommendation | null;
  projects: Project[];
  activeProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  documents: KnowledgeDocument[];
  selectedDocIds: string[];
  onToggleDoc: (id: string) => void;
  onSelectAllDocs: () => void;
  onClearDocs: () => void;
  onManageKnowledge: () => void;
  onManageProjects: () => void;
  warmupLabel: string;
  meetingPreparationReady: boolean;
  projectDocumentsLoading: boolean;
  onWarmup: () => void;
}) {
  useEffect(() => {
    if (devices.length === 0) void onRefreshDevices();
  }, []);
  return (
    <div className="page narrow-page">
      <header className="page-heading compact">
        <div>
          <div className="eyebrow">会前准备</div>
          <h1>确认这场会议听什么、参考什么。</h1>
          <p>开始后仍可修改说话人和暂停自动建议。进入本页会自动预热热词与依赖，缩短点「开始」后的等待。</p>
        </div>
      </header>
      <div className="warmup-banner">
        <Radio size={16} />
        <div>
          <strong>{meetingPreparationReady ? "已就绪" : "可直接开始录音，转写将在后台连接"}</strong>
          <span>{warmupLabel}</span>
        </div>
        <button type="button" className="button ghost small" disabled={deviceTestStatus === "testing"} onClick={onWarmup}>
          重新预热
        </button>
      </div>
      <div className="form-section">
        <div className="form-section-label">
          <MessageSquareText size={18} />
          <div>
            <strong>会议信息</strong>
            <span>用于本地记录和会后查找</span>
          </div>
        </div>
        <div className="form-fields">
          <label className="field">
            <span>会议标题</span>
            <input
              value={persisted.meetingTitle}
              placeholder="例如：XX 项目需求澄清会"
              onChange={(event) =>
                onChange({ ...persisted, meetingTitle: event.target.value })
              }
            />
          </label>
          {persisted.asrProvider !== "local" &&
            !isAliyun8kAsr(persisted.asrProvider, persisted.asrModel) && (
            <label className="field">
              <span>本场识别语种</span>
              <select
                value={persisted.asrLang || "zh_en"}
                onChange={(event) =>
                  onChange({
                    ...persisted,
                    asrLang: event.target.value as "zh" | "en" | "zh_en",
                  })
                }
                title="中文为主的线下会议建议选中文；有完整英文句子时选中英混用"
              >
                <option value="zh">中文（中文会议推荐）</option>
                <option value="en">英文</option>
                <option value="zh_en">中英混用</option>
              </select>
              <small className="field-hint">
                本场会议会使用该选择；KMS、ERP、Markdown 等专有名词仍交给热词词表处理。
              </small>
            </label>
          )}
        </div>
      </div>
      <div className="form-section scene-section">
        <div className="form-section-label">
          <Sparkles size={18} />
          <div>
            <strong>会议场景</strong>
            <span>场景会影响建议分类、追问重点和会后纪要结构</span>
          </div>
        </div>
        <div className="scene-picker-wrap">
          {sceneRecommendation && (
            <div className="scene-recommendation">
              <span className="scene-recommendation-mark">推荐</span>
              <span>
                <strong>{sceneRecommendation.label}</strong>
                <small>{sceneRecommendation.reason}</small>
              </span>
            </div>
          )}
          <div className="scene-picker" role="radiogroup" aria-label="会议场景">
            {(Object.entries(SCENE_META) as Array<[MeetingScene, (typeof SCENE_META)[MeetingScene]]>).map(
              ([scene, meta]) => (
                <button
                  key={scene}
                  type="button"
                  className={
                    (persisted.scene || "general") === scene ? "active" : ""
                  }
                  onClick={() => onSelectScene(scene)}
                  role="radio"
                  aria-checked={(persisted.scene || "general") === scene}
                >
                  <strong>{meta.label}</strong>
                  <small>{meta.description}</small>
                  {sceneRecommendation?.scene === scene && <em>建议采用</em>}
                </button>
              ),
            )}
          </div>
        </div>
      </div>
      <div className="form-section scene-section">
        <div className="form-section-label">
          <MessageSquareText size={18} />
          <div>
            <strong>应答风格</strong>
            <span>影响会中生成建议的语气、客套程度与分析视角</span>
          </div>
        </div>
        <div className="scene-picker-wrap">
          <div className="scene-picker" role="radiogroup" aria-label="应答风格">
            {(
              Object.entries(RESPONSE_TONE_META) as Array<
                [ResponseTone, (typeof RESPONSE_TONE_META)[ResponseTone]]
              >
            ).map(([tone, meta]) => (
              <button
                key={tone}
                type="button"
                className={
                  (persisted.responseTone || "direct") === tone ? "active" : ""
                }
                onClick={() => onChange({ ...persisted, responseTone: tone })}
                role="radio"
                aria-checked={(persisted.responseTone || "direct") === tone}
              >
                <strong>{meta.short}</strong>
                <small>{meta.description}</small>
              </button>
            ))}
          </div>
          {persisted.responseTone === "custom" && (
            <div style={{ marginTop: 8 }}>
              <input
                className="field-input"
                style={{ width: "100%", boxSizing: "border-box" }}
                placeholder="填写自定义应答风格要求（如：我是技术总监，说话直接点，优先挑高可用漏洞）"
                value={persisted.customTonePrompt || ""}
                onChange={(e) =>
                  onChange({ ...persisted, customTonePrompt: e.target.value })
                }
              />
            </div>
          )}
        </div>
      </div>
      <div className="form-section">
        <div className="form-section-label">
          <Radio size={18} />
          <div>
            <strong>会议方式</strong>
            <span>决定如何识别“我”和“对方”</span>
          </div>
        </div>
        <div className="meeting-mode-picker-wrap">
          <div className="meeting-mode-picker">
            <button
              className={(persisted.meetingMode || "in_person") === "in_person" ? "active" : ""}
              onClick={() =>
                onChange({ ...persisted, meetingMode: "in_person" })
              }
            >
              <Mic2 size={17} />
              <span>
                <strong>线下会议</strong>
                <small>一个麦克风，使用说话人识别</small>
              </span>
            </button>
            <button
              className={persisted.meetingMode === "online" ? "active" : ""}
              onClick={() => onChange({ ...persisted, meetingMode: "online" })}
            >
              <Headphones size={17} />
              <span>
                <strong>线上会议</strong>
                <small>麦克风是我，系统播放是对方</small>
              </span>
            </button>
          </div>
          {persisted.meetingMode === "online" && (
            <div className="online-mode-note">
              自动捕获 Windows 当前默认播放设备。请使用耳机，避免扬声器声音再次进入麦克风；
              两路独立转写会产生约双倍 ASR 用量。
            </div>
          )}
        </div>
      </div>
      <div className="form-section">
        <div className="form-section-label">
          <Headphones size={18} />
          <div>
            <strong>{persisted.meetingMode === "online" ? "我的麦克风" : "麦克风"}</strong>
            <span>
              {persisted.meetingMode === "online"
                ? "这一路转写将固定标记为“我”"
                : "由本机语音服务直接采集"}
            </span>
          </div>
        </div>
        <div className="form-fields">
          <label className="field">
            <span>输入设备</span>
            <select
              value={persisted.selectedDevice ?? ""}
              onChange={(event) => onSelectDevice(Number(event.target.value))}
            >
              <option value="" disabled>
                请选择麦克风
              </option>
              {devices.map((device) => (
                <option key={device.index} value={device.index}>
                  {device.name}
                  {device.isDefault ? "（默认）" : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="device-check">
            <DeviceLevelBars />
            <span>
              {deviceTestStatus === "testing" && "正在测试，请对着麦克风说话…"}
              {deviceTestStatus === "success" && "测试完成，设备可以正常拾音"}
              {deviceTestStatus === "error" && "测试失败，请更换设备或查看启动窗口"}
              {deviceTestStatus === "idle" &&
                (devices.length ? "设备已识别，建议开始前测试一次" : "正在读取设备…")}
            </span>
            <button
              className="button ghost small"
              onClick={onTestDevice}
              disabled={deviceTestStatus === "testing" || persisted.selectedDevice === undefined}
            >
              <Volume2 size={14} />
              {deviceTestStatus === "testing" ? "测试中" : "测试麦克风"}
            </button>
            <button className="text-button" onClick={onRefreshDevices}>
              重新检测
            </button>
          </div>
          {deviceError && <div className="inline-error">{deviceError}</div>}
        </div>
      </div>
      <div className="form-section">
        <div className="form-section-label">
          <FolderKanban size={18} />
          <div>
            <strong>所属项目</strong>
            <span>可选。不选则本场会议不归属任何项目</span>
          </div>
          {projects.length > 0 && (
            <button className="button ghost" onClick={onManageProjects}>
              管理项目
            </button>
          )}
        </div>
        <div className="project-picker-wrap">
          <div className="project-picker">
            <button
              type="button"
              className={`project-chip optional ${
                activeProjectId === null ? "active" : ""
              }`}
              onClick={() => onSelectProject(null)}
            >
              <strong>不归属项目</strong>
              <small>从知识库任选资料</small>
            </button>
            {projects.map((project) => (
              <button
                type="button"
                key={project.id}
                className={`project-chip ${
                  project.id === activeProjectId ? "active" : ""
                }`}
                onClick={() => onSelectProject(project.id)}
              >
                <strong>{project.name}</strong>
                <small>{project.documentCount} 份文档</small>
              </button>
            ))}
          </div>
          {projects.length === 0 && (
            <p className="field-hint" style={{ marginTop: 10 }}>
              还没有项目。可直接开会，或去{" "}
              <button type="button" className="text-button" onClick={onManageProjects}>
                项目
              </button>{" "}
              页创建。
            </p>
          )}
        </div>
      </div>
      <div className="form-section">
        <div className="form-section-label">
          <BookOpen size={18} />
          <div>
            <strong>本场参考文档</strong>
            <span>
              {activeProjectId
                ? projectDocumentsLoading
                  ? "正在加载该项目的可用资料；加载完成前不会携带旧项目资料开会"
                  : `仅列出该项目的可用资料，已自动全选（${selectedDocIds.length}/${documents.length}）；只有勾选的会进入检索`
                : `未选项目时列出知识库全部文档，默认不勾选（已选 ${selectedDocIds.length}）；只有勾选的会进入检索`}
            </span>
          </div>
          <button className="button ghost" onClick={onManageKnowledge}>
            知识库
          </button>
        </div>
        <div className="document-picker-wrap">
          {documents.length > 0 && (
            <div className="settings-row" style={{ gap: 8, marginBottom: 10 }}>
              <button
                type="button"
                className="button ghost small"
                onClick={onSelectAllDocs}
                disabled={documents.filter((d) => d.exists).length === 0}
              >
                全选
              </button>
              <button
                type="button"
                className="button ghost small"
                onClick={onClearDocs}
                disabled={selectedDocIds.length === 0}
              >
                全部取消勾选
              </button>
            </div>
          )}
          {documents.length === 0 ? (
            <div className="empty-hint">
              {activeProjectId
                ? "该项目还没有可用资料。可到项目页勾选，或本场不选文档开会。"
                : "知识库为空。未选文档时 AI 只给经验建议，不会引用资料。"}
              <button className="button ghost" onClick={onManageKnowledge}>
                去知识库
              </button>
            </div>
          ) : (
            <div className="document-list">
              {documents.map((doc) => {
                const checked = selectedDocIds.includes(doc.id);
                return (
                  <label
                    className={`document-check ${doc.exists ? "" : "missing"}`}
                    key={doc.id}
                  >
                    <input
                      type="checkbox"
                      checked={checked && doc.exists}
                      disabled={!doc.exists}
                      onChange={() => onToggleDoc(doc.id)}
                    />
                    <span className="custom-check">
                      <Check size={13} />
                    </span>
                    <FileText size={17} />
                    <span>
                      <strong>{doc.name}</strong>
                      <small>
                        {doc.exists
                          ? activeProjectId
                            ? "项目可用资料 · 本地关键词索引"
                            : "知识库 · 本地关键词索引"
                          : "⚠️ 原文件已移动或删除，无法使用"}
                      </small>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </div>
      <div className="sticky-actions">
        <div>
          <ShieldAlert size={16} />
          请确保已告知参会方会议会被录音
        </div>
        <button
          className="button primary large"
          onClick={onStart}
          disabled={
            !persisted.meetingTitle.trim() ||
            devices.length === 0 ||
            projectDocumentsLoading ||
            deviceTestStatus === "testing"
          }
        >
          <Mic2 size={18} /> 开始会议
        </button>
      </div>
    </div>
  );
}

function MeetingScreen({
  notesRecord,
  title,
  status,
  statusMessage,
  recordingCue,
  startedAt,
  endedAt,
  transcript,
  batches,
  scene,
  recordingPaused,
  suggestionsPaused,
  onAsk,
  onSuggestNow,
  suggesting,
  onOpenFloating,
  onPauseRecording,
  onPauseSuggestions,
  onStop,
  onCopy,
  onAdopt,
  asrConnection,
  resolveSpeakerName,
  resolveSpeakerKey,
  onOpenSpeakerMenu,
}: {
  notesRecord: MeetingRecord | null;
  title: string;
  status: string;
  statusMessage: string;
  recordingCue: boolean;
  startedAt: number | null;
  endedAt?: number;
  transcript: TranscriptItem[];
  batches: SuggestionBatch[];
  scene: MeetingScene;
  recordingPaused: boolean;
  suggestionsPaused: boolean;
  onAsk: (value: string) => void;
  onSuggestNow: () => void;
  suggesting: boolean;
  onOpenFloating: () => void;
  onPauseRecording: () => void;
  onPauseSuggestions: () => void;
  onStop: () => void;
  onCopy: (value: string) => void;
  onAdopt: (batchId: string, position: number) => void;
  asrConnection: { state: string; message: string } | null;
  resolveSpeakerName: (item: TranscriptItem) => string;
  resolveSpeakerKey: (item: TranscriptItem) => string;
  onOpenSpeakerMenu: (
    speakerId: string,
    itemId: string,
    segmentIds: string[],
    rect: DOMRect,
    scope: "segment" | "speaker",
  ) => void;
}) {
  // TRS-7：新内容自动滚到底；用户上翻查看历史时暂停自动滚动，
  // 避免"正在读旧内容却被强行拽到最新"。
  const streamRef = useRef<HTMLDivElement>(null);
  const suggestionStreamRef = useRef<HTMLDivElement>(null);
  const transcriptItemRefs = useRef(new Map<string, HTMLElement>());
  const suggestionBatchRefs = useRef(new Map<string, HTMLElement>());
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [locatedTranscriptIds, setLocatedTranscriptIds] = useState<string[]>([]);
  const [locatedBatchId, setLocatedBatchId] = useState<string | null>(null);

  const displayTranscript = useMemo(
    () => mergeConsecutiveTranscript(transcript, resolveSpeakerKey),
    [transcript, resolveSpeakerKey],
  );

  // 只要有任何一批"有内容"的建议，任何已定稿行都能定位到它最近的一批。
  // ⚠️ 绝不能在渲染每条转写时调用 findNearestSuggestionBatchForTranscript ——
  //    那是 O(行数 × 批次数) 的扫描，长会议里几百行直接把会中打字拖卡。
  const hasLocatableSuggestions = useMemo(
    () => batches.some((batch) => (batch.suggestions?.length || 0) > 0),
    [batches],
  );

  // 稳定的 ref 注册回调：每次渲染新建箭头函数会让 Utterance /
  // SuggestionBatchGroup 的 memo 全部失效
  const registerUtteranceNode = useCallback(
    (segmentIds: string[], node: HTMLElement | null) => {
      for (const id of segmentIds) {
        if (node) transcriptItemRefs.current.set(id, node);
        else transcriptItemRefs.current.delete(id);
      }
    },
    [],
  );
  const registerBatchNode = useCallback(
    (batchId: string, node: HTMLElement | null) => {
      if (node) suggestionBatchRefs.current.set(batchId, node);
      else suggestionBatchRefs.current.delete(batchId);
    },
    [],
  );

  const locateSuggestionBatch = useCallback(
    (batch: SuggestionBatch) => {
      const location = findTranscriptIdsForContext(
        transcript,
        getSuggestionContext(batch),
      );
      if (!location.ids.length) return;
      setLocatedTranscriptIds(location.ids);
      setLocatedBatchId(batch.id);
      window.requestAnimationFrame(() => {
        transcriptItemRefs.current
          .get(location.targetId || location.ids.at(-1) || "")
          ?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
    },
    [transcript],
  );

  // 真正点击"定位建议"时才做一次最近批次搜索（O(批次) 级别，可接受）
  const locateSuggestionFromTranscript = useCallback(
    (item: DisplayUtterance) => {
      const match = findNearestSuggestionBatchForTranscript(
        transcript,
        batches,
        item.segmentIds,
      );
      if (!match) return;
      const contextSelection = findTranscriptIdsForContext(
        transcript,
        match.context,
      );
      setLocatedTranscriptIds(
        contextSelection.ids.length ? contextSelection.ids : item.segmentIds,
      );
      setLocatedBatchId(match.batch.id);
      window.requestAnimationFrame(() => {
        suggestionBatchRefs.current
          .get(match.batch.id)
          ?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
    },
    [transcript, batches],
  );

  useEffect(() => {
    const el = streamRef.current;
    if (el && pinnedToBottom) el.scrollTop = el.scrollHeight;
  }, [displayTranscript, pinnedToBottom]);

  function onStreamScroll() {
    const el = streamRef.current;
    if (!el) return;
    const atBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    setPinnedToBottom(atBottom);
  }

  function jumpToLatest() {
    const el = streamRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setPinnedToBottom(true);
  }

  return (
    <div className="meeting-console">
      {status === "starting" && (
        <div className="meeting-prepare-overlay" role="status">
          <div className="meeting-prepare-card">
            <div className="eyebrow">会议尚未正式开始</div>
            <h2>{recordingCue ? "即将开始录制" : "正在准备"}</h2>
            <p>
              {recordingCue
                ? "设备与模型已就绪。确认提示后将开始录音、转写与计时。"
                : "正在打开音频设备。收到第一帧声音后开始计时，模型会在后台加载。"}
            </p>
            <div className="meeting-prepare-status">
              <span className={`pulse-dot ${recordingCue ? "ready" : ""}`} />
              <strong>{statusMessage}</strong>
            </div>
            {recordingCue && (
              <div className="meeting-prepare-cue">正式开始录制</div>
            )}
          </div>
        </div>
      )}
      <header className="transport">
        <div
          className={`record-indicator ${
            status === "live" && !recordingPaused ? "live" : ""
          } ${recordingPaused ? "paused" : ""} ${
            status === "starting" ? "preparing" : ""
          }`}
        >
          <span />
        </div>
        <div className="transport-title">
          <strong>{title}</strong>
          <span>
            {status === "starting"
              ? recordingCue
                ? "准备完成 · 即将开录"
                : "准备中 · 尚未计时"
              : statusMessage}
          </span>
        </div>
        <Timecode startedAt={startedAt} endedAt={endedAt} />
        <LiveMeter />
        <div className="transport-spacer" />
        <button
          className={`button ghost recording-control ${
            recordingPaused ? "paused" : ""
          }`}
          onClick={onPauseRecording}
          disabled={status !== "live"}
        >
          {recordingPaused ? <Mic2 size={16} /> : <MicOff size={16} />}
          {recordingPaused ? "恢复录制" : "暂停录制"}
        </button>
        <button className="button ghost" onClick={onPauseSuggestions}>
          {suggestionsPaused ? <Play size={16} /> : <Pause size={16} />}
          {suggestionsPaused ? "恢复建议" : "暂停建议"}
        </button>
        <button
          className="button danger"
          onClick={onStop}
          disabled={status === "stopping" || status === "ended"}
        >
          <CircleStop size={16} /> 结束会议
        </button>
      </header>
      <div className="channel-grid">
        <section className="channel transcript-channel">
          <header className="channel-heading">
            <div>
              <span className="channel-dot cyan" />
              <strong>实时转写</strong>
            </div>
            <span>
              {displayTranscript.filter((item) => item.isFinal).length} 段发言
            </span>
          </header>
          {asrConnection && (
            <div
              className={`asr-banner ${
                asrConnection.state === "failed" ? "failed" : ""
              }`}
            >
              <ShieldAlert size={15} />
              <span>
                <strong>
                  {asrConnection.state === "failed"
                    ? "转写已停止"
                    : "转写连接中断，正在重连"}
                </strong>
                <small>{asrConnection.message}</small>
              </span>
              <em>录音仍在继续，这段内容会后可回听</em>
            </div>
          )}
          <div
            className="channel-stream"
            ref={streamRef}
            onScroll={onStreamScroll}
          >
            {displayTranscript.length === 0 ? (
              <EmptyState
                icon={Volume2}
                title="等待第一段声音"
                detail="开始说话后，中间结果会先以浅色显示。"
              />
            ) : (
              displayTranscript.map((item) => (
                <Utterance
                  key={item.segmentIds.join("-") || item.id}
                  item={item}
                  shown={resolveSpeakerName(item)}
                  colorKey={resolveSpeakerKey(item)}
                  isLocated={item.segmentIds.some((id) =>
                    locatedTranscriptIds.includes(id),
                  )}
                  canLocateSuggestion={
                    hasLocatableSuggestions && item.isFinal !== false
                  }
                  onLocateSuggestion={locateSuggestionFromTranscript}
                  onRegister={registerUtteranceNode}
                  onOpenSpeakerMenu={onOpenSpeakerMenu}
                />
              ))
            )}
          </div>
          {!pinnedToBottom && displayTranscript.length > 0 && (
            <button className="jump-latest" onClick={jumpToLatest}>
              <ChevronDown size={14} /> 回到最新
            </button>
          )}
        </section>
        <section className="channel suggestion-channel">
          <header className="channel-heading">
            <div>
              <span className="channel-dot brass" />
              <strong>AI 话术建议</strong>
            </div>
            <div className="suggestion-heading-actions">
              <button
                className="button ghost small floating-launch"
                onClick={onOpenFloating}
                title="打开始终置顶的精简应答策略窗"
              >
                <PictureInPicture2 size={14} /> 悬浮策略
              </button>
            {/*
              自动建议受冷却与增量闸门限制（防刷屏），代价是用户"现在就想要"
              的时候可能要等。因此给一个手动出口，绕过那些闸门立即生成。

              ⚠️ 这颗按钮原来是 ghost tiny，在会议中几乎看不见，点下去也没有
                 任何反馈（生成要 6-8 秒，用户不知道点上没有）。开会时它是
                 用户唯一的主动出口，必须一眼能找到、点了立刻有回应。
            */}
            <button
              className={`button primary small suggest-now ${suggesting ? "is-busy" : ""}`}
              onClick={onSuggestNow}
              disabled={status !== "live" || suggesting}
              title={
                suggesting
                  ? "正在生成，请稍候"
                  : "立即基于最近的对话生成一批建议（绕过等待与冷却）"
              }
            >
              {suggesting ? (
                <>
                  <Loader2 size={14} className="spin" /> 生成中…
                </>
              ) : (
                <>
                  <Wand2 size={14} /> 现在给建议
                </>
              )}
            </button>
            </div>
          </header>
          <div
            className="channel-stream suggestion-stream"
            ref={suggestionStreamRef}
          >
            {/* 生成中占位：6-8 秒的空白必须有东西顶着，否则用户以为没点上 */}
            {suggesting && (
              <div className="suggestion-generating">
                <Loader2 size={14} className="spin" />
                <span>正在结合最近的对话生成建议…</span>
              </div>
            )}
            {suggestionsPaused && (
              <div className="suggestion-paused-note">
                <Pause size={14} />
                <span>
                  <strong>自动建议已暂停</strong>
                  {recordingPaused
                    ? "已随录制同步暂停；仍可单独恢复建议并继续手动提问。"
                    : "历史建议仍可查看；恢复后才会生成新建议。"}
                </span>
              </div>
            )}
            {batches.length === 0 ? (
              <EmptyState
                icon={suggestionsPaused ? Pause : Sparkles}
                title={suggestionsPaused ? "暂无历史建议" : "等待对方发言结束"}
                detail={
                  suggestionsPaused
                    ? "恢复自动建议后，新建议会显示在这里。"
                    : "建议会在停顿约 2 秒后生成。"
                }
              />
            ) : (
              batches.map((batch, index) => (
                <SuggestionBatchGroup
                  key={batch.id}
                  batch={batch}
                  isLatest={index === 0}
                  onCopy={onCopy}
                  onAdopt={onAdopt}
                  onRetry={onSuggestNow}
                  onLocateTranscript={locateSuggestionBatch}
                  canLocateTranscript={transcript.length > 0}
                  isLocated={locatedBatchId === batch.id}
                  batchRef={registerBatchNode}
                />
              ))
            )}
          </div>
          <AskDock onAsk={onAsk} />
          {notesRecord && <MeetingNotesEditor key={notesRecord.id} record={notesRecord} />}
        </section>
      </div>
    </div>
  );
}

/**
 * 一批建议。memo 化：会中每来一段转写就要重渲染建议栏，而历史批次是不变的。
 */
const SuggestionBatchGroup = memo(function SuggestionBatchGroup({
  batch,
  isLatest,
  latestLabel = "本轮",
  onCopy,
  onAdopt,
  onRetry,
  onLocateTranscript,
  canLocateTranscript = true,
  batchRef,
  isLocated = false,
}: {
  batch: SuggestionBatch;
  isLatest: boolean;
  latestLabel?: string;
  onCopy: (value: string) => void;
  /** 提供则「采纳」按钮可交互（会议中）；不提供则只读展示采纳标记（历史） */
  onAdopt?: (batchId: string, position: number) => void;
  /** 生成失败时的重试入口；历史回看不提供 */
  onRetry?: () => void;
  /** 定位到本批建议所依据的转写上下文 */
  onLocateTranscript?: (batch: SuggestionBatch) => void;
  canLocateTranscript?: boolean;
  /** 注册/注销批次 DOM：供"从转写定位建议"滚动使用 */
  batchRef?: (batchId: string, node: HTMLElement | null) => void;
  isLocated?: boolean;
}) {
  // 采纳后同批其余条目降权，让"我当时选了哪条"一眼可见（此前只有边框色差别）
  const adoptedIndex = batch.suggestions.findIndex((s) => s.adopted);
  const registerBatch = useCallback(
    (node: HTMLElement | null) => batchRef?.(batch.id, node),
    [batchRef, batch.id],
  );
  return (
    <section
      className={`suggestion-batch ${isLatest ? "latest" : ""} ${
        isLocated ? "located" : ""
      }`}
      ref={registerBatch}
    >
      <div className="batch-heading">
        <span className={`batch-marker ${isLatest ? "latest" : ""}`}>
          {isLatest ? latestLabel : formatTime(batch.at).slice(0, 5)}
        </span>
        <span className="batch-title">
          <strong>
            {batch.parseError
              ? batch.suggestions.length ? "备用核实话术" : "本轮生成失败"
              : `${batch.suggestions.length} 条话术建议`}
          </strong>
          <small>
            {formatTime(batch.at)} 生成 · 耗时 {batch.elapsed.toFixed(1)}s
            {batch.runtime?.model ? ` · ${batch.runtime.model}` : ""}
            {batch.runtime?.mergeCount ? ` · 合并 ${batch.runtime.mergeCount} 次` : ""}
          </small>
        </span>
      </div>
      {/*
        生成失败必须长得【不像建议】。旧实现把模型的原始输出塞进话术位，
        它和正常建议外观完全一致，用户可能照着念出去（真机验证中出现过）。
        原始输出只收进可折叠的诊断区，供排查用。
      */}
      {batch.parseError && (
        <div className="batch-failure">
          <div className="batch-failure-head">
            <ShieldAlert size={15} />
            <span>
              {batch.parseError.kind === "timeout" || batch.runtime?.errorKind === "timeout"
                ? "模型响应超时。" : "模型未能生成可用建议。"}
              {batch.suggestions.length > 0 ? "下方是本地备用话术。" : "本轮已跳过。"}
            </span>
            {onRetry && (
              <button className="button ghost small" onClick={onRetry}>
                重试
              </button>
            )}
          </div>
          <details>
            <summary>查看诊断信息</summary>
            <p>{batch.parseError.message}</p>
            {batch.parseError.raw && <pre>{batch.parseError.raw}</pre>}
          </details>
        </div>
      )}
      <div className="batch-body">
        {batch.suggestions.map((suggestion, index) => (
          <SuggestionCard
            key={`${batch.id}-${index}`}
            suggestion={suggestion}
            position={index + 1}
            total={batch.suggestions.length}
            onCopy={onCopy}
            hits={batch.hits}
            // 同批已有采纳、且不是这一条 → 降权显示
            dimmed={adoptedIndex >= 0 && adoptedIndex !== index}
            onAdopt={onAdopt ? () => onAdopt(batch.id, index) : undefined}
            onLocateTranscript={
              onLocateTranscript ? () => onLocateTranscript(batch) : undefined
            }
            locateDisabled={!canLocateTranscript}
          />
        ))}
      </div>
    </section>
  );
});

function SuggestionCard({
  suggestion,
  position,
  total,
  onCopy,
  hits = [],
  dimmed = false,
  onAdopt,
  onLocateTranscript,
  locateDisabled = false,
}: {
  suggestion: Suggestion;
  position: number;
  total: number;
  onCopy: (value: string) => void;
  /** 本批次检索到的片段，用于点击引用时展示原文 */
  hits?: ReferenceHit[];
  /** 同批已有别的条目被采纳 → 本条降权，突出"当时选的是哪条" */
  dimmed?: boolean;
  /** 提供则「采纳」按钮可点（会议中）；不提供则只读展示 */
  onAdopt?: () => void;
  /** 定位到该批建议关联的转写 */
  onLocateTranscript?: () => void;
  locateDisabled?: boolean;
}) {
  const level = levelOf(suggestion);
  const [openRef, setOpenRef] = useState<string | null>(null);
  const badge = {
    grounded: ["有依据", Check],
    advisory: ["经验建议", Sparkles],
    clarify: ["仅澄清", ShieldAlert],
  } as const;
  const [label, Icon] = badge[level];
  return (
    <article
      className={`suggestion-card ${level} ${
        suggestion.adopted ? "adopted" : ""
      } ${dimmed ? "dimmed" : ""}`}
    >
      <div className="suggestion-top">
        <div className="suggestion-identity">
          <span className="suggestion-order">
            建议 {position}/{total}
          </span>
          <span className={`evidence-badge ${level}`}>
            <Icon size={13} /> {label}
          </span>
          {suggestion.adopted && (
            <span className="adopted-badge">
              <Check size={12} /> 已采纳
            </span>
          )}
        </div>
        <div className="suggestion-actions">
          {onAdopt && (
            <button
              className={`icon-button adopt-button ${
                suggestion.adopted ? "on" : ""
              }`}
              onClick={onAdopt}
              title="标记为我当时采纳的话术（每批只能采纳一条）"
            >
              <Check size={15} />{" "}
              <span>{suggestion.adopted ? "取消采纳" : "采纳"}</span>
            </button>
          )}
          {onLocateTranscript && (
            <button
              className="icon-button locate-suggestion-button"
              onClick={onLocateTranscript}
              disabled={locateDisabled}
              title={
                locateDisabled
                  ? "这场会议没有可定位的转写"
                  : "定位到这批话术关联的转写"
              }
            >
              <MessageSquareText size={14} /> <span>定位转写</span>
            </button>
          )}
          <button className="icon-button" onClick={() => onCopy(suggestion.script)}>
            <Copy size={15} /> <span>复制</span>
          </button>
        </div>
      </div>
      <div className="intent-line">
        {suggestion.category && <span className="suggestion-category">{suggestion.category}</span>}
        {suggestion.intent}
      </div>
      <p className="script-line">{suggestion.script}</p>
      {/*
        校验改判理由。模型的 type 自评不可信，后端 _validate() 会核对引用是否
        真的出现在本次检索结果里并据此降级 —— 降级的【理由】必须让用户看见，
        否则他只知道结果是"仅澄清"，不知道是因为模型编了个不存在的出处。
      */}
      {suggestion.notice && (
        <div className="suggestion-notice">
          <ShieldAlert size={13} />
          <span>{suggestion.notice}</span>
        </div>
      )}
      {/* 内部资料/承诺性表述提醒：标注而非拦截，说不说由用户判断 */}
      {suggestion.sensitive && (
        <div className="suggestion-notice sensitive">
          <ShieldAlert size={13} />
          <span>{suggestion.sensitive}</span>
        </div>
      )}
      {suggestion.evidence && suggestion.evidence.length > 0 && (
        <div className="verified-evidence">
          <div className="verified-evidence-label">
            <Check size={13} />
            <strong>原文已核验</strong>
          </div>
          {suggestion.evidence.map((evidence, index) => (
            <div
              className="verified-evidence-quote"
              key={`${evidence.source}-${index}`}
            >
              <q>{evidence.quote}</q>
              <small>{evidence.source}</small>
            </div>
          ))}
        </div>
      )}
      {suggestion.references && suggestion.references.length > 0 && (
        <div className="references">
          <BookOpen size={14} />
          {suggestion.references.map((reference) => (
            <button
              key={reference}
              className={openRef === reference ? "active" : ""}
              onClick={() =>
                setOpenRef(openRef === reference ? null : reference)
              }
            >
              {reference}
            </button>
          ))}
        </div>
      )}
      {/*
        RAG-3：点击引用展开【原文片段】，而不只是文件名。
        ⚠️ 这是 M1 验证出的关键防线：模型会引用真实文档但内容是编的
        （实测把"金额分级审批"案例说成"审计存证"案例）。只显示文件名时
        用户无从判断；显示原文，一眼就能看出对不上。
      */}
      {openRef && (
        <div className="reference-excerpt">
          {(() => {
            const hit = hits.find((item) => item.source === openRef);
            if (!hit) {
              return (
                <span className="excerpt-missing">
                  该片段未随本次检索返回，无法核对原文
                </span>
              );
            }
            return (
              <>
                <strong>{hit.source}</strong>
                <p>{hit.text}</p>
                <small>请核对上面的话术是否确实出自这段原文</small>
              </>
            );
          })()}
        </div>
      )}
    </article>
  );
}

function EmptyState({
  icon: Icon,
  title,
  detail,
}: {
  icon: typeof Sparkles;
  title: string;
  detail: string;
}) {
  return (
    <div className="empty-state">
      <span>
        <Icon size={22} />
      </span>
      <strong>{title}</strong>
      <p>{detail}</p>
    </div>
  );
}

function HistoryScreen({
  records,
  liveMeetingId,
  onOpen,
  onFinalizeStale,
  onDelete,
}: {
  records: MeetingRecord[];
  /** 本次运行真正在跑的那场；其余的 active 都是遗留残留 */
  liveMeetingId: string | null;
  onOpen: (id: string) => void;
  onFinalizeStale: (id: string) => void;
  onDelete: (ids: string[]) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pageRecords, setPageRecords] = useState(records);
  const [nextCursor, setNextCursor] = useState<{ startedAt: number; id: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const historyRequestRef = useRef(0);
  const normalizedQuery = query.trim().toLowerCase();
  // 桌面端分页模式（listMeetingSummaries 可用）下，搜索已在后端完成：
  // 绝不能每渲染都把全部 records 的转写/建议串起来做一次全量过滤 ——
  // 这在长会议记录多的时候是一次 O(全部记录×全部正文) 的遍历。
  const paginated = Boolean(window.meetingCopilot?.listMeetingSummaries);
  const filtered = useMemo(() => {
    if (paginated) return [];
    return records.filter((record) => {
      if (!normalizedQuery) return true;
      return [
        record.title,
        ...record.transcript.map((item) => `${item.speaker} ${item.text}`),
        ...record.batches.flatMap((batch) =>
          batch.suggestions.map(
            (suggestion) => `${suggestion.intent} ${suggestion.script}`,
          ),
        ),
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [paginated, records, normalizedQuery]);
  const displayed = paginated ? pageRecords : filtered;
  const selectableIds = displayed
    .filter((record) => record.id !== liveMeetingId)
    .map((record) => record.id);
  const allVisibleSelected =
    selectableIds.length > 0 &&
    selectableIds.every((id) => selectedIds.has(id));

  useEffect(() => {
    const existing = new Set(records.map((record) => record.id));
    setSelectedIds(
      (current) => new Set([...current].filter((id) => existing.has(id))),
    );
  }, [records]);

  useEffect(() => {
    if (!window.meetingCopilot?.listMeetingSummaries) return;
    const requestId = ++historyRequestRef.current;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void window.meetingCopilot!.listMeetingSummaries!({ query: query.trim(), limit: 50 })
        .then((page) => {
          if (requestId !== historyRequestRef.current) return;
          setPageRecords(page.records);
          setNextCursor(page.nextCursor);
        })
        .catch(() => {
          if (requestId !== historyRequestRef.current) return;
          setPageRecords([]);
          setNextCursor(null);
        })
        .finally(() => {
          if (requestId === historyRequestRef.current) setLoading(false);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  async function loadMore() {
    if (!nextCursor || loading || !window.meetingCopilot?.listMeetingSummaries) return;
    setLoading(true);
    try {
      const page = await window.meetingCopilot.listMeetingSummaries({
        query: query.trim(), limit: 50, cursor: nextCursor,
      });
      setPageRecords((current) => [
        ...current,
        ...page.records.filter((record) => !current.some((item) => item.id === record.id)),
      ]);
      setNextCursor(page.nextCursor);
    } finally {
      setLoading(false);
    }
  }

  function toggleSelection(id: string) {
    if (id === liveMeetingId) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function deleteSelected() {
    const ids = [...selectedIds];
    if (!ids.length) return;
    if (await onDelete(ids)) {
      const deleted = new Set(ids);
      setPageRecords((current) => current.filter((record) => !deleted.has(record.id)));
      setSelectedIds(new Set());
      setSelectionMode(false);
    }
  }

  async function deleteVisible(id: string) {
    if (await onDelete([id])) {
      setPageRecords((current) => current.filter((record) => record.id !== id));
      setSelectedIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }

  return (
    <div className="page">
      <header className="page-heading">
        <div>
          <div className="eyebrow">本地档案</div>
          <h1>会议历史</h1>
          <p>搜索转写、建议和问答；所有记录只保存在本机。</p>
        </div>
        <div className="history-heading-tools">
          <label className="search-box">
            <Search size={17} />
            <input
              placeholder="搜索标题、转写或建议"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button
            className={`button ${selectionMode ? "secondary" : "ghost"}`}
            onClick={() => {
              setSelectionMode((current) => !current);
              setSelectedIds(new Set());
            }}
            disabled={records.length === 0}
          >
            {selectionMode ? <X size={15} /> : <ListChecks size={15} />}
            {selectionMode ? "退出管理" : "批量管理"}
          </button>
        </div>
      </header>
      {selectionMode && (
        <div className="history-selection-bar">
          <div>
            <strong>已选 {selectedIds.size} 场</strong>
            <span>删除会同时清理这些会议的本地录音</span>
          </div>
          <div>
            <button
              className="button ghost small"
              onClick={() =>
                setSelectedIds(allVisibleSelected ? new Set() : new Set(selectableIds))
              }
              disabled={selectableIds.length === 0}
            >
              {allVisibleSelected ? "取消全选" : `全选已加载 ${selectableIds.length} 场`}
            </button>
            <button
              className="button danger small"
              onClick={() => void deleteSelected()}
              disabled={selectedIds.size === 0}
            >
              <Trash2 size={14} /> 删除所选
            </button>
          </div>
        </div>
      )}
      {displayed.length === 0 ? (
        <EmptyState
          icon={Archive}
          title={records.length === 0 ? "还没有会议档案" : loading ? "正在搜索" : "没有匹配的会议"}
          detail={
            records.length === 0
              ? "结束会议后，转写、建议和问答会自动保存在本机。"
              : "换一个标题、说话内容或建议关键词试试。"
          }
        />
      ) : (
        <div className="archive-list">
          {displayed.map((record) => {
            const stats = meetingStats(record);
            // status=active 但不是本次在跑的那场 = 上次没能正常结束的残留。
            // 正常情况下启动时已被收尾，这里兜住"会中崩溃、库里还没改"的窗口。
            const stale =
                record.status === "active" && record.id !== liveMeetingId;
              const live = record.id === liveMeetingId;
              const selected = selectedIds.has(record.id);
              return (
              <div
                className={`archive-row-wrap ${selected ? "selected" : ""}`}
                key={record.id}
              >
              {selectionMode && (
                <button
                  className={`archive-select-toggle ${selected ? "checked" : ""}`}
                  onClick={() => toggleSelection(record.id)}
                  disabled={live}
                  aria-label={selected ? `取消选择 ${record.title}` : `选择 ${record.title}`}
                  aria-pressed={selected}
                  title={live ? "进行中的会议不能删除" : undefined}
                >
                  {selected && <Check size={13} />}
                </button>
              )}
              <button
                className="archive-row"
                onClick={() =>
                  selectionMode ? toggleSelection(record.id) : onOpen(record.id)
                }
              >
                <span className="archive-icon">
                  <Archive size={18} />
                </span>
                <span className="archive-main">
                  <strong>{record.title}</strong>
                  <small>
                    {formatDuration(record)} · {stats.transcript} 段发言 ·{" "}
                    {stats.speakers} 位说话人 · {stats.suggestions} 条建议
                  </small>
                </span>
                <span
                  className={`record-status ${live ? "active" : ""} ${
                    record.status === "interrupted" || stale ? "interrupted" : ""
                  }`}
                >
                  {live
                    ? "进行中"
                    : stale || record.status === "interrupted"
                      ? "异常中断"
                      : "已结束"}
                </span>
                <time>{formatRecordDate(record.startedAt)}</time>
                <ChevronRight size={17} />
              </button>
              {/* 残留记录的收尾出口：没有它，这条会永远显示"进行中" */}
              {stale && (
                <button
                  className="button ghost small archive-finalize"
                  onClick={() => onFinalizeStale(record.id)}
                >
                  <CircleStop size={15} /> 结束这场会议
                </button>
              )}
              {!selectionMode && !live && (
                <button
                  className="icon-button archive-delete"
                  onClick={() => void deleteVisible(record.id)}
                  title={`删除「${record.title}」`}
                  aria-label={`删除「${record.title}」`}
                >
                  <Trash2 size={15} />
                </button>
              )}
              </div>
            );
          })}
          {nextCursor && (
            <button className="button ghost full" onClick={() => void loadMore()} disabled={loading}>
              {loading ? "正在加载…" : "加载更多会议"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 会议录音远场偏轻：回放时增益 + 软限幅，不改磁盘上的原 wav。 */
const PLAYBACK_BOOST_OPTIONS = [
  { value: 1, label: "原音" },
  { value: 2.5, label: "增强" },
  { value: 4, label: "更响" },
] as const;

function BoostedMeetingAudio({
  src,
  seekRequest,
  onTimeChange,
  onPlayingChange,
}: {
  src: string;
  seekRequest: { seconds: number; token: number } | null;
  onTimeChange: (seconds: number) => void;
  onPlayingChange: (playing: boolean) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const graphRef = useRef<{
    ctx: AudioContext;
    gain: GainNode;
  } | null>(null);
  const wiredRef = useRef(false);
  // 默认增强：实测语音 RMS ~-25 dBFS，约 +8 dB 更接近听感
  const [boost, setBoost] = useState(2.5);

  useEffect(() => {
    if (graphRef.current) {
      graphRef.current.gain.gain.value = boost;
    }
  }, [boost]);

  useEffect(() => {
    return () => {
      const graph = graphRef.current;
      graphRef.current = null;
      wiredRef.current = false;
      if (graph) void graph.ctx.close();
    };
  }, [src]);

  function ensurePlaybackGraph() {
    const el = audioRef.current;
    if (!el) return;
    if (wiredRef.current) {
      void graphRef.current?.ctx.resume();
      if (graphRef.current) graphRef.current.gain.gain.value = boost;
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(el);
    const gain = ctx.createGain();
    gain.gain.value = boost;
    // 峰值可能已接近 -4 dBFS，增益后用压缩器顶住削波
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -6;
    compressor.knee.value = 12;
    compressor.ratio.value = 12;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.25;
    source.connect(gain);
    gain.connect(compressor);
    compressor.connect(ctx.destination);
    graphRef.current = { ctx, gain };
    wiredRef.current = true;
    void ctx.resume();
  }

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !seekRequest) return;
    const applySeek = () => {
      el.currentTime = Math.max(
        0,
        Math.min(Number.isFinite(el.duration) ? el.duration : seekRequest.seconds, seekRequest.seconds),
      );
      ensurePlaybackGraph();
      void el.play();
    };
    if (el.readyState >= 1) {
      applySeek();
      return;
    }
    el.addEventListener("loadedmetadata", applySeek, { once: true });
    return () => el.removeEventListener("loadedmetadata", applySeek);
  }, [seekRequest]);

  return (
    <div className="audio-player">
      <audio
        ref={audioRef}
        controls
        src={src}
        preload="metadata"
        onPlay={() => {
          ensurePlaybackGraph();
          onPlayingChange(true);
        }}
        onPause={() => onPlayingChange(false)}
          onEnded={() => {
            onPlayingChange(false);
            onTimeChange(-1);
          }}
        onTimeUpdate={(event) => onTimeChange(event.currentTarget.currentTime)}
        onSeeked={(event) => onTimeChange(event.currentTarget.currentTime)}
      />
      <label className="audio-boost" title="仅影响本机回放听感，不会改写原始录音">
        <Volume2 size={14} />
        <select
          value={boost}
          onChange={(e) => setBoost(Number(e.target.value))}
          aria-label="回放音量增强"
        >
          {PLAYBACK_BOOST_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
      <span className="audio-boost-hint">仅回放放大，不改原文件</span>
    </div>
  );
}

function normalizeEvidenceMarkers(text: string): string {
  // 1. 统一全角方括号
  let s = text
    .replace(/［/g, "[")
    .replace(/］/g, "]")
    .replace(/【/g, "[")
    .replace(/】/g, "]");

  // 2. 匹配外层包裹了多个证据或带逗号的证据组，例如 [[证据 ...], [证据 ...]]
  s = s.replace(/\[\s*(?:\[证据\s+[^\]]+\]\s*[,，、]?\s*)+\]/g, (block) => {
    const items = block.match(/\[证据\s+[^\]]+\]/g);
    return items ? " " + items.join(" ") : block;
  });

  // 3. 匹配单个被多层方括号包裹的证据，例如 [[证据 ...]]
  s = s.replace(/\[\s*(\[证据\s+[^\]]+\])\s*\]/g, " $1");

  return s;
}

function useMeetingNotes(record: MeetingRecord) {
  const subscribe = useCallback((listener: () => void) => meetingNotes.subscribe(record.id, listener), [record.id]);
  const snapshot = useCallback(() => meetingNotes.get(record.id), [record.id]);
  const notes = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    meetingNotes.hydrate(record.id, { notesMarkdown: record.notesMarkdown || "", notesUpdatedAt: record.notesUpdatedAt || 0 });
  }, [record.id, record.notesMarkdown, record.notesUpdatedAt]);
  useEffect(() => {
    // A recovered draft is saved once its meeting has been loaded.
    void meetingNotes.flush(record.id).catch(() => undefined);
    return () => { void meetingNotes.flush(record.id).catch(() => undefined); };
  }, [record.id]);
  return notes;
}

/** A quiet writing surface beside the live transcript, shared with meeting history. */
function MeetingNotesEditor({ record }: { record: MeetingRecord }) {
  const notes = useMeetingNotes(record);
  const [open, setOpen] = useState(true);
  const [preview, setPreview] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const selection = useRef({ start: 0, end: 0 });

  function insert(prefix: string) {
    const area = input.current;
    if (!area) return;
    const next = insertNotePrefix(notes.notesMarkdown, area.selectionStart, area.selectionEnd, prefix);
    meetingNotes.edit(record.id, next.value);
    requestAnimationFrame(() => { area.focus(); area.setSelectionRange(next.cursor, next.cursor); });
  }
  function togglePreview() {
    if (!preview && input.current) selection.current = { start: input.current.selectionStart, end: input.current.selectionEnd };
    setPreview(!preview);
    if (preview) requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(selection.current.start, selection.current.end);
    });
  }
  async function exportNotes() {
    try {
      await meetingNotes.flush(record.id);
      if (window.meetingCopilot) {
        const result = await window.meetingCopilot.exportMeetingNotes(record.id);
        if (!result.canceled) setMessage(result.ok ? "笔记已导出" : "导出失败，请重试");
      } else {
        downloadNotes(record.title, meetingNotes.get(record.id).notesMarkdown);
        setMessage("笔记已导出");
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : "导出失败，请重试"); }
  }
  const closeExpanded = () => { setExpanded(false); requestAnimationFrame(() => expandButton.current?.focus()); };

  return <>
    {expanded && <div className="notes-backdrop" onClick={closeExpanded} />}
    <aside ref={panel} className={`meeting-notes ${expanded ? "expanded" : ""}`}
      role={expanded ? "dialog" : undefined} aria-modal={expanded || undefined} aria-label="会议笔记"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
          event.preventDefault(); void meetingNotes.flush(record.id).catch(() => undefined);
        }
        if (!expanded) return;
        if (event.key === "Escape") { event.preventDefault(); closeExpanded(); }
        if (event.key === "Tab") {
          const targets = panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea');
          if (!targets?.length) return;
          const first = targets[0], last = targets[targets.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      }}>
      <div className="notes-heading">
        <button className="notes-toggle" onClick={() => setOpen(!open)} aria-expanded={open} disabled={expanded}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <FileText size={15} /><strong>会议笔记</strong>
        </button>
        <span className={`notes-save-status ${notes.status}`} role="status">
          {notes.status === "saving" ? "保存中…" : notes.status === "error" ? "保存失败" : "已保存"}
        </span>
        <button ref={expandButton} className="icon-button" aria-label={expanded ? "缩小编辑" : "放大编辑"}
          onClick={() => { setOpen(true); setExpanded(!expanded); requestAnimationFrame(() => input.current?.focus()); }}>
          {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>
      {open && <>
        <div className="notes-toolbar">
          <button className={!preview ? "active" : ""} onClick={() => preview && togglePreview()} aria-pressed={!preview}>编辑</button>
          <button className={preview ? "active" : ""} onClick={() => !preview && togglePreview()} aria-pressed={preview}>预览</button>
          <span className="notes-toolbar-divider" />
          <button disabled={preview} onMouseDown={(event) => event.preventDefault()} onClick={() => insert("- ")}>插入列表</button>
          <button disabled={preview} onMouseDown={(event) => event.preventDefault()} onClick={() => insert("- [ ] ")}>插入待办</button>
          <span className="notes-toolbar-spacer" />
          <button onClick={() => { void navigator.clipboard.writeText(notes.notesMarkdown).then(() => setMessage("笔记已复制")).catch(() => setMessage("复制失败，请重试")); }}>复制</button>
          <button onClick={() => void exportNotes()}>导出 .md</button>
        </div>
        {preview ? <div className="notes-preview">
          {notes.notesMarkdown ? <MarkdownDocument source={notes.notesMarkdown} /> : <p className="notes-placeholder">还没有笔记，切回编辑随手记下会议细节。</p>}
        </div> : <textarea ref={input} className="notes-input" aria-label="会议笔记正文" spellCheck={false}
          value={notes.notesMarkdown} placeholder={"随手记下会议细节、想法或待办…\n支持 Markdown，待办可写成 - [ ] 跟进事项"}
          onChange={(event) => { setMessage(""); meetingNotes.edit(record.id, event.target.value); }} />}
        <div className="notes-footer">
          {notes.status === "error" ? <><span role="alert">{notes.error || "保存失败，草稿已保留"}</span><button className="text-button" onClick={() => void meetingNotes.flush(record.id).catch(() => undefined)}>重试保存</button></>
            : <><span role="status">{message || "笔记会作为会议纪要的补充材料"}</span><span>{notes.notesMarkdown.length} 字符</span></>}
        </div>
      </>}
    </aside>
  </>;
}

function renderMarkdownInline(
  text: string,
  onEvidenceClick?: (transcriptId: string) => void,
) {
  const normalized = normalizeEvidenceMarkers(text);
  const evidencePattern =
    /(?:\[|［|【)证据\s+(?:id=([^\s\]］】]+)\s+t=([^\]］】]+)|(待确认))(?:\]|］|】)/g;
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let nodeIndex = 0;

  const renderText = (value: string, keyPrefix: string) =>
    value
      .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
      .filter(Boolean)
      .map((part, index) => {
        const key = `${keyPrefix}-text-${index}`;
        if (part.startsWith("**") && part.endsWith("**")) {
          return <strong key={key}>{part.slice(2, -2)}</strong>;
        }
        if (part.startsWith("`") && part.endsWith("`")) {
          return <code key={key}>{part.slice(1, -1)}</code>;
        }
        return <span key={key}>{part}</span>;
      });

  while ((match = evidencePattern.exec(normalized))) {
    if (match.index > cursor) {
      nodes.push(
        ...renderText(
          normalized.slice(cursor, match.index),
          `inline-${nodeIndex++}`,
        ),
      );
    }
    const raw = match[0];
    const transcriptId = match[1] || "";
    const timestamp = match[2] || "";
    const pending = Boolean(match[3]) || raw.includes("待确认");
    const label = pending ? "证据待确认" : `原文 ${timestamp}`;
    const title = pending
      ? "这条内容暂时没有可定位的原文"
      : `转写片段 ${transcriptId} · 点击定位 ${timestamp}`;
    const key = `inline-evidence-${nodeIndex++}`;
    if (!pending && onEvidenceClick) {
      nodes.push(
        <button
          type="button"
          className="minutes-evidence-chip actionable"
          key={key}
          title={title}
          onClick={() => onEvidenceClick(transcriptId)}
        >
          <Clock3 size={11} /> {label}
        </button>,
      );
    } else {
      nodes.push(
        <span
          className={`minutes-evidence-chip ${pending ? "pending" : ""}`}
          key={key}
          title={title}
        >
          <Clock3 size={11} /> {label}
        </span>,
      );
    }
    cursor = match.index + raw.length;
  }
  if (cursor < normalized.length) {
    nodes.push(...renderText(normalized.slice(cursor), `inline-${nodeIndex}`));
  }
  return nodes.length ? nodes : renderText(normalized, "inline-empty");
}

function stripMinutesEvidenceMarkers(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const processedLines = lines.map((line) => {
    // 保护行首任务列表标记，如 "- [ ] ", "- [x] ", "* [ ] "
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
    while (/(?:\[|［|【)[\s,，、]*(?:\]|］|】)/.test(cleaned)) {
      cleaned = cleaned.replace(/(?:\[|［|【)[\s,，、]*(?:\]|］|】)/g, " ");
    }
    cleaned = cleaned
      .replace(/[ \t]+([，。；、：！？,.!?])/g, (_match, p1) => p1)
      .replace(/[ \t]+/g, " ")
      .trimEnd();

    return prefix + cleaned;
  });

  return processedLines.join("\n").replace(/^\n+|\n+$/g, "");
}

/**
 * 纪要内容来自受控提示词，但仍按普通文本解析而不是注入 HTML。
 * 这里覆盖纪要会实际产出的标题、列表、任务项、表格、引用和分隔线；
 * 复制按钮复制过滤证据标记后的纯净文本。
 *
 * memo + useMemo：解析结果随 source 缓存，笔记编辑器每敲一键
 * （或父组件重渲染）都不再重复整篇 Markdown 解析。
 */
const MarkdownDocument = memo(function MarkdownDocument({
  source,
  onEvidenceClick,
}: {
  source: string;
  onEvidenceClick?: (transcriptId: string) => void;
}) {
  const blocks: React.ReactNode[] = useMemo(() => {
    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    const built: React.ReactNode[] = [];
    const isBlockStart = (line: string, next = "") =>
      /^(#{1,6})\s+/.test(line) ||
      /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line) ||
      /^\s*[-*]\s+/.test(line) ||
      /^\s*\d+\.\s+/.test(line) ||
      /^\s*>\s?/.test(line) ||
      /^```/.test(line) ||
      (line.includes("|") && /^\s*\|?[\s:|-]+\|\s*$/.test(next));

    for (let index = 0; index < lines.length; ) {
      const line = lines[index];
      if (!line.trim()) {
        index += 1;
        continue;
      }

      if (line.startsWith("```")) {
        const code: string[] = [];
        index += 1;
        while (index < lines.length && !lines[index].startsWith("```")) {
          code.push(lines[index]);
          index += 1;
        }
        index += 1;
        built.push(
          <pre className="markdown-code-block" key={`code-${index}`}>
            <code>{code.join("\n")}</code>
          </pre>,
        );
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        const level = Math.min(4, heading[1].length);
        const content = renderMarkdownInline(heading[2], onEvidenceClick);
        if (level === 1) built.push(<h1 key={`h-${index}`}>{content}</h1>);
        if (level === 2) built.push(<h2 key={`h-${index}`}>{content}</h2>);
        if (level === 3) built.push(<h3 key={`h-${index}`}>{content}</h3>);
        if (level === 4) built.push(<h4 key={`h-${index}`}>{content}</h4>);
        index += 1;
        continue;
      }

      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        built.push(<hr key={`hr-${index}`} />);
        index += 1;
        continue;
      }

      if (
        line.includes("|") &&
        index + 1 < lines.length &&
        /^\s*\|?[\s:|-]+\|\s*$/.test(lines[index + 1])
      ) {
        const cells = (value: string) =>
          value
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((cell) => cell.trim());
        const header = cells(line);
        const rows: string[][] = [];
        index += 2;
        while (index < lines.length && lines[index].includes("|")) {
          rows.push(cells(lines[index]));
          index += 1;
        }
        built.push(
          <div className="markdown-table-wrap" key={`table-${index}`}>
            <table>
              <thead>
                <tr>
                  {header.map((cell, cellIndex) => (
                    <th key={cellIndex}>{renderMarkdownInline(cell, onEvidenceClick)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {header.map((_, cellIndex) => (
                      <td key={cellIndex}>
                        {renderMarkdownInline(row[cellIndex] || "", onEvidenceClick)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }

      if (/^\s*[-*]\s+/.test(line)) {
        const items: Array<{ text: string; task: boolean; checked: boolean }> = [];
        while (index < lines.length) {
          const match = lines[index].match(/^\s*[-*]\s+(.+)$/);
          if (!match) break;
          const task = match[1].match(/^\[([ xX])\]\s*(.*)$/);
          items.push({
            text: task ? task[2] : match[1],
            task: Boolean(task),
            checked: task ? task[1].toLowerCase() === "x" : false,
          });
          index += 1;
        }
        built.push(
          <ul
            className={items.some((item) => item.task) ? "markdown-task-list" : ""}
            key={`ul-${index}`}
          >
            {items.map((item, itemIndex) => (
              <li key={itemIndex}>
                {item.task && (
                  <span
                    className={`markdown-checkbox ${item.checked ? "checked" : ""}`}
                    aria-hidden="true"
                  >
                    {item.checked && <Check size={10} />}
                  </span>
                )}
                <span>{renderMarkdownInline(item.text, onEvidenceClick)}</span>
              </li>
            ))}
          </ul>,
        );
        continue;
      }

      if (/^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (index < lines.length) {
          const match = lines[index].match(/^\s*\d+\.\s+(.+)$/);
          if (!match) break;
          items.push(match[1]);
          index += 1;
        }
        built.push(
          <ol key={`ol-${index}`}>
            {items.map((item, itemIndex) => (
              <li key={itemIndex}>{renderMarkdownInline(item, onEvidenceClick)}</li>
            ))}
          </ol>,
        );
        continue;
      }

      if (/^\s*>\s?/.test(line)) {
        const quote: string[] = [];
        while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
          quote.push(lines[index].replace(/^\s*>\s?/, ""));
          index += 1;
        }
        built.push(
          <blockquote key={`quote-${index}`}>
            {renderMarkdownInline(quote.join(" "), onEvidenceClick)}
          </blockquote>,
        );
        continue;
      }

      const paragraph = [line.trim()];
      index += 1;
      while (
        index < lines.length &&
        lines[index].trim() &&
        !isBlockStart(lines[index], lines[index + 1] || "")
      ) {
        paragraph.push(lines[index].trim());
        index += 1;
      }
      built.push(
        <p key={`p-${index}`}>{renderMarkdownInline(paragraph.join(" "), onEvidenceClick)}</p>,
      );
    }

    return built;
  }, [source, onEvidenceClick]);

  return <div className="markdown-document">{blocks}</div>;
});

function HistoryDetailScreen({
  onVoiceLearned,
  record,
  onBack,
  onCopy,
  onExport,
  onDelete,
  onNotify,
  onPersist,
  llmProvider,
  llmModel,
  postMeetingAsrModel,
  backgroundTasks,
  onGenerateMinutes,
  onDiarizeMeeting,
}: {
  onVoiceLearned: () => void;
  record: MeetingRecord;
  onBack: () => void;
  onCopy: (value: string) => void;
  onExport: (format: "md" | "txt") => void;
  onDelete: () => Promise<boolean>;
  onNotify: (value: string) => void;
  /** 历史里改说话人名后落库（连带更新该说话人的全部发言） */
  onPersist: (record: MeetingRecord) => void;
  llmProvider?: string;
  llmModel?: string;
  postMeetingAsrModel?: string;
  backgroundTasks?: Record<string, BackgroundTaskInfo>;
  onGenerateMinutes: (recordId: string, recordTitle: string) => void;
  onDiarizeMeeting: (
    recordId: string,
    recordTitle: string,
    opts: DiarizeOptions,
  ) => void;
}) {
  const notesState = useMeetingNotes(record);
  const stats = meetingStats(record);
  const activeVersion =
    record.transcriptVersion === "offline" ? "offline" : "realtime";
  const selectedVersion = record.transcriptVersions?.[activeVersion];
  const cleanupMeta = selectedVersion?.cleanup;
  const isOnlineRecording = record.meetingMode === "online";
  const missingTracks = isOnlineRecording &&
    (!record.systemAudioPath || (Boolean(postMeetingAsrModel) && !record.micAudioPath));
  const audioFileName = record.audioPath
    ? record.audioPath.split(/[\\/]/).at(-1)
    : null;
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioError, setAudioError] = useState("");
  const [diarizeMsg, setDiarizeMsg] = useState("");
  const [reviewTab, setReviewTab] = useState<"suggestions" | "minutes" | "notes">(
    record.minutes ? "minutes" : "suggestions",
  );
  const [minutesMsg, setMinutesMsg] = useState("");

  const minutesTask = backgroundTasks?.[`minutes:${record.id}`];
  const diarizeTask = backgroundTasks?.[`diarize:${record.id}`];

  const isGeneratingMinutes = minutesTask?.status === "running";
  const isDiarizing = diarizeTask?.status === "running";
  const effectiveMinutesMsg =
    (minutesTask?.status === "running" ? minutesTask.message : "") || minutesMsg;
  const effectiveDiarizeMsg =
    (diarizeTask?.status === "running" ? diarizeTask.message : "") || diarizeMsg;
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(record.title);
  const [playbackActiveId, setPlaybackActiveId] = useState<string | null>(null);
  const playbackActiveIdRef = useRef<string | null>(null);
  const [playbackPlaying, setPlaybackPlaying] = useState(false);
  const [followPlayback, setFollowPlayback] = useState(true);
  const [seekRequest, setSeekRequest] = useState<{
    seconds: number;
    token: number;
  } | null>(null);
  const transcriptBodyRef = useRef<HTMLDivElement | null>(null);
  const transcriptLineRefs = useRef(new Map<string, HTMLElement>());
  const suggestionBodyRef = useRef<HTMLDivElement | null>(null);
  const suggestionBatchRefs = useRef(new Map<string, HTMLElement>());
  const [locatedTranscriptIds, setLocatedTranscriptIds] = useState<string[]>([]);
  const [locatedBatchId, setLocatedBatchId] = useState<string | null>(null);
  const [locatedApproximate, setLocatedApproximate] = useState(false);
  const [speakerProfileMenu, setSpeakerProfileMenu] = useState<{
    speakerId: string;
    x: number;
    y: number;
    openAbove: boolean;
  } | null>(null);

  // 说话人名的本地编辑态：seed 自 record.speakers，无则由转写的 speakerId 派生
  const [speakerNames, setSpeakerNames] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const sp of record.speakers || []) map[sp.id] = sp.name;
    for (const item of record.transcript) {
      if (item.speakerId && !(item.speakerId in map)) {
        map[item.speakerId] = item.speaker;
      }
    }
    return map;
  });
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(
    null,
  );
  const [editingTranscript, setEditingTranscript] = useState<{
    ids: string[];
    value: string;
    original: string;
  } | null>(null);
  // 逐段改派的浮动菜单（点某一行发言时打开）
  const [segmentMenu, setSegmentMenu] = useState<{
    ids: string[];
    speakerId: string | null;
    x: number;
    y: number;
    openAbove: boolean;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (audioUrl?.startsWith("blob:")) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  useEffect(() => {
    setReviewTab(record.minutes ? "minutes" : "suggestions");
    setMinutesMsg("");
  }, [
    record.id,
  ]);

  // 换会或离线分离回写后，同步名字表
  useEffect(() => {
    const map: Record<string, string> = {};
    for (const sp of record.speakers || []) map[sp.id] = sp.name;
    for (const item of record.transcript) {
      if (item.speakerId && !(item.speakerId in map)) {
        map[item.speakerId] = item.speaker;
      }
    }
    setSpeakerNames(map);
    setTitleDraft(record.title);
    setEditingTitle(false);
    setSpeakerProfileMenu(null);
    setEditing(null);
    setEditingTranscript(null);
    setSegmentMenu(null);
    setLocatedTranscriptIds([]);
    setLocatedBatchId(null);
    setLocatedApproximate(false);
    suggestionBatchRefs.current.clear();
    setDiarizeMsg("");
    setPlaybackActiveId(null);
    playbackActiveIdRef.current = null;
    setPlaybackPlaying(false);
    setFollowPlayback(true);
    setSeekRequest(null);
  }, [record.id, record.transcriptVersion]);

  function persistActiveVersion(
    updated: MeetingRecord,
    options: { transcriptEdited?: boolean } = {},
  ) {
    const kind = record.transcriptVersion === "offline" ? "offline" : "realtime";
    const existing = record.transcriptVersions;
    const currentVersion = existing?.[kind];
    const shouldKeepVersions = Boolean(existing || options.transcriptEdited);
    onPersist({
      ...updated,
      transcriptVersion: kind,
      transcriptVersions: shouldKeepVersions
        ? {
            ...(existing || {}),
            [kind]: {
              transcript: updated.transcript,
              speakers: updated.speakers || [],
              generatedAt: currentVersion?.generatedAt || Date.now(),
              editedAt: options.transcriptEdited
                ? Date.now()
                : currentVersion?.editedAt,
              cleanup: currentVersion?.cleanup,
            },
          }
        : undefined,
    });
  }

  function switchTranscriptVersion(kind: "realtime" | "offline") {
    const version = record.transcriptVersions?.[kind];
    if (!version || record.transcriptVersion === kind) return;
    onPersist({
      ...record,
      transcriptVersion: kind,
      transcript: version.transcript,
      speakers: version.speakers,
    });
    setDiarizeMsg(
      kind === "offline"
        ? "已切换到会后整理版本；改名和改派只影响这个版本。"
        : "已切换回实时转写版本；会后整理结果仍会保留。",
    );
  }

  /**
   * ⚠️ 标了 isMe 的说话人一律显示「我」，与会中一致。
   *    只看 speakers[].name 的话，自己的发言在历史里会显示成「说话人2」
   *    且不走 mine 配色 —— 同一场会在两个页面上敌我配色不一样，很误导。
   */
  const meSpeakerIds = useMemo(
    () => new Set((record.speakers || []).filter((s) => s.isMe).map((s) => s.id)),
    [record.speakers],
  );
  const displayTranscript = useMemo(
    () =>
      mergeConsecutiveTranscript(record.transcript, (item) => {
        const id = item.speakerId;
        if (id && speakerNames[id]) return `id:${id}`;
        return item.speakerId || `name:${item.speaker}`;
      }),
    [record.transcript, speakerNames],
  );
  const playbackCalibrationTranscript =
    record.transcriptVersions?.[
      activeVersion === "realtime" ? "offline" : "realtime"
    ]?.transcript;
  const playbackRanges = useMemo(
    () =>
      buildPlaybackRanges(
        record.transcript,
        record.startedAt,
        record.endedAt,
        record.status,
        record.audioSeconds,
        playbackCalibrationTranscript,
      ),
    [
      record.transcript,
      record.transcriptVersion,
      record.transcriptVersions,
      record.startedAt,
      record.endedAt,
      record.status,
      record.audioSeconds,
      playbackCalibrationTranscript,
    ],
  );
  const playbackRangeById = useMemo(
    () => new Map(playbackRanges.map((range) => [range.id, range])),
    [playbackRanges],
  );

  const locateSuggestionBatch = useCallback(
    (batch: SuggestionBatch) => {
      const location = findTranscriptIdsForContext(
        record.transcript,
        getSuggestionContext(batch),
        playbackRangeById,
      );
      if (!location.ids.length) return;
      setLocatedTranscriptIds(location.ids);
      setLocatedBatchId(batch.id);
      setLocatedApproximate(location.approximate);
      window.requestAnimationFrame(() => {
        const target =
          transcriptLineRefs.current.get(location.targetId || location.ids.at(-1) || "");
        target?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
    },
    [record.transcript, playbackRangeById],
  );

  // 真正点击"定位建议"时才做一次最近批次搜索；渲染路径只看 hasLocatableSuggestions
  const locateSuggestionFromTranscript = useCallback(
    (ids: string[]) => {
      const match = findNearestSuggestionBatchForTranscript(
        record.transcript,
        record.batches,
        ids,
        playbackRangeById,
      );
      if (!match) return;
      const contextSelection = findTranscriptIdsForContext(
        record.transcript,
        match.context,
        playbackRangeById,
      );
      setLocatedTranscriptIds(contextSelection.ids.length ? contextSelection.ids : ids);
      setLocatedBatchId(match.batch.id);
      setLocatedApproximate(match.approximate || contextSelection.approximate);
      setReviewTab("suggestions");
      window.requestAnimationFrame(() => {
        suggestionBatchRefs.current
          .get(match.batch.id)
          ?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
    },
    [record.transcript, record.batches, playbackRangeById],
  );

  // 只要有任何一批"有内容"的建议，任何已定稿行都能定位到最近的一批。
  // ⚠️ 绝不能在渲染每行时调用 findNearestSuggestionBatchForTranscript ——
  //    那是 O(行数 × 批次数) 的扫描；历史页长会议里一样会卡。
  const hasLocatableSuggestions = useMemo(
    () => record.batches.some((batch) => (batch.suggestions?.length || 0) > 0),
    [record.batches],
  );
  // 停顿分行是纯计算，提前对每条气泡算一次，渲染时不再重复调用
  const displayTranscriptLines = useMemo(
    () =>
      displayTranscript.map((item) => ({
        item,
        lines: groupSegmentsByPause(item.segments),
      })),
    [displayTranscript],
  );
  const speakerSegmentCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of record.transcript) {
      if (!item.speakerId) continue;
      counts[item.speakerId] = (counts[item.speakerId] || 0) + 1;
    }
    return counts;
  }, [record.transcript]);
  const activeSpeakerIds = useMemo(
    () =>
      Object.keys(speakerNames)
        .filter((id) => (speakerSegmentCounts[id] || 0) > 0)
        .sort(
          (a, b) =>
            (speakerSegmentCounts[b] || 0) - (speakerSegmentCounts[a] || 0),
        ),
    [speakerNames, speakerSegmentCounts],
  );
  // 批次 DOM 注册：稳定的回调身份，SuggestionBatchGroup 的 memo 才能生效
  const registerBatchNode = useCallback(
    (batchId: string, node: HTMLElement | null) => {
      if (node) suggestionBatchRefs.current.set(batchId, node);
      else suggestionBatchRefs.current.delete(batchId);
    },
    [],
  );

  const speakerTimingRanges = useMemo(
    () =>
      new Map(
        playbackRanges
          .filter((range) => range.endMs > range.startMs)
          .map((range) => [range.id, range]),
      ),
    [playbackRanges, record.audioSeconds],
  );
  const speakerDistribution = useMemo(
    () =>
      buildSpeakerDistribution(
        record.transcript,
        speakerTimingRanges,
        (item) => item.speakerId || `name:${item.speaker}`,
        nameOf,
        record.audioSeconds ? record.audioSeconds * 1000 : null,
      ),
    [record.transcript, record.audioSeconds, speakerTimingRanges, speakerNames, meSpeakerIds],
  );

  useEffect(() => {
    if (!playbackPlaying || !followPlayback || !playbackActiveId) return;
    const node = transcriptLineRefs.current.get(playbackActiveId);
    const container = transcriptBodyRef.current;
    if (!node || !container) return;
    const nodeRect = node.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const comfortablyVisible =
      nodeRect.top >= containerRect.top + 42 &&
      nodeRect.bottom <= containerRect.bottom - 42;
    if (comfortablyVisible) return;
    const targetTop =
      container.scrollTop +
      nodeRect.top -
      containerRect.top -
      container.clientHeight * 0.34;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [playbackActiveId, playbackPlaying, followPlayback]);

  function nameOf(item: TranscriptItem) {
    if (item.speakerId) {
      if (meSpeakerIds.has(item.speakerId)) return "我";
      if (speakerNames[item.speakerId]) return speakerNames[item.speakerId];
      if (item.speakerId === "other") return "对方";
    }
    // speakerId 存在时优先相信 ID；避免改派后残留的旧 speaker="我" 把
    // 已经改到对方的内容再次渲染成「我」。无 ID 的旧记录才回退显示名。
    return item.speaker;
  }

  /**
   * 会后逐段改派。
   *
   * ⚠️ 重命名是「这个说话人的全部发言」，改派是「这一小段」，两件事不能互相替代。
   *    分离再准也会有个别段落归错，而错的往往只是一大段里的一两句 ——
   *    没有逐段改派，用户只能眼睁睁看着错的留在档案里（真机反馈）。
   */
  function persistSpeakerChange(
    ids: string[],
    targetId: string,
    names: Record<string, string> = speakerNames,
  ) {
    const idSet = new Set(ids);
    const targetIsMe =
      targetId !== "other" &&
      (targetId === "me" || meSpeakerIds.has(targetId));
    const targetName = targetIsMe
      ? "我"
      : targetId === "other"
        ? "对方"
        : names[targetId] || targetId;
    const nextNames = { ...names, [targetId]: targetName };
    const meIds = new Set(
      (record.speakers || [])
        .filter((s) => s.isMe && s.id !== targetId)
        .map((s) => s.id),
    );
    if (targetIsMe) meIds.add(targetId);
    const updated: MeetingRecord = {
      ...record,
      transcript: record.transcript.map((item) =>
        idSet.has(item.id)
          ? {
              ...item,
              speakerId: targetId,
              speaker: targetName,
            }
          : item,
      ),
      speakers: Object.entries(nextNames).map(([id, n]) => ({
        id,
        name: n,
        isMe: meIds.has(id),
        mergedInto: null,
      })),
    };
    persistActiveVersion(updated);
  }

  function reassignSegments(ids: string[], targetId: string) {
    if (!ids.length) return;
    persistSpeakerChange(ids, targetId);
    setDiarizeMsg(
      `已把 ${ids.length} 段发言改派给「${
        targetId !== "other" &&
        (targetId === "me" || meSpeakerIds.has(targetId))
          ? "我"
          : targetId === "other"
            ? "对方"
            : speakerNames[targetId] || targetId
      }」。`,
    );
  }

  /** 这段其实是第三个人：新建一个只存在于本地的说话人 */
  function splitSegmentsToNewSpeaker(ids: string[]) {
    if (!ids.length) return;
    const newId = `local-${Date.now().toString(36)}`;
    const ordinal = Object.keys(speakerNames).length + 1;
    const name = `说话人${ordinal}`;
    const nextNames = { ...speakerNames, [newId]: name };
    setSpeakerNames(nextNames);
    persistSpeakerChange(ids, newId, nextNames);
    setDiarizeMsg(`已把这段拆给「${name}」，点名字可以改名。`);
  }

  /**
   * 气泡误标时优先归到已有「对方」；没有对方档案时创建 other，
   * 不要直接「新建说话人 N」（两人会最常见诉求是挪到对方）。
   */
  function reassignSegmentsToOther(ids: string[]) {
    if (!ids.length) return;
    const preferred = preferredOtherSpeakerId(
      Object.keys(speakerNames),
      speakerNames,
      meSpeakerIds,
      segmentMenu?.speakerId || null,
    );
    if (preferred) {
      reassignSegments(ids, preferred);
      return;
    }
    const nextNames = { ...speakerNames, other: speakerNames.other || "对方" };
    setSpeakerNames(nextNames);
    persistSpeakerChange(ids, "other", nextNames);
    setDiarizeMsg(`已把 ${ids.length} 段发言改派给「对方」。`);
  }

  function commitTranscriptCorrection() {
    if (!editingTranscript) return;
    const text = editingTranscript.value.trim();
    if (!text) {
      setDiarizeMsg("转写正文不能为空；如需删除整段，请先取消编辑。");
      return;
    }
    if (text === editingTranscript.original.trim()) {
      setEditingTranscript(null);
      return;
    }
    const updatedTranscript = replaceTranscriptLineText(
      record.transcript,
      editingTranscript.ids,
      text,
    );
    persistActiveVersion(
      { ...record, transcript: updatedTranscript },
      { transcriptEdited: true },
    );
    setEditingTranscript(null);
    setSegmentMenu(null);
    setDiarizeMsg(
      `已修正当前${
        activeVersion === "offline" ? "会后整理" : "实时转写"
      }版本正文；另一版本不受影响。`,
    );
    if (
      record.minutes?.content &&
      record.minutes.sourceVersion === activeVersion
    ) {
      setMinutesMsg("转写正文已更新，现有纪要基于旧内容，请重新生成。");
    }
  }

  function commitTitleRename() {
    const title = titleDraft.trim();
    setEditingTitle(false);
    if (!title) {
      setTitleDraft(record.title);
      return;
    }
    if (title === record.title) return;
    persistActiveVersion({ ...record, title });
    setDiarizeMsg(`会议已改名为「${title}」。`);
  }

  function reassignSpeakerAll(
    sourceId: string,
    targetId: string,
    createTargetName?: string,
  ) {
    if (sourceId === targetId) return;
    const ids = record.transcript
      .filter((item) => item.speakerId === sourceId)
      .map((item) => item.id);
    if (!ids.length) return;
    const sourceName = meSpeakerIds.has(sourceId)
      ? "我"
      : speakerNames[sourceId] || sourceId;
    const targetIsMe =
      targetId !== "other" &&
      (targetId === "me" || meSpeakerIds.has(targetId));
    const targetName = targetIsMe
      ? "我"
      : createTargetName || (targetId === "other" ? "对方" : speakerNames[targetId] || targetId);
    const nextNames: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(speakerNames).filter(([id]) => id !== sourceId),
      ),
    };
    nextNames[targetId] = targetName;
    const meIds = new Set(
      (record.speakers || [])
        .filter(
          (speaker) =>
            speaker.isMe && speaker.id !== sourceId && speaker.id !== targetId,
        )
        .map((speaker) => speaker.id),
    );
    if (targetIsMe) meIds.add(targetId);
    const updated: MeetingRecord = {
      ...record,
      transcript: record.transcript.map((item) =>
        item.speakerId === sourceId
          ? {
              ...item,
              speakerId: targetId,
              speaker: targetName,
            }
          : item,
      ),
      speakers: Object.entries(nextNames).map(([id, name]) => ({
        id,
        name,
        isMe: meIds.has(id),
        mergedInto: null,
      })),
    };
    setSpeakerNames(nextNames);
    persistActiveVersion(updated);
    setDiarizeMsg(
      `已将「${sourceName}」的 ${ids.length} 段发言全部归到「${targetName}」。`,
    );
    setSpeakerProfileMenu(null);
    setEditing(null);
  }

  function commitRename() {
    if (!editing) return;
    const name = editing.value.trim();
    if (!name) {
      setEditing(null);
      setSpeakerProfileMenu(null);
      return;
    }
    const nextNames = { ...speakerNames, [editing.id]: name };
    setSpeakerNames(nextNames);
    // 组装更新后的 record：说话人的全部发言同步改名 + speakers 表更新
    const meIds = new Set((record.speakers || []).filter((s) => s.isMe).map((s) => s.id));
    const updated: MeetingRecord = {
      ...record,
      transcript: record.transcript.map((item) =>
        item.speakerId === editing.id ? { ...item, speaker: name } : item,
      ),
      speakers: Object.entries(nextNames).map(([id, n]) => ({
        id,
        name: n,
        isMe: meIds.has(id),
        mergedInto: null,
      })),
    };
    persistActiveVersion(updated);
    setEditing(null);
    setSpeakerProfileMenu(null);
  }

  function handlePlaybackTime(seconds: number) {
    const active =
      seconds < 0
        ? null
        : playbackRangeAt(
              playbackRanges,
              seconds * 1000,
              playbackActiveIdRef.current,
            )?.id ?? null;
    if (active === playbackActiveIdRef.current) return;
    playbackActiveIdRef.current = active;
    setPlaybackActiveId(active);
  }

  async function loadAudio() {
    if (!window.meetingCopilot) {
      setAudioUrl(createDemoMeetingAudioUrl());
      setAudioError("");
      return true;
    }
    const result = await window.meetingCopilot.loadMeetingAudio(record.id);
    if (result.ok && result.audioUrl) {
      setAudioUrl(result.audioUrl);
      setAudioError("");
      return true;
    }
    setAudioError(result.message || "无法读取录音");
    return false;
  }

  const [learningVoice, setLearningVoice] = useState(false);
  const [learnedClips, setLearnedClips] = useState<string[]>([]);
  const voiceItems = useMemo(() => new Map(record.transcript.map(item => [item.id, item])), [record.transcript]);
  function voiceClip(ids: string[]) {
    if (!record.audioPath || record.meetingMode === "online" || !window.meetingCopilot) return;
    // Never splice separate utterances or trust estimated legacy playback times.
    return ids.map(id => voiceItems.get(id)).filter((t): t is MeetingRecord["transcript"][number] =>
      !!t && t.audioStartMs != null &&
      t.audioEndMs != null && t.audioEndMs - t.audioStartMs >= 3000)
      .sort((a,b) => (b.audioEndMs! - b.audioStartMs!) - (a.audioEndMs! - a.audioStartMs!))[0];
  }
  async function learnVoice(item: MeetingRecord["transcript"][number]) {
    const startMs = item.audioStartMs!;
    const endMs = Math.min(item.audioEndMs!, startMs + 15000);
    if (!window.confirm(`确认这段只有你在说话？
「${item.text.slice(0, 70)}」
将截取开头 ${((endMs-startMs)/1000).toFixed(1)} 秒保存在本机，并启用线下声纹识别。可在设置 → 收音与声纹撤回最近一段。`)) return;
    setLearningVoice(true);
    try {
      await window.meetingCopilot!.enrollVoiceprint({ append: true, clip: { meetingId: record.id, startMs, endMs } });
      onVoiceLearned();
      setLearnedClips(prev => [...prev, item.id]);
      onNotify("已记住你的声音，下次线下会议会自动识别");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "学习失败，请换一段清晰的原话");
    } finally { setLearningVoice(false); }
  }

  async function jumpToTranscriptLine(ids: string[]) {
    const ranges = ids
      .map((id) => playbackRangeById.get(id))
      .filter((range): range is PlaybackRange => Boolean(range));
    if (!ranges.length) return;
    const first = ranges.reduce((best, range) =>
      range.startMs < best.startMs ? range : best,
    );
    setFollowPlayback(true);
    // 这里会故意提前 1.5 秒开始播放上下文；在 onSeeked/onTimeUpdate 回报
    // 真正的录音位置前，不要先把目标行标成 active，否则上一句声音还在播时
    // 下一句已经高亮，用户会把预播放误认为时间轴偏移。
    playbackActiveIdRef.current = null;
    setPlaybackActiveId(null);
    setSeekRequest({
      // 听归属时需要一点上下文；留 1.5 秒但不越过录音起点。
      seconds: Math.max(0, first.startMs / 1000 - 1.5),
      token: Date.now(),
    });
    if (!audioUrl) await loadAudio();
  }

  function resumePlaybackFollow() {
    setFollowPlayback(true);
    const active = playbackActiveIdRef.current;
    if (!active) return;
    const node = transcriptLineRefs.current.get(active);
    node?.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  async function runOfflineDiarize() {
    // 离线分离统一走后台任务（MainApp.runDiarizeMeeting）：
    // 任务状态、质量摘要与完成提示都汇聚在背景任务里
    onDiarizeMeeting(record.id, record.title, {
      meThreshold: 0.65,
      clusterThreshold: 0.6,
      provider: llmProvider,
      model: llmModel,
      asrModel: postMeetingAsrModel,
      cleanTranscript: true,
    });
  }

  async function generateMinutes() {
    try { await meetingNotes.flush(record.id); }
    catch { setMinutesMsg("笔记保存失败，请重试后再生成纪要"); return; }
    setReviewTab("minutes");
    onGenerateMinutes(record.id, record.title);
  }

  const minutesSourceEditedAt = record.minutes
    ? record.transcriptVersions?.[record.minutes.sourceVersion]?.editedAt || 0
    : 0;
  const minutesStale = Boolean(
    record.minutes?.content &&
      (minutesSourceEditedAt > record.minutes.generatedAt || notesState.dirty ||
        notesState.notesUpdatedAt !== (record.minutes.notesUpdatedAt || 0)),
  );

  return (
    <div className="page history-detail-page">
      <header className="history-detail-header">
        <div className="history-detail-nav">
          <button className="text-button history-back" onClick={onBack}>
            <ArrowLeft size={15} /> 返回会议历史
          </button>
          <span
            className={`record-status large ${
              record.status === "active" ? "active" : ""
            } ${record.status === "interrupted" ? "interrupted" : ""}`}
          >
            {record.status === "active"
              ? "记录中"
              : record.status === "interrupted"
                ? "异常中断"
                : "已结束"}
          </span>
        </div>

        <div className="history-detail-mainline">
          <div className="history-heading-block">
            <div className="eyebrow">
              会议档案 · 本机保存
              {` · ${SCENE_META[record.scene || "general"].label}`}
              {(() => {
                const effectiveTone =
                  record.responseTone || record.runtimeConfig?.responseTone;
                return effectiveTone
                  ? ` · ${RESPONSE_TONE_META[effectiveTone]?.short || effectiveTone}`
                  : "";
              })()}
              {record.projectName ? ` · ${record.projectName}` : ""}
            </div>
            <div className="history-title-row">
              {editingTitle ? (
                <form
                  className="history-title-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    commitTitleRename();
                  }}
                >
                  <input
                    autoFocus
                    value={titleDraft}
                    maxLength={80}
                    aria-label="会议名称"
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onBlur={commitTitleRename}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        setTitleDraft(record.title);
                        setEditingTitle(false);
                      }
                    }}
                  />
                </form>
              ) : (
                <>
                  <h1>{record.title}</h1>
                  <button
                    className="icon-button history-title-edit"
                    onClick={() => setEditingTitle(true)}
                    title="修改会议名称"
                    aria-label="修改会议名称"
                  >
                    <Pencil size={15} />
                  </button>
                </>
              )}
            </div>
            <p className="history-date-line">
              {formatRecordDate(record.startedAt)} · {formatDuration(record)}
            </p>
          </div>

          <div className="detail-actions">
            <button
              className="button primary"
              onClick={() => void runOfflineDiarize()}
              disabled={
                isDiarizing ||
                record.status === "active" ||
                !record.audioPath ||
                missingTracks
              }
              title={
                !record.audioPath
                  ? "无录音不可用"
                  : missingTracks
                    ? "线上录音缺少独立音轨"
                    : postMeetingAsrModel
                      ? "使用设置中的会后模型从录音重新识别"
                      : isOnlineRecording
                        ? "只对系统回环音轨分离远端说话人，麦克风固定为我"
                        : "基于本场录音分离说话人，并整理明显错词、断句和口语重复"
              }
            >
              <Split size={15} />
              {isDiarizing
                ? "会后处理中…"
                : postMeetingAsrModel
                  ? "重新转写录音"
                  : isOnlineRecording ? "分离远端说话人" : "会后整理转写"}
            </button>
            <div className="export-actions">
              <button className="button secondary" onClick={() => onExport("md")}>
                <Download size={15} /> 导出 Markdown
              </button>
              <button className="button secondary" onClick={() => onExport("txt")}>
                TXT
              </button>
            </div>
            <button
              className="button danger"
              onClick={() => void onDelete()}
              title="永久删除会议记录及其本地录音"
            >
              <Trash2 size={15} /> 删除
            </button>
          </div>
        </div>

        <div className="history-context-row">
          {record.audioPath && (
            <div className="history-context-item recording-context">
              <Headphones size={14} />
              <span>
                录音
                {record.audioSeconds
                  ? ` · ${Math.floor(record.audioSeconds / 60)}:${String(
                      Math.round(record.audioSeconds % 60),
                    ).padStart(2, "0")}`
                  : ""}
              </span>
              <small title={record.audioPath}>{audioFileName}</small>
              {record.meetingMode === "online" && (
                <small>
                  {record.micAudioPath && record.systemAudioPath
                    ? "线上三音轨"
                    : "线上仅混音，无法安全会后分离"}
                </small>
              )}
              {audioUrl ? (
                <BoostedMeetingAudio
                  src={audioUrl}
                  seekRequest={seekRequest}
                  onTimeChange={handlePlaybackTime}
                  onPlayingChange={setPlaybackPlaying}
                />
              ) : (
                <button
                  className="text-button context-action"
                  onClick={() => void loadAudio()}
                >
                  <Play size={12} /> 播放
                </button>
              )}
            </div>
          )}
          <div className="history-context-meta">
            {record.hotwords && (
              <div className="history-context-item">
                <span>热词</span>
                <small>
                  {record.hotwords.status === "loaded"
                    ? `已加载 ${record.hotwords.count} 个`
                    : record.hotwords.status === "empty"
                      ? "未配置"
                      : record.hotwords.status === "unsupported"
                        ? `当前服务不支持（${record.hotwords.count} 个）`
                        : record.hotwords.status === "pending"
                          ? "同步中"
                          : `已降级${record.hotwords.count ? `（${record.hotwords.count} 个）` : ""}`}
                  {getHotwordReasonLabel(record.hotwords.reason)
                    ? ` · ${getHotwordReasonLabel(record.hotwords.reason)}`
                    : ""}
                </small>
              </div>
            )}
            {record.lastError && (
              <div className="history-context-item history-error-context">
                <span>最近错误</span>
                <small title={record.lastError.message}>
                  {record.lastError.stage} · {record.lastError.message}
                </small>
              </div>
            )}
            <div className="history-context-item knowledge-context">
              <BookOpen size={14} />
              <span>知识范围</span>
              <small>
                {record.documents && record.documents.length > 0
                  ? record.documents.map((doc) => doc.name).join("、")
                  : "未使用知识文档，建议均为经验判断"}
              </small>
            </div>
            {audioError && <span className="warn-text">{audioError}</span>}
          </div>
        </div>

        {(effectiveDiarizeMsg || effectiveMinutesMsg) && (
          <div className="history-operation-note">
            {effectiveDiarizeMsg || effectiveMinutesMsg}
          </div>
        )}

        <div className="record-summary-strip">
          <div>
            <strong>{stats.transcript}</strong>
            <span>段发言</span>
          </div>
          <SpeakerDistributionPopover
            count={stats.speakers}
            distribution={speakerDistribution}
          />
          <div>
            <strong>{record.batches.length}</strong>
            <span>批建议</span>
          </div>
          <div>
            <strong>{stats.suggestions}</strong>
            <span>条话术</span>
          </div>
        </div>
      </header>

      <div className="history-review-grid">
        <section className="history-record-panel">
          <header>
            <div>
              <span className="channel-dot cyan" />
              <strong>完整转写</strong>
            </div>
            <div className="history-panel-actions">
              <div
                className="transcript-version-switch"
                aria-label="转写版本"
              >
                <button
                  className={activeVersion === "realtime" ? "active" : ""}
                  onClick={() => switchTranscriptVersion("realtime")}
                  disabled={!record.transcriptVersions?.realtime}
                >
                  实时转写
                </button>
                {record.transcriptVersions?.offline && (
                  <button
                    className={activeVersion === "offline" ? "active" : ""}
                    onClick={() => switchTranscriptVersion("offline")}
                  >
                    {record.transcriptVersions.offline.asrModel ? "会后转写" : "会后整理"}
                  </button>
                )}
              </div>
              {selectedVersion?.asrModel && <span>{selectedVersion.asrModel}</span>}
              {record.transcriptVersions?.[activeVersion]?.editedAt && (
                <span className="transcript-edited-status">
                  <Check size={11} /> 正文已校对
                </span>
              )}
              {cleanupMeta && (
                <span
                  className={
                    cleanupMeta.status === "failed"
                      ? "warn-text"
                      : "transcript-edited-status"
                  }
                  title={cleanupMeta.reason || undefined}
                >
                  {cleanupMeta.status === "ok"
                    ? `会后整理 ${cleanupMeta.changed} 段${
                        cleanupMeta.fallbackChunks.length
                          ? `，${cleanupMeta.fallbackChunks.length} 个分块保留原文`
                          : ""
                      }`
                    : cleanupMeta.status === "failed"
                      ? "会后整理失败，保留原文"
                      : "未执行会后整理"}
                </span>
              )}
              {audioUrl && playbackPlaying ? (
                followPlayback ? (
                  <span className="playback-follow-status">
                    <Radio size={11} /> 正在跟随
                  </span>
                ) : (
                  <button
                    className="text-button playback-follow-button"
                    onClick={resumePlaybackFollow}
                  >
                    <Radio size={11} /> 恢复跟随
                  </button>
                )
              ) : (
                <span>按会议时间排列</span>
              )}
              {locatedBatchId && locatedApproximate && (
                <span className="location-approximate">近似定位</span>
              )}
            </div>
          </header>
          <div
            className="history-record-body"
            ref={transcriptBodyRef}
            onWheel={() => {
              if (playbackPlaying) setFollowPlayback(false);
            }}
            onTouchStart={() => {
              if (playbackPlaying) setFollowPlayback(false);
            }}
          >
            {record.transcript.length === 0 ? (
              <EmptyState
                icon={Volume2}
                title="没有保存到转写"
                detail="会议可能在产生第一段最终结果前结束。"
              />
            ) : (
              displayTranscriptLines.map(({ item, lines }) => {
                const shown = nameOf(item);
                const mine = shown === "我";
                return (
                  <article
                    className={`utterance ${mine ? "mine" : ""}`}
                    key={item.segmentIds.join("-") || item.id}
                    style={
                      {
                        "--speaker-color": speakerColor(
                          item.speakerId || `name:${item.speaker}`,
                          mine,
                        ),
                      } as React.CSSProperties
                    }
                    >
                      <div className="utterance-meta">
                      {item.speakerId ? (
                        <button
                          className="speaker-name actionable"
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            setSegmentMenu(null);
                            setEditing(null);
                            const pos = placeFixedMenu(rect, {
                              width: 260,
                              estimatedHeight: 280,
                            });
                            setSpeakerProfileMenu({
                              speakerId: item.speakerId!,
                              x: pos.x,
                              y: pos.y,
                              openAbove: pos.openAbove,
                            });
                          }}
                          title="点击：调整这位说话人（全部发言）"
                        >
                          {shown}
                          <ChevronDown size={12} />
                        </button>
                      ) : (
                        <span className="speaker-name">{shown}</span>
                      )}
                      <time>{formatTime(item.at)}</time>
                    </div>
                    <div className="utterance-body">
                      {lines.map((line) => {
                        const lineIsPlaying =
                          playbackActiveId != null &&
                          line.ids.includes(playbackActiveId);
                        const lineIsLocated = line.ids.some((id) =>
                          locatedTranscriptIds.includes(id),
                        );
                        const clip = voiceClip(line.ids);
                        const lineHasApproximateTime = line.ids.some(
                          (id) => playbackRangeById.get(id)?.approximate,
                        );
                        const hasRelatedSuggestion = hasLocatableSuggestions;
                        return (
                          <div
                            className={`utterance-line-row ${
                              record.audioPath ? "has-playback" : "no-playback"
                            } ${
                              lineIsPlaying ? "is-playing" : ""
                            } ${
                              lineIsLocated ? "is-located" : ""
                            } ${
                              editingTranscript?.ids[0] === line.id
                                ? "is-editing"
                                : ""
                            }`}
                            key={line.id}
                            ref={(node) => {
                              for (const id of line.ids) {
                                if (node) transcriptLineRefs.current.set(id, node);
                                else transcriptLineRefs.current.delete(id);
                              }
                            }}
                          >
                            {record.audioPath && (
                              <button
                                className="playback-jump-button"
                                aria-label={`从这里播放${
                                  lineHasApproximateTime ? "（旧记录，时间为近似值）" : ""
                                }`}
                                title={`从这里播放${
                                  lineHasApproximateTime ? "（旧记录约提前 3 秒校准）" : ""
                                }`}
                                onClick={() => void jumpToTranscriptLine(line.ids)}
                              >
                                <Play size={11} />
                              </button>
                            )}
                            {editingTranscript?.ids[0] === line.id ? (
                              <form
                                className="transcript-correction-form"
                                onSubmit={(event) => {
                                  event.preventDefault();
                                  commitTranscriptCorrection();
                                }}
                              >
                                <textarea
                                  autoFocus
                                  aria-label="修正转写正文"
                                  value={editingTranscript.value}
                                  rows={Math.min(
                                    6,
                                    Math.max(
                                      2,
                                      Math.ceil(editingTranscript.value.length / 42),
                                    ),
                                  )}
                                  onChange={(event) =>
                                    setEditingTranscript({
                                      ...editingTranscript,
                                      value: event.target.value,
                                    })
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key === "Escape") {
                                      event.preventDefault();
                                      setEditingTranscript(null);
                                    }
                                    if (
                                      event.key === "Enter" &&
                                      !event.shiftKey &&
                                      !event.nativeEvent.isComposing
                                    ) {
                                      event.preventDefault();
                                      commitTranscriptCorrection();
                                    }
                                  }}
                                />
                                <div className="transcript-correction-actions">
                                  <span>Enter 保存 · Shift+Enter 换行</span>
                                  <button
                                    className="icon-button"
                                    type="button"
                                    title="取消"
                                    aria-label="取消正文修改"
                                    onClick={() => setEditingTranscript(null)}
                                  >
                                    <X size={13} />
                                  </button>
                                  <button
                                    className="icon-button save"
                                    type="submit"
                                    title="保存"
                                    aria-label="保存正文修改"
                                  >
                                    <Check size={13} />
                                  </button>
                                </div>
                              </form>
                            ) : (
                              <>
                                <p
                                  className="utterance-text actionable-line"
                                  title="点击：只改这一段的归属；右侧铅笔修正正文"
                                  onClick={(event) => {
                                    const rect = (
                                      event.currentTarget as HTMLElement
                                    ).getBoundingClientRect();
                                    setSpeakerProfileMenu(null);
                                    const pos = placeFixedMenu(rect, {
                                      width: 240,
                                      estimatedHeight: 220,
                                    });
                                    setSegmentMenu({
                                      ids: line.ids,
                                      speakerId: item.speakerId ?? null,
                                      x: pos.x,
                                      y: pos.y,
                                      openAbove: pos.openAbove,
                                    });
                                  }}
                                >
                                  {line.text}
                                </p>
                                <button
                                  className="locate-suggestion-line-button"
                                  type="button"
                                  disabled={!hasRelatedSuggestion}
                                  title={
                                    hasRelatedSuggestion
                                      ? "定位相关话术"
                                      : "这段转写没有关联话术建议"
                                  }
                                  aria-label={
                                    hasRelatedSuggestion
                                      ? "定位相关话术"
                                      : "没有关联话术建议"
                                  }
                                  onClick={() =>
                                    locateSuggestionFromTranscript(line.ids)
                                  }
                                >
                                  <MessageSquareText size={12} />
                                </button>
                                <button
                                  className="transcript-edit-button"
                                  type="button"
                                  title="修正这段转写正文"
                                  aria-label="修正这段转写正文"
                                  onClick={() => {
                                    setSegmentMenu(null);
                                    setEditingTranscript({
                                      ids: line.ids,
                                      value: line.text,
                                      original: line.text,
                                    });
                                  }}
                                >
                                  <Pencil size={12} />
                                </button>
                                {clip && !lineHasApproximateTime && (
                                  <button className="learn-voice" disabled={learningVoice || learnedClips.includes(clip.id)}
                                    title="把这段原话作为我的本机声纹样本" onClick={() => void learnVoice(clip)}>
                                    {learnedClips.includes(clip.id) ? "已学习" : "这是我"}
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>

        <section className="history-record-panel suggestion-history-panel">
          <header>
            <div className="review-tabs" role="tablist">
              <button
                className={reviewTab === "suggestions" ? "active" : ""}
                onClick={() => setReviewTab("suggestions")}
                role="tab"
                aria-selected={reviewTab === "suggestions"}
              >
                话术记录
              </button>
              <button
                className={reviewTab === "minutes" ? "active" : ""}
                onClick={() => setReviewTab("minutes")}
                role="tab"
                aria-selected={reviewTab === "minutes"}
              >
                会议纪要
              </button>
              <button
                className={reviewTab === "notes" ? "active" : ""}
                onClick={() => setReviewTab("notes")}
                role="tab"
                aria-selected={reviewTab === "notes"}
              >
                会议笔记
              </button>
            </div>
            {reviewTab === "suggestions" ? (
              <span>生成依据可回溯</span>
            ) : reviewTab === "minutes" ? (
              <div className="minutes-actions">
                {record.minutes?.content && (
                  <button
                    className="text-button"
                    onClick={() => onCopy(stripMinutesEvidenceMarkers(record.minutes!.content))}
                  >
                    <Copy size={12} /> 复制
                  </button>
                )}
                <button
                  className="button primary small"
                  disabled={isGeneratingMinutes}
                  onClick={() => void generateMinutes()}
                >
                  {isGeneratingMinutes ? (
                    <>
                      <Loader2 size={13} className="spin" /> 生成中…
                    </>
                  ) : record.minutes?.content ? (
                    "重新生成"
                  ) : (
                    "生成纪要"
                  )}
                </button>
              </div>
            ) : (
              <span>随手记录 · 自动保存</span>
            )}
          </header>
          <div
            className="history-record-body suggestion-history-body"
            ref={suggestionBodyRef}
          >
            {reviewTab === "suggestions" ? (
              record.batches.length === 0 ? (
                <EmptyState
                  icon={Sparkles}
                  title="这场会议没有建议"
                  detail="转写仍已保留，可继续用于会后整理。"
                />
              ) : (
                record.batches.map((batch, index) => (
                  <SuggestionBatchGroup
                    key={batch.id}
                    batch={batch}
                    isLatest={index === 0}
                    latestLabel="最后一轮"
                    onCopy={onCopy}
                    onLocateTranscript={locateSuggestionBatch}
                    canLocateTranscript={record.transcript.length > 0}
                    isLocated={locatedBatchId === batch.id}
                    batchRef={registerBatchNode}
                  />
                ))
              )
            ) : reviewTab === "notes" ? (
              <MeetingNotesEditor key={record.id} record={record} />
            ) : record.minutes?.content ? (
              <article className="minutes-document">
                {minutesStale && (
                  <div className="minutes-stale-note">
                    <ShieldAlert size={14} />
                    <span>转写或会议笔记后来有修改，这份纪要可能已过期，请重新生成。</span>
                  </div>
                )}
                <div className="minutes-source">
                  <FileText size={14} />
                  <span>
                    基于
                    {record.minutes.sourceVersion === "offline"
                      ? "会后整理"
                      : "实时转写"}
                    生成 · {formatRecordDate(record.minutes.generatedAt)}
                  </span>
                </div>
                <MarkdownDocument
                  source={record.minutes.content}
                  onEvidenceClick={(transcriptId) => {
                    void jumpToTranscriptLine([transcriptId]);
                  }}
                />
              </article>
            ) : (
              <EmptyState
                icon={FileText}
                title={isGeneratingMinutes ? "正在生成会议纪要" : "还没有会议纪要"}
                detail={
                  effectiveMinutesMsg ||
                  `将基于当前的${
                    activeVersion === "offline" ? "会后整理" : "实时转写"
                  }，整理结论、待办、约束与风险。`
                }
              />
            )}
          </div>
        </section>
      </div>

      {segmentMenu && (() => {
        const targets = Object.entries(speakerNames).filter(
          ([id]) => id !== segmentMenu.speakerId,
        );
        const hasOtherTarget = targets.some(
          ([id, name]) =>
            id === "other" || name === "对方" || !meSpeakerIds.has(id),
        );
        return (
          <>
            <div className="menu-backdrop" onClick={() => setSegmentMenu(null)} />
            <div
              className="speaker-menu"
              style={fixedMenuStyle(segmentMenu)}
            >
              <div className="menu-label">只改这一段的归属</div>
              {targets.map(([id, name]) => (
                <button
                  key={`reassign-${id}`}
                  onClick={() => {
                    reassignSegments(segmentMenu.ids, id);
                    setSegmentMenu(null);
                  }}
                >
                  {meSpeakerIds.has(id) ? "我" : name}
                </button>
              ))}
              {!hasOtherTarget && (
                <button
                  onClick={() => {
                    reassignSegmentsToOther(segmentMenu.ids);
                    setSegmentMenu(null);
                  }}
                >
                  对方
                </button>
              )}
              <div className="menu-divider" />
              <button
                onClick={() => {
                  splitSegmentsToNewSpeaker(segmentMenu.ids);
                  setSegmentMenu(null);
                }}
              >
                <Split size={13} /> 新建说话人（第三人）
              </button>
            </div>
          </>
        );
      })()}
      {speakerProfileMenu && (
        <>
          <div
            className="menu-backdrop"
            onClick={() => {
              setSpeakerProfileMenu(null);
              setEditing(null);
            }}
          />
          <div
            className="speaker-menu history-speaker-menu"
            style={fixedMenuStyle(speakerProfileMenu)}
          >
            {editing?.id === speakerProfileMenu.speakerId ? (
              <form
                className="rename-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  commitRename();
                }}
              >
                <input
                  autoFocus
                  aria-label="说话人名称"
                  value={editing.value}
                  onChange={(event) =>
                    setEditing({ ...editing, value: event.target.value })
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setEditing(null);
                      setSpeakerProfileMenu(null);
                    }
                  }}
                />
                <button className="button primary tiny" type="submit">
                  保存
                </button>
              </form>
            ) : (
              <>
                <div className="menu-label">调整这位说话人的全部发言</div>
                <button
                  onClick={() =>
                    setEditing({
                      id: speakerProfileMenu.speakerId,
                      value:
                        speakerNames[speakerProfileMenu.speakerId] ||
                        speakerProfileMenu.speakerId,
                    })
                  }
                >
                  <Pencil size={13} /> 修改说话人名称
                </button>
                <div className="menu-divider" />
                <div className="menu-label">
                  将该说话人的全部发言改派给
                </div>
                {activeSpeakerIds
                  .filter((id) => id !== speakerProfileMenu.speakerId)
                  .map((id) => (
                    <button
                      key={`merge-speaker-${id}`}
                      onClick={() =>
                        reassignSpeakerAll(speakerProfileMenu.speakerId, id)
                      }
                    >
                      <span>{meSpeakerIds.has(id) ? "我" : speakerNames[id]}</span>
                      <small>{speakerSegmentCounts[id] || 0} 段</small>
                    </button>
                  ))}
                {activeSpeakerIds.length <= 1 && (
                  <button
                    onClick={() =>
                      reassignSpeakerAll(
                        speakerProfileMenu.speakerId,
                        "other",
                        "对方",
                      )
                    }
                  >
                    全部改派给「对方」
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function formatBytes(size: number) {
  if (!size) return "—";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 专有名词维护面板。
 * scope=general → 通用词库；scope=projectId → 项目词库。
 * 始终可编辑；是否被当前 ASR 读取由设置页提示，不在此拦截。
 */
function GlossaryPanel({
  scope,
  title,
  description,
  onNotify,
  onTermsChanged,
}: {
  scope: "general" | string;
  title: string;
  description: string;
  onNotify: (value: string) => void;
  onTermsChanged?: () => void;
}) {
  const bridge = window.meetingCopilot;
  const [terms, setTerms] = useState<GlossaryTerm[]>([]);
  const [draft, setDraft] = useState("");
  const [weight, setWeight] = useState(4);
  const [busy, setBusy] = useState(false);
  const [termSearch, setTermSearch] = useState("");
  const isGeneral = scope === "general";

  const reload = useCallback(async () => {
    if (!bridge?.listGlossaryTerms) {
      setTerms([]);
      return;
    }
    try {
      const list = await bridge.listGlossaryTerms(
        isGeneral ? "general" : scope,
      );
      setTerms(list);
    } catch {
      setTerms([]);
    }
  }, [bridge, isGeneral, scope]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function addTerm() {
    const term = draft.trim();
    if (!term || !bridge?.saveGlossaryTerm) return;
    setBusy(true);
    try {
      await bridge.saveGlossaryTerm({
        term,
        weight,
        projectId: isGeneral ? null : scope,
      });
      setDraft("");
      await reload();
      onTermsChanged?.();
      onNotify(`已添加专有名词「${term}」`);
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "添加失败");
    } finally {
      setBusy(false);
    }
  }

  async function removeTerm(item: GlossaryTerm) {
    if (!bridge?.deleteGlossaryTerm) return;
    await bridge.deleteGlossaryTerm(item.id);
    await reload();
    onTermsChanged?.();
    onNotify(`已删除「${item.term}」`);
  }

  const filteredTerms = terms.filter((t) => {
    if (!termSearch.trim()) return true;
    return t.term.toLowerCase().includes(termSearch.trim().toLowerCase());
  });

  return (
    <div className="glossary-detail-card">
      <div className="glossary-card-header">
        <div className="glossary-title-area">
          <div className="glossary-title-row">
            <h2>{title}</h2>
            <span className="meta-badge">共 {terms.length} 个专词</span>
          </div>
          <p className="glossary-desc-text">{description}</p>
        </div>
      </div>

      <div className="glossary-body-section">
        {/* 添加专有名词录入卡片 */}
        <div className="glossary-add-bar">
          <div className="glossary-input-wrap">
            <input
              value={draft}
              placeholder="输入专有名词 / 黑话 / 缩写，例如：智造云、CAM++、SaaS网关"
              maxLength={20}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void addTerm();
              }}
              disabled={!bridge || busy}
            />
          </div>
          <div className="glossary-weight-picker">
            <span>权重</span>
            <select
              value={weight}
              onChange={(event) => setWeight(Number(event.target.value) || 4)}
              disabled={!bridge || busy}
              title="权重越高，实时语音识别时越优先偏向匹配此词"
            >
              <option value={5}>5 (最高)</option>
              <option value={4}>4 (推荐)</option>
              <option value={3}>3 (普通)</option>
              <option value={2}>2 (较低)</option>
              <option value={1}>1 (最低)</option>
            </select>
          </div>
          <button
            className="button primary small"
            onClick={() => void addTerm()}
            disabled={!bridge || busy || !draft.trim()}
          >
            <Plus size={14} /> 添加专词
          </button>
        </div>

        {/* 专有名词过滤与列表区域 */}
        <div className="glossary-terms-container">
          {terms.length > 6 && (
            <div className="glossary-search-filter">
              <Search size={14} />
              <input
                placeholder="搜索当前列表中的专有名词..."
                value={termSearch}
                onChange={(e) => setTermSearch(e.target.value)}
              />
              {termSearch && (
                <button
                  className="icon-button small"
                  onClick={() => setTermSearch("")}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          )}

          {terms.length === 0 ? (
            <div className="empty-hint glossary-empty-box">
              <Type size={36} />
              <p>当前词库还没有专有名词。</p>
              <small>
                建议录入业务专有名词、业务简称或容易被 ASR 误识别的黑话。
              </small>
            </div>
          ) : filteredTerms.length === 0 ? (
            <div className="empty-hint" style={{ padding: "32px 16px" }}>
              未找到匹配「{termSearch}」的专有名词
            </div>
          ) : (
            <div className="glossary-term-grid">
              {filteredTerms.map((item) => (
                <div className="glossary-term-chip" key={item.id}>
                  <strong className="term-text">{item.term}</strong>
                  <span
                    className={`term-weight-pill weight-${item.weight}`}
                    title={`识别加权: ${item.weight}`}
                  >
                    w{item.weight}
                  </span>
                  <button
                    type="button"
                    className="term-del-btn"
                    title={`删除「${item.term}」`}
                    aria-label={`删除 ${item.term}`}
                    onClick={() => void removeTerm(item)}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// 知识库页：纯文档库维护（导入 / 搜索过滤 / 重命名 / 预览 / 删除）。
function KnowledgeScreen({
  documents,
  onRefresh,
  onNotify,
}: {
  documents: KnowledgeDocument[];
  onRefresh: () => Promise<unknown>;
  onNotify: (value: string) => void;
}) {
  const bridge = window.meetingCopilot;
  const [preview, setPreview] = useState<{ name: string; text: string } | null>(
    null,
  );
  const [renamingDoc, setRenamingDoc] = useState<{ id: string; value: string } | null>(
    null,
  );
  const [clearingMissing, setClearingMissing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterTab, setFilterTab] = useState<"all" | "ready" | "missing">("all");

  const missingCount = documents.filter((doc) => !doc.exists).length;
  const readyCount = documents.length - missingCount;

  const filteredDocs = documents.filter((doc) => {
    if (filterTab === "ready" && !doc.exists) return false;
    if (filterTab === "missing" && doc.exists) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      return doc.name.toLowerCase().includes(q) || (doc.path && doc.path.toLowerCase().includes(q));
    }
    return true;
  });

  async function commitRename() {
    if (!renamingDoc || !bridge) return;
    const name = renamingDoc.value.trim();
    if (!name) return setRenamingDoc(null);
    await bridge.renameDocument(renamingDoc.id, name);
    setRenamingDoc(null);
    await onRefresh();
    onNotify("已重命名（磁盘上的原文件未改动）");
  }

  async function handleClearMissing() {
    if (!bridge || missingCount === 0 || clearingMissing) return;
    setClearingMissing(true);
    try {
      if (bridge.clearMissingDocuments) {
        const res = await bridge.clearMissingDocuments();
        await onRefresh();
        onNotify(`已清空 ${res.removedCount ?? missingCount} 份失效知识文档`);
      } else {
        const missingDocs = documents.filter((doc) => !doc.exists);
        for (const doc of missingDocs) {
          await bridge.removeDocument(doc.id);
        }
        await onRefresh();
        onNotify(`已清空 ${missingDocs.length} 份失效知识文档`);
      }
      if (filterTab === "missing") {
        setFilterTab("all");
      }
    } catch (err) {
      onNotify(`清空失效知识失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearingMissing(false);
    }
  }

  async function importDocuments() {
    if (!bridge) return onNotify("桌面服务未连接，无法导入");
    const result = await bridge.pickDocuments();
    await onRefresh();
    if (result.errors?.length) {
      const first = result.errors[0];
      onNotify(
        `已加入 ${result.added} 份，${result.errors.length} 份未导入：${first.name}（${first.message}）`,
      );
      return;
    }
    onNotify(
      result.added > 0
        ? `已加入 ${result.added} 份文档`
        : "没有新增文档（可能已存在或格式不支持）",
    );
  }

  async function importFolder() {
    if (!bridge) return onNotify("桌面服务未连接，无法导入");
    const result = await bridge.pickDocumentFolder();
    await onRefresh();
    if (result.errors?.length) {
      const first = result.errors[0];
      onNotify(
        `扫描发现 ${result.discoveredCount || 0} 份文档，成功加入 ${result.added} 份，${result.errors.length} 份未导入：${first.name}（${first.message}）`,
      );
      return;
    }
    onNotify(
      result.added > 0
        ? `扫描发现 ${result.discoveredCount || result.added} 份文档，已成功导入 ${result.added} 份`
        : "所选文件夹内未发现支持的文档（支持 .md/.txt/.docx/.pdf）",
    );
  }

  async function handleDrop(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    if (!bridge) return onNotify("桌面服务未连接，无法导入");
    const files = Array.from(event.dataTransfer.files || []);
    if (!files.length) return;
    const filePaths = files
      .map((f) => {
        if (bridge?.getPathForFile) {
          const p = bridge.getPathForFile(f);
          if (p) return p;
        }
        return (f as unknown as { path?: string }).path || "";
      })
      .filter(Boolean);
    if (!filePaths.length) {
      onNotify("未能获取拖拽文件路径，请点击右上角「导入文件」选择");
      return;
    }
    const result = await bridge.addDocumentPaths(filePaths);
    await onRefresh();
    if (result.errors?.length) {
      const first = result.errors[0];
      onNotify(
        `拖拽导入：成功加入 ${result.added} 份，${result.errors.length} 份未导入：${first.name}（${first.message}）`,
      );
      return;
    }
    onNotify(
      result.added > 0
        ? `拖拽导入：已成功加入 ${result.added} 份文档（扫描了 ${result.discoveredCount || result.added} 个文件）`
        : "未导入新文档（可能已存在或文件夹内无支持格式）",
    );
  }

  function handleDragOver(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!isDragging) setIsDragging(true);
  }

  function handleDragLeave(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  }

  async function removeDoc(doc: KnowledgeDocument) {
    if (!bridge) return;
    await bridge.removeDocument(doc.id);
    await onRefresh();
    onNotify(`已从库中移除「${doc.name}」（原文件保留在磁盘上）`);
  }

  async function previewDoc(doc: KnowledgeDocument) {
    if (!bridge) return;
    const result = await bridge.previewDocument(doc.path);
    if (result.ok) setPreview({ name: doc.name, text: result.text || "" });
    else onNotify(result.message || "无法预览");
  }

  return (
    <div
      className={`page knowledge-page ${isDragging ? "dragging-over" : ""}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="knowledge-drag-overlay">
          <UploadCloud size={44} />
          <strong>释放以导入文档或整个文件夹</strong>
          <span>自动递归扫描所有 .md、.txt、.docx、.pdf 文档并登记到全局库</span>
        </div>
      )}
      <header className="page-heading">
        <div>
          <div className="eyebrow">证据来源</div>
          <h1>知识库</h1>
          <p>
            全局文档中枢。开会与评审时检索建议的原文证据来自这里。支持直接拖拽文件或文件夹到本页面导入。
          </p>
        </div>
        <div className="page-heading-actions">
          <button
            className="button secondary"
            onClick={() => void importFolder()}
            disabled={!bridge}
            title="选择文件夹，递归扫描并导入其中的所有知识文档"
          >
            <FolderPlus size={16} /> 导入文件夹
          </button>
          <button
            className="button primary"
            onClick={() => void importDocuments()}
            disabled={!bridge}
            title="选择单个或多个文档文件导入"
          >
            <Plus size={16} /> 导入文件
          </button>
        </div>
      </header>

      {/* 顶部统计卡片 */}
      <div className="knowledge-summary">
        <div className="summary-stat-box">
          <Library size={22} />
          <span>
            <strong>{documents.length} 份文档</strong>
            <small>已登记的全局证据文档</small>
          </span>
        </div>
        <div className="summary-stat-box">
          <Gauge size={22} />
          <span>
            <strong>本地关键词与向量检索</strong>
            <small>BM25 + 中文切词 · 毫秒级匹配</small>
          </span>
        </div>
        {missingCount > 0 ? (
          <div className="summary-stat-box warn-tile">
            <ShieldAlert size={22} />
            <span>
              <strong>{missingCount} 份已失效</strong>
              <small>源文件已被移走或删除</small>
            </span>
          </div>
        ) : (
          <div className="summary-stat-box success-tile">
            <Check size={22} />
            <span>
              <strong>全部文档可用</strong>
              <small>所有路径校验正常</small>
            </span>
          </div>
        )}
      </div>

      {/* 知识库主卡片 */}
      <div className="knowledge-main-card">
        {/* 工具栏：搜索 + 状态过滤 */}
        <div className="knowledge-toolbar">
          <div className="toolbar-search-group">
            <div className="knowledge-search-input">
              <Search size={14} />
              <input
                placeholder="搜索文档名称或路径..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  className="icon-button small"
                  onClick={() => setSearchQuery("")}
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <div className="knowledge-filter-pills">
              <button
                type="button"
                className={`filter-pill ${filterTab === "all" ? "active" : ""}`}
                onClick={() => setFilterTab("all")}
              >
                全部 ({documents.length})
              </button>
              <button
                type="button"
                className={`filter-pill ${filterTab === "ready" ? "active" : ""}`}
                onClick={() => setFilterTab("ready")}
              >
                可检索 ({readyCount})
              </button>
              {missingCount > 0 && (
                <button
                  type="button"
                  className={`filter-pill warn ${filterTab === "missing" ? "active" : ""}`}
                  onClick={() => setFilterTab("missing")}
                >
                  已失效 ({missingCount})
                </button>
              )}
            </div>
          </div>
          {missingCount > 0 && (
            <button
              type="button"
              className="button ghost danger small"
              onClick={() => void handleClearMissing()}
              disabled={clearingMissing || !bridge}
              title="批量清理从磁盘上已被删除或移走的失效知识文档"
            >
              <Trash2 size={13} /> {clearingMissing ? "正在清空…" : `清空失效知识 (${missingCount})`}
            </button>
          )}
        </div>

        {/* 文档列表区 */}
        <div className="knowledge-doc-container">
          {documents.length === 0 ? (
            <div className="empty-hint knowledge-empty-dropzone">
              <UploadCloud size={40} />
              <p>知识库还没有文档。点击上方<strong>「导入文件 / 文件夹」</strong>或<strong>直接拖拽文件到这里</strong>。</p>
              <small>支持 .md / .txt / .docx / .pdf 格式，按原路径快速索引，不占用冗余磁盘空间。</small>
            </div>
          ) : filteredDocs.length === 0 ? (
            <div className="empty-hint" style={{ padding: "48px 20px" }}>
              <p>未找到符合条件的文档</p>
              {searchQuery && (
                <button
                  className="button secondary small"
                  style={{ marginTop: 10 }}
                  onClick={() => setSearchQuery("")}
                >
                  清空搜索
                </button>
              )}
            </div>
          ) : (
            <div className="knowledge-doc-rows">
              {filteredDocs.map((doc) => (
                <div
                  className={`knowledge-doc-row ${doc.exists ? "" : "missing"}`}
                  key={doc.id}
                >
                  <div className="doc-row-icon">
                    <FileText size={18} />
                  </div>
                  <div className="doc-row-content">
                    {renamingDoc?.id === doc.id ? (
                      <form
                        className="rename-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void commitRename();
                        }}
                      >
                        <input
                          autoFocus
                          value={renamingDoc.value}
                          onChange={(event) =>
                            setRenamingDoc({ ...renamingDoc, value: event.target.value })
                          }
                          onBlur={() => void commitRename()}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") setRenamingDoc(null);
                          }}
                        />
                      </form>
                    ) : (
                      <div className="doc-name-line">
                        <strong
                          className="doc-name"
                          onDoubleClick={() =>
                            setRenamingDoc({ id: doc.id, value: doc.name })
                          }
                          title="双击可重命名"
                        >
                          {doc.name}
                        </strong>
                      </div>
                    )}
                    <div className="doc-row-meta">
                      <span>{doc.exists ? formatBytes(doc.size) : "大小未知"}</span>
                      <span className="dot-divider">·</span>
                      <span className="doc-path-text" title={doc.path}>
                        {doc.path}
                      </span>
                    </div>
                  </div>

                  <div className="doc-row-status">
                    {doc.exists ? (
                      <span className="ready-badge">
                        <Check size={12} /> 可检索
                      </span>
                    ) : (
                      <span className="missing-badge">
                        <ShieldAlert size={12} /> 已失效
                      </span>
                    )}
                  </div>

                  <div className="doc-row-actions">
                    <button
                      type="button"
                      className="button ghost small"
                      onClick={() => void previewDoc(doc)}
                      title="预览文档内容"
                    >
                      预览
                    </button>
                    <button
                      type="button"
                      className="button ghost small"
                      onClick={() => setRenamingDoc({ id: doc.id, value: doc.name })}
                      title="重命名显示名称"
                    >
                      <Pencil size={12} /> 改名
                    </button>
                    <button
                      type="button"
                      className="button ghost small danger"
                      aria-label="从库中移除"
                      onClick={() => void removeDoc(doc)}
                      title="从知识库移除（原文件仍保留在磁盘上）"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 文档内容预览弹窗 */}
      {preview && (
        <div className="preview-overlay" onClick={() => setPreview(null)}>
          <div className="preview-panel" onClick={(e) => e.stopPropagation()}>
            <header>
              <strong>{preview.name}</strong>
              <button className="icon-button" onClick={() => setPreview(null)}>
                <X size={16} />
              </button>
            </header>
            <pre>{preview.text}</pre>
          </div>
        </div>
      )}
    </div>
  );
}

// 项目页：项目增删改 + 维护每个项目的"可用资料"（Master-Detail 两栏布局）。
function ProjectsScreen({
  projects,
  documents,
  activeProjectId,
  onSelectProject,
  onRefresh,
  onNotify,
}: {
  projects: Project[];
  documents: KnowledgeDocument[];
  activeProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  onRefresh: () => Promise<unknown>;
  onNotify: (value: string) => void;
}) {
  const bridge = window.meetingCopilot;
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [editingName, setEditingName] = useState<{ id: string; value: string } | null>(
    null,
  );
  const [isDragging, setIsDragging] = useState(false);

  // 「从知识库挑选」模态框状态
  const [isPickModalOpen, setIsPickModalOpen] = useState(false);
  const [pickerSelectedIds, setPickerSelectedIds] = useState<string[]>([]);
  const [pickerSearch, setPickerSearch] = useState("");

  // 默认激活项守护：如果有项目但当前未选中或选中的不存在，自动选中第一个
  useEffect(() => {
    if (projects.length > 0) {
      if (!activeProjectId || !projects.some((p) => p.id === activeProjectId)) {
        onSelectProject(projects[0].id);
      }
    } else if (activeProjectId) {
      onSelectProject(null);
    }
  }, [projects, activeProjectId, onSelectProject]);

  const active = projects.find((p) => p.id === activeProjectId) || null;

  // 载入选中项目的可用资料勾选
  useEffect(() => {
    if (!bridge || !activeProjectId) {
      setMemberIds([]);
      return;
    }
    void bridge.getProjectDocuments(activeProjectId).then(setMemberIds).catch(() => {});
  }, [activeProjectId, projects]);

  // 当前项目关联的文档列表
  const projectDocs = documents.filter((doc) => memberIds.includes(doc.id));

  async function createProject() {
    const name = newProjectName.trim();
    if (!name || !bridge) return;
    const project = await bridge.saveProject({ name });
    setNewProjectName("");
    setIsCreateModalOpen(false);
    await onRefresh();
    onSelectProject(project.id);
    onNotify(`已创建项目「${name}」`);
  }

  async function renameProject() {
    if (!editingName || !bridge) return;
    const name = editingName.value.trim();
    if (!name) return setEditingName(null);
    await bridge.saveProject({ id: editingName.id, name });
    setEditingName(null);
    await onRefresh();
    onNotify("项目已重命名");
  }

  async function removeProject(project: Project) {
    if (!bridge) return;
    await bridge.deleteProject(project.id);
    if (activeProjectId === project.id) onSelectProject(null);
    await onRefresh();
    onNotify(`已删除项目「${project.name}」（知识库文档与历史会议均已保留）`);
  }

  // 从本项目移除某份文档关联
  async function removeMember(doc: KnowledgeDocument) {
    if (!bridge || !activeProjectId) return;
    const next = memberIds.filter((id) => id !== doc.id);
    setMemberIds(next);
    await bridge.setProjectDocuments(activeProjectId, next);
    await onRefresh();
    onNotify(`已从本项目移除「${doc.name}」（原文档保留在知识库中）`);
  }

  // 打开从知识库挑选弹窗
  function openPickModal() {
    setPickerSelectedIds([...memberIds]);
    setPickerSearch("");
    setIsPickModalOpen(true);
  }

  // 弹窗中切换单选
  function togglePickerDoc(docId: string) {
    setPickerSelectedIds((current) =>
      current.includes(docId)
        ? current.filter((id) => id !== docId)
        : [...current, docId],
    );
  }

  // 保存弹窗中的勾选结果
  async function savePickedDocs() {
    if (!bridge || !activeProjectId) return;
    await bridge.setProjectDocuments(activeProjectId, pickerSelectedIds);
    setMemberIds(pickerSelectedIds);
    setIsPickModalOpen(false);
    await onRefresh();
    onNotify(`已更新项目可用资料（共 ${pickerSelectedIds.length} 份）`);
  }

  async function importForProject() {
    if (!bridge || !activeProjectId) return;
    const result = await bridge.pickDocuments(activeProjectId);
    await onRefresh();
    const updatedMemberIds = await bridge.getProjectDocuments(activeProjectId);
    setMemberIds(updatedMemberIds);
    if (result.errors?.length) {
      const first = result.errors[0];
      onNotify(
        `已加入 ${result.added} 份，${result.errors.length} 份未导入：${first.name}（${first.message}）`,
      );
      return;
    }
    onNotify(
      result.added > 0
        ? `已导入 ${result.added} 份文档并关联到本项目`
        : "没有新增文档（可能已存在或格式不支持）",
    );
  }

  async function importFolderForProject() {
    if (!bridge || !activeProjectId) return;
    const result = await bridge.pickDocumentFolder(activeProjectId);
    await onRefresh();
    const updatedMemberIds = await bridge.getProjectDocuments(activeProjectId);
    setMemberIds(updatedMemberIds);
    if (result.errors?.length) {
      const first = result.errors[0];
      onNotify(
        `扫描发现 ${result.discoveredCount || 0} 份，加入 ${result.added} 份，${result.errors.length} 份未导入：${first.name}（${first.message}）`,
      );
      return;
    }
    onNotify(
      result.added > 0
        ? `已导入 ${result.added} 份文档并关联到本项目（扫描了 ${result.discoveredCount || result.added} 个文件）`
        : "文件夹内未发现支持的文档（支持 .md/.txt/.docx/.pdf）",
    );
  }

  async function handleDrop(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    if (!bridge || !activeProjectId) return;
    const files = Array.from(event.dataTransfer.files || []);
    if (!files.length) return;
    const filePaths = files
      .map((f) => {
        if (bridge?.getPathForFile) {
          const p = bridge.getPathForFile(f);
          if (p) return p;
        }
        return (f as unknown as { path?: string }).path || "";
      })
      .filter(Boolean);
    if (!filePaths.length) {
      onNotify("未能获取拖拽文件路径，请点击上方「导入文件」选择");
      return;
    }
    const result = await bridge.addDocumentPaths(filePaths, activeProjectId);
    await onRefresh();
    const updatedMemberIds = await bridge.getProjectDocuments(activeProjectId);
    setMemberIds(updatedMemberIds);
    if (result.errors?.length) {
      const first = result.errors[0];
      onNotify(
        `拖拽导入：成功加入 ${result.added} 份，${result.errors.length} 份未导入：${first.name}（${first.message}）`,
      );
      return;
    }
    onNotify(
      result.added > 0
        ? `拖拽导入：已成功加入 ${result.added} 份文档并关联到本项目`
        : "未导入新文档（可能已存在或文件夹内无支持格式）",
    );
  }

  function handleDragOver(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (activeProjectId && !isDragging) setIsDragging(true);
  }

  function handleDragLeave(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  }

  // 弹窗搜索过滤
  const filteredPickerDocs = documents.filter((doc) => {
    if (!pickerSearch.trim()) return true;
    return doc.name.toLowerCase().includes(pickerSearch.trim().toLowerCase());
  });

  return (
    <div
      className={`page projects-page ${isDragging ? "dragging-over" : ""}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && active && (
        <div className="knowledge-drag-overlay">
          <UploadCloud size={44} />
          <strong>释放以导入文档到项目「{active.name}」</strong>
          <span>自动登记知识库并关联到此项目</span>
        </div>
      )}

      <header className="page-heading">
        <div>
          <div className="eyebrow">业务空间</div>
          <h1>项目</h1>
          <p>
            为项目归集专属可用资料。会议绑定项目后仅检索本项目选中的文档，互不干扰。
          </p>
        </div>
        <div className="page-heading-actions">
          <button
            className="button primary"
            onClick={() => {
              setNewProjectName("");
              setIsCreateModalOpen(true);
            }}
          >
            <Plus size={16} /> 新建项目
          </button>
        </div>
      </header>

      <div className="projects-layout">
        {/* 左侧：项目导航列表 */}
        <aside className="projects-sidebar">
          <div className="projects-sidebar-header">
            <div className="sidebar-title">
              <FolderKanban size={15} />
              <span>所有项目</span>
              <span className="count-pill">{projects.length}</span>
            </div>
          </div>

          <div className="projects-nav-list">
            {projects.length === 0 ? (
              <div className="projects-sidebar-empty">
                <p>还没有项目</p>
                <button
                  className="button secondary small"
                  onClick={() => {
                    setNewProjectName("");
                    setIsCreateModalOpen(true);
                  }}
                >
                  <Plus size={13} /> 新建第一个项目
                </button>
              </div>
            ) : (
              projects.map((project) => {
                const isActive = project.id === activeProjectId;
                return (
                  <button
                    key={project.id}
                    type="button"
                    className={`project-nav-item ${isActive ? "active" : ""}`}
                    onClick={() => onSelectProject(project.id)}
                  >
                    <div className="project-nav-main">
                      <strong className="project-nav-name">{project.name}</strong>
                    </div>
                    <div className="project-nav-meta">
                      <span>{project.documentCount} 份资料</span>
                      <span className="dot-divider">·</span>
                      <span>{project.meetingCount} 场会议</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* 右侧：项目工作区 */}
        <main className="project-main-panel">
          {!active ? (
            <div className="empty-hint projects-empty-panel">
              <FolderKanban size={40} />
              <h3>{projects.length === 0 ? "开始创建你的第一个项目" : "请选择一个项目"}</h3>
              <p>
                {projects.length === 0
                  ? "新建项目后，可从知识库中勾选该项目的专属资料，让 AI 在评审时只引用该业务背景。"
                  : "在左侧列表中点击选择项目，维护其名称和关联的可用资料。"}
              </p>
              {projects.length === 0 && (
                <button
                  className="button primary"
                  onClick={() => {
                    setNewProjectName("");
                    setIsCreateModalOpen(true);
                  }}
                >
                  <Plus size={15} /> 新建项目
                </button>
              )}
            </div>
          ) : (
            <div className="project-detail-card">
              {/* 项目卡片头部：名称编辑与删除 */}
              <div className="project-card-header">
                <div className="project-title-area">
                  {editingName?.id === active.id ? (
                    <form
                      className="rename-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void renameProject();
                      }}
                    >
                      <input
                        autoFocus
                        value={editingName.value}
                        onChange={(e) =>
                          setEditingName({ ...editingName, value: e.target.value })
                        }
                        onBlur={() => void renameProject()}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") setEditingName(null);
                        }}
                      />
                    </form>
                  ) : (
                    <div className="project-title-row">
                      <h2>{active.name}</h2>
                      <button
                        className="icon-button"
                        onClick={() =>
                          setEditingName({ id: active.id, value: active.name })
                        }
                        title="重命名项目"
                      >
                        <Pencil size={14} /> 改名
                      </button>
                    </div>
                  )}
                  <div className="project-subtitle-meta">
                    <span className="meta-badge">
                      {projectDocs.length} 份可用资料
                    </span>
                    <span className="meta-badge">
                      {active.meetingCount} 场关联会议
                    </span>
                  </div>
                </div>

                <div className="project-card-actions">
                  <button
                    className="button ghost small danger"
                    onClick={() => void removeProject(active)}
                    title="删除此项目（知识库实际文档与会议记录仍会保留）"
                  >
                    <Trash2 size={13} /> 删除项目
                  </button>
                </div>
              </div>

              {/* 可用资料管理区：仅展示本项目关联的文档 */}
              <div className="project-docs-card">
                <div className="project-docs-toolbar">
                  <div className="toolbar-left">
                    <h3 className="section-title">
                      可用资料
                      <span className="sub-count">
                        （本项目共 {projectDocs.length} 份）
                      </span>
                    </h3>
                  </div>

                  <div className="toolbar-right">
                    <button
                      className="button secondary small"
                      onClick={openPickModal}
                      title="从全局知识库中勾选已有文档关联到此项目"
                    >
                      <Library size={14} /> 从知识库挑选
                    </button>
                    <button
                      className="button secondary small"
                      onClick={() => void importFolderForProject()}
                      disabled={!bridge}
                      title="选择文件夹导入并自动关联到此项目"
                    >
                      <FolderPlus size={14} /> 导入文件夹
                    </button>
                    <button
                      className="button primary small"
                      onClick={() => void importForProject()}
                      disabled={!bridge}
                      title="选择文件导入并自动关联到此项目"
                    >
                      <Plus size={14} /> 导入文件
                    </button>
                  </div>
                </div>

                <div className="project-docs-container">
                  {projectDocs.length === 0 ? (
                    <div className="empty-hint project-docs-empty">
                      <BookOpen size={36} />
                      <p>
                        本项目暂未关联任何参考资料。可点击上方<strong>「从知识库挑选」</strong>已有文档，或直接<strong>「导入文件 / 文件夹」</strong>。
                      </p>
                      <div className="empty-actions" style={{ marginTop: 12, display: "flex", gap: 10 }}>
                        <button
                          className="button secondary small"
                          onClick={openPickModal}
                        >
                          <Library size={14} /> 从知识库挑选
                        </button>
                        <button
                          className="button primary small"
                          onClick={() => void importForProject()}
                          disabled={!bridge}
                        >
                          <Plus size={14} /> 导入本地文件
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="project-doc-rows">
                      {projectDocs.map((doc) => (
                        <div
                          className={`project-doc-row ${doc.exists ? "" : "missing"}`}
                          key={doc.id}
                        >
                          <div className="project-doc-main">
                            <FileText size={17} />
                            <div className="project-doc-texts">
                              <strong className="doc-name">{doc.name}</strong>
                              <small className="doc-meta">
                                {doc.exists
                                  ? `${formatBytes(doc.size)}`
                                  : "⚠️ 原文件已移动或删除，无法检索"}
                              </small>
                            </div>
                          </div>
                          <div className="project-doc-row-actions">
                            <button
                              type="button"
                              className="button ghost small danger"
                              onClick={() => void removeMember(doc)}
                              title="从本项目中移除（原文件仍完好保留在知识库中）"
                            >
                              <Trash2 size={13} /> 移除
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* 「从知识库挑选文档」Modal 模态框 */}
      {isPickModalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setIsPickModalOpen(false)}
        >
          <div
            className="modal-card doc-picker-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-labelledby="pick-docs-title"
          >
            <div className="modal-header">
              <h3 id="pick-docs-title">从知识库挑选可用资料</h3>
              <button
                className="icon-button"
                onClick={() => setIsPickModalOpen(false)}
                title="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="modal-body doc-picker-body">
              <div className="picker-search-bar">
                <Search size={15} />
                <input
                  autoFocus
                  placeholder="搜索知识库文档名称..."
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                />
                {pickerSearch && (
                  <button
                    className="icon-button small"
                    onClick={() => setPickerSearch("")}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="picker-toolbar-sub">
                <span>
                  已选择 <strong>{pickerSelectedIds.length}</strong> / 知识库共 {documents.length} 份
                </span>
                <div className="picker-quick-ops">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      const allIds = documents.filter((d) => d.exists).map((d) => d.id);
                      setPickerSelectedIds(allIds);
                    }}
                    disabled={documents.filter((d) => d.exists).length === 0}
                  >
                    全选
                  </button>
                  <span className="action-sep">|</span>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setPickerSelectedIds([])}
                    disabled={pickerSelectedIds.length === 0}
                  >
                    全部取消
                  </button>
                </div>
              </div>

              <div className="picker-doc-scroll">
                {documents.length === 0 ? (
                  <div className="empty-hint" style={{ padding: "30px 16px" }}>
                    知识库目前为空。可先去「知识库」页导入，或直接在项目内导入文件。
                  </div>
                ) : filteredPickerDocs.length === 0 ? (
                  <div className="empty-hint" style={{ padding: "30px 16px" }}>
                    未找到匹配「{pickerSearch}」的文档
                  </div>
                ) : (
                  filteredPickerDocs.map((doc) => {
                    const isChecked = pickerSelectedIds.includes(doc.id);
                    return (
                      <label
                        key={doc.id}
                        className={`document-check ${doc.exists ? "" : "missing"} ${
                          isChecked ? "selected" : ""
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked && doc.exists}
                          disabled={!doc.exists}
                          onChange={() => togglePickerDoc(doc.id)}
                        />
                        <span className="custom-check">
                          <Check size={13} />
                        </span>
                        <FileText size={17} />
                        <span>
                          <strong>{doc.name}</strong>
                          <small>
                            {doc.exists ? formatBytes(doc.size) : "⚠️ 原文件已失效"}
                          </small>
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="button ghost"
                onClick={() => setIsPickModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => void savePickedDocs()}
              >
                确定保存（已选 {pickerSelectedIds.length} 份）
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 新建项目 Modal 模态框 */}
      {isCreateModalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setIsCreateModalOpen(false)}
        >
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-labelledby="new-project-title"
          >
            <div className="modal-header">
              <h3 id="new-project-title">新建项目</h3>
              <button
                className="icon-button"
                onClick={() => setIsCreateModalOpen(false)}
                title="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void createProject();
              }}
            >
              <div className="modal-body">
                <label className="field">
                  <span>项目名称</span>
                  <input
                    autoFocus
                    value={newProjectName}
                    placeholder="例如：电商后台重构、支付网关对接"
                    onChange={(e) => setNewProjectName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setIsCreateModalOpen(false);
                    }}
                  />
                  <small className="field-hint">
                    创建后可为项目勾选专属资料，开会时选定该项目即可精准检索。
                  </small>
                </label>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => setIsCreateModalOpen(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="button primary"
                  disabled={!newProjectName.trim() || !bridge}
                >
                  创建项目
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/** 专有名词独立页：通用词 + 按项目维护（Master-Detail 两栏布局）。 */
function GlossaryScreen({
  projects,
  activeProjectId,
  onSelectProject,
  onNotify,
}: {
  projects: Project[];
  activeProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  onNotify: (value: string) => void;
}) {
  const [selectedScope, setSelectedScope] = useState<"general" | string>(
    activeProjectId && projects.some((p) => p.id === activeProjectId)
      ? activeProjectId
      : "general",
  );

  const activeProject =
    selectedScope !== "general"
      ? projects.find((p) => p.id === selectedScope) || null
      : null;

  function selectGeneral() {
    setSelectedScope("general");
  }

  function selectProject(projId: string) {
    setSelectedScope(projId);
    onSelectProject(projId);
  }

  return (
    <div className="page glossary-page">
      <header className="page-heading">
        <div>
          <div className="eyebrow">ASR 热词</div>
          <h1>专有名词</h1>
          <p>
            维护产品名、业务黑话、客户简称等。开会时自动合并「通用 +
            本场项目」（同名以项目词为准），大幅提高语音识别准确率。
          </p>
        </div>
      </header>

      <div className="glossary-layout">
        {/* 左侧侧边栏：词库范围选择 */}
        <aside className="glossary-sidebar">
          <div className="glossary-sidebar-header">
            <div className="sidebar-title">
              <Tags size={15} />
              <span>词库范围</span>
            </div>
          </div>

          <div className="glossary-nav-list">
            {/* 通用词库导航项 */}
            <button
              type="button"
              className={`glossary-nav-item ${
                selectedScope === "general" ? "active" : ""
              }`}
              onClick={selectGeneral}
            >
              <div className="glossary-nav-main">
                <strong className="glossary-nav-name">🌐 全局通用名词</strong>
              </div>
              <div className="glossary-nav-meta">
                <span>全部会议均会自动生效</span>
              </div>
            </button>

            {/* 分隔区 */}
            <div className="glossary-nav-section-title">
              <span>项目专属词库</span>
              <span className="count-pill">{projects.length}</span>
            </div>

            {projects.length === 0 ? (
              <div className="glossary-sidebar-empty">
                <p>暂无项目</p>
                <small>请先在「项目」页创建项目</small>
              </div>
            ) : (
              projects.map((project) => {
                const isActive = selectedScope === project.id;
                return (
                  <button
                    key={project.id}
                    type="button"
                    className={`glossary-nav-item ${isActive ? "active" : ""}`}
                    onClick={() => selectProject(project.id)}
                  >
                    <div className="glossary-nav-main">
                      <strong className="glossary-nav-name">{project.name}</strong>
                    </div>
                    <div className="glossary-nav-meta">
                      <span>{project.meetingCount} 场关联会议</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* 右侧工作区：专有名词面板 */}
        <main className="glossary-main-panel">
          {selectedScope === "general" ? (
            <GlossaryPanel
              scope="general"
              title="🌐 全局通用专有名词"
              description="所有会议都会自动叠加；若与项目词同名，则以项目词为准"
              onNotify={onNotify}
            />
          ) : activeProject ? (
            <GlossaryPanel
              scope={activeProject.id}
              title={`📁 ${activeProject.name} · 专属专有名词`}
              description={`仅在「${activeProject.name}」相关会议时叠加；同名时优先覆盖全局通用词`}
              onNotify={onNotify}
            />
          ) : (
            <div className="empty-hint glossary-empty-panel">
              <Tags size={40} />
              <h3>请在左侧选择一个词库范围</h3>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function SettingsScreen({
  persisted,
  onChange,
  onNotify,
}: {
  persisted: PersistedState;
  onChange: React.Dispatch<React.SetStateAction<PersistedState>>;
  onNotify: (value: string) => void;
}) {
  const bridge = window.meetingCopilot;
  const [settingsTab, setSettingsTab] = useState("asr");
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [llmTest, setLlmTest] = useState<LlmTestResult | null>(null);
  const [bench, setBench] = useState<BenchResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [benching, setBenching] = useState(false);
  const [dataInfo, setDataInfo] = useState<DataInfo | null>(null);
  const [probing, setProbing] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [allModels, setAllModels] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [asrTesting, setAsrTesting] = useState(false);
  const [asrTest, setAsrTest] = useState<AsrTestResult | null>(null);
  const [localModels, setLocalModels] = useState<LocalAsrModelStatus[]>([]);
  const [localModelsError, setLocalModelsError] = useState(false);
  const [localAction, setLocalAction] = useState<Record<string, boolean>>({});
  // 直接取 bridge 的返回类型，避免这里的内联类型和 types.ts 各写各的而脱节
  const [vpStatus, setVpStatus] = useState<Awaited<
    ReturnType<DesktopBridge["voiceprintStatus"]>
  > | null>(null);
  const [vpBusy, setVpBusy] = useState(false);
  const [vpMsg, setVpMsg] = useState("");
  const [secrets, setSecrets] = useState<SecretsStatus | null>(null);
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [savingSecrets, setSavingSecrets] = useState(false);
  const [importingSecrets, setImportingSecrets] = useState(false);
  const [asrCredOpen, setAsrCredOpen] = useState(false);
  const [postAsrCredOpen, setPostAsrCredOpen] = useState(true);
  const [llmCredOpen, setLlmCredOpen] = useState(false);
  const [userToggledAsrCred, setUserToggledAsrCred] = useState(false);
  const [userToggledLlmCred, setUserToggledLlmCred] = useState(false);
  const [appVersionInfo, setAppVersionInfo] = useState<AppVersionInfo | null>(null);
  const [runtimeStatus, setRuntimeStatus] = useState<Awaited<
    ReturnType<DesktopBridge["runtimeStatus"]>
  > | null>(null);

  const asrProvider = persisted.asrProvider || status?.asr.provider || "";
  const localMode = asrProvider === "local";
  const aliyunAsrModel = persisted.asrModel || status?.asr.model ||
    "qwen-audio-3.0-asr-flash-streaming";
  const aliyun8k = isAliyun8kAsr(asrProvider, aliyunAsrModel);
  const cloudPostAsr = ALIYUN_FILE_ASR_MODELS.some(({ id }) => id === persisted.postMeetingAsrModel);
  const localModelId = persisted.localAsrModel || DEFAULT_LOCAL_ASR_MODEL;
  const llmProvider = persisted.llmProvider || status?.llm.provider || "";
  // 只展示已达生产标准的供应商；旧配置若停在未验证的供应商上，
  // 仍把它保留在下拉里，用户能看见并主动切换走。
  const asrOptions = (status?.asr.options || []).filter(
    (id) => PRODUCTION_ASR_PROVIDERS.has(id) || id === asrProvider,
  );
  const llmOptions = status?.providers || [];
  const ASR_LABELS: Record<string, string> = {
    xfyun: "讯飞 RTASR（标准版）",
    "xfyun-llm": "讯飞实时转写大模型",
    aliyun: "阿里云",
    local: "本地转写",
    volcano: "火山引擎",
    tencent: "腾讯云",
    mimo: "小米 MiMo",
  };
  const asrFields = asrProvider === "aliyun" && cloudPostAsr
    ? [...ASR_CREDENTIAL_FIELDS.aliyun, ALIYUN_FILE_ASR_HOST_FIELD]
    : ASR_CREDENTIAL_FIELDS[asrProvider] || [];
  const postAsrFields = [...ASR_CREDENTIAL_FIELDS.aliyun, ALIYUN_FILE_ASR_HOST_FIELD];
  const llmFields = LLM_CREDENTIAL_FIELDS[llmProvider] || [];
  const currentModel =
    persisted.llmModel ||
    llmOptions.find((p) => p.id === llmProvider)?.model ||
    "";
  const retrieval = status?.retrieval;
  const models = probe?.provider === llmProvider ? probe?.results || [] : [];
  const query = modelQuery.trim().toLowerCase();
  const visibleModels = query ? models.filter(m => m.model.toLowerCase().includes(query))
    : allModels ? models : meetingModels(models, llmProvider, currentModel);

  function fieldsReady(
    fields: Array<{ key: string; optional?: boolean }>,
  ): { ready: number; total: number; allOk: boolean } {
    const required = fields.filter((f) => !f.optional);
    const total = required.length;
    if (!total) return { ready: 0, total: 0, allOk: true };
    const ready = required.filter(
      (f) => secrets?.fields?.[f.key]?.configured,
    ).length;
    // 大模型 ASR：App ID 可回退 XFYUN_APP_ID
    let ok = ready === total;
    if (
      fields.some((f) => f.key === "XFYUN_LLM_ASR_APP_ID") &&
      !secrets?.fields?.XFYUN_LLM_ASR_APP_ID?.configured &&
      secrets?.fields?.XFYUN_APP_ID?.configured
    ) {
      const rest = required.filter((f) => f.key !== "XFYUN_LLM_ASR_APP_ID");
      ok =
        rest.every((f) => secrets?.fields?.[f.key]?.configured) &&
        Boolean(secrets?.fields?.XFYUN_APP_ID?.configured);
    }
    return { ready, total, allOk: ok };
  }

  const asrCred = fieldsReady(asrFields);
  const asrReady = localMode
    ? localModels.some((model) => model.id === localModelId && model.installed)
    : status?.asr.ok || asrCred.allOk;
  const llmCred = fieldsReady(llmFields);

  // 缺凭证时自动展开；用户手动折叠后不再抢控制
  useEffect(() => {
    if (!userToggledAsrCred && asrFields.length) {
      setAsrCredOpen(!asrCred.allOk);
    }
  }, [asrProvider, asrCred.allOk, asrFields.length, userToggledAsrCred]);
  useEffect(() => {
    if (!userToggledLlmCred && llmFields.length) {
      setLlmCredOpen(!llmCred.allOk);
    }
  }, [llmProvider, llmCred.allOk, llmFields.length, userToggledLlmCred]);

  async function refreshSecrets() {
    if (!bridge?.secretsStatus) return;
    try {
      setSecrets(await bridge.secretsStatus());
    } catch {
      /* ignore */
    }
  }

  function chooseAsr(provider: string) {
    onChange({ ...persisted, asrProvider: provider });
    setAsrTest(null);
    setSecretDrafts({});
    setUserToggledAsrCred(false);
  }

  useEffect(() => {
    if (!bridge?.localAsrModels) return;
    let disposed = false;
    let loading = false;
    const refresh = async () => {
      if (loading) return;
      loading = true;
      try {
        const models = await bridge.localAsrModels();
        if (!disposed) {
          setLocalModels((current) => JSON.stringify(current) === JSON.stringify(models) ? current : models);
          setLocalModelsError(false);
        }
      } catch {
        if (!disposed) setLocalModelsError(true);
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 750);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [bridge]);

  async function manageLocalModel(model: LocalAsrModelStatus, install: boolean) {
    if (!bridge) return;
    setLocalAction((current) => ({ ...current, [model.id]: true }));
    setAsrTest(null);
    try {
      if (install) await bridge.installLocalAsrModel(model.id);
      else await bridge.uninstallLocalAsrModel(model.id);
      setLocalModels(await bridge.localAsrModels());
      onNotify(install ? `已安装 ${model.label}` : `已卸载 ${model.label}`);
    } catch (error) {
      onNotify(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "") : "模型维护失败");
    } finally {
      setLocalAction((current) => ({ ...current, [model.id]: false }));
    }
  }

  async function refreshVoiceprint() {
    if (!bridge?.voiceprintStatus) return;
    try {
      setVpStatus(await bridge.voiceprintStatus());
    } catch {
      setVpStatus({ ok: false });
    }
  }

  async function runEnrollVoiceprint() {
    if (!bridge?.enrollVoiceprint) return;
    setVpBusy(true);
    setVpMsg("正在录制声纹，请对着开会用的麦克风连续说话，中途不要停…");
    try {
      // 默认追加。多次短录（不同时间/状态）比一次长录更能覆盖音色变化
      await bridge.enrollVoiceprint({
        seconds: 10,
        device: persisted.selectedDevice,
        append: true,
      });
      const next = await bridge.voiceprintStatus();
      setVpStatus(next);
      const n = next.sampleCount ?? 1;
      setVpMsg(`已保存 ${n} 段，后续线下会议自动使用，无需重复录制。`);
      onChange(current => ({ ...current, voiceprintEnabled: true }));
      onNotify(`声纹已追加第 ${n} 段`);
    } catch (error) {
      setVpMsg(error instanceof Error ? error.message : "声纹录制失败");
    } finally {
      setVpBusy(false);
    }
  }

  async function clearVoiceprint() {
    if (!bridge?.clearVoiceprint) return;
    setVpBusy(true);
    try {
      await bridge.clearVoiceprint();
      setVpMsg("已清除全部声纹样本");
      await refreshVoiceprint();
    } catch (error) {
      setVpMsg(error instanceof Error ? error.message : "清除失败");
    } finally {
      setVpBusy(false);
    }
  }

  async function removeLastVoiceprintSample() {
    if (!bridge?.removeLastVoiceprintSample) return;
    setVpBusy(true);
    try {
      const res = await bridge.removeLastVoiceprintSample();
      setVpMsg(
        res.ok ? `已删除最后一段，剩余 ${res.remaining ?? 0} 段` : res.message || "删除失败",
      );
      await refreshVoiceprint();
    } catch (error) {
      setVpMsg(error instanceof Error ? error.message : "删除失败");
    } finally {
      setVpBusy(false);
    }
  }
  function chooseLlm(provider: string) {
    setCompareModel("");
    onChange({ ...persisted, llmProvider: provider, llmModel: undefined });
    setProbe(null);
    setLlmTest(null);
    setBench(null);
    setSecretDrafts({});
    setUserToggledLlmCred(false);
  }
  function chooseModel(model: string) {
    setLlmTest(null);
    setBench(null);
    setCompareModel("");
    onChange({ ...persisted, llmModel: model });

    onNotify(`已选用 ${model}，下场会议生效`);
  }

  async function saveCredentialKeys(keys: string[]) {
    if (!bridge?.saveSecrets) return;
    const patch: Record<string, string> = {};
    let touched = 0;
    for (const key of keys) {
      if (secretDrafts[key] === undefined) continue;
      patch[key] = secretDrafts[key];
      touched += 1;
    }
    if (!touched) {
      onNotify("没有需要保存的改动");
      return;
    }
    setSavingSecrets(true);
    try {
      await bridge.saveSecrets(patch);
      setSecretDrafts((current) => {
        const next = { ...current };
        for (const key of keys) delete next[key];
        return next;
      });
      await refreshSecrets();
      setStatus(
        await bridge.serviceStatus({
          provider: persisted.llmProvider,
          asrProvider: persisted.asrProvider,
        }),
      );
      onNotify("凭证已保存");
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSavingSecrets(false);
    }
  }

  async function clearCredentialKey(key: string) {
    if (!bridge?.saveSecrets) return;
    try {
      await bridge.saveSecrets({ [key]: "" });
      setSecretDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      await refreshSecrets();
      onNotify("已清除该项");
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "清除失败");
    }
  }

  async function importFromConfig() {
    if (!bridge?.importSecretsFromConfig) return;
    setImportingSecrets(true);
    try {
      const result = await bridge.importSecretsFromConfig();
      await refreshSecrets();
      onNotify(
        result.imported > 0
          ? `已导入 ${result.imported} 项密钥`
          : "没有新的密钥可导入",
      );
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "导入失败");
    } finally {
      setImportingSecrets(false);
    }
  }

  function fieldStatusLabel(key: string) {
    const info = secrets?.fields?.[key];
    if (
      key === "XFYUN_LLM_ASR_APP_ID" &&
      !info?.configured &&
      secrets?.fields?.XFYUN_APP_ID?.configured
    ) {
      return {
        text: `沿用 ${secrets.fields.XFYUN_APP_ID.preview}`,
        ok: true,
      };
    }
    if (!info?.configured) return { text: "未配置", ok: false };
    if (info.source === "app") return { text: info.preview, ok: true };
    if (info.source === "config") return { text: `文件 · ${info.preview}`, ok: true };
    return { text: "已配置", ok: true };
  }

  async function openConsole(url: string) {
    if (!bridge?.openExternal) return;
    try {
      await bridge.openExternal(url);
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "无法打开链接");
    }
  }

  function renderCredentials(
    fields: CredentialField[],
    open: boolean,
    setOpen: (v: boolean) => void,
    onUserToggle: () => void,
    cred: { ready: number; total: number; allOk: boolean },
    site?: ProviderConsole,
    title = "API 凭证",
  ) {
    if (!fields.length) return null;
    return (
      <div className={`settings-cred ${open ? "open" : ""}`}>
        <button
          type="button"
          className="settings-cred-toggle"
          onClick={() => {
            onUserToggle();
            setOpen(!open);
          }}
        >
          <span className="settings-cred-toggle-left">
            <ChevronDown size={14} className={open ? "rot" : ""} />
            {title}
          </span>
          <span className={cred.allOk ? "ok-text" : "warn-text"}>
            {cred.allOk
              ? "已配置"
              : cred.total
                ? `${cred.ready}/${cred.total} 项`
                : "—"}
          </span>
        </button>
        {open && (
          <div className="settings-cred-body">
            <div className="settings-fields">
              {fields.map((field) => {
                const st = fieldStatusLabel(field.key);
                return (
                  <label className="field" key={field.key}>
                    <span>
                      {field.label}
                      <em className={st.ok ? "ok-text" : "warn-text"}>
                        {field.optional && !st.ok ? "使用默认值" : st.text}
                      </em>
                    </span>
                    <div className="inline-row">
                      <input
                        type={field.optional ? "text" : "password"}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={
                          st.ok ? "留空保留 · 输入则覆盖" : field.optional ? "dashscope.aliyuncs.com" : "粘贴密钥"
                        }
                        value={secretDrafts[field.key] ?? ""}
                        onChange={(event) =>
                          setSecretDrafts((current) => ({
                            ...current,
                            [field.key]: event.target.value,
                          }))
                        }
                        disabled={!bridge}
                      />
                      {secrets?.fields?.[field.key]?.source === "app" && (
                        <button
                          type="button"
                          className="button ghost small"
                          onClick={() => void clearCredentialKey(field.key)}
                        >
                          清除
                        </button>
                      )}
                    </div>
                    {field.hint && (
                      <small className="field-hint">{field.hint}</small>
                    )}
                  </label>
                );
              })}
            </div>
            <div className="settings-cred-actions">
              {site && bridge?.openExternal && (
                <button
                  type="button"
                  className="button ghost small"
                  title={site.url}
                  onClick={() => void openConsole(site.url)}
                >
                  <ExternalLink size={13} />
                  去申请 · {site.label}
                </button>
              )}
              <button
                type="button"
                className="button primary small"
                disabled={savingSecrets || !bridge}
                onClick={() =>
                  void saveCredentialKeys(fields.map((f) => f.key))
                }
              >
                {savingSecrets ? "保存中…" : "保存凭证"}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  async function runProbe() {
    if (!bridge) return;
    setModelQuery("");
    setAllModels(false);
    setProbing(true);
    setProbe(null);
    try {
      setProbe(await bridge.probeLlm(llmProvider));
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "探测失败");
    } finally {
      setProbing(false);
    }
  }

  async function runAsrTest() {
    if (!bridge) return;
    setAsrTesting(true);
    setAsrTest(null);
    try {
      const result = await bridge.testAsr({
        asrProvider,
        asrModel:
          localMode ? localModelId : asrProvider === "aliyun"
            ? aliyunAsrModel
            : undefined,
        asrLang: localMode || aliyun8k ? undefined : persisted.asrLang || "zh_en",
      });
      setAsrTest(result);
      if (result.ok) {
        onNotify(
          `语音转写「${asrProvider}」测试成功（耗时 ${result.elapsed ?? 0}s）`,
        );
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : "测试失败";
      setAsrTest({
        provider: asrProvider,
        ok: false,
        message: errorMsg,
      });
      onNotify(`语音转写测试失败：${errorMsg}`);
    } finally {
      setAsrTesting(false);
    }
  }

  async function refreshDataInfo() {
    if (!bridge) return;
    try {
      setDataInfo(await bridge.dataInfo());
    } catch {
      /* ignore */
    }
  }

  async function clearData() {
    if (!bridge) return;
    try {
      await meetingNotes.flushAll();
      const result = await bridge.clearAllData();
      if (result.canceled) return;
      clearNotesDrafts();
      onNotify("已清空全部本地数据");
      await refreshDataInfo();
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "清空失败");
    }
  }

  useEffect(() => {
    if (bridge?.getAppVersion) {
      void bridge.getAppVersion().then(setAppVersionInfo).catch(() => {});
    } else if (typeof __APP_VERSION__ !== "undefined") {
      setAppVersionInfo({ version: __APP_VERSION__ });
    }
    if (bridge?.runtimeStatus) {
      void bridge.runtimeStatus().then(setRuntimeStatus).catch(() => {});
    }
    if (!bridge) return;
    void refreshDataInfo();
    void refreshSecrets();
    // 必须一起读：vpStatus 初值是 null，不在挂载时拉一次的话，
    // 重启应用后即便 enroll_me.wav 还在，设置页也会显示「未注册」
    void refreshVoiceprint();
  }, []);

  const displayVersion =
    appVersionInfo?.version ||
    runtimeStatus?.appVersion ||
    __APP_VERSION__;
  const isDesktop = Boolean(bridge);
  const isPackaged = appVersionInfo?.isPackaged;

  function copyVersionDetails() {
    const lines = [
      `软件名称: 实时会议话术助手`,
      `应用版本: V${displayVersion}`,
      `运行模式: ${
        isDesktop
          ? isPackaged
            ? "正式发布版本 (Packaged)"
            : "开发调试版本 (Dev)"
          : "Web 预览模式"
      }`,
      appVersionInfo?.platform
        ? `操作系统: ${appVersionInfo.platform} (${appVersionInfo.arch || "x64"})`
        : "",
      appVersionInfo?.electronVersion
        ? `Electron: v${appVersionInfo.electronVersion}`
        : "",
      appVersionInfo?.nodeVersion
        ? `Node.js: v${appVersionInfo.nodeVersion}`
        : "",
      appVersionInfo?.chromeVersion
        ? `Chromium: v${appVersionInfo.chromeVersion}`
        : "",
      runtimeStatus
        ? `Python 引擎: ${runtimeStatus.pythonReady ? "已就绪" : "未就绪"}`
        : "",
    ].filter(Boolean);

    navigator.clipboard
      .writeText(lines.join("\n"))
      .then(() => onNotify("版本与环境信息已复制到剪贴板"))
      .catch(() => onNotify("复制失败，请手动选择复制"));
  }

  useEffect(() => {
    if (!bridge) return;
    void bridge
      .serviceStatus({
        provider: persisted.llmProvider,
        asrProvider: persisted.asrProvider,
        asrModel: selectedAsrModel(persisted),
      })
      .then(setStatus)
      .catch(() => onNotify("读取服务状态失败"));
  }, [persisted.llmProvider, persisted.asrProvider, persisted.asrModel, persisted.localAsrModel]);

  async function runTest() {
    if (!bridge) return;
    setTesting(true);
    setLlmTest(null);
    try {
      const result = await bridge.testLlm({
        provider: llmProvider,
        model: currentModel || undefined,
        scene: "general",
      });
      setLlmTest(result);
      if (result.ok) {
        onNotify(
          `模型「${currentModel || llmProvider}」连接成功（耗时 ${result.elapsed ?? 0}s）`,
        );
      } else {
        onNotify(
          `模型「${currentModel || llmProvider}」连接失败：${result.message || "请求失败"}`,
        );
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : "测试失败";
      setLlmTest({
        ok: false,
        message: errorMsg,
      });
      onNotify(`模型连接失败：${errorMsg}`);
    } finally {
      setTesting(false);
    }
  }

  const [compareModel, setCompareModel] = useState("");
  const [benchProgress, setBenchProgress] = useState("");
  async function runBench(all: boolean) {
    if (!bridge || benching) return;
    const extra = models.find(m => m.ok && m.model === compareModel && m.model !== currentModel);
    const queue = !all && extra ? [currentModel, extra.model] : [currentModel];
    if (all && !window.confirm("将向每家已配置的供应商发送 4 组模拟会议，可能消耗较多额度并需要数分钟。继续吗？")) return;
    setBenching(true);
    setBench(null);
    try {
      const results: BenchResult["results"] = [];
      for (const [index, model] of queue.entries()) {
        setBenchProgress(all ? "对比供应商中…" : `测速中 ${index + 1}/${queue.length}`);
        const report = await bridge.benchmarkProviders({
          all, provider: llmProvider, model: model || undefined,
          scene: persisted.scene, tone: persisted.responseTone,
        });
        results.push(...report.results);
        if (!report.results.length) onNotify("没有可测试的模型，请检查模型和密钥");
        setBench({ ...report, results: [...results] });
      }
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "测速失败");
    } finally {
      setBenching(false);
    }
  }

  return (
    <div className="page settings-page">
      <header className="page-heading compact settings-hero">
        <div>
          <div className="eyebrow">本机配置</div>
          <h1>设置</h1>
          <p>密钥和声纹仅保存在本机。</p>
        </div>
        <button
          className="button ghost"
          disabled={importingSecrets || !bridge}
          onClick={() => void importFromConfig()}
        >
          {importingSecrets ? "导入中…" : "从 config.py 导入"}
        </button>
      </header>

      <div className="settings-layout">
        <aside className="settings-index" aria-label="设置分组">
          {[
            ["asr", "语音转写"], ["audio", "收音与声纹"],
            ["llm", "生成模型"], ["tips", "话术偏好"],
            ["data", "数据与隐私"], ["about", "关于"],
          ].map(([id, label]) => (
            <button key={id} aria-pressed={settingsTab === id}
              onClick={() => setSettingsTab(id)}>{label}</button>
          ))}
          <p>自动保存，下一场会议生效。</p>
        </aside>

        <div className="settings-stack" data-tab={settingsTab}>
        {/* ── ASR ── */}
        <section className="settings-card" id="settings-asr">
          <header className="settings-card-head">
            <div>
              <span className="settings-card-kicker">语音识别</span>
              <h2>实时转写</h2>
            </div>
            <span className={asrReady ? "verified-tag" : "missing-badge"}>
              {asrReady ? "就绪" : localMode ? "待安装" : "待配置"}
            </span>
          </header>

          <div className="settings-row">
            <label className="field grow">
              <span>供应商</span>
              <select
                value={asrProvider}
                onChange={(e) => chooseAsr(e.target.value)}
                disabled={!bridge}
              >
                {asrOptions.map((id) => (
                  <option key={id} value={id}>
                    {ASR_LABELS[id] || id}
                  </option>
                ))}
              </select>
            </label>
            {asrProvider === "aliyun" && (
              <label className="field grow">
                <span>转写模型</span>
                <select
                  value={aliyunAsrModel}
                  onChange={(e) => {
                    setAsrTest(null);
                    onChange({
                      ...persisted,
                      asrModel: e.target.value,
                    });
                  }}
                  disabled={!bridge}
                  title="选择阿里云实时语音转写模型"
                >
                  {ALIYUN_ASR_MODELS.filter(m => m.id !== ALIYUN_ASR_8K_MODEL || m.id === aliyunAsrModel).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {localMode && (
              <label className="field grow">
                <span>转写模型</span>
                <select
                  value={localModels.length ? localModelId : ""}
                  onChange={(e) => {
                    setAsrTest(null);
                    onChange({ ...persisted, localAsrModel: e.target.value });
                  }}
                  disabled={!localModels.length}
                >
                  {!localModels.length && <option value="">正在读取模型</option>}
                  {localModels.map((model) => (
                    <option key={model.id} value={model.id}>{model.label}</option>
                  ))}
                </select>
              </label>
            )}
            {!localMode && !aliyun8k && (
              <label className="field grow">
                <span>识别语种</span>
                <select
                  value={persisted.asrLang || "zh_en"}
                  onChange={(e) =>
                    onChange({
                      ...persisted,
                      asrLang: e.target.value as "zh" | "en" | "zh_en",
                    })
                  }
                  disabled={!bridge}
                  title="限制自动识语种，避免串出日文等"
                >
                  <option value="zh">中文</option>
                  <option value="en">英文</option>
                  <option value="zh_en">中英混用</option>
                </select>
              </label>
            )}
            <div className="field settings-action-field">
              <span>{localMode ? "本地推理" : "连通性"}</span>
              <div className="inline-row">
                <button
                  className="button secondary small"
                  onClick={() => void runAsrTest()}
                  disabled={asrTesting || !bridge || (localMode && !asrReady)}
                >
                  {asrTesting ? "测试中…" : localMode ? "测试模型" : "测试连接"}
                </button>
                {asrTest?.ok && (
                  <span className="ok-text">✓ {asrTest.elapsed}s</span>
                )}
              </div>
            </div>
          </div>
          {asrTest && !asrTest.ok && (
            <p className="warn-text" role="status">{asrTest.message || "转写测试失败"}</p>
          )}
          <div className="local-asr-models">
              <label className="field">
                <span>会后转写模型</span>
                <select
                  value={persisted.postMeetingAsrModel || ""}
                  onChange={(e) => onChange({ ...persisted, postMeetingAsrModel: e.target.value })}
                  disabled={!bridge}
                >
                  <option value="">关闭自动重新转写</option>
                  <optgroup label="阿里云录音文件转写">
                    {ALIYUN_FILE_ASR_MODELS.filter(m => !m.id.includes("8k") || m.id === persisted.postMeetingAsrModel).map((model) => (
                      <option key={model.id} value={model.id}>{model.label}</option>
                    ))}
                  </optgroup>
                  {localModels.length > 0 && (
                    <optgroup label="本地模型">
                      {localModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.label}{model.installed ? "" : "（待安装）"}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <small className="field-hint">
                  {cloudPostAsr
                    ? "会议结束后自动将录音上传到百炼临时存储。线上会议的麦克风和系统音轨分别转写，额度与计费以百炼为准。"
                    : "可独立选择会后模型。转写完成后，可在历史详情切换实时版和会后版。"}
                </small>
              </label>
              {cloudPostAsr && asrProvider !== "aliyun" && renderCredentials(
                postAsrFields,
                postAsrCredOpen,
                setPostAsrCredOpen,
                () => {},
                fieldsReady(postAsrFields),
                ASR_CONSOLE.aliyun,
                "阿里云会后转写凭证",
              )}
              <p>本地模型可供实时转写和会后转写分别选用。</p>
              {localModelsError && <p className="warn-text">无法读取本地模型状态</p>}
              {localModels.map((model) => {
                const busy = Boolean(model.action || localAction[model.id]);
                return (
                  <div className="local-asr-model" key={model.id}>
                    <div>
                      <strong>{model.label}</strong>
                      <small>{model.description} · {formatBytes(model.sizeBytes)}</small>
                      {model.action === "installing" && (
                        <div className="local-asr-download" aria-live="off">
                          <progress max={model.sizeBytes} value={model.downloadedBytes} aria-label={`${model.label} 安装进度`} />
                          <small>{formatBytes(model.downloadedBytes)} / {formatBytes(model.sizeBytes)}</small>
                        </div>
                      )}
                    </div>
                    <div className="inline-row">
                      {model.inUse && <small>使用中</small>}
                      {model.installed || model.hasDownload ? (
                        <button
                          className="button secondary small"
                          disabled={busy || model.inUse}
                          onClick={() => void manageLocalModel(model, false)}
                        >
                          {model.action === "removing" ? "卸载中…" : "卸载"}
                        </button>
                      ) : null}
                      {!model.installed && model.action !== "removing" && (
                        <button
                          className="button secondary small"
                          disabled={busy || model.inUse}
                          onClick={() => void manageLocalModel(model, true)}
                        >
                          {model.action === "installing" ? "安装中…" : model.hasDownload ? "继续安装" : "安装"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
          {(() => {
            const glossary = ASR_GLOSSARY_SUPPORT[asrProvider] || {
              readsLibrary: false,
              note: "本版不会读取本地专有名词库",
            };
            return (
              <p
                className={`glossary-asr-note ${
                  glossary.readsLibrary ? "is-supported" : "is-unsupported"
                }`}
              >
                <strong>
                  {glossary.readsLibrary
                    ? "当前转写会使用专有名词库"
                    : "当前转写不会使用专有名词库"}
                </strong>
                <span>{glossary.note}</span>
                <span>词库在左侧「专有名词」页维护；不使用时词仍保留，仅本场不生效。</span>
              </p>
            );
          })()}
          {!localMode && <details className="settings-explanation">
            <summary>识别语种如何映射到不同供应商？</summary>
            <p>
              默认中英混用。不设语种时部分模型会自动识别，实测可能串出日文等。
              映射关系：阿里 language_hints · 讯飞 lang · 火山 language · 腾讯引擎 ·
              MiMo asr_options.language（混说仅 auto）。
            </p>
          </details>}

          {renderCredentials(
            asrFields,
            asrCredOpen,
            setAsrCredOpen,
            () => setUserToggledAsrCred(true),
            asrCred,
            ASR_CONSOLE[asrProvider],
          )}
        </section>

        {/* ── 音频前处理（实验性） ── */}
        <section className="settings-card" id="settings-dsp">
          <header className="settings-card-head">
            <div>
              <span className="settings-card-kicker">实验性功能</span>
              <h2>音频采集与收音优化</h2>
            </div>
            <span
              className={
                persisted.audioHpfEnabled || persisted.audioAgcEnabled
                  ? "verified-tag"
                  : "local-tag"
              }
            >
              {persisted.audioHpfEnabled || persisted.audioAgcEnabled
                ? "已开启优化"
                : "默认原声"}
            </span>
          </header>
          <p className="muted" style={{ marginTop: 0 }}>
            针对复杂线下会议室（空调风噪、离电脑较远的轻声发言等）提供的纯本地实时音频前处理（DSP）。
          </p>

          <div className="settings-row">
            <label className="field grow">
              <span>抗低频风噪（130Hz 高通滤波）</span>
              <select
                value={persisted.audioHpfEnabled ? "on" : "off"}
                onChange={(e) =>
                  onChange({
                    ...persisted,
                    audioHpfEnabled: e.target.value === "on",
                  })
                }
                disabled={!bridge}
              >
                <option value="off">关闭（原始频响）</option>
                <option value="on">开启（推荐：滤除空调低频轰鸣与震动）</option>
              </select>
            </label>

            <label className="field grow">
              <span>平滑动态增益（软件 AGC 与软限幅）</span>
              <select
                value={persisted.audioAgcEnabled ? "on" : "off"}
                onChange={(e) =>
                  onChange({
                    ...persisted,
                    audioAgcEnabled: e.target.value === "on",
                  })
                }
                disabled={!bridge}
              >
                <option value="off">关闭（原始音量）</option>
                <option value="on">开启（推荐：动态补偿远距离微弱发言）</option>
              </select>
            </label>
          </div>

          <details className="settings-explanation">
            <summary>如何选择收音优化选项？</summary>
            <p>
              <strong>130Hz 高通滤波</strong>：适合在有空调送风或风扇机械震动的办公室开启。实测可提升信噪比约 +1.9dB，不影响人声基频。
              <br />
              <strong>平滑动态增益（AGC）</strong>：适合线下多人会议且部分参会人距离麦克风较远（音量偏小）的场景。自动平滑提升轻声音量，同时软限幅防爆音。
            </p>
          </details>
        </section>

        {/* ── 声纹认我 D1 ── */}
        <section className="settings-card" id="settings-voiceprint">
          <header className="settings-card-head">
            <div>
              <span className="settings-card-kicker">线下会议</span>
              <h2>本地声纹认「我」</h2>
            </div>
            <span className={vpStatus?.ok ? "verified-tag" : "missing-badge"}>
              {vpStatus?.ok
                ? `${vpStatus.sampleCount ?? 1} 段 · ${vpStatus.totalSeconds ?? vpStatus.seconds ?? "?"}s`
                : "未注册"}
            </span>
          </header>
          <p className="muted" style={{ marginTop: 0 }}>
            线上会议按音源区分，麦克风是「我」，系统声音是「对方」，无需录声纹。
            线下共用麦克风时，可录一次自己的声音，以后自动复用。
          </p>
          <div className="settings-row">
            <label className="field grow">
              <span>开会时启用</span>
              <select
                value={persisted.voiceprintEnabled === false ? "off" : "on"}
                onChange={(e) =>
                  onChange({
                    ...persisted,
                    voiceprintEnabled: e.target.value === "on",
                  })
                }
                disabled={!bridge}
              >
                <option value="on">启用（有注册文件时自动加载）</option>
                <option value="off">关闭</option>
              </select>
            </label>
          </div>
          <details className="settings-explanation">
            <summary>高级选项 · 识别灵敏度</summary>
            <label className="field">
              <span>匹配阈值 {Number(persisted.meThreshold ?? 0.65).toFixed(2)} · 经常把别人认成我时调高</span>
              <input type="range" min={0.4} max={0.85} step={0.01}
                value={persisted.meThreshold ?? 0.65}
                onChange={e => onChange({ ...persisted, meThreshold: Number(e.target.value) })}
                disabled={!bridge} />
            </label>
          </details>
          <div className="settings-primary-action">
            <div>
              <strong>{vpStatus?.ok ? "已保存本机声纹" : "首次录制"}</strong>
              <span>{vpStatus?.ok ? "换麦克风或经常认错时再补录。" : "使用开会时的麦克风，正常说话 10 秒。"}</span>
            </div>
            <button
              className="button primary"
              onClick={() => void runEnrollVoiceprint()}
              disabled={vpBusy || !bridge}
            >
              {vpBusy
                ? "处理中…"
                : vpStatus?.ok
                  ? "补录 10 秒"
                  : "录制 10 秒"}
            </button>
          </div>
          {vpStatus?.ok && (
            <details className="settings-maintenance">
              <summary>
                查看和管理声纹样本
              </summary>
              <div>
                {!!vpStatus.samples?.length && (
                  <div className="voiceprint-sample-list">
                    {vpStatus.samples.map((sample) => (
                      <span key={sample.path} title={sample.path}>
                        第 {sample.index} 段
                        <em>{sample.seconds}s</em>
                      </span>
                    ))}
                  </div>
                )}
                <div className="settings-maintenance-actions">
                <button
                  className="button ghost small"
                  onClick={() => void removeLastVoiceprintSample()}
                  disabled={vpBusy || !bridge}
                  title="某段录砸了（音量低/被打断）不必全部重来"
                >
                  删除最后一段
                </button>
                <button
                  className="button ghost small danger"
                  onClick={() => void clearVoiceprint()}
                  disabled={vpBusy || !bridge}
                >
                  全部清除
                </button>
                </div>
              </div>
            </details>
          )}

          {vpMsg && (
            <p className="muted" style={{ marginBottom: 0 }}>
              {vpMsg}
            </p>
          )}
        </section>

        {/* ── LLM ── */}
        <section className="settings-card" id="settings-llm">
          <header className="settings-card-head">
            <div>
              <span className="settings-card-kicker">话术建议</span>
              <h2>生成模型</h2>
            </div>
            <span
              className={
                status?.llm.ok || llmCred.allOk
                  ? "verified-tag"
                  : "missing-badge"
              }
            >
              {status?.llm.ok || llmCred.allOk ? "就绪" : "待配置"}
            </span>
          </header>

          <div className="settings-row">
            <label className="field grow">
              <span>供应商</span>
              <select
                value={llmProvider}
                onChange={(e) => chooseLlm(e.target.value)}
                disabled={!bridge}
              >
                {llmOptions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field grow">
              <span>模型</span>
              <div className="inline-row model-row">
                <span className="mono model-chip" title={currentModel}>
                  {currentModel || "默认"}
                </span>
                <button
                  className="button ghost small"
                  onClick={() => void runProbe()}
                  disabled={probing || !bridge}
                >
                  {probing ? "探测中…" : "探测可用模型"}
                </button>
              </div>
              {llmProvider === "gemini" && !/flash/i.test(currentModel) && (
                <small className="field-hint">会中经常超时？可在模型目录中选择 Flash 或 Flash Lite，再用下方的建议测速对比。</small>
              )}
            </label>
          </div>

          {renderCredentials(
            llmFields,
            llmCredOpen,
            setLlmCredOpen,
            () => setUserToggledLlmCred(true),
            llmCred,
            LLM_CONSOLE[llmProvider],
          )}

          {probe && (
            <div className="settings-model-picker">
              <header>
                <div>
                  <strong>{query ? "搜索结果" : allModels ? "全部模型" : "会议常用模型"}</strong>
                  <span>优先显示稳定的对话模型。可在下方测速区选择另一款模型对比。</span>
                </div>
                <small>{visibleModels.length} / {models.length}</small>
              </header>
              <div className="settings-row">
                <label className="field grow"><input type="search" aria-label="搜索全部模型" placeholder="搜索全部模型名称"
                  value={modelQuery} onChange={e => setModelQuery(e.target.value)} /></label>
                <button className="button ghost small" onClick={() => { setModelQuery(""); setAllModels(!allModels); }}>
                  {allModels ? "只看常用" : "全部模型"}
                </button>
              </div>
              {models.length > 0 && !visibleModels.length && <p>没有匹配的模型，请调整搜索或查看全部。</p>}
              <div className="model-choice-list" role="radiogroup" aria-label="可用模型">
                {visibleModels.map((result) => {
                  const selected = currentModel === result.model;
                  return (
                    <button
                      className={`model-choice ${selected ? "selected" : ""}`}
                      key={result.model}
                      disabled={!result.ok}
                      onClick={() => chooseModel(result.model)}
                      role="radio"
                      aria-checked={selected}
                    >
                      <span className="mono">{result.model}</span>
                      <small>
                        {!result.ok
                          ? "当前不可用"
                          : result.verified
                            ? `已验证 ${result.elapsed}s`
                            : "未验证"}
                      </small>
                      <em>
                        {selected ? (
                          <>
                            <Check size={12} /> 当前模型
                          </>
                        ) : result.ok ? (
                          "选用"
                        ) : (
                          "不可用"
                        )}
                      </em>
                    </button>
                  );
                })}
              </div>
              {probe.ok ? (
                <details className="model-probe-note">
                  <summary>
                    {probe.source === "catalog"
                      ? "目录模型为什么还需要单独测试？"
                      : "为什么不能按这里的耗时选择最快模型？"}
                  </summary>
                  <p>
                    {probe.source === "catalog"
                      ? "目录只说明供应商把模型提供给当前密钥，不保证该模型支持本应用使用的对话接口。选中后可点击下方“测试连接”验证。"
                      : "这里只发送一句最短测试语，用来确认模型名和密钥可用；不代表真实建议速度。真实建议还需读取会议上下文和知识库，实测可能相差 10 倍以上。"}
                  </p>
                </details>
              ) : (
                <p className="bench-note">
                  {probe.message || "没有可用模型，请先配置密钥。"}
                </p>
              )}
              {probe.source === "fallback" && probe.discoveryError && (
                <p className="bench-note">
                  未能读取供应商动态目录，已回退到内置候选：{probe.discoveryError}
                </p>
              )}
            </div>
          )}

          <div className="settings-tool-groups">
            <section>
              <div>
                <strong>连接验证</strong>
                <span>检查当前供应商、密钥和模型能否正常返回内容。</span>
              </div>
              <button
                className="button secondary small"
                onClick={() => void runTest()}
                disabled={testing || !bridge}
              >
                {testing ? "测试中…" : "测试连接"}
              </button>
              {llmTest && (
                <small
                  className={
                    llmTest.ok ? "ok-text" : "warn-text"
                  }
                >
                  {llmTest.ok
                    ? `连接正常 · ${llmTest.elapsed}s（仅验证连接）`
                    : llmTest.hint || llmTest.message?.slice(0, 48)}
                </small>
              )}
            </section>
            <section>
              <div>
                <strong>会议建议测速</strong>
                <span>每款 4 轮，使用约千字模拟对话、示例资料和当前场景，生成 3 条建议。消耗 API 额度，不发送会议记录或自定义提示词。</span>
                {models.some(m => m.ok && m.model !== currentModel) && (
                  <label className="field">
                    <select aria-label="同供应商对比模型" disabled={benching} value={compareModel} onChange={e => setCompareModel(e.target.value)}>
                      <option value="">仅测当前模型</option>
                      {models.filter(m => m.ok && m.model !== currentModel).map(m =>
                        <option key={m.model} value={m.model}>对比 {m.model}</option>)}
                    </select>
                  </label>
                )}
              </div>
              <div className="settings-tool-actions">
                <button
                  className="button secondary small"
                  onClick={() => void runBench(false)}
                  disabled={benching || !bridge}
                >
                  <Gauge size={14} />
                  {benching ? benchProgress : compareModel ? "对比两款模型" : "测当前模型"}
                </button>
                <button
                  className="text-button"
                  onClick={() => void runBench(true)}
                  disabled={benching || !bridge}
                  title="遍历所有已配置密钥的供应商，用于选型对比"
                >
                  对比全部供应商
                </button>
              </div>
            </section>
          </div>

          {status?.llm.message && !status.llm.ok && (
            <div className="inline-error tight">{status.llm.message}</div>
          )}

          {bench && (
            <div className="settings-panel">
              <div className="settings-panel-title">
                {bench.scope === "all" ? "各家默认模型" : "会议模拟测速"}
              </div>
              <div className="bench-table compact meeting-bench">
                <div className="bench-row head">
                  <span>模型</span><span>均值</span><span>最慢</span><span>超时率</span><span>通过</span><span>评分</span>
                </div>
                {bench.results.map(row => (
                  <div className={`bench-row ${row.passed === row.samples && (row.max ?? Infinity) < bench.targetSeconds ? "good" : ""}`}
                    key={row.provider + row.model}>
                    <span>{row.label} · {row.model}</span>
                    <span>{row.avg}s</span><span>{row.max}s</span>
                    <span>{Math.round(row.timeouts / row.samples * 100)}%</span>
                    <span>{row.passed}/{row.samples}</span><span>{row.score}/100</span>
                  </div>
                ))}
              </div>
              <p className="bench-note">
                计时含重试和失败等待。按引用、可读性、承诺风险等规则评分，未生成记 0 分。自动评分不能替代人工核实。
              </p>
            </div>
          )}
        </section>

        {/* ── 检索 / 触发 ── */}
        <div className="settings-two-col" id="settings-retrieval">
          <section className="settings-card">
            {/* 诊断进程尚未返回时不能把空状态误报成云端检索。 */}
            <header className="settings-card-head">
              <div>
                <span className="settings-card-kicker">知识库</span>
                <h2>检索</h2>
              </div>
              <span className="local-tag">
                {!retrieval
                  ? "状态未读取"
                  : retrieval.backend === "local"
                    ? "本地"
                    : "云端"}
              </span>
            </header>
            <p className="settings-static">
              <strong>{retrieval?.label || "正在读取知识库状态…"}</strong>
              <span>{retrieval?.note || "请稍候，或检查本机服务状态"}</span>
            </p>
          </section>

          <section className="settings-card">
            <header className="settings-card-head">
              <div>
                <span className="settings-card-kicker">会议中</span>
                <h2>建议触发</h2>
              </div>
            </header>
            <div className="settings-row">
              <label className="field grow">
                <span>对方停顿多久后给建议</span>
                <select
                  value={persisted.silenceSeconds}
                  onChange={(event) =>
                    onChange({
                      ...persisted,
                      silenceSeconds: Number(event.target.value),
                    })
                  }
                >
                  <option value={1.5}>1.5 秒（最快）</option>
                  <option value={2}>2 秒</option>
                  <option value={3}>3 秒（推荐）</option>
                  <option value={5}>5 秒（最稳）</option>
                </select>
              </label>
              <label className="field grow">
                <span>每次条数</span>
                <select
                  value={persisted.suggestionCount}
                  onChange={(event) =>
                    onChange({
                      ...persisted,
                      suggestionCount: Number(event.target.value),
                    })
                  }
                >
                  <option value={2}>2 条</option>
                  <option value={3}>3 条</option>
                </select>
              </label>
            </div>
            <p className="hint-text trigger-hint">
              从收到转写后开始计时。自动建议间隔至少 20 秒，可随时手动获取。
            </p>
          </section>
        </div>

        {/* ── 应答风格（话术人设） ── */}
        <section className="settings-card" id="settings-response-tone">
          <header className="settings-card-head">
            <div>
              <span className="settings-card-kicker">建议话术</span>
              <h2>应答风格（话术人设）</h2>
            </div>
            <span className="local-tag">
              {RESPONSE_TONE_META[persisted.responseTone || "direct"]?.short || "直率务实"}
            </span>
          </header>
          <div className="scene-picker" role="radiogroup" aria-label="应答风格配置" style={{ marginBottom: 12 }}>
            {(
              Object.entries(RESPONSE_TONE_META) as Array<
                [ResponseTone, (typeof RESPONSE_TONE_META)[ResponseTone]]
              >
            ).map(([tone, meta]) => (
              <button
                key={tone}
                type="button"
                className={
                  (persisted.responseTone || "direct") === tone ? "active" : ""
                }
                onClick={() => onChange({ ...persisted, responseTone: tone })}
                role="radio"
                aria-checked={(persisted.responseTone || "direct") === tone}
              >
                <strong>{meta.short}</strong>
                <small>{meta.description}</small>
              </button>
            ))}
          </div>
          {persisted.responseTone === "custom" && (
            <div className="settings-row" style={{ marginTop: 8 }}>
              <label className="field grow">
                <span>自定义风格补充要求</span>
                <input
                  value={persisted.customTonePrompt || ""}
                  placeholder="例如：我是技术总监，说话直接点，优先挑高可用和扩展性漏洞"
                  onChange={(event) =>
                    onChange({
                      ...persisted,
                      customTonePrompt: event.target.value,
                    })
                  }
                />
              </label>
            </div>
          )}
          <p className="hint-text trigger-hint">
            <strong>直率务实</strong>适合产研内部评审、技术过会与日常站会，输出极简干货且杜绝客套；
            <strong>商务稳健</strong>适合对外客户沟通与谈判；<strong>敏锐质询</strong>注重找茬把关；<strong>温和协调</strong>注重化解分歧。
            <br />
            无论选择何种风格，事实型内容始终严格依据知识库，严禁编造。
          </p>
        </section>

        {/* ── 数据 ── */}
        <section className="settings-card" id="settings-data">
          <header className="settings-card-head">
            <div>
              <span className="settings-card-kicker">隐私</span>
              <h2>本机数据</h2>
            </div>
            <span className="local-tag">不上传</span>
          </header>
          <div className="settings-row">
            <div className="field grow">
              <span>数据目录</span>
              <div className="settings-readonly-box mono" title={dataInfo?.root || "…"}>
                {dataInfo?.root || "…"}
              </div>
            </div>
            <div className="field">
              <span>占用</span>
              <div className="settings-readonly-box mono">
                {dataInfo
                  ? `${formatBytes(dataInfo.dbBytes)} · 录音 ${dataInfo.audioCount}`
                  : "—"}
              </div>
            </div>
          </div>
          <div className="settings-toolbar">
            <button
              className="button secondary small"
              onClick={() => void bridge?.revealDataFolder()}
              disabled={!bridge}
            >
              打开目录
            </button>
            <button
              className="button ghost small danger"
              onClick={() => void clearData()}
              disabled={!bridge}
            >
              清空数据
            </button>
          </div>
          <p className="settings-footnote">
            转写与建议会调用云服务；知识库文档为路径引用，清空不会删除原文件。
          </p>
        </section>

        {/* ── 版本与关于 ── */}
        <section className="settings-card" id="settings-about">
          <header className="settings-card-head">
            <div>
              <span className="settings-card-kicker">客户端信息</span>
              <h2>版本与关于</h2>
            </div>
            <span className="local-tag">
              V{displayVersion}
            </span>
          </header>
          <div className="settings-meta-grid">
            <div className="settings-meta-card">
              <span className="settings-meta-label">当前软件版本</span>
              <div className="settings-meta-value highlight">
                <span className="version-tag">V{displayVersion}</span>
              </div>
            </div>

            <div className="settings-meta-card">
              <span className="settings-meta-label">发布通道 / 运行类型</span>
              <div className="settings-meta-value">
                <span>
                  {isDesktop
                    ? isPackaged
                      ? "正式发布版本 (Packaged)"
                      : "开发测试版本 (Dev)"
                    : "Web 预览模式"}
                </span>
              </div>
            </div>

            <div className="settings-meta-card">
              <span className="settings-meta-label">系统与运行环境</span>
              <div className="settings-meta-value mono">
                {appVersionInfo?.platform
                  ? `${appVersionInfo.platform} (${appVersionInfo.arch || "x64"}) · Electron ${appVersionInfo.electronVersion || ""}`
                  : "浏览器运行环境"}
              </div>
            </div>

            <div className="settings-meta-card">
              <span className="settings-meta-label">Python 核心引擎</span>
              <div className="settings-meta-value">
                <span className={`status-indicator ${runtimeStatus?.pythonReady ? "ok" : "warn"}`}>
                  <span className="status-dot" />
                  {runtimeStatus?.pythonReady ? "已就绪" : isDesktop ? "未就绪" : "未连接"}
                </span>
              </div>
            </div>
          </div>

          <div className="settings-toolbar" style={{ marginTop: 14 }}>
            <button
              type="button"
              className="button secondary small"
              onClick={copyVersionDetails}
            >
              <Copy size={13} />
              复制版本诊断信息
            </button>
          </div>
          <p className="settings-footnote">
            经常切换测试版本和正式版本时，可一键复制完整诊断信息（包含版本、通道、操作系统及引擎状态），以便在反馈问题时精准定位。
          </p>
        </section>
        </div>
      </div>
    </div>
  );
}
