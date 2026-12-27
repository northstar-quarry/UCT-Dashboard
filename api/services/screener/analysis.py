"""A list seen as a whole: one number over it, its groups, the spread of a field, fields side by side, and two
lists against each other. What the Screener's analysis widgets ask for (`POST /api/screener/analyze`).

⛔ IT READS THE LIST'S OWN ROWS. Every answer is worked out from the statement `run_scan` runs
(`query.build_scan_sql`), asked for every row instead of one page. So a group's count can never disagree with
the list beside it: the same filters, the same live values, the same "top 20", the same rows left out for
having no recent bars. Nothing in this file builds a WHERE.

⛔ A FIELD IS A FILTER KEY, looked up in the registry, never a column name off the request.

⭐ ONE READ PER LIST. Five widgets over one list are one statement holding the columns all five need, over one
connection and one overlay decision, so two widgets can never disagree about whether live values are served.

⭐ THE ROWS COME BACK AS ONE ROW (`json_group_array`). sqlite3 gives up the interpreter lock once per row, and
on a busy web pod each hand-off can cost 5 ms: a thousand rows read one by one took seconds there. SQLite
writes a REAL into JSON at 15 significant digits, which is far finer than anything counted or drawn here.
"""
from __future__ import annotations

import json
import math
from bisect import bisect_right

from . import filters as scr_filters
from . import query, snapshot_db

#: How many questions one request may hold: a board's widgets.
MAX_ASKS = 12
KINDS = ("number", "groups", "spread", "points", "compare")
STATS = ("avg", "median", "sum", "min", "max", "share")
MAX_GROUPS = 40
MAX_POINTS = 600
MAX_FIELDS = 4
MAX_NAMES = 200          # tickers named on each side of a comparison
MAX_BINS = 40
#: From this many values on, the few farthest out do not set the scale: they are counted in the end bins,
#: which then say they are open. With fewer, every value is inside a bin.
OPEN_ENDS_FROM = 50
#: A field with a long tail (market cap, volume: half the stocks in the first tenth of the way from the small ones to the
#: large) is cut by how many times bigger, at 1, 2, 5, 10, 20, 50: in equal steps the first bin would hold nearly all.
LONG_TAIL = 0.1
#: How many rows the live / nightly verdict is read from (`query.live_screen_state` reads a page).
STATE_ROWS = 100


class AnalysisUnavailable(RuntimeError):
    """The snapshot database could not be opened; every question of the request says so."""


# ── fields ────────────────────────────────────────────────────────────────

def _field(key, kinds, known) -> str:
    """The column behind a filter key of one of `kinds`, or a sentence a member can read."""
    f = scr_filters.FILTERS.get(key) if isinstance(key, str) else None
    if not f or f["type"] not in kinds:
        raise ValueError(f"{key!r} is not a field this can be worked out for")
    if f["column"] not in known:
        raise query._readiness_refusal(f["label"])
    return f["column"]


def _columns(ask, known) -> list:
    """The columns one question reads, in the order its answer uses them."""
    kind = ask.get("kind")
    if kind == "number":
        stat = _stat(ask) if ask.get("field") else None
        return [_field(ask["field"], ("bool",) if stat == "share" else ("range",), known)] if stat else []
    if kind == "groups":
        cols = [_field(ask.get("by"), ("enum",), known)]
        if ask.get("field"):
            cols.append(_field(ask["field"], ("bool",) if _stat(ask) == "share" else ("range",), known))
        if ask.get("tint"):                   # what each group is colored by: always the last column
            cols.append(_field(ask["tint"], ("range",), known))
        return cols
    if kind == "spread":
        return [_field(ask.get("field"), ("range",), known)]
    if kind == "points":
        keys = ask.get("fields") or []
        if not 1 <= len(keys) <= MAX_FIELDS:
            raise ValueError(f"name one to {MAX_FIELDS} fields")
        cols = [_field(k, ("range", "enum", "bool"), known) for k in keys]
        largest = ask.get("largest")
        if largest is not None and (largest not in keys or scr_filters.FILTERS[largest]["type"] != "range"):
            raise ValueError("the largest of a number that is not one of the fields")
        return cols
    if kind == "compare":
        if not ask.get("other"):
            raise ValueError("a comparison needs a second list")
        return []
    raise ValueError(f"unknown kind of analysis: {kind!r}")


