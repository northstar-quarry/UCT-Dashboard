"""⭐ L4 — every chart twin equals its Screener column on the same bars (Studio plan, section 7).

The Screener's column (`screener/technicals.py::compute_technicals`, the nightly value members
filter on) and the twin's chart formula (`chart_twins.TWINS`, run by the same Python evaluator
the server's chart lane uses, `ast_interpret.interpret`) are computed over the SAME daily bars,
and the newest bar's twin value must equal the column to the column's own rounding.

If a window, a smoothing or a rounding moves on either side, this fails, and the word stops
meaning two things only after somebody decides which one it means.
"""
from __future__ import annotations

import datetime as _dt
import math
import random

import pytest

from api.services import ast_interpret
from api.services import chart_twins
from api.services import relative_strength
from api.services.screener import rs_columns, technicals


def _bars(n: int = 320, seed: int = 7, gappy: bool = False) -> list[dict]:
    """A deterministic daily walk with real ranges (and, when `gappy`, overnight gaps, which is
    where ADR and ATR part ways)."""
    rnd = random.Random(seed)
    out, close = [], 100.0
    for i in range(n):
        gap = rnd.uniform(-0.04, 0.04) if (gappy and i % 9 == 0) else rnd.uniform(-0.004, 0.004)
        o = close * (1 + gap)
        c = o * (1 + rnd.uniform(-0.03, 0.03))
        h = max(o, c) * (1 + rnd.uniform(0.0, 0.02))
        l = min(o, c) * (1 - rnd.uniform(0.0, 0.02))
        out.append({"t": f"2025-{1 + i // 28:02d}-{1 + i % 28:02d}" if i < 336 else str(i),
                    "o": round(o, 4), "h": round(h, 4), "l": round(l, 4), "c": round(c, 4),
                    "v": 1_000_000 + rnd.randint(0, 500_000)})
        close = c
    return out


def _last(column):
    for v in reversed(column):
        if v is not None and not (isinstance(v, float) and math.isnan(v)):
            return v
    return None


CASES = [(col, seed, gappy) for col in sorted(chart_twins.TWINS) for seed, gappy in ((7, False), (11, True), (23, True))]


def _dated(bars: list[dict], start: str = "2024-01-02") -> list[dict]:
    """The same bars on consecutive weekdays (an RS join pairs the ticker's bar with the benchmark's by its date)."""
    day, out = _dt.date.fromisoformat(start), []
    for b in bars:
        while day.weekday() >= 5:
            day += _dt.timedelta(days=1)
        out.append({**b, "t": day.isoformat()})
        day += _dt.timedelta(days=1)
    return out


def _benchmark(seed: int) -> list[dict]:
    """The benchmark's own walk (another seed), on the same dates."""
    return _dated(_bars(seed=seed + 1000))


def _screener_value(column: str, bars: list[dict], bench: list[dict]):
    """The Screener's own value of `column` on these bars: the RS build's for a relative-strength column (read against
    the benchmark's bars, as the nightly build hands it SPY's), `compute_technicals`' for every other."""
    if column in chart_twins.SCREENER_RS_COLUMNS:
        return rs_columns.collect_one(bars, bench)[column]
    return technicals.compute_technicals(bars)[column]


def _twin_column(column: str, bars: list[dict], bench: list[dict]):
    return ast_interpret.interpret(chart_twins.TWINS[column], bars, {},
                                   opts={"symbols": {chart_twins.RS_BENCHMARK: bench}})


@pytest.mark.parametrize("column,seed,gappy", CASES)
def test_the_twin_equals_the_screener_column(column, seed, gappy):
    bars, bench = _dated(_bars(seed=seed, gappy=gappy)), _benchmark(seed)
    screener = _screener_value(column, bars, bench)
    assert screener is not None, f"the Screener computed no {column} on these bars"
    twin = _last(_twin_column(column, bars, bench))
    assert twin is not None, f"the twin of {column} computed nothing"
    assert round(twin, 2) == pytest.approx(screener, abs=0.011), (column, twin, screener)


def test_every_twin_is_tested_and_names_only_closed_table_names():
    """A twin added without a parity case cannot slip in: CASES is built from TWINS itself.
    And every name a twin uses is a declared series or function (no new vocabulary)."""
    from api.services import ast_lint
    table = ast_lint.load_table()
    assert {c for c, _, _ in CASES} == set(chart_twins.TWINS)
    known = set((table.get("series") or {})) | set((table.get("functions") or {}))

    def names(node):
        if isinstance(node, dict):
            if node.get("type") in ("series", "call"):
                yield node["name"]
            for a in node.get("args") or []:
                yield from names(a)
    for col, tree in chart_twins.TWINS.items():
        missing = set(names(tree)) - known
        assert not missing, (col, missing)


