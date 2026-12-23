"""THE FIGURES ONLY THE CHART READS, FOR THE DOOR'S OWN CHECK OF A SCRIPT.

The chart places a company's earnings reads (``EV-FRD-D0`` days since a report, ``EV-FRG-D0`` the gap after it,
``EV-FNE-D0`` days to the next one ...), its analyst, news, dark pool and options level reads from ONE financial document
the server sends it. The alert lane does not read those fields (``ast_data_supply.SERVER_FINANCIAL_STORES``), so a script
that declares one was never run on the member's own bars before it was shown (22 of 29 skipped checks in the rig logs of
2026-12-12 were earnings reads). This module answers them from the same document, placed by the same rules, for that check
only: alerts, scans and backtests keep theirs.

Read-only and without a wait: the held copy or nothing. A read it cannot answer raises ``NotSupplied`` and the check is
skipped by name, as before. The rules are ports of ``pineFinancial.js`` (``deriveReportField``, ``deriveDaysSince``);
``tests/test_door_chart_reads.py`` runs both on the same bars.

(2026-12-22) A WEEK AND A MONTH. The chart places a figure on the bar whose LAST SESSION is on or after the day it is
known from, and counts the days since a report to that last session (``placeFinancial``, ``financialBarSessions``,
``deriveDaysSince``). ``column(..., tf)`` is that rule for a weekly and a monthly chart; a read the catalogue lists for
other charts only (the gap after a report) is left blank there, as the chart leaves it. The check is handed these on a
week or a month for the reads the catalogue lists there (``charted``); before, such a build was not run at all.
``tests/test_door_chart_reads_weekly_monthly.py`` holds both to one committed fixture the browser engine writes.
"""
from __future__ import annotations

import bisect
import math
from datetime import date, timedelta
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

#: Calendar days a hole is looked for across (``deriveReportField``'s bound).
_GAP_DAYS = 15


class NotSupplied(Exception):
    """A declared read this server cannot answer right now: the check is skipped, nothing is said."""


#: the states of a held field the chart answers with "UCT's store holds no ..." (`otherSymbols.js::financialDecision`:
#: `FINANCIAL_NONE`, `FINANCIAL_WITHHELD`): a final answer, never "not yet"
HELD_NONE_STATES = ("missing", "none", "withheld")
#: the two of them only a symbol whose FILINGS are in hand can be given (`pine_financial.build_fields`): the filings were
#: read and do not yield the figure, or its per-share figures are withheld. Each is this symbol's own answer.
FILINGS_READ_STATES = ("missing", "withheld")


#: the charts a figure is placed on by its bars' own sessions (`pineFinancial.js::FINANCIAL_TIMEFRAMES`), as the
#: check names a chart (`door_self_verify.chart_of`)
CHART_CODES = ("D", "W", "M")


class HeldNone(list):
    """⭐⭐ (2026-12-21, rig set d impossible_refuse-D002: GEX levels on META, "the chart shows a 'not drawn' note" under a
    reply that said three bars are drawn) A column of None the DOCUMENT ITSELF answers: it is ready, for this symbol, and
    holds no such figure, so the member's chart draws nothing from this read either (`otherSymbols.js::financialDecision`).
    Before, this was `NotSupplied`, the check was skipped (`supply-missing`) and nothing was said, so an empty build shipped
    as drawing. A run over it is a real run: its silence is the build's (`door_self_verify.watched` does not count it as
    a read this check failed to hold)."""


def symbols_own_none(field: Any) -> bool:
    """Is this field's empty state one that can only be THIS symbol's answer on this server? The two filings states
    (`FILINGS_READ_STATES`), and a CURRENT level (`pine_financial_uct.current_fields`: laid over at request time from
    what this process holds now, with no stored history to be missing: its "none" is "nothing is computed right now",
    which is what the member's chart is answered too)."""
    return isinstance(field, Mapping) and (field.get("state") in FILINGS_READ_STATES
                                           or (field.get("current") is True and field.get("state") == "none"))


def held_for_some_symbol(key: str, symbol: str) -> bool:
    """⭐⭐ (2026-12-21, rig set d alerts-D005 on #5718, four drives of four: "UCT's check on 1500 COST daily bars:
    `Put/Call OI ratio` has no value on any bar" under a chart that drew 46 values of it) Does THIS SERVER hold the figure
    ``key`` (`UCT_PUT_CALL_OI_RATIO:D`) for any symbol but ``symbol``? A field's "none" is written whenever the store
    behind it answered nothing: for a symbol that truly has none, and equally on a server whose copy of that store is
    empty (a development door, a pod whose volume has not filled) or whose read of it failed (`pine_financial.refresh`
    names the field "none" then). Only the first is the member's chart's answer. A copy this process already holds
    (`pine_financial.held_in_process`: no disk read, nothing queued) with that same figure in hand is the proof the store
    is here, and the "none" is then the symbol's own. Never raises (False)."""
    try:
        from api.services import pine_financial
        own = str(symbol).strip().upper()
        for doc in pine_financial.held_in_process():
            if not isinstance(doc, Mapping) or str(doc.get("symbol") or "").strip().upper() == own:
                continue
            f = (doc.get("fields") or {}).get(key)
            if isinstance(f, Mapping) and f.get("state") == "ok" and f.get("points"):
                return True
        return False
    except Exception:                                  # noqa: BLE001 -- unreadable: no proof, so nothing is claimed
        return False


