import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  Eye,
  FileText,
  FolderKanban,
  FolderPlus,
  Gauge,
  Info,
  Library,
  Loader2,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  Tags,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  ConfirmModal,
  EmptyState,
  MasterDetailLayout,
} from "../components";
import type { ToastSeverity } from "../components";
import {
  formatBytes,
  formatDateParts,
  formatDuration,
  getAsrHotwordSupport,
  getAsrProviderMeta,
  getSceneMeta,
} from "../constants";
import type {
  GlossaryTerm,
  KnowledgeDocument,
  MeetingRecord,
  Project,
} from "../types";

export type KnowledgeHubTab = "projects" | "documents" | "glossary";

export interface KnowledgeHubScreenProps {
  initialTab?: KnowledgeHubTab;
  projects: Project[];
  documents: KnowledgeDocument[];
  records: MeetingRecord[];
  /** Browser demo fallback glossary terms when Electron bridge is absent. */
  demoGlossary?: GlossaryTerm[];
  asrProvider?: string;
  asrModel?: string;
  onRefresh: () => Promise<unknown>;
  onOpenMeeting: (meetingId: string) => void;
  onOpenAsrSettings?: () => void;
  onGlossaryChanged?: () => void;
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

const DEFAULT_HOTWORD_WEIGHT = 4;

const EmptyFolderIcon = ({ size }: { size?: number }) => (
  <FolderKanban size={size} />
);
const EmptySearchIcon = ({ size }: { size?: number }) => (
  <Search size={size} />
);
const EmptyTagsIcon = ({ size }: { size?: number }) => <Tags size={size} />;

export function KnowledgeHubScreen({
  initialTab = "projects",
  projects,
  documents,
  records,
  demoGlossary = [],
  asrProvider = "aliyun",
  asrModel,
  onRefresh,
  onOpenMeeting,
  onOpenAsrSettings,
  onGlossaryChanged,
  onNotify,
}: KnowledgeHubScreenProps) {
  const bridge = window.meetingCopilot;

  // Sub-tab & strictly local browsing state (NEVER mutates App.tsx meetingProjectId!)
  const [activeTab, setActiveTab] = useState<KnowledgeHubTab>(initialTab);
  const [browsingProjectId, setBrowsingProjectId] = useState<string | null>(
    () => projects[0]?.id ?? null,
  );

  // Demo-mode local overrides so web preview is fully interactive
  const [localDemoProjects, setLocalDemoProjects] = useState<Project[]>(projects);
  const [localDemoDocs, setLocalDemoDocs] = useState<KnowledgeDocument[]>(documents);
  const [localDemoGlossary, setLocalDemoGlossary] = useState<GlossaryTerm[]>(demoGlossary);
  const [localDemoProjectDocMap, setLocalDemoProjectDocMap] = useState<
    Record<string, string[]>
  >(() => {
    const map: Record<string, string[]> = {};
    for (const doc of documents) {
      if (doc.projectId) {
        map[doc.projectId] = [...(map[doc.projectId] || []), doc.id];
      }
    }
    return map;
  });

  useEffect(() => {
    if (!bridge) {
      setLocalDemoProjects(projects);
    }
  }, [bridge, projects]);

  useEffect(() => {
    if (!bridge) {
      setLocalDemoDocs(documents);
    }
  }, [bridge, documents]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const effectiveProjects = bridge ? projects : localDemoProjects;
  const effectiveDocuments = bridge ? documents : localDemoDocs;

  // Keep local browsingProjectId valid when projects list changes
  useEffect(() => {
    if (effectiveProjects.length === 0) {
      if (browsingProjectId !== null) setBrowsingProjectId(null);
      return;
    }
    if (
      !browsingProjectId ||
      !effectiveProjects.some((p) => p.id === browsingProjectId)
    ) {
      setBrowsingProjectId(effectiveProjects[0].id);
    }
  }, [effectiveProjects, browsingProjectId]);

  const browsingProject = useMemo(
    () => effectiveProjects.find((p) => p.id === browsingProjectId) || null,
    [effectiveProjects, browsingProjectId],
  );

  // Project documents state
  const [projectDocIds, setProjectDocIds] = useState<string[]>([]);
  const [projectDocsLoading, setProjectDocsLoading] = useState(false);

  // Project & global glossary state
  const [projectTerms, setProjectTerms] = useState<GlossaryTerm[]>([]);
  const [projectTermDraft, setProjectTermDraft] = useState("");
  const [projectTermSearch, setProjectTermSearch] = useState("");
  const [projectTermBusy, setProjectTermBusy] = useState(false);

  const [generalTerms, setGeneralTerms] = useState<GlossaryTerm[]>([]);
  const [generalTermDraft, setGeneralTermDraft] = useState("");
  const [generalTermSearch, setGeneralTermSearch] = useState("");
  const [generalTermBusy, setGeneralTermBusy] = useState(false);

  // Project create / rename / pick-docs modals
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectNote, setNewProjectNote] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [editingProjectName, setEditingProjectName] = useState<{
    id: string;
    value: string;
  } | null>(null);

  const [pickModalOpen, setPickModalOpen] = useState(false);
  const [pickerSelectedIds, setPickerSelectedIds] = useState<string[]>([]);
  const [pickerSearch, setPickerSearch] = useState("");
  const [savingPickedDocs, setSavingPickedDocs] = useState(false);

  // Documents tab state
  const [docSearch, setDocSearch] = useState("");
  const [docFilter, setDocFilter] = useState<"all" | "ready" | "missing">("all");
  const [renamingDoc, setRenamingDoc] = useState<{
    id: string;
    value: string;
  } | null>(null);
  const [previewDocState, setPreviewDocState] = useState<{
    name: string;
    text: string;
  } | null>(null);

  // Drag & import progress state
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);
  const [importingLabel, setImportingLabel] = useState<string | null>(null);

  // Unified destructive ConfirmModal state
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(
    null,
  );
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Hotword ASR capability
  const hotwordSupport = useMemo(
    () => getAsrHotwordSupport(asrProvider, asrModel),
    [asrProvider, asrModel],
  );
  const asrMeta = useMemo(() => getAsrProviderMeta(asrProvider), [asrProvider]);

  // Load documents linked to currently browsed project
  const loadProjectDocs = useCallback(
    async (projectId: string | null) => {
      if (!projectId) {
        setProjectDocIds([]);
        return;
      }
      if (!bridge) {
        setProjectDocIds(localDemoProjectDocMap[projectId] || []);
        return;
      }
      setProjectDocsLoading(true);
      try {
        const ids = await bridge.getProjectDocuments(projectId);
        setProjectDocIds(ids);
      } catch {
        setProjectDocIds([]);
      } finally {
        setProjectDocsLoading(false);
      }
    },
    [bridge, localDemoProjectDocMap],
  );

  useEffect(() => {
    void loadProjectDocs(browsingProjectId);
  }, [browsingProjectId, effectiveProjects, loadProjectDocs]);

  // Load project-scoped hotwords
  const reloadProjectTerms = useCallback(
    async (projectId: string | null) => {
      if (!projectId) {
        setProjectTerms([]);
        return;
      }
      if (!bridge?.listGlossaryTerms) {
        setProjectTerms(
          localDemoGlossary.filter((t) => t.projectId === projectId),
        );
        return;
      }
      try {
        const list = await bridge.listGlossaryTerms(projectId);
        setProjectTerms(list);
      } catch {
        setProjectTerms([]);
      }
    },
    [bridge, localDemoGlossary],
  );

