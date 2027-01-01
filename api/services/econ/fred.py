"""FRED / ALFRED (the Federal Reserve Bank of St. Louis) -- a provider of the econ service, BY SERIES ID, POINT IN TIME.

⭐⭐ WHY IT EXISTS (2026-11-30). Until today FRED was RED for UCT (Phase 0, 2026-09-28: its terms prohibit storing,
caching or archiving FRED content). The owner stated on 2026-11-30 "we have approval for all data": UCT holds approval
to store and show members data from every source it pulls, FRED / ALFRED and the ICE BofA indices included. That is
the OWNER'S statement, recorded as ``licensing.OWNER_RULINGS`` and on the licensing register; every gate here reads the
row (``licensing.fred_permitted``), so removing it closes the provider at once.

WHAT IT DOES (it runs on the econ service, ``econ-ingest``; the web tier never calls FRED):

  * reads a series' every VINTAGE from ALFRED (``fred/series/observations`` with ``realtime_start=1776-07-04``,
    ``realtime_end=9999-12-31``): each row is a value for an observation date that stood from ``realtime_start``;
  * stores each vintage APPEND-ONLY in ``econ.db`` (``observation``, series ``FRED:<ID>``), placed at the END of its
    ``realtime_start`` day, New York time (``available_at``). ALFRED dates a vintage by its DAY, not its time, so the
    value is drawn from the first session AFTER that day: a vintage published that afternoon is never read on that
    day's close, and a revision is never read on any date before the day ALFRED shows it became public;
  * a series ALFRED holds no vintage history for (FRED answers "does not exist in ALFRED") is read from FRED's current
    values and placed from the instant UCT FIRST RECORDED each value (the I3 rule): its history begins the day UCT first
    recorded it, and its artifact says so (``basis: recorded``);
  * publishes one artifact per series (``econ/v1/fred/vintages/<ID>.json.gz``) and a status document, read by the web
    tier (``api/services/fred_series.py``), which serves ``/api/bars/FRED:<ID>``.

FOOTPRINT, BOUNDED: a series is fetched only when UCT's own list names it (``SERIES``) or a member's chart asked for it
(a demand marker the web tier writes, ``demand_key``); each is refreshed at most once per ``REFRESH_EVERY_S``; at most
``SERIES_PER_TICK`` series per pass, ``MAX_NEW_PER_DAY`` series new to UCT per day and ``MAX_HELD`` held in all; a
demanded series nobody asked for in ``DEMAND_TTL_S`` stops refreshing; the HTTP client keeps one request a second to
FRED (half its 120 a minute). Every request names the ids only; the key rides the query string and is redacted
everywhere (``secrets``).

REFUSED BY NAME: no key (``REFUSE_KEY``: "FRED key not configured"), no ruling (``licensing.fred_permitted``), an id
that is not FRED's shape or that FRED does not hold (``REFUSE_UNKNOWN``).
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
from datetime import date, datetime, timedelta
from typing import Any, Iterable, Optional

from . import licensing, secrets
from .model import SourceUnavailable
from .timeutil import ET

log = logging.getLogger(__name__)

PROVIDER = "fred"
NAMESPACE = "FRED"
KEY_ENV = secrets.KEY_ENV[PROVIDER]
API = "https://api.stlouisfed.org/fred"
#: ALFRED's whole real-time span (FRED's documented bounds).
REALTIME_START, REALTIME_END = "1776-07-04", "9999-12-31"
#: A FRED series id: capitals, digits and ``_`` (FRED's own ids: ``DGS10``, ``BAMLH0A0HYM2``, ``T10Y2Y``).
ID_RE = re.compile(r"^[A-Z0-9][A-Z0-9_]{0,29}$")

REFUSE_KEY = "FRED key not configured"
REFUSE_UNKNOWN = "FRED holds no series {id}"
REFUSE_SHAPE = "`{id}` is not a FRED series id (capitals, digits and _ only, at most 30)"

# ── bounds ────────────────────────────────────────────────────────────────────────────────────────────────────────────
OBS_LOOKBACK_YEARS = 20          # observations older than this are not asked for
PAGE_LIMIT = 100000              # FRED's own per-request maximum
#: ⭐ (2026-12-01) one real-time window's fetch never exceeds this many observation pages. It was 3 (300,000 rows), and
#: NFCI's ALFRED history is 312,496 rows (each weekly release revises every older week): the newest observation dates
#: (2023-08 on; ALFRED sorts by date ascending) were never read. Superseded rows are dropped as each page lands
#: (`superseded_dropped`), so the pages are read but never all held.
MAX_PAGES = 10
#: ⭐ (2026-12-01) ALFRED refuses an observations request whose real-time period holds more than 2000 vintage dates
#: ("This exceeds the maximum number of vintage dates allowed for this file type (2000)", HTTP 400): DGS10 holds 5160,
#: DFF 5175. A read is split into real-time windows of at most this many vintage dates (`realtime_windows`), a margin
#: under FRED's 2000.
MAX_VINTAGE_DATES = 1800
VINTAGE_DATES_LIMIT = 10000      # FRED's own per-request maximum for `series/vintagedates`
#: ⭐ (2026-12-01) a series whose state predates this read version is read once more from ALFRED's first vintage: the
#: first reads were cut at 300,000 rows (NFCI), and the store must hold every vintage a reader uses.
READ_VERSION = 2
MAX_HELD = 150                   # series UCT holds in all
MAX_NEW_PER_DAY = 40             # series new to UCT in one New York day
SERIES_PER_TICK = 4              # series refreshed in one pass of the service loop
REFRESH_EVERY_S = 20 * 3600      # a held series is refreshed at most this often (a daily refresh)
RETRY_AFTER_FAILURE_S = 3600     # a failed fetch is retried no sooner than this
DEMAND_TTL_S = 30 * 86400        # a demanded series nobody asked for in this long stops refreshing
INCREMENT_OVERLAP_DAYS = 3       # a refresh re-reads vintages from this many days before the last one
EVERY_S = 300                    # the service loop runs this provider at most this often

#: ⭐ UCT'S OWN LIST (refreshed daily whether or not a chart asked): id -> (FRED frequency code, the member's words).
#: Each id here is in the formula data vocabulary (`formula_data_reads_uct.py` writes it), read as
#: ``sym('FRED:<ID>', close)``. Adding an id here (then ``python -m api.services.formula_data_reads_uct --write``) is
#: how a series joins it. ⛔ Words must not name a family `definition_conversation.DATA_GAPS` calls missing.
SERIES: dict[str, tuple[str, str]] = {
    "BAMLH0A0HYM2": ("D", "the ICE BofA US High Yield Index option-adjusted spread (the high-yield credit spread), percent"),
    "BAMLC0A0CM": ("D", "the ICE BofA US Corporate Index option-adjusted spread (the investment-grade credit spread), percent"),
    "BAMLH0A3HYC": ("D", "the ICE BofA CCC and lower US High Yield Index option-adjusted spread, percent"),
    "T10Y2Y": ("D", "the 10-year Treasury constant-maturity yield less the 2-year, percentage points"),
    "T10Y3M": ("D", "the 10-year Treasury constant-maturity yield less the 3-month, percentage points"),
    "DGS10": ("D", "the 10-year Treasury constant-maturity yield, percent"),
    "DGS2": ("D", "the 2-year Treasury constant-maturity yield, percent"),
    "DGS3MO": ("D", "the 3-month Treasury constant-maturity yield, percent"),
    "DFII10": ("D", "the 10-year Treasury inflation-indexed (real) yield, percent"),
    "T10YIE": ("D", "the 10-year breakeven inflation rate, percent"),
    "DFF": ("D", "the effective federal funds rate (daily), percent"),
    "SOFR": ("D", "the Secured Overnight Financing Rate, percent"),
    "DTWEXBGS": ("D", "the nominal broad US dollar index"),
    "RRPONTSYD": ("D", "overnight reverse repurchase agreements at the Fed, billions of dollars"),
    "NFCI": ("W", "the Chicago Fed National Financial Conditions Index"),
    "STLFSI4": ("W", "the St. Louis Fed Financial Stress Index"),
    "WALCL": ("W", "the Federal Reserve's total assets, millions of dollars"),
    "MORTGAGE30US": ("W", "the 30-year fixed mortgage rate average, percent"),
    "M2SL": ("M", "the M2 money stock, billions of dollars"),
    # ⭐ (2026-12-27) named by members' scripts (`app/src/components/chart/engine/pineEconomy.js`)
    "M2": ("W", "the M2 money stock, weekly, billions of dollars"),
    "M1SL": ("M", "the M1 money stock, billions of dollars"),
    "WTREGEN": ("W", "the Treasury's cash account at the Fed (weekly average)"),
    "WRESBAL": ("W", "bank reserves held at the Fed (weekly average)"),
    "CPIAUCSL": ("M", "the consumer price index (CPI), seasonally adjusted"),
    "UNRATE": ("M", "the unemployment rate, percent"),
    # ⭐ (2026-12-31) the reading itself, as published each month: a program that worked it out from three months of releases drew nothing
    "SAHMREALTIME": ("M", "the Sahm rule recession indicator, percentage points"),
    "FEDFUNDS": ("M", "the month's average effective federal funds rate, percent"),
    "DCOILWTICO": ("D", "the WTI crude oil spot price, dollars a barrel"),
    # ⭐⭐ LANE D2 (2026-12-01) the economic series members see under Economic whose UCT history is an L-class backfill
    # (latest revised values, never a formula read): the same series from ALFRED's vintages, as each was published
    "GDP": ("Q", "nominal GDP (gross domestic product), billions of dollars, annual rate"),
    "GDPC1": ("Q", "real GDP, billions of chained dollars, annual rate"),
    "PAYEMS": ("M", "nonfarm payrolls (NFP), thousands"),
    "PCEPI": ("M", "the PCE price index (inflation)"),
    "PCEPILFE": ("M", "the core PCE price index"),
    "PCE": ("M", "personal consumption expenditures (consumer spending), billions"),
    "PPIFIS": ("M", "the producer price index (PPI), final demand"),
    "RSAFS": ("M", "retail sales (retail trade and food services), millions of dollars"),
    "JTSJOL": ("M", "JOLTS job openings, thousands"),
    "GACDISA066MSFRBNY": ("M", "the Empire State manufacturing survey (NY Fed, a regional PMI; ISM is not licensed)"),
}
#: (2026-12-27) held because members' scripts name them: a turn is handed one when its words point at it, not on every turn
#: (`definition_conversation.data_turn_notes`, whose size is bounded)
BY_WORDS = frozenset({"M2", "M1SL", "WTREGEN", "WRESBAL", "CPIAUCSL", "UNRATE", "SAHMREALTIME", "FEDFUNDS", "DCOILWTICO"})

#: Read as `SERIES` is, but not offered to formulas by name: the numbers the registry reads at the agencies, held for the days
#: an agency's own stop arriving (`api/services/econ_standin.py`; the Labor Department's claims pages answer 403 to this service).
BACKUPS = ("DFEDTARU", "DFEDTARL", "ICSA", "IC4WSA")

#: Days a value stands with no newer one before it is late, by FRED frequency (`data_freshness.member_due`'s cadence).
FREQ_DAYS = {"D": 1, "W": 8, "BW": 15, "M": 38, "Q": 100, "SA": 190, "A": 380}


# ── ids and keys ──────────────────────────────────────────────────────────────────────────────────────────────────────
def clean_id(value: Any) -> Optional[str]:
    """``'dgs10'`` / ``'FRED:DGS10'`` -> ``'DGS10'``; anything not FRED's shape -> None."""
    s = str(value or "").strip().upper()
    if s.startswith(NAMESPACE + ":"):
        s = s[len(NAMESPACE) + 1:]
    return s if ID_RE.match(s) else None


