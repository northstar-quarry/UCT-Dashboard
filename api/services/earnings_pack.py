"""The Earnings Pack: every company's earnings record, built overnight, checked, and published
for the browser to hold, so an earnings table is a memory read and never a wait.

WHAT IT CARRIES. The exact `/api/earnings-intel/{sym}` payload (`earnings_intel._build`), packed
(`encode`) and unpacked to the same payload on the device. Nothing here computes an earnings
number: one builder, one answer, two ways to receive it.

WHERE IT RUNS. web's jobs process (`jobs_split`), beside the store the tables themselves read, so
the pack and the server are one answer. It uploads to R2 (`earningspack/latest.json` +
`earningspack/<version>/<NNN>.json.gz`). EARNINGS_PACK_ENABLED=0 stops it.

⛔ A BAD NIGHT NEVER REPLACES GOOD DATA. A record that fails `defects` is not published: the
company keeps its last good one. A pack that lost more than a tenth of its companies is refused
whole. `latest.json` is written last, so no reader is pointed at a shard that is not there.

⛔ VENDOR BANDWIDTH. FMP cut this account off once (150 GB in 30 days, 2026-11-13), so a night
never rebuilds every company: only the missing, the ones around a report, and the oldest few
(`_due`), at a fixed pace. It works in passes of PASS_MAX and publishes after each, so a web
restart loses one pass at most and the first companies are on devices within minutes.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import math
import os
import threading
import time
import zlib
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

PREFIX = "earningspack"
FORMAT = 1
NUM_SHARDS = 16
PACK_QUARTERS = 12

_GOOD = "earnings_pack_good"         # the last record of a company that passed `defects`
_NONE = "earnings_pack_none"         # asked, and the vendors hold nothing: not asked again for a while
_NONE_DAYS_MAX = 14                  # 1, 2, 4, 8 days, then this: one bad night must not shelve a company
_AROUND_DAYS = 4                     # a report this near (either side) rebuilds nightly
_REFRESH_DAYS = 6                    # everything else, at least this often
_HALF_BUDGET_S = 300                 # six-month releases read a night (a few dozen quiet companies)
_FOREIGN_BUDGET_S = 4 * 3600         # one sitting of the foreign filers' 6-K read, beside the rebuilds
_PRESS_BUDGET_S = 1500               # the company releases read a night (the SEC client paces itself)
# A record that still carries figures from a source the record no longer uses
# (Yahoo is unlicensed, T-73) is rebuilt at once, ahead of the routine refresh,
# while its old copy keeps serving. A kind bump would do it by emptying the pack.
_RETIRED_SOURCES = ("yfinance", "Yahoo")


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except ValueError:
        return default


PASS_MAX = _int_env("EARNINGS_PACK_PASS_MAX", 300)
PASS_S = _int_env("EARNINGS_PACK_PASS_S", 420)
PACE_S = _int_env("EARNINGS_PACK_PACE_MS", 1200) / 1000.0
SHED_WAIT_S = 15
MIN_COMPANIES = _int_env("EARNINGS_PACK_MIN", 200)
SHRINK_FLOOR = 0.9
_START_MIN = 18 * 60                 # 18:00 ET: after the close and the evening's reports
_POLL_S = 900


class EarningsPackError(Exception):
    """This build is not fit to publish."""


# ── which companies ─────────────────────────────────────────────────────────
#: Massive's raw types of a company that can report: common, ADR, NY registry, ordinary, GDR.
COMPANY_TYPES = frozenset({"CS", "ADRC", "NYRS", "OS", "GDR"})
# v2: app symbols (BRK-B, not the vendor's BRK.B, which no table asks for).
_UNIVERSE_KIND, _UNIVERSE_KEY, _UNIVERSE_DAYS = "earnings_pack_universe_v2", "*", 3


def universe(fetch=None) -> list[str]:
    """Every listed operating company, never a fund, a warrant or a preferred, by the app's symbol, plus
    the companies the app lists itself (`_named`): the vendor's listing has left out names members open
    (AES, AVB, EQR measured 2026-12-11). A fund named there costs one empty build, then backs off."""
    return sorted(_without_securities(set(_listing(fetch)) | _named()))


# A Nasdaq fifth letter on a company's own symbol that names another security of it: G H I convertible
# notes, M N O P preferreds, R rights, T with warrants, U units, V when issued, W warrants, Z other.
# A share class (GOOGL's L, a K, an A or B) stays.
_SECURITY_LETTERS = frozenset("GHIMNOPRTUVWZ")


_SECURITY_KINDS = {**dict.fromkeys("GHI", "a note"), **dict.fromkeys("MNOP", "a preferred share"), "R": "a right",
                   "T": "a security with warrants", "U": "a unit", "V": "a when-issued security", "W": "a warrant",
                   "Z": "a security"}
_ciks_held = {"at": 0.0, "map": None}


def _ciks() -> dict:
    """The SEC's ticker -> company map, read at most hourly in this process; {} when unread."""
    if _ciks_held["map"] is None or time.time() - _ciks_held["at"] > 3600:
        try:
            from api.services.fundamentals_pit import sec_client
            _ciks_held.update(at=time.time(), map=sec_client.company_tickers())
        except Exception:  # noqa: BLE001
            return _ciks_held["map"] or {}
    return _ciks_held["map"] or {}


