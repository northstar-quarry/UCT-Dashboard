"""A 15m, 30m or 60m BAR THAT REACHES PAST OUR OWN 5m is put right (2026-12-10).

WHY. A 30m / 60m heal used to store the vendor's 15m of up to 14 days over ours (`bars_fetch._delta_intraday`), and with
it prints the vendor added days later: on 2026-12-07 the 11:15 ET 15m of SPY (724.02), META (644.385), CRWD and some 20
more, while our own 5m, read that evening, never had them. The vendor check cannot see it: the vendor's 5m has them too.

WHAT. In the last settled sessions (`bars_night_fill.SESSIONS`), regular hours, a stored 15m / 30m / 60m bar whose OPEN
and CLOSE are those of our 5m bars inside it, and whose high or low is beyond theirs by over MIN_WICK (below it the eye
sees nothing), takes THEIR high and low. Only where every 5m bar of it is stored: with one missing, the longer wick may
be the missing bar's. Its volume stays: the print's shares did trade, it is its price that is out of place. Local reads
only, no vendor call.

⛔ WRITTEN ONLY IF LISTED (`ffseed_known_wrong`, the device packs' list): the very bar, to the very prices. A device paints
its pack before our answer, so any other bar corrected here would be painted as it was and then redrawn. What is not on
the list is logged, dry or not; and not even that where our 5m hold over SHORT less volume than the bar (they may lack
trades).

A 5m BAR is written on the list's word alone (SMTC 12-07 11:25: our own 5m had the print too), and first: the 15m over
it is then made of it.

⭐ THE LISTED BARS OF EVERY OLDER DAY (2026-12-30, `any_date`), on the list's word alone. WHY. The vendor's bad print of
2026-11-06 10:00 ET (AAPL 15m low 339.105 for 340.21, PLTR 157.39 for 160.90) is on the list for 784 tickers at 15m and
774 at 30m, because /api/bars had it right on 2026-12-10 and the packs did not. On 2026-12-29 /api/bars served the wrong
bar itself: 721 of the 784 at 15m, and in 706 of those it is what our own 5m make, which hold the print too. (The 5m of
645 tickers are on the list since then: `ffseed_known_wrong`.)
WHO BROUGHT IT BACK: the pack comparison (`pack_reconcile._correct_bars_api`, PACK_RECONCILE_HL). An extended-hours
pack's 10:00 hour is made of the worker's own 15m, which no list corrects; it differed from ours, the vendor (whose 5m
has the print too) agreed with the pack, and our 5m were made the vendor's and our 15m / 30m made of them again. 157
series still say when: their last change of held history starts at that very bar, on nights from 2026-12-14 to 12-29 and
most (140) on 12-25 from 06:00Z to 11:18Z (a holiday: that comparison runs all day). It leaves a bar the spike repair
RECORDED (`spike_repaired_keys`), as the derived-bar rule, the vendor check, the reseal and the merges do; that day was
repaired before the record existed (2026-11-29).
SO: a stored bar whose four prices are the listed WRONG ones, to 4 decimals, becomes the listed right one (its volume
stays unless the list names one: the packs hold that one). Any other stored bar is left as it is, a bar an un-reverted
split repair wrote too (`held`). And EACH listed 5m / 15m bar whose list entry only takes a wick off (same open, same
close), wrong or right now, is recorded as repaired BEFORE anything is written, so none of those puts the print back;
the 30m / 60m are then made of it as they stand. Every settled night again (the settle's own re-derive does not ask the
record; it runs over the days it settles): a bar that came back all the same is put right again. Then the day's object
goes to R2 where its record changed (`spike_share.publish_day`; `republish_step` only looks back 45 days): the history
lake lays those highs and lows over its own bars, whatever the day's age.
No vendor call, nothing that is not on the list, nothing inserted or deleted.

WHEN. Once a night after the night fill, the leader only, 20:00 to 04:00 ET, after the split check; again the same night
when the setting or the list changed. The older days first.
ONE SWITCH: BARS_OWN_WICKS = "dry" (default: every ticker; logs each bar as it is and as it would be, a listed one as
LISTED; the older days' counts by timeframe under `older`) | "1" (the listed tickers) | "undo" (puts back, once, every
bar it wrote that is still as written, takes its records back, and sends those days again) | "0" (off).
"""
from __future__ import annotations

