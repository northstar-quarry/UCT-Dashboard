"""Planner v2 gets the study planner GUIDE (V2-COVERAGE 2026-12-05).

ROOT CAUSE: v1 renders `turn._catalog_lines`, which appends a data kind's planner guide (study/guide.py: datasets, operators,
plan format, CALENDAR / ANALOG / JOIN / DATES rules, worked plans) AFTER the action's own line. v2's tool description
(`turn_v2._description`) keeps only line [0], so the v2 model never saw how to write a study plan. Every guide-side study fix
(R1 / R3) was v1-only, and a v2 benchmark arm on study prompts ran without the guide.

FIX: the guide travels with the action on v2 (it is ~16 KB, over the 1500-character tool description):
  * index layout (default): load_actions' result carries each loaded action's guide, once per turn;
  * search layout: the system prompt carries it (no result of ours carries a provider-loaded tool).
Same per-caller gate as v1; the caller is captured at _start (a resumed turn runs outside the router's guide_caller).
v1 is byte-identical (turn.py is not touched). No model call; no market value.
"""
from __future__ import annotations

import pytest

import api.routers.uct_agent  # noqa: F401 — as the app does: the router wires the gateway's planner guides into turn.py
from api.services.uct_agent import turn, turn_v2

UID = "00000000-0000-4000-8000-000000000001"
SIX = ["breadth.daily", "cot.positioning", "earnings.dates", "fundamentals.annual", "fundamentals.quarterly", "price.daily"]
MARKERS = ("PLAN FORMAT", "CALENDAR", "ANALOG", "JOIN", "DATES")
ADMIN = {"user_id": UID, "role": "admin"}
CTX = {"surface": "charts"}


@pytest.fixture()
def live_env(monkeypatch):
    """The production study env of 2026-12-02 (non-secret config; a placeholder user id) — as test_uct_agent_study_guide."""
    for k, v in {
        "UCT_AGENT_STUDY": "1", "UCT_AGENT_STUDY_USERS": UID, "UCT_AGENT_STUDY_DATASETS": ",".join(SIX),
        "UCT_AGENT_DATA": "1", "UCT_AGENT_SCAN": "1", "UCT_AGENT_ISOLATED": "1", "UCT_AGENT_ISOLATED_KINDS": "study.run",
        "UCT_AGENT_DATA_KINDS": "catalog.describe,study.run,study.explain,bars.daily,fundamentals,cot.positioning,screen.run,instrument.resolve",
        "UCT_AGENT_MEMBERS_ENABLED": "0",
    }.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv(turn_v2.TOOLS_ENV, raising=False)
    yield


def _cap(name: str, summary: str = "x", props: dict | None = None) -> dict:
    args = {"type": "object", "properties": props or {}, "required": list(props or {}), "additionalProperties": False}
    return {"name": name, "target": "market", "summary": summary, "risk": "local", "args": args, "localOnly": True}


CAPS = [_cap("study.catalog", "UCT's research catalog.", {"match": {"type": ["string", "null"]}}),
        _cap("study.run", "Run a STUDY over UCT data.", {"plan": {"type": "string"}}),
        _cap("breadth.show", "UCT breadth.")]


def _start(caller=ADMIN):
    with turn.guide_caller(caller):
        return turn_v2._start("how has SPY done in the first 5 sessions of each month since 2015", CTX, [], CAPS,
                              None, None, None, None, None)


def _load(state, names, uid="tu1"):
    use = {"id": uid, "name": turn_v2.LOAD_TOOL, "input": {"names": names}}
    kind, res = turn_v2._prepare(state, use, None)
    assert kind == "result"
    return res["content"]


def _system(state) -> str:
    return "".join(b["text"] for b in state["system"])


def test_index_layout_loading_study_run_returns_its_guide_once(live_env):
    state = _start()
    text = _load(state, [turn_v2.tool_name("study.run")])
    for m in MARKERS:
        assert m in text, f"the v2 load of study.run lacks the guide's {m} rule"
    assert turn_v2.GUIDE_HEAD.format(name="study.run") in text
    # once per turn: a second load of the same action does not resend it
    again = _load(state, [turn_v2.tool_name("study.run")], "tu2")
    assert "PLAN FORMAT" not in again
    # an action without a guide loads exactly as before
    assert _load(state, [turn_v2.tool_name("breadth.show")], "tu3") == f"loaded: {turn_v2.tool_name('breadth.show')}. Call them now."


def test_index_layout_system_prompt_is_unchanged_by_the_guide(live_env):
    """Index layout: the cached system prefix never carries the guide (the action index stays the only per-member text)."""
    assert not any(m in _system(_start()) for m in ("PLAN FORMAT", "ANALOG"))


def test_the_guide_is_the_same_lines_v1_shows(live_env):
    state = _start()
    with turn.guide_caller(ADMIN):
        v1 = turn._catalog_lines([c for c in turn.validate_manifest(CAPS) if c["name"] == "study.run"])[1:]
    assert v1 and turn_v2.guide_lines(state, "study.run") == v1


def test_search_layout_system_prompt_carries_the_guide(live_env, monkeypatch):
    monkeypatch.setenv(turn_v2.TOOLS_ENV, "search")
    sysm = _system(_start())
    for m in MARKERS:
        assert m in sysm


@pytest.mark.parametrize("caller", [None, {"user_id": UID, "role": "member"}, {"user_id": "someone-else", "role": "admin"}],
                         ids=["no-caller", "member", "unlisted-admin"])
def test_never_for_a_caller_the_kind_does_not_admit(live_env, monkeypatch, caller):
    state = _start(caller)
    assert "PLAN FORMAT" not in _load(state, [turn_v2.tool_name("study.run")])
    monkeypatch.setenv(turn_v2.TOOLS_ENV, "search")
    assert "PLAN FORMAT" not in _system(_start(caller))


def test_a_resumed_round_keeps_the_turns_caller(live_env):
    """The router's guide_caller is gone on /turn/resume: the caller captured at _start still gates the guide."""
    state = _start()
    assert turn.guide_caller is not None and turn._GUIDE_CALLER.get() is None      # outside any guide_caller now
    assert "PLAN FORMAT" in _load(state, [turn_v2.tool_name("study.run")])


def test_planner_v2_stays_default_off(live_env, monkeypatch):
    monkeypatch.delenv("UCT_AGENT_PLANNER", raising=False)
    assert turn_v2.planner() != "v2"


def _raising_guide(name, caller):
    if name == "study.run":
        raise RuntimeError("a guide that fails (not a TypeError / ValueError)")
    return []


def test_a_guide_that_raises_never_breaks_the_turn_index_layout(live_env, monkeypatch):
    """AUDIT #4005 V6: the guide's `except Exception` is what keeps the turn alive — any exception, not a narrow class."""
    monkeypatch.setattr(turn, "_CATALOG_GUIDE", _raising_guide)
    state = _start()
    name = turn_v2.tool_name("study.run")
    assert _load(state, [name]) == f"loaded: {name}. Call them now."        # the action loads, without its guide
    assert name in {t["name"] for t in state["tools"]}


def test_a_guide_that_raises_never_breaks_the_turn_search_layout(live_env, monkeypatch):
    monkeypatch.setenv(turn_v2.TOOLS_ENV, "search")
    monkeypatch.setattr(turn, "_CATALOG_GUIDE", _raising_guide)
    state = _start()                                                        # _start puts guides in the system prompt
    assert "PLAN FORMAT" not in _system(state) and turn_v2.GUIDE_HEAD.format(name="study.run") not in _system(state)
    assert turn_v2.tool_name("study.run") in {t["name"] for t in state["tools"]}
