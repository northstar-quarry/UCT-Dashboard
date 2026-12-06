"""The OFFICIAL release schedule for the calendar's headline US releases, and the
backfill that puts a scheduled headline release on the calendar when our econ
provider (FMP, with ForexFactory as its backup) has no row for it.

WHY (2026-12-05). The owner asked that the econ data be checked, not trusted:
the W49 Sunday Scan card showed CPI Thursday 2026-12-10 with no "Initial Jobless
Claims" and no Core CPI YoY. FMP held both rows; they were lost on OUR side
(the per-day cap ranked CPI index levels over the rates and the claims, and the
ForexFactory backup's "same release?" test took "Continuing Jobless Claims" for
initial claims). Those causes are fixed where they live (`econ_calendar_fmp`).
This module is the independent check: an official schedule to compare our rows
against (`calendar_cross_check`) and to fill from when a provider row is truly
absent (`backfill_week`).

THE SCHEDULE, per release family (`FAMILIES`):

  1. FRED `fred/releases/dates` (St. Louis Fed), realtime window around the week,
     no-data dates included (future dates are no-data dates). Release ids are
     CHECKED against the names FRED returns on every read (`FRED_NAMES`): a
     renamed or reused id drops that family from FRED instead of trusting it.
     Ids verified 2026-12-05 on fred.stlouisfed.org/release?rid=N:
       9 Advance Monthly Sales for Retail and Food Services, 10 Consumer Price
       Index, 46 Producer Price Index, 50 Employment Situation, 53 Gross
       Domestic Product, 54 Personal Income and Outlays, 180 Unemployment
       Insurance Weekly Claims Report, 192 Job Openings and Labor Turnover Survey.
     Read only when FRED_API_KEY is configured (through the econ package's own
     `secrets.provider_key`) AND an owner ruling clears FRED
     (`econ.licensing.fred_permitted`). The key rides the query string and never
     reaches a log line or a finding: every error passes `secrets.safe_exc`.
  2. For any family FRED did not answer (no key on this service, FRED down, an
     id that failed its name check), the AGENCY calendars the econ service
     already maintains (`api/services/econ/calendar.py`): the BLS file
     (`calendars/bls_2026.json`: CPI, PPI, Employment Situation, JOLTS; it states
     its own coverage and a week past it is UNREACHABLE, never "nothing
     scheduled"), the DOL weekly-claims rule (a holiday week whose date the rule
     cannot state is skipped, never guessed), BEA's keyless release_dates.json
     (GDP, Personal Income and Outlays) and the Census economic-indicator list
     (Advance Retail Sales).
  3. FOMC decision days: `FOMC_DECISION_DATES` below, from the Board's published
     calendar (no keyed source carries it).

A family no source could answer is reported UNREACHABLE by name; it is never
read as "no release this week".

Never raises. Network legs run in parallel under one deadline; a leg that
finishes late still fills its cache for the next read.
"""
from __future__ import annotations

import logging
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, wait as _wait
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Optional

_logger = logging.getLogger(__name__)


# ── release families ───────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Family:
    key: str
    label: str            # how a finding names the release
    fred_id: Optional[int]
    agency_key: Optional[str]   # econ/calendar.py calendar_key
    event: str            # backfilled row's title, in FMP's own wording
    time: str             # backfilled row's standard release time, ET
    pattern: re.Pattern
    exclude: Optional[re.Pattern] = None
    key_override: Optional[bool] = None   # None: `_is_key_event(event)`, as FMP's row gets


def _rx(s: str) -> re.Pattern:
    return re.compile(s, re.I)


