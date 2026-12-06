"""Series operators (design §2.3, increment S2b): read, find, values_at, compare, forward.

Deterministic and pure over the series the executor loaded (study/series.py: cache-only stores, bounded timeout,
0 provider calls). Dates are resolved by code (study/today.py), never by the model. Nothing is filled or substituted:
an unknown value stays unknown and is COUNTED, and a date outside a series' history is stated, not moved.
`forward` counts apart (verifier 2026-12-03) an event before the measured series' history (`before_history`), after its
latest session (`after_history`) and one with no stored value (`missing`), and the events whose entry falls inside an
earlier event's longest window (`overlapping_events`; `non_overlapping: true` skips them, `skipped_overlapping`), as
event_study does. `forward` follows event_study's definitions (exit / entry - 1; an exit past the series' last session is INCOMPLETE,
a missing value MISSING, both excluded and counted; `days` = the first session on or after entry + N calendar days).
"""
from __future__ import annotations

import math
import re
import statistics
from typing import Any, Optional

from api.services.uct_agent.study import bounds as B
from api.services.uct_agent.study import conditions as C
from api.services.uct_agent.study import series as S
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.ops import not_taken
from api.services.uct_agent.study.ops import (AFTER_EVENT, SERIES_REF, SERIES_REF1, OpRefused, OpSpec, Result, Table,
                                              one_source, read_source, reads_nothing, register_op)

SERIES_IN = (SERIES_REF, "series")
MAX_LAST = 60
MAX_HORIZONS = 6
MAX_SESSIONS_H = 504
MAX_DAYS_H = 730
MAX_MONTHS_H = 24
COOLDOWN_RE = re.compile(r"^(\d{1,3})S$")
SELECT_RE = re.compile(r"^nearest\((.+)\)$")
REF_ARG_RE = re.compile(r"^\$(n[1-9][0-9]?)\.selected$")
#: NAMED THRUSTS (P3 breadth thrust, 2026-12-04): a name the member uses, held to ONE definition the answer states
#: word for word. The universe is the plan's own (Zweig's is classically NYSE); the answer names it.
NAMED_THRUSTS = {
    "zweig": {"words": "Zweig breadth thrust", "ds": "breadth.daily", "field": "adv_share_ema", "n": 10,
              "v": (0.40, 0.615), "within": 10,
              "rule": "the 10-session EMA of {universe} advancers / (advancers + decliners) rising from 0.40 or less "
                      "to 0.615 or more within 10 sessions"},
}


# ── shared ─────────────────────────────────────────────────────────────────────────────────────────────────────

def _field(t: Table) -> list:
    return [c["key"] for c in t.columns if c["key"] != "date"]


def _today(t: Table) -> dict:
    """The (most conservative) today info of a series table."""
    infos = list((t.meta.get("datasets") or {}).values())
    if not infos:
        raise OpRefused("no_today", "the series has no resolved date", "unsupported", "data-unavailable")
    return {"today": min(i["today"] for i in infos), "first": max(i["first"] for i in infos)}


def _span(tables: list) -> list:
    today = min(_today(t)["today"] for t in tables)
    first = max(_today(t)["first"] for t in tables)
    return [d for d in T.calendar_through(today) if first <= d <= today]


def _merge_meta(*tables) -> dict:
    out = {"datasets": {}, "member_sources": [], "notes": []}
    for t in tables:
        out["datasets"].update(t.meta.get("datasets") or {})
        out["member_sources"] += [s for s in t.meta.get("member_sources") or () if s not in out["member_sources"]]
        out["notes"] += [n for n in t.meta.get("notes") or () if n not in out["notes"]]
    return out


def _fmt(v: Optional[float], unit: Optional[str], *, signed: bool = False) -> str:
    if v is None:
        return "n/a"
    s = f"{v:+.2f}" if signed else f"{v:.2f}"
    return s + ("%" if unit in ("percent", "percent_change") else "")


def _aligned(t: Table, field: str, cal: list) -> tuple:
    kind, stale = (t.meta.get("align") or {}).get(field, ("session", None))
    return C.align(S.values(t, field), kind, stale, cal)


# ── read ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _read_args(a: dict) -> Optional[str]:
    if not set(a) <= {"window", "want"}:
        return not_taken(a, {"window", "want"}, "read takes window and want")
    if "window" in a:
        why = T.check_window(a["window"])
        if why:
            return why
    return None if a.get("want", "final") in ("final", "current", "any") else "want is final, current or any"


