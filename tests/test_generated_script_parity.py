"""Generated JavaScript indicators answer the same on the chart and on the server, and no later bar changes a closed one.

An alert reads the server's numbers and the member reads the chart's. `test_script_helpers_reference.py` holds every
`bar.ta` helper called alone; this runs seeded PROGRAMS (`generatedParity/jsGen.js`: helpers over helpers, `bar.set` series,
`bar.state`, loops) over random walks, gaps, flat stretches, missing volume, tiny and huge prices, 1 to 600 bars.
More seeds, by hand: ``python tools/generated_js_parity.py --from 1 --count 1000``.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import generated_js_parity as hunt                                 # noqa: E402
from api.services import script_server_lane as lane                # noqa: E402

FIRST, COUNT = 4001, 18


@pytest.fixture(autouse=True)
def _the_numbers_are_under_test_not_the_clock(monkeypatch):
    monkeypatch.setattr(lane, "TIME_LIMIT_S", 60)
    monkeypatch.setattr(lane, "MEMORY_BYTES", 512 * 1024 * 1024)


@pytest.fixture(scope="module")
def programs():
    return hunt.chart(FIRST, COUNT)


def test_the_server_answers_what_the_chart_does(programs):
    wrong = [row for case in programs for row in hunt.disagreements(case)]
    assert not wrong, json.dumps(wrong[:3])
    values = sum(v is not None for case in programs for run in case["runs"] for c in run.get("columns", {}).values() for v in c)
    assert values > 12000


def test_no_later_bar_changes_a_closed_bar_and_a_longer_history_changes_nothing_a_window_reads(programs):
    assert [(case["seed"], f) for case in programs for f in case["findings"]] == []


def test_the_seeds_reach_what_members_write(programs):
    text = "\n".join(case["source"] for case in programs)
    for word in ("bar.set(", "bar.past(", "bar.state", "for (let", "bar.ta.ema(", "bar.ta.crossover(", "bar.ta.valuewhen(", "??", " ? "):
        assert word in text, word


def test_the_maths_library_parts_only_in_the_last_digit():
    """`Math.log`, `exp`, `tanh` and `cbrt` are the engine's own C library's: the chart's WebAssembly build carries one, the
    server uses the machine's. They may part in the last binary digit, and by no more (the bound is the one
    `test_script_helpers_reference.py` already allows between two builds). The generator leaves them out for this reason:
    `%` or `>` on such a value can turn the last digit into another answer."""
    fns = ("log", "exp", "tanh", "cbrt")
    step = "{ t: ['Math.%s(', { t: ['bar.close / 40'], y: 'num' }, ')'], y: 'num' }"
    outs = ", ".join("{ n: '%s', e: %s }" % (f, step % f) for f in fns)
    source = hunt.conf._node_run(
        hunt.DRIVER.split("const Q = await")[0]
        + f"process.stdout.write(JSON.stringify({{ ok: true, source: gen.printJs({{ steps: [], outs: [{outs}] }}) }}))\n",
        {"engine": str(hunt.ENGINE)})["source"]
    case = hunt.conf._node_run(
        hunt.DRIVER.split("const out = []")[0] + "const { runJs } = await at('__tests__/generatedParity/jsHunt.js')\n"
        "process.stdout.write(JSON.stringify({ ok: true, out: runJs(Q, P.source, P.bars) }))\n",
        {"engine": str(hunt.ENGINE), "source": source, "bars": (bars := hunt.chart(1, 1)[0]["runs"][0]["bars"])})["out"]
    server = hunt.server(source, bars)
    for f in fns:
        assert len(case["columns"][f]) == len(bars) == 600
        for a, b in zip(case["columns"][f], server["columns"][f]):
            assert math.isclose(a, b, rel_tol=2e-15), f


def test_control_a_helper_that_differs_on_the_server_is_seen(programs, monkeypatch):
    real = lane.prelude()
    broken = real.replace("s === null ? null : s / Math.floor(len)", "s === null ? null : s / (Math.floor(len) + 1)", 1)
    assert broken != real
    monkeypatch.setattr(lane, "prelude", lambda: broken)
    assert any(hunt.disagreements(case) for case in programs if "bar.ta.sma(" in case["source"])
