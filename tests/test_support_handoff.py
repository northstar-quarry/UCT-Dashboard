"""
Release 5: from a report to a fix to "it is fixed" (the service, and the owner's side of it).

The owner taps "Send to developers" on a report. A coding session on the owner's PC reads a brief of it through
the machine door (tests/test_support_handoff_door.py), records the fix and marks it live. Only the owner's own
tap tells the reporter. Pinned here:

- the member's own first words as we say them back (own_words), the one-tap reply (fixed_line) and the masking
  of the reporter's name and address (mask), each as a table;
- who may move a hand-off from where to where (step), every row, with the sentence a refused call answers;
- "Send to developers" stores the hand-off, moves an open report to "Looking into it" and sends nothing;
- a member's words go into a brief ONLY with that member's stored AI yes (ruling R5-1): without it the owner
  must write a note, the drawer is told which case it is before the tap, and the brief says "withheld";
- an admin's own problem or idea is queued as it is filed and is never "waiting on us"; the smoke account's is
  not queued; a failure to queue never fails the report;
- "Tell the reporter": the reply closes the report as fixed, is always emailed, says Fixed, and stamps "told";
  closing with an empty box tells nobody and leaves the hand-off where it was, except on the owner's own report;
- the admin list and thread carry where the hand-off stands and never the stored JSON; a member gets a 403.

Every address here is made up (the m@local.dev style); no real name, address or credential.
"""

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import get_current_user
from api.services import ai_consent, auth_db, auth_service, email_service, support_handoff as handoff
from api.services.auth_db import get_connection
from api.services.auth_service import add_ticket_message, create_ticket, create_user

BASE = "https://dash.test"
ELLIPSIS = chr(0x2026)
T0 = datetime(2026, 12, 21, 15, 0, tzinfo=timezone.utc)          # a Monday, 10:00 in New York
LATER = T0 + timedelta(hours=2)
STAMP0, STAMP_LATER = "2026-12-21T15:00:00Z", "2026-12-21T17:00:00Z"

# What the admin drawer is given, key by key. Typed out here, never imported: a key added to the view must fail
# this file until somebody decides the drawer reads it.
VIEW_KEYS = {"state", "self", "round", "note", "pr", "commit", "report_open", "steps", "live_how", "live_why",
             "fixed_line", "member_words", "note_required", "words_line", "can"}
CAN_KEYS = {"send", "take_back", "tell", "close_self"}
STEP_LABELS = ["Sent to developers", "Picked up", "Fix merged", "Fix live", "Reporter told"]
INCLUDED_LINE = "Their words are included: this member has agreed to AI features."
WITHHELD_LINE = ("Their words are NOT included: this member has not agreed to AI features. "
                 "Write what the developers need to know.")
OWN_LINE = "Your words are included: this is your own report."
NOTE_REQUIRED = "Write what the developers need to know first. This member's words are not included."

# What the report panel sends. The board and one indicator carry the member's own name: a member names those.
CONTEXT = {
    "v": 1, "page": {"path": "/charts", "name": "Charts"},
    "symbol": "NVDA", "timeframe": "30", "indicators": ["EMA 9", "Pat RSI"], "board": "Pat morning board",
    "screen": {"w": 1920, "h": 1080, "dpr": 1.25, "touch": False}, "build": "assets/index-4f2a91c8.js",
    "trail": [{"path": "/screener", "at": 1766500000}],
    "failed": [{"path": "/api/bars/:id", "status": 500, "at": 1766500000}], "crash": False,
}
WORDS = "The 30 minute chart shows yesterday's bars"
FIXED_LINE = "Fixed: The 30 minute chart shows yesterday's bars. Tell us if it is still wrong."


# ── own_words, fixed_line, mask: pure ────────────────────────────────────────

@pytest.mark.parametrize("typed,said", [
    # a long line is cut at the last space inside the limit, and marked
    ("word " * 30, " ".join(["word"] * 24) + ELLIPSIS),
    # the limit falls exactly on a space: nothing is backed up
    ("a" * 120 + " and a tail", "a" * 120 + ELLIPSIS),
    # exactly at the limit: whole, and not marked
    ("b" * 120, "b" * 120),
    # no space in the last 40 characters: a hard cut
    ("c" * 200, "c" * 120 + ELLIPSIS),
    ("short " + "x" * 200, "short " + "x" * 114 + ELLIPSIS),
    # control characters are spaces, and spaces collapse
    ("The\tchart\x00  froze\x07 again", "The chart froze again"),
    # the punctuation at its end goes: the sentence it is put into ends with its own full stop
    ("It froze at the open!!! ", "It froze at the open"),
    ("Why does it lag?...", "Why does it lag"),
    # the first line only
    ("First line here\nsecond line", "First line here"),
    ("\n\n  Leading blank lines\r\nmore", "Leading blank lines"),
    ("Chart froze" + auth_router._DIAGNOSTICS_FENCE + "ua: TestBrowser/9.9", "Chart froze"),
    # nothing to say back
    ("", ""), (None, ""), ("   \n  ", ""), ("...\nreal words", ""),
])
def test_own_words_table(typed, said):
    assert handoff.own_words(typed) == said
    assert len(handoff.own_words(typed)) <= 121                          # 120 and the mark


def test_own_words_takes_another_limit():
    assert handoff.own_words("one two three four", limit=9) == "one two" + ELLIPSIS


def test_fixed_line_is_the_exact_sentence():
    assert handoff.fixed_line(WORDS, 1042) == FIXED_LINE
    assert handoff.fixed_line("the chart froze!\nand more below", 1042) == (
        "Fixed: the chart froze. Tell us if it is still wrong.")
    # Nothing to say back: it names the report.
    assert handoff.fixed_line("", 1042) == "Fixed: Report 1042. Tell us if it is still wrong."
    assert handoff.fixed_line("?!", 7) == "Fixed: Report 7. Tell us if it is still wrong."
    # Words that were cut end with the mark: no full stop after it.
    assert handoff.fixed_line("word " * 30, 1042) == (
        "Fixed: " + " ".join(["word"] * 24) + ELLIPSIS + " Tell us if it is still wrong.")
    for line in (handoff.fixed_line(WORDS, 1042), handoff.fixed_line("", 1042)):
        assert chr(0x2014) not in line and "ticket" not in line.lower()


