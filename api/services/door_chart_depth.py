"""WHAT THE CHECK SAYS OF A BUILD IS TRUE OF THE MEMBER'S CHART, AT THE CHART'S OWN DEPTH (2026-12-22).

The door's check runs a JavaScript build on a year of daily bars (`door_self_verify.BAR_CAP`) and, to confirm a
silence or count a signal, on about six (`CONFIRM_CAP`). The member's chart runs the same build over every bar it
loads: up to 12,500 daily bars, in its background worker (`scriptLimits.js::SCRIPT_MAX_BARS`). A build whose answer
rests on where the history starts gave the reply a date the chart does not show:

  * a mark placed at a share of the chart's length was said to be on a day in 2025 (that share of 1,500 bars); the
    chart, 6,676 bars deep, puts it in 2018;
  * the label of a running extreme was said to sit in 2025 (the extreme of 156 weeks); the chart labels 2008;
  * a level that holds until price breaks it was said to have last started in 2024; on the chart a level from the
    1980s is never broken, so nothing newer is ever marked.

Each line was honest about its span ("On the last 1500 daily bars, ...") and still wrong where it mattered: it sent
the member to scroll back to a day their chart does not mark. So, for a clean JavaScript build on a daily, weekly or
monthly chart, ONE more run is made on the history the store holds at the chart's depth, and it is read two ways:

  * it AGREES with the shorter run on everything a line can say of the newest bars (where each signal fired, where
    the newest drawing is, each plot's newest value): nothing changes, not a byte of the reply;
  * it DISAGREES: the facts are the deep run's (the line then names that span), and where a signal that fires on the
    shorter history is silent on the chart's since a day long past, UCT says so in one plain sentence (`depth_line`).

It is never a repair: a state that is meant to hold (an all-time high, the first event ever) reads exactly like one
that should have been cleared, and only the member knows which was asked. The run costs what the build costs (measured
on 11,592 daily bars: 0.15 to 0.4 s) and is not made for a build that reads other series, one that already has a
finding, or one whose first run was slow (the check's own rule for a longer run, `LONGER_RUN_MAX_S`); a run the clock
stops says nothing.

ALSO HERE: `page_is_full`, the one thing the store alone can say of where a daily chart starts. A chart whose deepest
page is full starts where the page ends, not at the symbol's first trading day, so a bar-by-bar Pine script that needs
its history from that day is refused by that chart (`door_self_verify.chart_off_listing` asks when the first-trade
answer is not held).

Kill switches, each `off` to stop one behaviour: `DOOR_CHART_DEPTH` (the deep run), `DOOR_CHART_DEPTH_SAID` (the
sentence), `DOOR_LISTING_REACH` (the full page read), `DOOR_DEPTH_RUN_CLOCK` (the runs' own times, `affordable`). Nothing here raises, and nothing here calls a model.
"""
from __future__ import annotations

import logging
import math
import os
import re
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence

logger = logging.getLogger(__name__)

#: the bars a member's chart loads by itself (`app/src/utils/barsBackfill.js::fullBarsFor`; held equal by
#: `tests/test_door_chart_depth.py`). Daily, weekly and monthly only: the store's intraday depth is not the chart's.
CHART_BARS = {"D": 12500, "W": 4000, "M": 1200}
DEPTH_ENV = "DOOR_CHART_DEPTH"
SAID_ENV = "DOOR_CHART_DEPTH_SAID"
REACH_ENV = "DOOR_LISTING_REACH"
#: `off`: the deep run is judged only by the check's first-run time counted from its own start, as before 2026-12-23
CLOCK_ENV = "DOOR_DEPTH_RUN_CLOCK"
#: the clock the deep run is given; a run it stops says nothing (a clock is not the chart's measure of work).
#: ⭐⭐ (2027-01-02, blind asks sfresh-003 and -028) 4 s, was 1.5: a backtest over forty-six years takes 1 to 3, was stopped, and the
#: member was told the totals of the newest six years, or of one, beside a table on their own chart that counts all forty-six
DEPTH_RUN_MAX_S = 4.0
#: what the deep run leaves of the check's own ceiling for what follows it
DEPTH_LEAVES_S = 2.0
#: a check that has already held the turn this long makes no further run
SPENT_MAX_S = 3.0
#: a deepest daily page within this many bars of full is full: the newest session may not be held yet, and a holiday
#: week moves the count. (A symbol whose whole life is that many sessions exactly is read wrongly for those few days.)
FULL_PAGE_SLACK = 5
#: two newest values agree within this share of the larger (an average still carrying a trace of its first bars)
VALUE_TOLERANCE = 1e-4
#: a build that reads WHERE THE HISTORY ENDS OR HOW LONG IT IS places things by position (a split at 70% of the chart):
#: its marks move with the depth by design, and nothing it "remembers" holds them
_POSITIONAL = re.compile(r"\bbar\s*\.\s*count\b")
#: `reply_claims.DOOR_LINE` knows the lead as UCT's own
HELD_SAID = ("UCT's check: since {last} `{label}` has not fired, because what the script remembers from earlier bars "
             "is still in force; on a chart with less history it would fire again later.")


