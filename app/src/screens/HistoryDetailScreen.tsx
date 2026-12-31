import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileText,
  Headphones,
  Info,
  Loader2,
  MessageSquareText,
  Pencil,
  Play,
  Radio,
  Search,
  ShieldAlert,
  Sparkles,
  Split,
  Tags,
  Trash2,
  Users,
  Volume2,
  X,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import {
  POST_MEETING_ASR_MODELS,
  RESPONSE_TONE_META,
  formatClock,
  formatDateTime,
  formatDuration,
  getHotwordReasonLabel,
  getSceneMeta,
  groupSegmentsByPause,
  meetingStats,
  mergeConsecutiveTranscript,
  placeFixedMenu,
  preferredOtherSpeakerId,
  replaceTranscriptLineText,
  speakerColor,
  stripEvidenceMarkers,
} from "../constants";
import type { FixedMenuPosition } from "../constants";
import {
  LEGACY_OFFSET_MS,
  buildPlaybackRanges,
  playbackRangeAt,
} from "../playback";
import type { PlaybackRange } from "../playback";
import {
  buildSpeakerDistribution,
  findNearestSuggestionBatchForTranscript,
  findTranscriptIdsForContext,
  getSuggestionContext,
} from "../timeline";
import { meetingNotes } from "../meeting-notes";
import {
  Badge,
  BoostedMeetingAudio,
  ConfirmModal,
  EmptyState,
  MarkdownDocument,
  MeetingNotesEditor,
  SpeakerDistributionPopover,
  SpeakerMenu,
  SuggestionBatchGroup,
} from "../components";
import type {
  AudioSeekRequest,
  PlaybackBoostValue,
  SpeakerMenuOption,
} from "../components";
import type {
  BackgroundTaskInfo,
  DesktopBridge,
  LocalAsrModelStatus,
  MeetingRecord,
  TranscriptItem,
  TranscriptVersionKind,
} from "../types";
import { useSyncExternalStore } from "react";

export type DiarizeMeetingOptions = NonNullable<
  Parameters<DesktopBridge["diarizeMeeting"]>[1]
>;

export interface HistoryDetailScreenProps {
  record: MeetingRecord;
  onBack: () => void;
  onCopy: (value: string) => void;
  onExport: (
    format: "md" | "txt",
    transcriptVersion: TranscriptVersionKind,
  ) => void;
  onExportMinutes: () => void;
  onDelete: () => Promise<boolean>;
  onNotify: (
    value: string,
    severity?: "info" | "success" | "warning" | "error",
  ) => void;
  onPersist: (record: MeetingRecord) => void;
  onVoiceLearned: () => void;
  llmProvider?: string;
  llmModel?: string;
  postMeetingAsrModel?: string;
  localAsrModels?: LocalAsrModelStatus[];
  playbackBoost: PlaybackBoostValue;
  onPlaybackBoostChange: (boost: PlaybackBoostValue) => void;
  backgroundTasks?: Record<string, BackgroundTaskInfo>;
  onDismissTask?: (key: string) => void;
  onGenerateMinutes: (recordId: string, recordTitle: string) => void;
  onDiarizeMeeting: (
    recordId: string,
    recordTitle: string,
    opts: DiarizeMeetingOptions,
  ) => void;
}

const VolumeEmptyIcon = ({ size }: { size?: number }) => <Volume2 size={size} />;
const SparklesEmptyIcon = ({ size }: { size?: number }) => (
  <Sparkles size={size} />
);
const FileTextEmptyIcon = ({ size }: { size?: number }) => (
  <FileText size={size} />
);

const DEMO_AUDIO_SECONDS = 62;
const DEMO_AUDIO_WINDOWS: Array<[number, number, number]> = [
  [2, 8.4, 330],
  [18.5, 24.2, 440],
  [34.8, 45.2, 360],
  [56.8, 59.5, 392],
];

function createDemoMeetingAudioUrl(): string {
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
    const hit = DEMO_AUDIO_WINDOWS.find(
      ([start, end]) => second >= start && second <= end,
    );
    const sample = hit ? Math.sin(second * Math.PI * 2 * hit[2]) * 0.035 : 0;
    view.setInt16(44 + index * 2, Math.round(sample * 32767), true);
  }
  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

function useRecordNotesState(record: MeetingRecord) {
  const subscribe = useCallback(
    (listener: () => void) => meetingNotes.subscribe(record.id, listener),
    [record.id],
  );
  const snapshot = useCallback(() => meetingNotes.get(record.id), [record.id]);
  const notes = useSyncExternalStore(subscribe, snapshot);

  useEffect(() => {
    meetingNotes.hydrate(record.id, {
      notesMarkdown: record.notesMarkdown || "",
      notesUpdatedAt: record.notesUpdatedAt || 0,
    });
  }, [record.id, record.notesMarkdown, record.notesUpdatedAt]);

  return notes;
}

interface DetailMenuState {
  speakerId: string;
  speakerName: string;
  segmentIds: string[];
  position: FixedMenuPosition;
  scope: "segment" | "speaker" | "combined";
}

interface SearchMatchRef {
  lineId: string;
  segmentIds: string[];
  occurrenceInLine: number;
}

function renderHighlightedText(
  text: string,
  query: string,
  lineId: string,
  activeMatch: SearchMatchRef | null,
): ReactNode {
  const needle = query.trim();
  if (!needle) return text;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let occ = 0;

  while (cursor < text.length) {
    const found = lowerText.indexOf(lowerNeedle, cursor);
    if (found < 0) {
      parts.push(<Fragment key={`t-${cursor}`}>{text.slice(cursor)}</Fragment>);
      break;
    }
    if (found > cursor) {
      parts.push(
        <Fragment key={`t-${cursor}`}>{text.slice(cursor, found)}</Fragment>,
      );
    }
    const isCurrent =
      activeMatch?.lineId === lineId && activeMatch.occurrenceInLine === occ;
    parts.push(
      <mark
        key={`m-${found}-${occ}`}
        style={
          isCurrent
            ? {
                background: "var(--accent)",
                color: "var(--accent-ink)",
                padding: "0 2px",
                borderRadius: 3,
                fontWeight: 600,
              }
            : {
                background: "var(--accent-soft)",
                color: "var(--text-primary)",
                padding: "0 2px",
                borderRadius: 3,
              }
        }
      >
        {text.slice(found, found + needle.length)}
      </mark>,
    );
    occ += 1;
    cursor = found + needle.length;
  }

  return parts;
}

