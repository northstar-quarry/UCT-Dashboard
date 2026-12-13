"""Speed work (2026-12-07, speed4): heavy multi-part formula asks.

(2) A MANY-PART RULE ask (`output_budget.many_part_rule_ask`) starts on the script lane, as a stateful ask does: on the
    formula lane its call wrote 4.7-5.6k output tokens, took 47-55 s and once ran out its 60 s with nothing built.
(3) A heavy call that ran out its time is followed by ONE core-only script call (`CORE_ONLY_NOTE`), never by nothing,
    when the turn has room for it (`core_retry_fits`).
Each rail carries its own mutant in `ci/mutants/door-speed4-heavy-route.json`.
"""
from __future__ import annotations

import httpx
import pytest

from api.services import definition_conversation as dconv
from api.services import output_budget as ob
from api.services import script_conversation as sc
from tests.test_door_sweep_final2_classes_dec3 import provider, timed_out  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane, writes  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


ACCEPTS = ["note.by", "offer", "script", "js"]
CHART = {"sym": "AAPL", "tf": "D"}
MANY_PART = ("in one pane show RSI 14, the MACD histogram and stochastic %K, shade the background green when all three "
             "are bullish and red when all three are bearish, and mark the first bar of each agreement")
OWN = [MANY_PART,
       "plot the 20 and 50 EMA, color the 20 EMA green when it is above the 50 and red when below, shade between them, "
       "and put a dot when price closes above both",
       "in a lower pane plot the 14 RSI and its 9 period average, fill between them green when RSI is above the average "
       "and red when below, and mark each time RSI crosses 50"]
LIGHT = ["plot the 10, 20, 50, 100 and 200 SMA", "RSI 14", "color the candles green when close is above the 21 EMA",
         "plot MACD and its signal line", "plot the 50 SMA and color it green when rising and red when falling"]
#: heavy (three parts) but neither stateful nor a rule ask: it starts on the formula lane
HEAVY_FORMULA = "plot RSI 14, the MACD histogram and the 50 SMA"


# ── (2) a many-part rule ask starts on the script lane ──────────────────────────────────────────────────────────────
@pytest.mark.parametrize("words", OWN)
def test_S2_a_many_part_rule_ask_is_read(words):
    assert ob.many_part_rule_ask(words) and not ob.needs_state(words)


@pytest.mark.parametrize("words", LIGHT + [HEAVY_FORMULA])
def test_S2_CONTROL_a_list_of_plots_or_a_short_rule_is_not(words):
    assert not ob.many_part_rule_ask(words)


def _first_tool(conv, provider, words):
    client = provider([timed_out(httpx.ReadTimeout("read"))] * 3)
    conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=ACCEPTS)
    return client.calls[0]["tools"][0]["name"]


def test_S2_a_many_part_rule_ask_starts_on_the_script_lane(conv, clean_env, provider, lane):
    assert _first_tool(conv, provider, MANY_PART) != dconv.TOOL_NAME


def test_S2_CONTROL_a_list_of_plots_starts_on_the_formula_lane(conv, clean_env, provider, lane):
    assert _first_tool(conv, provider, LIGHT[0]) == dconv.TOOL_NAME


# ── (3) a heavy call that ran out its time: one core-only call, never nothing ──────────────────────────────────────
def _timed_out_then_built(conv, provider, words):
    client = provider([timed_out(httpx.ReadTimeout("read")), writes()])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=ACCEPTS)
    return r, client


@pytest.mark.parametrize("words", [MANY_PART, HEAVY_FORMULA], ids=["script-first", "formula-first"])
def test_S3_a_heavy_timeout_is_followed_by_a_core_only_build(conv, clean_env, provider, lane, words):
    r, client = _timed_out_then_built(conv, provider, words)
    assert r["ok"] is True and r.get("script"), (r.get("gate"), r.get("reason"))
    assert len(client.calls) == 2 and client.calls[1]["tools"][0]["name"] == sc.TOOL_NAME
    content = client.calls[1]["messages"][0]["content"]
    assert "CORE ONLY" in content and "OUTPUT BUDGET" in content, content[-400:]


def test_S3_CONTROL_a_light_timeout_is_not_retried(conv, clean_env, provider, lane):
    r, client = _timed_out_then_built(conv, provider, "RSI 14")
    assert r["ok"] is False and r.get("gate") in dconv.OUT_OF_TIME_GATES and len(client.calls) == 1


def test_S3_CONTROL_with_no_room_left_the_timeout_stands(conv, clean_env, provider, lane, monkeypatch):
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: ob.CORE_RETRY_MIN_S + dconv.TURN_MARGIN_S - 1.0)
    assert not ob.core_retry_fits()
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: ob.CORE_RETRY_MIN_S + dconv.TURN_MARGIN_S + 1.0)
    assert ob.core_retry_fits()


def test_S3_the_core_only_note_names_the_rest_and_offers_it():
    text = ob.budget_text("RSI 14", core_only=True)
    assert ob.CORE_ONLY_NOTE in text and "OUTPUT BUDGET" in text
    assert "not built yet" in ob.CORE_ONLY_NOTE and "next turn" in ob.CORE_ONLY_NOTE
    assert ob.budget_text("RSI 14") == ""
