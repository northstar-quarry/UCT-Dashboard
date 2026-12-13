"""⭐⭐ (2026-12-12, plan item 4) A MEMBER'S SAVED INDICATOR SCANS, RUN OVER THE WHOLE UNIVERSE EACH NIGHT.

A member saves a scan condition on one of their indicators (``indicator_scan``'s rule: a level, a signal, a line
crossing another line, a state) AT THEIR SETTINGS. Each night this job runs it over the scan universe and keeps the
newest list: the hits on the last closed session, the coverage (``answered + refused + not_reached == universe``) and
every refusal by name. The member reads it from the screener; an on-demand run over a list or pasted symbols is
``indicator_scan_run`` (capped, one worker thread).

WHERE IT RUNS: the web pod's scheduler, beside G15's "find more like this" (02:15 ET) and H8 (02:40 ET), which is
where member scans run today; 03:10 ET, inside its own wall budget (``TIME_BUDGET_S``), with a pause every
``indicator_scan.BATCH`` symbols. Least recently run first, so a capped night rotates.

COST CAPS, each named in the list it limits: scans per member (``MAX_PER_MEMBER``) and per night (``NIGHTLY_CAP``); the
universe (``UNIVERSE_CAP``); a Pine-engine scan's symbols per night (``RUNTIME_NIGHTLY_SYMBOLS``: each symbol is one
request to the runtime service, so the rest of the universe is ``not-reached`` by name, never a "no").

SEVERAL CONDITIONS (2026-12-12 follow-up): a saved scan may hold up to ``indicator_scan.MAX_CONDITIONS`` conditions on
its indicator, joined by AND or OR (``conditions_json``, ``op``; ``output`` / ``test_json`` keep the FIRST, so a row
written before the change, or read by code that knows one condition, still reads as it was). Each condition is one run
inside the night's budget, joined per symbol by ``indicator_scan.combine`` (a refusal is never a "no"). It is still ONE
scan against ``MAX_PER_MEMBER`` and ``NIGHTLY_CAP``; the universe and Pine-engine caps apply to it whole.

Stored in ``user_definitions.db`` beside the rows they key on, and erased with the member
(``user_definitions_erasure.MEMBER_TABLES``). A kill switch (``indicator_scan.FLAG``) stops the job and refuses new
saves; the saved scans and their lists stay (a stop is never a delete).
"""
from __future__ import annotations

import contextlib
import json
import secrets
import time
from typing import Any, Callable, Mapping, Optional, Sequence

from api.services import indicator_scan as isc

MAX_PER_MEMBER = 10
NIGHTLY_CAP = 60
UNIVERSE_CAP = 6000
TIME_BUDGET_S = 900.0
RUNTIME_NIGHTLY_SYMBOLS = 500
#: the most hits a stored list names (the count is always the whole count)
MAX_LISTED = 300
NAME_MAX = 80

#: self-ensured here (`_conn`); each keyed (user_id, scan_id), so a member's delete is an indexed lookup
_SCHEMA = """
CREATE TABLE IF NOT EXISTS indicator_scan_saved (
  user_id TEXT NOT NULL, scan_id TEXT NOT NULL, def_id TEXT NOT NULL, output TEXT NOT NULL,
  params_json TEXT NOT NULL, test_json TEXT NOT NULL, name TEXT, created_at REAL NOT NULL,
  PRIMARY KEY (user_id, scan_id));
CREATE TABLE IF NOT EXISTS indicator_scan_lists (
  user_id TEXT NOT NULL, scan_id TEXT NOT NULL, version INTEGER, session TEXT, result_json TEXT NOT NULL,
  ran_at REAL NOT NULL, PRIMARY KEY (user_id, scan_id));
"""


class SaveRefused(ValueError):
    def __init__(self, gate: str, sentence: str):
        super().__init__(f"[{gate}] {sentence}")
        self.gate = gate
        self.sentence = sentence


#: (2026-12-12 follow-up) columns added after the table shipped: added when missing, never rewritten
_ADDED_COLUMNS = (("conditions_json", "TEXT"), ("op", "TEXT"))


def _conn():
    from api.services import user_definitions as svc
    c = svc._connect()
    svc._ensure(c)
    c.executescript(_SCHEMA)
    have = {r[1] for r in c.execute("PRAGMA table_info(indicator_scan_saved)").fetchall()}
    for col, kind in _ADDED_COLUMNS:
        if col not in have:
            c.execute(f"ALTER TABLE indicator_scan_saved ADD COLUMN {col} {kind}")
    return c


