"""(2026-12-21, P5599 driven six times on five ideas: 13 of 30 passes without `bar.ta.bases`, 8 of 30 with it)
WHAT THE WRITER IS TOLD WITH THE BASE HELPER, AND WHO IS TOLD IT.

Read off the saved builds, the first cut's words did three things: "Draw a base as one box" turned every cup and double
bottom the member asked to see into a rectangle; `last` ("the newest breakout's base") was read as the newest base, so
trade plans hung off a pivot two years old; and "never a hand-written N-bar window test" rode with asks whose tight
five-bar ranges are exactly that, and with an ask about the bases of supply and demand zones, which the helper does not find.
"""
import datetime as dt
import json
import math
import re

import pytest

from api.services import door_build_rules as rules
from api.services import js_examples
from api.services import script_js_conversation as js


@pytest.mark.parametrize("ask", [
    "find flat bases, double bottoms and cups with handles, draw each shape and mark the buy point",
    "show cup and handle bases with a trade plan drawn from the pivot",
    "box the deeper bases and arrow the breakout bar",
    "a table that grades trend, momentum and base formation",
    "is the stock basing after its run? mark the base breakout",
    # (2027-01-01) a base told without its name: a window written by hand boxed the climbs too
    "it shoots up fast and then sits sideways for some weeks, draw the even ceiling and the pop",
    "draw the flat top while it builds",
])
def test_an_ask_about_bases_is_handed_the_helper_its_steer_and_its_example(monkeypatch, ask):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert "bases" in js.gated_tools(ask)
    text, _ = js.gated_tools_text(ask)
    assert "`bases({" in text and "r.status" in text and "bar.polyline(id + 'line', r.points" in text


@pytest.mark.parametrize("ask", [
    # the bases of supply and demand zones are a few small candles between two strong moves: another tool's subject
    "find the bases between two strong moves, rally-base-drop as supply in red and drop-base-rally as demand in green",
    "supply and demand zones from the base candles before each strong move",
    # 'base' as an everyday word, or another indicator's own term
    "an ichimoku cloud with the conversion line and the base line",
    "plot the ratio to a base of 100 on the first bar",
    "a moving average based on volume",
    "colour the candles grey when the market is sideways",
])
def test_CONTROL_a_base_that_is_not_a_growth_stock_base_does_not_name_the_helper(ask):
    assert "bases" not in js.gated_tools(ask)


def test_the_steer_keeps_the_asked_shape_the_asked_parts_and_never_points_at_an_older_base():
    gate = js._helper_doc()["gated"]["bases"]
    row = next(r for r in js._helper_doc()["ta"] if r[0].startswith("bases("))
    said = gate["say"]
    for text in (said, row[2]):
        assert "one box" not in text                                       # the words that drew every cup as a rectangle
        assert ".last" not in text and "last =" not in text                # nothing to fall back to
        assert "bar.polyline" in text
    assert "never as a box" in said and "r.age" in said
    assert "every other part of the ask" in said and "still built in full" in said
    assert "tight ranges" in said                                          # a five-bar range the member asks for is not a base test
    assert "status" in row[1] and "points" in row[1] and "last" not in row[1].replace("lowIndex", "")


# (2026-12-22, rig N145 / N414: 10 builds of 12 called `bar.ta.bases()` bare) THE OPTIONS WERE IN THE SIGNATURE AND NOWHERE
# IN THE STEER, which named the call with empty brackets: what counts as a base was nobody's setting, and a member's own
# depth or length had nowhere it was told to go.

