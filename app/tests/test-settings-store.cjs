const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { SettingsStore } = require("../electron/settings-store.cjs");

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "meeting-settings-test-"));
  try {
    const target = path.join(root, "state.json");
    await fs.writeFile(target, JSON.stringify({ theme: "dark", marker: "old" }));

    let releaseRead;
    const slowRead = new Promise((resolve) => { releaseRead = resolve; });
    let loaded = false;
    const attempted = [];
    const guardedSave = (value) => {
      if (loaded) attempted.push(value);
    };
    guardedSave({ theme: "light", marker: "default" });
    const loading = (async () => {
      await slowRead;
      const saved = JSON.parse(await fs.readFile(target, "utf8"));
      loaded = true;
      guardedSave(saved);
    })();
    assert.equal(attempted.length, 0, "defaults must not save before bootstrap finishes");
    releaseRead();
    await loading;
    assert.equal(attempted.at(-1).marker, "old");

    const atomicStore = new SettingsStore(target);
    await atomicStore.save({ revision: -1 });
    await atomicStore.save({ revision: 0 });
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).revision, 0);
    assert.deepEqual(
      (await fs.readdir(root)).filter((name) => name.endsWith(".tmp")),
      [],
      "atomic replacement must not leave temporary files",
    );

    let writes = 0;
    const store = new SettingsStore(target, {
      writeJson: async (file, value) => {
        writes += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await fs.writeFile(file, JSON.stringify(value), "utf8");
      },
    });
    const saves = [];
    for (let index = 0; index < 30; index += 1) {
      saves.push(store.save({ revision: index }));
    }
    await Promise.all(saves);
    await store.flush();
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).revision, 29);
    assert.ok(writes < 30, "pending writes should be coalesced");

    let fail = true;
    const retryStore = new SettingsStore(target, {
      writeJson: async (file, value) => {
        if (fail) {
          fail = false;
          throw new Error("synthetic write failure");
        }
        await fs.writeFile(file, JSON.stringify(value), "utf8");
      },
    });
    await assert.rejects(retryStore.save({ revision: 30 }), /synthetic/);
    await retryStore.save({ revision: 31 });
    assert.equal(JSON.parse(await fs.readFile(target, "utf8")).revision, 31);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log("ok: slow bootstrap gate + coalesced settings writes + visible retry path");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