def _read(inputs: dict, a: dict, ctx: dict) -> Result:
    t = inputs["s"]
    info = _today(t)
    cal = [d for d in T.calendar_through(info["today"]) if d >= info["first"]]
    rows = t.rows
    notes = []
    if "window" in a:
        w = T.resolve_window(a["window"], info["today"], cal)
        if w is None:
            raise OpRefused("bad_window", "that window is outside the series' history", "refused", "rail")
        rows = [r for r in rows if w[0] <= r["date"] <= w[1]]
    rows = [r for r in rows if B.inside(r["date"], ctx.get("bound"))]       # the plan's dates
    if a.get("want") == "current":
        notes.append(f"a live reading is not offered here; this is the final close of {info['today']}")
    out = Table(type="series", columns=list(t.columns), rows=[dict(r) for r in rows], sources=t.sources,
                meta={**_merge_meta(t), "align": t.meta.get("align"), "notes": _merge_meta(t)["notes"] + notes,
                      **({"warmup": t.meta["warmup"]} if t.meta.get("warmup") else {}),
                      "window_used": {"from": rows[0]["date"] if rows else None, "to": rows[-1]["date"] if rows else None}})
    return Result(out, counts={"rows": len(rows), "from": rows[0]["date"] if rows else None,
                               "to": rows[-1]["date"] if rows else None}, notes=notes)


# ── find ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _find_args(a: dict) -> Optional[str]:
    if not set(a) <= {"cond", "window", "episodes", "cooldown", "last", "first", "select", "on_empty", "name"}:
        return not_taken(a, {"cond", "window", "episodes", "cooldown", "last", "first", "select", "on_empty", "name"}, "find takes cond, window, episodes, cooldown, last, first, select, on_empty, name")
    if "name" in a and a["name"] not in NAMED_THRUSTS:
        return "name is one of " + ", ".join(NAMED_THRUSTS)
    if "window" in a and T.check_window(a["window"]):
        return T.check_window(a["window"])
    if a.get("episodes", "first") not in ("first", "all"):
        return "episodes is first or all"
    if "cooldown" in a and (not isinstance(a["cooldown"], str) or not COOLDOWN_RE.match(a["cooldown"])):
        return "cooldown is NS (sessions), e.g. \"20S\""
    for k in ("last", "first"):
        if k in a and (not isinstance(a[k], int) or isinstance(a[k], bool) or not 1 <= a[k] <= MAX_LAST):
            return f"{k} is 1 to {MAX_LAST}"
    if "last" in a and "first" in a:
        return "use last or first, not both"
    if "select" in a:
        m = SELECT_RE.match(a["select"]) if isinstance(a["select"], str) else None
        if not m or T.check_token(m.group(1)):
            return "select is nearest(<date>)"
    if a.get("on_empty", "stop") not in ("stop", "anchor"):
        return "on_empty is stop or anchor"
    if a.get("on_empty") == "anchor" and "select" not in a:
        return "on_empty anchor needs select"
    return None


def thrust_leaves(cond) -> list:
    """Every thrust leaf of a condition, in order."""
    if not isinstance(cond, dict):
        return []
    if "all" in cond or "any" in cond:
        return [x for c in (cond.get("all") or cond.get("any") or []) for x in thrust_leaves(c)]
    if "not" in cond:
        return thrust_leaves(cond["not"])
    return [cond] if cond.get("op") == "thrust" else []


def named_cond(a: dict, names) -> Any:
    """find's condition: `cond` as given, or, for a NAMED thrust given without one, the name's own leaf on the step's
    single input (so the plan never restates the definition's thresholds)."""
    if "cond" in a or "name" not in a:
        return a.get("cond")
    d, names = NAMED_THRUSTS.get(a["name"]), list(names)
    if d is None or len(names) != 1:
        return None
    return {"s": names[0], "op": "thrust", "v": list(d["v"]), "within": d["within"]}


def _find_node(n: dict) -> Optional[str]:
    a = dict(n.get("args") or {})
    if "name" in a and "cond" not in a and len(n.get("in") or {}) != 1:
        return "a named thrust without cond reads exactly one series"
    a["cond"] = named_cond(a, (n.get("in") or {}).keys())
    why = C.check(a.get("cond"), set(n.get("in") or {}))
    if why or "name" not in a:
        return why
    # A NAMED thrust is exactly its definition: one thrust leaf, the rule's field, period and thresholds (the universe is
    # the plan's, and the answer states it)
    d = NAMED_THRUSTS.get(a["name"])
    if d is None:
        return "name is one of " + ", ".join(NAMED_THRUSTS)
    leaves = thrust_leaves(a["cond"])
    ref = (n.get("in") or {}).get(leaves[0]["s"]) if len(leaves) == 1 else None
    ok = (isinstance(ref, dict) and a["cond"] is leaves[0] and ref.get("ds") == d["ds"]
          and ref.get("field") in (d["field"], [d["field"]]) and (ref.get("params") or {}).get("n") == d["n"]
          and leaves[0]["v"] == list(d["v"]) and leaves[0]["within"] == d["within"])
    return None if ok else f"a {d['words']} is exactly {d['rule'].format(universe='the chosen universe’s')}"


