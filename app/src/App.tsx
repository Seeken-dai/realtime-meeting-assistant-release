import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppRail,
  ConfirmModal,
  ToastBanner,
  WindowTitleBar,
  audioLevelStore,
  useToastQueue,
} from "./components";
import type {
  ActiveMeetingIndicator,
  PlaybackBoostValue,
  RailMeetingState,
  ToastSeverity,
} from "./components";
import {
  DEFAULT_PERSISTED_STATE,
  LOCAL_ASR_DEFAULT_MODEL,
  SCENE_META,
  generateDefaultMeetingTitle,
  getLlmProviderMeta,
  preferredOtherSpeakerId,
} from "./constants";
import { createDemoData, createDemoWorkspace } from "./demo";
import { buildMeetingDelta } from "./meeting-incremental";
import { meetingNotes } from "./meeting-notes";
import { shouldAutoApplySceneRecommendation } from "./meeting-scene";
import { meetingStartupAction } from "./meeting-startup";
import { ProjectDocumentRequestGate } from "./project-document-scope";
import { FloatingStrategyWindow } from "./screens/FloatingStrategyWindow";
import { HistoryDetailScreen } from "./screens/HistoryDetailScreen";
import type { DiarizeMeetingOptions } from "./screens/HistoryDetailScreen";
import { HistoryScreen } from "./screens/HistoryScreen";
import { HomeScreen } from "./screens/HomeScreen";
import type { SettingsTabId } from "./screens/HomeScreen";
import { KnowledgeHubScreen } from "./screens/KnowledgeHubScreen";
import type { KnowledgeHubTab } from "./screens/KnowledgeHubScreen";
import { MeetingScreen } from "./screens/MeetingScreen";
import type { LiveMeetingStatus } from "./screens/MeetingScreen";
import { PrepareScreen } from "./screens/PrepareScreen";
import type { PrepareMeetingDraft } from "./screens/PrepareScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import type { VoiceprintEnrollState } from "./screens/SettingsScreen";
import {
  RESPONSE_TONE_META,
  type BackgroundTaskInfo,
  type DesktopBridge,
  type InputDevice,
  type KnowledgeDocument,
  type LocalAsrModelStatus,
  type MeetingDocument,
  type MeetingEvent,
  type MeetingRecord,
  type MeetingScene,
  type PersistedState,
  type Project,
  type ResponseTone,
  type RewriteSuggestionMode,
  type RuntimeConfigSnapshot,
  type SceneRecommendation,
  type Screen,
  type ServiceStatus,
  type SpeakerProfile,
  type Suggestion,
  type SuggestionBatch,
  type SuggestionContextRange,
  type TranscriptItem,
  type TranscriptVersionKind,
} from "./types";

type MeetingStartOptions = Parameters<DesktopBridge["startMeeting"]>[0];

interface LastMeetingConfig {
  meetingMode: "in_person" | "online";
  scene: MeetingScene;
  asrLang: "zh" | "en" | "zh_en";
  responseTone: PersistedState["responseTone"];
  customTonePrompt: string;
  projectId: string | null;
  docIds: string[];
}

interface PendingRootConfirm {
  title: string;
  description: string;
  detail?: string;
  confirmLabel: string;
  variant: "primary" | "warning" | "danger";
  action: () => void | Promise<void>;
}

const DEMO_AUDIO_SECONDS = 48;
const DEMO_AUDIO_WINDOWS: Array<[number, number]> = [
  [2, 8.4],
  [18.5, 24.2],
  [34.8, 42.1],
  [42.6, 45.2],
  [56.8, 59.5],
];

const INITIAL_ENROLL_STATE: VoiceprintEnrollState = {
  active: false,
  elapsed: 0,
  total: 20,
  level: 0,
};

function mergePersistedState(saved?: Partial<PersistedState> | null): PersistedState {
  const next: PersistedState = {
    ...DEFAULT_PERSISTED_STATE,
    ...(saved || {}),
  };
  if (saved?.postMeetingAsrModel === "") next.postMeetingAsrEnabled = false;
  if (!next.responseTone) next.responseTone = "direct";
  if (!next.theme) next.theme = "light";
  if (!next.asrProvider) next.asrProvider = "aliyun";
  if (next.asrProvider === "aliyun" && !next.asrModel) {
    next.asrModel = "paraformer-realtime-v2";
  }
  if (!next.llmProvider) next.llmProvider = "aliyun";
  if (next.silenceSeconds == null || next.silenceSeconds <= 0) {
    next.silenceSeconds = 3;
  }
  if (next.suggestionCount == null || next.suggestionCount <= 0) {
    next.suggestionCount = 3;
  }
  return next;
}

function selectedAsrModelOf(persisted: PersistedState): string | undefined {
  if (persisted.asrProvider === "local") {
    return persisted.localAsrModel || LOCAL_ASR_DEFAULT_MODEL;
  }
  if (!persisted.asrProvider || persisted.asrProvider === "aliyun") {
    return persisted.asrModel || "paraformer-realtime-v2";
  }
  return undefined;
}

function createFreshDraft(
  persisted: PersistedState,
  modeOverride?: "in_person" | "online",
): PrepareMeetingDraft {
  return {
    title: generateDefaultMeetingTitle(),
    meetingMode: modeOverride || persisted.meetingMode || "in_person",
    scene: "general",
    asrLang: persisted.asrLang || "zh_en",
    responseTone: persisted.responseTone || "direct",
    customTonePrompt: persisted.customTonePrompt || "",
  };
}

function buildRuntimeConfigSnapshot(
  persisted: PersistedState,
  draft: PrepareMeetingDraft,
  serviceStatus: ServiceStatus | null,
  hotwordsStatus: MeetingRecord["hotwords"] | null | undefined,
): RuntimeConfigSnapshot {
  const asrProvider =
    persisted.asrProvider || serviceStatus?.asr.provider || "aliyun";
  const asrModel = selectedAsrModelOf(persisted);
  const llmProvider =
    persisted.llmProvider || serviceStatus?.llm.provider || "aliyun";
  const llmModel =
    llmProvider === "custom"
      ? persisted.customLlmModel || serviceStatus?.llm.model || ""
      : persisted.llmModel ||
        serviceStatus?.llm.model ||
        getLlmProviderMeta(llmProvider).defaultModel;
  const asrLang =
    asrProvider === "local"
      ? "auto"
      : draft.asrLang || persisted.asrLang || "zh_en";
  const tone = draft.responseTone || persisted.responseTone || "direct";

  return {
    provider: llmProvider,
    model: llmModel,
    asrProvider,
    asrModel,
    asrLang,
    timeoutSeconds: llmProvider === "gemini" ? 22 : 12,
    suggestionCount: persisted.suggestionCount,
    silenceSeconds: persisted.silenceSeconds,
    responseTone: tone,
    customTonePrompt:
      tone === "custom"
        ? draft.customTonePrompt ?? persisted.customTonePrompt ?? ""
        : "",
    glossaryStatus: hotwordsStatus?.status || "pending",
    glossaryCount: hotwordsStatus?.count || 0,
  };
}

function formatMeetingStartupError(event: MeetingEvent): string {
  const detail = String(event.message || "").trim();
  const stage = String(event.stage || "");
  const descriptions: Record<string, { title: string; action: string }> = {
    microphone: {
      title: "麦克风启动失败",
      action: "请确认设备已连接、未被其它程序独占，并在会前页重新测试麦克风。",
    },
    system_audio: {
      title: "系统声音捕获失败",
      action:
        "请确认会议软件使用 Windows 当前默认播放设备；切换耳机或扬声器后需重新开始会议。",
    },
    asr_credentials: {
      title: "语音转写服务启动失败",
      action: "请到设置 → 实时转写检查供应商、凭证与开通状态。",
    },
    asr_service: {
      title: "语音转写服务连接失败",
      action: "请检查网络与语音转写服务状态；录音尚未开始，修正后可重新开始。",
    },
    llm_credentials: {
      title: "对话模型启动失败",
      action: "请到设置 → 对话模型检查供应商、模型名与 API 密钥。",
    },
    llm_service: {
      title: "对话模型初始化失败",
      action: "请检查模型配置与网络连通性。",
    },
    model_load: {
      title: "本地模型或知识库加载失败",
      action: "请检查本地离线模型是否已完整安装；若仅影响声纹，可在设置中关闭声纹后重试。",
    },
    voiceprint: {
      title: "声纹识别暂不可用",
      action: "本场将回退到普通说话人逻辑；会后仍可人工改名和改派。",
    },
    recording_file: {
      title: "录音文件写入失败",
      action: "转写与建议可继续，但本场可能没有可回放录音，请检查数据目录权限。",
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
      action: "请检查设置中的服务状态后重试。",
    },
  };
  const description = descriptions[stage] || {
    title: "会议启动失败",
    action: "请根据提示检查设置后重试。",
  };
  return `${description.title}${detail ? `：${detail}` : ""} ${description.action}`;
}

function matchPreferredDevice(
  list: InputDevice[],
  savedName?: string,
  savedIndex?: number,
): InputDevice | undefined {
  if (!list.length) return undefined;
  if (savedName) {
    const byName = list.find((d) => d.name === savedName);
    if (byName) return byName;
  }
  if (savedIndex !== undefined) {
    const byIndex = list.find((d) => d.index === savedIndex);
    if (byIndex) return byIndex;
  }
  return list.find((d) => d.isDefault) || list[0];
}

export function App() {
  const params = new URLSearchParams(window.location.search);
  const isFloating =
    params.get("mode") === "floating" || params.get("window") === "floating";
  return isFloating ? <FloatingStrategyWindow /> : <MainApp />;
}

