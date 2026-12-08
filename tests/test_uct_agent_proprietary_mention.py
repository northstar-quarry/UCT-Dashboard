"""PROPRIETARY MENTION (owner decision 2026-12-09; UCT_AGENT_PROPRIETARY_MENTION_ENABLED, default OFF): a member's words that NAME
a hidden screener field ("rs rank", "uct composite", "dark pool") no longer refuse the whole request. Only a planned screen that
USES a hidden field — or a public look-alike of the one the words name (a silent substitution) — is refused, with the licensing
sentence for that part. A screen-shaped request the model answered in prose is still refused. Field-level checks are untouched.
Flag off: the W1.1 R-05 word-level refusal, exactly as before."""
from __future__ import annotations

import pytest

from api.routers import uct_agent as rx
from api.services.uct_agent import turn
from api.services.uct_agent.scan import hidden, refine
from tests.test_uct_agent import _resp, caller_of, env
from tests.test_uct_agent_w11_repair_b import ALL, CTX2, _screen_op

CHART_OP = {"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}
SENT = f"I didn't run the screen: {hidden.RATINGS_REFUSAL}. A public alternative: 3-month price change (chg_pct_3m)."


@pytest.fixture(autouse=True)
def _flag(monkeypatch):
    monkeypatch.setenv(turn.PROPRIETARY_MENTION_ENV, "1")
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


def _run(message, plan):
    return turn.run_turn(message=message, context=CTX2, history=[], capabilities=ALL, caller=caller_of(_resp(plan)))


def _with_chart(screen_env):
    return {**screen_env, "ops": [*screen_env["ops"], CHART_OP]}


# ── a mention plus a permissible request → runs, no refusal ───────────────────────────────────────────────────────────
def test_a_mention_with_a_screen_on_public_fields_runs_as_planned():
    plan = _screen_op("price")
    out = _run("show me stocks with price over 90, I will check rs rank myself on the screener page", plan)
    e = out["envelope"]
    assert e["disposition"] == "apply" and [o["action"] for o in e["ops"]] == ["screener.run"]
    assert e["ops"][0]["args"]["filters"][0]["field"] == "price"
    assert out["usage"].get("hidden_mention") is True and "hidden_phrase" not in out["usage"]


# ── a mention plus an attempted use → only that part refused ──────────────────────────────────────────────────────────
@pytest.mark.parametrize("field", ["rs_rank", "rs_return", "rs_line_trend", "rs_rating_3m", "chg_pct_3m"])
def test_a_screen_using_the_hidden_field_or_a_look_alike_is_refused_alone(field):
    out = _run("show me stocks with rs rank over 90", _with_chart(_screen_op(field)))
    e = out["envelope"]
    assert [o["action"] for o in e["ops"]] == ["chart.setType"]                # the other part runs
    assert e["reply"].startswith("I didn't run the screen: UCT Agent can't screen on")
    assert out["usage"]["hidden_phrase"] is True


def test_when_the_screen_was_the_whole_plan_the_sentence_is_the_answer():
    out = _run("show me stocks with rs rank over 90", _screen_op("rs_rank"))
    e = out["envelope"]
    assert e["disposition"] == "answer" and e["ops"] == [] and e["reply"] == SENT


def test_a_compact_screen_op_is_read_the_same_way():
    import json as _j
    op = {"action": "screener.run", "target": "screener", "args_json": _j.dumps(_screen_op("rs_rank")["ops"][0]["args"])}
    out = _run("show me stocks with rs rank over 90", {**env("apply", ops=[op, CHART_OP])})
    assert [o["action"] for o in out["envelope"]["ops"]] == ["chart.setType"]


def test_a_hidden_field_in_sort_or_a_compare_is_a_use():
    op = _screen_op("price")["ops"][0]
    sorted_op = {**op, "args": {**op["args"], "sort_field": "rs_rank", "sort_dir": "desc"}}
    out = _run("sort my screen by rs rank", env("apply", ops=[sorted_op]))
    assert out["envelope"]["ops"] == [] and out["envelope"]["reply"].startswith("I didn't run the screen:")
    cmp_op = {**op, "args": {**op["args"], "filters": [{"field": "price", "op": "gt_col", "other": "rs_rank"}]}}
    out2 = _run("show stocks where price is above the rs rank", env("apply", ops=[cmp_op]))
    assert out2["envelope"]["ops"] == []


# ── a pure definition question → answered without data ───────────────────────────────────────────────────────────────
def test_a_definition_question_is_answered_as_written():
    out = _run("what is rs rank", env("answer", reply="RS Rank is UCT's relative-strength percentile."))
    assert out["envelope"]["reply"] == "RS Rank is UCT's relative-strength percentile." and out["envelope"]["ops"] == []


# ── a screen-shaped request answered in prose is still refused (no substitution in prose) ────────────────────────────
def test_a_screen_shaped_request_answered_in_prose_is_still_refused():
    out = _run("show me stocks with rs rank over 90", env("answer", reply="Here are some names with a high RS rank: …"))
    assert out["envelope"]["reply"].startswith("I didn't run it:") and out["usage"]["hidden_phrase"] is True


# ── field-level access stays refused everywhere, flag on or off ───────────────────────────────────────────────────────
@pytest.mark.parametrize("flag", ["1", ""])
def test_field_level_refusal_is_unchanged(monkeypatch, flag):
    monkeypatch.setenv(turn.PROPRIETARY_MENTION_ENV, flag)
    for k in ("rs_rank", "uct_composite", "rating_eps"):
        assert refine.refusal_for([k]) and k in hidden.hidden_keys()


# ── the flag ─────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("val", [None, "", "0", "true", " 1", "yes"])
def test_off_unless_exactly_1_restores_the_word_level_refusal(monkeypatch, val):
    if val is None:
        monkeypatch.delenv(turn.PROPRIETARY_MENTION_ENV, raising=False)
    else:
        monkeypatch.setenv(turn.PROPRIETARY_MENTION_ENV, val)
    assert turn.proprietary_mention_enabled() is False
    assert "proprietary_mention" not in rx.agent_config(user={"id": 1})
    out = _run("show me stocks with price over 90, I will check rs rank myself on the screener page", _screen_op("price"))
    assert out["envelope"]["ops"] == [] and out["envelope"]["reply"].startswith("I didn't run it:")       # master's whole refusal


def test_on_at_exactly_1():
    assert turn.proprietary_mention_enabled() is True
    assert rx.agent_config(user={"id": 1})["proprietary_mention"] is True
    assert turn.PROPRIETARY_MENTION_ENV == "UCT_AGENT_PROPRIETARY_MENTION_ENABLED"
