import threading
import time

import desktop_bridge


events = []
desktop_bridge.emit = lambda event_type, **payload: events.append(
    {"type": event_type, **payload}
)


class FakeEngine:
    provider = "test"
    model = "fast-test"

    def __init__(self):
        self.started = threading.Event()
        self.release = threading.Event()

    def suggest(self, _context, count=3):
        self.started.set()
        self.release.wait(2)
        return {
            "suggestions": [
                {
                    "intent": "确认范围",
                    "script": "我先确认范围和验收标准。",
                    "type": "advisory",
                    "references": [],
                    "evidence": [],
                }
            ][:count],
            "hits": [],
        }


engine = FakeEngine()
session = desktop_bridge.BridgeSession(
    engine,
    me_label="me",
    debounce_sec=0.01,
    suggestion_count=2,
    scene="requirements",
)
session.transcript.append(
    {
        "id": "seed",
        "speaker": "对方",
        "speakerId": "other",
        "text": "我们先对齐当前需求范围，下周由产品负责整理验收标准。",
        "at": time.time(),
    }
)

worker = threading.Thread(target=session.fire_suggestion, daemon=True)
worker.start()
assert engine.started.wait(1), "fake request did not start"
session.on_transcript(
    "补充一个待办：下周由产品整理验收标准。",
    "other",
    True,
)
engine.release.set()
worker.join(2)
assert not worker.is_alive(), "suggestion worker did not finish"

suggestion_event = next(event for event in events if event["type"] == "suggestions")
assert suggestion_event["runtime"]["mergeCount"] == 0
assert suggestion_event["context"]
assert "memoryCandidates" not in suggestion_event
assert session._pending_merge_count == 1
assert session.pending, "latest context was not scheduled for one supplement"
with session._lock:
    if session._pending_timer is not None:
        session._pending_timer.cancel()
        session._pending_timer = None

short_engine = FakeEngine()
short_session = desktop_bridge.BridgeSession(
    short_engine,
    me_label="me",
    debounce_sec=0.01,
    suggestion_count=1,
    scene="requirements",
)
event_count_before_short_signal = len(events)
short_session.on_transcript("Decision: go with option B.", "other", True)
assert not short_engine.started.wait(0.1), "short phrases must use the normal incremental gate"
short_session.on_transcript("Please also check the implementation details and acceptance criteria before the next meeting.", "other", True)
assert short_engine.started.wait(1), "normal suggestions stopped working"
short_engine.release.set()
deadline = time.time() + 2
while time.time() < deadline and not any(
    item["type"] == "suggestions" for item in events[event_count_before_short_signal:]
):
    time.sleep(0.01)
short_events = events[event_count_before_short_signal:]
assert any(item["type"] == "suggestions" for item in short_events)
assert all("memoryCandidates" not in item for item in short_events)

# 1. Trigger classifier: filler vs urgent question/risk vs normal statement
assert desktop_bridge.classify_utterance_trigger("嗯嗯好的，你继续") == "filler"
assert desktop_bridge.classify_utterance_trigger("明白，没问题。") == "filler"
assert desktop_bridge.classify_utterance_trigger("私有化部署多少钱？") == "urgent"
assert desktop_bridge.classify_utterance_trigger("支持钉钉免登吗") == "urgent"
assert desktop_bridge.classify_utterance_trigger("这个简单改一下能不能免费送") == "urgent"
assert desktop_bridge.classify_utterance_trigger("Decision: go with option B.") == "normal"

# 2. Filler utterances must NOT accumulate _new_chars or trigger suggestions
filler_engine = FakeEngine()
filler_session = desktop_bridge.BridgeSession(
    filler_engine,
    me_label="me",
    debounce_sec=0.01,
    suggestion_count=2,
    scene="sales",
)
for _ in range(10):
    filler_session.on_transcript("嗯嗯好的，明白了，你继续。", "other", True)
assert filler_session._new_chars == 0, "filler must not accumulate _new_chars"
assert not filler_engine.started.wait(0.15), "filler must not trigger suggestions"


