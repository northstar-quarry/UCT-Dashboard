"""crypto_markets.py — which coins matter: CoinGecko's top coins by market value, mapped to FMP's pairs.

WHY (owner, 2026-12-05): preload the TOP 150 coins so their charts open at once, rank the symbol
search by market value instead of a hand-typed list, and stop the search offering ~2,000 pairs of
which most barely trade.

WHAT IT HOLDS, all in `<DATA_DIR>/crypto_bars_cache/` and read in the BACKGROUND only (never on a
request thread), only while `CRYPTO_BARS_ENABLED` is on:

  * THE TOP LIST (`_coingecko_top.json`): `TOP_PAGES` (2) CoinGecko `/coins/markets` calls a day
    (pages 1-2, 500 coins, biggest market value first; 1 REST credit each, counted against
    `coingecko.DAILY_CALL_CAP`; a failed page 2 keeps page 1;
    retried at most every `RETRY_S` after a miss). Needs the CoinGecko key. Each coin is mapped to
    its FMP pair by symbol AND name (`crypto_live.names_agree`, the rule the live stream uses;
    Bitcoin / Ether / Solana by their fixed coin ids); a coin with no pair is recorded with why
    (`unmatched()`). Exposed per matched pair: rank, market cap, 24h volume, 24h change, image URL,
    CoinGecko id. The `TOP_N` (250) biggest MATCHED coins are preloaded (`crypto_preload`); all held
    coins rank the search. (2026-12-05 live count: 91 of the top 150 coins and 129 of the top 250
    have an FMP pair, mostly stablecoins and tokenized funds missing; the 150th match is rank ~321,
    so one page could never fill 150.)
  * FMP'S ACTIVITY (`_fmp_activity.json`): ONE FMP `/stable/batch-crypto-quotes` call a day
    (every pair's price and volume at once). Used only to tell which pairs barely trade.

SEARCH HIDING (`hidden_pairs()`). A pair is hidden from the symbol search when BOTH:
  1. CoinGecko does not know it: its coin is not among CoinGecko's 1,000 biggest coins by symbol
     and name (the coin names list `crypto_live` already reads daily), and
  2. its activity is NEGLIGIBLE: FMP shows no positive price, or no 24h volume, or a 24h volume
     under `NEGLIGIBLE_USD` ($1,000) whether FMP's volume is read as dollars or as coins times the
     price (both readings must be under it, so the unit FMP uses cannot hide an active pair).
A hidden pair is still a pair: it charts by its exact symbol, and typing that exact symbol still
offers it in the search. With either list missing NOTHING is hidden (it fails open).

⛔ STOCKS NEVER COME HERE: only `crypto_bars` (search ranking, the pair list, health) and
`crypto_preload` call this module.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from typing import Dict, List, Optional, Set

logger = logging.getLogger(__name__)

#: How many of the biggest matched coins are preloaded and recorded. ⭐ (2026-12-23, production) 250, from 150: EVERY coin
#: on the coins board (201 that day). The 51 past the 150th opened in 284 ms (median), one in a second, one not at all,
#: against 83-92 ms for the coins kept ready. What bounds it is bytes: `crypto_recorder.DAY_BYTES`.
TOP_N = 250
#: The health report names the coins ranked inside this that have no chart here.
UNMATCHED_RANKS = 150
#: CoinGecko's largest page; `TOP_PAGES` of them are read (500 coins: 201 of them matched on 2026-12-23).
PER_PAGE = 250
TOP_PAGES = 2
#: The top list and the activity list are read again this often ...
TTL_S = 86400
#: ... and, after a miss, not sooner than this (at most 8 extra credits a day).
RETRY_S = 3 * 3600
#: A pair whose 24h volume is under this (both readings) trades negligibly.
NEGLIGIBLE_USD = 1_000.0
#: Fewer usable rows than this is a refusal or a stub, never the list.
MIN_ROWS = 50
FMP_TIMEOUT_S = 20
#: A same-named pair is ANOTHER COIN when the two vendors' prices, read within `TOGETHER_S` of each other, are more than
#: this many times apart, and the coin trades enough (`TRADED_USD` a day) for CoinGecko's price to be a current one.
#: (2026-12-25, all 204 coins of the board checked: 200 within 1.5%. AUTOUSD is not "Hastra AUTO" (1.37 times apart) and
#: CHEEMSUSD not "Cheems Token" (319 times); SWOP and VENOM differ because CoinGecko's price is days old, no volume.)
OTHER_COIN_X = 1.25
TOGETHER_S = 1800
TRADED_USD = 10_000.0

#: Pairs whose coin is known without matching names (the live feed's own table).
#: (2026-12-05) USDC and LEO join it: the same coins under other names (FMP "USD Coin" / CoinGecko
#: "USDC", FMP "UNUS SED LEO" / CoinGecko "LEO Token"), checked against both vendors' lists. Kept equal
#: to the other module's table (test_crypto_matching).
_FIXED = {"BTCUSD": "bitcoin", "ETHUSD": "ethereum", "SOLUSD": "solana",
          "USDCUSD": "usd-coin", "LEOUSD": "leo-token",
          # (2026-12-27) coins that changed their name or their ticker: each checked by coin id and by price that day
          "POLUSD": "polygon-ecosystem-token", "FETUSD": "fetch-ai", "SUNUSD": "sun-token", "GTUSD": "gatechain-token",
          "RNDRUSD": "render-token", "TONUSD": "the-open-network", "FTMUSD": "sonic-3"}
_PAIR_OF = {cid: pair for pair, cid in _FIXED.items()}

_now = time.time
_lock = threading.Lock()
_top: Dict[str, object] = {"rows": None, "saved_at": None, "failed_at": None, "inflight": False,
                           "loaded": False}
_act: Dict[str, object] = {"rows": None, "saved_at": None, "failed_at": None, "inflight": False,
                           "loaded": False}
_cache: Dict[str, object] = {"map_key": None, "map": None, "hide_key": None, "hidden": None}


# ── where ─────────────────────────────────────────────────────────────────────────────────

def _dir() -> str:
    from api import crypto_bars
    return crypto_bars._DISK_DIR


def _top_path() -> str:
    return os.path.join(_dir(), "_coingecko_top.json")


def _act_path() -> str:
    return os.path.join(_dir(), "_fmp_activity.json")


def _save(path: str, payload: dict) -> None:
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, separators=(",", ":"))
        os.replace(tmp, path)
    except Exception as e:                        # noqa: BLE001 - memory still holds it
        logger.warning("[crypto_markets] disk save failed: %s", type(e).__name__)


def _load(path: str):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return None
    except Exception as e:                        # noqa: BLE001 - an unreadable copy is no copy
        logger.warning("[crypto_markets] disk load failed: %s", type(e).__name__)
        return None


def _num(v) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if f == f and f not in (float("inf"), float("-inf")) else None


# ── the top list (CoinGecko) ───────────────────────────────────────────────────────────────

def _parse_markets(raw, offset: int = 0) -> List[dict]:
    """`/coins/markets` rows (biggest first) -> [{rank, id, symbol, name, image, market_cap,
    volume_24h, change_24h_pct, price}]. A row without an id or symbol is dropped. `rank` is
    CoinGecko's own market-cap rank, or the row's place (after `offset` earlier rows) when it sends none."""
    out = []
    for i, r in enumerate(raw if isinstance(raw, list) else []):
        if not isinstance(r, dict):
            continue
        cid, sym = r.get("id"), r.get("symbol")
        if not (isinstance(cid, str) and cid and isinstance(sym, str) and sym.strip()):
            continue
        rank = r.get("market_cap_rank")
        rank = int(rank) if isinstance(rank, int) and not isinstance(rank, bool) and rank > 0 else offset + i + 1
        img = r.get("image")
        out.append({"rank": rank, "id": cid, "symbol": sym.strip().upper(),
                    "name": r.get("name") if isinstance(r.get("name"), str) else "",
                    "image": img if isinstance(img, str) and img.startswith("https://") else None,
                    "market_cap": _num(r.get("market_cap")), "volume_24h": _num(r.get("total_volume")),
                    "change_24h_pct": _num(r.get("price_change_percentage_24h")),
                    "price": _num(r.get("current_price"))})
    return out


def refresh_top() -> bool:
    """`TOP_PAGES` `/coins/markets` reads (1 credit each) -> memory + disk. False when page 1 got
    nothing usable (the copy held stays); a failed later page keeps the pages before it."""
    from api.services import coingecko
    now = _now()
    rows: List[dict] = []
    for page in range(1, TOP_PAGES + 1):
        try:
            got = _parse_markets(coingecko.get_coins_markets(page, PER_PAGE, timeout=10), len(rows))
        except Exception as e:                    # noqa: BLE001 - recorded; the copy held stays
            logger.warning("[crypto_markets] top list page %d read failed: %s", page, type(e).__name__)
            break
        rows += got
        if len(got) < PER_PAGE:
            break
    if len(rows) < MIN_ROWS:
        with _lock:
            _top["failed_at"] = now
        return False
    with _lock:
        _top["rows"], _top["saved_at"], _top["failed_at"] = rows, now, None
    _save(_top_path(), {"saved_at": now, "rows": rows})
    m = mapping()
    logger.info("[crypto_markets] top list: %d coins, %d matched to an FMP pair (%d preloaded), "
                "unmatched: %s", len(rows), len(m["by_pair"]), len(top_pairs()),
                ", ".join(f"{u['symbol']}({u['why']})" for u in m["unmatched"][:25]))
    return True


# ── FMP's activity ─────────────────────────────────────────────────────────────────────────

def _parse_activity(raw) -> Dict[str, dict]:
    out: Dict[str, dict] = {}
    for r in raw if isinstance(raw, list) else []:
        if not isinstance(r, dict) or not isinstance(r.get("symbol"), str):
            continue
        sym = r["symbol"].strip().upper()
        if sym.endswith("USD"):
            out[sym] = {"price": _num(r.get("price")), "volume": _num(r.get("volume"))}
    return out


def refresh_activity() -> bool:
    """One FMP batch quote read -> memory + disk. False when it got nothing usable."""
    from api.services import fmp_client
    now = _now()
    try:
        rows = _parse_activity(fmp_client.get_crypto_quotes_batch(timeout=FMP_TIMEOUT_S).value)
    except Exception as e:                        # noqa: BLE001 - recorded; the copy held stays
        logger.warning("[crypto_markets] FMP activity read failed: %s", type(e).__name__)
        rows = {}
    if len(rows) < MIN_ROWS:
        with _lock:
            _act["failed_at"] = now
        return False
    with _lock:
        _act["rows"], _act["saved_at"], _act["failed_at"] = rows, now, None
    _save(_act_path(), {"saved_at": now, "rows": rows})
    return True


# ── keeping them (background only) ─────────────────────────────────────────────────────────

def _spawn(fn, name: str) -> None:
    """Run `fn` on a daemon thread off the serving CPU (tests replace this)."""
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(fn), name=name, daemon=True).start()


def _load_once(st: dict, path: str, key: str) -> None:
    if st["loaded"]:
        return
    st["loaded"] = True
    saved = _load(path)
    if isinstance(saved, dict) and isinstance(saved.get(key), (list, dict)) and saved[key]:
        with _lock:
            if st["rows"] is None:
                st["rows"], st["saved_at"] = saved[key], saved.get("saved_at")


def _due(st: dict, now: float) -> bool:
    saved, failed = st["saved_at"], st["failed_at"]
    if saved is not None and now - float(saved) < TTL_S:
        return False
    return failed is None or now - float(failed) >= RETRY_S


def _kick(st: dict, fn, name: str) -> None:
    with _lock:
        if st["inflight"]:
            return
        st["inflight"] = True

    def _job():
        try:
            fn()
        finally:
            with _lock:
                st["inflight"] = False
    try:
        _spawn(_job, name)
    except Exception:                             # noqa: BLE001
        with _lock:
            st["inflight"] = False


def _coingecko_on() -> bool:
    try:
        from api.services import coingecko
        return coingecko.is_configured()
    except Exception:                             # noqa: BLE001
        return False


def ensure() -> None:
    """Both lists from disk once; a background read of either when it is missing or a day old.
    Off (the pairs switch), nothing is read. Never a vendor wait on the calling thread."""
    from api import crypto_bars
    if not crypto_bars.enabled():
        return
    _load_once(_top, _top_path(), "rows")
    _load_once(_act, _act_path(), "rows")
    now = _now()
    if _coingecko_on():
        if _due(_top, now):
            _kick(_top, refresh_top, "crypto-markets-top")
        if _due(_act, now):                      # hiding needs CoinGecko too: no key, no read
            _kick(_act, refresh_activity, "crypto-markets-activity")


# ── the mapping ────────────────────────────────────────────────────────────────────────────

def _list_key():
    from api import crypto_bars
    return crypto_bars._list_state.get("saved_at"), len(crypto_bars._listed), crypto_bars._list_state.get("version")


def _another_coin(r: dict, act_row: Optional[dict]) -> bool:
    """Do the two vendors price `r`'s coin and its same-named pair as different coins (see `OTHER_COIN_X`)?"""
    ours, theirs = _num((act_row or {}).get("price")), _num(r.get("price"))
    if not ours or not theirs or ours <= 0 or theirs <= 0 or (_num(r.get("volume_24h")) or 0.0) < TRADED_USD:
        return False
    return max(ours / theirs, theirs / ours) > OTHER_COIN_X


