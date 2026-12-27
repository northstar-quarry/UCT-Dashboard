"""crypto_gecko.py: the coins FMP does not carry, from CoinGecko (Aster, Pump.fun, Plasma, Aerodrome ... about 110 of them).

WHY (owner, 2026-12-27: "lets do it all"). FMP has no price of about 110 of the 500 biggest coins, so they had no chart; and a
dozen of its tickers are another, tiny coin (AEROUSD was not Aerodrome). CoinGecko prices all of them on the plan already paid.

HOW
  * WHICH (`choose`, once a day after the top list is read): a coin of the top 500 with no FMP pair, that trades, and is no
    stablecoin, fund, tokenized stock or wrapped copy of another coin (CoinGecko's own categories; a category that cannot be read
    adds nothing that day). A ticker FMP uses for a tiny coin goes to the well-known one, unless a member has the tiny one in a
    list or an alert. A coin once added stays: a saved list never loses its row.
  * THE REST OF THE SITE SEES A PAIR. Its row joins `crypto_bars`' list of pairs with its coin id (`gecko`), its prices go
    where FMP's go (`crypto_fmp_live.record`, `crypto_bars._quotes`), its candles into the same files. ⛔ No FMP read ever
    names one of these pairs: FMP would answer with its own coin of that ticker.
  * PRICES: one call prices all of them (1 credit). Every `VIEW_S` while somebody looks at a chart of one, slower for a list or
    an alert, every `QUIET_S` otherwise, and slower as the day's credits run down (`pace`).
  * CANDLES: CoinGecko's own, 180 days of days, 90 days of hours, a day of half hours. Under that it has only a price every five
    minutes: the 5 and 15 minute candles are made of those and of what was read here; the 1 minute ones only of the latter.
    Volume is left empty: CoinGecko has none per candle.
⛔ The web leader alone reads (`start`). A follower names what it wants (`crypto_mirror`). bars-api has none of these coins and
hands them back to web (`crypto_standin.web_only`).
"""
from __future__ import annotations

import datetime as _dt
import json
import logging
import os
import re
import threading
import time
from typing import Dict, List, Optional

logger = logging.getLogger(__name__)

SOURCE = "CoinGecko"
DAY_S = 86400
#: Seconds between two reads of all the prices, by who is looking.
VIEW_S, LIST_S, ALERT_S, QUIET_S = 10.0, 30.0, 90.0, 300.0
_WANT_S = {"chart": VIEW_S, "list": LIST_S, "alert": ALERT_S}
#: Nobody asked for this long: not looked at any more (the alert checks come by turns, so theirs is longer).
IDLE_S, ALERT_IDLE_S = 45.0, 240.0
#: A read is never closer than this to the last one.
MIN_GAP_S = 9.0
#: However long the day is looked at, a read every `SLOW_S` until 00:00 UTC stays paid for; what is spare beyond that buys the
#: faster ones: (more than this many calls spare, no faster than this).
SLOW_S = 60.0
TIERS = ((250, VIEW_S), (100, 20.0), (0, 40.0))
#: Credits a day kept back for the candles and the quiet reads.
KEPT_FOR_CANDLES = 300
#: A price received within this long is live.
FRESH_S = 75.0
#: The page reads a live one this often: the price behind it moves every ten seconds at best.
POLL_MS = 3000
MAX_COINS = 200
#: Traded this much in a day (dollars) to be added; and to take a ticker from a coin of FMP's that trades under a tenth of it.
TRADED_USD, KNOWN_USD, TINY_SHARE = 250_000.0, 1_000_000.0, 0.1
CHOOSE_RETRY_S = 3 * 3600
#: CoinGecko's categories that are no coin of their own.
SKIP_CATEGORIES = ("stablecoins", "wrapped-tokens", "bridged-tokens", "liquid-staking-tokens", "liquid-restaking-tokens",
                   "yield-bearing-tokens", "synthetic-dollar", "lp-tokens", "tokenized-products", "tokenized-stock",
                   "tokenized-commodities", "tokenized-treasuries")
