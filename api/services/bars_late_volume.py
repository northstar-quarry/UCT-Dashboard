"""LATE-REPORTED VOLUME, FOUND BY THE WHOLE MARKET'S DAILY BAR (2026-12-11). FLAG: BARS_LATE_VOLUME = 0 (default) | dry | 1.

WHY. The day's market-hours sweep found days-old closed bars whose volume changed after the first paint, in round steps
(KO 60m 2026-12-01 13:30 +1,000,000, ORCL +450,000, SPY +453,200): block trades reported LATE. A read taken before
the report lacks them, and the settle (`bars_live_store._settle_one`) reads a session once, at 20:30 ET that night. A
report after that reached bars-api only through an incidental heal, and the worker (the device packs) never.

THE CHECK, ON THE DAILY-HOLE PASS'S OWN READ. On bars-api, once a morning inside that pass's quiet window
(`bars_daily_holes.quiet`, and never while the settle runs), for each of the last SESSIONS settled sessions: the
vendor's grouped daily bars (`bars_daily_holes.shared_session`, the proven read that pass makes, shared through R2, dated
by New York), each ticker's daily VOLUME against the sum of the 5m bars this store holds for that session's extended
hours (04:00 to 20:00 ET). Only tickers this store holds a 5m series of are compared. With the daily-hole pass OFF this
makes no vendor read of its own: it does nothing.

A PAIR IS FLAGGED (review of #4823) only where the difference is more than ALL of:
  * max(REL x the vendor's volume, ABS shares);
  * what per-bar IMMATERIAL gaps can explain: the settle rewrites a 5m bar only when its volume is off by more than
    max(SETTLE_VOL_REL x the bar, SETTLE_VOL_ABS shares), so up to BOUND x (SETTLE_VOL_REL x our 5m volume +
    SETTLE_VOL_ABS x our 5m bars) of difference can sit in bars the settle would leave as they are;
unless the difference is BLOCK-SHAPED (follow-up review of #4823: the bound is about 2% of the day plus 19,200 shares and hid
the large caps' blocks, SPY's +453,200 among them): a whole number of hundreds, at least BLOCK shares, in the day's
total, or in ONE 5m bar's gap alone (`bar_blocks`: read for at most SAMPLE pairs the bound would remove, the largest
first); and never for a ticker with a split declared inside the window (the adjusted daily and the old-basis 5m always differ),
nor for a pair whose re-settle wrote nothing within QUIET_DAYS (remembered). Flagged pairs are ranked by RELATIVE size,
round-lot ("looks like a block": a whole number of hundreds, at least BLOCK shares) first.
  * dry: the flagged pairs are logged and written to `bars_late_volume_<date>.json` with, per session, the whole
    distribution of |difference| / vendor volume (median, p90, p99, how many over the threshold and over the bound,
    how many the bound removed and the largest of them),
    and for a SAMPLE of the top pairs, read-only, how many of the day's 5m bars the settle WOULD write (`_material`, on
    the settle's share of the vendor budget).
  * 1: each flagged pair is settled again (`_settle_one` of its 5m, and of its 1m where held; then `_settle_rederive`),
    at most MAX_REREADS a morning, on the settle's budget; a pair whose re-read was ANSWERED and wrote nothing is
    remembered for QUIET_DAYS (a failed read is asked again). Where
    the settle share is present (`settle_share`, #4806) each re-settled session is published again.
NOT ARMED until the daily-hole pass's dry-run lists have been read.
"""
from __future__ import annotations

import json
import logging
import os
from datetime import date, datetime, timedelta
from typing import Callable, List, Optional
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
_STATE = "bars_late_volume.json"
_QUIET = "bars_late_volume_quiet.json"
LOG_PAIRS = 50
BLOCK = 10_000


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


def bound_share() -> float:
    return _f("BARS_LATE_VOLUME_BOUND", 1.0)


def max_rereads() -> int:
    return int(_f("BARS_LATE_VOLUME_MAX_REREADS", 300))


def sample_size() -> int:
    return int(_f("BARS_LATE_VOLUME_SAMPLE", 30))


def quiet_days() -> int:
    return int(_f("BARS_LATE_VOLUME_QUIET_DAYS", 7))


