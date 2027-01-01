"""⭐⭐ E106 Part I2 (2026-11-30) -- UCT-SIDE CONNECTORS: the macro series UCT already pulls, readable by a formula through
the financial door's dated points (`pine_financial.build_fields`, dispatched by `pine_financial_uct.field`), each placed
POINT IN TIME exactly as Units 3-7 place theirs: a point is ``{publicAt, knownFrom, v, periodEnd, method, staleFrom}``,
``knownFrom`` is the first session whose close is at or after the instant the value became public
(`pine_financial.known_from`), ``v: None`` is a GAP (never the older value carried), and a field's history begins at
its first value, said by name in its disclosure.

TWO STORES, BOTH ALREADY HELD BY THE SERVER (nothing here calls an agency):

  * ``treasury_par_yields`` -- the US Treasury's Daily Treasury Par Yield Curve Rates as the Terminal's rates panel holds
    them (`treasury_yields.held_rows`, read only: it never starts a build). The Treasury works a business day's curve
    out from quotations taken about 3:30 PM and posts it that evening, so a day's yield is known from the NEXT session,
    never its own date. The Treasury does not revise these yields, so the held history is what was published; it
    begins with the first day UCT holds (about five years before the panel first read the curve). The 10-year less
    2-year spread is the two yields of the SAME day; a day with either leg absent is a gap.
  * ``econ_release`` -- UCT's economic data service (`api/services/econ`, primary agencies only: BLS, DOL, the New York
    Fed), read from its stored VINTAGES (`econ.serving.vintage_rows`). Every vintage carries the instant it became
    knowable (``available_at``) and how UCT knows it (``pit``):
        V  captured live as published, or from an authoritative vintage archive with its release time;
        U  an agency history declared unrevised, placed by a conservative documented release rule;
        L  a backfill of the LATEST revised value (later revisions baked in): ⛔ ITS VALUE IS NEVER READ HERE;
        X  provenance unknown: ⛔ ITS VALUE IS NEVER READ.
    A GAP (a period the agency never published: Oct-2025 CPI, cancelled in the 2025 funding lapse, and so every
    year-over-year that needs it) is read whatever its class: it has no value to have been revised, so the field
    withholds that release by name instead of carrying the month before.
    A value is placed on its RELEASE (``available_at``), never its observation period. A series UCT holds only as a
    latest-revised backfill therefore begins with the first release UCT captured live, and says so by name. A later
    revision of an OLDER period is never the series' value on that day (the newer period already out stands); a
    revision of the newest period, or a release that revises the prior week and adds a new one, reads the newest.

⚰️ (until 2026-11-30) "FRED / ALFRED are never a source (their terms prohibit storing or caching their content:
`fred_economic.py`, `econ/licensing.py`); the high-yield credit spread (ICE BofA) has no licence; both are refused by
name in the catalogue (`fieldsRefused`), with what would unblock them." ⭐ Since the owner ruling of 2026-11-30
(OR-2026-11-30-ALL-DATA) a FRED series is read BY ID on the bars path (`FRED:<ID>`, `api/services/fred_series.py`,
placed by this module's own `econ_points` rule), the high-yield spread as `FRED:BAMLH0A0HYM2`; neither is a field here.

FRESHNESS: a point goes stale by its cadence (`data_freshness.due_of`): the daily rule for the yields and fed funds,
``release-weekly`` for claims, ``release-monthly`` for CPI and unemployment. Past ``staleFrom`` the chart withholds the
bar by name, never the old value carried.

LICENCE: every field names its vendor and data class (`pineDataCatalog.json`, ``licence``) and is served only when the
licensing table clears it for member display (`pine_financial_uct.field_licence_refusal`).
"""
from __future__ import annotations

import logging
from typing import Optional

log = logging.getLogger("pine_financial")

ECON_STORES = ("treasury_par_yields", "econ_release")

#: The Treasury families: series -> the held curve's maturities (one: the yield; two: the first less the second).
TREASURY = {"us10y": ("10y",), "us2y": ("2y",), "us10y2y": ("10y", "2y")}

#: The release families: series -> (the econ registry symbol, its freshness rule, the member's words for it).
ECON = {
    "fed_funds": ("USEFFR", "daily", "effective federal funds rate"),
    "cpi_yoy": ("USCPIYOY", "release-monthly", "CPI year-over-year"),
    "unemployment_rate": ("USUNRATE", "release-monthly", "unemployment rate"),
    "initial_claims": ("USICSA", "release-weekly", "initial jobless claims"),
}

