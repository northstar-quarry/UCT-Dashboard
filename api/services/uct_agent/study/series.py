"""Series references and their loading (design §2.1 seriesRef; DR-6 reuse).

  {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma" | [≤4 fields]}
  {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct", "params": {"n": 50}}

* `check_ref` is PURE: the dataset is registered in the catalog, is a series / panel, is ARMED (its inherited gates),
  the key matches the dataset's keys, every field is the dataset's own and DISPLAYABLE, a period is given exactly
  where the field takes one.
* `load` reads through the engines that already exist, never a provider:
    breadth.daily -> series_adapters (breadth) -> breadth_reads.sealed_series (finalized only)
    price.daily   -> series_adapters (technical: day_pct, rsi, …) and price_reads.daily_closes / daily_open_close
                     (close / open), a pure bars.db read
    cot.positioning, econ.series -> series_adapters (cot / econ)
  Each load runs under a bounded timeout: `fut.result(timeout)` stops the WAIT, not the read (a slow store read keeps
  running on its worker thread and its answer is discarded), so the study answers `unavailable/warming` on time. Then
  `today.finalize_rows` (developing bar dropped, closed era cut, staleness labelled), then the row cap.
* GAP DAYS (AUDIT S2b): a one-session change (price day_pct / gap_pct) is only a one-day change when the previous
  STORED session is the previous NYSE session. When a session is missing from the store, the next session's change
  would span more than one session: it is UNKNOWN (never an event) and the answer carries a note.
Values stay on the server.
"""
from __future__ import annotations

import concurrent.futures as cf
import re
from typing import Any, Optional

from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.ops import Table

MAX_FIELDS = 4
LOAD_TIMEOUT_S = 2.5
#: a row cap per field, applied AFTER the era cut (so a deep history is cut and stated, not refused): daily history
#: since the 2003 research floor is about 5,900 sessions
MAX_ROWS = 10000
#: fields whose value is a change from the PREVIOUS session (gap days make them span more than one)
ONE_SESSION_CHANGE = {("price.daily", "day_pct"), ("price.daily", "gap_pct")}
#: BREADTH THRUST (P3, 2026-12-04): breadth fields DERIVED here from two stored metrics of the same universe, point in
#: time (a session's value uses that session and, for the EMA, earlier sessions only). The EMA period bounds.
DERIVED_BREADTH = ("adv_share", "adv_share_ema")
EMA_MIN, EMA_MAX = 2, 50
_pool = cf.ThreadPoolExecutor(max_workers=2, thread_name_prefix="uct-study-load")
SERIES_GRAINS = ("series", "panel")


def fields_of(ref: dict) -> list:
    f = ref.get("field")
    return list(f) if isinstance(f, list) else [f]


def check_ref(ref: Any, *, single: bool = False) -> Optional[str]:
    from api.services.uct_agent.study import catalog
    if not isinstance(ref, dict) or not set(ref) <= {"ds", "key", "field", "params"} or "ds" not in ref:
        return "a series is {ds, key, field}"
    why = catalog.dataset_refusal(ref["ds"], gates=False)   # THE access check (the list), before any field is named
    if why == "unknown dataset":
        return "unknown series dataset"
    if why:
        return why
    spec = catalog.resolve(ref["ds"])
    if spec is None or spec.grain not in SERIES_GRAINS:
        return "unknown series dataset"
    if not catalog.available(spec):
        return f"{spec.member_source_name} isn't available for studies right now"
    key = ref.get("key") or {}
    if not isinstance(key, dict) or set(key) != {k["name"] for k in spec.keys}:
        return f"{ref['ds']} is keyed by {', '.join(k['name'] for k in spec.keys)}"
    for k in spec.keys:
        v = key[k["name"]]
        if "enum" in k and v not in k["enum"]:
            return f"{k['name']} must be one of {', '.join(k['enum'])}"
        if k.get("type") == "ticker":
            from api.services.market_intel import price_reads
            if not price_reads.normalize_symbol(v):
                return "that isn't a valid ticker symbol"
    fs = fields_of(ref)
    if not fs or len(fs) > (1 if single else MAX_FIELDS) or len(set(fs)) != len(fs):
        return "name one field" if single else f"name one to {MAX_FIELDS} fields"
    by_key = {f.key: f for f in spec.fields()}
    params = ref.get("params") or {}
    if not isinstance(params, dict) or not set(params) <= {"n"}:
        return "params is {n}"
    for f in fs:
        fd = by_key.get(f) if isinstance(f, str) else None
        if fd is None:
            return f"{ref['ds']} has no field {f!r}"
        if not catalog.displayable(fd.source or spec.source):
            return f"{fd.label} can't be shown to members"
        if fd.params and not isinstance(params.get("n"), int):
            return f"{fd.label} needs a period n"
        if not fd.params and "n" in params:
            return f"{fd.label} takes no period"
        if f == "adv_share_ema" and ref["ds"] == "breadth.daily" and not EMA_MIN <= params["n"] <= EMA_MAX:
            return f"the EMA period n is {EMA_MIN} to {EMA_MAX} sessions"
    return None


