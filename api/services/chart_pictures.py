"""⭐⭐ (2026-12-31, owner: "Everything yes", to "May charts use earnings-call transcripts, revenue by segment and congress
trades?") THREE DATA SETS UCT ALREADY SHOWS ITS MEMBERS, READ BY AN INDICATOR ON THEIR OWN CHART.

  ``congress``  a stock's trades disclosed by members of Congress (`congress_trades.for_symbol`, FMP's two chambers): how many
                buys and how many sells were disclosed each session, point in time by the DISCLOSURE day, and the list itself
  ``segments``  a company's revenue by product and by region, by year and by quarter (`revenue_segments`)
  ``calls``     the last ``CALLS_KEPT`` earnings calls, turn by turn, so a program counts any word in them and quotes the line

Each is a group of `level_asks`: read from the vendor only for a chart or an alert whose indicator reads it, off the request's
thread, and held in this process (``held``). A program reads the list as it stands NOW, on the newest bar (`bar.congress()`,
`bar.segments()`, `bar.calls()`: ``now``, handed to its run under ``'<read>|now'``); the two disclosed counts are ordinary dated
series a formula, an alert and a program read on every bar (``points``).

⛔ WHAT IS NEVER DONE HERE: a disclosed amount is a RANGE and stays one; a chamber that could not be read is said, never read as
"no trades"; a call is never handed to a model (the assistant writes a program against a made-up call, `probe`), and is served
only to a chart that asks for it by name (``ASKED_ONLY``), not to every reader of the symbol's figures.
"""
from __future__ import annotations

import logging
import re
import threading
import time
from collections import OrderedDict
from datetime import date, timedelta
from typing import Any, Dict, List, Mapping, Optional, Tuple

from api.services import chart_lists

log = logging.getLogger("pine_financial")

#: read id -> (its group, its catalogue field). The browser's twin is `jsLane/pictures.js`.
READS: Dict[str, Tuple[str, str]] = {
    "EV-FCX-D0": ("congress", "UCT_CONGRESS_NOW"),
    "EV-FSG-D0": ("segments", "UCT_SEGMENTS_NOW"),
    "EV-FCL-D0": ("calls", "UCT_CALLS_NOW"),
    # (2026-12-31) what `chart_lists` holds
    "EV-FHL-D0": ("headlines", "UCT_HEADLINES_NOW"),
    "EV-FDB-D0": ("blocks", "UCT_BLOCKS_NOW"),
    "EV-FPR-D0": ("prints", "UCT_PRINTS_NOW"),
    "EV-FTH-D0": ("holders", "UCT_HOLDERS_NOW"),
    "EV-FCH-D0": ("chain", "UCT_CHAIN_NOW"),
}
GROUPS = ("congress", "segments", "calls", *chart_lists.GROUPS)
#: catalogue series -> group
SERIES = {"congress_buys": "congress", "congress_sells": "congress", "congress_recent": "congress",
          "segment_top_share": "segments", "call_words": "calls", "headlines_month": "headlines", "block_largest_price": "blocks",
          "print_largest": "prints", "holders_top_ten": "holders", "expected_move": "chain"}
DATED = ("congress_buys", "congress_sells")
#: The catalogue's name for these fields' store.
STORE = "asked_pictures"
#: A picture this large, or text under its own licence row, goes only to a chart that named it.
ASKED_ONLY = frozenset({"calls", *chart_lists.GROUPS})

CALLS_KEPT = 8
#: One call's text is cut here (the longest calls run about 90,000 characters).
CALL_CHARS_MAX = 120_000
CALLS_SYMBOLS_MAX = 30
CALLS_TTL_S = 6 * 3600
CALLS_MISS_TTL_S = 900
RECENT_DAYS = 90
TRADES_MAX = 200
YEARS_MAX, QUARTERS_MAX, SEGMENTS_MAX = 6, 12, 12

_calls: "OrderedDict[str, Tuple[float, dict]]" = OrderedDict()
_calls_lock = threading.Lock()

_ASCII = {"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u2026": "...",
          "\u00a0": " ", "\u2011": "-"}
_ASCII_RE = re.compile("|".join(map(re.escape, _ASCII)))


