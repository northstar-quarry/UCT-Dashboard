"""crypto_fmp_live.py — the live price of every currency pair somebody is looking at, from FMP's own quote.

WHY (owner, 2026-12-07: the crypto charts and pricing "still need a ton of improvement"). The live candle
followed CoinGecko's stream: about one price every 10 s, and the plan's day allowance carried one or two
coins; every other pair moved only when FMP's bars landed, about two minutes behind. MEASURED the same day
with the production key (`fmp_client.get_crypto_quotes`): FMP's quote for a pair is 1-2 s old by its own
`timestamp`, changes on every read, sits within 1-6 basis points of a large exchange's last trade, and ONE
call prices every pair asked (400 pairs in ~60 ms). FMP is already the bars' source and already licensed for
member display (register T-109), so a forming candle built from FMP's price closes where FMP's settled bar
closes. No allowance to run out of: every pair a member views is live, all day.

WHAT THIS MODULE DOES
  * `watch(pair)` (a chart or a header quote is asking) and `watch_list(pairs)` (rows of a watchlist or a
    board) mark pairs as viewed. ONE worker thread runs while any pair is viewed and ends when none is.
  * Every `TICK_S` the worker asks FMP for the CHART pairs in one call (price and volume; the full rows every
    `FULL_EVERY`-th tick); every `LIST_EVERY`-th tick the LIST pairs ride along. Each row becomes (a) a price tick, timed by FMP's own `timestamp`, kept `TICK_KEEP_S`
    (`ticks`, `latest`): `crypto_live` folds them into the forming candle exactly as it folded CoinGecko's;
    and (b) the pair's held quote (`crypto_bars.accept_quote`), so the header, the watchlists and the day
    candle's open / high / low read the same answer and nothing else asks FMP for that pair's quote.
  * ⛔ BANDWIDTH IS THE BUDGET (FMP meters it; the account was cut off once, `fmp_response_cache`). Only
    viewed pairs are named, the bytes are counted per UTC day (estimated from the rows; kept on disk so a
    deploy does not reset them), and the tick slows itself so the day ends inside `DAY_BYTES`
    (`interval_s`). At `TICK_S` the budget carries about 36 chart pairs around the clock.
  * A failed read is retried with back-off (`MAX_TICK_S` at most); `healthy()` turns False after
    `HEALTHY_S` without an answer, and `crypto_bars` then lets CoinGecko's stream (`crypto_live`) carry the
    viewed coins as it did before. Every log line names an exception's TYPE only.

⛔ STOCKS NEVER COME HERE: only `crypto_bars` calls `watch` / `watch_list`, for symbols it has already matched
   as pairs. ⛔ No env var: on whenever `CRYPTO_BARS_ENABLED` is on and FMP's key is set (and on
   bars-api while it answers coins for web: `crypto_standin.arm`).
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from array import array
from bisect import bisect_left
from typing import Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

SOURCE = "FMP"
#: Seconds between two reads of the chart pairs. (2026-12-23) 1 s, from 2: FMP's price moved on 8-14 of 16 coins between
#: two reads a second apart, so the two seconds were ours and not FMP's.
#: (2026-12-26) 0.5 s: FMP writes a new price about once a second, and reading it once a second missed nearly every third
#: one (46 different prices in 80 s on the page, 65 at FMP). The day's bytes hold about 25 viewed pairs at this pace around
#: the clock; with more, `interval_s` stretches it.
TICK_S = 0.5
#: The list pairs (watchlist and board rows) ride every this-many-th tick. (2026-12-28) every 2 s, from 5: with the short rows,
#: and the full ones (380 bytes against 85) every `LIST_FULL_EVERY`-th tick, a list costs no more bytes than it did.
LIST_EVERY = 4
#: The full rows of a list: every 10 s, inside `crypto_bars.QUOTE_TTL_S`, or each row would ask FMP for its own quote.
LIST_FULL_EVERY = 20
#: Every this-many-th tick reads the full rows (the day's open, high and low); the ticks between read the short ones
#: (price and volume, a fifth of the bytes), which is what a second a tick is paid with.
FULL_EVERY = 10
#: A short row carries no time: a price that moved is about this old when it lands (measured on full rows: 1-3 s).
SHORT_LAG_S = 2.0
#: The slowest the tick ever gets (back-off after failures, or the day's bytes nearly spent).
MAX_TICK_S = 15.0
#: Two reads are never closer than this (a new viewer wakes the worker early).
MIN_GAP_S = 0.5
#: A chart pair nobody asked about for this long is dropped (a chart asks every 2 s while it is visible).
VIEW_IDLE_S = 30.0
#: A list pair nobody asked about for this long is dropped (a list asks every 5 s).
LIST_IDLE_S = 45.0
MAX_CHART_PAIRS = 40
MAX_LIST_PAIRS = 250
#: A price received within this long is "live".
FRESH_S = 20.0
#: A pair whose newest trade (FMP's own `timestamp`) is older than this is not live, however lately FMP was asked:
#: FMP still answers a pair that stopped trading (its timestamp is then months or years old), and a chart of one
#: must not keep the live cadence for a price that does not move.
STALE_TRADE_S = 15 * 60
#: A worker that only just started (the first view, or the first after a quiet spell) is healthy this long with
#: no answer yet: FMP answers in under a second, and its read times out at `FMP_TIMEOUT_S`.
START_GRACE_S = 8
#: What traded in a pause between two volume samples longer than this is not counted (`record_volume`): nobody
#: watched, so nobody knows which candle it belongs to.
VOLUME_GAP_S = 30
#: Ticks kept per pair: enough to rebuild the forming hour bar.
TICK_KEEP_S = 2.5 * 3600
TICK_KEEP_MAX = 8000
#: No answer for this long: not healthy (CoinGecko's stream then carries the viewed coins).
HEALTHY_S = 20.0
#: A pair first viewed this recently with no price yet is CONNECTING (the first read is in flight).
CONNECT_GRACE_S = 10.0
FMP_TIMEOUT_S = 4
#: The bytes spent on these reads in one UTC day stay under this (about 12% of the plan's month if every day
#: reached it, which takes ~36 chart pairs viewed around the clock).
DAY_BYTES = 600 * 1024 * 1024
#: The estimate of one call: a full row, and the request line and headers.
ROW_BYTES = 380
SHORT_ROW_BYTES = 85
CALL_BYTES = 700

_now = time.time
_lock = threading.Lock()
_chart: Dict[str, float] = {}                 # pair -> last time a chart or header asked
_first: Dict[str, float] = {}                 # pair -> when this viewing began (`connecting`)
_tried: Dict[str, float] = {}                 # pair -> when an FMP read that asked for it last ENDED, priced or not
_list: Dict[str, float] = {}                  # pair -> last time a list row asked
_list_first: Dict[str, float] = {}            # pair -> when this listing began (`listed_for`)
# list_due: a list pair is new, the next tick carries the list pairs. full_due: a chart pair is new, the next tick
# reads the full rows (the day candle needs the day's own open, high and low, which a short row does not carry)
_flags: Dict[str, bool] = {"list_due": False, "full_due": False}
_t: Dict[str, array] = {}                     # pair -> tick times (FMP's own), oldest first
_p: Dict[str, array] = {}                     # pair -> tick prices, same order
_latest: Dict[str, dict] = {}                 # pair -> {price, as_of, received_at, change_pct, source}
_vt: Dict[str, array] = {}                    # pair -> volume sample times (FMP's own), oldest first
_vv: Dict[str, array] = {}                    # pair -> the volume watched so far at that time (`record_volume`), same order
_vraw: Dict[str, float] = {}                  # pair -> the newest day's volume as FMP sent it
_vrun: Dict[str, float] = {}                  # pair -> when that was RECEIVED
_worker: Dict[str, object] = {"thread": None, "started_at": None}
_status: Dict[str, object] = {"polls": 0, "failures": 0, "last_ok_at": None, "last_error": None,
                               "last_pairs": 0, "interval_s": TICK_S}
_ledger: Dict[str, object] = {"day": None, "bytes": 0, "loaded": False, "saved_at": 0.0}
_wake = threading.Event()


# ── on / off ────────────────────────────────────────────────────────────────────────────────

def active() -> bool:
    """May the feed run at all? FMP's key, and the pairs switch on. Never inside a test unless the test
    arms it (`_TESTS_MAY_RUN`): a test that sets a key must not start a thread that calls the vendor."""
    if os.environ.get("PYTEST_CURRENT_TEST") and not _TESTS_MAY_RUN:
        return False
    try:
        from api import crypto_bars
        from api.services import fmp_client
        return fmp_client.is_configured() and crypto_bars.serving()
    except Exception:                             # noqa: BLE001
        return False


_TESTS_MAY_RUN = False


def _spawn(fn, name: str) -> None:
    """Run `fn` on a daemon thread off the serving CPU (tests replace this to run it where they choose)."""
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(fn), name=name, daemon=True).start()


# ── viewing ─────────────────────────────────────────────────────────────────────────────────

def _start_locked() -> bool:
    """Caller holds `_lock`. True when the worker must be started by the caller."""
    if _worker["thread"] is None:
        _worker["thread"] = "starting"
        _worker["started_at"] = _now()
        return True
    return False


def _launch() -> None:
    try:
        _spawn(_run, "crypto-fmp-live")
    except Exception:                             # noqa: BLE001
        with _lock:
            _worker["thread"] = None


def watch(pair: str) -> bool:
    """A chart or a header is looking at `pair` (already matched as a pair by the caller). True when this
    feed will price it. Starts the worker if it sleeps, and wakes it for a pair it has no price for yet.
    Never raises."""
    try:
        if not active():
            return False
        now = _now()
        with _lock:
            fresh = pair in _chart and now - _chart[pair] <= VIEW_IDLE_S
            if not fresh:
                _first[pair] = now
                _flags["full_due"] = True
            _chart[pair] = now
            start = _start_locked()
        if start:
            _launch()
        elif not fresh:
            _wake.set()                           # read it now, not at the next tick
        return True
    except Exception as e:                        # noqa: BLE001 - a view never breaks a serve
        logger.warning("[crypto_fmp_live] watch failed: %s", type(e).__name__)
        return False


def watch_list(pairs) -> bool:
    """Rows of a list (a watchlist, the coin board) show these pairs. Priced every `LIST_EVERY`-th tick; a pair
    new to the list is priced on the very next read (the worker is woken), so a row never waits a list period
    for its first price."""
    try:
        if not active():
            return False
        now = _now()
        new = False
        with _lock:
            for p in pairs or ():
                if isinstance(p, str) and p:
                    if p not in _list or now - _list[p] > LIST_IDLE_S:
                        _list_first[p] = now
                        new = True
                    _list[p] = now
            if new:
                _flags["list_due"] = True
            start = _start_locked() if _list else False
        if start:
            _launch()
        elif new:
            _wake.set()
        return True
    except Exception as e:                        # noqa: BLE001
        logger.warning("[crypto_fmp_live] watch_list failed: %s", type(e).__name__)
        return False


def _wanted(now: float) -> Tuple[List[str], List[str]]:
    """(chart pairs, list pairs) asked for recently, newest first, capped. Sweeps the lapsed ones."""
    with _lock:
        for p in [p for p, at in _chart.items() if now - at > VIEW_IDLE_S]:
            _chart.pop(p, None)
            _first.pop(p, None)
            _tried.pop(p, None)
        for p in [p for p, at in _list.items() if now - at > LIST_IDLE_S]:
            _list.pop(p, None)
            _list_first.pop(p, None)
        chart = [p for p, _ in sorted(_chart.items(), key=lambda kv: -kv[1])][:MAX_CHART_PAIRS]
        seen = set(chart)
        lst = [p for p, _ in sorted(_list.items(), key=lambda kv: -kv[1]) if p not in seen][:MAX_LIST_PAIRS]
    return chart, lst


# ── the day's bytes ─────────────────────────────────────────────────────────────────────────

def _ledger_path() -> Optional[str]:
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return None
    root = os.environ.get("DATA_DIR", "/data")
    return os.path.join(root, "crypto_bars_cache", "_fmp_live_budget.json") if os.path.isdir(root) else None


def _day(now: float) -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(now))


def _ledger_roll(now: float) -> None:
    """Caller holds `_lock`. Load the disk count once; start a new count on a new UTC day."""
    if not _ledger["loaded"]:
        _ledger["loaded"] = True
        path = _ledger_path()
        if path:
            try:
                with open(path, "r", encoding="utf-8") as fh:
                    saved = json.load(fh)
                if isinstance(saved, dict) and saved.get("day") == _day(now):
                    _ledger["day"], _ledger["bytes"] = saved["day"], int(saved.get("bytes") or 0)
            except FileNotFoundError:
                pass
            except Exception as e:                # noqa: BLE001 - an unreadable count starts at zero
                logger.warning("[crypto_fmp_live] budget load failed: %s", type(e).__name__)
    if _ledger["day"] != _day(now):
        _ledger["day"], _ledger["bytes"] = _day(now), 0


def charge(nbytes: int, now: Optional[float] = None) -> None:
    """Count `nbytes` of FMP crypto quote reads against the day (the coin board's own read counts here too)."""
    _charge(nbytes, _now() if now is None else now)


def _charge(nbytes: int, now: float) -> None:
    with _lock:
        _ledger_roll(now)
        _ledger["bytes"] = int(_ledger["bytes"]) + int(nbytes)
        due = now - float(_ledger["saved_at"]) >= 60.0
        if due:
            _ledger["saved_at"] = now
        snap = {"day": _ledger["day"], "bytes": _ledger["bytes"]}
    if due:
        _ledger_save(snap)


def _ledger_save(snap: dict) -> None:
    path = _ledger_path()
    if not path:
        return
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(snap, fh)
        os.replace(tmp, path)
    except Exception as e:                        # noqa: BLE001 - memory still holds the count
        logger.warning("[crypto_fmp_live] budget save failed: %s", type(e).__name__)


def day_bytes(now: Optional[float] = None) -> int:
    t = _now() if now is None else now
    with _lock:
        _ledger_roll(t)
        return int(_ledger["bytes"])


def interval_s(n_chart: int, n_list: int, now: float) -> float:
    """Seconds to the next read: `TICK_S`, stretched so that reading these pairs until 00:00 UTC stays inside
    what is left of `DAY_BYTES` (never beyond `MAX_TICK_S`)."""
    per_tick = (CALL_BYTES + ROW_BYTES * (n_chart / float(FULL_EVERY) + n_list / float(LIST_FULL_EVERY))
                + SHORT_ROW_BYTES * (n_chart * (1.0 - 1.0 / FULL_EVERY) + n_list * (1.0 / LIST_EVERY - 1.0 / LIST_FULL_EVERY)))
    left = DAY_BYTES - day_bytes(now)
    if left <= 0:
        return MAX_TICK_S
    seconds_left = 86400 - (int(now) % 86400)
    return min(MAX_TICK_S, max(TICK_S, seconds_left * per_tick / left))


# ── prices ──────────────────────────────────────────────────────────────────────────────────

def _num(v) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def record(pair: str, price, ts=None, change_pct=None, received: Optional[float] = None) -> bool:
    """Keep one price of `pair`. `ts` is FMP's own time for it (unix s): a missing or future one is replaced
    by the receive time. A tick is added only when the price or its time moved (a pair that did not trade
    adds none, so no candle is drawn for a minute nothing traded in). False when it is not a usable price."""
    p = _num(price)
    if not pair or p is None or p <= 0:
        return False
    from api import crypto_bars
    source = crypto_bars.source_of(pair)
    rcv = _now() if received is None else received
    t = _num(ts)
    if t is None or t <= 0 or t > rcv + 5:
        t = rcv
    with _lock:
        times = _t.setdefault(pair, array("d"))
        prices = _p.setdefault(pair, array("d"))
        last_t = times[-1] if times else None
        last_p = prices[-1] if prices else None
        if last_t is None or t > last_t or p != last_p:
            times.append(max(t, last_t) if last_t is not None else t)
            prices.append(p)
            cut = rcv - TICK_KEEP_S
            drop = 0
            while drop < len(times) and times[drop] < cut:
                drop += 1
            if drop >= 256 or len(times) > TICK_KEEP_MAX:
                drop = max(drop, len(times) - TICK_KEEP_MAX)
                del times[:drop]
                del prices[:drop]
        _latest[pair] = {"price": p, "as_of": t, "received_at": rcv, "change_pct": _num(change_pct),
                         "source": source}
    return True


def _change_pct(row: dict) -> Optional[float]:
    """The day's move in percent: FMP's own number on a full row, worked out from `change` on a short one."""
    pct = _num(row.get("changePercentage"))
    if pct is not None:
        return pct
    price, change = _num(row.get("price")), _num(row.get("change"))
    if price is None or change is None or price - change <= 0:
        return None
    return 100.0 * change / (price - change)


def settle_row(pair: str, row: dict, received: float) -> None:
    """Put the price to take in `row` (`crypto_prints.settle`), its day's move with it."""
    from api.services import crypto_prints
    said = _num(row.get("price"))
    if not pair or said is None or said <= 0:
        return
    price = crypto_prints.settle(pair, said, _num(row.get("volume")), received)
    if price == said:
        return
    row["price"] = price
    change = _num(row.get("change"))
    if change is None:
        return
    row["change"] = change = change + price - said
    if row.get("changePercentage") is not None and price > change:
        row["changePercentage"] = 100.0 * change / (price - change)


def accept_row(row, received: float, full: bool = True) -> Optional[tuple]:
    """One quote row -> its tick and its volume sample. (pair, time, price, volume) when it carried a usable price,
    else None. A SHORT row has no time of its own: when its price or volume moved since the last row it is `SHORT_LAG_S`
    old (FMP's own times say 1-3 s), and when neither moved the pair did not trade and keeps its last time, so
    `STALE_TRADE_S` still finds a pair that stopped trading.
    ⭐ (2026-12-26) A price that is no trade of the coin (`crypto_prints`: FMP answers one every half minute) is replaced in
    `row` itself by the last one taken, so whoever reads the row next (the held quote) reads the same price."""
    if not isinstance(row, dict) or not isinstance(row.get("symbol"), str):
        return None
    pair = row["symbol"].strip().upper()
    from api import crypto_bars
    if crypto_bars.gecko_id(pair):                # FMP's coin of that ticker is another one (an answer under way as it was taken)
        return None
    settle_row(pair, row, received)
    price, vol = row.get("price"), row.get("volume")
    ts = row.get("timestamp")
    if not full:
        with _lock:
            last, day = _latest.get(pair), _vraw.get(pair)
            still = last is not None and last["price"] == _num(price) and (day is None or day == _num(vol))
        ts = last["as_of"] if still else received - SHORT_LAG_S
    if not record(pair, price, ts, _change_pct(row), received):
        return None
    record_volume(pair, vol, ts, received)
    with _lock:
        at = _latest[pair]["as_of"]
    return pair, round(float(at), 3), float(price), _num(vol)


def _traded(raw: Optional[float], seen: Optional[float], v: float, received: float) -> Tuple[float, float]:
    """(what traded between two reads of the day's volume, the number the next read is measured from). Two reads that
    crossed can come a little lower than the last: that is no new day, and measuring from it would count twice."""
    if raw is None or seen is None or received - seen > VOLUME_GAP_S:
        return 0.0, v
    if v >= raw:
        return v - raw, v
    return 0.0, v if v < raw / 2 else raw


def seed_ticks(pair: str, rows: List[tuple]) -> None:
    """Put a recorded past, [(time, price, volume or None, received)] oldest first, in FRONT of what is held for `pair`
    (`crypto_recorder.replay`, after a restart). It says nothing about now: `latest` still waits for a live read.
    Its volume is counted as `record_volume` counts it, and joins what is held without counting the pause between."""
    times, prices, vt, vv = array("d"), array("d"), array("d"), array("d")
    raw = seen = None
    with _lock:
        held = _t.get(pair)
        end = held[0] if held else float("inf")
        for t, p, v, rcv in rows:
            if p > 0 and t < end:
                t = max(t, times[-1]) if times else t
                if not prices or p != prices[-1] or t > times[-1]:
                    times.append(t)
                    prices.append(p)
                if v is not None and v >= 0:
                    more, raw = _traded(raw, seen, v, rcv)
                    total = vv[-1] + more if vv else v
                    if not vv or total != vv[-1]:
                        vt.append(t)
                        vv.append(total)
                    seen = rcv
        if times:
            _t[pair] = times + held if held else times
            _p[pair] = prices + _p[pair] if held else prices
        if vt and _vt.get(pair):
            shift = _vv[pair][0] - vv[-1]
            _vt[pair], _vv[pair] = vt + _vt[pair], array("d", [x + shift for x in vv]) + _vv[pair]
        elif vt:
            _vt[pair], _vv[pair] = vt, vv
            _vrun[pair], _vraw[pair] = seen, raw


def record_volume(pair: str, volume, ts=None, received: Optional[float] = None) -> bool:
    """Keep the quote's `volume` for `pair`: the UTC day's traded volume SO FAR (measured 2026-12-08: it equals
    the sum of the day's 5-minute bars since 00:00 UTC within 2% on ETH, XRP, PEPE and DOGE, it never fell in 60
    reads, and its change over a minute matched that minute's own bar: 4.93M against 4.87M on BTC). What is
    kept is a running total of the volume this feed WATCHED trade: across a pause longer than `VOLUME_GAP_S` (a
    restart), or a number lower than the last (the day rolled), nothing is added, so a difference of two samples is
    never more than traded, and the candles from before the pause keep theirs."""
    v = _num(volume)
    if not pair or v is None or v < 0:
        return False
    rcv = _now() if received is None else received
    t = _num(ts)
    if t is None or t <= 0 or t > rcv + 5:
        t = rcv
    with _lock:
        times = _vt.setdefault(pair, array("d"))
        vols = _vv.setdefault(pair, array("d"))
        more, _vraw[pair] = _traded(_vraw.get(pair), _vrun.get(pair), v, rcv)
        total = vols[-1] + more if vols else v
        _vrun[pair] = rcv
        if not vols or total != vols[-1]:
            times.append(max(t, times[-1]) if times else t)
            vols.append(total)
            if len(times) > TICK_KEEP_MAX:
                drop = len(times) - TICK_KEEP_MAX + 256
                del times[:drop]
                del vols[:drop]
    return True


def volume_in(pair: str, start: float, end: Optional[float] = None) -> Optional[float]:
    """The volume FMP's quote counted for `pair` from `start` up to `end` (to now when None), or None when this
    feed holds no sample for it. Exact when the run began before `start`; when it began inside the span it is
    the volume since the run began: LESS than the span's, never more. Never starts anything."""
    with _lock:
        times, vols = _vt.get(pair), _vv.get(pair)
        if not times:
            return None
        i = bisect_left(times, start)             # the first sample at or after `start`
        base = vols[i - 1] if i > 0 else vols[0]
        if end is None:
            top = vols[-1]
        else:
            j = bisect_left(times, end)
            if j == 0:
                return None                       # the run began after the span ended
            top = vols[j - 1]
    return max(0.0, top - base)


def latest(pair: str, max_age_s: float = FRESH_S) -> Optional[dict]:
    """The newest price of `pair` if it was RECEIVED within `max_age_s` and the pair TRADED within
    `STALE_TRADE_S` of that, else None. Never starts anything."""
    with _lock:
        row = _latest.get(pair)
    if row and row["source"] != SOURCE:           # a coin of CoinGecko's (`crypto_gecko`) is read at its own, slower pace
        from api.services import crypto_gecko
        max_age_s = max(max_age_s, crypto_gecko.FRESH_S)
    if not row or _now() - row["received_at"] > max_age_s:
        return None
    if row["received_at"] - row["as_of"] > STALE_TRADE_S:
        return None
    return dict(row)


def last_read(pair: str) -> Optional[dict]:
    """The newest price read of `pair` whatever its age (`latest` answers only a price that is current), or None."""
    with _lock:
        row = _latest.get(pair)
    return dict(row) if row else None


def forget(pair: str) -> None:
    """Drop every price held of `pair`: the ticker is another coin's from now on (`crypto_gecko`)."""
    with _lock:
        for held in (_t, _p, _latest, _vt, _vv, _vraw, _vrun):
            held.pop(pair, None)


def ticks(pair: str, since: float) -> List[Tuple[float, float]]:
    """[(t, price)] of `pair` at or after `since`, oldest first (empty when none)."""
    with _lock:
        times, prices = _t.get(pair), _p.get(pair)
        if not times:
            return []
        return [(times[i], prices[i]) for i in range(len(times)) if times[i] >= since]


def connecting(pair: str, now: Optional[float] = None) -> bool:
    """Is `pair`'s first price on its way: viewed within `CONNECT_GRACE_S`, the feed running, no price yet?"""
    try:
        t = _now() if now is None else now
        if not active() or latest(pair) is not None:
            return False
        with _lock:
            first, held = _first.get(pair), _latest.get(pair)
            # FMP answered THIS viewing: a price that is not live is not "on its way". ⛔ One left by an earlier viewing
            # says nothing (2026-12-26, a real restart of web: bars-api had shown Bitcoin half an hour before, so its first
            # answer carried no live price and no live pace, and a chart then asks again only 30 s later)
            if held is not None and (first is None or held["received_at"] >= first):
                return False
            running = _worker["thread"] is not None
        return running and first is not None and t - first <= CONNECT_GRACE_S
    except Exception:                             # noqa: BLE001
        return False


def first_price_due(pair: str, now: Optional[float] = None) -> bool:
    """Is it worth HOLDING an answer for `pair`'s first price: connecting, and the first read that asks for it has
    not ended yet? One read is the whole wait: FMP failing, or answering without the pair, ends it (`connecting` stays
    true for its grace, because it also sets the chart's polling pace)."""
    if not connecting(pair, now):
        return False
    with _lock:
        first, tried = _first.get(pair), _tried.get(pair)
    return first is not None and (tried is None or tried < first)


def read_since_asked(pairs) -> bool:
    """Has a read that asked for each of `pairs` ended, priced or not, since they were last put on a chart or a list?
    (`crypto_standin` holds a first answer for that one read, and no longer: a coin FMP has no price for ends it too.)"""
    with _lock:
        for p in pairs:
            began = [at for at in (_first.get(p), _list_first.get(p)) if at is not None]
            if not began or _tried.get(p, 0.0) < min(began):
                return False
    return True


def listed_for(pair: str, now: Optional[float] = None) -> Optional[float]:
    """Seconds since list rows began showing `pair` (None: no list shows it). `crypto_bars` starts a row's own
    quote read only when the feed has had this long and delivered nothing."""
    t = _now() if now is None else now
    with _lock:
        first = _list_first.get(pair) if pair in _list else None
    return None if first is None else max(0.0, t - first)


def healthy(now: Optional[float] = None) -> bool:
    """Has FMP answered within `HEALTHY_S` (or did the worker only just start)? False: the caller lets
    CoinGecko's stream carry the viewed coins.
    ⭐ (2026-12-08, seen on the local preview) "ONLY JUST STARTED" COVERS A RESTART. The worker ends when nobody
    views a pair, and its last answer is then old. The next view started it again, but this said "not healthy"
    until the first answer landed (under a second), so every coin opened after a quiet spell also opened
    CoinGecko's stream, which then ran for its three idle minutes, spent the day's allowance and put CoinGecko's
    credit in the header for a few seconds. A worker that started within `START_GRACE_S` and has not answered
    SINCE is given that long; one that is running and silent for longer is not healthy."""
    t = _now() if now is None else now
    with _lock:
        ok, started, running = _status["last_ok_at"], _worker["started_at"], _worker["thread"] is not None
    if ok is not None and t - float(ok) <= HEALTHY_S:
        return True
    if not running or started is None or t - float(started) > START_GRACE_S:
        return False
    return ok is None or float(ok) < float(started)


# ── the worker ──────────────────────────────────────────────────────────────────────────────

def _poll(pairs: List[str], now: float, short: bool = False) -> bool:
    """One FMP call for `pairs`: ticks recorded, full rows handed to `crypto_bars` as the pairs' quotes. False when it
    got nothing."""
    from api import crypto_bars
    from api.services import fmp_client
    pairs = [p for p in pairs if not crypto_bars.gecko_id(p)]       # FMP's coin of that ticker is another one
    if not pairs:
        return True
    try:
        rows = fmp_client.get_crypto_quotes(pairs, short=short, timeout=FMP_TIMEOUT_S).value
    except Exception as e:                        # noqa: BLE001 - type only, never the text
        with _lock:
            _status["failures"] = int(_status["failures"]) + 1
            _status["last_error"] = type(e).__name__
            _tried.update(dict.fromkeys(pairs, _now()))
        return False
    rows = rows if isinstance(rows, list) else []
    rcv = _now()
    _charge(CALL_BYTES + (SHORT_ROW_BYTES if short else ROW_BYTES) * len(rows), rcv)
    got = 0
    taken = []
    for r in rows:
        kept = accept_row(r, rcv, full=not short)
        if kept:
            got += 1
            taken.append(kept)
            if short:
                continue
            try:
                crypto_bars.accept_quote(kept[0], r, rcv)
            except Exception as e:                # noqa: BLE001 - the tick is kept either way
                logger.warning("[crypto_fmp_live] quote hand-off failed: %s", type(e).__name__)
    from api.services import crypto_mirror
    crypto_mirror.publish(rcv, taken, None if short else [k[0] for k in taken])
    with _lock:
        _tried.update(dict.fromkeys(pairs, rcv))
        _status["polls"] = int(_status["polls"]) + 1
        _status["last_pairs"] = got
        if got:
            _status["last_ok_at"] = rcv
            _status["last_error"] = None
        else:
            _status["failures"] = int(_status["failures"]) + 1
            _status["last_error"] = "NoRows"
    return bool(got)


def _run(max_ticks: Optional[int] = None) -> None:
    """The worker: one read a tick while a pair is viewed. Ends when none is (or the feed is switched off)."""
    tick = 0
    backoff = 0.0
    last_poll = 0.0
    try:
        while True:
            if max_ticks is not None and tick >= max_ticks:
                break
            now = _now()
            chart, lst = _wanted(now)
            if not active() or (not chart and not lst):
                break
            tick += 1
            with _lock:
                due, _flags["list_due"] = _flags["list_due"], False
                full_due, _flags["full_due"] = _flags["full_due"], False
            with_list = bool(lst) and (due or tick % LIST_EVERY == 1 or LIST_EVERY == 1)
            pairs = chart + (lst if with_list else [])
            if pairs:
                gap = now - last_poll
                if 0 <= gap < MIN_GAP_S:
                    time.sleep(MIN_GAP_S - gap)
                last_poll = _now()
                list_full = with_list and (due or tick % LIST_FULL_EVERY == 1)
                full = list_full or full_due or (bool(chart) and (tick % FULL_EVERY == 1 or FULL_EVERY == 1))
                ok = _poll(pairs, last_poll, short=not full)
                backoff = 0.0 if ok else min(MAX_TICK_S, max(TICK_S, backoff * 2 or TICK_S * 2))
            wait = max(interval_s(len(chart), len(lst), _now()), backoff)
            with _lock:
                _status["interval_s"] = round(wait, 2)
            if max_ticks is None:
                _wake.wait(wait)
                _wake.clear()
    except Exception as e:                        # noqa: BLE001 - never out of the worker thread
        logger.warning("[crypto_fmp_live] worker stopped: %s", type(e).__name__)
    finally:
        with _lock:
            _worker["thread"] = None
            snap = {"day": _ledger["day"], "bytes": _ledger["bytes"]} if _ledger["day"] else None
        if snap:
            _ledger_save(snap)
        # a view that arrived while the loop was ending saw a worker and started none: start one now
        if max_ticks is None:
            try:
                chart, lst = _wanted(_now())
                if active() and (chart or lst):
                    with _lock:
                        start = _start_locked()
                    if start:
                        _launch()
            except Exception:                     # noqa: BLE001
                pass


def status() -> dict:
    """What the feed is doing (counts and ages only: no key, no URL, no price)."""
    now = _now()
    with _lock:
        out = dict(_status)
        out["worker"] = _worker["thread"] is not None
        out["chart_pairs"] = len(_chart)
        out["list_pairs"] = len(_list)
        ok = out.pop("last_ok_at")
    out["last_ok_age_s"] = None if ok is None else round(now - float(ok), 1)
    out["healthy"] = healthy(now)
    out["day_bytes"] = day_bytes(now)
    out["day_bytes_budget"] = DAY_BYTES
    return out


def _reset_for_tests() -> None:
    with _lock:
        _chart.clear()
        _first.clear()
        _tried.clear()
        _list.clear()
        _list_first.clear()
        _flags.update({"list_due": False, "full_due": False})
        _t.clear()
        _p.clear()
        _latest.clear()
        _vt.clear()
        _vv.clear()
        _vraw.clear()
        _vrun.clear()
        _worker.update({"thread": None, "started_at": None})
        _status.update({"polls": 0, "failures": 0, "last_ok_at": None, "last_error": None,
                        "last_pairs": 0, "interval_s": TICK_S})
        _ledger.update({"day": None, "bytes": 0, "loaded": False, "saved_at": 0.0})
    _wake.clear()
