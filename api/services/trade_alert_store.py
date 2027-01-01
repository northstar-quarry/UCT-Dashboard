"""The log behind the Discord trade alerts: who is in what, from where, and how it went.

One row per trade a trader posted with /entry, one row per exit or trim. Its own small
SQLite file on the web volume, keyed by Discord user id: there is no link between a
Discord person and an app account.

HOW A TRADE IS MEASURED, so nobody has to infer it from the code:

* `sign` is the direction of the position actually held: +1 when a rising price makes
  money, -1 when a falling one does. A short of $ANT "via" the inverse fund $ANTD is a
  LONG position in ANTD, so its sign is +1 even though the idea is a short.
* An exit's `fraction` is a share of everything bought by then, the way traders say it: a
  third, a third, a third is flat. Fractions are kept exact ("1/3"), so three thirds
  close the trade instead of leaving 0.0000001 of it open.
* Adding to a trade keeps it one trade. What is held is measured from its average price; an exit
  is measured from the average at that moment, so a later add never changes a result already
  posted. A size is a share of the account, so 2% added to 5% is 2/5 of the money, and fewer or
  more shares depending on the price. When either size is not a plain percentage the buys count as
  the same number of shares, and the card says so.
* The overall result weighs each exit by what those shares cost.
* `stop` is where the stop is now and moves with the trader. `first_stop` is the risk they took, and
  is what the R multiple is measured in: raising a stop must not turn a 2R trade into a 9R one.
* An option (`contract` is its OCC symbol) is measured on the option's own price: `entry` and the
  exit prices are premiums, and `sign` is +1 because every option here was bought. `side` is still
  the idea: "long" for a call, "short" for a put. `under_entry` and `under` are where the stock was,
  for the chart. Its `stop` is a price of the stock, or, with `stop_on` = ON_OPTION, of the option itself: only
  that one can be held against what was paid, so only that one gives an R multiple.
* An update is what a trader says about a trade that is on. It changes no result. A stop posted with it moves the
  trade's stop, and `was` keeps what the stop was, so taking the update down puts that back.
"""
from __future__ import annotations

import functools
import json
import os
import re
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass, replace
from fractions import Fraction

