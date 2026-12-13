"""An intraday pack never holds a series on two price bases (2026-12-13, SITM 60m).

The device paints its pack first, and its split guard closes only for a split on the NEXT session: every older split
is trusted to be in the pack's bars. The packs are read from the worker's store, whose intraday rows are adjusted as
of the fetch that wrote them, so a split a few sessions old could sit inside a window as a cliff (SITM's 3:1 packed at
~445 before it and ~148 after, `/api/bars` ~148 throughout: 25 candles redrawn 83 ms after the first paint). Such a
symbol is left out of that timeframe (`basis`), and the server answers it."""
from datetime import date

import pytest

from api.services import bars_sanitize, ffseed, ffseed_format as fmt
from tests.test_ffseed import _ALL, _eth_day, _fake_read, _offline_split_sources, _trading_days  # noqa: F401

ASOF = date(2026, 11, 18)
DAYS = _trading_days(date(2026, 11, 2), 13)
SPLIT = DAYS[8]
ROWS = [b for d in DAYS for b in _eth_day(d, 15)]


def _times(rows, k):
    """The rows before the split session at `k` times their price (the store's old basis)."""
    lo = ffseed._et(rows[0]["t"]).replace(year=SPLIT.year, month=SPLIT.month, day=SPLIT.day, hour=0, minute=0)
    cut = int(lo.timestamp())
    return [dict(b, **{f: round(b[f] * k, 4) for f in "ohlc"}) if b["t"] < cut else b for b in rows]


CLIFF = _times(ROWS, 3.0)


@pytest.fixture
def declared(monkeypatch):
    def put(meta):
        monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda t: meta)
    put({"ipo": None, "splits": [(SPLIT.isoformat(), 3.0)], "spinoffs": []})
    return put


def build(tf, table, syms=("AAA", "BBB")):
    counts = {}
    data, st = ffseed.build_tf(tf, list(syms), ASOF, "B", depth=300, read=_fake_read(table), complete=_ALL,
                               per_symbol=counts)
    return data, st, counts


@pytest.mark.parametrize("tf", ["15", "1"])
def test_a_window_with_an_unapplied_split_is_left_out(declared, tf):
    data, st, counts = build(tf, {("AAA", tf): CLIFF, ("BBB", tf): ROWS})
    assert st["basis"] == 1 and counts["AAA"] == {("basis", None): 1}
    assert set(fmt.read_trailer(data)["symbols"]) == {"BBB"}
    assert ffseed.manifest_entry(tf, "B", data, st)["skipped"]["basis"] == 1


def test_a_series_on_one_basis_is_packed_whether_or_not_a_split_is_declared(declared):
    _d, st, _c = build("15", {("AAA", "15"): ROWS, ("BBB", "15"): ROWS})
    assert st["basis"] == 0 and st["symbols"] == 2
    declared(None)                         # cold metadata: nothing declared, nothing to judge (packed as before)
    _d, st, _c = build("15", {("AAA", "15"): CLIFF, ("BBB", "15"): ROWS})
    assert st["basis"] == 0 and st["symbols"] == 2


def test_a_step_that_is_not_the_declared_split_is_no_reason(declared):
    """The one detector's own bands: a 2x step is not a declared 3:1, and a 3:1 declared far outside the window is
    not looked for."""
    _d, st, _c = build("15", {("AAA", "15"): _times(ROWS, 2.0), ("BBB", "15"): ROWS})
    assert st["basis"] == 0 and st["symbols"] == 2
    declared({"ipo": None, "splits": [("2020-01-02", 3.0)], "spinoffs": []})
    _d, st, _c = build("15", {("AAA", "15"): CLIFF, ("BBB", "15"): ROWS})
    assert st["basis"] == 0 and st["symbols"] == 2


def test_the_daily_is_never_asked(declared, monkeypatch):
    """The served daily is healed by the serve formatter itself (`sanitize_daily_bars`): its pack is what it serves."""
    asked = []
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: asked.append(sym) or [(SPLIT, 3.0)])
    day = [{"t": d.isoformat(), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for d in DAYS]
    _d, st, _c = build("D", {("AAA", "D"): day})
    assert asked == [] and "basis" not in st


def test_a_check_that_cannot_run_packs_the_symbol(declared, monkeypatch):
    def broken(*a, **k):
        raise RuntimeError("no metadata")
    monkeypatch.setattr(bars_sanitize, "_serve_splits", broken)
    _d, st, _c = build("15", {("AAA", "15"): CLIFF, ("BBB", "15"): ROWS})
    assert st["basis"] == 0 and st["symbols"] == 2
