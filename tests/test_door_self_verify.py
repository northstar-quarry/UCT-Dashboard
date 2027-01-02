"""⭐⭐ (2026-12-07) Self-verification of a build: the door runs the indicator on real bars and checks it against the ask
(`api/services/door_self_verify.py`). Each check has a rail that fires, a rail that stays quiet, and a MUTANT: the check
replaced by one that finds nothing, proving its rail can fail."""
from __future__ import annotations

import math
from types import SimpleNamespace

import re

import pytest

from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

N = 120


def _bars(n=N, start=20260101):
    out = []
    import datetime as dt
    d0 = dt.date(2025, 6, 2)
    for i in range(n):
        c = 100 + 10 * math.sin(i / 9.0) + i * 0.05
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1e6})
    return out


BARS = _bars()
NO = dsv.Intent()
EVENTS = dsv.Intent(events=True)


def codes(found):
    return [f.code for f in found]


# ------------------------------------------------------------------------------------------------------ intent

def test_intent_is_read_off_the_words():
    assert dsv.intent_of("buy signal when RSI crosses 30").events
    assert not dsv.intent_of("plot a 20 day moving average").events
    assert dsv.intent_of("a flat line at 50").constant_ok
    assert not dsv.intent_of("rsi 14").constant_ok


# ------------------------------------------------------------------------------------------------------- plots

LINE_META = {"pane": "own", "outputs": {"a": {"type": "line"}}}


def test_plots_flags_an_all_empty_line_and_a_constant_one():
    assert codes(dsv.check_plots(LINE_META, {"a": [None] * N}, NO)) == ["plots-empty"]
    assert codes(dsv.check_plots(LINE_META, {"a": [5.0] * N}, NO)) == ["plots-flat"]


def test_plots_passes_a_moving_line_and_a_constant_the_ask_names():
    assert dsv.check_plots(LINE_META, {"a": [float(i) for i in range(N)]}, NO) == []
    assert dsv.check_plots(LINE_META, {"a": [5.0] * N}, dsv.Intent(constant_ok=True)) == []
    assert dsv.check_plots({"outputs": {"a": {"type": "line", "hidden": True}}}, {"a": [None] * N}, NO) == []


def test_plots_flags_a_line_with_almost_no_values_as_too_little_history():
    """(2026-12-10, local rig) VOL:UDR and VOL:TRIN had 3 finite values in 1,500 bars and the door said the line plots
    with values: a series under 5% finite is not working, and the sentence says so."""
    col = [None] * 400
    for i in (37, 210, 399):                       # three scattered values, as the breadth reads gave
        col[i] = 1.0 + i / 1000
    found = dsv.check_plots(LINE_META, {"a": col}, NO)
    assert codes(found) == ["plots-sparse"]
    assert "3 of 400 bars" in found[0].sentence and "too little history" in found[0].sentence
    line = dsv.off_line({"bars": 400, "sym": "SPY", "tf": "D"}, found)
    assert "too little history" in line and "with values" not in line
    tail = [None] * 397 + [1.0, 1.1, 1.2]           # three values, all at the end: still too few
    assert codes(dsv.check_plots(LINE_META, {"a": tail}, NO)) == ["plots-sparse"]


def test_plots_passes_a_long_warmup_whose_values_run_to_the_newest_bar():
    """A 252-bar look-back on the check's 260 daily bars has 9 values, all at the end: a warmup, not missing data."""
    col = [None] * 251 + [float(i) for i in range(9)]
    assert dsv.check_plots(LINE_META, {"a": col}, NO) == []
    dense = [None if i % 3 else float(i) for i in range(400)]     # a third of the bars: sparse but usable
    assert dsv.check_plots(LINE_META, {"a": dense}, NO) == []


# ------------------------------------------------------------------------------------------------------ events

