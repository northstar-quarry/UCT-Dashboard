"""⭐⭐ LANE D2 (2026-12-01, the data-reach audit #3) -- UCT'S ECONOMIC SERIES, READ BY A FORMULA, POINT IN TIME.

Members see UCT's economic series under Add indicator > Economic (the registry, ``econ/registry/series.json``, served by
``/api/econ/*``). A formula reads one as ``sym('ECON:<SYMBOL>', close)``, answered by ``GET /api/econ/bars/ECON:<SYMBOL>``
(`api/routers/econ.py`): daily bars, one per session, each carrying the value UCT KNEW by that session.

⛔⛔ NEVER THE STOCK BARS ROUTE (`routers/bars.py::is_econ_symbol`, owner: "do not run stock-bars add-ons against econ
sources"): ``/api/bars/ECON:*`` stays a 404, and the formula's fetch is sent to the econ door instead
(``secondaryBars.js::secondaryBarsUrl``).

WHICH SERIES (``readable``): an ENABLED series (the ones a member sees) whose PIT class is PIT-safe (``model.PIT_SAFE``: V
captured as published, U an agency history declared unrevised). The registry's class of a series is its
``pit.backfill_class``: U for a series the agency never revises (the Treasury curve, the Fed's balance sheet, CPI NSA ...),
L for one whose history UCT backfilled from the LATEST revised values. ⛔ An L-class (or X) series is never a read: it is
refused BY NAME wherever it is asked (this module's ``refusal``, the door's ``check_data_reads``), naming the FRED copy
read from ALFRED's vintages when the registry names one (``catalog_row.fred_equivalent``).

PLACEMENT (the agencies' own rule, ``pine_financial_econ.econ_points``): every stored vintage of a PIT-safe class (an L or
X vintage of a U series is dropped too), on the first session whose close is at or after the instant the release became
public (``available_at``), never earlier; a later revision of an OLDER period is never the series' value on any day, and
a revision is never placed before its own release. A value is carried only until it falls late by its frequency
(``fred_series.daily_bars``, ``data_freshness.member_due``): a gap or a late value is a hole, never the older value.
"""
from __future__ import annotations

import re
import time
from datetime import datetime
from typing import Any, Dict, List, Optional

from api.services.econ import registry as R
from api.services.econ.model import PIT_SAFE

PREFIX = "ECON:"
#: The PIT classes a formula reads (``model.PIT_SAFE``: V and U).
READ_CLASSES = frozenset(c.value for c in PIT_SAFE)
#: Days a value stands with no newer one before it is late, by registry frequency (`data_freshness.member_due`'s cadence).
FREQ_DAYS = {"D": 1, "W": 8, "M": 38, "Q": 100, "A": 380}
#: The charts a read is served on, by registry frequency (a weekly series on daily and weekly charts ...).
CHARTS = {"D": ["D"], "W": ["D", "W"], "M": ["D", "W", "M"], "Q": ["D", "W", "M"], "A": ["D", "W", "M"]}
#: The release words the door's release-averaging rule reads (`definition_conversation._RELEASE_WORDS`): a weekly or a
#: monthly figure is released once and held on every bar between, so an average over bars counts one release many times.
RELEASE_WORDS = {"W": "each week's release, held until the next", "M": "each month's release, held until the next",
                 "Q": "each quarter's release, held until the next", "A": "each year's release, held until the next"}
_SYMBOL = re.compile(r"^[A-Z][A-Z0-9]{1,31}$")
_FRED_ID = re.compile(r"^[A-Z0-9]{2,40}$")

REFUSE_SHAPE = "{t} is not an economic series id (ECON:<SYMBOL>, as listed under Add indicator > Economic)"
REFUSE_UNKNOWN = "UCT has no economic series {t}"
REFUSE_HIDDEN = "{t} ({name}) is not one of the economic series UCT shows members (it is {status} in UCT's registry)"
REFUSE_CLASS = ("{t} ({name}) is held only as a backfill of the LATEST revised values (PIT class {klass}: its past values "
                "carry revisions published later), so a formula never reads it, and never a value it could not have "
                "known on that day")
REFUSE_CLASS_FRED = "; read FRED:{fred} instead, the same series from ALFRED's vintages, each value as it was published"


def _sym(ticker: Any) -> Optional[str]:
    t = str(ticker or "").strip().upper()
    if not t.startswith(PREFIX):
        return None
    s = t[len(PREFIX):]
    return s if _SYMBOL.match(s) else None