import json
import logging
import os
import time
import zlib
from datetime import date, datetime
from functools import lru_cache
from typing import Optional

_log = logging.getLogger(__name__)
MIN_WICK, SHORT = 0.001, 0.10
LOG_BARS = 80
STEPS = {"15": 900, "30": 1800, "60": 3600}
#: the timeframes whose recorded key keeps every writer off the bar, and off the longer bars over it
HOLD = ("5", "15")
OLDER = ("wrong", "right", "other", "none", "held", "recorded", "written")
_FILE, _LOG_FILE = "bars_own_wicks.json", "bars_own_wicks_log.jsonl"
_state: dict = {"night": None, "ended": None, "tickers": 0, "bars": 0, "listed": 0, "written": 0, "failed": 0,
                "older": {}, "sent": []}


def mode() -> str:
    """"dry" | "on" | "undo" | "off"."""
    v = os.environ.get("BARS_OWN_WICKS", "dry").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "undo": "undo", "0": "off", "off": "off", "false": "off"}.get(v, "dry")


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def listed(lo: int, hi: int) -> dict:
    """{(ticker, tf, start, its four wrong prices, its four right ones)} of the packs' list in [lo, hi), by ticker."""
    from api.services import ffseed_known_wrong as kw
    out: dict = {}
    for tf in ("5", *STEPS):
        for sym, rows in (kw._load(kw.PATH)["fix"].get(tf) or {}).items():
            for t, old, new in rows:
                if lo <= t < hi:
                    out.setdefault(sym, set()).add((tf, t, _four(old), _four(new)))
    return out


def _four(b) -> tuple:
    return tuple(round(float(x), 4) for x in b[:4])


def older(lo: int) -> dict:
    """{ticker: [(tf, start, its four wrong prices, the right bar as listed)]} of the packs' list before `lo`, each
    ticker's shorter timeframes first: a longer bar is made of them."""
    from api.services import ffseed_known_wrong as kw
    out: dict = {}
    for tf in ("5", *STEPS):
        for sym, rows in (kw._load(kw.PATH)["fix"].get(tf) or {}).items():
            for t, old, new in rows:
                if t < lo:
                    out.setdefault(sym, []).append((tf, int(t), _four(old), tuple(new)))
    return out


def _wick_off(old: tuple, new) -> bool:
    """The listed right bar is the wrong one with a wick taken off: the same open and close, a range inside it."""
    (o, h, l, c), (o2, h2, l2, c2) = old, _four(new)
    return (o, c) == (o2, c2) and h2 <= h and l2 >= l


def _one_older(sym: str, rows, n: dict, days: set, how: str) -> None:
    """One ticker's listed bars of the older days (`any_date`)."""
    from api.services import bars_live_store as bls, bars_regrain, bars_sqlite, bars_vendor_check as vc
    from api.services import intraday_split_heal as ish, spike_repair
    wrong: dict = {}
    keep: dict = {}
    for tf, t, old, new in rows:
        r = bls._stored_rows(sym, tf, t, t + 1).get(t)
        now = None if r is None or None in r[1:6] else _four(r[1:6])
        kind = "none" if now is None else "wrong" if now == old else "right" if now == _four(new) else "other"
        if kind == "wrong" and t in bars_regrain._held_keys(bars_sqlite._conn(), sym, tf):
            kind = "held"
        n[tf][kind] += 1
        if kind == "wrong":
            to = (*new[:4], new[4] if len(new) > 4 and new[4] is not None else r[5])
            wrong.setdefault(tf, []).append((t, tuple(r[1:6]), to))
            if sum(x["wrong"] for x in n.values()) <= LOG_BARS:
                _log.warning("[own-wicks]%s LISTED %s %sm %s: %s -> %s", "" if how == "on" else " (dry)", sym, tf,
                             datetime.fromtimestamp(t, vc._ET).strftime("%Y-%m-%d %H:%M ET"), vc._words(r[1:6]),
                             vc._words(to))
        if kind in ("wrong", "right") and tf in HOLD and _wick_off(old, new):
            days.add(spike_repair._et_ymd(t))
            if t not in spike_repair.repaired_keys(sym, tf, t, t + 1):
                keep.setdefault(tf, []).append(t)
                n[tf]["recorded"] += 1
    if how != "on" or not (wrong or keep):
        return
    with open(_path(_LOG_FILE), "a", encoding="utf-8") as f:              # first: what it may have to put back
        f.write("".join(json.dumps([sym, tf, t, None, None]) + "\n" for tf, ts in keep.items() for t in ts))
        f.write("".join(json.dumps([sym, tf, *x]) + "\n" for tf, got in wrong.items() for x in got))
    for tf, ts in keep.items():                                            # then the record, then the bars
        spike_repair.record_keys(sym, tf, ts, time.time())
    for tf, got in wrong.items():
        n[tf]["written"] += vc._swap(sym, tf, got)
    if wrong:
        ish._invalidate_served_caches(sym, ["5", *STEPS])


