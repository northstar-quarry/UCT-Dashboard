"""Period operators (company results by fiscal period): `read_periods` (a source operator) and `period_change`.

read_periods  {}  ->  table     args {ds, symbols: [≤4], fields: [≤8, one source], last: N}
    One row per (symbol, period end), the newest N periods per company, oldest first. Held-only and bounded
    (study/periods.py). Columns: symbol, period_end, then fiscal_period (statements: from the company's own fiscal
    year end) or filed / restated (SEC filings), then the fields with their unit and SOURCE (D3 taint).
    Follows S2b's source-operator conventions: per-dataset "today" (the newest period end held) in
    meta.datasets, freshness label, value-free notes, nothing substituted, one load per (dataset, symbol, source).
period_change  table -> table   args {fields: [≤6], basis: yoy | qoq | [both], as: auto | growth | change, last: N}
    Generic over any numeric column. The prior period is found BY PERIOD-END DISTANCE within the same company, never
    by row position: qoq = an end 75-125 days earlier, yoy = 350-380 days (fundamentals_pit.quarters' own quarter
    and year lengths, which allow 52/53-week years). So a missing quarter yields no change (counted), never the
    wrong comparison, and fiscal years that end in any month line up.
      auto: a percent column (a margin, a growth rate) -> the change in percentage points; an amount -> growth %.
      growth: (now - prior) / prior × 100, BLANK when the prior is zero or negative (the PIT catalogue's rule), counted.
      change: now - prior, in the column's unit.
    Summary statistics over its output use S3's `stats` operator (not duplicated here).
    With SEC input (a `filed` column) it adds `known_on`: the LATER filing day of the row and every prior period a
    change on that row compared with (a prior restated after the row was filed is only known then); unknown when any
    of those filing days is.
period_events  table -> events  args {when: <where.py condition>, turned: bool}
    Multi-dataset research (JAN1 12-14): company periods placed in time POINT IN TIME, as events another dataset's
    `forward` / `values_at` / `backward` can measure. See `_period_events` for the alignment rules.
"""
from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Optional

from api.services.uct_agent.study import bounds as B
from api.services.uct_agent.study import where as W
from api.services.uct_agent.study.ops import not_taken
from api.services.uct_agent.study.ops import (OpRefused, OpSpec, Result, Table, one_source, read_source, reads_nothing,
                                              register_op)

MAX_SYMBOLS = 4
MAX_FIELDS = 8
MAX_CHANGE_FIELDS = 6
BASES = ("yoy", "qoq")
AS = ("auto", "growth", "change")
BASIS_WORDS = {"yoy": "year over year (against the same fiscal period a year earlier)",
               "qoq": "quarter over quarter (against the fiscal quarter before)"}
#: periods read before the plan's dates as comparison bases (a year back, and one more for a 53-week year)
WARMUP_PERIODS = {"quarterly": 5, "annual": 2}
PERIOD_WORDS = {"quarterly": "fiscal quarters", "annual": "fiscal years"}


def _windows() -> dict:
    from api.services.fundamentals_pit import quarters as Q
    return {"qoq": Q.QUARTER_DAYS, "yoy": Q.YEAR_DAYS}


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _list(v) -> list:
    return [v] if isinstance(v, str) else list(v) if isinstance(v, list) else []


# ── read_periods ───────────────────────────────────────────────────────────────────────────────────────────────

def _spec(ds):
    from api.services.uct_agent.study import catalog
    s = catalog.resolve(ds)
    return s if s is not None and "read_periods" in s.ops else None


