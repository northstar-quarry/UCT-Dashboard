"""(2027-01-01, a third blind set of forty) A question about the chart is answered with the numbers of the run, a figure that
can be worked out is added and never only offered, and six smaller things the same set showed."""
import datetime as dt
import json

import pytest

from api.services import (door_build_rules as rules, door_fill_slivers, door_run_reading as rr, door_self_verify as dsv,
                          door_ticker_names, script_js_conversation as sj, script_reply, script_server_lane as ssl)

CHART = {"sym": "AAPL", "tf": "D"}


def _bars(n=300):
    day, out = dt.date(2025, 1, 1), []
    while len(out) < n:
        if day.weekday() < 5:
            i = len(out)
            c = 100 + (i % 40) + i / 50
            out.append({"t": int(dt.datetime(day.year, day.month, day.day, tzinfo=dt.timezone.utc).timestamp()), "o": c - 0.5, "h": c + 1, "l": c - 1, "c": c, "v": 1000 + i})
        day += dt.timedelta(days=1)
    return out


STATES = """indicator({ name: 'Mood', pane: 'price', outputs: {
  m: { type: 'value', legend: true, label: 'Mood', names: { 1: 'Calm', 2: 'Rough' } } },
  compute(bar) {
    const m = bar.index % 4 === 0 ? 2 : 1
    if (bar.index === 100) bar.label('a', bar.index, bar.high, 'Kept 40%', { tooltip: 'Best of 7' })
    if (bar.isLast) bar.table('t', null, [['Name', 'Points', 'Share'], ['AAA', '+1.20', '30%'], ['BBB', '-3.40', '70%']])
    return { m } } })"""


@pytest.fixture
def verdict():
    got = dsv.verify_js(STATES, "how much of the last year was Rough?", CHART, bars=_bars())
    assert got.ran, got.skipped
    return got


def test_a_run_says_its_states_its_labels_and_every_table(verdict):
    said = rr.of(verdict)
    assert "over the newest 252 bars: Calm 189 (75.0%), Rough 63 (25.0%)" in said
    assert "Name | Points | Share // AAA | +1.20 | 30% // BBB | -3.40 | 70%" in said
    assert '"Kept 40% Best of 7" on' in said and "2025" in said


def test_a_line_says_where_it_starts_and_its_extremes():
    src = ("indicator({ outputs: { a: { type: 'line', label: 'Average' } }, compute(bar) { return { a: bar.ta.sma('close', 50) } } })")
    got = dsv.verify_js(src, "which bar does it start on?", CHART, bars=_bars())
    assert "Average: first value on bar 50 of" in rr.of(got) and "highest" in rr.of(got)


def test_a_run_without_its_data_says_nothing(verdict):
    verdict.facts = {**verdict.facts, "unread": ["UCT_EPS"]}
    assert rr.of(verdict) == "" and rr.notes("how many?", verdict) == ""
    verdict.facts = {**{k: v for k, v in verdict.facts.items() if k != "unread"}, "made_up": ["headlines"]}
    assert rr.of(verdict) == ""


def test_only_what_rides_on_the_answer_is_what_rode_before(verdict):
    assert "reading" not in json.dumps(dsv.public_facts(verdict))


@pytest.mark.parametrize("ask,wants", [
    ("how much of the year was it Rough?", True), ("which of them lags the most", True), ("backtest it and report the win rate", True),
    ("does it hold its jump?", True), ("can you make it red?", False), ("add the 50 day average", False), ("", False)])
def test_which_asks_want_a_figure(ask, wants):
    assert rr.asks(ask) is wants


def test_the_reply_check_is_handed_the_run_for_a_question_and_for_nothing_else(verdict):
    block = rr.notes("how much of the last year was Rough?", verdict)
    assert "Rough 63 (25.0%)" in block and "FIRST SENTENCE" in block
    assert rr.notes("make the line thicker", verdict) == ""


def test_off_says_nothing(verdict, monkeypatch):
    monkeypatch.setenv(rr.ENV, "off")
    assert rr.notes("how many?", verdict) == "" and not rr.withheld("how many?", "I haven't counted that. I can add a count.")


@pytest.mark.parametrize("reply,held", [
    ("I haven't counted that, so I can't give you the figure. I can add a legend reading with the count.", True),
    ("Rough held on 63 of the last 252 bars, a quarter of the year.", False),
    ("It does not repaint. Want me to add an alert?", False)])
def test_a_figure_that_was_only_offered(reply, held):
    assert rr.withheld("how much of the last year was Rough?", reply) is held


def test_a_question_reads_the_whole_run(monkeypatch, verdict):
    monkeypatch.setattr(sj.door_self_verify, "verify_js", lambda *a, **k: verdict)
    block = sj.run_facts_block("how much of the last year was Rough?", {"source": STATES}, CHART)
    assert "Rough 63 (25.0%)" in block and "never only offered" in block


class _Usage:
    input_tokens = output_tokens = cache_read_input_tokens = cache_creation_input_tokens = 1


