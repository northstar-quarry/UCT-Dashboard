"""UCT gap #5 + #8 (2026-11-30) -- SECTOR, INDUSTRY AND THEME DATA, AND DAILY VOLUME BREADTH, FOR INDICATORS.

"RS vs this stock's own sector ETF", "its industry group's RS rank", "% of its theme above the 50-day", "UCT's up /
down volume and TRIN": each a formula read, ``sym('<ticker>', close)``, on a daily chart.

⛔⛔ POINT IN TIME, RECORDED FROM NOW ON (the I3 rule). UCT's sector / industry map (``scan_period._sector_industry_map``,
the one GRP and GRPS group by) and its theme taxonomy (``theme_db``) hold TODAY's membership only. So nothing here ever
reads a past day from them. Each evening the group job (``group_stats``, the one background build that already reads
every stock's closes and ranks every group) RECORDS, for that session:

  * every stock's sector, industry and themes (``pit_membership``: one row per stretch of recorded sessions a stock
    stayed in a group, opened the session it was first seen there, extended while it stays, never rewritten after);
  * every sector's, industry's and theme's share of members above their 20 / 50 / 200-day average and every sector's
    and industry's rank (the build's own figures, ``group_stats_calc``), as ``pit_group_daily``;

and UCT's up / down volume over its breadth universe (``pit_volume_daily``), from the SAME masks the advancing and
declining counts come from (``breadth_live.compute_metrics`` through ``breadth_eod_source.compute``, the server's EOD
row: UCT's all-symbol daily bars).

A bar on a session UCT did not record has no value, and every series says where its record begins, by name. A stock that
changed sector reads its OLD sector's fund on every session before the change and the new one's from it. ⛔ TODAY'S
MEMBERSHIP IS NEVER BACKFILLED INTO THE PAST: before the record begins nothing is drawn.

⭐⭐ (2027-01-01) ONE READ SAYS IT ASSUMES: ``SECTOR:FUND``. "Its outperformance of its sector fund over 3 and 6 months" had
nothing to draw for half a year after the record began. This read is the same fund, with the FIRST sector UCT recorded for the
stock carried back over the earlier bars; its words, its history line and its first segment (``assumed``) all say so. Every
other read, ``SECTOR:ETF`` included, stays recorded sessions only.

THE READS (``READS``; generated into the formula vocabulary by ``formula_data_reads_uct``). Chart-scoped ones are read
on the chart's own symbol: the chart asks ``/api/bars/SECTOR:ETF@AAPL`` (``memberSeries.js::ownDataFetchSymbol``).

⛔ NOT THE EXCHANGE'S FIGURES. ``VOL:*`` is UCT's count over UCT's breadth universe, not NYSE's or Nasdaq's official
up / down volume (a script's ``USI:UVOL`` reads the count over NYSE listings, ``breadth_house``: ``NYSE:UVOL``).
"""
from __future__ import annotations

import logging
import os
import re
import sqlite3
import threading
import time
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Iterable, Mapping, Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger("universe_pit")
ET = ZoneInfo("America/New_York")

RECORD_GROUPS = "groups"
RECORD_VOLUME = "volume"
KINDS = ("sector", "industry", "theme")
WINDOWS = (20, 50, 200)
SYMBOL_RE = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")
#: ``SECTOR:ETF@AAPL`` -- the wire form of a chart-scoped read (the chart's symbol after ``@``).
SCOPED_RE = re.compile(r"^([A-Z]{3,8}:[A-Z0-9_]{2,8})@([A-Z][A-Z0-9.\-]{0,9})$")

_UCT_RECORD = ("as UCT recorded it that session (recorded each evening from the day the record began, never "
               "today's membership carried back)")