def security_of(sym: str, ciks=None) -> tuple[str, str] | None:
    """(the company's symbol, what `sym` is) where `sym` is a company's note, preferred, unit or warrant
    (`_without_securities`'s test, alone); None otherwise. NEWTG -> ("NEWT", "a note")."""
    s = (sym or "").strip().upper()
    if len(s) != 5 or s[4] not in _SECURITY_LETTERS:
        return None
    ciks = _ciks() if ciks is None else ciks
    base = s[:4]
    if ciks.get(s) is not None and ciks.get(s) == ciks.get(base):
        return base, _SECURITY_KINDS[s[4]]
    return None


def _without_securities(syms: set, ciks=None) -> set:
    """`syms` less the notes, preferreds, units and warrants the vendor lists as common stock: a five-letter
    symbol whose first four are a listed company's, with a security's fifth letter, filed by the same
    company at the SEC. NewtekOne (2026-12-15) showed four tables beside its own, for NEWTG, NEWTH, NEWTI
    (notes) and NEWTO (a preferred), their figures not even NEWT's; GOOGM and GOOGN are Alphabet's notes.
    Measured over the universe: 53, every one the same company as its four letters."""
    ciks = _ciks() if ciks is None else ciks       # {} unread: the letters alone do not decide
    out = set(syms)
    for s in syms:
        base = s[:4]
        if (len(s) == 5 and s[4] in _SECURITY_LETTERS and base in syms
                and ciks.get(s) is not None and ciks.get(s) == ciks.get(base)):
            out.discard(s)
    return out


def listed_company(sym: str) -> bool | None:
    """Whether the vendor lists `sym` as an operating company, from the listing already held (never a
    vendor call, so a route can ask). None when no listing is held: then nobody can say it is not one.
    The app's own lists (`_named`) do not count: they hold what members chart, VIX among them
    (measured 2026-12-12), so they cannot say a symbol is a company."""
    held = snap_store.get(_UNIVERSE_KIND, _UNIVERSE_KEY)
    if not held or not held[0]:
        return None
    return (sym or "").strip().upper() in set(held[0])


def _named() -> set:
    here = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data")
    out = set(_first())
    try:
        with open(os.path.join(here, "cap_universe.json"), encoding="utf-8") as f:
            out |= {str(t).upper() for t in json.load(f) if t}
    except Exception:  # noqa: BLE001
        pass
    return {s.replace(".", "-") for s in out if s}


def _listing(fetch=None) -> list[str]:
    """The vendor's listing, or the last one we held: a listing cut at a failed page must not drop companies."""
    held = snap_store.get(_UNIVERSE_KIND, _UNIVERSE_KEY)
    if held and held[1] < _UNIVERSE_DAYS * 86400:
        return held[0]
    from api.services.vendor_symbols import app_symbol, marked
    if fetch is None:
        from api.services import massive
        fetch = massive.list_reference_tickers_complete
    rows = fetch("stocks")
    syms = sorted({app_symbol(str(r["ticker"]).upper()) for r in rows or []
                   if r.get("ticker") and r.get("type") in COMPANY_TYPES and not marked(r["ticker"])})
    if held and len(syms) < SHRINK_FLOOR * len(held[0]):
        return held[0]
    if syms:
        snap_store.put(_UNIVERSE_KIND, _UNIVERSE_KEY, syms, _UNIVERSE_DAYS * 86400)
        return syms
    try:
        path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "cap_universe.json")
        with open(path, encoding="utf-8") as f:
            return sorted({str(t).upper() for t in json.load(f) if t})
    except Exception:  # noqa: BLE001
        return []


