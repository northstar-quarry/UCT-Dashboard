"""A stop the member has raised is where the stop IS (2026-12-31).

"I've moved my stop" puts the new one beside the first one (`raise_to_breakeven`, `breakeven_stop`), because the R of the trade is reckoned
from the first. Only the page knew. The alert "at or through its stop" went on watching the first one, so the price went through a stop at
breakeven without a word; the heat, the cards, Compass and the voice reckoned with a risk that was long gone. And a broker's position
raised to exactly its entry looked like one that never had a stop: the broker's placeholder is the entry price, too."""
from __future__ import annotations

import contextlib
import json
import pathlib
import sys
import types

import pytest

from api.services import placeholder_stop, portfolio_heat, voice_position_sizing, voice_write_tools
from api.services.alert_taxonomy import position_risk, position_risk_compare, position_risk_projection
from api.services.awareness import engine, rules
from api.services.journal_two import accounts, coach_data_assembler, earnings_prep, positions
from tests.test_widget_sources import UID, add_account, add_position, conn, raw_plan, run  # noqa: F401

ROOT = pathlib.Path(__file__).resolve().parents[1]
CASES = json.loads((ROOT / "app/src/lib/journal-2-0/stopNow.json").read_text("utf8"))


@pytest.mark.parametrize("case", CASES, ids=[c["is"] for c in CASES])
def test_the_same_rule_as_on_the_page(case):
    assert placeholder_stop.stop_now(case["first"], case["raised"], case["movedTo"]) == (case["now"], case["moved"])
    assert placeholder_stop.stop_now(case["first"], int(case["raised"]), case["movedTo"]) == (case["now"], case["moved"])      # as the table has it


@pytest.mark.parametrize("moved_to", ("", "soon", float("nan"), float("inf"), -5))
def test_what_is_no_price_moves_nothing(moved_to):
    assert placeholder_stop.stop_now(95.0, True, moved_to) == (95.0, False)


@pytest.mark.parametrize("side, stop, lost", (("Long", 95, 5), ("Long", 100, 0), ("Long", 110, 0), ("Short", 105, 5), ("Short", 100, 0), ("Short", 90, 0), (None, 95, 5)))
def test_what_a_share_loses_at_its_stop(side, stop, lost):
    assert placeholder_stop.lost_at(stop, 100, side) == lost


#: symbol: side, entry, first stop, moved to, source; then: the stop now, what ten shares lose there
BOOK = {"EVEN": ("Long", 100.0, 100.0, 100.0, "broker", 100.0, 0.0),      # a broker's position, raised to breakeven: exactly the entry
        "WON": ("Long", 100.0, 95.0, 110.0, None, 110.0, 0.0),
        "NEAR": ("Long", 100.0, 90.0, 96.0, None, 96.0, 40.0),             # moved up, not yet at the entry
        "SHRT": ("Short", 200.0, 210.0, 195.0, None, 195.0, 0.0),
        "FIRST": ("Long", 100.0, 95.0, None, None, 95.0, 50.0),
        "NONE": ("Long", 100.0, 100.0, None, "broker", None, None)}        # the broker's placeholder: no stop


@pytest.fixture
def book(conn):  # noqa: F811
    acc = add_account(conn, UID, size=100_000)
    for symbol, (side, entry, first, moved_to, source, *_rest) in BOOK.items():
        pid = add_position(conn, UID, symbol=symbol, side=side, entry=entry, stop=first, account=acc)
        conn.execute("UPDATE j2_positions SET raise_to_breakeven = ?, breakeven_stop = ?, source = ? WHERE id = ?",
                     (int(moved_to is not None), moved_to, source, pid))
    conn.commit()
    return acc


#: a price a little beyond each stop as it is now, and not beyond the first one
BEYOND = {"EVEN": 99.5, "WON": 109.0, "NEAR": 95.5, "SHRT": 196.0, "FIRST": 94.0, "NONE": 60.0}


def test_the_alert_watches_where_the_stop_is(book):
    ctx = engine._bulk_load_user_contexts()[UID]
    said = {c.symbol: c for c in rules.rule_stop_watch({"live_prices": BEYOND}, ctx)}
    assert {s: c.kind for s, c in said.items()} == dict.fromkeys(("EVEN", "WON", "NEAR", "SHRT", "FIRST"), "stop_hit")
    assert "stop 110.00" in said["WON"].body
    a_little_before = {"EVEN": 101.0, "WON": 111.0, "NEAR": 97.0, "SHRT": 194.0, "FIRST": 96.0, "NONE": 100.1}
    assert {c.symbol: c.kind for c in rules.rule_stop_watch({"live_prices": a_little_before}, ctx)} == dict.fromkeys(
        ("EVEN", "WON", "NEAR", "SHRT", "FIRST"), "stop_proximity")