def _read_args(a: dict) -> Optional[str]:
    from api.services.market_intel import price_reads
    from api.services.uct_agent.study import catalog, periods as PR
    if not set(a) <= {"ds", "symbols", "fields", "last"} or not {"ds", "symbols", "fields"} <= set(a):
        return not_taken(a, {"ds", "symbols", "fields", "last"}, "read_periods takes ds, symbols, fields and last")
    why = catalog.dataset_refusal(a["ds"], gates=False)   # THE access check (the list), before any field is named
    if why and why != "unknown dataset":
        return why
    spec = _spec(a["ds"])
    if spec is None:
        return "unknown period dataset"
    if not catalog.available(spec):
        return f"{spec.member_source_name} isn't available for studies right now"
    syms = a["symbols"]
    if not isinstance(syms, list) or not 1 <= len(syms) <= MAX_SYMBOLS or len(set(map(str, syms))) != len(syms):
        return f"symbols is a list of one to {MAX_SYMBOLS} tickers"
    if not all(isinstance(s, str) and price_reads.normalize_symbol(s) for s in syms):
        return "that isn't a valid ticker symbol"
    fs = a["fields"]
    if not isinstance(fs, list) or not 1 <= len(fs) <= MAX_FIELDS or not all(isinstance(f, str) for f in fs) \
            or len(set(fs)) != len(fs):
        return f"fields is a list of one to {MAX_FIELDS} field keys"
    by_key = {f.key: f for f in spec.fields()}
    for f in fs:
        fd = by_key.get(f)
        if fd is None:
            return f"{spec.id} has no field {f!r}"
        if not catalog.displayable(fd.source or spec.source):
            return f"{fd.label} can't be shown to members"
    if PR.source_of(fs) is None:
        return "read SEC-filing fields and financial-statement fields in separate steps"
    n = a.get("last", 8)
    cap = (spec.limits or {}).get("max_last", 1)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= cap:
        return f"last is 1 to {cap} periods"
    return None


def _read_loads(node: dict) -> frozenset:
    from api.services.uct_agent.study import periods as PR
    a = node.get("args") or {}
    src = PR.source_of(list(a.get("fields") or [])) or "mixed"
    return frozenset(("periods", a.get("ds"), str(s).upper(), src) for s in a.get("symbols") or [])


