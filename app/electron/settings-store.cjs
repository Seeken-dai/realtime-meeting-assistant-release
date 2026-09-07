const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

async function atomicWriteJson(target, value, io = fs) {
  const directory = path.dirname(target);
  await io.mkdir(directory, { recursive: true });
  const temp = `${target}.${process.pid}-${crypto.randomUUID()}.tmp`;
  try {
    await io.writeFile(temp, JSON.stringify(value, null, 2), "utf8");
    await io.rename(temp, target);
  } catch (error) {
    await io.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

class SettingsStore {
  constructor(target, options = {}) {
    this.target = target;
    this.writeJson = options.writeJson || atomicWriteJson;
    this.pending = null;
    this.running = null;
    this.idleWaiters = [];
  }

  async load() {
    try {
      return JSON.parse(await fs.readFile(this.target, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  save(state) {
    return new Promise((resolve, reject) => {
      if (!this.pending) this.pending = { state, waiters: [] };
      else this.pending.state = state;
      this.pending.waiters.push({ resolve, reject });
      this.#pump();
    });
  }

  async #pump() {
    if (this.running) return this.running;
    this.running = (async () => {
      while (this.pending) {
        const batch = this.pending;
        this.pending = null;
        try {
          await this.writeJson(this.target, batch.state);
          for (const waiter of batch.waiters) waiter.resolve({ ok: true });
        } catch (error) {
          for (const waiter of batch.waiters) waiter.reject(error);
        }
      }
    })().finally(() => {
      this.running = null;
      if (this.pending) this.#pump();
      else this.#resolveIdle();
    });
    return this.running;
  }

  flush() {
    if (!this.running && !this.pending) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  #resolveIdle() {
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}

module.exports = { SettingsStore, atomicWriteJson };
