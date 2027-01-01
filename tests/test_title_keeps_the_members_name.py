"""(2026-12-23) A FOLLOW-UP EDIT NO LONGER RENAMES THE MEMBER'S INDICATOR (`reply_claims.title_keeps_name`).

After an edit, `synced_title_js` replaced the indicator's name with the drawn outputs' labels joined by " + " whenever
ANY earlier output key was gone and the name looked untouched. Its docstring said: when an output THE TITLE NAMED is
gone; the code never checked that. Saved rig drives: a member named their indicator, later asked to hide some lines,
and the door renamed it to a 60-character label join in 7 of 8 samples, while the writer had kept the name every time.

Now (1) a name an earlier member message asked for is never joined or appended to unless this turn asks for a name, and
(2) the join on a gone output happens only when the title shares a word with a gone output. ``DOOR_TITLE_KEEPS_NAME=off``
restores master on every fixture here. No network; the model is a stub."""
from __future__ import annotations

import pytest

from api.services import reply_claims as rc

HEAD = "indicator({\n  name: '%s',\n  pane: 'price',\n  inputs: { len: { type: 'int', default: 20, label: 'Length' } },\n"
MID = "mid: { type: 'line', label: 'Middle' }"
UP = "up: { type: 'line', label: 'Upper band' }"
DN = "dn: { type: 'line', label: 'Lower band' }"
CROSS = "cross: { type: 'marker', label: 'Cross' }"
SMA = "sma: { type: 'line', label: '50 SMA' }"
TAIL = "  compute(bar) { return { mid: bar.close } },\n})\n"


def prog(name: str, *outs: str) -> str:
    return HEAD % name + "  outputs: { " + ", ".join(outs) + " },\n" + TAIL


FULL = (MID, UP, DN, CROSS)
HIDDEN = (MID, CROSS)                         # the two band lines no longer drawn
NAMED = ["draw a 20 bar middle line with an upper and a lower band", "rename it to Trend Pal"]


def sync(prior_name, prior_outs, outs, *, name=None, message="hide the band lines", earlier=(), trace=None):
    name = prior_name if name is None else name
    return rc.synced_title_js(prog(prior_name, *prior_outs), prior_name, prog(name, *outs), name,
                              message=message, earlier=list(earlier), trace=trace)


# ── (2b) a name the member asked for stands ──────────────────────────────────────────────────────────────────────────
def test_a_member_named_indicator_with_lines_hidden_keeps_its_name():
    trace = {}
    src, name = sync("Trend Pal", FULL, HIDDEN, earlier=NAMED, trace=trace)
    assert name == "Trend Pal" and "name: 'Trend Pal'" in src and " + " not in src
    assert trace == {"title_kept": "member"}


def test_a_member_named_indicator_is_not_appended_to_by_a_peer_line():
    trace = {}
    assert sync("Trend Pal", HIDDEN, HIDDEN + (SMA,), message="add a 50 sma", earlier=NAMED, trace=trace)[1] == "Trend Pal"
    assert trace == {"title_kept": "member"}


def test_a_name_asked_for_at_the_first_message_counts_too():
    earlier = ["draw a middle line with bands and call it Trend Pal"]
    assert sync("Trend Pal", FULL, HIDDEN + (SMA,), message="add a 50 sma", earlier=earlier)[1] == "Trend Pal"


def test_CONTROL_a_name_only_mentioned_is_not_one_the_member_set():
    # no naming verb before it: the member did not set it, so the peer rule appends as before
    earlier = ["make the trend pal middle line thicker"]
    assert sync("Trend Pal", HIDDEN, HIDDEN + (SMA,), message="add a 50 sma", earlier=earlier)[1] == "Trend Pal + 50 SMA"


def test_CONTROL_a_rename_asked_this_turn_is_the_writers_name():
    src, name = sync("Trend Pal", FULL, HIDDEN, name="Pal Two", message="rename it to Pal Two and hide the bands",
                     earlier=NAMED)
    assert name == "Pal Two" and "name: 'Pal Two'" in src


def test_CONTROL_this_turn_asking_for_a_name_lifts_the_member_rule():
    # the old name named the gone bands; this turn asks for a name, so only rule (1) decides: the join runs as before
    earlier = ["draw a middle line with bands", "call it Bands Pal"]
    src, name = sync("Bands Pal", FULL, HIDDEN, message="rename the middle line to Basis and hide the bands",
                     earlier=earlier)
    assert name == "Middle"


# ── (2) the join only when the title named a gone output ─────────────────────────────────────────────────────────────
def test_a_title_that_named_no_gone_output_stands():
    trace = {}
    assert sync("Trend Pal", FULL, HIDDEN, trace=trace)[1] == "Trend Pal"          # no ask in the window: rule (1)
    assert trace == {"title_kept": "unnamed"}