#: ... and coins no category names: a yield fund's share.
SKIP_IDS = frozenset(("onyc",))
#: Two characters of ticker or more: "SUSD" (Sonic's S) reads as a stock's symbol everywhere on the site.
_TICKER = re.compile(r"[A-Z0-9]{2,15}\Z")
#: A candle copy is read again after this (seconds); the daily one once the day that ended is out (`DAY_OUT_S` after 00:00 UTC).
TTL_S = {"1": 60.0, "5": 600.0, "15": 600.0, "30": 1800.0, "60": 1800.0}
DAY_OUT_S = 2100
RETRY_S = 600.0
PRELOAD_EVERY_S = 4.0
PRELOAD_RETRY_S = 6 * 3600
#: Two of our own readings this far apart leave a hole a minute can hide in; and one a day's high or low can.
MINUTE_HOLE_S, DAY_HOLE_S = 45.0, 330.0
JOURNAL_EVERY_S = 55.0

_now = time.time
_lock = threading.Lock()
_read_lock = threading.Lock()
_wake = threading.Event()
_stop = threading.Event()
_coins: Dict[str, dict] = {}                      # pair -> {id, name, base, over}
_asked: Dict[str, Dict[str, float]] = {k: {} for k in _WANT_S}      # who looks -> {pair: when last}
_first: Dict[str, float] = {}                     # pair -> when this looking began
_preload_failed: Dict[str, float] = {}
_state: Dict[str, object] = {"started": False, "loaded": False, "chosen_at": None, "chosen_from": None, "choose_failed_at": None,
                             "read_at": None, "tried_at": None, "reads": 0, "failures": 0, "last_error": None,
                             "kept_for_saved": [], "journal_at": 0.0, "preload_at": 0.0}


# ── which coins ─────────────────────────────────────────────────────────────────────────

def _path(name: str) -> str:
    from api import crypto_bars
    return os.path.join(crypto_bars._DISK_DIR, name)


def _load() -> None:
    if _state["loaded"]:
        return
    _state["loaded"] = True
    try:
        with open(_path("_gecko_coins.json"), "r", encoding="utf-8") as fh:
            got = json.load(fh)
        coins = {p: c for p, c in got["coins"].items() if isinstance(c, dict) and c.get("id")}
    except FileNotFoundError:
        return
    except Exception as e:                        # noqa: BLE001 - chosen again with the next top list
        logger.warning("[crypto_gecko] coin file unreadable: %s", type(e).__name__)
        return
    with _lock:
        _coins.update(coins)
        _state["chosen_at"], _state["chosen_from"] = got.get("chosen_at"), got.get("chosen_from")


def _save() -> None:
    with _lock:
        body = {"chosen_at": _state["chosen_at"], "chosen_from": _state["chosen_from"], "coins": dict(_coins)}
    path = _path("_gecko_coins.json")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".tmp", "w", encoding="utf-8") as fh:
        json.dump(body, fh, separators=(",", ":"))
    os.replace(path + ".tmp", path)


def with_coins(rows: Dict[str, dict]) -> Dict[str, dict]:
    """FMP's list of pairs with these coins in it. One FMP has begun to list itself, under the same name, is FMP's again."""
    from api.services import crypto_live
    _load()
    with _lock:
        coins = dict(_coins)
    out, back = dict(rows), []
    for pair, c in coins.items():
        if pair in rows and not rows[pair].get("gecko") and not c.get("over") and crypto_live.names_agree(rows[pair]["name"], c["name"]):
            back.append(pair)
            continue
        out[pair] = {"name": c["name"], "base": c["base"], "quote": "USD", "gecko": c["id"]}
    if back:
        with _lock:
            for pair in back:
                _coins.pop(pair, None)
        _save()
        for pair in back:
            _forget(pair)
        logger.info("[crypto_gecko] FMP lists them now: %s", ", ".join(back))
    return out


def _forget(pair: str) -> None:
    """Every copy held of the coin that had this ticker before: its candles are another coin's now (they are read again)."""
    from api import crypto_bars as cb
    from api.services import crypto_fmp_live as live
    keys = [pair] + [cb._ikey(pair, tf) for tf in cb.INTRADAY]
    with cb._lock:
        for k in keys:
            cb._held.pop(k, None)
            cb._packed.pop(k, None)
        cb._quotes.pop(pair, None)
    for k in keys:
        cb._failed_at.pop(k, None)
        cb._deep_floor.pop(k, None)
        for path in (cb._key_path(k), cb._packed_path(k)):
            try:
                os.remove(path)
            except OSError:
                pass
    live.forget(pair)


