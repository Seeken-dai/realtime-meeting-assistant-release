from startup_timing import StartupTimeline, summarize


now = [10.0]
events = []
timeline = StartupTimeline(
    lambda stage, **details: events.append({"stage": stage, **details}),
    clock=lambda: now[0],
)
now[0] += 0.125
timeline.mark(
    "knowledge_ready",
    documentCount=2,
    path="D:/private/customer.md",
    transcript="secret",
)
timeline.mark("knowledge_ready", documentCount=99)

assert events == [
    {
        "stage": "knowledge_ready",
        "localElapsedMs": 125.0,
        "documentCount": 2,
    }
]
assert summarize(range(1, 21)) == {
    "samples": 20,
    "medianMs": 10.5,
    "p95Ms": 19.0,
    "maxMs": 20.0,
}

print("ok: monotonic anonymous bridge startup timing + 20-sample summary")
