"""A listed company with no earnings table: why, in words, read from what it files with the SEC.

On 2026-12-16, 206 of the 5,879 companies had no record at all: no vendor held a quarter for
them and their filings carry none we can read. Their page showed an empty table, and the
coverage report could only say "no record built yet". Measured over the 206:

  * ~130 blank-check companies (SPACs): no sales, and their per-share earnings are filed per share
    class, which the SEC's company facts leave out. Not a gap: there is nothing to show.
  * ~10 funds and trusts the search index does not mark as funds (a bitcoin trust, credit funds).
  * ~57 small foreign filers: a 20-F a year and results furnished on 6-Ks, in tables or another
    currency (22 had a six-month release; 1 printed a figure the half-year reader takes).
  * the rest listed recently, or filing nothing with a figure in it.

Read here, once a fortnight per company, at night: its SEC submissions. Kept: the kind, the
sentence a member reads, and for a foreign filer its latest six-month release, by date and
address, so the page can point to the results the company did file.
"""
from __future__ import annotations

import logging
import re
import time
from datetime import date, timedelta

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)

_KIND = "earnings_bare"
KEEP_S = 30 * 86400
REREAD_S = 14 * 86400
NEW_DAYS = 550                       # a first filing this recent, with this few reports: listed recently
NEW_REPORTS = 3

# Kinds. The first two have nothing to tabulate; the rest have a gap in the record and are named as one.
BLANK_CHECK, FUND, FOREIGN, NEW, NOTHING = "blank_check", "fund", "foreign_filer", "new_listing", "no_figures"
NOT_A_GAP = frozenset({BLANK_CHECK, FUND})

_SPAC_SIC = "6770"                   # Blank Checks
_TRUST_SICS = frozenset({"6221"})    # Commodity Contracts Brokers & Dealers: the bitcoin and gold trusts
_SPAC_NAME = re.compile(r"\bAcquisition\s+(?:[IVX]+\s+)?(?:Corp(?:oration)?|Co(?:mpany)?|Inc|Ltd|Limited|Holdings)\b|\bSPAC\b", re.I)
SPAC_REPORTS = 8                     # an "Acquisition Corp" filed under another industry: two years of reports at most
_FUND_NAME = re.compile(r"\bFund\b", re.I)
_FUND_FORMS =("N-CSR", "N-CSRS", "N-PORT", "NPORT-P", "N-2", "N-CEN", "24F-2NT", "N-2/A", "486BPOS")
_REPORTS = ("10-Q", "10-K", "20-F", "40-F")
_FOREIGN_FORMS = ("20-F", "40-F", "6-K", "F-1")


def _forms(subs: dict) -> list[tuple[str, str]]:
    r = ((subs or {}).get("filings") or {}).get("recent") or {}
    return list(zip(r.get("form", []), r.get("filingDate", [])))


def classify(subs: dict, today: date) -> str:
    """The kind of company a set of SEC submissions describes, for one with no earnings record."""
    name = str((subs or {}).get("name") or "")
    sic = str((subs or {}).get("sic") or "")
    forms = _forms(subs)
    kinds = {f for f, _ in forms}
    reports = sum(1 for f, _ in forms if f in _REPORTS)
    # A foreign filer first: a company that merged with a SPAC can keep its blank-check industry code
    # (Veraxa Biotech, 6-Ks and a 20-F under SIC 6770), and a SPAC files 10-Qs.
    if not kinds & {"10-Q", "10-K"} and kinds & set(_FOREIGN_FORMS):
        return FOREIGN
    if sic == _SPAC_SIC or (_SPAC_NAME.search(name) and reports <= SPAC_REPORTS):
        return BLANK_CHECK
    if sic in _TRUST_SICS or _FUND_NAME.search(name) or any(f.startswith(_FUND_FORMS) for f in kinds):
        return FUND
    first = min((d for _, d in forms), default="")
    try:
        recent = first and (today - date.fromisoformat(first)).days <= NEW_DAYS
    except ValueError:
        recent = False
    if recent and reports <= NEW_REPORTS:
        return NEW
    return NOTHING


