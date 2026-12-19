"""Second-source accuracy check for one calendar week: `GET /api/calendar/cross-check`.

The owner's ask (2026-12-05): "make sure we are checking the accuracy of the Econ
data and earnings data". The week the calendar serves (`/api/calendar?week=`) is
compared, row by row, against a source that did NOT decide it, and every
disagreement is returned as a plain-English finding. The Sunday Scans run prints
them in its report.

EARNINGS: WHICH SOURCE IS THE SECOND SOURCE, AND WHY
  Both keyed providers feed the calendar's earnings. Who decides a row:
    * current week: EarningsWhispers' schedule first, then Finnhub adds what EW
      lacks into its stated session, then FMP adds what both lack into Time TBD,
      then Finviz (`calendar._supplement_live_days`, "ONE PLACEMENT PER SYMBOL
      PER WEEK", first placement wins);
    * any other week: Finnhub first, FMP only fills a null estimate or adds a
      symbol Finnhub lacks (`calendar._build_range_week`: "Finnhub wins on
      hour/quarter/year").
  Finnhub wins every tie-break; FMP never does. So FMP (`stable/earnings-calendar`,
  one call per day, the calendar's own `_fmp_calendar_day`) is the SECOND SOURCE
  for dates and presence: its date is an opinion the calendar never let override
  a Finnhub/EW placement. FMP's stable calendar carries NO session field, so the
  BMO/AMC comparison uses Finnhub's `hour`: independent of an EW-placed row on the
  current week, and on a range week a disagreement means a later pass (Finviz,
  the TBD resolver) moved the row off Finnhub's answer, which is still worth
  naming. Sizes come from what the calendar already has: `day-metrics` (Finviz
  Elite market cap / average volume) for our rows, the same Finviz export for an
  FMP name we do not show.

ECON: our headline releases against the OFFICIAL schedule
  (`econ_release_schedule.official_schedule`: FRED's release calendar when this
  service holds a FRED key, else the agency calendars the econ service keeps, plus
  the Fed's FOMC calendar). Rows the calendar BACKFILLED from that same schedule
  are not counted as ours (they would make the check agree with itself); a
  finding says when the calendar now carries the backfilled row.

Never raises. A provider that could not answer is listed in `unreachable`, and the
checks that needed it are skipped rather than reported as clean. Cached 45 min
(10 min when something was unreachable).
"""
from __future__ import annotations

import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from api.services.cache import cache

_logger = logging.getLogger(__name__)

CACHE_TTL = 45 * 60
CACHE_TTL_PARTIAL = 10 * 60
EARNINGS_PAD_DAYS = 3          # FMP is read Fri-before to Wed-after, so a moved date is PLACED
MEANINGFUL_MC_B = 2.0          # "absent from FMP" is reported only at or above this cap…
MEANINGFUL_DOLLAR_VOL = 20e6   # …or this average daily dollar volume
BIG_MC_B = 10.0                # an FMP reporter this big missing from ours is a finding
_FINVIZ_MAX_SYMS = 800

_SESSION_WORDS = {"bmo": "before the open", "amc": "after the close", "tbd": "with the time unconfirmed"}

_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


# ── provider seams (one function each, so a test replaces exactly one) ───────

def _load_payload(monday: date) -> dict:
    """The week as /api/calendar serves it, shape-checked through the one week contract
    (`calendar_week_contract.week_days`): a malformed week raises by this reader's name, and
    `build` reports the calendar unreachable instead of comparing nothing as a quiet week."""
    from api.routers.calendar import _get_calendar_payload
    from api.services.calendar_week_contract import week_days
    payload = _get_calendar_payload(monday.isoformat()) or {}
    if payload:
        week_days(payload, reader="api.services.calendar_cross_check._load_payload")
    return payload


def _current_monday() -> date:
    from api.routers.calendar import _week_dates
    return _week_dates()[0]


def _cap_universe() -> set:
    from api.routers.calendar import _load_cap_universe
    return _load_cap_universe() or set()


def _fmp_day(day: date) -> Optional[list]:
    """FMP earnings rows for one day; None when FMP could not answer that day."""
    from api.routers.calendar import _fmp_calendar_day
    rows, _meta = _fmp_calendar_day(day)
    return rows


def _finnhub_week(start: date, end: date) -> Optional[list]:
    from api.routers.calendar import _fh_get_month
    raw = _fh_get_month(start.isoformat(), end.isoformat())
    if raw is None:
        return None
    rows = raw.get("earningsCalendar")
    return rows if isinstance(rows, list) else None


