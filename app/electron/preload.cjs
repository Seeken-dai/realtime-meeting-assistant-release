const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("meetingCopilot", {
  getPathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === "function") {
        return webUtils.getPathForFile(file);
      }
      return (file && file.path) || "";
    } catch {
      return (file && file.path) || "";
    }
  },
  runtimeStatus: () => ipcRenderer.invoke("runtime:status"),
  getAppVersion: () => ipcRenderer.invoke("app:version"),
  getActiveMeeting: () => ipcRenderer.invoke("meeting:get-active"),
  listInputDevices: () => ipcRenderer.invoke("meeting:list-input-devices"),
  testInputDevice: (device) => ipcRenderer.invoke("meeting:test-input-device", device),
  startMeeting: (options) => ipcRenderer.invoke("meeting:start", options),
  prepareMeeting: (options) => ipcRenderer.invoke("meeting:prepare", options),
  discardMeetingPreparation: (preparationKey) =>
    ipcRenderer.invoke("meeting:discard-preparation", preparationKey),
  warmupMeeting: (options) =>
    ipcRenderer.invoke("meeting:warmup", options || {}),
  beginMeetingRecording: () => ipcRenderer.invoke("meeting:begin-recording"),
  recommendMeetingScene: (input) =>
    ipcRenderer.invoke("meeting:recommend-scene", input || {}),
  setMeetingControls: (controls) =>
    ipcRenderer.invoke("meeting:set-controls", controls),
  stopMeeting: () => ipcRenderer.invoke("meeting:stop"),
  ask: (question) => ipcRenderer.invoke("meeting:ask", question),
  suggestNow: (mode) => ipcRenderer.invoke("meeting:suggest-now", mode),
  setMeetingTone: (tone, customTonePrompt) =>
    ipcRenderer.invoke("meeting:set-tone", tone, customTonePrompt),
  adoptSuggestion: (payload) =>
    ipcRenderer.invoke("meeting:adopt-suggestion", payload || {}),
  rewriteSuggestion: (payload) =>
    ipcRenderer.invoke("meeting:rewrite-suggestion", payload || {}),
  setMeSpeaker: (speakerId) => ipcRenderer.invoke("meeting:set-me", speakerId),
  correctLiveSpeaker: (meetingId, utteranceIds, isMe) =>
    ipcRenderer.invoke("meeting:correct-live-speaker", meetingId, utteranceIds, isMe),
  voiceprintStatus: () => ipcRenderer.invoke("voiceprint:status"),
  enrollVoiceprint: (options) => ipcRenderer.invoke("voiceprint:enroll", options || {}),
  cancelVoiceprintEnroll: () => ipcRenderer.invoke("voiceprint:cancel"),
  clearVoiceprint: () => ipcRenderer.invoke("voiceprint:clear"),
  removeLastVoiceprintSample: () => ipcRenderer.invoke("voiceprint:remove-last"),
  listMeetingRecords: () => ipcRenderer.invoke("records:list"),
  listMeetingSummaries: (options) => ipcRenderer.invoke("records:summaries", options || {}),
  loadMeetingRecord: (id) => ipcRenderer.invoke("records:load", id),
  saveMeetingRecord: (record) => ipcRenderer.invoke("records:save", record),
  saveMeetingDelta: (delta) => ipcRenderer.invoke("records:save-delta", delta),
  deleteMeetingRecords: (ids) => ipcRenderer.invoke("records:delete", ids),
  saveMeetingDocuments: (meetingId, documents) =>
    ipcRenderer.invoke("records:save-documents", meetingId, documents),
  exportMeetingRecord: (id, format, options) =>
    ipcRenderer.invoke("records:export", id, format, options || {}),
  exportMeetingMinutes: (id) =>
    ipcRenderer.invoke("records:minutes:export", id),
  listProjects: () => ipcRenderer.invoke("projects:list"),
  saveProject: (project) => ipcRenderer.invoke("projects:save", project),
  deleteProject: (id) => ipcRenderer.invoke("projects:delete", id),
  listGlossaryTerms: (scope) => ipcRenderer.invoke("glossary:list", scope),
  saveGlossaryTerm: (term) => ipcRenderer.invoke("glossary:save", term),
  deleteGlossaryTerm: (id) => ipcRenderer.invoke("glossary:delete", id),
  listGlossaryTermsForMeeting: (projectId) =>
    ipcRenderer.invoke("glossary:for-meeting", projectId),
  getProjectDocuments: (projectId) =>
    ipcRenderer.invoke("projects:documents:get", projectId),
  setProjectDocuments: (projectId, docIds) =>
    ipcRenderer.invoke("projects:documents:set", projectId, docIds),
  listDocuments: (projectId) => ipcRenderer.invoke("documents:list", projectId),
  pickDocuments: (projectId) => ipcRenderer.invoke("documents:pick", projectId),
  pickDocumentFolder: (projectId) =>
    ipcRenderer.invoke("documents:pick-folder", projectId),
  addDocumentPaths: (filePaths, projectId) =>
    ipcRenderer.invoke("documents:add-paths", filePaths, projectId),
  removeDocument: (id) => ipcRenderer.invoke("documents:remove", id),
  clearMissingDocuments: () => ipcRenderer.invoke("documents:clear-missing"),
  renameDocument: (id, name) => ipcRenderer.invoke("documents:rename", id, name),
  loadMeetingAudio: (id) => ipcRenderer.invoke("records:audio", id),
  onPostProgress: (listener) => {
    const receive = (_event, task) => listener(task);
    ipcRenderer.on("records:post-progress", receive);
    ipcRenderer.send("records:post-snapshot");
    return () => ipcRenderer.removeListener("records:post-progress", receive);
  },
  diarizeMeeting: (id, opts) => ipcRenderer.invoke("records:diarize", id, opts || {}),
  generateMeetingMinutes: (id, opts) =>
    ipcRenderer.invoke("records:minutes:generate", id, opts || {}),
  saveMeetingNotes: (id, content) => ipcRenderer.invoke("records:notes:save", id, content),
  exportMeetingNotes: (id) => ipcRenderer.invoke("records:notes:export", id),
  onNotesFlushBeforeClose: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("notes:flush-before-close", handler);
    ipcRenderer.send("notes:ready");
    return () => ipcRenderer.removeListener("notes:flush-before-close", handler);
  },
  completeNotesClose: (ok) => ipcRenderer.send("notes:close-result", ok),
  openFloatingStrategy: () => ipcRenderer.invoke("floating:open"),
  closeFloatingStrategy: () => ipcRenderer.invoke("floating:close"),
  restoreMainWindow: () => ipcRenderer.invoke("floating:restore-main"),
  setFloatingStrategyPreferences: (preferences) =>
    ipcRenderer.invoke("floating:set-preferences", preferences || {}),
  setTheme: (theme) => ipcRenderer.invoke("theme:set", theme),
  dataInfo: () => ipcRenderer.invoke("data:info"),
  revealDataFolder: () => ipcRenderer.invoke("data:reveal"),
  openExternal: (url) => ipcRenderer.invoke("shell:open-external", url),
  clearAllData: () => ipcRenderer.invoke("data:clear"),
  previewDocument: (filePath) => ipcRenderer.invoke("documents:preview", filePath),
  serviceStatus: (opts) => ipcRenderer.invoke("services:status", opts),
  testLlm: (options) => ipcRenderer.invoke("services:test-llm", options),
  probeLlm: (provider) => ipcRenderer.invoke("services:probe-llm", provider),
  testAsr: (opts) => ipcRenderer.invoke("services:test-asr", opts),
  localAsrModels: () => ipcRenderer.invoke("services:local-asr-models"),
  installLocalAsrModel: (id) => ipcRenderer.invoke("services:install-local-asr-model", id),
  cancelLocalAsrModel: (id) => ipcRenderer.invoke("services:cancel-local-asr-model", id),
  uninstallLocalAsrModel: (id) => ipcRenderer.invoke("services:uninstall-local-asr-model", id),
  benchmarkProviders: (opts) => ipcRenderer.invoke("services:bench", opts || {}),
  loadState: () => ipcRenderer.invoke("storage:load"),
  saveState: (state) => ipcRenderer.invoke("storage:save", state),
  dismissMigrationNotices: () => ipcRenderer.invoke("storage:dismiss-migration-notices"),
  secretsStatus: () => ipcRenderer.invoke("secrets:status"),
  saveSecrets: (patch) => ipcRenderer.invoke("secrets:save", patch),
  importSecretsFromConfig: () => ipcRenderer.invoke("secrets:import-config"),
  onMeetingEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("meeting:event", handler);
    return () => ipcRenderer.removeListener("meeting:event", handler);
  },
});
