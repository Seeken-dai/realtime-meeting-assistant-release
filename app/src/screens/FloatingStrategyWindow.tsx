import {
  AppWindow,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleStop,
  Copy,
  Loader2,
  Lock,
  Maximize2,
  MessageSquareOff,
  MessageSquarePlus,
  MessageSquareQuote,
  MessageSquareText,
  Minimize2,
  Pause,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  DEFAULT_FLOATING_PREFS,
  DEFAULT_PERSISTED_STATE,
  FLOATING_TINT_OPTIONS,
  isAskAnswerBatch,
  suggestionLevelOf,
} from "../constants";
import { createDemoData } from "../demo";
import {
  RESPONSE_TONE_META,
  type FloatingPreferences,
  type ReferenceHit,
  type ResponseTone,
  type RewriteSuggestionMode,
  type Suggestion,
  type SuggestionBatch,
} from "../types";

export interface FloatingStrategyWindowProps {
  /** Initial silence threshold fallback; on desktop hydrated from loadState(). */
  initialSilenceSeconds?: number;
}

const DEMO_PREF_STORAGE_KEY = "meeting-copilot-floating-preferences";

function normalizeFloatingPrefs(
  raw?: Partial<FloatingPreferences> | null,
): FloatingPreferences {
  const tint = String(raw?.tint || DEFAULT_FLOATING_PREFS.tint);
  const migratedTint =
    tint === "#182127"
      ? "#171d22"
      : tint === "#f4f5f3"
        ? "#f6f5f2"
        : tint === "#faf1dd"
          ? "#faf1dc"
          : tint === "#e9eef0"
            ? "#e9eef2"
            : tint;
  return {
    opacity: Math.min(
      100,
      Math.max(45, Number(raw?.opacity) || DEFAULT_FLOATING_PREFS.opacity),
    ),
    tint: migratedTint,
    fontSize:
      raw?.fontSize === "small" || raw?.fontSize === "large"
        ? raw.fontSize
        : "medium",
    alwaysOnTop: raw?.alwaysOnTop !== false,
    contentProtection: raw?.contentProtection !== false,
    collapsed: Boolean(raw?.collapsed),
    minimizeMain: raw?.minimizeMain !== false,
    width:
      typeof raw?.width === "number" && Number.isFinite(raw.width)
        ? Math.min(1080, Math.max(380, Math.round(raw.width)))
        : DEFAULT_FLOATING_PREFS.width,
    height:
      typeof raw?.height === "number" && Number.isFinite(raw.height)
        ? Math.min(960, Math.max(260, Math.round(raw.height)))
        : DEFAULT_FLOATING_PREFS.height,
  };
}

function readDemoPreferences(): FloatingPreferences {
  try {
    const saved = JSON.parse(
      localStorage.getItem(DEMO_PREF_STORAGE_KEY) || "null",
    ) as Partial<FloatingPreferences> | null;
    return normalizeFloatingPrefs(saved);
  } catch {
    return { ...DEFAULT_FLOATING_PREFS };
  }
}

