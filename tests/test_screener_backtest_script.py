"""(2026-12-29) `POST /api/screener/backtest` replays a stored JavaScript indicator (a program) as the screen it is,
instead of the 400 "carries no `compute.ast` tree to replay" it answered before.

The store and the bars are stubbed as `tests/test_screener_backtest_runtime.py` stubs them (store tuples with a YYYYMMDD
ts, so `_fmt_sqlite_bars` still runs). The run is the real one: the chart's prelude under QuickJS, through the alert
lane's own value function. Programs here are written for the test in the documented API.
"""
from __future__ import annotations

import datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

pytest.importorskip("quickjs")

from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
from api.routers import screener_backtest as bt
from api.services import alert_user_series as aus
from api.services import bars_sqlite
from api.services import script_server_lane as ssl
from api.services import user_definitions as defs
from api.services.screener import scan_script, script_replay, snapshot_builder

PAID = {"id": "paid1", "role": "member", "plan": "pro"}
DEF_ID = "u_0123456789ab"
WINDOW = {"from": "2024-01-10", "to": "2024-06-28"}

ABOVE_SRC = ("indicator({ outputs: { hit: {} }, compute(bar) { var s = bar.ta.sma('close', 3); "
             "return { hit: s !== null && bar.close > s } } })")
NUM_SRC = "indicator({ outputs: { v: {} }, compute(bar) { return { v: bar.close } } })"
TWO_SRC = "indicator({ outputs: { a: {}, b: {} }, compute(bar) { return { a: bar.close > bar.open, b: 1 } } })"
THROW_SRC = "indicator({ outputs: { hit: {} }, compute(bar) { if (bar.index === 7) throw new Error('boom'); return { hit: true } } })"
LAST_SRC = "indicator({ outputs: { hit: {} }, compute(bar) { return { hit: bar.isLast } } })"
SPY_SRC = ("indicator({ symbols: ['SPY'], outputs: { hit: {} }, compute(bar) { var s = bar.symbol('SPY', 'close'); "
           "return { hit: s !== null && bar.close > s } } })")


def doc(source=ABOVE_SRC, plots=("hit",), **compute):
    return {"schemaVersion": 1, "id": DEF_ID, "version": 1,
            "compute": {"kind": "script", "fn": f"script:{DEF_ID}", "rev": 4, "source": source, "data": [], **compute},
            "meta": {"name": "Above its average"}, "placement": {"target": "pane"}, "inputs": [],
            "plots": [{"key": k, "label": k, "style": "line"} for k in plots]}


def row(document=None, version=3):
    return {"def_id": DEF_ID, "version": version, "user_id": "paid1", "definition": document or doc()}


def _store_rows(seed, n=200):
    """A tape that rises and falls (so the condition is true on some bars and false on others), one per symbol."""
    d0 = datetime.date(2024, 1, 2)
    out, px = [], 20.0 + seed
    for i in range(n):
        d = d0 + datetime.timedelta(days=i)
        px += ((i * (seed + 3)) % 7 - 3) * 0.4
        out.append((d.year * 10_000 + d.month * 100 + d.day, px, px + 1.0, px - 1.0, round(px, 2), 1000.0 + i))
    return out


TAPES = {"AAA": _store_rows(0), "BBB": _store_rows(1)}


@pytest.fixture(autouse=True)
def _fresh():
    from api.services.cache import cache
    cache.delete_prefix("screen_backtest::")
    with bt._INFLIGHT_GUARD:
        bt._INFLIGHT.clear()
    yield
    cache.delete_prefix("screen_backtest::")
    with bt._INFLIGHT_GUARD:
        bt._INFLIGHT.clear()


class Runs:
    """Every run the lane makes, with the bars it was handed."""

    def __init__(self, monkeypatch):
        self.calls = []
        real = ssl.run

        def run(source, bars, *a, **k):
            self.calls.append({"bars": list(bars), "ticker": k.get("ticker"), "settled": k.get("settled", False)})
            return real(source, bars, *a, **k)

        monkeypatch.setattr(ssl, "run", run)


