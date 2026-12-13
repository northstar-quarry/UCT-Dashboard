"""Grader diagnostics fc76b4b (2026-12-06): classes B, D and the generic script reply.

B: a revert of the settings, or an alert on a chart part, after a script was the change-or-new question, with no call.
D: the formula lane claimed a drawing limit the script lanes do not have, and no lane switch happened.
Generic: an empty model reply over a built script was answered with a fixed sentence.
Each rail below carries its own mutant: the OLD pattern (or a disabled detector) must turn it red.
"""
from __future__ import annotations

import re

import httpx
import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import CARRIED, CHART  # noqa: F401
from tests.test_door_sweep_final2_classes_dec3 import provider, timed_out  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


# ── B ────────────────────────────────────────────────────────────────────────────────────────────────────────────
REVERTS = ["go back to the original settings", "revert to the old inputs", "put back the default settings",
           "switch back to the previous values", "change the settings back please", "reset all the inputs",
           "go back to my earlier settings", "roll back the last parameters", "restore the original lengths",
           "set the inputs back to defaults", "revert those settings changes", "go back to the old periods"]
ALERTS = ["alert me when price breaks the prior swing high on a close",
          "notify me on new pivot highs and lows on the daily chart",
          "alert me when a candle closes above the resistance zone", "ping me on each breakout above the range"]
CONTROLS = ["hmm", "draw something cool", "show the 14 day RSI", "plot a vwap"]


@pytest.mark.parametrize("words", REVERTS + ALERTS)
def test_B_revert_of_settings_and_alert_on_a_part_are_the_scripts_edit(conv, words):
    assert conv.carried_intent(words, CARRIED, CHART) == conv.CARRIED_EDIT


@pytest.mark.parametrize("words", REVERTS)
def test_B_a_settings_revert_is_an_edit_never_the_undo_refusal(words):
    assert not dc.undo_ask(words)          # "nothing changed" would be false: the edit lane restores the settings


@pytest.mark.parametrize("words", ["undo", "undo that", "go back", "revert it", "put it back"])
def test_B_CONTROL_a_bare_undo_is_still_the_undo(words):
    assert dc.undo_ask(words)


@pytest.mark.parametrize("words", CONTROLS)
def test_B_CONTROL_unrecognised_or_another_indicator_is_not_an_edit(conv, words):
    assert conv.carried_intent(words, CARRIED, CHART) in (conv.CARRIED_ASK, conv.CARRIED_NEW)


# the table each regex alone must pass, and the pattern it had before (its mutant)
EDIT_REF_ROWS = ["go back to the original settings", "reset all the inputs", "restore my old lengths",
                 "change the default parameters", "revert those settings", "the prior swing highs"]
CHANGE_VERB_ROWS = ["go back to a 14", "roll back to 20", "reset to 50", "switch back to 9", "alert on cross",
                    "notify on breakouts"]
ALERT_OPEN_ROWS = ["alert me when it closes above", "notify me on new pivot highs", "please ping me on a gap",
                   "set up an alert on the break"]
OLD_EDIT_REF = (r"\b(?:it|its|it's|itself|this|that|these|those|them|the\s+(?:script|indicator|study|code|line|lines|"
                r"plot|plots|label|labels|colou?rs?|length|period|lookback|settings?|inputs?|threshold|deviation|"
                r"percent(?:age)?|band|bands|marker|markers|arrows?|shapes?|fill|background|pane|levels?|signal|signals|"
                r"title|name|width|style|text|table|boxes|box|alert|alerts|logic|rules?|calculation|formula|version|"
                r"one))\b")
OLD_CHANGE_VERB = (r"^\s*(?:please\s+|now\s+|ok(?:ay)?[,\s]+|and\s+|also\s+|but\s+|then\s+)*(?:change|make|set|use|"
                   r"increase|decrease|raise|lower|bump|reduce|switch|swap|turn|rename|recolou?r|colou?r|move|shift|"
                   r"remove|delete|drop|hide|unhide|thicken|thin|widen|narrow|smooth|only|instead|fix|tweak|adjust|"
                   r"update|replace|edit|modify|double|halve|extend|shorten|lengthen|flip|invert|reverse|add|include|"
                   r"put|label|mark|highlight|undo|revert|restore|bring\s+back)\b")


