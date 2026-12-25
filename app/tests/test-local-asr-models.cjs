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
  const model = {
    id: "test-model", label: "测试模型", repo: "test/model", revision: "test-revision",
    files: [{
      path: "weights.onnx",
      size: content.length,
      sha256: createHash("sha256").update(content).digest("hex"),
    }],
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
    console.log("ok: local model resume, integrity, in-use guard and uninstall");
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
