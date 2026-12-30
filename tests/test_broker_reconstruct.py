"""Tests for broker trade reconstruction + idempotency.

The headline guarantee: re-running reconstruction over the same activity
history imports ZERO duplicate trades. Also covers shorts persisting and
genuinely-identical round-trips staying distinct.
"""

from __future__ import annotations

import pytest

from api.services import auth_db
from api.services.journal_two.db import ensure_schema
from api.services.journal_two import accounts as accounts_service
from api.services.journal_two.broker import reconstruct


@pytest.fixture
def env(tmp_path, monkeypatch):
    dbfile = tmp_path / "auth.db"
    monkeypatch.setattr(auth_db, "_DB_PATH", str(dbfile))
    conn = auth_db.get_connection()
    ensure_schema(conn)
    conn.close()
    acct = accounts_service.create_account(
        "u1", {"name": "Broker", "color": "blue", "startingBalance": 1000.0}
    )
    settings = accounts_service.get_account_settings("u1", acct["id"])
    return {"acct_id": acct["id"], "settings": settings}


def _act(aid, typ, ticker, units, price, date):
    return {"id": aid, "type": typ, "units": units, "price": price, "fee": 0,
            "symbol": {"symbol": ticker}, "trade_date": date, "currency": "USD"}


def _trades(user="u1"):
    conn = auth_db.get_connection()
    try:
        return conn.execute(
            "SELECT symbol, side, shares, entry_price, exit_price, source, external_id "
            "FROM j2_trades WHERE user_id=? ORDER BY entry_date", (user,)
        ).fetchall()
    finally:
        conn.close()


def test_basic_reconstruct_and_persist(env):
    acts = [
        _act("a1", "BUY", "AAPL", 10, 100, "2026-04-01"),
        _act("a2", "SELL", "AAPL", 10, 110, "2026-04-02"),
    ]
    out = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    assert out["imported"] == 1 and out["skipped"] == 0
    rows = _trades()
    assert len(rows) == 1
    assert rows[0]["source"] == "broker"
    assert rows[0]["external_id"].startswith("bk:")
    assert rows[0]["side"] == "Long"


def test_idempotent_rerun_zero_duplicates(env):
    acts = [
        _act("a1", "BUY", "AAPL", 10, 100, "2026-04-01"),
        _act("a2", "SELL", "AAPL", 10, 110, "2026-04-02"),
        _act("a3", "SELL", "TSLA", 5, 60, "2026-04-01"),   # short open
        _act("a4", "BUY", "TSLA", 5, 50, "2026-04-03"),    # cover
    ]
    first = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    assert first["imported"] == 2
    # Re-run with the SAME activities (e.g. overlapping sync window).
    second = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    assert second["imported"] == 0
    assert second["skipped"] == 2
    assert len(_trades()) == 2  # no duplication


def test_short_persisted_with_correct_side(env):
    acts = [
        _act("a1", "SELL", "TSLA", 5, 60, "2026-04-01"),
        _act("a2", "BUY", "TSLA", 5, 50, "2026-04-03"),
    ]
    reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    rows = _trades()
    assert len(rows) == 1
    assert rows[0]["side"] == "Short"
    assert rows[0]["entry_price"] == 60 and rows[0]["exit_price"] == 50


def test_identical_round_trips_stay_distinct(env):
    # Two identical day-trades on the same day → both must import (distinct
    # external ids via the deterministic ordinal), and a re-run dedups both.
    acts = [
        _act("a1", "BUY", "AAPL", 1, 100, "2026-04-01"),
        _act("a2", "SELL", "AAPL", 1, 100, "2026-04-01"),
        _act("a3", "BUY", "AAPL", 1, 100, "2026-04-01"),
        _act("a4", "SELL", "AAPL", 1, 100, "2026-04-01"),
    ]
    out = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    assert out["imported"] == 2
    ext_ids = {r["external_id"] for r in _trades()}
    assert len(ext_ids) == 2  # distinct
    # Re-run → both dedup.
    out2 = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    assert out2["imported"] == 0 and out2["skipped"] == 2


