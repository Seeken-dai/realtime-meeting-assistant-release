import {
  AlertTriangle,
  AudioLines,
  FileText,
  Bot,
  Check,
  ChevronDown,
  Copy,
  Database,
  Download,
  ExternalLink,
  FolderOpen,
  Gauge,
  HardDrive,
  Loader2,
  Lock,
  Mic2,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  UserRound,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  ConfirmModal,
  DeviceLevelBars,
} from "../components";
import type { ToastSeverity } from "../components";
import {
  ALIYUN_ASR_MODELS,
  ASR_LANG_OPTIONS,
  ASR_PROVIDERS,
  ASR_PROVIDER_LIST,
  CUSTOM_LLM_PRESETS,
  DEFAULT_FLOATING_PREFS,
  LLM_PROVIDER_LIST,
  LOCAL_ASR_DEFAULT_MODEL,
  DEFAULT_PERSISTED_STATE,
  POST_MEETING_ASR_MODELS,
  USER_ROLES,
  RESPONSE_TONE_LIST,
  formatBytes,
  getAsrHotwordSupport,
  getAsrProviderMeta,
  getLlmProviderMeta,
} from "../constants";
import type { CredentialFieldMeta } from "../constants";
import { clearNotesDrafts, meetingNotes } from "../meeting-notes";
import { meetingModels } from "../meetingModels";
import type {
  AppVersionInfo,
  AsrProviderId,
  AsrTestResult,
  BenchResult,
  DataInfo,
  DesktopBridge,
  InputDevice,
  LlmProviderId,
  LlmTestResult,
  LocalAsrModelStatus,
  PersistedState,
  ProbeResult,
  SecretsStatus,
  ServiceStatus,
} from "../types";

export type SettingsTab = import("./HomeScreen").SettingsTabId;

export interface VoiceprintEnrollState {
  active: boolean;
  status?: "starting" | "recording" | "completed" | "error";
  prompt?: string;
  elapsed: number;
  total: number;
  level: number;
  warning?: string | null;
  message?: string;
}

export interface SettingsScreenProps {
  initialTab?: SettingsTab;
  persisted: PersistedState;
  devices: InputDevice[];
  deviceError?: string;
  deviceTestStatus: "idle" | "testing" | "success" | "error";
  voiceprintEnrollState: VoiceprintEnrollState;
  /** Optional demo defaults when running in browser preview without Electron bridge. */
  demoServiceStatus?: ServiceStatus | null;
  demoLocalAsrModels?: LocalAsrModelStatus[];
  demoVoiceprintStatus?: Awaited<
    ReturnType<DesktopBridge["voiceprintStatus"]>
  > | null;
  onChange: React.Dispatch<React.SetStateAction<PersistedState>>;
  onSelectDevice: (deviceIndex: number, deviceName?: string) => void;
  onRefreshDevices: () => Promise<void> | void;
  onTestDevice: () => Promise<void> | void;
  onCancelVoiceprintEnroll: () => Promise<void> | void;
  onServiceStatusUpdated?: (status: ServiceStatus) => void;
  onLocalModelsUpdated?: (models: LocalAsrModelStatus[]) => void;
  onDataCleared: () => Promise<void> | void;
  onNotify: (message: string, severity?: ToastSeverity) => void;
}

interface PendingConfirm {
  title: string;
  description: string;
  detail?: string;
  confirmLabel: string;
  variant: "danger" | "warning" | "primary";
  action: () => Promise<void>;
}

const DEFAULT_ENROLL_PROMPT =
  "请用平时开会的自然语速连续朗读：“大家好，今天我们主要对齐一下这个季度的核心项目排期、接口边界和验收标准。请各位同步一下各自负责模块的当前进度与潜在风险，确认无误后我们按计划推进。”";

function resolveEffectiveAsrModel(persisted: PersistedState): string | undefined {
  if (persisted.asrProvider === "local") {
    return persisted.localAsrModel || LOCAL_ASR_DEFAULT_MODEL;
  }
  if (!persisted.asrProvider || persisted.asrProvider === "aliyun") {
    return persisted.asrModel || "paraformer-realtime-v2";
  }
  return undefined;
}

function mirrorHostLabel(mirrorUrl?: string | null): string | null {
  if (!mirrorUrl) return null;
  try {
    return new URL(mirrorUrl).host;
  } catch {
    return mirrorUrl;
  }
}

