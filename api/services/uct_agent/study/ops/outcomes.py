"""Outcome operators (design §2.3, increment S3): backward, stats, event_study.

Pure and deterministic over tables the executor already holds (S2b's source operators load the series under their own
bounded timeouts). No model, no network, no store read, no vendor call. Nothing is filled or substituted: an unknown
value stays unknown and is COUNTED.

* backward: the change INTO each event over N sessions, calendar days or calendar months. The start is the session N
  sessions before the event, or the last session ON OR BEFORE the event date minus N days / months (the mirror of
  forward's "first session on or after"). A start before the series' history is counted as `before_history`, a
  start or event session with no stored value as `missing`; both are excluded from the counts, never interpolated.
* stats: n, mean, median, min, max, quantiles (linear interpolation between order statistics, the common "type 7"
  rule), stdev (sample), a hit count and rate with its 95% Wilson interval (knowledge/stats.py), the best and worst
  rows by value (ties: the LATER date is best, the EARLIER date is worst: event_study's rule), and a small-sample
  flag below SMALL_SAMPLE (event_study's 10). With `baseline: true` it adds the baseline rows an event_study step
  kept for the same columns.
* event_study: event_study's per-event study over events a `find` step produced, with its definitions (the module's
  own docstring is the reference; this is a copy, AUDIT S2b: the study layer imports nothing from event_study.py):
  entry at the event close or the next close; exit = the N-th session after entry, or the first session on or after
  entry + N calendar months (or days); return = exit / entry - 1 in percent; a window ending past the last stored
  close is INCOMPLETE and a missing exit close MISSING, both excluded and counted; an event with no entry close, or
  an entry after the price history, is excluded and counted; `non_overlapping` skips an event while the previous
  kept event's longest window is open; `last` keeps the most recent N USED events, by date only; the baseline is
  the same horizons from every session in the span where the condition is known. Its per-event rows (dates,
  entry, the condition values, and each horizon's exit date, outcome and return) are KEPT FOR THE MEMBER.

Bounds: at most MAX_IN_ROWS input rows per operator (a series' row cap), six horizons, six stats columns; every loop
is O(rows x horizons) with a binary search per calendar lookup.
D3: every output carries the union of its inputs' sources (and stats adds the sources of the columns it summarises),
so a result built from a `none` source stays `none`.
"""
from __future__ import annotations

import math
import statistics
from datetime import date, timedelta
from typing import Optional

from api.services.uct_agent.study import bounds as B
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.ops import not_taken
from api.services.uct_agent.study.ops import (AFTER_EVENT, SERIES_REF, SERIES_REF1, OpRefused, OpSpec, Result, Table,
                                              UNKNOWN_LINEAGE, after_event, reads_nothing, register_op)
from api.services.uct_agent.study.ops import series_ops as SO

MAX_IN_ROWS = 10000
MAX_STATS_COLUMNS = 6
MAX_QUANTILES = 5
DEFAULT_QUANTILES = (0.1, 0.9)
SMALL_SAMPLE = 10
MAX_LAST = 60
HIT_OPS = ("gt", "gte", "lt", "lte")
NUMERIC_TYPES = ("number", "percent", "count", "ratio")
SERIES_IN = (SERIES_REF, "series")


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _cap(t: Table) -> None:
    if len(t.rows) > MAX_IN_ROWS:
        raise OpRefused("too_many_rows", f"at most {MAX_IN_ROWS} rows per step", "refused", "limit")


def _pct(unit: Optional[str], type_: Optional[str]) -> bool:
    return unit in ("percent", "percent_change") or type_ == "percent"


def _fmt(v: Optional[float], pct: bool, *, signed: bool = False) -> Optional[str]:
    if v is None:
        return None
    return (f"{v:+.2f}" if signed else f"{v:.2f}") + ("%" if pct else "")


def _horizon_check(hs, *, units=("sessions", "days", "months")) -> Optional[str]:
    if not isinstance(hs, list) or not 1 <= len(hs) <= SO.MAX_HORIZONS or not all(SO._h_ok(h) for h in hs):
        return f"one to {SO.MAX_HORIZONS} horizons of {', '.join(units)}"
    if any(next(iter(h)) not in units for h in hs):
        return f"horizons are {', '.join(units)}"
    if len({next(iter(h.items())) for h in hs}) != len(hs):
        return "each horizon once"
    return None


