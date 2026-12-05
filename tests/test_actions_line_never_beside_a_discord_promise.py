"""THE "THIS DOES NOT: POST TO DISCORD" LINE NEVER STANDS BESIDE A SENTENCE PROMISING DISCORD (2026-12-04, matrix E0070).

"send me a Discord DM when volume spikes": the build stood and the reply said both "where it is delivered, including
whether it goes to Discord, is chosen in Alerts" and "This does not: post to Discord (a member's own alert sends no
Discord message)". The promise is taken out; a sentence that says Discord is NOT reached stays. No paid calls.
"""
from __future__ import annotations

from api.services import data_catalogue as cat

ASK = "send me a Discord DM when volume spikes"
PROMISE = "This only sets up the alert: where it is delivered, including whether it goes to Discord, is chosen in Alerts."
BUILT = "I built a volume histogram with its 50-day average and an alert on each spike."


def test_THE_CASE_the_promise_is_taken_out_and_the_line_said():
    families = cat.actions_asked(ASK)
    assert families
    said = cat.with_actions_line(f"{BUILT} {PROMISE}", families)
    assert "including whether it goes to Discord" not in said
    assert BUILT in said and "This does not: post to Discord" in said


def test_CONTROL_a_sentence_that_says_discord_is_not_reached_stays_and_layout_is_kept():
    families = cat.actions_asked(ASK)
    honest = f"{BUILT}\nA member's alert does not reach Discord."
    said = cat.with_actions_line(honest, families)
    assert said.startswith(honest)
    other = cat.actions_asked("text me when RSI crosses 70")
    assert cat.with_actions_line(f"{BUILT} Alerts can go to Discord.", other).startswith(f"{BUILT} Alerts can go to Discord.")
