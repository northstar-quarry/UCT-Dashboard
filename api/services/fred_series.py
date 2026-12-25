"""⭐⭐ (2026-11-30) A FRED SERIES BY ID, POINT IN TIME, ON THE WEB TIER: ``/api/bars/FRED:<ID>``.

A member's formula reads a FRED series as it reads any UCT data series: ``sym('FRED:BAMLH0A0HYM2', close)`` (the
formula data vocabulary lists UCT's own FRED list, ``econ/fred.SERIES``; ``formula_data_reads_uct.py`` writes it). The
answer is daily bars, one per session, each carrying the value UCT KNEW by that session:

  * the econ service (`api/services/econ/fred.py`, on ``econ-ingest``) stores every ALFRED vintage, placed at the end of
    the day ALFRED shows it became public, and publishes them (``econ/v1/fred/vintages/<ID>.json.gz``);
  * this module reads that artifact (never FRED: the web tier holds no FRED key and opens no FRED connection), places
    each vintage on the first session whose close follows it (`pine_financial.known_from`) by the same rule as the
    agencies' releases (`pine_financial_econ.econ_points`: a revision of an OLDER period is never the series' value on
    any day, the newest period known by then is), and carries a value only until it falls late (its frequency's
    cadence, `data_freshness.member_due`): a gap or a late value is a hole, never the older value carried;
  * a series ALFRED holds no vintages for begins the day UCT first recorded it, and its ``freshness.historyFrom`` says so.

REFUSED BY NAME (an empty series with a ``note``, never a 200 that reads as a flat line): an id not FRED's shape; a
licence the table does not clear (``provider_licensing_class``: ``("fred", "economic")``, and for an ICE BofA index
``("ice_bofa", "indices")``) or no owner ruling (`econ.licensing.fred_permitted`); "FRED key not configured" (the econ
service's status says no key); "FRED holds no series <ID>"; and a series UCT does not hold yet, which is asked for
(``econ/fred.record_demand``: one marker per id, at most ``DEMAND_PER_DAY`` new ids a day from this process).
"""
from __future__ import annotations

import logging
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional

from api.services.econ import fred as F
from api.services.econ import licensing as L

log = logging.getLogger(__name__)

PREFIX = F.NAMESPACE + ":"
#: New ids this process asks the econ service for in one day (UCT's own list is fetched whatever is asked).
DEMAND_PER_DAY = 100
_DEMAND_EVERY_S = 6 * 3600
_demand_lock = threading.Lock()
_demand: dict = {"day": None, "n": 0, "at": {}}


def is_fred_ticker(ticker) -> bool:
    """Is this a FRED identity (``FRED:<anything>``)? A SHAPE test on purpose: the whole ``FRED:`` namespace is FRED's,
    so ``FRED:not-an-id`` is refused by name here, never sent to the stock bars path."""
    return isinstance(ticker, str) and ticker.strip().upper().startswith(PREFIX)


def licence_refusal(series_id: str) -> Optional[str]:
    """None when the licensing table AND the owner ruling clear this series for member display, else the sentence."""
    from api.services import pine_data_catalog as cat
    from api.services.provider_licensing_class import licensing_class_for
    ok, why = L.fred_permitted(series_id)
    if not ok:
        return why
    pairs = [("fred", "economic")] + ([("ice_bofa", "indices")] if L.is_ice_bofa(series_id) else [])
    for vendor, dc in pairs:
        klass = licensing_class_for(vendor, dc)
        if klass not in cat.servable_classes():
            return (f"FRED:{series_id} is not cleared for display on a member's chart (licensing class {klass}, "
                    f"{vendor} {dc}), so UCT does not serve it")
    return None


def _artifact(key: str):
    from api.services.econ import serving
    return serving._artifact(key)


