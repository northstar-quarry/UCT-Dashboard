"""Web's Sentry before_send: credentials in URLs never leave the process.

Covers the existing sensitive webhook route (TERM-086 inbound alerts) and the
Trade Exchange receiver's own scrubber, and proves unrelated error data is kept.
"""
from __future__ import annotations

import ast
import copy
import json
import pathlib

from urllib.parse import parse_qsl

import pytest
import sentry_sdk
from sentry_sdk.transport import Transport

from api import logging_redaction as lr
from api import sentry_redaction as sr
from tests.support.txn_fakes import load_receiver

REPO = pathlib.Path(__file__).resolve().parents[1]
HOOK_SECRET = "iah_" + "S" * 40
TXN_SECRET = "txn_" + "T" * 43


def _event():
    return {
        "request": {"url": f"https://uctintelligence.com/api/inbound-alerts/hook/{HOOK_SECRET}",
                    "query_string": "token=abc123&page=2&Signature=zz",
                    "method": "POST", "headers": {"Referer": f"https://x/api/inbound-alerts/hook/{HOOK_SECRET}",
                                                  "User-Agent": "TradingView"}},
        "transaction": f"/api/inbound-alerts/hook/{HOOK_SECRET}",
        "breadcrumbs": {"values": [{"category": "httplib",
                                    "data": {"url": f"http://x/api/inbound-alerts/hook/{HOOK_SECRET}?a=1"}}]},
        "exception": {"values": [{"type": "ValueError", "value": f"bad at /api/inbound-alerts/hook/{HOOK_SECRET}",
                                  "stacktrace": {"frames": [{"filename": "api/routers/inbound_alerts.py",
                                                             "lineno": 140, "function": "receive_alert"}]}}]},
        "spans": [{"description": f"POST /api/inbound-alerts/hook/{HOOK_SECRET}"}],
        "tags": {"route": "inbound-alerts"},
        "level": "error",
    }


def test_the_inbound_alerts_hook_secret_is_redacted_everywhere_it_appears():
    out = sr.before_send(_event())
    blob = json.dumps(out)
    assert HOOK_SECRET not in blob and "abc123" not in blob and "zz" not in blob
    assert out["request"]["url"].endswith("/api/inbound-alerts/hook/" + lr.PATH_REDACTION)
    assert "page=2" in out["request"]["query_string"]


def test_unrelated_error_data_is_preserved():
    ev = _event()
    out = sr.before_send(copy.deepcopy(ev))
    assert out["tags"] == ev["tags"] and out["level"] == "error"
    assert out["exception"]["values"][0]["type"] == "ValueError"
    assert out["exception"]["values"][0]["stacktrace"] == ev["exception"]["values"][0]["stacktrace"]
    assert out["request"]["method"] == "POST"
    assert out["request"]["headers"]["User-Agent"] == "TradingView"
    plain = {"request": {"url": "https://uctintelligence.com/api/bars/NVDA?tf=D&bars=600"},
             "message": "ordinary failure"}
    assert sr.before_send(copy.deepcopy(plain)) == plain


def test_transactions_are_scrubbed_too():
    out = sr.before_send_transaction({"transaction": f"/api/inbound-alerts/hook/{HOOK_SECRET}",
                                      "spans": [{"description": f"GET /x?token={HOOK_SECRET}"}]})
    assert HOOK_SECRET not in json.dumps(out)


def test_redaction_failure_drops_url_fields_rather_than_leaking(monkeypatch):
    monkeypatch.setattr(sr, "_walk", lambda _o: (_ for _ in ()).throw(RuntimeError("boom")))
    out = sr.before_send(_event())
    assert "url" not in out["request"] and "spans" not in out
    assert out["level"] == "error"


def test_the_path_list_is_the_logging_backstop_list_not_a_second_copy():
    src = (REPO / "api" / "sentry_redaction.py").read_text(encoding="utf-8")
    assert "from api.logging_redaction import PATH_REDACTION, REDACTED_PATH_PREFIXES" in src
    assert "/api/inbound-alerts/hook/" not in src.split('"""', 2)[2]


