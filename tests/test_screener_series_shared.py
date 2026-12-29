"""(2026-12-27) MORE OF THE SCREENER AS READS (``screener_series.SHARED_READS``: the enterprise value ratios, the debt and
liquidity ratios, the float, the estimate and guidance figures, the RS rating over other windows), each ``SCR:<COLUMN>@<SYMBOL>``.

Held here, on real archive files (mutation-proved by ci/mutants/screener-shared-reads.json):
  * ONE INDEXER PER COLUMN: a shared read is indexed by the metric history job (its record is kept per column and
    year), never by ``screener_series.update_index``;
  * THE SAME PLACEMENT: a session's value is first drawn on the NEXT session's bar, read from that job's panels;
  * WHILE A COLUMN IS STILL BEING INDEXED its history says so, never "the first session the archive holds";
  * A SESSION'S TIME IS WHEN ITS FILE WAS FIRST READ: a column added later does not re-stamp the year;
  * ONE BAR A DAY: a session published late never puts two bars on one day, nor an older session after a newer one;
  * the list itself: every shared read is a screener snapshot column, numeric, served nowhere else under these names,
    and a member's words reach it while an ordinary indicator request is handed none.
"""
from __future__ import annotations

import pytest

from api.services import metric_history as mh
from api.services import screener_series as ss
from api.services.screener import asof_archive

D1, D2, D3 = 20261117, 20261118, 20261119           # Tue, Wed, Thu: drawn on Wed, Thu and Fri
Y0 = 20251230                                        # an earlier year
ROWS = {
    Y0: {"AAPL": {"enterprise_value": 3.0e12, "iv_rank": 10.0, "price": 1.0}},
    D1: {"AAPL": {"enterprise_value": 3.5e12, "ev_sales": 9.0, "iv_rank": 40.0, "index_dow": True, "price": 1.0}, "MSFT": {"price": 2.0}},
    D2: {"AAPL": {"enterprise_value": 3.6e12, "price": 1.0}, "MSFT": {"enterprise_value": 3.1e12, "index_dow": False, "price": 2.0}},
    D3: {"AAPL": {"enterprise_value": 3.7e12, "ev_sales": 9.5, "price": 1.0}, "MSFT": {"price": 2.0}},
}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_SERIES_DIR", str(tmp_path / "series"))
    monkeypatch.setattr(ss, "_r2_get", lambda key: None)
    monkeypatch.setattr(ss, "_r2_put", lambda key, data, ct: True)
    ss._forget(); mh._forget()
    yield tmp_path
    ss._forget(); mh._forget()


def _load(rows=ROWS):
    return lambda s: asof_archive.Session(asof_archive.encode_session(s, rows[s], "nightly")) if s in rows else None


def _metric(sessions, columns=None, at_map=None, rows=ROWS):
    got = mh.update(_load(rows), sessions, at_map or {}, upload=False, columns=columns)
    ss._forget(); mh._forget()
    return got


def _closes(out):
    return {b["t"]: b["c"] for b in out["bars"]}


def test_a_shared_read_is_indexed_by_the_metric_job_and_never_by_the_formula_index(store):
    assert set(ss.SHARED_READS) <= set(mh.indexed_columns()) and not (set(ss.READS) & set(mh.indexed_columns()))
    assert len(mh.indexed_columns()) == len(set(mh.indexed_columns()))
    ss.update_index(_load(), [D1, D2, D3], {}, upload=False)
    ss._forget()
    m = ss.manifest()
    assert "iv_rank" in m["panels"] and not (set(m["panels"]) & set(ss.SHARED_READS))
    assert ss.build_bars("SCR:ENTERPRISE_VALUE@AAPL")["bars"] == []                 # nothing indexed it yet
    assert "still indexing" in ss.build_bars("SCR:ENTERPRISE_VALUE@AAPL")["history"]


