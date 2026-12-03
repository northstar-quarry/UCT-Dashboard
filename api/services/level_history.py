"""D3-C (2026-12-01) -- A DAILY RECORD OF UCT'S CURRENT LEVELS, KEPT FROM NOW ON.

GEX call / put walls, zero gamma, the strongest dark-pool zone (price, low, high) and max pain are served as CURRENT
levels only (``pineDataCatalog.json``, store ``current_levels``): "UCT keeps no record of where each level stood on past
sessions" (``fieldsRefused.UCT_LEVEL_HISTORY``). This module is that record's unblock: a daily SNAPSHOT, taken after the
close, of each level per symbol of the tracked universe, appended to an append-only store, and read back as a dated
read (store ``level_history``) whose history begins on the first recorded session.

⛔⛔ THE SAME LEVEL THE CHART SHOWS. Each value is ``pine_financial_uct.current_value`` over the payloads the overlays
themselves build (``held_levels``: the GEX Walls overlay's ``sig:gxw``, the Dark Pool Levels overlay's ``sig:dpl``, the
positioning panel's month read), computed through the overlays' own serve paths when not held. Each recorded value is
placed exactly as the current field places it (``pine_financial_uct.current_point``: in force for the session it was
computed in, never on an earlier bar, never carried onto the next one).

⛔⛔ APPEND ONLY. A session is recorded once (``level_recorded``); recording it again is refused and nothing is
rewritten. Rows are INSERTed, never replaced. Nothing is backfilled: before the first recorded session no value exists,
and the current-only refusal stands for those dates.

WHERE IT RUNS. The web pod, after the close (``api/main.py``: weekdays 16:40 ET): every input lives there (the dark-pool
prints are the web's own ``darkpool.db``, the overlays' caches are the web's), so a worker could not compute them.
"""
from __future__ import annotations

import logging
import os
import sqlite3
import threading
import time
from contextlib import closing
from datetime import date, datetime, timezone
from typing import Callable, Iterable, Mapping, Optional

log = logging.getLogger("level_history")

#: The series recorded: the ``current_levels`` series of the catalog, each with its history field's own name.
SERIES = ("call_wall", "put_wall", "zero_gamma", "dark_pool_level", "dark_pool_zone_low", "dark_pool_zone_high",
          "max_pain")
#: Always tracked (the broad market and its funds), beside the UCT 20 and every symbol whose levels the server holds.
BASE_SYMBOLS = ("SPY", "QQQ", "IWM", "DIA")
#: The most symbols one snapshot computes (each a provider read when the level is not already held).
MAX_SYMBOLS = 200

_SCHEMA = """
CREATE TABLE IF NOT EXISTS level_recorded (
  session     TEXT PRIMARY KEY,
  recorded_at INTEGER NOT NULL,
  symbols     INTEGER NOT NULL,
  rows        INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS level_daily (
  session  TEXT NOT NULL,
  symbol   TEXT NOT NULL,
  series   TEXT NOT NULL,
  value    REAL NOT NULL,
  as_of    REAL NOT NULL,
  PRIMARY KEY (session, symbol, series)
);
CREATE INDEX IF NOT EXISTS idx_level_daily_symbol ON level_daily(symbol, series, session);
"""
_WRITE_LOCK = threading.Lock()


def db_path() -> str:
    override = os.environ.get("LEVEL_HISTORY_DB_PATH")
    if override:
        return override
    base = os.environ.get("DATA_DIR") or ("/data" if os.path.isdir("/data") else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "..", "data"))
    return os.path.join(base, "level_history.db")


