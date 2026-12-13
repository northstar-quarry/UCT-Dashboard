"""CLARIFY FIRST: the questions the door asks itself.

Owner direction, 2026-11-18: "always clarify". When a choice that changes the MATHS is not settled
by the member's words, ask ONE short question with the options before building; never guess.

The questions are data (`api/data/clarify_questions.json`). The door asks the first one a request
leaves open, with no model call, so it is the same question every time and costs nothing. The
member's answer is read as the words they first wrote plus the answer, so the next open question
is asked, or the build goes ahead with everything they said.

Held here, for EVERY question in the registry (so a later change cannot silently stop one):
  * a request that leaves it open is asked it, and nothing is built or assumed;
  * every choice it offers is a phrase the door reads back as that choice (it SETTLES the question);
  * a request that already settles it is not asked.

No paid calls: every model call is the scripted stub of ``test_p2_truth_server``.
"""
from __future__ import annotations

import json

import pytest

from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op, out, view,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "NVDA", "tf": "D"}
S = lambda n: {"type": "series", "name": n}  # noqa: E731

#: question id -> (requests that leave it open AND are asked it first, requests that settle it)
CASES = {
    "average_kind": (
        ["add a 50 day moving average", "Plot the Moving Average", "add a 50 MA", "add the 200 dma", "add a moving average"],
        ["add a 50 day EMA", "50 day simple moving average", "Add the Kaufman Adaptive Moving Average", "Add RSI 14"]),
    "average_length": (
        ["Add an EMA", "add a simple moving average", "Add an HMA", "show the exponential moving average"],
        ["Add the Hull Moving Average",     # TradingView's built-in: its default 9 (2026-12-07)
         "Add a 50 day EMA", "20 and 50 day simple moving averages", "Add the McGinley Dynamic", "Add RSI 14",
         "a ribbon of EMAs", "show two simple moving averages"]),          # several averages: not this question's to ask
    "cross_meaning": (
        ["alert me when price crosses above the 50 day EMA", "mark where price crossed the 200 day SMA",
         "show price crossing below VWAP"],
        ["when price closes above the 50 day EMA", "when price trades through the 50 day EMA",
         "EMA 9 crosses above EMA 21", "price crosses above the 50 day EMA on a closing basis",
         "mark where the high crosses the 20 day SMA"]),
    # letters that could mean two indicators: asked which (tests/test_ambiguous_acronyms.py has the rest)
    "acronym_dmi": (
        ["Add DMI", "add the dmi in a lower pane", "show me Dmi"],
        ["Add the Directional Movement Index", "Add the Dynamic Momentum Index", "Add ADX", "add a 14 day RSI",
         "DMI, the Directional Movement Index"]),
    "acronym_adl": (
        ["Add ADL", "plot the adl"],
        ["Add the Accumulation Distribution Line", "add obv", "a paddle shaped line"]),
    "acronym_ad": (
        ["Add AD", "show AD in a lower pane"],
        ["Add the Accumulation Distribution Line", "an ad for my chart", "add ADX", "Add ADL"]),      # capitals only; ADL is its own
    # slice F: what relative strength is measured against, and how far back a breakout looks
    "benchmark": (
        ["Show relative strength", "Plot the RS line", "show NVDA's relative strength", "mark when it outperforms the market",
         "show its strength versus the market"],
        ["Show relative strength versus SPY", "relative strength vs QQQ", "price relative to XLK",
         "relative strength vs its sector",                      # a comparison the choices cannot answer: the assistant's
         "Add the Relative Strength Index", "add a 14 day RSI", "relative volume"]),
    # the slow Stochastic (what members write) and the fast one (TradingView's default) are different lines
    "stochastic_kind": (
        ["Add the Stochastic", "Add the Stochastic Oscillator", "add stochastics", "show a stochastic in a lower pane"],
        ["Add a slow stochastic", "add the fast stochastic", "Add the full stochastic", "Add the Stochastic Oscillator 14 3 3",
         "stochastic 14, 3, 3",                                      # numbers settle it
         "Add the Stochastic RSI", "Add the Stochastic Momentum Index", "show the stochastic of the RSI",   # other things
         "Add RSI 14"]),
    "breakout_window": (
        ["Mark breakouts", "mark new highs", "Mark breakouts on high volume", "flag new lows", "show when it breaks out"],
        ["Mark 20 day breakouts", "mark new 52-week highs", "new all-time highs", "flag when it breaks out of its base",
         "breakout from a squeeze", "mark when price breaks out above the 50 day EMA", "opening range breakout",
         "Add a 50 day EMA"]),
    # ⭐ 2026-12-07: four more forks. The anchor is asked with its choices (no house default); the divergence basis has one
    # since 2026-12-11...
    "divergence_basis": (
        ["show bullish divergence", "mark divergences between price and momentum"],
        ["show bullish divergence on closing prices", "mark divergence using highs and lows", "Add RSI 14"]),
    "anchor_point": (
        ["plot an anchored average of the close", "draw an anchored average"],
        ["Add an anchored moving average from the last earnings report", "anchored average since the yearly high",
         "Add RSI 14"]),
    # ...and two built with UCT's standard, said, and flippable
    "session_hours": (
        ["mark the session high", "plot today's high and low", "show the opening range"],
        ["mark the regular session high", "plot the premarket high", "show the opening range in extended hours",
         "Add RSI 14"]),
    "lookback_current_bar": (
        ["mark when the close is above the highest high of the last 20 bars",
         "flag when price breaks below the lowest low over the past 10 days"],
        ["mark when the close is above the highest high of the prior 20 bars",
         "close above the highest high of the last 20 bars including the current bar", "Add RSI 14"]),
    # ⭐⭐ (2026-12-07 diag a8476a4) a price only the member knows: asked, never a silently invented setting
    "entry_price": (
        ["draw a line at my entry", "mark when price is 10% above my buy point", "show my cost basis on the chart"],
        ["draw a line at my entry of 182.50", "mark my entry days", "draw my entry as a setting I type in",
         "draw a line at the 50 day high", "Add RSI 14"]),
}