def _code(h: dict) -> str:
    return SO._hl(h)[0]


def _words(h: dict) -> str:
    return SO._hl(h)[1]


def _cal(info: dict) -> list:
    return [d for d in T.calendar_through(info["today"]) if d >= info["first"]]


def _exit(cal: list, idx: dict, entry: str, h: dict) -> Optional[str]:
    """forward's exit rule (event_study's): the N-th session after entry, or the first session on or after entry + N
    calendar days / months. None when it falls past the calendar's end (the series' last session)."""
    from api.services import session_calendar as sc
    (k, v), = h.items()
    if k == "sessions":
        j = idx[entry] + v
        return cal[j] if j < len(cal) else None
    target = (date.fromisoformat(entry) + timedelta(days=v)) if k == "days" else sc.add_months(date.fromisoformat(entry), v)
    return T.first_on_or_after(cal, target.isoformat())


def _start(cal: list, idx: dict, d: str, h: dict) -> Optional[str]:
    """backward's start: the session N sessions before d, or the last session on or before d - N days / months.
    None when that is before the calendar's first session (the series' history)."""
    from api.services import session_calendar as sc
    (k, v), = h.items()
    if k == "sessions":
        j = idx[d] - v
        return cal[j] if j >= 0 else None
    target = (date.fromisoformat(d) - timedelta(days=v)) if k == "days" else sc.add_months(date.fromisoformat(d), -v)
    return T.on_or_before(cal, target.isoformat())


def _measure(kind: str, p0, p1) -> Optional[float]:
    if p0 is None or p1 is None:
        return None
    if kind == "return":
        return None if p0 <= 0 else (p1 / p0 - 1.0) * 100.0
    return p1 - p0


# ── backward ───────────────────────────────────────────────────────────────────────────────────────────────────

def _backward_args(a: dict) -> Optional[str]:
    if not set(a) <= {"horizons", "kind"}:
        return not_taken(a, {"horizons", "kind"}, "backward takes horizons and kind")
    why = _horizon_check(a.get("horizons"))
    if why:
        return why
    return None if a.get("kind", "return") in ("return", "change") else "kind is return or change"