#: ⭐⭐ (2026-12-31) THE RELEASES FROM BEFORE UCT CAPTURED ITS OWN: series -> the FRED id of the SAME figure, whose record of each
#: release as first published (ALFRED vintages, class ``V``; `fred_series.read_doc`) UCT already holds from 2006. The jobless rate
#: began on 2026-10-02 with three months in it, so a Sahm rule (15 months) had a year to wait while the figures were here.
#: The same record stands in for a release UCT did not capture, or captured late (the Labor Department's page stopped answering
#: UCT's server in December, and claims stood still for three weeks). ⛔ Never over a release UCT held by then, and never the
#: latest-revised backfill.
FRED_BEFORE = {"unemployment_rate": "UNRATE", "initial_claims": "ICSA", "fed_funds": "DFF"}

#: The vintages a formula may read: captured as published, or an unrevised agency history (`econ.model.PIT_SAFE`).
PIT_SAFE = ("V", "U")


def _uct():
    from api.services import pine_financial_uct
    return pine_financial_uct


def _stale(rule: str, kf: str) -> Optional[str]:
    from api.services import data_freshness as df
    due = df.due_of(rule, kf)
    return due["lateFrom"] if due else None


def _point(public_at: float, kf: str, v: Optional[float], period_end: str, rule: str) -> dict:
    return {"publicAt": int(public_at), "knownFrom": kf, "v": v, "periodEnd": period_end,
            "method": "gap" if v is None else "direct", "staleFrom": None if v is None else _stale(rule, kf)}


def treasury_points(series: str, rows: Optional[dict]) -> list[dict]:
    """``{day: {maturity: percent | None}}`` (`treasury_yields.held_rows`): one point per held day, known from the
    session after it (``_after_day``: the curve is posted that evening)."""
    u, pf = _uct(), _uct()._pf()
    keys = TREASURY.get(series)
    if not keys or not isinstance(rows, dict):
        return []
    out = []
    for day in sorted(rows):
        d = u._day(day)
        ys = rows[day]
        if d is None or not isinstance(ys, dict):
            continue
        legs = [u._num(ys.get(k)) for k in keys]
        if any(x is None for x in legs):
            v = None
        else:
            v = legs[0] if len(legs) == 1 else round(legs[0] - legs[1], 4)
        t = u._after_day(d)
        kf = pf.known_from(t)
        if kf is not None:
            out.append(_point(t, kf, v, d.isoformat(), "daily"))
    return out


def econ_points(series: str, rows: Optional[list]) -> list[dict]:
    """The stored vintages ``[[ps, pe, t, v, pit, release_id], ...]``: every PIT-safe vintage of the newest period known
    by then, on the session its release became known (``available_at``)."""
    u, pf = _uct(), _uct()._pf()
    rule = (ECON.get(series) or (None, "daily"))[1]
    # ⭐ (2026-11-30) ONE vintage per (period, instant): the highest release at the same ``available_at`` is the
    # one in force (the store's own order, `econ.store.latest_rows`). A class correction is appended that way
    # (`econ.ingest.reclassify_backfill`): same value, same instant, a corrected ``pit``; it decides, never the row
    # it corrects -- otherwise an L row re-classed U would still be dropped, or a U row re-classed L still read.
    at: dict = {}
    for r in rows or []:
        if not isinstance(r, (list, tuple)) or len(r) < 6:
            continue
        t, ps, pe = u._num(r[2]), u._day(r[0]), u._day(r[1])
        if t is None or ps is None or pe is None:
            continue
        rid = u._num(r[5]) or 0.0
        k = (t, ps)
        if k not in at or rid > at[k][2]:
            at[k] = (t, ps, rid, pe, u._num(r[3]), r[4])
    keep = []
    for t, ps, rid, pe, v, pit in at.values():
        # ⭐ a GAP is read whatever its class: a period the agency never published (Oct-2025 CPI, the 2025 lapse)
        # carries no value a later revision could have baked in, and its instant is placed on the late side, so
        # the field withholds that release BY NAME (``method: gap``) instead of silently carrying the month
        # before until it goes stale. A VALUE is read only from a PIT-safe vintage.
        if v is not None and pit not in PIT_SAFE:
            continue
        keep.append((t, ps, rid, pe, v))
    keep.sort(key=lambda x: (x[0], x[1], x[2]))
    newest = None
    out = []
    for t, ps, _rid, pe, v in keep:
        if newest is not None and ps < newest:
            continue                     # ⛔ a revision of an older period is not the series' value on that day
        newest = ps
        kf = pf.known_from(t)
        if kf is not None:
            out.append(_point(t, kf, v, pe.isoformat(), rule))
    return out


