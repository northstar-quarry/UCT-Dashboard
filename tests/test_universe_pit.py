"""Gaps #5 + #8 (2026-11-30) -- sector / industry / theme reads and UCT's volume breadth, POINT IN TIME from the record.

Held here (mutation-proved by ci/mutants/sector-universe.json):
  * POINT-IN-TIME MEMBERSHIP: a stock that changed sector reads its OLD sector's fund before the change date and the
    new one's from it; a session UCT did not record has no value; before the record begins nothing is drawn, and the
    series says where it begins; a recorded session is never re-recorded (the past is never rewritten);
  * THE AGGREGATES ARE THE GROUP JOB'S: industry / theme shares above the 50-day and the industry rank, recorded from a
    real ``group_stats.build`` on invented closes, equal the hand-computed figures;
  * UVOL / DVOL equal a hand-summed fixture, from the SAME masks as the advancing / declining counts
    (``breadth_live.compute_metrics``), and UDR / TRIN are worked from them;
  * REFUSED BY NAME: every code of ``REFUSALS`` is raised by exactly one function and reaches the member;
  * the formula vocabulary, the chart's fetch rewrite and the bars route all read ``READS``.
"""
from __future__ import annotations

import ast
import re
from contextlib import closing
from datetime import date, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest

from api.services import universe_pit as up

ROOT = Path(__file__).resolve().parents[1]
S1, S2, S3, S4 = "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("UNIVERSE_PIT_DB_PATH", str(tmp_path / "universe_pit.db"))
    return tmp_path


def _record(session, members, rows=()):
    with closing(up._connect()) as conn:
        got = up.record_membership(conn, session, members)
        if got["recorded"]:
            up.record_aggregates(conn, session, rows)
            conn.execute("INSERT INTO pit_recorded (record, session, recorded_at) VALUES (?,?,0)",
                         (up.RECORD_GROUPS, session))
        conn.commit()
    return got


CLOSES = {"XLK": {"2026-11-20": 99.0, S1: 100.0, S2: 101.0, S3: 102.0, S4: 103.0},
          "XLC": {"2026-11-20": 49.0, S1: 50.0, S2: 51.0, S3: 52.0, S4: 53.0}}


def _closes(sym):
    return dict(CLOSES.get(sym, {}))


# ── point-in-time membership ─────────────────────────────────────────────────────────────────────────────────────

def test_a_stock_that_changed_sector_reads_its_old_sectors_fund_before_the_change(store):
    _record(S1, {"META": [("sector", "Technology", None)]})
    _record(S2, {"META": [("sector", "Technology", None)]})
    _record(S3, {"META": [("sector", "Communication Services", None)]})
    out = up.build_bars("SECTOR:ETF@META", "D", 5000, closes_of=_closes)
    assert {b["t"]: b["c"] for b in out["bars"]} == {S1: 100.0, S2: 101.0, S3: 52.0}
    assert out["segments"] == [{"from": S1, "through": S2, "sector": "Technology", "etf": "XLK"},
                               {"from": S3, "through": S3, "sector": "Communication Services", "etf": "XLC"}]
    # before the record began nothing is drawn (XLK has a close on 11-20), and the series says where it begins
    assert "2026-11-20" not in {b["t"] for b in out["bars"]}
    assert out["history"].startswith(f"SECTOR:ETF on META begins {S1}")
    assert "never assumed" in out["history"]
    assert out["freshness"]["historyBegins"] == S1 and out["freshness"]["historyBasis"] == "recorded"


def test_a_session_uct_did_not_record_has_no_value(store):
    _record(S1, {"AAPL": [("sector", "Technology", None)]})
    _record(S3, {"AAPL": [("sector", "Technology", None)]})       # S2 never recorded
    out = up.build_bars("SECTOR:ETF@AAPL", "D", 5000, closes_of=_closes)
    assert [b["t"] for b in out["bars"]] == [S1, S3]


def test_the_past_is_never_rewritten(store):
    _record(S2, {"AAPL": [("sector", "Technology", None)]})
    again = _record(S1, {"AAPL": [("sector", "Energy", None)]})
    assert again["recorded"] is False and "not after" in again["why"]
    assert _record(S2, {"AAPL": [("sector", "Energy", None)]})["recorded"] is False
    assert [b["c"] for b in up.build_bars("SECTOR:ETF@AAPL", "D", closes_of=_closes)["bars"]] == [101.0]


def test_a_symbol_uct_never_recorded_holds_nothing_and_says_so(store):
    _record(S1, {"AAPL": [("sector", "Technology", None)]})
    out = up.build_bars("SECTOR:ETF@ZZZZ", "D", closes_of=_closes)
    assert out["bars"] == [] and "holds no values yet" in out["history"]


