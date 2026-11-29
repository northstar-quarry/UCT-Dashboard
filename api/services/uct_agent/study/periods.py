"""Reading company results period by period (fundamentals.quarterly / fundamentals.annual), HELD ONLY.

`load(ds, symbol, fields)` returns one company's periods for the named fields, from ONE source (the fields' own):

* Financial statements: the copy `financial_statements` already holds, in its process cache (`cache`, key
  `fin_stmts_v2::SYM`) or its disk store (`fundamentals_snapshot_store`, a local SQLite read). NEVER
  `get_statements` (a miss there builds from the provider) and never `_schedule_refresh`. A copy past its refresh
  window is still served, labelled; nothing refreshes it from here.
* SEC filings: `fundamentals_pit.serving_held.held_series` (data wave 16): the PIT service's own cache entries under
  its own expiry, never a download. While the route's switch FUNDAMENTALS_PIT_ENABLED is off, nothing is read.

Every read is bounded: `fut.result(timeout)` on the study load pool (study/series.py), then a row cap.
Nothing is filled: a period the source does not carry is absent, a field it does not carry is None and listed.

* RESTATEMENTS (SEC): the store keeps every value as it was filed. A period's value is the one filed LAST (latest
  known), its `filed` date is that filing's, and `restated` is true when an earlier filing gave a different value.
* LICENSING PER SERVED SOURCE: the statements copy names its own source (`meta.source`). FMP is (fmp,
  fundamentals) LA; a Yahoo Finance copy is (yahoo, fundamentals), unregistered, U: refused, never shown.
* FRESHNESS: "today" is the newest period end held; `stale` past the statements kind's own STALE_AFTER_DAYS.
Values stay on the server; logs carry no value.
"""
from __future__ import annotations

import concurrent.futures as cf
import math
import os
from datetime import date, datetime, timezone
from typing import Optional

from api.services.uct_agent.study.datasets import fundamentals as F

PIT_ENABLED_ENV = "FUNDAMENTALS_PIT_ENABLED"
MAX_PERIODS_HELD = 200
SEC_WORD, STATEMENTS_WORD = "sec", "statements"
MEMBER_SOURCE = {STATEMENTS_WORD: "UCT financial statements", SEC_WORD: "UCT fundamentals from SEC filings"}
#: financial_statements `meta.source` -> the licensing key of what was actually served
_SERVED = {"FMP": F.STATEMENTS_SOURCE, "Yahoo Finance": ("yahoo", "fundamentals")}

NOTE_NO_FILING_DATE = "the financial statements source gives no filing date, so each period is dated by its period end"
NOTE_LATEST_KNOWN = ("each period shows its latest filed figure; a period marked restated was changed by a later "
                     "filing, and growth is computed from the latest figures")
NOTE_STATEMENTS_LATEST = "the financial statements source keeps only its latest figures, so restatements are not flagged"
NOTE_REFRESH_DUE = "the stored financial statements are past their refresh window; they are shown as stored"


def _err(code: str, detail: str) -> tuple:
    return None, {"code": code, "detail": detail}


def source_of(fields: list) -> Optional[str]:
    """The one source the fields belong to (`sec` or `statements`), or None when they mix."""
    kinds = {SEC_WORD if f.startswith(F.SEC_PREFIX) else STATEMENTS_WORD for f in fields}
    return next(iter(kinds)) if len(kinds) == 1 else None


def _num(v) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _day(v) -> Optional[str]:
    s = str(v or "")[:10]
    try:
        return date.fromisoformat(s).isoformat()
    except ValueError:
        return None


# ── held reads (seams: tests patch these two, nothing else) ───────────────────────────────────────────────────

def held_statements(symbol: str) -> Optional[dict]:
    """The statements payload financial_statements HOLDS for `symbol` (memory, then its disk store), or None.
    Never builds, never refreshes. Returns {"payload", "age", "ttl"} (age/ttl None for a memory hit)."""
    from api.services import financial_statements as fs
    from api.services import fundamentals_snapshot_store as snap
    from api.services.cache import cache
    hit = cache.get(f"{fs._KIND}::{symbol}")
    if isinstance(hit, dict):
        return {"payload": hit, "age": None, "ttl": None}
    stored = snap.get(fs._KIND, symbol)
    if stored is None:
        return None
    payload, age, ttl = stored
    return {"payload": payload, "age": age, "ttl": ttl} if isinstance(payload, dict) else None