# the override beside its default: a local backend redirects every such path it can read (`tools/audit_sandbox_env.py`)
_DB_PATH = os.environ.get("TRADE_ALERTS_DB_PATH", "/data/trade_alerts.db")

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
CREATE TABLE IF NOT EXISTS trade_alert_adds (
    id TEXT PRIMARY KEY, trade_id TEXT NOT NULL REFERENCES trade_alerts(id), price REAL NOT NULL,
    size TEXT NOT NULL, note TEXT NOT NULL, at REAL NOT NULL, under REAL,
    message_id TEXT, app_id TEXT, reply_token TEXT
);
CREATE INDEX IF NOT EXISTS trade_alert_adds_trade ON trade_alert_adds (trade_id, at);
CREATE TABLE IF NOT EXISTS trade_alert_updates (
    id TEXT PRIMARY KEY, trade_id TEXT NOT NULL REFERENCES trade_alerts(id), price REAL NOT NULL,
    note TEXT NOT NULL, stop REAL, stop_on TEXT NOT NULL, was TEXT NOT NULL, at REAL NOT NULL, under REAL,
    message_id TEXT, app_id TEXT, reply_token TEXT
);
CREATE INDEX IF NOT EXISTS trade_alert_updates_trade ON trade_alert_updates (trade_id, at);
CREATE TABLE IF NOT EXISTS trade_alert_notes (
    kind TEXT NOT NULL, user_id TEXT NOT NULL, day TEXT NOT NULL, at REAL NOT NULL, PRIMARY KEY (kind, user_id, day)
);
"""

#: Columns newer than the first release: added to a log that was created without them.
_ADDED = (("trade_alerts", "contract", "TEXT NOT NULL DEFAULT ''"), ("trade_alerts", "under_entry", "REAL"),
          ("trade_alerts", "setup", "TEXT NOT NULL DEFAULT ''"), ("trade_alert_exits", "under", "REAL"),
          ("trade_alerts", "member", "INTEGER NOT NULL DEFAULT 0"),
          ("trade_alerts", "chart", "TEXT NOT NULL DEFAULT ''"), ("trade_alerts", "chart_at", "REAL"),
          *(("trade_alerts", c, "TEXT NOT NULL DEFAULT ''") for c in ("stop_on", "first_stop_on")),
          *((t, "market", "REAL") for t in ("trade_alerts", "trade_alert_exits", "trade_alert_adds")),
          *(("trade_alerts", c, "REAL") for c in ("stop_at", "first_stop", "stop_clear_at", "stop_hit_at", "stop_hit_price")))

#: `stop_on` of a stop that is a price of the option, not of its stock.
ON_OPTION = "option"

#: A stop changed this soon after the entry is a correction, so it is still the risk taken.
CORRECTION_S = 15 * 60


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
    market: float | None = None     # what it traded at when this was posted (see trade_alert_record)


@dataclass(frozen=True)
class Add:
    id: str
    trade_id: str
    price: float
    size: str
    note: str
    at: float
    under: float | None = None
    market: float | None = None
    message_id: str | None = None
    app_id: str | None = None
    reply_token: str | None = None


@dataclass(frozen=True)
class Update:
    """How a trade stood when its trader posted about it."""
    id: str
    trade_id: str
    price: float
    note: str
    stop: float | None
    stop_on: str
    was: str                        # everything about the stop before this moved it, as JSON; "" when it did not
    at: float
    under: float | None = None
    message_id: str | None = None
    app_id: str | None = None
    reply_token: str | None = None

    @property
    def moved(self) -> bool:
        return bool(self.was)


@dataclass(frozen=True)
class Position:
    """A trade's buys and exits played through in order. Shares are counted in first buys."""
    bought: Fraction
    left: Fraction
    average: float                  # what each share now held cost
    exits: tuple                    # (what the shares sold cost, the result in percent) per exit


def plain_size(size: str) -> Fraction | None:
    """A size that is a plain percentage of the account; None for "half", "<0.1%" or nothing."""
    return (Fraction(size[:-1]) or None) if re.fullmatch(r"\d*\.?\d+%", size) else None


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
    stop_at: float | None = None    # when the stop was put where it is
    first_stop: float | None = None
    stop_clear_at: float | None = None      # the day's range was seen clear of the stop after stop_at
    stop_hit_at: float | None = None        # the trader has been told
    stop_hit_price: float | None = None
    member: int = 0                 # 1: posted by a member, not by a UCT trader
    chart: str = ""                 # the timeframe its pictures are drawn in ("D")
    chart_at: float | None = None   # when the trader chose that; None when it was only their usual one
    market: float | None = None     # what it traded at when the entry was posted
    stop_on: str = ""               # ON_OPTION, or "" for a stop on what `instrument` trades at
    first_stop_on: str = ""
    fills: tuple = ()
    adds: tuple = ()

    @functools.cached_property
    def position(self) -> Position:
        first = average = Fraction(repr(self.entry))
        bought = left = Fraction(1)
        exits = []
        for e in sorted((*self.adds, *self.fills), key=lambda e: e.at):
            if isinstance(e, Add):
                price = Fraction(repr(e.price))
                a, b = plain_size(self.size), plain_size(e.size)
                shares = b / a * first / price if a and b else Fraction(1)
                average = (average * left + price * shares) / (left + shares)
                bought, left = bought + shares, left + shares
            else:
                sold = min(e.fraction * bought, left)
                exits.append((float(sold * average), self.sign * (e.price / float(average) - 1) * 100))
                left -= sold
        return Position(bought, left, float(average), tuple(exits))

    @property
    def average(self) -> float:
        return self.position.average

    @property
    def remaining(self) -> Fraction:
        """The share of everything bought that is still on."""
        return self.position.left / self.position.bought

    def pct(self, price: float) -> float:
        """The result at `price` on what is held, in percent of its average price."""
        return self.sign * (price / self.average - 1) * 100

    @property
    def risk(self) -> float | None:
        """The risk first taken, per share; None without a stop that was a risk, and for an option whose
        stop is a price of the stock."""
        stop, on = (self.stop, self.stop_on) if self.first_stop is None else (self.first_stop, self.first_stop_on)
        risk = 0 if stop is None or self.contract and on != ON_OPTION else (self.entry - stop) * self.sign
        return risk if risk > 0 else None

    def r_multiple(self, price: float) -> float | None:
        """The result in units of the risk first taken."""
        return self.sign * (price - self.average) / self.risk if self.risk else None

    def realized_pct(self) -> float | None:
        """Every exit so far, weighed by what those shares cost; None before the first."""
        cost = sum(c for c, _ in self.position.exits)
        return sum(c * p for c, p in self.position.exits) / cost if cost else None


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
            if column in {r["name"] for r in c.execute(f"PRAGMA table_info({table})")}:
                continue
            try:
                c.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
            except sqlite3.OperationalError as e:       # web and its jobs process both open the log
                if "duplicate column" not in str(e):
                    raise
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
        adds = tuple(Add(**_known(a, Add)) for a in c.execute(
            "SELECT * FROM trade_alert_adds WHERE trade_id = ? ORDER BY at, rowid", (r["id"],)))
        out.append(Trade(**_known(r, Trade), fills=fills, adds=adds))
    return out


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def _one(c: sqlite3.Connection, trade_id: str) -> Trade | None:
    return next(iter(_load(c, c.execute("SELECT * FROM trade_alerts WHERE id = ?", (trade_id,)).fetchall())), None)