class LeftBlank(HeldNone):
    """(2026-12-22) A column of None for a read the catalogue serves on other charts only (the gap after a report, on a
    week or a month): the member's chart leaves it blank there by name and draws the rest
    (`scriptColumns.js::dataColumns`), so this too is the chart's own answer, never a read this check failed to hold."""


def read_of(ticker: Any) -> Optional[Dict[str, Any]]:
    """``{field, gaps, derive, charts}`` (``charts``: the catalogue's own list for the field, None where it names none) of a document read on the chart's OWN symbol that the alert lane does not answer, else
    None (another symbol's, a report back, and every other family stay that lane's to answer or refuse)."""
    from api.services import ast_data_supply as ads
    from api.services import pine_data_catalog as cat
    t = str(ticker or "").strip().upper()
    r = ads.read_of(t)
    if not r or r.get("family") != "financial" or not (t.endswith("-D0") or t.endswith("-D1")):
        return None
    if ads.financial_read_of(t) is not None:
        return None
    spec = (cat.families(None)["financial"].get("fields") or {}).get(r.get("field"))
    if not isinstance(spec, Mapping):
        return None
    charts = spec.get("charts")
    return {"field": r["field"], "gaps": t.endswith("1"), "derive": spec.get("derive"),
            "charts": [str(c) for c in charts] if isinstance(charts, list) else None}


def charted(data_ids: Iterable[str], source: Any, tf: Any) -> Dict[str, Dict[str, Any]]:
    """``{id: read_of(id)}`` for the reads of ``data_ids`` the door's check is handed from the document on a chart of
    ``tf``. A daily chart: every one (`read_of`). A weekly or monthly chart (2026-12-22): the ones whose catalogue
    ``charts`` lists that chart, placed by its bars' last sessions (`column`). ⛔ Not when the program reads the gap of
    `bar.earnings()` there: the chart leaves it blank and names it, and the build is not to be sent back for it
    (`door_stopped_build.blank_reads`), so it is not run (as before). Any other chart: none (as before)."""
    code = tf if isinstance(tf, str) and tf in CHART_CODES else None
    if code is None:
        return {}
    reads = {d: r for d in data_ids if (r := read_of(d))}
    if code == "D":
        return reads
    from api.services import door_stopped_build
    if door_stopped_build.reads_earnings_gap(source):
        return {}
    return {d: r for d, r in reads.items() if isinstance(r["charts"], list) and code in r["charts"]}


def _sessions_in(first: date, last: date) -> Tuple[str, str]:
    """The first and the last session of the calendar run ``first..last`` by the exchange calendar; its first and last
    weekday when the calendar names no session in it (`pineFinancial.js::sessionsIn`)."""
    from api.services.rth_calendar import is_trading_day
    opened = closed = first_weekday = last_weekday = None
    d = first
    while d <= last:
        if d.weekday() < 5:
            first_weekday = first_weekday or d
            last_weekday = d
        if is_trading_day(d):
            opened = opened or d
            closed = d
        d += timedelta(days=1)
    return (opened or first_weekday).isoformat(), (closed or last_weekday).isoformat()


def bar_sessions(days: Sequence[str], code: str) -> List[Tuple[str, str]]:
    """For each bar's day, the session its period opens on and the one it closes on: the day itself on a daily chart,
    the first and last session of its Monday-to-Friday week or of its calendar month on a weekly or a monthly one,
    wherever in that period the bar is stamped (`pineFinancial.js::financialBarSessions`)."""
    if code == "D":
        return [(d, d) for d in days]
    out, seen = [], {}
    for iso in days:
        d = date.fromisoformat(iso)
        if code == "W":
            first = d - timedelta(days=d.weekday())
            last = first + timedelta(days=4)
        else:
            first = d.replace(day=1)
            last = (first + timedelta(days=32)).replace(day=1) - timedelta(days=1)
        if first not in seen:
            seen[first] = _sessions_in(first, last)
        out.append(seen[first])
    return out