def _day_metrics(ds: str) -> Optional[dict]:
    from api.routers.calendar import get_day_metrics
    m = get_day_metrics(ds)
    return m if isinstance(m, dict) and m else None


def _finviz_caps(syms: list[str]) -> Optional[dict]:
    """{SYM: market cap in $B} from one Finviz Elite export (the export
    `day-metrics` uses). None when there is no token or the call failed."""
    import csv
    import io
    import os
    import requests
    from api.routers.calendar import _parse_finviz_mc
    token = os.environ.get("FINVIZ_API_KEY") or os.environ.get("FINVIZ_TOKEN")
    if not token:
        return None
    if not syms:
        return {}
    try:
        r = requests.get("https://elite.finviz.com/export.ashx",
                         params={"v": "152", "t": ",".join(syms[:_FINVIZ_MAX_SYMS]),
                                 "c": "1,6", "auth": token},
                         headers={"User-Agent": "Mozilla/5.0"}, timeout=20, allow_redirects=True)
    except Exception as exc:  # noqa: BLE001 -- never log the URL: it carries the token
        _logger.warning("Cross-check: Finviz caps failed: %s", type(exc).__name__)
        return None
    if not r.ok or not r.text.strip():
        return None
    out: dict[str, float] = {}
    for row in csv.DictReader(io.StringIO(r.text)):
        norm = {str(k).strip().lower(): (v or "").strip() for k, v in row.items() if k}
        sym = norm.get("ticker", "").upper()
        mc = _parse_finviz_mc(norm.get("market cap"))
        if sym and mc is not None:
            out[sym] = mc
    return out


def _official_schedule(monday: date, friday: date) -> dict:
    from api.services.econ_release_schedule import official_schedule
    return official_schedule(monday, friday)


# ── helpers ──────────────────────────────────────────────────────────────────

def _label(ds: str) -> str:
    d = date.fromisoformat(ds)
    return f"{d.strftime('%a %b')} {d.day}"


def _miss(unreachable: list, source: str, scope: str, reason: str) -> None:
    unreachable.append({"source": source, "scope": scope, "reason": reason})


def _size_text(mc_b, dollar_vol) -> str:
    if mc_b is not None:
        return f"${mc_b:,.1f}B market cap" if mc_b < 10 else f"${mc_b:,.0f}B market cap"
    return f"${dollar_vol / 1e6:,.0f}M average daily dollar volume"


def resolve_week(week: Optional[str]) -> date:
    """The Monday of `week` (any date in it), else the calendar's current week."""
    if week:
        try:
            d = date.fromisoformat(str(week)[:10])
            return d - timedelta(days=d.weekday())
        except ValueError:
            pass
    return _current_monday()


def _our_rows(days: dict) -> dict[str, dict]:
    """{sym: {day, bucket}}, first placement wins (the calendar's own rule)."""
    out: dict[str, dict] = {}
    for ds in sorted(days or {}):
        day = days[ds]
        if not isinstance(day, dict):
            continue
        for b in ("bmo", "amc", "tbd"):
            for e in day.get(b) or []:
                sym = str((e or {}).get("sym") or "").strip().upper()
                if sym and sym not in out:
                    out[sym] = {"day": ds, "bucket": b}
    return out


# ── earnings ─────────────────────────────────────────────────────────────────

