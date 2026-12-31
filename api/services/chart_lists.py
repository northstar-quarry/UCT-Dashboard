"""⭐⭐ (2026-12-31, owner: "I want it to be able to access and build anything from any of our data") FIVE MORE LISTS UCT ALREADY
SHOWS ITS MEMBERS, READ BY AN INDICATOR ON THEIR OWN CHART (`chart_pictures` is the door; this holds what stands behind it).

  ``headlines``  the company's news headlines (`company_news.db`: the providers the licensing table clears, never a social post)
  ``blocks``     the stock's dark-pool blocks, print by print (`darkpool.db`: off-exchange prints of $4M or more)
  ``prints``     the stock's options-flow prints and what traded in each contract (`/api/flow/ticker`, read from flow-worker)
  ``holders``    its largest institutional holders and what each added or cut since its last filing (Form 13F)
  ``chain``      its options chain at up to four expirations: price, volume, open interest, implied volatility and Greeks

Each is worked out only for a chart or an alert whose indicator reads it (`level_asks`), off the request's thread, held in this
process for its own time (``TTL_S``), and handed to a program as it stands NOW, on the newest bar.

⛔ WHAT IS NEVER DONE HERE: a print is never called bullish or bearish from a fill AT the bid or the ask (`flow_print_conditions`:
only ABOVE the ask or BELOW the bid says which side pressed, and a leg of a spread says nothing); a list cut to its largest rows
says so (``of``); a source that could not be read is a reading that failed, never an empty list; nothing here reaches a model."""
from __future__ import annotations

import csv
import heapq
import logging
import sqlite3
import threading
import time
from collections import OrderedDict
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Tuple

log = logging.getLogger("pine_financial")

GROUPS = ("headlines", "blocks", "prints", "holders", "chain")
TTL_S = {"headlines": 900, "blocks": 3600, "prints": 600, "holders": 6 * 3600, "chain": 300}
MISS_TTL_S = 120
HELD_MAX = 150

HEADLINES_MAX, HEADLINE_CHARS, HEADLINE_DAYS = 300, 240, 3 * 365
BLOCKS_MAX = 400
PRINTS_MAX, PRINT_DAYS, CONTRACTS_MAX = 400, 60, 80
#: The columns of a print that are read (`flow_db.parse_columns` refuses a name it does not hold).
PRINT_COLS = ("CreatedDate", "CreatedTime", "Type", "Volume", "Price", "Side", "CallPut", "Strike", "Spot", "Premium",
              "ExpirationDate", "OI")
PRINT_READ_S = 20.0
#: The expirations held: the front one, and the nearest to each of these many days out.
CHAIN_DAYS = (30, 60, 90)
CHAIN_STRIKES = 20
SIDE_WORDS = {"AA": "above ask", "A": "at ask", "MID": "mid", "B": "at bid", "BB": "below bid"}

_held: "OrderedDict[Tuple[str, str], Tuple[float, dict]]" = OrderedDict()
_lock = threading.Lock()


def held(group: str, sym: str) -> Optional[dict]:
    with _lock:
        got = _held.get((group, sym))
        if got is None or time.time() > got[0]:
            return None
        _held.move_to_end((group, sym))
        return got[1]


def build(group: str, sym: str) -> None:
    s = str(sym or "").strip().upper()
    try:
        doc = BUILDERS[group](s)
    except Exception as e:  # noqa: BLE001 -- the field says it could not be read; never an empty list
        log.warning("chart_lists: %s for %s could not be read (%s)", group, s, type(e).__name__)
        doc = {"failed": True}
    doc = {"asOf": time.time(), **doc}
    with _lock:
        _held[(group, s)] = (time.time() + (TTL_S[group] if readable(group, doc) else MISS_TTL_S), doc)
        _held.move_to_end((group, s))
        while len(_held) > HELD_MAX:
            _held.popitem(last=False)


def _num(x: Any) -> Optional[float]:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if v == v and abs(v) != float("inf") else None


