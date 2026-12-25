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
  * published and LACKS the ticker, or more than WINDOW sessions back: Yahoo's row (a `_no_trade` row never) is laid
    UNLESS the ticker is GONE (below);
  * not known yet: the NEWEST session alone keeps the old fill (Yahoo, `_no_trade` rows refused), since the grouped
    daily of the session in progress or of this evening is not published; any older session gets no row (it is read in
    the background and decided on a later call).
GONE (2026-12-20, review of the 32 replay symbols): the grouped daily lacking a ticker does NOT make Yahoo's row a
phantom. Of the 32, the vendor's reference marks every one with a Massive answer inactive under that ticker, yet 21 are
LIVE securities the vendor carries under ANOTHER ticker (MSGS->MSGK, ARKB->TBIT, BBBY->NXH, BKH->HZN, MACI->EVRL,
ATII->NANO, VBNK->VRSA, INV->INVVQ ...: Yahoo's old-ticker rows equal that ticker's grouped bars, OHLC within 0.5%, on
every session read), and three preferreds are live and not carried at all. Cutting those is a short chart. So a ticker
is GONE, and its rows refused, only when ALL hold:
  * the vendor's reference (`read_identity`) says it is INACTIVE with a `delisted_utc` no more than DELISTED_SLACK_DAYS
    before Massive's newest bar of it (an active ticker, one with no reference, or a much older delisting of a reused
    ticker: LIVE);
  * the issuer has NO active ticker by CIK (`heirs`): with one, the rows are kept (`renamed` when an heir's grouped bar
    equals any of them, else `live`);
  * no SUCCESSOR: no ticker of the grouped answers whose bar equals Yahoo's (o, h, l, c within MATCH, volume within 2x)
    on at least 3 in-window untraded sessions Yahoo prices and the only such one (a $10 SPAC unit can equal several
    tickers on one day). Counted per row, never over every row (2026-12-21: one row that differs hid MGPI->CASK,
    TCBI->TXCP, VBNK->VRSA);
  * the identity is known: until its background read lands (or on a follower, or when it failed) the rows are KEPT.
A successor is logged (`[yf-tail] renamed`), the mapping a later change can serve.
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

IDENT_TTL_S = 43200.0           # a reference identity is read again after this long
IDENT_KEEP = 4096
DELISTED_SLACK_DAYS = 30
MATCH = 0.005
_idents: "OrderedDict[str, Tuple[float, dict]]" = OrderedDict()
_ident_failed: Dict[str, float] = {}
_ident_inflight: set = set()
_renamed_logged: set = set()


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


# ---- who the ticker is now (the vendor's reference) ---------------------------------------------------------------

def _ref_get(path: str, **params) -> dict:
    """One reference read; {} when the vendor answers 404 (no such ticker), RAISES on anything else."""
    from urllib.parse import urlencode

    from api.services import bars_fetch as bf
    bf._roles.leader_only("provider fetch")
    try:
        return bf._get_client().get_rest_json(path + (f"?{urlencode(params)}" if params else "")) or {}
    except Exception as e:  # noqa: BLE001 - a 404 is an answer; the rest is not
        if getattr(getattr(e, "response", None), "status_code", None) == 404:
            return {}
        raise


def read_identity(sym: str, get: Optional[Callable[..., dict]] = None) -> dict:
    """{"state": "active" | "inactive" | "unknown", "delisted": YYYYMMDD or None, "heirs": [the issuer's active tickers by
    CIK, app form]} from the vendor's reference. RAISES when a read fails."""
    from api.services.massive import to_polygon_symbol
    from api.services.vendor_symbols import app_symbol
    get = get or _ref_get
    v = to_polygon_symbol(sym)
    if (get(f"/v3/reference/tickers/{v}").get("results") or {}).get("active") is True:
        return {"state": "active", "delisted": None, "heirs": []}
    gone = [x for x in get("/v3/reference/tickers", ticker=v, active="false", limit=10).get("results") or []
            if x.get("delisted_utc")]
    if not gone:
        return {"state": "unknown", "delisted": None, "heirs": []}
    last = max(gone, key=lambda x: str(x["delisted_utc"]))
    heirs: set = set()
    if last.get("cik"):
        heirs = {app_symbol(x.get("ticker")) for x in
                 get("/v3/reference/tickers", cik=last["cik"], active="true", limit=50).get("results") or []}
    return {"state": "inactive", "delisted": int(str(last["delisted_utc"])[:10].replace("-", "")),
            "heirs": sorted(heirs - {None, str(sym).upper()})}


