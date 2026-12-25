// Optional end-to-end test. Uses a hidden Electron window and an isolated temporary appData.
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../electron/meeting-store.cjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "notes-desktop-test-"));
const dbPath = path.join(root, "meeting-copilot-desktop", "meeting-copilot.sqlite");
const recordId = "desktop-notes-test";
const harness = path.join(root, "harness.cjs");
const archive = process.env.NOTES_APP_ASAR ? path.resolve(process.env.NOTES_APP_ASAR) : null;
const appCodeRoot = archive || path.resolve(__dirname, "..");
store.saveMeetingRecord(dbPath, { id: recordId, title: "桌面笔记验证", startedAt: Date.now(), status: "completed", transcript: [
  { id: "line-1", speaker: "我", text: "讨论接口范围", isFinal: true, at: Date.now() },
], batches: [] });
store.closeDatabase();
fs.writeFileSync(harness, `
const electron = require("electron");
// Test harness failures go to stderr instead of Electron's native error popup.
process.on("uncaughtException", (error) => { console.error(error); electron.app.exit(1); });
electron.app.setPath("appData", ${JSON.stringify(root)});
const packagedResources = ${JSON.stringify(archive ? path.dirname(archive) : "")};
electron.dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(path.join(root, "notes.md"))} });
const store = require(${JSON.stringify(path.join(appCodeRoot, "electron/meeting-store.cjs"))});
const originalSave = store.saveMeetingNotes;
store.saveMeetingNotes = (...args) => {
  if (global.notesFailSave) throw new Error("模拟桌面写入失败");
  return originalSave(...args);
};
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const filename = ${JSON.stringify(path.join(appCodeRoot, "electron/main.cjs"))};
const entry = new Module(filename, module);
entry.filename = filename;
entry.paths = Module._nodeModulePaths(path.dirname(filename));
let source = fs.readFileSync(filename, "utf8").replaceAll("new BrowserWindow({", "new BrowserWindow({ show: false,");
if (${JSON.stringify(archive)}) source = source.replaceAll("app.isPackaged", "true").replaceAll("process.resourcesPath", JSON.stringify(packagedResources));
entry._compile(source, filename);
`);
fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "notes-desktop-test", version: "0.1.8", main: "harness.cjs" }));

(async () => {
  let app;
  try {
    const env = { ...process.env, VITE_DEV_SERVER_URL: process.env.NOTES_TEST_URL || "http://127.0.0.1:5173" };
    delete env.ELECTRON_RUN_AS_NODE;
    if (archive) delete env.VITE_DEV_SERVER_URL;
    app = await electron.launch({ executablePath: path.resolve(__dirname, "../node_modules/electron/dist/electron.exe"), args: [root], env });
    app.process().stderr.on("data", (chunk) => process.stderr.write(chunk));
    const page = await app.firstWindow();
    await page.getByText("桌面笔记验证", { exact: true }).click();
    await page.getByRole("tab", { name: "会议笔记", exact: true }).click();
    const input = page.getByRole("textbox", { name: "会议笔记正文" });
    await input.fill("# 桌面端笔记\n- [ ] 周五跟进");
    await page.getByRole("button", { name: "导出 .md", exact: true }).click();
    await page.getByText("笔记已导出", { exact: true }).waitFor();
    assert.equal(fs.readFileSync(path.join(root, "notes.md"), "utf8"), "# 桌面端笔记\n- [ ] 周五跟进");
    // A full record save and a notes write arrive through real IPC together.
    await page.evaluate(async (id) => {
      const old = await window.meetingCopilot.loadMeetingRecord(id);
      await Promise.all([
        window.meetingCopilot.saveMeetingNotes(id, "后台保存的新笔记"),
        window.meetingCopilot.saveMeetingRecord({ ...old, notesMarkdown: "旧快照" }),
      ]);
      const saved = await window.meetingCopilot.loadMeetingRecord(id);
      if (saved.notesMarkdown !== "后台保存的新笔记") throw new Error("IPC snapshot overwrote notes");
    }, recordId);
    await app.evaluate(() => { global.notesFailSave = true; });
    await input.fill("关闭失败时也保留");
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
    await page.getByRole("button", { name: "重试保存", exact: true }).waitFor();
    assert.equal(await input.inputValue(), "关闭失败时也保留");
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    await app.evaluate(() => { global.notesFailSave = false; });
    await input.fill("退出前最后一笔\n- [ ] 不丢失");
    const closed = app.waitForEvent("close");
    // Trigger app.quit as well as window.close: both must flush the renderer.
    await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0); });
    await closed;
    app = null;
    assert.equal(store.loadMeetingRecord(dbPath, recordId).notesMarkdown, "退出前最后一笔\n- [ ] 不丢失");
    console.log(`ok: ${archive ? "packaged ASAR + file renderer" : "development renderer"}, real Electron IPC isolation, Markdown export, failed-close recovery and app.quit flush`);
  } finally {
    if (app) await app.close();
    store.closeDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
