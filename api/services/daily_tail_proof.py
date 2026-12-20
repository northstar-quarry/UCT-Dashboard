"""WHICH SESSIONS AFTER MASSIVE'S NEWEST DAILY BAR MAY BE FILLED, AND FROM WHAT (2026-12-20, phantom daily rows).
One switch: BARS_YF_TAIL_PROOF = "1" (default) | "dry" (the old fill, the new verdicts counted and logged) | "0" (off:
the old fill, nothing read).

WHY. `bars_fetch._fill_daily_tail_with_yf` lets Yahoo supply every session after the newest bar of Massive's per-ticker
daily answer, on the belief that Massive's daily LAGS for thin names. Measured 2026-12-19/20, read only, for the 338
symbols of the quiet-day and W/M audits plus FJET, against Massive's grouped (whole-market) daily of 34 published sessions
(2026-11-02..12-18):
  * sessions where Massive's per-ticker daily lacked a ticker that its grouped daily HAD (a real lag): 0;
  * Yahoo rows the old fill would add after Massive's newest bar where the grouped daily LACKS the ticker: 393, in 32
    symbols. None of them is a bar of Massive's: Yahoo rows of days with only odd-lot or after-hours prints, and Yahoo's
    rows of a symbol the vendor no longer carries under that name (GETY, MSGS, MACI, BBBY, ARKB ...: Yahoo still
    answers the old name with the issuer's later trading);
  * before 2026-12-10 the fill also took Yahoo's FLAT no-trade rows: 1,374 more in this replay, and the stored daily
    still holds those of 2026-12-09 (58 of the 97 quiet-day names).
Stored, those rows end a daily on a session the vendor has no bar of: the D pack's quiet proof cannot hold, the W / M are
built over them, and a member's chart draws a candle the vendor's never did.

THE RULE, per session after Massive's newest bar through the expected latest session (`_expected_latest_session_yyyymmdd`):
  * the GROUPED daily of that session is PUBLISHED (the whole market's answer, `bars_daily_holes.read_session`'s proof:
    status OK, adjusted, every row, at least MARKET tickers) and HOLDS the ticker: Massive's per-ticker answer lags; the
    session is filled with the GROUPED bar (Massive's own), never Yahoo's;
  * published and LACKS the ticker: the session had no trade bar. No row;
  * not known yet: the NEWEST session alone keeps the old fill (Yahoo, `_no_trade` rows refused), since the grouped
    daily of the session in progress or of this evening is not published; any older session gets no row (it is read in
    the background and decided on a later call);
  * a session more than WINDOW sessions back: no row (the proof is not read that far; measured lags: none).
The grouped answer is read ONCE per session per process (LRU of KEEP sessions), never on the request thread: an
unknown session starts one background read (`take=False`: not paced by the settle's bucket) and the call answers as
above. A copy bars_daily_holes kept in R2 (`daily-holes/session-<ymd>.json.gz`) read on a LATER day than its session is
used first (one vendor read a day for every server). A failed read is retried after RETRY_S.
With no Massive answer at all (an empty per-ticker read) the old whole-history Yahoo path is unchanged.
"""
from __future__ import annotations

import gzip
import json
import logging
import os
import threading
import time
from collections import OrderedDict
from datetime import date, datetime, timedelta
from typing import Callable, Dict, List, Optional, Tuple

log = logging.getLogger(__name__)

ENV = "BARS_YF_TAIL_PROOF"
WINDOW = 6                    # sessions back from the expected latest one the proof reaches
KEEP = 8                      # grouped sessions kept per process
RETRY_S = 300.0
LOG_EVERY_S = 1800.0

_cache: "OrderedDict[int, Dict[str, tuple]]" = OrderedDict()
_failed: Dict[int, float] = {}
_inflight: set = set()
_lock = threading.Lock()
_counts: Dict[str, int] = {}
_logged = {"at": 0.0}


def mode() -> str:
    """"on" | "dry" | "off"."""
    v = os.environ.get(ENV, "1").strip().lower()
    return "off" if v in ("0", "off", "false", "no") else "dry" if v == "dry" else "on"


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def _ymd(d: date) -> int:
    return int(d.strftime("%Y%m%d"))


