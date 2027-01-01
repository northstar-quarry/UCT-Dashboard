"""(2026-12-22, rig grades of capability-N070, both arms of every drive: "the self-check only ran the default EMA path, so
the newly added SMA/WMA/RMA/HMA/VWMA choices were never run on bars") A CHOICE A SETTING OFFERS IS TRIED BEFORE THE
MEMBER PICKS IT, AND ONLY ONE THAT DOES NOT WORK IS SAID.

`door_followup_choices.with_new_choices` runs the script once more per option a choice setting newly offers. Every
positive here has its control: options that all work, an option added that works, a setting left as it was, a blank
the member asked for, a blank that is only a long lookback."""
from __future__ import annotations

import datetime as dt
import time

import pytest

from api.services import door_followup_choices as ch
from api.services import door_self_verify as dsv
from api.services import door_selfcheck_followup as fu
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name

REAL_VERIFY = dsv.verify_js
DAY = 86400
T0 = int(dt.datetime(2021, 1, 4, tzinfo=dt.timezone.utc).timestamp())
CHART = {"sym": "AAPL", "tf": "D"}
ASK = "let me pick the average type: add SMA, WMA, RMA, Hull and VWMA"
sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
#: what no member text may hold: the check's own vocabulary, or the setting and option as the code spells them
MACHINE = ("self-check", "bar.input", "kind", "'HMA'", "threw", "TypeError", "option", " ran ", " run ", "default")

LEN = "len: { type: 'int', default: 20, label: 'Length' }"
LINE = "ma: { type: 'line', label: 'Average', color: '#2962ff' }"


def _kind(options, default="EMA", label="label: 'Average type'"):
    listed = ", ".join(f"'{o}'" for o in options)
    return f"kind: {{ type: 'choice', options: [{listed}], default: '{default}', {label} }}"


def _program(inputs, body, outputs=LINE):
    return ("indicator({ name: 'Average', pane: 'price', inputs: { " + inputs + " }, outputs: { " + outputs + " }, "
            "compute(bar) { const k = bar.input.kind, n = bar.input.len; " + body + " } })")


#: each average by its own helper; an option the code does not know falls through to `undefined`
EACH = ("const v = k === 'EMA' ? bar.ta.ema('close', n) : k === 'SMA' ? bar.ta.sma('close', n) : "
        "k === 'WMA' ? bar.ta.wma('close', n) : k === 'RMA' ? bar.ta.rma('close', n) : "
        "k === 'HMA' ? bar.ta.hma('close', n) : k === 'VWMA' ? bar.ta.vwma('close', n) : undefined; ")
SIX = ["EMA", "SMA", "WMA", "RMA", "HMA", "VWMA"]
PRIOR = _program(LEN, "return { ma: bar.ta.ema('close', n) }")
ALL_WORK = _program(f"{LEN}, {_kind(SIX)}", EACH + "return { ma: v }")
#: the Hull branch reads a helper that is not there, and the volume-weighted one was listed and never written
HULL_THROWS = ALL_WORK.replace("bar.ta.hma('close', n)", "bar.ta.hull.of('close', n)")
VWMA_BLANK = ALL_WORK.replace("k === 'VWMA' ? bar.ta.vwma('close', n) : ", "")
BOTH = HULL_THROWS.replace("k === 'VWMA' ? bar.ta.vwma('close', n) : ", "")
TWO = _program(f"{LEN}, {_kind(['EMA', 'SMA'])}", EACH + "return { ma: v }")
THREE = _program(f"{LEN}, {_kind(['EMA', 'SMA', 'WMA'])}", EACH + "return { ma: v }")


