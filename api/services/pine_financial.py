"""Track 4, unit F1a (2026-11-22): the financial figures a member's Pine script reads with `request.financial`,
served dark, as UCT data from SEC filings.

`request.financial(syminfo.tickerid, "<ID>", "<period>")` reads a company figure. UCT answers it from its own
point-in-time fundamentals store (api/services/fundamentals_pit, #2391), never from TradingView's figures, and a
value read from it is NEVER graded as TradingView's (Studio ruling 2026-11-14: our fundamentals can never grade
MATCH; they are UCT data, said so in the member's words). This module answers `GET /api/pine/financial/{ticker}`
(api/routers/pine_financial.py) for the chart's `request.financial` supply (F1b). Nothing in the engine reads it
until F1b.

WHAT IT SERVES: the (id, period) pairs `pineDataCatalog.json` maps under the `financial` family's `fields`, each
onto the stored series of the SAME definition (catalog.py). Today: TOTAL_REVENUE, EARNINGS_PER_SHARE_DILUTED (GAAP,
today's share basis) and NET_INCOME FQ / TTM / FY, TOTAL_EQUITY, TOTAL_ASSETS, TOTAL_LIABILITIES and
TOTAL_SHARES_OUTSTANDING FQ, FREE_CASH_FLOW TTM / FY, GROSS_MARGIN, OPERATING_MARGIN, NET_MARGIN and RETURN_ON_EQUITY
TTM (fundamentals depth, 2026-11-30). FY is the trailing series' `fiscal_year` points (`fiscal_year_points`). Any other
id or period is refused by the engine by name (`fieldsRefused`, `periods`, a field's `periodsWhy`); this route never
serves one.

POINT IN TIME, per point (one per filing that changed the figure, as the store holds them):
  publicAt    the instant the filing became PUBLIC (unix seconds UTC: acceptance, or 06:00 ET on the filing date for
              a filing disseminated the next business day; filings.py). Never the fiscal period end.
  knownFrom   the session day of the first daily bar that may read it: the first exchange session whose regular
              close (13:00 ET on a half-day) is at or after `publicAt`. A filing public at 16:42 ET is known from the
              NEXT session. This is the store's own "known by the bar's close" rule (asof.py), taken at the
              exchange calendar's close, so a value can only land later than the store's chart, never earlier.
  v           the value (null for a GAP: the store's newest filed period is not derivable, the figure is UNKNOWN
              from this filing on, never the older value carried); `periodEnd`, `method` as the store records them.
  staleFrom   the first day the value is no longer in force: its fiscal period is older than the store's staleness
              cap (asof.MAX_PERIOD_AGE) there. A company that stops filing goes blank, not flat.
Per field: `knownFrom` = its first point's day (before it UCT holds nothing for the figure, so the engine WITHHOLDS
those bars by name, never `na`); `state` ok | missing (the company's filings do not yield it) | withheld (a
per-share or share-count figure while the company's split history is unverified).

THE LANE (E1's, the #2422 pattern): a request is never a store read. In-process copy (`_MEM`, bounded), then the
disk snapshot `<PINE_FINANCIAL_DIR>/<SYM>.json` (temp + os.replace), else `pending` (202) and ONE refresh queued
on a bounded background pool. A copy older than `TTL_S` is served and kicks a refresh. ⭐⭐ (2026-12-11) A copy
gathered under ANOTHER field map (`fieldsKey`: the catalog added, removed or re-pointed a field since) is NOT served:
it answers `pending` and kicks a refresh, so a field the catalog serves is never silently absent from a 200 the chart
then holds for hours (EV-FRL-D0 was missing from every production copy for days). A failed store read keeps
the previous copy, marked `unavailable` with `staleSince`, never an empty answer in its place. The store read
itself (`fundamentals_pit.serving`, the published artifact) runs on the pool only.

LICENCE: the family is read and served only when `pine_data_catalog.family_refusal("financial")` passes it (SEC
EDGAR, class A, licensing register T-83). A refused family answers its guard and sentence; no store read is made.

STAGE: `PINE_FINANCIAL_SUPPLY_ENABLED` (docs/feature_flags.json): unset or `admins` -> signed-in ADMINS only (dark
for members); `all` -> every paid member; `off` or any unknown value -> nobody (404, fail closed).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import tempfile
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

log = logging.getLogger("pine_financial")

SCHEMA = "uct.pine-financial/v1"
FAMILY = "financial"
TTL_S = 12 * 3600
MEM_MAX = 512
FLAG = "PINE_FINANCIAL_SUPPLY_ENABLED"
STAGES = ("off", "admins", "all")
DEFAULT_STAGE = "admins"
#: How far `knownFrom` may walk forward looking for a session (a calendar gap longer than this is a broken calendar).
_SESSION_SEARCH_DAYS = 14


def stage() -> str:
    """off | admins | all. Unset is `admins` (dark for members); an unknown value is `off` (fail closed)."""
    v = (os.environ.get("PINE_FINANCIAL_SUPPLY_ENABLED") or "").strip().lower()
    if not v:
        return DEFAULT_STAGE
    if v in ("1", "true", "yes", "on"):
        return "all"
    return v if v in STAGES else "off"


def _dir() -> str:
    override = os.environ.get("PINE_FINANCIAL_DIR")
    if override:
        return override
    base = os.environ.get("DATA_DIR") or ("/data" if os.path.isdir("/data") else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "..", "data"))
    return os.path.join(base, "pine_financial")


def _path(sym: str) -> str:
    # the history lake's encoding (tools/history_lake/FORMAT.md): case and reserved device names are safe
    enc = "s-" + "".join(ch if ("0" <= ch <= "9" or "A" <= ch <= "Z") else "_%02X" % b
                         for ch, b in ((chr(b), b) for b in sym.encode("utf-8")))
    return os.path.join(_dir(), enc + ".json")


# ── the map (pineDataCatalog.json, one authority for this route and the chart) ──────────────────────────────────
def field_map(catalog: Optional[dict] = None) -> dict[str, dict]:
    """`{"TOTAL_REVENUE:FQ": {"id", "period", "series", "unit"}, ...}` from the catalog's `financial.fields`."""
    from api.services import pine_data_catalog as cat
    fields = cat.families(catalog)[FAMILY].get("fields") or {}
    out: dict[str, dict] = {}
    for fid, spec in fields.items():
        if fid.startswith("_") or not isinstance(spec, dict):
            continue
        for period, series in (spec.get("periods") or {}).items():
            out[f"{fid}:{period}"] = {"id": fid, "period": period, "series": series, "unit": spec.get("unit"),
                                      # ⭐⭐ E106 Unit 3: a field another UCT store serves (the options log)
                                      "store": spec.get("store"),
                                      # ⭐⭐ E106 Units 5-7: the field's own vendor and data class (``field_licence_refusal``)
                                      "licence": spec.get("licence")}
    return out