def _backward(inputs: dict, a: dict, ctx: dict) -> Result:
    s, at = inputs["s"], inputs["at"]
    _cap(s)
    _cap(at)
    info = SO._today(s)
    cal = _cal(info)
    idx = {d: i for i, d in enumerate(cal)}
    kind, hs = a.get("kind", "return"), a["horizons"]
    fields = SO._field(s)
    known = {f: SO._aligned(s, f, cal)[0] for f in fields}
    from api.services.uct_agent.study import display as D
    cols = [{"key": "date", "type": "date", "role": "event"}]
    for f in fields:
        src = next((c for c in s.columns if c["key"] == f), {})
        for h in hs:
            cols.append({"key": f"{f}.back_{_code(h)}", "type": "percent" if kind == "return" else "number",
                         **({"source": src["source"]} if src.get("source") else {}),
                         **D.derived({"key": f, **src}, kind, horizon=_words(h), direction="before")})
    rows, firsts = [], []
    before = missing = after = 0
    # KNOWABILITY (K1 / K3, 2026-12-05): at events known at the close, a series published after the close is measured up
    # to the session BEFORE each event, the last one published by the event's close (series_ops.read_before_close)
    late = SO.read_before_close(s, at)
    dates = [r.get("date") for r in at.rows if isinstance(r.get("date"), str)]
    full = list(T.calendar_through(max([info["today"]] + dates))) if late else []
    for r in at.rows:
        d = r.get("date")
        row = {"date": d}
        e = (SO.read_day(full, d) or "") if late and isinstance(d, str) else d
        for fi, f in enumerate(fields):
            for hn, h in enumerate(hs):
                key, first_cell = f"{f}.back_{_code(h)}", fi == 0 and hn == 0
                row[key] = None
                if not isinstance(e, str) or e > info["today"]:
                    after += first_cell
                    continue
                early = late and (not e or (bool(cal) and e < cal[0]))   # the read day is before this series' history
                if e not in idx and not early:
                    missing += first_cell
                    continue
                st = None if early else _start(cal, idx, e, h)
                if st is None:
                    before += first_cell
                    continue
                val = _measure(kind, known[f].get(st), known[f].get(e))
                row[key] = val
                if first_cell:
                    if val is None:
                        missing += 1
                    else:
                        firsts.append(val)
        rows.append(row)
    pct = kind == "return" or _pct(next((c.get("unit") for c in s.columns if c["key"] == fields[0]), None), None)
    counts = {"n": len(firsts), "positive": sum(1 for v in firsts if v > 0),
              "negative": sum(1 for v in firsts if v < 0), "horizon": _words(hs[0])}
    if firsts:
        counts["median"] = _fmt(statistics.median(firsts), pct, signed=True)
    notes = []
    if before:
        counts["before_history_note"] = f"{before} start before this series' history, so no change is measured for them"
        notes.append(counts["before_history_note"])
    if missing:
        counts["missing_note"] = (f"{missing} have no value on the start or the event session (a session missing "
                                  "from the stored history)")
        notes.append(counts["missing_note"])
    if after:
        counts["after_note"] = f"{after} are after this series' latest session ({info['today']})"
        notes.append(counts["after_note"])
    if firsts and len(firsts) < SMALL_SAMPLE:
        counts["small_sample_note"] = "a small sample: read it as a description, not a tendency"
    if late:
        counts["read_before_close"] = late            # the answer states it (present: the session line)
    return Result(Table(type="table", columns=cols, rows=rows, sources=s.sources | at.sources,
                        meta=SO._merge_meta(s, at)), counts=counts, notes=notes)


# ── stats ──────────────────────────────────────────────────────────────────────────────────────────────────────

#: stats.split's two groups (the `group` column), in order
SPLIT_GROUPS = ("condition met", "condition not met")


def _split_columns(a: dict) -> tuple:
    from api.services.uct_agent.study import where as W
    return W.columns_of(a.get("split")) if isinstance(a, dict) else ()


def _of(a: dict) -> list:
    of = a.get("of")
    return [of] if isinstance(of, str) else list(of) if isinstance(of, list) else []


def _stats_args(a: dict) -> Optional[str]:
    if not set(a) <= {"of", "quantiles", "hit", "baseline", "split"}:
        return not_taken(a, {"of", "quantiles", "hit", "baseline", "split"}, "stats takes of, quantiles, hit, baseline and split")
    if "split" in a:
        from api.services.uct_agent.study import where as W
        why = W.check(a["split"])
        if why:
            return f"split: {why}"
    of = _of(a)
    if not of or len(of) > MAX_STATS_COLUMNS or not all(isinstance(k, str) and k for k in of) or len(set(of)) != len(of):
        return f"of names one to {MAX_STATS_COLUMNS} columns"
    qs = a.get("quantiles", list(DEFAULT_QUANTILES))
    if not isinstance(qs, list) or len(qs) > MAX_QUANTILES or not all(_num(q) and 0 < q < 1 for q in qs) \
            or len(set(qs)) != len(qs) or any(round(q, 2) != q for q in qs):
        return f"quantiles are up to {MAX_QUANTILES} distinct fractions between 0 and 1, to two places"
    hit = a.get("hit", {"op": "gt", "v": 0})
    if not isinstance(hit, dict) or set(hit) != {"op", "v"} or hit["op"] not in HIT_OPS or not _num(hit["v"]):
        return "hit is {op: gt|gte|lt|lte, v: number}"
    return None if isinstance(a.get("baseline", False), bool) else "baseline is true or false"


def quantile(sorted_vals: list, q: float) -> Optional[float]:
    """Linear interpolation between order statistics (h = (n - 1) q). None for an empty list."""
    n = len(sorted_vals)
    if n == 0:
        return None
    h = (n - 1) * q
    lo = math.floor(h)
    hi = min(lo + 1, n - 1)
    return sorted_vals[lo] + (h - lo) * (sorted_vals[hi] - sorted_vals[lo])