def _open_and_mine(c: sqlite3.Connection, trade_id: str, user_id: str) -> Trade:
    trade = _one(c, trade_id)
    if trade is None or trade.user_id != user_id or trade.closed_at is not None:
        raise TradeError("That trade is closed, or it is not yours.")
    return trade


def add(trade: Trade) -> Trade:
    if trade.stop is not None:
        trade = replace(trade, stop_at=trade.opened_at, first_stop=trade.stop, first_stop_on=trade.stop_on)
    row = {k: getattr(trade, k) for k in Trade.__dataclass_fields__ if k not in ("fills", "adds")}
    with _tx() as c:
        c.execute(f"INSERT INTO trade_alerts ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})", tuple(row.values()))
    return trade


def get(trade_id: str) -> Trade | None:
    with _lock:
        c = _connect()
        return _one(c, trade_id)


def open_trades(guild_id: str, user_id: str | None = None) -> list[Trade]:
    """Trades still on, newest first: one trader's, or everyone's in the server."""
    sql, args = "SELECT * FROM trade_alerts WHERE guild_id = ? AND closed_at IS NULL", [guild_id]
    if user_id is not None:
        sql, args = sql + " AND user_id = ?", args + [user_id]
    with _lock:
        c = _connect()
        return _load(c, c.execute(sql + " ORDER BY opened_at DESC, rowid DESC", args).fetchall())


def trades_of(guild_id: str, user_id: str, most: int = 1000) -> list[Trade]:
    """One person's trades, open and closed, the latest first."""
    with _lock:
        c = _connect()
        return _load(c, c.execute("SELECT * FROM trade_alerts WHERE guild_id = ? AND user_id = ? "
                                  "ORDER BY opened_at DESC, rowid DESC LIMIT ?", (guild_id, user_id, most)).fetchall())


def member_posts(guild_id: str, user_id: str, since: float) -> int:
    """How many entries and adds a member has posted since then, the closed ones included."""
    with _lock:
        return _connect().execute(
            "SELECT (SELECT COUNT(*) FROM trade_alerts WHERE guild_id = :g AND user_id = :u AND member AND opened_at >= :s)"
            " + (SELECT COUNT(*) FROM trade_alert_adds a JOIN trade_alerts t ON t.id = a.trade_id"
            " WHERE t.guild_id = :g AND t.user_id = :u AND t.member AND a.at >= :s)",
            {"g": guild_id, "u": user_id, "s": since}).fetchone()[0]