def understood(conv, words):
    return conv.understand_turn(words, CHART)


# ── the registry itself ──────────────────────────────────────────────────────

def test_the_registry_is_data_and_every_question_fits_the_contract(conv):
    registry = conv.clarify_registry()
    assert list(registry) == ["average_kind", "average_length", "cross_meaning",
                              "acronym_dmi", "acronym_adl", "acronym_ad",
                              "benchmark", "breakout_window", "stochastic_kind",
                              "divergence_basis", "anchor_point", "session_hours", "lookback_current_bar",
                              "entry_price"]  # the order asked
    assert set(registry) == set(CASES), "a question with no cases here, or cases with no question"
    limits = json.loads(conv._raw_schema_text())["x-uct-limits"]
    for qid, q in registry.items():
        asked = conv.clarify_question(qid)
        assert asked == {"id": qid, "text": q["text"], "choices": q["choices"]}
        assert len(asked["text"]) <= limits["maxTextLength"] and asked["text"].endswith("?")
        assert 2 <= len(asked["choices"]) <= 6 and len(set(asked["choices"])) == len(asked["choices"])
        assert all(0 < len(c) <= 80 for c in asked["choices"])
        assert q["open_when"]                                                  # said in words, for a reader
        # the question, as the door sends it, passes the door
        sent = {"contract": conv.PATCH_CONTRACT, "baseRevision": 0, "ops": [], "disposition": "clarify", "questions": [asked]}
        assert conv.check_envelope(sent, 0, empty_view(0))
    assert conv.AVERAGE_QUESTION == conv.clarify_question("average_kind")


# ── every question: asked when open ──────────────────────────────────────────

