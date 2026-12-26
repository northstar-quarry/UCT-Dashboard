"""⭐⭐ (2026-12-24, rig shortfall rank class 12) UCT's "Settings removed" line after an edit (`door_dropped_settings`).

It listed a setting the edited script still declares under an ``activeWhen`` (its entry holds a nested object), repeated
a removal the reply had just stated, and said "any of them" for one setting. Positives for each; controls that keep the
line wherever the reply does not say the removal, or says the setting stays. No model call, no network."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import door_dropped_settings as dds
from api.services import reply_claims as rc
from api.services import script_conversation as sc
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: F401 -- fixtures by name
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

BEFORE = """indicator({
  name: 'Channel squeeze',
  pane: 'price',
  inputs: {
    len:    { type: 'int', default: 20, min: 1, max: 500, label: 'Length' },
    wideLen:{ type: 'int', default: 30, min: 1, max: 500, label: 'Wide length' },
    slowLen:{ type: 'int', default: 50, min: 1, max: 500, label: 'Slow length' },
    edgeCol:{ type: 'color', default: '#22d3ee', label: 'Edge colour' },
  },
  outputs: { mid: { type: 'line', label: 'Middle' } },
  compute(bar) {
    const i = bar.input
    return { mid: bar.ta.sma('close', i.len) + bar.ta.sma('close', i.wideLen) - bar.ta.sma('close', i.slowLen) }
  },
})
"""

# the edit greys two lengths out behind a switch and drops the colour setting
GREYED = """indicator({
  name: 'Channel squeeze',
  pane: 'price',
  inputs: {
    len:    { type: 'int', default: 20, min: 1, max: 500, label: 'Length' },
    one:    { type: 'bool', default: true, label: 'One length for all' },
    wideLen:{ type: 'int', default: 30, min: 1, max: 500, label: 'Wide length', activeWhen: { key: 'one', equals: false } },
    slowLen:{ type: 'int', default: 50, min: 1, max: 500, label: 'Slow length', activeWhen: { key: 'one', equals: false } },
  },
  outputs: { mid: { type: 'line', label: 'Middle' } },
  compute(bar) {
    const i = bar.input
    const w = i.one ? i.len : i.wideLen, s = i.one ? i.len : i.slowLen
    return { mid: bar.ta.sma('close', i.len) + bar.ta.sma('close', w) - bar.ta.sma('close', s) }
  },
})
"""

# the edit drops the two lengths (and keeps the colour)
SHARED = BEFORE.replace("    wideLen:{ type: 'int', default: 30, min: 1, max: 500, label: 'Wide length' },\n", "").replace(
    "    slowLen:{ type: 'int', default: 50, min: 1, max: 500, label: 'Slow length' },\n", "").replace(
    "i.wideLen", "i.len").replace("i.slowLen", "i.len")
ONE_GONE = BEFORE.replace("    edgeCol:{ type: 'color', default: '#22d3ee', label: 'Edge colour' },\n", "")


@pytest.fixture(autouse=True)
def _switch_on(monkeypatch):
    monkeypatch.delenv(dds.ENV, raising=False)


# ═══ a setting kept under an activeWhen is never listed ════════════════════════════════════════════════════════════
def test_THE_LINE_a_setting_kept_greyed_out_is_not_listed_only_the_one_that_went():
    assert dds.js_setting_names(GREYED)["wideLen"] == "Wide length"
    assert rc.dropped_settings_line(BEFORE, GREYED) == (
        "Setting removed by this change: `Edge colour`. Ask if you want it back.")
    # master listed both greyed lengths as removed (their entries hold a nested object)
    old = rc.dropped_settings_line(BEFORE, GREYED, master=True)
    assert "`Wide length`" in old and "`Slow length`" in old


def test_CONTROL_settings_that_truly_went_are_listed_in_the_plural():
    assert rc.dropped_settings_line(BEFORE, SHARED) == (
        "Settings removed by this change: `Wide length`, `Slow length`. Ask if you want any of them back.")


# ═══ one setting reads in the singular ═══════════════════════════════════════════════════════════════════════════
def test_THE_LINE_one_setting_is_said_in_the_singular():
    assert rc.dropped_settings_line(BEFORE, ONE_GONE) == (
        "Setting removed by this change: `Edge colour`. Ask if you want it back.")
    assert "any of them" not in rc.dropped_settings_line(BEFORE, ONE_GONE, "The middle line is unchanged.")


# ═══ a removal the reply states is not said again ════════════════════════════════════════════════════════════════
@pytest.mark.parametrize("said", [
    "Both lengths now follow Length. The Wide length and Slow length settings were removed.",
    "Both lengths now follow Length, so the 'Wide length' and \"Slow length\" settings are gone.",
    "I removed the wide length setting. The slow length setting is gone too.",
])
def test_THE_LINE_a_removal_the_reply_already_states_is_not_said_again(said):
    assert rc.dropped_settings_line(BEFORE, SHARED, said) == ""


@pytest.mark.parametrize("said", [
    "Both lengths now follow Length.",                                                        # not said at all
    "The Wide length setting was removed.",                                                   # one of two said
    "The Wide length and Slow length settings are kept but removed from use.",               # says they stay
    "The Wide length and Slow length settings still work.",                                  # named, not as gone
    "The Wider length and Slower length settings were removed.",                             # another name
])
def test_CONTROL_the_line_stays_unless_the_reply_says_each_removed_setting_went(said):
    assert rc.dropped_settings_line(BEFORE, SHARED, said) == rc.DROPPED_SETTINGS_LINE.format(
        names="`Wide length`, `Slow length`")


def test_CONTROL_no_setting_dropped_no_line():
    assert rc.dropped_settings_line(BEFORE, BEFORE, "Nothing changed.") == ""
    assert rc.dropped_settings_line(None, BEFORE) == ""


# ═══ the reply of an edit, through `with_kept_line` ════════════════════════════════════════════════════════════════
def test_THE_TURN_the_edit_reply_says_the_removal_once_and_the_trace_names_the_step():
    trace = {}
    said = "Both lengths now follow Length, and the Wide length and Slow length settings were removed."
    out = sc.with_kept_line(said, {"source": BEFORE}, SHARED, trace)
    assert out == said and "removed by this change" not in out and trace.get("dropped_line_clean") is True
    trace = {}
    out = sc.with_kept_line("Both lengths now follow Length.", {"source": BEFORE}, SHARED, trace)
    assert "Settings removed by this change: `Wide length`, `Slow length`." in out and "dropped_line_clean" not in trace


def test_THE_WIRE_a_js_edit_whose_reply_says_the_removal_ships_it_once(conv, clean_env, model, lane):
    said = "Every average now reads Length, and the Wide length and Slow length settings were removed."
    client = model([writes_js(SHARED, reply=said, name="Channel squeeze")])
    r = ask(conv, "drop the wide and slow lengths and use Length for all", accepts=ACCEPTS_JS,
            script={"lane": "js", "source": BEFORE, "name": "Channel squeeze"})
    assert len(client.calls) == 1 and r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"))
    assert said in r["reply"] and "removed by this change" not in r["reply"]


def test_CONTROL_THE_WIRE_a_js_edit_whose_reply_is_silent_gets_the_line(conv, clean_env, model, lane):
    client = model([writes_js(SHARED, reply="Every average now reads Length.", name="Channel squeeze")])
    r = ask(conv, "drop the wide and slow lengths and use Length for all", accepts=ACCEPTS_JS,
            script={"lane": "js", "source": BEFORE, "name": "Channel squeeze"})
    assert len(client.calls) == 1 and r["ok"] is True
    assert "Settings removed by this change: `Wide length`, `Slow length`." in r["reply"]


def test_the_switch_off_restores_masters_line(monkeypatch):
    monkeypatch.setenv(dds.ENV, "off")
    said = "The Wide length and Slow length settings were removed."
    assert rc.dropped_settings_line(BEFORE, SHARED, said) == rc.dropped_settings_line(BEFORE, SHARED, master=True) != ""
    assert rc.dropped_settings_line(BEFORE, ONE_GONE).startswith("Settings removed by this change: `Edge colour`.")
    assert "`Wide length`" in rc.dropped_settings_line(BEFORE, GREYED)
    trace = {}
    sc.with_kept_line(said, {"source": BEFORE}, SHARED, trace)
    assert "dropped_line_clean" not in trace


def test_the_route_is_a_closed_js_step_name():
    assert "dropped_line_clean" in dconv.JS_STEP_FLAGS
    assert dconv.routes_of({"js": {"dropped_line_clean": True}}) == "js:dropped_line_clean"
