# -*- coding: utf-8 -*-
"""(2026-12-31) Trades by members of Congress, revenue by segment and earnings calls, read by an indicator (`chart_pictures`)."""
from __future__ import annotations

import json
from datetime import date, datetime, timezone

import pytest

from api.services import alert_user_series as aus
from api.services import ast_data_supply, chart_pictures as cp, door_chart_reads, js_examples, level_asks, pine_financial
from api.services import pine_financial_uct as pu
from api.services import provider_licensing_class as plc
from api.services import script_js_conversation as js
from api.services import script_server_lane as ssl

READ_AT = datetime(2026, 12, 18, 15, 0, tzinfo=timezone.utc).timestamp()          # a Friday morning in New York


def _trade(side, disclosed, chamber="house", member="A. Member", traded="2026-11-02"):
    return {"member": member, "chamber": chamber, "chamber_label": chamber.title(), "owner": "Self", "side": side,
            "amount": "$1,001 - $15,000", "amount_low": 1001.0, "amount_high": 15000.0, "asset_type": "Stock",
            "transaction_date": traded, "disclosure_date": disclosed, "lag_days": 30}


def _congress(trades, state="ok", house_cap=False, **chambers):
    return {"state": state, "fetched_at": READ_AT, "trades": trades,
            "chambers": {"senate": {"state": chambers.get("senate", "ok"), "at_cap": False},
                         "house": {"state": "ok", "at_cap": house_cap}}}


TRADES = [_trade("buy", "2026-12-16"), _trade("buy", "2026-12-16", "senate", "B. Member"), _trade("sell", "2026-12-12"),
          _trade("buy", "2026-12-04")]
PERIODS = [{"date": "2026-09-30", "label": "FY 2026", "currency": "USD", "total": 100.0,
            "segments": [{"name": "Phones", "revenue": 60.0, "share": 60.0}, {"name": "Services", "revenue": 40.0, "share": 40.0}]},
           {"date": "2025-09-30", "label": "FY 2025", "currency": "USD", "total": 80.0,
            "segments": [{"name": "Phones", "revenue": 50.0, "share": 62.5}, {"name": "Services", "revenue": 30.0, "share": 37.5}]}]
LEG = {"state": "ok", "periods": PERIODS}
NONE = {"state": "none", "periods": []}
SEGMENTS = {"annual": {"status": "ok", "read_at": "2026-12-18T15:00:00+00:00", "product": LEG, "region": NONE},
            "quarter": {"status": "ok", "read_at": "2026-12-18T15:00:00+00:00", "product": NONE, "region": NONE}}
CALLS = {"asOf": READ_AT, "unread": 0, "calls": [
    {"quarter": "2026Q4", "date": "2026-10-29", "words": 12,
     "turns": [["Operator", "Welcome."], ["Jane Doe", "Costs rose. A tariff is a cost. Tariffs, tariff's and TARIFF; not tariffed, nontariff."]]},
    {"quarter": "2026Q3", "date": "2026-07-30", "words": 4, "turns": [["Jane Doe", "Demand was strong."]]}]}
HELD = {"congress": _congress(TRADES), "segments": SEGMENTS, "calls": CALLS}


@pytest.fixture(autouse=True)
def clean():
    cp.reset_for_tests(); level_asks._running.clear(); level_asks._quiet.clear()
    yield
    cp.reset_for_tests(); level_asks._running.clear(); level_asks._quiet.clear()


# ── the dated counts ──────────────────────────────────────────────────────────────────────────────
def test_a_disclosure_counts_on_the_session_after_its_day_and_a_quiet_session_is_zero():
    got = {p["knownFrom"]: p["v"] for p in cp.points("congress_buys", HELD["congress"])}
    assert got["2026-12-17"] == 2 and got["2026-12-16"] == 0 and got["2026-12-07"] == 1      # Dec 4 is a Friday: known Monday
    assert "2026-12-04" not in got and max(got) == "2026-12-18"
    sells = {p["knownFrom"]: p["v"] for p in cp.points("congress_sells", HELD["congress"])}
    assert sells["2026-12-14"] == 1 and sum(sells.values()) == 1                              # Dec 12 is a Saturday