def exit_trade(trade_id: str, user_id: str, *, price: float, fraction: Fraction | None, note: str = "",
               at: float | None = None, under: float | None = None) -> tuple[Trade, Fill]:
    """Record an exit. `fraction` is a share of everything bought so far; None, or more than is
    left, takes everything that is left. Returns the trade as it now stands, and the exit."""
    at = time.time() if at is None else at
    with _tx() as c:
        trade = _one(c, trade_id)
        if not trade:
            raise TradeError("That trade is no longer in the log.")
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
        return _one(c, trade_id), fill


def add_to(trade_id: str, user_id: str, *, price: float, size: str = "", note: str = "", at: float | None = None,
           under: float | None = None, stop: float | None = None, stop_on: str = "", setup: str = "") -> tuple[Trade, Add]:
    """Buy more of a trade that is still on. A stop given with it moves the trade's stop."""
    at = time.time() if at is None else at
    with _tx() as c:
        trade = _open_and_mine(c, trade_id, user_id)
        new = Add(new_id(), trade_id, price, size, note, at, under)
        c.execute("INSERT INTO trade_alert_adds (id, trade_id, price, size, note, at, under) VALUES (?, ?, ?, ?, ?, ?, ?)",
                  (new.id, trade_id, price, size, note, at, under))
        if stop is not None:
            _put_stop(c, trade, stop, stop_on, at)
        if setup and not trade.setup:
            c.execute("UPDATE trade_alerts SET setup = ? WHERE id = ?", (setup, trade_id))
        return _one(c, trade_id), new


def _in_time(trade: Trade, posted_at: float, now: float | None) -> None:
    """A member takes back a slip, not a loss: after this long what they posted stays in their record."""
    if trade.member and (time.time() if now is None else now) - posted_at > CORRECTION_S:
        raise TradeError(f"This has been up for more than {CORRECTION_S // 60} minutes, so it stays in your record. "
                         "`/exit` closes a trade you still have on.")


def undo_add(add_id: str, user_id: str, now: float | None = None) -> tuple[Trade, Add]:
    with _tx() as c:
        row = c.execute("SELECT trade_id FROM trade_alert_adds WHERE id = ?", (add_id,)).fetchone()
        trade = _one(c, row["trade_id"]) if row else None
        if not trade or trade.user_id != user_id:
            raise TradeError("That alert is already gone.")
        gone = next(a for a in trade.adds if a.id == add_id)
        if any(f.at >= gone.at for f in trade.fills):
            raise TradeError("This trade has exits after that add. Undo those first.")
        _in_time(trade, gone.at, now)
        c.execute("DELETE FROM trade_alert_adds WHERE id = ?", (add_id,))
        return _one(c, trade.id), gone


def _put_stop(c: sqlite3.Connection, trade: Trade, stop: float | None, on: str, at: float) -> None:
    """Move a trade's stop, and watch it afresh. The risk first taken stays what it was, unless there
    was none yet or this corrects an entry just posted."""
    on = on if stop is not None else ""
    if (stop, on) == (trade.stop, trade.stop_on):
        return
    first = (trade.stop, trade.stop_on) if trade.first_stop is None else (trade.first_stop, trade.first_stop_on)
    if stop is not None and (first[0] is None or at - trade.opened_at < CORRECTION_S):
        if trade.contract and not on or (trade.entry - stop) * trade.sign > 0:
            first = stop, on
    c.execute("UPDATE trade_alerts SET stop = ?, stop_on = ?, stop_at = ?, first_stop = ?, first_stop_on = ?, "
              "stop_clear_at = NULL, stop_hit_at = NULL, stop_hit_price = NULL WHERE id = ?",
              (stop, on, at if stop is not None else None, *first, trade.id))


