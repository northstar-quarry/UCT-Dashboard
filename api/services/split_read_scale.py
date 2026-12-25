"""The website's own daily rows read on today's scale after a split (2026-12-24). Nothing is ever written to bars.db.

WHY. The Screener, the RS rating, the scanners, the themes and the alerts are built from the WEB pod's bars.db. The split
check that repairs a stored series on the vendor's proof (`split_auto`) runs on bars-api and on the worker only; web's
older repair is off (BARS_SPLIT_REPAIR_ENABLED=0: its heuristic fired on ordinary days) and its nightly sweep has been
look-only since 2026-12-01. Measured 2026-12-24 on the live Screener: 122 of the 400 largest one-month moves were off from
the chart by exactly a split's factor (CBRG x40, MEGL x100, XNDX x40), many of them at RS 99.

WHAT. Each night, for every ticker with a split in the last LOOK_BACK_DAYS, the proof of `split_auto` (the vendor lists the
split, its own adjusted bars carry it, and each stored day is the vendor's day times a listed factor) names the factor of
each stored day. They are written to <DATA_DIR>/split_read_scale.json, and the store's one read door applies them in every
process on this volume (`bars_corrections.split_scales`).

⛔ ONCE, NEVER TWICE. A factor is applied to a stretch of days only while the stretch still holds the close it was proven
on (`bars_corrections._scaled`). A day rewritten since, by a delta, a re-read or a later repair of this store, holds
another close and is read as it is.
⛔ A split is never inferred from a price step: a ticker the proof refuses is read exactly as stored, and is named.

WHERE AND WHEN. In web's jobs process (`jobs_split`), beside no member request. 01:00 to 02:50 ET: the splits of the new
day are listed by then and the Screener is built at 03:00. Also ten minutes after a start while there has been no pass for
a day, or never a whole one. BARS_SPLIT_READ=0 = off.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
ENV = "BARS_SPLIT_READ"
#: The Screener's one-year columns read about 370 days back.
LOOK_BACK_DAYS = 400
NIGHT = ((1, 0), (2, 50))
JOB = "split_read_scale"
#: A proven ticker is asked again while its split is this new, and then this often.
RECENT_DAYS, AGAIN_DAYS = 10, 30
BOOT_WAIT_S, CATCH_UP_S, PAUSE_S, BREAKER = 600.0, 5400.0, 0.2, 10
LOOK_S, RETRY_S, STALE_S, SAVE_EVERY = 120.0, 1800.0, 26 * 3600.0, 100
#: How long the stretches are, counted back from the newest old day: each one is checked by its own last close.
#: The nightly delta rewrites the newest days first, so those are checked one by one.
STRETCHES = ((40, 1), (300, 10), (None, 100))
_lock = threading.Lock()
_status: dict = {"running": False, "ended": None, "at": None, "loop": False}


def enabled() -> bool:
    return os.environ.get(ENV, "1").strip().lower() not in ("0", "false", "no", "off")


def _path() -> Path:
    return Path(os.environ.get("DATA_DIR", "/data")) / "split_read_scale.json"


def _load() -> dict:
    try:
        st = json.loads(_path().read_text(encoding="utf-8"))
        return st if isinstance(st, dict) and isinstance(st.get("tickers"), dict) else {"tickers": {}}
    except (OSError, ValueError):
        return {"tickers": {}}


def _save(st: dict) -> None:
    p = _path()
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(st, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, p)


def stretches(days: Sequence, factors: Sequence) -> list:
    """[[first key, last key, factor, the stored close of the last]] over `days` = [(key, close)], oldest first; a day
    whose factor is 1 is in none."""
    out: list = []
    i, n = len(days) - 1, len(days)
    while i >= 0:
        f = factors[i]
        back = n - 1 - i
        size = next(s for upto, s in STRETCHES if upto is None or back < upto)
        j = i
        while j > 0 and i - j + 1 < size and factors[j - 1] == f:
            j -= 1
        if abs(f - 1.0) >= 1e-9:
            out.append([days[j][0], days[i][0], f, days[i][1]])
        i = j - 1
    return out[::-1]


def plan(sym: str, today: date) -> dict:
    """{"spans": [...]} for one held ticker ([] = its stored days are right), or {"refused": why}. Raises on a failed read,
    and `split_auto.NotYet` while the vendor's bars do not carry the split yet."""
    from api.services import split_auto as sa
    from api.services import split_heal_rows as shr
    events = sa._events(sym, today)
    if not events:
        return {"spans": []}
    sa.require_applied(sym, events, today)
    wrong = sa.never_made(sym, events, today)
    if wrong:
        return {"refused": wrong[1]}
    stored = [(int(b["t"]), float(b["c"])) for b in sa._rows_of(sym, "D")]
    try:
        fixed, _facts, _days = sa._daily_plan(sym, events)
    except ValueError as e:
        return {"refused": str(e)}
    by = {int(b["t"]): float(b["c"]) for b in fixed if b.get("c")}
    factors = []
    for k, c in stored:
        if k not in by:
            factors.append(1.0)
            continue
        # (the plan's prices are rounded: the factor is the listed one it is nearest to)
        factors.append(min(shr.candidates(sa._iso(k), events), key=lambda f, q=c / by[k]: abs(q / f - 1.0)))
    return {"spans": stretches(stored, factors)}