def _stat(ask) -> str:
    stat = ask.get("stat") or "avg"
    if stat not in STATS:
        raise ValueError(f"unknown statistic: {stat!r}")
    return stat


# ── the list's rows ───────────────────────────────────────────────────────

#: What a spec says about showing a list rather than about which stocks are on it, and in what order.
_SHOWING = ("columns", "also", "page", "page_size", "view")


def list_key(spec) -> str:
    """Two specs with the same key are the same rows in the same order."""
    return json.dumps({k: v for k, v in (spec or {}).items() if k not in _SHOWING and v is not None},
                      sort_keys=True, default=str)


class _List:
    """One list's rows, read once, for however many questions are about it."""

    def __init__(self, spec):
        self.spec = {k: v for k, v in (spec or {}).items() if k not in _SHOWING}
        self.need = []
        self._rows = None

    def wants(self, columns):
        self.need += [c for c in columns if c not in self.need]

    def read(self, conn, overlay, user_id):
        if self._rows is not None:
            return
        plan = query.build_scan_sql({**self.spec, "columns": self.need or ["price"], "page": 1, "page_size": 1},
                                    overlay, user_id=user_id, conn=conn)
        # `sql` ends in LIMIT ? OFFSET ?
        params = [*plan["head_params"], plan["every_row"], 0]
        names = [d[0] for d in conn.execute(plan["sql"], [*plan["head_params"], 0, 0]).description]
        cells = ", ".join('"' + n.replace('"', '""') + '"' for n in names)
        raw = conn.execute(f"SELECT json_group_array(json_array({cells})) FROM ({plan['sql']})", params).fetchone()[0]
        self._rows = json.loads(raw) if raw else []
        self._at = {n: i for i, n in enumerate(names)}
        snap = snapshot_db.describe_rows(conn, plan["where"], plan["describe_params"],
                                         from_sql=plan["from_sql"], date_expr=plan["date_expr"])
        snap["live"] = query.live_screen_state([dict(zip(names, r)) for r in self._rows[:STATE_ROWS]])
        stale = query._stale_block(conn, plan)
        if stale:
            snap["stale"] = stale
        premarket = query.premarket_block(conn, plan["overlay"])
        if premarket:
            snap["premarket"] = premarket
        self.snapshot = snap

    def __len__(self):
        return len(self._rows)

    def column(self, name) -> list:
        i = self._at[name]
        return [r[i] for r in self._rows]

    @property
    def tickers(self) -> list:
        return self.column("ticker")


# ── the answers ───────────────────────────────────────────────────────────

def _numbers(values) -> list:
    """The values that are numbers. A blank, a word in a number column or an infinity is not one."""
    return [v for v in values if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)]


def _at(ordered, share) -> float:
    """The value `share` of the way through a sorted list, between its neighbours."""
    i = (len(ordered) - 1) * share
    lo = math.floor(i)
    hi = min(lo + 1, len(ordered) - 1)
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (i - lo)


def _measure(stat, values):
    v = _numbers(values)
    if not v:
        return None
    if stat == "avg":
        return math.fsum(v) / len(v)
    if stat == "median":
        return _at(sorted(v), 0.5)
    if stat == "sum":
        return math.fsum(v)
    if stat == "share":                       # of the stocks that have an answer, how many say yes
        return 100.0 * sum(1 for x in v if x) / len(v)
    return min(v) if stat == "min" else max(v)


def _number(ask, rows, columns):
    if not columns:
        return {"value": len(rows)}
    values = rows.column(columns[0])
    return {"value": _measure(_stat(ask), values), "blank": len(values) - len(_numbers(values))}


