"""(2026-12-11, REPORT-1200 "dishonest claim": 11 FAIL on set A, 25 on held-out B) Claims about the build's own facts.

Set A's eleven: drawings the engine did not draw (7; the run record, incl. the engine's own "N of N drawing elements"
note), a setting that does not exist (1, `settings_claims`), data that is not served (2, the registry serves the
kinds named, see #4820's note) and a RENAME never made (1). `reply_claims.build_fact_claims` adds the rename, and two
kinds the held-out set's wider spread can hold: a LIVE update said over UCT's session data, and a TradingView MATCH
said with no checked reference. Each finding has its controls.
"""
from __future__ import annotations

from api.services import reply_claims as rc
from api.services import reply_voice_truth as rvt

SET_TREE = {"op": "set_output_tree", "output": "pass", "tree": {"type": "num", "value": 1}}
MP001 = ("The green background now shades any day where at least 7 of the 8 rules pass, and that output is renamed "
         "\"7 of 8 rules pass\". The averages are unchanged.")


def test_THE_FINDING_a_rename_the_patch_never_made_is_cut():
    claims = rc.build_fact_claims(MP001, "formula", {"ops": [SET_TREE]})
    assert [c["kind"] for c in claims] == ["rename"]
    out = rc.cut_claims(MP001, claims)
    assert "renamed" not in out and out.startswith("The green background now shades any day where at least 7")


def test_CONTROL_a_rename_the_patch_makes_or_an_offer_to_rename_stays():
    ops = [SET_TREE, {"op": "rename_output", "output": "pass", "label": "7 of 8 rules pass"}]
    assert rc.build_fact_claims(MP001, "formula", {"ops": ops}) == []
    assert rc.build_fact_claims("Want the indicator renamed to Extension too?", "formula", {"ops": [SET_TREE]}) == []


DATA_READ = {"ops": [{"op": "create", "outputs": [{"key": "a", "tree": {"type": "sym", "value": "UCTA50",
                                                                          "args": [{"type": "series", "name": "close"}]}}]}]}


def test_THE_FINDING_a_live_update_said_over_session_data_is_cut():
    said = "The line shows UCT's % above the 50-day MA and updates live as the session trades. Want an alert?"
    claims = rc.build_fact_claims(said, "formula", DATA_READ)
    assert [c["kind"] for c in claims] == ["live"]


def test_CONTROL_a_price_build_may_update_live():
    price = {"ops": [{"op": "create", "outputs": [{"key": "a", "tree": {"type": "series", "name": "close"}}]}]}
    assert rc.build_fact_claims("The line updates live as the bar forms.", "formula", price) == []


def test_THE_FINDING_a_tradingview_match_with_no_reference_is_cut_and_one_with_it_stays():
    said = "This matches TradingView's Supertrend bar for bar."
    assert [c["kind"] for c in rc.build_fact_claims(said, "pine", "plot(close)", {"reference": None})] == ["tv"]
    assert rc.build_fact_claims(said, "pine", "plot(close)", {"reference": "supertrend"}) == []


def test_THE_FINDING_the_engine_s_own_note_that_it_drew_none_settles_every_family():
    record = {"drawings": {"live": {}, "ops": 0, "lost": "17 of 17 drawing elements in this script aren't supported"}}
    assert rc.run_drawn(record) == {"label": 0, "box": 0, "line_drawing": 0, "table": 0}


def test_CONTROL_a_partial_loss_settles_nothing():
    record = {"drawings": {"live": {}, "ops": 0, "lost": "11 of 17 drawing elements in this script aren't supported"}}
    assert rc.run_drawn(record) == {}


def test_at_the_door_s_last_step_the_rename_never_made_is_cut():
    result = {"ok": True, "turn": "patch", "reply": MP001, "envelope": {"ops": [SET_TREE], "reply": MP001}}
    out = rvt.truthful(result, "change it to need only 7 of 8", view={"empty": False})
    assert "renamed" not in out["reply"] and out["envelope"]["reply"] == out["reply"]


