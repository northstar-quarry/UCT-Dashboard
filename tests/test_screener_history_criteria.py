"""The screener history's second layer (asof_columns): each column by the live code's own rule.

h1  stage2 / stage4 / hvc_52w per ticker == breadth_live.compute_metrics' masks on the same bars
h2  chg_pct_3m / chg_pct_6m / rs_return == rs_weighted_return on the cut closes
h3  session_pass: RS places over rs_post_pass's floor, 1..n, prev20 from the change, the stamp
h4  session_pass: UCT ratings ranked over the session (enrich.ratings_fields), helper column dropped
h5  query time: ipo age, lockup, sector RS, industry group rank + 4-week change, RS place a month ago
h6  refusals: a derived column is answerable only when its source column is in the session
h7  backfill versioning: an older entry is rebuilt, a current or nightly one is done
h8  fundamentals ratios: units and the zero-dividend rule; per-share values convert with the splits
"""
from __future__ import annotations

import datetime
import random

import numpy as np
import pytest

from api.services import breadth_live
from api.services import rs_weighted_return as RWR
from api.services.screener import asof_backfill as BF
from api.services.screener import asof_columns as AC
from api.services.screener import asof_scan


def _series(seed: int, n: int, drift: float):
    rnd = random.Random(seed)
    c, v = [50.0], [1_000_000.0]
    for i in range(n - 1):
        c.append(max(1.0, c[-1] * (1 + drift + rnd.gauss(0, 0.015))))
        v.append(max(1.0, rnd.lognormvariate(13.8, 0.4)))
    return c, v


def test_h1_stage_and_hvc_match_the_breadth_masks():
    tickers, closes, vols = [], [], []
    for i in range(240):
        drift = (-0.002, 0.0, 0.002)[i % 3]
        c, v = _series(i, 400, drift)
        if i % 7 == 0:
            v[-1] = max(v) * 1.5                 # a 52-week volume high on the last bar
        tickers.append(f"T{i:03d}")
        closes.append(c)
        vols.append(v)
    C, V = np.array(closes), np.array(vols)
    levels = breadth_live.build_levels(tickers, C[:, :-1], V[:, :-1], 0)
    members: dict = {}
    breadth_live.compute_metrics(levels, {t: C[i, -1] for i, t in enumerate(tickers)},
                                 volumes={t: V[i, -1] for i, t in enumerate(tickers)}, members=members)
    mine = {t: AC.stage_hvc(closes[i], vols[i]) for i, t in enumerate(tickers)}
    for key, col in (("stage2_count", "stage2"), ("stage4_count", "stage4"), ("hvc_52w", "hvc_52w")):
        live = set(members[key])
        ours = {t for t, r in mine.items() if r.get(col) == 1}
        assert ours == live, key
        assert live, f"the fixture must exercise {key}"


def test_h1_too_short_says_nothing():
    c, v = _series(1, 220, 0.002)               # 219 prior bars: no stage
    out = AC.stage_hvc(c, v)
    assert "stage2" not in out and "stage4" not in out


def test_h2_returns_are_the_rs_rule():
    c, v = _series(3, 300, 0.001)
    bars = [{"t": 20200101 + i, "o": x, "h": x, "l": x, "c": x, "v": v[i]} for i, x in enumerate(c)]
    out = AC.ticker_columns(bars, "ABC", "CS", None, None)
    r = RWR.period_returns(c)
    assert out["chg_pct_3m"] == round(r["3m"], 2)
    assert out["chg_pct_6m"] == round(r["6m"], 2)
    assert out["rs_return"] == pytest.approx(RWR.weighted_rs_return(c))
    assert AC.ACCDIS_RATIO in out


def _row(price, dv, m12=50, ibd=60, d20=5, etf=False, **kw):
    return {"price": price, "dollar_vol_30d": dv, "rs_rating_12m": m12, "rs_rating_ibd": ibd,
            "rs_rating_chg_20": d20, "is_etf": etf, **kw}