FAMILIES: dict[str, Family] = {f.key: f for f in (
    # The CPI release: FMP ships index levels ("CPI (Nov)", "CPI s.a") and the rates
    # ("Inflation Rate YoY", "Core Inflation Rate MoM"). The Cleveland Fed's CPI
    # nowcast and the NY Fed's consumer expectations survey are other publishers.
    Family("cpi", "CPI", 10, "bls:cpi", "CPI", "8:30 AM",
           _rx(r"\bcpi\b|\binflation rate\b|\bconsumer price index\b"),
           _rx(r"\bcleveland\b|\bexpectation|\bmedian\b|\btrimmed\b")),
    Family("ppi", "PPI", 46, "bls:ppi", "PPI MoM", "8:30 AM",
           _rx(r"\bppi\b|\bproducer price")),
    # Employment Situation: payrolls and the unemployment rate. ADP is a private
    # survey and "Nonfarm Productivity" a different BLS release.
    Family("empsit", "Employment Situation (payrolls)", 50, "bls:empsit", "Non Farm Payrolls", "8:30 AM",
           _rx(r"\bnon[ -]?farm (?:payrolls?|employment)\b|\bunemployment rate\b"),
           _rx(r"\badp\b|\bproductivity\b")),
    Family("retail", "Retail Sales", 9, "census:marts", "Retail Sales MoM", "8:30 AM",
           _rx(r"\bretail sales\b"), _rx(r"\bredbook\b")),
    # `\bgdp\b` cannot match "GDPNow" (the Atlanta Fed's nowcast).
    Family("gdp", "GDP", 53, "bea:gdp", "GDP Growth Rate QoQ", "8:30 AM",
           _rx(r"\bgdp\b"), _rx(r"\bnowcast\b")),
    # The GDP release carries quarterly PCE rows ("Core PCE Prices QoQ"): those
    # belong to GDP day, not to Personal Income and Outlays.
    Family("pio", "Personal Income and Outlays (PCE)", 54, "bea:pio", "PCE Price Index MoM", "8:30 AM",
           _rx(r"\bpce\b|\bpersonal (?:income|spending)\b"), _rx(r"\bqoq\b|\bq/q\b")),
    # The weekly DOL release's headline is INITIAL claims. "Continuing Jobless
    # Claims" and the 4-week average ride the same release but are not its
    # headline: a day carrying only those is a day without initial claims (the
    # exact W49 miss).
    Family("claims", "Initial Jobless Claims", 180, "dol:claims", "Initial Jobless Claims", "8:30 AM",
           _rx(r"\b(?:initial (?:jobless )?claims|jobless claims|unemployment claims)\b"),
           _rx(r"\bcontinuing\b|\b4[- ]week\b|\baverage\b")),
    Family("jolts", "JOLTS job openings", 192, "bls:jolts", "JOLTs Job Openings", "10:00 AM",
           _rx(r"\bjolts?\b|\bjob openings\b")),
    # FMP lists "FOMC Statement" (key) and "Fed Interest Rate Decision" side by
    # side; ForexFactory says "Federal Funds Rate". One backfilled row stands for
    # the decision, so it carries the statement's key status.
    Family("fomc", "FOMC rate decision", None, None, "Fed Interest Rate Decision", "2:00 PM",
           _rx(r"\bfomc statement\b|\binterest rate decision\b|\bfed(?:eral)? funds rate\b"),
           _rx(r"\bminutes\b|\bprojection|\bpress conference\b|\bspeech\b|\bspeaks\b"),
           key_override=True),
)}

# The name FRED must return for each id before its dates are believed.
FRED_NAMES = {
    9: "advance monthly sales for retail",
    10: "consumer price index",
    46: "producer price index",
    50: "employment situation",
    53: "gross domestic product",
    54: "personal income and outlays",
    180: "unemployment insurance weekly claims",
    192: "job openings and labor turnover",
}

# FOMC decision days (the second day of each scheduled meeting), from the Board's
# published calendar: https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
# (read 2026-12-05; the page was last updated 2026-11-18). The page lists
# 2027-10-26/27 as a "Monetary Policy Strategy Meeting" and says nothing of a
# policy decision there, so it is NOT counted as a decision day (a missing-release
# finding on it would be a guess). Every date is "tentative until confirmed at the
# meeting immediately preceding it" (the page's own note).
FOMC_DECISION_DATES = frozenset(date.fromisoformat(d) for d in (
    "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17",
    "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
    "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09",
    "2027-07-28", "2027-09-15", "2027-11-17",
))
FOMC_COVERAGE = (date(2026, 1, 1), date(2027, 12, 31))
FOMC_SOURCE_URL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"


