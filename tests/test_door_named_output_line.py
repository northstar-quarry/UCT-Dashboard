"""AN OUTPUT LINE OF A NAMED INDICATOR THE REQUEST NAMES IS NO UNKNOWN NAME (2026-12-04, capability matrix C0161).

"just the Stop Long line of Chande Kroll Stop" was refused before any model call: "Stop Long" (Title Case) read as an
indicator nobody here knows, though it is one of Chande Kroll Stop's own two lines.
"""
from __future__ import annotations

from api.services import definition_concierge as dcon
from api.services import definition_conversation as conv_mod


def _not_understood(request):
    u = conv_mod.dc.plan(request, conv_mod.dc.INDICATOR_KIND, lexicon=conv_mod.CHART_LEXICON, strict_names=True,
                         name_refusal=conv_mod.UNKNOWN_NAME_REASON)
    return [n.get("phrase") for n in u["not_understood"]]


def test_THE_CASE_C0161_a_named_indicators_own_line_is_understood():
    assert dcon._named_output_line("Stop Long", "just the Stop Long line of Chande Kroll Stop")
    assert _not_understood("just the Stop Long line of Chande Kroll Stop") == []


def test_CONTROL_the_line_without_its_indicator_named_is_still_unknown():
    assert not dcon._named_output_line("Stop Long", "plot the Stop Long Oscillator")
    assert "Stop Long Oscillator" in " ".join(p or "" for p in _not_understood("plot the Stop Long Oscillator"))