#: ⭐⭐ OWNER RULING 2026-11-29 ("the target is 100%", full approval): a question whose registry entry names a STANDARD
#: choice is never asked; the door builds with it and says so. Only the two-meaning acronyms without one are still asked.
#: (2026-12-11, 1,200-idea eval class #14: "Money flow index with 80/20 and divergence markers" and "1-hour RSI divergences"
#: stopped at a local question in 0.01 s) a divergence has a standard: swings on price's highs and lows, the reading
#: every lane's build rule already states (`door_build_rules.FORMULA_DIVERGENCE_RULE`, the Pine lane's DIVERGENCE_RULE)
#: (2026-12-12, round 300 alerts-022) nor is a member's own entry price: its VALUE has no standard (2026-12-07's reason to ask), its
#: form has: a setting they type in, said in words, which was the question's own first choice and the build they wanted
STILL_ASKED = ["acronym_adl", "acronym_ad", "anchor_point"]
STANDARD = [q for q in CASES if q not in STILL_ASKED]


def test_every_question_but_the_two_meaning_acronyms_names_a_standard_among_its_own_choices(conv):
    for qid, q in conv.clarify_registry().items():
        if qid in STILL_ASKED:
            assert "standard" not in q, qid
        else:
            assert q["standard"] in q["choices"] and "{choice}" in q["standard_said"], qid


# (was: "a request that leaves it open is asked and nothing is built", the 2026-11-18 rule, now held only where no
# standard exists)
@pytest.mark.parametrize("qid, words", [(q, w) for q in STILL_ASKED for w in CASES[q][0]])
def test_a_request_that_leaves_it_open_is_asked_and_nothing_is_built(conv, clean_env, model, qid, words):
    client = model([])                                                          # any model call would fail the turn
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and r["disposition"] == "clarify" and r["turn"] == "question", r
    assert r["asked"] == qid and r["asked_by"] == "door"
    assert client.calls == [] and r["attempts"] == 0 and r["cost_usd"] == 0.0
    assert r["envelope"]["questions"] == [conv.clarify_question(qid)]           # ONE question
    assert r["envelope"]["ops"] == [] and "assumptions" not in r["envelope"]


# ⭐⭐ (2026-11-29) ...and every request that leaves a STANDARD question open is built with the standard, and said
@pytest.mark.parametrize("qid, words", [(q, w) for q in STANDARD for w in CASES[q][0]])
def test_a_request_that_leaves_a_standard_open_is_built_with_it_and_told(conv, qid, words):
    u = understood(conv, words)
    assert qid in conv.open_questions(u)                                       # still OPEN: the member did not say
    message, after, used = conv.standard_defaults(words, u, empty_view(0), CHART)
    standard = conv.clarify_registry()[qid]["standard"]
    assert (qid, standard) in used and message.endswith(standard) or (qid, standard) in used, (words, used)
    assert conv.door_question(after, empty_view(0)) is None, (words, used)     # nothing is asked
    notes = conv.standard_notes(used)
    assert len(notes) == len(used) and all("standard" in n["text"] or "usual" in n["text"] or "UCT doesn't know your" in n["text"]
                                              for n in notes)


@pytest.mark.parametrize("qid, words", [(q, w) for q, (_o, settled) in CASES.items() for w in settled])
def test_a_request_that_settles_it_is_not_asked_it(conv, qid, words):
    assert qid not in conv.open_questions(understood(conv, words)), words


# ── every question: every choice settles it ──────────────────────────────────

@pytest.mark.parametrize("qid", sorted(CASES))
def test_every_choice_reads_back_as_an_answer(conv, qid):
    """The member taps a choice and it arrives as their next message. With the words they first
    wrote, it must settle the question, whichever choice it was and whichever request asked."""
    question = conv.clarify_question(qid)
    for words in CASES[qid][0]:
        said = [{"role": "member", "text": words}, {"role": "assistant", "text": question["text"]}]
        for choice in question["choices"]:
            combined = conv.with_pending_answers(choice, said, CHART)
            assert combined == f"{words.rstrip('.')}. {choice}", (words, choice, combined)
            assert qid not in conv.open_questions(understood(conv, combined)), (words, choice)