def release_family(title) -> Optional[str]:
    """The headline-release family a calendar row belongs to, or None."""
    t = str(title or "")
    if not t:
        return None
    for fam in FAMILIES.values():
        if fam.pattern.search(t) and not (fam.exclude and fam.exclude.search(t)):
            return fam.key
    return None


# ── sources ────────────────────────────────────────────────────────────────────

FRED_API = "https://api.stlouisfed.org/fred/releases/dates"
_TIMEOUT = 8.0            # one HTTP leg
_DEADLINE = 9.0           # every leg of one schedule read, together
_OK_TTL = 6 * 3600        # a schedule moves rarely
_FAIL_TTL = 15 * 60       # a failed leg is retried at most this often
_DOC_TTL = 12 * 3600      # BEA / Census publish a whole year in one document

_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix="econ-sched")
_leg_cache: dict[str, tuple[float, object]] = {}
_leg_lock = threading.Lock()


def _cached_leg(name: str, ttl_ok: float, fn):
    """Run `fn` once per TTL. Returns `(ok, value_or_error)`. A failure is cached
    for `_FAIL_TTL` so a dead source is not re-asked on every calendar build."""
    now = time.time()
    with _leg_lock:
        hit = _leg_cache.get(name)
        if hit and hit[0] > now:
            return hit[1]
    try:
        res = (True, fn())
        ttl = ttl_ok
    except Exception as exc:  # noqa: BLE001 -- a source failure is data, not a crash
        res = (False, _safe(exc))
        ttl = _FAIL_TTL
    with _leg_lock:
        _leg_cache[name] = (time.time() + ttl, res)
    return res


def clear_cache() -> None:
    with _leg_lock:
        _leg_cache.clear()


def _safe(exc: BaseException) -> str:
    try:
        from api.services.econ import secrets
        return secrets.safe_exc(exc)
    except Exception:  # noqa: BLE001
        return type(exc).__name__


def _http_get(url: str, params: Optional[dict] = None) -> bytes:
    import requests
    resp = requests.get(url, params=params, timeout=_TIMEOUT,
                        headers={"User-Agent": "uct-calendar-schedule/1.0"})
    if resp.status_code != 200:
        # The status only: a URL here would carry FRED's key in its query string.
        raise RuntimeError(f"HTTP {resp.status_code}")
    if not resp.content:
        raise RuntimeError("empty response")
    return resp.content


def _fred_key() -> Optional[str]:
    try:
        from api.services.econ import secrets
        return secrets.provider_key("fred")
    except Exception:  # noqa: BLE001
        return None


def _fred_permitted() -> tuple[bool, str]:
    try:
        from api.services.econ import licensing
        return licensing.fred_permitted()
    except Exception as exc:  # noqa: BLE001
        return False, f"licensing check failed: {_safe(exc)}"


def fetch_fred_release_dates(start: date, end: date) -> list[dict]:
    """`fred/releases/dates` rows in [start, end], no-data (future) dates included.
    Raises on any failure (the caller caches and reports it)."""
    import json
    key = _fred_key()
    if not key:
        raise RuntimeError("FRED_API_KEY not configured on this service")
    rows: list[dict] = []
    offset = 0
    for _ in range(5):                     # 5 x 1000 rows: far beyond any 4-week window
        raw = _http_get(FRED_API, {
            "api_key": key, "file_type": "json",
            "realtime_start": start.isoformat(), "realtime_end": end.isoformat(),
            "include_release_dates_with_no_data": "true",
            "order_by": "release_date", "sort_order": "asc",
            "limit": 1000, "offset": offset,
        })
        doc = json.loads(raw)
        page = doc.get("release_dates")
        if not isinstance(page, list):
            raise RuntimeError("FRED answered without release_dates")
        rows.extend(r for r in page if isinstance(r, dict))
        count = int(doc.get("count") or 0)
        offset += len(page)
        if not page or offset >= count:
            break
    return rows