def listed(today: date) -> dict:
    """{ticker: its newest split date} over LOOK_BACK_DAYS. RAISES unless the whole answer came."""
    from api.services import reference_corp_actions as rca
    from api.services import split_auto as sa
    out: dict = {}
    lo = today - timedelta(days=LOOK_BACK_DAYS)
    while lo <= today:
        hi = min(today, lo + timedelta(days=89))
        for r in rca.fetch_confirmed_splits_strict(lo.isoformat(), hi.isoformat(), timeout=20.0):
            d = str(r["execution_date"])[:10]
            if sa._price_split(r) and d > out.get(r["ticker"], ""):
                out[r["ticker"]] = d
        lo = hi + timedelta(days=1)
    return out


def _wanted(st: dict, splits: dict, today: date) -> list:
    out = []
    for sym, ex in splits.items():
        t = st["tickers"].get(sym)
        if t and t.get("ex") == ex and t.get("state") in ("right", "scaled", "refused"):
            age = (today - date.fromisoformat(t["day"])).days
            if age < 1 or ((today - date.fromisoformat(ex)).days > RECENT_DAYS and age < AGAIN_DAYS):
                continue
        out.append(sym)
    return sorted(out, key=lambda s: (splits[s], s), reverse=True)


def run(until: float, *, today: Optional[date] = None, splits=None, one=None) -> dict:
    """One pass, newest split first, to `until` (epoch seconds). What was proven before stands until it is asked again."""
    from api.services import split_auto as sa
    if not enabled() or not _lock.acquire(blocking=False):
        return {"ended": "off" if not enabled() else "already running"}
    _status.update(running=True, ended=None)
    try:
        today = today or datetime.now(_ET).date()
        st = _load()
        named = (splits or listed)(today)
        errors, ended, open_, read = 0, "done", 0, 0
        for vsym in _wanted(st, named, today):
            if time.time() >= until:
                ended = "out of time"
                break
            if errors >= BREAKER:
                ended = "breaker"
                break
            sym = sa._held(vsym)
            if sym is None:
                continue
            t = {"sym": sym, "ex": named[vsym], "day": today.isoformat()}
            try:
                r = (one or plan)(sym, today)
                errors = 0
                t.update(r, state="refused" if r.get("refused") else "scaled" if r.get("spans") else "right")
            except sa.NotYet:
                open_ += 1
                t["state"] = "waiting"
            except Exception as e:  # noqa: BLE001 - nothing is concluded: what stood stands, and it is asked again
                errors += 1
                open_ += 1
                t = {**(st["tickers"].get(vsym) or t), "state": "failed", "error": type(e).__name__}
            st["tickers"][vsym] = t
            read += 1
            if read % SAVE_EVERY == 0:
                _save(st)
            time.sleep(PAUSE_S)
        if named:
            st["tickers"] = {s: t for s, t in st["tickers"].items() if s in named}
        if ended == "done":                                   # (a ticker nobody can answer for does not hold it open)
            st["finished_at"] = time.time()
        st["last_at"] = time.time()
        if ended == "done" and not open_:
            st["night"] = today.isoformat()
        _save(st)
        n = sum(1 for t in st["tickers"].values() if t.get("spans"))
        states: dict = {}
        for t in st["tickers"].values():
            states[t["state"]] = states.get(t["state"], 0) + 1
        _status.update(ended=ended, at=st["last_at"])
        _log.info("[split-read] %s: %d tickers read on another scale; %s", ended, n, states)
        return {"ended": ended, "scaled": n, "states": states}
    finally:
        _status["running"] = False
        _lock.release()


def due(now: datetime, up_s: float) -> Optional[float]:
    """Until when a pass that starts now may run (epoch seconds), or None: nothing to do."""
    st, t = _load(), now.timestamp()
    last = float(st.get("last_at") or 0.0)
    if t - last < RETRY_S:
        return None
    a, b = (now.replace(hour=h, minute=m, second=0, microsecond=0).timestamp() for h, m in NIGHT)
    if a <= t < b:
        return None if st.get("night") == now.date().isoformat() else b
    if up_s >= BOOT_WAIT_S and (t - last >= STALE_S or not st.get("finished_at")):
        return t + CATCH_UP_S
    return None


def start_in_jobs() -> None:
    """The loop, once per process: in web's jobs process, or on the leader when it has the task back."""
    if not enabled() or _status["loop"]:
        return
    _status["loop"] = True
    from api.services import bars_cpu_pin
    born = time.monotonic()

    def _loop():
        while True:
            time.sleep(LOOK_S)
            try:
                until = due(datetime.now(_ET), time.monotonic() - born)
                if until:
                    run(until)
            except Exception as e:  # noqa: BLE001
                _log.warning("[split-read] the pass failed: %s", type(e).__name__)
                time.sleep(RETRY_S)
    bars_cpu_pin.background_thread(_loop, "split-read").start()


def status() -> dict:
    st = _load()
    states: dict = {}
    for t in st["tickers"].values():
        states[t.get("state")] = states.get(t.get("state"), 0) + 1
    return {**_status, "enabled": enabled(), "states": states, "last_at": st.get("last_at"),
            "refused": {s: t["refused"] for s, t in st["tickers"].items() if t.get("refused")}}
