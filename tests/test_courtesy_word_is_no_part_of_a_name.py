"""A COURTESY WORD IS NO PART OF AN INDICATOR'S NAME (2026-12-04, capability matrix Set I, five "long" items).

"... here goes: add Hikkake Pattern Thanks a lot, this platform has been great so far" read "Hikkake Pattern Thanks" as
an indicator nobody here knows; its clause (the request itself) was cut out, and the member was told "Your message
didn't say what to build yet". The same with "Monthly Federal Deficit/Surplus Thanks". No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as conv

CHART = {"sym": "SPY", "tf": "D"}
LONG = ("So I came over from TradingView and I'm still learning where everything is here. Not sure if this is possible "
        "but here goes: add Hikkake Pattern Thanks a lot, this platform has been great so far and I'll probably ask for "
        "more later.")


def test_THE_CASE_the_request_survives_its_thanks():
    u = conv.understand_turn(LONG, CHART, None)
    assert u["refusal"] is None and not u["not_understood"], u["not_understood"]
    assert "hikkake_pattern" in [t.get("name") for t in u.get("terms") or []]


def test_CONTROL_an_unknown_name_is_still_unknown_with_or_without_thanks():
    for m in ("add the Zorblax Wave Thanks", "add the Zorblax Wave"):
        u = conv.understand_turn(m, CHART, None)
        said = [n.get("phrase") for n in u.get("not_understood") or []] + [((u.get("refusal") or {}).get("reason") or "")]
        assert any("Zorblax Wave" in str(p) for p in said), u
        assert not any("Thanks" in str(p) for p in said if "Zorblax" in str(p) and p.startswith("Zorblax")), said