def _groups(ask, rows, columns, market):
    many = scr_filters.is_token_list(ask["by"])
    values = rows.column(columns[1]) if ask.get("field") else None
    tints = rows.column(columns[-1]) if ask.get("tint") else None
    held, tinted, blank = {}, {}, 0
    for i, cell in enumerate(rows.column(columns[0])):
        keys = _keys(cell, many)
        blank += not keys
        for k in keys:
            held.setdefault(k, []).append(None if values is None else values[i])
            if tints is not None:
                tinted.setdefault(k, []).append(tints[i])
    stat = _stat(ask) if values is not None else None
    whole = None
    if market is not None:
        whole = {}
        for cell in market.column(columns[0]):
            for k in _keys(cell, many):
                whole[k] = whole.get(k, 0) + 1
    out = [{"key": k, "n": len(v), **({"value": _measure(stat, v)} if stat else {}),
            **({"of": whole.get(k, 0)} if whole is not None else {}),
            **({"tint": _measure("avg", tinted[k])} if tints is not None else {})} for k, v in held.items()]
    # Largest first by what is drawn, so the ones left off are the smallest of that.
    if whole is not None:
        drawn = lambda g: g["n"] / g["of"] if g["of"] else None
    elif ask.get("order") == "value" and stat:
        drawn = lambda g: g["value"]
    else:
        drawn = lambda g: 0
    out.sort(key=lambda g: (drawn(g) is None, -(drawn(g) or 0), -g["n"], str(g["key"])))
    limit = min(max(int(ask.get("limit") or 12), 1), MAX_GROUPS)
    rest = out[limit:]
    return {"groups": out[:limit], "blank": blank, "many": many,
            "rest": {"groups": len(rest), "n": sum(g["n"] for g in rest)} if rest else None}


def _keys(cell, many) -> list:
    if cell is None or cell == "":
        return []
    return list(dict.fromkeys(t for t in str(cell).split(",") if t)) if many else [cell]


def _step(width) -> float:
    """The next step up that people count in: 1, 2 or 5, times a power of ten."""
    unit = 10.0 ** math.floor(math.log10(width))
    return next(m * unit for m in (1, 2, 5, 10) if width <= m * unit * (1 + 1e-9))


def _times_edges(lo, hi, want) -> list:
    """The edges 1, 2, 5, 10, 20, 50 ... around `lo` to `hi`; only the powers of ten when that is more than `want` bins."""
    tens = range(math.floor(math.log10(lo)), math.floor(math.log10(hi)) + 2)
    for steps in ((1, 2, 5), (1,)):
        marks = [float(f"{m}e{p}") for p in tens for m in steps]
        edges = marks[bisect_right(marks, lo) - 1:bisect_right(marks, hi) + 1]
        if len(edges) - 1 <= want:
            break
    return edges


def _spread(ask, rows, columns):
    cells = rows.column(columns[0])
    v = sorted(_numbers(cells))
    out = {"blank": len(cells) - len(v)}
    if not v:
        return {**out, "bins": [], "whole": False, "open": [False, False], "times": False}
    whole = all(float(x).is_integer() for x in v)
    out |= {"min": v[0], "q1": _at(v, 0.25), "median": _at(v, 0.5), "q3": _at(v, 0.75), "max": v[-1],
            "avg": math.fsum(v) / len(v), "whole": whole}
    lo, hi = (_at(v, 0.02), _at(v, 0.98)) if len(v) >= OPEN_ENDS_FROM else (v[0], v[-1])
    want = min(max(int(ask.get("bins") or 16), 4), MAX_BINS)
    times = v[0] > 0 and hi >= 10 * lo and out["median"] - lo < LONG_TAIL * (hi - lo)
    if times:
        edges = _times_edges(lo, hi, want)
    else:
        if hi <= lo:
            # Nearly every stock at one value; when that is zero, the few that are not say how wide a bar is.
            step = 1.0 if whole else _step((abs(lo) or v[-1] - v[0]) / 10)
        else:
            step = _step((hi - lo) / want)
            if whole:
                step = max(step, 1.0)
        first, last = math.floor(lo / step), max(math.floor(hi / step), math.floor(lo / step)) + 1
        # The farthest out are drawn where they are when that takes no more than two bins.
        ends = math.floor(v[0] / step), math.floor(v[-1] / step) + 1
        if ends[1] - ends[0] <= min(last - first + 2, MAX_BINS):
            first, last = ends
        edges = [round(i * step, 10) for i in range(first, last + 1)]
    counts = [0] * (len(edges) - 1)
    for x in v:
        counts[min(max(bisect_right(edges, x) - 1, 0), len(counts) - 1)] += 1
    # An open end holds what lies beyond its edge as well.
    return {**out, "bins": [[edges[i], edges[i + 1], n] for i, n in enumerate(counts)],
            "open": [v[0] < edges[0], v[-1] > edges[-1]], "times": times}


