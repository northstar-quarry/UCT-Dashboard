"""Report night, first word: the company's own earnings filing at the SEC.

A company files its earnings release with the SEC as an 8-K under Item 2.02 at the moment it publishes
it. EDGAR's live feed of the latest filings lists each one within seconds of acceptance, so it says a
company HAS REPORTED before the vendors carry the figures (AXR 2026-12-11: accepted 16:36:26 ET, the
vendor's calendar had its figures at 16:50:52). This reads that feed every `EVERY_S` in the report
windows and keeps, for each company in the earnings universe, when its release was accepted and where it
is. A page shows "results out" with the release one tap away until the record has the quarter.

⛔ A figure is carried only when the release proves it (earnings_release.read): its year-ago column
equals the record's year-ago quarter, which proves the table, the row, the column and the units.
Total revenue and GAAP diluted EPS, beside the record, never in it; the time and the link are carried
either way. SEC filings are public domain.
"""
from __future__ import annotations

import html
import logging
import os
import re
import threading
import time
from datetime import datetime
from zoneinfo import ZoneInfo

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

_KIND, _KEY = "earnings_filed", "*"
KEEP_S = 36 * 3600
EVERY_S = 15
_READ_S = 5
_UA = {"User-Agent": "UCTDashboard contact@unchartedterritory.com"}
PAGE = 100
#: A busy minute can file more than a page between two reads: read on, as far as this, to the last read.
MAX_PAGES = 4
FEED = ("https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb="
        "&owner=include&start={start}&count=100&output=atom")
_SEC = "https://www.sec.gov"

_lock = threading.Lock()
_held = {"at": 0.0, "map": {}}
_read = {"newest": 0.0}               # the newest filing the last read saw


def enabled() -> bool:
    return os.environ.get("EARNINGS_FILED_ENABLED", "1").strip() not in ("0", "false", "off")


# ── reading the feed ────────────────────────────────────────────────────────
_ENTRY = re.compile(r"<entry>(.*?)</entry>", re.S)
_TITLE = re.compile(r"<title>(.*?)</title>", re.S)
_CIK = re.compile(r"\((\d{4,10})\)\s*\(Filer\)")
_LINK = re.compile(r'<link[^>]*href="([^"]+)"')
_SUMMARY = re.compile(r"<summary[^>]*>(.*?)</summary>", re.S)
_UPDATED = re.compile(r"<updated>(.*?)</updated>")
_ACC = re.compile(r"accession-number=([\d-]+)")


def parse_feed(xml: str) -> list[dict]:
    """Every earnings release in one page of the feed: an original 8-K (never an amendment) naming
    Item 2.02. [{"cik", "acc", "at" (epoch of acceptance), "index"}]."""
    out = []
    for body in _ENTRY.findall(xml or ""):
        title = html.unescape((_TITLE.search(body) or [None, ""])[1] or "")
        if not title.startswith("8-K - "):
            continue
        summary = html.unescape((_SUMMARY.search(body) or [None, ""])[1] or "")
        if not re.search(r"Item 2\.02\b", summary):
            continue
        cik, link = _CIK.search(title), _LINK.search(body)
        upd, acc = _UPDATED.search(body), _ACC.search(body)
        if not (cik and link and upd and acc):
            continue
        try:
            at = datetime.fromisoformat(upd.group(1).strip()).timestamp()
        except ValueError:
            continue
        out.append({"cik": cik.group(1).zfill(10), "acc": acc.group(1), "at": at, "index": link.group(1)})
    return out


_EX99 = re.compile(r'<a href="(/Archives/[^"]+)">[^<]*</a>\s*</td>\s*<td[^>]*>\s*EX-99(?:\.1)?\s*</td>', re.I)


def page_span(xml: str) -> tuple[int, float, float]:
    """(entries on the page, its oldest and newest acceptance), every form counted."""
    bodies = _ENTRY.findall(xml or "")
    ats = []
    for body in bodies:
        u = _UPDATED.search(body)
        try:
            ats.append(datetime.fromisoformat(u.group(1).strip()).timestamp())
        except (AttributeError, ValueError):
            pass
    return len(bodies), (min(ats) if ats else 0.0), (max(ats) if ats else 0.0)


def read_feed(fetch) -> list[dict]:
    """The earnings releases since the last read: page on while a full page is all newer than it."""
    rows, newest = [], 0.0
    for n in range(MAX_PAGES):
        xml = fetch(FEED.format(start=n * PAGE))
        rows += parse_feed(xml)
        count, oldest, top = page_span(xml)
        newest = max(newest, top)
        if count < PAGE or not _read["newest"] or oldest <= _read["newest"]:
            break
    _read["newest"] = max(_read["newest"], newest)
    return rows


def release_url(index_html: str) -> str | None:
    """The press release (the first EX-99 exhibit) on a filing's index page."""
    m = _EX99.search(index_html or "")
    return _SEC + m.group(1) if m else None


# ── the held list ───────────────────────────────────────────────────────────
def _map() -> dict:
    with _lock:
        if _held["at"] and time.monotonic() - _held["at"] < _READ_S:
            return _held["map"]
    got = snap_store.get(_KIND, _KEY)
    m = got[0] if got and isinstance(got[0], dict) else {}
    with _lock:
        _held.update(at=time.monotonic(), map=m)
    return m


def current() -> dict:
    """{sym: {"at", "url", "acc"}}: every company whose earnings release the SEC accepted in KEEP_S."""
    cut = time.time() - KEEP_S
    return {s: v for s, v in _map().items() if isinstance(v, dict) and (v.get("at") or 0) > cut}


AHEAD_S = 3600      # a record rebuilt on the report this soon before the filing already shows it