def read_doc(series_id: str) -> Optional[dict]:
    """The econ service's artifact for this series, or None (cached like every econ read, `serving.TTL`)."""
    from api.services.econ import serving
    if serving.mode() == "db":
        try:
            s = serving._open_db()
        except Exception:  # noqa: BLE001 -- no database = nothing published
            return None
        try:
            doc = F.build_doc(s, series_id, {"basis": "vintage"})
        finally:
            s.close()
        return doc if doc["rows"] else None
    doc = _artifact(F.vintages_key(series_id))
    if not isinstance(doc, dict) or doc.get("id") != series_id or not isinstance(doc.get("rows"), list):
        return None
    return doc


def read_status() -> Optional[dict]:
    doc = _artifact(F.status_key())
    return doc if isinstance(doc, dict) else None


def ask(series_id: str, now: Optional[float] = None) -> bool:
    """Ask the econ service for a series UCT does not hold (bounded: once per id per ``_DEMAND_EVERY_S``, at most
    ``DEMAND_PER_DAY`` ids a day). Never raises."""
    now = time.time() if now is None else float(now)
    day = datetime.fromtimestamp(now).date().isoformat()
    with _demand_lock:
        if _demand["day"] != day:
            _demand.update({"day": day, "n": 0, "at": {}})
        last = _demand["at"].get(series_id)
        if last is not None and now - last < _DEMAND_EVERY_S:
            return True                                   # asked already (written: a lost ask is forgotten below)
        if last is None and _demand["n"] >= DEMAND_PER_DAY:
            return False
        if last is None:
            _demand["n"] += 1
        _demand["at"][series_id] = now
    try:
        # ⭐ (2026-12-24) a tier that READS the econ artifacts from the bucket leaves its ask in the same bucket. It went by
        # ECON_PUBLISH_R2, the econ service's own publishing switch, which web never has: every ask reached no store
        from api.services.econ import serving
        ok = bool(F.record_demand(series_id, now, r2=True if serving.mode() == "r2" else None))
    except Exception:  # noqa: BLE001 -- a lost ask is asked again later
        log.exception("fred_series: demand for %s not written", series_id)
        ok = False
    if not ok:
        # ⭐⭐ (2026-12-04, capability matrix value oracle) an ask that reached nowhere (no artifact directory, no bucket:
        # the web tier's usual case) is forgotten, so the next read asks again, and the member is never told it was asked
        log.warning("fred_series: the ask for %s reached no store the econ service reads", series_id)
        with _demand_lock:
            _demand["at"].pop(series_id, None)
    return ok


def points(rows: list) -> list[tuple[str, Optional[float]]]:
    """``[(knownFrom, value)]``: each PIT-safe vintage of the newest period known by then, on the session its vintage
    became known (`pine_financial_econ.econ_points`, the agencies' own rule)."""
    from api.services.pine_financial_econ import econ_points
    return [(p["knownFrom"], p["v"]) for p in econ_points("fred", rows)]


def daily_bars(pts: list[tuple[str, Optional[float]]], period_days: int, through: date) -> list[dict]:
    """One bar per session from the first value's session to ``through``: the value in force, carried only until it is
    late (``data_freshness.member_due``); a gap (``None``) or a late value is no bar."""
    from api.services import data_freshness as df
    if not pts:
        return []
    obs = sorted(pts, key=lambda p: p[0])
    out: list[dict] = []
    i, late_of = -1, {}
    prev = None
    d = date.fromisoformat(obs[0][0])
    # ⭐⭐ (2026-12-04, capability matrix value oracle) bounded by `through` alone: a fixed 40-year cap ended every history
    # older than 1986 forty years after it began (ECON:USPRIME's daily bars stopped on 1995-09-07, every Treasury yield's
    # in 2017 or 2021), and the newest-N window then served those old years as the latest
    while d <= through:
        if df.is_session(d):
            while i + 1 < len(obs) and obs[i + 1][0] <= d.isoformat():
                i += 1
            day, v = obs[i]
            if i not in late_of:
                due = df.member_due(day, period_days)
                late_of[i] = due["lateFrom"] if due else day
            if v is None or d.isoformat() >= late_of[i]:
                prev = None
            else:
                o = prev if prev is not None else v
                out.append({"t": d.isoformat(), "o": o, "h": max(o, v), "l": min(o, v), "c": v, "v": 0})
                prev = v
        d += timedelta(days=1)
    return out