def mapping() -> dict:
    """{"by_pair": {pair: row + {"pair"}}, "unmatched": [{rank, id, symbol, name, why}]} for the
    250 coins held (cached until either list changes). `why`: "no_fmp_pair" (FMP lists no such
    USD pair, or the site has a stock with that symbol), "name_differs" (FMP's pair is another coin),
    "price_differs" (its name agrees and its price says it is another coin)."""
    from api import crypto_bars
    with _lock:
        rows, act = _top["rows"], _act["rows"] or {}
        key = (_top["saved_at"], _act["saved_at"], _list_key())
        if _cache["map_key"] == key and _cache["map"] is not None:
            return _cache["map"]
    together = None not in key[:2] and abs(float(key[0]) - float(key[1])) <= TOGETHER_S
    by_pair: Dict[str, dict] = {}
    unmatched: List[dict] = []
    for r in rows or []:
        pair = _PAIR_OF.get(r["id"]) or r["symbol"] + "USD"       # a renamed coin keeps the pair FMP lists it under
        info = crypto_bars.pair_info(pair)       # None: not listed, or a site ticker (the stock wins)
        why = None
        if info is None:
            why = "no_fmp_pair"
        elif pair in by_pair:
            why = "pair_taken"                     # a bigger coin with the same symbol has it
        else:
            from api.services import crypto_live
            if info.get("gecko"):                  # a coin FMP does not carry (`crypto_gecko`): by its id
                why = None if info["gecko"] == r["id"] else "pair_taken"
            elif not (_FIXED[pair] == r["id"] if pair in _FIXED else crypto_live.names_agree(info.get("name"), r["name"])):
                why = "name_differs"
            elif together and _another_coin(r, act.get(pair)):
                why = "price_differs"
        if why:
            unmatched.append({"rank": r["rank"], "id": r["id"], "symbol": r["symbol"],
                              "name": r["name"], "why": why})
            continue
        by_pair[pair] = {**r, "pair": pair, **({"gecko": True} if info.get("gecko") else {})}
    out = {"by_pair": by_pair, "unmatched": unmatched}
    with _lock:
        _cache["map_key"], _cache["map"] = key, out
    return out


