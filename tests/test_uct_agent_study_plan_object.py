"""study.run's plan is a JSON OBJECT, not JSON text inside a string (ROUTING-ROOT-CAUSE 2026-12-05, fixes (c)/(e)/(j)).

WHAT WAS SEEN: the one-shot planner writes a whole study plan as JSON TEXT inside study.run's `plan` string, inside the op's
`args_json`. The model often wrote the plan's own keys (`v`, `nodes`, `show`, `dates`) at the TOP level of args instead.
`_wrap_lone_argument` wraps only an OBJECT-typed lone argument (`plan` is a string), so the op missed its schema and the
member heard turn.py's generic "I couldn't fill in one of the steps … missing a setting" (the owner's analogs request, (e),
and very likely the NVDA earnings one, (j)).

THE FIX (a capability DECLARATION, the W1.1 R-01 tolerance family, never a guess):
* a capability declares `jsonObject: {arg: [the object's own top-level keys]}`: that string argument carries a JSON OBJECT.
  The model is shown it as an object (`plan: object`); it may send the object itself (serialised here, exactly) or the
  JSON text as before (back-compat, byte for byte);
* ONE level of mis-nesting is undone deterministically: an action whose ONLY argument is that object, sent with no such
  argument and only that object's own keys at the top level, gets them wrapped. Nothing else is moved or guessed;
* a study.run op that still misses its schema names exactly what: the plan missing, or the settings a plan does not take.
Invented plans only (made-up values); no model call, no market value.
"""
from __future__ import annotations

import importlib
import json

import pytest

t = importlib.import_module("api.services.uct_agent.turn")

PLAN_KEYS = ["v", "nodes", "show", "dates"]
STUDY = {"name": "study.run", "domain": "history", "target": "market", "summary": "Run a STUDY over UCT data.",
         "hints": "plan = the study plan {\"v\": 1, ...}.", "risk": "local", "reversible": True, "query": True,
         "args": {"type": "object", "properties": {"plan": {"type": "string"}}, "required": ["plan"], "additionalProperties": False},
         "jsonObject": {"plan": PLAN_KEYS}}
LONE = {"name": "note.save", "domain": "notes", "target": "market", "summary": "Save a note.", "risk": "local",
        "args": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"], "additionalProperties": False}}

#: the owner's analogs shape (e): "the 10 sessions since 2015 when breadth was most similar ..." (invented settings)
ANALOGS = {"v": 1, "dates": {"from": "2015"}, "nodes": [
    {"id": "n1", "op": "similar", "in": {"a": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"},
                                         "fwd": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}},
     "args": {"top_n": 10, "horizons": [{"sessions": 20}]}}],
    "show": {"tables": ["$n1"], "summary": "similar.v1"}}
#: the NVDA earnings shape (j): last 8 quarters' revenue growth vs the 20 sessions after each report (invented settings)
EARNINGS = {"v": 1, "nodes": [
    {"id": "n1", "op": "read_periods", "in": {"f": {"ds": "fundamentals.quarterly", "key": {"symbol": "NVDA"}, "field": "revenue_yoy"}},
     "args": {"last": 8}},
    {"id": "n2", "op": "period_events", "in": {"p": "$n1"}, "args": {"at": "report_date"}},
    {"id": "n3", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": "NVDA"}, "field": "close"}, "at": "$n2"},
     "args": {"horizons": [{"sessions": 20}]}},
    {"id": "n4", "op": "join", "in": {"a": "$n1", "b": "$n3"}, "args": {"on": "date"}}],
    "show": {"tables": ["$n4"], "summary": "tables.v1"}}


def _caps():
    return t.validate_manifest([STUDY, LONE])


def _expand(args, action="study.run"):
    env = {"disposition": "apply", "reply": "", "ops": [{"action": action, "target": "md", "args_json": json.dumps(args)}]}
    return t.expand_compact_ops(env, _caps(), message="made-up words", context={})["ops"][0]["args"]


@pytest.mark.parametrize("plan", [ANALOGS, EARNINGS], ids=["analogs", "earnings"])
def test_plan_keys_at_the_top_level_are_wrapped_one_level(plan):
    got = _expand(plan)
    assert set(got) == {"plan"} and isinstance(got["plan"], str)
    assert json.loads(got["plan"]) == plan