def test_h3_rs_places_over_the_floor():
    rows = {"AAA": _row(50, 5e7), "BBB": _row(20, 3e7), "CCC": _row(5, 9e7), "DDD": _row(40, 1e7),
            "EEE": _row(30, 6e7, etf=True), "FFF": _row(30, 6e7, m12=None)}
    ratings = {t: {"bars": 260, "score": s, "v1": s, "v3": s, "v6": s, "v12": s}
               for t, s in (("AAA", 1.5), ("BBB", 1.9), ("CCC", 2.5), ("DDD", 3.0), ("EEE", 4.0), ("FFF", 1.7))}
    AC.session_pass(20240105, rows, ratings)
    # floor: price >= 10, $20M+, not an ETF; the overall board also needs the 12-month rating
    assert rows["BBB"]["rs_rating_pos"] == 1 and rows["AAA"]["rs_rating_pos"] == 2
    assert rows["AAA"]["rs_rating_pos_n"] == 2
    for t in ("CCC", "DDD", "EEE", "FFF"):
        assert "rs_rating_pos" not in rows[t]
    assert rows["FFF"]["rs_pos_1m"] == 2          # period boards take liquidity alone
    assert rows["AAA"]["rs_rating_prev20"] == 55
    assert rows["CCC"]["rs_rating_session"] == "2024-01-05"


def test_h4_ratings_rank_over_the_session():
    rnd = random.Random(7)
    rows, ratings = {}, {}
    for i in range(300):
        t = f"S{i:03d}"
        rows[t] = _row(30, 5e7, eps_growth=rnd.uniform(-50, 150), rev_growth=rnd.uniform(-20, 80),
                       op_margin=rnd.uniform(-10, 40), roe=rnd.uniform(-10, 40), rs_return=rnd.uniform(-30, 60),
                       **{AC.ACCDIS_RATIO: rnd.uniform(0.5, 2.0)})
        ratings[t] = {"bars": 260, "score": rnd.random()}
    AC.session_pass(20240105, rows, ratings)
    best = max(rows, key=lambda t: rows[t]["eps_growth"])
    worst = min(rows, key=lambda t: rows[t]["eps_growth"])
    assert rows[best]["rating_eps"] == 99 and rows[worst]["rating_eps"] <= 2
    assert all(AC.ACCDIS_RATIO not in r for r in rows.values())
    assert all(r.get("accdis") in ("A", "B", "C", "D", "E") for r in rows.values())
    assert all("rating_value" not in r for r in rows.values())
    assert all(isinstance(r.get("uct_composite"), int) for r in rows.values())


class _Sess:
    def __init__(self, session, cols: dict):
        self.session, self._c = session, cols
        self.tickers = sorted({t for v in cols.values() for t in v})
        self.columns = set(cols)

    def value(self, col, t):
        return self._c.get(col, {}).get(t)


def test_h5_query_time_columns(monkeypatch):
    from api.services import group_stats as GS
    groups = {f"G{i}": {"industry": "Semis" if i < 6 else "Banks", "sector": "Tech"} for i in range(12)}
    monkeypatch.setattr(GS, "_group_map", lambda: groups)
    now = _Sess(20240126, {"chg_pct_6m": {f"G{i}": (50 if i < 6 else 5) for i in range(12)},
                           "rs_return": {f"G{i}": float(i) for i in range(12)},
                           "rs_rating_pos": {"G0": 3}})
    then = _Sess(20231229, {"chg_pct_6m": {f"G{i}": (1 if i < 6 else 9) for i in range(12)}})
    prev20 = _Sess(20231227, {"rs_rating_pos": {"G0": 9}})
    cal = [20231220, 20231221, 20231222, 20231226, 20231227, 20231228, 20231229, 20240102, 20240103, 20240104,
           20240105, 20240108, 20240109, 20240110, 20240111, 20240112, 20240116, 20240117, 20240118, 20240119,
           20240122, 20240123, 20240124, 20240125, 20240126]
    files = {20231229: then, 20231227: prev20}
    statics = {f"G{i}": {"sector": "Tech", "ipo_date": "2023-11-01", "security_type": "Stock"} for i in range(12)}
    monkeypatch.setattr("api.services.research.ratings_db.SECTOR_MIN_SAMPLE", 5)
    rows = {t: {} for t in now.tickers}
    AC.derive(set(AC.QUERY_DERIVED), 20240126, now, statics, rows, load=files.get, calendar=cal)
    assert rows["G0"]["group_rank"] == 1 and rows["G0"]["group_rank_of"] == 2
    assert rows["G0"]["group_rank_chg_4w"] == 1                 # 2nd four weeks back, 1st now: climbed one
    assert rows["G7"]["group_rank_chg_4w"] == -1
    assert rows["G11"]["sector_rs_pct"] > rows["G0"]["sector_rs_pct"]
    assert rows["G0"]["rs_rating_pos_prev20"] == 9
    assert rows["G0"]["ipo_age_days"] == (datetime.date(2024, 1, 26) - datetime.date(2023, 11, 1)).days
    assert "days_to_lockup" in rows["G0"]