def _find(inputs: dict, a: dict, ctx: dict) -> Result:
    names = list(inputs)
    tabs = [inputs[k] for k in names]
    cal = _span(tabs)
    if not cal:
        raise OpRefused("no_overlap", "the series have no sessions in common", "unsupported", "data-unavailable")
    fields = {k: _field(inputs[k])[0] for k in names}
    aligned = {k: _aligned(inputs[k], fields[k], cal) for k in names}
    a = {**a, "cond": named_cond(a, names)}
    tr = C.truth(a["cond"], cal, aligned)
    today = cal[-1]
    ws, we = cal[0], cal[-1]
    if "window" in a:
        w = T.resolve_window(a["window"], today, cal)
        if w is None:
            raise OpRefused("bad_window", "that window is outside the series' common history", "refused", "rail")
        ws, we = w
    b = ctx.get("bound")
    if b:                                   # the plan's dates (study/bounds.py): BEFORE cooldown / last / first / select
        ws, we = max(ws, b["from"] or ws), min(we, b["to"] or we)
    idx = {d: i for i, d in enumerate(cal)}
    events, qualifying, gaps, in_run = [], 0, 0, False
    for d in cal:
        if d < ws or d > we:
            continue
        v = tr[d]
        if v is None:
            gaps += 1
            in_run = False
            continue
        if v:
            qualifying += 1
            if a.get("episodes", "first") == "all" or not in_run:
                events.append(d)
        in_run = bool(v)
    run_len = {}
    for e in events:
        k, i = 0, idx[e]
        while i + k < len(cal) and tr[cal[i + k]] is True:
            k += 1
        run_len[e] = k
    if "cooldown" in a:
        gap_n, kept = int(a["cooldown"][:-1]), []
        for e in events:
            if not kept or idx[e] - idx[kept[-1]] >= gap_n:
                kept.append(e)
        events = kept
    n_all = len(events)
    if "last" in a:
        events = events[-a["last"]:]
    elif "first" in a:
        events = events[: a["first"]]
    counts = {"events": len(events), "qualifying_sessions": qualifying, "gaps": gaps, "span_from": cal[0],
              "span_to": cal[-1]}
    meta = _merge_meta(*tabs)
    first_field, first_name = fields[names[0]], names[0]
    unit = next((c.get("unit") for c in inputs[first_name].columns if c["key"] == first_field), None)
    if "select" in a:
        anchor = T.resolve(SELECT_RE.match(a["select"]).group(1), today, cal)
        counts["anchor"] = anchor
        if events:
            sel = min(events, key=lambda e: (abs(idx[e] - idx.get(anchor, 0)), e))
            known = aligned[first_name][0]
            counts.update(selected=sel, selected_value=_fmt(known.get(sel), unit, signed=True), premise_met=True,
                          in_window=n_all)
            meta.update(selected=sel, premise_met=True)
            events = [sel]
        elif a.get("on_empty") == "anchor" and anchor:
            counts.update(no_match_anchor=anchor, premise_met=False)
            meta.update(selected=anchor, premise_met=False)
        else:
            meta.update(selected=None, premise_met=False)
    if events:
        counts["dates"] = ", ".join(events)
    # lineage (AUDIT S3): run_len counts the condition, so it carries the condition's source; with several inputs, the
    # most restrictive one (the table's level is the min over every source anyway)
    from api.services.uct_agent.study import policy
    cond_srcs = sorted({tuple(c["source"]) for k in names for c in inputs[k].columns
                        if c["key"] == fields[k] and c.get("source")})
    run_src = min(cond_srcs, key=lambda x: policy.LEVELS.index(policy.level_of(x))) if cond_srcs else None
    # KNOWABILITY (K2, 2026-12-05): run_len counts sessions FROM the event on while the condition holds, so it is a
    # measure taken after the event: a filter on it states the selected-on-outcome caveat, a split on it is refused
    cols = [{"key": "date", "type": "date"},
            {"key": "run_len", "type": "count", **({"source": run_src} if run_src else {}), **AFTER_EVENT}]
    used = set()
    for k in names:
        f = fields[k]
        key = f if f not in used else f"{k}.{f}"
        used.add(key)
        src = next((c for c in inputs[k].columns if c["key"] == f), {})
        cols.append({**src, "key": key})
    rows = []
    for e in events:
        r = {"date": e, "run_len": run_len.get(e)}
        for c, k in zip(cols[2:], names):
            r[c["key"]] = aligned[k][0].get(e)
        rows.append(r)
    # #3819's field: the sessions actually searched (the series' common span, cut to find.window and the plan's dates)
    searched = [d for d in cal if ws <= d <= we]
    meta["window_used"] = {"from": searched[0], "to": searched[-1]} if searched else {"from": None, "to": None}
    # BREADTH THRUST (P3): what the answer states about each thrust leaf (rule words only, counts, dates; never a value)
    th = []
    for leaf in thrust_leaves(a["cond"]):
        t = inputs[leaf["s"]]
        f = fields[leaf["s"]]
        col = next((c for c in t.columns if c["key"] == f), {})
        info = next(iter((t.meta.get("datasets") or {}).values()), {})
        th.append({"v": list(leaf["v"]), "within": leaf["within"], "field": f, "label": col.get("label") or f,
                   "ds": t.meta.get("ds"), "universe": t.meta.get("key_label"), "first": info.get("first"),
                   "warmup": (t.meta.get("warmup") or {}).get(f)})
    if th:
        meta["thrust"] = {"name": a.get("name"), "leaves": th}
    out = Table(type="events", columns=cols, rows=rows, ordered=True,
                sources=frozenset().union(*(t.sources for t in tabs)), meta=meta)
    return Result(out, counts=counts, notes=list(meta["notes"]))