def _new_york(day: str, clock: Any) -> Tuple[Optional[float], Optional[str]]:
    """``(instant, 'HH:MM')`` of a New York day and a clock as the tapes write it ('5:43:45 PM'), or Nones."""
    from api.services.fundamentals_pit.filings import ET
    for form in ("%I:%M:%S %p", "%H:%M:%S", "%I:%M %p", "%H:%M"):
        try:
            t = datetime.strptime(str(clock or "").strip(), form)
        except ValueError:
            continue
        at = datetime.fromisoformat(day).replace(hour=t.hour, minute=t.minute, second=t.second, tzinfo=ET)
        return at.timestamp(), t.strftime("%H:%M")
    return None, None


# ── headlines ────────────────────────────────────────────────────────────────────────────────────
def _headlines(sym: str) -> dict:
    import os
    from api.services import chart_pictures, pine_data_catalog as cat, pine_financial_uct as pu
    from api.services.fundamentals_pit.filings import ET
    from api.services.news import store
    from api.services.provider_licensing_class import licensing_class_for
    path = store.db_path()
    if not os.path.exists(path):
        raise FileNotFoundError("no news store")
    ok = [p for p, pair in pu.NEWS_PROVIDERS.items() if licensing_class_for(*pair) in cat.servable_classes()]
    floor = datetime.fromtimestamp(time.time() - HEADLINE_DAYS * 86400, tz=timezone.utc).isoformat()
    if not ok:
        return {"items": []}
    with closing(sqlite3.connect("file:" + path.replace("\\", "/") + "?mode=ro", uri=True, timeout=5)) as c:
        rows = c.execute(
            "SELECT i.published_at, i.headline, i.source_display, i.source_name, i.sentiment, i.category FROM news_items i "
            "JOIN news_tickers t ON t.news_id = i.id WHERE t.ticker = ? AND t.relevance = 'direct' AND i.reject_reason = '' "
            f"AND i.is_primary = 1 AND i.source_class IN ({','.join('?' * len(pu.NEWS_SOURCE_CLASSES))}) "
            f"AND i.provider IN ({','.join('?' * len(ok))}) AND i.published_at >= ? ORDER BY i.published_at DESC LIMIT ?",
            (sym, *pu.NEWS_SOURCE_CLASSES, *ok, floor, HEADLINES_MAX)).fetchall()
    items = []
    for published, title, shown, name, mood, kind in rows:
        at, title = pu._instant(published), chart_pictures.plain(title)[:HEADLINE_CHARS]
        if at is None or not title:
            continue
        ny = datetime.fromtimestamp(at, tz=ET)
        # the session it became known in: later than its own day for one after the close, on a weekend or on a holiday
        known = pu._pf().known_from(at)
        items.append({"at": at, "day": ny.date().isoformat(), "time": ny.strftime("%H:%M"), "title": title,
                      "source": chart_pictures.plain(shown or name) or None, "mood": mood if mood in ("bullish", "bearish") else None,
                      "kind": kind or None, "known": known})
    return {"items": items}


# ── dark-pool blocks ─────────────────────────────────────────────────────────────────────────────
def _blocks(sym: str) -> dict:
    from api import darkpool_db
    from api.services.massive import to_polygon_symbol
    with closing(darkpool_db.get_conn()) as conn:
        rows = conn.execute("SELECT date, timestamp, price, volume, notional FROM darkpool_trades WHERE ticker = ? "
                            "AND notional IS NOT NULL", (to_polygon_symbol(sym),)).fetchall()
    every = []
    for day, clock, price, size, dollars in rows:
        day, price, dollars = darkpool_db.parse_date_to_sortable(day), _num(price), _num(dollars)
        if price and dollars and len(str(day)) == 10:
            every.append((dollars, day, clock, price, _num(size)))
    kept = heapq.nlargest(BLOCKS_MAX, every, key=lambda r: r[0])
    out = []
    for dollars, day, clock, price, size in kept:
        at, hm = _new_york(day, clock)
        out.append({"at": at, "day": day, "time": hm, "price": price, "size": size, "dollars": dollars})
    out.sort(key=lambda r: (r["day"], r["at"] or 0), reverse=True)
    return {"items": out, "of": len(every), "since": min((r[1] for r in every), default=None),
            "total": sum(r[0] for r in every)}


