"""Past earnings report dates, for the screener history (owner 11-29: "every criterion possible" on a past day).

    python -m api.services.screener.earnings_history [--work /data/earnings_history_work] [--keep-zip]

The live screener's next-earnings date comes from a vendor calendar that only looks ahead, so nothing we store
says when a company reported in 2015. SEC does: every listed US company files an 8-K with Item 2.02 ("Results of
Operations and Financial Condition") when it releases earnings, and SEC's bulk submissions archive
(`submissions.zip`, every company's whole filing index, ~1.6 GB) holds each one with its filing date and the
time EDGAR accepted it. `earnings_session_resolver.filing_session` already turns that time into before the open /
after the close; this module applies it to every Item 2.02 8-K since 2001 for the screener's companies and keeps
them in DATA_DIR/earnings_history.db: `reports(ticker, report_date, session)`.

The history build (asof_scan._w_ticker_block) reads it per ticker and, for each past session, gives the row
  • next_earnings_date / days_to_earnings / earnings_session: the first report ON or after that day (the date was
    announced ahead in practice; days counted in calendar days like the live column);
  • post_earn_drift_5d: ERX's drift after the last report on or before that day (row_columns.drift_fields).

⚠️ Coverage: a company that does not file Item 2.02 (most foreign filers report on 6-K) has no dates and the
columns stay absent for it. A rare Item 2.02 that is not a quarterly release (preliminary results) counts as a
report, as the filing says it is one.

Refreshed weekly by the worker's history supervisor (asof_supervisor) before it builds sessions; the archive is
downloaded through `fundamentals_pit.sec_client` (SEC's fair-access rate and declared User-Agent) and deleted
after the parse unless --keep-zip.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sqlite3
import time
import zipfile

log = logging.getLogger(__name__)

SUBMISSIONS_URL = "https://www.sec.gov/Archives/edgar/daily-index/bulkdata/submissions.zip"
#: how old the table may be before the supervisor refreshes it
MAX_AGE_S = 7 * 86400
#: Whose dates the table holds. 2 (12-29): every company the Screener lists, by SEC's own ticker list and by the company the
#: filings store has for the ticker. Until then the 3,639 names of the old list, and none for a ticker SEC's list has dropped
#: (NorthWestern, Utz) or gives to a new parent company with no reports yet (Sysco).
HOLDS = 2
ITEM = "2.02"
FORMS = frozenset({"8-K"})


def data_dir() -> str:
    from . import snapshot_db
    return os.path.dirname(os.path.abspath(snapshot_db.get_db_path()))


def db_path() -> str:
    return os.environ.get("EARNINGS_HISTORY_DB") or os.path.join(data_dir(), "earnings_history.db")


def norm(ticker: str) -> str:
    """One spelling for class shares: SEC writes BRK-B, the screener BRK.B."""
    return str(ticker or "").upper().replace("-", ".").replace("/", ".")


def _rows(cols: dict) -> list:
    """[(filing_date, session)] for the Item 2.02 8-Ks in one block of SEC's columnar filing index."""
    from api.services import earnings_session_resolver as ESR
    out = []
    forms = cols.get("form") or []
    items = cols.get("items") or [None] * len(forms)
    acc = cols.get("acceptanceDateTime") or [None] * len(forms)
    fds = cols.get("filingDate") or [None] * len(forms)
    for form, it, a, fd in zip(forms, items, acc, fds):
        if form in FORMS and ITEM in (it or "").split(",") and fd:
            s = ESR.filing_session(a or "", fd)
            out.append((fd, s or "tbd"))
    return out