def any_date(lo: int, how: str, clock) -> dict:
    """THE LISTED BARS OF EVERY OLDER DAY (module doc): {tf: OLDER's counts} of the list's bars before `lo`; "on" writes
    and records, and sends the days whose record changed. A run cut by the clock says so in `_state["ended"]`."""
    from api.services import bars_vendor_check as vc
    n: dict = {tf: dict.fromkeys(OLDER, 0) for tf in ("5", *STEPS)}
    days: set = set()
    _state["older"] = n
    for sym, rows in sorted(older(lo).items()):
        if vc._must_stop(clock()):
            _state["ended"] = "out of time"
            break
        busy = time.thread_time()
        try:
            _one_older(sym, rows, n, days, how)
        except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its bars as they are
            _state["failed"] += 1
            _log.info("[own-wicks] %s: %s", sym, type(e).__name__)
        time.sleep(vc.REST * (time.thread_time() - busy))
    if how == "on":
        _state["sent"] = _send(days)
    return n


def _send(days) -> list:
    """The days (yyyymmdd) of `days` whose record is not the one last published go to R2 (`spike_share.publish_day`):
    the lake takes those bars from there. The days sent; one that could not be is sent the next night."""
    from api.services import spike_share
    if not days:
        return []
    now, was = spike_share.fingerprints(min(days)), spike_share._json_file(spike_share._PUBLISHED_FILE)
    sent = []
    for ymd in sorted(days):
        if was.get(str(ymd)) != now.get(ymd):
            got = spike_share.publish_day(date(ymd // 10000, ymd // 100 % 100, ymd % 100))
            if got and got.get("uploaded"):
                sent.append(ymd)
    return sent


def fives(sym: str, lo: int, hi: int, known=()) -> dict:
    """`found`, for the listed 5m bars that are still exactly as listed."""
    from api.services import bars_live_store as bls
    out = []
    for tf, t, old, new in sorted(known):
        r = bls._stored_rows(sym, "5", t, t + 300).get(t) if tf == "5" else None
        if r and None not in r[1:6] and _four(r[1:6]) == old:
            out.append((t, tuple(r[1:6]), (*new, r[5])))
    return {"5": out} if out else {}


def found(sym: str, lo: int, hi: int, known=()) -> dict:
    """{tf: [(start, the stored (o, h, l, c, v), the bar our 5m make of it)]} of the bars in [lo, hi); `known`: what the
    list says of the ticker. READ-ONLY."""
    from api.services import bars_live_store as bls, bars_vendor_check as vc, rth_calendar as cal
    five = bls._stored_rows(sym, "5", lo, hi)
    out: dict = {}
    for tf, step in STEPS.items() if five else ():
        for t, r in bls._stored_rows(sym, tf, lo, hi).items():
            d = datetime.fromtimestamp(t, vc._ET)
            m, close = d.hour * 60 + d.minute, cal.rth_close_min(int(d.strftime("%Y%m%d")))
            if not cal.RTH_OPEN_MIN <= m < close:
                continue
            parts = [five.get(x) for x in range(t, t + min(step, (close - m) * 60), 300)]
            if None in parts or any(x is None for p in [r, *parts] for x in p[1:6]):
                continue
            made = (parts[0][1], max(p[2] for p in parts), min(p[3] for p in parts), parts[-1][4], r[5])
            (o, h, l, c), (o2, h2, l2, c2) = _four(r[1:6]), _four(made)
            short = sum(p[5] for p in parts) < (1 - SHORT) * r[5] and (tf, t, _four(r[1:6]), _four(made)) not in known
            if (o, c) == (o2, c2) and (h > h2 * (1 + MIN_WICK) or l < l2 * (1 - MIN_WICK)) and not short:
                out.setdefault(tf, []).append((t, tuple(r[1:6]), made))
    return out


def due(now: datetime) -> Optional[int]:
    """The settled day to look back from, or None."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, bars_vendor_check as vc
    night = int(bls._settle.get("done_ymd") or 0)
    if mode() == "off" or not (night and bls.SETTLE_ENABLED and bls.enabled()) or vc._must_stop(now) or fill.due(now) is not None:
        return None
    try:
        with open(_path(_FILE), encoding="utf-8") as f:
            if json.load(f) == [night, mode(), _the_list()]:
                return None
    except (OSError, ValueError):
        pass
    return night


def _the_list() -> int:
    """The packs' list, told apart from another one (a new list is a new pass)."""
    from api.services import ffseed_known_wrong as kw
    return _crc(kw.PATH)


@lru_cache(maxsize=4)
def _crc(path: str) -> int:
    try:
        with open(path, "rb") as f:
            return zlib.crc32(f.read())
    except OSError:
        return 0


def run(night: int, clock=None) -> dict:
    from api.services import bars_night_fill as fill, bars_vendor_check as vc, intraday_split_heal as ish
    clock, how = clock or (lambda: datetime.now(vc._ET)), mode()
    _state.update(night=night, ended="done", tickers=0, bars=0, listed=0, written=0, failed=0, older={}, sent=[])
    if how == "undo":
        _state.update(written=undo())
    wins = fill.windows(night)
    lo, hi = wins[0][0], wins[-1][1]
    if how != "undo":
        any_date(lo, how, clock)
    names = listed(lo, hi)
    for sym in () if how == "undo" else sorted(names) if how == "on" else fill.tickers(lo):
        if vc._must_stop(clock()):
            _state["ended"] = "out of time"
            break
        busy = time.thread_time()
        try:
            known, tfs = names.get(sym, set()), set()
            for find in (fives, found):                        # (the 5m first: the longer bars are judged by it)
                got = find(sym, lo, hi, known)
                tfs.update(got)
                for tf, rows in got.items():
                    ours = [x for x in rows if (tf, x[0], _four(x[1]), _four(x[2])) in known]
                    for x in rows:
                        if x in ours or _state["bars"] < LOG_BARS:
                            _log.warning("[own-wicks]%s%s %s %sm %s: %s -> %s", "" if how == "on" else " (dry)",
                                         " LISTED" if x in ours else "", sym, tf,
                                         datetime.fromtimestamp(x[0], vc._ET).strftime("%Y-%m-%d %H:%M ET"),
                                         vc._words(x[1]), vc._words(x[2]))
                        _state["bars"] += 1
                        _state["listed"] += x in ours
                    if how == "on" and ours:
                        with open(_path(_LOG_FILE), "a", encoding="utf-8") as f:   # first: what it may have to put back
                            f.write("".join(json.dumps([sym, tf, *x]) + "\n" for x in ours))
                        _state["written"] += vc._swap(sym, tf, ours)
            if tfs:
                _state["tickers"] += 1
                if how == "on":
                    ish._invalidate_served_caches(sym, sorted(tfs))
        except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its bars as they are
            _state["failed"] += 1
            _log.info("[own-wicks] %s: %s", sym, type(e).__name__)
        time.sleep(vc.REST * (time.thread_time() - busy))
    if _state["ended"] == "done":
        tmp = _path(_FILE) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump([night, how, _the_list()], f)
        os.replace(tmp, _path(_FILE))
    _log.warning("[own-wicks] (%s) %s", how, _state)
    return dict(_state)


def undo() -> int:
    """Put back every bar the log names that is still exactly as written, once. How many. The records it made are taken
    back too (a line without prices), and those days sent again."""
    from api.services import bars_vendor_check as vc, intraday_split_heal as ish, spike_repair
    try:
        with open(_path(_LOG_FILE), encoding="utf-8") as f:
            rows = [json.loads(x) for x in f]
    except OSError:
        return 0
    n, days = 0, set()
    for sym, tf, t, old, new in reversed(rows):
        if new is None:
            spike_repair.forget_keys(sym, tf, [t])
            days.add(spike_repair._et_ymd(t))
            continue
        n += vc._swap(sym, tf, [(t, tuple(new), tuple(old))])
        ish._invalidate_served_caches(sym, [tf])
    os.replace(_path(_LOG_FILE), _path(_LOG_FILE) + ".undone")
    _state["sent"] = _send(days)
    return n