# ── options-flow prints ──────────────────────────────────────────────────────────────────────────
def _print_lines(sym: str, source: str) -> Iterable[str]:
    """One ticker's prints from flow-worker, in `PRINT_COLS` only (the exports' own read, narrowed)."""
    import httpx
    from api import flow_proxy
    from api.services.data_exports import _flow_read_base
    with httpx.stream("GET", f"{_flow_read_base()}/api/flow/ticker/{sym}", params={"source": source, "cols": ",".join(PRINT_COLS)},
                      headers=flow_proxy.internal_read_headers(), timeout=PRINT_READ_S) as resp:
        if resp.status_code != 200:
            raise RuntimeError(f"flow read answered {resp.status_code}")
        yield from resp.iter_lines()


def _mdy(raw: Any) -> Optional[str]:
    try:
        m, d, y = (int(p) for p in str(raw).strip().split("/"))
        return date(y + 2000 if y < 100 else y, m, d).isoformat()
    except (TypeError, ValueError):
        return None


def lean_of(call: bool, side: Optional[str], spread: bool) -> Optional[str]:
    """'bullish' | 'bearish' | None: only a print above the ask or below the bid says which side pressed."""
    if spread or side not in ("AA", "BB"):
        return None
    return "bullish" if call == (side == "AA") else "bearish"


def fold_prints(lines: Iterable[str], first_day: str) -> Optional[dict]:
    """The largest prints since ``first_day`` and every contract's totals over ALL of them. None for a tape with no rows."""
    from api.flow_summary import _side, _to_cp
    it = csv.reader(ln for ln in lines if ln and ln.strip())
    head = next(it, None)
    if head is None:
        return None
    if any(c not in head for c in PRINT_COLS):
        raise RuntimeError("the flow tape came back in an unexpected shape")
    at = {c: head.index(c) for c in PRINT_COLS}
    top: list = []
    contracts: Dict[tuple, list] = {}
    rows = count = 0
    since = None
    for n, r in enumerate(it):
        if len(r) != len(head):
            continue
        rows += 1
        day, money, cp = _mdy(r[at["CreatedDate"]]), _num(r[at["Premium"]]), _to_cp(r[at["CallPut"]])
        strike, expiry = _num(r[at["Strike"]]), _mdy(r[at["ExpirationDate"]])
        if day is None or day < first_day or not money or cp not in ("C", "P") or strike is None or expiry is None:
            continue
        count += 1
        since = day if since is None else min(since, day)
        size = _num(r[at["Volume"]]) or 0.0
        side, kind = _side(r[at["Side"]]), str(r[at["Type"]] or "").upper()
        lean = lean_of(cp == "C", side, kind.startswith("ML"))
        tot = contracts.setdefault((cp, strike, expiry), [0, 0.0, 0.0, 0.0, 0.0])
        tot[0] += 1
        tot[1] += size
        tot[2] += money
        if lean:
            tot[3 if lean == "bullish" else 4] += money
        heapq.heappush(top, (money, n, day, r[at["CreatedTime"]], cp, strike, expiry, size, _num(r[at["Price"]]), side, kind, lean,
                             _num(r[at["Spot"]]), _num(r[at["OI"]])))
        if len(top) > PRINTS_MAX:
            heapq.heappop(top)
    if not rows:
        return None
    prints = []
    for money, _n, day, clock, cp, strike, expiry, size, price, side, kind, lean, spot, oi in top:
        moment, hm = _new_york(day, clock)
        prints.append({"at": moment, "day": day, "time": hm, "type": "call" if cp == "C" else "put", "strike": strike, "expiry": expiry,
                       "size": size, "price": price, "premium": money, "side": SIDE_WORDS.get(side),
                       "how": "spread" if kind.startswith("ML") else "sweep" if "SWEEP" in kind else "block" if "BLOCK" in kind else None,
                       "lean": lean, "spot": spot, "oi": oi})
    prints.sort(key=lambda p: (p["day"], p["at"] or 0), reverse=True)
    most = sorted(contracts.items(), key=lambda kv: -kv[1][2])[:CONTRACTS_MAX]
    return {"items": prints, "of": count, "since": since,
            "contracts": [{"type": "call" if cp == "C" else "put", "strike": k, "expiry": e, "prints": t[0], "size": t[1],
                           "premium": t[2], "bullish": t[3], "bearish": t[4]} for (cp, k, e), t in most]}


