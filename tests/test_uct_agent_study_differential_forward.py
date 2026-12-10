"""Deterministic differential: the study's `forward` returns against UCT's OTHER forward-return computations (both
used READ-ONLY):

  * `screener.backtest._forward_return` (also what `setup_history_calc.forward_returns` calls): NEXT session's open to
    the open `h` sessions later. The S2b SPY fixture has open == close on every bar, so on it this definition equals
    the study's `entry: next_close`, `h` sessions; any difference is a real disagreement about which bars are used.
  * `breadth_analogues._compute_forward_returns`: the NEXT row's close to the close 5/10/20/60 rows after it, rounded
    to 2 decimals (2026-12-05, L2: breadth is known after the close); on a gapless daily series that is the study's
    `entry: next_close`, `h` sessions.

Same synthetic world as S2b/S3 (an INVENTED SPY path; no real market value). Every number is asserted, never printed.
"""
from __future__ import annotations

import pytest

from api.services import breadth_analogues as BA
from api.services.screener import backtest as BT
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study.ops import outcomes as OC

from tests.test_uct_agent_study_series import SPY_CLOSE, SPY_DAY, _spy_bars, world  # noqa: F401  (the S2b fixture)

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

SESSIONS = [5, 10, 20, 60]
HORIZONS = [{"sessions": h} for h in SESSIONS]
CONDS = [("drops", {"s": "x", "op": "lt", "v": -5}, {}),
         ("up-days", {"s": "x", "op": "gt", "v": 1.0}, {"last": 40}),
         ("cross-up", {"s": "x", "op": "cross_above", "v": 0.5}, {"last": 40})]


def _forward(cond, find_extra, entry, turn):
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": cond, **find_extra}},
                              {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"},
                               "args": {"horizons": HORIZONS, "entry": entry}}],
            "show": {"tables": ["$n2"]}}
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id=turn)
    assert all(n["status"] == "ok" for n in res["nodes"]), [(n["status"], n.get("code")) for n in res["nodes"]]
    rows = res["tables"]["n2"].rows
    assert rows, "a differential over zero events proves nothing"
    return rows


def _bars(world):
    bars = _spy_bars(world.price_first, world.price_last, world.drops, world.moves, world.skip)
    assert all(b["o"] == b["c"] for b in bars)       # the premise that makes next-open == next-close
    return bars, {b["t"]: i for i, b in enumerate(bars)}


@pytest.mark.parametrize("name,cond,extra", CONDS, ids=[c[0] for c in CONDS])
def test_next_close_forward_equals_the_screener_backtest(world, name, cond, extra):
    world.price_first = "2004-01-02"
    bars, at = _bars(world)
    rows = _forward(cond, extra, "next_close", f"t-fb-{name}")
    compared = 0
    for r in rows:
        i = at[r["date"]]
        for h in SESSIONS:
            got, want = r[f"close.{OC._code({'sessions': h})}"], BT._forward_return(bars, i, h)
            assert (got is None) == (want is None), (r["date"], h)
            if want is not None:
                assert got == pytest.approx(want, abs=1e-9), (r["date"], h)
                compared += 1
    assert compared >= len(rows)


@pytest.mark.parametrize("name,cond,extra", CONDS, ids=[c[0] for c in CONDS])
def test_next_close_forward_equals_breadth_analogues(world, name, cond, extra):
    world.price_first = "2004-01-02"
    bars, at = _bars(world)
    rows_asc = [{"sp500_close": b["c"]} for b in bars]
    keys = {5: "fwd_5d", 10: "fwd_10d", 20: "fwd_20d", 60: "fwd_60d"}
    rows = _forward(cond, extra, "next_close", f"t-fa-{name}")
    compared = 0
    for r in rows:
        want = BA._compute_forward_returns(rows_asc, at[r["date"]])
        for h in SESSIONS:
            got = r[f"close.{OC._code({'sessions': h})}"]
            assert (got is None) == (keys[h] not in want), (r["date"], h)
            if got is not None:
                assert round(got, 2) == pytest.approx(want[keys[h]], abs=1e-9), (r["date"], h)
                compared += 1
    assert compared >= len(rows)
