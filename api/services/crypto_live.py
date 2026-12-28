"""crypto_live.py — live prices for the currency pairs a member is looking at.

⭐ (2026-12-07) FMP's OWN QUOTE IS THE FIRST LIVE SOURCE NOW (`api/services/crypto_fmp_live.py`: measured 1-2 s
old, every pair, one call for all viewed pairs, read every 2 s). `latest()` / `ticks()` / `connecting()` here answer
from that feed first; CoinGecko's stream (everything below) is asked only while FMP's feed is not answering
(`crypto_bars._live_watch`), so its daily allowance is kept for that. The folds (`overlay_intraday`,
`overlay_daily`) are unchanged and serve both sources. What follows describes CoinGecko's stream, the fallback.

WHY (owner, 2026-12-04): "We need prices and a source that will update our charts properly and
quickly and want them to do exactly what the stock charts do perfectly." FMP's intraday bars (the
pair charts' bars, `api/crypto_bars.py`) arrive about two minutes behind; CoinGecko (Basic plan,
register T-110) streams a coin's price about every 10 s over a WebSocket (channel C1,
`CGSimplePrice`, 0.1 credit per update). He chose CoinGecko as the live source.

WHAT THIS MODULE DOES
  * Holds ONE WebSocket connection (`coingecko.open_price_stream`, key in a header) for the whole
    process, opened only while someone views a pair: `watch(pair)` is called by the pair's bars and
    quote routes. A coin nobody asked about for `VIEW_IDLE_S` is unsubscribed (`unset_tokens`);
    with no coin left the channel is left and the socket closed, and the worker thread ends.
    No key, or `CRYPTO_BARS_ENABLED` off: nothing runs at all.
  * Keeps every price update for `TICK_KEEP_S` per coin (time = CoinGecko's own `t`) and the newest
    one. `crypto_bars` folds them into the pair's bars (`overlay_intraday` / `overlay_daily`): the
    forming candle's close / high / low move with each price, a candle opens on the bar boundary
    of the timeframe, and FMP's real bar replaces the provisional one when it lands.
  * Reconnects with exponential back-off (2 s doubling to 2 minutes; 10 minutes after a key
    rejection). Every log line names an exception's TYPE only: no URL, header or message text.
  * Spends no more than `coingecko.STREAM_DAILY_CREDIT_CAP` a UTC day (`charge_stream_update`):
    at the cap the stream closes until the next UTC day and the charts fall back to FMP alone.
  * A coin is named for a pair by `/coins/markets` (four pages, the 1,000 biggest coins; read in
    the background about once a day, 4 REST credits): the biggest coin whose symbol is the pair's
    base AND whose name agrees with FMP's name for the pair (no agreement: no live price; the
    chart keeps FMP's bars). A price
    more than `MAX_JUMP` away from FMP's own last close is NEVER folded (`_sane`): a wrong match
    or a bad print cannot draw a spike on a chart.

⛔ STOCKS NEVER COME HERE. Only `crypto_bars` calls this module, and only for a symbol it has
   already matched as a pair (`crypto_bars.is_pair`); the stock bars path and the live-pricing
   stream (`realtime_stream`, `routers/stream`, `bar_stream`, ...) are untouched.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from typing import Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

SOURCE = "CoinGecko"
#: A coin nobody asked about for this long is unsubscribed (the bars poll asks every few seconds).
VIEW_IDLE_S = 180
#: A price received within this long is "live": the bars answer then directs a fast poll.
FRESH_S = 90
#: Price updates kept per coin (enough to rebuild the newest hour bars and today's extremes).
TICK_KEEP_S = 3 * 3600
TICK_KEEP_MAX = 5000
#: At most this many coins streamed at once (CoinGecko allows 100 per channel per socket).
MAX_COINS = 25
#: How long one wait for a frame lasts before the subscriptions are reconciled again.
RECV_TIMEOUT_S = 1.0
#: The subscribe confirmation must arrive within this long, or the socket is reopened.
CONFIRM_TIMEOUT_S = 15
RECONNECT_BASE_S = 2.0
RECONNECT_MAX_S = 120.0
AUTH_BACKOFF_S = 600.0
#: A socket that stayed up this long resets the back-off.
STABLE_SESSION_S = 60.0
#: A price further than this fraction from FMP's own newest close is never folded into a bar.
MAX_JUMP = 0.10
#: (2026-12-06) The band used when the only reference is an OLD close (a daily row before FMP has started today, an
#: intraday copy held long after its bar): it measured the day's real move, not a wrong match, so on any day a coin
#: moved over 10% every live price was refused and the forming candle froze. Against an old close only a price
#: this far away is refused: still far wider than any wrong-coin match it exists to catch (they are off by multiples).
STALE_REF_BAND = 0.50
#: The bars poll cadence the server directs while the price is live (intraday / D-W-M).
#: (2026-12-07) 2 s, from 3: FMP's own quote then priced every viewed pair every 2 s (`crypto_fmp_live.TICK_S`).
#: (2026-12-23) 1 s intraday and in the header, with the feed: a tick costs this process ~0.4 ms. The day chart stays on
#: every other beat: its answer is the whole series (~2,000 rows), not a tail.
LIVE_POLL_MS = 1000
LIVE_POLL_DAILY_MS = 2000
#: The pace steps back to this while live pairs are asked for more than `LIVE_POLL_BUSY_PER_S` times a second in all
#: (about 40 charts at once): one process answers them, and stocks share it.
LIVE_POLL_BUSY_MS = 2000
LIVE_POLL_BUSY_PER_S = 40.0
LIVE_POLL_WINDOW_S = 5.0
_asks: Dict[str, float] = {"from": 0.0, "n": 0.0, "rate": 0.0}


def busy() -> bool:
    """Are live answers asked for faster than `LIVE_POLL_BUSY_PER_S` in this process now? (`crypto_push` slows down then.)"""
    now = _now()
    with _lock:
        return _asks["rate"] > LIVE_POLL_BUSY_PER_S and now - _asks["from"] <= 2 * LIVE_POLL_WINDOW_S


def live_poll_ms(daily: bool = False) -> int:
    """The cadence to answer a live read with. Called once per live answer: that is what it counts."""
    now = _now()
    with _lock:
        span = now - _asks["from"]
        if span >= LIVE_POLL_WINDOW_S or span < 0:
            # a window that ended long ago says nothing about now
            _asks["rate"] = _asks["n"] / span if 0 < span < 4 * LIVE_POLL_WINDOW_S else 0.0
            _asks["from"], _asks["n"] = now, 0.0
        _asks["n"] += 1
        busy = _asks["rate"] > LIVE_POLL_BUSY_PER_S
    return max(LIVE_POLL_DAILY_MS if daily else LIVE_POLL_MS, LIVE_POLL_BUSY_MS if busy else 0)
#: (2026-12-05) A coin first watched this recently with no price yet is CONNECTING (`connecting`): the answer still
#: carries the live cadence, so the chart asks again in seconds and picks up the first price the moment it lands
#: (it waited the ordinary 30 s before). A coin still unpriced after this long falls back to the ordinary cadence.
CONNECT_GRACE_S = 30.0
#: The coin names list: the biggest coins by market value, read again about once a day.
MAP_PAGES = 4
MAP_TTL_S = 86400
MAP_RETRY_S = 1800

#: Pairs whose coin is known without the list (the adapter's own table).
#: (2026-12-05) USDC and LEO join it: the same coins under other names (FMP "USD Coin" / CoinGecko
#: "USDC", FMP "UNUS SED LEO" / CoinGecko "LEO Token"), checked against both vendors' lists. Kept equal
#: to the other module's table (test_crypto_matching).
_FIXED = {"BTCUSD": "bitcoin", "ETHUSD": "ethereum", "SOLUSD": "solana",
          "USDCUSD": "usd-coin", "LEOUSD": "leo-token",
          # (2026-12-27) coins that changed their name or their ticker: each checked by coin id and by price that day
          "POLUSD": "polygon-ecosystem-token", "FETUSD": "fetch-ai", "SUNUSD": "sun-token", "GTUSD": "gatechain-token",
          "RNDRUSD": "render-token", "TONUSD": "the-open-network", "FTMUSD": "sonic-3"}

_lock = threading.Lock()
_viewed: Dict[str, float] = {}               # coin id -> last time a pair of it was asked for
_first_viewed: Dict[str, float] = {}         # coin id -> when this viewing of it began (`connecting`)
_ticks: Dict[str, List[Tuple[float, float, float]]] = {}   # coin id -> [(t, price, received)]
_latest: Dict[str, dict] = {}                # coin id -> {price, as_of, received_at, change_pct}
_pair_coin: Dict[str, Optional[str]] = {}    # pair -> coin id (None: no coin found)
_map: Dict[str, object] = {"by_symbol": None, "saved_at": None, "failed_at": None,
                            "inflight": False, "loaded": False}
_worker: Dict[str, object] = {"thread": None}
_status: Dict[str, object] = {"connected": False, "subscribed": [], "reconnects": 0,
                               "last_error": None, "cap_day": None, "updates": 0}
_wake = threading.Event()                    # tests: cut a back-off short

_now = time.time


# ── on / off ────────────────────────────────────────────────────────────────────────────────

def active() -> bool:
    """Is the live feed allowed to run at all? A key, and the pairs switch on."""
    from api import crypto_bars
    from api.services import coingecko
    return coingecko.is_configured() and crypto_bars.enabled()


# ── pair -> coin ────────────────────────────────────────────────────────────────────────────

def _words(text) -> str:
    return " ".join(w for w in re.split(r"[^a-z0-9]+", str(text or "").lower()) if w)


def _map_path() -> Optional[str]:
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return None
    root = os.environ.get("DATA_DIR", "/data")
    return os.path.join(root, "crypto_bars_cache", "_coingecko_coins.json") if os.path.isdir(root) else None


def _parse_markets(rows) -> Dict[str, List[Tuple[str, str]]]:
    """`/coins/markets` rows (biggest first) -> {SYMBOL: [(coin id, name), ...]} in that order."""
    out: Dict[str, List[Tuple[str, str]]] = {}
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict):
            continue
        cid, sym, name = r.get("id"), r.get("symbol"), r.get("name")
        if not (isinstance(cid, str) and cid and isinstance(sym, str) and sym):
            continue
        out.setdefault(sym.strip().upper(), []).append((cid, name if isinstance(name, str) else ""))
    return out


def _load_map_disk() -> None:
    path = _map_path()
    if not path:
        return
    try:
        with open(path, "r", encoding="utf-8") as fh:
            saved = json.load(fh)
    except FileNotFoundError:
        return
    except Exception as e:                        # noqa: BLE001 - an unreadable copy is no copy
        logger.warning("[crypto_live] coin list disk load failed: %s", type(e).__name__)
        return
    if isinstance(saved, dict) and isinstance(saved.get("by_symbol"), dict):
        by = {k: [tuple(x) for x in v] for k, v in saved["by_symbol"].items() if isinstance(v, list)}
        with _lock:
            if _map["by_symbol"] is None:
                _map["by_symbol"], _map["saved_at"] = by, saved.get("saved_at")


def _refresh_map() -> bool:
    from api.services import coingecko
    rows: list = []
    try:
        for page in range(1, MAP_PAGES + 1):
            got = coingecko.get_coins_markets(page)
            rows.extend(got)
            if len(got) < 250:
                break
    except Exception as e:                        # noqa: BLE001 - recorded; the copy held stays
        logger.warning("[crypto_live] coin list read failed: %s", type(e).__name__)
    by = _parse_markets(rows)
    now = _now()
    if len(by) < 50:
        with _lock:
            _map["failed_at"] = now
        return False
    with _lock:
        _map["by_symbol"], _map["saved_at"], _map["failed_at"] = by, now, None
        _pair_coin.clear()
    path = _map_path()
    if path:
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump({"saved_at": now, "by_symbol": by}, fh, separators=(",", ":"))
            os.replace(tmp, path)
        except Exception as e:                    # noqa: BLE001 - memory still holds it
            logger.warning("[crypto_live] coin list disk save failed: %s", type(e).__name__)
    return True


def _spawn(fn, name: str) -> None:
    """Run `fn` on a daemon thread (tests replace this to run it where they choose)."""
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(fn), name=name, daemon=True).start()


def _ensure_map() -> None:
    """The coin list from disk once; a background read when it is missing or a day old."""
    if not _map["loaded"]:
        _map["loaded"] = True
        _load_map_disk()
    now = _now()
    with _lock:
        saved, failed = _map["saved_at"], _map["failed_at"]
        if saved is not None and now - float(saved) < MAP_TTL_S:
            return
        if failed is not None and now - float(failed) < MAP_RETRY_S:
            return
        if _map["inflight"]:
            return
        _map["inflight"] = True

    def _job():
        try:
            _refresh_map()
        finally:
            with _lock:
                _map["inflight"] = False
    try:
        _spawn(_job, "crypto-live-map")
    except Exception:                             # noqa: BLE001
        with _lock:
            _map["inflight"] = False


def names_agree(fmp_name, coin_name) -> bool:
    """THE NAME RULE a pair and a CoinGecko coin are matched by (with the symbol): the names must
    agree word for word, one may carry extra words. A symbol alone is not enough (live check
    2026-12-04: CoinGecko's biggest "TON" is Tokamak Network, not Toncoin). `crypto_markets`
    maps the top-150 list by the same rule."""
    want = set(_words(fmp_name).split())
    n = set(_words(coin_name).split())
    return bool(want and n and (n <= want or want <= n))


def coins_by_symbol() -> Optional[Dict[str, List[Tuple[str, str]]]]:
    """The coin names list ({SYMBOL: [(coin id, name), ...]}, biggest first), or None while it is
    not held. Starts the background read when it is missing or old; never waits on the vendor."""
    _ensure_map()
    with _lock:
        by = _map["by_symbol"]
    return by


def map_saved_at():
    with _lock:
        return _map["saved_at"]


def coin_for(pair: str) -> Optional[str]:
    """The CoinGecko coin id streamed for `pair`, or None (not known yet, or no coin found)."""
    from api import crypto_bars
    p = crypto_bars.normalize(pair)
    if p in _FIXED:
        return _FIXED[p]
    with _lock:
        if p in _pair_coin:
            return _pair_coin[p]
    _ensure_map()
    with _lock:
        by = _map["by_symbol"]
    if by is None:
        return None                               # the list is being read: the next ask names it
    info = crypto_bars.pair_info(p) or {}
    base = str(info.get("base") or p[:-3]).upper()
    cands = by.get(base) or []
    pick = None
    for cid, name in cands:                       # biggest first
        if names_agree(info.get("name"), name):
            pick = cid
            break
    with _lock:
        _pair_coin[p] = pick
    return pick


# ── viewing ─────────────────────────────────────────────────────────────────────────────────

def watch(pair: str) -> Optional[str]:
    """A member is looking at `pair`: stream its coin (starting the worker if it sleeps). Returns
    the coin id, or None when nothing will stream (no key, switch off, no coin). Never raises."""
    try:
        if not active():
            return None
        coin = coin_for(pair)
        if not coin:
            return None
        now = _now()
        start = False
        with _lock:
            # a new viewing (none, or one that lapsed and was not swept yet) starts a new grace
            if coin not in _viewed or now - _viewed[coin] > VIEW_IDLE_S:
                _first_viewed[coin] = now
            _viewed[coin] = now
            t = _worker["thread"]
            if t is None:
                _worker["thread"] = "starting"
                start = True
        if start:
            try:
                _spawn(_run, "crypto-live")
            except Exception:                     # noqa: BLE001
                with _lock:
                    _worker["thread"] = None
        return coin
    except Exception as e:                        # noqa: BLE001 - a view never breaks a serve
        logger.warning("[crypto_live] watch failed: %s", type(e).__name__)
        return None


# ── pacing the day's allowance (2026-12-06) ─────────────────────────────────────────────────
# Every streamed coin costs one update about every 10 s (~8,640 a day) against the plan's daily ceiling (17,000 on
# Basic). Unpaced, 25 viewed coins spent the day in about two hours and every pair fell back to FMP's two-minute bars
# until 00:00 UTC. Now at most as many coins stream as the allowance LEFT can carry to the end of the UTC day, the
# most recently viewed first, so the coins members are looking at stay live all day; the rest chart from FMP.

#: CoinGecko's price interval per coin until enough of the stream has been seen to measure it.
UPDATE_INTERVAL_DEFAULT_S = 10.0
#: Updates seen before the measured interval replaces the default.
UPDATE_INTERVAL_MIN_SAMPLE = 200
_pace: Dict[str, float] = {"coin_s": 0.0, "updates": 0.0}   # subscribed coin-seconds and updates seen


def update_interval_s() -> float:
    """Seconds between two price updates of one coin: measured from the stream (bounded 1-120 s), else the default."""
    with _lock:
        coin_s, n = _pace["coin_s"], _pace["updates"]
    if n >= UPDATE_INTERVAL_MIN_SAMPLE and coin_s > 0:
        return max(1.0, min(120.0, coin_s / n))
    return UPDATE_INTERVAL_DEFAULT_S


def affordable_coins(now: float) -> int:
    """How many coins the allowance left today can stream until 00:00 UTC (0 = spent; at least 1 while any is left)."""
    from api.services import coingecko
    left = coingecko.stream_allowance(now)
    if left <= 0:
        return 0
    seconds_left = 86400 - (int(now) % 86400)
    per_coin = max(1.0, seconds_left / update_interval_s())
    return max(1, min(MAX_COINS, int(left // per_coin)))


def _wanted(now: float) -> List[str]:
    """The coins to stream now: asked for within `VIEW_IDLE_S`, newest first, at most `MAX_COINS` and at most what
    today's allowance can carry to the end of the day (`affordable_coins`)."""
    limit = min(MAX_COINS, affordable_coins(now))          # outside `_lock`: it reads the ledger and `_pace`
    with _lock:
        for c in [c for c, at in _viewed.items() if now - at > VIEW_IDLE_S]:
            _viewed.pop(c, None)
            _first_viewed.pop(c, None)
        return [c for c, _ in sorted(_viewed.items(), key=lambda kv: -kv[1])][:limit]


# ── prices ──────────────────────────────────────────────────────────────────────────────────

def _num(v) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def record(coin: str, price, t=None, change_pct=None, received: Optional[float] = None) -> bool:
    """Keep one price update. `t` is CoinGecko's own time (unix s); a missing or future one is
    replaced by the receive time. False when it is not a usable price."""
    p = _num(price)
    if not coin or p is None or p <= 0:
        return False
    rcv = _now() if received is None else received
    ts = _num(t)
    if ts is None or ts > rcv + 5:
        ts = rcv
    with _lock:
        rows = _ticks.setdefault(coin, [])
        if rows and ts < rows[-1][0]:
            return False                          # an older price than one already held
        rows.append((ts, p, rcv))
        cut = rcv - TICK_KEEP_S
        drop = 0
        while drop < len(rows) and rows[drop][0] < cut:
            drop += 1
        if drop or len(rows) > TICK_KEEP_MAX:
            del rows[:max(drop, len(rows) - TICK_KEEP_MAX)]
        _latest[coin] = {"price": p, "as_of": ts, "received_at": rcv, "change_pct": _num(change_pct)}
    return True


def latest_coin(coin: str, max_age_s: float = FRESH_S) -> Optional[dict]:
    """The newest price of `coin` if it was received within `max_age_s`, else None."""
    with _lock:
        row = _latest.get(coin)
    if not row or _now() - row["received_at"] > max_age_s:
        return None
    return dict(row)


def connecting(pair: str, now: Optional[float] = None) -> bool:
    """Is `pair`'s coin being brought onto the stream right now: watched, first watched within
    `CONNECT_GRACE_S`, among the coins streamed, today's credits not spent, and no fresh price yet?
    Never starts anything and never raises."""
    try:
        from api import crypto_bars
        from api.services import coingecko
        t = _now() if now is None else now
        feed = _fmp_feed()
        if crypto_bars.gecko_id(crypto_bars.normalize(pair)):
            from api.services import crypto_gecko
            return crypto_gecko.connecting(crypto_bars.normalize(pair))
        if feed and feed.connecting(crypto_bars.normalize(pair), t):
            return True                           # FMP's first read of this pair is in flight
        if not active() or coingecko.stream_allowance(t) <= 0:
            return False
        p = crypto_bars.normalize(pair)
        coin = _FIXED.get(p)
        if coin is None:
            with _lock:
                coin = _pair_coin.get(p)
        if not coin or latest_coin(coin) is not None:
            return False
        with _lock:
            first = _first_viewed.get(coin)
        return first is not None and t - first <= CONNECT_GRACE_S and coin in _wanted(t)
    except Exception:                             # noqa: BLE001
        return False


def _fmp_feed():
    """FMP's own live quote feed (`crypto_fmp_live`), the FIRST source since 2026-12-07; None if it cannot load."""
    try:
        from api.services import crypto_fmp_live
        return crypto_fmp_live
    except Exception:                             # noqa: BLE001
        return None


def latest(pair: str, max_age_s: float = FRESH_S) -> Optional[dict]:
    """The newest live price of `pair` when it is fresh, else None: FMP's own quote feed first (`source: "FMP"`),
    else CoinGecko's stream (`source: "CoinGecko"`). Never starts anything."""
    from api import crypto_bars
    p = crypto_bars.normalize(pair)
    feed = _fmp_feed()
    row = feed.latest(p) if feed else None
    if row:
        return row
    coin = _FIXED.get(p)
    if coin is None:
        with _lock:
            coin = _pair_coin.get(p)
    row = latest_coin(coin, max_age_s) if coin else None
    if row:
        row["source"] = SOURCE
    return row


def ticks(pair: str, since: float) -> List[Tuple[float, float]]:
    """[(t, price)] of `pair` at or after `since`, oldest first (empty when none): FMP's own quote feed's and
    CoinGecko's stream's, in time order. The stream runs only while FMP's feed is not healthy, so the two
    overlap for seconds at a hand-over and never for long."""
    from api import crypto_bars
    p = crypto_bars.normalize(pair)
    feed = _fmp_feed()
    own = feed.ticks(p, since) if feed else []
    coin = _FIXED.get(p)
    with _lock:
        if coin is None:
            coin = _pair_coin.get(p)
        rows = list(_ticks.get(coin) or ()) if coin else []
    stream = [(t, px) for t, px, _r in rows if t >= since]
    if not stream:
        return own
    if not own:
        return stream
    return sorted(own + stream, key=lambda r: r[0])


def volume_in(pair: str, start: float, end: Optional[float] = None) -> Optional[float]:
    """The volume traded in `pair` from `start` up to `end` (to now when None) as FMP's quote feed counted it
    (`crypto_fmp_live.volume_in`), or None: the feed is off, or holds no sample. CoinGecko's stream has none."""
    try:
        from api import crypto_bars
        feed = _fmp_feed()
        return feed.volume_in(crypto_bars.normalize(pair), start, end) if feed else None
    except Exception:                             # noqa: BLE001
        return None


def is_live(pair: str) -> bool:
    return latest(pair) is not None


def stream_priced(pair: str, since: float) -> bool:
    """Did CoinGecko's STREAM give `pair` a price at or after `since`? (Whose prices rebuilt a candle: the
    credit CoinGecko's plan requires travels with a candle only when its stream priced it.)"""
    from api import crypto_bars
    p = crypto_bars.normalize(pair)
    coin = _FIXED.get(p)
    with _lock:
        if coin is None:
            coin = _pair_coin.get(p)
        rows = _ticks.get(coin) if coin else None
        return bool(rows) and rows[-1][0] >= since


# ── folding prices into bars ─────────────────────────────────────────────────────────────────

def _sane(price: float, ref: Optional[float], band: float = MAX_JUMP) -> bool:
    """A price within `band` of the reference (no reference: accepted)."""
    if ref is None or ref <= 0:
        return True
    return abs(price - ref) / ref <= band


#: The previous bar's close opens the next bar when it was heard at most this long before the boundary (a viewed coin
#: is read every 1-2 s, a recorded one every 5 s).
OPEN_CARRY_S = 10.0


def overlay_intraday(pair: str, series: List[dict], step: int, saved_at, now: float,
                     settle_s: float = 150.0, ref: Optional[float] = None,
                     band: Optional[float] = None) -> Tuple[List[dict], Optional[int]]:
    """FMP's intraday `series` (oldest first, `t` = bucket start) with the live prices folded in.
    Returns (bars, the first provisional bar's `t` or None). The input is never mutated.

      * a bucket FMP has SETTLED (stored at least `settle_s` after the bucket ended: FMP's own
        bars lag about two minutes) is FMP's bar, untouched: the real bar replaces the
        provisional one the chart showed;
      * a bucket FMP holds but has not settled: FMP's open and volume, high / low widened by the
        live prices, close = the newest live price;
      * a bucket FMP does not hold yet: a provisional bar, open = the previous bar's close (the
        market never closes) or the first live price, high / low / close from the live prices.
        ⭐ (2026-12-26) A close last heard more than `OPEN_CARRY_S` before the boundary is not carried over it when
        the bar's own first price is nearer to it. After a real restart of web the minute's candle opened at the
        price of 13 s earlier, $13 above FMP's own open, and that false open was also its high until FMP's bar landed.
        ⭐ VOLUME (2026-12-08): a bar that is not settled carries the volume FMP's quote feed counted in its
        bucket (`volume_in`: the change of the quote's day volume, which matched the minute's own bar within a
        few percent), never less than FMP's own number for the bar. It was 0 until FMP's bar landed, about two
        minutes later, so the forming candle and the one before it showed no volume. A chart opened inside a
        bucket counts from when it was opened (less than the bucket's volume, never more) until FMP's bar
        lands. CoinGecko's stream carries no volume: on the fallback the volume arrives with FMP's bar.
    Only prices within `band` of `ref` are used: by default FMP's newest close and `MAX_JUMP`;
    the caller passes a fresher reference (FMP's live quote) or a wider band for an old close."""
    if not series:
        return series, None
    if ref is None:
        ref = series[-1].get("c")
    band = MAX_JUMP if band is None else band
    rows = [(t, px) for t, px in ticks(pair, float(series[-1]["t"]) - step) if _sane(px, ref, band)]
    if not rows:
        return series, None
    by_bucket: Dict[int, List[float]] = {}
    heard: Dict[int, List[float]] = {}               # bucket -> [its first price's time, its last one's]
    for t, px in rows:
        b = int(t) - int(t) % step
        by_bucket.setdefault(b, []).append(px)
        heard.setdefault(b, [t, t])[1] = t
    out = list(series)
    index = {b["t"]: i for i, b in enumerate(out[-3:], start=len(out) - 3 if len(out) >= 3 else 0)}
    stored = float(saved_at) if saved_at is not None else 0.0
    first_prov = None
    for b in sorted(by_bucket):
        pxs = by_bucket[b]
        i = index.get(b)
        if i is not None:
            fmp = out[i]
            if stored >= b + step + settle_s:
                continue                          # FMP's settled bar wins
            bar = {**fmp, "h": max(fmp["h"], max(pxs)), "l": min(fmp["l"], min(pxs)), "c": pxs[-1]}
            vol = volume_in(pair, b, b + step)
            if vol is not None and vol > (fmp.get("v") or 0.0):
                bar["v"] = vol
            out[i] = bar
        else:
            if out and b < out[-1]["t"]:
                continue                          # older than FMP's newest bar: FMP owns it
            prev = out[-1] if out else None
            o = pxs[0]
            if prev and prev["t"] == b - step:
                # how long before the boundary the close was heard: FMP's own settled close is the boundary's
                last = b if stored >= b + settle_s else heard[prev["t"]][1] if prev["t"] in heard else min(stored, b)
                if b - last <= OPEN_CARRY_S or heard[b][0] - b >= b - last:
                    o = prev["c"]
            bar = {"t": b, "o": o, "h": max(o, max(pxs)), "l": min(o, min(pxs)), "c": pxs[-1],
                   "v": volume_in(pair, b, b + step) or 0.0}
            out.append(bar)
            index[b] = len(out) - 1
        if first_prov is None:
            first_prov = b
    return out, first_prov


def overlay_daily(pair: str, series: List[dict], now: float, day_s: int = 86400, ref: Optional[float] = None,
                  band: Optional[float] = None, day: Optional[dict] = None) -> Tuple[List[dict], Optional[int]]:
    """FMP's daily `series` (one row per UTC day, `t` = its midnight) with today's live prices
    folded into today's row (or a provisional row when FMP has not started today yet). Input never mutated.
    ⭐ VOLUME (2026-12-08): today's row carries the quote's own day volume (`day["v"]`, the UTC day's so far)
    when it is more than FMP's row holds: the row's number is as old as the last read of the daily bars, and a
    provisional row had 0. Without `day["v"]` the volume stays FMP's (0 on a provisional row).
    ⛔ (2026-12-06) The reference is the caller's (`ref` / `band`): the newest daily close is YESTERDAY's until FMP
    starts today, so against it `MAX_JUMP` refused every price on a 10%+ day and the day candle froze.
    ⭐ (2026-12-07) `day` = today's own `{o, h, l, c}` from FMP's quote (`crypto_bars._live_day`): the provisional
    row opens at the day's real open (not yesterday's close) and the candle's high and low are the whole day's,
    not only the prices seen since somebody opened the chart. Its numbers pass the same band as a live price."""
    if not series:
        return series, None
    today = int(now) - int(now) % day_s
    if ref is None:
        ref, band = series[-1].get("c"), (STALE_REF_BAND if band is None else band)
    band = MAX_JUMP if band is None else band
    pxs = [px for _t, px in ticks(pair, float(today)) if _sane(px, ref, band)]
    if day and not all(_sane(day[k], ref, STALE_REF_BAND) for k in ("o", "h", "l", "c")):
        day = None
    if not pxs and not day:
        return series, None
    close = pxs[-1] if pxs else day["c"]
    highs = pxs + ([day["h"]] if day else [])
    lows = pxs + ([day["l"]] if day else [])
    last = series[-1]
    vol = day.get("v") if day else None
    if last["t"] == today:
        bar = {**last, "h": max(last["h"], max(highs)), "l": min(last["l"], min(lows)), "c": close}
        if vol is not None and vol > (last.get("v") or 0.0):
            bar["v"] = vol
        return series[:-1] + [bar], today
    if last["t"] == today - day_s:
        o = day["o"] if day else last["c"]
        bar = {"t": today, "o": o, "h": max(o, max(highs)), "l": min(o, min(lows)), "c": close, "v": vol or 0.0}
        return list(series) + [bar], today
    return series, None


# ── the stream worker ───────────────────────────────────────────────────────────────────────

def _should_run(now: float) -> bool:
    from api.services import coingecko
    return active() and bool(_wanted(now)) and coingecko.stream_allowance(now) > 0


def _payloads(raw) -> List[dict]:
    """The price updates in one frame (a bare update, or one wrapped as ActionCable's `message`)."""
    try:
        obj = json.loads(raw)
    except (TypeError, ValueError):
        return []
    if isinstance(obj, dict) and isinstance(obj.get("message"), dict):
        obj = obj["message"]
    items = obj if isinstance(obj, list) else [obj]
    return [x for x in items if isinstance(x, dict) and x.get("i") and "p" in x
            and (x.get("vs") in (None, "usd"))]


def _session(conn) -> str:
    """Drive one open connection until it should close. Returns why: "idle" (nobody viewing),
    "cap" (today's credits spent), "off" (key or switch gone). Raises on a broken socket."""
    from api.services import coingecko
    conn.send(coingecko.stream_subscribe_message())
    confirmed = False
    opened = _now()
    subscribed: set = set()
    last_t: Optional[float] = None
    while True:
        now = _now()
        if confirmed and last_t is not None and subscribed:
            with _lock:
                _pace["coin_s"] += len(subscribed) * max(0.0, now - last_t)
        last_t = now
        if not active():
            return "off"
        if coingecko.stream_allowance(now) <= 0:
            return "cap"
        want = set(_wanted(now))
        if not want:
            return "idle"
        if not confirmed and now - opened > CONFIRM_TIMEOUT_S:
            raise TimeoutError("no subscribe confirmation")
        if confirmed:
            drop = subscribed - want
            if drop:
                conn.send(coingecko.stream_tokens_message(drop, "unset_tokens"))
                subscribed -= drop
            if want - subscribed:
                # the whole wanted list: right whether `set_tokens` adds or replaces
                conn.send(coingecko.stream_tokens_message(want, "set_tokens"))
                subscribed = set(want)
            with _lock:
                _status["subscribed"] = sorted(subscribed)
        try:
            raw = conn.recv(timeout=RECV_TIMEOUT_S)
        except TimeoutError:
            continue
        try:
            msg = json.loads(raw)
        except (TypeError, ValueError):
            msg = None
        if isinstance(msg, dict) and msg.get("type") == "confirm_subscription":
            confirmed = True
            continue
        if isinstance(msg, dict) and msg.get("type") == "reject_subscription":
            raise ConnectionError("subscription rejected")
        for u in _payloads(raw):
            # every update received is billed (0.1 credit), so every one is counted first
            within = coingecko.charge_stream_update(1, now)
            coin = str(u.get("i"))
            if coin in subscribed:
                record(coin, u.get("p"), u.get("t"), u.get("pp"))
                with _lock:
                    _status["updates"] = int(_status["updates"]) + 1
                    _pace["updates"] += 1
            if not within:
                return "cap"


def _close_quietly(conn) -> None:
    try:
        conn.close()
    except Exception:                             # noqa: BLE001
        pass


def _run(max_sessions: Optional[int] = None) -> None:
    """The worker: one connection at a time while `_should_run`, reconnecting with back-off."""
    from api.services import coingecko
    from api.services import provider_errors as _pe
    backoff = RECONNECT_BASE_S
    sessions = 0
    try:
        while _should_run(_now()):
            if max_sessions is not None and sessions >= max_sessions:
                break
            sessions += 1
            wait = None
            started = _now()
            try:
                conn = coingecko.open_price_stream()
            except _pe.ProviderError as e:
                wait = AUTH_BACKOFF_S if isinstance(e, _pe.ProviderAuthError) else backoff
                logger.warning("[crypto_live] stream open failed: %s (status %s)", type(e).__name__, e.status)
                conn = None
            except Exception as e:                # noqa: BLE001 - type only, never the text
                wait = backoff
                logger.warning("[crypto_live] stream open failed: %s", type(e).__name__)
                conn = None
            if conn is not None:
                with _lock:
                    _status["connected"] = True
                try:
                    why = _session(conn)
                    if why != "idle":
                        logger.info("[crypto_live] stream closed: %s", why)
                    if why == "cap":
                        with _lock:
                            _status["cap_day"] = time.strftime("%Y-%m-%d", time.gmtime(_now()))
                except Exception as e:            # noqa: BLE001 - type only, never the text
                    logger.warning("[crypto_live] stream dropped: %s", type(e).__name__)
                    with _lock:
                        _status["last_error"] = type(e).__name__
                    wait = backoff
                finally:
                    _close_quietly(conn)
                    coingecko.flush_ledger()
                    with _lock:
                        _status["connected"] = False
                        _status["subscribed"] = []
            if wait is not None:
                with _lock:
                    _status["reconnects"] = int(_status["reconnects"]) + 1
                if _now() - started >= STABLE_SESSION_S:
                    backoff = RECONNECT_BASE_S
                    wait = min(wait, RECONNECT_BASE_S)
                else:
                    backoff = min(RECONNECT_MAX_S, backoff * 2)
                _wake.wait(wait)
                _wake.clear()
            else:
                backoff = RECONNECT_BASE_S
    finally:
        with _lock:
            _worker["thread"] = None
        # a view that arrived while the loop was ending saw a worker and started none: start one now
        if max_sessions is None:
            try:
                if _should_run(_now()):
                    with _lock:
                        restart = _worker["thread"] is None
                        if restart:
                            _worker["thread"] = "starting"
                    if restart:
                        _spawn(_run, "crypto-live")
            except Exception:                     # noqa: BLE001
                with _lock:
                    _worker["thread"] = None


def status() -> dict:
    """What the feed is doing (no key value, ever)."""
    from api.services import coingecko
    with _lock:
        out = {k: (list(v) if isinstance(v, list) else v) for k, v in _status.items()}
        out["viewed"] = sorted(_viewed)
        out["worker"] = _worker["thread"] is not None
    out["budget"] = coingecko.budget()
    now = _now()
    out["pacing"] = {"affordable_coins": affordable_coins(now), "update_interval_s": round(update_interval_s(), 2)}
    with _lock:
        rcv = [float(r["received_at"]) for r in _latest.values() if r.get("received_at") is not None]
    out["last_update_at"] = max(rcv) if rcv else None
    return out


def _reset_for_tests() -> None:
    with _lock:
        _viewed.clear()
        _first_viewed.clear()
        _ticks.clear()
        _latest.clear()
        _pair_coin.clear()
        _map.update({"by_symbol": None, "saved_at": None, "failed_at": None, "inflight": False, "loaded": False})
        _worker["thread"] = None
        _status.update({"connected": False, "subscribed": [], "reconnects": 0, "last_error": None,
                        "cap_day": None, "updates": 0})
        _pace.update({"coin_s": 0.0, "updates": 0.0})
        _asks.update({"from": 0.0, "n": 0.0, "rate": 0.0})
    _wake.clear()
