"""
darkpool_db.py — SQLite persistence for dark pool block trade data.

Mirrors the flow_db.py architecture: Railway persistent volume, dedup on
insert, date-range queries, streaming CSV output, auto-prune for old data.

Seeding from app/public/Darkpool-data.csv is handled by main.py's startup
background thread (parallel to the flow DB seed) — it is NOT triggered on
import here. That keeps app boot fast and the seed observable in logs.
"""

import sqlite3
import os
import csv
import io
from datetime import datetime, timedelta

# Railway persistent volume path (matches flow_db)
DB_DIR = os.environ.get("RAILWAY_VOLUME_MOUNT_PATH", "/data")
DB_PATH = os.path.join(DB_DIR, "darkpool.db")

# CSV column order — must match what DarkPool.jsx expects from /api/darkpool/data
CSV_COLUMNS = [
    "Date", "Timestamp", "Ticker", "Volume", "Price", "Pct_of_Avg30Day",
    "Notional", "Message", "Type", "SecurityType", "Industry", "Sector",
    "Avg30Day", "Float", "EarningsDate"
]
_HEADER_LINE = ",".join(CSV_COLUMNS) + "\n"

# DB column names in the same logical order (for SELECT)
_DB_COLS = [
    "date", "timestamp", "ticker", "volume", "price", "pct_avg30",
    "notional", "message", "type", "security_type", "industry", "sector",
    "avg30day", "float_shares", "earnings_date"
]
_SELECT_COLS = ", ".join(_DB_COLS)

# Stream batch size: balance ASGI round-trips vs memory.
# Larger = fewer yields, smaller = lower peak memory.
_STREAM_BATCH = 2000


def get_conn():
    os.makedirs(DB_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=10000")
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    """Create tables and indexes if they don't exist. Idempotent + fast."""
    conn = get_conn()
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS darkpool_trades (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            timestamp TEXT,
            ticker TEXT NOT NULL,
            volume REAL,
            price REAL,
            -- pct_avg30 is a RATIO (volume / avg30day), NOT a percent, despite
            -- the name it inherits from the vendor's CSV header. Verified on
            -- every populated row: pct_avg30 == volume/avg30day exactly, and
            -- the vendor's own `message` restates it as ratio*100 ("334.49%
            -- AvgVol"). Read it through _pct_avg_vol(), which is the ONE place
            -- that converts to the percent every consumer of `pctAvgVol`
            -- expects. Never scale it again downstream.
            pct_avg30 REAL,
            notional REAL,
            message TEXT,
            type TEXT,
            security_type TEXT,
            industry TEXT,
            sector TEXT,
            avg30day REAL,
            float_shares REAL,
            earnings_date TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            UNIQUE(date, timestamp, ticker, price, notional, message)
        );

        CREATE INDEX IF NOT EXISTS idx_dp_date ON darkpool_trades(date);
        CREATE INDEX IF NOT EXISTS idx_dp_ticker ON darkpool_trades(ticker);
        CREATE INDEX IF NOT EXISTS idx_dp_type ON darkpool_trades(type);
        CREATE INDEX IF NOT EXISTS idx_dp_date_ticker ON darkpool_trades(date, ticker);

        -- Ephemeral intraday preview table (2026-07-27). Live prints land HERE,
        -- never in darkpool_trades, so the intraday poller can insert every few
        -- minutes without bumping darkpool_aggregator's DB signature (which would
        -- invalidate + rebuild every historical window — the 90d/all rebuild
        -- storm). Same schema + dedup as darkpool_trades. This is a preview only:
        -- the nightly 19:20 ET ingest writes the authoritative session into
        -- darkpool_trades and then clear_today() rolls this table.
        CREATE TABLE IF NOT EXISTS darkpool_today (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            timestamp TEXT,
            ticker TEXT NOT NULL,
            volume REAL,
            price REAL,
            pct_avg30 REAL,   -- a RATIO, same convention as darkpool_trades above
            notional REAL,
            message TEXT,
            type TEXT,
            security_type TEXT,
            industry TEXT,
            sector TEXT,
            avg30day REAL,
            float_shares REAL,
            earnings_date TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            UNIQUE(date, timestamp, ticker, price, notional, message)
        );

        CREATE INDEX IF NOT EXISTS idx_dpt_ticker ON darkpool_today(ticker);
    """)
    conn.close()


def parse_date_to_sortable(date_str):
    """Convert M/D/YYYY to YYYY-MM-DD for consistent sorting."""
    try:
        parts = date_str.strip().split("/")
        if len(parts) >= 3:
            m, d, y = int(parts[0]), int(parts[1]), int(parts[2])
            if y < 100:
                y += 2000
            return f"{y:04d}-{m:02d}-{d:02d}"
    except (ValueError, IndexError):
        pass
    return date_str


# -- the all-symbols pass's own record: which session's file is in (darkpool_flatfile_ingest / _jobs) --

_FLATFILE_DAYS = """CREATE TABLE IF NOT EXISTS darkpool_flatfile_days (
    day   TEXT PRIMARY KEY,      -- YYYY-MM-DD
    ok    INTEGER NOT NULL,      -- 1 = the whole file was read and stored
    tries INTEGER NOT NULL,      -- runs that did not finish it
    at    REAL NOT NULL,         -- epoch seconds of the last run
    note  TEXT)"""


def flatfile_days() -> dict:
    """{YYYY-MM-DD: {ok, tries, at, note}} for every session a run of the all-symbols pass has answered."""
    conn = get_conn()
    try:
        conn.execute(_FLATFILE_DAYS)
        return {r["day"]: {"ok": bool(r["ok"]), "tries": r["tries"], "at": r["at"], "note": r["note"]}
                for r in conn.execute("SELECT day, ok, tries, at, note FROM darkpool_flatfile_days")}
    finally:
        conn.close()


def note_flatfile_day(day: str, ok: bool, note: str = "", at: float = None) -> None:
    """One run's outcome. A day that is in stays in: a later failed run of it changes nothing."""
    at = datetime.now().timestamp() if at is None else at
    conn = get_conn()
    try:
        conn.execute(_FLATFILE_DAYS)
        conn.execute(
            "INSERT INTO darkpool_flatfile_days (day, ok, tries, at, note) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(day) DO UPDATE SET ok = excluded.ok, tries = tries + excluded.tries, at = excluded.at, "
            "note = excluded.note WHERE excluded.ok = 1 OR darkpool_flatfile_days.ok = 0",
            (day, int(ok), 0 if ok else 1, at, str(note)[:300]))
        conn.commit()
    finally:
        conn.close()


def day_size(date_mdyyyy: str) -> tuple:
    """(prints, tickers) stored for one session."""
    conn = get_conn()
    try:
        return tuple(conn.execute(
            "SELECT COUNT(*), COUNT(DISTINCT ticker) FROM darkpool_trades WHERE date = ?", (date_mdyyyy,)).fetchone())
    finally:
        conn.close()


def _resolve_dates(conn, days):
    """Return date strings for the last N trading days, sorted newest first."""
    rows = conn.execute(
        "SELECT DISTINCT date FROM darkpool_trades"
    ).fetchall()
    all_dates = [r["date"] for r in rows]
    all_dates.sort(key=lambda d: parse_date_to_sortable(d), reverse=True)
    if days is not None:
        return all_dates[:days]
    return all_dates


