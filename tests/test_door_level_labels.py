"""(2026-12-25) LEVEL LINES CARRY A NAME AND A PRICE AT THEIR RIGHT END (`door_level_labels`).

A build asked for an entry and a stop drew two flat lines on the price chart with no label and no legend value: the
member cannot tell which is which or read either price. The run's own record of where its drawings stand gives the
fact; (2026-12-27, Rework 3) the finding NEVER starts a call: it rides a self-check repair the turn makes for another
finding, asking for a label at each line's right end in its own colour with its name and price. A one-bar stub is never
labelled (a label would hide it). Positives and controls; the programs and replies are written for this test.
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from api.services import door_in_view as div
from api.services import door_level_labels as dll
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

BARS = [{"t": 20260102 + i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(30)]
NEWEST = len(BARS) - 1
PRICE = {"pane": "price"}
ASK = "Draw my entry just over yesterday's high and my stop at its low"


def _line(y, x1=NEWEST - 10, x2=NEWEST, e=None, p=None):
    row = {"k": "line", "g": [float(x1), float(y), float(x2), float(y)]}
    if e:
        row["e"] = e
    if p:
        row["p"] = True
    return row


def _drawn(*rows):
    return {div.STAND: list(rows)}


TWO = _drawn(_line(41.2), _line(44.5))


# ── the fact ───────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_FACT_two_flat_unlabelled_lines_reaching_the_newest_bar():
    assert dll.check(TWO, PRICE, NEWEST) == {"levels": [41.2, 44.5]}
    # carried right from an earlier bar counts as reaching it; so does a line on the price chart from an own pane
    assert dll.check(_drawn(_line(41.2, x2=NEWEST - 20, e="right"), _line(44.5)), PRICE, NEWEST)["levels"] == [41.2, 44.5]
    assert dll.check(_drawn(_line(41.2, p=True), _line(44.5, p=True)), {"pane": "own"}, NEWEST)["levels"] == [41.2, 44.5]


@pytest.mark.parametrize("drawings, meta", [
    (_drawn(_line(41.2)), PRICE),                                                   # one line: nothing to tell apart
    (_drawn(*[_line(40 + i) for i in range(dll.LEVELS_MAX + 1)]), PRICE),           # a ladder is a design
    (_drawn(_line(41.2), _line(44.5), {"k": "label", "g": [NEWEST, 44.6, NEWEST, 44.6]}), PRICE),   # labelled
    (_drawn(_line(41.2, x2=NEWEST - 30), _line(44.5, x2=NEWEST - 30)), PRICE),       # history, not current levels
    (_drawn({"k": "line", "g": [NEWEST - 10.0, 41.0, NEWEST, 44.0]}, _line(44.5)), PRICE),          # a slope
    (_drawn(_line(41.2, x1=NEWEST - 1), _line(44.5, x1=NEWEST - 1)), PRICE),         # one-bar stubs (`door_short_line`)
    # (2026-12-27) one-bar stubs carried right: a label at the newest bar would sit on top of each and hide it
    (_drawn(_line(41.2, x1=NEWEST - 1, e="right"), _line(44.5, x1=NEWEST - 1, e="right")), PRICE),
    (_drawn(_line(41.2, x1=NEWEST, e="right"), _line(44.5, x1=NEWEST, e="right")), PRICE),
    (_drawn(_line(41.2), _line(44.5, x1=NEWEST - 1, e="right")), PRICE),             # one level left: nothing to tell apart
    (TWO, {"pane": "own"}),                                                          # an oscillator's own pane
])
def test_CONTROL_no_fact(drawings, meta):
    assert dll.check(drawings, meta, NEWEST) is None


def test_the_fact_rides_the_in_view_facts():
    facts = div.with_fact({}, "D", BARS, PRICE, {}, TWO)
    assert facts[dll.FACT] == {"levels": [41.2, 44.5]}


# ── the finding ────────────────────────────────────────────────────────────────────────────────────────────────────
SRC = "indicator({ name: 'Levels', pane: 'price', outputs: { a: {} }, compute(bar) { return { a: null } } })"
FACTS = {dll.FACT: {"levels": [41.2, 44.5]}}


def test_THE_NOTE_names_the_lines_and_asks_for_a_label_at_each_right_end():
    note = dll.repair_note(dll.finding(FACTS, SRC, ASK))
    assert note.startswith("[js:level-labels]") and "41.2 and 44.5" in note and dll.REPAIR in note
    # (2026-12-27) placed where the chart shows it whole: a body at the newest bar, never text nudged past the edge
    for words in ("At the newest bar", "style 'left' with no offsetX", "line's own colour", "its name and its price",
                  "leave the lines as drawn"):
        assert words in note
    assert dll.repair_note(None) is None and dll.repair_note({"code": dll.CODE, "levels": [41.2]}) is None


def test_ALSO_NOTE_rides_another_repair_s_note_and_never_stands_alone():
    trace = {}
    got = dll.also_note("[js:verify] fix the flat line.", FACTS, SRC, ASK, (), trace)
    assert got.startswith("[js:verify] fix the flat line. [js:level-labels]") and trace[dll.REPAIRED] is True
    for note in (None, "", "   "):                                                   # no repair: no note of its own
        trace = {}
        assert dll.also_note(note, FACTS, SRC, ASK, (), trace) == note and dll.REPAIRED not in trace
    trace = {}
    assert dll.also_note("[js:verify] x.", {}, SRC, ASK, (), trace) == "[js:verify] x." and not trace   # no fact


@pytest.mark.parametrize("message, earlier, source", [
    ("Draw my entry and stop, no labels", (), SRC),
    ("Draw my entry and stop", ("keep it clean: just the lines",), SRC),             # an earlier turn's words count
    ("Draw my entry and stop without price labels", (), SRC),
    ("Show the 20 and 50 day averages as flat lines", (), SRC),                      # no level asked
    (ASK, (), SRC.replace("outputs: { a: {} }", "outputs: { a: { type: 'value', legend: true } }")),   # legend value
])
def test_CONTROL_no_finding(message, earlier, source):
    assert dll.finding(FACTS, source, message, earlier) is None
    assert dll.also_note("[js:verify] x.", FACTS, source, message, earlier, {}) == "[js:verify] x."


def test_SWITCH_OFF_no_fact_and_no_finding(monkeypatch):
    monkeypatch.setenv(dll.ENV, "off")
    assert dll.check(TWO, PRICE, NEWEST) is None and dll.finding(FACTS, SRC, ASK) is None
    assert dll.also_note("[js:verify] x.", FACTS, SRC, ASK) == "[js:verify] x."
    assert dll.FACT not in div.with_fact({}, "D", BARS, PRICE, {}, TWO)


LINES = """indicator({ name: 'Entry and stop', pane: 'price', outputs: { a: { type: 'value' } },
  compute(bar) {
    if (bar.isLast) {
      bar.line('entry', bar.index - 10, bar.high + 1, bar.index, bar.high + 1, { color: '#22c55e' })
      bar.line('stop', bar.index - 10, bar.low - 1, bar.index, bar.low - 1, { color: '#ef4444' })
    }
    return { a: bar.close }
  } })"""


def test_a_real_run_of_two_unlabelled_levels_has_the_fact():
    src = LINES
    div.watch()
    run = ssl.run(src, BARS)
    facts = div.with_fact({}, "D", BARS, run["meta"], run["columns"], run["drawings"])
    assert facts[dll.FACT]["levels"] == [BARS[-1]["l"] - 1, BARS[-1]["h"] + 1]
    labelled = src.replace("return { a: bar.close }", "if (bar.isLast) { bar.label('e', bar.index, bar.high + 1, "
                           "'Entry') ; bar.label('s', bar.index, bar.low - 1, 'Stop') }\n        return { a: bar.close }")
    run = ssl.run(labelled, BARS)
    assert dll.FACT not in div.with_fact({}, "D", BARS, run["meta"], run["columns"], run["drawings"])


STUBS = LINES.replace("bar.index - 10, bar.high + 1", "bar.index - 1, bar.high + 1").replace(
    "bar.index - 10, bar.low - 1", "bar.index - 1, bar.low - 1")


def test_WITH_THE_MEND_a_one_bar_stub_is_never_labelled_and_a_mended_line_is_labelled_at_its_new_end():
    """(2026-12-27) `door_short_line_mend` (#6596) lengthens a one-bar level to 20 bars; the two never fight: on the
    stubs only the short-line fact holds (no label would sit on a stub), and on the mended program the label fact holds
    for lines that now start 20 bars back and end at the newest bar, where the label goes."""
    from api.services import door_short_line as dsl
    from api.services import door_short_line_mend as mend
    div.watch()
    run = ssl.run(STUBS, BARS)
    facts = div.with_fact({}, "D", BARS, run["meta"], run["columns"], run["drawings"])
    assert dsl.FACT in facts and dll.FACT not in facts
    carried = STUBS.replace("{ color: '#22c55e' }", "{ color: '#22c55e', extend: 'right' }").replace(
        "{ color: '#ef4444' }", "{ color: '#ef4444', extend: 'right' }")
    run = ssl.run(carried, BARS)                                                     # carried right: still a stub
    assert dll.FACT not in div.with_fact({}, "D", BARS, run["meta"], run["columns"], run["drawings"])
    fixed = mend.mended(STUBS)
    assert fixed and "Math.max(0, bar.index - 20)" in fixed
    run = ssl.run(fixed, BARS)
    facts = div.with_fact({}, "D", BARS, run["meta"], run["columns"], run["drawings"])
    assert dsl.FACT not in facts and facts[dll.FACT]["levels"] == [BARS[-1]["l"] - 1, BARS[-1]["h"] + 1]
    ends = [r["g"] for r in run["drawings"][div.STAND] if r.get("k") == "line"]
    assert ends and all(max(g[0], g[2]) == NEWEST and abs(g[2] - g[0]) == 20 for g in ends)


def test_the_trace_tag_is_a_route_name():
    from api.services import definition_conversation as dconv
    assert dll.REPAIRED in dconv.JS_STEP_FLAGS and dll.REPLY_KEPT in dconv.JS_STEP_FLAGS
    assert dconv.routes_of({"js": {dll.REPAIRED: True}}) == "js:" + dll.REPAIRED
    assert dconv.routes_of({"js": {dll.REPLY_KEPT: True}}) == "js:" + dll.REPLY_KEPT


# ── the draft's reply, kept when the repair only added labels (2026-12-27) ────────────────────────────────────────
DRAFT = """indicator({ name: 'Sizing', pane: 'price',
  inputs: { eq: { type: 'float', default: 100000 }, off: { type: 'float', default: 0.01 } },
  outputs: { v: { type: 'value' } },
  compute(bar) {
    if (!bar.isLast) return { v: bar.close }
    const en = bar.high + bar.input.off, sp = bar.low
    bar.line('entry', bar.index - 1, en, bar.index, en, { color: '#facc15', extend: 'right' })
    bar.line('stop', bar.index - 1, sp, bar.index, sp, { color: '#ef4444', extend: 'right' })
    const f = v => v.toFixed(2)
    bar.table('size', null, [['Entry', f(en)], ['Stop', f(sp)]])
    return { v: bar.close }
  } })"""
LABEL_E = "    bar.label('entryLbl', bar.index, en, 'Entry ' + f(en), { color: '#facc15', style: 'left' })"
LABEL_S = "    bar.label('stopLbl', bar.index, sp, 'Stop ' + f(sp), { color: '#ef4444', style: 'left' })"
STOP = "    bar.line('stop', bar.index - 1, sp, bar.index, sp, { color: '#ef4444', extend: 'right' })\n"


def _labelled(src=DRAFT, after=STOP):
    return src.replace(after, after + LABEL_E + "\n" + LABEL_S + "\n")


def _min(src):
    return ";".join(x.strip() for x in src.splitlines())


@pytest.mark.parametrize("draft, repaired", [
    (DRAFT, _labelled()),                                                            # two label lines added
    (_min(DRAFT), _min(_labelled())),                                                # one minified line, `;` after each
    (DRAFT, _labelled().replace("    const f = v => v.toFixed(2)\n", "")             # the labels' format helper moved up
     .replace(STOP, "    const f = v => v.toFixed(2)\n" + STOP)),
    (_labelled(after="    const f = v => v.toFixed(2)\n").replace(LABEL_S + "\n", ""),   # a draft label kept, one added
     _labelled(after="    const f = v => v.toFixed(2)\n")),
])
def test_ONLY_LABELS_ADDED(draft, repaired):
    assert dll.only_labels_added(draft, repaired) is True


MOVED = DRAFT.replace("    const en = bar.high + bar.input.off, sp = bar.low\n", "")


@pytest.mark.parametrize("draft, repaired", [
    (DRAFT, DRAFT),                                                                  # nothing added
    (DRAFT, _labelled().replace("['Stop', f(sp)]]", "['Stop', f(sp)], ['Risk', f(en - sp)]]")),   # a table row too
    (DRAFT, _labelled().replace("bar.index - 1, sp, bar.index, sp", "bar.index - 1, sp, bar.index + 5, sp")),  # a line's end
    (DRAFT, _labelled().replace("default: 0.01", "default: 0.05")),                 # an input's default
    (DRAFT, _labelled().replace("outputs: { v: { type: 'value' } }", "outputs: { v: { type: 'value', legend: true } }")),
    (_labelled().replace(LABEL_S + "\n", ""),                                       # a draft label rewritten
     _labelled().replace("'Entry ' + f(en)", "'Buy ' + f(en)")),
    (DRAFT, _labelled().replace("    return { v: bar.close }\n  } })", "    return { v: bar.open }\n  } })")),
    (DRAFT, MOVED.replace(STOP, STOP + "    const en = bar.high + bar.input.off, sp = bar.low\n" + LABEL_E + "\n")),  # a rule moved
    (DRAFT.replace("const f = v => v.toFixed(2)", "const f = v => v.toFixed(2), k = 2"),   # a helper with a second value
     _labelled().replace("    const f = v => v.toFixed(2)\n", "").replace(STOP, "    const f = v => v.toFixed(2), k = 2\n" + STOP)),
    (DRAFT, _labelled().replace(LABEL_S, "    bar.label('stopLbl', bar.index, sp, 'Stop ' + f(sp)")),   # an unread call
    (DRAFT, None),
])
def test_CONTROL_not_only_labels(draft, repaired):
    assert dll.only_labels_added(draft, repaired) is False


def test_KEPT_REPLY_the_draft_s_reply_only_after_this_repair_and_only_labels(monkeypatch):
    trace = {dll.REPAIRED: True}
    assert dll.kept_reply(({}, "draft says", DRAFT), _labelled(), "repair says", trace) == "draft says"
    assert trace[dll.REPLY_KEPT] is True
    assert dll.kept_reply(({}, "draft says", DRAFT), _labelled(), "repair says", {}) == "repair says"   # another repair
    assert dll.kept_reply(({}, "", DRAFT), _labelled(), "repair says", {dll.REPAIRED: True}) == "repair says"
    changed = _labelled().replace("default: 0.01", "default: 0.05")
    trace = {dll.REPAIRED: True}
    assert dll.kept_reply(({}, "draft says", DRAFT), changed, "repair says", trace) == "repair says"
    assert dll.REPLY_KEPT not in trace
    # (2026-12-27) the note rode a repair for another finding read from the draft's REPLY: its fix may be the reply
    trace = {dll.REPAIRED: True, "verify_repaired": ["part-offered"]}
    assert dll.kept_reply(({}, "draft says", DRAFT), _labelled(), "repair says", trace) == "repair says"
    trace = {dll.REPAIRED: True, "verify_repaired": ["plots-flat"]}                 # a program finding: labels only
    assert dll.kept_reply(({}, "draft says", DRAFT), _labelled(), "repair says", trace) == "draft says"
    monkeypatch.setenv(dll.REPLY_ENV, "off")
    assert dll.kept_reply(({}, "draft says", DRAFT), _labelled(), "repair says", {dll.REPAIRED: True}) == "repair says"


def test_REPLY_FOUND_is_the_code_the_reply_check_gives():
    found = dsv.offered_parts("Drew the ratio. Would you like me to add the z-score below it?",
                              "Plot the XLY/XLP ratio and its z-score")
    assert found and {f.code for f in found} <= set(dll.REPLY_FOUND)


# ── in the turn, with a stand-in writer and a stand-in check ──────────────────────────────────────────────────────
@pytest.fixture
def lane(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"answers": [], "verdicts": [], "sent": []}

    def fake(messages):
        seen["sent"].append(json.dumps(messages, default=str))
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        usage = SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0,
                                cache_creation_input_tokens=0)
        return SimpleNamespace(content=[block], usage=usage), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: seen["verdicts"].pop(0) if len(seen["verdicts"]) > 1
                        else seen["verdicts"][0])
    return seen


def _verdict(facts, findings=()):
    return dsv.Verdict(ran=True, facts={"bars": 30, "sym": "AAPL", "tf": "D", **facts}, findings=list(findings),
                       advice=[], record={"pane": "price", "outputs": {}, "drawings": None})


#: another finding the self-check sends the program back for (written for this test)
FLAT = dsv.Finding("plots-flat", "a", "`a` is the same value (1) on every bar")
OFFERED = dsv.Finding("part-offered", "table", "the table the member asked for was offered as a next step instead of built")
REPLY = "A green line marks the entry one point over today's high and a red line the stop one point under its low."


def _turn(lane, message, verdicts, answers=2, then=None):
    from api.services import script_js_conversation as sjs
    lane["verdicts"].extend(verdicts)
    lane["answers"].extend({"disposition": "script", "name": "Levels", "source": LINES, "reply": REPLY}
                           for _ in range(answers))
    if then:
        lane["answers"][-1] = then
    trace = {}
    out = sjs.js_turn(message, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                      contract_id="uct.authoring.patch/1", trace=trace)
    return out, trace


def test_IN_THE_TURN_the_finding_alone_makes_no_call_and_says_nothing(lane):
    """(2026-12-27, Rework 3) the last drive's shape: unlabelled levels and no other finding. One call, no sentence."""
    out, trace = _turn(lane, ASK, [_verdict(FACTS)], answers=1)
    assert len(lane["sent"]) == 1 and dll.REPAIRED not in trace["js"] and "verify_repaired" not in trace["js"]
    assert out["ok"] and out["reply"].startswith(REPLY[:40]) and "41.2" not in out["reply"]


def test_IN_THE_TURN_the_note_rides_a_repair_made_for_another_finding_and_a_miss_says_nothing(lane):
    out, trace = _turn(lane, ASK, [_verdict(FACTS, [FLAT]), _verdict(FACTS, [FLAT])])   # the repair does not land
    repair = json.dumps(dll.REPAIR)[1:-1]
    assert len(lane["sent"]) == 2 and repair in lane["sent"][1] and repair not in lane["sent"][0]
    assert "the same value (1) on every bar" in lane["sent"][1]                        # the call is the other finding's
    assert trace["js"][dll.REPAIRED] is True and trace["js"]["verify_repaired"] == ["plots-flat"]
    assert out["ok"] and "41.2" not in out["reply"] and "label" not in out["reply"].lower()


def test_IN_THE_TURN_CONTROL_labelled_lines_ride_nothing(lane):
    out, trace = _turn(lane, ASK, [_verdict({}, [FLAT]), _verdict({})])
    assert len(lane["sent"]) == 2 and json.dumps(dll.REPAIR)[1:-1] not in lane["sent"][1]
    assert dll.REPAIRED not in trace["js"] and out["ok"]


LABELS = ("    bar.label('entryLbl', bar.index, bar.high + 1, 'Entry', { color: '#22c55e', style: 'left' })\n"
          "    bar.label('stopLbl', bar.index, bar.low - 1, 'Stop', { color: '#ef4444', style: 'left' })\n")
REWRITTEN = "Two lines run right of the newest bar, each ending in a label in its colour with its name and price."
LABELLED = LINES.replace("    return { a: bar.close }", LABELS + "    return { a: bar.close }")


def test_IN_THE_TURN_a_repair_whose_only_change_is_the_labels_ships_the_draft_s_reply(lane):
    out, trace = _turn(lane, ASK, [_verdict(FACTS, [FLAT]), _verdict({}, [FLAT])],
                       then={"disposition": "script", "name": "Levels", "source": LABELLED, "reply": REWRITTEN})
    assert len(lane["sent"]) == 2 and trace["js"][dll.REPLY_KEPT] is True
    assert out["ok"] and "red line the stop" in out["reply"] and "each ending in a label" not in out["reply"]


def test_IN_THE_TURN_CONTROL_a_repair_that_also_fixed_the_other_finding_keeps_its_reply(lane):
    fixed = LABELLED.replace("return { a: bar.close }", "return { a: bar.close - bar.open }")
    out, trace = _turn(lane, ASK, [_verdict(FACTS, [FLAT]), _verdict({})],
                       then={"disposition": "script", "name": "Levels", "source": fixed, "reply": REWRITTEN})
    assert len(lane["sent"]) == 2 and trace["js"][dll.REPAIRED] is True and dll.REPLY_KEPT not in trace["js"]
    assert out["ok"] and "each ending in a label" in out["reply"]


def test_IN_THE_TURN_CONTROL_a_repair_for_a_reply_finding_keeps_its_reply(lane):
    out, trace = _turn(lane, ASK, [_verdict(FACTS, [OFFERED]), _verdict({})],
                       then={"disposition": "script", "name": "Levels", "source": LABELLED, "reply": REWRITTEN})
    assert len(lane["sent"]) == 2 and trace["js"][dll.REPAIRED] is True and dll.REPLY_KEPT not in trace["js"]
    assert out["ok"] and "each ending in a label" in out["reply"]


def test_THE_WRITER_S_RULE_28_says_a_current_level_carries_its_name_and_price_at_its_right_end():
    """(2026-12-27, Rework 3) the writer is told once, in the rule it already reads for a current level, so a draft
    labels its lines with no repair. The clause sits inside rule 28's second sentence (open PR #6553 appends sentences
    after its last one)."""
    from api.services import script_js_conversation as sjs
    text = sjs.contract()
    clause = "one `bar.line` from the bar it starts on to the newest bar where a label names it and its price (drawn"
    assert clause in text
    assert text.index("28. A CURRENT LEVEL IS ONE LINE") < text.index(clause) < text.index("29. ONLY WHAT WAS ASKED")
