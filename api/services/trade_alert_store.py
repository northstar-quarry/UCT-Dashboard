"""The log behind the Discord trade alerts: who is in what, from where, and how it went.

One row per trade a trader posted with /entry, one row per exit or trim. Its own small
SQLite file on the web volume, keyed by Discord user id: there is no link between a
Discord person and an app account.

HOW A TRADE IS MEASURED, so nobody has to infer it from the code:

* `sign` is the direction of the position actually held: +1 when a rising price makes
  money, -1 when a falling one does. A short of $ANT "via" the inverse fund $ANTD is a
  LONG position in ANTD, so its sign is +1 even though the idea is a short.
* An exit's `fraction` is a share of the ORIGINAL position, the way traders say it: a
  third, a third, a third is flat. Fractions are kept exact ("1/3"), so three thirds
  close the trade instead of leaving 0.0000001 of it open.
* The overall result weighs each exit by its fraction.
* An option (`contract` is its OCC symbol) is measured on the option's own price: `entry` and the
  exit prices are premiums, and `sign` is +1 because every option here was bought. `side` is still
  the idea: "long" for a call, "short" for a put. `under_entry` and `under` are where the stock was,
  for the chart, and `stop` is a price of the stock.
"""
from __future__ import annotations

import os
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass
from fractions import Fraction

_DB_PATH = "/data/trade_alerts.db"

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None

_SCHEMA = """
CREATE TABLE IF NOT EXISTS trade_alerts (
    id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL, user_name TEXT NOT NULL, avatar_url TEXT NOT NULL,
    ticker TEXT NOT NULL, instrument TEXT NOT NULL, side TEXT NOT NULL, sign INTEGER NOT NULL,
    entry REAL NOT NULL, stop REAL, size TEXT NOT NULL, note TEXT NOT NULL,
    opened_at REAL NOT NULL, closed_at REAL,
    message_id TEXT, app_id TEXT, reply_token TEXT
);
CREATE INDEX IF NOT EXISTS trade_alerts_open ON trade_alerts (guild_id, user_id, closed_at);
CREATE TABLE IF NOT EXISTS trade_alert_exits (
    id TEXT PRIMARY KEY, trade_id TEXT NOT NULL REFERENCES trade_alerts(id), price REAL NOT NULL,
    fraction TEXT NOT NULL, note TEXT NOT NULL, at REAL NOT NULL,
    message_id TEXT, app_id TEXT, reply_token TEXT
);
CREATE INDEX IF NOT EXISTS trade_alert_exits_trade ON trade_alert_exits (trade_id, at);
"""

#: Columns newer than the first release: added to a log that was created without them.
_ADDED = (("trade_alerts", "contract", "TEXT NOT NULL DEFAULT ''"), ("trade_alerts", "under_entry", "REAL"),
          ("trade_alerts", "setup", "TEXT NOT NULL DEFAULT ''"), ("trade_alert_exits", "under", "REAL"))


class TradeError(ValueError):
    """The request cannot be carried out; the text is written for the trader."""


@dataclass(frozen=True)
class Fill:
    id: str
    trade_id: str
    price: float
    fraction: Fraction
    note: str
    at: float
    message_id: str | None = None
    app_id: str | None = None
    reply_token: str | None = None
    under: float | None = None      # an option's stock at that moment


@dataclass(frozen=True)
class Trade:
    id: str
    guild_id: str
    channel_id: str
    user_id: str
    user_name: str
    avatar_url: str
    ticker: str
    instrument: str
    side: str                       # the idea: "long" | "short"
    sign: int                       # the position: +1 | -1 (see the module docstring)
    entry: float
    stop: float | None
    size: str
    note: str
    opened_at: float
    closed_at: float | None = None
    message_id: str | None = None
    app_id: str | None = None
    reply_token: str | None = None
    contract: str = ""              # the option's OCC symbol; "" for shares
    under_entry: float | None = None
    setup: str = ""                 # "Launchpad": the trader's label
    fills: tuple = ()

    @property
    def remaining(self) -> Fraction:
        return Fraction(1) - sum((f.fraction for f in self.fills), Fraction(0))

    def pct(self, price: float) -> float:
        """The result at `price`, in percent of the entry price."""
        return self.sign * (price / self.entry - 1) * 100

    def r_multiple(self, price: float) -> float | None:
        """The result in units of the risk taken; None without a stop, and for an option, whose
        stop is a price of the stock."""
        if self.stop is None or self.contract:
            return None
        return self.sign * (price - self.entry) / abs(self.entry - self.stop)

    def realized_pct(self) -> float | None:
        """Every exit so far, weighed by its share of the position; None before the first."""
        done = sum((f.fraction for f in self.fills), Fraction(0))
        if not done:
            return None
        return sum(float(f.fraction) * self.pct(f.price) for f in self.fills) / float(done)


