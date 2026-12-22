"""(2026-12-22, rig grades on three asks: "member sees none of the build's drawings on the chart") NOTHING IN VIEW IS SAID.

`door_in_view` reads one fact off a run the check already made: is anything the build draws on the bars, and at the
prices, a member sees on open? Each positive here has its control, because the false alarm costs more than the miss:
anything in view, anything that cannot be placed, and nothing is said.

The fixtures are this file's own: 800 daily bars rising from 100 to about 260, so "old" and "far below" both exist."""
from __future__ import annotations

import datetime as dt
import math

import pytest

from api.services import definition_conversation as dconv
from api.services import door_in_view as div
from api.services import door_self_verify as dsv
from api.services import reply_claims, reply_voice
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name
from tests.test_member_words_are_plain import not_plain

REAL_VERIFY = dsv.verify_js
DAY = 86400
T0 = int(dt.datetime(2021, 1, 4, tzinfo=dt.timezone.utc).timestamp())
CHART = {"sym": "AAPL", "tf": "D"}
N = 800
ASK = "Draw a box over the range of each inside bar and keep it until a close goes through it"
sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")


def _rows(n=N):
    return [{"t": T0 + i * DAY, "o": 100 + i * 0.2, "h": 101 + i * 0.2, "l": 99 + i * 0.2, "c": 100 + i * 0.2 + (i % 5) * 0.1,
             "v": 1000 + i} for i in range(n)]


ROWS = _rows()
#: the newest `div.window('D')` bars run from about 219 to 261


def _program(body, outputs="v: { type: 'value', label: 'Close' }", pane="price"):
    return ("indicator({ name: 'Zones', pane: '" + pane + "', inputs: {}, outputs: { " + outputs + " }, "
            "compute(bar) { " + body + " } })")


#: one box written on bar 120 and left there
OLD_BOX = _program("if (bar.index === 120) bar.box('z', 100, bar.high, 120, bar.low, {}); return { v: bar.close }")
#: a ladder of levels over the newest bars, half as high again as price
ABOVE = _program("if (bar.isLast) { for (let i = 0; i < 3; i++) { const y = bar.close * (1.5 + i * 0.05); "
                 "bar.line('l' + i, bar.index - 50, y, bar.index, y, { extend: 'right' }); bar.label('t' + i, bar.index, y, 'L' + i, {}) } } "
                 "return { v: bar.close }")
#: a zone carried to the newest bar at the prices of 600 bars ago
BELOW = _program("if (bar.index >= 150) bar.box('z', 140, 131, bar.index, 128, {}); return { v: bar.close }")
#: the old box, and one more on the newest bars at their prices
OLD_AND_NEW = _program("if (bar.index === 120) bar.box('z', 100, bar.high, 120, bar.low, {}); "
                       "if (bar.isLast) bar.box('n', bar.index - 5, bar.high, bar.index, bar.low, {}); return { v: bar.close }")
#: the far-off ladder beside an average that is always drawn
ABOVE_WITH_LINE = ABOVE.replace("v: { type: 'value', label: 'Close' }", "v: { type: 'line', label: 'Average' }")
#: a rare mark: once long ago, once ten bars back
RARE_RECENT = _program("return { m: bar.index === 100 || bar.index === bar.count - 10 ? 1 : 0 }",
                       outputs="m: { type: 'marker', label: 'Rare' }")
#: a line redrawn on every bar while it stands, taken off for good on bar 760 (the retire-on-break shape)
RETIRED = _program("if (bar.index >= 600 && bar.index < 760) bar.line('t', 600, 230, bar.index, 240, {}); "
                   "if (bar.index === 760) bar.remove('t'); return { v: bar.close }")
#: a label put up once on a rare day and taken off 30 bars later: quiet now, and never broken
QUIET = _program("if (bar.index === 300) bar.label('q', bar.index, bar.high, 'Rare', {}); "
                 "if (bar.index === 330) bar.remove('q'); return { v: bar.close }")
#: a condition that can never hold: this one draws nothing on any bar
NEVER = _program("if (bar.close < 0) bar.line('t', bar.index - 5, bar.close, bar.index, bar.close, {}); return { v: bar.close }")
DRAWS = _program("if (bar.isLast) bar.line('t', bar.index - 5, bar.close, bar.index, bar.close, {}); return { v: bar.close }")
#: off the prices on a short history, on them once the chart's longer history is read
DEPENDS = _program("if (bar.isLast) { const y = bar.count > 400 ? bar.close : bar.close * 2; "
                   "bar.box('b', bar.index - 20, y + 1, bar.index, y - 1, {}) } return { v: bar.close }")