# ── is this record fit to show ──────────────────────────────────────────────
def defects(payload: dict) -> list[str]:
    """What is wrong with a record, in words; [] when nothing is. Every rule is a fault that was
    on screen (2026-12-10) and can be seen from the record alone."""
    out = []
    qs = payload.get("quarters") or []
    ests = payload.get("estimates") or []
    if not qs and not ests:
        return ["no quarters"]
    keys = [(q.get("fiscal_year"), q.get("fiscal_quarter")) for q in qs]
    if len(set(keys)) != len(keys):
        out.append("one quarter twice")
    if keys != sorted(keys, reverse=True):
        out.append("quarters out of order")
    for q in qs:
        if q.get("eps_actual") is None and q.get("revenue_actual") is None:
            out.append(f"{q.get('label')}: reported with no figures")
    from api.services.earnings_sec import both_real, repeated
    annual = (payload.get("annual") or {}).get("reported")
    filed = payload.get("quarters_currency") in (None, payload.get("currency"))
    for a, b in zip(qs, qs[1:]):
        # The build blanks these (earnings_sec.repeats): one left is a record built before it, unless
        # the filings confirm both quarters (INTU's $4,354M twice, two real quarters).
        if repeated(a, b) and not both_real(payload.get("ticker") or "", a, b, qs, annual if filed else None, filed):
            out.append(f"{a.get('label')} repeats {b.get('label')}'s revenue")
    ekeys = [(e.get("fiscal_year"), e.get("fiscal_quarter")) for e in ests]
    if len(set(ekeys)) != len(ekeys):
        out.append("one estimate twice")
    if keys and any(k <= keys[0] for k in ekeys):
        out.append("an estimate for a quarter already reported")
    return out


# ── the packed form ─────────────────────────────────────────────────────────
def _num(v):
    """Short, not different: a percentage carries more digits than anyone is shown."""
    if isinstance(v, float):
        if not math.isfinite(v):
            return None
        if v.is_integer():
            return int(v)
        return float(f"{v:.7g}")
    return v


def encode(payload: dict, strings: list, index: dict):
    """The payload with its tables turned on their side ({"$c": columns, "$r": rows}), and its column
    lists and longer words, the same for every company, moved to the shard's one list (by place:
    "$c" and {"$s": i}). It names no field, so a field added to the record is carried without an
    edit here."""
    def place(v):
        key = json.dumps(v)
        if key not in index:
            index[key] = len(strings)
            strings.append(v)
        return index[key]

    def enc(v):
        if isinstance(v, dict):
            return {k: enc(x) for k, x in v.items()}
        if isinstance(v, list):
            if v and all(isinstance(x, dict) for x in v):
                cols = list(dict.fromkeys(k for x in v for k in x))
                return {"$c": place(cols), "$r": [[enc(x.get(c)) for c in cols] for x in v]}
            return [enc(x) for x in v]
        if isinstance(v, str) and len(v) > 16:
            return {"$s": place(v)}
        return _num(v)
    return enc(payload)


def decode(v, strings: list):
    """The device's `decode` (app/src/lib/earningsPack.js), kept here so a test can prove the
    two directions agree."""
    if isinstance(v, dict):
        if "$c" in v:
            return [{c: decode(x, strings) for c, x in zip(strings[v["$c"]], r)} for r in v["$r"]]
        if "$s" in v:
            return strings[v["$s"]]
        return {k: decode(x, strings) for k, x in v.items()}
    if isinstance(v, list):
        return [decode(x, strings) for x in v]
    return v


#: True of one answer rather than of the company: left out, so a night nothing changed is the same pack.
_PER_ANSWER = ("age_seconds", "stale")


def shard_of(sym: str) -> int:
    return zlib.crc32(sym.encode()) % NUM_SHARDS