#: ticker -> (chart-scoped?, kind, measure, words). The ONE list: the formula vocabulary, the door and the bars route
#: are derived from it.
READS: dict[str, tuple[bool, Optional[str], str, str]] = {
    "SECTOR:ETF": (True, "sector", "etf",
                   "the closing price of the SPDR sector fund (XLK, XLF, ...) of the chart symbol's own sector, the "
                   "sector " + _UCT_RECORD + "; a stock that changed sector reads its old sector's fund before the "
                   "change. It has no values before the record began: to compare a stock with its sector fund over months "
                   "on a chart read SECTOR:FUND"),
    "SECTOR:FUND": (True, "sector", "fund",
                    "the closing price of the SPDR sector fund (XLK, XLF, ...) of the chart symbol's own sector on every "
                    "bar: the sector as UCT recorded it that session, and on the bars before UCT began recording the first "
                    "one it recorded, assumed to have held then (say so in the reply)"),
    "SECTOR:RANK": (True, "sector", "rank",
                    "the rank of the chart symbol's own sector among all sectors by its members' median 6-month "
                    "change (1 = strongest), " + _UCT_RECORD),
    **{f"SECTOR:A{w}": (True, "sector", f"a{w}",
                        f"the percent of the chart symbol's own sector's stocks above their {w}-day average, "
                        + _UCT_RECORD) for w in WINDOWS},
    "INDUSTRY:RANK": (True, "industry", "rank",
                      "the industry group relative strength rank of the chart symbol's own industry group among all "
                      "industry groups by its members' median 6-month change (1 = strongest), " + _UCT_RECORD),
    **{f"INDUSTRY:A{w}": (True, "industry", f"a{w}",
                          f"the percent of the chart symbol's own industry group's stocks above their {w}-day "
                          "average, " + _UCT_RECORD) for w in WINDOWS},
    **{f"THEME:A{w}": (True, "theme", f"a{w}",
                       f"the percent of the chart symbol's own UCT theme's stocks above their {w}-day average (its "
                       "strongest theme: core before relevant before peripheral, then the most members), "
                       + _UCT_RECORD) for w in WINDOWS},
    "VOL:UVOL": (False, None, "uvol",
                 "UCT's up volume: the session's total volume of the stocks in UCT's breadth universe that closed up "
                 "(UCT's count from its all-symbol daily bars, not the exchange's official figure)"),
    "VOL:DVOL": (False, None, "dvol",
                 "UCT's down volume: the session's total volume of the stocks in UCT's breadth universe that closed "
                 "down (UCT's count from its all-symbol daily bars, not the exchange's official figure)"),
    "VOL:UDR": (False, None, "udr",
                "UCT's up/down volume ratio: up volume divided by down volume of the same session (UCT's count from "
                "its all-symbol daily bars, not the exchange's official figure)"),
    "VOL:TRIN": (False, None, "trin",
                 "UCT's TRIN (Arms index): advancing over declining stocks, divided by up volume over down volume, of "
                 "the same session (UCT's count from its all-symbol daily bars, not the exchange's official figure)"),
}

#: The refusals this module names. Each is raised by exactly one function (``tests/test_universe_pit.py``).
REFUSALS = {
    "universe:unknown": "is not one of UCT's sector, industry, theme or volume breadth reads",
    "universe:needs-chart": "is read on a chart's own symbol",
    "universe:not-chart-scoped": "is one series for the whole market, so it is never read on one symbol",
    "universe:timeframe": "is a daily series",
}

#: Finviz / FMP / Yahoo sector words (as ``licensed_reference.normalize_sector`` reads them) -> the SPDR fund. Derived
#: from ``rs_benchmarks.SECTOR_ETF`` (the RS line's own table), never typed a second time.
def sector_etf_map() -> dict[str, str]:
    from api.services import licensed_reference as lr
    from api.services import rs_benchmarks as rb
    out = {}
    for name, etf in rb.SECTOR_ETF.items():
        out[lr.normalize_sector(name) or name] = etf
    return out


def etf_of_sector(sector: Any) -> Optional[str]:
    from api.services import rs_benchmarks as rb
    return rb.sector_etf(sector)                   # (2026-12-05) the one reading of a sector name


class UniverseRefused(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# ── the store ──────────────────────────────────────────────────────────────────────────────────────────────────────

def _db_path() -> str:
    override = os.environ.get("UNIVERSE_PIT_DB_PATH")
    if override:
        return override
    base = os.environ.get("DATA_DIR") or ("/data" if os.path.isdir("/data") else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "..", "data"))
    return os.path.join(base, "universe_pit.db")