def test_research_is_asked_about_at_the_same_stop(book):
    ctx = {**engine._bulk_load_user_contexts()[UID], "mentioned_symbols": set(BOOK)}
    assert {c.symbol for c in rules.rule_thesis_stop_review({"live_prices": BEYOND}, ctx)} == {"EVEN", "WON", "NEAR", "SHRT", "FIRST"}


def test_the_new_alert_agrees_with_the_old_one(book, monkeypatch):
    monkeypatch.setattr(position_risk_projection._rollout, "cohort_user_ids", lambda _tag: {UID})
    mine = position_risk_projection.project_cohort_positions()[UID]
    assert {p["symbol"]: p.pop("source") for p in (dict(m) for m in mine)}["EVEN"] == "broker"      # a fact about the row, also where the stop was moved
    as_the_old_one = [{k: None if k == "source" and p["stop_moved"] else v for k, v in p.items() if k != "stop_moved"} for p in mine]
    assert sorted(as_the_old_one, key=lambda p: p["symbol"]) == sorted(engine._bulk_load_user_contexts()[UID]["positions"], key=lambda p: p["symbol"])
    for severity in (position_risk.SEV_STOP_HIT, position_risk.SEV_STOP_PROXIMITY):
        for prices in (BEYOND, dict.fromkeys(BOOK, 101.0), dict.fromkeys(BOOK, 196.0)):
            new = position_risk.would_fire({"severity": severity}, positions=mine, live_prices=prices)
            assert set(new) == set(position_risk_compare.legacy_would_fire({"severity": severity}, positions=mine, live_prices=prices))


def test_the_heat_counts_what_is_lost_there(book, monkeypatch):
    monkeypatch.setattr(portfolio_heat, "_sectors_for", lambda _s: set())
    heat = portfolio_heat.portfolio_heat(UID, book, account_size=100_000, regime_fn=dict, cap_fn=lambda: 10)
    assert {p["symbol"]: (p["stop_price"], p["risk_dollars"]) for p in heat["per_position"]} == {s: b[-2:] for s, b in BOOK.items()}
    assert heat["placeholder_stops"] == ["NONE"] and heat["risk_heat_pct"] == 0.09


def test_the_voice_reckons_the_same(book, monkeypatch):
    monkeypatch.setattr("api.services.theme_db.get_themes_for_ticker", lambda _s: [])
    risk = voice_position_sizing._current_portfolio_risk(UID, book)
    assert {s: risk["by_symbol"][s] for s in BOOK} == {s: b[-1] or 0.0 for s, b in BOOK.items()} and risk["total_risk"] == 90.0


def test_a_position_without_a_stop_stands_for_all_of_its_value(conn, monkeypatch):  # noqa: F811
    monkeypatch.setattr("api.services.theme_db.get_themes_for_ticker", lambda _s: [])
    acc = add_account(conn, UID, size=100_000)
    for symbol, side in (("UP", "Long"), ("DOWN", "Short")):
        add_position(conn, UID, symbol=symbol, side=side, entry=100.0, stop=0.0, account=acc)
    assert voice_position_sizing._current_portfolio_risk(UID, acc)["by_symbol"] == {"UP": 1000.0, "DOWN": 1000.0}


def test_the_cards_reckon_the_same(book, conn):  # noqa: F811
    scan, _ = run(conn, raw_plan(source="open_positions", measures=("open_risk",)))
    assert {r["symbol"]: r["risk_dollars"] for r in scan.rows} == {s: b[-1] for s, b in BOOK.items()}
    assert {r["symbol"] for r in scan.rows if not r["had_stop"]} == {"NONE"}


def test_a_stop_moved_a_second_ago_is_on_the_cards_at_once(book, conn):  # noqa: F811
    from api.services.journal_two.widget_engine import run as engine_run
    stamp = lambda: tuple(conn.execute(engine_run._POSITIONS_STAMP, (UID,)).fetchone())      # noqa: E731
    before = stamp()
    conn.execute("UPDATE j2_positions SET breakeven_stop = 105 WHERE symbol = 'EVEN'")
    assert stamp() != before


def test_compass_is_told_where_it_is(book, conn):  # noqa: F811
    told = {p["symbol"]: p["stop_price"] for p in coach_data_assembler._open_positions(conn, UID, book)}
    assert told == {s: b[-2] for s, b in BOOK.items()}