def check_earnings(days: dict, monday: date, unreachable: list) -> dict:
    friday = monday + timedelta(days=4)
    week = {(monday + timedelta(days=i)).isoformat() for i in range(5)}
    ours = _our_rows(days)
    findings: list[dict] = []
    stats = {"size_unknown": 0, "fmp_days_answered": 0}

    from api.routers.calendar import _is_us_symbol
    uni = _cap_universe()

    def _keep(sym: str) -> bool:
        return sym in uni if uni else _is_us_symbol(sym)

    # FMP, one call per day (FMP truncates a multi-day range unfairly).
    first = monday - timedelta(days=EARNINGS_PAD_DAYS)
    span = [first + timedelta(days=i) for i in range(4 + 2 * EARNINGS_PAD_DAYS + 1)]
    results: dict[str, Optional[list]] = {}
    with ThreadPoolExecutor(max_workers=6, thread_name_prefix="xcheck-fmp") as pool:
        futs = {d.isoformat(): pool.submit(_fmp_day, d) for d in span}
        for ds, f in futs.items():
            try:
                results[ds] = f.result()
            except Exception as exc:  # noqa: BLE001
                _logger.warning("Cross-check: FMP %s failed: %s", ds, type(exc).__name__)
                results[ds] = None
    answered = {ds for ds, r in results.items() if r is not None}
    stats["fmp_days_answered"] = len(answered & week)
    fmp_dates: dict[str, set] = {}
    for ds, rows in results.items():
        for row in rows or []:
            sym = str((row or {}).get("symbol") or "").strip().upper()
            rd = str((row or {}).get("date") or "")[:10] or ds
            if sym and _keep(sym):
                fmp_dates.setdefault(sym, set()).add(rd)
    lo, hi = span[0].isoformat(), span[-1].isoformat()
    unanswered = sorted(ds for ds in week if ds not in answered)
    if not (answered & week):
        _miss(unreachable, "FMP earnings calendar", "earnings",
              "FMP answered for no day of this week: date and presence checks were skipped")
    elif unanswered:
        _miss(unreachable, "FMP earnings calendar", "earnings",
              "FMP did not answer for " + ", ".join(_label(d) for d in unanswered)
              + ": names on those days were not checked for presence")

    metrics_cache: dict[str, Optional[dict]] = {}

    def _size(sym: str, ds: str):
        if ds not in metrics_cache:
            try:
                metrics_cache[ds] = _day_metrics(ds)
            except Exception as exc:  # noqa: BLE001
                _logger.warning("Cross-check: day-metrics %s failed: %s", ds, type(exc).__name__)
                metrics_cache[ds] = None
        m = (metrics_cache[ds] or {}).get(sym) or {}
        mc = m.get("mc_b")
        dv = None
        if m.get("price") and m.get("avg_vol"):
            dv = float(m["price"]) * float(m["avg_vol"])
        return mc, dv

    if answered & week:
        for sym, o in sorted(ours.items(), key=lambda kv: (kv[1]["day"], kv[0])):
            theirs = fmp_dates.get(sym)
            if theirs:
                if o["day"] not in theirs:
                    near = min(theirs, key=lambda t: (abs((date.fromisoformat(t)
                                                           - date.fromisoformat(o["day"])).days), t))
                    findings.append({
                        "kind": "date_differs", "sym": sym, "day": o["day"], "source": "FMP",
                        "ours": {"day": o["day"], "session": o["bucket"]},
                        "theirs": {"day": near},
                        "text": (f"{sym}: we show {_label(o['day'])} {_SESSION_WORDS[o['bucket']]}; "
                                 f"FMP has {_label(near)}."),
                    })
            elif o["day"] in answered:
                mc, dv = _size(sym, o["day"])
                if mc is None and dv is None:
                    stats["size_unknown"] += 1
                    continue
                if (mc or 0) >= MEANINGFUL_MC_B or (dv or 0) >= MEANINGFUL_DOLLAR_VOL:
                    findings.append({
                        "kind": "absent_from_second_source", "sym": sym, "day": o["day"],
                        "source": "FMP", "mc_b": mc, "dollar_volume": dv,
                        "ours": {"day": o["day"], "session": o["bucket"]},
                        "text": (f"{sym} ({_size_text(mc, dv)}) is on our calendar for "
                                 f"{_label(o['day'])} {_SESSION_WORDS[o['bucket']]}, but FMP has "
                                 f"no report date for it between {_label(lo)} and {_label(hi)}."),
                    })

    # Session: Finnhub's `hour` (FMP has none).
    fh = None
    try:
        fh = _finnhub_week(monday, friday)
    except Exception as exc:  # noqa: BLE001
        _logger.warning("Cross-check: Finnhub failed: %s", type(exc).__name__)
    if fh is None:
        _miss(unreachable, "Finnhub earnings calendar", "earnings",
              "Finnhub did not answer: the BMO/AMC session check was skipped")
    else:
        fh_map: dict[str, tuple[str, str]] = {}
        for row in fh:
            sym = str((row or {}).get("symbol") or "").strip().upper()
            hour = str((row or {}).get("hour") or "").lower()
            ds = str((row or {}).get("date") or "")[:10]
            if sym and ds and sym not in fh_map:
                fh_map[sym] = (ds, hour)
        for sym, o in sorted(ours.items(), key=lambda kv: (kv[1]["day"], kv[0])):
            got = fh_map.get(sym)
            if (got and got[0] == o["day"] and o["bucket"] in ("bmo", "amc")
                    and got[1] in ("bmo", "amc") and got[1] != o["bucket"]):
                findings.append({
                    "kind": "session_differs", "sym": sym, "day": o["day"], "source": "Finnhub",
                    "ours": {"day": o["day"], "session": o["bucket"]},
                    "theirs": {"day": got[0], "session": got[1]},
                    "text": (f"{sym} on {_label(o['day'])}: we show it {_SESSION_WORDS[o['bucket']]}; "
                             f"Finnhub has it {_SESSION_WORDS[got[1]]}."),
                })

    # Big reporters FMP lists this week that we do not show at all.
    if answered & week:
        cands: dict[str, str] = {}
        for sym, ds_set in fmp_dates.items():
            if sym in ours:
                continue
            in_week = sorted(d for d in ds_set if d in week)
            if in_week:
                cands[sym] = in_week[0]
        caps = None
        if cands:
            try:
                caps = _finviz_caps(sorted(cands))
            except Exception as exc:  # noqa: BLE001
                _logger.warning("Cross-check: caps failed: %s", type(exc).__name__)
            if caps is None:
                _miss(unreachable, "Finviz market caps", "earnings",
                      f"no market caps for the {len(cands)} FMP-only names: "
                      "the big-reporter check was skipped")
        for sym in sorted(cands, key=lambda s: (cands[s], s)):
            mc = (caps or {}).get(sym)
            if mc is not None and mc >= BIG_MC_B:
                ds = cands[sym]
                findings.append({
                    "kind": "big_reporter_missing", "sym": sym, "day": ds, "source": "FMP",
                    "mc_b": mc, "theirs": {"day": ds},
                    "text": (f"FMP has {sym} ({_size_text(mc, None)}) reporting {_label(ds)}; "
                             f"it is not on our calendar this week."),
                })
        stats["fmp_only_names"] = len(cands)

    return {"checked": len(ours), "findings": findings, "stats": stats}