def test_open_position_returned_not_inserted(env):
    acts = [_act("a1", "BUY", "AAPL", 10, 100, "2026-04-01")]  # no sell
    out = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    assert out["imported"] == 0
    assert len(out["openPositions"]) == 1
    assert out["openPositions"][0]["symbol"] == "AAPL"
    assert _trades() == []


def test_broker_trades_have_null_regime(env):
    # Historical imports must NOT be stamped with today's regime.
    acts = [
        _act("a1", "BUY", "AAPL", 10, 100, "2026-04-01"),
        _act("a2", "SELL", "AAPL", 10, 110, "2026-04-02"),
    ]
    reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    conn = auth_db.get_connection()
    try:
        regime = conn.execute(
            "SELECT regime FROM j2_trades WHERE user_id='u1'"
        ).fetchone()["regime"]
    finally:
        conn.close()
    assert regime is None


def test_option_events_collected_not_traded(env):
    acts = [{
        "id": "o1", "type": "BUY", "option_type": "BUY_TO_OPEN", "units": 1, "price": 2.0,
        "trade_date": "2026-04-01",
        "option_symbol": {"underlying_symbol": {"symbol": "AAPL"}, "strike_price": 200,
                          "expiration_date": "2026-06-19", "option_type": "CALL"},
    }]
    out = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    assert out["imported"] == 0
    assert len(out["optionEvents"]) == 1  # handed to Phase 4
    assert _trades() == []


# ── Share adjustments end-to-end (Schwab JRNLSEC / SPLIT) ───────────────────

def test_journaled_out_shares_realize_no_trade(env):
    # Sending account: buy 2000, journal them to a sibling account.
    acts = [
        _act("j1", "BUY", "FIVN", 2000, 20.0, "2026-04-01"),
        _act("j2", "JRNLSEC", "FIVN", -2000, None, "2026-04-05"),
    ]
    out = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    assert out["imported"] == 0
    assert out["shareAdjustments"] == 1
    assert out["openPositions"] == []
    assert _trades() == []


def test_journaled_in_shares_sell_as_long(env):
    # Receiving account: 2000 shares arrive via journal (no basis on the
    # activity → resolved via the injected price fn), later sold. Pre-fix this
    # reconstructed as a phantom SHORT.
    acts = [
        _act("j3", "JRNLSEC", "FIVN", 2000, None, "2026-04-05"),
        _act("j4", "SELL", "FIVN", 2000, 22.0, "2026-04-20"),
    ]
    out = reconstruct.reconstruct_account(
        "u1", "ba1", env["acct_id"], acts, env["settings"],
        transfer_price_fn=lambda sym, d: 21.0,
    )
    assert out["imported"] == 1
    rows = _trades()
    assert rows[0]["side"] == "Long"
    assert rows[0]["entry_price"] == 21.0 and rows[0]["exit_price"] == 22.0


def test_split_end_to_end(env):
    acts = [
        _act("s1", "BUY", "CRCG", 900, 1.0, "2026-04-01"),
        _act("s2", "SPLIT", "CRCG", -810, None, "2026-04-10"),  # 1:10 reverse
        _act("s3", "SELL", "CRCG", 90, 11.0, "2026-04-20"),
    ]
    out = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], acts, env["settings"])
    assert out["imported"] == 1
    rows = _trades()
    assert rows[0]["side"] == "Long"
    assert rows[0]["shares"] == 90
    assert rows[0]["entry_price"] == 10.0  # $1 basis × 10 after reverse split
    assert out["openPositions"] == []


# ── a provisional fill becomes the official trade: the member's work follows it (workspace 1d) ──

def _row(where="1=1"):
    conn = auth_db.get_connection()
    try:
        return [dict(r) for r in conn.execute(f"SELECT * FROM j2_trades WHERE user_id='u1' AND {where} ORDER BY symbol")]
    finally:
        conn.close()