export function HistoryDetailScreen({
  record,
  onBack,
  onCopy,
  onExport,
  onExportMinutes,
  onDelete,
  onNotify,
  onPersist,
  onVoiceLearned,
  llmProvider,
  llmModel,
  postMeetingAsrModel,
  localAsrModels = [],
  playbackBoost,
  onPlaybackBoostChange,
  backgroundTasks,
  onDismissTask,
  onGenerateMinutes,
  onDiarizeMeeting,
}: HistoryDetailScreenProps) {
  const notesState = useRecordNotesState(record);
  const stats = meetingStats(record);
  const activeVersion: TranscriptVersionKind =
    record.transcriptVersion === "offline" ? "offline" : "realtime";
  const selectedVersion = record.transcriptVersions?.[activeVersion];
  const cleanupMeta = selectedVersion?.cleanup;
  const isOnlineRecording = record.meetingMode === "online";
  const legacyOffsetSeconds = Math.round(LEGACY_OFFSET_MS / 1000);
  const audioFileName = record.audioPath
    ? record.audioPath.split(/[\\/]/).at(-1) || null
    : null;

  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [reviewTab, setReviewTab] = useState<"suggestions" | "minutes" | "notes">(
    record.minutes?.content ? "minutes" : "suggestions",
  );
  const [statusNotice, setStatusNotice] = useState("");

  // Inline title edit
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(record.title);

  // Playback & scroll follow
  const [playbackActiveId, setPlaybackActiveId] = useState<string | null>(null);
  const playbackActiveIdRef = useRef<string | null>(null);
  const [playbackPlaying, setPlaybackPlaying] = useState(false);
  const [followPlayback, setFollowPlayback] = useState(true);
  const [seekRequest, setSeekRequest] = useState<AudioSeekRequest | null>(null);
  const programmaticScrollUntilRef = useRef(0);

  const transcriptBodyRef = useRef<HTMLDivElement | null>(null);
  const transcriptLineRefs = useRef(new Map<string, HTMLElement>());
  const suggestionBatchRefs = useRef(new Map<string, HTMLElement>());

  const [locatedTranscriptIds, setLocatedTranscriptIds] = useState<string[]>([]);
  const [locatedBatchId, setLocatedBatchId] = useState<string | null>(null);
  const [locatedApproximate, setLocatedApproximate] = useState(false);

  // In-transcript keyword search (PRD SAV-2)
  const [transcriptQuery, setTranscriptQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);

  // Speaker & transcript line edit states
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
  const [menuState, setMenuState] = useState<DetailMenuState | null>(null);
  const [editingTranscript, setEditingTranscript] = useState<{
    ids: string[];
    value: string;
    original: string;
  } | null>(null);

  // Modals & Popovers
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [diarizePopoverOpen, setDiarizePopoverOpen] = useState(false);
  const [diarizeAsrModel, setDiarizeAsrModel] = useState<string>(
    postMeetingAsrModel || "",
  );
  const [diarizeCleanTranscript, setDiarizeCleanTranscript] = useState(true);
  const [diarizeSpeakerCount, setDiarizeSpeakerCount] = useState<string>("");
  const [confirmOverwriteOffline, setConfirmOverwriteOffline] = useState(false);
  const [metaPopover, setMetaPopover] = useState<"hotwords" | "docs" | null>(
    null,
  );
  const [pendingLearnClip, setPendingLearnClip] = useState<{
    item: TranscriptItem;
    lineIds: string[];
    startMs: number;
    endMs: number;
  } | null>(null);
  const [learningVoice, setLearningVoice] = useState(false);
  const [learnedClipIds, setLearnedClipIds] = useState<string[]>([]);
  const [dismissedReportIds, setDismissedReportIds] = useState<Set<string>>(
    new Set(),
  );
  const [dismissedLastError, setDismissedLastError] = useState(false);

  const diarizePopoverRef = useRef<HTMLDivElement | null>(null);
  const diarizeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const metaPopoverRef = useRef<HTMLDivElement | null>(null);

  const minutesTask = backgroundTasks?.[`minutes:${record.id}`];
  const diarizeTask = backgroundTasks?.[`diarize:${record.id}`];
  const isGeneratingMinutes = minutesTask?.status === "running";
  const isDiarizing = diarizeTask?.status === "running";
  const startedAt = isDiarizing ? diarizeTask.startedAt : undefined;
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  useEffect(() => {
    if (!startedAt) return;
    setDiarizePopoverOpen(false);
    const tick = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const hasAudioSource = Boolean(record.audioPath || !window.meetingCopilot);

  // Close metadata popovers on outside click or Escape.
  useEffect(() => {
    if (!metaPopover) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && metaPopoverRef.current?.contains(target)) return;
      setMetaPopover(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMetaPopover(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [metaPopover]);

  // Close pre-flight popover on outside pointerdown or Escape.
  useEffect(() => {
    if (!diarizePopoverOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        diarizePopoverRef.current?.contains(target) ||
        diarizeTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setDiarizePopoverOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDiarizePopoverOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [diarizePopoverOpen]);

  useEffect(() => {
    return () => {
      if (audioUrl?.startsWith("blob:")) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  const loadAudio = useCallback(async () => {
    if (!window.meetingCopilot) {
      setAudioUrl((prev) => {
        if (prev?.startsWith("blob:")) URL.revokeObjectURL(prev);
        return createDemoMeetingAudioUrl();
      });
      setAudioError("");
      return true;
    }
    if (!record.audioPath) return false;
    setAudioLoading(true);
    try {
      const result = await window.meetingCopilot.loadMeetingAudio(record.id);
      if (result.ok && result.audioUrl) {
        setAudioUrl(result.audioUrl);
        setAudioError("");
        return true;
      }
      setAudioError(result.message || "无法读取本地录音文件");
      return false;
    } catch (error) {
      setAudioError(error instanceof Error ? error.message : "无法读取本地录音");
      return false;
    } finally {
      setAudioLoading(false);
    }
  }, [record.id, record.audioPath]);

  // Auto-load lightweight Range audio URL when switching records.
  useEffect(() => {
    setAudioUrl(null);
    setAudioError("");
    if (record.audioPath || !window.meetingCopilot) {
      void loadAudio();
    }
  }, [record.id, record.audioPath, loadAudio]);

  useEffect(() => {
    setReviewTab(record.minutes?.content ? "minutes" : "suggestions");
    setDiarizeAsrModel(postMeetingAsrModel || "");
    setDismissedLastError(false);
    setTranscriptQuery("");
    setActiveMatchIndex(0);
    setLearnedClipIds([]);
  }, [record.id, postMeetingAsrModel]);

  // Reset transient view & playback state ONLY when switching record or transcript version.
  useEffect(() => {
    setEditingTitle(false);
    setMenuState(null);
    setEditingTranscript(null);
    setLocatedTranscriptIds([]);
    setLocatedBatchId(null);
    setLocatedApproximate(false);
    setStatusNotice("");
    setPlaybackActiveId(null);
    playbackActiveIdRef.current = null;
    setPlaybackPlaying(false);
    setFollowPlayback(true);
    setSeekRequest(null);
    suggestionBatchRefs.current.clear();
  }, [record.id, record.transcriptVersion]);

  // Sync speaker name map when record speakers/transcript update (without resetting playback/notices).
  useEffect(() => {
    const map: Record<string, string> = {};
    for (const sp of record.speakers || []) map[sp.id] = sp.name;
    for (const item of record.transcript) {
      if (item.speakerId && !(item.speakerId in map)) {
        map[item.speakerId] = item.speaker;
      }
    }
    setSpeakerNames(map);
  }, [record.id, record.transcriptVersion, record.speakers, record.transcript]);

  // Keep title draft aligned when external title updates while not actively editing.
  useEffect(() => {
    if (!editingTitle) {
      setTitleDraft(record.title);
    }
  }, [record.id, record.title, editingTitle]);

  const meSpeakerIds = useMemo(
    () =>
      new Set((record.speakers || []).filter((s) => s.isMe).map((s) => s.id)),
    [record.speakers],
  );

  const nameOf = useCallback(
    (item: TranscriptItem) => {
      if (item.speakerId) {
        if (meSpeakerIds.has(item.speakerId)) return "我";
        if (speakerNames[item.speakerId]) return speakerNames[item.speakerId];
        if (item.speakerId === "other") return "对方";
      }
      return item.speaker;
    },
    [meSpeakerIds, speakerNames],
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

  const displayTranscriptLines = useMemo(
    () =>
      displayTranscript.map((item) => ({
        item,
        lines: groupSegmentsByPause(item.segments),
      })),
    [displayTranscript],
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

  const hasApproximatePlayback = useMemo(
    () => playbackRanges.some((range) => range.approximate),
    [playbackRanges],
  );

  const speakerTimingRanges = useMemo(
    () =>
      new Map(
        playbackRanges
          .filter((range) => range.endMs > range.startMs)
          .map((range) => [range.id, range]),
      ),
    [playbackRanges],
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
    [record.transcript, record.audioSeconds, speakerTimingRanges, nameOf],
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

  const transcriptById = useMemo(
    () => new Map(record.transcript.map((item) => [item.id, item])),
    [record.transcript],
  );

  const hasLocatableSuggestions = useMemo(
    () => record.batches.some((batch) => (batch.suggestions?.length || 0) > 0),
    [record.batches],
  );

  // In-transcript keyword search matches (PRD SAV-2).
  const searchMatches = useMemo<SearchMatchRef[]>(() => {
    const needle = transcriptQuery.trim().toLowerCase();
    if (!needle) return [];
    const matches: SearchMatchRef[] = [];
    for (const { lines } of displayTranscriptLines) {
      for (const line of lines) {
        const lower = line.text.toLowerCase();
        let cursor = 0;
        let occ = 0;
        while (cursor < lower.length) {
          const found = lower.indexOf(needle, cursor);
          if (found < 0) break;
          matches.push({
            lineId: line.id,
            segmentIds: line.ids,
            occurrenceInLine: occ,
          });
          occ += 1;
          cursor = found + needle.length;
        }
      }
    }
    return matches;
  }, [displayTranscriptLines, transcriptQuery]);

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [transcriptQuery]);

  const currentSearchMatch =
    searchMatches.length > 0
      ? searchMatches[activeMatchIndex % searchMatches.length]
      : null;

  const scrollTranscriptLineIntoView = useCallback((segmentId: string) => {
    const node = transcriptLineRefs.current.get(segmentId);
    if (!node) return;
    programmaticScrollUntilRef.current = performance.now() + 500;
    node.scrollIntoView({ block: "center", behavior: "smooth" });
  }, []);

  useEffect(() => {
    if (!currentSearchMatch) return;
    scrollTranscriptLineIntoView(currentSearchMatch.lineId);
  }, [currentSearchMatch, scrollTranscriptLineIntoView]);

  // Playback follow scroll (guarded by programmaticScrollUntilRef).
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
    programmaticScrollUntilRef.current = performance.now() + 500;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [playbackActiveId, playbackPlaying, followPlayback]);

  function handleTranscriptScroll() {
    if (!playbackPlaying || !followPlayback) return;
    if (performance.now() <= programmaticScrollUntilRef.current) return;
    setFollowPlayback(false);
  }

  function resumePlaybackFollow() {
    setFollowPlayback(true);
    const active = playbackActiveIdRef.current;
    if (active) {
      scrollTranscriptLineIntoView(active);
    }
  }

  function persistActiveVersion(
    updated: MeetingRecord,
    options: { transcriptEdited?: boolean } = {},
  ) {
    const kind: TranscriptVersionKind =
      record.transcriptVersion === "offline" ? "offline" : "realtime";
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
              asrModel: currentVersion?.asrModel,
              editedAt: options.transcriptEdited
                ? Date.now()
                : currentVersion?.editedAt,
              cleanup: currentVersion?.cleanup,
            },
          }
        : undefined,
    });
  }

  function switchTranscriptVersion(kind: TranscriptVersionKind) {
    const version = record.transcriptVersions?.[kind];
    if (!version || record.transcriptVersion === kind) return;
    onPersist({
      ...record,
      transcriptVersion: kind,
      transcript: version.transcript,
      speakers: version.speakers,
    });
    setStatusNotice(
      kind === "offline"
        ? "已切换至会后版；改名和正文校对仅作用于会后版。"
        : "已切换至实时版；会后整理结果仍会保留。",
    );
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
    setStatusNotice(`会议标题已更新为「${title}」。`);
  }

  function persistSpeakerChange(
    ids: string[],
    targetId: string,
    names: Record<string, string> = speakerNames,
    explicitMeIds?: Set<string>,
  ) {
    const idSet = new Set(ids);
    const meIds =
      explicitMeIds ??
      new Set((record.speakers || []).filter((s) => s.isMe).map((s) => s.id));
    const targetIsMe =
      targetId !== "other" && (targetId === "me" || meIds.has(targetId));
    if (targetIsMe) meIds.add(targetId);
    const targetName = targetIsMe
      ? "我"
      : targetId === "other"
        ? "对方"
        : names[targetId] || targetId;
    const nextNames = { ...names, [targetId]: targetName };
    setSpeakerNames(nextNames);
    const updated: MeetingRecord = {
      ...record,
      transcript: record.transcript.map((item) =>
        idSet.has(item.id)
          ? { ...item, speakerId: targetId, speaker: targetName }
          : item,
      ),
      speakers: Object.entries(nextNames).map(([id, n]) => ({
        id,
        name: n,
        isMe: meIds.has(id),
        mergedInto: null,
      })),
    };
    // Mark transcriptEdited so minutesStale flags after speaker reassignment too!
    persistActiveVersion(updated, { transcriptEdited: true });
  }

  function reassignSegments(ids: string[], targetId: string) {
    if (!ids.length) return;
    persistSpeakerChange(ids, targetId);
    const targetLabel =
      targetId !== "other" && (targetId === "me" || meSpeakerIds.has(targetId))
        ? "我"
        : targetId === "other"
          ? "对方"
          : speakerNames[targetId] || targetId;
    setStatusNotice(`已将 ${ids.length} 段发言改派给「${targetLabel}」。`);
  }

  function reassignSegmentsToOther(ids: string[], currentSpeakerId: string | null) {
    if (!ids.length) return;
    const preferred = preferredOtherSpeakerId(
      Object.keys(speakerNames),
      speakerNames,
      meSpeakerIds,
      currentSpeakerId,
    );
    if (preferred) {
      reassignSegments(ids, preferred);
      return;
    }
    const nextNames = { ...speakerNames, other: speakerNames.other || "对方" };
    persistSpeakerChange(ids, "other", nextNames);
    setStatusNotice(`已将 ${ids.length} 段发言改派给「对方」。`);
  }

  function splitSegmentsToNewSpeaker(ids: string[]) {
    if (!ids.length) return;
    const newId = `local-${Date.now().toString(36)}`;
    const ordinal = Object.keys(speakerNames).length + 1;
    const name = `说话人${ordinal}`;
    const nextNames = { ...speakerNames, [newId]: name };
    persistSpeakerChange(ids, newId, nextNames);
    setStatusNotice(`已拆分为新说话人「${name}」，点击名称可重命名。`);
  }

  function renameSpeaker(speakerId: string, nextName: string) {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    const nextNames = { ...speakerNames, [speakerId]: trimmed };
    setSpeakerNames(nextNames);
    const meIds = new Set(
      (record.speakers || []).filter((s) => s.isMe).map((s) => s.id),
    );
    const updated: MeetingRecord = {
      ...record,
      transcript: record.transcript.map((item) =>
        item.speakerId === speakerId ? { ...item, speaker: trimmed } : item,
      ),
      speakers: Object.entries(nextNames).map(([id, n]) => ({
        id,
        name: n,
        isMe: meIds.has(id),
        mergedInto: null,
      })),
    };
    persistActiveVersion(updated, { transcriptEdited: true });
    setStatusNotice(`已将说话人改名为「${trimmed}」。`);
  }

  /** PRD SPK-3: Mark a speaker as 「我」 in History Detail. */
  function markSpeakerAsMe(speakerId: string) {
    if (!speakerId || speakerId.startsWith("local-")) return;
    const prevMeIds = new Set(meSpeakerIds);
    const nextNames: Record<string, string> = {};
    for (const [id, currentName] of Object.entries(speakerNames)) {
      if (id === speakerId) {
        nextNames[id] = "我";
      } else if (prevMeIds.has(id) && currentName === "我") {
        nextNames[id] = id === "other" ? "对方" : `说话人 ${id}`;
      } else {
        nextNames[id] = currentName;
      }
    }
    nextNames[speakerId] = "我";
    setSpeakerNames(nextNames);
    const updated: MeetingRecord = {
      ...record,
      transcript: record.transcript.map((item) => {
        if (item.speakerId === speakerId) {
          return { ...item, speaker: "我" };
        }
        if (item.speakerId && prevMeIds.has(item.speakerId)) {
          return { ...item, speaker: nextNames[item.speakerId] || item.speaker };
        }
        return item;
      }),
      speakers: Object.entries(nextNames).map(([id, n]) => ({
        id,
        name: n,
        isMe: id === speakerId,
        mergedInto: null,
      })),
    };
    persistActiveVersion(updated, { transcriptEdited: true });
    setStatusNotice("已将该说话人的全部发言标记为「我」。");
  }

  function mergeSpeakerAll(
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
      targetId !== "other" && (targetId === "me" || meSpeakerIds.has(targetId));
    const targetName = targetIsMe
      ? "我"
      : createTargetName ||
        (targetId === "other" ? "对方" : speakerNames[targetId] || targetId);

    const nextNames: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(speakerNames).filter(([id]) => id !== sourceId),
      ),
      [targetId]: targetName,
    };
    const meIds = new Set(
      (record.speakers || [])
        .filter((s) => s.isMe && s.id !== sourceId && s.id !== targetId)
        .map((s) => s.id),
    );
    if (targetIsMe) meIds.add(targetId);

    setSpeakerNames(nextNames);
    const updated: MeetingRecord = {
      ...record,
      transcript: record.transcript.map((item) =>
        item.speakerId === sourceId
          ? { ...item, speakerId: targetId, speaker: targetName }
          : item,
      ),
      speakers: Object.entries(nextNames).map(([id, n]) => ({
        id,
        name: n,
        isMe: meIds.has(id),
        mergedInto: null,
      })),
    };
    persistActiveVersion(updated, { transcriptEdited: true });
    setStatusNotice(
      `已将「${sourceName}」的 ${ids.length} 段发言全部合并到「${targetName}」。`,
    );
  }

  function commitTranscriptCorrection() {
    if (!editingTranscript) return;
    const text = editingTranscript.value.trim();
    if (!text) {
      setStatusNotice("转写正文不能为空；如需放弃修改，请点击取消。");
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
    setMenuState(null);
    setStatusNotice(
      `已修正当前${activeVersion === "offline" ? "会后版" : "实时版"}正文；另一版本不受影响。`,
    );
  }

  // Voiceprint learning clip eligibility (>= 3s explicit audio timestamps, offline mode, desktop).
  function findVoiceClipForLine(ids: string[]): TranscriptItem | null {
    if (!record.audioPath || isOnlineRecording || !window.meetingCopilot) {
      return null;
    }
    const eligible = ids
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
  }

  async function confirmLearnVoiceClip() {
    if (!pendingLearnClip || !window.meetingCopilot) return;
    const { item, lineIds, startMs, endMs } = pendingLearnClip;
    setLearningVoice(true);
    try {
      await window.meetingCopilot.enrollVoiceprint({
        append: true,
        clip: { meetingId: record.id, startMs, endMs },
      });
      onVoiceLearned();
      setLearnedClipIds((prev) => [...prev, item.id]);
      // Reassign this line's segments to 「我」 so the transcript reflects the user's confirmation!
      const existingMeId = [...meSpeakerIds][0] || "me";
      const nextMeIds = new Set(meSpeakerIds);
      nextMeIds.add(existingMeId);
      const nextNames = { ...speakerNames, [existingMeId]: "我" };
      persistSpeakerChange(lineIds, existingMeId, nextNames, nextMeIds);
      onNotify("已学习你的声纹，并将该段发言归为「我」", "success");
      setPendingLearnClip(null);
    } catch (error) {
      onNotify(
        error instanceof Error
          ? error.message
          : "学习失败，请换一段清晰的单人原话",
        "error",
      );
    } finally {
      setLearningVoice(false);
    }
  }

  const locateSuggestionBatch = useCallback(
    (batch: MeetingRecord["batches"][number]) => {
      const location = findTranscriptIdsForContext(
        record.transcript,
        getSuggestionContext(batch),
        playbackRangeById,
      );
      if (!location.ids.length) return;
      setLocatedTranscriptIds(location.ids);
      setLocatedBatchId(batch.id);
      setLocatedApproximate(location.approximate);
      const targetId = location.targetId || location.ids.at(-1) || "";
      if (targetId) {
        window.requestAnimationFrame(() =>
          scrollTranscriptLineIntoView(targetId),
        );
      }
    },
    [record.transcript, playbackRangeById, scrollTranscriptLineIntoView],
  );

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
      setLocatedTranscriptIds(
        contextSelection.ids.length ? contextSelection.ids : ids,
      );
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

  /** Locate evidence segment WITHOUT forcing audio autoplay (PRD evidence separation). */
  const locateEvidenceSegment = useCallback(
    (transcriptId: string) => {
      setLocatedTranscriptIds([transcriptId]);
      setLocatedBatchId(null);
      setLocatedApproximate(
        Boolean(playbackRangeById.get(transcriptId)?.approximate),
      );
      window.requestAnimationFrame(() =>
        scrollTranscriptLineIntoView(transcriptId),
      );
    },
    [playbackRangeById, scrollTranscriptLineIntoView],
  );

  const jumpToTranscriptLine = useCallback(
    async (ids: string[], autoPlay = true) => {
      const ranges = ids
        .map((id) => playbackRangeById.get(id))
        .filter((range): range is PlaybackRange => Boolean(range));
      if (!ranges.length) return;
      const first = ranges.reduce((best, range) =>
        range.startMs < best.startMs ? range : best,
      );
      setLocatedTranscriptIds(ids);
      setFollowPlayback(true);
      playbackActiveIdRef.current = null;
      setPlaybackActiveId(null);
      setSeekRequest({
        seconds: Math.max(0, first.startMs / 1000 - 1.5),
        token: Date.now(),
        autoPlay,
      });
      if (!audioUrl) {
        await loadAudio();
      }
    },
    [playbackRangeById, audioUrl, loadAudio],
  );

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

  const registerBatchNode = useCallback(
    (batchId: string, node: HTMLElement | null) => {
      if (node) suggestionBatchRefs.current.set(batchId, node);
      else suggestionBatchRefs.current.delete(batchId);
    },
    [],
  );

  const selectedModelMissingTracks =
    isOnlineRecording &&
    (!record.systemAudioPath ||
      (Boolean(diarizeAsrModel) && !record.micAudioPath));

  const installedLocalModelIds = useMemo(
    () =>
      new Set(
        localAsrModels
          .filter((model) => model.installed)
          .map((model) => model.id),
      ),
    [localAsrModels],
  );

  function dispatchDiarize() {
    const parsedCount = Number(diarizeSpeakerCount);
    onDiarizeMeeting(record.id, record.title, {
      clusterThreshold: 0.6,
      provider: llmProvider,
      model: llmModel,
      asrModel: diarizeAsrModel || undefined,
      cleanTranscript: diarizeCleanTranscript,
      speakerCount:
        Number.isFinite(parsedCount) && parsedCount >= 2
          ? parsedCount
          : undefined,
    });
    setDiarizePopoverOpen(false);
    setConfirmOverwriteOffline(false);
  }

  function handlePreFlightSubmit() {
    if (selectedModelMissingTracks) return;
    if (record.transcriptVersions?.offline?.editedAt) {
      setConfirmOverwriteOffline(true);
      return;
    }
    dispatchDiarize();
  }

  async function handleGenerateMinutes() {
    try {
      await meetingNotes.flush(record.id);
    } catch {
      onNotify("会议笔记保存失败，请先重试保存后再生成纪要", "error");
      return;
    }
    setReviewTab("minutes");
    onGenerateMinutes(record.id, record.title);
  }

  async function handleConfirmDelete() {
    setDeleting(true);
    try {
      const ok = await onDelete();
      if (ok) {
        setConfirmDeleteOpen(false);
      }
    } finally {
      setDeleting(false);
    }
  }

  // Minutes staleness check covering all 5 invalidation triggers:
  // 1) transcript edited or speaker renamed/reassigned/marked-me (editedAt)
  // 2) notes dirty or modified since minutes generated
  // 3) active transcript version differs from minutes.sourceVersion
  // 4) active version re-diarized (generatedAt > minutes.generatedAt)
  const activeVersionMeta = record.transcriptVersions?.[activeVersion];
  const minutesSourceMeta = record.minutes
    ? record.transcriptVersions?.[record.minutes.sourceVersion]
    : undefined;
  const minutesStale = Boolean(
    record.minutes?.content &&
      (activeVersion !== record.minutes.sourceVersion ||
        (activeVersionMeta?.editedAt || 0) > record.minutes.generatedAt ||
        (minutesSourceMeta?.editedAt || 0) > record.minutes.generatedAt ||
        (activeVersionMeta?.generatedAt || 0) > record.minutes.generatedAt ||
        notesState.dirty ||
        (notesState.notesUpdatedAt || 0) !== (record.minutes.notesUpdatedAt || 0)),
  );

  // Build task report banners (show running, success, AND error!).
  const visibleTaskReports = [diarizeTask, minutesTask].filter(
    (task): task is BackgroundTaskInfo => {
      if (!task) return false;
      const reportKey = `${task.key}:${task.startedAt}:${task.status}`;
      return !dismissedReportIds.has(reportKey);
    },
  );

  function dismissReport(task: BackgroundTaskInfo) {
    const reportKey = `${task.key}:${task.startedAt}:${task.status}`;
    setDismissedReportIds((prev) => new Set(prev).add(reportKey));
    if (task.status !== "running") {
      onDismissTask?.(task.key);
    }
  }

  // Build SpeakerMenu props for current open menu.
  const menuOtherSpeakers = useMemo<SpeakerMenuOption[]>(() => {
    if (!menuState) return [];
    return Object.entries(speakerNames)
      .filter(([id]) => id !== menuState.speakerId)
      .map(([id, name]) => ({
        id,
        name: meSpeakerIds.has(id) ? "我" : name,
        isMe: meSpeakerIds.has(id),
        segmentCount: speakerSegmentCounts[id],
      }));
  }, [menuState, speakerNames, meSpeakerIds, speakerSegmentCounts]);

  const menuVoiceClip = useMemo(
    () => (menuState ? findVoiceClipForLine(menuState.segmentIds) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [menuState, record.audioPath, isOnlineRecording, transcriptById],
  );

  const sceneMeta = getSceneMeta(record.scene);
  const effectiveTone =
    record.responseTone || record.runtimeConfig?.responseTone;
  const effectiveToneLabel = effectiveTone
    ? RESPONSE_TONE_META[effectiveTone]?.short || effectiveTone
    : null;

  const canOpenDiarize =
    !isDiarizing &&
    record.status !== "active" &&
    Boolean(record.audioPath) &&
    (!isOnlineRecording || Boolean(record.systemAudioPath));

  return (
    <div className="history-detail-page">
      {/* Compact 3-Band Header */}
      <header className="history-detail-header">
        {/* Band 1: Back + Inline-Editable 22px Title + Status + Actions */}
        <div className="history-detail-band-top">
          <div className="history-detail-title-group">
            <button
              type="button"
              className="button ghost sm"
              onClick={onBack}
              title="返回会议历史"
            >
              <ArrowLeft size={14} /> 历史
            </button>

            {editingTitle ? (
              <form
                style={{ flex: 1, minWidth: 160, maxWidth: 460 }}
                onSubmit={(event) => {
                  event.preventDefault();
                  commitTitleRename();
                }}
              >
                <input
                  autoFocus
                  className="field-input"
                  style={{ height: 32 }}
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
                <h1
                  style={{ fontSize: "var(--text-xl)" }}
                  title={record.title}
                >
                  {record.title}
                </h1>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="修改会议名称"
                  title="修改会议名称"
                  onClick={() => setEditingTitle(true)}
                >
                  <Pencil size={14} />
                </button>
              </>
            )}

            <Badge
              variant={
                record.status === "active"
                  ? "danger"
                  : record.status === "interrupted"
                    ? "warning"
                    : "neutral"
              }
              dot={record.status === "active"}
            >
              {record.status === "active"
                ? "记录中"
                : record.status === "interrupted"
                  ? "异常中断"
                  : "已结束"}
            </Badge>
            <Badge variant="neutral">{sceneMeta.short}</Badge>
            {effectiveToneLabel && (
              <Badge variant="neutral">{effectiveToneLabel}</Badge>
            )}
            {record.projectName && (
              <Badge variant="accent">{record.projectName}</Badge>
            )}
          </div>

          <div className="history-detail-actions">
            {/* Primary Pre-flight Post-Meeting Processing Button & Popover */}
            <div style={{ position: "relative" }}>
              <button
                ref={diarizeTriggerRef}
                type="button"
                className="button primary sm"
                disabled={!canOpenDiarize}
                aria-expanded={diarizePopoverOpen}
                title={
                  !record.audioPath
                    ? "本场无本地录音，无法执行会后整理"
                    : isOnlineRecording && !record.systemAudioPath
                      ? "线上录音缺少独立远端音轨，无法安全分离说话人"
                      : "选择重转写模型、文本整理与人数选项后执行会后整理"
                }
                onClick={() => setDiarizePopoverOpen((open) => !open)}
              >
                {isDiarizing ? (
                  <>
                    <Loader2 size={14} className="spin" /> 会后整理中…
                  </>
                ) : (
                  <>
                    <Split size={14} /> 会后整理
                    <ChevronDown size={13} />
                  </>
                )}
              </button>

              {diarizePopoverOpen && (
                <div
                  ref={diarizePopoverRef}
                  className="card"
                  role="dialog"
                  aria-label="会后整理选项"
                  style={{
                    position: "absolute",
                    top: "calc(100% + 6px)",
                    right: 0,
                    zIndex: "var(--z-popover)" as unknown as number,
                    width: 348,
                    padding: 16,
                    boxShadow: "var(--shadow-lg)",
                    borderColor: "var(--border-default)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <strong style={{ fontSize: "var(--text-base)" }}>
                      会后整理设置
                    </strong>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="关闭设置"
                      onClick={() => setDiarizePopoverOpen(false)}
                    >
                      <X size={14} />
                    </button>
                  </div>

                  <label className="field">
                    <span>语音重转写方式</span>
                    <select
                      className="field-select"
                      value={diarizeAsrModel}
                      onChange={(event) =>
                        setDiarizeAsrModel(event.target.value)
                      }
                    >
                      <option value="">
                        仅本地整理（基于现有转写分离说话人）
                      </option>
                      {POST_MEETING_ASR_MODELS.map((model) => {
                        const localUninstalled =
                          model.kind === "local" &&
                          localAsrModels.length > 0 &&
                          !installedLocalModelIds.has(model.id);
                        return (
                          <option
                            key={model.id}
                            value={model.id}
                            disabled={localUninstalled}
                          >
                            {model.label}
                            {localUninstalled ? "（需在设置下载）" : ""}
                          </option>
                        );
                      })}
                    </select>
                  </label>

                  <label
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 8,
                      fontSize: "var(--text-sm)",
                      cursor: "pointer",
                    }}
                  >
                    <input
                      type="checkbox"
                      style={{ marginTop: 3, accentColor: "var(--accent)" }}
                      checked={diarizeCleanTranscript}
                      onChange={(event) =>
                        setDiarizeCleanTranscript(event.target.checked)
                      }
                    />
                    <span>
                      <strong>启用 LLM 文本校对</strong>
                      <span
                        className="muted-text"
                        style={{ display: "block", fontSize: "var(--text-xs)" }}
                      >
                        修正明显错词、标点断句与口语重复，保留原意与说话人时间轴。
                      </span>
                    </span>
                  </label>

                  <label className="field">
                    <span>参会人数提示（可选）</span>
                    <select
                      className="field-select"
                      value={diarizeSpeakerCount}
                      onChange={(event) =>
                        setDiarizeSpeakerCount(event.target.value)
                      }
                    >
                      <option value="">自动聚类判断</option>
                      <option value="2">2 人</option>
                      <option value="3">3 人</option>
                      <option value="4">4 人</option>
                      <option value="5">5 人</option>
                      <option value="6">6 人</option>
                    </select>
                  </label>

                  {selectedModelMissingTracks && (
                    <div className="inline-error">
                      <AlertTriangle size={14} />
                      <span>
                        当前线上录音缺少独立麦克风或系统音轨，请改用「仅本地整理」或确认录音完整性。
                      </span>
                    </div>
                  )}

                  {record.transcriptVersions?.offline?.editedAt && (
                    <div className="inline-notice warning">
                      <AlertTriangle size={14} />
                      <span>
                        现有「会后版」包含手动校对内容，继续整理将覆盖会后版（实时版保留不变）。
                      </span>
                    </div>
                  )}

                  <div
                    style={{
                      display: "flex",
                      justifyContent: "flex-end",
                      gap: 8,
                      marginTop: 2,
                    }}
                  >
                    <button
                      type="button"
                      className="button secondary sm"
                      onClick={() => setDiarizePopoverOpen(false)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="button primary sm"
                      disabled={selectedModelMissingTracks}
                      onClick={handlePreFlightSubmit}
                    >
                      开始整理
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              className="button secondary sm"
              onClick={() => onExport("md", activeVersion)}
              title="导出当前转写版本与笔记为 Markdown"
            >
              <Download size={14} /> Markdown
            </button>
            <button
              type="button"
              className="button secondary sm"
              onClick={() => onExport("txt", activeVersion)}
              title="导出当前转写版本为纯文本 TXT"
            >
              TXT
            </button>
            <button
              type="button"
              className="button secondary sm"
              disabled={!record.minutes?.content}
              onClick={onExportMinutes}
              title={
                record.minutes?.content
                  ? "导出不含内部证据标记的干净会议纪要 Markdown"
                  : "请先生成会议纪要"
              }
            >
              <FileText size={14} /> 导出纪要
            </button>
            <button
              type="button"
              className="button ghost danger sm"
              disabled={record.status === "active"}
              onClick={() => setConfirmDeleteOpen(true)}
              title="永久删除会议记录及其本地录音"
            >
              <Trash2 size={14} /> 删除
            </button>
          </div>
        </div>

        {/* Band 2: Single-Row Inline Audio + Controlled Boost */}
        <div className="history-detail-band-audio">
          {hasAudioSource ? (
            <>
              <span
                className="muted-text"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  flexShrink: 0,
                  fontSize: "var(--text-xs)",
                }}
                title={record.audioPath || "演示音频"}
              >
                <Headphones size={14} />
                <span>{audioFileName || "会议录音"}</span>
              </span>

              {audioUrl ? (
                <BoostedMeetingAudio
                  src={audioUrl}
                  seekRequest={seekRequest}
                  boost={playbackBoost}
                  onBoostChange={onPlaybackBoostChange}
                  onTimeChange={handlePlaybackTime}
                  onPlayingChange={setPlaybackPlaying}
                />
              ) : (
                <button
                  type="button"
                  className="button secondary sm"
                  disabled={audioLoading}
                  onClick={() => void loadAudio()}
                >
                  {audioLoading ? (
                    <Loader2 size={13} className="spin" />
                  ) : (
                    <Play size={13} />
                  )}
                  <span>{audioLoading ? "加载录音中…" : "加载录音"}</span>
                </button>
              )}

              {isOnlineRecording && (
                <Badge variant="info">
                  {record.micAudioPath && record.systemAudioPath
                    ? "线上三音轨"
                    : "仅混音"}
                </Badge>
              )}

              {hasApproximatePlayback && (
                <span
                  className="muted-text"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: "var(--text-xs)",
                    flexShrink: 0,
                  }}
                  title={`部分转写缺少精确录音时间戳，回放定位已按旧记录识别延迟约提前 ${legacyOffsetSeconds} 秒近似校准`}
                >
                  <Info size={13} />
                  <span>近似时间轴（提前 {legacyOffsetSeconds} 秒）</span>
                </span>
              )}

              {audioError && <span className="warn-text">{audioError}</span>}
            </>
          ) : (
            <span
              className="muted-text"
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Headphones size={14} />
              本场未保存本地录音文件
            </span>
          )}
        </div>

        {/* Band 3: Single Aligned Summary Strip + Popover Chips + Version Toggle */}
        <div className="history-detail-band-meta">
          <span className="history-meta-item">
            <span>{formatDateTime(record.startedAt)}</span>
            <span>·</span>
            <strong>{formatDuration(record)}</strong>
          </span>

          <span className="history-meta-sep" aria-hidden="true" />

          <span className="history-meta-item">
            <strong>{stats.transcript}</strong>
            <span>段发言</span>
          </span>

          <SpeakerDistributionPopover
            count={stats.speakers}
            distribution={speakerDistribution}
          />

          <span className="history-meta-item">
            <strong>{record.batches.length}</strong>
            <span>批建议</span>
          </span>

          <span className="history-meta-item">
            <strong>{stats.suggestions}</strong>
            <span>条话术</span>
          </span>

          <span className="history-meta-sep" aria-hidden="true" />

          {/* Clickable Hotwords & Knowledge Scope Chips */}
          <div
            ref={metaPopoverRef}
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
          {record.hotwords && (
            <div style={{ position: "relative" }}>
              <button
                type="button"
                className="text-button"
                style={{ padding: "2px 6px", fontSize: "var(--text-xs)" }}
                onClick={() =>
                  setMetaPopover((cur) =>
                    cur === "hotwords" ? null : "hotwords",
                  )
                }
              >
                <Tags size={12} />
                <span>
                  热词：
                  {record.hotwords.status === "loaded"
                    ? `已加载 ${record.hotwords.count} 个`
                    : record.hotwords.status === "empty"
                      ? "未配置"
                      : record.hotwords.status === "unsupported"
                        ? "不支持"
                        : record.hotwords.status === "pending"
                          ? "同步中"
                          : "已降级"}
                </span>
              </button>
              {metaPopover === "hotwords" && (
                <div
                  className="card"
                  style={{
                    position: "absolute",
                    top: "calc(100% + 6px)",
                    left: 0,
                    zIndex: "var(--z-popover)" as unknown as number,
                    width: 280,
                    padding: 12,
                    boxShadow: "var(--shadow-lg)",
                    fontSize: "var(--text-xs)",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 6,
                    }}
                  >
                    <strong>本场专有名词热词</strong>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 20, height: 20, minWidth: 20 }}
                      onClick={() => setMetaPopover(null)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                  <p style={{ margin: "0 0 4px" }}>
                    状态：{record.hotwords.status}（词数 {record.hotwords.count}）
                  </p>
                  {getHotwordReasonLabel(record.hotwords.reason) && (
                    <p className="muted-text" style={{ margin: 0 }}>
                      说明：{getHotwordReasonLabel(record.hotwords.reason)}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Clickable Knowledge Scope Chip */}
          <div style={{ position: "relative" }}>
            <button
              type="button"
              className="text-button"
              style={{ padding: "2px 6px", fontSize: "var(--text-xs)" }}
              onClick={() =>
                setMetaPopover((cur) => (cur === "docs" ? null : "docs"))
              }
            >
              <BookOpen size={12} />
              <span>
                资料：
                {record.documents && record.documents.length > 0
                  ? `${record.documents.length} 份文档`
                  : "未使用文档"}
              </span>
            </button>
            {metaPopover === "docs" && (
              <div
                className="card"
                style={{
                  position: "absolute",
                  top: "calc(100% + 6px)",
                  left: 0,
                  zIndex: "var(--z-popover)" as unknown as number,
                  width: 300,
                  padding: 12,
                  boxShadow: "var(--shadow-lg)",
                  fontSize: "var(--text-xs)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: 6,
                  }}
                >
                  <strong>本场知识检索范围</strong>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 20, height: 20, minWidth: 20 }}
                    onClick={() => setMetaPopover(null)}
                  >
                    <X size={12} />
                  </button>
                </div>
                {record.documents && record.documents.length > 0 ? (
                  <ul style={{ margin: 0, paddingLeft: 16 }}>
                    {record.documents.map((doc) => (
                      <li key={doc.id} style={{ margin: "3px 0" }}>
                        {doc.name}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted-text" style={{ margin: 0 }}>
                    本场未勾选参考文档，AI 建议均基于对话上下文生成。
                  </p>
                )}
              </div>
            )}
          </div>
          </div>

          {/* Right-aligned Version Segmented Toggle */}
          <div
            style={{
              marginLeft: "auto",
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            {selectedVersion?.asrModel && (
              <Badge variant="neutral">{selectedVersion.asrModel}</Badge>
            )}
            {selectedVersion?.editedAt && (
              <Badge variant="success" icon={<Check size={11} />}>
                已校对
              </Badge>
            )}
            {cleanupMeta && cleanupMeta.status !== "skipped" && (
              <Badge
                variant={cleanupMeta.status === "failed" ? "warning" : "info"}
                title={cleanupMeta.reason || undefined}
              >
                {cleanupMeta.status === "ok"
                  ? `文本校对 ${cleanupMeta.changed} 段`
                  : "文本校对失败（保留原文）"}
              </Badge>
            )}

            {record.transcriptVersions?.offline ? (
              <div
                className="segmented-control"
                role="group"
                aria-label="转写版本切换"
              >
                <button
                  type="button"
                  className={activeVersion === "realtime" ? "active" : ""}
                  onClick={() => switchTranscriptVersion("realtime")}
                >
                  实时版
                </button>
                <button
                  type="button"
                  className={activeVersion === "offline" ? "active" : ""}
                  onClick={() => switchTranscriptVersion("offline")}
                >
                  会后版
                </button>
              </div>
            ) : (
              <Badge variant="neutral">实时版</Badge>
            )}
          </div>
        </div>
      </header>

      {/* Background Task Reports (running, success, AND error — never hidden!) */}
      {(visibleTaskReports.length > 0 ||
        statusNotice ||
        (record.lastError && !dismissedLastError)) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: "0 0 auto" }}>
          {visibleTaskReports.map((task) => {
            const label = task.type === "diarize" ? "会后整理" : "会议纪要";
            const noticeClass =
              task.status === "error"
                ? "inline-error"
                : task.status === "success"
                  ? "inline-notice success"
                  : "inline-notice info";
            return (
              <div
                key={`${task.key}-${task.startedAt}-${task.status}`}
                className={noticeClass}
                role="status"
                style={{ alignItems: "center" }}
              >
                {task.status === "running" ? (
                  <Loader2 size={14} className="spin" />
                ) : task.status === "success" ? (
                  <Check size={14} />
                ) : (
                  <AlertTriangle size={14} />
                )}
                <span style={{ flex: 1, minWidth: 0 }}>
                  <strong>
                    {label}
                    {task.status === "running"
                      ? "进行中"
                      : task.status === "success"
                        ? "已完成"
                        : "失败"}
                    ：
                  </strong>
                  {task.message ||
                    (task.status === "success"
                      ? "结果已保存至当前会议档案。"
                      : "请稍后重试。")}
                  {task.type === "diarize" && task.status === "running" && (
                    <small> · 已用 {Math.floor(elapsedSeconds / 60)} 分 {elapsedSeconds % 60} 秒 · 可离开此页</small>
                  )}
                </span>
                {task.status !== "running" && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="关闭任务报告"
                    onClick={() => dismissReport(task)}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            );
          })}

          {record.lastError && !dismissedLastError && (
            <div className="inline-error" role="status" style={{ alignItems: "center" }}>
              <ShieldAlert size={14} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <strong>上次异常记录（{record.lastError.stage}）：</strong>
                {record.lastError.message}
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭错误提示"
                onClick={() => setDismissedLastError(true)}
              >
                <X size={13} />
              </button>
            </div>
          )}

          {statusNotice && (
            <div className="inline-notice info" role="status" style={{ alignItems: "center" }}>
              <Info size={14} />
              <span style={{ flex: 1 }}>{statusNotice}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭提示"
                onClick={() => setStatusNotice("")}
              >
                <X size={13} />
              </button>
            </div>
          )}
        </div>
      )}

      {/* 2-Column Review Split */}
      <div className="history-review-grid">
        {/* Left Panel: Transcript + Keyword Search + Playback Follow */}
        <section
          className="history-record-panel"
          style={{ position: "relative" }}
        >
          <header className="history-panel-header">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="channel-dot cyan" />
              <strong>完整转写</strong>
              {locatedBatchId && locatedApproximate && (
                <Badge variant="warning">近似定位</Badge>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {audioUrl && playbackPlaying ? (
                followPlayback ? (
                  <Badge variant="info" icon={<Radio size={11} />}>
                    正在跟随播放
                  </Badge>
                ) : (
                  <button
                    type="button"
                    className="button secondary xs"
                    onClick={resumePlaybackFollow}
                  >
                    <Radio size={11} /> 恢复跟随播放
                  </button>
                )
              ) : (
                <span className="muted-text" style={{ fontSize: "var(--text-xs)" }}>
                  悬停或右键单段可改派、修正或学习声纹
                </span>
              )}
            </div>
          </header>

          {/* In-Transcript Keyword Search Bar (PRD SAV-2) */}
          <div className="history-transcript-search">
            <label className="search-box">
              <Search size={13} />
              <input
                value={transcriptQuery}
                placeholder="在转写中搜索关键词…（Enter 跳转下一处）"
                onChange={(event) => setTranscriptQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && searchMatches.length > 0) {
                    event.preventDefault();
                    setActiveMatchIndex((idx) =>
                      event.shiftKey
                        ? (idx - 1 + searchMatches.length) %
                          searchMatches.length
                        : (idx + 1) % searchMatches.length,
                    );
                  } else if (event.key === "Escape" && transcriptQuery) {
                    event.preventDefault();
                    setTranscriptQuery("");
                  }
                }}
              />
              {transcriptQuery && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 20, height: 20, minWidth: 20 }}
                  aria-label="清空转写搜索"
                  onClick={() => setTranscriptQuery("")}
                >
                  <X size={12} />
                </button>
              )}
            </label>

            {transcriptQuery.trim() && (
              <>
                <span
                  className="mono muted-text"
                  style={{ fontSize: "var(--text-xs)", whiteSpace: "nowrap" }}
                >
                  {searchMatches.length > 0
                    ? `${(activeMatchIndex % searchMatches.length) + 1} / ${searchMatches.length}`
                    : "0 / 0"}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={searchMatches.length === 0}
                  aria-label="上一处匹配"
                  title="上一处匹配（Shift+Enter）"
                  onClick={() =>
                    setActiveMatchIndex(
                      (idx) =>
                        (idx - 1 + searchMatches.length) % searchMatches.length,
                    )
                  }
                >
                  <ChevronUp size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={searchMatches.length === 0}
                  aria-label="下一处匹配"
                  title="下一处匹配（Enter）"
                  onClick={() =>
                    setActiveMatchIndex((idx) => (idx + 1) % searchMatches.length)
                  }
                >
                  <ChevronDown size={14} />
                </button>
              </>
            )}
          </div>

          <div
            className="history-panel-body"
            ref={transcriptBodyRef}
            onScroll={handleTranscriptScroll}
          >
            {record.transcript.length === 0 ? (
              <EmptyState
                icon={VolumeEmptyIcon}
                title="没有保存到转写"
                detail="会议可能在产生第一段定稿结果前结束。"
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
                      } as CSSProperties
                    }
                  >
                    <div className="utterance-meta">
                      {item.speakerId ? (
                        <button
                          type="button"
                          className="speaker-name"
                          onClick={(event) => {
                            const rect =
                              event.currentTarget.getBoundingClientRect();
                            setMenuState({
                              speakerId: item.speakerId!,
                              speakerName: shown,
                              segmentIds: item.segmentIds,
                              position: placeFixedMenu(rect, {
                                width: 256,
                                estimatedHeight: 280,
                              }),
                              scope: "speaker",
                            });
                          }}
                          title="点击调整这位说话人（重命名 / 标记为我 / 合并全部发言）"
                        >
                          <span>{shown}</span>
                          <ChevronDown size={12} />
                        </button>
                      ) : (
                        <span className="speaker-name">{shown}</span>
                      )}
                      <time>{formatClock(item.at)}</time>
                    </div>

                    <div className="utterance-body">
                      {lines.map((line) => {
                        const lineIsPlaying =
                          playbackActiveId != null &&
                          line.ids.includes(playbackActiveId);
                        const lineIsLocated = line.ids.some((id) =>
                          locatedTranscriptIds.includes(id),
                        );
                        const lineHasApproximateTime = line.ids.some(
                          (id) => playbackRangeById.get(id)?.approximate,
                        );
                        const isEditingLine =
                          editingTranscript?.ids[0] === line.id;

                        const openLineContextMenu = (
                          event: MouseEvent<HTMLDivElement>,
                        ) => {
                          if (isEditingLine) return;
                          event.preventDefault();
                          setMenuState({
                            speakerId: item.speakerId ?? "",
                            speakerName: shown,
                            segmentIds: line.ids,
                            position: placeFixedMenu(
                              {
                                left: event.clientX,
                                top: event.clientY,
                                bottom: event.clientY,
                              },
                              { width: 256, estimatedHeight: 330 },
                            ),
                            scope: "combined",
                          });
                        };

                        return (
                          <div
                            className={`utterance-line-row ${
                              lineIsPlaying ? "is-playing" : ""
                            } ${lineIsLocated ? "is-located" : ""}`.trim()}
                            key={line.id}
                            ref={(node) => {
                              for (const id of line.ids) {
                                if (node) {
                                  transcriptLineRefs.current.set(id, node);
                                } else {
                                  transcriptLineRefs.current.delete(id);
                                }
                              }
                            }}
                            onContextMenu={openLineContextMenu}
                          >
                            {isEditingLine ? (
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
                                      Math.ceil(
                                        editingTranscript.value.length / 42,
                                      ),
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
                                    type="button"
                                    className="button ghost xs"
                                    onClick={() => setEditingTranscript(null)}
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="submit"
                                    className="button primary xs"
                                  >
                                    保存
                                  </button>
                                </div>
                              </form>
                            ) : (
                              <>
                                {/* Zero onClick on <p> so native text selection & copy work seamlessly */}
                                <p className="utterance-text">
                                  {renderHighlightedText(
                                    line.text,
                                    transcriptQuery,
                                    line.id,
                                    currentSearchMatch,
                                  )}
                                </p>

                                <div className="utterance-line-toolbar">
                                  {hasAudioSource && (
                                    <button
                                      type="button"
                                      className="icon-btn"
                                      aria-label="从这里播放录音"
                                      title={
                                        lineHasApproximateTime
                                          ? `从这里播放（旧记录约提前 ${legacyOffsetSeconds} 秒校准）`
                                          : "从这里播放录音"
                                      }
                                      onClick={() =>
                                        void jumpToTranscriptLine(line.ids, true)
                                      }
                                    >
                                      <Play size={12} />
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    className="icon-btn"
                                    disabled={!hasLocatableSuggestions}
                                    aria-label="定位相关话术"
                                    title={
                                      hasLocatableSuggestions
                                        ? "定位相关话术"
                                        : "本场没有关联话术建议"
                                    }
                                    onClick={() =>
                                      locateSuggestionFromTranscript(line.ids)
                                    }
                                  >
                                    <MessageSquareText size={12} />
                                  </button>

                                  <button
                                    type="button"
                                    className="icon-btn"
                                    aria-label="修正这段转写正文"
                                    title="修正这段转写正文"
                                    onClick={() => {
                                      setMenuState(null);
                                      setEditingTranscript({
                                        ids: line.ids,
                                        value: line.text,
                                        original: line.text,
                                      });
                                    }}
                                  >
                                    <Pencil size={12} />
                                  </button>

                                  <button
                                    type="button"
                                    className="icon-btn"
                                    aria-label="调整这段的说话人或学习声纹"
                                    title="调整归属 / 学习声纹（也可右键）"
                                    onClick={(event) => {
                                      const rect =
                                        event.currentTarget.getBoundingClientRect();
                                      setMenuState({
                                        speakerId: item.speakerId ?? "",
                                        speakerName: shown,
                                        segmentIds: line.ids,
                                        position: placeFixedMenu(rect, {
                                          width: 256,
                                          estimatedHeight: 280,
                                        }),
                                        scope: "segment",
                                      });
                                    }}
                                  >
                                    <Users size={12} />
                                  </button>
                                </div>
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

          {playbackPlaying && !followPlayback && (
            <button
              type="button"
              className="jump-latest"
              onClick={resumePlaybackFollow}
            >
              <Radio size={13} /> 恢复跟随播放
            </button>
          )}
        </section>

        {/* Right Panel: Suggestions / Minutes / Notes */}
        <section className="history-record-panel">
          <header className="history-panel-header">
            <div className="tab-strip" role="tablist" aria-label="会后复盘视图">
              <button
                type="button"
                role="tab"
                aria-selected={reviewTab === "suggestions"}
                className={reviewTab === "suggestions" ? "active" : ""}
                onClick={() => setReviewTab("suggestions")}
              >
                话术记录
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={reviewTab === "minutes"}
                className={reviewTab === "minutes" ? "active" : ""}
                onClick={() => setReviewTab("minutes")}
              >
                会议纪要
                {minutesStale && <Badge variant="warning">待更新</Badge>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={reviewTab === "notes"}
                className={reviewTab === "notes" ? "active" : ""}
                onClick={() => setReviewTab("notes")}
              >
                会议笔记
              </button>
            </div>

            {reviewTab === "minutes" ? (
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {record.minutes?.content && (
                  <button
                    type="button"
                    className="button ghost xs"
                    onClick={() =>
                      onCopy(stripEvidenceMarkers(record.minutes!.content))
                    }
                    title="复制不含内部证据标记的干净纪要"
                  >
                    <Copy size={12} /> 复制
                  </button>
                )}
                <button
                  type="button"
                  className="button primary xs"
                  disabled={isGeneratingMinutes}
                  onClick={() => void handleGenerateMinutes()}
                >
                  {isGeneratingMinutes ? (
                    <>
                      <Loader2 size={12} className="spin" /> 生成中…
                    </>
                  ) : record.minutes?.content ? (
                    "重新生成"
                  ) : (
                    "生成纪要"
                  )}
                </button>
              </div>
            ) : (
              <span className="muted-text" style={{ fontSize: "var(--text-xs)" }}>
                {reviewTab === "suggestions"
                  ? "点击定位可回到对应原话"
                  : "随手记录 · 自动保存"}
              </span>
            )}
          </header>

          <div
            className="history-panel-body"
            style={
              reviewTab === "notes"
                ? { padding: 12, display: "flex", flexDirection: "column" }
                : undefined
            }
          >
            {reviewTab === "suggestions" ? (
              record.batches.length === 0 ? (
                <EmptyState
                  icon={SparklesEmptyIcon}
                  title="这场会议没有生成话术建议"
                  detail="完整转写已保存，可用于生成会议纪要或会后整理。"
                />
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  {record.batches.map((batch, index) => (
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
                  ))}
                </div>
              )
            ) : reviewTab === "notes" ? (
              <MeetingNotesEditor
                key={record.id}
                record={record}
                defaultOpen={true}
              />
            ) : record.minutes?.content ? (
              <article style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {minutesStale && (
                  <div className="inline-notice warning minutes-stale-note" role="status">
                    <ShieldAlert size={15} />
                    <span style={{ flex: 1 }}>
                      转写正文、说话人归属、转写版本或会议笔记已有变动，当前纪要基于旧内容，建议重新生成。
                    </span>
                  </div>
                )}

                <div
                  className="muted-text"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: "var(--text-xs)",
                  }}
                >
                  <FileText size={13} />
                  <span>
                    基于
                    {record.minutes.sourceVersion === "offline"
                      ? "会后版"
                      : "实时版"}
                    生成 · {formatDateTime(record.minutes.generatedAt)}
                  </span>
                </div>

                <MarkdownDocument
                  source={record.minutes.content}
                  onLocateEvidence={locateEvidenceSegment}
                  onPlayEvidence={
                    hasAudioSource
                      ? (transcriptId) =>
                          void jumpToTranscriptLine([transcriptId], true)
                      : undefined
                  }
                />
              </article>
            ) : (
              <EmptyState
                icon={FileTextEmptyIcon}
                title={
                  isGeneratingMinutes ? "正在生成会议纪要…" : "还没有会议纪要"
                }
                detail={`将基于当前的${
                  activeVersion === "offline" ? "会后版" : "实时版"
                }转写与会议笔记，生成带可溯源证据的结论、待办与风险。`}
                action={
                  <button
                    type="button"
                    className="button primary sm"
                    disabled={isGeneratingMinutes}
                    onClick={() => void handleGenerateMinutes()}
                  >
                    {isGeneratingMinutes ? (
                      <>
                        <Loader2 size={14} className="spin" /> 生成中…
                      </>
                    ) : (
                      "立即生成纪要"
                    )}
                  </button>
                }
              />
            )}
          </div>
        </section>
      </div>

      {/* Unified SpeakerMenu (hover toolbar + right-click context menu + speaker badge) */}
      {menuState && (
        <SpeakerMenu
          open
          position={menuState.position}
          scope={menuState.scope}
          speakerId={menuState.speakerId}
          speakerName={menuState.speakerName}
          isCurrentMe={
            Boolean(menuState.speakerId) && meSpeakerIds.has(menuState.speakerId)
          }
          canMarkAsMe={
            Boolean(menuState.speakerId) &&
            !menuState.speakerId.startsWith("local-")
          }
          markAsMeDisabledReason="临时拆分的说话人不可直接设为「我」，请在原始说话人上标记"
          otherSpeakers={menuOtherSpeakers}
          showLearnVoiceprint={
            Boolean(record.audioPath) &&
            !isOnlineRecording &&
            Boolean(window.meetingCopilot)
          }
          canLearnVoiceprint={
            Boolean(menuVoiceClip) &&
            !learnedClipIds.includes(menuVoiceClip?.id || "")
          }
          learningVoiceprint={learningVoice}
          learnVoiceprintHint={
            menuVoiceClip && learnedClipIds.includes(menuVoiceClip.id)
              ? "这段原话已加入声纹样本"
              : "需 3 秒以上具备精确录音时间轴的单人原话"
          }
          onLearnVoiceprint={
            menuVoiceClip
              ? () => {
                  const startMs = menuVoiceClip.audioStartMs!;
                  const endMs = Math.min(
                    menuVoiceClip.audioEndMs!,
                    startMs + 15000,
                  );
                  setPendingLearnClip({
                    item: menuVoiceClip,
                    lineIds: menuState.segmentIds,
                    startMs,
                    endMs,
                  });
                }
              : undefined
          }
          onReassignSegment={(targetId) =>
            reassignSegments(menuState.segmentIds, targetId)
          }
          onReassignSegmentToOther={() =>
            reassignSegmentsToOther(
              menuState.segmentIds,
              menuState.speakerId || null,
            )
          }
          onSplitNewSpeaker={() =>
            splitSegmentsToNewSpeaker(menuState.segmentIds)
          }
          onRenameSpeaker={
            menuState.speakerId
              ? (nextName) => renameSpeaker(menuState.speakerId, nextName)
              : undefined
          }
          onMarkAsMe={
            menuState.speakerId
              ? () => markSpeakerAsMe(menuState.speakerId)
              : undefined
          }
          onMergeSpeaker={
            menuState.speakerId
              ? (targetId) => mergeSpeakerAll(menuState.speakerId, targetId)
              : undefined
          }
          onMergeSpeakerToOther={
            menuState.speakerId && activeSpeakerIds.length <= 1
              ? () => mergeSpeakerAll(menuState.speakerId, "other", "对方")
              : undefined
          }
          onClose={() => setMenuState(null)}
        />
      )}

      {/* Confirmation Modals */}
      <ConfirmModal
        open={confirmDeleteOpen}
        variant="danger"
        busy={deleting}
        title="永久删除这场会议？"
        description={`将永久删除「${record.title}」的转写、话术建议、笔记、纪要和本地录音文件。`}
        detail="删除后无法恢复；知识库中的参考文档不会被删除。"
        confirmLabel="确认删除"
        onCancel={() => {
          if (!deleting) setConfirmDeleteOpen(false);
        }}
        onConfirm={handleConfirmDelete}
      />

      <ConfirmModal
        open={confirmOverwriteOffline}
        variant="warning"
        title="覆盖已手动校对的会后版本？"
        description="当前会议的「会后版」存在手动修改的转写正文或说话人归属。重新执行会后整理将生成新的会后版并覆盖这些改动。"
        detail="「实时版」转写不受任何影响。"
        confirmLabel="确认覆盖并整理"
        onCancel={() => setConfirmOverwriteOffline(false)}
        onConfirm={dispatchDiarize}
      />

      <ConfirmModal
        open={Boolean(pendingLearnClip)}
        variant="primary"
        busy={learningVoice}
        title="确认这段只有你在说话？"
        description={
          pendingLearnClip
            ? `将截取这段原话的 ${((pendingLearnClip.endMs - pendingLearnClip.startMs) / 1000).toFixed(1)} 秒作为你的本机声纹样本，并将这段发言归为「我」。`
            : ""
        }
        detail={
          pendingLearnClip
            ? `「${pendingLearnClip.item.text.slice(0, 90)}${pendingLearnClip.item.text.length > 90 ? "…" : ""}」—— 可随时在「设置 → 我的偏好 → 我的声纹」撤回最近一段样本。`
            : undefined
        }
        confirmLabel="确认学习声纹"
        onCancel={() => {
          if (!learningVoice) setPendingLearnClip(null);
        }}
        onConfirm={confirmLearnVoiceClip}
      />
    </div>
  );
}
