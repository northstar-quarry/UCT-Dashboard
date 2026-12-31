"""G15 (2026-11-29) -- "FIND MORE LIKE THIS": A NIGHTLY SCAN FOR A MEMBER'S SIGNAL.

A member marks one SIGNAL of a saved indicator (a yes/no output, a markers plot, a plot with a marker, or an output
they marked bars on) as "find more like this". Each night this job runs that signal over the scan universe and leaves
the member the symbols where it FIRED ON THE LAST CLOSED SESSION: a list in the indicator's panel, and one private
bell alert when the list is not empty. Plan: ``reports/indicator-ecosystem/FINAL-VISION-AND-PLAN-2026-11-28.md``,
lane G15.

ONE ENGINE, NOT A THIRD. Each symbol is computed by ``indicator_columns.user_columns``: G11's cell, which is H8's
server lane (``definition_recheck.compute_columns``: the alerts' and scans' ``alert_user_series`` admissions and the
formula evaluator ``ast_interpret`` with the UCT data families ``ast_data_supply`` places). A formula signal therefore
answers what the scan evaluator answers (``tests/test_definition_find_more.py`` proves the nightly list EQUALS
``scan_evaluator.evaluate_one`` on a fixture universe). Nothing here computes a value.

NEVER A HIT THAT IS NOT TRUE TONIGHT. A symbol is a hit only when its newest CLOSED daily bar IS the last closed
session and the signal fired on that bar. Every other symbol the job looked at is ANSWERED (did not fire) or SKIPPED,
and the list says how many were skipped and why, by name:
  * ``data-late``     H10's daily rule (``data_freshness.due_of``): the next session's bar was due and is missing;
  * ``data-behind``   the newest bar is older than the last closed session, inside H10's slack: not late yet, but
                      the session the list is about has not arrived for this symbol, so no hit is claimed;
  * ``no-bars``, ``not-computable``, ``another-symbol``, ``no-value``: G11's own refusals (``indicator_columns``).
``evaluated == answered + skipped`` is asserted on every run (``_assert_closes``), and a symbol the night's budget
did not reach is ``not_reached``, never a quiet "no".

WHOLE-RUN REFUSALS, by name: the definition is gone; the output is a NUMBER, not a signal (``<output> != 0`` over a
price column fires everywhere, the scan's own ``yields`` gate); a Pine runtime document (the runtime service computes
one symbol per request: not a market-wide nightly job); the flag is off.

THE CONTEXT (G7-style) is attached only because the server already computes it: ``screener.backtest.run_backtest``
(the screener's backtest, a strategy arm beside its every-bar baseline, "too few" by name under its floor), handed
the SAME column the hit was read from over the symbol's longer closed history. Entry is the next bar's open (the
server backtest's rule, not the chart panel's close). Attached to the first ``CONTEXT_HITS`` hits only; every other
hit is the hit alone.

WHERE IT RUNS: the web pod's scheduler, beside the scan sweep (``screener_scan_sweep``, 05:00 ET) and H8
(``indicator_recheck``, 02:40 ET), which is where scans run today. 02:15 ET, after the evening bar fills, before H8.

COST AND BOUNDS: local bars only (``local_bars.read_bars``, no network); the universe capped (``UNIVERSE_CAP``, the
symbols past it named in ``capped``); marks per night (``NIGHTLY_CAP``) and per member (``MAX_MARKS_PER_MEMBER``);
a wall-clock budget for the night (``TIME_BUDGET_S``); a pause every ``BATCH`` symbols so the web pod's request
threads get the interpreter. Least recently run first, so a capped night rotates.

FLAG: ``INDICATOR_FIND_MORE_ENABLED``, default ON (owner rule: live when ready). ``0`` stops the job and refuses a
new mark; the marks and the lists stay (a kill switch is never a delete).
"""
from __future__ import annotations

import contextlib
import json
import math
import os
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence

FLAG = "INDICATOR_FIND_MORE_ENABLED"
ALERT_TYPE = "indicator_find_more"
TF = "D"