def test_a_list_cut_by_its_source_starts_after_the_oldest_day_it_still_holds():
    got = [p["knownFrom"] for p in cp.points("congress_buys", _congress(TRADES, house_cap=True))]
    assert got[0] == "2026-12-07" and len(got) == 10                    # the oldest day may be cut in two: it is not counted
    assert dict((p["knownFrom"], p["v"]) for p in cp.points("congress_buys", _congress(TRADES, house_cap=True)))["2026-12-07"] == 0


def test_a_chamber_that_could_not_be_read_is_never_a_count():
    half = _congress(TRADES, state="partial", senate="unavailable")
    assert cp.points("congress_buys", half) == []
    f = pu.current_fields("AAPL", held={"congress": half}, now=READ_AT)
    assert f["UCT_CONGRESS_BUYS:D"]["state"] == "none" and "one chamber" in f["UCT_CONGRESS_BUYS:D"]["why"]
    assert f["UCT_CONGRESS_NOW:D"]["now"]["missing"] == ["senate"]


def test_the_dated_counts_are_not_marked_current_so_a_formula_may_look_back():
    f = pu.current_fields("AAPL", held=HELD, now=READ_AT)
    assert "current" not in f["UCT_CONGRESS_BUYS:D"] and len(f["UCT_CONGRESS_BUYS:D"]["points"]) == 10
    assert f["UCT_CONGRESS_NOW:D"]["current"] is True and len(f["UCT_CONGRESS_NOW:D"]["points"]) == 1


# ── the lists ─────────────────────────────────────────────────────────────────────────────────────
def test_a_disclosed_amount_stays_a_range():
    t = cp.now("congress", HELD["congress"])["trades"][0]
    assert (t["amount"], t["low"], t["high"]) == ("$1,001 - $15,000", 1001.0, 15000.0)


def test_the_words_of_a_call_go_only_to_a_reader_that_asked_for_them():
    plain = pu.current_fields("AAPL", held=HELD, now=READ_AT)
    assert "now" not in plain["UCT_CALLS_NOW:D"] and plain["UCT_CALLS_NOW:D"]["points"][0]["v"] == 12.0
    assert "tariff" not in json.dumps(plain).lower().replace("tariffs", "")
    asked = pu.current_fields("AAPL", held=HELD, now=READ_AT, asked={"calls"})
    assert asked["UCT_CALLS_NOW:D"]["now"]["calls"][0]["quarter"] == "2026Q4"
    assert plain["UCT_SEGMENTS_NOW:D"]["now"]["product"]["year"][0]["segments"][0] == ["Phones", 60.0, 60.0]
    assert plain["UCT_SEGMENTS_NOW:D"]["points"][0]["v"] == 60.0


def test_nothing_held_is_said_by_name():
    f = pu.current_fields("SPY", held={}, now=READ_AT)
    for k in ("UCT_CONGRESS_BUYS:D", "UCT_CONGRESS_NOW:D", "UCT_SEGMENTS_NOW:D", "UCT_CALLS_NOW:D"):
        assert f[k]["state"] == "none" and f[k]["why"].startswith("UCT holds no "), k


def test_a_field_whose_licence_is_withdrawn_is_refused(monkeypatch):
    monkeypatch.setitem(plc._TABLE, ("fmp", "chart_transcripts"), plc.LicensingClassEntry("R", "test", "T-113"))
    f = pu.current_fields("AAPL", held=HELD, now=READ_AT, asked={"calls"})["UCT_CALLS_NOW:D"]
    assert f["state"] == "refused" and "now" not in f


