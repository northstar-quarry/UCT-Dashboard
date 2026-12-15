"""Report night: a company's result reaches every earnings table within minutes of the vendor having it.

Every minute in the report windows, one market-wide FMP call (`earnings-calendar` for the day) says
who has actuals. A company whose own record does not say the same is rebuilt, past the vendor caches
that would hide the report for an hour, and goes on the changed list; a page asks for that list
(`/api/earningspack/changed`) and refreshes the table it is showing.

Compared against the RECORD, not against the last tick, so a restart neither misses a report nor
rebuilds a night's worth again. Runs in web's jobs process (api/services/jobs_split.py), never beside
members' requests; the record and the list are on disk, so every web process answers from the same ones.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

_KIND, _KEY = "earnings_changed", "*"
_FRESH = "earnings_fresh"             # ET day -> {sym: [vendor first had figures, record caught up]}
LATE_S = 300                          # the plan's line: in the table within five minutes of the vendor
FRESH_KEEP_DAYS = 60
_KEEP_S = 48 * 3600
_READ_S = 10                          # how long a process answers from its own copy of the list
MAX_PER_TICK = 20
#: A record still behind after a rebuild (the vendor's two feeds do not land together): seconds
#: to the next try. Past the last, not asked again until the vendor's figure moves.
RETRY_S = (120, 300, 900, 1800, 3600)

_lock = threading.Lock()
_list = {"at": 0.0, "map": {}}
_tries: dict = {}                     # sym -> {"saw": figures, "n": tries, "next": when}


def enabled() -> bool:
    return os.environ.get("EARNINGS_LIVE_ENABLED", "1").strip() not in ("0", "false", "off")


# ── the changed list ────────────────────────────────────────────────────────
def _map() -> dict:
    with _lock:
        if _list["at"] and time.monotonic() - _list["at"] < _READ_S:
            return _list["map"]
    got = snap_store.get(_KIND, _KEY)
    m = got[0] if got and isinstance(got[0], dict) else {}
    with _lock:
        _list.update(at=time.monotonic(), map=m)
    return m


def changed(since: float = 0) -> dict:
    return {s: t for s, t in _map().items() if t > since}


def changed_at(sym: str) -> float:
    """When the record we hold for `sym` was rebuilt on a report; 0 when it was not."""
    t = _map().get(sym)
    return t if isinstance(t, (int, float)) else 0


def _mark(sym: str, at: float) -> None:
    got = snap_store.get(_KIND, _KEY)
    m = {s: t for s, t in ((got[0] if got else None) or {}).items() if t > time.time() - _KEEP_S}
    m[sym] = at
    snap_store.put(_KIND, _KEY, m, _KEEP_S)
    with _lock:
        _list.update(at=time.monotonic(), map=m)


# ── how fresh: from the vendor having a report to the record showing it ─────
def _note_fresh(day: str, seen: dict, caught: set, now: float) -> None:
    """For each report the vendor showed this tick, when it first did; for each the record shows,
    when it first did. The first time stands: a later tick never moves either."""
    if not seen:
        return
    got = snap_store.get(_FRESH, day)
    m = {k: list(v) for k, v in ((got[0] if got and isinstance(got[0], dict) else None) or {}).items()}
    before = {k: tuple(v) for k, v in m.items()}
    for sym in seen:
        v = m.setdefault(sym, [now, None])
        if sym in caught and v[1] is None:
            v[1] = now
    if {k: tuple(v) for k, v in m.items()} != before:
        snap_store.put(_FRESH, day, m, FRESH_KEEP_DAYS * 86400)


def freshness(day: str) -> dict:
    """One ET day's reports: how many, how long the record took after the vendor (seconds), how
    many took over five minutes, and how many the record has still not caught."""
    got = snap_store.get(_FRESH, day)
    m = (got[0] if got and isinstance(got[0], dict) else None) or {}
    lags = sorted(max(0.0, v[1] - v[0]) for v in m.values() if v[1] is not None)
    out = {"day": day, "reports": len(m), "not_caught": sum(1 for v in m.values() if v[1] is None),
           "over_5m": sum(1 for x in lags if x > LATE_S)}
    if lags:
        out.update(median_s=round(lags[len(lags) // 2]), p95_s=round(lags[min(len(lags) - 1, int(len(lags) * 0.95))]),
                   max_s=round(lags[-1]))
    return out




def board(day: str) -> dict:
    """The report-night board for one ET day: every company that reported, when the SEC accepted its
    earnings release (earnings_filed, kept 36 hours), when the newswire had its figures (earnings_flash,
    kept 36 hours), when the vendor did and when the table showed them,
    latest first; and the ones that are late (over LATE_S, or not in the table yet)."""
    got = snap_store.get(_FRESH, day)
    fresh = (got[0] if got and isinstance(got[0], dict) else None) or {}
    wire = {}
    try:
        from api.services import earnings_flash
        held = snap_store.get(earnings_flash._KIND, earnings_flash._KEY)
        times = {s: e.get("at") for s, e in ((held[0] if held else None) or {}).items()}
        times.update(earnings_flash.times())        # answered prints too: the list drops them
        for sym, at in times.items():
            if isinstance(at, (int, float)) and datetime.fromtimestamp(at, _ET).date().isoformat() == day:
                wire[sym] = at
    except Exception as e:  # noqa: BLE001 -- the board stands without the newswire column
        _log.debug("board newswire: %s", e)
    sec = {}
    try:
        from api.services import earnings_filed
        for sym, e in earnings_filed.current().items():
            if datetime.fromtimestamp(e["at"], _ET).date().isoformat() == day:
                sec[sym] = e["at"]
    except Exception as e:  # noqa: BLE001 -- the board stands without the SEC column
        _log.debug("board sec: %s", e)

    def clock(t):
        return datetime.fromtimestamp(t, _ET).strftime("%H:%M:%S") if isinstance(t, (int, float)) else None
    rows = []
    for sym in set(fresh) | set(wire) | set(sec):
        vendor, table = (fresh.get(sym) or [None, None])[:2]
        lag = round(table - vendor) if vendor is not None and table is not None else None
        rows.append({"symbol": sym, "sec": clock(sec.get(sym)), "newswire": clock(wire.get(sym)), "vendor": clock(vendor), "table": clock(table),
                     "lag_s": lag, "late": vendor is not None and (table is None or lag > LATE_S)})
    rows.sort(key=lambda r: (r["vendor"] or r["newswire"] or r["sec"] or ""), reverse=True)
    return {"day": day, "reports": len(rows), "late": [r["symbol"] for r in rows if r["late"]], "rows": rows}


# ── who has reported ────────────────────────────────────────────────────────
def _days(now: datetime) -> list[date]:
    """Today; and in the morning, now and then, the last trading day, whose late reports land overnight."""
    out = [now.date()]
    if now.hour < 12 and now.minute % 10 == 0:
        d = now.date() - timedelta(days=1)
        while d.weekday() > 4:
            d -= timedelta(days=1)
        out.append(d)
    return out


def _calendar(day: date) -> list[dict]:
    from api.services import fmp_client, fmp_response_cache
    iso = day.isoformat()
    fmp_response_cache.drop("/stable/earnings-calendar", {"from": iso, "to": iso})
    try:
        return fmp_client.get_earnings_calendar(iso, iso).value or []
    except fmp_client.FMPNotFound:
        return []


def _differs(ours, theirs, tolerance: float) -> bool:
    if theirs is None:
        return False
    return ours is None or abs(ours - theirs) > tolerance


def behind(row: dict, record: dict | None) -> bool:
    """Does the vendor have figures for this report that our record does not show?"""
    eps, rev = row.get("epsActual"), row.get("revenueActual")
    if eps is None and rev is None:
        return False
    try:
        day = date.fromisoformat(str(row.get("date"))[:10])
    except ValueError:
        return False
    for q in (record or {}).get("quarters") or []:
        try:
            near = abs((date.fromisoformat(str(q.get("report_date"))[:10]) - day).days) <= 4
        except ValueError:
            continue
        if near:
            return (_differs(q.get("eps_actual"), eps, 0.005)
                    or _differs(q.get("revenue_actual"), rev, abs(rev or 0) * 0.005))
    return True


def _forget_vendor(sym: str) -> None:
    """Drop what would answer this rebuild with the world before the report."""
    from api.services import fmp_response_cache
    from api.services.cache import cache
    for path in ("/stable/earnings", "/stable/analyst-estimates"):
        fmp_response_cache.drop(path, symbol=sym)
    cache.delete_prefix(f"mb_year_earnings_{sym}_")
    for leg in ("fmp", "fh"):
        cache.invalidate(f"raw_earn_hist_{leg}_{sym}")


def _ready(sym: str, row: dict, now: float) -> bool:
    saw = (row.get("epsActual"), row.get("revenueActual"))
    t = _tries.get(sym)
    if t is None or t["saw"] != saw:
        _tries[sym] = {"saw": saw, "n": 0, "next": 0.0}
        return True
    return t["n"] <= len(RETRY_S) and now >= t["next"]


def tick(now: datetime | None = None) -> dict:
    """One pass. Never raises: a scheduler job that dies on a vendor blip stops for the night."""
    out = {"reported": 0, "rebuilt": 0, "changed": []}
    if not enabled():
        return out
    try:
        from api.services import earnings_intel as ei
        from api.services import earnings_pack
        now = now or datetime.now(_ET)
        rows, day_of = {}, {}
        for day in _days(now):
            for r in _calendar(day):
                sym = str(r.get("symbol") or "").upper()
                if sym and (r.get("epsActual") is not None or r.get("revenueActual") is not None):
                    rows.setdefault(sym, r)
                    day_of.setdefault(sym, day.isoformat())
        known = set(earnings_pack.universe()) if rows else set()
        caught = set()
        for sym, row in rows.items():
            if sym not in known:
                continue
            out["reported"] += 1
            held = snap_store.get(ei._KIND, sym)
            old = held[0] if held else None
            if not behind(row, old):
                caught.add(sym)
                continue
            if not _ready(sym, row, time.time()) or out["rebuilt"] >= MAX_PER_TICK:
                continue
            out["rebuilt"] += 1
            t = _tries[sym]
            t["next"] = time.time() + RETRY_S[min(t["n"], len(RETRY_S) - 1)]
            t["n"] += 1
            _forget_vendor(sym)
            fresh = ei.refresh_earnings(sym)
            if fresh and fresh.get("quarters") != (old or {}).get("quarters"):
                _mark(sym, (fresh.get("meta") or {}).get("retrieved_at") or time.time())
                out["changed"].append(sym)
            if fresh and not behind(row, fresh):
                caught.add(sym)
        at = time.time()
        for d in set(day_of.values()):
            _note_fresh(d, {s for s in rows if s in known and day_of[s] == d}, caught, at)
        if out["rebuilt"]:
            print(f"[earnings_live] {out}", flush=True)   # the jobs process has no INFO log
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_live] tick failed: %s", e)
    return out


_started = False


def _due_now(now: datetime) -> bool:
    """Every minute in the report windows, every ten between them, nothing at night or weekends (ET)."""
    if now.weekday() > 4:
        return False
    return now.hour in (6, 7, 8, 9, 16, 17, 18, 19, 20) or (10 <= now.hour <= 15 and now.minute % 10 == 0)


def _loop() -> None:
    time.sleep(90)
    while True:
        now = datetime.now(_ET)
        if _due_now(now):
            tick(now)
        time.sleep(max(1, 60 - time.time() % 60))


def start_in_jobs() -> None:
    global _started
    with _lock:
        if _started:
            return
        _started = True
    from api.services import bars_cpu_pin as _cpu_pin
    from api.services import earnings_flash
    threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="earnings-live").start()
    threading.Thread(target=_cpu_pin.bg(earnings_flash.loop), daemon=True, name="earnings-flash").start()
    from api.services import earnings_filed
    threading.Thread(target=_cpu_pin.bg(earnings_filed.loop), daemon=True, name="earnings-filed").start()
    from api.services import earnings_guidance
    threading.Thread(target=_cpu_pin.bg(earnings_guidance.loop), daemon=True, name="earnings-guidance").start()
