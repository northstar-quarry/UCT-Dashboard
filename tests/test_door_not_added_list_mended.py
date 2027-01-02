"""THE NOT-ADDED LIST NAMES ONLY WHAT THE BUILD DOES NOT HAVE (2026-12-22, `door_deferred_parts`).

"Not added yet: ..." and its "Add the rest" press were said over builds that had the part: a table whose every row had
an on/off setting was told "each row with its own switch" was not added, half of a rule about a one-letter grade was listed as a
part, and a writer that left a row for later and then wrote it kept saying it was missing. Every such reply was marked
down as a false statement about a right build. An entry the program shows it has, and an entry that is program text, is
dropped before the line is said; a part that is really left out stays, with its press.

Fixtures are this file's own. No model call beyond the stubbed writer; no network."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import door_deferred_parts as mend
from api.services import output_budget
from tests.test_p2_truth_server import conv, empty_view  # noqa: F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_picture_script_lanes import js_writes, model  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _by_name(monkeypatch):
    """(2027-01-02) the guess by name is switched off in the product (`output_budget.BY_NAME_ENV`); these rules are its own"""
    monkeypatch.setenv("DOOR_UNBUILT_BY_NAME", "on")


DAILY = {"sym": "NVDA", "tf": "D"}
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
JOIN = lambda reply, line: f"{reply} {line}"   # noqa: E731

# a health card: nine short rows asked for, each with its own switch
CARD_ASK = ("A health card with rows for drift, thrust, coil, churn, float turnover, range rank, stretch, cash flow and "
            "squeeze, each row with its own switch")


def _card(rows, switches=3):
    """A table program with these row names and this many on/off settings."""
    shown = ("showA", "showB", "showC", "showD")[:switches]
    inputs = ", ".join(f"{k}: {{ type: 'bool', default: true, label: 'Group {k[-1]}' }}" for k in shown)
    cells = ", ".join(f"['{name}', bar.close]" for name in rows)
    return ("indicator({ name: 'Health card', pane: 'price', inputs: { " + inputs + " }, "
            "outputs: { n: { type: 'value', label: 'Rows' } }, compute(bar) { "
            f"const rows = [{cells}]; if (bar.isLast) bar.table('card', null, rows); return {{ n: rows.length }} }} }})")


ALL_ROWS = ("Drift", "Thrust", "Coil", "Churn", "Float turnover", "Range rank", "Stretch", "Cash flow", "Squeeze")
WHOLE = _card(ALL_ROWS)
NO_CASH_FLOW = _card([r for r in ALL_ROWS if r != "Cash flow"])
SAID = "One row per check, green when it helps a long and red when it does not."


def _next(answer, asked=CARD_ASK):
    return output_budget.next_parts({"reply": SAID}, answer, JOIN, asked)


# ═══ 1. named: one name the program declares holds every word of the entry ═══════════════════════════════════════
def test_THE_CASE_a_part_the_writer_left_for_later_and_wrote_anyway_is_not_said_missing():
    assert _next({"source": WHOLE, "later": ["cash flow"]}) == {"reply": SAID}          # no line, no press
    assert mend.reason("cash flow", WHOLE, CARD_ASK, True) == "named"
    assert mend.reason("Float turnover row", _card(["Float turnover row"]), CARD_ASK, True) == "named"
    assert mend.reason("squeezes", WHOLE, CARD_ASK, True) == "named"                    # the plural of a name it has


def test_CONTROL_a_part_really_left_out_keeps_its_line_and_its_press():
    out = _next({"source": NO_CASH_FLOW, "later": ["cash flow"]})
    assert out["reply"] == SAID + " Not added yet: cash flow."
    assert out["next_step"] == {"label": output_budget.NEXT_PARTS_LABEL,
                                "message": "Add these to it, keeping everything it has now: cash flow."}


@pytest.mark.parametrize("entry, source", [
    ("cash flow", _card(["Cash", "Flow of funds"])),            # its words in two different names: not one part
    ("cash flow", _card(["Cashier"])),                          # a word inside another word
    ("coil", _card(["Recoil"])),
    ("cash flow", WHOLE.replace("['Cash flow', bar.close]", "['x', bar.close] // Cash flow row later")),   # a comment
    ("the close", _card(["Drift"]) + " bar.ta.sma('close', 5)"),   # a series key is not a declared name
    ("every one of them", WHOLE),                               # no word of its own
])
def test_CONTROL_only_one_declared_name_with_every_word_clears_an_entry(entry, source):
    assert mend.reason(entry, source, CARD_ASK, True) is None


def test_the_names_a_program_declares():
    got = mend.names(_card(["Drift", "Cash flow"], switches=1))
    assert got == ["group a", "rows", "drift", "cash flow"]
    assert mend.names(None) == [] and mend.names("") == []


# ═══ 2. switch: the entry asks only for switches, and the program has them ═══════════════════════════════════════
def test_THE_CASE_every_row_switchable_is_not_said_missing_over_a_table_of_switches():
    assert output_budget.big_ask(CARD_ASK)
    quiet = _card(["a", "b"], switches=3)                       # names none of the ask's words: the door lists by name
    assert _next({"source": quiet, "later": ["each row with its own switch"]}) == {"reply": SAID}
    assert mend.reason("each row with its own switch", quiet, CARD_ASK, False) == "switch"
    assert mend.reason("each section with an on/off toggle", quiet, CARD_ASK, True) == "switch"


@pytest.mark.parametrize("entry, switches", [
    ("each row with its own switch", 1),                                # one on/off setting is not "every row"
    ("each row with its own switch", 0),
    ("a switchable volume pane", 3),                            # a part of its own that should also switch
    ("every row coloured", 3),                                  # not about switches at all
])
def test_CONTROL_a_switch_entry_stays_when_the_program_does_not_show_it(entry, switches):
    assert mend.reason(entry, _card(["a", "b"], switches=switches), CARD_ASK, True) is None


# ═══ 3. code: the entry is program text, not a part ══════════════════════════════════════════════════════════════
# a study in another platform's words (this file's own, in no real platform's exact grammar)
PASTED = """Port this for me please:
input span = 12;
input riskPart = 0.5;
def midLine = Average(close, span);
def pulledIn = low < midLine and close > midLine;
def loudBar = volume > Average(volume, 40);
plot Go = pulledIn[1] and loudBar;
"""
PORTED = ("indicator({ name: 'Port', pane: 'price', inputs: { span: { type: 'int', default: 12, label: 'Span' } }, "
          "outputs: { go: { type: 'marker', label: 'Go' } }, compute(bar) { const m = bar.ta.sma('close', bar.input.span); "
          "return { go: bar.past('low', 1) < m && bar.close > m } } })")


@pytest.mark.parametrize("entry", ["pulledIn[1]", "Average(volume, 40)", "riskPart", "loudBar", "midLine = Average(close, span)",
                                   "low < midLine"])
def test_THE_CASE_a_piece_of_pasted_code_the_writer_listed_is_not_a_part(entry):
    assert mend.reason(entry, PORTED, PASTED, True) == "code"
    assert _next({"source": PORTED, "later": [entry]}, PASTED) == {"reply": SAID}


@pytest.mark.parametrize("entry, asked", [
    ("RSI(14) filter", CARD_ASK),                               # a member writes a length in brackets: a part
    ("MACD", PASTED),                                           # a name in capitals is not an identifier of the paste
    ("the alert", PASTED),
    ("McClellan", CARD_ASK),                                    # a proper name, in an ask with no code
    ("someOther", PASTED),                                      # an identifier the paste does not hold
])
def test_CONTROL_a_part_in_a_members_words_is_never_read_as_code(entry, asked):
    assert mend.reason(entry, PORTED, asked, True) is None


def test_an_index_or_an_assignment_is_code_in_any_ask():
    assert mend.code_token("wasUp[1]", CARD_ASK) and mend.code_token("len = 20", CARD_ASK) and mend.code_token("a == b", CARD_ASK)
    assert not mend.code_token("price >= 20", CARD_ASK) and not mend.code_token("arrow => label", CARD_ASK)


# ═══ 4. clause: half of a rule about a name too short to read off a program (the door's list only) ═══════════════
def test_THE_CASE_half_of_a_rule_about_a_one_letter_grade_is_not_a_part():
    assert mend.reason("B when drift", WHOLE.replace("Drift", "Up"), CARD_ASK, False) == "clause"
    assert mend.short_rule("L2 if both hold") and mend.short_rule("C unless thrust")


@pytest.mark.parametrize("entry, own", [
    ("B when drift", True),                                     # the writer's own list is the writer's account
    ("arrow when thrust turns", False),                         # a subject long enough to be read: still listed
    ("when thrust turns", False),                               # no subject before the rule word
    ("B grade", False),                                         # no rule
])
def test_CONTROL_a_rule_entry_stays_unless_the_door_listed_it_about_a_short_name(entry, own):
    assert mend.reason(entry, _card(["Up"]), CARD_ASK, own) is None


# ═══ the list as the member reads it ═════════════════════════════════════════════════════════════════════════════
def test_only_the_parts_really_left_out_are_said_and_pressed():
    out = _next({"source": NO_CASH_FLOW, "later": ["squeeze", "cash flow", "each row with its own switch", "pulledIn[1]"]})
    assert out["reply"] == SAID + " Not added yet: cash flow."
    assert out["next_step"]["message"] == "Add these to it, keeping everything it has now: cash flow."


def test_the_doors_own_list_by_name_is_mended_too():
    """The door lists a piece of the ask whose words the program names nowhere; a switch entry over switches is not one."""
    assert output_budget.unbuilt_parts(CARD_ASK, WHOLE, SAID) == ["each row with its own switch"]
    assert _next({"source": WHOLE}) == {"reply": SAID}
    bare = _card(ALL_ROWS, switches=0)                          # CONTROL: no switches, so it is still listed
    assert _next({"source": bare})["reply"] == SAID + " Not added yet: each row with its own switch."
    # ... and a part the program names nowhere stays beside the entry that goes
    said = _next({"source": NO_CASH_FLOW})["reply"]
    assert said == SAID + " Not added yet: cash flow."


def test_the_older_switch_for_the_list_by_name_still_means_as_it_was(monkeypatch):
    """`DOOR_UNBUILT_NAMED_ONLY=off` asks for the door's list by name exactly as it was: it is not mended either. The
    writer's own list is not that switch's, and is."""
    from api.services import door_reply_facts
    monkeypatch.setenv(door_reply_facts.PROVABLE_ENV, "off")
    assert _next({"source": WHOLE})["reply"] == SAID + " Not added yet: each row with its own switch."
    assert _next({"source": WHOLE, "later": ["cash flow"]}) == {"reply": SAID}


def test_a_part_the_writer_cannot_build_is_untouched():
    """`not_built` is said by another line; with it set the door lists nothing by name, and nothing is mended in."""
    answer = {"source": NO_CASH_FLOW, "not_built": ["cash flow"]}
    assert _next(answer) == {"reply": SAID}


SWITCH_OFF_FIXTURES = [
    ({"source": WHOLE, "later": ["cash flow"]}, CARD_ASK),
    ({"source": _card(["a", "b"]), "later": ["each row with its own switch"]}, CARD_ASK),
    ({"source": PORTED, "later": ["pulledIn[1]", "riskPart"]}, PASTED),
    ({"source": WHOLE}, CARD_ASK),
    ({"source": NO_CASH_FLOW, "later": ["cash flow"]}, CARD_ASK),
    ({"source": _card(ALL_ROWS, switches=0)}, CARD_ASK),
]


@pytest.mark.parametrize("answer, asked", SWITCH_OFF_FIXTURES)
def test_the_switch_off_is_the_list_as_it_was(monkeypatch, answer, asked):
    """Off, `next_parts` says exactly what it said before this module: the writer's list whole, else the list by name."""
    monkeypatch.setenv(mend.MEND_ENV, "off")
    got = _next(answer, asked)
    listed = output_budget.later_parts(answer)
    if not listed:
        from api.services import door_reply_facts
        listed = door_reply_facts.named_parts_only(output_budget.unbuilt_parts(asked, answer["source"], SAID), asked)
    if not listed:
        assert got == {"reply": SAID}
    else:
        assert got["reply"] == SAID + " " + output_budget.LATER_LINE.format(parts=", ".join(listed))
        assert got["next_step"]["message"] == output_budget.NEXT_PARTS_MESSAGE.format(parts=", ".join(listed))


