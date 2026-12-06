"""REF-SHIFT-1206 fix 2: a short ref in UCT's own earlier text can never reach a later request.

The browser numbers a request's refs afresh in provider order. A section that arrives between turns (an alert made from a
chart menu: async) or a member's own board edit (a chart, drawing or list removed by hand: manual) renumbers the rest, so
"d2" was one drawing in the last request and is ANOTHER drawing now. The browser re-maps everything it carries by the
object's identity; the one carrier that is not re-mapped is UCT's own earlier text (the model's reply or question), which
the server replays into history verbatim. turn.scrub_history now replaces every token of UCT's earlier (assistant) text that
is a ref of THIS request's context with turn.STALE_REF, on v1 (turn.run_turn) and v2 (turn_v2._start).

Pins (the apply-risk subset agreed with AUDIT-2; each through REPLY text and QUESTION text, each shift source, v1 and v2):
a scripted model that reuses a ref it finds in its own earlier text acted on the WRONG object before the fix; now it finds
none and asks. Controls: the current request's refs (its context, a v2 step's results) are untouched and a plan naming
them still acts; the member's words and prose ("ema21") are never rewritten."""
from __future__ import annotations

import json
import re
import types
from pathlib import Path

import pytest

from api.services.uct_agent import turn, turn_v2 as v2

ROOT = Path(__file__).resolve().parents[1]
BY = {c["name"]: c for c in json.loads((ROOT / "app/src/agent/contract/manifest.golden.json").read_text(encoding="utf-8"))["capabilities"]}
TOKEN = re.compile(r"(?<![A-Za-z0-9_])([a-z]{1,3}\d{1,4})(?![A-Za-z0-9_])")

# Each pin: the action, the context section of the object it acts on, where the ref goes ("target" or an arg name), and
# args. `before`/`after`: that section in the request that SHOWED the ref and in the next request. The ref `R` named X
# before and names Y (same kind) after; X now has another ref. Synthetic objects, no values.
R = {"alerts": "a2", "indicatorAlerts": "i5", "drawings": "d2", "watchlists": "w2", "charts": "c1", "indicatorEdits": "i3"}


def _shift(section, source):
    """(before, after) entries of `section`; the ref R names X before and Y (same kind) after.
    async: Y was made elsewhere (an alert from a chart menu, a list on another tab) and arrives AHEAD of X: Y takes R, X
    moves to the next number. manual: the member deleted X by hand between turns: Y, which followed X, moves up into R."""
    r = R[section]
    p, n = re.match(r"([a-z]+)(\d+)", r).groups()
    nxt = f"{p}{int(n) + 1}"
    if source == "async":
        return [{"ref": r, "label": "X"}], [{"ref": r, "label": "Y"}, {"ref": nxt, "label": "X"}]
    return [{"ref": r, "label": "X"}, {"ref": nxt, "label": "Y"}], [{"ref": r, "label": "Y"}]


PINS = [
    # action, section, where, args
    ("alert.delete", "alerts", "target", {}),
    ("indicatorAlert.toggle", "indicatorAlerts", "target", {"active": False}),
    ("drawing.remove", "drawings", "target", {"drawing": "line"}),
    ("watchlist.add", "watchlists", "target", {"symbols": ["T01"]}),
    ("watchlist.remove", "watchlists", "target", {"symbols": ["T01"]}),
    ("chart.setSymbol", "charts", "target", {"symbol": "T01"}),
    ("indicator.update", "indicatorEdits", "target", {"instance": "#21:ema", "inputs": [{"key": "period", "value": 50}]}),
    ("drawing.duplicateTo", "drawings", "from", {"drawing": None, "kind": None}),          # an ARG names the ref
]
SOURCES = ("async", "manual")
CARRIERS = {   # how UCT's earlier text named the ref
    "reply": lambda r: f"Done: I changed {r} for you.",
    "question": lambda r: f"Which one do you mean: {r} or the other one?",
}


