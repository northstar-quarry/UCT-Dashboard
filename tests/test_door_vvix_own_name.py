"""THE VVIX'S OWN NAME IS NOT A CLAIM THAT THE LINE IS VIX (2026-12-04, capability matrix dev slice 1 A0798, local rig).

"show Cboe VIX of VIX Index and its 50-bar moving average": the answer read CBOE:VVIX, labelled "VVIX" and "VVIX 50 SMA",
and replied "I built Cboe's VIX of VIX Index (VVIX) ...". `check_vix_names` took neighbouring indexes' own words out of
the reply only when another "VIX" followed them, so the VVIX's official name read as calling the line VIX spot: refused
twice, the member told no. Held: the VVIX's own name is taken out whole; CONTROL: a reply that calls a VVIX line "the
VIX" is still refused.
"""
from __future__ import annotations

from api.services import definition_conversation as dc


def S(name):
    return {"type": "series", "name": name}


def vvix_answer(reply, label="VVIX"):
    read = {"type": "sym", "value": "CBOE:VVIX", "args": [S("close")]}
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": reply,
            "assumptions": [], "ops": [{"op": "create", "name": "VVIX with 50-bar SMA", "placement": "pane",
                                        "primary": "vvix", "outputs": [
                                            {"key": "vvix", "label": label, "tree": read},
                                            {"key": "vvix_ma", "label": f"{label} 50 SMA",
                                             "tree": {"type": "call", "name": "sma", "args": [read, {"type": "num", "value": 50}]}}]}]}


def refused(envelope):
    try:
        dc.check_vix_names(envelope)
    except dc._Refused as exc:
        return exc
    return None


def test_THE_CASE_the_vvix_named_by_its_official_name_is_not_refused():
    assert refused(vvix_answer("I built Cboe's VIX of VIX Index (VVIX) as a line in its own pane, with its 50-bar "
                               "simple moving average beside it.")) is None


def test_THE_CASE_volatility_of_the_vix_is_its_own_name_too():
    assert refused(vvix_answer("This is the volatility of the VIX (VVIX), with its 50-bar average.")) is None


def test_CONTROL_a_vvix_line_called_the_vix_is_still_refused():
    got = refused(vvix_answer("This draws the VIX in its own pane with its 50-bar average."))
    assert got is not None and got.gate == "envelope:vix-named"
