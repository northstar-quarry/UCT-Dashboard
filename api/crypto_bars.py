"""crypto_bars.py — Bitcoin (BTC/USD) daily bars and a quote, from FMP ONLY.

WHY: the owner asked for a Bitcoin price (2026-11-19). The app had none it may show: Yahoo
crypto is class X in `provider_licensing_class` (never a member path) and Massive crypto is
not on the plan. FMP's `/stable/` price endpoints (the ones `index_bars` reads for the cash
indices) accept the pair symbol `BTCUSD` on the plan already paid for.

DARK: everything here is behind `CRYPTO_BARS_ENABLED` (unset or 0 = off, `admin` = admins
only, `1` = everyone the chart-data gate admits). Off, no route reaches this module's vendor
reads and `/api/bars/BTCUSD` answers exactly as it does today (the stock path, which has no
such stock). Member display of FMP crypto is recorded in the licensing table since
2026-12-01: `("fmp", "crypto")` LA, register T-109 (the owner said "you decide"; ruled YES under
OR-2026-11-30-ALL-DATA). Turning the switch on stays the owner's step.

WHAT IS DIFFERENT FROM A STOCK OR AN INDEX, AND WHAT THIS MODULE DOES ABOUT IT
  * Bitcoin trades every day, all day. A daily bar here is one UTC calendar day and the
    series holds seven bars a week. No exchange calendar is read anywhere in this module.
  * A bar is SERVED keyed the way a stock's daily bar is: `t` is a 'YYYY-MM-DD' string (the
    UTC day; a week is keyed by its Friday and a month by its 1st, the stock resample's
    keys). Not the unix UTC midnight a cash index's daily bar carries: the chart treats
    every NUMERIC `t` as an intraday instant and shifts it to New York time
    (StockChart `adjustTime`), which would label each Bitcoin day as the evening before.
    Held and stored rows keep the unix UTC midnight; `_label` turns it into the key.
  * "Is the newest bar still forming" is the bar's own UTC day (week, month) against the
    clock, not the NYSE session (`routers/bars._augment_with_bar_close_state` would call a
    Saturday bar settled and today's bar settled until 9:30 ET).
  * No vendor but FMP is ever asked. There is no fallback: a refresh that gets nothing keeps
    the stored copy and says so (`refresh_state: "failed"`), and with nothing stored the
    answer is empty and says why.
  * No request builds the series. A stored copy is served as it is and refreshed in the
    background (one job per pair at a time); with nothing stored the request kicks that job
    and answers "warming".

WHAT IS HELD: one entry per pair, in this process and on disk
(`<DATA_DIR>/crypto_bars_cache/<PAIR>_D.json`): `{saved_at, full_at, series}`. The first
build pages the whole history; after that a refresh reads only the newest days and merges
them, and the whole history is read again once a week.

⭐⭐ (2026-12-04) EVERY FMP PAIR, EVERY CHART TIMEFRAME, SEARCHABLE (owner: "does it work as charts
on all timeframes in the charts widgets and searchable for all cryptos").
  * THE PAIRS: `PAIRS` (BTCUSD, hand-kept) plus every `XXXUSD` row of FMP's
    `/stable/cryptocurrency-list` (~2,000), held in memory and on disk
    (`crypto_bars_cache/_pairs_list.json`) and read again about once a day in the BACKGROUND
    (never inside a request), only while the switch is on. Still matched by EXACT listed symbol
    only (`BTC` stays the fund; `BTC-USD`, `X:BTCUSD` are not pairs), and a listed symbol that
    is ALSO a stock / ETF ticker of the site's universe (`cap_universe`, the prebuilt ETF list,
    the search index) is NOT a pair: the stock wins (`collisions()` names them).
  * INTRADAY (`1 5 15 30 60`): FMP `/stable/historical-chart/{1min..1hour}`, whose stamps are
    America/New_York WALL TIME (verified live 2026-12-04 03:58 UTC: newest 22:56), converted
    with zoneinfo (DST right; the repeated hour of a fall-back night is told apart by order).
    Served as the chart serves a stock's intraday bar: `t` = the bar's start in unix seconds.
    Every hour of every day (no session clip). One entry per pair+tf (`<PAIR>_<tf>.json`),
    refreshed at most once a minute and only when someone asks; `to=` (the chart's scroll
    back) reads one older window in the background and answers `filling` meanwhile. The
    chart's other timeframes (2m, 4h ...) are resampled by the chart from these natives.

⭐⭐ (2026-12-04) LIVE PRICES (owner: "update our charts properly and quickly ... exactly what the stock
charts do"). While a pair is viewed, `api/services/crypto_live.py` streams its coin's price from CoinGecko
(about every 10 s) and the answers here fold it in (`_live_fold`): the forming bar's close / high / low move
with each price, a new bar opens on the timeframe's boundary, and FMP's real bar replaces the provisional
one when it lands (a `since=` delta re-sends the last `LIVE_RESEND_S` so the chart receives it). The answer
then carries `live_poll_ms`, the server-directed cadence the chart's bars poll already follows
(`utils/intradayTailPoll.livePollOf`; built for breadth), so the chart asks every few seconds while the
price is live and falls back to its ordinary cadence the moment it is not. No key, the switch off, or a
stalled stream: every answer is exactly what it was before.
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import datetime as _dt
import json
import logging
import math
import os
import re
import threading
import time
from array import array
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

#: The name a member is shown for where the price comes from.
SOURCE = "FMP"

#: THE PAIRS SERVED. One line per pair: the symbol a member types -> the symbol FMP is asked
#: for, the names shown, and the oldest day asked of the vendor. Explicit on purpose: `BTC`
#: alone is a real fund ticker and must keep meaning the fund, so nothing here is matched by
#: shape (`BTC`, `BTC-USD`, `BTCUSDT`, `X:BTCUSD` are not pairs).
PAIRS: Dict[str, Dict[str, str]] = {
    "BTCUSD": {"fmp": "BTCUSD", "name": "Bitcoin", "base": "BTC", "quote": "USD",
               "history_start": "2010-07-01"},
}

#: The daily timeframes. Weekly and monthly are sums of the daily rows held here (no second
#: vendor read).
DAILY_TFS = ("D", "W", "M")
#: The intraday timeframes: chart tf -> (FMP interval, bar seconds, bars held at most, days one
#: older-window read spans). FMP's default depth without dates: 1min ~3 days, 5min ~10, 15min
#: ~45, 30min ~30, 1hour ~90 (measured 2026-12-04). The hold caps bound memory (a few MB a
#: series); scroll-back reads stop there.
INTRADAY: Dict[str, Tuple[str, int, int, int]] = {
    "1": ("1min", 60, 10000, 2),
    "5": ("5min", 300, 10000, 10),
    "15": ("15min", 900, 10000, 30),
    "30": ("30min", 1800, 10000, 30),
    "60": ("1hour", 3600, 15000, 90),
}
#: Every timeframe a pair is served on (the chart's native set, `bars_tf.CANONICAL`).
SERVED_TFS = ("1", "5", "15", "30", "60") + DAILY_TFS
#: The zone FMP's intraday stamps are written in.
VENDOR_ZONE = "America/New_York"
#: A held intraday copy older than this is served as it is and refreshed in the background.
#: 20 s since the live feed (2026-12-04): a viewed pair+tf re-reads FMP's newest bars about three
#: times a minute (still one job per pair+tf; only while someone asks), so FMP's real bar replaces
#: the provisional live one sooner. FMP's own bars still lag about two minutes.
INTRADAY_TTL_S = 20
#: At most this many intraday series are kept in memory (the rest stay on disk).
INTRADAY_MEM_MAX = 16
#: ⭐ (2026-12-23) A refresh of a held intraday copy reads only the New York days from its newest bar to today
#: (`_tail_window`), not FMP's default depth: a 1-minute refresh was 633 KB every 20 s for each viewed pair (4,252 rows;
#: today alone is at most ~200 KB, 13 KB on 15m, 3 KB on 1h) and took twice as long. The default depth is still read
#: this often while a pair is viewed, so a row FMP restated or filled late is picked up.
DEEP_REREAD_S = 3600
#: The tail read starts at the day of the newest held bar less this (a bar just before midnight is read again).
TAIL_BACK_S = 900
#: ⭐⭐ (2026-12-23, measured signed in) THE FIRST ANSWER IS COMPLETE. A pair nobody was viewing answered from its disk
#: copy and the refresh landed 0.7-1.6 s later: the first daily chart had no candle for yesterday or today, the first
#: 1-minute chart a hole of 4-7 minutes. The bars route now waits up to this long (on the event loop, no thread held:
#: `routers/crypto.first_answer`) while `catching_up` says so, then answers once more. A chart that holds a copy of its
#: own has already drawn it, so the wait is never a blank chart for it.
FIRST_ANSWER_WAIT_S = 0.9
#: A held copy younger than this is not "behind" (a viewed pair is re-read every `INTRADAY_TTL_S`, and its live
#: prices carry the bars since): only a copy nobody kept fresh is worth a wait.
BEHIND_S = 60
#: ⭐⭐ (2026-12-23, owner: every chart under 100 ms) THE NEWEST ROWS OF EVERY PRELOADED SERIES STAY IN MEMORY, packed
#: (six doubles a row), so a first open parses no file: 10-45 ms of JSON for one chart, on the serving CPU. 1,200 rows
#: cover any first page a chart asks for (`barsBackfill.FIRST_PAINT_MAX` = 1,199); a daily series is kept whole (weeks
#: and months are sums of it). About 65 MB for 150 coins. A longer read, or a scroll-back, takes the file as before.
PACKED_ROWS = 1200
PACKED_DAILY_ROWS = 6000
PACKED_MAX = 1200
#: The layout of the packed file. A file of another layout is not read (the JSON answers and the next save rewrites it).
PACKED_FORMAT = 1
#: A refresh that replaced a copy which was behind may have replaced bars a chart already drew from recorded prices:
#: for this long, a `since=` read is sent them again from where the old copy ended.
CAUGHT_UP_RESEND_S = 180
#: The listed pairs are read again this often, and not sooner than `LIST_RETRY_S` after a miss.
LIST_TTL_S = 86400
LIST_RETRY_S = 600

DAY_S = 86400
#: The span of one FMP history call (about 1,100 rows; a 5-year index page is about 1,260).
PAGE_DAYS = 365 * 3
#: Two consecutive daily bars further apart than this are a hole in the vendor's answer. The
#: series served is the newest run WITHOUT one (older rows are dropped, never bridged), and a
#: series whose newest bar is older than this is not Bitcoin's chart today: not served.
MAX_GAP_DAYS = 3

#: Days FMP's rows of a coin are KNOWN to be another market's or frozen: {pair: ((first day, last day), ...)}. They are
#: never served, on any timeframe. "" is the start of the history.
#: ⭐⭐ (2026-12-25) Found by comparing every daily close with Coinbase's: 179,765 days of 119 coins. All but two agree
#: (99.3% of days within 5%, and nearly all the rest is these two): XCNUSD stood at 0.00104 for a year and a half while
#: the coin traded at 0.004 to 0.03, and BEAMUSD's days of 13 October to 27 November were 1.3 to 3.5 times its price (its
#: hours are wrong on the same dates).
#: The others are not on Coinbase or not that far back: WBTUSD's days at 80,000 to 109,000 dollars are Bitcoin's (the coin
#: trades at 28), WUSD and IMXUSD have rows from before the coin existed (Wormhole 2024-04-03, Immutable 2021-11), and
#: BTTUSD's before 2022-07-07 are the old BitTorrent token, worth 1,000 of today's. The 82 coins Coinbase does not list
#: were compared with CoinGecko's year: QUBICUSD stood at a rounded 0.000001 for 14 days (0.00000048 to 0.0000007 on
#: Gate). CKBUSD and XVSUSD differ there too, and theirs is the wrong one (KuCoin's closes of CKB are ours).
#: ⛔ A LIST, NOT A RULE: BEAMUSD jumps 3.5x INTO its wrong days and slides out of them, so "keep what comes after the
#: jump" would have kept the wrong month and dropped three right years.
WRONG_DAYS: Dict[str, Tuple[Tuple[str, str], ...]] = {
    "BEAMUSD": (("2026-10-13", "2026-11-27"),),
    "BTTUSD": (("", "2022-07-06"),),
    "IMXUSD": (("", "2021-11-05"),),
    "QUBICUSD": (("2026-09-29", "2026-10-12"),),
    "WBTUSD": (("2025-01-24", "2025-02-07"), ("2025-04-08", "2025-04-08")),
    "WUSD": (("", "2024-04-02"),),
    "XCNUSD": (("", "2022-12-31"), ("2023-11-05", "2024-10-13"), ("2025-01-01", "2025-01-01"), ("2025-02-08", "2026-09-26")),
}
#: A stretch of wrong days up to this long is stepped over and the history before it is served; a longer one is a hole
#: like any other (`_newest_run`), and the history starts after it.
WRONG_DAYS_BRIDGE = 60
#: A refresh of a held series re-reads this many days before its newest bar and merges them.
TAIL_OVERLAP_DAYS = 7
#: Older than this, a held daily copy is served as it is and refreshed in the background.
TTL_S = 300
#: The whole history is read again this often (a vendor may restate old rows).
FULL_REFRESH_S = 7 * DAY_S
#: After a refresh that got nothing, the next one is not tried for this long.
RETRY_S = 60
#: ...except a pair with nothing held whose read was REFUSED (`_refused`): a member is waiting on its first chart.
REFUSED_RETRY_S = 5
FMP_TIMEOUT_S = 10

#: A held quote older than this is read again (one read at a time, off the request thread).
QUOTE_TTL_S = 15
#: With no quote held, a request waits at most this long for the background read to land.
QUOTE_FIRST_WAIT_S = 2.0
# A quote past its hold: how long a request waits for the read it started (or joined) before it
# answers with the price held, marked "stale". Bounded, so a slow vendor costs a caller at most
# this, and a vendor that just failed is not waited on at all (`RETRY_S`).
QUOTE_STALE_WAIT_S = 1.0
QUOTE_TIMEOUT_S = 5

#: A `since=` delta re-sends the bars whose bucket ended within this long, so FMP's real bar (about
#: two minutes behind) replaces the provisional live bar the chart already holds.
LIVE_RESEND_S = 300

_DATA_DIR = os.environ.get("DATA_DIR", "/data")
_DISK_DIR = os.path.join(_DATA_DIR, "crypto_bars_cache")

_now = time.time                      # the serve clock (tests pin it)
_lock = threading.Lock()
_held: Dict[str, dict] = {}           # pair -> {saved_at, full_at, series}
_failed_at: Dict[str, float] = {}     # pair -> unix s of the newest refresh that got nothing
#: (2026-12-27) The keys (`BTCUSD`, `BTCUSD@5`, its quote `BTCUSD?`) whose newest read the vendor did not answer (its rate limit, our own reads-a-minute budget, a
#: timeout). ⛔ That is "ask again", never "nobody carries it": GALUSD and FXSUSD said so for a minute in a busy one.
_refused: set = set()
_inflight: set = set()
# Four workers (2 until 2026-12-23): a board of several coins opened at once queued behind two, and its last charts
# were completed 0.6 s after its first. The jobs wait on the vendor, and FMP's shared token budget still bounds them.
_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="crypto-bars", initializer=_cpu_pin.to_background)

_listed: Dict[str, dict] = {}         # pair -> {name, base, quote}: FMP's list (XXXUSD rows only)
_list_state: Dict[str, Any] = {"saved_at": None, "loaded": False, "failed_at": None, "inflight": False, "version": 0,
                               "mtime": None, "looked_at": 0.0}
_intra_lru: List[str] = []            # intraday keys in memory, oldest use first
_deep_floor: Dict[str, int] = {}      # intraday key -> oldest t a scroll-back read found nothing before

_quotes: Dict[str, dict] = {}         # pair -> the quote payload last read
_quote_failed_at: Dict[str, float] = {}
_quote_inflight: Dict[str, threading.Event] = {}


# ── the pair table and the switch ───────────────────────────────────────────────────────

_stands_in = False


def stand_in(on: bool) -> None:
    """bars-api answers coins while web restarts (`crypto_standin.arm`): the pairs are known and the live feed may run in
    this process, though web's switch is not set here. `enabled` / `allowed` (who may read) are not touched by it."""
    global _stands_in
    _stands_in = bool(on)


def serving() -> bool:
    return _stands_in or enabled()


