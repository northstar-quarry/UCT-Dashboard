"""⭐⭐ (2026-12-12, plan-beat-deepvue C + J3-J5, and D) THE JAVASCRIPT DOOR REPAIRS INSTEAD OF REFUSING, AND AN EDIT KEEPS ITS
PARTS.

C: a finished program a check finds a build mistake in gets ONE repair (with the exact finding), even with little of the
turn left; a certain mistake is fixed by the door with no call; a wording hint never loses the program; a program still
refused says precisely why; the reply's settings come from the program's own declaration.
D: an edit that drops an earlier output, pane, drawing or alert the ask does not remove gets one repair, and a part still
lost is said.

Every case here was run against the code with its rule broken (see the PR) and fails there."""
from __future__ import annotations

import time

import pytest

from api.services import definition_conversation as dc
from api.services import door_repair_log
from api.services import door_self_verify as dsv
from api.services import js_declaration as jd
from api.services import js_edit_parts as parts
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl
from tests.test_door_append_only import door, js_writes  # noqa: F401 -- fixture by name
from tests.test_door_sweep_final2_classes_dec3 import CHART
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

needs_engine = pytest.mark.skipif(not ssl.available(), reason="the quickjs binding is not installed")

GOOD = ("indicator({ name: 'Close line', pane: 'price', inputs: { len: { type: 'int', default: 14, label: 'Length' } }, "
        "outputs: { a: { type: 'line', label: 'Average' } }, "
        "compute(bar) { return { a: bar.ta.sma(bar.close, bar.input.len) } } })")
BROKEN = "var x = 1"                                     # never calls indicator({...})