def _read_periods(inputs: dict, a: dict, ctx: dict) -> Result:
    from api.services.market_intel import price_reads
    from api.services.uct_agent.study import catalog, periods as PR
    spec = catalog.resolve(a["ds"])
    if spec is None:                                 # never loads a dataset the access check refuses
        raise OpRefused("dataset_unavailable", catalog.dataset_refusal(a["ds"]) or "unknown dataset",
                        "refused", "policy")
    by_key = {f.key: f for f in spec.fields()}
    fields, n = list(a["fields"]), a.get("last", 8)
    recs, failed = {}, []
    for raw in a["symbols"]:
        sym = price_reads.normalize_symbol(raw)
        rec, err = PR.load(a["ds"], sym, fields)
        if err:
            failed.append((sym, err))
        else:
            recs[sym] = rec
    if not recs:
        code, detail = failed[0][1]["code"], failed[0][1]["detail"]
        raise OpRefused(code, detail, "unsupported", "data-unavailable")
    src_word = PR.source_of(fields)
    period_type = PR.F.PERIOD_TYPE[a["ds"]]
    cols = [{"key": "symbol", "type": "text"}, {"key": "period_end", "type": "date"}]
    cols += ([{"key": "filed", "type": "date"}, {"key": "restated", "type": "bool"}] if src_word == PR.SEC_WORD
             else [{"key": "fiscal_period", "type": "text"}])
    served = {}
    for sym, rec in recs.items():
        served[sym] = rec["served"]
    # LINEAGE: the period columns (period end, fiscal period, filed, restated) come from the same served records as the
    # figures, so they carry the same source: the one served source, or UNKNOWN_LINEAGE when the symbols' served sources
    # disagree (a mix is never stated as any one of them, nor as the declared source; table `sources` hold every one)
    per_src = one_source(served.values())
    for c in cols[1:]:
        c["source"] = per_src
    for f in fields:
        fd = by_key[f]
        cols.append({"key": f, "type": fd.type, "unit": fd.unit, "source": per_src})
    rows, notes, cut, warmup = [], [], [], []
    missing: dict = {}
    bound = ctx.get("bound")

    def as_row(sym, r):
        row = {"symbol": sym, "period_end": r["period_end"]}
        if src_word == PR.SEC_WORD:
            row.update(filed=r.get("filed"), restated=bool(r.get("restated")))
        else:
            row["fiscal_period"] = r.get("fiscal_period")
        row.update({f: r["values"].get(f) for f in fields})
        return row
    for sym in recs:
        rec = recs[sym]
        # the plan's dates (study/bounds.py): only periods ENDING inside them are reported, the newest `last` of those;
        # the periods just before them are kept apart as WARM-UP (period_change's year-over-year bases), never shown
        held = [r for r in rec["rows"] if B.inside(r["period_end"], bound)]
        if bound and bound.get("from"):
            early = [r for r in rec["rows"] if r["period_end"] < bound["from"]]
            warmup += [as_row(sym, r) for r in early[-WARMUP_PERIODS[period_type]:]]
        if len(held) > n:
            cut.append(sym)
        rows += [as_row(sym, r) for r in held[-n:]]
        for f in rec["missing"]:
            missing.setdefault(f, []).append(sym)
        notes += [x for x in rec["notes"] if x not in notes]
    for sym, err in failed:
        notes.append(f"{sym}: {err['detail']}")
    for f, syms in missing.items():
        notes.append(f"{by_key[f].label} is not carried for {', '.join(syms)} (never 0)")
    if cut:
        notes.append(f"older periods are held for {', '.join(cut)}; the newest {n} are read")
    if not rows:
        raise OpRefused("no_periods_in_dates", "no periods held for these companies end inside the dates asked",
                        "unsupported", "data-unavailable")
    infos = {s: recs[s]["info"] for s in recs}
    first = min(i["first"] for i in infos.values())
    newest = min(i["today"] for i in infos.values())       # the most conservative "today"
    info = {**next(iter(infos.values())), "today": newest, "first": first,
            "stale": any(i["stale"] for i in infos.values()),
            "filed": max((i["filed"] for i in infos.values() if i.get("filed")), default=None)}
    member_source = info["member_source"]
    shown = [r["period_end"] for r in rows]
    counts = {"symbols": ", ".join(recs), "periods": max(sum(1 for r in rows if r["symbol"] == s) for s in recs),
              "period_words": PERIOD_WORDS[period_type], "first_period": min(shown), "last_period": max(shown),
              "source_words": member_source}
    if src_word == PR.SEC_WORD and info["filed"]:
        counts["filed_words"] = f"the newest figure here was filed on {info['filed']}"
    else:
        counts["filed_words"] = "dates are period ends; the source gives no filing dates"
    restated = sum(1 for r in rows if r.get("restated"))
    if restated:
        counts["restated_note"] = f"{restated} period(s) were restated by a later filing; the latest figures are used"
    if failed:
        counts["missing_note"] = "not read: " + "; ".join(f"{s} ({e['code']})" for s, e in failed)
    if info["stale"]:
        counts["stale_note"] = f"the newest period held ends {newest}, more than two quarters ago"
    meta = {"datasets": {f"{a['ds']}:{src_word}": info}, "member_sources": [member_source], "notes": notes,
            "as_of": None, "ds": a["ds"], "period_type": period_type, "warmup_rows": warmup}
    t = Table(type="table", columns=cols, rows=rows, ordered=False, sources=frozenset(served.values()), meta=meta)
    return Result(t, counts=counts, notes=[])


# ── period_change ──────────────────────────────────────────────────────────────────────────────────────────────

def _change_args(a: dict) -> Optional[str]:
    if not set(a) <= {"fields", "basis", "as", "last"} or "fields" not in a:
        return not_taken(a, {"fields", "basis", "as", "last"}, "period_change takes fields, basis, as and last")
    fs = _list(a["fields"])
    if not 1 <= len(fs) <= MAX_CHANGE_FIELDS or not all(isinstance(f, str) and f for f in fs) or len(set(fs)) != len(fs):
        return f"fields names one to {MAX_CHANGE_FIELDS} columns"
    bs = _list(a.get("basis", "yoy"))
    if not 1 <= len(bs) <= len(BASES) or not all(b in BASES for b in bs) or len(set(bs)) != len(bs):
        return "basis is yoy, qoq or both"
    if a.get("as", "auto") not in AS:
        return "as is auto, growth or change"
    n = a.get("last")
    if n is not None and (not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= 24):
        return "last is 1 to 24 periods"
    return None