@pytest.mark.parametrize("text,name,email,masked,count", [
    # 1. an address, anybody's
    ("write to someone.else@local.dev today", "Pat Member", "patm@local.dev", "write to (email) today", 1),
    # 2. the reporter's full name, in another capitalisation
    ("PAT MEMBER here, pat   member again", "Pat Member", "patm@local.dev", "(name) here, (name) again", 2),
    # 3. a part of the name, as a whole word, only in the capitalisation the member uses for it
    ("Pat says the pat of butter is for Patricia", "Pat Member", "patm@local.dev",
     "(name) says the pat of butter is for Patricia", 1),
    ("a member of the Member family", "Pat Member", "patm@local.dev", "a member of the (name) family", 1),
    # ...and a part shorter than three letters is not a name by itself
    ("Al went out. al bo stayed. Bo too.", "Al Bo", "x@local.dev", "Al went out. (name) stayed. Bo too.", 1),
    # 4. the first part of their address, when it has four or more characters, in any capitalisation
    ("PATM logged in, patmos did not", "Pat Member", "patm@local.dev", "(name) logged in, patmos did not", 1),
    ("pm logged in", "Pat Member", "pm@local.dev", "pm logged in", 0),
    # a count of everything that was masked (an address takes the punctuation that touches it: the pattern is
    # support_notices' own, which stops at a space)
    ("Pat Member (patm@local.dev, or patm) and Pat", "Pat Member", "patm@local.dev",
     "(name) (email) or (name)) and (name)", 4),
    # a display name that is an address is an address
    ("m@local.dev wrote this", "m@local.dev", "m@local.dev", "(email) wrote this", 1),
    # nothing to find, nothing to mask
    ("The chart froze at the open", "Pat Member", "patm@local.dev", "The chart froze at the open", 0),
    ("The chart froze", None, None, "The chart froze", 0),
    ("", "Pat Member", "patm@local.dev", "", 0), (None, "Pat Member", "patm@local.dev", "", 0),
])
def test_mask_table(text, name, email, masked, count):
    assert handoff.mask(text, name, email) == (masked, count)


# ── The rules: who may move a hand-off from where to where ───────────────────

def _at(state, own=False):
    """A hand-off standing at state, made by the calls that lead there (None for one never sent)."""
    if state == "none":
        return None
    h, _ = handoff.step(None, "send", T0, by="admin-1", note="Look at the chart", self_filed=own)
    if state == "queued":
        return h
    if state == "off":
        return handoff.step(h, "take_back", T0)[0]
    h, _ = handoff.step(h, "picked", T0, by="session one")
    if state == "picked":
        return h
    h, _ = handoff.step(h, "fixed", T0, pr=6301, commit="4f2a91c8d0")
    if state == "merged":
        return h
    h, _ = handoff.step(h, "live", T0, front="9c1d22aa01", server="77ab03c2e4", how="served")
    if state == "live":
        return h
    h, _ = handoff.step(h, "reply", T0, outcome="fixed", had_words=True)
    assert state == "told" and h["state"] == "told"
    return h


FIX = {"pr": 6400, "commit": "aa11bb22cc"}
SERVED = {"front": "0f0f0f0f0f", "server": "1e1e1e1e1e", "how": "by_hand", "why": "config only"}
TOLD_IN_WORDS = {"outcome": "fixed", "had_words": True}
CLOSED_SILENTLY = {"outcome": "fixed", "had_words": False}

# (from, the owner's own report, call, facts, to, moved). A sentence in "to" is the refusal, and moved is None.
TABLE = [
    # owner: send
    ("none", False, "send", {}, "queued", True), ("off", False, "send", {}, "queued", True),
    ("live", False, "send", {}, "queued", True), ("told", False, "send", {}, "queued", True),
    ("queued", False, "send", {}, "Already with the developers", None),
    ("picked", False, "send", {}, "Already with the developers", None),
    ("merged", False, "send", {}, "Already with the developers", None),
    # owner: take back
    ("queued", False, "take_back", {}, "off", True), ("picked", False, "take_back", {}, "off", True),
    ("merged", False, "take_back", {}, "A fix is already recorded", None),
    ("live", False, "take_back", {}, "A fix is already recorded", None),
    ("told", False, "take_back", {}, "A fix is already recorded", None),
    ("none", False, "take_back", {}, "Not with the developers", None),
    ("off", False, "take_back", {}, "Not with the developers", None),
    # door: picked
    ("queued", False, "picked", {"by": "session two"}, "picked", True),
    ("picked", False, "picked", {"by": "session two"}, "picked", False),
    ("merged", False, "picked", {}, "Not waiting to be picked up", None),
    ("live", False, "picked", {}, "Not waiting to be picked up", None),
    ("told", False, "picked", {}, "Not waiting to be picked up", None),
    ("off", False, "picked", {}, "Not waiting to be picked up", None),
    ("none", False, "picked", {}, "Not waiting to be picked up", None),
    # door: fixed
    ("queued", False, "fixed", FIX, "merged", True), ("picked", False, "fixed", FIX, "merged", True),
    ("merged", False, "fixed", FIX, "merged", False), ("told", False, "fixed", FIX, "told", False),
    ("live", False, "fixed", FIX, "Not open for a fix", None),
    ("off", False, "fixed", FIX, "Not open for a fix", None),
    ("none", False, "fixed", FIX, "Not open for a fix", None),
    # door: live
    ("merged", False, "live", SERVED, "live", True), ("live", False, "live", SERVED, "live", False),
    ("told", False, "live", SERVED, "told", False),
    ("queued", False, "live", SERVED, "No fix is recorded", None),
    ("picked", False, "live", SERVED, "No fix is recorded", None),
    ("off", False, "live", SERVED, "No fix is recorded", None),
    ("none", False, "live", SERVED, "No fix is recorded", None),
    # owner: a reply that closed the report as fixed, with words
    ("queued", False, "reply", TOLD_IN_WORDS, "told", True), ("picked", False, "reply", TOLD_IN_WORDS, "told", True),
    ("merged", False, "reply", TOLD_IN_WORDS, "told", True), ("live", False, "reply", TOLD_IN_WORDS, "told", True),
    ("none", False, "reply", TOLD_IN_WORDS, "none", False), ("off", False, "reply", TOLD_IN_WORDS, "off", False),
    ("told", False, "reply", TOLD_IN_WORDS, "told", False),
    # owner: closed as fixed with an empty box. A member was told nothing; the owner's own report has nobody to tell.
    ("queued", False, "reply", CLOSED_SILENTLY, "queued", False),
    ("live", False, "reply", CLOSED_SILENTLY, "live", False),
    ("queued", True, "reply", CLOSED_SILENTLY, "told", True), ("picked", True, "reply", CLOSED_SILENTLY, "told", True),
    ("merged", True, "reply", CLOSED_SILENTLY, "told", True), ("live", True, "reply", CLOSED_SILENTLY, "told", True),
    ("off", True, "reply", CLOSED_SILENTLY, "off", False),
    # owner: any other outcome, or none, tells nobody that it is fixed
    ("live", False, "reply", {"outcome": "answered", "had_words": True}, "live", False),
    ("live", False, "reply", {"outcome": None, "had_words": True}, "live", False),
    ("live", True, "reply", {"outcome": "answered", "had_words": False}, "live", False),
]


@pytest.mark.parametrize("start,own,call,facts,to,moved", TABLE)
def test_transition_table(start, own, call, facts, to, moved):
    before = _at(start, own)
    as_given = json.dumps(before, sort_keys=True)
    if moved is None:
        with pytest.raises(handoff.HandoffConflict) as refused:
            handoff.step(before, call, LATER, **facts)
        assert refused.value.sentence == to
    else:
        after, did_move = handoff.step(before, call, LATER, **facts)
        assert ((after or {}).get("state", "none"), did_move) == (to, moved)
        if after is not None:
            assert set(after) == set(_at("queued"))                      # the stored keys never grow or shrink
    assert json.dumps(before, sort_keys=True) == as_given                # pure: what it was given is as it was