def move_stop(trade_id: str, user_id: str, stop: float | None, at: float | None = None, on: str = "") -> Trade:
    with _tx() as c:
        _put_stop(c, _open_and_mine(c, trade_id, user_id), stop, on, time.time() if at is None else at)
        return _one(c, trade_id)


#: Everything the log keeps about a trade's stop.
_STOP = ("stop", "stop_on", "stop_at", "first_stop", "first_stop_on", "stop_clear_at", "stop_hit_at", "stop_hit_price")


def post_update(trade_id: str, user_id: str, *, price: float, note: str = "", stop: tuple[float, str] | None = None,
                at: float | None = None, under: float | None = None) -> tuple[Trade, Update]:
    """Say how a trade that is on is doing. `stop` is (a price, what it is a price of) to move the stop there."""
    at = time.time() if at is None else at
    with _tx() as c:
        trade = _open_and_mine(c, trade_id, user_id)
        was = ""
        if stop is not None and stop != (trade.stop, trade.stop_on):
            was = json.dumps([getattr(trade, k) for k in _STOP])
            _put_stop(c, trade, *stop, at)
            trade = _one(c, trade_id)
        new = Update(new_id(), trade_id, price, note, trade.stop, trade.stop_on, was, at, under)
        c.execute("INSERT INTO trade_alert_updates (id, trade_id, price, note, stop, stop_on, was, at, under) "
                  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", (new.id, trade_id, price, note, new.stop, new.stop_on, was, at, under))
        return trade, new


def undo_update(update_id: str, user_id: str) -> tuple[Trade, Update]:
    """Take an update back, and the stop it set, unless the stop has moved again since."""
    with _tx() as c:
        row = c.execute("SELECT * FROM trade_alert_updates WHERE id = ?", (update_id,)).fetchone()
        trade = _one(c, row["trade_id"]) if row else None
        if not trade or trade.user_id != user_id:
            raise TradeError("That alert is already gone.")
        gone = Update(**_known(row, Update))
        if gone.moved and trade.closed_at is None and trade.stop_at == gone.at:
            c.execute(f"UPDATE trade_alerts SET {', '.join(f'{k} = ?' for k in _STOP)} WHERE id = ?",
                      (*json.loads(gone.was), trade.id))
        c.execute("DELETE FROM trade_alert_updates WHERE id = ?", (update_id,))
        return _one(c, trade.id), gone


def updates_of(trade_id: str) -> list[Update]:
    with _lock:
        rows = _connect().execute("SELECT * FROM trade_alert_updates WHERE trade_id = ? ORDER BY at, rowid", (trade_id,)).fetchall()
    return [Update(**_known(r, Update)) for r in rows]


def updates_posted(guild_id: str, user_id: str, since: float) -> int:
    with _lock:
        return _connect().execute("SELECT COUNT(*) FROM trade_alert_updates u JOIN trade_alerts t ON t.id = u.trade_id "
                                  "WHERE t.guild_id = ? AND t.user_id = ? AND u.at >= ?", (guild_id, user_id, since)).fetchone()[0]


def edit_entry(trade_id: str, user_id: str, at: float | None = None, **changes) -> Trade:
    """Change what a trader says ABOUT a trade: any of setup, size, stop (with `stop_on`) and note. Only what is given is
    written, so two quick picks cannot undo each other. Its prices are not here on purpose: an alert
    people acted on is taken down with Undo, never quietly rewritten."""
    if extra := set(changes) - {"setup", "size", "stop", "stop_on", "note"}:
        raise TypeError(f"an alert's {', '.join(sorted(extra))} cannot be edited")
    with _tx() as c:
        trade = _open_and_mine(c, trade_id, user_id)
        on = changes.pop("stop_on", "")
        if "stop" in changes:
            _put_stop(c, trade, changes.pop("stop"), on, time.time() if at is None else at)
        for column, value in changes.items():
            c.execute(f"UPDATE trade_alerts SET {column} = ? WHERE id = ?", (value, trade_id))
        return _one(c, trade_id)


def choose_chart(trade_id: str, user_id: str, tf: str, at: float) -> None:
    """The trader picked a timeframe for this trade, open or closed. Their next one starts with it."""
    with _tx() as c:
        c.execute("UPDATE trade_alerts SET chart = ?, chart_at = ? WHERE id = ? AND user_id = ?", (tf, at, trade_id, user_id))


def last_chart(user_id: str) -> str:
    """The timeframe a trader chose last, in any server; "" before the first time."""
    with _lock:
        row = _connect().execute("SELECT chart FROM trade_alerts WHERE user_id = ? AND chart_at IS NOT NULL "
                                 "ORDER BY chart_at DESC LIMIT 1", (user_id,)).fetchone()
    return row[0] if row else ""


def as_of(kind: str, row_id: str, user_id: str) -> tuple[Trade, Fill | Add | Update] | None:
    """An exit, an add or an update of this trader's, with its trade as it stood right after; None once it was undone."""
    with _lock:
        c = _connect()
        found = c.execute(f"SELECT * FROM {_TABLE[kind]} WHERE id = ?", (row_id,)).fetchone()
        trade = _one(c, found["trade_id"]) if found else None
    if not trade or trade.user_id != user_id:
        return None
    if kind == "update":
        row = Update(**_known(found, Update))
        trade = replace(trade, stop=row.stop, stop_on=row.stop_on)
    else:
        row = next(r for r in (trade.fills if kind == "exit" else trade.adds) if r.id == row_id)
    return replace(trade, fills=tuple(f for f in trade.fills if f.at <= row.at),
                   adds=tuple(a for a in trade.adds if a.at <= row.at)), row


def _used(column: str, guild_id: str, user_id: str, most: int) -> list[str]:
    with _lock:
        rows = _connect().execute(f"SELECT {column} FROM trade_alerts WHERE guild_id = ? AND user_id = ? AND {column} != '' "
                                  f"GROUP BY {column} ORDER BY MAX(opened_at) DESC LIMIT ?",
                                  (guild_id, user_id, most)).fetchall()
    return [r[0] for r in rows]


def sizes_used(guild_id: str, user_id: str) -> list[str]:
    """The sizes one trader has posted in this server, the latest first. Tests on another one stay there."""
    return _used("size", guild_id, user_id, 10)


def setups_used(guild_id: str, user_id: str) -> list[str]:
    """The setups one trader has labelled trades with, the latest first."""
    return _used("setup", guild_id, user_id, 25)


def undo_entry(trade_id: str, user_id: str, now: float | None = None) -> Trade:
    """Remove a trade posted by mistake. Returns it as it was, for taking its message down."""
    with _tx() as c:
        trade = _one(c, trade_id)
        if not trade or trade.user_id != user_id:
            raise TradeError("That alert is already gone.")
        if trade.fills or trade.adds:
            raise TradeError(f"This trade has {'exits' if trade.fills else 'adds'} on it. Undo those first.")
        _in_time(trade, trade.opened_at, now)
        c.execute("DELETE FROM trade_alert_updates WHERE trade_id = ?", (trade_id,))
        c.execute("DELETE FROM trade_alerts WHERE id = ?", (trade_id,))
        return trade


def undo_exit(fill_id: str, user_id: str, now: float | None = None) -> tuple[Trade, Fill]:
    """Remove an exit posted by mistake and put its share of the position back on."""
    with _tx() as c:
        row = c.execute("SELECT trade_id FROM trade_alert_exits WHERE id = ?", (fill_id,)).fetchone()
        trade = _one(c, row["trade_id"]) if row else None
        if not trade or trade.user_id != user_id:
            raise TradeError("That alert is already gone.")
        fill = next(f for f in trade.fills if f.id == fill_id)
        _in_time(trade, fill.at, now)
        c.execute("DELETE FROM trade_alert_exits WHERE id = ?", (fill_id,))
        c.execute("UPDATE trade_alerts SET closed_at = NULL WHERE id = ?", (trade.id,))
        return _one(c, trade.id), fill


_TABLE = {"entry": "trade_alerts", "exit": "trade_alert_exits", "add": "trade_alert_adds",
          "update": "trade_alert_updates"}


def set_market(kind: str, row_id: str, price: float) -> None:
    """What it traded at when this was posted, for the record."""
    with _tx() as c:
        c.execute(f"UPDATE {_TABLE[kind]} SET market = ? WHERE id = ?", (price, row_id))


def set_message(kind: str, row_id: str, *, message_id: str | None, app_id: str, reply_token: str) -> None:
    """Remember which Discord message a trade or an exit is, so it can be taken down or have
    its buttons removed. The reply token is Discord's own 15-minute pass to that message."""
    with _tx() as c:
        c.execute(f"UPDATE {_TABLE[kind]} SET message_id = ?, app_id = ?, reply_token = ? WHERE id = ?",
                  (message_id, app_id, reply_token, row_id))


def set_under(kind: str, row_id: str, price: float) -> None:
    """Where the stock was for an option's entry or exit, when it was not known in time for the words."""
    table, column = {"entry": ("trade_alerts", "under_entry"), "exit": ("trade_alert_exits", "under"),
                     "add": ("trade_alert_adds", "under"), "update": ("trade_alert_updates", "under")}[kind]
    with _tx() as c:
        c.execute(f"UPDATE {table} SET {column} = ? WHERE id = ?", (price, row_id))


# ── what the watcher keeps (trade_alert_watch) ───────────────────────────────

def _every_open(where: str = "") -> list[Trade]:
    with _lock:
        c = _connect()
        return _load(c, c.execute("SELECT * FROM trade_alerts WHERE closed_at IS NULL" + where
                                  + " ORDER BY opened_at DESC, rowid DESC").fetchall())


def watched() -> list[Trade]:
    """Open trades, in every server, whose stop has not been reached yet."""
    return _every_open(" AND stop IS NOT NULL AND stop_hit_at IS NULL")


def open_everywhere() -> list[Trade]:
    return _every_open()


def mark_stop_clear(trade: Trade, at: float) -> None:
    with _tx() as c:
        c.execute("UPDATE trade_alerts SET stop_clear_at = ? WHERE id = ? AND stop = ?", (at, trade.id, trade.stop))


def claim_stop_hit(trade: Trade, price: float, at: float) -> bool:
    """True for the one caller that is to tell the trader: once per stop, and not if it has moved or
    the trade has closed since `trade` was read."""
    with _tx() as c:
        c.execute("UPDATE trade_alerts SET stop_hit_at = ?, stop_hit_price = ? "
                  "WHERE id = ? AND stop = ? AND stop_hit_at IS NULL AND closed_at IS NULL", (at, price, trade.id, trade.stop))
        return bool(c.execute("SELECT changes()").fetchone()[0])


def release_stop_hit(trade: Trade, at: float) -> None:
    """Take a claim back: the message did not get through."""
    with _tx() as c:
        c.execute("UPDATE trade_alerts SET stop_hit_at = NULL, stop_hit_price = NULL WHERE id = ? AND stop_hit_at = ?",
                  (trade.id, at))


def claim_note(kind: str, user_id: str, day: str, at: float) -> bool:
    """True the first time a trader is due this note on this day."""
    with _tx() as c:
        c.execute("INSERT OR IGNORE INTO trade_alert_notes VALUES (?, ?, ?, ?)", (kind, user_id, day, at))
        return bool(c.execute("SELECT changes()").fetchone()[0])


def release_note(kind: str, user_id: str, day: str) -> None:
    with _tx() as c:
        c.execute("DELETE FROM trade_alert_notes WHERE kind = ? AND user_id = ? AND day = ?", (kind, user_id, day))
