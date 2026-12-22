"""G1 -- A PICTURE OF A CHART IN THE CREATE INDICATOR CONVERSATION.

A member attaches a screenshot and says "build this". Held here:
  * the picture rides beside the words in the SAME model call (an image block first, then the turn's text), and the
    turn is told the picture rule (`picture` in the language notes);
  * it answers to the picture reader's switch and file rules (`indicator_from_image`), refused by that door's own gates
    BEFORE any model call: switched off, no data, a type outside the list, bytes that are not the type they claim, over
    the size ceiling;
  * every number of a picture-turn change is said as an assumption (on its slot, or in its words); one the model left
    unsaid is said by the door on its slot (`mend_picture_numbers`, 2026-12-10: no longer refused), and a number the
    member typed is never asked for;
  * a turn with no picture is exactly what it was (the guard does not run, nothing is added);
  * a failed call is charged the picture's worst case in tokens, never megabytes of base64;
  * the route carries the picture through.

Fixtures: `tests/fixtures/g1_picture_turn/` (a real 8x4 PNG, and a text file named like one). No paid calls: every model
call is the scripted stub of `test_p2_truth_server`.
"""
from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest

from api.services import definition_conversation as dc
from api.services import indicator_from_image as vision
from api.services import picture_parts as pp
from tests.test_p2_truth_server import (CLOSE, ENDPOINT, call, conv, emits, empty_view, env, http,  # noqa: F401
                                        model, num)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "g1_picture_turn"
PNG = base64.standard_b64encode((FIXTURES / "chart_screenshot.png").read_bytes()).decode("ascii")
NOT_A_PICTURE = base64.standard_b64encode((FIXTURES / "not_a_picture.png").read_bytes()).decode("ascii")
PICTURE = {"media_type": "image/png", "data": PNG}
WORDS = "build this"
EMA21 = call("ema", CLOSE, num(21))


def ema_change(assumptions):
    return env(0, [{"op": "create", "name": "EMA from the picture", "outputs": [{"tree": EMA21}]}],
               assumptions=assumptions, reply="Built the 21 EMA the picture shows.")


SAID = [{"slot": "value#1", "text": "21, read from the picture"}]


@pytest.fixture
def vision_on(monkeypatch):
    monkeypatch.setenv("INDICATOR_VISION_ENABLED", "1")


def notes_of(sent):
    text = sent["messages"][0]["content"][1]["text"]
    start = text.index("<uct_language_notes>") + len("<uct_language_notes>")
    return json.loads(text[start:text.index("</uct_language_notes>")])


# ── the picture reaches the model, with its rule ──

def test_the_picture_rides_beside_the_words_in_the_same_call(conv, clean_env, model, vision_on):
    client = model([emits(ema_change(SAID))])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), image=PICTURE)
    assert r["ok"] is True and r["turn"] == "patch" and len(client.calls) == 1
    content = client.calls[0]["messages"][0]["content"]
    assert content[0] == {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": PNG}}
    assert content[1]["type"] == "text" and "<uct_member_request>" in content[1]["text"]
    assert notes_of(client.calls[0])["picture"] == dc.PICTURE_NOTE
    assert "never say in `reply` that you read a number the picture does not show" in dc.PICTURE_NOTE.lower()
    # and the instructions say it too, for every turn
    assert "Never say you read a number the picture does not show" in dc.system_prompt()


def test_a_turn_with_NO_picture_is_what_it_always_was(conv, clean_env, model, vision_on):
    silent = ema_change([])
    client = model([emits(silent)])
    # (no number typed and none said: on a picture turn this exact answer is refused, so the guard is not run here)
    r = conv.converse("plot an exponential average", user_id="u1", view=empty_view(0))
    assert r["ok"] is True and r["turn"] == "patch" and len(client.calls) == 1
    assert isinstance(client.calls[0]["messages"][0]["content"], str)
    assert "<uct_language_notes>" in client.calls[0]["messages"][0]["content"]
    assert '"picture"' not in client.calls[0]["messages"][0]["content"]
    assert r["envelope"]["assumptions"] == []                 # and the door says no number for it


# ── every number is said ──

def test_a_number_from_the_picture_said_on_its_slot_passes(conv, clean_env, model, vision_on):
    model([emits(ema_change(SAID))])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), image=PICTURE)
    assert r["ok"] is True and r["envelope"]["assumptions"][0]["slot"] == "value#1"


def unstated(envelope, message=WORDS):
    return dc._unstated_picture_numbers(envelope, message)


def test_a_number_said_in_the_words_of_an_assumption_passes():
    envelope = ema_change([{"text": "a 21-bar exponential average, read from the picture"}])
    assert unstated(envelope) == [] and dc.mend_picture_numbers(envelope, WORDS) == (envelope, 0)