def _hits(op: str, thr: float, v: float) -> bool:
    from api.services.uct_agent.study.conditions import _q
    v, thr = _q(v), _q(thr)
    return {"gt": v > thr, "gte": v >= thr, "lt": v < thr, "lte": v <= thr}[op]


def summarize(pairs: list, qs: list, hit: dict) -> dict:
    """pairs: [(date or None, value)] with every value finite. The one stats definition (events and baseline)."""
    from api.services.uct_agent.knowledge.stats import wilson
    vals = sorted(v for _d, v in pairs)
    n = len(vals)
    out = {"n": n, "mean": None, "median": None, "min": None, "max": None, "stdev": None, "hit": 0, "hit_rate": None,
           "hit_low": None, "hit_high": None, "best_date": None, "worst_date": None, "small_sample": n < SMALL_SAMPLE}
    for q in qs:
        out[f"q{int(round(q * 100)):02d}"] = None
    if not n:
        return out
    hits = sum(1 for v in vals if _hits(hit["op"], hit["v"], v))
    ci = wilson(hits, n)
    out.update(mean=math.fsum(vals) / n, median=statistics.median(vals), min=vals[0], max=vals[-1],
               stdev=statistics.stdev(vals) if n > 1 else None, hit=hits, hit_rate=round(hits / n * 100.0, 1),
               hit_low=ci[0] if ci else None, hit_high=ci[1] if ci else None)
    dated = [(v, d) for d, v in pairs if isinstance(d, str)]
    if dated:
        out["best_date"] = max(dated)[1]
        out["worst_date"] = min(dated)[1]
    for q in qs:
        out[f"q{int(round(q * 100)):02d}"] = quantile(vals, q)
    return out


#: the member's sentence for a split by a value measured after the event: the SAME words at run time (_stats) and before
#: anything runs (plan.validate, SO-1 2026-12-06)
SPLIT_AFTER_EVENT = ("a split can only use what was known on each event's own session; this condition uses a value "
                     "measured after the event (an outcome), so the groups would look ahead")


