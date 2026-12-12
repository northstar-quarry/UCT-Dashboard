"""(2026-12-12, set A picture-009) UCT NEVER FILLS IN A NUMBER A PICTURE ALREADY ANSWERS."""
from __future__ import annotations

from tests.test_g1_picture_turn import PICTURE, SAID, ema_change, vision_on  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ASK = "use an exponential average instead of the WMA you see"


def _sent(client):
    content = client.calls[0]["messages"][0]["content"]
    text = content if isinstance(content, str) else content[1]["text"]
    return text[text.index("<uct_member_request>"):text.index("</uct_member_request>")]


def test_a_picture_turn_is_sent_the_members_words_with_no_number_of_ucts(conv, clean_env, model, vision_on):
    client = model([emits(ema_change(SAID))])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), image=PICTURE)
    assert r["ok"] is True and "50" not in _sent(client)
    assert "standard length" not in str(r)


def test_CONTROL_the_same_words_with_no_picture_still_take_ucts_standard(conv, clean_env, model, vision_on):
    client = model([emits(ema_change([]))])
    conv.converse(ASK, user_id="u1", view=empty_view(0))
    assert "50" in _sent(client)