def held() -> bool:
    """Is a top list held (from CoinGecko, now or on disk)?"""
    with _lock:
        return bool(_top["rows"])


def ranks() -> Dict[str, int]:
    """{pair: CoinGecko market-cap rank} for every matched pair (empty with no top list)."""
    return {p: r["rank"] for p, r in mapping()["by_pair"].items()}


def info(pair: str) -> Optional[dict]:
    """rank, market cap, 24h volume, 24h change, image URL and CoinGecko id of a matched pair."""
    from api import crypto_bars
    r = mapping()["by_pair"].get(crypto_bars.normalize(pair))
    if r is None:
        return None
    return {k: r[k] for k in ("rank", "id", "market_cap", "volume_24h", "change_24h_pct", "image")}


def held_row(pair: str) -> Optional[dict]:
    """`info` with the price its market cap was read at, for a reader on ANY web process: the list from memory or this disk,
    never a vendor read (`ensure` is the leader's)."""
    _load_once(_top, _top_path(), "rows")
    _load_once(_act, _act_path(), "rows")
    from api import crypto_bars
    return mapping()["by_pair"].get(crypto_bars.normalize(pair))


def images() -> Dict[str, str]:
    return {p: r["image"] for p, r in mapping()["by_pair"].items() if r.get("image")}


