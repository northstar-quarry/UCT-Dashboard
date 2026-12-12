"""⭐⭐ (2026-12-03, sealed hidden set) AN ACTION UCT CANNOT TAKE IS SAID, NEVER MET WITH SILENCE.

Paraphrased from the run's grade (the request text is not copied here): the member asked for an alert condition AND for
UCT to text them at the phone number on their profile. The door built the alert condition right, and the reply never
said the text was not sent. An earlier run had said so. Silence about a part that is not done reads as done.

What is true today, read from the code (each held below):
  * an indicator alert reaches the member in the app (the alert bell), by email to the account's own address, by web
    push to the devices it is on for (the phone included), and as the browser's notification of the in-app record
    (`alert_taxonomy/channels.py`);
  * there is no sender for a text message, a phone call or another messenger; a member's own alert sends no Discord
    message; the member's account holds no phone number; nothing an indicator runs places an order or writes its
    signals to a file (a chart DOES download as a PNG from Share Chart, and a member's CSV upload is read).

Review of #3804 (each finding held below). Re-review, H1': a reply suppresses the line ONLY by already holding that
family's own declined phrase verbatim (case ignored); what it seems to say ("Don't worry, it will send an SMS", or an
honest "I can't send you a text") never does, so a sentence said twice is accepted and silence under a false claim is
not. A "Not included:" line of another family never suppresses one and both join ONE line (H2, L4); the words no
longer reach an order block, an order-flow alert, where others placed orders, an order named as advice (M1),
Discord as a SOURCE (M2), a label "by text" or the phone push UCT sends (M3), a member's uploaded CSV or UCT's own
exports (M4), or the profile named as a place (L1).

Now (`data_catalogue.IMPOSSIBLE_ACTIONS`, `actions_asked`, `with_actions_line`; the door's `with_actions_said`): when the
member's words ask for one of those actions and a lane BUILDS (patch, script, js), the reply carries "Not included:
<the action> (<where UCT alerts do arrive>)". Appended, never a gate: nothing is refused, cut or rewritten. The words
are narrow ("text label", "show the text 'BUY'", "alert me", "notify me", "email me", "volume profile", "call options"
and "call volume" ask for none of these). Texts are paraphrases (the repo is public).
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services.alert_taxonomy import channels
from tests.test_door_sweep_themes_b_e import N, S, call, create, op, patch  # noqa: F401
from tests.test_p2_truth_server import conv, emits, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
TEXT_LINE = "Not included: send a text message or make a phone call"


def ids(words):
    return [f["id"] for f in cat.actions_asked(words)]


# ── the words that ask for an action UCT cannot take, one family each ───────────────────────────────────────────────

ASKS = [
    ("alert me when RSI goes over 70 and text me", "text_or_call"),
    ("send me a text when price closes above the 50 day", "text_or_call"),
    ("ping me by SMS on the cross", "text_or_call"),
    ("an alert by text message when it gaps up", "text_or_call"),
    ("call my phone when volume doubles", "text_or_call"),
    ("call me when it breaks the high", "text_or_call"),
    ("send a text on the breakout", "text_or_call"),
    ("alert me on whatsapp when the EMAs cross", "text_or_call"),
    ("a script that sends me a text on the cross", "text_or_call"),     # (found by this file's door test)
    ("an alert that texts me when it closes above", "text_or_call"),
    ("have it calling me when it breaks down", "text_or_call"),
    ("use the phone number in my profile", "profile_or_contact"),
    ("alert me at my mobile number", "profile_or_contact"),
    ("take my contact details from my account", "profile_or_contact"),
    ("post it to my discord when RSI is oversold", "discord_post"),
    ("send the alert to discord", "discord_post"),
    ("place a buy order when it crosses the 20 EMA", "place_order"),
    ("auto trade the crossover", "place_order"),
    ("execute the trade when the signal fires", "place_order"),
    ("buy it for me on the breakout", "place_order"),
    ("save the signals to a csv file", "write_file"),
    ("export each cross to a spreadsheet", "write_file"),
    ("write the values into a text file", "write_file"),
    # review of #3804, L2: the under-reach
    ("buy 100 shares when it fires", "place_order"),
    ("go long automatically when it crosses", "place_order"),
    ("buy when it fires and sell at the target", "place_order"),
    ("exit my position when it fires", "place_order"),
    ("shoot me a text on the breakout", "text_or_call"),
    ("drop me a text when it crosses", "text_or_call"),
    ("give me a call when it gaps", "text_or_call"),
    ("ring me on the cross", "text_or_call"),
    ("phone me when it breaks out", "text_or_call"),
    ("call my number when volume doubles", "text_or_call"),
    ("alert me by text when it crosses", "text_or_call"),
    ("alert me in discord on the cross", "discord_post"),
    # re-review of #3804: the under-reach
    ("send it to my number when it crosses", "text_or_call"),
    ("let me know by text when it gaps", "text_or_call"),
    ("put it in my discord when it fires", "discord_post"),
    ("can it go to discord on the cross", "discord_post"),
    ("I want discord notifications on the cross", "discord_post"),
    ("send a discord ping when it breaks out", "discord_post"),
    ("export the signals as a csv", "write_file"),
    ("download the signals as csv", "write_file"),
    ("save the crossovers to a file", "write_file"),
    ("short it when it fires", "place_order"),
    ("place the trade when it fires", "place_order"),
    ("put in a buy order on the breakout", "place_order"),
]


def test_REREVIEW_text_it_to_my_phone_number_is_a_text_not_only_the_profile():
    assert "text_or_call" in ids("text it to my phone number when it crosses")


@pytest.mark.parametrize("words, family", ASKS)
def test_THE_CLASS_each_ask_names_its_one_action(words, family):
    assert ids(words) == [family]


def test_THE_FINDING_text_me_at_the_number_on_my_profile_names_both():
    assert ids("alert me when it crosses the 20 EMA and text me at the number in my profile") == [
        "text_or_call", "profile_or_contact"]


CONTROLS = [
    "add a text label on the chart", "show the text 'BUY' under the bar", "label each cross with text",
    "alert me when RSI crosses 70", "notify me when price closes above the 50 day", "email me when it gaps up",
    "send me a push notification on the cross", "show the volume profile", "plot the visible range volume profile",
    "call options volume over its 20 day average", "call volume spike", "put/call ratio under 0.7",
    "send a text label to the top of the pane", "a text box with the last value", "order the lines by length",
    "mark trades where the gap filled", "in order to see the trend, plot the 50 EMA", "the call wall from options",
    "log scale the pane", "the profile of the last 20 bars' range", "the indicator from the discord video",
    # review of #3804, M1: an order block, an order-flow alert, a signal, and where OTHERS (or I) placed orders
    "order block", "draw the order block zone", "fire the order block alert", "send an order block alert",
    "fire an order flow alert", "send buy orders signals as arrows", "plot arrows where I placed my buy orders",
    "show where institutions placed orders", "show where big buyers entered orders",
    # M2: Discord as the SOURCE, not a destination
    "build the setup a trader posted in the Discord", "recreate the alert someone shared in our discord",
    "the message in discord said to watch the 21 EMA",
    # M3: a text label, and the phone push UCT DOES send
    "label the pivot by text above the bar", "alert me by phone", "push it to my phone",
    "a phone notification when it crosses",
    # M4: a member's uploaded CSV, and the exports UCT has
    "I have a CSV file of earnings dates, plot them", "use the csv file I uploaded",
    "plot the levels I log in a spreadsheet", "export my settings to a file", "download the chart as a file",
    # L1: the member's profile named as a place, not read
    "show the indicator in my profile", "save the alert in my profile",
    # re-review of #3804, M: an order named as ADVICE to the member
    "an indicator that tells me when to close my position", "show where I should exit my position",
    "mark where I would sell my shares", "tell me when to sell when it fires",
]


@pytest.mark.parametrize("words", CONTROLS)
def test_CONTROL_words_that_ask_for_no_such_action(words):
    assert ids(words) == []


# ── the line is true, read from the code ────────────────────────────────────────────────────────────────────────────

def test_TRUTH_email_push_and_browser_notifications_ARE_alert_channels_so_they_are_never_declined():
    kinds = set(channels.REGISTRY)
    assert {"in_app", "email", "push", "browser"} <= kinds
    for words in ("email me on the cross", "notify me", "alert me", "send me a push notification",
                  "alert me by phone", "push it to my phone", "notify my phone"):
        assert ids(words) == []
    for row in cat.IMPOSSIBLE_ACTIONS:                        # no line declines a channel or an export UCT has
        declined = row[2].split(" (")[0]
        assert not re.search(r"\b(?:e-?mail|push|notif\w*|bell|png|export\w*|upload\w*)\b", declined, re.I), row[2]
    # (door follow-ups 2026-12-03) the phone gets PUSH, where the member turned it on: the line says what is on
    line = cat.with_actions_line("", cat.actions_asked("text me"))
    assert ("by email, as push or browser notifications, and on your phone where you have turned on push" in line
            and "where they are on" not in line)


def test_TRUTH_a_chart_DOES_download_as_a_png_from_share_chart_as_the_file_line_says():
    toolbar = Path(__file__).resolve().parents[1] / "app/src/components/chart/ChartToolbar.jsx"
    src = toolbar.read_text(encoding="utf-8")
    assert "Download PNG" in src and "Share chart" in src
    assert "saved as a PNG from Share Chart" in cat.with_actions_line("", cat.actions_asked("save the signals to a file"))


def test_TRUTH_no_text_message_phone_or_messenger_sender_exists():
    kinds = " ".join(f"{c.kind} {c.label} {c.owner}" for c in channels.REGISTRY.values()).lower()
    for word in ("sms", "text message", "phone", "twilio", "whatsapp", "telegram"):
        assert word not in kinds, word


def test_TRUTH_a_members_own_alert_sends_no_discord_message():
    from api.services import alerts
    src = Path(alerts.__file__).read_text(encoding="utf-8")
    assert re.search(r"if user_id is not None:\s+if channels is not None:\s+channels\[CHANNEL_DISCORD\] = "
                     r"CHANNEL_SKIPPED", src), "a private alert's Discord leg is back: the Discord line is now false"


def test_TRUTH_the_users_table_holds_no_phone_number():
    from api.services import auth_db
    src = Path(auth_db.__file__).read_text(encoding="utf-8")
    users = src[src.index("CREATE TABLE IF NOT EXISTS users"):]
    users = users[:users.index(");")]
    assert "phone" not in users.lower()
    assert not re.search(r"ALTER TABLE users ADD COLUMN \w*phone", src, re.I)


# ── the line ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_line_is_appended_once_and_names_where_alerts_do_arrive():
    got = cat.with_actions_line("Built the alert.", cat.actions_asked("text me when it crosses"))
    assert got.startswith("Built the alert. " + TEXT_LINE)
    assert "alert bell" in got and "by email" in got and "push or browser notifications" in got
    assert cat.with_actions_line(got, cat.actions_asked("text me when it crosses")) == got      # never said twice


# ── re-review of #3804, H1': what a reply SEEMS to say never suppresses the line; only the phrase itself does ─────────

#: every reply here gets the line: the ones that claim the action is done (the re-review's and round 1's), and the
#: honest ones (a sentence said twice is accepted; silence under a false claim is not)
SEEMS = [
    ("text me when it crosses", "Don't worry, it will send an SMS.", "text_or_call"),
    ("text me when it fires", "No problem, I'll send a text when it fires.", "text_or_call"),
    ("text me when it crosses", "It does not repaint, and it will send you a push notification.", "text_or_call"),
    ("place a buy order when it crosses", "It will not repaint and will send an alert at the close.", "place_order"),
    ("use the phone number in my profile", "No changes to your phone settings are needed.", "profile_or_contact"),
    ("save the signals to a csv file", "It never misses a cross and logs each one.", "write_file"),
    ("text me when it loses the 50 day",
     "Done. The alert will text you when price is no longer above the 50-day.", "text_or_call"),
    ("post to my discord when it loses the VWAP",
     "Built. It posts to your Discord when price is not above the VWAP.", "discord_post"),
    ("use the phone number in my profile for the alert",
     "I used the phone number in your profile, no extra setup needed.", "profile_or_contact"),
    ("place a buy order when it crosses", "It places the buy order when price is not below the EMA.", "place_order"),
    ("text me when it crosses", "The alert message does not repaint.", "text_or_call"),
    ("place a buy order on the cross", "It fires once per bar during the trading session.", "place_order"),
    # the honest ones get it too (accepted)
    ("text me when it crosses", "Built. I can't send you a text, so it rings the alert bell.", "text_or_call"),
    ("text me when it crosses", "Built. UCT can't send SMS, so it shows in your alert bell.", "text_or_call"),
    ("use the phone number in my profile", "Built. Your account does not have a phone number.", "profile_or_contact"),
    ("post it to my discord", "Built. UCT can't post to Discord for a member's own alert.", "discord_post"),
    ("place a buy order on the cross", "Built. It does not place orders: it only marks the cross.", "place_order"),
    ("save the signals to a csv file", "Built. It cannot write a file; the marks stay on the chart.", "write_file"),
]


@pytest.mark.parametrize("words, reply, family", SEEMS)
def test_REREVIEW_H1_a_reply_never_suppresses_the_line_by_what_it_seems_to_say(words, reply, family):
    real = next(r[2] for r in cat.IMPOSSIBLE_ACTIONS if r[0] == family)
    got = cat.with_actions_line(reply, cat.actions_asked(words))
    assert got.startswith(reply) and ("Not included: " + real) in got, got


@pytest.mark.parametrize("family", [r[0] for r in cat.IMPOSSIBLE_ACTIONS])
def test_REREVIEW_H1_only_the_familys_own_phrase_verbatim_suppresses_it_case_ignored(family):
    real = next(r[2] for r in cat.IMPOSSIBLE_ACTIONS if r[0] == family)
    asked = [{"id": family, "real": real}]
    said = "Built. Not included: " + real + "."
    assert cat.with_actions_line(said, asked) == said
    shouted = "Built. THIS DOES NOT: " + real.upper() + "."
    assert cat.with_actions_line(shouted, asked) == shouted
    near = "Built. Not included: " + real.split(" (")[0] + "."            # the action without its own words: added
    assert cat.with_actions_line(near, asked) != near


# ── review of #3804, H2 + L4: unrelated words and another family's line never suppress; one line ──────────────────

def test_REVIEW_H2_another_familys_this_does_not_line_never_suppresses_and_the_order_line_joins_it():
    reply = "Built. Not included: tick data (no order is sent to the book)."
    got = cat.with_actions_line(reply, cat.actions_asked("place a buy order on the cross"))
    assert got == reply[:-1] + "; place an order or trade in a brokerage account (an indicator draws and alerts only).", got


def test_REVIEW_H2_a_stand_in_line_naming_trades_never_suppresses_the_order_line_and_both_are_ONE_line():
    words = "plot the cumulative order flow delta and place a buy order when it turns up"
    built = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built a bar-based estimate.",
             "envelope": {"reply": "Built a bar-based estimate.", "ops": [{"op": "create"}]}}
    got = dc.with_actions_said(dc.with_stand_in_said(built, words), words)
    assert "tick-by-tick trades" in got["reply"] and "place an order or trade in a brokerage account" in got["reply"]
    assert got["reply"].count("Not included:") == 1, got["reply"]
    assert got["reply"].endswith("(an indicator draws and alerts only).")
    assert got["envelope"]["reply"] == got["reply"]


def test_the_line_is_one_this_does_not_line_whose_items_the_held_data_gate_keeps():
    got = cat.with_actions_line("Built.", cat.actions_asked("text me, use my profile, and place an order"))
    assert got.count("Not included:") == 1
    assert cat.false_claims(got) == []


# ── at the door, in every lane that builds ──────────────────────────────────────────────────────────────────────────

PATCH_BUILT = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built the alert.",
               "envelope": {"reply": "Built the alert.", "ops": [{"op": "request_alert"}]}}
SCRIPT_BUILT = {"ok": True, "turn": "script", "disposition": "answer", "reply": "Wrote it with an alertcondition."}
JS_BUILT = {"ok": True, "turn": "js", "disposition": "answer", "reply": "Wrote it with an alert call.",
            "envelope": {"reply": "Wrote it with an alert call."}}


@pytest.mark.parametrize("built", [PATCH_BUILT, SCRIPT_BUILT, JS_BUILT], ids=["patch", "script", "js"])
def test_THE_RAIL_every_lane_that_builds_says_the_text_is_not_sent(built):
    got = dc.with_actions_said(built, "alert me when RSI crosses 70 and text me")
    assert got["reply"].startswith(built["reply"] + " " + TEXT_LINE)
    if "envelope" in built:
        assert got["envelope"]["reply"] == got["reply"]
    assert got.get("envelope", {}).get("ops") == built.get("envelope", {}).get("ops")      # the build is untouched
    assert built["reply"] in (PATCH_BUILT["reply"], SCRIPT_BUILT["reply"], JS_BUILT["reply"])  # a NEW result


@pytest.mark.parametrize("result", [
    {"ok": False, "gate": "script:unsupported", "reason": "Nope."},
    {"ok": True, "turn": "patch", "disposition": "clarify", "reply": "Which EMA?"},
    {"ok": True, "turn": "patch", "disposition": "unsupported", "reply": "UCT cannot do that."},
], ids=["refused", "clarify", "unsupported"])
def test_nothing_built_nothing_added(result):
    assert dc.with_actions_said(result, "alert me and text me") == result


@pytest.mark.parametrize("words", ["alert me when RSI crosses 70", "add a text label on the cross",
                                   "show the volume profile and alert me", "call volume over its average, alert me"])
def test_CONTROL_at_the_door_an_ordinary_alert_reply_is_unchanged(words):
    assert dc.with_actions_said(PATCH_BUILT, words)["reply"] == PATCH_BUILT["reply"]


CROSS = op("cross_above", S("close"), call("ema", S("close"), N(20)))


def alert_build(reply="Alerts you when price closes above the 20 EMA."):
    return patch(create([{"key": "ema", "label": "EMA 20", "tree": call("ema", S("close"), N(20))},
                         {"key": "up", "label": "Close above EMA 20", "tree": op(">", S("close"),
                                                                                 call("ema", S("close"), N(20)))}]),
                 {"op": "request_alert", "output": "up", "triggerPolicy": "becomes_true"}, reply=reply)


def test_AT_THE_DOOR_THE_FINDING_the_alert_lands_and_the_reply_says_the_text_and_the_profile_are_not_done(
        conv, clean_env, model):
    client = model([emits(alert_build())])
    r = conv.converse("alert me when price closes above the 20 EMA and text me at the number in my profile",
                      user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, (r.get("gate"),
                                                                                        r.get("diagnostic"))
    assert any(o.get("op") == "request_alert" for o in r["envelope"]["ops"])
    # (2026-12-11) a first build also names its settings, after its own words (`reply_voice_shape`)
    assert r["reply"].startswith("Alerts you when price closes above the 20 EMA. "), r["reply"]
    assert TEXT_LINE in r["reply"], r["reply"]
    assert "read your profile or contact details" in r["reply"] and "no phone number" in r["reply"]
    assert r["envelope"]["reply"] == r["reply"]


def test_AT_THE_DOOR_CONTROL_an_alert_with_a_text_label_carries_no_line(conv, clean_env, model):
    client = model([emits(alert_build(reply="Alerts you on the close above, with a text label."))])
    r = conv.converse("alert me when price closes above the 20 EMA and add a text label", user_id="u1",
                      view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))
    assert "This does not" not in r["reply"] and "Not included" not in r["reply"], r["reply"]


def test_AT_THE_DOOR_the_script_lane_build_says_it_too(conv, clean_env, model, monkeypatch):
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: False)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: dict(SCRIPT_BUILT))
    model([])
    words = "write a pine script that alerts when RSI crosses 70 and sends me a text"
    assert sc.wants_script(words)
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["script", "note.by"])
    assert r["ok"] is True and r["turn"] == "script", json.dumps({k: r.get(k) for k in ("gate", "reason")})
    # (2026-12-11) a code word is said in a trader's words (`reply_voice_shape`): "an alert condition"
    assert r["reply"].startswith("Wrote it with an alert condition. " + TEXT_LINE), r["reply"]


# ── (door follow-ups 2026-12-03) the ONE "Not included:" line, however the lane laid it out ───────────────────────

def _text_real():
    """The text family's own words. Read when a test runs, never at import: a mutant that stops reading "text me"
    must fail the named tests, not the collection of this module (2026-12-04, mutant AS-8)."""
    return next((f["real"] for f in cat.actions_asked("text me")), "<text me is no longer read>")


NL = chr(10)


@pytest.mark.parametrize("reply", [
    "Built a bar-based estimate." + NL + NL + "Not included: tick data.",     # the line opens a paragraph of its own
    "Built a bar-based estimate." + NL + "Not included: tick data.",
    "Built a bar-based estimate. Not included: tick data",           # no closing stop
    "Built a bar-based estimate. Not included: tick data (e.g. bid and ask).",   # an abbreviation's stop
])
def test_FOLLOWUP_an_action_joins_the_lanes_line_wherever_it_sits(reply):
    got = cat.with_actions_line(reply, cat.actions_asked("alert me and text me"))
    assert got.count("Not included:") == 1, got
    assert got.endswith("tick data" + (" (e.g. bid and ask)" if "e.g." in reply else "") + "; " + _text_real() + "."), got
    assert got.startswith("Built a bar-based estimate.")


def test_FOLLOWUP_a_line_written_as_a_list_gets_one_more_item():
    reply = NL.join(["Built it.", "Not included:", "- tick data", "- the order book"])
    got = cat.with_actions_line(reply, cat.actions_asked("alert me and text me"))
    assert got == reply + NL + "- " + _text_real(), got


@pytest.mark.parametrize("head,items,after,want", [
    ("Built it.", ["1. tick data", "2. the order book"], [], "3. "),            # a numbered list
    ("Built it.", ["1) tick data"], ["", "It marks each cross."], "2) "),        # ... with a paragraph after it
    ("Built it.", ["* tick data"], ["", "It marks each cross."], "* "),
])
def test_FOLLOWUP_REVIEW_a_numbered_list_or_a_list_before_a_paragraph_gets_one_more_item(head, items, after, want):
    reply = NL.join([head, "Not included:"] + items + after)
    got = cat.with_actions_line(reply, cat.actions_asked("alert me and text me"))
    assert got.count("Not included:") == 1, got
    assert got == NL.join([head, "Not included:"] + items + [want + _text_real()] + after), got


def test_FOLLOWUP_a_reply_laid_out_in_lines_gets_the_line_on_a_line_of_its_own():
    got = cat.with_actions_line("Built it." + NL + "It marks each cross.", cat.actions_asked("text me"))
    assert got == "Built it." + NL + "It marks each cross." + NL + "Not included: " + _text_real() + ".", got
    # CONTROL: a one-line reply keeps the line after a space, as before
    assert cat.with_actions_line("Built it.", cat.actions_asked("text me")) == "Built it. Not included: " + _text_real() + "."


def test_FOLLOWUP_CONTROL_a_this_does_not_sentence_with_more_after_it_is_not_joined():
    reply = "Built. Not included: tick data. It marks each cross."
    got = cat.with_actions_line(reply, cat.actions_asked("text me"))
    assert got == reply + " Not included: " + _text_real() + ".", got