def test_CONTROL_a_title_that_named_a_gone_output_is_resynced_as_today():
    trace = {}
    src, name = sync("Bands and Middle", FULL, HIDDEN, trace=trace)              # "Bands" named the gone band lines
    assert name == "Middle" and "name: 'Middle'" in src and trace == {}


def test_CONTROL_a_two_part_title_with_one_part_gone_follows_what_is_drawn():
    ema = "ema: { type: 'line', label: '10 EMA' }"
    assert sync("10 EMA + 50 SMA", (ema, SMA), (SMA,), message="drop the ema")[1] == "50 SMA"


def test_CONTROL_numbers_and_filler_are_no_shared_word():
    # "20" and "the" are in both; neither names a part
    up20 = "up: { type: 'line', label: 'The 20 upper' }"
    assert sync("The 20 Pal", (MID, up20), (MID,))[1] == "The 20 Pal"


def test_a_plural_in_the_title_names_its_singular_part():
    assert rc._title_words("Bands") == {"band"} and rc._title_words("Gross") == {"gross"}


def test_CONTROL_a_setting_number_still_moves_in_a_member_named_title():
    # (the 2026-12-06 sync) a number that was a setting's default follows it; only joins and appends are held
    p = prog("Pal 20", *FULL)
    src, name = rc.synced_title_js(p, "Pal 20", p.replace("default: 20", "default: 30"), "Pal 20",
                                   message="use 30", earlier=["call it Pal 20"])
    assert name == "Pal 30"


# ── the switch: off is master on every fixture above ─────────────────────────────────────────────────────────────────
#: what master's `synced_title_js` returns for each fixture (read off master before this change)
#: (2027-01-01: a title made from what is drawn names its LINES, at most two; a signal beside them, here Cross, is no part of it)
OFF = [
    (("Trend Pal", FULL, HIDDEN), dict(earlier=NAMED), "Middle"),
    (("Trend Pal", HIDDEN, HIDDEN + (SMA,)), dict(message="add a 50 sma", earlier=NAMED), "Trend Pal + 50 SMA"),
    (("Trend Pal", FULL, HIDDEN), {}, "Middle"),
    (("Bands and Middle", FULL, HIDDEN), {}, "Middle"),
    (("Trend Pal", FULL, HIDDEN), dict(name="Pal Two", message="rename it to Pal Two", earlier=NAMED), "Pal Two"),
]


@pytest.mark.parametrize("args,kw,want", OFF)
def test_the_switch_off_is_master(monkeypatch, args, kw, want):
    monkeypatch.setenv(rc.TITLE_KEEPS_NAME_ENV, "off")
    trace = {}
    assert sync(*args, trace=trace, **kw)[1] == want and trace == {}


# ── wired: the JS lane's answer (`script_js_conversation.js_turn` -> `ship`) ─────────────────────────────────────────
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: E402,F401
from tests.test_p2_truth_server import conv, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name

TURNS = [{"role": "member", "text": NAMED[0]}, {"role": "assistant", "text": "Draws a middle line and two bands."},
         {"role": "member", "text": NAMED[1]}, {"role": "assistant", "text": "The indicator is now named Trend Pal."}]


def _hide(conv, model):
    model([writes_js(prog("Trend Pal", *HIDDEN), name="Trend Pal", reply="The two band lines are no longer drawn.")])
    return ask(conv, "hide the band lines", accepts=ACCEPTS_JS,
               script={"lane": "js", "source": prog("Trend Pal", *FULL), "name": "Trend Pal"}, snippets=TURNS)


def test_THE_WIRE_hiding_lines_keeps_the_members_name_and_says_no_rename(conv, clean_env, model, lane):
    r = _hide(conv, model)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert r["script"]["name"] == "Trend Pal" and "name: 'Trend Pal'" in r["script"]["source"]
    assert "Middle" not in r["reply"] and "renamed" not in r["reply"].lower()
    assert "js:title_kept" in (r.get("usage") or {}).get("routes", "")


def test_THE_WIRE_a_peer_line_never_grows_a_name_the_member_gave(conv, clean_env, model, lane):
    # kept by the member rule alone: a peer line is appended to any other name
    model([writes_js(prog("Trend Pal", *HIDDEN, SMA), name="Trend Pal", reply="Added a 50-bar simple average.")])
    r = ask(conv, "add a 50 sma", accepts=ACCEPTS_JS,
            script={"lane": "js", "source": prog("Trend Pal", *HIDDEN), "name": "Trend Pal"}, snippets=TURNS)
    assert r["ok"] is True and r["script"]["name"] == "Trend Pal", r.get("script", {}).get("name")


def test_THE_WIRE_switch_off_renames_as_master(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setenv(rc.TITLE_KEEPS_NAME_ENV, "off")
    r = _hide(conv, model)
    assert r["ok"] is True and r["script"]["name"] == "Middle"
    assert "js:title_kept" not in ((r.get("usage") or {}).get("routes") or "")
