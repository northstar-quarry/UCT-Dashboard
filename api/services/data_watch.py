"""One look a day at every STORED source behind the Terminal's panels, and one message when any has stopped moving.

WHY (2026-12-23): the setup study served that day was a month old and nothing said so; a source that stops keeps answering
with its last good copy, which looks exactly like a quiet day. The big feeds already have monitors of their own (bars, the
Screener's build, breadth, fundamentals, the Morning Wire). This one covers the rest.

HOW. Each line of `CHECKS` names a source in plain words, the Terminal codes that show it, and a read of what the module
ALREADY HOLDS (`held_answer`, `peek`, a receipt, one small SQL row). Nothing here builds, fetches from a vendor or repairs.
The one exception is the last line, `number_watch`: a small daily sample of the numbers against a second source.
A read gives `{newest, refreshed}`; `sessions` and `days` say how far behind each may be.

  * A source this server has NEVER held is not a problem (its feature is off here): it is recorded as `never`, no more.
  * One that was held and now is not, or whose read fails two days running, is a problem.
  * One message a day at most, through `chart_health_alerts` (critical: Discord and email), and only when something NEW is
    late; what is still late is repeated on Mondays only, so a source waiting on someone else is not a daily nag.

`terminal_refresh.tick` calls `morning()` through the 06:00 New York hour, after the night's refreshes had their turn; the
state file says whether today was already done, so a restart neither skips nor repeats it.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, NamedTuple, Optional

from api.services.market_history import ET

_log = logging.getLogger(__name__)
HOUR_ET = 6
STATE = ("data_watch", "state_v1.json")


class Check(NamedTuple):
    name: str                                   # plain words: this is what the owner reads
    codes: str                                  # the Terminal functions that show it
    read: Callable[[], Optional[dict]]          # {"newest": date-like, "refreshed": date-like, "bad": words} or None (nothing held)
    sessions: Optional[int] = None              # `newest` may be this many market sessions behind the last one
    days: Optional[float] = None                # `refreshed` may be this many days old
    newest_days: Optional[float] = None         # `newest` may be this many calendar days old (slow publications)


def when(v: Any) -> Optional[datetime]:
    """An aware UTC time from an epoch number, an ISO text or a plain day; None when it is none of them."""
    if isinstance(v, bool) or v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return datetime.fromtimestamp(v, timezone.utc) if v > 1e8 and v < 1e11 else when(str(int(v)))
    s = str(v).strip()
    if len(s) == 8 and s.isdigit():
        s = f"{s[:4]}-{s[4:6]}-{s[6:]}"
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    return d.replace(tzinfo=timezone.utc) if d.tzinfo is None else d.astimezone(timezone.utc)


def sessions_behind(newest: date, today: date) -> int:
    """Finished market sessions after `newest` and before `today` (this runs before the open, so today has none yet)."""
    from api.services.data_freshness import is_session
    d, n = newest + timedelta(days=1), 0
    while d < today:
        n += is_session(d)
        d += timedelta(days=1)
    return n


def _said(day: Optional[datetime]) -> str:
    return f"{day:%b} {day.day}, {day.year}" if day else "an unknown day"


def judge(c: Check, got: Optional[dict], now: datetime) -> Optional[str]:
    """Pure: what is wrong, in words, or None. `got` None = nothing held (the caller knows whether it ever was)."""
    if not got:
        return "it holds nothing now"
    if got.get("bad"):
        return str(got["bad"])
    newest, refreshed = when(got.get("newest")), when(got.get("refreshed"))
    if c.sessions is not None or c.newest_days is not None:
        if newest is None:
            return "its newest day could not be read"
        if c.sessions is not None and sessions_behind(newest.date(), now.astimezone(ET).date()) > c.sessions:
            return f"its newest day is {_said(newest)}"
        if c.newest_days is not None and (now - newest).total_seconds() > c.newest_days * 86400:
            return f"its newest day is {_said(newest)}"
    if c.days is not None:
        if refreshed is None:
            return "the time of its last update could not be read"
        if (now - refreshed).total_seconds() > c.days * 86400:
            return f"it was last updated on {_said(refreshed)}"
    return None


# ── the reads ────────────────────────────────────────────────────────────────────────────────

def _held(module: str, get: Callable[[Any], Any], newest: str = "", refreshed: str = "") -> Callable[[], Optional[dict]]:
    """A read of a module's held answer: `get(module)` gives the answer or `(answer, how)`; dotted names pick the fields."""
    def pick(doc, path):
        for k in path.split("."):
            doc = doc.get(k) if isinstance(doc, dict) else None
        return doc

    def read():
        import importlib
        got = get(importlib.import_module("api.services." + module))
        doc, how = got if isinstance(got, tuple) else (got, "held")
        if not isinstance(doc, dict) or not doc or how == "not_held":
            return None
        if how == "unreadable":
            return {"bad": "its stored file cannot be read"}
        return {"newest": pick(doc, newest) if newest else None, "refreshed": pick(doc, refreshed) if refreshed else None}
    return read