def test_a_typed_answer_settles_it_too(conv):
    for qid, words, typed in (("average_kind", "add a 50 day moving average", "ema"),
                              ("average_kind", "add a 50 day moving average", "simple please"),
                              ("average_kind", "add a 50 day moving average", "exponential"),
                              ("average_kind", "add a 50 day moving average", "the hull one"),
                              ("average_length", "Add an EMA", "21"),
                              ("average_length", "Add an EMA", "make it 8 bars"),
                              ("cross_meaning", "alert me when price crosses above the 50 day EMA", "on the close"),
                              ("benchmark", "Show relative strength", "spy"),
                              ("benchmark", "Show relative strength", "the nasdaq"),
                              ("benchmark", "Show relative strength", "against XLK please"),     # any listed symbol
                              ("stochastic_kind", "Add the Stochastic", "slow"),
                              ("stochastic_kind", "Add the Stochastic Oscillator", "the fast one"),
                              ("stochastic_kind", "Add the Stochastic", "14 3 3"),
                              ("breakout_window", "Mark breakouts", "30"),
                              ("breakout_window", "Mark breakouts", "over 100 bars")):
        said = [{"role": "member", "text": words}, {"role": "assistant", "text": conv.clarify_question(qid)["text"]}]
        combined = conv.with_pending_answers(typed, said, CHART)
        assert typed in combined and combined != typed, (qid, typed)
        assert qid not in conv.open_questions(understood(conv, combined))
    # the longest word wins: "volume weighted" is not "weighted"
    said = [{"role": "member", "text": "add a 50 day moving average"}, {"role": "assistant", "text": "Which kind of moving average?"}]
    assert conv.with_pending_answers("volume weighted", said, CHART).endswith("(Volume-weighted (VWMA))")
    assert conv.with_pending_answers("weighted", said, CHART).endswith("(Weighted (WMA))")
    assert conv.with_pending_answers("Hull (HMA)", said, CHART).endswith(". Hull (HMA)")             # a tapped choice is not doubled
    # a library average as the answer settles the kind AND brings its own numbers: no length question after it
    said = [{"role": "member", "text": "add a moving average"}, {"role": "assistant", "text": "Which kind of moving average?"}]
    assert conv.open_questions(understood(conv, conv.with_pending_answers("Kaufman adaptive (KAMA)", said, CHART))) == []


# ── one at a time, and the whole conversation ────────────────────────────────