def build(records) -> dict:
    """{"manifest", "shards": {key: gz}} from an iterable of (sym, payload) in symbol order. Each
    record is packed as it arrives, so the whole universe is never in memory unpacked."""
    count = 0
    parts = [{"strings": [], "index": {}, "t": {}} for _ in range(NUM_SHARDS)]
    for sym, payload in records:
        count += 1
        p = parts[shard_of(sym)]
        body = dict(payload)
        # Three years travel; a page that is looked at reads the rest behind it (about 6 KB a company
        # against 20, times every company there is).
        body["quarters"] = (body.get("quarters") or [])[:PACK_QUARTERS]
        body["meta"] = {k: v for k, v in (body.get("meta") or {}).items() if k not in _PER_ANSWER}
        # Whole seconds: `_num` would round a float clock to the nearest quarter hour, and the
        # device uses this to tell which of two copies is newer.
        if body["meta"].get("retrieved_at"):
            body["meta"]["retrieved_at"] = int(body["meta"]["retrieved_at"])
        # A string per company: the device keeps the text and parses only the one it shows.
        p["t"][sym] = json.dumps(encode(body, p["strings"], p["index"]), separators=(",", ":"))
    raws = [json.dumps({"f": FORMAT, "strings": p["strings"], "t": p["t"]},
                       separators=(",", ":")).encode() for p in parts]
    version = "e" + hashlib.sha1(b"".join(hashlib.sha1(r).digest() for r in raws)).hexdigest()[:16]
    shards, meta = {}, []
    for i, raw in enumerate(raws):
        gz = gzip.compress(raw, 6, mtime=0)
        shards[f"{PREFIX}/{version}/{i:03d}.json.gz"] = gz
        meta.append({"idx": i, "companies": len(parts[i]["t"]), "bytes": len(gz)})
    return {"shards": shards,
            "manifest": {"available": True, "version": version, "format": FORMAT,
                         "companies": count, "built_at": int(time.time()), "shards": meta}}


def publish(built: dict) -> dict:
    from api.services import data_sync
    if not data_sync.credentials_ok():
        raise EarningsPackError("R2 is not configured here")
    m = built["manifest"]
    if m["companies"] < MIN_COMPANIES:
        raise EarningsPackError(f"{m['companies']} companies, under the floor of {MIN_COMPANIES}")
    prev = None
    body = data_sync.get_bytes(f"{PREFIX}/latest.json")
    if body:
        try:
            prev = json.loads(body)
        except ValueError:
            prev = None
    if prev and m["companies"] < SHRINK_FLOOR * (prev.get("companies") or 0):
        raise EarningsPackError(f"{m['companies']} companies, against {prev['companies']} live")
    if prev and prev.get("version") == m["version"]:
        return prev
    for key, gz in built["shards"].items():
        if not data_sync.put_bytes(key, gz, "application/gzip"):
            raise EarningsPackError(f"upload failed: {key}")
    m["previous"] = (prev or {}).get("version")
    if not data_sync.put_bytes(f"{PREFIX}/latest.json",
                               json.dumps(m, separators=(",", ":")).encode(), "application/json"):
        raise EarningsPackError("manifest upload failed")
    try:
        _prune({m["version"], m["previous"]})
    except Exception:  # noqa: BLE001 -- old shards left behind cost pennies
        _log.exception("[earnings_pack] prune failed")
    return m


def _prune(keep: set) -> None:
    """Drop every version but these two. A browser holding the previous manifest can still
    download what it names."""
    from api.services import data_sync
    cl, bkt = data_sync._client(), data_sync._bucket()
    if not cl or not bkt:
        return
    for key in data_sync.list_keys(f"{PREFIX}/"):
        parts = key.split("/")
        if len(parts) == 3 and parts[0] == PREFIX and parts[1] not in keep:
            cl.delete_object(Bucket=bkt, Key=key)


