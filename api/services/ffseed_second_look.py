"""THE SECOND LOOK (2026-12-10): the session before the one being packed, read again in the same request.

WHY. The vendor changes an evening's bars afterwards: a cancelled block leaves a bar (AMD 2026-12-04 11:30 ET held
200,015 shares too many, EWZ 12-04 535,000), a late one joins it. A pass reads only the session it packs, so what it read
that evening stays. It now asks for the session before too: the same requests, each one session longer.

WHAT IS CHANGED: one bar at a time, 5m and 15m, and only a bar that is WRONG by the vendor check's own rule
(`bars_vendor_check.wrong`: the prices at 4 decimals, or the volume by 2% and 100 shares; never a longer wick on the same
open and close, which is as likely a bad print). The 30m and 60m over a changed 15m bar are made again from the stored 15m.
⛔ NOTHING IS ADDED OR REMOVED: a bar of ours the answer lacks is counted and left (`lacks`). And nothing at all of a
half day (its afternoon is rebuilt from trades the answer does not hold); of a ticker with a split or a published
correction since that session; of a bar the spike repair changed; of an answer on another price basis; or of an answer
that is empty, holds fewer bars than we do, or ends before ours (`shorter`).

ONE SWITCH: FFSEED_SECOND_LOOK = "dry" (default: each wrong bar counted, some logged as they are and as they would be;
nothing written) | "1" | "0" (off: the request is as it was).

BARS-API'S SETTLE looks too, at its 5m (`bars_live_store._settle_one`): BARS_SECOND_LOOK = "dry" (default) | "0". ⛔ It only
ever counts and logs, whatever the switch says: what it would write must first go through the device packs
(`bars_vendor_check`), and the spike repair runs on the day itself alone.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from datetime import date, datetime, time as clock, timedelta
from typing import Callable, Dict, Optional, Tuple

from api.services import rth_calendar as cal          # (bars-api runs this too, and never loads the packs' builder)

log = logging.getLogger(__name__)
#: Wrong bars named in the log, over the whole pass.
LOG_BARS = 60


def mode(env: str = "FFSEED_SECOND_LOOK") -> str:
    """"dry" | "on" | "off"."""
    v = os.environ.get(env, "dry").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "off" if v in ("0", "off", "false", "no") else "dry"


def _bounds(d: date) -> Tuple[int, int]:
    """[start, end) of the ET calendar day `d`, unix seconds."""
    return tuple(int(datetime(x.year, x.month, x.day, tzinfo=cal.ET).timestamp()) for x in (d, d + timedelta(days=1)))


def _splits(first: date) -> Optional[set]:
    from api.services import bars_night_fill
    return bars_night_fill.split_names(first)


class SecondLook:
    """One pass's look at the session before `asof`. ⛔ Never raises: the pass goes on without it ("failed", off)."""

    def __init__(self, asof: date, *, splits: Callable[[date], Optional[set]] = None, settle: bool = False):
        self.mode, self.day = "off", asof
        # judged = tickers whose session before was compared; tickers = those of them with a wrong bar
        self.stats: Dict[str, object] = {"mode": "off", "day": "", "judged": 0, "tickers": 0, "bars": 0,
                                         "lacks": 0, "derived": 0, "secs": 0.0, "skipped": {}}
        self._lock, self._logged = threading.Lock(), 0
        self._judged, self._wrong = set(), set()
        self._before: Dict[Tuple[str, str], list] = {}
        self._changed: Dict[str, list] = {}
        self._names: Optional[set] = None
        try:
            self._open(asof, splits, settle)
        except Exception as e:  # noqa: BLE001 - the pass is the packs; this look can wait a night
            self._off("failed")
            log.warning("[ffseed-second-look] off: %s", type(e).__name__)

    def _open(self, asof: date, splits: Optional[Callable[[date], Optional[set]]], settle: bool) -> None:
        from api.services import session_calendar
        self.day = asof - timedelta(days=1)
        while not cal.is_trading_day(self.day):
            self.day -= timedelta(days=1)
        self.stats["day"] = self.day.isoformat()
        # ⛔ 04:00-20:00 ET, not the calendar day: since 2026-12-07 that also holds two overnight sessions, which we
        # store in part and never pack, and which belong to other trading days.
        self.lo, self.hi = (int(datetime.combine(self.day, at, tzinfo=cal.ET).timestamp()) for at in (clock(4), clock(20)))
        m = mode("BARS_SECOND_LOOK" if settle else "FFSEED_SECOND_LOOK")
        self.mode = self.stats["mode"] = "dry" if settle and m == "on" else m
        if self.mode == "off":
            return
        if session_calendar.is_half_day(self.day):
            self._off("half day")
            return
        self._names = (splits or _splits)(self.day)
        if self._names is None:
            self._off("no split list")

    def _off(self, why: str) -> None:
        self.mode = self.stats["mode"] = "off"
        self.stats["skipped"] = {why: 1}

    def _skip(self, why: str) -> None:
        with self._lock:
            n = self.stats["skipped"]
            n[why] = n.get(why, 0) + 1

    def end(self) -> Dict[str, object]:
        """The pass is over: its counts, said once (not by a look that is switched off)."""
        if self.mode != "off" or self.stats["skipped"]:
            log.warning("[ffseed-second-look] %s %s: %d tickers judged, %d with a wrong bar (%d bars); not judged: %s",
                        self.stats["mode"], self.stats["day"], self.stats["judged"], self.stats["tickers"],
                        self.stats["bars"], self.stats["skipped"] or "none")
        return self.stats

    # ---- the request ------------------------------------------------------------------------------------------

    def start(self, frm: date) -> date:
        """The day to ask from, where the pass would ask from `frm`."""
        return min(frm, self.day) if self.mode != "off" else frm

    def only_look(self, sym: str, tf: str, rows: list, checked: float) -> None:
        """(the settle) Judge `rows`, an answer's bars of the session before. Writes nothing. Never raises."""
        if self.mode == "dry":
            self._before[sym, tf] = [b for b in rows if self.lo <= int(b["t"]) < self.hi]
            self.apply(sym, tf, checked, None)

    def part(self, sym: str, tf: str, rows: list, frm: date) -> list:
        """The rows the pass asked for (`frm` on), exactly as it would have had them; the session before is kept here."""
        from api.services.ffseed_intraday import CleanEmpty
        if self.mode == "off" or not rows or frm <= self.day:
            return rows                          # (a request from that session or before: the pass rewrites it whole)
        at = _bounds(frm)[0]
        own = [b for b in rows if int(b["t"]) >= at]
        self._before[sym, tf] = [b for b in rows if self.lo <= int(b["t"]) < self.hi]
        return own or CleanEmpty()               # an answer with rows is whole: no bar of `frm` on is its own statement

    # ---- the bars ---------------------------------------------------------------------------------------------

    def apply(self, sym: str, tf: str, checked: float, store: Callable[[str, str, list, float], int]) -> None:
        """Judge the session before of (sym, tf), and write its wrong bars (mode "on"). ⛔ Before the pass writes and
        proves its own session: a write after the proof voids it. Never raises."""
        rows = self._before.pop((sym, tf), None)
        if rows is None:
            return
        t0 = time.monotonic()
        try:
            got = {int(b["t"]): b for b in rows}
            bad = self._judge(sym, tf, got)
            if bad:
                self._say(sym, tf, bad, got)
                if self.mode == "on":
                    store(sym, tf, [got[t] for t in bad], checked)
                if tf == "15":
                    self._changed[sym] = sorted(bad)
        except Exception as e:  # noqa: BLE001 - the session being packed is the pass's work; this one can wait a night
            self._skip("failed")
            log.info("[ffseed-second-look] %s tf=%s: %s", sym, tf, type(e).__name__)
        finally:
            with self._lock:
                self.stats["secs"] = round(float(self.stats["secs"]) + time.monotonic() - t0, 2)

    def _judge(self, sym: str, tf: str, got: dict) -> dict:
        """{start: our row} of the wrong bars."""
        from api.services import bars_corrections, bars_fetch, bars_live_store as bls, bars_night_fill as fill
        from api.services import bars_vendor_check as vc
        ours = bls._stored_rows(sym, tf, self.lo, self.hi)
        if not ours:
            return {}
        if sym in self._names or bars_fetch.to_polygon_symbol(sym).upper() in self._names:
            return self._skip("split") or {}
        first = self.day.isoformat()
        if any(str(d)[:10] >= first for by_day in (bars_corrections._index(sym) or {}).values() for d in by_day):
            return self._skip("correction") or {}
        lacks = [t for t in ours if t not in got]
        if len(got) < len(ours) or max(got) < max(ours):
            return self._skip("shorter") or {}
        if not fill.agrees(ours, got):
            return self._skip("another price basis") or {}
        with self._lock:
            self.stats["lacks"] += len(lacks)
            self._judged.add(sym)
            self.stats["judged"] = len(self._judged)
        repaired = vc._repaired(sym, self.lo, self.hi)[tf]
        return {t: r for t, r in ours.items() if t in got and t not in repaired and vc.wrong(got[t], r)}

    def _say(self, sym: str, tf: str, bad: dict, got: dict) -> None:
        with self._lock:
            self._wrong.add(sym)
            self.stats["tickers"] = len(self._wrong)
            self.stats["bars"] += len(bad)
            room = max(0, LOG_BARS - self._logged)
            named = sorted(bad)[:min(room, 3)]
            self._logged += len(named)
        for t in named:
            log.warning("[ffseed-second-look]%s %s %sm %s ET: %s -> %s", "" if self.mode == "on" else " (dry)", sym, tf,
                        datetime.fromtimestamp(t, cal.ET).strftime("%Y-%m-%d %H:%M"),
                        tuple(bad[t][1:6]), tuple(got[t][k] for k in "ohlcv"))

    def derived(self, sym: str, tf: str, checked: float, store: Callable[[str, str, list, float], int]) -> None:
        """The 30m / 60m bars we hold over a 15m bar just changed, made again from the stored 15m. Never raises."""
        starts = self._changed.get(sym)
        if not starts or self.mode != "on":
            return
        try:
            from api.services import bars_fetch, bars_live_store as bls
            want = {bars_fetch._derived_bucket_start(tf, t) for t in starts}
            ours = bls._stored_rows(sym, tf, min(want), max(want) + 1)
            rows = [b for b in bars_fetch._derive_from_stored_base(sym, tf, min(want))
                    if int(b["t"]) in want and int(b["t"]) in ours and bls._material(b, ours[int(b["t"])])]
            if rows:
                store(sym, tf, rows, checked)
                with self._lock:
                    self.stats["derived"] += len(rows)
        except Exception as e:  # noqa: BLE001
            self._skip("failed")
            log.info("[ffseed-second-look] %s tf=%s: %s", sym, tf, type(e).__name__)