def _sql(path: Callable[[], str], query: str, to: str = "newest") -> Callable[[], Optional[dict]]:
    def read():
        p = path()
        if not os.path.exists(p):
            return None
        with closing(sqlite3.connect(f"file:{p}?mode=ro", uri=True, timeout=20)) as c:
            row = c.execute(query).fetchone()
        return {to: row[0]} if row and row[0] else None
    return read


def _estimates_path() -> str:
    from api.services import estimate_history
    return estimate_history.db_path()


def _ftd():
    from api.services import ftd_dataset
    got, new = ftd_dataset.receipt(), ftd_dataset._market_newest()
    return {"refreshed": got["finished_at"], "newest": new[3] if new else None} if got else None


def _iv_rank():
    from api.services.research import iv_rank_leaders
    doc, how = iv_rank_leaders.read_rank_map()
    return None if how == "not_held" else {"bad": "its stored file cannot be read"} if doc is None else {"newest": doc.get("session")}


def _tide():
    from api.services.options_analytics import tide_history
    day = tide_history.history("all", 1).get("latest_session")
    return {"newest": day} if day else None


def _darkpool():
    from api import darkpool_db
    path = getattr(darkpool_db, "DB_PATH", None) or getattr(darkpool_db, "_DB_PATH", None)
    if not path or not os.path.exists(str(path)):
        return None
    with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=20)) as c:
        days = [darkpool_db.parse_date_to_sortable(r[0]) for r in c.execute("SELECT DISTINCT date FROM darkpool_trades")]
    days = [str(d) for d in days if d]
    if not days:
        return None
    from api import darkpool_flatfile_jobs
    owed = darkpool_flatfile_jobs.late(datetime.now(ET))
    if owed:                                    # the watched names are in; every other stock's prints are not
        return {"bad": "the file with every stock's prints is not in for "
                       + ", ".join(_said(when(d.isoformat())) for d in owed)}
    return {"newest": max(days)}


def _cot():
    from api.services import cot_service
    held = cot_service.get_latest_date()
    if not held:
        return None
    # a day of grace: the report due yesterday may be read this morning
    want = cot_service.expected_latest_report_date(datetime.now(ET) - timedelta(days=1))
    return {"bad": f"its newest report is of {_said(when(held))}, and one for {_said(when(want.isoformat()))} is out"} \
        if when(held).date() < want else {"newest": held}


def _cot_finer():
    from api.services import cot_finer
    got = cot_finer.last_run()
    return {"refreshed": got["at"]} if got else None


def _implied():
    from api.services import implied_store
    day = implied_store.latest_capture_date()
    return {"newest": day} if day else None


def _ratings():
    from api.services.research import ratings_db
    at = ratings_db.status().get("last_computed_at")
    return {"refreshed": at} if at else None


def _etfs():
    from api.services import single_stock_etfs
    at = single_stock_etfs.status().get("last_success_at")
    return {"refreshed": at} if at else None


def _side_pull(name: str):
    def read():
        from api.services.screener import side_pulls
        at = side_pulls.file_moment(name)
        return {"refreshed": at} if at else None
    return read


def _econ():
    from api.services.econ import serving
    code, doc, _etag = serving.status()
    if code != 200:
        return {"bad": "its status cannot be read"}
    series = [s for s in doc.get("series") or [] if isinstance(s, dict)]
    late = sorted(str(s.get("symbol")) for s in series if s.get("state") in ("DELAYED", "SOURCE_UNAVAILABLE"))
    # Refused by UCT's own checks AND behind its release (2026-12-24: the Fed's rates stood two weeks old in this state
    # and nothing said so; a refusal while the newest period is held is the next poll's business).
    refused = sorted(str(s.get("symbol")) for s in series if s.get("state") == "VALIDATION_FAILED"
                     and str(s.get("latest_period") or "") < str(s.get("expected_period") or ""))
    said = [f"{len(names)} {'series is' if len(names) == 1 else 'series are'} {what}: {', '.join(names[:8])}{' and more' if len(names) > 8 else ''}"
            for names, what in ((refused, "refused by our own checks"), (late, "late")) if names]
    if said:
        return {"bad": "; ".join(said)}
    return {"refreshed": (doc.get("service") or {}).get("published_at")}


