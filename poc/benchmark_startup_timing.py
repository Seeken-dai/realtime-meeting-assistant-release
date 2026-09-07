"""Repeatable synthetic START-01 baseline (no device, network or real data)."""

import hashlib
import io
import json
import platform
import tempfile
import time
import wave
from pathlib import Path

from startup_timing import StartupTimeline, summarize


class FakeAsr:
    def __init__(self):
        self.callback = None

    def start(self, callback):
        self.callback = callback

    def send(self, pcm):
        if self.callback:
            self.callback("合成转写", None, True, 20)


def make_wav(path, seconds):
    pcm = (b"\x00\x00\x10\x00\xf0\xff\x00\x00" * 4000) * seconds
    with wave.open(str(path), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16000)
        output.writeframes(pcm)


def one_run(documents, enroll_samples, online):
    events = []
    timeline = StartupTimeline(
        lambda stage, **details: events.append({"stage": stage, **details})
    )
    timeline.mark("bridge_started")

    chunks = []
    for document in documents:
        chunks.extend(document.read_text(encoding="utf8").splitlines())
    timeline.mark(
        "knowledge_ready",
        documentCount=len(documents),
        chunkCount=len(chunks),
    )

    hashlib.sha256("\n".join(chunks).encode()).digest()
    timeline.mark("llm_ready")
    hashlib.sha256(b"synthetic-hotwords").digest()
    timeline.mark("hotwords_ready", hotwordCount=2)

    primary = FakeAsr()
    secondary = FakeAsr() if online else None
    timeline.mark("asr_objects_ready", online=online)

    for sample in enroll_samples:
        with wave.open(str(sample), "rb") as source:
            hashlib.sha256(source.readframes(source.getnframes())).digest()
    if enroll_samples:
        timeline.mark(
            "voiceprint_enroll_processed",
            enrollSamples=len(enroll_samples),
            enrollSegments=len(enroll_samples),
            cacheHit=False,
        )
    timeline.mark("ready")
    timeline.mark("begin_command_received")

    primary.start(lambda *_: timeline.mark("first_final"))
    if secondary:
        secondary.start(lambda *_: None)
    timeline.mark("asr_started")
    audio_source = io.BytesIO(b"\x00\x00" * 320)
    timeline.mark("audio_source_opened")
    pcm = audio_source.read()
    sink = io.BytesIO()
    sink.write(pcm)
    timeline.mark("first_pcm_written")
    primary.send(pcm)
    return events


def main():
    scenarios = [
        ("in_person_empty", 0, 0, False),
        ("in_person_4_docs", 4, 0, False),
        ("in_person_1_voice", 0, 1, False),
        ("in_person_3_voice_4_docs", 4, 3, False),
        ("online_4_docs", 4, 0, True),
    ]
    report = {
        "schemaVersion": 1,
        "kind": "synthetic-startup-micro-baseline",
        "runsPerScenario": 20,
        "environment": {
            "python": platform.python_version(),
            "platform": platform.platform(),
        },
        "limitations": [
            "使用假 ASR、合成静音 WAV 和临时虚构文档。",
            "不加载真实声纹/VAD 模型，不访问麦克风、会议材料或线上服务。",
            "结果只验证计时链和可复测统计，不代表开发态或安装包真实启动耗时。",
        ],
        "scenarios": [],
    }
    with tempfile.TemporaryDirectory(prefix="meeting-startup-baseline-") as root:
        base = Path(root)
        docs = []
        for index in range(4):
            document = base / f"synthetic-{index}.md"
            document.write_text((f"虚构资料 {index}\n" * 1000), encoding="utf8")
            docs.append(document)
        voices = []
        for index in range(3):
            sample = base / f"synthetic-voice-{index}.wav"
            make_wav(sample, 2)
            voices.append(sample)

        for name, doc_count, voice_count, online in scenarios:
            stage_values = {}
            failures = 0
            for _ in range(20):
                try:
                    events = one_run(docs[:doc_count], voices[:voice_count], online)
                except Exception:
                    failures += 1
                    continue
                for event in events:
                    stage_values.setdefault(event["stage"], []).append(
                        event["localElapsedMs"]
                    )
            report["scenarios"].append(
                {
                    "name": name,
                    "documentCount": doc_count,
                    "enrollSamples": voice_count,
                    "online": online,
                    "failures": failures,
                    "clickToFirstPcm": summarize(stage_values.get("first_pcm_written", [])),
                    "clickToFirstFinal": summarize(stage_values.get("first_final", [])),
                    "ready": summarize(stage_values.get("ready", [])),
                    "stages": {
                        stage: summarize(values)
                        for stage, values in stage_values.items()
                    },
                }
            )
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
