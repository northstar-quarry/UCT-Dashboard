"""THE SPLIT CHECK (2026-12-10): every split the vendor lists is applied to the stored history, by itself, and anything it
cannot apply raises an alert.

WHY. A split is applied by the vendor to its own answers, so rows we stored BEFORE it stay on the old scale until
something rewrites them, and nothing did: the intraday heal only reports, the daily sweep is off by default, the nightly
settle and the reseal skip a ticker with a split. On 2026-12-09, 158 of the 199 tickers that split since 11-01 drew a
wrong-scale bar on some timeframe (SMU: 2.15, then 12.25). The daily chart was right or wrong by which process answered.

THE PROOF. ⛔ A split is NEVER inferred from a price step: no listed split, nothing happens.
  * the vendor's own split list says the ticker split, and by how much;
  * each stored row before it is compared with the vendor's adjusted bar of the same key: stored / vendor is 1 (already
    right) or a listed factor (on the old scale). Nothing else is proof;
  * a row the vendor does not hold (a thin after-hours print) takes the one factor that continues the proven rows beside
    it. If more than UNRESOLVED_SHARE of a series stays unplaced, nothing of that series is written and it is alerted.
It changes SCALE only (prices / factor, volume x factor), only before the split. No row is added, removed or re-read.

WHEN. From 00:05 ET on the split's own day, every RETRY_S until the vendor's own bars carry it (a listed split can still
be called off, so the list alone writes nothing); a refused ticker again the next day; a finished one again for
RECHECK_DAYS and once after its month closes, since a late re-read can put old rows back. Never 09:20 to 16:20 ET on a
trading day, never beside the settle. Each tier checks its OWN store: bars-api (what /api/bars serves) and the worker
(what the device packs are built from).

ONE SWITCH: BARS_SPLIT_AUTO = "0" (default, off) | "dry" (reads, counts, logs; writes nothing) | "1".
UNDO: every row is logged before it is written, by the two writers this uses: `python -m api.services.
intraday_split_heal undo TICKER TF` (1..60) and `python -m api.services.split_repair_sweep undo TICKER TF` (D/W/M).
"""
from __future__ import annotations

import json
import logging
import math
import os
import time
from datetime import date, datetime, timedelta
from typing import Callable, Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

WINDOW_DAYS = max(1, int(os.environ.get("BARS_SPLIT_AUTO_DAYS", "120")))
RECHECK_DAYS, RECHECK_AGAIN = 5, 33
MAX_ROWS = max(1, int(os.environ.get("BARS_SPLIT_AUTO_MAX_ROWS", "3000000")))     # rows rescaled per day
MAX_SERIES_ROWS = 300_000                                                         # one transaction's
RETRY_S = 1800.0
BREAKER = 10
ALERT_FROM = 9 * 60                          # minute of the ET day from which an unfinished day is alerted
#: a stored close over the vendor's is a factor, to this much
TOL = 0.02
#: continuity with the proven rows beside it: the best factor within this log distance, and this much better than the next
NEAR, CLEAR = 0.35, 0.2
UNRESOLVED_SHARE = 0.01
INTRADAY = ("1", "5", "15", "30", "60")
#: calendar days of one vendor read, about one 50k-row page
_SPAN = {"1": 25, "5": 120, "15": 360}
_FILE = "split_auto.json"
_status: dict = {"running": False, "day": None, "ended": None}


class NotYet(RuntimeError):
    """The vendor lists the split and its own bars do not carry it yet."""


def mode() -> str:
    """"off" | "dry" | "on"."""
    v = os.environ.get("BARS_SPLIT_AUTO", "0").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "dry" if v == "dry" else "off"


# ---- the vendor's facts ------------------------------------------------------------------------------------------

def listed(today: date) -> dict:
    """{ticker: newest split date} of every price split the vendor lists over WINDOW_DAYS to `today`. RAISES unless the
    whole answer came: an unread list is never "no split"."""
    from api.services import reference_corp_actions as rca
    out: dict = {}
    lo = today - timedelta(days=WINDOW_DAYS)
    while lo <= today:
        hi = min(today, lo + timedelta(days=89))
        for r in rca.fetch_confirmed_splits_strict(lo.isoformat(), hi.isoformat(), timeout=20.0):
            d = str(r["execution_date"])[:10]
            if _price_split(r) and d > out.get(r["ticker"], ""):
                out[r["ticker"]] = d
        lo = hi + timedelta(days=1)
    return out