def test_the_switch_changes_something_on_four_of_those_fixtures(monkeypatch):
    """The fixtures above can tell on from off (a rail that cannot fail proves nothing)."""
    on = [_next(a, q) for a, q in SWITCH_OFF_FIXTURES]
    monkeypatch.setenv(mend.MEND_ENV, "off")
    off = [_next(a, q) for a, q in SWITCH_OFF_FIXTURES]
    assert [a != b for a, b in zip(on, off)] == [True, True, True, True, False, False]


# ═══ the trace: what was dropped, by its reason, never the member's words ════════════════════════════════════════
def test_the_drop_is_traced_by_reason_and_only_once():
    lane_trace: dict = {}
    result = {"reply": "x"}
    mend.mended(["cash flow", "each row with its own switch", "thrust alerts"], {"source": WHOLE}, CARD_ASK, True)
    assert mend.traced(result, lane_trace) is result and lane_trace == {mend.TRACE_KEY: ["named", "switch"]}
    again: dict = {}
    mend.traced(result, again)                                  # read once: a later turn never inherits it
    assert again == {}
    mend.mended(["thrust alerts"], {"source": WHOLE}, CARD_ASK, True)       # nothing dropped: nothing traced
    mend.traced(result, again)
    assert again == {}


def test_the_trace_key_is_a_route_the_store_accepts():
    assert mend.TRACE_KEY in dconv.JS_STEP_FLAGS
    assert dconv.routes_of({"js": {mend.TRACE_KEY: ["named"]}}) == f"js:{mend.TRACE_KEY}"
    assert f"js:{mend.TRACE_KEY}" in dconv.route_names()