_SCHEMA = """
CREATE TABLE IF NOT EXISTS pit_recorded (
  record      TEXT NOT NULL,
  session     TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  detail      TEXT,
  PRIMARY KEY (record, session)
);
CREATE TABLE IF NOT EXISTS pit_membership (
  symbol        TEXT NOT NULL,
  kind          TEXT NOT NULL,
  value         TEXT NOT NULL,
  tier          TEXT,
  valid_from    TEXT NOT NULL,
  valid_through TEXT NOT NULL,
  PRIMARY KEY (symbol, kind, value, valid_from)
);
CREATE INDEX IF NOT EXISTS idx_pit_membership_open ON pit_membership(valid_through);
CREATE TABLE IF NOT EXISTS pit_group_daily (
  session  TEXT NOT NULL,
  kind     TEXT NOT NULL,
  name     TEXT NOT NULL,
  measure  TEXT NOT NULL,
  value    REAL,
  n        INTEGER,
  of_n     INTEGER,
  PRIMARY KEY (session, kind, name, measure)
);
CREATE TABLE IF NOT EXISTS pit_volume_daily (
  session     TEXT PRIMARY KEY,
  uvol        REAL,
  dvol        REAL,
  advancing   INTEGER,
  declining   INTEGER,
  universe_n  INTEGER,
  population  TEXT
);
"""

_WRITE_LOCK = threading.Lock()


