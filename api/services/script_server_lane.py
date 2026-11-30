"""⭐⭐ THE SCRIPT LANE ON THE SERVER (2026-11-29, owner: "You decide it all ... full approval").

A JavaScript indicator (``compute.kind == "script"``) computed for alerts and scans: the SAME prelude the chart runs
(``app/src/components/chart/engine/jsLane/prelude.js``, read verbatim, never a copy), in QuickJS through the ``quickjs``
binding (the same engine family the chart's wasm build is), so one source answers on both hosts.

* ⛔ The same limits as the chart: a time limit and a memory ceiling; a script past either is refused by name.
* ⛔ ITS DATA READS ARE NOT SERVED HERE (``compute.data``): the formula lane's server evaluators refuse data reads where
  they are computed, and a script reading one is refused the same way, by name, never run on empty data.
* ⛔ A host without the binding refuses every script document by name (``available``), never computes it another way.
* ⭐⭐ (2026-11-30, gap #1) ITS OTHER SYMBOLS AND HIGHER TIMEFRAMES (``compute.symbols`` / ``compute.timeframes``) ARE
  SERVED, AS THE FORMULA LANE'S. The declaration is refused whole by name first (``read_refusal``: the shared
  other-symbol guard ``alert_user_series.cross_symbol_refusal`` and the timeframes of ``crossContext.json``); each read
  the script asks for is ONE ordinary formula tree (``read_tree``: ``sym('SPY', close)``, ``tf(close, 'W')``,
  ``sym('XLK', tf(close, 'W'))``), the chart's own (``jsLane/scriptReads.js::readTree``), computed by the caller's
  reader (``alert_user_series._make_value_fn`` on the store's bars) and handed to the sandbox through ``__uctHostRead``.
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
#: a declared timeframe outside ``crossContext.json::scriptTimeframes`` (``scriptReads.js::SCRIPT_TIMEFRAME_GUARD``)
GUARD_TIMEFRAME = "script:timeframe"
#: the source declares a symbol or timeframe the stored document does not supply (``SCRIPT_READS_UNDECLARED_GUARD``)
GUARD_READS_UNDECLARED = "script:reads-undeclared"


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


def _cross_context() -> Mapping[str, Any]:
    from api.services import conversation_preflight
    return conversation_preflight.cross_context()


def _names(v: Any) -> List[str]:
    out: List[str] = []
    for x in v if isinstance(v, list) else []:
        if isinstance(x, str) and x.strip() and x.strip().upper() not in out:
            out.append(x.strip().upper())
    return out


def script_reads(definition: Mapping[str, Any]) -> tuple:
    """``(symbols, timeframes)`` the document declares, upper-cased, without repeats (``scriptReads.js::scriptReadsOf``)."""
    compute = definition.get("compute") or {}
    return _names(compute.get("symbols")), _names(compute.get("timeframes"))


def read_key(sym: str, tf: str, field: str) -> str:
    return f"{sym or ''}|{tf or ''}|{field}"


def read_plan(symbols: List[str], timeframes: List[str]) -> List[tuple]:
    """Every ``(key, sym, tf, field)`` a declaration supplies (``scriptReads.js::scriptReadPlan``, the same order)."""
    fields = list(_cross_context()["scriptReadFields"])
    out: List[tuple] = []

    def add(sym: str, tf: str) -> None:
        for field in fields:
            out.append((read_key(sym, tf, field), sym, tf, field))
    for sym in symbols:
        add(sym, "")
        for tf in timeframes:
            add(sym, tf)
    for tf in timeframes:
        add("", tf)
    return out


def read_tree(sym: str, tf: str, field: str) -> Dict[str, Any]:
    """One read as the formula lane's tree (``scriptReads.js::readTree``): ``sym`` outside ``tf``."""
    node: Dict[str, Any] = {"type": "series", "name": field}
    if tf:
        node = {"type": "tf", "value": tf, "args": [node]}
    if sym:
        node = {"type": "sym", "value": sym, "args": [node]}
    return node


def read_refusal(definition: Mapping[str, Any]) -> Optional[ScriptRefused]:
    """Why the declared reads cannot be supplied at all, by the shared guard's name, or None."""
    symbols, timeframes = script_reads(definition)
    if symbols:
        from api.services import alert_user_series as aus
        code = aus.cross_symbol_refusal(symbols)
        if code == aus.OTHER_SYMBOL_FAN_OUT:
            return ScriptRefused(code, "it reads %d other symbols (%s); one indicator may read at most %d"
                                 % (len({aus.store_ticker(t) for t in symbols}), ", ".join(sorted(symbols)),
                                    int(_cross_context()["maxOtherSymbols"])))
        if code is not None:
            return ScriptRefused(code, "it declares %s, a spelling the bar store cannot hold or that also names a "
                                 "market index" % ", ".join(symbols))
    allowed = list(_cross_context()["scriptTimeframes"])
    bad = [t for t in timeframes if t not in allowed]
    if bad:
        return ScriptRefused(GUARD_TIMEFRAME, "it declares the timeframe %s; a JavaScript indicator reads %s"
                             % (", ".join(bad), " or ".join(allowed)))
    return None