def _saved_by_members(pairs: List[str]) -> set:
    """The ones of `pairs` that stand in a member's list or an armed alert. A question that fails says all of them do."""
    if not pairs:
        return set()
    marks = ",".join("?" * len(pairs))
    found = set()
    try:
        from api.services import indicator_alert_service as ias
        from api.services.auth_db import get_connection
        for conn, sqls in ((get_connection(), ("SELECT DISTINCT sym FROM watchlist_items WHERE UPPER(sym) IN (%s)",
                                               "SELECT DISTINCT sym FROM watchlist_alerts WHERE is_active = 1 AND UPPER(sym) IN (%s)",
                                               "SELECT DISTINCT sym FROM ticker_tags WHERE UPPER(sym) IN (%s)")),
                           (ias._conn(), ("SELECT DISTINCT sym FROM indicator_alerts WHERE active = 1 AND UPPER(sym) IN (%s)",))):
            try:
                for sql in sqls:
                    found |= {str(r[0]).upper() for r in conn.execute(sql % marks, pairs).fetchall()}
            finally:
                conn.close()
    except Exception as e:                        # noqa: BLE001 - not known to be free: left as it is
        logger.warning("[crypto_gecko] could not ask which are saved: %s", type(e).__name__)
        return set(pairs)
    return found


def pick(rows: List[dict], missing: Dict[str, str], skip: set, activity: Dict[str, dict]) -> Dict[str, dict]:
    """{pair: coin} to add, from the top list's `rows` (biggest first). `missing` = {coin id: why it has no FMP pair}."""
    from api import crypto_bars
    out: Dict[str, dict] = {}
    for r in rows:
        why, base, vol = missing.get(r["id"]), r["symbol"], r.get("volume_24h") or 0.0
        pair = base + "USD"
        if (why is None or r["id"] in skip or r["id"] in SKIP_IDS or not _TICKER.match(base) or pair in out or vol < TRADED_USD
                or not r.get("price") or pair in crypto_bars.PAIRS or pair in crypto_bars._NEW_NAMES
                or crypto_bars._is_site_ticker(pair)):
            continue
        over = why in ("name_differs", "price_differs")
        if not over and why != "no_fmp_pair":     # "pair_taken": a bigger coin of the top list has it
            continue
        if over:
            theirs = activity.get(pair) or {}
            price = theirs.get("price") or 0.0
            same = price > 0 and max(price / r["price"], r["price"] / price) <= 1.25
            traded = (theirs.get("volume") or 0.0) * max(1.0, price)          # (FMP's volume read the larger way: coins or dollars)
            if vol < KNOWN_USD or same or traded > TINY_SHARE * vol:
                continue                          # the same coin, or one people know under this ticker: FMP's stays
        out[pair] = {"id": r["id"], "name": r["name"] or base, "base": base, "over": over}
    return out


def choose() -> bool:
    """Add the coins of the newest top list. False: a vendor read failed, nothing was added (asked again later)."""
    from api import crypto_bars
    from api.services import coingecko
    from api.services import crypto_markets as cm
    _load()
    with cm._lock:
        rows, at, activity = list(cm._top["rows"] or []), cm._top["saved_at"], dict(cm._act["rows"] or {})
    if not rows or not activity or not crypto_bars._listed:
        return False
    skip: set = set()
    try:
        for cat in SKIP_CATEGORIES:
            skip |= {r.get("id") for r in coingecko.get_category(cat)}
    except Exception as e:                        # noqa: BLE001 - without it a dollar token would be added as a coin
        logger.warning("[crypto_gecko] categories not read: %s", type(e).__name__)
        _state["choose_failed_at"] = _now()
        return False
    got = pick(rows, {u["id"]: u["why"] for u in cm.mapping()["unmatched"]}, skip, activity)
    with _lock:
        held = dict(_coins)
    new = {p: c for p, c in got.items() if p not in held}
    saved = _saved_by_members(sorted(p for p, c in new.items() if c["over"]))
    new = {p: c for p, c in new.items() if p not in saved}
    new = dict(list(new.items())[:max(0, MAX_COINS - len(held))])
    taken = [p for p in new if p in crypto_bars._listed]
    with _lock:
        _coins.update(new)
        _state.update({"chosen_at": _now(), "chosen_from": at, "choose_failed_at": None, "kept_for_saved": sorted(saved)})
    _save()
    crypto_bars.relist()
    for p in taken:                               # after: from here on no FMP read can bring the other coin back
        _forget(p)
    logger.info("[crypto_gecko] %d coins, new: %s; left to FMP, a member saved it: %s", len(held) + len(new),
                ", ".join(new) or "none", ", ".join(sorted(saved)) or "none")
    return True