def _day(iso: str | None) -> str:
    try:
        d = date.fromisoformat(str(iso)[:10])
    except (TypeError, ValueError):
        return str(iso or "")
    return f"{d:%b} {d.day}, {d.year}"


def reason(sym: str, kind: str, release: dict | None = None) -> str:
    """What a member reads in place of the table."""
    if kind == BLANK_CHECK:
        return (f"{sym} is a blank-check company (SPAC): it holds its investors' cash in trust until it "
                f"merges with a business, so it has no sales or operating earnings to show.")
    if kind == FUND:
        return f"{sym} is a fund or trust that holds assets; it does not report company earnings."
    if kind == FOREIGN:
        out = (f"{sym} is a foreign company: it reports to the SEC in releases once or twice a year, "
               f"not in quarterly filings, and no data vendor carries its figures yet.")
        if release and release.get("period_end"):
            out += (f" Its latest results, for the six months to {_day(release['period_end'])}, "
                    f"were filed {_day(release.get('filed'))}.")
        return out
    if kind == NEW:
        return f"{sym} listed recently: its filings do not report earnings per share or sales yet."
    return f"{sym}'s filings report no earnings per share or sales we can show, and no data vendor covers it."


def read(sym: str, cik: int, client, today: date) -> dict:
    """The kept answer for one company, from its submissions (and, for a foreign filer, its
    newest six-month release)."""
    subs = client.get_json(f"{client.DATA}/submissions/CIK{int(cik):010d}.json")
    kind = classify(subs, today)
    release = None
    if kind == FOREIGN:
        try:
            from api.services import earnings_half
            got = earnings_half.find(client, int(cik), (today - timedelta(days=400)).isoformat(), None)
            if got:
                release = {k: got.get(k) for k in ("period_end", "filed", "url", "revenue", "eps")}
        except Exception as e:  # noqa: BLE001 -- the kind stands without its release
            _log.debug("bare release %s: %s", sym, e)
    return {"kind": kind, "reason": reason(sym, kind, release), "release": release, "read": today.isoformat()}


def refresh(syms, budget_s: float = 600.0, today: date | None = None, client=None) -> dict:
    """Read why, for each of `syms` (companies the pack holds no record for) not read lately."""
    today = today or date.today()
    out = {"read": 0, "errors": 0, "kinds": {}}
    syms = list(syms)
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
        cik = tickers.get(sym) or tickers.get(sym.replace("-", "."))
        if not cik:
            continue
        try:
            got = read(sym, int(cik), client, today)
        except Exception as e:  # noqa: BLE001 -- one company never stops the rest
            out["errors"] += 1
            _log.debug("bare %s: %s", sym, e)
            continue
        out["read"] += 1
        out["kinds"][got["kind"]] = out["kinds"].get(got["kind"], 0) + 1
        snap_store.put(_KIND, sym, got, KEEP_S)
    return out


def held(sym: str) -> dict | None:
    """The kept answer for `sym`, or None."""
    try:
        hit = snap_store.get(_KIND, (sym or "").upper().strip())
    except Exception:  # noqa: BLE001
        return None
    return hit[0] if hit and isinstance(hit[0], dict) and hit[0].get("kind") else None


def explain(payload: dict | None, sym: str) -> dict | None:
    """`payload` marked with why it is empty, when it is (no quarter, no estimate) and the reason is
    known; None otherwise. A company with any figure is never relabelled."""
    p = payload or {}
    if p.get("quarters") or p.get("estimates") or p.get("not_applicable"):
        return None
    got = held(sym)
    if not got:
        return None
    out = {**p, "ticker": p.get("ticker") or sym, "not_applicable": got["kind"], "reason": got["reason"]}
    rel = got.get("release")
    if rel and rel.get("url"):
        out["release"] = {"period_end": rel.get("period_end"), "filed": rel.get("filed"), "url": rel["url"]}
    return out