def plain(text: Any) -> str:
    """A turn's words with its curly quotes and dashes made plain, so a typed word matches the way it was printed."""
    return re.sub(r"\s+", " ", _ASCII_RE.sub(lambda m: _ASCII[m.group()], str(text or ""))).strip()


# ── what each group holds, and how it is worked out ──────────────────────────────────────────────
def held(group: str, sym: str) -> Optional[dict]:
    """This process's copy, or None. Never a vendor read."""
    s = str(sym or "").strip().upper()
    if group in chart_lists.GROUPS:
        return chart_lists.held(group, s)
    if group == "congress":
        from api.services import congress_trades
        from api.services.cache import cache
        # one switch closes the panel and the charts (`CONGRESS_TRADES_ENABLED`)
        return cache.get(f"congress_trades::{s}") if congress_trades.is_enabled() else None
    if group == "segments":
        from api.services.revenue_segments_held import held_segments
        year, _ = held_segments(s, "annual")
        quarter, _ = held_segments(s, "quarter")
        return {"annual": year, "quarter": quarter} if year and quarter else None
    with _calls_lock:
        got = _calls.get(s)
        if got is None or time.time() > got[0]:
            return None
        _calls.move_to_end(s)
        return got[1]


def held_all(sym: str) -> Dict[str, Optional[dict]]:
    out: Dict[str, Optional[dict]] = {}
    for g in GROUPS:
        try:
            out[g] = held(g, sym)
        except Exception:  # noqa: BLE001 -- the field says so by name
            log.exception("chart_pictures: %s held read failed for %s", g, sym)
            out[g] = None
    return out


def build(group: str, sym: str) -> None:
    """Work one group out and hold it (`level_asks`' thread; never a request's)."""
    if group in chart_lists.GROUPS:
        chart_lists.build(group, sym)
    elif group == "congress":
        from api.services import congress_trades
        if congress_trades.is_enabled():
            congress_trades.for_symbol(sym)
    elif group == "segments":
        from api.services import revenue_segments
        for period in ("annual", "quarter"):
            revenue_segments.get_segments(sym, period, wait_s=20)
    elif group == "calls":
        _build_calls(sym)


def _build_calls(sym: str) -> None:
    from api.services import fmp_transcripts as ft
    s = str(sym).strip().upper()
    calls, unread = [], 0
    for year, quarter in ft._available(s)[:CALLS_KEPT]:
        row = ft._fetch(s, year, quarter)
        turns, room = [], CALL_CHARS_MAX
        for seg in ft._segment((row or {}).get("content") or ""):
            text = plain(seg.get("content"))[:room]
            if text:
                turns.append([plain(seg.get("speaker")), text])
                room -= len(text)
            if room <= 0:
                break
        if not turns:
            unread += 1
            continue
        calls.append({"quarter": f"{year}Q{quarter}", "date": str((row or {}).get("date") or "")[:10] or None, "turns": turns,
                      "words": sum(len(t.split()) for _, t in turns)})
    doc = {"asOf": time.time(), "calls": calls, "unread": unread}
    with _calls_lock:
        _calls[s] = (time.time() + (CALLS_TTL_S if calls and not unread else CALLS_MISS_TTL_S), doc)
        _calls.move_to_end(s)
        while len(_calls) > CALLS_SYMBOLS_MAX:
            _calls.popitem(last=False)


# ── the picture a program reads ───────────────────────────────────────────────────────────────────
def _readable(group: str, doc: Any) -> bool:
    if not isinstance(doc, Mapping):
        return False
    if group in chart_lists.GROUPS:
        return chart_lists.readable(group, doc)
    if group == "congress":
        return doc.get("state") in ("ok", "partial", "none_disclosed")
    if group == "segments":
        return bool(_periods(doc, "product", "annual") or _periods(doc, "region", "annual")
                    or _periods(doc, "product", "quarter") or _periods(doc, "region", "quarter"))
    return bool(doc.get("calls"))


def _periods(doc: Mapping[str, Any], by: str, period: str) -> list:
    leg = ((doc.get(period) or {}).get(by) or {})
    return leg.get("periods") or [] if leg.get("state") == "ok" else []