def test_CONTROL_a_twin_one_bar_off_is_caught():
    """The 2026-11-15 mistake, as a twin: ADR one bar off the Screener's (21 bars where the classic ADR is 20)."""
    bars = _bars(seed=11, gappy=True)
    wrong = chart_twins._adr(21)
    screener = technicals.compute_technicals(bars)["adr_pct"]
    twin = _last(ast_interpret.interpret(wrong, bars, {}))
    assert round(twin, 2) != pytest.approx(screener, abs=0.011)


def test_CONTROL_ADR_and_ATR_are_different_numbers_on_gappy_bars():
    """The two columns the Screener once confused (`technicals._atr_pct`): their twins must not agree."""
    cols = technicals.compute_technicals(_bars(seed=23, gappy=True))
    assert abs(cols["adr_pct"] - cols["atr_pct"]) > 0.05


# ⭐ 2026-11-30 -- MANSFIELD RS: the chart's word is the Screener's column (`rs_columns`' `mansfield`).

def _nodes(node):
    if isinstance(node, dict):
        yield node
        for a in node.get("args") or []:
            yield from _nodes(a)


def test_the_mansfield_twin_is_the_house_definition_by_its_numbers():
    """Its length is the house's (`relative_strength.DEFAULT_MANSFIELD_LENGTH`, the Screener's `MANSFIELD_LENGTH`) and it
    reads the benchmark the RS build is handed: read from the tree, never restated."""
    tree = chart_twins.TWINS["mansfield"]
    assert tree == chart_twins._mansfield(rs_columns.MANSFIELD_LENGTH)
    assert rs_columns.MANSFIELD_LENGTH == relative_strength.DEFAULT_MANSFIELD_LENGTH
    syms = {n.get("value") for n in _nodes(tree) if n.get("type") == "sym"}
    assert syms == {chart_twins.RS_BENCHMARK} == {"SPY"}


def _drawn(v):
    return v is not None and not (isinstance(v, float) and math.isnan(v))


def test_the_mansfield_twin_equals_the_house_column_on_every_bar_it_draws():
    """Not just the newest bar: on every bar the twin draws, the house's own column (`compute_mansfield_columns`, whose
    last value the Screener stores) is the same number, and it draws every bar past the warm-up."""
    bars, bench = _dated(_bars(seed=7)), _benchmark(7)
    house = relative_strength.compute_mansfield_columns(bars, bench, rs_columns.MANSFIELD_LENGTH)["mansfield"]
    twin = _twin_column("mansfield", bars, bench)
    drawn = [i for i, v in enumerate(twin) if _drawn(v)]
    assert drawn == list(range(rs_columns.MANSFIELD_LENGTH - 1, len(bars)))
    for i in drawn:
        assert twin[i] == pytest.approx(house[i], rel=1e-9, abs=1e-9), i


def test_a_missing_benchmark_bar_withholds_the_twin_and_never_draws_another_number():
    """Where SPY has no bar the column's average skips it and the chart's `sma` cannot: the chart draws NOTHING while the
    window holds the gap (never a different number), and the house's number again once the gap leaves it."""
    bars = _dated(_bars(n=520, seed=7))
    bench = _dated(_bars(n=520, seed=1007))
    gap, n = 300, rs_columns.MANSFIELD_LENGTH
    holed = bench[:gap] + bench[gap + 1:]
    house = relative_strength.compute_mansfield_columns(bars, holed, n)["mansfield"]
    twin = _twin_column("mansfield", bars, holed)
    assert not any(_drawn(twin[i]) for i in range(gap, gap + n))
    assert all(_drawn(house[i]) for i in range(gap + 1, gap + n))          # the column does draw there
    drawn = [i for i, v in enumerate(twin) if _drawn(v)]
    assert drawn[-1] == len(bars) - 1 and len([i for i in drawn if i > gap]) >= len(bars) - gap - n - 1
    for i in drawn:                                                         # every number it draws is the house's
        assert twin[i] == pytest.approx(house[i], rel=1e-9, abs=1e-9), i


def test_CONTROL_a_mansfield_on_another_length_or_benchmark_is_caught():
    bars, bench = _dated(_bars(seed=11, gappy=True)), _benchmark(11)
    screener = _screener_value("mansfield", bars, bench)
    weekly = _last(ast_interpret.interpret(chart_twins._mansfield(52), bars, {}, opts={"symbols": {"SPY": bench}}))
    assert round(weekly, 2) != pytest.approx(screener, abs=0.011)
    other = _last(_twin_column("mansfield", bars, _benchmark(12)))
    assert round(other, 2) != pytest.approx(screener, abs=0.011)