# 3. Urgent short question (< 40 chars) triggers fast-path AND streams suggestion_item before final suggestions
class StreamingFakeEngine:
    provider = "test"
    model = "stream-test"

    def __init__(self):
        self.started = threading.Event()

    def suggest(self, _context, count=3, on_suggestion=None):
        self.started.set()
        items = [
            {
                "intent": "先定部署边界",
                "script": "私有化报价按节点和实施周期算，我先确认你们的部署规模。",
                "type": "advisory",
                "references": [],
                "evidence": [],
            },
            {
                "intent": "追问运维环境",
                "script": "你们机房是内网隔离还是可联网？",
                "type": "clarify",
                "references": [],
                "evidence": [],
            },
        ][:count]
        if on_suggestion is not None:
            for idx, item in enumerate(items):
                on_suggestion(idx, item, [], 0.05 if idx == 0 else 0.05)
        return {
            "suggestions": items,
            "hits": [],
            "firstLatency": 0.05,
            "streamedCount": len(items),
        }


urgent_engine = StreamingFakeEngine()
urgent_session = desktop_bridge.BridgeSession(
    urgent_engine,
    me_label="me",
    debounce_sec=0.01,
    suggestion_count=2,
    scene="sales",
)
events_before_urgent = len(events)
urgent_session.on_transcript("私有化部署多少钱？", "other", True)
assert urgent_engine.started.wait(1.2), "urgent short question should bypass 40-char gate"
deadline = time.time() + 2
while time.time() < deadline and not any(
    item["type"] == "suggestions" for item in events[events_before_urgent:]
):
    time.sleep(0.01)
urgent_events = events[events_before_urgent:]
item_events = [e for e in urgent_events if e["type"] == "suggestion_item"]
final_events = [e for e in urgent_events if e["type"] == "suggestions"]
assert len(item_events) == 2, f"expected 2 streamed suggestion_item events, got {len(item_events)}"
assert len(final_events) == 1
assert item_events[0]["streamId"] == final_events[0]["streamId"]
assert final_events[0]["trigger"] == "auto_urgent"
assert final_events[0]["runtime"]["firstLatency"] == 0.05
assert final_events[0]["runtime"]["streamedCount"] == 2
assert final_events[0]["triggerExcerpt"] == "私有化部署多少钱？"


# 4. P1: running brief, live notes, adoption dedup feedback, tone switch, and single-card rewrite
class MemoryAwareFakeEngine:
    provider = "test"
    model = "memory-test"
    tone = "direct"

    def __init__(self):
        self.last_suggest_kwargs = None
        self.brief_called = threading.Event()

    def set_tone(self, tone, custom_tone_prompt=None):
        self.tone = tone
        return {"tone": tone, "label": tone}

    def summarize_brief(self, previous_brief, older_transcript):
        self.brief_called.set()
        return f"{previous_brief}已确认预算30万、6月底上线。".strip()

    def suggest(
        self,
        _context,
        count=3,
        on_suggestion=None,
        running_brief="",
        recent_feedback=None,
        meeting_notes="",
    ):
        self.last_suggest_kwargs = {
            "running_brief": running_brief,
            "recent_feedback": recent_feedback,
            "meeting_notes": meeting_notes,
        }
        items = [
            {
                "intent": "守住二开边界",
                "script": "二开工作量需按清单单算，先锁定核心范围。",
                "type": "advisory",
                "references": [],
                "evidence": [],
            }
        ][:count]
        return {"suggestions": items, "hits": []}

    def rewrite_suggestion(self, script, intent="", mode="shorter", **_kw):
        return {
            "intent": f"{intent}（精简）",
            "script": "先锁核心范围，二开另算。",
            "type": "advisory",
            "references": [],
            "evidence": [],
        }


mem_engine = MemoryAwareFakeEngine()
mem_session = desktop_bridge.BridgeSession(
    mem_engine,
    me_label="me",
    debounce_sec=0.01,
    suggestion_count=2,
    scene="sales",
)
# Seed > 2400 chars so >900 chars fall outside MAX_CONTEXT_CHARS (1200) and trigger brief update
for idx in range(60):
    mem_session.transcript.append(
        {
            "id": f"old-{idx}",
            "speaker": "对方",
            "speakerId": "other",
            "text": f"第{idx}轮讨论背景：预算卡死在30万以内，并且必须在6月底之前完成核心模块上线验收。",
            "at": time.time() - (60 - idx),
        }
    )

events_before_p1 = len(events)
mem_session.update_notes("底线：定制二开不免费送")
mem_session.set_tone("business")
mem_session.fire_suggestion(trigger="manual")
assert mem_engine.brief_called.wait(1.5), "running brief should update in background"
time.sleep(0.05)