def _app(monkeypatch, stored=None, universe=("AAA", "BBB"), lead=0):
    stored = stored if stored is not None else row()

    def get(user_id, def_id, version=None):
        return dict(stored) if (def_id == stored["def_id"] and str(user_id) == "paid1") else None

    monkeypatch.setattr(defs, "get", get)
    monkeypatch.setattr(defs, "engine_withheld_reason", lambda r, current=None: None)
    monkeypatch.setattr(script_replay, "HISTORY_LEAD", lead)
    monkeypatch.setattr(snapshot_builder, "_load_universe", lambda: list(universe))
    monkeypatch.setattr(bars_sqlite, "get_bars_before", lambda sym, tf, want, to_key: list(TAPES.get(sym) or [])[:want])
    app = FastAPI()
    app.include_router(bt.router)
    app.dependency_overrides[get_current_user] = lambda: dict(PAID)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(PAID)
    return TestClient(app)


def _post(client, qs="", **extra):
    return client.post("/api/screener/backtest" + qs, json={"def_id": DEF_ID, **WINDOW, **extra})


def _lane_column(document, rows):
    """What the alert lane answers on the bars one symbol's replay was handed (asked of the lane again, here)."""
    fn = aus._make_script_value_fn(scan_script.handle(document, "hit"), "hit", document)
    return rows, fn.column(list(rows), None, "D")


def _in_window(t):
    return int(WINDOW["from"].replace("-", "")) <= t <= int(WINDOW["to"].replace("-", ""))


# --- the replay ---------------------------------------------------------------------------------

def test_a_program_replays_as_the_screen_it_is_and_is_not_a_400(monkeypatch):
    runs = Runs(monkeypatch)
    r = _post(_app(monkeypatch))
    assert r.status_code == 200, r.text[:400]
    body = r.json()
    assert body["backtestable"] is True, body
    # filed under the SCREEN's own handle: the key its nightly hits are filed under
    assert body["def_hash"] == scan_script.handle(doc(), "hit") and body["def_hash"].startswith(scan_script.HANDLE_PREFIX)
    assert body["definition"] == {"def_id": DEF_ID, "version": 3, "rev": 4}
    assert body["symbols_tested"] == 2
    assert sorted(c["ticker"] for c in runs.calls) == ["AAA", "BBB"]          # one run a symbol, no second pass


def test_each_bars_answer_is_the_alert_lanes_on_the_same_bars(monkeypatch):
    runs = Runs(monkeypatch)
    body = _post(_app(monkeypatch)).json()
    handed = {c["ticker"]: c["bars"] for c in runs.calls}
    yes = no = holes = 0
    for sym in ("AAA", "BBB"):
        rows, col = _lane_column(doc(), handed[sym])
        assert len(rows) > 100
        for b, v in zip(rows, col):
            if _in_window(b["t"]):
                yes += v == 1.0
                no += v == 0.0
                holes += v is None
    assert yes > 20 and no > 20                                               # the fixture tells a yes from a no
    cov = body["coverage"]
    assert cov["bars_answered"] == yes + no and cov["bars_not_computable"] >= holes
    # CONTROL: another program on the same bars is another answer
    other = doc(ABOVE_SRC.replace("bar.close > s", "bar.close < s"))
    body2 = _post(_app(monkeypatch, row(other))).json()
    assert body2["def_hash"] != body["def_hash"] and body2["signals"] != body["signals"]
    assert body["signals"] + body2["signals"] <= cov["bars_answered"]


def test_the_program_is_handed_the_stores_own_bar_times_not_the_backtests_date_strings(monkeypatch):
    runs = Runs(monkeypatch)
    _post(_app(monkeypatch))
    first = runs.calls[0]["bars"]
    assert first[0]["t"] == 20240102 and first[1]["t"] == 20240103, first[:2]
    assert all(isinstance(b["t"], int) for c in runs.calls for b in c["bars"])
    assert script_replay.store_key("2024-03-11") == 20240311 and script_replay.store_key("2024-03-11T00:00:00Z") == 20240311
    for raw in (20240311, 1_704_153_600.0, None, "soon", "2024-1x-45"):
        assert script_replay.store_key(raw) is raw


