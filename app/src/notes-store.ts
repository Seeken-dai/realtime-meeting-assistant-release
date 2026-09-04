export interface NotesValue {
  notesMarkdown: string;
  notesUpdatedAt: number;
}

export interface NotesSnapshot extends NotesValue {
  status: "saved" | "saving" | "error";
  error?: string;
  dirty: boolean;
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
type Entry = {
  snapshot: NotesSnapshot;
  revision: number;
  timer?: ReturnType<typeof setTimeout>;
  pending?: Promise<void>;
  listeners: Set<() => void>;
};

/** Per-meeting queues live outside React, so navigating/unmounting cannot lose a write. */
export class NotesStore {
  private entries = new Map<string, Entry>();
  private storage: Storage;
  private save: (id: string, content: string) => Promise<NotesValue>;

  constructor(storage: Storage, save: (id: string, content: string) => Promise<NotesValue>) {
    this.storage = storage;
    this.save = save;
  }

  private key(id: string) { return `meeting-notes-draft:${id}`; }

  private entry(id: string): Entry {
    let entry = this.entries.get(id);
    if (!entry) {
      let draft: string | null = null;
      try { draft = this.storage.getItem(this.key(id)); } catch { /* saving reports errors */ }
      entry = {
        snapshot: { notesMarkdown: draft ?? "", notesUpdatedAt: 0, dirty: draft !== null,
          status: draft === null ? "saved" : "saving" },
        revision: 0, listeners: new Set(),
      };
      this.entries.set(id, entry);
    }
    return entry;
  }

  get(id: string): NotesSnapshot { return this.entry(id).snapshot; }
  subscribe(id: string, listener: () => void) {
    const entry = this.entry(id);
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }
  private publish(entry: Entry, patch: Partial<NotesSnapshot>) {
    entry.snapshot = { ...entry.snapshot, ...patch };
    entry.listeners.forEach((listener) => listener());
  }

  hydrate(id: string, value: NotesValue) {
    const entry = this.entry(id);
    if (!entry.snapshot.dirty && value.notesUpdatedAt >= entry.snapshot.notesUpdatedAt) {
      if (value.notesMarkdown !== entry.snapshot.notesMarkdown || value.notesUpdatedAt !== entry.snapshot.notesUpdatedAt) {
        this.publish(entry, value);
      }
    }
  }

  edit(id: string, content: string) {
    const entry = this.entry(id);
    entry.revision++;
    this.publish(entry, { notesMarkdown: content, dirty: true, status: "saving", error: undefined });
    try { this.storage.setItem(this.key(id), content); }
    catch { this.publish(entry, { status: "error", error: "恢复草稿暂时无法保存，请勿关闭应用" }); }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => { void this.flush(id).catch(() => undefined); }, 500);
  }

  async flush(id: string): Promise<void> {
    const entry = this.entry(id);
    clearTimeout(entry.timer);
    if (entry.pending) {
      await entry.pending;
      if (entry.snapshot.dirty) return this.flush(id);
      return;
    }
    if (!entry.snapshot.dirty) return;
    const revision = entry.revision;
    const content = entry.snapshot.notesMarkdown;
    this.publish(entry, { status: "saving", error: undefined });
    const pending = (async () => {
      try {
        const saved = await this.save(id, content);
        if (entry.revision === revision) {
          try { this.storage.removeItem(this.key(id)); }
          catch { throw new Error("笔记已写入，但恢复草稿清理失败，请重试"); }
          this.publish(entry, { ...saved, dirty: false, status: "saved", error: undefined });
        } else {
          // Acknowledgement only advances persisted version, never overwrites newer text.
          this.publish(entry, { notesUpdatedAt: saved.notesUpdatedAt });
        }
      } catch (error) {
        this.publish(entry, { status: "error", error: error instanceof Error ? error.message : "笔记保存失败" });
        throw error;
      }
    })();
    entry.pending = pending;
    try { await pending; } finally { entry.pending = undefined; }
    if (entry.snapshot.dirty) return this.flush(id);
  }

  async flushAll() {
    const results = await Promise.allSettled([...this.entries.keys()].map((id) => this.flush(id)));
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }

  forget(ids: string[]) {
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (entry) clearTimeout(entry.timer);
      this.entries.delete(id);
      this.storage.removeItem(this.key(id));
    }
  }

  forgetAll() { this.forget([...this.entries.keys()]); }
}

export function insertNotePrefix(value: string, start: number, end: number, prefix: string) {
  const leading = start > 0 && value[start - 1] !== "\n" ? "\n" : "";
  const insertion = leading + prefix + value.slice(start, end);
  return { value: value.slice(0, start) + insertion + value.slice(end), cursor: start + insertion.length };
}
