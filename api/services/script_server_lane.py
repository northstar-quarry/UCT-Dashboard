"""⭐⭐ THE SCRIPT LANE ON THE SERVER (2026-11-29, owner: "You decide it all ... full approval").

A JavaScript indicator (``compute.kind == "script"``) computed for alerts and scans: the SAME prelude the chart runs
(``app/src/components/chart/engine/jsLane/prelude.js``, read verbatim, never a copy), in QuickJS through the ``quickjs``
binding (the same engine family the chart's wasm build is), so one source answers on both hosts.

* ⛔ The same limits as the chart: a time limit and a memory ceiling; a script past either is refused by name.
* ⛔ ITS DATA READS ARE NOT SERVED HERE (``compute.data``): the formula lane's server evaluators refuse data reads where
  they are computed, and a script reading one is refused the same way, by name, never run on empty data.
* ⛔ A host without the binding refuses every script document by name (``available``), never computes it another way.
"""
from __future__ import annotations

import functools
import json
import math
import pathlib
from typing import Any, Dict, List, Mapping, Optional

PRELUDE_PATH = (pathlib.Path(__file__).resolve().parents[2] / "app" / "src" / "components" / "chart" / "engine"
                / "jsLane" / "prelude.js")
TIME_LIMIT_S = 2
MEMORY_BYTES = 64 * 1024 * 1024
MAX_BARS = 5000

GUARD_UNAVAILABLE = "script:server-unavailable"
GUARD_DATA = "script:server-data"
GUARD_RUN = "script:runtime"
GUARD_DEADLINE = "script:deadline"


class ScriptRefused(Exception):
    def __init__(self, guard: str, sentence: str):
        super().__init__(f"{guard}: {sentence}")
        self.guard = guard
        self.sentence = sentence


def available() -> bool:
    try:
        import quickjs  # noqa: F401
    except Exception:  # noqa: BLE001
        return False
    return PRELUDE_PATH.exists()


@functools.lru_cache(maxsize=1)
def prelude() -> str:
    """The prelude's JavaScript: the text inside ``export const PRELUDE = String.raw`...``` in prelude.js."""
    text = PRELUDE_PATH.read_text(encoding="utf-8")
    start = text.index("String.raw`") + len("String.raw`")
    end = text.rindex("`")
    return text[start:end]


def refusal_of(definition: Mapping[str, Any]) -> Optional[ScriptRefused]:
    """Why a server lane cannot run this script document, or None."""
    if not available():
        return ScriptRefused(GUARD_UNAVAILABLE, "this server cannot run a JavaScript indicator")
    data = (definition.get("compute") or {}).get("data") or []
    if data:
        return ScriptRefused(GUARD_DATA, "it reads UCT data (" + ", ".join(map(str, data[:3])) + "), which alerts and "
                             "scans do not compute yet; it still draws on the chart")
    return None


def run(source: str, bars: List[Mapping[str, Any]], inputs: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    """Run a script over ``bars`` (``{o, h, l, c, v, t}``, oldest first). ``{"meta": ..., "columns": {key: [float|None]}}``.
    Raises ``ScriptRefused`` by name."""
    import quickjs
    if not isinstance(source, str) or not source.strip():
        raise ScriptRefused(GUARD_RUN, "the indicator has no source")
    rows = list(bars or [])[-MAX_BARS:]
    ctx = quickjs.Context()
    ctx.set_memory_limit(MEMORY_BYTES)
    ctx.set_time_limit(TIME_LIMIT_S)
    try:
        ctx.eval(prelude())
        ctx.eval(source)
        payload = {"bars": [[b.get("o"), b.get("h"), b.get("l"), b.get("c"), b.get("v"), _ms(b.get("t"))] for b in rows],
                   "inputs": dict(inputs or {}), "data": {}}
        out = ctx.eval(f"__run({json.dumps(payload)})")
    except quickjs.JSException as exc:
        msg = str(exc)
        if "interrupted" in msg.lower():
            raise ScriptRefused(GUARD_DEADLINE, f"the script ran past {TIME_LIMIT_S} s and was stopped") from exc
        raise ScriptRefused(GUARD_RUN, msg[:300]) from exc
    parsed = json.loads(out)
    cols = {}
    for k, col in (parsed.get("columns") or {}).items():
        cols[k] = [v if isinstance(v, (int, float)) and math.isfinite(v) else None for v in col]
    return {"meta": parsed.get("meta") or {}, "columns": cols}


def _ms(t: Any) -> Optional[float]:
    if isinstance(t, (int, float)):
        return float(t) * (1000.0 if t < 1e11 else 1.0)          # seconds or milliseconds since 1970
    if isinstance(t, str):
        from datetime import datetime, timezone
        try:
            d = datetime.fromisoformat(t[:19] if "T" in t else t[:10])
        except ValueError:
            return None
        if d.tzinfo is None:
            d = d.replace(tzinfo=timezone.utc)
        return d.timestamp() * 1000.0
    return None
