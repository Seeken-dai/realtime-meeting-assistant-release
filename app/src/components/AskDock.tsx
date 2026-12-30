import { Loader2, Send } from "lucide-react";
import { memo, useState } from "react";

export interface AskDockProps {
  onAsk: (question: string) => void;
  disabled?: boolean;
  disabledReason?: string;
  streaming?: boolean;
  placeholder?: string;
}

/**
 * Live meeting manual Q&A input bar.
 * Keeps draft text in local state so typing NEVER re-renders the root transcript/suggestion streams.
 */
export const AskDock = memo(function AskDock({
  onAsk,
  disabled = false,
  disabledReason,
  streaming = false,
  placeholder = "随时提问，会结合本场上下文与知识库回答…",
}: AskDockProps) {
  const [value, setValue] = useState("");
  const isBlocked = disabled || streaming;

  function submit() {
    if (isBlocked) return;
    const trimmed = value.trim();
    if (!trimmed) return;
    setValue("");
    onAsk(trimmed);
  }

  const effectivePlaceholder = streaming
    ? "正在生成回答，请稍候…"
    : disabled && disabledReason
      ? disabledReason
      : placeholder;

  return (
    <div className="ask-dock">
      <div className={`ask-box ${isBlocked ? "is-disabled" : ""}`}>
        <input
          value={value}
          disabled={isBlocked}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder={effectivePlaceholder}
          aria-label="向会议助手提问"
        />
        <button
          type="button"
          className="ask-submit-btn"
          disabled={isBlocked || !value.trim()}
          onClick={submit}
          aria-label="发送问题"
          title={
            streaming
              ? "回答生成中"
              : disabled
                ? disabledReason || "会议进行中才能提问"
                : "发送问题（Enter）"
          }
        >
          {streaming ? (
            <Loader2 size={15} className="spin" />
          ) : (
            <Send size={15} />
          )}
        </button>
      </div>
      <div className="ask-dock-hint">
        <span>
          {streaming
            ? "正在检索知识库并流式生成回答…"
            : disabled && disabledReason
              ? disabledReason
              : "参考建议，请结合现场判断"}
        </span>
      </div>
    </div>
  );
});