def store_id(series_id: str) -> str:
    """The econ store's series id for a FRED series (its own namespace: never a registry symbol)."""
    return f"{NAMESPACE}:{series_id}"


def key() -> Optional[str]:
    return secrets.provider_key(PROVIDER)


def key_configured() -> bool:
    return key() is not None


# ── artifacts ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def _prefix() -> str:
    from .publish import PREFIX
    return f"{PREFIX}/fred"


def vintages_key(series_id: str) -> str:
    return f"{_prefix()}/vintages/{series_id}.json.gz"


def status_key() -> str:
    return f"{_prefix()}/status.json"


def demand_prefix() -> str:
    return f"{_prefix()}/demand/"


def demand_key(series_id: str) -> str:
    return f"{demand_prefix()}{series_id}.json"


# ── placement (pure) ──────────────────────────────────────────────────────────────────────────────────────────────────
def end_of_day_et(day: str) -> int:
    """The last second of ``day`` in New York: where a vintage ALFRED dates by its day alone is placed."""
    d = date.fromisoformat(str(day)[:10])
    return int(datetime(d.year, d.month, d.day, 23, 59, 59, tzinfo=ET).timestamp())


def _months_after(d: date, n: int) -> date:
    y, m = divmod(d.month - 1 + n, 12)
    return date(d.year + y, m + 1, 1)