def _prints(sym: str) -> dict:
    first = (date.today() - timedelta(days=PRINT_DAYS)).isoformat()
    # an index or a fund is filed under the other source; asked there only when the first holds no row of it at all
    got = fold_prints(_print_lines(sym, "stocks"), first)
    if got is None:
        got = fold_prints(_print_lines(sym, "indexes"), first)
    return got or {"items": [], "of": 0, "since": None, "contracts": []}


# ── holders ──────────────────────────────────────────────────────────────────────────────────────
def _holders(sym: str) -> dict:
    from api.services import institutional_holdings as ih
    own = ih._ownership_result(sym)
    if own.get("_source") != "fmp":                       # Yahoo's table has no licence row for a chart, and no change
        return {"items": [], "quarter": None}
    return {"quarter": own.get("as_of"),
            "items": [{"name": str(h["holder"]).strip(), "shares": _num(h.get("shares")), "percent": _num(h.get("pct_out")),
                       "value": _num(h.get("value")), "change": _num(h.get("change_shares")), "did": h.get("change")}
                      for h in own.get("top_holders") or [] if h.get("holder")]}


# ── the options chain ────────────────────────────────────────────────────────────────────────────
def expirations_held(every: Iterable[Any], today: date) -> List[str]:
    """The front expiration and the nearest to each of ``CHAIN_DAYS`` out, soonest first, none twice."""
    days = sorted({str(e)[:10] for e in every if str(e)[:10] >= today.isoformat()})
    if not days:
        return []
    out = {days[0]}
    for n in CHAIN_DAYS:
        out.add(min(days, key=lambda e: (abs((date.fromisoformat(e) - today).days - n), e)))
    return sorted(out)


def _contract(c: Mapping[str, Any]) -> dict:
    bid, ask = _num(c.get("bid")), _num(c.get("ask"))
    mid = (bid + ask) / 2 if bid is not None and ask and ask >= bid else None
    return {"type": c.get("type"), "strike": _num(c.get("strike")), "bid": bid, "ask": ask, "mid": mid, "last": _num(c.get("last")),
            "volume": _num(c.get("day_volume")), "oi": _num(c.get("open_interest")),
            "iv": None if _num(c.get("iv")) is None else _num(c.get("iv")) * 100,
            "delta": _num(c.get("delta")), "gamma": _num(c.get("gamma")), "theta": _num(c.get("theta")), "vega": _num(c.get("vega"))}


def _leg(leg: dict) -> dict:
    return {**leg, "move": expected_move(leg)}


def _chain(sym: str) -> dict:
    from api.services import polygon_options as po
    if not po.chain_enabled():                                  # one switch closes the chain page and the charts together
        return {"items": []}
    from api.services.fundamentals_pit.filings import ET
    listed = po.list_expirations(sym)
    if listed.get("error"):
        raise RuntimeError("the expirations could not be read")
    today, out, missed = datetime.now(ET).date(), [], 0
    for e in expirations_held(listed.get("expirations") or [], today):
        got = po.get_chain(sym, expiration=e, strikes_around_spot=CHAIN_STRIKES)
        rows = [_contract(c) for c in (got.get("calls") or []) + (got.get("puts") or [])] if not got.get("error") else []
        rows = [r for r in rows if r["strike"] is not None and r["type"] in ("call", "put")]
        if not rows:
            missed += 1
            continue
        out.append(_leg({"expiry": e, "days": (date.fromisoformat(e) - today).days, "spot": _num(got.get("spot")), "contracts": rows}))
    if missed and not out:
        raise RuntimeError("no chain could be read")
    return {"items": out}


BUILDERS: Dict[str, Callable[[str], dict]] = {"headlines": _headlines, "blocks": _blocks, "prints": _prints, "holders": _holders,
                                              "chain": _chain}


# ── what a reader is handed ──────────────────────────────────────────────────────────────────────
def readable(group: str, doc: Any) -> bool:
    return isinstance(doc, Mapping) and not doc.get("failed") and bool(doc.get("items"))