def _market_cap():
    from api.services.marketcap import pit_serving
    code, doc, _etag = pit_serving.status()
    if code != 200:
        return {"bad": "its status cannot be read"}
    cur = doc.get("currentness") or {}
    lag = cur.get("lag_sessions")
    return {"bad": f"it is {lag} market days behind" if lag else f"its last build says {cur.get('state')}"} \
        if cur.get("state") in ("STALE", "BUILD_FAILED", "PRICE_HOLD") else {"newest": (doc.get("knowledge") or {}).get("latest_valued_session")}


def _screener_record():
    """The Screener's record of each day. A night built on the day before's prices is filed under that older day, so it shows
    here as a missing session (measured 2026-12-22: Monday's build used Friday's prices and nothing said so)."""
    from api.services.data_freshness import is_session
    from api.services.screener import asof_archive
    held = {str(s) for s in asof_archive.available_sessions()}
    if not held:
        return None
    newest, today = when(max(held)).date(), datetime.now(ET).date()
    if sessions_behind(newest, today):
        return {"newest": newest.isoformat()}
    recent = [d for d in (today - timedelta(days=n) for n in range(1, 15)) if is_session(d)][3:]      # refilled within three sessions
    gaps = sorted(d for d in recent if d.strftime("%Y%m%d") not in held)
    return {"bad": f"it has no record of {', '.join(f'{d:%b} {d.day}' for d in gaps)}"} if gaps else {"newest": newest.isoformat()}


def _numbers():
    """Not a source: a sample of the numbers themselves against a second source (number_watch)."""
    from api.services import number_watch
    return number_watch.reading()


def _filed_fundamentals():
    from api.services import data_sync
    raw = data_sync.get_bytes("fundamentals_pit/v5/CURRENT.json")
    return {"refreshed": json.loads(raw).get("published_at")} if raw else None


NUMBERS = "The numbers against a second source"
CHECKS = (
    Check("Treasury yields", "RATES", _held("treasury_yields", lambda m: m.held_answer(), "as_of", "read_at"), sessions=3),
    Check("Treasury real yields", "RATES", _held("treasury_real_yields", lambda m: m._held.peek(), "as_of", "read_at"), sessions=3),
    Check("Treasury auctions", "AUCT", _held("treasury_auctions", lambda m: m._held.peek(), "results_through", "read_at"), days=4),
    Check("Mergers", "MNA", _held("mergers", lambda m: m._latest.peek(), "", "read_at"), days=3),
    Check("Index changes", "IDXC", _held("index_changes", lambda m: m._held.peek(), "", "read_at"), days=4),
    Check("Dividends and splits ahead", "DVD", _held("dividends_market", lambda m: m.peek(), "", "read_at"), days=3),
    Check("Market history", "MKTH", _held("market_history", lambda m: m.held_answer(), "data_through"), sessions=2),
    Check("Earnings season by sector", "ERNSC", _held("sector_earnings", lambda m: m.peek(), "", "built_at"), days=4),
    Check("How setups acted", "SETH", _held("setup_history", lambda m: m.held_study(), "", "built_at"), days=10),
    Check("Sector and industry groups", "GRP, GRPS", _held("group_stats", lambda m: m.held_answer(), "built_for"), sessions=2),
    Check("Analyst estimate history", "EEH, EEHSC", _sql(_estimates_path, "SELECT MAX(session) FROM estimate_job WHERE state='done'"), sessions=1),
    Check("Fails to deliver", "FTD", _ftd, days=3, newest_days=50),
    Check("Fund holdings (N-PORT)", "OWN", _held("fund_holders_nport", lambda m: m.receipt(), "", "finished_at"), days=3),
    Check("Insider buying clusters", "INS", _held("insider_clusters_sec", lambda m: m.held_answer(), "", "read_at"), days=5),
    Check("Filing text search", "FSRC", _held("filing_search", lambda m: m.receipt(), "", "finished_at"), days=3),
    Check("IV rank (from the options log)", "OSCR, IVH, OIC", _iv_rank, sessions=1),
    Check("Options tide by day", "TIDEH", _tide, sessions=1),
    Check("Dark pool prints", "DP, LVL", _darkpool, sessions=1),
    Check("COT", "COT", _cot),
    Check("COT by trader type", "COT", _cot_finer, days=10),
    Check("Short interest", "SHRTS", _held("short_data", lambda m: m.held_market_rows(), "settlement_date"), newest_days=38),
    Check("Themes on earnings calls", "TSRC, CEOS", _held("call_themes", lambda m: m.held_themes(), "", "built_at"), days=4),
    Check("Priced earnings moves", "EXMV, ERNS", _implied, newest_days=8),
    Check("Rating ranks", "RTG", _ratings, days=4),
    Check("Single-stock ETFs", "ETF", _etfs, days=5),
    Check("Analyst ratings for the Screener", "SCR", _side_pull("analyst_pass"), days=4),
    Check("Insider buys for the Screener", "SCR", _side_pull("insider_capture"), days=4),
    Check("Earnings dates for the Screener", "SCR", _side_pull("earnings_dates"), days=4),
    Check("Options premium for the Screener", "SCR", _side_pull("opt_flow"), days=4),
    Check("The Screener's daily record", "SCR, SINCE, TABLE", _screener_record, sessions=0),
    Check("Economic releases", "ECON, LIQ", _econ, days=0.25),
    Check("Market cap history", "CAP", _market_cap, sessions=2),
    Check("Company financials from SEC filings", "FUND", _filed_fundamentals, days=5),
    Check(NUMBERS, "CAP, FUND, SHRTS", _numbers, newest_days=2),
)


