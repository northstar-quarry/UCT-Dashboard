"""close_position (write Trade + update Position) — the critical write path."""

import json
import os
import sqlite3
import tempfile
import uuid
from datetime import datetime, timezone

import pytest


@pytest.fixture
def db_conn(monkeypatch):
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    monkeypatch.setenv("AUTH_DB_PATH", tmp.name)

    import importlib
    from api.services import auth_db
    importlib.reload(auth_db)

    auth_db.init_db()
    conn = sqlite3.connect(tmp.name)
    conn.row_factory = sqlite3.Row
    yield conn
    conn.close()
    os.unlink(tmp.name)


def _seed_yss(conn, user_id, *, raise_to_be=False, breakeven_stop=None):
    """Seed the §14.7 YSS Long position. Optionally raised-to-breakeven."""
    pid = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat()
    ctx = json.dumps(
        {
            "navCount": 0,
            "rallyDay": None,
            "powerTrend": None,
            "breadthValue": None,
            "breadthMetricName": "NASI RSI",
            "indexName": "NYA",
            "igRank": None,
            "rsRating": None,
        }
    )
    conn.execute(
        """
        INSERT INTO j2_positions (
            id, user_id, symbol, side, entry_date, shares, original_shares,
            entry_price, stop_price, breakeven_stop, raise_to_breakeven,
            setup, notes, context_at_entry, created_at, updated_at, closed_at
        ) VALUES (?, ?, 'YSS', 'Long', ?, 250, 250, 29.57, 27.90, ?, ?, 'VCP', NULL, ?, ?, ?, NULL)
        """,
        (
            pid,
            user_id,
            "2026-04-09T00:00:00Z",
            breakeven_stop,
            1 if raise_to_be else 0,
            ctx,
            now,
            now,
        ),
    )
    conn.commit()
    return pid


SETTINGS_BE_20 = {
    "breakevenRange": {"enabled": True, "unit": "$", "value": 20},
}


# ── §14.7 YSS partial close — full round-trip ────────────────────────────────


def test_partial_close_writes_trade_with_yss_reference_values(db_conn):
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    result = svc.close_position(
        user_id="u1",
        position_id=pid,
        payload={
            "shares": 100,
            "exitPrice": 34.50,
            "exitDate": "2026-04-10T00:00:00Z",
            "notes": "scale out",
        },
        settings=SETTINGS_BE_20,
        conn=db_conn,
    )
    trade = result["trade"]
    position = result["position"]

    # §14.7 expected values
    assert trade["pnlDollar"] == pytest.approx(493.0, abs=1e-9)
    assert trade["pnlPercent"] * 100 == pytest.approx(16.6723, abs=1e-3)
    assert trade["rMultiple"] == pytest.approx(2.9521, abs=1e-3)
    assert trade["holdDays"] == 1
    assert trade["result"] == "Win"
    assert trade["originalStop"] == 27.90

    # Position decremented but not archived
    assert position["shares"] == 150.0
    assert position["closedAt"] is None


def test_full_close_archives_position(db_conn):
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    result = svc.close_position(
        user_id="u1",
        position_id=pid,
        payload={
            "shares": 250,
            "exitPrice": 34.50,
            "exitDate": "2026-04-10T00:00:00Z",
        },
        settings=SETTINGS_BE_20,
        conn=db_conn,
    )
    assert result["position"]["shares"] == 0.0
    assert result["position"]["closedAt"] is not None


# ── CRITICAL: originalStop invariant ─────────────────────────────────────────


def test_original_stop_uses_position_stopPrice_even_with_raise_to_breakeven_on(db_conn):
    """The key §10 / §18 invariant: R-multiples use the ORIGINAL stop.
    Even if the user has raised to BE, the Trade's originalStop is the
    position's stopPrice, not breakevenStop."""
    from api.services.journal_two import trades as svc

    # YSS with stop raised to entry (breakevenStop = entry)
    pid = _seed_yss(db_conn, "u1", raise_to_be=True, breakeven_stop=29.57)

    result = svc.close_position(
        user_id="u1",
        position_id=pid,
        payload={
            "shares": 100,
            "exitPrice": 34.50,
            "exitDate": "2026-04-10T00:00:00Z",
        },
        settings=SETTINGS_BE_20,
        conn=db_conn,
    )
    # originalStop MUST still be 27.90 (the original), not 29.57 (the BE stop).
    assert result["trade"]["originalStop"] == 27.90
    # And the R-multiple uses the original risk:
    # (34.50 − 29.57) / (29.57 − 27.90) = 4.93 / 1.67 = 2.9521
    assert result["trade"]["rMultiple"] == pytest.approx(2.9521, abs=1e-3)