first_p1_batch = next(
    e for e in events[events_before_p1:] if e["type"] == "suggestions"
)
mem_session.record_adopted(
    first_p1_batch["streamId"],
    position=0,
    intent="守住二开边界",
    script="二开工作量需按清单单算，先锁定核心范围。",
)
mem_session.fire_suggestion(trigger="manual")
assert "预算30万" in mem_engine.last_suggest_kwargs["running_brief"]
assert "定制二开不免费送" in mem_engine.last_suggest_kwargs["meeting_notes"]
assert any(
    "二开工作量需按清单单算" in (x.get("adoptedScript") or "")
    for x in (mem_engine.last_suggest_kwargs["recent_feedback"] or [])
)

mem_session.rewrite_suggestion(
    batch_id=first_p1_batch["streamId"],
    position=0,
    script="二开工作量需按清单单算，先锁定核心范围。",
    intent="守住二开边界",
    mode="shorter",
)
p1_events = events[events_before_p1:]
assert any(e["type"] == "tone_changed" and e["responseTone"] == "business" for e in p1_events)
assert any(e["type"] == "suggestion_adopted" and e["position"] == 0 for e in p1_events)
assert any(e["type"] == "suggestion_rewritten" and e["mode"] == "shorter" for e in p1_events)

print("ok: scheduler coalesces latest context, intent-aware trigger, NDJSON streaming, and P1 memory/tone/rewrite")

# An automatic pause is a status change, not a card or a failure. Manual still works.
class GateEngine(FakeEngine):
    def suggest(self, context, count=3, automatic=False):
        if automatic:
            return {"skipped": True, "suggestions": []}
        return super().suggest(context, count=count)


gate_engine = GateEngine()
gate_engine.release.set()
gate_session = desktop_bridge.BridgeSession(gate_engine, me_label="me", debounce_sec=0.01)
gate_session.transcript.append({"speaker": "我", "text": "已经说清楚了", "at": time.time()})
offset = len(events)
gate_session.fire_suggestion(trigger="auto_urgent")
assert events[-1]["status"] == "quiet"
assert not any(e["type"] in ("suggestions", "suggestion_item") for e in events[offset:])
assert not gate_session._recent_feedback
gate_session.fire_suggestion(trigger="manual")
assert events[-1]["type"] == "suggestions" and events[-1]["suggestions"]
print("ok: automatic silence and manual override")

# 5. On-demand intent pill (spec/gap/reply) works even when auto-suggestions are paused
class ModeAwareEngine:
    provider = "test"
    model = "mode-test"

    def __init__(self):
        self.calls = []
        self.done = threading.Event()

    def suggest(self, _context, count=3, automatic=False, assist_mode=None):
        self.calls.append((automatic, assist_mode))
        self.done.set()
        return {
            "suggestions": [
                {
                    "intent": "核对·导出权限名",
                    "script": "权限名就叫多语言服务_业务多语言导出。",
                    "type": "grounded",
                    "assistMode": assist_mode or "",
                    "references": [],
                    "evidence": [],
                }
            ][:count],
            "hits": [],
        }


mode_engine = ModeAwareEngine()
mode_session = desktop_bridge.BridgeSession(mode_engine, me_label="me", debounce_sec=0.01)
mode_session.transcript.append({"speaker": "我", "text": "权限名好像叫业务数据多语言导出", "at": time.time()})
mode_session.set_suggestions_paused(True)
mode_offset = len(events)
mode_session.suggest_now(assist_mode="spec")
assert mode_engine.done.wait(1.5), "manual on-demand mode must run even when auto-suggestions paused"
deadline = time.time() + 2
while time.time() < deadline and not any(
    e["type"] == "suggestions" for e in events[mode_offset:]
):
    time.sleep(0.01)
mode_events = events[mode_offset:]
assert mode_engine.calls == [(False, "spec")]
assert any(
    e["type"] == "suggestion_status" and e["status"] == "generating" and e.get("assistMode") == "spec"
    for e in mode_events
)
final_mode_ev = next(e for e in mode_events if e["type"] == "suggestions")
assert final_mode_ev["suggestions"][0]["assistMode"] == "spec"
print("ok: on-demand assist_mode bypasses auto-pause and propagates assistMode")