def _is_pct(col: dict) -> bool:
    return col.get("unit") in ("percent", "percent_change") or col.get("type") == "percent"


def prior_index(ends: list, i: int, window: tuple) -> Optional[int]:
    """The index of the period whose end is `window` days before ends[i] (closest to the window's middle), or None."""
    lo, hi = window
    mid = (lo + hi) / 2.0
    d = date.fromisoformat(ends[i])
    best = None
    for j in range(i - 1, -1, -1):
        gap = (d - date.fromisoformat(ends[j])).days
        if gap > hi:
            break
        if lo <= gap <= hi and (best is None or abs(gap - mid) < abs(best[1] - mid)):
            best = (j, gap)
    return best[0] if best else None


def measure(mode: str, now, prior) -> tuple:
    """(value, why_blank). why_blank: unknown | no_prior | negative_base."""
    if not _num(now) or not _num(prior):
        return None, "unknown"
    if mode == "change":
        return now - prior, None
    if prior <= 0:
        return None, "negative_base"
    return (now - prior) / prior * 100.0, None


def _period_change(inputs: dict, a: dict, ctx: dict) -> Result:
    t = inputs["t"]
    fields, bases, as_ = _list(a["fields"]), _list(a.get("basis", "yoy")), a.get("as", "auto")
    if t.column("symbol") is None or t.column("period_end") is None:
        raise OpRefused("not_periods", "period_change needs a table of company periods (read_periods)", "refused", "rail")
    if "qoq" in bases and t.meta.get("period_type") == "annual":
        raise OpRefused("qoq_annual", "fiscal-year periods have no quarter-over-quarter change", "refused", "rail")
    srcs = set(t.sources)
    for f in fields:
        c = t.column(f)
        if c is None:
            raise OpRefused("unknown_column", f"the table has no column {f!r}", "refused", "rail")
        if c.get("type") not in ("number", "percent", "ratio", "count"):
            raise OpRefused("not_numeric", f"{f!r} is not a number column", "refused", "rail")
        if c.get("source"):
            srcs.add(tuple(c["source"]))
    win = _windows()
    by_sym: dict = {}
    for r in t.rows:
        by_sym.setdefault(r.get("symbol"), []).append(r)
    # WARM-UP periods (read_periods under the plan's dates): comparison bases only, never an output row
    warm_ids = set()
    for r in t.meta.get("warmup_rows") or ():
        by_sym.setdefault(r.get("symbol"), []).append(r)
        warm_ids.add(id(r))
    cols = list(t.columns)
    for f in fields:
        c = t.column(f)
        pct = _is_pct(c)
        mode = ("change" if pct else "growth") if as_ == "auto" else as_
        for b in bases:
            unit = ("percentage_points" if pct else c.get("unit")) if mode == "change" else "percent"
            cols.append({"key": f"{f}.{b}", "type": "number" if mode == "change" else "percent", "unit": unit,
                         **({"source": c["source"]} if c.get("source") else {})})
    # POINT IN TIME (multi-dataset research): with SEC filing days, each row says when EVERY figure its changes used
    # was public: the later of its own filing and each prior period it compared with
    asof = t.column("filed") is not None
    if asof:
        fc = t.column("filed")
        cols.append({"key": "known_on", "type": "date", **({"source": fc["source"]} if fc.get("source") else {})})
    out_rows, blanks = [], {"no_prior": 0, "negative_base": 0, "unknown": 0}
    computed = 0
    for sym in by_sym:
        rows = sorted(by_sym[sym], key=lambda r: r["period_end"])
        ends = [r["period_end"] for r in rows]
        shown_n = sum(1 for r in rows if id(r) not in warm_ids)
        keep_from = len(rows) - shown_n if a.get("last") is None else len(rows) - min(shown_n, a["last"])
        for i, r in enumerate(rows):
            row = dict(r)
            if asof:
                used = [r] + [rows[j] for j in {prior_index(ends, i, win[b]) for b in bases} if j is not None]
                days = [_as_of(x, "filed") for x in used]
                row["known_on"] = None if None in days else max(days)
            for f in fields:
                c = t.column(f)
                mode = ("change" if _is_pct(c) else "growth") if as_ == "auto" else as_
                for b in bases:
                    j = prior_index(ends, i, win[b])
                    if j is None:
                        v, why = None, "no_prior"
                    else:
                        v, why = measure(mode, r.get(f), rows[j].get(f))
                    row[f"{f}.{b}"] = v
                    if i >= keep_from:
                        if why:
                            blanks[why] += 1
                        else:
                            computed += 1
            if i >= keep_from:
                out_rows.append(row)
    counts = {"basis_words": " and ".join(BASIS_WORDS[b] for b in bases), "fields": ", ".join(fields),
              "computed": computed}
    if out_rows:                                # the span SHOWN (earlier periods read only as comparison bases)
        shown = sorted(r["period_end"] for r in out_rows)
        counts.update(periods=max(sum(1 for r in out_rows if r.get("symbol") == s) for s in by_sym),
                      first_period=shown[0], last_period=shown[-1])
        restated = sum(1 for r in out_rows if r.get("restated"))
        if restated:
            counts["restated_note"] = (f"{restated} period(s) shown were restated by a later filing; the latest "
                                       "figures are used")
    if blanks["no_prior"]:
        counts["no_prior_note"] = (f"{blanks['no_prior']} change(s) have no comparable earlier period held (a missing "
                                   "period or the start of the history) and are left blank")
    if blanks["negative_base"]:
        counts["negative_base_note"] = (f"{blanks['negative_base']} growth figure(s) are left blank because the earlier "
                                        "value is zero or negative")
    if blanks["unknown"]:
        counts["unknown_note"] = f"{blanks['unknown']} change(s) are blank because a value is not carried"
    notes = [counts[k] for k in ("no_prior_note", "negative_base_note", "unknown_note") if k in counts]
    return Result(Table(type="table", columns=cols, rows=out_rows, ordered=False, sources=frozenset(srcs),
                        meta={k: v for k, v in t.meta.items() if k != "warmup_rows"}), counts=counts, notes=notes)


