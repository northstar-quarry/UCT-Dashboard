"""⭐⭐ LANE D1 (2026-12-01, the data-reach audit): ANYTHING A MEMBER CAN SEE IN UCT, A FORMULA CAN READ, AND PLAIN TRADER
WORDS REACH THE RIGHT DATA.

  1. Plain trader words name their read FIRST (`definition_conversation._DATA_PHRASE_READS`): gold, oil, the dollar, the
     10 year yield, advance / decline, % above the 50dma, new highs, the Fed's balance sheet, NYMO ...
  2. UCT's exchange breadth (NYMO / NYSI / NYAD / NAMO / NASI / NAAD and the NYSE: / NASDAQ: ADR / ADP / UNCH / RHP / HLI
     rows) is in the vocabulary whatever its stored status, and gated where it is READ on the runtime registry row: a
     series whose universe is not verified is refused by name (door, bars route, server lanes), never served stale.
  4. UCTPC (a feed the registry recorded dead from 2026-08-07) is offered only while its published record is updated;
     ADD is a read, never "an index no formula reads".
  5. Two false statements to members are true now: the theme price index exists (built from today's holdings), and the
     Screener holds float / book value (current only, no read on past bars).
  7. The member's own P&L and win rate (MY:OWN_PNL / OWN_CUM_PNL / OWN_WINRATE), each trade from the session it closed.

No paid call, no prod reply: every sentence and series here is constructed.
"""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dc
from api.services import formula_data_reads_uct as u
from api.services import member_own_data as own
from api.services.market_indicators import registry as mi

ROOT = Path(__file__).resolve().parents[1]
DAILY = {"tf": "D"}


@pytest.fixture
def exchange(monkeypatch):
    """The exchange breadth authority serving (as on production since 2026-10-07), or not."""
    from api.services import breadth_exchange_authority as ea

    def _set(on: bool):
        monkeypatch.setattr(ea, "serves", lambda universe: on)
    return _set


@pytest.fixture
def uctpc(monkeypatch):
    """UCTPC's published record: `_set(last_day)` (None: nothing published)."""
    from api.services import breadth_published as bp

    def _set(last):
        monkeypatch.setattr(bp, "published_series", lambda metric: [] if last is None else [("2026-11-02", 0.6),
                                                                                              (last, 0.7)])
    return _set


def _inside(message, chart=DAILY):
    return [r["ticker"] for r in dc.data_turn_notes(chart, message).get("data_reads_inside") or []]


# ── 1. plain words reach their read in the top three ──────────────────────────────────────────────────────────────────

PHRASES = [
    ("gold versus SPY", "GLD"),
    ("oil momentum", "USO"),
    ("crude trend line", "USO"),
    ("the dollar index rolling over", "FRED:DTWEXBGS"),
    ("DXY above its 50 day", "FRED:DTWEXBGS"),
    ("dollar strength", "UUP"),
    ("the 10 year yield", "EV-FTY-D0"),
    ("10-year treasury yield above 4.5", "FRED:DGS10"),
    ("advance/decline line", "ADD"),
    ("advancers minus decliners", "ADVN.NY"),
    ("% above 50dma", "UCTA50"),
    ("percent of stocks above the 200-day moving average", "UCTA200"),
    ("new highs", "UCTNH"),
    ("new 52-week lows", "UCTNL"),
    ("the Fed balance sheet", "FRED:WALCL"),
]


@pytest.mark.parametrize("words, read", PHRASES)
def test_a_plain_word_reaches_its_read_in_the_top_three(words, read):
    assert read in _inside(words)[:3], (words, _inside(words)[:5])


def test_the_nominal_10_year_yield_outranks_the_spread_and_the_real_yield():
    got = _inside("chart the 10 year yield")
    assert got[:2] == ["EV-FTY-D0", "FRED:DGS10"]
    assert all(got.index(t) > 1 for t in ("EV-FTS-D0", "FRED:DFII10") if t in got)