def test_the_owners_answer_moved_these_three_rows_and_no_other():
    for row in ("chart_transcripts", "chart_segments", "chart_congress"):
        e = plc.entry_for("fmp", row)
        assert e.licensing_class == "LA" and "Everything yes" in e.note and "AI use" in e.note, row
    assert plc.licensing_class_for("fmp", "transcripts") == "R"


# ── reading them from the source ──────────────────────────────────────────────────────────────────
def test_calls_are_read_turn_by_turn_and_a_call_that_could_not_be_read_is_asked_again_soon(monkeypatch):
    from api.services import fmp_transcripts as ft
    rows = {(2026, 4): {"date": "2026-10-29 17:00:00", "content": "x"}, (2026, 3): None}
    monkeypatch.setattr(ft, "_available", lambda s: [(2026, 4), (2026, 3)])
    monkeypatch.setattr(ft, "_fetch", lambda s, y, q: rows[(y, q)])
    monkeypatch.setattr(ft, "_segment", lambda c: [{"speaker": "Jane", "content": "It\u2019s  up \u2014 a lot"}] if c else [])
    cp.build("calls", "aapl")
    got = cp.held("calls", "AAPL")
    assert got["calls"] == [{"quarter": "2026Q4", "date": "2026-10-29", "turns": [["Jane", "It's up - a lot"]], "words": 5}]
    assert got["unread"] == 1 and cp._calls["AAPL"][0] - got["asOf"] < cp.CALLS_MISS_TTL_S + 5
    monkeypatch.setattr(cp.time, "time", lambda: got["asOf"] + cp.CALLS_MISS_TTL_S + 60)
    assert cp.held("calls", "AAPL") is None


def test_the_congress_switch_closes_the_charts_too(monkeypatch):
    from api.services import congress_trades
    asked = []
    monkeypatch.setattr(congress_trades, "for_symbol", asked.append)
    monkeypatch.delenv(congress_trades.ENABLED_ENV, raising=False)
    cp.build("congress", "AAPL")
    assert asked == []
    monkeypatch.setenv(congress_trades.ENABLED_ENV, "1")
    cp.build("congress", "AAPL")
    assert asked == ["AAPL"]


def test_only_so_many_companies_calls_are_kept(monkeypatch):
    from api.services import fmp_transcripts as ft
    monkeypatch.setattr(ft, "_available", lambda s: [])
    monkeypatch.setattr(cp, "CALLS_SYMBOLS_MAX", 2)
    for s in ("A", "B", "C"):
        cp.build("calls", s)
    assert cp.held("calls", "A") is None and cp.held("calls", "C") == {"asOf": cp.held("calls", "C")["asOf"], "calls": [], "unread": 0}


def test_a_chart_that_names_a_group_is_answered_with_it(monkeypatch):
    from api.routers import pine_financial as route
    seen = []
    monkeypatch.setattr(route, "_admitted", lambda user: True)
    monkeypatch.setattr(level_asks, "ask", lambda sym, groups: False)
    monkeypatch.setattr(pine_financial, "read", lambda sym, asked=(): seen.append(set(asked)) or {"state": "ready"})
    route.get_pine_financial("AAPL", user={}, levels="calls,congress,nonsense")
    route.get_pine_financial("AAPL", user={}, levels="")
    assert seen == [{"calls", "congress"}, set()]


def test_every_field_is_worked_out_because_it_is_read():
    fields = ast_data_supply._catalog_fields()
    got = {k: level_asks.group_of_field(v) for k, v in fields.items() if v.get("store") == cp.STORE}
    assert got == {"UCT_CONGRESS_BUYS": "congress", "UCT_CONGRESS_SELLS": "congress", "UCT_CONGRESS_NOW": "congress",
                   "UCT_SEGMENTS_NOW": "segments", "UCT_CALLS_NOW": "calls", "UCT_HEADLINES_NOW": "headlines", "UCT_BLOCKS_NOW": "blocks",
                   "UCT_PRINTS_NOW": "prints", "UCT_HOLDERS_NOW": "holders", "UCT_CHAIN_NOW": "chain"}
    assert {f for _, f in cp.READS.values()} == {k for k, v in fields.items() if v.get("store") == cp.STORE and v.get("current")}
    assert set(level_asks.BUILDERS) == set(level_asks.GROUPS) == set(level_asks.HELD_AS)