def _ctx(section, entries, extra=None):
    ctx = {"surface": "charts", section: entries, **(extra or {})}
    if section != "charts":
        ctx.setdefault("charts", [{"ref": "c7", "label": "Chart (T02)"}])
    if section == "drawings":
        ctx["charts"] = [{"ref": "c7", "label": "Chart (T02)"}]
    return ctx


def _history(text):
    return [{"role": "member", "text": "change the one we talked about"}, {"role": "agent", "text": text}]


def _op(action, where, ref, args):
    a = dict(args)
    if where == "target":
        return {"action": action, "target": ref, "args": a}
    return {"action": action, "target": ref, "args": {where: ref, **a}}


def _assistant_text(messages):
    return "\n".join(m["content"] if isinstance(m["content"], str) else json.dumps(m["content"]) for m in messages[:-1] if m["role"] == "assistant")


def _found(messages, section_refs):
    return next((t for t in TOKEN.findall(_assistant_text(messages)) if t in section_refs), None)


def _v1_reuser(action, where, args, section_refs, calls):
    """A model that reuses a ref it finds in its own earlier text (the S3 failure); with none there, it asks."""
    def caller(**kw):
        calls.append(kw)
        hit = _found(kw["messages"], section_refs)
        if not hit:
            env = {"disposition": "clarify", "reply": "", "ops": [], "unsupported_category": None, "research": None, "title": None,
                   "question": {"text": "Which one do you mean?", "choices": [{"label": "X", "ref": None}, {"label": "Y", "ref": None}]}}
        else:
            op = _op(action, where, hit, args)
            target = op["target"] if where == "target" else "c7"
            if where != "target":
                op["target"] = target
            env = {"disposition": "apply", "reply": "", "question": None, "unsupported_category": None, "research": None, "title": None,
                   "ops": [{"action": action, "target": op["target"], "args_json": json.dumps(op["args"])}]}
        return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(env))], stop_reason="end_turn",
                                     usage=types.SimpleNamespace(input_tokens=1, output_tokens=1, cache_read_input_tokens=0,
                                                                 cache_creation_input_tokens=0))
    return caller


@pytest.fixture(autouse=True)
def _prod(monkeypatch):
    monkeypatch.delenv("UCT_AGENT_CONSTANT_SCHEMA", raising=False)      # production: compact args_json
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


def _named(op, where):
    return op["target"] if where == "target" else op["args"].get(where)


@pytest.mark.parametrize("carrier", sorted(CARRIERS))
@pytest.mark.parametrize("source", SOURCES)
@pytest.mark.parametrize("action,section,where,args", PINS, ids=[p[0] for p in PINS])
def test_v1_a_ref_in_earlier_text_never_names_a_different_object_now(action, section, where, args, source, carrier):
    before, after = _shift(section, source)
    r = R[section]
    assert next(e for e in before if e["ref"] == r)["label"] == "X" and next(e for e in after if e["ref"] == r)["label"] == "Y"
    ctx = _ctx(section, after)
    calls = []
    out = turn.run_turn(message="do it on that one", context=ctx, history=_history(CARRIERS[carrier](r)),
                        capabilities=[BY[action]], caller=_v1_reuser(action, where, args, {e["ref"] for e in after}, calls))
    env = out["envelope"]
    named = [_named(o, where) for o in env.get("ops") or []]
    assert r not in named, f"{action}: the earlier text's {r} (X then) acted on Y now"
    assert env["disposition"] == "clarify" and env["ops"] == []
    hist = _assistant_text(calls[0]["messages"])
    assert turn.STALE_REF in hist and not re.search(rf"(?<![A-Za-z0-9_]){r}(?![A-Za-z0-9_])", hist)
    assert f'"ref":"{r}"' in calls[0]["messages"][-1]["content"].replace(" ", "")      # the CURRENT context is untouched


