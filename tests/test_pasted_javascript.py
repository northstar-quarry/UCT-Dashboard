"""PASTED JAVASCRIPT (2026-12-19, the owner's ATR% Multiple Cloud: "it is the same code" and it drew differently).

Two pastes, two answers:
  * a UCT JavaScript program (`indicator({ ... compute(bar) ... })`) is the member's own: a bare paste opens AS WRITTEN with
    no model call; a paste with an instruction is an EDIT of that program. It used to read as Deepvue code (it carries
    `compute(bar)` and `bar.ta.`), so the writer rewrote it from its idea;
  * a Deepvue indicator (`globalThis.indicator = {...}`) is PORTED by the JavaScript lane under a task that names every
    correspondence (`code_paste.DEEPVUE_JS_TASK`), never handed over as the member's whole request with no task.
"""
from __future__ import annotations

import pytest

from api.services import code_paste
from api.services import script_js_conversation as sjs
from tests.test_door_one_js_lane import lanes, route  # noqa: F401 -- fixture by name

UCT = """indicator({
  name: 'ATR% Multiple Cloud',
  pane: 'price',
  inputs: { len: { type: 'int', default: 50, min: 1, label: 'SMA Length' } },
  data: [], symbols: [], timeframes: [],
  outputs: { a: { type: 'line', color: '#EAB308', label: '7X' }, b: { type: 'line', color: '#991B1B', style: 'dashed' },
    c: { type: 'fill', between: ['a', 'b'], color: '#EAB30826' } },
  compute(bar) {
    const s = bar.ta.sma('close', bar.input.len)
    const t = bar.ta.atr(14)
    if (s === null || t === null) return { a: null, b: null, c: null }
    return { a: s + 7 * t, b: s + 13 * t }
  },
})
"""

DEEPVUE = """globalThis.indicator = {
  name: 'ATR% Multiple Cloud',
  panel: 'overlay',
  params: { maLength: { type: 'number', default: 50, min: 1, step: 1, label: 'SMA Length' } },
  outputs: { l8: { type: 'line', color: 'rgba(245,158,11,0.4)', width: 1, dash: [4, 5], label: '8X' } },
  compute: (bar) => {
    const p = bar.params || {};
    return { l8: bar.ta.sma('close', p.maLength) };
  },
};
"""


def test_the_three_kinds_are_told_apart():
    assert code_paste.kind_of(UCT) == code_paste.UCT_JS
    assert code_paste.kind_of("Here is my indicator:\n" + UCT) == code_paste.UCT_JS
    assert code_paste.kind_of(DEEPVUE) == code_paste.DEEPVUE
    # a Deepvue paste that also opens a statement with indicator({ is still Deepvue's: its registration decides
    assert code_paste.kind_of(DEEPVUE + "\nindicator({ compute(bar) { return {} } })") == code_paste.DEEPVUE
    assert code_paste.js_of("Here is my indicator:\n" + UCT) == UCT


def test_a_bare_uct_paste_opens_as_written_with_no_model_call(monkeypatch):
    monkeypatch.setattr(sjs, "program_check", lambda source: (None, None))
    r = sjs.pasted_js_turn(UCT, revision=3, contract_id="c", trace={})
    assert r["ok"] and r["turn"] == "js" and r["attempts"] == 0 and r["cost_usd"] == 0.0 and r["model"] is None
    assert r["script"]["source"] == UCT and r["script"]["name"] == "ATR% Multiple Cloud" and r["script"]["round"] == 0
    assert r["reply"] == code_paste.JS_PASTE_REPLY and r["envelope"]["ops"] == [] and r["envelope"]["baseRevision"] == 3


def test_a_uct_paste_the_first_look_refuses_is_not_opened(monkeypatch):
    monkeypatch.setattr(sjs, "program_check", lambda source: ("the program does not compile: x", None))
    assert sjs.pasted_js_turn(UCT, revision=0, contract_id="c") is None


def test_the_door_opens_a_bare_uct_paste_and_never_calls_the_writer(lanes, monkeypatch):
    monkeypatch.setattr(sjs, "program_check", lambda source: (None, None))
    r = route(lanes, UCT)
    assert lanes == [] and r["turn"] == "js" and r["script"]["source"] == UCT


def test_a_uct_paste_with_an_instruction_is_an_edit_of_that_program(lanes, monkeypatch):
    seen = {}
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: seen.update(k) or lanes.append("js") or {"ok": True, "turn": "js"})
    trace = {}
    route(lanes, "Make the cloud thicker:\n" + UCT, trace=trace)
    assert lanes == ["js"] and trace["paste_edit"] is True
    assert seen["prior"] == {"lane": "js", "source": UCT, "name": "ATR% Multiple Cloud"}


def test_a_uct_paste_the_first_look_refuses_is_repaired_as_an_edit(lanes, monkeypatch):
    seen = {}
    monkeypatch.setattr(sjs, "program_check", lambda source: ("the program does not compile: x", None))
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: seen.update(k) or lanes.append("js") or {"ok": True, "turn": "js"})
    route(lanes, UCT)
    assert lanes == ["js"] and seen["prior"]["source"] == UCT


@pytest.mark.parametrize("asked", ["", "Make the lines thicker:\n"])
def test_a_deepvue_paste_is_ported_under_the_task_with_its_code_as_data(asked):
    sent = sjs._request_text(asked + DEEPVUE, {"sym": "AMD", "tf": "D"})
    assert "<uct_import_source>" in sent and "globalThis.indicator" in sent and code_paste.DEEPVUE_JS_TASK in sent
    assert ("<member_request>" in sent) == bool(asked)
    # the member's words are the request, never part of the data
    if asked:
        assert sent.index("Make the lines thicker") < sent.index("<uct_import_source>")
        assert "Make the lines thicker" not in sent[sent.index("<uct_import_source>"):sent.index("</uct_import_source>")]


def test_the_port_task_names_the_correspondences_the_owner_s_cloud_needed():
    task = code_paste.DEEPVUE_JS_TASK
    for words in ("'#RRGGBBAA'", "`params` is `inputs`", "`bar.params.<key>` is `bar.input.<key>`", "`pane: 'price'`",
                  "`style: 'dashed'`", "`between`", "bar.label(", "never add anything the paste does not draw"):
        assert words in task, words


def test_a_paste_is_never_a_big_ask_and_its_port_is_whole():
    """(2026-12-19, measured on the local door: the port shipped 7 lines and offered the six clouds, the labels and two
    settings as "Add the rest", because the paste's separators read as ~140 parts)"""
    from api.services import ask_parts, output_budget
    big = open(__file__.replace("test_pasted_javascript.py", "fixtures/authoring/deepvue_atr_cloud.js"), encoding="utf-8").read()
    assert output_budget.parts_asked(big) > output_budget.BIG_ASK_PARTS          # CONTROL: it would read as a big ask
    assert code_paste.kind_of(big) == code_paste.DEEPVUE
    assert output_budget.big_ask(big) is False and ask_parts.checklist(big) == []
    note = output_budget.budget_text(big)
    assert "PORT EVERY PART" in note and "Build the CORE only" not in note and "Build AT MOST" not in note
    # a member's words that list parts are still a big ask
    assert output_budget.big_ask(", ".join(f"part {i}" for i in range(12))) is True