def _choose_due(now: float) -> bool:
    from api.services import crypto_markets as cm
    failed = _state["choose_failed_at"]
    if failed is not None and now - float(failed) < CHOOSE_RETRY_S:
        return False
    with cm._lock:
        return cm._top["saved_at"] is not None and cm._act["saved_at"] is not None and cm._top["saved_at"] != _state["chosen_from"]


# ── who is looking, and how often the prices are read ───────────────────────────────────

def on() -> bool:
    from api import crypto_bars
    from api.services import coingecko
    return coingecko.is_configured() and crypto_bars.enabled()


def watch(pair: str, who: str = "chart") -> bool:
    """Somebody looks at `pair` (a chart, a list row, an armed alert). True: it will be priced."""
    if not on():
        return False
    now = _now()
    with _lock:
        mine = _asked[who]
        if now - mine.get(pair, 0.0) > IDLE_S:
            _wake.set()
            if who == "chart":
                _first[pair] = now
        mine[pair] = now
    return True


def _looked_at(now: float) -> Dict[str, set]:
    with _lock:
        for who, mine in _asked.items():
            for p in [p for p, at in mine.items() if now - at > (ALERT_IDLE_S if who == "alert" else IDLE_S)]:
                del mine[p]
        return {who: set(mine) for who, mine in _asked.items()}


def pace(now: float) -> float:
    """Seconds between two reads right now."""
    from api.services import coingecko
    wants = [_WANT_S[who] for who, pairs in _looked_at(now).items() if pairs]
    if not wants:
        return QUIET_S
    rest = DAY_S - now % DAY_S
    spare = coingecko.coin_calls_left(now) - KEPT_FOR_CANDLES * rest / DAY_S - rest / SLOW_S
    floor = next((s for calls, s in TIERS if spare > calls), SLOW_S)
    return max(min(wants), floor)


def held_for() -> float:
    """How long a held quote counts as fresh: until a read at the pace of now should have replaced it."""
    return max(FRESH_S, 1.5 * pace(_now()))


def connecting(pair: str) -> bool:
    """Is this coin's first live price on its way (a chart just opened)?"""
    from api.services import crypto_fmp_live as live
    with _lock:
        first = _first.get(pair)
    return first is not None and _now() - first <= 10.0 and live.latest(pair) is None


# ── one read ────────────────────────────────────────────────────────────────────────────

def read_prices() -> bool:
    """One call for every coin -> prices, held quotes, the followers, the journal."""
    from api import crypto_bars as cb
    from api.services import coingecko, crypto_mirror
    from api.services import crypto_fmp_live as live
    with _lock:
        ids = {c["id"]: p for p, c in _coins.items()}
        _state["tried_at"] = _now()
    if not ids:
        return False
    try:
        raw = coingecko.get_coin_prices(sorted(ids))
    except Exception as e:                        # noqa: BLE001 - type only, never the text
        with _lock:
            _state["failures"] = int(_state["failures"]) + 1
            _state["last_error"] = type(e).__name__
        return False
    rcv, kept = _now(), []
    for cid, pair in ids.items():
        row = raw.get(cid)
        price, at = (cb._num(row.get(k)) for k in ("usd", "last_updated_at")) if isinstance(row, dict) else (None, None)
        if not price or price <= 0 or not at:
            continue
        live.record(pair, price, at, None, rcv)
        cb.accept_quote(pair, _day_row(pair, price, at, rcv), rcv)
        kept.append([pair, at, price, None])
    with _lock:
        _state["reads"] = int(_state["reads"]) + 1
        _state["read_at"], _state["last_error"] = rcv, None if kept else "NoRows"
    if not kept:
        return False
    looked = set().union(*_looked_at(rcv).values())
    crypto_mirror.publish(rcv, kept, [k[0] for k in kept if k[0] in looked])
    _journal(rcv, kept)
    return True


