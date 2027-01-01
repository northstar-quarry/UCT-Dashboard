"""Every program is run before it is said, whatever it reads (`door_program_probe`)."""
from __future__ import annotations

import pytest

from api.services import door_program_probe as probe
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl

pytestmark = pytest.mark.skipif(not ssl.available(), reason="QuickJS absent")


def program(body, outputs="v: { type: 'value', label: 'V' }", inputs="", data="", symbols="", timeframes=""):
    return (f"indicator({{\n  name: 'T', pane: 'price', inputs: {{ {inputs} }}, data: [{data}], symbols: [{symbols}], "
            f"timeframes: [{timeframes}],\n  outputs: {{ {outputs} }},\n  compute(bar) {{\n    {body}\n  }},\n}})\n")


MARK = "beat: { type: 'marker', label: 'Gap up', shape: 'triangleup' }, missed: { type: 'marker', label: 'Gap down' }"
#: an undeclared colour on a marker that only an earnings gap down draws (stats_table-007 of the h60 run, in small)
ON_A_REPORT = program("const e = bar.earnings(); const hit = e.reported && e.gap !== null;"
                      " return { beat: hit && e.gap > 0, missed: hit && e.gap < 0 ? { value: true, color: '#ef5350' } : false }",
                      outputs=MARK, data=f"'{probe.EARNINGS}'")


def test_THE_CASE_a_marker_only_an_earnings_gap_draws_is_found_out():
    assert sjs.program_check(ON_A_REPORT) == (None, None)        # the smooth bars have no report and no gap
    assert "missed" in probe.stop(ON_A_REPORT)


def test_CONTROL_the_same_program_declared_right_passes():
    good = ON_A_REPORT.replace("{ value: true, color: '#ef5350' }", "true")
    assert probe.stop(good) is None


@pytest.mark.parametrize("skipped", ["declares-reads", "supply-missing", "error"])
def test_THE_CHECK_a_build_that_could_not_be_run_is_said_to_stop_and_mended_with_no_call(monkeypatch, skipped):
    monkeypatch.setattr(dsv, "_bounded", lambda *_a: dsv.Verdict(skipped=skipped))
    v = dsv.verify_js(ON_A_REPORT, "mark each earnings gap", {"sym": "AAPL", "tf": "D"})
    assert v.ran and [f.code for f in v.findings] == ["runtime-error"]
    said = dsv.runtime_error_said(v.findings)
    assert "missed" in said and "<input>" not in said
    mended = sjs.mend_bar_color(ON_A_REPORT, said)               # the mend that costs no call, which never met it
    assert mended and probe.stop(mended) is None


def test_a_clean_run_on_the_charts_bars_keeps_its_facts_and_a_stop_there_stands():
    clean = dsv.Verdict(ran=True, facts={"tf": "D"})
    got = probe.with_stop(clean, ON_A_REPORT)
    assert got.facts == {"tf": "D"} and "on other bars or settings" in got.findings[0].sentence
    stopped = dsv.Verdict(ran=True, findings=[dsv.Finding("runtime-error", "", "it stops")])
    assert [f.sentence for f in probe.with_stop(stopped, ON_A_REPORT).findings] == ["it stops"]


def test_a_program_on_another_symbol_or_timeframe_is_run_never_only_compiled():
    for kw, read in (({"symbols": "'SPY'"}, "bar.symbol('SPY', 'close')"), ({"timeframes": "'W'"}, "bar.tf('W', 'close')"),
                     ({"timeframes": "'60'"}, "bar.intrabars('60', 'close').length")):
        assert probe.stop(program(f"return {{ v: {read} }}", **kw)) is None, read
        why = probe.stop(program(f"const x = {read}; if (bar.isLast && x) nothing_here(x); return {{ v: 1 }}", **kw))
        assert why and "nothing_here" in why, read


def test_a_blank_read_is_met_and_so_is_a_value():
    blank = program("return { v: bar.data('EV-FMP-D0').toFixed(2).length }", data="'EV-FMP-D0'")
    assert probe.stop(blank)


def test_a_switch_turned_is_run_too_and_named():
    src = program("if (bar.input.extra) gone(); return { v: bar.close }",
                  inputs="extra: { type: 'bool', default: false, label: 'Extra' }")
    why = probe.stop(src)
    assert "gone" in why and "with these settings changed: extra" in why