def _ratio(r: dict) -> float:
    try:
        x = float(r["split_to"]) / float(r["split_from"])
        return x if x > 0 and math.isfinite(x) else 1.0
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return 1.0


def _price_split(r: dict) -> bool:
    """Large enough to be told from an ordinary price difference (a 5% stock dividend is not)."""
    from api.services import bars_sanitize
    return bars_sanitize.adjudicable(_ratio(r))


def _events(sym: str, today: date) -> list:
    """[(date, ratio)] of every price split of `sym` the vendor lists up to `today`, oldest first."""
    from api.services import bars_fetch, reference_corp_actions as rca
    rows = rca.fetch_ticker_splits(bars_fetch.to_polygon_symbol(sym), lte=today.isoformat())
    return sorted({(r["execution_date"], _ratio(r)) for r in rows if _price_split(r)})


def _take() -> None:
    from api.services import reseal_backfill
    reseal_backfill._take()


def _daily(sym: str, frm: str, to: str, adjusted: bool = True) -> dict:
    """{YYYYMMDD: close} from the vendor's daily bars. RAISES on a failed page."""
    from api.services import bars_fetch
    cli = bars_fetch._get_client()
    url = (f"{bars_fetch._REST_BASE}/v2/aggs/ticker/{bars_fetch.to_polygon_symbol(sym)}/range/1/day/{frm}/{to}"
           f"?adjusted={'true' if adjusted else 'false'}&sort=asc&limit=50000&apiKey={cli._api_key}")
    out: dict = {}
    for _ in range(5):
        _take()
        data = cli._get(url)
        for b in data.get("results") or []:
            if b.get("c"):
                out[int(datetime.fromtimestamp(int(b["t"]) / 1000 + 43200, _ET).strftime("%Y%m%d"))] = float(b["c"])
        nxt = data.get("next_url")
        if not nxt:
            return out
        url = f"{nxt}{'&' if '?' in nxt else '?'}apiKey={cli._api_key}"
    raise RuntimeError("the vendor's daily answer is longer than five pages")


def _minutes(sym: str, tf: str, frm: str, to: str) -> list:
    """The vendor's adjusted `tf` bars of [frm, to] (tf 1, 5 or 15). RAISES on a failed page."""
    from api.services import bars_fetch
    _take()
    return bars_fetch._fetch_intraday_range(sym, tf, frm, to, raise_errors=True)


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:8]}"


def require_applied(sym: str, events: Sequence, today: date, daily: Callable = _daily) -> None:
    """The vendor's ADJUSTED bars carry its newest split: just before it, unadjusted / adjusted is the split's ratio.
    Raises NotYet while they do not. Asked only of a split of the last few days."""
    ex, ratio = date.fromisoformat(events[-1][0]), events[-1][1]
    if (today - ex).days > 4:
        return
    frm, to = (ex - timedelta(days=12)).isoformat(), (ex - timedelta(days=1)).isoformat()
    raw, adj = daily(sym, frm, to, False), daily(sym, frm, to, True)
    both = sorted(set(raw) & set(adj))
    if not both or abs(raw[both[-1]] / adj[both[-1]] / ratio - 1.0) > TOL:
        raise NotYet(f"{sym}: the vendor's bars do not carry its split of {ex} yet")


# ---- the judgement -----------------------------------------------------------------------------------------------