def test_a_shared_read_is_drawn_from_the_next_session_out_of_the_metric_panels(store):
    ss.update_index(_load(), [Y0, D1, D2, D3], {}, upload=False)
    _metric([Y0, D1, D2, D3])
    out = ss.build_bars("SCR:ENTERPRISE_VALUE@AAPL")
    assert _closes(out) == {"2025-12-31": 3.0e12, "2026-11-18": 3.5e12, "2026-11-19": 3.6e12, "2026-11-20": 3.7e12}
    assert out["pit"] is True and "refusal" not in out
    assert _closes(ss.build_bars("SCR:EV_SALES@AAPL")) == {"2026-11-18": 9.0, "2026-11-20": 9.5}      # no value, no bar
    assert _closes(ss.build_bars("SCR:INDEX_DOW@AAPL")) == {"2026-11-18": 1.0}                   # a yes / no is 1 / 0
    assert _closes(ss.build_bars("SCR:INDEX_DOW@MSFT")) == {"2026-11-19": 0.0}
    # (a panel holds single precision: the read is said to the seven digits it holds, never 3,499,999,887,360)
    assert out["bars"][1]["c"] == 3.5e12
    # the history is the settled one: the archive's first session, by name
    assert out["history"].startswith("SCR:ENTERPRISE_VALUE on AAPL begins 2025-12-31, the session after 2025-12-30, the first "
                                     "session of UCT's screener history archive")
    assert "still indexing" not in out["history"]
    # and the read indexed here is untouched
    assert _closes(ss.build_bars("SCR:IV_RANK@AAPL")) == {"2025-12-31": 10.0, "2026-11-18": 40.0}


def test_while_its_earlier_years_are_being_indexed_the_history_says_so(store):
    ss.update_index(_load(), [Y0, D1, D2, D3], {}, upload=False)
    # the job has every year for another column, and (newest year first) only 2026 for this one
    _metric([Y0, D1, D2, D3], columns=["ev_sales"])
    _metric([D1, D2, D3], columns=["ev_sales", "enterprise_value"])
    out = ss.build_bars("SCR:ENTERPRISE_VALUE@AAPL")
    assert _closes(out) == {"2026-11-18": 3.5e12, "2026-11-19": 3.6e12, "2026-11-20": 3.7e12}
    assert out["history"] == ("SCR:ENTERPRISE_VALUE on AAPL begins 2026-11-18 for now: UCT is still indexing this column's "
                              "earlier history from its screener archive (the newest years first), so earlier bars may "
                              "follow (each session's value is drawn from the next session, when the nightly build made "
                              "it public).")
    assert "first session" not in out["history"]
    _metric([Y0, D1, D2, D3], columns=["ev_sales", "enterprise_value"])
    assert "still indexing" not in ss.build_bars("SCR:ENTERPRISE_VALUE@AAPL")["history"]


def test_a_column_added_later_keeps_each_sessions_first_time(store, monkeypatch):
    clock = {"t": 1_000.0}
    monkeypatch.setattr(mh.time, "time", lambda: clock["t"])
    _metric([D1, D2], columns=["ev_sales"])
    clock["t"] = 9_000.0
    _metric([D1, D2, D3], columns=["ev_sales", "enterprise_value"])
    rec = mh._own_manifest()["years"]["2026"]
    assert rec["sessions"] == {str(D1): 1_000.0, str(D2): 1_000.0, str(D3): 9_000.0}
    assert rec["columns"] == ["ev_sales", "enterprise_value"]


def test_one_bar_a_day_and_it_is_the_newest_session_known(store):
    from datetime import date
    from api.services import pine_financial as pf
    _metric([D1, D2, D3])
    m = dict(ss._shared_manifest())
    # D1's file was first read after D2's close (a late night): its value is known on D3's bar, where D2's also lands
    late = pf._session_close_utc(date(2026, 11, 18)).timestamp() + 3600
    m["sessions"] = {**m["sessions"], str(D1): late}
    got = ss.series("enterprise_value", "AAPL", m)
    assert [(b["t"], b["c"], b["session"]) for b in got["bars"]] == [
        ("2026-11-19", 3.6e12, "2026-11-18"), ("2026-11-20", 3.7e12, "2026-11-19")]
    days = [b["t"] for b in got["bars"]]
    assert days == sorted(set(days))


