import {
  AlertTriangle,
  CheckCircle2,
  Info,
  ShieldAlert,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

export type ToastSeverity = "info" | "success" | "warning" | "error";

export interface ToastItem {
  id: string;
  message: string;
  severity?: ToastSeverity;
  /** If true, toast stays until user clicks dismiss (default true for error). */
  sticky?: boolean;
  /** Auto-dismiss timeout in ms (info/success ~2800ms, warning >=6000ms). */
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void;
}

export interface ToastBannerProps {
  toasts?: ToastItem[];
  toast?: ToastItem | null;
  onDismiss: (id: string) => void;
}

function defaultDurationMs(severity: ToastSeverity, sticky?: boolean): number | null {
  if (sticky) return null;
  if (severity === "error") return null; // errors remain sticky/dismissible by default
  if (severity === "warning") return 6500;
  return 2800;
}

function ToastRow({
  item,
  onDismiss,
}: {
  item: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const severity: ToastSeverity = item.severity || "info";
  const timeoutMs =
    item.durationMs !== undefined
      ? item.durationMs
      : defaultDurationMs(severity, item.sticky);

  useEffect(() => {
    if (timeoutMs == null || timeoutMs <= 0) return;
    const timer = window.setTimeout(() => onDismiss(item.id), timeoutMs);
    return () => window.clearTimeout(timer);
  }, [item.id, timeoutMs, onDismiss]);

  const Icon =
    severity === "success"
      ? CheckCircle2
      : severity === "warning"
        ? AlertTriangle
        : severity === "error"
          ? ShieldAlert
          : Info;

  return (
    <div
      className={`toast-item ${severity}`}
      role={severity === "error" || severity === "warning" ? "alert" : "status"}
    >
      <span className="toast-icon" aria-hidden="true">
        <Icon size={16} />
      </span>
      <div className="toast-content">{item.message}</div>
      <div className="toast-actions">
        {item.actionLabel && item.onAction && (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              item.onAction?.();
              onDismiss(item.id);
            }}
          >
            {item.actionLabel}
          </button>
        )}
        <button
          type="button"
          className="toast-close"
          aria-label="关闭提示"
          onClick={() => onDismiss(item.id)}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}

export function ToastBanner({ toasts, toast, onDismiss }: ToastBannerProps) {
  const items: ToastItem[] = toasts
    ? toasts
    : toast
      ? [toast]
      : [];

  if (items.length === 0) return null;

  return (
    <div className="toast-stack" aria-live="polite">
      {items.map((item) => (
        <ToastRow key={item.id} item={item} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

/** Convenience hook for managing stackable toasts with proper severity timing. */
export function useToastQueue(maxItems = 4) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seqRef = useRef(0);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const notify = useCallback(
    (
      message: string,
      options?:
        | ToastSeverity
        | Omit<ToastItem, "id" | "message">,
    ) => {
      const normalized =
        typeof options === "string"
          ? { severity: options }
          : options || {};
      const id = `toast-${Date.now()}-${++seqRef.current}`;
      const next: ToastItem = {
        id,
        message,
        severity: normalized.severity || "info",
        sticky: normalized.sticky,
        durationMs: normalized.durationMs,
        actionLabel: normalized.actionLabel,
        onAction: normalized.onAction,
      };
      setToasts((prev) => [...prev.slice(-(maxItems - 1)), next]);
      return id;
    },
    [maxItems],
  );

  const clearAll = useCallback(() => setToasts([]), []);

  return { toasts, notify, dismiss, clearAll };
}