def test_the_fund_read_carries_the_first_recorded_sector_back_and_says_so(store):
    _record(S1, {"META": [("sector", "Technology", None)], "AAPL": [("sector", "Conglomerates", None)]})
    _record(S2, {"META": [("sector", "Communication Services", None)]})
    out = up.build_bars("SECTOR:FUND@META", "D", 5000, closes_of=_closes)
    # 11-20 is before the record: the first sector recorded, never the newest one
    assert {b["t"]: b["c"] for b in out["bars"]} == {"2026-11-20": 99.0, S1: 100.0, S2: 51.0}
    assert out["segments"] == [
        {"from": "2026-11-20", "through": "2026-11-20", "sector": "Technology", "etf": "XLK", "assumed": True},
        {"from": S1, "through": S1, "sector": "Technology", "etf": "XLK"},
        {"from": S2, "through": S2, "sector": "Communication Services", "etf": "XLC"}]
    assert "is assumed to have held" in out["history"] and "no earlier bar is drawn" not in out["history"]
    # the strict read is untouched, and a stock with no sector recorded has no fund
    assert [b["t"] for b in up.build_bars("SECTOR:ETF@META", "D", closes_of=_closes)["bars"]] == [S1, S2]
    for sym in ("ZZZZ", "AAPL"):
        none = up.build_bars(f"SECTOR:FUND@{sym}", "D", closes_of=_closes)
        assert none["bars"] == [] and "holds no values yet" in none["history"] or none["leftOut"] == {"unmapped": 1}


def test_an_unmapped_sector_is_counted_never_given_another_fund(store):
    _record(S1, {"AAPL": [("sector", "Conglomerates", None)]})
    out = up.build_bars("SECTOR:ETF@AAPL", "D", closes_of=_closes)
    assert out["bars"] == [] and out["leftOut"] == {"unmapped": 1}


def test_every_sector_word_maps_to_the_rs_lines_funds():
    from api.services import licensed_reference as lr
    from api.services import rs_benchmarks as rb
    m = up.sector_etf_map()
    assert set(m) == set(lr.SECTORS) and set(m.values()) == set(rb.SECTOR_PICKS)
    assert up.etf_of_sector("Financial") == "XLF" == up.etf_of_sector("Financial Services")


def test_a_theme_read_uses_the_strongest_recorded_theme(store):
    rows = [("theme", "ai", "a50", 70.0, 9, None), ("theme", "ai", "members", 9, 9, None),
            ("theme", "cloud", "a50", 30.0, 20, None), ("theme", "cloud", "members", 20, 20, None)]
    _record(S1, {"NVDA": [("theme", "cloud", "relevant"), ("theme", "ai", "core")]}, rows)
    assert [b["c"] for b in up.build_bars("THEME:A50@NVDA", "D")["bars"]] == [70.0]   # core before relevant
    assert up.strongest_theme([("a", "core"), ("b", "core")], {"a": 3, "b": 8}) == "b"   # then the most members


# ── the aggregates are the group job's own figures ───────────────────────────────────────────────────────────────

def _sessions(n, last):
    from api.services.session_calendar import is_trading_day
    out, d = [], date.fromisoformat(last)
    while len(out) < n:
        if is_trading_day(d):
            out.append(d.isoformat())
        d -= timedelta(days=1)
    return out[::-1]


def test_recorded_industry_and_theme_shares_and_rank_equal_the_hand_computed_figures(store):
    from api.services import group_stats as gs
    from api.services import group_positioning as gp
    from zoneinfo import ZoneInfo
    days = _sessions(140, S3)
    up_ = lambda k: [(d, 50.0 + 0.1 * i + k) for i, d in enumerate(days)]                    # rising: above every average
    dn_ = lambda k: [(d, 80.0 - 0.1 * i + k) for i, d in enumerate(days)]                    # falling: below every average
    closes = {**{f"S{k}": up_(k) for k in range(4)}, **{f"S{k}": dn_(k) for k in range(4, 6)},
              **{f"B{k}": dn_(k) for k in range(5)}}
    groups = {**{s: {"sector": "Technology", "industry": "Semis"} for s in closes if s.startswith("S")},
              **{s: {"sector": "Financial Services", "industry": "Banks"} for s in closes if s.startswith("B")}}
    capture: dict = {}
    now = datetime(2026, 11, 25, 22, 0, tzinfo=ZoneInfo("America/New_York"))
    answer = gs.build(now, read_closes=lambda s: {"status": "ok", "closes": closes[s]}, symbols=sorted(closes),
                      groups=groups, pause=lambda s: None, yield_s=0, fund_on=False, positioning=lambda g: gp.failed(),
                      capture=capture)
    assert answer["session"] == answer["built_for"] == S3
    themes = {"S0": [("ai", "core")], "S1": [("ai", "core")], "S2": [("ai", "core")], "S3": [("ai", "core")],
              "S4": [("ai", "core")], "B0": [("ai", "core")]}
    got = up.record_group_build(answer, capture, themes_by_sym=themes)
    assert got["recorded"] is True
    one = lambda t: [b["c"] for b in up.build_bars(t, "D")["bars"]]
    assert one("INDUSTRY:A50@S0") == [round(4 / 6 * 100, 1)]          # 4 of Semis' 6 above their 50-day average
    assert one("INDUSTRY:A50@B0") == [0.0]                             # none of Banks' 5
    assert one("SECTOR:A50@S0") == [round(4 / 6 * 100, 1)]
    assert one("THEME:A50@S0") == [round(4 / 6 * 100, 1)]             # S0-S3 of the theme's 6 (S4, B0 below)
    assert one("INDUSTRY:A200@S0") == []                               # 140 closes: no 200-day answer, no value
    assert one("INDUSTRY:RANK@S0") == [1.0] and one("INDUSTRY:RANK@B0") == [2.0]
    # the build's own figure, not a second computation
    semis = answer["kinds"]["industry"]["Semis"]
    assert one("INDUSTRY:A50@S0") == [semis["breadth"]["above50"]["now"]["share"]]


