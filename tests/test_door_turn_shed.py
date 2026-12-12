"""(2026-12-11, slice 9e23a7 session_seasonal-005) A FOLLOW-UP SHEDS BEFORE IT IS REFUSED. "include only up-trend days"
after a weekday table was refused in 0.1 s ("the turn as a whole is too large to send"), nothing changed. Before a
`converse:too-large` refusal the turn drops, on the smallest view, the older recent turns (the last two stay), then the
cookbook blocks; only a turn still too large is refused. No paid calls."""
from __future__ import annotations

from tests.test_p2_truth_server import RSI_GT_70, conv, emits, env, model, out, view  # noqa: F401 -- fixtures
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

SNIPPETS = [{"role": "member" if i % 2 == 0 else "assistant", "text": f"turn {i}"} for i in range(6)]


def _sized(monkeypatch, conv, fits):
    real = conv.user_turn

    def user_turn(message, notes, view_, state, snippets, cookbook_blocks=True):
        text = real(message, notes, view_, state, snippets, cookbook_blocks=cookbook_blocks)
        return text if fits(len(snippets), cookbook_blocks) else text + "x" * conv.MAX_INPUT_CHARS
    monkeypatch.setattr(conv, "user_turn", user_turn)


def test_THE_RULE_older_turns_are_shed_before_the_turn_is_refused(conv, clean_env, model, monkeypatch):
    _sized(monkeypatch, conv, lambda n, blocks: n <= 2)
    model([emits(env(1, [{"op": "set_slot", "slot": "value#1", "value": 80}]))])
    r = conv.converse("make it 80", user_id="u1", view=view(1, [out("value", RSI_GT_70)]), snippets=SNIPPETS)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))


def test_CONTROL_a_turn_too_large_even_shed_is_refused_by_name(conv, clean_env, model, monkeypatch):
    _sized(monkeypatch, conv, lambda n, blocks: False)
    model([])
    r = conv.converse("make it 80", user_id="u1", view=view(1, [out("value", RSI_GT_70)]), snippets=SNIPPETS)
    assert r["ok"] is False and r["gate"] == "converse:too-large"
