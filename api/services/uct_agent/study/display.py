"""Member-facing DISPLAY of study results (owner live test 2026-12-03): labels, number formats, the computed research
summary and its grounded interpretation. MEMBER-ONLY: everything here feeds `present.for_member`, whose envelope is
model-isolated; nothing here is model-facing (the one door is `policy.project_for_model`).

* ONE LABEL SOURCE, `label(col)`: a column's own `label` (a loaded field carries its catalog label), else a DERIVED
  column's declaration (`derived(...)`: the field it measures, the measure, the horizon, before / after), else the
  operators' own keys (`LABELS`), else the key in words. Never the raw key.
* FORMAT BY MEASURE TYPE, `fmt_kind(col)` from the declared type / unit (a change of a percent field is percentage
  points), and `fmt(v, kind)`: a fixed number of places per kind, never a raw float. Dates read "Mar 9, 2020".
* RESEARCH SUMMARY, `outcome_summary(table)`: per outcome column (every field x every horizon) N, mean, median,
  % positive, the middle half (25th to 75th percentile), the lowest and the highest with their dates. Computed here, by
  code, with `outcomes.summarize` (the stats operator's own definition); never by a model.
* INTERPRETATION, `interpret(...)`: fixed sentences filled ONLY from the summary's formatted figures, then `grounded`
  drops any line holding a number the summary does not (a guard that also holds if a model ever writes them).
Pure: no I/O, no model, no store.
"""
from __future__ import annotations

import math
import re
from typing import Iterable, Optional

EMPTY = "—"
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

#: the operators' own column keys (study/ops/*): one place for their member labels
LABELS = {
    "date": "Date", "entry": "Entry date", "entry_close": "Entry close", "symbol": "Symbol",
    "column": "Measure", "group": "Group", "n": "N", "mean": "Mean", "median": "Median", "min": "Lowest",
    "max": "Highest", "stdev": "Std. dev.", "hit": "Hits", "hit_rate": "Hit rate", "hit_low": "Hit rate, 95% low",
    "hit_high": "Hit rate, 95% high", "best_date": "Highest on", "worst_date": "Lowest on",
    "small_sample": "Small sample", "unknown": "No value",
}
#: a role an operator declares for one of its own columns (`role`)
ROLE_LABELS = {"event": "Event date", "exit": "Exit date", "status": "Status"}
STATUS_WORDS = {"ok": "Measured", "incomplete": "Too recent", "missing": "Missing data"}
GROUP_WORDS = {"events": "Events", "baseline": "All sessions", "all": "All"}

KINDS = ("percent", "pp", "count", "ratio", "price", "zscore", "number", "date", "text", "bool")
_PCT_UNITS = ("percent", "percent_change")


def derived(src: Optional[dict], measure: str, *, horizon: Optional[str] = None, direction: Optional[str] = None) -> dict:
    """The declaration an operator stamps on a column it DERIVES from a source column `src`: what it measures, so the
    label and the format follow the source field (never parsed back out of the key)."""
    src = src or {}
    out = {"of": src.get("key"), "of_label": label(src) if src.get("key") else None, "of_unit": src.get("unit"),
           "of_type": src.get("type"), "measure": measure}
    if horizon:
        out["horizon"] = horizon
    if direction:
        out["direction"] = direction
    return {k: v for k, v in out.items() if v is not None}


def _sentence_case(s: str) -> str:
    return s[:1].upper() + s[1:] if s else s


def _words(key: str) -> str:
    return _sentence_case(re.sub(r"[._]+", " ", str(key)).strip())


def label(col: dict) -> str:
    """THE label of a column (see the module docstring)."""
    if not isinstance(col, dict):
        return EMPTY
    if isinstance(col.get("label"), str) and col["label"].strip():
        return _sentence_case(col["label"].strip())
    m = col.get("measure")
    if m:
        of = col.get("of_label") or _words(col.get("of") or "value")
        h = col.get("horizon")
        before = col.get("direction") == "before"
        if m in ("change", "return"):
            what = "return" if m == "return" else "change"
            if not h:
                return f"{of}: {what}"
            return f"{of}: {what} over the {h} before" if before else f"{of}: {what} over the next {h}"
        if m == "date":
            return f"{of}: exit date ({h})" if h else f"{of}: date"
        if m == "status":
            return f"Status ({h})" if h else "Status"
    if col.get("role") in ROLE_LABELS:
        r = ROLE_LABELS[col["role"]]
        return f"{r} ({col['horizon']})" if col.get("horizon") else r
    k = col.get("key")
    if k in LABELS:
        return LABELS[k]
    if isinstance(k, str) and re.fullmatch(r"q\d\d", k):
        return f"{int(k[1:])}th percentile"
    return _words(k or "")


