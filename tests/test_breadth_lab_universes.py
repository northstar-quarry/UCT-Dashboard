"""Breadth Lab, owner 2026-12-06: every universe, `among` (sector / industry / market cap), VWAP, RSI, opening range."""
import json
import sqlite3
import zlib

import numpy as np
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_live as bl

TICKERS = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"]
UCT = 4                                     # AAA..DDD are UCT; EEE / FFF only in the other universes
SECTORS = ["Energy", "Technology"]
INDUSTRIES = ["Oil & Gas E&P", "Semiconductor Equipment & Materials", "Semiconductors", "Software - Application"]


@pytest.fixture(autouse=True)
def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "custom.db"))
    db = tmp_path / "screener.db"
    with sqlite3.connect(db) as c:
        c.execute("CREATE TABLE screener_rows (ticker TEXT, sector TEXT, industry TEXT, theme TEXT, market_cap REAL)")
        c.executemany("INSERT INTO screener_rows VALUES (?,?,?,?,?)", [
            ("AAA", "Technology", "Semiconductors", "AI Infrastructure", 5e11),
            ("BBB", "Technology", "Software - Application", None, 2e9),
            ("CCC", "Energy", "Oil & Gas E&P", "Nuclear", 8e9),
            ("DDD", "Technology", "Semiconductor Equipment & Materials", "AI Infrastructure", 3e10),
            ("EEE", "Energy", "Oil & Gas E&P", "Nuclear", 5e8), ("FFF", "Technology", "Semiconductors", None, 1.2e9)])
    monkeypatch.setenv("SCREENER_DB_PATH", str(db))
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setattr(bc, "_start_epoch", lambda d, m=5: 0)
    bc.reset()
    yield
    bc.reset()


def _uct_levels(tickers=TICKERS[:UCT]):
    n = len(tickers)
    return {"tickers": list(tickers), "prev_close": np.full(n, 100.0), "ema20_prev": np.full(n, 100.0),
            "max52": np.full(n, 120.0), "max52_ok": np.ones(n, bool), "min52": np.full(n, 80.0),
            "min52_ok": np.ones(n, bool), "max20": np.full(n, 110.0), "max20_ok": np.ones(n, bool),
            "min20": np.full(n, 90.0), "min20_ok": np.ones(n, bool), "vol_avg20": np.full(n, 1000.0),
            "sma_prev_sum": {w: np.full(n, 100.0 * (w - 1)) for w in bc.SMA_WINDOWS},
            "sma_ok": {w: np.ones(n, bool) for w in bc.SMA_WINDOWS},
            "back": {5: np.full(n, 95.0), 21: np.full(n, 90.0), 65: np.full(n, 85.0)},
            "rsi_ag14": np.full(n, 1.0), "rsi_al14": np.full(n, 1.0)}


def _universes(monkeypatch):
    """The US / NYSE / Nasdaq state: a union over all six, US = all, NYSE = CCC EEE, Nasdaq = the rest."""
    from api.services import breadth_live_universes as blu
    st = {"union": list(TICKERS), "levels_today": _uct_levels(TICKERS),
          "members": {"us": list(TICKERS), "nyse": ["CCC", "EEE"], "nasdaq": ["AAA", "BBB", "DDD", "FFF"]}}
    monkeypatch.setattr(blu, "serving", lambda: True)
    monkeypatch.setitem(blu._state, "value", st)
    return st


def _wide_frame(monkeypatch, price, high=None, low=None, vwap=None):
    _universes(monkeypatch)
    lv = bc.wide_levels(_uct_levels())
    d = lambda xs: dict(zip(TICKERS, xs))                                      # noqa: E731
    n = len(TICKERS)
    fr = bc.build_frame(lv, d(price), d([100.0] * n), d(high or [110.0] * n), d(low or [95.0] * n),
                        d([500.0] * n), d(vwap or [100.0] * n))
    return fr, lv


