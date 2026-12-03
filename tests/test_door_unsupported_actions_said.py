"""⭐⭐ (2026-12-03, sealed hidden set) AN ACTION UCT CANNOT TAKE IS SAID, NEVER MET WITH SILENCE.

Paraphrased from the run's grade (the request text is not copied here): the member asked for an alert condition AND for
UCT to text them at the phone number on their profile. The door built the alert condition right, and the reply never
said the text was not sent. An earlier run had said so. Silence about a part that is not done reads as done.

What is true today, read from the code (each held below):
  * an indicator alert reaches the member in the app (the alert bell), by email to the account's own address, by web
    push where it is on, and as the browser's notification of the in-app record (`alert_taxonomy/channels.py`);
  * there is no sender for a text message, a phone call or another messenger; a member's own alert sends no Discord
    message; the `users` table holds no phone number; nothing an indicator runs places an order or writes a file.

Now (`data_catalogue.IMPOSSIBLE_ACTIONS`, `actions_asked`, `with_actions_line`; the door's `with_actions_said`): when the
member's words ask for one of those actions and a lane BUILDS (patch, script, js), the reply carries "This does not:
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
TEXT_LINE = "This does not: send a text message or make a phone call"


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
]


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
]


@pytest.mark.parametrize("words", CONTROLS)
def test_CONTROL_words_that_ask_for_no_such_action(words):
    assert ids(words) == []


# ── the line is true, read from the code ────────────────────────────────────────────────────────────────────────────

def test_TRUTH_email_push_and_browser_notifications_ARE_alert_channels_so_they_are_never_declined():
    kinds = set(channels.REGISTRY)
    assert {"in_app", "email", "push", "browser"} <= kinds
    for words in ("email me on the cross", "notify me", "alert me", "send me a push notification"):
        assert ids(words) == []
    for _fid, _rx, real, _said in cat.IMPOSSIBLE_ACTIONS:     # no line declines a channel UCT has
        declined = real.split(" (")[0]
        assert not re.search(r"\b(?:e-?mail|push|notif\w*|bell)\b", declined, re.I), real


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
    assert "alert bell" in got and "email or browser notifications" in got
    assert cat.with_actions_line(got, cat.actions_asked("text me when it crosses")) == got      # never said twice


def test_a_reply_that_already_says_the_text_is_not_sent_stands_as_written():
    said = "Built the alert. UCT can't send SMS, so it shows in your alert bell."
    assert cat.with_actions_line(said, cat.actions_asked("text me when it crosses")) == said


def test_a_reply_that_says_ANOTHER_part_is_not_done_still_gets_the_line():
    said = "Built the alert; it does not repaint."
    assert TEXT_LINE in cat.with_actions_line(said, cat.actions_asked("text me when it crosses"))


def test_the_line_is_one_this_does_not_line_whose_items_the_held_data_gate_keeps():
    got = cat.with_actions_line("Built.", cat.actions_asked("text me, use my profile, and place an order"))
    assert got.count("This does not:") == 1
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
    assert r["reply"].startswith("Alerts you when price closes above the 20 EMA. " + TEXT_LINE), r["reply"]
    assert "read your profile or contact details" in r["reply"] and "no phone number" in r["reply"]
    assert r["envelope"]["reply"] == r["reply"]


def test_AT_THE_DOOR_CONTROL_an_alert_with_a_text_label_carries_no_line(conv, clean_env, model):
    client = model([emits(alert_build(reply="Alerts you on the close above, with a text label."))])
    r = conv.converse("alert me when price closes above the 20 EMA and add a text label", user_id="u1",
                      view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))
    assert "This does not" not in r["reply"], r["reply"]


def test_AT_THE_DOOR_the_script_lane_build_says_it_too(conv, clean_env, model, monkeypatch):
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: False)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: dict(SCRIPT_BUILT))
    model([])
    words = "write a pine script that alerts when RSI crosses 70 and sends me a text"
    assert sc.wants_script(words)
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=DAILY, accepts=["script", "note.by"])
    assert r["ok"] is True and r["turn"] == "script", json.dumps({k: r.get(k) for k in ("gate", "reason")})
    assert r["reply"].startswith(SCRIPT_BUILT["reply"] + " " + TEXT_LINE), r["reply"]