def _fred_leg(start: date, end: date) -> dict:
    """{family: sorted [iso dates]} for every family whose FRED id passed its name
    check, plus {"_bad": {family: reason}} for ids that failed it."""
    rows = fetch_fred_release_dates(start, end)
    by_id: dict[int, list[dict]] = {}
    for r in rows:
        try:
            by_id.setdefault(int(r.get("release_id")), []).append(r)
        except (TypeError, ValueError):
            continue
    out: dict = {"_bad": {}}
    for fam in FAMILIES.values():
        if fam.fred_id is None:
            continue
        got = by_id.get(fam.fred_id, [])
        want = FRED_NAMES[fam.fred_id]
        names = {str(r.get("release_name") or "") for r in got}
        if any(want not in n.lower() for n in names):
            out["_bad"][fam.key] = (f"FRED release {fam.fred_id} is named "
                                    f"{sorted(names)!r}, not {want!r}: its dates are not used")
            continue
        out[fam.key] = sorted({str(r.get("date") or "")[:10] for r in got
                               if str(r.get("date") or "")[:10]})
    return out


def _agency_local(start: date, end: date) -> dict:
    """BLS configured file + DOL claims rule (no network). {family: dates} plus
    {"_coverage": {family: (start, end)}}."""
    from api.services.econ import calendar as ecal
    from api.services.econ.model import SchedulePrecision as P
    out: dict = {"_coverage": {}, "_uncertain": {}}
    want = {f.agency_key: f.key for f in FAMILIES.values() if f.agency_key}
    batch = ecal.configured_events(("bls_2026.json",))
    span = (end - start).days
    rules = ecal.rule_events(start, back_days=0, fwd_days=span + 1, daily_back=0, daily_fwd=0)
    for b in (batch, rules):
        for ev in b.events:
            fam = want.get(ev.calendar_key)
            if fam is None or not (start.isoformat() <= ev.sched_date <= end.isoformat()):
                continue
            if ev.precision == P.UNKNOWN.value:
                # The source knows a release exists but not its day (DOL claims
                # in a week whose Thursday is a holiday): never guessed, and the
                # family is not judged in that week (`uncertain`).
                out["_uncertain"].setdefault(fam, set()).add(ev.sched_date)
                continue
            out.setdefault(fam, set()).add(ev.sched_date)
        for k, cov in b.coverage.items():
            if k in want:
                out["_coverage"][want[k]] = cov
    for fam in ("cpi", "ppi", "empsit", "jolts", "claims"):
        if fam in out["_coverage"]:
            out[fam] = sorted(out.get(fam) or ())
    return out


def _bea_doc():
    from api.services.econ import calendar as ecal
    return ecal.bea_events(_http_get(ecal.BEA_URL))


def _census_doc():
    from api.services.econ import calendar as ecal
    return ecal.census_events(_http_get(ecal.CENSUS_URL))


def _from_batch(batch, start: date, end: date) -> dict:
    want = {f.agency_key: f.key for f in FAMILIES.values() if f.agency_key}
    out: dict = {"_coverage": {}}
    for k, cov in batch.coverage.items():
        if k in want:
            out["_coverage"][want[k]] = cov
            out[want[k]] = set()
    for ev in batch.events:
        fam = want.get(ev.calendar_key)
        if fam and fam in out and start.isoformat() <= ev.sched_date <= end.isoformat():
            out[fam].add(ev.sched_date)
    for fam in list(out):
        if fam != "_coverage":
            out[fam] = sorted(out[fam])
    return out


def _covers(cov, start: date, end: date) -> bool:
    lo, hi = (cov or (None, None))
    return (lo is None or lo <= start.isoformat()) and (hi is None or hi >= end.isoformat())