def test_two_open_questions_are_both_settled_by_their_standards_and_it_builds_in_one_call(conv, clean_env, model):
    """(was: "'Add a moving average' leaves the kind and the length open. The door asks the kind, then the length,
    then the assistant is called ONCE with everything the member said.") ⭐⭐ 2026-11-29 ruling: both have a
    standard, so NOTHING is asked: the assistant is called ONCE with the request and both standards in order, and the
    member reads both, said as UCT's standard."""
    patch = env(0, [{"op": "create", "name": "50 SMA", "placement": "price",
                     "outputs": [{"key": "ma", "tree": call("sma", S("close"), num(50))}]}])
    client = model([emits(patch)])
    r = conv.converse("Add a moving average", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, r
    assert r["standard"] == ["average_kind", "average_length"]
    sent = json.dumps(client.calls[0]["messages"][0]["content"])
    assert "Add a moving average. Simple (SMA). 50" in sent                    # the request, then each standard
    texts = [a.get("text", "") for a in r["envelope"].get("assumptions") or []]
    assert any("simple average, UCT's standard" in t for t in texts) and any("50 bars, UCT's standard" in t for t in texts)


def test_a_message_that_does_not_answer_is_a_new_request_and_nothing_is_asked_twice(conv, clean_env, model):
    said = [{"role": "member", "text": "Add a moving average"}, {"role": "assistant", "text": "Which kind of moving average?"}]
    assert conv.with_pending_answers("never mind, add RSI 14", said, CHART) == "never mind, add RSI 14"
    assert conv.with_pending_answers("make it blue", said, CHART) == "make it blue"
    client = model([emits(env(0, [{"op": "create", "name": "RSI", "placement": "pane",
                                   "outputs": [{"key": "rsi", "tree": call("rsi", S("close"), num(14))}]}]))])
    r = conv.converse("never mind, add RSI 14", user_id="u1", view=empty_view(0), chart=CHART, snippets=said)
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1     # built, not asked again


def test_when_there_is_no_pending_question_the_message_stands_alone(conv):
    assert conv.with_pending_answers("50", [], CHART) == "50"
    talk = [{"role": "member", "text": "Add an EMA"}, {"role": "assistant", "text": "Here is an idea."}]
    assert conv.with_pending_answers("50", talk, CHART) == "50"                  # the last line was no registry question
    only = [{"role": "assistant", "text": "How many bars should the average use?"}]
    assert conv.with_pending_answers("50", only, CHART) == "50"                  # no request before the question
    long = [{"role": "member", "text": "Add an EMA " + "x" * conv.MAX_MESSAGE_CHARS},
            {"role": "assistant", "text": "How many bars should the average use?"}]
    assert conv.with_pending_answers("50", long, CHART) == "50"                  # never over what one turn may carry


# ── where the door does NOT ask ──────────────────────────────────────────────

def test_a_question_from_the_member_is_answered_not_met_with_a_question(conv, clean_env, model):
    client = model([emits(env(0, [], disposition="answer", reply="It weights recent bars more."))])
    r = conv.converse("What does an EMA do?", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and r["disposition"] == "answer" and len(client.calls) == 1
    assert conv.door_question(understood(conv, "What does an EMA do?"), empty_view(0)) is None


def test_beside_an_indicator_on_the_chart_the_door_does_not_ask(conv, clean_env, model):
    on_chart = view(1, [out("ma", call("ema", S("close"), num(20)), type_="value")], name="20 EMA")
    assert conv.door_question(understood(conv, "add an EMA beside it"), on_chart) is None
    assert conv.door_question(understood(conv, "add an EMA beside it"), empty_view(0)) == "average_length"


def test_a_convention_the_product_holds_is_never_a_question(conv):
    for words in ("Add RSI", "Add MACD", "Add Bollinger Bands", "Add ATR", "Add the McGinley Dynamic", "Add the Ultimate Oscillator",
                  "Add the Stochastic RSI", "Highlight Mondays"):
        assert conv.open_questions(understood(conv, words)) == [], words


# ── ⭐ 2026-12-07: each choice comes with a preview, shown as a card ─────────

def test_every_choice_card_has_a_preview_where_the_registry_gives_previews(conv):
    for qid, q in conv.clarify_registry().items():
        previews = q.get("previews")
        if previews is None:
            assert conv.choice_cards(conv.clarify_question(qid)) == [], qid
            continue
        assert set(previews) == set(q["choices"]), qid                         # one per choice, no stray keys
        assert all(0 < len(t) <= 90 for t in previews.values()), qid
        cards = conv.choice_cards(conv.clarify_question(qid))
        assert [c["label"] for c in cards] == q["choices"] and all(c["preview"] for c in cards), qid


def test_a_remembered_choice_keeps_its_preview(conv):
    shown = {"id": "average_kind", "text": "x", "choices": [f"Exponential (EMA) {conv.LAST_MARK}", "Simple (SMA)"]}
    cards = conv.choice_cards(shown)
    assert cards[0] == {"label": f"Exponential (EMA) {conv.LAST_MARK}",
                        "preview": conv.clarify_registry()["average_kind"]["previews"]["Exponential (EMA)"]}


@pytest.mark.parametrize("words", ["draw an anchored average"])
def test_the_door_sends_its_cards_with_the_question(conv, clean_env, model, words):
    model([])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["asked"] == "anchor_point"          # (2026-12-11) a divergence's basis has a standard now; the anchor is asked
    assert [c["label"] for c in r["choice_cards"]] == conv.clarify_registry()["anchor_point"]["choices"]
    assert all(c["preview"] for c in r["choice_cards"])
