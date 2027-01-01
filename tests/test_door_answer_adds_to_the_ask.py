"""(2026-12-31) An answer to UCT's question adds to what was first asked; a question's buttons are whole; a daily figure's
note reads as a sentence."""
import json

from api.services import definition_conversation as dconv
from api.services import door_reply_facts as facts
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs

LONG = ("Close above the high of a tight base (at least 5 weeks long, less than 15 percent deep) on volume at least 1.5 times "
        "its 50-day average, with the line held for three sessions")


def _turns(*texts):
    return [{"role": r, "text": t} for r, t in texts]


def test_an_answer_to_a_question_is_told_to_add_to_the_first_ask():
    told = sc.recent_turns_text(_turns(("member", "mark the good gaps"), ("assistant", "Which gaps count as good?")))
    assert sc.ANSWER_RULE in told and "mark the good gaps" in told


def test_CONTROL_no_question_no_rule():
    assert sc.ANSWER_RULE not in sc.recent_turns_text(_turns(("member", "mark gaps?"), ("assistant", "Gaps are marked.")))
    assert sc.ANSWER_RULE not in sc.recent_turns_text(_turns(("assistant", "Which gaps?"), ("member", "up gaps")))
    assert sc.recent_turns_text([]) == ""


def test_a_choice_keeps_its_words_up_to_the_schemas_own_length():
    said = "Close above the high of a tight base (at least 5 weeks long, less than 15 percent deep)"
    assert 80 < len(said) <= dconv.CHOICE_MAX_CHARS and sjs.fit_choice(said) == said


def test_a_cut_never_ends_inside_brackets():
    for limit in (60, 80, 100, dconv.CHOICE_MAX_CHARS):
        cut = sjs.fit_choice(LONG, limit)
        assert cut and len(cut) <= limit and cut.count("(") == cut.count(")"), (limit, cut)


def _asked(choice):
    return {"ok": True, "turn": "question", "envelope": {"questions": [{"id": "q", "text": "Which?", "choices": [choice, "b"]}]}}


def test_a_tab_opened_before_gets_choices_its_own_validator_takes():
    whole = sjs.fit_choice(LONG)
    got = dconv.with_choices_this_tab_takes(_asked(whole), ["note.by", "offer", "js"])
    assert all(len(c) <= dconv.OLDER_CHOICE_MAX for c in got["envelope"]["questions"][0]["choices"])
    assert got["envelope"]["questions"][0]["choices"][1] == "b"


def test_CONTROL_a_tab_of_this_build_gets_them_whole():
    asked = _asked(sjs.fit_choice(LONG))
    assert dconv.with_choices_this_tab_takes(asked, ["choice.long"]) is asked
    assert dconv.with_choices_this_tab_takes({"ok": True}, None) == {"ok": True}


def test_the_page_says_it_takes_long_choices_in_the_word_the_server_reads():
    src = (dconv.PATCH_SCHEMA_PATH.parent / "converseClient.js").read_text(encoding="utf-8")
    assert f"'{dconv.ACCEPTS_LONG_CHOICE}'])" in src


def test_a_daily_figures_note_is_one_plain_sentence():
    src = ("indicator({ data: ['EV-FLS-D0'], outputs: { a: { type: 'value' } }, compute(bar) { return { a: bar.data('EV-FLS-D0') } } })")
    chart = {"sym": "AAPL", "tf": "5"}
    said = facts.daily_notes_true(dconv.with_daily_only_note("Drawn.", sjs.declared_data(src), chart), src, chart)
    assert said.startswith("Drawn. ") and dconv.DAILY_ONLY_SAID in said and "latest daily" not in said, said
    assert said[len("Drawn. ")].isupper(), json.dumps(said)