ABOVE_VWAP = {"cmp": [{"field": "price"}, ">", {"field": "vwap"}]}


def _value(rule, fr, lv, **kw):
    return bc.live_values({"k": bc.validate(rule)}, fr, lv, **kw).get("k")


# ── universes ──────────────────────────────────────────────────────────────────────────────────────────

def test_a_minute_holds_every_universe_and_uct_counts_as_before(monkeypatch):
    fr, lv = _wide_frame(monkeypatch, [101, 99, 101, 99, 101, 101])
    # UCT's rows first, then the names only the union has, then the market ETFs (in no universe)
    assert lv["tickers"] == TICKERS + list(bc.MARKET_ETFS)
    rule = {"measure": "count", "when": ABOVE_VWAP}
    assert _value(rule, fr, lv) == 2                         # UCT: AAA CCC (EEE / FFF are not UCT)
    assert _value({**rule, "universe": "us"}, fr, lv) == 4
    assert _value({**rule, "universe": "nyse"}, fr, lv) == 2                    # CCC EEE
    assert _value({**rule, "universe": "nasdaq", "measure": "pct"}, fr, lv) == 50.0   # AAA FFF of 4


def test_uct_rules_keep_their_key_and_unknown_universes_are_refused():
    r = bc.validate({"measure": "count", "when": ABOVE_VWAP, "universe": "uct"})
    assert "universe" not in r                               # a rule saved before 12-06 has the same key
    with pytest.raises(bc.RuleError):
        bc.validate({"measure": "count", "when": ABOVE_VWAP, "universe": "amex"})


def test_without_the_universes_state_only_uct_is_recorded_and_other_universes_read_no_value():
    lv = bc.wide_levels(_uct_levels())
    assert lv["tickers"][:UCT] == TICKERS[:UCT] and lv["tickers"][UCT:] == list(bc.MARKET_ETFS)
    d = lambda xs: dict(zip(TICKERS[:UCT], xs))                                # noqa: E731
    fr = bc.build_frame(lv, d([101] * 4), d([100] * 4), d([110] * 4), d([95] * 4), d([1] * 4), d([100] * 4))
    assert _value({"measure": "count", "when": ABOVE_VWAP}, fr, lv) == 4
    assert _value({"measure": "count", "when": ABOVE_VWAP, "universe": "us"}, fr, lv) is None


def test_the_kill_switch_keeps_uct_only(monkeypatch):
    _universes(monkeypatch)
    monkeypatch.setenv("BREADTH_CUSTOM_UNIVERSES", "0")
    assert bc.wide_levels(_uct_levels())["tickers"] == TICKERS[:UCT] + list(bc.MARKET_ETFS)


# ── among: sector / industry / market cap ──────────────────────────────────────────────────────────────

def test_among_narrows_first_and_pct_is_out_of_those_stocks(monkeypatch):
    fr, lv = _wide_frame(monkeypatch, [101, 99, 101, 101, 101, 99])
    tech = {"is": ["sector", ["technology"]]}                 # case-insensitive
    rule = bc.validate({"measure": "pct", "universe": "us", "among": tech, "when": ABOVE_VWAP})
    assert rule["among"] == {"is": ["sector", ["Technology"]]}
    assert _value(rule, fr, lv) == 50.0                       # tech: AAA BBB DDD FFF → AAA DDD above
    semis = bc.validate({"measure": "count", "universe": "us", "among": {"is": ["industry", ["semiconductor"]]},
                         "when": ABOVE_VWAP})
    assert semis["among"]["is"][1] == ["Semiconductor Equipment & Materials", "Semiconductors"]   # a word matches both
    assert _value(semis, fr, lv) == 2                         # AAA DDD (FFF is below)
    with pytest.raises(bc.RuleError):
        bc.validate({"measure": "count", "among": {"is": ["sector", ["Crypto"]]}, "when": ABOVE_VWAP})


