"""A 15m BAR THAT IS NOT ITS OWN 5m, once the session is settled (2026-12-13). ONE SWITCH: BARS_15M_FROM_5M.

WHY. AZO 2026-12-10 19:00 ET, 60m with extended hours: /api/bars served a high of 3162.05 (the 16:00 close) while the
stored 1m and 5m highs of that hour were 3154.99. bars-api serves the extended 60m from its STORED 15m with no check
(`routers/bars._serve_eth_hourly`), and the late-wick guard (`bars_sqlite._without_late_wicks`) judges only a provider
read that LENGTHENS a bar the store already holds, of an EARLIER ET day.

WHO WROTE IT (read from the writers, not measured from production rows). The settle derives the day's 15m from its 5m
(`bars_live_store._settle_rederive`, every covered ticker, material differences), so a 15m the settle wrote IS its 5m.
The suspect is a write of the vendor's NATIVE 15m after it: `bars_fetch._delta_intraday`'s 30m / 60m heal persists the
native 15m base for the rows its store lacks or its last 8 hours (`_delta_keep_bar`; the 8 hours run from the STORED
tail, so every 15m of the evening stays re-writable until the next session's 04:00 bars land), and the 15m delta / cold
fetch writes the native 15m likewise. The vendor's native 15m carries late prints its 5m never had (`bars_own_wicks`
WHY: SPY / META / CRWD 2026-12-07), and on the same ET day the late-wick guard lets the bar through.

WHAT. For each of the last SESSIONS settled sessions (the extended window), every ticker with 5m rows there: a stored
15m bucket whose three 5m rows are ALL stored, whose open and close are within BASIS_TOL of theirs (another basis is
never rebuilt: `basis`), and that differs from their resample (`_differs`: a price past half a PRICE_DP tick, or
the volume past the settle's own floor; a stored price inside the tick is KEPT, `_keep_precise`), becomes that resample. Then every 30m / 60m bucket holding a rebuilt 15m that
bars-api holds a row for, is re-derived from the 15m it holds as they will stand (the settle's own derivation,
`_resample_derived`, over the stored 15m: an extended hour often holds fewer than four).
A bucket the spike repair changed (it, or a shorter bar inside it) is left as it is (`spike_repaired`); a bucket with a
5m missing is left (`incomplete`: the longer bar may be the missing 5m's). (2026-12-15) The same 5m -> 15m rule as
BARS_DERIVE_FROM_BASE, so the same base guard (`bars_fetch._derive_guard`): an extended-hours bucket never takes an
isolated stray print of its base (`spike_base`: AAON 15m 2026-05-07 07:15 ET, high 120 -> 143 from one 5m), and a thin
one is never WIDENED by it (`thin_widen`); a narrowing stays this pass's own (the AZO 19:00 late close print). (2026-12-18)
A thin regular-hours bucket keeps its stored bar (`thin_rth`, the same guard). Nothing is inserted, nothing deleted.
THE WRITE: compare-and-set (`bars_vendor_check._swap`: only where the row is still exactly what was read; history_rev
moves, so a browser holding the bar replaces it), each row logged (old and new) to `<DATA_DIR>/bars_15m_from_5m_log.jsonl`
BEFORE it is written. `undo` puts back, once, every logged row still exactly as written. At most MAX_ROWS a night.
WHEN. The bars-api leader's settle loop, after the night fill and the own-wicks pass, in quiet hours only
(`bars_vendor_check._must_stop`: never 04:00-20:00 ET, never beside the night fill or a split run), once per (settled
day, mode). The last SESSIONS sessions every night, so a session is judged again on the nights after its own: after the
next session's 04:00 bars have moved the heal's 8-hour reach past it. Local reads only: NO vendor call.
ONE SWITCH: BARS_15M_FROM_5M = "0" (default: off) | "dry" (logs each bar as stored and as it would be, `[15m-from-5m]
(dry)`, writes nothing) | "1" | "undo". ⛔ dry FIRST: the device packs hold the worker's copy, so a bar corrected here
alone is painted from the pack and then redrawn until `pack_reconcile` (with PACK_RECONCILE_HL=1) carries it over.
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import datetime
from typing import Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
SESSIONS = max(1, int(os.environ.get("BARS_15M_FROM_5M_SESSIONS", "3") or 3))
MAX_ROWS = max(1, int(os.environ.get("BARS_15M_FROM_5M_MAX_ROWS", "20000") or 20000))
LOG_BARS = 80
DERIVED = ("30", "60")
_FILE, _LOG_FILE = "bars_15m_from_5m.json", "bars_15m_from_5m_log.jsonl"
_COUNTS = ("tickers", "changed_tickers", "bars", "rows_15", "rows_derived", "written", "incomplete", "basis",
           "spike_repaired", "spike_base", "thin_widen", "thin_rth", "failed")
_state: dict = {"night": None, "ended": None, **{k: 0 for k in _COUNTS}}


def mode() -> str:
    """"off" (the default) | "dry" | "on" | "undo"."""
    v = os.environ.get("BARS_15M_FROM_5M", "0").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry", "undo": "undo"}.get(v, "off")


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _bucket(tf: str, t: int) -> int:
    from api.services import bars_fetch
    return int(bars_fetch._derived_bucket_start(tf, int(t)))


def _quarters(tf: str, b: int) -> List[int]:
    """The 15m keys a `tf` (30 / 60) bucket starting at `b` is derived from."""
    return [k for k in range(b, b + int(tf) * 60, 900) if _bucket(tf, k) == b]


def _bar(r) -> dict:
    return {"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}


def _five(b: dict) -> tuple:
    return (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b.get("v") or 0))


def _valid(r) -> bool:
    return r is not None and None not in r[1:6]


_PX = (("o", 1), ("h", 2), ("l", 3), ("c", 4))


def _same_px(a, b) -> bool:
    """One price, inside the 5m's own rounding: the 5m are stored at PRICE_DP, a native 15m may carry a 5th decimal
    (ABAT 15m 2026-12-09 12:00 ET: o 0.82675 over its 5m's 0.8268). Rounded apart, they are still the same price
    (`bars_fetch.same_price`, the one definition)."""
    from api.services.bars_fetch import same_price
    return same_price(a, b)


def _differs(b: dict, r) -> bool:
    """The resample `b` differs from the stored row `r` past rounding: a price outside half a PRICE_DP tick, or the
    volume past the settle's own floor (`bars_live_store._material`'s volume rule). The first dry night (2026-12-13)
    planned 903 15m rewrites with `_material`'s 4-dp compare, most of them a 5th decimal LOST, never a defect."""
    from api.services import bars_live_store as bls
    if any(not _same_px(b[k], r[i]) for k, i in _PX):
        return True
    bv, sv = int(b.get("v") or 0), int(r[5] or 0)
    return abs(bv - sv) > max(bls.SETTLE_VOL_REL * bv, bls.SETTLE_VOL_ABS)