# ── contextAtEntry passthrough ───────────────────────────────────────────────


def test_context_at_entry_copied_from_position_not_recomputed(db_conn):
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    result = svc.close_position(
        user_id="u1",
        position_id=pid,
        payload={
            "shares": 100,
            "exitPrice": 34.50,
            "exitDate": "2026-04-10T00:00:00Z",
        },
        settings=SETTINGS_BE_20,
        conn=db_conn,
    )
    # Position's contextAtEntry is the one we seeded, verbatim
    assert result["trade"]["contextAtEntry"]["indexName"] == "NYA"
    assert result["trade"]["contextAtEntry"]["breadthMetricName"] == "NASI RSI"


# ── Validation rejections ────────────────────────────────────────────────────


def test_reject_close_larger_than_remaining(db_conn):
    from api.services.journal_two import trades as svc
    from api.services.journal_two.trades import CloseValidationError

    pid = _seed_yss(db_conn, "u1")
    with pytest.raises(CloseValidationError):
        svc.close_position(
            user_id="u1",
            position_id=pid,
            payload={
                "shares": 300,  # position has 250
                "exitPrice": 34.50,
                "exitDate": "2026-04-10T00:00:00Z",
            },
            settings=SETTINGS_BE_20,
            conn=db_conn,
        )


def test_reject_exit_before_entry(db_conn):
    from api.services.journal_two import trades as svc
    from api.services.journal_two.trades import CloseValidationError

    pid = _seed_yss(db_conn, "u1")
    with pytest.raises(CloseValidationError):
        svc.close_position(
            user_id="u1",
            position_id=pid,
            payload={
                "shares": 100,
                "exitPrice": 34.50,
                "exitDate": "2026-04-08T00:00:00Z",  # before 04-09
            },
            settings=SETTINGS_BE_20,
            conn=db_conn,
        )


def test_no_exit_on_a_day_that_has_not_come(db_conn):
    """Tomorrow passes: it may be today where the member lives. A slip of the year does not (until 2027-01-02 it did)."""
    from datetime import datetime, timedelta
    from api.services.journal_two import options, trades as svc
    from api.services.journal_two.timeutil import ET
    day = lambda n: (datetime.now(ET) + timedelta(days=n)).date().isoformat()  # noqa: E731
    pid = _seed_yss(db_conn, "u1")
    close = lambda n: svc.close_position("u1", pid, {"shares": 10, "exitPrice": 34.5, "exitDate": day(n)}, SETTINGS_BE_20, conn=db_conn)  # noqa: E731
    with pytest.raises(svc.CloseValidationError, match="in the future"):
        close(2)
    assert close(1) and close(0)
    typed = {"symbol": "YSS", "side": "Long", "shares": 10, "entryPrice": 30, "exitPrice": 34.5, "entryDate": "2026-04-09"}
    with pytest.raises(svc.ManualTradeValidationError, match="in the future"):
        svc.create_trade_manual("u1", {**typed, "exitDate": day(2)}, SETTINGS_BE_20, conn=db_conn)
    leg = {"side": "buy", "contract_type": "call", "strike": 200, "expiration": day(40), "qty": 1, "entry_price": 3}
    opened = lambda n: options.create_strategy("u1", {"underlying": "NVDA", "strategy_type": "long_call", "direction": "bullish", "entry_date": day(n), "legs": [leg]}, conn=db_conn)  # noqa: E731
    with pytest.raises(options.OptionValidationError, match="in the future"):
        opened(2)
    o = opened(-3)
    for how in ("closed", "expired"):
        with pytest.raises(options.OptionValidationError, match="in the future"):
            options.close_strategy("u1", o["id"], {"exitPrices": {"0": 5}, "exitDate": day(2), "status": how}, conn=db_conn)
    assert options.close_strategy("u1", o["id"], {"exitPrices": {"0": 5}, "exitDate": day(0)}, conn=db_conn)["status"] == "closed"