def judge(rows: Sequence, vendor: dict, events: Sequence) -> tuple:
    """([factor of each row], how many rows were placed only by default). `rows` = [(session iso, key, close)], oldest
    first; `vendor` = {key: adjusted close}. Raises ValueError when the proof is not good enough to write anything."""
    from api.services import split_heal_rows as shr
    n = len(rows)
    cands = []
    memo: dict = {}
    for s, _k, _c in rows:
        if s not in memo:
            memo[s] = sorted({float(f"{f:.10g}") for f in shr.candidates(s, events)})
        cands.append(memo[s])
    out: list = [None] * n
    for i, (_s, k, c) in enumerate(rows):
        if cands[i] == [1.0]:
            out[i] = 1.0
            continue
        v = vendor.get(k)
        hit = [f for f in cands[i] if abs(c / v / f - 1.0) <= TOL] if v else []
        if len(hit) == 1:
            out[i] = hit[0]
    old = [i for i in range(n) if cands[i] != [1.0]]
    if not old:
        return out, 0
    if not any(out[i] is not None for i in old):
        raise ValueError("no row agrees with the vendor at any listed factor")

    def settle(order, step):
        for i in order:
            j = i + step
            if out[i] is not None or not 0 <= j < n or out[j] is None:
                continue
            ref = rows[j][2] / out[j]
            d = sorted((abs(math.log(rows[i][2] / f / ref)), f) for f in cands[i])
            if d[0][0] <= NEAR and (len(d) == 1 or d[1][0] - d[0][0] >= CLEAR):
                out[i] = d[0][1]
    settle(range(n), -1)                                  # from the proven row before it, then from the one after
    settle(range(n - 1, -1, -1), 1)
    left = [i for i in old if out[i] is None]
    if len(left) > max(2, UNRESOLVED_SHARE * len(old)):
        raise ValueError(f"{len(left)} of {len(old)} rows could not be placed")
    for i in left:                                        # a stray few: the factor of the row before, else as stored
        out[i] = out[i - 1] if i and out[i - 1] in cands[i] else 1.0
    return out, len(left)


def spans(rows: Sequence, factors: Sequence) -> list:
    """[(first key, last key + 1, factor)] of the runs of rows on an old scale."""
    out: list = []
    for (_s, k, _c), f in zip(rows, factors):
        if abs(f - 1.0) < 1e-9:
            if out:
                out[-1][3] = False
        elif out and out[-1][3] and out[-1][2] == f:
            out[-1][1] = k + 1
        else:
            if out:
                out[-1][3] = False
            out.append([k, k + 1, f, True])
    return [(a, b, f) for a, b, f, _open in out]


# ---- one ticker --------------------------------------------------------------------------------------------------

class _Vendor:
    """One ticker's vendor bars before its split, read once (a series raced by a write is judged again for free)."""

    def __init__(self, sym: str, ex: str, daily=None, minutes=None):
        self.sym, self.ex = sym, ex
        self.days, self.minutes = daily or _daily, minutes or _minutes
        self._base, self._m = None, {}

    def closes(self, tf: str, bucket: int) -> dict:
        """{bar start: close} of `tf` over the `bucket`-th read of its series."""
        from api.services import bars_fetch
        base = tf if tf in ("1", "5") else "15"
        if base != self._base:
            self._base, self._m = base, {}                 # (one timeframe's bars held at a time)
        if bucket not in self._m:
            span = _SPAN[base]
            to = min(date.fromordinal((bucket + 1) * span - 1), date.fromisoformat(self.ex) - timedelta(days=1))
            got = self.minutes(self.sym, base, date.fromordinal(bucket * span).isoformat(), to.isoformat())
            self._m[bucket] = {t: {int(b["t"]): float(b["c"]) for b in (
                got if t == base else bars_fetch._resample_derived(t, got)) if b.get("c")}
                for t in ((base,) if base != "15" else ("15", "30", "60"))}
        return self._m[bucket][tf]


def _session(ts: int) -> str:
    return datetime.fromtimestamp(int(ts), _ET).date().isoformat()