# ── values_at ──────────────────────────────────────────────────────────────────────────────────────────────────

def _gap_arg(a: dict, default: str = "3S") -> Optional[str]:
    g = a.get("max_gap", default)
    return None if isinstance(g, str) and COOLDOWN_RE.match(g) and int(g[:-1]) <= 10 else "max_gap is NS, at most 10"


def _snap(cal: list, known: dict, d: str, max_gap: int, first: str):
    """(value, the session it is from) on or before d within max_gap sessions, else (None, reason)."""
    if d < first:
        return None, "before"
    if cal and d > cal[-1]:
        return None, "after"
    s = T.on_or_before(cal, d)
    if s is None:
        return None, "before"
    i = cal.index(s)
    for k in range(0, max_gap + 1):
        if i - k < 0:
            break
        v = known.get(cal[i - k])
        if v is not None:
            return v, cal[i - k]
    return None, "gap"


def read_before_close(s: Table, at: Table) -> list:
    """KNOWABILITY (2026-12-05, the knowability audit's K1 / K3): the member-facing names of `s`'s datasets published
    AFTER the close when `at`'s events come only from data known AT the close ([] otherwise). A value of `s` read at
    such an event is then the one published BY the event's close: the previous session's (read_day). Events from data
    published after the close themselves (a breadth event reading breadth) keep the event session: both are known
    together, and an outcome after them enters at the next close (entry_rule)."""
    from api.services.uct_agent.study import catalog
    late = catalog.after_close_sources(list((s.meta.get("datasets") or {}).keys()))
    if not late or catalog.after_close_sources(list((at.meta.get("datasets") or {}).keys())):
        return []
    return late


def read_day(full: list, d: str) -> Optional[str]:
    """The NYSE session before the one holding `d` on `full` (an NYSE calendar through at least `d`), else None."""
    s0 = T.on_or_before(full, d)
    i = full.index(s0) if s0 is not None else 0
    return full[i - 1] if i > 0 else None