def test_the_search_is_told_where_it_is(book, monkeypatch):
    from api.services import ai_search_personal
    monkeypatch.setattr(ai_search_personal, "_live_price", lambda _s: None)
    said = {line.split()[1]: line for line in ai_search_personal._fmt_positions(UID, book, []).splitlines()[1:]}
    assert {s: "no stop set" in line for s, line in said.items()} == {s: b[-2] is None for s, b in BOOK.items()}
    assert "stop $110.0" in said["WON"] and "stop $100.0" in said["EVEN"]


def test_the_earnings_note_is_told_where_it_is(book):
    held = {s: earnings_prep._member_cells(UID, s, "now")["myPosition"]["value"][0] for s in BOOK}
    assert {s: (h["stopPrice"], h["stopMoved"]) for s, h in held.items()} == {s: (b[-2], b[3] is not None) for s, b in BOOK.items()}


def test_the_risk_page_hands_the_engine_no_risk_in_profit(book, monkeypatch):
    from api.routers import intelligence
    given = []
    risk = types.SimpleNamespace(calculate_portfolio_heat=lambda trades: given.extend(trades) or {}, check_sector_concentration=lambda _t: {},
                                 get_drawdown_protocol=lambda _n: {}, get_regime_limits=lambda _p: {})
    nobody = contextlib.nullcontext(types.SimpleNamespace(execute=lambda *_a: types.SimpleNamespace(fetchone=lambda: None)))
    monkeypatch.setitem(sys.modules, "uct_intelligence", types.SimpleNamespace(risk=risk))
    monkeypatch.setitem(sys.modules, "uct_intelligence.risk", risk)
    monkeypatch.setitem(sys.modules, "uct_intelligence.db", types.SimpleNamespace(get_connection=lambda: nobody))
    monkeypatch.setattr(intelligence, "_get_api", lambda: risk)      # without the engine the page says nothing
    monkeypatch.setattr(accounts, "get_or_migrate_default_account", lambda _u: {"id": book})
    intelligence.get_risk_summary(user={"id": UID})
    assert {t["sym"]: abs(t["entry_price"] - t["stop_price"]) * 10 for t in given} == {s: b[-1] or 0.0 for s, b in BOOK.items()}


@pytest.mark.parametrize("side, had, asked, first, now", (
    ("Long", 95.0, 97.0, 95.0, 97.0), ("Long", 95.0, 100.0, 95.0, 100.0), ("Long", 95.0, 108.0, 95.0, 108.0),
    ("Short", 105.0, 103.0, 105.0, 103.0), ("Short", 105.0, 100.0, 105.0, 100.0), ("Short", 105.0, 91.0, 105.0, 91.0),
    ("Long", 0.0, 97.0, 97.0, None), ("Long", 0.0, 108.0, 0.0, 108.0), ("Short", 0.0, 103.0, 103.0, None), ("Short", 0.0, 100.0, 0.0, 100.0)))
def test_move_my_stop_by_voice(conn, side, had, asked, first, now):  # noqa: F811
    """The first stop stays, the trade's R is reckoned from it. Until 2026-12-31 it was written over, and a stop at breakeven was refused."""
    acc = add_account(conn, UID)
    pid = add_position(conn, UID, symbol="NVDA", side=side, entry=100.0, stop=had, account=acc)
    said = voice_write_tools.confirm_update_position({"user_id": UID, "symbol": "NVDA", "field": "stop_price", "value": asked})
    assert said["ok"], said
    p = positions.get_position(UID, pid, conn=conn)
    assert (p["stopPrice"], p["raiseToBreakeven"], p["breakevenStop"]) == (first, now is not None, now)


@pytest.mark.parametrize("had", (95.0, 0.0), ids=("with a first one", "without"))
def test_move_a_raised_stop_by_voice(conn, had):  # noqa: F811
    """One that was raised before moves on from there, also back below the entry; the first one is not touched, and none is put there where
    there was none: it would be written down while the raised one went on counting."""
    acc = add_account(conn, UID)
    pid = add_position(conn, UID, symbol="NVDA", entry=100.0, stop=had, account=acc)
    for asked in (100.0, 106.0, 98.0):
        assert voice_write_tools.confirm_update_position({"user_id": UID, "symbol": "NVDA", "field": "stop_price", "value": asked})["ok"]
        p = positions.get_position(UID, pid, conn=conn)
        assert (p["stopPrice"], p["raiseToBreakeven"], p["breakevenStop"]) == (had, True, asked)
    assert voice_write_tools.confirm_update_position({"user_id": UID, "symbol": "NVDA", "field": "notes", "value": "watch 110"})["ok"]
    assert positions.get_position(UID, pid, conn=conn)["notes"] == "watch 110"
