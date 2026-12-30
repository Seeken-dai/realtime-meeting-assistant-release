import {
  BookOpen,
  Check,
  Copy,
  FileText,
  Lightbulb,
  Loader2,
  MessageSquareText,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  extractAskQuestion,
  formatClock,
  suggestionLevelOf,
} from "../constants";
import type {
  ReferenceHit,
  RewriteSuggestionMode,
  Suggestion,
  SuggestionBatch,
} from "../types";
import { Badge } from "./Badge";

export interface SuggestionCardProps {
  suggestion: Suggestion;
  position: number;
  total: number;
  onCopy: (value: string) => void;
  hits?: ReferenceHit[];
  dimmed?: boolean;
  isPrimary?: boolean;
  onAdopt?: () => void;
  onRewrite?: (mode: RewriteSuggestionMode) => void;
  rewriting?: boolean;
  onLocateTranscript?: () => void;
  locateDisabled?: boolean;
}

const REWRITE_OPTIONS: Array<{ mode: RewriteSuggestionMode; label: string }> = [
  { mode: "shorter", label: "更简短" },
  { mode: "softer", label: "更委婉" },
  { mode: "firmer", label: "更坚定" },
];

const LEVEL_META = {
  grounded: { label: "有依据", Icon: FileText },
  advisory: { label: "思路参考", Icon: Lightbulb },
  clarify: { label: "待核实", Icon: ShieldAlert },
} as const;