def _turn(monkeypatch, answers, message, prior, **more):
    seen, notes = [], []

    def call(messages):
        seen.append(json.dumps(messages))
        a = answers[min(len(seen), len(answers)) - 1]
        block = type("B", (), {"type": "tool_use", "id": "t1", "name": sj.TOOL_NAME, "input": a})()
        return type("M", (), {"content": [block], "usage": _Usage(), "stop_reason": "tool_use", "model": "m"})(), 1, 1
    real = dsv.verify_js
    monkeypatch.setattr(sj, "_call_model", call)
    monkeypatch.setattr(sj.door_self_verify, "verify_js", lambda s, m, c, **k: real(s, m, c, bars=_bars()))
    monkeypatch.setattr(sj.cost_guard, "may_member_spend", lambda *_a, **_k: True)
    monkeypatch.setattr(sj.cost_guard, "record", lambda *_a, **_k: 0.0)
    monkeypatch.setattr(sj.dc, "spend_for", lambda *_a, **_k: 0.0)
    monkeypatch.setattr(sj.dc, "_record_spend", lambda *_a, **_k: None)
    monkeypatch.setenv("DOOR_REVIEW", "off")

    def checked(*a, **k):
        notes.append(k.get("notes") or "")
        return {"reply": "", "usd": 0.0, "input": 0, "output": 0}
    monkeypatch.setattr(script_reply, "checked_reply", checked)
    trace = {}
    out = sj.js_turn(message, user_id="u", chart=CHART, cap_usd=5.0, calls=[], revision=1, contract_id="c", trace=trace, prior=prior, **more)
    return out, seen, notes, trace["js"]


def test_a_withheld_figure_is_sent_back_once_and_the_answer_gets_the_runs_number(monkeypatch):
    prior = {"source": STATES.replace("names: { 1: 'Calm', 2: 'Rough' }", "decimals: 0"), "name": "Mood"}
    out, seen, notes, trace = _turn(monkeypatch, [
        {"disposition": "answer", "reply": "I haven't counted that, so I can't say. I can add a legend reading with the count."},
        {"disposition": "script", "name": "Mood", "source": STATES, "reply": "The legend now names the mood of each bar."}],
        "how much of the last year was Rough?", prior)
    assert out["ok"] and trace.get("figure_withheld") and len(seen) == 2 and "js:answer-figure" in seen[1]
    assert trace.get(rr.TRACE) and any("Rough 63 (25.0%)" in n for n in notes)


FIVE = """indicator({ inputs: {
  t1: { type: 'symbol', default: 'MSFT', label: 'Ticker 1' }, t2: { type: 'symbol', default: 'COST', label: 'Ticker 2' } },
  outputs: { a: { type: 'line', label: 'Ticker 1 share' }, b: { type: 'line', label: 'Ticker 2 share' } },
  compute(bar) { return { a: bar.symbol(bar.input.t1, 'close'), b: bar.symbol(bar.input.t2, 'close') } } })"""


def test_a_line_of_a_ticker_setting_is_named_by_the_ticker():
    out = door_ticker_names.mended(FIVE)
    assert "label: 'MSFT share'" in out and "label: 'COST share'" in out
    assert "label: 'Ticker 1' }" in out                                    # the setting keeps its own name
    assert door_ticker_names.mended(FIVE, FIVE) == FIVE                     # an edit renames nothing the member has seen
    same = FIVE.replace("'COST'", "'MSFT'")
    assert door_ticker_names.mended(same) == same                          # two on one ticker cannot be told apart


def _fill(cond):
    return ("indicator({ pane: 'price', outputs: { m: { type: 'line' }, f: { type: 'fill', between: ['m', 'close'], label: 'Band' } },"
            " compute(bar) { return { m: bar.ta.sma('close', 10), f: " + cond + " ? '#22c55e55' : null } } })")


def test_a_fill_on_single_bars_is_found_and_one_on_stretches_is_not():
    for cond, codes in (("bar.index % 5 === 0", [door_fill_slivers.CODE]), ("bar.index % 10 < 5", []), ("true", [])):
        run = ssl.run(_fill(cond), _bars())
        got = door_fill_slivers.findings(run["meta"], run["columns"])
        assert [f.code for f in got] == codes, cond
    assert door_fill_slivers.CODE in dsv.MEMBER_FACTS
    assert "bar.line(" in door_fill_slivers.findings(*[ssl.run(_fill("bar.index % 5 === 0"), _bars())[k] for k in ("meta", "columns")])[0].detail


@pytest.mark.parametrize("rule,ask,other", [
    (rules.LEVEL_TEST_RULE, "it turns amber when it closes above the cloud", "plot the close above a cloud"),
    (rules.FOLLOWS_RULE, "which fund does it track more closely", "mark follow-through days"),
    (rules.ERASED_CASE_RULE, "erase the triangle when it fails", "remove the volume pane"),
    (rules.GAP_ZONE_RULE, "box the open gaps", "plot the rsi"),
    (rules.THICKNESS_RULE, "a rope that gets thicker with volume", "plot the rsi")])
def test_five_plain_words_are_read_as_traders_mean_them(rule, ask, other):
    assert rule in rules.js_gated_text(ask) and rule not in rules.js_gated_text(other)