#: a ladder of four levels: two at the prices on screen, two half as high again
LADDER = _program("if (bar.isLast) { [1.0, 1.02, 1.5, 1.6].forEach((k, i) => { const y = Math.round(bar.close * k); "
                  "bar.line('l' + i, bar.index - 50, y, bar.index, y, {}) }) } return { v: bar.close }")
#: eight zones at the prices on screen and one stray far below
STRAY = _program("if (bar.isLast) { for (let i = 0; i < 8; i++) bar.box('b' + i, bar.index - 9 * i - 9, bar.high, bar.index - 9 * i, bar.low, {}); "
                 "bar.box('old', bar.index - 20, 131, bar.index, 128, {}) } return { v: bar.close }")
TABLE = _program("if (bar.isLast) bar.table('t', 'top_right', [['Close', String(bar.close)]], {}); return { v: bar.close }")
OWN_PANE = _program("if (bar.isLast) bar.line('l', bar.index - 20, 5000, bar.index, 5000, {}); return { v: bar.close }", pane="own")


@pytest.fixture
def bars(monkeypatch):
    monkeypatch.delenv(div.ENV, raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: ROWS[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: ROWS[-cap:])
    return ROWS


def _checked(source, rows=ROWS):
    """The door's own check of ``source`` on ``rows`` (given: no second read of a longer history)."""
    return REAL_VERIFY(source, "draw it", CHART, bars=list(rows))


def _view(source, rows=ROWS):
    return _checked(source, rows).facts.get(div.FACT)


def _day(i, rows=ROWS):
    return dsv._said_on(dsv.session_date(rows, i), rows)


# ------------------------------------------------------------------------------------------------ what is said
@sandbox
def test_everything_older_than_the_chart_first_shows_is_said_with_its_date(bars):
    view = _view(OLD_BOX)
    assert view["why"] == "old" and view["word"] == "box" and view["on"] == _day(120) and view["bars"] == N
    said = div.sentence(view)
    assert said == (f"On the last 800 daily bars, ending {_day(N - 1)}, nothing this draws is in the newest 200 bars: "
                    f"its newest box is on {_day(120)}, so scroll back on the chart to see it.")


@sandbox
def test_levels_above_the_prices_on_screen_are_said_with_their_range(bars):
    view = _view(ABOVE)
    assert view["why"] == "off" and view["side"] == "above" and view["kinds"] == ["line", "label"]
    close = ROWS[-1]["c"]
    assert math.isclose(view["lo"], close * 1.5) and math.isclose(view["hi"], close * 1.6)
    said = div.sentence(view)
    assert f"its lines and labels run from {div.price(close * 1.5)} to {div.price(close * 1.6)}, above the newest 200 bars' prices" in said
    assert said.endswith("so zoom out on the price axis to see them.")


@sandbox
def test_a_zone_below_the_prices_on_screen_is_said_with_its_range(bars):
    view = _view(BELOW)
    assert view["why"] == "off" and view["side"] == "below" and (view["lo"], view["hi"]) == (128.0, 131.0)
    assert "its boxes run from 128 to 131, below the newest 200 bars' prices (" in div.sentence(view)


@sandbox
def test_a_line_taken_off_before_the_last_bar_is_not_a_build_that_draws_nothing(bars):
    """The retire-on-break shape: drawn on 160 bars of the run, none left after the last one. The check counts the
    drawings alive at the END, and called this "its lines draw nothing on any of these bars"."""
    verdict = _checked(RETIRED)
    assert verdict.ran and [f.code for f in verdict.findings] == []
    view = verdict.facts[div.FACT]
    assert view["why"] == "ended" and view["kinds"] == ["line"] and view["on"] == _day(760)
    assert div.sentence(view) == (f"On the last 800 daily bars, ending {_day(N - 1)}, this has no line on the chart now: "
                                  f"the last one ended on {_day(760)}.")


@sandbox
def test_a_rare_drawing_that_came_and_went_is_quiet_not_broken(bars):
    verdict = _checked(QUIET)
    assert verdict.findings == [] and verdict.facts[div.FACT]["why"] == "ended"
    assert verdict.facts[div.FACT]["kinds"] == ["label"] and verdict.facts[div.FACT]["on"] == _day(330)


@sandbox
def test_a_build_that_never_draws_on_the_whole_run_is_still_the_checks_finding(bars):
    verdict = _checked(NEVER)
    assert [f.code for f in verdict.findings] == ["drawings-none"] and div.FACT not in verdict.facts


# ------------------------------------------------------------------------- some of it off screen, the rest in view
@sandbox
def test_levels_out_of_reach_beside_ones_in_view_are_named_and_nothing_is_never_claimed(bars):
    close = ROWS[-1]["c"]
    view = _view(LADDER)
    assert view["why"] == "some" and view["side"] == "above" and view["levels"] == [round(close * 1.5), round(close * 1.6)]
    said = div.sentence(view)
    assert said.startswith(f"On the last 800 daily bars, ending {_day(N - 1)}, its lines at {round(close * 1.5)} and "
                           f"{round(close * 1.6)} are above the prices on screen (the newest 200 bars run ")
    assert "nothing" not in said and not_plain(said) == [] and reply_claims.DOOR_LINE.search(said)
    assert [x.strip() for x in reply_voice.sentences(said)] == [said]


@sandbox
def test_a_ladder_wholly_out_of_reach_beside_a_drawn_average_is_named_too(bars):
    view = _view(ABOVE_WITH_LINE)
    assert view["why"] == "some" and len(view["levels"]) == 3 and "nothing" not in div.sentence(view)


@sandbox
def test_CONTROL_one_stray_drawing_off_the_prices_among_many_in_view_says_nothing(bars):
    assert _view(STRAY) is None


# --------------------------------------------------------------------------------------- CONTROLS: nothing is said
@sandbox
@pytest.mark.parametrize("source, why", [
    (OLD_AND_NEW, "one box on the newest bars at their prices"),
    (RARE_RECENT, "a rare mark with one ten bars back"),
    (DRAWS, "a line on the newest bars at their prices"),
    (TABLE, "a table is on screen whatever the bars"),
    (OWN_PANE, "a drawing in the indicator's own pane, whose scale is not known"),
    (NEVER, "nothing was ever drawn: the check's own finding says that"),
])
def test_CONTROL_anything_in_view_or_not_placed_for_certain_says_nothing(bars, source, why):
    assert _view(source) is None, why


@sandbox
def test_CONTROL_a_level_just_past_the_lowest_low_is_not_called_off_screen(bars):
    low = min(b["l"] for b in ROWS[-200:])
    near = _program(f"if (bar.isLast) bar.line('l', bar.index - 20, {low - 3}, bar.index, {low - 3}, {{}}); return {{ v: bar.close }}")
    far = near.replace(str(low - 3), str(low - 90))
    assert _view(near) is None and _view(far)["why"] == "off"


@sandbox
def test_CONTROL_a_sloped_line_carried_right_is_judged_where_it_reaches_the_newest_bars(bars):
    """From 60 on bar 100 up to 130 on bar 400, carried on: by the newest bars it is at their prices."""
    rising = _program("if (bar.isLast) bar.line('l', 100, 60, 400, 130, { extend: 'right' }); return { v: bar.close }")
    assert _view(rising) is None
    stopped = rising.replace(", { extend: 'right' }", ", {}")
    assert _view(stopped)["why"] == "old"


@sandbox
def test_CONTROL_a_run_no_longer_than_the_window_has_nothing_further_back(bars):
    assert _view(ABOVE, ROWS[-150:]) is None


def test_CONTROL_too_many_drawings_to_place_or_an_unknown_kind_says_nothing(monkeypatch):
    monkeypatch.delenv(div.ENV, raising=False)
    div.watch()
    box = {"kind": "box", "props": {"left": 1, "top": 5.0, "right": 2, "bottom": 4.0}}
    assert div.placed([box] * (div.PLACED_MAX + 1)) is None
    meta = {"pane": "price", "outputs": {}}
    known = {"count": 1, "placed": div.placed([box])}
    assert div.fact("D", ROWS, meta, {}, known)["why"] == "old"
    assert div.fact("D", ROWS, meta, {}, {"count": 1, "placed": [{"k": "hologram"}]}) is None
    assert div.fact("D", ROWS, meta, {}, {"count": 1}) is None                       # a run that kept no positions
    assert div.fact("D", ROWS, {"pane": "price", "outputs": {"x": {"type": "candles"}}}, {}, known) is None


# -------------------------------------------------------------------------------------- the run it is said of
@sandbox
def test_the_fact_is_read_again_on_the_longer_history_before_it_is_said(bars):
    """On the check's 260 bars this box is off the prices; on the chart's longer history it is on them."""
    assert _view(DEPENDS, ROWS[-260:])["why"] == "off"
    verdict = REAL_VERIFY(DEPENDS, "draw it", CHART)          # as a turn asks: 260 bars, then the longer history
    assert verdict.ran and verdict.facts["bars"] == N and div.FACT not in verdict.facts


@sandbox
def test_a_fact_the_longer_history_agrees_with_names_that_run(bars):
    verdict = REAL_VERIFY(BELOW, "draw it", CHART)
    assert verdict.facts[div.FACT]["bars"] == N and div.sentence(verdict.facts[div.FACT]).startswith("On the last 800 daily bars,")


# ------------------------------------------------------------------------------------------------- the words
@sandbox
@pytest.mark.parametrize("source", [OLD_BOX, ABOVE, BELOW, RETIRED])
def test_each_sentence_is_plain_is_one_sentence_and_is_known_as_UCTs_own(bars, source):
    said = div.sentence(_view(source))
    assert not_plain(said) == [] and dsv.member_safe(said)
    assert [s.strip() for s in reply_voice.sentences(said)] == [said]
    assert reply_claims.DOOR_LINE.search(said)


# ------------------------------------------------------------------------------- the chart's own rule for its scale
def test_the_candles_share_is_the_charts_own_number():
    """`drawingAnchor.js` decides what joins the price scale; the door restates one number of it, read here."""
    import re
    from pathlib import Path
    js = (Path(__file__).resolve().parents[1] / "app/src/components/chart/engine/drawingAnchor.js").read_text(encoding="utf-8")
    assert float(re.search(r"export const CANDLES_KEEP = ([0-9.]+)", js).group(1)) == div.CANDLES_KEEP
    assert div.SCALE_INNER >= 1.0                       # never less room than a chart can give


def test_the_nearest_levels_join_the_scale_and_one_too_far_is_left_out_whole():
    """Candles from 100 to 200: the scale may hold 200 points in all (the chart's own example)."""
    view = [{"l": 100.0, "h": 200.0}]
    pad = lambda lo, hi: div.VIEW_PAD * (hi - lo)       # noqa: E731
    assert div.price_band(view) == (100.0, 200.0, 100.0 - pad(100, 200), 200.0 + pad(100, 200))
    assert div.price_band(view, [(280.0, 280.0)])[3] == 280.0 + pad(100, 280)
    # a ladder: 230, 260 and 290 fit, 310 would leave the candles less than half
    assert div.price_band(view, [(310.0, 310.0), (260.0, 260.0), (290.0, 290.0), (230.0, 230.0)])[3] == 290.0 + pad(100, 290)
    # a box that starts near and ends too far is not cut: it does not count
    assert div.price_band(view, [(210.0, 400.0)])[2:] == (100.0 - pad(100, 200), 200.0 + pad(100, 200))
    assert div.price_band([{"l": 5.0, "h": 5.0}]) is None


def test_a_price_reads_as_a_member_writes_it():
    assert [div.price(v) for v in (1234.56, 399.30, 442.111, 128.0, 0.04213)] == ["1,235", "399.3", "442.11", "128", "0.04213"]


# -------------------------------------------------------------------------------------------- the kill switch
@sandbox
@pytest.mark.parametrize("off", ["off", "0", "false", "no", "OFF"])
def test_KILL_SWITCH_off_is_the_door_as_it_was(bars, monkeypatch, off):
    monkeypatch.setenv(div.ENV, off)
    for source in (ABOVE, BELOW, OLD_BOX):
        assert div.FACT not in _checked(source).facts
    retired = _checked(RETIRED)
    assert [f.code for f in retired.findings] == ["drawings-none"] and div.FACT not in retired.facts
    assert div.lead("It draws lines.", retired) == "It draws lines."


@sandbox
def test_only_the_doors_check_keeps_the_record_an_alert_or_scan_run_is_as_it_was(monkeypatch):
    import contextvars
    monkeypatch.delenv(div.ENV, raising=False)
    plain = contextvars.Context().run(lambda: ssl.run(RETIRED, ROWS))
    assert plain["drawings"]["placed"] is None and plain["drawings"]["drew"] is None

    def watched():
        div.watch()
        return ssl.run(RETIRED, ROWS)
    kept = contextvars.Context().run(watched)
    assert kept["drawings"]["drew"] == {"wrote": {"line": 759}, "off": {"line": 760}} and kept["drawings"]["placed"] == []
    assert {k: v for k, v in kept.items() if k != "drawings"} == {k: v for k, v in plain.items() if k != "drawings"}


# ---------------------------------------------------------------------------------------------------- the turn
def _turn(model, monkeypatch, answers, trace=None):
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(dsv, "verify_js", REAL_VERIFY)
    model["answers"] += [{"disposition": "script", "name": "Zones", "source": source,
                          "reply": "It draws each zone and keeps it until a close goes through it."} for source in answers]
    return sjs.js_turn(ASK, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace if trace is not None else {})


@sandbox
@pytest.mark.parametrize("source, why", [(BELOW, "off"), (ABOVE, "off"), (RETIRED, "ended")])
def test_THE_TURN_the_reply_opens_with_the_fact_and_no_further_model_call_is_made(model, bars, monkeypatch, source, why):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [source], trace=trace)
    assert out["ok"] and out["script"]["source"] == source
    assert len(model["messages"]) == 1                       # the one authoring call: no repair, no call for the sentence
    assert "verify_repaired" not in trace["js"] and trace["js"]["nothing_in_view"] == why
    said = div.sentence(out["verified"][div.FACT])
    assert out["reply"].startswith(said) and out["reply"].count(said) == 1
    assert "It draws each zone" in out["reply"] and out["envelope"]["reply"] == out["reply"]