def _values_at(inputs: dict, a: dict, ctx: dict) -> Result:
    s, at = inputs["s"], inputs["at"]
    info = _today(s)
    cal = [d for d in T.calendar_through(info["today"])]
    gap_n = int(a.get("max_gap", "3S")[:-1])
    cols = [{"key": "date", "type": "date"}]
    rows = [{"date": r["date"]} for r in at.rows if r.get("date")]
    late = read_before_close(s, at)
    full = list(T.calendar_through(max([info["today"]] + [r["date"] for r in rows]))) if late else []
    asked = {r["date"]: (read_day(full, r["date"]) or "") if late else r["date"] for r in rows}
    before = missing = after = 0
    for f in _field(s):
        known, _p = _aligned(s, f, cal)
        src = next(c for c in s.columns if c["key"] == f)
        cols += [dict(src), {"key": f"{f}.date", "type": "date", "label": f"{src.get('label') or f}: date of the value"}]
        for r in rows:
            v, why = _snap(cal, known, asked[r["date"]], gap_n, info["first"])
            r[f], r[f"{f}.date"] = (v, why) if v is not None else (None, None)
            before += why == "before"
            missing += why == "gap"
            after += why == "after"
    counts = {"rows": len(rows), "before_history": before, "missing": missing, "after_history": after}
    if late:
        counts["read_before_close"] = late            # the answer states it (present: the session line)
    notes = []
    if after:
        notes.append(f"{after} date(s) are after this dataset's latest session ({info['today']}); no value is shown for them")
        counts["after_note"] = notes[-1]
    return Result(Table(type="table", columns=cols, rows=rows, sources=s.sources | at.sources,
                        meta=_merge_meta(s, at)), counts=counts, notes=notes)


# ── compare ────────────────────────────────────────────────────────────────────────────────────────────────────

def _compare_args(a: dict) -> Optional[str]:
    if not set(a) <= {"now", "then", "pctile"}:
        return not_taken(a, {"now", "then", "pctile"}, "compare takes now, then and pctile")
    if a.get("now", "today") != "today" and T.check_token(a.get("now")):
        return T.check_token(a.get("now"))
    then = a.get("then")
    if not (isinstance(then, str) and (REF_ARG_RE.match(then) or not T.check_token(then))):
        return "then is a date token or $nK.selected"
    return None if isinstance(a.get("pctile", False), bool) else "pctile is true or false"


def _compare_refs(a: dict) -> tuple:
    m = REF_ARG_RE.match(a.get("then") or "") if isinstance(a.get("then"), str) else None
    return ((m.group(1), "selected"),) if m else ()


def _compare(inputs: dict, a: dict, ctx: dict) -> Result:
    from api.services.uct_agent.study import catalog
    b = inputs["b"]
    info = _today(b)
    cal = [d for d in T.calendar_through(info["today"])]
    now_d = T.resolve(a.get("now", "today"), info["today"], cal)
    m = REF_ARG_RE.match(a["then"])
    if m:
        then_d = (ctx.get("arg_tables") or {})[m.group(1)].meta.get("selected")
        if then_d is None:
            raise OpRefused("no_date", "the step this compares against found no date", "refused", "dependency")
        then_d = T.on_or_before(cal, then_d)
    else:
        then_d = T.resolve(a["then"], info["today"], cal)
    spec = catalog.resolve(b.meta.get("ds"))
    labels = {f.key: f.label for f in spec.fields()} if spec else {}
    rows, missing, notes = [], 0, []
    for f in _field(b):
        known, _p = _aligned(b, f, cal)
        now_v, now_at = _snap(cal, known, now_d, 0, info["first"]) if now_d else (None, None)
        then_v, then_at = _snap(cal, known, then_d, 3, info["first"]) if then_d else (None, None)
        missing += now_v is None or then_v is None
        # AUDIT S2b: each date names the session the VALUE is from, never only the session that was asked for
        then_from = then_at if then_v is not None else None
        if then_v is not None and then_from != then_d:
            note = f"the value for {then_d} is from {then_from}, the nearest earlier session with data"
            if note not in notes:
                notes.append(note)
        change = None if now_v is None or then_v is None else now_v - then_v
        pct = None if change is None or not then_v else change / abs(then_v) * 100.0
        row = {"field": f, "label": labels.get(f, f), "now_date": now_at if now_v is not None else None, "now": now_v,
               "then_date": then_from, "then_requested": then_d, "then": then_v, "change": change, "change_pct": pct}
        if a.get("pctile") and now_v is not None:
            # history up to `now` only, and inside the plan's dates
            hist = [v for d, v in S.values(b, f) if d <= now_at and B.inside(d, ctx.get("bound"))]
            row["now_pctile"] = round(sum(1 for v in hist if v <= now_v) / len(hist) * 100.0, 1) if hist else None
        rows.append(row)
    # LINEAGE: the value columns hold every read field's value (one row per field): they carry the fields' one source,
    # or UNKNOWN_LINEAGE for a mix; the table's sources gain every read field's
    read = {read_source(b, f) for f in _field(b)} - {None}
    vs = {"source": one_source(read)}
    cols = [{"key": "field", "type": "text"}, {"key": "label", "type": "text"}, {"key": "now_date", "type": "date"},
            {"key": "now", "type": "number", **vs}, {"key": "then_date", "type": "date"},
            {"key": "then_requested", "type": "date"}, {"key": "then", "type": "number", **vs},
            {"key": "change", "type": "number", **vs}, {"key": "change_pct", "type": "percent", **vs}]
    if a.get("pctile"):
        cols.append({"key": "now_pctile", "type": "percent", **vs})
    counts = {"now_date": now_d, "then_date": then_d, "fields": len(rows)}
    if notes:
        counts["date_note"] = notes[0]
    if missing:
        counts["missing_note"] = (f"{missing} measure(s) have no value on one of the two dates "
                                  "(for example before that history starts)")
    return Result(Table(type="table", columns=cols, rows=rows, sources=b.sources | read, meta=_merge_meta(b)), counts=counts,
                  notes=notes)