def _connect() -> sqlite3.Connection:
    path = db_path()
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    conn = sqlite3.connect(path, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(_SCHEMA)
    return conn


def recorded_sessions(conn=None) -> list[str]:
    def q(c):
        return [r[0] for r in c.execute("SELECT session FROM level_recorded ORDER BY session").fetchall()]
    if conn is not None:
        return q(conn)
    with closing(_connect()) as c:
        return q(c)


# ── recording (append only) ────────────────────────────────────────────────────────────────────────────────────────

def _num(v) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def levels_of(held: Mapping) -> dict:
    """``{series: (value, as_of)}`` of one symbol's held payloads, by ``pine_financial_uct.current_value`` (the current
    fields' own reader). A level with no value or no instant is left out."""
    from api.services import pine_financial_uct as u
    out = {}
    for s in SERIES:
        v, t = u.current_value(s, dict(held or {}))
        v, t = _num(v), _num(t)
        if v is not None and t is not None:
            out[s] = (v, t)
    return out


def append_session(session: str, rows: Mapping[str, Mapping[str, tuple]], conn=None) -> dict:
    """Append one session's levels ``{SYMBOL: {series: (value, as_of)}}``. ⛔ A session already recorded is refused:
    nothing is rewritten. One transaction: the session is recorded whole or not at all."""
    own = conn is None
    conn = conn or _connect()
    try:
        with _WRITE_LOCK:
            if conn.execute("SELECT 1 FROM level_recorded WHERE session = ?", (session,)).fetchone():
                return {"recorded": False, "why": f"{session} is already recorded; a recorded session is never "
                                                  "rewritten"}
            newest = conn.execute("SELECT MAX(session) FROM level_recorded").fetchone()[0]
            if newest is not None and session < newest:
                return {"recorded": False, "why": f"{session} is before the newest recorded session {newest}; the "
                                                  "record only moves forward (nothing is backfilled)"}
            n = 0
            with conn:
                for sym, levels in sorted(rows.items()):
                    for series, (v, t) in sorted(levels.items()):
                        if series not in SERIES or _num(v) is None or _num(t) is None:
                            continue
                        conn.execute("INSERT INTO level_daily (session, symbol, series, value, as_of) "
                                     "VALUES (?,?,?,?,?)", (session, str(sym).upper(), series, float(v), float(t)))
                        n += 1
                conn.execute("INSERT INTO level_recorded (session, recorded_at, symbols, rows) VALUES (?,?,?,?)",
                             (session, int(time.time()), len(rows), n))
        return {"recorded": True, "session": session, "symbols": len(rows), "rows": n}
    finally:
        if own:
            conn.close()


def tracked_symbols(held_symbols: Iterable[str] = ()) -> list[str]:
    """The base funds, the UCT 20 and every symbol the server holds a level for, bounded."""
    out: list[str] = list(BASE_SYMBOLS)
    try:
        from api.services import pine_financial_uct as u
        comps = [c for c in (u.read_uct20() or []) if isinstance(c, dict)]
        newest = max(comps, key=lambda c: str(c.get("date") or ""), default={})
        out.extend(s for s in newest.get("holdings") or [] if isinstance(s, str))
    except Exception:  # noqa: BLE001 -- the base funds and the held symbols are still recorded
        log.warning("[level-history] the UCT 20 could not be read", exc_info=True)
    out.extend(held_symbols)
    seen, keep = set(), []
    for s in out:
        s = str(s or "").strip().upper()
        if s and s not in seen and len(s) <= 10:
            seen.add(s)
            keep.append(s)
    return keep[:MAX_SYMBOLS]


def _held_symbols() -> list[str]:
    """Every symbol whose GEX walls or dark-pool zone the server's cache holds right now."""
    try:
        from api.services.cache import cache
        keys = cache.keys_with_prefix("sig:gxw:") + cache.keys_with_prefix("sig:dpl:")
    except Exception:  # noqa: BLE001
        return []
    return sorted({str(k).split(":", 2)[2] for k in keys})


def compute_held(sym: str) -> dict:
    """The overlays' payloads for ``sym``, computed through their own serve paths (each caches what it builds, so the
    record and the chart read one answer), then read back by ``held_levels``."""
    import asyncio
    from api.routers import signature
    from api.services import pine_financial_uct as u
    for build in (signature._serve_gxw, signature._serve_dpl):
        try:
            build(sym)
        except Exception:  # noqa: BLE001 -- that level is left out of the record, by name in the log
            log.warning("[level-history] %s could not be computed for %s", build.__name__, sym, exc_info=True)
    try:
        from api.services.options_analytics import positioning
        asyncio.run(positioning.levels(sym, "month"))
    except Exception:  # noqa: BLE001
        log.warning("[level-history] positioning could not be computed for %s", sym, exc_info=True)
    return u.held_levels(sym)


def _et_today() -> str:
    from api.services.fundamentals_pit.filings import ET
    return datetime.now(timezone.utc).astimezone(ET).date().isoformat()


def record_today(session: Optional[str] = None, symbols: Optional[Iterable[str]] = None,
                 held_of: Callable[[str], Mapping] = compute_held) -> dict:
    """The after-close snapshot: every tracked symbol's levels, appended as ``session`` (today, ET). Only on a market
    session; a session already recorded is refused before anything is computed."""
    from api.services import pine_financial as pf
    session = session or _et_today()
    if pf._session_close_utc(date.fromisoformat(session)) is None:
        return {"recorded": False, "why": f"{session} is not a market session"}
    if session in recorded_sessions():
        return {"recorded": False, "why": f"{session} is already recorded; a recorded session is never rewritten"}
    syms = list(symbols) if symbols is not None else tracked_symbols(_held_symbols())
    rows = {}
    for s in syms:
        try:
            got = levels_of(held_of(s))
        except Exception:  # noqa: BLE001 -- one symbol never stops the record
            log.warning("[level-history] %s could not be read", s, exc_info=True)
            continue
        # ⛔ only a level computed on THIS session: an older payload a stale slot still serves is not this session's
        got = {k: vt for k, vt in got.items() if _et_day(vt[1]) == session}
        if got:
            rows[s] = got
    return append_session(session, rows)


def _et_day(t: float) -> str:
    from api.services.fundamentals_pit.filings import ET
    return datetime.fromtimestamp(float(t), tz=timezone.utc).astimezone(ET).date().isoformat()


def scheduled_run() -> None:
    """The web scheduler's job (weekdays after the close). Never raises into the scheduler."""
    if os.environ.get("LEVEL_HISTORY_ENABLED", "1").strip() in ("0", "false", "off"):
        return
    try:
        log.info("[level-history] %s", record_today())
    except Exception:  # noqa: BLE001
        log.exception("[level-history] the snapshot failed")


# ── the read (the financial door) ───────────────────────────────────────────────────────────────────────────────────

def read(sym: str) -> dict:
    """``{"rows": [[session, series, value, as_of], ...], "begins": first recorded session or None}`` for ``sym``."""
    with closing(_connect()) as conn:
        rows = conn.execute("SELECT session, series, value, as_of FROM level_daily WHERE symbol = ? ORDER BY session",
                            (str(sym or "").upper(),)).fetchall()
        sessions = recorded_sessions(conn)
    return {"rows": [[r["session"], r["series"], r["value"], r["as_of"]] for r in rows],
            "begins": sessions[0] if sessions else None}


def why(doc: Optional[Mapping]) -> str:
    """The sentence for a level with no recorded value, naming where the record begins."""
    begins = (doc or {}).get("begins")
    if not begins:
        return ("UCT has not recorded this level on any session yet (the daily record keeps each level from its first "
                "recorded session on, never backfilled)")
    return (f"UCT's daily record of the levels began {begins} and holds no recorded value of this level for this "
            "symbol (a symbol is recorded while it is tracked: the broad-market funds, the UCT 20 and every symbol "
            "whose levels a chart computed that session)")


def points(series: str, doc: Optional[Mapping]) -> list[dict]:
    """The dated points of one level: each recorded value placed as the current field places it
    (``pine_financial_uct.current_point``), oldest first."""
    from api.services import pine_financial_uct as u
    out = []
    for r in (doc or {}).get("rows") or []:
        if not isinstance(r, (list, tuple)) or len(r) < 4 or r[1] != series:
            continue
        out.extend({**p, "method": "recorded", "periodEnd": r[0]} for p in u.current_point(r[2], r[3]))
    return out