def fmt_kind(col: dict) -> str:
    """The display kind of a column, from its DECLARED type / unit (and, for a derived change, its source field's)."""
    t, u, m = col.get("type"), col.get("unit"), col.get("measure")
    if t == "date" or m == "date":
        return "date"
    if t == "bool":
        return "bool"
    if t in ("text", "enum") or m == "status":
        return "text"
    if m == "change":
        ou, ot = col.get("of_unit"), col.get("of_type")
        if ou in _PCT_UNITS or ot == "percent":
            return "pp"
        if ou == "price_units":
            return "price"
        if ot == "count" or ou == "count":
            return "count"
        if ot == "ratio":
            return "ratio"
        return "number"
    if m == "return" or t == "percent" or u in _PCT_UNITS:
        return "percent"
    if t == "count" or u == "count":
        return "count"
    if u in ("zscore", "z", "sigma"):
        return "zscore"
    if u == "price_units":
        return "price"
    if t == "ratio":
        return "ratio"
    return "number"


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def fmt(v, kind: str, *, signed: bool = False) -> str:
    """One value in its kind's fixed format. Unknown -> an em dash."""
    if kind == "date":
        return fmt_date(v)
    if kind == "bool":
        return EMPTY if v is None else ("Yes" if v else "No")
    if kind == "text":
        return EMPTY if v is None else STATUS_WORDS.get(v, GROUP_WORDS.get(v, str(v)))
    if not _finite(v):
        return EMPTY
    sg = "+" if signed else ""
    if kind == "percent":
        return f"{v:{sg},.2f}%"
    if kind == "pp":
        return f"{v:{sg},.2f} pp"
    if kind == "count":
        return f"{round(v):{sg},d}" if abs(v - round(v)) < 1e-9 else f"{v:{sg},.1f}"
    if kind == "price":
        return f"{v:{sg},.2f}"
    if kind in ("ratio", "zscore"):
        return f"{v:{sg}.2f}"
    if abs(v) >= 1000:
        return f"{v:{sg},.0f}"
    if v != 0 and abs(v) < 0.01:
        return f"{v:{sg}.4f}"
    return f"{v:{sg}.2f}"


