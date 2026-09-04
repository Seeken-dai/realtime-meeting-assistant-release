import { NotesStore } from "./notes-store";
import type { MeetingRecord } from "./types";

export const meetingNotes = new NotesStore({
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: (key) => localStorage.removeItem(key),
}, async (id, content) => {
  let saved;
  if (window.meetingCopilot) {
    saved = await window.meetingCopilot.saveMeetingNotes(id, content);
  } else {
    const records: MeetingRecord[] = JSON.parse(localStorage.getItem("meeting-copilot-records") || "[]");
    const record = records.find((item) => item.id === id);
    if (!record) throw new Error("会议尚未保存，请重试；笔记草稿已保留");
    saved = { notesMarkdown: content, notesUpdatedAt: record.notesMarkdown === content
      ? record.notesUpdatedAt || 0 : Math.max(Date.now(), (record.notesUpdatedAt || 0) + 1) };
    Object.assign(record, saved);
    localStorage.setItem("meeting-copilot-records", JSON.stringify(records));
  }
  window.dispatchEvent(new CustomEvent("meeting-notes-saved", { detail: { id, ...saved } }));
  return saved;
});

export function downloadNotes(title: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${title.replace(/[\\/:*?"<>|]/g, "_") || "会议"}-笔记.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function clearNotesDrafts() {
  meetingNotes.forgetAll();
  const keys = Object.keys(localStorage).filter((key) => key.startsWith("meeting-notes-draft:"));
  keys.forEach((key) => localStorage.removeItem(key));
}