def test_market_cap_moves_with_the_price_and_reads_in_dollars(monkeypatch):
    fr, lv = _wide_frame(monkeypatch, [100, 100, 100, 100, 100, 250])
    big = {"measure": "count", "universe": "us", "when": {"cmp": [{"field": "market_cap"}, ">=", {"num": 2e9}]}}
    assert _value(big, fr, lv) == 5                           # FFF 1.2B at 2.5x its close = 3B; EEE stays 0.5B
    assert "market cap is at or above $2B" in bc.readback(bc.validate(big))


# ── RSI ────────────────────────────────────────────────────────────────────────────────────────────────

def _rsi_reference(closes, n=14):
    d = np.diff(closes)
    g, lo = np.maximum(d, 0), np.maximum(-d, 0)
    ag, al = g[:n].mean(), lo[:n].mean()
    for x, y in zip(g[n:], lo[n:]):
        ag, al = (ag * (n - 1) + x) / n, (al * (n - 1) + y) / n
    return 100 - 100 / (1 + ag / al)


def test_wilder_state_matches_the_textbook_rsi_and_skips_gaps():
    rng = np.random.default_rng(7)
    closes = 100 * np.exp(np.cumsum(rng.normal(0, 0.02, 60)))
    frame = np.vstack([closes, np.r_[np.nan * np.ones(10), closes[10:]], np.r_[closes[:5], [np.nan] * 55]])
    ag, al = bl.wilder_state(frame, 14)
    assert 100 - 100 / (1 + ag[0] / al[0]) == pytest.approx(_rsi_reference(closes))
    assert 100 - 100 / (1 + ag[1] / al[1]) == pytest.approx(_rsi_reference(closes[10:]))   # starts at its first close
    assert np.isnan(ag[2])                                    # under 14 changes: no RSI


def test_the_live_rsi_is_one_more_wilder_step_at_the_price_now(monkeypatch):
    rng = np.random.default_rng(3)
    closes = 100 * np.exp(np.cumsum(rng.normal(0, 0.02, 40)))
    ag, al = bl.wilder_state(closes[None, :-1], 14)
    lvs = _uct_levels(["AAA"])
    lvs.update(prev_close=closes[None, -2].copy(), rsi_ag14=ag, rsi_al14=al)
    fr = bc.build_frame(lvs, {"AAA": closes[-1]}, {"AAA": 1}, {"AAA": 999}, {"AAA": 1}, {"AAA": 1})
    frs = np.stack([np.asarray(fr[k], dtype=np.float64) for k in bc.FRAME_KEYS])
    lv = np.stack([np.asarray(a, dtype=np.float64) for a in bc._level_arrays(lvs)])
    assert bc._field("rsi_14", frs, lv)[0] == pytest.approx(_rsi_reference(closes))


# ── opening range ──────────────────────────────────────────────────────────────────────────────────────

def test_an_opening_range_line_starts_once_the_range_is_set(monkeypatch):
    _universes(monkeypatch)
    lv = bc.wide_levels(_uct_levels())
    day = "2026-12-07"
    t0 = bc._open_epoch(day)
    d = lambda xs: dict(zip(TICKERS, xs))                                      # noqa: E731
    n = len(TICKERS)
    for m in range(1, 21):                                    # 9:31 … 9:50; the 15-minute range is set at 9:45
        hi = 105.0 if m <= 15 else 108.0
        px = 104.0 if m <= 15 else (107.0 if m >= 17 else 104.0)
        fr = bc.build_frame(lv, d([px] * n), d([100.0] * n), d([hi] * n), d([99.0] * n), d([1.0] * n), d([100.0] * n))
        bc.record_frame(day, fr, lv, now=t0 + 60 * m + 2)
    rule = bc.validate({"measure": "count", "universe": "us",
                        "when": {"cmp": [{"field": "price"}, ">", {"field": "or_high_15"}]}})
    assert bc.start_minutes(rule) == 15 and bc.late_start(rule)
    monkeypatch.setattr(bc, "_start_epoch", lambda dd, m=5: bc._open_epoch(dd, m))
    p = bc.path(rule, day)
    assert p["points"][0]["t"] >= t0 + 15 * 60               # nothing before 9:45
    assert [x["v"] for x in p["points"]][:2] == [0, 0] and p["points"][-1]["v"] == n   # broke out after 9:46
    who = bc.members(rule, day)
    assert who["total"] == n


