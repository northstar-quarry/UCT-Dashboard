"""crypto_standin.py: bars-api answers a coin's PRICES while web restarts (the coins board, a header's quote, a list's rows).

WHY (2026-12-25, measured on production). A release restarts web for about 25 s. A coin's candles were already answered by
bars-api then (`routers/crypto.standin_answer`), but every price stopped: the board, the header and the list rows ask web
alone, and the candles here had no live price, so the newest one stood still.

HOW
  * THE PRICES are read from FMP by the same feed web runs (`crypto_fmp_live`), started by the first ask and ended by its
    own idle rule. `arm()` is what lets it run in this process: `CRYPTO_BARS_ENABLED` is web's switch and is not set here.
  * WHICH COINS, their rank, name, logo and market value are WEB'S OWN BOARD, copied while web is up (`_run`, every
    `KEEP_EVERY_S`, over the private network with the service bearer) and kept on disk. No CoinGecko call is made here (this
    server has no key). The list of pairs is copied the same way, so what web calls a stock is no coin here either.
  * THE DAY'S MOVE is measured from web's own opening price of the day when the copy is of today: for some smaller coins the
    vendor's quote describes the last 24 hours (`crypto_days`), and web had already put that right.
  * ⛔ ONE FEED FOR THE WHOLE SERVER. bars-api runs several processes; a follower hands every one of these asks to the leader
    (`bars_api_main._coin_here_or_by_leader`), so there is one read of FMP a second and one price, and answers here itself
    only when the leader gives none.

⛔ FOR THE EDGE ALONE: the route checks the tier secret before anything here runs, and the Worker asks only for a member whose
entitlement it verified (`edge/bars-edge-router/coins.js`).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time
import urllib.request
from typing import Dict, List, Optional

logger = logging.getLogger(__name__)

#: Web's board is copied this often, its list of pairs this often, and the first copy waits this long after a boot.
KEEP_EVERY_S = 600
PAIRS_EVERY_S = 3600
FIRST_AFTER_S = 45
#: After a copy that failed (web is restarting), the next try.
RETRY_S = 60
ASK_TIMEOUT_S = 20
#: A board with fewer coins than this is web still loading its own list, never the board.
MIN_ROWS = 20
#: How long an answer waits for the feed's first read of its coins (FMP answers in well under a second).
WAIT_S = 2.5
#: Coins one list ask may name (`crypto_fmp_live.MAX_LIST_PAIRS`).
MAX_ROWS = 250
KINDS = ("markets", "pairs", "quote", "rows")

_now = time.time
_held: Dict[str, Optional[dict]] = {"board": None, "pairs": None}      # {at, body} as web answered them
_loaded: Dict[str, float] = {}                                         # name -> the time of the file last read


def arm() -> None:
    """Coins are served by this process from now on: the feed may run and the pairs are known."""
    from api import crypto_bars
    crypto_bars.stand_in(True)
    crypto_bars._ensure_list()


# ── web's own answers, copied while it is up ────────────────────────────────────────────

def _path(name: str) -> str:
    from api import crypto_bars
    return os.path.join(crypto_bars._DISK_DIR, f"_standin_{name}.json")


def _web(path: str) -> dict:
    from api.bars_auth import bars_service_headers
    site = (os.environ.get("WEB_INTERNAL_URL") or "http://web.railway.internal:8080").rstrip("/")
    req = urllib.request.Request(site + path, headers={**bars_service_headers(), "User-Agent": "uct-coin-standin"})
    with urllib.request.urlopen(req, timeout=ASK_TIMEOUT_S) as r:
        return json.load(r)


def _usable(name: str, body) -> bool:
    rows = body.get("rows" if name == "board" else "pairs") if isinstance(body, dict) else None
    return isinstance(rows, list) and len(rows) >= MIN_ROWS and all(isinstance(r, dict) for r in rows)


def copy_from_web(name: str) -> bool:
    """One copy of web's `board` or `pairs` -> memory + disk. False: the copy held stays. Never raises."""
    try:
        body = _web("/api/crypto/markets" if name == "board" else "/api/crypto/pairs")
        if not _usable(name, body):
            return False
        got = {"at": _now(), "body": body}
        _held[name] = got
        path = _path(name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f"{path}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(got, fh, separators=(",", ":"))
        os.replace(tmp, path)
        return True
    except Exception as e:                        # noqa: BLE001 - web is restarting, or the disk is full: the old copy stands
        logger.info("[crypto_standin] copy of web's %s failed: %s", name, type(e).__name__)
        return False


def copy_of(name: str) -> Optional[dict]:
    """The newest copy ({at, body}): this process's own, or the leader's file when that is newer."""
    path = _path(name)
    try:
        at = os.stat(path).st_mtime
        if _loaded.get(name) != at:
            with open(path, "r", encoding="utf-8") as fh:
                got = json.load(fh)
            _loaded[name] = at
            if _usable(name, got.get("body")) and got["at"] >= ((_held[name] or {}).get("at") or 0):
                _held[name] = got
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        pass
    return _held[name]


def _run(stop=None) -> None:
    """The leader's thread: keep the two copies."""
    due = {"board": 0.0, "pairs": 0.0}
    time.sleep(FIRST_AFTER_S)
    arm()
    while stop is None or not stop():
        now = time.monotonic()
        for name, every in (("board", KEEP_EVERY_S), ("pairs", PAIRS_EVERY_S)):
            if now >= due[name]:
                due[name] = now + (every if copy_from_web(name) else RETRY_S)
        time.sleep(15)


def start() -> None:
    """Called once by bars-api's leader (or its single process)."""
    from api.services import bars_cpu_pin
    bars_cpu_pin.background_thread(_run, "crypto-standin-copy").start()


# ── the answers ─────────────────────────────────────────────────────────────────────────

def _listed() -> Optional[dict]:
    """{symbol: row} of web's copied list of pairs, or None while there is none."""
    listed = copy_of("pairs")
    if not listed:
        return None
    if listed.get("names") is None:
        listed["names"] = {str(r.get("symbol")): r for r in listed["body"]["pairs"]}
    return listed["names"]


def web_only(symbol) -> bool:
    """A coin of CoinGecko's (`crypto_gecko`): web alone has its prices and candles. ⛔ Never answered here: FMP has none of it,
    or another coin under the same ticker (AEROUSD)."""
    from api import crypto_bars as cb
    return ((_listed() or {}).get(cb.normalize(symbol)) or {}).get("source") == "CoinGecko"


def _coin(symbol) -> Optional[str]:
    """The pair, when web lists it and this server can price it (no copy yet: when this server knows it as one), else None."""
    from api import crypto_bars as cb
    pair = cb.normalize(symbol)
    names = _listed()
    if names is not None:
        return pair if pair in names and cb.is_pair(pair) and not web_only(pair) else None
    return pair if cb.is_pair(pair) else None


def _day(t) -> int:
    return int(float(t)) // 86400


def open_of(pair: str, now: Optional[float] = None) -> Optional[float]:
    """The price web measured today's move of `pair` from, or None: not on the board, or the copy is of another day."""
    got = copy_of("board")
    if not got:
        return None
    as_of = got["body"].get("quotes_as_of")
    if not as_of or _day(as_of) != _day(_now() if now is None else now):
        return None
    if got.get("opens") is None:
        got["opens"] = {r.get("pair"): r["price"] / (1.0 + r["change_today_pct"] / 100.0) for r in got["body"]["rows"]
                        if r.get("price") and r.get("change_today_pct") is not None and r["change_today_pct"] > -100
                        and r.get("price_source") != "coingecko_list"}
    return got["opens"].get(pair)


def with_web_open(pair: str, q: dict) -> dict:
    """The quote `q` with the day's move measured from the price web measures it from (yesterday's close as its daily chart
    draws it), and web's open where the vendor's is another span's."""
    from api.services import crypto_days
    price, opened = q.get("price"), open_of(pair)
    if not price or not opened:
        return q
    own = q.get("open") or q.get("prev_close")
    return {**q, "open": opened if own is None or crypto_days._off(own, opened) else q.get("open"), "prev_close": opened,
            "change": price - opened, "change_pct": (price - opened) / opened * 100.0}


async def _priced(pairs: List[str]) -> None:
    """Wait (bounded) until the feed has read these coins once since they were asked for."""
    from api.services import crypto_fmp_live as live
    end = time.monotonic() + WAIT_S
    while time.monotonic() < end and not live.read_since_asked(pairs):
        await asyncio.sleep(0.03)


def _quote_held(pair: str) -> dict:
    """The feed's newest quote of a list coin: never a read of its own (a board would start two hundred)."""
    from api import crypto_bars as cb
    return cb._utc_day(pair, cb._with_live_price(pair, cb._fmp_quote(pair, wait=False, kick=False)))


async def board() -> Optional[dict]:
    """Web's board, priced now. A coin the feed has no live price for keeps web's last price, and then the board's own
    time is that copy's: an old price is never shown as a new one. None: web's board was never copied."""
    from api.services import crypto_fmp_live as live
    got = copy_of("board")
    if not got:
        return None
    pairs = [r["pair"] for r in got["body"]["rows"] if r.get("pair") and not web_only(r["pair"])]
    live.watch_list(pairs)
    await _priced(pairs)
    import anyio
    return await anyio.to_thread.run_sync(_priced_board, got["body"])       # two hundred coins: never on the serving loop


def _priced_board(body: dict) -> dict:
    from api import crypto_bars as cb
    rows, ages, asked = [], [], 0
    for r in body["rows"]:
        if web_only(r.get("pair")):               # web's last price of it, and said to be no live one
            rows.append({**r, "price_source": "coingecko_list"})
            continue
        asked += 1
        now_row = cb.live_now(r.get("pair"))
        q = _quote_held(r["pair"]) if now_row else {}
        if q.get("price"):
            pct = q.get("change_pct")
            r = {**r, "price": q["price"], "change_today_pct": None if pct is None else round(pct, 4), "price_source": "fmp_live"}
            ages.append(float(now_row["received_at"]))
        rows.append(r)
    whole = bool(rows) and len(ages) == asked
    return {**body, "rows": rows, "count": len(rows), "quotes_as_of": min(ages) if whole else body.get("quotes_as_of")}


async def list_rows(symbols: List[str]) -> dict:
    """{pair: row} as `/api/live-prices` writes a coin's row, for the coins the feed has a price of."""
    from api.services import crypto_fmp_live as live
    from api.services.crypto_rows import pair_row
    from api import crypto_bars as cb
    named = {cb.asked(s): p for s in symbols[:MAX_ROWS] if (p := _coin(s))}       # the name a list wrote -> its pair
    pairs = list(dict.fromkeys(named.values()))
    if not pairs:
        return {}
    live.watch_list(pairs)
    await _priced(pairs)
    import anyio
    out = await anyio.to_thread.run_sync(lambda: {p: pair_row(_quote_held(p)) for p in pairs})
    return {s: out[p] for s, p in named.items() if out[p] is not None}


async def answer(kind: str, symbol: str = "", tickers: str = ""):
    """(HTTP status, body) for one price ask. A 503 or a 404 here is no answer: the edge hands over web's own."""
    from api import crypto_bars as cb
    arm()
    if kind == "markets":
        got = await board()
        return (200, got) if got else (503, {"detail": "no copy of the board yet"})
    if kind == "rows":
        return 200, await list_rows([t for t in tickers.split(",") if t.strip()])
    if symbol.strip() and web_only(symbol):
        return 503, {"detail": "web alone has this coin"}
    pair = _coin(symbol)
    if kind == "pairs" and symbol.strip():
        listed = _listed()
        if pair is None and listed is None:
            return 503, {"detail": "no copy of the pairs yet"}
        row = (listed.get(pair) if listed is not None else None) if pair else None
        return 200, {"pairs": [{**row, "symbol": cb.asked(symbol)}] if row else (cb.pairs_public(symbol) if pair else []),
                     "source": cb.SOURCE}
    if kind == "quote" and pair:
        import anyio
        cb._live_watch(pair)
        await _priced([pair])
        return 200, await anyio.to_thread.run_sync(cb.quote, symbol)
    return 404, {"detail": "Not found"}


def _reset_for_tests() -> None:
    _held.update({"board": None, "pairs": None})
    _loaded.clear()