@pytest.fixture
def bars(monkeypatch):
    rows = [{"t": T0 + i * DAY, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0 + (i % 7) * 0.1, "v": 100 + i} for i in range(400)]
    monkeypatch.delenv(ch.ENV, raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: rows[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: rows[-cap:])
    return rows


@pytest.fixture
def tried(monkeypatch):
    """The options each sandbox run was given, in order (a run at the defaults is not listed)."""
    seen, real = [], ssl.run

    def counted(source, rows, inputs=None, **kw):
        if inputs:
            seen.append((dict(inputs), len(rows)))
        return real(source, rows, inputs=inputs, **kw)
    monkeypatch.setattr(ssl, "run", counted)
    monkeypatch.setenv("DOOR_PROGRAM_PROBE", "0")     # its own run with the settings turned is tests/test_door_program_probe.py's
    return seen


def _checked(source, prior=PRIOR, ask=ASK):
    return ch.with_new_choices(dsv.verify_js(source, ask, CHART), source, prior)


def _options(tried):
    return [o for inputs, _n in tried for o in inputs.values()]


# ------------------------------------------------------------------------------------------------------- the case
@sandbox
def test_THE_CASE_every_average_the_follow_up_added_is_tried_and_nothing_is_said_when_all_work(bars, tried):
    plain = dsv.verify_js(ALL_WORK, ASK, CHART)
    v = _checked(ALL_WORK)
    assert v.ran and v.ok, v.findings
    assert _options(tried) == ["SMA", "WMA", "RMA", "HMA", "VWMA"]          # each new option once, the default never again
    assert all(inputs.keys() == {"kind"} for inputs, _n in tried)           # ...with every other setting at its default
    assert v.facts["choices"] == {"tried": 5, "failing": 0}
    assert dsv.line_for(v) == dsv.line_for(plain)                           # not a word more for the member


@sandbox
def test_THE_CASE_an_added_average_that_throws_is_a_finding_in_the_members_words(bars, tried):
    v = _checked(HULL_THROWS)
    assert [(f.code, f.key) for f in v.findings] == [(ch.CODE, "kind")] and not v.ok
    said = dsv.line_for(v)
    assert said == ("UCT's check on 260 AAPL daily bars: with `Average type` set to HMA it stops with an error and "
                    "draws nothing.")
    assert dsv.member_safe(said) and not [w for w in MACHINE if w in said], said
    # the repair is told which option, as the code spells it, and what it threw
    note = dsv.repair_note(v.facts, v.findings)
    assert "with `Average type` set to HMA it stops with an error" in note and "bar.input.kind = 'HMA' threw: " in note
    assert "never remove an option" in note
    assert v.facts["choices"] == {"tried": 5, "failing": 1}


@sandbox
def test_THE_CASE_an_added_average_that_draws_nothing_is_a_finding(bars, tried):
    v = _checked(VWMA_BLANK)
    assert [(f.code, f.key) for f in v.findings] == [(ch.CODE, "kind")]
    assert v.findings[0].sentence == "with `Average type` set to VWMA it draws nothing"
    assert "left every output empty on every bar" in v.findings[0].detail
    # the blank was confirmed on the chart's longer history before it was said
    assert [(i, n) for i, n in tried if i == {"kind": "VWMA"}] == [({"kind": "VWMA"}, 260), ({"kind": "VWMA"}, 400)]
    both = _checked(BOTH)
    assert both.findings[0].sentence == ("with `Average type` set to HMA it stops with an error, and set to VWMA it "
                                         "draws nothing")
    assert dsv.member_safe(dsv.line_for(both)) and not [w for w in MACHINE if w in dsv.line_for(both)]


@sandbox
def test_THE_CASE_only_the_options_this_turn_added_are_tried(bars, tried):
    v = _checked(THREE, prior=TWO, ask="add WMA to the list")
    assert v.ok and _options(tried) == ["WMA"] and v.facts["choices"] == {"tried": 1, "failing": 0}


@sandbox
def test_a_first_build_with_a_choice_is_covered_by_the_same_code(bars, tried):
    v = _checked(HULL_THROWS, prior=None)
    assert [(f.code, f.key) for f in v.findings] == [(ch.CODE, "kind")] and _options(tried)[:4] == ["SMA", "WMA", "RMA", "HMA"]
    tried.clear()
    assert _checked(ALL_WORK, prior="").ok and len(tried) == 5


# ------------------------------------------------------------------------------------------------------- controls
@sandbox
@pytest.mark.parametrize("source, prior", [
    (ALL_WORK, ALL_WORK), (ALL_WORK.replace("#2962ff", "#ff9800"), ALL_WORK),
    (HULL_THROWS.replace("default: 20", "default: 50"), HULL_THROWS), (PRIOR, PRIOR.replace("default: 20", "default: 9")),
    (HULL_THROWS, "indicator({ nope")],
    ids=["unchanged", "restyle", "same-options-even-a-broken-one", "no-choice-setting", "prior-cannot-be-read"])
def test_CONTROL_a_setting_this_turn_did_not_change_means_no_extra_run(bars, tried, source, prior):
    plain = dsv.verify_js(source, "make it orange", CHART)
    v = _checked(source, prior=prior, ask="make it orange")
    assert tried == [] and "choices" not in v.facts and dsv.line_for(v) == dsv.line_for(plain)
    assert [f.code for f in v.findings] == [f.code for f in plain.findings]


#: a member's own "show nothing", a fixed level that always shows, a script that only marks, and a slow average that
#: needs more bars than the short run reads
SHOW = _program(f"{LEN}, {_kind(['EMA', 'None'])}", "return { ma: k === 'None' ? undefined : bar.ta.ema('close', n) }")
LEVEL = _program(f"{LEN}, {_kind(['EMA', 'Later'])}, lvl: {{ type: 'float', default: 10.3, label: 'Floor' }}",
                 "return { ma: k === 'EMA' ? bar.ta.ema('close', n) : undefined }",
                 outputs=LINE + ", floor: { type: 'hline', price: 'lvl', label: 'Floor' }")
MARKS = _program(f"{LEN}, {_kind(['Up', 'Down'], default='Up', label='label: ' + repr('Side'))}",
                 "return { up: k === 'Up' ? bar.index % 40 === 5 : bar.close < 0 }",
                 outputs="up: { type: 'marker', label: 'Signal' }")
SLOW = _program(f"{LEN}, {_kind(['Fast', 'Slow'], default='Fast', label='label: ' + repr('Speed'))}",
                "return { ma: bar.ta.sma('close', k === 'Slow' ? 300 : n) }")


@sandbox
@pytest.mark.parametrize("source", [SHOW, LEVEL, MARKS, SLOW],
                         ids=["asked-to-show-nothing", "a-level-still-shows", "only-marks", "long-lookback"])
def test_CONTROL_a_blank_that_is_not_a_fault_is_never_said(bars, tried, source):
    plain = dsv.verify_js(source, ASK, CHART)
    v = _checked(source)
    assert tried and v.facts["choices"]["failing"] == 0
    assert [f.code for f in v.findings] == [f.code for f in plain.findings] and dsv.line_for(v) == dsv.line_for(plain)


@sandbox
def test_at_most_six_options_are_tried_and_nothing_is_said_of_the_rest(bars, tried):
    many = ["EMA", "SMA", "WMA", "RMA", "HMA", "VWMA", "TMA", "ZLEMA", "KAMA"]      # the last three fall through: blank
    v = _checked(_program(f"{LEN}, {_kind(many)}", EACH + "return { ma: v }"))
    assert ch.CHOICE_RUNS_MAX == 6
    assert _options(tried) == ["SMA", "WMA", "RMA", "HMA", "VWMA", "TMA", "TMA"]   # the sixth is blank: confirmed, said
    assert [f.sentence for f in v.findings] == ["with `Average type` set to TMA it draws nothing"]
    assert v.facts["choices"] == {"tried": 6, "failing": 1}
    assert "ZLEMA" not in v.findings[0].detail and "KAMA" not in v.findings[0].detail


@sandbox
def test_the_seventh_option_on_is_left_alone(bars, tried):
    many = ["EMA", "SMA", "WMA", "RMA", "HMA", "VWMA", "E2", "ZLEMA", "KAMA"]
    body = EACH.replace(": undefined; ", ": k === 'E2' ? bar.ta.ema('close', n + 1) : undefined; ")
    v = _checked(_program(f"{LEN}, {_kind(many)}", body + "return { ma: v }"))
    assert v.ok and _options(tried) == ["SMA", "WMA", "RMA", "HMA", "VWMA", "E2"]
    assert v.facts["choices"] == {"tried": 6, "failing": 0} and "ZLEMA" not in str(dsv.line_for(v))


@sandbox
@pytest.mark.parametrize("said, first, follow", [("off", False, False), ("0", False, False), ("followup", False, True),
                                                 ("on", True, True), ("", True, True), ("anything", True, True)])
def test_the_kill_switch(bars, tried, monkeypatch, said, first, follow):
    monkeypatch.setenv(ch.ENV, said)
    assert bool(_checked(HULL_THROWS, prior=None).findings) is first
    assert bool(_checked(HULL_THROWS, prior=PRIOR).findings) is follow
    if not follow:
        assert tried == []


@sandbox
def test_CONTROL_a_check_that_did_not_finish_clean_is_left_alone(bars, tried):
    v = dsv.verify_js(HULL_THROWS, ASK, CHART)
    for odd in (None, 7, dsv.Verdict()):
        assert ch.with_new_choices(odd, HULL_THROWS, PRIOR) is odd
    threw = dsv.Verdict(ran=True, facts=dict(v.facts), findings=[dsv.Finding("runtime-error", "", "s")])
    unread = dsv.Verdict(ran=True, facts={**v.facts, "unread": ["X"]})
    slow = dsv.Verdict(ran=True, facts=dict(v.facts), seconds=fu.CHECK_TOO_SLOW_S + 1)
    for left in (threw, unread, slow):
        before = list(left.findings)
        assert ch.with_new_choices(left, HULL_THROWS, PRIOR).findings == before and "choices" not in left.facts
    assert tried == []
    # ...and another finding of the check's own does not hide a choice that fails: both go to the one repair
    other = dsv.Verdict(ran=True, facts=dict(v.facts), findings=[dsv.Finding("plots-flat", "ma", "s")])
    assert [f.code for f in ch.with_new_choices(other, HULL_THROWS, PRIOR).findings] == ["plots-flat", ch.CODE]


def test_the_runs_stay_inside_the_checks_own_time():
    assert fu.CHECK_TOO_SLOW_S + fu.FOLLOWUP_CEILING_S + ch.CHOICES_CEILING_S + 0.25 <= dsv.CHECK_CEILING_S
    ran = []
    base = {"meta": {"outputs": {"a": {"type": "line"}}}, "columns": {"a": [1.0, 2.0]}}
    blank = {"meta": base["meta"], "columns": {"a": [None, None]}}
    run = lambda inputs: ran.append(inputs) or blank  # noqa: E731
    assert ch.failing("s", base, [("k", "A"), ("k", "B")], run, None, time.monotonic() - 1) == {} and ran == []
    assert ch.failing("s", base, [("k", "A"), ("k", "B")], run, None, time.monotonic() + 60) == {
        "k": {"threw": {}, "blank": ["A", "B"]}} and len(ran) == 2


def test_which_options_are_new():
    now = {"kind": {"options": ["EMA", "SMA", "WMA"], "default": "EMA", "label": "Average type"},
           "src": {"options": ["Close", "Typical"], "default": "Close", "label": "Price"}}
    assert ch.new_options(now, None) == [("kind", "SMA"), ("kind", "WMA"), ("src", "Typical")]
    assert ch.new_options(now, {}) == ch.new_options(now, None)
    assert ch.new_options(now, {"kind": {"options": ["EMA", "SMA"]}, "src": {"options": ["Close", "Typical"]}}) == [("kind", "WMA")]
    assert ch.new_options(now, now) == []
    # two lines that each got the same averages (the rig's own ask): every average once before any a second time
    pair = {"fast": {"options": SIX, "default": "EMA"}, "slow": {"options": SIX, "default": "EMA"}}
    assert ch.new_options(pair, None) == [("fast", "SMA"), ("slow", "WMA"), ("fast", "RMA"), ("slow", "HMA"),
                                          ("fast", "VWMA"), ("fast", "WMA")]
    assert ch.choice_settings({"inputs": {"n": {"type": "int", "default": 2}, "k": {"type": "choice", "options": ["A", "B"],
                                                                                 "default": "A", "label": " Mode "}}}) == {
        "k": {"options": ["A", "B"], "default": "A", "label": "Mode"}}
    assert ch.choice_settings(None) == {} and ch.choice_settings({"inputs": {"k": {"type": "choice"}}}) == {}


def test_the_sentence_never_holds_a_name_a_member_would_not_say():
    assert ch.sentence("Average type", ["HMA"], []) == "with `Average type` set to HMA it stops with an error and draws nothing"
    assert ch.sentence("ma_type", [], ["hull_ma"]) == "with one of its settings set to one of its choices it draws nothing"
    assert ch.sentence("", [], ["A", "B"]) == "with one of its settings set to A or B it draws nothing"
    assert ch.sentence("Mode", [], ["A", "B", "C", "D", "E"]) == "with `Mode` set to A, B, C or 2 more it draws nothing"
    for said in (ch.sentence("Average type", ["HMA", "x_y"], ["VWMA"]), ch.sentence("a(b)", ["A"], ["B"])):
        assert dsv.member_safe(said) and "_" not in said and "(" not in said


# ------------------------------------------------------------------------------------------------------- the turn
def _turn(model, monkeypatch, answers, prior=PRIOR, trace=None):
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"] += [{"disposition": "script", "name": "Average", "source": source,
                          "reply": "You can now pick the average type in the settings."} for source in answers]
    return sjs.js_turn(ASK, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace if trace is not None else {},
                       prior={"source": prior, "name": "Average"} if prior else None)