#: ⭐ (2026-12-27) COINS THAT CHANGED THEIR NAME, WHICH FMP STILL LISTS UNDER THE OLD ONE: FMP's pair -> (the coin's ticker
#: today, its name today). Both spellings open the same chart: RENDERUSD found nothing while RNDRUSD was charted. Each was
#: checked against CoinGecko's coin and price that day. Once FMP lists the new symbol itself, that listing is the pair.
RENAMED: Dict[str, Tuple[str, str]] = {
    "RNDRUSD": ("RENDER", "Render"),
    "TONUSD": ("GRAM", "Gram (prev. Toncoin)"),
}
_NEW_NAMES = {base + "USD": pair for pair, (base, _name) in RENAMED.items()}


def _spelled(symbol) -> str:
    return symbol.strip().upper() if isinstance(symbol, str) else ""


def normalize(symbol) -> str:
    s = _spelled(symbol)
    return _NEW_NAMES[s] if s in _NEW_NAMES and s not in _listed else s


def asked(symbol) -> str:
    """The symbol to answer under: the caller's own spelling of a renamed coin, else the pair."""
    s = _spelled(symbol)
    return s if s in _NEW_NAMES else normalize(s)


def _as_asked(symbol, body: dict, field: str) -> dict:
    """`body` naming the pair the way the caller spelled it: a page drops an answer that names another symbol."""
    s = _spelled(symbol)
    return {**body, field: s} if s in _NEW_NAMES else body


def is_pair(symbol) -> bool:
    """Is this EXACTLY a pair served here (any case, outer spaces ignored)? One of `PAIRS`, or,
    while the switch is on, a symbol of FMP's list that is not also a stock or ETF ticker of the
    site (`_is_site_ticker`: the stock wins). Off, exactly `PAIRS` (the behaviour before the list).
    Cheap: called for every bars request; a stock costs one dict lookup."""
    s = normalize(symbol)
    if s in PAIRS:
        return True
    if not s.endswith("USD") or not serving():
        return False
    _ensure_list()
    return s in _listed and not _is_site_ticker(s)


def pair_info(symbol) -> Optional[dict]:
    """`{fmp, name, base, quote, history_start}` of a served pair, or None."""
    s = normalize(symbol)
    if s in PAIRS:
        return PAIRS[s]
    row = _listed.get(s)
    if row is None or _is_site_ticker(s):
        return None
    return {"fmp": s, "name": _name_now(s, row), "base": row["base"], "quote": row["quote"],
            "history_start": None, "gecko": row.get("gecko")}


def gecko_id(pair) -> Optional[str]:
    """CoinGecko's id of a coin FMP does not carry (`crypto_gecko`), else None. ⛔ No FMP read may name such a pair: FMP's coin of
    that ticker, if it has one, is another coin."""
    return (_listed.get(pair) or {}).get("gecko")


def source_of(symbol) -> str:
    """Whose prices and candles this pair has: "FMP", or "CoinGecko" for a coin FMP does not carry."""
    return "CoinGecko" if gecko_id(normalize(symbol)) else SOURCE


def _name_now(pair: str, row: dict) -> str:
    return RENAMED[pair][1] if pair in RENAMED else row["name"]


def listed_name(symbol) -> str:
    """The coin's name from the list held here or on disk, '' when it is not known. Never a vendor call: the jobs process
    asks it too (`services/news/subject.py`)."""
    s = normalize(symbol)
    if s in PAIRS:
        return PAIRS[s]["name"]
    if not _listed:
        _load_list_disk()
    return _name_now(s, _listed[s]) if s in _listed else ""


def stock_facts(kind: str, symbol) -> Optional[dict]:
    """A pair's answer to a question only a stock has (its profile, listing day, earnings / split / dividend markers,
    ratings), or None for anything that is not a pair (the caller's own path, unchanged).

    ⭐⭐ (2026-12-23, measured on a never-viewed coin's first daily chart: 3-7 s on screen, the bars themselves 0.35 s) A
    chart asks these of every symbol. For a coin each went to Yahoo, FMP and Finnhub for a stock called "BALUSD", 0.3-4 s
    apiece, found nothing, and, because an empty answer is never kept, was asked again on the next view (the listing day
    every 65 s while the coin was open). They held the browser's connections and the server's reference lane while the
    candles waited. The answer is known here, final, with no vendor call."""
    if not is_pair(symbol):
        return None
    pair = normalize(symbol)
    if kind == "meta":
        return {"name": _info(pair)["name"], "sector": None, "industry": None, "exchange": None, "theme": None}
    if kind == "ipo":                             # final: the chart stops asking (useTickerIpo polls a non-final one)
        return {"symbol": pair, "list_date": None, "first_trade_date": None, "first_trade_final": True}
    if kind == "markers":
        return {"earnings": [], "splits": [], "dividends": []}
    if kind == "snapshot":                        # the route's own empty shape, with the coin's market cap (2026-12-26)
        from api.services import crypto_facts
        return crypto_facts.snapshot(pair, _info(pair)["name"])
    raise ValueError(f"stock_facts: unknown kind {kind!r}")


def _info(pair: str) -> dict:
    """`pair_info` for a pair the caller already matched (a safe stand-in if the list moved)."""
    return pair_info(pair) or {"fmp": pair, "name": pair, "base": pair[:-3], "quote": "USD",
                               "history_start": None}


#: The shape of a pair symbol FMP lists: letters and digits, then USD.
_PAIR_SHAPE = re.compile(r"^[A-Z0-9]{1,20}USD$")


def handoff_candidate(symbol) -> bool:
    """For the bars TIER only (`bars_api_main`): should this symbol be handed to the web pod?
    Every served pair; and while this process holds no list (the tier may never read one),
    any symbol shaped like a pair that is not a site ticker. A symbol handed over that is not a
    pair is served by web's own stock path, so the shape only decides WHERE, never WHAT."""
    if is_pair(symbol):
        return True
    s = normalize(symbol)
    return (not _listed and bool(_PAIR_SHAPE.match(s)) and s not in ("USD",)
            and not _is_site_ticker(s))


# ── the site's own tickers (a listed pair that is also one is not a pair) ─────────────────

def _static_site_tickers() -> frozenset:
    try:
        from api.services import cap_universe
        out = set(cap_universe.symbols())
        try:
            out |= set(cap_universe.etf_symbols())
        except Exception:                         # noqa: BLE001 - the ETF list is optional here
            pass
        return frozenset(out)
    except Exception:                             # noqa: BLE001 - no list: nothing excluded by it
        return frozenset()


_site_static: Optional[frozenset] = None


def _is_site_ticker(sym: str) -> bool:
    """Is `sym` a stock or ETF ticker the site already carries? The static universe and the
    search index (Massive's reference list; False while it is not built). Never raises."""
    global _site_static
    if _site_static is None:
        _site_static = _static_site_tickers()
    if sym in _site_static:
        return True
    try:
        from api.services import ticker_search_index as _tsi
        return _tsi.contains(sym)
    except Exception:                             # noqa: BLE001
        return False


def collisions() -> List[str]:
    """The listed pair symbols that are NOT served because a site ticker has the same symbol."""
    return sorted(s for s in _listed if s not in PAIRS and _is_site_ticker(s))


# ── FMP's pair list ─────────────────────────────────────────────────────────────────────

def _list_path() -> str:
    return os.path.join(_DISK_DIR, "_pairs_list.json")


def _parse_list(raw) -> Dict[str, dict]:
    """FMP list rows -> {pair: {name, base, quote}}: `XXXUSD` symbols (letters and digits) only;
    the name without its trailing " USD". A row that does not parse is dropped."""
    out: Dict[str, dict] = {}
    for r in raw if isinstance(raw, list) else []:
        if not isinstance(r, dict):
            continue
        sym = _spelled(r.get("symbol"))
        if not _PAIR_SHAPE.match(sym):
            continue
        name = r.get("name") if isinstance(r.get("name"), str) else ""
        name = name.strip()
        if name.upper().endswith(" USD"):
            name = name[:-4].strip()
        out[sym] = {"name": name or sym[:-3], "base": sym[:-3], "quote": "USD"}
    return out


def _load_list_disk(again: bool = False) -> None:
    try:
        _list_state["mtime"] = os.stat(_list_path()).st_mtime_ns
        with open(_list_path(), "r", encoding="utf-8") as fh:
            entry = json.load(fh)
    except FileNotFoundError:
        return
    except Exception as e:                        # noqa: BLE001 - an unreadable copy is no copy
        logger.warning("[crypto_bars] pair list disk load failed: %s", type(e).__name__)
        return
    if isinstance(entry, dict) and isinstance(entry.get("pairs"), dict) and entry["pairs"]:
        with _lock:
            took = [p for p, r in entry["pairs"].items() if r.get("gecko") and p in _listed and not _listed[p].get("gecko")]
            if again or not _listed:
                _listed.update(entry["pairs"])
                _list_state["saved_at"] = entry.get("saved_at")
                _list_state["version"] += 1
            for p in took:                        # the ticker is another coin's now (`crypto_gecko`): so are its prices
                _quotes.pop(p, None)
        if took:
            from api.services import crypto_fmp_live
            for p in took:
                crypto_fmp_live.forget(p)


def _refresh_list() -> bool:
    """One read of FMP's pair list -> memory + disk. False when it got nothing usable (the copy
    held stays)."""
    from api.services import fmp_client
    now = _now()
    try:
        rows = _parse_list(fmp_client.get_crypto_list(timeout=FMP_TIMEOUT_S * 2).value)
    except Exception as e:                        # noqa: BLE001 - recorded, the copy held stays
        logger.warning("[crypto_bars] FMP pair list failed: %s", type(e).__name__)
        rows = {}
    if len(rows) < 10:                            # a refusal or a stub is not the list
        _list_state["failed_at"] = now
        return False
    from api.services import crypto_gecko
    rows = crypto_gecko.with_coins(rows)
    with _lock:
        _listed.clear()
        _listed.update(rows)
        _list_state["saved_at"] = now
        _list_state["failed_at"] = None
        _list_state["version"] += 1
    _save_list()
    logger.info("[crypto_bars] pair list: %d USD pairs, %d not served (a site ticker has the "
                "symbol): %s", len(rows), len(collisions()), ", ".join(collisions()[:20]))
    return True


def _save_list() -> None:
    with _lock:
        body = {"saved_at": _list_state["saved_at"], "pairs": dict(_listed)}
    try:
        os.makedirs(_DISK_DIR, exist_ok=True)
        tmp = _part(_list_path())
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(body, fh, separators=(",", ":"))
        os.replace(tmp, _list_path())
    except Exception as e:                        # noqa: BLE001 - memory still holds it
        logger.warning("[crypto_bars] pair list disk save failed: %s", type(e).__name__)


def relist() -> None:
    """The coins FMP does not carry changed (`crypto_gecko.choose`): they join the list held, and its file."""
    from api.services import crypto_gecko
    rows = crypto_gecko.with_coins(dict(_listed))
    with _lock:
        _listed.update(rows)
        _list_state["version"] += 1
    _save_list()


#: A follower looks this often whether the leader wrote the list again.
LIST_LOOK_S = 20


def _follow_list(now: float) -> None:
    st = _list_state
    if now - st["looked_at"] < LIST_LOOK_S:
        return
    st["looked_at"] = now
    try:
        if os.stat(_list_path()).st_mtime_ns != st["mtime"]:
            _load_list_disk(again=True)
    except OSError:
        pass


def _ensure_list() -> None:
    """The list from disk once; a background re-read when it is missing or a day old. Never a
    vendor wait on the calling thread."""
    st = _list_state
    if not st["loaded"]:
        st["loaded"] = True
        _load_list_disk()
    now = _now()
    from api.services import crypto_mirror
    if crypto_mirror.on_follower():
        _follow_list(now)
    saved = st["saved_at"]
    if saved is not None and now - float(saved) < LIST_TTL_S:
        return
    failed = st["failed_at"]
    if failed is not None and now - failed < LIST_RETRY_S:
        return
    if crypto_mirror.on_follower():
        st["failed_at"] = now                     # the leader reads FMP's list; its file is looked at again in a while
        _load_list_disk(again=True)
        return
    with _lock:
        if st["inflight"]:
            return
        st["inflight"] = True

    def _job():
        try:
            _refresh_list()
        finally:
            st["inflight"] = False
    try:
        _pool.submit(_job)
    except Exception:                             # noqa: BLE001 - a pool that is shutting down
        st["inflight"] = False


#: ⭐ SEARCH RANK. FMP's list carries no market value, so the biggest coins are named here, in
#: about their market-value order (late 2026; refresh when it drifts far). A pair not named
#: ranks after them, by the shorter symbol. Display order only: nothing is served or refused by it.
TOP_BASES = (
    "BTC", "ETH", "USDT", "XRP", "BNB", "SOL", "USDC", "DOGE", "TRX", "ADA", "LINK", "AVAX",
    "XLM", "SUI", "HBAR", "TON", "BCH", "LTC", "DOT", "SHIB", "XMR", "UNI", "PEPE", "APT",
    "NEAR", "AAVE", "ICP", "ETC", "POL", "ATOM", "FIL", "ARB", "OP", "RENDER", "INJ",
)
_TOP_RANK = {b: i for i, b in enumerate(TOP_BASES)}


def _rank(sym: str, ranks: Optional[Dict[str, int]] = None) -> tuple:
    """Display order. ⭐ (2026-12-05) CoinGecko's market-cap rank first when its top list is held
    (`crypto_markets.ranks()`: the 250 biggest coins matched to their pair); every other pair after
    them in the old order (`TOP_BASES`, then the shorter symbol)."""
    base = sym[:-3]
    r = (ranks or {}).get(sym)
    return (0 if r is not None else 1, r or 0, _TOP_RANK.get(base, len(TOP_BASES)), len(sym), sym)


def _market_view() -> Tuple[Dict[str, int], set, Dict[str, str]]:
    """(ranks, pairs hidden from the search, logos) from `crypto_markets`, or empty ones. Never
    raises, never waits on a vendor (the lists are read in the background)."""
    try:
        from api.services import crypto_markets
        crypto_markets.ensure()
        return crypto_markets.ranks(), crypto_markets.hidden_pairs(), crypto_markets.images()
    except Exception as e:                        # noqa: BLE001 - search keeps the old order
        logger.warning("[crypto_bars] market view failed: %s", type(e).__name__)
        return {}, set(), {}


def _words(text: str) -> List[str]:
    return [w for w in re.split(r"[^a-z0-9]+", text.lower()) if w]


def _shown(pair: str) -> str:
    """The ticker a coin goes by today: its own, unless it changed its name and FMP does not list the new one yet."""
    now = RENAMED[pair][0] + "USD" if pair in RENAMED else pair
    return pair if now in _listed else now


def search_pairs(q, limit: int = 10) -> List[Tuple[int, dict]]:
    """[(tier, row)] for the symbol search, best first. Tier 0: the pair's own symbol, its coin
    ("btc", "eth") or its whole name ("bitcoin") typed; tier 1: a symbol, coin or name word that
    starts with the text (two letters at least). Rows: the ticker search's shape, typed "crypto"."""
    text = _spelled(q)
    if not text or not enabled():
        return []
    _ensure_list()
    qn = " ".join(_words(text))
    table = {s: {"name": p["name"]} for s, p in PAIRS.items()}
    for s, r in list(_listed.items()):
        table.setdefault(s, r)
    hits = []
    for sym, r in table.items():
        name = _name_now(sym, r) if r.get("name") else sym
        base = sym[:-3]
        now = _shown(sym)                         # a renamed coin answers to both its tickers
        nwords = " ".join(_words(name))
        if text in (sym, base, now, now[:-3]) or (qn and qn == nwords):
            tier = 0
        elif len(text) >= 2 and (sym.startswith(text) or now.startswith(text) or (qn and (nwords.startswith(qn)
                                 or any(w.startswith(qn) for w in nwords.split())))):
            tier = 1
        else:
            continue
        if sym not in PAIRS and _is_site_ticker(sym):
            continue
        hits.append((tier, sym, name))
    # ⭐ (2026-12-05) a coin that only SHARES the typed word as its symbol steps back when another
    # coin is named by it: "bitcoin" is Bitcoin (BTCUSD); BITCOINUSD ("HarryPotterObamaSonic10Inu")
    # follows the live tickers. The whole pair symbol typed ("BITCOINUSD") still leads.
    if qn and any(t == 0 and qn == " ".join(_words(n)) for t, _s, n in hits):
        hits = [(1 if t == 0 and text != s and f" {qn} " not in f" {' '.join(_words(n))} " else t, s, n)
                for t, s, n in hits]
    if not hits:
        return []                                 # no pair matched: the market lists are not read
    ranks, hidden, logos = _market_view()
    # a pair CoinGecko does not know that barely trades: offered only to its exact symbol
    ranked = sorted((tier, _rank(sym, ranks), sym, name) for tier, sym, name in hits
                    if sym not in hidden or text == sym)
    out = []
    for tier, _r, sym, name in ranked[:max(0, int(limit))]:
        row = {"ticker": _shown(sym), "name": name, "type": "crypto", "exchange": "Crypto",
               "entity_id": None, "crypto": True}
        if logos.get(sym):
            row["logo"] = logos[sym]               # CoinGecko's coin image URL (their host)
        out.append((tier, row))
    return out