def test_main_wires_both_hooks_into_sentry_init():
    tree = ast.parse((REPO / "api" / "main.py").read_text(encoding="utf-8"))
    inits = [n for n in ast.walk(tree) if isinstance(n, ast.Call)
             and isinstance(n.func, ast.Attribute) and n.func.attr == "init"
             and isinstance(n.func.value, ast.Name) and n.func.value.id == "sentry_sdk"]
    assert len(inits) == 1
    kws = {k.arg: ast.unparse(k.value) for k in inits[0].keywords}
    assert kws["before_send"] == "_sentry_redaction.before_send"
    assert kws["before_send_transaction"] == "_sentry_redaction.before_send_transaction"


# ── What people type never rides along (Release 6 review, finding 3) ─────────
#
# The SDK attaches the request body to error events and to transaction samples. On the doors below that body
# is what a person typed (a Discord /report, a support report, a conversation), so it is dropped there, with
# the cookies, and kept everywhere else.

TYPED = "The orange fox chart froze when I pressed the purple button"
NICK = "Pat in the trading room"
TYPED_DOORS = ["/api/discord/interactions", "/api/auth/reports", "/api/auth/tickets", "/api/auth/tickets/t-1/messages",
               "/api/auth/feedback", "/api/auth/admin/tickets/t-1/reply", "/api/auth/admin/feedback/f-1/reply"]


def _typed_event(path, host="https://uctintelligence.com"):
    return {"request": {"url": f"{host}{path}", "method": "POST",
                        "data": {"type": 5, "member": {"nick": NICK}, "data": {"components": [{"value": TYPED}]}},
                        "cookies": {"uct_session": "a-made-up-cookie"},
                        "headers": {"User-Agent": "Discord-Interactions/1.0"}},
            "transaction": path, "level": "error", "tags": {"route": "typed"}}


@pytest.mark.parametrize("hook", ["before_send", "before_send_transaction"])
@pytest.mark.parametrize("path", TYPED_DOORS)
def test_what_a_person_typed_never_leaves_with_an_event(hook, path):
    out = getattr(sr, hook)(_typed_event(path))
    blob = json.dumps(out)
    seen = {"the body": "data" in out["request"], "the cookies": "cookies" in out["request"],
            "the words or the name": TYPED in blob or NICK in blob,
            "the rest": (out["request"]["url"], out["request"]["method"], out["request"]["headers"], out["transaction"],
                         out["level"], out["tags"])}
    assert seen == {"the body": False, "the cookies": False, "the words or the name": False,
                    "the rest": (f"https://uctintelligence.com{path}", "POST", {"User-Agent": "Discord-Interactions/1.0"},
                                 path, "error", {"route": "typed"})}


@pytest.mark.parametrize("hook", ["before_send", "before_send_transaction"])
@pytest.mark.parametrize("path", ["/api/bars/NVDA", "/api/discord/interactions-log", "/api/auth/reportsx",
                                  "/api/auth/preferences", "/x/api/auth/reports"])
def test_a_path_nobody_types_into_keeps_its_body(hook, path):
    """The control: only the named doors lose their body, and a path that merely starts the same way is not one."""
    event = _typed_event(path)
    assert getattr(sr, hook)(copy.deepcopy(event)) == event


def test_the_typed_doors_are_one_short_list_and_a_query_does_not_hide_a_door():
    assert getattr(sr, "TYPED_BODY_PATHS", None) == (
        "/api/discord/interactions", "/api/auth/reports", "/api/auth/tickets", "/api/auth/feedback",
        "/api/auth/admin/tickets", "/api/auth/admin/feedback")
    with_query = sr.before_send(_typed_event("/api/auth/reports?from=menu"))
    no_address = _typed_event("/api/discord/interactions")
    del no_address["request"]["url"]                                       # the route's name still says which door
    seen = {"with a query": "data" in with_query["request"], "named by the route": "data" in sr.before_send(no_address)["request"]}
    assert seen == {"with a query": False, "named by the route": False}


def test_a_failure_while_looking_at_the_path_drops_the_body(monkeypatch):
    def boom(_event):
        raise RuntimeError("boom")
    monkeypatch.setattr(sr, "_typed_door", boom, raising=False)
    out = sr.before_send(_typed_event("/api/bars/NVDA"))
    assert ("data" in out["request"], "cookies" in out["request"], out["level"]) == (False, False, "error")


# ── What somebody searched for never rides along (2026-12-26 review) ─────────
#
# The owner's inbox search is GET /api/auth/admin/tickets?limit=200&q=<words>, and the words are a member's
# email address or a phrase from a message. On that door the value of q leaves everything an event carries;
# q on any other path is left as it was.