def _exec(sql, args=()):
    conn = auth_db.get_connection()
    try:
        conn.execute(sql, args); conn.commit()
    finally:
        conn.close()


def test_the_official_trade_keeps_the_id_and_the_members_work_of_the_provisional_one(env):
    prov = [_act("i1", "BUY", "AAPL", 10, 100, "2026-04-01"), _act("i2", "SELL", "AAPL", 10, 110.00, "2026-04-02"),
            _act("i3", "BUY", "MSFT", 5, 50, "2026-04-01"), _act("i4", "SELL", "MSFT", 5, 55, "2026-04-02")]
    reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], prov, env["settings"])
    aapl, msft = _row()
    _exec("UPDATE j2_trades SET setup='VCP', notes='held the 10 day', mistake_tags='[\"late\"]', "
          "original_stop=97.0, r_multiple=3.33, analytics_excluded=1, analytics_excluded_reason='manual' WHERE id=?",
          (aapl["id"],))
    # the official record: AAPL's exit price differs by a cent, MSFT's fill was voided
    real = [_act("a1", "BUY", "AAPL", 10, 100, "2026-04-01"), _act("a2", "SELL", "AAPL", 10, 110.01, "2026-04-02")]
    out = reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], real, env["settings"])
    assert out["prunedTrades"] == 2
    rows = _row()
    assert len(rows) == 1                                           # MSFT gone, no AAPL twin
    t = rows[0]
    assert t["id"] == aapl["id"] and t["created_at"] == aapl["created_at"]   # reviews and links still point here
    assert t["external_id"] != aapl["external_id"] and t["exit_price"] == 110.01   # the broker's facts are the new ones
    assert (t["setup"], t["notes"], t["mistake_tags"]) == ("VCP", "held the 10 day", '["late"]')
    assert t["original_stop"] == 97.0 and t["r_multiple"] == pytest.approx((110.01 - 100) / (100 - 97))      # R at the official price
    assert (t["analytics_excluded"], t["analytics_excluded_reason"]) == (1, "manual")
    assert msft["id"] not in {r["id"] for r in rows}


def test_a_replacement_is_used_once_and_never_one_of_another_day_size_or_already_written_on(env):
    prov = [_act("i1", "BUY", "AAPL", 10, 100, "2026-04-01"), _act("i2", "SELL", "AAPL", 10, 110, "2026-04-02"),
            _act("i3", "BUY", "AAPL", 10, 101, "2026-04-01"), _act("i4", "SELL", "AAPL", 10, 111, "2026-04-02")]
    reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], prov, env["settings"])
    first, second = sorted(_row(), key=lambda r: r["entry_price"])
    _exec("UPDATE j2_trades SET setup='A' WHERE id=?", (first["id"],))
    _exec("UPDATE j2_trades SET setup='B' WHERE id=?", (second["id"],))
    # one official trade of the same day and size, as near to both; one of another size and price: only ONE of the two is carried, the first
    # (another size at the same prices is the broker's correction: tests/test_broker_hand_over.py)
    real = [_act("a1", "BUY", "AAPL", 10, 100.5, "2026-04-01"), _act("a2", "SELL", "AAPL", 10, 110.5, "2026-04-02"),
            _act("a3", "BUY", "AAPL", 7, 102, "2026-04-01"), _act("a4", "SELL", "AAPL", 7, 112, "2026-04-02")]
    reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], real, env["settings"])
    rows = _row()
    assert sorted(r["shares"] for r in rows) == [7, 10]
    ten = [r for r in rows if r["shares"] == 10][0]
    seven = [r for r in rows if r["shares"] == 7][0]
    assert (ten["id"], ten["setup"]) == (first["id"], "A")
    assert seven["id"] not in (first["id"], second["id"]) and not seven["setup"]
    # a placeholder stop (the entry price) never travels: the new row keeps its own
    assert ten["original_stop"] == ten["entry_price"] == 100.5