def test_a_number_the_member_TYPED_is_theirs_and_needs_no_assumption():
    assert unstated(ema_change([]), "build this, it is the 21 ema") == []


def test_a_number_used_silently_is_SAID_BY_THE_DOOR_and_the_turn_goes_on(conv, clean_env, model, vision_on):
    """(2026-12-10) once refused (`envelope:picture-number-unstated`) for a second paid call, and the build lost when
    that call also left one unsaid: the door writes the line, on the number's slot, and the change ships."""
    client = model([emits(ema_change([]))])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), image=PICTURE)
    assert r["ok"] is True and r["turn"] == "patch" and len(client.calls) == 1 and r["attempts"] == 1
    said = r["envelope"]["assumptions"]
    assert [a["slot"] for a in said] == ["value#1"]
    assert said[0]["text"] == "assumed 21 for value#1, not readable in the picture"
    assert dc.MEND_PICTURE_NUMBERS in r["usage"]["mended"]


def test_the_mend_keeps_what_the_model_said_and_adds_only_the_unsaid():
    two = env(0, [{"op": "create", "name": "Two", "outputs": [{"key": "value", "tree": EMA21},
                                                          {"key": "slow", "tree": call("sma", CLOSE, num(50))}]}],
              assumptions=SAID, reply="Built two averages.")
    got, n = dc.mend_picture_numbers(two, WORDS)
    assert n == 1 and got["assumptions"][0] == SAID[0]
    assert [a.get("slot") for a in got["assumptions"]] == ["value#1", "slow#1"]
    assert "50" in got["assumptions"][1]["text"] and "not readable in the picture" in got["assumptions"][1]["text"]
    assert two["assumptions"] == SAID                         # the model's envelope itself is untouched


def test_past_the_ceiling_the_rest_share_one_line():
    many = [{"key": f"m{n}", "tree": call("sma", CLOSE, num(n))} for n in range(2, 17)]
    envelope = env(0, [{"op": "create", "name": "Many", "outputs": many}], reply="Built them.")
    got, n = dc.mend_picture_numbers(envelope, WORDS)
    assert n == 15 and len(got["assumptions"]) == dc._ASSUMPTIONS_MAX
    assert "slot" not in got["assumptions"][-1] and "assumed 16 for" in got["assumptions"][-1]["text"]


def test_the_unsaid_number_is_named_with_its_slot():
    assert unstated(ema_change([{"text": "an exponential average"}])) == [("value#1", 21.0)]


def test_a_zero_line_and_the_bar_before_are_the_grammars_not_the_pictures():
    tree = {"type": "op", "name": ">", "args": [CLOSE, {"type": "offset", "value": 1, "args": [CLOSE]}]}
    assert unstated(env(0, [{"op": "create", "name": "Up", "outputs": [{"tree": tree}]}])) == []
    zero = {"type": "op", "name": ">", "args": [CLOSE, num(0)]}
    assert unstated(env(0, [{"op": "create", "name": "Pos", "outputs": [{"tree": zero}]}])) == []


def test_an_answer_or_a_question_is_never_held_to_it():
    assert unstated(env(0, [], disposition="answer", reply="It looks like a 21 EMA.")) == []


# ── (2026-12-11) a picture the reader cannot take never refuses the turn: the words alone are built, and said so ──

def _no_image_sent(client):
    return all(not (isinstance(m.get("content"), list) and any(isinstance(b, dict) and b.get("type") == "image"
                                                                for b in m["content"]))
               for c in client.calls for m in c.get("messages") or [])


@pytest.mark.parametrize("image, gate", [
    ({"media_type": "image/png"}, "vision:no-image"),
    ({"media_type": "image/png", "data": ""}, "vision:no-image"),
    ("a string", "vision:no-image"),
    ({"media_type": "image/tiff", "data": PNG}, "vision:image-type"),
    ({"media_type": "image/png", "data": NOT_A_PICTURE}, "vision:image-type"),
    ({"media_type": "image/jpeg", "data": PNG}, "vision:image-type"),
    ({"media_type": "image/png", "data": "@@not base64@@"}, "vision:image-type"),
])
def test_a_picture_the_reader_cannot_take_is_built_from_the_words_and_said(conv, clean_env, model, vision_on, image,
                                                                         gate):
    assert dc.picture_of(image)[1]["gate"] == gate                    # the reader's own gate still reads it
    client = model([emits(ema_change(SAID))])
    r = conv.converse("add a 21 EMA like this", user_id="u1", view=empty_view(0), image=image)
    assert r["ok"] is True and r.get("gate") is None, (r.get("gate"), r.get("reason"))
    assert pp.PICTURE_UNREAD_LINE in r["reply"] and len(client.calls) >= 1 and _no_image_sent(client)