def test_reject_zero_or_negative_shares(db_conn):
    from api.services.journal_two import trades as svc
    from api.services.journal_two.trades import CloseValidationError

    pid = _seed_yss(db_conn, "u1")
    with pytest.raises(CloseValidationError):
        svc.close_position(
            user_id="u1",
            position_id=pid,
            payload={"shares": 0, "exitPrice": 34.50, "exitDate": "2026-04-10"},
            settings=SETTINGS_BE_20,
            conn=db_conn,
        )
    with pytest.raises(CloseValidationError):
        svc.close_position(
            user_id="u1",
            position_id=pid,
            payload={"shares": -10, "exitPrice": 34.50, "exitDate": "2026-04-10"},
            settings=SETTINGS_BE_20,
            conn=db_conn,
        )


def test_reject_zero_exit_price(db_conn):
    from api.services.journal_two import trades as svc
    from api.services.journal_two.trades import CloseValidationError

    pid = _seed_yss(db_conn, "u1")
    with pytest.raises(CloseValidationError):
        svc.close_position(
            user_id="u1",
            position_id=pid,
            payload={"shares": 100, "exitPrice": 0, "exitDate": "2026-04-10"},
            settings=SETTINGS_BE_20,
            conn=db_conn,
        )


def test_reject_close_of_already_closed_position(db_conn):
    from api.services.journal_two import trades as svc
    from api.services.journal_two.trades import CloseValidationError

    pid = _seed_yss(db_conn, "u1")
    svc.close_position(
        user_id="u1",
        position_id=pid,
        payload={"shares": 250, "exitPrice": 34.50, "exitDate": "2026-04-10"},
        settings=SETTINGS_BE_20,
        conn=db_conn,
    )
    with pytest.raises(CloseValidationError):
        svc.close_position(
            user_id="u1",
            position_id=pid,
            payload={"shares": 1, "exitPrice": 34.50, "exitDate": "2026-04-10"},
            settings=SETTINGS_BE_20,
            conn=db_conn,
        )


def test_reject_close_of_other_users_position(db_conn):
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    with pytest.raises(LookupError):
        svc.close_position(
            user_id="u2",  # not the owner
            position_id=pid,
            payload={"shares": 100, "exitPrice": 34.50, "exitDate": "2026-04-10"},
            settings=SETTINGS_BE_20,
            conn=db_conn,
        )


# ── Result classification uses settings at close time ────────────────────────


def test_close_with_be_range_disabled_classifies_as_win(db_conn):
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    settings = {"breakevenRange": {"enabled": False, "unit": "$", "value": 0}}
    result = svc.close_position(
        user_id="u1",
        position_id=pid,
        payload={"shares": 100, "exitPrice": 34.50, "exitDate": "2026-04-10"},
        settings=settings,
        conn=db_conn,
    )
    assert result["trade"]["result"] == "Win"


def test_close_within_be_range_classifies_as_be(db_conn):
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    # Exit 29.60 → P&L $3 on 100 shares → within $20 BE range
    settings = {"breakevenRange": {"enabled": True, "unit": "$", "value": 20}}
    result = svc.close_position(
        user_id="u1",
        position_id=pid,
        payload={"shares": 100, "exitPrice": 29.60, "exitDate": "2026-04-10"},
        settings=settings,
        conn=db_conn,
    )
    assert result["trade"]["result"] == "BE"


# ── What was written at opening goes along (2026-12-31) ──────────────────────


@pytest.mark.parametrize("opening, closing, note", [
    ("Breakout over 29", "scale out", "Breakout over 29\n\n---\nClose: scale out"),
    ("Breakout over 29", None, "Breakout over 29"),
    ("Breakout over 29", "  ", "Breakout over 29"),
    (None, " scale out ", "Close: scale out"),
    (None, None, None),
])
def test_a_trade_keeps_what_was_written_at_opening_and_at_closing(db_conn, opening, closing, note):
    """A part and the rest alike, in what is stored and in what is answered. The words of the opening used to stay on the position, and once
    that was closed nothing showed them any more."""
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    db_conn.execute("UPDATE j2_positions SET notes = ? WHERE id = ?", (opening, pid))
    db_conn.commit()
    for shares in (100, 150):
        payload = {"shares": shares, "exitPrice": 34.50, "exitDate": "2026-04-10", "notes": closing}
        assert svc.close_position("u1", pid, payload, SETTINGS_BE_20, conn=db_conn)["trade"]["notes"] == note
    assert [r["notes"] for r in db_conn.execute("SELECT notes FROM j2_trades")] == [note, note]
    assert db_conn.execute("SELECT notes FROM j2_positions WHERE id = ?", (pid,)).fetchone()["notes"] == opening