def is_ticker(ticker: Any) -> bool:
    """An ``ECON:`` identity (any case)? A SHAPE test, like ``routers/bars.py::is_econ_symbol``."""
    return isinstance(ticker, str) and ticker.strip().upper().startswith(PREFIX)


def series_class(entry: Dict[str, Any]) -> str:
    """The registry's PIT class of a series (``pit.backfill_class``); an entry that names none is X (unknown)."""
    return str(((entry or {}).get("pit") or {}).get("backfill_class") or "X")


def readable(entry: Optional[Dict[str, Any]]) -> bool:
    """Is this registry entry a formula read: shown to members (enabled) AND of a PIT-safe class (V or U)?"""
    return bool(entry) and entry.get("status") == "enabled" and series_class(entry) in READ_CLASSES


def formula_series() -> List[Dict[str, Any]]:
    """Every registry entry a formula reads, by symbol."""
    return sorted((e for e in R.all() if readable(e)), key=lambda e: e["symbol"])


def fred_equivalent(entry: Dict[str, Any]) -> Optional[str]:
    """The FRED id the registry names for this series (``catalog_row.fred_equivalent``), only when it is one clean id."""
    fe = str(((entry or {}).get("catalog_row") or {}).get("fred_equivalent") or "").strip()
    return fe if _FRED_ID.match(fe) else None


def refusal(ticker: Any) -> Optional[str]:
    """Why ``ticker`` (an ``ECON:`` id) is NOT a formula read, as a clause the member reads; None when it is one, or when
    the ticker is not an ``ECON:`` id at all (another door decides)."""
    if not is_ticker(ticker):
        return None
    t = str(ticker).strip().upper()
    sym = _sym(t)
    if sym is None:
        return REFUSE_SHAPE.format(t=t)
    e = R.get(sym)
    if e is None:
        return REFUSE_UNKNOWN.format(t=t)
    name = e.get("short_name") or e.get("name") or sym
    if e.get("status") != "enabled":
        return REFUSE_HIDDEN.format(t=t, name=name, status=e.get("status") or "not enabled")
    klass = series_class(e)
    if klass not in READ_CLASSES:
        fred = fred_equivalent(e)
        return REFUSE_CLASS.format(t=t, name=name, klass=klass) + (REFUSE_CLASS_FRED.format(fred=fred) if fred else "")
    return None


def words(entry: Dict[str, Any]) -> str:
    """The member's words for a read: its name, units and source, and how each value is placed."""
    freq = str(entry.get("frequency") or "D").upper()
    units = ((entry.get("units") or {}).get("raw")) or ""
    agency = ((entry.get("source") or {}).get("agency")) or "its agency"
    also = [s for s in (entry.get("synonyms") or []) if isinstance(s, str)][:4]
    head = entry.get("name") or entry.get("short_name") or entry["symbol"]
    if units:
        head += f", {units}"
    how = RELEASE_WORDS.get(freq, "each business day's value")
    return (f"{head} ({how}; UCT's economic series as members see it under Economic, from {agency}"
            + (f"; also called {', '.join(also)}" if also else "")
            + ": each value from the session after it became public, never a later revision on an earlier date)")


def reads() -> List[Dict[str, Any]]:
    """The formula vocabulary's ``ECON:`` reads (`formula_data_reads_uct._econ_reads`)."""
    out = []
    for e in formula_series():
        freq = str(e.get("frequency") or "D").upper()
        out.append({"ticker": f"{PREFIX}{e['symbol']}", "family": "econ", "field": f"{PREFIX}{e['symbol']}",
                    "period": None, "venue": "bars", "words": words(e), "charts": CHARTS.get(freq, ["D", "W", "M"])})
    return out