def expected_move(leg: Mapping[str, Any]) -> Optional[float]:
    """Percent of the price the at-the-money straddle costs: the call and the put at the strike nearest the price."""
    spot, by = leg.get("spot"), {}
    for c in leg.get("contracts") or []:
        by.setdefault(c["strike"], {})[c["type"]] = c.get("mid")
    both = [k for k, v in by.items() if v.get("call") is not None and v.get("put") is not None]
    if not spot or not both:
        return None
    k = min(both, key=lambda s: (abs(s - spot), s))
    return (by[k]["call"] + by[k]["put"]) / spot * 100


def value(group: str, doc: Mapping[str, Any]) -> Optional[float]:
    items = doc["items"]
    if group == "headlines":
        since = (datetime.fromtimestamp(doc["asOf"], tz=timezone.utc).date() - timedelta(days=30)).isoformat()
        return float(sum(1 for i in items if i["day"] >= since))
    if group == "blocks":
        return max(items, key=lambda i: i["dollars"])["price"]
    if group == "prints":
        return max(i["premium"] for i in items)
    if group == "holders":
        held_ = [i["percent"] for i in items[:10] if i["percent"] is not None]
        return sum(held_) if held_ else None
    return items[0]["move"]


def now(group: str, doc: Mapping[str, Any]) -> dict:
    return {k: v for k, v in doc.items() if k != "failed"}


WHY = {
    "headlines": "UCT holds no news headline about this symbol",
    "blocks": "UCT holds no dark-pool block ($4M or more, off-exchange) for this symbol",
    "prints": f"UCT holds no options-flow print for this symbol in the last {PRINT_DAYS} days",
    "holders": "UCT holds no list of institutional holders for this symbol",
    "chain": "UCT holds no options chain for this symbol",
}
FAILED = {"headlines": "the news headlines", "blocks": "the dark-pool blocks", "prints": "the options-flow prints",
          "holders": "the institutional holders", "chain": "the options chain"}


def why(group: str, doc: Any) -> str:
    return f"{FAILED[group]} could not be read just now" if isinstance(doc, Mapping) and doc.get("failed") else WHY[group]


# ── what the assistant's own check runs a program on: made up, no company's and no source's ──────
def at_price(group: str, picture: dict, price: float) -> dict:
    """A made picture (`probe`, a stock at 100) with its prices around ``price``, so what a build draws from it lands on the chart."""
    f = price / 100.0

    def of(row: dict, *keys: str) -> dict:
        return {**row, **{k: round(row[k] * f, 4) for k in keys if isinstance(row.get(k), (int, float))}}
    if group == "blocks":
        return {**picture, "items": [{**of(r, "price"), "size": round(r["size"] / f, 2)} for r in picture["items"]]}
    if group == "prints":
        return {**picture, "items": [of(r, "strike", "spot") for r in picture["items"]],
                "contracts": [of(r, "strike") for r in picture["contracts"]]}
    if group == "chain":
        return {**picture, "items": [_leg({**of(leg, "spot"), "contracts": [of(r, "strike", "bid", "ask", "mid", "last") for r in leg["contracts"]]})
                                     for leg in picture["items"]]}
    return picture