# ── (2026-12-19, dev set L018) a per-report claim over a build that reads the latest report only ──────────────────
L018_JS = "indicator({ data: ['EV-FRL-D0'], compute(bar) { const x = bar.data('EV-FRL-D0'); return { eh: x } } })"
L018_SAID = ("A yellow stepped line on the candles sits at the high of the earnings day and holds that level until the next "
             "report, then moves to the new earnings day's high, so each quarter shows its own level. Nothing is drawn "
             "before the first report on the chart. Want it to also mark the first close above the line?")


def test_THE_FINDING_each_quarter_said_over_a_latest_only_read_is_cut_and_the_fact_is_said():
    claims = rc.build_fact_claims(L018_SAID, "js", L018_JS)
    assert [c["kind"] for c in claims] == ["each-report", "each-report"]
    out = rvt.truthful({"ok": True, "turn": "js", "reply": L018_SAID, "script": {"source": L018_JS}}, "x")["reply"]
    assert "each quarter" not in out and "first report" not in out
    assert "holds that level until the next report" in out and rc.LATEST_REPORT_LINE in out
    # UCT's own line is never judged on the next turn
    assert rc.build_fact_claims(rc.LATEST_REPORT_LINE, "js", L018_JS) == []


def test_CONTROL_an_every_report_read_or_an_offer_keeps_its_words():
    every = L018_JS.replace("EV-FRL-D0", "EV-FRD-D0")
    assert rc.build_fact_claims(L018_SAID, "js", every) == []
    both = L018_JS.replace("data: ['EV-FRL-D0']", "data: ['EV-FRL-D0', 'EV-FRG-D0']")
    assert rc.build_fact_claims(L018_SAID, "js", both) == []
    assert rc.build_fact_claims("Want a level for each earlier report too?", "js", L018_JS) == []
    assert rc.build_fact_claims("It does not draw every past report.", "js", L018_JS) == []
    assert rc.build_fact_claims("The line moves at each report from here on.", "js", L018_JS) == []
    assert rc.build_fact_claims("Each quarter shows its own level.", "js", "indicator({ compute(bar) { return {} } })") == []


# ── (2026-12-19, dev ask K004) a mark said to show on every bar that the run drew on a few ────────────────────────
K004 = ("Blue up-arrows below the bar mark each long entry. After the first trade, an x shows above every bar, teal if "
        "the latest trade won and red if it lost. The equity curve sits in its own pane.")
RARE = {"outputs": {"buy": {"type": "marker", "finite": 1499, "fired": 30}, "out": {"type": "marker", "finite": 1499, "fired": 30},
                    "eq": {"type": "line", "finite": 1499}}}


def test_THE_FINDING_a_mark_said_on_every_bar_that_fired_on_thirty_is_cut():
    claims = rc.every_bar_claims(K004, RARE)
    assert [c["kind"] for c in claims] == ["every-bar"]
    out = rc.cut_claims(K004, claims)
    assert "every bar" not in out and "Blue up-arrows" in out and "equity curve" in out


def test_CONTROL_a_condition_a_mark_on_most_bars_a_state_or_no_run_is_never_judged():
    for fair in ("A cyan dot sits under the candle on every bar where the line closes above its high.",
                 "A blue triangle sits under every candle whose volume is a spike.",
                 "A dot sits on each bar that closes above the average.",
                 "The background is shaded on every bar.",                       # no mark word
                 "It does not put an arrow on every bar.",
                 "Want an x above every bar instead?"):
        assert rc.every_bar_claims(fair, RARE) == [], fair
    often = {"outputs": {"d": {"type": "marker", "finite": 1499, "fired": 1400}}}
    assert rc.every_bar_claims(K004, often) == []
    state = {"outputs": {"bg": {"type": "background", "finite": 1499, "fired": 20}}}
    assert rc.every_bar_claims(K004, state) == []
    assert rc.every_bar_claims(K004, None) == [] and rc.every_bar_claims(K004, {}) == []


# ── (2026-12-19, dev ask M003, J015, J016) a JavaScript reply that says all-time says the bars it was calculated on ──
M003_JS = ("indicator({ name: 'All-time high', outputs: { ath: { type: 'line' } }, "
           "compute(bar) { return { ath: ta.highest(bar.high, 100000) } } })")