def test_the_shared_list_is_snapshot_numbers_no_other_read_holds():
    from api.services.screener import snapshot_db
    assert set(ss.SHARED_READS) <= set(snapshot_db.COLUMNS)
    assert all(kind == "num" for kind, _w in ss.SHARED_READS.values())          # the metric job indexes numbers only
    assert not (set(ss.SHARED_READS) & (set(ss.READS) | set(ss.TEXT_ONLY) | ss.current_only()))
    # ⛔ held from a dated source under another read, computed from the chart's own bars, or kept as traded: not here
    for never in ("gross_margin", "net_margin", "op_margin", "roe", "rs_rank", "rs_rating_ibd", "in_uct20", "pt_target",
                  "short_ratio", "shares_outstanding", "days_to_earnings", "eps_ttm", "adr_pct", "atr_pct", "vol_ratio",
                  "hv_20", "revenue_ps", "book_value_ps", "float_shares", "eps_past_5y_growth", "group_rank",
                  # built exactly by a formula from the chart's own close and a filed figure, on the bar itself
                  "market_cap", "pe_ttm", "ps", "pb", "p_fcf", "earnings_yield", "fcf_yield", "roa", "eps_growth",
                  "rev_growth",
                  # a column whose own name is an everyday word of a request
                  "eps_growth_min_2q", "working_capital", "cash_conversion_cycle", "income_quality",
                  "turned_profit_last", "days_to_ex_div", "eps_yoy_prior", "eps_yoy_low_3", "sales_yoy_low_3"):
        assert never not in ss.SHARED_READS, never
    for col, (_k, words) in ss.SHARED_READS.items():
        assert words == words.strip() and "  " not in words and "—" not in words and len(words) <= 240, col


@pytest.mark.parametrize("phrase,ticker", [
    ("enterprise value", "SCR:ENTERPRISE_VALUE"), ("EV to EBITDA", "SCR:EV_EBITDA"), ("EV/Sales", "SCR:EV_SALES"),
    ("debt to equity", "SCR:DEBT_TO_EQUITY"), ("short interest percent of float", "SCR:SHORT_FLOAT_PCT"),
    ("float percent", "SCR:FLOAT_PCT"), ("return on invested capital", "SCR:ROIC"),
    ("dividend payout ratio", "SCR:PAYOUT_RATIO"), ("interest coverage", "SCR:INTEREST_COVERAGE"),
    ("quick ratio", "SCR:QUICK_RATIO"), ("EPS guidance", "SCR:GUIDE_EPS_VS_EST"),
    ("post earnings drift", "SCR:POST_EARN_DRIFT_5D"), ("dividend yield", "SCR:DIVIDEND_YIELD"),
])
def test_a_members_words_reach_the_shared_read_first(phrase, ticker):
    from api.services import definition_conversation as dc
    got = [r["ticker"] for r in dc.data_turn_notes({"tf": "D"}, phrase)["data_reads_inside"]]
    assert got[0] == ticker


#: Everyday words of a chart request. A turn is handed every read that shares a word with it, so a definition that says
#: one is handed to requests that have nothing to do with it (⚰️ "zero" put the acceleration counts in the turn of a
#: pasted script that drew a zero line, 2026-12-28).
EVERYDAY = ("zero", "line", "lines", "plot", "cross", "crosses", "crossing", "average", "moving", "signal", "histogram",
            "color", "colour", "band", "bands", "candle", "candles", "arrow", "label", "background", "above", "below",
            "over", "under", "count", "row", "up", "down", "high", "low", "close", "open", "volume", "bar", "bars")


def test_no_shared_read_is_defined_in_the_everyday_words_of_a_chart_request():
    import re
    for column, (_kind, words) in ss.SHARED_READS.items():
        said = set(re.findall(r"[a-z0-9]+", (column.replace("_", " ") + " " + words).lower()))
        assert not said & set(EVERYDAY), (column, sorted(said & set(EVERYDAY)))


@pytest.mark.parametrize("plain", ["plot the 21 EMA", "on the 5 min chart show VWAP", "MACD histogram 12 26 9",
                                   "RSI 14 with a 50 line", "plot a zero line and color the histogram",
                                   "plot Diff = diff; plot Sig = sig; plot Zero = 0;", "50 day moving average",
                                   "volume above its average", "count the bars in a row above the 10 EMA",
                                   "bollinger bands 20 2"])
def test_an_ordinary_indicator_request_is_handed_no_shared_read(plain):
    """⛔ The matcher hands a turn every read that shares a word with the request: a shared read's words carry no
    number and no everyday word the vocabulary did not already hold."""
    from api.services import definition_conversation as dc
    got = {r["ticker"] for r in dc.data_turn_notes({"tf": "D"}, plain).get("data_reads_inside") or []}
    assert not (got & {ss.ticker_of(c) for c in ss.SHARED_READS})
