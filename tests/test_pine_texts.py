"""Pine v6 TRIPLE-QUOTED TEXT, read by the three Python readers that walked quotes on their own (2026-12-23).

Engine 145 reads `\"\"\"...\"\"\"` and `'''...'''` as one text that may run over lines (`pine.js::lexPine`, mirrored by
`runtime_repaint.lex`). `door_pine_silence`, `pine_authoring` and `tools/pine_coverage/language_coverage.py` read
texts with `api/services/pine_texts.py` now. Each case below has a control that fails when the reader reads the text's
lines as code: the same lines written as CODE are found.
"""
from __future__ import annotations

import random

from api.services import door_pine_silence as dps
from api.services import pine_authoring as pa
from api.services import pine_texts
from api.services import runtime_repaint
from tools.pine_coverage import language_coverage as lc

#: lines that look like code: a call of each kind the readers look for, a comment marker, an apostrophe and quotes
LOOKS_LIKE_CODE = (
    "alertcondition(close > open, \"Fake alert\")\n"
    "plot(high, \"Fake plot\")\n"
    "x = request.security(\"MSFT\", \"W\", close)\n"
    "if barstate.islast\n"
    "    ta.fakeCall(close)\n"
    "it's \"quoted\" // not a comment, (an open bracket\n"
    "c = a ? (b ? color.red : color.blue) : color.green\n")

TAIL = ('fast = ta.ema(close, 9)\n'
        'slow = ta.ema(close, 21)\n'
        'spy = request.security("SPY", "D", close)\n'
        'plot(fast, """Fast line""")\n'
        'plot(slow, title = "Slow line")\n'
        'alertcondition(ta.crossover(fast, slow), title = """Cross up""")\n'
        'alertcondition(ta.crossunder(fast, slow), "Cross down")  // it\'s a comment\n')


def _script(quote: str) -> str:
    head = '//@version=6\nindicator("Triple", overlay = true)\n'
    return head + "note = " + quote + "Read me first:\n" + LOOKS_LIKE_CODE + quote + "\n" + TAIL


TRIPLE = _script('"""')
SINGLE_TRIPLE = _script("'''")
#: THE CONTROL: the same lines as code (the text closes before them), so a reader that finds them there can see them
AS_CODE = ('//@version=6\nindicator("Triple", overlay = true)\nnote = "Read me first:"\n'
           + LOOKS_LIKE_CODE.replace("it's \"quoted\" // not a comment, (an open bracket\n", "") + TAIL)


# ── the rule itself: the engine's, held to `runtime_repaint.lex` ─────────────────────────────────────────────────────
def _lex_texts(src):
    try:
        return [t["v"] for t in runtime_repaint.lex(src) if t["k"] == "str"]
    except ValueError:
        return None


def _our_texts(src):
    return [src[a:b] for kind, _s, _e, a, b in pine_texts.spans(src) if kind == "text"]


def test_THE_RULE_a_text_is_read_where_the_engine_reads_it():
    """`runtime_repaint.lex` (the mirror of the engine's own lexer) and `pine_texts` find the same texts in every
    source: the fixtures, the house recipes, and 4,000 seeded sources made of quotes, backslashes, comment marks and
    line breaks. A source the lexer calls unterminated is one whose last text never closes here."""
    rng = random.Random(145)
    sources = [TRIPLE, SINGLE_TRIPLE, AS_CODE] + [r["source"] for r in pa.recipes()]
    sources += ["".join(rng.choice(['"', "'", '"""', "'''", "\\", "/", "//", "\n", "a", " ", "(", ","])
                        for _ in range(rng.randint(0, 24))) for _ in range(4000)]
    for src in sources:
        lexed = _lex_texts(src)
        if lexed is None:
            assert not pine_texts.closed(src), repr(src)
        else:
            assert pine_texts.closed(src) and _our_texts(src) == lexed, repr(src)


def test_a_triple_quoted_text_runs_over_lines_and_holds_quotes_and_comment_marks():
    assert _our_texts(TRIPLE)[1] == "Read me first:\n" + LOOKS_LIKE_CODE
    assert _our_texts(SINGLE_TRIPLE)[1] == "Read me first:\n" + LOOKS_LIKE_CODE
    blanked = pine_texts.texts_blanked(TRIPLE)
    assert len(blanked) == len(TRIPLE) and blanked.count("\n") == TRIPLE.count("\n")
    assert "Fake" not in blanked and "fakeCall" not in blanked and "Fast line" not in blanked
    assert "not a comment" in pine_texts.without_comments(TRIPLE)          # a `//` inside the text is the text's
    assert "it's a comment" not in pine_texts.without_comments(TRIPLE)
    assert pine_texts.text_value('"""Cross\nup"""') == "Cross\nup" and pine_texts.text_value("'x'") == "x"
    assert pine_texts.text_value('"a" + "b"') is None and pine_texts.text_value('"open') is None