# ── the night ───────────────────────────────────────────────────────────────
def _due(sym: str, today: date):
    """None when this company's record is fresh enough, else its place in the queue (low first)."""
    from api.services import earnings_intel as ei
    held = snap_store.get(ei._KIND, sym)
    if held is None:
        gone = snap_store.get(_NONE, sym)
        return None if gone and gone[1] < gone[2] else 0
    payload, age, _ttl = held
    days = age / 86400
    if days > 0.5 and _carries_retired(payload):
        return 2 + 1 / (1 + days)
    if days > 0.5 and _unshowable(payload):
        return 1.5                # a record the pack cannot show: rebuilt (a repair since may clear it)
    if days > 0.5 and _sources_newer(sym, age):
        return 1.2                # the filings, a release or a half moved since it was built: tonight, not in 6 days
    if days > 0.5 and _gaap_waiting(sym, payload):
        return 1.25               # the filing states the newest quarter's GAAP EPS the record lacks: tonight
    if days > 0.5 and _fourth_waiting(sym, payload):
        return 1.26               # a fourth quarter's EPS the year less its quarters shows is another figure
    if not (payload or {}).get("estimates") and _calendar_newer(sym, age):
        # No estimates shown, and the calendar now holds a consensus: tonight, however young the record.
        # The source check reads it just before this pass (ARGX 2026-12-17: the consensus landed at
        # 18:45 ET, the record was 10 h old, and the half-day floor held it back a whole night). Once
        # rebuilt the record is younger than the consensus, so this asks once.
        return 1.3
    near = [(payload or {}).get("next_report_date")]
    near += [((q or {}).get("report_date")) for q in ((payload or {}).get("quarters") or [])[:1]]
    for d in near:
        try:
            if d and abs((date.fromisoformat(str(d)[:10]) - today).days) <= _AROUND_DAYS and days > 0.5:
                return 1
        except ValueError:
            pass
    return 2 + 1 / (1 + days) if days >= _REFRESH_DAYS else None


# The checks a record is built against. Each is written only when its figures for the company change
# (earnings_sec keeps a company's filed figures unless they moved, the press and half readers write
# what they found), so one newer than the record means the record may show what the filing contradicts.
_SOURCES = (("earnings_sec", "_KIND"), ("earnings_sec", "_EPS_KIND"), ("earnings_press", "_KIND"),
            ("earnings_half", "_KIND"), ("earnings_foreign", "_KIND"))


def _sources_newer(sym: str, record_age: float) -> bool:
    """A check's figures for `sym` were written after its record was built."""
    import importlib
    for mod, attr in _SOURCES:
        try:
            kind = getattr(importlib.import_module(f"api.services.{mod}"), attr, None)
            held = snap_store.get(kind, sym) if kind else None
        except Exception:  # noqa: BLE001 -- an order, never a failure of the pass
            continue
        if held and held[1] < record_age:
            return True
    return False


def _gaap_waiting(sym: str, payload) -> bool:
    """A build now would fill the newest quarter's GAAP EPS from its filing (`earnings_sec`). SKY's
    FY2027 Q2 (2026-12-13): the fill shipped, but no source moved, so the record waited for its
    six-day rebuild. Asked of a copy, by the fill itself, so a quarter it refuses is not rebuilt nightly."""
    import copy
    try:
        from api.services import earnings_sec
        reported = [q for q in (payload or {}).get("quarters") or [] if q.get("reported")]
        if not reported or reported[0].get("eps_gaap") is not None:
            return False
        held = snap_store.get(earnings_sec._EPS_KIND, sym)
        ends = held[0] if held and isinstance(held[0], dict) else {}
        if not ends:
            return False
        trial = copy.deepcopy(reported)
        earnings_sec._fill_newest_gaap(ends, trial)
        return trial[0].get("eps_gaap") is not None
    except Exception:  # noqa: BLE001 -- an order, never a failure of the pass
        return False


def _fourth_waiting(sym: str, payload) -> bool:
    """A build now would replace a fourth quarter's EPS (`earnings_sec.check_fourth`): GENC's FY2026 Q4,
    2026-12-15, -$0.65 against about $0.32. Asked of a copy, by the check itself; a mark alone waits."""
    import copy
    try:
        from api.services import earnings_sec
        quarters = [q for q in (payload or {}).get("quarters") or [] if q.get("reported")]
        if not quarters or not snap_store.get(earnings_sec._Q4_KIND, sym):
            return False
        trial = copy.deepcopy(quarters)
        earnings_sec.check_fourth(sym, trial)
        return any(a.get(k) != b.get(k) for a, b in zip(quarters, trial) for k in ("eps_gaap", "eps_actual"))
    except Exception:  # noqa: BLE001 -- an order, never a failure of the pass
        return False


def _calendar_newer(sym: str, record_age: float) -> bool:
    try:
        from api.services import earnings_calendar_estimates
        return earnings_calendar_estimates.newer_than(sym, record_age)
    except Exception:  # noqa: BLE001 -- an order, never a failure of the pass
        return False