def _intraday_plan(sym: str, tf: str, events: Sequence, vendor: _Vendor) -> tuple:
    """(the series' rev when read, its spans, how many rows they hold)."""
    from api.services import bars_sqlite
    rev = int(bars_sqlite.series_meta(sym, tf)["rev"])
    ex = events[-1][0]
    cut = datetime.fromisoformat(ex).replace(tzinfo=_ET).timestamp()
    span = _SPAN[tf if tf in ("1", "5") else "15"]
    out: list = []
    window: list = []
    at, count, memo = None, 0, {}

    def flush() -> int:
        f, _left = judge(window, vendor.closes(tf, at), events)
        out.extend(spans(window, f))
        return sum(1 for x in f if abs(x - 1.0) >= 1e-9)
    for ts, c in bars_sqlite.iter_ts_close(sym, tf):
        if ts >= cut:
            break
        if not c or c <= 0:
            continue
        day = memo.get(int(ts) // 3600) or memo.setdefault(int(ts) // 3600, _session(ts))
        b = date.fromisoformat(day).toordinal() // span
        if at is not None and b != at:
            count += flush()
            window = []
        at = b
        window.append((day, int(ts), float(c)))
    if window:
        count += flush()
    return rev, out, count


def _rows_of(sym: str, tf: str) -> list:
    from api.services import bars_split_repair as bsr
    return [b for b in bsr._read_series(sym, tf) if b["c"] and b["c"] > 0]


def _scaled(rows: list, factors: Sequence) -> list:
    from api.services import bars_sanitize
    return [bars_sanitize.scale_bar(dict(b), f) for b, f in zip(rows, factors) if abs(f - 1.0) >= 1e-9]


def _daily_plan(sym: str, events: Sequence, vendor: _Vendor) -> tuple:
    """(the D rows to rewrite, the whole D series once they are)."""
    ex = int(events[-1][0].replace("-", ""))
    stored = _rows_of(sym, "D")
    old = [b for b in stored if int(b["t"]) < ex]
    if not old:
        return [], stored
    f, _left = judge([(_iso(b["t"]), int(b["t"]), float(b["c"])) for b in old],
                     vendor.days(sym, _iso(old[0]["t"]), _iso(old[-1]["t"])), events)
    fixed = _scaled(old, f)
    by = {int(b["t"]): b for b in fixed}
    return fixed, [by.get(int(b["t"]), b) for b in stored]


def _period_plan(sym: str, tf: str, events: Sequence, days: list) -> list:
    """The W or M rows to rewrite, judged against the repaired daily: a period that ended before the split by its own last
    daily close; the one the split falls in (its high and low can be on two scales) is rebuilt from the daily."""
    from api.services import bars_fetch
    from api.services import split_repair_sweep as srs
    ex = int(events[-1][0].replace("-", ""))
    stored = _rows_of(sym, tf)
    if not days:
        return []
    close = {}
    for b in days:
        close[bars_fetch._wm_key_of(tf, int(b["t"]))] = (int(b["t"]), float(b["c"]))
    old = [b for b in stored if int(b["t"]) in close and bars_fetch._wm_period_end_ymd(tf, int(b["t"])) < ex]
    out = []
    if old:
        rows = [(_iso(close[int(b["t"])][0]), int(b["t"]), float(b["c"])) for b in old]
        f, _left = judge(rows, {k: close[k][1] for _s, k, _c in rows}, events)
        out = _scaled(old, f)
    for b in stored:
        k = int(b["t"])
        if bars_fetch._wm_period_start(tf, k) < ex <= bars_fetch._wm_period_end_ymd(tf, k):
            own = [x for x in days if int(x["t"]) >= bars_fetch._wm_period_start(tf, k)]
            new = next((x for x in srs._rebuild_wm(sym, tf, own, own, None) if int(x["t"]) == k), None) if own else None
            if new and any(abs(float(b[x]) / float(new[x]) - 1.0) > 0.1 for x in "ohlc"):
                out.append(new)
    return out


def check(sym: str, today: date, *, write: bool, room: int = MAX_ROWS, daily=None, minutes=None, events=None) -> dict:
    """One ticker: {"rows": {tf: rows on the old scale}, "refused": {tf: why}}. With `write`, they are rescaled."""
    from api.services import bars_split_repair as bsr, bars_sqlite, intraday_split_heal as ish
    res: dict = {"rows": {}, "refused": {}}
    events = _events(sym, today) if events is None else events
    if not events:
        return res
    require_applied(sym, events, today, daily or _daily)
    vendor = _Vendor(sym, events[-1][0], daily, minutes)
    written = []
    days: Optional[list] = None
    for tf in ("D", "W", "M"):
        try:
            if tf == "D":
                rows, days = _daily_plan(sym, events, vendor)
            elif days is None:
                raise ValueError("the daily could not be proven")
            else:
                rows = _period_plan(sym, tf, events, days)
        except ValueError as e:
            res["refused"][tf] = str(e)
            continue
        if not rows:
            continue
        res["rows"][tf] = len(rows)
        if not write:
            continue
        s = bsr.repair_ticker(sym, tf, apply=True, plan={"boundaries": [events[-1]], "rows": rows, "scanned": len(rows)})
        if s.get("written"):
            written.append(tf)
        else:
            res["refused"][tf] = f"not written: {s.get('skipped') or 'the store refused'}"
    for tf in INTRADAY:
        if bars_sqlite.get_first_ts(sym, tf) is None:
            continue
        try:
            for attempt in range(4):
                rev, plan, n = _intraday_plan(sym, tf, events, vendor)
                if not plan:
                    break
                res["rows"][tf] = n
                if n > MAX_SERIES_ROWS or n > room:
                    raise ValueError(f"{n} rows is past the cap")
                if not write:
                    break
                got = bars_sqlite.apply_split_basis(sym, {tf: {"rev": rev, "adj_events": None, "rescale": plan}})
                if got["by_tf"][tf]["status"] == "applied":
                    written.append(tf)
                    room -= n
                    break
            else:
                raise ValueError("the series kept being written")
        except ValueError as e:
            res["refused"][tf] = str(e)
    if written:
        ish._invalidate_served_caches(sym, written)
    return res


# ---- the day -----------------------------------------------------------------------------------------------------

def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _FILE)


