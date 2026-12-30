const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalAsrModels } = require("../electron/local-asr-models.cjs");

async function main() {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "local-asr-models-test-"));
  const content = Buffer.from("model weights");
  const content2 = Buffer.from("tokens file");
  const model = {
    id: "test-model",
    arch: "paraformer_online",
    label: "测试模型",
    description: "测试双语流式模型",
    repo: "test/model",
    revision: "test-revision",
    mirrors: ["https://huggingface.co", "https://hf-mirror.com"],
    files: [
      {
        path: "weights.onnx",
        size: content.length,
        sha256: createHash("sha256").update(content).digest("hex"),
      },
    ],
  };
  const staging = path.join(root, ".test-model.download");
  let inUse = false;
  let corrupt = false;
  let requests = 0;
  const manager = new LocalAsrModels(root, [model], async (_url, opts) => {
    requests++;
    if (corrupt) return new Response(Buffer.alloc(content.length));
    assert.equal(opts.headers.Range, "bytes=4-");
    return new Response(content.subarray(4), {
      status: 206,
      headers: { "Content-Range": `bytes 4-${content.length - 1}/${content.length}` },
    });
  }, () => inUse);
  try {
    assert.throws(() => manager.requireReady(model.id), /安装/);
    await assert.rejects(manager.uninstall("../"), /无效/);
    await fs.mkdir(staging);
    await fs.writeFile(path.join(staging, "weights.onnx.part"), content.subarray(0, 4));
    const operation = manager.install(model.id);
    assert.equal(manager.list()[0].action, "installing");
    assert.equal(manager.list()[0].arch, "paraformer_online");
    await assert.rejects(manager.uninstall(model.id), /正在维护/);
    await operation;
    assert.equal(manager.requireReady(model.id), model.id);
    assert.deepEqual(await fs.readFile(path.join(root, model.id, "weights.onnx")), content);
    await manager.install(model.id);
    assert.equal(requests, 1, "installed models should not download again");
    inUse = true;
    await assert.rejects(manager.uninstall(model.id), /正在使用/);
    inUse = false;
    await manager.uninstall(model.id);
    assert.equal(manager.list()[0].installed, false);
    assert.deepEqual(await fs.readdir(root), []);

    corrupt = true;
    await assert.rejects(manager.install(model.id), /SHA-256/);
    assert.equal(manager.list()[0].installed, false);
    await manager.uninstall(model.id);
    assert.deepEqual(await fs.readdir(root), []);

    // ── Mirror fallback & preferred mirror stickiness across multi-file models ──
    const multiFileModel = {
      ...model,
      id: "multi-mirror-model",
      files: [
        {
          path: "weights.onnx",
          size: content.length,
          sha256: createHash("sha256").update(content).digest("hex"),
        },
        {
          path: "tokens.txt",
          size: content2.length,
          sha256: createHash("sha256").update(content2).digest("hex"),
        },
      ],
    };
    const requestedUrls = [];
    const fallbackMgr = new LocalAsrModels(
      root,
      [multiFileModel],
      async (url) => {
        requestedUrls.push(url);
        if (url.startsWith("https://huggingface.co/")) {
          throw new Error("ECONNRESET");
        }
        const body = url.includes("tokens.txt") ? content2 : content;
        return new Response(body, { status: 200 });
      },
      () => false,
    );
    await fallbackMgr.install(multiFileModel.id);
    assert.equal(fallbackMgr.requireReady(multiFileModel.id), multiFileModel.id);
    // File 1 fails on huggingface.co -> falls back to hf-mirror.com;
    // File 2 goes straight to sticky preferred mirror hf-mirror.com!
    assert.equal(requestedUrls.length, 3);
    assert.ok(requestedUrls[0].startsWith("https://huggingface.co/"));
    assert.ok(requestedUrls[1].startsWith("https://hf-mirror.com/"));
    assert.ok(requestedUrls[2].startsWith("https://hf-mirror.com/"));

    // ── Cancel download mid-flight (must abort immediately without trying next mirror) ──
    const cancelUrls = [];
    let releaseFetch;
    const cancelMgr = new LocalAsrModels(
      root,
      [model],
      async (url, opts) => {
        cancelUrls.push(url);
        return await new Promise((_resolve, reject) => {
          opts.signal.addEventListener("abort", () => {
            reject(opts.signal.reason || new Error("aborted"));
          });
          if (releaseFetch) releaseFetch();
        });
      },
      () => false,
    );
    const fetchStarted = new Promise((resolve) => { releaseFetch = resolve; });
    const installPromise = cancelMgr.install(model.id);
    await fetchStarted;
    assert.equal(cancelMgr.hasActiveOperations(), true);
    assert.deepEqual(cancelMgr.cancelDownload(model.id), { ok: true });
    await assert.rejects(installPromise, /已取消模型下载/);
    assert.equal(cancelUrls.length, 1, "cancelled download must NOT retry fallback mirrors");
    assert.equal(cancelMgr.hasActiveOperations(), false);
    assert.equal(cancelMgr.list()[0].action, null);
    assert.equal(cancelMgr.cancelDownload(model.id).ok, false);

    // ── Legacy zipformer-zh-14m backward-compat when already installed on disk ──
    assert.throws(() => cancelMgr.requireReady("zipformer-zh-14m"), /无效/);
    await fs.mkdir(path.join(root, "zipformer-zh-14m"), { recursive: true });
    await fs.writeFile(path.join(root, "zipformer-zh-14m", ".revision"), "legacy-rev");
    assert.equal(cancelMgr.requireReady("zipformer-zh-14m"), "zipformer-zh-14m");

    // ── Verify real poc/local_asr_models.json manifest structure ──
    const manifest = require(path.resolve(__dirname, "../../poc/local_asr_models.json"));
    assert.ok(Array.isArray(manifest) && manifest.length >= 2);
    for (const item of manifest) {
      assert.ok(item.id && item.arch && Array.isArray(item.mirrors) && item.mirrors.length >= 2);
    }

    console.log("ok: local model resume, integrity, mirror fallback, cancelDownload, legacy compat & manifest");
  } finally {
    const actualRoot = await fs.realpath(root);
    assert.equal(path.dirname(actualRoot), temp);
    await fs.rm(actualRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