def _ident_fetch(sym: str, read: Callable[[str], dict]) -> None:
    try:
        got = read(sym)
        with _lock:
            _idents[sym] = (time.monotonic(), got)
            _idents.move_to_end(sym)
            while len(_idents) > IDENT_KEEP:
                _idents.popitem(last=False)
            _ident_failed.pop(sym, None)
    except BaseException as e:  # noqa: BLE001 - not read, or a follower: the rows are kept meanwhile
        with _lock:
            _ident_failed[sym] = time.monotonic()
        log.info("[yf-tail] reference of %s not read: %s", sym, type(e).__name__)
    finally:
        with _lock:
            _ident_inflight.discard(sym)


def identity(sym: str, *, read: Optional[Callable[[str], dict]] = None,
             spawn: Optional[Callable[[Callable[[], None]], None]] = None) -> Optional[dict]:
    """The ticker's reference identity when this process holds a fresh one; else None, and one background read is
    started (as `grouped`)."""
    sym = str(sym).upper()
    now = time.monotonic()
    with _lock:
        held = _idents.get(sym)
        if held is not None and now - held[0] < IDENT_TTL_S:
            _idents.move_to_end(sym)
            return held[1]
        if sym in _ident_inflight or now - _ident_failed.get(sym, -1e18) < RETRY_S:
            return held[1] if held is not None else None
        _ident_inflight.add(sym)
    job = lambda: _ident_fetch(sym, read or read_identity)        # noqa: E731
    if spawn is None:
        from api.services import bars_cpu_pin as _cpu_pin
        threading.Thread(target=_cpu_pin.bg(job), name=f"yf-tail-ref-{sym}", daemon=True).start()
    else:
        spawn(job)
    return held[1] if held is not None else None


def same_bar(b, y: dict) -> bool:
    """A grouped bar (o, h, l, c, v) is Yahoo's row `y`: o, h, l, c within MATCH, volume within 2x."""
    try:
        return all(abs(float(b[i]) - float(y[k])) <= MATCH * max(abs(float(y[k])), 1e-9)
                   for i, k in enumerate("ohlc")) and 0.5 <= (float(b[4] or 0) + 1) / (float(y.get("v") or 0) + 1) <= 2
    except (TypeError, ValueError, IndexError):
        return False


def same_bars(grouped: Dict[str, tuple], y: dict) -> set:
    """The tickers of `grouped` (a whole session, ~11,000 bars) whose bar is `y`: `same_bar`, asked only where the open
    is within MATCH. Every row looked up walks the whole session, on web too, so the first test has to be cheap."""
    try:
        o = float(y["o"])
    except (TypeError, ValueError):
        return set()                                    # same_bar is False for every bar against such a row
    near = MATCH * max(abs(o), 1e-9)
    out = set()
    for t, b in grouped.items():
        try:
            if abs(float(b[0]) - o) <= near and same_bar(b, y):
                out.add(t)
        except (TypeError, ValueError, IndexError):
            continue
    return out