def top_pairs(n: int = TOP_N) -> List[str]:
    """The `n` biggest MATCHED coins' pairs, biggest first: an unmatched coin's place is filled
    from below (2026-12-05: before this, 150 meant "ranked inside 150", which preloaded 91). FMP's pairs only: the coins it does
    not carry are read and kept by `crypto_gecko`."""
    rows = sorted((r for r in mapping()["by_pair"].values() if not r.get("gecko")), key=lambda r: r["rank"])
    return [r["pair"] for r in rows[:max(0, int(n))]]


def unmatched(n: int = UNMATCHED_RANKS) -> List[dict]:
    return [u for u in mapping()["unmatched"] if u["rank"] <= n]


# ── search hiding ──────────────────────────────────────────────────────────────────────────

def negligible(row: Optional[dict]) -> bool:
    """FMP's activity row for a pair trades negligibly (see the module doc). No row: negligible."""
    if not row:
        return True
    price, vol = row.get("price"), row.get("volume")
    if price is None or price <= 0 or vol is None or vol <= 0:
        return True
    return vol < NEGLIGIBLE_USD and vol * price < NEGLIGIBLE_USD


def _coingecko_knows(pair: str, info_row: dict, by_symbol) -> bool:
    if pair in _FIXED:
        return True
    from api.services import crypto_live
    for _cid, name in by_symbol.get(str(info_row.get("base") or pair[:-3]).upper()) or ():
        if crypto_live.names_agree(info_row.get("name"), name):
            return True
    return False


