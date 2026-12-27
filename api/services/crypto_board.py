"""crypto_board.py — the Terminal's crypto market board (the COINS panel): `GET /api/crypto/markets`.

WHY (owner, 2026-12-05: "yes do both and get them live"): one board of the biggest coins, with
their rank, price, today's move, market value and volume, each row opening its chart.

TWO SOURCES, NEITHER NEW:
  * WHICH COINS AND THEIR SIZE: `crypto_markets`' top list (CoinGecko's biggest coins by market
    value, read once a day, mapped to FMP's pairs by symbol AND name). Rank, name, logo, market
    value and 24h volume come from it, as of `list_as_of`. No CoinGecko call is added here.
  * THE PRICE AND TODAY'S MOVE: FMP's quote of the board's own pairs (`fmp_client.get_crypto_quotes`,
    short rows `{symbol, price, change, volume}`, ONE call for all of them), held in memory for `HOLD_S`
    and read again in the BACKGROUND when a board is asked for after that. FMP's `change` is
    measured from the pair's 00:00 UTC open, so `change_today_pct` is "since 00:00 UTC", never
    "24h". A board nobody had open answers from the prices recorded all day (`crypto_recorder`, seconds
    old) while that read runs. Only a coin with neither shows the top list's own price
    (`price_source: "coingecko_list"`, as of `list_as_of`) and no today's move.

⛔ NEVER A VENDOR WAIT ON A REQUEST THREAD: the request reads what is held and, when it is old,
starts one background read (`_kick`, the `crypto_markets` pattern). ⛔ STOCKS NEVER COME HERE:
only `routers/crypto.py`'s `/markets` calls this module. ⛔ No env var: it is on whenever
`CRYPTO_BARS_ENABLED` admits the caller (the router's gate).
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Dict, Optional

logger = logging.getLogger(__name__)

#: A held FMP batch is served without a new read for this long. (2026-12-06, owner: "slow pricing": at 60 s held and a
#: 60 s browser poll a row could show a price two minutes old. One batch call every 10 s while a board is open.)
HOLD_S = 10
#: A held batch older than this (nobody had the board open) prices no row the all-day record can price.
OLD_S = 30
#: After a failed FMP read, the next is not started before this.
RETRY_S = 30
#: An answer pricing fewer than this share of the pairs asked for (and always: none of them) is a refusal or a
#: stub, never the board: the copy held stays. (Was `MIN_ROWS = 50` while the read was FMP's whole list.)
MIN_ANSWER_SHARE = 0.25
FMP_TIMEOUT_S = 20
SOURCES = {"list": "CoinGecko (rank, market value, 24h volume, logo; read daily)",
           "price": "FMP (price and the move since 00:00 UTC)",
           "coingecko": "Data provided by CoinGecko (the price of a coin FMP does not carry)"}

_now = time.time
_lock = threading.Lock()
_held: Dict[str, object] = {"quotes": None, "at": None, "failed_at": None, "inflight": False}


def _num(v) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def parse_quotes(raw) -> Dict[str, dict]:
    """FMP batch rows -> {PAIR: {price, change_pct}} for the `XXXUSD` pairs with a positive price.
    `change_pct` = change / (price - change) x 100 (the move since the 00:00 UTC open), or None."""
    out: Dict[str, dict] = {}
    for r in raw if isinstance(raw, list) else []:
        if not isinstance(r, dict) or not isinstance(r.get("symbol"), str):
            continue
        sym = r["symbol"].strip().upper()
        price, change = _num(r.get("price")), _num(r.get("change"))
        if not sym.endswith("USD") or price is None or price <= 0:
            continue
        opened = None if change is None else price - change
        pct = round(change / opened * 100.0, 4) if opened and opened > 0 else None
        out[sym] = {"price": price, "change_pct": pct}
    return out


#: The estimate of one short quote row, and of one call's request line and headers (`crypto_fmp_live.charge`).
SHORT_ROW_BYTES = 80
CALL_BYTES = 700


def _board_pairs() -> list:
    """The pairs the board shows (the matched coins of the top list), biggest first."""
    from api.services import crypto_markets as cm
    by_pair = cm.mapping()["by_pair"]
    return [r["pair"] for r in sorted(by_pair.values(), key=lambda x: x["rank"]) if not r.get("gecko")]


def refresh() -> bool:
    """One FMP read of THE BOARD'S OWN PAIRS -> memory. False when it got nothing usable (the copy held stays).
    ⛔ (2026-12-07) Never the whole-list batch here: `/stable/batch-crypto-quotes` answers all ~4,800 pairs
    (~344 KB) and this runs every `HOLD_S` while a board is open: 3 GB a day against a plan that meters
    bandwidth. The named short rows are ~15 KB for 200 coins. Counted against the live feed's day."""
    from api.services import fmp_client
    now = _now()
    pairs = _board_pairs()
    if not pairs:
        return False                              # the top list is not held yet: nothing to price
    try:
        raw = fmp_client.get_crypto_quotes(pairs, short=True, timeout=FMP_TIMEOUT_S).value
        quotes = parse_quotes(raw)
        try:
            from api.services import crypto_fmp_live
            crypto_fmp_live.charge(CALL_BYTES + SHORT_ROW_BYTES * len(raw if isinstance(raw, list) else ()), now)
        except Exception:                         # noqa: BLE001 - the count never breaks a board
            pass
    except Exception as e:                        # noqa: BLE001 - recorded; the copy held stays
        logger.warning("[crypto_board] FMP board quote read failed: %s", type(e).__name__)
        quotes = {}
    with _lock:
        if len(quotes) < max(1, int(len(pairs) * MIN_ANSWER_SHARE)):
            _held["failed_at"] = now
            return False
        _held["quotes"], _held["at"], _held["failed_at"] = quotes, now, None
    return True