export function SuggestionCard({
  suggestion,
  position,
  total,
  onCopy,
  hits = [],
  dimmed = false,
  isPrimary = false,
  onAdopt,
  onRewrite,
  rewriting = false,
  onLocateTranscript,
  locateDisabled = false,
}: SuggestionCardProps) {
  const level = suggestionLevelOf(suggestion);
  const { label } = LEVEL_META[level];
  const [openRef, setOpenRef] = useState<string | null>(null);
  const [rewriteOpen, setRewriteOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | undefined>(undefined);
  const rewriteWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== undefined) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!rewriteOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!rewriteWrapRef.current?.contains(event.target as Node)) {
        setRewriteOpen(false);
      }
    }
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [rewriteOpen]);

  function handleCopy() {
    onCopy(suggestion.script);
    setCopied(true);
    if (copiedTimerRef.current !== undefined) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = undefined;
      setCopied(false);
    }, 1600);
  }

  return (
    <article
      className={`suggestion-card ${level} ${isPrimary ? "primary" : total > 1 ? "secondary" : ""} ${
        suggestion.adopted ? "adopted" : ""
      } ${dimmed ? "dimmed" : ""}`.trim()}
    >
      <div className="suggestion-top">
        <div className="suggestion-identity">
          <span className={`suggestion-order ${isPrimary ? "primary" : ""}`}>
            {String(position).padStart(2, "0")}
          </span>
          {suggestion.intent ? (
            <span className="suggestion-intent-inline">{suggestion.intent}</span>
          ) : (
            <span className="suggestion-intent-inline">
              {isPrimary ? "优先回应" : `备选 ${position}`}
            </span>
          )}
          <span className={`suggestion-level-tag ${level}`}>
            <span className="suggestion-level-dot" aria-hidden="true" />
            <span>{label}</span>
          </span>
          {suggestion.category && (
            <span className="suggestion-category-inline">
              · {suggestion.category}
            </span>
          )}
          {suggestion.adopted && (
            <span className="suggestion-adopted-inline">
              <Check size={11} /> 已采纳
            </span>
          )}
        </div>

        <div className="suggestion-actions">
          {onAdopt && (
            <button
              type="button"
              className={`icon-btn adopt-button ${
                suggestion.adopted ? "on" : ""
              }`}
              onClick={onAdopt}
              title="标记为本轮采纳的话术（每批单选）"
            >
              <Check size={13} />
              <span>{suggestion.adopted ? "取消" : "采纳"}</span>
            </button>
          )}
          {onRewrite && (
            <div className="rewrite-menu-wrap" ref={rewriteWrapRef}>
              <button
                type="button"
                className={`icon-btn ${rewriteOpen ? "active" : ""}`}
                disabled={rewriting}
                onClick={() => setRewriteOpen((open) => !open)}
                title="快速换个说法（更简短 / 更委婉 / 更坚定）"
              >
                {rewriting ? (
                  <Loader2 size={13} className="spin" />
                ) : (
                  <RefreshCw size={12} />
                )}
                <span>{rewriting ? "改写中" : "换说法"}</span>
              </button>
              {rewriteOpen && !rewriting && (
                <div className="rewrite-popover" role="menu">
                  {REWRITE_OPTIONS.map((opt) => (
                    <button
                      key={opt.mode}
                      type="button"
                      className="rewrite-option-btn"
                      onClick={() => {
                        setRewriteOpen(false);
                        onRewrite(opt.mode);
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {onLocateTranscript && (
            <button
              type="button"
              className="icon-btn"
              onClick={onLocateTranscript}
              disabled={locateDisabled}
              title={
                locateDisabled
                  ? "这场会议没有可定位的转写"
                  : "定位到这批话术关联的转写"
              }
            >
              <MessageSquareText size={13} />
              <span>定位</span>
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={handleCopy}
            title="复制这条话术"
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
      </div>

      <p className="script-line">{suggestion.script}</p>

      {suggestion.notice && (
        <div className="suggestion-notice">
          <ShieldAlert size={13} />
          <span>{suggestion.notice}</span>
        </div>
      )}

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
          <BookOpen size={13} />
          {suggestion.references.map((reference) => (
            <button
              key={reference}
              type="button"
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
                <small>请核对上方话术是否确实出自这段原文</small>
              </>
            );
          })()}
        </div>
      )}
    </article>
  );
}

export interface QuestionAnswerCardProps {
  batch: SuggestionBatch;
  streaming?: boolean;
  onCopy: (value: string) => void;
}

/**
 * Dedicated Q&A card for manual AskDock questions (PRD ASK-4).
 * Intentionally omits batch "1/1" and "采纳" chrome so Q&A feels like direct assistance.
 */
export function QuestionAnswerCard({
  batch,
  streaming = false,
  onCopy,
}: QuestionAnswerCardProps) {
  const first = batch.suggestions[0];
  const question = extractAskQuestion(first?.intent) || "手动提问";
  const answer = first?.script || "";
  const references = first?.references || [];
  const level = first ? suggestionLevelOf(first) : "advisory";
  const isStreamingNow = streaming || (batch.elapsed === 0 && !answer);
  const [openRef, setOpenRef] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== undefined) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  function handleCopy() {
    if (!answer) return;
    onCopy(answer);
    setCopied(true);
    if (copiedTimerRef.current !== undefined) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = undefined;
      setCopied(false);
    }, 1600);
  }

  return (
    <article className="qa-card">
      <div className="qa-question">
        <div className="qa-question-text">
          <MessageSquareText size={15} />
          <span>{question}</span>
        </div>
        <span className="muted-text mono">{formatClock(batch.at).slice(0, 5)}</span>
      </div>

      <div className="qa-answer-body">
        <div className="qa-answer-meta">
          <div className="suggestion-identity">
            {isStreamingNow ? (
              <span className="qa-streaming-hint">
                <Loader2 size={13} className="spin" />
                正在结合知识库与上下文生成回答…
              </span>
            ) : (
              <>
                <Badge
                  variant={level}
                  icon={
                    level === "grounded" ? (
                      <FileText size={12} />
                    ) : (
                      <Lightbulb size={12} />
                    )
                  }
                >
                  {level === "grounded" ? "有文档依据" : "结合上下文参考"}
                </Badge>
                {batch.elapsed > 0 && (
                  <span className="muted-text mono">
                    {batch.elapsed.toFixed(1)}s
                  </span>
                )}
              </>
            )}
          </div>

          {answer && (
            <button
              type="button"
              className="icon-btn"
              onClick={handleCopy}
              title="复制回答内容"
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          )}
        </div>

        {answer && <p className="qa-answer-text">{answer}</p>}

        {first?.sensitive && (
          <div className="suggestion-notice sensitive">
            <ShieldAlert size={13} />
            <span>{first.sensitive}</span>
          </div>
        )}

        {references.length > 0 && (
          <div className="references">
            <BookOpen size={13} />
            {references.map((reference) => (
              <button
                key={reference}
                type="button"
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

        {openRef && (
          <div className="reference-excerpt">
            {(() => {
              const hit = batch.hits.find((item) => item.source === openRef);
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
                </>
              );
            })()}
          </div>
        )}
      </div>
    </article>
  );
}