export function FloatingStrategyWindow({
  initialSilenceSeconds = DEFAULT_PERSISTED_STATE.silenceSeconds,
}: FloatingStrategyWindowProps = {}) {
  const isDesktop = Boolean(window.meetingCopilot);

  const [preferences, setPreferences] = useState<FloatingPreferences>(() =>
    isDesktop ? { ...DEFAULT_FLOATING_PREFS } : readDemoPreferences(),
  );
  const [silenceSeconds, setSilenceSeconds] = useState<number>(
    initialSilenceSeconds,
  );
  const [batches, setBatches] = useState<SuggestionBatch[]>(() =>
    isDesktop ? [] : [createDemoData().batch],
  );
  const [selectedBatchIndex, setSelectedBatchIndex] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [hasNewPending, setHasNewPending] = useState(false);
  const [recordingPaused, setRecordingPaused] = useState(false);
  const [suggestionsPaused, setSuggestionsPaused] = useState(false);
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [responseTone, setResponseTone] = useState<ResponseTone>("direct");
  const [customTonePrompt, setCustomTonePrompt] = useState("");
  const [askOpen, setAskOpen] = useState(false);
  const [askDraft, setAskDraft] = useState("");
  const [rewritingKey, setRewritingKey] = useState<string | null>(null);
  const [openRewriteCardKey, setOpenRewriteCardKey] = useState<string | null>(
    null,
  );
  const [asrConnection, setAsrConnection] = useState<{
    state: string;
    message: string;
  } | null>(null);

  const askInputRef = useRef<HTMLInputElement>(null);

  const copiedTimerRef = useRef<number | undefined>(undefined);
  const confirmStopTimerRef = useRef<number | undefined>(undefined);
  const floatingAnswerStreamIdRef = useRef<string | null>(null);
  const floatingStreamIdsRef = useRef<Set<string>>(new Set());
  const asrChannelErrorsRef = useRef<
    Record<string, { state: string; message: string }>
  >({});

  // Track user's explicit suggestion-pause choice independently from recording pause!
  const manualSuggestionsPausedRef = useRef(false);
  const recordingPausedRef = useRef(recordingPaused);
  recordingPausedRef.current = recordingPaused;

  const hoverRef = useRef(false);
  hoverRef.current = isHovered;
  const appearancePanelRef = useRef<HTMLDivElement>(null);
  const appearanceButtonRef = useRef<HTMLButtonElement>(null);

  // Set data-window="floating" so floating.css makes root transparent.
  useEffect(() => {
    document.documentElement.dataset.window = "floating";
    return () => {
      delete document.documentElement.dataset.window;
    };
  }, []);

  // Hydrate persisted floatingPrefs & silenceSeconds from Electron settingsStore on desktop.
  useEffect(() => {
    const bridge = window.meetingCopilot;
    if (!bridge?.loadState) return;
    let alive = true;
    void bridge
      .loadState()
      .then((saved) => {
        if (!alive || !saved) return;
        if (saved.floatingPrefs) {
          setPreferences(normalizeFloatingPrefs(saved.floatingPrefs));
        }
        if (
          typeof saved.silenceSeconds === "number" &&
          Number.isFinite(saved.silenceSeconds) &&
          saved.silenceSeconds > 0
        ) {
          setSilenceSeconds(saved.silenceSeconds);
        }
        if (saved.responseTone && saved.responseTone in RESPONSE_TONE_META) {
          setResponseTone(saved.responseTone);
        }
        if (typeof saved.customTonePrompt === "string") {
          setCustomTonePrompt(saved.customTonePrompt);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Explicit preference update helper: persists via Electron IPC on desktop,
  // or localStorage ONLY in browser demo mode.
  const updatePreferences = useCallback(
    (patch: Partial<FloatingPreferences>) => {
      setPreferences((current) => {
        const next = normalizeFloatingPrefs({ ...current, ...patch });
        if (window.meetingCopilot) {
          void window.meetingCopilot
            .setFloatingStrategyPreferences(patch)
            .catch(() => undefined);
        } else {
          try {
            localStorage.setItem(DEMO_PREF_STORAGE_KEY, JSON.stringify(next));
          } catch {
            // ignore storage quota errors in demo mode
          }
        }
        return next;
      });
    },
    [],
  );

  // Keyboard shortcut Ctrl+K toggles mini ask bar when floating window is focused.
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setAskOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  useEffect(() => {
    if (askOpen && !preferences.collapsed) {
      window.setTimeout(() => askInputRef.current?.focus(), 20);
    }
  }, [askOpen, preferences.collapsed]);

  // Outside click / Escape closes appearance popover & stop confirmation.
  useEffect(() => {
    if (!appearanceOpen && !confirmingStop && !openRewriteCardKey && !askOpen) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        appearanceOpen &&
        !appearancePanelRef.current?.contains(target) &&
        !appearanceButtonRef.current?.contains(target)
      ) {
        setAppearanceOpen(false);
      }
      if (openRewriteCardKey && !(target as HTMLElement).closest?.(".floating-rewrite-wrap")) {
        setOpenRewriteCardKey(null);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setAppearanceOpen(false);
        setConfirmingStop(false);
        setOpenRewriteCardKey(null);
        setAskOpen(false);
      }
    }
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [appearanceOpen, confirmingStop, openRewriteCardKey, askOpen]);

  // Auto-dismiss inline 2-step stop confirmation after 5s.
  useEffect(() => {
    if (!confirmingStop) {
      if (confirmStopTimerRef.current !== undefined) {
        window.clearTimeout(confirmStopTimerRef.current);
        confirmStopTimerRef.current = undefined;
      }
      return;
    }
    confirmStopTimerRef.current = window.setTimeout(() => {
      confirmStopTimerRef.current = undefined;
      setConfirmingStop(false);
    }, 5000);
    return () => {
      if (confirmStopTimerRef.current !== undefined) {
        window.clearTimeout(confirmStopTimerRef.current);
        confirmStopTimerRef.current = undefined;
      }
    };
  }, [confirmingStop]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== undefined) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  // Subscribe to Electron meeting events.
  useEffect(() => {
    const bridge = window.meetingCopilot;
    if (!bridge) return;
    return bridge.onMeetingEvent((event) => {
      if (event.type === "strategy_reset") {
        setBatches([]);
        setSelectedBatchIndex(0);
        setGenerating(false);
        setHasNewPending(false);
        setAsrConnection(null);
        asrChannelErrorsRef.current = {};
        floatingAnswerStreamIdRef.current = null;
        floatingStreamIdsRef.current.clear();
        return;
      }

      if (event.type === "runtime_config") {
        const nextSilence = Number(event.silenceSeconds);
        if (Number.isFinite(nextSilence) && nextSilence > 0) {
          setSilenceSeconds(nextSilence);
        }
        const nextTone = String(event.responseTone || "") as ResponseTone;
        if (nextTone && nextTone in RESPONSE_TONE_META) {
          setResponseTone(nextTone);
        }
        return;
      }

      if (event.type === "tone_changed") {
        const nextTone = String(event.responseTone || "") as ResponseTone;
        if (nextTone && nextTone in RESPONSE_TONE_META) {
          setResponseTone(nextTone);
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

      if (event.type === "error" && event.stage === "rewrite") {
        setRewritingKey(null);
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
        const activeErrors = Object.values(asrChannelErrorsRef.current);
        if (activeErrors.length === 0) {
          setAsrConnection(null);
        } else {
          const failed = activeErrors.find((err) => err.state === "failed");
          setAsrConnection(failed || activeErrors[0]);
        }
        return;
      }

      if (
        (event.type === "status" &&
          (event.stage === "ended" || event.stage === "cancelled")) ||
        event.type === "ended"
      ) {
        void bridge.closeFloatingStrategy();
        return;
      }

      if (event.type === "suggestion_status") {
        setGenerating(event.status === "generating");
        return;
      }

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
          runtime: { trigger: "ask" },
        };
        setBatches((current) => [placeholder, ...current].slice(0, 10));
        setSelectedBatchIndex(0);
        setHasNewPending(false);
        return;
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
        return;
      }

      if (event.type === "answer") {
        const id = floatingAnswerStreamIdRef.current;
        floatingAnswerStreamIdRef.current = null;
        setGenerating(false);
        const hits = (event.hits || []) as ReferenceHit[];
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
              ? hits.map((hit) => hit.source).filter(Boolean)
              : [];
        const answerLevel: Suggestion["level"] = grounded
          ? "grounded"
          : "advisory";
        const sensitive = event.sensitive ? String(event.sensitive) : undefined;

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
          setSelectedBatchIndex(0);
          return;
        }

        const answer: SuggestionBatch = {
          id: `answer-${Date.now()}`,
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
          elapsed: Number(event.elapsed || 0),
          at: Date.now(),
          runtime: { trigger: "ask" },
        };
        setBatches((current) => [answer, ...current].slice(0, 10));
        setSelectedBatchIndex(0);
        return;
      }

      if (event.type === "suggestion_item") {
        const streamId = String(event.streamId || "");
        const incoming = event.suggestion as Suggestion | undefined;
        if (!streamId || !incoming) return;
        const itemIndex = Math.max(0, Number(event.index ?? 0));
        const rawAt = Number(event.at || Date.now());
        const normalizedAt = rawAt < 10_000_000_000 ? rawAt * 1000 : rawAt;
        const hits = (event.hits || []) as ReferenceHit[];
        const triggerExcerpt = event.triggerExcerpt
          ? String(event.triggerExcerpt)
          : undefined;
        const isNewBatch = !floatingStreamIdsRef.current.has(streamId);
        floatingStreamIdsRef.current.add(streamId);

        setBatches((current) => {
          const exists = current.some((b) => b.id === streamId);
          if (exists) {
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
              };
            });
          }
          const streamedBatch: SuggestionBatch = {
            id: streamId,
            suggestions: [incoming],
            hits,
            triggerExcerpt,
            elapsed: Number(event.elapsed || 0),
            at: normalizedAt,
            streaming: true,
            runtime: {
              trigger: String(event.trigger || "auto"),
              firstLatency:
                event.firstLatency != null ? Number(event.firstLatency) : undefined,
            },
          };
          return [streamedBatch, ...current].slice(0, 10);
        });

        if (isNewBatch) {
          if (hoverRef.current) {
            setHasNewPending(true);
          } else {
            setSelectedBatchIndex(0);
            setHasNewPending(false);
          }
        }
        return;
      }

      if (event.type === "suggestions") {
        setGenerating(false);
        const streamId = String(event.streamId || "");
        const incoming = (event.suggestions || []) as Suggestion[];
        const rawAt = Number(event.at || Date.now());
        const normalizedAt =
          rawAt < 10_000_000_000 ? rawAt * 1000 : rawAt;
        const incomingHits = (event.hits || []) as ReferenceHit[];
        const incomingExcerpt = event.triggerExcerpt
          ? String(event.triggerExcerpt)
          : undefined;
        const incomingParseError =
          (event.parseError as SuggestionBatch["parseError"]) || undefined;
        const incomingRuntime =
          event.runtime && typeof event.runtime === "object"
            ? (event.runtime as SuggestionBatch["runtime"])
            : undefined;
        const hadStreamed = Boolean(
          streamId && floatingStreamIdsRef.current.has(streamId),
        );
        if (streamId) {
          floatingStreamIdsRef.current.delete(streamId);
        }

        setBatches((current) => {
          if (streamId && current.some((b) => b.id === streamId)) {
            return current.map((batch) => {
              if (batch.id !== streamId) return batch;
              const adoptedIndex = batch.suggestions.findIndex((s) => s.adopted);
              const merged = incoming.map((s, idx) =>
                idx === adoptedIndex ? { ...s, adopted: true } : s,
              );
              return {
                ...batch,
                suggestions: merged,
                hits: incomingHits,
                triggerExcerpt: incomingExcerpt || batch.triggerExcerpt,
                elapsed: Number(event.elapsed || 0),
                at: normalizedAt,
                parseError: incomingParseError,
                runtime: incomingRuntime,
                streaming: false,
              };
            });
          }
          const newBatch: SuggestionBatch = {
            id:
              streamId ||
              `batch-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            suggestions: incoming,
            hits: incomingHits,
            triggerExcerpt: incomingExcerpt,
            elapsed: Number(event.elapsed || 0),
            at: normalizedAt,
            parseError: incomingParseError,
            runtime: incomingRuntime,
          };
          return [newBatch, ...current].slice(0, 10);
        });

        if (!hadStreamed) {
          if (hoverRef.current) {
            setHasNewPending(true);
          } else {
            setSelectedBatchIndex(0);
            setHasNewPending(false);
          }
        }
      }
    });
  }, []);

  const handleMouseEnter = useCallback(() => {
    setIsHovered(true);
  }, []);

  const handleMouseLeave = useCallback(() => {
    setIsHovered(false);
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

  // Fixed pause/resume: preserve manualSuggestionsPausedRef separately from recording pause!
  const handleToggleRecordingPause = useCallback(async () => {
    const nextRecPaused = !recordingPausedRef.current;
    const nextSugPaused = nextRecPaused
      ? true
      : manualSuggestionsPausedRef.current;
    setRecordingPaused(nextRecPaused);
    setSuggestionsPaused(nextSugPaused);
    if (!window.meetingCopilot?.setMeetingControls) return;
    await window.meetingCopilot.setMeetingControls({
      recordingPaused: nextRecPaused,
      suggestionsPaused: nextSugPaused,
    });
  }, []);

  const handleToggleSuggestionsPause = useCallback(async () => {
    const nextSugPaused = !suggestionsPaused;
    manualSuggestionsPausedRef.current = nextSugPaused;
    setSuggestionsPaused(nextSugPaused);
    if (!window.meetingCopilot?.setMeetingControls) return;
    await window.meetingCopilot.setMeetingControls({
      recordingPaused: recordingPausedRef.current,
      suggestionsPaused: nextSugPaused,
    });
  }, [suggestionsPaused]);

  const handleConfirmedStopMeeting = useCallback(async () => {
    setConfirmingStop(false);
    if (!window.meetingCopilot?.stopMeeting) return;
    await window.meetingCopilot.stopMeeting();
    void window.meetingCopilot.closeFloatingStrategy();
  }, []);

  const handleRestoreMainWindow = useCallback(() => {
    void window.meetingCopilot?.restoreMainWindow();
  }, []);

  const handleChangeTone = useCallback(
    async (nextTone: ResponseTone) => {
      setResponseTone(nextTone);
      if (!window.meetingCopilot?.setMeetingTone) return;
      try {
        await window.meetingCopilot.setMeetingTone(
          nextTone,
          nextTone === "custom" ? customTonePrompt : undefined,
        );
      } catch {
        // ignore if meeting not live
      }
    },
    [customTonePrompt],
  );

  const handleSubmitMiniAsk = useCallback(async () => {
    const q = askDraft.trim();
    if (!q || generating || !window.meetingCopilot?.ask) return;
    setAskDraft("");
    setAskOpen(false);
    try {
      await window.meetingCopilot.ask(q);
    } catch {
      // bridge will emit error event if failed
    }
  }, [askDraft, generating]);

  const handleAdoptCard = useCallback(
    (batch: SuggestionBatch, position: number) => {
      const targetItem = batch.suggestions[position];
      if (!targetItem) return;
      const willAdopt = !targetItem.adopted;
      setBatches((current) =>
        current.map((b) =>
          b.id !== batch.id
            ? b
            : {
                ...b,
                suggestions: b.suggestions.map((s, idx) => ({
                  ...s,
                  adopted: idx === position ? willAdopt : false,
                })),
              },
        ),
      );
      if (window.meetingCopilot?.adoptSuggestion) {
        void window.meetingCopilot
          .adoptSuggestion({
            batchId: batch.id,
            position: willAdopt ? position : -1,
            intent: willAdopt ? targetItem.intent : "",
            script: willAdopt ? targetItem.script : "",
          })
          .catch(() => undefined);
      }
    },
    [],
  );

  const handleRewriteCard = useCallback(
    async (
      batch: SuggestionBatch,
      position: number,
      mode: RewriteSuggestionMode,
    ) => {
      const targetItem = batch.suggestions[position];
      if (!targetItem || !window.meetingCopilot?.rewriteSuggestion) return;
      const key = `${batch.id}:${position}`;
      setOpenRewriteCardKey(null);
      setRewritingKey(key);
      try {
        await window.meetingCopilot.rewriteSuggestion({
          batchId: batch.id,
          position,
          script: targetItem.script,
          intent: targetItem.intent,
          mode,
          level: targetItem.level,
          hits: batch.hits,
          references: targetItem.references,
          evidence: targetItem.evidence,
        });
      } catch {
        setRewritingKey((cur) => (cur === key ? null : cur));
      }
    },
    [],
  );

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

  const activeBatch = batches[selectedBatchIndex] || batches[0] || null;
  const activeSuggestions = activeBatch ? activeBatch.suggestions : [];
  const activeParseError = activeBatch?.parseError;

  const isDarkTint =
    FLOATING_TINT_OPTIONS.find((opt) => opt.value === preferences.tint)?.dark ||
    preferences.tint === "#182127";

  const fontSizeScale =
    preferences.fontSize === "small"
      ? 0.88
      : preferences.fontSize === "large"
        ? 1.15
        : 1;

  return (
    <div className="floating-shell">
      <div
        className={`floating-strategy-window ${isDarkTint ? "dark-tint" : ""} ${
          preferences.collapsed ? "is-collapsed" : ""
        }`.trim()}
        style={
          {
            "--floating-tint": preferences.tint,
            "--floating-opacity": `${preferences.opacity}%`,
            "--floating-font-scale": fontSizeScale,
          } as CSSProperties
        }
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <header className="floating-strategy-header">
          <div className="floating-header-left">
            <span className="channel-dot brass" />
            <strong className="floating-header-title">现场提词</strong>

            {!preferences.collapsed && batches.length > 1 && (
              <div className="floating-batch-nav">
                <button
                  type="button"
                  className="floating-nav-btn"
                  disabled={selectedBatchIndex >= batches.length - 1}
                  title="查看上一轮建议"
                  aria-label="上一轮建议"
                  onClick={() =>
                    setSelectedBatchIndex((index) =>
                      Math.min(batches.length - 1, index + 1),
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
                  aria-label="下一轮建议"
                  onClick={() =>
                    setSelectedBatchIndex((index) => Math.max(0, index - 1))
                  }
                >
                  <ChevronRight size={12} />
                </button>
              </div>
            )}

            {generating && (
              <span
                className="floating-status-pill generating"
                title="正在生成最新建议…"
              >
                <Loader2 size={11} className="spin" />
                {!preferences.collapsed && <span>生成中</span>}
              </span>
            )}

            {recordingPaused ? (
              <span
                className="floating-status-pill paused"
                title="录音已暂停"
              >
                <Pause size={10} /> 录停
              </span>
            ) : (
              suggestionsPaused && (
                <span
                  className="floating-status-pill paused"
                  title="自动建议已暂停"
                >
                  <MessageSquareOff size={10} /> 停推
                </span>
              )
            )}

            {!preferences.collapsed && isHovered && !confirmingStop && (
              <span
                className="floating-status-pill frozen"
                title="鼠标悬停时锁定当前阅读内容，移开后自动刷新"
              >
                <Lock size={10} /> 锁定
              </span>
            )}

            {preferences.collapsed && activeSuggestions.length > 0 && (
              <span className="floating-collapsed-summary">
                {activeSuggestions[0]?.intent || activeSuggestions[0]?.script}
              </span>
            )}
          </div>

          <div className="floating-window-controls">
            {confirmingStop ? (
              <>
                <button
                  type="button"
                  className="button danger-solid xs"
                  style={{ height: 22, padding: "0 7px" }}
                  onClick={() => void handleConfirmedStopMeeting()}
                >
                  确认结束?
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="取消结束会议"
                  title="取消"
                  onClick={() => setConfirmingStop(false)}
                >
                  <X size={13} />
                </button>
              </>
            ) : (
              <>
                {!preferences.collapsed && (
                  <select
                    className="floating-tone-select"
                    value={responseTone}
                    aria-label="悬浮窗切换应答风格"
                    title="快速切换下一轮建议的应答风格"
                    onChange={(event) =>
                      void handleChangeTone(event.target.value as ResponseTone)
                    }
                  >
                    {(
                      ["direct", "business", "challenger", "collaborative"] as Array<ResponseTone>
                    ).map((toneKey) => (
                      <option key={toneKey} value={toneKey}>
                        {RESPONSE_TONE_META[toneKey].short}
                      </option>
                    ))}
                  </select>
                )}

                {!preferences.collapsed && (
                  <button
                    type="button"
                    className={`icon-btn ${askOpen ? "active" : ""}`}
                    aria-label="向助手快速提问"
                    title="快速提问（Ctrl+K，免切主窗口查资料）"
                    disabled={generating || !isDesktop}
                    onClick={() => setAskOpen((open) => !open)}
                  >
                    <MessageSquarePlus size={13} />
                  </button>
                )}

                <button
                  type="button"
                  className="icon-btn"
                  aria-label="立即生成建议"
                  title={generating ? "正在生成中…" : "立即刷新一轮建议"}
                  disabled={generating}
                  onClick={() => void handleSuggestNow()}
                >
                  {generating ? (
                    <Loader2 size={13} className="spin" />
                  ) : (
                    <RefreshCw size={13} />
                  )}
                </button>

                <button
                  type="button"
                  className={`icon-btn ${recordingPaused ? "active" : ""}`}
                  aria-label={recordingPaused ? "恢复会议录制" : "暂停会议录制"}
                  title={recordingPaused ? "恢复会议录制" : "暂停会议录制"}
                  onClick={() => void handleToggleRecordingPause()}
                >
                  {recordingPaused ? <Play size={13} /> : <Pause size={13} />}
                </button>

                <button
                  type="button"
                  className={`icon-btn ${suggestionsPaused ? "active" : ""}`}
                  aria-label={
                    suggestionsPaused ? "恢复自动建议" : "暂停自动建议"
                  }
                  title={
                    suggestionsPaused
                      ? "自动建议已暂停，点击恢复"
                      : "暂停自动建议（保持录音）"
                  }
                  disabled={recordingPaused}
                  onClick={() => void handleToggleSuggestionsPause()}
                >
                  {suggestionsPaused ? (
                    <MessageSquareOff size={13} />
                  ) : (
                    <MessageSquareText size={13} />
                  )}
                </button>

                <span
                  className="floating-controls-divider"
                  aria-hidden="true"
                />

                <button
                  type="button"
                  className="icon-btn floating-stop-btn"
                  aria-label="结束会议"
                  title="结束当前会议（需二次确认）"
                  onClick={() => setConfirmingStop(true)}
                >
                  <CircleStop size={13} />
                </button>

                <span
                  className="floating-controls-divider"
                  aria-hidden="true"
                />

                <button
                  type="button"
                  className="icon-btn"
                  aria-label="返回主窗口"
                  title="返回主窗口"
                  onClick={handleRestoreMainWindow}
                >
                  <AppWindow size={13} />
                </button>

                <button
                  type="button"
                  className="icon-btn"
                  aria-label={
                    preferences.collapsed ? "展开悬浮窗" : "收起为胶囊条"
                  }
                  title={preferences.collapsed ? "展开悬浮窗" : "收起为胶囊条"}
                  onClick={() =>
                    updatePreferences({ collapsed: !preferences.collapsed })
                  }
                >
                  {preferences.collapsed ? (
                    <Maximize2 size={13} />
                  ) : (
                    <Minimize2 size={13} />
                  )}
                </button>

                <button
                  type="button"
                  className={`icon-btn ${preferences.alwaysOnTop ? "active" : ""}`}
                  aria-label={preferences.alwaysOnTop ? "取消置顶" : "保持置顶"}
                  title={preferences.alwaysOnTop ? "已置顶，点击取消" : "置顶显示"}
                  onClick={() =>
                    updatePreferences({
                      alwaysOnTop: !preferences.alwaysOnTop,
                    })
                  }
                >
                  {preferences.alwaysOnTop ? (
                    <Pin size={13} />
                  ) : (
                    <PinOff size={13} />
                  )}
                </button>

                <button
                  ref={appearanceButtonRef}
                  type="button"
                  className={`icon-btn ${appearanceOpen ? "active" : ""}`}
                  aria-label="悬浮窗外观与行为"
                  title="背景、字号、透明度与防投屏设置"
                  onClick={() => setAppearanceOpen((value) => !value)}
                >
                  <SlidersHorizontal size={13} />
                </button>

                <button
                  type="button"
                  className="icon-btn"
                  aria-label="关闭悬浮窗"
                  title="关闭悬浮窗"
                  onClick={() =>
                    void window.meetingCopilot?.closeFloatingStrategy()
                  }
                >
                  <X size={14} />
                </button>
              </>
            )}
          </div>
        </header>

        {appearanceOpen && !preferences.collapsed && (
          <div ref={appearancePanelRef} className="floating-appearance-panel">
            <div className="floating-appearance-row">
              <span>背景</span>
              <div className="floating-tints">
                {FLOATING_TINT_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={
                      preferences.tint === option.value ? "active" : ""
                    }
                    style={{ background: option.value }}
                    title={option.label}
                    aria-label={option.label}
                    onClick={() => updatePreferences({ tint: option.value })}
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
                    onClick={() => updatePreferences({ fontSize: size })}
                  >
                    {size === "small"
                      ? "紧凑"
                      : size === "large"
                        ? "大字"
                        : "标准"}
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
                  updatePreferences({ opacity: Number(event.target.value) })
                }
              />
              <em>{preferences.opacity}%</em>
            </label>

            <div className="floating-appearance-toggles">
              <label className="floating-toggle-label">
                <input
                  type="checkbox"
                  checked={preferences.alwaysOnTop}
                  onChange={(event) =>
                    updatePreferences({ alwaysOnTop: event.target.checked })
                  }
                />
                <span>窗口始终置顶</span>
              </label>

              <label
                className="floating-toggle-label"
                title="开启后，在钉钉、腾讯会议等共享屏幕或录屏时自动隐藏悬浮窗（仅本机可见）"
              >
                <input
                  type="checkbox"
                  checked={preferences.contentProtection}
                  onChange={(event) =>
                    updatePreferences({
                      contentProtection: event.target.checked,
                    })
                  }
                />
                <span>防投屏（共享屏幕时隐藏）</span>
              </label>

              <label className="floating-toggle-label">
                <input
                  type="checkbox"
                  checked={preferences.minimizeMain !== false}
                  onChange={(event) =>
                    updatePreferences({ minimizeMain: event.target.checked })
                  }
                />
                <span>打开悬浮窗时收起主窗口（关闭时还原）</span>
              </label>
            </div>
          </div>
        )}

        {asrConnection && !preferences.collapsed && (
          <div
            className={`floating-asr-banner ${
              asrConnection.state === "failed" ? "failed" : ""
            }`}
            role="alert"
          >
            <ShieldAlert size={13} style={{ flex: "0 0 auto" }} />
            <span>
              <strong>
                {asrConnection.state === "failed"
                  ? "转写已停止："
                  : "转写重连中："}
              </strong>
              {asrConnection.message || "录音仍在本地保存"}
            </span>
          </div>
        )}

        {hasNewPending && !preferences.collapsed && (
          <div
            className="floating-new-badge-bar"
            role="button"
            tabIndex={0}
            onClick={() => {
              setSelectedBatchIndex(0);
              setHasNewPending(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                setSelectedBatchIndex(0);
                setHasNewPending(false);
              }
            }}
            title="点击立即查看最新一轮建议"
          >
            <MessageSquareText size={12} />
            <span>有新建议，点击或移开鼠标查看</span>
          </div>
        )}

        {askOpen && !preferences.collapsed && (
          <div className="floating-mini-ask">
            <input
              ref={askInputRef}
              value={askDraft}
              disabled={generating}
              onChange={(event) => setAskDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  void handleSubmitMiniAsk();
                }
              }}
              placeholder="输入问题回车直问知识库与上下文…"
              aria-label="悬浮窗快速提问"
            />
            <button
              type="button"
              className="floating-copy-action-btn"
              disabled={generating || !askDraft.trim()}
              onClick={() => void handleSubmitMiniAsk()}
              title="发送问题"
            >
              <Send size={12} />
            </button>
          </div>
        )}

        {!preferences.collapsed && (
          <main className="floating-strategy-body">
            {activeBatch?.triggerExcerpt && !isAskAnswerBatch(activeBatch) && (
              <div
                className="floating-trigger-anchor"
                title={activeBatch.triggerExcerpt}
              >
                <MessageSquareQuote size={11} />
                <span>回应：“{activeBatch.triggerExcerpt}”</span>
              </div>
            )}

            {activeParseError && activeSuggestions.length > 0 && (
              <div className="floating-card-alert notice">
                <ShieldAlert size={12} style={{ flex: "0 0 auto", marginTop: 2 }} />
                <span>
                  {activeParseError.kind === "timeout"
                    ? "模型响应超时，以下为备用核实话术。"
                    : `本轮生成降级（${activeParseError.message}），以下为备用话术。`}
                </span>
              </div>
            )}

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
                </div>
              ) : activeParseError ? (
                <article className="floating-strategy-card clarify">
                  <div className="floating-card-head">
                    <div className="floating-card-title-group">
                      <span className="floating-evidence-tag clarify">
                        <ShieldAlert size={11} />
                        {activeParseError.kind === "timeout"
                          ? "模型超时"
                          : "本轮生成失败"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="floating-copy-action-btn"
                      onClick={() => void handleSuggestNow()}
                    >
                      <RefreshCw size={11} /> 重试
                    </button>
                  </div>
                  <p className="floating-script-text">
                    {activeParseError.message || "未能生成可用话术建议，请重试或检查对话模型设置。"}
                  </p>
                  {activeParseError.raw && (
                    <details className="floating-evidence-details">
                      <summary>查看诊断原文</summary>
                      <div className="floating-evidence-body">
                        {activeParseError.raw}
                      </div>
                    </details>
                  )}
                </article>
              ) : (
                <div className="floating-empty">
                  <MessageSquareText size={18} />
                  <strong>等待对方说完</strong>
                  <span>
                    对方停顿约 {silenceSeconds} 秒后自动给出提词，也可点右上角刷新按钮立刻生成。
                  </span>
                </div>
              )
            ) : (
              activeSuggestions.map((suggestion, index) => {
                const level = suggestionLevelOf(suggestion);
                const batchId = activeBatch?.id || "cur";
                const cardKey = `${batchId}-${suggestion.intent}-${index}`;
                const rewriteKey = `${batchId}:${index}`;
                const isRewriting = rewritingKey === rewriteKey;
                const isCopied = copiedKey === cardKey;
                const isQaCard = Boolean(activeBatch && isAskAnswerBatch(activeBatch));
                const matchedHits = (suggestion.references || [])
                  .map((refName) => ({
                    name: refName,
                    hit: activeBatch?.hits.find((h) => h.source === refName),
                  }));
                const hasEvidenceOrRefs =
                  (suggestion.evidence && suggestion.evidence.length > 0) ||
                  matchedHits.length > 0;

                return (
                  <article
                    className={`floating-strategy-card ${
                      index === 0 ? "primary" : "secondary"
                    } ${level} ${suggestion.adopted ? "adopted" : ""}`.trim()}
                    key={cardKey}
                  >
                    <div className="floating-card-head">
                      <div className="floating-card-title-group">
                        <span className={`floating-order-tag ${index === 0 ? "primary" : ""}`}>
                          {isQaCard ? "问答" : String(index + 1).padStart(2, "0")}
                        </span>
                        {suggestion.intent && (
                          <span className="floating-intent-inline">
                            {suggestion.intent}
                          </span>
                        )}
                        <span className={`floating-evidence-tag ${level}`}>
                          <span className="floating-level-dot" aria-hidden="true" />
                          <span>
                            {level === "grounded"
                              ? "有依据"
                              : level === "advisory"
                                ? "思路参考"
                                : "待核实"}
                          </span>
                        </span>
                        {suggestion.category && !isQaCard && (
                          <span className="floating-category-tag">
                            · {suggestion.category}
                          </span>
                        )}
                      </div>

                      <div className="floating-card-actions">
                        {!isQaCard && activeBatch && (
                          <button
                            type="button"
                            className={`floating-copy-action-btn ${
                              suggestion.adopted ? "adopted" : ""
                            }`}
                            aria-label={suggestion.adopted ? "取消采纳" : "采纳此条"}
                            title="标记采纳（同步主窗口并供下轮去重）"
                            onClick={() => handleAdoptCard(activeBatch, index)}
                          >
                            <Check size={11} />
                            <span>{suggestion.adopted ? "已采纳" : "采纳"}</span>
                          </button>
                        )}
                        {!isQaCard && activeBatch && !activeBatch.streaming && isDesktop && (
                          <div className="floating-rewrite-wrap">
                            <button
                              type="button"
                              className="floating-copy-action-btn"
                              disabled={isRewriting}
                              aria-label="换个说法"
                              title="快速改写这条话术"
                              onClick={() =>
                                setOpenRewriteCardKey((cur) =>
                                  cur === rewriteKey ? null : rewriteKey,
                                )
                              }
                            >
                              {isRewriting ? (
                                <Loader2 size={11} className="spin" />
                              ) : (
                                <RefreshCw size={11} />
                              )}
                            </button>
                            {openRewriteCardKey === rewriteKey && !isRewriting && (
                              <div className="floating-rewrite-menu">
                                {(
                                  [
                                    { mode: "shorter", label: "更简短" },
                                    { mode: "softer", label: "更委婉" },
                                    { mode: "firmer", label: "更坚定" },
                                  ] as Array<{ mode: RewriteSuggestionMode; label: string }>
                                ).map((opt) => (
                                  <button
                                    key={opt.mode}
                                    type="button"
                                    onClick={() =>
                                      void handleRewriteCard(
                                        activeBatch,
                                        index,
                                        opt.mode,
                                      )
                                    }
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                        <button
                          type="button"
                          className={`floating-copy-action-btn ${
                            isCopied ? "copied" : ""
                          }`}
                          aria-label="复制话术"
                          title="复制完整发言话术"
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
                    </div>

                    <p className="floating-script-text">
                      {suggestion.script ||
                        (generating ? "正在结合知识库与上下文生成回答…" : "")}
                    </p>

                    {suggestion.sensitive && (
                      <div className="floating-card-alert sensitive">
                        <ShieldAlert
                          size={12}
                          style={{ flex: "0 0 auto", marginTop: 2 }}
                        />
                        <span>{suggestion.sensitive}</span>
                      </div>
                    )}

                    {suggestion.notice && (
                      <div className="floating-card-alert notice">
                        <ShieldAlert
                          size={12}
                          style={{ flex: "0 0 auto", marginTop: 2 }}
                        />
                        <span>{suggestion.notice}</span>
                      </div>
                    )}

                    {hasEvidenceOrRefs && (
                      <details className="floating-evidence-details">
                        <summary>
                          查看依据与引用（
                          {suggestion.evidence?.length || matchedHits.length}）
                        </summary>
                        <div className="floating-evidence-body">
                          {suggestion.evidence?.map((ev, evIndex) => (
                            <div
                              key={`${ev.source}-${evIndex}`}
                              style={{ marginBottom: 4 }}
                            >
                              <strong>{ev.source}：</strong>
                              <span>「{ev.quote}」</span>
                            </div>
                          ))}
                          {matchedHits.map(({ name, hit }) => (
                            <div key={name} style={{ marginTop: 4 }}>
                              <strong>{name}</strong>
                              {hit ? (
                                <div>{hit.text}</div>
                              ) : (
                                <div>（未随本轮检索返回原文）</div>
                              )}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </article>
                );
              })
            )}
          </main>
        )}
      </div>
    </div>
  );
}