def test_what_each_call_stores():
    sent = _at("queued")
    assert sent == {
        "v": 1, "state": "queued", "self": False, "queued_at": STAMP0, "queued_by": "admin-1",
        "note": "Look at the chart", "picked_at": None, "picked_by": "", "merged_at": None, "pr": None,
        "commit": None, "live_at": None, "live_front": None, "live_server": None, "live_how": None, "live_why": "",
        "told_at": None, "off_at": None, "rounds": []}
    picked, _ = handoff.step(sent, "picked", LATER, by="session two")
    assert (picked["picked_at"], picked["picked_by"]) == (STAMP_LATER, "session two")
    again, _ = handoff.step(picked, "picked", LATER + timedelta(hours=1), by="somebody else")
    assert again == picked                                               # a repeat changes nothing

    merged, _ = handoff.step(picked, "fixed", LATER, **FIX)
    assert (merged["pr"], merged["commit"], merged["merged_at"]) == (6400, "aa11bb22cc", STAMP_LATER)
    live, _ = handoff.step(merged, "live", LATER, **SERVED)
    assert (live["live_at"], live["live_front"], live["live_server"], live["live_how"], live["live_why"]) == (
        STAMP_LATER, "0f0f0f0f0f", "1e1e1e1e1e", "by_hand", "config only")
    repeat, _ = handoff.step(live, "live", LATER + timedelta(hours=1), front="2d2d2d2d2d", server=None, how="served")
    assert repeat == live                                                # what was served first is kept

    told, _ = handoff.step(live, "reply", LATER, **TOLD_IN_WORDS)
    assert (told["state"], told["told_at"]) == ("told", STAMP_LATER)
    # A fix recorded after the reporter was told: the facts are stored, and "told" stays.
    late_fix, _ = handoff.step(told, "fixed", LATER + timedelta(hours=3), pr=6500, commit="dd44ee55ff")
    assert (late_fix["state"], late_fix["pr"], late_fix["commit"]) == ("told", 6500, "dd44ee55ff")

    # Told before it was ever marked live (the owner closed their own report early): "live" stores what was
    # served once, and never again.
    early, _ = handoff.step(_at("queued", own=True), "reply", LATER, **CLOSED_SILENTLY)
    assert (early["state"], early["live_at"]) == ("told", None)
    served, moved = handoff.step(early, "live", LATER, **SERVED)
    assert (served["state"], served["live_at"], served["live_how"], moved) == ("told", STAMP_LATER, "by_hand", False)
    once, _ = handoff.step(served, "live", LATER + timedelta(hours=1), front=None, server=None, how="served")
    assert once == served

    # Sent again after a fix went live: the old round is kept, and the new one starts clean.
    second, _ = handoff.step(told, "send", LATER, by="admin-1", note="Still wrong on weekly")
    assert second["rounds"] == [{"pr": 6400, "commit": "aa11bb22cc", "queued_at": STAMP0, "live_at": STAMP_LATER,
                                 "told_at": STAMP_LATER}]
    assert {k: second[k] for k in ("state", "note", "pr", "commit", "picked_at", "merged_at", "live_at", "told_at")} == {
        "state": "queued", "note": "Still wrong on weekly", "pr": None, "commit": None, "picked_at": None,
        "merged_at": None, "live_at": None, "told_at": None}
    # Taken back and sent again: nothing was fixed, so no round is kept.
    resent, _ = handoff.step(_at("off"), "send", LATER, by="admin-1")
    assert (resent["rounds"], resent["off_at"], resent["queued_at"]) == ([], None, STAMP_LATER)
    with pytest.raises(ValueError):
        handoff.step(sent, "no such call")


def test_the_view_for_every_state():
    ticket = {"public_no": 1042, "status": "in_progress", "role": "member"}
    can = lambda state, own=False, status="in_progress": handoff.view(   # noqa: E731
        {**ticket, "status": status, "role": "admin" if own else "member"}, _at(state, own), WORDS)["can"]
    yes = lambda *names: {k: k in names for k in CAN_KEYS}                # noqa: E731
    assert can("none") == can("off") == yes("send")
    assert can("none", status="resolved") == yes("send")                 # a closed report can be sent (R5-2)
    assert can("queued") == can("picked") == yes("take_back")
    assert can("merged") == yes()
    assert can("live") == yes("send", "tell") and can("live", status="resolved") == yes("tell")
    assert can("told") == yes("send") and can("told", status="resolved") == yes()
    assert can("live", own=True) == yes("send", "close_self")
    assert can("none", own=True) == yes("send")

    live = handoff.view(ticket, _at("live"), WORDS)
    assert set(live) == VIEW_KEYS and set(live["can"]) == CAN_KEYS
    assert live == {
        "state": "live", "self": False, "round": 1, "note": "Look at the chart", "pr": 6301, "commit": "4f2a91c8d0",
        "report_open": True,
        "steps": [{"key": "queued", "label": "Sent to developers", "at": STAMP0},
                  {"key": "picked", "label": "Picked up", "at": STAMP0},
                  {"key": "merged", "label": "Fix merged", "at": STAMP0},
                  {"key": "live", "label": "Fix live", "at": STAMP0},
                  {"key": "told", "label": "Reporter told", "at": None}],
        "live_how": "served", "live_why": "", "fixed_line": FIXED_LINE,
        "member_words": "included", "note_required": False, "words_line": INCLUDED_LINE,
        "can": {"send": True, "take_back": False, "tell": True, "close_self": False}}
    # The commit is its first ten characters, whatever was stored.
    long_commit, _ = handoff.step(_at("picked"), "fixed", T0, pr=1, commit="4f2a91c8d0" + "ab" * 15)
    assert handoff.view(ticket, long_commit, WORDS)["commit"] == "4f2a91c8d0"
    # Never sent: a view all the same, so the drawer can say whose words would go before the tap.
    never = handoff.view(ticket, None, WORDS, words="withheld")
    assert (never["state"], never["round"], never["note"], never["pr"], never["commit"]) == ("none", 0, "", None, None)
    assert [s["label"] for s in never["steps"]] == STEP_LABELS and all(s["at"] is None for s in never["steps"])
    assert (never["member_words"], never["note_required"], never["words_line"]) == ("withheld", True, WITHHELD_LINE)
    # The owner's own report: nobody to tell, so no line, and the last step reads "Closed".
    own = handoff.view({**ticket, "role": "admin"}, _at("live", own=True), WORDS)
    assert (own["self"], own["fixed_line"], own["words_line"], own["steps"][-1]["label"]) == (True, "", OWN_LINE, "Closed")
    assert handoff.view(None, None) is None


# ── With a database ──────────────────────────────────────────────────────────

class Who:
    """Which account the test client is signed in as; switch with .as_(...)."""
    def __init__(self, **accounts):
        self.__dict__.update(accounts)
        self.current = accounts["member"]

    def as_(self, who):
        self.current = getattr(self, who)
        return self