EV_META = {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Buy"}}}


def test_events_flags_never_and_every_bar():
    assert codes(dsv.check_events(EV_META, {"buy": [None] * N}, EVENTS)) == ["never-fires"]
    assert codes(dsv.check_events(EV_META, {"buy": [0] * N}, EVENTS)) == ["never-fires"]
    assert codes(dsv.check_events(EV_META, {"buy": [1] * N}, EVENTS)) == ["fires-every-bar"]


def test_events_passes_a_signal_that_fires_sometimes():
    col = [1 if i % 17 == 0 else None for i in range(N)]
    assert dsv.check_events(EV_META, {"buy": col}, EVENTS) == []
    assert dsv.check_events(LINE_META, {"a": [1.0] * N}, EVENTS) == []          # no event output: nothing to count


# ------------------------------------------------------------------------------------------------------ levels

def test_levels_flags_a_level_outside_the_range():
    meta = {"pane": "own", "outputs": {"rsi": {"type": "line"}, "ob": {"type": "hline", "price": 700}}}
    col = [30 + 40 * (i % 2) for i in range(N)]
    assert codes(dsv.check_levels(meta, {"rsi": col}, BARS)) == ["level-off-range"]


def test_levels_passes_a_level_inside_the_range():
    meta = {"pane": "own", "outputs": {"rsi": {"type": "line"}, "ob": {"type": "hline", "price": 70}}}
    col = [30 + 40 * (i % 2) for i in range(N)]
    assert dsv.check_levels(meta, {"rsi": col}, BARS) == []


# ⭐⭐ (2026-12-14, set d relative_strength-D005) 0 and 100 guides frame a percent line kept between 30 and 70: not flagged.
@pytest.mark.parametrize("price, vals, flagged", [
    (0, (30, 70), False), (100, (30, 70), False), (-100, (-40, 40), False), (100, (-40, 40), False), (0, (-40, 40), False),
    (95, (30, 70), True),            # a level inside the scale, far from the series (past the half-range slack): a finding
    (0, (60, 170), True),            # the series leaves 0..100 (and -100..100): 0 frames nothing
    (0, (5, 9), False),              # inside 0..100: 0 frames it
    (-100, (30, 70), False),         # -100..100 holds the series too: its edge frames it
])
def test_levels_a_guide_at_the_edge_of_a_bounded_scale_is_its_frame(price, vals, flagged):
    meta = {"pane": "own", "outputs": {"r": {"type": "line"}, "g": {"type": "hline", "price": price}}}
    col = [vals[0] + (vals[1] - vals[0]) * (i % 2) for i in range(N)]
    assert bool(dsv.check_levels(meta, {"r": col}, BARS)) is flagged


# ------------------------------------------------------------------------------------------------------- scale

def test_scale_flags_an_oscillator_on_the_price_pane_and_mixed_own_pane():
    meta = {"pane": "price", "outputs": {"rsi": {"type": "line"}}}
    assert codes(dsv.check_scale(meta, {"rsi": [5.0 + i % 3 for i in range(N)]}, BARS)) == ["off-price-scale"]
    mixed = {"pane": "own", "outputs": {"pf": {"type": "line"}, "n": {"type": "line"}}}
    cols = {"pf": [1 + 0.01 * i for i in range(N)], "n": [float(i * 10) for i in range(N)]}
    assert dsv.check_scale(mixed, cols, BARS) == []                   # an own pane's scale is advice (2026-12-12)
    assert codes(dsv.run_advice(mixed, cols, dsv.Intent())) == ["mixed-scale"]


def test_scale_passes_a_price_line_at_price():
    meta = {"pane": "price", "outputs": {"ma": {"type": "line"}}}
    assert dsv.check_scale(meta, {"ma": [b["c"] for b in BARS]}, BARS) == []


# --------------------------------------------------------------------------------------------------- lookahead

def test_lookahead_flags_a_past_value_that_moves():
    full = {"a": [float(i) for i in range(N)]}
    prefix = {"a": [float(i) + (1 if i == 50 else 0) for i in range(N - 20)]}
    assert codes(dsv.check_lookahead(LINE_META, full, prefix)) == ["lookahead"]


def test_lookahead_passes_stable_history():
    full = {"a": [float(i) for i in range(N)]}
    assert dsv.check_lookahead(LINE_META, full, {"a": full["a"][:-20]}) == []


# --------------------------------------------------------------------------------------------------------- mutants

#: (check name, a run_checks call that must report `code`)
MUTANTS = [
    ("check_plots", lambda: dsv.run_checks(LINE_META, {"a": [None] * N}, BARS, NO), "plots-empty"),
    ("check_events", lambda: dsv.run_checks(EV_META, {"buy": [None] * N}, BARS, EVENTS), "never-fires"),
    ("check_levels", lambda: dsv.run_checks({"pane": "own", "outputs": {"r": {"type": "line"},
                                                                         "x": {"type": "hline", "price": 999}}},
                                             {"r": [float(i % 7) for i in range(N)]}, BARS, NO), "level-off-range"),
    ("check_scale", lambda: dsv.run_checks({"pane": "price", "outputs": {"r": {"type": "line"}}},
                                           {"r": [1.0 + i % 3 for i in range(N)]}, BARS, NO), "off-price-scale"),
    ("check_lookahead", lambda: dsv.run_checks(LINE_META, {"a": [float(i) for i in range(N)]}, BARS, NO,
                                               {"a": [-1.0] * (N - 20)}), "lookahead"),
]


@pytest.mark.parametrize("name, call, code", MUTANTS, ids=[m[0] for m in MUTANTS])
def test_each_rail_can_fail(monkeypatch, name, call, code):
    assert code in codes(call())                                      # the control: the real check reports it
    monkeypatch.setattr(dsv, name, lambda *a, **k: [])                 # the mutant: the check finds nothing
    assert code not in codes(call())                                   # ...and the rail sees the difference


# ----------------------------------------------------------------------------------------------------- the words

def test_the_verified_line_is_facts_from_the_run():
    facts = {"sym": "AAPL", "tf": "D", "bars": 260, "events": [{"label": "Buy", "count": 14, "last": "3 Dec"}],
             "lines": 0, "lookahead_checked": True}
    assert dsv.verified_line(facts) == "On the last 260 daily bars, `Buy` fired 14 times, most recently 3 Dec."


def _events(*events, bars=260, lines=1):
    return dsv.verified_line({"sym": "AAPL", "tf": "D", "bars": bars, "lines": lines, "lookahead_checked": True,
                              "events": [dict(zip(("label", "count", "last"), e)) for e in events]})


@pytest.mark.parametrize("events, says", [
    # ⭐⭐ (2026-12-12, set A: 102 of 229 replies) nothing to report is not reported: "0 lines plot with values" read as a fault
    ([], None),
    ([("Volatility regime", 120, "3 Dec")], None),                                       # a state is not an event that "fired"
    ([("Breakout", 1, "6 Aug")], "On the last 260 daily bars, `Breakout` fired once, on 6 Aug."),
    ([("Climax", 0, None)], "On the last 260 daily bars, `Climax` has not fired."),        # worth knowing: nothing is in view
    ([("Up", 5, "28 Aug"), ("Down", 0, None)],
     "On the last 260 daily bars, `Up` fired 5 times, most recently 28 Aug; `Down` has not fired."),
    # a name nobody would say is not said
    ([("High minus Low at or below Lowest 4 (High minus Low)", 6, "3 Nov")], "On the last 260 daily bars, it fired 6 times, most recently 3 Nov."),
    ([("close_gt_x", 6, "3 Nov"), ("Breakout", 2, "1 Dec")], "On the last 260 daily bars, `Breakout` fired 2 times, most recently 1 Dec.")])
def test_the_closing_line_says_what_helps_or_nothing(events, says):
    assert _events(*events) == says


def test_a_signal_of_another_year_is_said_with_its_year():
    bars = [{"t": t, "c": 1.0} for t in (20251218, 20251219, 20260105, 20261203)]
    meta = {"outputs": {"hit": {"type": "marker", "label": "Hit"}}}
    assert dsv._facts("AAPL", "D", bars, meta, {"hit": [0, 1, 0, 0]}, False)["events"][0]["last"] == "19 Dec 2025"
    assert dsv._facts("AAPL", "D", bars, meta, {"hit": [0, 0, 1, 0]}, False)["events"][0]["last"] == "5 Jan"


def test_a_date_bar_key_and_a_unix_key_read_as_dates():
    assert str(dsv.bar_date(20261203)) == "2026-12-03"
    assert str(dsv.bar_date(1_764_720_000)) == "2025-12-03"
    assert str(dsv.bar_date(1_764_720_000_000)) == "2025-12-03"


def test_the_switch_turns_it_off(monkeypatch):
    monkeypatch.setenv("DOOR_SELF_VERIFY", "0")
    assert not dsv.verify_js("indicator({})", "x", {"sym": "AAPL", "tf": "D"}, bars=BARS).ran


def test_no_chart_or_no_bars_says_nothing():
    assert dsv.line_for(dsv.verify_js("indicator({})", "x", None, bars=BARS)) is None
    assert dsv.line_for(dsv.verify_js("indicator({})", "x", {"sym": "AAPL", "tf": "D"}, bars=[])) is None


# ------------------------------------------------------------------------------------------------- the real run

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")

NEVER = """indicator({ name: 'Never', pane: 'price', inputs: {},
  outputs: { buy: { type: 'marker', label: 'Buy' } },
  compute(bar) { return { buy: bar.close > 1e9 } } })"""
SOMETIMES = """indicator({ name: 'Sometimes', pane: 'price', inputs: {},
  outputs: { buy: { type: 'marker', label: 'Buy' } },
  compute(bar) { return { buy: bar.index % 25 === 3 } } })"""
PEEK = """indicator({ name: 'Peek', pane: 'own', inputs: {},
  outputs: { a: { type: 'line' } },
  compute(bar) { return { a: bar.index + (bar.count || 0) } } })"""
LOOKAHEAD_FREE = """indicator({ name: 'Ok', pane: 'own', inputs: {},
  outputs: { a: { type: 'line' } },
  compute(bar) { return { a: bar.close - bar.open + bar.index } } })"""


@quickjs
def test_THE_RUN_a_signal_that_never_fires_is_found_on_real_bars():
    v = dsv.verify_js(NEVER, "buy signal when price breaks out", {"sym": "AAPL", "tf": "D"}, bars=BARS)
    assert v.ran and "never-fires" in codes(v.findings)
    assert dsv.line_for(v).startswith("UCT's check on 120 AAPL daily bars:")


@quickjs
def test_THE_RUN_a_signal_that_fires_says_how_often_and_when_last():
    v = dsv.verify_js(SOMETIMES, "buy signal", {"sym": "AAPL", "tf": "D"}, bars=BARS)
    assert v.ok, v.findings
    last = max(i for i in range(N) if i % 25 == 3)
    d = dsv.bar_date(BARS[last]["t"])
    assert dsv.line_for(v) == f"On the last 120 daily bars, ending 29 Sep, `Buy` fired 5 times, most recently {d.day} {d.strftime('%b')}."
    assert v.seconds < 1.5


@quickjs
def test_THE_RUN_a_clean_line_is_checked_for_lookahead():
    v = dsv.verify_js(LOOKAHEAD_FREE, "close minus open", {"sym": "AAPL", "tf": "D"}, bars=BARS)
    assert v.ok and v.facts["lookahead_checked"]


@quickjs
def test_THE_RUN_a_script_reading_bar_count_is_not_rerun():
    v = dsv.verify_js(PEEK, "x", {"sym": "AAPL", "tf": "D"}, bars=BARS)
    assert v.ran and not v.facts["lookahead_checked"]


# --------------------------------------------------------------------------------------------- the JS lane's turn

def _msg(sjs, answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        return _msg(sjs, seen["answers"].pop(0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    return seen


def _turn(message="buy signal when price breaks out"):
    from api.services import script_js_conversation as sjs
    return sjs.js_turn(message, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[],
                       revision=0, contract_id="uct.authoring.patch/1")


@quickjs
def test_THE_TURN_a_finding_gets_one_targeted_repair_and_the_fix_ships_verified(model):
    model["answers"] += [{"disposition": "script", "name": "B", "source": NEVER, "reply": "Marks breakouts."},
                         {"disposition": "script", "name": "B", "source": SOMETIMES, "reply": "Marks breakouts."}]
    r = _turn()
    assert r["ok"] and len(model["messages"]) == 2
    assert "[js:verify]" in model["messages"][1][-1]["content"][0]["content"]
    assert r["script"]["source"] == SOMETIMES and r["verified"]["ok"] and "fired 5 times" in r["verified"]["line"]
    assert "fired 5 times" not in r["reply"]           # (2026-12-23) a routine count rides on the answer only (`door_reply_lines`)


@quickjs
def test_THE_TURN_without_room_it_ships_with_the_honest_line(model, monkeypatch):
    from api.services import definition_conversation as dconv
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: False)
    # (2026-12-21) a marker that never fired is repaired whenever a call fits (`SHOWS_NOTHING_CODES`): no room is no call
    monkeypatch.setattr(dconv, "another_call_fits", lambda *_, **__: False)
    model["answers"].append({"disposition": "script", "name": "B", "source": NEVER, "reply": "Marks breakouts."})
    r = _turn()
    assert r["ok"] and len(model["messages"]) == 1
    assert "UCT's check on the AAPL daily chart: Buy never fired." in r["reply"]   # (2026-12-23) plain: no backticks
    assert r["verified"]["findings"] == ["never-fires"]


@quickjs
def test_THE_TURN_a_repair_that_still_fails_ships_with_the_honest_line(model):
    model["answers"] += [{"disposition": "script", "name": "B", "source": NEVER, "reply": "Marks breakouts."},
                         {"disposition": "script", "name": "B", "source": NEVER + " ", "reply": "Marks breakouts."}]
    r = _turn()
    assert r["ok"] and len(model["messages"]) == 2 and "never fired" in r["reply"]


@quickjs
def test_THE_TURN_mutant_the_turn_without_the_check_never_repairs(model, monkeypatch):
    monkeypatch.setattr(dsv, "run_checks", lambda *a, **k: [])
    monkeypatch.setattr(dsv, "js_checks", lambda *a, **k: [])     # (2026-12-13) the JavaScript lane's checks, all of them
    model["answers"].append({"disposition": "script", "name": "B", "source": NEVER, "reply": "Marks breakouts."})
    r = _turn()
    assert len(model["messages"]) == 1 and "never fired" not in r["reply"]


def test_the_engine_process_gets_the_windows_system_root(monkeypatch):
    """(2026-12-10) node started with only PATH and NODE_ENV aborts on Windows (exit 134: no SYSTEMROOT), so the door's
    self-verify never ran on a Windows rig and the rig measured a door production does not run. The child keeps the
    environment it may have (PATH, NODE_ENV) plus the OS's own system root when there is one; nothing else."""
    import subprocess as _sp
    from api.services import door_verify_engine as dve
    seen = {}

    def fake_run(cmd, **kw):
        seen.update(kw.get("env") or {})
        return _sp.CompletedProcess(cmd, 0, stdout='{"ok": false}', stderr="")
    monkeypatch.setattr(dve, "node", lambda: "node")
    monkeypatch.setattr(dve.subprocess, "run", fake_run)
    monkeypatch.setenv("SYSTEMROOT", r"C:\Windows")
    monkeypatch.setenv("SOME_SECRET_TOKEN", "x")
    dve.run({"lane": "pine"})
    assert seen.get("SYSTEMROOT") == r"C:\Windows" and seen.get("NODE_ENV") == "production"
    assert "SOME_SECRET_TOKEN" not in seen                                   # still nothing else from the parent
    monkeypatch.delenv("SYSTEMROOT")
    seen.clear()
    dve.run({"lane": "pine"})
    assert "SYSTEMROOT" not in seen                                           # CONTROL: none where there is none


# ── (2026-12-12, set A breadth-005 / -010 / -024 / -030) a UCT series that starts inside the chart's history ─────────
NH_NL = {"ops": [{"op": "create", "outputs": [{"tree": {"type": "op", "name": "/", "args": [
    {"type": "sym", "value": "UCTNH", "args": []}, {"type": "sym", "value": "UCTNL", "args": []}]}}]}]}


@pytest.mark.parametrize("first, today, says", [
    ({"new_highs": "2026-03-05"}, (2026, 12, 12), "5 Mar 2026"),
    ({"new_highs": "2019-03-05"}, (2026, 12, 12), None),          # a long record is not worth a sentence
    ({}, (2026, 12, 12), None)])                                  # not readable: nothing is claimed
def test_where_a_short_series_starts_is_said(monkeypatch, first, today, says):
    import datetime as dt
    monkeypatch.setattr(dsv, "published_from", lambda metric: next(iter(first.values()), None))
    line = dsv.data_start_line(NH_NL, dt.date(*today))
    assert (line is None) if says is None else (line == f"UCT's data for this starts on {says}, so it draws nothing before then.")
    assert dsv.data_start_line('//@version=6\nplot(request.security("UCTNH", "D", close))', dt.date(*today)) == line


def test_CONTROL_a_build_of_the_charts_own_prices_says_nothing_of_it(monkeypatch):
    monkeypatch.setattr(dsv, "published_from", lambda metric: "2026-03-05")
    assert dsv.data_start_line({"ops": [{"op": "create", "outputs": [{"tree": {"type": "series", "name": "close"}}]}]}) is None
    assert dsv.data_start_line("// UCT's own VWAP\nplot(ta.vwap)") is None


def test_a_build_that_also_reads_a_longer_series_says_which_choice_is_short(monkeypatch):
    """(2026-12-18, dev set L030 / L031) a build whose default is the whole market (`US:A200`, years of history) and
    that only OFFERS UCT's own universe as a setting was told "UCT's data for this starts on 20 Mar 2026, so it draws
    nothing before then": false for what the member sees first. The short start is said OF THE SERIES THAT HAS IT."""
    import datetime as dt
    monkeypatch.setattr(dsv, "published_from", lambda metric: "2026-03-20")
    src = ("indicator({ data: ['US:A200', 'NYSE:A200', 'NASDAQ:A200', 'UCTA200'], compute(bar) {\n"
           "  const ids = { US: 'US:A200', 'UCT universe': 'UCTA200' }; return { x: bar.data(ids[bar.input.uni] ?? 'US:A200') } } })")
    line = dsv.data_start_line(src, dt.date(2026, 12, 18))
    assert line == ("UCT's data for this starts on 20 Mar 2026 for its own % of Stocks Above 200-Day MA only: that choice draws nothing before then, "
                    "and the others go back further.")
    from api.services import reply_claims
    assert reply_claims.DOOR_LINE.search(line)                      # still one of the door's own lines
    # CONTROL: the same build without the longer series keeps the plain sentence
    plain = dsv.data_start_line("indicator({ data: ['UCTA200'], compute(bar) { return { x: bar.data('UCTA200') } } })", dt.date(2026, 12, 18))
    assert plain == "UCT's data for this starts on 20 Mar 2026, so it draws nothing before then."


def test_every_line_uct_adds_is_known_as_ucts_own(monkeypatch):
    """A line the reply code does not know as UCT's is judged, moved and trimmed as the assistant's."""
    from api.services import pine_authoring, reply_claims
    monkeypatch.setattr(dsv, "published_from", lambda metric: "2026-03-05")
    facts = {"sym": "AAPL", "tf": "5", "bars": 400}
    event = {"label": "Buy", "count": 3, "last": "3 Dec"}
    lines = [dsv.verified_line({**facts, "events": [event]}), dsv.verified_line({**facts, "events": [{**event, "count": 0, "last": None}]}),
             dsv.verified_line({**facts, "events": [], "blank": ["Longest recovery"]}), dsv.verified_line({**facts, "quiet": "`A` did not fire"}),
             dsv.data_start_line(NH_NL), pine_authoring.UNCHECKED_LINE, dsv.SELF_CHECK_UNFINISHED_LINE]
    assert [x for x in lines if not (x and reply_claims.DOOR_LINE.search(x))] == []


# ── (2026-12-12, set A ambiguous_clarify-003: the only signal was a year back, and the chart looked empty) ────────────────
@pytest.mark.parametrize("tf, backs, says", [
    ("D", [(1, 243)], "; scroll back on the chart to see it."), ("D", [(3, 126)], "; scroll back on the chart to see them."),
    ("D", [(3, 125)], None), ("60", [(4, 65)], "; scroll back on the chart to see them."), ("60", [(4, 64)], None),
    ("D", [(2, 200), (5, 3)], None),                                             # one of them is in view
    # (2026-12-24, `door_said_once`) the mark that never fired is said after the one that did, and after the scroll-back
    ("D", [(2, 200), (0, None)], "; scroll back on the chart to see them; `S1` has not fired."), ("240", [(1, 999)], None)])
def test_a_signal_further_back_than_the_chart_first_shows_says_so(tf, backs, says):
    events = [{"label": f"S{i}", "count": n, "last": "1 Dec" if n else None, **({"back": b} if n else {})} for i, (n, b) in enumerate(backs)]
    with pytest.MonkeyPatch.context() as mp:      # the line's own clause; a far kind beside one in view: `door_far_marks`
        mp.setenv("DOOR_FAR_MARK_SAID", "off")
        line = dsv.verified_line({"sym": "AAPL", "tf": tf, "bars": 1499, "events": events})
    assert (says in line) if says else ("croll back" not in line), line


def test_the_first_view_is_the_charts_own():
    """The table is the chart's (`DEFAULT_VISIBLE_BARS`), so a change there is a red test here, not a wrong sentence."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "components" / "StockChart.jsx").read_text(encoding="utf-8")
    table = src[src.index("const DEFAULT_VISIBLE_BARS = {"):]
    chart = {k: int(v) for k, v in re.findall(r"'(\w+)':\s*(\d+)", table[:table.index("}")])}
    assert {k: v for k, v in dsv.FIRST_VIEW_BARS.items() if k != "D"} == {k: v for k, v in chart.items() if k != "D"}


def test_the_run_says_how_far_back_the_last_one_is():
    bars = [{"t": 20260105 + i, "c": 1.0} for i in range(5)]
    event = dsv._facts("AAPL", "D", bars, {"outputs": {"hit": {"type": "marker", "label": "Hit"}}}, {"hit": [0, 1, 0, 0, 0]}, False)["events"][0]
    assert event["back"] == 3


# ⭐⭐ (2026-12-16, capability set: 12 backtest and study replies never gave the numbers the member asked for)
def _bars_for_results(n=400):
    import random
    rnd, rows, p = random.Random(3), [], 100.0
    for i in range(n):
        o = p; c = max(1.0, o + rnd.gauss(0.05, 1.2))
        rows.append({"t": 1600000000 + i * 86400, "o": o, "h": max(o, c) + abs(rnd.gauss(0, .5)),
                     "l": min(o, c) - abs(rnd.gauss(0, .5)), "c": c, "v": 1000})
        p = c
    return rows


def test_a_results_tables_numbers_are_read_off_the_run_and_said():
    import json
    from pathlib import Path
    from api.services import script_server_lane as ssl
    examples = json.loads((Path(ssl.__file__).resolve().parents[1] / "data" / "js_capability_examples.json").read_text("utf-8"))
    src = next(e['source'] for e in examples['programs'] if "bar.trade" in e['source'])
    full = ssl.run(src, _bars_for_results())
    tables = full["drawings"]["tables"]
    assert tables and all(len(pair) == 2 for pair in tables[0])
    rows = dsv.result_rows(full["drawings"])
    assert len(rows) >= 2 and all(any(ch.isdigit() for ch in v) for _, v in rows)
    said = dsv.verified_line({"sym": "AAPL", "tf": "D", "bars": 400, "results": rows,
                              "events": [{"label": "Entry", "count": 9, "last": "3 Dec"}]})
    assert said.startswith("On the last 400 daily bars, the table reads ")
    assert f"{rows[0][0]} {rows[0][1]}" in said and said.endswith("; `Entry` fired 9 times, most recently 3 Dec.")
    from api.services import reply_claims
    assert reply_claims.DOOR_LINE.search(said)                              # UCT's own words: never judged as the assistant's


def test_a_dashboard_of_readings_is_not_a_results_table_and_other_shapes_are_left_out():
    from api.services import script_server_lane as ssl
    cell = lambda r, c, t: {"row": r, "col": c, "props": {"text": t}}
    dash = [{"kind": "table", "cells": [cell(0, 0, "RSI"), cell(0, 1, "55.2"), cell(1, 0, "ADX"), cell(1, 1, "21")]}]
    assert ssl.table_reads(dash) == [[["RSI", "55.2"], ["ADX", "21"]]]
    assert dsv.result_rows({"tables": ssl.table_reads(dash)}) == []
    wide = [{"kind": "table", "cells": [cell(0, 0, "Trades"), cell(0, 1, "5"), cell(0, 2, "x")]}]
    assert ssl.table_reads(wide) == []
    head = [{"kind": "table", "cells": [cell(0, 0, "Backtest"), cell(0, 1, "Value"), cell(1, 0, "Trades"), cell(1, 1, "11"),
                                        cell(2, 0, "Win rate:"), cell(2, 1, "54.5%")]}]
    assert dsv.result_rows({"tables": ssl.table_reads(head)}) == [["Trades", "11"], ["Win rate", "54.5%"]]
    assert dsv.verified_line({"sym": "A", "tf": "D", "bars": 260, "events": [], "results": [["Trades", "11"], ["Win rate", "54.5%"]]}) \
        == "On the last 260 daily bars, the table reads Trades 11 and Win rate 54.5%."
    assert dsv.result_rows(None) == [] and ssl.table_reads("x") == []


def test_a_results_table_over_a_capped_run_is_pointed_to_and_its_numbers_are_not_said():
    """(2026-12-16, capability J004) The chart runs a script over every bar it has loaded (163 signals); the check runs the
    newest 1,500 (14 signals). The reply said the check's numbers under a table reading different ones."""
    from api.services import reply_claims
    rows = [["Trades", "29"], ["Win rate", "34.8%"], ["Profit factor", "1.76"]]
    ev = [{"label": "Entry", "count": 9, "last": "3 Dec"}]
    capped = dsv.verified_line({"sym": "A", "tf": "D", "bars": dsv.CONFIRM_CAP["D"] - 1, "events": ev, "results": rows})
    assert capped == ("On the chart: the table gives Trades, Win rate and Profit factor, counted over every bar the indicator is "
                      "calculated on. On the last 1499 daily bars, the newest `Entry` is on 3 Dec.")
    # (2026-12-17) beside the table's totals, this run's own count is not a second total
    assert "fired 9 times" not in capped
    assert "29" not in capped and "34.8" not in capped
    from api.services import reply_voice
    assert all(reply_claims.DOOR_LINE.search(x.strip()) for x in reply_voice.sentences(capped))
    whole = dsv.verified_line({"sym": "A", "tf": "D", "bars": 700, "events": [], "results": rows})
    assert whole == "On the last 700 daily bars, the table reads Trades 29, Win rate 34.8% and Profit factor 1.76."


def test_an_intraday_runs_table_numbers_are_never_said_as_the_tables():
    """(2026-12-21, capability N535) The store held 4,019 five-minute bars and the chart calculated 5,000: "the table reads
    Trades 104" stood over a table reading 128. An intraday run is never known to be the chart's whole window."""
    from api.services import reply_claims, reply_voice
    rows = [["Trades", "104"], ["Win rate", "33.65%"], ["Max drawdown", "4.03%"]]
    ev = [{"label": "Long entry", "count": 46, "last": "11 Dec"}, {"label": "Short entry", "count": 59, "last": "11 Dec"}]
    for tf in ("1", "5", "15", "30", "60", "240"):
        said = dsv.verified_line({"sym": "SPY", "tf": tf, "bars": 4019, "to": "2026-12-11", "events": ev, "results": rows})
        assert said.startswith("On the chart: the table gives Trades, Win rate and Max drawdown, counted over every bar "
                               "the indicator is calculated on."), (tf, said)
        assert "104" not in said and "33.65" not in said and "the table reads" not in said
        assert "fired 46 times" not in said and "fired 59 times" not in said       # this run's count is no second total
        assert "the newest `Long entry` is on 11 Dec" in said and "4019" in said    # the window is named where a date is
        assert all(reply_claims.DOOR_LINE.search(x.strip()) for x in reply_voice.sentences(said))
    assert not dsv.read_whole_history("5", 30) and not dsv.read_whole_history("5", dsv.CONFIRM_INTRADAY_CAP)
    # CONTROL: a daily, weekly or monthly listing shorter than its cap is the chart's whole history, and its numbers are said
    for tf, n in (("D", 700), ("W", 300), ("M", 100), ("d", 700)):
        assert dsv.read_whole_history(tf, n)
        few = [{"label": "Long entry", "count": 4, "last": "11 Dec"}]
        whole = dsv.verified_line({"sym": "A", "tf": tf, "bars": n, "events": few, "results": rows})
        assert "the table reads Trades 104, Win rate 33.65% and Max drawdown 4.03%" in whole and "fired 4 times" in whole
    assert not dsv.read_whole_history("D", dsv.CONFIRM_CAP["D"] - 1) and not dsv.read_whole_history("W", dsv.CONFIRM_CAP["W"])


def test_a_drawing_only_build_whose_newest_drawing_is_off_the_first_view_says_where_it_is():
    """(2026-12-16, capability J001) labels by a rule that rarely fires: none in the months first shown, and no word of it."""
    from api.services import reply_claims, script_server_lane as ssl
    assert ssl.newest_placed([{"kind": "label", "props": {"x": 40, "y": 1}}, {"kind": "box", "props": {"left": 10, "right": 90}},
                              {"kind": "table", "props": {}}]) == {"kind": "box", "x": 90}
    assert ssl.newest_placed([{"kind": "line", "props": {"x1": 3, "x2": 9, "extend": "right"}}]) == {"kind": "line", "x": None}
    assert ssl.newest_placed([{"kind": "table", "props": {}}]) is None
    import datetime as dt
    bars = [{"t": int((dt.date(2024, 1, 1) + dt.timedelta(days=i)).strftime("%Y%m%d"))} for i in range(400)]
    far = dsv.drawn_fact({"newest": {"kind": "label", "x": 100}}, bars)
    assert far == {"word": "label", "last": "10 Apr 2024", "back": 299}
    said = dsv.verified_line({"sym": "A", "tf": "D", "bars": 400, "events": [], "drawn": far})
    assert said == "On the last 400 daily bars, the newest label it drew is on 10 Apr 2024; scroll back on the chart to see it."
    assert reply_claims.DOOR_LINE.search(said)
    near = dsv.drawn_fact({"newest": {"kind": "label", "x": 390}}, bars)
    assert dsv.verified_line({"sym": "A", "tf": "D", "bars": 400, "events": [], "drawn": near}) is None      # on screen: nothing to say
    assert dsv.drawn_fact({"newest": {"kind": "line", "x": None}}, bars) is None
    # a drawing placed ahead of the last bar is on the newest bar for this purpose
    assert dsv.drawn_fact({"newest": {"kind": "box", "x": 430}}, bars)["back"] == 0


def test_a_count_sentence_names_the_day_its_bars_end():
    """(2026-12-16, capability K002 / K025: graded FAIL on this line alone) "most recently 27 Nov" under a chart whose
    newest signal is on 10 Dec read as a false claim, because the run's bars ended on 27 Nov and the line did not say so."""
    facts = {"sym": "AAPL", "tf": "D", "bars": 1499, "from": "2020-12-11", "to": "2026-11-27", "lines": 0,
             "events": [{"key": "up", "label": "Flip to uptrend", "count": 66, "last": "27 Nov", "back": 0}]}
    line = dsv.verified_line(facts)
    assert line == "On the last 1499 daily bars, ending 27 Nov, `Flip to uptrend` fired 66 times, most recently 27 Nov."
    # UCT's own line is still known as UCT's (never judged or trimmed as the assistant's)
    from api.services import reply_claims
    assert reply_claims.DOOR_LINE.search(line)
    # a run that cannot say when it ended says what it said before
    assert dsv.verified_line({**facts, "to": ""}) == "On the last 1499 daily bars, `Flip to uptrend` fired 66 times, most recently 27 Nov."


def test_one_marker_silent_beside_markers_that_fire_is_said_by_its_name():
    """(2026-12-20, headline set d strategy-D004) entries and exits marked dozens of times and the stop-out marker the reply
    described never drawn: that one marker is a part not working. Too few sibling fires, or a background, says nothing."""
    meta = {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Entry"},
                                         "stop": {"type": "marker", "label": "Stop-out"},
                                         "bg": {"type": "background", "label": "In trade"}}}
    buy = [1 if i % 10 == 0 else None for i in range(N)]                      # 12 fires
    found = dsv.check_events(meta, {"buy": buy, "stop": [None] * N, "bg": [0] * N}, EVENTS)
    assert [(f.code, f.key) for f in found] == [("never-fires", "stop")] and "`Stop-out` never fired" in found[0].sentence
    few = [1 if i % 40 == 0 else None for i in range(N)]                      # 3 fires: a rare signal set, not judged
    assert dsv.check_events(meta, {"buy": few, "stop": [None] * N, "bg": [0] * N}, EVENTS) == []
    assert dsv.check_events(meta, {"buy": buy, "stop": [None] * 30, "bg": [0] * N}, EVENTS) == []   # too short to judge


def test_a_row_of_dots_that_says_its_state_in_its_colour_is_not_a_flat_line():
    # (2026-12-30, canary multi_part-002) the asked squeeze dots sit on zero and turn red or grey
    flat = {"a": [0.0] * N}
    assert dsv.check_plots(LINE_META, {**flat, "a__color": [float(i % 2) for i in range(N)]}, NO) == []
    assert codes(dsv.check_plots(LINE_META, {**flat, "a__color": [1.0] * N}, NO)) == ["plots-flat"]
