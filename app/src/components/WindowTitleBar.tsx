import {
  Bell,
  CheckCircle2,
  Loader2,
  Radio,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatShortClock } from "../constants";
import type { BackgroundTaskInfo } from "../types";
import { BrandMark } from "./BrandMark";

export interface ActiveMeetingIndicator {
  title: string;
  status: "preparing" | "live" | "paused" | "stopping";
  elapsedText?: string;
}

export interface WindowTitleBarProps {
  /** True in Electron desktop runtime; false in web preview mode. */
  isDesktop?: boolean;
  subtitle?: string;
  activeMeeting?: ActiveMeetingIndicator | null;
  onJumpToMeeting?: () => void;
  backgroundTasks?: BackgroundTaskInfo[];
  onSelectTask?: (task: BackgroundTaskInfo) => void;
  onDismissTask?: (key: string) => void;
  onClearFinishedTasks?: () => void;
  migrationNoticesCount?: number;
  onOpenMigrationNotices?: () => void;
}

function taskTypeLabel(type: BackgroundTaskInfo["type"]): string {
  switch (type) {
    case "minutes":
      return "生成纪要";
    case "diarize":
      return "会后整理";
    case "test_llm":
      return "模型检测";
    case "test_asr":
      return "转写检测";
    default:
      return "后台任务";
  }
}

export function WindowTitleBar({
  isDesktop = true,
  subtitle,
  activeMeeting,
  onJumpToMeeting,
  backgroundTasks = [],
  onSelectTask,
  onDismissTask,
  onClearFinishedTasks,
  migrationNoticesCount = 0,
  onOpenMigrationNotices,
}: WindowTitleBarProps) {
  const [tasksOpen, setTasksOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);

  const runningTasks = backgroundTasks.filter((t) => t.status === "running");
  const errorTasks = backgroundTasks.filter((t) => t.status === "error");
  const finishedTasks = backgroundTasks.filter((t) => t.status !== "running");

  useEffect(() => {
    if (!tasksOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        anchorRef.current &&
        !anchorRef.current.contains(event.target as Node)
      ) {
        setTasksOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTasksOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [tasksOpen]);

  return (
    <header className={`window-titlebar ${isDesktop ? "" : "web-mode"}`.trim()}>
      <div className="titlebar-left">
        <div className="titlebar-brand">
          <BrandMark size={20} />
          <span>实时会议话术助手</span>
        </div>
        {subtitle && (
          <>
            <span className="titlebar-divider" aria-hidden="true" />
            <span className="titlebar-subtitle">{subtitle}</span>
          </>
        )}
      </div>

      <div className="titlebar-right">
        {activeMeeting && (
          <button
            type="button"
            className={`titlebar-pill ${
              activeMeeting.status === "paused" ? "warning" : "live"
            }`}
            onClick={onJumpToMeeting}
            title="点击返回正在进行的会议"
          >
            <span
              className={`titlebar-live-dot ${
                activeMeeting.status === "paused" ? "paused" : ""
              }`}
              aria-hidden="true"
            />
            <Radio size={12} />
            <span>
              {activeMeeting.status === "preparing"
                ? "会议准备中"
                : activeMeeting.status === "paused"
                  ? "已暂停"
                  : activeMeeting.status === "stopping"
                    ? "正在收尾"
                    : "会议中"}
            </span>
            {activeMeeting.elapsedText && (
              <span className="mono">{activeMeeting.elapsedText}</span>
            )}
          </button>
        )}

        {migrationNoticesCount > 0 && onOpenMigrationNotices && (
          <button
            type="button"
            className="titlebar-pill accent"
            onClick={onOpenMigrationNotices}
            title="查看配置自动升级说明"
          >
            <Sparkles size={12} />
            <span>配置已升级 ({migrationNoticesCount})</span>
          </button>
        )}

        {backgroundTasks.length > 0 && (
          <div className="titlebar-tasks-anchor" ref={anchorRef}>
            <button
              type="button"
              className={`titlebar-pill ${
                runningTasks.length > 0
                  ? "accent"
                  : errorTasks.length > 0
                    ? "warning"
                    : ""
              }`}
              aria-expanded={tasksOpen}
              onClick={() => setTasksOpen((v) => !v)}
              title="查看后台任务进度"
            >
              {runningTasks.length > 0 ? (
                <Loader2 size={12} className="spin" />
              ) : errorTasks.length > 0 ? (
                <ShieldAlert size={12} />
              ) : (
                <Bell size={12} />
              )}
              <span>
                {runningTasks.length > 0
                  ? `后台任务 ${runningTasks.length} 运行中`
                  : errorTasks.length > 0
                    ? `后台任务 ${errorTasks.length} 项异常`
                    : `后台任务 (${backgroundTasks.length})`}
              </span>
            </button>

            {tasksOpen && (
              <div
                className="titlebar-tasks-popover"
                role="dialog"
                aria-label="后台任务列表"
              >
                <div className="titlebar-tasks-header">
                  <span>后台任务</span>
                  {finishedTasks.length > 0 && onClearFinishedTasks && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={onClearFinishedTasks}
                    >
                      清空已完成
                    </button>
                  )}
                </div>
                <div className="titlebar-tasks-list">
                  {backgroundTasks.map((task) => (
                    <div
                      key={task.key}
                      className={`titlebar-task-row ${
                        onSelectTask && task.targetId ? "clickable" : ""
                      }`}
                      onClick={() => {
                        if (onSelectTask && task.targetId) {
                          onSelectTask(task);
                          setTasksOpen(false);
                        }
                      }}
                    >
                      <span
                        className={`titlebar-task-icon ${task.status}`}
                        aria-hidden="true"
                      >
                        {task.status === "running" ? (
                          <Loader2 size={15} className="spin" />
                        ) : task.status === "success" ? (
                          <CheckCircle2 size={15} />
                        ) : (
                          <ShieldAlert size={15} />
                        )}
                      </span>
                      <div className="titlebar-task-body">
                        <strong>
                          {taskTypeLabel(task.type)}
                          {task.title ? ` · ${task.title}` : ""}
                        </strong>
                        <span>
                          {task.message ||
                            (task.status === "running"
                              ? "正在处理中…"
                              : task.status === "success"
                                ? "已完成"
                                : "处理失败")}
                          {" · "}
                          <span className="mono">
                            {formatShortClock(task.startedAt)}
                          </span>
                        </span>
                      </div>
                      {task.status !== "running" && onDismissTask && (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label="移除任务通知"
                          onClick={(event) => {
                            event.stopPropagation();
                            onDismissTask(task.key);
                          }}
                        >
                          <X size={13} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