def test_a_range_mark_that_was_not_recorded_is_no_range(monkeypatch):
    _universes(monkeypatch)
    lv = bc.wide_levels(_uct_levels())
    day = "2026-12-07"
    t0 = bc._open_epoch(day)
    d = lambda xs: dict(zip(TICKERS, xs))                                      # noqa: E731
    n = len(TICKERS)
    for m in (1, 2, 10):                                      # a gap over 9:35: the 5-minute range is unknown
        fr = bc.build_frame(lv, d([200.0] * n), d([100.0] * n), d([201.0] * n), d([99.0] * n), d([1.0] * n),
                            d([100.0] * n))
        bc.record_frame(day, fr, lv, now=t0 + 60 * m)
    rule = bc.validate({"measure": "count", "universe": "us",
                        "when": {"cmp": [{"field": "price"}, ">", {"field": "or_low_5"}]}})
    assert all(x["v"] == 0 for x in bc.path(rule, day)["points"])


# ── storage ────────────────────────────────────────────────────────────────────────────────────────────

def test_a_minute_stored_before_vwap_and_universes_reads_them_as_unknown():
    n = 4
    old_frame = zlib.compress(np.ones((5, n), dtype=np.float32).tobytes(), 3)           # 5 rows: no vwap
    arr = bc._unpack(old_frame, len(bc.FRAME_KEYS), n)
    assert arr.shape == (len(bc.FRAME_KEYS), n) and np.isnan(arr[bc._FI["vwap"]]).all()
    old_lv = np.ones((len(bc._LEVEL_ROWS) - len(bc._EXTRA_LEVELS), n), dtype=np.float32)
    lv = bc._unpack(zlib.compress(old_lv.tobytes(), 3), len(bc._LEVEL_ROWS), n)
    assert bc._universe_mask({"universe": "uct"}, lv).all()             # an old block is all UCT…
    assert not bc._universe_mask({"universe": "us"}, lv).any()          # …and no other universe


def test_the_categories_are_stored_with_the_session_and_read_back(monkeypatch):
    fr, lv = _wide_frame(monkeypatch, [101, 99, 101, 101, 101, 99])
    bc.record_frame("2026-12-07", fr, lv, now=5_000)
    rule = bc.validate({"measure": "count", "universe": "us", "among": {"is": ["sector", ["Energy"]]},
                        "when": ABOVE_VWAP})
    assert bc.path(rule, "2026-12-07")["last"]["value"] == 2            # CCC EEE
    with bc._conn() as c:
        body = json.loads(c.execute("SELECT body FROM session_meta").fetchone()[0])
    assert body["vocab"]["sector"] == SECTORS and body["vocab"]["industry"] == INDUSTRIES


# ── words ──────────────────────────────────────────────────────────────────────────────────────────────

def test_the_readback_names_the_universe_and_the_narrowing():
    r = bc.validate({"measure": "pct", "universe": "us", "among": {"is": ["sector", ["Technology"]]},
                     "when": ABOVE_VWAP})
    assert bc.readback(r) == ("Each minute, among U.S. stocks where its sector is Technology, the % where price now "
                              "is above today's VWAP.")
    assert bc.readback(bc.validate({"measure": "count", "when": ABOVE_VWAP})) == (
        "Each minute, the number of stocks where price now is above today's VWAP.")


