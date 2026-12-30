import {
  AlertTriangle,
  BookOpen,
  Check,
  FileText,
  FolderKanban,
  Headphones,
  Loader2,
  MessageSquareText,
  Mic2,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Volume2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  ASR_LANG_OPTIONS,
  RESPONSE_TONE_LIST,
  RESPONSE_TONE_META,
  SCENE_LIST,
} from "../constants";
import { Badge, DeviceLevelBars } from "../components";
import type {
  InputDevice,
  KnowledgeDocument,
  LocalAsrModelStatus,
  MeetingScene,
  Project,
  ResponseTone,
  SceneRecommendation,
  ServiceStatus,
} from "../types";
import type { SettingsTabId } from "./HomeScreen";

export interface PrepareMeetingDraft {
  title: string;
  meetingMode: "in_person" | "online";
  scene: MeetingScene;
  asrLang: "zh" | "en" | "zh_en";
  responseTone: ResponseTone;
  customTonePrompt: string;
}

export interface PrepareScreenProps {
  draft: PrepareMeetingDraft;
  onDraftChange: (patch: Partial<PrepareMeetingDraft>) => void;
  onSelectScene: (scene: MeetingScene) => void;
  /** Global defaults used purely to indicate per-meeting overrides (never mutated here). */
  globalDefaults: {
    asrLang: "zh" | "en" | "zh_en";
    responseTone: ResponseTone;
    customTonePrompt: string;
  };
  hasLastConfig: boolean;
  onReuseLastConfig: () => void;

  serviceStatus: ServiceStatus | null;
  localAsrModels?: LocalAsrModelStatus[];
  devices: InputDevice[];
  selectedDevice?: number;
  selectedDeviceName?: string;
  deviceError: string;
  deviceTestStatus: "idle" | "testing" | "success" | "error";
  onSelectDevice: (deviceIndex: number, deviceName: string) => void;
  onRefreshDevices: () => void;
  onTestDevice: () => void;

  sceneRecommendation: SceneRecommendation | null;
  projects: Project[];
  meetingProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  documents: KnowledgeDocument[];
  selectedDocIds: string[];
  projectDocumentsLoading: boolean;
  onToggleDoc: (id: string) => void;
  onSelectAllDocs: () => void;
  onClearDocs: () => void;

  /** Subtle background readiness indicator; surface warning banner ONLY when standbyError is non-empty. */
  standbyState: "idle" | "preparing" | "ready" | "error";
  standbyError?: string | null;
  standbyFatal?: boolean;
  onRetryStandby?: () => void;

  onStart: () => void;
  onOpenSettings: (tab: SettingsTabId) => void;
  onManageKnowledge: () => void;
  onManageProjects: () => void;
}