#: The most symbols one mark scans (the scan universe is ~5,000; past the cap they are named in ``capped``).
UNIVERSE_CAP = 6000
#: The most marks one night runs, and one member may hold.
NIGHTLY_CAP = 40
MAX_MARKS_PER_MEMBER = 5
#: The night's wall clock, and the pause between batches of symbols.
TIME_BUDGET_S = 900.0
BATCH = 200
BATCH_PAUSE_S = 0.05
#: The most hits a list stores by name (the count is always the whole count).
MAX_LISTED = 100
#: G7-style context: the first this many hits, over this many closed bars, at these horizons.
CONTEXT_HITS = 10
CONTEXT_BARS = 1260
CONTEXT_HORIZONS = (5, 20)

STATE_DONE = "done"
STATE_STOPPED = "stopped"
STATE_REFUSED = "refused"

SKIP_DATA_BEHIND = "data-behind"
#: Every reason a symbol is skipped: G11's refusals, plus the one this job adds.
SKIP_REASONS = ("data-late", SKIP_DATA_BEHIND, "no-bars", "not-computable", "another-symbol", "no-value",
                "not-found")
SKIP_WORDS = {
    "data-late": "data late",
    SKIP_DATA_BEHIND: "last session not in yet",
    "no-bars": "no daily bars",
    "not-computable": "not computable",
    "another-symbol": "reads another symbol",
    "no-value": "no value on the last bar",
    "not-found": "output missing",
}

R_GONE = "gone"
R_NOT_A_SIGNAL = "not-a-signal"
R_RUNTIME = "runtime-lane"
R_OFF = "gate-off"
R_TOO_MANY = "too-many"


class Refused(Exception):
    """A whole mark or run cannot go ahead; ``reason`` names the gate and ``sentence`` says why."""

    def __init__(self, reason: str, sentence: str):
        super().__init__(sentence)
        self.reason = reason
        self.sentence = sentence


def enabled() -> bool:
    return os.environ.get(FLAG, "1").strip().lower() not in ("0", "false", "off", "no")


# ─── the store (in `user_definitions.db`, beside the rows it keys on; erased with the member) ───

def _conn():
    from api.services import user_definitions as svc
    c = svc._connect()
    svc._ensure(c)
    return c


def marks_for(user_id: Any, def_id: Optional[str] = None) -> list:
    sql = "SELECT user_id, def_id, output, created_at FROM definition_find_more_marks WHERE user_id=?"
    args: list = [str(user_id)]
    if def_id is not None:
        sql += " AND def_id=?"
        args.append(def_id)
    with contextlib.closing(_conn()) as c:
        return [dict(r) for r in c.execute(sql + " ORDER BY created_at", args).fetchall()]


def all_marks() -> list:
    with contextlib.closing(_conn()) as c:
        return [dict(r) for r in c.execute("SELECT user_id, def_id, output, created_at FROM"
                                           " definition_find_more_marks").fetchall()]


def mark(user_id: Any, def_id: str, output: str, *, now: Optional[float] = None) -> dict:
    """The member asked for "find more like this" on ``def_id``'s ``output``. Refused by name, never silently."""
    from api.services import user_definitions as svc
    if not enabled():
        raise Refused(R_OFF, "find more like this is switched off on this server")
    row = svc.get(user_id, def_id)
    if row is None:
        raise Refused(R_GONE, "this indicator is not one of your saved indicators (it may have been deleted)")
    keys = _output_keys(row.get("definition") or {})
    if output not in keys:
        raise Refused(R_GONE, f"this indicator has no output {output!r}")
    _refuse_lane(row)
    have = marks_for(user_id)
    if not any(m["def_id"] == def_id and m["output"] == output for m in have) and len(have) >= MAX_MARKS_PER_MEMBER:
        raise Refused(R_TOO_MANY, f"at most {MAX_MARKS_PER_MEMBER} signals can be marked find more like this; "
                                  "unmark one first")
    with svc._WRITE_LOCK, contextlib.closing(_conn()) as c:
        c.execute("INSERT OR IGNORE INTO definition_find_more_marks (user_id, def_id, output, created_at)"
                  " VALUES (?,?,?,?)", (str(user_id), def_id, output, now or time.time()))
        c.commit()
    return {"def_id": def_id, "output": output, "marked": True}