def test_nothing_here_raises_on_anything():
    for bad in (None, 3, [], {"later": 5}, "text"):
        assert mend.mended(bad, bad, bad, True) == (bad if isinstance(bad, list) else [])
        assert mend.reason(bad, bad, bad, False) is None
        assert mend.traced(bad, bad) is bad
    assert mend.mended(["a part"], None, None, False) == ["a part"]


# ═══ THE TURN: the rule is on the path a member's reply takes ════════════════════════════════════════════════════
def _turn(conv, model, source, later):  # noqa: F811
    answer = js_writes(source, SAID)
    answer.content[0].input["later"] = list(later)
    answer.content[0].input["name"] = "Health card"
    model([answer] * 3)
    return conv.converse(CARD_ASK, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS)


def test_THE_TURN_a_list_of_parts_the_build_has_is_not_said_and_not_offered(conv, clean_env, model, lane):  # noqa: F811
    r = _turn(conv, model, WHOLE, ["cash flow", "each row with its own switch"])
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert "Not added yet" not in r["reply"] and "next_step" not in r
    assert "js:" + mend.TRACE_KEY in (r["usage"]["routes"] or "").split(",")


def test_THE_TURN_CONTROL_a_part_left_out_is_said_and_offered(conv, clean_env, model, lane):  # noqa: F811
    r = _turn(conv, model, NO_CASH_FLOW, ["cash flow"])
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert "Not added yet: cash flow." in r["reply"] and r["next_step"]["label"] == output_budget.NEXT_PARTS_LABEL
    assert "js:" + mend.TRACE_KEY not in (r["usage"].get("routes") or "").split(",")


def test_THE_TURN_CONTROL_the_switch_off_says_the_writers_list_whole(conv, clean_env, model, lane, monkeypatch):  # noqa: F811
    monkeypatch.setenv(mend.MEND_ENV, "off")
    r = _turn(conv, model, WHOLE, ["cash flow", "each row with its own switch"])
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert "Not added yet: cash flow, each row with its own switch." in r["reply"]
    assert r["next_step"]["message"].startswith("Add these to it, keeping everything it has now: cash flow, each row with its own switch.")