def probe(group: str, day0: date) -> dict:
    from api.services.fundamentals_pit.filings import ET

    def moment(back: int, hour: int, minute: int = 0) -> Tuple[float, str, str]:
        d = day0 - timedelta(days=back)
        return datetime(d.year, d.month, d.day, hour, minute, tzinfo=ET).timestamp(), d.isoformat(), f"{hour:02d}:{minute:02d}"
    made = {"asOf": 1_700_000_000}
    if group == "headlines":
        said = ("Company beats earnings estimates and raises guidance", "Analyst upgrades the stock to buy", "New product launch announced",
                "Shares fall after a downgrade", "Company files a new contract with the government", "Lawsuit filed over a patent")
        out = []
        for k in range(24):
            at, day, hm = moment(1 + 5 * k, 17 if k % 3 == 0 else 8 + k % 7, 15)
            known = (day0 - timedelta(days=5 * k)).isoformat() if k % 3 == 0 else day
            out.append({"at": at, "day": day, "time": hm, "title": said[k % 6], "source": f"Source {chr(65 + k % 4)}",
                        "mood": ("bullish", "bullish", None, "bearish", None, "bearish")[k % 6],
                        "kind": ("earnings", "analyst", "product", "analyst", "other", "legal")[k % 6], "known": known})
        return {**made, "items": out}
    if group == "blocks":
        out = []
        for k in range(40):
            at, day, hm = moment(1 + 3 * k, 10 + k % 7, k % 60)
            price = round(100 + (k * 7 % 23) * 0.5, 2)
            out.append({"at": at, "day": day, "time": hm, "price": price, "size": 50_000.0 + 5_000 * (k % 9),
                        "dollars": round(price * (50_000 + 5_000 * (k % 9)), 2)})
        return {**made, "items": out, "of": 55, "since": out[-1]["day"], "total": sum(b["dollars"] for b in out) + 6e7}
    if group == "prints":
        out, contracts = [], {}
        for k in range(48):
            at, day, hm = moment(1 + k, 9 + k % 7, 35)
            call, side = k % 3 != 0, ("AA", "A", "MID", "B", "BB")[k % 5]
            strike, expiry = 90.0 + 5 * (k % 7), (day0 + timedelta(days=30 * (1 + k % 3))).isoformat()
            size, price = 4_000.0 + 500 * (k % 8), 2.5 + (k % 5)
            lean = lean_of(call, side, k % 11 == 0)
            out.append({"at": at, "day": day, "time": hm, "type": "call" if call else "put", "strike": strike, "expiry": expiry, "size": size,
                        "price": price, "premium": size * price * 100, "side": SIDE_WORDS[side],
                        "how": "spread" if k % 11 == 0 else ("sweep", "block")[k % 2], "lean": lean, "spot": 100.0, "oi": 1000.0 + 10 * k})
            t = contracts.setdefault((out[-1]["type"], strike, expiry), [0, 0.0, 0.0, 0.0, 0.0])
            t[0] += 1
            t[1] += size
            t[2] += size * price * 100
            if lean:
                t[3 if lean == "bullish" else 4] += size * price * 100
        most = sorted(contracts.items(), key=lambda kv: -kv[1][2])
        return {**made, "items": out, "of": 120, "since": out[-1]["day"],
                "contracts": [{"type": c, "strike": s, "expiry": e, "prints": t[0], "size": t[1], "premium": t[2], "bullish": t[3],
                               "bearish": t[4]} for (c, s, e), t in most]}
    if group == "holders":
        return {**made, "quarter": (day0 - timedelta(days=75)).isoformat(), "items": [
            {"name": f"Fund {chr(65 + k)}", "shares": 9e7 / (k + 1), "percent": round(9 / (k + 1), 2), "value": 9e9 / (k + 1),
             "change": (1e6 if k % 3 else -8e5) * (1 if k != 4 else 0), "did": "flat" if k == 4 else "added" if k % 3 else "reduced"}
            for k in range(15)]}
    legs = []
    for n in (4, 32, 60, 95):
        rows = []
        for j in range(-10, 11):
            strike = 100.0 + 2.5 * j
            for kind in ("call", "put"):
                worth = max(0.0, -2.5 * j if kind == "call" else 2.5 * j) + 0.4 * n ** 0.5 / (1 + abs(j) / 3)
                delta = max(0.02, min(0.98, 0.5 - 0.05 * j))
                rows.append({"type": kind, "strike": strike, "bid": round(worth - 0.05, 2), "ask": round(worth + 0.05, 2), "mid": round(worth, 2),
                             "last": round(worth, 2), "volume": 100.0 * (11 - abs(j)), "oi": 500.0 * (11 - abs(j)), "iv": 30 + abs(j) * 0.8,
                             "delta": delta if kind == "call" else delta - 1, "gamma": 0.03, "theta": -0.05, "vega": 0.1})
        legs.append(_leg({"expiry": (day0 + timedelta(days=n)).isoformat(), "days": n, "spot": 100.0, "contracts": rows}))
    return {**made, "items": legs}


def reset_for_tests() -> None:
    with _lock:
        _held.clear()