export function SettingsScreen({
  initialTab = "tips",
  persisted,
  devices,
  deviceError,
  deviceTestStatus,
  voiceprintEnrollState,
  demoServiceStatus = null,
  demoLocalAsrModels = [],
  demoVoiceprintStatus = null,
  onChange,
  onSelectDevice,
  onRefreshDevices,
  onTestDevice,
  onCancelVoiceprintEnroll,
  onServiceStatusUpdated,
  onLocalModelsUpdated,
  onDataCleared,
  onNotify,
}: SettingsScreenProps) {
  const bridge = window.meetingCopilot;

  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Service & credential state
  const [status, setStatus] = useState<ServiceStatus | null>(
    bridge ? null : demoServiceStatus,
  );
  const [secrets, setSecrets] = useState<SecretsStatus | null>(null);
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [savingSecrets, setSavingSecrets] = useState(false);

  // Accordion open states (auto-expand when unconfigured unless user manually toggled)
  const [asrCredOpen, setAsrCredOpen] = useState(false);
  const [userToggledAsrCred, setUserToggledAsrCred] = useState(false);
  const [postAsrCredOpen, setPostAsrCredOpen] = useState(false);
  const [llmCredOpen, setLlmCredOpen] = useState(false);
  const [userToggledLlmCred, setUserToggledLlmCred] = useState(false);

  // ASR & Local ONNX state
  const [asrTesting, setAsrTesting] = useState(false);
  const [asrTest, setAsrTest] = useState<AsrTestResult | null>(null);
  const [localModels, setLocalModels] = useState<LocalAsrModelStatus[]>(
    bridge ? [] : demoLocalAsrModels,
  );
  const [localModelsError, setLocalModelsError] = useState(false);
  const [localActionBusy, setLocalActionBusy] = useState<Record<string, boolean>>({});

  // Voiceprint state
  const [vpStatus, setVpStatus] = useState<Awaited<
    ReturnType<DesktopBridge["voiceprintStatus"]>
  > | null>(bridge ? null : demoVoiceprintStatus);
  const [vpBusy, setVpBusy] = useState(false);
  const [vpNote, setVpNote] = useState("");

  // LLM test / probe / bench state
  const [llmTesting, setLlmTesting] = useState(false);
  const [llmTest, setLlmTest] = useState<LlmTestResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  const [showAllModels, setShowAllModels] = useState(false);
  const [compareModel, setCompareModel] = useState("");
  const [benching, setBenching] = useState(false);
  const [benchProgress, setBenchProgress] = useState("");
  const [bench, setBench] = useState<BenchResult | null>(null);

  // Data & Version state
  const [dataInfo, setDataInfo] = useState<DataInfo | null>(null);
  const [appVersionInfo, setAppVersionInfo] = useState<AppVersionInfo | null>(
    null,
  );
  const [runtimeStatus, setRuntimeStatus] = useState<Awaited<
    ReturnType<DesktopBridge["runtimeStatus"]>
  > | null>(null);

  // Confirmation modal
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(
    null,
  );
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Derived provider & model metadata
  const asrProvider: AsrProviderId =
    persisted.asrProvider === "xfyun-llm" || persisted.asrProvider === "local"
      ? persisted.asrProvider
      : "aliyun";
  const asrMeta = getAsrProviderMeta(asrProvider);
  const localMode = asrProvider === "local";
  const aliyunAsrModel = persisted.asrModel || "paraformer-realtime-v2";
  const localModelId = persisted.localAsrModel || LOCAL_ASR_DEFAULT_MODEL;
  const effectiveAsrModel = resolveEffectiveAsrModel(persisted);
  const selectedAliyunModelMeta =
    ALIYUN_ASR_MODELS.find((m) => m.id === aliyunAsrModel) ||
    ALIYUN_ASR_MODELS[0];
  const supportsAsrLang =
    asrProvider === "aliyun"
      ? selectedAliyunModelMeta.supportsLang
      : asrMeta.supportsLang;
  const hotwordSupport = getAsrHotwordSupport(asrProvider, effectiveAsrModel);
  const autoPostAsr = Boolean(persisted.postMeetingAsrEnabled);
  const cloudPostAsr = autoPostAsr && persisted.postMeetingAsrModel === "paraformer-v2";

  const llmProvider: LlmProviderId =
    persisted.llmProvider === "gemini" ||
    persisted.llmProvider === "deepseek" ||
    persisted.llmProvider === "custom"
      ? persisted.llmProvider
      : "aliyun";
  const llmMeta = getLlmProviderMeta(llmProvider);
  const currentLlmModel =
    llmProvider === "custom"
      ? persisted.customLlmModel || ""
      : persisted.llmModel || llmMeta.defaultModel;

  // Resolve currently active microphone matching selectedDeviceName first
  const resolvedDevice = useMemo(() => {
    if (!devices.length) return null;
    if (persisted.selectedDeviceName) {
      const byName = devices.find(
        (d) => d.name === persisted.selectedDeviceName,
      );
      if (byName) return byName;
    }
    if (persisted.selectedDevice !== undefined) {
      const byIndex = devices.find((d) => d.index === persisted.selectedDevice);
      if (byIndex) return byIndex;
    }
    return devices.find((d) => d.isDefault) || devices[0];
  }, [devices, persisted.selectedDeviceName, persisted.selectedDevice]);

  // Credential readiness helper
  const evaluateCredentials = useCallback(
    (fields: CredentialFieldMeta[]) => {
      const required = fields.filter((f) => !f.optional);
      const total = required.length;
      if (total === 0) return { ready: 0, total: 0, allOk: true };
      const ready = required.filter((f) =>
        Boolean(secrets?.fields?.[f.key]?.configured),
      ).length;
      return { ready, total, allOk: ready === total };
    },
    [secrets],
  );

  const asrCredFields = asrMeta.credentialFields;
  const asrCred = useMemo(
    () => evaluateCredentials(asrCredFields),
    [evaluateCredentials, asrCredFields],
  );
  const aliyunPostCred = useMemo(
    () => evaluateCredentials(ASR_PROVIDERS.aliyun.credentialFields),
    [evaluateCredentials],
  );
  const llmCredFields = llmMeta.credentialFields;
  const llmCred = useMemo(
    () => evaluateCredentials(llmCredFields),
    [evaluateCredentials, llmCredFields],
  );

  const asrReady = localMode
    ? localModels.some((m) => m.id === localModelId && m.installed)
    : Boolean(status?.asr.ok || asrCred.allOk);

  const llmReady =
    llmProvider === "custom"
      ? Boolean(
          persisted.customLlmBaseUrl?.trim() &&
            persisted.customLlmModel?.trim(),
        )
      : Boolean(status?.llm.ok || llmCred.allOk);

  // Auto-open credential accordion when unconfigured
  useEffect(() => {
    if (!userToggledAsrCred && asrCredFields.length > 0) {
      setAsrCredOpen(!asrCred.allOk);
    }
  }, [asrProvider, asrCred.allOk, asrCredFields.length, userToggledAsrCred]);

  useEffect(() => {
    if (!userToggledLlmCred && llmCredFields.length > 0) {
      setLlmCredOpen(!llmCred.allOk);
    }
  }, [llmProvider, llmCred.allOk, llmCredFields.length, userToggledLlmCred]);

  useEffect(() => {
    if (cloudPostAsr && !aliyunPostCred.allOk) {
      setPostAsrCredOpen(true);
    }
  }, [cloudPostAsr, aliyunPostCred.allOk]);

  // ── Service, Secrets, Data, Version, Voiceprint Loaders ───────────────────
  const refreshServiceStatus = useCallback(
    async (override?: Partial<PersistedState>) => {
      if (!bridge?.serviceStatus) return;
      const merged = override ? { ...persisted, ...override } : persisted;
      try {
        const next = await bridge.serviceStatus({
          provider: merged.llmProvider || "aliyun",
          asrProvider: merged.asrProvider || "aliyun",
          asrModel: resolveEffectiveAsrModel(merged),
        });
        setStatus(next);
        onServiceStatusUpdated?.(next);
      } catch {
        /* ignore transient errors */
      }
    },
    [bridge, persisted, onServiceStatusUpdated],
  );

  const refreshSecrets = useCallback(async () => {
    if (!bridge?.secretsStatus) return;
    try {
      setSecrets(await bridge.secretsStatus());
    } catch {
      /* ignore */
    }
  }, [bridge]);

  const refreshLocalModels = useCallback(async () => {
    if (!bridge?.localAsrModels) return;
    try {
      const list = await bridge.localAsrModels();
      setLocalModels((current) =>
        JSON.stringify(current) === JSON.stringify(list) ? current : list,
      );
      onLocalModelsUpdated?.(list);
      setLocalModelsError(false);
    } catch {
      setLocalModelsError(true);
    }
  }, [bridge, onLocalModelsUpdated]);

  const refreshVoiceprint = useCallback(async () => {
    if (!bridge?.voiceprintStatus) return;
    try {
      setVpStatus(await bridge.voiceprintStatus());
    } catch {
      setVpStatus({ ok: false });
    }
  }, [bridge]);

  const refreshDataInfo = useCallback(async () => {
    if (!bridge?.dataInfo) return;
    try {
      setDataInfo(await bridge.dataInfo());
    } catch {
      /* ignore */
    }
  }, [bridge]);

  // Initial mount fetch (ONE-TIME)
  useEffect(() => {
    if (bridge?.getAppVersion) {
      void bridge.getAppVersion().then(setAppVersionInfo).catch(() => {});
    } else if (typeof __APP_VERSION__ !== "undefined") {
      setAppVersionInfo({ version: __APP_VERSION__ });
    }
    if (bridge?.runtimeStatus) {
      void bridge.runtimeStatus().then(setRuntimeStatus).catch(() => {});
    }
    if (!bridge) return;
    if (devices.length === 0) void onRefreshDevices();
    void refreshSecrets();
    void refreshLocalModels();
    void refreshVoiceprint();
    void refreshDataInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-fetch service status whenever provider/model changes (ALWAYS passes asrModel!)
  useEffect(() => {
    if (!bridge) return;
    void refreshServiceStatus();
  }, [
    bridge,
    persisted.llmProvider,
    persisted.llmModel,
    persisted.asrProvider,
    persisted.asrModel,
    persisted.localAsrModel,
    refreshServiceStatus,
  ]);

  // Debounced refresh for custom OpenAI base URL / model edits after saveState persists
  useEffect(() => {
    if (!bridge || llmProvider !== "custom") return;
    const timer = window.setTimeout(() => {
      void refreshServiceStatus();
    }, 550);
    return () => window.clearTimeout(timer);
  }, [
    bridge,
    llmProvider,
    persisted.customLlmBaseUrl,
    persisted.customLlmModel,
    refreshServiceStatus,
  ]);

  // SMART POLLING: poll localAsrModels() ONLY while any model is actively downloading/installing/removing!
  const hasActiveLocalModelTask = useMemo(() => {
    const busyMapActive = Object.values(localActionBusy).some(Boolean);
    const modelActionActive = localModels.some((m) => {
      const act = String(m.action || "");
      return act === "downloading" || act === "installing" || act === "removing";
    });
    return busyMapActive || modelActionActive;
  }, [localModels, localActionBusy]);

  useEffect(() => {
    if (!bridge?.localAsrModels || !hasActiveLocalModelTask) return;
    let disposed = false;
    let inflight = false;
    const tick = async () => {
      if (inflight || disposed) return;
      inflight = true;
      try {
        const list = await bridge.localAsrModels();
        if (!disposed) {
          setLocalModels((current) =>
            JSON.stringify(current) === JSON.stringify(list) ? current : list,
          );
          onLocalModelsUpdated?.(list);
          setLocalModelsError(false);
        }
      } catch {
        if (!disposed) setLocalModelsError(true);
      } finally {
        inflight = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 750);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [bridge, hasActiveLocalModelTask]);

  // ── Provider Switching & Credentials ──────────────────────────────────────
  function chooseAsr(nextProvider: AsrProviderId) {
    // Clear stale asrModel: set default paraformer-realtime-v2 for aliyun, undefined for others
    const nextPatch: Partial<PersistedState> = {
      asrProvider: nextProvider,
      asrModel:
        nextProvider === "aliyun" ? "paraformer-realtime-v2" : undefined,
      ...(nextProvider === "local"
        ? {
            localAsrModel: persisted.localAsrModel || LOCAL_ASR_DEFAULT_MODEL,
          }
        : {}),
    };
    onChange((current) => ({ ...current, ...nextPatch }));
    setAsrTest(null);
    setSecretDrafts({});
    setUserToggledAsrCred(false);
    void refreshServiceStatus(nextPatch);
  }

  function chooseLlm(nextProvider: LlmProviderId) {
    const nextMeta = getLlmProviderMeta(nextProvider);
    const nextPatch: Partial<PersistedState> = {
      llmProvider: nextProvider,
      llmModel: nextProvider === "custom" ? undefined : nextMeta.defaultModel,
    };
    onChange((current) => ({ ...current, ...nextPatch }));
    setCompareModel("");
    setProbe(null);
    setLlmTest(null);
    setBench(null);
    setSecretDrafts({});
    setUserToggledLlmCred(false);
    void refreshServiceStatus(nextPatch);
  }

  function chooseLlmModel(modelId: string) {
    setLlmTest(null);
    setBench(null);
    setCompareModel("");
    onChange((current) =>
      llmProvider === "custom"
        ? { ...current, customLlmModel: modelId, llmModel: modelId }
        : { ...current, llmModel: modelId },
    );
    onNotify(`已选用 ${modelId}，下场会议生效`, "success");
  }

  async function saveCredentialKeys(keys: string[]) {
    if (!bridge?.saveSecrets) return;
    const patch: Record<string, string> = {};
    let touched = 0;
    for (const key of keys) {
      if (secretDrafts[key] === undefined) continue;
      patch[key] = secretDrafts[key].trim();
      touched += 1;
    }
    if (!touched) {
      onNotify("没有需要保存的改动", "info");
      return;
    }
    setSavingSecrets(true);
    try {
      await bridge.saveSecrets(patch);
      setSecretDrafts((current) => {
        const next = { ...current };
        for (const key of keys) delete next[key];
        return next;
      });
      await Promise.all([refreshSecrets(), refreshServiceStatus()]);
      onNotify("凭证已安全保存", "success");
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "保存凭证失败",
        "error",
      );
    } finally {
      setSavingSecrets(false);
    }
  }

  async function clearCredentialKey(key: string) {
    if (!bridge?.saveSecrets) return;
    try {
      await bridge.saveSecrets({ [key]: "" });
      setSecretDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      await Promise.all([refreshSecrets(), refreshServiceStatus()]);
      onNotify("已清除该凭证项", "info");
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "清除凭证失败",
        "error",
      );
    }
  }

  async function openExternalConsole(url: string) {
    if (!bridge?.openExternal) return;
    try {
      await bridge.openExternal(url);
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "无法打开外部链接",
        "error",
      );
    }
  }

  function renderCredentialAccordion(
    fields: CredentialFieldMeta[],
    open: boolean,
    setOpen: (next: boolean) => void,
    onUserToggle: () => void,
    cred: { ready: number; total: number; allOk: boolean },
    consoleUrl?: string,
    consoleLabel?: string,
    title = "API 凭证",
  ) {
    if (!fields.length) return null;
    const hasConfiguredOptional = fields.some(
      (f) => f.optional && Boolean(secrets?.fields?.[f.key]?.configured),
    );
    const badgeVariant =
      cred.total === 0
        ? hasConfiguredOptional
          ? "success"
          : "neutral"
        : cred.allOk
          ? "success"
          : "warning";
    const badgeText =
      cred.total === 0
        ? hasConfiguredOptional
          ? "已配置"
          : "可选"
        : cred.allOk
          ? "已配置"
          : `已配置 ${cred.ready}/${cred.total}`;
    return (
      <div
        className="card elevated"
        style={{ overflow: "hidden" }}
      >
        <button
          type="button"
          onClick={() => {
            onUserToggle();
            setOpen(!open);
          }}
          aria-expanded={open}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "11px 14px",
            border: 0,
            background: "transparent",
            color: "var(--text-primary)",
            fontWeight: 580,
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <ChevronDown
              size={14}
              style={{
                transform: open ? "rotate(0deg)" : "rotate(-90deg)",
                transition: "transform 140ms ease",
                color: "var(--text-muted)",
              }}
            />
            <span>{title}</span>
          </span>
          <Badge variant={badgeVariant}>{badgeText}</Badge>
        </button>

        {open && (
          <div
            style={{
              padding: "14px",
              borderTop: "1px solid var(--border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div className="credential-grid">
              {fields.map((field) => {
                const info = secrets?.fields?.[field.key];
                const isNonSensitive =
                  field.sensitive === false || info?.sensitive === false;
                const configured = Boolean(info?.configured);
                const readableValue = isNonSensitive
                  ? info?.plainValue || info?.preview || ""
                  : info?.preview || "";
                const draftValue =
                  secretDrafts[field.key] !== undefined
                    ? secretDrafts[field.key]
                    : isNonSensitive && configured
                      ? readableValue
                      : "";

                return (
                  <div key={field.key} className="credential-field-card">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <span className="field-label">{field.label}</span>
                      <span
                        className={
                          configured
                            ? "ok-text mono"
                            : field.optional
                              ? "muted-text"
                              : "warn-text"
                        }
                        style={{ fontSize: "var(--text-xs)" }}
                      >
                        {configured
                          ? isNonSensitive
                            ? readableValue
                            : info?.source === "config"
                              ? `本地文件 · ${readableValue}`
                              : readableValue
                          : field.optional
                            ? "可选"
                            : "未配置"}
                      </span>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        className="field-input"
                        type={isNonSensitive ? "text" : "password"}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={
                          isNonSensitive
                            ? field.placeholder || "输入应用 ID"
                            : configured
                              ? "留空保留现有密钥 · 输入则覆盖"
                              : field.placeholder || "粘贴 API 密钥"
                        }
                        value={draftValue}
                        onChange={(e) =>
                          setSecretDrafts((prev) => ({
                            ...prev,
                            [field.key]: e.target.value,
                          }))
                        }
                        disabled={!bridge}
                      />
                      {info?.source === "app" && (
                        <button
                          type="button"
                          className="button ghost danger sm"
                          onClick={() => void clearCredentialKey(field.key)}
                        >
                          清除
                        </button>
                      )}
                    </div>

                    {field.hint && (
                      <small className="field-hint">{field.hint}</small>
                    )}
                  </div>
                );
              })}
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <div>
                {consoleUrl && bridge?.openExternal && (
                  <button
                    type="button"
                    className="button ghost sm"
                    onClick={() => void openExternalConsole(consoleUrl)}
                  >
                    <ExternalLink size={13} />
                    去获取 · {consoleLabel || "服务控制台"}
                  </button>
                )}
              </div>
              <button
                type="button"
                className="button primary sm"
                disabled={savingSecrets || !bridge}
                onClick={() =>
                  void saveCredentialKeys(fields.map((f) => f.key))
                }
              >
                {savingSecrets && <Loader2 size={13} className="spin" />}
                {savingSecrets ? "保存中…" : "保存凭证"}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── ASR Connection Test & Local ONNX Model Manager ────────────────────────
  async function runAsrTest() {
    if (!bridge) {
      onNotify("演示模式下转写连通性已就绪", "success");
      return;
    }
    setAsrTesting(true);
    setAsrTest(null);
    try {
      const result = await bridge.testAsr({
        asrProvider,
        asrModel: effectiveAsrModel,
        asrLang: supportsAsrLang ? persisted.asrLang || "zh_en" : undefined,
      });
      setAsrTest(result);
      if (result.ok) {
        onNotify(
          `语音转写「${asrMeta.shortLabel}」测试通过（耗时 ${result.elapsed ?? 0}s）`,
          "success",
        );
      } else {
        onNotify(result.message || "语音转写测试失败", "error");
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "测试失败";
      setAsrTest({ provider: asrProvider, ok: false, message: msg });
      onNotify(`语音转写测试失败：${msg}`, "error");
    } finally {
      setAsrTesting(false);
    }
  }

  async function handleInstallLocalModel(model: LocalAsrModelStatus) {
    if (!bridge) return;
    setLocalActionBusy((prev) => ({ ...prev, [model.id]: true }));
    setAsrTest(null);
    try {
      await bridge.installLocalAsrModel(model.id);
      await Promise.all([refreshLocalModels(), refreshServiceStatus()]);
      onNotify(`已安装本地模型「${model.label}」`, "success");
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message.replace(
              /^Error invoking remote method '[^']+': Error: /,
              "",
            )
          : "模型安装失败";
      if (!msg.includes("取消")) {
        onNotify(msg, "error");
      }
      await refreshLocalModels();
    } finally {
      setLocalActionBusy((prev) => ({ ...prev, [model.id]: false }));
    }
  }

  async function handleCancelLocalModel(model: LocalAsrModelStatus) {
    if (!bridge?.cancelLocalAsrModel) return;
    try {
      await bridge.cancelLocalAsrModel(model.id);
      await refreshLocalModels();
      onNotify(`已取消下载「${model.label}」`, "info");
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "取消下载失败",
        "error",
      );
    }
  }

  function requestUninstallLocalModel(model: LocalAsrModelStatus) {
    setPendingConfirm({
      title: `卸载本地模型「${model.label}」？`,
      description: `将删除本机已下载的 ${formatBytes(model.sizeBytes)} 模型文件，后续如需使用可重新下载。`,
      confirmLabel: "确认卸载",
      variant: "danger",
      action: async () => {
        if (!bridge) return;
        setLocalActionBusy((prev) => ({ ...prev, [model.id]: true }));
        setAsrTest(null);
        try {
          await bridge.uninstallLocalAsrModel(model.id);
          await Promise.all([refreshLocalModels(), refreshServiceStatus()]);
          onNotify(`已卸载「${model.label}」`, "info");
        } catch (error) {
          onNotify(
            error instanceof Error ? error.message : "卸载模型失败",
            "error",
          );
        } finally {
          setLocalActionBusy((prev) => ({ ...prev, [model.id]: false }));
        }
      },
    });
  }

  function renderLocalModelsManager() {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <span className="field-label">本地离线模型管理（sherpa-onnx）</span>
          {bridge && (
            <button
              type="button"
              className="text-button"
              onClick={() => void refreshLocalModels()}
            >
              <RefreshCw size={12} /> 刷新状态
            </button>
          )}
        </div>
        {localModelsError && (
          <div className="inline-error">
            <AlertTriangle size={14} /> 无法读取本地模型列表，请检查应用数据目录权限。
          </div>
        )}
        {localModels.map((model) => {
          const actionStr = String(model.action || "");
          const isDownloading =
            actionStr === "installing" || actionStr === "downloading";
          const isRemoving = actionStr === "removing";
          const busy = Boolean(isDownloading || isRemoving || localActionBusy[model.id]);
          const pct =
            model.sizeBytes > 0
              ? Math.min(
                  100,
                  Math.round((model.downloadedBytes / model.sizeBytes) * 100),
                )
              : 0;
          const mirrorLabel = mirrorHostLabel(model.activeMirror);

          return (
            <div key={model.id} className="local-model-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <strong style={{ fontSize: "var(--text-base)" }}>
                    {model.label}
                  </strong>
                  <Badge
                    variant={
                      model.installed
                        ? "success"
                        : isDownloading
                          ? "info"
                          : "neutral"
                    }
                  >
                    {model.installed
                      ? "已安装"
                      : isDownloading
                        ? `下载中 ${pct}%`
                        : model.hasDownload
                          ? "未完成"
                          : "未安装"}
                  </Badge>
                  {model.inUse && <Badge variant="accent">当前使用中</Badge>}
                  {isDownloading && mirrorLabel && (
                    <Badge variant="neutral">镜像: {mirrorLabel}</Badge>
                  )}
                </div>
                <p
                  className="muted-text"
                  style={{ margin: "3px 0 0", fontSize: "var(--text-xs)" }}
                >
                  {model.description} · {formatBytes(model.sizeBytes)}
                </p>

                {isDownloading && (
                  <div style={{ marginTop: 8 }}>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{ width: `${Math.max(2, pct)}%` }}
                      />
                    </div>
                    <span
                      className="mono muted-text"
                      style={{
                        display: "block",
                        marginTop: 4,
                        fontSize: "var(--text-xs)",
                      }}
                    >
                      {formatBytes(model.downloadedBytes)} /{" "}
                      {formatBytes(model.sizeBytes)} ({pct}%)
                    </span>
                  </div>
                )}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                {isDownloading ? (
                  <button
                    type="button"
                    className="button secondary sm"
                    onClick={() => void handleCancelLocalModel(model)}
                  >
                    <X size={13} /> 取消下载
                  </button>
                ) : (
                  <>
                    {!model.installed && (
                      <button
                        type="button"
                        className="button primary sm"
                        disabled={busy || model.inUse || !bridge}
                        onClick={() => void handleInstallLocalModel(model)}
                      >
                        <Download size={13} />
                        {model.hasDownload ? "继续下载" : "下载安装"}
                      </button>
                    )}
                    {(model.installed || model.hasDownload) && (
                      <button
                        type="button"
                        className="button ghost danger sm"
                        disabled={busy || model.inUse || !bridge}
                        title={
                          model.inUse
                            ? "模型正在会议中使用，结束后可卸载"
                            : "卸载该本地模型"
                        }
                        onClick={() => requestUninstallLocalModel(model)}
                      >
                        <Trash2 size={13} /> {isRemoving ? "卸载中…" : "卸载"}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  // ── Guided 20s Voiceprint Enrollment ──────────────────────────────────────
  const isEnrolling = vpBusy || voiceprintEnrollState.active;

  async function startGuidedEnroll() {
    if (!bridge?.enrollVoiceprint) {
      onNotify("演示模式下不支持麦克风声纹录制", "info");
      return;
    }
    setVpBusy(true);
    setVpNote("");
    try {
      await bridge.enrollVoiceprint({
        seconds: 20,
        device: resolvedDevice?.index ?? persisted.selectedDevice,
        append: true,
      });
      const next = await bridge.voiceprintStatus();
      setVpStatus(next);
      const count = next.sampleCount ?? 1;
      setVpNote(`已保存第 ${count} 段声纹样本，后续线下会议将自动识别「我」。`);
      onChange((current) => ({ ...current, voiceprintEnabled: true }));
      onNotify(`声纹录制完成（共 ${count} 段）`, "success");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "声纹录制失败";
      setVpNote(msg);
      if (!msg.includes("取消")) {
        onNotify(msg, "error");
      }
    } finally {
      setVpBusy(false);
    }
  }

  function requestRemoveLastVoiceprint() {
    setPendingConfirm({
      title: "删除最后一段声纹样本？",
      description:
        "如果最近一次录制音量偏低或有他人插话，可仅删除最后一段，其余样本不受影响。",
      confirmLabel: "删除最后一段",
      variant: "danger",
      action: async () => {
        if (!bridge?.removeLastVoiceprintSample) return;
        setVpBusy(true);
        try {
          const res = await bridge.removeLastVoiceprintSample();
          await refreshVoiceprint();
          onNotify(
            res.ok
              ? `已删除最后一段，剩余 ${res.remaining ?? 0} 段`
              : res.message || "删除失败",
            res.ok ? "info" : "error",
          );
        } catch (error) {
          onNotify(
            error instanceof Error ? error.message : "删除失败",
            "error",
          );
        } finally {
          setVpBusy(false);
        }
      },
    });
  }

  function requestClearAllVoiceprints() {
    setPendingConfirm({
      title: "清除全部本机声纹样本？",
      description:
        "清除后线下会议将不再自动区分「我」与参会人，需要重新录制声纹才能恢复。",
      confirmLabel: "确认全部清除",
      variant: "danger",
      action: async () => {
        if (!bridge?.clearVoiceprint) return;
        setVpBusy(true);
        try {
          await bridge.clearVoiceprint();
          await refreshVoiceprint();
          setVpNote("");
          onNotify("已清除全部本机声纹样本", "info");
        } catch (error) {
          onNotify(
            error instanceof Error ? error.message : "清除失败",
            "error",
          );
        } finally {
          setVpBusy(false);
        }
      },
    });
  }

  // ── LLM Test, Probe & Benchmark ───────────────────────────────────────────
  async function runLlmTest() {
    if (!bridge) {
      onNotify("演示模式下对话模型连接正常", "success");
      return;
    }
    setLlmTesting(true);
    setLlmTest(null);
    try {
      // Flush latest plain-text fields (e.g. customLlmBaseUrl / customLlmModel) before Python test spawns
      await bridge.saveState(persisted).catch(() => undefined);
      const result = await bridge.testLlm({
        provider: llmProvider,
        model: currentLlmModel || undefined,
        scene: "general",
      });
      setLlmTest(result);
      if (result.ok) {
        onNotify(
          `模型「${currentLlmModel || llmMeta.shortLabel}」连接正常（${result.elapsed ?? 0}s）`,
          "success",
        );
      } else {
        onNotify(
          `连接失败：${result.hint || result.message || "请检查密钥与模型名"}`,
          "error",
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "测试失败";
      setLlmTest({ ok: false, message: msg });
      onNotify(`连接失败：${msg}`, "error");
    } finally {
      setLlmTesting(false);
    }
  }

  async function runProbe() {
    if (!bridge) {
      onNotify("演示模式下暂不支持动态探测目录", "info");
      return;
    }
    setModelQuery("");
    setShowAllModels(false);
    setProbing(true);
    setProbe(null);
    try {
      await bridge.saveState(persisted).catch(() => undefined);
      setProbe(await bridge.probeLlm(llmProvider));
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "探测可用模型失败",
        "error",
      );
    } finally {
      setProbing(false);
    }
  }

  async function executeBench(all: boolean) {
    if (!bridge || benching) return;
    const probedList = probe?.provider === llmProvider ? probe.results || [] : [];
    const extra = probedList.find(
      (m) => m.ok && m.model === compareModel && m.model !== currentLlmModel,
    );
    const queue =
      !all && extra ? [currentLlmModel, extra.model] : [currentLlmModel];
    setBenching(true);
    setBench(null);
    try {
      const results: BenchResult["results"] = [];
      for (const [index, model] of queue.entries()) {
        setBenchProgress(
          all ? "对比已配置供应商中…" : `测速中 ${index + 1}/${queue.length}…`,
        );
        const report = await bridge.benchmarkProviders({
          all,
          provider: llmProvider,
          model: model || undefined,
          scene: "general",
          tone: persisted.responseTone || "direct",
        });
        results.push(...report.results);
        if (!report.results.length) {
          onNotify("没有可测试的模型，请检查密钥与模型配置", "warning");
        }
        setBench({ ...report, results: [...results] });
      }
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "测速失败",
        "error",
      );
    } finally {
      setBenching(false);
      setBenchProgress("");
    }
  }

  function requestBenchAll() {
    setPendingConfirm({
      title: "对比全部已配置供应商？",
      description:
        "将向每家已配置密钥的对话供应商发送 4 组模拟会议请求，可能耗时数分钟并产生少量 API 额度消耗。",
      detail: "仅发送内置模拟示例文本，不会上传你的真实会议记录或知识库。",
      confirmLabel: "开始对比测速",
      variant: "warning",
      action: async () => {
        await executeBench(true);
      },
    });
  }

  // ── Data & Diagnostics ────────────────────────────────────────────────────
  function requestClearAllData() {
    setPendingConfirm({
      title: "清空全部本机应用数据？",
      description:
        "此操作将永久删除全部历史会议记录、转写文本、AI 建议、会议笔记、录音文件、项目与热词配置，且无法恢复。",
      detail:
        "知识库文档为磁盘路径引用，原文件不会被删除；API 密钥将保留在系统凭据存储中。",
      confirmLabel: "确认清空全部数据",
      variant: "danger",
      action: async () => {
        if (!bridge) return;
        try {
          await meetingNotes.flushAll();
          const result = await bridge.clearAllData();
          if (result.canceled) return;
          clearNotesDrafts();
          await refreshDataInfo();
          await onDataCleared();
          onNotify("已清空全部本机数据", "success");
        } catch (error) {
          onNotify(
            error instanceof Error ? error.message : "清空数据失败",
            "error",
          );
        }
      },
    });
  }

  const displayVersion =
    appVersionInfo?.version ||
    runtimeStatus?.appVersion ||
    (typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.0.0");

  function copyDiagnostics() {
    const lines = [
      `应用名称: 实时会议话术助手`,
      `应用版本: V${displayVersion}`,
      `运行环境: ${
        bridge
          ? appVersionInfo?.isPackaged
            ? "桌面客户端"
            : "桌面端（本地构建）"
          : "浏览器预览"
      }`,
      appVersionInfo?.platform
        ? `操作系统: ${appVersionInfo.platform} (${appVersionInfo.arch || "x64"})`
        : "",
      appVersionInfo?.electronVersion
        ? `Electron: v${appVersionInfo.electronVersion}`
        : "",
      appVersionInfo?.nodeVersion
        ? `Node.js: v${appVersionInfo.nodeVersion}`
        : "",
      runtimeStatus
        ? `本地核心服务: ${runtimeStatus.pythonReady ? "已就绪" : "未就绪"}`
        : "",
      `当前语音转写: ${asrProvider}${effectiveAsrModel ? ` (${effectiveAsrModel})` : ""}`,
      `当前对话模型: ${llmProvider}${currentLlmModel ? ` (${currentLlmModel})` : ""}`,
      secrets
        ? `密钥加密存储: ${secrets.encryptionAvailable ? "safeStorage" : "plaintext"}`
        : "",
    ].filter(Boolean);

    void navigator.clipboard
      .writeText(lines.join("\n"))
      .then(() => onNotify("诊断信息已复制到剪贴板", "success"))
      .catch(() => onNotify("复制失败，请检查剪贴板权限", "error"));
  }

  // Execute confirmed modal action
  async function executePendingConfirm() {
    if (!pendingConfirm || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await pendingConfirm.action();
      setPendingConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  }

  // Probed LLM models list
  const probedModels =
    probe?.provider === llmProvider ? probe.results || [] : [];
  const normalizedModelQuery = modelQuery.trim().toLowerCase();
  const visibleProbedModels = normalizedModelQuery
    ? probedModels.filter((m) =>
        m.model.toLowerCase().includes(normalizedModelQuery),
      )
    : showAllModels
      ? probedModels
      : meetingModels(probedModels, llmProvider, currentLlmModel);

  // Curated + current model pills for Tab 2
  const curatedPills = useMemo(() => {
    const base = [...llmMeta.curatedModels];
    if (currentLlmModel && !base.includes(currentLlmModel) && llmProvider !== "custom") {
      base.unshift(currentLlmModel);
    }
    return base;
  }, [llmMeta.curatedModels, currentLlmModel, llmProvider]);

  const activeToneMeta =
    RESPONSE_TONE_LIST.find(
      (t) => t.id === (persisted.responseTone || "direct"),
    ) || RESPONSE_TONE_LIST[0];

  const enrollElapsed = voiceprintEnrollState.elapsed;
  const enrollTotal = voiceprintEnrollState.total || 20;
  const enrollRemaining = Math.max(0, Math.ceil(enrollTotal - enrollElapsed));
  const enrollPct = Math.min(
    100,
    Math.round((enrollElapsed / Math.max(1, enrollTotal)) * 100),
  );

  return (
    <div className="page settings-page">
      <header className="page-header">
        <div className="page-header-copy">
          <h1>设置</h1>
          <p>所有更改自动保存在本机，下场会议生效。</p>
        </div>
      </header>

      <div
        className="tab-strip settings-tabs-bar"
        role="tablist"
        aria-label="设置分组"
      >
        {(
          [
            { id: "tips" as const, label: "我的偏好", icon: UserRound },
            { id: "asr" as const, label: "实时转写", icon: AudioLines },
            { id: "post" as const, label: "会后转写", icon: FileText },
            { id: "audio" as const, label: "麦克风", icon: Mic2 },
            { id: "llm" as const, label: "对话模型", icon: Bot },
            { id: "data" as const, label: "数据与关于", icon: Database },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`settings-tab-${id}`}
            aria-selected={activeTab === id}
            aria-controls={`settings-panel-${id}`}
            className={activeTab === id ? "active" : ""}
            onClick={(event) => {
              setActiveTab(id);
              event.currentTarget.closest(".workspace")?.scrollTo(0, 0);
            }}
          >
            <Icon size={14} />
            <span>{label}</span>
            {id === "post" && (
              <span className={autoPostAsr ? "post-state enabled" : "post-state"}>
                {autoPostAsr ? "自动开启" : "自动关闭"}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* ═══════════════════════════════════════════════════════════════════
          实时转写
         ═══════════════════════════════════════════════════════════════════ */}
      {activeTab === "asr" && (
        <div
          id="settings-panel-asr"
          role="tabpanel"
          aria-labelledby="settings-tab-asr"
          className="settings-stack"
        >
          {/* Card 1: 语音转写服务 */}
          <section className="settings-card">
            <div className="settings-card-header">
              <div>
                <h2>实时转写服务</h2>
                <p>选择实时语音识别供应商并验证连通性</p>
              </div>
              <Badge variant={asrReady ? "success" : "warning"} dot>
                {asrReady ? "已就绪" : localMode ? "需安装模型" : "待配置凭证"}
              </Badge>
            </div>

            {/* 3-Provider Selector */}
            <div className="scene-picker" role="radiogroup" aria-label="语音转写供应商">
              {ASR_PROVIDER_LIST.map((provider) => {
                const selected = asrProvider === provider.id;
                return (
                  <button
                    key={provider.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={selected ? "active" : ""}
                    onClick={() => chooseAsr(provider.id)}
                  >
                    <strong>{provider.shortLabel}</strong>
                    <small>{provider.description}</small>
                  </button>
                );
              })}
            </div>

            {/* Compact Capability Badges + Language + Test Connection */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Badge
                  variant={hotwordSupport.supported ? "success" : "neutral"}
                  title={hotwordSupport.note}
                >
                  {hotwordSupport.supported ? "支持云端热词" : "不支持云端热词"}
                </Badge>
                <Badge variant={supportsAsrLang ? "info" : "neutral"}>
                  {supportsAsrLang ? "支持语种提示" : "自动识别语种"}
                </Badge>
                {asrProvider === "aliyun" && (
                  <Badge variant="neutral">模型: {aliyunAsrModel}</Badge>
                )}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {asrTest && (
                  <span
                    className={asrTest.ok ? "ok-text" : "danger-text"}
                    role="status"
                  >
                    {asrTest.ok
                      ? `连接正常 · ${asrTest.elapsed ?? 0}s`
                      : asrTest.message || "测试失败"}
                  </span>
                )}
                <button
                  type="button"
                  className="button secondary sm"
                  disabled={asrTesting || (localMode && !asrReady)}
                  onClick={() => void runAsrTest()}
                >
                  {asrTesting && <Loader2 size={13} className="spin" />}
                  {asrTesting ? "测试中…" : localMode ? "测试本地模型" : "测试连接"}
                </button>
              </div>
            </div>

            {/* Recognition Language (when supported) */}
            {supportsAsrLang && (
              <div className="settings-grid-2">
                <label className="field">
                  <span>默认识别语种</span>
                  <select
                    className="field-select"
                    value={persisted.asrLang || "zh_en"}
                    onChange={(e) =>
                      onChange((cur) => ({
                        ...cur,
                        asrLang: e.target.value as "zh" | "en" | "zh_en",
                      }))
                    }
                  >
                    {ASR_LANG_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            {/* Inline Credential Accordion (Cloud Providers) */}
            {!localMode &&
              renderCredentialAccordion(
                asrCredFields,
                asrCredOpen,
                setAsrCredOpen,
                () => setUserToggledAsrCred(true),
                asrCred,
                asrMeta.consoleUrl,
                asrMeta.consoleLabel,
                `${asrMeta.shortLabel} API 凭证`,
              )}

            {/* Local ONNX Model Picker & Manager (when local mode active) */}
            {localMode && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <label className="field" style={{ maxWidth: 420 }}>
                  <span>当前实时离线模型</span>
                  <select
                    className="field-select"
                    value={localModels.length ? localModelId : ""}
                    disabled={!localModels.length}
                    onChange={(e) => {
                      setAsrTest(null);
                      onChange((cur) => ({
                        ...cur,
                        localAsrModel: e.target.value,
                      }));
                    }}
                  >
                    {!localModels.length && (
                      <option value="">正在加载本地模型列表…</option>
                    )}
                    {localModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                        {m.installed ? "" : "（未安装）"}
                      </option>
                    ))}
                  </select>
                </label>
                {renderLocalModelsManager()}
              </div>
            )}

            {asrProvider === "aliyun" && (
              <label className="field">
                <span>阿里云实时转写模型</span>
                <select
                  className="field-select"
                  value={aliyunAsrModel}
                  onChange={(e) => {
                    setAsrTest(null);
                    onChange((cur) => ({
                      ...cur,
                      asrModel: e.target.value,
                    }));
                  }}
                >
                  {ALIYUN_ASR_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <small className="field-hint">
                  {selectedAliyunModelMeta.description}
                </small>
              </label>
            )}
            {!localMode && (
              <details className="advanced-drawer">
                <summary>管理本地离线模型</summary>
                <div className="advanced-drawer-body">{renderLocalModelsManager()}</div>
              </details>
            )}
          </section>
        </div>
      )}

      {activeTab === "post" && (
        <div
          id="settings-panel-post"
          role="tabpanel"
          aria-labelledby="settings-tab-post"
          className="settings-stack"
        >
          <section className="settings-card">
            <div className="settings-row">
              <div className="settings-row-info settings-post-title">
                <h2>会后自动转写</h2>
                <span>{autoPostAsr
                  ? cloudPostAsr
                    ? "录音保存后自动上传至阿里云重新转写。"
                    : "录音保存后自动在本地重新转写。"
                  : "仅保留实时转写，仍可在会议历史中手动执行「会后整理」。"}</span>
              </div>
              <div className="settings-row-actions">
                <div className="segmented-control" role="radiogroup" aria-label="会后自动转写">
                  {[true, false].map((enabled) => (
                    <button
                      key={String(enabled)}
                      type="button"
                      role="radio"
                      aria-checked={autoPostAsr === enabled}
                      className={autoPostAsr === enabled ? "active" : ""}
                      onClick={() => onChange((cur) => ({
                        ...cur,
                        postMeetingAsrEnabled: enabled,
                        postMeetingAsrModel: enabled
                          ? cur.postMeetingAsrModel || DEFAULT_PERSISTED_STATE.postMeetingAsrModel
                          : cur.postMeetingAsrModel,
                      }))}
                    >
                      {enabled ? "开启" : "关闭"}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <label className="field">
              <span>会后转写模型</span>
              <select
                className="field-select"
                disabled={!autoPostAsr}
                value={persisted.postMeetingAsrModel || DEFAULT_PERSISTED_STATE.postMeetingAsrModel}
                onChange={(e) =>
                  onChange((cur) => ({
                    ...cur,
                    postMeetingAsrModel: e.target.value,
                  }))
                }
              >
                <optgroup label="云端文件转写">
                  {POST_MEETING_ASR_MODELS.filter((m) => m.kind === "cloud").map(
                    (m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ),
                  )}
                </optgroup>
                <optgroup label="本地离线模型">
                  {(localModels.length > 0
                    ? localModels.map((m) => ({
                        id: m.id,
                        label: `${m.label}${m.installed ? "" : "（待安装）"}`,
                      }))
                    : POST_MEETING_ASR_MODELS.filter(
                        (m) => m.kind === "local",
                      ).map((m) => ({ id: m.id, label: m.label }))
                  ).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </optgroup>
              </select>
              <small className="field-hint">
                {!autoPostAsr
                  ? "重新开启后将使用上方模型。"
                  : cloudPostAsr
                    ? "云端模型需要阿里云凭证。可在会议历史查看进度和会后版。"
                    : "请先安装所选模型。可在会议历史查看进度和会后版。"}
              </small>
            </label>

            {autoPostAsr && !cloudPostAsr && renderLocalModelsManager()}
            {cloudPostAsr &&
              renderCredentialAccordion(
                ASR_PROVIDERS.aliyun.credentialFields,
                postAsrCredOpen,
                setPostAsrCredOpen,
                () => {},
                aliyunPostCred,
                ASR_PROVIDERS.aliyun.consoleUrl,
                ASR_PROVIDERS.aliyun.consoleLabel,
                "阿里云会后转写凭证",
              )}
            {cloudPostAsr && (
              <details className="advanced-drawer">
                <summary>高级选项 · 阿里云专属域名</summary>
                <div className="advanced-drawer-body">
                  <label className="field">
                    <span>阿里云会后转写 API Host（可选，明文配置）</span>
                    <input
                      className="field-input mono"
                      type="text"
                      spellCheck={false}
                      placeholder="留空使用默认入口 dashscope.aliyuncs.com"
                      value={persisted.aliyunAsrFileHost || ""}
                      onChange={(e) =>
                        onChange((cur) => ({
                          ...cur,
                          aliyunAsrFileHost: e.target.value,
                        }))
                      }
                    />
                    <small className="field-hint">
                      如使用百炼专属工作空间域名可在此填写，留空则使用公共入口。
                    </small>
                  </label>
                </div>
              </details>
            )}
          </section>
        </div>
      )}

      {activeTab === "audio" && (
        <div
          id="settings-panel-audio"
          role="tabpanel"
          aria-labelledby="settings-tab-audio"
          className="settings-stack"
        >
          <section className="settings-card">
            <div className="settings-card-header">
              <div>
                <h2>麦克风与收音</h2>
                <p>选择输入设备，检查音量和降噪设置。</p>
              </div>
            </div>
            {/* Microphone Selector (PRD SET-2) */}
            <div className="field">
              <span>默认麦克风设备</span>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <select
                  className="field-select"
                  style={{ flex: "1 1 260px" }}
                  value={resolvedDevice ? String(resolvedDevice.index) : ""}
                  disabled={devices.length === 0}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    const picked = devices.find((d) => d.index === idx);
                    onSelectDevice(idx, picked?.name);
                  }}
                >
                  {devices.length === 0 && (
                    <option value="">未检测到可用麦克风</option>
                  )}
                  {devices.map((device) => (
                    <option key={device.index} value={device.index}>
                      {device.name}
                      {device.isDefault ? "（系统默认）" : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="button secondary sm"
                  onClick={() => void onRefreshDevices()}
                >
                  <RefreshCw size={13} /> 刷新
                </button>
                <button
                  type="button"
                  className="button secondary sm"
                  disabled={
                    deviceTestStatus === "testing" || !resolvedDevice
                  }
                  onClick={() => void onTestDevice()}
                >
                  <Volume2 size={13} />
                  {deviceTestStatus === "testing" ? "测试中…" : "测试收音"}
                </button>
              </div>
              <div className="device-check-row" style={{ marginTop: 4 }}>
                <DeviceLevelBars />
                <span className="muted-text" style={{ fontSize: "var(--text-xs)" }}>
                  {deviceError ? (
                    <span className="danger-text">{deviceError}</span>
                  ) : deviceTestStatus === "testing" ? (
                    "请对着麦克风正常说话，观察左侧音量条变化…"
                  ) : deviceTestStatus === "success" ? (
                    <span className="ok-text">麦克风测试正常</span>
                  ) : deviceTestStatus === "error" ? (
                    <span className="danger-text">麦克风测试失败，请检查系统权限或设备连接</span>
                  ) : (
                    "优先按设备名称记忆，插拔后自动匹配"
                  )}
                </span>
              </div>
            </div>

            {/* Folded Advanced Drawer: 高级音频处理 (HPF & AGC) */}
            <details className="advanced-drawer">
              <summary>高级音频处理（降风噪与远场增益）</summary>
              <div className="advanced-drawer-body">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <strong>130Hz 高通滤波（抗低频风噪）</strong>
                    <span>
                      滤除会议室空调送风、桌面震动等低频底噪，不影响正常人声。
                    </span>
                  </div>
                  <div className="settings-row-actions">
                    <div className="segmented-control" role="radiogroup" aria-label="130Hz 高通滤波">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={!persisted.audioHpfEnabled}
                        className={!persisted.audioHpfEnabled ? "active" : ""}
                        onClick={() =>
                          onChange((cur) => ({ ...cur, audioHpfEnabled: false }))
                        }
                      >
                        关闭
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={Boolean(persisted.audioHpfEnabled)}
                        className={persisted.audioHpfEnabled ? "active" : ""}
                        onClick={() =>
                          onChange((cur) => ({ ...cur, audioHpfEnabled: true }))
                        }
                      >
                        开启
                      </button>
                    </div>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-info">
                    <strong>远场音量增强（软件 AGC 与软限幅）</strong>
                    <span>
                      平滑提升距离麦克风较远的轻声发言，同时软限幅防止近距离爆音。
                    </span>
                  </div>
                  <div className="settings-row-actions">
                    <div className="segmented-control" role="radiogroup" aria-label="远场音量增强">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={!persisted.audioAgcEnabled}
                        className={!persisted.audioAgcEnabled ? "active" : ""}
                        onClick={() =>
                          onChange((cur) => ({ ...cur, audioAgcEnabled: false }))
                        }
                      >
                        关闭
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={Boolean(persisted.audioAgcEnabled)}
                        className={persisted.audioAgcEnabled ? "active" : ""}
                        onClick={() =>
                          onChange((cur) => ({ ...cur, audioAgcEnabled: true }))
                        }
                      >
                        开启
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </details>
          </section>

        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          TAB 2: 对话模型 (5 Pruned Providers + Custom Presets + Probe & Bench)
         ═══════════════════════════════════════════════════════════════════ */}
      {activeTab === "llm" && (
        <div
          id="settings-panel-llm"
          role="tabpanel"
          aria-labelledby="settings-tab-llm"
          className="settings-stack"
        >
          <section className="settings-card">
            <div className="settings-card-header">
              <div>
                <h2>对话与建议模型</h2>
                <p>用于实时生成会议话术建议、随时提问与会后结构化纪要</p>
              </div>
              <Badge variant={llmReady ? "success" : "warning"} dot>
                {llmReady ? "已就绪" : "待配置"}
              </Badge>
            </div>

            {/* 5 Pruned Providers */}
            <div className="tone-pill-grid" role="radiogroup" aria-label="对话模型供应商">
              {LLM_PROVIDER_LIST.map((provider) => {
                const selected = llmProvider === provider.id;
                return (
                  <button
                    key={provider.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`tone-pill ${selected ? "active" : ""}`}
                    onClick={() => chooseLlm(provider.id)}
                  >
                    {provider.shortLabel}
                  </button>
                );
              })}
            </div>
            <p className="tone-description">{llmMeta.description}</p>

            {/* Curated Fast Models (Non-Custom Providers) */}
            {llmProvider !== "custom" && (
              <div className="field">
                <span>选用模型</span>
                <div className="preset-chips" role="radiogroup" aria-label="推荐快速模型">
                  {curatedPills.map((modelId) => {
                    const selected = currentLlmModel === modelId;
                    return (
                      <button
                        key={modelId}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`filter-pill mono ${selected ? "active" : ""}`}
                        onClick={() => chooseLlmModel(modelId)}
                      >
                        {modelId}
                      </button>
                    );
                  })}
                </div>
                {llmProvider === "gemini" && !/flash/i.test(currentLlmModel) && (
                  <small className="field-hint">
                    会中实时建议对响应速度敏感，建议优先选择 flash-lite 或 flash 系列。
                  </small>
                )}
              </div>
            )}

            {/* Custom OpenAI-Compatible Plain-Text Fields + Quick-Fill Presets */}
            {llmProvider === "custom" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div className="field">
                  <span>快速填充常见兼容服务</span>
                  <div className="preset-chips">
                    {CUSTOM_LLM_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className={`filter-pill ${
                          persisted.customLlmBaseUrl === preset.baseUrl &&
                          persisted.customLlmModel === preset.model
                            ? "active"
                            : ""
                        }`}
                        onClick={() => {
                          onChange((cur) => ({
                            ...cur,
                            customLlmBaseUrl: preset.baseUrl,
                            customLlmModel: preset.model,
                          }));
                          setLlmTest(null);
                          onNotify(
                            preset.keyHint
                              ? `已填入 ${preset.label} 地址与模型（${preset.keyHint}）`
                              : `已填入 ${preset.label} 默认地址与模型`,
                            "info",
                          );
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-grid-2">
                  <label className="field">
                    <span>Base URL（明文配置）</span>
                    <input
                      className="field-input mono"
                      type="text"
                      spellCheck={false}
                      placeholder="https://api.openai.com/v1"
                      value={persisted.customLlmBaseUrl || ""}
                      onChange={(e) => {
                        setLlmTest(null);
                        onChange((cur) => ({
                          ...cur,
                          customLlmBaseUrl: e.target.value,
                        }));
                      }}
                    />
                  </label>
                  <label className="field">
                    <span>模型名称（明文配置）</span>
                    <input
                      className="field-input mono"
                      type="text"
                      spellCheck={false}
                      placeholder="例如：gpt-4.1-mini / qwen2.5:7b"
                      value={persisted.customLlmModel || ""}
                      onChange={(e) => {
                        setLlmTest(null);
                        onChange((cur) => ({
                          ...cur,
                          customLlmModel: e.target.value,
                        }));
                      }}
                    />
                  </label>
                </div>
              </div>
            )}

            {/* Inline API Key Accordion */}
            {renderCredentialAccordion(
              llmCredFields,
              llmCredOpen,
              setLlmCredOpen,
              () => setUserToggledLlmCred(true),
              llmCred,
              llmMeta.consoleUrl,
              llmMeta.consoleLabel,
              `${llmMeta.shortLabel} API 凭证`,
            )}

            {/* 1-Click Test Connection */}
            <div className="settings-row">
              <div className="settings-row-info">
                <strong>连通性验证</strong>
                <span>
                  向当前模型发送一次最小请求，验证密钥与网络是否正常。
                </span>
                {llmTest && (
                  <span
                    className={llmTest.ok ? "ok-text" : "danger-text"}
                    style={{ marginTop: 4 }}
                    role="status"
                  >
                    {llmTest.ok
                      ? `连接正常 · 首包耗时 ${llmTest.elapsed ?? 0}s`
                      : llmTest.hint || llmTest.message || "连接失败"}
                  </span>
                )}
              </div>
              <div className="settings-row-actions">
                <button
                  type="button"
                  className="button secondary sm"
                  disabled={llmTesting}
                  onClick={() => void runLlmTest()}
                >
                  {llmTesting && <Loader2 size={13} className="spin" />}
                  {llmTesting ? "测试中…" : "测试连接"}
                </button>
              </div>
            </div>

            {status?.llm.message && !status.llm.ok && (
              <div className="inline-error">
                <AlertTriangle size={14} />
                <span>{status.llm.message}</span>
              </div>
            )}

            {/* Folded Advanced Drawer: 模型目录探测与会议建议测速 */}
            <details className="advanced-drawer">
              <summary>高级：模型目录探测与会议建议测速</summary>
              <div className="advanced-drawer-body">
                {/* Model Catalog Discovery */}
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <div>
                      <strong style={{ display: "block", fontSize: "var(--text-base)" }}>
                        探测可用模型目录
                      </strong>
                      <span className="muted-text">
                        拉取当前供应商接口开放的全部模型，方便切换到最新或更快的版本。
                      </span>
                    </div>
                    <button
                      type="button"
                      className="button secondary sm"
                      disabled={probing || !bridge}
                      onClick={() => void runProbe()}
                    >
                      {probing && <Loader2 size={13} className="spin" />}
                      {probing ? "探测中…" : "探测可用模型"}
                    </button>
                  </div>

                  {probe && (
                    <div
                      className="card"
                      style={{
                        padding: 12,
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      {/* Cleanly aligned search/filter toolbar (NO stretched button!) */}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <div className="search-box" style={{ flex: "1 1 200px" }}>
                          <Search size={14} />
                          <input
                            type="search"
                            aria-label="搜索全部模型"
                            placeholder="筛选模型名称…"
                            value={modelQuery}
                            onChange={(e) => setModelQuery(e.target.value)}
                          />
                          {modelQuery && (
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label="清空搜索"
                              onClick={() => setModelQuery("")}
                            >
                              <X size={12} />
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          className="button secondary sm"
                          onClick={() => {
                            setModelQuery("");
                            setShowAllModels((v) => !v);
                          }}
                        >
                          {showAllModels ? "仅看会议常用" : "查看全部模型"}
                        </button>
                        <span className="mono muted-text">
                          {visibleProbedModels.length} / {probedModels.length}
                        </span>
                      </div>

                      {probedModels.length > 0 && visibleProbedModels.length === 0 && (
                        <p className="muted-text" style={{ margin: "4px 0" }}>
                          未找到匹配的模型，请调整关键词或点击「查看全部模型」。
                        </p>
                      )}

                      {visibleProbedModels.length > 0 && (
                        <div
                          role="radiogroup"
                          aria-label="探测到的可用模型"
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                            maxHeight: 240,
                            overflowY: "auto",
                          }}
                        >
                          {visibleProbedModels.map((row) => {
                            const selected = currentLlmModel === row.model;
                            return (
                              <button
                                key={row.model}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                disabled={!row.ok}
                                className={`master-item ${selected ? "active" : ""}`}
                                onClick={() => chooseLlmModel(row.model)}
                              >
                                <span
                                  className="mono truncate"
                                  style={{ fontSize: "var(--text-sm)" }}
                                >
                                  {row.model}
                                </span>
                                <span
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 8,
                                    flexShrink: 0,
                                  }}
                                >
                                  <span
                                    className="muted-text"
                                    style={{ fontSize: "var(--text-xs)" }}
                                  >
                                    {!row.ok
                                      ? "不可用"
                                      : row.verified
                                        ? `已验证 ${row.elapsed ?? 0}s`
                                        : "目录可用"}
                                  </span>
                                  {selected && (
                                    <Badge variant="accent" icon={<Check size={11} />}>
                                      当前
                                    </Badge>
                                  )}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {!probe.ok && (
                        <p className="warn-text" style={{ margin: 0 }}>
                          {probe.message || "未探测到可用模型，请检查凭证配置。"}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Meeting Suggestion Benchmark */}
                <div
                  style={{
                    paddingTop: 12,
                    borderTop: "1px solid var(--border-subtle)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      justifyContent: "space-between",
                      gap: 12,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: "1 1 280px" }}>
                      <strong style={{ display: "block", fontSize: "var(--text-base)" }}>
                        会议建议真实测速
                      </strong>
                      <span className="muted-text">
                        使用模拟会议对话和示例资料运行 4 轮生成，评估响应耗时与建议质量。不上传真实会议记录。
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {probedModels.some(
                        (m) => m.ok && m.model !== currentLlmModel,
                      ) && (
                        <select
                          aria-label="同供应商对比模型"
                          className="field-select"
                          style={{ width: "auto", height: 29, fontSize: "var(--text-sm)" }}
                          disabled={benching}
                          value={compareModel}
                          onChange={(e) => setCompareModel(e.target.value)}
                        >
                          <option value="">仅测当前模型</option>
                          {probedModels
                            .filter((m) => m.ok && m.model !== currentLlmModel)
                            .map((m) => (
                              <option key={m.model} value={m.model}>
                                对比 {m.model}
                              </option>
                            ))}
                        </select>
                      )}
                      <button
                        type="button"
                        className="button secondary sm"
                        disabled={benching || !bridge}
                        onClick={() => void executeBench(false)}
                      >
                        {benching ? (
                          <Loader2 size={13} className="spin" />
                        ) : (
                          <Gauge size={13} />
                        )}
                        {benching
                          ? benchProgress || "测速中…"
                          : compareModel
                            ? "对比两款模型"
                            : "测当前模型"}
                      </button>
                      <button
                        type="button"
                        className="button ghost sm"
                        disabled={benching || !bridge}
                        onClick={requestBenchAll}
                      >
                        对比全部供应商
                      </button>
                    </div>
                  </div>

                  {bench && (
                    <div className="bench-table">
                      <div
                        className="bench-row head"
                        style={{
                          gridTemplateColumns:
                            "minmax(150px, 1.8fr) 0.7fr 0.7fr 0.75fr 0.7fr 0.75fr",
                        }}
                      >
                        <span>模型</span>
                        <span>均值</span>
                        <span>最慢</span>
                        <span>超时率</span>
                        <span>通过</span>
                        <span>评分</span>
                      </div>
                      {bench.results.map((row) => {
                        const isGood =
                          row.passed === row.samples &&
                          (row.max ?? Infinity) < bench.targetSeconds;
                        return (
                          <div
                            key={`${row.provider}-${row.model}`}
                            className={`bench-row ${isGood ? "good" : ""}`}
                            style={{
                              gridTemplateColumns:
                                "minmax(150px, 1.8fr) 0.7fr 0.7fr 0.75fr 0.7fr 0.75fr",
                            }}
                          >
                            <span className="truncate" title={`${row.label} · ${row.model}`}>
                              {row.label} · <span className="mono">{row.model}</span>
                            </span>
                            <span className="mono">{row.avg ?? "—"}s</span>
                            <span className="mono">{row.max ?? "—"}s</span>
                            <span className="mono">
                              {row.samples > 0
                                ? `${Math.round((row.timeouts / row.samples) * 100)}%`
                                : "—"}
                            </span>
                            <span className="mono">
                              {row.passed}/{row.samples}
                            </span>
                            <span className="mono">{row.score}/100</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </details>
          </section>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          我的偏好
         ═══════════════════════════════════════════════════════════════════ */}
      {activeTab === "tips" && (
        <div
          id="settings-panel-tips"
          role="tabpanel"
          aria-labelledby="settings-tab-tips"
          className="settings-stack"
        >
          <section className="settings-card">
            <div className="settings-card-header">
              <div>
                <h2>我的角色</h2>
                <p>所有会议默认使用这个角色。会前可在「本场设置」临时更换。</p>
              </div>
            </div>
            <select className="field-select" aria-label="我的角色" style={{ maxWidth: 360 }}
              value={persisted.userRole ?? "general"}
              onChange={(event) => {
                const userRole = event.target.value as keyof typeof USER_ROLES;
                onChange((cur) => ({ ...cur, userRole }));
              }}>
              {Object.entries(USER_ROLES).map(([id, label]) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </select>
            <small className="field-hint">
              {!persisted.userRole || persisted.userRole === "general"
                ? "按会议场景和应答风格提供建议，不预设你的岗位。"
                : `话术建议将从${USER_ROLES[persisted.userRole]}的角度出发。选择「不指定角色」可恢复默认策略。`}
            </small>
          </section>

          <section className="settings-card">
            <div className="settings-card-header">
              <div>
                <h2>我的声纹</h2>
                <p>仅用于识别谁在说话，不决定话术建议的立场。</p>
              </div>
              <Badge variant={vpStatus?.ok ? "success" : "neutral"}>
                {vpStatus?.ok
                  ? `已注册 ${vpStatus.sampleCount ?? 1} 段 · ${Math.round(
                      vpStatus.totalSeconds ?? vpStatus.seconds ?? 0,
                    )}s`
                  : "未注册声纹"}
              </Badge>
            </div>

            {/* voiceprintEnabled Toggle (PRD SPK-6) */}
            <div className="settings-row">
              <div className="settings-row-info">
                <strong>线下会议启用本地声纹认「我」</strong>
                <span>
                  线上会议直接按麦克风与系统声音分轨，无需声纹；线下共用麦克风时启用此项可自动识别你的发言。
                </span>
              </div>
              <div className="settings-row-actions">
                <div className="segmented-control" role="radiogroup" aria-label="声纹开关">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={persisted.voiceprintEnabled !== false}
                    className={
                      persisted.voiceprintEnabled !== false ? "active" : ""
                    }
                    onClick={() =>
                      onChange((cur) => ({ ...cur, voiceprintEnabled: true }))
                    }
                  >
                    已开启
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={persisted.voiceprintEnabled === false}
                    className={
                      persisted.voiceprintEnabled === false ? "active" : ""
                    }
                    onClick={() =>
                      onChange((cur) => ({ ...cur, voiceprintEnabled: false }))
                    }
                  >
                    已关闭
                  </button>
                </div>
              </div>
            </div>

            {/* 20s Guided Voiceprint Recording */}
            <div
              className="card elevated"
              style={{
                padding: "14px 16px",
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <strong style={{ display: "block", fontSize: "var(--text-base)" }}>
                    {vpStatus?.ok ? "声纹样本管理与补录" : "20 秒引导式声纹录制"}
                  </strong>
                  <span className="muted-text">
                    {vpStatus?.ok
                      ? "更换麦克风或环境差异较大时，可追加录制一段以提升识别稳定度。"
                      : "使用当前所选麦克风自然朗读 20 秒，声纹仅保存在本机。"}
                  </span>
                </div>
                {!isEnrolling ? (
                  <button
                    type="button"
                    className="button primary sm"
                    disabled={!bridge}
                    onClick={() => void startGuidedEnroll()}
                  >
                    <Mic2 size={14} />
                    {vpStatus?.ok ? "补录 20 秒声纹" : "开始 20 秒录制"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button secondary sm"
                    onClick={() => void onCancelVoiceprintEnroll()}
                  >
                    <X size={14} /> 取消录制
                  </button>
                )}
              </div>

              {/* Active Guided Enrollment UI */}
              {isEnrolling && (
                <div
                  style={{
                    padding: "12px 14px",
                    borderRadius: "var(--r-sm)",
                    background: "var(--bg-surface)",
                    border: "1px solid var(--accent-border)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 8,
                        fontWeight: 600,
                      }}
                    >
                      <span className="pulse-dot" />
                      {voiceprintEnrollState.status === "starting"
                        ? "正在打开麦克风…"
                        : "正在录制声纹，请保持正常语速朗读"}
                    </span>
                    <span className="mono" style={{ fontWeight: 620, color: "var(--accent)" }}>
                      剩余 {enrollRemaining}s / {enrollTotal}s
                    </span>
                  </div>

                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.max(3, enrollPct)}%` }}
                    />
                  </div>

                  <p
                    style={{
                      margin: 0,
                      padding: "10px 12px",
                      borderRadius: "var(--r-sm)",
                      background: "var(--bg-inset)",
                      color: "var(--text-primary)",
                      fontSize: "var(--text-md)",
                      lineHeight: 1.65,
                    }}
                  >
                    {voiceprintEnrollState.prompt || DEFAULT_ENROLL_PROMPT}
                  </p>

                  {/* Live Voiceprint Enroll Volume Meter */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <span className="muted-text" style={{ fontSize: "var(--text-xs)" }}>
                      实时音量
                    </span>
                    <div className="level-bars" aria-label="声纹录制实时音量">
                      {Array.from({ length: 20 }).map((_, index) => (
                        <i
                          key={index}
                          className={
                            index / 20 < voiceprintEnrollState.level ? "on" : ""
                          }
                        />
                      ))}
                    </div>
                  </div>
                  {voiceprintEnrollState.warning && (
                    <span className="warn-text">{voiceprintEnrollState.warning}</span>
                  )}
                </div>
              )}

              {/* Enrolled Samples & Destructive Actions (via ConfirmModal) */}
              {vpStatus?.ok && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    flexWrap: "wrap",
                    paddingTop: 8,
                    borderTop: "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {vpStatus.samples?.length ? (
                      vpStatus.samples.map((sample) => (
                        <Badge key={sample.path} variant="neutral">
                          第 {sample.index} 段 · {sample.seconds}s
                        </Badge>
                      ))
                    ) : (
                      <Badge variant="neutral">
                        已保存 {vpStatus.sampleCount ?? 1} 段声纹
                      </Badge>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      className="button ghost danger xs"
                      disabled={isEnrolling || !bridge}
                      onClick={requestRemoveLastVoiceprint}
                    >
                      删除最后一段
                    </button>
                    <button
                      type="button"
                      className="button ghost danger xs"
                      disabled={isEnrolling || !bridge}
                      onClick={requestClearAllVoiceprints}
                    >
                      <Trash2 size={12} /> 全部清除
                    </button>
                  </div>
                </div>
              )}

              {vpNote && (
                <p className="muted-text" style={{ margin: 0 }}>
                  {vpNote}
                </p>
              )}
            </div>

          </section>

          <section className="settings-card">
            <div className="settings-card-header">
              <div>
                <h2>默认应答风格</h2>
                <p>
                  决定实时话术建议的措辞口吻；开会前也可在「会前准备」中仅对单场会议临时覆盖
                </p>
              </div>
              <Badge variant="accent">{activeToneMeta.short}</Badge>
            </div>

            {/* Clean Pill Grid — ZERO orphan grid hole! */}
            <div
              className="tone-pill-grid"
              role="radiogroup"
              aria-label="默认应答风格"
            >
              {RESPONSE_TONE_LIST.map((tone) => {
                const selected = (persisted.responseTone || "direct") === tone.id;
                return (
                  <button
                    key={tone.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`tone-pill ${selected ? "active" : ""}`}
                    onClick={() =>
                      onChange((cur) => ({ ...cur, responseTone: tone.id }))
                    }
                  >
                    {tone.label}
                  </button>
                );
              })}
            </div>

            <div className="card elevated" style={{ padding: "12px 14px" }}>
              <strong style={{ display: "block", fontSize: "var(--text-sm)" }}>
                {activeToneMeta.label}
              </strong>
              <p
                className="muted-text"
                style={{ margin: "4px 0 0", lineHeight: 1.55 }}
              >
                {activeToneMeta.description}
              </p>
            </div>

            {persisted.responseTone === "custom" && (
              <label className="field">
                <span>自定义风格指令</span>
                <textarea
                  className="field-textarea"
                  value={persisted.customTonePrompt || ""}
                  placeholder="例如：我是技术负责人，表达简明直接，优先指出数据一致性、性能瓶颈和排期风险，不讲客套话。"
                  onChange={(e) =>
                    onChange((cur) => ({
                      ...cur,
                      customTonePrompt: e.target.value,
                    }))
                  }
                />
                <small className="field-hint">
                  自定义风格仅影响表达语气与切入角度，事实类回答仍严格依据知识库文档。
                </small>
              </label>
            )}

            <div className="inline-notice info">
              <SlidersHorizontal size={15} />
              <span>
                无论选择哪种风格，涉及数据、报价与方案边界的事实性建议均会严格核验知识库原文，严禁编造。
              </span>
            </div>

            {/* Folded Advanced Drawer: 高级触发节奏 */}
            <label className="field">
              <span>悬浮窗默认打开形态</span>
              <select
                className="field-select"
                value={persisted.floatingPrefs?.defaultMode || "mini"}
                onChange={(e) => {
                  const defaultMode = e.target.value as "mini" | "standard" | "last";
                  onChange((cur) => ({
                    ...cur,
                    floatingPrefs: {
                      ...(cur.floatingPrefs || DEFAULT_FLOATING_PREFS),
                      defaultMode,
                    },
                  }));
                  void window.meetingCopilot
                    ?.setFloatingStrategyPreferences({ defaultMode })
                    .catch(() => undefined);
                }}
              >
                <option value="mini">迷你模式（推荐 · 省空间 + 一键胶囊）</option>
                <option value="standard">标准模式（多轮历史 + 依据展开）</option>
                <option value="last">记住上次关闭时的形态</option>
              </select>
              <small className="field-hint">
                决定每次打开悬浮窗时的初始形态；开会过程中仍可一键在迷你与标准模式之间切换。
              </small>
            </label>

            <details className="advanced-drawer">
              <summary>高级触发节奏（停顿等待与每批条数）</summary>
              <div className="advanced-drawer-body">
                <div className="settings-grid-2">
                  <label className="field">
                    <span>对方停顿触发等待</span>
                    <select
                      className="field-select"
                      value={persisted.silenceSeconds}
                      onChange={(e) =>
                        onChange((cur) => ({
                          ...cur,
                          silenceSeconds: Number(e.target.value),
                        }))
                      }
                    >
                      <option value={2}>2 秒 · 积极</option>
                      <option value={3}>3 秒 · 标准（推荐）</option>
                      <option value={5}>5 秒 · 克制</option>
                    </select>
                    <small className="field-hint">
                      对方说完并停顿达到该时长后自动触发新一轮建议（最小间隔 20 秒，会中随时可手动触发）。
                    </small>
                  </label>

                  <label className="field">
                    <span>每批建议条数上限</span>
                    <select
                      className="field-select"
                      value={persisted.suggestionCount}
                      onChange={(e) =>
                        onChange((cur) => ({
                          ...cur,
                          suggestionCount: Number(e.target.value),
                        }))
                      }
                    >
                      <option value={2}>2 条（精简易扫读）</option>
                      <option value={3}>3 条（推荐）</option>
                    </select>
                    <small className="field-hint">
                      自动建议只在需要接话时出现，通常给一条。也可手动获取建议。
                    </small>
                  </label>
                </div>
              </div>
            </details>
          </section>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          TAB 4: 数据与关于 (Storage, Audio Bytes, safeStorage Badge, Clear All, About)
         ═══════════════════════════════════════════════════════════════════ */}
      {activeTab === "data" && (
        <div
          id="settings-panel-data"
          role="tabpanel"
          aria-labelledby="settings-tab-data"
          className="settings-stack"
        >
          {/* Card 1: 本机数据与加密状态 */}
          <section className="settings-card">
            <div className="settings-card-header">
              <div>
                <h2>本机数据与存储安全</h2>
                <p>会议记录、录音与声纹全部保存在本机，不自动同步到任何第三方服务器</p>
              </div>
              {secrets ? (
                <Badge
                  variant={
                    secrets.encryptionAvailable &&
                    secrets.storageMode === "safeStorage"
                      ? "success"
                      : "warning"
                  }
                  icon={
                    secrets.encryptionAvailable &&
                    secrets.storageMode === "safeStorage" ? (
                      <Lock size={11} />
                    ) : (
                      <ShieldAlert size={11} />
                    )
                  }
                >
                  {secrets.encryptionAvailable &&
                  secrets.storageMode === "safeStorage"
                    ? "密钥已加密 (safeStorage)"
                    : "密钥明文存储（降级）"}
                </Badge>
              ) : (
                <Badge variant="neutral">仅本机存储</Badge>
              )}
            </div>

            {/* Explicit warning banner when safeStorage degrades to plaintext */}
            {secrets &&
              (!secrets.encryptionAvailable ||
                secrets.storageMode === "plaintext") && (
                <div className="inline-notice warning" role="alert">
                  <AlertTriangle size={16} />
                  <div>
                    <strong style={{ display: "block" }}>
                      系统凭据加密当前不可用，API 密钥已降级为本机明文存储
                    </strong>
                    <span style={{ fontSize: "var(--text-xs)" }}>
                      请勿将本机数据目录同步到公开网盘或共享设备；如为受限系统环境，建议定期轮换密钥。
                    </span>
                  </div>
                </div>
              )}

            <div className="settings-meta-grid">
              <div className="settings-meta-card">
                <span className="settings-meta-label">本地数据目录</span>
                <div
                  className="settings-meta-value mono truncate"
                  title={dataInfo?.root || "—"}
                  style={{ fontSize: "var(--text-sm)" }}
                >
                  {dataInfo?.root || (bridge ? "读取中…" : "浏览器演示存储")}
                </div>
              </div>

              <div className="settings-meta-card">
                <span className="settings-meta-label">会议数据库大小</span>
                <div className="settings-meta-value mono">
                  <Database size={14} style={{ color: "var(--text-muted)" }} />
                  <span>{dataInfo ? formatBytes(dataInfo.dbBytes) : "—"}</span>
                </div>
              </div>

              <div className="settings-meta-card">
                <span className="settings-meta-label">本地录音占用</span>
                <div className="settings-meta-value mono">
                  <HardDrive size={14} style={{ color: "var(--text-muted)" }} />
                  <span>
                    {dataInfo
                      ? `${formatBytes(dataInfo.audioBytes)} · ${dataInfo.audioCount} 个文件`
                      : "—"}
                  </span>
                </div>
              </div>

              <div className="settings-meta-card">
                <span className="settings-meta-label">知识库文件说明</span>
                <div
                  className="settings-meta-value muted-text"
                  style={{ fontSize: "var(--text-sm)" }}
                >
                  按路径索引，清空数据不会删除原文件
                </div>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <button
                type="button"
                className="button secondary sm"
                disabled={!bridge}
                onClick={() => void bridge?.revealDataFolder()}
              >
                <FolderOpen size={14} /> 打开数据目录
              </button>
              <button
                type="button"
                className="button ghost danger sm"
                disabled={!bridge}
                onClick={requestClearAllData}
              >
                <Trash2 size={14} /> 清空全部数据
              </button>
            </div>
          </section>

          {/* Card 2: 关于应用 */}
          <section className="settings-card">
            <div className="settings-card-header">
              <div>
                <h2>关于实时会议话术助手</h2>
                <p>面向桌面会议场景的实时转写、知识检索与话术辅助工具</p>
              </div>
              <Badge variant="accent">V{displayVersion}</Badge>
            </div>

            <div className="settings-meta-grid">
              <div className="settings-meta-card">
                <span className="settings-meta-label">软件版本</span>
                <div className="settings-meta-value mono">V{displayVersion}</div>
              </div>

              <div className="settings-meta-card">
                <span className="settings-meta-label">运行环境</span>
                <div className="settings-meta-value mono" style={{ fontSize: "var(--text-sm)" }}>
                  {appVersionInfo?.platform
                    ? `${appVersionInfo.platform} (${appVersionInfo.arch || "x64"})${
                        appVersionInfo.electronVersion
                          ? ` · Electron ${appVersionInfo.electronVersion}`
                          : ""
                      }`
                    : "Web 预览模式"}
                </div>
              </div>

              <div className="settings-meta-card">
                <span className="settings-meta-label">本地分析引擎</span>
                <div className="settings-meta-value">
                  <Badge
                    variant={runtimeStatus?.pythonReady ? "success" : "warning"}
                    dot
                  >
                    {runtimeStatus?.pythonReady
                      ? "已就绪"
                      : bridge
                        ? "未就绪"
                        : "演示模式"}
                  </Badge>
                </div>
              </div>

              <div className="settings-meta-card">
                <span className="settings-meta-label">诊断支持</span>
                <div className="settings-meta-value">
                  <button
                    type="button"
                    className="button secondary xs"
                    onClick={copyDiagnostics}
                  >
                    <Copy size={12} /> 复制诊断信息
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      <ConfirmModal
        open={Boolean(pendingConfirm)}
        title={pendingConfirm?.title || ""}
        description={pendingConfirm?.description || ""}
        detail={pendingConfirm?.detail}
        confirmLabel={pendingConfirm?.confirmLabel || "确认"}
        variant={pendingConfirm?.variant || "danger"}
        busy={confirmBusy}
        onConfirm={executePendingConfirm}
        onCancel={() => {
          if (!confirmBusy) setPendingConfirm(null);
        }}
      />
    </div>
  );
}