def period_of(obs_date: str, freq: str) -> tuple[str, str]:
    """(period_start, period_end) of a FRED observation date. FRED dates a daily value by its day, a weekly one by the
    week's END (``Weekly, Ending Friday``), and monthly and longer ones by the period's FIRST day."""
    d = date.fromisoformat(str(obs_date)[:10])
    f = (freq or "D").upper()
    if f == "W":
        return (d - timedelta(days=6)).isoformat(), d.isoformat()
    if f == "BW":
        return (d - timedelta(days=13)).isoformat(), d.isoformat()
    months = {"M": 1, "Q": 3, "SA": 6, "A": 12}.get(f)
    if months:
        return d.isoformat(), (_months_after(d, months) - timedelta(days=1)).isoformat()
    return d.isoformat(), d.isoformat()


def _value(raw: Any) -> Optional[float]:
    """FRED writes a missing value as ``.``: None (a gap), never 0."""
    s = str(raw if raw is not None else "").strip()
    if s in ("", "."):
        return None
    try:
        v = float(s)
    except ValueError:
        return None
    return v if v == v and v not in (float("inf"), float("-inf")) else None


def alfred_vintages(observations: Iterable[dict], freq: str) -> list[dict]:
    """ALFRED's rows as vintages ``{ps, pe, v, t, day}``: each value placed at the end of the day its vintage began
    (``realtime_start``), oldest first. A row whose day cannot be read is dropped, never guessed."""
    out = []
    for o in observations or []:
        if not isinstance(o, dict):
            continue
        try:
            ps, pe = period_of(o["date"], freq)
            t = end_of_day_et(o["realtime_start"])
        except (KeyError, TypeError, ValueError):
            continue
        out.append({"ps": ps, "pe": pe, "v": _value(o.get("value")), "t": t, "day": str(o["realtime_start"])[:10]})
    out.sort(key=lambda r: (r["t"], r["ps"]))
    return out