# ── Closed on the day it was opened (2026-12-31) ─────────────────────────────


@pytest.mark.parametrize("opened, closed, fits", [
    ("2026-04-09T14:31:00+00:00", "2026-04-09", True),       # at 10:31 in the morning; the form sends the day alone
    ("2026-04-09T14:31:00+00:00", "2026-04-08", False),
    ("2026-04-10T00:30:00+00:00", "2026-04-09", True),       # at 8:30 in the evening: the 9th in New York, the 10th in UTC
    ("2026-04-10T00:30:00+00:00", "2026-04-08", False),
    ("2026-04-09T00:00:00+00:00", "2026-04-09", True),       # neither has a time
    ("2026-04-09T00:00:00+00:00", "2026-04-09T13:45:00+00:00", True),
    ("2026-04-09T14:31:00+00:00", "2026-04-09T15:00:00+00:00", True),
    ("2026-04-09T14:31:00+00:00", "2026-04-09T14:00:00+00:00", False),      # two moments, the wrong way round
])
def test_a_position_can_be_closed_on_the_day_it_was_opened(db_conn, opened, closed, fits):
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    db_conn.execute("UPDATE j2_positions SET entry_date = ? WHERE id = ?", (opened, pid))
    db_conn.commit()
    payload = {"shares": 100, "exitPrice": 34.50, "exitDate": closed}
    if not fits:
        with pytest.raises(svc.CloseValidationError, match="before entryDate"):
            svc.close_position("u1", pid, payload, SETTINGS_BE_20, conn=db_conn)
        return
    assert svc.close_position("u1", pid, payload, SETTINGS_BE_20, conn=db_conn)["trade"]["holdDays"] == 0
    assert db_conn.execute("SELECT trading_day_et FROM j2_trades").fetchone()[0] == "2026-04-09"


# ── list_trades_for_user ─────────────────────────────────────────────────────


def test_list_trades_after_close(db_conn):
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    svc.close_position(
        user_id="u1",
        position_id=pid,
        payload={"shares": 100, "exitPrice": 34.50, "exitDate": "2026-04-10"},
        settings=SETTINGS_BE_20,
        conn=db_conn,
    )
    trades = svc.list_trades_for_user("u1", conn=db_conn)
    assert len(trades) == 1
    assert trades[0]["symbol"] == "YSS"
    assert trades[0]["result"] == "Win"


def test_list_trades_user_isolation(db_conn):
    from api.services.journal_two import trades as svc

    pid_a = _seed_yss(db_conn, "user-A")
    pid_b = _seed_yss(db_conn, "user-B")
    svc.close_position(
        user_id="user-A", position_id=pid_a,
        payload={"shares": 100, "exitPrice": 34.50, "exitDate": "2026-04-10"},
        settings=SETTINGS_BE_20, conn=db_conn,
    )
    svc.close_position(
        user_id="user-B", position_id=pid_b,
        payload={"shares": 50, "exitPrice": 34.50, "exitDate": "2026-04-10"},
        settings=SETTINGS_BE_20, conn=db_conn,
    )
    a_trades = svc.list_trades_for_user("user-A", conn=db_conn)
    b_trades = svc.list_trades_for_user("user-B", conn=db_conn)
    assert len(a_trades) == 1
    assert len(b_trades) == 1
    assert a_trades[0]["shares"] == 100.0
    assert b_trades[0]["shares"] == 50.0


# ═══ Phase 5: Manual Add Trade ═══════════════════════════════════════════════

SETTINGS_STD = {
    "breakevenRange": {"enabled": True, "unit": "$", "value": 20},
}


def _valid_manual_payload(**overrides):
    """YSS §14.7 partial-close shape, as a manual Add Trade."""
    payload = {
        "symbol": "yss",
        "side": "Long",
        "shares": 100,
        "entryPrice": 29.57,
        "entryDate": "2026-04-09",
        "exitPrice": 34.50,
        "exitDate": "2026-04-10",
        "originalStop": 27.90,
        "setup": "VCP",
        "notes": "manual backfill",
    }
    payload.update(overrides)
    return payload