def _clean_params(definition: Mapping[str, Any], params: Any) -> dict:
    """The member's settings, kept only where the indicator declares the setting (an unknown key is dropped, never
    stored): the run itself takes each value only when it is of the setting's own type, else the default."""
    if not isinstance(params, Mapping):
        return {}
    keys = {str(s.get("key")) for s in (definition.get("inputs") or []) if isinstance(s, Mapping) and s.get("key")}
    try:
        from api.services import param_inputs
        keys |= {str(s.get("key")) for s in param_inputs.param_input_specs(definition) if s.get("key")}
    except Exception:  # noqa: BLE001
        pass
    return {str(k): v for k, v in params.items() if str(k) in keys and isinstance(v, (str, int, float, bool))}


def save(user_id: Any, def_id: str, output: Optional[str] = None, test: Any = None, *, params: Any = None,
         name: Optional[str] = None, now: Optional[float] = None,
         conditions: Optional[Sequence[Mapping[str, Any]]] = None, op: Optional[str] = None) -> dict:
    """Save a scan: one condition (``output``, ``test``), or several (``conditions``: ``[{output, test}]``, joined by
    ``op``). Refused by name (a condition's own gate, ``condition`` for the shape, or ``too-many``), never stored
    half-valid: every condition is admitted before anything is written."""
    from api.services import user_definitions as svc
    try:
        row = svc.get(user_id, def_id)
    except ValueError:
        row = None
    asked = list(conditions) if conditions else [{"output": output, "test": test}]
    if len(asked) > isc.MAX_CONDITIONS:
        raise SaveRefused(isc.G_CONDITION, f"a saved scan holds at most {isc.MAX_CONDITIONS} conditions")
    op = (op or isc.OP_AND) if len(asked) > 1 else isc.OP_AND
    if op not in isc.OPS:
        raise SaveRefused(isc.G_CONDITION, f"{op!r} is not a way to join conditions ({', '.join(isc.OPS)})")
    rules = []
    for n, c in enumerate(asked):
        if not isinstance(c, Mapping) or not isinstance(c.get("output"), str) or not c.get("output"):
            raise SaveRefused(isc.G_CONDITION, f"condition {n + 1} names no output")
        try:
            rules.append({"output": c["output"], "test": isc.admit(row, c["output"], c.get("test"))})
        except isc.ScanConditionRefused as exc:
            where = f"condition {n + 1}: " if len(asked) > 1 else ""
            raise SaveRefused(exc.gate, f"{where}{exc.sentence}") from exc
    output, rule = rules[0]["output"], rules[0]["test"]
    settings = _clean_params(row["definition"], params)
    now = time.time() if now is None else now
    with svc._WRITE_LOCK, contextlib.closing(_conn()) as c:
        n = c.execute("SELECT COUNT(*) FROM indicator_scan_saved WHERE user_id=?", (str(user_id),)).fetchone()[0]
        if n >= MAX_PER_MEMBER:
            raise SaveRefused("too-many", f"at most {MAX_PER_MEMBER} indicator scans are kept per member; delete one "
                                          "to save another")
        scan_id = "isc_" + secrets.token_hex(6)
        c.execute("INSERT INTO indicator_scan_saved (user_id, scan_id, def_id, output, params_json, test_json, name,"
                  " created_at, conditions_json, op) VALUES (?,?,?,?,?,?,?,?,?,?)",
                  (str(user_id), scan_id, def_id, output, json.dumps(settings, sort_keys=True),
                   json.dumps(rule, sort_keys=True), (str(name).strip()[:NAME_MAX] or None) if name else None, now,
                   json.dumps(rules, sort_keys=True) if len(rules) > 1 else None, op))
        c.commit()
    return get(user_id, scan_id)


def _row(r) -> dict:
    d = dict(r)
    d["params"] = json.loads(d.pop("params_json") or "{}")
    d["test"] = json.loads(d.pop("test_json") or "{}")
    # every row reads with its conditions: a one-condition row (or one written before they existed) is its own one
    raw = d.pop("conditions_json", None)
    d["conditions"] = json.loads(raw) if raw else [{"output": d["output"], "test": d["test"]}]
    d["op"] = d.get("op") or isc.OP_AND
    return d