def recorded_vintages(observations: Iterable[dict], freq: str, now: int) -> list[dict]:
    """FRED's CURRENT values (a series with no vintage history), each placed at ``now``: the instant UCT recorded it."""
    out: dict[str, dict] = {}
    day = datetime.fromtimestamp(now, ET).date().isoformat()
    for o in observations or []:
        if not isinstance(o, dict):
            continue
        try:
            ps, pe = period_of(o["date"], freq)
        except (KeyError, TypeError, ValueError):
            continue
        out[ps] = {"ps": ps, "pe": pe, "v": _value(o.get("value")), "t": int(now), "day": day}   # one per period
    return [out[k] for k in sorted(out)]


def _same(a: Optional[float], b: Optional[float]) -> bool:
    return (a is None and b is None) or (a is not None and b is not None and float(a) == float(b))


def new_vintages(stored: Iterable, fetched: Iterable[dict]) -> list[dict]:
    """The fetched vintages that are NEW: for each period, a value differing from the one in force at its own instant.

    ``stored``: the store's rows (``ObsRow``: period_start, value, available_at). A re-read of a vintage already held is
    a no-op, and so is a row ALFRED CLIPPED to an incremental read's ``realtime_start`` (its true start was earlier; its
    value is the one already held). A row whose value differs is appended at its own instant: never moved earlier."""
    by_p: dict[str, list[tuple[int, Optional[float]]]] = {}
    for r in stored or []:
        by_p.setdefault(r.period_start, []).append((int(r.available_at), r.value))
    out = []
    for f in sorted(fetched, key=lambda r: (r["t"], r["ps"])):
        hist = by_p.setdefault(f["ps"], [])
        before = [x for x in hist if x[0] <= f["t"]]
        cur = max(before, key=lambda x: x[0])[1] if before else None
        if before and _same(cur, f["v"]):
            continue
        # a period's first vintage may be "no value" ('.'): it is KEPT, a gap on the session it became known (the
        # newest period then had no value), never the older period's value carried across it
        hist.append((f["t"], f["v"]))
        out.append(f)
    return out


# ── the fetch ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def superseded_dropped(rows: Iterable[dict]) -> list[dict]:
    """ALFRED's raw rows less every row NO reader can use: a row is dropped when a NEWER observation date already had a
    vintage on an EARLIER day (``realtime_start``). The web tier reads a FRED series as the newest period known on each
    day (`pine_financial_econ.econ_points`: "a revision of an older period is not the series' value on that day"), so
    such a row is never read; keeping it is what made NFCI 312,496 rows for ~1,000 weeks. Order-free; a row is never
    moved, re-valued or re-dated, and a gap ('.') is kept or dropped by the same rule as a value."""
    rows = [r for r in rows if isinstance(r, dict) and r.get("date") and r.get("realtime_start")]
    first: dict[str, str] = {}
    for r in rows:
        d, rs = str(r["date"])[:10], str(r["realtime_start"])[:10]
        if d not in first or rs < first[d]:
            first[d] = rs
    # newer[d]: the earliest vintage day of any observation date strictly after d
    newer: dict[str, Optional[str]] = {}
    m: Optional[str] = None
    for d in sorted(first, reverse=True):
        newer[d] = m
        if m is None or first[d] < m:
            m = first[d]
    out = []
    for r in rows:
        bar = newer[str(r["date"])[:10]]
        if bar is None or str(r["realtime_start"])[:10] <= bar:
            out.append(r)
    return out


def newest_only(stored: Iterable, fetched: list[dict]) -> list[dict]:
    """The fetched vintages ``{ps, t, ...}`` a reader can use AGAINST WHAT THE STORE HOLDS: one is dropped when a newer
    period was already known at an earlier instant (stored or fetched): `superseded_dropped`'s rule at the store's
    instants, so an incremental read of an old period's revision appends nothing no reader reads."""
    best: dict[int, str] = {}
    pts = [(int(r.available_at), str(r.period_start)) for r in stored or []]
    pts += [(int(f["t"]), str(f["ps"])) for f in fetched]
    for t, ps in pts:
        if t not in best or ps > best[t]:
            best[t] = ps
    before: dict[int, str] = {}
    m = ""
    for t in sorted(best):
        before[t] = m
        m = max(m, best[t])
    return [f for f in fetched if str(f["ps"]) >= before[int(f["t"])]]