def read_now(pair: str) -> Optional[dict]:
    """The held quote of `pair`, after a read when the last one is older than the pace allows."""
    from api import crypto_bars as cb
    with _read_lock:
        now, last = _now(), _state["tried_at"]
        if last is None or now - float(last) >= max(MIN_GAP_S, pace(now)):
            read_prices()
    with cb._lock:
        return cb._quotes.get(pair)


def _hours_today(pair: str, now: float) -> Optional[List[dict]]:
    """The finished hours of the UTC day held for `pair`, from 00:00 with none missing (at least one), else None."""
    from api.services import crypto_days
    start = int(now) - int(now) % DAY_S
    rows = [b for b in (crypto_days._copy(pair, "60", 25) or {}).get("series") or [] if b["t"] >= start]
    whole = rows and all(b["t"] == start + 3600 * i for i, b in enumerate(rows))
    return rows if whole else None


def _day_row(pair: str, price: float, at: float, now: float) -> dict:
    """The row FMP would have sent. The day opens where yesterday's candle closed; its high and low are told only when the hours
    held and our own readings leave no hole since 00:00 UTC. CoinGecko's own 24-hour change is not a day's and is not used."""
    from api.services import crypto_days
    from api.services import crypto_fmp_live as live
    row = {"symbol": pair, "price": price, "timestamp": at}
    start = int(now) - int(now) % DAY_S
    hours = _hours_today(pair, now)
    opened = _close_before(pair, start) or (hours[0]["o"] if hours else None)
    if opened is None:
        ended = crypto_days.ended(pair, start - DAY_S)
        opened = ended["c"] if ended else None
    if opened:
        row.update(open=opened, previousClose=opened, change=price - opened, changePercentage=(price - opened) / opened * 100.0)
    since = hours[-1]["t"] + 3600 if hours else start
    ticks = live.ticks(pair, float(since))
    times = [float(since)] + [t for t, _p in ticks] + [now]
    if opened and all(b - a <= DAY_HOLE_S for a, b in zip(times, times[1:])):
        pxs = [p for _t, p in ticks] + [price]
        row.update(dayHigh=max([opened, *pxs, *(b["h"] for b in hours or ())]), dayLow=min([opened, *pxs, *(b["l"] for b in hours or ())]))
    return row


def _close_before(pair: str, start: int) -> Optional[float]:
    """Where the daily candle that ended at `start` closed, when it is held."""
    from api import crypto_bars as cb
    e = cb._entry(pair)
    return next((b["c"] for b in reversed((e or {}).get("series") or []) if b["t"] == start - DAY_S), None)


# ── what a restart reads back ───────────────────────────────────────────────────────────

def _journal(received: float, kept: List[list]) -> None:
    if received - float(_state["journal_at"]) < JOURNAL_EVERY_S:
        return
    _state["journal_at"] = received
    seg = int(received) // 3600
    root = _path("_gecko_ticks")
    try:
        os.makedirs(root, exist_ok=True)
        with open(os.path.join(root, f"{seg}.jsonl"), "a", encoding="utf-8") as fh:
            fh.write(json.dumps([round(received, 3), kept], separators=(",", ":")) + "\n")
        for name in os.listdir(root):
            stem = name.split(".")[0]
            if stem.isdigit() and int(stem) < seg - 2:
                os.remove(os.path.join(root, name))
    except Exception as e:                        # noqa: BLE001 - memory still holds it
        logger.warning("[crypto_gecko] journal write failed: %s", type(e).__name__)