def test_new_highs_are_the_52_week_highs_ranked_above_all_time():
    got = _inside("new highs expanding")
    assert got.index("UCTNH") < got.index("UCTATH")


def test_a_fund_symbol_is_handed_with_its_own_words_and_a_plain_request_is_handed_nothing():
    gold = dc.data_turn_notes(DAILY, "gold")["data_reads_inside"][0]
    assert gold["ticker"] == "GLD" and "sym('GLD', close)" in gold["means"]
    assert "data_reads_inside" not in dc.data_turn_notes(DAILY, "plot the 21 EMA")       # CONTROL: no word, no read
    assert dc.phrase_reads("golden cross of the 50 and 200") == []                       # "golden" is not gold
    assert dc.phrase_reads("% above 50dma") == ["UCTA50"]


def test_the_conventional_exchange_ticker_names_its_series_when_served(exchange):
    exchange(True)
    assert _inside("NYMO below -50")[0] == "NYSE:MCO"
    assert _inside("$NYSI turning up")[0] == "NYSE:MCS"
    assert _inside("nasdaq unchanged issues")[0] == "NASDAQ:UNCH"


# ── 2. the exchange breadth: generated whatever its stored status, gated where read ───────────────────────────────────

def test_every_exchange_series_is_in_the_generated_vocabulary():
    doc = json.loads((ROOT / "app/src/components/chart/engine/ast/formulaDataReadsUct.json").read_text(encoding="utf-8"))
    tickers = {r["ticker"] for r in doc["reads"]}
    assert set(mi.EXCHANGE_SERIES_IDS) <= tickers and len(mi.EXCHANGE_SERIES_IDS) == 16
    by = {r["ticker"]: r for r in doc["reads"]}
    assert "(NYMO)" in by["NYSE:MCO"]["words"] and by["NASDAQ:UNCH"]["charts"] == ["D"]
    assert all(mi.SERIES[t].status == "dormant" for t in mi.EXCHANGE_SERIES_IDS)      # stored dormant: not the filter


def test_an_exchange_series_is_served_exactly_while_its_universe_is_verified(exchange):
    exchange(False)
    why = u.unserved_now("NYSE:MCO")
    assert why and "NYSE:MCO (NYMO)" in why and "not verified right now" in why
    assert "NYSE:MCO" not in _inside("NYSE McClellan oscillator")
    exchange(True)
    assert u.unserved_now("NYSE:MCO") is None and "NYSE:MCO" in _inside("NYSE McClellan oscillator")
    assert u.unserved_now("UCTA50") is None and u.unserved_now("CBOE:VVIX") is None      # CONTROL: not an exchange row


def _reads(ticker):
    return {"ops": [{"outputs": [{"key": "a", "tree": {"type": "sym", "value": ticker,
                                                       "args": [{"type": "series", "name": "close"}]}}]}]}


def test_the_door_refuses_an_unverified_exchange_read_by_name(exchange):
    exchange(False)
    with pytest.raises(dc._Refused) as exc:
        dc.check_data_reads(_reads("NASDAQ:MCS"), DAILY)
    assert exc.value.gate == "envelope:data-read-unserved" and "NASDAQ:MCS (NASI)" in str(exc.value)
    exchange(True)
    dc.check_data_reads(_reads("NASDAQ:MCS"), DAILY)                                  # served: no refusal


def test_the_bars_route_and_the_server_lanes_refuse_it_by_name(exchange):
    from api.routers import bars
    from api.services import ast_data_supply as ads
    exchange(False)
    resp = bars._unserved_read_refusal("nyse:ad")
    body = json.loads(resp.body)
    assert resp.status_code == 409 and body["bars"] == [] and "NYSE:AD (NYADL)" in body["error"]
    assert ads.lane_refusal("NYSE:AD", "D")[0] == ads.UNAVAILABLE
    exchange(True)
    assert bars._unserved_read_refusal("NYSE:AD") is None
    assert bars._unserved_read_refusal("AAPL") is None and bars._unserved_read_refusal("UCTA50") is None