def _unshowable(payload) -> bool:
    try:
        return bool(defects(payload or {}))
    except Exception:  # noqa: BLE001 -- an order, never a failure of the pass
        return False


def _carries_retired(payload) -> bool:
    p = payload or {}
    rows = list(p.get("quarters") or []) + list(p.get("estimates") or []) + [p.get("meta") or {}]
    for r in rows:
        for k in ("source", "actuals_source"):
            v = (r or {}).get(k)
            if isinstance(v, str) and any(s in v for s in _RETIRED_SOURCES):
                return True
    return False


def _first() -> set:
    """The companies people look at most: built before the rest."""
    out = set()
    here = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data")
    try:
        with open(os.path.join(here, "leader_universe.json"), encoding="utf-8") as f:
            out |= set(json.load(f)["tickers"])
        with open(os.path.join(here, "prebuilt_lists.json"), encoding="utf-8") as f:
            for row in json.load(f):
                if row.get("name") in ("S&P 500", "Nasdaq 100"):
                    out |= set(row["tickers"])
    except Exception:  # noqa: BLE001 -- an order, never a condition
        pass
    try:
        from api.services import priority_tickers
        out |= set(priority_tickers.resolve())
    except Exception:  # noqa: BLE001
        pass
    return out


def refresh_records(syms: list[str], *, today: date | None = None, sleep=time.sleep) -> dict:
    """Rebuild what is due, nearest report first, at a fixed pace."""
    from api.services import earnings_intel as ei
    from api.services.finnhub_client import fh_budget_denied_total
    today = today or datetime.now(_ET).date()
    first = _first()
    due = sorted((p, s not in first, s) for s in syms for p in [_due(s, today)] if p is not None)
    done = empty = 0
    began = time.monotonic()
    for *_, sym in due[:PASS_MAX]:
        if time.monotonic() - began > PASS_S:
            break                         # a deploy restarts web every half hour or so: publish before one can
        shed = fh_budget_denied_total()
        fresh = ei.refresh_earnings(sym)
        if fh_budget_denied_total() > shed:
            # Finnhub's minute was spent (members come first): wait for it and build this one whole.
            sleep(SHED_WAIT_S)
            fresh = ei.refresh_earnings(sym) or fresh
        if fresh is None:
            empty += 1
            n = ((snap_store.get(_NONE, sym) or ({}, 0, 0))[0] or {}).get("n", 0) + 1
            snap_store.put(_NONE, sym, {"n": n}, min(2 ** (n - 1), _NONE_DAYS_MAX) * 86400)
        else:
            done += 1
        sleep(PACE_S)
    return {"due": len(due), "built": done, "empty": empty, "left": len(due) - done - empty}


def collect(syms: list[str], bad: dict):
    """(sym, record fit to publish) for each company; what was wrong goes into `bad`. A failing record is replaced by the
    company's last good one; with none, the company is left out and its table asks the server."""
    from api.services import earnings_intel as ei
    for sym in sorted(syms):
        held = snap_store.get(ei._KIND, sym)
        if held is None:
            continue
        payload = held[0]
        wrong = defects(payload)
        if not wrong:
            good = snap_store.get(_GOOD, sym)
            if good is None or good[0] != payload:
                snap_store.put(_GOOD, sym, payload, ei._STALE_MAX)
            out = _as_shown(sym, payload)
            if out is not None:
                yield sym, out
            continue
        bad[sym] = wrong
        last = snap_store.get(_GOOD, sym)
        if last is not None:
            out = _as_shown(sym, last[0])
            if out is not None:
                yield sym, out


def _as_shown(sym: str, payload: dict):
    """The record as the page's own route would answer it: a fund is left out (its table asks the server,
    which says it is a fund: GLD held a 2023 record), and a company that stopped reporting carries why,
    with no estimates or next report date (earnings_gone). The pack is read before the route, so it must
    not say less than the route does."""
    try:
        from api.services import ticker_search_index as tsi
        if tsi.is_fund(sym):
            return None
        from api.services import earnings_gone
        return earnings_gone.mark(payload, sym) or payload
    except Exception as e:  # noqa: BLE001 -- the record as built
        _log.debug("as shown %s: %s", sym, e)
        return payload


_status: dict = {"last": None, "error": None, "running": False}


def status() -> dict:
    return {"enabled": os.environ.get("EARNINGS_PACK_ENABLED", "1") != "0", **_status}