def replay() -> int:
    from api.services import crypto_fmp_live as live
    now, by_pair, reads = _now(), {}, 0
    for seg in range(int(now) // 3600 - 2, int(now) // 3600 + 1):
        try:
            with open(os.path.join(_path("_gecko_ticks"), f"{seg}.jsonl"), "r", encoding="utf-8") as fh:
                lines = fh.readlines()
        except OSError:
            continue
        for line in lines:
            try:
                rcv, kept = json.loads(line)
                rows = [(str(p), float(at), float(px)) for p, at, px, _v in kept if p in _coins]
            except (ValueError, TypeError):
                continue                          # a line cut short by the restart
            for p, at, px in rows:
                by_pair.setdefault(p, []).append((at, px, None, float(rcv)))
            reads += 1
    for p, rows in by_pair.items():
        live.seed_ticks(p, rows)
    return reads


# ── candles ─────────────────────────────────────────────────────────────────────────────

def ttl(key: str, saved_at, now: float) -> float:
    """How old the copy of `key` (`ASTERUSD`, `ASTERUSD@60`) may get."""
    tf = key.partition("@")[2]
    if tf:
        return TTL_S.get(tf, 1800.0)
    out = now - now % DAY_S + DAY_OUT_S
    out = out if now >= out else out - DAY_S
    return 0.0 if saved_at is not None and float(saved_at) < out else float(DAY_S)


def _candles(raw, step: int, now: float) -> Dict[int, dict]:
    """CoinGecko's `[[close time in ms, o, h, l, c]]` -> {start: bar}, the finished ones that hold together."""
    from api import crypto_bars as cb
    out: Dict[int, dict] = {}
    for r in raw if isinstance(raw, list) else []:
        if not isinstance(r, list) or len(r) < 5:
            continue
        end, o, h, l, c = (cb._num(x) for x in r[:5])
        if None in (end, o, h, l, c) or min(o, h, l, c) <= 0 or h < max(o, c) or l > min(o, c):
            continue
        end = int(end) // 1000
        if end % step or end > now:               # the one still open is stamped with the moment it was read
            continue
        out[end - step] = {"t": end - step, "o": o, "h": h, "l": l, "c": c, "v": 0.0}
    return out


def read_days(pair: str) -> Optional[Dict[_dt.date, dict]]:
    from api import crypto_bars as cb
    from api.services import coingecko
    try:
        rows = _candles(coingecko.get_ohlc(_coins[pair]["id"], 180, "daily"), DAY_S, _now())
    except Exception as e:                        # noqa: BLE001 - recorded, the copy held stays
        logger.warning("[crypto_gecko] daily %s failed: %s", pair, type(e).__name__)
        return None
    return {cb._date_of(t): b for t, b in rows.items()}


def _from_prices(prices: List[tuple], step: int, hole_s: float) -> Dict[int, dict]:
    """Candles of `step` seconds from [(time, price)], oldest first. Each opens at the price before it when that was heard within
    `hole_s`. The newest is still open; an older one that two readings further apart than `hole_s` reach into is left out."""
    out: Dict[int, dict] = {}
    holed = set()
    last = None
    for t, p in prices:
        b = int(t) - int(t) % step
        near = last is not None and t - last[0] <= hole_s
        if not near:                              # nobody listened between the two: neither one's candle is whole
            if last is not None:
                holed.add(int(last[0]) - int(last[0]) % step)
            if last is not None or t - b > hole_s:
                holed.add(b)
        if b not in out:
            o = last[1] if near else p
            out[b] = {"t": b, "o": o, "h": max(o, p), "l": min(o, p), "c": p, "v": 0.0}
        else:
            out[b].update(h=max(out[b]["h"], p), l=min(out[b]["l"], p), c=p)
        last = (t, p)
    newest = max(out, default=0)
    return {b: bar for b, bar in out.items() if b == newest or b not in holed}


def read_candles(pair: str, tf: str) -> Optional[Dict[int, dict]]:
    """The newest intraday candles of `pair`: {start: bar}, or None when CoinGecko did not answer."""
    from api import crypto_bars as cb
    from api.services import coingecko
    from api.services import crypto_fmp_live as live
    step, now = cb.INTRADAY[tf][1], _now()
    try:
        cid = _coins[pair]["id"]
        if tf == "60":
            return _candles(coingecko.get_ohlc(cid, 90, "hourly"), step, now)
        if tf == "30":
            return _candles(coingecko.get_ohlc(cid, 1), step, now)
        own = live.ticks(pair, 0.0)
        if tf == "1":
            if not own:
                read_now(pair)
                own = live.ticks(pair, 0.0)
            return _from_prices(own, step, MINUTE_HOLE_S)
        raw = coingecko.get_day_prices(cid)
        prices = [(t / 1000.0, float(p)) for t, p in raw if cb._num(t) and cb._num(p) and p > 0]
        both = sorted(prices + [(t, p) for t, p in own if prices and t > prices[0][0]])
        return _from_prices(both, step, 1.5 * 300)
    except Exception as e:                        # noqa: BLE001 - recorded, the copy held stays
        logger.warning("[crypto_gecko] %s %s failed: %s", tf, pair, type(e).__name__)
        return None


def merge(series: List[dict], new: Dict[int, dict], tf: str, cap: int) -> List[dict]:
    """The held candles with a newer read laid over them. Under half an hour both were made of prices somebody read, so a candle
    keeps the widest range of the two; the minutes nobody recorded stay missing."""
    by_t = {b["t"]: b for b in series}
    for t, b in new.items():
        was = by_t.get(t) if tf in ("1", "5", "15") else None
        by_t[t] = {**b, "h": max(b["h"], was["h"]), "l": min(b["l"], was["l"])} if was else b
    return [by_t[t] for t in sorted(by_t)][-cap:]


# ── the thread ──────────────────────────────────────────────────────────────────────────

def _preload(now: float) -> Optional[str]:
    """One coin whose daily candles are due, so a first chart waits on nobody."""
    from api import crypto_bars as cb
    if now - float(_state["preload_at"]) < PRELOAD_EVERY_S:
        return None
    with _lock:
        pairs = list(_coins)
    for p in pairs:
        at = cb.disk_saved_at(p, "D")
        if now - _preload_failed.get(p, 0.0) < PRELOAD_RETRY_S or (at is not None and now - at <= ttl(p, at, now)):
            continue
        _state["preload_at"] = now
        if cb.preload_daily(p) == "failed":
            _preload_failed[p] = now
        return p
    return None


def turn() -> float:
    """One turn of the thread. How long to wait for the next."""
    from api import crypto_bars
    from api.services import crypto_markets
    if not on():
        return 30.0
    crypto_markets.ensure()
    crypto_bars._ensure_list()
    now = _now()
    if _choose_due(now):
        choose()
    with _read_lock:
        last = _state["tried_at"]
        if last is None or now - float(last) >= max(MIN_GAP_S, pace(now)):
            read_prices()
    _preload(now)
    return 1.0


def _loop() -> None:
    _load()
    try:
        replay()
    except Exception as e:                        # noqa: BLE001 - it reads from now on
        logger.warning("[crypto_gecko] replay failed: %s", type(e).__name__)
    while not _stop.is_set():
        try:
            wait = turn()
        except Exception as e:                    # noqa: BLE001 - the thread never dies of one turn
            logger.warning("[crypto_gecko] turn raised %s", type(e).__name__)
            wait = 10.0
        _wake.wait(wait)
        _wake.clear()


def start() -> bool:
    """Start the one thread (the web leader, or the only process). True when this call started it."""
    from api.services import crypto_mirror
    if crypto_mirror.on_follower():
        return False
    with _lock:
        if _state["started"]:
            return False
        _state["started"] = True
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_loop), name="crypto-gecko", daemon=True).start()
    return True


def status() -> dict:
    """Counts, ages and names only."""
    now = _now()
    with _lock:
        out = {k: _state[k] for k in ("started", "reads", "failures", "last_error", "kept_for_saved")}
        out.update(coins=len(_coins), took_over=sorted(p for p, c in _coins.items() if c.get("over")))
        at, chosen = _state["read_at"], _state["chosen_at"]
    out["read_age_s"] = None if at is None else round(now - float(at), 1)
    out["chosen_age_s"] = None if chosen is None else round(now - float(chosen))
    out["pace_s"] = pace(now)
    return out


def _reset_for_tests() -> None:
    _stop.clear()
    _wake.clear()
    with _lock:
        for d in (_coins, _first, _preload_failed, *_asked.values()):
            d.clear()
        _state.update({"started": False, "loaded": False, "chosen_at": None, "chosen_from": None, "choose_failed_at": None,
                       "read_at": None, "tried_at": None, "reads": 0, "failures": 0, "last_error": None, "kept_for_saved": [],
                       "journal_at": 0.0, "preload_at": 0.0})
