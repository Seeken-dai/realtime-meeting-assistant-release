const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  parseRange,
  allowedAudioPath,
  createMeetingAudioHandler,
} = require("../electron/meeting-audio-protocol.cjs");

(async () => {
  assert.deepEqual(parseRange("bytes=10-19", 100), { start: 10, end: 19, partial: true });
  assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99, partial: true });
  assert.equal(parseRange("bytes=100-101", 100), null);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "meeting-audio-test-"));
  let rssDelta = 0;
  try {
    const recordings = path.join(root, "recordings");
    await fs.mkdir(recordings);
    const wav = path.join(recordings, "meeting-synthetic.wav");
    const logicalSize = 3 * 60 * 60 * 16000 * 2 + 44;
    const handle = await fs.open(wav, "w");
    await handle.truncate(logicalSize);
    await handle.write(Buffer.from("RIFF"), 0, 4, 0);
    await handle.write(Buffer.from("TAIL"), 0, 4, logicalSize - 4);
    await handle.close();
    const outside = path.join(root, "outside.wav");
    await fs.writeFile(outside, "private");

    assert.equal(allowedAudioPath(wav, recordings), wav);
    assert.equal(allowedAudioPath(outside, recordings), null);
    let deleted = false;
    const handler = createMeetingAudioHandler({
      recordingsRoot: recordings,
      lookup: (id) =>
        id === "meeting-synthetic" && !deleted
          ? { audioPath: wav }
          : id === "outside"
            ? { audioPath: outside }
            : null,
    });
    const before = process.memoryUsage().rss;
    const start = await handler(new Request("meeting-audio://record/meeting-synthetic", {
      headers: { Range: "bytes=0-43" },
    }));
    assert.equal(start.status, 206);
    assert.equal((await start.arrayBuffer()).byteLength, 44);
    const middleOffset = Math.floor(logicalSize / 2);
    const middle = await handler(new Request("meeting-audio://record/meeting-synthetic", {
      headers: { Range: `bytes=${middleOffset}-${middleOffset + 1023}` },
    }));
    assert.equal((await middle.arrayBuffer()).byteLength, 1024);
    const end = await handler(new Request("meeting-audio://record/meeting-synthetic", {
      headers: { Range: `bytes=${logicalSize - 4}-` },
    }));
    assert.equal(Buffer.from(await end.arrayBuffer()).toString(), "TAIL");
    rssDelta = process.memoryUsage().rss - before;
    assert.ok(rssDelta < 32 * 1024 * 1024, "range reads must not buffer the 3h file");

    assert.equal((await handler(new Request("meeting-audio://record/outside"))).status, 404);
    assert.equal((await handler(new Request("meeting-audio://record/missing"))).status, 404);
    assert.equal((await handler(new Request("meeting-audio://record/meeting-synthetic", {
      headers: { Range: `bytes=${logicalSize}-` },
    }))).status, 416);
    deleted = true;
    assert.equal((await handler(new Request("meeting-audio://record/meeting-synthetic"))).status, 404);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log(`ok: 3h sparse WAV range streaming + start/middle/end + path rejection (RSS delta ${(rssDelta / 1024 / 1024).toFixed(1)} MiB)`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