def test_h6_derived_columns_need_their_source():
    assert "sector_rs_pct" not in AC.derivable({"price"})
    assert {"sector_rs_pct", "group_rank", "days_to_lockup"} <= AC.derivable({"rs_return", "chg_pct_6m"})
    sess = _Sess(20240126, {"price": {"A": 1}})
    have = asof_scan.history_columns(sess)
    assert "days_to_lockup" in have and "group_rank" not in have


def test_h7_versioned_entries():
    assert not BF.current_entry({"cols": 170, "n": 3000})            # built before the version stamp
    assert not BF.current_entry({"v": AC.ROW_VERSION - 1})
    assert BF.current_entry({"v": AC.ROW_VERSION})
    assert BF.current_entry({"src": "nightly"})


def test_h8_fundamental_ratios():
    day = datetime.date(2020, 6, 30)
    vals = {"shares_outstanding": 100.0, "eps_diluted_ttm": 2.0, "revenue_ttm": 1000.0, "equity": 400.0,
            "cash": 50.0, "fcf_ttm": 80.0, "operating_cash_flow_ttm": 120.0, "net_income_ttm": 200.0,
            "dividends_per_share_ttm": 0.5, "assets": 900.0}
    out = BF.fund_ratio_columns({}, vals, 40.0, 1593547200.0, day)
    assert out["pb"] == 10.0 and out["book_value_ps"] == 4.0 and out["eps_ttm"] == 2.0
    assert out["earnings_yield"] == 5.0 and out["dividend_yield"] == 1.25 and out["payout_ratio"] == 25.0
    assert out["fcf_yield"] == 2.0 and out["p_fcf"] == 50.0 and out["income_quality"] == 0.6
    none = BF.fund_ratio_columns({}, {**vals, "dividends_per_share_ttm": 0.0}, 40.0, 1593547200.0, day)
    assert "dividend_yield" not in none and "payout_ratio" not in none
    row = {"eps_ttm": 2.0, "book_value_ps": 4.0, "price": 40.0}
    BF.as_traded(row, 3.0)                                            # a later 1-for-3: as traded, 3x
    assert row == {"eps_ttm": 6.0, "book_value_ps": 12.0, "price": 120.0}


# ── earnings dates (earnings_history) ─────────────────────────────────────────

def _zip(tmp_path):
    import json, zipfile
    p = tmp_path / "submissions.zip"
    main = {"tickers": ["BRK-B"], "filings": {
        "recent": {"form": ["8-K", "8-K", "10-Q", "8-K/A"], "items": ["2.02,9.01", "5.07", "", "2.02"],
                   "acceptanceDateTime": ["2024-02-01T21:05:00.000Z", "2024-03-01T12:00:00.000Z",
                                          "2024-02-02T12:00:00.000Z", "2024-02-03T12:00:00.000Z"],
                   "filingDate": ["2024-02-01", "2024-03-01", "2024-02-02", "2024-02-03"]},
        "files": [{"name": "CIK0000001067-submissions-001.json"}]}}
    page = {"form": ["8-K"], "items": ["2.02"], "acceptanceDateTime": ["2015-05-01T11:00:00.000Z"],
            "filingDate": ["2015-05-01"]}
    with zipfile.ZipFile(p, "w") as z:
        z.writestr("CIK0000001067.json", json.dumps(main))
        z.writestr("CIK0000001067-submissions-001.json", json.dumps(page))
        z.writestr("CIK0000009999.json", json.dumps({"tickers": ["ZZZ"], "filings": {"recent": {}}}))
    return p