def adv_share(adv: list, dec: list) -> list:
    """[(session, advancers / (advancers + decliners))] where both are stored and their sum is positive."""
    d = dict(dec)
    out = []
    for s, a in adv:
        b = d.get(s)
        if a is None or b is None or a < 0 or b < 0 or a + b <= 0:
            continue
        out.append((s, a / (a + b)))
    return out


def ema_pit(rows: list, n: int, sessions: list) -> tuple:
    """(rows, warm-up count): the n-session EMA of `rows` [(session, value)] over the NYSE `sessions`, POINT IN TIME.
    A run of n consecutive stored sessions seeds it with their simple mean (on the n-th); then each session is
    alpha * value + (1 - alpha) * previous, alpha = 2 / (n + 1). A session missing from the store ENDS the run (never
    filled): the EMA restarts with a new seed after it. The warm-up = the stored sessions that only seed (n - 1 per run
    start), never a value, never an event."""
    vals = dict(rows)
    alpha, out, buf, cur, warm = 2.0 / (n + 1), [], [], None, 0
    for s in sessions:
        v = vals.get(s)
        if v is None:
            buf, cur = [], None
            continue
        if cur is None:
            buf.append(v)
            if len(buf) < n:
                warm += 1
                continue
            cur = sum(buf) / n
        else:
            cur = alpha * v + (1.0 - alpha) * cur
        out.append((s, cur))
    return out, warm


def _derived_breadth(key: dict, field: str, n) -> dict:
    parts = [_raw("breadth.daily", key, m, None) for m in ("advancing", "declining")]
    bad = next((p for p in parts if p.get("status") != "ok"), None)
    if bad is not None:
        return bad
    rows = adv_share(sorted(parts[0]["rows"]), sorted(parts[1]["rows"]))
    out = {"status": "ok", "rows": rows, "alignment": "session", "max_staleness_days": None}
    if field == "adv_share_ema":
        if not rows:
            return {**out, "warmup": 0}
        sessions = [d for d in T.calendar_through(rows[-1][0]) if d >= rows[0][0]]
        out["rows"], out["warmup"] = ema_pit(rows, n, sessions)
    return out


def load_keys(ref: dict) -> set:
    """The distinct dataset loads a ref costs (the ≤ 8 budget): one per (dataset, key, field, params)."""
    key = tuple(sorted((ref.get("key") or {}).items()))
    n = (ref.get("params") or {}).get("n")
    return {(ref["ds"], key, f, n) for f in fields_of(ref)}


def _adapter_spec(ds: str, key: dict, field: str, n) -> Optional[dict]:
    if ds == "breadth.daily":
        return {"kind": "breadth", "universe": key["universe"], "metric": field}
    if ds == "price.daily":
        return {"kind": "technical", "symbol": key["symbol"], "indicator": field, "period": n}
    if ds == "cot.positioning":
        return {"kind": "cot", "market": key["market"], "group": key["group"]}
    if ds == "econ.series":
        return {"kind": "econ", "symbol": field}
    return None


def _raw(ds: str, key: dict, field: str, n) -> dict:
    """One field as the normalized series: {"status", "rows": [(date, value)], "alignment", "max_staleness_days"}."""
    from api.services.market_intel import price_reads, series_adapters as sa
    if ds == "price.daily" and field in ("close", "open"):
        if field == "close":
            ps = price_reads.daily_closes(key["symbol"])
            if ps.get("status") != "ok":
                return ps
            rows = [(d, float(c)) for d, c in ps["closes"]]
        else:
            oc = price_reads.daily_open_close(key["symbol"])
            if oc.get("status") != "ok":
                return oc
            rows = [(d, float(o)) for d, o, _c in oc["rows"]]
        return {"status": "ok", "rows": rows, "alignment": "session", "max_staleness_days": None}
    if ds == "breadth.daily" and field in DERIVED_BREADTH:
        return _derived_breadth(key, field, n)
    spec = _adapter_spec(ds, key, field, n)
    desc, why = sa.describe(spec)
    if why:
        return why
    return sa.load(desc)