def test_every_bars_door_answers_the_refusal_before_any_store(exchange, monkeypatch):
    import asyncio
    from api.routers import bars
    exchange(False)
    serve = bars.serve_bars("NASDAQ:HLI", "D", 10)
    # get_bars answers BEFORE any serve (the proxy and the provider included): its local serve answers nothing here,
    # so only get_bars' own refusal can be the 409
    monkeypatch.setattr(bars, "serve_bars_http", lambda *a, **k: bars.JSONResponse({"bars": []}))
    got = [serve,
           asyncio.run(bars.get_bars("NASDAQ:HLI", _access={}, tf="D", bars=10, since="", to="", warm=0, session="",
                                     pit=0, request=None)),
           asyncio.run(bars.get_bars_history("NASDAQ:HLI", request=None, _access={}, tf="D", bars=10, v="", d=""))]
    for resp in got:
        assert resp.status_code == 409 and json.loads(resp.body)["refusal"] == "data-read:not-served-now"


# ── 4. a dead feed is never served; ADD is a read ─────────────────────────────────────────────────────────────────────

def test_uctpc_is_offered_only_while_its_published_record_is_updated(uctpc):
    uctpc("2026-08-07")
    why = u.stale_feed("UCTPC", today="2026-12-01")
    assert why and "2026-08-07" in why and "not being updated" in why
    uctpc(None)
    assert "could not be checked" in u.stale_feed("UCTPC", today="2026-12-01")          # unread: never live
    uctpc("2026-11-30")
    assert u.stale_feed("UCTPC", today="2026-12-01") is None
    assert u.stale_feed("UCTA50", today="2026-12-01") is None                            # CONTROL: not a recorded feed


def test_a_true_absence_of_a_dead_feed_is_left_as_written(uctpc):
    said = "The CBOE total put/call ratio (USI:PCC) is not a symbol this engine serves."
    uctpc("2026-08-07")
    assert cat.false_claims(said) == []                                # true while the feed is dead: never cut
    assert dc.check_data_reads is not None
    with pytest.raises(dc._Refused) as exc:
        dc.check_data_reads(_reads("UCTPC"), DAILY)
    assert exc.value.gate == "envelope:data-read-unserved"
    notes = dc.data_turn_notes(DAILY, "cboe put call ratio market wide")
    assert "UCTPC" not in {r["ticker"] for r in notes.get("data_reads_inside") or []}
    assert "the Cboe put/call ratio (market wide)" not in [r["name"] for r in notes.get("data_recipes") or []]
    assert notes["data_reads_not_served_now"][0]["ticker"] == "UCTPC"
    import datetime as _dt
    uctpc((_dt.date.today() - _dt.timedelta(days=1)).isoformat())                       # live: held, and corrected
    assert [c["ticker"] for c in cat.false_claims(said)] == ["UCTPC"]


def test_add_is_a_read_never_an_index_no_formula_reads():
    assert "ADD" in dc.formula_data_reads()
    assert "ADD" not in cat._unreadable_index_symbols()
    assert cat.unreadable_indexes("ADD crossing zero") == []
    assert "TICK" in cat._unreadable_index_symbols()                                      # CONTROL: still unreadable


# ── 5. what UCT tells members is true ─────────────────────────────────────────────────────────────────────────────────

def test_the_theme_index_is_said_to_exist_built_from_todays_holdings():
    label = {g["id"]: g for g in dc.DATA_GAPS}["group_index"]["label"]
    assert "theme price index is built from each theme's holdings as they are today" in label
    assert "point in time" in label


