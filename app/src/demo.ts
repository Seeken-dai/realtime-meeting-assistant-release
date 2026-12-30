import type {
  GlossaryTerm,
  InputDevice,
  KnowledgeDocument,
  LocalAsrModelStatus,
  MeetingRecord,
  Project,
  ServiceStatus,
  SuggestionBatch,
  TranscriptItem,
} from "./types";

/**
 * 演示数据工厂。
 *
 * ⚠️ 时间戳以传入的 now 为基准计算，而不是模块加载时刻 —— 之前写死在
 *    模块顶层，应用挂起/跨天后演示数据的时间显示会停在旧时刻。
 *    需要全新时间线的调用方传 Date.now() 即可。
 */
export function createDemoData(now = Date.now()): {
  transcript: TranscriptItem[];
  batch: SuggestionBatch;
} {
  const transcript: TranscriptItem[] = [
    {
      id: "t1",
      speaker: "客户-张总",
      speakerId: "1",
      text: "我们这边流程比较复杂，跟你们标准的可能不太一样。",
      isFinal: true,
      at: now - 82_000,
      audioStartMs: 2_000,
      audioEndMs: 8_400,
    },
    {
      id: "t2",
      speaker: "我",
      speakerId: "me",
      text: "张总，这次主要想跟您确认一下审批这块的需求。",
      isFinal: true,
      at: now - 65_000,
      audioStartMs: 18_500,
      audioEndMs: 24_200,
    },
    {
      id: "t3",
      speaker: "客户-张总",
      speakerId: "1",
      text: "能不能支持自定义审批流？就是简单改一下，按金额分几档走不同的人。",
      isFinal: true,
      at: now - 48_000,
      audioStartMs: 34_800,
      audioEndMs: 42_100,
    },
    // 以下两段与 t3 同一说话人，用于演示"连说合并、长停顿断行"：
    // t4 紧接着 t3（并入同一行），t5 隔了十几秒（另起一行）。
    // 真实 ASR 的 final 分段就是这么碎，演示模式要如实反映。
    {
      id: "t4",
      speaker: "客户-张总",
      speakerId: "1",
      text: "大概就是这么个意思。",
      isFinal: true,
      at: now - 44_000,
      audioStartMs: 42_600,
      audioEndMs: 45_200,
    },
    {
      id: "t5",
      speaker: "客户-张总",
      speakerId: "1",
      text: "对了，还有个事忘了说。",
      isFinal: true,
      at: now - 30_000,
      audioStartMs: 56_800,
      audioEndMs: 59_500,
    },
  ];

  const batch: SuggestionBatch = {
    id: "s1",
    at: now - 43_000,
    elapsed: 2.3,
    hits: [
      {
        source: "产品功能清单.md",
        text: "标准版支持固定审批节点；按条件动态分支需定制开发。",
      },
      {
        source: "需求边界与报价规则.md",
        text: "涉及多条件分支时，报价前需确认全部条件、例外规则与审批角色。",
      },
    ],
    context: {
      wallStartAt: now - 65_000,
      wallEndAt: now - 44_000,
      audioStartMs: 18_500,
      audioEndMs: 45_200,
      approximate: false,
    },
    runtime: {
      provider: "aliyun",
      model: "qwen-flash",
      elapsed: 2.3,
      trigger: "silence",
      contextChars: 112,
    },
    suggestions: [
      {
        level: "grounded",
        grounded: true,
        category: "能力边界",
        intent: "“简单改一下”可能掩盖多条件分支，需要先收齐范围。",
        script:
          "张总，按金额走不同审批人属于条件分支，标准版暂不支持，需要定制。您方便把金额区间、对应审批人和例外规则一起列一下吗？",
        references: ["产品功能清单.md", "需求边界与报价规则.md"],
        evidence: [
          {
            source: "产品功能清单.md",
            quote: "标准版支持固定审批节点；按条件动态分支需定制开发。",
          },
        ],
      },
      {
        level: "advisory",
        grounded: false,
        category: "澄清",
        intent: "先确认规则变化频率，避免把可配置需求误做成一次性开发。",
        script:
          "这些金额档位后续会经常调整吗？如果会，建议把规则维护能力也一起纳入范围。",
        references: [],
      },
    ],
  };

  return { transcript, batch };
}