def test_the_evening_build_records_the_session_once_it_is_held(monkeypatch):
    from api.services import group_stats as gs
    answer = {"session": S3, "built_for": S3, "lagging": [], "build": {"cpu_seconds": 0, "prices_cpu_s": 0,
              "filings_cpu_s": 0, "groups_cpu_s": 0, "counts": {}}}
    calls = []
    monkeypatch.setattr(gs, "build", lambda capture=None: (capture.update({"sym_groups": {"X": ()}}), answer)[1])
    monkeypatch.setattr(gs, "too_thin", lambda a: None)
    monkeypatch.setattr(gs, "_save_disk", lambda: None)
    monkeypatch.setattr(up, "record_group_build", lambda a, c: calls.append(("groups", a["session"], dict(c))) or {})
    monkeypatch.setattr(up, "record_volume", lambda s: calls.append(("volume", s)) or {})
    import threading
    try:
        gs._run_build(threading.Event())
    finally:
        gs.reset_for_tests()
    assert calls == [("groups", S3, {"sym_groups": {"X": ()}}), ("volume", S3)]


def test_a_build_whose_closes_lag_its_evening_records_nothing(store):
    got = up.record_group_build({"session": S2, "built_for": S3}, {"sym_groups": {}, "now": {}}, themes_by_sym={})
    assert got["recorded"] is False and up.recorded_sessions(up.RECORD_GROUPS) == []


# ── UCT's up / down volume, from the A/D counts' own masks ───────────────────────────────────────────────────────

def _frame():
    from api.services import breadth_live as bl
    n_dates, tickers = 230, [f"T{i}" for i in range(8)]
    base = np.array([[50.0 + 0.01 * d for _ in tickers] for d in range(n_dates - 1)]).T.copy()
    vol = np.full(base.shape, 1_000.0)
    levels = bl.build_levels(tickers, base, vol, as_of_ts=20261125)
    prev = base[:, -1]
    moves = [1.02, 1.01, 1.03, 1.05, 1.0, 0.99, 0.97, 0.98]           # 4 up, 1 flat, 3 down
    prices = {t: float(prev[i] * moves[i]) for i, t in enumerate(tickers)}
    vols = {t: float(1000 * (i + 1)) for i, t in enumerate(tickers)}
    return levels, prices, vols


def test_uvol_and_dvol_equal_a_hand_summed_fixture(store):
    from api.services import breadth_live as bl
    levels, prices, vols = _frame()
    m = bl.compute_metrics(levels, prices, vols)
    assert (m["advancing"], m["declining"]) == (4, 3)
    assert m["_up_volume"] == 1000 + 2000 + 3000 + 4000                # T0..T3 closed up
    assert m["_down_volume"] == 6000 + 7000 + 8000                     # T5..T7 closed down (T4 flat: neither)
    assert m["up_vol_ratio"] == round(m["_up_volume"] / m["_down_volume"], 2)
    res = {"ok": True, "metrics": m, "universe_from": "server:2026-11-24"}
    assert up.record_volume(S3, compute=lambda d: res)["recorded"] is True
    assert up.record_volume(S3, compute=lambda d: res)["recorded"] is False         # once
    v = lambda t: up.build_bars(t, "D")["bars"][0]["c"]
    assert v("VOL:UVOL") == 10000.0 and v("VOL:DVOL") == 21000.0
    assert v("VOL:UDR") == round(10000 / 21000, 6)
    assert v("VOL:TRIN") == round((4 / 3) / (10000 / 21000), 6)
    assert "UCT's up and down volume" in up.build_bars("VOL:UVOL", "D")["history"]


