import {
  AlertTriangle,
  ArrowUp,
  Check,
  ChevronDown,
  CircleStop,
  Copy,
  FileText,
  Info,
  Loader2,
  MessageSquareText,
  Mic2,
  MicOff,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  UserRoundCheck,
  Users,
  Volume2,
  X,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties, MouseEvent } from "react";
import {
  formatClock,
  getSceneMeta,
  groupSegmentsByPause,
  isAskAnswerBatch,
  mergeConsecutiveTranscript,
  placeFixedMenu,
  speakerColor,
} from "../constants";
import type { FixedMenuPosition } from "../constants";
import {
  findNearestSuggestionBatchForTranscript,
  findTranscriptIdsForContext,
  getSuggestionContext,
} from "../timeline";
import {
  AskDock,
  Badge,
  EmptyState,
  LiveMeter,
  MeetingNotesEditor,
  SpeakerMenu,
  SuggestionBatchGroup,
  Timecode,
} from "../components";
import type { SpeakerMenuOption } from "../components";
import {
  RESPONSE_TONE_META,
  type DisplayUtterance,
  type MeetingRecord,
  type MeetingScene,
  type ResponseTone,
  type RewriteSuggestionMode,
  type SpeakerProfile,
  type SuggestionBatch,
  type TranscriptItem,
} from "../types";

export type LiveMeetingStatus =
  | "idle"
  | "starting"
  | "live"
  | "stopping"
  | "ended"
  | "error";

export interface MeetingScreenProps {
  notesRecord: MeetingRecord | null;
  meetingId: string | null;
  title: string;
  status: LiveMeetingStatus;
  statusMessage: string;
  errorMessage?: string | null;
  recordingCue: boolean;
  startedAt: number | null;
  endedAt?: number;
  meetingMode: "in_person" | "online";
  scene: MeetingScene;
  responseTone: ResponseTone;
  silenceSeconds: number;
  transcript: TranscriptItem[];
  batches: SuggestionBatch[];
  speakers: Record<string, SpeakerProfile>;
  meSpeakerId: string | null;
  recordingPaused: boolean;
  suggestionsPaused: boolean;
  suggesting: boolean;
  isAskingStream: boolean;
  streamingAnswerBatchId?: string | null;
  rewritingKey?: string | null;
  liveLearningVoice?: boolean;
  asrConnection: { state: string; message: string } | null;

  resolveSpeakerName: (item: TranscriptItem) => string;
  resolveSpeakerKey: (item: TranscriptItem) => string;

  onAsk: (question: string) => void;
  onSuggestNow: () => void;
  onChangeTone?: (tone: ResponseTone) => void;
  onRewrite?: (
    batchId: string,
    position: number,
    mode: RewriteSuggestionMode,
  ) => void;
  onOpenFloating: () => void;
  onPauseRecording: () => void;
  onPauseSuggestions: () => void;
  onRequestEndMeeting: () => void;
  onCancelStart: () => void;
  onCopy: (value: string) => void;
  onAdopt: (batchId: string, position: number) => void;

  // Embedded SpeakerMenu callbacks
  onRenameSpeaker: (speakerId: string, nextName: string) => void;
  onMarkAsMe: (speakerId: string) => void;
  onMergeSpeaker: (sourceId: string, targetId: string) => void;
  onReassignSegments: (segmentIds: string[], targetSpeakerId: string) => void;
  onReassignSegmentsToOther: (segmentIds: string[]) => void;
  onSplitToNewSpeaker: (segmentIds: string[]) => void;
  onLearnLiveSample?: (item: TranscriptItem) => void | Promise<void>;

  // Post-meeting CTA callbacks (shown when status === "ended" | "error")
  onViewMeetingDetail: (meetingId: string) => void;
  onGenerateMinutesNow: (meetingId: string, title: string) => void;
  onStartNewMeeting: () => void;
}

interface LiveMenuState {
  speakerId: string;
  speakerName: string;
  segmentIds: string[];
  position: FixedMenuPosition;
  scope: "segment" | "speaker" | "combined";
}

