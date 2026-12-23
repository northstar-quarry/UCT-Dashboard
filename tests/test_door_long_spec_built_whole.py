"""A LONG, EXACT SPEC IS BUILT WHOLE (2026-12-22, owner's ruling on two long specs that came back without a part the member
had spelled out, offered as "Add the rest", while their writer calls had used under half of the output cap and the clock).

The JavaScript writer's note for a long spec states the budget one call can really return and says: build every part; defer
only what cannot fit, named in `later`. A shorter ask, an edit, a picture, pasted code, a core-only retry, a short clock and
the kill switch keep `output_budget.budget_text`, byte for byte. An answer cut at the output cap is never shipped."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import definition_concierge as dc
from api.services import door_self_verify
from api.services import long_spec as ls
from api.services import output_budget as ob
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services import whole_ask as wa
from api.services.catalyst import cost_guard

CHART = {"sym": "AAPL", "tf": "D"}
#: a member's exact spec, written for this test
LONG = (
    "Here is exactly what I want for my opening drive study, please follow every point. 1) Mark the first bar of the "
    "regular session with a small blue dot below it. 2) Draw the high and the low of the first 30 minutes as two solid "
    "lines that run to the end of that session only: the high in orange, the low in purple, both two pixels wide. 3) When "
    "a five minute bar closes above the 30 minute high on volume over 1.5 times the average of the last 20 bars, put a "
    "green arrow under that bar; the mirror case under the low gets a red arrow above the bar. 4) Only the first arrow of "
    "each side counts per day. 5) After an arrow, draw a dotted grey line at the middle of the opening range and stop it "
    "when price closes back through it. 6) In the top right corner show a table with three rows: breakouts this month, "
    "how many closed the day beyond the range, and the average move to the close in percent. 7) Every number above is a "
    "setting. 8) On a daily chart show one line of text saying the study needs an intraday chart.")
SHORT = "Plot the 21 EMA and shade the background when price is above it"
HEAVY = "Count how many bars each of the last 5 pullbacks to the 50 day lasted and show them in a table with a row per pullback"
BIG = ("One pane with the 10 EMA, 20 EMA, 50 SMA, 100 SMA, 200 SMA, VWAP, bollinger 20 2, keltner 20 1.5, RSI 14, MACD, "
       "stochastic, ATR, ADX, OBV, a squeeze dot row, a 52 week high line and a gap marker")
ROWS = ("A scorecard table for this stock with a row for trend, momentum, tightness, volume dry-up, ADR, relative volume, "
        "dollar volume and distance from the 50 day, and a setting to hide each row")
PINE = ("//@version=5\nindicator('Many averages', overlay=true)\n"
        + "".join(f"len{k} = input.int({10 * k}, 'Length {k}')\nplot(ta.sma(close, len{k}), 'SMA {k}')\n" for k in range(1, 12)))
WHOLE, CAPPED, CORE = "BUILD EVERY PART THE MEMBER SPECIFIED", f"Build AT MOST {ob.BIG_ASK_BUILT_NOW}", "build the CORE first"
PRIOR = {"source": "indicator({ outputs: { a: { type: 'line' } }, compute(bar) { return { a: bar.close } } })"}


@pytest.fixture(autouse=True)
def _default_switches(monkeypatch):
    monkeypatch.delenv(ls.LONG_SPEC_ENV, raising=False)
    monkeypatch.delenv(wa.WHOLE_ENV, raising=False)


# ── the note ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_FINDING_master_caps_this_spec_at_seven_parts_in_2500_tokens():
    """What the member's long spec is told without this change (the control the rest is read against)."""
    assert len(LONG) >= ls.LONG_SPEC_CHARS and ob.big_ask(LONG) and not wa.fits(LONG, 60) and not ob.pasted_code(LONG)
    told = ob.budget_text(LONG)
    assert CAPPED in told and "about 2,500 output tokens" in told


def test_a_long_spec_is_told_to_build_every_part_in_a_budget_one_call_can_return():
    assert ls.is_long(LONG) and ls.fits(LONG)
    told = ls.budget_text(LONG)
    assert told == "\n\n" + ls.note(LONG)
    assert WHOLE in told and CAPPED not in told and CORE not in told and "HARD limit" not in told
    tokens = ls.budget_tokens(LONG)
    assert f"about {tokens:,} output tokens" in told and ob.budget_tokens() < tokens
    # deferring stays open, for what cannot fit only, and is named for UCT to say and offer; so does `not_built`
    assert "Defer a part ONLY if the whole truly cannot fit" in told and "`later`" in told and "`not_built`" in told
    assert "{" not in told and len(ls.LONG_SPEC_NOTE) < len(ob.BUDGET_NOTE) + len(ob.BIG_ASK_NOTE)


def test_the_javascript_writer_reads_it_beside_the_request():
    text = sjs._messages(LONG, CHART, None)[0]["content"]
    assert ls.note(LONG) in text and CAPPED not in text and ob.budget_note() not in text