def get(user_id: Any, scan_id: str) -> Optional[dict]:
    with contextlib.closing(_conn()) as c:
        r = c.execute("SELECT * FROM indicator_scan_saved WHERE user_id=? AND scan_id=?",
                      (str(user_id), str(scan_id))).fetchone()
    return _row(r) if r else None


def delete(user_id: Any, scan_id: str) -> bool:
    from api.services import user_definitions as svc
    with svc._WRITE_LOCK, contextlib.closing(_conn()) as c:
        n = c.execute("DELETE FROM indicator_scan_saved WHERE user_id=? AND scan_id=?",
                      (str(user_id), str(scan_id))).rowcount
        c.execute("DELETE FROM indicator_scan_lists WHERE user_id=? AND scan_id=?", (str(user_id), str(scan_id)))
        c.commit()
    return bool(n)


def all_saved() -> list:
    with contextlib.closing(_conn()) as c:
        return [_row(r) for r in c.execute("SELECT * FROM indicator_scan_saved").fetchall()]


def save_list(user_id: Any, scan_id: str, version: Any, result: Mapping[str, Any], now: float) -> None:
    from api.services import user_definitions as svc
    with svc._WRITE_LOCK, contextlib.closing(_conn()) as c:
        c.execute("INSERT OR REPLACE INTO indicator_scan_lists (user_id, scan_id, version, session, result_json,"
                  " ran_at) VALUES (?,?,?,?,?,?)",
                  (str(user_id), str(scan_id), int(version or 0), result.get("session"),
                   json.dumps(result, separators=(",", ":"), default=str), now))
        c.commit()


def list_of(user_id: Any, scan_id: str) -> Optional[dict]:
    with contextlib.closing(_conn()) as c:
        r = c.execute("SELECT * FROM indicator_scan_lists WHERE user_id=? AND scan_id=?",
                      (str(user_id), str(scan_id))).fetchone()
    if r is None:
        return None
    d = dict(r)
    d["result"] = json.loads(d.pop("result_json") or "{}")
    return d


def scans_for(user_id: Any) -> list:
    """The member's saved scans, each with its newest list (``None`` before its first night)."""
    with contextlib.closing(_conn()) as c:
        rows = [_row(r) for r in c.execute("SELECT * FROM indicator_scan_saved WHERE user_id=? ORDER BY created_at",
                                           (str(user_id),)).fetchall()]
    for r in rows:
        r["list"] = list_of(user_id, r["scan_id"])
    return rows


def _last_ran(saved: Mapping[str, Any]) -> float:
    got = list_of(saved["user_id"], saved["scan_id"])
    return float(got["ran_at"]) if got else 0.0


# ─── the night ───────────────────────────────────────────────────────────────

def _compact(result: Mapping[str, Any], session: Optional[str]) -> dict:
    """What a list keeps: the hits (named up to ``MAX_LISTED``, each with its value and bar; with several conditions
    each condition's value, ``values``) and the coverage; a refusal of a several-condition scan names the condition
    that decided it (``cond``, 0-based)."""
    res = result.get("results") or {}
    hits = [{"sym": s, "t": res[s].get("t"), "value": res[s].get("value"),
             **({"values": res[s]["values"]} if "values" in res[s] else {})} for s in result.get("hits") or []]
    refusals: dict = {}
    for s, r in res.items():
        if r.get("state") == isc.REFUSED:
            e = refusals.setdefault(r["reason"], {"count": 0, "why": r.get("why"), "symbols": [],
                                                  **({"cond": r["cond"]} if "cond" in r else {})})
            e["count"] += 1
            if len(e["symbols"]) < 20:
                e["symbols"].append(s)
    return {"state": "done", "session": session, "rule": result.get("rule"), "output": result.get("output"),
            **({"op": result["op"]} if result.get("op") else {}),
            "settings": result.get("settings"), "coverage": result.get("coverage"), "hit_count": len(hits),
            "hits": hits[:MAX_LISTED], "refusals": refusals}