def test_a_picture_over_the_ceiling_is_not_read_and_the_words_are_built(conv, clean_env, model, vision_on, monkeypatch):
    size = len((FIXTURES / "chart_screenshot.png").read_bytes())
    monkeypatch.setattr(vision, "MAX_IMAGE_BYTES", size - 1)
    assert dc.picture_of(PICTURE)[1]["gate"] == "vision:image-too-large"
    client = model([emits(ema_change(SAID))])
    r = conv.converse("add a 21 EMA like this", user_id="u1", view=empty_view(0), image=PICTURE)
    assert r["ok"] is True and pp.PICTURE_UNREAD_LINE in r["reply"] and _no_image_sent(client)
    # and a picture exactly at the ceiling is taken (the size is the decoded size, padding included)
    monkeypatch.setattr(vision, "MAX_IMAGE_BYTES", size)
    assert dc.picture_of(PICTURE) == ({"media_type": "image/png", "data": PNG}, None)
    padded = base64.standard_b64encode((FIXTURES / "chart_screenshot.png").read_bytes() + b"\0").decode("ascii")
    assert padded.endswith("==")
    monkeypatch.setattr(vision, "MAX_IMAGE_BYTES", size + 1)
    assert dc.picture_of({"media_type": "image/png", "data": padded})[1] is None
    monkeypatch.setattr(vision, "MAX_IMAGE_BYTES", size)
    assert dc.picture_of({"media_type": "image/png", "data": padded})[1]["gate"] == "vision:image-too-large"


def test_with_the_picture_reader_switched_off_the_words_are_built_and_said(conv, clean_env, model, monkeypatch):
    monkeypatch.delenv("INDICATOR_VISION_ENABLED", raising=False)
    client = model([emits(ema_change(SAID))])
    r = conv.converse("add a 21 EMA like this", user_id="u1", view=empty_view(0), image=PICTURE)
    assert r["ok"] is True and r.get("gate") != "vision:disabled", (r.get("gate"), r.get("reason"))
    assert pp.PICTURE_UNREAD_LINE in r["reply"] and _no_image_sent(client)
    assert pp.PICTURE_UNREAD_LINE in r["envelope"]["reply"]


def test_a_readable_picture_is_never_said_unread(conv, clean_env, model, vision_on):
    model([emits(ema_change(SAID))])
    r = conv.converse("add a 21 EMA like this", user_id="u1", view=empty_view(0), image=PICTURE)
    assert r["ok"] is True and pp.PICTURE_UNREAD_LINE not in r["reply"]


# ── (2026-12-22) the reply says WHY the picture was not read, and the step that helps ──

def _after(reply, a, b):
    """Is sentence ``a`` in the reply, with ``b`` somewhere after it?"""
    return a in reply and b in reply[reply.index(a) + len(a):]


def test_a_picture_over_the_ceiling_says_the_ceiling_and_to_crop_it(conv, clean_env, model, vision_on):
    # a real picture one byte over the reader's real ceiling
    raw = (FIXTURES / "chart_screenshot.png").read_bytes()
    big = {"media_type": "image/png",
           "data": base64.standard_b64encode(raw + b"\0" * (vision.MAX_IMAGE_BYTES + 1 - len(raw))).decode("ascii")}
    assert dc.picture_of(big)[1]["gate"] == "vision:image-too-large"
    model([emits(ema_change(SAID))])
    r = conv.converse("add a 21 EMA like this", user_id="u1", view=empty_view(0), image=big)
    why, step = pp.picture_unread_why("vision:image-too-large")
    assert "larger than 5 MB" in why and "Crop it" in step
    assert _after(r["reply"], why, pp.PICTURE_UNREAD_LINE) and _after(r["reply"], pp.PICTURE_UNREAD_LINE, step)
    assert r["envelope"]["reply"] == r["reply"]


def test_the_size_said_is_the_readers_own_ceiling(monkeypatch):
    assert "5 MB" in pp.picture_unread_why("vision:image-too-large")[0]
    monkeypatch.setattr(vision, "MAX_IMAGE_BYTES", 2 * 1024 * 1024)
    said = pp.picture_unread_why("vision:image-too-large")[0]
    assert "2 MB" in said and "5 MB" not in said


def test_a_file_that_is_not_a_picture_says_which_kinds_are_read(conv, clean_env, model, vision_on, monkeypatch):
    model([emits(ema_change(SAID))])
    r = conv.converse("add a 21 EMA like this", user_id="u1", view=empty_view(0),
                      image={"media_type": "image/png", "data": NOT_A_PICTURE})
    why, step = pp.picture_unread_why("vision:image-type")
    assert "PNG, JPEG, GIF or WebP" in why and step
    assert _after(r["reply"], why, pp.PICTURE_UNREAD_LINE) and _after(r["reply"], pp.PICTURE_UNREAD_LINE, step)
    # the kinds named are the reader's own list: one taken out of it is no longer named
    assert set(pp._PICTURE_KIND_NAMES) == set(vision.MEDIA_TYPES)
    monkeypatch.setattr(vision, "MEDIA_TYPES", frozenset({"image/png", "image/jpeg"}))
    assert "PNG or JPEG picture" in pp.picture_unread_why("vision:image-type")[0]