# ── forward ────────────────────────────────────────────────────────────────────────────────────────────────────

def _h_ok(h) -> bool:
    if not isinstance(h, dict) or len(h) != 1:
        return False
    (k, v), = h.items()
    lim = {"sessions": MAX_SESSIONS_H, "days": MAX_DAYS_H, "months": MAX_MONTHS_H}.get(k)
    return lim is not None and isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= lim


def _forward_args(a: dict) -> Optional[str]:
    if not set(a) <= {"horizons", "kind", "entry", "baseline", "non_overlapping"}:
        return not_taken(a, {"horizons", "kind", "entry", "baseline", "non_overlapping"}, "forward takes horizons, kind, entry, baseline and non_overlapping")
    if not isinstance(a.get("non_overlapping", False), bool):
        return "non_overlapping is true or false"
    hs = a.get("horizons")
    if not isinstance(hs, list) or not 1 <= len(hs) <= MAX_HORIZONS or not all(_h_ok(h) for h in hs):
        return f"one to {MAX_HORIZONS} horizons of sessions, days or months, e.g. [{{\"sessions\": 5}}, {{\"sessions\": 20}}]"
    if a.get("kind", "return") not in ("return", "change"):
        return "kind is return or change"
    if a.get("entry", "event_close") not in ("event_close", "next_close"):
        return "entry is event_close or next_close"
    return None if isinstance(a.get("baseline", False), bool) else "baseline is true or false"


def _hl(h: dict) -> tuple:
    (k, v), = h.items()
    return {"sessions": f"{v}s", "days": f"{v}d", "months": f"{v}m"}[k], {
        "sessions": f"{v} session{'s' if v != 1 else ''}", "days": f"{v} calendar days",
        "months": f"{v} month{'s' if v != 1 else ''}"}[k]


def _exit(cal: list, idx: dict, entry: str, h: dict) -> Optional[str]:
    from datetime import date, timedelta
    from api.services import session_calendar as sc
    (k, v), = h.items()
    if k == "sessions":
        j = idx[entry] + v
        return cal[j] if j < len(cal) else None
    target = (date.fromisoformat(entry) + timedelta(days=v)) if k == "days" else sc.add_months(date.fromisoformat(entry), v)
    return T.first_on_or_after(cal, target.isoformat())


def _h_sessions(h: dict) -> float:
    """A horizon's rough length in sessions (only to pick the LONGEST one, event_study's rule)."""
    (k, v), = h.items()
    return float(v) if k == "sessions" else v * 252.0 / 365.25 if k == "days" else v * 21.0


def _measure(kind: str, p0, p1) -> Optional[float]:
    if p0 is None or p1 is None:
        return None
    if kind == "return":
        return None if p0 <= 0 else (p1 / p0 - 1.0) * 100.0
    return p1 - p0


def late_entry_detail(late: list) -> str:
    """The member's sentence for an entry at the event session's close on data published after the close: the SAME words
    at run time (entry_rule) and before anything runs (plan.validate, SO-1 2026-12-06)."""
    return (f"{' and '.join(late)} {'is' if len(late) == 1 else 'are'} published after the close, so an outcome can't "
            "start at the event session's close; it starts at the next session's close (entry next_close)")


def entry_rule(a: dict, s: Table, at: Table) -> tuple:
    """KNOWABILITY (2026-12-05): (entry mode, meta["entry_rule"] or None). Events from data published AFTER the close
    (catalog known_after_close: UCT breadth) measured on a series known AT the close (price) enter at the NEXT
    session's close: the default, and an explicit event_close is refused with the reason (no look-ahead). Anything
    else keeps the asked entry (default the event day's close)."""
    from api.services.uct_agent.study import catalog
    late = catalog.after_close_sources(list((at.meta.get("datasets") or {}).keys()))
    out_late = catalog.after_close_sources(list((s.meta.get("datasets") or {}).keys()))
    asked = a.get("entry")
    if not late or out_late:
        return asked or "event_close", None
    if asked == "event_close":
        raise OpRefused("entry_after_close", late_entry_detail(late), "refused", "rail")
    return "next_close", {"after_close": late, "entry": "next_close"}