def _db_path() -> str:
    return os.environ.get("TRADE_ALERTS_DB_PATH") or _DB_PATH


def _connect() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        path = _db_path()
        folder = os.path.dirname(path)
        if folder:
            os.makedirs(folder, exist_ok=True)
        c = sqlite3.connect(path, check_same_thread=False, isolation_level=None, timeout=2.0)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript(_SCHEMA)
        for table, column, kind in _ADDED:
            if column not in {r["name"] for r in c.execute(f"PRAGMA table_info({table})")}:
                c.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
        _conn = c
    return _conn


def reset_for_tests() -> None:
    global _conn
    with _lock:
        if _conn is not None:
            _conn.close()
        _conn = None


class _tx:
    """One write transaction, holding the module lock. BEGIN IMMEDIATE takes the write lock
    before the read a decision rests on, so two exits of one trade cannot both see it open."""

    def __enter__(self) -> sqlite3.Connection:
        _lock.acquire()
        try:
            c = _connect()
            c.execute("BEGIN IMMEDIATE")
            return c
        except BaseException:
            _lock.release()
            raise

    def __exit__(self, kind, exc, tb):
        try:
            _conn.execute("ROLLBACK" if kind else "COMMIT")
        finally:
            _lock.release()
        return False


def _known(row: sqlite3.Row, kind) -> dict:
    """The columns this version knows, so a log a newer version has added to can still be read."""
    return {k: row[k] for k in row.keys() if k in kind.__dataclass_fields__}


def _load(c: sqlite3.Connection, rows) -> list[Trade]:
    out = []
    for r in rows:
        fills = tuple(
            Fill(**{**_known(f, Fill), "fraction": Fraction(f["fraction"])})
            for f in c.execute("SELECT * FROM trade_alert_exits WHERE trade_id = ? ORDER BY at, rowid", (r["id"],)))
        out.append(Trade(**_known(r, Trade), fills=fills))
    return out


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def add(trade: Trade) -> Trade:
    row = {k: getattr(trade, k) for k in Trade.__dataclass_fields__ if k != "fills"}
    with _tx() as c:
        c.execute(f"INSERT INTO trade_alerts ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})", tuple(row.values()))
    return trade


def get(trade_id: str) -> Trade | None:
    with _lock:
        c = _connect()
        found = _load(c, c.execute("SELECT * FROM trade_alerts WHERE id = ?", (trade_id,)).fetchall())
    return found[0] if found else None


def open_trades(guild_id: str, user_id: str | None = None) -> list[Trade]:
    """Trades still on, newest first: one trader's, or everyone's in the server."""
    sql, args = "SELECT * FROM trade_alerts WHERE guild_id = ? AND closed_at IS NULL", [guild_id]
    if user_id is not None:
        sql, args = sql + " AND user_id = ?", args + [user_id]
    with _lock:
        c = _connect()
        return _load(c, c.execute(sql + " ORDER BY opened_at DESC, rowid DESC", args).fetchall())


def exit_trade(trade_id: str, user_id: str, *, price: float, fraction: Fraction | None, note: str = "",
               at: float | None = None, under: float | None = None) -> tuple[Trade, Fill]:
    """Record an exit. `fraction` is a share of the original position; None, or more than is
    left, takes everything that is left. Returns the trade as it now stands, and the exit."""
    at = time.time() if at is None else at
    with _tx() as c:
        found = _load(c, c.execute("SELECT * FROM trade_alerts WHERE id = ?", (trade_id,)).fetchall())
        if not found:
            raise TradeError("That trade is no longer in the log.")
        trade = found[0]
        if trade.user_id != user_id:
            raise TradeError(f"Only {trade.user_name} can close this trade.")
        if trade.closed_at is not None:
            raise TradeError(f"Your ${trade.ticker} trade is already closed.")
        left = trade.remaining
        take = left if fraction is None or fraction >= left else fraction
        fill = Fill(new_id(), trade_id, price, take, note, at, under=under)
        c.execute("INSERT INTO trade_alert_exits (id, trade_id, price, fraction, note, at, under) "
                  "VALUES (?, ?, ?, ?, ?, ?, ?)", (fill.id, trade_id, price, str(take), note, at, under))
        if take == left:
            c.execute("UPDATE trade_alerts SET closed_at = ? WHERE id = ?", (at, trade_id))
        return _load(c, c.execute("SELECT * FROM trade_alerts WHERE id = ?", (trade_id,)).fetchall())[0], fill