def test_manual_add_trade_computes_yss_derived_values(db_conn):
    from api.services.journal_two import trades as svc

    t = svc.create_trade_manual("u1", _valid_manual_payload(), SETTINGS_STD, conn=db_conn)
    assert t["symbol"] == "YSS"
    assert t["pnlDollar"] == pytest.approx(493.0, abs=1e-9)
    assert t["rMultiple"] == pytest.approx(2.9521, abs=1e-3)
    assert t["holdDays"] == 1
    assert t["result"] == "Win"


def test_manual_add_trade_normalizes_class_share_dot_to_hyphen(db_conn):
    """Identity Normalization Hardening V1: manual Add Trade must canonicalize
    a dot-spelled class share the same way SnapTrade broker sync already
    does, so a manual entry and a broker-synced entry of the same security
    can never diverge in spelling."""
    from api.services.journal_two import trades as svc

    payload = _valid_manual_payload(symbol="BRK.B")
    t = svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)
    assert t["symbol"] == "BRK-B"


def test_manual_add_trade_accepts_delisted_or_unknown_symbol_unchanged(db_conn):
    """Regression guard: AddTrade must accept delisted/renamed historical
    tickers and arbitrary strings unchanged (aside from case/whitespace) --
    normalize_symbol is spelling-only, never an existence check."""
    from api.services.journal_two import trades as svc

    payload = _valid_manual_payload(symbol="notarealtickerxyz")
    t = svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)
    assert t["symbol"] == "NOTAREALTICKERXYZ"


def test_manual_add_trade_positionId_uses_manual_sentinel(db_conn):
    """A1: positionId must start with 'manual-' for trades with no parent Position."""
    from api.services.journal_two import trades as svc

    t = svc.create_trade_manual("u1", _valid_manual_payload(), SETTINGS_STD, conn=db_conn)
    assert t["positionId"].startswith("manual-")
    # Should never collide with a real UUID position id
    assert len(t["positionId"]) > len("manual-") + 30


def test_manual_add_trade_context_is_empty_dict(db_conn):
    """No verdict → manual trades store an empty context dict."""
    from api.services.journal_two import trades as svc

    t = svc.create_trade_manual("u1", _valid_manual_payload(), SETTINGS_STD, conn=db_conn)
    assert t["contextAtEntry"] == {}


def test_manual_add_trade_persists_verdict_attachment(db_conn):
    """Verdict→trade loop: payload.contextAtEntry (Compass verdict id + label)
    is persisted verbatim so the attachment survives on the resulting trade."""
    from api.services.journal_two import trades as svc

    payload = _valid_manual_payload()
    payload["contextAtEntry"] = {
        "compass_verdict_id": "v-123",
        "compass_verdict_label": "GO",
    }
    t = svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)
    assert t["contextAtEntry"] == {
        "compass_verdict_id": "v-123",
        "compass_verdict_label": "GO",
    }


def test_manual_add_trade_context_dict_guarded_against_non_dict(db_conn):
    """A malformed contextAtEntry (non-dict) falls back to an empty dict."""
    from api.services.journal_two import trades as svc

    payload = _valid_manual_payload()
    payload["contextAtEntry"] = "not-a-dict"
    t = svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)
    assert t["contextAtEntry"] == {}


def test_manual_add_trade_blank_original_stop_defaults_to_entry_price(db_conn):
    """§14.5 edge case #3: entry == originalStop → rMultiple null."""
    from api.services.journal_two import trades as svc

    payload = _valid_manual_payload()
    payload["originalStop"] = None
    t = svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)
    assert t["originalStop"] == 29.57  # defaulted to entryPrice
    assert t["rMultiple"] is None


def test_manual_add_trade_rejects_wrong_side_stop_long(db_conn):
    from api.services.journal_two import trades as svc
    from api.services.journal_two.trades import ManualTradeValidationError

    payload = _valid_manual_payload(side="Long", originalStop=35)  # above entry 29.57
    with pytest.raises(ManualTradeValidationError):
        svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)


def test_manual_add_trade_rejects_wrong_side_stop_short(db_conn):
    from api.services.journal_two import trades as svc
    from api.services.journal_two.trades import ManualTradeValidationError

    payload = _valid_manual_payload(side="Short", originalStop=25)  # below entry 29.57
    with pytest.raises(ManualTradeValidationError):
        svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)