def refusal_of(definition: Mapping[str, Any]) -> Optional[ScriptRefused]:
    """Why a server lane cannot run this script document, or None."""
    if not available():
        return ScriptRefused(GUARD_UNAVAILABLE, "this server cannot run a JavaScript indicator")
    why = read_refusal(definition)
    if why is not None:
        return why
    data = (definition.get("compute") or {}).get("data") or []
    if data:
        return ScriptRefused(GUARD_DATA, "it reads UCT data (" + ", ".join(map(str, data[:3])) + "), which alerts and "
                             "scans do not compute yet; it still draws on the chart")
    return None


def run(source: str, bars: List[Mapping[str, Any]], inputs: Optional[Mapping[str, Any]] = None,
        reads: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    """Run a script over ``bars`` (``{o, h, l, c, v, t}``, oldest first). ``{"meta": ..., "columns": {key: [float|None]}}``.
    ``reads`` (gap #1): ``{"symbols", "timeframes", "read": key -> {"v": [...]} | {"guard", "message"}}``, the declared
    reads this run supplies and the reader of one (``read_key``), asked the first time the script reads it; a refusal
    it answers stops the run under its own guard. Raises ``ScriptRefused`` by name."""
    import quickjs
    if not isinstance(source, str) or not source.strip():
        raise ScriptRefused(GUARD_RUN, "the indicator has no source")
    rows = list(bars or [])[-MAX_BARS:]
    ctx = quickjs.Context()
    ctx.set_memory_limit(MEMORY_BYTES)
    ctx.set_time_limit(TIME_LIMIT_S)
    refusal: Dict[str, Any] = {}
    supplied = None
    if reads is not None and callable(reads.get("read")):
        supplied = {"symbols": list(reads.get("symbols") or []), "timeframes": list(reads.get("timeframes") or [])}
        allowed = {k for k, *_ in read_plan(supplied["symbols"], supplied["timeframes"])}
        calls = [0]

        def host_read(key: Any) -> str:
            calls[0] += 1
            key = str(key)
            if key not in allowed or calls[0] > len(allowed):
                ans: Any = {"guard": GUARD_READS_UNDECLARED, "message": f"the script asked for a read it does not declare ({key})"}
            else:
                try:
                    ans = reads["read"](key)
                except Exception as exc:  # noqa: BLE001 -- a reader's failure is the run's named refusal
                    ans = {"guard": getattr(exc, "guard", None) or GUARD_RUN, "message": str(exc)[:300]}
            if not isinstance(ans, Mapping) or not isinstance(ans.get("v"), list):
                if not refusal:
                    refusal.update({"guard": (ans or {}).get("guard") or GUARD_RUN,
                                    "message": (ans or {}).get("message") or f"the read {key} could not be computed"})
                return "{}"
            return json.dumps({"v": ans["v"]})

        ctx.add_callable("__uctHostRead", host_read)
    try:
        ctx.eval(prelude())
        ctx.eval(source)
        payload = {"bars": [[b.get("o"), b.get("h"), b.get("l"), b.get("c"), b.get("v"), _ms(b.get("t"))] for b in rows],
                   "inputs": dict(inputs or {}), "data": {}, **({"reads": supplied} if supplied is not None else {})}
        out = ctx.eval(f"__run({json.dumps(payload)})")
    except quickjs.JSException as exc:
        msg = str(exc)
        if refusal:
            raise ScriptRefused(refusal["guard"], str(refusal["message"])[:300]) from exc
        if "interrupted" in msg.lower():
            raise ScriptRefused(GUARD_DEADLINE, f"the script ran past {TIME_LIMIT_S} s and was stopped") from exc
        if "UCT-READS-UNDECLARED:" in msg:
            raise ScriptRefused(GUARD_READS_UNDECLARED, msg.split("UCT-READS-UNDECLARED:", 1)[1].strip()[:300]) from exc
        raise ScriptRefused(GUARD_RUN, msg[:300]) from exc
    if refusal:
        # a refused read stops the run even when the script caught the error it raised
        raise ScriptRefused(str(refusal["guard"]), str(refusal["message"])[:300])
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