  useEffect(() => {
    setProjectTermSearch("");
    void reloadProjectTerms(browsingProjectId);
  }, [browsingProjectId, reloadProjectTerms]);

  // Load general hotwords
  const reloadGeneralTerms = useCallback(async () => {
    if (!bridge?.listGlossaryTerms) {
      setGeneralTerms(localDemoGlossary.filter((t) => !t.projectId));
      return;
    }
    try {
      const list = await bridge.listGlossaryTerms("general");
      setGeneralTerms(list);
    } catch {
      setGeneralTerms([]);
    }
  }, [bridge, localDemoGlossary]);

  useEffect(() => {
    void reloadGeneralTerms();
  }, [reloadGeneralTerms]);

  // Escape closes preview or picker/create modals
  useEffect(() => {
    if (!previewDocState && !pickModalOpen && !createProjectOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (previewDocState) setPreviewDocState(null);
      else if (pickModalOpen) setPickModalOpen(false);
      else if (createProjectOpen) setCreateProjectOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewDocState, pickModalOpen, createProjectOpen]);

  // Derived data
  const browsingProjectDocs = useMemo(
    () => effectiveDocuments.filter((doc) => projectDocIds.includes(doc.id)),
    [effectiveDocuments, projectDocIds],
  );

  const browsingProjectMeetings = useMemo(() => {
    if (!browsingProjectId) return [];
    return records
      .filter((record) => record.projectId === browsingProjectId)
      .sort((a, b) => b.startedAt - a.startedAt);
  }, [records, browsingProjectId]);

  const missingCount = useMemo(
    () => effectiveDocuments.filter((doc) => !doc.exists).length,
    [effectiveDocuments],
  );
  const readyCount = effectiveDocuments.length - missingCount;

  const filteredDocs = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    return effectiveDocuments.filter((doc) => {
      if (docFilter === "ready" && !doc.exists) return false;
      if (docFilter === "missing" && doc.exists) return false;
      if (!q) return true;
      return (
        doc.name.toLowerCase().includes(q) ||
        (doc.path && doc.path.toLowerCase().includes(q))
      );
    });
  }, [effectiveDocuments, docFilter, docSearch]);

  const filteredPickerDocs = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return effectiveDocuments;
    return effectiveDocuments.filter(
      (doc) =>
        doc.name.toLowerCase().includes(q) ||
        (doc.path && doc.path.toLowerCase().includes(q)),
    );
  }, [effectiveDocuments, pickerSearch]);

  const filteredProjectTerms = useMemo(() => {
    const q = projectTermSearch.trim().toLowerCase();
    if (!q) return projectTerms;
    return projectTerms.filter((t) => t.term.toLowerCase().includes(q));
  }, [projectTerms, projectTermSearch]);

  const filteredGeneralTerms = useMemo(() => {
    const q = generalTermSearch.trim().toLowerCase();
    if (!q) return generalTerms;
    return generalTerms.filter((t) => t.term.toLowerCase().includes(q));
  }, [generalTerms, generalTermSearch]);

  // Execute confirmed destructive action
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

  // ── Project CRUD ──────────────────────────────────────────────────────────
  async function handleCreateProject() {
    const name = newProjectName.trim();
    if (!name || creatingProject) return;
    setCreatingProject(true);
    try {
      if (bridge) {
        const created = await bridge.saveProject({
          name,
          note: newProjectNote.trim(),
        });
        setNewProjectName("");
        setNewProjectNote("");
        setCreateProjectOpen(false);
        await onRefresh();
        setBrowsingProjectId(created.id);
        onNotify(`已创建项目「${name}」`, "success");
      } else {
        const now = Date.now();
        const created: Project = {
          id: `demo-proj-${now}`,
          name,
          note: newProjectNote.trim(),
          createdAt: now,
          updatedAt: now,
          documentCount: 0,
          meetingCount: 0,
        };
        setLocalDemoProjects((prev) => [created, ...prev]);
        setNewProjectName("");
        setNewProjectNote("");
        setCreateProjectOpen(false);
        setBrowsingProjectId(created.id);
        onNotify(`已创建演示项目「${name}」`, "success");
      }
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "创建项目失败",
        "error",
      );
    } finally {
      setCreatingProject(false);
    }
  }

  async function commitProjectRename() {
    if (!editingProjectName) return;
    const name = editingProjectName.value.trim();
    const targetId = editingProjectName.id;
    setEditingProjectName(null);
    if (!name) return;
    try {
      if (bridge) {
        await bridge.saveProject({ id: targetId, name });
        await onRefresh();
      } else {
        setLocalDemoProjects((prev) =>
          prev.map((p) => (p.id === targetId ? { ...p, name } : p)),
        );
      }
      onNotify(`项目已重命名为「${name}」`, "success");
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "重命名项目失败",
        "error",
      );
    }
  }

  function requestDeleteProject(project: Project) {
    setPendingConfirm({
      title: `删除项目「${project.name}」？`,
      description:
        "删除项目将移除该项目空间及其专属热词配置，无法撤销。",
      detail:
        "知识库中的原始文档与历史会议记录均会完好保留，不会删除磁盘文件。",
      confirmLabel: "确认删除项目",
      variant: "danger",
      action: async () => {
        try {
          if (bridge) {
            await bridge.deleteProject(project.id);
            await onRefresh();
          } else {
            setLocalDemoProjects((prev) =>
              prev.filter((p) => p.id !== project.id),
            );
            setLocalDemoGlossary((prev) =>
              prev.filter((t) => t.projectId !== project.id),
            );
          }
          if (browsingProjectId === project.id) {
            setBrowsingProjectId(null);
          }
          onGlossaryChanged?.();
          onNotify(
            `已删除项目「${project.name}」（知识库文档与历史会议已保留）`,
            "info",
          );
        } catch (error) {
          onNotify(
            error instanceof Error ? error.message : "删除项目失败",
            "error",
          );
        }
      },
    });
  }

  // ── Project Document Linking & Importing ──────────────────────────────────
  function openPickDocsModal() {
    setPickerSelectedIds([...projectDocIds]);
    setPickerSearch("");
    setPickModalOpen(true);
  }

  function togglePickerDoc(docId: string) {
    setPickerSelectedIds((prev) =>
      prev.includes(docId)
        ? prev.filter((id) => id !== docId)
        : [...prev, docId],
    );
  }

  async function savePickedDocs() {
    if (!browsingProjectId || savingPickedDocs) return;
    setSavingPickedDocs(true);
    try {
      if (bridge) {
        await bridge.setProjectDocuments(browsingProjectId, pickerSelectedIds);
        setProjectDocIds(pickerSelectedIds);
        setPickModalOpen(false);
        await onRefresh();
      } else {
        setLocalDemoProjectDocMap((prev) => ({
          ...prev,
          [browsingProjectId]: pickerSelectedIds,
        }));
        setProjectDocIds(pickerSelectedIds);
        setLocalDemoProjects((prev) =>
          prev.map((p) =>
            p.id === browsingProjectId
              ? { ...p, documentCount: pickerSelectedIds.length }
              : p,
          ),
        );
        setPickModalOpen(false);
      }
      onNotify(
        `已更新项目可用资料（共 ${pickerSelectedIds.length} 份）`,
        "success",
      );
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "更新项目资料失败",
        "error",
      );
    } finally {
      setSavingPickedDocs(false);
    }
  }

  async function removeDocFromProject(doc: KnowledgeDocument) {
    if (!browsingProjectId) return;
    const nextIds = projectDocIds.filter((id) => id !== doc.id);
    try {
      if (bridge) {
        setProjectDocIds(nextIds);
        await bridge.setProjectDocuments(browsingProjectId, nextIds);
        await onRefresh();
      } else {
        setLocalDemoProjectDocMap((prev) => ({
          ...prev,
          [browsingProjectId]: nextIds,
        }));
        setProjectDocIds(nextIds);
        setLocalDemoProjects((prev) =>
          prev.map((p) =>
            p.id === browsingProjectId
              ? { ...p, documentCount: nextIds.length }
              : p,
          ),
        );
      }
      onNotify(
        `已从本项目移出「${doc.name}」（原文档保留在全部文档中）`,
        "info",
      );
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "移出文档失败",
        "error",
      );
    }
  }

  // Unified import runner with loading indicator
  async function runImport(
    label: string,
    targetProjectId: string | null,
    runner: () => Promise<{
      added: number;
      discoveredCount?: number;
      errors?: Array<{ name: string; message: string }>;
    }>,
    emptyHint: string,
  ) {
    if (!bridge) {
      onNotify("桌面服务未连接，Web 预览模式下无法读取本地文件", "warning");
      return;
    }
    if (importingLabel) return;
    setImportingLabel(label);
    try {
      const result = await runner();
      await onRefresh();
      if (targetProjectId) {
        const updatedIds = await bridge.getProjectDocuments(targetProjectId);
        if (browsingProjectId === targetProjectId) {
          setProjectDocIds(updatedIds);
        }
      }
      if (result.errors?.length) {
        const first = result.errors[0];
        onNotify(
          `已加入 ${result.added} 份，${result.errors.length} 份未导入：${first.name}（${first.message}）`,
          "warning",
        );
      } else if (result.added > 0) {
        const scanned =
          result.discoveredCount && result.discoveredCount > result.added
            ? `（扫描了 ${result.discoveredCount} 个文件）`
            : "";
        onNotify(
          targetProjectId
            ? `已导入 ${result.added} 份文档并关联到本项目${scanned}`
            : `已成功导入 ${result.added} 份文档${scanned}`,
          "success",
        );
      } else {
        onNotify(emptyHint, "info");
      }
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "导入文档失败",
        "error",
      );
    } finally {
      setImportingLabel(null);
    }
  }

  function handleImportFiles(targetProjectId: string | null) {
    void runImport(
      "正在导入所选文档…",
      targetProjectId,
      () => bridge!.pickDocuments(targetProjectId ?? undefined),
      "没有新增文档（可能已取消、已存在或格式不支持）",
    );
  }

  function handleImportFolder(targetProjectId: string | null) {
    void runImport(
      "正在递归扫描并导入文件夹…",
      targetProjectId,
      () => bridge!.pickDocumentFolder(targetProjectId ?? undefined),
      "文件夹内未发现支持的新文档（支持 .md / .txt / .docx / .pdf）",
    );
  }

  // Drag & drop handlers
  const dragTargetProjectId =
    activeTab === "projects" && browsingProject ? browsingProject.id : null;
  const canAcceptDrop =
    activeTab === "documents" ||
    (activeTab === "projects" && Boolean(browsingProject));

  function handleDragEnter(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!canAcceptDrop) return;
    dragCounterRef.current += 1;
    if (!isDragging) setIsDragging(true);
  }

  function handleDragOver(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
  }

  function handleDragLeave(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  }

  function handleDrop(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);
    if (!canAcceptDrop) return;
    if (!bridge) {
      onNotify("桌面服务未连接，无法导入拖拽文件", "warning");
      return;
    }
    const files = Array.from(event.dataTransfer.files || []);
    if (!files.length) return;
    const filePaths = files
      .map((file) => {
        if (bridge.getPathForFile) {
          const p = bridge.getPathForFile(file);
          if (p) return p;
        }
        return (file as unknown as { path?: string }).path || "";
      })
      .filter(Boolean);

    if (!filePaths.length) {
      onNotify("未能获取拖拽文件路径，请点击「导入文件」按钮选择", "warning");
      return;
    }

    void runImport(
      `正在导入 ${filePaths.length} 个拖拽项…`,
      dragTargetProjectId,
      () => bridge.addDocumentPaths(filePaths, dragTargetProjectId ?? undefined),
      "未导入新文档（可能已存在或不包含支持的文档格式）",
    );
  }

  // ── Document Operations (Tab 2 & Preview) ─────────────────────────────────
  async function commitDocRename() {
    if (!renamingDoc) return;
    const nextName = renamingDoc.value.trim();
    const targetId = renamingDoc.id;
    setRenamingDoc(null);
    if (!nextName) return;
    try {
      if (bridge) {
        await bridge.renameDocument(targetId, nextName);
        await onRefresh();
      } else {
        setLocalDemoDocs((prev) =>
          prev.map((d) => (d.id === targetId ? { ...d, name: nextName } : d)),
        );
      }
      onNotify("已重命名（磁盘上的原文件未改动）", "success");
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "重命名文档失败",
        "error",
      );
    }
  }

  async function handlePreviewDoc(doc: KnowledgeDocument) {
    if (!doc.exists) return;
    if (!bridge) {
      setPreviewDocState({
        name: doc.name,
        text: `（Web 预览演示内容）\n\n文档：${doc.name}\n路径：${doc.path}\n大小：${formatBytes(doc.size)}\n\n本应用采用纯本地关键词检索（BM25 + 中文切词），开会时实时匹配与当前对话相关的证据段落。`,
      });
      return;
    }
    try {
      const result = await bridge.previewDocument(doc.path);
      if (result.ok) {
        setPreviewDocState({ name: doc.name, text: result.text || "" });
      } else {
        onNotify(result.message || "无法预览该文档", "warning");
      }
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "预览文档失败",
        "error",
      );
    }
  }

  function requestDeleteDoc(doc: KnowledgeDocument) {
    setPendingConfirm({
      title: `从知识库移除「${doc.name}」？`,
      description:
        "移除后该文档将不再参与后续会议检索，且会从所有项目的可用资料列表中移出。",
      detail: "仅删除知识库索引记录，磁盘上的原始文件不会被删除。",
      confirmLabel: "确认移除",
      variant: "danger",
      action: async () => {
        try {
          if (bridge) {
            await bridge.removeDocument(doc.id);
            await onRefresh();
          } else {
            setLocalDemoDocs((prev) => prev.filter((d) => d.id !== doc.id));
            setLocalDemoProjectDocMap((prev) => {
              const next: Record<string, string[]> = {};
              for (const [pid, ids] of Object.entries(prev)) {
                next[pid] = ids.filter((id) => id !== doc.id);
              }
              return next;
            });
          }
          onNotify(`已移除「${doc.name}」（原文件保留在磁盘上）`, "info");
        } catch (error) {
          onNotify(
            error instanceof Error ? error.message : "移除文档失败",
            "error",
          );
        }
      },
    });
  }

  function requestClearMissingDocs() {
    if (missingCount === 0) return;
    setPendingConfirm({
      title: `清空全部 ${missingCount} 份已失效文档？`,
      description:
        "这些文档的磁盘源文件已被移动或删除，当前无法参与会议检索。",
      detail: "清空后将从知识库与关联项目中移除它们的失效索引记录。",
      confirmLabel: `清空 ${missingCount} 份失效文档`,
      variant: "danger",
      action: async () => {
        try {
          if (bridge) {
            if (bridge.clearMissingDocuments) {
              const res = await bridge.clearMissingDocuments();
              await onRefresh();
              onNotify(
                `已清空 ${res.removedCount ?? missingCount} 份失效文档`,
                "success",
              );
            } else {
              const missingDocs = effectiveDocuments.filter((d) => !d.exists);
              for (const doc of missingDocs) {
                await bridge.removeDocument(doc.id);
              }
              await onRefresh();
              onNotify(`已清空 ${missingDocs.length} 份失效文档`, "success");
            }
          } else {
            setLocalDemoDocs((prev) => prev.filter((d) => d.exists));
            onNotify(`已清空 ${missingCount} 份失效文档`, "success");
          }
          if (docFilter === "missing") setDocFilter("all");
        } catch (error) {
          onNotify(
            error instanceof Error ? error.message : "清空失效文档失败",
            "error",
          );
        }
      },
    });
  }

  // ── Glossary CRUD (Hardcoded weight = 4, ConfirmModal on delete) ──────────
  async function handleAddTerm(scope: "general" | string) {
    const isGeneral = scope === "general";
    const raw = isGeneral ? generalTermDraft : projectTermDraft;
    const term = raw.trim();
    if (!term) return;

    if (isGeneral) setGeneralTermBusy(true);
    else setProjectTermBusy(true);

    try {
      if (bridge?.saveGlossaryTerm) {
        await bridge.saveGlossaryTerm({
          term,
          weight: DEFAULT_HOTWORD_WEIGHT,
          projectId: isGeneral ? null : scope,
        });
        if (isGeneral) {
          setGeneralTermDraft("");
          await reloadGeneralTerms();
        } else {
          setProjectTermDraft("");
          await reloadProjectTerms(scope);
        }
      } else {
        const now = Date.now();
        const item: GlossaryTerm = {
          id: `demo-term-${now}`,
          term,
          weight: DEFAULT_HOTWORD_WEIGHT,
          projectId: isGeneral ? null : scope,
          note: "",
          createdAt: now,
          updatedAt: now,
          scope: isGeneral ? "general" : "project",
        };
        setLocalDemoGlossary((prev) => [item, ...prev]);
        if (isGeneral) setGeneralTermDraft("");
        else setProjectTermDraft("");
      }
      onGlossaryChanged?.();
      onNotify(`已添加热词「${term}」`, "success");
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : "添加热词失败",
        "error",
      );
    } finally {
      if (isGeneral) setGeneralTermBusy(false);
      else setProjectTermBusy(false);
    }
  }

  function requestDeleteTerm(item: GlossaryTerm, scope: "general" | string) {
    const isGeneral = scope === "general";
    setPendingConfirm({
      title: `删除热词「${item.term}」？`,
      description: isGeneral
        ? "删除后，后续所有会议将不再自动加载该通用热词。"
        : "删除后，该项目下的后续会议将不再自动加载该专属热词。",
      confirmLabel: "确认删除",
      variant: "danger",
      action: async () => {
        try {
          if (bridge?.deleteGlossaryTerm) {
            await bridge.deleteGlossaryTerm(item.id);
            if (isGeneral) await reloadGeneralTerms();
            else await reloadProjectTerms(scope);
          } else {
            setLocalDemoGlossary((prev) =>
              prev.filter((t) => t.id !== item.id),
            );
          }
          onGlossaryChanged?.();
          onNotify(`已删除热词「${item.term}」`, "info");
        } catch (error) {
          onNotify(
            error instanceof Error ? error.message : "删除热词失败",
            "error",
          );
        }
      },
    });
  }

  // Render helper for inline hotword capability banner
  function renderHotwordBanner(compact = false) {
    const modelSuffix =
      asrProvider === "aliyun" && asrModel ? ` · ${asrModel}` : "";
    return (
      <div
        className={`inline-notice ${hotwordSupport.supported ? "info" : "warning"}`}
        role="status"
        style={{ alignItems: "center", justifyContent: "space-between", gap: 12 }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0 }}>
          {hotwordSupport.supported ? (
            <Info size={15} />
          ) : (
            <AlertTriangle size={15} />
          )}
          <div style={{ minWidth: 0 }}>
            <strong style={{ display: "block", fontSize: "var(--text-sm)" }}>
              {hotwordSupport.supported
                ? `当前语音转写（${asrMeta.shortLabel}${modelSuffix}）支持云端热词自动同步`
                : `当前语音转写（${asrMeta.shortLabel}${modelSuffix}）暂不支持本地热词下发`}
            </strong>
            {!compact && (
              <span style={{ display: "block", marginTop: 2, fontSize: "var(--text-xs)" }}>
                {hotwordSupport.note}
              </span>
            )}
          </div>
        </div>
        {!hotwordSupport.supported && onOpenAsrSettings && (
          <button
            type="button"
            className="button secondary xs"
            onClick={onOpenAsrSettings}
          >
            切换转写服务
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className="page knowledge-hub-page"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && canAcceptDrop && (
        <div className="knowledge-drag-overlay">
          <UploadCloud size={42} />
          <strong>
            {dragTargetProjectId && browsingProject
              ? `释放以导入文档到项目「${browsingProject.name}」`
              : "释放以导入文档或整个文件夹"}
          </strong>
          <span>
            自动扫描 .md、.txt、.docx、.pdf 并建立本地检索索引
          </span>
        </div>
      )}

      {/* Page Header + 3-Sub-Tab Strip */}
      <header className="page-header">
        <div className="page-header-copy">
          <h1>知识与项目</h1>
          <p>
            管理项目专属资料、全局证据文档与语音识别热词。浏览项目不会影响进行中或待开始的会议。
          </p>
        </div>

        <div className="page-heading-actions">
          <div
            className="tab-strip"
            role="tablist"
            aria-label="知识与项目分类"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "projects"}
              className={activeTab === "projects" ? "active" : ""}
              onClick={() => setActiveTab("projects")}
            >
              <FolderKanban size={14} />
              <span>项目空间</span>
              <span className="count-pill">{effectiveProjects.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "documents"}
              className={activeTab === "documents" ? "active" : ""}
              onClick={() => setActiveTab("documents")}
            >
              <Library size={14} />
              <span>全部文档</span>
              <span className="count-pill">{effectiveDocuments.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "glossary"}
              className={activeTab === "glossary" ? "active" : ""}
              onClick={() => setActiveTab("glossary")}
            >
              <Tags size={14} />
              <span>通用热词</span>
              <span className="count-pill">{generalTerms.length}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Import Progress Banner */}
      {importingLabel && (
        <div
          className="inline-notice info"
          role="status"
          style={{ marginBottom: 16, alignItems: "center" }}
        >
          <Loader2 size={15} className="spin" />
          <span>{importingLabel}</span>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          TAB 1: 项目空间 (Projects Master-Detail + Docs + Project Hotwords + Linked Meetings)
         ═══════════════════════════════════════════════════════════════════ */}
      {activeTab === "projects" && (
        <div role="tabpanel" aria-label="项目空间">
          <MasterDetailLayout
            sidebarWidth={276}
            sidebarHeader={
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <FolderKanban size={15} />
                  <strong style={{ fontSize: "var(--text-sm)" }}>项目列表</strong>
                  <span className="count-pill">{effectiveProjects.length}</span>
                </div>
                <button
                  type="button"
                  className="button primary xs"
                  onClick={() => {
                    setNewProjectName("");
                    setNewProjectNote("");
                    setCreateProjectOpen(true);
                  }}
                >
                  <Plus size={13} /> 新建
                </button>
              </>
            }
            sidebarContent={
              effectiveProjects.length === 0 ? (
                <div style={{ padding: "24px 12px", textAlign: "center" }}>
                  <p className="muted-text" style={{ marginBottom: 12 }}>
                    还没有创建项目空间
                  </p>
                  <button
                    type="button"
                    className="button secondary sm"
                    onClick={() => {
                      setNewProjectName("");
                      setNewProjectNote("");
                      setCreateProjectOpen(true);
                    }}
                  >
                    <Plus size={13} /> 新建第一个项目
                  </button>
                </div>
              ) : (
                effectiveProjects.map((project) => {
                  const isActive = project.id === browsingProjectId;
                  return (
                    <button
                      key={project.id}
                      type="button"
                      className={`master-item ${isActive ? "active" : ""}`}
                      onClick={() => setBrowsingProjectId(project.id)}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <strong
                          className="truncate"
                          style={{
                            display: "block",
                            fontSize: "var(--text-base)",
                            fontWeight: 580,
                          }}
                        >
                          {project.name}
                        </strong>
                        <span
                          style={{
                            display: "block",
                            marginTop: 2,
                            fontSize: "var(--text-xs)",
                            color: "var(--text-muted)",
                          }}
                        >
                          {project.documentCount} 份文档 · {project.meetingCount} 场会议
                        </span>
                      </div>
                    </button>
                  );
                })
              )
            }
            detailContent={
              !browsingProject ? (
                <EmptyState
                  icon={EmptyFolderIcon}
                  title={
                    effectiveProjects.length === 0
                      ? "开始创建你的第一个项目空间"
                      : "请在左侧选择一个项目"
                  }
                  detail="为项目归集专属参考资料与专有名词热词。开会选择该项目时，仅检索项目资料并自动叠加项目热词。"
                  action={
                    effectiveProjects.length === 0 ? (
                      <button
                        type="button"
                        className="button primary"
                        onClick={() => {
                          setNewProjectName("");
                          setNewProjectNote("");
                          setCreateProjectOpen(true);
                        }}
                      >
                        <Plus size={15} /> 新建项目
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
                  {/* Project Header */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      justifyContent: "space-between",
                      gap: 12,
                      paddingBottom: 14,
                      borderBottom: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      {editingProjectName?.id === browsingProject.id ? (
                        <form
                          className="rename-form"
                          style={{ maxWidth: 420, padding: 0 }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            void commitProjectRename();
                          }}
                        >
                          <input
                            autoFocus
                            value={editingProjectName.value}
                            onChange={(e) =>
                              setEditingProjectName({
                                ...editingProjectName,
                                value: e.target.value,
                              })
                            }
                            onBlur={() => void commitProjectRename()}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") setEditingProjectName(null);
                            }}
                          />
                          <button type="submit" className="button primary xs">
                            保存
                          </button>
                        </form>
                      ) : (
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            flexWrap: "wrap",
                          }}
                        >
                          <h2 style={{ margin: 0 }}>{browsingProject.name}</h2>
                          <button
                            type="button"
                            className="icon-btn"
                            title="重命名项目"
                            aria-label="重命名项目"
                            onClick={() =>
                              setEditingProjectName({
                                id: browsingProject.id,
                                value: browsingProject.name,
                              })
                            }
                          >
                            <Pencil size={13} />
                          </button>
                        </div>
                      )}
                      {browsingProject.note && (
                        <p
                          className="muted-text"
                          style={{ margin: "6px 0 0" }}
                        >
                          {browsingProject.note}
                        </p>
                      )}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 6,
                          marginTop: 10,
                        }}
                      >
                        <Badge variant="neutral">
                          {browsingProjectDocs.length} 份资料
                        </Badge>
                        <Badge variant="neutral">
                          {projectTerms.length} 个项目热词
                        </Badge>
                        <Badge variant="neutral">
                          {browsingProjectMeetings.length} 场关联会议
                        </Badge>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="button ghost danger sm"
                      onClick={() => requestDeleteProject(browsingProject)}
                    >
                      <Trash2 size={13} /> 删除项目
                    </button>
                  </div>

                  {/* Section 1: Project Documents */}
                  <section>
                    <div className="section-heading" style={{ flexWrap: "wrap" }}>
                      <div>
                        <h3 style={{ margin: 0 }}>项目资料</h3>
                        <p>
                          开会绑定本项目时默认检索这些文档，支持直接拖拽文件到本页导入
                        </p>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="button secondary sm"
                          onClick={openPickDocsModal}
                        >
                          <Library size={13} /> 从文档库挑选
                        </button>
                        <button
                          type="button"
                          className="button secondary sm"
                          disabled={Boolean(importingLabel)}
                          onClick={() => handleImportFolder(browsingProject.id)}
                        >
                          <FolderPlus size={13} /> 导入文件夹
                        </button>
                        <button
                          type="button"
                          className="button primary sm"
                          disabled={Boolean(importingLabel)}
                          onClick={() => handleImportFiles(browsingProject.id)}
                        >
                          <Plus size={13} /> 导入文件
                        </button>
                      </div>
                    </div>

                    {projectDocsLoading ? (
                      <div
                        className="muted-text"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          padding: "16px 0",
                        }}
                      >
                        <Loader2 size={14} className="spin" /> 正在加载项目资料…
                      </div>
                    ) : browsingProjectDocs.length === 0 ? (
                      <div className="knowledge-empty-dropzone" style={{ padding: "24px 16px" }}>
                        <BookOpen size={24} />
                        <strong style={{ color: "var(--text-primary)", fontSize: "var(--text-base)" }}>
                          本项目暂未关联资料
                        </strong>
                        <span className="muted-text">
                          可从全局文档库勾选，或直接拖入 .md / .txt / .docx / .pdf 文档
                        </span>
                      </div>
                    ) : (
                      <div className="card" style={{ overflow: "hidden" }}>
                        {browsingProjectDocs.map((doc) => (
                          <div
                            key={doc.id}
                            className={`knowledge-doc-row ${doc.exists ? "" : "missing"}`}
                          >
                            <FileText
                              size={16}
                              style={{ color: "var(--text-muted)", flexShrink: 0 }}
                            />
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <strong
                                className="doc-name truncate"
                                style={{
                                  display: "block",
                                  fontSize: "var(--text-base)",
                                  fontWeight: 560,
                                }}
                              >
                                {doc.name}
                              </strong>
                              <span
                                className="truncate"
                                title={doc.path}
                                style={{
                                  display: "block",
                                  fontSize: "var(--text-xs)",
                                  color: "var(--text-muted)",
                                }}
                              >
                                {doc.exists ? formatBytes(doc.size) : "源文件不可访问"} · {doc.path}
                              </span>
                            </div>
                            <Badge variant={doc.exists ? "success" : "warning"}>
                              {doc.exists ? "可检索" : "已失效"}
                            </Badge>
                            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                              <button
                                type="button"
                                className="button ghost xs"
                                disabled={!doc.exists}
                                title={
                                  doc.exists
                                    ? "预览文档内容"
                                    : "源文件已移动或删除，无法预览"
                                }
                                onClick={() => void handlePreviewDoc(doc)}
                              >
                                <Eye size={12} /> 预览
                              </button>
                              <button
                                type="button"
                                className="button ghost danger xs"
                                title="从本项目移出（保留在全部文档中）"
                                onClick={() => void removeDocFromProject(doc)}
                              >
                                <X size={13} /> 移出
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Section 2: Project Hotwords (Right Inside the Project!) */}
                  <section>
                    <div className="section-heading" style={{ flexWrap: "wrap" }}>
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <h3 style={{ margin: 0 }}>项目专属热词</h3>
                          <Badge
                            variant={hotwordSupport.supported ? "success" : "warning"}
                            title={hotwordSupport.note}
                          >
                            {hotwordSupport.supported
                              ? `已支持 (${asrMeta.shortLabel})`
                              : `当前转写不支持热词`}
                          </Badge>
                        </div>
                        <p>
                          绑定本项目开会时自动叠加通用热词，同名以项目热词为准
                        </p>
                      </div>
                    </div>

                    {!hotwordSupport.supported && (
                      <div style={{ marginBottom: 10 }}>
                        {renderHotwordBanner(true)}
                      </div>
                    )}

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleAddTerm(browsingProject.id);
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        marginBottom: 12,
                      }}
                    >
                      <input
                        className="field-input"
                        style={{ flex: 1 }}
                        value={projectTermDraft}
                        maxLength={24}
                        placeholder="输入项目专有名词、产品代号或客户简称，按回车添加"
                        onChange={(e) => setProjectTermDraft(e.target.value)}
                        disabled={projectTermBusy}
                      />
                      <button
                        type="submit"
                        className="button primary sm"
                        disabled={projectTermBusy || !projectTermDraft.trim()}
                      >
                        <Plus size={14} /> 添加热词
                      </button>
                    </form>

                    {projectTerms.length > 6 && (
                      <div style={{ marginBottom: 10 }}>
                        <div className="search-box" style={{ width: "100%", maxWidth: 320 }}>
                          <Search size={14} />
                          <input
                            placeholder="筛选本项目热词…"
                            value={projectTermSearch}
                            onChange={(e) => setProjectTermSearch(e.target.value)}
                          />
                          {projectTermSearch && (
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label="清空搜索"
                              onClick={() => setProjectTermSearch("")}
                            >
                              <X size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {projectTerms.length === 0 ? (
                      <p className="muted-text" style={{ margin: "4px 0 0" }}>
                        尚未录入本项目热词，可录入易被误识别的业务术语或缩写。
                      </p>
                    ) : filteredProjectTerms.length === 0 ? (
                      <p className="muted-text">
                        未找到匹配「{projectTermSearch}」的热词
                      </p>
                    ) : (
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 8,
                        }}
                      >
                        {filteredProjectTerms.map((item) => (
                          <span
                            key={item.id}
                            className="status-pill"
                            style={{ paddingRight: 4 }}
                          >
                            <Tags size={12} style={{ color: "var(--accent)" }} />
                            <span style={{ color: "var(--text-primary)", fontWeight: 560 }}>
                              {item.term}
                            </span>
                            <button
                              type="button"
                              className="button ghost danger xs"
                              style={{
                                height: 20,
                                minWidth: 20,
                                padding: "0 4px",
                                borderRadius: "var(--r-pill)",
                              }}
                              aria-label={`删除热词 ${item.term}`}
                              title={`删除「${item.term}」`}
                              onClick={() =>
                                requestDeleteTerm(item, browsingProject.id)
                              }
                            >
                              <X size={12} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Section 3: Clickable Linked Meetings */}
                  <section>
                    <div className="section-heading">
                      <div>
                        <h3 style={{ margin: 0 }}>关联会议</h3>
                        <p>归属到本项目的历史与进行中会议，点击直接打开</p>
                      </div>
                    </div>

                    {browsingProjectMeetings.length === 0 ? (
                      <p className="muted-text" style={{ margin: "4px 0 0" }}>
                        暂无关联会议。新建会议时选择该项目即可自动归档到这里。
                      </p>
                    ) : (
                      <div className="card" style={{ padding: "4px 14px" }}>
                        {browsingProjectMeetings.map((record) => {
                          const dateParts = formatDateParts(record.startedAt);
                          const sceneMeta = getSceneMeta(record.scene);
                          return (
                            <button
                              key={record.id}
                              type="button"
                              className="meeting-row"
                              onClick={() => onOpenMeeting(record.id)}
                            >
                              <div className="meeting-date quiet">
                                <strong>{dateParts.day}</strong>
                                <small>{dateParts.month}</small>
                              </div>
                              <div className="meeting-row-main">
                                <strong>{record.title || "未命名会议"}</strong>
                                <small>
                                  {dateParts.time} · {formatDuration(record)}
                                </small>
                              </div>
                              <div className="meeting-row-tail">
                                <Badge variant="neutral">{sceneMeta.short}</Badge>
                                {record.status === "active" && (
                                  <Badge variant="danger" dot>
                                    进行中
                                  </Badge>
                                )}
                                {record.status === "interrupted" && (
                                  <Badge variant="warning">异常中断</Badge>
                                )}
                                <ArrowUpRight size={14} />
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </div>
              )
            }
          />
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          TAB 2: 全部文档 (Global Document Library)
         ═══════════════════════════════════════════════════════════════════ */}
      {activeTab === "documents" && (
        <div
          role="tabpanel"
          aria-label="全部文档"
          style={{ display: "flex", flexDirection: "column", gap: 16 }}
        >
          {/* Accurate 3-Card Summary */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 12,
            }}
          >
            <div className="settings-meta-card">
              <span className="settings-meta-label">已登记文档</span>
              <div className="settings-meta-value">
                <Library size={16} style={{ color: "var(--accent)" }} />
                <strong>{effectiveDocuments.length} 份</strong>
                <span className="muted-text">按路径索引，不复制原文件</span>
              </div>
            </div>

            <div className="settings-meta-card">
              <span className="settings-meta-label">检索方式</span>
              <div className="settings-meta-value">
                <Gauge size={16} style={{ color: "var(--status-info)" }} />
                <strong>本地关键词检索（BM25 + 中文切词）</strong>
              </div>
            </div>

            <div className="settings-meta-card">
              <span className="settings-meta-label">文件可用性</span>
              <div className="settings-meta-value">
                {missingCount > 0 ? (
                  <>
                    <ShieldAlert
                      size={16}
                      style={{ color: "var(--status-warning)" }}
                    />
                    <strong style={{ color: "var(--status-warning)" }}>
                      {missingCount} 份已失效
                    </strong>
                    <span className="muted-text">源文件已移动或删除</span>
                  </>
                ) : (
                  <>
                    <Check
                      size={16}
                      style={{ color: "var(--status-success)" }}
                    />
                    <strong style={{ color: "var(--status-success)" }}>
                      全部可用
                    </strong>
                    <span className="muted-text">所有路径校验正常</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Main Document Library Card */}
          <div className="card" style={{ overflow: "hidden" }}>
            <div className="knowledge-toolbar">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  flex: 1,
                  minWidth: 0,
                }}
              >
                <div className="search-box" style={{ flex: "1 1 220px", maxWidth: 340 }}>
                  <Search size={14} />
                  <input
                    placeholder="搜索文档名称或路径…"
                    value={docSearch}
                    onChange={(e) => setDocSearch(e.target.value)}
                  />
                  {docSearch && (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="清空搜索"
                      onClick={() => setDocSearch("")}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className={`filter-pill ${docFilter === "all" ? "active" : ""}`}
                    onClick={() => setDocFilter("all")}
                  >
                    全部 ({effectiveDocuments.length})
                  </button>
                  <button
                    type="button"
                    className={`filter-pill ${docFilter === "ready" ? "active" : ""}`}
                    onClick={() => setDocFilter("ready")}
                  >
                    可检索 ({readyCount})
                  </button>
                  {missingCount > 0 && (
                    <button
                      type="button"
                      className={`filter-pill warn ${docFilter === "missing" ? "active" : ""}`}
                      onClick={() => setDocFilter("missing")}
                    >
                      已失效 ({missingCount})
                    </button>
                  )}
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {missingCount > 0 && (
                  <button
                    type="button"
                    className="button ghost danger sm"
                    onClick={requestClearMissingDocs}
                  >
                    <Trash2 size={13} /> 清空失效文档 ({missingCount})
                  </button>
                )}
                <button
                  type="button"
                  className="button secondary sm"
                  disabled={Boolean(importingLabel)}
                  onClick={() => handleImportFolder(null)}
                >
                  <FolderPlus size={14} /> 导入文件夹
                </button>
                <button
                  type="button"
                  className="button primary sm"
                  disabled={Boolean(importingLabel)}
                  onClick={() => handleImportFiles(null)}
                >
                  <Plus size={14} /> 导入文件
                </button>
              </div>
            </div>

            {effectiveDocuments.length === 0 ? (
              <div style={{ padding: 20 }}>
                <div className="knowledge-empty-dropzone">
                  <UploadCloud size={36} />
                  <strong style={{ color: "var(--text-primary)", fontSize: "var(--text-md)" }}>
                    知识库还没有文档
                  </strong>
                  <span className="muted-text">
                    点击右上角「导入文件 / 导入文件夹」，或直接将文件拖拽到本页面。支持 .md / .txt / .docx / .pdf。
                  </span>
                </div>
              </div>
            ) : filteredDocs.length === 0 ? (
              <EmptyState
                icon={EmptySearchIcon}
                title="没有找到匹配的文档"
                detail="请尝试更换搜索关键词或切换文档状态筛选。"
                action={
                  docSearch ? (
                    <button
                      type="button"
                      className="button secondary sm"
                      onClick={() => setDocSearch("")}
                    >
                      清空搜索
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <div>
                {filteredDocs.map((doc) => (
                  <div
                    key={doc.id}
                    className={`knowledge-doc-row ${doc.exists ? "" : "missing"}`}
                  >
                    <FileText
                      size={17}
                      style={{ color: "var(--text-muted)", flexShrink: 0 }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      {renamingDoc?.id === doc.id ? (
                        <form
                          className="rename-form"
                          style={{ maxWidth: 420, padding: 0 }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            void commitDocRename();
                          }}
                        >
                          <input
                            autoFocus
                            value={renamingDoc.value}
                            onChange={(e) =>
                              setRenamingDoc({
                                ...renamingDoc,
                                value: e.target.value,
                              })
                            }
                            onBlur={() => void commitDocRename()}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") setRenamingDoc(null);
                            }}
                          />
                          <button type="submit" className="button primary xs">
                            保存
                          </button>
                        </form>
                      ) : (
                        <strong
                          className="doc-name truncate"
                          style={{
                            display: "block",
                            fontSize: "var(--text-base)",
                            fontWeight: 560,
                            cursor: "text",
                          }}
                          title="双击可重命名显示名称"
                          onDoubleClick={() =>
                            setRenamingDoc({ id: doc.id, value: doc.name })
                          }
                        >
                          {doc.name}
                        </strong>
                      )}
                      <div
                        className="truncate"
                        title={doc.path}
                        style={{
                          fontSize: "var(--text-xs)",
                          color: "var(--text-muted)",
                          marginTop: 2,
                        }}
                      >
                        <span>{doc.exists ? formatBytes(doc.size) : "大小未知"}</span>
                        {" · "}
                        <span>{doc.path}</span>
                      </div>
                    </div>

                    <Badge
                      variant={doc.exists ? "success" : "warning"}
                      icon={
                        doc.exists ? (
                          <Check size={11} />
                        ) : (
                          <AlertTriangle size={11} />
                        )
                      }
                    >
                      {doc.exists ? "可检索" : "已失效"}
                    </Badge>

                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <button
                        type="button"
                        className="button ghost sm"
                        disabled={!doc.exists}
                        title={
                          doc.exists
                            ? "预览文档内容"
                            : "源文件已移动或删除，无法预览"
                        }
                        onClick={() => void handlePreviewDoc(doc)}
                      >
                        预览
                      </button>
                      <button
                        type="button"
                        className="button ghost sm"
                        title="重命名显示名称（不修改磁盘文件名）"
                        onClick={() =>
                          setRenamingDoc({ id: doc.id, value: doc.name })
                        }
                      >
                        <Pencil size={12} /> 改名
                      </button>
                      <button
                        type="button"
                        className="button ghost danger sm"
                        aria-label={`移除文档 ${doc.name}`}
                        title="从知识库移除（原文件仍保留在磁盘上）"
                        onClick={() => requestDeleteDoc(doc)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          TAB 3: 通用热词 (Global ASR Hotwords)
         ═══════════════════════════════════════════════════════════════════ */}
      {activeTab === "glossary" && (
        <div
          role="tabpanel"
          aria-label="通用热词"
          style={{ display: "flex", flexDirection: "column", gap: 16 }}
        >
          {renderHotwordBanner(false)}

          <div className="settings-card">
            <div className="settings-card-header">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <h2>全局通用热词</h2>
                  <Badge variant="neutral">{generalTerms.length} 个</Badge>
                </div>
                <p>
                  所有会议均会自动加载通用热词；如需按业务项目隔离，可在「项目空间」内直接维护项目专属热词。
                </p>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAddTerm("general");
              }}
              style={{ display: "flex", alignItems: "center", gap: 8 }}
            >
              <input
                className="field-input"
                style={{ flex: 1 }}
                value={generalTermDraft}
                maxLength={24}
                placeholder="输入高频专有名词、业务缩写或产品名，例如：智造云、ERP、SLA"
                onChange={(e) => setGeneralTermDraft(e.target.value)}
                disabled={generalTermBusy}
              />
              <button
                type="submit"
                className="button primary"
                disabled={generalTermBusy || !generalTermDraft.trim()}
              >
                <Plus size={15} /> 添加热词
              </button>
            </form>

            {generalTerms.length > 6 && (
              <div className="search-box" style={{ maxWidth: 340 }}>
                <Search size={14} />
                <input
                  placeholder="搜索通用热词…"
                  value={generalTermSearch}
                  onChange={(e) => setGeneralTermSearch(e.target.value)}
                />
                {generalTermSearch && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="清空搜索"
                    onClick={() => setGeneralTermSearch("")}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            )}

            {generalTerms.length === 0 ? (
              <EmptyState
                icon={EmptyTagsIcon}
                title="还没有录入通用热词"
                detail="录入团队高频使用的专有名词或英文缩写，支持热词的云端转写会自动提高这些词的命中率。"
              />
            ) : filteredGeneralTerms.length === 0 ? (
              <EmptyState
                icon={EmptySearchIcon}
                title={`未找到匹配「${generalTermSearch}」的热词`}
                detail="试试其它关键词或清空筛选条件。"
              />
            ) : (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {filteredGeneralTerms.map((item) => (
                  <span
                    key={item.id}
                    className="status-pill"
                    style={{ paddingRight: 4 }}
                  >
                    <Tags size={12} style={{ color: "var(--accent)" }} />
                    <span
                      style={{
                        color: "var(--text-primary)",
                        fontWeight: 560,
                      }}
                    >
                      {item.term}
                    </span>
                    <button
                      type="button"
                      className="button ghost danger xs"
                      style={{
                        height: 20,
                        minWidth: 20,
                        padding: "0 4px",
                        borderRadius: "var(--r-pill)",
                      }}
                      aria-label={`删除热词 ${item.term}`}
                      title={`删除「${item.term}」`}
                      onClick={() => requestDeleteTerm(item, "general")}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          MODALS: Create Project / Pick Documents / Document Preview / ConfirmModal
         ═══════════════════════════════════════════════════════════════════ */}
      {createProjectOpen && (
        <div
          className="modal-backdrop"
          onClick={() => !creatingProject && setCreateProjectOpen(false)}
        >
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="新建项目"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div className="modal-title-group">
                <span className="modal-icon" aria-hidden="true">
                  <FolderKanban size={18} />
                </span>
                <h2>新建项目</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭"
                onClick={() => setCreateProjectOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleCreateProject();
              }}
            >
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <label className="field">
                  <span>项目名称</span>
                  <input
                    autoFocus
                    className="field-input"
                    value={newProjectName}
                    placeholder="例如：智造云 ERP 二期、华东大客户售前"
                    onChange={(e) => setNewProjectName(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span>项目简介（可选）</span>
                  <textarea
                    className="field-textarea"
                    style={{ minHeight: 68 }}
                    value={newProjectNote}
                    placeholder="简要记录业务范围或关键背景，方便区分项目"
                    onChange={(e) => setNewProjectNote(e.target.value)}
                  />
                </label>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => setCreateProjectOpen(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="button primary"
                  disabled={!newProjectName.trim() || creatingProject}
                >
                  {creatingProject && <Loader2 size={14} className="spin" />}
                  创建项目
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {pickModalOpen && browsingProject && (
        <div
          className="modal-backdrop"
          onClick={() => !savingPickedDocs && setPickModalOpen(false)}
        >
          <div
            className="modal-dialog modal-lg"
            role="dialog"
            aria-modal="true"
            aria-label="从知识库挑选可用资料"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div className="modal-title-group">
                <span className="modal-icon" aria-hidden="true">
                  <Library size={18} />
                </span>
                <h2>为「{browsingProject.name}」挑选可用资料</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭"
                onClick={() => setPickModalOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div
              className="modal-body"
              style={{ display: "flex", flexDirection: "column", gap: 12 }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <div className="search-box" style={{ flex: 1 }}>
                  <Search size={14} />
                  <input
                    autoFocus
                    placeholder="搜索知识库文档名称或路径…"
                    value={pickerSearch}
                    onChange={(e) => setPickerSearch(e.target.value)}
                  />
                  {pickerSearch && (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="清空搜索"
                      onClick={() => setPickerSearch("")}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span className="muted-text">
                    已选 {pickerSelectedIds.length} / {effectiveDocuments.length}
                  </span>
                  <button
                    type="button"
                    className="text-button"
                    disabled={readyCount === 0}
                    onClick={() =>
                      setPickerSelectedIds(
                        effectiveDocuments
                          .filter((d) => d.exists)
                          .map((d) => d.id),
                      )
                    }
                  >
                    全选可用
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    disabled={pickerSelectedIds.length === 0}
                    onClick={() => setPickerSelectedIds([])}
                  >
                    清空
                  </button>
                </div>
              </div>

              <div className="doc-checklist" style={{ maxHeight: 340 }}>
                {effectiveDocuments.length === 0 ? (
                  <div style={{ padding: "28px 16px", textAlign: "center" }}>
                    <span className="muted-text">
                      知识库目前为空，请先导入本地文档。
                    </span>
                  </div>
                ) : filteredPickerDocs.length === 0 ? (
                  <div style={{ padding: "28px 16px", textAlign: "center" }}>
                    <span className="muted-text">
                      未找到匹配「{pickerSearch}」的文档
                    </span>
                  </div>
                ) : (
                  filteredPickerDocs.map((doc) => {
                    const checked = pickerSelectedIds.includes(doc.id);
                    return (
                      <label key={doc.id} className="document-check">
                        <input
                          type="checkbox"
                          checked={checked && doc.exists}
                          disabled={!doc.exists}
                          onChange={() => togglePickerDoc(doc.id)}
                        />
                        <span className="custom-check">
                          <Check size={12} />
                        </span>
                        <FileText
                          size={15}
                          style={{ color: "var(--text-muted)" }}
                        />
                        <div
                          style={{
                            minWidth: 0,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <strong>{doc.name}</strong>
                            <small>
                              {doc.exists
                                ? formatBytes(doc.size)
                                : "源文件已移动或删除"}
                            </small>
                          </div>
                          {!doc.exists && (
                            <Badge variant="warning">已失效</Badge>
                          )}
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="button secondary"
                onClick={() => setPickModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="button primary"
                disabled={savingPickedDocs}
                onClick={() => void savePickedDocs()}
              >
                {savingPickedDocs && <Loader2 size={14} className="spin" />}
                确定保存（已选 {pickerSelectedIds.length} 份）
              </button>
            </div>
          </div>
        </div>
      )}

      {previewDocState && (
        <div
          className="modal-backdrop"
          onClick={() => setPreviewDocState(null)}
        >
          <div
            className="modal-dialog modal-lg"
            role="dialog"
            aria-modal="true"
            aria-label={`预览 ${previewDocState.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div className="modal-title-group">
                <span className="modal-icon" aria-hidden="true">
                  <FileText size={18} />
                </span>
                <h2 className="truncate">{previewDocState.name}</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭预览"
                onClick={() => setPreviewDocState(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <pre
                style={{
                  margin: 0,
                  padding: "12px 14px",
                  borderRadius: "var(--r-sm)",
                  background: "var(--bg-inset)",
                  border: "1px solid var(--border-subtle)",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  fontSize: "var(--text-sm)",
                  lineHeight: 1.6,
                  maxHeight: "62vh",
                  overflowY: "auto",
                  fontFamily: "var(--font-mono)",
                }}
              >
                {previewDocState.text || "（文档内容为空）"}
              </pre>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="button secondary"
                onClick={() => setPreviewDocState(null)}
              >
                关闭
              </button>
            </div>
          </div>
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