def test_manual_add_trade_rejects_exit_before_entry(db_conn):
    from api.services.journal_two import trades as svc
    from api.services.journal_two.trades import ManualTradeValidationError

    payload = _valid_manual_payload(entryDate="2026-04-10", exitDate="2026-04-09")
    with pytest.raises(ManualTradeValidationError):
        svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)


def test_manual_add_trade_rejects_zero_shares(db_conn):
    from api.services.journal_two import trades as svc
    from api.services.journal_two.trades import ManualTradeValidationError

    payload = _valid_manual_payload(shares=0)
    with pytest.raises(ManualTradeValidationError):
        svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)


def test_manual_add_trade_short_side(db_conn):
    """Short with valid stop above entry; result classified correctly."""
    from api.services.journal_two import trades as svc

    payload = _valid_manual_payload(
        side="Short",
        entryPrice=29.57,
        exitPrice=23.61,
        originalStop=31.24,
    )
    t = svc.create_trade_manual("u1", payload, SETTINGS_STD, conn=db_conn)
    # P&L = (29.57 - 23.61) * 100 = $596
    assert t["pnlDollar"] == pytest.approx(596.0, abs=1e-9)
    assert t["result"] == "Win"
    # R = 5.96 / 1.67 = 3.5689
    assert t["rMultiple"] == pytest.approx(5.96 / 1.67, abs=1e-3)


# ═══ P5 A6: regime surfaces through _row_to_trade / _TRADE_COLS ══════════════


def test_row_to_trade_surfaces_regime_none_when_null(db_conn):
    """A fresh manual trade stamps regime from get_current_regime, which returns
    None when wire data is unavailable (the test env) — so it surfaces as None,
    not absent, through the full SELECT/_TRADE_COLS/_row_to_trade path."""
    from api.services.journal_two import trades as svc

    svc.create_trade_manual("u1", _valid_manual_payload(), SETTINGS_STD, conn=db_conn)
    trades = svc.list_trades_for_user("u1", conn=db_conn)
    assert len(trades) == 1
    assert "regime" in trades[0]
    assert trades[0]["regime"] is None


def test_row_to_trade_surfaces_regime_value_when_set(db_conn):
    """When the column holds a value it must reach the API dict verbatim."""
    from api.services.journal_two import trades as svc

    t = svc.create_trade_manual("u1", _valid_manual_payload(), SETTINGS_STD, conn=db_conn)
    db_conn.execute("UPDATE j2_trades SET regime = 'amber' WHERE id = ?", (t["id"],))
    db_conn.commit()
    trades = svc.list_trades_for_user("u1", conn=db_conn)
    assert trades[0]["regime"] == "amber"


# ═══ Phase 5: delete_trade + delete_all_trades ═══════════════════════════════


def test_delete_trade_user_isolation(db_conn):
    from api.services.journal_two import trades as svc

    t = svc.create_trade_manual("u1", _valid_manual_payload(), SETTINGS_STD, conn=db_conn)
    # Wrong user can't delete
    assert svc.delete_trade("u2", t["id"], conn=db_conn) is False
    # Right user can
    assert svc.delete_trade("u1", t["id"], conn=db_conn) is True
    # Gone now
    assert svc.delete_trade("u1", t["id"], conn=db_conn) is False