def _keep_precise(b: dict, r) -> dict:
    """The rewrite keeps every stored price that is the same price (`_same_px`): only the defect moves."""
    out = dict(b)
    for k, i in _PX:
        if _same_px(b[k], r[i]):
            out[k] = r[i]
    return out


def plan(sym: str, lo: int, hi: int) -> Tuple[Dict[str, List[tuple]], dict]:
    """({tf: [(start, the stored (o, h, l, c, v), the rebuilt (o, h, l, c, v))]}, counts) of one session [lo, hi).
    READ ONLY (SQL of its own, never the store's read door: what it writes is what it compared)."""
    from api.services import bars_fetch, bars_live_store as bls, settle_share, spike_share
    counts = {"incomplete": 0, "basis": 0, "spike_repaired": 0, "spike_base": 0, "thin_widen": 0, "thin_rth": 0}
    five = bls._stored_rows(sym, "5", lo, hi)
    held15 = bls._stored_rows(sym, "15", lo, hi)
    out: Dict[str, List[tuple]] = {}
    if not five or not held15:
        return out, counts
    near5 = {t: _bar(p) for t, p in five.items() if _valid(p)}
    keys5 = sorted(near5)
    new15: Dict[int, dict] = {}
    for t, r in sorted(held15.items()):
        if not _valid(r) or t % 900:
            continue
        parts = [five.get(k) for k in range(t, t + 900, 300)]
        if not all(_valid(p) for p in parts):
            counts["incomplete"] += 1 if any(_valid(p) for p in parts) else 0
            continue
        made = bars_fetch._resample_derived("15", [_bar(p) for p in parts])
        if len(made) != 1 or int(made[0]["t"]) != t or not _differs(made[0], r):
            continue
        b = _keep_precise(made[0], r)
        if not (spike_share._near(b["o"], r[1]) and spike_share._near(b["c"], r[4])):
            counts["basis"] += 1                 # another basis than its own 5m: never rebuilt from them
            continue
        if settle_share._spike_repaired(sym, "15", t):
            counts["spike_repaired"] += 1        # the spike repair's own high / low stay
            continue
        b = bars_fetch._derive_guard("15", t, b, r, bars_fetch._derive_near(keys5, near5, t, t + 900), counts,
                                     narrow=False, end=t + 900)   # never a stray print of the base (the rule's guard)
        if b is None or not _differs(b, r):
            continue
        new15[t] = b
        out.setdefault("15", []).append((t, tuple(r[1:6]), _five(b)))
    if not new15:
        return out, counts
    after15 = {t: _bar(r) for t, r in held15.items() if _valid(r)}
    after15.update(new15)
    keys15 = sorted(after15)
    for tf in DERIVED:
        buckets = sorted({_bucket(tf, t) for t in new15})
        held = bls._stored_rows(sym, tf, min(buckets), max(buckets) + 1)
        for b0 in buckets:
            r, parts = held.get(b0), [after15[k] for k in _quarters(tf, b0) if k in after15]
            if not _valid(r) or not parts:
                continue
            made = [b for b in bars_fetch._resample_derived(tf, parts) if int(b["t"]) == b0]
            if len(made) != 1 or not _differs(made[0], r):
                continue
            if settle_share._spike_repaired(sym, tf, b0):
                counts["spike_repaired"] += 1
                continue
            end = bars_fetch._bucket_end(tf, b0, int(tf) * 60)
            g = bars_fetch._derive_guard(tf, b0, _keep_precise(made[0], r), r,
                                         bars_fetch._derive_near(keys15, after15, b0, end), counts, narrow=False,
                                         end=end)
            if g is None or not _differs(g, r):
                continue
            out.setdefault(tf, []).append((b0, tuple(r[1:6]), _five(g)))
    return out, counts