# ── the budget's size ────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_budget_is_sized_to_the_ask_inside_what_the_call_can_return():
    share, rate = ob.BUDGET_SHARE, ls.LONG_TOKENS_PER_S
    by_ask = lambda n: int(n * ls.TOKENS_PER_CHAR // 100 * 100)                              # noqa: E731
    # outside a bounded turn a streamed call has the turn's ceiling less the stream reserve: 82 s
    assert ls.call_wall_s() == 82.0
    assert ls.budget_tokens("x" * 900) == by_ask(900) == 3200
    assert ls.budget_tokens("x" * 1000) == by_ask(1000) == 3600
    # never over the door's share of what the clock allows at the slow end of the measured writing speed ...
    assert ls.budget_tokens("x" * 5000) == int(82 * rate * share // 100 * 100) == 4100
    assert ls.budget_tokens("x" * 5000, seconds=60) == 3000
    # ... nor of the call's own output cap, thinking included
    assert ls.budget_tokens("x" * 5000, seconds=600) == int(dc.MAX_TOKENS * share // 100 * 100) == 4900
    # and never under the heavy ask's own budget
    assert ls.budget_tokens("x" * 600) == ob.budget_tokens() == 2500
    # the worst case it is sized for: half as much again written at the slow end still ends inside the call's clock and cap
    assert 1.5 * 4100 / rate < 82 and 1.5 * 4100 < dc.MAX_TOKENS


def test_an_unstreamed_call_keeps_its_own_minute(monkeypatch):
    monkeypatch.setenv("DOOR_STREAM", "0")
    assert ls.call_wall_s() == ob.call_seconds() == ob.MODEL_CALL_S
    assert ls.budget_tokens("x" * 5000) == 3000


# ── controls: everything else is told exactly what it was ─────────────────────────────────────────────────────────────
@pytest.mark.parametrize("ask, kw", [
    (SHORT, {}), (HEAVY, {}), (BIG, {}), (ROWS, {}), ("", {}),
    (LONG[:ls.LONG_SPEC_CHARS - 1], {}),                       # one character under the line
    (SHORT, {"picture": True}),
    (LONG, {"picture": True}),                                 # a picture's parts are its own
    (LONG, {"prior": PRIOR}),                                  # an edit rewrites a program it already has
    (LONG, {"core_only": True}),                               # the turn's last call after one ran out of time
    (PINE, {}),                                                # pasted code is ported whole by its own note
])
def test_CONTROL_every_other_ask_gets_master_s_note_byte_for_byte(ask, kw):
    assert ls.budget_text(ask, **kw) == ob.budget_text(ask, **kw)
    assert WHOLE not in ls.budget_text(ask, **kw)


def test_CONTROL_the_fixtures_cover_each_of_master_s_notes():
    assert ob.budget_text(SHORT) == "" and ob.budget_text(HEAVY) == "\n\n" + ob.budget_note()
    assert CAPPED in ob.budget_text(BIG) and "BUILD EVERY ONE IN THIS ANSWER" in ob.budget_text(ROWS)
    assert len(PINE) >= ls.LONG_SPEC_CHARS and "PORT EVERY PART" in ob.budget_text(PINE)
    assert ob.CORE_ONLY_NOTE in ob.budget_text(LONG, core_only=True)


@pytest.mark.parametrize("ask", [SHORT, HEAVY, BIG, ROWS])
def test_CONTROL_a_short_ask_s_whole_request_is_the_same_with_the_switch_on_and_off(monkeypatch, ask):
    on = sjs._messages(ask, CHART, None)
    monkeypatch.setenv(ls.LONG_SPEC_ENV, "off")
    assert sjs._messages(ask, CHART, None) == on


@pytest.mark.parametrize("value", ["off", "0", "false", "NO", " Off "])
def test_CONTROL_the_kill_switch_restores_master(monkeypatch, value):
    monkeypatch.setenv(ls.LONG_SPEC_ENV, value)
    assert not ls.on() and not ls.is_long(LONG) and not ls.fits(LONG)
    assert ls.budget_text(LONG) == ob.budget_text(LONG) and CAPPED in ls.budget_text(LONG)
    text = sjs._messages(LONG, CHART, None)[0]["content"]
    assert CAPPED in text and ob.budget_note() in text and WHOLE not in text
    assert ls.cut_line("cut", LONG) == "cut"


@pytest.mark.parametrize("value", ["on", "1", "", "anything"])
def test_any_other_value_of_the_switch_leaves_it_on(monkeypatch, value):
    monkeypatch.setenv(ls.LONG_SPEC_ENV, value)
    assert ls.on() and ls.fits(LONG)


def test_CONTROL_a_call_with_a_short_clock_keeps_master_s_note(monkeypatch):
    assert ls.fits(LONG, seconds=ls.LONG_SPEC_MIN_CALL_S) and not ls.fits(LONG, seconds=ls.LONG_SPEC_MIN_CALL_S - 1)
    monkeypatch.setattr(ls, "call_wall_s", lambda: 40.0)
    assert ls.budget_text(LONG) == ob.budget_text(LONG) and WHOLE not in ls.budget_text(LONG)


def test_CONTROL_what_cannot_be_read_is_never_long():
    for odd in (None, 7, ["a"] * 900, {"a": 1}, " " * 900):
        assert not ls.is_long(odd) and not ls.fits(odd)
        assert ls.budget_text(odd) == ob.budget_text(odd)


def test_the_output_cap_and_the_press_are_untouched():
    """The cap is not what binds (the turn's clock is), and "Add the rest" stays the way out for what cannot fit."""
    assert dc.MAX_TOKENS == ls.CALL_CAP_TOKENS == 8192
    built = {"ok": True, "reply": "It draws the range.", "envelope": {"reply": "It draws the range.", "ops": []}}
    out = ob.next_parts(built, {"later": ["the monthly table"]}, lambda reply, line: f"{reply} {line}", LONG)
    assert out["reply"].endswith("Not added yet: the monthly table.") and out["next_step"]["label"] == ob.NEXT_PARTS_LABEL


# ── the guard: an answer cut at the output cap is never shipped ───────────────────────────────────────────────────────
PROGRAM = ("indicator({ name: 'Opening drive', pane: 'price', outputs: { hi: { type: 'line', label: 'Range high' } }, "
           "compute(bar) { return { hi: bar.ta.highest('high', 6) } } })")
CUT = PROGRAM[:PROGRAM.index("compute")]                       # stops inside the program
WAS_CUT = "the answer stopped at the output limit"


def _msg(source, stop="tool_use", tokens=400, later=None):
    answer = {"disposition": "script", "name": "Opening drive", "source": source, "reply": "Draws the opening range high."}
    if later:
        answer["later"] = later
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], stop_reason=stop,
                           usage=SimpleNamespace(input_tokens=10, output_tokens=tokens, cache_read_input_tokens=0,
                                                 cache_creation_input_tokens=0))


@pytest.fixture
def model(monkeypatch):
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        msg = seen["answers"].pop(0)
        return msg, 10, msg.usage.output_tokens
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(door_self_verify, "verify_js", lambda *a, **k: door_self_verify.Verdict(ran=True))
    return seen


def _turn(message, trace=None):
    return sjs.js_turn(message, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _repair_said(messages):
    return str(messages[-1]["content"])


@pytest.mark.parametrize("fragment", [CUT, PROGRAM])           # a fragment, and a cut answer that happens to parse
def test_a_long_spec_s_cut_answer_is_not_shipped_and_its_repair_may_defer(model, fragment):
    model["answers"] += [_msg(fragment, stop="max_tokens", tokens=dc.MAX_TOKENS),
                         _msg(PROGRAM, later=["the monthly table"])]
    trace = {}
    out = _turn(LONG, trace)
    assert len(model["messages"]) == 2 and trace["js"]["cut_at_cap"] is True
    assert WHOLE in str(model["messages"][0][0]["content"])
    said = _repair_said(model["messages"][1])
    assert WAS_CUT in said and "Return the WHOLE program again, shorter" in said and ls.CUT_LATER_LINE in said
    assert out["ok"] and out["script"]["source"] == PROGRAM
    assert "Not added yet: the monthly table." in out["reply"] and out["next_step"]["label"] == ob.NEXT_PARTS_LABEL


def test_a_long_spec_cut_on_every_call_ships_nothing_and_says_it_is_too_big(model):
    model["answers"] += [_msg(PROGRAM, stop="max_tokens", tokens=dc.MAX_TOKENS) for _ in range(3)]
    out = _turn(LONG)
    assert out["ok"] is False and out["gate"] == sjs.SHAPE_GATE and out["reason"] == sjs.TOO_BIG_REPLY
    assert "script" not in out


def test_CONTROL_a_short_ask_s_cut_answer_gets_master_s_repair_line(model):
    model["answers"] += [_msg(PROGRAM, stop="max_tokens", tokens=dc.MAX_TOKENS), _msg(PROGRAM)]
    out = _turn(HEAVY)
    said = _repair_said(model["messages"][1])
    assert WAS_CUT in said and ls.CUT_LATER_LINE not in said and "`later`" not in said
    assert out["ok"] and out["script"]["source"] == PROGRAM


def test_CONTROL_a_whole_answer_to_a_long_spec_is_never_called_cut(model):
    """An answer that ended on its own, however long, is no fragment (this small program earns the door's other repair,
    which is not about the cap)."""
    model["answers"] += [_msg(PROGRAM, tokens=5200), _msg(PROGRAM, tokens=5200)]
    trace = {}
    out = _turn(LONG, trace)
    assert out["ok"] and out["script"]["source"] == PROGRAM and "cut_at_cap" not in trace["js"]
    assert all(WAS_CUT not in str(m) for m in model["messages"])


def test_the_cut_line_is_only_a_long_spec_s():
    cut = sc.cut_problem(SimpleNamespace(stop_reason="max_tokens", usage=SimpleNamespace(output_tokens=8192)), "program")
    assert ls.cut_line(cut, LONG) == cut + ls.CUT_LATER_LINE
    assert ls.cut_line(cut, HEAVY) == cut and ls.cut_line(cut, LONG, PRIOR) == cut and ls.cut_line(cut, LONG, None, {"ref": 1}) == cut
    assert ls.cut_line(None, LONG) is None