def fred_reads(held: Any = ()) -> List[Dict[str, Any]]:
    """⭐⭐ The FRED copy (``FRED:<ID>``, ALFRED's vintages, `fred_series.build_bars`) of every series a member sees under
    Economic that is NOT a read here (PIT class L), when the registry names one clean id (``fred_equivalent``): the same
    figure as each release published it, so the member's series is readable point in time after all. ``held``: FRED ids
    already in the vocabulary (UCT's own list, `econ/fred.SERIES`), which are not written twice. The series is fetched on
    first read (`fred_series.ask`) and its first read says so by name."""
    out, seen = [], set(str(h).upper() for h in held)
    for e in sorted(R.enabled(), key=lambda x: x["symbol"]):
        fred = fred_equivalent(e)
        if readable(e) or not fred or fred in seen:
            continue
        seen.add(fred)
        freq = str(e.get("frequency") or "M").upper()
        units = ((e.get("units") or {}).get("raw")) or ""
        name = e.get("name") or e.get("short_name") or e["symbol"]
        how = RELEASE_WORDS.get(freq, "each business day's value")
        out.append({"ticker": f"FRED:{fred}", "family": "econ_fred", "field": f"FRED:{fred}", "period": None,
                    "venue": "bars",
                    "words": (f"{name}{', ' + units if units else ''} ({how}; the economic series members see under "
                              f"Economic as {e['symbol']}, read from FRED series {fred} in the St. Louis Fed's ALFRED "
                              "vintages: each value from the session after the day it was published, never a later "
                              "revision on an earlier date)"),
                    "charts": CHARTS.get(freq, ["D", "W", "M"])})
    return out


# ── the bars ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def vintage_rows(sym: str) -> Optional[list]:
    """Every stored vintage of the series (``serving.vintage_rows``, the member door's own read), or None."""
    from api.services.econ import serving
    return serving.vintage_rows(sym)


def points(sym: str, rows: Optional[list]) -> list:
    """``[(knownFrom, value)]``: each PIT-safe vintage of the newest period known by then, on the session it became
    public (`pine_financial_econ.econ_points`, the agencies' own rule, the same the FRED reads use)."""
    from api.services.pine_financial_econ import econ_points
    return [(p["knownFrom"], p["v"]) for p in econ_points(sym, rows)]


def _today_et(now: Optional[float]):
    from api.services.econ.timeutil import ET
    return datetime.fromtimestamp(time.time() if now is None else now, ET).date()


def history_words(t: str, begins: Optional[str]) -> str:
    return (f"{t} is read from UCT's stored releases: each value from the session after it became public, never a later "
            f"revision on an earlier date; its history begins {begins}")


def build_bars(ticker: str, tf: str = "D", bars: int = 5000, now: Optional[float] = None,
               rows: Optional[list] = None) -> dict:
    """``{ticker, tf, bars, pit, freshness?, history?, note?}`` for ``/api/econ/bars/ECON:<SYMBOL>`` (the shape of
    ``/api/bars``, so the chart's secondary series reads it as any other). ``rows``: the stored vintages (read when not
    given). A refusal is a ``note`` with no bars, never an empty 200 that reads as a flat line."""
    t = (ticker or "").strip().upper()
    tfu = (tf or "D").strip().upper()
    out: dict = {"ticker": t, "tf": tfu, "bars": [], "pit": True}
    why = refusal(t) if is_ticker(t) else REFUSE_SHAPE.format(t=t)
    if why:
        out["note"] = f"Not served: {why}."
        return out
    sym = _sym(t)
    e = R.get(sym)
    if tfu not in ("D", "1D", "W", "1W", "M", "1M"):
        out["note"] = f"{t} is a daily or slower series; it is read on daily, weekly and monthly charts."
        return out
    rows = vintage_rows(sym) if rows is None else rows
    if not rows:
        out["note"] = f"UCT has published no release of {t} yet."
        return out
    pts = points(sym, rows)
    first = next((p for p in pts if p[1] is not None), None)
    if first is None:
        out["note"] = f"UCT holds no value of {t} it can place point in time yet."
        return out
    pts = pts[pts.index(first):]
    freq = str(e.get("frequency") or "D").upper()
    period_days = FREQ_DAYS.get(freq, 1)
    from api.services import fred_series
    daily = fred_series.daily_bars(pts, period_days, _today_et(now))
    from api.services.market_indicators.series import resample
    res = resample(daily, tfu[-1])
    if bars and len(res) > int(bars):
        res = res[-int(bars):]
    out["bars"] = res
    from api.services import data_freshness as df
    last = pts[-1][0]
    due = df.member_due(last, period_days)
    if due:
        out["freshness"] = {"rule": "econ", "lastUpdated": last, "historyBegins": first[0], **due,
                            "historyBasis": "published", "historyFrom": history_words(t, first[0])}
    out["history"] = history_words(t, first[0])
    out["title"] = e.get("name")
    return out