def run_night() -> dict:
    syms = universe()
    r = refresh_records(syms)
    _status["left"] = r["left"]
    bad: dict = {}
    shown: dict = {}

    def kept():
        for sym, payload in collect(syms, bad):
            shown[sym] = payload
            yield sym, payload
    m = publish(build(kept()))
    out = {**r, "companies": m["companies"], "version": m["version"], "flagged": len(bad),
           "flagged_sample": {s: w[:2] for s, w in list(bad.items())[:20]}}
    print(f"[earnings_pack] {out}", flush=True)   # the jobs process has no INFO log
    try:
        from api.services import earnings_coverage
        # The vendor's listing, and a name we added only once it has a record: a fund there is not a gap.
        listed = set(_listing())
        c = earnings_coverage.report([s for s in syms if s in listed or s in shown or s in bad], shown, bad)
        print(f"[earnings_coverage] {c}", flush=True)
    except Exception as e:  # noqa: BLE001 -- the report describes the pack; it never stops it
        _log.warning("[earnings_coverage] %s", e)
    return out


def _check_sources() -> None:
    """The SEC's figures, ahead of the records that are checked against them. Once a day."""
    try:
        from api.services import earnings_sec
        r = earnings_sec.refresh()
        if not r.get("skipped"):
            print(f"[earnings_sec] {r}", flush=True)
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_sec] %s", e)
    try:
        from api.services import earnings_intel as ei
        from api.services import earnings_press
        held = ((s, (snap_store.get(ei._KIND, s) or [None])[0]) for s in universe())
        r = earnings_press.refresh(held, budget_s=_PRESS_BUDGET_S)
        if r.get("read"):
            print(f"[earnings_press] {r}", flush=True)
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_press] %s", e)
    try:                      # the next report's consensus for every company, from Finnhub's calendar
        from api.services import earnings_calendar_estimates
        r = earnings_calendar_estimates.refresh()
        if not r.get("skipped"):
            print(f"[earnings_calendar_estimates] {r}", flush=True)
        from api.services import earnings_intel as ei
        bare = (s for s in universe() if not ((snap_store.get(ei._KIND, s) or [None])[0] or {}).get("estimates"))
        r = earnings_calendar_estimates.ask_each(bare)
        if r.get("asked"):
            print(f"[earnings_calendar_estimates] one by one {r}", flush=True)
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_calendar_estimates] %s", e)
    _foreign_in_background()  # a foreign filer's quarters, from its own 6-K releases (no 10-Q, no XBRL quarter)
    try:                      # a company that reports twice a year: its half, from its own release
        from api.services import earnings_intel as ei
        from api.services import earnings_half
        held = ((s, (snap_store.get(ei._KIND, s) or [None])[0]) for s in universe())
        r = earnings_half.refresh(held, budget_s=_HALF_BUDGET_S)
        if r.get("read"):
            print(f"[earnings_half] {r}", flush=True)
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_half] %s", e)
    try:                      # a company with no record at all: why, from what it files (a SPAC, a fund, ...)
        from api.services import earnings_intel as ei
        from api.services import earnings_bare
        r = earnings_bare.refresh(s for s in universe() if snap_store.get(ei._KIND, s) is None)
        if r.get("read"):
            print(f"[earnings_bare] {r}", flush=True)
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_bare] %s", e)
    try:                      # a company whose record went stale: did it stop reporting (a Form 15)?
        from api.services import earnings_gone, earnings_intel as ei
        today = datetime.now(_ET).date()
        stale = earnings_gone.candidates(universe(), lambda s: (snap_store.get(ei._KIND, s) or (None,))[0], today)
        r = earnings_gone.refresh(stale, today=today)
        if r.get("read"):
            print(f"[earnings_gone] {r}", flush=True)
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_gone] %s", e)
    try:                      # the usual time of day each company puts results out, for the calendar
        from api.services import earnings_time
        if earnings_time.is_enabled():
            n = earnings_time.learn(universe(), budget_s=600)
            if n:
                print(f"[earnings_time] learned {n}", flush=True)
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_time] %s", e)


_foreign_lock = threading.Lock()


