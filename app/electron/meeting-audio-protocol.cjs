const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

function parseRange(header, size) {
  if (!header) return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!match) return null;
  let start;
  let end;
  if (match[1] === "" && match[2] !== "") {
    const suffix = Number(match[2]);
    if (!Number.isInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Number(match[2]);
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) {
    return null;
  }
  return { start, end: Math.min(end, size - 1), partial: true };
}

function allowedAudioPath(candidate, recordingsRoot) {
  if (!candidate) return null;
  const resolved = path.resolve(String(candidate));
  const relative = path.relative(path.resolve(recordingsRoot), resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  if (path.extname(resolved).toLowerCase() !== ".wav") return null;
  return resolved;
}

function createMeetingAudioHandler({ recordingsRoot, lookup }) {
  return async function handle(request) {
    const url = new URL(request.url);
    if (url.hostname !== "record") return new Response("Not found", { status: 404 });
    const id = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return new Response("Bad meeting id", { status: 400 });
    const record = lookup(id);
    const audioPath = allowedAudioPath(record?.audioPath, recordingsRoot);
    if (!audioPath) return new Response("Audio not available", { status: 404 });
    let stat;
    try {
      stat = fs.statSync(audioPath);
    } catch {
      return new Response("Audio file missing", { status: 404 });
    }
    if (!stat.isFile() || stat.size <= 0) return new Response("Audio file missing", { status: 404 });
    const range = parseRange(request.headers.get("range"), stat.size);
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${stat.size}`, "Accept-Ranges": "bytes" },
      });
    }
    const headers = {
      "Accept-Ranges": "bytes",
      "Content-Type": "audio/wav",
      "Content-Length": String(range.end - range.start + 1),
      "Cache-Control": "no-store",
    };
    if (range.partial) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${stat.size}`;
    const stream = fs.createReadStream(audioPath, { start: range.start, end: range.end });
    return new Response(Readable.toWeb(stream), {
      status: range.partial ? 206 : 200,
      headers,
    });
  };
}

module.exports = { parseRange, allowedAudioPath, createMeetingAudioHandler };
