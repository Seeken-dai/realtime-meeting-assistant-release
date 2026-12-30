// Optional browser regression: PLAYWRIGHT_MODULE points to an installed Playwright package.
// Run with the Vite dev server at NOTES_TEST_URL (default http://127.0.0.1:5173).
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const output = path.resolve(__dirname, "../../artifacts/notes-ui");
fs.mkdirSync(output, { recursive: true });

(async () => {
  const browser = await chromium.launch({ channel: process.env.NOTES_BROWSER || "msedge", headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(process.env.NOTES_TEST_URL || "http://127.0.0.1:5173");
    await page.evaluate(() => localStorage.setItem("meeting-copilot-records", JSON.stringify([
      { id: "notes-ui-meeting-a", title: "笔记验证会议", startedAt: Date.now(), status: "completed", notesMarkdown: "", notesUpdatedAt: 0,
        transcript: [{ id: "line-1", speaker: "我", speakerId: "me", text: "下周评审接口方案", isFinal: true, at: Date.now() }], batches: [],
        minutes: { content: "# 会议纪要\n- 下周评审", generatedAt: Date.now(), sourceVersion: "realtime", notesUpdatedAt: 0 } },
      { id: "notes-ui-meeting-b", title: "另一场验证会议", startedAt: Date.now() - 10000, status: "completed", notesMarkdown: "另一场原文", notesUpdatedAt: 1, transcript: [], batches: [] },
    ])));
    await page.reload();
    await page.getByText("笔记验证会议", { exact: true }).click();
    await page.getByRole("tab", { name: "会议笔记", exact: true }).click();
    const input = page.getByRole("textbox", { name: "会议笔记正文" });
    await input.fill("# 接口评审\n\n- 保留原始字段");
    await input.press("Control+End");
    await page.getByRole("button", { name: "待办", exact: true }).click();
    assert.equal(await input.evaluate((element) => element === document.activeElement), true);
    await input.pressSequentially("产品周五补充验收标准");
    const expected = "# 接口评审\n\n- 保留原始字段\n- [ ] 产品周五补充验收标准";
    assert.equal(await input.inputValue(), expected);
    await page.getByRole("button", { name: "预览", exact: true }).click();
    assert.equal(await page.getByRole("heading", { name: "接口评审", exact: true }).count(), 1);
    assert.equal(await page.locator(".markdown-checkbox").count(), 1);
    assert.equal(await page.locator(".notes-preview input").count(), 0, "preview is read-only");
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    assert.equal(await input.inputValue(), expected);
    await page.getByRole("button", { name: "展开笔记浮窗", exact: true }).click();
    assert.equal(await page.getByRole("dialog", { name: "会议笔记" }).count(), 1);
    await page.screenshot({ path: path.join(output, "expanded-light.png") });
    await input.press("Escape");
    assert.equal(await page.getByRole("dialog", { name: "会议笔记" }).count(), 0);
    await page.getByRole("button", { name: "复制", exact: true }).click();
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n"), expected);
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出 .md", exact: true }).click();
    const download = await downloadPromise;
    assert.equal(fs.readFileSync(await download.path(), "utf8"), expected);
    await page.getByRole("tab", { name: /^会议纪要/ }).click();
    assert.equal(await page.locator(".minutes-stale-note").count(), 1);
    await page.getByRole("tab", { name: "会议笔记", exact: true }).click();
    // Navigate immediately, before the debounce can fire.
    await input.fill(expected + "\n最后补记");
    await page.getByRole("button", { name: "历史", exact: true }).click();
    await page.getByText("另一场验证会议", { exact: true }).click();
    await page.getByRole("tab", { name: "会议笔记", exact: true }).click();
    assert.equal(await input.inputValue(), "另一场原文");
    await page.reload();
    await page.getByText("笔记验证会议", { exact: true }).click();
    await page.getByRole("tab", { name: "会议笔记", exact: true }).click();
    assert.equal(await input.inputValue(), expected + "\n最后补记");
    await page.getByRole("button", { name: "深色外观", exact: true }).click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
    await page.screenshot({ path: path.join(output, "history-dark.png") });
    // Fail the record write while leaving synchronous draft storage available.
    await page.evaluate(() => {
      window.originalNotesSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "meeting-copilot-records") throw new Error("模拟磁盘不可写");
        return window.originalNotesSetItem.call(this, key, value);
      };
    });
    await input.fill("");
    await input.press("Control+s");
    await page.getByRole("button", { name: "重试保存", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("meeting-notes-draft:notes-ui-meeting-a")), "");
    await page.getByRole("button", { name: "历史", exact: true }).click();
    assert.equal(await input.count(), 1, "failed save keeps the current editor accessible");
    await page.evaluate(() => { Storage.prototype.setItem = window.originalNotesSetItem; });
    await page.getByRole("button", { name: "重试保存", exact: true }).click();
    await page.locator(".notes-save-status.saved").waitFor();
    await page.reload();
    await page.getByText("笔记验证会议", { exact: true }).click();
    await page.getByRole("tab", { name: "会议笔记", exact: true }).click();
    assert.equal(await input.inputValue(), "");
    // Live transcription updates must not remount the writing surface or move its caret.
    await page.getByRole("button", { name: "会议", exact: true }).click();
    await page.getByRole("button", { name: "开始会议", exact: true }).click();
    await page.getByRole("button", { name: "会议笔记", exact: true }).click();
    await input.waitFor();
    await page.setViewportSize({ width: 1080, height: 680 });
    await input.fill("会中随手记\n- [ ] 补充验收标准");
    await input.press("Home");
    const caret = await input.evaluate((element) => element.selectionStart);
    await page.getByText("对了，还有个事忘了说。", { exact: false }).waitFor();
    assert.equal(await input.evaluate((element) => element === document.activeElement), true);
    assert.equal(await input.evaluate((element) => element.selectionStart), caret);
    await page.screenshot({ path: path.join(output, "live-compact.png") });
    await input.fill("结束前最后一句");
    await page.getByRole("button", { name: "结束会议", exact: true }).click();
    await page.getByRole("button", { name: "结束并保存", exact: true }).click();
    await page.getByRole("button", { name: "查看会议详情", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("meeting-copilot-records"))[0].notesMarkdown), "结束前最后一句");
    assert.deepEqual(errors, []);
    console.log("ok: notes editing, caret, task preview, modal, clipboard, download, minutes stale, isolation, reload, failed save and retry");
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