SEARCH_DOOR = "/api/auth/admin/tickets"
SEARCHED = "sam.member@local.dev"
SEARCHED_SENT = "sam.member%40local.dev"                 # the same words, the way a browser puts them in an address
HOST = "https://uctintelligence.com"


def _search_event(path=SEARCH_DOOR, query=f"limit=200&q={SEARCHED}"):
    """An event the way the SDK builds one for a GET: the address without its query, the query string decoded.
    The whole address is also put where a span, a breadcrumb or a header could carry it."""
    whole = f"{HOST}{path}?limit=200&q={SEARCHED_SENT}"
    return {"request": {"url": f"{HOST}{path}", "query_string": query, "method": "GET",
                        "headers": {"Referer": whole, "User-Agent": "Mozilla/5.0"}},
            "transaction": path,
            "spans": [{"description": f"GET {path}?limit=200&q={SEARCHED_SENT}", "data": {"url": whole}}],
            "breadcrumbs": {"values": [{"category": "uvicorn.access",
                                        "message": f'10.0.0.7:50000 - "GET {path}?limit=200&q={SEARCHED_SENT} HTTP/1.1" 200',
                                        "data": {"url": whole}}]},
            "level": "error", "tags": {"route": "inbox"}}


@pytest.mark.parametrize("hook", ["before_send", "before_send_transaction"])
def test_what_was_searched_for_never_leaves_with_an_event(hook):
    out = getattr(sr, hook)(_search_event())
    blob = json.dumps(out)
    for part in (SEARCHED, SEARCHED_SENT, "sam.member", "local.dev"):
        assert part not in blob, part
    # What is left still says which door it was, and what else was asked for.
    gone = lr.PATH_REDACTION
    assert parse_qsl(out["request"]["query_string"]) == [("limit", "200"), ("q", gone)]
    assert out["request"]["headers"] == {"Referer": f"{HOST}{SEARCH_DOOR}?limit=200&q={gone}", "User-Agent": "Mozilla/5.0"}
    assert out["spans"] == [{"description": f"GET {SEARCH_DOOR}?limit=200&q={gone}",
                             "data": {"url": f"{HOST}{SEARCH_DOOR}?limit=200&q={gone}"}}]
    assert out["breadcrumbs"]["values"][0]["message"].startswith(f'10.0.0.7:50000 - "GET {SEARCH_DOOR}?limit=200&q={gone}')
    assert (out["request"]["url"], out["request"]["method"], out["transaction"], out["level"], out["tags"]) == (
        f"{HOST}{SEARCH_DOOR}", "GET", SEARCH_DOOR, "error", {"route": "inbox"})


@pytest.mark.parametrize("query, kept", [
    ("limit=200&q=orange fox", [("limit", "200")]),
    ("q=orange fox&limit=200", []),                                      # what stands after q may be more of the words
    ("status=open&limit=200&q=orange fox & purple=button", [("status", "open"), ("limit", "200")]),
    ("limit=200&Q=orange&fox=purple", [("limit", "200")]),
    ("token=abc123&q=orange fox", [("token", lr.PATH_REDACTION)]),       # the module's own rule still runs
])
def test_searched_words_with_a_space_or_an_ampersand_go_whole(query, kept):
    # The SDK sends the query string decoded: "%26" is "&" by then, so the end of the words cannot be told.
    out = sr.before_send(_search_event(query=query))
    blob = json.dumps(out)
    for word in ("orange", "fox", "purple", "button", "abc123"):
        assert word not in blob, word
    pairs = parse_qsl(out["request"]["query_string"])
    assert pairs[:-1] == kept and pairs[-1][0].lower() == "q" and pairs[-1][1] == lr.PATH_REDACTION