def _passes(rx, rows, how):
    return all(getattr(rx, how)(r) for r in rows)


@pytest.mark.parametrize("name,rows,how,old", [
    ("_EDIT_REF", EDIT_REF_ROWS, "search", OLD_EDIT_REF),
    ("_CHANGE_VERB", CHANGE_VERB_ROWS, "match", OLD_CHANGE_VERB),
    ("_ALERT_OPEN", ALERT_OPEN_ROWS, "match", r"(?!x)x")])
def test_B_each_regex_passes_its_table_and_its_mutant_fails_it(name, rows, how, old):
    assert _passes(getattr(dc, name), rows, how), [r for r in rows if not getattr(getattr(dc, name), how)(r)]
    assert not _passes(re.compile(old, re.I), rows, how), f"mutant of {name} still passes: the rail proves nothing"


def test_B_MUTANT_the_old_gate_sends_rows_back_to_the_question(conv, monkeypatch):
    # the three regexes overlap on purpose (each row is caught twice), so the gate's mutant is the OLD gate as a whole
    monkeypatch.setattr(conv, "_EDIT_REF", re.compile(OLD_EDIT_REF, re.I))
    monkeypatch.setattr(conv, "_CHANGE_VERB", re.compile(OLD_CHANGE_VERB, re.I))
    monkeypatch.setattr(conv, "_ALERT_OPEN", re.compile(r"(?!x)x"))
    got = {w: conv.carried_intent(w, CARRIED, CHART) for w in REVERTS + ALERTS}
    assert sum(v != conv.CARRIED_EDIT for v in got.values()) >= 3, got


# ── D ────────────────────────────────────────────────────────────────────────────────────────────────────────────
LIMITS = ["This chart can't draw a true vertical line, so I've shaded the first bar of each regular session instead.",
          "Hover tooltips aren't something an indicator here can attach to a bar, so I drew the values on the chart "
          "instead.",
          "A date can't be written as text on each cross bar: a marker here carries either one fixed word or a number."]


@pytest.mark.parametrize("sentence", LIMITS)
def test_D_a_drawing_limit_the_script_lanes_lack_is_detected(sentence):
    result = {"ok": True, "turn": "patch", "disposition": "change", "reply": f"Shaded it. {sentence}"}
    assert dc.ok_with_lane_limit(result)
    assert sentence not in dc.without_lane_limit(result)["reply"]


@pytest.mark.parametrize("reply", ["Plots the 20 EMA over price.", "UCT has no options data that a formula can read."])
def test_D_CONTROL_a_plain_reply_is_not_a_lane_limit(reply):
    assert not dc.ok_with_lane_limit({"ok": True, "turn": "patch", "disposition": "change", "reply": reply})


def _limit_turn(conv, provider):
    client = provider([emits(env(0, [], disposition="answer", reply=LIMITS[1])),
                       timed_out(httpx.ReadTimeout("read"))])
    r = conv.converse("show the RSI value in a hover tooltip on each bar", user_id="u1", view=empty_view(0),
                      chart={"sym": "MSFT", "tf": "D"}, admin=True, accepts=["note.by", "offer", "script", "js"])
    return client, r


def test_D_the_patch_lane_limit_reroutes_to_the_script_lane_and_never_says_the_limit(conv, clean_env, provider, lane):
    client, r = _limit_turn(conv, provider)
    names = [c["tools"][0]["name"] for c in client.calls]
    assert names == [dc.TOOL_NAME, sjs.TOOL_NAME], (names, r.get("gate"))
    assert "tooltip" not in str(r.get("reply") or r.get("reason") or "").lower()


def test_D_MUTANT_without_the_detector_no_lane_switch(conv, clean_env, provider, lane, monkeypatch):
    monkeypatch.setattr(conv, "ok_with_lane_limit", lambda result: False)
    client, _r = _limit_turn(conv, provider)
    assert [c["tools"][0]["name"] for c in client.calls] == [dc.TOOL_NAME]