def test_the_steer_names_the_options_as_the_members_numbers_and_never_drops_a_stated_rule():
    gate = js._helper_doc()["gated"]["bases"]
    row = next(r for r in js._helper_doc()["ta"] if r[0].startswith("bases("))
    said = gate["say"]
    assert "the member's numbers are those options, each a setting" in said
    for option in ("flatWeeks", "cupWeeks", "flatDepth", "cupDepth: [15, 30]", "priorGain", "maxWeeks"):
        assert option in said, option
        assert option.split(":")[0] in row[0], option                      # every option the steer names is one the helper takes
    assert "bar.ta.bases({ flatDepth: bar.input.flatDepth" in said
    assert "tested by hand on r, or the reply says the helper's definition was used: never dropped in silence" in said
    text, _ = js.gated_tools_text("find flat bases no deeper than 12% and at least 6 weeks long")
    assert "'no deeper than 15%' -> flatDepth" in text


def test_CONTROL_the_option_steer_rides_only_with_asks_about_bases():
    assert "flatDepth" not in js.helper_table()


def test_the_example_is_the_one_the_gate_names_and_reads_the_status_and_the_shape():
    progs = {p["id"]: p["source"] for p in json.loads(js_examples.EXEMPLARS.read_text(encoding="utf-8"))["programs"]}
    src = progs[js._helper_doc()["gated"]["bases"]["example"]]
    assert "bar.ta.bases()" in src and "r.status" in src and "bar.polyline(id + 'line', r.points" in src and "r.last" not in src
    text, _ = js.gated_tools_text("find flat bases and cups with handle")
    assert src.strip() in text


# ⭐⭐ (2026-12-22, rig P5599 r2) THE SAME BASE CHANGES KIND AS IT GROWS, AND A WEEK HAS NO DATE TO READ. Two of three builds
# of one ask, and every first draft of another, keyed a base's box and its polyline on one id, as the worked example did:
# the chart stopped the script ("the id already names a box") and drew nothing. One build read a week's date to find where
# a week starts, which the chart serves for days only.

def _days(closes):
    d, out = dt.date(2024, 1, 1), []
    for c in closes:
        while d.weekday() > 4:
            d += dt.timedelta(days=1)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 0.5, "l": c - 0.5, "c": c, "v": 1e6})
        d += dt.timedelta(days=1)
    return out


def _ramp(a, b, n):
    return [a + (b - a) * (k + 1) / n for k in range(n)]


#: a 100% advance, six quiet weeks under its peak (a flat base), then a fall, a right side and a handle (the same peak's cup)
FLAT_THEN_CUP = ([50.0] + _ramp(50, 100, 40) + [95 + 3 * math.sin(k / 3) for k in range(30)]
                 + _ramp(92, 78, 10) + _ramp(78, 98, 12) + _ramp(98, 94, 6))
ONE_ID = """indicator({ name: 'Bases', pane: 'price', inputs: {}, outputs: { p: { type: 'value', label: 'Buy point' } },
  compute(bar) {
    const r = bar.ta.bases()
    if (!r.kind) return { p: null }
    const id = 'b' + r.start
    if (r.kind === 'flat') bar.box(id, r.start, r.pivot, r.end, r.low)
    else bar.polyline(id, r.points)
    SAME_BAR
    return { p: r.pivot }
  } })"""


def _example():
    progs = {p["id"]: p["source"] for p in json.loads(js_examples.EXEMPLARS.read_text(encoding="utf-8"))["programs"]}
    return progs[js._helper_doc()["gated"]["bases"]["example"]]


def _ran(source, closes=FLAT_THEN_CUP):
    from api.services import script_server_lane as ssl
    if not ssl.available():
        pytest.skip("QuickJS is not installed here")
    return ssl.run(source, _days(closes))


def _kinds(run):
    return set(run["drawings"]["kinds"])                   # (the server lane says which kinds were drawn, not their ids)


def test_the_worked_example_draws_a_base_that_turns_from_flat_into_a_cup():
    """It runs to the last bar (`jsLaneBases.test.js` reads the ids: the cup's line, and the flat base's box gone)."""
    assert {"polyline", "line", "label"} <= _kinds(_ran(_example()))
    flat_only = FLAT_THEN_CUP[:41 + 30]
    assert _kinds(_ran(_example(), flat_only)) == {"box", "line", "label"}                  # CONTROL: while it is flat