def test_a_brokers_fees_follow_its_record_and_nothing_else_of_a_known_trade_does(env):
    """The fills caught on the day name no fees. A broker that sends the day alone gives the same trade the next morning, which kept "no
    fees" for good."""
    def bring(fee):
        acts = [_act("i1", "BUY", "AAPL", 10, 100, "2026-04-01"), _act("i2", "SELL", "AAPL", 10, 110, "2026-04-02")]
        return reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], [{**a, "fee": fee} for a in acts], env["settings"])
    assert (bring(0)["imported"], bring(0)["imported"]) == (1, 0)
    was, = _row()
    _exec("UPDATE j2_trades SET analytics_excluded = 0, setup = 'Flag', notes = 'mine'")
    out = bring(1.0)
    now, = _row()
    assert (out["imported"], out["skipped"], out["prunedTrades"]) == (0, 1, 0)
    assert (now["id"], now["fees"], now["setup"], now["notes"], now["analytics_excluded"]) == (was["id"], 2.0, "Flag", "mine", 0)
    bring(0)                                       # a record that names none takes none away
    assert _row()[0]["fees"] == 2.0


def test_a_trade_of_another_day_or_one_the_member_already_wrote_on_is_never_the_replacement(env):
    keep = [_act("k1", "BUY", "AAPL", 10, 100, "2026-04-01"), _act("k2", "SELL", "AAPL", 10, 110, "2026-04-02")]
    gone = [_act("i3", "BUY", "AAPL", 10, 101, "2026-04-01"), _act("i4", "SELL", "AAPL", 10, 111, "2026-04-02")]
    reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], keep + gone, env["settings"])
    kept, old = sorted(_row(), key=lambda r: r["entry_price"])
    _exec("UPDATE j2_trades SET setup='KEEP' WHERE id=?", (kept["id"],))
    _exec("UPDATE j2_trades SET setup='OLD' WHERE id=?", (old["id"],))
    # `gone` was voided; a new AAPL trade of the same size closes four days later
    later = [_act("a5", "BUY", "AAPL", 10, 101, "2026-04-03"), _act("a6", "SELL", "AAPL", 10, 111, "2026-04-06")]
    reconstruct.reconstruct_account("u1", "ba1", env["acct_id"], keep + later, env["settings"])
    rows = {r["exit_date"][:10]: r for r in _row()}
    assert len(rows) == 2 and old["id"] not in {r["id"] for r in rows.values()}
    assert (rows["2026-04-02"]["id"], rows["2026-04-02"]["setup"]) == (kept["id"], "KEEP")
    assert not rows["2026-04-06"]["setup"]


# ── the same for an option trade (2026-12-30: until then it was deleted and made anew, and its setup was gone) ──

def _opt(aid, how, units, price, date, strike=200):
    return {"id": aid, "type": how.split("_")[0], "option_type": how, "units": units, "price": price, "fee": 0, "trade_date": date, "currency": "USD",
            "symbol": {"symbol": "NVDA"},
            "option_symbol": {"underlying_symbol": {"symbol": "NVDA"}, "strike_price": strike, "expiration_date": "2026-06-19", "option_type": "CALL"}}


def _options():
    conn = auth_db.get_connection()
    try:
        return [dict(r) for r in conn.execute(
            "SELECT s.*, l.qty, l.entry_price, l.exit_price FROM j2_option_strategies s LEFT JOIN j2_option_legs l ON l.strategy_id = s.id "
            "WHERE s.user_id = 'u1' ORDER BY l.entry_price, s.id")]
    finally:
        conn.close()


def _run(env, acts, broker_account="ba1"):
    return reconstruct.reconstruct_account("u1", broker_account, env["acct_id"], acts, env["settings"])


BOUGHT = _opt("o1", "BUY_TO_OPEN", 2, 3.0, "2026-04-01T14:00:00Z")