const VolumeEmptyIcon = ({ size }: { size?: number }) => <Volume2 size={size} />;
const PauseEmptyIcon = ({ size }: { size?: number }) => <Pause size={size} />;
const SuggestionEmptyIcon = ({ size }: { size?: number }) => (
  <MessageSquareText size={size} />
);

interface LiveUtteranceProps {
  item: DisplayUtterance;
  shown: string;
  colorKey: string;
  isLocated: boolean;
  canLocateSuggestion: boolean;
  onOpenMenu: (
    speakerId: string,
    speakerName: string,
    segmentIds: string[],
    rect: Pick<DOMRect, "left" | "top" | "bottom">,
    scope: "segment" | "speaker" | "combined",
  ) => void;
  onLocateSuggestion: (segmentIds: string[]) => void;
  onCopyLine: (text: string) => void;
  onRegister: (segmentIds: string[], node: HTMLElement | null) => void;
}

const LiveUtterance = memo(function LiveUtterance({
  item,
  shown,
  colorKey,
  isLocated,
  canLocateSuggestion,
  onOpenMenu,
  onLocateSuggestion,
  onCopyLine,
  onRegister,
}: LiveUtteranceProps) {
  const mine = shown === "我";
  const lines = useMemo(
    () => groupSegmentsByPause(item.segments),
    [item.segments],
  );
  const registerNode = useCallback(
    (node: HTMLElement | null) => onRegister(item.segmentIds, node),
    [onRegister, item.segmentIds],
  );

  function handleContextMenu(
    event: MouseEvent<HTMLDivElement>,
    lineIds: string[],
  ) {
    if (!item.isFinal) return;
    event.preventDefault();
    onOpenMenu(
      item.speakerId ?? "",
      shown,
      lineIds,
      { left: event.clientX, top: event.clientY, bottom: event.clientY },
      "combined",
    );
  }

  return (
    <article
      className={`utterance ${mine ? "mine" : ""} ${item.isFinal ? "" : "interim"} ${
        isLocated ? "is-located" : ""
      }`.trim()}
      ref={registerNode}
      style={{ "--speaker-color": speakerColor(colorKey, mine) } as CSSProperties}
    >
      <div className="utterance-meta">
        {item.speakerId ? (
          <button
            type="button"
            className="speaker-name"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenMenu(
                item.speakerId!,
                shown,
                item.segmentIds,
                rect,
                "speaker",
              );
            }}
            title="点击调整这位说话人（重命名 / 标记为我 / 合并发言）"
          >
            <span>{shown}</span>
            {mine && <UserRoundCheck size={13} />}
            <ChevronDown size={12} />
          </button>
        ) : (
          <span className="speaker-name">{shown}</span>
        )}
        <time>{formatClock(item.at)}</time>
      </div>

      <div className="utterance-body">
        {lines.map((line) => (
          <div
            className="utterance-line-row"
            key={line.id}
            onContextMenu={(event) => handleContextMenu(event, line.ids)}
          >
            {/* Zero onClick on <p> so native drag-select and Ctrl+C work cleanly */}
            <p className="utterance-text">{line.text}</p>

            {item.isFinal && (
              <div className="utterance-line-toolbar">
                <button
                  type="button"
                  className="icon-btn"
                  disabled={!canLocateSuggestion}
                  title={
                    canLocateSuggestion
                      ? "定位相关话术"
                      : "暂无关联话术建议"
                  }
                  aria-label="定位相关话术"
                  onClick={() => onLocateSuggestion(line.ids)}
                >
                  <MessageSquareText size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="调整这一段的说话人归属或学习声纹（也可右键）"
                  aria-label="调整发言归属"
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    onOpenMenu(
                      item.speakerId ?? "",
                      shown,
                      line.ids,
                      rect,
                      "segment",
                    );
                  }}
                >
                  <Users size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="复制这段文字"
                  aria-label="复制这段文字"
                  onClick={() => onCopyLine(line.text)}
                >
                  <Copy size={13} />
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </article>
  );
});

export function MeetingScreen({
  notesRecord,
  meetingId,
  title,
  status,
  statusMessage,
  errorMessage,
  recordingCue,
  startedAt,
  endedAt,
  meetingMode,
  scene,
  responseTone,
  silenceSeconds,
  transcript,
  batches,
  speakers,
  meSpeakerId,
  recordingPaused,
  suggestionsPaused,
  suggesting,
  isAskingStream,
  streamingAnswerBatchId,
  rewritingKey = null,
  liveLearningVoice = false,
  asrConnection,
  resolveSpeakerName,
  resolveSpeakerKey,
  onAsk,
  onSuggestNow,
  onChangeTone,
  onRewrite,
  onOpenFloating,
  onPauseRecording,
  onPauseSuggestions,
  onRequestEndMeeting,
  onCancelStart,
  onCopy,
  onAdopt,
  onRenameSpeaker,
  onMarkAsMe,
  onMergeSpeaker,
  onReassignSegments,
  onReassignSegmentsToOther,
  onSplitToNewSpeaker,
  onLearnLiveSample,
  onViewMeetingDetail,
  onGenerateMinutesNow,
  onStartNewMeeting,
}: MeetingScreenProps) {
  const transcriptStreamRef = useRef<HTMLDivElement>(null);
  const suggestionStreamRef = useRef<HTMLDivElement>(null);
  const transcriptItemRefs = useRef(new Map<string, HTMLElement>());
  const suggestionBatchRefs = useRef(new Map<string, HTMLElement>());

  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [locatedTranscriptIds, setLocatedTranscriptIds] = useState<string[]>(
    [],
  );
  const [locatedBatchId, setLocatedBatchId] = useState<string | null>(null);
  const [menuState, setMenuState] = useState<LiveMenuState | null>(null);

  // Scroll-lock state for AI suggestion stream (newest batches prepend at top).
  const suggestionScrolledAwayRef = useRef(false);
  const prevSuggestionTopIdRef = useRef<string | null>(batches[0]?.id ?? null);
  const prevSuggestionCountRef = useRef(batches.length);
  const prevSuggestionScrollHeightRef = useRef(0);
  const [unseenNewBatches, setUnseenNewBatches] = useState(0);

  const displayTranscript = useMemo(
    () => mergeConsecutiveTranscript(transcript, resolveSpeakerKey),
    [transcript, resolveSpeakerKey],
  );

  const transcriptById = useMemo(
    () => new Map(transcript.map((item) => [item.id, item])),
    [transcript],
  );

  const hasLocatableSuggestions = useMemo(
    () => batches.some((batch) => (batch.suggestions?.length || 0) > 0),
    [batches],
  );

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

  const openSpeakerMenu = useCallback(
    (
      speakerId: string,
      speakerName: string,
      segmentIds: string[],
      rect: Pick<DOMRect, "left" | "top" | "bottom">,
      scope: "segment" | "speaker" | "combined",
    ) => {
      const position = placeFixedMenu(rect, {
        width: 256,
        estimatedHeight: scope === "combined" ? 320 : 250,
      });
      setMenuState({
        speakerId,
        speakerName,
        segmentIds,
        position,
        scope,
      });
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

  const locateSuggestionFromTranscript = useCallback(
    (segmentIds: string[]) => {
      const match = findNearestSuggestionBatchForTranscript(
        transcript,
        batches,
        segmentIds,
      );
      if (!match) return;
      const contextSelection = findTranscriptIdsForContext(
        transcript,
        match.context,
      );
      setLocatedTranscriptIds(
        contextSelection.ids.length ? contextSelection.ids : segmentIds,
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

  // Transcript auto-scroll to latest when pinned.
  useEffect(() => {
    const el = transcriptStreamRef.current;
    if (el && pinnedToBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [displayTranscript, pinnedToBottom]);

  function onTranscriptScroll() {
    const el = transcriptStreamRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    setPinnedToBottom(atBottom);
  }

  function jumpToLatestTranscript() {
    const el = transcriptStreamRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setPinnedToBottom(true);
  }

  // Suggestion stream scroll-lock: preserve reading offset when new batches prepend at top.
  useLayoutEffect(() => {
    const el = suggestionStreamRef.current;
    const nextTopId = batches[0]?.id ?? null;
    const prevTopId = prevSuggestionTopIdRef.current;
    const prevCount = prevSuggestionCountRef.current;

    if (
      el &&
      nextTopId &&
      nextTopId !== prevTopId &&
      batches.length > prevCount
    ) {
      if (suggestionScrolledAwayRef.current && el.scrollTop > 40) {
        const delta = el.scrollHeight - prevSuggestionScrollHeightRef.current;
        if (delta > 0) {
          el.scrollTop = el.scrollTop + delta;
        }
        setUnseenNewBatches((count) => count + (batches.length - prevCount));
      } else {
        setUnseenNewBatches(0);
      }
    } else if (batches.length === 0) {
      setUnseenNewBatches(0);
    }

    prevSuggestionTopIdRef.current = nextTopId;
    prevSuggestionCountRef.current = batches.length;
    if (el) {
      prevSuggestionScrollHeightRef.current = el.scrollHeight;
    }
  }, [batches]);

  function onSuggestionScroll() {
    const el = suggestionStreamRef.current;
    if (!el) return;
    const away = el.scrollTop > 40;
    suggestionScrolledAwayRef.current = away;
    prevSuggestionScrollHeightRef.current = el.scrollHeight;
    if (!away && unseenNewBatches > 0) {
      setUnseenNewBatches(0);
    }
  }

  function jumpToNewestSuggestions() {
    const el = suggestionStreamRef.current;
    if (el) {
      el.scrollTo({ top: 0, behavior: "smooth" });
    }
    suggestionScrolledAwayRef.current = false;
    setUnseenNewBatches(0);
  }

  // Resolve eligible voiceprint sample (>= 3s explicit audio timestamps) for open menu.
  const menuLiveSample = useMemo(() => {
    if (!menuState || meetingMode === "online" || status !== "live") {
      return null;
    }
    const eligible = menuState.segmentIds
      .map((id) => transcriptById.get(id))
      .filter(
        (item): item is TranscriptItem =>
          Boolean(item) &&
          item!.audioStartMs != null &&
          item!.audioEndMs != null &&
          item!.audioEndMs - item!.audioStartMs >= 3000,
      )
      .sort(
        (a, b) =>
          b.audioEndMs! - b.audioStartMs! - (a.audioEndMs! - a.audioStartMs!),
      );
    return eligible[0] ?? null;
  }, [menuState, meetingMode, status, transcriptById]);

  const menuOtherSpeakers = useMemo<SpeakerMenuOption[]>(() => {
    if (!menuState) return [];
    const seen = new Set<string>();
    const list: SpeakerMenuOption[] = [];
    for (const profile of Object.values(speakers)) {
      if (profile.mergedInto) continue;
      if (profile.id === menuState.speakerId) continue;
      if (seen.has(profile.id)) continue;
      seen.add(profile.id);
      list.push({
        id: profile.id,
        name: profile.isMe ? "我" : profile.name,
        isMe: profile.isMe || profile.id === meSpeakerId,
      });
    }
    return list;
  }, [menuState, speakers, meSpeakerId]);

  const sceneMeta = getSceneMeta(scene);
  const showStanceBanner =
    meetingMode !== "online" &&
    meSpeakerId === null &&
    transcript.length > 0 &&
    status === "live";

  const askDisabled = status !== "live" || isAskingStream;
  const askDisabledReason =
    status === "starting"
      ? "等待正式开始录制后即可提问"
      : status === "stopping"
        ? "正在保存会议记录…"
        : status === "ended" || status === "error"
          ? "会议已结束，可前往详情页生成纪要或复盘"
          : undefined;

  const finalCount = displayTranscript.filter((item) => item.isFinal).length;

  return (
    <div className="meeting-console">
      {status === "starting" && (
        <div className="meeting-prepare-overlay" role="status">
          <div className="meeting-prepare-card">
            <Badge variant="accent">会议准备中</Badge>
            <h2 style={{ margin: 0 }}>
              {recordingCue ? "即将开始录制" : "正在连接收音与转写"}
            </h2>
            <p className="muted-text" style={{ margin: 0 }}>
              {recordingCue
                ? "设备与服务已就绪，收到首帧声音后即正式开始计时与转写。"
                : "正在打开麦克风并同步本场词表，尚未开始录音与计时。"}
            </p>
            <div className="meeting-prepare-status">
              <span className={`pulse-dot ${recordingCue ? "ready" : ""}`} />
              <strong>{statusMessage || "正在初始化…"}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 4 }}>
              <button
                type="button"
                className="button secondary sm"
                onClick={onCancelStart}
              >
                <X size={14} /> 取消启动
              </button>
            </div>
          </div>
        </div>
      )}

      <header className="transport">
        <div
          className={`record-indicator ${
            status === "live" && !recordingPaused ? "live" : ""
          } ${recordingPaused ? "paused" : ""} ${
            status === "starting" ? "preparing" : ""
          }`.trim()}
          aria-hidden="true"
        >
          <span />
        </div>

        <div className="transport-title">
          <strong title={title}>{title}</strong>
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
          type="button"
          className={`button ghost sm recording-control ${
            recordingPaused ? "paused" : ""
          }`}
          onClick={onPauseRecording}
          disabled={status !== "live"}
          aria-label={recordingPaused ? "恢复录制" : "暂停录制"}
          title={recordingPaused ? "恢复录音与转写" : "暂停录音"}
        >
          {recordingPaused ? <Mic2 size={15} /> : <MicOff size={15} />}
          <span>{recordingPaused ? "恢复录制" : "暂停录制"}</span>
        </button>

        <button
          type="button"
          className="button ghost sm"
          onClick={onPauseSuggestions}
          disabled={status !== "live"}
          aria-label={suggestionsPaused ? "恢复建议" : "暂停建议"}
          title={suggestionsPaused ? "恢复自动生成建议" : "暂停自动生成建议"}
        >
          {suggestionsPaused ? <Play size={15} /> : <Pause size={15} />}
          <span>{suggestionsPaused ? "恢复建议" : "暂停建议"}</span>
        </button>

        <button
          type="button"
          className="button ghost sm"
          onClick={onOpenFloating}
          aria-label="悬浮窗"
          title="打开置顶悬浮提词窗（自动收起主窗口，关闭后还原）"
        >
          <PictureInPicture2 size={15} />
          <span>悬浮窗</span>
        </button>

        <span className="transport-divider" aria-hidden="true" />

        <button
          type="button"
          className="button danger sm"
          onClick={onRequestEndMeeting}
          disabled={status !== "live"}
          aria-label="结束会议"
          title="结束当前会议"
        >
          <CircleStop size={15} />
          <span>结束会议</span>
        </button>
      </header>

      {(status === "ended" || status === "error") && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
            padding: "10px 18px",
            background:
              status === "error"
                ? "var(--status-danger-bg)"
                : "var(--status-success-bg)",
            borderBottom: `1px solid ${
              status === "error"
                ? "var(--status-danger-border)"
                : "var(--status-success-border)"
            }`,
            color:
              status === "error"
                ? "var(--status-danger)"
                : "var(--status-success)",
            fontSize: "var(--text-sm)",
          }}
          role="status"
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            {status === "error" ? (
              <AlertTriangle size={16} />
            ) : (
              <Check size={16} />
            )}
            <strong>
              {status === "error"
                ? errorMessage || statusMessage || "会议异常中断"
                : "会议已结束，转写与录音已保存在本机。"}
            </strong>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {meetingId && (
              <>
                <button
                  type="button"
                  className="button primary sm"
                  onClick={() => onViewMeetingDetail(meetingId)}
                >
                  <FileText size={14} /> 查看会议详情
                </button>
                <button
                  type="button"
                  className="button secondary sm"
                  onClick={() => onGenerateMinutesNow(meetingId, title)}
                >
                  <Sparkles size={14} /> 立即生成纪要
                </button>
              </>
            )}
            <button
              type="button"
              className="button ghost sm"
              onClick={onStartNewMeeting}
            >
              <Plus size={14} /> 新建会议
            </button>
          </div>
        </div>
      )}

      <div className="channel-grid">
        {/* Left Column: Live Transcript */}
        <section className="channel transcript-channel">
          <header className="channel-heading">
            <div>
              <span className="channel-dot cyan" />
              <strong>实时转写</strong>
            </div>
            <span className="mono">{finalCount} 段发言</span>
          </header>

          {asrConnection && (
            <div
              className={`asr-banner ${
                asrConnection.state === "failed" ? "failed" : ""
              }`}
              role="alert"
            >
              <ShieldAlert size={15} />
              <span>
                <strong>
                  {asrConnection.state === "failed"
                    ? "转写连接已中断"
                    : "转写连接波动，正在自动重连"}
                </strong>
                <small>{asrConnection.message}</small>
              </span>
              <em>本地录音仍在继续，会后可回听重转</em>
            </div>
          )}

          {showStanceBanner && (
            <div
              className="inline-notice info"
              style={{
                borderRadius: 0,
                borderLeft: 0,
                borderRight: 0,
                borderTop: 0,
                padding: "8px 16px",
              }}
            >
              <Info size={14} />
              <span>
                尚未识别「我」：悬停或右键点击你的某段发言，可标记为「我」或学习声纹，帮助
                AI 区分立场。
              </span>
            </div>
          )}

          <div
            className="channel-stream"
            ref={transcriptStreamRef}
            onScroll={onTranscriptScroll}
          >
            {displayTranscript.length === 0 ? (
              <EmptyState
                icon={VolumeEmptyIcon}
                title="等待第一段声音"
                detail="开始说话后，实时识别的草稿会先以浅色显示，定稿后自动分段。"
              />
            ) : (
              displayTranscript.map((item) => (
                <LiveUtterance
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
                  onOpenMenu={openSpeakerMenu}
                  onLocateSuggestion={locateSuggestionFromTranscript}
                  onCopyLine={onCopy}
                  onRegister={registerUtteranceNode}
                />
              ))
            )}
          </div>

          {!pinnedToBottom && displayTranscript.length > 0 && (
            <button
              type="button"
              className="jump-latest"
              onClick={jumpToLatestTranscript}
            >
              <ChevronDown size={14} /> 回到最新
            </button>
          )}
        </section>

        {/* Right Column: AI Suggestions + AskDock + Collapsed Notes Drawer */}
        <section className="channel suggestion-channel">
          <header className="channel-heading">
            <div>
              <span className="channel-dot brass" />
              <strong>回应建议</strong>
              <Badge variant="neutral">{sceneMeta.short}</Badge>
              {onChangeTone && (
                <select
                  className="suggestion-tone-select"
                  value={responseTone}
                  disabled={status !== "live"}
                  aria-label="会中切换应答风格"
                  title="会中热切换下一轮建议的应答风格"
                  onChange={(event) =>
                    onChangeTone(event.target.value as ResponseTone)
                  }
                >
                  {(
                    Object.keys(RESPONSE_TONE_META) as Array<ResponseTone>
                  ).map((toneKey) => (
                    <option key={toneKey} value={toneKey}>
                      {RESPONSE_TONE_META[toneKey].short}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="suggestion-heading-actions">
              <button
                type="button"
                className="button primary sm"
                onClick={onSuggestNow}
                disabled={status !== "live" || suggesting}
                title={
                  suggesting
                    ? "正在生成，请稍候"
                    : "立即基于最近对话生成一批建议（绕过静默等待与冷却）"
                }
              >
                {suggesting ? (
                  <>
                    <Loader2 size={14} className="spin" /> 生成中…
                  </>
                ) : (
                  <>
                    <RefreshCw size={13} /> 立即生成
                  </>
                )}
              </button>
            </div>
          </header>

          {unseenNewBatches > 0 && (
            <button
              type="button"
              className="new-suggestions-pill"
              onClick={jumpToNewestSuggestions}
            >
              <ArrowUp size={13} />
              <span>有 {unseenNewBatches} 批新建议</span>
            </button>
          )}

          <div
            className="channel-stream suggestion-stream"
            ref={suggestionStreamRef}
            onScroll={onSuggestionScroll}
          >
            {suggesting && (
              <div className="suggestion-generating">
                <Loader2 size={14} className="spin" />
                <span>正在结合最近对话与知识库生成建议…</span>
              </div>
            )}

            {suggestionsPaused && (
              <div className="suggestion-paused-note">
                <Pause size={14} style={{ flex: "0 0 auto", marginTop: 2 }} />
                <span>
                  <strong>自动建议已暂停</strong>
                  {recordingPaused
                    ? "已随录制同步暂停，恢复录制后将自动恢复；历史建议仍可查看。"
                    : "历史建议仍可查看，仍可手动提问或点击「现在给建议」。"}
                </span>
              </div>
            )}

            {batches.length === 0 ? (
              <EmptyState
                icon={suggestionsPaused ? PauseEmptyIcon : SuggestionEmptyIcon}
                title={suggestionsPaused ? "自动建议已暂停" : "等待对方说完"}
                detail={
                  suggestionsPaused
                    ? "恢复自动建议后，新建议会按对话节奏出现在这里。"
                    : `对方停顿约 ${silenceSeconds} 秒后自动给出提词，也可随时点右上角「立即生成」。`
                }
              />
            ) : (
              batches.map((batch, index) => (
                <SuggestionBatchGroup
                  key={batch.id}
                  batch={batch}
                  isLatest={index === 0}
                  isStreamingAnswer={
                    isAskingStream &&
                    (streamingAnswerBatchId
                      ? batch.id === streamingAnswerBatchId
                      : index === 0 && isAskAnswerBatch(batch))
                  }
                  onCopy={onCopy}
                  onAdopt={onAdopt}
                  onRewrite={status === "live" ? onRewrite : undefined}
                  rewritingKey={rewritingKey}
                  onRetry={status === "live" ? onSuggestNow : undefined}
                  onLocateTranscript={locateSuggestionBatch}
                  canLocateTranscript={transcript.length > 0}
                  isLocated={locatedBatchId === batch.id}
                  batchRef={registerBatchNode}
                />
              ))
            )}
          </div>

          <AskDock
            onAsk={onAsk}
            disabled={askDisabled}
            disabledReason={askDisabledReason}
            streaming={isAskingStream}
          />

          {notesRecord && (
            <MeetingNotesEditor
              key={notesRecord.id}
              record={notesRecord}
              defaultOpen={false}
            />
          )}
        </section>
      </div>

      {menuState && (
        <SpeakerMenu
          open
          position={menuState.position}
          scope={menuState.scope}
          speakerId={menuState.speakerId}
          speakerName={menuState.speakerName}
          isCurrentMe={
            Boolean(menuState.speakerId) &&
            (menuState.speakerId === meSpeakerId ||
              Boolean(speakers[menuState.speakerId]?.isMe))
          }
          canMarkAsMe={
            Boolean(menuState.speakerId) &&
            !menuState.speakerId.startsWith("local-")
          }
          markAsMeDisabledReason="拆分出来的临时说话人无法作为「我」，请在原始说话人上标记"
          otherSpeakers={menuOtherSpeakers}
          showLearnVoiceprint={
            meetingMode !== "online" &&
            status === "live" &&
            Boolean(onLearnLiveSample)
          }
          canLearnVoiceprint={Boolean(menuLiveSample)}
          learningVoiceprint={liveLearningVoice}
          learnVoiceprintHint="需有准确时间轴的 3 秒以上清晰原话"
          onLearnVoiceprint={
            menuLiveSample && onLearnLiveSample
              ? () => {
                  void onLearnLiveSample(menuLiveSample);
                }
              : undefined
          }
          onReassignSegment={(targetId) =>
            onReassignSegments(menuState.segmentIds, targetId)
          }
          onReassignSegmentToOther={() =>
            onReassignSegmentsToOther(menuState.segmentIds)
          }
          onSplitNewSpeaker={() => onSplitToNewSpeaker(menuState.segmentIds)}
          onRenameSpeaker={
            menuState.speakerId
              ? (nextName) => onRenameSpeaker(menuState.speakerId, nextName)
              : undefined
          }
          onMarkAsMe={
            menuState.speakerId
              ? () => onMarkAsMe(menuState.speakerId)
              : undefined
          }
          onMergeSpeaker={
            menuState.speakerId
              ? (targetId) => onMergeSpeaker(menuState.speakerId, targetId)
              : undefined
          }
          onClose={() => setMenuState(null)}
        />
      )}
    </div>
  );
}
