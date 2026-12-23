"""A TURN'S ROUTES AND OUTCOME ARE STORED (2026-12-22). The telemetry row of a door turn (`converse_turn`) dropped both:
`routes` whole, because the store's closed set did not hold the `js:*` step tags and one refused name refuses the field
(`check:unfinished` written once per lane could also pass the count bound on its own), and `outcome` for the turn kinds
"js" and "script", the two commonest. Production could not see which route a turn took.

The store's sets are now read from the producer's own tuples (`definition_conversation.route_names`, `TURN_KINDS`), and
these tests fail when the producer writes a name the store would refuse. Names only: a member's words are still refused.
No model call, no network; the telemetry store is never opened."""
from __future__ import annotations

import inspect
import pathlib
import re

import pytest

from api.services import capability_registry as reg
from api.services import definition_conversation as dconv
from api.services import door_self_verify as dsv
from api.services import indicator_telemetry as tel

ROOT = pathlib.Path(__file__).resolve().parents[1]
ROUTES_OK = tel._VALUE_RULES["converse_turn"]["routes"]


def _kept(**props):
    return tel.sanitize_props("converse_turn", props)


def _every_trace():
    """One trace per thing `routes_of` reads, each set alone, so every name it can write is written at least once."""
    out = [{k: True} for k in dconv.ROUTE_FLAGS]
    out += [{"declared_need": "words"}, *({"declared_need": n["id"]} for n in reg.needs())]
    out += [{lane: {"verify_skipped": why}} for lane in ("formula", "script", "js") for why in dsv.UNFINISHED]
    out += [{"js": {k: True}} for k in dconv.JS_STEP_FLAGS]
    return out


# ------------------------------------------------------------------------------------------------- routes
def test_every_name_the_producer_writes_is_storable():
    written = set()
    for trace in _every_trace():
        got = dconv.routes_of(trace)
        assert got, trace
        assert _kept(routes=tel.route_tags(got)) == {"routes": got}, f"{got!r} is written by routes_of and refused by the store"
        written.update(got.split(","))
    assert written == set(dconv.route_names())           # the store's set is exactly what can be written: no spare name
    assert {f"js:{k}" for k in dconv.JS_STEP_FLAGS} <= written and "check:unfinished" in written


def test_the_tag_families_in_the_producers_own_code_are_the_ones_the_store_was_given():
    """A new family written by `routes_of` (a new `"xyz:"` literal) with no row in `route_names` fails HERE, not in
    production's log."""
    families = set(re.findall(r"""["']([a-z_]+:)""", inspect.getsource(dconv.routes_of)))
    assert families == {"need:", "check:", "js:"}, families
    stored = {name.split(":")[0] + ":" for name in dconv.route_names() if ":" in name}
    assert families == stored


def test_a_real_turns_routes_are_stored_each_name_once():
    trace = {"handed_off": True, "bench_to_js": True, "declared_need": "words",
             "formula": {"verify_skipped": "ceiling"}, "js": {"verify_skipped": "error", "verify_repaired": ["x"],
                                                              "reply_fidelity": True, "blank_on_probe": True}}
    written = dconv.routes_of(trace)
    assert written.split(",").count("check:unfinished") == 2                 # as the producer writes it (unchanged)
    stored = tel.route_tags(written)
    assert stored == "bench_to_js,handed_off,need:words,check:unfinished,js:verify_repaired,js:reply_fidelity,js:blank_on_probe"
    assert _kept(routes=stored) == {"routes": stored}


def test_the_count_bound_holds_and_a_long_list_keeps_its_first_names():
    every = dconv.routes_of({"js": {k: True for k in dconv.JS_STEP_FLAGS}})
    assert len(every.split(",")) > tel.LEARNED_MAX_IDS
    assert not ROUTES_OK(every)                                               # the rule itself is as strict as before
    stored = tel.route_tags(every)
    assert stored.split(",") == every.split(",")[:tel.LEARNED_MAX_IDS] and len(stored) <= tel._MAX_PROP_STRING_LEN
    assert _kept(routes=stored) == {"routes": stored}
    # three lanes' unfinished checks beside seven other names: under the bound once each name is said once
    crowded = ",".join([*dconv.ROUTE_FLAGS[:6], "check:unfinished", "check:unfinished", "check:unfinished", "js:shape"])
    assert not ROUTES_OK(crowded) and _kept(routes=tel.route_tags(crowded)) == {
        "routes": ",".join([*dconv.ROUTE_FLAGS[:6], "check:unfinished", "js:shape"])}


@pytest.mark.parametrize("bad", ["a member's words", "js:my secret idea", "js:made_up", "need:my secret", "js:",
                                 "bench_to_js,the 50 day line over the 200", "check:finished", "JS:shape"])
def test_CONTROL_nothing_but_a_closed_name_is_stored(bad):
    assert _kept(routes=tel.route_tags(bad)) == {} and _kept(routes=bad) == {}


@pytest.mark.parametrize("nothing", [None, "", ",", 7, ["js:shape"]])
def test_CONTROL_no_routes_is_nothing_stored(nothing):
    assert tel.route_tags(nothing) is None


# ------------------------------------------------------------------------------------------------ outcome
@pytest.mark.parametrize("kind", dconv.TURN_KINDS)
def test_every_turn_kind_is_a_storable_outcome(kind):
    assert _kept(outcome=kind) == {"outcome": kind}


def test_every_turn_kind_the_code_answers_with_is_in_the_closed_list():
    """Each ``"turn": "<kind>"`` literal under api/: a kind added to an answer and not to `TURN_KINDS` fails here."""
    found = set()
    for path in (ROOT / "api").rglob("*.py"):
        if "tests" in path.parts:
            continue
        found.update(re.findall(r'"turn": "([a-z_]+)"', path.read_text(encoding="utf-8", errors="replace")))
    assert {"js", "script", "patch", "question", "noop"} <= found          # the walk is not vacuous
    assert found == set(dconv.TURN_KINDS), found ^ set(dconv.TURN_KINDS)


@pytest.mark.parametrize("gate", ["internal:error", "cost:user", "rate:busy", "js:shape", "prompt:empty"])
def test_a_gates_name_is_still_a_storable_outcome(gate):
    assert _kept(outcome=gate) == {"outcome": gate}


@pytest.mark.parametrize("bad", ["a member's words", "javascript", "JS", "js script", "js:", "plot the 50 day line", "j"])
def test_CONTROL_an_outcome_that_is_no_turn_kind_and_no_gate_is_refused(bad):
    assert _kept(outcome=bad) == {}


# --------------------------------------------------------------------------------- the row a turn writes
def test_a_javascript_turns_row_carries_its_outcome_and_routes(monkeypatch):
    rows = []
    monkeypatch.setattr(tel, "log_event", lambda user, event, **props: rows.append((event, tel.sanitize_props(event, props))) or True)
    written = "js:verify_repaired,check:unfinished,check:unfinished"
    result = {"ok": True, "turn": "js", "disposition": "answer", "reply": "Built.",
              "usage": {"calls": 2, "routes": written, "usd": 0.2, "per_call": []}}
    assert dconv._record_turn("u1", "c-1", result, admin=False, message="the member's own words", latency_ms=1200) is True
    (event, props), = rows
    assert event == "converse_turn" and props["outcome"] == "js"
    assert props["routes"] == "js:verify_repaired,check:unfinished"
    assert result["usage"]["routes"] == written                              # the turn's own usage record is untouched
    assert "member" not in " ".join(str(v) for v in props.values())          # tags only: never the member's text