def run_saved(saved: Mapping[str, Any], *, now: float, universe: Sequence[str], reader: Callable,
              budget_s: float, pause: Callable[[float], None] = time.sleep) -> tuple:
    """``(version, list)`` for one saved scan; a refused scan is a list that says why."""
    from api.services import alert_user_series as aus
    from api.services import indicator_columns as ic
    from api.services import user_definitions as svc
    session = ic.last_closed_session(now)
    try:
        row = svc.get(saved["user_id"], saved["def_id"])
    except ValueError:
        row = None
    if row is None:
        return 0, {"state": "refused", "session": session, "gate": isc.G_NOT_FOUND,
                   "why": "this indicator was deleted", "hits": [], "hit_count": 0}
    syms = list(dict.fromkeys(str(s).upper() for s in universe if str(s).strip()))
    capped = max(0, len(syms) - UNIVERSE_CAP)
    syms = syms[:UNIVERSE_CAP]
    runtime_cut = 0
    if aus.is_runtime_document(row.get("definition") or {}) and len(syms) > RUNTIME_NIGHTLY_SYMBOLS:
        runtime_cut = len(syms) - RUNTIME_NIGHTLY_SYMBOLS
    run_syms = syms[:len(syms) - runtime_cut]
    conds = saved.get("conditions") or [{"output": saved["output"], "test": saved["test"]}]
    started = time.monotonic()
    runs = []
    for n, c in enumerate(conds):
        # each condition gets what is left of this scan's budget; a symbol a later one did not reach is named
        left = max(0.0, budget_s - (time.monotonic() - started))
        try:
            runs.append(isc.run(row, c["output"], c["test"], run_syms, now=now, reader=reader,
                                params=saved.get("params") or {}, budget_s=left, pause=pause))
        except isc.ScanConditionRefused as exc:
            where = f"condition {n + 1}: " if len(conds) > 1 else ""
            return row.get("version"), {"state": "refused", "session": session, "gate": exc.gate,
                                        "why": f"{where}{exc.sentence}", "hits": [], "hit_count": 0,
                                        **({"cond": n} if len(conds) > 1 else {})}
    result = runs[0] if len(runs) == 1 else isc.combine(runs, saved.get("op") or isc.OP_AND, run_syms)
    out = _compact(result, session)
    if runtime_cut:
        cov = dict(out["coverage"])
        cov["universe"] += runtime_cut
        cov["not_reached"] += runtime_cut
        out["coverage"] = cov
        out["refusals"][isc.R_NOT_REACHED] = {
            "count": out["refusals"].get(isc.R_NOT_REACHED, {}).get("count", 0) + runtime_cut,
            "why": f"a Pine-engine scan runs on at most {RUNTIME_NIGHTLY_SYMBOLS} symbols a night (one request to the "
                   "runtime service each)", "symbols": syms[len(syms) - runtime_cut:][:20]}
    if capped:
        out["capped"] = capped
    return row.get("version"), out


def run_nightly(*, now: Optional[float] = None, universe: Optional[Sequence[str]] = None,
                reader: Optional[Callable] = None, cap: int = NIGHTLY_CAP, budget_s: float = TIME_BUDGET_S,
                pause: Callable[[float], None] = time.sleep) -> dict:
    if not isc.enabled():
        return {"skipped": f"{isc.FLAG} is off"}
    from api.services import indicator_columns as ic
    now = time.time() if now is None else now
    reader = reader or ic._read_bars
    started = time.monotonic()
    saved = sorted(all_saved(), key=_last_ran)
    if universe is None:
        from api.services import definition_find_more
        universe = definition_find_more._universe()
    summary = {"scans": len(saved), "ran": 0, "hits": 0, "refused": 0, "stopped": None}
    for s in saved[:cap]:
        left = budget_s - (time.monotonic() - started)
        if left <= 0:
            summary["stopped"] = f"time budget {budget_s:.0f} s reached after {summary['ran']}"
            break
        version, result = run_saved(s, now=now, universe=universe, reader=reader, budget_s=left, pause=pause)
        save_list(s["user_id"], s["scan_id"], version, result, now)
        summary["ran"] += 1
        summary["hits"] += int(result.get("hit_count") or 0)
        summary["refused"] += int(result.get("state") == "refused")
    if len(saved) > cap and summary["stopped"] is None:
        summary["stopped"] = f"nightly cap {cap} reached"
    summary["seconds"] = round(time.monotonic() - started, 2)
    summary["cache"] = isc.cache_stats()
    return summary


def run_scheduled() -> dict:
    """APScheduler's entry point: never raises."""
    try:
        out = run_nightly()
    except Exception as exc:  # noqa: BLE001
        out = {"error": type(exc).__name__}
    print(f"[scheduler] indicator_scans: {out}")
    return out
