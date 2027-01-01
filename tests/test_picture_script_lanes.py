"""⭐⭐ (2026-12-10) A PICTURE TURN REACHES THE SCRIPT LANES.

A member attaches a picture of an indicator whose parts no formula draws (boxes, labels, segments between bars, tables).
The formula lane answers `unsupported` for those parts, and before this change the turn stopped there: a picture turn
was a formula turn only, because the script lanes never saw the picture. Held here:
  * a picture turn takes the ordinary routes: the formula lane's `unsupported` hands it to the JavaScript lane, and that
    call carries the picture (image block first) and the script lanes' picture note;
  * words that name a script object go to the Pine lane first, with the picture;
  * a picture the reader refuses is refused before ANY lane is tried, the script lanes included;
  * a failed script call is charged the picture's worst case in tokens, never its base64 bytes;
  * a turn with no picture sends exactly the text it always did.

The picture is the synthetic 8x4 PNG of `tests/fixtures/g1_picture_turn/`. No paid calls: every model call is scripted.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import indicator_from_image as vision
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services import output_budget as ob
from tests.test_g1_picture_turn import PICTURE, PNG, vision_on  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import FakeClient, _B, conv, emits, empty_view, env  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane, writes  # noqa: F401 -- fixture by name

from api.services import picture_parts as pp  # noqa: E402


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


@pytest.fixture(autouse=True)
def the_older_picture_steps(monkeypatch):
    """This file holds the older picture steps, kept behind `DOOR_PICTURE_SIMPLE=0`."""
    from api.services import picture_parts
    monkeypatch.setattr(picture_parts, "SIMPLE", False)

#: ⭐⭐ (round 3) the parts a picture turn reads first (`picture_parts.read_parts`). By default the picture shows a plain
#: line, so the ordinary routes answer; a test sets `client.plan` to send it elsewhere.
LINE_ONLY = {"parts": [{"part": "a smoothed line", "kind": "line"}], "not_held": []}


def plan_answer(plan):
    return _B(content=[_B(type="tool_use", id="tu_plan", name=pp.PLAN_TOOL_NAME, input=plan)], stop_reason="tool_use",
              usage=_B(input_tokens=600, output_tokens=60))


class PlanningClient(FakeClient):
    """`FakeClient` that answers the picture's parts call from `plan` (recorded in `plan_calls`, never in `calls`)."""

    def __init__(self, answers, plan=LINE_ONLY):
        super().__init__(answers)
        self.plan, self.plan_calls = plan, []
        self.compares, self.compare_calls = [], []

    def create(self, **kwargs):
        if any(t.get("name") == pp.PLAN_TOOL_NAME for t in kwargs.get("tools") or []):
            self.plan_calls.append(kwargs)
            return plan_answer(self.plan)
        from api.services import picture_compare
        if any(t.get("name") == picture_compare.TOOL_NAME for t in kwargs.get("tools") or []):
            # (round 5) the render-and-compare call: answered from `compares` (no differences by default)
            self.compare_calls.append(kwargs)
            got = self.compares.pop(0) if self.compares else {"differences": [], "score": 50}
            return _B(content=[_B(type="tool_use", id="tu_cmp", name=picture_compare.TOOL_NAME, input=got)],
                      stop_reason="tool_use", usage=_B(input_tokens=900, output_tokens=60))
        return super().create(**kwargs)


@pytest.fixture
def model(monkeypatch):
    def arm(answers, plan=LINE_ONLY):
        client = PlanningClient(answers, plan)
        monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: client, raising=True)
        return client
    return arm


CHART = {"sym": "NVDA", "tf": "D"}
ACCEPTS = ["note.by", "offer", "script", "js"]
DECLINE = env(0, [], disposition="unsupported",
              reply="A formula cannot draw the boxes and labels this picture shows.")
PROGRAM = ("indicator({ name: 'Zones', outputs: { a: { type: 'line', label: 'Close' } }, compute(bar) { "
           "bar.box('z', Math.max(0, bar.index - 5), bar.high, Math.max(0, bar.index - 1), bar.low, { border: '#2962ff' }); "
           "return { a: bar.close } } })")