def _window(ymd: int):
    from api.services import bars_fetch
    d = datetime(ymd // 10000, ymd // 100 % 100, ymd % 100, tzinfo=_ET)
    return bars_fetch._session_window(d, "eth")


def _five_series() -> set:
    """The tickers this store holds a 5m series of (series_meta: one row a series, no table scan)."""
    from api.services import bars_sqlite
    try:
        return {str(r[0]) for r in bars_sqlite._conn().execute("SELECT ticker FROM series_meta WHERE tf='5'")}
    except Exception:  # noqa: BLE001 - unknown: every ticker is asked (as the per-ticker read decides)
        return set()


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


def split_in(sym: str, frm: date, to: date) -> bool:
    """A split declared (cache only, never a fetch) dated inside [frm, to]."""
    try:
        from api.services.intraday_split_heal import declared_splits_cached
        return any(frm.isoformat() <= str(s[0])[:10] <= to.isoformat() for s in declared_splits_cached(sym))
    except Exception:  # noqa: BLE001
        return False


def immaterial_bound(v5: int, bars5: int) -> float:
    """The most difference that 5m bars the settle would NOT rewrite can hold (see the module doc)."""
    from api.services import bars_live_store as bls
    return bound_share() * (bls.SETTLE_VOL_REL * v5 + bls.SETTLE_VOL_ABS * bars5)


def _looks_like_block(dv: int) -> bool:
    return abs(dv) >= BLOCK and abs(dv) % 100 == 0


def _pct(xs: List[float], q: float) -> Optional[float]:
    if not xs:
        return None
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(q * (len(xs) - 1) + 0.5))], 6)


def _load(name: str) -> dict:
    try:
        with open(os.path.join(os.environ.get("DATA_DIR", "/data"), name), encoding="ascii") as f:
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


