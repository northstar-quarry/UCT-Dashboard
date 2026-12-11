"""LATE-REPORTED VOLUME, FOUND BY THE WHOLE MARKET'S DAILY BAR (2026-12-11). FLAG: BARS_LATE_VOLUME = 0 (default) | dry | 1.

WHY. The day's market-hours sweep found days-old closed bars whose volume changed after the first paint, in round steps
(KO 60m 2026-12-01 13:30 +1,000,000, ORCL +450,000, SPY +453,200): block trades reported LATE. A read taken before
the report lacks them, and the settle (`bars_live_store._settle_one`) reads a session once, at 20:30 ET that night. A
report after that reached bars-api only through an incidental heal, and the worker (the device packs) never.

THE CHECK, ONE VENDOR READ A SESSION FOR THE WHOLE MARKET. On bars-api, once a morning inside the daily-hole pass's own
quiet window (`bars_daily_holes.quiet`), for each of the last SESSIONS settled sessions: the vendor's grouped daily bars
(`bars_daily_holes.shared_session`, the same proven read the daily-hole pass makes, shared through R2, dated by New York),
each ticker's daily VOLUME against the sum of the 5m bars this store holds for that session's extended hours (04:00 to
20:00 ET). Where they differ by more than max(REL x the vendor's, ABS) shares the session's intraday bars here are not
the vendor's: the pair is FLAGGED. (The stored daily bar's volume is listed beside both, for the dry read.)
  * dry: the flagged pairs are logged (the largest first) and all of them written to `bars_late_volume_<date>.json`
    in DATA_DIR; nothing else.
  * 1: each flagged pair is settled AGAIN (`_settle_one` of its 5m, and of its 1m where this store holds 1m that day:
    the vendor's historical aggregates, material differences only, never an erase; then `_settle_rederive` of its
    15m / 30m / 60m), at most MAX_REREADS pairs a morning, on the settle's share of the vendor budget. Where the settle
    share is present (`settle_share`, #4806) each re-settled session is published again, so the worker and its packs
    take the same rows by its open / close guard.
NOT ARMED until the daily-hole pass's dry-run lists have been read (that pass shares the read).
"""
from __future__ import annotations

import json
import logging
import os
from datetime import date, datetime
from typing import Callable, List, Optional
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
_STATE = "bars_late_volume.json"
LOG_PAIRS = 50


def mode() -> str:
    """"0" (off, the default), "dry" or "1". Read per call."""
    m = os.environ.get("BARS_LATE_VOLUME", "0").strip().lower()
    return m if m in ("dry", "1") else "0"