def successor(sym: str, matches: List[set], heirs: List[str]) -> Tuple[Optional[str], bool]:
    """(the successor, ambiguous) from the tickers whose grouped bar equals each Yahoo row (`matches`, one set per row).
    COUNTED PER ROW, never intersected (2026-12-21): Yahoo's first sessions under a new ticker often carry another open
    or a partial volume (MGPI->CASK equal on 3 of 4 rows, TCBI->TXCP on 18 of 20, VBNK->VRSA only from 11-18), so one
    row that differs must not hide the heir.
      * an HEIR of the issuer by CIK equal on ANY row: the successor (the one equal on the most rows). One bar equal in
        o, h, l, c AND volume to the same issuer's active ticker is the security, and a row an heir does not equal is
        never cut on that account (`decide`: heirs alone keep the rows);
      * else the ONE ticker equal on at least 3 rows (a $10 SPAC unit can equal several tickers on a day, not one ticker
        on three); several equal on 3 or more: ambiguous."""
    if not matches:
        return None, False
    me = str(sym).upper()
    hits: Dict[str, int] = {}
    for m in matches:
        for t in set(m) - {me}:
            hits[t] = hits.get(t, 0) + 1
    named = sorted((t for t in heirs if hits.get(t)), key=lambda t: (-hits[t], t))
    if named:
        return named[0], False
    often = sorted(t for t, k in hits.items() if k >= 3)
    if len(often) == 1:
        return often[0], False
    return None, len(often) > 1


def decide(sym: str, massive_max: int, ident: Optional[dict], matches: List[set]) -> str:
    """"pending" (identity not known) | "live" (active, no reference, an old delisting, ambiguous, or the issuer has
    active tickers by CIK none of which equals a row) | "renamed:<T>" | "gone" (delisted lately, NO heir, no successor)."""
    if ident is None:
        return "pending"
    if ident.get("state") != "inactive" or not ident.get("delisted"):
        return "live"
    dl, mm = str(ident["delisted"]), str(int(massive_max))
    try:
        if (date(int(mm[:4]), int(mm[4:6]), int(mm[6:])) - date(int(dl[:4]), int(dl[4:6]), int(dl[6:]))).days \
                > DELISTED_SLACK_DAYS:
            return "live"
    except ValueError:
        return "live"
    heirs = ident.get("heirs") or []
    heir, ambiguous = successor(sym, matches, heirs)
    if heir:
        return f"renamed:{heir}"
    # the issuer still trades under another ticker: its rows are not proven a phantom by matching nothing (a row of
    # the old name can differ on every session read), so they are kept
    return "live" if ambiguous or heirs else "gone"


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
         *, is_session: Callable[[date], bool], look: Optional[Callable[[int], Optional[Dict[str, tuple]]]] = None,
         ident: Optional[Callable[[str], Optional[dict]]] = None) -> Tuple[Dict[str, dict], Dict[str, int]]:
    """({ISO date: bar} to lay after Massive's newest bar, the verdict counts). Yahoo (`yahoo()`) is asked when the
    newest session is `open` (that session alone taken from it) or when a session is `none` / `far` (taken unless the
    ticker is GONE)."""
    look = look or grouped
    v = verdicts(ticker, massive_max, latest, is_session=is_session, look=look)
    counts: Dict[str, int] = {}
    out: Dict[str, dict] = {}
    memo: Dict[str, List[dict]] = {}

    def yrows() -> List[dict]:
        if "y" not in memo:
            memo["y"] = [b for b in (yahoo() or []) if b.get("t") and not no_trade(b)]
        return memo["y"]
    for d, (why, bar) in v.items():
        counts[why] = counts.get(why, 0) + 1
        if why == "lag":
            out[_iso(d)] = bar
    if any(why == "open" for why, _b in v.values()):
        for b in yrows():
            if b["t"] == _iso(latest):
                out[b["t"]] = b
    held = [d for d, (why, _b) in v.items() if why in ("none", "far")]
    if held:
        ys = {b["t"]: b for b in yrows()}
        matches = []
        for d in held:
            y = ys.get(_iso(d))
            if v[d][0] == "none" and y is not None:
                g = look(d) or {}
                matches.append(same_bars(g, y))
        how = decide(ticker, massive_max, (ident or identity)(ticker), matches)
        kind = how.split(":")[0]
        counts[kind] = counts.get(kind, 0) + 1
        if kind == "renamed" and ticker.upper() not in _renamed_logged:
            _renamed_logged.add(ticker.upper())
            log.warning("[yf-tail] renamed %s -> %s: Yahoo's rows of %s equal the vendor's %s", ticker, how[8:], ticker,
                        how[8:])
        if kind != "gone":
            for d in held:
                if _iso(d) in ys:
                    out[_iso(d)] = ys[_iso(d)]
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