def _spawn(fn, name: str) -> None:
    """Run `fn` on a daemon thread off the serving CPU (tests replace this)."""
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(fn), name=name, daemon=True).start()


def _kick(now: float) -> None:
    """Start one background read when the held batch is missing or older than `HOLD_S` (never
    while one is running, never sooner than `RETRY_S` after a failure)."""
    with _lock:
        at, failed = _held["at"], _held["failed_at"]
        if _held["inflight"]:
            return
        if at is not None and now - float(at) < HOLD_S:
            return
        if failed is not None and now - float(failed) < RETRY_S:
            return
        _held["inflight"] = True

    def _job():
        try:
            refresh()
        finally:
            with _lock:
                _held["inflight"] = False
    try:
        _spawn(_job, "crypto-board-quotes")
    except Exception:                             # noqa: BLE001
        with _lock:
            _held["inflight"] = False


def _list_as_of() -> Optional[float]:
    from api.services import crypto_markets as cm
    with cm._lock:
        at = cm._top["saved_at"]
    return None if at is None else float(at)


def _day_open(pair: str, price, pct) -> Optional[float]:
    """The 00:00 UTC price behind `pct`; the day's own open when FMP measured the last 24 hours (`crypto_days`)."""
    from api.services import crypto_days
    return crypto_days.open_of(pair, None if pct is None or pct <= -100 else price / (1.0 + pct / 100.0))


def _live_price(pair: str, q: dict):
    """(price, move since 00:00 UTC, whose) for a coin with a live price RIGHT NOW (`crypto_bars.live_now`, the same
    price its chart and header show), else None. `whose` is "fmp_live" (FMP's own quote feed, `crypto_fmp_live`) or
    "coingecko_live" (CoinGecko's stream, the fallback). It never starts a feed (no `watch`): a board of 200 coins
    would spend the live feed's day allowance. A live price more than `crypto_bars.LIVE_MAX_JUMP` off the board's own
    is refused."""
    from api import crypto_bars
    row = crypto_bars.live_now(pair)
    fmp = _num(q.get("price"))
    p = _num(row.get("price")) if row else None
    if not p or not fmp or abs(p - fmp) / fmp > crypto_bars.LIVE_MAX_JUMP:
        return None
    pct = _num(q.get("change_pct"))
    opened = _day_open(pair, fmp, pct)
    # whose live price: FMP's own quote feed (`crypto_fmp_live`, the first source), or CoinGecko's stream
    src = "coingecko_live" if row.get("source", "CoinGecko") == "CoinGecko" else "fmp_live"
    return p, (round((p - opened) / opened * 100.0, 4) if opened else None), src