def _sql(statement, args=()):
    conn = get_connection()
    try:
        conn.execute(statement, args)
        conn.commit()
    finally:
        conn.close()


def _one(statement, args=()):
    conn = get_connection()
    try:
        row = conn.execute(statement, args).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def _count(table, where="1 = 1", args=()):
    return _one(f"SELECT COUNT(*) AS n FROM {table} WHERE {where}", args)["n"]


def _status(ticket_id):
    row = _one("SELECT status, outcome FROM support_tickets WHERE id = ?", (ticket_id,))
    return row["status"], row["outcome"]


def _stored(ticket_id):
    """The hand-off as it is stored, parsed; None when there is none."""
    row = _one("SELECT handoff_json FROM report_context WHERE ticket_id = ?", (ticket_id,))
    return json.loads(row["handoff_json"]) if row and row["handoff_json"] else None


@pytest.fixture(autouse=True)
def fresh_rate_limits():
    from api.limiter import limiter
    limiter.reset()
    yield
    limiter.reset()


@pytest.fixture()
def env(tmp_path, monkeypatch, request):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    monkeypatch.setenv("CLIENT_ERRORS_DB_PATH", str(tmp_path / "client_errors.db"))
    monkeypatch.setenv("DASHBOARD_URL", BASE)
    from api.services import discord_notify, push_fanout
    emails, pings, pushes = [], [], []
    monkeypatch.setattr(auth_router, "send_support_reply_email",
                        lambda email, name, subject, text, url, **kw: emails.append(
                            dict(email=email, subject=subject, text=text, url=url, **kw)) or True)
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda embed, *a, **kw: pings.append(embed))
    monkeypatch.setattr(push_fanout, "dispatch",
                        lambda user_id, title, body, url=None, **kw: pushes.append((user_id, title, body, url)) or True)
    # Who has said yes to AI features. Tests marked ai_consent_real read the real store instead.
    agreed = set()
    if request.node.get_closest_marker("ai_consent_real"):
        ai_consent._reset_for_tests()
    else:
        monkeypatch.setattr(ai_consent, "has_consent", lambda user_id: user_id in agreed)
    member = create_user("m@local.dev", "pw12345", display_name="Pat Member")
    agreed.add(member["id"])
    quiet = create_user("m2@local.dev", "pw12345", display_name="Sam Other")       # has NOT agreed to AI features
    admin = {**create_user("admin@local.dev", "pw12345", display_name="Owner Person"), "role": "admin"}
    # The synthetic account automation signs in as: an admin like any other, known to the server by its id alone.
    smoke = {**create_user("smoke@local.dev", "pw12345"), "role": "admin"}
    _sql("UPDATE users SET role = 'admin' WHERE id IN (?, ?)", (admin["id"], smoke["id"]))
    monkeypatch.setenv("SMOKE_USER_ID", smoke["id"])
    who = Who(member=member, quiet=quiet, admin=admin, smoke=smoke)
    app.dependency_overrides[get_current_user] = lambda: who.current
    yield SimpleNamespace(client=TestClient(app), who=who, emails=emails, pings=pings, pushes=pushes, agreed=agreed)
    app.dependency_overrides.clear()


def _quiet(env):
    """Forget what was sent while the test was being set up."""
    env.emails.clear(), env.pings.clear(), env.pushes.clear()


def _report(env, who="member", message=WORDS, kind="problem", n=0):
    """who sends a report from the panel; the client is left signed in as the admin."""
    env.who.as_(who)
    r = env.client.post("/api/auth/reports", json={"kind": kind, "message": message,
                                                   "token": f"draft-words-{n:08d}", "context": CONTEXT})
    assert r.status_code == 200, r.text
    env.who.as_("admin")
    _quiet(env)
    return r.json()


def _to_live(no):
    handoff.mark_picked(no, "session one")
    handoff.mark_fixed(no, 6301, "4f2a91c8d0")
    return handoff.mark_live(no, "9c1d22aa01", "77ab03c2e4", "served")


def _send(env, ticket_id, **body):
    return env.client.post(f"/api/auth/admin/tickets/{ticket_id}/handoff", json=body)


def _view(env, ticket_id):
    return env.client.get(f"/api/auth/admin/tickets/{ticket_id}").json()["handoff"]


def test_send_moves_open_to_in_progress_and_sends_nothing(env, monkeypatch):
    report = _report(env)
    assert _status(report["id"]) == ("open", None) and _stored(report["id"]) is None
    added = []
    for module in (auth_service, auth_router):
        real = module.add_ticket_message
        monkeypatch.setattr(module, "add_ticket_message",
                            lambda *a, _real=real, **kw: added.append(a) or _real(*a, **kw))

    r = _send(env, report["id"], note="  Look at the  30 minute chart\r\nonly after the open  ")

    assert r.status_code == 200 and set(r.json()) == {"handoff"}
    view = r.json()["handoff"]
    assert set(view) == VIEW_KEYS
    assert (view["state"], view["round"], view["self"]) == ("queued", 1, False)
    assert view["note"] == "Look at the 30 minute chart\nonly after the open"       # line breaks kept, spaces tidied
    assert view["can"] == {"send": False, "take_back": True, "tell": False, "close_self": False}
    stored = _stored(report["id"])
    assert (stored["state"], stored["queued_by"], stored["self"], stored["rounds"]) == (
        "queued", env.who.admin["id"], False, [])
    assert stored["queued_at"] == view["steps"][0]["at"] and stored["queued_at"].endswith("Z")
    # The one thing the member can see: the report is being looked into.
    assert _status(report["id"]) == ("in_progress", None)
    mine = env.who.as_("member") and env.client.get("/api/auth/tickets").json()
    assert [t["status_word"] for t in mine] == ["Looking into it"]
    # Nothing was said to anybody: no message, no email, no push, no notice.
    assert added == [] and _count("ticket_messages", "ticket_id = ?", (report["id"],)) == 1
    assert env.emails == [] and env.pushes == [] and env.pings == []
    # The team's activity line carries the number and none of the member's words.
    line = _one("SELECT user_id, details FROM activity_log WHERE action = 'support_handoff_queued'")
    assert line == {"user_id": env.who.admin["id"], "details": "R-1001"}

    env.who.as_("admin")
    again = _send(env, report["id"], note="twice")
    assert (again.status_code, again.json()["detail"]) == (409, "Already with the developers")
    assert _stored(report["id"]) == stored and _count("activity_log", "action = 'support_handoff_queued'") == 1
    missing = _send(env, "no-such-report")
    assert (missing.status_code, missing.json()["detail"]) == (404, "Ticket not found")
    assert _send(env, report["id"], note="x" * 301).status_code == 400              # refused whole, never cut