#: ⭐⭐ (2026-12-14) HOW A COPY'S VALUES ARE MADE, by number: bump it with any change to what a field's points hold (a unit,
#: a scale, a point-in-time rule). The ATM IV moved from a fraction to percent (`ATM_IV_SERVED_SCALE`) and production kept
#: serving 0.26 for hours after the deploy: the held copies were stamped with an unchanged field map, so `read` served
#: them until their 12-hour TTL. Part of `fields_key`, so a held copy made the old way is gathered again on its next read.
FIELD_VALUES_VERSION = 3   # (2026-12-31) the releases from before UCT's own capture; insider filings


def fields_key(catalog: Optional[dict] = None) -> str:
    """⭐⭐ (2026-12-11) What a copy's field set is built from: each mapped key with its series and store, and how its
    values are made (`FIELD_VALUES_VERSION`). A copy stamps it (`fieldsKey`); a held copy whose stamp is not today's was
    gathered before a field was added, removed, re-pointed or re-scaled, and `read` answers `pending` for it instead of
    serving it as it was."""
    rows = sorted((k, str(v.get("series")), str(v.get("store"))) for k, v in field_map(catalog).items())
    return hashlib.sha256(json.dumps([FIELD_VALUES_VERSION, rows], separators=(",", ":")).encode("utf-8")).hexdigest()[:16]


_FIELDS_KEY: list = []


def _current_fields_key() -> str:
    """`fields_key()` of the catalog this process runs (it changes only with a deploy, so it is computed once)."""
    if not _FIELDS_KEY:
        _FIELDS_KEY.append(fields_key())
    return _FIELDS_KEY[0]


def _refusal() -> Optional[dict]:
    from api.services import pine_data_catalog as cat
    r = cat.family_refusal(FAMILY)
    return {"guard": r[0], "sentence": r[1]} if r else None


def _disclosure() -> str:
    from api.services import pine_data_catalog as cat
    return cat.disclosure(FAMILY)


# ── point in time ───────────────────────────────────────────────────────────────────────────────────────────────
def _session_close_utc(d: date) -> Optional[datetime]:
    """The regular close of session `d` in UTC (the exchange calendar's, 13:00 ET on a half-day), or None when `d`
    is not a session. Outside the calendar's coverage it degrades to weekday + 16:00 ET (session_calendar's own
    convention: no guess about holidays)."""
    from api.services import session_calendar as sc
    from api.services.fundamentals_pit import asof
    if not sc.covers(d):
        return asof.close_utc(d) if d.weekday() < 5 else None
    ct = sc.close_time(d)               # None on a day that is not a session
    return ct.astimezone(timezone.utc) if ct is not None else None