def _recorded(pair: str) -> Optional[dict]:
    """`pair`'s newest recorded price as a quote (`{price, change_pct, at}`), or None. FMP's own feed only.
    (2026-12-25, seen on production) The first board after a quiet spell showed the coin list's prices, 20 hours old,
    with no move, though every one of these coins is priced every 5 seconds (`crypto_recorder`)."""
    from api import crypto_bars
    row = crypto_bars.live_now(pair) or {}
    price = _num(row.get("price"))
    if not price or row.get("source") != "FMP":
        return None
    return {"price": price, "change_pct": _num(row.get("change_pct")), "at": _num(row.get("received_at"))}


def _ensure_pair_list() -> None:
    """FMP's list of pairs, loaded for the board itself (from disk once; a background read when it is missing or a
    day old; never a vendor wait here).
    ⭐ (2026-12-08, seen on the local preview) The board matches each coin of the top list to its FMP pair, and it
    never asked for that list: it relied on a chart, a search or the preload having loaded it. Opened first after
    a restart, the board showed ONE coin (Bitcoin, the built-in pair) until somebody opened a coin's chart."""
    try:
        from api import crypto_bars
        if crypto_bars.enabled():
            crypto_bars._ensure_list()
    except Exception as e:                        # noqa: BLE001 - the board answers with what is held
        logger.warning("[crypto_board] pair list ensure failed: %s", type(e).__name__)


def _gecko_row(r: dict) -> dict:
    """The row of a coin FMP does not carry: CoinGecko's price as `crypto_gecko` holds it (looking at the board has it read)."""
    from api import crypto_bars
    q = crypto_bars.list_quote(r["pair"])
    price = _num(q.get("price"))
    return {**({"last_trade_at": q["as_of"]} if q.get("old") else {}), "rank": r["rank"], "pair": r["pair"], "symbol": r["symbol"],
            "name": r.get("name") or "", "image": r.get("image"), "market_cap": r.get("market_cap"), "volume_24h": r.get("volume_24h"),
            "price": price or r.get("price"), "change_today_pct": _num(q.get("change_pct")) if price else None,
            "price_source": "coingecko" if price else "coingecko_list" if r.get("price") is not None else None}


def board() -> dict:
    """The board: every matched coin of the top list, biggest first. Never waits on a vendor."""
    from api import crypto_bars
    from api.services import crypto_markets as cm
    now = _now()
    cm.ensure()
    _ensure_pair_list()
    _kick(now)
    by_pair = cm.mapping()["by_pair"]
    with _lock:
        quotes, q_at = _held["quotes"] or {}, _held["at"]
    old = q_at is None or now - float(q_at) > OLD_S
    rows, recorded_at, priced = [], [], 0
    for r in sorted(by_pair.values(), key=lambda x: x["rank"]):
        q = quotes.get(r["pair"]) if not r.get("gecko") else None
        if r.get("gecko"):
            rows.append(_gecko_row(r))
            continue
        priced += 1
        rec = _recorded(r["pair"]) if old or q is None else None
        if rec:
            q = rec
            recorded_at.append(rec["at"])
        live = _live_price(r["pair"], q) if q else None
        if live:
            price, pct, src = live
        elif q:
            price, pct, src = q["price"], q["change_pct"], "fmp"
            vendor = None if pct is None or pct <= -100 else price / (1.0 + pct / 100.0)
            opened = _day_open(r["pair"], price, pct)
            if opened and opened != vendor:
                pct = round((price - opened) / opened * 100.0, 4)
        else:
            price, pct, src = r.get("price"), None, ("coingecko_list" if r.get("price") is not None else None)
        idle = None if live else crypto_bars.old_since(r["pair"])       # not traded for an hour or more: no move of today
        rows.append({**({"last_trade_at": idle} if idle else {}), "rank": r["rank"], "pair": r["pair"], "symbol": r["symbol"], "name": r.get("name") or "",
                     "image": r.get("image"), "market_cap": r.get("market_cap"),
                     "volume_24h": r.get("volume_24h"), "price": price, "change_today_pct": None if idle else pct,
                     "price_source": src})
    if old and priced and len(recorded_at) == priced and None not in recorded_at:
        q_at = min(recorded_at)                   # every row is the record's: say its age, not the old batch's
    return {"rows": rows, "count": len(rows), "list_as_of": _list_as_of(),
            "quotes_as_of": None if q_at is None else float(q_at), "sources": SOURCES}


def _reset_for_tests() -> None:
    with _lock:
        _held.update({"quotes": None, "at": None, "failed_at": None, "inflight": False})