def official_schedule(week_start: date, week_end: date, *, pad_days: int = 10,
                      deadline: float = _DEADLINE) -> dict:
    """The official dates of every headline family around one week. Never raises.

        {"window": [lo, hi],
         "families": {family: {"dates": [iso...], "source": "fred"|"bls_2026"|...,
                               "uncertain": [iso...]}},   # a release whose DAY the source cannot state
         "unreachable": [{"source", "scope": "econ", "reason"}, ...]}

    `dates` covers `pad_days` either side of the week so a release a provider put
    on the wrong week can be placed. A family with an `uncertain` date inside a week
    is neither checked nor backfilled in that week. A family absent from `families` could not be
    answered and is named in `unreachable`.
    """
    lo, hi = week_start - timedelta(days=pad_days), week_end + timedelta(days=pad_days)
    families: dict[str, dict] = {}
    unreachable: list[dict] = []

    def _miss(source: str, reason: str) -> None:
        unreachable.append({"source": source, "scope": "econ", "reason": reason})

    # 1. FRED
    fred_ok, fred_why = _fred_permitted()
    futures = {}
    if not _fred_key():
        _miss("FRED release calendar", "FRED_API_KEY is not configured on this service; "
              "the agency calendars were used instead")
    elif not fred_ok:
        _miss("FRED release calendar", fred_why)
    else:
        futures["fred"] = _POOL.submit(_cached_leg, f"fred:{lo}:{hi}", _OK_TTL,
                                       lambda: _fred_leg(lo, hi))
    # BEA / Census are fetched only if FRED cannot cover their families; started
    # now (in parallel) because FRED's answer is not known yet, cached a day.
    futures["bea"] = _POOL.submit(_cached_leg, "bea_doc", _DOC_TTL, _bea_doc)
    futures["census"] = _POOL.submit(_cached_leg, "census_doc", _DOC_TTL, _census_doc)
    _wait(list(futures.values()), timeout=deadline)

    def _result(name):
        f = futures.get(name)
        if f is None:
            return None
        if not f.done():
            return (False, f"no answer within {deadline:.0f}s (retried on the next read)")
        try:
            return f.result()
        except Exception as exc:  # noqa: BLE001
            return (False, _safe(exc))

    fred = _result("fred")
    if fred is not None:
        ok, val = fred
        if ok:
            for fam, why in (val.get("_bad") or {}).items():
                _miss(f"FRED release {FAMILIES[fam].fred_id}", why)
            for fam, dates in val.items():
                if not fam.startswith("_"):
                    families[fam] = {"dates": dates, "source": "fred"}
        else:
            _miss("FRED release calendar", str(val))

    # 2. agency calendars for whatever FRED did not answer
    need = {f.key for f in FAMILIES.values() if f.agency_key} - set(families)
    if need & {"cpi", "ppi", "empsit", "jolts", "claims"}:
        try:
            local = _agency_local(lo, hi)
            cov = local["_coverage"]
            for fam in sorted(need & {"cpi", "ppi", "empsit", "jolts", "claims"}):
                if fam not in cov:
                    _miss(f"{FAMILIES[fam].label} schedule", "no agency calendar holds it")
                elif not _covers(cov[fam], week_start, week_end):
                    _miss(f"{FAMILIES[fam].label} schedule",
                          f"the agency calendar covers {cov[fam][0]} to {cov[fam][1]} only")
                else:
                    src = "dol_claims_rule" if fam == "claims" else "bls_2026"
                    families[fam] = {"dates": local.get(fam) or [], "source": src,
                                     "uncertain": sorted(local["_uncertain"].get(fam) or ())}
        except Exception as exc:  # noqa: BLE001
            _miss("BLS / DOL agency calendars", _safe(exc))
    for leg, fams, label in (("bea", ("gdp", "pio"), "BEA release_dates.json"),
                             ("census", ("retail",), "Census economic-indicator calendar")):
        todo = [f for f in fams if f in need]
        if not todo:
            continue
        res = _result(leg)
        if not res or not res[0]:
            _miss(label, str(res[1]) if res else "not read")
            continue
        parsed = _from_batch(res[1], lo, hi)
        for fam in todo:
            cov = parsed["_coverage"].get(fam)
            if cov is None:
                _miss(f"{FAMILIES[fam].label} schedule", f"{label} does not list it")
            elif not _covers(cov, week_start, week_end):
                _miss(f"{FAMILIES[fam].label} schedule",
                      f"{label} covers {cov[0]} to {cov[1]} only")
            else:
                families[fam] = {"dates": parsed.get(fam) or [], "source": leg}

    # 3. FOMC, from the static list
    if FOMC_COVERAGE[0] <= week_start and week_end <= FOMC_COVERAGE[1]:
        families["fomc"] = {"dates": sorted(d.isoformat() for d in FOMC_DECISION_DATES if lo <= d <= hi),
                            "source": "fomc_calendar"}
    else:
        _miss("FOMC schedule", f"the static FOMC list covers {FOMC_COVERAGE[0]} to "
              f"{FOMC_COVERAGE[1]}; extend it from {FOMC_SOURCE_URL}")

    return {"window": [lo.isoformat(), hi.isoformat()], "families": families,
            "unreachable": unreachable}


