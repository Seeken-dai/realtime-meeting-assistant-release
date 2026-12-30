import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileText,
  Maximize2,
  Minimize2,
  ShieldAlert,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { downloadNotes, meetingNotes } from "../meeting-notes";
import { insertNotePrefix } from "../notes-store";
import type { MeetingRecord } from "../types";
import { MarkdownDocument } from "./MarkdownDocument";

export interface MeetingNotesEditorProps {
  record: MeetingRecord;
  /** Defaults to `false` in live mode (sleek 42px collapsed drawer bar); pass `true` in History Detail tab. */
  defaultOpen?: boolean;
}

function useMeetingNotes(record: MeetingRecord) {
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

  useEffect(() => {
    void meetingNotes.flush(record.id).catch(() => undefined);
    return () => {
      void meetingNotes.flush(record.id).catch(() => undefined);
    };
  }, [record.id]);

  return notes;
}

export function MeetingNotesEditor({
  record,
  defaultOpen = false,
}: MeetingNotesEditorProps) {
  const notes = useMeetingNotes(record);
  const [open, setOpen] = useState(defaultOpen);
  const [preview, setPreview] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const expandBtnRef = useRef<HTMLButtonElement>(null);
  const selectionRef = useRef({ start: 0, end: 0 });

  function insert(prefix: string) {
    const area = inputRef.current;
    if (!area) return;
    const next = insertNotePrefix(
      notes.notesMarkdown,
      area.selectionStart,
      area.selectionEnd,
      prefix,
    );
    meetingNotes.edit(record.id, next.value);
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(next.cursor, next.cursor);
    });
  }

  function togglePreview() {
    if (!preview && inputRef.current) {
      selectionRef.current = {
        start: inputRef.current.selectionStart,
        end: inputRef.current.selectionEnd,
      };
    }
    setPreview(!preview);
    if (preview) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.setSelectionRange(
          selectionRef.current.start,
          selectionRef.current.end,
        );
      });
    }
  }

  async function handleExport() {
    try {
      await meetingNotes.flush(record.id);
      if (window.meetingCopilot) {
        const result = await window.meetingCopilot.exportMeetingNotes(record.id);
        if (!result.canceled) {
          setMessage(result.ok ? "笔记已导出" : "导出失败，请重试");
        }
      } else {
        downloadNotes(record.title, meetingNotes.get(record.id).notesMarkdown);
        setMessage("笔记已导出");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "导出失败，请重试");
    }
  }

  function closeExpanded() {
    setExpanded(false);
    requestAnimationFrame(() => expandBtnRef.current?.focus());
  }

  return (
    <>
      {expanded && <div className="notes-backdrop" onClick={closeExpanded} />}
      <aside
        ref={panelRef}
        className={`meeting-notes ${open ? "is-open" : ""} ${
          expanded ? "expanded" : ""
        }`.trim()}
        role={expanded ? "dialog" : undefined}
        aria-modal={expanded || undefined}
        aria-label="会议笔记"
        onKeyDown={(event) => {
          if (
            (event.ctrlKey || event.metaKey) &&
            event.key.toLowerCase() === "s"
          ) {
            event.preventDefault();
            void meetingNotes.flush(record.id).catch(() => undefined);
          }
          if (!expanded) return;
          if (event.key === "Escape") {
            event.preventDefault();
            closeExpanded();
          }
          if (event.key === "Tab") {
            const targets = panelRef.current?.querySelectorAll<HTMLElement>(
              "button:not(:disabled), textarea",
            );
            if (!targets?.length) return;
            const first = targets[0];
            const last = targets[targets.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <div className="notes-heading">
          <button
            type="button"
            className="notes-toggle"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            disabled={expanded}
          >
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <FileText size={14} />
            <strong>会议笔记</strong>
          </button>

          <div className="notes-meta-right">
            <span className="notes-char-count">
              {notes.notesMarkdown.length} 字
            </span>
            <span
              className={`notes-save-status ${notes.status}`}
              role="status"
            >
              {notes.status === "saving"
                ? "保存中…"
                : notes.status === "error"
                  ? "保存失败"
                  : "已保存"}
            </span>
            <button
              ref={expandBtnRef}
              type="button"
              className="icon-btn"
              aria-label={expanded ? "退出全屏编辑" : "展开笔记浮窗"}
              title={expanded ? "退出全屏编辑" : "展开笔记浮窗"}
              onClick={() => {
                setOpen(true);
                setExpanded((v) => !v);
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
            >
              {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          </div>
        </div>

        {notes.status === "error" && (
          <div className="notes-error-banner" role="alert">
            <span>
              <ShieldAlert size={13} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              {notes.error || "保存失败，本地草稿已保留"}
            </span>
            <button
              type="button"
              className="button ghost xs"
              onClick={() =>
                void meetingNotes.flush(record.id).catch(() => undefined)
              }
            >
              重试保存
            </button>
          </div>
        )}

        {open && (
          <>
            <div className="notes-toolbar">
              <button
                type="button"
                className={!preview ? "active" : ""}
                onClick={() => preview && togglePreview()}
                aria-pressed={!preview}
              >
                编辑
              </button>
              <button
                type="button"
                className={preview ? "active" : ""}
                onClick={() => !preview && togglePreview()}
                aria-pressed={preview}
              >
                预览
              </button>
              <span className="notes-toolbar-divider" />
              <button
                type="button"
                disabled={preview}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insert("## ")}
              >
                标题
              </button>
              <button
                type="button"
                disabled={preview}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insert("- ")}
              >
                列表
              </button>
              <button
                type="button"
                disabled={preview}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insert("- [ ] ")}
              >
                待办
              </button>
              <span className="notes-toolbar-spacer" />
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(notes.notesMarkdown)
                    .then(() => setMessage("笔记已复制"))
                    .catch(() => setMessage("复制失败，请重试"));
                }}
              >
                <Copy size={12} /> 复制
              </button>
              <button type="button" onClick={() => void handleExport()}>
                <Download size={12} /> 导出 .md
              </button>
            </div>

            {preview ? (
              <div className="notes-preview">
                {notes.notesMarkdown ? (
                  <MarkdownDocument source={notes.notesMarkdown} />
                ) : (
                  <p className="notes-placeholder">
                    还没有笔记，切回编辑随手记下会议要点或待办。
                  </p>
                )}
              </div>
            ) : (
              <textarea
                ref={inputRef}
                className="notes-input"
                aria-label="会议笔记正文"
                spellCheck={false}
                value={notes.notesMarkdown}
                placeholder={
                  "随手记下会议要点、决策或待办…\n支持 Markdown，待办可写为 - [ ] 跟进事项"
                }
                onChange={(event) => {
                  setMessage("");
                  meetingNotes.edit(record.id, event.target.value);
                }}
              />
            )}

            <div className="notes-footer">
              <span role="status">
                {message || "笔记会自动保存，并在生成纪要时作为补充材料"}
              </span>
              <span className="mono">{notes.notesMarkdown.length} 字符</span>
            </div>
          </>
        )}
      </aside>
    </>
  );
}
