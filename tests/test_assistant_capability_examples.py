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

from api.services import pine_authoring, strategy_authoring as sa

NEW = ("simulated-backtest", "volume-profile", "gaps-until-filled")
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
    assert "say that assumption in reply" in shows


def test_a_strategy_needing_an_unconfirmed_rule_is_simulated_not_declined():
    brief = sa.strategy_brief()
    after = brief.split("NOT yet confirmed", 1)[1]
    assert sa.SIMULATION_FALLBACK in after
    assert "answer `unsupported`" not in brief
    for must in ("`simulated-backtest`", "indicator(...)", "stop is taken first", "no commissions or slippage"):
        assert must in sa.SIMULATION_FALLBACK, must
    # the example the brief names is one the assistant is actually shown
    assert "simulated-backtest" in {e["id"] for e in pine_authoring.worked_examples(_ref())}


def test_the_member_told_of_an_unconfirmed_rule_is_offered_the_simulation():
    rid = sorted(set(sa.broker_rules()) - sa.pinned_rules())[0]
    said = sa.unpinned_reply(rid)
    assert rid in said and "simulated backtest" in said and "stats table" in said