@pytest.mark.parametrize("sold,broker_account", [
    (_opt("o2", "SELL_TO_CLOSE", 2, 5.005, "2026-04-10T19:31:04Z"), "ba1"),            # its own clock
    (_opt("o2", "SELL_TO_CLOSE", 2, 5.01, "2026-04-10T00:00:00Z"), "ba1"),              # the day alone, the price to the cent
    (_opt("o2", "SELL_TO_CLOSE", 2, 5.005, "2026-04-10T19:31:04.512000Z"), "ba2"),      # the broker was linked again
])
def test_the_official_option_trade_keeps_the_id_and_the_members_work(env, sold, broker_account):
    _run(env, [BOUGHT, _opt("i2", "SELL_TO_CLOSE", 2, 5.005, "2026-04-10T19:31:04.512000Z")])
    was, = _options()
    _exec("UPDATE j2_option_strategies SET setup='Breakout', notes='sold into strength', linked_playbook_id='pb1' WHERE id=?", (was["id"],))
    out = _run(env, [BOUGHT, sold], broker_account)
    assert out["prunedOptions"] == 1
    now, = _options()                                                                    # one trade, with its leg
    assert (now["id"], now["created_at"]) == (was["id"], was["created_at"])               # notes, reviews and links still find it
    assert (now["setup"], now["notes"], now["linked_playbook_id"]) == ("Breakout", "sold into strength", "pb1")
    assert now["external_id"] != was["external_id"] and now["closed_at"] == sold["trade_date"] and now["exit_price"] == sold["price"]
    assert _run(env, [BOUGHT, sold], broker_account)["prunedOptions"] == 0 and _options() == [now]      # and the next sync leaves it alone


def test_two_option_trades_of_one_contract_and_day_each_keep_their_own_setup(env):
    def day(ids, cent, stamp):
        return [_opt(ids + "1", "BUY_TO_OPEN", 1, 3.0, "2026-04-10T14:00:00Z"), _opt(ids + "2", "SELL_TO_CLOSE", 1, 4.0 + cent, stamp or "2026-04-10T15:00:00Z"),
                _opt(ids + "3", "BUY_TO_OPEN", 1, 3.5, "2026-04-10T16:00:00Z"), _opt(ids + "4", "SELL_TO_CLOSE", 1, 5.0 + cent, stamp or "2026-04-10T17:00:00Z")]
    _run(env, day("i", 0.004, None))
    first, second = _options()
    _exec("UPDATE j2_option_strategies SET setup='Early' WHERE id=?", (first["id"],))
    _exec("UPDATE j2_option_strategies SET setup='Late' WHERE id=?", (second["id"],))
    _run(env, day("a", 0.0, None))
    assert [(r["id"], r["setup"], r["exit_price"]) for r in _options()] == [(first["id"], "Early", 4.0), (second["id"], "Late", 5.0)]


def test_of_two_alike_the_price_says_which_is_which_before_the_time_does(env):
    def day(early, late, cent=0.0):          # the buy and the sale of each, by the hour
        return [_opt(f"e{cent}1", "BUY_TO_OPEN", 1, 3.0, f"2026-04-10T{early}:00:00Z"), _opt(f"e{cent}2", "SELL_TO_CLOSE", 1, 4.0 + cent, f"2026-04-10T{early + 1}:00:00Z"),
                _opt(f"l{cent}1", "BUY_TO_OPEN", 1, 3.5, f"2026-04-10T{late}:00:00Z"), _opt(f"l{cent}2", "SELL_TO_CLOSE", 1, 5.0 + cent, f"2026-04-10T{late + 1}:00:00Z")]
    _run(env, day(14, 16, 0.004))
    cheap, dear = _options()
    _exec("UPDATE j2_option_strategies SET setup='Cheap' WHERE id=?", (cheap["id"],))
    _exec("UPDATE j2_option_strategies SET setup='Dear' WHERE id=?", (dear["id"],))
    _run(env, day(16, 14))                   # the broker's record books them the other way round
    assert [(r["id"], r["setup"], r["exit_price"]) for r in _options()] == [(cheap["id"], "Cheap", 4.0), (dear["id"], "Dear", 5.0)]


