"""One Screener metric over time, for a few stocks and their group: what the Terminal's METR panel draws.

Every value is read from the screener's HISTORY ARCHIVE (`screener/asof_archive.py`: one file per market session since
2006), never computed here. Two sets of columns share one store (`screener_series`: one panel per column and year):

  * `screener_series.READS`, the columns a formula reads. That module indexes them; this one only reads them.
  * `COLUMNS` below, the ones a chart wants and no formula read needs (a formula has its own words for price, volume
    and filings). This module indexes them, under the same keys but with its OWN progress record (`MANIFEST_KEY`), so
    the formula vocabulary and its index never change with this list.

⭐ PROGRESS IS KEPT PER COLUMN AND YEAR, so a column added to `COLUMNS` later gets its whole history: a year that lacks it
is read again for that column only. The newest year goes first, so a new column is useful at once.

⛔ A value sits on THE SESSION IT DESCRIBES (the Screener shows it the next morning). That is right for a member reading a
picture and wrong for a signal: a formula or a test must read `screener_series`, which places it a session later.
⛔ A session with no value stays a gap. A column an old session does not hold begins later, and the answer says when.
⛔ THE GROUP IS TODAY'S: the median of the companies in that industry or sector now, not of those in it at the time.
⛔ A REBUILT DAY'S MONEY IS SETTLED AS IT IS READ, by the past-day scan's own rule (`screener/asof_money.py`): the archive set
every filing against that day's price, also one in another currency (TSMC at 0.98 times earnings) or one that counts another
share than the one listed (Diageo at $243 billion). What that rule asks of a stock's filings no panel holds: it is worked out
on one day of each half-year, from that day's whole file, and holds between them (`_through`; Danaher at $26 billion until
October 2023, at $175 billion the month after).
⛔ A LOST NIGHT IS NO REBUILT DAY: what no price gives comes from the night that answers for it (`asof_archive.night_for`).
"""
from __future__ import annotations

import json
import logging
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional

import numpy as np

from api.services import screener_series as store

_log = logging.getLogger("metric_history")

MANIFEST_KEY = store.SHARED_MANIFEST_KEY           # (12-27: the formula reads it indexes are read from it there)

#: Columns indexed here. ⛔ Nothing per share and no share count: the archive keeps those as traded, so a split would draw
#: a cliff that never happened.
#: `BY_PRICE`: worked out from prices and volume alone, so a rebuilt day has them exactly.
BY_PRICE = (
    # strength and trend
    "mansfield", "clenow_score", "chg_pct_1m", "chg_pct_3m", "chg_pct_6m", "chg_pct_1y",
    "dist_52w_high_pct", "dist_52w_low_pct", "pct_vs_ema21", "pct_vs_sma50", "pct_vs_sma200", "atr_ext_sma50", "rsi14",
    # volatility and volume
    "atr_pct", "adr_pct", "hv_20", "hv_60", "vol_ratio", "vol_updown_ratio", "dollar_vol_30d",
    "up_capture_1y", "down_capture_1y",
)
COLUMNS = (
    "rs_rank", *BY_PRICE,
    # valuation
    "market_cap", "pe_ttm", "ps", "pb", "p_fcf", "fcf_yield", "dividend_yield", "ev_ebitda", "ev_sales",
    # growth and quality
    "eps_growth", "rev_growth", "eps_past_5y_growth", "sales_past_5y_growth", "gross_margin", "op_margin", "net_margin",
    "roe", "roa", "roic", "income_quality", "asset_turnover", "payout_ratio", "shares_chg_1y", "debt_to_equity",
    "current_ratio",
    # analysts, reports and short interest
    "pt_upside_pct", "eps_rev_net_30d", "post_earn_drift_5d", "short_float_pct", "short_ratio",
)
#: `READS` columns that make no picture over time: calendar facts, memberships, counts of years, price levels, yes / no.
NOT_DRAWN = frozenset({
    "seas_month_avg", "seas_month_up_pct", "seas_month_years", "days_to_lockup", "index_sp500", "index_ndx", "stage2",
    "stage4", "pattern_engine_dir", "pattern_engine_vcp", "pattern_engine_flat_base", "base_pivot_px",
    "base_relation_count", "rrg_quadrant", "earnings_setup_grade", "insider_cluster_days",
})