def test_a_note_is_at_most_300_characters_and_a_body_is_optional(env):
    first, second, third = _report(env, n=1), _report(env, n=2), _report(env, n=3)
    long = _send(env, first["id"], note="x" * 301)
    assert (long.status_code, long.json()["detail"]) == (400, "The note must be 300 characters or fewer")
    assert _stored(first["id"]) is None and _status(first["id"]) == ("open", None)
    assert _send(env, first["id"], note=" " + "x" * 300 + " ").json()["handoff"]["note"] == "x" * 300   # after the trim
    # No body at all, and a body that is not an object: no note (this member's words are included).
    bare = env.client.post(f"/api/auth/admin/tickets/{second['id']}/handoff")
    assert (bare.status_code, bare.json()["handoff"]["note"]) == (200, "")
    odd = env.client.post(f"/api/auth/admin/tickets/{third['id']}/handoff", json=["not", "an", "object"])
    assert (odd.status_code, odd.json()["handoff"]["state"]) == (200, "queued")


def test_send_on_an_old_conversation_creates_its_context_row(env):
    # A conversation from before Release 2 has no context row: the hand-off's column lives in it.
    old = create_ticket(env.who.member["id"], "Chart froze", "It froze at the open", "bug")
    assert _one("SELECT 1 AS x FROM report_context WHERE ticket_id = ?", (old["id"],)) is None
    env.who.as_("admin")

    r = _send(env, old["id"])

    assert r.status_code == 200 and r.json()["handoff"]["state"] == "queued"
    row = _one("SELECT * FROM report_context WHERE ticket_id = ?", (old["id"],))
    assert json.loads(row["handoff_json"])["state"] == "queued"
    assert (row["client_json"], row["server_json"], row["page_path"], row["attachment_id"], row["payload_json"]) == (
        "{}", "{}", "", None, None)                                     # every other column is its default
    brief = handoff.brief(old["public_no"])
    assert (brief["words"], brief["context"], brief["has_picture"], brief["has_bar"]) == (
        "It froze at the open", None, False, False)
    # The "What was sent" fold of the drawer still reads it.
    assert env.client.get(f"/api/auth/admin/tickets/{old['id']}").status_code == 200


def test_send_again_after_told_keeps_the_old_round(env):
    report = _report(env)
    assert _send(env, report["id"]).status_code == 200
    _to_live(report["public_no"])
    told = env.client.post(f"/api/auth/admin/tickets/{report['id']}/reply", json={"message": FIXED_LINE, "outcome": "fixed"})
    assert told.status_code == 200 and _stored(report["id"])["state"] == "told"
    closed = _view(env, report["id"])
    assert (closed["state"], closed["report_open"], closed["can"]["send"]) == ("told", False, False)

    # The member says it is still wrong: the report is open again, and it can be sent again.
    env.who.as_("member")
    assert env.client.post(f"/api/auth/tickets/{report['id']}/messages", json={"message": "Still wrong on weekly"}).status_code == 200
    env.who.as_("admin")
    assert _view(env, report["id"])["can"]["send"] is True
    again = _send(env, report["id"], note="Weekly too")

    view = again.json()["handoff"]
    assert (again.status_code, view["state"], view["round"], view["pr"], view["commit"]) == (200, "queued", 2, None, None)
    assert [s["at"] is None for s in view["steps"]] == [False, True, True, True, True]
    stored = _stored(report["id"])
    assert len(stored["rounds"]) == 1
    old = stored["rounds"][0]
    assert set(old) == {"pr", "commit", "queued_at", "live_at", "told_at"}
    assert (old["pr"], old["commit"]) == (6301, "4f2a91c8d0") and old["live_at"] and old["told_at"]
    brief = handoff.brief(report["public_no"])
    assert brief["round"] == 2 and brief["note"] == "Weekly too"
    assert brief["previous"] == [{"pr": 6301, "commit": "4f2a91c8d0", "live_at": old["live_at"], "told_at": old["told_at"]}]
    assert [m["words"] for m in brief["later"]] == ["Still wrong on weekly"]


def test_take_back(env):
    report = _report(env)
    _send(env, report["id"], note="Look at the chart")

    r = env.client.delete(f"/api/auth/admin/tickets/{report['id']}/handoff")

    view = r.json()["handoff"]
    assert (r.status_code, view["state"], view["can"]) == (
        200, "off", {"send": True, "take_back": False, "tell": False, "close_self": False})
    assert _stored(report["id"])["off_at"] and _status(report["id"]) == ("in_progress", None)   # the status is left
    assert _one("SELECT details FROM activity_log WHERE action = 'support_handoff_taken_back'") == {"details": "R-1001"}
    assert handoff.brief(report["public_no"]) is None and handoff.briefs("open") == []          # the door lost it
    assert env.emails == [] and env.pings == [] and env.pushes == []

    twice = env.client.delete(f"/api/auth/admin/tickets/{report['id']}/handoff")
    assert (twice.status_code, twice.json()["detail"]) == (409, "Not with the developers")
    never = _report(env, n=1)
    unsent = env.client.delete(f"/api/auth/admin/tickets/{never['id']}/handoff")
    assert (unsent.status_code, unsent.json()["detail"]) == (409, "Not with the developers")
    missing = env.client.delete("/api/auth/admin/tickets/no-such-report/handoff")
    assert (missing.status_code, missing.json()["detail"]) == (404, "Ticket not found")
    # Picked up: it can still be taken back. A fix recorded: it cannot.
    _send(env, report["id"])
    handoff.mark_picked(report["public_no"])
    assert env.client.delete(f"/api/auth/admin/tickets/{report['id']}/handoff").json()["handoff"]["state"] == "off"
    _send(env, report["id"])
    handoff.mark_fixed(report["public_no"], 6301, "4f2a91c8d0")
    late = env.client.delete(f"/api/auth/admin/tickets/{report['id']}/handoff")
    assert (late.status_code, late.json()["detail"]) == (409, "A fix is already recorded")
    assert _stored(report["id"])["state"] == "merged"


# ── Whose words go to the developers (ruling R5-1) ───────────────────────────

def test_a_member_without_the_ai_yes_needs_a_note_and_the_drawer_is_told_first(env):
    said_no = _report(env, who="quiet", message="My Sam board lost its layout", n=1)
    said_yes = _report(env, who="member", n=2)

    # Before the tap, the drawer reads which case it is.
    before = _view(env, said_no["id"])
    assert (before["state"], before["member_words"], before["note_required"], before["words_line"]) == (
        "none", "withheld", True, WITHHELD_LINE)
    agreed = _view(env, said_yes["id"])
    assert (agreed["state"], agreed["member_words"], agreed["note_required"], agreed["words_line"]) == (
        "none", "included", False, INCLUDED_LINE)

    for body in ({}, {"note": ""}, {"note": "  \n\t "}, {"note": None}):
        refused = _send(env, said_no["id"], **body)
        assert (refused.status_code, refused.json()["detail"]) == (400, NOTE_REQUIRED), body
    assert _stored(said_no["id"]) is None and _status(said_no["id"]) == ("open", None)   # nothing was stored
    assert _count("activity_log", "action = 'support_handoff_queued'") == 0

    sent = _send(env, said_no["id"], note="The saved layout is dropped on reload")
    assert sent.status_code == 200
    view = sent.json()["handoff"]
    assert (view["state"], view["note"], view["member_words"], view["note_required"]) == (
        "queued", "The saved layout is dropped on reload", "withheld", True)
    # The member who agreed needs no note.
    assert _send(env, said_yes["id"]).json()["handoff"]["member_words"] == "included"


