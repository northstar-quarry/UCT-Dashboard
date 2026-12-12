"""A SERIES NAMED BUT NOT SERVED RIGHT NOW IS SAID BY NAME (2026-12-04, capability matrix dev slice 1, local rig).

"can you draw New 20-Day Highs over US" (US:NH20, US Breadth V2, not published to members) was built as UCT's own New
20-Day Highs (UCTNH20) with a reply that never said the series named is not served; so were "5-Day Up/Down Ratio over
US", "% of Stocks Above 40-Day MA over US" and "Stocks Within 5% of 52W High over NASDAQ" (A2700, A2729, A2609, A1913),
each in ONE call: the model saw the read was not served and stood a neighbour in silently, past the prompt rule. Held:
the formula turn is told which named series are not served, and whatever lane answers, the door's sentence opens a
reply that neither reads the series nor says so. The served status moves with the clock: it is stubbed here.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import formula_data_reads_uct as fu
from tests.test_p2_truth_server import _B, conv, emits, env, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ASK = "can you draw New 20-Day Highs over US"
WHY = "US:NH20 (New 20-Day Highs, US) is not published to members right now, so a formula does not read it"
SPY = {"sym": "SPY", "tf": "D"}
SENTENCE = "New 20-Day Highs over US is not served right now"


@pytest.fixture
def unserved(monkeypatch):
    """US:NH20 and NASDAQ:NRH not served; every other read served (the gates' own stubs follow the same answer)."""
    off = {"US:NH20": WHY, "NASDAQ:NRH": "NASDAQ:NRH is not served right now"}
    monkeypatch.setattr(fu, "unserved_now", lambda t: off.get(str(t or "").upper()))
    monkeypatch.setattr(fu, "stale_feed", lambda t, *a, **k: None)
    return off


def uctnh20_build(reply):
    read = {"type": "sym", "value": "UCTNH20", "args": [{"type": "series", "name": "close"}]}
    return env(0, [{"op": "create", "name": "New 20-Day Highs", "placement": "pane", "primary": "h",
                    "outputs": [{"key": "h", "tree": read}]}], reply=reply, assumptions=[])


def test_THE_DETECTOR_names_the_unserved_series_and_nothing_served(unserved):
    assert [n["ticker"] for n in dc.unserved_named(ASK)] == ["US:NH20"]
    assert [n["ticker"] for n in dc.unserved_named("can you draw Stocks Within 5% of 52W High over NASDAQ")] == ["NASDAQ:NRH"]
    for served in ("show New 20-Day Highs", "plot the 50 SMA", "show AAII Bearish", "", None):
        assert dc.unserved_named(served) == [], served


def test_THE_DETECTOR_a_name_two_reads_share_names_neither(unserved, monkeypatch):
    # "High-Volume Closes (52W Vol Hi)" is NYSE's, Nasdaq's and UCT's own: never said "not served" by that bare name
    monkeypatch.setattr(fu, "unserved_now", lambda t: "not served" if str(t).endswith(":HVC") else None)
    assert dc.unserved_named("plot High-Volume Closes (52W Vol Hi)") == []


def test_THE_CASE_a_silent_stand_in_gets_the_doors_sentence(conv, clean_env, model, unserved):
    model([emits(uctnh20_build("This draws UCT's New 20-Day Highs breadth series in its own pane."))])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True)
    assert r["ok"] is True and r["turn"] == "patch", (r.get("gate"), r.get("reason"))
    assert r["reply"].startswith(SENTENCE), r["reply"]
    assert "This draws UCT's New 20-Day Highs" in r["reply"]


def test_THE_CASE_the_formula_turn_is_told_the_series_is_not_served(unserved):
    named = dc.unserved_named(ASK)
    assert named and named[0]["why"] == WHY
    assert "never call the stand-in by the name the member used" in dc.UNSERVED_NAMED_RULE


def test_CONTROL_a_reply_that_already_says_so_is_unchanged(unserved):
    said = "New 20-Day Highs over US is not published right now, so this is UCT's own New 20-Day Highs."
    r = dc.with_unserved_said({"ok": True, "turn": "patch", "disposition": "change", "reply": said,
                               "envelope": uctnh20_build(said)}, ASK)
    assert r["reply"] == said


def test_CONTROL_a_question_or_a_refusal_is_unchanged(unserved):
    for res in ({"ok": True, "turn": "patch", "disposition": "clarify", "reply": "Which one?"},
                {"ok": False, "gate": "envelope:data-read-unserved", "reason": WHY}):
        assert dc.with_unserved_said(res, ASK) == res


def test_CONTROL_a_request_naming_a_served_series_is_unchanged(unserved):
    res = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built it.",
           "envelope": uctnh20_build("Built it.")}
    assert dc.with_unserved_said(res, "show New 20-Day Highs")["reply"] == "Built it."


