"""⭐⭐ (2026-12-02, follow-up to #3764, N4c) "LEVEL 2" ON A PRICE-LEVEL LINE IS A PRICE LEVEL, NOT THE ORDER BOOK.

A name or a line label carries none of the member's words. After #3764 a bare "Level 2" / "L2" in a label read as the
order book with nothing around it, so a pivot's or a fib's natural label ("Level 2", "Camarilla L2", "Level 2 (S2)") was
a NAMED fake, refused hard, and on the last attempt the build dead-ended (and the repair told the model to deny the
order book on a fib answer). Requests had the same blind spot: "camarilla pivots with H2 and L2", "take profit at level
2", "the level 2 retracement" and "draw level 2 and level 3 of the pivots" were told the book is not held.

Now (`data_catalogue.presents`, `ORDER_BOOK_BARE` / `ORDER_BOOK_STRONG`):
* in a name, a label or a reply sentence a bare "level 2" / "L2" is the book only beside a book word (imbalance,
  pressure, flow, heat..., depth, book, quotes, bid, ask, proxy) or when the turn asked for the book;
* in a request it is a price level when its clause names a support, a resistance, a pivot (Camarilla, Woodie), a fib or
  retracement, a profit target or RSI anywhere, before or after it.
The fakes stay refused ("Book pressure", "Level 2 imbalance", "Level II pressure", "L2 Imbalance", "L2 proxy") and the
book requests keep their note ("show level 2", "L2 heatmap"). Texts are paraphrases (the repo is public).
"""
from __future__ import annotations

import json

import pytest

from api.services import data_catalogue
from api.services import definition_conversation as dc
from tests.test_door_general_variety_dec2 import DAILY, EMA20, SPREAD, labelled, notes_of
from tests.test_p2_truth_server import CLOSE, call, conv, emits, empty_view, model, num  # noqa: F401 -- fixtures
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


def book_asked(words):
    return "order_book" in [f["id"] for f in data_catalogue.impossible_asked(words)]


# ── the labels a pivot or a fib line is naturally given ──────────────────────────────────────────────────────────────

PRICE_LABELS = ["Level 2", "R2 (level 2)", "Level 2 retracement", "Camarilla level 2", "Camarilla L2", "Pivot L2",
                "Woodie L2", "Level 2 (S2)"]


@pytest.mark.parametrize("label", PRICE_LABELS)
@pytest.mark.parametrize("words", [None, "draw the fib and mark level 2", "camarilla pivots with H2 and L2"])
def test_THE_FINDING_a_price_level_label_is_no_named_fake(label, words):
    answer = labelled(call("ema", CLOSE, num(20)), label, placement="price", reply="Drew the level.")
    dc.check_no_data_builds(answer, words)
    assert dc.fail_soft(answer, dc.check_no_data_builds, words, final=True, softened=[])["ops"] == answer["ops"]


def test_at_the_door_a_fib_level_labelled_level_2_lands_first_time_with_no_order_book_line(conv, clean_env, model):
    answer = labelled(call("ema", CLOSE, num(20)), "Level 2", name="Fib levels", placement="price",
                      reply="Drew the fib's second level.")
    client = model([emits(answer)])
    r = conv.converse("draw the fib and mark level 2", user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 1 and r["ok"] is True and r["envelope"]["ops"], r.get("gate")
    assert "envelope:no-data-build" not in json.dumps(r.get("refused_attempts"))
    assert "order book" not in r["envelope"]["reply"].lower(), r["envelope"]["reply"]


# ── the fakes stay fakes ─────────────────────────────────────────────────────────────────────────────────────────────

FAKES = [labelled(SPREAD, "Book pressure", reply="Built."),
         labelled(SPREAD, "Level 2 imbalance", reply="Built."),
         labelled(SPREAD, "Level II pressure", reply="Built."),
         labelled(SPREAD, "Volume avg", name="L2 Imbalance", reply="Built."),
         labelled(SPREAD, "L2 proxy", reply="Built."),
         labelled(SPREAD, "Level 2 heatmap", reply="Built.")]


@pytest.mark.parametrize("answer", FAKES)
@pytest.mark.parametrize("words", [None, "draw the fib and mark level 2"])
def test_REVIEW_N4c_a_label_with_a_book_word_is_still_a_named_fake_even_on_the_last_attempt(answer, words):
    with pytest.raises(dc._Refused) as raised:
        dc.check_no_data_builds(answer, words)
    assert raised.value.gate == "envelope:no-data-build"
    with pytest.raises(dc._Refused):
        dc.fail_soft(answer, dc.check_no_data_builds, words, final=True, softened=[])


def test_REVIEW_N4c_when_the_turn_asked_for_the_book_a_line_called_level_2_is_the_fake():
    answer = labelled(SPREAD, "Level 2", reply="Built.")
    dc.check_no_data_builds(answer, "draw the fib and mark level 2")               # a price level: lands
    with pytest.raises(dc._Refused):
        dc.check_no_data_builds(answer, "show level 2")                          # the book was asked: a fake


def test_REVIEW_N4c_at_the_door_the_turns_words_reach_the_gate(conv, clean_env, model):
    said = labelled(SPREAD, "Volume spread average", reply="UCT does not hold the order book; this is volume.")
    client = model([emits(labelled(SPREAD, "Level 2", reply="Built.")), emits(said)])
    r = conv.converse("show level 2", user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True
    assert "envelope:no-data-build" in json.dumps(r.get("refused_attempts"))


@pytest.mark.parametrize("reply, words, refused", [
    ("Marked level 2 of the pivots.", None, False),
    ("Plotted Level 2.", None, False),                    # no book word, the book not asked: a price level
    ("Plotted Level 2.", "show level 2", True),           # the book asked: presenting it
    ("Plotted the L2 imbalance.", None, True),
])
def test_REVIEW_N4c_a_reply_sentence_is_judged_by_the_same_rule(reply, words, refused):
    answer = labelled(call("ema", CLOSE, num(20)), "EMA 20", placement="price", reply=reply)
    if refused:
        with pytest.raises(dc._Refused):
            dc.check_no_data_builds(answer, words)
    else:
        dc.check_no_data_builds(answer, words)


# ── the request side: a price level is not told the book is missing; the book still is ──────────────────────────────

PRICE_REQUESTS = ["camarilla pivots with H2 and L2", "take profit at level 2", "the level 2 retracement",
                  "draw level 2 and level 3 of the pivots", "woodie pivots with L2 marked", "a target at level two",
                  "alert me on a level 2 crossover", "mark the level 2 line"]


@pytest.mark.parametrize("words", PRICE_REQUESTS)
def test_THE_FINDING_a_level_two_named_as_a_price_level_is_no_order_book_request(words):
    assert not book_asked(words)


@pytest.mark.parametrize("words", PRICE_REQUESTS[:4])
def test_at_the_door_a_price_level_request_carries_no_impossible_data_note(conv, clean_env, model, words):
    # the note is what the first call is told (the answer itself may be sent back by other gates: not judged here)
    client = model([emits(EMA20), emits(EMA20), emits(EMA20)])
    conv.converse(words, user_id="u1", view=empty_view(0), chart=DAILY)
    got = notes_of(client.calls[0]).get("impossible_data") or []
    assert "order_book" not in [g["family"] for g in got], got


@pytest.mark.parametrize("words", ["show level 2", "an L2 heatmap", "show me level 2", "put level II on the chart",
                                   "plot the level 2 imbalance", "the level 2 quotes, with support marked"])
def test_CONTROL_a_request_for_the_book_keeps_its_note(words):
    assert book_asked(words)
