"""(2026-12-23, low-pass study class 2) AT MOST ONE PLAIN DOOR LINE PER TURN (`door_reply_lines`).

The self-check stage's own sentences are sorted by kind: a fact the member cannot use the build without (never dropped,
joined), a fact they need to trust or use it (one, by a fixed priority), a routine confirmation (never in the reply: the
chart shows the marks, and `verified.line` keeps it), an offer (one, only alone). Each is read here from the sentence
its own producer writes, so a reworded producer turns a test red rather than a line silently changing kind.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import door_finding_words as words
from api.services import door_reply_lines as drl
from api.services import door_self_verify as dsv
from api.services import reply_claims

FACTS = {"bars": 1500, "sym": "AAPL", "tf": "D", "to": "2026-12-11"}
FIRED = {**FACTS, "events": [{"key": "b", "label": "Breakout", "count": 12, "on": 12, "last": "3 Dec", "back": 4}]}
SILENT = {**FACTS, "events": [{"key": "b", "label": "Breakout", "count": 12, "on": 12, "last": "3 Dec", "back": 4},
                              {"key": "x", "label": "Exit", "count": 0, "on": 0, "last": None}]}
AWAY = {**FACTS, "events": [{"key": "b", "label": "Breakout", "count": 3, "on": 3, "last": "8 Apr 2025", "back": 400}]}
TABLE = {**FACTS, "results": [("Trades", "29"), ("Win rate", "52%")]}
BLANK = {**FIRED, "blank": ["Win rate"]}
WRITER = "Blue arrows mark each breakout over the 20-day high. The length is a setting."
ASKS = WRITER + " Want a volume filter too?"


def _kind(text):
    return [drl.kind_of(s)[:2] for s in drl._sentences(text)]


def _verdict(facts, findings=(), advice=()):
    return dsv.Verdict(ran=True, facts=dict(facts), findings=list(findings), advice=list(advice))


# ── each producer's own sentence is of the kind its fact is ──────────────────────────────────────────────────────────
def test_a_count_of_marks_that_fired_is_routine():
    line = dsv.verified_line(FIRED)
    assert "fired 12 times" in line and _kind(line) == [(drl.ROUTINE, "")]


def test_a_results_table_read_is_routine_both_ways_it_is_said():
    assert _kind(dsv.verified_line(TABLE)) == [(drl.ROUTINE, "")]                       # a daily run: the numbers
    intraday = {**TABLE, "tf": "5", "bars": 4000}
    assert _kind(dsv.verified_line(intraday)) == [(drl.ROUTINE, "")]                  # "On the chart: the table gives"


def test_a_mark_that_has_not_fired_and_one_to_scroll_back_for_are_known_facts():
    assert _kind(dsv.verified_line(SILENT)) == [(drl.KNOW, "silent")]
    assert _kind(dsv.verified_line(AWAY)) == [(drl.KNOW, "where")]


def test_a_blank_cell_and_a_mostly_blank_table_are_withheld_values():
    assert _kind(dsv.verified_line(BLANK))[-1] == (drl.KNOW, "withheld")
    from api.services import door_table_blanks as tb
    assert drl.kind_of(tb.SAID.format(blank=6, total=7)) == (drl.KNOW, "withheld")


def test_a_finding_is_a_known_fact_and_a_chart_that_cannot_draw_it_is_a_must():
    never = dsv.Finding("never-fires", "x", "`Exit` never fired")
    refused = dsv.Finding("chart-refuses", "script:output", "the chart refuses it")
    assert _kind(dsv.off_line(FACTS, [never])) == [(drl.KNOW, "finding")]
    said = dsv.off_line(FACTS, [refused])
    assert drl.kind_of(said, drl._must_said(_verdict(FACTS, [refused]))) == (drl.MUST, "")


def test_could_not_test_lines_and_the_symbol_that_has_none():
    from api.services import door_reply_facts, door_selfcheck_data
    assert drl.kind_of(dsv.SELF_CHECK_UNFINISHED_LINE) == (drl.KNOW, "untested")
    assert drl.kind_of(door_selfcheck_data.UNCHECKED_LINE) == (drl.KNOW, "untested")
    none = door_reply_facts.NONE_LINE.format(why="UCT holds no earnings reports for SPY (a fund or an index has none)")
    assert drl.kind_of(none) == (drl.MUST, "")


def test_where_the_data_starts_and_what_is_not_reproduced_are_musts():
    assert drl.kind_of("UCT's data for this starts on 3 Jan 2025, so it draws nothing before then.") == (drl.MUST, "")
    assert drl.kind_of(dsv.DROPPED_LINE.format(what="a polyline")) == (drl.MUST, "")


def test_the_other_lines_of_the_stage_each_have_their_kind():
    from api.services import door_chart_depth, door_dropped_drawings, door_run_probe, door_selfcheck_followup
    held = door_chart_depth.HELD_SAID.format(last="3 Mar 2024", label="Buy")
    assert drl.kind_of(held) == (drl.KNOW, "cut")
    cut = door_dropped_drawings.said_line({**FACTS, door_dropped_drawings.FACT: {"bars": 1500, "kept": 500,
                                                                                 "dropped": {"label": 40}}})
    assert cut and drl.kind_of(cut) == (drl.KNOW, "cut")
    met = door_run_probe.alert_met_said({"value": 30.0, "level": 20.0, "up": True})
    assert drl.kind_of(met) == (drl.KNOW, "where")
    changed = door_selfcheck_followup.changed_line({**FACTS, "events": [], "changed": [
        {"key": "x", "label": "Exit", "kind": "marker", "ok": False}]})
    if changed:                                         # (its own rules decide when it speaks; its kind is ours)
        assert drl.kind_of(changed) == (drl.KNOW, "silent")
    advice = dsv.advice_line(_verdict(FACTS, advice=[dsv.Finding("marks-crowded", "b", "`Breakout` marks 90 of 260 bars")]))
    assert drl.kind_of(advice) == (drl.OFFER, "")
    assert drl.kind_of("The alert conditions 'Up' and 'Down' are listed under Alerts, as on TradingView.") == (drl.KNOW, "where")


def test_CONTROL_the_writers_own_sentences_are_never_the_stages():
    for s in ("Blue arrows mark each breakout over the 20-day high.", "On the chart: green or red histogram = Adv - Dec.",
              "Numbers I chose, all changeable in the indicator's settings: ATR multiple 2.", "Want a volume filter too?"):
        assert drl.kind_of(s) == (drl.UNKNOWN, "")


# ── the composing rules ───────────────────────────────────────────────────────────────────────────────────────────────
def _compose(writer, lines, verdict=None, trace=None):
    said = writer
    for _, t in lines:
        if t:
            from api.services import reply_voice
            said = reply_voice.with_line(said, t, 1200)
    return drl.composed(said, writer, lines, 1200, verdict, trace)


def test_a_routine_confirmation_alone_leaves_the_writers_reply_as_written():
    trace = {}
    out = _compose(WRITER, [("check", dsv.verified_line(FIRED))], _verdict(FIRED), trace)
    assert out == WRITER and trace["door_lines_cut"] == ["routine"] and "door_line_said" not in trace


def test_the_one_known_fact_is_said_plainly_and_the_routine_part_of_its_sentence_goes():
    out = _compose(WRITER, [("check", dsv.verified_line(SILENT))], _verdict(SILENT))
    added = out[len(WRITER):].strip()
    assert added == "On the last 1500 daily bars, ending 11 Dec, Exit has not fired."
    assert "`" not in added and "fired 12 times" not in out and len(added) <= drl.MAX_CHARS


def test_the_priority_a_finding_beats_a_withheld_value_beats_a_picture_beats_a_cut_history_beats_a_count():
    finding = dsv.off_line(FACTS, [dsv.Finding("never-fires", "x", "`Exit` never fired")])
    blank = "On this chart, at its default settings, 6 of the 7 values in its table read n/a."
    picture = "Your picture shows 3 boxes starting on these bars, and this draws 2 boxes there."
    cut = "On the last 1500 daily bars, it draws more labels than the chart keeps: the newest 500 stay and 40 older ones are not drawn."
    count = dsv.verified_line(FIRED)
    ladder = [("check", finding), ("blanks", blank), ("picture", picture), ("check", cut), ("check", count)]
    for i, (_, top) in enumerate(ladder[:-1]):
        trace = {}
        out = _compose(WRITER, ladder[i:], None, trace)
        said = out[len(WRITER):].strip()
        assert said == (drl.finding_plain(top) if i == 0 else drl.plain(top)), (i, said)
        assert trace["door_lines_cut"]                                  # the rest went to the trace
    # (the written order of `RANKS` is the order tested here)
    assert drl.RANKS.index("finding") < drl.RANKS.index("withheld") < drl.RANKS.index("picture") < drl.RANKS.index("cut")


def test_two_must_say_facts_are_joined_into_one_sentence_and_nothing_else_is_said():
    start = "UCT's data for this starts on 3 Jan 2025, so it draws nothing before then."
    lost = dsv.DROPPED_LINE.format(what="a polyline")
    out = _compose(WRITER, [("check", dsv.verified_line(SILENT)), ("data", start), ("dropped", lost)])
    added = out[len(WRITER):].strip()
    assert added == ("UCT's data for this starts on 3 Jan 2025, so it draws nothing before then; "
                     "not reproduced on this chart: a polyline.")
    assert len(drl._sentences(added)) == 1 and reply_claims.DOOR_LINE.search(added)
    assert "Exit" not in out                                            # a known fact gives way to a must


def test_an_offer_is_said_alone_and_never_beside_the_writers_own_offer_or_a_known_fact():
    advice = dsv.advice_line(_verdict(FACTS, advice=[dsv.Finding("marks-crowded", "b", "`Breakout` marks 90 of 260 bars")]))
    alone = _compose(WRITER, [("check", advice)])
    # (2026-12-24) the crowded-marks offer in the member's words (`door_finding_words.marks_crowded`)
    assert alone == WRITER + (" A choice for you: Breakout marks 90 of 260 bars, often several in a row; if that looks "
                              "crowded, ask me to mark only the first bar of each run.")
    assert _compose(ASKS, [("check", advice)]) == ASKS
    with_fact = _compose(WRITER, [("check", dsv.verified_line(SILENT) + " " + advice)])
    assert "A choice for you" not in with_fact and "Exit has not fired" in with_fact


def test_the_writers_closing_offer_stays_last():
    out = _compose(ASKS, [("check", dsv.verified_line(SILENT))])
    assert out.endswith("Want a volume filter too?") and "Exit has not fired." in out


def test_a_sentence_of_unknown_kind_is_kept_as_written():
    odd = "UCT holds nothing like this anywhere."
    out = _compose(WRITER, [("check", dsv.verified_line(FIRED) + " " + odd)])
    assert out == WRITER + " " + odd


def test_a_line_the_reply_already_held_is_not_moved():
    said = WRITER + " " + dsv.verified_line(FIRED)
    assert drl.composed(said, said, [("check", dsv.verified_line(FIRED))], 1200) == said


# ── (2026-12-23, rig drive of this module) a finding is never cut, and never said as an offer ───────────────────────
def _held_level_advice():
    """The check's own advice for the member's level holding on every bar (`held_member_level`, its real sentence)."""
    meta = {"inputs": {"bigVol": {"type": "float", "default": 9000000.0, "label": "Big volume shares"}},
            "outputs": {"big": {"type": "marker", "label": "Big volume day"}}}
    source = ("indicator({ name: 'Volume days', pane: 'own', inputs: { bigVol: { type: 'float', default: 9000000 } },\n"
              "  outputs: { big: { type: 'marker', label: 'Big volume day' } },\n"
              "  compute(bar) { return { big: bar.volume > bar.input.bigVol ? 1 : null } } })")
    bars = [{"t": 20250602 + i, "o": 100, "h": 101, "l": 99, "c": 100, "v": 5e7} for i in range(120)]
    found, advice = dsv.held_member_level([dsv.Finding("fires-every-bar", "big", "x")], source, meta, {"big": [1] * 120},
                                          bars, [9e6], lambda inputs: {"columns": {"big": [None] * 120}})
    assert found == [] and [f.code for f in advice] == [dsv.LEVEL_EVERY_BAR]
    return advice


def _off_view_advice():
    bars = [{"t": 20250602 + i, "o": 100, "h": 106, "l": 94, "c": 100, "v": 1e6} for i in range(120)]
    advice = dsv.check_level_view({"pane": "price", "outputs": {"t": {"type": "hline", "price": 150, "label": "Target"}}},
                                  {}, bars)
    assert [f.code for f in advice] == ["level-off-view"]
    return advice


LEVEL = _verdict(FACTS, advice=_held_level_advice())
OFF_VIEW = _verdict(FACTS, advice=_off_view_advice())


def test_a_finding_the_check_holds_as_advice_is_a_finding_never_an_offer():
    for verdict in (LEVEL, OFF_VIEW):
        line = dsv.advice_line(verdict)
        assert line.startswith("A choice for you:")                       # (the producer's own opening, as shipped)
        assert drl.kind_of(line, (), drl._found_said(verdict)) == (drl.KNOW, "finding")
        assert drl.kind_of(line) == (drl.KNOW, "finding")                  # read off the text alone too (saved replies)
    # CONTROL: a look the member may choose to change is still an offer
    crowded = dsv.advice_line(_verdict(FACTS, advice=[dsv.Finding("marks-crowded", "b", "`Breakout` marks 90 of 260 bars, in runs")]))
    assert drl.kind_of(crowded) == (drl.OFFER, "")


def test_THE_DRIVE_the_members_level_on_every_bar_wins_over_the_writers_closing_offer_in_plain_words():
    trace = {}
    out = _compose(ASKS, [("check", dsv.advice_line(LEVEL))], LEVEL, trace)
    assert ("UCT's check: Big volume day marks nearly every bar, because this chart's volume is over the 9,000,000 you "
            "named on almost all of them; a higher level would mark fewer.") in out
    assert "A choice for you" not in out and "120 bars" not in out and "`" not in out
    assert out.endswith("Want a volume filter too?") and trace["door_line_said"] == "finding"
    added = [s for s in drl._sentences(out) if s.startswith("UCT's check")]
    assert len(added) == 1 and reply_claims.DOOR_LINE.search(added[0])
    # CONTROL: the same writer's offer still keeps a real look offer out (one offer per reply)
    crowded = dsv.advice_line(_verdict(FACTS, advice=[dsv.Finding("marks-crowded", "b", "`Breakout` marks 90 of 260 bars, in runs")]))
    assert _compose(ASKS, [("check", crowded)]) == ASKS


def test_a_level_out_of_view_is_said_without_the_checks_own_range_or_a_choice():
    out = _compose(ASKS, [("check", dsv.advice_line(OFF_VIEW))], OFF_VIEW)
    # (2026-12-24) the off-screen level in the member's words (`door_finding_words.level_off_view`)
    assert "UCT's check: Target at 150 is above the candles on screen, so it is off the chart: zoom out" in out
    assert "(94 to 106)" not in out and "A choice for you" not in out


def test_a_finding_is_never_cut_by_a_must_line_both_are_one_sentence():
    finding = dsv.off_line(FACTS, [dsv.Finding("never-fires", "x", "`Exit` never fired")])
    start = "UCT's data for this starts on 3 Jan 2025, so it draws nothing before then."
    trace = {}
    out = _compose(WRITER, [("check", dsv.verified_line(SILENT) + " " + finding), ("data", start)], None, trace)
    added = out[len(WRITER):].strip()
    assert added == ("UCT's check on the AAPL daily chart: Exit never fired; "
                     "UCT's data for this starts on 3 Jan 2025, so it draws nothing before then.")
    assert len(drl._sentences(added)) == 1 and "1500" not in added
    assert trace["door_lines_cut"] == ["know:silent"]                    # (the KNOW line below a finding still goes)


def test_two_findings_are_both_said_in_one_sentence():
    finding = dsv.off_line(FACTS, [dsv.Finding("never-fires", "x", "`Exit` never fired")])
    out = _compose(WRITER, [("check", finding + " " + dsv.advice_line(OFF_VIEW))], OFF_VIEW)
    added = out[len(WRITER):].strip()
    assert added == ("UCT's check on the AAPL daily chart: Exit never fired; Target at 150 is above the candles on screen, "
                     "so it is off the chart: zoom out, or turn off \"Scale price chart only\" in Chart Settings, which makes "
                     "the price scale fit this indicator as well as the candles.")


#: a writer's reply with a definition, what was preloaded and where the member enters their own (never this step's)
DEFINING = ("Each event's days are shaded purple. The 2022 midterms and the 2024 election are preloaded as events 1 and 2. "
            "Slots 3 to 10 stay off until you name them in the settings. Want a label on each event?")


@pytest.mark.parametrize("lines", [[("check", dsv.verified_line(FIRED))], [("check", dsv.verified_line(AWAY))],
                                   [("check", dsv.advice_line(LEVEL))], [("check", dsv.SELF_CHECK_UNFINISHED_LINE)],
                                   [("data", "UCT's data for this starts on 3 Jan 2025, so it draws nothing before then.")]])
def test_CONTROL_the_writers_sentences_are_never_moved_cut_or_reworded(lines):
    out = _compose(DEFINING, lines, LEVEL)
    writer = drl._sentences(DEFINING)
    kept = [s for s in drl._sentences(out) if s in writer]
    assert kept == writer                                                # every one, word for word, in its order


# ── every line said is plain, and still UCT's own ────────────────────────────────────────────────────────────────────
FIXTURES = [
    [("check", dsv.verified_line(SILENT))],
    [("check", dsv.verified_line(AWAY))],
    [("check", dsv.verified_line(BLANK))],
    [("check", dsv.off_line(FACTS, [dsv.Finding("never-fires", "x", "`Exit` never fired")]))],
    [("check", dsv.SELF_CHECK_UNFINISHED_LINE)],
    [("data", "UCT's data for this starts on 3 Jan 2025, so it draws nothing before then."),
     ("dropped", dsv.DROPPED_LINE.format(what="a polyline"))],
    [("check", dsv.verified_line(FIRED))],
    [("check", dsv.verified_line(TABLE))],
    [("check", dsv.advice_line(LEVEL))],
    [("check", dsv.advice_line(OFF_VIEW))],
]


@pytest.mark.parametrize("lines", FIXTURES)
def test_the_line_said_is_plain_one_and_known_as_uct_s(lines):
    out = _compose(WRITER, lines)
    added = out[len(WRITER):].strip()
    if not added:
        return
    assert len(drl._sentences(added)) == 1 and "`" not in added
    assert list(words.machine_words(added)) == [] and not words.reads_as_code(added)
    assert reply_claims.DOOR_LINE.search(added)


@pytest.mark.parametrize("lines", FIXTURES)
def test_SWITCH_OFF_every_fixture_reads_as_master_wrote_it(lines, monkeypatch):
    from api.services import reply_voice
    said = WRITER
    for _, t in lines:
        said = reply_voice.with_line(said, t, 1200)
    monkeypatch.setenv(drl.ENV, "off")
    assert drl.composed(said, WRITER, lines, 1200, None, {}) == said


def test_the_trace_tags_are_route_names():
    from api.services import definition_conversation as dconv
    assert {"door_lines_cut", "door_line_said"} <= set(dconv.JS_STEP_FLAGS)
    assert dconv.routes_of({"js": {"door_lines_cut": ["routine"], "door_line_said": "silent"}}) == \
        "js:door_lines_cut,js:door_line_said"


# ── in the turn, on both lanes, with a stand-in writer and a stand-in check ─────────────────────────────────────────
def _usage():
    return SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)


@pytest.fixture
def lanes(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_conversation as sc
    from api.services import script_js_conversation as sjs
    seen = {"answers": [], "verdict": None}

    def fake_for(mod):
        def fake(messages):
            block = SimpleNamespace(type="tool_use", name=mod.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
            return SimpleNamespace(content=[block], usage=_usage()), 10, 20
        return fake
    monkeypatch.setattr(sjs, "_call_model", fake_for(sjs))
    monkeypatch.setattr(sc, "_call_model", fake_for(sc))
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: seen["verdict"])
    monkeypatch.setattr(dsv, "verify_pine", lambda *a, **k: seen["verdict"])
    return seen


JS = """indicator({ name: 'Breakout', pane: 'price',
  inputs: { n: { type: 'int', default: 20, label: 'Length' } },
  outputs: { b: { type: 'marker', label: 'Breakout', position: 'below', color: '#2962ff' } },
  compute(bar) { return { b: bar.close > bar.open } } })"""
PINE = '//@version=5\nindicator("Breakout", overlay=true)\nplotshape(close > ta.highest(high, 20)[1], title="Breakout")\n'


def _js(lanes, verdict, trace):
    from api.services import script_js_conversation as sjs
    lanes["verdict"] = verdict
    lanes["answers"].append({"disposition": "script", "name": "Breakout", "source": JS, "reply": WRITER})
    return sjs.js_turn("mark breakouts over the 20 day high", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                       cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace=trace)


def _pine(lanes, verdict, trace):
    from api.services import script_conversation as sc
    lanes["verdict"] = verdict
    lanes["answers"].append({"disposition": "script", "name": "Breakout", "pine": PINE, "reply": WRITER})
    return sc.script_turn("mark breakouts over the 20 day high", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                          cap_usd=3.0, calls=[], revision=0, contract="uct.authoring.patch/1", trace=trace)


@pytest.mark.parametrize("turn, lane", [(_js, "js"), (_pine, "script")])
def test_IN_THE_TURN_a_clean_run_says_no_count_and_keeps_it_on_the_answer(lanes, turn, lane):
    trace = {}
    out = turn(lanes, _verdict(FIRED), trace)
    assert out["ok"] and "fired 12 times" not in out["reply"] and out["reply"] == out["envelope"]["reply"]
    assert "fired 12 times" in out["verified"]["line"]                          # the run's line still rides on the answer
    assert trace[lane]["door_lines_cut"] == ["routine"]


@pytest.mark.parametrize("turn, lane", [(_js, "js"), (_pine, "script")])
def test_IN_THE_TURN_the_one_known_fact_is_said_once(lanes, turn, lane):
    trace = {}
    out = turn(lanes, _verdict(SILENT), trace)
    assert out["reply"].count("Exit has not fired") == 1 and "fired 12 times" not in out["reply"]
    assert trace[lane]["door_line_said"] == "silent"


@pytest.mark.parametrize("turn", [_js, _pine])
def test_IN_THE_TURN_SWITCH_OFF_the_count_is_said_as_before(lanes, turn, monkeypatch):
    monkeypatch.setenv(drl.ENV, "off")
    out = turn(lanes, _verdict(FIRED), {})
    assert "`Breakout` fired 12 times" in out["reply"]


@pytest.mark.parametrize("lane", ["js", "script"])
def test_IN_THE_TURN_the_members_level_on_every_bar_is_said_beside_the_writers_offer(lanes, lane):
    from api.services import script_conversation as sc
    from api.services import script_js_conversation as sjs
    lanes["verdict"] = LEVEL
    trace = {}
    if lane == "js":
        lanes["answers"].append({"disposition": "script", "name": "Breakout", "source": JS, "reply": ASKS})
        out = sjs.js_turn("mark breakouts over the 20 day high", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                          cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace=trace)
    else:
        lanes["answers"].append({"disposition": "script", "name": "Breakout", "pine": PINE, "reply": ASKS})
        out = sc.script_turn("mark breakouts over the 20 day high", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                             cap_usd=3.0, calls=[], revision=0, contract="uct.authoring.patch/1", trace=trace)
    assert out["ok"] and "UCT's check: Big volume day marks nearly every bar" in out["reply"], out["reply"]
    assert "A choice for you" not in out["reply"] and out["reply"].rstrip().endswith("?")
    assert trace[lane]["door_line_said"] == "finding"