def hidden_pairs() -> Set[str]:
    """The listed pairs the symbol search leaves out (see the module doc). Empty unless BOTH the
    coin names list and FMP's activity list are held. Cached until any of the lists changes."""
    from api import crypto_bars
    try:
        from api.services import crypto_live
        by_symbol = crypto_live.coins_by_symbol() if _coingecko_on() else None
        map_at = crypto_live.map_saved_at()
    except Exception:                             # noqa: BLE001
        by_symbol, map_at = None, None
    with _lock:
        act = _act["rows"]
        key = (map_at, _act["saved_at"], _list_key(), _top["saved_at"])
        if _cache["hide_key"] == key and _cache["hidden"] is not None:
            return _cache["hidden"]
    if not by_symbol or not act:
        return set()
    known = set(mapping()["by_pair"])
    out = set()
    for pair, row in list(crypto_bars._listed.items()):
        if pair in crypto_bars.PAIRS or pair in known or crypto_bars._is_site_ticker(pair):
            continue                              # a site ticker is not a pair at all (the stock wins)
        if _coingecko_knows(pair, row, by_symbol):
            continue
        if negligible(act.get(pair)):
            out.add(pair)
    with _lock:
        _cache["hide_key"], _cache["hidden"] = key, out
    return out


# ── health ─────────────────────────────────────────────────────────────────────────────────

def status() -> dict:
    now = _now()
    with _lock:
        top_at, act_at = _top["saved_at"], _act["saved_at"]
        top_failed, act_failed = _top["failed_at"], _act["failed_at"]
        coins = len(_top["rows"] or [])
    um = unmatched()
    return {"top_list_age_s": None if top_at is None else round(now - float(top_at)),
            "top_list_failed_at": top_failed, "coins_held": coins, "top_n": TOP_N,
            "top_matched": len(top_pairs()), "top_unmatched_count": len(um),
            "top_unmatched": [f"{u['rank']}:{u['symbol']}:{u['why']}" for u in um],
            "activity_list_age_s": None if act_at is None else round(now - float(act_at)),
            "activity_list_failed_at": act_failed,
            "hidden_from_search": len(hidden_pairs()), "negligible_usd": NEGLIGIBLE_USD}


def _reset_for_tests() -> None:
    with _lock:
        for st in (_top, _act):
            st.update({"rows": None, "saved_at": None, "failed_at": None, "inflight": False,
                       "loaded": False})
        _cache.update({"map_key": None, "map": None, "hide_key": None, "hidden": None})
