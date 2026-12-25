const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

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

class LocalAsrModels {
  constructor(root, catalog, fetchFile, inUse) {
    this.root = root;
    this.catalog = catalog;
    this.fetchFile = fetchFile;
    this.inUse = inUse;
    this.operations = new Map();
  }

  model(id) {
    const model = id ? this.catalog.find((item) => item.id === id) : this.catalog[0];
    if (!model) throw new Error("本地转写模型无效");
    return model;
  }

  installed(model) {
    const dir = path.join(this.root, model.id);
    const marker = path.join(dir, ".revision");
    return sizeOf(marker) === model.revision.length &&
      fs.readFileSync(marker, "utf8") === model.revision &&
      model.files.every((entry) => sizeOf(path.join(dir, entry.path)) === entry.size);
  }

  requireReady(id) {
    const model = this.model(id);
    if (this.operations.has(model.id) || !this.installed(model)) {
      throw new Error(`请在「设置 → 实时转写」安装 ${model.label} 后开始使用`);
    }
    return model.id;
  }

  list() {
    return this.catalog.map((model) => {
      const running = this.operations.get(model.id);
      return {
        id: model.id,
        label: model.label,
        description: model.description,
        sizeBytes: model.files.reduce((sum, entry) => sum + entry.size, 0),
        installed: !running && this.installed(model),
        hasDownload: fs.existsSync(path.join(this.root, `.${model.id}.download`)),
        action: running?.action ?? null,
        downloadedBytes: running?.downloadedBytes ?? 0,
        inUse: this.inUse(model.id),
      };
    });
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
    const state = { action: "installing", downloadedBytes: 0 };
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
        const file = path.join(staging, entry.path);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        if (!(await matches(file, entry))) {
          await this.download(model, entry, file, (bytes) => {
            state.downloadedBytes = verifiedBytes + bytes;
          });
        }
        verifiedBytes += entry.size;
        state.downloadedBytes = verifiedBytes;
      }
      await fs.promises.writeFile(path.join(staging, ".revision"), model.revision);
      await this.removeDirectory(target);
      await fs.promises.rename(staging, target);
    } finally {
      this.operations.delete(model.id);
    }
  }

  async download(model, entry, file, progress) {
    const partial = `${file}.part`;
    const controller = new AbortController();
    let timer;
    const refreshTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new Error("模型下载超时，请重试")), 60_000);
      timer.unref();
    };
    try {
      const offset = sizeOf(partial);
      if (offset !== entry.size) {
        const resumeAt = offset < entry.size ? offset : 0;
        const headers = resumeAt ? { Range: `bytes=${resumeAt}-` } : {};
        refreshTimeout();
        const response = await this.fetchFile(
          `https://huggingface.co/${model.repo}/resolve/${model.revision}/${entry.path}?download=true`,
          { signal: controller.signal, headers, cache: "no-store" },
        );
        const resume = response.status === 206 &&
          response.headers.get("content-range")?.startsWith(`bytes ${resumeAt}-`);
        if (!response.body || (response.status !== 200 && !resume)) {
          await response.body?.cancel();
          throw new Error(`模型下载失败（HTTP ${response.status}）`);
        }
        let received = resume ? resumeAt : 0;
        progress(received);
        const meter = new Transform({
          transform(chunk, _encoding, done) {
            refreshTimeout();
            received += chunk.length;
            if (received > entry.size) {
              done(new Error("模型文件大小与校验清单不符"));
              return;
            }
            progress(received);
            done(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(response.body), meter,
          fs.createWriteStream(partial, { flags: resume ? "a" : "w" }), { signal: controller.signal });
      }
    } catch (error) {
      throw controller.signal.aborted ? controller.signal.reason : error;
    } finally {
      clearTimeout(timer);
    }
    if (!(await matches(partial, entry))) {
      await fs.promises.rm(partial, { force: true });
      throw new Error("模型文件未通过 SHA-256 校验，请重试");
    }
    await fs.promises.rename(partial, file);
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

module.exports = { LocalAsrModels };