export interface DemoWorkspace {
  projects: Project[];
  documents: KnowledgeDocument[];
  glossary: GlossaryTerm[];
  records: MeetingRecord[];
  devices: InputDevice[];
  serviceStatus: ServiceStatus;
  localAsrModels: LocalAsrModelStatus[];
  voiceprintStatus: {
    ok: boolean;
    path: string;
    seconds: number;
    totalSeconds: number;
    sampleCount: number;
    bytes: number;
    mtime: number;
    samples: Array<{
      index: number;
      path: string;
      seconds: number;
      bytes: number;
      mtime: number;
    }>;
  };
}

/**
 * 完整的 Web 演示工作区数据（`npm run dev:web` 展示工作台、历史详情、知识与项目、设置页用）。
 */
export function createDemoWorkspace(now = Date.now()): DemoWorkspace {
  const hour = 3_600_000;
  const day = 24 * hour;
  const { transcript, batch } = createDemoData(now - 3 * hour);

  const projects: Project[] = [
    {
      id: "demo-proj-erp",
      name: "智造云 ERP 二期",
      note: "覆盖采购审批流、财务对账接口与多工厂主数据同步。",
      createdAt: now - 14 * day,
      updatedAt: now - 3 * hour,
      documentCount: 2,
      meetingCount: 2,
    },
    {
      id: "demo-proj-sales",
      name: "华东制造大客户售前",
      note: "重点关注私有化部署清单、SLA 与二次开发边界。",
      createdAt: now - 9 * day,
      updatedAt: now - day,
      documentCount: 1,
      meetingCount: 1,
    },
  ];

  const documents: KnowledgeDocument[] = [
    {
      id: "demo-doc-1",
      projectId: "demo-proj-erp",
      name: "产品功能清单.md",
      path: "D:/DemoDocs/产品功能清单.md",
      addedAt: now - 12 * day,
      exists: true,
      size: 18_420,
      modifiedAt: now - 2 * day,
    },
    {
      id: "demo-doc-2",
      projectId: "demo-proj-erp",
      name: "需求边界与报价规则.md",
      path: "D:/DemoDocs/需求边界与报价规则.md",
      addedAt: now - 10 * day,
      exists: true,
      size: 24_680,
      modifiedAt: now - day,
    },
    {
      id: "demo-doc-3",
      projectId: "demo-proj-sales",
      name: "私有化部署与安全白皮书.pdf",
      path: "D:/DemoDocs/私有化部署与安全白皮书.pdf",
      addedAt: now - 8 * day,
      exists: true,
      size: 1_280_000,
      modifiedAt: now - 4 * day,
    },
    {
      id: "demo-doc-4",
      projectId: null,
      name: "标准交付周期与验收模板.docx",
      path: "D:/DemoDocs/标准交付周期与验收模板.docx",
      addedAt: now - 20 * day,
      exists: true,
      size: 86_500,
      modifiedAt: now - 7 * day,
    },
  ];

  const glossary: GlossaryTerm[] = [
    {
      id: "demo-term-1",
      term: "智造云",
      weight: 4,
      projectId: "demo-proj-erp",
      note: "核心产品线名称",
      createdAt: now - 10 * day,
      updatedAt: now - 10 * day,
      scope: "project",
    },
    {
      id: "demo-term-2",
      term: "ERP",
      weight: 4,
      projectId: null,
      note: "企业资源计划",
      createdAt: now - 15 * day,
      updatedAt: now - 15 * day,
      scope: "general",
    },
    {
      id: "demo-term-3",
      term: "多级审批流",
      weight: 3,
      projectId: "demo-proj-erp",
      note: "核心定制需求词",
      createdAt: now - 5 * day,
      updatedAt: now - 5 * day,
      scope: "project",
    },
    {
      id: "demo-term-4",
      term: "SLA",
      weight: 3,
      projectId: "demo-proj-sales",
      note: "服务等级协议",
      createdAt: now - 4 * day,
      updatedAt: now - 4 * day,
      scope: "project",
    },
  ];

  const meeting1Started = now - 3 * hour - 28 * 60_000;
  const meeting1Ended = now - 3 * hour;
  const meeting1Notes =
    "## 现场备忘\n\n- 客户希望按金额（5万/20万）分档走不同审批人\n- [ ] 周五前向张总收集例外规则清单\n- 提醒研发评估规则配置器工作量，不承诺一期交付";
  const meeting1Minutes = [
    "## 一、核心结论",
    "- 客户提出按采购金额分档触发不同审批人的定制需求，标准版暂不支持动态条件分支 [证据 id=t3 t=00:34]。",
    "- 需先收齐金额区间、审批角色与例外规则后再给正式工作量评估 [证据 id=t4 t=00:42]。",
    "",
    "## 二、待办事项",
    "- [ ] 向客户收集完整审批金额档位及例外场景清单（负责人：我，截止：本周五） [证据 待确认]",
    "- [ ] 内部核对审批规则可配置化的研发排期 [证据 待确认]",
  ].join("\n");

  const meeting2Started = now - day - 45 * 60_000;
  const meeting2Ended = now - day;
  const meeting2Transcript: TranscriptItem[] = [
    {
      id: "m2-t1",
      speaker: "研发-李工",
      speakerId: "spk1",
      text: "财务对账接口目前是每晚跑批，如果要准实时同步，上游 ERP 要补回调。",
      isFinal: true,
      at: meeting2Started + 12_000,
      audioStartMs: 8_000,
      audioEndMs: 14_500,
    },
    {
      id: "m2-t2",
      speaker: "我",
      speakerId: "me",
      text: "先明确一期是否接受 T+1 跑批，避免接口改造成本失控。",
      isFinal: true,
      at: meeting2Started + 26_000,
      audioStartMs: 20_000,
      audioEndMs: 25_200,
    },
  ];

  const records: MeetingRecord[] = [
    {
      id: "demo-meeting-1",
      title: "智造云 ERP 二期 — 审批流需求澄清会",
      startedAt: meeting1Started,
      endedAt: meeting1Ended,
      status: "completed",
      scene: "requirements",
      responseTone: "direct",
      meetingMode: "in_person",
      projectId: "demo-proj-erp",
      projectName: "智造云 ERP 二期",
      runtimeConfig: {
        provider: "aliyun",
        model: "qwen-flash",
        asrProvider: "aliyun",
        asrModel: "paraformer-realtime-v2",
        asrLang: "zh_en",
        timeoutSeconds: 12,
        suggestionCount: 3,
        silenceSeconds: 3,
        glossaryStatus: "loaded",
        glossaryCount: 3,
        responseTone: "direct",
      },
      documents: [
        { id: "demo-doc-1", name: "产品功能清单.md", path: "D:/DemoDocs/产品功能清单.md" },
        { id: "demo-doc-2", name: "需求边界与报价规则.md", path: "D:/DemoDocs/需求边界与报价规则.md" },
      ],
      speakers: [
        { id: "me", name: "我", isMe: true, mergedInto: null },
        { id: "1", name: "客户-张总", isMe: false, mergedInto: null },
      ],
      transcript,
      batches: [batch],
      transcriptVersion: "offline",
      transcriptVersions: {
        realtime: {
          transcript,
          speakers: [
            { id: "me", name: "我", isMe: true, mergedInto: null },
            { id: "1", name: "客户-张总", isMe: false, mergedInto: null },
          ],
          generatedAt: meeting1Ended,
        },
        offline: {
          transcript,
          speakers: [
            { id: "me", name: "我", isMe: true, mergedInto: null },
            { id: "1", name: "客户-张总", isMe: false, mergedInto: null },
          ],
          generatedAt: meeting1Ended + 90_000,
          cleanup: {
            status: "ok",
            changed: 2,
            fallbackChunks: [],
            chunks: 1,
            elapsedSec: 3.1,
            provider: "aliyun",
            model: "qwen-flash",
            reason: null,
          },
        },
      },
      notesMarkdown: meeting1Notes,
      notesUpdatedAt: meeting1Ended + 30_000,
      minutes: {
        content: meeting1Minutes,
        generatedAt: meeting1Ended + 120_000,
        sourceVersion: "offline",
        notesUpdatedAt: meeting1Ended + 30_000,
      },
      hotwords: {
        status: "loaded",
        count: 3,
        vocabularyId: "demo-vocab-erp",
      },
      audioSeconds: 1680,
      summary: {
        transcriptCount: transcript.length,
        speakerCount: 2,
        suggestionCount: batch.suggestions.length,
      },
    },
    {
      id: "demo-meeting-2",
      title: "财务对账接口边界内部对齐",
      startedAt: meeting2Started,
      endedAt: meeting2Ended,
      status: "completed",
      scene: "requirements",
      responseTone: "challenger",
      meetingMode: "online",
      projectId: "demo-proj-erp",
      projectName: "智造云 ERP 二期",
      runtimeConfig: {
        provider: "aliyun",
        model: "qwen-flash",
        asrProvider: "aliyun",
        asrModel: "paraformer-realtime-v2",
        asrLang: "zh_en",
        timeoutSeconds: 12,
        suggestionCount: 3,
        silenceSeconds: 3,
        glossaryStatus: "loaded",
        glossaryCount: 3,
        responseTone: "challenger",
      },
      documents: [
        { id: "demo-doc-1", name: "产品功能清单.md", path: "D:/DemoDocs/产品功能清单.md" },
      ],
      speakers: [
        { id: "me", name: "我", isMe: true, mergedInto: null },
        { id: "spk1", name: "研发-李工", isMe: false, mergedInto: null },
      ],
      transcript: meeting2Transcript,
      batches: [],
      transcriptVersion: "realtime",
      notesMarkdown: "- 优先锁定 T+1 跑批作为一期基线",
      notesUpdatedAt: meeting2Ended,
      audioSeconds: 2700,
      summary: {
        transcriptCount: meeting2Transcript.length,
        speakerCount: 2,
        suggestionCount: 0,
      },
    },
  ];

  const devices: InputDevice[] = [
    {
      index: 0,
      name: "会议室 USB 麦克风（演示默认）",
      channels: 1,
      sampleRate: 16000,
      isDefault: true,
    },
    {
      index: 1,
      name: "笔记本内置阵列麦克风",
      channels: 2,
      sampleRate: 48000,
      isDefault: false,
    },
  ];

  const serviceStatus: ServiceStatus = {
    asr: {
      provider: "aliyun",
      label: "阿里云实时转写",
      model: "paraformer-realtime-v2",
      ok: true,
      keyVar: "ALIYUN_ASR_KEY",
      options: ["aliyun", "xfyun-llm", "local"],
      supportsHotwords: true,
      supportsLang: true,
    },
    llm: {
      provider: "aliyun",
      ok: true,
      label: "阿里云百炼（通义千问）",
      model: "qwen-flash",
      keyVar: "ALIYUN_LLM_KEY",
      keyPreview: "sk-d…demo（演示）",
    },
    retrieval: {
      backend: "local",
      label: "本地检索（BM25 + 中文二元组）",
      ok: true,
      note: "纯本地运行，无需额外配置密钥",
    },
    providers: [
      { id: "aliyun", label: "阿里云百炼（通义千问）", model: "qwen-flash" },
      { id: "gemini", label: "Google Gemini", model: "gemini-3.5-flash-lite" },
      { id: "xfyun-x2-flash", label: "讯飞星火 X2-Flash", model: "spark-x" },
      { id: "deepseek", label: "DeepSeek", model: "deepseek-flash" },
      { id: "custom", label: "自定义 OpenAI 兼容", model: null },
    ],
  };

  const localAsrModels: LocalAsrModelStatus[] = [
    {
      id: "qwen3-asr-0.6b-int8",
      label: "Qwen3-ASR 0.6B INT8",
      description: "多语种，按语音停顿输出整段文字",
      arch: "qwen3_asr",
      sizeBytes: 987_014_513,
      installed: false,
      hasDownload: false,
      action: null,
      downloadedBytes: 0,
      activeMirror: null,
      inUse: false,
    },
    {
      id: "paraformer-bilingual-zh-en-int8",
      label: "Paraformer 中英双语流式 INT8",
      description: "中英双语实时流式，讲话时即时显示草稿",
      arch: "paraformer_online",
      sizeBytes: 236_978_176,
      installed: true,
      hasDownload: false,
      action: null,
      downloadedBytes: 0,
      activeMirror: null,
      inUse: false,
    },
  ];

  const voiceprintStatus = {
    ok: true,
    path: "voiceprint/enroll_me.wav",
    seconds: 60.4,
    totalSeconds: 60.4,
    sampleCount: 3,
    bytes: 1_932_800,
    mtime: now - 3 * day,
    samples: [
      {
        index: 1,
        path: "voiceprint/enroll_me.wav",
        seconds: 20.1,
        bytes: 643_200,
        mtime: now - 5 * day,
      },
      {
        index: 2,
        path: "voiceprint/enroll_me-2.wav",
        seconds: 20.2,
        bytes: 646_400,
        mtime: now - 4 * day,
      },
      {
        index: 3,
        path: "voiceprint/enroll_me-3.wav",
        seconds: 20.1,
        bytes: 643_200,
        mtime: now - 3 * day,
      },
    ],
  };

  return {
    projects,
    documents,
    glossary,
    records,
    devices,
    serviceStatus,
    localAsrModels,
    voiceprintStatus,
  };
}

// 向后兼容的模块级导出：老代码 / 外部引用仍可 import。
// ⚠️ 这份数据在模块加载时定格；需要"现在"的时间线请用 createDemoData()。
const legacy = createDemoData();
export const demoTranscript: TranscriptItem[] = legacy.transcript;
export const demoBatch: SuggestionBatch = legacy.batch;