# ── econ ─────────────────────────────────────────────────────────────────────

def check_econ(days: dict, monday: date, unreachable: list, schedule: Optional[dict] = None) -> dict:
    from api.services.econ_release_schedule import FAMILIES, SOURCE_LABELS, release_family
    friday = monday + timedelta(days=4)
    week = [(monday + timedelta(days=i)).isoformat() for i in range(5)]
    sched = schedule if schedule is not None else _official_schedule(monday, friday)
    unreachable.extend(sched.get("unreachable") or [])

    ours: dict[str, set] = {}
    backfilled: set = set()
    names: dict[tuple, str] = {}
    for ds in week:
        day = (days or {}).get(ds) or {}
        for r in (day.get("econ") or []) + (day.get("fed") or []):
            fam = release_family((r or {}).get("event"))
            if not fam:
                continue
            if str(r.get("source") or "").endswith("-schedule"):
                backfilled.add((fam, ds))
                continue
            ours.setdefault(fam, set()).add(ds)
            names.setdefault((fam, ds), str(r.get("event") or ""))

    findings: list[dict] = []
    checked = 0
    for fam_key, info in sorted((sched.get("families") or {}).items()):
        fam = FAMILIES[fam_key]
        src = SOURCE_LABELS.get(info.get("source"), info.get("source"))
        unsure = [d for d in info.get("uncertain") or () if d in week]
        if unsure:
            _miss(unreachable, f"{fam.label} schedule", "econ",
                  f"{src} cannot state this week's day (a holiday week): not checked")
            continue
        checked += 1
        all_dates = sorted(info.get("dates") or [])
        official = [d for d in all_dates if d in week]
        have = ours.get(fam_key, set())
        missing = [d for d in official if d not in have]
        extra = sorted(have - set(official))
        if missing and extra:
            for d in missing:
                findings.append({
                    "kind": "release_day_mismatch", "release": fam.label, "family": fam_key, "day": d,
                    "ours": extra, "official": d, "source": src,
                    "text": (f"{fam.label}: the official schedule has it {_label(d)}; we list it "
                             f"{' and '.join(_label(x) for x in extra)}."),
                })
        elif missing:
            for d in missing:
                bf = (fam_key, d) in backfilled
                findings.append({
                    "kind": "release_missing", "release": fam.label, "family": fam_key, "day": d,
                    "official": d, "source": src, "backfilled": bf,
                    "text": (f"{fam.label} is scheduled {_label(d)} ({src}) but our provider has no row "
                             f"for it" + ("; the calendar now shows it from the official schedule, "
                                          "without estimate or prior." if bf else ".")),
                })
        elif extra:
            for d in extra:
                near = [x for x in all_dates if x not in week]
                nxt = min(near, key=lambda x: (abs((date.fromisoformat(x) - date.fromisoformat(d)).days), x)) \
                    if near else None
                findings.append({
                    "kind": "release_unscheduled", "release": fam.label, "family": fam_key, "day": d,
                    "ours": [d], "official": nxt, "source": src, "event": names.get((fam_key, d)),
                    "text": (f"We list {fam.label} ({names.get((fam_key, d))!s}) on {_label(d)}, but the "
                             f"official schedule has no {fam.label} release this week"
                             + (f" (nearest: {_label(nxt)})." if nxt else " (none within 10 days).")),
                })
    return {"checked": checked, "findings": findings,
            "schedule": {k: {"dates": [d for d in v.get("dates") or [] if d in week],
                             "source": SOURCE_LABELS.get(v.get("source"), v.get("source"))}
                         for k, v in sorted((sched.get("families") or {}).items())}}


