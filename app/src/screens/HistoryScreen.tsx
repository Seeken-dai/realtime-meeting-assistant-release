import {
  Archive,
  Check,
  ChevronRight,
  CircleStop,
  ListChecks,
  Loader2,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatDateTime,
  formatDuration,
  getSceneMeta,
  meetingStats,
} from "../constants";
import { Badge, ConfirmModal, EmptyState } from "../components";
import type { BackgroundTaskInfo, MeetingRecord, Project } from "../types";

export interface HistoryScreenProps {
  records: MeetingRecord[];
  projects: Project[];
  liveMeetingId: string | null;
  backgroundTasks: Record<string, BackgroundTaskInfo>;
  /** Incremented whenever a meeting is renamed, deleted, finalized, or finishes a background task. */
  refreshToken: number;
  onOpen: (id: string) => void;
  onFinalizeStale: (id: string) => void | Promise<void>;
  onDelete: (ids: string[]) => Promise<boolean>;
}

const PROJECT_ALL = "__all__";
const PROJECT_UNASSIGNED = "__unassigned__";

const ArchiveEmptyIcon = ({ size }: { size?: number }) => (
  <Archive size={size} />
);

export function HistoryScreen({
  records,
  projects,
  liveMeetingId,
  backgroundTasks,
  refreshToken,
  onOpen,
  onFinalizeStale,
  onDelete,
}: HistoryScreenProps) {
  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState<string>(PROJECT_ALL);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pageRecords, setPageRecords] = useState<MeetingRecord[]>(records);
  const [nextCursor, setNextCursor] = useState<{
    startedAt: number;
    id: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{
    ids: string[];
    title?: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const historyRequestRef = useRef(0);
  const prevQueryRef = useRef(query);
  const paginated = Boolean(window.meetingCopilot?.listMeetingSummaries);
  const normalizedQuery = query.trim().toLowerCase();

  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  // Keep non-paginated demo mode synced when records prop updates.
  useEffect(() => {
    if (!paginated) {
      setPageRecords(records);
    }
  }, [paginated, records]);

  // Refresh paginated summaries whenever query, projectFilter, or refreshToken changes.
  useEffect(() => {
    const bridge = window.meetingCopilot;
    if (!bridge?.listMeetingSummaries) return;

    const requestId = ++historyRequestRef.current;
    const queryChanged = prevQueryRef.current !== query;
    prevQueryRef.current = query;
    const delayMs = queryChanged ? 180 : 0;

    setLoading(true);
    const timer = window.setTimeout(() => {
      void bridge
        .listMeetingSummaries!({
          query: query.trim(),
          limit: projectFilter === PROJECT_ALL ? 50 : 200,
        })
        .then((page) => {
          if (requestId !== historyRequestRef.current) return;
          setPageRecords(page.records);
          setNextCursor(page.nextCursor);
        })
        .catch(() => {
          if (requestId !== historyRequestRef.current) return;
          setPageRecords([]);
          setNextCursor(null);
        })
        .finally(() => {
          if (requestId === historyRequestRef.current) {
            setLoading(false);
          }
        });
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [query, projectFilter, refreshToken]);

  const displayed = useMemo(() => {
    const matchesProject = (record: MeetingRecord) => {
      if (projectFilter === PROJECT_ALL) return true;
      if (projectFilter === PROJECT_UNASSIGNED) return !record.projectId;
      return record.projectId === projectFilter;
    };

    if (paginated) {
      return pageRecords.filter(matchesProject);
    }

    return records.filter((record) => {
      if (!matchesProject(record)) return false;
      if (!normalizedQuery) return true;
      const projectName =
        record.projectName ||
        (record.projectId ? projectNameById.get(record.projectId) || "" : "");
      return [
        record.title,
        projectName,
        ...record.transcript.map((item) => `${item.speaker} ${item.text}`),
        ...record.batches.flatMap((batch) =>
          batch.suggestions.map(
            (suggestion) => `${suggestion.intent} ${suggestion.script}`,
          ),
        ),
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [
    paginated,
    pageRecords,
    records,
    projectFilter,
    normalizedQuery,
    projectNameById,
  ]);

  const selectableIds = useMemo(
    () =>
      displayed
        .filter((record) => record.id !== liveMeetingId)
        .map((record) => record.id),
    [displayed, liveMeetingId],
  );

  // Prune selectedIds cleanly against loaded pageRecords/displayed (NEVER truncated App records).
  useEffect(() => {
    const allowed = new Set(selectableIds);
    setSelectedIds((current) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of current) {
        if (allowed.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [selectableIds]);

  const allVisibleSelected =
    selectableIds.length > 0 &&
    selectableIds.every((id) => selectedIds.has(id));

  async function loadMore() {
    if (!nextCursor || loading || !window.meetingCopilot?.listMeetingSummaries) {
      return;
    }
    setLoading(true);
    try {
      const page = await window.meetingCopilot.listMeetingSummaries({
        query: query.trim(),
        limit: 50,
        cursor: nextCursor,
      });
      setPageRecords((current) => [
        ...current,
        ...page.records.filter(
          (record) => !current.some((item) => item.id === record.id),
        ),
      ]);
      setNextCursor(page.nextCursor);
    } finally {
      setLoading(false);
    }
  }

  function toggleSelection(id: string) {
    if (id === liveMeetingId) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function confirmPendingDelete() {
    if (!pendingDelete || pendingDelete.ids.length === 0) return;
    setDeleting(true);
    try {
      const ok = await onDelete(pendingDelete.ids);
      if (ok) {
        const deleted = new Set(pendingDelete.ids);
        setPageRecords((current) =>
          current.filter((record) => !deleted.has(record.id)),
        );
        setSelectedIds((current) => {
          const next = new Set(current);
          for (const id of deleted) next.delete(id);
          return next;
        });
        if (pendingDelete.ids.length > 1) {
          setSelectionMode(false);
        }
        setPendingDelete(null);
      }
    } finally {
      setDeleting(false);
    }
  }

  const hasAnyRecords = records.length > 0 || pageRecords.length > 0;

  return (
    <div className="page">
      <header className="page-header">
        <div className="page-header-copy">
          <h1>会议历史</h1>
          <p>按关键词或项目检索转写、话术建议与纪要；所有数据仅保存在本机。</p>
        </div>
      </header>

      <div className="history-toolbar">
        <div className="history-toolbar-left">
          <label className="search-box" style={{ minWidth: 260, flex: "0 1 340px" }}>
            <Search size={15} />
            <input
              placeholder="搜索标题、转写正文或话术建议…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                className="icon-btn"
                style={{ width: 22, height: 22, minWidth: 22 }}
                aria-label="清空搜索"
                onClick={() => setQuery("")}
              >
                <X size={13} />
              </button>
            )}
          </label>

          <select
            className="field-select"
            style={{ width: "auto", minWidth: 168, height: 34 }}
            aria-label="按项目筛选"
            value={projectFilter}
            onChange={(event) => setProjectFilter(event.target.value)}
          >
            <option value={PROJECT_ALL}>全部项目</option>
            <option value={PROJECT_UNASSIGNED}>未归属项目</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>

          {loading && (
            <span
              className="muted-text"
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Loader2 size={13} className="spin" />
              正在加载…
            </span>
          )}
        </div>

        <button
          type="button"
          className={`button ${selectionMode ? "secondary" : "ghost"} sm`}
          onClick={() => {
            setSelectionMode((current) => !current);
            setSelectedIds(new Set());
          }}
          disabled={!hasAnyRecords}
        >
          {selectionMode ? <X size={14} /> : <ListChecks size={14} />}
          <span>{selectionMode ? "退出管理" : "批量管理"}</span>
        </button>
      </div>

      {selectionMode && (
        <div className="history-selection-bar">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <strong>已选 {selectedIds.size} 场</strong>
            <span className="muted-text">
              删除将同时永久清理所选会议的本地录音文件
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              className="button secondary sm"
              onClick={() =>
                setSelectedIds(
                  allVisibleSelected ? new Set() : new Set(selectableIds),
                )
              }
              disabled={selectableIds.length === 0}
            >
              {allVisibleSelected
                ? "取消全选"
                : `全选当前已加载（${selectableIds.length}）`}
            </button>
            <button
              type="button"
              className="button danger sm"
              onClick={() =>
                setPendingDelete({ ids: [...selectedIds] })
              }
              disabled={selectedIds.size === 0}
            >
              <Trash2 size={14} /> 批量删除
            </button>
          </div>
        </div>
      )}

      {displayed.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={ArchiveEmptyIcon}
            title={
              !hasAnyRecords
                ? "还没有会议档案"
                : loading
                  ? "正在检索会议记录…"
                  : "没有匹配的会议记录"
            }
            detail={
              !hasAnyRecords
                ? "结束第一场会议后，转写、话术建议、笔记和录音会自动保存在本机。"
                : nextCursor
                  ? "当前已加载的记录中没有匹配项，可点击下方继续加载更早的会议。"
                  : "尝试更换关键词或切换项目筛选条件。"
            }
            action={
              nextCursor ? (
                <button
                  type="button"
                  className="button secondary sm"
                  onClick={() => void loadMore()}
                  disabled={loading}
                >
                  {loading ? "正在加载…" : "加载更早的会议"}
                </button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="history-list">
          {displayed.map((record) => {
            const stats = meetingStats(record);
            const sceneMeta = getSceneMeta(record.scene);
            const projectName =
              record.projectName ||
              (record.projectId ? projectNameById.get(record.projectId) : null);
            const isLive = record.id === liveMeetingId;
            const isStale = record.status === "active" && !isLive;
            const isInterrupted = record.status === "interrupted" || isStale;
            const selected = selectedIds.has(record.id);

            const diarizeTask = backgroundTasks[`diarize:${record.id}`];
            const minutesTask = backgroundTasks[`minutes:${record.id}`];
            const isDiarizing = diarizeTask?.status === "running";
            const isGeneratingMinutes = minutesTask?.status === "running";

            return (
              <div
                className={`history-item-row ${selected ? "selected" : ""}`}
                key={record.id}
              >
                {selectionMode && (
                  <button
                    type="button"
                    className="custom-check"
                    style={
                      selected
                        ? {
                            background: "var(--accent)",
                            borderColor: "var(--accent)",
                            color: "var(--accent-ink)",
                            flex: "0 0 18px",
                            width: 18,
                            height: 18,
                          }
                        : {
                            flex: "0 0 18px",
                            width: 18,
                            height: 18,
                            opacity: isLive ? 0.4 : 1,
                          }
                    }
                    disabled={isLive}
                    aria-label={
                      selected
                        ? `取消选择 ${record.title}`
                        : `选择 ${record.title}`
                    }
                    aria-pressed={selected}
                    title={isLive ? "进行中的会议不可删除" : undefined}
                    onClick={() => toggleSelection(record.id)}
                  >
                    {selected && <Check size={12} />}
                  </button>
                )}

                <button
                  type="button"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    border: 0,
                    background: "transparent",
                    padding: 0,
                    textAlign: "left",
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                  }}
                  onClick={() =>
                    selectionMode
                      ? toggleSelection(record.id)
                      : onOpen(record.id)
                  }
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <strong
                        className="truncate"
                        style={{
                          fontSize: "var(--text-base)",
                          fontWeight: 600,
                          color: "var(--text-primary)",
                          maxWidth: "100%",
                        }}
                      >
                        {record.title}
                      </strong>
                      <Badge variant="neutral">{sceneMeta.short}</Badge>
                      {projectName && (
                        <Badge variant="accent">{projectName}</Badge>
                      )}
                      {isDiarizing && (
                        <Badge
                          variant="accent"
                          icon={<Loader2 size={11} className="spin" />}
                        >
                          {diarizeTask.message || '会后整理中'}
                        </Badge>
                      )}
                      {isGeneratingMinutes && (
                        <Badge
                          variant="info"
                          icon={<Loader2 size={11} className="spin" />}
                        >
                          生成纪要中
                        </Badge>
                      )}
                    </div>
                    <div
                      className="muted-text"
                      style={{
                        marginTop: 4,
                        fontSize: "var(--text-xs)",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {formatDuration(record)} · {stats.transcript} 段发言 ·{" "}
                      {stats.speakers} 位说话人 · {stats.suggestions} 条建议
                    </div>
                  </div>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      flexShrink: 0,
                    }}
                  >
                    {isLive ? (
                      <Badge variant="danger" dot>
                        进行中
                      </Badge>
                    ) : isInterrupted ? (
                      <Badge variant="warning">异常中断</Badge>
                    ) : (
                      <Badge variant="neutral">已结束</Badge>
                    )}
                    <time
                      className="muted-text mono"
                      style={{ fontSize: "var(--text-xs)" }}
                    >
                      {formatDateTime(record.startedAt)}
                    </time>
                    <ChevronRight
                      size={15}
                      style={{ color: "var(--text-muted)" }}
                    />
                  </div>
                </button>

                {isStale && (
                  <button
                    type="button"
                    className="button secondary xs"
                    onClick={() => void onFinalizeStale(record.id)}
                  >
                    <CircleStop size={13} /> 结束残留
                  </button>
                )}

                {!selectionMode && !isLive && (
                  <button
                    type="button"
                    className="button ghost danger xs"
                    title={`删除「${record.title}」`}
                    aria-label={`删除「${record.title}」`}
                    onClick={() =>
                      setPendingDelete({
                        ids: [record.id],
                        title: record.title,
                      })
                    }
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            );
          })}

          {nextCursor && (
            <div style={{ padding: 10 }}>
              <button
                type="button"
                className="button ghost full sm"
                onClick={() => void loadMore()}
                disabled={loading}
              >
                {loading ? (
                  <>
                    <Loader2 size={14} className="spin" /> 正在加载更多…
                  </>
                ) : (
                  "加载更多会议"
                )}
              </button>
            </div>
          )}
        </div>
      )}

      <ConfirmModal
        open={Boolean(pendingDelete)}
        variant="danger"
        busy={deleting}
        title={
          pendingDelete && pendingDelete.ids.length > 1
            ? `删除所选的 ${pendingDelete.ids.length} 场会议？`
            : "永久删除这场会议？"
        }
        description={
          pendingDelete && pendingDelete.ids.length > 1
            ? `将永久删除已选中的 ${pendingDelete.ids.length} 场会议档案及其对应的本地录音文件。`
            : `将永久删除「${pendingDelete?.title || "该会议"}」的转写、话术建议、纪要与本地录音文件。`
        }
        detail="删除后无法恢复；知识库中的原始参考文档不会被删除。"
        confirmLabel="确认删除"
        onCancel={() => {
          if (!deleting) setPendingDelete(null);
        }}
        onConfirm={confirmPendingDelete}
      />
    </div>
  );
}
