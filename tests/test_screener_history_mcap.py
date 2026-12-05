"""Past-day market cap from the MCAP_V1 dataset (owner 12-03): the SEC-derived value was empty before mid-2010 and
missing for ~30% of names after. A session takes the dataset's company market cap when it has one in force, keeps
the SEC-derived price x shares otherwise, and the valuation ratios divide by whichever was used."""
import pytest

from api.services.screener import asof_backfill as B
from api.services.screener import asof_mcap as M


def test_m1_value_at_takes_the_newest_point_on_or_before_the_session_within_five_days():
    series = ([20080613, 20080616, 20080617], [1.0e9, 1.1e9, 1.2e9])
    assert M.value_at(series, 20080616) == 1.1e9
    assert M.value_at(series, 20080618) == 1.2e9                 # the day after the last point
    assert M.value_at(series, 20080622) == 1.2e9                 # 5 calendar days: a weekend + a holiday
    assert M.value_at(series, 20080623) is None                  # stale: never carried further
    assert M.value_at(series, 20080612) is None                  # before the first point
    assert M.value_at(None, 20080616) is None


def test_m2_snapshot_stores_each_ticker_once_and_reads_back(tmp_path):
    calls = []

    def series_fn(t):
        calls.append(t)
        if t == "NOPE":
            return 404, {"detail": "unknown ticker"}, None
        if t == "DOWN":
            return 503, {"detail": "market_cap_unavailable"}, None
        return 200, {"points": [["2008-06-13", 2.0e9], ["2008-06-16", None], ["2008-06-17", 2.2e9]]}, "etag"

    p = M.snapshot(["AAA", "NOPE", "DOWN"], series_fn=series_fn, build_id="B1", root=str(tmp_path))
    got = M.read(p, ["AAA", "NOPE", "DOWN"])
    assert got == {"AAA": ([20080613, 20080617], [2.0e9, 2.2e9])}      # a null point is a gap, not a value
    # a second run asks only for the ticker that was unavailable (a 404 is remembered as empty)
    calls.clear()
    M.snapshot(["AAA", "NOPE", "DOWN"], series_fn=series_fn, build_id="B1", root=str(tmp_path))
    assert calls == ["DOWN"]
    # a new authority build is a new file
    calls.clear()
    M.snapshot(["AAA"], series_fn=series_fn, build_id="B2", root=str(tmp_path))
    assert calls == ["AAA"]


def test_m3_snapshot_without_the_dataset_is_none(monkeypatch):
    from api.services.marketcap import pit_serving

    def down(force=False):
        raise RuntimeError("no authority")
    monkeypatch.setattr(pit_serving, "bound", down)
    assert M.snapshot(["AAA"]) is None
    assert M.read(None, ["AAA"]) == {}


def test_m4_the_dataset_value_wins_and_the_ratios_use_it(monkeypatch):
    from api.services import group_stats_calc
    from api.services.screener import fund_trends
    vals = {"shares_outstanding": 100.0, "revenue_ttm": 500.0, "equity": 250.0, "fcf_ttm": 50.0,
            "operating_cash_flow_ttm": 80.0}
    monkeypatch.setattr(group_stats_calc, "in_force", lambda series, ts, day: series)
    monkeypatch.setattr(fund_trends, "stock_trends", lambda m, ts, day: {})
    metrics = {k: v for k, v in vals.items()}
    sec = B.fund_columns(metrics, 10.0, 20150615)                     # 10 x 100
    assert sec["market_cap"] == pytest.approx(1000.0) and sec["ps"] == pytest.approx(2.0)
    ds = B.fund_columns(metrics, 10.0, 20150615, mcap=2000.0)
    assert ds["market_cap"] == pytest.approx(2000.0)
    assert ds["ps"] == pytest.approx(4.0) and ds["pb"] == pytest.approx(8.0)
    assert ds["p_fcf"] == pytest.approx(40.0) and ds["fcf_yield"] == pytest.approx(2.5)


def test_m5_before_the_sec_store_the_dataset_still_gives_a_market_cap():
    assert B.fund_columns({}, 10.0, 20080616, mcap=3.0e9) == {"market_cap": 3.0e9}
    assert B.fund_columns({}, 10.0, 20080616) == {}


def test_m6_market_cap_is_dollars_and_never_split_converted():
    assert "market_cap" not in B.PRICE_LEVEL_COLUMNS and "market_cap" not in B.SHARE_COUNT_COLUMNS
    row = {"price": 10.0, "market_cap": 3.0e9}
    B.as_traded(row, 40.0)
    assert row["market_cap"] == 3.0e9 and row["price"] == 400.0