M003 = ("A gold line tracks the all-time high, and a small dot marks each bar that sets a new record. Records are "
        "measured against all loaded history. Want an alert on a new high?")
M003_B = "The line is the highest high so far: all-time is measured over the full loaded history."
SPAN_ALL_TIME = 'It is calculated on up to the newest 5,000 bars of this chart, so "all-time" here means within those bars.'


def _js(reply, turn="js", source=M003_JS):
    key = "pine" if turn == "pine" else "source"
    return rvt.truthful({"ok": True, "turn": turn, "reply": reply, "script": {key: source}}, "x")["reply"]


def test_THE_FINDING_all_time_said_over_a_javascript_build_keeps_its_words_and_gains_the_bars():
    assert [(c["kind"], c["said"]) for c in rc.span_claims(M003, "js", M003_JS)] == [("all-span", "all-time"),
                                                                             ("all-span", "all history")]
    assert rc.span_line(rc.span_claims(M003, "js", M003_JS)) == SPAN_ALL_TIME
    assert rc.SPAN_LINE.format(n=rc.JS_MAX_BARS, said="all-time") == SPAN_ALL_TIME    # the number is the lane's own
    for reply in (M003, M003_B):
        out = _js(reply)
        assert out.count(SPAN_ALL_TIME) == 1, out
        assert "all-time" in out.replace(SPAN_ALL_TIME, "") and "loaded history" in out, out   # nothing was cut
    assert _js(_js(M003)).count(SPAN_ALL_TIME) == 1                                 # said once, however often it is read
    for said in ("The count runs over the whole history.", "It sums volume since the first bar.",
                 "It ranks today against all of the loaded bars."):
        assert [c["said"] for c in rc.span_claims(said, "js", M003_JS)] == ["all history"], said
        assert 'so "all history" here means within those bars.' in _js(said), said


def test_CONTROL_a_reply_that_says_the_bars_another_lane_or_no_span_gains_nothing():
    for knows in (M003 + " It runs on the newest 5,000 bars of the chart.",
                  M003 + " Only the newest 5000 bars are used.",
                  M003 + " It is worked out on the newest 2,000 bars."):
        assert rc.span_claims(knows, "js", M003_JS) == [], knows
        assert "It is calculated on" not in _js(knows), knows
    for lane in ("pine", "formula", None):
        assert rc.span_claims(M003, lane, M003_JS) == [], lane
    assert "It is calculated on" not in _js(M003, turn="pine", source="//@version=5\nindicator('x')\nplot(high)")
    for plain in ("A gold line tracks the highest high of the last 252 bars.",
                  "Want it measured over all loaded history instead?",
                  "It does not use the full history.",
                  "I can add an all-time high line too.",
                  "A dot sits on every bar where the close is a new high.",
                  "Each time the range resets, the count starts again."):
        assert rc.span_claims(plain, "js", M003_JS) == [], plain
        assert "It is calculated on" not in _js(plain), plain
    assert rc.span_claims(None, "js") == [] and rc.span_claims("", "js") == [] and rc.span_line(None) == ""
    assert rc.span_line([{"kind": "every-bar"}]) == ""
    # a program that reads another timeframe may measure past the chart's own bars (J015, J016): nothing is said
    reads = M003_JS.replace("compute(bar)", "timeframes: ['M'], compute(bar)")
    assert rc.span_claims(M003, "js", reads) == [] and rc.span_claims(M003, "js", None) == []
    assert "It is calculated on" not in _js(M003, source=reads)
    assert rc.span_claims("The average is taken over every bar on the chart.", "js", M003_JS) == []


def test_the_span_line_is_one_of_uct_s_own_lines():
    assert rc.DOOR_LINE.search(SPAN_ALL_TIME)
    assert rc.DOOR_LINE.search(rc.SPAN_LINE.format(n=rc.JS_MAX_BARS, said="all history"))
    assert rc.span_claims(SPAN_ALL_TIME, "js", M003_JS) == [] and rc.drawn_claims(SPAN_ALL_TIME, frozenset()) == []