def test_the_lead_before_the_window_is_read_so_the_program_is_warm(monkeypatch):
    assert script_replay.HISTORY_LEAD == 250
    seen = []
    client = _app(monkeypatch, lead=40)
    monkeypatch.setattr(bars_sqlite, "get_bars_before",
                        lambda sym, tf, want, to_key: seen.append(want) or list(TAPES[sym])[:want])
    assert _post(client).status_code == 200
    short = list(seen)
    seen.clear()
    from api.services.cache import cache
    cache.delete_prefix("screen_backtest::")
    monkeypatch.setattr(script_replay, "HISTORY_LEAD", 90)
    assert _post(client).status_code == 200
    assert seen and short and seen[0] == short[0] + 50


def test_the_default_study_fits_the_whole_universe_under_the_doors_memory_ceiling():
    # ⚰️ at a 500-bar lead no window at all fits 3,742 symbols under 1.2M bars: every program's default study refused
    end = 20261229
    start = bt.fit_window_start(end, 3742, script_replay.HISTORY_LEAD, 20, bt.DEFAULT_MAX_CELLS)
    assert start is not None and start < 20261129
    assert bt.fit_window_start(end, 3742, 500, 20, bt.DEFAULT_MAX_CELLS) is None          # CONTROL


def test_with_no_window_stated_the_widest_one_is_derived_and_the_program_is_replayed_over_it(monkeypatch):
    client = _app(monkeypatch, lead=script_replay.HISTORY_LEAD)
    monkeypatch.setattr(bt.bars_fetch, "_expected_latest_session_yyyymmdd", lambda: 20240719)
    r = client.post("/api/screener/backtest", json={"def_id": DEF_ID})
    assert r.status_code == 200, r.text[:400]
    body = r.json()
    assert body["window_request"]["derived"] is True and body["backtestable"] is True
    assert body["symbols_tested"] == 2 and body["signals"] > 0


# --- a benchmark, over the same past bars (2026-12-29) -------------------------------------------

def _spy(change, skip=()):
    return [(r[0], px, px + 1, px - 1, px, 5.0) for i, r in enumerate(TAPES["AAA"]) if r[0] not in skip
            for px in [change(i, r[4])]]


def _bench_app(monkeypatch, spy):
    client = _app(monkeypatch, row(doc(SPY_SRC, symbols=["SPY"])))
    monkeypatch.setitem(TAPES, "SPY", spy)
    # the store's NEWEST bars of SPY, which a replay must never read
    from api.services import local_bars
    monkeypatch.setattr(local_bars, "read_bars", lambda *a: pytest.fail("the newest bars of the store were read"))
    return client


def test_a_program_that_reads_a_benchmark_is_replayed_on_the_benchmarks_own_past_bars(monkeypatch):
    runs = Runs(monkeypatch)
    level = 19.9
    r = _post(_bench_app(monkeypatch, _spy(lambda i, px: level)))
    assert r.status_code == 200, r.text[:400]
    body = r.json()
    closes = [b["c"] for c in runs.calls if c["ticker"] in ("AAA", "BBB") for b in c["bars"] if _in_window(b["t"])]
    want = sum(c > level for c in closes)
    assert 20 < want < len(closes) - 20                                       # the fixture tells a yes from a no
    assert body["signals"] == want and body["coverage"]["bars_answered"] == len(closes)
    # CONTROL: it is the benchmark that decides
    from api.services.cache import cache
    cache.delete_prefix("screen_backtest::")
    other = _post(_bench_app(monkeypatch, _spy(lambda i, px: 19.1))).json()["signals"]
    assert other == sum(c > 19.1 for c in closes) != want