def why(store: str, series: str) -> str:
    if store == "treasury_par_yields":
        return ("UCT holds no Treasury daily yield curve yet (the rates panel reads it the first time it is opened, then "
                "each weekday evening)")
    name = (ECON.get(series) or (None, None, "this series"))[2]
    return (f"UCT holds no {name} release it captured as published yet (values backfilled from the latest revised "
            f"history are never read; the record begins with the first release UCT captured live)")


def field(block: dict, spec: dict, econ: Optional[dict]) -> dict:
    """One Part I2 field's block (licence already cleared by `pine_financial_uct.field`)."""
    econ = econ if isinstance(econ, dict) else {}
    s, kind = block["series"], spec.get("store")
    if kind == "treasury_par_yields":
        pts = treasury_points(s, econ.get("treasury"))
    else:
        pts = econ_points(s, econ.get(s))
    return _uct().finish(block, pts, why(kind, s))


# ── the readers (the background pool only; each one never builds what it reads) ────────────────────────────────────
def read_treasury() -> Optional[dict]:
    from api.services import treasury_yields
    rows = treasury_yields.held_rows()
    return rows or None


def read_release(symbol: str) -> Optional[list]:
    from api.services.econ import serving
    return serving.vintage_rows(symbol)


def with_earlier_releases(own: Optional[list], earlier: Optional[list]) -> Optional[list]:
    """UCT's own vintages with the releases FRED's record holds that UCT had not captured by then: the ones from before its
    first, and any it missed. The newest period of each instant (one instant can carry a whole history), on weekdays (FRED
    repeats a daily rate over the weekend)."""
    u = _uct()
    read = [r for r in own or [] if isinstance(r, (list, tuple)) and len(r) >= 6 and r[4] in PIT_SAFE and r[3] is not None]
    held: dict = {}                                  # period -> when UCT first held it
    for r in read:
        if u._num(r[2]) is not None:
            held[str(r[0])[:10]] = min(u._num(r[2]), held.get(str(r[0])[:10], float("inf")))
    newest: dict = {}
    for r in earlier or []:
        if not isinstance(r, (list, tuple)) or len(r) < 6 or r[4] not in PIT_SAFE:
            continue
        t, ps = u._num(r[2]), str(r[0])[:10]
        if t is None or (r[0] == r[1] and u._day(r[0]).weekday() > 4):
            continue
        if t not in newest or (ps, u._num(r[5]) or 0.0) > (str(newest[t][0])[:10], u._num(newest[t][5]) or 0.0):
            newest[t] = r
    missed = [r for t, r in newest.items() if t < held.get(str(r[0])[:10], float("inf"))]
    return [*missed, *(own or [])] or own


def read_series(series: str, symbol: str) -> Optional[list]:
    """`read_release`, with the releases UCT did not capture (`FRED_BEFORE`). A record UCT does not hold is asked for and costs
    nothing now."""
    own = read_release(symbol)
    fred = FRED_BEFORE.get(series)
    if not fred:
        return own
    try:
        from api.services import fred_series
        if fred_series.licence_refusal(fred) is not None:
            return own
        doc = fred_series.read_doc(fred)
        if doc is None:
            fred_series.ask(fred)
            return own
        return with_earlier_releases(own, doc.get("rows"))
    except Exception:  # noqa: BLE001 -- UCT's own releases stand
        log.exception("pine_financial econ earlier %s read failed", fred)
        return own


def read_all() -> dict:
    """``{"treasury": rows, <series>: vintages, ...}``, each read on its own: one that fails is None (its fields say so
    by name) and never takes another down."""
    out: dict = {}
    jobs = [("treasury", read_treasury)] + [(s, (lambda s=s, sym=sym: read_series(s, sym))) for s, (sym, _r, _w) in ECON.items()]
    for key, fn in jobs:
        try:
            out[key] = fn()
        except Exception:  # noqa: BLE001 -- the field says so by name
            log.exception("pine_financial econ %s read failed", key)
            out[key] = None
    return out