@pytest.mark.parametrize("voided", (0, 1))
def test_one_official_trade_is_the_heir_of_one(env, voided):
    trips = [[_opt("i1", "BUY_TO_OPEN", 1, 3.0, "2026-04-10T14:00:00Z"), _opt("i2", "SELL_TO_CLOSE", 1, 4.004, "2026-04-10T15:00:00Z")],
             [_opt("i3", "BUY_TO_OPEN", 1, 3.5, "2026-04-10T16:00:00Z"), _opt("i4", "SELL_TO_CLOSE", 1, 5.004, "2026-04-10T17:00:00Z")]]
    _run(env, trips[0] + trips[1])
    was = _options()
    for trade, setup in zip(was, ("First", "Second")):
        _exec("UPDATE j2_option_strategies SET setup=? WHERE id=?", (setup, trade["id"]))
    bought, sold = trips[1 - voided]
    _run(env, [bought, {**sold, "id": "a2", "price": round(sold["price"], 2)}])
    now, = _options()
    assert (now["id"], now["setup"]) == (was[1 - voided]["id"], ("First", "Second")[1 - voided])


@pytest.mark.parametrize("other", ({"strike_price": 210}, {"expiration_date": "2026-07-17"}, {"option_type": "PUT"}, {"units": 1, "price": 3.4}))
def test_a_trade_of_another_contract_or_order_is_never_the_heir(env, other):
    """(The same purchase with another number is the broker's correction of it: tests/test_broker_hand_over.py.)"""
    def trip(ids, units=2, price=3.0, **contract):
        acts = [_opt(ids + "1", "BUY_TO_OPEN", units, price, "2026-04-10T14:00:00Z"), _opt(ids + "2", "SELL_TO_CLOSE", units, 4.0, "2026-04-10T15:00:00Z")]
        return [{**a, "option_symbol": {**a["option_symbol"], **contract}} for a in acts]
    _run(env, trip("i"))
    was, = _options()
    _exec("UPDATE j2_option_strategies SET setup='Mine' WHERE id=?", (was["id"],))
    _run(env, trip("a", **other))
    now, = _options()
    assert now["id"] != was["id"] and now["setup"] is None


def test_a_voided_option_fill_hands_its_setup_to_nobody(env):
    kept = [_opt("k1", "BUY_TO_OPEN", 1, 3.0, "2026-04-10T14:00:00Z"), _opt("k2", "SELL_TO_CLOSE", 1, 4.0, "2026-04-10T15:00:00Z")]
    gone = [_opt("g1", "BUY_TO_OPEN", 1, 3.5, "2026-04-10T16:00:00Z"), _opt("g2", "SELL_TO_CLOSE", 1, 5.0, "2026-04-10T17:00:00Z")]
    _run(env, kept + gone)
    stays, voided = _options()
    _exec("UPDATE j2_option_strategies SET setup='Late' WHERE id=?", (voided["id"],))
    # the second round trip was voided; the first, of the same contract, number and day, was there before and is not its heir. Another day is not either
    later = [_opt("n1", "BUY_TO_OPEN", 1, 3.5, "2026-04-13T16:00:00Z"), _opt("n2", "SELL_TO_CLOSE", 1, 5.0, "2026-04-13T17:00:00Z")]
    _run(env, kept + later)
    rows = _options()
    assert len(rows) == 2 and voided["id"] not in {r["id"] for r in rows}
    assert rows[0]["id"] == stays["id"] and [r["setup"] for r in rows] == [None, None]


def test_an_open_option_trade_stays_itself_when_the_broker_closes_it(env):
    _run(env, [BOUGHT])
    held, = _options()
    _exec("UPDATE j2_option_strategies SET notes='why I am in' WHERE id=?", (held["id"],))
    _run(env, [BOUGHT, _opt("o2", "SELL_TO_CLOSE", 2, 5.0, "2026-04-10T19:31:04Z")])
    now, = _options()
    assert (held["status"], now["status"]) == ("open", "closed")
    assert (now["id"], now["notes"], now["pnl_dollar"]) == (held["id"], "why I am in", 400.0)