def test_templates_leave_narrowed_asks_to_the_model_and_take_a_named_universe():
    assert bc.template("tech stocks above the 50-day") is None
    assert bc.template("semiconductors above vwap") is None              # an industry name
    assert bc.template("above vwap and up 2% from the open") is None
    hit = bc.template("% of Nasdaq stocks above VWAP")
    assert hit["rule"] == {"measure": "pct", "when": ABOVE_VWAP, "universe": "nasdaq"}
    out = bc.compile_text("above the 50-day", universe="nyse")
    assert out["rule"]["universe"] == "nyse"                              # the dropdown, when the words name none
    assert bc.compile_text("Nasdaq stocks above the 50-day", universe="nyse")["rule"]["universe"] == "nasdaq"


def test_the_model_is_told_the_category_names():
    prompt = bc._system()
    assert "Sector names: Energy; Technology." in prompt and "Semiconductors" in prompt


def test_a_metric_lists_its_universe_and_start(monkeypatch):
    m = bc.save_metric("u1", "Tech ORB", {"measure": "count", "universe": "nasdaq",
                                          "when": {"cmp": [{"field": "price"}, ">", {"field": "or_high_30"}]}})
    assert m["universe"] == "nasdaq" and m["start_min"] == 30 and m["late_start"] is True


def test_an_opening_range_can_be_any_length_from_1_to_390_minutes():
    for n, words, start in ((3, "3-minute", 3), (10, "10-minute", 10), (45, "45-minute", 45), (60, "1-hour", 60),
                            (120, "2-hour", 120), (1, "1-minute", 1), (390, "390-minute", 390)):
        r = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": f"or_high_{n}"}]}})
        assert f"the {words} opening range high" in bc.readback(r)
        assert bc.start_minutes(r) == start
    for bad in ("or_high_0", "or_high_391", "or_mid_5", "or_high_05"):
        with pytest.raises(bc.RuleError):
            bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": bad}]}})


def test_a_3_minute_range_is_read_at_933(monkeypatch):
    _universes(monkeypatch)
    lv = bc.wide_levels(_uct_levels())
    day = "2026-12-07"
    t0 = bc._open_epoch(day)
    d = lambda xs: dict(zip(TICKERS, xs))                                      # noqa: E731
    n = len(TICKERS)
    for m in range(1, 8):                                     # the high is 102 through 9:33, then 106
        hi = 102.0 if m <= 3 else 106.0
        fr = bc.build_frame(lv, d([104.0] * n), d([100.0] * n), d([hi] * n), d([99.0] * n), d([1.0] * n),
                            d([100.0] * n))
        bc.record_frame(day, fr, lv, now=t0 + 60 * m + 2)
    rule = bc.validate({"measure": "count", "universe": "us",
                        "when": {"cmp": [{"field": "price"}, ">", {"field": "or_high_3"}]}})
    monkeypatch.setattr(bc, "_start_epoch", lambda dd, m=5: bc._open_epoch(dd, m))
    pts = bc.path(rule, day)["points"]
    assert pts[0]["t"] >= t0 + 180 and pts[-1]["v"] == n     # above the 9:33 range high (102)


# ── the by-sector card (owner 2026-12-06, option A) ─────────────────────────────────────────────────────

