const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const path = require("node:path");

const SAFE_DETAIL_KEYS = new Set([
  "localElapsedMs",
  "durationMs",
  "documentCount",
  "chunkCount",
  "enrollSamples",
  "enrollSegments",
  "hotwordCount",
  "warmupElapsedMs",
  "cacheHit",
  "online",
  "packaged",
  "meetingOrdinal",
  "prepared",
  "errorStage",
]);

function safeDetails(details = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(details || {})) {
    if (!SAFE_DETAIL_KEYS.has(key)) continue;
    if (typeof value === "boolean") safe[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
    else if (key === "errorStage" && value) safe[key] = String(value).slice(0, 80);
  }
  return safe;
}

class StartupRun {
  constructor(options = {}) {
    this.id = options.id || crypto.randomUUID();
    this.now = options.now || (() => Number(process.hrtime.bigint()) / 1e6);
    this.started = this.now();
    this.events = [];
    this.metadata = safeDetails(options.metadata);
    this.finished = false;
    this.mark(options.initialStage || "click_received");
  }

  mark(stage, details = {}) {
    if (this.finished) return;
    this.events.push({
      stage: String(stage).slice(0, 80),
      elapsedMs: Math.max(0, Math.round((this.now() - this.started) * 1000) / 1000),
      ...safeDetails(details),
    });
  }

  finish(status, details = {}) {
    if (this.finished) return this.toJSON();
    this.mark("result", { ...details, errorStage: details.errorStage });
    this.finished = true;
    this.status = ["completed", "cancelled", "failed"].includes(status)
      ? status
      : "failed";
    return this.toJSON();
  }

  toJSON() {
    return {
      schemaVersion: 1,
      runId: this.id,
      status: this.status || "running",
      metadata: this.metadata,
      events: this.events,
    };
  }
}

function createJsonlWriter(target) {
  let queue = Promise.resolve();
  let directoryReady = null;
  return {
    append(record) {
      queue = queue
        .catch(() => undefined)
        .then(() => {
          // 首次写入前确保父目录存在（userData 目录可能尚未创建）。
          if (!directoryReady) {
            directoryReady = fs.mkdir(path.dirname(target), { recursive: true });
          }
          return directoryReady.then(() =>
            fs.appendFile(target, `${JSON.stringify(record)}\n`, "utf8"),
          );
        });
      return queue;
    },
    flush() {
      return queue;
    },
  };
}

function summarizeRuns(runs, metricStage) {
  const values = [];
  let failures = 0;
  for (const run of runs) {
    if (run.status !== "completed") failures += 1;
    const event = run.events?.find((item) => item.stage === metricStage);
    if (event && Number.isFinite(event.elapsedMs)) values.push(event.elapsedMs);
  }
  values.sort((a, b) => a - b);
  const percentile = (p) =>
    values.length ? values[Math.ceil(values.length * p) - 1] : null;
  return {
    samples: runs.length,
    measured: values.length,
    failures,
    medianMs: percentile(0.5),
    p95Ms: percentile(0.95),
    maxMs: values.length ? values.at(-1) : null,
  };
}

module.exports = { StartupRun, createJsonlWriter, safeDetails, summarizeRuns };