def _points(ask, rows, columns):
    limit = min(max(int(ask.get("limit") or 400), 1), MAX_POINTS)
    numeric = [scr_filters.FILTERS[k]["type"] == "range" for k in ask["fields"]]
    out = []
    cells = [rows.column(c) for c in columns]
    for t, *vals in zip(rows.tickers, *cells):
        if any(num and not _numbers([v]) for num, v in zip(numeric, vals)):
            continue
        out.append([t, *vals])
    if ask.get("largest") is not None:       # as many as fit, the largest first; without it, the list's own order
        at = ask["fields"].index(ask["largest"]) + 1
        out.sort(key=lambda p: -p[at])
    return {"points": out[:limit], "with_values": len(out), "blank": len(rows) - len(out)}


def _compare(a, b):
    left, right = a.tickers, b.tickers
    on_a, on_b = set(left), set(right)
    both = [t for t in left if t in on_b]
    only_a = [t for t in left if t not in on_b]
    only_b = [t for t in right if t not in on_a]
    return {"other_n": len(right),
            **{k: {"n": len(v), "tickers": v[:MAX_NAMES]} for k, v in (("both", both), ("only", only_a), ("only_other", only_b))}}


_EVERY_STOCK = {"filters": []}


def _wants_market(ask) -> bool:
    return ask.get("kind") == "groups" and bool(ask.get("of_all"))


def run_batch(asks, user_id=None, user=None) -> list:
    """An answer per question, in order: the answer, or the exception that question raised, so one bad question
    never empties the widgets beside it."""
    try:
        conn = snapshot_db.connect()
    except Exception:  # noqa: BLE001 -- logged once here, not once per question
        import logging
        logging.getLogger(__name__).exception("[screener] analysis could not open the snapshot database")
        return [AnalysisUnavailable() for _ in asks]
    try:
        overlay = query._overlay(conn, user)
        known = query._known_columns(conn)
        lists, planned = {}, []

        def about(spec, columns):
            held = lists.setdefault(list_key(spec), _List(spec))
            held.wants(columns)
            return held

        for ask in asks:
            try:
                cols = _columns(ask, known)
                planned.append((cols, about(ask.get("spec"), cols),
                                about(ask["other"], []) if ask.get("kind") == "compare" else None,
                                about(_EVERY_STOCK, cols[:1]) if _wants_market(ask) else None))
            except Exception as e:  # noqa: BLE001 -- one question
                planned.append(e)
        out = []
        for ask, plan in zip(asks, planned):
            if isinstance(plan, Exception):
                out.append(plan)
                continue
            cols, rows, other, market = plan
            try:
                for held in (rows, other, market):
                    if held is not None:
                        held.read(conn, overlay, user_id)
                kind = ask["kind"]
                body = (_number(ask, rows, cols) if kind == "number" else _groups(ask, rows, cols, market) if kind == "groups"
                        else _spread(ask, rows, cols) if kind == "spread" else _points(ask, rows, cols) if kind == "points"
                        else _compare(rows, other))
                out.append({"kind": kind, "n": len(rows), **body,
                            "snapshot_date": rows.snapshot["snapshot_date"], "snapshot": rows.snapshot})
            except Exception as e:  # noqa: BLE001 -- one question
                out.append(e)
        return out
    finally:
        conn.close()