# ── a program ─────────────────────────────────────────────────────────────────────────────────────
def _days(n, end=date(2026, 12, 18)):
    from datetime import timedelta
    days, d = [], end
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d.isoformat())
        d -= timedelta(days=1)
    return [{"t": x, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0, "v": 1000.0} for x in reversed(days)]


def _run(body, did, now, bars=None, declare=True):
    src = ("indicator({ pane: 'own', data: %s, outputs: { a: { type: 'line' }, b: { type: 'line' }, c: { type: 'line' } }, compute(bar) { %s } })"
           % (json.dumps([did] if declare else []), body))
    bars = bars or _days(60)
    cols = ssl.run(src, bars, data_columns={did: [None] * len(bars), ssl.now_key(did): now}, ticker="AAPL")["columns"]
    assert all(v is None for k in "abc" for v in cols[k][:-1])                       # a list is read on the newest bar only
    return tuple(cols[k][-1] for k in "abc"), [b["t"] for b in bars]


NONE_YET = "if (!x) return { a: null, b: null, c: null };"


def test_a_program_marks_a_trade_on_its_own_bar():
    now = cp.now("congress", HELD["congress"])
    got, days = _run("const x = bar.congress(); " + NONE_YET + " return { a: x.trades[2].disclosedBar, b: x.trades[0].tradedBar, c: x.buys * 10 + x.sells }",
                     "EV-FCX-D0", now)
    assert days[int(got[0])] == "2026-12-14" and days[int(got[1])] == "2026-11-02" and got[2] == 31


def test_a_program_reads_a_segments_growth_against_the_year_before():
    now = cp.now("segments", SEGMENTS)
    got, _ = _run("const x = bar.segments(); " + NONE_YET + " return { a: x[0].segments[0].growth, b: x[1].segments[0].growth, c: x.length }", "EV-FSG-D0", now)
    assert got[0] == pytest.approx(20.0) and got[1] is None and got[2] == 2
    got, _ = _run("const x = bar.segments({ by: 'region' }); return { a: x === null && bar.isLast ? 1 : null, b: null, c: null }", "EV-FSG-D0", now)
    assert got[0] == 1


def test_a_program_counts_whole_words_with_their_plurals_and_quotes_the_first():
    now = cp.now("calls", CALLS)
    got, days = _run("const x = bar.calls('Tariff'); " + NONE_YET + " return { a: x[0].count, b: x[1].count, c: x[0].quote === 'A tariff is a cost.' && x[0].speaker === 'Jane Doe' && x[1].quote === null ? 1 : 0 }",
                     "EV-FCL-D0", now)
    assert got == (4, 0, 1)
    got, _ = _run("const x = bar.calls(['strong', 'demand']); " + NONE_YET + " return { a: x[1].count, b: x[1].per1000, c: bar.calls()[0].count === null ? 1 : 0 }",
                  "EV-FCL-D0", now)
    assert got == (2, 500.0, 1)


def test_a_symbol_with_none_reads_null_and_an_unlisted_read_says_what_to_list():
    got, _ = _run("return { a: bar.isLast && bar.calls('x') === null ? 1 : null, b: null, c: null }", "EV-FCL-D0", None)
    assert got[0] == 1
    with pytest.raises(ssl.ScriptRefused) as e:
        _run("bar.calls('x'); return { a: null, b: null, c: null }", "EV-FCL-D0", None, declare=False)
    assert "data: ['EV-FCL-D0']" in e.value.sentence