def realtime_windows(since: str, vintage_dates: Iterable[str], per: Optional[int] = None) -> list[tuple[str, str]]:
    """``[(realtime_start, realtime_end)]`` covering ``since`` .. ``REALTIME_END``, each holding at most ``per`` of the
    series' vintage dates (ALFRED's 2000 limit). None known -> the one window (ALFRED answers it, or says the series has
    no vintages). A row spanning a boundary is CLIPPED by ALFRED to the later window's start: its value is the one
    already in force, so `new_vintages` appends nothing for it."""
    per = int(per or MAX_VINTAGE_DATES)
    vds = sorted({str(v)[:10] for v in vintage_dates or [] if str(v)[:10] >= since})
    if len(vds) <= per:
        return [(since, REALTIME_END)]
    out = []
    for i in range(0, len(vds), per):
        start = since if i == 0 else vds[i]
        end = ((date.fromisoformat(vds[i + per]) - timedelta(days=1)).isoformat() if i + per < len(vds)
               else REALTIME_END)
        out.append((start, end))
    return out


class FredUnknown(LookupError):
    """FRED holds no series of this id."""


class NoVintages(LookupError):
    """ALFRED holds no vintage history of this series (FRED's current values only)."""


def _error_message(resp) -> str:
    try:
        doc = resp.json()
    except Exception:  # noqa: BLE001 -- an unreadable error body is just the status
        return ""
    return str((doc or {}).get("error_message") or "") if isinstance(doc, dict) else ""


def _get(http, path: str, params: dict, k: str) -> dict:
    resp = http.get(f"{API}/{path}", params={**params, "api_key": k, "file_type": "json"})
    if resp.status >= 400:
        said = _error_message(resp)
        msg = said.lower()
        if resp.status == 400 and "does not exist in alfred" in msg:
            raise NoVintages(params.get("series_id"))
        if resp.status == 400 and "does not exist" in msg:
            raise FredUnknown(params.get("series_id"))
        if said:
            # ⭐ (2026-12-01) FRED's own words name the reason ("... exceeds the maximum number of vintage dates ...");
            # the pass log and the status document carry them, redacted, never the request URL (it holds the key)
            raise SourceUnavailable(f"FRED {path} {params.get('series_id')}: HTTP {resp.status}: "
                                    f"{secrets.redact(' '.join(said.split()))[:300]}")
    resp.raise_for_status()
    try:
        doc = resp.json()
    except ValueError:
        raise SourceUnavailable(f"FRED {path}: the answer is not JSON") from None
    if not isinstance(doc, dict):
        raise SourceUnavailable(f"FRED {path}: the answer is not an object")
    return doc


def fetch_meta(http, k: str, series_id: str) -> dict:
    doc = _get(http, "series", {"series_id": series_id}, k)
    rows = doc.get("seriess") or []
    if not rows:
        raise FredUnknown(series_id)
    s = rows[0]
    return {"id": series_id, "title": str(s.get("title") or series_id)[:200],
            "frequency": str(s.get("frequency_short") or "D").upper()[:3],
            "units": str(s.get("units") or "")[:120],
            "seasonal": str(s.get("seasonal_adjustment_short") or "")[:8],
            "lastUpdated": str(s.get("last_updated") or "")[:32]}


def fetch_vintage_dates(http, k: str, series_id: str, since: str) -> list[str]:
    """ALFRED's vintage dates of the series from ``since`` (paged)."""
    out: list[str] = []
    for page in range(MAX_PAGES):
        doc = _get(http, "series/vintagedates", {"series_id": series_id, "realtime_start": since,
                                                 "realtime_end": REALTIME_END, "limit": VINTAGE_DATES_LIMIT,
                                                 "offset": page * VINTAGE_DATES_LIMIT}, k)
        got = [str(v) for v in (doc.get("vintage_dates") or []) if v]
        out.extend(got)
        if len(got) < VINTAGE_DATES_LIMIT or len(out) >= int(doc.get("count") or 0):
            break
    return out


def _read_window(http, k: str, params: dict, series_id: str) -> list[dict]:
    kept: list[dict] = []
    seen = 0
    for page in range(MAX_PAGES):
        doc = _get(http, "series/observations", {**params, "offset": page * PAGE_LIMIT}, k)
        rows = [r for r in (doc.get("observations") or []) if isinstance(r, dict)]
        seen += len(rows)
        kept = superseded_dropped(kept + rows)          # a window's pages are never all held at once
        if len(rows) < PAGE_LIMIT or seen >= int(doc.get("count") or 0):
            return kept
    log.warning("econ.fred: %s real-time %s..%s holds more than %d rows; the observation dates past them are not "
                "read", series_id, params.get("realtime_start"), params.get("realtime_end"), MAX_PAGES * PAGE_LIMIT)
    return kept