def _connect() -> sqlite3.Connection:
    path = _db_path()
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    conn = sqlite3.connect(path, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(_SCHEMA)
    return conn


def recorded_sessions(record: str, conn=None) -> list[str]:
    def q(c):
        return [r[0] for r in c.execute("SELECT session FROM pit_recorded WHERE record = ? ORDER BY session",
                                         (record,)).fetchall()]
    if conn is not None:
        return q(conn)
    with closing(_connect()) as c:
        return q(c)


def record_begins(record: str, conn=None) -> Optional[str]:
    s = recorded_sessions(record, conn)
    return s[0] if s else None


# ── recording (the evening group job's thread; never a member's request) ─────────────────────────────────────────

def _clean(v: Any) -> Optional[str]:
    s = " ".join(str(v or "").split())
    return s[:80] if s else None


def record_membership(conn, session: str, members: Mapping[str, Iterable[tuple]]) -> dict:
    """Record one session's membership: ``{symbol: [(kind, value, tier), ...]}``. A pair still held from the previous
    recorded session is extended to this one; a new pair opens here; a pair no longer held stays closed where it was.
    ⛔ Only FORWARD: a session at or before the newest recorded one is never re-recorded (the past is never rewritten)."""
    done = recorded_sessions(RECORD_GROUPS, conn)
    if done and session <= done[-1]:
        return {"recorded": False, "why": f"{session} is not after the newest recorded session {done[-1]}"}
    prev = done[-1] if done else None
    open_rows = {}
    if prev is not None:
        for r in conn.execute("SELECT symbol, kind, value, valid_from FROM pit_membership WHERE valid_through = ?",
                              (prev,)).fetchall():
            open_rows[(r["symbol"], r["kind"], r["value"])] = r["valid_from"]
    opened = extended = 0
    for sym, pairs in members.items():
        for kind, value, tier in pairs:
            v = _clean(value)
            if not v or kind not in KINDS:
                continue
            key = (sym, kind, v)
            if key in open_rows:
                conn.execute("UPDATE pit_membership SET valid_through = ?, tier = ? WHERE symbol = ? AND kind = ? "
                             "AND value = ? AND valid_from = ?", (session, tier, sym, kind, v, open_rows[key]))
                extended += 1
            else:
                conn.execute("INSERT OR IGNORE INTO pit_membership (symbol, kind, value, tier, valid_from, "
                             "valid_through) VALUES (?,?,?,?,?,?)", (sym, kind, v, tier, session, session))
                opened += 1
    return {"recorded": True, "opened": opened, "extended": extended}


def record_aggregates(conn, session: str, rows: Iterable[tuple]) -> int:
    """``(kind, name, measure, value, n, of)`` for one session; that session's rows are replaced as one."""
    conn.execute("DELETE FROM pit_group_daily WHERE session = ?", (session,))
    k = 0
    for kind, name, measure, value, n, of in rows:
        conn.execute("INSERT OR REPLACE INTO pit_group_daily (session, kind, name, measure, value, n, of_n) "
                     "VALUES (?,?,?,?,?,?,?)", (session, kind, name, measure, value, n, of))
        k += 1
    return k


def theme_shares(now_flags: Mapping[str, Mapping], themes_by_sym: Mapping[str, Iterable[tuple]]) -> dict:
    """``{theme id: {"members": n, "a20": share, "a50": ..., "a200": ...}}`` over the stocks the build read, each share
    ``group_stats_calc.share``'s (the same rule as every sector's and industry's: at least ``MIN_MEMBERS`` answers)."""
    from api.services import group_stats_calc as C
    flags: dict = {}
    for sym, themes in themes_by_sym.items():
        now = now_flags.get(sym)
        if now is None:
            continue
        for tid, _tier in themes:
            t = flags.setdefault(tid, {w: [] for w in WINDOWS})
            for w in WINDOWS:
                t[w].append(now.get(f"above{w}"))
    out = {}
    for tid, t in flags.items():
        out[tid] = {"members": len(t[WINDOWS[0]]), **{f"a{w}": C.share(t[w]) for w in WINDOWS}}
    return out


def aggregate_rows(answer: Mapping, themes: Mapping[str, Mapping]) -> list[tuple]:
    """The rows one held group build gives: every sector's and industry's breadth shares now and its rank now (the
    build's own figures), and every theme's shares (``theme_shares``)."""
    rows = []
    for kind in ("sector", "industry"):
        for name, b in ((answer.get("kinds") or {}).get(kind) or {}).items():
            br = b.get("breadth") or {}
            for w in WINDOWS:
                s = ((br.get(f"above{w}") or {}).get("now")) or {}
                rows.append((kind, name, f"a{w}", s.get("share"), s.get("n"), None))
            rk = (((b.get("rank") or {}).get("m6") or {}).get("now")) or {}
            rows.append((kind, name, "rank", rk.get("position"), rk.get("n"), rk.get("of")))
            rows.append((kind, name, "members", b.get("members"), b.get("members"), None))
    for tid, t in themes.items():
        for w in WINDOWS:
            s = t.get(f"a{w}") or {}
            rows.append(("theme", tid, f"a{w}", s.get("share"), s.get("n"), None))
        rows.append(("theme", tid, "members", t.get("members"), t.get("members"), None))
    return rows


def _themes_by_sym() -> dict[str, list[tuple]]:
    """``{SYMBOL: [(theme id, tier), ...]}`` from the theme taxonomy (owner + engine memberships), bar-store spelling."""
    from api.services import theme_db
    out: dict = {}
    for t in (theme_db.get_all_themes() or {}).get("themes") or []:
        for h in t.get("holdings") or []:
            sym = str(h.get("sym") or "").strip().upper().replace(".", "-")
            if sym and t.get("id"):
                out.setdefault(sym, []).append((t["id"], str(h.get("tier") or "relevant").lower()))
    return out


def record_group_build(answer: Mapping, capture: Mapping, themes_by_sym: Optional[Mapping] = None) -> dict:
    """Record a HELD group build (``group_stats._run_build``): only when its closes reached the evening it was built
    for (``session == built_for``), so the map it read is that session's. Never raises into the build."""
    session = answer.get("session")
    if not session or session != answer.get("built_for"):
        return {"recorded": False, "why": f"the build's closes ({session}) are not its evening's ({answer.get('built_for')})"}
    try:
        themes = dict(themes_by_sym) if themes_by_sym is not None else _themes_by_sym()
    except Exception as exc:  # noqa: BLE001 -- no themes this evening: said, sectors and industries still recorded
        _log.warning("[universe-pit] the theme taxonomy could not be read (%s)", type(exc).__name__)
        themes = {}
    sym_groups = capture.get("sym_groups") or {}
    now_flags = capture.get("now") or {}
    members: dict = {}
    for sym, pairs in sym_groups.items():
        members[sym] = [(k, name, None) for k, name in pairs if name]
    read = set(sym_groups)
    for sym, ts in themes.items():
        if sym in read:
            members.setdefault(sym, []).extend(("theme", tid, tier) for tid, tier in ts)
    shares = theme_shares(now_flags, {s: t for s, t in themes.items() if s in read})
    rows = aggregate_rows(answer, shares)
    with _WRITE_LOCK, closing(_connect()) as conn:
        got = record_membership(conn, session, members)
        if not got["recorded"]:
            return got
        n = record_aggregates(conn, session, rows)
        conn.execute("INSERT OR REPLACE INTO pit_recorded (record, session, recorded_at, detail) VALUES (?,?,?,?)",
                     (RECORD_GROUPS, session, int(time.time()), f"symbols={len(members)} rows={n}"))
        conn.commit()
    return {**got, "rows": n, "session": session}


def volume_row(result: Mapping) -> Optional[dict]:
    """The volume record of one server-computed EOD row (``breadth_eod_source.compute``), or None when it is not one."""
    if not result or not result.get("ok"):
        return None
    m = result.get("metrics") or {}
    if m.get("_up_volume") is None or m.get("_down_volume") is None:
        return None
    return {"uvol": float(m["_up_volume"]), "dvol": float(m["_down_volume"]),
            "advancing": m.get("advancing"), "declining": m.get("declining"),
            "universe_n": m.get("universe_count"), "population": str(result.get("universe_from") or "")}


def record_volume(session: str, compute: Optional[Callable[[str], Mapping]] = None) -> dict:
    """Record one session's up / down volume (once; a recorded session is never rewritten)."""
    with closing(_connect()) as conn:
        if session in recorded_sessions(RECORD_VOLUME, conn):
            return {"recorded": False, "why": "already recorded"}
    if compute is None:
        from api.services import breadth_eod_source as eod

        def compute(d):
            uni = eod.server_universe_for(d)
            return eod.compute(d, universe=uni if uni[0] else None)
    row = volume_row(compute(session))
    if row is None:
        return {"recorded": False, "why": "the server's EOD row could not be computed for this session"}
    with _WRITE_LOCK, closing(_connect()) as conn:
        conn.execute("INSERT OR REPLACE INTO pit_volume_daily (session, uvol, dvol, advancing, declining, universe_n, "
                     "population) VALUES (?,?,?,?,?,?,?)", (session, row["uvol"], row["dvol"], row["advancing"],
                                                           row["declining"], row["universe_n"], row["population"]))
        conn.execute("INSERT OR REPLACE INTO pit_recorded (record, session, recorded_at, detail) VALUES (?,?,?,?)",
                     (RECORD_VOLUME, session, int(time.time()), row["population"]))
        conn.commit()
    return {"recorded": True, "session": session, **row}


# ── the reads ──────────────────────────────────────────────────────────────────────────────────────────────────────

def is_ticker(ticker: Any) -> bool:
    """Is this a read of this module (the bare name or its chart-scoped wire form)?"""
    t = str(ticker or "").strip().upper()
    m = SCOPED_RE.match(t)
    return (m.group(1) if m else t) in READS


def parse_ticker(ticker: Any) -> tuple[str, Optional[str]]:
    t = str(ticker or "").strip().upper()
    m = SCOPED_RE.match(t)
    name, symbol = (m.group(1), m.group(2)) if m else (t, None)
    if name not in READS:
        raise UniverseRefused("universe:unknown", f"{name} {REFUSALS['universe:unknown']}.")
    scoped = READS[name][0]
    if scoped and symbol is None:
        raise UniverseRefused("universe:needs-chart",
                              f"{name} {REFUSALS['universe:needs-chart']}: it reads that stock's own group, so it is "
                              "drawn on a chart and never read alone.")
    if not scoped and symbol is not None:
        raise UniverseRefused("universe:not-chart-scoped", f"{name} {REFUSALS['universe:not-chart-scoped']}.")
    return name, symbol


def _bar(d: str, v: float) -> dict:
    return {"t": d, "o": v, "h": v, "l": v, "c": v, "v": 0}


def _membership(conn, symbol: str, kind: str) -> list[sqlite3.Row]:
    return conn.execute("SELECT value, tier, valid_from, valid_through FROM pit_membership WHERE symbol = ? AND kind = ? "
                        "ORDER BY valid_from", (symbol, kind)).fetchall()


def groups_on(rows: Iterable, sessions: Iterable[str]) -> dict[str, list[tuple]]:
    """``{session: [(value, tier), ...]}``: the groups a stock was RECORDED in on each recorded session (a session is
    covered by a stretch only when it was itself recorded)."""
    rows = list(rows)
    out: dict = {}
    for s in sessions:
        got = [(r["value"], r["tier"]) for r in rows if r["valid_from"] <= s <= r["valid_through"]]
        if got:
            out[s] = got
    return out


_TIER_RANK = {"core": 0, "relevant": 1, "peripheral": 2}


def strongest_theme(themes: Iterable[tuple], members: Mapping[str, float]) -> Optional[str]:
    """``rs_benchmarks.pick_strongest_theme``'s rule over a session's recorded themes: the strongest tier, then the most
    members that session, then the id."""
    best = sorted(themes, key=lambda vt: (_TIER_RANK.get(str(vt[1] or "").lower(), 9),
                                          -float(members.get(vt[0]) or 0), vt[0]))
    return best[0][0] if best else None


def _closes(symbol: str) -> dict[str, float]:
    from api.services.market_intel import price_reads
    got = price_reads.daily_closes(symbol)
    return {d: float(c) for d, c in (got.get("closes") or ())} if got.get("status") == "ok" else {}


def _history(name: str, symbol: Optional[str], begins: Optional[str], record: str) -> str:
    where = name + (f" on {symbol}" if symbol else "")
    if record == RECORD_VOLUME:
        what = "UCT's up and down volume"
    else:
        what = f"{symbol}'s {READS[name][1]}" if symbol else "the groups"
    if begins and name in READS and READS[name][2] == "fund":
        return (f"{where} holds {symbol}'s sector fund from {begins}. UCT began recording sectors later than that: on the bars "
                "before, the first sector it recorded is assumed to have held, so a stock that changed sector earlier is "
                "compared there with its newer sector's fund.")
    if not begins:
        return (f"{where} holds no values yet: UCT has not recorded {what} on any session. UCT keeps no record from "
                "before it began recording, so no earlier bar is drawn.")
    return (f"{where} begins {begins}, the first session UCT recorded {what}; UCT keeps no record from before that "
            "day, so no earlier bar is drawn (today's membership is never assumed to have held then).")


def _memo(memo: Optional[dict], key: tuple, load: Callable[[], Any]) -> Any:
    """``load()``, kept in ``memo`` under ``key`` when a memo is given (a sweep's reader, ``SweepReader``): the record's
    whole-market inputs (the recorded sessions, a group measure's daily figures, a sector fund's closes) are the same
    for every symbol of one sweep, so they are read once per sweep, never once per symbol. No memo: read now."""
    if memo is None:
        return load()
    if key not in memo:
        memo[key] = load()
    return memo[key]


def series(name: str, symbol: Optional[str], conn=None, closes_of: Callable[[str], dict] = _closes,
           memo: Optional[dict] = None) -> dict:
    """``{bars, begins, segments?, leftOut?}`` for one read, from the record only. ``memo``: a sweep's (``SweepReader``).

    ⛔ WHY A VALUE IS DRAWN ON THE SESSION IT DESCRIBES (D), NOT D+1 (reviewed 2026-12-02 with the screener fix that
    moved a past-day scan's entry to T+1's close, ``screener/asof_scan.entry_session``). The evening record holds two
    kinds of fact about D, and neither is a vendor figure published later:
      * MEMBERSHIP: which sector / industry / themes a stock was in on D. That is who was in the group that day, a
        fact true AT D's close; drawing it on D is the point-in-time answer (drawing it on D+1 would put the old group
        on the first day of a new one).
      * MEASURES: a sector fund's close, a group's share above its averages and its rank, UCT's up / down volume. Each
        is arithmetic over D's own closing bars (the same inputs an SMA on D's bar reads), so it is knowable at D's close
        to anyone holding those bars, exactly like a close-based indicator on the chart.
    The trading consumers act on them no earlier than the NEXT session: a universe sweep's screen backtest fills at the
    next session's open (``screener/backtest._forward_return``, which ``setup_history_calc`` reuses), and a chart strategy fills on the next bar by default.
    So same-session placement here is correct. The screener's rows differ: the nightly build publishes them ~03:00 on
    T+1, so they are drawn on T+1 (``screener_series.next_session``) and a past-day scan enters at T+1's close."""
    own = conn is None
    conn = conn or _connect()
    try:
        scoped, kind, measure, _w = READS[name]
        if not scoped:
            sessions = _memo(memo, ("sessions", RECORD_VOLUME), lambda: recorded_sessions(RECORD_VOLUME, conn))
            rows = _memo(memo, ("volume",), lambda: {
                r["session"]: r for r in conn.execute("SELECT * FROM pit_volume_daily").fetchall()})
            bars = []
            for s in sessions:
                r = rows.get(s)
                if r is None:
                    continue
                u, d, a, dc = r["uvol"], r["dvol"], r["advancing"], r["declining"]
                v = None
                if measure == "uvol":
                    v = u
                elif measure == "dvol":
                    v = d
                elif measure == "udr":
                    v = (u / d) if d else None
                elif a is not None and dc and d and u:
                    v = (a / dc) / (u / d)
                if v is not None:
                    bars.append(_bar(s, round(float(v), 6)))
            return {"bars": bars, "begins": sessions[0] if sessions else None, "record": RECORD_VOLUME}
        sessions = _memo(memo, ("sessions", RECORD_GROUPS), lambda: recorded_sessions(RECORD_GROUPS, conn))
        on = groups_on(_membership(conn, symbol, kind), sessions)
        bars, segments, left = [], [], {"unmapped": 0, "no_value": 0}
        if measure in ("etf", "fund"):
            etf_closes: dict = {}
            for s in sessions:
                grp = on.get(s)
                if not grp:
                    continue
                sector = grp[0][0]
                etf = etf_of_sector(sector)
                if etf is None:
                    left["unmapped"] += 1
                    continue
                if etf not in etf_closes:
                    etf_closes[etf] = _memo(memo, ("closes", etf), lambda e=etf: closes_of(e))
                c = etf_closes[etf].get(s)
                if c is None:
                    left["no_value"] += 1
                    continue
                bars.append(_bar(s, c))
                if segments and segments[-1]["etf"] == etf and segments[-1]["sector"] == sector:
                    segments[-1]["through"] = s
                else:
                    segments.append({"from": s, "through": s, "sector": sector, "etf": etf})
            if measure == "fund" and bars:             # the first recorded sector, carried back over the earlier bars
                first = segments[0]
                back = sorted(d for d in etf_closes[first["etf"]] if d < bars[0]["t"])
                if back:
                    bars = [_bar(d, etf_closes[first["etf"]][d]) for d in back] + bars
                    segments.insert(0, {"from": back[0], "through": back[-1], "sector": first["sector"],
                                        "etf": first["etf"], "assumed": True})
                return {"bars": bars, "begins": bars[0]["t"], "segments": segments, "record": RECORD_GROUPS,
                        **({"leftOut": {k: v for k, v in left.items() if v}} if any(left.values()) else {})}
        else:
            def load_agg() -> dict:
                got: dict = {}
                for r in conn.execute("SELECT session, name, measure, value FROM pit_group_daily WHERE kind = ? AND "
                                      "measure IN (?, 'members')", (kind, measure)).fetchall():
                    got.setdefault(r["session"], {}).setdefault(r["measure"], {})[r["name"]] = r["value"]
                return got
            agg = _memo(memo, ("agg", kind, measure), load_agg)
            for s in sessions:
                grp = on.get(s)
                if not grp:
                    continue
                day = agg.get(s) or {}
                group = (strongest_theme(grp, day.get("members") or {}) if kind == "theme" else grp[0][0])
                v = (day.get(measure) or {}).get(group)
                if v is None:
                    left["no_value"] += 1
                    continue
                bars.append(_bar(s, float(v)))
                if segments and segments[-1]["group"] == group:
                    segments[-1]["through"] = s
                else:
                    segments.append({"from": s, "through": s, "group": group})
        out = {"bars": bars, "begins": min(on) if on else None, "segments": segments, "record": RECORD_GROUPS}
        if any(left.values()):
            out["leftOut"] = {k: v for k, v in left.items() if v}
        return out
    finally:
        if own:
            conn.close()


def build_bars(ticker: str, tf: str = "D", bars: int = 5000, conn=None,
               closes_of: Callable[[str], dict] = _closes, memo: Optional[dict] = None) -> dict:
    """``/api/bars/<read>`` (``SECTOR:ETF@AAPL``, ``VOL:TRIN``). A refusal is an empty series with its sentence
    (``note``) and code (``refusal``). Never raises."""
    t = str(ticker or "").strip().upper()
    out: dict = {"ticker": t, "tf": tf, "bars": [], "pit": True}
    try:
        name, symbol = parse_ticker(t)
        if (tf or "D").strip().upper() not in ("D", "1D"):
            raise UniverseRefused("universe:timeframe",
                                  f"{name} {REFUSALS['universe:timeframe']}: it is read on daily charts.")
    except UniverseRefused as e:
        out["note"], out["refusal"] = e.message, e.code
        return out
    try:
        got = series(name, symbol, conn=conn, closes_of=closes_of, memo=memo)
    except Exception as exc:  # noqa: BLE001 -- said, never a crash of the bars route
        _log.warning("[universe-pit] %s could not be read (%s)", t, type(exc).__name__)
        out["note"] = f"{name} could not be read just now."
        return out
    rows = got["bars"]
    if bars and len(rows) > int(bars):
        rows = rows[-int(bars):]
    out["bars"] = rows
    out["history"] = _history(name, symbol, got["begins"], got["record"])
    for k in ("segments", "leftOut"):
        if got.get(k):
            out[k] = got[k]
    if rows:
        from api.services import data_freshness as df
        due = df.member_due(rows[-1]["t"], 1)
        if due:
            out["freshness"] = {"rule": df.RULE_DAILY, "lastUpdated": rows[-1]["t"], "historyBegins": got["begins"],
                                **due, "historyBasis": "recorded", "historyFrom": out["history"]}
    return out


class SweepReader:
    """⭐⭐ (2026-11-30) THE RECORD, READ BY A UNIVERSE SWEEP (a scan, a screen backtest): ``build_bars`` itself, the
    route's answer for ``SECTOR:ETF@<symbol>`` exactly as the chart is handed it, over ONE connection and ONE memo for
    the whole sweep. Per symbol it reads only that symbol's own membership rows (the table's primary key); the
    whole-market inputs are read once (``_memo``). Local only: the evening record and the bar store, never a provider."""

    def __init__(self, conn=None, closes_of: Callable[[str], dict] = _closes):
        self._own = conn is None
        self._conn = conn
        self._closes_of = closes_of
        self.memo: dict = {}

    def build_bars(self, ticker: str, tf: str = "D", bars: int = 5000) -> dict:
        if self._conn is None:
            try:
                self._conn = _connect()
            except Exception as exc:  # noqa: BLE001 -- an empty answer with its sentence, never a crash of the sweep
                _log.warning("[universe-pit] the record could not be opened for a sweep (%s)", type(exc).__name__)
                return {"ticker": str(ticker or "").strip().upper(), "tf": tf, "bars": [], "pit": True,
                        "note": "the record could not be read just now."}
        return build_bars(ticker, tf, bars, conn=self._conn, closes_of=self._closes_of, memo=self.memo)

    def close(self) -> None:
        if self._own and self._conn is not None:
            self._conn.close()
        self._conn = None


def chart_scoped() -> list[str]:
    return sorted(t for t, spec in READS.items() if spec[0])


def formula_reads() -> list[dict]:
    """The rows ``formula_data_reads_uct`` writes into the formula vocabulary."""
    return [{"ticker": t, "family": "uct_universe_symbol" if spec[0] else "uct_volume_breadth", "field": t,
             "period": None, "venue": "bars", "words": spec[3], "charts": ["D"]}
            for t, spec in sorted(READS.items())]