def test_an_alert_waits_for_a_list_then_has_it(monkeypatch):
    monkeypatch.setattr(pine_financial, "stage", lambda: "all")
    monkeypatch.setattr(pine_financial, "read", lambda sym, asked=(): {"state": "ready", "fields": pu.current_fields(sym, held=HELD, now=READ_AT, asked=asked)})
    monkeypatch.setattr(level_asks, "ask", lambda sym, groups: True)
    with pytest.raises(ssl.ScriptRefused) as e:
        aus._script_data_supply({"EV-FCL-D0": None}, _days(30), "D", "AAPL")
    assert ast_data_supply.is_gathering(e.value.sentence)
    monkeypatch.setattr(level_asks, "ask", lambda sym, groups: False)
    got = aus._script_data_supply({"EV-FCL-D0": None}, _days(30), "D", "AAPL")
    assert got["EV-FCL-D0"][-1] == 12.0 and got[ssl.now_key("EV-FCL-D0")]["calls"][0]["quarter"] == "2026Q4"


# ── the assistant ─────────────────────────────────────────────────────────────────────────────────
def test_the_check_of_a_program_never_runs_on_a_companys_own_words(monkeypatch):
    fields = pu.current_fields("AAPL", held=HELD, now=READ_AT, asked={"calls"})
    monkeypatch.setattr(ast_data_supply, "financial_document",
                        lambda sym: {"state": "ready", "familyState": "ok", "symbol": sym, "fields": fields})
    real = fields["UCT_CALLS_NOW:D"]["now"]
    got = door_chart_reads.supply({"EV-FCL-D0": {"field": "UCT_CALLS_NOW", "gaps": False, "derive": None}}, _days(5), "AAPL")
    handed = got["EV-FCL-D0|now"]                       # (it runs on made calls: `door_chart_reads.made_up`)
    assert handed == cp.probe("calls", date.fromisoformat(ast_data_supply.bar_days(_days(5))[-1])) != real


@pytest.mark.parametrize("which, did, wants", [("congress", "EV-FCX-D0", "Member A"), ("segments", "EV-FSG-D0", "Segment A"),
                                               ("calls", "EV-FCL-D0", "Per 1,000 words")])
def test_the_taught_program_draws_on_the_check(which, did, wants):
    src = next(p["source"] for p in json.loads(js_examples.EXEMPLARS.read_text(encoding="utf-8"))["programs"] if p["id"] == "capability-" + which)
    bars = js._probe_bars()
    got = ssl.run(src, bars, data_columns=js._probe_data_columns([did], len(bars)), ticker="AAPL", raw_drawings=True)
    kinds = {d["kind"] for d in got["drawings_raw"]}
    newest = [v[-1] for v in got["columns"].values()]
    assert newest and all(v is not None for v in newest)                 # an output the chart can add, with a reading
    assert "table" in kinds and wants in json.dumps(got["drawings_raw"]) and (which == "segments" or "label" in kinds)


@pytest.mark.parametrize("which, ask", [
    ("congress", "mark when Nancy Pelosi bought this stock"), ("congress", "show congressional trades"), ("congress", "which senators sold it"),
    ("segments", "show revenue by product"), ("segments", "table of business segments"), ("segments", "sales split by region"),
    ("calls", "how often did management mention AI"), ("calls", "count tariff in the earnings calls"), ("calls", "search the transcript for layoffs")])
def test_an_ask_is_handed_its_helper(which, ask):
    assert which in js.gated_tools(ask)


@pytest.mark.parametrize("ask", ["draw a line segment between the last two highs", "call me when it breaks out", "show the call wall and put wall",
                                 "mark earnings with an arrow", "20 day moving average"])
def test_control_other_asks_are_not(ask):
    assert not {"congress", "segments", "calls"} & set(js.gated_tools(ask))


def test_the_writer_is_told_all_three_are_served():
    from api.services import capability_registry as cr
    text = cr.prompt_text("js")
    assert all(i in text for i in ("EV-FCX-D0", "EV-FSG-D0", "EV-FCL-D0", "EV-FCB-D0", "EV-FCS-D0"))
