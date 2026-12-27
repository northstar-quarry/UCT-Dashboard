"""The daily sample of the numbers themselves (api/services/number_watch.py), and how the morning message tells it."""
from datetime import date, datetime, timezone

import pytest

from api.services import data_watch as W, number_watch as N

DAY = date(2026, 12, 23)
NOW = datetime(2026, 12, 23, 11, 5, tzinfo=timezone.utc)
NAMES = [f"S{i:03}" for i in range(200)]


@pytest.fixture
def world(monkeypatch, tmp_path):
    """200 companies whose figures agree everywhere; a test bends one."""
    from api.services import short_data
    from api.services.fundamentals_pit import serving
    from api.services.marketcap import pit_serving
    from api.services.research import financial_history
    from api.services.screener import finviz_universe
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    w = {"caps": {s: 9e12 - i * 1e10 for i, s in enumerate(NAMES)}, "ours": {}, "fund": {}, "fa_end": "2026-09-30", "short": {}, "asked": []}
    monkeypatch.setattr(N, "screener_caps", lambda: w["caps"])

    def latest(s):
        w["asked"].append(s)
        return 200, {"date": w.get("date", "2026-12-22"), "company_market_cap": w["ours"].get(s, w["caps"][s] * 1.01)}, None
    monkeypatch.setattr(pit_serving, "latest", latest)
    monkeypatch.setattr(serving, "series_response", lambda s, ids: (200, {"metrics": {"revenue_q": [[1, w["fund"].get(s, 5e9), "2026-09-30", "direct"]]}}, None))
    monkeypatch.setattr(financial_history, "get_history", lambda s: {"dates": [w["fa_end"]], "series": {"revenue": [5e9]}})
    monkeypatch.setattr(short_data, "held_market_rows", lambda: ({"rows": {s: {"pct_float": w["short"].get(s, 4.0)} for s in NAMES}}, "held"))
    monkeypatch.setattr(finviz_universe, "read_short_export", lambda names: {s: {"short_float_pct": 4.2} for s in names})
    return w


def test_figures_that_agree_say_nothing(world):
    got = N.look({}, DAY)
    assert {k: (v["compared"] > 0, v["open"]) for k, v in got.items()} == {k: (True, {}) for k in ("market cap", "company sales", "short interest")}
    assert got["short interest"]["compared"] == len(NAMES)
    assert N.reading(NOW) == {"newest": "2026-12-23"}


def test_each_kind_of_wrong_number_is_named_with_both_figures(world):
    world["ours"]["S000"], world["fund"]["S001"], world["short"]["S150"] = 9e10, 6e9, 25.0
    bad = N.reading(NOW)
    assert bad["names"] == ["company sales S001", "market cap S000", "short interest S150"]
    assert "S000 $90.00 billion here, $9.00 trillion in the Screener" in bad["bad"]
    assert "S001 $6.00 billion in FUND, $5.00 billion in FA" in bad["bad"] and "S150 25.0% of float here, 4.2%" in bad["bad"]


def test_an_old_value_or_a_quarter_one_side_has_not_read_is_not_a_disagreement(world):
    world["ours"]["S000"], world["date"], world["fund"]["S000"], world["fa_end"] = 1e9, "2009-03-31", 1e9, "2026-06-30"
    got = N.look({}, DAY)
    assert got["market cap"]["compared"] == got["company sales"]["compared"] == 0 and not got["market cap"]["open"]


def test_the_sample_moves_on_and_a_wrong_name_is_asked_again_until_it_agrees(world):
    one, two = N.pick(NAMES, DAY, 25, 35), N.pick(NAMES, date(2026, 12, 24), 25, 35)
    assert one[:25] == two[:25] == NAMES[:25] and len(one) == 60 and not set(one[25:]) & set(two[25:])
    seen = {s for d in range(6) for s in N.pick(NAMES, date.fromordinal(DAY.toordinal() + d), 25, 35)}
    assert seen == set(NAMES)
    odd = next(s for s in NAMES if s not in one and s not in two)
    before = {"market cap": {"open": {odd: "wrong"}}}
    assert N.look(before, DAY)["market cap"]["open"] == {}                       # it agrees now
    world["ours"][odd] = 1e9
    assert list(N.look(before, DAY)["market cap"]["open"]) == [odd]


def test_one_stock_that_cannot_be_read_costs_only_itself(world, monkeypatch):
    from api.services.marketcap import pit_serving
    good = pit_serving.latest
    monkeypatch.setattr(pit_serving, "latest", lambda s: 1 / 0 if s == "S000" else good(s))
    got = N.look({}, DAY)["market cap"]
    assert got["failed"] == 1 and got["compared"] == 59


def test_it_looks_once_a_day(world):
    N.reading(NOW)
    n = len(world["asked"])
    N.reading(NOW)
    assert len(world["asked"]) == n


def test_the_message_speaks_of_a_newly_wrong_number_only(world):
    checks = [c for c in W.CHECKS if c.name == W.NUMBERS]
    world["ours"]["S000"] = 9e10
    first = W.look({}, NOW, checks)
    assert W.message(first).startswith("A number on the Terminal may be wrong: two sources disagree on market cap: S000")
    assert "stopped updating" not in W.message(first)
    assert W.message(first, first) is None and W.message(first, first, monday=True)
    world["short"]["S150"] = 25.0
    N._write({**N.read_state(), "day": "2026-01-01"})                             # the next morning
    assert "S150" in W.message(W.look(first, NOW, checks), first)