def test_turned_moves_a_switch_and_a_menu_and_nothing_else():
    assert probe.turned({"a": {"type": "bool", "default": True}, "m": {"type": "choice", "default": "x", "options": ["x", "y"]},
                         "p": {"type": "choice", "default": "q", "options": [["p", "P"], ["q", "Q"]]},
                         "n": {"type": "int", "default": 3}, "one": {"type": "choice", "default": "x", "options": ["x"]}}) == {
        "a": False, "m": "y", "p": "p"}


def test_only_a_stop_the_program_caused_is_said(monkeypatch):
    def refuse(guard):
        def run(*_a, **_k):
            raise ssl.ScriptRefused(guard, "said")
        return run
    src = program("return { v: bar.close }")
    for guard in ("script:object-cap", "script:steps", "script:timeframe"):
        monkeypatch.setattr(ssl, "run", refuse(guard))
        assert probe.stop(src) is None, guard
    monkeypatch.setattr(ssl, "run", refuse("script:object"))
    assert probe.stop(src) == "said"


def test_it_never_stops_a_turn_and_can_be_switched_off(monkeypatch):
    monkeypatch.setattr(ssl, "run", lambda *_a, **_k: 1 / 0)
    assert probe.stop(program("return { v: bar.close }")) is None
    monkeypatch.undo()
    monkeypatch.setenv(probe.ENV, "0")
    assert probe.stop(ON_A_REPORT) is None


def test_the_made_bars_hold_what_programs_wait_for():
    rows = probe.bars()
    assert rows == probe.bars() and len(rows) == probe.BARS
    assert all(r["l"] <= min(r["o"], r["c"]) and r["h"] >= max(r["o"], r["c"]) for r in rows)
    gaps = [b["o"] / a["c"] - 1 for a, b in zip(rows, rows[1:])]
    assert max(gaps) > 0.05 and min(gaps) < -0.04
    assert any(r["o"] == r["c"] for r in rows) and {(r["t"] // 86_400_000 + 4) % 7 for r in rows} == {1, 2, 3, 4, 5}
    days = probe.columns([probe.EARNINGS], len(rows))[probe.EARNINGS]
    on = [j for j, d in enumerate(days) if d == 0]
    assert len(on) >= 5 and max(gaps[j - 1] for j in on) > 0.05 and min(gaps[j - 1] for j in on) < -0.05


NOT_READY = "I couldn't test this one on your chart's bars, because the data it reads was not ready for the test, so check that it draws."


@pytest.mark.parametrize("line, why", [
    (NOT_READY, "the data it reads was not ready for the test"),
    ("I couldn't test this one on your chart's bars, because UCT had no NYSE new highs data in hand for the test.",
     "UCT had no NYSE new highs data in hand for the test"),
    (dsv.SELF_CHECK_UNFINISHED_LINE, "that check did not finish in time")])
def test_THE_LINE_a_build_that_ran_here_is_said_to_run_never_handed_to_the_member_to_check(monkeypatch, line, why):
    from api.services import door_reply_lines, reply_claims
    good = ON_A_REPORT.replace("{ value: true, color: '#ef5350' }", "true")
    monkeypatch.setattr(dsv, "_bounded", lambda *_a: dsv.Verdict(skipped="supply-missing"))
    v = dsv.verify_js(good, "mark each earnings gap", {"sym": "AAPL", "tf": "D"})
    assert not v.ran and v.facts[probe.SAMPLED] is True
    got = probe.said(line, v)
    assert got.startswith("UCT's check ran this on sample bars without an error") and got.endswith(f": {why}.")
    assert reply_claims.DOOR_LINE.match(got) and door_reply_lines.kind_of(got) == (door_reply_lines.KNOW, "untested")
    assert probe.said(line, dsv.Verdict(skipped="supply-missing")) == line          # it did not run here: as it was


def test_a_line_about_what_the_symbol_has_none_of_stands():
    v = dsv.Verdict(skipped="supply-missing", facts={probe.SAMPLED: True})
    none = ("I couldn't test this one on your chart's bars. SPY has no earnings, so what this builds from them stays empty on this "
            "chart; try it on a company.")
    assert probe.said(none, v) == none and probe.said(None, v) is None