def today_in_new_york() -> str:
    """Today's date in New York, the day the chart counts a bar still being made to (`pineFinancial.js`)."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    return datetime.now(ZoneInfo("America/New_York")).date().isoformat()


def _gap_points(points: Sequence[Mapping[str, Any]], bars: Sequence[Mapping[str, Any]], days: List[str]) -> List[dict]:
    """Each report's move: the percent from the last close before its date to the first open after it; None when those
    two bars are not in hand or a session between them is missing."""
    from api.services.rth_calendar import is_trading_day
    held = set(days)
    out = []
    for p in points:
        d, v = p.get("periodEnd"), None
        if isinstance(d, str) and len(d) == 10:
            after, before = bisect.bisect_right(days, d), bisect.bisect_left(days, d) - 1
            if before >= 0 and after < len(days) and after - before <= 2:
                x, whole = date.fromisoformat(days[before]) + timedelta(days=1), True
                for _ in range(_GAP_DAYS - 1):
                    iso = x.isoformat()
                    if iso >= days[after]:
                        break
                    if iso != d and is_trading_day(x) and iso not in held:
                        whole = False
                    x += timedelta(days=1)
                c, o = bars[before].get("c"), bars[after].get("o")
                if whole and _number(c) and c > 0 and _number(o):
                    v = (o / c - 1) * 100
        out.append({**p, "v": v})
    return out


def _number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def column(read: Mapping[str, Any], bars: Sequence[Mapping[str, Any]], doc: Any, symbol: str, tf: str = "D",
           today: Optional[str] = None) -> List[Optional[float]]:
    """One value or None per bar of a daily chart, or (``tf``) of a weekly or a monthly one. ``today``: New York's
    day, which a week or a month still being made is counted to (the clock's when not given)."""
    from api.services import ast_data_supply as ads
    code = tf if isinstance(tf, str) and tf in CHART_CODES else None
    if code is None:
        raise NotSupplied("a chart these figures are not placed on")
    # the chart's own order (`financialDecision`): a read the catalogue serves on other charts is settled first
    if isinstance(read.get("charts"), list) and code not in read["charts"]:
        return LeftBlank([None] * len(bars))
    if not isinstance(doc, Mapping) or doc.get("state") != "ready" or doc.get("familyState") == "refused":
        raise NotSupplied("the figures are not in hand")
    if str(doc.get("symbol") or symbol).strip().upper() != str(symbol).strip().upper():
        raise NotSupplied("another symbol's figures")
    field = (doc.get("fields") or {}).get(f"{read['field']}:D")
    held = isinstance(field, Mapping) and field.get("state") == "ok" and isinstance(field.get("points"), list)
    # the chart's own order (`financialDecision`): a fund with no filings still reads a figure it holds (options, yields);
    # a ready document that holds none, or a field the store says it has none of, is the chart's final "nothing drawn"
    if not held and (doc.get("familyState") == "none"
                     or (isinstance(field, Mapping) and field.get("state") in HELD_NONE_STATES)):
        # (2026-12-21, alerts-D005) "none" is the SYMBOL'S answer only where this server is seen to hold the figure at all
        if not symbols_own_none(field) and not held_for_some_symbol(f"{read['field']}:D", symbol):
            raise NotSupplied("this server holds the figure for no symbol, so its none is not this symbol's")
        return HeldNone([None] * len(bars))
    if not held:
        raise NotSupplied("the field is not held")
    days = ads.bar_days(bars)
    if not days:
        raise NotSupplied("a bar's date cannot be read")
    if read["derive"] == "gap":
        field = {**field, "points": _gap_points(field["points"], bars, days)}
    spans = bar_sessions(days, code)
    # a figure lands on the first bar whose LAST session is on or after the day it is known from
    placed = ads.place_financial(field, bars, read["gaps"], [last for _first, last in spans], spans[0][0])
    if "why" in placed:
        raise NotSupplied(placed["why"])
    by_t = {row["t"]: row["c"] for row in placed["series"]}
    out: List[Optional[float]] = []
    now = (today or today_in_new_york()) if code != "D" else ""
    for b, (first, last) in zip(bars, spans):
        v = by_t.get(b["t"])
        if not _number(v):
            out.append(None)
        elif read["derive"] == "daysSince":          # the point carries its report date's day number
            # counted to the bar's last session; a week or a month still being made, to today (`deriveDaysSince`)
            day = now if code != "D" and first <= now < last else last
            out.append(float(round((date.fromisoformat(day) - date(1970, 1, 1)).days - v)))
        else:
            out.append(float(v))
    return out


def supply(reads: Mapping[str, Mapping[str, Any]], bars: Sequence[Mapping[str, Any]], symbol: str,
           tf: str = "D") -> Dict[str, list]:
    """``{id: one value or None per bar}`` for ``reads`` (``{id: read_of(id)}``) on a chart of ``tf``, or ``NotSupplied``."""
    if not bars:
        return {did: [] for did in reads}
    from api.services import ast_data_supply as ads
    doc = ads.financial_document(symbol)
    return {did: column(read, bars, doc, symbol, tf) for did, read in reads.items()}