def unmark(user_id: Any, def_id: str, output: str) -> dict:
    """The member took the mark off. The last list goes with it (it answered a question nobody is asking now)."""
    from api.services import user_definitions as svc
    with svc._WRITE_LOCK, contextlib.closing(_conn()) as c:
        c.execute("DELETE FROM definition_find_more_marks WHERE user_id=? AND def_id=? AND output=?",
                  (str(user_id), def_id, output))
        c.execute("DELETE FROM definition_find_more_lists WHERE user_id=? AND def_id=? AND output=?",
                  (str(user_id), def_id, output))
        c.commit()
    return {"def_id": def_id, "output": output, "marked": False}


def save_list(user_id: Any, def_id: str, output: str, version: Any, result: Mapping[str, Any], now: float) -> None:
    from api.services import user_definitions as svc
    with svc._WRITE_LOCK, contextlib.closing(_conn()) as c:
        c.execute("INSERT OR REPLACE INTO definition_find_more_lists (user_id, def_id, output, version, session,"
                  " state, list_json, ran_at) VALUES (?,?,?,?,?,?,?,?)",
                  (str(user_id), def_id, output, int(version or 0), result.get("session"), result.get("state"),
                   json.dumps(result, separators=(",", ":")), now))
        c.commit()


def lists_for(user_id: Any, def_id: str) -> dict:
    """``{output: list}`` -- the newest list of each marked signal of ``def_id``."""
    with contextlib.closing(_conn()) as c:
        rows = c.execute("SELECT output, version, ran_at, list_json FROM definition_find_more_lists"
                         " WHERE user_id=? AND def_id=?", (str(user_id), def_id)).fetchall()
    out = {}
    for r in rows:
        try:
            body = json.loads(r["list_json"] or "{}")
        except (TypeError, ValueError):
            continue
        out[r["output"]] = dict(body, ran_at=r["ran_at"], version=r["version"])
    return out


def _last_ran(user_id: Any, def_id: str, output: str) -> float:
    with contextlib.closing(_conn()) as c:
        r = c.execute("SELECT ran_at FROM definition_find_more_lists WHERE user_id=? AND def_id=? AND output=?",
                      (str(user_id), def_id, output)).fetchone()
    return float(r["ran_at"]) if r is not None else 0.0


def panel_for(user_id: Any, def_id: str) -> dict:
    """What the indicator's panel reads: every output it may mark (and whether it is), and each marked list."""
    from api.services import user_definitions as svc
    row = svc.get(user_id, def_id)
    marked = {m["output"] for m in marks_for(user_id, def_id)}
    outputs = []
    if row is not None:
        d = row.get("definition") or {}
        titles = {str(p.get("key")): str(p.get("title") or p.get("key")) for p in d.get("plots") or []
                  if isinstance(p, Mapping) and p.get("key")}
        outputs = [{"output": k, "title": titles.get(k, k), "marked": k in marked} for k in _output_keys(d)]
    why = None
    try:
        if row is not None:
            _refuse_lane(row)
    except Refused as exc:
        why = exc.sentence
    return {"enabled": enabled(), "outputs": outputs, "refused": why, "lists": lists_for(user_id, def_id),
            "max_marks": MAX_MARKS_PER_MEMBER, "marks_held": len(marks_for(user_id))}


# ─── what a signal is, and the lane ──────────────────────────────────────────

def _output_keys(definition: Mapping[str, Any]) -> list:
    return [str(p.get("key")) for p in definition.get("plots") or []
            if isinstance(p, Mapping) and p.get("key") and p.get("style") != "hlines"]


def _refuse_lane(row: Mapping[str, Any]) -> None:
    from api.services import definition_recheck as dr
    if dr.lane_kind(row.get("definition") or {}) == "runtime":
        raise Refused(R_RUNTIME, "a Pine runtime indicator is computed by the runtime service one symbol per "
                                 "request, so it is not scanned across the market each night")