def js_writes(source=PROGRAM, reply="Zones drawn as boxes, with the close."):
    answer = {"disposition": "script", "name": "Zones", "source": source, "reply": reply}
    return _B(content=[_B(type="tool_use", id="tu_js", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def ask(conv, words="Recreate this indicator", accepts=ACCEPTS, **kw):
    return conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=accepts, **kw)


def first_content(call):
    return call["messages"][0]["content"]


def test_a_picture_the_formula_lane_declines_is_drawn_by_the_javascript_lane_which_sees_it(
        conv, clean_env, model, vision_on, lane):
    client = model([emits(DECLINE), js_writes()])
    r = ask(conv, image=PICTURE)
    assert [c["tools"][0]["name"] for c in client.calls] == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"
    content = first_content(client.calls[1])
    assert content[0] == {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": PNG}}
    assert content[1]["type"] == "text" and content[1]["text"].endswith(sc.script_picture_note() + pp.plan_text(LINE_ONLY))
    assert "<member_request>" in content[1]["text"]


def test_words_that_name_a_script_object_go_to_the_pine_lane_with_the_picture(conv, clean_env, model, vision_on, lane):
    client = model([writes()])
    r = ask(conv, "Show a label in the corner like this picture", image=PICTURE, accepts=["note.by", "offer", "script"])
    assert [c["tools"][0]["name"] for c in client.calls] == [sc.TOOL_NAME], (r.get("gate"), r.get("reason"))
    content = first_content(client.calls[0])
    assert content[0]["type"] == "image" and content[1]["text"].endswith(sc.script_picture_note() + pp.plan_text(LINE_ONLY))


def test_a_picture_that_cannot_be_read_reaches_the_lanes_as_words_alone(conv, clean_env, model, vision_on, lane):
    client = model([writes()])
    r = ask(conv, "Show a label in the corner like this picture", image={"media_type": "image/tiff", "data": PNG})
    assert r["ok"] is True and pp.PICTURE_UNREAD_LINE in r["reply"], (r.get("gate"), r.get("reason"))
    assert all(not isinstance(m.get("content"), list) or all(b.get("type") != "image" for b in m["content"])
               for c in client.calls for m in c["messages"])


def test_a_picture_while_the_reader_is_switched_off_is_built_from_the_words(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.delenv("INDICATOR_VISION_ENABLED", raising=False)
    client = model([writes()])
    r = ask(conv, "Show a label in the corner like this picture", image=PICTURE)
    assert r["ok"] is True and r.get("gate") != "vision:disabled" and pp.PICTURE_UNREAD_LINE in r["reply"]
    assert not client.plan_calls                                     # no picture: no parts read


def test_a_turn_with_NO_picture_sends_the_script_lanes_text_as_it_always_was(conv, clean_env, model, lane):
    client = model([emits(DECLINE), js_writes()])
    ask(conv)
    assert [isinstance(first_content(c), str) for c in client.calls] == [True, True]
    assert "THE MEMBER ATTACHED A PICTURE" not in first_content(client.calls[1])


@pytest.mark.parametrize("lane_mod, build", [
    (sjs, lambda words, picture: sjs._messages(words, CHART, None, picture=picture)),
    (sc, lambda words, picture: sc._messages(words, CHART, None, picture=picture)),
])
def test_each_script_lane_puts_the_picture_first_and_the_words_after(lane_mod, build):
    picture = {"media_type": "image/png", "data": PNG}
    with_it, without = build("draw this", picture), build("draw this", None)
    assert with_it[0]["content"][0]["source"]["data"] == PNG
    # (2026-12-13) the JavaScript lane also gives a picture the output budget of a heavy ask (`output_budget.budget_text`)
    budget = ("\n\n" + ob.budget_note()) if lane_mod is sjs else ""
    if lane_mod is sjs:                    # (2026-12-21) and asks what the picture prints (`picture_reads.ASK_NOTE`)
        from api.services import door_picture_facts, picture_reads
        # (2027-01-01) ahead of them, the two drawings a picture can show and no word names
        budget = (sjs.gated_tools_text("", sjs.PICTURE_TOOLS)[0].split(f"\n{sjs.TOOLS_EXAMPLE_HEAD}")[0]) + budget
        budget += picture_reads.ASK_NOTE + door_picture_facts.ASK_NOTE   # (2026-12-22) and what else it shows
    assert with_it[0]["content"][1]["text"] == without[0]["content"] + budget + sc.script_picture_note()


def test_a_failed_script_call_is_charged_the_pictures_worst_case_never_its_bytes(conv, clean_env, model, vision_on,
                                                                                  lane, monkeypatch):
    charged = []
    from api.services import definition_concierge as concierge
    monkeypatch.setattr(concierge, "charge_unreported", lambda exc, *a: charged.append(a[-1]) or 0.0)

    def boom(_messages):
        raise RuntimeError("the call failed")
    monkeypatch.setattr(sjs, "_call_model", boom)
    model([emits(DECLINE)])
    ask(conv, image=PICTURE)
    js_request = [c for c in charged if c["tools"][0]["name"] == sjs.TOOL_NAME]
    assert js_request, charged
    block = js_request[0]["messages"][0]["content"][0]
    assert block["source"]["data"] == "x" * vision.IMAGE_TOKENS_WORST


# ── the clean-room rule: one text, every lane that sees a picture (2026-12-10) ──

def test_every_picture_lane_reads_the_one_clean_room_rule():
    rule = dc.PICTURE_CLEAN_ROOM
    assert rule in dc.PICTURE_NOTE and rule in dc.system_prompt() and rule in sc.script_picture_note()
    assert "{clean_room}" not in sc.script_picture_note()


@pytest.mark.parametrize("says", [
    "Never decline because the picture shows a title, a watermark, an author",
    "Never repeat the original's name, author or branding",
    "name it for what it does",
    "Keep every colour the picture shows, as many as it has: never cut them to a few",
])
def test_the_clean_room_rule_says_it(says):
    assert says in dc.PICTURE_CLEAN_ROOM


def test_the_rule_reaches_the_script_call_itself(conv, clean_env, model, vision_on, lane):
    client = model([emits(DECLINE), js_writes()])
    ask(conv, image=PICTURE)
    assert dc.PICTURE_CLEAN_ROOM in first_content(client.calls[1])[1]["text"]
    assert dc.PICTURE_CLEAN_ROOM in str(first_content(client.calls[0])[1]["text"])


# ── a picture of two parts is built whole; a volume profile is the bars' own volume (2026-12-10) ──

from tests.test_g1_picture_turn import ema_change  # noqa: E402


def test_a_two_part_picture_writes_its_second_part_with_the_picture(conv, clean_env, model, vision_on, lane):
    part_here = {**ema_change([{"slot": "value#1", "text": "21, read from the picture"}]),
                 "note": dc.SECOND_INDICATOR_NOTE + " a momentum histogram in its own pane, length 20, with dots "
                         "on the zero line"}
    client = model([emits(part_here), writes()])
    r = ask(conv, image=PICTURE)
    assert [c["tools"][0]["name"] for c in client.calls] == [dc.TOOL_NAME, sc.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["disposition"] == "change" and r["second_indicator"]["script"]["companion"] is True
    second = first_content(client.calls[1])
    assert second[0]["type"] == "image" and second[0]["source"]["data"] == PNG
    assert "momentum histogram" in second[1]["text"]


def test_the_two_part_rule_and_the_volume_profile_fact_reach_every_lane():
    assert dc.PICTURE_WHOLE_RULE in dc.PICTURE_NOTE and dc.SECOND_INDICATOR_NOTE in dc.PICTURE_WHOLE_RULE
    assert dc.VOLUME_PROFILE_RULE in dc.system_prompt()
    assert dc.VOLUME_PROFILE_FACT in sc.script_picture_note()
    assert "Never say volume at price is data UCT does not have" in dc.VOLUME_PROFILE_FACT