def test_a_deleted_trade_takes_what_was_kept_beside_it(db_conn):
    """Left behind, the plan of a trade typed in by mistake stayed "acted on" and off the Setups board, and its screenshots asked for
    another trade for good. A broker's trade comes back with the next sync, and finds all of it again."""
    from api.services.journal_two import trades as svc

    mine, broker, theirs = (svc.create_trade_manual(u, _valid_manual_payload(), SETTINGS_STD, conn=db_conn)["id"] for u in ("u1", "u1", "u2"))
    db_conn.execute("UPDATE j2_trades SET source = 'broker', external_id = 'bk:1', account_id = 'acc' WHERE id = ?", (broker,))
    db_conn.execute("INSERT INTO j2_broker_accounts (id, user_id, snaptrade_account_id, j2_account_id, created_at, updated_at)"
                    " VALUES ('ba', 'u1', 'S1', 'acc', 'x', 'x')")
    again = [dict(r) for r in db_conn.execute("SELECT * FROM j2_trades WHERE id = ?", (broker,))]
    refs = [("u1", f"id:{mine}"), ("u1", "ext:bk:1"), ("u2", f"id:{theirs}")]
    beside = {
        "j2_trade_attachments": "(id, filename, created_at, user_id, trade_ref) VALUES (hex(randomblob(8)), 'a.png', 'x', ?, ?)",
        "j2_trade_plan_links": "(symbol, source_kind, match_tier, plan_json, matched_at, user_id, trade_ref) VALUES ('NVDA', 'note', 'x', '{}', 'x', ?, ?)",
        "j2_trade_plan_misses": "(stamp, checked_at, user_id, trade_ref) VALUES ('x', 'x', ?, ?)",
        "j2_trade_adherence": "(updated_at, user_id, trade_ref) VALUES ('x', ?, ?)",
        "j2_trade_excursions": "(computed_at, user_id, trade_ref) VALUES ('x', ?, ?)",
        "j2_trade_former_refs": "(former_ref, user_id, trade_ref) VALUES ('ext:before', ?, ?)",
    }
    db_conn.execute("DROP TABLE j2_trade_former_refs")      # here a trade may have had one name before, as often as the test likes
    db_conn.execute("CREATE TABLE j2_trade_former_refs (user_id, former_ref, trade_ref)")
    for table, columns in beside.items():
        db_conn.executemany(f"INSERT INTO {table} {columns}", refs)
    def left(table):
        return {tuple(r) for r in db_conn.execute(f"SELECT user_id, trade_ref FROM {table}")}

    assert svc.delete_trade("u1", mine, conn=db_conn) and svc.delete_trade("u1", broker, conn=db_conn)
    for table in beside:
        assert left(table) == set(refs[1:]), table

    # Once its account is no longer connected no sync brings it back: all of it goes with it.
    db_conn.executemany(f"INSERT INTO j2_trades ({', '.join(again[0])}) VALUES ({', '.join('?' * len(again[0]))})", [tuple(r.values()) for r in again])
    db_conn.execute("UPDATE j2_broker_accounts SET status = 'disabled'")
    files = []
    assert svc.delete_all_trades("u1", conn=db_conn, remove_files=lambda *a: files.append(a)) == 1
    assert files == [("u1", "ext:bk:1", ["a.png"])]
    for table in beside:
        assert left(table) == {refs[2]}, table


def test_delete_all_trades_only_affects_requesting_user(db_conn):
    from api.services.journal_two import trades as svc

    svc.create_trade_manual("user-A", _valid_manual_payload(), SETTINGS_STD, conn=db_conn)
    svc.create_trade_manual("user-A", _valid_manual_payload(symbol="AAPL"), SETTINGS_STD, conn=db_conn)
    svc.create_trade_manual("user-B", _valid_manual_payload(symbol="MSFT"), SETTINGS_STD, conn=db_conn)

    count = svc.delete_all_trades("user-A", conn=db_conn)
    assert count == 2
    assert svc.list_trades_for_user("user-A", conn=db_conn) == []
    # user-B untouched
    b_trades = svc.list_trades_for_user("user-B", conn=db_conn)
    assert len(b_trades) == 1
    assert b_trades[0]["symbol"] == "MSFT"


def test_delete_all_trades_empty_returns_zero(db_conn):
    from api.services.journal_two import trades as svc

    assert svc.delete_all_trades("u1", conn=db_conn) == 0


# ═══ Phase E: mistake_tags + emotion_tags round-trip ═════════════════════════


def test_close_position_with_tags_survives_round_trip(db_conn):
    """Tags passed at close time should be persisted and returned by list_trades."""
    from api.services.journal_two import trades as svc

    pid = _seed_yss(db_conn, "u1")
    result = svc.close_position(
        user_id="u1",
        position_id=pid,
        payload={
            "shares": 100,
            "exitPrice": 34.50,
            "exitDate": "2026-04-10T00:00:00Z",
            "mistakeTags": ["fomo"],
            "emotionTags": ["euphoric"],
        },
        settings=SETTINGS_BE_20,
        conn=db_conn,
    )
    # Inline return shape exposes tags immediately
    trade = result["trade"]
    assert trade["mistakeTags"] == ["fomo"]
    assert trade["emotionTags"] == ["euphoric"]

    # Re-read from DB via list_trades_for_user — tags must survive the round-trip
    trades = svc.list_trades_for_user("u1", conn=db_conn)
    assert len(trades) == 1
    assert trades[0]["mistakeTags"] == ["fomo"]
    assert trades[0]["emotionTags"] == ["euphoric"]


# ── A trade without a stop has no R (placeholder_stop.py) ────────────────────


