"""Create Indicator builds what TradingView / Deepvue build (owner goal 2026-12-05). No paid calls.

Three worked examples join the assistant's Pine reference (each proven by the member's paste path AND a real run on
both histories when the reference is generated, `assistantPineReference.test.js`):

  * `simulated-backtest` -- a strategy that needs a broker behaviour UCT has not confirmed (trailing stop, partial
    exit) is written as a self-simulating indicator: next-open fills, stop-first on a bar that hits both levels, no
    costs unless asked, a stats table and an equity line. The strategy brief sends the assistant there instead of
    declining, and the member is told what it is.
  * `volume-profile` -- rows, POC, value area, the volume-distribution assumption said.
  * `gaps-until-filled` -- zones (FVG / order blocks / unfilled gaps) that extend right until filled.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services import pine_authoring

NEW = ("simulated-backtest", "volume-profile", "gaps-until-filled", "volume-profile-session", "volume-profile-anchored")
EXAMPLES = Path(pine_authoring.REFERENCE_PATH).parent / "assistantExamples"


def _ref():
    return json.loads(Path(pine_authoring.REFERENCE_PATH).read_text(encoding="utf-8"))


@pytest.mark.parametrize("eid", NEW)
def test_each_new_example_is_proven_and_shown_to_the_assistant(eid):
    shown = {e["id"]: e for e in pine_authoring.worked_examples(_ref())}
    assert eid in shown, f"{eid} did not run on the paste path, so the assistant is never shown it"
    on_disk = (EXAMPLES / f"{eid}.pine").read_text(encoding="utf-8").replace("\r\n", "\n")
    assert shown[eid]["source"] == on_disk                       # the reference is regenerated from the file
    assert f"### {shown[eid]['title']}" in pine_authoring.document()


def test_the_simulation_discloses_its_assumptions_on_the_chart():
    src = (EXAMPLES / "simulated-backtest.pine").read_text(encoding="utf-8")
    assert src.startswith("//@version=5\nindicator(") and "strategy." not in src   # an indicator, never the broker
    assert "stop before target, no costs" in src                                      # said in the stats table
    i_stop, i_target = src.index("if low <= stopPx"), src.index("else if high >= targetPx")
    assert i_stop < i_target                                                           # stop-first, as disclosed
    assert "entryPx := open" in src                                                    # fills at the next open
    for stat in ("Trades", "Win rate", "Profit factor", "Net return", "Max drawdown"):
        assert f'"{stat}"' in src
    assert 'plot(markEq, "Equity' in src


def test_the_volume_profile_says_how_it_spreads_volume():
    src = (EXAMPLES / "volume-profile.pine").read_text(encoding="utf-8")
    assert "spread evenly over the price range it spans" in src
    assert "volume[i] * ov / rng" in src                                                # the code does what it says
    for p in ('"POC"', '"Value area high"', '"Value area low"'):
        assert f"plot(" in src and p in src
    shows = next(e["shows"] for e in _ref()["examples"] if e["id"] == "volume-profile")
    assert "say so in reply" in shows


def test_the_example_the_strategy_brief_names_is_one_the_assistant_is_shown():
    # the brief (`strategy_authoring.SIMULATION_FALLBACK`, tested in test_strategy_authoring.py) names this id
    assert "simulated-backtest" in {e["id"] for e in pine_authoring.worked_examples(_ref())}


@pytest.mark.parametrize("eid", ["volume-profile-session", "volume-profile-anchored"])
def test_the_session_and_anchored_profiles_mark_hvn_and_lvn(eid):
    src = (EXAMPLES / f"{eid}.pine").read_text(encoding="utf-8")
    assert "spread evenly over the price range it spans" in src
    # HVN: heavier than both neighbours (never the POC row); LVN: lighter than both; the label says which
    assert "hvn = r != pocRow and v > vBelow and v > vAbove" in src
    assert "lvn = v < vBelow and v < vAbove" in src
    assert 'label.set_text(lb, hvn ? "HVN" : lvn ? "LVN" : "")' in src
    for p in ('"POC"', '"Value area high"', '"Value area low"'):
        assert p in src
    anchor = 'timeframe.change("D")' if eid.endswith("session") else "ta.highestbars(high, look)"
    assert anchor in src
