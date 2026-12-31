import {
  Archive,
  Check,
  ChevronRight,
  Clock3,
  FolderKanban,
  Headphones,
  Info,
  Mic2,
  Radio,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import {
  formatDateParts,
  formatDateTime,
  formatDuration,
  getAsrProviderMeta,
  getLlmProviderMeta,
  getSceneMeta,
  meetingStats,
} from "../constants";
import { Badge, EmptyState } from "../components";
import type {
  InputDevice,
  LocalAsrModelStatus,
  MeetingRecord,
  ServiceStatus,
} from "../types";

export type SettingsTabId = "asr" | "post" | "audio" | "llm" | "tips" | "data";

const ArchiveEmptyIcon = ({ size }: { size?: number }) => (
  <Archive size={size} />
);

export interface HomeScreenProps {
  records: MeetingRecord[];
  serviceStatus: ServiceStatus | null;
  serviceStatusLoading?: boolean;
  devices: InputDevice[];
  localAsrModels?: LocalAsrModelStatus[];
  migrationNotices: string[];
  meetingInProgress: boolean;
  activeMeetingTitle?: string;
  activeMeetingId?: string | null;
  onDismissMigrationNotices: () => void;
  onPrepare: () => void;
  onQuickStart: (mode: "in_person" | "online") => void;
  onReturnToMeeting: () => void;
  onOpenRecord: (id: string) => void;
  onViewAllHistory: () => void;
  onOpenSettings: (tab: SettingsTabId) => void;
  onOpenKnowledge?: () => void;
}

export function HomeScreen({
  records,
  serviceStatus,
  serviceStatusLoading = false,
  devices,
  localAsrModels,
  migrationNotices,
  meetingInProgress,
  activeMeetingTitle,
  activeMeetingId,
  onDismissMigrationNotices,
  onPrepare,
  onQuickStart,
  onReturnToMeeting,
  onOpenRecord,
  onViewAllHistory,
  onOpenSettings,
  onOpenKnowledge,
}: HomeScreenProps) {
  const localModelInstalled = Boolean(
    localAsrModels?.some((model) => model.installed),
  );
  const asrReady = Boolean(
    serviceStatus &&
      (serviceStatus.asr.ok ||
        (serviceStatus.asr.provider === "local" && localModelInstalled)),
  );
  const llmReady = Boolean(serviceStatus?.llm.ok);
  const micReady = devices.length > 0;
  const checkingStatus = serviceStatusLoading && !serviceStatus;
  const needsOnboarding = Boolean(serviceStatus && (!asrReady || !llmReady));

  const asrLabel = serviceStatus
    ? getAsrProviderMeta(serviceStatus.asr.provider).shortLabel
    : "";
  const llmLabel = serviceStatus
    ? getLlmProviderMeta(serviceStatus.llm.provider).shortLabel
    : "";

  const recentRecords = records.slice(0, 6);

  return (
    <div className="page home-page">
      <header className="page-header">
        <div className="page-header-copy">
          <h1>会议工作台</h1>
          <p>实时转写、说话人区分、资料检索建议与本地复盘档案。</p>
        </div>
        <div className="page-heading-actions">
          {meetingInProgress ? (
            <button
              type="button"
              className="button primary large"
              onClick={onReturnToMeeting}
            >
              <Radio size={17} /> 返回进行中的会议
            </button>
          ) : (
            <button
              type="button"
              className="button primary large"
              onClick={onPrepare}
            >
              <Mic2 size={17} /> 新建会议
            </button>
          )}
        </div>
      </header>

      {migrationNotices.length > 0 && (
        <section className="migration-banner" role="status">
          <div style={{ display: "flex", gap: 10, minWidth: 0, flex: 1 }}>
            <Info size={16} style={{ flex: "0 0 auto", marginTop: 2 }} />
            <div style={{ minWidth: 0 }}>
              <strong>配置已自动迁移至新版本</strong>
              <ul>
                {migrationNotices.map((notice, index) => (
                  <li key={`${index}-${notice}`}>{notice}</li>
                ))}
              </ul>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭迁移提示"
            title="知道了，不再提示"
            onClick={onDismissMigrationNotices}
          >
            <X size={15} />
          </button>
        </section>
      )}

      <section className="readiness-strip" aria-label="服务与设备就绪状态">
        <div className="readiness-title">
          <Radio size={17} />
          <div>
            <strong>服务与收音状态</strong>
            <span>
              {checkingStatus
                ? "正在检测本地语音转写、对话模型与麦克风…"
                : asrReady && llmReady && micReady
                  ? "所有核心服务已就绪，点击各项可调整设置"
                  : "点击未就绪项直接前往设置页完成配置"}
            </span>
          </div>
        </div>
        <div className="readiness-pills">
          <button
            type="button"
            className={`status-pill ${
              checkingStatus ? "" : asrReady ? "ok" : "pending"
            }`}
            onClick={() => onOpenSettings("asr")}
            title="点击前往「设置 → 实时转写」"
          >
            {asrReady ? <Check size={13} /> : <Clock3 size={13} />}
            <span>
              语音转写
              {!checkingStatus &&
                (asrReady ? ` · ${asrLabel || "已就绪"}` : " · 待配置")}
            </span>
          </button>

          <button
            type="button"
            className={`status-pill ${
              checkingStatus ? "" : llmReady ? "ok" : "pending"
            }`}
            onClick={() => onOpenSettings("llm")}
            title="点击前往「设置 → 对话模型」"
          >
            {llmReady ? <Check size={13} /> : <Clock3 size={13} />}
            <span>
              对话模型
              {!checkingStatus &&
                (llmReady
                  ? ` · ${serviceStatus?.llm.model || llmLabel || "已就绪"}`
                  : " · 待配置")}
            </span>
          </button>

          <button
            type="button"
            className={`status-pill ${micReady ? "ok" : "pending"}`}
            onClick={() => onOpenSettings("audio")}
            title="点击前往「设置 → 麦克风」检查麦克风"
          >
            {micReady ? <Check size={13} /> : <Clock3 size={13} />}
            <span>
              麦克风 · {micReady ? `${devices.length} 台可用` : "未检测到"}
            </span>
          </button>
        </div>
      </section>

      {needsOnboarding && (
        <section
          className="card"
          style={{
            marginBottom: 20,
            padding: "14px 18px",
            borderColor: "var(--status-warning-border)",
            background: "var(--status-warning-bg)",
          }}
          aria-label="首次配置清单"
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
              marginBottom: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Sparkles size={16} style={{ color: "var(--status-warning)" }} />
              <strong style={{ fontSize: "var(--text-base)" }}>
                首次配置清单
              </strong>
              <span className="muted-text">
                完成语音转写与对话模型配置后即可开始第一场会议
              </span>
            </div>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <button
              type="button"
              className={`button sm ${asrReady ? "secondary" : "primary"}`}
              onClick={() => onOpenSettings("asr")}
            >
              {asrReady ? <Check size={13} /> : <Settings size={13} />}
              <span>1. {asrReady ? "语音转写已就绪" : "配置语音转写"}</span>
            </button>
            <button
              type="button"
              className={`button sm ${llmReady ? "secondary" : "primary"}`}
              onClick={() => onOpenSettings("llm")}
            >
              {llmReady ? <Check size={13} /> : <Settings size={13} />}
              <span>2. {llmReady ? "对话模型已就绪" : "配置对话模型"}</span>
            </button>
            <button
              type="button"
              className="button sm secondary"
              onClick={() => onOpenSettings("audio")}
            >
              {micReady ? <Check size={13} /> : <Mic2 size={13} />}
              <span>
                3. {micReady ? "麦克风已识别" : "检测本机麦克风"}
              </span>
            </button>
          </div>
        </section>
      )}

      <div className="home-grid">
        <section className="recent-panel">
          <div className="section-heading">
            <div>
              <h2>最近会议</h2>
              <p>所有记录与录音仅保存在本机</p>
            </div>
            <button
              type="button"
              className="text-button"
              onClick={onViewAllHistory}
            >
              查看全部 <ChevronRight size={15} />
            </button>
          </div>

          {recentRecords.length === 0 ? (
            <EmptyState
              icon={ArchiveEmptyIcon}
              title="还没有会议记录"
              detail="完成第一场会议后，转写、话术建议和纪要会保存在这里。"
              action={
                <button
                  type="button"
                  className="button secondary sm"
                  onClick={meetingInProgress ? onReturnToMeeting : onPrepare}
                >
                  {meetingInProgress ? "返回进行中的会议" : "开始第一场会议"}
                </button>
              }
            />
          ) : (
            <div>
              {recentRecords.map((record, index) => {
                const stats = meetingStats(record);
                const dateParts = formatDateParts(record.startedAt);
                const sceneMeta = getSceneMeta(record.scene);
                const isLive = record.id === activeMeetingId && meetingInProgress;
                const isInterrupted =
                  record.status === "interrupted" ||
                  (record.status === "active" && !isLive);

                return (
                  <button
                    type="button"
                    className="meeting-row"
                    key={record.id}
                    onClick={() =>
                      isLive ? onReturnToMeeting() : onOpenRecord(record.id)
                    }
                  >
                    <span
                      className={`meeting-date ${index === 0 ? "" : "quiet"}`}
                    >
                      <strong>{dateParts.day}</strong>
                      <small>{dateParts.month}</small>
                    </span>
                    <span className="meeting-row-main">
                      <strong>{record.title}</strong>
                      <small>
                        {sceneMeta.short}
                        {record.projectName ? ` · ${record.projectName}` : ""}
                        {" · "}
                        {formatDuration(record)} · {stats.speakers} 位说话人 ·{" "}
                        {stats.suggestions} 条建议
                      </small>
                    </span>
                    <span className="meeting-row-tail">
                      {isLive && (
                        <Badge variant="danger" dot>
                          进行中
                        </Badge>
                      )}
                      {isInterrupted && (
                        <Badge variant="warning">异常中断</Badge>
                      )}
                      <span>{formatDateTime(record.startedAt)}</span>
                      <ChevronRight size={15} />
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <aside className="quick-start-panel">
          <div className="section-heading">
            <div>
              <h2>{meetingInProgress ? "会议进行中" : "快速开始"}</h2>
              <p>
                {meetingInProgress
                  ? "当前已有正在录制的会议，请先返回或结束当前会议"
                  : "选择收音方式，立即进入会前准备"}
              </p>
            </div>
          </div>

          <div className="quick-start-list">
            {meetingInProgress ? (
              <>
                <div className="inline-notice info">
                  <Radio size={15} />
                  <span>
                    正在进行：
                    <strong>{activeMeetingTitle || "未命名会议"}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  className="button primary full"
                  onClick={onReturnToMeeting}
                >
                  <Radio size={16} /> 返回进行中的会议
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="quick-start-option"
                  onClick={() => onQuickStart("in_person")}
                >
                  <Mic2 size={18} />
                  <span>
                    <strong>线下会议</strong>
                    <small>单路麦克风采集，自动识别「我」与其他说话人。</small>
                  </span>
                  <ChevronRight size={15} />
                </button>

                <button
                  type="button"
                  className="quick-start-option"
                  onClick={() => onQuickStart("online")}
                >
                  <Headphones size={18} />
                  <span>
                    <strong>线上会议</strong>
                    <small>麦克风与系统声音双轨独立采集，适合腾讯会议/钉钉。</small>
                  </span>
                  <ChevronRight size={15} />
                </button>

                <button
                  type="button"
                  className="button secondary full"
                  onClick={onPrepare}
                >
                  自定义会前准备
                </button>
              </>
            )}
          </div>

          <div
            style={{
              marginTop: 16,
              paddingTop: 14,
              borderTop: "1px solid var(--border-subtle)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            {onOpenKnowledge && (
              <button
                type="button"
                className="text-button"
                onClick={onOpenKnowledge}
              >
                <FolderKanban size={14} /> 知识与项目
              </button>
            )}
            <button
              type="button"
              className="text-button"
              onClick={() => onOpenSettings("tips")}
            >
              <Settings size={14} /> 我的偏好
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
