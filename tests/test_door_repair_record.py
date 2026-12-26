"""WHAT STARTED A SELF-CHECK REPAIR, AND WHETHER ITS PROGRAM SHIPPED, IS IN THE TURN'S USAGE (2026-12-25, speed census).

`door_repair_record.said` reads the turn's trace: the step and the finding codes that started the repair round, and
(JavaScript lane) whether the repaired program or the draft shipped. Counts only: the turn's answer is unchanged. The
scripts and asks below are written for this file.
"""
from __future__ import annotations

import datetime as dt
from types import SimpleNamespace

import pytest

from api.services import door_repair_record as record
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CHART = {"sym": "MSFT", "tf": "D"}


def _days(n=120):
    d0 = dt.date(2025, 3, 3)
    out = []
    for i in range(n):
        c = 300 + (i % 7) - 3
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 2, "l": c - 2, "c": c, "v": 2e7})
    return out


def marker(name, rule):
    return (f"indicator({{ name: '{name}', pane: 'price', inputs: {{}},\n"
            "  outputs: { up: { type: 'marker', label: 'Up day' } },\n"
            f"  compute(bar) {{ return {{ up: {rule} }} }} }})")


NEVER = marker("Never", "bar.close > 1e9")             # never fires
ALWAYS = marker("Always", "bar.close > 0")             # fires on every bar
SOMETIMES = marker("Sometimes", "bar.index % 15 === 3")


@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_9")
        return SimpleNamespace(content=[block], usage=SimpleNamespace(
            input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: _days())
    return seen


def turn(trace, message="mark the up days worth a look"):
    from api.services import script_js_conversation as sjs
    return sjs.js_turn(message, user_id="u7", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def built(source, reply="Marks the up days."):
    return {"disposition": "script", "name": "Up days", "source": source, "reply": reply}


@quickjs
def test_THE_TURN_a_repair_that_shipped_names_its_codes_and_kept_repair(model):
    model["answers"] += [built(NEVER), built(SOMETIMES)]
    trace = {}
    r = turn(trace)
    assert r["ok"] and r["script"]["source"] == SOMETIMES
    said = record.said(trace)
    assert said["lane"] == "js" and said["by"] == "self_check" and said["kept"] == "repair"
    assert said["codes"] and all(isinstance(c, str) for c in said["codes"])
    assert said["codes"] == trace["js"]["verify_repaired"]
    assert "original_why" not in said


@quickjs
def test_THE_TURN_a_repair_that_came_back_worse_says_the_draft_shipped(model):
    model["answers"] += [built(ALWAYS), built(NEVER)]
    trace = {}
    r = turn(trace)
    assert r["ok"] and r["script"]["source"] == ALWAYS
    said = record.said(trace)
    assert said["kept"] == "original" and said["original_why"] == "worse"
    assert said["codes"] == trace["js"]["verify_repaired"]


@quickjs
def test_CONTROL_a_clean_draft_has_no_repair_record_and_the_same_answer(model):
    model["answers"] += [built(SOMETIMES)]
    trace = {}
    r = turn(trace)
    assert r["ok"] and len(model["messages"]) == 1
    assert record.said(trace) is None and record.KEPT_KEY not in trace["js"]


def test_the_record_from_a_trace():
    assert record.said({}) is None and record.said(None) is None and record.said({"js": "x"}) is None
    assert record.said({"js": {"verify_repaired": ["runtime-error", "runtime-error", "Not A Code!", 7], "verify_kept": "repair"}}) \
        == {"lane": "js", "by": "self_check", "codes": ["runtime-error"], "kept": "repair"}
    assert record.said({"js": {"in_view_repaired": ["off-view"], "verify_kept": "original"}}) \
        == {"lane": "js", "by": "in_view", "codes": ["off-view"], "kept": "original", "original_why": "repair_failed"}
    assert record.said({"js": {"verify_repaired": ["x-y"], "verify_kept": "original", "crowded_marks_lost": True}})["original_why"] \
        == "crowded_marks"
    assert record.said({"js": {"short_line_repaired": True, "verify_kept": "repair"}})["codes"] == ["lines-one-bar-long"]
    assert record.said({"js": {"verify_kept": "repair"}})["by"] == "followup_kept"
    assert record.said({"script": {"verify_repaired": ["never-fires"]}}) == {"lane": "script", "by": "self_check",
                                                                              "codes": ["never-fires"]}
    assert record.said({"js": {"reply_fidelity": True, "reply_fidelity_with_verify": ["never-fires"]}}) \
        == {"lane": "js", "reply_fidelity_codes": ["never-fires"]}
    # CONTROL: other steps of the turn are not a self-check repair
    assert record.said({"js": {"reply_fidelity": True, "rewrite_repaired": True, "door_lines_cut": True}}) is None
    many = [f"c{i}" for i in range(30)]
    assert len(record.said({"js": {"verify_repaired": many}})["codes"]) == record.CODES_MAX


def test_THE_DOOR_puts_the_record_in_the_turns_usage(monkeypatch):
    from api.services import definition_conversation as dc

    def fake_turn(message, **kw):
        kw["trace"]["js"] = {"verify_repaired": ["never-fires"], "verify_kept": "repair"}
        return {"ok": True, "turn": "js", "disposition": "answer", "reply": "Marks the up days."}
    monkeypatch.setattr(dc, "_converse_turn", fake_turn)
    out = dc.converse("mark the up days", user_id="u7", view={"version": 1, "indicators": []})
    usage = out.get("usage") or {}
    assert usage.get("repair") == {"lane": "js", "by": "self_check", "codes": ["never-fires"], "kept": "repair"}, usage


def test_CONTROL_a_turn_with_no_repair_has_no_record_in_its_usage(monkeypatch):
    from api.services import definition_conversation as dc
    monkeypatch.setattr(dc, "_converse_turn",
                        lambda message, **kw: {"ok": True, "turn": "js", "disposition": "answer", "reply": "Done."})
    out = dc.converse("mark the up days", user_id="u7", view={"version": 1, "indicators": []})
    assert "repair" not in (out.get("usage") or {})