def test_a_metric_split_by_sector_gives_each_sector_now_and_at_the_start(monkeypatch):
    _universes(monkeypatch)
    lv = bc.wide_levels(_uct_levels())
    d = lambda xs: dict(zip(TICKERS, xs))                                      # noqa: E731
    n = len(TICKERS)
    for t, px in ((1_000, [99, 99, 99, 99, 99, 99]), (2_000, [101, 99, 101, 101, 101, 99])):
        fr = bc.build_frame(lv, d(px), d([100.0] * n), d([110.0] * n), d([95.0] * n), d([1.0] * n), d([100.0] * n))
        bc.record_frame("2026-12-07", fr, lv, now=t)
    rule = bc.validate({"measure": "pct", "universe": "us", "by": "sector", "when": ABOVE_VWAP})
    rows = {r["name"]: r for r in bc.breakdown(rule, "2026-12-07")["rows"]}
    assert rows["Technology"]["value"] == 50.0 and rows["Technology"]["open"] == 0.0 and rows["Technology"]["of"] == 4
    assert rows["Energy"]["value"] == 100.0                                    # CCC EEE
    who = bc.members(bc.in_category(rule, "sector", "Technology"), "2026-12-07")
    assert sorted(who["tickers"]) == ["AAA", "DDD"]
    assert bc.save_metric("u1", "VWAP by sector", rule)["by"] == "sector"
    with pytest.raises(bc.RuleError):
        bc.validate({"measure": "pct", "by": "ticker", "when": ABOVE_VWAP})


def test_a_split_metric_says_so():
    r = bc.validate({"measure": "pct", "by": "sector", "when": ABOVE_VWAP})
    assert bc.readback(r).endswith("above today's VWAP, split by sector.")


def test_the_bars_tick_on_the_tip_to_the_same_numbers_their_minute_will_store(monkeypatch):
    fr, lv = _wide_frame(monkeypatch, [101, 99, 101, 101, 101, 99])
    rule = bc.validate({"measure": "pct", "universe": "us", "by": "sector", "when": ABOVE_VWAP})
    line = bc.validate({"measure": "pct", "universe": "us", "when": ABOVE_VWAP})
    ticked = bc.live_splits({"k": rule, "plain": line}, fr, lv, session_date="2026-12-07")
    assert set(ticked) == {"k"}                                   # only split metrics carry bars
    bc.record_frame("2026-12-07", fr, lv, now=5_000)
    stored = {r["name"]: r["value"] for r in bc.breakdown(rule, "2026-12-07")["rows"]}
    assert ticked["k"] == stored == {"Energy": 100.0, "Technology": 50.0}


def test_the_tip_route_gives_a_member_their_own_bars(monkeypatch):
    from api.routers import breadth_monitor as rm
    from api.services import breadth_tip as tip
    rule = bc.validate({"measure": "pct", "by": "sector", "when": ABOVE_VWAP})
    m = bc.save_metric("u1", "VWAP by sector", rule)
    monkeypatch.setattr(tip, "read", lambda: {"session_date": "2026-12-07", "t": 1, "row": {},
                                              "custom": {bc.rule_key(rule): 60.0},
                                              "split": {bc.rule_key(rule): {"Energy": 100.0}, "other": {"X": 1}}})
    out = rm.get_breadth_live_tip(user={"id": "u1"})
    assert out["split"] == {m["key"]: {"Energy": 100.0}} and out["custom"] == {m["key"]: 60.0}


def test_a_metric_can_be_split_by_industry_or_theme_and_themeless_stocks_are_left_out(monkeypatch):
    fr, lv = _wide_frame(monkeypatch, [101, 101, 99, 101, 101, 99])
    bc.record_frame("2026-12-07", fr, lv, now=5_000)
    theme = bc.validate({"measure": "count", "universe": "us", "by": "theme", "when": ABOVE_VWAP})
    rows = {r["name"]: (r["value"], r["of"]) for r in bc.breakdown(theme, "2026-12-07")["rows"]}
    assert rows == {"AI Infrastructure": (2, 2), "Nuclear": (1, 2)}          # BBB / FFF have no theme
    ind = bc.validate({"measure": "count", "universe": "us", "by": "industry", "when": ABOVE_VWAP})
    names = {r["name"] for r in bc.breakdown(ind, "2026-12-07")["rows"]}
    assert names == set(INDUSTRIES)
    assert bc.readback(theme).endswith(", split by theme.")
    assert sorted(bc.members(bc.in_category(theme, "theme", "Nuclear"), "2026-12-07")["tickers"]) == ["EEE"]
