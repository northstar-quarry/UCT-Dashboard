"""A company that stopped reporting: its record says so, instead of promising a next report.

On 2026-12-17 the coverage report listed AVB, QRVO, WBS, ATKR, TWO, DBRG and PXD as "no report since
...; not an SEC filer". All seven are SEC filers that stopped: each filed a Form 15 (it ends the
duty to report) after its last 10-Q, most after a buyout, and the SEC then dropped the ticker from
its current list, which is why the report could not find them. Their pages still showed the old
table with a vendor's projected next report (AVB: "Feb 2, 2027") and forward estimates.

Read here, at night, for a company whose newest reported quarter is stale: its SEC submissions,
found through the current ticker list or, for a ticker the SEC has dropped, its company lookup
(`browse-edgar?CIK=<ticker>` still resolves a deregistered ticker). Two answers, each proved by the
filings, never guessed from an absence:

  * deregistered: a Form 15 / 15F filed after its last periodic report, and no periodic report
    since. A Form 25 alone proves nothing (notes or one share class leaving an exchange).
  * renamed: its submissions list other tickers and not this one (the company trades on under
    a new symbol).

The page keeps the history and says why it ends; the estimates and the next report date go,
the calendar drops the company, and the coverage report counts it apart from the gaps.
"""
from __future__ import annotations

import logging
import re
import time
from datetime import date

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)

_KIND = "earnings_gone_v2"           # v2: a ticker still on the SEC list is never "renamed" (OMSW)
KEEP_S = 30 * 86400
REREAD_S = 7 * 86400
STALE_DAYS = 130                 # a quarter and a bit with no new report: worth asking why

DEREGISTERED, RENAMED = "deregistered", "renamed"
_GONE_FORMS = ("15-12B", "15-12G", "15-15D", "15F-12B", "15F-12G", "15F-15D")
_PERIODIC = ("10-Q", "10-K", "20-F", "40-F")
_LOOKUP = ("https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={sym}"
           "&type=&dateb=&owner=include&count=10&output=atom")
_CIK = re.compile(r"<cik>\s*(\d+)\s*</cik>", re.I)


def _norm(sym: str) -> str:
    return (sym or "").strip().upper().replace(".", "-")


def _day(iso: str | None) -> str:
    try:
        d = date.fromisoformat(str(iso)[:10])
    except (TypeError, ValueError):
        return str(iso or "")
    return f"{d:%b} {d.day}, {d.year}"


def stopped(subs: dict, sym: str, listed: bool = False) -> dict | None:
    """What the submissions prove about a company that has stopped reporting under `sym`, or None.
    `listed`: the SEC's current ticker list still maps `sym` to this company, so it is not renamed,
    whatever its submissions say (OMSW: listed, while its submissions name OMH)."""
    r = ((subs or {}).get("filings") or {}).get("recent") or {}
    forms = list(zip(r.get("form", []), r.get("filingDate", [])))
    last_periodic = max((d for f, d in forms if f in _PERIODIC), default="")
    # Only the deregistration proves it: a Form 25 alone is often notes or one share class leaving an
    # exchange (AAPL filed a 25-NSE on 2026-11-09 and reports on).
    gone = sorted(((d, f) for f, d in forms if f in _GONE_FORMS and d >= last_periodic), reverse=True)
    if gone:
        d, f = gone[0]
        return {"kind": DEREGISTERED, "form": f, "filed": d, "last_periodic": last_periodic or None,
                "name": (subs or {}).get("name")}
    tickers = [_norm(t) for t in (subs or {}).get("tickers") or [] if t]
    if tickers and _norm(sym) not in tickers and not listed:
        return {"kind": RENAMED, "now": tickers[0], "name": (subs or {}).get("name")}
    return None


def reason(sym: str, got: dict) -> str:
    """The sentence a member reads above the table."""
    name = got.get("name") or sym
    if got.get("kind") == DEREGISTERED:
        return (f"{sym} has stopped reporting: {name} filed to end its SEC reporting on {_day(got.get('filed'))} "
                f"(Form {got.get('form')}), most often after a buyout. The table ends with its last results.")
    return f"{sym} is no longer this company's ticker: {name} now trades as {got.get('now')}."


