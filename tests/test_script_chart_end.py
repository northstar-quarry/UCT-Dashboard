"""⭐⭐ (2026-12-29) WHERE THE CHART ENDS, measured per output.

A script that reads ``bar.isLast`` or ``bar.count`` may do it only to draw (a table or a label on the newest bar), or an
output of it may depend on it. ⚰️ The text was the whole answer: a script that mentioned either was stamped ``repaints`` on
every output, and the alert lane refused all of them, the plain line beside a last-bar table included.

Now the run says whether it READ either (``meta.live``), and a second run of the same bars, SETTLED (no bar is the last,
the count is far ahead: how every one of these bars reads once newer bars have arrived), says which outputs change. An
output that is the same in both arms an alert; one that differs is refused by name at arming and never handed on at an
evaluation. A run that read neither is run once, as before."""
from __future__ import annotations

import pytest

from api.services import alert_user_series as aus
from api.services import script_server_lane as ssl

pytest.importorskip("quickjs")

BARS = [{"t": 20260101 + i, "o": 10.0 + i, "h": 11.0 + i, "l": 9.0 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(28)]


def program(body: str, *outs: str) -> str:
    return ("indicator({ name: 'T', outputs: {" + ", ".join(f"{k}: {{ type: 'line' }}" for k in outs)
            + "}, compute(bar) {" + body + "} })")


def doc(source: str, *outs: str) -> dict:
    return {"compute": {"kind": "script", "source": source}, "plots": [{"key": k, "style": "line"} for k in outs]}


PLAIN = program("return { a: bar.close * 2 }", "a")
#: a label on the newest bar beside three outputs: one plain, one that is 1 only on the last bar, one a share of the count
MIXED = program("if (bar.isLast) bar.label('newest', bar.index, bar.high, 'last of ' + bar.count);"
                " return { a: bar.close * 2, flag: bar.isLast ? 1 : 0, share: bar.index / bar.count }", "a", "flag", "share")
ONLY_FLAG = program("return { flag: bar.isLast ? 1 : 0 }", "flag")
#: the same read, written so the old text rule (`script_definitions._LIVE_RX`) does not see it
ALIASED = program("const b = bar; return { flag: b['isLast'] ? 1 : 0, a: b.close }", "flag", "a")
#: says the words and never reads them (a comment, and a branch no bar takes)
NEVER_READS = program("/* bar.isLast */ if (bar.close < 0) return { a: bar.count }; return { a: bar.close }", "a")
LAST_TWENTY = program("return { near: bar.index >= bar.count - 20 ? 1 : 0, a: bar.close }", "near", "a")
CALLS_ON_LAST = program("if (bar.isLast && bar.close > 0) bar.alert('newest bar'); return { a: bar.close }", "a")
CALLS_ANY_BAR = program("if (bar.close > 30) bar.alert('above 30'); if (bar.isLast) bar.label('n', bar.index, bar.high, 'x');"
                        " return { a: bar.close }", "a")


# ── the run ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_run_says_whether_it_read_where_the_chart_ends():
    assert ssl.reads_chart_end(ssl.run(MIXED, BARS)) is True
    assert ssl.reads_chart_end(ssl.run(ALIASED, BARS)) is True
    assert ssl.reads_chart_end(ssl.run(LAST_TWENTY, BARS)) is True


def test_CONTROL_a_run_that_read_neither_says_nothing_and_its_meta_is_unchanged():
    plain = ssl.run(PLAIN, BARS)
    assert "live" not in plain["meta"] and ssl.reads_chart_end(plain) is False
    never = ssl.run(NEVER_READS, BARS)
    assert "live" not in never["meta"] and ssl.reads_chart_end(never) is False


def test_the_settled_run_has_no_last_bar_and_a_count_far_ahead():
    probe = program("return { last: bar.isLast ? 1 : 0, count: bar.count, first: bar.isFirst ? 1 : 0, at: bar.index }",
                    "last", "count", "first", "at")
    as_run, settled = ssl.run(probe, BARS), ssl.run(probe, BARS, settled=True)
    assert as_run["columns"]["last"] == [0] * 27 + [1] and settled["columns"]["last"] == [0] * 28
    assert as_run["columns"]["count"] == [28] * 28
    assert all(c >= 28 + 1_000_000 for c in settled["columns"]["count"])
    # nothing else moves: the first bar is the first, each bar's index is its own
    assert settled["columns"]["first"] == as_run["columns"]["first"] == [1] + [0] * 27
    assert settled["columns"]["at"] == as_run["columns"]["at"] == list(range(28))


def test_an_output_that_does_not_read_it_is_the_same_in_both_runs_and_one_that_does_is_not():
    as_run, settled = ssl.run(MIXED, BARS), ssl.run(MIXED, BARS, settled=True)
    assert ssl.settles(as_run, settled, "a") is True
    assert ssl.settles(as_run, settled, "flag") is False        # differs on the last bar alone
    assert ssl.settles(as_run, settled, "share") is False       # differs on every bar
    assert as_run["columns"]["a"] == settled["columns"]["a"] == [2 * b["c"] for b in BARS]
    # the label is the last bar's: the settled run draws none, and that is not an output
    assert as_run["drawings"]["count"] == 1 and settled["drawings"]["count"] == 0


def test_a_window_counted_back_from_the_end_changes_though_the_newest_bar_alone_would_not_show_it():
    as_run, settled = ssl.run(LAST_TWENTY, BARS), ssl.run(LAST_TWENTY, BARS, settled=True)
    assert as_run["columns"]["near"][-1] == 1 and settled["columns"]["near"][-1] == 0
    assert ssl.settles(as_run, settled, "near") is False and ssl.settles(as_run, settled, "a") is True


def test_settles_compares_every_bar_and_an_output_only_one_run_returns_does_not():
    one = {"columns": {"a": [None, 1.0, float("nan")], "b": [1.0]}, "alerts": {"2": ["x"]}}
    assert ssl.settles(one, {"columns": {"a": [None, 1.0, float("nan")]}, "alerts": {"2": ["x"]}}, "a") is True
    assert ssl.settles(one, {"columns": {"a": [None, 1.0, 2.0]}}, "a") is False
    assert ssl.settles(one, {"columns": {"a": [0.0, 1.0, float("nan")]}}, "a") is False       # no value is not zero
    assert ssl.settles(one, {"columns": {"a": [None, 1.0]}}, "a") is False
    assert ssl.settles(one, {"columns": {}}, "b") is False
    assert ssl.settles(one, {"columns": {}, "alerts": {"2": ["x"]}}, None) is True
    assert ssl.settles(one, {"columns": {}, "alerts": {}}, None) is False


# ── arming ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_ARMING_the_plain_line_beside_a_last_bar_label_arms_and_the_outputs_that_read_it_are_refused_by_name():
    plots, withheld, note = aus._admit_script_plots({"def_id": "u_end1"}, "u_end1", doc(MIXED, "a", "flag", "share"), BARS, {})
    assert [address for address, _fn in plots] == ["u_end1.a"]
    assert sorted(withheld) == ["u_end1.flag", "u_end1.share"]
    for address, refusal in withheld.items():
        assert isinstance(refusal, aus.AdmissionRefused) and refusal.gate == "repaint"
        assert aus.REFUSAL_FRAGMENTS["repaint"] in str(refusal) and address in str(refusal)
        assert ssl.CHART_END_WHY in str(refusal)
    assert "bar.isLast or bar.count" in ssl.CHART_END_WHY
    assert ssl.DRAWINGS_NOTE in (note or "")
    # the two-part answer every older caller reads is the same plots and note
    assert [a for a, _ in aus._admit_script_definition({"def_id": "u_end1"}, "u_end1", doc(MIXED, "a", "flag", "share"), BARS, {})[0]] == ["u_end1.a"]


def test_ARMING_a_script_whose_every_output_reads_it_is_refused_as_repainting():
    with pytest.raises(aus.AdmissionRefused) as got:
        aus._admit_script_plots({"def_id": "u_end2"}, "u_end2", doc(ONLY_FLAG, "flag"), BARS, {})
    assert got.value.gate == "repaint" and "u_end2.flag" in str(got.value) and ssl.CHART_END_WHY in str(got.value)


def test_ARMING_the_read_is_found_however_it_is_written():
    plots, withheld, _note = aus._admit_script_plots({"def_id": "u_end3"}, "u_end3", doc(ALIASED, "flag", "a"), BARS, {})
    assert [a for a, _ in plots] == ["u_end3.a"] and list(withheld) == ["u_end3.flag"]


def test_CONTROL_a_script_that_reads_neither_is_run_once_and_withholds_nothing(monkeypatch):
    runs = []
    real = ssl.run
    monkeypatch.setattr(ssl, "run", lambda *a, **k: (runs.append(k.get("settled", False)), real(*a, **k))[1])
    plots, withheld, _note = aus._admit_script_plots({"def_id": "u_end4"}, "u_end4", doc(PLAIN, "a"), BARS, {})
    assert [a for a, _ in plots] == ["u_end4.a"] and withheld == {}
    assert runs == [False]
    runs.clear()
    aus._admit_script_plots({"def_id": "u_end4"}, "u_end4", doc(MIXED, "a", "flag", "share"), BARS, {})
    assert runs == [False, True]                                 # one settled run, of the script that read it


def test_ARMING_alert_calls_made_only_on_the_last_bar_are_refused_and_calls_on_any_bar_arm():
    last = {**doc(CALLS_ON_LAST, "a"), "meta": {}}
    any_bar = {**doc(CALLS_ANY_BAR, "a"), "meta": {}}
    if not aus.runtime_offers_alert_calls(any_bar):
        pytest.skip("this build does not offer a script's bar.alert() calls for these documents")
    plots, withheld, _ = aus._admit_script_plots({"def_id": "u_end5"}, "u_end5", any_bar, BARS, {})
    assert f"u_end5.{aus.ALERT_CALLS_KEY}" in [a for a, _ in plots] and withheld == {}
    plots, withheld, _ = aus._admit_script_plots({"def_id": "u_end6"}, "u_end6", last, BARS, {})
    assert [a for a, _ in plots] == ["u_end6.a"]
    assert list(withheld) == [f"u_end6.{aus.ALERT_CALLS_KEY}"]


def test_a_settled_run_that_stops_where_the_first_did_not_changes_every_output():
    throws = program("if (!bar.isLast && bar.index === bar.count - 1) throw new Error('never');"
                     " if (bar.count > 1000) throw new Error('too long'); return { a: bar.close }", "a")
    with pytest.raises(aus.AdmissionRefused) as got:
        aus._admit_script_plots({"def_id": "u_end7"}, "u_end7", doc(throws, "a"), BARS, {})
    assert got.value.gate == "repaint"


def test_a_settled_run_the_clock_stops_is_the_lanes_own_refusal(monkeypatch):
    real = ssl.run

    def run(*a, **k):
        if k.get("settled"):
            raise ssl.ScriptRefused(ssl.GUARD_DEADLINE, "the script ran past 2 s and was stopped")
        return real(*a, **k)
    monkeypatch.setattr(ssl, "run", run)
    with pytest.raises(aus.AdmissionRefused) as got:
        aus._admit_script_plots({"def_id": "u_end8"}, "u_end8", doc(MIXED, "a", "flag", "share"), BARS, {})
    assert got.value.gate == "lane" and ssl.ALERT_TOO_MUCH_WORK in str(got.value)


# ── the stored label is no longer the gate, for a script ───────────────────────────────────────────────────────────────

def test_the_gate_does_not_refuse_a_script_on_its_stored_label():
    row = {"def_id": "u_end9", "repaint": {"a": "repaints", "flag": "repaints"}}
    aus._gate_repaint(row, doc(MIXED, "a", "flag", "share"))       # measured at arming and at every evaluation instead


def test_CONTROL_the_gate_still_refuses_a_formula_stamped_repaints():
    formula = {"compute": {"kind": "ast", "ast": {"t": "src", "name": "close"}}, "plots": [{"key": "a"}]}
    with pytest.raises(aus.AdmissionRefused) as got:
        aus._gate_repaint({"def_id": "u_end10", "repaint": {"a": "repaints"}}, formula)
    assert got.value.gate == "repaint"
    aus._gate_repaint({"def_id": "u_end10", "repaint": {"a": "non-repainting"}}, formula)


# ── every evaluation ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_EVALUATING_the_plain_output_is_the_runs_own_column_and_the_one_that_reads_it_is_never_handed_on():
    d = doc(MIXED, "a", "flag", "share")
    assert aus._make_script_value_fn("u_end11", "a", d).column(BARS, {}) == [2 * b["c"] for b in BARS]
    for key in ("flag", "share"):
        with pytest.raises(ssl.ScriptRefused) as got:
            aus._make_script_value_fn("u_end11", key, d).column(BARS, {})
        assert got.value.guard == ssl.GUARD_CHART_END == "script:chart-end"
        assert f"u_end11.{key}" in got.value.sentence and ssl.CHART_END_WHY in got.value.sentence


def test_EVALUATING_an_output_that_starts_to_read_it_on_later_bars_is_caught_on_those_bars():
    # armed while no bar closed above 30: nothing differs. Later bars do, and that evaluation says so.
    later = program("return { a: bar.isLast && bar.close > 30 ? 1 : 0 }", "a")
    early = BARS[:15]
    plots, withheld, _ = aus._admit_script_plots({"def_id": "u_end12"}, "u_end12", doc(later, "a"), early, {})
    fn = dict(plots)["u_end12.a"]
    assert withheld == {} and fn.column(early, {}) == [0] * 15
    with pytest.raises(ssl.ScriptRefused) as got:
        fn.column(BARS, {})
    assert got.value.guard == ssl.GUARD_CHART_END


def test_EVALUATING_a_script_that_reads_neither_is_run_once(monkeypatch):
    runs = []
    real = ssl.run
    monkeypatch.setattr(ssl, "run", lambda *a, **k: (runs.append(k.get("settled", False)), real(*a, **k))[1])
    aus._make_script_value_fn("u_end13", "a", doc(PLAIN, "a")).column(BARS, {})
    assert runs == [False]
    runs.clear()
    aus._make_script_value_fn("u_end13", "a", doc(MIXED, "a", "flag", "share")).column(BARS, {})
    assert runs == [False, True]


# ── a ported program reads the last bar in its own words ───────────────────────────────────────────────────────────────

def ported(body: str, *outs: str) -> str:
    """A program in the ported layer's form (``globalThis.indicator = {...}``), written for this test."""
    text = ("globalThis.indicator = {\n  name: 'P', panel: 'overlay',\n  outputs: {"
            + ", ".join(f"{k}: {{ type: 'line', color: '#EAB308' }}" for k in outs)
            + "},\n  compute: (bar) => {" + body + "},\n};\n")
    return ssl.port_deepvue(text)["source"]


@pytest.mark.parametrize("read", ["bar.isLast ? 1 : 0", "bar.barstate.islast ? 1 : 0", "bar.barstate.isconfirmed ? 1 : 0",
                                  "bar.barstate.isrealtime ? 1 : 0", "bar.barstate.ishistory ? 1 : 0",
                                  "bar.lastBarIndex - bar.index", "bar.barCount"])
def test_a_ported_program_that_reads_the_last_bar_any_of_its_ways_is_marked_and_measured(read):
    src = ported("return { a: bar.close, f: %s };" % read, "a", "f")
    as_run, settled = ssl.run(src, BARS), ssl.run(src, BARS, settled=True)
    assert ssl.reads_chart_end(as_run) is True
    assert ssl.settles(as_run, settled, "a") is True and ssl.settles(as_run, settled, "f") is False


@pytest.mark.parametrize("read", ["bar.close", "bar.barstate.isfirst ? 1 : 0", "bar.barstate.isnew ? 1 : 0"])
def test_CONTROL_a_ported_program_that_reads_none_of_them_is_not_marked(read):
    # the layer reads the last bar itself on every bar, to build the program's bar: that read is not the program's
    assert ssl.reads_chart_end(ssl.run(ported("return { a: bar.close, f: %s };" % read, "a", "f"), BARS)) is False