def test_a_row_the_server_could_not_compute_records_nothing(store):
    assert up.record_volume(S3, compute=lambda d: {"ok": False, "reason": "x"})["recorded"] is False
    assert up.build_bars("VOL:UVOL", "D")["bars"] == []


def test_the_volume_words_say_they_are_ucts_count_not_the_exchanges():
    for t in ("VOL:UVOL", "VOL:DVOL", "VOL:UDR", "VOL:TRIN"):
        assert "UCT's count from its all-symbol daily bars, not the exchange's official figure" in up.READS[t][3]


# ── refused by name ──────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("ticker,tf,code", [
    ("SECTOR:NOPE@AAPL", "D", "universe:unknown"),
    ("SECTOR:ETF", "D", "universe:needs-chart"),
    ("VOL:TRIN@AAPL", "D", "universe:not-chart-scoped"),
    ("SECTOR:ETF@AAPL", "W", "universe:timeframe"),
])
def test_each_refusal_reaches_the_member_by_name(store, ticker, tf, code):
    out = up.build_bars(ticker, tf)
    assert out["bars"] == [] and out["refusal"] == code and up.REFUSALS[code] in out["note"]


def test_every_refusal_code_is_raised_by_exactly_one_function():
    tree = ast.parse(Path(up.__file__).read_text(encoding="utf-8"))
    raised: dict = {}
    for fn in tree.body:
        if isinstance(fn, ast.FunctionDef):
            for node in ast.walk(fn):
                if (isinstance(node, ast.Call) and getattr(node.func, "id", None) == "UniverseRefused"
                        and node.args and isinstance(node.args[0], ast.Constant)):
                    raised.setdefault(node.args[0].value, set()).add(fn.name)
    assert set(raised) == set(up.REFUSALS)
    assert all(len(v) == 1 for v in raised.values()), raised


def test_a_scripts_exchange_volume_is_that_exchanges_and_never_this_modules_universe():
    """(owner 2026-12-26) `USI:UVOL` in a script reads UCT's count over NYSE listings, not `VOL:UVOL`."""
    from api.services import pine_breadth
    r = pine_breadth.resolve("USI:UVOL")
    assert pine_breadth.series_of(r["universe"], r["metric"]) == "NYSE:UVOL"
    assert "Not the exchange's official figure" in pine_breadth.definition(r["universe"], r["metric"])


# ── one list, read everywhere ────────────────────────────────────────────────────────────────────────────────────

def test_the_vocabulary_the_chart_and_the_route_read_the_registry():
    from api.services import formula_data_reads_uct as f
    from api.routers import bars
    reads = {r["ticker"]: r for r in f.derive()}
    for t, (scoped, _k, _m, words) in up.READS.items():
        assert reads[t]["words"] == words and reads[t]["charts"] == ["D"]
        assert reads[t]["family"] == ("uct_universe_symbol" if scoped else "uct_volume_breadth")
        assert bars.is_universe_symbol(f"{t}@AAPL" if scoped else t)
    assert not bars.is_universe_symbol("AAPL") and not bars.is_universe_symbol("UCT:A50")
    js = (ROOT / "app/src/components/chart/engine/memberSeries.js").read_text(encoding="utf-8")
    assert re.search(r"UNIVERSE_SYMBOL_FAMILY = 'uct_universe_symbol'", js)
    # never a breadth-library identity under another name
    from api.services import breadth_symbols
    assert not any(breadth_symbols.is_breadth_symbol(t) for t in up.READS)


def test_the_door_offers_the_sector_fund_and_no_longer_calls_it_not_ours():
    from api.services import definition_conversation as dc
    here = [r["ticker"] for r in dc.data_turn_notes({"tf": "D"}, "relative strength vs its sector ETF")
            .get("data_reads_inside") or []]
    assert "SECTOR:ETF" in here
    assert not dc._BENCHMARK_NOT_OURS.search("its sector") and dc._group_read_named("its sector")
    # it still settles the benchmark question (SPY / QQQ cannot answer it), now because the read exists
    assert dc._benchmark_open({}, "relative strength vs its sector") is False
    assert dc._benchmark_open({}, "relative strength line") is True                  # control: no group named
    assert dc._BENCHMARK_NOT_OURS.search("its peers")                     # peers are not served: still not ours
    assert [g["id"] for g in dc.data_gaps_asked("rs vs an equal weight industry index")] == ["group_index"]
    assert dc.data_gaps_asked("percent of its industry group above the 50 day") == []