# ── the whole check ──────────────────────────────────────────────────────────

def _empty(monday: Optional[date]) -> dict:
    return {
        "week_start": monday.isoformat() if monday else None,
        "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "earnings": {"checked": 0, "findings": []},
        "econ": {"checked": 0, "findings": []},
        "sources": {},
        "unreachable": [],
    }


SOURCES = {
    "earnings_ours": "Our calendar (/api/calendar): EarningsWhispers + Finnhub + FMP + Finviz; "
                     "Finnhub wins every tie-break",
    "earnings_second": "FMP stable/earnings-calendar, one call per day (never a tie-break winner here)",
    "earnings_session": "Finnhub /calendar/earnings hour (FMP carries no session)",
    "market_caps": "Finviz Elite export (via day-metrics for our names)",
    "econ_ours": "Our calendar's econ rows (FMP, ForexFactory as backup); schedule-backfilled rows excluded",
}


def build(monday: date) -> dict:
    out = _empty(monday)
    unreachable: list = out["unreachable"]
    out["sources"] = dict(SOURCES)
    try:
        payload = _load_payload(monday)
    except Exception as exc:  # noqa: BLE001
        _logger.warning("Cross-check: calendar payload failed: %s", type(exc).__name__)
        payload = {}
    days = payload.get("days") if isinstance(payload, dict) else None
    if not isinstance(days, dict) or not days:
        _miss(unreachable, "our calendar", "all",
              f"/api/calendar returned no days for this week (source={payload.get('source') if isinstance(payload, dict) else None})")
        days = {}
    try:
        out["earnings"] = check_earnings(days, monday, unreachable) if days else out["earnings"]
    except Exception as exc:  # noqa: BLE001
        _logger.exception("Cross-check: earnings check failed")
        _miss(unreachable, "earnings cross-check", "earnings", f"failed: {type(exc).__name__}")
    try:
        econ = check_econ(days, monday, unreachable)
        out["sources"]["econ_schedule"] = econ.pop("schedule", {})
        out["econ"] = econ
    except Exception as exc:  # noqa: BLE001
        _logger.exception("Cross-check: econ check failed")
        _miss(unreachable, "econ cross-check", "econ", f"failed: {type(exc).__name__}")
    out["checked_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    return out


def cross_check(week: Optional[str] = None, *, use_cache: bool = True) -> dict:
    """The endpoint's body. Never raises."""
    monday = None
    try:
        monday = resolve_week(week)
        ck = f"calendar_cross_check::{monday.isoformat()}"
        if use_cache:
            hit = cache.get(ck)
            if hit is not None:
                return hit
        with _locks_guard:
            lock = _locks.setdefault(ck, threading.Lock())
        with lock:
            if use_cache:
                hit = cache.get(ck)
                if hit is not None:
                    return hit
            res = build(monday)
            if use_cache:
                cache.set(ck, res, ttl=CACHE_TTL_PARTIAL if res["unreachable"] else CACHE_TTL)
            return res
    except Exception as exc:  # noqa: BLE001 -- the endpoint answers, always
        _logger.exception("Cross-check failed")
        res = _empty(monday)
        _miss(res["unreachable"], "cross-check", "all", f"failed: {type(exc).__name__}")
        return res