@pytest.mark.parametrize("plan", [ANALOGS, EARNINGS], ids=["analogs", "earnings"])
def test_the_plan_as_an_object_is_accepted(plan):
    got = _expand({"plan": plan})
    assert json.loads(got["plan"]) == plan


def test_back_compat_the_plan_as_json_text_passes_unchanged():
    text = json.dumps(ANALOGS)
    assert _expand({"plan": text}) == {"plan": text}


def test_no_guess_beyond_one_level_a_plan_inside_a_plan_is_not_unwrapped():
    got = _expand({"plan": {"plan": ANALOGS}})
    assert json.loads(got["plan"]) == {"plan": ANALOGS}            # serialised as sent; study/plan.validate decides


def test_mixed_plan_and_plan_keys_is_refused_naming_the_extra_settings():
    with pytest.raises(t.TurnError) as e:
        _expand({"plan": json.dumps(ANALOGS), "nodes": []})
    msg = str(e.value)
    assert "study" in msg and "nodes" in msg and "one of the steps" not in msg
    assert e.value.reason == "unreadable:args_schema"


def test_a_missing_plan_is_named():
    with pytest.raises(t.TurnError) as e:
        _expand({"question": "made up"})
    msg = str(e.value)
    assert "study" in msg and "plan" in msg and "one of the steps" not in msg


def test_control_an_undeclared_lone_string_argument_is_never_wrapped():
    with pytest.raises(t.TurnError) as e:
        _expand({"words": "made up"}, action="note.save")
    assert "one of the steps" in str(e.value)                        # master's sentence, unchanged


def test_normalize_args_does_the_same_for_planner_v2():
    cap = next(c for c in _caps() if c["name"] == "study.run")
    args, applied = t.normalize_args(cap, dict(ANALOGS))
    assert json.loads(args["plan"]) == ANALOGS and applied == ["plan:wrapped"]
    args, applied = t.normalize_args(cap, {"plan": ANALOGS})
    assert json.loads(args["plan"]) == ANALOGS and applied == ["plan:object"]


def test_the_declaration_is_validated_and_shown_to_the_model_as_an_object():
    caps = _caps()
    study = next(c for c in caps if c["name"] == "study.run")
    assert study["jsonObject"] == {"plan": PLAN_KEYS}
    assert next(c for c in caps if c["name"] == "note.save")["jsonObject"] is None
    bad = t.validate_manifest([{**LONE, "name": "note.bad", "jsonObject": {"text": "v"}}, {**LONE, "name": "note.bad2", "jsonObject": {"nope": ["v"]}}])
    assert [c["jsonObject"] for c in bad] == [None, None]           # malformed declarations dropped, never the capability
    line = next(x for x in t._catalog_lines(caps) if x.startswith("- study.run("))
    assert line.startswith("- study.run(plan: object)")
    assert next(x for x in t._catalog_lines(caps) if x.startswith("- note.save(")).startswith("- note.save(text: string)")


def test_no_wrap_when_the_object_is_not_the_only_argument():
    """The one-level wrap applies only to an action whose ONLY argument is the object (study.run): with a second argument,
    keys at the top level could belong to either, so nothing is moved (refused, as before)."""
    two = {**STUDY, "name": "study.two", "args": {"type": "object", "properties": {"plan": {"type": "string"}, "note": {"type": "string"}},
                                                  "required": ["plan", "note"], "additionalProperties": False}}
    cap = next(c for c in t.validate_manifest([two]) if c["name"] == "study.two")
    args, applied = t.normalize_args(cap, dict(ANALOGS))
    assert "plan" not in args and applied == []


# ── v2 coverage (audit 2026-12-05): the words agree with the schema each planner ENFORCES ─────────────────────────

def test_v1_describes_the_plan_as_an_object():
    cap = t.validate_manifest([STUDY])[0]
    line = t._catalog_lines([cap])[0]
    assert "study.run(plan: object)" in line and 'plan is the plan as a JSON object: "plan": {...}.' in line
    assert "JSON TEXT" not in line


def test_v2s_strict_tool_takes_a_string_and_its_description_says_so():
    from api.services.uct_agent import turn_v2
    cap = t.validate_manifest([STUDY])[0]
    for lean in (False, True):
        tool = turn_v2.cap_tool(cap, lean=lean)
        assert tool["strict"] is True
        assert tool["input_schema"]["properties"]["args"]["properties"]["plan"]["type"] == "string"
        assert "plan is the plan written as JSON TEXT in ONE string (the tool schema requires a string)" in tool["description"]
        assert "JSON object" not in tool["description"] and "OBJECT" not in tool["description"]
    assert "study.run(plan: JSON text)" in turn_v2.cap_tool(cap)["description"]