def fetch_observations(http, k: str, series_id: str, *, realtime_start: Optional[str], obs_start: str) -> list[dict]:
    """Every observation row a reader can use (paged, at most ``MAX_PAGES`` a window; superseded rows dropped). With
    ``realtime_start`` the read is split into real-time windows of at most ``MAX_VINTAGE_DATES`` vintage dates
    (ALFRED's limit); ``realtime_start`` None reads FRED's current values."""
    params = {"series_id": series_id, "observation_start": obs_start, "limit": PAGE_LIMIT}
    if realtime_start is None:
        return _read_window(http, k, params, series_id)
    out: list[dict] = []
    for lo, hi in realtime_windows(realtime_start, fetch_vintage_dates(http, k, series_id, realtime_start)):
        got = _read_window(http, k, {**params, "realtime_start": lo, "realtime_end": hi}, series_id)
        out = superseded_dropped(out + got)
    return out


# ── state (a small JSON beside econ.db; written whole, then moved into place) ─────────────────────────────────────────
class State:
    def __init__(self, path: Optional[str]):
        self.path = path
        self.doc: dict = {"series": {}, "unknown": {}, "new": {"day": None, "n": 0}}
        if path and os.path.exists(path):
            try:
                with open(path, encoding="utf-8") as f:
                    got = json.load(f)
                if isinstance(got, dict):
                    self.doc.update({k: got[k] for k in ("series", "unknown", "new") if isinstance(got.get(k), dict)})
            except (OSError, ValueError):
                log.warning("econ.fred: state file unreadable; starting from the store")

    def save(self) -> None:
        if not self.path:
            return
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.doc, f, sort_keys=True)
        os.replace(tmp, self.path)

    def series(self, sid: str) -> dict:
        return self.doc["series"].setdefault(sid, {})


def state_path(store) -> Optional[str]:
    p = getattr(store, "path", None)
    if not p or p == ":memory:":
        return None
    return os.path.join(os.path.dirname(os.path.abspath(p)), "fred_state.json")


# ── demand ────────────────────────────────────────────────────────────────────────────────────────────────────────────
def demanded(local_root: Optional[str], r2: bool, now: int) -> dict[str, int]:
    """``{id: asked_at}`` the web tier asked for (bounded; an id not FRED's shape is ignored)."""
    out: dict[str, int] = {}
    keys: list[str] = []
    if local_root:
        d = os.path.join(local_root, *demand_prefix().strip("/").split("/"))
        if os.path.isdir(d):
            keys += [demand_prefix() + n for n in sorted(os.listdir(d))[:1000] if n.endswith(".json")]
    if r2:
        from api.services import data_sync
        keys += data_sync.list_keys(demand_prefix(), limit=1000)
    for k in keys:
        sid = clean_id(k[len(demand_prefix()):-len(".json")])
        if sid:
            out[sid] = int(now)
    return out


def record_demand(series_id: str, now: Optional[float] = None, *, local_root: Optional[str] = None,
                  r2: Optional[bool] = None) -> bool:
    """Write the marker that asks the econ service for ``series_id`` (the web tier's only write)."""
    from . import publish as P
    sid = clean_id(series_id)
    if not sid:
        return False
    body = json.dumps({"id": sid, "at": int(now if now is not None else time.time())}).encode()
    wrote = False
    for _name, _read, write in P._targets(local_root, r2):
        wrote = bool(write(demand_key(sid), body, "application/json")) or wrote
    return wrote


# ── one series ────────────────────────────────────────────────────────────────────────────────────────────────────────
def _obs_start(now: int) -> str:
    d = datetime.fromtimestamp(now, ET).date()
    return date(d.year - OBS_LOOKBACK_YEARS, 1, 1).isoformat()