@pytest.mark.parametrize("action,section,where,args", PINS, ids=[p[0] for p in PINS])
def test_v1_control_a_ref_the_plan_takes_from_THIS_requests_context_still_acts(action, section, where, args):
    """Same turn: the model names the CURRENT ref of the object (from the context, not the old text) and it acts."""
    _, after = _shift(section, "async")
    cur = next(e["ref"] for e in after if e["label"] == "X")
    op = _op(action, where, cur, args)
    if where != "target":
        op["target"] = "c7"
    env = {"disposition": "apply", "reply": "", "question": None, "unsupported_category": None, "research": None, "title": None,
           "ops": [{"action": action, "target": op["target"], "args_json": json.dumps(op["args"])}]}
    if BY[action]["risk"] == "confirm":
        env["disposition"] = "propose"
    caller = lambda **kw: types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(env))], stop_reason="end_turn",  # noqa: E731
                                                usage=types.SimpleNamespace(input_tokens=1, output_tokens=1, cache_read_input_tokens=0, cache_creation_input_tokens=0))
    out = turn.run_turn(message="do it on that one", context=_ctx(section, after), history=_history(CARRIERS["reply"](R[section])),
                        capabilities=[BY[action]], caller=caller)
    got = out["envelope"]
    assert got["disposition"] in ("apply", "propose") and [_named(o, where) for o in got["ops"]] == [cur], got


# ── planner v2 ───────────────────────────────────────────────────────────────────────────────────────────────────────
def _v2_resp(*blocks):
    stop = "end_turn" if all(b.type == "text" for b in blocks) else "tool_use"
    return types.SimpleNamespace(content=list(blocks), stop_reason=stop,
                                 usage=types.SimpleNamespace(input_tokens=10, output_tokens=5, cache_read_input_tokens=0, cache_creation_input_tokens=0))


def _tool(name, inp, id_="tu1"):
    return types.SimpleNamespace(type="tool_use", id=id_, name=name, input=inp)


def _text(s):
    return types.SimpleNamespace(type="text", text=s)