def _foreign_in_background() -> bool:
    """Start the foreign filers' 6-K read beside the rebuilds, unless it is running. In the pass it
    had 20 minutes a night: about 60 companies of several hundred at the SEC's pace, so CHKP, NICE,
    GRAB and SE were not reached on its first night (2026-12-13). A company whose releases it writes
    is rebuilt by the next pass (`_sources_newer`); the passes go on while it reads (`_loop`)."""
    if not _foreign_lock.acquire(blocking=False):
        return False

    def run():
        try:
            from api.services import earnings_foreign
            r = earnings_foreign.refresh(_unfiled(), budget_s=_FOREIGN_BUDGET_S)
            if not r.get("skipped"):
                print(f"[earnings_foreign] {r}", flush=True)
        except Exception as e:  # noqa: BLE001
            _log.warning("[earnings_foreign] %s", e)
        finally:
            _foreign_lock.release()
    threading.Thread(target=run, daemon=True, name="earnings-foreign").start()
    return True


def foreign_reading() -> bool:
    return _foreign_lock.locked()


def _unfiled():
    """The companies reporting in dollars whose shown quarters no SEC filing checks: a foreign filer
    among them has its quarters only in its releases (`earnings_foreign`, which corrects dollar
    records only). Banks and funds are here too; one read a month tells them apart."""
    from api.services import earnings_intel as ei
    for s in universe():
        held = snap_store.get(ei._KIND, s)
        rec = (held[0] or {}) if held else {}
        if (rec.get("currency") or "USD") != "USD":
            continue
        qs = [q for q in (rec.get("quarters") or []) if q.get("reported")][:6]
        if sum(1 for q in qs if q.get("revenue_actual") or q.get("eps_actual") is not None) >= 2 \
                and not any(q.get("sales_checked") == "sec" or q.get("eps_filed_checked") for q in qs):
            yield s


def _night_of(now: datetime) -> str:
    """The evening a moment belongs to: today from 18:00 ET, else yesterday. A night is marked by it.

    It was marked by the day it finished: Monday's night, kept open past midnight by the foreign read
    (#5255), was marked Tuesday, and Tuesday's 18:00 pass never ran (2026-12-15: no source read,
    no record rebuilt, the day's fixes reaching no table)."""
    d = now.date() if now.hour * 60 + now.minute >= _START_MIN else now.date() - timedelta(days=1)
    return d.isoformat()


def _overnight(now: datetime) -> bool:
    """18:00 to 06:00 ET: when a night's passes start, and go on until they are done."""
    return now.hour * 60 + now.minute >= _START_MIN or now.hour < 6


def _marker() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), ".earnings_pack_day")


def _loop() -> None:
    from api.services import earnings_intel as ei
    time.sleep(120)
    while True:
        wait = _POLL_S
        _status["left"] = 0
        try:
            now = datetime.now(_ET)
            try:
                with open(_marker(), encoding="utf-8") as f:
                    last = f.read().strip()
            except OSError:
                last = ""
            # The first pack, and the first of a new kind of record, do not wait for the evening.
            parts = last.split()
            day, kind = (parts[0] if parts else ""), (parts[-1] if len(parts) > 1 else "")
            night = _night_of(now)
            if kind != ei._KIND or (_overnight(now) and (day != night or "night" not in parts[1:-1])):
                _status["running"] = True
                _check_sources()
                _status["last"] = run_night()
                _status["error"] = None
                # While companies are still due the marker stays off, and the next pass starts at once;
                # while the foreign read goes on, a pass every _POLL_S rebuilds what it has written.
                if _status["left"] <= 0 and not foreign_reading():
                    with open(_marker(), "w", encoding="utf-8") as f:
                        f.write(f"{night} night {ei._KIND}")
        except EarningsPackError as e:
            _status["error"] = str(e)
            _log.warning("[earnings_pack] not published: %s", e)
        except Exception as e:  # noqa: BLE001
            _status["error"] = repr(e)
            _log.exception("[earnings_pack] night failed")
        finally:
            _status["running"] = False
        # A pack refused as too small part-way through a rebuild is still a rebuild to get on with.
        time.sleep(5 if _status["left"] > 0 else wait)


def start_in_jobs() -> None:
    """In web's jobs process. EARNINGS_PACK_ENABLED=0 keeps it off."""
    if os.environ.get("EARNINGS_PACK_ENABLED", "1") == "0":
        return
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="earnings-pack").start()
    print("[earnings_pack] started", flush=True)