def _on(env: str) -> bool:
    return (os.environ.get(env) or "on").strip().lower() not in ("0", "off", "false", "no")


def depth_on() -> bool:
    return _on(DEPTH_ENV)


def affordable(clocks: Any, confirm: Any, own_bars: bool) -> bool:
    """⭐⭐ (2026-12-23, rig set m capability-M001, 12 of 12 turns) IS THE DEEP RUN WORTH MAKING, BY THE RUNS' OWN TIMES?

    The check asked it of its first run's time counted from the check's own start, so a run that took 0.02 s behind
    0.4 s of setup (a process's first check loading its engine, reads still being gathered) read as a slow build, and a
    build that remembers the first event in history was told to the member at the newest 1,500 bars' date. ``clocks``:
    (bars, seconds) of each run the check made, each timed alone. True when one of them ran at the rule's own pace
    (`door_self_verify.LONGER_RUN_MAX_S` for `confirm` bars); the deep run keeps its own clock (`DEPTH_RUN_MAX_S`).
    False for a check handed its bars (``own_bars`` False), and when `CLOCK_ENV` is off. Never raises."""
    try:
        if not _on(CLOCK_ENV) or not own_bars:
            return False
        from api.services import door_self_verify as dsv
        pace = dsv.LONGER_RUN_MAX_S / max(1, int(confirm or 0))
        return any(isinstance(n, int) and n > 0 and _num(s) and 0 <= s < pace * n for n, s in (clocks or ()))
    except Exception:                                  # noqa: BLE001 -- not known: the deep run is not made
        return False


#: the reads of the whole history (another symbol, a longer chart) are worked out in this process, outside the run's clock: they are
#: asked for only where the shorter run's own took this share of it, by the bars. (A month read many periods back took 37 s.)
READS_MAX_S = 1.0
#: a silence the chart's whole history may settle: a mark that never fired, drawings that met no bar, a figure written on few bars
#: (a backtest's "result of the last trade" kept its table's totals six years short of the chart's)
_QUIET = frozenset({"never-fires", "drawings-none", "plots-sparse"})


def quiet_only(findings: Any) -> bool:
    """Is every finding a silence (`_QUIET`) the chart's whole history may settle? Never raises (False)."""
    try:
        codes = {str(getattr(f, "code", "")) for f in findings or ()}
        return bool(codes) and codes <= _QUIET
    except Exception:                                  # noqa: BLE001
        return False


def reads_fit(clock: Any, tf: Any) -> bool:
    """Would the build's reads over the chart's whole history stay inside `READS_MAX_S`? ``clock``: (bars, seconds) of the same
    reads over the check's longer history, None when it made none. Never raises (False)."""
    try:
        n, took = clock
        cap = chart_bars(tf)
        return bool(cap and n > 0 and took * cap / n <= READS_MAX_S)
    except Exception:                                  # noqa: BLE001 -- not known: not made
        return False


def short_of(sym: str, tf: str, covered: int, read: Optional[Callable[[], Sequence[Any]]] = None) -> Dict[str, int]:
    """``{"short_of": n}`` where the chart holds more bars than the ``covered`` ones a run read, else {}. ``read``: the check's own read of
    the chart's whole history, made once. Never raises."""
    try:
        from api.services import door_self_verify as dsv
        cap = chart_bars(tf)
        held = len(read() if read else dsv.read_history(sym, tf, cap)) if depth_on() and cap and covered else 0
        return {"short_of": held} if held > covered else {}
    except Exception:                                  # noqa: BLE001
        return {}


