"""⭐⭐ E108 (2026-11-30) -- FOUR MORE DATA FAMILIES A FORMULA READS, under the owner's data ruling of 2026-11-30 ("we have
approval for all data", owner ruling OR-2026-11-30-ALL-DATA; licensing register T-108), each through the financial door's dated points
(`pine_financial.build_fields`, dispatched by `pine_financial_uct.field`) and placed POINT IN TIME exactly as Units 3-7
and Part I2 place theirs: a point is ``{publicAt, knownFrom, v, periodEnd, method, staleFrom}``, ``knownFrom`` is the
first session whose close is at or after the instant the value became public (`pine_financial.known_from`), ``v: None``
is a GAP (never the older value carried), and a field's history begins at its first value, said by name.

  * ``options_oi_log``     OPTIONS OPEN INTEREST from UCT's own options log (`options_universe_log`: the whole market's
                           option chain recorded once a session after the close, never backfilled from a vendor), the
                           per-underlying summary's ``call_oi`` / ``put_oi``. Open interest is the clearing house's
                           count as of the PREVIOUS close, published that morning; the log reads it after the session
                           closes, so the session's file is known from that session (the ATM IV's own placement,
                           ``pine_financial.options_points_of``). The log already records it every session, so this is
                           the daily record the owner asked for: history begins with the log's first session (it began
                           2026-09-30), and a session the log did not record is a gap. The newest point IS the current
                           figure. The put / call ratio is put over call of the same session (no call open interest: a
                           gap).
  * ``analyst_actions``    analyst UPGRADES / DOWNGRADES per session, from the dated store the nightly analyst pass
                           writes (`analyst_history`, source ``fmp``: each firm's action under its own action date). The
                           time of day is not held, so an action dated ``d`` is known from the session AFTER ``d``
                           (``_after_day``), never on ``d`` itself. A day counts as READ only when a nightly pass whose
                           30-day window covers it ran after the store began recording (its first ``recorded_at``); every
                           session of the read span is a point (0 when no action), and a session one of whose days was
                           not read is a gap, never 0.
  * ``analyst_timeline``   the CONSENSUS RATING and the CONSENSUS PRICE TARGET as the nightly pass observed them
                           (`analyst_pass.analyst_timeline`, append-only, one row per observation), each known from the
                           first session whose close follows the instant it was fetched; never backfilled. The rating is
                           scored 5 strong buy, 4 buy, 3 hold, 2 sell, 1 strong sell (any other label: a gap).
  * ``institutional_13f``  13F INSTITUTIONAL OWNERSHIP (holders, shares held, the quarter-over-quarter change in shares)
                           of the newest quarter whose 13F filing window has closed, snapshotted by UCT into its own
                           first-write-wins ledger (`thirteenf_pit`) at most once a day per symbol, ONLY for the symbols a
                           member's indicator asks for (the financial refresh's own pool: a bounded fetch). Each snapshot
                           is known from the later of the instant UCT took it and the day after the quarter's 45-day
                           filing deadline, never the quarter's end; a quarter's figure as an aggregator holds it today
                           can include filings made later, so nothing earlier than a snapshot UCT took is ever drawn and
                           history begins with UCT's first snapshot of the symbol. ⚠️ NOT built from EDGAR's own
                           information tables: "who holds this stock" needs a CUSIP join across every filer
                           (`edgar_ownership` module notes: blocked on CUSIP's terms), so the aggregate is read through
                           UCT's licensed 13F aggregator (`fmp_client.get_institutional_ownership_summary`).
  * ``earnings_timing``    the EARNINGS REPORT SESSION (1 before the open, 2 after the close, 3 during the session) from
                           the earnings calendar's ``hour`` (`finnhub_client.fh_get`, ``/calendar/earnings``: the only
                           calendar UCT pulls that carries it), read on the financial refresh's pool. A past report's
                           session is known from the session AFTER its date (the reported quarters' own placement) and
                           carried until the next report; a report the calendar gives no session for is a gap. The NEXT
                           report's session is a CURRENT value only (`held_hours`, the read held in memory), as the next
                           report's date is.

  * ``darkpool_daily``     (D3-B, 2026-12-01) a symbol's DARK-POOL BLOCK NOTIONAL and PRINT COUNT per session, from
                           UCT's own off-exchange prints (``darkpool.db`` ``darkpool_trades``: Massive off-exchange
                           prints of $4M notional or more, 07:00-19:00 ET, the screener's ``dp_notional_1d`` /
                           ``dp_prints_1d`` definition, ``screener/darkpool_agg.py``). A session's prints are posted
                           that night and the all-symbol flat file for it lands the next morning, so a session's total
                           is known from the session AFTER it (``_after_day``), never on it, and stands for that one
                           session. A session with no qualifying print found has no value (never 0: no block, blocks
                           under the floor and a symbol not polled read the same). History begins at the oldest session
                           the store still keeps (it keeps about 120 sessions); nothing older exists.

LICENCE: every field names its vendor and data class (`pineDataCatalog.json`, ``licence``) and is served only when the
licensing table clears it for member display (`pine_financial_uct.field_licence_refusal`, before this module is asked).
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import time
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from typing import Optional

log = logging.getLogger("pine_financial")

MORE_STORES = ("options_oi_log", "analyst_actions", "analyst_timeline", "institutional_13f", "earnings_timing",
               "darkpool_daily")
#: A session's dark-pool total is the total of ONE session: never carried onto the next.
DP_STALE_DAYS = 1

#: Calendar days a daily options-log value stays in force with no newer one (the ATM IV's own).
OI_STALE_DAYS = 5
#: An action count is the count of ONE session: never carried onto the next.
ACTION_STALE_DAYS = 1
#: The nightly pass reaches every ticker at least once a week (`analyst_pass._FRESHNESS_SECONDS`, 8 days).
TIMELINE_STALE_DAYS = 8
#: The days before a pass's own date its grade read covers (`analyst_pass._fetch_grade_actions_30d`).
ACTION_WINDOW_DAYS = 30
#: A 13F snapshot stays in force for a quarter and its filing window (the next one replaces it).
THIRTEENF_STALE_DAYS = 140
#: The 13F filing deadline: 45 days after the quarter's end (Form 13F, General Instruction 1).
THIRTEENF_DEADLINE_DAYS = 45

CONSENSUS_SCORE = {"strong buy": 5.0, "buy": 4.0, "hold": 3.0, "sell": 2.0, "strong sell": 1.0}
#: The earnings calendar's report session (`hour`) as a number: 1 before the open, 2 after the close, 3 during it.
SESSION_CODE = {"bmo": 1.0, "amc": 2.0, "dmh": 3.0}
#: How far back and ahead one calendar read asks (its symbol history is patchy: what it does not answer is not drawn).
TIMING_BACK_DAYS = 3 * 365
TIMING_AHEAD_DAYS = 120
#: The calendar reads held in memory for the CURRENT next-report session (`held_hours`): ``{SYM: doc}``.
_HOURS: dict = {}
_HOURS_MAX = 512


def _uct():
    from api.services import pine_financial_uct
    return pine_financial_uct


def _et_day(t: float) -> date:
    from api.services.fundamentals_pit.filings import ET
    return datetime.fromtimestamp(float(t), tz=timezone.utc).astimezone(ET).date()


def _pt(public_at: float, kf: str, v: Optional[float], period_end: str, days: int) -> dict:
    return {"publicAt": int(public_at), "knownFrom": kf, "v": v, "periodEnd": period_end,
            "method": "gap" if v is None else "direct",
            "staleFrom": None if v is None else (date.fromisoformat(kf) + timedelta(days=days)).isoformat()}


# ── options open interest ────────────────────────────────────────────────────────────────────────────────────────
def oi_points(series: str, doc: Optional[dict]) -> list[dict]:
    """``{"rows": [[session, call_oi, put_oi] | [session, None, None]], ...}`` (`read_oi`): one point per logged
    session, known from that session (public at its close). ``call_oi`` / ``put_oi`` the totals; ``put_call_oi`` put
    over call (no call open interest: a gap)."""
    u, pf = _uct(), _uct()._pf()
    out = []
    for r in (doc or {}).get("rows") or []:
        if not isinstance(r, (list, tuple)) or len(r) < 3:
            continue
        d = u._day(r[0])
        close = pf._session_close_utc(d) if d is not None else None
        if close is None:
            continue
        c, p = u._num(r[1]), u._num(r[2])
        if series == "call_oi":
            v = c
        elif series == "put_oi":
            v = p
        else:
            v = round(p / c, 4) if c and p is not None else None
        out.append(_pt(close.timestamp(), d.isoformat(), v, d.isoformat(), OI_STALE_DAYS))
    return out


def read_oi(sym: str) -> Optional[dict]:
    """The options log's per-session open interest for ``sym`` (`log_history._rows`: the same mirror the straddle
    history reads; nothing is fetched from a vendor)."""
    from api.services.options_analytics import log_history
    from api.services.research import iv_history
    s = iv_history.normalize_symbol(sym)
    if not s:
        return None
    _store, _manifests, rows = log_history._rows(s)
    return {"rows": [[d, (r or {}).get("call_oi"), (r or {}).get("put_oi")] if r else [d, None, None]
                     for d, r in rows]}


# ── analyst actions and the consensus ────────────────────────────────────────────────────────────────────────────
def _covered_days(doc: dict) -> set:
    """The action dates the nightly pass has READ for this ticker since the store began recording: each observation
    (pass date ``P``) covers ``P - ACTION_WINDOW_DAYS`` .. ``P - 1``."""
    began = _uct()._num(doc.get("recordingBegan"))
    out: set = set()
    if began is None:
        return out
    for r in doc.get("timeline") or []:
        f = _uct()._num(r[1]) if isinstance(r, (list, tuple)) and len(r) >= 2 else None
        if f is None or f < began:
            continue
        p = _et_day(f)
        for k in range(1, ACTION_WINDOW_DAYS + 1):
            out.add(p - timedelta(days=k))
    return out


def action_points(series: str, doc: Optional[dict]) -> list[dict]:
    """Upgrades (``analyst_upgrades``) or downgrades (``analyst_downgrades``) per session: every session from the first
    read day's to the last read day's is a point, the count of actions dated on the days it is the first session AFTER
    (0 when none), a gap when one of those days was not read."""
    u, pf = _uct(), _uct()._pf()
    if not isinstance(doc, dict):
        return []
    want = "upgrade" if series == "analyst_upgrades" else "downgrade"
    covered = _covered_days(doc)
    if not covered:
        return []
    counts: dict = {}
    for r in doc.get("actions") or []:
        if isinstance(r, (list, tuple)) and len(r) >= 2 and str(r[1]).lower() == want:
            d = u._day(r[0])
            if d is not None:
                counts[d] = counts.get(d, 0) + 1
    sums: dict = {}
    d, last = min(covered), max(covered)
    # ⛔ the first and last sessions also count days OUTSIDE the read span (a weekend before or after it): a gap
    for edge, past in ((d, d - timedelta(days=1)), (last, last + timedelta(days=1))):
        kf = pf.known_from(u._after_day(edge))
        if kf is not None and kf == pf.known_from(u._after_day(past)):
            sums[kf] = None
    while d <= last:
        kf = pf.known_from(u._after_day(d))
        if kf is not None:
            if d not in covered:
                sums[kf] = None
            elif sums.get(kf, 0) is not None:
                sums[kf] = sums.get(kf, 0) + counts.get(d, 0)
        d += timedelta(days=1)
    out = []
    for kf in sorted(sums):
        close = pf._session_close_utc(date.fromisoformat(kf))
        if close is None:
            continue
        v = sums[kf]
        out.append(_pt(close.timestamp(), kf, None if v is None else float(v), kf, ACTION_STALE_DAYS))
    return out


def timeline_points(series: str, doc: Optional[dict]) -> list[dict]:
    """The consensus rating (``analyst_rating``) or price target (``price_target``) of each nightly observation, known
    from the first session whose close follows the instant it was fetched (the latest observation of a session
    stands for it)."""
    u, pf = _uct(), _uct()._pf()
    by_kf: dict = {}
    for r in (doc or {}).get("timeline") or []:
        if not isinstance(r, (list, tuple)) or len(r) < 4:
            continue
        f = u._num(r[1])
        kf = pf.known_from(f) if f is not None else None
        if kf is None:
            continue
        if series == "analyst_rating":
            v = CONSENSUS_SCORE.get(str(r[2] or "").strip().lower())
        else:
            v = u._num(r[3])
            v = v if v is not None and v > 0 else None
        if kf not in by_kf or f >= by_kf[kf][0]:
            by_kf[kf] = (f, v)
    return [_pt(f, kf, v, kf, TIMELINE_STALE_DAYS) for kf, (f, v) in sorted(by_kf.items())]


def _ro(path: str):
    return sqlite3.connect("file:" + path.replace("\\", "/") + "?mode=ro", uri=True, timeout=5)


def read_analyst(sym: str) -> Optional[dict]:
    """``{"actions": [[date, action]], "recordingBegan": t, "timeline": [[pass_date, fetched_at, consensus,
    pt_target]]}`` from the analyst pass's own store, read-only (a server without it creates none: None)."""
    from api.services.screener import analyst_pass
    path = analyst_pass.get_db_path()
    if not os.path.exists(path):
        return None
    s = str(sym or "").upper()
    out: dict = {"actions": [], "recordingBegan": None, "timeline": []}
    with closing(_ro(path)) as c:
        tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "analyst_actions_dated" in tables:
            out["actions"] = [list(r) for r in c.execute(
                "SELECT action_date, action FROM analyst_actions_dated WHERE source='fmp' AND ticker=? "
                "ORDER BY action_date", (s,))]
            out["recordingBegan"] = c.execute(
                "SELECT MIN(recorded_at) FROM analyst_actions_dated WHERE source='fmp'").fetchone()[0]
        if "analyst_timeline" in tables:
            out["timeline"] = [list(r) for r in c.execute(
                "SELECT pass_date, fetched_at, consensus, pt_target FROM analyst_timeline WHERE ticker=? "
                "ORDER BY fetched_at", (s,))]
    return out