def test_THE_CASE_the_fact_reaches_the_formula_turn(conv, clean_env, model, unserved):
    client = model([emits(uctnh20_build("This draws UCT's New 20-Day Highs."))])
    conv.converse(ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True)
    sent = str(client.calls[0])
    assert "not_served_named" in sent and "US:NH20" in sent and dc.UNSERVED_NAMED_RULE[:60] in sent


# ── (2026-12-05, capability matrix sealed half: 6 declines) a DECLINE never says UCT has no such series ──────────────
DECLINED = ("I did not build this because UCT has no New 20-Day Highs count for the whole US market. The highs it "
            "serves are UCT's own New 20-Day Highs. If you want that line, that is one ask away.")
OPENS = "New 20-Day Highs over US is in UCT's data catalogue but not served right now"


def test_THE_CASE_a_javascript_decline_that_says_uct_has_none_says_not_served(unserved):
    from api.services import script_js_conversation as sjs
    r = dc.with_unserved_said({"ok": False, "gate": sjs.DECLINED_GATE, "reason": DECLINED}, ASK)
    assert r["reason"].startswith(OPENS), r["reason"]
    assert "has no New 20-Day Highs" not in r["reason"]                     # the false sentence is gone
    assert "The highs it serves are UCT's own New 20-Day Highs." in r["reason"]   # the rest stands
    assert "one ask away" in r["reason"]


def test_THE_CASE_a_formula_turn_answering_unsupported_says_not_served(unserved):
    said = "UCT does not hold a series called New 20-Day Highs over US, so nothing was built."
    r = dc.with_unserved_said({"ok": True, "turn": "noop", "disposition": "unsupported", "reply": said,
                               "envelope": {"reply": said}}, ASK)
    assert r["reply"].startswith(OPENS) and "does not hold" not in r["reply"]
    assert r["envelope"]["reply"] == r["reply"]


def test_CONTROL_a_decline_that_already_says_not_served_is_unchanged(unserved):
    from api.services import script_js_conversation as sjs
    res = {"ok": False, "gate": sjs.DECLINED_GATE, "reason": "New 20-Day Highs over US is not served right now."}
    assert dc.with_unserved_said(res, ASK) == res


def test_CONTROL_a_decline_naming_nothing_unserved_is_unchanged(unserved):
    from api.services import script_js_conversation as sjs
    res = {"ok": False, "gate": sjs.DECLINED_GATE, "reason": "UCT has no order-book data."}
    assert dc.with_unserved_said(res, "add the order book depth") == res


def test_CONTROL_a_claim_about_another_series_stands(unserved):
    from api.services import script_js_conversation as sjs
    said = "UCT has no order-book data, and nothing more was built."
    r = dc.with_unserved_said({"ok": False, "gate": sjs.DECLINED_GATE, "reason": said}, ASK)
    assert r["reason"] == f"{OPENS}, so nothing here can read it. {said}"


# ── (2026-12-05, sealed half: 5) "over NASDAQ" in a catalogue name is the universe, never an index to draw it against ──
NASDAQ_ASK = "can you draw Stocks Within 5% of 52W High over NASDAQ"


def test_THE_RULE_over_an_exchange_is_the_universe_never_an_index():
    assert dc.UNIVERSE_IN_NAME_RULE in dc.UNSERVED_NAMED_RULE
    for word in ("ratio to", "overlay of", "colouring by", "INDEX:NDX", "QQQ"):
        assert word in dc.UNIVERSE_IN_NAME_RULE


@pytest.mark.parametrize("lane", ["js", "pine"])
def test_THE_CASE_a_script_lane_is_told_the_series_is_not_served_and_the_universe_rule(unserved, lane):
    from api.services import script_conversation as sc
    from api.services import script_js_conversation as sjs
    text = (sjs._request_text(NASDAQ_ASK, SPY) if lane == "js" else sc._request_text(NASDAQ_ASK, SPY))
    assert "NASDAQ:NRH" in text and "not served right now" in text and dc.UNIVERSE_IN_NAME_RULE in text


@pytest.mark.parametrize("lane", ["js", "pine"])
def test_CONTROL_a_script_lane_asked_for_a_served_series_is_told_nothing(unserved, lane, monkeypatch):
    monkeypatch.setattr(dc, "unserved_breadth_families", lambda: {})       # (2026-12-11) a whole family down is its own fact
    from api.services import script_conversation as sc
    from api.services import script_js_conversation as sjs
    ask = "show New 20-Day Highs"
    text = (sjs._request_text(ask, SPY) if lane == "js" else sc._request_text(ask, SPY))
    assert dc.UNIVERSE_IN_NAME_RULE not in text and dc.unserved_named_script_facts(ask) == ""