def waiting(rebuilt_at) -> dict:
    """{sym: {"at", "url"}} for the releases whose company's record has not been rebuilt since:
    what a page still has to say "results out" for. `rebuilt_at(sym)` is when the record was last
    rebuilt on a report (earnings_live.changed_at), 0 for never. Asked every 15 seconds by every
    open page, so it carries no more than that."""
    keep = ("at", "url", "quarter", "revenue_actual", "eps_gaap", "revenue_estimate")
    return {s: {k: v[k] for k in keep if v.get(k) is not None}
            for s, v in current().items() if rebuilt_at(s) < v["at"] - AHEAD_S}


def _put(new: dict) -> None:
    got = snap_store.get(_KIND, _KEY)
    m = {s: v for s, v in ((got[0] if got else None) or {}).items()
         if isinstance(v, dict) and (v.get("at") or 0) > time.time() - KEEP_S}
    m.update(new)
    snap_store.put(_KIND, _KEY, m, KEEP_S)
    with _lock:
        _held.update(at=time.monotonic(), map=m)


def _tickers() -> dict:
    """{CIK: [tickers in the earnings universe]}."""
    from api.services import earnings_pack, edgar
    known = set(earnings_pack.universe())
    out: dict = {}
    for t, c in edgar._ticker_to_cik_bulk().items():
        if t in known:
            out.setdefault(str(c).zfill(10), []).append(t)
    return out


def _get(url: str) -> str:
    import requests
    r = requests.get(url, headers=_UA, timeout=10)
    r.raise_for_status()
    return r.text


def _record(sym: str) -> dict | None:
    from api.services import earnings_intel as ei
    held = snap_store.get(ei._KIND, sym)
    return held[0] if held and isinstance(held[0], dict) else None


def figures(sym: str, page: str, at: float, record=None) -> dict | None:
    """{"quarter": {...}, "revenue_actual", "eps_gaap", "revenue_estimate"} the release proves for the
    report the record expects next (its earliest estimate row, dated within a week of the filing),
    against the record's same quarter a year before (earnings_release.read). None when unproven."""
    from datetime import date
    from api.services import earnings_release
    rec = (record or _record)(sym)
    rows = sorted((rec or {}).get("estimates") or [], key=lambda e: (e.get("fiscal_year") or 0, e.get("fiscal_quarter") or 0))
    if not rows or (rec.get("quarters_currency") or "USD") != "USD":
        return None
    est = rows[0]
    try:
        when = date.fromisoformat(str(est.get("report_date"))[:10])
        if abs((when - datetime.fromtimestamp(at, _ET).date()).days) > 7:
            return None
    except ValueError:
        pass                                        # no date held: the year-ago proof still has to hold
    fy, fq = est.get("fiscal_year"), est.get("fiscal_quarter")
    ago = next((q for q in rec.get("quarters") or [] if q.get("fiscal_year") == (fy or 0) - 1
                and q.get("fiscal_quarter") == fq), None)
    if not ago:
        return None
    end = str(est.get("period_end") or "")[:4]
    # The quarter ended before the release: with no period end held, the year 120 days before it.
    year = int(end) if end.isdigit() else datetime.fromtimestamp(at - 120 * 86400, _ET).year
    got = earnings_release.read(page, ago, year)
    if not got:
        return None
    rev_est = est.get("revenue_estimate")
    if "revenue_actual" in got and rev_est and not 0.6 <= got["revenue_actual"] / rev_est <= 1.67:
        got.pop("revenue_actual")                   # a figure this far from the forecast is another quarter's
    if not got:
        return None
    return {"quarter": {"fiscal_year": fy, "fiscal_quarter": fq, "label": est.get("label")},
            **got, "revenue_estimate": rev_est}


def tick(fetch=None, tickers=None, record=None) -> dict:
    """One read of the feed. Never raises. `fetch`, `tickers` and `record` are seams for tests."""
    out = {"releases": 0, "new": []}
    if not enabled():
        return out
    fetch = fetch or _get
    try:
        rows = read_feed(fetch)
        out["releases"] = len(rows)
        if not rows:
            return out
        held = _map()
        seen = {v.get("acc") for v in held.values() if isinstance(v, dict)}
        by_cik = (tickers or _tickers)()
        new = {}
        for r in rows:
            syms = by_cik.get(r["cik"]) or []
            if not syms or r["acc"] in seen:
                continue
            url = None
            try:
                url = release_url(fetch(r["index"]))
            except Exception as e:  # noqa: BLE001 -- the filing's own page stands in for the release
                _log.debug("earnings_filed index %s: %s", r["acc"], e)
            page = None
            if url:
                try:
                    page = fetch(url)
                except Exception as e:  # noqa: BLE001 -- the time and the link stand without the figures
                    _log.debug("earnings_filed release %s: %s", r["acc"], e)
            for s in syms:
                new[s] = {"at": r["at"], "url": url or r["index"], "acc": r["acc"]}
                got = figures(s, page, r["at"], record) if page else None
                if got:
                    new[s].update(got)
            seen.add(r["acc"])
        if new:
            _put(new)
            out["new"] = sorted(new)
            print(f"[earnings_filed] {out['new']}", flush=True)   # the jobs process has no INFO log
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_filed] tick failed: %s", e)
    return out


def _due_now(now: datetime) -> bool:
    """The same windows as earnings_live: every tick 6-10 AM and 4-9 PM ET, every ten minutes between."""
    if now.weekday() > 4:
        return False
    return now.hour in (6, 7, 8, 9, 16, 17, 18, 19, 20) or (10 <= now.hour <= 15 and now.minute % 10 == 0
                                                             and now.second < EVERY_S)


def loop() -> None:
    time.sleep(60)
    while True:
        now = datetime.now(_ET)
        if _due_now(now):
            tick()
        time.sleep(EVERY_S)