def test_a_brief_carries_a_members_words_only_with_their_ai_yes(env):
    report = _report(env, who="quiet", message="My Sam board lost its layout\nSam Other, m2@local.dev")
    add_ticket_message(report["id"], env.who.quiet["id"], "It happened again today", "user")
    assert _send(env, report["id"], note="The saved layout is dropped on reload").status_code == 200

    withheld = handoff.brief(report["public_no"])

    assert (withheld["member_words"], withheld["words"], withheld["later"]) == ("withheld", "", [])
    assert withheld["note"] == "The saved layout is dropped on reload"              # the owner's own words go
    ctx = withheld["context"]
    assert (ctx["board"], ctx["indicators"]) == ("", [])                             # a member names those
    assert (ctx["page"], ctx["symbol"], ctx["timeframe"]) == ({"path": "/charts", "name": "Charts"}, "NVDA", "30")
    assert withheld["warning"].startswith("PRIVATE. Report R-1001. The member's words are not in this brief")
    told = json.dumps(withheld)
    for theirs in ("lost its layout", "happened again", "Sam", "m2@local.dev", "Pat morning board", "Pat RSI"):
        assert theirs not in told, theirs

    # It is asked when the brief is READ: the member says yes, and the next read carries their words, masked.
    env.agreed.add(env.who.quiet["id"])
    included = handoff.brief(report["public_no"])
    assert included["member_words"] == "included"
    assert included["words"] == "My (name) board lost its layout\n(name), (email)"
    assert [m["words"] for m in included["later"]] == ["It happened again today"]
    assert (included["context"]["board"], included["context"]["indicators"]) == ("Pat morning board", ["EMA 9", "Pat RSI"])
    assert included["warning"].startswith("PRIVATE. Report R-1001. A member wrote the words below.")
    # ...and they turn AI features off again: the read after that withholds them.
    env.agreed.discard(env.who.quiet["id"])
    assert handoff.brief(report["public_no"])["words"] == ""


def test_an_admin_report_carries_its_own_words(env):
    # The owner has no AI yes on file here; the words are their own and they are the one sending them.
    own = _report(env, who="admin", message="The digest posts twice on Mondays")
    assert handoff.member_words(env.who.admin["id"]) == "withheld"       # asked without the role, his stored answer is no

    brief = handoff.brief(own["public_no"])

    assert (brief["self"], brief["member_words"], brief["words"], brief["note"]) == (
        True, "included", "The digest posts twice on Mondays", "")
    view = _view(env, own["id"])
    assert (view["member_words"], view["note_required"], view["words_line"]) == ("included", False, OWN_LINE)


@pytest.mark.ai_consent_real
def test_the_ai_yes_is_the_stored_one_and_any_doubt_withholds(env, monkeypatch):
    member = env.who.member["id"]
    report = _report(env)
    said = lambda: handoff.brief(report["public_no"])["member_words"]    # noqa: E731

    # Nothing on file: withheld, and the owner must write a note.
    assert handoff.member_words(member) == "withheld"
    assert _send(env, report["id"]).status_code == 400
    assert _send(env, report["id"], note="The chart shows the wrong day").status_code == 200
    assert said() == "withheld"

    ai_consent.set_consent(member, True)                                 # the member's own yes, as the app stores it
    assert said() == "included" and handoff.brief(report["public_no"])["words"] == WORDS
    ai_consent.set_consent(member, False)
    assert said() == "withheld"

    ai_consent.set_consent(member, True)
    _sql("UPDATE ai_consent SET version = '2025-01-01' WHERE user_id = ?", (member,))    # a yes to an older notice
    ai_consent._cache.clear()
    assert said() == "withheld"

    ai_consent.set_consent(member, True)
    assert said() == "included"
    monkeypatch.setattr(ai_consent, "get_state", lambda user_id: 1 / 0)  # the store cannot be read
    ai_consent._cache.clear()
    assert said() == "withheld" and handoff.member_words(None) == "withheld"


def test_the_brief_stops_before_the_support_forms_diagnostics(env):
    # The Support form puts a fenced block after the member's message; it carries the browser's user agent.
    assert handoff.DIAGNOSTICS_FENCE == auth_router._DIAGNOSTICS_FENCE
    typed = "The chart froze at the open" + auth_router._DIAGNOSTICS_FENCE + "ua: TestBrowser/9.9 (made up)\n" + chr(96) * 3
    t = create_ticket(env.who.member["id"], "The chart froze at the open", typed, "bug")
    env.who.as_("admin")
    assert _send(env, t["id"]).status_code == 200

    brief = handoff.brief(t["public_no"])

    assert brief["words"] == "The chart froze at the open"
    assert "TestBrowser" not in json.dumps(brief) and "diagnostics" not in json.dumps(brief)
    assert _view(env, t["id"])["fixed_line"] == "Fixed: The chart froze at the open. Tell us if it is still wrong."
    assert "TestBrowser" in _one("SELECT message FROM ticket_messages WHERE id = ?", (t["message_id"],))["message"]


# ── The owner's own reports ──────────────────────────────────────────────────

def test_an_admin_report_is_queued_at_once_and_never_waits(env):
    theirs = _report(env, who="member", n=1)
    own = _report(env, who="admin", message="The digest posts twice on Mondays", n=2)
    idea = _report(env, who="admin", message="Let me pin a report", kind="idea", n=3)
    asked = _report(env, who="admin", message="Where is the export button", kind="question", n=4)

    stored = _stored(own["id"])
    assert (stored["state"], stored["self"], stored["queued_by"], stored["note"]) == (
        "queued", True, env.who.admin["id"], "")
    assert _stored(idea["id"])["state"] == "queued"
    assert _stored(asked["id"]) is None and _stored(theirs["id"]) is None            # a question is not for the developers
    assert (_view(env, asked["id"])["self"], _view(env, asked["id"])["words_line"]) == (True, OWN_LINE)   # his, sent or not

    # Never waiting on us: not in the list's wait, not in the count, not in the digest.
    rows = {t["id"]: t for t in env.client.get("/api/auth/admin/tickets").json()}
    assert rows[theirs["id"]]["waiting_since"] is not None                           # control: a member's does wait
    assert rows[own["id"]]["waiting_since"] is None and rows[asked["id"]]["waiting_since"] is None
    assert [t["id"] for t in auth_service.get_waiting_tickets()] == [theirs["id"]]
    assert auth_service.get_ticket_stats()["waiting"] == 1
    from api.services import support_digest
    assert [i["id"] for i in support_digest.waiting_items()] == [theirs["id"]]
    # ...and still in the list, with its mark.
    assert (rows[own["id"]]["handoff_state"], rows[own["id"]]["handoff_self"]) == ("queued", True)
    assert rows[own["id"]]["handoff_at"] == stored["queued_at"]


