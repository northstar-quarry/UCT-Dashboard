"""AN EDIT ONLY A SCRIPT CAN HOLD, ON A FORMULA ON THE BENCH, IS WRITTEN BY THE JAVASCRIPT LANE (2026-12-04, Set H HD022).

"chart St. Louis Fed Financial Stress Index", then "add an average of its last 30 releases in the same pane": an
average of a weekly release over 30 bars is an average of 30 releases (`check_release_averages`), past what a formula
can write out, so the formula lane declined, and on an EMPTY bench that answer goes to the JavaScript lane
(`test_door_release_average_long`). On a bench the member was told no, and the rest of the conversation (make it 40,
recolour, undo) had nothing to act on. Here the JavaScript lane writes the indicator again WITH the edit, from the
bench's own lines, offered as an indicator of its own. No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_p2_truth_server import _B, conv, emits, env, model, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

WEEKLY = "FRED:STLFSI4"
DAILY = {"sym": "SPY", "tf": "D"}
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
ASK = "add an average of its last 30 releases in the same pane"
READ = {"type": "sym", "value": WEEKLY, "args": [{"type": "series", "name": "close"}]}


def bench():
    o = out("stlfsi", READ, label="FRED:STLFSI4", type_="series")
    o["formula"] = "sym('FRED:STLFSI4', close)"
    return view(1, [o], name="FRED:STLFSI4 Close")


def add_average():
    return {"op": "add_output", "key": "avg", "label": "30-bar average",
            "tree": {"type": "call", "name": "sma", "args": [READ, {"type": "num", "value": 30}]}}


def js_writes():
    answer = {"disposition": "script", "name": "Stress index and its release average", "source": RANGE_JS,
              "reply": "Draws the stress index and the average of its last 30 weekly releases.", "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def tools_called(client):
    return [c["tools"][0]["name"] for c in client.calls]


def test_THE_CASE_the_javascript_lane_writes_the_indicator_with_the_edit(conv, clean_env, model, lane):
    declined = env(1, [], disposition="unsupported", reply="It averages the last 30 releases; written as a script.")
    client = model([emits(env(1, [add_average()], reply="Added it.")), emits(declined), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js" and dc.BENCH_REWRITTEN_LINE in r["reply"]
    sent = str(client.calls[2]["messages"])
    assert "The indicator this is about draws" in sent and "FRED:STLFSI4" in sent   # the bench's own line was handed on


def test_CONTROL_another_decline_on_the_bench_is_not_rewritten(conv, clean_env, model, lane):
    client = model([emits(env(1, [], disposition="unsupported", reply="UCT has no order-book data."))])
    r = conv.converse("add the order book depth", user_id="u1", view=bench(), chart=DAILY, admin=True,
                      accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME] and r.get("turn") != "js"
    assert dc.bench_needs_a_script({"disposition": "unsupported"}, {"refusals": [{"gate": "envelope:reference"}]}) is False
    assert dc.bench_needs_a_script({"disposition": "unsupported"}, {"refusals": [{"gate": dc.RELEASE_AVERAGE_GATE}]})


def test_THE_CASE_D0001_a_calculation_timeframe_for_an_indicator_reading_another_series(conv, clean_env, model, lane):
    """(Set D D0001) "calculate it on the weekly timeframe" on a background reading UCT's forward P/E: the engine calculates
    an indicator that reads another series on the chart's own timeframe only, and the member was offered a 100-day
    stand-in. The JavaScript lane calculates it on weekly bars (D0013 did, from an empty bench)."""
    declined = env(1, [], disposition="unsupported", reply="An indicator reading another series stays on this timeframe.")
    client = model([emits(declined), js_writes()])
    r = conv.converse("calculate it on the weekly timeframe", user_id="u1", view=bench(), chart=DAILY, admin=True,
                      accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"


def test_CONTROL_a_calculation_timeframe_on_the_charts_own_bars_is_not_handed_on():
    own = {"definition": {"outputs": [{"tree": {"type": "call", "name": "rsi", "args": []}}]}}
    assert not dc.bench_needs_a_script({"disposition": "unsupported"}, {}, "calculate it on the weekly timeframe", own)
    assert dc.bench_needs_a_script({"disposition": "unsupported"}, {}, "calculate it on the weekly timeframe",
                                   {"definition": {"outputs": [{"tree": READ}]}})


def stand_in():
    return {"op": "add_output", "key": "lag", "label": "Five bars back",
            "tree": {"type": "offset", "value": 5, "args": [READ]}}


def test_THE_CASE_D0101_a_daily_stand_in_for_a_weekly_calculation_is_handed_on(conv, clean_env, model, lane):
    """(Set D D0101) "calculate it on the weekly timeframe" on a COT average was changed to a 150-daily-bar average and
    said as a swap. The JavaScript lane calculates it on weekly bars."""
    client = model([emits(env(1, [stand_in()], reply="Added the reading five daily bars back instead.")), js_writes()])
    r = conv.converse("calculate it on the weekly timeframe", user_id="u1", view=bench(), chart=DAILY, admin=True,
                      accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"


def test_CONTROL_a_change_that_samples_each_week_stands():
    weekly = {"disposition": "change", "envelope": {"ops": [{"tree": {"type": "series", "name": "weekfirst"}}]}}
    daily = {"disposition": "change", "envelope": {"ops": [stand_in()]}}
    view_ = {"definition": {"outputs": [{"tree": READ}]}}
    own = {"definition": {"outputs": [{"tree": {"type": "call", "name": "rsi", "args": []}}]}}
    ask = "calculate it on the weekly timeframe"
    assert dc.bench_needs_a_script(daily, {}, ask, view_)
    assert not dc.bench_needs_a_script(weekly, {}, ask, view_)
    assert not dc.bench_needs_a_script(daily, {}, ask, own)
    assert not dc.bench_needs_a_script(daily, {}, "make it 150", view_)


# ── (2026-12-04, Set H HD033 / HD040) the rewrite is the indicator the member changes from then on ──────────────────────
PRIOR_JS = "// the rewrite before this edit" + chr(10) + RANGE_JS
REWRITE = {"lane": "js", "source": PRIOR_JS, "name": "Stress index and its release average", "replaces_bench": True}


def test_THE_CASE_HD033_an_edit_after_the_rewrite_changes_the_rewrite(conv, clean_env, model, lane):
    """"make the average 55" after the bench was written again as a JavaScript indicator: the member was told to set it
    in that indicator's settings. The JavaScript lane edits the rewrite, and the answer stays marked as the bench's."""
    client = model([js_writes()])
    r = conv.converse("make the average 55", user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS,
                      script=REWRITE)
    assert tools_called(client) == [sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js" and r["script"].get("replaces_bench") is True
    assert dc.BENCH_REWRITTEN_LINE in r["reply"]
    assert "the rewrite before this edit" in str(client.calls[0]["messages"])     # the rewrite is the script edited


def test_CONTROL_a_script_that_does_not_replace_the_bench_is_not_carried_over_it(conv, clean_env, model, lane):
    client = model([emits(env(1, [add_average()], reply="Added it."))])
    plain = {k: v for k, v in REWRITE.items() if k != "replaces_bench"}
    conv.converse("add an average of its last 30 releases in the same pane", user_id="u1", view=bench(), chart=DAILY,
                  admin=True, accepts=ACCEPTS_JS, script=plain)
    assert tools_called(client)[0] == dc.TOOL_NAME                       # the formula on the bench is the artifact


def test_THE_CASE_the_first_rewrite_is_marked_too(conv, clean_env, model, lane):
    declined = env(1, [], disposition="unsupported", reply="It averages the last 30 releases; written as a script.")
    model([emits(env(1, [add_average()], reply="Added it.")), emits(declined), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert r["turn"] == "js" and r["script"].get("replaces_bench") is True


# ── (2026-12-22, rig idea M009: "the old stop still draws" / "added as a second indicator") the rewrite takes the
#    formula's place in the window (`authoringState.scriptTakesBench`), and the door's line says that ───────────────────
def test_THE_LINE_says_the_rewrite_takes_the_indicators_place_and_how_to_get_it_back():
    from api.services import door_finding_words as words
    line = dc.BENCH_REWRITTEN_LINE
    assert "takes your indicator's place" in line and "Undo brings the original back" in line
    for untrue_now in ("unchanged", "of its own", "second indicator"):
        assert untrue_now not in line
    assert not words.machine_words(line) and not words.reads_as_code(line)        # plain words
    assert len(line) <= 220
    # CONTROL: a Pine script written from the bench opens in the editor as a script of its own, and still says so
    assert "of its own" in dc.BENCH_PINE_LINE and "unchanged" in dc.BENCH_PINE_LINE


def test_THE_CASE_once_the_window_put_it_in_place_the_next_edit_changes_the_script(conv, clean_env, model, lane):
    """The window now sends the rewrite with an EMPTY bench (the formula stepped aside): the turn is the JavaScript
    lane's edit of that script, with no formula call."""
    from tests.test_p2_truth_server import empty_view
    client = model([js_writes()])
    r = conv.converse("make the average 55", user_id="u1", view=empty_view(2), chart=DAILY, admin=True,
                      accepts=ACCEPTS_JS, script=REWRITE)
    assert tools_called(client) == [sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"
    assert "the rewrite before this edit" in str(client.calls[0]["messages"])
    assert "indicator you are editing is unchanged" not in r["reply"]


def test_the_browser_suites_copy_of_the_line_is_the_line():
    """(2026-12-22, #6033) the two browser suites that check the member reads this line once read it from
    `tests/fixtures/bench_rewritten_line.json`, not from this module (the vitest gate's read set names `tests/fixtures`,
    not the door). The copy is the constant, so a rewording here fails by name until the fixture follows."""
    import json
    import pathlib
    fixture = json.loads((pathlib.Path(__file__).parent / "fixtures" / "bench_rewritten_line.json").read_text(encoding="utf-8"))
    assert fixture["line"] == dc.BENCH_REWRITTEN_LINE
