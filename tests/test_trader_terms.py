"""G4 -- TRADER WORDS IN THE CREATE INDICATOR CONVERSATION.

"Pocket pivot", "undercut and rally", "tight closes", "inside week", "distribution day", "follow-through day". Held here:
  * THE FILE IS GROUNDED: every defined term cites a firm artifact that exists (a house indicator, a checked-library
    entry) and its definition holds no number that artifact does not; every asked term names a setup the firm's
    taxonomy carries (`setupGroups.js`), or says it is unpublished;
  * the reader finds each term in the words a member writes, the longest phrase first, never two over one span;
  * a defined term reaches the assistant with its definition, the firm's own formula and the rule for it, and the
    member reads what the word was read as and how to change it, in the read-back of the change;
  * a term the firm has no published rule or number for is ASKED by the door, with no model call, and the answer is
    read as the request plus the answer; a member's own rule settles it; a question about the word is the assistant's;
  * a trader term in no list is never guessed: the instructions say to ask what it should mark.

No paid calls: every model call is the scripted stub of ``test_p2_truth_server``.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from api.services import definition_conversation as dc
from api.services import starter_library, trader_terms
from tests.test_p2_truth_server import CLOSE, call, conv, emits, empty_view, env, model, num  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "AAPL", "tf": "D"}
NUMBER = re.compile(r"\d+(?:\.\d+)?")
NUMBER_WORDS = {"three": "3", "two": "2", "ten": "10"}


def notes_of(sent):
    text = sent["messages"][0]["content"]
    start = text.index("<uct_language_notes>") + len("<uct_language_notes>")
    return json.loads(text[start:text.index("</uct_language_notes>")])


def numbers_in(text):
    words = str(text or "")
    for w, d in NUMBER_WORDS.items():
        words = re.sub(rf"\b{w}\b", d, words)
    return {float(n) for n in NUMBER.findall(words)}


def literals(tree):
    out = set()

    def go(n):
        if isinstance(n, dict):
            if n.get("type") == "num" and isinstance(n.get("value"), (int, float)):
                v = float(n["value"])
                out.update({v, round(v * 100, 6), round((1 - v) * 100, 6), round((v - 1) * 100, 6)})
            if n.get("type") == "offset" and isinstance(n.get("value"), (int, float)):
                out.add(float(n["value"]))
            for a in n.get("args") or []:
                go(a)
    go(tree)
    return out


# ── the file is grounded ──

def test_THE_FILE_every_defined_term_cites_an_artifact_that_exists_and_holds_its_numbers():
    defined = [t for t in trader_terms.terms() if t.get("definition") and "{n}" not in t["definition"]]
    assert {t["id"] for t in defined} >= {"pocket_pivot", "distribution_day", "follow_through_day", "tight_closes",
                                           "inside_week"}
    for t in defined:
        tree = trader_terms.firm_tree(t)
        if t["source"]["kind"] in ("detector", "playbook"):
            # ⭐⭐ (2026-12-01) a house pattern detector's constants, or the firm playbook's own numbers
            assert trader_terms.published_numbers(t), f"{t['id']}: its source {t['source']} publishes no number"
        else:
            assert tree is not None, f"{t['id']}: its source {t['source']} resolves to no tree"
        published = literals(tree) | trader_terms.published_numbers(t)
        house = trader_terms._house(t["source"]["slug"]) if t["source"]["kind"] == "house" else None
        if house:
            published |= numbers_in(house.get("summary"))
        missing = numbers_in(t["definition"]) - published
        assert not missing, f"{t['id']}: {sorted(missing)} is in the definition and not in the cited artifact"


def test_THE_FILE_can_fail_a_number_nobody_published_is_named():
    t = {**trader_terms.term("tight_closes"), "definition": "the last three weekly closes within 2.5% of each other"}
    published = literals(trader_terms.firm_tree(t)) | numbers_in(trader_terms._house("tight_weekly_closes")["summary"])
    assert numbers_in(t["definition"]) - published == {2.5}


def test_THE_FILE_the_checked_pocket_pivot_is_said_in_the_librarys_own_words():
    lib = json.loads(trader_terms.CHECKED_PATH.read_text(encoding="utf-8"))
    entry = next(i for i in lib["indicators"] if i["id"] == "pocket_pivot")
    assert trader_terms.term("pocket_pivot")["definition"] == entry["outputs"][0]["says"]


def test_THE_FILE_every_asked_setup_is_in_the_firms_taxonomy():
    firm = starter_library.setups()
    for t in trader_terms.terms():
        src = t["source"]
        assert src["kind"] in ("house", "checked_library", "chart_twin", "setup", "unpublished", "detector",
                               "playbook", "published"), t["id"]
        if src["kind"] == "published":
            # ⭐⭐ (2026-12-02 final sweep, T237 / T088) a rule its author published in full: who, where, and its tree
            assert src.get("by") and src.get("work") and t["id"] in trader_terms.PUBLISHED_TREES, t["id"]
        if src["kind"] == "detector":
            # every constant it cites is the detector's own, read from the module (never restated)
            assert set(trader_terms.detector_constants(src)) == set(src["constants"]), t["id"]
        if src["kind"] == "playbook":
            assert trader_terms.playbook_text(src["setup"]), f"{t['id']}: no playbook block for {src['setup']!r}"
        if t.get("default"):
            # a question's house default is one of its own choices, cited to the house artifact that uses its number
            assert t["default"] in t["ask"]["choices"], t["id"]
            assert numbers_in(t["default"]) <= trader_terms.published_numbers({"source": t["default_source"]}), t["id"]
        if src["kind"] == "setup":
            assert src["name"] in firm, f"{t['id']}: {src['name']!r} is not in setupGroups.js"
        if src["kind"] in ("setup", "unpublished") and "{n}" not in (t.get("definition") or ""):
            assert t.get("ask") and not t.get("definition"), f"{t['id']}: an unpublished rule is asked, never defined"
        if t.get("ask"):
            q = t["ask"]
            assert re.fullmatch(r"[A-Za-z0-9_-]{1,24}", trader_terms.question_id(t))
            assert len(q["text"]) <= 300 and all(len(c) <= 80 for c in q.get("choices") or [])
            assert "—" not in q["text"] and not any("—" in c for c in q.get("choices") or [])


def test_the_member_sentences_carry_no_em_dash():
    for t in trader_terms.terms():
        for note in trader_terms.door_notes([{"id": t["id"], "wrote": t["phrases"][0], "term": t}], "mark it 20"):
            assert "—" not in note["text"]


# ── the reader ──

@pytest.mark.parametrize("words, ids", [
    ("mark pocket pivots", ["pocket_pivot"]),
    ("Mark an Undercut and Rally of the 20 day low", ["undercut_and_rally"]),
    ("show tight weekly closes", ["tight_closes"]),
    ("shade an inside week", ["inside_week"]),
    ("count distribution days, then a follow-through day", ["distribution_day", "follow_through_day"]),
    ("mark a U&R", ["undercut_and_rally"]),
    ("a 2B reversal", ["two_b_reversal"]),
    ("RSI above 70", []),
    ("insider weeks", []),
    ("pocket pivotal", []),
])
def test_the_reader_finds_the_terms_a_member_writes(words, ids):
    assert [h["id"] for h in trader_terms.found(words)] == ids


def test_the_longest_phrase_wins_and_one_span_is_one_term():
    hits = trader_terms.found("tight weekly closes and tight closes again")
    assert [(h["id"], h["wrote"]) for h in hits] == [("tight_closes", "tight weekly closes")]


# ── a defined term: the assistant is told, the member reads it ──

def test_a_defined_term_reaches_the_assistant_with_its_definition_and_the_firms_formula(conv, clean_env, model):
    tree = call("sma", CLOSE, num(10))
    client = model([emits(env(0, [{"op": "create", "name": "Distribution days", "outputs": [{"tree": tree}]}],
                              reply="Built it."))])
    r = conv.converse("count distribution days", user_id="u1", view=empty_view(0), chart=CHART, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1
    terms = notes_of(client.calls[0])["trader_terms"]
    assert terms[0]["term"] == "distribution_day" and terms[0]["definition"] == trader_terms.term("distribution_day")["definition"]
    assert terms[0]["firm_formula"].startswith("sum(") and terms[0]["rule"] == trader_terms.DEFINED_RULE
    # the member reads what the word was read as, and how to change it
    said = [a for a in r["envelope"]["assumptions"] if a.get("by") == "uct"]
    assert any(a["text"].startswith("“distribution days” is read as UCT's definition: a day the close is down 0.2%")
               and a["text"].endswith("Describe your own rule to change it.") for a in said)


def test_the_checked_pocket_pivot_is_said_once_by_the_named_library():
    """The named library already says it ("Built to UCT's checked formula for Pocket Pivot ..."): a second sentence
    here would be a second authority over one statement (`tests/test_library_pocket_pivot.py` holds it to one note)."""
    hits = trader_terms.found("add the pocket pivot")
    assert [h["id"] for h in hits] == ["pocket_pivot"] and trader_terms.door_notes(hits, "add the pocket pivot") == []
    # and the assistant is still told the definition
    assert trader_terms.turn_notes(hits, "x")["trader_terms"][0]["definition"].startswith("true on an up day")


def test_a_member_who_gives_their_own_number_is_told_theirs_was_built():
    hits = trader_terms.found("tight closes within 1%")
    note = trader_terms.door_notes(hits, "tight closes within 1%")[0]["text"]
    assert note.startswith("“tight closes” is built with the numbers you gave. UCT's definition is: the last three")


def test_an_inside_week_is_said_to_be_read_on_weekly_bars():
    row = trader_terms.turn_notes(trader_terms.found("an inside week"), "an inside week", dc.dc.formula_for)["trader_terms"][0]
    assert row["bars"].startswith("weekly bars") and "prior week's high" in row["definition"]


# ── an unpublished rule or number: the door asks ──

def test_an_undercut_and_rally_is_BUILT_with_the_house_lookback_and_the_others_are_flips(conv, clean_env, model):
    # ⭐⭐ (2026-12-01, capability sweep S124) asked before; UCT's own undercut-and-reclaim detector uses 10 bars
    from api.services.pattern_engine.detectors.uct import uct_undercut_reclaim
    assert uct_undercut_reclaim.UR_RANGE_N == 10
    tree = call("lowest", {"type": "series", "name": "low"}, num(10))
    client = model([emits(env(0, [{"op": "create", "name": "U&R", "outputs": [{"tree": tree}]}], reply="Built it."))])
    r = conv.converse("mark an undercut and rally", user_id="u1", view=empty_view(0), chart=CHART, accepts=["note.by"])
    assert r["ok"] is True and r["turn"] == "patch" and len(client.calls) == 1
    sent = client.calls[0]["messages"][0]["content"]
    assert "mark an undercut and rally. The lowest low of the last 10 bars" in sent
    row = notes_of(client.calls[0])["trader_terms"][0]
    assert row["definition"] == "the bar's low breaks below the lowest low of the prior 10 bars and the bar closes back above that low"
    said = [a["text"] for a in r["envelope"]["assumptions"] if a.get("by") == "uct"]
    assert any("prior 10 bars" in a and "undercut-and-reclaim detector" in a for a in said), said
    flip = next(f for f in r["flips"] if f["id"] == "term:undercut_and_rally")
    assert [c["message"] for c in flip["choices"]] == ["mark an undercut and rally. The lowest low of the last 20 bars",
                                                        "mark an undercut and rally. The lowest low of the last 50 bars"]


def test_THE_RAIL_the_undercut_default_can_fail_a_question_is_still_asked_without_one():
    t = {**trader_terms.term("undercut_and_rally")}
    t.pop("default")
    hits = [{"id": t["id"], "wrote": "undercut and rally", "term": t}]
    assert trader_terms.apply_defaults("mark an undercut and rally", hits) == ("mark an undercut and rally", [])
    assert trader_terms.open_question(hits, "mark an undercut and rally")["id"] == "term-undercut-and-rally"


def test_the_answer_is_read_as_the_request_plus_the_answer(conv, clean_env, model):
    asked = trader_terms.term("undercut_and_rally")["ask"]["text"]
    tree = call("lowest", {"type": "series", "name": "low"}, num(20))
    client = model([emits(env(0, [{"op": "create", "name": "U&R", "outputs": [{"tree": tree}]}], reply="Built it."))])
    r = conv.converse("The lowest low of the last 20 bars", user_id="u1", view=empty_view(0), chart=CHART, accepts=["note.by"],
                      snippets=[{"role": "member", "text": "mark an undercut and rally"},
                                {"role": "assistant", "text": f"Question: {asked}"}])
    assert r["ok"] is True and len(client.calls) == 1
    sent = client.calls[0]["messages"][0]["content"]
    assert "mark an undercut and rally. The lowest low of the last 20 bars" in sent
    row = notes_of(client.calls[0])["trader_terms"][0]
    assert row["definition"] == "the bar's low breaks below the lowest low of the prior 20 bars and the bar closes back above that low"
    assert any("prior 20 bars" in a["text"] for a in r["envelope"]["assumptions"] if a.get("by") == "uct")


def test_an_answer_that_does_not_settle_it_stands_alone():
    asked = trader_terms.term("undercut_and_rally")["ask"]["text"]
    turns = [{"role": "member", "text": "mark an undercut and rally"}, {"role": "assistant", "text": f"Question: {asked}"}]
    assert trader_terms.pending("the usual one", turns) is None
    assert trader_terms.pending("20", turns)["message"] == "mark an undercut and rally. 20"
    assert trader_terms.pending("20", turns[:1]) is None


def test_a_setup_with_no_published_rule_is_asked_and_the_members_rule_settles_it(conv, clean_env, model):
    client = model([])
    r = conv.converse("mark a wedge drop", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["turn"] == "question" and client.calls == [] and r["envelope"]["questions"][0]["id"] == "term-wedge-drop"
    assert "choices" not in r["envelope"]["questions"][0]
    t = trader_terms.term("wedge_drop")
    assert not trader_terms.settled(t, "mark a wedge drop")
    assert trader_terms.settled(t, "mark a wedge drop: the close crosses below the 21 ema")
    row = trader_terms.turn_notes(trader_terms.found("a wedge drop when close crosses below"), "x")["trader_terms"][0]
    assert row["rule"] == trader_terms.MEMBER_RULE and "definition" not in row


@pytest.mark.parametrize("words,term,phrase", [
    ("VCP", "vcp", "15 bars' high-to-low range"),                                 # S109
    ("bull flag", "bull_flag", "8% or more above"),                               # S118
    ("wedge pop / ema crossback qullamaggie", "wedge_pop", "9-bar and the 20-bar EMA"),   # S128
    ("high tight flag", "high_tight_flag", "90% or more above"),                  # S129
    ("alert when the squeeze fires", "squeeze", "inside the Keltner Channels"),  # S247
    # (2026-12-02 sweep, T086, lane L1) asked for a threshold before; UCT's own PEG detector has one
    ("power earnings gap markers", "power_earnings_gap", "8% or more above the prior close"),
])
def test_a_common_setup_word_is_BUILT_to_the_house_definition_with_no_question(conv, clean_env, model, words, term, phrase):
    # ⭐⭐ (2026-12-01, capability sweep) asked before ("UCT has no published rule for a VCP yet")
    client = model([emits(env(0, [{"op": "create", "name": "Setup", "outputs": [{"tree": CLOSE}]}], reply="Built it."))])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, accepts=["note.by"])
    assert r["ok"] is True and r["turn"] == "patch" and len(client.calls) == 1, r
    rows = {row["term"]: row for row in notes_of(client.calls[0])["trader_terms"]}
    assert phrase in rows[term]["definition"] and rows[term]["rule"] == trader_terms.DEFINED_RULE
    said = [a["text"] for a in r["envelope"]["assumptions"] if a.get("by") == "uct"]
    assert any("read as UCT's definition" in a for a in said), said


def test_a_question_ABOUT_the_word_is_the_assistants_to_answer(conv, clean_env, model):
    # (2026-12-01: a wedge pop is defined now; a wedge drop is still a term the door asks about)
    client = model([emits(env(0, [], disposition="answer", reply="A wedge drop is a loss of the averages."))])
    r = conv.converse("what is a wedge drop?", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and r["disposition"] == "answer" and len(client.calls) == 1


def test_a_trader_term_in_no_list_is_never_guessed():
    assert "Never guess its meaning" in dc.system_prompt()
    assert "never guess its meaning" in trader_terms.UNKNOWN_TERM_RULE


def test_the_term_questions_are_closed_ids_the_telemetry_keeps():
    from api.services import indicator_telemetry
    ids = indicator_telemetry._clarify_ids()
    assert "term-undercut-and-rally" in ids and "term-wedge-drop" in ids and "average_kind" in ids