def _stats(inputs: dict, a: dict, ctx: dict) -> Result:
    t = inputs["t"]
    _cap(t)
    of, qs = _of(a), sorted(a.get("quantiles", list(DEFAULT_QUANTILES)))
    hit = a.get("hit", {"op": "gt", "v": 0})
    srcs = set(t.sources)
    for k in of:
        c = t.column(k)
        if c is None:
            # R3 (live "first 5 trading sessions"): name the columns the table HAS, so the refusal says what to use
            # (a calendar window rule's outcome is close.window, never close.<N>s)
            nums = [col["key"] for col in t.columns if col.get("type") in NUMERIC_TYPES][:8]
            raise OpRefused("unknown_column", f"the table has no column {str(k)[:40]!r}"
                            + (f"; its number columns: {', '.join(nums)}" if nums else ""), "refused", "rail")
        if c.get("type") not in NUMERIC_TYPES:
            raise OpRefused("not_numeric", f"{k!r} is not a number column", "refused", "rail")
        if c.get("source"):
            srcs.add(tuple(c["source"]))
    base = (t.meta.get("baseline_values") or {}) if a.get("baseline") else {}
    has_date = t.column("date") is not None
    # SPLIT (multi-dataset research): each row grouped by a condition over ANOTHER column (e.g. a regime read from a
    # second dataset at each event by values_at + join); an unknown condition is in neither group, and counted
    split = a.get("split")
    split_truth: dict = {}
    if split is not None:
        from api.services.uct_agent.study import where as W
        for k in W.columns_of(split):
            c = t.column(k)
            if c is None:
                raise OpRefused("unknown_column", f"the table has no column {k!r}", "refused", "rail")
            # ⛔ TIMING (AUDIT-2 NO-GO 2026-12-04): the groups are the condition AS IT STOOD ON EACH EVENT'S SESSION
            # (present.ALIGN_SPLIT), so a column measured after the event (an outcome) is never a split: a look-ahead
            if after_event(c):
                raise OpRefused("split_after_event", SPLIT_AFTER_EVENT, "refused", "rail")
            srcs.add(tuple(c["source"]) if c.get("source") else UNKNOWN_LINEAGE)
        split_truth = {id(r): W.evaluate(split, r) for r in t.rows}
    rows, unknown = [], {}
    for k in of:
        pairs = [(r.get("date") if has_date else None, r[k]) for r in t.rows if _num(r.get(k))]
        unknown[k] = len(t.rows) - len(pairs)
        rows.append({"column": k, "group": "events" if base else "all", **summarize(pairs, qs, hit),
                     "unknown": unknown[k]})
        if a.get("baseline") and k in base:
            rows.append({"column": k, "group": "baseline", **summarize([(None, v) for v in base[k]], qs, hit),
                         "unknown": None})
        if split is not None:
            for g, truth in ((SPLIT_GROUPS[0], True), (SPLIT_GROUPS[1], False)):
                part = [r for r in t.rows if split_truth[id(r)] is truth]
                gp = [(r.get("date") if has_date else None, r[k]) for r in part if _num(r.get(k))]
                rows.append({"column": k, "group": g, **summarize(gp, qs, hit), "unknown": len(part) - len(gp)})
    qcols = [{"key": f"q{int(round(q * 100)):02d}", "type": "number"} for q in qs]
    cols = ([{"key": "column", "type": "text"}, {"key": "group", "type": "text"}, {"key": "n", "type": "count"},
             {"key": "mean", "type": "number"}, {"key": "median", "type": "number"}, {"key": "min", "type": "number"},
             {"key": "max", "type": "number"}] + qcols +
            [{"key": "stdev", "type": "number"}, {"key": "hit", "type": "count"}, {"key": "hit_rate", "type": "percent"},
             {"key": "hit_low", "type": "percent"}, {"key": "hit_high", "type": "percent"},
             {"key": "best_date", "type": "date"}, {"key": "worst_date", "type": "date"},
             {"key": "small_sample", "type": "bool"}, {"key": "unknown", "type": "count"}])
    # D3: each figure carries the source of the column it summarises (one stated source, or none: default-deny)
    of_srcs = {tuple(t.column(k)["source"]) if t.column(k).get("source") else None for k in of}
    if len(of_srcs) == 1 and None not in of_srcs:
        stamp = {"source": next(iter(of_srcs))}
        cols = [{**c, **stamp} for c in cols]
    first = rows[0]
    c0 = t.column(of[0])
    pct = _pct(c0.get("unit"), c0.get("type"))
    words = {"gt": "above", "gte": "at or above", "lt": "below", "lte": "at or below"}[hit["op"]]
    from api.services.uct_agent.study import display as D
    counts = {"of": of[0], "of_label": D.label(c0), "n": first["n"], "hit": first["hit"],
              "hit_words": f"{words} {hit['v']:g}", "unknown": unknown[of[0]]}
    if first["n"]:
        kind = D.fmt_kind(c0)                                      # display: the summarised column's own format
        counts.update(median=D.fmt(first["median"], kind, signed=True), mean=D.fmt(first["mean"], kind, signed=True),
                      min=D.fmt(first["min"], kind, signed=True), max=D.fmt(first["max"], kind, signed=True))
        if first["hit_low"] is not None:
            counts["hit_ci"] = f"95% interval {first['hit_low']:.1f}% to {first['hit_high']:.1f}%"
    if unknown[of[0]]:
        counts["unknown_note"] = f"{unknown[of[0]]} row(s) have no value for {D.label(c0)} and are left out of the figures"
    if first["n"] and first["small_sample"]:
        counts["small_sample_note"] = f"fewer than {SMALL_SAMPLE} values: read it as a description, not a tendency"
    if a.get("baseline"):
        if of[0] in base:
            b = next(r for r in rows if r["column"] == of[0] and r["group"] == "baseline")
            if b["n"]:
                counts["baseline_median"] = D.fmt(b["median"], D.fmt_kind(c0), signed=True)
                counts["baseline_hit_rate"] = f"{b['hit_rate']:.1f}%"
        else:
            counts["baseline_note"] = "this table carries no baseline (only an event_study step keeps one)"
    if split is not None:
        for g, name in zip(SPLIT_GROUPS, ("split_met", "split_not_met")):
            r = next(x for x in rows if x["column"] == of[0] and x["group"] == g)
            counts[f"{name}_n"] = r["n"]
            if r["n"]:
                counts[f"{name}_median"] = D.fmt(r["median"], D.fmt_kind(c0), signed=True)
        counts["split_unknown"] = sum(1 for v in split_truth.values() if v is None)
        if counts["split_unknown"]:
            counts["split_unknown_note"] = (f"{counts['split_unknown']} row(s) have no value for the split condition and "
                                            "are in neither group")
    notes = [counts[k] for k in ("unknown_note", "baseline_note", "split_unknown_note") if k in counts]
    meta = {k: v for k, v in t.meta.items() if k != "baseline_values"}
    meta["of_columns"] = {k: dict(t.column(k)) for k in of}         # display: each row's measure, label and format
    return Result(Table(type="table", columns=cols, rows=rows, sources=frozenset(srcs), meta=meta), counts=counts,
                  notes=notes)