def _f(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


def sessions_back() -> int:
    return max(1, int(_f("BARS_LATE_VOLUME_SESSIONS", 5)))


def rel() -> float:
    return _f("BARS_LATE_VOLUME_REL", 0.005)


def abs_shares() -> int:
    return int(_f("BARS_LATE_VOLUME_ABS", 1000))


def max_rereads() -> int:
    return int(_f("BARS_LATE_VOLUME_MAX_REREADS", 300))


def _window(ymd: int):
    from api.services import bars_fetch
    d = datetime(ymd // 10000, ymd // 100 % 100, ymd % 100, tzinfo=_ET)
    return bars_fetch._session_window(d, "eth")


def stored(sym: str, ymd: int, lo: int, hi: int) -> dict:
    """{"bars5", "v5", "has1", "vD"}: this store's 5m bars of the session's extended hours, their volume, whether it holds
    1m of them, and its daily bar's volume. READ ONLY."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    n5, v5 = c.execute("SELECT COUNT(*), SUM(v) FROM ohlcv WHERE ticker=? AND tf='5' AND ts>=? AND ts<?",
                       (sym, lo, hi)).fetchone()
    has1 = c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf='1' AND ts>=? AND ts<? LIMIT 1", (sym, lo, hi)).fetchone()
    d = c.execute("SELECT v FROM ohlcv WHERE ticker=? AND tf='D' AND ts=?", (sym, int(ymd))).fetchone()
    return {"bars5": int(n5 or 0), "v5": int(v5 or 0), "has1": has1 is not None, "vD": int(d[0]) if d and d[0] is not None else None}


def check(sessions: List[int], read: Callable[[int], dict]) -> List[dict]:
    """The flagged (ticker, session) pairs of `sessions` (YYYYMMDD): vendor daily volume against our stored 5m sum.
    A session whose read fails is skipped (logged): nothing is concluded from it."""
    out = []
    r, a = rel(), abs_shares()
    for ymd in sessions:
        try:
            market = read(ymd)
        except Exception as e:  # noqa: BLE001 - no proven answer: no conclusion
            log.warning("[late-volume] %s not read: %s", ymd, e)
            continue
        lo, hi = _window(ymd)
        for sym, bar in market.items():
            vv = int(bar[4] or 0)
            s = stored(sym, ymd, lo, hi)
            if not s["bars5"]:
                continue                                   # no intraday bars here: nothing to correct
            dv = vv - s["v5"]
            if abs(dv) > max(r * vv, a):
                out.append({"sym": sym, "ymd": int(ymd), "vendor_v": vv, "stored_5m_v": s["v5"], "bars5": s["bars5"],
                            "stored_D_v": s["vD"], "dv": dv, "has1": s["has1"]})
    out.sort(key=lambda x: -abs(x["dv"]))
    return out


def resettle(pairs: List[dict]) -> dict:
    """Mode 1: settle each flagged pair again (see the module doc), at most `max_rereads()`; the sessions touched
    published again through the settle share where it is present. Never raises for a pair."""
    from api.services import bars_live_store as bls
    st = {"asked": 0, "rows": 0, "failed": 0, "days": []}
    days = set()
    for p in pairs[:max_rereads()]:
        lo, hi = _window(p["ymd"])
        try:
            n, _lacks, _imm, answered, at = bls._settle_one(p["sym"], "5", lo, hi)
            st["asked"] += 1
            st["rows"] += n
            if p.get("has1"):
                n1, *_ = bls._settle_one(p["sym"], "1", lo, hi)
                st["rows"] += n1
            if answered:
                bls._settle_rederive(p["sym"], lo, hi, at)
            days.add(p["ymd"])
        except Exception as e:  # noqa: BLE001 - one pair never stops the rest
            st["failed"] += 1
            log.info("[late-volume] %s %s not settled again: %s", p["sym"], p["ymd"], type(e).__name__)
    try:
        from api.services import settle_share          # (#4806: absent before it merges)
    except ImportError:
        settle_share = None
    for ymd in sorted(days):
        st["days"].append(ymd)
        if settle_share is not None:
            settle_share.publish_day(date(ymd // 10000, ymd // 100 % 100, ymd % 100))
    return st


def _state() -> dict:
    try:
        with open(os.path.join(os.environ.get("DATA_DIR", "/data"), _STATE), encoding="ascii") as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _write(name: str, data) -> None:
    try:
        p = os.path.join(os.environ.get("DATA_DIR", "/data"), name)
        with open(p + ".tmp", "w", encoding="ascii") as f:
            json.dump(data, f, sort_keys=True)
        os.replace(p + ".tmp", p)
    except Exception:  # noqa: BLE001
        log.warning("[late-volume] could not write %s", name)


def tick(now: datetime, *, read=None) -> Optional[dict]:
    """bars-api's daily-hole loop, every minute: once a morning (per mode), inside that pass's quiet window, on
    bars-api only. Never raises."""
    try:
        m = mode()
        if m == "0":
            return None
        from api.services import bars_daily_holes as dh
        if dh._server["name"] != "bars-api" or not dh.quiet(now):
            return None
        today = now.astimezone(_ET).date().isoformat()
        st = _state()
        if st.get("day") == today and st.get("mode") == m:
            return None
        _write(_STATE, {"day": today, "mode": m})
        sessions = dh.calendar(now, sessions_back())
        read = read or (lambda d: dh.shared_session(d, today))
        pairs = check(sessions, read)
        out = {"day": today, "mode": m, "sessions": sessions, "flagged": len(pairs),
               "rel": rel(), "abs": abs_shares()}
        if m == "1":
            out["resettled"] = resettle(pairs)
        _write(f"bars_late_volume_{today}.json", {"stats": out, "pairs": pairs})
        log.warning("[late-volume] %s", json.dumps(out, sort_keys=True))
        for p in pairs[:LOG_PAIRS]:
            log.warning("[late-volume] %s %s vendor %d, our 5m %d (%d bars), our D %s: %+d", p["ymd"], p["sym"],
                        p["vendor_v"], p["stored_5m_v"], p["bars5"], p["stored_D_v"], p["dv"])
        return out
    except Exception as e:  # noqa: BLE001
        log.warning("[late-volume] tick failed: %s", type(e).__name__)
        return None