def refresh_one(store, http, k: str, sid: str, st: dict, now: int) -> dict:
    """Fetch, diff and append one series' vintages. Returns ``{written, basis}``; raises FredUnknown/SourceUnavailable."""
    meta = fetch_meta(http, k, sid)
    freq = meta["frequency"]
    acq = store.record_acquisition(PROVIDER, f"fred:observations:{sid}", started_at=now)
    basis = st.get("basis") or "vintage"
    try:
        if basis == "vintage":
            since = REALTIME_START
            if st.get("lastVintageDay") and int(st.get("readVersion") or 0) >= READ_VERSION:
                since = (date.fromisoformat(st["lastVintageDay"]) - timedelta(days=INCREMENT_OVERLAP_DAYS)).isoformat()
            try:
                rows = alfred_vintages(fetch_observations(http, k, sid, realtime_start=since,
                                                          obs_start=_obs_start(now)), freq)
            except NoVintages:
                basis = "recorded"
        if basis == "recorded":
            rows = recorded_vintages(fetch_observations(http, k, sid, realtime_start=None,
                                                        obs_start=_obs_start(now)), freq, now)
    except Exception as e:  # noqa: BLE001 -- recorded on the acquisition, then raised
        store.finish_acquisition(acq, outcome="error", error=secrets.safe_exc(e), finished_at=int(time.time()))
        raise
    held = store.vintages(store_id(sid))
    fresh = new_vintages(held, newest_only(held, rows))
    appended = []
    for r in fresh:
        rid = store.upsert_release(f"fred:{sid}:{r['t']}", None, "backfill" if r["t"] < now - 2 * 86400 else "live",
                                   scheduled_at=r["t"], acq_id=acq)
        method = "rule" if basis == "vintage" else "detected"
        appended.append((r["ps"], r["pe"], r["v"], "", r["t"], method, "V", acq, None, rid))
    n = store.append_vintages(store_id(sid), appended, now=now) if appended else 0
    store.finish_acquisition(acq, outcome="ok", finished_at=int(time.time()))
    st.update({"basis": basis, "meta": meta, "lastRefresh": now, "error": None, "failedAt": None})
    if basis == "vintage" and rows:
        st["lastVintageDay"] = max(r["day"] for r in rows)
    if basis == "vintage":
        st["readVersion"] = READ_VERSION
    if basis == "recorded" and not st.get("recordedFrom"):
        st["recordedFrom"] = datetime.fromtimestamp(now, ET).date().isoformat()
    return {"written": n, "basis": basis}


def build_doc(store, sid: str, st: dict) -> dict:
    """The artifact the web tier reads: every stored vintage (``publish.VINTAGE_COLUMNS``) plus the series' words."""
    from .publish import ARTIFACT_FORMAT, VINTAGE_COLUMNS
    rows = [[o.period_start, o.period_end, int(o.available_at), o.value, o.pit_class, int(o.release_id)]
            for o in store.vintages(store_id(sid))]
    meta = dict(st.get("meta") or {})
    meta.update({"basis": st.get("basis") or "vintage", "recordedFrom": st.get("recordedFrom"),
                 "notice": licensing.FRED_NOTICE, "sourceUrl": f"https://fred.stlouisfed.org/series/{sid}",
                 "ruling": licensing.OWNER_RULING_ALL_DATA})
    return {"v": ARTIFACT_FORMAT, "id": sid, "ticker": store_id(sid), "meta": meta,
            "columns": list(VINTAGE_COLUMNS), "rows": rows}


def publish_series(store, sid: str, st: dict, *, local_root=None, r2=None) -> dict:
    from . import publish as P
    return P._publish_doc(vintages_key(sid), build_doc(store, sid, st), gz=True, local_root=local_root, r2=r2)


def status_doc(state: State, *, keyed: bool, permitted: tuple[bool, str], now: int) -> dict:
    held = sorted(s for s, v in state.doc["series"].items() if v.get("lastRefresh"))
    return {"v": 1, "generatedAt": int(now), "keyConfigured": bool(keyed),
            "why": None if keyed and permitted[0] else (REFUSE_KEY if not keyed else permitted[1]),
            "held": held, "unknown": sorted(state.doc["unknown"])[:500],
            "failed": {s: v.get("error") for s, v in sorted(state.doc["series"].items()) if v.get("error")},
            "notice": licensing.FRED_NOTICE}


# ── the pass ──────────────────────────────────────────────────────────────────────────────────────────────────────────
def due(state: State, wanted: dict[str, int], now: int) -> list[str]:
    """The series to refresh now, never-held first, within ``SERIES_PER_TICK``, ``MAX_NEW_PER_DAY`` and ``MAX_HELD``."""
    day = datetime.fromtimestamp(now, ET).date().isoformat()
    if state.doc["new"].get("day") != day:
        state.doc["new"] = {"day": day, "n": 0}
    held = {s for s, v in state.doc["series"].items() if v.get("lastRefresh")}
    new_room = max(0, min(MAX_NEW_PER_DAY - int(state.doc["new"]["n"]), MAX_HELD - len(held)))
    fresh, old = [], []
    for sid in sorted(wanted):
        if sid in state.doc["unknown"]:
            continue
        v = state.doc["series"].get(sid) or {}
        if v.get("failedAt") and now - int(v["failedAt"]) < RETRY_AFTER_FAILURE_S:
            continue
        if not v.get("lastRefresh"):
            fresh.append(sid)
        elif now - int(v["lastRefresh"]) >= REFRESH_EVERY_S:
            old.append((int(v["lastRefresh"]), sid))
    picked = fresh[:new_room] + [s for _t, s in sorted(old)]
    return picked[:SERIES_PER_TICK]