def _load() -> dict:
    """{"day", "mode", "done", "attempts", "last_at", "rows", "tickers": {SYM: {...}}}; the tickers outlive the day."""
    st = {}
    try:
        with open(_path(), encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        pass
    return st if isinstance(st, dict) else {}


def _save(st: dict) -> None:
    try:
        with open(_path() + ".tmp", "w", encoding="utf-8") as f:
            json.dump(st, f)
        os.replace(_path() + ".tmp", _path())
    except OSError as e:
        _log.warning("[split-auto] the record could not be saved: %s", type(e).__name__)


def _quiet(now: datetime) -> bool:
    """Outside 09:20 to 16:20 ET of a trading day (and never the first five minutes of the day), the settle not running."""
    from api.services import bars_fetch, bars_live_store as bls
    d = now.astimezone(_ET)
    m = d.hour * 60 + d.minute
    if m < 5 or (bars_fetch._is_trading_day_ymd(d) and 9 * 60 + 20 <= m < 16 * 60 + 20):
        return False
    return not bls._settle.get("running")


def _today(st: dict, now: datetime) -> dict:
    day = now.astimezone(_ET).date().isoformat()
    if st.get("day") != day or st.get("mode") != mode():
        st.update(day=day, mode=mode(), done=False, attempts=0, last_at=0.0, rows=0, alerted=False)
    st.setdefault("tickers", {})
    return st


def due(now: datetime) -> bool:
    if mode() == "off" or not _quiet(now):
        return False
    st = _today(_load(), now)
    return not st["done"] and time.time() - st["last_at"] >= RETRY_S


def _wanted(st: dict, splits: dict, day: str, how: str) -> list:
    """The tickers to check today, newest split first: not yet right, or right but inside its RECHECK_DAYS."""
    out = []
    for sym, ex in splits.items():
        t = st["tickers"].get(sym)
        if t and t["ex"] == ex and t["mode"] == how:
            if t["at"] == day and t["state"] != "failed":
                continue
            soon, again = ((date.fromisoformat(ex) + timedelta(days=n)).isoformat() for n in (RECHECK_DAYS, RECHECK_AGAIN))
            if t["state"] == "right" and t["at"] > soon and not t["at"] < again <= day:
                continue
        out.append(sym)
    return sorted(out, key=lambda s: (splits[s], s), reverse=True)


def _held(sym: str) -> Optional[str]:
    """The store's spelling of the vendor's ticker, or None."""
    from api.services import bars_sqlite
    for s in (sym.replace(".", "-"), sym):
        if any(bars_sqlite.get_first_ts(s, tf) is not None for tf in ("D",) + INTRADAY):
            return s
    return None


def run(now: Optional[datetime] = None, *, splits=None, one=None, clock=None) -> dict:
    """One attempt at today. `done` only when every listed ticker was read and no call failed."""
    clock = clock or (lambda: datetime.now(_ET))
    now = now or clock()
    today = now.astimezone(_ET).date()
    day, how = today.isoformat(), mode()
    st = _today(_load(), now)
    st["attempts"] += 1
    st["last_at"] = time.time()
    _save(st)
    _status.update(running=True, day=day, ended=None)
    ended, errors = "done", 0
    try:
        named = (splits or listed)(today)
    except Exception as e:  # noqa: BLE001 - an unread list is not "no split"
        _log.warning("[split-auto] the split list could not be read: %s", type(e).__name__)
        ended, named = "no split list", {}
    for vsym in _wanted(st, named, day, how):
        if not _quiet(clock()):
            ended = "out of time"
            break
        if errors >= BREAKER:
            ended = "breaker"
            break
        sym = _held(vsym)
        if sym is None:
            continue
        ex = named[vsym]
        try:
            r = (one or check)(sym, today, write=how == "on", room=MAX_ROWS - st["rows"])
            errors = 0
            if how == "on":
                st["rows"] += sum(r["rows"].values())
            state = "refused" if r["refused"] else "repaired" if r["rows"] else "right"
        except Exception as e:  # noqa: BLE001 - nothing is concluded; the ticker is asked again
            errors += 0 if isinstance(e, NotYet) else 1
            r, state = {"rows": {}, "refused": {}, "error": type(e).__name__}, "failed"
        st["tickers"][vsym] = {"ex": ex, "at": day, "mode": how, "state": state, **r}
        if state != "right":
            (_log.warning)("[split-auto] %s split %s: %s%s rows=%s%s", sym, ex, state, " (dry)" if how == "dry" else "",
                           r["rows"], f" refused={r['refused']}" if r["refused"] else r.get("error", ""))
        if state == "repaired" and ex < day:
            st["tickers"][vsym]["late"] = True           # found wrong after its first day
        _save(st)
    bad = [s for s, t in st["tickers"].items() if t["at"] == day and t["state"] == "failed"]
    if ended == "done":
        st["done"] = not bad
    if named:                                            # (a split that aged out, or that the vendor took back)
        st["tickers"] = {s: t for s, t in st["tickers"].items() if named.get(s) == t["ex"]}
    _alert(st, now, ended)
    _save(st)
    _status.update(running=False, ended=ended)
    return {"ended": ended, "done": st["done"]}


def summary(st: Optional[dict] = None) -> dict:
    """What needs a person, by name, and what was repaired late."""
    st = st or _load()
    t = st.get("tickers") or {}
    return {"day": st.get("day"), "mode": st.get("mode"), "attempts": st.get("attempts"), "done": st.get("done"),
            "unrepaired": sorted(s for s, x in t.items() if x["state"] in ("refused", "failed")),
            "repaired_late": sorted(s for s, x in t.items() if x.get("late") and x["at"] == st.get("day"))}


def _alert(st: dict, now: datetime, ended: str) -> None:
    """One alert a day, when the day is done or 09:00 ET has come: the tickers still wrong, those found wrong late, or an
    unreadable list. In dry mode it is a warning, which pages nobody."""
    d = now.astimezone(_ET)
    day = d.date().isoformat()
    over = st["done"] or d.hour * 60 + d.minute >= ALERT_FROM
    s = summary(st)
    if not over or st.get("alerted") or not (s["unrepaired"] or s["repaired_late"] or ended == "no split list"):
        return
    def names(xs):
        return f"{len(xs)} ({', '.join(xs[:12])}{', ...' if len(xs) > 12 else ''})"
    parts = [f"still on the old scale: {names(s['unrepaired'])}"] if s["unrepaired"] else []
    if s["repaired_late"]:
        parts.append(f"{'repaired' if st['mode'] == 'on' else 'needs repair (dry run)'} late: {names(s['repaired_late'])}")
    if ended == "no split list":
        parts.append("the vendor's split list could not be read")
    msg = f"Stock splits on {os.environ.get('RAILWAY_SERVICE_NAME') or 'this service'}: " + "; ".join(parts)
    _log.warning("[split-auto] ALERT %s", msg)
    try:
        from api.services import chart_health_alerts
        chart_health_alerts.emit(f"split_auto:{day}", "critical" if st["mode"] == "on" else "warning", msg, s)
        st["alerted"] = True
    except Exception as e:  # noqa: BLE001
        _log.warning("[split-auto] the alert could not be raised: %s", type(e).__name__)


def status() -> dict:
    return {**_status, **summary(), "mode": mode()}


def start() -> None:
    """The loop, on the process that writes this store. A follower never runs it."""
    from api.services import bars_api_roles, bars_cpu_pin
    if bars_api_roles.role() == "follower":
        return

    def _loop():
        while True:
            time.sleep(60)
            try:
                now = datetime.now(_ET)
                if due(now):
                    run(now)
            except Exception as e:  # noqa: BLE001
                _status.update(running=False)
                _log.warning("[split-auto] loop error: %s", type(e).__name__)
    bars_cpu_pin.background_thread(_loop, "bars-split-auto").start()