def load(ref: dict, *, now=None, timeout: Optional[float] = None) -> tuple:
    """(Table of type `series` with a date column and one column per field, None) or (None, {code, detail}).
    Each field's read is bounded by `timeout` (default LOAD_TIMEOUT_S, read at call time) and MAX_ROWS."""
    from api.services.uct_agent.study import catalog
    timeout = LOAD_TIMEOUT_S if timeout is None else timeout
    spec = catalog.resolve(ref["ds"])
    if spec is None:                                 # never loads a dataset the access check refuses
        return None, {"code": "dataset_unavailable", "detail": catalog.dataset_refusal(ref["ds"]) or "unknown dataset"}
    by_key = {f.key: f for f in spec.fields()}
    key = ref.get("key") or {}
    n = (ref.get("params") or {}).get("n")
    merged: dict = {}
    columns = [{"key": "date", "type": "date"}]
    align: dict = {}
    warmup: dict = {}
    info = None
    notes: list = []
    for f in fields_of(ref):
        fut = _pool.submit(_raw, ref["ds"], key, f, n)
        try:
            raw = fut.result(timeout=timeout)
        except cf.TimeoutError:
            return None, {"code": "warming", "detail": f"{spec.member_source_name} is still loading; try again shortly"}
        except Exception:  # noqa: BLE001
            return None, {"code": "read_failed", "detail": f"{spec.member_source_name} could not be read"}
        if raw.get("status") != "ok":
            return None, {"code": raw.get("reason") or "unavailable",
                          "detail": raw.get("detail") or f"{spec.member_source_name} isn't available"}
        rows, fi, fnotes = T.finalize_rows(ref["ds"], sorted(raw["rows"]), now)
        if fi is None:
            return None, {"code": "no_history", "detail": f"{spec.member_source_name} has no usable history"}
        if len(rows) > MAX_ROWS:
            return None, {"code": "too_many_rows", "detail": f"{spec.member_source_name} returned more history than a study reads"}
        if (ref["ds"], f) in ONE_SESSION_CHANGE:
            rows, spans = one_session_only(rows, fi["today"])
            if spans:
                fnotes = fnotes + [f"{spans} session(s) follow a session missing from the stored history; their change "
                                   "would span more than one session, so it is treated as unknown and is never an event"]
        info = fi if info is None else {**info, "today": min(info["today"], fi["today"]),
                                        "first": max(info["first"], fi["first"]),
                                        "behind": max(info["behind"], fi["behind"]), "stale": info["stale"] or fi["stale"]}
        notes += [x for x in fnotes + list(raw.get("notes") or []) if x not in notes]
        fd = by_key[f]
        # the catalog's own label (member display only: the model's handle keeps key / type / unit), with a period's N
        lab = re.sub(r"\bN\b", str(n), fd.label) if fd.params and isinstance(n, int) else fd.label
        columns.append({"key": f, "type": fd.type, "unit": fd.unit, "source": tuple(fd.source or spec.source),
                        "label": lab})
        align[f] = (raw.get("alignment") or "session", raw.get("max_staleness_days"))
        if isinstance(raw.get("warmup"), int):
            warmup[f] = {"n": n, "sessions": raw["warmup"]}
        for d, v in rows:
            merged.setdefault(d, {"date": d})[f] = v
    rows = [merged[d] for d in sorted(merged)]
    label = " · ".join(str(v) for v in key.values())
    # R4 2026-12-05: each dataset record names its series and its warm-up, so a truncated period names its cause
    wu = max((w["sessions"] for w in warmup.values() if isinstance(w.get("sessions"), int)), default=0)
    meta = {"datasets": {ref["ds"]: {**info, "member_source": spec.member_source_name, "label": label,
                                     **({"warmup": wu, "warmup_n": n} if wu else {})}},
            "member_sources": [spec.member_source_name], "align": align, "ds": ref["ds"], "key_label": label,
            "notes": notes, "as_of": None}
    if warmup:
        meta["warmup"] = warmup
    return Table(type="series", columns=columns, rows=rows, ordered=False,
                 sources=frozenset(c["source"] for c in columns[1:]), meta=meta), None


def one_session_only(rows: list, through: str) -> tuple:
    """(rows whose previous stored session IS the previous NYSE session, how many interior rows were not).

    The first row has no stored predecessor in view and is dropped too (not counted: it is the history's edge)."""
    cal = T.calendar_through(through)
    prev = {cal[i]: cal[i - 1] for i in range(1, len(cal))}
    kept, spans = [], 0
    for i, (d, v) in enumerate(rows):
        if i > 0 and prev.get(d) == rows[i - 1][0]:
            kept.append((d, v))
        elif i > 0:
            spans += 1
    return kept, spans


def values(t: Table, field: str) -> list:
    """[(date, value)] ascending for one column of a series table (unknown cells left out)."""
    return [(r["date"], r[field]) for r in t.rows if r.get(field) is not None]