def test_the_smoke_account_queues_nothing(env):
    robot = _report(env, who="smoke", message="Smoke run report, please ignore")
    assert _stored(robot["id"]) is None and _status(robot["id"]) == ("open", None)
    assert env.client.get("/api/auth/admin/tickets").json()[0]["handoff_state"] is None
    assert _stored(_report(env, who="admin", n=1)["id"])["state"] == "queued"        # control: a real admin's is


def test_a_queue_failure_does_not_fail_the_report(env, monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("the hand-off store is away")
    monkeypatch.setattr(handoff, "queue", broken)
    env.who.as_("admin")

    r = env.client.post("/api/auth/reports", json={"kind": "problem", "message": "The digest posts twice",
                                                   "token": "draft-words-00000009", "context": CONTEXT})

    assert r.status_code == 200 and r.json()["created"] is True and r.json()["public_no"] == 1001
    assert _stored(r.json()["id"]) is None and _count("support_tickets") == 1


# ── "Tell the reporter" ──────────────────────────────────────────────────────

def test_tell_the_reporter_closes_as_fixed_emails_and_stamps_told(env):
    report = _report(env)
    _send(env, report["id"])
    _to_live(report["public_no"])
    live = _view(env, report["id"])
    assert (live["state"], live["fixed_line"], live["can"]["tell"]) == ("live", FIXED_LINE, True)

    r = env.client.post(f"/api/auth/admin/tickets/{report['id']}/reply",
                        json={"message": live["fixed_line"], "outcome": "fixed"})

    assert r.status_code == 200 and _status(report["id"]) == ("resolved", "fixed")
    assert _one("SELECT message FROM ticket_messages WHERE ticket_id = ? AND sender_role = 'admin'",
                (report["id"],)) == {"message": FIXED_LINE}                           # the member reads it in the thread
    assert env.emails == [{"email": "m@local.dev", "subject": WORDS, "text": FIXED_LINE,
                           "url": f"{auth_router.DASHBOARD_URL}/support?t={report['id']}", "label": "Report 1001",
                           "fixed": True}]
    stored = _stored(report["id"])
    assert stored["state"] == "told" and stored["told_at"].endswith("Z")
    view = _view(env, report["id"])
    assert (view["state"], view["steps"][-1], view["can"]) == (
        "told", {"key": "told", "label": "Reporter told", "at": stored["told_at"]},
        {"send": False, "take_back": False, "tell": False, "close_self": False})
    env.who.as_("member")
    assert [t["status_word"] for t in env.client.get("/api/auth/tickets").json()] == ["Fixed"]
    assert env.pings == [] and env.pushes == []
    assert handoff.brief(report["public_no"]) is None                                 # the door is done with it


def test_the_fixed_email_ignores_the_quiet_window_and_says_fixed(env, monkeypatch):
    report = _report(env)
    _send(env, report["id"])
    _to_live(report["public_no"])
    reply = lambda **body: env.client.post(f"/api/auth/admin/tickets/{report['id']}/reply", json=body)   # noqa: E731

    assert reply(message="On it.").status_code == 200
    assert reply(message="Still on it.").status_code == 200              # inside ten minutes of our last reply
    assert [m["text"] for m in env.emails] == ["On it."]                 # control: the quiet window is real
    assert "fixed" not in env.emails[0]                                  # an ordinary reply is not called fixed
    assert reply(message=FIXED_LINE, outcome="fixed").status_code == 200

    assert [m["text"] for m in env.emails] == ["On it.", FIXED_LINE]
    assert (env.emails[1]["fixed"], env.emails[1]["label"]) == (True, "Report 1001")
    assert _stored(report["id"])["state"] == "told"

    # What that email says.
    captured = {}
    monkeypatch.setattr(email_service, "send_email",
                        lambda to, subject, html: captured.update(to=to, subject=subject, html=html) or True)
    email_service.send_support_reply_email("m@local.dev", "Pat", WORDS, "Fixed: <b>bold</b> claim. Tell us if it is still wrong.",
                                           "https://dash.test/support?t=abc", label="Report 1042", fixed=True)
    assert (captured["to"], captured["subject"]) == ("m@local.dev", "Fixed: Report 1042")
    assert ">Your report is fixed</h1>" in captured["html"] and "we replied" not in captured["html"]
    assert "Fixed: &lt;b&gt;bold&lt;/b&gt; claim. Tell us if it is still wrong." in captured["html"]   # escaped, as ever
    assert "https://dash.test/support?t=abc" in captured["html"] and "Open the conversation" in captured["html"]
    assert chr(0x2014) not in captured["subject"]
    email_service.send_support_reply_email("m@local.dev", "Pat", WORDS, "Hello.", "https://dash.test/s", label="Report 1042")
    assert captured["subject"] == f"Re: Report 1042: {WORDS}" and ">Report 1042: we replied</h1>" in captured["html"]
    email_service.send_support_reply_email("m@local.dev", "Pat", WORDS, "Hello.", "https://dash.test/s", fixed=True)
    assert captured["subject"] == "Fixed: your report"                   # a row no migration numbered


def test_fixed_without_words_tells_nobody_and_leaves_the_handoff(env):
    report = _report(env)
    _send(env, report["id"])
    _to_live(report["public_no"])

    r = env.client.post(f"/api/auth/admin/tickets/{report['id']}/reply", json={"message": "", "outcome": "fixed"})

    assert r.json() == {"ok": True, "status": "resolved", "outcome": "fixed"}
    assert env.emails == [] and _count("ticket_messages", "ticket_id = ?", (report["id"],)) == 1
    stored = _stored(report["id"])
    assert (stored["state"], stored["told_at"]) == ("live", None)                    # nobody was told
    view = _view(env, report["id"])
    assert (view["state"], view["report_open"], view["can"]["tell"]) == ("live", False, True)
    assert [i["id"] for i in handoff.digest_rows()["live_untold"]] == [report["id"]]  # the digest keeps saying so

    # The status door closes without a word too.
    assert env.client.post(f"/api/auth/admin/tickets/{report['id']}/status", json={"status": "open"}).status_code == 200
    closed = env.client.post(f"/api/auth/admin/tickets/{report['id']}/status", json={"status": "resolved", "outcome": "fixed"})
    assert closed.status_code == 200 and _status(report["id"]) == ("resolved", "fixed")
    assert _stored(report["id"])["state"] == "live" and env.emails == []
    # A reply with words that does not close it as fixed tells nobody it is fixed either.
    env.client.post(f"/api/auth/admin/tickets/{report['id']}/reply", json={"message": "Looking at it again.", "outcome": "answered"})
    assert _stored(report["id"])["state"] == "live"


def test_his_own_report_closes_without_an_email(env):
    own = _report(env, who="admin", message="The digest posts twice on Mondays", n=1)
    _to_live(own["public_no"])
    view = _view(env, own["id"])
    assert (view["self"], view["fixed_line"], view["steps"][-1]["label"]) == (True, "", "Closed")
    assert view["can"] == {"send": True, "take_back": False, "tell": False, "close_self": True}

    r = env.client.post(f"/api/auth/admin/tickets/{own['id']}/reply", json={"message": "", "outcome": "fixed"})

    assert r.json() == {"ok": True, "status": "resolved", "outcome": "fixed"}
    stored = _stored(own["id"])
    assert stored["state"] == "told" and stored["told_at"]
    assert env.emails == [] and env.pings == [] and env.pushes == []
    assert _count("ticket_messages", "ticket_id = ?", (own["id"],)) == 1             # no message either
    assert _view(env, own["id"])["steps"][-1] == {"key": "told", "label": "Closed", "at": stored["told_at"]}

    # The status door does the same for his own report, at any point after it was sent.
    second = _report(env, who="admin", message="The export button is missing", n=2)
    assert _stored(second["id"])["state"] == "queued"
    closed = env.client.post(f"/api/auth/admin/tickets/{second['id']}/status", json={"status": "resolved", "outcome": "fixed"})
    assert closed.status_code == 200 and _stored(second["id"])["state"] == "told"
    # Closing it another way tells nothing about a fix.
    third = _report(env, who="admin", message="The filter chip is cut off", n=3)
    env.client.post(f"/api/auth/admin/tickets/{third['id']}/status", json={"status": "resolved"})
    assert _stored(third["id"])["state"] == "queued" and env.emails == []


# ── What the admin's pages are given ─────────────────────────────────────────

def test_admin_list_and_thread_carry_the_state_and_never_the_raw_json(env):
    sent, never = _report(env, n=1), _report(env, n=2)
    _send(env, sent["id"], note="Look at the chart")
    stored = _stored(sent["id"])

    listed = env.client.get("/api/auth/admin/tickets")
    rows = {t["id"]: t for t in listed.json()}
    assert {k: rows[sent["id"]][k] for k in ("handoff_state", "handoff_at", "handoff_self")} == {
        "handoff_state": "queued", "handoff_at": stored["queued_at"], "handoff_self": False}
    assert {k: rows[never["id"]][k] for k in ("handoff_state", "handoff_at", "handoff_self")} == {
        "handoff_state": None, "handoff_at": None, "handoff_self": False}
    by_number = env.client.get("/api/auth/admin/tickets", params={"no": sent["public_no"]})
    assert [(t["id"], t["handoff_state"]) for t in by_number.json()] == [(sent["id"], "queued")]
    handoff.mark_picked(sent["public_no"], "session one")
    picked = env.client.get("/api/auth/admin/tickets").json()
    assert {t["id"]: (t["handoff_state"], t["handoff_at"]) for t in picked}[sent["id"]] == (
        "picked", _stored(sent["id"])["picked_at"])                                   # the stamp of the state it is in

    thread = env.client.get(f"/api/auth/admin/tickets/{sent['id']}")
    view = thread.json()["handoff"]
    assert set(view) == VIEW_KEYS and set(view["can"]) == CAN_KEYS
    assert (view["state"], view["note"], [s["label"] for s in view["steps"]]) == ("picked", "Look at the chart", STEP_LABELS)
    unsent = _view(env, never["id"])
    assert (unsent["state"], unsent["round"], unsent["can"]["send"]) == ("none", 0, True)
    assert all(step["at"] is None for step in unsent["steps"])

    # The stored value never leaves: not its column, not the keys only it has.
    for text in (listed.text, by_number.text, thread.text):
        for raw in ("handoff_json", "queued_by", "picked_by", "live_front", "live_server", "rounds"):
            assert raw not in text, raw
    assert "queued_by" in _one("SELECT handoff_json FROM report_context WHERE ticket_id = ?", (sent["id"],))["handoff_json"]

    # A stored value nobody can read is no hand-off, and never takes the inbox down.
    _sql("UPDATE report_context SET handoff_json = 'not json' WHERE ticket_id = ?", (never["id"],))
    _sql("UPDATE report_context SET handoff_json = ? WHERE ticket_id = ?", ('{"state": "sideways"}', sent["id"]))
    again = env.client.get("/api/auth/admin/tickets")
    assert again.status_code == 200 and {t["handoff_state"] for t in again.json()} == {None}
    assert _view(env, never["id"])["state"] == "none" and _view(env, sent["id"])["state"] == "none"


def test_the_list_survives_a_hand_off_store_that_cannot_be_read(env, monkeypatch):
    report = _report(env)

    def away():
        raise RuntimeError("the hand-off store is away")
    monkeypatch.setattr(handoff, "list_marks", away)
    monkeypatch.setattr(handoff, "view_for", lambda ticket_id: away())

    rows = env.client.get("/api/auth/admin/tickets")
    assert rows.status_code == 200
    assert [(t["id"], t["handoff_state"], t["handoff_at"], t["handoff_self"]) for t in rows.json()] == [
        (report["id"], None, None, False)]
    thread = env.client.get(f"/api/auth/admin/tickets/{report['id']}")
    assert thread.status_code == 200 and thread.json()["handoff"] is None


def test_handoff_routes_refuse_a_member(env):
    report = _report(env)
    for who in ("member", "quiet"):                                      # the reporter, and anybody else
        env.who.as_(who)
        sent = env.client.post(f"/api/auth/admin/tickets/{report['id']}/handoff", json={"note": "mine"})
        taken = env.client.delete(f"/api/auth/admin/tickets/{report['id']}/handoff")
        assert (sent.status_code, taken.status_code) == (403, 403)
        assert sent.json() == taken.json() == {"detail": "Admin access required"}
    assert _stored(report["id"]) is None and _status(report["id"]) == ("open", None)
    assert _count("activity_log", "action LIKE 'support_handoff%'") == 0
    env.who.as_("admin")
    assert env.client.post(f"/api/auth/admin/tickets/{report['id']}/handoff", json={}).status_code == 200   # control


def test_his_own_report_is_his_however_it_is_sent(env):
    # Filed from the panel: the admin room's usual new-report notice, and nothing to anybody else.
    env.who.as_("admin")
    filed = env.client.post("/api/auth/reports", json={"kind": "problem", "message": "The digest posts twice on Mondays",
                                                       "token": "draft-words-00000001", "context": CONTEXT})
    assert filed.status_code == 200 and _stored(filed.json()["id"])["self"] is True
    assert env.emails == [] and env.pushes == [] and len(env.pings) == 1
    own = filed.json()
    _to_live(own["public_no"])
    handoff.note_reply(own["id"], "fixed", False)                        # he closed it
    _quiet(env)

    # Sent again from the drawer, where nobody says whose it is: still his, no note asked for, his words go.
    again = _send(env, own["id"])
    assert again.status_code == 200
    view = again.json()["handoff"]
    assert (view["state"], view["round"], view["self"], view["words_line"]) == ("queued", 2, True, OWN_LINE)
    assert _stored(own["id"])["self"] is True
    brief = handoff.brief(own["public_no"])
    assert (brief["self"], brief["member_words"], brief["words"]) == (True, "included", "The digest posts twice on Mondays")
    assert env.emails == [] and env.pushes == [] and env.pings == []