# ── 13F institutional ownership ──────────────────────────────────────────────────────────────────────────────────
def thirteenf_db_path() -> str:
    return os.environ.get("THIRTEENF_PIT_DB_PATH",
                          os.path.join(os.environ.get("DATA_DIR", "/data"), "thirteenf_pit.db"))


_13F_SQL = """CREATE TABLE IF NOT EXISTS thirteenf_pit (
    symbol TEXT NOT NULL, fetch_day TEXT NOT NULL, fetched_at REAL NOT NULL, year INTEGER, quarter INTEGER,
    holders REAL, shares REAL, last_shares REAL,
    PRIMARY KEY (symbol, fetch_day)
)"""


def _quarter_end(year: int, q: int) -> date:
    nxt = date(year + (q == 4), 1 if q == 4 else 3 * q + 1, 1)
    return nxt - timedelta(days=1)


def thirteenf_points(series: str, rows: Optional[list]) -> list[dict]:
    """Ledger rows ``[fetched_at, year, quarter, holders, shares, last_shares]``: each snapshot known from the later of
    its fetch and the day after its quarter's filing deadline. ``holders_13f`` / ``shares_13f`` as held;
    ``shares_13f_change`` the percent change of shares held from the quarter before (none held before: a gap). A
    snapshot that held nothing is not a point."""
    u, pf = _uct(), _uct()._pf()
    by_kf: dict = {}
    for r in rows or []:
        if not isinstance(r, (list, tuple)) or len(r) < 6:
            continue
        f, y, q = u._num(r[0]), r[1], r[2]
        if f is None or not isinstance(y, int) or q not in (1, 2, 3, 4):
            continue
        holders, shares, last = u._num(r[3]), u._num(r[4]), u._num(r[5])
        if holders is None and shares is None:
            continue
        deadline = _quarter_end(y, q) + timedelta(days=THIRTEENF_DEADLINE_DAYS)
        t = max(f, u._after_day(deadline))
        kf = pf.known_from(t)
        if kf is None:
            continue
        if series == "holders_13f":
            v = holders
        elif series == "shares_13f":
            v = shares
        else:
            v = round((shares - last) / last * 100.0, 4) if shares is not None and last else None
        if kf not in by_kf or t >= by_kf[kf][0]:
            by_kf[kf] = (t, v, _quarter_end(y, q).isoformat())
    return [_pt(t, kf, v, pe, THIRTEENF_STALE_DAYS) for kf, (t, v, pe) in sorted(by_kf.items())]