def sessions_after(massive_max: int, latest: int, is_session: Callable[[date], bool]) -> List[int]:
    """The sessions (YYYYMMDD, ascending) after `massive_max` through `latest`."""
    out, d = [], date(latest // 10000, latest // 100 % 100, latest % 100)
    while _ymd(d) > massive_max and len(out) < 400:
        if is_session(d):
            out.append(_ymd(d))
        d -= timedelta(days=1)
    return out[::-1]


# ---- the grouped answer, one per session per process -----------------------------------------------------------

def _kept_copy(ymd: int) -> Optional[Dict[str, tuple]]:
    """bars_daily_holes' R2 copy of the session, when it was read on a LATER day than the session itself."""
    from api.services import bars_daily_holes as dh, data_sync
    kept = json.loads(gzip.decompress(data_sync.get_bytes(f"{dh._R2}session-{ymd}.json.gz") or b""))
    if int(str(kept["read"]).replace("-", "")) > ymd and len(kept["bars"]) >= dh.MARKET:
        return {s: tuple(b) for s, b in kept["bars"].items()}
    return None


def _read(ymd: int) -> Dict[str, tuple]:
    try:
        got = _kept_copy(ymd)
        if got is not None:
            return got
    except Exception:  # noqa: BLE001 - none, unreadable, or the session's own evening: the vendor's
        pass
    from api.services import bars_daily_holes as dh
    return dh.read_session(ymd, take=False)


def _store(ymd: int, got: Dict[str, tuple]) -> None:
    with _lock:
        _cache[ymd] = got
        _cache.move_to_end(ymd)
        while len(_cache) > KEEP:
            _cache.popitem(last=False)
        _failed.pop(ymd, None)


def _fetch(ymd: int, read: Callable[[int], Dict[str, tuple]]) -> None:
    try:
        _store(ymd, read(ymd))
    except BaseException as e:  # noqa: BLE001 - not published, not proven, or a follower: decided on a later call
        with _lock:
            _failed[ymd] = time.monotonic()
        log.info("[yf-tail] grouped %s not read: %s", ymd, type(e).__name__)
    finally:
        with _lock:
            _inflight.discard(ymd)


def grouped(ymd: int, *, read: Optional[Callable[[int], Dict[str, tuple]]] = None,
            spawn: Optional[Callable[[Callable[[], None]], None]] = None) -> Optional[Dict[str, tuple]]:
    """The session's grouped answer when this process holds it; else None, and one background read is started (unless
    one is under way or the last failed under RETRY_S ago)."""
    with _lock:
        if ymd in _cache:
            _cache.move_to_end(ymd)
            return _cache[ymd]
        if ymd in _inflight or time.monotonic() - _failed.get(ymd, -1e18) < RETRY_S:
            return None
        _inflight.add(ymd)
    job = lambda: _fetch(ymd, read or _read)        # noqa: E731
    if spawn is None:
        from api.services import bars_cpu_pin as _cpu_pin
        threading.Thread(target=_cpu_pin.bg(job), name=f"yf-tail-grouped-{ymd}", daemon=True).start()
    else:
        spawn(job)
    return None


# ---- the verdicts ----------------------------------------------------------------------------------------------

def verdicts(ticker: str, massive_max: int, latest: int, *, is_session: Callable[[date], bool],
             look: Optional[Callable[[int], Optional[Dict[str, tuple]]]] = None) -> Dict[int, Tuple[str, Optional[dict]]]:
    """{session: (verdict, the grouped bar or None)} for every session after `massive_max` through `latest`: `lag`
    (published, holds the ticker: its bar), `none` (published, lacks it), `open` (the newest session, not known yet:
    the old fill), `unknown` (an older one not known yet), `far` (beyond WINDOW)."""
    sym = str(ticker).upper()
    look = look or grouped
    days = sessions_after(massive_max, latest, is_session)
    near = set(days[-WINDOW:])
    out: Dict[int, Tuple[str, Optional[dict]]] = {}
    for d in days:
        if d not in near:
            out[d] = ("far", None)
            continue
        g = look(d)
        if g is None:
            out[d] = ("open" if d == latest else "unknown", None)
        elif sym in g:
            o, h, l, c, v = g[sym]
            out[d] = ("lag", {"t": _iso(d), "o": o, "h": h, "l": l, "c": c, "v": v})
        else:
            out[d] = ("none", None)
    return out


def tail(ticker: str, massive_max: int, latest: int, yahoo: Callable[[], List[dict]], no_trade: Callable[[dict], bool],
         *, is_session: Callable[[date], bool], look: Optional[Callable[[int], Optional[Dict[str, tuple]]]] = None
         ) -> Tuple[Dict[str, dict], Dict[str, int]]:
    """({ISO date: bar} to lay after Massive's newest bar, the verdict counts). Yahoo (`yahoo()`) is asked only when the
    newest session is `open`, and only that session is taken from it."""
    v = verdicts(ticker, massive_max, latest, is_session=is_session, look=look)
    counts: Dict[str, int] = {}
    out: Dict[str, dict] = {}
    for d, (why, bar) in v.items():
        counts[why] = counts.get(why, 0) + 1
        if why == "lag":
            out[_iso(d)] = bar
    if any(why == "open" for why, _b in v.values()):
        for b in yahoo() or []:
            if b.get("t") == _iso(latest) and not no_trade(b):
                out[b["t"]] = b
    return out, counts


def note(counts: Dict[str, int], dropped: int) -> None:
    """Add to the process's tallies; one log line every LOG_EVERY_S with them."""
    with _lock:
        for k, n in counts.items():
            _counts[k] = _counts.get(k, 0) + n
        _counts["yahoo_rows_refused"] = _counts.get("yahoo_rows_refused", 0) + dropped
        now = time.monotonic()
        if now - _logged["at"] < LOG_EVERY_S:
            return
        _logged["at"] = now
        snap = dict(_counts)
    log.warning("[yf-tail] %s: sessions after Massive's newest daily bar since boot: %s", mode(), snap)
