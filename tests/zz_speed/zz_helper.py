"""The broker's final record takes the place of the day's fill, and the trade stays the one the member wrote on.

The look for new fills (recent_orders) and the sync run here as they do on the site: orders in, records in, trades out. The clock is the
real one, so a day is "so many days ago", New York time. Every case here was wrong until 2026-12-30: a trade was gone or stood there twice,
or its setup, notes, screenshots and plan were."""
from __future__ import annotations

import asyncio
import json
import shutil
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from cryptography.fernet import Fernet

from api.services import auth_db
from api.services.journal_two import excursion_jobs, excursions_store, note_trade_links, timeutil, trade_attachments, trade_refs, trader_blocks
from api.services.journal_two import options as options_service
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import (activities_store, connections, hand_over, live_sentinel, mirror_check, option_marks, option_reconstruct,
                                             recent_orders, service, sync)
from api.services.journal_two.broker import snaptrade_client as snap
from api.services.journal_two.db import ensure_schema

NY = ZoneInfo("America/New_York")
TODAY = datetime.now(NY).date()


def on(days_ago: int) -> str:
    return (TODAY - timedelta(days=days_ago)).isoformat()


def at(days_ago: int, clock: str = "10:30") -> str:
    """That time in New York, as a broker writes it."""
    return datetime.fromisoformat(f"{on(days_ago)}T{clock}:00").replace(tzinfo=NY).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def day(days_ago: int) -> str:
    """The day alone, as Schwab writes it."""
    return f"{on(days_ago)}T00:00:00Z"


CALL = {"underlying_symbol": {"symbol": "NVDA"}, "strike_price": 200.0, "expiration_date": on(-40), "option_type": "CALL"}
LAST_DAY = {**CALL, "expiration_date": on(5)}
HOW = {"BUY": ("BUY", None), "SELL": ("SELL", None), "OPEN": ("BUY", "BUY_TO_OPEN"), "CLOSE": ("SELL", "SELL_TO_CLOSE")}


def order(ident, how, units, price, when, contract=CALL, stock="NVDA"):
    """What the look for new fills reads."""
    way, option = HOW[how]
    what = {"option_symbol": contract} if option else {"universal_symbol": {"raw_symbol": stock}}
    return {"brokerage_order_id": ident, "status": "EXECUTED", "action": option or way, "filled_quantity": units, "execution_price": price,
            "time_executed": when, **what}


def record(ident, how, units, price, when, contract=CALL, stock="NVDA", **more):
    """What the sync reads."""
    way, option = HOW[how]
    what = {"option_symbol": contract, "option_type": option} if option else {}
    return {"id": ident, "type": way, "units": units, "price": price, "fee": 0, "currency": "USD", "symbol": {"symbol": stock}, "trade_date": when,
            **what, **more}


class _Say:
    def __init__(self, body):
        self.body = body


class _Group:
    def __init__(self, **m):
        self.__dict__.update(m)


class _NoThrottle:
    async def acquire(self, n=1):
        return None


class Broker:
    """One member's account at a broker, and the journal behind it."""

    def __init__(self, user="u1", snap_id="S1"):
        self.user, self.snap_id, self.history = user, snap_id, []
        connections.save_broker_user(user, f"snap-{user}", "secret")
        self.link()

    def link(self):
        self.ba = connections.map_snaptrade_account(self.user, {"id": self.snap_id, "name": "Schwab", "number": "1", "institution_name": "Schwab"})
        self.account = self.ba["j2AccountId"]

    def looks(self, *orders):
        """The look for new fills, every five minutes."""
        return recent_orders._apply_orders(self.user, self.ba, list(orders))

    def syncs(self, *more, full=False):
        """The sync of the night: what the broker has booked in the last days. `full`: all of it, as in the first hours of a new link."""
        self.history += more

        def activities(**kw):
            since = kw["start_date"].isoformat() if kw.get("start_date") else ""
            rows = [a for a in self.history if a["trade_date"] >= since][kw.get("offset", 0):]
            return _Say({"data": rows, "pagination": {"offset": kw.get("offset", 0), "limit": 1000, "total": len(rows)}})
        snap.configure(_Group(account_information=_Group(
            get_account_activities=activities, get_user_account_positions=lambda **kw: _Say([]), get_user_account_balance=lambda **kw: _Say([]))))
        return asyncio.run(sync.sync_account(self.user, self.ba["id"], full=full))

    def disconnects(self, **kw):
        snap.configure(_Group(authentication=_Group(delete_snap_trade_user=lambda **_kw: _Say({}))))
        return asyncio.run(service.disconnect(self.user, **kw))

    def links_again(self):
        """Disconnected with the trades kept, and connected again: every trade gets another name. Returns what the broker has sent so far."""
        history, self.history = self.history, []
        self.disconnects()
        connections.save_broker_user(self.user, f"snap-{self.user}-again", "secret")
        self.link()
        return history

    def _rows(self, sql):
        conn = auth_db.get_connection()
        try:
            return [dict(r) for r in conn.execute(sql, (self.user, self.account))]
        finally:
            conn.close()

    def shares(self):
        return self._rows("SELECT * FROM j2_trades WHERE user_id = ? AND account_id = ? ORDER BY exit_date, entry_date, shares DESC")

    def options(self):
        return self._rows("SELECT s.*, l.qty, l.strike, l.entry_price, l.exit_price FROM j2_option_strategies s JOIN j2_option_legs l ON l.strategy_id = s.id "
                          "WHERE s.user_id = ? AND s.account_id = ? ORDER BY s.entry_date, s.closed_at IS NULL, s.closed_at, l.qty DESC")


@pytest.fixture(scope="module")
def empty_file(tmp_path_factory):
    """The tables, made once for all of these tests."""
    path = tmp_path_factory.mktemp("empty") / "auth.db"
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(auth_db, "_DB_PATH", str(path))
        conn = auth_db.get_connection()
        ensure_schema(conn)
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        conn.close()
    return path


@pytest.fixture
def broker(tmp_path, monkeypatch, empty_file):
    shutil.copy(empty_file, tmp_path / "auth.db")
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(trade_attachments, "_ATTACHMENT_ROOT", tmp_path / "pictures")
    monkeypatch.setenv("BROKER_ENCRYPTION_KEY", Fernet.generate_key().decode())
    monkeypatch.setenv("SNAPTRADE_CLIENT_ID", "cid")
    monkeypatch.setenv("SNAPTRADE_CONSUMER_KEY", "ck")
    monkeypatch.setattr(recent_orders, "_reference_mark", lambda *a: None)       # no question to the market's provider
    monkeypatch.setattr(mirror_check, "_spawn_alert", lambda *a: None)           # and no word to the owner
    snap.set_limiter(_NoThrottle())
    yield Broker()
    snap.reset()


def run(sql, *args):
    conn = auth_db.get_connection()
    try:
        rows = [dict(r) for r in conn.execute(sql, args)]
        conn.commit()
        return rows
    finally:
        conn.close()