def test_the_reader_switched_off_is_said_as_that_never_as_a_fault_of_the_picture(conv, clean_env, model, monkeypatch):
    monkeypatch.delenv("INDICATOR_VISION_ENABLED", raising=False)
    model([emits(ema_change(SAID))])
    r = conv.converse("add a 21 EMA like this", user_id="u1", view=empty_view(0), image=PICTURE)
    why, step = pp.picture_unread_why("vision:disabled")
    assert "switched off" in why
    assert _after(r["reply"], why, pp.PICTURE_UNREAD_LINE) and _after(r["reply"], pp.PICTURE_UNREAD_LINE, step)
    # CONTROL: nothing about the file is said (its size and kind were never looked at)
    assert "larger than" not in r["reply"] and "PNG" not in r["reply"]


def test_each_gate_has_its_own_sentences_and_an_unknown_one_has_none():
    gates = ["vision:disabled", "vision:image-too-large", "vision:image-type", "vision:no-image"]
    said = [pp.picture_unread_why(g) for g in gates]
    assert all(why and step for why, step in said) and len({why for why, _ in said}) == len(gates)
    # CONTROLS: a gate this door never reads a picture under, no gate, and a value that is not a gate
    for other in ("vision:spend-cap", None, "", 7, {"gate": "vision:disabled"}):
        assert pp.picture_unread_why(other) == ("", "")
    plain = pp.with_picture_unread({"ok": True, "reply": "Built."})
    assert plain["reply"] == f"Built. {pp.PICTURE_UNREAD_LINE}"                     # no gate: the line alone, as before
    assert pp.with_picture_unread({"ok": True, "reply": "Built."}, "vision:spend-cap") == plain
    # said once: an answer that already carries the line is left as it is
    once = pp.with_picture_unread({"ok": True, "reply": "Built."}, "vision:no-image")
    assert pp.with_picture_unread(once, "vision:no-image") == once and once["reply"].count(pp.PICTURE_UNREAD_LINE) == 1


def test_a_readable_picture_is_given_no_reason(conv, clean_env, model, vision_on):
    model([emits(ema_change(SAID))])
    r = conv.converse("add a 21 EMA like this", user_id="u1", view=empty_view(0), image=PICTURE)
    for gate in ("vision:disabled", "vision:image-too-large", "vision:image-type", "vision:no-image"):
        why, step = pp.picture_unread_why(gate)
        assert why not in r["reply"] and step not in r["reply"]


def test_the_file_rules_are_the_picture_readers_never_restated_here():
    src = Path(dc.__file__).read_text(encoding="utf-8")
    assert "vision.MEDIA_TYPES" in src and "vision.MAX_IMAGE_BYTES" in src and "vision.vision_enabled()" in src
    assert set(dc._PICTURE_MAGIC) == set(vision.MEDIA_TYPES)


# ── what a failed call is charged ──

def test_a_failed_call_is_charged_the_pictures_worst_case_never_its_bytes():
    big = {"media_type": "image/png", "data": "A" * 400_000}
    messages = [{"role": "user", "content": dc.picture_content(big, "words")}]
    priced = dc._request_for(messages)["messages"][0]["content"][0]
    assert priced["source"]["data"] == "x" * vision.IMAGE_TOKENS_WORST
    assert messages[0]["content"][0]["source"]["data"] == "A" * 400_000         # what is SENT is untouched


# ── the route ──

def test_the_route_carries_the_picture_to_the_door(conv, clean_env, model, vision_on, http):
    client = model([emits(ema_change(SAID))])
    r = http.post(ENDPOINT, json={"message": WORDS, "view": empty_view(0), "image": PICTURE})
    assert r.status_code == 200 and r.json()["ok"] is True
    assert client.calls[0]["messages"][0]["content"][0]["type"] == "image"


def test_the_route_builds_the_words_beside_a_bad_picture_never_a_422(conv, clean_env, model, vision_on, http):
    model([emits(ema_change(SAID))])
    r = http.post(ENDPOINT, json={"message": "add a 21 EMA like this", "view": empty_view(0),
                                  "image": {"media_type": "image/bmp", "data": PNG}})
    assert r.status_code == 200 and r.json()["ok"] is True and pp.PICTURE_UNREAD_LINE in r.json()["reply"]