def _close(db_conn, *, side="Long", stop=27.9, exit_price=34.5, **payload):
    from api.services.journal_two import trades as svc
    pid = _seed_yss(db_conn, "u1")
    db_conn.execute("UPDATE j2_positions SET side = ?, stop_price = ? WHERE id = ?", (side, stop, pid))
    db_conn.commit()
    return svc.close_position("u1", pid, {"shares": 100, "exitPrice": exit_price, "exitDate": "2026-04-10T00:00:00Z", **payload},
                              SETTINGS_BE_20, conn=db_conn)["trade"]


@pytest.mark.parametrize("side, stop, exit_price", [("Long", 0.0, 34.5), ("Short", 0.0, 25.0), ("Long", 29.57, 34.5)])
def test_a_position_closed_without_a_stop_has_no_r(db_conn, side, stop, exit_price):
    """It was worked out against a stop of $0: a winning short came out at -0.1R, and every average counted it."""
    from api.services.journal_two import trades as svc
    assert _close(db_conn, side=side, stop=stop, exit_price=exit_price)["rMultiple"] is None
    [stored] = svc.list_trades_for_user("u1", conn=db_conn)
    assert stored["rMultiple"] is None and stored["pnlDollar"] > 0


def test_a_trade_logged_or_changed_to_a_stop_of_zero_has_no_r_either(db_conn):
    from api.services.journal_two import trades as svc
    assert svc.create_trade_manual("u1", _valid_manual_payload(originalStop=0), SETTINGS_STD, conn=db_conn)["rMultiple"] is None
    t = svc.create_trade_manual("u1", _valid_manual_payload(), SETTINGS_STD, conn=db_conn)
    assert t["rMultiple"] == pytest.approx(2.9521, abs=1e-3)
    assert svc.update_trade("u1", t["id"], {"originalStop": 0}, SETTINGS_STD, conn=db_conn)["rMultiple"] is None


def test_closing_answers_what_it_made_after_fees_too(db_conn):
    trade = _close(db_conn, fees=3.5)
    assert (trade["pnlDollar"], trade["fees"], trade["pnlDollarNet"]) == (pytest.approx(493.0), 3.5, pytest.approx(489.5))


def test_the_r_that_was_made_up_for_older_trades_is_taken_back_once(db_conn):
    from api.services.journal_two import db, excursions_store
    from api.services.journal_two import trades as svc
    ids = {}
    for name, stop, source in (("no stop", 0.0, None), ("drifted", 29.5701, "broker"), ("real", 27.9, None), ("a cent", 0.0112, None)):
        t = _close(db_conn)
        ids[name] = t["id"]
        if name == "a cent":      # less than a tenth of a cent under an entry of 1.2 cents: 7% away, a stop like any other
            db_conn.execute("UPDATE j2_trades SET entry_price = 0.012 WHERE id = ?", (t["id"],))
        db_conn.execute("UPDATE j2_trades SET original_stop = ?, r_multiple = 0.17, source = ?, external_id = ? WHERE id = ?",
                        (stop, source, f"bk:{name}" if source else None, t["id"]))
    db_conn.commit()
    ref = {"no stop": f"id:{ids['no stop']}", "drifted": "ext:bk:drifted", "real": f"id:{ids['real']}", "a cent": f"id:{ids['a cent']}"}
    for r in ref.values():
        excursions_store.upsert_excursion("u1", r, {"mfe_r": 0.2, "mae_r": -0.1, "missed_r": 0.05, "mfe_price": 35.0}, conn=db_conn)
    db.ensure_schema(db_conn)      # what every start does
    r_of = {t["id"]: t["rMultiple"] for t in svc.list_trades_for_user("u1", conn=db_conn)}
    assert {name: r_of[i] for name, i in ids.items()} == {"no stop": None, "drifted": None, "real": 0.17, "a cent": 0.17}
    seen = {name: excursions_store.get_excursion("u1", r, conn=db_conn) for name, r in ref.items()}
    assert {name: (e["mfeR"], e["maeR"], e["missedR"], e["mfePrice"]) for name, e in seen.items()} == {
        "no stop": (None, None, None, 35.0), "drifted": (None, None, None, 35.0), "real": (0.2, -0.1, 0.05, 35.0), "a cent": (0.2, -0.1, 0.05, 35.0)}
    assert db._clear_r_without_a_stop(db_conn) == 0