def history_words(series_id: str, meta: dict, begins: Optional[str]) -> str:
    if (meta or {}).get("basis") == "recorded":
        return (f"FRED:{series_id} has no vintage history at ALFRED, so each value is drawn from the day UCT first "
                f"recorded it; its history begins {meta.get('recordedFrom') or begins}")
    return (f"FRED:{series_id} is read from ALFRED's vintages: each value from the session after the day it was "
            f"published, never a later revision on an earlier date; its history begins {begins}")


def _today_et(now: Optional[float]) -> date:
    from api.services.econ.timeutil import ET
    return datetime.fromtimestamp(time.time() if now is None else now, ET).date()


def build_bars(ticker: str, tf: str = "D", bars: int = 5000, now: Optional[float] = None) -> dict:
    """``{ticker, tf, bars, pit, freshness?, history?, notice?, note?}`` for ``/api/bars/FRED:<ID>``."""
    t = (ticker or "").strip().upper()
    tfu = (tf or "D").strip().upper()
    out: dict = {"ticker": t, "tf": tfu, "bars": [], "pit": True}
    sid = F.clean_id(t)
    if not sid or not t.startswith(PREFIX):
        out["note"] = "Not served: " + F.REFUSE_SHAPE.format(id=t[len(PREFIX):] if t.startswith(PREFIX) else t)
        return out
    out["notice"] = L.FRED_NOTICE
    refused = licence_refusal(sid)
    if refused:
        out["note"] = f"Not served: {refused}"
        return out
    if tfu not in ("D", "1D", "W", "1W", "M", "1M"):
        out["note"] = f"FRED:{sid} is a daily or slower series; it is read on daily, weekly and monthly charts."
        return out
    doc = read_doc(sid)
    if doc is None:
        st = read_status() or {}
        if st and not st.get("keyConfigured"):
            out["note"] = f"Not served: {F.REFUSE_KEY}, so UCT cannot fetch FRED:{sid} yet."
        elif sid in (st.get("unknown") or []):
            out["note"] = f"Not served: {F.REFUSE_UNKNOWN.format(id=sid)}."
        else:
            from api.services import held_only
            if held_only.active():
                # ⭐ (2026-12-20) the door's self-check reads held data only: it never asks the econ service for a series
                out["note"] = f"UCT does not hold FRED:{sid} in this process right now."
                return out
            if ask(sid, now):
                out["note"] = (f"UCT does not hold FRED:{sid} yet. It has been asked for; a series FRED holds is fetched "
                               "within the hour, then refreshed each day.")
            else:
                # ⭐⭐ (2026-12-04, value oracle) "It has been asked for" only when the ask was written: seven series
                # answered it for hours while no ask could reach the econ service
                out["note"] = f"UCT does not hold FRED:{sid} yet, and could not ask for it just now; it asks again on the next read."
        return out
    meta = doc.get("meta") or {}
    freq = str(meta.get("frequency") or (F.SERIES.get(sid) or ("D",))[0]).upper()
    period_days = F.FREQ_DAYS.get(freq, 1)
    pts = points(doc["rows"])
    first = next((p for p in pts if p[1] is not None), None)
    if first is None:
        out["note"] = f"UCT holds no value of FRED:{sid} it can place point in time yet."
        return out
    pts = pts[pts.index(first):]
    daily = daily_bars(pts, period_days, _today_et(now))
    from api.services.market_indicators.series import resample
    res = resample(daily, tfu[-1])
    if bars and len(res) > int(bars):
        res = res[-int(bars):]
    out["bars"] = res
    from api.services import data_freshness as df
    last = pts[-1][0]
    due = df.member_due(last, period_days)
    if due:
        out["freshness"] = {"rule": "fred", "lastUpdated": last, "historyBegins": first[0], **due,
                            "historyBasis": "published", "historyFrom": history_words(sid, meta, first[0])}
    out["history"] = history_words(sid, meta, first[0])
    out["title"] = meta.get("title")
    return out