def known_from(public_at: float) -> Optional[str]:
    """The session day (ISO) of the first daily bar whose close is at or after the instant `public_at` (unix
    seconds UTC). None when no session follows within `_SESSION_SEARCH_DAYS` (never a guess)."""
    from api.services.fundamentals_pit.filings import ET
    t = datetime.fromtimestamp(float(public_at), tz=timezone.utc)
    d = t.astimezone(ET).date()
    for _ in range(_SESSION_SEARCH_DAYS):
        close = _session_close_utc(d)
        if close is not None and close >= t:
            return d.isoformat()
        d += timedelta(days=1)
    return None


def _period_end(raw: Any) -> Optional[str]:
    """The store writes a period end as ISO (V4 artifacts) or YYYYMMDD (V5): ISO either way, None when unreadable."""
    try:
        if isinstance(raw, int) and not isinstance(raw, bool):
            return date(raw // 10000, raw // 100 % 100, raw % 100).isoformat()
        if isinstance(raw, str) and raw:
            return date.fromisoformat(raw[:10]).isoformat()
    except ValueError:
        return None
    return None


def _num(v) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def points_of(rows: list) -> list[dict]:
    """The store's points (`[t_eff, v, period_end, method]`, ascending) as this route serves them. A row whose
    instant or period cannot be read is dropped (never placed on a guessed bar)."""
    from api.services.fundamentals_pit import asof
    out = []
    for r in rows or []:
        if not isinstance(r, (list, tuple)) or len(r) < 4:
            continue
        t_eff, v, pe, method = r[0], r[1], r[2], r[3]
        if _num(t_eff) is None:
            continue
        period_end = _period_end(pe)
        kf = known_from(float(t_eff))
        if period_end is None or kf is None:
            continue
        gap = method == "gap" or _num(v) is None
        stale = (date.fromisoformat(period_end) + asof.MAX_PERIOD_AGE + timedelta(days=1)).isoformat()
        out.append({"publicAt": int(float(t_eff)), "knownFrom": kf, "v": None if gap else _num(v),
                    "periodEnd": period_end, "method": "gap" if gap else str(method),
                    "staleFrom": None if gap else stale})
    out.sort(key=lambda p: p["publicAt"])
    return out


#: ⭐ FUNDAMENTALS DEPTH (2026-11-30) -- THE FISCAL-YEAR READ (`FY`). A fiscal year's figure is in force until the next
#: 10-K: a year longer than a quarter's, so its staleness cap is the store's (asof.MAX_PERIOD_AGE) one year later.
FY_SPAN = timedelta(days=365)
#: A trailing point whose period ends at least this long after the fiscal year in force describes a NEWER fiscal year
#: (52/53-week fiscal years end 357-371 days apart; a quarter inside the year ends at most ~280 days after it).
FY_NEXT_MIN_DAYS = 345


def fiscal_year_points(pts: list[dict]) -> list[dict]:
    """The FY read of a trailing series' served points (`points_of`, publication order): its points whose method is
    `fiscal_year` (the store took the annual fact a 10-K reported for exactly that fiscal year, `metrics.ttm`), each on
    the session its 10-K became public, and a GAP (`v: None`) from the first filing that makes a NEWER fiscal year's
    period known without its reported annual figure (a trailing figure summed from quarters is not the year as
    reported, and the older year is never carried as current). An amended 10-K is one more point for the same year,
    taking effect from its own filing only: what an earlier bar read is never rewritten."""
    from api.services.fundamentals_pit import asof
    out: list[dict] = []
    cur: Optional[dict] = None
    for p in pts:
        if p["method"] == "fiscal_year" and p["v"] is not None:
            stale = (date.fromisoformat(p["periodEnd"]) + asof.MAX_PERIOD_AGE + FY_SPAN + timedelta(days=1)).isoformat()
            cur = {**p, "staleFrom": stale}
            out.append(cur)
            continue
        if cur is None or out[-1]["method"] == "gap":
            continue
        if (date.fromisoformat(p["periodEnd"]) - date.fromisoformat(cur["periodEnd"])).days >= FY_NEXT_MIN_DAYS:
            out.append({"publicAt": p["publicAt"], "knownFrom": p["knownFrom"], "v": None, "periodEnd": p["periodEnd"],
                        "method": "gap", "staleFrom": None})
    return out


def _period_select(period: str, catalog: Optional[dict] = None) -> Optional[str]:
    """The catalog period's `select` (`fiscal_year` for FY), or None."""
    from api.services import pine_data_catalog as cat
    spec = (cat.families(catalog)[FAMILY].get("periods") or {}).get(period)
    return spec.get("select") if isinstance(spec, dict) else None


# ── the store read (the background pool only)───────────────────────────────────────────────────────────────────
def _read_store(sym: str) -> dict:
    """`{"company": {...} | None, "metrics": {...}, "source": {...}}` for `sym` from the published artifact."""
    from api.services.fundamentals_pit import serving
    source = serving.current_source()
    cik = source.cik_for(sym)
    art = source.artifact_for(cik) if cik is not None else None
    src = {"store": "fundamentals_pit", "derivationVersion": source.version, "serving": source.tag()}
    if art is None:
        return {"company": None, "metrics": {}, "source": src}
    company = {"cik": art.get("cik"), "name": art.get("name"), "builtAt": art.get("built_at"),
               "splitStatus": art.get("split_status"),
               "withheldSplitSensitive": bool(art.get("withheld_split_sensitive", False))}
    return {"company": company, "metrics": art.get("metrics") or {}, "source": src}


def options_points_of(iv_doc: Optional[dict]) -> list[dict]:
    """⭐⭐ E106 Unit 3 -- the options log's daily ATM IV (``research.iv_history``) as this route's points: each session's
    reading is public at that session's close (``knownFrom`` = the session), an implausible or absent reading is a GAP
    (withheld, never drawn), and a reading is stale after ``_IV_STALE_DAYS`` calendar days with no newer one."""
    out = []
    for p in (iv_doc or {}).get("points") or []:
        d = p.get("date")
        try:
            day = date.fromisoformat(str(d)[:10])
        except ValueError:
            continue
        close = _session_close_utc(day)
        if close is None:
            continue
        v = None if p.get("implausible_iv") else _num(p.get("atm_iv"))
        out.append({"publicAt": int(close.timestamp()), "knownFrom": day.isoformat(), "v": v,
                    "periodEnd": day.isoformat(), "method": "gap" if v is None else "direct",
                    "staleFrom": None if v is None else (day + timedelta(days=_IV_STALE_DAYS)).isoformat()})
    out.sort(key=lambda q: q["publicAt"])
    return out


_IV_STALE_DAYS = 5


#: ⭐ (2026-12-13, set d volatility_regime-D006) THE ATM IV IS SERVED IN PERCENT (24 means 24%), as its catalog unit
#: (`pineDataCatalog.json` UCT_ATM_IV ``unit: percent``) and every percent field of this door is served
#: (`fundamentals_pit.catalog.PERCENT_SERIES`). The options log keeps the vendor's fraction (``research.iv_history``:
#: 0.01 is 1%), and it was served as that fraction, so "implied minus realised volatility" read 0.24 - 24 and was never
#: positive. The straddle (``straddle_field``) is already a percent of the price and is not scaled.
ATM_IV_SERVED_SCALE = 100.0


def options_field(block: dict, iv_doc: Optional[dict], scale: float = 1.0) -> dict:
    """One options field's block (``build_fields``): ``ok`` from its first value, ``none`` when the log holds nothing.
    ``scale`` multiplies each reading (the ATM IV's fraction -> percent, ``ATM_IV_SERVED_SCALE``)."""
    pts = options_points_of(iv_doc)
    if scale != 1.0:
        pts = [{**p, "v": p["v"] * scale} if p["v"] is not None else p for p in pts]
    first = next((p for p in pts if p["v"] is not None), None)
    if first is None:
        return {**block, "state": "none", "points": [], "knownFrom": None,
                "why": "UCT's options log holds no reading for this symbol yet"}
    pts = pts[pts.index(first):]
    return {**block, "state": "ok", "points": pts, "knownFrom": first["knownFrom"]}


def _after_close_of(day: date) -> Optional[int]:
    """The instant just after session ``day``'s close (unix seconds), or None when ``day`` is not a session: a value
    published after a close is known from the NEXT session (``known_from``)."""
    close = _session_close_utc(day)
    return int(close.timestamp()) + 60 if close is not None else None


def short_points_of(series: str, short_doc: Optional[dict]) -> list[dict]:
    """⭐⭐ E106 Unit 4 -- FINRA short data (``short_data.get_stock``) as this route's points, point in time:
    * ``short_interest`` / ``days_to_cover``: each report known from the session AFTER FINRA's estimated publication
      (``short_data.publication_estimate``: after the close of the 7th business day after its settlement date); a report
      whose publication cannot be estimated is dropped (never placed on a guessed bar); stale 30 days on;
    * ``short_volume_ratio``: each day's figure known from the session after that day; stale 5 days on."""
    from api.services import short_data
    out = []
    doc = short_doc or {}
    if series in ("short_interest", "days_to_cover"):
        rows = ((doc.get("interest") or {}).get("reports") or []) if (doc.get("interest") or {}).get("state") == "ok" else []
        stale_days = 30
        for r in rows:
            pub = short_data.publication_estimate(r.get("settlement_date"))
            if not pub:
                continue
            t = _after_close_of(date.fromisoformat(pub))
            kf = known_from(t) if t is not None else None
            if kf is None:
                continue
            v = _num(r.get(series))
            out.append({"publicAt": t, "knownFrom": kf, "v": v, "periodEnd": str(r.get("settlement_date"))[:10],
                        "method": "gap" if v is None else "direct",
                        "staleFrom": None if v is None else (date.fromisoformat(kf) + timedelta(days=stale_days)).isoformat()})
    else:
        rows = ((doc.get("volume") or {}).get("days") or []) if (doc.get("volume") or {}).get("state") == "ok" else []
        for r in rows:
            try:
                day = date.fromisoformat(str(r.get("date"))[:10])
            except ValueError:
                continue
            t = _after_close_of(day)
            kf = known_from(t) if t is not None else None
            if kf is None:
                continue
            v = _num(r.get("short_volume_ratio"))
            out.append({"publicAt": t, "knownFrom": kf, "v": v, "periodEnd": day.isoformat(),
                        "method": "gap" if v is None else "direct",
                        "staleFrom": None if v is None else (date.fromisoformat(kf) + timedelta(days=5)).isoformat()})
    out.sort(key=lambda q: q["publicAt"])
    return out


def short_field(block: dict, short_doc: Optional[dict]) -> dict:
    """One short-data field's block: ``ok`` from its first value, ``none`` (named) when FINRA's data is not held."""
    pts = short_points_of(block["series"], short_doc)
    first = next((p for p in pts if p["v"] is not None), None)
    if first is None:
        return {**block, "state": "none", "points": [], "knownFrom": None,
                "why": "UCT holds no FINRA short data for this symbol yet"}
    pts = pts[pts.index(first):]
    return {**block, "state": "ok", "points": pts, "knownFrom": first["knownFrom"]}


def tide_points_of(series: str, tide_doc: Optional[dict]) -> list[dict]:
    """⭐⭐ E106 Unit 3b -- the market tide's stored sessions (``tide_history.history``) as this route's points: each
    session's figure is known from when it was STORED (``stored_at``, after that session's close), so from the next
    session (``known_from``); a session with no figure is a gap; stale 5 days on."""
    out = []
    for r in (tide_doc or {}).get("sessions") or []:
        t = _num(r.get("stored_at"))
        kf = known_from(t) if t is not None else None
        if kf is None:
            continue
        v = _num(r.get(series))
        out.append({"publicAt": int(t), "knownFrom": kf, "v": v, "periodEnd": str(r.get("session"))[:10],
                    "method": "gap" if v is None else "direct",
                    "staleFrom": None if v is None else (date.fromisoformat(kf) + timedelta(days=5)).isoformat()})
    out.sort(key=lambda q: q["publicAt"])
    return out


def tide_field(block: dict, tide_doc: Optional[dict]) -> dict:
    """One market-tide field's block: ``ok`` from its first value, ``none`` (named) when no session is stored."""
    pts = tide_points_of(block["series"], tide_doc)
    first = next((p for p in pts if p["v"] is not None), None)
    if first is None:
        return {**block, "state": "none", "points": [], "knownFrom": None,
                "why": "UCT has stored no market tide session yet"}
    pts = pts[pts.index(first):]
    return {**block, "state": "ok", "points": pts, "knownFrom": first["knownFrom"]}


def straddle_field(block: dict, straddle_doc: Optional[dict]) -> dict:
    """The front ATM straddle (``log_history.straddle_history``) placed exactly like the ATM IV (``options_points_of``:
    public at its session's close, a session with no straddle a gap, stale after ``_IV_STALE_DAYS``)."""
    pts = [{"date": p.get("date"), "atm_iv": p.get("straddle_pct")} for p in (straddle_doc or {}).get("points") or []]
    pts += [{"date": d, "atm_iv": None} for d in (straddle_doc or {}).get("sessions_without_straddle") or []]
    r = options_field(block, {"points": pts})
    if r["state"] == "none":
        r["why"] = "UCT's options log holds no straddle for this symbol yet"
    return r


def _read_straddle(sym: str) -> Optional[dict]:
    """The options log's front straddle history for ``sym`` (``options_analytics.log_history``)."""
    from api.services.options_analytics import log_history
    from api.services.research import iv_history
    s = iv_history.normalize_symbol(sym)
    return log_history.straddle_history(s) if s else None


def _read_tide() -> Optional[dict]:
    """The market tide's stored sessions (all scopes' ``all``), up to the store's cap."""
    from api.services.options_analytics import tide_history
    return tide_history.history("all", tide_history.MAX_SESSIONS)


def _read_short(sym: str) -> Optional[dict]:
    """FINRA short data for ``sym`` as UCT holds it (``short_data.get_stock``: never builds on this thread)."""
    from api.services import short_data
    d = short_data.get_stock(sym, wait_s=0)
    return d if isinstance(d, dict) and d.get("status") == "ok" else None


def _uct():
    from api.services import pine_financial_uct
    return pine_financial_uct


def _read_uct(sym: str) -> dict:
    """⭐⭐ E106 Units 5-6 -- UCT's own stores beside the filings (``pine_financial_uct.read_all``: one failing read is
    None and takes nothing else down)."""
    return _uct().read_all(sym)


def _current_fields(sym: str, asked=()) -> dict:
    """⭐⭐ E106 Unit 7 -- the current levels as the server holds them now (in-memory caches; nothing is computed)."""
    return _uct().current_fields(sym, asked=asked)


def _read_iv(sym: str) -> Optional[dict]:
    """The options log's history for ``sym`` (``research.iv_history``), or None when it cannot be read."""
    from api.services.research import iv_history
    s = iv_history.normalize_symbol(sym)
    return iv_history.iv_history(s) if s else None


def _split_sensitive() -> frozenset:
    from api.services.fundamentals_pit.split_ledger import SPLIT_SENSITIVE_METRICS
    return SPLIT_SENSITIVE_METRICS


def build_fields(store: dict, catalog: Optional[dict] = None) -> dict:
    """Every mapped field's block from one store read."""
    company = store.get("company")
    metrics = store.get("metrics") or {}
    withheld = bool(company and company.get("withheldSplitSensitive"))
    out = {}
    for key, spec in field_map(catalog).items():
        block = {"id": spec["id"], "period": spec["period"], "series": spec["series"], "unit": spec["unit"]}
        if spec.get("store") == "iv_history":
            # ⭐⭐ E106 Unit 3 -- the options log, not the filings store (``options_points_of``)
            out[key] = options_field(block, store.get("iv"), scale=ATM_IV_SERVED_SCALE)
            continue
        if spec.get("store") == "options_straddle":
            # ⭐⭐ E106 Unit 3c -- the options log's front ATM straddle, as a percent of the price (``straddle_field``)
            out[key] = straddle_field(block, store.get("straddle"))
            continue
        if spec.get("store") == "market_tide":
            # ⭐⭐ E106 Unit 3b -- the whole market's options premium per session (``tide_points_of``)
            out[key] = tide_field(block, store.get("tide"))
            continue
        if spec.get("store") == "short_data":
            # ⭐⭐ E106 Unit 4 -- FINRA short interest / short volume (``short_points_of``)
            out[key] = short_field(block, store.get("short"))
            continue
        if spec.get("store") in _uct().UCT_STORES:
            # ⭐⭐ E106 Units 5-6 -- the RS Rating, UCT 20, the Exposure Rating, estimates, insiders, news
            # (``pine_financial_uct``: each point in time, each history beginning at its first value, by name)
            out[key] = _uct().field(block, spec, store, store.get("symbol") or "")
            continue
        if spec.get("store") in _uct().CURRENT_STORES:
            # ⭐⭐ E106 Unit 7 -- a CURRENT level is never stored with the figures: ``read`` lays it over at request time
            # (⭐⭐ E107: and so is the next scheduled earnings report)
            continue
        if company is None:
            out[key] = {**block, "state": "none", "points": [], "knownFrom": None}
            continue
        if withheld and spec["series"] in _split_sensitive():
            out[key] = {**block, "state": "withheld", "points": [], "knownFrom": None,
                        "why": "the company's split history could not be verified, so per-share and share-count "
                               "figures are withheld"}
            continue
        pts = points_of(metrics.get(spec["series"]) or [])
        if _period_select(spec["period"], catalog) == "fiscal_year":
            # ⭐ fundamentals depth: the fiscal year as its 10-K reported it (``fiscal_year_points``)
            pts = fiscal_year_points(pts)
        first = next((p for p in pts if p["v"] is not None), None)
        if first is None:
            out[key] = {**block, "state": "missing", "points": [], "knownFrom": None,
                        "why": "the company's filings do not yield this figure"}
            continue
        # ⛔ a leading GAP is not a value: the field is known from its first VALUE
        pts = pts[pts.index(first):]
        out[key] = {**block, "state": "ok", "points": pts, "knownFrom": first["knownFrom"]}
    return out


#: ⭐⭐ (2026-12-31) A SOURCE THAT WAS NOT READY IS ASKED AGAIN SOON, NEVER WRITTEN DOWN AS "NONE" FOR `TTL_S`. The insider
#: filings are fetched after they are first asked for and kept 4 hours, while a copy here is remade every 12: each remake found
#: them gone, asked, and stored "none", so no symbol ever had an insider value. The options log did the same to every copy made
#: while a deploy was still copying it. A copy whose ``late`` names such a source is due again on the next read after
#: `LATE_RETRY_S`, twice as long each time, `LATE_TRIES` times; then it waits for `TTL_S` like any other.
LATE_RETRY_S = 30
LATE_TRIES = 5


def _late_due(doc: dict, age: float) -> bool:
    tries = int(doc.get("lateTries") or 0)
    return bool(doc.get("late")) and 0 < tries <= LATE_TRIES and age > LATE_RETRY_S * 2 ** (tries - 1)


def _keep_held(fields: dict, prev: Optional[dict]) -> dict:
    """While a source is late, a field that came back empty keeps the dated values the copy before held (each point still
    goes stale by its own ``staleFrom``). A field refused, withheld or served stands as read."""
    held_before = (prev or {}).get("fields") or {}
    if (prev or {}).get("fieldsKey") != _current_fields_key():
        return fields
    return {k: held_before[k] if b.get("state") == "none" and not b.get("points")
            and (held_before.get(k) or {}).get("points") else b for k, b in fields.items()}


def refresh(sym: str, now: Optional[float] = None) -> dict:
    """Read `sym` from the store and write the snapshot atomically. Runs on the background pool only."""
    late: list = []                                  # the sources that could not answer yet (`LATE_RETRY_S`)
    now = time.time() if now is None else now
    prev = _read_disk(sym)
    refused = _refusal()
    doc: dict = {"schema": SCHEMA, "symbol": sym, "family": FAMILY, "refreshedAt": now,
                 "fieldsKey": _current_fields_key()}
    if refused:
        doc.update({"familyState": "refused", "refusal": refused, "fields": {}})
    else:
        try:
            store = _read_store(sym)
            # ⭐⭐ E106 Unit 3 -- the options log beside the filings; a log that cannot be read names its fields
            # "none" (``options_field``) and never takes the filings' figures down with it
            try:
                store["iv"] = _read_iv(sym)
            except Exception:  # noqa: BLE001 -- the options fields say so by name
                log.exception("pine_financial options log read failed for %s", sym)
                store["iv"] = None
                late.append("iv")
            try:
                store["straddle"] = _read_straddle(sym)   # ⭐⭐ E106 Unit 3c
            except Exception:  # noqa: BLE001 -- the straddle field says so by name
                log.exception("pine_financial straddle read failed for %s", sym)
                store["straddle"] = None
                late.append("straddle")
            try:
                store["tide"] = _read_tide()              # ⭐⭐ E106 Unit 3b
            except Exception:  # noqa: BLE001 -- the tide fields say so by name
                log.exception("pine_financial market tide read failed")
                store["tide"] = None
                late.append("tide")
            try:
                store["short"] = _read_short(sym)        # ⭐⭐ E106 Unit 4
            except Exception:  # noqa: BLE001 -- the short fields say so by name
                log.exception("pine_financial short data read failed for %s", sym)
                store["short"] = None
                late.append("short")
            store["symbol"] = sym
            try:
                store["uct"] = _read_uct(sym)            # ⭐⭐ E106 Units 5-6
                late += (store["uct"] or {}).get("late") or []
            except Exception:  # noqa: BLE001 -- the fields say so by name
                log.exception("pine_financial UCT stores read failed for %s", sym)
                store["uct"] = {}
                late.append("uct")
        except Exception as e:  # noqa: BLE001 - any store failure keeps the copy we have, by name
            log.warning("pine_financial refresh FAILED %s: %s", sym, type(e).__name__)
            if prev and prev.get("familyState") in ("ok", "none", "unavailable") and prev.get("fields"):
                kept = dict(prev)
                kept["familyState"] = "unavailable"
                kept["staleSince"] = prev.get("staleSince") or prev.get("refreshedAt")
                kept["error"] = type(e).__name__
                kept["refreshedAt"] = now
                _write_atomic(_path(sym), kept)
                _remember(sym, kept)
                return kept
            doc.update({"familyState": "unavailable", "fields": {}, "error": type(e).__name__})
            _write_atomic(_path(sym), doc)
            _remember(sym, doc)
            return doc
        doc.update({"familyState": "ok" if store.get("company") else "none", "company": store.get("company"),
                    "source": store.get("source"), "disclosure": _disclosure(), "fields": build_fields(store)})
        if late:
            doc.update({"fields": _keep_held(doc["fields"], prev), "late": sorted(set(late)),
                        "lateTries": int((prev or {}).get("lateTries") or 0) + 1 if (prev or {}).get("late") else 1})
    _write_atomic(_path(sym), doc)
    _remember(sym, doc)
    return doc


# ── storage ─────────────────────────────────────────────────────────────────────────────────────────────────────
_MEM: "OrderedDict[str, dict]" = OrderedDict()
_MEM_LOCK = threading.Lock()


def _remember(sym: str, doc: dict) -> None:
    with _MEM_LOCK:
        _MEM[sym] = doc
        _MEM.move_to_end(sym)
        while len(_MEM) > MEM_MAX:
            _MEM.popitem(last=False)


def _read_disk(sym: str) -> Optional[dict]:
    try:
        with open(_path(sym), encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) and doc.get("schema") == SCHEMA else None


def _write_atomic(path: str, doc: dict) -> None:
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".pine-financial-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, separators=(",", ":"), sort_keys=True)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


# ── the background lane ─────────────────────────────────────────────────────────────────────────────────────────
_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="pine-financial-refresh")
_INFLIGHT: set = set()
_INFLIGHT_LOCK = threading.Lock()