SOURCE_LABELS = {
    "fred": "FRED release calendar (fred/releases/dates)",
    "bls_2026": "BLS 2026 release calendar (OMB PFEI, api/services/econ/calendars/bls_2026.json)",
    "dol_claims_rule": "DOL weekly claims rule (Thursday 8:30 ET)",
    "bea": "BEA release_dates.json",
    "census": "Census economic-indicator calendar",
    "fomc_calendar": f"Federal Reserve FOMC calendar ({FOMC_SOURCE_URL})",
}


# ── backfill ───────────────────────────────────────────────────────────────────

BACKFILL_FLAG = "CALENDAR_ECON_SCHEDULE_BACKFILL"


def backfill_enabled() -> bool:
    """Default ON; `0`/`false`/`no`/`off` turns the schedule backfill off."""
    return (os.environ.get(BACKFILL_FLAG, "1") or "1").strip().lower() not in ("0", "false", "no", "off")


def _families_on(rows) -> set:
    return {f for r in rows or () for f in [release_family((r or {}).get("event"))] if f}


def backfill_rows(days: dict, week_start: str, week_end: str, *, cover: Optional[dict] = None,
                  schedule: Optional[dict] = None) -> list[dict]:
    """Add, in place, a row for every headline release the official schedule puts on
    a day of this week when NO row of that family is anywhere in the week: not among
    the served rows, and not among every US row FMP holds (`cover`, impact-filtered
    rows included). Matching is by FAMILY, never by exact title, and across the whole
    WEEK: a provider that has the release on another day is a cross-check finding,
    not a second row. Returns what was added ({day, family, event}). Never raises.

    Row: the family's standard ET time and FMP-style title, no estimate/prior/actual
    (nothing is made up), `is_key` as FMP's own row would get, and `source` naming
    the schedule it came from (`fred-schedule`, `agency-schedule`, `fomc-schedule`).
    """
    added: list[dict] = []
    if not backfill_enabled():
        return added
    try:
        ws, we = date.fromisoformat(week_start), date.fromisoformat(week_end)
        sched = schedule if schedule is not None else official_schedule(ws, we)
        present: set = set()
        for ds, day in (days or {}).items():
            if isinstance(day, dict):
                present |= _families_on((day.get("econ") or []) + (day.get("fed") or []))
        for ds, titles in (cover or {}).items():
            if week_start <= ds <= week_end:
                present |= _families_on({"event": t} for t in titles or ())
        from api.routers.calendar import _clock_minutes, _is_key_event
        for fam_key, info in (sched.get("families") or {}).items():
            if fam_key in present:
                continue
            if any(week_start <= d <= week_end for d in info.get("uncertain") or ()):
                continue
            fam = FAMILIES[fam_key]
            src = info.get("source")
            tag = ("fred-schedule" if src == "fred" else
                   "fomc-schedule" if src == "fomc_calendar" else "agency-schedule")
            for ds in info.get("dates") or ():
                day = (days or {}).get(ds)
                if not isinstance(day, dict):
                    continue
                row = {"time": fam.time, "event": fam.event, "estimate": None, "prior": None,
                       "actual": None,
                       "is_key": fam.key_override if fam.key_override is not None
                       else _is_key_event(fam.event),
                       "source": tag, "schedule_source": SOURCE_LABELS.get(src, src)}
                rows = list(day.get("econ") or []) + [row]
                rows.sort(key=lambda r: _clock_minutes(r.get("time")))   # stable
                day["econ"] = rows
                added.append({"day": ds, "family": fam_key, "event": fam.event, "source": tag})
        if added:
            _logger.info("Calendar %s: official schedule backfilled %s", week_start,
                         ", ".join(f"{a['event']} {a['day']}" for a in added))
    except Exception as exc:  # noqa: BLE001 -- the backfill never takes the calendar down
        _logger.warning("Calendar %s: schedule backfill skipped: %s", week_start, _safe(exc))
    return added