def fmt_date(d) -> str:
    if not isinstance(d, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", d):
        return EMPTY if d is None else str(d)
    y, m, day = int(d[:4]), int(d[5:7]), int(d[8:10])
    return f"{_MONTHS[m - 1]} {day}, {y}" if 1 <= m <= 12 else d


def _signed(col: dict) -> bool:
    return col.get("measure") in ("change", "return")


#: the stats operator's figure columns: formatted in the kind of the column each row summarises
_STAT_FIGURES = ("mean", "median", "min", "max", "stdev")


def cells(table, columns: list, rows: list) -> list:
    """Every shown row as formatted strings, column by column (the member's table)."""
    of_cols = (getattr(table, "meta", None) or {}).get("of_columns") or {}
    out = []
    for r in rows:
        line = []
        for c in columns:
            k, v = c["key"], r.get(c["key"])
            if of_cols and k == "column":
                line.append(label(of_cols.get(v) or {"key": v}))
            elif of_cols and (k in _STAT_FIGURES or re.fullmatch(r"q\d\d", k)):
                src = of_cols.get(r.get("column")) or {}
                kind = fmt_kind(src)
                line.append(fmt(v, "count" if kind == "count" and k != "stdev" else kind, signed=_signed(src) and k != "stdev"))
            elif k in ("hit_rate", "hit_low", "hit_high"):
                line.append(EMPTY if not _finite(v) else f"{v:.1f}%")
            else:
                line.append(fmt(v, fmt_kind(c), signed=_signed(c)))
        out.append(line)
    return out


# ── the research summary ───────────────────────────────────────────────────────────────────────────────────────

SUMMARY_COLUMNS = (("measure", "Measure"), ("n", "N"), ("positive", "% positive"), ("median", "Median"),
                   ("mean", "Mean"), ("middle", "Middle half"), ("low", "Lowest"), ("high", "Highest"))
MAX_SUMMARY_ROWS = 12
SMALL_SAMPLE = 10
MODEST_SAMPLE = 30


def outcome_columns(table) -> list:
    return [c for c in table.columns if c.get("measure") in ("change", "return")]


def outcome_summary(table) -> list:
    """[{col, label, horizon, direction, stats, total, kind}] per outcome column of `table` (computed, not formatted)."""
    from api.services.uct_agent.study.ops.outcomes import summarize
    has_date = table.column("date") is not None
    out = []
    for c in outcome_columns(table):
        pairs = [(r.get("date") if has_date else None, r[c["key"]]) for r in table.rows if _finite(r.get(c["key"]))]
        s = summarize(pairs, [0.25, 0.75], {"op": "gt", "v": 0})
        out.append({"col": c, "label": label(c), "horizon": c.get("horizon"), "direction": c.get("direction"),
                    "stats": s, "total": len(table.rows), "kind": fmt_kind(c)})
    return out[:MAX_SUMMARY_ROWS]


def _when(d) -> str:
    return f" ({fmt_date(d)})" if isinstance(d, str) else ""


def summary_rows(summ: list) -> list:
    rows = []
    for x in summ:
        s, k = x["stats"], x["kind"]
        if not s["n"]:
            rows.append({"measure": x["label"], "n": "0", "positive": EMPTY, "median": EMPTY, "mean": EMPTY,
                         "middle": EMPTY, "low": EMPTY, "high": EMPTY})
            continue
        f = lambda v: fmt(v, k, signed=True)                                  # noqa: E731
        rows.append({"measure": x["label"], "n": f"{s['n']:,d}",
                     "positive": f"{s['hit'] / s['n'] * 100:.0f}% ({s['hit']} of {s['n']})",
                     "median": f(s["median"]), "mean": f(s["mean"]), "middle": f"{f(s['q25'])} to {f(s['q75'])}",
                     "low": f(s["min"]) + _when(s["worst_date"]), "high": f(s["max"]) + _when(s["best_date"])})
    return rows


# ── EVENTS vs ALL SESSIONS (research slice, 2026-12-05) ──────────────────────────────────────────────────────
#: the comparison of the medians is stated only when BOTH samples have at least this many cases (MODEST_SAMPLE)
BASELINE_MIN_N = MODEST_SAMPLE


def baseline_summary(table, summ: list) -> list:
    """Aligned with `summ`: the all-sessions baseline an outcome step kept for that column (meta baseline_values and
    baseline_span, both keyed by the column), as a summary entry labelled with its date span; None where none was."""
    from api.services.uct_agent.study.ops.outcomes import summarize
    vals, spans = table.meta.get("baseline_values") or {}, table.meta.get("baseline_span") or {}
    out = []
    for x in summ:
        k = x["col"].get("key")
        v, sp = vals.get(k), spans.get(k)
        if not v or not isinstance(sp, dict):
            out.append(None)
            continue
        s = summarize([(None, y) for y in v if _finite(y)], [0.25, 0.75], {"op": "gt", "v": 0})
        out.append({**x, "label": f"All sessions, {fmt_date(sp['from'])} to {fmt_date(sp['to'])}: {x['label']}",
                     "stats": s, "span": sp, "total": len(v)})
    return out


def summary_with_baseline(summ: list, base: list) -> list:
    """The summary rows: each event row, then its baseline row (when kept), never past MAX_SUMMARY_ROWS (a pair is
    never split)."""
    out = []
    for x, b in zip(summ, base):
        pair = [x] + ([b] if b is not None else [])
        if len(out) + len(pair) > MAX_SUMMARY_ROWS:
            break
        out += pair
    return summary_rows(out)


def baseline_lines(summ: list, rows: list, base: list) -> list:
    """At most one line: the FIRST measure's median after the events against its all-sessions median, both n's, in
    comparative words only; only when both samples have at least BASELINE_MIN_N cases. Bound like interpret's lines
    (the span's dates and the horizon are names, never a source of a number)."""
    for x, r, b in zip(summ, rows, base):
        if b is None or not x.get("horizon") or x["col"].get("measure") not in ("return", "change"):
            continue
        s, bs = x["stats"], b["stats"]
        if s["n"] < BASELINE_MIN_N or bs["n"] < BASELINE_MIN_N:
            return []
        f = lambda v: fmt(v, x["kind"], signed=True)                          # noqa: E731
        e_med, b_med = f(s["median"]), f(bs["median"])
        word = ("the same as" if e_med == b_med else "higher than" if s["median"] > bs["median"] else "lower than")
        ne, nb = f"{s['n']:,d}", f"{bs['n']:,d}"
        lo, hi = fmt_date(b["span"]["from"]), fmt_date(b["span"]["to"])
        what = x["col"]["measure"]
        text = (f"Over the next {x['horizon']}, the median {what} after these events was {e_med} (n = {ne}), {word} the "
                f"median of {b_med} over all sessions from {lo} to {hi} (n = {nb}).")
        figs = [{"what": "median", "value": e_med}, {"what": "baseline_median", "value": b_med},
                {"what": "n", "value": ne}, {"what": "baseline_n", "value": nb}]
        return [{"text": text, "figures": figs, "names": [x["horizon"], lo, hi]}]
    return []


def _tendency(share: float) -> str:
    if share >= 65:
        return "usually rose"
    if share >= 55:
        return "rose more often than not"
    if share <= 35:
        return "usually fell"
    if share <= 45:
        return "fell more often than not"
    return "showed no consistent direction"


def interpret(summ: list, rows: list, window: Optional[dict], noun: Optional[str] = None) -> list:
    """Plain-language lines, each BOUND to the figures it states: [{"text", "figures": [{what, value}], "names"}].
    Every count is the summary's own n (completed cases); when the window reported more events, one clause says how
    many of them had a complete window. `figures` are the summary's values as displayed (and the window's event
    count); `names` are the measure's label and horizon (definitional text, never a source of an allowed number)."""
    lines = []
    events = window.get("events") if window and isinstance(window.get("events"), int) else None
    for x, r in list(zip(summ, rows))[:4]:
        s = x["stats"]
        if not s["n"]:
            continue
        what = x["col"].get("of_label") or x["label"]
        h, before = x["horizon"], x["direction"] == "before"
        n, hit = s["n"], s["hit"]
        share = f"{hit / n * 100:.0f}%"
        q25, q75 = fmt(s["q25"], x["kind"], signed=True), fmt(s["q75"], x["kind"], signed=True)
        figs = [{"what": "n", "value": f"{n:,d}"}, {"what": "hit", "value": f"{hit:,d}"},
                {"what": "share", "value": share}, {"what": "median", "value": r["median"]},
                {"what": "mean", "value": r["mean"]}, {"what": "q25", "value": q25}, {"what": "q75", "value": q75}]
        gap = events is not None and events != n
        if events is not None:
            figs.append({"what": "events", "value": f"{events:,d}"})
        if h and not gap and events is not None:
            span = f"In the {h} before {events:,d} qualifying days" if before else f"Over the {h} after {events:,d} qualifying days"
        elif h:
            span = f"In the {h} before each event" if before else f"Over the next {h}"
        else:
            span = "After these events"
        clause = (f" (of {events:,d} qualifying days, {n:,d} had a complete window of {h})" if gap and h
                  else f" (of {events:,d} qualifying days, {n:,d} have a value)" if gap else "")
        share_word = hit / n * 100
        text = (f"{span}, {what} {_tendency(share_word)}{clause}: up in {hit:,d} of {n:,d} cases ({share}), with a median "
                f"of {r['median']} and a mean of {r['mean']}; the middle half of outcomes ran from {q25} to {q75}.")
        names = [what] + ([h] if h else [])
        if noun is not None:
            # CALENDAR STUDIES (P3, 2026-12-04): n first and prominent, and no tendency word: a count of years is a
            # description, never a claim that the calendar matters
            left = ""
            if gap:
                k = events - n
                left = f"; {k:,d} more without a complete window {'is' if k == 1 else 'are'} left out"
                figs.append({"what": "left", "value": f"{k:,d}"})
            lead = f"Over the next {h} after each of" if h else "Across"
            text = (f"{lead} {n:,d} {noun} (n = {n:,d}){left}: {what} was up in {hit:,d} of {n:,d} ({share}), with a "
                    f"median of {r['median']} and a mean of {r['mean']}; the middle half ran from {q25} to {q75}.")
            names = [what, noun] + ([h] if h else [])
        lines.append({"text": text, "figures": figs, "names": names})
        if _finite(s["mean"]) and _finite(s["median"]) and s["mean"] * s["median"] < 0:
            lines.append({"text": f"For {what}, the mean and the median point in opposite directions, so a few large "
                                  "moves pull the average.", "figures": [], "names": [what]})
    return lines


#: the outcome step's coverage counts this layer discloses (research-dates contract), with their member wording
COVERAGE_KEYS = ("too_recent", "before_history", "missing", "overlapping")
_COVERAGE_WORDS = {
    "too_recent": "{n} event(s) too recent to measure (the window ends after the series' latest session)",
    "before_history": "{n} event(s) before that series' history starts",
    "missing": "{n} event(s) with missing data on the entry or exit session",
    "overlapping": "{n} event(s) whose window starts inside an earlier event's window, so their outcomes overlap",
}


def history_start_words(rec: Optional[dict]) -> Optional[str]:
    """ "QQQ's stored history starts Aug 7, 2006" for an outcome series' start record (series_ops.outcome_start); a
    non-price series is named with its source ("The stored history of UCT breadth (us) starts Jan 2, 2008"). None when
    the record does not name a series and an ISO date.

    ⭐ ONE DATED-START RECORD, ANY CAUSE: {"ds", "label", "source", "first", "why"?}. `why` (optional, member words, no
    value) says why the measured history starts there ("the series is cut at its listing break"); it is appended in
    parentheses. A later disclosure of a truncated period reuses this record and these words rather than a second
    phrasing."""
    if not isinstance(rec, dict) or not isinstance(rec.get("first"), str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", rec["first"]):
        return None
    label = rec.get("label")
    if not isinstance(label, str) or not label.strip():
        return None
    src = rec.get("source")
    name = label if rec.get("ds") == "price.daily" or not isinstance(src, str) else f"{src} ({label})"
    d = fmt_date(rec["first"])
    out = f"{name}'s stored history starts {d}" if " " not in name else f"The stored history of {name} starts {d}"
    why = rec.get("why")
    return f"{out} ({why.strip()})" if isinstance(why, str) and why.strip() else out


def coverage_lines(cov: Optional[dict], starts: Optional[list] = None) -> list:
    """`starts`: the outcome series' start records (present.late_starts). With one, the before_history count is dated
    and names the series ("QQQ's stored history starts Aug 7, 2006; 3 event(s) before that weren't measured.")."""
    out = []
    dated = [w for w in (history_start_words(x) for x in starts or ()) if w]
    for k in COVERAGE_KEYS:
        n = (cov or {}).get(k)
        if isinstance(n, int) and not isinstance(n, bool) and n > 0:
            if k == "before_history" and dated:
                out.append(f"{'; '.join(dated)}; {n:,d} event(s) before that weren't measured.")
                continue
            out.append(_sentence_case(_COVERAGE_WORDS[k].format(n=f"{n:,d}")) + ".")
    sk = (cov or {}).get("skipped_overlapping")
    if isinstance(sk, int) and not isinstance(sk, bool) and sk > 0:
        out.append(f"{sk:,d} overlapping event(s) were skipped: each event counted starts after the previous counted "
                   "event's window ends.")
    return out


_REL = re.compile(r"^-(\d{1,3})([YMWS])$")
_REL_WORDS = {"Y": "year", "M": "month", "W": "week", "S": "session"}


def _date_words(v: str) -> Optional[str]:
    if re.fullmatch(r"\d{4}", v):
        return v
    if re.fullmatch(r"\d{4}-\d{2}", v) and 1 <= int(v[5:]) <= 12:
        return f"{_MONTHS[int(v[5:]) - 1]} {v[:4]}"
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
        return fmt_date(v)
    return None


def _anchor_words(a: dict, rec: Optional[dict]) -> Optional[str]:
    """An EVENT ANCHOR as resolved (study/anchors.py): "the 2020 low on Mar 23, 2020 (SPY)". None when unresolved."""
    if not isinstance(rec, dict) or not isinstance(rec.get("on"), str):
        return None
    from api.services.uct_agent.study import anchors as A
    sym, on = rec.get("symbol"), fmt_date(rec["on"])
    if a.get("anchor") == "correction" and rec.get("ongoing"):
        # still open (owner 2026-12-04): "the current N% correction, ongoing since <peak>"
        cur = f"the current {a['depth']}% correction, ongoing since {fmt_date(rec.get('peak'))}"
        return (f"the low so far of {cur}, on {on} ({sym})" if a.get("point") == "low" else f"the peak of {cur} ({sym})")
    if rec.get("tied"):
        return f"the {A.label(a)}{' so far' if rec.get('so_far') else ''}, first reached {on} ({sym})"
    return f"the {A.label(a)}{' so far' if rec.get('so_far') else ''} on {on} ({sym})"


def asked_words(dates, anchors=None) -> Optional[str]:
    """The member's own date bound (plan["dates"], study/bounds.py grammar) in their terms: "Since 2015",
    "After Mar 2020", "From Aug 24, 2015 through 2020", "Over the last 5 years", "Since the 2020 low on Mar 23, 2020
    (SPY)" (an anchor, with exec's resolved `anchors` records). None when nothing was asked."""
    if not isinstance(dates, dict) or not dates:
        return None
    recs = {r.get("side"): r for r in anchors or () if isinstance(r, dict)}
    start_k = next((k for k in ("from", "after") if isinstance(dates.get(k), (str, dict))), None)
    end_k = next((k for k in ("to", "before") if isinstance(dates.get(k), (str, dict))), None)
    start, end = (dates[start_k] if start_k else None), (dates[end_k] if end_k else None)
    if end == "today":
        end = None
    if isinstance(start, str) and _REL.match(start) and end is None:
        n, u = int(_REL.match(start).group(1)), _REL.match(start).group(2)
        return f"Over the last {_REL_WORDS[u]}" if n == 1 else f"Over the last {n} {_REL_WORDS[u]}s"

    def words(v, k):
        return _anchor_words(v, recs.get(k)) if isinstance(v, dict) else _date_words(v)
    sw = words(start, start_k) if start else None
    ew = words(end, end_k) if end else None
    if start and sw is None or end and ew is None:
        return None
    if sw and ew:
        return f"{'From' if start_k == 'from' else 'After'} {sw} {'through' if end_k == 'to' else 'before'} {ew}"
    if sw:
        return f"Since {sw}" if start_k == "from" else f"After {sw}"
    return f"Through {ew}" if end_k == "to" else f"Before {ew}"


# ── analog studies: the similarity criteria (trader-grade analogs, 2026-12-04) ────────────────────────────────

#: the most criteria lines an analog answer states (measures may run onto a second line, the reference readings too)
MAX_CRITERIA_LINES = 6
_LINE_BUDGET = 590


def _packed(head: str, cont: str, items: list) -> list:
    """`items` joined after `head`, running onto `cont` lines so that no line passes the card's length; never cut."""
    lines, cur = [], head
    for i, it in enumerate(items):
        sep = "" if cur in (head, cont) else "; "
        if cur not in (head, cont) and len(cur) + len(sep) + len(it) + 1 > _LINE_BUDGET:
            lines.append(cur + ".")
            cur, sep = cont, ""
        cur += sep + it
    lines.append(cur + ".")
    return lines


#: ⛔ (AUDIT-2 NO-GO on #3878, 2026-12-04) said on the card whenever criteria lines are moved to Details to keep the
#: criteria within MAX_CRITERIA_LINES: nothing is ever cut silently
CRITERIA_MOVED = "are under Details"


def criteria_parts(c: Optional[dict]) -> tuple:
    """(card lines, Details lines) of an analog study's member-facing similarity criteria (ops/similar.py
    meta["analogs"]), in UCT's fixed words: what was compared and with what weight, how closeness is measured, over
    which sessions, the gap and missing-data rules, and (profile) the reference session's own readings.

    RUNTIME GUARANTEE: the card lines are NEVER more than MAX_CRITERIA_LINES, whatever the labels' or values' length.
    When the reference readings would pass it they move to Details and a card line says so; past that (labels far
    longer than the catalog's) the measures' continuation lines move too. ([], []) when there is no analog table."""
    if not isinstance(c, dict) or not c.get("measures"):
        return [], []
    ref, ms = fmt_date(c.get("ref")), c["measures"]
    items = [f"{m['label']} (weight {m['weight']:g})" for m in ms]
    measures = _packed(f"Similarity: the {c.get('returned', 0)} sessions most like {ref}, across {len(ms)} measures: ",
                       "Measures compared (continued): ", items)
    if c.get("preset"):
        tail = ["The similar sessions are as UCT holds them for the analogue deck (the Breadth Monitor's weighted "
                "measures); this study does not search again."]
    else:
        tail = [f"Closeness is the weighted distance between the measures' scaled readings (0 = identical): each "
                f"measure is scaled to its average and spread over the {c['sessions']:,} sessions compared "
                f"({fmt_date(c['window_from'])} to {fmt_date(c['window_to'])}). Each similar session is at least "
                f"{c['min_gap']} sessions before {ref} and from the others; a session missing more than 40% of the "
                "measures is left out."]
    readings = _packed(f"On {ref}: ", f"On {ref} (continued): ",
                       [f"{r['label']} {r['value']}" for r in c["reference"]]) if c.get("reference") else []
    if len(measures) + len(tail) + len(readings) <= MAX_CRITERIA_LINES:
        return measures + tail + readings, []
    if len(measures) + len(tail) + 1 <= MAX_CRITERIA_LINES:
        return measures + tail + [f"The readings on {ref}, one per measure, {CRITERIA_MOVED}."], readings
    room = MAX_CRITERIA_LINES - len(tail) - 1
    return (measures[:room] + tail + [f"The rest of the measures compared and the readings on {ref} {CRITERIA_MOVED}."],
            measures[room:] + readings)


def criteria_lines(c: Optional[dict]) -> list:
    """The card lines of criteria_parts: never more than MAX_CRITERIA_LINES."""
    return criteria_parts(c)[0]


#: AUDIT-2 on #3864 (12-04): events kept or dropped by what happened AFTER them (a filter / exclude over an outcome)
SELECTED_ON_OUTCOME = ("These events were selected by what happened after them, so the figures describe that "
                       "selected group only, not every event that met the condition.")


def caveats(summ: list, window: Optional[dict], cov: Optional[dict] = None, small_below: int = SMALL_SAMPLE,
            selected_on_outcome: bool = False, starts: Optional[list] = None) -> list:
    """`small_below`: the n under which the sample is called SMALL (a calendar study passes MODEST_SAMPLE, 30).
    `selected_on_outcome`: a filter / exclude that ran kept or dropped events by an outcome column (stated once).
    `starts`: the outcome series' late start records (present.late_starts), which date the before_history line."""
    out = []
    ns = [x["stats"]["n"] for x in summ if x["stats"]["n"]]
    if ns and min(ns) < small_below:
        out.append(f"Small sample: only {min(ns)} completed cases for at least one measure. Read it as a description "
                   "of those episodes, not a dependable tendency.")
    elif ns and min(ns) < MODEST_SAMPLE:
        out.append(f"Modest sample ({min(ns)} completed cases at the fewest): small differences between these figures "
                   "are not meaningful.")
    cl = coverage_lines(cov, starts)
    out += cl
    left = max((x["total"] - x["stats"]["n"] for x in summ), default=0)
    if left and not any(k in (cov or {}) for k in ("too_recent", "before_history", "missing")):
        out.append(f"{left} event(s) have no complete window for at least one measure (too recent, or a session "
                   "missing from the stored history) and are left out of its figures.")
    if selected_on_outcome:
        out.append(SELECTED_ON_OUTCOME)
    out.append("Descriptive, not predictive: what followed these events in UCT's stored history.")
    return out


_NUM = re.compile(r"\d[\d,]*(?:\.\d+)?")


_DATE_TEXT = re.compile(r"^[A-Z][a-z]{2} \d{1,2}, \d{4}$|^\d{4}-\d{2}-\d{2}$")


def _figure_tokens(figures) -> set:
    """The numbers the bound figures hold AS DISPLAYED. A date is never a figure (its day and year are no source)."""
    ok = set()
    for f in figures or ():
        v = f.get("value") if isinstance(f, dict) else f
        if not isinstance(v, str) or _DATE_TEXT.match(v.strip()):
            continue
        ok |= {t.replace(",", "") for t in _NUM.findall(v)}
    return ok


def grounded_line(text: str, figures, names=()) -> bool:
    """True when every number in `text`, outside the line's own NAMES (a measure's label, a horizon: removed as whole
    strings first), equals a number of one of its bound `figures` as displayed."""
    rest = text
    for nm in sorted((x for x in names or () if isinstance(x, str) and x), key=len, reverse=True):
        rest = rest.replace(nm, " ")
    ok = _figure_tokens(figures)
    return all(t.replace(",", "") in ok for t in _NUM.findall(rest))


def grounded(lines: Iterable[str], figures, names=()) -> list:
    """Only the lines whose every number is one of `figures` (see grounded_line): the guard against a number the
    summary does not hold. Labels and dates are never a source of an allowed number."""
    return [x for x in lines if grounded_line(x, figures, names)]