MAX_SYMBOLS = 5
GROUPS = ("industry", "sector")
#: A group's median needs this many companies with a value on the day; fewer is a gap.
GROUP_MIN = 5
SPANS = {"6M": 0.5, "1Y": 1, "2Y": 2, "5Y": 5, "10Y": 10, "20Y": 20, "HISTORY": None}
#: Longer than this is drawn on each week's last session.
DAILY_YEARS = 2


class HistoryRefused(ValueError):
    """The question cannot be answered; the message is for the member."""


def drawn_columns() -> List[str]:
    return [c for c in store.READS if c not in NOT_DRAWN] + list(COLUMNS)


def indexed_columns() -> List[str]:
    """What this job indexes: the chart's columns above, then the formula reads it indexes for `screener_series`
    (`SHARED_READS`: one indexer per column, and this record is the one kept per column and year)."""
    return [*COLUMNS, *(c for c in store.SHARED_READS if c not in COLUMNS)]


# ── the index (the worker) ────────────────────────────────────────────────────────────────────────────────────────────

def _empty() -> dict:
    return {"version": 1, "years": {}, "panels": {}, "begins": {}, "updated": None}


def _index_year(year: int, columns: List[str], sessions: List[int], keep: bool, load: Callable[[int], Any],
                upload: bool, m: dict) -> set:
    """Write `sessions` of one year into those columns' panels; returns the sessions that could not be read. `keep`: the
    panel's other sessions stay (a new night); else it is written afresh (a new column)."""
    failed: set = set()
    for g in range(0, len(columns), store.COLUMN_GROUP):
        group = columns[g:g + store.COLUMN_GROUP]
        old: Dict[str, Any] = {}
        if keep:
            for col in group:
                key = store.panel_key(col, year)
                raw = store._read_local(key) or (store._r2_get(key) if upload else None)
                if raw:
                    old[col] = store.Panel(raw)
                elif str(year) in (m["panels"].get(col) or {}):
                    # published before and unreadable now: writing would drop every other session of the year
                    raise RuntimeError(f"panel {key} could not be read back")
        days = {c: sorted(set(old[c].sessions if c in old else []) | set(sessions)) for c in group}
        rows: Dict[str, Dict[str, np.ndarray]] = {c: {} for c in group}
        for c, p in old.items():
            at = np.array([days[c].index(s) for s in p.sessions], dtype=np.int64)
            for t, arr in p.rows().items():
                full = np.full(len(days[c]), np.nan, dtype=np.float32)
                full[at] = arr
                rows[c][t] = full
            for s in sessions:                       # a republished session: its old values go
                i = days[c].index(s)
                for full in rows[c].values():
                    full[i] = np.nan
        for s in sessions:
            sess = load(s)
            if sess is None:
                failed.add(s)
                continue
            for c in group:
                vals = sess.col(c)
                if not isinstance(vals, np.ndarray):
                    continue
                i = days[c].index(s)
                for j in np.flatnonzero(np.isfinite(vals)):
                    t = sess.tickers[j]
                    if t not in rows[c]:
                        rows[c][t] = np.full(len(days[c]), np.nan, dtype=np.float32)
                    rows[c][t][i] = vals[j]
        for c in group:
            if not rows[c]:
                continue
            key = store.panel_key(c, year)
            data = store.encode_panel(c, year, days[c], rows[c])
            store._write_local(key, data)
            if upload and not store._r2_put(key, data, "application/octet-stream"):
                raise RuntimeError(f"metric history panel {key} upload failed")
            m["panels"].setdefault(c, {})[str(year)] = time.time()
            first = min(int(np.argmax(np.isfinite(r))) for r in rows[c].values() if np.isfinite(r).any())
            m["begins"][c] = min(int(m["begins"].get(c) or 99999999), days[c][first])
    return failed