def due(now: datetime) -> Optional[int]:
    """The settled day to look back from, or None."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, bars_vendor_check as vc
    night = int(bls._settle.get("done_ymd") or 0)
    if mode() == "off" or not (night and bls.SETTLE_ENABLED and bls.enabled()) or vc._must_stop(now) \
            or fill.due(now) is not None:
        return None
    try:
        with open(_path(_FILE), encoding="utf-8") as f:
            if json.load(f) == [night, mode()]:
                return None
    except (OSError, ValueError):
        pass
    return night


def _words(x) -> str:
    return "o %.8g h %.8g l %.8g c %.8g v %d" % tuple(x)


def run(night: int, clock=None) -> dict:
    """One night: the last SESSIONS sessions up to `night`, every ticker with 5m rows there (`bars_night_fill.tickers`)."""
    from api.services import bars_api_roles, bars_night_fill as fill, bars_vendor_check as vc
    from api.services import intraday_split_heal as ish
    clock, how = clock or (lambda: datetime.now(_ET)), mode()
    _state.update(night=night, ended="done", **{k: 0 for k in _COUNTS})
    if how == "off":
        _state["ended"] = "off"
        return dict(_state)
    bars_api_roles.leader_only("15m from 5m")
    if how == "undo":
        _state["written"] = undo()
    wins = fill.windows(night)[-SESSIONS:]
    for sym in () if how == "undo" else fill.tickers(wins[0][0]):
        if vc._must_stop(clock()):
            _state["ended"] = "out of time"
            break
        if _state["written"] >= MAX_ROWS:
            _state["ended"] = "tonight's rows are spent"
            break
        busy = time.thread_time()
        _state["tickers"] += 1
        try:
            found: Dict[str, List[tuple]] = {}
            for lo, hi in wins:
                got, counts = plan(sym, lo, hi)
                for k, v in counts.items():
                    _state[k] += v
                for tf, rows in got.items():
                    found.setdefault(tf, []).extend(rows)
            if not found:
                continue
            _state["changed_tickers"] += 1
            for tf in ("15",) + DERIVED:
                for x in found.get(tf, ()):
                    if _state["bars"] < LOG_BARS:
                        _log.warning("[15m-from-5m]%s %s %sm %s: %s -> %s", "" if how == "on" else " (dry)", sym, tf,
                                     datetime.fromtimestamp(x[0], _ET).strftime("%Y-%m-%d %H:%M ET"), _words(x[1]),
                                     _words(x[2]))
                    _state["bars"] += 1
                    _state["rows_15" if tf == "15" else "rows_derived"] += 1
            if how == "on":
                with open(_path(_LOG_FILE), "a", encoding="utf-8") as f:     # first: what it may have to put back
                    f.write("".join(json.dumps([sym, tf, t, list(old), list(new)]) + "\n"
                                    for tf, rows in found.items() for t, old, new in rows))
                for tf in ("15",) + DERIVED:                                 # the base first
                    if found.get(tf):
                        _state["written"] += vc._swap(sym, tf, found[tf])
                ish._invalidate_served_caches(sym, sorted(found))
        except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its bars as they are
            _state["failed"] += 1
            _log.info("[15m-from-5m] %s: %s", sym, type(e).__name__)
        time.sleep(vc.REST * (time.thread_time() - busy))
    if _state["ended"] == "done":
        tmp = _path(_FILE) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump([night, how], f)
        os.replace(tmp, _path(_FILE))
    _log.warning("[15m-from-5m] (%s) %s", how, json.dumps(_state, sort_keys=True))
    return dict(_state)


def undo() -> int:
    """Put back every row the log names that is still exactly as written, newest first, once. How many."""
    from api.services import bars_vendor_check as vc, intraday_split_heal as ish
    try:
        with open(_path(_LOG_FILE), encoding="utf-8") as f:
            rows = [json.loads(x) for x in f if x.strip()]
    except OSError:
        return 0
    n = 0
    for sym, tf, t, old, new in reversed(rows):
        n += vc._swap(sym, tf, [(int(t), tuple(new), tuple(old))])
        ish._invalidate_served_caches(sym, [tf])
    os.replace(_path(_LOG_FILE), _path(_LOG_FILE) + ".undone")
    return n


def status() -> dict:
    return {"mode": mode(), **_state}
