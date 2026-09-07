"""Anonymous monotonic startup timing helpers.

Only stage names, durations, counts and booleans are emitted. Callers must not
pass transcript text, credentials or filesystem paths.
"""

import math
import statistics
import time


SAFE_DETAIL_KEYS = {
    "durationMs",
    "documentCount",
    "chunkCount",
    "enrollSamples",
    "enrollSegments",
    "hotwordCount",
    "cacheHit",
    "online",
}


class StartupTimeline:
    def __init__(self, callback, *, clock=time.perf_counter):
        self._callback = callback
        self._clock = clock
        self._started = clock()
        self._seen = set()

    def mark(self, stage, **details):
        if stage in self._seen:
            return
        self._seen.add(stage)
        safe = {}
        for key, value in details.items():
            if key not in SAFE_DETAIL_KEYS:
                continue
            if isinstance(value, bool):
                safe[key] = value
            elif isinstance(value, (int, float)) and math.isfinite(value):
                safe[key] = value
        self._callback(
            stage,
            localElapsedMs=round((self._clock() - self._started) * 1000, 3),
            **safe,
        )


def summarize(values):
    ordered = sorted(float(value) for value in values)
    if not ordered:
        return {"samples": 0, "medianMs": None, "p95Ms": None, "maxMs": None}
    p95_index = max(0, math.ceil(len(ordered) * 0.95) - 1)
    return {
        "samples": len(ordered),
        "medianMs": round(statistics.median(ordered), 3),
        "p95Ms": round(ordered[p95_index], 3),
        "maxMs": round(ordered[-1], 3),
    }