export function PrepareScreen({
  draft,
  onDraftChange,
  onSelectScene,
  globalDefaults,
  hasLastConfig,
  onReuseLastConfig,
  serviceStatus,
  localAsrModels,
  devices,
  selectedDevice,
  selectedDeviceName,
  deviceError,
  deviceTestStatus,
  onSelectDevice,
  onRefreshDevices,
  onTestDevice,
  sceneRecommendation,
  projects,
  meetingProjectId,
  onSelectProject,
  documents,
  selectedDocIds,
  projectDocumentsLoading,
  onToggleDoc,
  onSelectAllDocs,
  onClearDocs,
  standbyState,
  standbyError,
  standbyFatal = false,
  onRetryStandby,
  onStart,
  onOpenSettings,
  onManageKnowledge,
  onManageProjects,
}: PrepareScreenProps) {
  const [docQuery, setDocQuery] = useState("");

  useEffect(() => {
    if (devices.length === 0) {
      onRefreshDevices();
    }
    // Only auto-fetch on initial empty list mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Match microphone by saved name first, then saved index, then system default.
  const matchedDevice = useMemo(() => {
    if (selectedDeviceName) {
      const byName = devices.find((device) => device.name === selectedDeviceName);
      if (byName) return byName;
    }
    if (selectedDevice !== undefined) {
      const byIndex = devices.find((device) => device.index === selectedDevice);
      if (byIndex) return byIndex;
    }
    return devices.find((device) => device.isDefault) ?? devices[0] ?? null;
  }, [devices, selectedDevice, selectedDeviceName]);

  const filteredDocuments = useMemo(() => {
    const q = docQuery.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter((doc) => doc.name.toLowerCase().includes(q));
  }, [documents, docQuery]);

  const availableValidDocsCount = useMemo(
    () => documents.filter((doc) => doc.exists).length,
    [documents],
  );

  const localModelInstalled = Boolean(
    localAsrModels?.some((model) => model.installed),
  );
  const asrReady =
    !serviceStatus ||
    serviceStatus.asr.ok ||
    (serviceStatus.asr.provider === "local" && localModelInstalled);
  const llmReady = !serviceStatus || serviceStatus.llm.ok;
  const supportsLang =
    serviceStatus?.asr.supportsLang !== false &&
    serviceStatus?.asr.provider !== "local";

  const hasPerMeetingOverride =
    (supportsLang && draft.asrLang !== globalDefaults.asrLang) ||
    draft.responseTone !== globalDefaults.responseTone ||
    (draft.responseTone === "custom" &&
      draft.customTonePrompt.trim() !== globalDefaults.customTonePrompt.trim());

  const blocker: { reason: string; settingsTab?: SettingsTabId } | null =
    !asrReady
      ? {
          reason: "语音转写服务尚未配置或本地模型未安装，请先在设置中完成配置。",
          settingsTab: "asr",
        }
      : !llmReady
        ? {
            reason: "对话模型尚未配置，无法生成实时话术建议，请先在设置中配置。",
            settingsTab: "llm",
          }
        : standbyFatal
          ? {
              reason: standbyError || "会议服务初始化失败，请重试或检查设置。",
              settingsTab: "asr",
            }
          : projectDocumentsLoading
            ? { reason: "正在加载项目资料，加载完成后即可开始会议。" }
            : devices.length === 0 || !matchedDevice
              ? {
                  reason: "未检测到可用的麦克风设备，请接入设备后点击重新检测。",
                }
              : deviceTestStatus === "testing"
                ? { reason: "麦克风测试进行中，请稍候测试完成。" }
                : !draft.title.trim()
                  ? { reason: "请填写本场会议标题。" }
                  : null;

  const canStart = blocker === null;
  const selectedToneMeta =
    RESPONSE_TONE_META[draft.responseTone] ?? RESPONSE_TONE_META.direct;

  return (
    <div className="page">
      <header className="page-header">
        <div className="page-header-copy">
          <h1>会前准备</h1>
          <p>确认收音方式、会议场景与参考资料，开始后仍可随时调整说话人。</p>
        </div>
        <div className="page-heading-actions">
          {hasLastConfig && (
            <button
              type="button"
              className="button secondary sm"
              onClick={onReuseLastConfig}
              title="按上一场会议的场景、项目和方式快速填充（默认保持空白开场）"
            >
              <RotateCcw size={14} /> 复用上次配置
            </button>
          )}
        </div>
      </header>

      <div className="prepare-grid">
        {/* Left Column: Meeting Info + Project & Reference Docs */}
        <div className="prepare-col">
          <section className="prepare-card">
            <div className="prepare-card-title">
              <div>
                <MessageSquareText size={16} />
                <strong>会议信息与场景</strong>
              </div>
              <Badge variant="neutral">
                {draft.meetingMode === "online" ? "双轨线上" : "单麦线下"}
              </Badge>
            </div>

            <label className="field">
              <span>会议标题</span>
              <input
                className="field-input"
                value={draft.title}
                maxLength={80}
                placeholder="例如：智造云 ERP 二期需求澄清会"
                onChange={(event) => onDraftChange({ title: event.target.value })}
              />
            </label>

            <div className="field">
              <span className="field-label">会议方式</span>
              <div className="meeting-mode-picker" role="radiogroup" aria-label="会议方式">
                <button
                  type="button"
                  role="radio"
                  aria-checked={draft.meetingMode === "in_person"}
                  className={draft.meetingMode === "in_person" ? "active" : ""}
                  onClick={() => onDraftChange({ meetingMode: "in_person" })}
                >
                  <Mic2 size={17} style={{ flex: "0 0 auto", marginTop: 2 }} />
                  <span>
                    <strong>线下会议</strong>
                    <small>单路麦克风采集，结合本地声纹区分「我」与对方</small>
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={draft.meetingMode === "online"}
                  className={draft.meetingMode === "online" ? "active" : ""}
                  onClick={() => onDraftChange({ meetingMode: "online" })}
                >
                  <Headphones size={17} style={{ flex: "0 0 auto", marginTop: 2 }} />
                  <span>
                    <strong>线上会议</strong>
                    <small>麦克风固定为「我」，系统播放声音自动作为对方</small>
                  </span>
                </button>
              </div>
              {draft.meetingMode === "online" && (
                <div className="inline-notice info" style={{ marginTop: 4 }}>
                  <Headphones size={14} />
                  <span>
                    自动捕获系统默认播放设备。建议佩戴耳机防止回声串麦；双路独立转写约消耗双倍云转写时长。
                  </span>
                </div>
              )}
            </div>

            <div className="field">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <span className="field-label">会议场景</span>
                {sceneRecommendation && (
                  <Badge variant="accent" icon={<Sparkles size={11} />}>
                    推荐：{sceneRecommendation.label} · {sceneRecommendation.reason}
                  </Badge>
                )}
              </div>
              <div className="scene-picker" role="radiogroup" aria-label="会议场景">
                {SCENE_LIST.map((sceneItem) => {
                  const active = draft.scene === sceneItem.id;
                  return (
                    <button
                      key={sceneItem.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={active ? "active" : ""}
                      onClick={() => onSelectScene(sceneItem.id)}
                    >
                      <strong>{sceneItem.label}</strong>
                      <small>{sceneItem.description}</small>
                      {sceneRecommendation?.scene === sceneItem.id && (
                        <em>建议采用</em>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="prepare-card">
            <div className="prepare-card-title">
              <div>
                <FolderKanban size={16} />
                <strong>所属项目与参考文档</strong>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  className="text-button"
                  onClick={onManageProjects}
                >
                  管理项目
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={onManageKnowledge}
                >
                  <BookOpen size={13} /> 知识库
                </button>
              </div>
            </div>

            <label className="field">
              <span>所属项目（决定合并哪组项目专有名词与可选资料）</span>
              <select
                className="field-select"
                value={meetingProjectId ?? ""}
                onChange={(event) =>
                  onSelectProject(event.target.value ? event.target.value : null)
                }
              >
                <option value="">不归属项目（从全部知识库任选资料）</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}（{project.documentCount} 份文档）
                  </option>
                ))}
              </select>
            </label>

            <div className="field">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <span className="field-label">
                  本场参考文档
                  <span className="count-pill">
                    {selectedDocIds.length}/{availableValidDocsCount}
                  </span>
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    className="button ghost xs"
                    onClick={onSelectAllDocs}
                    disabled={
                      projectDocumentsLoading || availableValidDocsCount === 0
                    }
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    className="button ghost xs"
                    onClick={onClearDocs}
                    disabled={
                      projectDocumentsLoading || selectedDocIds.length === 0
                    }
                  >
                    清空
                  </button>
                </div>
              </div>

              {documents.length > 0 && (
                <label className="search-box" style={{ width: "100%" }}>
                  <Search size={14} />
                  <input
                    value={docQuery}
                    placeholder="搜索文档..."
                    onChange={(event) => setDocQuery(event.target.value)}
                  />
                </label>
              )}

              {projectDocumentsLoading ? (
                <div className="inline-notice info">
                  <Loader2 size={14} className="spin" />
                  <span>正在加载该项目的可用文档…</span>
                </div>
              ) : documents.length === 0 ? (
                <div className="inline-notice info">
                  <BookOpen size={14} />
                  <span>
                    {meetingProjectId
                      ? "该项目暂未关联文档。可直接开会，或前往项目页添加参考资料。"
                      : "知识库为空。不选文档时 AI 仍会结合对话上下文提供经验建议。"}
                  </span>
                </div>
              ) : filteredDocuments.length === 0 ? (
                <p className="field-hint">
                  没有匹配「{docQuery.trim()}」的文档。
                </p>
              ) : (
                <div className="doc-checklist">
                  {filteredDocuments.map((doc) => {
                    const checked = doc.exists && selectedDocIds.includes(doc.id);
                    return (
                      <label
                        className={`document-check ${doc.exists ? "" : "missing"}`}
                        key={doc.id}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!doc.exists}
                          onChange={() => onToggleDoc(doc.id)}
                        />
                        <span className="custom-check" aria-hidden="true">
                          <Check size={12} />
                        </span>
                        <FileText
                          size={15}
                          style={{ color: "var(--text-muted)" }}
                        />
                        <span style={{ minWidth: 0 }}>
                          <span
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              minWidth: 0,
                            }}
                          >
                            <strong>{doc.name}</strong>
                            {!doc.exists && (
                              <Badge variant="warning">原文件已失效</Badge>
                            )}
                          </span>
                          <small>
                            {doc.exists
                              ? meetingProjectId
                                ? "项目文档 · 本地关键词检索"
                                : "知识库 · 本地关键词检索"
                              : "源文件已被移动或删除，无法参与本场检索"}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Right Column: Sticky Launch Card */}
        <div className="prepare-col">
          <aside className="prepare-launch-card">
            <div className="prepare-card-title">
              <div>
                <Mic2 size={16} />
                <strong>
                  {draft.meetingMode === "online" ? "我的麦克风" : "收音设备"}
                </strong>
              </div>
              <span
                className={`standby-indicator ${
                  standbyState === "ready"
                    ? "ready"
                    : standbyState === "error"
                      ? "error"
                      : ""
                }`}
                title={
                  standbyState === "ready"
                    ? "后台服务已待命，点击开始即可快速开录"
                    : standbyState === "error"
                      ? standbyError || "后台服务待命异常"
                      : "进入会议时自动启动"
                }
              >
                <span
                  className="badge-dot"
                  style={{
                    background:
                      standbyState === "ready"
                        ? "var(--status-success)"
                        : standbyState === "error"
                          ? "var(--status-danger)"
                          : "var(--text-faint)",
                  }}
                />
                <span>
                  {standbyState === "ready"
                    ? "就绪"
                    : standbyState === "preparing"
                      ? "准备中"
                      : standbyState === "error"
                        ? "异常"
                        : "待命"}
                </span>
              </span>
            </div>

            {standbyError && (
              <div className="inline-error" role="alert">
                <AlertTriangle size={15} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>{standbyError}</div>
                  {onRetryStandby && (
                    <button
                      type="button"
                      className="text-button"
                      style={{ marginTop: 4, paddingLeft: 0 }}
                      onClick={onRetryStandby}
                    >
                      <RefreshCw size={12} /> 重试初始化
                    </button>
                  )}
                </div>
              </div>
            )}

            <label className="field">
              <span>输入麦克风</span>
              <select
                className="field-select"
                value={matchedDevice ? String(matchedDevice.index) : ""}
                onChange={(event) => {
                  const idx = Number(event.target.value);
                  const chosen = devices.find((d) => d.index === idx);
                  if (chosen) {
                    onSelectDevice(chosen.index, chosen.name);
                  }
                }}
              >
                {devices.length === 0 && (
                  <option value="" disabled>
                    未检测到麦克风设备
                  </option>
                )}
                {devices.map((device) => (
                  <option key={device.index} value={device.index}>
                    {device.name}
                    {device.isDefault ? "（默认）" : ""}
                  </option>
                ))}
              </select>
            </label>

            <div className="device-check-row">
              <DeviceLevelBars />
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  className="button secondary sm"
                  onClick={onTestDevice}
                  disabled={
                    deviceTestStatus === "testing" || !matchedDevice
                  }
                >
                  {deviceTestStatus === "testing" ? (
                    <Loader2 size={13} className="spin" />
                  ) : (
                    <Volume2 size={13} />
                  )}
                  <span>
                    {deviceTestStatus === "testing" ? "测试中…" : "测试"}
                  </span>
                </button>
                <button
                  type="button"
                  className="button ghost sm"
                  onClick={onRefreshDevices}
                  title="重新检测本机麦克风"
                >
                  <RefreshCw size={13} /> 刷新
                </button>
              </div>
            </div>

            {deviceTestStatus !== "idle" && (
              <p
                className={
                  deviceTestStatus === "error"
                    ? "danger-text"
                    : deviceTestStatus === "success"
                      ? "ok-text"
                      : "muted-text"
                }
                style={{ margin: 0 }}
              >
                {deviceTestStatus === "testing" &&
                  "请对着麦克风说几句话，观察上方音量条…"}
                {deviceTestStatus === "success" && "麦克风测试正常，可清晰拾音。"}
                {deviceTestStatus === "error" &&
                  "麦克风测试失败，请尝试切换输入设备或检查系统权限。"}
              </p>
            )}

            {deviceError && <div className="inline-error">{deviceError}</div>}

            <details className="advanced-drawer">
              <summary>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                  <SlidersHorizontal size={14} />
                  <span>本场覆盖设置</span>
                  {hasPerMeetingOverride && (
                    <Badge variant="accent">已覆盖</Badge>
                  )}
                </span>
              </summary>
              <div className="advanced-drawer-body">
                <p className="field-hint">
                  仅对本场生效，不修改全局默认设置。
                </p>

                {supportsLang && (
                  <label className="field">
                    <span>本场识别语种</span>
                    <select
                      className="field-select"
                      value={draft.asrLang}
                      onChange={(event) =>
                        onDraftChange({
                          asrLang: event.target.value as "zh" | "en" | "zh_en",
                        })
                      }
                    >
                      {ASR_LANG_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <div className="field">
                  <span className="field-label">本场应答风格</span>
                  <div className="tone-pill-grid" role="radiogroup" aria-label="本场应答风格">
                    {RESPONSE_TONE_LIST.map((tone) => (
                      <button
                        key={tone.id}
                        type="button"
                        role="radio"
                        aria-checked={draft.responseTone === tone.id}
                        className={`tone-pill ${
                          draft.responseTone === tone.id ? "active" : ""
                        }`}
                        onClick={() => onDraftChange({ responseTone: tone.id })}
                      >
                        {tone.short}
                      </button>
                    ))}
                  </div>
                  <p className="tone-description">
                    {selectedToneMeta.description}
                  </p>
                  {draft.responseTone === "custom" && (
                    <textarea
                      className="field-textarea"
                      rows={3}
                      placeholder="填写仅对本场生效的风格指令（如：我是技术负责人，回答简洁直接，重点关注接口与排期风险）"
                      value={draft.customTonePrompt}
                      onChange={(event) =>
                        onDraftChange({ customTonePrompt: event.target.value })
                      }
                    />
                  )}
                </div>
              </div>
            </details>

            <div className="inline-notice info">
              <ShieldAlert size={14} />
              <span>请确保已告知参会方会议会被录音，所有记录仅存本机。</span>
            </div>

            {blocker && (
              <div
                className={
                  blocker.settingsTab ? "inline-notice warning" : "inline-notice info"
                }
                role="status"
              >
                <AlertTriangle size={14} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>{blocker.reason}</div>
                  {blocker.settingsTab && (
                    <button
                      type="button"
                      className="button secondary xs"
                      style={{ marginTop: 6 }}
                      onClick={() => onOpenSettings(blocker.settingsTab!)}
                    >
                      <Settings size={12} /> 前往设置完成配置
                    </button>
                  )}
                </div>
              </div>
            )}

            <button
              type="button"
              className="button primary large full"
              onClick={onStart}
              disabled={!canStart}
              title={blocker?.reason || "点击正式开始录音与转写"}
            >
              <Mic2 size={17} /> 开始会议
            </button>
          </aside>
        </div>
      </div>
    </div>
  );
}