# ── generic script reply ─────────────────────────────────────────────────────────────────────────────────────────
PINE = ('//@version=6\nindicator("Swing Pulse", overlay=true)\nlen = input.int(14, "Length")\n'
        'plot(ta.ema(close, len), "EMA")\nlabel.new(bar_index, high, "x")\n')


def test_generic_an_empty_reply_is_described_from_the_built_script():
    said = sc.described_script(PINE, "", edited=False)
    assert said != sc.GENERIC_SCRIPT_REPLY
    for part in ("Swing Pulse", "EMA", "labels", "price chart", "Length"):
        assert part in said, said
    assert sc.described_script(PINE.replace("overlay=true", "overlay=false"), edited=True).startswith("Changed")
    assert "own pane" in sc.described_script(PINE.replace("overlay=true", "overlay=false"))


def test_generic_MUTANT_the_ship_path_uses_the_description(monkeypatch):
    import inspect
    src = inspect.getsource(sc)
    assert "said = reply or described_script(" in src     # the fixed constant back in `ship` turns this red
    monkeypatch.setattr(sc, "_PINE_CALL_TITLE", re.compile(r"(?!x)x"))
    assert "EMA" not in sc.described_script(PINE)          # the reader is what puts the outputs in


#: the 600-idea eval's own build for drawing_set-012 (c22de4), the script the follow-up was asked of
DS012_SOURCE = "//@version=5\nindicator(\"Opening Range Boxes\", overlay=true, max_boxes_count=500)\nmins = input.int(30, \"Opening minutes\", minval=1, maxval=240)\nbcol = input.color(color.blue, \"Box colour\")\nvar box b = na\nvar int ds = na\nvar float oh = na\nvar float ol = na\nvar int sb = na\nif timeframe.isintraday and session.isfirstbar_regular\n    ds := time\n    sb := bar_index\n    oh := high\n    ol := low\n    b := box.new(bar_index, high, bar_index, low, border_color=bcol, bgcolor=color.new(bcol, 85))\ninRange = timeframe.isintraday and not na(ds) and session.ismarket and time - ds < mins * 60000\nif inRange and not na(b)\n    oh := math.max(oh, high)\n    ol := math.min(ol, low)\n    box.set_lefttop(b, sb, oh)\n    box.set_rightbottom(b, bar_index, ol)\nplot(timeframe.isintraday ? oh : na, \"Opening range high\", color=color.new(color.gray, 100))\n"


def test_EACH_and_EVERY_point_at_the_scripts_own_parts():
    """(2026-12-11, 1,200-idea eval class #15, drawing_set-012) "extend each box to session close" after an opening-range
    box script was asked "a change, or a new indicator?"; "each" / "every" / "both" point at the script's parts."""
    from api.services import definition_conversation as dc
    prior = {"lane": "pine", "name": "Opening Range Boxes", "source": DS012_SOURCE}
    assert dc.carried_intent("extend each box to session close", prior, {"sym": "SPY", "tf": "5"}) == dc.CARRIED_EDIT
    assert dc.carried_intent("make every label bigger", prior, {"sym": "SPY", "tf": "5"}) == dc.CARRIED_EDIT
    assert dc.carried_intent("show bollinger bands", prior, {"sym": "SPY", "tf": "5"}) == dc.CARRIED_NEW   # CONTROL


#: (2026-12-11, 1,200-idea eval "follow-up not applied") the set-A follow-ups the door met with the change-or-new
#: question, with no call, though each changes the script on screen
NOT_APPLIED = ["allow 8-25%", "stop at 50%", "merge adjacent boxes", "flag above 2", "ok then just make your best guess",
               "keep only the last 3 zones", "require two closes above it"]


@pytest.mark.parametrize("words", NOT_APPLIED)
def test_A_SHORT_RULE_CHANGE_or_an_answer_is_the_scripts_edit(conv, words):
    assert conv.carried_intent(words, CARRIED, CHART) == conv.CARRIED_EDIT