def _forward_step(inputs: dict, a: dict, ctx: dict) -> Result:
    """The `forward` STEP: the knowability rule (entry_rule), then S2b's forward. (similar's fwd columns call _forward
    itself and keep their own entry: not changed here.)"""
    mode, rule = entry_rule(a, inputs["s"], inputs["at"])
    res = _forward(inputs, {**a, "entry": mode}, ctx)
    if rule is not None:
        res.table.meta["entry_rule"] = rule
        res.counts["entry_after_close"] = rule["after_close"]   # the node record too (a plan may show only its stats)
    return res


def baseline_on(a: dict, at) -> bool:
    """forward's baseline (EVENTS vs ALL SESSIONS): ON by default for a return measured from an EVENTS table (find,
    calendar_events, period_events, similar's sessions), so a study always says how the events compare with every
    session (R3 2026-12-05: a plan without `baseline: true` showed no comparison); `baseline: false` opts out."""
    if "baseline" in a:
        return bool(a["baseline"])
    return a.get("kind", "return") == "return" and getattr(at, "type", None) == "events"


def _forward(inputs: dict, a: dict, ctx: dict) -> Result:
    s, at = inputs["s"], inputs["at"]
    info = _today(s)
    cal = [d for d in T.calendar_through(info["today"]) if d >= info["first"]]
    idx = {d: i for i, d in enumerate(cal)}
    kind, hs = a.get("kind", "return"), a["horizons"]
    fields = _field(s)
    known = {f: _aligned(s, f, cal)[0] for f in fields}
    # AUDIT S3: the last STORED value per field (event_study's price_last), not the dataset's "today": a store that
    # stopped short of its calendar makes a window ending (or an entry falling) in that gap INCOMPLETE, never MISSING
    last = {f: max((d for d, v in known[f].items() if v is not None), default="") for f in fields}
    from api.services.uct_agent.study import display as D
    cols = [{"key": "date", "type": "date", "role": "event"},
            {"key": "entry", "type": "date", **(AFTER_EVENT if a.get("entry", "event_close") == "next_close" else {})}]
    for f in fields:
        src = next((c for c in s.columns if c["key"] == f), {"key": f})
        for h in hs:
            # LINEAGE: each measure is computed from `f` alone, so it carries `f`'s source; DISPLAY: it declares what it
            # measures (display.derived), so its label and format follow the field, never the key
            cols.append({"key": f"{f}.{_hl(h)[0]}", "type": "percent" if kind == "return" else "number",
                         "source": read_source(s, f), **D.derived(src, kind, horizon=_hl(h)[1], direction="after")})
    rows, firsts, incomplete, missing = [], [], 0, 0
    before_h = after_h = overlapping = skipped = 0
    longest = max(hs, key=_h_sessions)
    open_until = None
    for r in at.rows:
        d = r.get("date")
        entry = d if a.get("entry", "event_close") == "event_close" else (cal[idx[d] + 1] if d in idx and idx[d] + 1 < len(cal) else None)
        # why an event has no entry, counted apart (verifier 2026-12-03): before the measured series' history, after its
        # latest session (too recent), or a date with no stored session (missing)
        no_entry = None
        if entry is None or entry not in idx:
            no_entry = ("before" if isinstance(d, str) and cal and d < cal[0]
                        else "after" if isinstance(d, str) and cal and d >= cal[-1] else "missing")
        else:
            # OVERLAP (event_study's rule): an event whose entry falls inside an earlier kept event's longest window
            window_end = _exit(cal, idx, entry, longest) or cal[-1]
            if open_until is not None and entry <= open_until:
                if a.get("non_overlapping"):
                    skipped += 1
                    continue
                overlapping += 1
            if open_until is None or window_end > open_until:
                open_until = window_end
        row = {"date": d, "entry": entry}
        for f in fields:
            for hn, h in enumerate(hs):
                key = f"{f}.{_hl(h)[0]}"
                first_cell = f == fields[0] and hn == 0
                if no_entry is not None:
                    row[key] = None
                    if first_cell:
                        if no_entry == "before":
                            before_h += 1
                        elif no_entry == "after":
                            after_h += 1
                        else:
                            missing += 1
                    continue
                ex = _exit(cal, idx, entry, h)
                if ex is None or ex > last[f]:          # (an entry in the gap has its exit there too)
                    row[key] = None
                    if first_cell:
                        incomplete += 1
                    continue
                val = _measure(kind, known[f].get(entry), known[f].get(ex))
                row[key] = val
                if first_cell:
                    if val is None:
                        missing += 1
                    else:
                        firsts.append(val)
        rows.append(row)
    unit = "percent" if kind == "return" else next((c.get("unit") for c in s.columns if c["key"] == fields[0]), None)
    counts = {"n": len(firsts), "positive": sum(1 for v in firsts if v > 0), "negative": sum(1 for v in firsts if v < 0),
              "horizon": _hl(hs[0])[1], "missing": missing, "before_history": before_h, "after_history": after_h,
              "overlapping_events": overlapping}
    if a.get("non_overlapping"):
        counts["skipped_overlapping"] = skipped
    if firsts:
        counts["median"] = _fmt(statistics.median(firsts), unit, signed=True)
    if incomplete:
        counts["incomplete_note"] = f"{incomplete} too recent to measure"
    if missing:
        counts["missing_note"] = (f"{missing} have no value on the entry or the exit session (a session missing from "
                                  "the stored history)")
    base_values, base_span = {}, {}
    if baseline_on(a, at) and kind == "return":
        # EVENTS vs ALL SESSIONS (2026-12-05): every session where the events' data AND the outcome series are held
        # (event_study's span rule), inside the plan's dates, measured over each horizon LIKE FOR LIKE: entered the way
        # the step's events are (the next session's close after data published after the close; event_study's entry_of)
        infos = list((at.meta.get("datasets") or {}).values()) + list((s.meta.get("datasets") or {}).values())
        ws, we = max(i["first"] for i in infos), min(i["today"] for i in infos)
        nxt = a.get("entry", "event_close") == "next_close"
        for h in hs:
            key, vals, used = f"{fields[0]}.{_hl(h)[0]}", [], []
            for d in cal:
                if d < ws or d > we or not B.inside(d, ctx.get("bound")):   # the plan's dates: the baseline's too
                    continue
                e = (cal[idx[d] + 1] if idx[d] + 1 < len(cal) else None) if nxt else d
                ex = _exit(cal, idx, e, h) if e is not None else None
                if ex is None or ex > last[fields[0]]:
                    break
                v = _measure(kind, known[fields[0]].get(e), known[fields[0]].get(ex))
                if v is not None:
                    vals.append(v)
                    used.append(d)                  # labelled by the session it was drawn for (as event_study's)
            base_values[key] = vals
            if used:
                base_span[key] = {"from": used[0], "to": used[-1]}
        base = base_values[f"{fields[0]}.{_hl(hs[0])[0]}"]
        counts["baseline_n"] = len(base)
        if base:
            counts["baseline_median"] = _fmt(statistics.median(base), unit, signed=True)
    if len(firsts) and len(firsts) < 10:
        counts["small_sample_note"] = "a small sample: read it as a description, not a tendency"
    read = {read_source(s, f) for f in fields} - {None}
    meta = _merge_meta(s, at)
    if base_values:
        meta["baseline_values"], meta["baseline_span"] = base_values, base_span
    # #3819's field: the coverage counts, integers (the wording is the presentation's)
    meta["coverage"] = {"too_recent": incomplete + after_h, "before_history": before_h, "missing": missing,
                        "overlapping": overlapping, "skipped_overlapping": skipped}
    return Result(Table(type="table", columns=cols, rows=rows, sources=s.sources | at.sources | read, meta=meta),
                  counts=counts)


register_op(OpSpec("read", {"s": SERIES_IN}, "series", _read, _read_args, reads=reads_nothing))
register_op(OpSpec("find", {"*": (SERIES_REF1, "series")}, "events", _find, _find_args, n_inputs=(1, 4),
                   check_node=_find_node, reads=reads_nothing))
register_op(OpSpec("values_at", {"s": SERIES_IN, "at": ("events", "table")}, "table", _values_at, _gap_arg,
                   reads=reads_nothing))
register_op(OpSpec("compare", {"b": SERIES_IN}, "table", _compare, _compare_args, arg_refs=_compare_refs,
                   reads=reads_nothing))
register_op(OpSpec("forward", {"s": SERIES_IN, "at": ("events", "table")}, "table", _forward_step, _forward_args,
                   reads=reads_nothing))
