"""THE FIGURES ONLY THE CHART READS, FOR THE DOOR'S OWN CHECK OF A SCRIPT.

The chart places a company's earnings reads (``EV-FRD-D0`` days since a report, ``EV-FRG-D0`` the gap after it,
``EV-FNE-D0`` days to the next one ...), its analyst, news, dark pool and options level reads from ONE financial document
the server sends it. The alert lane did not read those fields until 2026-12-27, so a script that declares one was never
run on the member's own bars before it was shown (22 of 29 skipped checks in the rig logs of 2026-12-12 were earnings
reads). This module answers them from the same document, placed by the same rules, for that check only. The alert lane
reads them now (``ast_data_supply.financial_series``); this check keeps its own answer for them
(``ast_data_supply.DOOR_CHECK_LANE_STORES`` names the stores it reads through that lane), because what it does with a
figure the document says it has none of (``HeldNone``) is this check's own rule, and a held copy is all it ever waits for.

Read-only and without a wait: the held copy or nothing. A read it cannot answer raises ``NotSupplied`` and the check is
skipped by name, as before. The rules are ports of ``pineFinancial.js`` (``deriveReportField``, ``deriveDaysSince``);
``tests/test_door_chart_reads.py`` runs both on the same bars.
"""
from __future__ import annotations

import bisect
import math
import re
from datetime import date, timedelta
from typing import Any, Dict, List, Mapping, Optional, Sequence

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


class HeldNone(list):
    """⭐⭐ (2026-12-21, rig set d impossible_refuse-D002: GEX levels on META, "the chart shows a 'not drawn' note" under a
    reply that said three bars are drawn) A column of None the DOCUMENT ITSELF answers: it is ready, for this symbol, and
    holds no such figure, so the member's chart draws nothing from this read either (`otherSymbols.js::financialDecision`).
    Before, this was `NotSupplied`, the check was skipped (`supply-missing`) and nothing was said, so an empty build shipped
    as drawing. A run over it is a real run: its silence is the build's (`door_self_verify.watched` does not count it as
    a read this check failed to hold)."""


class MadeUp(list):
    """⭐⭐ (2026-12-31, twelve plain asks on the local door: every build that read a list closed with "I couldn't test this one")
    The one number of a list as it stands now (headlines, prints, trades ...), read off a MADE list (`made_up`): the run is
    real, on the member's own bars, and the entries are not. `door_self_verify.watched` counts the read as not held, and
    `door_selfcheck_samples` throws away every number of the run, so none is said as the member's."""


def made_up(did: str, bars: Sequence[Mapping[str, Any]]) -> Dict[str, Any]:
    """What ``bar.headlines()`` and the rest read, for the check of a build: made entries around the newest of these bars'
    day and price. ⛔ Never the real list: a source's words (a headline, a call) do not reach a model."""
    from api.services import ast_data_supply as ads
    from api.services import chart_lists, chart_pictures
    from api.services import script_server_lane as ssl
    group, _field = chart_pictures.READS[did]
    days, close = ads.bar_days(bars[-1:]), bars[-1].get("c")
    if not days:
        raise NotSupplied("a bar's date cannot be read")
    picture = chart_pictures.probe(group, date.fromisoformat(days[0]))
    if _number(close) and close > 0:
        picture = chart_lists.at_price(group, picture, float(close))
    return {did: MadeUp([None] * (len(bars) - 1) + [1.0]), ssl.now_key(did): picture}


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


def read_of(ticker: Any) -> Optional[Dict[str, Any]]:
    """``{field, gaps, derive}`` of a document read on the chart's OWN symbol that the alert lane does not answer, else
    None (another symbol's, a report back, and every other family stay that lane's to answer or refuse)."""
    from api.services import ast_data_supply as ads
    from api.services import pine_data_catalog as cat
    t = str(ticker or "").strip().upper()
    r = ads.read_of(t)
    if not r or r.get("family") != "financial" or not (t.endswith("-D0") or t.endswith("-D1")):
        return None
    if ads.door_check_reads_through_lane(t):
        return None
    spec = (cat.families(None)["financial"].get("fields") or {}).get(r.get("field"))
    if not isinstance(spec, Mapping):
        return None
    return {"field": r["field"], "gaps": t.endswith("1"), "derive": spec.get("derive")}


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


def column(read: Mapping[str, Any], bars: Sequence[Mapping[str, Any]], doc: Any, symbol: str) -> List[Optional[float]]:
    """One value or None per bar of a DAILY chart."""
    from api.services import ast_data_supply as ads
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
    placed = ads.place_financial(field, bars, read["gaps"], days)
    if "why" in placed:
        raise NotSupplied(placed["why"])
    by_t = {row["t"]: row["c"] for row in placed["series"]}
    out: List[Optional[float]] = []
    for b, day in zip(bars, days):
        v = by_t.get(b["t"])
        if not _number(v):
            out.append(None)
        elif read["derive"] == "daysSince":          # the point carries its report date's day number
            out.append(float(round((date.fromisoformat(day) - date(1970, 1, 1)).days - v)))
        else:
            out.append(float(v))
    return out


#: the every-report read, and the key its reports' own sessions are handed under below a day (``scriptColumns.js::REPORTS_KEY``)
EVERY_REPORT_READ = "EV-FRD-D0"
REPORTS_KEY = EVERY_REPORT_READ + "|reports"
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


def report_sessions(doc: Any) -> Dict[str, List[str]]:
    """⭐⭐ (2026-12-31) ``{known, on}``: the session each held report became known in and the report's own date, oldest first
    (``scriptColumns.js::reportSessions``, the twin). ``bar.earnings()`` places a report by these on a chart below a day."""
    field = ((doc.get("fields") if isinstance(doc, Mapping) else None) or {}).get("UCT_EARNINGS_DAYS_SINCE:D") or {}
    points = field.get("points") if field.get("state") == "ok" else None
    held = sorted((p for p in points or [] if isinstance(p, Mapping) and _DATE.fullmatch(str(p.get("knownFrom")))
                   and _DATE.fullmatch(str(p.get("periodEnd")))), key=lambda p: p["knownFrom"])
    return {"known": [p["knownFrom"] for p in held], "on": [p["periodEnd"] for p in held]}


def supply(reads: Mapping[str, Mapping[str, Any]], bars: Sequence[Mapping[str, Any]], symbol: str) -> Dict[str, list]:
    """``{id: one value or None per bar}`` for ``reads`` (``{id: read_of(id)}``), or ``NotSupplied``."""
    if not bars:
        return {did: [] for did in reads}
    from api.services import ast_data_supply as ads
    from api.services import chart_pictures
    out: Dict[str, Any] = {}
    for did in [d for d in reads if d in chart_pictures.READS]:
        out.update(made_up(did, bars))
    held = {did: read for did, read in reads.items() if did not in chart_pictures.READS}
    if held:
        doc = ads.financial_document(symbol)
        out.update({did: column(read, bars, doc, symbol) for did, read in held.items()})
    return out
