"""(2026-12-14, set d multi_timeframe-D004) A weekly-pivot build that reads `bar.tf('W', src, k)` in a loop, stopping at
its first missing value, names ONE new read a round. Three rounds ran out, the run was refused as `script:runtime`, and
the self-check told the member a build the chart draws "stops with an error". Rounds now reach 12, and running out is
the supply's own limit (`script:read-rounds`), never a program finding."""
from __future__ import annotations

import pytest

from api.services import script_server_lane as ssl

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")

LOOP = """indicator({ name: 'W pivots', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: ['W'],
  outputs: { hi: { type: 'line' } },
  compute(bar) {
    for (let k = 0; k <= DEPTH; k++) { if (bar.tf('W', 'high', k) === null) return { hi: null } }
    return { hi: bar.tf('W', 'high', 0) } } })"""


def _rows(n=300):
    return [{"t": 1700000000000 + i * 86400000, "o": 100 + i % 9, "h": 103 + i % 9, "l": 98 + i % 9, "c": 101 + i % 7,
             "v": 1e6} for i in range(n)]


def _reads():
    return {"symbols": [], "timeframes": ["W"], "read": lambda key: {"v": [float(100 + i % 5) for i in range(300)]}}


@quickjs
def test_a_read_loop_that_names_one_read_a_round_runs_to_the_end():
    out = ssl.run(LOOP.replace("DEPTH", "6"), _rows(), reads=_reads())
    assert any(v is not None for v in out["columns"]["hi"])


@quickjs
def test_running_out_of_rounds_is_the_supplys_limit_not_the_programs_error(monkeypatch):
    monkeypatch.setattr(ssl, "MAX_READ_ROUNDS", 2)
    # (2026-12-20) a read k back brings the next `read_ahead()` periods in the same round, so two rounds reach ~64 back
    with pytest.raises(ssl.ScriptRefused) as refused:
        ssl.run(LOOP.replace("DEPTH", "150"), _rows(), reads=_reads())
    assert refused.value.guard == ssl.GUARD_READ_ROUNDS != ssl.GUARD_RUN


def test_the_self_check_does_not_count_the_supplys_limit_as_a_program_mistake():
    from api.services import door_self_verify as dsv
    assert ssl.GUARD_READ_ROUNDS not in dsv.PROGRAM_GUARDS
