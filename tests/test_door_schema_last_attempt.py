"""⭐⭐ (2026-12-10, house gallery rig 1531d7, pocket-pivot-marker) A SCHEMA FAILURE NEVER REACHES A MEMBER ON ITS FIRST TRY.

The formula lane's first attempt hit a repairable gate (`named:formula`); its repair, the turn's second and last allowed
call, wrote a top-level `note` over the schema's 600 characters, and the member read "The UCT Agent couldn't produce a
valid change for that". Two fixes, each general:
- an over-long PROSE field (`note`, `reply`) is shortened to the schema's own limit (`mend_prose_lengths`), never refused;
- any other schema failure on the last allowed call gets ONE more call with the failing fields fed back, while the turn
  has room for it (`SCHEMA_EXTRA_CALLS`, `schema_repair_fits`), and only then is refused.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from tests.test_door_sweep_final2_classes_dec3 import provider  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

SCHEMA_BAD = env(0, [], disposition="answer", reply="Here it is.", bogus_field=1)
GOOD = env(0, [], disposition="answer", reply="An answer; nothing changes.")
#: call 1 fails ANOTHER repairable gate (a stale revision), as pocket-pivot-marker's call 1 failed `named:formula`
OTHER_GATE = env(7, [], disposition="answer", reply="Here it is.")
ASK = dict(user_id="u1", view=empty_view(0), chart={"sym": "MSFT", "tf": "D"}, admin=True)


def test_a_schema_failure_on_the_last_allowed_call_gets_one_more_call(conv, clean_env, provider):
    assert dc.MAX_MODEL_CALLS == 2 and dc.SCHEMA_EXTRA_CALLS == 1
    client = provider([emits(OTHER_GATE), emits(SCHEMA_BAD), emits(GOOD)])
    r = conv.converse("what does the 20 ema show", **ASK)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert len(client.calls) == 3


def test_CONTROL_only_one_extra_call_then_the_refusal(conv, clean_env, provider):
    client = provider([emits(OTHER_GATE), emits(SCHEMA_BAD), emits(SCHEMA_BAD), emits(GOOD)])
    r = conv.converse("what does the 20 ema show", **ASK)
    assert r["ok"] is False and r["gate"] == "envelope:schema"
    assert len(client.calls) == 3


def test_CONTROL_a_schema_failure_already_repaired_once_is_refused_at_the_limit(conv, clean_env, provider):
    """Call 1 failed the schema and call 2 was its repair: that IS the one retry, so the refusal stands at 2 calls."""
    client = provider([emits(SCHEMA_BAD), emits(SCHEMA_BAD), emits(GOOD)])
    r = conv.converse("what does the 20 ema show", **ASK)
    assert r["ok"] is False and r["gate"] == "envelope:schema"
    assert len(client.calls) == 2


def test_an_over_long_note_or_reply_is_shortened_never_refused(conv, clean_env, provider):
    long_note = "This reads the volume of each down day in the window. " * 20
    assert len(long_note) > dc.NOTE_MAX_CHARS == 600
    client = provider([emits(env(0, [], disposition="answer", reply="An answer.", note=long_note))])
    r = conv.converse("what does the RSI measure", **ASK)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    got, mended = dc.mend_prose_lengths({"note": long_note, "reply": "x " * 700})
    assert mended and len(got["note"]) <= dc.NOTE_MAX_CHARS and got["note"].endswith(".")
    assert len(got["reply"]) <= dc.REPLY_MAX_CHARS
    same = {"note": "short", "reply": "fine"}
    assert dc.mend_prose_lengths(same) == (same, False)