def check(sessions: List[int], read: Callable[[int], dict], today: Optional[date] = None,
          quiet: Optional[dict] = None, held5: Optional[set] = None) -> tuple:
    """(flagged pairs ranked, per-session distribution). A session whose read fails concludes nothing (logged)."""
    r, a = rel(), abs_shares()
    today = today or datetime.now(_ET).date()
    quiet = quiet or {}
    held5 = _five_series() if held5 is None else held5
    frm = date(sessions[0] // 10000, sessions[0] // 100 % 100, sessions[0] % 100) if sessions else today
    out, dist, bounded = [], {}, []
    splits: dict = {}
    for ymd in sessions:
        try:
            market = read(ymd)
        except Exception as e:  # noqa: BLE001 - no proven answer: no conclusion
            log.warning("[late-volume] %s not read: %s", ymd, e)
            continue
        lo, hi = _window(ymd)
        ratios, over, over_bound, skipped = [], 0, 0, {"split": 0, "quiet": 0, "bound_removed": 0}
        for sym, bar in market.items():
            if held5 and sym not in held5:
                continue
            vv = int(bar[4] or 0)
            s = stored(sym, ymd, lo, hi)
            if not s["bars5"]:
                continue                                   # no intraday bars here: nothing to correct
            dv = vv - s["v5"]
            if vv > 0:
                ratios.append(abs(dv) / vv)
            if abs(dv) <= max(r * vv, a):
                continue
            over += 1
            pair = {"sym": sym, "ymd": int(ymd), "vendor_v": vv, "stored_5m_v": s["v5"], "bars5": s["bars5"],
                    "stored_D_v": s["vD"], "dv": dv, "rel": round(abs(dv) / vv, 6) if vv else None,
                    "block": _looks_like_block(dv), "has1": s["has1"]}
            if abs(dv) <= immaterial_bound(s["v5"], s["bars5"]) and not pair["block"]:
                skipped["bound_removed"] += 1              # bars the settle would leave can hold all of it, unless
                bounded.append(pair)                       # one bar's gap alone is a block (`bar_blocks`)
                continue
            over_bound += 1
            if sym not in splits:
                splits[sym] = split_in(sym, frm, today)
            if splits[sym]:
                skipped["split"] += 1                      # the adjusted daily and the old-basis 5m always differ
                continue
            if str(quiet.get(f"{sym}:{ymd}", "")) >= today.isoformat():
                skipped["quiet"] += 1                      # settled again lately and nothing was written
                continue
            out.append(pair)
        dist[str(ymd)] = {"compared": len(ratios), "median": _pct(ratios, 0.5), "p90": _pct(ratios, 0.9),
                          "p99": _pct(ratios, 0.99), "over_threshold": over, "over_bound": over_bound, **skipped}
    out.sort(key=lambda x: (not x["block"], -(x["rel"] or 0)))
    bounded.sort(key=lambda x: -abs(x["dv"]))
    for ymd, d in dist.items():
        d["bound_largest"] = [{"sym": b["sym"], "dv": b["dv"]} for b in bounded if str(b["ymd"]) == ymd][:5]
    return out, dist, bounded


def bar_blocks(sym: str, ymd: int) -> dict:
    """READ-ONLY, one vendor read (on the settle's share of the budget): the session's 5m from the vendor against ours:
    {"vendor_bars", "would_write" (bars the settle would write, `_material`), "blocks" ([(t, gap)] of bars whose gap
    alone is a whole number of hundreds, at least BLOCK shares)}."""
    from api.services import bars_live_store as bls
    lo, hi = _window(ymd)
    bls._settle_take()
    got = [b for b in bls._fetch(sym, 5, lo * 1000, hi * 1000 - 1) if lo <= int(b["t"]) < hi]
    held = bls._stored_rows(sym, "5", lo, hi)
    blocks = []
    for b in got:
        r = held.get(int(b["t"]))
        gap = int(b.get("v") or 0) - (int(r[5] or 0) if r is not None else 0)
        if _looks_like_block(gap):
            blocks.append([int(b["t"]), gap])
    return {"vendor_bars": len(got), "would_write": sum(1 for b in got if bls._material(b, held.get(int(b["t"])))),
            "blocks": blocks}


def promote_blocks(bounded: List[dict], quiet: Optional[dict] = None, today: Optional[date] = None,
                   since: Optional[date] = None) -> List[dict]:
    """The pairs the bound removed (the largest first, at most SAMPLE read) whose one 5m bar's gap is a block: flagged
    after all, marked `block` with that bar. A ticker with a split in the WINDOW (from `since`, its first session, as
    `check` judges it: review of #4833), or a quiet pair, stays out."""
    today = today or datetime.now(_ET).date()
    quiet = quiet or {}
    out = []
    for p in bounded[:sample_size()]:
        if str(quiet.get(f"{p['sym']}:{p['ymd']}", "")) >= today.isoformat():
            continue
        d0 = since or date(p["ymd"] // 10000, p["ymd"] // 100 % 100, p["ymd"] % 100)
        if split_in(p["sym"], d0, today):
            continue
        try:
            got = bar_blocks(p["sym"], p["ymd"])
        except Exception as e:  # noqa: BLE001 - unread: not promoted
            log.info("[late-volume] %s %s not read for blocks: %s", p["sym"], p["ymd"], type(e).__name__)
            continue
        if got["blocks"]:
            out.append(dict(p, block=True, block_bars=got["blocks"]))
    return out


def would_write(pairs: List[dict]) -> List[dict]:
    """Dry, READ-ONLY: for the first SAMPLE pairs, `bar_blocks` (one vendor read each, on the settle's budget)."""
    out = []
    for p in pairs[:sample_size()]:
        try:
            got = bar_blocks(p["sym"], p["ymd"])
            out.append({"sym": p["sym"], "ymd": p["ymd"], "vendor_bars": got["vendor_bars"],
                        "would_write": got["would_write"], "blocks": got["blocks"]})
        except Exception as e:  # noqa: BLE001
            out.append({"sym": p["sym"], "ymd": p["ymd"], "error": type(e).__name__})
    return out


def resettle(pairs: List[dict], today: Optional[date] = None) -> dict:
    """Mode 1: settle each flagged pair again (see the module doc), at most `max_rereads()`; a pair that wrote nothing
    is remembered for `quiet_days()`; the sessions touched are published again through the settle share where present.
    Never raises for a pair."""
    from api.services import bars_live_store as bls
    today = today or datetime.now(_ET).date()
    st = {"asked": 0, "rows": 0, "failed": 0, "nothing_written": 0, "unanswered": 0, "days": []}
    days = set()
    quiet = _load(_QUIET)
    until = (today + timedelta(days=quiet_days())).isoformat()
    for p in pairs[:max_rereads()]:
        lo, hi = _window(p["ymd"])
        try:
            n, _lacks, _imm, answered, at = bls._settle_one(p["sym"], "5", lo, hi)
            st["asked"] += 1
            if p.get("has1"):
                n1, *_ = bls._settle_one(p["sym"], "1", lo, hi)
                n += n1
            st["rows"] += n
            if answered:
                bls._settle_rederive(p["sym"], lo, hi, at)
            if n:
                days.add(p["ymd"])
            elif answered:
                st["nothing_written"] += 1
                quiet[f"{p['sym']}:{p['ymd']}"] = until     # answered and nothing to write: not asked again for a while
            else:
                st["unanswered"] += 1                       # a failed read is asked again tomorrow
        except Exception as e:  # noqa: BLE001 - one pair never stops the rest
            st["failed"] += 1
            log.info("[late-volume] %s %s not settled again: %s", p["sym"], p["ymd"], type(e).__name__)
    _write(_QUIET, {k: v for k, v in quiet.items() if v >= today.isoformat()})
    try:
        from api.services import settle_share          # (#4806: absent before it merges)
    except ImportError:
        settle_share = None
    for ymd in sorted(days):
        st["days"].append(ymd)
        if settle_share is not None:
            settle_share.publish_day(date(ymd // 10000, ymd // 100 % 100, ymd % 100))
    return st


def tick(now: datetime, *, read=None) -> Optional[dict]:
    """bars-api's daily-hole loop, every minute: once a morning (per mode), inside that pass's quiet window, never while
    the settle runs, on bars-api only, and only while the daily-hole pass reads (it shares that read). Never raises."""
    try:
        m = mode()
        if m == "0":
            return None
        from api.services import bars_daily_holes as dh
        from api.services import bars_live_store as bls
        if dh.mode() == "off" or dh._server["name"] != "bars-api" or not dh.quiet(now) or bls._settle.get("running"):
            return None
        today = now.astimezone(_ET).date()
        st = _load(_STATE)
        if st.get("day") == today.isoformat() and st.get("mode") == m:
            return None
        _write(_STATE, {"day": today.isoformat(), "mode": m})
        sessions = dh.calendar(now, sessions_back())
        read = read or (lambda d: dh.shared_session(d, today.isoformat()))
        quiet = _load(_QUIET)
        pairs, dist, bounded = check(sessions, read, today, quiet)
        promoted = promote_blocks(bounded, quiet, today,
                                  date(sessions[0] // 10000, sessions[0] // 100 % 100, sessions[0] % 100))
        pairs = sorted(pairs + promoted, key=lambda x: (not x["block"], -(x["rel"] or 0)))
        out = {"day": today.isoformat(), "mode": m, "sessions": sessions, "flagged": len(pairs),
               "promoted_blocks": len(promoted), "rel": rel(),
               "abs": abs_shares(), "bound": bound_share(), "distribution": dist}
        if m == "dry":
            out["would_write"] = would_write(pairs)
        else:
            out["resettled"] = resettle(pairs, today)
        _write(f"bars_late_volume_{today.isoformat()}.json", {"stats": out, "pairs": pairs})
        log.warning("[late-volume] %s", json.dumps(out, sort_keys=True))
        for p in pairs[:LOG_PAIRS]:
            log.warning("[late-volume] %s %s vendor %d, our 5m %d (%d bars), our D %s: %+d (%.2f%%%s)", p["ymd"],
                        p["sym"], p["vendor_v"], p["stored_5m_v"], p["bars5"], p["stored_D_v"], p["dv"],
                        100 * (p["rel"] or 0), ", a block" if p["block"] else "")
        return out
    except Exception as e:  # noqa: BLE001
        log.warning("[late-volume] tick failed: %s", type(e).__name__)
        return None