function MainApp() {
  const isDesktop = Boolean(window.meetingCopilot);
  const demoWorkspaceRef = useRef<ReturnType<typeof createDemoWorkspace> | null>(
    null,
  );
  if (!isDesktop && !demoWorkspaceRef.current) {
    demoWorkspaceRef.current = createDemoWorkspace();
  }
  const demoWorkspace = demoWorkspaceRef.current;

  const { toasts, notify: pushToast, dismiss: dismissToast } = useToastQueue(4);
  const notify = useCallback(
    (message: string, severity: ToastSeverity = "info") => {
      pushToast(message, severity);
    },
    [pushToast],
  );

  // Navigation & sub-tabs
  const [screen, setScreenState] = useState<Screen>("home");
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>("asr");
  const [knowledgeTab, setKnowledgeTab] = useState<KnowledgeHubTab>("projects");

  const setScreen = useCallback(
    (next: Screen) => {
      void meetingNotes
        .flushAll()
        .then(() => setScreenState(next))
        .catch(() => {
          notify("笔记保存失败，请重试后再切换页面", "error");
        });
    },
    [notify],
  );

  // Persisted global settings (guarded by persistedLoaded before first write!)
  const [persisted, setPersisted] = useState<PersistedState>(
    DEFAULT_PERSISTED_STATE,
  );
  const [persistedLoaded, setPersistedLoaded] = useState(false);

  // Service status, devices, local models, voiceprint enroll live state
  const [serviceStatus, setServiceStatus] = useState<ServiceStatus | null>(
    () => (isDesktop ? null : demoWorkspace?.serviceStatus || null),
  );
  const [serviceStatusLoading, setServiceStatusLoading] = useState(isDesktop);
  const [localAsrModels, setLocalAsrModels] = useState<LocalAsrModelStatus[]>(
    () => (isDesktop ? [] : demoWorkspace?.localAsrModels || []),
  );
  const [devices, setDevices] = useState<InputDevice[]>(() =>
    isDesktop ? [] : demoWorkspace?.devices || [],
  );
  const [deviceError, setDeviceError] = useState("");
  const [deviceTestStatus, setDeviceTestStatus] = useState<
    "idle" | "testing" | "success" | "error"
  >("idle");
  const [voiceprintEnrollState, setVoiceprintEnrollState] =
    useState<VoiceprintEnrollState>(INITIAL_ENROLL_STATE);

  // Knowledge data (projects & documents shared for Prepare + KnowledgeHub)
  const [projects, setProjects] = useState<Project[]>(() =>
    isDesktop ? [] : demoWorkspace?.projects || [],
  );
  const [documents, setDocuments] = useState<KnowledgeDocument[]>(() =>
    isDesktop ? [] : demoWorkspace?.documents || [],
  );

  // Meeting records & history revision counter
  const [records, setRecords] = useState<MeetingRecord[]>(() =>
    isDesktop ? [] : demoWorkspace?.records || [],
  );
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const bumpHistoryRevision = useCallback(
    () => setHistoryRevision((n) => n + 1),
    [],
  );

  // Prepare / Live meeting isolated draft & project binding (DECOUPLED from KnowledgeHub!)
  const [meetingDraft, setMeetingDraft] = useState<PrepareMeetingDraft>(() =>
    createFreshDraft(DEFAULT_PERSISTED_STATE),
  );
  const [meetingProjectId, setMeetingProjectId] = useState<string | null>(null);
  const [projectDocIds, setProjectDocIds] = useState<string[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [projectDocumentsLoading, setProjectDocumentsLoading] = useState(false);
  const [prepareImportingLabel, setPrepareImportingLabel] = useState<string | null>(null);
  const projectDocumentGate = useRef(new ProjectDocumentRequestGate());
  const previousScopeRef = useRef<{ project: string | null; ids: string[] }>({
    project: null,
    ids: [],
  });
  const pendingReuseDocsRef = useRef<string[] | null>(null);
  const [sceneRecommendation, setSceneRecommendation] =
    useState<SceneRecommendation | null>(null);
  const [sceneSelectionTouched, setSceneSelectionTouched] = useState(false);
  const [lastMeetingConfig, setLastMeetingConfig] =
    useState<LastMeetingConfig | null>(null);

  // Standby pre-warm state (silent indicator; surface warning ONLY on error)
  const [standbyState, setStandbyState] = useState<
    "idle" | "preparing" | "ready" | "error"
  >("idle");
  const [standbyError, setStandbyError] = useState<string | null>(null);
  const [standbyFatal, setStandbyFatal] = useState(false);
  const draftOpenRef = useRef(false);
  const preparedMeetingRef = useRef<{
    signature: string;
    key: string;
    id: string;
    ready: boolean;
    options: MeetingStartOptions;
  } | null>(null);
  const warmupRequestIdRef = useRef(0);
  const lastWarmupElapsedMsRef = useRef<number | undefined>(undefined);

  // Live meeting state
  const [meetingStatus, setMeetingStatus] = useState<LiveMeetingStatus>("idle");
  const [statusMessage, setStatusMessage] = useState("尚未开始");
  const [meetingErrorMessage, setMeetingErrorMessage] = useState<string | null>(
    null,
  );
  const [recordingCue, setRecordingCue] = useState(false);
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(null);
  const activeMeetingIdRef = useRef<string | null>(null);
  const [activeMeetingTitle, setActiveMeetingTitle] = useState("");
  const activeMeetingTitleRef = useRef("");
  const [meetingStartedAt, setMeetingStartedAt] = useState<number | null>(null);
  const [meetingEndedAt, setMeetingEndedAt] = useState<number | undefined>();
  const [transcript, setTranscript] = useState<TranscriptItem[]>([]);
  const [batches, setBatches] = useState<SuggestionBatch[]>([]);
  const [speakers, setSpeakers] = useState<Record<string, SpeakerProfile>>({});
  const [recordingPaused, setRecordingPaused] = useState(false);
  const [suggestionsPaused, setSuggestionsPaused] = useState(false);
  // P0 #3: separate manual suggestion pause from recording-induced pause!
  const manualSuggestionsPausedRef = useRef(false);
  const [suggesting, setSuggesting] = useState(false);
  const [isAskingStream, setIsAskingStream] = useState(false);
  const [streamingAnswerBatchId, setStreamingAnswerBatchId] = useState<
    string | null
  >(null);
  const [rewritingKey, setRewritingKey] = useState<string | null>(null);
  const batchesRef = useRef<SuggestionBatch[]>([]);
  batchesRef.current = batches;
  const answerStreamIdRef = useRef<string | null>(null);
  const [liveLearningVoice, setLiveLearningVoice] = useState(false);
  const [hotwordsStatus, setHotwordsStatus] = useState<
    NonNullable<MeetingRecord["hotwords"]> | null
  >(null);
  const [lastMeetingError, setLastMeetingError] =
    useState<MeetingRecord["lastError"]>(undefined);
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
  const [asrConnection, setAsrConnection] = useState<{
    state: string;
    message: string;
  } | null>(null);
  const asrChannelErrorsRef = useRef<
    Record<string, { state: string; message: string }>
  >({});

  // Lifecycle & persistence refs
  const beginRecordingSentRef = useRef(false);
  const meetingStartRequestedRef = useRef(false);
  const meetingFatalErrorRef = useRef(false);
  const restoringActiveMeetingRef = useRef(false);
  const lastIncrementalRecordRef = useRef<MeetingRecord | null>(null);
  const incrementalDirtySinceRef = useRef<number | null>(null);
  const pendingPostAsrRef = useRef<{ meetingId: string; model: string } | null>(
    null,
  );
  const postAsrStartedRef = useRef<string | null>(null);
  const processingTranscriptsRef = useRef(new Set<string>());
  const idCounterRef = useRef(0);

  // Background tasks (kept alive on success/error until explicitly dismissed!)
  const [backgroundTasks, setBackgroundTasks] = useState<
    Record<string, BackgroundTaskInfo>
  >({});
  useEffect(() => {
    const bridge = window.meetingCopilot;
    return bridge?.onPostProgress?.((task) => {
      setBackgroundTasks((prev) => ({ ...prev, [task.key]: task }));
      // A reloaded renderer no longer owns the original invoke promise.
      const id = task.targetId;
      if (task.status === "success" && id && !processingTranscriptsRef.current.has(id)) {
        bumpHistoryRevision();
        void bridge.loadMeetingRecord(id).then((saved) => {
          if (saved) setRecords((prev) => prev.map((r) => r.id === id ? saved : r));
        }).catch(() => notify("会后版已保存，请重新打开会议查看", "info"));
      }
    });
  }, [bumpHistoryRevision, notify]);

  const dismissBackgroundTask = useCallback((key: string) => {
    setBackgroundTasks((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);
  const clearFinishedBackgroundTasks = useCallback(() => {
    setBackgroundTasks((prev) => {
      const next: Record<string, BackgroundTaskInfo> = {};
      for (const [key, task] of Object.entries(prev)) {
        if (task.status === "running") next[key] = task;
      }
      return next;
    });
  }, []);

  // Root confirmation modal (End Meeting / Live Learn Voiceprint)
  const [rootConfirm, setRootConfirm] = useState<PendingRootConfirm | null>(
    null,
  );
  const [rootConfirmBusy, setRootConfirmBusy] = useState(false);

  const meetingInProgress =
    activeMeetingId !== null &&
    (meetingStatus === "starting" ||
      meetingStatus === "live" ||
      meetingStatus === "stopping");

  useEffect(() => {
    activeMeetingIdRef.current = activeMeetingId;
  }, [activeMeetingId]);

  useEffect(() => {
    activeMeetingTitleRef.current = activeMeetingTitle;
  }, [activeMeetingTitle]);

  // ── Theme Sync (DOM + Electron TitleBarOverlay) ───────────────────────────
  useEffect(() => {
    document.documentElement.dataset.theme = persisted.theme;
    void window.meetingCopilot?.setTheme?.(persisted.theme).catch(() => {});
  }, [persisted.theme]);

  const toggleTheme = useCallback(() => {
    setPersisted((cur) => ({
      ...cur,
      theme: cur.theme === "dark" ? "light" : "dark",
    }));
  }, []);

  // ── Independent Notes Sync + Close Flush Handshake ────────────────────────
  useEffect(() => {
    const onNotesSaved = (event: Event) => {
      const value = (event as CustomEvent).detail;
      if (!value?.id) return;
      setRecords((current) =>
        current.map((record) =>
          record.id === value.id &&
          (record.notesUpdatedAt || 0) <= (value.notesUpdatedAt || 0)
            ? { ...record, ...value }
            : record,
        ),
      );
      bumpHistoryRevision();
    };
    window.addEventListener("meeting-notes-saved", onNotesSaved);

    const unsubscribeClose = window.meetingCopilot?.onNotesFlushBeforeClose(
      () => {
        void meetingNotes
          .flushAll()
          .then(() => window.meetingCopilot?.completeNotesClose(true))
          .catch(() => {
            notify("笔记保存失败，应用暂未关闭。请在会议笔记中重试。", "error");
            window.meetingCopilot?.completeNotesClose(false);
          });
      },
    );

    const onBeforeUnload = () => {
      void meetingNotes.flushAll().catch(() => undefined);
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      unsubscribeClose?.();
      window.removeEventListener("meeting-notes-saved", onNotesSaved);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [notify, bumpHistoryRevision]);

  // ── Speaker Resolution & Manipulation Helpers ─────────────────────────────
  const resolveSpeakerId = useCallback(
    (id: string | null | undefined, table = speakers): string | null => {
      if (!id) return null;
      let current = id;
      const seen = new Set<string>();
      while (table[current]?.mergedInto && !seen.has(current)) {
        seen.add(current);
        current = table[current].mergedInto!;
      }
      return current;
    },
    [speakers],
  );

  const displaySpeaker = useCallback(
    (item: TranscriptItem): string => {
      const resolved = resolveSpeakerId(item.speakerId);
      if (!resolved) return item.speaker;
      const profile = speakers[resolved];
      if (!profile) return item.speaker;
      return profile.isMe ? "我" : profile.name;
    },
    [resolveSpeakerId, speakers],
  );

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

  const meSpeakerId = useMemo(
    () => Object.values(speakers).find((s) => s.isMe)?.id ?? null,
    [speakers],
  );

  const ensureSpeaker = useCallback((speakerId: string | null | undefined) => {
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
  }, []);

  const registerSpeakersFrom = useCallback(
    (items: TranscriptItem[], meId?: string | null) => {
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
    },
    [],
  );

  const sendSpeakerFeedback = useCallback(
    (ids: Set<string>, isMe: boolean) => {
      if (meetingStatus !== "live" || !activeMeetingId) return;
      const utteranceIds = transcript
        .filter((item) => item.isFinal && ids.has(item.id))
        .map((item) => item.id);
      if (utteranceIds.length) {
        void window.meetingCopilot
          ?.correctLiveSpeaker(activeMeetingId, utteranceIds, isMe)
          .catch(() => undefined);
      }
    },
    [meetingStatus, activeMeetingId, transcript],
  );

  const renameSpeaker = useCallback(
    (id: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      setSpeakers((current) => ({
        ...current,
        [id]: { ...current[id], name: trimmed },
      }));
      notify(`已重命名为「${trimmed}」，全部发言同步更新`, "success");
    },
    [notify],
  );

  const markAsMe = useCallback(
    (id: string) => {
      setSpeakers((current) => {
        const next: Record<string, SpeakerProfile> = {};
        for (const [key, profile] of Object.entries(current)) {
          next[key] = { ...profile, isMe: key === id };
        }
        return next;
      });
      void window.meetingCopilot?.setMeSpeaker(id).catch(() => undefined);
      notify("已标记为「我」，你发言时不再触发建议", "success");
    },
    [notify],
  );

  const mergeSpeaker = useCallback(
    (sourceId: string, targetId: string) => {
      if (sourceId === targetId) return;
      const source = speakers[sourceId];
      const target = speakers[targetId];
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
              isMe:
                key === targetId
                  ? targetIsMe
                  : profile.isMe && key !== sourceId,
            };
          }
        }
        delete next[sourceId];
        return next;
      });
      if (sourceWasMe && !targetIsMe) {
        void window.meetingCopilot?.setMeSpeaker(null).catch(() => undefined);
      } else if (targetIsMe) {
        void window.meetingCopilot
          ?.setMeSpeaker(targetId)
          .catch(() => undefined);
      }
      notify(
        `已将「${sourceWasMe ? "我" : source?.name || sourceId}」的全部发言归到「${targetName}」`,
        "info",
      );
    },
    [speakers, notify],
  );

  const reassignSegments = useCallback(
    (segmentIds: string[], targetSpeakerId: string, targetLabel?: string) => {
      const idSet = new Set(segmentIds);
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
      notify(`已改派给「${label}」`, "info");
    },
    [speakers, sendSpeakerFeedback, notify],
  );

  const reassignSegmentsToOther = useCallback(
    (segmentIds: string[]) => {
      const meIds = new Set(
        Object.values(speakers)
          .filter((s) => s.isMe)
          .map((s) => s.id),
      );
      const preferred = preferredOtherSpeakerId(
        Object.keys(speakers),
        Object.fromEntries(Object.values(speakers).map((s) => [s.id, s.name])),
        meIds,
        null,
      );
      if (preferred) {
        reassignSegments(segmentIds, preferred);
      } else {
        reassignSegments(segmentIds, "other", "对方");
      }
    },
    [speakers, reassignSegments],
  );

  const splitToNewSpeaker = useCallback(
    (segmentIds: string[]) => {
      if (!segmentIds.length) return;
      const newId = `local-${Date.now().toString(36)}`;
      const ordinal =
        Object.values(speakers).filter((p) => !p.mergedInto).length + 1;
      const name = `说话人${ordinal}`;
      setSpeakers((current) => ({
        ...current,
        [newId]: { id: newId, name, isMe: false, mergedInto: null },
      }));
      const idSet = new Set(segmentIds);
      setTranscript((current) =>
        current.map((item) =>
          idSet.has(item.id) ? { ...item, speakerId: newId, speaker: name } : item,
        ),
      );
      sendSpeakerFeedback(idSet, false);
      notify(`已拆分为「${name}」，可再重命名`, "info");
    },
    [speakers, sendSpeakerFeedback, notify],
  );

  const requestLearnLiveSample = useCallback(
    (item: TranscriptItem) => {
      const meetingId = activeMeetingIdRef.current;
      if (!meetingId || !window.meetingCopilot || liveLearningVoice) return;
      if (item.audioStartMs == null || item.audioEndMs == null) return;
      const startMs = item.audioStartMs;
      const endMs = Math.min(startMs + 15_000, item.audioEndMs);
      const durSec = ((endMs - startMs) / 1000).toFixed(1);

      setRootConfirm({
        title: "从这段发言学习你的声纹？",
        description: `请确认这段语音中只有你在说话，系统将提取开头 ${durSec} 秒保存在本机，立即用于本场及后续线下会议的声纹认「我」。`,
        detail: `「${item.text.slice(0, 90)}${item.text.length > 90 ? "…" : ""}」`,
        confirmLabel: "确认学习声纹",
        variant: "primary",
        action: async () => {
          setLiveLearningVoice(true);
          notify("正在学习你的声音，录音不受影响…", "info");
          try {
            await window.meetingCopilot!.enrollVoiceprint({
              append: true,
              clip: { meetingId, startMs, endMs },
            });
            setPersisted((cur) => ({ ...cur, voiceprintEnabled: true }));
            if (activeMeetingIdRef.current === meetingId) {
              reassignSegments([item.id], "me", "我");
            }
            notify("声纹已保存，正在更新本场识别", "success");
          } catch (error) {
            notify(
              error instanceof Error
                ? error.message
                : "声纹学习失败，请换一段清晰的独白",
              "error",
            );
          } finally {
            setLiveLearningVoice(false);
          }
        },
      });
    },
    [liveLearningVoice, notify, reassignSegments],
  );

  const stableOnCopy = useCallback(
    (value: string) => {
      void navigator.clipboard.writeText(value);
      notify("已复制到剪贴板", "success");
    },
    [notify],
  );

  const stableAdoptSuggestion = useCallback(
    (batchId: string, position: number) => {
      const targetBatch = batchesRef.current.find((b) => b.id === batchId);
      const targetItem = targetBatch?.suggestions[position];
      const willAdopt = Boolean(targetItem && !targetItem.adopted);
      setBatches((current) =>
        current.map((batch) =>
          batch.id !== batchId
            ? batch
            : {
                ...batch,
                suggestions: batch.suggestions.map((s, i) => ({
                  ...s,
                  adopted: i === position ? !s.adopted : false,
                })),
              },
        ),
      );
      if (window.meetingCopilot?.adoptSuggestion && targetItem) {
        void window.meetingCopilot
          .adoptSuggestion({
            batchId,
            position: willAdopt ? position : -1,
            intent: willAdopt ? targetItem.intent : "",
            script: willAdopt ? targetItem.script : "",
          })
          .catch(() => undefined);
      }
    },
    [],
  );

  const changeLiveTone = useCallback(
    async (nextTone: ResponseTone) => {
      setMeetingDraft((cur) => ({ ...cur, responseTone: nextTone }));
      if (!window.meetingCopilot?.setMeetingTone) return;
      try {
        await window.meetingCopilot.setMeetingTone(
          nextTone,
          nextTone === "custom" ? persisted.customTonePrompt : undefined,
        );
        notify(`已切换为「${RESPONSE_TONE_META[nextTone].short}」风格，下轮生效`, "info");
      } catch (error) {
        notify(
          error instanceof Error ? error.message : "切换应答风格失败",
          "error",
        );
      }
    },
    [notify, persisted.customTonePrompt],
  );

  const rewriteSuggestionItem = useCallback(
    async (batchId: string, position: number, mode: RewriteSuggestionMode) => {
      const targetBatch = batchesRef.current.find((b) => b.id === batchId);
      const targetItem = targetBatch?.suggestions[position];
      if (!targetBatch || !targetItem) return;
      if (!window.meetingCopilot?.rewriteSuggestion) {
        notify("演示模式不支持改写，请在真实会议中使用", "info");
        return;
      }
      const key = `${batchId}:${position}`;
      setRewritingKey(key);
      try {
        await window.meetingCopilot.rewriteSuggestion({
          batchId,
          position,
          script: targetItem.script,
          intent: targetItem.intent,
          mode,
          level: targetItem.level,
          hits: targetBatch.hits,
          references: targetItem.references,
          evidence: targetItem.evidence,
        });
      } catch (error) {
        setRewritingKey((cur) => (cur === key ? null : cur));
        notify(
          error instanceof Error ? error.message : "换个说法失败",
          "error",
        );
      }
    },
    [notify],
  );

  const stableOnOpenFloating = useCallback(() => {
    if (!window.meetingCopilot) {
      window.open(
        `${window.location.origin}${window.location.pathname}?window=floating`,
        "_blank",
        "width=460,height=320",
      );
      return;
    }
    void window.meetingCopilot.openFloatingStrategy();
  }, []);

  // ── Knowledge, Devices & Service Status Loaders ───────────────────────────
  const refreshKnowledge = useCallback(async () => {
    if (!window.meetingCopilot) return;
    const [nextProjects, nextDocuments] = await Promise.all([
      window.meetingCopilot.listProjects(),
      window.meetingCopilot.listDocuments(),
    ]);
    setProjects(nextProjects);
    setDocuments(nextDocuments);
    return { nextProjects, nextDocuments };
  }, []);

  const refreshServiceStatus = useCallback(
    async (targetPersisted: PersistedState) => {
      if (!window.meetingCopilot?.serviceStatus) return;
      setServiceStatusLoading(true);
      try {
        const next = await window.meetingCopilot.serviceStatus({
          provider: targetPersisted.llmProvider || "aliyun",
          asrProvider: targetPersisted.asrProvider || "aliyun",
          asrModel: selectedAsrModelOf(targetPersisted),
        });
        setServiceStatus(next);
      } catch {
        /* ignore transient errors */
      } finally {
        setServiceStatusLoading(false);
      }
    },
    [],
  );

  const refreshDevices = useCallback(
    async (preferredState?: PersistedState) => {
      setDeviceError("");
      setDeviceTestStatus("idle");
      audioLevelStore.set(0);
      if (!window.meetingCopilot) {
        const demoDevs = demoWorkspace?.devices || [];
        setDevices(demoDevs);
        const preferred = matchPreferredDevice(
          demoDevs,
          preferredState?.selectedDeviceName,
          preferredState?.selectedDevice,
        );
        if (preferred) {
          setPersisted((cur) => ({
            ...cur,
            selectedDevice: preferred.index,
            selectedDeviceName: preferred.name,
          }));
        }
        return;
      }
      try {
        const result = await window.meetingCopilot.listInputDevices();
        setDevices(result.devices);
        setPersisted((cur) => {
          const refState = preferredState || cur;
          const preferred = matchPreferredDevice(
            result.devices,
            refState.selectedDeviceName,
            refState.selectedDevice,
          );
          if (!preferred) return cur;
          if (
            cur.selectedDevice === preferred.index &&
            cur.selectedDeviceName === preferred.name
          ) {
            return cur;
          }
          return {
            ...cur,
            selectedDevice: preferred.index,
            selectedDeviceName: preferred.name,
          };
        });
      } catch (error) {
        setDeviceError(
          error instanceof Error ? error.message : "无法读取麦克风设备",
        );
      }
    },
    [demoWorkspace],
  );

  // Meeting available documents scoped strictly to meetingProjectId
  const availableDocuments = useMemo(
    () =>
      meetingProjectId
        ? documents.filter((doc) => projectDocIds.includes(doc.id))
        : documents,
    [documents, projectDocIds, meetingProjectId],
  );

  useEffect(() => {
    const request = projectDocumentGate.current.begin(meetingProjectId);
    const previous = previousScopeRef.current;
    const changed = previous.project !== meetingProjectId;
    if (changed) {
      previousScopeRef.current = { project: meetingProjectId, ids: [] };
      setProjectDocIds([]);
      if (!pendingReuseDocsRef.current) {
        setSelectedDocIds([]);
      }
    }
    if (!meetingProjectId) {
      const reused = pendingReuseDocsRef.current;
      pendingReuseDocsRef.current = null;
      if (reused) {
        setSelectedDocIds(
          reused.filter((id) =>
            documents.some((doc) => doc.id === id && doc.exists),
          ),
        );
      } else {
        setSelectedDocIds((current) =>
          current.filter((id) =>
            documents.some((doc) => doc.id === id && doc.exists),
          ),
        );
      }
      setProjectDocumentsLoading(false);
      return;
    }
    if (!window.meetingCopilot) {
      const ids = documents
        .filter((d) => d.projectId === meetingProjectId)
        .map((d) => d.id);
      const valid = documents
        .filter((d) => d.exists && ids.includes(d.id))
        .map((d) => d.id);
      const reused = pendingReuseDocsRef.current;
      pendingReuseDocsRef.current = null;
      setProjectDocIds(ids);
      setSelectedDocIds(
        reused ? reused.filter((id) => valid.includes(id)) : valid,
      );
      previousScopeRef.current = { project: meetingProjectId, ids: valid };
      setProjectDocumentsLoading(false);
      return;
    }

    setProjectDocumentsLoading(true);
    void window.meetingCopilot
      .getProjectDocuments(meetingProjectId)
      .then((ids) => {
        if (!projectDocumentGate.current.isCurrent(request)) return;
        const valid = documents
          .filter((doc) => doc.exists && ids.includes(doc.id))
          .map((doc) => doc.id);
        const reused = pendingReuseDocsRef.current;
        pendingReuseDocsRef.current = null;
        setSelectedDocIds((current) =>
          reused
            ? reused.filter((id) => valid.includes(id))
            : valid.filter(
                (id) =>
                  changed ||
                  !previous.ids.includes(id) ||
                  current.includes(id),
              ),
        );
        previousScopeRef.current = { project: meetingProjectId, ids: valid };
        setProjectDocIds(ids);
        setProjectDocumentsLoading(false);
      })
      .catch(() => {
        if (!projectDocumentGate.current.isCurrent(request)) return;
        pendingReuseDocsRef.current = null;
        setProjectDocIds([]);
        setProjectDocumentsLoading(false);
      });
  }, [meetingProjectId, documents]);

  // ── Bootstrap Hydration & Active Meeting Reload Recovery ──────────────────
  const handleMeetingEventRef = useRef<(event: MeetingEvent) => void>(
    () => {},
  );

  useEffect(() => {
    let active = true;

    if (!window.meetingCopilot) {
      try {
        const savedStr = localStorage.getItem("meeting-copilot-state");
        const hydrated = mergePersistedState(
          savedStr ? (JSON.parse(savedStr) as Partial<PersistedState>) : null,
        );
        setPersisted(hydrated);
        setMeetingDraft(createFreshDraft(hydrated));
        const savedRecStr = localStorage.getItem("meeting-copilot-records");
        if (savedRecStr) {
          const parsed = JSON.parse(savedRecStr) as MeetingRecord[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setRecords(parsed);
          }
        }
      } catch {
        /* use demo defaults */
      } finally {
        setPersistedLoaded(true);
      }
      return;
    }

    const dispose = window.meetingCopilot.onMeetingEvent((event) =>
      handleMeetingEventRef.current(event),
    );

    async function bootstrap() {
      try {
        const [saved, status, meetingRecords, modelList] = await Promise.all([
          window.meetingCopilot!.loadState(),
          window.meetingCopilot!.runtimeStatus(),
          window.meetingCopilot!.listMeetingSummaries
            ? window.meetingCopilot!
                .listMeetingSummaries({ limit: 50 })
                .then((page) => page.records)
            : window.meetingCopilot!.listMeetingRecords(),
          window.meetingCopilot!.localAsrModels().catch(() => []),
        ]);
        if (!active) return;

        const hydrated = mergePersistedState(saved);
        setPersisted(hydrated);
        setMeetingDraft(createFreshDraft(hydrated));
        setRecords(meetingRecords);
        setLocalAsrModels(modelList);

        // Kick off knowledge, devices, and real serviceStatus hydration in parallel
        void refreshKnowledge().catch(() => {});
        void refreshDevices(hydrated);
        void refreshServiceStatus(hydrated);

        // Active-meeting reload recovery (HANDOFF §4.5)
        if (status?.activeMeetingId) {
          const runningId = String(status.activeMeetingId);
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
            setMeetingDraft({
              title: runningTitle || generateDefaultMeetingTitle(),
              meetingMode:
                currentRecord.meetingMode || hydrated.meetingMode || "in_person",
              scene: currentRecord.scene || "general",
              asrLang:
                (currentRecord.runtimeConfig?.asrLang as
                  | "zh"
                  | "en"
                  | "zh_en") ||
                hydrated.asrLang ||
                "zh_en",
              responseTone:
                currentRecord.responseTone ||
                currentRecord.runtimeConfig?.responseTone ||
                hydrated.responseTone ||
                "direct",
              customTonePrompt:
                currentRecord.customTonePrompt ||
                currentRecord.runtimeConfig?.customTonePrompt ||
                hydrated.customTonePrompt ||
                "",
            });
            setMeetingStatus("live");
            setTranscript(currentRecord.transcript || []);
            setBatches(currentRecord.batches || []);
            setRecordedAudio({
              path: currentRecord.audioPath || "",
              seconds: currentRecord.audioSeconds || 0,
            });
            const restoredSpeakers: Record<string, SpeakerProfile> = {};
            for (const profile of currentRecord.speakers || []) {
              restoredSpeakers[profile.id] = profile;
            }
            setSpeakers(restoredSpeakers);
            setMeetingProjectId(currentRecord.projectId ?? null);
            setHotwordsStatus(currentRecord.hotwords ?? null);
            setLastMeetingError(currentRecord.lastError);
            setScreenState("meeting");
            setStatusMessage("已自动恢复正在进行的会议");
          }
        }
      } catch (error) {
        if (active) {
          notify(
            `本地初始化失败：${error instanceof Error ? error.message : String(error)}`,
            "error",
          );
        }
      } finally {
        if (active) setPersistedLoaded(true);
      }
    }

    void bootstrap();
    return () => {
      active = false;
      dispose();
    };
  }, [notify, refreshDevices, refreshKnowledge, refreshServiceStatus]);

  // Settings persistence guarded strictly by persistedLoaded!
  useEffect(() => {
    if (!persistedLoaded) return;
    let cancelled = false;
    let retryTimer: number | undefined;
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
        notify(
          `设置保存失败，正在重试：${error instanceof Error ? error.message : String(error)}`,
          "warning",
        );
        retryTimer = window.setTimeout(() => void save(), 1000);
      }
    };
    const debounceTimer = window.setTimeout(() => void save(), 300);
    return () => {
      cancelled = true;
      window.clearTimeout(debounceTimer);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [persisted, persistedLoaded, notify]);

  // ── Standby Pre-Warm Bridge & Scene Recommendation on PrepareScreen ───────
  const selectedMeetingDocuments = useCallback((): MeetingDocument[] => {
    return availableDocuments
      .filter((doc) => selectedDocIds.includes(doc.id) && doc.exists)
      .map((doc) => ({ id: doc.id, name: doc.name, path: doc.path }));
  }, [availableDocuments, selectedDocIds]);

  const meetingBridgeOptions = useCallback(
    (meetingId: string, preparationKey?: string): MeetingStartOptions => {
      const asrModel = selectedAsrModelOf(persisted);
      const usesLang =
        persisted.asrProvider !== "local" &&
        !(
          persisted.asrProvider === "aliyun" &&
          asrModel === "qwen-audio-3.1-asr-flash-streaming"
        );
      return {
        meetingId,
        preparationKey,
        device: persisted.selectedDevice,
        meetingMode: meetingDraft.meetingMode,
        scene: meetingDraft.scene,
        userRole: meetingDraft.roleOverride ?? persisted.userRole,
        responseTone: meetingDraft.responseTone,
        customTonePrompt:
          meetingDraft.responseTone === "custom"
            ? meetingDraft.customTonePrompt
            : "",
        projectId: meetingProjectId,
        documents: selectedMeetingDocuments(),
        warmupElapsedMs: lastWarmupElapsedMsRef.current,
        provider: persisted.llmProvider,
        llmModel:
          persisted.llmProvider === "custom"
            ? persisted.customLlmModel || undefined
            : persisted.llmModel,
        asrProvider: persisted.asrProvider,
        asrModel,
        asrLang: usesLang ? meetingDraft.asrLang || "zh_en" : undefined,
        voiceprint: persisted.voiceprintEnabled !== false,
        silenceSeconds: persisted.silenceSeconds,
        suggestionCount: persisted.suggestionCount,
        audioHpfEnabled: persisted.audioHpfEnabled,
        audioAgcEnabled: persisted.audioAgcEnabled,
      };
    },
    [
      persisted,
      meetingDraft,
      meetingProjectId,
      selectedMeetingDocuments,
    ],
  );

  const preparationSignature = useCallback(() => {
    return JSON.stringify({
      ...meetingBridgeOptions(""),
      warmupElapsedMs: undefined,
      documents: availableDocuments
        .filter((doc) => doc.exists && selectedDocIds.includes(doc.id))
        .map(({ id, name, path, size, modifiedAt }) => [
          id,
          name,
          path,
          size,
          modifiedAt,
        ]),
    });
  }, [meetingBridgeOptions, availableDocuments, selectedDocIds]);

  const discardStandby = useCallback(() => {
    ++warmupRequestIdRef.current;
    const prepared = preparedMeetingRef.current;
    preparedMeetingRef.current = null;
    setStandbyState("idle");
    setStandbyError(null);
    setStandbyFatal(false);
    if (prepared && window.meetingCopilot?.discardMeetingPreparation) {
      void window.meetingCopilot
        .discardMeetingPreparation(prepared.key)
        .catch(() => {});
    }
  }, []);

  const runMeetingStandby = useCallback(async () => {
    if (
      meetingStartRequestedRef.current ||
      projectDocumentsLoading ||
      deviceTestStatus === "testing"
    ) {
      return;
    }
    const requestId = ++warmupRequestIdRef.current;
    lastWarmupElapsedMsRef.current = undefined;
    setStandbyState("preparing");
    setStandbyError(null);
    setStandbyFatal(false);

    const previous = preparedMeetingRef.current;
    preparedMeetingRef.current = null;
    if (previous && window.meetingCopilot?.discardMeetingPreparation) {
      try {
        await window.meetingCopilot.discardMeetingPreparation(previous.key);
      } catch {
        /* ignore */
      }
    }
    if (requestId !== warmupRequestIdRef.current) return;
    if (!window.meetingCopilot?.warmupMeeting) {
      setStandbyState("ready");
      return;
    }
    if (serviceStatus) {
      const asrConfigured =
        serviceStatus.asr.provider === "local"
          ? localAsrModels.some((m) => m.installed)
          : Boolean(serviceStatus.asr.ok);
      if (!asrConfigured || !serviceStatus.llm.ok) {
        setStandbyState("idle");
        setStandbyError(null);
        setStandbyFatal(false);
        return;
      }
    }

    try {
      const warmupResult = await window.meetingCopilot.warmupMeeting({
        projectId: meetingProjectId,
        asrProvider: persisted.asrProvider,
        asrModel: selectedAsrModelOf(persisted),
      });
      if (requestId !== warmupRequestIdRef.current) return;
      lastWarmupElapsedMsRef.current = Number.isFinite(
        Number(warmupResult?.elapsedMs),
      )
        ? Number(warmupResult?.elapsedMs)
        : undefined;

      if (!window.meetingCopilot.prepareMeeting) {
        setStandbyState("ready");
        return;
      }

      const createdAt = Date.now();
      const id = `meeting-${createdAt}-${Math.random().toString(36).slice(2, 8)}`;
      const key = `prepare-${createdAt}-${Math.random().toString(36).slice(2, 10)}`;
      const options = meetingBridgeOptions(id, key);
      const prepared = {
        key,
        id,
        ready: false,
        options,
        signature: preparationSignature(),
      };
      preparedMeetingRef.current = prepared;

      const prepRes = await window.meetingCopilot.prepareMeeting(options);
      if (
        requestId !== warmupRequestIdRef.current ||
        preparedMeetingRef.current?.key !== key
      ) {
        return;
      }
      if (!prepRes.ok) {
        preparedMeetingRef.current = null;
        setStandbyState("error");
        setStandbyError(prepRes.reason || "会前待命服务未能启动");
        setStandbyFatal(false);
      } else if (prepRes.ready) {
        prepared.ready = true;
        setStandbyState("ready");
        setStandbyError(null);
      }
    } catch (error) {
      if (requestId !== warmupRequestIdRef.current) return;
      preparedMeetingRef.current = null;
      setStandbyState("error");
      setStandbyError(
        error instanceof Error ? error.message : "会前准备失败",
      );
      setStandbyFatal(false);
    }
  }, [
    deviceTestStatus,
    localAsrModels,
    meetingBridgeOptions,
    meetingProjectId,
    persisted,
    preparationSignature,
    projectDocumentsLoading,
    serviceStatus,
  ]);

  useEffect(() => {
    if (screen !== "prepare") return;
    if (projectDocumentsLoading || deviceTestStatus === "testing") return;
    const previous = preparedMeetingRef.current;
    const sig = preparationSignature();
    if (previous?.signature === sig) {
      setStandbyState(previous.ready ? "ready" : "preparing");
      return;
    }
    const timer = window.setTimeout(
      () => {
        if (!meetingStartRequestedRef.current) void runMeetingStandby();
      },
      previous ? 450 : 80,
    );
    return () => window.clearTimeout(timer);
  }, [
    screen,
    projectDocumentsLoading,
    deviceTestStatus,
    preparationSignature,
    runMeetingStandby,
  ]);

  // Discard standby when entering settings (credentials/voiceprint might change)
  useEffect(() => {
    if (screen === "settings" && !meetingStartRequestedRef.current) {
      discardStandby();
    }
  }, [screen, discardStandby]);

  // Scene recommendation on PrepareScreen
  useEffect(() => {
    if (screen !== "prepare") return;
    let active = true;
    const input = {
      title: meetingDraft.title,
      projectName:
        projects.find((p) => p.id === meetingProjectId)?.name || null,
      documentNames: availableDocuments
        .filter((d) => selectedDocIds.includes(d.id))
        .map((d) => d.name),
    };
    if (!window.meetingCopilot) {
      const corpus = [
        input.title,
        input.projectName,
        ...input.documentNames,
      ]
        .join(" ")
        .toLowerCase();
      const scene: MeetingScene =
        /(需求|评审|澄清|接口|验收|业务规则|异常|范围|prd)/i.test(corpus)
          ? "requirements"
          : /(售前|客户|报价|商务|方案|招投标|采购|销售|预算)/i.test(corpus)
            ? "sales"
            : "general";
      setSceneRecommendation({
        scene,
        label: SCENE_META[scene].label,
        reason:
          scene === "general"
            ? "未检测到明确业务信号，默认通用会议。"
            : `命中${SCENE_META[scene].short}场景关键词。`,
        confidence: scene === "general" ? "low" : "medium",
      });
      return;
    }
    void window.meetingCopilot
      .recommendMeetingScene(input)
      .then((rec) => {
        if (active) setSceneRecommendation(rec);
      })
      .catch(() => {
        if (active) setSceneRecommendation(null);
      });
    return () => {
      active = false;
    };
  }, [
    screen,
    meetingDraft.title,
    meetingProjectId,
    projects,
    availableDocuments,
    selectedDocIds,
  ]);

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
    setMeetingDraft((cur) =>
      cur.scene === sceneRecommendation.scene
        ? cur
        : { ...cur, scene: sceneRecommendation.scene },
    );
  }, [screen, sceneRecommendation, sceneSelectionTouched]);

  // ── Record Persistence, Background Jobs, Export & Delete ──────────────────
  const saveRecord = useCallback(
    async (record: MeetingRecord) => {
      setRecords((current) => {
        const existing = current.find((item) => item.id === record.id);
        const notes = existing
          ? {
              notesMarkdown: existing.notesMarkdown || "",
              notesUpdatedAt: existing.notesUpdatedAt || 0,
            }
          : {};
        if (!window.meetingCopilot) {
          try {
            const stored = JSON.parse(
              localStorage.getItem("meeting-copilot-records") || "[]",
            ) as MeetingRecord[];
            const latest = stored.find((item) => item.id === record.id);
            if (latest) {
              Object.assign(notes, {
                notesMarkdown: latest.notesMarkdown || "",
                notesUpdatedAt: latest.notesUpdatedAt || 0,
              });
            }
          } catch {
            /* ignore */
          }
        }
        const next = [
          { ...record, ...notes },
          ...current.filter((item) => item.id !== record.id),
        ].sort((a, b) => b.startedAt - a.startedAt);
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
      bumpHistoryRevision();
    },
    [bumpHistoryRevision],
  );

  const runDiarizeMeeting = useCallback(
    async (
      recordId: string,
      recordTitle: string,
      opts: DiarizeMeetingOptions,
      automatic = false,
    ) => {
      if (!window.meetingCopilot?.diarizeMeeting) {
        notify("Web 演示模式下暂不支持后台会后整理", "info");
        return;
      }
      if (processingTranscriptsRef.current.has(recordId)) return;
      processingTranscriptsRef.current.add(recordId);

      // P0 #7: ALWAYS pass voiceprint honoring persisted.voiceprintEnabled!
      const effectiveOpts: DiarizeMeetingOptions = {
        ...opts,
        voiceprint:
          opts.voiceprint !== undefined
            ? opts.voiceprint
            : persisted.voiceprintEnabled !== false,
      };
      const action = effectiveOpts.asrModel ? "会后重新转写" : "会后整理";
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
      notify(`《${recordTitle || "会议"}》正在后台${action}…`, "info");

      try {
        const result = await window.meetingCopilot.diarizeMeeting(
          recordId,
          { ...effectiveOpts, automatic },
        );
        if (result.busy) return;
        if (!result.ok || !result.record) {
          const errorMsg = result.message || "会后整理失败";
          setBackgroundTasks((prev) => ({
            ...prev,
            [taskKey]: {
              ...prev[taskKey],
              status: "error",
              message: errorMsg,
            },
          }));
          notify(`《${recordTitle || "会议"}》${action}失败：${errorMsg}`, "error");
          return;
        }
        setRecords((current) =>
          [
            result.record!,
            ...current.filter((item) => item.id !== result.record!.id),
          ].sort((a, b) => b.startedAt - a.startedAt),
        );
        bumpHistoryRevision();

        const s = result.summary;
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
            ? ` · ${s.splitItems} 条长转写已切分（共 ${s.transcriptItems ?? "?"} 段）`
            : "") +
          (s?.enrollUsed
            ? s?.meDecision === "threshold"
              ? " · 声纹按阈值认「我」"
              : " · 已用声纹认「我」"
            : " · 未用声纹") +
          (s?.systemAudioOnly
            ? ` · 仅系统音轨${confidenceLabel ? ` · ${confidenceLabel}` : ""}`
            : confidenceLabel
              ? ` · ${confidenceLabel}`
              : "") +
          (s?.cleanupStatus === "ok"
            ? ` · 已校对 ${s.cleanupChanged ?? 0} 段文字`
            : s?.cleanupStatus === "failed"
              ? ` · 文字校对失败，已保留原文${
                  s.cleanupReason ? `（${s.cleanupReason.slice(0, 80)}）` : ""
                }`
              : "") +
          (s?.qualityReasons?.length ? `（${s.qualityReasons.join("；")}）` : "") +
          (s?.elapsedSec != null ? ` · ${s.elapsedSec}s` : "");

        setBackgroundTasks((prev) => ({
          ...prev,
          [taskKey]: {
            ...prev[taskKey],
            status: "success",
            message: successMsg,
          },
        }));
        notify(`《${recordTitle || "会议"}》${action}完成`, "success");
      } catch (error) {
        const errorMsg =
          error instanceof Error ? error.message : "会后整理失败";
        setBackgroundTasks((prev) => ({
          ...prev,
          [taskKey]: {
            ...prev[taskKey],
            status: "error",
            message: errorMsg,
          },
        }));
        notify(`《${recordTitle || "会议"}》${action}失败：${errorMsg}`, "error");
      } finally {
        processingTranscriptsRef.current.delete(recordId);
      }
    },
    [persisted.voiceprintEnabled, notify, bumpHistoryRevision],
  );

  const runGenerateMinutes = useCallback(
    async (recordId: string, recordTitle: string) => {
      try {
        await meetingNotes.flush(recordId);
      } catch {
        notify("笔记保存失败，请重试后再生成纪要", "error");
        return;
      }
      if (!window.meetingCopilot?.generateMeetingMinutes) {
        notify("Web 演示模式下暂不支持自动生成会议纪要", "info");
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
          message: "正在梳理核心结论、待办与风险…",
          startedAt: Date.now(),
        },
      }));
      notify(`已在后台为《${recordTitle || "会议"}》生成纪要…`, "info");

      try {
        const result = await window.meetingCopilot.generateMeetingMinutes(
          recordId,
          {
            provider: persisted.llmProvider,
            model:
              persisted.llmProvider === "custom"
                ? persisted.customLlmModel || undefined
                : persisted.llmModel,
          },
        );
        if (result.record) {
          setRecords((current) =>
            [
              result.record!,
              ...current.filter((item) => item.id !== result.record!.id),
            ].sort((a, b) => b.startedAt - a.startedAt),
          );
          bumpHistoryRevision();
        }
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
          notify(`《${recordTitle || "会议"}》纪要生成失败：${errorMsg}`, "error");
          return;
        }
        const elapsed = result.summary?.elapsedSec;
        const successMsg = `已基于${
          result.record.minutes?.sourceVersion === "offline"
            ? "会后版"
            : "实时版"
        }生成${elapsed != null ? ` · ${elapsed}s` : ""}`;
        setBackgroundTasks((prev) => ({
          ...prev,
          [taskKey]: {
            ...prev[taskKey],
            status: "success",
            message: successMsg,
          },
        }));
        notify(`《${recordTitle || "会议"}》会议纪要已生成`, "success");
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
        notify(`《${recordTitle || "会议"}》纪要生成失败：${errorMsg}`, "error");
      }
    },
    [
      persisted.llmProvider,
      persisted.llmModel,
      persisted.customLlmModel,
      notify,
      bumpHistoryRevision,
    ],
  );

  // ── 250ms / 2000ms Incremental Delta Auto-Save ────────────────────────────
  useEffect(() => {
    if (!activeMeetingId || !meetingStartedAt) return;
    if (meetingStatus === "idle") return;
    if (postAsrStartedRef.current === activeMeetingId) return;
    if (
      answerStreamIdRef.current !== null &&
      meetingStatus !== "ended" &&
      meetingStatus !== "error"
    ) {
      return;
    }

    const titleToSave =
      activeMeetingTitle.trim() || meetingDraft.title.trim() || "未命名会议";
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
      const record: MeetingRecord = {
        id: activeMeetingId,
        title: titleToSave,
        startedAt: meetingStartedAt,
        endedAt: meetingEndedAt,
        status:
          meetingStatus === "ended" || meetingStatus === "error"
            ? "completed"
            : "active",
        scene: meetingDraft.scene,
        responseTone: meetingDraft.responseTone,
        customTonePrompt:
          meetingDraft.responseTone === "custom"
            ? meetingDraft.customTonePrompt
            : "",
        runtimeConfig: buildRuntimeConfigSnapshot(
          persisted,
          meetingDraft,
          serviceStatus,
          hotwordsStatus,
        ),
        meetingMode: meetingDraft.meetingMode,
        projectId: meetingProjectId,
        transcript: (() => {
          const seen = new Set<string>();
          const out: TranscriptItem[] = [];
          for (const item of transcript) {
            if (!item.isFinal) continue;
            const resolvedId = resolveSpeakerId(item.speakerId);
            let itemId = item.id;
            if (seen.has(itemId)) itemId = `${itemId}-${out.length + 1}`;
            seen.add(itemId);
            out.push({
              ...item,
              id: itemId,
              speakerId: resolvedId,
              speaker: displaySpeaker({ ...item, speakerId: resolvedId }),
            });
          }
          return out;
        })(),
        batches: (() => {
          const seen = new Set<string>();
          const out: SuggestionBatch[] = [];
          for (const b of batches) {
            let bId = b.id;
            if (seen.has(bId)) bId = `${bId}-${out.length + 1}`;
            seen.add(bId);
            out.push({ ...b, id: bId });
          }
          return out;
        })(),
        speakers: (() => {
          const seen = new Set<string>();
          const out: SpeakerProfile[] = [];
          for (const sp of Object.values(speakers)) {
            if (sp.mergedInto) continue;
            const spId = String(sp.id);
            if (seen.has(spId)) continue;
            seen.add(spId);
            out.push(sp);
          }
          return out;
        })(),
        audioPath: recordedAudio?.path ?? null,
        audioSeconds: recordedAudio?.seconds ?? null,
        micAudioPath: recordedAudio?.tracks?.mic?.path ?? null,
        micAudioSeconds: recordedAudio?.tracks?.mic?.seconds ?? null,
        systemAudioPath: recordedAudio?.tracks?.system?.path ?? null,
        systemAudioSeconds: recordedAudio?.tracks?.system?.seconds ?? null,
        hotwords: hotwordsStatus || undefined,
        lastError: lastMeetingError,
        documents: [],
      };

      if (!window.meetingCopilot?.saveMeetingDelta) {
        void saveRecord(record).catch(() => notify("会议记录保存失败", "error"));
        return;
      }

      const delta = buildMeetingDelta(lastIncrementalRecordRef.current, record);
      void window.meetingCopilot
        .saveMeetingDelta(delta)
        .then(() => {
          const isFirstOrEnded =
            !lastIncrementalRecordRef.current ||
            meetingStatus === "ended" ||
            meetingStatus === "error";
          lastIncrementalRecordRef.current = record;
          incrementalDirtySinceRef.current = null;
          setRecords((current) => {
            const existing = current.find((item) => item.id === record.id);
            return [
              {
                ...record,
                documents: existing?.documents || record.documents,
                minutes: existing?.minutes || record.minutes,
                notesMarkdown: existing?.notesMarkdown,
                notesUpdatedAt: existing?.notesUpdatedAt,
              },
              ...current.filter((item) => item.id !== record.id),
            ].sort((a, b) => b.startedAt - a.startedAt);
          });
          if (isFirstOrEnded) bumpHistoryRevision();

          // Trigger auto post-meeting ASR with voiceprintEnabled honored!
          const pending = pendingPostAsrRef.current;
          if (
            meetingStatus === "ended" &&
            record.audioPath &&
            pending?.meetingId === record.id
          ) {
            pendingPostAsrRef.current = null;
            if (!persisted.postMeetingAsrEnabled) return;
            postAsrStartedRef.current = record.id;
            void runDiarizeMeeting(record.id, record.title, {
              asrModel: pending.model,
              voiceprint: persisted.voiceprintEnabled !== false,
              cleanTranscript: true,
            }, true);
          }
        })
        .catch(() =>
          notify("会议记录增量保存失败，将在下次变化时重试", "warning"),
        );
    }, Math.min(250, maxDelayRemaining));

    return () => window.clearTimeout(timer);
  }, [
    activeMeetingId,
    activeMeetingTitle,
    batches,
    bumpHistoryRevision,
    displaySpeaker,
    hotwordsStatus,
    lastMeetingError,
    meetingDraft,
    meetingEndedAt,
    meetingProjectId,
    meetingStartedAt,
    meetingStatus,
    notify,
    persisted,
    recordedAudio,
    resolveSpeakerId,
    runDiarizeMeeting,
    saveRecord,
    serviceStatus,
    speakers,
    transcript,
  ]);

  // ── Bridge Event Dispatcher ───────────────────────────────────────────────
  function handleMeetingEvent(event: MeetingEvent) {
    // 1. Voiceprint 20s guided enrollment progress events (P0 #7!)
    if (event.type === "voiceprint_enroll") {
      const subEvent = String(event.event || "");
      if (subEvent === "enroll_level") {
        const level = Math.max(0, Math.min(1, Number(event.level || 0)));
        setVoiceprintEnrollState((prev) => ({
          ...prev,
          active: true,
          level,
          elapsed:
            event.elapsed != null ? Number(event.elapsed) : prev.elapsed,
          total: event.total != null ? Number(event.total) : prev.total || 20,
        }));
      } else {
        const st = String(event.status || "") as VoiceprintEnrollState["status"];
        const isActive = st === "starting" || st === "recording";
        setVoiceprintEnrollState((prev) => ({
          active: isActive,
          status: st || prev.status,
          prompt: event.prompt ? String(event.prompt) : prev.prompt,
          elapsed:
            event.elapsed != null
              ? Number(event.elapsed)
              : st === "starting"
                ? 0
                : prev.elapsed,
          total: event.total != null ? Number(event.total) : prev.total || 20,
          level: isActive ? prev.level : 0,
          warning: event.warning ? String(event.warning) : null,
          message: event.message ? String(event.message) : undefined,
        }));
      }
      return;
    }

    // 2. Standby pre-warm preparation events
    if (event.preparation === true) {
      const prepared = preparedMeetingRef.current;
      if (!prepared || String(event.preparationKey || "") !== prepared.key) {
        return;
      }
      if (event.type === "status") {
        const stage = String(event.stage || "");
        if (stage === "ready") {
          prepared.ready = true;
          setStandbyState("ready");
          setStandbyError(null);
          setStandbyFatal(false);
        }
      } else if (event.type === "error" && event.fatal === true) {
        setStandbyState("error");
        setStandbyError(formatMeetingStartupError(event));
        setStandbyFatal(true);
      } else if (event.type === "bridge_closed") {
        preparedMeetingRef.current = null;
        setStandbyState("idle");
      }
      return;
    }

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
          "warning",
        );
      }
      return;
    }

    if (event.type === "speaker_calibration") {
      if (event.status === "applied") {
        notify("已改派发言，并用于本场声纹校准", "success");
      } else if (event.status === "removed") {
        notify("已改回「我」，并撤回这段声纹校准", "info");
      } else if (event.status === "skipped") {
        const reasons: Record<string, string> = {
          unaligned: "这段转写缺少可靠的录音时间",
          no_speech: "这段还没有可用于校准的有效语音",
          too_short: "这段有效语音太短",
          inconsistent: "这段声音前后差异较大，可选一段同一人连续说的话",
          audio_unavailable: "暂时无法读取这段录音",
        };
        notify(
          `已改派发言。${reasons[String(event.reason)] || "所选语音暂未达到声纹校准条件"}`,
          "info",
        );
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
        next.me = {
          id: "me",
          name: next.me?.name || "我",
          isMe: true,
          mergedInto: null,
        };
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
        delete asrChannelErrorsRef.current[channel];
      } else {
        asrChannelErrorsRef.current[channel] = { state, message };
      }
      const failing = Object.entries(asrChannelErrorsRef.current)[0];
      setAsrConnection(
        failing
          ? {
              state: failing[1].state,
              message: `${failing[0] === "system" ? "系统音频" : "麦克风"}：${failing[1].message}`,
            }
          : null,
      );
      if (state === "reconnected") notify("语音转写连接已恢复", "success");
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
      const mid = activeMeetingIdRef.current;
      if (mid && audio.path && persisted.postMeetingAsrEnabled && persisted.postMeetingAsrModel) {
        pendingPostAsrRef.current = {
          meetingId: mid,
          model: persisted.postMeetingAsrModel,
        };
      }
      setRecordedAudio((current) => ({
        path: String(audio.path || current?.path || ""),
        seconds: Number(audio.seconds ?? current?.seconds ?? 0),
        tracks: { ...(current?.tracks || {}), ...(audio.tracks || {}) },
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
        notify(String(event.message), "info");
      }
      if (event.stage === "hotwords") {
        const allowed = new Set([
          "pending",
          "empty",
          "loaded",
          "degraded",
          "unsupported",
        ]);
        const st = String(event.hotwordStatus || "degraded");
        setHotwordsStatus({
          status: allowed.has(st)
            ? (st as NonNullable<MeetingRecord["hotwords"]>["status"])
            : "degraded",
          count: Math.max(0, Math.round(Number(event.hotwordCount) || 0)),
          vocabularyId: event.vocabularyId ? String(event.vocabularyId) : null,
          reason: event.hotwordReason ? String(event.hotwordReason) : null,
        });
      }

      const startupAction = meetingStartupAction(
        String(event.stage || ""),
        beginRecordingSentRef.current,
        meetingStartRequestedRef.current,
      );
      if (startupAction.sendBeginRecording) {
        beginRecordingSentRef.current = true;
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
          const startSnapshot: MeetingRecord = {
            id: mid,
            title:
              activeMeetingTitleRef.current ||
              meetingDraft.title ||
              "未命名会议",
            startedAt: liveAt,
            status: "active",
            meetingMode: meetingDraft.meetingMode,
            scene: meetingDraft.scene,
            responseTone: meetingDraft.responseTone,
            customTonePrompt:
              meetingDraft.responseTone === "custom"
                ? meetingDraft.customTonePrompt
                : "",
            projectId: meetingProjectId,
            runtimeConfig: buildRuntimeConfigSnapshot(
              persisted,
              meetingDraft,
              serviceStatus,
              hotwordsStatus,
            ),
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
      const nextRecPaused = Boolean(event.recordingPaused);
      const nextSugPaused = Boolean(event.suggestionsPaused);
      setRecordingPaused(nextRecPaused);
      setSuggestionsPaused(nextSugPaused);
      if (!nextRecPaused) {
        manualSuggestionsPausedRef.current = nextSugPaused;
      }
      setStatusMessage(
        nextRecPaused
          ? "录制已暂停，暂停期间不会转写"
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
        id: event.id ? String(event.id) : `live-${++idCounterRef.current}`,
        speaker: String(event.speaker || "未知说话人"),
        speakerId: event.speakerId ? String(event.speakerId) : null,
        text: String(event.text || ""),
        isFinal: Boolean(event.isFinal),
        at:
          Number(event.at || Date.now()) *
          (Number(event.at) < 10_000_000_000 ? 1000 : 1),
        audioStartMs:
          event.audioStartMs == null ? null : Number(event.audioStartMs),
        audioEndMs: event.audioEndMs == null ? null : Number(event.audioEndMs),
      };
      ensureSpeaker(item.speakerId);
      setTranscript((current) => {
        if (!item.isFinal) {
          return [...current.filter((entry) => entry.isFinal), item];
        }
        return [
          ...current.filter((entry) => entry.id !== item.id && entry.isFinal),
          item,
        ];
      });
      return;
    }

    if (event.type === "transcript_patch_last") {
      const append = String(event.append || "");
      if (!append) return;
      setTranscript((current) => {
        let lastFinalIndex = -1;
        for (let i = current.length - 1; i >= 0; i -= 1) {
          if (current[i].isFinal) {
            lastFinalIndex = i;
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
        if (event.message) notify(String(event.message), "info");
      }
      return;
    }

    if (event.type === "suggestion_item") {
      const streamId = String(event.streamId || "");
      const incoming = event.suggestion as Suggestion | undefined;
      if (!streamId || !incoming) return;
      const itemIndex = Math.max(0, Number(event.index ?? 0));
      const rawAt = Number(event.at || Date.now());
      const normalizedAt = rawAt < 10_000_000_000 ? rawAt * 1000 : rawAt;
      const hits = (event.hits || []) as SuggestionBatch["hits"];
      const contextRange =
        event.context && typeof event.context === "object"
          ? (event.context as SuggestionContextRange)
          : undefined;
      const triggerExcerpt = event.triggerExcerpt
        ? String(event.triggerExcerpt)
        : undefined;
      const expectedCount =
        Number(event.expectedCount) > 0 ? Number(event.expectedCount) : undefined;
      setBatches((current) => {
        const existingIdx = current.findIndex((b) => b.id === streamId);
        if (existingIdx >= 0) {
          return current.map((batch) => {
            if (batch.id !== streamId) return batch;
            const nextSuggestions = batch.suggestions.slice();
            if (itemIndex < nextSuggestions.length) {
              nextSuggestions[itemIndex] = {
                ...incoming,
                adopted: nextSuggestions[itemIndex]?.adopted,
              };
            } else {
              nextSuggestions.push(incoming);
            }
            return {
              ...batch,
              suggestions: nextSuggestions,
              hits: hits.length ? hits : batch.hits,
              triggerExcerpt: triggerExcerpt || batch.triggerExcerpt,
              elapsed: Number(event.elapsed || batch.elapsed || 0),
              streaming: true,
              expectedCount: expectedCount ?? batch.expectedCount,
              runtime: {
                ...batch.runtime,
                firstLatency:
                  event.firstLatency != null
                    ? Number(event.firstLatency)
                    : batch.runtime?.firstLatency,
                trigger: String(event.trigger || batch.runtime?.trigger || "auto"),
              },
            };
          });
        }
        const streamedBatch: SuggestionBatch = {
          id: streamId,
          suggestions: [incoming],
          hits,
          context: contextRange,
          triggerExcerpt,
          elapsed: Number(event.elapsed || 0),
          at: normalizedAt,
          streaming: true,
          expectedCount,
          runtime: {
            trigger: String(event.trigger || "auto"),
            firstLatency:
              event.firstLatency != null ? Number(event.firstLatency) : undefined,
          },
        };
        return [streamedBatch, ...current];
      });
      return;
    }

    if (event.type === "tone_changed") {
      const nextTone = String(event.responseTone || "") as ResponseTone;
      if (nextTone && nextTone in RESPONSE_TONE_META) {
        setMeetingDraft((cur) =>
          cur.responseTone === nextTone ? cur : { ...cur, responseTone: nextTone },
        );
      }
      return;
    }

    if (event.type === "suggestion_adopted") {
      const targetBatchId = String(event.batchId || "");
      const pos = Number(event.position);
      if (targetBatchId) {
        setBatches((current) =>
          current.map((batch) =>
            batch.id !== targetBatchId
              ? batch
              : {
                  ...batch,
                  suggestions: batch.suggestions.map((s, idx) => ({
                    ...s,
                    adopted: pos >= 0 && idx === pos,
                  })),
                },
          ),
        );
      }
      return;
    }

    if (event.type === "suggestion_rewritten") {
      const targetBatchId = String(event.batchId || "");
      const pos = Number(event.position);
      const nextSuggestion = event.suggestion as Suggestion | undefined;
      setRewritingKey((cur) => (cur === `${targetBatchId}:${pos}` ? null : cur));
      if (targetBatchId && nextSuggestion && Number.isInteger(pos) && pos >= 0) {
        setBatches((current) =>
          current.map((batch) =>
            batch.id !== targetBatchId
              ? batch
              : {
                  ...batch,
                  suggestions: batch.suggestions.map((s, idx) =>
                    idx === pos
                      ? { ...nextSuggestion, adopted: s.adopted, category: s.category }
                      : s,
                  ),
                },
          ),
        );
      }
      return;
    }

    if (event.type === "suggestions") {
      setSuggesting(false);
      const streamId = String(event.streamId || "");
      const incomingSuggestions = (event.suggestions || []) as Suggestion[];
      const incomingHits = (event.hits || []) as SuggestionBatch["hits"];
      const incomingContext =
        event.context && typeof event.context === "object"
          ? (event.context as SuggestionContextRange)
          : undefined;
      const incomingExcerpt = event.triggerExcerpt
        ? String(event.triggerExcerpt)
        : undefined;
      const incomingParseError =
        (event.parseError as SuggestionBatch["parseError"]) || undefined;
      const incomingRuntime =
        event.runtime && typeof event.runtime === "object"
          ? (event.runtime as SuggestionBatch["runtime"])
          : {
              provider: String(event.provider || ""),
              model: String(event.model || ""),
              elapsed: Number(event.elapsed || 0),
              trigger: String(event.trigger || "auto"),
            };
      const rawAt = Number(event.at || Date.now());
      const normalizedAt = rawAt < 10_000_000_000 ? rawAt * 1000 : rawAt;
      setBatches((current) => {
        if (streamId) {
          const existing = current.find((b) => b.id === streamId);
          if (existing) {
            return current.map((batch) => {
              if (batch.id !== streamId) return batch;
              const adoptedIndex = batch.suggestions.findIndex((s) => s.adopted);
              const mergedSuggestions = incomingSuggestions.map((s, idx) =>
                idx === adoptedIndex ? { ...s, adopted: true } : s,
              );
              return {
                ...batch,
                suggestions: mergedSuggestions,
                hits: incomingHits,
                context: incomingContext ?? batch.context,
                triggerExcerpt: incomingExcerpt || batch.triggerExcerpt,
                parseError: incomingParseError,
                runtime: incomingRuntime,
                elapsed: Number(event.elapsed || 0),
                at: normalizedAt,
                streaming: false,
                expectedCount: undefined,
              };
            });
          }
        }
        return [
          {
            id: streamId || `batch-${++idCounterRef.current}`,
            suggestions: incomingSuggestions,
            hits: incomingHits,
            context: incomingContext,
            triggerExcerpt: incomingExcerpt,
            parseError: incomingParseError,
            runtime: incomingRuntime,
            elapsed: Number(event.elapsed || 0),
            at: normalizedAt,
          },
          ...current,
        ];
      });
      return;
    }

    if (event.type === "answer_status" && event.status === "generating") {
      const id = `answer-${++idCounterRef.current}`;
      answerStreamIdRef.current = id;
      setIsAskingStream(true);
      setStreamingAnswerBatchId(id);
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
        runtime: { trigger: "ask" },
        elapsed: 0,
        at: Date.now(),
      };
      setBatches((current) => [placeholder, ...current]);
      return;
    }

    if (event.type === "answer_delta") {
      const id = answerStreamIdRef.current;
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
      const id = answerStreamIdRef.current;
      const hits = (event.hits || []) as SuggestionBatch["hits"];
      const grounded =
        typeof event.grounded === "boolean"
          ? event.grounded
          : hits.length > 0;
      const explicitRefs = Array.isArray(event.references)
        ? (event.references as unknown[]).map((r) => String(r || "")).filter(Boolean)
        : null;
      const refs =
        explicitRefs !== null
          ? explicitRefs
          : grounded
            ? (hits.map((hit) => hit.source).filter(Boolean) as string[])
            : [];
      const answerLevel: Suggestion["level"] = grounded
        ? "grounded"
        : "advisory";
      const sensitive = event.sensitive ? String(event.sensitive) : undefined;

      answerStreamIdRef.current = null;
      setIsAskingStream(false);
      setStreamingAnswerBatchId(null);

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
                      grounded,
                      script: String(
                        event.answer || batch.suggestions[0].script,
                      ),
                      references: refs,
                      sensitive,
                    },
                  ],
                }
              : batch,
          ),
        );
        return;
      }

      setBatches((current) => [
        {
          id: `answer-${++idCounterRef.current}`,
          suggestions: [
            {
              level: answerLevel,
              grounded,
              intent: `你的问题：${String(event.question || "")}`,
              script: String(event.answer || ""),
              references: refs,
              sensitive,
            },
          ],
          hits,
          runtime: { trigger: "ask" },
          context:
            event.context && typeof event.context === "object"
              ? (event.context as SuggestionContextRange)
              : undefined,
          elapsed: Number(event.elapsed || 0),
          at: Date.now(),
        },
        ...current,
      ]);
      return;
    }

    if (event.type === "error") {
      const errorMessage = String(event.message || "").trim();
      const currentMid = activeMeetingIdRef.current;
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
      if (event.stage === "rewrite") {
        setRewritingKey(null);
        notify(errorMessage || "换个说法失败", "warning");
        return;
      }
      if (event.stage === "suggestion") {
        setSuggesting(false);
        setBatches((current) =>
          current.some((b) => b.streaming)
            ? current.map((b) =>
                b.streaming
                  ? { ...b, streaming: false, expectedCount: undefined }
                  : b,
              )
            : current,
        );
        answerStreamIdRef.current = null;
        setIsAskingStream(false);
        setStreamingAnswerBatchId(null);
        setStatusMessage(errorMessage || "建议生成失败");
        return;
      }
      const nonFatalStages = new Set([
        "voiceprint",
        "recording_file",
        "asr_stop",
      ]);
      if (
        event.fatal === false ||
        nonFatalStages.has(String(event.stage || ""))
      ) {
        notify(formatMeetingStartupError(event), "warning");
        return;
      }
      meetingFatalErrorRef.current = true;
      meetingStartRequestedRef.current = false;
      answerStreamIdRef.current = null;
      setIsAskingStream(false);
      setStreamingAnswerBatchId(null);
      setSuggesting(false);
      setMeetingStatus("error");
      setMeetingEndedAt((current) => current || Date.now());
      const formatted = formatMeetingStartupError(event);
      setMeetingErrorMessage(formatted);
      setStatusMessage(formatted);
      return;
    }

    if (event.type === "ended" || event.type === "bridge_closed") {
      if (event.type === "bridge_closed" && meetingFatalErrorRef.current) {
        return;
      }
      meetingStartRequestedRef.current = false;
      answerStreamIdRef.current = null;
      setIsAskingStream(false);
      setStreamingAnswerBatchId(null);
      setSuggesting(false);
      setMeetingStatus("ended");
      setMeetingEndedAt((current) => current || Date.now());
      setStatusMessage("会议已结束，记录已保存在本机");
    }
  }
  handleMeetingEventRef.current = handleMeetingEvent;

  // ── Meeting Actions: Prepare, Start, Cancel Start, Pause, Stop, Ask ───────
  // P0 #1: NEVER wipe an active meeting when entering prepare!
  const enterPrepare = useCallback(
    (mode?: "in_person" | "online") => {
      if (meetingInProgress) {
        setScreen("meeting");
        return;
      }
      if (draftOpenRef.current) {
        if (mode) {
          setMeetingDraft((cur) => ({ ...cur, meetingMode: mode }));
        }
        setScreen("prepare");
        return;
      }
      draftOpenRef.current = true;
      meetingStartRequestedRef.current = false;
      setActiveMeetingId(null);
      activeMeetingIdRef.current = null;
      setActiveMeetingTitle("");
      activeMeetingTitleRef.current = "";
      setMeetingStartedAt(null);
      setMeetingEndedAt(undefined);
      setMeetingErrorMessage(null);
      setTranscript([]);
      setBatches([]);
      setRecordedAudio(null);
      setLastMeetingError(undefined);
      setSpeakers({});
      setMeetingProjectId(null);
      setProjectDocIds([]);
      setSelectedDocIds([]);
      setSceneRecommendation(null);
      setSceneSelectionTouched(false);
      setMeetingDraft(createFreshDraft(persisted, mode));
      setScreen("prepare");
    },
    [meetingInProgress, persisted, setScreen],
  );

  const handlePrepareImportDocs = useCallback(
    async (
      kind: "files" | "folder" | "paths",
      filePaths?: string[],
    ) => {
      const bridge = window.meetingCopilot;
      if (!bridge) {
        notify("桌面服务未连接，无法导入本地文档", "warning");
        return;
      }
      if (prepareImportingLabel) return;
      const label =
        kind === "folder"
          ? "正在扫描文件夹并关联本场文档…"
          : kind === "paths"
            ? `正在导入 ${filePaths?.length || 0} 个拖拽项…`
            : "正在导入所选文档…";
      setPrepareImportingLabel(label);
      const targetProjectId = meetingProjectId ?? undefined;
      try {
        const res =
          kind === "folder"
            ? await bridge.pickDocumentFolder(targetProjectId)
            : kind === "paths"
              ? await bridge.addDocumentPaths(filePaths || [], targetProjectId)
              : await bridge.pickDocuments(targetProjectId);
        const refreshed = await refreshKnowledge();
        const latestDocs = refreshed?.nextDocuments || res.documents || [];
        const validSet = new Set(
          latestDocs.filter((d) => d.exists).map((d) => d.id),
        );
        const touched = (res.touchedIds || []).filter((id) => validSet.has(id));
        if (targetProjectId) {
          const updatedIds = await bridge.getProjectDocuments(targetProjectId);
          setProjectDocIds(updatedIds);
        }
        if (touched.length > 0) {
          setSelectedDocIds((cur) => Array.from(new Set([...cur, ...touched])));
        }
        if (res.errors?.length) {
          const first = res.errors[0];
          notify(
            `已关联 ${touched.length || res.added} 份，${res.errors.length} 份未导入：${first.name}（${first.message}）`,
            "warning",
          );
        } else if (res.added > 0) {
          notify(
            targetProjectId
              ? `已导入 ${res.added} 份文档，已归入当前项目并自动勾选`
              : `已导入 ${res.added} 份文档并自动勾选本场使用`,
            "success",
          );
        } else if (touched.length > 0) {
          notify(`已自动勾选 ${touched.length} 份知识库已有文档`, "info");
        } else if (kind !== "files" && kind !== "folder") {
          notify("未导入新文档（可能不支持该格式）", "info");
        }
      } catch (error) {
        notify(
          error instanceof Error ? error.message : "导入文档失败",
          "error",
        );
      } finally {
        setPrepareImportingLabel(null);
      }
    },
    [meetingProjectId, notify, prepareImportingLabel, refreshKnowledge],
  );

  const reuseLastConfig = useCallback(() => {
    if (!lastMeetingConfig) return;
    pendingReuseDocsRef.current = [...lastMeetingConfig.docIds];
    setSceneSelectionTouched(true);
    setMeetingProjectId(lastMeetingConfig.projectId);
    setMeetingDraft((cur) => ({
      ...cur,
      meetingMode: lastMeetingConfig.meetingMode,
      scene: lastMeetingConfig.scene,
      roleOverride: undefined,
      asrLang: lastMeetingConfig.asrLang,
      responseTone: lastMeetingConfig.responseTone || "direct",
      customTonePrompt: lastMeetingConfig.customTonePrompt,
    }));
    notify("已复用上次会议配置", "info");
  }, [lastMeetingConfig, notify]);

  const handleSelectDevice = useCallback(
    (deviceIndex: number, deviceName?: string) => {
      const matched = devices.find((d) => d.index === deviceIndex);
      setPersisted((cur) => ({
        ...cur,
        selectedDevice: deviceIndex,
        selectedDeviceName: deviceName || matched?.name || cur.selectedDeviceName,
      }));
      setDeviceTestStatus("idle");
      audioLevelStore.set(0);
    },
    [devices],
  );

  const testInputDevice = useCallback(async () => {
    if (persisted.selectedDevice === undefined) return;
    setDeviceTestStatus("testing");
    audioLevelStore.set(0);
    if (!window.meetingCopilot) {
      audioLevelStore.set(0.55);
      window.setTimeout(() => {
        audioLevelStore.set(0.12);
        setDeviceTestStatus("success");
      }, 900);
      return;
    }
    try {
      discardStandby();
      await window.meetingCopilot.testInputDevice(persisted.selectedDevice);
      setDeviceTestStatus("success");
    } catch {
      setDeviceTestStatus("error");
    }
  }, [persisted.selectedDevice, discardStandby]);

  const startMeeting = useCallback(async () => {
    if (projectDocumentsLoading) {
      notify("项目资料仍在加载，请稍候再开始会议", "warning");
      return;
    }
    if (meetingStartRequestedRef.current || deviceTestStatus === "testing") {
      return;
    }

    const currentTitle =
      meetingDraft.title.trim() || generateDefaultMeetingTitle();
    setActiveMeetingTitle(currentTitle);
    activeMeetingTitleRef.current = currentTitle;

    // Remember this meeting's config for next "复用上次配置"
    setLastMeetingConfig({
      meetingMode: meetingDraft.meetingMode,
      scene: meetingDraft.scene,
      asrLang: meetingDraft.asrLang,
      responseTone: meetingDraft.responseTone,
      customTonePrompt: meetingDraft.customTonePrompt,
      projectId: meetingProjectId,
      docIds: [...selectedDocIds],
    });

    ++warmupRequestIdRef.current;
    draftOpenRef.current = false;
    const candidate = preparedMeetingRef.current;
    const prepared =
      candidate?.signature === preparationSignature() ? candidate : null;
    preparedMeetingRef.current = null;
    setStandbyState("idle");

    const createdAt = Date.now();
    const recordId =
      prepared?.id ||
      `meeting-${createdAt}-${Math.random().toString(36).slice(2, 8)}`;
    const scopeDocuments = selectedMeetingDocuments();
    const bridgeOptions = prepared?.options || meetingBridgeOptions(recordId);

    meetingStartRequestedRef.current = true;
    setScreenState("meeting");
    setTranscript([]);
    setBatches([]);
    setActiveMeetingId(recordId);
    activeMeetingIdRef.current = recordId;
    lastIncrementalRecordRef.current = null;
    incrementalDirtySinceRef.current = null;
    answerStreamIdRef.current = null;
    setIsAskingStream(false);
    setStreamingAnswerBatchId(null);
    setMeetingStartedAt(null);
    setMeetingEndedAt(undefined);
    setMeetingErrorMessage(null);
    setSelectedRecordId(null);
    setRecordingPaused(false);
    setSuggestionsPaused(false);
    manualSuggestionsPausedRef.current = false;
    setRecordedAudio(null);
    setRecordingCue(false);
    beginRecordingSentRef.current = true;
    setHotwordsStatus({
      status: "pending",
      count: 0,
      vocabularyId: null,
      reason: null,
    });
    setLastMeetingError(undefined);
    setSpeakers({});
    asrChannelErrorsRef.current = {};
    meetingFatalErrorRef.current = false;
    setAsrConnection(null);
    setMeetingStatus("starting");
    setStatusMessage("正在打开音频设备…");

    // Browser demo mode
    if (!window.meetingCopilot) {
      window.setTimeout(() => {
        const liveAt = Date.now();
        setMeetingStartedAt(liveAt);
        const freshDemo = createDemoData(liveAt);
        const timedDemo = freshDemo.transcript.map((item, idx) => {
          const win = DEMO_AUDIO_WINDOWS[idx] || DEMO_AUDIO_WINDOWS.at(-1)!;
          return {
            ...item,
            at: liveAt + win[1] * 1000,
            audioStartMs: win[0] * 1000,
            audioEndMs: win[1] * 1000,
          };
        });
        setTranscript(timedDemo);
        setBatches([freshDemo.batch]);
        registerSpeakersFrom(timedDemo, "me");
        setMeetingStatus("live");
        setStatusMessage("演示模式：模拟实时转写与 AI 话术建议");
      }, 550);
      return;
    }

    try {
      await window.meetingCopilot.startMeeting(bridgeOptions);
      preparedMeetingRef.current = null;
      await window.meetingCopilot.saveMeetingRecord({
        id: recordId,
        title: currentTitle,
        startedAt: createdAt,
        status: "active",
        meetingMode: meetingDraft.meetingMode,
        scene: meetingDraft.scene,
        responseTone: meetingDraft.responseTone,
        customTonePrompt:
          meetingDraft.responseTone === "custom"
            ? meetingDraft.customTonePrompt
            : "",
        projectId: meetingProjectId,
        runtimeConfig: buildRuntimeConfigSnapshot(
          persisted,
          meetingDraft,
          serviceStatus,
          { status: "pending", count: 0, vocabularyId: null, reason: null },
        ),
        hotwords: { status: "pending", count: 0 },
        transcript: [],
        batches: [],
        documents: scopeDocuments,
      });
      bumpHistoryRevision();
    } catch (error) {
      meetingStartRequestedRef.current = false;
      meetingFatalErrorRef.current = true;
      setMeetingStatus("error");
      setMeetingEndedAt(Date.now());
      const msg = formatMeetingStartupError({
        type: "error",
        stage: "bridge",
        message: error instanceof Error ? error.message : "启动失败",
      });
      setMeetingErrorMessage(msg);
      setStatusMessage(msg);
    }
  }, [
    bumpHistoryRevision,
    deviceTestStatus,
    meetingBridgeOptions,
    meetingDraft,
    meetingProjectId,
    notify,
    persisted,
    preparationSignature,
    projectDocumentsLoading,
    registerSpeakersFrom,
    selectedDocIds,
    selectedMeetingDocuments,
    serviceStatus,
  ]);

  const cancelStart = useCallback(async () => {
    meetingStartRequestedRef.current = false;
    setRecordingCue(false);
    setMeetingStatus("idle");
    setActiveMeetingId(null);
    activeMeetingIdRef.current = null;
    draftOpenRef.current = true;
    setScreenState("prepare");
    if (window.meetingCopilot) {
      await window.meetingCopilot.stopMeeting().catch(() => {});
    }
    notify("已取消启动会议", "info");
  }, [notify]);

  const stopMeeting = useCallback(async () => {
    try {
      await meetingNotes.flushAll();
    } catch {
      notify("笔记保存失败，草稿已保留；请稍后重试", "warning");
    }

    meetingStartRequestedRef.current = false;
    setMeetingStatus("stopping");
    setStatusMessage("正在安全结束录音…");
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
    if (!result.ok) {
      setMeetingStatus("ended");
      setMeetingEndedAt((cur) => cur || Date.now());
      setStatusMessage("会议已结束（后台服务此前已退出）");
    }
  }, [notify]);

  const requestEndMeeting = useCallback(() => {
    setRootConfirm({
      title: "结束当前会议？",
      description:
        "结束会议将立即停止录音与实时转写，并把本场转写、建议和笔记完整保存在本机。",
      confirmLabel: "结束并保存",
      variant: "warning",
      action: () => stopMeeting(),
    });
  }, [stopMeeting]);

  // P0 #3: Separate manual suggestion pause from recording pause!
  const toggleRecording = useCallback(async () => {
    const nextRecordingPaused = !recordingPaused;
    const nextSuggestionsPaused = nextRecordingPaused
      ? true
      : manualSuggestionsPausedRef.current;

    setRecordingPaused(nextRecordingPaused);
    setSuggestionsPaused(nextSuggestionsPaused);
    if (nextRecordingPaused) audioLevelStore.set(0);
    setStatusMessage(
      nextRecordingPaused
        ? "录制已暂停，暂停期间不会转写"
        : "麦克风已连接，正在听取会议",
    );

    if (window.meetingCopilot) {
      try {
        await window.meetingCopilot.setMeetingControls({
          recordingPaused: nextRecordingPaused,
          suggestionsPaused: nextSuggestionsPaused,
        });
      } catch (error) {
        setRecordingPaused(recordingPaused);
        setSuggestionsPaused(suggestionsPaused);
        notify(
          error instanceof Error ? error.message : "切换录制状态失败",
          "error",
        );
      }
    }
  }, [recordingPaused, suggestionsPaused, notify]);

  const toggleSuggestions = useCallback(async () => {
    if (meetingStatus !== "live") return;
    const nextSuggestionsPaused = !suggestionsPaused;
    manualSuggestionsPausedRef.current = nextSuggestionsPaused;
    setSuggestionsPaused(nextSuggestionsPaused);
    if (window.meetingCopilot) {
      try {
        await window.meetingCopilot.setMeetingControls({
          suggestionsPaused: nextSuggestionsPaused,
        });
      } catch {
        manualSuggestionsPausedRef.current = suggestionsPaused;
        setSuggestionsPaused(suggestionsPaused);
      }
    }
  }, [meetingStatus, suggestionsPaused]);

  const suggestNow = useCallback(() => {
    if (meetingStatus !== "live") return;
    if (!window.meetingCopilot) {
      const fresh = createDemoData(Date.now()).batch;
      setBatches((cur) => [
        { ...fresh, id: `demo-manual-${Date.now()}`, at: Date.now() },
        ...cur,
      ]);
      notify("已生成一轮演示建议", "info");
      return;
    }
    window.meetingCopilot
      .suggestNow()
      .catch((error) =>
        notify(error instanceof Error ? error.message : "生成建议失败", "error"),
      );
  }, [meetingStatus, notify]);

  // P0 #4: Guard strictly on live + !isAskingStream; NEVER fall through to demo when bridge exists!
  const sendQuestion = useCallback(
    async (raw: string) => {
      const value = raw.trim();
      if (!value) return;
      if (meetingStatus !== "live" || isAskingStream) return;

      if (window.meetingCopilot) {
        try {
          await window.meetingCopilot.ask(value);
        } catch (error) {
          notify(
            error instanceof Error ? error.message : "提问发送失败",
            "error",
          );
        }
        return;
      }

      // Browser demo mode ONLY (window.meetingCopilot is undefined)
      const qId = `answer-${Date.now()}`;
      setIsAskingStream(true);
      setStreamingAnswerBatchId(qId);
      setBatches((cur) => [
        {
          id: qId,
          at: Date.now(),
          elapsed: 1.1,
          runtime: { trigger: "ask", provider: "aliyun", model: "qwen-flash" },
          hits: [
            {
              source: "产品功能清单.md",
              text: "标准版支持固定审批节点；按条件动态分支需定制开发。",
            },
          ],
          suggestions: [
            {
              level: "grounded",
              grounded: true,
              intent: `你的问题：${value}`,
              script:
                "建议先确认审批规则是否需要业务人员自行维护，再决定采用规则配置器还是按一期定制范围报价。",
              references: ["产品功能清单.md"],
            },
          ],
        },
        ...cur,
      ]);
      window.setTimeout(() => {
        setIsAskingStream(false);
        setStreamingAnswerBatchId(null);
      }, 350);
    },
    [meetingStatus, isAskingStream, notify],
  );

  // ── Record Open / Finalize / Export / Delete / Data Clear ─────────────────
  const openRecord = useCallback(
    async (recordId: string) => {
      try {
        await meetingNotes.flushAll();
      } catch {
        notify("笔记保存失败，请重试后再打开会议", "error");
        return;
      }
      if (recordId === activeMeetingId && meetingInProgress) {
        setScreenState("meeting");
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
        notify("这条会议记录无法读取", "error");
        return;
      }
      setSelectedRecordId(record.id);
      setScreenState("history-detail");
    },
    [activeMeetingId, meetingInProgress, records, notify],
  );

  const finalizeStaleRecord = useCallback(
    async (recordId: string) => {
      const record =
        (window.meetingCopilot
          ? await window.meetingCopilot.loadMeetingRecord(recordId)
          : records.find((item) => item.id === recordId)) || null;
      if (!record) {
        notify("这条会议记录无法读取", "error");
        return;
      }
      const lastAt = record.transcript.at(-1)?.at;
      await saveRecord({
        ...record,
        status: "interrupted",
        endedAt: record.endedAt || lastAt || record.startedAt,
      });
      notify("已将这场遗留会议标记为异常中断", "info");
    },
    [records, saveRecord, notify],
  );

  const exportRecord = useCallback(
    async (
      recordId: string,
      format: "md" | "txt",
      transcriptVersion: TranscriptVersionKind,
    ) => {
      if (!window.meetingCopilot) {
        notify("Web 演示模式下无法导出本地文件", "info");
        return;
      }
      try {
        await meetingNotes.flush(recordId);
        const result = await window.meetingCopilot.exportMeetingRecord(
          recordId,
          format,
          { transcriptVersion },
        );
        if (result.canceled) return;
        notify(
          result.ok ? `已导出到 ${result.path}` : "导出失败",
          result.ok ? "success" : "error",
        );
      } catch (error) {
        notify(error instanceof Error ? error.message : "导出失败", "error");
      }
    },
    [notify],
  );

  const exportMinutes = useCallback(
    async (recordId: string) => {
      if (!window.meetingCopilot?.exportMeetingMinutes) {
        notify("Web 演示模式下无法导出本地纪要文件", "info");
        return;
      }
      try {
        await meetingNotes.flush(recordId);
        const result = await window.meetingCopilot.exportMeetingMinutes(recordId);
        if (result.canceled) return;
        notify(
          result.ok
            ? `纪要已导出到 ${result.path}`
            : result.message || "导出纪要失败",
          result.ok ? "success" : "error",
        );
      } catch (error) {
        notify(error instanceof Error ? error.message : "导出纪要失败", "error");
      }
    },
    [notify],
  );

  const deleteRecords = useCallback(
    async (recordIds: string[]): Promise<boolean> => {
      const ids = Array.from(new Set(recordIds)).filter(Boolean);
      if (!ids.length) return false;
      try {
        await meetingNotes.flushAll();
        if (!window.meetingCopilot) {
          setRecords((current) => {
            const next = current.filter((r) => !ids.includes(r.id));
            localStorage.setItem(
              "meeting-copilot-records",
              JSON.stringify(next),
            );
            return next;
          });
        } else {
          const result = await window.meetingCopilot.deleteMeetingRecords(ids);
          if (result.canceled) return false;
          if (!result.ok) {
            notify("会议删除失败", "error");
            return false;
          }
          setRecords((current) => current.filter((r) => !ids.includes(r.id)));
        }
        meetingNotes.forget(ids);
        if (selectedRecordId && ids.includes(selectedRecordId)) {
          setSelectedRecordId(null);
          setScreenState("history");
        }
        bumpHistoryRevision();
        notify(
          ids.length === 1 ? "会议记录已删除" : `已删除 ${ids.length} 场会议`,
          "info",
        );
        return true;
      } catch (error) {
        notify(
          error instanceof Error ? error.message : "会议删除失败",
          "error",
        );
        return false;
      }
    },
    [selectedRecordId, bumpHistoryRevision, notify],
  );

  const handleDataCleared = useCallback(async () => {
    setRecords([]);
    setProjects([]);
    setDocuments([]);
    setSelectedRecordId(null);
    setMeetingProjectId(null);
    setProjectDocIds([]);
    setSelectedDocIds([]);
    setBackgroundTasks({});
    bumpHistoryRevision();
    await refreshKnowledge().catch(() => {});
    await refreshServiceStatus(persisted).catch(() => {});
  }, [bumpHistoryRevision, persisted, refreshKnowledge, refreshServiceStatus]);

  const dismissMigrationNotices = useCallback(() => {
    setPersisted((cur) => ({ ...cur, migrationNotices: [] }));
    void window.meetingCopilot?.dismissMigrationNotices?.().catch(() => {});
  }, []);

  const cancelVoiceprintEnroll = useCallback(async () => {
    if (!window.meetingCopilot?.cancelVoiceprintEnroll) return;
    try {
      await window.meetingCopilot.cancelVoiceprintEnroll();
      setVoiceprintEnrollState(INITIAL_ENROLL_STATE);
      notify("已取消声纹录制", "info");
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "取消声纹录制失败",
        "error",
      );
    }
  }, [notify]);

  const openSettingsTab = useCallback(
    (tab: SettingsTabId) => {
      setSettingsTab(tab);
      setScreen("settings");
    },
    [setScreen],
  );

  const openKnowledgeTab = useCallback(
    (tab: KnowledgeHubTab) => {
      setKnowledgeTab(tab);
      setScreen(
        tab === "projects"
          ? "projects"
          : tab === "glossary"
            ? "glossary"
            : "knowledge",
      );
    },
    [setScreen],
  );

  // ── Derived Chrome Props ──────────────────────────────────────────────────
  const selectedRecord = useMemo(
    () => records.find((r) => r.id === selectedRecordId) || null,
    [records, selectedRecordId],
  );

  const asrReadyForBadge = useMemo(() => {
    if (!serviceStatus) return true;
    if (serviceStatus.asr.provider === "local") {
      return localAsrModels.some((m) => m.installed);
    }
    return Boolean(serviceStatus.asr.ok);
  }, [serviceStatus, localAsrModels]);

  const settingsNeedsAttention = Boolean(
    serviceStatus && (!asrReadyForBadge || !serviceStatus.llm.ok),
  );

  const railMeetingStatus: RailMeetingState = useMemo(() => {
    if (meetingInProgress) {
      if (meetingStatus === "starting") return "preparing";
      if (meetingStatus === "stopping") return "stopping";
      return recordingPaused ? "paused" : "live";
    }
    return meetingStatus === "ended" ? "ended" : "idle";
  }, [meetingInProgress, meetingStatus, recordingPaused]);

  const activeMeetingIndicator: ActiveMeetingIndicator | null = useMemo(() => {
    if (!meetingInProgress) return null;
    return {
      title: activeMeetingTitle || meetingDraft.title || "进行中的会议",
      status:
        meetingStatus === "starting"
          ? "preparing"
          : meetingStatus === "stopping"
            ? "stopping"
            : recordingPaused
              ? "paused"
              : "live",
    };
  }, [
    meetingInProgress,
    activeMeetingTitle,
    meetingDraft.title,
    meetingStatus,
    recordingPaused,
  ]);

  const titlebarSubtitle = useMemo(() => {
    switch (screen) {
      case "home":
        return "工作台";
      case "prepare":
        return "会前准备";
      case "meeting":
        return activeMeetingTitle || meetingDraft.title || "会议控制台";
      case "history":
        return "会议历史";
      case "history-detail":
        return selectedRecord?.title || "会议详情";
      case "projects":
      case "knowledge":
      case "glossary":
        return "知识与项目";
      case "settings":
        return "设置";
    }
  }, [screen, activeMeetingTitle, meetingDraft.title, selectedRecord]);

  const sortedBackgroundTasks = useMemo(
    () =>
      Object.values(backgroundTasks).sort((a, b) => b.startedAt - a.startedAt),
    [backgroundTasks],
  );

  const isKnowledgeHubScreen =
    screen === "projects" || screen === "knowledge" || screen === "glossary";

  const workspaceClassName =
    screen === "history-detail"
      ? "workspace locked-scroll detail-workspace"
      : screen === "meeting"
        ? "workspace locked-scroll"
        : "workspace";

  return (
    <div className="desktop-frame">
      <WindowTitleBar
        isDesktop={isDesktop}
        subtitle={titlebarSubtitle}
        activeMeeting={activeMeetingIndicator}
        onJumpToMeeting={() => setScreen("meeting")}
        backgroundTasks={sortedBackgroundTasks}
        onSelectTask={(task) => {
          if (task.targetId) void openRecord(task.targetId);
        }}
        onDismissTask={dismissBackgroundTask}
        onClearFinishedTasks={clearFinishedBackgroundTasks}
        migrationNoticesCount={persisted.migrationNotices?.length || 0}
        onOpenMigrationNotices={() => setScreen("home")}
      />

      <div className="app-shell">
        <AppRail
          activeScreen={screen}
          onNavigate={(target) => {
            if (target === "prepare") {
              enterPrepare();
            } else if (target === "settings") {
              openSettingsTab("tips");
            } else if (target === "knowledge") {
              openKnowledgeTab(knowledgeTab);
            } else {
              setScreen(target);
            }
          }}
          expanded={persisted.railExpanded !== false}
          onToggleExpanded={() =>
            setPersisted((cur) => ({
              ...cur,
              railExpanded: cur.railExpanded === false,
            }))
          }
          theme={persisted.theme}
          onToggleTheme={toggleTheme}
          meetingStatus={railMeetingStatus}
          settingsNeedsAttention={settingsNeedsAttention}
        />

        <main className={workspaceClassName}>
          {screen === "home" && (
            <HomeScreen
              records={records}
              serviceStatus={serviceStatus}
              serviceStatusLoading={serviceStatusLoading}
              devices={devices}
              localAsrModels={localAsrModels}
              migrationNotices={persisted.migrationNotices || []}
              meetingInProgress={meetingInProgress}
              activeMeetingTitle={activeMeetingTitle || meetingDraft.title}
              activeMeetingId={activeMeetingId}
              onDismissMigrationNotices={dismissMigrationNotices}
              onPrepare={() => enterPrepare()}
              onQuickStart={(mode) => enterPrepare(mode)}
              onReturnToMeeting={() => setScreen("meeting")}
              onOpenRecord={(id) => void openRecord(id)}
              onViewAllHistory={() => setScreen("history")}
              onOpenSettings={openSettingsTab}
              onOpenKnowledge={() => openKnowledgeTab("projects")}
            />
          )}

          {screen === "prepare" && (
            <PrepareScreen
              draft={meetingDraft}
              onDraftChange={(patch) =>
                setMeetingDraft((cur) => ({ ...cur, ...patch }))
              }
              onSelectScene={(scene) => {
                setSceneSelectionTouched(true);
                setMeetingDraft((cur) => ({ ...cur, scene }));
              }}
              globalDefaults={{
                userRole: persisted.userRole ?? "general",
                asrLang: persisted.asrLang || "zh_en",
                responseTone: persisted.responseTone || "direct",
                customTonePrompt: persisted.customTonePrompt || "",
              }}
              hasLastConfig={Boolean(lastMeetingConfig)}
              onReuseLastConfig={reuseLastConfig}
              serviceStatus={serviceStatus}
              localAsrModels={localAsrModels}
              devices={devices}
              selectedDevice={persisted.selectedDevice}
              selectedDeviceName={persisted.selectedDeviceName}
              deviceError={deviceError}
              deviceTestStatus={deviceTestStatus}
              onSelectDevice={handleSelectDevice}
              onRefreshDevices={() => void refreshDevices()}
              onTestDevice={() => void testInputDevice()}
              sceneRecommendation={sceneRecommendation}
              projects={projects}
              meetingProjectId={meetingProjectId}
              onSelectProject={(id) => {
                setProjectDocIds([]);
                setSelectedDocIds([]);
                setProjectDocumentsLoading(Boolean(id));
                setMeetingProjectId(id);
              }}
              documents={availableDocuments}
              selectedDocIds={selectedDocIds}
              projectDocumentsLoading={projectDocumentsLoading}
              onToggleDoc={(id) =>
                setSelectedDocIds((cur) =>
                  cur.includes(id)
                    ? cur.filter((x) => x !== id)
                    : [...cur, id],
                )
              }
              onSelectAllDocs={() =>
                setSelectedDocIds(
                  availableDocuments.filter((d) => d.exists).map((d) => d.id),
                )
              }
              onClearDocs={() => setSelectedDocIds([])}
              importingDocsLabel={prepareImportingLabel}
              onImportFiles={() => void handlePrepareImportDocs("files")}
              onImportFolder={() => void handlePrepareImportDocs("folder")}
              onDropFiles={(paths) => void handlePrepareImportDocs("paths", paths)}
              getPathForFile={window.meetingCopilot?.getPathForFile}
              standbyState={standbyState}
              standbyError={standbyError}
              standbyFatal={standbyFatal}
              onRetryStandby={() => void runMeetingStandby()}
              onStart={() => void startMeeting()}
              onOpenSettings={openSettingsTab}
              onManageKnowledge={() => openKnowledgeTab("documents")}
              onManageProjects={() => openKnowledgeTab("projects")}
            />
          )}

          {screen === "meeting" && (
            <MeetingScreen
              notesRecord={
                records.find((item) => item.id === activeMeetingId) || null
              }
              meetingId={activeMeetingId}
              title={activeMeetingTitle || meetingDraft.title}
              status={meetingStatus}
              statusMessage={statusMessage}
              errorMessage={meetingErrorMessage}
              recordingCue={recordingCue}
              startedAt={meetingStartedAt}
              endedAt={meetingEndedAt}
              meetingMode={meetingDraft.meetingMode}
              scene={meetingDraft.scene}
              responseTone={meetingDraft.responseTone || "direct"}
              silenceSeconds={persisted.silenceSeconds}
              transcript={transcript}
              batches={batches}
              speakers={speakers}
              meSpeakerId={meSpeakerId}
              recordingPaused={recordingPaused}
              suggestionsPaused={suggestionsPaused}
              suggesting={suggesting}
              isAskingStream={isAskingStream}
              streamingAnswerBatchId={streamingAnswerBatchId}
              rewritingKey={rewritingKey}
              liveLearningVoice={liveLearningVoice}
              asrConnection={asrConnection}
              resolveSpeakerName={stableDisplaySpeaker}
              resolveSpeakerKey={stableResolveSpeakerKey}
              onAsk={(q) => void sendQuestion(q)}
              onSuggestNow={suggestNow}
              onChangeTone={(tone) => void changeLiveTone(tone)}
              onRewrite={(bid, pos, mode) => void rewriteSuggestionItem(bid, pos, mode)}
              onOpenFloating={stableOnOpenFloating}
              onPauseRecording={() => void toggleRecording()}
              onPauseSuggestions={() => void toggleSuggestions()}
              onRequestEndMeeting={requestEndMeeting}
              onCancelStart={() => void cancelStart()}
              onCopy={stableOnCopy}
              onAdopt={stableAdoptSuggestion}
              onRenameSpeaker={renameSpeaker}
              onMarkAsMe={markAsMe}
              onMergeSpeaker={mergeSpeaker}
              onReassignSegments={(segIds, targetId) =>
                reassignSegments(segIds, targetId)
              }
              onReassignSegmentsToOther={reassignSegmentsToOther}
              onSplitToNewSpeaker={splitToNewSpeaker}
              onLearnLiveSample={requestLearnLiveSample}
              onViewMeetingDetail={(id) => void openRecord(id)}
              onGenerateMinutesNow={(id, title) => {
                void runGenerateMinutes(id, title);
                void openRecord(id);
              }}
              onStartNewMeeting={() => enterPrepare()}
            />
          )}

          {screen === "history" && (
            <HistoryScreen
              records={records}
              projects={projects}
              liveMeetingId={meetingInProgress ? activeMeetingId : null}
              backgroundTasks={backgroundTasks}
              refreshToken={historyRevision}
              onOpen={(id) => void openRecord(id)}
              onFinalizeStale={(id) => void finalizeStaleRecord(id)}
              onDelete={deleteRecords}
            />
          )}

          {screen === "history-detail" && selectedRecord && (
            <HistoryDetailScreen
              record={selectedRecord}
              onBack={() => setScreen("history")}
              onCopy={stableOnCopy}
              onExport={(format, version) =>
                void exportRecord(selectedRecord.id, format, version)
              }
              onExportMinutes={() => void exportMinutes(selectedRecord.id)}
              onDelete={() => deleteRecords([selectedRecord.id])}
              onNotify={notify}
              onPersist={(updated) => void saveRecord(updated)}
              onVoiceLearned={() =>
                setPersisted((cur) => ({ ...cur, voiceprintEnabled: true }))
              }
              llmProvider={persisted.llmProvider}
              llmModel={
                persisted.llmProvider === "custom"
                  ? persisted.customLlmModel
                  : persisted.llmModel
              }
              postMeetingAsrModel={persisted.postMeetingAsrModel}
              localAsrModels={localAsrModels}
              playbackBoost={(persisted.playbackBoost || 1) as PlaybackBoostValue}
              onPlaybackBoostChange={(boost) =>
                setPersisted((cur) => ({ ...cur, playbackBoost: boost }))
              }
              backgroundTasks={backgroundTasks}
              onDismissTask={dismissBackgroundTask}
              onGenerateMinutes={(id, title) =>
                void runGenerateMinutes(id, title)
              }
              onDiarizeMeeting={(id, title, opts) =>
                void runDiarizeMeeting(id, title, opts)
              }
            />
          )}

          {isKnowledgeHubScreen && (
            <KnowledgeHubScreen
              initialTab={
                screen === "projects"
                  ? "projects"
                  : screen === "glossary"
                    ? "glossary"
                    : knowledgeTab
              }
              projects={projects}
              documents={documents}
              records={records}
              demoGlossary={demoWorkspace?.glossary}
              asrProvider={persisted.asrProvider}
              asrModel={selectedAsrModelOf(persisted)}
              onRefresh={refreshKnowledge}
              onOpenMeeting={(id) => void openRecord(id)}
              onOpenAsrSettings={() => openSettingsTab("asr")}
              onGlossaryChanged={discardStandby}
              onNotify={notify}
            />
          )}

          {screen === "settings" && (
            <SettingsScreen
              initialTab={settingsTab}
              persisted={persisted}
              devices={devices}
              deviceError={deviceError}
              deviceTestStatus={deviceTestStatus}
              voiceprintEnrollState={voiceprintEnrollState}
              demoServiceStatus={demoWorkspace?.serviceStatus}
              demoLocalAsrModels={demoWorkspace?.localAsrModels}
              demoVoiceprintStatus={demoWorkspace?.voiceprintStatus}
              onChange={setPersisted}
              onSelectDevice={handleSelectDevice}
              onRefreshDevices={() => void refreshDevices()}
              onTestDevice={() => void testInputDevice()}
              onCancelVoiceprintEnroll={() => void cancelVoiceprintEnroll()}
              onServiceStatusUpdated={setServiceStatus}
              onLocalModelsUpdated={setLocalAsrModels}
              onDataCleared={handleDataCleared}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      <ConfirmModal
        open={Boolean(rootConfirm)}
        title={rootConfirm?.title || ""}
        description={rootConfirm?.description || ""}
        detail={rootConfirm?.detail}
        confirmLabel={rootConfirm?.confirmLabel || "确认"}
        variant={rootConfirm?.variant || "primary"}
        busy={rootConfirmBusy}
        onConfirm={async () => {
          if (!rootConfirm || rootConfirmBusy) return;
          setRootConfirmBusy(true);
          try {
            await rootConfirm.action();
            setRootConfirm(null);
          } finally {
            setRootConfirmBusy(false);
          }
        }}
        onCancel={() => {
          if (!rootConfirmBusy) setRootConfirm(null);
        }}
      />

      <ToastBanner toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