def kick(sym: str) -> bool:
    """Queue one refresh of `sym` unless one is already queued or running. True when this call queued it."""
    with _INFLIGHT_LOCK:
        if sym in _INFLIGHT:
            return False
        _INFLIGHT.add(sym)

    def run():
        try:
            refresh(sym)
        except Exception:  # noqa: BLE001 - logged; the next read kicks again
            log.exception("pine_financial refresh crashed for %s", sym)
        finally:
            with _INFLIGHT_LOCK:
                _INFLIGHT.discard(sym)

    _POOL.submit(run)
    return True


def held(sym: str, remember: bool = True) -> Optional[dict]:
    """⭐⭐ (2026-11-30) The copy UCT holds for `sym` as it stands (the in-process copy, then the disk snapshot), or
    None. NEVER a store read and NEVER a refresh queued: `read` (a member's request) kicks one on a miss; a universe
    sweep (`ast_data_supply.SweepSupply`) reads only this, so a scan never gathers figures for every symbol it sweeps.
    `remember=False` (a sweep) leaves the in-process copies the members' charts keep warm where they are."""
    with _MEM_LOCK:
        doc = _MEM.get(sym)
    if doc is None:
        doc = _read_disk(sym)
        if doc is not None and remember:
            _remember(sym, doc)
    return doc