def clock_for(spent: float) -> float:
    """The clock one deep run is given now: `DEPTH_RUN_MAX_S`, or what this check has left. Never raises."""
    try:
        from api.services import door_self_verify as dsv
        return max(0.5, min(DEPTH_RUN_MAX_S, dsv._within_turn(dsv.ceiling_now()) - float(spent) - DEPTH_LEAVES_S))
    except Exception:                                  # noqa: BLE001
        return 1.5


def chart_bars(tf: Any) -> Optional[int]:
    """The bars a member's chart of this timeframe loads, or None where the store's depth is not the chart's."""
    return CHART_BARS.get(str(tf).upper())


def _num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def _same_value(a: Any, b: Any) -> bool:
    if _num(a) and _num(b):
        return abs(a - b) <= VALUE_TOLERANCE * max(1e-9, abs(a), abs(b))
    return a == b


def _fired_back(col: Any, within: int) -> List[int]:
    """How far back from the newest bar each of the newest ``within`` bars of a signal's column fired."""
    col = list(col or [])
    n = len(col)
    return [n - 1 - i for i in range(max(0, n - within), n) if col[i] is not None and col[i] is not False and col[i] != 0]


def located(facts: Mapping[str, Any], columns: Mapping[str, Any], window: int) -> Dict[str, Any]:
    """WHAT A LINE CAN SAY OF THE NEWEST BARS, counted back from the newest bar so two runs of different depth compare:
    each signal's newest firing and every firing in the newest HALF of ``window`` (the older half is where a shorter
    run is still warming up: a 200-bar average, a 252-bar high), the newest drawing, and each plot's newest value."""
    half = max(1, window // 2)
    events = {}
    for e in facts.get("events") or []:
        key = str(e.get("key"))
        back = e.get("back") if e.get("count") else None
        events[key] = {"back": back if isinstance(back, int) and back < window else None,
                       "recent": _fired_back(columns.get(key), half) if key in columns else None}
    drawn = facts.get("drawn") if isinstance(facts.get("drawn"), Mapping) else None
    return {"events": events,
            "drawn": (drawn.get("word"), drawn.get("back")) if drawn and (drawn.get("back") or 0) < window
            else (None if not drawn else ("older",)),
            "values": [(v.get("label"), v.get("value"), v.get("on")) for v in facts.get("last_values") or []],
            # ⭐⭐ (2027-01-01) a backtest's totals are numbers a reply says: 7 trades on six years is not 58 on the chart's
            "results": [tuple(str(c) for c in row) for row in facts.get("results") or []],
            # ⭐⭐ (2027-01-02) so is every cell of a table: "Monthly n/a" on one year of bars, on a chart that holds six
            "table": [tuple(str(c) for c in row) for row in facts.get("table_rows") or []]}


def differs(short: Mapping[str, Any], deep: Mapping[str, Any]) -> List[str]:
    """Which of two `located` readings disagree: a list of what (a signal's key, "drawn", a plot's label); [] when the
    deep run shows the member's newest bars exactly as the short run did."""
    out: List[str] = []
    for key, a in (short.get("events") or {}).items():
        b = (deep.get("events") or {}).get(key)
        if b is None or a.get("back") != b.get("back") or a.get("recent") != b.get("recent"):
            out.append(key)
    if short.get("drawn") != deep.get("drawn"):
        out.append("drawn")
    if (short.get("results") or []) != (deep.get("results") or []):
        out.append("results")
    elif (short.get("table") or []) != (deep.get("table") or []):
        out.append("table")
    mine, theirs = short.get("values") or [], deep.get("values") or []
    if len(mine) != len(theirs):
        out.append("values")
    else:
        for (la, va, oa), (lb, vb, ob) in zip(mine, theirs):
            if la != lb or oa != ob or not _same_value(va, vb):
                out.append(str(la))
    return out


def held_over(source: Any, short_facts: Mapping[str, Any], deep_facts: Mapping[str, Any], window: int) -> Optional[Dict[str, Any]]:
    """THE SIGNAL A LONG-AGO STATE SILENCES: a mark that fired inside the short run's ``window`` and, at the chart's
    depth, has not fired on any of those newest bars, its last firing lying further back. ``{label, last, back}`` for
    the first such, else None. Not asked of a build that places by position (`_POSITIONAL`) or of an alert."""
    if not isinstance(source, str) or _POSITIONAL.search(source):
        return None
    deep = {str(e.get("key")): e for e in deep_facts.get("events") or []}
    for e in short_facts.get("events") or []:
        if not e.get("count") or e.get("unmarked") or not isinstance(e.get("back"), int) or e["back"] >= window:
            continue
        d = deep.get(str(e.get("key")))
        if d and d.get("count") and isinstance(d.get("back"), int) and d["back"] >= window and d.get("last"):
            return {"label": str(d.get("label")), "last": str(d["last"]), "back": d["back"]}
    return None


def at_depth(*, source: Any, sym: str, tf: str, rows: Sequence[Mapping[str, Any]], columns: Mapping[str, Any],
             facts: Mapping[str, Any], supply: Callable[[List[Any]], Mapping[str, Any]],
             spent: float, history: Optional[Callable[[], Sequence[Mapping[str, Any]]]] = None,
             judge: Optional[Callable[[Mapping[str, Any], Mapping[str, Any]], None]] = None,
             told: Optional[Callable[..., None]] = None, always: bool = False,
             read: Optional[Callable[[], Sequence[Any]]] = None) -> Optional[Dict[str, Any]]:
    """Run a clean JavaScript build once more on the chart's depth and read it against the run in hand (``rows``,
    ``columns``, ``facts``). ``history``: the check's own read of its longer history (`confirm_cap` bars, read once per
    check); where the store answered that ask with fewer bars it holds nothing deeper, and no further read is made.
    Answers None when nothing is to change: switched off, no deeper history held, the run not
    affordable or stopped by the clock, or the two runs agree (`differs`). Else one of:

      * ``{"threw": sentence, "bars": n}``: the build stops with an error on the chart's bars and not on the shorter run;
      * ``{"facts", "record", "meta", "columns", "rows", "given"}``: the deep run's facts (``facts["depth"]`` records
        the span, what differed and any `held_over` signal) for the reply's line, its record, and the bars and reads it
        ran on (``given`` carries the depth, so a later run of the same build on ``rows`` is as deep).

    ``always``: the deep run's facts are handed back even where the two runs agree.
    ``read``: as in `short_of`. Never raises."""
    short: Dict[str, Any] = {}
    try:
        cap = chart_bars(tf)
        if not depth_on() or cap is None or spent > SPENT_MAX_S:
            return None
        from api.services import door_self_verify as dsv
        from api.services import door_chart_reads as der
        from api.services import script_server_lane as ssl
        window = len(rows)
        confirm = dsv.confirm_cap(tf)
        longer = list(history()) if history is not None and cap > confirm else None
        if longer is not None and len(longer) < confirm:
            deep = longer                              # the store ran out before the longer ask: nothing deeper is held
        else:
            deep = list(read()) if read else dsv.read_history(sym, tf, cap)
        if len(deep) <= window:
            return None                                # the store holds no more: the run in hand is as deep as is known
        began = time.monotonic()
        try:
            given = supply(list(deep))
            started = time.perf_counter()
            full = ssl.run(source, deep, max_bars=len(deep), time_limit_s=clock_for(spent), **given)
            took = time.perf_counter() - started
        except ssl.ScriptRefused as refused:
            if refused.guard == ssl.GUARD_RUN or refused.guard in dsv.PROGRAM_GUARDS:
                if "memory" in str(refused.sentence).lower():
                    return None                        # this sandbox's own limit is not the chart's refusal
                return {"threw": f"on the chart's {len(deep)} bars: {refused.sentence}", "bars": len(deep)}
            logger.info("[self-verify] %s %s: the run at the chart's depth (%d bars) did not finish (%s); the shorter "
                        "run stands", sym, tf, len(deep), refused.guard)
            # ⭐⭐ (2027-01-02) too much work for the clock: the check's own longer history is tried before a year stands for the
            # chart, and what is then said carries how many bars the chart counts (`door_self_verify.run_facts_text`)
            if refused.guard != ssl.GUARD_DEADLINE:
                return None
            short = {"short_of": len(deep)}
            if longer is None or not window < len(longer) < len(deep):
                return short
            spent += time.monotonic() - began
            deep = longer
            try:
                given = supply(list(deep))
                started = time.perf_counter()
                full = ssl.run(source, deep, max_bars=len(deep), time_limit_s=min(ssl.TIME_LIMIT_S, clock_for(spent)), **given)
                took = time.perf_counter() - started
            except ssl.ScriptRefused:
                return short
        except der.NotSupplied:                        # its reads over the whole history are not in hand
            return {"short_of": len(deep)}
        meta, cols = full.get("meta") or {}, full.get("columns") or {}
        if judge is not None:
            judge(meta, cols)                          # what only the chart's whole history shows, whether or not the newest bars differ
        deep_facts: Dict[str, Any] = {**dsv._facts(sym, tf, deep, meta, cols, False, full.get("alerts")),
                                      "lookahead_checked": facts.get("lookahead_checked", False),
                                      "results": dsv.result_rows(full.get("drawings")), "table_rows": dsv.table_rows(full.get("drawings")),
                                      "drawn": dsv.drawn_fact(full.get("drawings"), deep)}
        deep_facts.update(dsv.last_values(meta, cols, deep))
        deep_facts.update(short)
        if told is not None:                           # (2027-01-01) a member's question is answered from the chart's depth,
            told(deep_facts, meta, cols, deep, full.get("drawings"))   # whether or not the newest bars differ
        what = differs(located(facts, columns, window), located(deep_facts, cols, window))
        if not what and not always:                    # (``always``: a signal that never fired is settled by this run either way)
            return short or None
        held = held_over(source, facts, deep_facts, window)
        deep_facts["depth"] = {"bars": len(deep), "was": window, "differs": what[:6], "ms": int(took * 1000),
                               **({"held": held} if held else {})}
        logger.info("[self-verify] %s %s: at the chart's depth (%d bars, %d ms) the newest bars read differently from "
                    "the %d-bar run (%s); the facts are the deep run's", sym, tf, len(deep), int(took * 1000), window,
                    ", ".join(what[:6]))
        return {"facts": deep_facts, "record": dsv.run_record(meta, cols, full.get("drawings")), "meta": meta,
                "columns": cols, "rows": deep, "given": {**given, "max_bars": len(deep)},
                "drawings": full.get("drawings")}      # (2026-12-23) where its drawings stand: `door_in_view_repair`
    except Exception:                                  # noqa: BLE001 -- the shorter run stands
        logger.exception("[self-verify] the run at the chart's depth failed")
        return None


def adopted(facts: Mapping[str, Any], deep_facts: Mapping[str, Any]) -> Dict[str, Any]:
    """``facts`` with every fact of the run replaced by the deep run's: what the shorter run said of its newest values
    is dropped where the deep run holds none, and whatever else the check learned (a setting waited on) is kept."""
    kept = {k: v for k, v in facts.items() if k not in ("last_values", "last_on", "quiet")}
    return {**kept, **deep_facts}


def depth_line(facts: Any) -> Optional[str]:
    """UCT's one sentence for a signal a long-ago state silences on the chart's history (`held_over`), or None."""
    try:
        held = ((facts or {}).get("depth") or {}).get("held")
        if not _on(SAID_ENV) or not isinstance(held, Mapping) or not held.get("label") or not held.get("last"):
            return None
        return HELD_SAID.format(last=held["last"], label=held["label"])
    except Exception:                                  # noqa: BLE001
        return None


def page_is_full(sym: Any) -> bool:
    """IS THE DEEPEST DAILY PAGE A MEMBER'S CHART LOADS FULL (`listing_history.CHART_DAILY_DEPTH` bars held, less
    `FULL_PAGE_SLACK`)? Such a chart starts where the page ends. The symbol's first trading day is on or before that
    bar, and is that very bar on a few days of the symbol's life at most, so the chart does not start at the listing. False when fewer are held (the
    chart may reach the first day), unreadable, or switched off. Local store only; never raises."""
    try:
        if not _on(REACH_ENV) or not isinstance(sym, str) or not sym.strip():
            return False
        from api.services import listing_history, local_bars
        rows = local_bars.read_bars(sym.strip().upper(), listing_history.LISTING_TF, listing_history.CHART_DAILY_DEPTH) or []
        return len(rows) >= listing_history.CHART_DAILY_DEPTH - FULL_PAGE_SLACK
    except Exception:                                  # noqa: BLE001 -- not known: nothing is claimed
        return False
