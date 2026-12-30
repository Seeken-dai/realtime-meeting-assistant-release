import { MessageSquareQuote, ShieldAlert } from "lucide-react";
import { memo, useCallback } from "react";
import { formatClock, isAskAnswerBatch } from "../constants";
import type { RewriteSuggestionMode, SuggestionBatch } from "../types";
import { QuestionAnswerCard, SuggestionCard } from "./SuggestionCard";

export interface SuggestionBatchGroupProps {
  batch: SuggestionBatch;
  isLatest: boolean;
  latestLabel?: string;
  /** True when this Q&A batch is actively receiving streaming deltas. */
  isStreamingAnswer?: boolean;
  onCopy: (value: string) => void;
  /** Provided during live meetings for adopting a suggestion; omitted in read-only history. */
  onAdopt?: (batchId: string, position: number) => void;
  /** Provided during live meetings for one-click single-card rewrite. */
  onRewrite?: (
    batchId: string,
    position: number,
    mode: RewriteSuggestionMode,
  ) => void;
  rewritingKey?: string | null;
  /** Retry handler when a batch fails; omitted in history view. */
  onRetry?: () => void;
  onLocateTranscript?: (batch: SuggestionBatch) => void;
  canLocateTranscript?: boolean;
  batchRef?: (batchId: string, node: HTMLElement | null) => void;
  isLocated?: boolean;
}

export const SuggestionBatchGroup = memo(function SuggestionBatchGroup({
  batch,
  isLatest,
  latestLabel = "本轮",
  isStreamingAnswer = false,
  onCopy,
  onAdopt,
  onRewrite,
  rewritingKey = null,
  onRetry,
  onLocateTranscript,
  canLocateTranscript = true,
  batchRef,
  isLocated = false,
}: SuggestionBatchGroupProps) {
  const registerBatch = useCallback(
    (node: HTMLElement | null) => batchRef?.(batch.id, node),
    [batchRef, batch.id],
  );

  // Manual AskDock responses render as clean QuestionAnswerCard without 1/1 adopt chrome.
  if (isAskAnswerBatch(batch)) {
    return (
      <section
        className={`suggestion-batch ${isLatest ? "latest" : ""} ${
          isLocated ? "located" : ""
        }`.trim()}
        ref={registerBatch}
      >
        <QuestionAnswerCard
          batch={batch}
          streaming={isStreamingAnswer}
          onCopy={onCopy}
        />
      </section>
    );
  }

  const adoptedIndex = batch.suggestions.findIndex((s) => s.adopted);

  return (
    <section
      className={`suggestion-batch ${isLatest ? "latest" : ""} ${
        isLocated ? "located" : ""
      }`.trim()}
      ref={registerBatch}
    >
      <div className="batch-heading">
        <span className={`batch-marker ${isLatest ? "latest" : ""}`}>
          {isLatest ? latestLabel : formatClock(batch.at).slice(0, 5)}
        </span>
        <span className="batch-title">
          <strong>
            {batch.parseError
              ? batch.suggestions.length
                ? "备用核实话术"
                : "本轮生成失败"
              : batch.streaming
                ? `已出 ${batch.suggestions.length}${batch.expectedCount ? `/${batch.expectedCount}` : ""} 条，继续生成中…`
                : `${batch.suggestions.length} 条话术建议`}
          </strong>
          <small>
            {formatClock(batch.at)}
            {batch.streaming
              ? batch.runtime?.firstLatency != null
                ? ` · 首条 ${batch.runtime.firstLatency.toFixed(1)}s`
                : ""
              : ` · ${batch.elapsed.toFixed(1)}s`}
            {!batch.streaming &&
            batch.runtime?.firstLatency != null &&
            batch.runtime.firstLatency > 0 &&
            batch.runtime.firstLatency < batch.elapsed
              ? `（首条 ${batch.runtime.firstLatency.toFixed(1)}s）`
              : ""}
            {batch.runtime?.model ? ` · ${batch.runtime.model}` : ""}
            {batch.runtime?.hasBrief ? " · 含长会记忆" : ""}
            {batch.runtime?.hasNotes ? " · 含笔记" : ""}
            {batch.runtime?.mergeCount
              ? ` · 合并 ${batch.runtime.mergeCount} 次`
              : ""}
          </small>
        </span>
      </div>

      {batch.triggerExcerpt && (
        <div className="batch-trigger-anchor" title={batch.triggerExcerpt}>
          <MessageSquareQuote size={12} />
          <span>回应：“{batch.triggerExcerpt}”</span>
        </div>
      )}

      {batch.parseError && (
        <div className="batch-failure">
          <div className="batch-failure-head">
            <ShieldAlert size={15} />
            <span>
              {batch.parseError.kind === "timeout" ||
              batch.runtime?.errorKind === "timeout"
                ? "模型响应超时。"
                : "模型未能生成可用建议。"}
              {batch.suggestions.length > 0
                ? "下方为本地备用核实话术。"
                : "本轮已跳过。"}
            </span>
            {onRetry && (
              <button
                type="button"
                className="button ghost sm"
                onClick={onRetry}
              >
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
            isPrimary={index === 0}
            onCopy={onCopy}
            hits={batch.hits}
            dimmed={adoptedIndex >= 0 && adoptedIndex !== index}
            onAdopt={onAdopt ? () => onAdopt(batch.id, index) : undefined}
            onRewrite={
              onRewrite && !batch.streaming
                ? (mode) => onRewrite(batch.id, index, mode)
                : undefined
            }
            rewriting={rewritingKey === `${batch.id}:${index}`}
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