@sandbox
def test_THE_TURN_some_levels_off_screen_is_one_line_after_the_description_never_the_opening(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [LADDER], trace=trace)
    said = div.sentence(out["verified"][div.FACT])
    assert len(model["messages"]) == 1 and trace["js"]["some_off_view"] and "nothing_in_view" not in trace["js"]
    assert out["reply"].startswith("It draws each zone") and out["reply"].count(said) == 1


@sandbox
def test_THE_TURN_CONTROL_a_build_in_view_gets_no_sentence_and_no_call(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [OLD_AND_NEW], trace=trace)
    assert out["ok"] and len(model["messages"]) == 1 and "nothing_in_view" not in trace["js"]
    assert out["reply"].startswith("It draws each zone") and div.FACT not in out["verified"]


@sandbox
def test_THE_TURN_a_build_that_never_draws_takes_the_turns_repair_when_a_call_fits(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [NEVER, DRAWS], trace=trace)
    assert out["ok"] and out["script"]["source"] == DRAWS and len(model["messages"]) == 2
    assert trace["js"]["verify_repaired"] == ["drawings-none"]
    assert "draw nothing" not in out["reply"] and "nothing_in_view" not in trace["js"]


@sandbox
def test_THE_TURN_with_no_call_left_a_build_that_never_draws_opens_with_that(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    trace = {}
    out = _turn(model, monkeypatch, [NEVER], trace=trace)
    assert out["ok"] and out["script"]["source"] == NEVER and len(model["messages"]) == 1
    fact = ("UCT's check on 800 AAPL daily bars: its lines draw nothing on any of these bars, so any such drawing "
            "described here is not shown on the chart.")
    assert out["reply"].startswith(fact) and out["reply"].count(fact) == 1 and trace["js"]["nothing_in_view"] == "never"
    assert "It draws each zone" in out["reply"]


@sandbox
def test_THE_TURN_a_retired_line_is_never_sent_to_a_repair_even_with_calls_to_spare(model, bars, monkeypatch):  # noqa: F811
    """Before: `drawings-none` on this build took the turn's repair (and 27 s), and the repair had nothing to fix."""
    out = _turn(model, monkeypatch, [RETIRED, DRAWS])
    assert out["script"]["source"] == RETIRED and len(model["messages"]) == 1 and model["answers"]


@sandbox
def test_THE_TURN_KILL_SWITCH_off_is_the_turn_as_it_was(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setenv(div.ENV, "off")
    trace = {}
    out = _turn(model, monkeypatch, [BELOW], trace=trace)
    assert out["reply"].startswith("It draws each zone") and "nothing_in_view" not in trace["js"]
    assert div.FACT not in out["verified"] and "prices on screen" not in out["reply"]


def test_an_older_signal_the_checks_own_line_already_sends_the_member_back_for_is_not_said_twice():
    view = {"why": "old", "bars": 800, "tf": "D", "to": "2023-03-14", "window": 200, "word": "mark", "on": "14 Apr 2021"}
    verdict = dsv.Verdict(ran=True, facts={div.FACT: view})
    told = "It marks rare days. On the last 800 daily bars, ending 14 Mar, `Rare` fired once, on 14 Apr 2021; scroll back on the chart to see it."
    assert div.lead(told, verdict) == told
    assert div.lead("It marks rare days.", verdict).startswith("On the last 800 daily bars, ending 14 Mar, nothing this draws is in")
    assert div.lead("It marks rare days.", dsv.Verdict(ran=False, facts={div.FACT: view})) == "It marks rare days."
