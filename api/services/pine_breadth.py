"""Track 4, unit B1 (2026-11-22): UCT breadth as daily series under TradingView's `USI:` spellings, served dark.

A member's Pine script reads NYSE and Nasdaq breadth as `request.security("USI:ADVN.NY", "D", close)` and the like
(27 scripts in the whole-population census; TradingView's own Advance Decline Line among them). This module answers
`GET /api/pine/breadth/{spelling}` (api/routers/pine_breadth.py) from UCT's OWN breadth: the Exchange Breadth V1
authority (`breadth_exchange_authority`: NYSE from 2009-06-11, Nasdaq from 2008-01-02, advancing / declining /
unchanged over each exchange's operating equity, common stock and ADRs, point in time).

⛔ IT IS NEVER TRADINGVIEW'S SERIES. The exchanges' official counts also hold preferreds, funds and other issues, so
our counts differ from `USI:` by construction. Every answer carries `label: "UCT breadth"` and the definition, and the
grade is a substitution (MATCH_SUBSTITUTED, or a named divergence), never MATCH (coordinator ruling 2026-11-22).
Whether a session's count is read on that session's chart bar or the next (TradingView's `SP:SPX` reads the previous
session) is the capture's to say (Q-T4-B1, `docs/pine/capture-queue-2026-11-22-t4-breadth.md`); this module serves
rows keyed by session date and decides no alignment.

THE SPELLINGS. `SPELLINGS` maps each `USI:` spelling to (exchange universe, metric). `ADD` is advancing minus
declining of the same session. The short spellings (`USI:ADV`, `USI:DECL`, `USI:ADVQ`, `USI:DECLQ`) and the bare
`ADVN` / `DECN` are `aliasOf` a long one and stay `witness: "pending"` until Q-T4-B1 shows TradingView answers them
alike. (Owner 2026-12-26) Volume (`UVOL`, `DVOL`, `TVOL`, `VOLD` and their Nasdaq and US kin) and the shares above a
moving average (`S5TH`, `NDFI`, `MMTW` …) read the breadth creation engine's series or a stored one (`series_of`).

LICENCE. The family is `uct_breadth` in the Pine data catalog, whose pair (`massive`, `derived_analytics`, T-11)
reads LA for member display since ESC-03 was ANSWERED BY THE OWNER 2026-11-22 (it was held at R until then). The
catalog's decision is read live per request: a refusing licence still refuses a member by the catalog's own
sentence. An ADMIN reads the values while the stage is dark, to grade them against the capture.

THE LANE (the #2422 pattern). A cold read of one metric's whole history is a ~9 s database walk, so a request never
makes it: rows come from the in-process copy, then the disk snapshot `<PINE_BREADTH_DIR>/<universe>-<metric>.json`
(temp + os.replace), else the answer is `pending` and ONE background refresh is queued (2 workers, deduplicated).
A copy older than `TTL_S` is served as it stands and kicks a refresh. A failed refresh keeps the copy we have.

STAGE. `PINE_BREADTH_SUPPLY_ENABLED`: unset or `admins` -> admins only; `all` -> paid members (served while the
catalog passes uct_breadth); `off` or an unknown value -> nobody (404).
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

log = logging.getLogger("pine_breadth")

SCHEMA = "uct.pine-breadth/v1"
FAMILY = "uct_breadth"
TTL_S = 6 * 3600
EMPTY_TTL_S = 600                 # a series whose history is still being built is asked for again soon
STAGES = ("off", "admins", "all")
DEFINITION = ("UCT breadth: the session's count of {exchange}-listed operating equity (common stock and ADRs, point "
              "in time) that {what}, from 1-minute composites. Not the exchange's official count, which also holds "
              "preferreds, funds and other issues.")
WHAT = {"advancing": "closed up", "declining": "closed down", "unchanged": "closed unchanged",
        "add": "closed up, less the count that closed down",
        "new_52w_highs": "traded above their 52-week high", "new_52w_lows": "traded below their 52-week low",
        "net_new_highs": "traded above their 52-week high, less the count that traded below their 52-week low"}

#: spelling -> (universe, metric). `add` is derived: advancing - declining of the same session.
SPELLINGS = {
    "USI:ADVN.NY": ("nyse", "advancing"), "USI:DECL.NY": ("nyse", "declining"), "USI:UNCH.NY": ("nyse", "unchanged"),
    "USI:ADVN.NQ": ("nasdaq", "advancing"), "USI:DECL.NQ": ("nasdaq", "declining"),
    "USI:UNCH.NQ": ("nasdaq", "unchanged"),
    "USI:ADD": ("nyse", "add"), "USI:ADDQ": ("nasdaq", "add"),
    # (owner 2026-12-26) UCT's own new highs / lows, for `INDEX:HIGN` / `MAHN` and their kin (`pineBreadth.js::BREADTH_NAMES`)
    "USI:HIGN": ("nyse", "new_52w_highs"), "USI:LOWN": ("nyse", "new_52w_lows"),
    "USI:HIGQ": ("nasdaq", "new_52w_highs"), "USI:LOWQ": ("nasdaq", "new_52w_lows"),
    # (owner 2026-12-26) volume breadth and the shares above a moving average: `series_of` names the UCT series each reads
    "USI:ADVN.US": ("us", "advancing"),
    "USI:DECL.US": ("us", "declining"),
    "USI:SBTW": ("sp500", "above_20_matr"),
    "USI:SETW": ("sp500", "above_20_enrg"),
    "USI:SFTW": ("sp500", "above_20_finl"),
    "USI:SITW": ("sp500", "above_20_indu"),
    "USI:SKTW": ("sp500", "above_20_tech"),
    "USI:SLTW": ("sp500", "above_20_comm"),
    "USI:SPTW": ("sp500", "above_20_stpl"),
    "USI:SSTW": ("sp500", "above_20_real"),
    "USI:SUTW": ("sp500", "above_20_util"),
    "USI:SVTW": ("sp500", "above_20_hlth"),
    "USI:SYTW": ("sp500", "above_20_disc"),
    # Cboe's own published ratios: every option, and stock options
    "USI:PCC": ("cboe", "total_put_call"),
    "USI:PCCE": ("cboe", "stock_fund_put_call"),
    "USI:PCCI": ("cboe", "index_put_call"),
    "USI:NYHL": ("nyse", "net_new_highs"),
    "USI:UVOL": ("nyse", "up_volume"),
    "USI:DVOL": ("nyse", "down_volume"),
    "USI:TVOL": ("nyse", "total_volume"),
    "USI:VOLD": ("nyse", "net_volume"),
    "USI:NVLU": ("nyse", "up_volume_m"),
    "USI:NVLD": ("nyse", "down_volume_m"),
    "USI:UVOLQ": ("nasdaq", "up_volume"),
    "USI:DVOLQ": ("nasdaq", "down_volume"),
    "USI:TVOLQ": ("nasdaq", "total_volume"),
    "USI:VOLDQ": ("nasdaq", "net_volume"),
    "USI:UPVOL.US": ("us", "up_volume"),
    "USI:DNVOL.US": ("us", "down_volume"),
    "USI:S5FD": ("sp500", "above_5"),
    "USI:S5TW": ("sp500", "above_20"),
    "USI:S5FI": ("sp500", "above_50"),
    "USI:S5OH": ("sp500", "above_100"),
    "USI:S5OF": ("sp500", "above_150"),
    "USI:S5TH": ("sp500", "above_200"),
    "USI:NDFD": ("ndx", "above_5"),
    "USI:NDTW": ("ndx", "above_20"),
    "USI:NDFI": ("ndx", "above_50"),
    "USI:NDOH": ("ndx", "above_100"),
    "USI:NDOF": ("ndx", "above_150"),
    "USI:NDTH": ("ndx", "above_200"),
    "USI:DIFD": ("dow", "above_5"),
    "USI:DITW": ("dow", "above_20"),
    "USI:DIFI": ("dow", "above_50"),
    "USI:DIOH": ("dow", "above_100"),
    "USI:DIOF": ("dow", "above_150"),
    "USI:DITH": ("dow", "above_200"),
    "USI:NCFD": ("nasdaq", "above_5"),
    "USI:NCTW": ("nasdaq", "above_20"),
    "USI:NCFI": ("nasdaq", "above_50"),
    "USI:NCOH": ("nasdaq", "above_100"),
    "USI:NCOF": ("nasdaq", "above_150"),
    "USI:NCTH": ("nasdaq", "above_200"),
    "USI:MMFD": ("us", "above_5"),
    "USI:MMTW": ("us", "above_20"),
    "USI:MMFI": ("us", "above_50"),
    "USI:MMOH": ("us", "above_100"),
    "USI:MMOF": ("us", "above_150"),
    "USI:MMTH": ("us", "above_200"),
}
#: ⭐⭐ (2026-12-27) the economic series scripts read by TradingView's names (`pineEconomy.js`), each from ALFRED's vintages as published
#: (`fred_series.py`). TradingView quotes them in whole dollars or persons (hist-check-916), so ours are scaled by the unit FRED states.
ECONOMY = ("WALCL", "RRPONTSYD", "WTREGEN", "WRESBAL", "M2SL", "M2", "M1SL", "CPIAUCSL",
           "UNRATE", "PAYEMS", "GDP", "GDPC1", "RSAFS", "JTSJOL", "FEDFUNDS", "DFF",
           "DFEDTARU", "SOFR", "DGS2", "DGS3MO", "DGS10", "T10Y2Y", "T10Y3M", "DFII10",
           "T10YIE", "DTWEXBGS", "BAMLH0A0HYM2", "NFCI", "STLFSI4", "MORTGAGE30US", "DCOILWTICO")
SPELLINGS.update({f"USI:FRED.{k}": ("fred", k) for k in ECONOMY})
_UNIT = (("million", 1e6), ("billion", 1e9), ("thousand", 1e3))
#: spellings TradingView may answer as one of the above: served only once Q-T4-B1 witnesses it
ALIASES = {"USI:ADV": "USI:ADVN.NY", "USI:DECL": "USI:DECL.NY", "USI:ADVQ": "USI:ADVN.NQ",
           "USI:DECLQ": "USI:DECL.NQ", "USI:ADVDEC.NY": "USI:ADD", "USI:ADVDEC.NQ": "USI:ADDQ", "ADVN": "USI:ADVN.NY", "DECN": "USI:DECL.NY",
           "USI:UPVOL.NY": "USI:UVOL", "USI:DNVOL.NY": "USI:DVOL", "USI:UPVOL.NQ": "USI:UVOLQ", "USI:DNVOL.NQ": "USI:DVOLQ"}
#: read by the corpus, not counted by UCT: another exchange's (AMEX, Arca) or the Dow's up and down volume
NOT_HELD = {f"USI:{k}VOL.{x}" for k in ("UP", "DN") for x in ("AM", "AX", "DJ")}


EXCHANGES = {"nyse": "NYSE", "nasdaq": "Nasdaq", "us": "US", "sp500": "S&P 500", "ndx": "Nasdaq-100", "dow": "Dow", "cboe": "Cboe", "fred": "FRED"}
_PUT_CALL = {"total_put_call": ("CBOE:PCC", "all options (index, fund and stock)"),
             "stock_fund_put_call": ("CBOE:PCCE", "stock and fund options"),
             "index_put_call": ("CBOE:PCCI", "index options")}
_VOLUME = {"up_volume": "stocks that closed up", "down_volume": "stocks that closed down", "total_volume": "every stock",
           "net_volume": "stocks that closed up, less the shares of those that closed down"}


#: `INDEX:NVLU` / `INDEX:NVLD` are quoted in millions of shares, two decimals (hist-check-907)
_MILLIONS = {"up_volume_m": "up_volume", "down_volume_m": "down_volume"}


def definition(universe: str, metric: str) -> str:
    if universe == "fred":
        return f"FRED:{metric}, each value from the session after it was published. One value for each session."
    if metric in _MILLIONS:
        return definition(universe, _MILLIONS[metric]) + " In millions of shares."
    if metric in _PUT_CALL:
        return f"The put/call ratio Cboe publishes for {_PUT_CALL[metric][1]}, one value for each session."
    exch = EXCHANGES[universe]
    if metric in _VOLUME:
        return (f"UCT breadth: the shares traded that session in {_VOLUME[metric]}, over {exch}-listed operating equity "
                "(common stock and ADRs, point in time). Not the exchange's official figure, which also holds preferreds, "
                "funds and other issues.")
    if metric.startswith("above_"):
        n, _, sector = metric[6:].partition("_")
        if sector:
            from api.services.breadth_house import SECTORS
            exch += f" {SECTORS[sector.upper()]} sector"
        who = (f"the {exch}'s members that day" if universe in ("sp500", "ndx", "dow") else
               f"{exch}-listed operating equity (common stock and ADRs, point in time)")
        return f"UCT breadth: the percent of {who} whose price is above their own {n}-day simple average."
    return DEFINITION.format(exchange=exch, what=WHAT[metric])


def stage() -> str:
    v = (os.environ.get("PINE_BREADTH_SUPPLY_ENABLED") or "").strip().lower()
    if not v:
        return "admins"
    if v in ("1", "true", "yes", "on"):
        return "all"
    return v if v in STAGES else "off"


def resolve(spelling: str) -> dict:
    """{spelling, universe, metric, aliasOf, witness} or {spelling, refusal}. Pure: no data read."""
    s = (spelling or "").strip().upper()
    if s in NOT_HELD:
        return {"spelling": s, "refusal": (f"`{s}` is not held: UCT counts up and down volume for NYSE "
                                           "(`USI:UVOL`), Nasdaq (`USI:UVOLQ`) and all US stocks (`USI:UPVOL.US`), and "
                                           "for no other exchange.")}
    alias = ALIASES.get(s)
    base = alias or s
    if base not in SPELLINGS:
        return {"spelling": s, "refusal": f"`{s}` is not a breadth spelling UCT serves."}
    uni, metric = SPELLINGS[base]
    return {"spelling": s, "universe": uni, "metric": metric, "aliasOf": alias,
            "witness": "pending (Q-T4-B1)"}


def _dir() -> str:
    override = os.environ.get("PINE_BREADTH_DIR")
    if override:
        return override
    base = os.environ.get("DATA_DIR") or ("/data" if os.path.isdir("/data") else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "..", "data"))
    return os.path.join(base, "pine_breadth")


def _path(universe: str, metric: str) -> str:
    return os.path.join(_dir(), f"{universe}-{metric}.json")


def licence_refusal() -> Optional[dict]:
    from api.services import pine_data_catalog as cat
    r = cat.family_refusal(FAMILY)
    return {"guard": r[0], "sentence": r[1]} if r else None


# ── the rows (background lane only) ─────────────────────────────────────────────────────────────────────────────
def _history(universe: str, metric: str) -> dict:
    from api.services import breadth_exchange_authority as ea
    rows = ea.universe_history(metric, universe, limit=0)
    if rows is None:
        raise RuntimeError("the exchange breadth authority is not in force")
    return rows


_X = {"nyse": "NYSE", "nasdaq": "NASDAQ", "us": "US", "sp500": "SP500", "ndx": "NDX", "dow": "DOW"}
_CODES = {"up_volume": "UVOL", "down_volume": "DVOL", "total_volume": "TVOL", "advancing": "ADV", "declining": "DEC"}


def series_of(universe: str, metric: str) -> str:
    """The UCT series a volume or above-average spelling reads (`NYSE:UVOL`, `SP500:A50`, `US:ADV`)."""
    if metric in _PUT_CALL:
        return _PUT_CALL[metric][0]
    if metric.startswith("above_"):
        n, _, sector = metric[6:].partition("_")
        return ":".join(x for x in (_X[universe], sector.upper(), f"A{n}") if x)
    return f"{_X[universe]}:{_CODES[metric]}"


def _held(rows: list, universe: str, metric: str) -> list:
    if not rows:                                 # not built yet: said so and asked again, never kept as an empty history
        raise RuntimeError(f"no history is held for {universe} {metric}")
    return rows


def _series_rows(sid: str) -> list:
    """That series' finished sessions: the breadth creation engine's (closes only), else the breadth library's."""
    from api.services import breadth_house, breadth_symbols
    if sid in breadth_house.SERIES:
        return [{"d": d, "o": None, "h": None, "l": None, "c": v} for d, v in zip(*breadth_house.daily(sid)) if v is not None]
    if sid in {s for s, _ in _PUT_CALL.values()}:
        from api.services.market_indicators import series as _mi
        return [{"d": b["t"], "o": None, "h": None, "l": None, "c": b["c"]} for b in _mi.daily_bars(sid)]
    from datetime import datetime
    from zoneinfo import ZoneInfo
    now = datetime.now(ZoneInfo("America/New_York"))
    today = now.date().isoformat()
    bars = (breadth_symbols.build_breadth_bars(sid, "D", 20000) or {}).get("bars") or []
    # today's row moves until the close: a copy kept for hours never holds it
    return [{"d": b["t"], **{k: b.get(k) if b.get("ohlc") else None for k in "ohl"}, "c": b["c"]}
            for b in bars if b.get("c") is not None and (b["t"] < today or (b["t"] == today and now.hour >= 17))]