def parse_zip(path: str, universe, ciks: dict, filed_by: dict | None = None) -> dict:
    """{TICKER: [(report_date ISO, session)] ascending, one per date} for the universe's tickers. `ciks`: SEC's
    {ticker: cik} (`sec_client.company_tickers`); `filed_by`: {ticker: cik} of the filings store, whose reports count too.
    Only those companies' files are read from the archive."""
    by_cik: dict = {}
    norm_ciks = {norm(t): int(c) for t, c in (ciks or {}).items()}
    for t in universe:
        for c in {norm_ciks.get(norm(t)), (filed_by or {}).get(str(t).upper())} - {None}:
            by_cik.setdefault(int(c), []).append(str(t).upper())
    dates: dict = {}
    with zipfile.ZipFile(path) as z:
        have = set(z.namelist())
        for cik, tickers in by_cik.items():
            main = f"CIK{cik:010d}.json"
            if main not in have:
                continue
            try:
                d = json.loads(z.read(main))
            except Exception:                                          # noqa: BLE001
                continue
            got: dict = {}
            filings = d.get("filings") or {}
            for fd, s in _rows(filings.get("recent") or {}):
                got.setdefault(fd, s)
            for page in filings.get("files") or []:
                name = (page or {}).get("name")
                if not name or name not in have:
                    continue
                try:
                    for fd, s in _rows(json.loads(z.read(name))):
                        got.setdefault(fd, s)
                except Exception:                                      # noqa: BLE001
                    continue
            for t in tickers:
                for fd, s in got.items():
                    dates.setdefault(t, {}).setdefault(fd, s)
    return {t: sorted(got.items()) for t, got in dates.items()}


def filing_companies(tickers) -> dict:
    """{TICKER: cik} as the filings store has it: the company whose statements the ticker's rows carry."""
    from . import fund_trends
    out = {}
    try:
        read_one, close, _tag = fund_trends.artifact_reader()
    except Exception:                                                  # noqa: BLE001
        log.warning("[earnings-history] filings store unavailable", exc_info=True)
        return out
    try:
        for t in tickers:
            try:
                art, _found = read_one(t)
                if (art or {}).get("cik"):
                    out[str(t).upper()] = int(art["cik"])
            except Exception:                                          # noqa: BLE001
                continue
    finally:
        try:
            close()
        except Exception:                                              # noqa: BLE001
            pass
    return out


def names() -> list:
    """Whose reports are kept: every name a past day is rebuilt for that is not known to be a fund."""
    from . import asof_backfill
    return sorted(t for t, f in asof_backfill.todays_names(strict=False).items() if not f.get("is_etf"))


def write(reports: dict, path: str | None = None) -> dict:
    path = path or db_path()
    tmp = path + ".tmp"
    if os.path.exists(tmp):
        os.remove(tmp)
    c = sqlite3.connect(tmp)
    try:
        c.execute("CREATE TABLE reports (ticker TEXT NOT NULL, report_date TEXT NOT NULL, session TEXT, "
                  "PRIMARY KEY (ticker, report_date)) WITHOUT ROWID")
        c.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
        n = 0
        for t, rows in reports.items():
            c.executemany("INSERT OR REPLACE INTO reports VALUES (?, ?, ?)", [(t, d, s) for d, s in rows])
            n += len(rows)
        c.execute("INSERT INTO meta VALUES ('built_at', ?)", (str(time.time()),))
        c.execute("INSERT INTO meta VALUES ('tickers', ?)", (str(len(reports)),))
        c.execute("INSERT INTO meta VALUES ('holds', ?)", (str(HOLDS),))
        c.commit()
    finally:
        c.close()
    os.replace(tmp, path)
    return {"tickers": len(reports), "reports": n, "path": path}


def _meta(key: str, path: str | None = None):
    path = path or db_path()
    if not os.path.exists(path):
        return None
    try:
        with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as c:
            r = c.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return float(r[0]) if r else None
    except Exception:                                                  # noqa: BLE001
        return None


def built_at(path: str | None = None):
    return _meta("built_at", path)


def stale(path: str | None = None) -> bool:
    b = built_at(path)
    return b is None or time.time() - b > MAX_AGE_S or (_meta("holds", path) or 1) < HOLDS