#: ⭐⭐ (2026-12-01, lane D1) the formula data vocabulary's spelling of a pair (`CRYPTO:BTCUSD`,
#: `formula_data_reads_uct._crypto_reads`): the pair's own chart bars, resolved in every bars door before anything else.
PAIR_READ_PREFIX = "CRYPTO:"


def pair_alias(symbol):
    """The pair a formula spelling names (`CRYPTO:BTCUSD` is `BTCUSD`), or the spelling unchanged."""
    s = normalize(symbol)
    if s.startswith(PAIR_READ_PREFIX) and s[len(PAIR_READ_PREFIX):] in PAIRS:
        return s[len(PAIR_READ_PREFIX):]
    return symbol


def mode() -> str:
    """`CRYPTO_BARS_ENABLED`, read per call (no restart to flip): "on" for the literal 1,
    "admin" for admin, and "off" for everything else (unset, 0, a typo): it fails closed."""
    raw = os.environ.get("CRYPTO_BARS_ENABLED", "0").strip().lower()
    return "on" if raw == "1" else "admin" if raw == "admin" else "off"


def enabled() -> bool:
    return mode() != "off"


def allowed(user) -> bool:
    """May THIS caller read a pair? `user` is what the chart-data gate
    (`bars_auth.require_bars_access`) returned, so the caller is already a paid member, an
    admin, or a trusted service. Off: nobody. `admin`: an admin account only (a service
    caller carries no role and is not one). On: everyone that gate admitted."""
    m = mode()
    if m == "off" or not isinstance(user, dict):
        return False
    if m == "admin":
        return user.get("role") == "admin"
    return True


def pairs_public(symbol=None) -> List[dict]:
    """The table as a member's client reads it (no vendor symbol). With `symbol`, that one pair
    (or nothing): how a chart asks "is SOLUSD a pair?" without reading 2,000 rows."""
    def _row(sym, p):
        return {"symbol": sym, "name": p["name"], "base": p["base"], "quote": p["quote"],
                **({"source": "CoinGecko"} if p.get("gecko") else {})}
    if symbol is not None:
        s = normalize(symbol)
        p = pair_info(s) if is_pair(s) else None
        return [_as_asked(symbol, _row(s, p), "symbol")] if p else []
    out = [_row(sym, p) for sym, p in PAIRS.items()]
    if enabled():
        _ensure_list()
        ranks = _market_view()[0]
        for sym in sorted(_listed, key=lambda x: _rank(x, ranks)):
            if sym not in PAIRS and not _is_site_ticker(sym):
                out.append(_row(sym, {**_listed[sym], "name": _name_now(sym, _listed[sym])}))
    return out


# ── the vendor read (FMP only) ──────────────────────────────────────────────────────────

def _utc_today(now: Optional[float] = None) -> _dt.date:
    return _dt.datetime.fromtimestamp(_now() if now is None else now, _dt.timezone.utc).date()


def _utc_midnight(d: _dt.date) -> int:
    return int(_dt.datetime(d.year, d.month, d.day, tzinfo=_dt.timezone.utc).timestamp())


def _date_of(t) -> _dt.date:
    return _dt.datetime.fromtimestamp(int(t), _dt.timezone.utc).date()