def test_a_question_is_answered_from_as_much_history_as_the_chart_has(monkeypatch):
    """The year the check reads held 7 of a thing the member's own table counted 30 times."""
    deep = _bars(1200)
    monkeypatch.setattr(dsv, "read_bars", lambda *_a: deep[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda _s, _t, cap: deep[-cap:])
    src = ("indicator({ outputs: { c: { type: 'line', label: 'Close' } }, compute(bar) { const s = bar.state; "
           "if (bar.index % 40 === 0) s.n = (s.n ?? 0) + 1; "
           "if (bar.isLast) bar.table('t', null, [['Cases', String(s.n)], ['Kind', 'up']]); return { c: bar.close } } })")
    got = dsv.verify_js(src, "how many cases were there?", CHART)
    assert got.ran and "Cases | 30" in rr.of(got) and "1,200 bars" in rr.of(got)


def test_a_line_left_behind_a_switch_that_starts_off_is_not_an_empty_line():
    from api.services import door_selfcheck_followup as fu
    parts = [{"key": "a", "kind": "line", "values": 0, "ok": False}, {"key": "b", "kind": "line", "values": 0, "ok": False}]
    meta = {"meta": {"inputs": {"on": {"type": "bool", "default": False}}}}
    left = fu.without_switched_off(parts, meta, lambda on: {"columns": {"a": [1.0, 2.0], "b": [None, None]}})
    assert [p["key"] for p in left] == ["b"]
    assert fu.without_switched_off(parts, {"meta": {"inputs": {}}}, None) == parts


MONTHLY = ("indicator({ timeframes: ['M'], outputs: { m: { type: 'line', label: 'Monthly average' } }, compute(bar) { "
           "const a = bar.tfTa('M', 'sma', 'close', 20); "
           "if (bar.isLast) bar.table('t', null, [['Row', 'Average'], ['Monthly', a === null ? 'n/a' : a.toFixed(1)]]); return { m: a } } })")


def _monthly_supply(has_from):
    """The store's answer for the monthly average: no value before bar ``has_from`` of the 600 held."""
    def supply(rows):
        def read(_key):
            return {"v": [55.5 if 600 - len(rows) + i >= has_from and len(rows) > 300 else None for i in range(len(rows))]}
        return {"reads": {"symbols": [], "timeframes": ["M"], "read": read}}
    return lambda *_a: supply


def test_a_reading_that_only_needs_more_history_is_not_called_unread(monkeypatch):
    """A 20-month average has no value inside the first, year-long run; the longer run reads it, and its figure is the answer."""
    deep = _bars(600)
    monkeypatch.setattr(dsv, "read_bars", lambda *_a: deep[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda _s, _t, cap: deep[-cap:])
    monkeypatch.setattr(dsv, "js_supply", _monthly_supply(450))
    got = dsv.verify_js(MONTHLY, "what is the monthly average now?", CHART)
    assert got.ran and not got.facts.get("unread") and "Monthly | 55.5" in rr.of(got)
    monkeypatch.setattr(dsv, "js_supply", _monthly_supply(9999))
    never = dsv.verify_js(MONTHLY, "what is the monthly average now?", CHART)
    assert never.facts.get("unread") == ["M"] and rr.of(never) == ""


def test_a_read_is_unheld_only_when_no_run_had_a_value_of_it():
    empty = dsv.Unheld()
    empty.note("|M|a", "M", True)
    empty.note("|M|b", "M", True)
    empty.note("|M|a", "M", False)
    assert empty == {"M"}                              # the other monthly read is still blank
    empty.note("|M|b", "M", False)
    empty.note("|M|a", "M", True)                      # a shorter run made later takes nothing back
    assert empty == set()


def test_a_table_cell_that_needs_more_history_is_read_from_the_longer_run(monkeypatch):
    """(2027-01-02) nothing of the build is silent, so nothing else asked for the longer run: its table said "n/a" for the month."""
    source = ("indicator({ timeframes: ['M'], outputs: { c: { type: 'value', label: 'Close' } }, compute(bar) { const m = bar.tfTa('M', 'sma', 'close', 20); "
              "if (bar.isLast) bar.table('t', null, [['Frame', 'Average'], ['Month', m === null ? 'n/a' : m.toFixed(1)]]); return { c: bar.close } } })")
    deep = _bars(600)
    monkeypatch.setattr(dsv, "read_bars", lambda *_a: deep[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda _s, _t, cap: deep[-cap:])
    monkeypatch.setattr(dsv, "js_supply", _monthly_supply(450))
    got = dsv.verify_js(source, "add the month to the table", CHART)
    assert got.facts["bars"] == 600 and not got.facts.get("unread") and "Month | 55.5" in rr.of(got)


def test_two_runs_whose_tables_differ_do_not_agree():
    from api.services import door_chart_depth as dd
    a, b = ({"events": [], "last_values": [], "table_rows": [["Month", x]]} for x in ("n/a", "55.5"))
    assert dd.differs(dd.located(a, {}, 260), dd.located(b, {}, 260)) == ["table"]
    assert dd.differs(dd.located(a, {}, 260), dd.located(dict(a), {}, 260)) == []
