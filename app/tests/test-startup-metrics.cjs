const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  StartupRun,
  createJsonlWriter,
  safeDetails,
  summarizeRuns,
} = require("../electron/startup-metrics.cjs");

(async () => {
  const safe = safeDetails({
    documentCount: 3,
    cacheHit: false,
    path: "D:/private/customer.md",
    transcript: "secret",
    apiKey: "credential",
  });
  assert.deepEqual(safe, { documentCount: 3, cacheHit: false });

  const runs = [];
  for (let index = 0; index < 20; index += 1) {
    let now = 1000;
    const run = new StartupRun({ now: () => now, metadata: { documentCount: 4 } });
    now += 4 + index / 10;
    run.mark("spawn");
    now += 8;
    run.mark("bridge_first_event", { localElapsedMs: 2 });
    now += 10;
    run.mark("bridge_first_pcm_written", { localElapsedMs: 18 });
    runs.push(run.finish("completed"));
  }
  const summary = summarizeRuns(runs, "bridge_first_pcm_written");
  assert.deepEqual(summary, {
    samples: 20,
    measured: 20,
    failures: 0,
    medianMs: 22.9,
    p95Ms: 23.8,
    maxMs: 23.9,
  });

  const cancelled = new StartupRun();
  assert.equal(cancelled.finish("cancelled").status, "cancelled");
  const failed = new StartupRun();
  assert.equal(failed.finish("failed", { errorStage: "knowledge" }).status, "failed");

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "meeting-startup-test-"));
  try {
    const target = path.join(root, "startup.jsonl");
    const writer = createJsonlWriter(target);
    await Promise.all(runs.slice(0, 3).map((run) => writer.append(run)));
    await writer.flush();
    const records = (await fs.readFile(target, "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(records.length, 3);
    assert.equal(JSON.stringify(records).includes("private"), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log("ok: anonymous startup timeline + 20-run summary + cancel/failure completion");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