def held_sec(symbol: str, series: list) -> tuple:
    """(answer, how) from the PIT service's held entries only (wave 16's reader). `how`: held | no_data | not_held."""
    try:
        from api.services.fundamentals_pit import serving_held
    except ModuleNotFoundError:
        return None, "not_held"
    return serving_held.held_series(symbol, series)


# ── normalisation ─────────────────────────────────────────────────────────────────────────────────────────────

def fiscal_label(period_end: str, fye_mmdd: Optional[str], period_type: str) -> Optional[str]:
    """"FY{y} Q{n}" / "FY{y}" from the company's fiscal year end (MM-DD), or None when it is not known (never guessed).
    The fiscal year is named by the calendar year it ends in; quarters count from the month after the year end."""
    try:
        d = date.fromisoformat(period_end)
        fm = int(str(fye_mmdd)[:2])
    except (TypeError, ValueError):
        return None
    if not 1 <= fm <= 12:
        return None
    after = (d.month - fm) % 12
    fy = d.year if d.month <= fm else d.year + 1
    if period_type == "annual":
        return f"FY{fy}" if after == 0 else None
    q = 4 if after == 0 else -(-after // 3)
    return f"FY{fy} Q{q}"


def _statement_periods(payload: dict, fields: list, period_type: str) -> tuple:
    """[{period_end, fiscal_period, values}] newest last, plus the fields the copy carries no value for."""
    keys = dict(F.statement_keys())
    by_period: dict = {}
    for stmt in ("income", "balance", "cashflow"):
        block = payload.get(stmt) if isinstance(payload.get(stmt), dict) else {}
        for r in block.get(period_type) or []:
            if not isinstance(r, dict) or not _day(r.get("period")):
                continue
            p = by_period.setdefault(r["period"][:10], {"reported": _day(r.get("reported_period")), "values": {}})
            vals = r.get("values") if isinstance(r.get("values"), dict) else {}
            for k, v in vals.items():
                if keys.get(k) == stmt:
                    p["values"].setdefault(k, _num(v))
    fye = (payload.get("meta") or {}).get("fiscal_year_end")
    rows = []
    for period in sorted(by_period):
        p = by_period[period]
        vals = {}
        for f in fields:
            if f in F.MARGINS:
                num, den = (p["values"].get(k) for k in F.MARGINS[f])
                vals[f] = None if num is None or den is None or den == 0 else num / den * 100.0
            else:
                vals[f] = p["values"].get(f)
        rows.append({"period_end": p["reported"] or period, "fiscal_period": fiscal_label(period, fye, period_type),
                     "values": vals})
    carried = [f for f in fields if any(r["values"][f] is not None for r in rows)]
    return rows, [f for f in fields if f not in carried]


def _eff_day(t) -> Optional[str]:
    if isinstance(t, bool) or not isinstance(t, (int, float)) or t <= 0:
        return None
    return datetime.fromtimestamp(float(t), tz=timezone.utc).date().isoformat()


def sec_periods(metrics: dict, fields: list) -> list:
    """[{period_end, filed, restated, values}] newest last. Per period and field: the value filed LAST wins;
    `restated` when an earlier filing for that period gave a different value; `filed` the latest filing used."""
    by_period: dict = {}
    for f in fields:
        pts = metrics.get(f[len(F.SEC_PREFIX):]) or []
        per: dict = {}
        for p in pts:
            if not isinstance(p, (list, tuple)) or len(p) < 3:
                continue
            eff, pe = _eff_day(p[0]), _day(p[2])
            if eff is None or pe is None:
                continue
            per.setdefault(pe, []).append((float(p[0]), _num(p[1]), eff))
        for pe, vs in per.items():
            vs.sort(key=lambda x: x[0])
            last = vs[-1]
            row = by_period.setdefault(pe, {"period_end": pe, "filed": None, "restated": False, "values": {}})
            row["values"][f] = last[1]
            known = {v for _t, v, _d in vs if v is not None}
            row["restated"] = row["restated"] or len(known) > 1
            row["filed"] = max(x for x in (row["filed"], last[2]) if x)
    rows = [by_period[k] for k in sorted(by_period)]
    for r in rows:
        for f in fields:
            r["values"].setdefault(f, None)
    return rows


# ── the loader ────────────────────────────────────────────────────────────────────────────────────────────────

def _info(rows: list, period_type: str, member_source: str, now: datetime, filed: Optional[str]) -> dict:
    from api.services.uct_agent.marketdata import statements as kind
    newest = rows[-1]["period_end"]
    age = (now.date() - date.fromisoformat(newest)).days
    return {"today": newest, "first": rows[0]["period_end"], "basis": "final", "behind": 0,
            "stale": age > kind.STALE_AFTER_DAYS, "today_et": now.date().isoformat(), "period_type": period_type,
            "filed": filed, "member_source": member_source}


def _read(ds: str, symbol: str, fields: list, now: datetime) -> tuple:
    from api.services.uct_agent.study import catalog
    period_type = F.PERIOD_TYPE[ds]
    src = source_of(fields)
    notes: list = []
    if src == SEC_WORD:
        if os.environ.get(PIT_ENABLED_ENV, "0") != "1":
            return _err("switched_off", "SEC point-in-time fundamentals are switched off on this server; that is not "
                                        "the same as no data")
        ans, how = held_sec(symbol, [f[len(F.SEC_PREFIX):] for f in fields])
        if how == "no_data":
            return _err("no_data", f"UCT's SEC fundamentals hold no filings for {symbol}")
        if how != "held" or not isinstance(ans, dict):
            return _err("not_held", f"{symbol}'s SEC fundamentals are not held on this server right now, and a study "
                                    "never downloads them; open the company's fundamentals in UCT, then ask again")
        rows = sec_periods(ans.get("metrics") or {}, fields)
        missing = [F.SEC_PREFIX + s for s in ans.get("missing") or [] if F.SEC_PREFIX + s in fields]
        if ans.get("withheld_split_sensitive"):
            notes.append("per-share values that depend on the split history are withheld for this company")
        if any(r["restated"] for r in rows):
            notes.append(NOTE_LATEST_KNOWN)
        served = F.SEC_SOURCE
        filed = max((r["filed"] for r in rows if r["filed"]), default=None)
    else:
        held = held_statements(symbol)
        if held is None:
            return _err("not_held", f"{symbol}'s financial statements are not held on this server right now, and a "
                                    "study never fetches them; open the company's Financials in UCT, then ask again")
        payload = held["payload"]
        if payload.get("error"):
            return _err("no_data", f"no financial statements are held for {symbol}")
        served = _SERVED.get((payload.get("meta") or {}).get("source"), ("unknown", "fundamentals"))
        rows, missing = _statement_periods(payload, fields, period_type)
        notes += [NOTE_NO_FILING_DATE, NOTE_STATEMENTS_LATEST]
        if held["age"] is not None and held["ttl"] is not None and held["age"] > held["ttl"]:
            notes.append(NOTE_REFRESH_DUE)
        filed = None
    if not catalog.displayable(served):
        return _err("not_licensed", f"{symbol}'s held statements come from a source UCT can't show in research answers")
    rows = [r for r in rows if r["period_end"] <= now.date().isoformat()]
    if not rows:
        return _err("no_history", f"no {period_type} periods are held for {symbol}")
    if len(rows) > MAX_PERIODS_HELD:
        return _err("too_many_rows", "the source returned more periods than a study reads")
    return {"rows": rows, "missing": missing, "notes": notes, "served": served, "source_word": src,
            "info": _info(rows, period_type, MEMBER_SOURCE[src], now, filed)}, None


def load(ds: str, symbol: str, fields: list, *, now: Optional[datetime] = None, timeout: Optional[float] = None) -> tuple:
    """(record, None) or (None, {code, detail}). One company, one source, bounded by `timeout` (series.LOAD_TIMEOUT_S)."""
    from api.services.uct_agent.study import series as S
    from api.services.uct_agent.study import today as T
    now = now or T.now_et()
    timeout = S.LOAD_TIMEOUT_S if timeout is None else timeout
    if ds not in F.PERIOD_TYPE or source_of(fields) is None:
        return _err("bad_read", "a period read names one dataset and fields of one source")
    fut = S._pool.submit(_read, ds, symbol, list(fields), now)
    try:
        return fut.result(timeout=timeout)
    except cf.TimeoutError:
        return _err("warming", "company results are still loading; try again shortly")
    except Exception:  # noqa: BLE001 — a read that breaks is an honest failure, never a crash
        return _err("read_failed", "company results could not be read")