def held_in_process() -> list:
    """The copies this process holds right now, as they stand (no disk read, no store read, no refresh queued): what
    `door_chart_reads.held_for_some_symbol` looks through to tell "this symbol has none" from "this server holds none"."""
    with _MEM_LOCK:
        return list(_MEM.values())


def read(sym: str, now: Optional[float] = None, asked=()) -> dict:
    """What a request answers. Never a store read: a copy as it stands (a stale one kicks a refresh), or `pending`
    with a refresh kicked. `asked`: the groups of current reads the request named (`level_asks.groups_said`)."""
    now = time.time() if now is None else now
    doc = held(sym)
    if doc is None:
        kick(sym)
        return {"schema": SCHEMA, "symbol": sym, "state": "pending",
                "sentence": f"UCT is gathering {sym}'s figures from company filings; ask again in a few seconds."}
    if (doc.get("familyState") in ("ok", "none") and doc.get("fieldsKey") != _current_fields_key()):
        # ⭐⭐ (2026-12-11) gathered under another field map: serving it would answer every field added since as absent,
        # and the chart holds a 200 for hours. Gather it again (a kept-over-failure `unavailable` copy is still served)
        kick(sym)
        return {"schema": SCHEMA, "symbol": sym, "state": "pending",
                "sentence": f"UCT is gathering {sym}'s figures again (the figures it serves changed since its copy was "
                            "made); ask again in a few seconds."}
    age = now - float(doc.get("refreshedAt") or 0)
    # ⛔ a copy kept over a failed read is retried on every read past the error window, not only past the TTL
    due = age > TTL_S or (doc.get("familyState") == "unavailable" and age > 60) or _late_due(doc, age)
    if due:
        kick(sym)
    out = {**doc, "state": "ready", "ageS": int(age), "refreshing": due}
    # ⭐⭐ E106 Unit 7 -- the CURRENT levels, laid over at request time from what the server holds now (never stored in
    # the copy, never a vendor call): each one point in force for the session it was computed in
    if doc.get("familyState") in ("ok", "none", "unavailable") and isinstance(doc.get("fields"), dict):
        try:
            cur = _current_fields(sym, asked) if asked else _current_fields(sym)
        except Exception:  # noqa: BLE001 -- a current level never costs the figures
            log.exception("pine_financial current levels failed for %s", sym)
            cur = {}
        if cur:
            out["fields"] = {**doc["fields"], **cur}
    return out