def _cik(sym: str, tickers: dict, client) -> int | None:
    cik = tickers.get(sym) or tickers.get(sym.replace("-", "."))
    if cik:
        return int(cik)
    raw = client.get_bytes(_LOOKUP.format(sym=sym.replace("-", ".")), retries=1, timeout=20)
    m = _CIK.search(raw.decode("latin-1", "replace"))
    return int(m.group(1)) if m else None


def stale(payload: dict | None, today: date) -> bool:
    """The newest reported quarter (or half) is older than `STALE_DAYS`."""
    for q in (payload or {}).get("quarters") or []:
        if q.get("reported") and not q.get("preliminary"):
            try:
                return (today - date.fromisoformat(str(q.get("report_date"))[:10])).days > STALE_DAYS
            except (TypeError, ValueError):
                return False
    return False


def refresh(syms, budget_s: float = 300.0, today: date | None = None, client=None) -> dict:
    """Read, for each of `syms` (companies whose record is stale) not read this week, whether it stopped."""
    today = today or date.today()
    out = {"read": 0, "errors": 0, "kinds": {}}
    syms = [_norm(s) for s in syms if s]
    if not syms:
        return out
    if client is None:
        from api.services.fundamentals_pit import sec_client as client
    t0 = time.monotonic()
    tickers = client.company_tickers()
    for sym in syms:
        if time.monotonic() - t0 > budget_s:
            out["stopped"] = "budget"
            break
        seen = snap_store.get(_KIND, sym)
        if seen and seen[1] < REREAD_S:
            continue
        try:
            cik = _cik(sym, tickers, client)
            listed = bool(tickers.get(sym) or tickers.get(sym.replace("-", ".")))
            got = (stopped(client.get_json(f"{client.DATA}/submissions/CIK{cik:010d}.json"), sym, listed)
                   if cik else None)
        except Exception as e:  # noqa: BLE001 -- one company never stops the rest
            out["errors"] += 1
            _log.debug("gone %s: %s", sym, e)
            continue
        out["read"] += 1
        kept = {**got, "reason": reason(sym, got), "read": today.isoformat()} if got else {"kind": None,
                                                                                            "read": today.isoformat()}
        out["kinds"][kept["kind"] or "reporting"] = out["kinds"].get(kept["kind"] or "reporting", 0) + 1
        snap_store.put(_KIND, sym, kept, KEEP_S)
    return out


def held(sym: str) -> dict | None:
    """The kept answer for `sym` when it has stopped reporting, else None."""
    try:
        hit = snap_store.get(_KIND, _norm(sym))
    except Exception:  # noqa: BLE001
        return None
    if not hit or not isinstance(hit[0], dict) or hit[1] >= KEEP_S:
        return None
    return hit[0] if hit[0].get("kind") in (DEREGISTERED, RENAMED) else None


def mark(payload: dict | None, sym: str) -> dict | None:
    """`payload` with why the company stopped, its estimates and next report date taken away; None
    when it has not stopped (or the payload already says what it is)."""
    p = payload or {}
    if p.get("not_applicable"):
        return None
    got = held(sym)
    if not got:
        return None
    summary = {**(p.get("summary") or {}), "next_report_date": None}
    return {**p, "ticker": p.get("ticker") or sym, "not_applicable": got["kind"], "reason": got["reason"],
            "estimates": [], "next_report_date": None, "summary": summary}


def prune_calendar(days: dict, today_str: str) -> int:
    """Take companies that stopped reporting off the calendar's days from today on. Returns how many."""
    n = 0
    try:
        for ds, day in (days or {}).items():
            if not isinstance(day, dict) or ds < today_str:
                continue
            for b in ("bmo", "amc", "tbd"):
                rows = day.get(b) or []
                kept = [e for e in rows if not (e.get("sym") and e.get("eps_act") is None and held(e["sym"]))]
                n += len(rows) - len(kept)
                day[b] = kept
    except Exception as e:  # noqa: BLE001 -- the calendar stands without it
        _log.warning("earnings_gone prune failed: %s", e)
    return n


def candidates(syms, records_get, today: date) -> list[str]:
    """Of `syms`, those whose held record is stale (`records_get(sym)` -> payload or None)."""
    out = []
    for s in syms:
        try:
            if stale(records_get(s), today):
                out.append(s)
        except Exception:  # noqa: BLE001
            continue
    return out