def test_a_v2_plan_sent_as_json_text_passes_normalize_args_unchanged():
    cap = t.validate_manifest([STUDY])[0]
    text = json.dumps(ANALOGS)
    out, applied = t.normalize_args(cap, {"plan": text})
    assert out == {"plan": text} and not [a for a in applied if a.startswith("plan:")]


def test_the_shipped_study_hint_names_no_form():
    """The capability's own hint names neither an object nor JSON text: the form is the server's line, per planner."""
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[1] / "app/src/agent/capabilities/study.js").read_text(encoding="utf-8")
    hint = next(l for l in src.splitlines() if l.strip().startswith("hints: 'target = the stockData ref. plan = "))
    assert "OBJECT" not in hint and "JSON TEXT" not in hint and "{\"plan\": {" not in hint


# ── #3982 review 2026-12-05 (J2, J9): the wrap's two guards, each pinned ────────────────────────────────────────

def test_j2_plan_keys_plus_a_key_the_plan_does_not_have_is_not_wrapped_and_is_refused():
    """Only the object's OWN keys are wrapped: one plan key next to a key the plan doesn't have is NOT a plan sent one
    level too high, so nothing is moved and the member hears the object-args sentence (an overlap is not enough)."""
    flat = {"nodes": ANALOGS["nodes"], "question": "made up"}
    cap = next(c for c in _caps() if c["name"] == "study.run")
    args, applied = t.normalize_args(cap, dict(flat))
    assert "plan" not in args and applied == []
    with pytest.raises(t.TurnError) as e:
        _expand(flat)
    assert str(e.value) == t.object_args_sentence("study.run", flat, cap)     # the plan is named as missing; nothing ran
    assert str(e.value).startswith("I couldn't run that study: its plan was missing") and "one of the steps" not in str(e.value)
    assert e.value.reason == "unreadable:args_schema"


@pytest.mark.parametrize("bad", ["dates.from", "1v", "has space", ""], ids=["dotted", "digit-first", "space", "empty"])
def test_j9_a_declared_key_that_is_not_a_plain_identifier_drops_the_declaration_and_nothing_is_wrapped(bad):
    """A jsonObject key list must be plain top-level identifiers (no dot, an alias path): one that is not drops the
    declaration, so a flat plan carrying that key is never wrapped and the op is refused."""
    decl = {**STUDY, "name": "study.badkeys", "jsonObject": {"plan": ["v", bad]}}
    cap = next(c for c in t.validate_manifest([decl, LONE]) if c["name"] == "study.badkeys")
    assert cap["jsonObject"] is None
    args, applied = t.normalize_args(cap, {bad: "made up"})
    assert "plan" not in args and applied == []
    env = {"disposition": "apply", "reply": "", "ops": [{"action": "study.badkeys", "target": "md", "args_json": json.dumps({bad: "made up"})}]}
    with pytest.raises(t.TurnError) as e:
        t.expand_compact_ops(env, t.validate_manifest([decl, LONE]), message="made-up words", context={})
    assert e.value.reason == "unreadable:args_schema"


@pytest.mark.parametrize("odd", ["1.2.3", "has space"], ids=["digits-dots", "space"])
def test_keyleak_an_extra_key_that_is_not_an_identifier_is_never_echoed_but_a_plain_one_is(odd):
    """The member-facing sentence names extra settings by KEY only when the key is a plain identifier (_KEY_WORD): a key
    such as "1.2.3" or one with spaces may be a value the model put in key position, so it is never echoed."""
    with pytest.raises(t.TurnError) as e:
        _expand({"plan": json.dumps(ANALOGS), odd: 1, "nodes": []})
    msg = str(e.value)
    assert e.value.reason == "unreadable:args_schema"
    assert msg.startswith("I couldn't run that study: it came with settings (nodes) that its plan doesn't take")
    assert odd not in msg
    with pytest.raises(t.TurnError) as e:                              # control: only an odd key → no list at all
        _expand({"plan": json.dumps(ANALOGS), odd: 1})
    assert odd not in str(e.value) and str(e.value).startswith("I couldn't run that study: it came with settings that its plan")