# ── event_study ────────────────────────────────────────────────────────────────────────────────────────────────

def _es_args(a: dict) -> Optional[str]:
    if not set(a) <= {"horizons", "entry", "non_overlapping", "baseline", "last"}:
        return not_taken(a, {"horizons", "entry", "non_overlapping", "baseline", "last"}, "event_study takes horizons, entry, non_overlapping, baseline and last")
    why = _horizon_check(a.get("horizons"))
    if why:
        return why
    if a.get("entry", "event_close") not in ("event_close", "next_close"):
        return "entry is event_close or next_close"
    for k in ("non_overlapping", "baseline"):
        if not isinstance(a.get(k, False), bool):
            return f"{k} is true or false"
    last = a.get("last")
    if last is not None and (not isinstance(last, int) or isinstance(last, bool) or not 1 <= last <= MAX_LAST):
        return f"last is 1 to {MAX_LAST}"
    return None


def _span_years(h: dict) -> float:
    (k, v), = h.items()
    return v / 252.0 if k == "sessions" else v / 12.0 if k == "months" else v / 365.25


def _event_study(inputs: dict, a: dict, ctx: dict) -> Result:
    s, at = inputs["s"], inputs["at"]
    mode, rule = SO.entry_rule(a, s, at)              # KNOWABILITY: data published after the close enters next close
    a = {**a, "entry": mode}
    _cap(s)
    _cap(at)
    fields = SO._field(s)
    if len(fields) != 1:
        raise OpRefused("one_outcome", "an event study measures one price series", "refused", "rail")
    f = fields[0]
    info = SO._today(s)
    cal = _cal(info)
    idx = {d: i for i, d in enumerate(cal)}
    price = SO._aligned(s, f, cal)[0]
    # the last STORED close (event_study's price_last), not the dataset's "today": a store that stops short of its
    # calendar (stale) makes a window ending in that gap INCOMPLETE, never MISSING (AUDIT S3)
    p_last = max((d for d, v in price.items() if v is not None), default=cal[0] if cal else info["today"])
    hs, entry_mode = a["horizons"], a.get("entry", "event_close")

    def entry_of(d: str) -> Optional[str]:
        if d not in idx:
            return None
        if entry_mode == "event_close":
            return d
        j = idx[d] + 1
        return cal[j] if j < len(cal) else None

    def outcome(e: str, h: dict) -> tuple:
        ex = _exit(cal, idx, e, h)
        if ex is None or ex > p_last:
            return "incomplete", None, None
        p1 = price.get(ex)
        if p1 is None:
            return "missing", ex, None
        return "ok", ex, _measure("return", price[e], p1)

    longest = max(hs, key=_span_years)
    excluded = {"no_entry_price": 0, "entry_after_price_history": 0, "skipped_overlapping": 0, "before_history": 0}
    used, overlapping, open_until = [], 0, None
    for r in at.rows:
        d = r.get("date")
        if not isinstance(d, str):
            continue
        if cal and d < cal[0]:                        # before the price history (2026-12-03: counted apart)
            excluded["before_history"] += 1
            continue
        if d <= p_last and d not in idx:              # a day with no stored session
            excluded["no_entry_price"] += 1
            continue
        e = entry_of(d) if d <= p_last else None
        if e is None or e > p_last:
            excluded["entry_after_price_history"] += 1
            continue
        if price.get(e) is None or price[e] <= 0:
            excluded["no_entry_price"] += 1
            continue
        window_end = _exit(cal, idx, e, longest) or cal[-1]
        if open_until is not None and e <= open_until:
            if a.get("non_overlapping"):
                excluded["skipped_overlapping"] += 1
                continue
            overlapping += 1
        used.append((r, e))
        if open_until is None or window_end > open_until:
            open_until = window_end
    trimmed = 0
    if a.get("last") and len(used) > a["last"]:
        trimmed = len(used) - a["last"]
        used = used[-a["last"]:]

    carried = [c for c in at.columns if c["key"] not in ("date",)]
    psrc = next((c.get("source") for c in s.columns if c["key"] == f), None)
    from api.services.uct_agent.study import display as D
    pcol = next((c for c in s.columns if c["key"] == f), {"key": f})
    late = AFTER_EVENT if entry_mode == "next_close" else {}      # TIMING: a next-close entry is the session after
    cols = [{"key": "date", "type": "date", "role": "event"},
            {"key": "entry", "type": "date", **({"source": psrc} if psrc else {}), **late},
            {"key": "entry_close", "type": "number", **({"source": psrc} if psrc else {}), **late}]
    cols += [{**c, "key": c["key"] if c["key"] not in ("entry", "entry_close") else f"at.{c['key']}"} for c in carried]
    for h in hs:
        ps = {"source": psrc} if psrc else {}
        cols += [{"key": f"exit.{_code(h)}", "type": "date", "role": "exit", "horizon": _words(h), **ps},
                 {"key": f"outcome.{_code(h)}", "type": "text", "role": "status", "horizon": _words(h), **ps},
                 {"key": f"ret.{_code(h)}", "type": "percent", "unit": "percent", **ps,
                  **D.derived(pcol, "return", horizon=_words(h), direction="after")}]
    rows = []
    per_h = [{"inc": 0, "miss": 0, "pairs": []} for _ in hs]
    for r, e in used:
        row = {"date": r["date"], "entry": e, "entry_close": price[e]}
        for c in carried:
            row[c["key"] if c["key"] not in ("entry", "entry_close") else f"at.{c['key']}"] = r.get(c["key"])
        for k, h in enumerate(hs):
            oc, ex, ret = outcome(e, h)
            row[f"exit.{_code(h)}"], row[f"outcome.{_code(h)}"], row[f"ret.{_code(h)}"] = ex, oc, ret
            if oc == "ok":
                per_h[k]["pairs"].append((r["date"], ret))
            elif oc == "incomplete":
                per_h[k]["inc"] += 1
            else:
                per_h[k]["miss"] += 1
        rows.append(row)

    baseline_values: dict = {}
    baseline_span: dict = {}
    if a.get("baseline", True):
        infos = list((at.meta.get("datasets") or {}).values()) + [info]
        ws = max(i["first"] for i in infos)
        we = min(i["today"] for i in infos)
        span = [d for d in cal if ws <= d <= we]
        span = [d for d in span if B.inside(d, ctx.get("bound"))]                      # the plan's dates too
        for h in hs:
            vals, b_used = [], []
            for d in span:
                e = entry_of(d)
                if e is None or e > p_last or price.get(e) is None or price[e] <= 0:
                    continue
                oc, _ex, ret = outcome(e, h)
                if oc == "ok":
                    vals.append(ret)
                    b_used.append(d)
            baseline_values[f"ret.{_code(h)}"] = vals
            if b_used:                  # EVENTS vs ALL SESSIONS (2026-12-05): the sessions the baseline was drawn from
                baseline_span[f"ret.{_code(h)}"] = {"from": b_used[0], "to": b_used[-1]}

    h0 = per_h[0]
    s0 = summarize(h0["pairs"], [], {"op": "gt", "v": 0})
    counts = {"events_detected": len(at.rows), "events_used": len(used), **excluded, "overlapping_events": overlapping,
              "horizon": _words(hs[0]), "n": s0["n"], "positive": s0["hit"],
              "entry_words": "the event day's close" if entry_mode == "event_close" else "the next session's close"}
    if s0["n"]:
        counts.update(median=_fmt(s0["median"], True, signed=True), mean=_fmt(s0["mean"], True, signed=True))
        if s0["hit_low"] is not None:
            counts["hit_ci"] = f"95% interval {s0['hit_low']:.1f}% to {s0['hit_high']:.1f}%"
    base0 = baseline_values.get(f"ret.{_code(hs[0])}")
    if base0:
        b = summarize([(None, v) for v in base0], [], {"op": "gt", "v": 0})
        counts.update(baseline_median=_fmt(b["median"], True, signed=True),
                      baseline_positive_rate=f"{b['hit_rate']:.1f}%", baseline_n=b["n"])
    notes = []
    if h0["inc"]:
        counts["incomplete_note"] = f"{h0['inc']} too recent to measure over {_words(hs[0])}"
    if h0["miss"]:
        counts["missing_note"] = f"{h0['miss']} have no stored close on the exit session"
    ex_n = excluded["no_entry_price"] + excluded["entry_after_price_history"] + excluded["before_history"]
    if ex_n:
        counts["excluded_note"] = f"{ex_n} qualifying day(s) have no entry close in the stored price history and are left out"
    if excluded["skipped_overlapping"]:
        counts["overlap_note"] = (f"{excluded['skipped_overlapping']} were skipped because an earlier event's longest "
                                  "window was still open")
    elif overlapping:
        counts["overlap_note"] = (f"{overlapping} began while an earlier event's longest window was still open, so "
                                  "their outcomes overlap and are not independent")
    if trimmed:
        counts["last_note"] = f"only the most recent {a['last']} are studied ({trimmed} earlier left out)"
    if any(len(p["pairs"]) < SMALL_SAMPLE for p in per_h):
        counts["small_sample_note"] = f"fewer than {SMALL_SAMPLE} completed outcomes for at least one window"
    for k in ("incomplete_note", "missing_note", "excluded_note", "overlap_note", "last_note", "small_sample_note"):
        if k in counts:
            notes.append(counts[k])
    meta = SO._merge_meta(s, at)
    if rule is not None:
        meta["entry_rule"] = rule
        counts["entry_after_close"] = rule["after_close"]      # the node record too (a plan may show only its stats)
    meta["baseline_values"] = baseline_values
    meta["baseline_span"] = baseline_span
    # #3819's field: the coverage counts of the first horizon, integers (the wording is the presentation's)
    meta["coverage"] = {"too_recent": h0["inc"] + excluded["entry_after_price_history"],
                        "before_history": excluded["before_history"],
                        "missing": h0["miss"] + excluded["no_entry_price"], "overlapping": overlapping,
                        "skipped_overlapping": excluded["skipped_overlapping"]}
    meta["horizons"] = [{"key": f"ret.{_code(h)}", "label": _words(h), "incomplete": p["inc"], "missing": p["miss"]}
                        for h, p in zip(hs, per_h)]
    return Result(Table(type="events", columns=cols, rows=rows, ordered=True, sources=s.sources | at.sources,
                        meta=meta), counts=counts, notes=notes)


register_op(OpSpec("backward", {"s": SERIES_IN, "at": ("events", "table")}, "table", _backward, _backward_args,
                   reads=reads_nothing))
register_op(OpSpec("stats", {"t": ("table", "events", "series")}, "table", _stats, _stats_args,
                   columns_used=lambda a: tuple(_of(a)) + _split_columns(a), reads=reads_nothing, bound_inputs=("t",)))
register_op(OpSpec("event_study", {"s": (SERIES_REF1, "series"), "at": ("events",)}, "events", _event_study,
                   _es_args, reads=reads_nothing))