def test_float_and_book_value_are_said_held_by_the_screener_current_only():
    doc = json.loads((ROOT / "app/src/components/chart/engine/pineDataCatalog.json").read_text(encoding="utf-8"))
    refused = doc["families"]["financial"]["fieldsRefused"]
    for field in ("FLOAT_SHARES_OUTSTANDING", "BOOK_VALUE_PER_SHARE", "TOTAL_DEBT", "DEBT_TO_EQUITY"):
        why = refused[field]["why"]
        assert not why.startswith("UCT does not hold"), field
        assert "past bars" in why, field
    assert "Screener holds today's float" in refused["FLOAT_SHARES_OUTSTANDING"]["why"]


# ── 7. the member's own P&L and win rate, point in time ───────────────────────────────────────────────────────────────

TRADES = [
    {"symbol": "AAPL", "entryDate": "2026-11-02", "exitDate": "2026-11-04", "pnlDollarNet": 300.0, "result": "Win"},
    {"symbol": "NVDA", "entryDate": "2026-11-03", "exitDate": "2026-11-04", "pnlDollarNet": -100.0, "result": "Loss"},
    {"symbol": "MSFT", "entryDate": "2026-11-01", "exitDate": "2026-11-06", "pnlDollar": 55.0, "fees": 5.0,
     "result": "Win"},
    {"symbol": "TSLA", "entryDate": "2026-11-02", "exitDate": "2026-11-05", "pnlDollarNet": 0.0, "result": "Breakeven"},
    {"symbol": "AMD", "entryDate": "2026-11-02", "exitDate": "2026-11-05", "pnlDollarNet": 9999.0, "result": "Win",
     "analyticsExcluded": True},
    {"symbol": "META", "entryDate": "2026-11-02", "exitDate": "2026-12-05", "pnlDollarNet": 50.0, "result": "Win"},
]
TODAY = date(2026, 11, 9)


def _series(kind):
    skipped = {"undated": 0, "future": 0}
    return {b["t"]: b["c"] for b in own.pnl_bars(TRADES, TODAY, skipped, kind)}, skipped


def test_the_pnl_is_placed_on_the_session_each_trade_closed():
    pnl, skipped = _series(own.PNL)
    assert pnl == {"2026-11-04": 200.0, "2026-11-05": 0.0, "2026-11-06": 50.0, "2026-11-09": 0.0}
    assert "2026-11-02" not in pnl and "2026-11-03" not in pnl                 # never at the entry: not known then
    assert skipped["future"] == 1                                              # a close after today is left out
    cum, _ = _series(own.CUM_PNL)
    assert cum == {"2026-11-04": 200.0, "2026-11-05": 200.0, "2026-11-06": 250.0, "2026-11-09": 250.0}


def test_the_win_rate_counts_wins_over_wins_and_losses_through_each_session():
    rate, _ = _series(own.WINRATE)
    assert rate == {"2026-11-04": 50.0, "2026-11-05": 50.0, "2026-11-06": pytest.approx(200 / 3), "2026-11-09":
                    pytest.approx(200 / 3)}                                    # breakeven and excluded: not counted


def test_the_own_pnl_reads_are_the_members_own_and_named(monkeypatch):
    monkeypatch.setattr(own, "journal_rows", lambda uid, conn=None: (TRADES if uid == "u1" else [], []))
    from datetime import datetime, timezone
    now = datetime(2026, 11, 9, 21, tzinfo=timezone.utc)
    got = own.build_bars("u1", "MY:OWN_CUM_PNL", now=now)
    assert got["bars"][-1]["c"] == 250.0 and "closed" in got["history"]
    assert own.build_bars("u2", "MY:OWN_CUM_PNL", now=now)["bars"] == []       # another member reads their own (none)
    assert own.build_bars(None, "MY:OWN_PNL")["bars"] == []                    # no member, nothing
    assert own.build_bars("u1", "MY:OWN_PNL@AAPL", now=now)["refusal"] == "own-data:not-chart-scoped"
    assert {"MY:OWN_PNL", "MY:OWN_CUM_PNL", "MY:OWN_WINRATE"} <= set(own.door_tickers())