def refresh(work: str | None = None, *, keep_zip: bool = False) -> dict:
    """Download SEC's submissions archive, parse the universe's Item 2.02 8-Ks, replace the table."""
    from api.services.fundamentals_pit import sec_client as SEC
    work = work or os.path.join(data_dir(), "earnings_history_work")
    os.makedirs(work, exist_ok=True)
    zpath = os.path.join(work, "submissions.zip")
    t0 = time.time()
    if not (keep_zip and os.path.exists(zpath)):
        if os.path.exists(zpath):
            os.remove(zpath)                      # SEC rebuilds it daily
        SEC.download(SUBMISSIONS_URL, zpath)
    whose = names()
    reports = parse_zip(zpath, whose, SEC.company_tickers(), filing_companies(whose))
    out = write(reports)
    if not keep_zip:
        try:
            os.remove(zpath)
        except OSError:
            pass
    out["seconds"] = round(time.time() - t0, 1)
    log.info("[earnings-history] %s", out)
    return out


# ── the history build's reader (worker processes) ─────────────────────────────

def read(tickers) -> dict:
    """{TICKER: [(report_date YYYYMMDD int, session)] ascending} for the tickers that have reports."""
    path = db_path()
    if not os.path.exists(path):
        return {}
    out: dict = {}
    want = [str(t).upper() for t in tickers]
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30) as c:
        for i in range(0, len(want), 500):
            part = want[i:i + 500]
            q = ",".join("?" * len(part))
            for t, d, s in c.execute(f"SELECT ticker, report_date, session FROM reports WHERE ticker IN ({q}) "
                                     "ORDER BY ticker, report_date", part):
                try:
                    out.setdefault(t, []).append((int(d.replace("-", "")), s))
                except (TypeError, ValueError):
                    continue
    return out


def _iso(ymd: int) -> str:
    s = str(ymd)
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def _expected(reports: list, session: int, coming) -> tuple | None:
    """The next report of a company whose filings show none from that day on, as the calendar had it on the first night kept
    since (`coming`: [(night, ISO date, session)], oldest first): it has not come yet, or came after the table was made.
    ⛔ Not for a company with no filed reports at all, unless a night before that day had the same date: one may have come in
    between and be in no table (a foreign company's)."""
    after = next(((d, s) for night, d, s in coming or () if night >= session), None)
    if after is None or int(after[0].replace("-", "")) < session:
        return None
    if not reports and not any(night <= session and d == after[0] for night, d, _s in coming):
        return None
    return int(after[0].replace("-", "")), after[1]


def columns_at(reports: list, session: int, coming=None) -> tuple:
    """`(columns, last report {report_date, label} or None)` for one ticker on one past session: the next report
    on or after it, and the last report on or before it (for the drift). `coming`: `_expected`."""
    if not reports and not coming:
        return {}, None
    import bisect
    dates = [d for d, _s in reports]
    i = bisect.bisect_left(dates, int(session))
    out = {}
    nxt_report = reports[i] if i < len(reports) else _expected(reports, int(session), coming)
    if nxt_report:
        d, s = nxt_report
        import datetime
        day = datetime.date(session // 10000, session // 100 % 100, session % 100)
        nxt = datetime.date(d // 10000, d // 100 % 100, d % 100)
        out = {"next_earnings_date": _iso(d), "days_to_earnings": (nxt - day).days, "earnings_session": s or "tbd"}
    j = bisect.bisect_right(dates, int(session)) - 1
    last = {"report_date": _iso(reports[j][0]), "label": None} if j >= 0 else None
    return out, last


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Rebuild the past earnings report dates from SEC's submissions archive.")
    ap.add_argument("--work", default=None)
    ap.add_argument("--keep-zip", action="store_true", help="keep (and reuse) the downloaded archive")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    print(json.dumps(refresh(a.work, keep_zip=a.keep_zip)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