def _finite(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def is_signal_column(definition: Mapping[str, Any], output: str, column: Sequence[Any]) -> bool:
    """A signal: declared one (a markers plot, a marker, a marked output: G11's structural rule), or a column whose
    every value is 0 or 1. ⛔ Unlike G11's cell, both values need not occur: on one symbol a signal that never fired
    is still a yes/no column of zeros."""
    from api.services import indicator_columns as ic
    if ic.is_signal(definition, output, []):
        return True
    return all(v in (0, 1) for v in column if _finite(v))


# ─── one symbol ──────────────────────────────────────────────────────────────

def symbol_answer(row: Mapping[str, Any], output: str, sym: str, *, now: float, session: Optional[str],
                  reader: Callable, want: Optional[int] = None) -> dict:
    """``{"state": "hit"|"no"|"skip", ...}`` for one symbol on the last closed session ``session`` (ISO)."""
    from api.services import definition_recheck as dr
    from api.services import indicator_columns as ic
    keep: dict = {}
    cell = ic.user_columns(row, [output], sym, now=now, reader=reader, want=want, keep=keep)[output]
    if cell.get("state") == ic.STATE_REFUSED:
        return {"state": "skip", "reason": cell.get("reason"), "why": cell.get("why")}
    closed = keep.get("closed") or []
    col = (keep.get("columns") or {}).get(output) or []
    if not is_signal_column(row.get("definition") or {}, output, col):
        raise Refused(R_NOT_A_SIGNAL, f"{output} is a number, not a yes/no signal, so there is nothing for it to "
                                      "fire on: mark a signal output (a yes/no condition or markers)")
    last = ic._iso(closed[-1].get("t")) if closed else None
    if session is None or last != session:
        return {"state": "skip", "reason": SKIP_DATA_BEHIND,
                "why": f"the newest daily bar on this server is {last}; the last closed session is {session}, and "
                       "its bar has not arrived for this symbol yet"}
    fired = dr.fired_at(list(col), len(col) - 1)
    if fired is None:
        return {"state": "skip", "reason": "no-value", "why": f"no value on the newest closed bar ({last})"}
    if not fired:
        return {"state": "no"}
    close = closed[-1].get("c")
    return {"state": "hit", "sym": sym, "t": last, "close": close if _finite(close) else None}


def _yes_no(column: Sequence[Any]) -> list:
    """A signal column as the backtest reads it: 1 fired, 0 did not, None no answer (``fired_at``'s rule)."""
    has_zero = any(v == 0 for v in column)
    return [(1.0 if v != 0 else 0.0) if v is not None else (None if has_zero else 0.0) for v in column]


def _reads_later_bars(definition: Mapping[str, Any], output: str) -> Optional[str]:
    """How far past its own bar this output (or a saved formula its program uses) reads, or None."""
    from api.services import ast_lint, definition_uses, script_definitions
    if script_definitions.is_script(definition):
        found = definition_uses.used_ahead(definition_uses.script_uses_of(definition))
        return found[1] if found else None
    compute = definition.get("compute") or {}
    tree = (compute.get("trees") or {}).get(output, compute.get("ast"))
    return ast_lint.later_bars(tree, {"inputs": ast_lint.declared_inputs(definition)}) if isinstance(tree, Mapping) else None


def context_for(row: Mapping[str, Any], output: str, sym: str, *, now: float, reader: Callable) -> dict:
    """G7-style context for one hit, from the server's own backtest over the symbol's longer closed history."""
    from api.services import indicator_columns as ic
    from api.services.screener import backtest
    # ⭐⭐ (2026-12-30) the engine is handed a finished column here, so it cannot ask this itself
    reach = _reads_later_bars(row.get("definition") or {}, output)
    if reach:
        return {"refused": f"its past signals are not graded: on a past bar it reads {reach}, which had not happened yet"}
    keep: dict = {}
    cell = ic.user_columns(row, [output], sym, now=now, reader=reader, want=CONTEXT_BARS, keep=keep)[output]
    if cell.get("state") == ic.STATE_REFUSED:
        return {"refused": cell.get("why")}
    closed = keep.get("closed") or []
    col = _yes_no((keep.get("columns") or {}).get(output) or [])
    bars = [dict(b, t=ic._iso(b.get("t"))) for b in closed]
    if not bars or len(col) != len(bars) or bars[0]["t"] is None:
        return {"refused": "the history could not be read as daily bars"}
    receipt = backtest.run_backtest(None, [sym], bars[0]["t"], bars[-1]["t"], bars_for=lambda _s: bars,
                                    column_for=lambda _s, _b: col, horizons=CONTEXT_HORIZONS)
    if not receipt.horizons:
        return {"refused": receipt.detail}
    out = []
    for h in receipt.horizons:
        out.append({"h": h.horizon, "signals": h.strategy.n, "too_few": bool(h.below_floor),
                    "rose": h.strategy.win_rate, "base_rose": h.baseline.win_rate})
    return {"horizons": out, "bars": len(bars), "from": bars[0]["t"], "to": bars[-1]["t"],
            "min_signals": backtest.DEFAULT_MIN_SIGNALS, "entry": "the next bar's open"}


# ─── one mark, one night ─────────────────────────────────────────────────────

def _assert_closes(evaluated: int, answered: int, skipped: int, universe: int, not_reached: int) -> None:
    """⛔ A RAISE, NOT AN ASSERT (``python -O`` strips ``assert``): a list that loses symbols is never served."""
    if evaluated != answered + skipped or universe != evaluated + not_reached:
        raise AssertionError(f"find-more arithmetic broke: universe={universe} evaluated={evaluated} "
                             f"answered={answered} skipped={skipped} not_reached={not_reached}")


def _universe() -> list:
    from api.services.screener import snapshot_builder
    return [str(s).strip().upper() for s in snapshot_builder._load_universe() if str(s).strip()]


def run_mark(row: Mapping[str, Any], output: str, *, now: float, universe: Sequence[str], reader: Callable,
             deadline: Optional[float] = None, pause_s: float = BATCH_PAUSE_S,
             context_hits: Optional[int] = None) -> dict:
    """Scan ``universe`` for ``row``'s ``output`` on the last closed session. Returns the list (never raises for a
    refusal: a refused mark is a list that says why)."""
    from api.services import indicator_columns as ic
    syms = list(dict.fromkeys(str(s).upper() for s in universe if str(s).strip()))
    capped = max(0, len(syms) - UNIVERSE_CAP)
    syms = syms[:UNIVERSE_CAP]
    session = ic.last_closed_session(now)
    base = {"session": session, "universe": len(syms), "capped": capped, "output": output}
    try:
        _refuse_lane(row)
        want = ic.bars_wanted(row, output, syms[0]) if syms else None
        hits: list = []
        skipped: Dict[str, dict] = {}
        answered = evaluated = 0
        stopped = None
        for i, sym in enumerate(syms):
            if deadline is not None and time.monotonic() > deadline:
                stopped = "the night's time budget ran out"
                break
            if i and i % BATCH == 0 and pause_s:
                time.sleep(pause_s)
            res = symbol_answer(row, output, sym, now=now, session=session, reader=reader, want=want)
            evaluated += 1
            if res["state"] == "skip":
                s = skipped.setdefault(res["reason"], {"count": 0, "why": res.get("why"),
                                                       "word": SKIP_WORDS.get(res["reason"], res["reason"])})
                s["count"] += 1
                continue
            answered += 1
            if res["state"] == "hit":
                hits.append({"sym": res["sym"], "t": res["t"], "close": res["close"]})
        not_reached = len(syms) - evaluated
        _assert_closes(evaluated, answered, sum(s["count"] for s in skipped.values()), len(syms), not_reached)
        if answered == 0 and evaluated and set(skipped) == {"not-computable"}:
            return dict(base, state=STATE_REFUSED, reason="not-computable",
                        why=skipped["not-computable"]["why"], hits=[], hit_count=0)
        for h in hits[:CONTEXT_HITS if context_hits is None else context_hits]:
            try:
                h["context"] = context_for(row, output, h["sym"], now=now, reader=reader)
            except Exception as exc:  # noqa: BLE001 -- the hit stands without its context; the failure is named
                h["context"] = {"refused": f"the context could not be computed ({type(exc).__name__})"}
        return dict(base, state=STATE_STOPPED if stopped else STATE_DONE, why=stopped,
                    evaluated=evaluated, answered=answered, not_reached=not_reached,
                    skipped=skipped, skipped_count=sum(s["count"] for s in skipped.values()),
                    hit_count=len(hits), hits=hits[:MAX_LISTED])
    except Refused as exc:
        return dict(base, state=STATE_REFUSED, reason=exc.reason, why=exc.sentence, hits=[], hit_count=0)


def _tell(row: Mapping[str, Any], output: str, result: Mapping[str, Any]) -> None:
    """One private, in-app alert (the bell) when the list is not empty. Never email; never Discord."""
    if not result.get("hit_count"):
        return
    try:
        from api.services import alerts
        name = ((row.get("definition") or {}).get("meta") or {}).get("name") or row.get("def_id")
        n = int(result["hit_count"])
        syms = ", ".join(h["sym"] for h in (result.get("hits") or [])[:5])
        more = f" and {n - 5} more" if n > 5 else ""
        skipped = int(result.get("skipped_count") or 0)
        tail = f" {skipped} symbols were skipped (late or missing data), named in the list." if skipped else ""
        alerts.add_alert(ALERT_TYPE, f"{name}: {n} more like this",
                         f"{output} fired on the {result.get('session')} close on {syms}{more}.{tail}",
                         severity="info",
                         data={"source": ALERT_TYPE, "def_id": row.get("def_id"), "output": output},
                         user_id=str(row.get("user_id")))
    except Exception as exc:  # noqa: BLE001 -- the list is the record; the bell is a courtesy
        print(f"[find-more] bell failed for {row.get('def_id')}: {type(exc).__name__}")


def run_nightly(*, now: Optional[float] = None, universe: Optional[Sequence[str]] = None,
                reader: Optional[Callable] = None, cap: int = NIGHTLY_CAP, budget_s: float = TIME_BUDGET_S,
                pause_s: float = BATCH_PAUSE_S, notify: bool = True) -> dict:
    """The nightly job: every mark (capped, least recently run first, inside a wall-clock budget)."""
    if not enabled():
        return {"skipped": f"{FLAG} is off"}
    from api.services import indicator_columns as ic
    from api.services import user_definitions as svc
    now = time.time() if now is None else now
    reader = reader or ic._read_bars
    started = time.monotonic()
    deadline = started + budget_s
    marks = sorted(all_marks(), key=lambda m: _last_ran(m["user_id"], m["def_id"], m["output"]))
    syms = list(universe) if universe is not None else _universe()
    summary = {"marks": len(marks), "ran": 0, "hits": 0, "refused": 0, "stopped": None}
    for m in marks[:cap]:
        if time.monotonic() > deadline:
            summary["stopped"] = f"time budget {budget_s:.0f} s reached after {summary['ran']}"
            break
        row = svc.get(m["user_id"], m["def_id"])
        if row is None:
            result = {"session": ic.last_closed_session(now), "state": STATE_REFUSED, "reason": R_GONE,
                      "why": "this indicator was deleted", "hits": [], "hit_count": 0, "output": m["output"]}
            version = 0
        else:
            result = run_mark(row, m["output"], now=now, universe=syms, reader=reader, deadline=deadline,
                              pause_s=pause_s)
            version = row.get("version")
        save_list(m["user_id"], m["def_id"], m["output"], version, result, now)
        summary["ran"] += 1
        summary["hits"] += int(result.get("hit_count") or 0)
        summary["refused"] += 1 if result.get("state") == STATE_REFUSED else 0
        if notify and row is not None:
            _tell(row, m["output"], result)
    if len(marks) > cap and summary["stopped"] is None:
        summary["stopped"] = f"nightly cap {cap} reached"
    summary["seconds"] = round(time.monotonic() - started, 2)
    return summary


def run_scheduled() -> dict:
    """APScheduler's entry point: never raises."""
    try:
        out = run_nightly()
    except Exception as exc:  # noqa: BLE001
        out = {"error": type(exc).__name__}
    print(f"[scheduler] indicator_find_more: {out}")
    return out