def _economy_rows(sid: str) -> list:
    """A FRED series' finished sessions, in whole dollars or persons as TradingView quotes it."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from api.services import fred_series
    ans = fred_series.build_bars(f"FRED:{sid}", "D", 60000)
    bars = ans.get("bars") or []
    if not bars:                                  # refused by its licence, or not fetched yet: the door's own sentence is logged
        raise RuntimeError(ans.get("note") or f"no value of FRED:{sid} is held")
    units = str(((fred_series.read_doc(sid) or {}).get("meta") or {}).get("units") or "").lower()
    by = next((k for w, k in _UNIT if w in units), 1)
    now = datetime.now(ZoneInfo("America/New_York"))
    today = now.date().isoformat()
    return [{"d": b["t"], "o": None, "h": None, "l": None, "c": round(b["c"] * by, 6)}
            for b in bars if b["t"] < today or (b["t"] == today and now.hour >= 17)]


def fetch_rows(universe: str, metric: str) -> list:
    """[{d, o, h, l, c}] by session date, oldest first. `add` = advancing - declining, OHLC from the closes only (a
    difference of two intraday ranges is not a range), so o = h = l = c."""
    if universe == "fred":
        return _economy_rows(metric)
    if metric in _MILLIONS:
        return [{**r, "c": round(r["c"] / 1e6, 2)} for r in fetch_rows(universe, _MILLIONS[metric])]
    if metric == "net_volume":
        up = {r["d"]: r["c"] for r in _series_rows(series_of(universe, "up_volume"))}
        rows = [{**r, "c": up[r["d"]] - r["c"]} for r in _series_rows(series_of(universe, "down_volume")) if r["d"] in up]
        return _held(rows, universe, metric)
    if universe not in ("nyse", "nasdaq") or metric.endswith("_volume") or metric.startswith("above_"):
        return _held(_series_rows(series_of(universe, metric)), universe, metric)
    if metric in ("add", "net_new_highs"):
        adv, dec = (_history(universe, m) for m in (("advancing", "declining") if metric == "add" else
                                                    ("new_52w_highs", "new_52w_lows")))
        return [{"d": d, "o": adv[d]["c"] - dec[d]["c"], "h": adv[d]["c"] - dec[d]["c"],
                 "l": adv[d]["c"] - dec[d]["c"], "c": adv[d]["c"] - dec[d]["c"]}
                for d in sorted(set(adv) & set(dec))
                if adv[d].get("c") is not None and dec[d].get("c") is not None]
    rows = _history(universe, metric)
    return [{"d": d, "o": r.get("o"), "h": r.get("h"), "l": r.get("l"), "c": r["c"]}
            for d, r in sorted(rows.items()) if r.get("c") is not None]


def refresh(universe: str, metric: str, now: Optional[float] = None) -> dict:
    now = time.time() if now is None else now
    prev = _read_disk(universe, metric)
    try:
        rows = fetch_rows(universe, metric)
        doc = {"schema": SCHEMA, "universe": universe, "metric": metric, "refreshedAt": now, "state": "ok",
               "rows": rows, "knownFrom": rows[0]["d"] if rows else None}
    except Exception as e:  # noqa: BLE001 - the copy we have stays, by name
        log.warning("pine_breadth refresh FAILED %s %s: %s", universe, metric, type(e).__name__)
        if prev and prev.get("rows"):
            doc = {**prev, "state": "unavailable", "staleSince": prev.get("refreshedAt"), "error": type(e).__name__}
        else:
            doc = {"schema": SCHEMA, "universe": universe, "metric": metric, "refreshedAt": now,
                   "state": "unavailable", "rows": [], "knownFrom": None, "error": type(e).__name__}
    _write_atomic(_path(universe, metric), doc)
    with _MEM_LOCK:
        _MEM[(universe, metric)] = doc
    return doc


_MEM: dict = {}
_MEM_LOCK = threading.Lock()


def _read_disk(universe: str, metric: str) -> Optional[dict]:
    try:
        with open(_path(universe, metric), encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) and doc.get("schema") == SCHEMA else None


def _write_atomic(path: str, doc: dict) -> None:
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".pine-breadth-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, separators=(",", ":"))
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="pine-breadth-refresh")
_INFLIGHT: set = set()
_INFLIGHT_LOCK = threading.Lock()


def kick(universe: str, metric: str) -> bool:
    key = (universe, metric)
    with _INFLIGHT_LOCK:
        if key in _INFLIGHT:
            return False
        _INFLIGHT.add(key)

    def run():
        try:
            refresh(universe, metric)
        except Exception:  # noqa: BLE001
            log.exception("pine_breadth refresh crashed for %s %s", universe, metric)
        finally:
            with _INFLIGHT_LOCK:
                _INFLIGHT.discard(key)

    _POOL.submit(run)
    return True


def read(spelling: str, now: Optional[float] = None) -> dict:
    """What a request answers: never a database walk on the request thread."""
    now = time.time() if now is None else now
    r = resolve(spelling)
    if "refusal" in r:
        return {"schema": SCHEMA, "state": "refused", **r}
    key = (r["universe"], r["metric"])
    with _MEM_LOCK:
        doc = _MEM.get(key)
    if doc is None:
        doc = _read_disk(*key)
        if doc is not None:
            with _MEM_LOCK:
                _MEM[key] = doc
    exch = EXCHANGES[r["universe"]]
    head = {"schema": SCHEMA, **r, "label": "UCT breadth",
            "definition": definition(*key)}
    if doc is None:
        kick(*key)
        return {**head, "state": "pending",
                "sentence": f"UCT is gathering the {exch} breadth history; ask again in a few seconds."}
    age = now - float(doc.get("refreshedAt") or 0)
    rows = doc.get("rows") or []
    if age > (TTL_S if rows else EMPTY_TTL_S):
        kick(*key)
    # ⭐⭐ H10 (2026-11-29) -- when these counts last updated and when the next session's were due (`data_freshness`, a
    # daily series): the chart withholds and names a bar past `lateFrom`. Additive.
    try:
        from api.services import data_freshness as _df
        fresh = _df.block(_df.RULE_DAILY, rows[-1].get("d"), rows[0].get("d")) if rows else None
    except Exception:
        fresh = None
    return {**head, "state": "ready", "source": doc.get("state"), "rows": rows,
            "knownFrom": doc.get("knownFrom"), "ageS": int(age), "refreshing": age > TTL_S,
            **({"staleSince": doc["staleSince"]} if doc.get("staleSince") else {}),
            **({"freshness": fresh} if fresh else {})}