def test_the_example_and_the_steer_never_put_two_kinds_of_drawing_under_one_id():
    said = js._helper_doc()["gated"]["bases"]["say"]
    for text in (said, _example()):
        assert not re.search(r"bar\.(box|polyline)\(id,", text)
        assert "id + 'box'" in text and "id + 'line'" in text
        assert "bar.remove(id + 'box')" in text and "bar.remove(id + 'line')" in text
    assert "ONE ID PER KIND OF DRAWING" in said and "can turn from a flat base into a cup" in said


def test_THE_ENGINE_one_id_redrawn_as_another_kind_on_a_later_bar_replaces_the_old_drawing():
    """A build written the old way (one id for the box and the line) is drawn, here as on the chart: one prelude."""
    assert "polyline" in _kinds(_ran(ONE_ID.replace("SAME_BAR", "")))
    assert _kinds(_ran(ONE_ID.replace("SAME_BAR", ""), FLAT_THEN_CUP[:41 + 30])) == {"box"}   # CONTROL: one kind, as before


def test_THE_ENGINE_CONTROL_two_kinds_under_one_id_on_one_bar_are_still_refused_by_name():
    from api.services import script_server_lane as ssl
    with pytest.raises(ssl.ScriptRefused) as why:
        _ran(ONE_ID.replace("SAME_BAR", "bar.label(id, r.end, r.low, 'base')"))
    assert why.value.guard == "script:object" and "already names a" in why.value.sentence


WEEK_DATE = """indicator({ name: 'Weeks', pane: 'price', inputs: {}, timeframes: ['W'],
  outputs: { wk: { type: 'marker', label: 'New week' } },
  compute(bar) { const st = bar.state, t = bar.tf('W', 'time'); const on = st.t !== undefined && t !== st.t; st.t = t; return { wk: on } } })"""
WEEK_SERVED = """indicator({ name: 'Weeks', pane: 'price', inputs: {},
  outputs: { wk: { type: 'marker', label: 'New week' } },
  compute(bar) { const st = bar.state, d = bar.session.weekday; const on = st.d !== undefined && d < st.d; st.d = d; return { wk: on } } })"""


def test_a_weeks_date_is_served_and_marks_the_bars_the_weekday_marks():
    """(2026-12-22) it was refused; `bar.tf('W', 'time')` is the start of the last finished week, so it changes on the first
    bar of each week (`tests/test_script_lane_week_month_start.py`)."""
    from api.services import door_self_verify as dsv
    v = dsv.verify_js(WEEK_DATE, "mark the first day of each week", {"sym": "AAPL", "tf": "D"}, bars=_days(FLAT_THEN_CUP))
    if not v.ran:
        pytest.skip("QuickJS is not installed here")
    assert not [f.sentence for f in v.findings if f.code == "runtime-error"]


def test_CONTROL_the_served_way_marks_one_bar_a_week():
    run = _ran(WEEK_SERVED)
    marks = [i for i, x in enumerate(run["columns"]["wk"]) if x]
    days = _days(FLAT_THEN_CUP)
    mondays = [i for i, b in enumerate(days) if i and dt.date(b["t"] // 10000, b["t"] // 100 % 100, b["t"] % 100).weekday() == 0]
    assert marks == mondays and len(marks) >= 15


def test_the_steer_says_how_a_week_is_found_and_what_its_date_read_gives():
    """(2026-12-22) it said never to read a week's date, which the engine serves (`tests/test_js_helper_new_options.py` holds
    the sentence to the read)."""
    said = js._helper_doc()["gated"]["bases"]["say"]
    assert "bar.session.weekday is below the bar before's" in said
    assert "never bar.tf('W', 'time')" not in said and "bar.tf('W', 'time', k) and bar.tf('M', 'time', k) are the start" in said
    assert "r.weeks is the length in weeks" in said
