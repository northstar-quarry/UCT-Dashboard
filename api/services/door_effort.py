"""The Create Indicator door's effort (speed5, 2026-12-07). Its own module: `definition_concierge` may hold no string
constant that equals an engine name ("high", "low", "max"; tests/test_definition_concierge.py)."""
from __future__ import annotations

import os
from typing import Any, Dict

#: ⭐⭐ (2026-12-07 speed5) THE CREATE INDICATOR DOOR'S EFFORT. Opus 5 thinks by default at effort `high`, and on the
#: heavy asks thinking was ~42% of every output token the door waited for (51 turns, 17 shapes, Pine + JS + formula
#: lanes). Output length IS the turn's time (~70 tok/s), so the door lowers it. At `low` on the same 51 turns the median
#: fell 17.4 -> 12.4 s, p95 38.1 -> 30.1 s, max 53.9 -> 32.2 s, output tokens p50 4,541 -> 1,756, with no build lost
#: (nothing-built 1 -> 0). ONE value for every door lane (the formula
#: call, the Pine script call, the JS script call), read per call: `CONVERSE_EFFORT` = low|medium|high|xhigh|max, or
#: `model` to send nothing (the model's own default). Anything else is the default, never a 400.
#: ⛔ THE DEFAULT IS `medium`, NOT `low`: low was faster still (p95 30.1 s) but its blind review found one build whose
#: logic was wrong (an inverted supertrend ratchet); medium lost none (p50 13.9 s, p95 34.6 s, max 38.1 s, output p50
#: 2,173). `low` stays a knob.
DOOR_EFFORT_ENV = "CONVERSE_EFFORT"
DOOR_EFFORT_DEFAULT = "medium"
DOOR_EFFORTS = frozenset({"low", "medium", "high", "xhigh", "max"})


def kwargs() -> Dict[str, Any]:
    """The `output_config` the door's own model calls send: `{"output_config": {"effort": <level>}}`, or `{}` when
    `CONVERSE_EFFORT=model`. Never raises."""
    raw = (os.environ.get(DOOR_EFFORT_ENV) or "").strip().lower()
    if raw == "model":
        return {}
    level = raw if raw in DOOR_EFFORTS else DOOR_EFFORT_DEFAULT
    return {"output_config": {"effort": level}}