def update(load: Optional[Callable[[int], Any]] = None, sessions: Optional[Iterable[int]] = None,
           at_map: Optional[Mapping[int, float]] = None, *, upload: bool = True,
           columns: Optional[Iterable[str]] = None, seconds: Optional[float] = None) -> dict:
    """Bring every year of every column up to date, newest year first; the record is saved after each year, so a stopped
    pass resumes. `seconds`: start no further year after that long."""
    from api.services.screener import asof_archive
    load = load or store._load_once
    if sessions is None:
        sessions = asof_archive.available_sessions(force=True)
        at_map = dict(asof_archive._AVAIL.get("at_map") or {})
    at_map = {int(k): float(v or 0.0) for k, v in (at_map or {}).items()}
    columns = list(indexed_columns() if columns is None else columns)
    by_year: Dict[int, List[int]] = {}
    for s in sorted(int(x) for x in sessions):
        by_year.setdefault(s // 10000, []).append(s)
    m = _manifest_for_writing(upload)
    began, wrote, left = time.time(), 0, 0
    for year in sorted(by_year, reverse=True):
        rec = m["years"].get(str(year)) or {"columns": [], "sessions": {}}
        held = [c for c in columns if c in rec["columns"]]
        added = [c for c in columns if c not in rec["columns"]]
        fresh = [s for s in by_year[year]
                 if str(s) not in rec["sessions"] or at_map.get(s, 0.0) > float(rec["sessions"][str(s)] or 0.0)]
        if not added and not (fresh and held):
            continue
        if seconds is not None and time.time() - began > seconds:
            left += 1
            continue
        now = time.time()
        failed = _index_year(year, held, fresh, True, load, upload, m) if held and fresh else set()
        failed |= _index_year(year, added, by_year[year], False, load, upload, m) if added else set()
        # a session that could not be read is asked for again next time, by every column
        rec["sessions"].update({str(s): now for s in fresh})
        if added:
            # ⛔ a session's time is WHEN ITS FILE WAS FIRST READ HERE (a formula read places the newest sessions by
            # it, `screener_series.knowable_session`): a column added later reads the same unchanged file, so the time
            # stands; stamping the whole year "now" would draw last week's values on today's bar
            for s in by_year[year]:
                rec["sessions"].setdefault(str(s), now)
        for s in failed:
            rec["sessions"].pop(str(s), None)
        rec["columns"] = [*rec["columns"], *added]
        m["years"][str(year)] = rec
        m["updated"] = time.time()
        data = json.dumps(m, sort_keys=True).encode()
        store._write_local(MANIFEST_KEY, data)
        if upload and not store._r2_put(MANIFEST_KEY, data, "application/json"):
            raise RuntimeError("metric history manifest upload failed")
        wrote += 1
        left += bool(failed)
    _forget()
    return {"years": wrote, "left": left}


def _manifest_for_writing(upload: bool) -> dict:
    """⛔ A record that exists and cannot be read now stops the pass: a pass that began again from nothing would be only
    slow, but one that saved an empty record would hide every panel already published."""
    if upload:
        from api.services.screener import asof_archive
        raw, read = asof_archive._r2_get_checked(MANIFEST_KEY)
        if not read:
            raise RuntimeError("the metric history record could not be read")
    else:
        raw = store._read_local(MANIFEST_KEY)
    return store._parse_manifest(raw) or _empty()


PASS_SECONDS = 2 * 3600.0


def start_worker_job(boot_delay: float = 1800.0) -> bool:
    """After the formula index's own first pass, then on its schedule. The pass is a child process, so its memory goes
    back; the switch is that index's (`SCREENER_SERIES_INDEX_ENABLED`)."""
    if not store.enabled():
        return False

    def loop():
        import subprocess
        import sys
        time.sleep(boot_delay)
        while True:
            try:
                p = subprocess.run([sys.executable, "-m", "api.services.metric_history", "--update"],
                                   capture_output=True, text=True, timeout=PASS_SECONDS + 3600)
                _log.info("[metric-history] pass %s: %s", p.returncode,
                          (p.stdout or p.stderr or "").strip()[-300:])
            except Exception as exc:  # noqa: BLE001 -- the schedule outlives any surprise
                _log.warning("[metric-history] pass failed (%s)", type(exc).__name__)
            time.sleep(store.INTERVAL_S)
    from api.services import bars_cpu_pin
    threading.Thread(target=bars_cpu_pin.bg(loop), daemon=True, name="metric-history").start()
    return True


# ── the reads (the web) ───────────────────────────────────────────────────────────────────────────────────────────────

_MANIFEST: dict = {"at": 0.0, "m": None}
_GROUP_CACHE: Dict[tuple, dict] = {}
#: {(session, when its copy was published): `_factors` of it}, of the stocks that need any.
_FACTORS: Dict[tuple, tuple] = {}
_LOCK = threading.Lock()


def _forget() -> None:
    with _LOCK:
        _MANIFEST["at"], _MANIFEST["m"] = 0.0, None
        _GROUP_CACHE.clear()
        _FACTORS.clear()


def _own_manifest() -> dict:
    now = time.time()
    with _LOCK:
        if _MANIFEST["m"] is not None and now - _MANIFEST["at"] < store.MANIFEST_TTL_S:
            return _MANIFEST["m"]
    m = store._parse_manifest(store._r2_get(MANIFEST_KEY)) or store._parse_manifest(store._read_local(MANIFEST_KEY)) \
        or _MANIFEST["m"] or _empty()
    with _LOCK:
        _MANIFEST["at"], _MANIFEST["m"] = now, m
    return m


def _panels_of(column: str) -> dict:
    """{panels: {year: published}, begins} for either set."""
    m = store.manifest() if column in store.READS else _own_manifest()
    return {"panels": {int(y): float(at or 0.0) for y, at in (m["panels"].get(column) or {}).items()},
            "begins": m["begins"].get(column)}


def catalog() -> dict:
    """Every metric that can be drawn now and the day its history begins. A column not indexed yet is not offered."""
    out = []
    for c in drawn_columns():
        got = _panels_of(c)
        if got["panels"] and got["begins"]:
            out.append({"key": c, "begins": store._iso(got["begins"])})
    return {"columns": out, "max_symbols": MAX_SYMBOLS, "groups": list(GROUPS), "spans": list(SPANS)}


def _group_members(symbol: str, kind: str) -> tuple:
    """(name, tickers) of the industry or sector `symbol` is in today; (None, []) when it has none."""
    from api.services.screener import snapshot_db
    if kind not in GROUPS:                       # `kind` is a column name below
        raise HistoryRefused("A group is an industry or a sector.")
    with snapshot_db.connect() as conn:
        got = conn.execute(f"SELECT {kind} FROM screener_rows WHERE ticker=?", (symbol,)).fetchone()
        name = got[0] if got else None
        if not name:
            return None, []
        return name, [r[0] for r in conn.execute(f"SELECT ticker FROM screener_rows WHERE {kind}=?", (name,))]


def _weekly(days: List[int]) -> List[int]:
    """The place of each ISO week's last session."""
    weeks = [date(d // 10000, d // 100 % 100, d % 100).isocalendar()[:2] for d in days]
    return [i for i, w in enumerate(weeks) if i + 1 == len(weeks) or weeks[i + 1] != w]


def _read(column: str, since: int) -> tuple:
    """(the sessions held from that year on, `line(ticker)`: its value on each of them, NaN where the archive has none)."""
    from api.services.screener import asof_archive
    held = _panels_of(column)["panels"]
    wanted = sorted(y for y in held if y >= since // 10000)
    with ThreadPoolExecutor(max_workers=6) as pool:
        panels = list(pool.map(lambda y: store._panel(column, y, held[y]), wanted))
    if any(p is None for p in panels):
        raise RuntimeError(f"a {column} panel could not be read")      # a missing year is a failure, never a gap
    days = [s for p in panels for s in p.sessions]
    at, kept = {s: i for i, s in enumerate(days)}, asof_archive.kept_sessions()
    lost = [(i, at[near]) for i, s in enumerate(days) for near in (asof_archive.night_for(s, kept),) if near in at]
    exact = column in BY_PRICE or column == "accdis" or column.startswith("factor_")

    def line(ticker: str) -> np.ndarray:
        parts = [(p.row(ticker), len(p.sessions)) for p in panels]
        out = np.concatenate([np.full(n, np.nan, dtype=np.float32) if r is None else r for r, n in parts]) \
            if parts else np.array([], dtype=np.float32)
        for i, near in lost:
            if np.isfinite(out[near]) and not (exact and np.isfinite(out[i])):
                out[i] = out[near]
        return out
    return days, line


def _settle(column: str, days: List[int], lines: Dict[str, np.ndarray], since: int = 0, counts: bool = True) -> List[str]:
    """Correct a money column's lines ({ticker: its value on each day}) in place, as a past-day scan corrects its rows; what
    there is to say of it comes back. `counts`: also look at the count of shares behind each value (a median needs no such
    care: a few companies a day are off)."""
    from api.services.screener import asof_archive, asof_money, asof_scan
    if column not in asof_money.MONEY:
        return []
    known, kept = asof_scan._today_statics(lines), asof_archive.kept_sessions()
    rebuilt = np.array([d < min(kept, default=math.inf) for d in days], dtype=bool)
    abroad = [t for t in lines if column in asof_money.FILED and asof_money.CURRENCY in known.get(t, {})]
    for t in abroad:
        lines[t][rebuilt] = np.nan
    if not counts:
        return []
    ours = [t for t in lines if t not in abroad and asof_money.SHARES in known.get(t, {})]
    others = [t for t in ours if column in asof_money.OF_THE_COUNT | {"market_cap"} or asof_money.RECEIPT in known[t]]
    sized = lines if column == "market_cap" or not others else _on(days, others, *_read("market_cap", since))
    closes, recounted = asof_scan._closes(others, days), False
    paid = _paid_over(days, rebuilt, [t for t in others if asof_money.RECEIPT in known[t]])
    record = [t for t in others if any(t in told for told in (asof_money.REPORTED, asof_money.held(), asof_money.mergers(), asof_money.covers()))]
    worth, held = _on_record(days, rebuilt, record, closes, known, since), {t: (lines[t].copy(), sized[t].copy()) for t in record}
    for t, by in _through(column, days, rebuilt, [t for t in ours if asof_money.RECEIPT not in known[t]], sized, closes).items():
        lines[t] = lines[t] * by
    for t in (t for t in others if asof_money.FUND not in known[t]):
        for i in np.flatnonzero(rebuilt & np.isfinite(sized[t])):
            close = closes.get((t, days[i]))
            value = asof_money.recounted(t, float(sized[t][i]), [close * by for by in paid.get(t, (1.0,))] if close else (), known[t])
            if value is not None:
                lines[t][i], recounted = (value, True) if column == "market_cap" else (np.nan, recounted)
    for t, right in worth.items():                                        # by the day, as the scan's: a merger is no half-year's matter
        (was, size), receipt = held[t], asof_money.RECEIPT in known[t]
        for i in np.flatnonzero(np.isfinite(right)):
            if asof_money._near(right[i], size[i], asof_money.within(t, days[i])) or column != "market_cap" and asof_money.just_merged(t, days[i]) \
                    and not asof_money.reported(t, days[i], ()):
                lines[t][i] = was[i]
            elif column == "market_cap":
                lines[t][i], recounted = right[i], True
            else:
                lines[t][i] = np.nan if receipt else was[i] * asof_money._by(size=right[i] / size[i]).get(column, 1.0)
    standing = {}
    for t in ours if column == "market_cap" else ():                      # a gap between two values stays one
        held = np.flatnonzero(rebuilt & np.isfinite(lines[t]))
        for i in np.flatnonzero(rebuilt)[np.flatnonzero(rebuilt) > (held[-1] if held.size else -1)]:
            if asof_money.stands_in(days[i], known[t]) and closes.get((t, days[i])):
                standing.setdefault(t, {})[i] = closes[t, days[i]] * known[t][asof_money.SHARES]
    doubted = [t for t, sizes in standing.items() if asof_money.LARGE not in known[t] and max(sizes.values()) > asof_money.WITNESSED]
    traded, splits = (_on(days, doubted, *_read("dollar_vol_30d", since)), asof_money._declared(doubted)) if doubted else ({}, {})
    for t, sizes in standing.items():
        for i, size in sizes.items():
            close = closes[t, days[i]]
            price = close * math.prod(ratio for day, ratio in splits.get(t) or () if day > days[i])
            if t not in traded or asof_money.believable(size, traded[t][i], price, close, known[t]):
                lines[t][i], recounted = size, True
    said = [asof_money.COUNT_NOTE] if recounted else []
    named = [t for t in abroad if np.isfinite(lines[t]).any()]
    if named:
        who = ", ".join(named[:-1]) + " and " * (len(named) > 1) + named[-1]
        first = date.fromisoformat(store._iso(min(kept)))
        said.append(f"{who} report{'s' * (len(named) == 1)} in another currency, so this metric is only held "
                    f"since {first:%b} {first.day}, {first.year}.")
    return said


FILES_AT_ONCE = 4


def _marks(days: List[int], rebuilt: np.ndarray) -> List[int]:
    """The last rebuilt day of each half-year, by its place among `days`."""
    return sorted({(d // 10000, d // 100 % 100 > 6): i for i, d in enumerate(days) if rebuilt[i]}.values())


def _paid_over(days: List[int], rebuilt: np.ndarray, receipts: List[str]) -> Dict[str, set]:
    """{ticker: how many times the chart's the price paid was, 1 and what it was on any of the `_marks`}, of these receipts."""
    out = {}
    for _by, over in _factors([days[i] for i in _marks(days, rebuilt)]).values() if receipts else ():
        for t in over.keys() & set(receipts):
            out.setdefault(t, {1.0}).add(over[t])
    return out


def _on_record(days: List[int], rebuilt: np.ndarray, tickers: List[str], closes: Mapping[tuple, float], known: dict, since: int = 0) -> Dict[str, np.ndarray]:
    """{ticker: what the company was worth on each rebuilt day by its own reports and mergers (`asof_money.recorded`)}, nan on a
    day they say nothing of. A receipt at the price paid, as the last rebuilt day of that half-year has it over the chart's. On days
    before the chart begins (the ticker was another company's) at the price the day's own row has."""
    from api.services.screener import asof_money
    marks, splits = _marks(days, rebuilt), asof_money._declared(tickers) if tickers else {}
    over = _factors([days[i] for i in marks]) if any(asof_money.RECEIPT in known[t] for t in tickers) else {}
    out, bare = {t: np.full(len(days), np.nan) for t in tickers}, {}
    for t in tickers:
        for i in np.flatnonzero(rebuilt):
            close, shares = closes.get((t, days[i])), asof_money.recorded(t, days[i], splits.get(t))
            if close and shares:
                mark = days[next(m for m in marks if m >= i)]
                out[t][i] = close * shares * (over[mark][1].get(t, 1.0) if mark in over else 1.0)
            elif shares:
                bare.setdefault(t, {})[i] = shares
    paid = _on(days, list(bare), *_read("price", since)) if bare else {}
    for t, by_day in bare.items():
        for i, shares in by_day.items():
            out[t][i] = asof_money.on_todays(float(paid[t][i]), None, splits.get(t), days[i])[-1] * shares
    return out


def _factors(sessions: List[int]) -> Dict[int, tuple]:
    """{session: ({TICKER: (size, shares)}, `asof_money.paid_over`)} of those rebuilt days, each worked out once: such a day
    never changes."""
    from api.services.screener import asof_archive, asof_money, asof_scan
    keys = {s: (s, asof_archive.published_at(s)) for s in sessions}
    left = [s for s in sessions if keys[s] not in _FACTORS]
    if left:
        known = asof_scan._today_statics()
        with ThreadPoolExecutor(max_workers=FILES_AT_ONCE) as pool:
            for g in range(0, len(left), FILES_AT_ONCE):                  # a day's file is 4 MB: only these are held
                some = left[g:g + FILES_AT_ONCE]
                for s, sess in zip(some, pool.map(store._load_once, some)):
                    if sess is not None:
                        _FACTORS[keys[s]] = ({t: (by["market_cap"], by.get("pe_ttm") or 1.0) for t, by in
                                              asof_money.corrections(s, sess, known, asof_scan._closes).items()
                                              if t not in asof_money.on_record(s)},
                                             asof_money.paid_over(s, sess, known, asof_scan._closes))
    return {s: _FACTORS[k] for s, k in keys.items() if k in _FACTORS}


def _through(column: str, days: List[int], rebuilt: np.ndarray, tickers: List[str], sized: Dict[str, np.ndarray],
             closes: Mapping[tuple, float]) -> Dict[str, np.ndarray]:
    """{ticker: what its line is multiplied by on each day}, from the last rebuilt day of each half-year.

    Its shares run evenly from one such day to the next, on the filings' count; a day whose value stands for a fifth fewer is
    on the wrong count and goes onto theirs. (So the four weeks in which the dataset let go of Danaher's need no day of their
    own.) What is filed per share follows the days on either side; where the two differ, the line is left out between them."""
    marks = _marks(days, rebuilt)
    each, size = column in ("pe_ttm", "dividend_yield"), column in ("market_cap", "ps", "pb", "p_fcf", "fcf_yield")
    if not marks or not tickers or not (each or size):
        return {}
    by_day, out = {s: by for s, (by, _over) in _factors([days[i] for i in marks]).items()}, {}
    for t in tickers:
        at = {i: by_day[days[i]].get(t, (1.0, 1.0)) for i in marks if days[i] in by_day}
        if each and any(shares != 1.0 for _, shares in at.values()):
            held = sorted(at)
            right = np.clip(np.searchsorted(held, np.arange(len(days))), 0, len(held) - 1)
            after = np.array([at[held[k]][1] for k in right])
            before = np.array([at[held[max(k - (held[k] > i), 0)]][1] for i, k in enumerate(right)])
            by = np.where(before == after, after, np.nan)
        elif size and any(m > 1.0 for m, _ in at.values()):
            n = sized[t] / np.array([closes.get((t, d)) or np.nan for d in days])        # the shares its value stands for
            held = [i for i in sorted(at) if n[i] > 0]
            if not held:
                continue
            full = np.exp(np.interp(np.arange(len(days)), held, [math.log(n[i] * at[i][0]) for i in held]))
            off = np.interp(np.arange(len(days)), held, [at[i][0] > 1.0 for i in held]) > 0
            with np.errstate(invalid="ignore"):
                by = np.where(off & (n < full / 1.2), full / n, 1.0)
        else:
            continue
        by = np.where(rebuilt, by, 1.0)
        out[t] = 1.0 / by if column in ("fcf_yield", "dividend_yield") else by
    return out


def _on(days: List[int], tickers: List[str], held: List[int], line: Callable[[str], np.ndarray]) -> Dict[str, np.ndarray]:
    """Another column's lines of those stocks, on these days."""
    at = {s: i for i, s in enumerate(held)}
    return {t: np.array([of[at[d]] if d in at else np.nan for d in days]) for t in tickers for of in (line(t),)}


def _clean(values: np.ndarray, coded: bool) -> list:
    return [None if not np.isfinite(v) else (int(v) if coded else float(f"{v:.6g}")) for v in values]


def history(column: str, symbols: Iterable[str], span: str = "5Y", group: Optional[str] = None,
            today: Optional[date] = None) -> dict:
    """`{column, dates, series: [{symbol, values}], group, begins, weekly, notes}`: one value per date, None where the archive
    holds none. The group is the first symbol's."""
    if column not in drawn_columns():
        raise HistoryRefused("That metric has no history to chart.")
    span = str(span or "").upper()
    if span not in SPANS:
        raise HistoryRefused(f"A span is one of {', '.join(SPANS)}.")
    syms: List[str] = []
    for s in symbols:
        s = str(s or "").strip().upper()
        if s and s not in syms:
            syms.append(s)
    if not syms or any(not re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,9}", s) for s in syms):
        raise HistoryRefused("Name at least one stock.")
    if len(syms) > MAX_SYMBOLS:
        raise HistoryRefused(f"At most {MAX_SYMBOLS} stocks at a time.")
    if group is not None and group not in GROUPS:
        raise HistoryRefused("A group is an industry or a sector.")
    today = today or date.today()
    years = SPANS[span]
    since = 0 if years is None else int((date.fromordinal(today.toordinal() - round(years * 365.25))).strftime("%Y%m%d"))
    meta = _panels_of(column)
    days, line = _read(column, since)
    keep = [i for i, s in enumerate(days) if s >= since]
    weekly = years is None or years > DAILY_YEARS
    if weekly:
        last = set(_weekly(days))
        keep = [i for i in keep if i in last]

    shown = [days[i] for i in keep]

    def named(symbol: str) -> np.ndarray:
        got = line(symbol)[keep]                 # a share class is held with a dash or a dot, by source
        for a, b in (("-", "."), (".", "-")):
            if not np.isfinite(got).any() and a in symbol:
                got = line(symbol.replace(a, b))[keep]
        return got

    coded = column in store.READS and store.READS[column][0] != "num"
    lines = {s: named(s) for s in syms}
    notes = _settle(column, shown, lines, since)
    out = {"column": column, "span": span, "weekly": weekly, "dates": [store._iso(d) for d in shown],
           "begins": store._iso(meta["begins"]) if meta["begins"] else None,
           "series": [{"symbol": s, "values": _clean(lines[s], coded)} for s in syms], "group": None, "notes": notes}
    if group and keep:
        key = (column, group, syms[0], span, today, tuple(sorted(meta["panels"].items())))
        with _LOCK:
            hit = _GROUP_CACHE.get(key)
        if hit is None:
            name, members = _group_members(syms[0], group)
            theirs = {t: line(t)[keep] for t in members}
            _settle(column, shown, theirs, counts=False)
            rows = [r for r in theirs.values() if np.isfinite(r).any()]
            if name and len(rows) >= GROUP_MIN:
                grid = np.vstack(rows)
                n = np.isfinite(grid).sum(axis=0)
                mid = np.full(grid.shape[1], np.nan)
                enough = n >= GROUP_MIN
                if enough.any():
                    mid[enough] = np.nanmedian(grid[:, enough], axis=0)
                hit = {"kind": group, "name": name, "companies": len(rows), "values": _clean(mid, False)}
            else:
                hit = {"kind": group, "name": name, "companies": len(rows), "values": None}
            with _LOCK:
                while len(_GROUP_CACHE) >= 64:
                    _GROUP_CACHE.pop(next(iter(_GROUP_CACHE)))
                _GROUP_CACHE[key] = hit
        out["group"] = hit
    return out


def main(argv: List[str]) -> int:
    if "--update" in argv:
        logging.basicConfig(level=logging.INFO)
        print(json.dumps(update(upload="--no-upload" not in argv, seconds=PASS_SECONDS)))
        return 0
    print("usage: python -m api.services.metric_history --update [--no-upload]")
    return 2


if __name__ == "__main__":
    import sys
    sys.exit(main(sys.argv[1:]))