def run(store, http, now: Optional[int] = None, *, publish: bool = True, local_root: Optional[str] = None,
        r2: Optional[bool] = None, extra: Optional[Iterable[str]] = None) -> dict:
    """ONE pass of the provider (the econ service calls it every ``EVERY_S``). Never raises."""
    from . import publish as P
    now = int(time.time()) if now is None else int(now)
    state = State(state_path(store))
    permitted = licensing.fred_permitted()
    k = key()
    use_r2 = P.r2_enabled() if r2 is None else bool(r2)
    root = local_root if local_root is not None else P.artifact_dir()
    out: dict = {"status": "ok", "refreshed": [], "failed": {}}
    if not permitted[0] or k is None:
        out["status"] = "refused"
        out["why"] = permitted[1] if not permitted[0] else REFUSE_KEY
    else:
        wanted = {s: now for s in (*SERIES, *BACKUPS)}
        try:
            asked = demanded(root, use_r2, now)
        except Exception as e:  # noqa: BLE001 -- a failed listing refreshes UCT's own list only
            log.warning("econ.fred: demand listing failed: %s", secrets.safe_exc(e))
            asked = {}
        for s in list(extra or []):
            if clean_id(s):
                asked[clean_id(s)] = now
        for sid, at in asked.items():
            v = state.series(sid)
            v["askedAt"] = max(int(v.get("askedAt") or 0), int(at))
        for sid, v in state.doc["series"].items():
            if sid not in wanted and v.get("askedAt") and now - int(v["askedAt"]) <= DEMAND_TTL_S:
                wanted.setdefault(sid, int(v["askedAt"]))
        for sid in due(state, wanted, now):
            st = state.series(sid)
            ok, why = licensing.fred_permitted(sid)
            if not ok:
                st.update({"error": why, "failedAt": now})
                out["failed"][sid] = why
                continue
            was_new = not st.get("lastRefresh")
            try:
                got = refresh_one(store, http, k, sid, st, now)
            except FredUnknown:
                state.doc["unknown"][sid] = now
                out["failed"][sid] = REFUSE_UNKNOWN.format(id=sid)
                continue
            except Exception as e:  # noqa: BLE001 -- one series failing never stops the others
                st.update({"error": secrets.safe_exc(e), "failedAt": now})
                out["failed"][sid] = st["error"]
                continue
            if was_new:
                state.doc["new"]["n"] = int(state.doc["new"]["n"]) + 1
            out["refreshed"].append({"id": sid, **got})
            if publish:
                try:
                    publish_series(store, sid, st, local_root=root, r2=use_r2)
                except Exception as e:  # noqa: BLE001 -- the next pass publishes it again
                    log.warning("econ.fred: publish %s failed: %s", sid, secrets.safe_exc(e))
    try:
        state.save()
    except OSError as e:
        log.warning("econ.fred: state not saved: %s", secrets.safe_exc(e))
    if publish:
        try:
            P._publish_doc(status_key(), status_doc(state, keyed=k is not None, permitted=permitted, now=now),
                           gz=False, local_root=root, r2=use_r2)
        except Exception as e:  # noqa: BLE001
            log.warning("econ.fred: status publish failed: %s", secrets.safe_exc(e))
    return out


def safe_run(*a, **kw) -> dict:
    try:
        return run(*a, **kw)
    except Exception as e:  # noqa: BLE001 -- the econ loop never dies of FRED
        log.error("econ.fred: pass failed: %s", secrets.safe_exc(e))
        return {"status": "error", "error": secrets.safe_exc(e)}


def release_dates(start: date, end: date, *, key: str, get) -> list[dict]:
    """`fred/releases/dates` rows in [start, end] (no-data, future dates included), for the calendar's official
    schedule (`econ_release_schedule`). `get(url, params) -> bytes` is the caller's HTTP leg (it raises on a non-200
    and never puts the URL, which carries the key, in its error). Raises on an answer without `release_dates`."""
    rows: list[dict] = []
    offset = 0
    for _ in range(5):                     # 5 x 1000 rows: far beyond any 4-week window
        doc = json.loads(get(API + "/releases/dates", {
            "api_key": key, "file_type": "json",
            "realtime_start": start.isoformat(), "realtime_end": end.isoformat(),
            "include_release_dates_with_no_data": "true",
            "order_by": "release_date", "sort_order": "asc",
            "limit": 1000, "offset": offset,
        }))
        page = doc.get("release_dates")
        if not isinstance(page, list):
            raise RuntimeError("FRED answered without release_dates")
        rows.extend(r for r in page if isinstance(r, dict))
        count = int(doc.get("count") or 0)
        offset += len(page)
        if not page or offset >= count:
            break
    return rows
