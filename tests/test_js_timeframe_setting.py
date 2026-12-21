"""(2026-12-14, contract rule 25; set d picture-D006 in several runs) A higher timeframe the member may change is a
`choice` setting of codes with every option declared in `timeframes`: the build reads the setting's timeframe, and a
changed setting moves every part reading it. The rule is only taught because the engine runs it: proved here."""
from __future__ import annotations

from pathlib import Path

import pytest

from api.services import script_server_lane as ssl

SRC = """indicator({ name: 'HTF', pane: 'price',
  inputs: { htf: { type: 'choice', options: ['W', 'M'], default: 'W', label: 'Upper timeframe' } },
  data: [], symbols: [], timeframes: ['W', 'M'], outputs: { h: { type: 'line' } },
  compute(bar) { return { h: bar.tf(bar.input.htf, 'close') } } })"""


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
@pytest.mark.parametrize("inputs, read", [({}, "|W|close"), ({"htf": "M"}, "|M|close")])
def test_the_timeframe_setting_chooses_the_read(inputs, read):
    asked = []
    rows = [{"t": 1700000000000 + i * 86400000, "o": 100, "h": 101, "l": 99, "c": 100 + i % 3, "v": 1e6} for i in range(200)]

    def reader(key):
        asked.append(key)
        return {"v": [100.0 + i % 5 for i in range(200)]}
    out = ssl.run(SRC, rows, inputs=inputs, reads={"symbols": [], "timeframes": ["W", "M"], "read": reader})
    # the read, and with it the read-ahead (`script_server_lane.with_reads_ahead`, #5685): the setting chose this timeframe
    assert sorted(set(asked)) == sorted(set(ssl.with_reads_ahead([read])))
    assert any(v is not None for v in out["columns"]["h"])


def test_THE_RULE_is_taught():
    contract = (Path(__file__).resolve().parents[1] / "api" / "data" / "script_lane_contract.md").read_text(encoding="utf-8")
    assert "A HIGHER TIMEFRAME IS A SETTING TOO" in contract and "bar.tf(bar.input.htf" in contract