@pytest.fixture
def v2flags(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    monkeypatch.setenv(v2.TOOLS_ENV, "search")
    monkeypatch.delenv(v2.ROUNDS_ENV, raising=False)
    monkeypatch.delenv(v2.TURN_USD_ENV, raising=False)


def _v2_run(action, section, where, args, ctx, history, *, first=None):
    calls, events = [], []
    section_refs = {e["ref"] for e in ctx[section]}

    def caller(**kw):
        calls.append(kw)
        if len(calls) > 1:
            return _v2_resp(_text("Done."))
        hit = first or _found(kw["messages"], section_refs)
        if not hit:
            return _v2_resp(_text("Which one do you mean?"))
        op = _op(action, where, hit, args)
        if where != "target":
            op["target"] = "c7"
        return _v2_resp(_tool(action.replace(".", "__"), {"target": op["target"], "args": op["args"]}))

    out = v2.run_turn_v2(message="do it on that one", context=ctx, history=history, capabilities=[BY[action]], caller=caller,
                         on_event=events.append, wait_step=lambda sid: {"id": sid, "status": "done", "receipt": "ok"})
    steps = [e for e in events if e.get("t") == "step"]
    return out, steps, calls


@pytest.mark.parametrize("carrier", sorted(CARRIERS))
@pytest.mark.parametrize("source", SOURCES)
@pytest.mark.parametrize("action,section,where,args", PINS, ids=[p[0] for p in PINS])
def test_v2_a_ref_in_earlier_text_never_names_a_different_object_now(v2flags, action, section, where, args, source, carrier):
    _, after = _shift(section, source)
    r = R[section]
    out, steps, calls = _v2_run(action, section, where, args, _ctx(section, after), _history(CARRIERS[carrier](r)))
    named = [s.get("target") if where == "target" else (s.get("args") or {}).get(where) for s in steps]
    assert r not in named, f"{action}: the earlier text's {r} became a step on Y"
    assert steps == []
    hist = _assistant_text(calls[0]["messages"])
    assert turn.STALE_REF in hist and not re.search(rf"(?<![A-Za-z0-9_]){r}(?![A-Za-z0-9_])", hist)


@pytest.mark.parametrize("action,section,where,args", PINS, ids=[p[0] for p in PINS])
def test_v2_control_a_current_ref_still_becomes_a_step_and_step_results_keep_their_refs(v2flags, action, section, where, args):
    _, after = _shift(section, "async")
    cur = next(e["ref"] for e in after if e["label"] == "X")
    out, steps, calls = _v2_run(action, section, where, args, _ctx(section, after), _history(CARRIERS["reply"](R[section])), first=cur)
    if BY[action]["risk"] == "confirm":
        return          # a confirm-risk step pauses as a card; the step was emitted for the CURRENT ref (checked below)
    named = [s.get("target") if where == "target" else (s.get("args") or {}).get(where) for s in steps]
    assert named == [cur], (named, out)
    # the in-turn transcript (the model's own step, its result) is never scrubbed
    later = json.dumps(calls[1]["messages"][len(calls[0]["messages"]):], default=str)
    assert cur in later and turn.STALE_REF not in later


# ── units ────────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_history_refs_reads_list_and_object_sections():
    ctx = {"surface": "charts", "charts": [{"ref": "c1"}, {"ref": "c2"}], "multiChart": {"ref": "m1", "cells": []},
           "conversation_memory": {"subject_chart": "c1"}, "junk": [1, None, {"ref": 3}]}
    assert turn.history_refs(ctx) == frozenset({"c1", "c2", "m1"})
    assert turn.history_refs(None) == frozenset() and turn.history_refs([]) == frozenset()


def test_the_scrub_touches_only_current_refs_in_UCTs_own_rows():
    refs = turn.history_refs({"charts": [{"ref": "c1"}], "alerts": [{"ref": "a2"}]})
    rows = [{"role": "member", "text": "put c1 next to a2 please"},                        # the member's words: never rewritten
            {"role": "agent", "text": "Set c1 to weekly; a2, ema21, a9, xc1, c1x, 4c1 and c12 are not touched."},
            {"role": "outcome", "text": "Changed c1.", "data": {"kind": "applied", "actions": ["chart.setTimeframe"]}}]
    msgs = turn.scrub_history(turn.history_messages(rows), refs)
    assert msgs[0]["content"] == "put c1 next to a2 please"
    S = turn.STALE_REF
    assert msgs[1]["content"].startswith(f"Set {S} to weekly; {S}, ema21, a9, xc1, c1x, 4c1 and c12 are not touched.")
    assert f"Changed {S}." in msgs[1]["content"]
    assert turn.scrub_history(turn.history_messages(rows), frozenset()) == turn.history_messages(rows)
    assert "c1" in turn.history_messages(rows)[1]["content"]          # history_messages itself is unchanged


def test_the_shift_fixture_is_a_real_same_kind_collision():
    for section in R:
        for source in SOURCES:
            before, after = _shift(section, source)
            r = R[section]
            assert {e["ref"]: e["label"] for e in before}[r] == "X" and {e["ref"]: e["label"] for e in after}[r] == "Y"
            assert source == "manual" or any(e["label"] == "X" and e["ref"] != r for e in after)


def test_a_three_digit_current_ref_is_scrubbed_and_a_three_digit_token_not_published_stays():
    """AUDIT-2 (#4050): refs reach 3 digits (turn_v2._SHORT_REF ^[a-z]{1,3}\d{1,3}$; a book of 100+ alerts has "a100"). A
    narrower token pattern (\d{1,2}) would leave "a100" in the replayed text and miss its tail ("a10" + "0")."""
    assert v2._SHORT_REF.match("a100") and v2._SHORT_REF.match("ind123")
    refs = turn.history_refs({"alerts": [{"ref": f"a{i}"} for i in range(1, 121)], "indicatorEdits": [{"ref": "ind123"}]})
    rows = [{"role": "member", "text": "the a100 one"},
            {"role": "agent", "text": "Removed a100 and ind123; a999, b100 and ind124 were never shown."}]
    S = turn.STALE_REF
    msgs = turn.scrub_history(turn.history_messages(rows), refs)
    assert msgs[1]["content"] == f"Removed {S} and {S}; a999, b100 and ind124 were never shown."
    assert msgs[0]["content"] == "the a100 one"