def _num(v) -> Optional[float]:
    """A finite number, or None. Never a default: a field the vendor did not send is absent."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if math.isfinite(f) else None


def _parse_rows(raw, start: _dt.date, end: _dt.date) -> Dict[_dt.date, dict]:
    """FMP end-of-day rows -> {UTC date: bar}. A row that does not parse completely, has a
    price that is not above zero, or lies outside the span asked is DROPPED, never repaired."""
    out: Dict[_dt.date, dict] = {}
    for r in raw if isinstance(raw, list) else []:
        try:
            d = _dt.date.fromisoformat(str(r["date"])[:10])
            o, h, l, c = (float(r[k]) for k in ("open", "high", "low", "close"))
            v_raw = r.get("volume")
            v = float(v_raw) if v_raw is not None else 0.0
        except (KeyError, ValueError, TypeError, AttributeError):
            continue
        if not all(math.isfinite(x) and x > 0 for x in (o, h, l, c)):
            continue
        if h < l or not math.isfinite(v) or v < 0 or not (start <= d <= end):
            continue
        out[d] = {"t": _utc_midnight(d), "o": o, "h": h, "l": l, "c": c, "v": v}
    return out


def _note_read(key: str, error: Optional[Exception] = None) -> None:
    """How the newest read of `key` ended: a refusal (over the rate, timed out) is a read to make again; all else is an answer."""
    from api.services import fmp_client
    (_refused.add if isinstance(error, (fmp_client.FMPRateLimited, fmp_client.FMPTransient)) else _refused.discard)(key)


def _read_span(pair: str, start: _dt.date, end: _dt.date) -> Optional[Dict[_dt.date, dict]]:
    """Every daily row FMP has for `pair` from `start` to `end`, paged oldest first. None
    when ANY page fails (the caller keeps what it holds); an empty page is not a failure
    (the pair may not have traded yet), and what it leaves is judged by `_newest_run`."""
    from api.services import fmp_client
    fmp_symbol = _info(pair)["fmp"]
    one = _dt.timedelta(days=1)
    page = _dt.timedelta(days=PAGE_DAYS)
    by_date: Dict[_dt.date, dict] = {}
    f = start
    while f <= end:
        t_end = min(end, f + page - one)
        try:
            raw = fmp_client.get_crypto_history_eod_full(
                fmp_symbol, f.isoformat(), t_end.isoformat(), timeout=FMP_TIMEOUT_S).value
        except fmp_client.FMPNotFound:
            raw = []
        except Exception as e:                    # noqa: BLE001 - recorded, the copy held stays
            logger.warning("[crypto_bars] FMP daily %s %s..%s failed: %s", pair, f, t_end,
                           type(e).__name__)
            _note_read(pair, e)
            return None
        if not isinstance(raw, list):             # a refused endpoint answers no list
            logger.warning("[crypto_bars] FMP daily %s %s..%s: no list", pair, f, t_end)
            return None
        by_date.update(_parse_rows(raw, start, end))
        f = t_end + one
    return by_date


#: The oldest day a listed pair (no `history_start` of its own) is ever asked about.
LISTED_HISTORY_START = "2010-07-01"


def _read_back(pair: str, start: _dt.date, end: _dt.date) -> Optional[Dict[_dt.date, dict]]:
    """A listed pair's whole daily history, paged NEWEST first, stopping at the first page
    whose rows begin well inside it (the pair started trading there) or that is empty: a coin
    listed in 2024 costs one or two reads, not six empty pages back to 2010. None when a page fails."""
    from api.services import fmp_client
    fmp_symbol = _info(pair)["fmp"]
    one = _dt.timedelta(days=1)
    page = _dt.timedelta(days=PAGE_DAYS)
    by_date: Dict[_dt.date, dict] = {}
    t = end
    while t >= start:
        f = max(start, t - page + one)
        try:
            raw = fmp_client.get_crypto_history_eod_full(
                fmp_symbol, f.isoformat(), t.isoformat(), timeout=FMP_TIMEOUT_S).value
        except fmp_client.FMPNotFound:
            raw = []
        except Exception as e:                    # noqa: BLE001 - recorded, the copy held stays
            logger.warning("[crypto_bars] FMP daily %s %s..%s failed: %s", pair, f, t,
                           type(e).__name__)
            _note_read(pair, e)
            return None
        if not isinstance(raw, list):
            logger.warning("[crypto_bars] FMP daily %s %s..%s: no list", pair, f, t)
            return None
        got = _parse_rows(raw, start, end)
        by_date.update(got)
        if not got or (min(got) - f).days > MAX_GAP_DAYS:
            break
        t = f - one
    return by_date


def _is_wrong_day(pair: str, day: str) -> bool:
    return any(a <= day <= b for a, b in WRONG_DAYS.get(pair, ()))


def _bridged(pair: str, before: _dt.date, after: _dt.date) -> bool:
    """Is the hole between two served days exactly a short stretch of known wrong ones?"""
    return any(a and (_dt.date.fromisoformat(b) - _dt.date.fromisoformat(a)).days < WRONG_DAYS_BRIDGE
               and (_dt.date.fromisoformat(a) - before).days <= MAX_GAP_DAYS
               and (after - _dt.date.fromisoformat(b)).days <= MAX_GAP_DAYS
               for a, b in WRONG_DAYS.get(pair, ()))


def _newest_run(by_date: Dict[_dt.date, dict], today: _dt.date, pair: str = "") -> List[dict]:
    """The newest stretch of daily bars with no hole (`MAX_GAP_DAYS`), oldest first. []
    when the newest bar itself is older than that: a series that stopped is not served.
    The days known to be wrong (`WRONG_DAYS`) are left out first."""
    dates = sorted(d for d in by_date if not _is_wrong_day(pair, d.isoformat()))
    if not dates or (today - dates[-1]).days > MAX_GAP_DAYS:
        return []
    first = len(dates) - 1
    while first > 0 and ((dates[first] - dates[first - 1]).days <= MAX_GAP_DAYS
                         or _bridged(pair, dates[first - 1], dates[first])):
        first -= 1
    if first > 0:
        logger.warning("[crypto_bars] daily rows before %s are across a hole (%s -> %s): "
                       "not served", dates[first], dates[first - 1], dates[first])
    return [by_date[d] for d in dates[first:]]


def _build(pair: str, held: Optional[dict], now: float) -> Optional[dict]:
    """A new entry for `pair`, or None (the vendor gave nothing usable). The whole history
    when nothing is held or the held copy's full read is old; otherwise the newest days,
    merged onto the held series."""
    today = _utc_today(now)
    if gecko_id(pair):
        from api.services import crypto_gecko
        got = crypto_gecko.read_days(pair)
        if got is None:
            return None
        run = _newest_run({**{_date_of(b["t"]): b for b in (held or {}).get("series") or []}, **got}, today, pair)
        return {"saved_at": now, "full_at": now, "series": run} if run else None
    own_start = _info(pair).get("history_start")
    start = _dt.date.fromisoformat(own_start or LISTED_HISTORY_START)
    read_whole = _read_span if own_start else _read_back
    series = (held or {}).get("series") or []
    full_at = float((held or {}).get("full_at") or 0)
    whole = not series or now - full_at > FULL_REFRESH_S
    if not whole:
        last = _date_of(series[-1]["t"])
        whole = (today - last).days > PAGE_DAYS // 2      # too far behind for a tail read
    if whole:
        by_date = read_whole(pair, start, today)
        full_at = now
    else:
        tail = _read_span(pair, max(start, last - _dt.timedelta(days=TAIL_OVERLAP_DAYS)), today)
        if tail is None:
            return None
        by_date = {_date_of(b["t"]): b for b in series}
        by_date.update(tail)
    if by_date is None:
        return None
    by_date = _drop_invented_days(pair, by_date, now)
    run = _newest_run(by_date, today, pair)
    if not run and by_date:
        ended = _last_trade(pair, now)
        run = _newest_run(by_date, _utc_today(ended), pair) if ended is not None else []
    if not run:
        return None
    return {"saved_at": now, "full_at": full_at, "series": run}


def _drop_invented_days(pair: str, by_date: Dict[_dt.date, dict], now: float) -> Dict[_dt.date, dict]:
    """`by_date` without the days the vendor went on writing after the coin's last trade: one flat price, and the volume of
    the day before to the last digit. (2026-12-27, D2TUSD: last traded on 12-23 at 0.000013, then four such days at 0.000358
    beside a header that said 0.000013.) A coin that trades on, or whose last trade nobody can say, keeps every row."""
    days = sorted(by_date)
    n = len(days)
    while n > 1:
        b, before = by_date[days[n - 1]], by_date[days[n - 2]]
        if not (b["v"] and b["v"] == before["v"] and b["h"] - b["l"] <= b["h"] * 1e-4):
            break
        n -= 1
    if n == len(days):
        return by_date
    at = _num((_read_quote(pair, now) or {}).get("as_of"))
    if at is None or _utc_today(at) >= days[-1]:
        return by_date
    return {d: b for d, b in by_date.items() if d < days[n] or d <= _utc_today(at)}


def _last_trade(pair: str, now: float, key: str = "") -> Optional[float]:
    """When a coin whose candles stop days ago last traded, asked of the vendor (one quote read, on the refresh's own
    thread), or None: it traded within `MAX_GAP_DAYS`, or nobody can say (a refused read: `key`'s is to be made again).
    ⭐ (2026-12-27) 249 of FMP's 1,992 coins had stopped trading and their daily and 5-minute charts said nobody carries them,
    beside a header that said "Last traded 38 days ago". The coin's own last trade tells the two cases apart: it stopped
    (its history is the chart, up to that day), or it trades on and the vendor's candles are behind (still not served)."""
    if gecko_id(pair):
        return None
    at = _num((_read_quote(pair, now) or {}).get("as_of"))
    if pair + "?" in _refused:
        _refused.add(key or pair)
    return at if at is not None and 0 < at < now - MAX_GAP_DAYS * DAY_S else None


# ── the store ───────────────────────────────────────────────────────────────────────────

def _disk_path(pair: str) -> str:
    return os.path.join(_DISK_DIR, f"{pair}_D.json")


def _key_path(key: str) -> str:
    """`BTCUSD` -> BTCUSD_D.json (the daily copy); `BTCUSD@5` -> BTCUSD_5.json."""
    pair, _, tf = key.partition("@")
    return os.path.join(_DISK_DIR, f"{pair}_{tf or 'D'}.json")


def _load_disk(pair: str) -> Optional[dict]:
    return _load_disk_key(pair)


#: A wick this many times beyond its own body AND both neighbours is a bad print, not a trade anyone can have made.
LONE_PRINT_X = 10.0
#: UTC days whose extremes were real, however far: ETH's flash crash on Coinbase (2017-06-21) and the market-wide
#: crash of 2025-10-10. Nothing on them is trimmed.
_REAL_CRASH_DAYS = frozenset(("2017-06-21", "2025-10-10"))


def _reach(b: dict) -> Tuple[float, float]:
    """(high, low) of a bar as a witness for its neighbour: a wick that is itself impossible vouches for nothing."""
    hi, lo = max(b["o"], b["c"]), min(b["o"], b["c"])
    return (b["h"] if b["h"] < hi * LONE_PRINT_X else hi), (b["l"] if b["l"] * LONE_PRINT_X > lo else lo)


def _trim_lone_prints(series: List[dict]) -> List[dict]:
    """The series with a lone impossible wick cut back to its neighbours. The body is never touched, nor the first
    or the newest bar (a neighbour is missing, and the newest may still be moving).

    ⭐ (2026-12-23) Stocks have this guard (`bars_sanitize._clamp_wicks`); coins had none, and one candle flattened the
    whole chart: ONEUSD's 2026-11-18 high is 55 times its body, YGGUSD's 2026-02-10 low a 54th.
    ⛔ NOT the stock guard's 1.4: on coins those wicks are mostly real (INJ 14.75, KNC, IOTX, KAVA, TRB: the same high
    on Coinbase). Measured over 127 coins' whole history: 10 trims 7 candles, none of them one Coinbase shows.
    ⭐ (2026-12-25) A run of them is cut too: JUPUSD's hours of 2026-12-08 had four lows in a row at a 1,500th of the
    price, and each one vouched for the next."""
    out = None
    # (a bar whose high is under LONE_PRINT_X times its low cannot have such a wick: one comparison a bar, 3.4 ms -> 0.3)
    for i in [i for i, b in enumerate(series) if b["h"] >= b["l"] * LONE_PRINT_X]:
        if not 0 < i < len(series) - 1:
            continue
        b = series[i]
        hi, lo = max(b["o"], b["c"]), min(b["o"], b["c"])
        if b["h"] < hi * LONE_PRINT_X and b["l"] * LONE_PRINT_X > lo:
            continue
        near = _reach(series[i - 1]), _reach(series[i + 1])
        hi, lo = max(hi, near[0][0], near[1][0]), min(lo, near[0][1], near[1][1])
        fix = {}
        if b["h"] >= hi * LONE_PRINT_X:
            fix["h"] = hi
        if b["l"] * LONE_PRINT_X <= lo:
            fix["l"] = lo
        if fix and _date_of(b["t"]).isoformat() not in _REAL_CRASH_DAYS:
            out = out if out is not None else list(series)
            out[i] = {**b, **fix}
    return series if out is None else out


#: An intraday candle this many times outside the range of its own FINISHED day is not this coin's.
OFF_DAY_X = 1.15
#: Two daily closes in a row further apart than this: the daily rows changed coin there, and judge nothing before it.
DAY_JUMP_X = 2.5


def _day_ranges(pair: str, since: float) -> Dict[int, Tuple[float, float]]:
    """{UTC midnight: (low, high)} of `pair`'s final daily rows from `since` on, from the copy held (memory or its packed
    file; no vendor call). A row is final one day after its day ended (`crypto_days`)."""
    rows = max(3, int((_now() - since) // DAY_S) + 3)
    got = _unpack(pair, rows)
    if got is None and _load_packed_file(pair):
        got = _unpack(pair, rows)
    saved = _num((got or {}).get("saved_at"))
    if saved is None:
        return {}
    out: Dict[int, Tuple[float, float]] = {}
    after = None
    for b in reversed(got["series"]):
        if after is not None and not (after / DAY_JUMP_X < b["c"] < after * DAY_JUMP_X):
            break
        after = b["c"]
        if b["t"] + 2 * DAY_S <= saved:
            out[int(b["t"])] = (b["l"], b["h"])
    return out


def _drop_other_coins(pair: str, series: List[dict]) -> List[dict]:
    """Intraday `series` without the candles that are not `pair`'s: one whose open or close is outside its finished day's
    range by `OFF_DAY_X` is DROPPED, one with only a wick out there has the wick cut to its body. The newest bar stays.

    ⭐ (2026-12-25, all 203 coins of the board measured on production) FMP's intraday rows of two coins with one ticker
    are mixed: BEAMUSD's hours of 9 to 13 December jump 35% up and down between Beam and the other BEAM, KAGUSD's before
    mid-November are mostly another KAG's, and MWCUSD has two hours at a 55th of its price. The daily rows held the right
    coin. Four coins had such candles, the other 199 none. Of the 8 coin-days this far apart that Coinbase lists, its
    range was the daily row's on 7, the hours' on none.
    ⛔ NOT nearer than 15%: at 5 to 10% the hours are right as often (ZROUSD's low of 2026-12-04 is missing in its daily
    row). A day under way, or whose row is not final yet, is not judged."""
    if len(series) < 2:
        return series
    days = _day_ranges(pair, series[0]["t"])
    if not days:
        return series
    lim = {t: (l / OFF_DAY_X, h * OFF_DAY_X) for t, (l, h) in days.items()
           if _date_of(t).isoformat() not in _REAL_CRASH_DAYS}
    out, changed = [], False
    for b in series[:-1]:
        d = lim.get(int(b["t"]) // DAY_S * DAY_S)
        if d is not None and (b["l"] < d[0] or b["h"] > d[1]):
            changed = True
            hi, lo = max(b["o"], b["c"]), min(b["o"], b["c"])
            if hi > d[1] or lo < d[0]:
                continue
            b = {**b, "h": hi if b["h"] > d[1] else b["h"], "l": lo if b["l"] < d[0] else b["l"]}
        out.append(b)
    return out + series[-1:] if changed else series


def _clean_intraday(pair: str, series: List[dict]) -> List[dict]:
    """What a held intraday copy is kept as."""
    if pair in WRONG_DAYS:                        # (the newest bar stays: a series is never emptied here)
        series = [b for b in series[:-1] if not _is_wrong_day(pair, _date_of(b["t"]).isoformat())] + series[-1:]
    try:
        series = _drop_other_coins(pair, series)
    except Exception as e:                        # noqa: BLE001 - the vendor's rows stand
        logger.warning("[crypto_bars] day check failed %s: %s", pair, type(e).__name__)
    return _trim_lone_prints(series)


_FIELDS = ("t", "o", "h", "l", "c", "v")
_packed: Dict[str, tuple] = {}        # key -> (the entry without its rows, the newest rows packed, are they all of them)


def _pack(key: str, entry: dict) -> Optional[tuple]:
    """Keep the newest rows of `entry` packed. A row that does not fit six numbers: nothing is kept (the file serves).
    Returns what was packed."""
    keep = PACKED_ROWS if "@" in key else PACKED_DAILY_ROWS
    try:
        series = entry.get("series") or []
        # (one row more than is kept: the oldest packed bar is judged against its neighbour, as in the whole series)
        rows = _trim_lone_prints(series[-keep - 1:])[-keep:]
        flat = array("d", [b[f] for b in rows for f in _FIELDS])
    except (KeyError, TypeError):
        with _lock:
            _packed.pop(key, None)
        return None
    got = ({k: v for k, v in entry.items() if k != "series"}, flat, len(rows) == len(series))
    _keep_packed(key, got)
    return got


def _keep_packed(key: str, got: tuple) -> bool:
    with _lock:
        if key in _packed or len(_packed) < PACKED_MAX:
            _packed[key] = got
            return True
    return False


# ⭐⭐ (2026-12-23) THE PACKED ROWS ARE A FILE TOO, beside the whole one. The memory above belongs to one process: every
# web follower, and every process after a deploy, parsed the whole JSON (up to 950 KB) the first time it met a coin, and
# again each time the leader rewrote it. Measured over 200 real copies: 9.3 ms (33 at worst) against 0.3 (1.0).
# ⛔ It names the JSON it was packed from (that file's time) and answers only for that one, so a write that stopped
# between the two, or an older version of this code that writes the JSON alone, leaves the JSON in charge.

def _packed_path(key: str) -> str:
    return _key_path(key)[:-len(".json")] + ".pack"


def _part(path: str) -> str:
    """The name a file is written under before it takes its own. ⛔ ONE PER PROCESS (2026-12-25): bars-api answers coins
    from many processes while web restarts (`routers/crypto.standin_answer`), and two saving one coin under one name mix
    their bytes or take the file away from each other."""
    return "%s.%d.tmp" % (path, os.getpid())


def _save_packed_file(key: str, got: tuple, json_at: int) -> None:
    """The packed rows of the JSON whose time is `json_at` (ns). A failure costs speed only."""
    meta, flat, whole = got
    path = _packed_path(key)
    try:
        tmp = _part(path)
        with open(tmp, "wb") as fh:
            fh.write(json.dumps([PACKED_FORMAT, json_at, len(flat), whole, meta], separators=(",", ":")).encode() + b"\n")
            fh.write(flat.tobytes())
        os.replace(tmp, path)
    except Exception as e:                        # noqa: BLE001 - the JSON answers
        logger.warning("[crypto_bars] packed save failed %s: %s", key, type(e).__name__)


def _load_packed_file(key: str) -> bool:
    """The packed rows of `key` from their file into memory. False: no file, one packed from another JSON, or a damaged one."""
    try:
        json_at = os.stat(_key_path(key)).st_mtime_ns
        with open(_packed_path(key), "rb") as fh:
            raw = fh.read()
        head = raw.index(b"\n")
        fmt, of, n, whole, meta = json.loads(raw[:head])
        flat = array("d")
        flat.frombytes(raw[head + 1:])
        if fmt != PACKED_FORMAT or of != json_at or n != len(flat) or not n or n % len(_FIELDS) or not isinstance(meta, dict):
            return False
    except FileNotFoundError:
        return False
    except Exception as e:                        # noqa: BLE001 - the JSON answers
        logger.warning("[crypto_bars] packed load failed %s: %s", key, type(e).__name__)
        return False
    return _keep_packed(key, (meta, flat, bool(whole)))


def _unpack(key: str, rows: Optional[int] = None) -> Optional[dict]:
    """The entry of `key` from its packed rows: the newest `rows` of them (None: only when they are the whole
    series). None when they cannot answer."""
    with _lock:
        got = _packed.get(key)
    if not got:
        return None
    meta, flat, whole = got
    n = len(flat) // 6
    if not n or not (whole or (rows is not None and rows <= n)):
        return None
    if rows is not None and rows < n:
        flat = flat[-6 * rows:]
    it = iter(flat)
    return {**meta, "series": [{"t": int(t), "o": o, "h": h, "l": l, "c": c, "v": v}
                               for t, o, h, l, c, v in zip(it, it, it, it, it, it)]}


def warm_packed(pair: str, tf: str) -> bool:
    """Pack `pair` on `tf` from its file when it is not packed yet (the preload, after a restart). True when it read one."""
    key = pair if tf == "D" else _ikey(pair, tf)
    with _lock:
        if key in _packed:
            return False
    if _load_packed_file(key):
        return True
    try:
        json_at = os.stat(_key_path(key)).st_mtime_ns              # before the read: rewritten meanwhile, it is not that one
    except OSError:
        return False
    entry = _read_disk_key(key)
    if entry is None:
        return False
    got = _pack(key, entry)
    if got:
        _save_packed_file(key, got, json_at)      # a copy saved before the packed files: the followers read this one
    return True


def _load_disk_key(key: str) -> Optional[dict]:
    e = _unpack(key)
    if e is None and _load_packed_file(key):
        e = _unpack(key)
    if e is not None:
        return e
    e = _read_disk_key(key)
    if e is not None:
        _pack(key, e)
    return e


def _read_disk_key(key: str) -> Optional[dict]:
    pair = key
    try:
        with open(_key_path(key), "r", encoding="utf-8") as fh:
            entry = json.load(fh)
    except FileNotFoundError:
        return None
    except Exception as e:                        # noqa: BLE001 - an unreadable copy is no copy
        logger.warning("[crypto_bars] disk load failed %s: %s", pair, type(e).__name__)
        return None
    if not isinstance(entry, dict) or not isinstance(entry.get("series"), list) or not entry["series"]:
        return None
    try:
        entry["series"] = _trim_lone_prints(entry["series"])       # a copy saved before the guard
    except (KeyError, TypeError):
        return None                                                # rows that are not bars: no copy
    return entry


def _save_disk(pair: str, entry: dict) -> None:
    _save_disk_key(pair, entry)


def _save_disk_key(key: str, entry: dict) -> None:
    pair = key
    got = _pack(key, entry)
    try:
        os.makedirs(_DISK_DIR, exist_ok=True)
        tmp = _part(_key_path(key))
        with open(tmp, "w", encoding="utf-8") as fh:
            # dumps, not dump: `json.dump` always walks the rows in Python (43 ms of the GIL for a 1-minute copy
            # against 12, on every refresh and every preload job); the bytes are the same.
            fh.write(json.dumps(entry, separators=(",", ":")))
        json_at = os.stat(tmp).st_mtime_ns        # the rename keeps it
        os.replace(tmp, _key_path(key))
    except Exception as e:                        # noqa: BLE001 - memory still holds it
        logger.warning("[crypto_bars] disk save failed %s: %s", pair, type(e).__name__)
        return
    if got:
        _save_packed_file(key, got, json_at)


def _entry(pair: str) -> Optional[dict]:
    """The copy this process holds for `pair` (memory, then disk), or None. No vendor call."""
    with _lock:
        e = _held.get(pair)
    if e:
        return e
    e = _load_disk(pair)
    if e:
        with _lock:
            _held.setdefault(pair, e)
            return _held[pair]
    return None


def _refresh(pair: str) -> bool:
    """One vendor read for `pair` -> memory + disk. False when it got nothing (recorded and
    logged by name; the copy held stays in place)."""
    now = _now()
    _note_read(pair)
    try:
        entry = _build(pair, _entry(pair), now)
    except Exception as e:                        # noqa: BLE001 - never out of a worker thread
        logger.warning("[crypto_bars] refresh %s raised %s", pair, type(e).__name__)
        entry = None
    if not entry:
        _failed_at[pair] = now
        logger.warning("[crypto_bars] refresh FAILED %s: FMP gave no usable daily series; "
                       "%s", pair, "the stored copy stays" if _entry(pair) else "nothing is stored")
        return False
    entry["series"] = _trim_lone_prints(entry["series"])
    with _lock:
        _held[pair] = entry
    _save_disk(pair, entry)
    _failed_at.pop(pair, None)
    return True


def _asks_the_leader(key: str) -> bool:
    """On a web follower the refresh of `key` is the leader's to make (`crypto_mirror`): named to it, never started here."""
    from api.services import crypto_mirror
    if not crypto_mirror.on_follower():
        return False
    crypto_mirror.want(key)
    return True


def refresh_if_due(key: str) -> bool:
    """Start the refresh of `key` (`BTCUSD`, `BTCUSD@5`) when its copy is due, as an answer from it would. True if
    started. (`crypto_mirror`: a follower answered from the copy.)"""
    pair, _, tf = key.partition("@")
    if not is_pair(pair) or (tf and tf not in INTRADAY):
        return False
    entry = _newest_entry(pair, tf, 1) if tf else _entry(pair)
    if not _refresh_due(key, (entry or {}).get("saved_at"), _now(), INTRADAY_TTL_S if tf else TTL_S):
        return False
    return _kick_job(key, lambda: _refresh_intraday(pair, tf)) if tf else _kick(pair)


def _kick(pair: str) -> bool:
    """Start the ONE background refresh for `pair` unless one is running. True if started."""
    if _asks_the_leader(pair):
        return False
    with _lock:
        if pair in _inflight:
            return False
        _inflight.add(pair)

    def _job():
        try:
            _refresh(pair)
        finally:
            with _lock:
                _inflight.discard(pair)
    try:
        _pool.submit(_job)
        return True
    except Exception:                             # noqa: BLE001 - a pool that is shutting down
        with _lock:
            _inflight.discard(pair)
        return False


def _refresh_due(pair: str, saved_at, now: float, ttl: float = TTL_S) -> bool:
    failed = _failed_at.get(pair)
    retry = RETRY_S
    if gecko_id(pair.partition("@")[0]):          # CoinGecko's candles cost credits: read when a new one can be there
        from api.services import crypto_gecko
        ttl, retry = crypto_gecko.ttl(pair, saved_at, now), crypto_gecko.RETRY_S if not pair.endswith("@1") else 10
    elif saved_at is None and pair in _refused:
        retry = REFUSED_RETRY_S
    if failed is not None and now - failed < retry:
        return False
    return saved_at is None or now - float(saved_at) > ttl


# ── intraday (1 5 15 30 60): FMP's New York wall-clock stamps, every hour of every day ────

def _ikey(pair: str, tf: str) -> str:
    return f"{pair}@{tf}"


def _zone():
    from zoneinfo import ZoneInfo
    return ZoneInfo(VENDOR_ZONE)


def ny_wall_to_utc(text: str, fold: int = 0) -> Optional[int]:
    """'YYYY-MM-DD HH:MM[:SS]' as America/New_York wall time -> unix seconds (DST by zoneinfo).
    `fold=1` names the SECOND of the two readings of a fall-back hour. None if it does not parse."""
    try:
        naive = _dt.datetime.fromisoformat(str(text).strip()[:19])
    except ValueError:
        return None
    if naive.tzinfo is not None:
        return None
    return int(naive.replace(tzinfo=_zone(), fold=fold).timestamp())


def _parse_intraday(raw, step: int) -> Dict[int, dict]:
    """FMP intraday rows (newest first) -> {unix start: bar}. A row that does not parse fully,
    has a price not above zero, a high under its low, or a start off the timeframe's grid is
    DROPPED, never repaired. The fall-back night writes 01:00-01:59 twice: walking oldest first,
    the second sighting of a stamp is the later (fold=1) hour."""
    out: Dict[int, dict] = {}
    seen = set()
    rows = list(raw) if isinstance(raw, list) else []
    for r in reversed(rows):
        if not isinstance(r, dict):
            continue
        stamp = str(r.get("date") or "")[:19]
        fold = 1 if stamp in seen else 0
        seen.add(stamp)
        t = ny_wall_to_utc(stamp, fold)
        if t is None or t % step:
            continue
        try:
            o, h, l, c = (float(r[k]) for k in ("open", "high", "low", "close"))
            v_raw = r.get("volume")
            v = float(v_raw) if v_raw is not None else 0.0
        except (KeyError, ValueError, TypeError):
            continue
        if not all(math.isfinite(x) and x > 0 for x in (o, h, l, c)):
            continue
        if h < l or not math.isfinite(v) or v < 0:
            continue
        out[t] = {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}
    return out


def _read_intraday(pair: str, tf: str, frm: Optional[str] = None,
                   to: Optional[str] = None) -> Optional[Dict[int, dict]]:
    """One FMP intraday read (its default depth, or the `frm`..`to` window). None on failure."""
    if gecko_id(pair):
        from api.services import crypto_gecko
        return crypto_gecko.read_candles(pair, tf)
    from api.services import fmp_client
    interval, step = INTRADAY[tf][0], INTRADAY[tf][1]
    _note_read(_ikey(pair, tf))
    try:
        raw = fmp_client.get_crypto_intraday(_info(pair)["fmp"], interval, frm, to,
                                             timeout=FMP_TIMEOUT_S).value
    except fmp_client.FMPNotFound:
        raw = []
    except Exception as e:                        # noqa: BLE001 - recorded, the copy held stays
        logger.warning("[crypto_bars] FMP %s %s %s..%s failed: %s", interval, pair, frm, to,
                       type(e).__name__)
        _note_read(_ikey(pair, tf), e)
        return None
    if not isinstance(raw, list):
        logger.warning("[crypto_bars] FMP %s %s: no list", interval, pair)
        return None
    return _parse_intraday(raw, step)


def _merge_tail(series: List[dict], new: Dict[int, dict], cap: int) -> List[dict]:
    """The held series with a newest read laid over it. When the read does not reach back to
    the held copy's newest bar there may be bars between them nobody read: the held copy is
    dropped (never bridged). Kept to the newest `cap` bars."""
    if not new:
        return series[-cap:]
    if series and min(new) > series[-1]["t"]:
        series = []
    by_t = {b["t"]: b for b in series}
    by_t.update(new)
    return [by_t[t] for t in sorted(by_t)][-cap:]


def _merged(pair: str, tf: str, series: List[dict], new: Dict[int, dict]) -> List[dict]:
    if gecko_id(pair):
        from api.services import crypto_gecko
        return crypto_gecko.merge(series, new, tf, INTRADAY[tf][2])
    return _merge_tail(series, new, INTRADAY[tf][2])


def _note_use(key: str) -> None:
    """Keep at most `INTRADAY_MEM_MAX` intraday series in memory (the least recently used go;
    their disk copies stay). Caller holds `_lock`."""
    if key in _intra_lru:
        _intra_lru.remove(key)
    _intra_lru.append(key)
    while len(_intra_lru) > INTRADAY_MEM_MAX:
        _held.pop(_intra_lru.pop(0), None)


def _newest_entry(pair: str, tf: str, rows: int) -> Optional[dict]:
    """At least the newest `rows` of the copy held, without parsing a file when memory has them."""
    key = _ikey(pair, tf)
    with _lock:
        if key in _held:
            _note_use(key)
            return _held[key]
    got = _unpack(key, rows)
    if got is None and _load_packed_file(key):
        got = _unpack(key, rows)
    return got or _ientry(pair, tf)


def _ientry(pair: str, tf: str) -> Optional[dict]:
    key = _ikey(pair, tf)
    with _lock:
        e = _held.get(key)
        if e:
            _note_use(key)
            return e
    e = _load_disk_key(key)
    if e:
        with _lock:
            _held.setdefault(key, e)
            _note_use(key)
            return _held[key]
    return None


def _istore(key: str, entry: dict) -> None:
    entry["series"] = _clean_intraday(key.partition("@")[0], entry["series"])
    with _lock:
        _held[key] = entry
        _note_use(key)
    _save_disk_key(key, entry)


def _tail_window(tf: str, series: List[dict], now: float) -> Tuple[Optional[str], Optional[str]]:
    """(from, to) New York days that join the held series to now, or (None, None): nothing held, or its newest bar
    is further back than one window (`INTRADAY[tf][3]` days) and the default depth is the read to make."""
    if not series:
        return None, None
    newest = int(series[-1]["t"])
    if now - newest > INTRADAY[tf][3] * DAY_S:
        return None, None
    z = _zone()
    return (_dt.datetime.fromtimestamp(newest - TAIL_BACK_S, z).date().isoformat(),
            _dt.datetime.fromtimestamp(now, z).date().isoformat())


def _refresh_intraday(pair: str, tf: str) -> bool:
    """The newest bars merged onto the held series: the days since its newest bar (`_tail_window`), or FMP's default
    depth when nothing usable is held and once every `DEEP_REREAD_S` while the pair is viewed.
    ⛔ A copy that is BEHIND always reads the tail first, whatever is due: a member is waiting on it (`catching_up`)
    and the deep read is slower than that wait. The deep read then runs on the next refresh, on a current copy, which
    nobody waits for. `deep_at` moves only when the default depth was really read (None: never, so it is due)."""
    key = _ikey(pair, tf)
    now = _now()
    deep_at = now
    try:
        held = _ientry(pair, tf)
        held_deep, saved = _num((held or {}).get("deep_at")), _num((held or {}).get("saved_at"))
        deep_due = held_deep is None or now - held_deep >= DEEP_REREAD_S
        behind = saved is None or now - saved > BEHIND_S
        frm = to = None
        if behind or not deep_due:
            frm, to = _tail_window(tf, (held or {}).get("series") or [], now)
            if frm is not None:
                deep_at = held_deep
        new = _read_intraday(pair, tf, frm, to)
        if new == {} and not (held or {}).get("series"):
            ended = _last_trade(pair, now, key)   # FMP's default depth is counted back from today
            if ended is not None:
                day = _dt.datetime.fromtimestamp(ended, _zone()).date()
                new = _read_intraday(pair, tf, (day - _dt.timedelta(days=INTRADAY[tf][3])).isoformat(), day.isoformat())
        series = None if new is None else _merged(pair, tf, (held or {}).get("series") or [], new)
    except Exception as e:                        # noqa: BLE001 - never out of a worker thread
        logger.warning("[crypto_bars] intraday refresh %s raised %s", key, type(e).__name__)
        series = None
    if not series:
        _failed_at[key] = now
        logger.warning("[crypto_bars] refresh FAILED %s: FMP gave no usable bars", key)
        return False
    entry = {"saved_at": now, "deep_at": deep_at, "series": series}
    was = (held or {}).get("series") or []
    if behind and was:
        entry["caught_up"] = {"from": was[-1]["t"], "at": now}
    elif held and held.get("caught_up"):
        entry["caught_up"] = held["caught_up"]
    _istore(key, entry)
    _failed_at.pop(key, None)
    return True


def _deep_intraday(pair: str, tf: str, before_t: int) -> bool:
    """One older window (`INTRADAY[tf][3]` days ending at the New York day of `before_t`)
    prepended to the held series. Nothing older found: that point is the floor (asked no more)."""
    key = _ikey(pair, tf)
    held = _ientry(pair, tf)
    series = (held or {}).get("series") or []
    if not series:
        return False
    if gecko_id(pair):                            # one read gave all there is
        _deep_floor[key] = series[0]["t"]
        return True
    end_day = _dt.datetime.fromtimestamp(before_t, _zone()).date()
    start_day = end_day - _dt.timedelta(days=INTRADAY[tf][3])
    try:
        got = _read_intraday(pair, tf, start_day.isoformat(), end_day.isoformat())
    except Exception:                             # noqa: BLE001
        got = None
    if got is None:
        return False
    oldest = series[0]["t"]
    older = {t: b for t, b in got.items() if t < oldest}
    if older:                                     # another coin's candles are not older history: they would be dropped
        kept = _clean_intraday(pair, [older[t] for t in sorted(older)] + series[:1])      # at every store, and read again
        older = {b["t"]: b for b in kept if b["t"] < oldest}
    if not older:
        _deep_floor[key] = oldest
        return True
    cap = INTRADAY[tf][2]
    merged = [older[t] for t in sorted(older)] + series
    latest = _ientry(pair, tf) or held            # a tail refresh may have landed meanwhile
    if latest is not held:
        tail = {b["t"]: b for b in latest.get("series") or []}
        merged = [b for b in merged if b["t"] not in tail] + [tail[t] for t in sorted(tail)]
        merged.sort(key=lambda b: b["t"])
    _istore(key, {**(latest or held), "series": merged[-cap:]})
    return True


def _kick_job(key: str, fn) -> bool:
    """Start the ONE background job for `key` unless one is running. True if started."""
    if _asks_the_leader(key):
        return False
    with _lock:
        if key in _inflight:
            return False
        _inflight.add(key)

    def _job():
        try:
            fn()
        finally:
            with _lock:
                _inflight.discard(key)
    try:
        _pool.submit(_job)
        return True
    except Exception:                             # noqa: BLE001 - a pool that is shutting down
        with _lock:
            _inflight.discard(key)
        return False


def _ny_day_end(day_text) -> Optional[int]:
    """`to=YYYY-MM-DD` (a New York day, as the chart sends it) -> the unix second it ends."""
    if not isinstance(day_text, str) or not day_text.strip():
        return None
    try:
        d = _dt.date.fromisoformat(day_text.strip()[:10])
    except ValueError:
        return None
    nxt = d + _dt.timedelta(days=1)
    return int(_dt.datetime(nxt.year, nxt.month, nxt.day, tzinfo=_zone()).timestamp())


def _since_unix(since) -> Optional[int]:
    if isinstance(since, bool) or since in (None, ""):
        return None
    try:
        s = int(str(since).strip())
    except ValueError:
        return None
    if s <= 0:
        return None
    return s // 1000 if s > 10_000_000_000 else s


def _serve_intraday(pair: str, tf: str, bars, since, to, viewed: bool = True) -> Tuple[int, dict]:
    key = _ikey(pair, tf)
    step = INTRADAY[tf][1]
    head = {"ticker": pair, "tf": tf}
    now = _now()
    try:
        limit = max(1, int(bars))
    except (TypeError, ValueError):
        limit = 200
    # one row more than asked: the newest may be withheld below
    entry = _newest_entry(pair, tf, limit + 1) if _ny_day_end(to) is None else _ientry(pair, tf)
    saved_at = entry.get("saved_at") if entry else None
    if _refresh_due(key, saved_at, now, INTRADAY_TTL_S):
        _kick_job(key, lambda: _refresh_intraday(pair, tf))
    if not entry:
        with _lock:
            building = key in _inflight or key in _refused
        if building:
            return 503, {**head, "bars": [], "error": "warming"}
        entry = _ientry(pair, tf)
        if not entry:
            return 200, {**head, "bars": [], "no_data": True, "reason": "no_provider_data",
                         "source": source_of(pair), "refreshed_at": None, "refresh_state": "failed"}
        saved_at = entry.get("saved_at")
    series = entry["series"]
    to_s = _ny_day_end(to)
    live = (_live_watch if viewed else _live_priced)(pair) if to_s is None else None
    folded, prov_from = (series, None)
    if live:
        folded, prov_from = _live_fold_intraday(pair, series, step, saved_at, now)
    if prov_from is not None:
        series = folded
    # the newest bar, stored while it was forming, whose minute(s) have ended since: its close
    # is a mid-bar print, and the settled bar comes with the next refresh (a bar the live prices
    # rebuilt is kept: its close is the newest live price)
    elif series and saved_at is not None and float(saved_at) < series[-1]["t"] + step <= now:
        series = series[:-1]
    body_extra = {}
    if to_s is not None:
        series = [b for b in series if b["t"] < to_s]
        held_oldest = entry["series"][0]["t"] if entry["series"] else None
        floor = _deep_floor.get(key)
        cap_full = len(entry["series"]) >= INTRADAY[tf][2]
        # the window asked reaches past the oldest bar held: read the older window, once
        if (held_oldest is not None and len(series) < limit and not cap_full
                and (floor is None or floor > held_oldest)):
            _kick_job(key + "<", lambda: _deep_intraday(pair, tf, held_oldest))
            with _lock:
                if (key + "<") in _inflight:
                    body_extra["filling"] = True
    out = series[-limit:] if len(series) > limit else list(series)
    newest = out[-1] if out else None
    since_t = _since_unix(since) if to_s is None else None
    if since_t is not None:
        floor = since_t
        if live:
            # re-send the recent bars: FMP's real bar replaces a provisional one the chart holds
            floor = min(since_t, int(now) - step - LIVE_RESEND_S)
            caught = entry.get("caught_up") or {}
            if caught and now - float(caught["at"]) <= CAUGHT_UP_RESEND_S:
                floor = min(floor, int(caught["from"]))
        out = [b for b in out if b["t"] >= floor]
    forming = bool(newest and newest["t"] <= now < newest["t"] + step)
    body = {**head, "bars": [dict(b) for b in out], "source": source_of(pair),
            "refreshed_at": float(saved_at) if saved_at else None,
            "refresh_state": _state(key, saved_at, now, INTRADAY_TTL_S),
            "newest_bar_is_forming": forming if newest else None, **body_extra}
    partial = _partial_from(tf, out, saved_at, forming)
    if partial is not None:
        body["partial_from"] = partial
    if since_t is not None:
        body["delta"] = True
    body.update(_contract_fields(pair, tf, newest if forming else None, now))
    if live:
        _live_fields(body, pair, prov_from, False,
                     entry["series"][-1].get("c") if entry.get("series") else None)
        _refreshing_cadence(body, key)
    return 200, body


# ── preload (the top 150, kept warm on disk by `api/services/crypto_preload.py`) ──────────

def _claim(key: str) -> bool:
    """Take the ONE job slot of `key` (the same set member refreshes use). False: one runs."""
    with _lock:
        if key in _inflight:
            return False
        _inflight.add(key)
        return True


def _release(key: str) -> None:
    with _lock:
        _inflight.discard(key)


def disk_saved_at(pair: str, tf: str) -> Optional[float]:
    """When the disk copy of `pair` on `tf` was written (the file's own time), or None."""
    try:
        return os.path.getmtime(_key_path(pair if tf == "D" else _ikey(pair, tf)))
    except OSError:
        return None


def held_fresh(pair: str, tf: str, ttl: float) -> bool:
    """Does MEMORY hold a copy of `pair` on `tf` saved within `ttl`? (Someone is viewing it: the
    member path keeps it fresh, the preload leaves it alone.)"""
    with _lock:
        e = _held.get(pair if tf == "D" else _ikey(pair, tf))
    saved = (e or {}).get("saved_at")
    return saved is not None and _now() - float(saved) <= ttl


def preload_intraday(pair: str, tf: str) -> str:
    """One top-up of `pair` on intraday `tf` -> DISK. "done", "busy" (a member's refresh of it is
    running) or "failed". One FMP read: from the New York day of the newest bar held to today
    (the default depth when nothing usable is held). ⛔ MEMORY IS NOT TOUCHED unless it already
    holds this series (then it gets the new copy): the preload never evicts what members view
    (`INTRADAY_MEM_MAX`). Never raises."""
    key = _ikey(pair, tf)
    if not _claim(key):
        return "busy"
    try:
        now = _now()
        with _lock:
            mem = _held.get(key)
        held = mem or _load_disk_key(key)
        series = (held or {}).get("series") or []
        frm = to = None
        if series:
            frm, to = _tail_window(tf, series, now)
            if frm is None:
                series = []                       # too far behind: start again at the default depth
        new = _read_intraday(pair, tf, frm, to)
        merged = None if new is None else _merged(pair, tf, series, new)
        if not merged:
            _failed_at[key] = now
            return "failed"
        # when the default depth was last read is kept (a top-up is not one): a member's refresh knows when it is due
        entry = {"saved_at": now, "deep_at": now if frm is None else (held or {}).get("deep_at"),
                 "series": _clean_intraday(pair, merged)}
        _save_disk_key(key, entry)
        with _lock:
            if key in _held:
                _held[key] = entry
        _failed_at.pop(key, None)
        return "done"
    except Exception as e:                        # noqa: BLE001 - never out of the preload thread
        logger.warning("[crypto_bars] preload %s raised %s", key, type(e).__name__)
        return "failed"
    finally:
        _release(key)


def preload_daily(pair: str) -> str:
    """One daily build of `pair` (a tail read; the whole history when none is held or it is a week
    old) -> DISK. Memory only when it already holds the pair. "done" / "busy" / "failed"."""
    if not _claim(pair):
        return "busy"
    try:
        now = _now()
        with _lock:
            mem = _held.get(pair)
        entry = _build(pair, mem or _load_disk(pair), now)
        if not entry:
            _failed_at[pair] = now
            return "failed"
        entry["series"] = _trim_lone_prints(entry["series"])
        _save_disk(pair, entry)
        with _lock:
            if pair in _held:
                _held[pair] = entry
        _failed_at.pop(pair, None)
        return "done"
    except Exception as e:                        # noqa: BLE001
        logger.warning("[crypto_bars] preload %s raised %s", pair, type(e).__name__)
        return "failed"
    finally:
        _release(pair)


def health() -> dict:
    """The crypto section of the admin API health answer (`routers/admin_api_health`). Names,
    counts and ages only: no key, no URL, no price. Never raises."""
    now = _now()
    out: Dict[str, Any] = {"switch": mode()}
    saved = _list_state.get("saved_at")
    out["fmp_pair_list"] = {"pairs": len(_listed), "age_s": None if saved is None else round(now - float(saved)),
                            "not_served_site_tickers": len(collisions())}
    try:
        from api.services import crypto_live
        st = crypto_live.status()
        b = st.get("budget") or {}
        last = st.get("last_update_at")
        out["stream"] = {"connected": bool(st.get("connected")), "subscribed_coins": st.get("subscribed") or [],
                         "subscribed_count": len(st.get("subscribed") or []), "viewed_coins": len(st.get("viewed") or []),
                         "last_update_age_s": None if last is None else round(now - float(last), 1),
                         "reconnects": st.get("reconnects"), "last_error": st.get("last_error"),
                         "cap_reached_day": st.get("cap_day")}
        out["coingecko"] = {"plan": b.get("plan"), "configured": bool(b.get("configured")), "day": b.get("day"),
                            "rest_calls_today": b.get("calls"), "rest_calls_cap": b.get("daily_cap"),
                            "stream_credits_today": b.get("stream_credits"),
                            "stream_credits_cap": b.get("stream_daily_credit_cap"),
                            "coin_calls_today": b.get("coin_calls"), "coin_calls_cap": b.get("coin_calls_cap"),
                            "worst_month_credits": b.get("worst_month_credits"),
                            "plan_monthly_credits": b.get("plan_monthly_credits")}
    except Exception as e:                        # noqa: BLE001
        out["stream"] = {"error": type(e).__name__}
    try:
        from api.services import crypto_fmp_live
        out["fmp_live"] = crypto_fmp_live.status()       # the first live source (2026-12-07): counts, ages, the day's bytes
    except Exception as e:                        # noqa: BLE001
        out["fmp_live"] = {"error": type(e).__name__}
    try:
        from api.services import crypto_markets
        out["markets"] = crypto_markets.status()
    except Exception as e:                        # noqa: BLE001
        out["markets"] = {"error": type(e).__name__}
    try:
        from api.services import crypto_preload
        out["preload"] = crypto_preload.status()
    except Exception as e:                        # noqa: BLE001
        out["preload"] = {"error": type(e).__name__}
    try:
        from api.services import crypto_mirror
        out["mirror"] = crypto_mirror.status()
    except Exception as e:                        # noqa: BLE001
        out["mirror"] = {"error": type(e).__name__}
    try:
        from api.services import crypto_recorder
        out["recorder"] = {**crypto_recorder.status(), "packed_series": len(_packed)}
    except Exception as e:                        # noqa: BLE001
        out["recorder"] = {"error": type(e).__name__}
    try:
        from api.services import crypto_gecko
        out["coingecko_coins"] = crypto_gecko.status()       # the coins FMP does not carry (2026-12-27)
    except Exception as e:                        # noqa: BLE001
        out["coingecko_coins"] = {"error": type(e).__name__}
    d = diverged_pairs(now)
    out["price_check"] = {"threshold_pct": DIVERGE_PCT, "diverged_count": len(d), "diverged": d}
    return out


# ── serve ───────────────────────────────────────────────────────────────────────────────

def _bucket_start(tf: str, d: _dt.date) -> _dt.date:
    if tf == "W":
        return d - _dt.timedelta(days=d.weekday())        # the week's Monday (UTC)
    if tf == "M":
        return d.replace(day=1)
    return d


def _bucket_end(tf: str, start: _dt.date) -> _dt.date:
    if tf == "W":
        return start + _dt.timedelta(days=7)
    if tf == "M":
        return (start.replace(day=28) + _dt.timedelta(days=4)).replace(day=1)
    return start + _dt.timedelta(days=1)


def bucket_bounds(tf: str, t) -> Optional[Tuple[int, int]]:
    """[start, end) in unix seconds of the UTC day / week / month the bar keyed `t` covers."""
    if tf not in DAILY_TFS or isinstance(t, bool) or not isinstance(t, (int, float)):
        return None
    start = _bucket_start(tf, _date_of(t))
    return _utc_midnight(start), _utc_midnight(_bucket_end(tf, start))


def _label(tf: str, t) -> str:
    """The key a served bar carries: 'YYYY-MM-DD' of the UTC day (D), of the FRIDAY of the
    Monday-to-Sunday week (W), or of the month's 1st (M). `t` is the bucket's first UTC
    midnight. The same keys `bars_fetch._resample_weekly_iso` / `_resample_monthly_iso`
    give a stock, so every weekly and monthly reader on the chart lines up."""
    d = _date_of(t)
    if tf == "W":
        d = d + _dt.timedelta(days=4)
    return d.isoformat()


def _aggregate(series: List[dict], tf: str) -> List[dict]:
    """Daily bars -> weekly (Monday to Sunday, UTC) or monthly bars, keyed at the bucket's
    first UTC midnight. Arithmetic on the rows held; nothing is asked of a vendor."""
    if tf == "D":
        return series
    out: List[dict] = []
    for b in series:
        key = _utc_midnight(_bucket_start(tf, _date_of(b["t"])))
        if out and out[-1]["t"] == key:
            cur = out[-1]
            cur["h"] = max(cur["h"], b["h"])
            cur["l"] = min(cur["l"], b["l"])
            cur["c"] = b["c"]
            cur["v"] += b["v"]
        else:
            out.append({"t": key, "o": b["o"], "h": b["h"], "l": b["l"], "c": b["c"], "v": b["v"]})
    return out


#: Days one bucket of a daily timeframe can span.
_BUCKET_DAYS = {"D": 1, "W": 7, "M": 31}


def _rows_for(series: List[dict], tf: str, limit: int, since_s: Optional[str]) -> List[dict]:
    """The newest daily rows that can reach an answer of `limit` `tf` bars after `since_s` (None: no `since=`); the
    rest are never summed or labelled. ⭐ (2026-12-23) A daily chart asks every few seconds and is sent one or two bars;
    all 5,127 of Bitcoin's days were walked for it (8.6 ms of the web process each time, 12.9 ms weekly).
    One bucket more than asked is kept, so a first bucket cut in the middle is never one that is served."""
    span = _BUCKET_DAYS[tf]
    keep = (limit + 1) * span
    if since_s is not None:
        first = _utc_midnight(_dt.date.fromisoformat(since_s)) - 2 * span * DAY_S
        n = 0
        for b in reversed(series):
            if b["t"] < first or n >= keep:
                break
            n += 1
        keep = max(n, 2 * span)                   # the newest bucket is always read (it is described in the answer)
    return series[-keep:] if len(series) > keep else series


def _withhold_ended_partial(series: List[dict], saved_at, now: float) -> List[dict]:
    """`series` without a newest daily bar that was still forming when the copy was stored and
    whose day has ended since: its close is a print from mid-day, and the settled bar comes
    with the next refresh (the rule `index_bars._settled_partial_withheld` applies intraday)."""
    if not series or saved_at is None:
        return series
    end = int(series[-1]["t"]) + DAY_S
    if float(saved_at) < end <= now:
        return series[:-1]
    return series


def _own_yesterday(pair: str, series: List[dict], now: float) -> List[dict]:
    """`series` with the UTC day that ended last added up from the held intraday candles (`crypto_days.ended`): FMP's
    row for it is not final for hours. Its volume is never less than FMP's (an older day's is the larger of the two).
    Unchanged when the candles do not cover the whole day. Input never mutated."""
    start = int(now) - int(now) % DAY_S - DAY_S
    if not series or series[-1]["t"] < start - DAY_S:
        return series
    try:
        from api.services import crypto_days
        own = crypto_days.ended(pair, start)
    except Exception as e:                        # noqa: BLE001 - FMP's row stands
        logger.warning("[crypto_bars] own day failed: %s", type(e).__name__)
        own = None
    if own is None:
        return series
    i = len(series)
    while i > 0 and series[i - 1]["t"] >= start:
        i -= 1
    tail = series[i:]
    if tail and tail[0]["t"] == start:
        own["v"] = max(own["v"], float(tail[0].get("v") or 0.0))
        tail = tail[1:]
    return series[:i] + [own] + tail


def _parse_since(since) -> Optional[str]:
    """`since=` as a bar key to compare served keys against, else None. The chart sends the
    key of the newest bar it holds ('YYYY-MM-DD'); a unix time (seconds or milliseconds) is
    read as the UTC day it falls in."""
    if isinstance(since, bool) or since in (None, ""):
        return None
    text = str(since).strip()
    try:
        return _dt.date.fromisoformat(text[:10]).isoformat()
    except ValueError:
        pass
    try:
        s = int(text)
    except ValueError:
        return None
    if s <= 0:
        return None
    try:
        return _date_of(s // 1000 if s > 10_000_000_000 else s).isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def _parse_to(to) -> Optional[int]:
    """`to=YYYY-MM-DD` as the unix second that day ends (UTC), else None."""
    if not isinstance(to, str) or not to.strip():
        return None
    try:
        return _utc_midnight(_dt.date.fromisoformat(to.strip()[:10])) + DAY_S
    except ValueError:
        return None


def _state(pair: str, saved_at, now: float, ttl: float = TTL_S) -> str:
    failed = _failed_at.get(pair)
    if failed is not None and (saved_at is None or failed >= float(saved_at)):
        return "failed"
    if saved_at is None or now - float(saved_at) > ttl:
        return "stale"
    return "fresh"


def serve_bars(symbol, tf="D", bars=200, since=None, to=None, viewed: bool = True) -> Tuple[int, dict]:
    """(HTTP status, body) for one pair's bars. The caller has already checked the pair and
    the switch. Never raises and never waits on the vendor.

      200 bars            the series (possibly a `since=` delta), with `source`,
                          `refreshed_at`, `refresh_state`, `newest_bar_is_forming` and the bar
                          contract's identity fields;
      200 no_data         a timeframe not served for a pair (`timeframe_not_carried`), or
                          nothing stored and the newest read got nothing (`no_provider_data`);
      503 error: warming  nothing stored yet and the one background build is running, or the vendor refused it
                          (`_refused`): ask again.

    `viewed` False: the server reads them for itself (`held_candles`), so the pair does not join the one-second feed.
    """
    pair = normalize(symbol)
    tf_s = tf if isinstance(tf, str) else "D"
    head = _as_asked(symbol, {"ticker": pair, "tf": tf_s}, "ticker")
    if tf_s in INTRADAY:
        status, body = _serve_intraday(pair, tf_s, bars, since, to, viewed)
        return status, _as_asked(symbol, body, "ticker")
    if tf_s not in DAILY_TFS:
        return 200, {**head, "bars": [], "no_data": True, "reason": "timeframe_not_carried",
                     "source": SOURCE}
    now = _now()
    entry = _entry(pair)
    saved_at = entry.get("saved_at") if entry else None
    if _refresh_due(pair, saved_at, now):
        _kick(pair)
    if not entry:
        with _lock:
            building = pair in _inflight or pair in _refused
        if building:
            return 503, {**head, "bars": [], "error": "warming"}
        entry = _entry(pair)                      # the build may have landed just now
        if not entry:
            return 200, {**head, "bars": [], "no_data": True, "reason": "no_provider_data",
                         "source": source_of(pair), "refreshed_at": None, "refresh_state": "failed"}
        saved_at = entry.get("saved_at")
    daily = _own_yesterday(pair, _withhold_ended_partial(entry["series"], saved_at, now), now)
    to_s = _parse_to(to)
    live = (_live_watch if viewed else _live_priced)(pair) if to_s is None else None
    prov_from = None
    if live:
        daily, prov_from = _live_fold_daily(pair, daily, now)
    if to_s is not None:
        daily = [b for b in daily if b["t"] < to_s]
    since_s = _parse_since(since)
    try:
        limit = max(1, int(bars))
    except (TypeError, ValueError):
        limit = 200
    buckets = _aggregate(_rows_for(daily, tf_s, limit, since_s), tf_s)
    bounds = bucket_bounds(tf_s, buckets[-1]["t"]) if buckets else None
    out = [{**b, "t": _label(tf_s, b["t"])} for b in buckets]
    newest = out[-1] if out else None
    if since_s is not None:
        out = [b for b in out if b["t"] > since_s]
    if len(out) > limit:
        out = out[-limit:]
    forming = bool(bounds and bounds[0] <= now < bounds[1])
    body = {**head, "bars": out, "source": source_of(pair),
            "refreshed_at": float(saved_at) if saved_at else None,
            "refresh_state": _state(pair, saved_at, now),
            "newest_bar_is_forming": forming if newest else None}
    partial = _partial_from(tf_s, out, saved_at, forming)
    if partial is not None:
        body["partial_from"] = partial
    if since_s is not None:
        body["delta"] = True
    body.update(_contract_fields(pair, tf_s, newest if forming else None, now))
    if live:
        _live_fields(body, pair, prov_from, True,
                     entry["series"][-1].get("c") if entry.get("series") else None)
        _refreshing_cadence(body, pair)
    return 200, body


#: FMP's own bars lag about two minutes: a copy stored at `saved_at` is complete up to this long before it.
VENDOR_LAG_S = 150


def _recorded_since(pair: str, series: List[dict], saved_at: float, step: int) -> bool:
    """Were `pair`'s prices recorded without a hole since the held copy's data ends (`crypto_recorder`)? Then the bars
    since were built from them (`_live_fold_intraday`) and the answer is complete. A hole a bar can hide in is one
    shorter than the bar: 45 s on the 1-minute chart, four fifths of a bar above it."""
    from api.services import crypto_recorder
    since = min(float(series[-1]["t"]) + step, saved_at - VENDOR_LAG_S)
    return crypto_recorder.covered(pair, since, max_hole_s=max(45.0, 0.8 * step))


def catching_up(symbol, tf, to=None) -> bool:
    """Is a better answer than the one just served about to land? True while this pair's refresh runs and the copy
    held is BEHIND (none at all, or older than `BEHIND_S` with a bar ended since it was stored), or while the pair's
    first live price is on its way (the forming candle is drawn from it). Memory only: no disk, no vendor, starts
    nothing. A scroll-back read (`to=`) never waits. Never raises."""
    try:
        if _parse_to(to) is not None:
            return False
        pair, now = normalize(symbol), _now()
        if tf in INTRADAY:
            key, step = _ikey(pair, tf), INTRADAY[tf][1]
        elif tf in DAILY_TFS:
            key, step = pair, DAY_S
        else:
            return False
        with _lock:
            running = key in _inflight
            entry = _held.get(key)
        if entry is None and tf in INTRADAY:
            entry = _unpack(key, 1)
        if entry is None:
            return running
        saved = _num(entry.get("saved_at"))
        if running and (saved is None or (now - saved > BEHIND_S and int(saved) // step < int(now) // step)):
            return not (tf in INTRADAY and saved is not None and _recorded_since(pair, entry["series"], saved, step))
        from api.services import crypto_fmp_live
        if gecko_id(pair):
            from api.services import crypto_gecko
            return crypto_gecko.connecting(pair)
        return crypto_fmp_live.first_price_due(pair)
    except Exception:                             # noqa: BLE001 - no wait, the answer already served stands
        return False


#: (2026-12-06, production) While a viewed pair's stale copy is being re-read, the chart asks again this soon.
#: Seen on BTCUSD: the first answer after hours unviewed served a 7-hour-old day bar (close 43,746, high 44,387) while
#: the live price was 45,824 and the day's high 47,126; the refresh it started landed within a second, but the chart
#: kept the old bar until its next 5 s poll. The bars it re-reads cost no vendor call (the copy is in memory once read).
REFRESHING_POLL_MS = 1000


def _refreshing_cadence(body: dict, key: str) -> None:
    """A viewed pair's answer served from a stale copy whose refresh is running: ask again in `REFRESHING_POLL_MS`."""
    if body.get("refresh_state") != "stale":
        return
    with _lock:
        running = key in _inflight
    if running:
        cur = body.get("live_poll_ms")
        body["live_poll_ms"] = min(int(cur), REFRESHING_POLL_MS) if isinstance(cur, (int, float)) else REFRESHING_POLL_MS


# ── the live feed (CoinGecko, `api/services/crypto_live.py`) ─────────────────────────────

def held_candles(symbol, tf: str, count: int) -> List[dict]:
    """The candles a member sees on this coin's chart, oldest first ([{t, o, h, l, c, v}], [] while none is held), for a
    server job that reads a stock's from `bars_sqlite` (2026-12-26: indicator alerts, Chart IQ, patterns). `t` is that
    store's key: unix seconds on an intraday bar, YYYYMMDD on a day, a week (its Friday) or a month (its 1st). Never waits
    on the vendor and never raises; the newest bar may still be forming. A coin that stopped trading has its history on its
    chart and no days here: its last one is not today's to a pattern, a fact or an alert."""
    try:
        status, body = serve_bars(symbol, tf, max(1, int(count)), viewed=False)
        rows = body.get("bars") or [] if status == 200 else []
        day = tf in DAILY_TFS
        if day and rows and (_utc_today(_now()) - _date_of(_entry(normalize(symbol))["series"][-1]["t"])).days > MAX_GAP_DAYS:
            return []
        return [{"t": int(str(b["t"]).replace("-", "")) if day else int(b["t"]),
                 **{k: float(b.get(k) or 0.0) for k in ("o", "h", "l", "c", "v")}} for b in rows]
    except Exception as e:                        # noqa: BLE001 - no candles this time; the next read asks again
        logger.warning("[crypto_bars] held candles failed: %s", type(e).__name__)
        return []


def _live_priced(pair: str) -> Optional[str]:
    """`_live_watch` for a reader that is no viewer: the recorder's prices are here already (the ~200 on the board); any
    other pair rides the list feed, a read every few seconds. Never raises."""
    try:
        from api.services import crypto_fmp_live, crypto_recorder
        if not crypto_recorder.holds(pair) and not gecko_id(pair):
            _list_watch([pair])
        return crypto_fmp_live.SOURCE if crypto_fmp_live.latest(pair) else None
    except Exception as e:                        # noqa: BLE001
        logger.warning("[crypto_bars] live read failed: %s", type(e).__name__)
        return None


def _live_watch(pair: str) -> Optional[str]:
    """Mark `pair` as viewed by the live feeds; a truthy name when one will price it, else None (no key, switch
    off, no coin). Never raises: a feed problem leaves the answer exactly as it was.
    ⭐ (2026-12-07) FMP's own quote first (`crypto_fmp_live`: 1-2 s old, every pair, no day allowance). CoinGecko's
    stream is asked only while FMP's feed is not healthy, so its day allowance is kept for the day it is needed.
    On a web follower the leader's feed is told, and its prices are here already (`crypto_mirror`)."""
    try:
        from api.services import crypto_fmp_live, crypto_live, crypto_mirror
        if crypto_mirror.on_follower():
            crypto_mirror.view(pair)
            return crypto_fmp_live.SOURCE if crypto_fmp_live.latest(pair) else None
        if gecko_id(pair):
            from api.services import crypto_gecko
            return crypto_gecko.SOURCE if crypto_gecko.watch(pair) else None
        armed = crypto_fmp_live.watch(pair)
        if armed and crypto_fmp_live.healthy():
            return crypto_fmp_live.SOURCE
        return crypto_live.watch(pair) or (crypto_fmp_live.SOURCE if armed else None)
    except Exception as e:                        # noqa: BLE001
        logger.warning("[crypto_bars] live watch failed: %s", type(e).__name__)
        return None


#: (2026-12-06) A held FMP quote read within this long is the live prices' reference: a chart reads the pair's quote
#: every 10 s while it is open, so a viewed pair always has one. It is never fetched for this (no vendor call).
LIVE_REF_MAX_AGE_S = 300
#: An intraday copy stored longer ago than this has an OLD newest close (a disk copy from the preload, a refresh
#: that failed): measured against it, the live prices get the wide band (`crypto_live.STALE_REF_BAND`).
STALE_CLOSE_S = 900


def _live_ref(pair: str, now: float) -> Optional[float]:
    """FMP's own live quote price for `pair` when one was read within `LIVE_REF_MAX_AGE_S`, else None."""
    with _lock:
        held = _quotes.get(pair)
    if not held:
        return None
    price, at = _num(held.get("price")), _num(held.get("fetched_at"))
    if price is None or price <= 0 or at is None or now - at > LIVE_REF_MAX_AGE_S:
        return None
    return price


def _live_fold_intraday(pair, series, step, saved_at, now):
    try:
        from api.services import crypto_live
        ref = _live_ref(pair, now)
        band = None
        if ref is None and saved_at is not None and now - float(saved_at) > STALE_CLOSE_S:
            band = crypto_live.STALE_REF_BAND           # the newest close is old: only a wrong match is refused
        return crypto_live.overlay_intraday(pair, series, step, saved_at, now, ref=ref, band=band)
    except Exception as e:                        # noqa: BLE001
        logger.warning("[crypto_bars] live fold failed: %s", type(e).__name__)
        return series, None


#: A held quote read longer ago than this does not describe today's candle any more.
LIVE_DAY_MAX_AGE_S = 60
#: A recorded pair's full quote is read every two minutes (`crypto_recorder.FULL_EVERY_S`), its prices every four seconds.
RECORDED_DAY_MAX_AGE_S = 240
#: For this long after 00:00 UTC the quote's day fields may still be yesterday's: not used.
DAY_ROLL_GRACE_S = 120


def _live_day(pair: str, series: List[dict], now: float) -> Optional[dict]:
    """Today's own open / high / low / price from FMP's held quote (`{o, h, l, c}`), or None.

    WHY (2026-12-07, measured): FMP starts a day's END-OF-DAY row hours after 00:00 UTC (at 04:31 UTC the newest
    row was still yesterday's), so until then today's candle was opened from yesterday's close and its high and
    low were only the prices seen since somebody opened the chart. The quote's `open` / `dayHigh` / `dayLow` ARE
    the UTC day's (checked against the 5-minute bars since 00:00 UTC: open 47,401.7 vs 47,391.7, high 47,523 vs
    47,541, low 46,555 vs 46,537; the rolling 24 h range was 46,049-48,705).
    ⭐ AND ITS VOLUME (`v`, measured again 2026-12-08 06:20 UTC): the quote's `volume` is the UTC day's volume so
    far. It equalled the sum of the day's 5-minute bars since 00:00 UTC within 2% (ETH 971.6M vs 968.2M, XRP
    190.4M vs 187.2M, PEPE 29.5M vs 29.2M, DOGE 43.9M vs 43.5M) and FMP's own row for today once FMP had started
    it (BTC 2.634B vs 2.585B, the row being minutes older). (The 2026-12-07 note here said it matched neither:
    that reading was taken before FMP had started the day's row, against a finished day's.) A finished day's
    volume stays FMP's end-of-day row.
    Refused when the quote is old, in the first minutes of a UTC day, when its numbers do not hold together, or
    when its open is still the newest SETTLED day's open (the quote has not rolled to today yet)."""
    with _lock:
        q = _quotes.get(pair)
    if not q:
        return None
    at = _num(q.get("fetched_at"))
    today = int(now) - int(now) % DAY_S
    if at is None or at < today + DAY_ROLL_GRACE_S:
        return None
    if now - at > LIVE_DAY_MAX_AGE_S:
        # older, but every price since was recorded: the day's high and low since then are in the ticks
        from api.services import crypto_recorder
        if now - at > RECORDED_DAY_MAX_AGE_S or not crypto_recorder.covered(pair, at):
            return None
    o, h, l, c = (_num(q.get(k)) for k in ("open", "day_high", "day_low", "price"))
    if None in (o, h, l, c) or min(o, h, l, c) <= 0 or h < l or not (l <= o <= h):
        return None
    settled = [b for b in series[-2:] if b["t"] < today]
    if settled and abs(o - settled[-1]["o"]) <= 1e-9 * max(1.0, abs(o)):
        return None
    out = {"o": o, "h": max(h, c), "l": min(l, c), "c": c}
    v = _num(q.get("volume"))
    if v is not None and v > 0:
        out["v"] = v
    return out


#: A viewed daily chart whose day cannot be added up reads the hourly candles again at most this often.
OWN_HOURS_S = 300


def _want_hours(pair: str, now: float) -> None:
    key = _ikey(pair, "60")
    if _refresh_due(key, disk_saved_at(pair, "60"), now, OWN_HOURS_S):
        _kick_job(key, lambda: _refresh_intraday(pair, "60"))


def _live_fold_daily(pair, series, now):
    try:
        from api.services import crypto_days, crypto_live
        day, own = _live_day(pair, series, now), crypto_days.today(pair, now)
        if own and (day is None or crypto_days.rolling(own, day["o"], day["h"], day["l"])):
            # the quote's range is the last 24 hours' (or not today's yet): the day's own candles, and FMP's row for
            # today, made of the same numbers, is not merged in
            day, series = own, [b for b in series if b["t"] < int(now) - int(now) % DAY_S]
        elif own is None:
            _want_hours(pair, now)
            if _stands_in and day:
                # bars-api for web: no hours held to judge the quote's day by, but web's own opening price of today is. A
                # quote opened elsewhere is the last 24 hours': its range is not today's (web's answer widens the candle)
                from api.services import crypto_standin
                opened = crypto_standin.open_of(pair, now)
                if crypto_days._off(day["o"], opened):
                    day = {**day, "o": opened, "h": max(opened, day["c"]), "l": min(opened, day["c"])}
                    series = [b for b in series if b["t"] < int(now) - int(now) % DAY_S]
        # FMP's live quote when held; else the overlay measures against the newest daily close with the wide band
        return crypto_live.overlay_daily(pair, series, now, DAY_S, ref=_live_ref(pair, now), day=day)
    except Exception as e:                        # noqa: BLE001
        logger.warning("[crypto_bars] live fold failed: %s", type(e).__name__)
        return series, None


# ── the price cross-check (FMP's close against CoinGecko's live price) ──────────────────────

#: Above this, FMP's newest close and CoinGecko's live price disagree: the answer says so.
DIVERGE_PCT = 3.0
#: One log line per diverged pair per this long.
DIVERGE_LOG_S = 3600
#: A diverged mark older than this no longer counts (health) once nobody asks about the pair.
DIVERGE_KEEP_S = 3600
_diverge: Dict[str, dict] = {}        # pair -> {pct, fmp, coingecko, at, logged_at}


def price_check(pair: str, fmp_price, live_price, now: Optional[float] = None) -> Optional[str]:
    """Record how far CoinGecko's live price is from FMP's own price for `pair`. "diverged" above
    `DIVERGE_PCT` (logged once per pair per hour), "ok" within it, None when either is missing.
    Never blocks anything: a diverged pair is charted exactly as before (#3929 already refuses to
    fold a live price more than `crypto_live.MAX_JUMP` away)."""
    f, c = _num(fmp_price), _num(live_price)
    if f is None or c is None or f <= 0 or c <= 0:
        return None
    t = _now() if now is None else now
    pct = abs(c - f) / f * 100.0
    with _lock:
        prev = _diverge.get(pair) or {}
        rec = {"pct": round(pct, 3), "fmp": f, "coingecko": c, "at": t,
               "logged_at": prev.get("logged_at")}
        _diverge[pair] = rec
        log = pct > DIVERGE_PCT and (rec["logged_at"] is None or t - rec["logged_at"] >= DIVERGE_LOG_S)
        if log:
            rec["logged_at"] = t
    if log:
        logger.warning("[crypto_bars] price check %s: FMP %.8g vs CoinGecko %.8g (%.2f%% apart)",
                       pair, f, c, pct)
    return "diverged" if pct > DIVERGE_PCT else "ok"


def diverged_pairs(now: Optional[float] = None) -> List[str]:
    t = _now() if now is None else now
    with _lock:
        return sorted(p for p, r in _diverge.items()
                      if r["pct"] > DIVERGE_PCT and t - r["at"] <= DIVERGE_KEEP_S)


def _live_fields(body: dict, pair: str, prov_from, daily: bool, fmp_close=None) -> None:
    """The live part of an answer: where the forming prices come from (the credit CoinGecko's
    plan requires travels with them), the first bar they rebuilt, and the poll cadence while the
    price is live (absent when it is not: the chart then keeps its ordinary cadence). With FMP's
    newest close beside the live price, `price_check` ("ok" / "diverged") and the gap in percent."""
    try:
        from api.services import coingecko, crypto_live
        row = crypto_live.latest(pair)
    except Exception:                             # noqa: BLE001
        return
    # (2026-12-06) checked against FMP's LIVE quote when held: against a daily close (yesterday's until FMP starts
    # today) the check measured the day's move and logged every 3%+ day as a disagreement. A daily answer with no
    # held quote is not checked; an intraday one falls back to FMP's newest bar close (about two minutes old).
    ref = _live_ref(pair, _now())
    if ref is None and not daily:
        ref = fmp_close
    # (2026-12-07) a live price that IS FMP's quote is not checked against FMP's quote
    from_coingecko = row is not None and row.get("source", coingecko.SOURCE) == coingecko.SOURCE
    own = source_of(pair) == coingecko.SOURCE     # its candles are CoinGecko's too: nothing to check them against
    if own:
        body["live_source"], body["live_attribution"] = coingecko.SOURCE, coingecko.ATTRIBUTION
    if from_coingecko and not own and ref is not None:
        check = price_check(pair, ref, row.get("price"))
        if check:
            body["price_check"] = check
            body["price_divergence_pct"] = _diverge.get(pair, {}).get("pct")
    if prov_from is not None:
        # whose prices rebuilt the forming candle: FMP's own quote, or CoinGecko's stream (its plan's credit
        # travels with a candle its stream priced, and only with it)
        if from_coingecko or own or crypto_live.stream_priced(pair, float(prov_from)):
            body["live_source"] = coingecko.SOURCE
            body["live_attribution"] = coingecko.ATTRIBUTION
        else:
            body["live_source"] = SOURCE
        body["provisional_from"] = _label("D", prov_from) if daily else prov_from
    if row is not None:
        body["live_price"] = row["price"]
        body["live_as_of"] = row.get("as_of")
        body["live_poll_ms"] = _poll_ms(pair, daily)
    elif crypto_live.connecting(pair):
        # (2026-12-05) the first price is seconds away: ask again at the live cadence, not in 30 s
        body["live_poll_ms"] = crypto_live.live_poll_ms(daily)
        body["live_state"] = "connecting"


def _poll_ms(pair: str, daily: bool = False) -> int:
    from api.services import crypto_gecko, crypto_live
    return max(crypto_live.live_poll_ms(daily), crypto_gecko.POLL_MS if gecko_id(pair) else 0)


def _contract_fields(pair: str, tf: str, developing: Optional[dict], now: float) -> dict:
    """The bar contract's fields for an answer that is NOT backed by bars.db (the shape
    `bar_contract.compute(store_backed=False)` gives an index): identity only, no proofs.
    `developing` is the newest bar when its own UTC bucket contains now; the contract's own
    rule reads the NYSE session and would be wrong on a weekend and before 9:30 ET."""
    try:
        from api.services import bar_contract as _bc
        version, key, grid = _bc.CONTRACT_VERSION, _bc.cache_key(pair, tf, None), _bc.grid_for(tf, None)
    except Exception:                             # noqa: BLE001 - identity fields never break a serve
        return {}
    dev = None
    if developing:
        dev = {k: developing.get(k) for k in ("t", "o", "h", "l", "c", "v")}
        dev["rev"] = int(now * 1000)
    return {"contract": version, "grid": grid, "session": None, "cache_key": key,
            "series_rev": None, "history_rev": None, "verified_through": None,
            "sealed_through": None, "complete_through": None, "developing": dev,
            "adj_basis": None}


# ── the quote ───────────────────────────────────────────────────────────────────────────

def _read_quote(pair: str, now: float) -> Optional[dict]:
    """One FMP quote read -> the payload, or None (refused, failed, or no usable price)."""
    if gecko_id(pair):
        from api.services import crypto_gecko
        return crypto_gecko.read_now(pair)
    from api.services import fmp_client
    _note_read(pair + "?")
    try:
        res = fmp_client.get_crypto_quote(_info(pair)["fmp"], timeout=QUOTE_TIMEOUT_S)
    except Exception as e:                        # noqa: BLE001 - recorded by the caller
        logger.warning("[crypto_bars] FMP quote %s failed: %s", pair, type(e).__name__)
        _note_read(pair + "?", e)
        return None
    rows = res.value
    q = rows[0] if isinstance(rows, list) and rows and isinstance(rows[0], dict) else None
    if q:
        from api.services import crypto_fmp_live
        crypto_fmp_live.settle_row(pair, q, now)
    return _quote_payload(pair, q, _num(res.provenance.source_observed_at), now)


def _quote_payload(pair: str, q: Optional[dict], as_of: Optional[float], now: float) -> Optional[dict]:
    """One FMP quote row -> the payload a member's client reads, or None (no usable price)."""
    price = _num(q.get("price")) if q else None
    if price is None or price <= 0:
        return None
    p = _info(pair)
    return {"symbol": pair, "name": p["name"], "base": p["base"], "quote": p["quote"],
            "price": price, "change": _num(q.get("change")),
            "change_pct": _num(q.get("changePercentage")),
            "open": _num(q.get("open")), "day_high": _num(q.get("dayHigh")),
            "day_low": _num(q.get("dayLow")), "prev_close": _num(q.get("previousClose")),
            "year_high": _num(q.get("yearHigh")), "year_low": _num(q.get("yearLow")),
            "volume": _num(q.get("volume")),
            "as_of": as_of, "fetched_at": now, **_sourced(pair)}


def _sourced(pair: str) -> dict:
    """Whose price a quote is, with the credit CoinGecko's plan requires beside its own."""
    if not gecko_id(pair):
        return {"source": SOURCE}
    from api.services import coingecko
    return {"source": coingecko.SOURCE, "attribution": coingecko.ATTRIBUTION, "attribution_url": coingecko.ATTRIBUTION_URL}


def accept_quote(pair: str, row: dict, now: Optional[float] = None) -> bool:
    """Hold a quote row the live feed just read for `pair` (`crypto_fmp_live._poll`: one FMP call prices every
    viewed pair). It becomes the pair's held quote exactly as a read of this module's own would, so the header,
    the watchlist rows and the day candle read one answer and no second call is made for it. False when the
    row carries no usable price or `pair` is not a pair served here."""
    t = _now() if now is None else now
    if not is_pair(pair):
        return False
    payload = _quote_payload(pair, row if isinstance(row, dict) else None,
                             _num(row.get("timestamp")) if isinstance(row, dict) else None, t)
    if not payload:
        return False
    with _lock:
        _quotes[pair] = payload
        _quote_failed_at.pop(pair, None)
    return True


def _spawn(job) -> None:
    """Run `job` off the request thread (tests replace this to run it where they choose)."""
    threading.Thread(target=_cpu_pin.bg(job), name="crypto-quote", daemon=True).start()


def _kick_quote(pair: str) -> threading.Event:
    """Start the one background quote read for `pair` unless one runs; the event it sets."""
    from api.services import crypto_mirror
    if crypto_mirror.on_follower():
        crypto_mirror.view(pair)                  # the leader reads a viewed pair's quote every few seconds
        none = threading.Event()                  # the quotes here are the leader's (`crypto_mirror.sync`)
        none.set()
        return none
    with _lock:
        ev = _quote_inflight.get(pair)
        if ev is not None:
            return ev
        ev = _quote_inflight[pair] = threading.Event()

    def _job():
        try:
            now = _now()
            q = _read_quote(pair, now)
            with _lock:
                if q:
                    _quotes[pair] = q
                    _quote_failed_at.pop(pair, None)
                else:
                    _quote_failed_at[pair] = now
        finally:
            with _lock:
                _quote_inflight.pop(pair, None)
            ev.set()
    try:
        _spawn(_job)
    except Exception:                             # noqa: BLE001
        with _lock:
            _quote_inflight.pop(pair, None)
        ev.set()
    return ev


def quote(symbol) -> dict:
    """The quote for one pair, with `state`: "fresh" (read within `QUOTE_TTL_S`), "stale"
    (older: the read this call started or joined did not land within `QUOTE_STALE_WAIT_S`, or the coin has
    not traded for `OLD_PRICE_S`: `old` is then true),
    "failed" (the newest read got nothing; `price` is the
    last one read, or None when there has never been one) or "warming" (the first read has
    not landed yet). `as_of` is the vendor's own time for the price, never this server's."""
    pair = normalize(symbol)
    _live_watch(pair)
    q = _with_live_price(pair, _fmp_quote(pair))
    q = _utc_day(pair, q)
    if live_now(pair):
        q = {**q, "live_poll_ms": _poll_ms(pair)}      # the header moves on its charts' beat
    return _as_asked(symbol, q, "symbol")


def _utc_day(pair: str, q: dict) -> dict:
    from api.services import crypto_days
    q = crypto_days.quote_day(pair, q)
    if _stands_in:
        from api.services import crypto_standin
        q = crypto_standin.with_web_open(pair, q)
    return _aged(q)


#: A coin that has not traded for this long shows WHEN it last did, and no move of a day. (2026-12-27, all 1,992 coins
#: read on production: 1,730 had traded within five minutes, 13 within the hour and 249 not for hours, days or months,
#: so the line falls in a gap.)
OLD_PRICE_S = 3600


def old_since(pair: str) -> Optional[float]:
    """When `pair` last traded, when that was over `OLD_PRICE_S` before the newest price read of it; else None (traded since,
    or not known). Memory only: a list of coins asks it (`crypto_board`)."""
    try:
        from api.services import crypto_fmp_live
        row = crypto_fmp_live.last_read(pair)
    except Exception:                             # noqa: BLE001 - nothing is said of its age
        row = None
    at, read = _num((row or {}).get("as_of")), _num((row or {}).get("received_at"))
    return at if at is not None and read is not None and read - at > OLD_PRICE_S else None


def _aged(q: dict) -> dict:
    """`q` with its last trade's age told. ⭐⭐ (2026-12-27) `state` said how long ago THIS SERVER read the quote, and FMP goes
    on sending a dead coin's last price: CLOUDUSD's from 38 days before read "fresh", with that day's -6% as today's move.
    `old` marks such a price: nothing of its day (open, range, move, volume) is today's, so none of it is answered."""
    at, read = _num(q.get("as_of")), _num(q.get("fetched_at"))
    # judged when it was READ: a held quote nobody re-read for an hour is this server's age, not the coin's
    if at is None or _num(q.get("price")) is None or (_now() if read is None else read) - at <= OLD_PRICE_S:
        return q
    return {**q, "old": True, "state": "failed" if q.get("state") == "failed" else "stale", "change": None,
            "change_pct": None, "open": None, "prev_close": None, "day_high": None, "day_low": None, "volume": None}


def _partial_from(tf: str, rows: List[dict], saved_at, forming: bool):
    """bars-api's answer while web restarts: from this candle on, its candles are made of part of what traded (this server's
    feed began when it was first asked), so the chart keeps the open and the range it had already seen (the page's
    `partialRows.js`). None: every candle is whole."""
    if not _stands_in or not rows:
        return None
    if tf in INTRADAY:
        step, whole = INTRADAY[tf][1], float(saved_at or 0) - VENDOR_LAG_S
        return next((b["t"] for b in rows if b["t"] + step > whole), None)
    return rows[-1]["t"] if forming else None


def _with_live_price(pair: str, q: dict) -> dict:
    """The FMP quote with the live stream's price laid over it when one is fresh: `price`,
    `as_of` (CoinGecko's own time), `source` = CoinGecko with its credit, and the change against
    FMP's previous close recomputed from that price. The FMP fields stay beside it."""
    try:
        from api.services import coingecko, crypto_live
        row = crypto_live.latest(pair)
    except Exception:                             # noqa: BLE001
        return q
    if not row:
        return q
    if row.get("source", coingecko.SOURCE) != coingecko.SOURCE or gecko_id(pair):
        # (2026-12-07) FMP's own live price: the feed made it the held quote (`accept_quote`), no credit is owed.
        # (2026-12-23) Between two full rows the feed reads short ones (price and volume): the newest price is laid over.
        at, price = _num(row.get("received_at")), row["price"]
        if at is None or _num(q.get("price")) is None or at <= float(q.get("fetched_at") or 0):
            return q
        out = {**q, "price": price, "as_of": row.get("as_of"), "state": "fresh"}
        prev, high, low = _num(q.get("prev_close")), _num(q.get("day_high")), _num(q.get("day_low"))
        if prev:
            out["change"], out["change_pct"] = price - prev, (price - prev) / prev * 100.0
        # (a quote from before 00:00 UTC describes the day that ended: its high and low are not today's)
        if int(float(q.get("fetched_at") or 0)) // DAY_S == int(at) // DAY_S:
            out["day_high"] = None if high is None else max(high, price)
            out["day_low"] = None if low is None else min(low, price)
        return out
    ref = _num(q.get("price"))
    check = price_check(pair, ref, row.get("price"))
    if check:
        q = {**q, "price_check": check, "price_divergence_pct": _diverge.get(pair, {}).get("pct")}
    if ref and abs(row["price"] - ref) / ref > crypto_live.MAX_JUMP:
        return q                                  # a wrong coin match or a bad print: FMP's stays
    out = {**q, "price": row["price"], "as_of": row.get("as_of"), "source": coingecko.SOURCE,
           "attribution": coingecko.ATTRIBUTION, "attribution_url": coingecko.ATTRIBUTION_URL,
           "bars_source": SOURCE, "state": "fresh"}
    prev = _num(q.get("prev_close"))
    if prev:
        out["change"] = row["price"] - prev
        out["change_pct"] = (row["price"] - prev) / prev * 100.0
    elif row.get("change_pct") is not None:
        out["change_pct"] = row["change_pct"]
    return out


#: A live price further than this from FMP's own price is never shown in its place (`crypto_live.MAX_JUMP`).
LIVE_MAX_JUMP = 0.10


def live_now(symbol) -> Optional[dict]:
    """The newest live price row (`{price, as_of, ...}`) of a pair a chart is streaming RIGHT NOW, else None. Never
    starts a stream and never raises: the coin board (`crypto_board`) reads it, and only this module reads the feed."""
    try:
        from api.services import crypto_live
        return crypto_live.latest(normalize(symbol))
    except Exception:                             # noqa: BLE001
        return None


def list_quote(symbol) -> dict:
    """`quote()` for a ROW of a list (a watchlist, a board: `/api/live-prices`). It never makes the pair's coin streamed
    (a list naming twenty pairs would spend the live feed's day allowance, which the charts need), and it never waits on
    a vendor read: a stale FMP quote starts its re-read and this answer carries the held one. A coin a chart is
    streaming right now still gives its live price."""
    pair = normalize(symbol)
    if not _list_watch([pair]):
        return _utc_day(pair, _with_live_price(pair, _fmp_quote(pair, wait=False)))
    # (2026-12-07) the live feed prices every list pair in ONE call every few seconds and holds the answer
    # (`accept_quote`); this row's own read is started only while the feed has not delivered one
    return _utc_day(pair, _with_live_price(pair, _fmp_quote(pair, wait=False, kick=_quote_missing(pair))))


def alert_quote(symbol, ask: bool = True) -> dict:
    """`list_quote()` for the price alerts, which look every few seconds, day and night (`price_alert_evaluator`). A
    recorded pair (`crypto_recorder`, the ~200 on the board) is read from memory and costs FMP nothing more; any other one
    rides the list feed, and `ask` False leaves even that alone."""
    pair = normalize(symbol)
    from api.services import crypto_recorder
    if gecko_id(pair):                            # read for everybody at once, slower than for a chart (`crypto_gecko.pace`)
        from api.services import crypto_gecko
        if ask:
            crypto_gecko.watch(pair, "alert")
        return _utc_day(pair, _with_live_price(pair, _fmp_quote(pair, wait=False, kick=False)))
    if ask and not (crypto_recorder.holds(pair) and live_now(pair)):
        return list_quote(pair)
    return _utc_day(pair, _with_live_price(pair, _fmp_quote(pair, wait=False, kick=False)))


def _list_watch(pairs) -> bool:
    """Tell the live feed that list rows show `pairs`. True when it will price them. Never raises."""
    try:
        from api.services import crypto_fmp_live
        own = [p for p in pairs if gecko_id(p)]
        if own:
            from api.services import crypto_gecko
            for p in own:
                crypto_gecko.watch(p, "list")
            pairs = [p for p in pairs if p not in own]
            if not pairs:
                return True
        return crypto_fmp_live.watch_list(pairs) and crypto_fmp_live.healthy()
    except Exception as e:                        # noqa: BLE001
        logger.warning("[crypto_bars] list watch failed: %s", type(e).__name__)
        return False


#: A held quote older than this was not delivered by the live feed lately (its list read comes every ~6 s).
LIST_QUOTE_MISSING_S = 30
#: The live feed prices a pair new to a list on its next read (well under a second). A row starts its OWN quote
#: read only when the feed has had this long and delivered nothing (FMP's batch did not answer for the pair).
LIST_FEED_GRACE_S = 8


def _quote_missing(pair: str) -> bool:
    """Has the live feed failed to deliver `pair`'s quote: none held (or an old one) although list rows have
    shown the pair for `LIST_FEED_GRACE_S`? (2026-12-07: a watchlist of twenty pairs started twenty single reads
    in the instant before the feed's one call answered for all of them.)"""
    with _lock:
        held = _quotes.get(pair)
    if held is not None and _now() - float(held.get("fetched_at") or 0) <= LIST_QUOTE_MISSING_S:
        return False
    try:
        from api.services import crypto_fmp_live
        shown = crypto_fmp_live.listed_for(pair)
    except Exception:                             # noqa: BLE001
        return True
    return shown is None or shown > LIST_FEED_GRACE_S


def _fmp_quote(pair: str, wait: bool = True, kick: bool = True) -> dict:
    """The FMP quote with its `state` (the quote before the live feed existed). `wait` False: start the read, never
    wait for it. `kick` False: start no read at all (the live feed delivers this pair's quote)."""
    now = _now()
    with _lock:
        held = _quotes.get(pair)
    failed = _quote_failed_at.get(pair)
    age = None if not held else now - float(held.get("fetched_at") or 0)
    refused = held is None and pair + "?" in _refused
    retry_ok = failed is None or now - failed >= (REFUSED_RETRY_S if refused else RETRY_S)
    if (held is None or age > _quote_ttl(pair)) and retry_ok and kick:
        ev = _kick_quote(pair)
        if wait:
            ev.wait(QUOTE_FIRST_WAIT_S if held is None else QUOTE_STALE_WAIT_S)
        with _lock:
            held = _quotes.get(pair)
        failed = _quote_failed_at.get(pair)
        age = None if not held else now - float(held.get("fetched_at") or 0)
    if held is None:
        p = _info(pair)
        return {"symbol": pair, "name": p["name"], "base": p["base"], "quote": p["quote"],
                "price": None, "as_of": None, "fetched_at": None, **_sourced(pair),
                "state": "failed" if failed is not None and pair + "?" not in _refused else "warming"}
    if failed is not None and failed >= float(held.get("fetched_at") or 0):
        state = "failed"
    else:
        state = "fresh" if age is not None and age <= _quote_ttl(pair) else "stale"
    return {**held, "state": state}


def _quote_ttl(pair: str) -> float:
    if not gecko_id(pair):
        return QUOTE_TTL_S
    from api.services import crypto_gecko
    return crypto_gecko.held_for()


def _reset_for_tests() -> None:
    global _site_static
    with _lock:
        _listed.clear()
        _intra_lru.clear()
        _list_state.update({"saved_at": None, "loaded": False, "failed_at": None, "inflight": False, "version": 0,
                            "mtime": None, "looked_at": 0.0})
        _held.clear()
        _packed.clear()
        _inflight.clear()
        _quotes.clear()
        _quote_inflight.clear()
    stand_in(False)
    _failed_at.clear()
    _refused.clear()
    _quote_failed_at.clear()
    _deep_floor.clear()
    _diverge.clear()
    _site_static = None