# ── one look ─────────────────────────────────────────────────────────────────────────────────

def _state_path() -> Optional[str]:
    base = os.environ.get("DATA_DIR", "/data")
    return os.path.join(base, *STATE) if os.path.isdir(base) else None


def read_state() -> dict:
    try:
        with open(_state_path(), encoding="utf-8") as fh:
            got = json.load(fh)
        return got if isinstance(got, dict) else {}
    except (OSError, TypeError, ValueError):
        return {}


def _write_state(doc: dict) -> None:
    path = _state_path()
    if not path:
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    os.replace(tmp, path)


def look(before: Optional[dict] = None, now: Optional[datetime] = None, checks=CHECKS) -> dict:
    """`{name: {state: ok | late | failed | never, newest, refreshed, why, codes}}`. Reads only."""
    before, now, out = before or {}, now or datetime.now(timezone.utc), {}
    for c in checks:
        old = before.get(c.name) or {}
        row: dict = {"codes": c.codes, "why": None, "newest": None, "refreshed": None}
        try:
            got = c.read()
        except Exception as exc:  # noqa: BLE001 -- one source's fault is that source's line
            # once may be a restart or a locked file; the second day running it is told
            row.update(state="late" if old.get("state") in ("failed", "late") else "failed", why=f"it could not be read ({type(exc).__name__})")
            out[c.name] = {**row, "held": bool(old.get("held"))}
            continue
        if not got and not old.get("held"):
            out[c.name] = {**row, "state": "never", "held": False}
            continue
        why = judge(c, got, now)
        row.update({k: str(got[k]) for k in ("newest", "refreshed") if got and got.get(k) is not None})
        out[c.name] = {**row, "state": "late" if why else "ok", "why": why, "held": True, **({"names": got["names"]} if got and got.get("names") else {})}
    return out


def message(rows: dict, before: Optional[dict] = None, monday: bool = False) -> Optional[str]:
    """Everything late, when something is newly late (or it is Monday); None otherwise."""
    late = [(n, r) for n, r in rows.items() if r["state"] == "late"]

    def fresh(n, r):                            # newly late, or a number newly found wrong
        old = (before or {}).get(n) or {}
        return old.get("state") != "late" or bool(set(r.get("names") or ()) - set(old.get("names") or ()))
    if not late or not (monday or any(fresh(n, r) for n, r in late)):
        return None
    stopped, wrong = [(n, r) for n, r in late if n != NUMBERS], [r for n, r in late if n == NUMBERS]
    out = []
    if stopped:
        out += ["1 Terminal source has stopped updating:" if len(stopped) == 1 else f"{len(stopped)} Terminal sources have stopped updating:",
                *(f"- {n} ({r['codes']}): {r['why']}." for n, r in stopped), "Members still see the last good copy of each."]
    out += [f"A number on the Terminal may be wrong: {r['why']}." for r in wrong]
    return "\n".join(out)


def morning(now: Optional[datetime] = None) -> Optional[str]:
    """Once a day, inside the 06:00 New York hour: look, remember, and say what is late. None when it is not its turn."""
    now = now or datetime.now(timezone.utc)
    local = now.astimezone(ET)
    day = local.date().isoformat()
    state = read_state()
    if local.hour != HOUR_ET or state.get("day") == day:
        return None
    rows = look(state.get("rows"), now)
    _write_state({"day": day, "at": now.isoformat(timespec="seconds"), "rows": rows})
    said = message(rows, state.get("rows"), monday=local.weekday() == 0)
    if said:
        from api.services import chart_health_alerts
        chart_health_alerts.emit(f"terminal_data_watch:{day}", "critical", said, {"late": [n for n, r in rows.items() if r["state"] == "late"]})
    n = {s: sum(1 for r in rows.values() if r["state"] == s) for s in ("ok", "late", "failed", "never")}
    return f"data watch: {n}"


if __name__ == "__main__":                       # a look by hand: python -m api.services.data_watch (reads only, tells no one)
    for _n, _r in look(read_state().get("rows")).items():
        print(f"{_r['state']:6} {_n}: newest={_r['newest']} refreshed={_r['refreshed']} {_r['why'] or ''}")