def _fetch_13f(sym: str) -> Optional[tuple]:
    """``(year, quarter, holders, shares, last_shares)`` of the newest quarter whose filing window has closed and the
    aggregator answers for, or None (nothing answered)."""
    from api.services import fmp_client
    from api.services.research import ownership
    for year, q in ownership._recent_quarters():
        body = fmp_client.body_or_none(fmp_client.get_institutional_ownership_summary, sym, year=year, quarter=q,
                                       timeout=8)
        row = body[0] if isinstance(body, list) and body else body if isinstance(body, dict) else None
        if isinstance(row, dict) and row:
            u = _uct()
            return (year, q, u._num(row.get("investorsHolding")), u._num(row.get("numberOf13Fshares")),
                    u._num(row.get("lastNumberOf13Fshares")))
    return None


def read_13f(sym: str, now: Optional[float] = None, fetch=None) -> Optional[list]:
    """The symbol's ledger rows, oldest first, after AT MOST ONE fetch a day (a fetch that answers nothing is recorded
    as such, so it is not retried that day). Runs on the financial refresh's background pool only."""
    now = time.time() if now is None else float(now)
    s = str(sym or "").upper()
    if not s:
        return None
    path = thirteenf_db_path()
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    day = _et_day(now).isoformat()
    with closing(sqlite3.connect(path, timeout=10)) as c:
        c.execute(_13F_SQL)
        if not c.execute("SELECT 1 FROM thirteenf_pit WHERE symbol=? AND fetch_day=?", (s, day)).fetchone():
            got = (fetch or _fetch_13f)(s)
            y, q, h, sh, last = got if got else (None, None, None, None, None)
            c.execute("INSERT OR IGNORE INTO thirteenf_pit VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                      (s, day, now, y, q, h, sh, last))
            c.commit()
        return [list(r) for r in c.execute(
            "SELECT fetched_at, year, quarter, holders, shares, last_shares FROM thirteenf_pit WHERE symbol=? "
            "ORDER BY fetched_at", (s,))]


# ── the earnings report session ──────────────────────────────────────────────────────────────────────────────────
def session_points(doc: Optional[dict]) -> list[dict]:
    """``{"fetchedAt": t, "hours": {report date: hour}}`` (`read_timing`): one point per report dated BEFORE the read's
    own day, known from the session AFTER its date (exactly the reported quarters' placement: the report is a past
    event once that session opens), carried until the next report (no ``staleFrom``). A report whose session the
    calendar does not give is a gap."""
    u, pf = _uct(), _uct()._pf()
    if not isinstance(doc, dict) or u._num(doc.get("fetchedAt")) is None:
        return []
    today = _et_day(doc["fetchedAt"])
    out = []
    for day, hour in sorted((doc.get("hours") or {}).items()):
        d = u._day(day)
        if d is None or d >= today:
            continue
        t = u._after_day(d)
        kf = pf.known_from(t)
        if kf is None:
            continue
        v = SESSION_CODE.get(str(hour or "").strip().lower())
        out.append({"publicAt": int(t), "knownFrom": kf, "v": v, "periodEnd": d.isoformat(),
                    "method": "gap" if v is None else "direct", "staleFrom": None})
    return out


def read_timing(sym: str, now: Optional[float] = None, fetch=None) -> Optional[dict]:
    """One earnings calendar read for ``sym`` (the financial refresh's background pool only, at most once per
    ``pine_financial.TTL_S``): ``{"fetchedAt", "hours": {date: hour}}``, also held in memory for the current
    next-report session. None when the calendar did not answer (its key unset, a failure)."""
    now = time.time() if now is None else float(now)
    s = str(sym or "").upper()
    if not s:
        return None
    if fetch is None:
        from api.services import finnhub_client
        fetch = finnhub_client.fh_get
    today = _et_day(now)
    data = fetch("/calendar/earnings", {"symbol": s, "from": (today - timedelta(days=TIMING_BACK_DAYS)).isoformat(),
                                        "to": (today + timedelta(days=TIMING_AHEAD_DAYS)).isoformat()}, timeout=8)
    rows = data.get("earningsCalendar") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return None
    hours = {}
    for r in rows:
        if isinstance(r, dict) and str(r.get("symbol") or "").upper() == s and _uct()._day(r.get("date")):
            hours[str(r["date"])[:10]] = str(r.get("hour") or "").strip().lower()
    doc = {"fetchedAt": now, "hours": hours}
    _HOURS[s] = doc
    while len(_HOURS) > _HOURS_MAX:
        _HOURS.pop(next(iter(_HOURS)))
    return doc


# ── the dark pool, per session (D3-B) ─────────────────────────────────────────────────────────────────────────────
def dp_points(series: str, doc: Optional[dict]) -> list[dict]:
    """``{"rows": [[YYYY-MM-DD, notional, prints], ...]}`` (`read_dp`): one point per session with a qualifying print,
    known from the session AFTER it. ``dp_notional`` the summed notional, ``dp_prints`` the count."""
    u, pf = _uct(), _uct()._pf()
    out = []
    for r in (doc or {}).get("rows") or []:
        if not isinstance(r, (list, tuple)) or len(r) < 3:
            continue
        d = u._day(r[0])
        if d is None or pf._session_close_utc(d) is None:
            continue
        after = u._after_day(d)
        kf = pf.known_from(after)
        if kf is None:
            continue
        v = u._num(r[1] if series == "dp_notional" else r[2])
        if v is None or v <= 0:
            continue
        out.append(_pt(after, kf, v, d.isoformat(), DP_STALE_DAYS))
    return out


def read_dp(sym: str) -> Optional[dict]:
    """The symbol's qualifying dark-pool prints summed per session (``darkpool_db``: read-only SELECTs on its own
    connection, the screener aggregate's predicate). None when the store cannot be read."""
    from api import darkpool_db
    from api.services.massive import to_polygon_symbol
    s = str(sym or "").strip().upper()
    if not s:
        return None
    conn = darkpool_db.get_conn()
    try:
        rows = conn.execute("SELECT date, SUM(COALESCE(notional,0)) AS notional, COUNT(*) AS prints "
                            "FROM darkpool_trades WHERE ticker = ? AND notional IS NOT NULL GROUP BY date",
                            (to_polygon_symbol(s),)).fetchall()
    finally:
        conn.close()
    out = sorted([darkpool_db.parse_date_to_sortable(r["date"]), r["notional"], r["prints"]]
                 for r in rows if r["date"])
    return {"rows": out}


def held_hours(sym: str) -> Optional[dict]:
    """The newest calendar read held in memory for ``sym`` (never a vendor call: the request path reads this)."""
    return _HOURS.get(str(sym or "").upper())


# ── (2026-12-11) each past report's session from the company's own earnings 8-K ──────────────────────────────────
#: The earnings calendar's read answers only its RECENT past reports (about the last month, measured 2026-12-11: NVDA's
#: report 24 days back held, CELH's 36 days back gone), so a report older than that had no session and an anchor read
#: placed a before-the-open report one session late. Each REPORTED quarter the calendar gives no session for takes it
#: from the company's Item 2.02 8-K (its earnings release) on the report date, by the instant SEC EDGAR accepted it.
#: How long a symbol's filed sessions are held before EDGAR is read again (past filings do not move; the calendar
#: answers the newest month).
FILED_TTL_S = 7 * 86400
#: How far back the company's OLDER submissions files are read, and at most how many of them (each ~2,000 filings: a
#: bank filing thousands of notes a year reaches about a year back). The recent block alone (its last 1,000 filings)
#: often reaches Item 2.02's start (August 2004) for an ordinary company: what it holds is served, however old.
FILED_BACK_DAYS = 10 * 365
FILED_MAX_OLDER_FILES = 12
_SUBMISSIONS = "https://data.sec.gov/submissions/"


def filed_session(accepted) -> Optional[tuple]:
    """``(ET day, session)`` of an Item 2.02 8-K by the instant EDGAR ACCEPTED it: before 09:30 ET ``bmo`` (public
    before that session's first trade), 16:00 or later ``amc``, in between ``dmh`` (during the session). The filing
    follows the release, never precedes it, so this can only place a report LATER than it was public, never earlier.
    None when the instant cannot be read."""
    from api.services.fundamentals_pit.filings import ET
    try:
        t = datetime.fromisoformat(str(accepted).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    if t.tzinfo is None:
        return None
    t = t.astimezone(ET)
    m = t.hour * 60 + t.minute
    return t.date().isoformat(), ("bmo" if m < 9 * 60 + 30 else "amc" if m >= 16 * 60 else "dmh")


def filed_sessions_of(blocks: list) -> dict:
    """``{ET day: session}`` of every Item 2.02 8-K in EDGAR submissions blocks (each the columnar ``filings.recent``
    shape: ``form``, ``items``, ``acceptanceDateTime``); two on one day keep the EARLIER (the release went out with
    it). An amendment (8-K/A) is filed later than the release and is never read."""
    seen: dict = {}
    for b in blocks:
        if not isinstance(b, dict):
            continue
        for form, items, acc in zip(b.get("form") or [], b.get("items") or [], b.get("acceptanceDateTime") or []):
            if form != "8-K" or "2.02" not in str(items or ""):
                continue
            got = filed_session(acc)
            if got and (got[0] not in seen or str(acc) < seen[got[0]][0]):
                seen[got[0]] = (str(acc), got[1])
    return {d: v[1] for d, v in sorted(seen.items())}


def _filed_path(sym: str) -> str:
    from api.services import pine_financial as pf
    return os.path.join(os.path.dirname(os.path.normpath(pf._dir())), "pine_financial_filed",
                        os.path.basename(pf._path(sym)))


def _sec_json(url: str) -> dict:
    from api.services.fundamentals_pit import sec_client
    return json.loads(sec_client.get_bytes(url, retries=1, timeout=8))


def _cik_of(sym: str) -> Optional[str]:
    """⭐ (2026-12-11) The full chain (`edgar.resolve_cik`: SEC's bulk file, then FMP's profile, then EDGAR), never the
    bulk file alone: the bulk file maps each CIK to ONE ticker, so a company with a preferred share or a warrant
    listed (JPM, SOUN) lost its common ticker and read as "EDGAR does not know it" in production."""
    from api.services import edgar
    return edgar.resolve_cik(sym)


def read_filed(sym: str, now: Optional[float] = None, fetch=None, cik_of=None) -> Optional[dict]:
    """``{"fetchedAt", "cik", "sessions": {day: session}}``: the company's Item 2.02 8-K sessions (the financial
    refresh's background pool only), held on disk and read from EDGAR again at most every ``FILED_TTL_S``. A symbol
    EDGAR does not know holds none. A failed EDGAR read keeps the held copy; with none it raises (the field says so)."""
    from api.services import pine_financial as pf
    now = time.time() if now is None else float(now)
    s = str(sym or "").upper()
    if not s:
        return None
    path = _filed_path(s)
    held = None
    try:
        with open(path, encoding="utf-8") as fh:
            held = json.load(fh)
    except (OSError, ValueError):
        held = None
    # a copy that found no CIK is never held: the resolver caches its own answer per process, and a symbol it could not
    # place must not go a week without its sessions
    if isinstance(held, dict) and held.get("cik") and now - float(held.get("fetchedAt") or 0) < FILED_TTL_S:
        return held
    fetch = fetch or _sec_json
    try:
        cik = (cik_of or _cik_of)(s)
        if not cik:
            doc = {"fetchedAt": now, "cik": None, "sessions": {}}
        else:
            sub = fetch(f"{_SUBMISSIONS}CIK{int(cik):010d}.json") or {}
            filings = sub.get("filings") or {}
            blocks = [filings.get("recent") or {}]
            cutoff = date.fromtimestamp(now) - timedelta(days=FILED_BACK_DAYS)
            older = sorted((f for f in filings.get("files") or [] if isinstance(f, dict) and f.get("name")
                            and str(f.get("filingTo") or "9999") >= cutoff.isoformat()),
                           key=lambda f: str(f.get("filingTo") or ""), reverse=True)[:FILED_MAX_OLDER_FILES]
            for f in older:
                blocks.append(fetch(_SUBMISSIONS + str(f["name"])) or {})
            doc = {"fetchedAt": now, "cik": str(cik), "sessions": filed_sessions_of(blocks)}
    except Exception:  # noqa: BLE001 -- a failed EDGAR read keeps the held copy, or the field says so by name
        if isinstance(held, dict):
            log.warning("pine_financial EDGAR 8-K sessions read failed for %s; the held copy stands", s)
            return held
        raise
    pf._write_atomic(path, doc)
    return doc


def with_filed_sessions(timing: Optional[dict], filed: Optional[dict], earn: Optional[dict]) -> Optional[dict]:
    """The calendar read (``read_timing``) with each REPORTED quarter it gives no session for (absent, or no hour)
    taking its Item 2.02 8-K's session ON its report date (``read_filed``). The calendar's own session stands where it
    gives one; an 8-K on a day that is not a reported quarter's date adds nothing (an 8-K on the day after an
    after-the-close report, or a mid-quarter Item 2.02, is never read as a report)."""
    sessions = filed.get("sessions") if isinstance(filed, dict) else None
    if not isinstance(sessions, dict) or not sessions or not isinstance(earn, dict):
        return timing
    days = {str(r.get("date") or "")[:10] for r in earn.get("rows") or [] if isinstance(r, dict)}
    hours = dict(timing.get("hours") or {}) if isinstance(timing, dict) else {}
    for d in days:
        if d in sessions and not str(hours.get(d) or "").strip():
            hours[d] = sessions[d]
    out = dict(timing) if isinstance(timing, dict) else {"fetchedAt": filed.get("fetchedAt")}
    out["hours"] = hours
    return out


# ── the door ─────────────────────────────────────────────────────────────────────────────────────────────────────
def why(store: str) -> str:
    return {
        "options_oi_log": "UCT's options log holds no open interest for this symbol yet",
        "analyst_actions": "UCT's nightly analyst pass has not read this symbol's analyst actions since it began "
                           "recording them",
        "analyst_timeline": "UCT's nightly analyst pass has not observed this symbol's consensus yet",
        "earnings_timing": "neither UCT's earnings calendar nor the company's earnings 8-K filings give a session for "
                           "any of this symbol's reported quarters",
        "institutional_13f": "UCT has taken no 13F snapshot of this symbol yet (one is taken the first time a chart "
                             "asks, at most once a day, and nothing earlier is filled in)",
        "darkpool_daily": "UCT's dark-pool store holds no qualifying block print ($4M or more, off-exchange) for this "
                          "symbol in the sessions it keeps",
    }.get(store, "UCT holds no value for this figure yet")


def field(block: dict, spec: dict, more: Optional[dict]) -> dict:
    """One E108 field's block (licence already cleared by `pine_financial_uct.field`)."""
    more = more if isinstance(more, dict) else {}
    s, kind = block["series"], spec.get("store")
    if kind == "options_oi_log":
        pts = oi_points(s, more.get("oi"))
    elif kind == "analyst_actions":
        pts = action_points(s, more.get("analyst"))
    elif kind == "analyst_timeline":
        pts = timeline_points(s, more.get("analyst"))
    elif kind == "institutional_13f":
        pts = thirteenf_points(s, more.get("13f"))
    elif kind == "earnings_timing":
        pts = session_points(more.get("timing"))
    elif kind == "darkpool_daily":
        pts = dp_points(s, more.get("dp"))
    else:
        pts = []
    return _uct().finish(block, pts, why(kind))


def read_all(sym: str) -> dict:
    """``{"oi", "analyst", "13f", "timing"}``, each read on its own: one that fails is None (its fields say so by name)
    and is named in ``late`` (asked again soon, `pine_financial.LATE_RETRY_S`)."""
    out: dict = {}
    late: list = []
    for key, fn in (("oi", lambda: read_oi(sym)), ("analyst", lambda: read_analyst(sym)),
                    ("13f", lambda: read_13f(sym)), ("timing", lambda: read_timing(sym)),
                    ("filed", lambda: read_filed(sym)),          # (2026-12-11) each report's 8-K session
                    ("dp", lambda: read_dp(sym))):
        try:
            out[key] = fn()
        except Exception:  # noqa: BLE001 -- the field says so by name
            log.exception("pine_financial more %s read failed for %s", key, sym)
            out[key] = None
            late.append(key)
    if late:
        out["late"] = late
    return out