# ── door_pine_silence: the alert conditions a script declares ────────────────────────────────────────────────────────
def test_THE_CASE_an_alert_condition_inside_a_triple_quoted_text_is_not_probed():
    want = [("ta.crossover(fast, slow)", "Cross up"), ("ta.crossunder(fast, slow)", "Cross down")]
    for src in (TRIPLE, SINGLE_TRIPLE):
        assert dps.alert_conditions(src) == want
        # without the text's `barstate.islast` line too: a condition read from inside the text is not left out as live
        assert dps.alert_conditions(src.replace("if barstate.islast\n", "")) == want
        # and a text that closes inside a call, so a reading begun inside the text would find its bracket closed
        inside_a_call = src.replace(TAIL, 'label.new(bar_index, high, """\nalertcondition(close < open, "In a label")\n""")\n'
                                    + TAIL)
        assert dps.alert_conditions(inside_a_call) == want


def test_CONTROL_the_same_alert_condition_as_code_is_probed():
    assert ("close > open", "Fake alert") in dps.alert_conditions(AS_CODE)


# ── pine_authoring: requests, the last bar, structure, calls, colour choices ────────────────────────────────────────
def test_THE_CASE_the_authoring_checks_read_no_code_inside_a_triple_quoted_text():
    for src in (TRIPLE, SINGLE_TRIPLE):
        assert pa.other_reads(src) == [("SPY", "D")]
        assert pa.keeps_last_bar(src) is False
        assert pa.compile_problem(src) is None
        assert "ta.fakeCall" not in pa.unconfirmed_calls(src)
        assert pa.flatten_colour_choices(src) == src


def test_CONTROL_the_same_lines_as_code_are_read():
    assert ("MSFT", "W") in pa.other_reads(AS_CODE)
    assert pa.keeps_last_bar(AS_CODE) is True
    assert "ta.fakeCall" in pa.unconfirmed_calls(AS_CODE)
    assert pa.flatten_colour_choices(AS_CODE) != AS_CODE
    unclosed = TRIPLE.replace(LOOKS_LIKE_CODE + '"""', LOOKS_LIKE_CODE)
    assert pa.compile_problem(unclosed).startswith("a string is never closed")


def test_a_triple_quoted_literal_is_resolved_as_its_text():
    src = '//@version=6\nindicator("x")\nsym = """QQQ"""\nv = request.security(sym, \'\'\'W\'\'\', close)\nplot(v)\n'
    assert pa.other_reads(src) == [("QQQ", "W")]


# ── language_coverage: the plots a capture compared ──────────────────────────────────────────────────────────────────
def test_THE_CASE_a_plot_inside_a_triple_quoted_text_is_not_a_plot():
    for src in (TRIPLE, SINGLE_TRIPLE):
        assert lc._plots_of(src) == [("Fast line", "fast"), ("Slow line", "slow")]


def test_CONTROL_the_same_plot_as_code_is_a_plot():
    assert ("Fake plot", "high") in lc._plots_of(AS_CODE)


#: a reference that names the two functions the binding case tells apart
_REF = {"functions": [{"name": "ta.ema", "desc": "Averages."}, {"name": "ta.rsi", "desc": "Strength."},
                      {"name": "plot", "desc": "Plots."}],
        "variables": [{"name": "close"}], "constants": [], "types": [], "keywords": [], "annotations": [],
        "operators": [], "methods": []}


def test_a_binding_inside_a_triple_quoted_text_is_not_a_binding():
    inv = lc.cm.Inventory(_REF)
    src = ('//@version=6\nindicator("x")\nfast = ta.ema(close, 9)\nnote = """\nfast = ta.rsi(close, 3)\n"""\n'
           'plot(fast, "F")\n')
    got = lc.compared_plot_items(src, set(), inv)
    assert ("function", "ta.ema") in got and ("function", "ta.rsi") not in got
    # CONTROL: the same binding as code is the one the plot reads
    assert ("function", "ta.rsi") in lc.compared_plot_items(src.replace('note = """\n', "").replace('\n"""\n', "\n"),
                                                            set(), inv)