def _turn(monkeypatch, message="plot zones", left=None, longest=0.0, prior=None, verify=None):
    from api.services import definition_concierge
    from api.services.catalyst import cost_guard
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(definition_concierge, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(definition_concierge, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dsv, "verify_js", verify or (lambda source, message, chart, bars=None: dsv.Verdict()))
    trace = {}
    tokens = (dc._TURN_DEADLINE.set(time.monotonic() + left) if left is not None else None,
              dc._TURN_LAST_CALL_S.set(longest))
    try:
        r = sjs.js_turn(message, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                        contract_id="uct.authoring.patch/1", trace=trace, prior=prior)
    finally:
        dc._TURN_LAST_CALL_S.reset(tokens[1])
        if tokens[0] is not None:
            dc._TURN_DEADLINE.reset(tokens[0])
    return r, trace["js"]


def _repair_notes(client):
    out = []
    for call in client.calls[1:]:
        last = call["messages"][-1]
        for block in last.get("content") or []:
            if isinstance(block, dict) and block.get("is_error"):
                out.append(block["content"])
    return out


# ── C: a refused program gets its one repair, even with little of the turn left ─────────────────────────────────────

def test_a_refused_program_is_repaired_with_the_turn_left_in_set_a(door, monkeypatch):
    """picture-013 / state_machine-023: the first call took ~39 s and left ~25 s; the door refused unrepaired."""
    client = door(js_writes(BROKEN), js_writes(GOOD))
    deadline, last = dc._TURN_DEADLINE.set(time.monotonic() + 25), dc._TURN_LAST_CALL_S.set(39.0)
    try:
        assert not dc.refused_repair_fits()                         # the old rule said no with this much left
    finally:
        dc._TURN_LAST_CALL_S.reset(last)
        dc._TURN_DEADLINE.reset(deadline)
    r, js = _turn(monkeypatch, left=25.0, longest=39.0)
    assert r["ok"] is True and len(client.calls) == 2 and js.get("short_repair") is True, r.get("reason")
    assert "never calls indicator" in _repair_notes(client)[0]          # the exact finding went back


def test_CONTROL_no_repair_without_real_room_and_the_refusal_says_why(door, monkeypatch):
    client = door(js_writes(BROKEN), js_writes(GOOD))
    r, js = _turn(monkeypatch, left=12.0, longest=39.0)
    assert r["ok"] is False and len(client.calls) == 1 and js["no_room_for_repair"] is True
    assert r["reason"].startswith("I wrote a script for this, but it never declares the indicator")
    assert "no time left in this turn to repair it" in r["reason"]
    assert dc.script_refused(r)["reason"] == r["reason"]              # the door keeps the lane's own sentence


def test_a_program_still_broken_after_its_repair_is_refused_precisely(door, monkeypatch):
    client = door(js_writes(BROKEN), js_writes(BROKEN))
    r, _ = _turn(monkeypatch)
    assert r["ok"] is False and r["gate"] == sjs.SHAPE_GATE and len(client.calls) == 2
    assert "never declares the indicator" in r["reason"] and "my one repair did not fix it" in r["reason"]
    assert "the assistant did not return" not in r["reason"]


def test_every_javascript_check_has_a_precise_member_sentence():
    from tests.test_door_refused_answer_log import refusal_sentences
    js_funcs = {"shape_problem", "reads_problem", "_past_value_problem", "_breakout_problem", "timeframe_problem",
                "program_check", "output_problem", "cut_problem", "fund_financial_problem"}
    said = {s for s, fn in refusal_sentences().items() if fn in js_funcs}
    said.add(jd.undeclared_input_problem(GOOD.replace("bar.input.len", "bar.input.length"), jd.from_text(GOOD)))
    for s in said:
        reason = jd.refusal_reason(s, True)
        assert "it failed my check of the program" not in reason, (door_repair_log.problem_code(s), s)
    look = jd.refusal_reason("the program reads past the current bar: bar.past(close, -1) reads a bar AHEAD", True)
    assert "look-ahead" in look and "can't stand behind" in look            # a safety refusal stays a refusal


# ── C: a wording hint never loses a finished program ─────────────────────────────────────────────────────────────────

def test_a_wording_hint_whose_repair_breaks_ships_the_first_program_said_right(door, monkeypatch):
    """volume-005: the proprietary-name repair came back broken and the member got nothing."""
    client = door(js_writes(GOOD, reply="The Jurik moving average, smoothed."), js_writes(BROKEN))
    r, js = _turn(monkeypatch, message="plot the Jurik moving average")
    assert r["ok"] is True and len(client.calls) == 2, r.get("reason")
    assert r["script"]["source"].startswith("indicator({ name: 'Close line'") and js["hint_fallback"] == ["proprietary"]
    assert "approximation of" in r["reply"]


def test_CONTROL_a_wording_hint_with_no_room_ships_with_the_doors_sentence(door, monkeypatch):
    client = door(js_writes(GOOD, reply="The Jurik moving average, smoothed."), js_writes(GOOD))
    monkeypatch.setattr(dc, "another_call_fits", lambda: False)
    r, _ = _turn(monkeypatch, message="plot the Jurik moving average")
    assert r["ok"] is True and len(client.calls) == 1 and "approximation of" in r["reply"]


# ── C / J3: build mistakes the declaration shows ────────────────────────────────────────────────────────────────────

def test_a_setting_read_and_never_declared_is_repaired_with_the_exact_key(door, monkeypatch):
    unread = GOOD.replace("bar.input.len", "bar.input.length")
    client = door(js_writes(unread), js_writes(GOOD))
    r, _ = _turn(monkeypatch)
    assert r["ok"] is True and len(client.calls) == 2
    assert "`input.length`" in _repair_notes(client)[0] and "declared settings: len" in _repair_notes(client)[0]


def test_CONTROL_a_declared_setting_read_is_no_problem():
    assert jd.undeclared_input_problem(GOOD, jd.from_text(GOOD)) is None
    assert jd.input_reads("// bar.input.ghost\n" + GOOD) == ["len"]                 # a comment is never read


@needs_engine
def test_a_program_with_no_output_is_fixed_by_the_door_with_no_call(door, monkeypatch):
    table_only = ("indicator({ name: 'ADR table', pane: 'price', compute(bar) { "
                  "if (bar.isLast) bar.table('t', 'top_right', [['ADR', '2.1%']]); return {} } })")
    client = door(js_writes(table_only), js_writes(GOOD))
    r, js = _turn(monkeypatch)
    assert r["ok"] is True and len(client.calls) == 1 and js["mechanical_fix"] == "throws"
    assert jd.VALUE_OUTPUT in r["script"]["source"] and sjs.program_check(r["script"]["source"])[0] is None


def test_the_mechanical_fix_touches_only_a_program_with_no_output():
    assert jd.mechanical_fix(GOOD, sjs.NO_OUTPUT_PROBLEM) is None          # outputs written with parts: never touched
    fixed = jd.mechanical_fix("indicator({ name: 'T', outputs: {}, compute(bar) { return {} } })", sjs.NO_OUTPUT_PROBLEM)
    assert fixed == "indicator({ name: 'T', " + jd.VALUE_OUTPUT + ", compute(bar) { return {} } })"
    assert jd.mechanical_fix("indicator({ compute(bar) { return {} } })", "the program stops with an error") is None


# ── J4: a program that throws on the member's bars has a refused program's budget ──────────────────────────────────

@pytest.mark.parametrize("code, calls", [("runtime-error", 2), ("plots-flat", 1)])
def test_a_program_that_throws_on_the_members_bars_is_repaired_past_the_hint_budget(door, monkeypatch, code, calls):
    other = GOOD.replace("Average", "Mean")
    client = door(js_writes(GOOD), js_writes(other))
    monkeypatch.setattr(dc, "soft_repair_fits", lambda last: False)         # no room for a hint
    monkeypatch.setattr(dc, "refused_repair_fits", lambda: True)

    def verify(source, message, chart, bars=None):
        if source == GOOD:
            return dsv.Verdict(ran=True, findings=[dsv.Finding(code, "", "it stops with an error on these bars")])
        return dsv.Verdict(ran=True)
    r, _ = _turn(monkeypatch, verify=verify)
    assert r["ok"] is True and len(client.calls) == calls


# ── C: the reply's settings come from the declaration ───────────────────────────────────────────────────────────────

def test_a_reply_naming_a_setting_the_program_lacks_is_corrected_from_its_declaration():
    decl = jd.from_text(GOOD)
    reply = "A 14 SMA of the close. The 14 and 9 lengths are adjustable in the settings. It does not repaint."
    said, cut = jd.with_true_settings(reply, GOOD)
    assert cut and "9 lengths" not in said and said.endswith("In the settings: Length 14.")
    assert "It does not repaint." in said and "A 14 SMA of the close." in said
    true = "A 14 SMA of the close; the 14 length is in the settings."
    assert jd.with_true_settings(true, GOOD) == (true, [])                 # a true claim stays as written
    assert jd.settings_claims("The 'Signal length' can be changed in the settings.", decl)
    assert jd.settings_claims("The 30 level is fixed, not a setting.", decl) == []   # a denial claims nothing
    for said in ("Set the length to 20 in the settings.", "Uses 1-hour swings and the settings above.",
                 "The 14 EMA fades to 20% opacity on the 100 EMA, which you can change in the settings."):
        assert jd.settings_claims(said, decl) == [], said                    # set A replies that were true


def test_a_program_with_no_settings_never_claims_one():
    bare = "indicator({ name: 'C', outputs: { a: { type: 'line' } }, compute(bar) { return { a: bar.close } } })"
    said, cut = jd.with_true_settings("The close. You can change its colour in the settings.", bare)
    assert cut and said == "The close. This version has no settings to change."


# ── D: an edit keeps its parts ──────────────────────────────────────────────────────────────────────────────────────

MACD = ("indicator({ name: 'MACD', pane: 'own', outputs: { macd: { type: 'line', label: 'MACD' }, "
        "sig: { type: 'line', label: 'Signal' }, hist: { type: 'histogram', label: 'Histogram' } }, compute(bar) { "
        "const m = bar.ta.ema(bar.close, 12) - bar.ta.ema(bar.close, 26); bar.set('m', m); const s = bar.ta.ema('m', 9); "
        "if (bar.isLast) bar.table('t', 'top_right', [['MACD', m.toFixed(2)]]); "
        "if (m > s && bar.past('m', 1) <= s) bar.alert('MACD crossed up'); "
        "return { macd: m, sig: s, hist: m - s } } })")
NO_HIST = MACD.replace(", hist: { type: 'histogram', label: 'Histogram' }", "").replace(", hist: m - s", "")


def test_an_edit_that_drops_a_part_the_ask_keeps_is_found():
    lost = parts.lost_parts(MACD, NO_HIST, "make the signal line orange")
    assert [x["name"] for x in lost] == ["hist"]
    no_table = MACD.replace("if (bar.isLast) bar.table('t', 'top_right', [['MACD', m.toFixed(2)]]); ", "")
    assert [x["kind"] for x in parts.lost_parts(MACD, no_table, "thicker lines")] == ["drawing"]
    no_alert = MACD.replace("bar.alert('MACD crossed up')", "null")
    assert [x["kind"] for x in parts.lost_parts(MACD, no_alert, "thicker lines")] == ["alert"]
    on_price = MACD.replace("pane: 'own'", "pane: 'price'")
    assert [x["kind"] for x in parts.lost_parts(MACD, on_price, "add a 50 SMA")] == ["pane"]


@pytest.mark.parametrize("ask", ["remove the histogram", "drop the Histogram please", "start over with a new indicator",
                                 "only show the MACD line and the signal"])
def test_CONTROL_a_part_the_ask_removes_is_no_loss(ask):
    assert parts.lost_parts(MACD, NO_HIST, ask) == []


def test_CONTROL_a_renamed_key_with_the_same_label_and_a_moved_pane_asked_for_are_kept():
    renamed = MACD.replace("hist: { type", "histo: { type").replace("hist: m - s", "histo: m - s")
    assert parts.lost_parts(MACD, renamed, "make it faster") == []
    signal = MACD.replace("sig: { type", "signal: { type").replace("sig: s }", "signal: s }")    # "Signal": no distinctive word
    assert parts.lost_parts(MACD, signal, "make it faster") == []


def test_a_renamed_output_whose_label_changed_keeps_its_place_set_a_multi_part_023():
    """"drop A/D": the CMF drawn scaled to the A/D line came back as `cmf` "CMF", the A/D parts and their settings went."""
    before = ("indicator({ name: 'CMF + A/D', outputs: { adl: { type: 'line', label: 'A/D line' }, adlMa: { type: 'line', "
              "label: 'A/D average' }, cmfFit: { type: 'line', label: 'CMF (scaled)' } }, inputs: { maLen: { type: 'int', "
              "default: 20, label: 'A/D average length' } }, compute(bar) { return { adl: 1, adlMa: 1, cmfFit: 1 } } })")
    after = ("indicator({ name: 'CMF', outputs: { cmf: { type: 'line', label: 'CMF' } }, "
             "compute(bar) { return { cmf: 1 } } })")
    assert parts.lost_parts(before, after, "drop A/D") == []
    assert parts.ask_removed_parts(before, after, "drop A/D") is True
    assert [x["name"] for x in parts.lost_parts(before, after, "make it thicker")] == ["adl", "adlMa"]
    assert parts.ask_removed_parts(before, after, "make it thicker") is False
    assert parts.lost_parts(MACD, MACD.replace("pane: 'own'", "pane: 'price'"), "move it onto the price chart") == []


def test_an_edit_that_drops_a_part_gets_one_repair_and_ships_the_kept_version(door, monkeypatch):
    orange = MACD.replace("label: 'Signal' }", "label: 'Signal', color: '#ff9800' }")
    client = door(js_writes(NO_HIST, reply="The signal line is orange now."), js_writes(orange, reply="Signal is orange."))
    r, js = _turn(monkeypatch, message="make the signal line orange", prior={"source": MACD, "name": "MACD"})
    assert r["ok"] is True and len(client.calls) == 2 and js["parts_lost"] == ["output:hist"]
    assert "`hist`" in _repair_notes(client)[0] and "hist:" in r["script"]["source"]   # (the settings pass ran on it)


def test_a_repair_that_loses_more_ships_the_edit_and_says_what_it_lost(door, monkeypatch):
    worse = NO_HIST.replace(", sig: { type: 'line', label: 'Signal' }", "").replace(", sig: s", "")
    client = door(js_writes(NO_HIST, reply="The signal line is orange now."), js_writes(worse, reply="Orange."))
    r, js = _turn(monkeypatch, message="make the signal line orange", prior={"source": MACD, "name": "MACD"})
    assert r["ok"] is True and len(client.calls) == 2 and js.get("parts_fallback") is True
    shipped = r["script"]["source"]
    assert "sig:" in shipped and "hist:" not in shipped and "no longer draws Histogram" in r["reply"]


def test_the_turns_reply_never_names_a_setting_the_shipped_program_lacks(door, monkeypatch):
    client = door(js_writes(GOOD, reply="A 14-bar average of the close. The 14 and 50 lengths can be changed in the settings."))
    r, js = _turn(monkeypatch)
    assert r["ok"] is True and len(client.calls) == 1 and js["settings_claim_cut"]
    assert "50 lengths" not in r["reply"] and "In the settings: Length 14." in r["reply"]


def test_settings_of_removed_parts_go_with_them_set_a_picture_018(door, monkeypatch):
    with_div = MACD.replace("inputs: {", "inputs: {").replace(
        "pane: 'own', outputs:", "pane: 'own', inputs: { piv: { type: 'int', default: 5, label: 'Pivot bars' } }, outputs:"
    ).replace("return { macd", "if (bar.index % bar.input.piv === 0) bar.label('d' + bar.index, bar.index, m, 'div'); return { macd")
    client = door(js_writes(MACD, reply="Divergence labels removed."), js_writes(MACD))
    r, js = _turn(monkeypatch, message="remove the divergence labels", prior={"source": with_div, "name": "MACD"})
    assert r["ok"] is True and len(client.calls) == 1 and js["settings_went_with_parts"] == ["piv"]



# ── (2026-12-13) the repair sees the exact error and where it was seen; a limit is said by name ─────────────────────

THROWS_ON_PROBE = GOOD.replace("return { a: bar.ta.sma(bar.close, bar.input.len) }",
                               "if (bar.close > 900) throw new Error('boom'); return { a: bar.close }")


@needs_engine
def test_the_repair_gets_the_exact_error_the_check_bars_and_the_members_chart(door, monkeypatch):
    client = door(js_writes(THROWS_ON_PROBE), js_writes(BROKEN))

    def chart_run(source, message, chart, bars=None):
        return dsv.Verdict(ran=True, facts={"bars": 260, "sym": "NVDA", "tf": "D"})
    r, js = _turn(monkeypatch, verify=chart_run)
    note = _repair_notes(client)[0]
    assert "boom" in note and "made-up daily check bars" in note and "On the member's chart (260 NVDA" in note
    assert r["ok"] is True and js["probe_only_problem"] == "throws"     # runs on the chart: a broken repair costs nothing


@needs_engine
def test_CONTROL_a_program_that_also_throws_on_the_chart_is_not_kept(door, monkeypatch):
    client = door(js_writes(THROWS_ON_PROBE), js_writes(BROKEN))

    def chart_run(source, message, chart, bars=None):
        return dsv.Verdict(ran=True, facts={"bars": 260, "sym": "NVDA", "tf": "D"},
                           findings=[dsv.Finding("runtime-error", "", "it stops with an error on these bars (boom)")])
    r, _ = _turn(monkeypatch, verify=chart_run)
    assert "it stops with an error on these bars (boom)" in _repair_notes(client)[0]
    assert r["ok"] is False and "my one repair did not fix it" in r["reason"]          # the last attempt, said


def test_an_unserved_read_is_refused_by_name_as_an_honest_limit():
    reason = jd.refusal_reason("data lists DARKPOOL_PRINTS, which is not a UCT data read; use only the listed ids", True)
    assert "DARKPOOL_PRINTS" in reason and "does not serve" in reason and "can't stand behind" in reason