def test_a_day_the_benchmark_has_no_bar_of_is_not_computable_never_a_no(monkeypatch):
    whole = _post(_bench_app(monkeypatch, _spy(lambda i, px: 19.9))).json()["coverage"]
    from api.services.cache import cache
    cache.delete_prefix("screen_backtest::")
    gone = {20240201, 20240202, 20240205}
    cov = _post(_bench_app(monkeypatch, _spy(lambda i, px: 19.9, skip=gone))).json()["coverage"]
    assert cov["bars_answered"] == whole["bars_answered"] - 2 * len(gone)
    assert cov["bars_not_computable"] == whole["bars_not_computable"] + 2 * len(gone)


def test_a_weekly_read_of_a_benchmark_is_built_from_the_same_past_bars(monkeypatch):
    runs = Runs(monkeypatch)
    source = SPY_SRC.replace("'close')", "'close', 'W')").replace("['SPY'],", "['SPY'], timeframes: ['W'],")
    weekly = doc(source, symbols=["SPY"], timeframes=["W"])
    client = _bench_app(monkeypatch, _spy(lambda i, px: 19.1 if (i // 15) % 2 else 20.1))
    monkeypatch.setattr(defs, "get", lambda user_id, def_id, version=None: row(weekly))
    body = _post(client).json()
    replayed = [c for c in runs.calls if c["ticker"] in ("AAA", "BBB")]
    held = [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in TAPES["SPY"]]
    monkeypatch.setattr(aus, "_symbol_bars", lambda ticker, tf, want: list(held))   # the alert lane, handed SPY whole
    want = sum(v == 1.0 for c in list(replayed) for b, v in zip(*_lane_column(weekly, c["bars"])) if _in_window(b["t"]))
    assert body["signals"] == want and 20 < want < body["coverage"]["bars_answered"] - 20


@pytest.mark.parametrize("spy", [[], [(20230103, 1.0, 1.0, 1.0, 1.0, 1.0)]])
def test_a_benchmark_with_no_bar_in_the_window_refuses_the_backtest_by_name(monkeypatch, spy):
    runs = Runs(monkeypatch)
    r = _post(_bench_app(monkeypatch, spy))
    assert r.status_code == 409, r.text
    assert r.json()["detail"].startswith(script_replay.GUARD_BENCHMARK + ": ") and "reads SPY" in r.json()["detail"]
    assert runs.calls == []


def test_the_supply_is_the_replays_alone_and_ends_with_it(monkeypatch):
    from api.services import local_bars
    asked = []
    monkeypatch.setattr(local_bars, "read_bars", lambda t, tf, want: asked.append(t) or [{"t": 1, "c": 1.0}])
    monkeypatch.setattr(aus, "_SYMBOL_CACHE", {})
    with aus.symbol_supply(lambda t: [{"t": 2, "c": t}]):
        assert aus._symbol_bars("BRK.B", "D", 9) == [{"t": 2, "c": "BRK-B"}]
    assert asked == [] and aus._SYMBOL_CACHE == {}                            # nothing of it is left for an alert to read
    with pytest.raises(RuntimeError):
        with aus.symbol_supply(lambda t: []):
            raise RuntimeError("a run that stops")
    assert aus._symbol_bars("SPY", "D", 9) == [{"t": 1, "c": 1.0}] and asked == ["SPY"]


# --- the refusals: 409 by name, never a 400, never an empty receipt ------------------------------

@pytest.mark.parametrize("document,guard,says", [
    (doc(TWO_SRC, plots=("a", "b")), script_replay.GUARD_SCREEN, "returns 2"),
    (doc(SPY_SRC.replace("SPY", "TSLA"), symbols=["TSLA"]), script_replay.GUARD_SCREEN, "reads TSLA"),
    (doc(data=["EV-FSI-D0"]), script_replay.GUARD_SCREEN, "UCT data"),          # a read no scan has either
])
def test_a_program_that_cannot_be_replayed_is_refused_at_the_door_by_name_and_runs_nothing(monkeypatch, document, guard, says):
    runs = Runs(monkeypatch)
    client = _app(monkeypatch, row(document))
    for qs in ("", "?background=1"):
        r = _post(client, qs)
        assert r.status_code == 409, r.text
        assert r.json()["detail"].startswith(guard + ": ") and says in r.json()["detail"], r.text
    assert runs.calls == [] and bt._INFLIGHT == set()


# --- UCT data, as a formula's backtest reads it (2026-12-29) ---------------------------------------

def _data_program(did, test):
    return doc("indicator({ data: ['%s'], outputs: { hit: {} }, compute(bar) { const d = bar.data('%s'); "
               "return { hit: d !== null && %s } } })" % (did, did, test), data=[did])


def _data_formula(did, over):
    tree = {"type": "op", "name": ">", "args": [
        {"type": "sym", "value": did, "args": [{"type": "series", "name": "close"}]}, over]}
    return {"schemaVersion": 1, "id": DEF_ID, "version": 1, "meta": {"name": "F", "semantics": 2},
            "compute": {"kind": "ast", "ast": tree, "fn": defs.ast_hash(tree), "rev": 1}, "placement": {"target": "price"},
            "plots": [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}


def _index(monkeypatch, days):
    import calendar
    from api import index_bars
    from api.services import ast_data_supply as fds
    rows = [{"t": calendar.timegm((d // 10000, d // 100 % 100, d % 100, 0, 0, 0)), "o": v, "h": v, "l": v, "c": v, "v": 0}
            for d, v in days]
    monkeypatch.setattr(index_bars, "held_index_bars", lambda sym, tf="D", bars=600: rows)
    fds.clear_cache()


def _both(monkeypatch, program, formula):
    """The program's receipt and the same screen's as a formula, through the one door."""
    from api.services import ast_data_supply as fds
    out = []
    for document in (program, formula):
        fds.clear_cache()
        r = _post(_app(monkeypatch, row(document)))
        assert r.status_code == 200, r.text[:400]
        out.append(r.json())
    return out


SAME = ("signals", "symbols_tested", "coverage", "forward_returns", "baseline")


def test_a_market_series_is_read_on_each_past_day_and_the_receipt_is_the_formulas(monkeypatch):
    days = [(r[0], 20.0 + ((i * 5) % 11 - 5) * 0.3) for i, r in enumerate(TAPES["AAA"])]
    _index(monkeypatch, days)
    runs = Runs(monkeypatch)
    got, want = _both(monkeypatch, _data_program("INDEX:NDX", "d > bar.close"), _data_formula("INDEX:NDX", {"type": "series", "name": "close"}))
    level = dict(days)
    asked = [level[b["t"]] > b["c"] for c in runs.calls for b in c["bars"] if _in_window(b["t"])]
    assert 20 < sum(asked) < len(asked) - 20 and got["signals"] == sum(asked)
    assert {k: got.get(k) for k in SAME} == {k: want.get(k) for k in SAME}


READ_IV = {"type": "sym", "value": "SCR:IV_RANK", "args": [{"type": "series", "name": "close"}]}


def _used(how):
    """The copy a program holds of a saved indicator that reads each stock's IV rank: a program's, a program's that uses
    that one, or a formula's."""
    use = {"alias": "Rank", "def_id": "u_aaaaaaaaaaaa", "output": "v", "version": 1, "reads": {"data": ["SCR:IV_RANK"]}}
    if how == "formula":
        return {**use, "output": "value", "tree": READ_IV, "tree_hash": defs.ast_hash(READ_IV), "semantics": 2}
    use.update(settings={}, source="indicator({ data: ['SCR:IV_RANK'], outputs: { v: {} }, compute(bar) { "
                                   "return { v: bar.data('SCR:IV_RANK') } } })")
    if how == "program":
        return use
    return {**use, "source": "indicator({ uses: ['Rank'], outputs: { v: {} }, compute(bar) { return { v: bar.use('Rank') } } })",
            "uses": [use]}


@pytest.mark.parametrize("how", ["program", "a program inside it", "formula"])
def test_a_saved_indicator_it_uses_reads_the_series_placed_for_the_backtest(monkeypatch, how):
    """Read through a used indicator, the receipt is the one reading it directly gives, and each stock's figure is asked
    for once: a copy that gathered its own would ask again for every stock, and read past the backtest's supply."""
    from api.services import ast_data_supply as fds
    begins = 70
    _figures(monkeypatch, {t: [(r[0], 40.0 + i % 21) for i, r in enumerate(TAPES[t]) if i >= begins] for t in ("AAA", "BBB")})
    asked = []
    real = fds.bars_series
    monkeypatch.setattr(fds, "bars_series", lambda t, *a, **k: asked.append(t) or real(t, *a, **k))
    direct = _post(_app(monkeypatch, row(_data_program("SCR:IV_RANK", "d > 50")))).json()
    assert direct["signals"] > 20 and asked == ["SCR:IV_RANK"] * 2
    asked.clear()
    through = doc("indicator({ uses: ['Rank'], outputs: { hit: {} }, compute(bar) { const d = bar.use('Rank'); "
                  "return { hit: d !== null && d > 50 } } })", data=["SCR:IV_RANK"], uses=[_used(how)])
    got = _post(_app(monkeypatch, row(through)))
    assert got.status_code == 200, got.text[:400]
    assert {k: got.json().get(k) for k in SAME} == {k: direct.get(k) for k in SAME}
    assert asked == ["SCR:IV_RANK"] * 2


def test_a_first_stock_with_no_bars_does_not_blank_the_series_for_the_rest(monkeypatch):
    """⚰️ (2026-12-30) The formula replay read how a day is spelled off the universe's FIRST stock alone. With no bars for
    that one, every other stock's days lined up with nothing: a whole backtest of bars counted as not computable."""
    from api.services import ast_data_supply as fds
    days = [(r[0], 20.0 + ((i * 5) % 11 - 5) * 0.3) for i, r in enumerate(TAPES["AAA"])]
    _index(monkeypatch, days)
    for document in (_data_formula("INDEX:NDX", {"type": "series", "name": "close"}), _data_program("INDEX:NDX", "d > bar.close")):
        seen = []
        for universe in (("AAA", "BBB"), ("AA", "AAA", "BBB")):
            fds.clear_cache()
            seen.append(_post(_app(monkeypatch, row(document), universe=universe)).json())
        assert seen[1]["coverage"]["symbols_missing_bars"] == 1
        assert seen[1]["signals"] == seen[0]["signals"] > 20
        assert seen[1]["coverage"]["bars_answered"] == seen[0]["coverage"]["bars_answered"] > 0


def test_a_day_the_series_cannot_vouch_for_is_counted_as_the_formulas_is(monkeypatch):
    days = [(r[0], 25.0) for i, r in enumerate(TAPES["AAA"]) if not 40 <= i < 60]
    _index(monkeypatch, days)
    got, want = _both(monkeypatch, _data_program("INDEX:NDX", "d > bar.close"), _data_formula("INDEX:NDX", {"type": "series", "name": "close"}))
    assert got["coverage"] == want["coverage"] and got["signals"] == want["signals"]


def _figures(monkeypatch, held):
    from api.services import screener_series

    def build(ticker, tf="D", n=0):
        sym = ticker.split("@")[1] if "@" in ticker else None
        rows = [{"t": "%s-%s-%s" % (str(d)[:4], str(d)[4:6], str(d)[6:]), "o": v, "h": v, "l": v, "c": v, "v": 0}
                for d, v in held.get(sym, [])]
        return {"ticker": ticker, "tf": tf, "bars": rows, "history": "holds no values yet for %s." % sym}
    monkeypatch.setattr(screener_series, "build_bars", build)


def test_each_stocks_own_figure_from_the_day_it_begins_and_one_uct_holds_nothing_for_is_not_tested(monkeypatch):
    begins = 70                                       # a day inside the window: before it nobody can say
    figure = {r[0]: 40.0 + i % 21 for i, r in enumerate(TAPES["AAA"]) if i >= begins}
    _figures(monkeypatch, {"AAA": sorted(figure.items())})
    runs = Runs(monkeypatch)
    got, want = _both(monkeypatch, _data_program("SCR:IV_RANK", "d > 44"), _data_formula("SCR:IV_RANK", {"type": "num", "value": 44}))
    c = got["coverage"]
    assert (c["symbols_tested"], c["symbols_data_not_held"]) == (1, 1)
    assert [run["ticker"] for run in runs.calls] == ["AAA"]                    # nothing is run for the other
    before = sum(_in_window(b["t"]) and b["t"] not in figure for b in runs.calls[0]["bars"])
    assert before > 20 and c["bars_not_computable"] == before                                  # never a "no"
    hits = sum(figure.get(b["t"], 0) > 44 for b in runs.calls[0]["bars"] if _in_window(b["t"]))
    assert got["signals"] == hits < c["bars_answered"]
    assert {k: got.get(k) for k in SAME} == {k: want.get(k) for k in SAME}
    reads = got["method"]["data_reads"]
    assert reads["reads"] == ["SCR:IV_RANK"] and reads["supplied"] == 1 and sum(reads["refused"].values()) == 1


def test_no_stock_with_the_figure_is_the_formulas_named_refusal(monkeypatch):
    _figures(monkeypatch, {})
    got, want = _both(monkeypatch, _data_program("SCR:IV_RANK", "d > 50"), _data_formula("SCR:IV_RANK", {"type": "num", "value": 50}))
    assert got["backtestable"] is False and got["refused"] == want["refused"] == "data_not_held", got
    assert got["detail"] == want["detail"]


def test_a_series_this_server_cannot_read_just_now_refuses_the_backtest_by_name(monkeypatch):
    runs = Runs(monkeypatch)
    _index(monkeypatch, [])
    r = _post(_app(monkeypatch, row(_data_program("INDEX:NDX", "d > 50"))))
    assert r.status_code == 409 and r.json()["detail"].startswith(script_replay.GUARD_READS + ": "), r.text
    assert "INDEX:NDX" in r.json()["detail"] and runs.calls == []


@pytest.mark.parametrize("source,plots,guard,says", [
    (NUM_SRC, ("v",), script_replay.GUARD_CONDITION, "plot `v` is not a true / false condition"),
    (THROW_SRC, ("hit",), "script:runtime", "on AAA: "),
    (LAST_SRC, ("hit",), ssl.GUARD_CHART_END, "bar.isLast"),
])
def test_a_run_that_cannot_be_a_screen_refuses_the_whole_backtest_with_its_symbol(monkeypatch, source, plots, guard, says):
    r = _post(_app(monkeypatch, row(doc(source, plots=plots))))
    assert r.status_code == 409, r.text
    detail = r.json()["detail"]
    assert detail.startswith(guard + ": ") and says in detail and "AAA" in detail, detail


def test_a_plot_named_that_is_not_the_screens_is_refused(monkeypatch):
    client = _app(monkeypatch)
    assert _post(client, plot="hit").status_code == 200
    r = _post(client, plot="other")
    assert r.status_code == 409 and "has no plot 'other'" in r.json()["detail"] and "hit" in r.json()["detail"]


def test_past_the_budget_the_whole_backtest_is_refused_never_reported_in_part(monkeypatch):
    assert script_replay.BUDGET_S == 180.0
    monkeypatch.setattr(script_replay, "BUDGET_S", 0.0)
    r = _post(_app(monkeypatch))
    assert r.status_code == 409, r.text
    assert r.json()["detail"].startswith(script_replay.GUARD_BUDGET + ": ") and "no partial answer" in r.json()["detail"]
    # CONTROL: the time counted is the time spent running, one symbol after another
    ticks = iter(range(0, 1000, 10))
    replay = script_replay.Replay(doc(), "h", "hit", "D", clock=lambda: float(next(ticks)))
    bars = [{"t": f"2024-01-{d:02d}", "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 9.0} for d in range(2, 12)]
    monkeypatch.setattr(script_replay, "BUDGET_S", 15.0)
    assert len(replay.column("AAA", bars)) == 10 and replay.spent == 10.0
    assert len(replay.column("BBB", bars)) == 10 and replay.spent == 20.0
    with pytest.raises(script_replay.ReplayRefused) as exc:
        replay.column("CCC", bars)
    assert exc.value.guard == script_replay.GUARD_BUDGET and "2 symbols done before CCC" in exc.value.sentence
    assert replay.column("DDD", []) == []


def test_a_background_job_that_is_refused_mid_run_says_so_by_guard(monkeypatch):
    client = _app(monkeypatch, row(doc(THROW_SRC)))
    monkeypatch.setattr(bt, "_submit", lambda job, run: _ran(job, run))
    r = _post(client, "?background=1")
    assert r.status_code == 200 and r.json()["status"] == "error", r.text
    assert "script:runtime" in r.json()["detail"]


def _ran(job, run):
    try:
        return {"job": job, **run()}
    except Exception as exc:                                  # noqa: BLE001 -- as `_submit`'s worker records it
        return {"job": job, "status": "error", "detail": f"{type(exc).__name__}: {getattr(exc, 'detail', exc)}"[:300]}


def test_a_formula_and_another_members_program_are_answered_as_before(monkeypatch):
    client = _app(monkeypatch)
    app = client.app
    app.dependency_overrides[get_current_user] = lambda: {**PAID, "id": "someone-else"}
    app.dependency_overrides[get_current_user_with_plan] = lambda: {**PAID, "id": "someone-else"}
    assert _post(client).status_code == 404


# ─── (2026-12-30) a used formula that reads later bars ───────────────────────────────────────────────────────────────

_PIVOT_USER = ("indicator({ uses: ['Swing low'], outputs: { hit: {} }, "
               "compute(bar) { const p = bar.use('Swing low'); return { hit: p !== null } } })")


def _pivot_copy(shift):
    from api.services import definition_uses, user_definitions
    tree = {"type": "call", "name": "pivotlow",
            "args": [{"type": "series", "name": "low"}, {"type": "num", "value": 2}, {"type": "num", "value": 2}]}
    tree = {"type": "offset", "value": shift, "args": [tree]} if shift else tree
    return {"alias": "Swing low", "def_id": "u_00000000f4a1", "version": 1, "output": "value", "name": "Swing low",
            definition_uses.COPY_TREE: tree, "tree_hash": user_definitions.ast_hash(tree), "semantics": 2}


@pytest.mark.parametrize("inside", [False, True])
def test_a_program_that_uses_a_formula_reading_later_bars_is_not_replayed(monkeypatch, inside):
    from api.services import definition_uses as du

    def stored(shift):
        copy = _pivot_copy(shift)
        if not inside:
            return doc(_PIVOT_USER, uses=[copy])
        inner = {"alias": "Swing low", "def_id": "u_00000000f4a2", "version": 1, "output": "hit", "name": "Wrapped",
                 du.COPY_SOURCE: _PIVOT_USER, du.COPY_SETTINGS: {}, du.COPY_USES: [copy],
                 "tree_hash": du.program_copy_hash(_PIVOT_USER, "hit", {}, None, [copy])}
        return doc(_PIVOT_USER, uses=[inner])
    with pytest.raises(script_replay.ReplayRefused) as exc:
        script_replay.spec(stored(0))
    assert exc.value.guard == script_replay.GUARD_LATER
    assert "uses Swing low" in exc.value.sentence and "up to 2 bars after it" in exc.value.sentence
    assert script_replay.spec(stored(2))["plot"] == "hit"                       # CONTROL: read when it was known