def edit_entry(trade_id: str, user_id: str, *, setup: str, size: str, stop: float | None, note: str) -> Trade:
    """Change what a trader says ABOUT a trade. Its prices are not here on purpose: an alert people
    acted on is taken down with Undo, never quietly rewritten."""
    with _tx() as c:
        c.execute("UPDATE trade_alerts SET setup = ?, size = ?, stop = ?, note = ? "
                  "WHERE id = ? AND user_id = ? AND closed_at IS NULL", (setup, size, stop, note, trade_id, user_id))
        if not c.execute("SELECT changes()").fetchone()[0]:
            raise TradeError("That trade is closed, or it is not yours.")
        return _load(c, c.execute("SELECT * FROM trade_alerts WHERE id = ?", (trade_id,)).fetchall())[0]


def setups_used(user_id: str) -> list[str]:
    """The setups one trader has labelled trades with, the latest first."""
    with _lock:
        rows = _connect().execute("SELECT setup FROM trade_alerts WHERE user_id = ? AND setup != '' "
                                  "GROUP BY setup ORDER BY MAX(opened_at) DESC LIMIT 25", (user_id,)).fetchall()
    return [r["setup"] for r in rows]


def undo_entry(trade_id: str, user_id: str) -> Trade:
    """Remove a trade posted by mistake. Returns it as it was, for taking its message down."""
    with _tx() as c:
        found = _load(c, c.execute("SELECT * FROM trade_alerts WHERE id = ?", (trade_id,)).fetchall())
        if not found or found[0].user_id != user_id:
            raise TradeError("That alert is already gone.")
        if found[0].fills:
            raise TradeError("This trade has exits on it. Undo those first.")
        c.execute("DELETE FROM trade_alerts WHERE id = ?", (trade_id,))
        return found[0]


def undo_exit(fill_id: str, user_id: str) -> tuple[Trade, Fill]:
    """Remove an exit posted by mistake and put its share of the position back on."""
    with _tx() as c:
        row = c.execute("SELECT trade_id FROM trade_alert_exits WHERE id = ?", (fill_id,)).fetchone()
        trades = _load(c, c.execute("SELECT * FROM trade_alerts WHERE id = ?", (row["trade_id"],)).fetchall()) if row else []
        if not trades or trades[0].user_id != user_id:
            raise TradeError("That alert is already gone.")
        fill = next(f for f in trades[0].fills if f.id == fill_id)
        c.execute("DELETE FROM trade_alert_exits WHERE id = ?", (fill_id,))
        c.execute("UPDATE trade_alerts SET closed_at = NULL WHERE id = ?", (trades[0].id,))
        return _load(c, c.execute("SELECT * FROM trade_alerts WHERE id = ?", (trades[0].id,)).fetchall())[0], fill


def set_message(kind: str, row_id: str, *, message_id: str | None, app_id: str, reply_token: str) -> None:
    """Remember which Discord message a trade or an exit is, so it can be taken down or have
    its buttons removed. The reply token is Discord's own 15-minute pass to that message."""
    table = {"entry": "trade_alerts", "exit": "trade_alert_exits"}[kind]
    with _tx() as c:
        c.execute(f"UPDATE {table} SET message_id = ?, app_id = ?, reply_token = ? WHERE id = ?",
                  (message_id, app_id, reply_token, row_id))


def set_under(kind: str, row_id: str, price: float) -> None:
    """Where the stock was for an option's entry or exit, when it was not known in time for the words."""
    table, column = {"entry": ("trade_alerts", "under_entry"), "exit": ("trade_alert_exits", "under")}[kind]
    with _tx() as c:
        c.execute(f"UPDATE {table} SET {column} = ? WHERE id = ?", (price, row_id))
