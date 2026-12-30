const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const DEFAULT_MIRRORS = ["https://huggingface.co", "https://hf-mirror.com"];
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const LEGACY_LOCAL_MODEL_IDS = new Set(["zipformer-zh-14m"]);

function sizeOf(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  return info?.isFile() ? info.size : 0;
}

async function matches(file, entry) {
  if (sizeOf(file) !== entry.size) return false;
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex") === entry.sha256;
}

function normalizeMirrorBase(raw) {
  const text = String(raw || "").trim().replace(/\/+$/, "");
  if (!text) return null;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

class LocalAsrModels {
  constructor(root, catalog, fetchFile, inUse, options = {}) {
    this.root = root;
    this.catalog = catalog;
    this.fetchFile = fetchFile;
    this.inUse = inUse;
    this.connectTimeoutMs =
      Number(options.connectTimeoutMs) > 0
        ? Number(options.connectTimeoutMs)
        : DEFAULT_CONNECT_TIMEOUT_MS;
    this.idleTimeoutMs =
      Number(options.idleTimeoutMs) > 0
        ? Number(options.idleTimeoutMs)
        : DEFAULT_IDLE_TIMEOUT_MS;
    this.operations = new Map();
    this.preferredMirror = null;
  }

  model(id) {
    const model = id ? this.catalog.find((item) => item.id === id) : this.catalog[0];
    if (!model) throw new Error("本地转写模型无效");
    return model;
  }

  isLegacyInstalled(id) {
    if (!LEGACY_LOCAL_MODEL_IDS.has(id)) return false;
    const marker = path.join(this.root, id, ".revision");
    return sizeOf(marker) > 0;
  }

  installed(model) {
    const dir = path.join(this.root, model.id);
    const marker = path.join(dir, ".revision");
    return sizeOf(marker) === model.revision.length &&
      fs.readFileSync(marker, "utf8") === model.revision &&
      model.files.every((entry) => sizeOf(path.join(dir, entry.path)) === entry.size);
  }

  requireReady(id) {
    if (id && !this.catalog.some((item) => item.id === id) && this.isLegacyInstalled(id)) {
      return id;
    }
    const model = this.model(id);
    if (this.operations.has(model.id) || !this.installed(model)) {
      throw new Error(`请在「设置 → 实时转写」安装 ${model.label} 后开始使用`);
    }
    return model.id;
  }

  hasActiveOperations() {
    return this.operations.size > 0;
  }

  list() {
    return this.catalog.map((model) => {
      const running = this.operations.get(model.id);
      return {
        id: model.id,
        label: model.label,
        description: model.description,
        arch: model.arch ?? null,
        sizeBytes: model.files.reduce((sum, entry) => sum + entry.size, 0),
        installed: !running && this.installed(model),
        hasDownload: fs.existsSync(path.join(this.root, `.${model.id}.download`)),
        action: running?.action ?? null,
        downloadedBytes: running?.downloadedBytes ?? 0,
        activeMirror: running?.activeMirror ?? null,
        inUse: this.inUse(model.id),
      };
    });
  }

  resolveMirrors(model) {
    const configured = Array.isArray(model?.mirrors) ? model.mirrors : [];
    const rawList = [...configured, ...DEFAULT_MIRRORS];
    const unique = [];
    for (const item of rawList) {
      const normalized = normalizeMirrorBase(item);
      if (normalized && !unique.includes(normalized)) {
        unique.push(normalized);
      }
    }
    if (this.preferredMirror && unique.includes(this.preferredMirror)) {
      return [
        this.preferredMirror,
        ...unique.filter((item) => item !== this.preferredMirror),
      ];
    }
    return unique;
  }

  cancelDownload(id) {
    if (!id) return { ok: false, reason: "invalid-model" };
    const { id: key } = this.model(id);
    const running = this.operations.get(key);
    if (!running || running.action !== "installing") {
      return { ok: false, reason: "not-installing" };
    }
    running.cancelled = true;
    running.cancelController.abort(new Error("已取消模型下载"));
    return { ok: true };
  }

  cancelAll() {
    for (const running of this.operations.values()) {
      if (running.action === "installing" && running.cancelController) {
        running.cancelled = true;
        running.cancelController.abort(new Error("已取消模型下载"));
      }
    }
  }

  async removeDirectory(dir) {
    const entry = await fs.promises.lstat(dir).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!entry) return;
    const root = await fs.promises.realpath(this.root);
    const target = await fs.promises.realpath(dir);
    if (!entry.isDirectory() || path.relative(root, target) !== path.basename(dir)) {
      throw new Error("模型目录位置异常，无法清理");
    }
    await fs.promises.rm(target, { recursive: true, force: true });
  }

  async install(id) {
    if (!id) throw new Error("请选择本地转写模型");
    const model = this.model(id);
    if (this.operations.has(model.id)) throw new Error("该模型正在维护");
    if (this.installed(model)) return;
    if (this.inUse(model.id)) throw new Error("该模型正在使用");
    const cancelController = new AbortController();
    const state = {
      action: "installing",
      downloadedBytes: 0,
      cancelController,
      cancelled: false,
      activeMirror: null,
    };
    this.operations.set(model.id, state);
    const staging = path.join(this.root, `.${model.id}.download`);
    const target = path.join(this.root, model.id);
    try {
      await fs.promises.mkdir(staging, { recursive: true });
      const root = await fs.promises.realpath(this.root);
      if (path.relative(root, await fs.promises.realpath(staging)) !== path.basename(staging)) {
        throw new Error("模型下载目录位置异常");
      }
      let verifiedBytes = 0;
      for (const entry of model.files) {
        if (state.cancelled) throw new Error("已取消模型下载");
        const file = path.join(staging, entry.path);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        if (!(await matches(file, entry))) {
          await this.download(model, entry, file, (bytes) => {
            state.downloadedBytes = verifiedBytes + bytes;
          }, state);
        }
        verifiedBytes += entry.size;
        state.downloadedBytes = verifiedBytes;
      }
      if (state.cancelled) throw new Error("已取消模型下载");
      await fs.promises.writeFile(path.join(staging, ".revision"), model.revision);
      await this.removeDirectory(target);
      await fs.promises.rename(staging, target);
    } finally {
      this.operations.delete(model.id);
    }
  }

  async download(model, entry, file, progress, state = null) {
    const partial = `${file}.part`;
    const cancelSignal = state?.cancelController?.signal;
    const mirrors = this.resolveMirrors(model);
    let lastError = null;

    for (const mirrorBase of mirrors) {
      if (state?.cancelled || cancelSignal?.aborted) {
        throw cancelSignal?.reason || new Error("已取消模型下载");
      }
      if (state) state.activeMirror = mirrorBase;
      const attemptController = new AbortController();
      let timer;
      const setTimer = (ms, message) => {
        clearTimeout(timer);
        timer = setTimeout(() => attemptController.abort(new Error(message)), ms);
        timer.unref?.();
      };
      const onCancel = () => {
        attemptController.abort(cancelSignal.reason || new Error("已取消模型下载"));
      };
      if (cancelSignal) {
        cancelSignal.addEventListener("abort", onCancel, { once: true });
      }
      try {
        const offset = sizeOf(partial);
        if (offset !== entry.size) {
          const resumeAt = offset < entry.size ? offset : 0;
          const headers = resumeAt ? { Range: `bytes=${resumeAt}-` } : {};
          setTimer(this.connectTimeoutMs, "模型下载连接超时，正在切换镜像");
          const url = `${mirrorBase}/${model.repo}/resolve/${model.revision}/${entry.path}?download=true`;
          const response = await this.fetchFile(url, {
            signal: attemptController.signal,
            headers,
            cache: "no-store",
          });
          const resume = response.status === 206 &&
            response.headers.get("content-range")?.startsWith(`bytes ${resumeAt}-`);
          if (!response.body || (response.status !== 200 && !resume)) {
            await response.body?.cancel?.().catch(() => undefined);
            throw new Error(`模型下载失败（HTTP ${response.status}）`);
          }
          let received = resume ? resumeAt : 0;
          progress(received);
          setTimer(this.idleTimeoutMs, "模型下载超时，请重试");
          const idleMs = this.idleTimeoutMs;
          const meter = new Transform({
            transform(chunk, _encoding, done) {
              setTimer(idleMs, "模型下载超时，请重试");
              received += chunk.length;
              if (received > entry.size) {
                done(new Error("模型文件大小与校验清单不符"));
                return;
              }
              progress(received);
              done(null, chunk);
            },
          });
          await pipeline(
            Readable.fromWeb(response.body),
            meter,
            fs.createWriteStream(partial, { flags: resume ? "a" : "w" }),
            { signal: attemptController.signal },
          );
        }
        if (!(await matches(partial, entry))) {
          await fs.promises.rm(partial, { force: true });
          throw new Error("模型文件未通过 SHA-256 校验，请重试");
        }
        await fs.promises.rename(partial, file);
        this.preferredMirror = mirrorBase;
        return;
      } catch (error) {
        if (state?.cancelled || cancelSignal?.aborted) {
          throw cancelSignal?.reason || new Error("已取消模型下载");
        }
        lastError = attemptController.signal.aborted
          ? attemptController.signal.reason || error
          : error;
      } finally {
        clearTimeout(timer);
        if (cancelSignal) {
          cancelSignal.removeEventListener("abort", onCancel);
        }
      }
    }

    throw lastError || new Error("模型下载失败，请检查网络连接");
  }

  async uninstall(id) {
    if (!id) throw new Error("请选择本地转写模型");
    const { id: key } = this.model(id);
    if (this.operations.has(key)) throw new Error("该模型正在维护");
    if (this.inUse(key)) throw new Error("该模型正在使用，请先结束会议或等待测试完成");
    this.operations.set(key, { action: "removing", downloadedBytes: 0 });
    try {
      await this.removeDirectory(path.join(this.root, key));
      await this.removeDirectory(path.join(this.root, `.${key}.download`));
    } finally {
      this.operations.delete(key);
    }
  }
}

module.exports = { LocalAsrModels, DEFAULT_MIRRORS };