def test_a_search_is_dropped_wherever_the_address_is_written():
    gone = lr.PATH_REDACTION
    event = {"request": {"url": f"{HOST}{SEARCH_DOOR}?status=open&q=orange%20fox&limit=200"},
             "message": f"failed at {SEARCH_DOOR}/?q=orange fox, the purple button",        # decoded, and to the end
             "transaction": f"{SEARCH_DOOR}?q=orange+fox"}
    out = sr.before_send(event)
    assert out == {"request": {"url": f"{HOST}{SEARCH_DOOR}?status=open&q={gone}"},
                   "message": f"failed at {SEARCH_DOOR}/?q={gone}", "transaction": f"{SEARCH_DOOR}?q={gone}"}
    # A query string that is not text (the protocol also takes a dict or a list of pairs) goes whole.
    for shaped in ({"limit": "200", "q": SEARCHED}, [["limit", "200"], ["q", SEARCHED]]):
        out = sr.before_send({"request": {"url": f"{HOST}{SEARCH_DOOR}/", "query_string": shaped}})
        assert out["request"]["query_string"] == gone
    # No address on the event: the route's name still says which door it is.
    named = sr.before_send_transaction({"transaction": SEARCH_DOOR, "request": {"query_string": f"q={SEARCHED}"}})
    assert parse_qsl(named["request"]["query_string"]) == [("q", gone)]


@pytest.mark.parametrize("hook", ["before_send", "before_send_transaction"])
@pytest.mark.parametrize("path", ["/api/ticker-search", "/api/bars/NVDA", "/api/auth/admin/ticketsx",
                                  "/api/auth/admin/tickets/stats", "/api/auth/admin/tickets/t-1"])
def test_q_on_any_other_path_is_left_as_it_was(hook, path):
    """The control: it is the door that decides, never the parameter's name. A path that starts the same way, or
    sits under the door, is not the list."""
    event = _search_event(path)
    out = getattr(sr, hook)(copy.deepcopy(event))
    # (The module writes every query string out again, so "@" comes back as "%40": the same pairs.)
    assert parse_qsl(out["request"].pop("query_string")) == [("limit", "200"), ("q", SEARCHED)]
    del event["request"]["query_string"]
    assert out == event
    # The other shapes of a query string are left alone there too.
    shaped = {"request": {"url": f"{HOST}{path}", "query_string": {"q": SEARCHED}}}
    assert getattr(sr, hook)(copy.deepcopy(shaped)) == shaped


def test_a_failure_while_looking_for_the_search_door_drops_the_query(monkeypatch):
    def boom(_event):
        raise RuntimeError("boom")
    monkeypatch.setattr(sr, "_searched_door", boom)
    event = _search_event()
    del event["request"]["headers"]["Referer"]           # (a failed redaction drops the address fields, not the headers)
    out = sr.before_send(event)
    assert SEARCHED not in json.dumps(out) and SEARCHED_SENT not in json.dumps(out)
    assert ("url" in out["request"], "query_string" in out["request"], "spans" in out, "breadcrumbs" in out,
            out["level"]) == (False, False, False, False, "error")


class _Capture(Transport):
    def __init__(self):
        super().__init__()
        self.envelopes = []

    def capture_envelope(self, envelope):
        self.envelopes.append(envelope)


def test_end_to_end_through_the_real_sdk():
    """A real sentry_sdk client with the hooks: what would be SENT carries no secret."""
    t = _Capture()
    client = sentry_sdk.Client(dsn="https://k@o0.ingest.sentry.io/0", transport=t,
                               before_send=sr.before_send, default_integrations=False)
    import sys
    from sentry_sdk.utils import event_from_exception
    try:
        raise ValueError(f"failed at /api/inbound-alerts/hook/{HOOK_SECRET}")
    except ValueError:
        ev, hint = event_from_exception(sys.exc_info(), client_options=client.options)
    ev["request"] = {"url": f"https://uctintelligence.com/api/inbound-alerts/hook/{HOOK_SECRET}"}
    assert client.capture_event(ev, hint, scope=sentry_sdk.Scope(client=client))
    client.flush()
    sent = b"".join(item.payload.get_bytes() for env in t.envelopes for item in env.items)
    assert sent and HOOK_SECRET.encode() not in sent


def test_the_trade_exchange_receiver_scrubber_covers_every_auth_mode():
    red = load_receiver()["txn_redaction"]
    ev = {"request": {"url": f"https://rx/hook/{TXN_SECRET}",
                      "headers": {"Authorization": f"Bearer {TXN_SECRET}", "X-TXN-Token": TXN_SECRET}},
          "breadcrumbs": {"values": [{"message": f"POST /hook/{TXN_SECRET}"}]}}
    assert TXN_SECRET not in json.dumps(red.scrub_event(ev))