def test_h9_item_202_8ks_by_ticker(tmp_path):
    from api.services.screener import earnings_history as EH
    got = EH.parse_zip(str(_zip(tmp_path)), ["BRK.B", "ZZZ", "NOPE"], {"BRK-B": 1067, "ZZZ": 9999})
    assert list(got) == ["BRK.B"]
    dates = [d for d, _s in got["BRK.B"]]
    assert dates == ["2015-05-01", "2024-02-01"]                 # Item 2.02 8-Ks only, old pages included
    sessions = dict(got["BRK.B"])
    assert sessions["2015-05-01"] == "bmo"                       # 07:00 ET
    assert sessions["2024-02-01"] == "amc"                       # 16:05 ET, filed the same date
    db = tmp_path / "eh.db"
    EH.write(got, str(db))
    assert EH.built_at(str(db)) is not None and not EH.stale(str(db))


def test_h10_next_and_last_report():
    from api.services.screener import earnings_history as EH
    reps = [(20240201, "amc"), (20240502, "bmo")]
    cols, last = EH.columns_at(reps, 20240215)
    assert cols == {"next_earnings_date": "2024-05-02", "days_to_earnings": 77, "earnings_session": "bmo"}
    assert last == {"report_date": "2024-02-01", "label": None}
    cols, last = EH.columns_at(reps, 20240201)                 # report day: 0 days, and it is the last too
    assert cols["days_to_earnings"] == 0 and last["report_date"] == "2024-02-01"
    cols, last = EH.columns_at(reps, 20240601)
    assert cols == {} and last["report_date"] == "2024-05-02"
    assert EH.columns_at([], 20240601) == ({}, None)


def test_h11_supervisor_waits_for_first_earnings_dates(monkeypatch, tmp_path):
    from api.services.screener import asof_supervisor as sup
    from api.services.screener import earnings_history as EH
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(sup, "other_backfill_running", lambda *a, **k: False)
    monkeypatch.setattr(sup, "memory_fraction", lambda: 0.1)
    monkeypatch.setattr(sup, "_repair_and_coverage", lambda: {})
    monkeypatch.setattr(sup, "refresh_earnings", lambda: {"state": "failed", "rc": 1, "exists": False})
    ran = []
    monkeypatch.setattr(sup, "run_child", lambda w: ran.append(w) or {"rc": 0, "mem_stopped": False, "receipt": {}})
    monkeypatch.setattr(sup, "_alert", lambda *a, **k: None)
    assert sup.tick() == 1800.0 and not ran                     # 1st failure, no table yet: wait
    assert sup.tick() == 1800.0 and not ran
    sup.tick()                                                   # 3rd: go ahead without earnings dates
    assert ran


def test_h12_worker_reads_the_index_once_when_not_held(monkeypatch):
    from api import index_bars
    from api.services.screener import volume_volatility as V
    monkeypatch.setattr(asof_scan, "_VV", {})
    states = iter([{"state": "not_held"}, {"state": "ok", "completed": []}])
    monkeypatch.setattr(V, "index_context", lambda: next(states))
    calls = []
    monkeypatch.setattr(index_bars, "fetch_index_bars", lambda *a, **k: calls.append(a) or {"bars": []})
    assert asof_scan._vv_context() == {"state": "ok", "completed": []}
    assert calls and calls[0][0] == "SPX"
    assert asof_scan._vv_context() is asof_scan._VV["ctx"] and len(calls) == 1     # once per process