@sandbox
def test_THE_TURN_a_failing_choice_takes_the_turns_one_repair_and_the_mended_build_ships_silently(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [HULL_THROWS, ALL_WORK], trace=trace)
    assert out["ok"] and out["script"]["source"] == ALL_WORK and len(model["messages"]) == 2      # no call past the repair
    assert trace["js"]["verify_repaired"] == [ch.CODE]
    sent = str(model["messages"][1][-1]["content"])
    assert "with `Average type` set to HMA it stops with an error" in sent and "bar.input.kind = 'HMA' threw" in sent
    assert out["verified"]["ok"] and out["verified"]["choices"] == {"tried": 5, "failing": 0}
    assert "UCT's check" not in out["reply"] and "HMA" not in out["reply"]


@sandbox
def test_THE_TURN_choices_that_all_work_cost_no_call_and_add_nothing_to_the_reply(model, bars, monkeypatch):  # noqa: F811
    off = _turn(model, monkeypatch, [ALL_WORK])
    monkeypatch.setenv(ch.ENV, "off")
    model["messages"].clear()
    same = _turn(model, monkeypatch, [ALL_WORK])
    assert len(model["messages"]) == 1 and off["reply"] == same["reply"]
    assert off["verified"]["line"] == same["verified"]["line"] and "choices" not in same["verified"]


