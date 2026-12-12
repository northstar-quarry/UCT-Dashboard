"""A SECOND INDICATOR THAT IS THE WHOLE ANSWER IS THE JAVASCRIPT LANE'S FIRST (2026-12-04, capability matrix Set H HD022).

"also add the 10-year Treasury yield in its own pane", beside a Financial Stress Index indicator: the formula turn handed
the door a second indicator, the door wrote it in Pine, which cannot read a UCT series, and the member was told to
save and start a new indicator; "also add the VIX in its own pane" (a read Pine has) was drawn in the same
conversations. With the browser running JavaScript the second indicator is written there first; Pine stays the
fallback, and beside a CHANGE the second indicator stays Pine (the window's own `second_indicator`). No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs

ASK = "the 10-year US Treasury constant-maturity yield, percent (read as sym(\"ECON:UST10Y\", close)), in its own pane"


def handed_on(disposition="unsupported"):
    return {"ok": True, "disposition": disposition, "reply": "That draws in its own pane.",
            "envelope": {"disposition": disposition, "ops": [], "note": f"{dc.SECOND_INDICATOR_NOTE} {ASK}"}}


def arm(monkeypatch, js_ok=True):
    seen = []

    def js_turn(message, **kw):
        seen.append(("js", message))
        if not js_ok:
            return {"ok": False, "gate": sjs.DECLINED_GATE, "reason": "no"}
        return {"ok": True, "disposition": "answer", "turn": "js", "reply": "Draws the 10-year yield.",
                "script": {"source": "export default { ... }"}}

    def pine(ask, **kw):
        seen.append(("pine", ask))
        return {"ok": True, "disposition": "answer", "turn": "script", "reply": "Pine.", "script": {"pine": "//@version=6"}}

    monkeypatch.setattr(sjs, "js_turn", js_turn)
    monkeypatch.setattr(dc, "second_indicator_script", pine)
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: True, raising=False)
    return seen


def test_THE_CASE_the_second_indicator_is_written_in_javascript(monkeypatch):
    seen = arm(monkeypatch)
    r = dc.with_second_indicator(handed_on(), script_open=True, js_open=True, trace={})
    assert seen == [("js", ASK)]
    assert r["turn"] == "js" and r["script"]["source"] and dc.SECOND_INDICATOR_LINE in r["reply"]


def test_CONTROL_javascript_not_built_falls_back_to_pine(monkeypatch):
    seen = arm(monkeypatch, js_ok=False)
    r = dc.with_second_indicator(handed_on(), script_open=True, js_open=True, trace={})
    assert [k for k, _ in seen] == ["js", "pine"] and r["script"]["pine"]


def test_CONTROL_a_browser_without_javascript_and_beside_a_change_stays_pine(monkeypatch):
    seen = arm(monkeypatch)
    dc.with_second_indicator(handed_on(), script_open=True, js_open=False, trace={})
    dc.with_second_indicator(handed_on("change"), script_open=True, js_open=True, trace={})
    assert [k for k, _ in seen] == ["pine", "pine"]