def _insert_rows(csv_text: str, table: str) -> dict:
    """
    Parse CSV text and insert rows into ``table`` (darkpool_trades or
    darkpool_today — identical schema/dedup). Returns
    { inserted, duplicates, errors, total }.
    """
    if table not in ("darkpool_trades", "darkpool_today"):
        raise ValueError(f"refusing to insert into unexpected table {table!r}")

    conn = get_conn()
    reader = csv.DictReader(io.StringIO(csv_text))

    inserted = 0
    duplicates = 0
    errors = 0
    total = 0

    for row in reader:
        total += 1
        try:
            date_raw = (row.get("Date") or "").strip()
            if not date_raw:
                errors += 1
                continue

            ticker = (row.get("Ticker") or "").strip()
            if not ticker:
                errors += 1
                continue

            timestamp = (row.get("Timestamp") or "").strip()
            volume = _float(row.get("Volume"))
            price = _float(row.get("Price"))
            pct_avg30 = _float(row.get("Pct_of_Avg30Day"))
            notional = _float(row.get("Notional"))
            message = (row.get("Message") or "").strip()
            type_ = (row.get("Type") or "").strip()
            security_type = (row.get("SecurityType") or "").strip()
            industry = (row.get("Industry") or "").strip()
            sector = (row.get("Sector") or "").strip()
            avg30day = _float(row.get("Avg30Day"))
            float_shares = _float(row.get("Float"))
            earnings_date = (row.get("EarningsDate") or "").strip()

            cur = conn.execute(f"""
                INSERT OR IGNORE INTO {table}
                (date, timestamp, ticker, volume, price, pct_avg30, notional,
                 message, type, security_type, industry, sector, avg30day,
                 float_shares, earnings_date)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                date_raw, timestamp, ticker, volume, price, pct_avg30, notional,
                message, type_, security_type, industry, sector, avg30day,
                float_shares, earnings_date
            ))

            if cur.rowcount > 0:
                inserted += 1
            else:
                duplicates += 1

        except Exception as e:
            errors += 1
            if errors <= 3:
                print(f"[darkpool_db] Row error ({table}): {e}")

    conn.commit()
    conn.close()

    print(f"[darkpool_db] {table} upload: {inserted} inserted, {duplicates} dupes, "
          f"{errors} errors / {total} total")
    return {"inserted": inserted, "duplicates": duplicates, "errors": errors, "total": total}


def insert_csv_rows(csv_text: str) -> dict:
    """Parse CSV text and insert into darkpool_trades (the historical table)."""
    return _insert_rows(csv_text, "darkpool_trades")


# ── Intraday preview table (darkpool_today) ─────────────────────────────

def insert_today_rows(csv_text: str) -> dict:
    """Insert live intraday prints into the ephemeral darkpool_today table.

    Same parse/dedup as insert_csv_rows but targets the preview table, so a
    poll every few minutes never touches darkpool_trades (and thus never
    invalidates the historical aggregation cache). Returns the insert summary.
    """
    return _insert_rows(csv_text, "darkpool_today")


def today_rows_signature() -> str:
    """Cheap fingerprint of darkpool_today (row_count, max_id). Used as the
    today-aggregate cache key so it rebuilds only when new live prints land —
    independent of the historical darkpool_trades signature."""
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT COUNT(*) AS c, MAX(id) AS m FROM darkpool_today"
        ).fetchone()
        return f"{row['c']}-{row['m'] or 0}"
    finally:
        conn.close()


def clear_today() -> int:
    """Truncate the intraday preview table. Called at session roll and after
    the nightly ingest folds the authoritative day into darkpool_trades.
    Returns the number of rows removed."""
    conn = get_conn()
    try:
        n = conn.execute("SELECT COUNT(*) AS c FROM darkpool_today").fetchone()["c"]
        conn.execute("DELETE FROM darkpool_today")
        conn.commit()
        print(f"[darkpool_db] cleared darkpool_today ({n} rows)")
        return n
    finally:
        conn.close()


def get_today_stats() -> dict:
    """Row/ticker/notional summary of the live preview table + its latest print
    timestamp — feeds the intraday status endpoint and the frontend freshness
    line. Cheap: one partial day of rows."""
    conn = get_conn()
    try:
        total = conn.execute("SELECT COUNT(*) AS c FROM darkpool_today").fetchone()["c"]
        tickers = conn.execute(
            "SELECT COUNT(DISTINCT ticker) AS c FROM darkpool_today").fetchone()["c"]
        row = conn.execute(
            "SELECT MAX(date) AS d, SUM(notional) AS n FROM darkpool_today").fetchone()
        last_ts = conn.execute(
            "SELECT timestamp FROM darkpool_today ORDER BY id DESC LIMIT 1").fetchone()
        return {
            "total_rows": total,
            "tickers": tickers,
            "date": row["d"] if row else None,
            "total_notional": row["n"] if row and row["n"] else 0,
            "last_timestamp": last_ts["timestamp"] if last_ts else None,
        }
    finally:
        conn.close()


def stream_today_csv():
    """Yield the darkpool_today rows as CSV (header first). Mirrors stream_csv
    but for the preview table — the intraday aggregate consumes this."""
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.row_factory = sqlite3.Row
    try:
        cursor = conn.execute(
            f"SELECT {_SELECT_COLS} FROM darkpool_today "
            f"ORDER BY date DESC, timestamp DESC"
        )
        yield _HEADER_LINE
        buf = io.StringIO()
        writer = csv.writer(buf)
        count = 0
        for row in cursor:
            writer.writerow(list(row))
            count += 1
            if count % _STREAM_BATCH == 0:
                yield buf.getvalue()
                buf.seek(0)
                buf.truncate(0)
        remainder = buf.getvalue()
        if remainder:
            yield remainder
    finally:
        conn.close()


# ── Streaming CSV (preferred for /api/darkpool/data) ────────────────────

def stream_csv(days=None, all_data: bool = False):
    """
    Generator that yields CSV chunks from the database.

    Uses cursor iteration (no fetchall) so memory stays flat regardless
    of result size, and rows ship as soon as the first batch is ready —
    no server-side wait for a giant string to be built.

    ``days=None`` or ``all_data=True`` means everything.
    Matches the flow_db.FlowDB.stream_csv pattern.
    """
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.row_factory = sqlite3.Row
    try:
        if all_data or days is None:
            cursor = conn.execute(
                f"SELECT {_SELECT_COLS} FROM darkpool_trades "
                f"ORDER BY date DESC, timestamp DESC"
            )
        else:
            selected_dates = _resolve_dates(conn, days)
            if not selected_dates:
                yield _HEADER_LINE
                return
            placeholders = ",".join(["?"] * len(selected_dates))
            cursor = conn.execute(
                f"SELECT {_SELECT_COLS} FROM darkpool_trades "
                f"WHERE date IN ({placeholders}) "
                f"ORDER BY date DESC, timestamp DESC",
                selected_dates,
            )

        yield _HEADER_LINE

        buf = io.StringIO()
        writer = csv.writer(buf)
        count = 0

        for row in cursor:
            writer.writerow(list(row))
            count += 1
            if count % _STREAM_BATCH == 0:
                yield buf.getvalue()
                buf.seek(0)
                buf.truncate(0)

        remainder = buf.getvalue()
        if remainder:
            yield remainder
    finally:
        conn.close()


# ── Legacy full-string method (kept for backward compat) ────────────────

def get_data_csv(days=None, all_data: bool = False) -> str:
    """
    Retrieve dark pool data as CSV text. Kept for backward compat — new
    code should use stream_csv() to avoid building large strings in memory.
    """
    if days is None and not all_data:
        days = 1
    return "".join(stream_csv(days=days, all_data=all_data))


def get_available_dates() -> list:
    """Return list of unique trading dates in the DB, sorted chronologically."""
    conn = get_conn()
    rows = conn.execute("SELECT DISTINCT date FROM darkpool_trades").fetchall()
    conn.close()
    dates = [r["date"] for r in rows]
    dates.sort(key=lambda d: parse_date_to_sortable(d))
    return dates


def get_stats() -> dict:
    """Return DB stats for admin dashboard."""
    conn = get_conn()
    total = conn.execute("SELECT COUNT(*) as c FROM darkpool_trades").fetchone()["c"]
    dates = conn.execute("SELECT COUNT(DISTINCT date) as c FROM darkpool_trades").fetchone()["c"]
    tickers = conn.execute("SELECT COUNT(DISTINCT ticker) as c FROM darkpool_trades").fetchone()["c"]
    # 2026-07-24: `date` is TEXT in M/D/YYYY, so ORDER BY date is a LEXICOGRAPHIC
    # sort — "7/9/2026" beats "7/24/2026" because '9' > '2'. That made
    # latest_date report 7/9 while the DB actually ran through 7/23, which is
    # misleading precisely when you check it (confirming a nightly ingest ran).
    # Every other function here already routes through parse_date_to_sortable();
    # do the same by sorting the distinct dates in Python.
    _all_dates = [r["date"] for r in
                  conn.execute("SELECT DISTINCT date FROM darkpool_trades").fetchall()]
    _all_dates.sort(key=parse_date_to_sortable)
    latest = {"date": _all_dates[-1]} if _all_dates else None
    earliest = {"date": _all_dates[0]} if _all_dates else None
    db_size = os.path.getsize(DB_PATH) if os.path.exists(DB_PATH) else 0
    conn.close()
    return {
        "total_rows": total,
        "trading_days": dates,
        "tickers": tickers,
        "latest_date": latest["date"] if latest else None,
        "earliest_date": earliest["date"] if earliest else None,
        "db_path": DB_PATH,
        "db_size_mb": round(db_size / 1e6, 1),
    }


def prune_old_data(keep_days: int = 120):
    """Remove data older than keep_days trading days."""
    conn = get_conn()
    dates = conn.execute(
        "SELECT DISTINCT date FROM darkpool_trades"
    ).fetchall()
    date_list = sorted(
        [r["date"] for r in dates],
        key=lambda d: parse_date_to_sortable(d),
        reverse=True
    )
    if len(date_list) <= keep_days:
        conn.close()
        return 0

    old_dates = date_list[keep_days:]
    placeholders = ",".join("?" * len(old_dates))
    result = conn.execute(
        f"DELETE FROM darkpool_trades WHERE date IN ({placeholders})",
        old_dates
    )
    deleted = result.rowcount
    conn.commit()
    conn.close()
    print(f"[darkpool_db] Pruned {deleted} rows from {len(old_dates)} old trading days")
    return deleted


def clear_all():
    """Delete all data (admin use)."""
    conn = get_conn()
    conn.execute("DELETE FROM darkpool_trades")
    conn.execute(_FLATFILE_DAYS)
    conn.execute("DELETE FROM darkpool_flatfile_days")       # their prints are gone: the days are owed again
    conn.commit()
    conn.close()
    print("[darkpool_db] Cleared all data")


# ── Helpers ────────────────────────────────────────────────────────────

def _float(val):
    try:
        return float(val) if val else None
    except (ValueError, TypeError):
        return None


# ── pct_avg30 → pctAvgVol: the ONE place the unit is converted ─────────
#
# The stored column is the vendor's raw CSV field `Pct_of_Avg30Day`, and
# despite that name it holds a RATIO, not a percent. Measured 2026-08-23
# against C:\data\darkpool.db (1,377 populated rows, the only ones there
# are):
#
#   * pct_avg30 == volume / avg30day EXACTLY — 0 violations at 1e-9
#     relative on 1,377 of 1,377 rows.
#   * The vendor restates the same figure in its free-text `message` as
#     "334.49% AvgVol", i.e. ratio * 100, on the same 1,377 rows.
#
# Every consumer of the published key reads a PERCENT: darkpool_router's
# response docstring writes `"pctAvgVol": 350`; StockChart's zone tooltip
# renders `Math.round(pctAvgVol)%`; the DarkPool table header is
# "% AvgVol"; and darkpool_aggregator publishes the SAME key parsed out
# of `message`, already a percent. Publishing the ratio made a block that
# traded at 334% of its 30-day average render as "3%" — negligible
# instead of a 3.3x volume event.
#
# ⛔ The conversion lives here and nowhere else. Do not scale pctAvgVol
# again downstream: _print_row is the only shaper, and every other
# producer (zones, windows, drilldowns) carries its output forward
# unchanged. A second multiply is a second authority over one value.
_PCT_AVG30_RATIO_TO_PERCENT = 100.0


def _pct_avg_vol(raw):
    """Publish `pct_avg30` as a PERCENT of 30-day average volume, or None.

    ⛔ Returns None — never 0 — when the vendor did not supply the figure.
    A `0` here reads as "this print was nothing special", sorts to the
    bottom of any ranking, and passes any `> 0` filter as False, so it is
    indistinguishable from a real answer of "no unusual volume". It is
    absent on 162,425 of 163,803 priced prints (99.16%), so the fabricated
    zero was not an edge case — it was the column.
    """
    ratio = _float(raw)
    if ratio is None:
        return None
    return ratio * _PCT_AVG30_RATIO_TO_PERCENT


def get_ticker_prints(ticker: str, days: int = 30, limit: int = 30, order: str = "date") -> list:
    """Return top dark pool prints for a single ticker over the last ``days``.

    ``order`` controls which ``limit`` prints survive the cap:
      - ``"date"`` (default): most RECENT first — for the Patterns drilldown, where
        current activity is what matters.
      - ``"notional"``: BIGGEST first, across the whole window — for the chart ZONE
        overlay, whose display is already size-ranked. On a heavy dark-flow name
        (e.g. SMH) a recency cap is used up by the last few days and hides large
        historical zones at other price levels; ranking by notional surfaces them.

    Each row dict is shaped by ``_print_row`` — see it for the field list and
    for ``pctAvgVol``'s unit (a percent) and its honest ``None``.
    """
    if not ticker:
        return []
    ticker = ticker.upper().strip()
    if not ticker.replace(".", "").isalnum():
        return []
    if days <= 0 or days > 365:
        days = 30
    if limit <= 0 or limit > 200:
        limit = 30
    by_notional = (order == "notional")
    _order_sql = ("notional DESC, parse_sort_date(date) DESC" if by_notional
                  else "parse_sort_date(date) DESC, notional DESC")

    conn = get_conn()
    try:
        # Use sortable dates (YYYY-MM-DD) for proper range filtering. Take
        # the last N distinct dates, then pull all trades for the ticker on
        # those dates and let the caller filter / rank.
        cur = conn.execute(
            f"""
            WITH recent_dates AS (
                SELECT DISTINCT date FROM darkpool_trades
                ORDER BY parse_sort_date(date) DESC LIMIT ?
            )
            SELECT date, timestamp, price, notional, pct_avg30, volume, type, message
            FROM darkpool_trades
            WHERE ticker = ?
              AND date IN (SELECT date FROM recent_dates)
              AND notional IS NOT NULL
            ORDER BY {_order_sql}
            LIMIT ?
            """,
            (days, ticker, limit),
        )
        rows = cur.fetchall()
    except sqlite3.OperationalError:
        # parse_sort_date isn't a SQL function — fall back to Python-side sort.
        cur = conn.execute(
            "SELECT DISTINCT date FROM darkpool_trades",
        )
        all_dates = [r[0] for r in cur.fetchall()]
        all_dates.sort(key=parse_date_to_sortable, reverse=True)
        recent = set(all_dates[:days])
        if not recent:
            conn.close()
            return []
        placeholders = ",".join("?" for _ in recent)
        cur = conn.execute(
            f"""
            SELECT date, timestamp, price, notional, pct_avg30, volume, type, message
            FROM darkpool_trades
            WHERE ticker = ?
              AND date IN ({placeholders})
              AND notional IS NOT NULL
            """,
            (ticker, *recent),
        )
        raw = cur.fetchall()
        if by_notional:
            raw.sort(key=lambda r: (r[3] or 0, parse_date_to_sortable(r[0])), reverse=True)
        else:
            raw.sort(key=lambda r: (parse_date_to_sortable(r[0]), r[3] or 0), reverse=True)
        rows = raw[:limit]
    finally:
        conn.close()

    # ONE row shaper for every print this module publishes. This function used
    # to carry a byte-identical hand-written copy of _print_row's body, and the
    # two drifted the moment a value's definition moved — the `pctAvgVol` unit
    # fix had to be applied twice to be applied at all. Delegate; never re-copy.
    return [_print_row(r) for r in rows]


def _print_row(row) -> dict:
    """Shape one darkpool_trades row into the print dict callers expect.

    THE one shaper — ``get_ticker_prints``, ``get_ticker_prints_window`` and
    ``get_ticker_zones`` all route through it, so a value's definition has a
    single owner. Row order is the shared SELECT list:
    ``date, timestamp, price, notional, pct_avg30, volume, type, message``.

    Emits: date (short M/D), dateLong, dateRaw, price, notional, pctAvgVol
    (a PERCENT via ``_pct_avg_vol``, or **None** when the vendor gave us
    nothing), volume, type.
    """
    date_str = row[0]
    # Convert M/D/YYYY to short M/D for compact display
    date_short = date_str
    try:
        parts = date_str.split("/")
        if len(parts) >= 2:
            date_short = f"{int(parts[0])}/{int(parts[1])}"
    except (ValueError, IndexError):
        pass
    # Full date for tooltip
    date_long = date_str
    try:
        sortable = parse_date_to_sortable(date_str)
        y, m, d = sortable.split("-")
        months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"]
        date_long = f"{months[int(m)-1]} {int(d)}, {y}"
    except (ValueError, IndexError):
        pass
    return {
        "date": date_short,
        "dateLong": date_long,
        "dateRaw": date_str,
        "price": _float(row[2]),
        "notional": _float(row[3]),
        "pctAvgVol": _pct_avg_vol(row[4]),
        "volume": _float(row[5]),
        "type": row[6] or "",
    }


def get_ticker_prints_window(ticker: str, days: int = 30) -> list:
    """Return EVERY print for a ticker over the last N trading days — no row cap.

    Same guards, same date handling (``_resolve_dates``) and same row shape as
    ``get_ticker_prints``, but without its ``LIMIT``. That limit exists to bound
    a display drilldown; for an aggregate (clustering prints into levels) it
    silently truncates the window on a high-volume ticker: ordered date DESC,
    200 rows can cover only the newest handful of dates, so the OLDEST dates —
    and any level that lives on them — vanish from the aggregate entirely. A
    partial window would produce a confidently-wrong #1 level, so this read
    takes the whole window.

    Rows come back newest-date-first, then notional desc, matching
    ``get_ticker_prints``' ordering.
    """
    if not ticker:
        return []
    ticker = ticker.upper().strip()
    if not ticker.replace(".", "").isalnum():
        return []
    if days <= 0 or days > 365:
        days = 30

    conn = get_conn()
    try:
        recent = _resolve_dates(conn, days)
        if not recent:
            return []
        placeholders = ",".join("?" for _ in recent)
        cur = conn.execute(
            f"""
            SELECT date, timestamp, price, notional, pct_avg30, volume, type, message
            FROM darkpool_trades
            WHERE ticker = ?
              AND date IN ({placeholders})
              AND notional IS NOT NULL
            """,
            (ticker, *recent),
        )
        rows = cur.fetchall()
    finally:
        conn.close()

    rows = sorted(
        rows,
        key=lambda r: (parse_date_to_sortable(r[0]), r[3] or 0),
        reverse=True,
    )
    return [_print_row(r) for r in rows]


def _dp_dnum(date_raw) -> int:
    """M/D/YYYY (or M/D) → sortable YYYYMMDD int for 'most recent print' picks."""
    parts = str(date_raw or "").split("/")
    if len(parts) < 2:
        return 0
    def _i(x):
        try:
            return int(x)
        except (TypeError, ValueError):
            return 0
    m, d = _i(parts[0]), _i(parts[1])
    y = _i(parts[2]) if len(parts) >= 3 else 0
    return y * 10000 + m * 100 + d


def _cluster_prints_to_zones(prints: list, zone_pct: float = 0.02,
                             recent_days: int = 30) -> list:
    """Cluster prints into price-band zones, summing CUMULATIVE notional + volume.

    ANCHORED clustering (mirrors api.services.signature.darkpool_levels): a print
    joins the current zone only while it stays within one band-width of the zone's
    LOWEST price (its anchor). Band width = ``zone_pct`` of the median price. This
    is deliberately NOT a running-mean greedy merge: greedy lets a chain of
    closely-spaced prints drift-merge into one arbitrarily-wide zone, which folds a
    recent higher print into an old lower accumulation and mislabels the level
    (SPY: a $460B stack at $742 tagged "Aug 12" from one recent print sucked in).

    Every zone carries its full date SPAN (``dateStart``→``dateEnd``) so a multi-day
    accumulation reads as one, not as a single recent print. Uncapped — every print
    in the window contributes to its zone's cumulative notional.
    """
    rows = [p for p in prints
            if (p.get("price") or 0) > 0 and (p.get("notional") or 0) > 0]
    if not rows:
        return []
    # "Recent" window for each zone's fresh-notional accent (the chart recency
    # cap) + the biggest/latest-print tooltip rows: a member counts as recent if
    # its date is on/after (today − recent_days). YYYYMMDD ints are monotonic with
    # the calendar, so comparing _dp_dnum to a cutoff dnum IS a valid date compare.
    _cut = datetime.now() - timedelta(days=recent_days)
    cutoff_dnum = _cut.year * 10000 + _cut.month * 100 + _cut.day
    prices = sorted(p["price"] for p in rows)
    bin_w = prices[len(prices) // 2] * zone_pct   # median-based band width
    if bin_w <= 0:
        return []
    zones: list = []
    cur = None
    for p in sorted(rows, key=lambda r: r["price"]):
        price = p["price"]
        if cur is None or price > cur["anchor"] + bin_w:
            cur = {"anchor": price, "priceLow": price, "priceHigh": price,
                   "notional": 0.0, "volume": 0.0, "_members": []}
            zones.append(cur)
        cur["priceHigh"] = price               # prices ascend → last seen is highest
        cur["notional"] += (p.get("notional") or 0)
        cur["volume"] += (p.get("volume") or 0)
        cur["_members"].append(p)
    out = []
    for z in zones:
        members = z.pop("_members")
        wsum = sum((m.get("price") or 0) * (m.get("notional") or 0) for m in members)
        price = wsum / (z["notional"] or 1)    # notional-weighted centre of the band
        dated = [m for m in members if _dp_dnum(m.get("dateRaw")) > 0]
        newest = max(dated, key=lambda m: _dp_dnum(m.get("dateRaw"))) if dated else members[-1]
        oldest = min(dated, key=lambda m: _dp_dnum(m.get("dateRaw"))) if dated else members[0]
        # Single biggest print in the band + notional traded in the recent window
        # (drives the tooltip's ★ Biggest / Latest / Recent rows and the bar's
        # recency cap = recentNotional / total).
        biggest = max(members, key=lambda m: m.get("notional") or 0)
        recent_notional = sum((m.get("notional") or 0) for m in members
                              if _dp_dnum(m.get("dateRaw")) >= cutoff_dnum)
        out.append({
            "price": round(price, 4),
            "priceLow": round(z["priceLow"], 4),
            "priceHigh": round(z["priceHigh"], 4),
            "notional": z["notional"],
            "volume": z["volume"],
            "printCount": len(members),
            "_clusterCount": len(members),
            "_isCluster": len(members) > 1,
            "biggestPrint": biggest.get("notional") or 0,
            # The single biggest + most-recent prints inside the band, and how much
            # of the zone's notional is fresh (last `recent_days`). A 6-month zone
            # can then show whether it's still being worked or is stale accumulation.
            "topPrint": {
                "notional": biggest.get("notional") or 0,
                "date": biggest.get("dateLong"),
                "price": biggest.get("price"),
            },
            "latestPrint": {
                "notional": newest.get("notional") or 0,
                "date": newest.get("dateLong"),
                "price": newest.get("price"),
            },
            "recentNotional": recent_notional,
            "recentDays": recent_days,
            # newest drives isLatest + the single-print date; the SPAN below drives
            # the tooltip so an accumulation zone never reads as one recent print.
            "date": newest.get("date"),
            "dateLong": newest.get("dateLong"),
            "dateRaw": newest.get("dateRaw"),
            "dateStart": oldest.get("dateLong") or oldest.get("dateRaw"),
            "dateEnd": newest.get("dateLong") or newest.get("dateRaw"),
            # Carried forward from _print_row unchanged — already a percent, and
            # already None when unknown. ⛔ No `or 0` here: this re-fabricated
            # the zero that _pct_avg_vol exists to refuse, on the chart-zone
            # payload, one layer after it had been correctly omitted.
            "pctAvgVol": newest.get("pctAvgVol"),
            "type": newest.get("type"),
        })
    return out


def get_ticker_zones(ticker: str, days: int = 180, zone_pct: float = 0.02,
                     limit: int = 25, max_prints: int = 8000) -> list:
    """Server-side dark-pool ZONE aggregation for the chart overlay.

    Clusters the window's prints into ``zone_pct`` price bands, summing cumulative
    notional so a level accumulated across many days shows its true total (the old
    client fetch capped at the top-200 prints, understating multi-day levels).

    Bounded to the top ``max_prints`` prints BY NOTIONAL — not for correctness but
    for SPEED: a heavy dark-flow name (QQQ/SPY) has tens of thousands of prints per
    window, and pulling + clustering all of them in Python made the overlay pop in
    seconds late. The tail past the biggest few thousand adds negligible notional to
    any zone, so zones stay accurate while first-paint stays fast. Returns the top
    ``limit`` zones by notional, newest-print zone flagged ``isLatest``.
    """
    if not ticker:
        return []
    ticker = ticker.upper().strip()
    if not ticker.replace(".", "").isalnum():
        return []
    if days <= 0 or days > 365:
        days = 30
    conn = get_conn()
    try:
        recent = _resolve_dates(conn, days)
        if not recent:
            return []
        placeholders = ",".join("?" for _ in recent)
        cur = conn.execute(
            f"""
            SELECT date, timestamp, price, notional, pct_avg30, volume, type, message
            FROM darkpool_trades
            WHERE ticker = ?
              AND date IN ({placeholders})
              AND notional IS NOT NULL
              AND price > 0
            ORDER BY notional DESC
            LIMIT ?
            """,
            (ticker, *recent, int(max_prints)),
        )
        rows = cur.fetchall()
    finally:
        conn.close()
    if not rows:
        return []
    zones = _cluster_prints_to_zones([_print_row(r) for r in rows], zone_pct=zone_pct)
    if zones:
        newest = max(_dp_dnum(z.get("dateRaw")) for z in zones)
        for z in zones:
            z["isLatest"] = bool(newest > 0 and _dp_dnum(z.get("dateRaw")) == newest)
    zones.sort(key=lambda z: z.get("notional") or 0, reverse=True)
    return zones[:limit]


# ── Sector / subsector rollup (2026-12-12) ─────────────────────────────────
# Dark-pool notional grouped by GICS sector and industry ("subsector"), with the
# preceding equal-length window so each row can show period-over-period change.
#
# ⚠️ FUNDS ARE EXCLUDED FROM THE SECTOR RANKING BY DESIGN. A fund has no GICS
# sector, and the vendor does not leave the column blank — it returns a bogus
# value (FMP reports "Financial Services" for broad-index ETFs; see the same
# note in darkpool_eod._ETF_TYPE). Rolling funds up by `sector` therefore does
# not merely add noise, it credits SPY/QQQ-scale notional to a real sector and
# corrupts the ranking. Funds are summed into their own bucket instead.
#
# A blank sector is NOT a fund tell: real equities (CCL, FER) ship blank. Those
# land in `unclassified` so the parts still reconcile to the window total.

# Mirrors FUND_SECURITY_TYPES in app/src/pages/DarkPool.jsx. This was the only
# ETF-vs-stock tell the feed carried while BBS owned the tape.
#
# ⚰ IT IS BLANK ON EVERY MASSIVE ROW (2026-12-13). `darkpool_massive_ingest`
# builds each row with "SecurityType": "" (and "Sector": "", "Industry": ""),
# so on everything since the 7/24 cutover this test matches nothing and every
# fund reads as an equity. That is why `_FUND_INDUSTRIES` below exists: it is
# not a second opinion, it is the ONLY fund tell on current data.
FUND_SECURITY_TYPES = frozenset({
    "etf", "etf/fund", "fund", "open-end mutual fund",
    "closed-end fund", "structured products", "unit investment trust",
})

# ⭐ THE FUND TELL ON CURRENT DATA. `industry_map` (Finviz-seeded) classifies
# the whole market, and it hands EVERY fund the industry "Exchange Traded Fund"
# while handing it a bogus SECTOR — measured 2026-12-13 on production: SPY, QQQ,
# IWM, VOO, XLK, SMH and IBIT all come back sector "Financial". So the resolved
# sector alone would do exactly the damage this rollup was built to prevent
# (credit SPY-scale notional to Financials); the industry is what saves it.
# Checked BEFORE the sector is read, for that reason.
_FUND_INDUSTRIES = frozenset({"exchange traded fund", "etf", "fund"})

# Sector strings that carry no information. Matches the frontend's filter.
_EMPTY_SECTORS = frozenset({"", "miscellaneous", "other", "none", "n/a", "-"})


def _is_fund(security_type: str, ticker: str, extra: frozenset,
             industry: str = "") -> bool:
    if (security_type or "").strip().lower() in FUND_SECURITY_TYPES:
        return True
    if (industry or "").strip().lower() in _FUND_INDUSTRIES:
        return True
    return (ticker or "").strip().upper() in extra


# ⭐ Sector/industry resolution (2026-12-13). `darkpool_trades.sector` and
# `.industry` are DEAD COLUMNS on anything ingested since the 7/24 Massive
# cutover — the ingest writes "" into both (see darkpool_massive_ingest's row
# builder), and the flat-file ingest's own header says enrichment is "left to
# display-time". Only the retired BBS CSV upload path ever filled them.
#
# So the rollup resolves a blank sector at READ time, through the same
# universe-wide `industry_map` the breadth drill-down uses (12,472 rows on
# production, Finviz-seeded, persisted, prewarmed at startup). The row's OWN
# value still wins when it has one, so pre-7/24 BBS rows are untouched.
#
# The resolver is INJECTED rather than imported so this module stays free of
# network calls and `_build_sector_flows` / `_build_sector_rotation` stay pure
# and testable. Callers pass `industry_map.get_groups`.
def _resolved_rows(rows, groups: dict):
    """Rows with a blank sector/industry filled from ``groups``
    ({TICKER: {"sector","industry"}}). Returns plain dicts; the pure builders
    read rows by key, so sqlite3.Row and dict are interchangeable to them."""
    out = []
    for row in rows:
        sec = (row["sector"] or "").strip()
        ind = (row["industry"] or "").strip()
        if sec.lower() in _EMPTY_SECTORS:
            g = groups.get((row["ticker"] or "").strip().upper()) or {}
            sec = (g.get("sector") or "").strip() or sec
            if ind.lower() in _EMPTY_SECTORS:
                ind = (g.get("industry") or "").strip() or ind
        out.append({"ticker": row["ticker"], "sector": sec, "industry": ind,
                    "security_type": row["security_type"],
                    "n": row["n"], "c": row["c"]})
    return out


def _group_map(resolve_groups, tickers) -> dict:
    """Resolve tickers → {"sector","industry"} through the injected resolver.
    Fail-soft: a resolver that is absent or throws leaves every row on its own
    stored value, which is the pre-2026-12-13 behaviour (an empty card), never
    a wrong sector."""
    if not resolve_groups or not tickers:
        return {}
    try:
        return resolve_groups(sorted(tickers)) or {}
    except Exception:
        import logging
        logging.getLogger(__name__).warning(
            "[darkpool] sector resolve failed; rows keep their stored sector",
            exc_info=True)
        return {}


def _pct_change(cur: float, prior: float):
    """Period-over-period change as a percent. None when there is no prior base
    to divide by — a sector with no prior flow is 'new', not '+infinity%'."""
    if not prior or prior <= 0:
        return None
    return (cur - prior) / prior * 100.0


def get_sector_flows(days: int = 21, *, extra_fund_tickers=frozenset(),
                     top_sectors: int = 12, top_subsectors: int = 6,
                     top_tickers: int = 4, resolve_groups=None) -> dict:
    """Aggregate dark-pool notional by sector and subsector over the last
    ``days`` trading sessions present in the DB, against the preceding
    equal-length window.

    Window selection reuses ``_resolve_dates`` (trading dates actually in the
    table), so 1W/1M/3M mean 5/21/63 SESSIONS, not calendar days, and a holiday
    week does not silently shorten the comparison.

    Returns ``{days, dates, priorDates, totalNotional, priorTotalNotional,
    sectors:[...], subsectors:[...], funds:{...}, unclassified:{...}}``.
    Each sector carries ``notional, prints, tickers, priorNotional, change,
    share, topTickers[], subsectors[]``. Never raises on empty data.
    """
    if days <= 0 or days > 365:
        days = 21
    extra = frozenset(t.strip().upper() for t in extra_fund_tickers if t and t.strip())

    conn = get_conn()
    try:
        window = _resolve_dates(conn, days * 2)   # current + prior, newest first
        if not window:
            return {"days": days, "dates": [], "priorDates": [], "totalNotional": 0.0,
                    "priorTotalNotional": 0.0, "sectors": [], "subsectors": [],
                    "funds": _empty_bucket(), "unclassified": _empty_bucket()}
        cur_dates, prior_dates = window[:days], window[days:]

        def pull(dates):
            if not dates:
                return []
            ph = ",".join("?" for _ in dates)
            return conn.execute(
                f"""
                SELECT sector, industry, ticker, security_type,
                       SUM(notional) AS n, COUNT(*) AS c
                FROM darkpool_trades
                WHERE date IN ({ph})
                  AND notional IS NOT NULL
                  AND notional > 0
                GROUP BY sector, industry, ticker, security_type
                """,
                tuple(dates),
            ).fetchall()

        cur_rows, prior_rows = pull(cur_dates), pull(prior_dates)
    finally:
        conn.close()

    # One resolver call for BOTH windows: the ticker sets overlap almost
    # entirely, and the map read is batched 400 at a time inside industry_map.
    groups = _group_map(resolve_groups,
                        {(r["ticker"] or "").strip().upper()
                         for r in list(cur_rows) + list(prior_rows)})
    cur_rows = _resolved_rows(cur_rows, groups)
    prior_rows = _resolved_rows(prior_rows, groups)

    return _build_sector_flows(cur_rows, prior_rows, cur_dates, prior_dates, days,
                               extra, top_sectors, top_subsectors, top_tickers)


def _empty_bucket() -> dict:
    return {"notional": 0.0, "prints": 0, "tickers": 0, "priorNotional": 0.0,
            "change": None, "topTickers": []}


def _build_sector_flows(cur_rows, prior_rows, cur_dates, prior_dates, days,
                        extra, top_sectors, top_subsectors, top_tickers) -> dict:
    """Pure rollup over the two windows' grouped rows. Split out from the SQL so
    it is unit-testable without a database."""
    from collections import defaultdict

    def new_sector():
        return {"notional": 0.0, "prints": 0, "tickers": {},
                "subsectors": defaultdict(lambda: {"notional": 0.0, "prints": 0,
                                                   "tickers": {}})}

    sectors = defaultdict(new_sector)
    funds = {"notional": 0.0, "prints": 0, "tickers": {}}
    unclassified = {"notional": 0.0, "prints": 0, "tickers": {}}
    prior_sector = defaultdict(float)
    prior_sub = defaultdict(float)
    prior_funds = 0.0
    prior_unclassified = 0.0
    total = 0.0
    prior_total = 0.0

    def bucket_of(row):
        """Which bucket a grouped row belongs to: ('fund'|'unclassified'|sector)."""
        tk = (row["ticker"] or "").strip().upper()
        ind_raw = (row["industry"] or "").strip()
        # Industry first: on Massive rows it is the only fund tell, and a fund's
        # RESOLVED sector is bogus ("Financial"), so reading the sector before
        # this test would bank SPY-scale notional into a real sector.
        if _is_fund(row["security_type"], tk, extra, ind_raw):
            return "fund", "", tk
        sec = (row["sector"] or "").strip()
        if sec.lower() in _EMPTY_SECTORS:
            return "unclassified", "", tk
        ind = (row["industry"] or "").strip()
        return sec, (ind if ind.lower() not in _EMPTY_SECTORS else "Unclassified"), tk

    for row in cur_rows:
        n = float(row["n"] or 0.0)
        if n <= 0:
            continue
        c = int(row["c"] or 0)
        total += n
        key, ind, tk = bucket_of(row)
        if key == "fund":
            funds["notional"] += n; funds["prints"] += c
            funds["tickers"][tk] = funds["tickers"].get(tk, 0.0) + n
            continue
        if key == "unclassified":
            unclassified["notional"] += n; unclassified["prints"] += c
            unclassified["tickers"][tk] = unclassified["tickers"].get(tk, 0.0) + n
            continue
        s = sectors[key]
        s["notional"] += n; s["prints"] += c
        s["tickers"][tk] = s["tickers"].get(tk, 0.0) + n
        sub = s["subsectors"][ind]
        sub["notional"] += n; sub["prints"] += c
        sub["tickers"][tk] = sub["tickers"].get(tk, 0.0) + n

    for row in prior_rows:
        n = float(row["n"] or 0.0)
        if n <= 0:
            continue
        prior_total += n
        key, ind, _tk = bucket_of(row)
        if key == "fund":
            prior_funds += n
        elif key == "unclassified":
            prior_unclassified += n
        else:
            prior_sector[key] += n
            prior_sub[(key, ind)] += n

    def top_list(tickers: dict, k: int):
        return [{"t": t, "n": round(v, 2)} for t, v in
                sorted(tickers.items(), key=lambda kv: kv[1], reverse=True)[:k]]

    out_sectors = []
    for sec, s in sectors.items():
        prior_n = prior_sector.get(sec, 0.0)
        subs = []
        for ind, sub in s["subsectors"].items():
            p = prior_sub.get((sec, ind), 0.0)
            subs.append({
                "industry": ind,
                "notional": round(sub["notional"], 2),
                "prints": sub["prints"],
                "tickers": len(sub["tickers"]),
                "priorNotional": round(p, 2),
                "change": _pct_change(sub["notional"], p),
                "share": (sub["notional"] / s["notional"] * 100.0) if s["notional"] else 0.0,
                "topTickers": top_list(sub["tickers"], top_tickers),
            })
        subs.sort(key=lambda x: x["notional"], reverse=True)
        out_sectors.append({
            "sector": sec,
            "notional": round(s["notional"], 2),
            "prints": s["prints"],
            "tickers": len(s["tickers"]),
            "priorNotional": round(prior_n, 2),
            "change": _pct_change(s["notional"], prior_n),
            "share": 0.0,   # filled below, once the equity base is known
            "topTickers": top_list(s["tickers"], top_tickers),
            "subsectors": subs[:top_subsectors],
        })
    out_sectors.sort(key=lambda x: x["notional"], reverse=True)

    # Share is a share of CLASSIFIED EQUITY notional, not of the window total.
    # Dividing by the total would make every sector look small simply because
    # funds carry most of the tape, which is not what "share of sector flow"
    # should mean on a card whose whole point is where single-name money went.
    equity_base = sum(s["notional"] for s in out_sectors) or 1.0
    for s in out_sectors:
        s["share"] = s["notional"] / equity_base * 100.0

    flat_subs = []
    for s in out_sectors:
        for sub in s["subsectors"]:
            flat_subs.append({**sub, "sector": s["sector"]})
    flat_subs.sort(key=lambda x: x["notional"], reverse=True)

    def finish(bucket: dict, prior_n: float) -> dict:
        return {"notional": round(bucket["notional"], 2), "prints": bucket["prints"],
                "tickers": len(bucket["tickers"]),
                "priorNotional": round(prior_n, 2),
                "change": _pct_change(bucket["notional"], prior_n),
                "topTickers": top_list(bucket["tickers"], top_tickers)}

    return {
        "days": days,
        "dates": cur_dates,
        "priorDates": prior_dates,
        "totalNotional": round(total, 2),
        "priorTotalNotional": round(prior_total, 2),
        "equityNotional": round(sum(s["notional"] for s in out_sectors), 2),
        "sectors": out_sectors[:top_sectors],
        "subsectors": flat_subs[:top_subsectors * 2],
        "funds": finish(funds, prior_funds),
        "unclassified": finish(unclassified, prior_unclassified),
    }


# ── Sector ROTATION (2026-12-12) ───────────────────────────────────────────
# A ranking by size is not a signal: Technology is the largest dark-pool sector
# every single week, so ordering by notional prints the same leaderboard each
# time. Rotation asks the useful question instead — what MOVED, is that move
# unusual FOR THAT SECTOR, and which name drove it.
#
# Three ideas do the work:
#   share shift — each sector's % of single-name flow now vs the prior window.
#       Self-normalizing: a holiday week or an opex week scales every sector at
#       once and cancels out, which raw dollars and a raw % change do not.
#   pace percentile — the window's mean $/session ranked against that sector's
#       OWN trailing distribution. +14% means nothing until you know whether
#       +14% is ordinary for Energy. Needs history; degrades to None without it.
#   driver + breadth — the ticker carrying the move and how much of it, plus how
#       many names moved with it. Separates one $500M cross from a real bid, and
#       hands you a ticker to pull up rather than a sector to admire.

ROTATION_MIN_BASELINE = 20   # rolling samples needed before a percentile is honest


def _rolling_means(series: list, win: int) -> list:
    """Every contiguous ``win``-length mean in ``series`` (oldest → newest).
    Each window is re-summed: a running subtract-and-add total drifts in float,
    so a percentile would depend on how far back the history started."""
    if win <= 0 or len(series) < win:
        return []
    return [sum(series[i - win:i]) / win for i in range(win, len(series) + 1)]


def _percentile_of(value: float, population: list):
    """Share of ``population`` at or below ``value``, 0-100. None when the
    population is too thin to mean anything."""
    if not population or len(population) < ROTATION_MIN_BASELINE:
        return None
    below = sum(1 for p in population if p <= value)
    return below / len(population) * 100.0


def _pace_multiple(value: float, population: list):
    """This window's $/session over the MEDIAN of the sector's own trailing
    windows. "2.3x usual".

    ⭐ MEDIAN, never the mean: one enormous session in the baseline would drag
    the mean up and make a genuinely busy window read as ordinary. Same
    ROTATION_MIN_BASELINE bar as the percentile, because a multiple off four
    samples is not a baseline either."""
    if not population or len(population) < ROTATION_MIN_BASELINE:
        return None
    srt = sorted(population)
    n = len(srt)
    med = srt[n // 2] if n % 2 else (srt[n // 2 - 1] + srt[n // 2]) / 2.0
    if med <= 0:
        return None
    return value / med


def _rotation_rows(cur_map: dict, prior_map: dict, cur_total: float,
                   prior_total: float, percentiles: dict, min_notional: float,
                   multiples: dict = None):
    """Build a rotation row per key. Pure; ``cur_map``/``prior_map`` are
    ``key -> {notional, prints, tickers:{sym: notional}}``."""
    rows = []
    empty = {"notional": 0.0, "prints": 0, "tickers": {}}
    for key in set(cur_map) | set(prior_map):
        cur = cur_map.get(key) or empty
        prior = prior_map.get(key) or empty
        if max(cur["notional"], prior["notional"]) < min_notional:
            continue
        share_now = (cur["notional"] / cur_total * 100.0) if cur_total else 0.0
        share_prior = (prior["notional"] / prior_total * 100.0) if prior_total else 0.0
        shift = share_now - share_prior

        names = set(cur["tickers"]) | set(prior["tickers"])
        deltas = {t: cur["tickers"].get(t, 0.0) - prior["tickers"].get(t, 0.0)
                  for t in names}
        gains = sum(d for d in deltas.values() if d > 0)
        drops = -sum(d for d in deltas.values() if d < 0)
        n_up = sum(1 for d in deltas.values() if d > 0)
        n_dn = sum(1 for d in deltas.values() if d < 0)

        rising = shift >= 0
        # The driver is the name carrying the move, measured against the GROSS
        # move in that direction — never against the net, which can be near zero
        # and would print a meaningless 400%.
        if rising:
            driver_t = max(deltas, key=lambda t: deltas[t]) if deltas else None
            driver_d = deltas.get(driver_t, 0.0) if driver_t else 0.0
            base, moved = gains, n_up
            if driver_d <= 0:
                driver_t, driver_d = None, 0.0
        else:
            driver_t = min(deltas, key=lambda t: deltas[t]) if deltas else None
            driver_d = deltas.get(driver_t, 0.0) if driver_t else 0.0
            base, moved = drops, n_dn
            if driver_d >= 0:
                driver_t, driver_d = None, 0.0

        # ⭐ Concentration by DOLLARS, not by count. "191 of 313 names" treats a
        # $20M name and a $20B name alike, so it cannot tell a broad bid from
        # five large tickets. The top five's share of the gross move can.
        in_dir = sorted((d for d in deltas.values()
                         if (d > 0 if rising else d < 0)), key=abs, reverse=True)
        top5 = sum(abs(d) for d in in_dir[:5])

        rows.append({
            "key": key,
            "notional": round(cur["notional"], 2),
            "priorNotional": round(prior["notional"], 2),
            "prints": cur["prints"],
            "change": _pct_change(cur["notional"], prior["notional"]),
            "shareNow": share_now,
            "sharePrior": share_prior,
            "shareShift": shift,
            "rising": rising,
            "percentile": percentiles.get(key),
            "driver": ({"t": driver_t, "delta": round(driver_d, 2),
                        "pctOfMove": (abs(driver_d) / base * 100.0) if base else None}
                       if driver_t else None),
            "paceMultiple": (multiples or {}).get(key),
            "topNPctOfMove": (top5 / base * 100.0) if base else None,
            "breadth": {"moved": moved, "total": len(names)},
        })
    return rows


def get_sector_rotation(days: int = 21, *, extra_fund_tickers=frozenset(),
                        lookback_days: int = 126, min_notional: float = 5e6,
                        top_n: int = 6, top_subsectors: int = 6,
                        min_shift: float = 0.5, resolve_groups=None) -> dict:
    """Sector + subsector ROTATION over the last ``days`` sessions against the
    preceding equal window, with a pace percentile drawn from ``lookback_days``.

    Returns ``{days, dates, priorDates, equityNotional, priorEquityNotional,
    funds, unclassified, baselineSessions, rotatingIn, rotatingOut,
    subsectorsIn, subsectorsOut, bySize}``. Never raises on empty data.
    """
    if days <= 0 or days > 365:
        days = 21
    extra = frozenset(t.strip().upper() for t in extra_fund_tickers if t and t.strip())

    conn = get_conn()
    try:
        window = _resolve_dates(conn, days * 2)
        if not window:
            return {"days": days, "dates": [], "priorDates": [],
                    "equityNotional": 0.0, "priorEquityNotional": 0.0,
                    "funds": _empty_bucket(), "unclassified": _empty_bucket(),
                    "baselineSessions": 0, "rotatingIn": [], "rotatingOut": [],
                    "subsectorsIn": [], "subsectorsOut": [], "bySize": []}
        cur_dates, prior_dates = window[:days], window[days:]

        def pull(dates):
            if not dates:
                return []
            ph = ",".join("?" for _ in dates)
            return conn.execute(
                f"""
                SELECT sector, industry, ticker, security_type,
                       SUM(notional) AS n, COUNT(*) AS c
                FROM darkpool_trades
                WHERE date IN ({ph}) AND notional IS NOT NULL AND notional > 0
                GROUP BY sector, industry, ticker, security_type
                """, tuple(dates)).fetchall()

        cur_rows, prior_rows = pull(cur_dates), pull(prior_dates)
        window_tickers = {(r["ticker"] or "").strip().upper()
                          for r in list(cur_rows) + list(prior_rows)}
        groups: dict = {}

        # Baseline: one row per (sector, session).
        #
        # ⭐ This now groups by TICKER as well, because the sector it needs is no
        # longer in the row — it is resolved per ticker (see _resolved_rows). The
        # SQL fund filter is kept for the legacy BBS rows that still carry a
        # security_type, but it catches nothing post-7/24, so funds are dropped
        # in Python below by the industry tell. Rows are folded into
        # (sector, industry, date) as they stream, so `daily` ends up the same
        # shape and size _build_sector_rotation already consumes and the pure
        # function is untouched; the cursor is iterated rather than fetchall()'d
        # so a 126-session window never materialises every (ticker, date) pair.
        base_dates = _resolve_dates(conn, lookback_days)
        daily = []
        if base_dates:
            ph = ",".join("?" for _ in base_dates)
            type_ph = ",".join("?" for _ in FUND_SECURITY_TYPES)
            extra_sql = ""
            params = list(base_dates) + [t.lower() for t in FUND_SECURITY_TYPES]
            if extra:
                extra_sql = f" AND upper(trim(ticker)) NOT IN ({','.join('?' for _ in extra)})"
                params += sorted(extra)
            base_tickers = {
                (r[0] or "").strip().upper() for r in conn.execute(
                    f"SELECT DISTINCT ticker FROM darkpool_trades WHERE date IN ({ph})",
                    tuple(base_dates))
            }
            groups = _group_map(resolve_groups, base_tickers | window_tickers)
            folded: dict = {}
            cur = conn.execute(
                f"""
                SELECT ticker, sector, industry, date, SUM(notional) AS n
                FROM darkpool_trades
                WHERE date IN ({ph}) AND notional IS NOT NULL AND notional > 0
                  AND lower(trim(coalesce(security_type,''))) NOT IN ({type_ph})
                  {extra_sql}
                GROUP BY ticker, sector, industry, date
                """, tuple(params))
            for r in cur:
                n = float(r["n"] or 0.0)
                if n <= 0:
                    continue
                tk = (r["ticker"] or "").strip().upper()
                sec = (r["sector"] or "").strip()
                ind = (r["industry"] or "").strip()
                if sec.lower() in _EMPTY_SECTORS:
                    g = groups.get(tk) or {}
                    sec = (g.get("sector") or "").strip() or sec
                    if ind.lower() in _EMPTY_SECTORS:
                        ind = (g.get("industry") or "").strip() or ind
                if _is_fund("", tk, extra, ind):
                    continue
                key = (sec, ind, r["date"])
                folded[key] = folded.get(key, 0.0) + n
            daily = [{"sector": s, "industry": i, "date": d, "n": v}
                     for (s, i, d), v in folded.items()]
        else:
            groups = _group_map(resolve_groups, window_tickers)
    finally:
        conn.close()

    cur_rows = _resolved_rows(cur_rows, groups)
    prior_rows = _resolved_rows(prior_rows, groups)

    return _build_sector_rotation(cur_rows, prior_rows, daily, cur_dates, prior_dates,
                                  base_dates, days, extra, min_notional, top_n,
                                  top_subsectors, min_shift)


def _build_sector_rotation(cur_rows, prior_rows, daily_rows, cur_dates, prior_dates,
                           base_dates, days, extra, min_notional, top_n,
                           top_subsectors, min_shift=0.5) -> dict:
    """Pure rollup for get_sector_rotation. Split out so the rotation rules are
    testable without a database."""
    from collections import defaultdict

    def blank():
        return {"notional": 0.0, "prints": 0, "tickers": {}}

    def classify(rows):
        sec = defaultdict(blank)
        sub = defaultdict(blank)
        funds, uncl = blank(), blank()
        total = 0.0
        for row in rows:
            n = float(row["n"] or 0.0)
            if n <= 0:
                continue
            c = int(row["c"] or 0)
            tk = (row["ticker"] or "").strip().upper()
            ind_raw = (row["industry"] or "").strip()
            # Industry first — see the note in _build_sector_flows.bucket_of.
            if _is_fund(row["security_type"], tk, extra, ind_raw):
                funds["notional"] += n; funds["prints"] += c
                funds["tickers"][tk] = funds["tickers"].get(tk, 0.0) + n
                continue
            s = (row["sector"] or "").strip()
            if s.lower() in _EMPTY_SECTORS:
                uncl["notional"] += n; uncl["prints"] += c
                uncl["tickers"][tk] = uncl["tickers"].get(tk, 0.0) + n
                continue
            ind = (row["industry"] or "").strip()
            ind = ind if ind.lower() not in _EMPTY_SECTORS else "Unclassified"
            total += n
            tick_ind[(s, tk)] = ind
            for bucket, key in ((sec, s), (sub, (s, ind))):
                b = bucket[key]
                b["notional"] += n; b["prints"] += c
                b["tickers"][tk] = b["tickers"].get(tk, 0.0) + n
        return sec, sub, funds, uncl, total

    # (sector, ticker) -> that ticker's OWN industry, so a sector row can
    # name the subsector its driver actually sits in. See the note below.
    tick_ind: dict = {}
    cur_sec, cur_sub, funds, uncl, cur_total = classify(cur_rows)
    pri_sec, pri_sub, p_funds, p_uncl, pri_total = classify(prior_rows)

    # Percentiles from the per-session series.
    sec_series = defaultdict(lambda: defaultdict(float))
    sub_series = defaultdict(lambda: defaultdict(float))
    for row in daily_rows:
        n = float(row["n"] or 0.0)
        if n <= 0:
            continue
        s = (row["sector"] or "").strip()
        if s.lower() in _EMPTY_SECTORS:
            continue
        ind = (row["industry"] or "").strip()
        ind = ind if ind.lower() not in _EMPTY_SECTORS else "Unclassified"
        d = row["date"]
        sec_series[s][d] += n
        sub_series[(s, ind)][d] += n

    ordered = list(reversed(base_dates or []))     # oldest → newest
    n_base = 0

    def percentiles_for(series_map, cur_map):
        """Percentile AND multiple off the same trailing population, so the two
        can never disagree about what 'usual' means for a sector."""
        nonlocal n_base
        out, mult = {}, {}
        for key, by_date in series_map.items():
            series = [by_date.get(d, 0.0) for d in ordered]
            pop = _rolling_means(series, days)
            n_base = max(n_base, len(pop))
            cur = cur_map.get(key)
            if not cur:
                continue
            cur_mean = cur["notional"] / days
            out[key] = _percentile_of(cur_mean, pop)
            mult[key] = _pace_multiple(cur_mean, pop)
        return out, mult

    sec_pct, sec_mult = percentiles_for(sec_series, cur_sec)
    sub_pct, sub_mult = percentiles_for(sub_series, cur_sub)

    sec_rows = _rotation_rows(cur_sec, pri_sec, cur_total, pri_total, sec_pct,
                              min_notional, sec_mult)
    sub_rows = _rotation_rows(cur_sub, pri_sub, cur_total, pri_total, sub_pct,
                              min_notional, sub_mult)

    # Name the subsector and ticker driving each sector so the row reads as
    # a chain: Technology <- Semiconductors <- MU.
    #
    # (2026-12-13) IT DID NOT. This block picked the biggest-MOVING
    # subsector while `driver` held the biggest-moving ticker in the WHOLE
    # sector, computed independently in _rotation_rows: two true facts with
    # a separator between them, which reads as containment. On the card that
    # posted, Healthcare showed "Drug Manufacturers - General + UNH" (UNH is
    # Healthcare Plans; Drug Manufacturers HAD moved more, $16.2B against
    # $6.5B, and its own top name was LLY at $5.1B against UNH's $5.2B) and
    # Consumer Cyclical showed "Internet Retail + HD" (HD is Home
    # Improvement Retail). 3 of 5 rows were right only by coincidence.
    #
    # The fix names the industry the DRIVER ITSELF sits in rather than
    # changing which ticker is shown: the column is called BIGGEST NAME, so
    # the biggest name is the fact worth keeping, and the card already ranks
    # subsectors in their own section two blocks down, so "biggest
    # subsector" was redundant there as well as wrong here.
    for r in sec_rows:
        tk = (r.get("driver") or {}).get("t")
        ind = tick_ind.get((r["key"], tk)) if tk else None
        r["driverIndustry"] = ind if ind and ind != "Unclassified" else None
        r["sector"] = r.pop("key")
    for r in sub_rows:
        sector, industry = r.pop("key")
        r["sector"], r["industry"] = sector, industry

    def split(rows, n):
        # A tenth of a percentage point is not a rotation. Without a floor the
        # card fills with Utilities at -0.30pp, which is indistinguishable from
        # noise and crowds out the moves worth reading.
        ins = sorted([r for r in rows if r["shareShift"] >= min_shift],
                     key=lambda r: r["shareShift"], reverse=True)[:n]
        outs = sorted([r for r in rows if r["shareShift"] <= -min_shift],
                      key=lambda r: r["shareShift"])[:n]
        return ins, outs

    rot_in, rot_out = split(sec_rows, top_n)
    sub_in, sub_out = split(sub_rows, top_subsectors)

    by_size = sorted(
        ({"sector": r["sector"], "notional": r["notional"], "share": r["shareNow"]}
         for r in sec_rows), key=lambda x: x["notional"], reverse=True)

    def finish(b, prior_n):
        return {"notional": round(b["notional"], 2), "prints": b["prints"],
                "tickers": len(b["tickers"]), "priorNotional": round(prior_n, 2),
                "change": _pct_change(b["notional"], prior_n), "topTickers": []}

    return {
        "days": days,
        "dates": cur_dates,
        "priorDates": prior_dates,
        "equityNotional": round(cur_total, 2),
        "priorEquityNotional": round(pri_total, 2),
        "funds": finish(funds, p_funds["notional"]),
        "unclassified": finish(uncl, p_uncl["notional"]),
        "baselineSessions": len(base_dates or []),
        "baselineSamples": n_base,
        "rotatingIn": rot_in,
        "rotatingOut": rot_out,
        "subsectorsIn": sub_in,
        "subsectorsOut": sub_out,
        "bySize": by_size[:6],
    }


# Auto-init tables on import (idempotent, fast — just CREATE IF NOT EXISTS).
# The CSV seed is intentionally NOT triggered here — main.py runs it in a
# background thread on startup to mirror the flow DB pattern.
init_db()