@sandbox
def test_THE_TURN_a_choice_still_failing_after_the_repair_is_said_plainly(model, bars, monkeypatch):  # noqa: F811
    out = _turn(model, monkeypatch, [HULL_THROWS, HULL_THROWS.replace("#2962ff", "#ff9800")])
    assert out["ok"] and len(model["messages"]) == 2
    assert "with Average type set to HMA it stops with an error and draws nothing" in out["reply"]   # (2026-12-23) plain
    assert not [w for w in MACHINE if w in out["reply"]], out["reply"]
    assert out["verified"]["findings"] == [ch.CODE]


def test_what_counts_as_showing_something():
    run = lambda outs, cols, drawn=0: {"meta": {"outputs": outs}, "columns": cols, "drawings": {"count": drawn}}  # noqa: E731
    mark, line = {"type": "marker", "label": "M"}, {"type": "line", "label": "L"}
    assert not ch.shows_something(run({"m": mark}, {"m": [0, 0, 0]}))          # a value on every bar, a mark on none
    assert ch.shows_something(run({"m": mark}, {"m": [0, 1, 0]}))
    assert ch.shows_something(run({"l": line}, {"l": [0.0, 0.0]}))             # a line at zero is a line
    assert not ch.shows_something(run({"l": line}, {"l": [None, None]}))
    assert not ch.shows_something(run({"l": {**line, "hidden": True}}, {"l": [1.0, 2.0]}))
    assert ch.shows_something(run({"l": line, "f": {"type": "hline", "price": 3}}, {"l": [None]}))
    assert ch.shows_something(run({"l": line}, {"l": [None]}, drawn=2))
    assert ch.shows_something(None) and ch.shows_something({"meta": 7, "columns": 7})   # unreadable: never called blank