# ── period_events ──────────────────────────────────────────────────────────────────────────────────────────────

def _events_args(a: dict) -> Optional[str]:
    if not set(a) <= {"when", "turned"} or "when" not in a:
        return not_taken(a, {"when", "turned"}, "period_events takes when and turned")
    why = W.check(a["when"])
    if why:
        return why
    return None if isinstance(a.get("turned", False), bool) else "turned is true or false"


def _as_of(row: dict, key: str) -> Optional[str]:
    v = row.get(key)
    return v[:10] if isinstance(v, str) and len(v) >= 10 else None


def _period_events(inputs: dict, a: dict, ctx: dict) -> Result:
    """Company periods -> dated EVENTS, POINT IN TIME (no look-ahead).

    * A period is placed in time by the day its figures became PUBLIC: `known_on` (period_change: the later filing of
      the row and every prior it compared with), else `filed` (read_periods' SEC fields). NEVER the period end: a table
      with neither (the financial statements source gives no filing date) is refused.
    * The event session is the first NYSE session STRICTLY AFTER that day (a filing can land after the close, so that
      day's close may predate it). One past the latest completed session is too recent, counted.
    * `turned`: the condition holds for this period and did NOT for the same company's previous period (an unknown
      previous is unknown; no previous is `no_prior`); the as-of is then the LATER of the two periods' days (a restated
      previous figure is only known once the restatement is filed).
    * The plan's dates bound the EVENT session (what is reported); periods outside are dropped and counted."""
    from api.services.uct_agent.study import today as T
    t = inputs["t"]
    if t.column("symbol") is None or t.column("period_end") is None:
        raise OpRefused("not_periods", "period_events needs a table of company periods (read_periods)", "refused", "rail")
    key = "known_on" if t.column("known_on") is not None else "filed" if t.column("filed") is not None else None
    if key is None:
        raise OpRefused("no_as_of", "these company results carry no filing date, so they can't be placed in time without "
                        "looking ahead (a period's end is not when its figures were known); study SEC-filing fields",
                        "refused", "rail")
    cond = a["when"]
    for k in W.columns_of(cond):
        if t.column(k) is None:
            raise OpRefused("unknown_column", f"the table has no column {k!r}", "refused", "rail")
    latest = T.latest_completed_session()
    cal = T.calendar_through(latest)
    bound = ctx.get("bound")
    by_sym: dict = {}
    for r in t.rows:
        by_sym.setdefault(r.get("symbol"), []).append(r)
    warm = {id(r) for r in t.meta.get("warmup_rows") or ()}
    for r in t.meta.get("warmup_rows") or ():          # read_periods' periods before the dates: previous periods only
        by_sym.setdefault(r.get("symbol"), []).append(r)
    events, n = [], {"unknown": 0, "no_prior": 0, "no_filing_date": 0, "too_recent": 0, "outside_dates": 0}
    for sym in by_sym:
        rows = sorted(by_sym[sym], key=lambda r: str(r.get("period_end")))
        prev = None
        for r in rows:
            v, p = W.evaluate(cond, r), prev
            prev = r
            if id(r) in warm or v is False:
                continue
            if v is None:
                n["unknown"] += 1
                continue
            days = [_as_of(r, key)]
            if a.get("turned"):
                if p is None:
                    n["no_prior"] += 1
                    continue
                pv = W.evaluate(cond, p)
                if pv is None:
                    n["unknown"] += 1
                    continue
                if pv:
                    continue
                days.append(_as_of(p, key))
            if None in days:
                n["no_filing_date"] += 1
                continue
            known = max(days)
            nxt = (date.fromisoformat(known) + timedelta(days=1)).isoformat()
            session = T.first_on_or_after(cal, nxt)
            if session is None:
                n["too_recent"] += 1
                continue
            if not B.inside(session, bound):
                n["outside_dates"] += 1
                continue
            events.append({"date": session, "symbol": sym, "period_end": r.get("period_end"), "known_on": known,
                           **{k: r.get(k) for k in W.columns_of(cond)}})
    events.sort(key=lambda e: (e["date"], str(e["symbol"])))
    as_src = t.column(key).get("source")
    cols = [{"key": "date", "type": "date", "role": "event", "label": "Event session (first session after the filing)"},
            {"key": "symbol", "type": "text"}, dict(t.column("period_end")),
            {"key": "known_on", "type": "date", "label": "Figures public on", **({"source": as_src} if as_src else {})}]
    cols += [dict(t.column(k)) for k in W.columns_of(cond) if k not in ("symbol", "period_end", "known_on")]
    # LINEAGE: the condition's columns were READ to pick the periods, and the as-of column to date them
    read = {read_source(t, k) for k in (*W.columns_of(cond), key)} - {None}
    meta = {k: v for k, v in t.meta.items() if k != "warmup_rows"}
    meta["align_rules"] = sorted(set(meta.get("align_rules") or ()) | {"filing_asof"})
    counts = {"events": len(events), **n}
    if events:
        counts["dates"] = ", ".join(e["date"] for e in events)
    notes = []
    if n["no_filing_date"]:
        notes.append(f"{n['no_filing_date']} period(s) have no filing date, so they are not placed in time")
    if n["too_recent"]:
        notes.append(f"{n['too_recent']} period(s) were filed too recently: the session after the filing is not held yet")
    if n["outside_dates"]:
        notes.append(f"{n['outside_dates']} period(s) became public outside the dates asked and are not reported")
    return Result(Table(type="events", columns=cols, rows=events, ordered=True, sources=t.sources | read, meta=meta),
                  counts=counts, notes=notes)


register_op(OpSpec("read_periods", {}, "table", _read_periods, _read_args, loads=_read_loads,
                   columns_used=lambda a: tuple(a.get("fields") or ()),
                   reads=lambda a: (a.get("ds"),) if isinstance(a, dict) and a.get("ds") is not None else ()))
register_op(OpSpec("period_change", {"t": ("table",)}, "table", _period_change, _change_args,
                   columns_used=lambda a: tuple(_list(a.get("fields"))), reads=reads_nothing))
register_op(OpSpec("period_events", {"t": ("table",)}, "events", _period_events, _events_args,
                   columns_used=lambda a: W.columns_of(a.get("when")), reads=reads_nothing))