def as_of(group: str, doc: Mapping[str, Any]) -> Optional[float]:
    if group == "congress":
        return doc.get("fetched_at")
    if group == "calls" or group in chart_lists.GROUPS:
        return doc.get("asOf")
    from datetime import datetime
    try:
        return datetime.fromisoformat(str((doc.get("annual") or {}).get("read_at")).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def now(group: str, doc: Any) -> Optional[dict]:
    """The list as it stands now, in the shape `prelude.js` reads (`pictures`), or None where UCT holds none."""
    if not _readable(group, doc):
        return None
    if group in chart_lists.GROUPS:
        return chart_lists.now(group, doc)
    if group == "congress":
        missing = [k for k, c in (doc.get("chambers") or {}).items() if c.get("state") == "unavailable"]
        return {"asOf": as_of(group, doc), "missing": missing,
                "trades": [{"member": t["member"], "chamber": t["chamber_label"], "owner": t.get("owner"), "side": t["side"],
                            "amount": t.get("amount"), "low": t.get("amount_low"), "high": t.get("amount_high"),
                            "asset": t.get("asset_type"), "traded": t.get("transaction_date"),
                            "disclosed": t.get("disclosure_date"), "lag": t.get("lag_days")}
                           for t in (doc.get("trades") or [])[:TRADES_MAX]]}
    if group == "segments":
        def leg(by: str, period: str, most: int) -> list:
            return [{"end": p["date"], "label": p["label"], "currency": p.get("currency"), "total": p["total"],
                     "segments": [[s["name"], s["revenue"], s["share"]] for s in p["segments"][:SEGMENTS_MAX]]}
                    for p in _periods(doc, by, period)[:most]]
        return {"asOf": as_of(group, doc),
                "product": {"year": leg("product", "annual", YEARS_MAX), "quarter": leg("product", "quarter", QUARTERS_MAX)},
                "region": {"year": leg("region", "annual", YEARS_MAX), "quarter": leg("region", "quarter", QUARTERS_MAX)}}
    return {"asOf": as_of(group, doc), "calls": doc["calls"]}


def recent(trades: Any, today: Optional[date] = None) -> int:
    """How many trades were disclosed in the last ``RECENT_DAYS`` days."""
    since = ((today or date.today()) - timedelta(days=RECENT_DAYS)).isoformat()
    return sum(1 for t in trades or [] if (t.get("disclosure_date") or "") >= since)


def value(series: str, doc: Any) -> Optional[float]:
    """The one number a formula reads of a picture, as it stands now."""
    group = SERIES[series]
    if not _readable(group, doc):
        return None
    if group in chart_lists.GROUPS:
        return chart_lists.value(group, doc)
    if series == "congress_recent":
        return float(recent(doc.get("trades")))
    if series == "segment_top_share":
        rows = _periods(doc, "product", "annual") or _periods(doc, "region", "annual")
        shares = [s["share"] for s in rows[0]["segments"] if s.get("share") is not None] if rows else []
        return max(shares) if shares else None
    return float(doc["calls"][0]["words"])


# ── the two dated series ──────────────────────────────────────────────────────────────────────────
def points(series: str, doc: Any) -> List[dict]:
    """How many buys (or sells) of the stock were disclosed, each session: a disclosure counts on the session AFTER its day (UCT
    does not hold its hour), 0 on a session with none. ⛔ Nothing while a chamber is missing (a count of one is not the count),
    and nothing before the oldest row the vendor's capped list still holds."""
    from api.services import pine_financial_uct as pu
    if not isinstance(doc, Mapping) or doc.get("state") != "ok":
        return []
    pf, side = pu._pf(), {"congress_buys": "buy", "congress_sells": "sell"}[series]
    rows = [(t, pu._day(t.get("disclosure_date"))) for t in doc.get("trades") or []]
    rows = [(t, d) for t, d in rows if d is not None]
    if not rows:
        return []
    since = min(d for _, d in rows)
    for chamber, c in (doc.get("chambers") or {}).items():
        if c.get("at_cap"):              # older rows were left out: whole days start after the oldest one kept
            since = max(since, min((d for t, d in rows if t.get("chamber") == chamber), default=since) + timedelta(days=1))
    counts: Dict[str, int] = {}
    for t, d in rows:
        if d < since or t.get("side") != side:
            continue
        kf = pf.known_from(pu._after_day(d))
        if kf is not None:
            counts[kf] = counts.get(kf, 0) + 1
    first = pf.known_from(pu._after_day(since))
    read = as_of("congress", doc)
    last = pf.known_from(float(read)) if read else None
    if first is None or last is None:
        return []
    return [pu._point(close, d.isoformat(), float(counts.get(d.isoformat(), 0)), d.isoformat())
            for d, close in pu._sessions(date.fromisoformat(first), date.fromisoformat(last))]


WHY = {
    "congress": "UCT holds no trades disclosed by members of Congress for this symbol",
    "segments": "UCT holds no revenue by segment for this symbol",
    "calls": "UCT holds no earnings call for this symbol",
}


def why(group: str, doc: Any) -> str:
    """The member's reason a field of this group is blank."""
    if group in chart_lists.GROUPS:
        return chart_lists.why(group, doc)
    if group == "congress" and isinstance(doc, Mapping):
        if doc.get("state") == "partial":
            return "one chamber's trade disclosures could not be read just now, so they are not counted"
        if doc.get("state") == "unavailable":
            return "the disclosures of members of Congress could not be read just now"
    return WHY[group]


# ── what the assistant's own check runs a program on ──────────────────────────────────────────────
_PROBE_TALK = (
    "We delivered record revenue and strong demand across every region this quarter. Gross margin improved as pricing held and "
    "costs came down. Artificial intelligence and AI infrastructure drove data center growth, and our backlog grew again. We "
    "are raising our full year guidance for revenue and earnings. We see tariffs, inflation, interest rates and supply chain "
    "costs as headwinds, and China remains uncertain. Consumers are cautious about a recession, but customers keep spending. "
    "Competition is intense, inventory is healthy, and we repurchased shares through our buyback and paid our dividend. Free "
    "cash flow and capital expenditures were in line with our outlook. We continue hiring in cloud, software and robotics. ")


def probe(group: str, day0: date) -> dict:
    """A made picture for the check of a program being written: no company's, so nothing a source said reaches a model. Marked
    ``check``: on it, a name an answer does not have stops the run and says the ones it has (`prelude.js::named`)."""
    return {**_probe(group, day0), "check": True}


def _probe(group: str, day0: date) -> dict:
    def back(n: int) -> str:
        return (day0 - timedelta(days=n)).isoformat()
    if group in chart_lists.GROUPS:
        return chart_lists.probe(group, day0)
    if group == "congress":
        return {"asOf": 1_700_000_000, "missing": [], "trades": [
            {"member": f"Member {chr(65 + k % 6)}", "chamber": "House" if k % 2 else "Senate", "owner": "Self",
             "side": "sell" if k % 3 == 2 else "buy", "amount": "$1,001 - $15,000", "low": 1001.0, "high": 15000.0,
             "asset": "Stock", "traded": back(32 + 9 * k), "disclosed": back(5 + 9 * k), "lag": 27} for k in range(12)]}
    if group == "segments":
        def leg(names: Tuple[str, ...], count: int, step: int, label: str) -> list:
            out = []
            for k in range(count):
                sizes = [round(1e9 * (n + 1) * (1 + 0.05 * (count - k)), 0) for n in range(len(names))][::-1]
                total = sum(sizes)
                out.append({"end": back(60 + step * k), "label": label % (count - k), "currency": "USD", "total": total,
                            "segments": [[n, v, round(100 * v / total, 2)] for n, v in zip(names, sizes)]})
            return out
        products, regions = ("Segment A", "Segment B", "Segment C", "Segment D"), ("Americas", "Europe", "Asia")
        return {"asOf": 1_700_000_000,
                "product": {"year": leg(products, 6, 365, "FY %d"), "quarter": leg(products, 12, 91, "Q%d")},
                "region": {"year": leg(regions, 6, 365, "FY %d"), "quarter": leg(regions, 12, 91, "Q%d")}}
    calls = []
    for k in range(CALLS_KEPT):
        turns = [["Operator", "Welcome to the earnings call."], ["Chief Executive", _PROBE_TALK * (1 + (CALLS_KEPT - k) % 4)],
                 ["Chief Financial Officer", _PROBE_TALK]]
        calls.append({"quarter": f"Q{k + 1}", "date": back(20 + 91 * k), "turns": turns,
                      "words": sum(len(t.split()) for _, t in turns)})
    return {"asOf": 1_700_000_000, "calls": calls}


def reset_for_tests() -> None:
    with _calls_lock:
        _calls.clear()
    chart_lists.reset_for_tests()
