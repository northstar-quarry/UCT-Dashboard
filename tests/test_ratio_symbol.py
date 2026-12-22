"""The server's ratio reader answers exactly as the browser's (one shared table)."""
import json
import pathlib

import pytest

from api.services import ratio_symbol as rs

CASES = json.loads((pathlib.Path(__file__).parents[1] / "app/src/lib/ratioSymbol.cases.json").read_text("utf-8"))


@pytest.mark.parametrize("text,symbol,legs", [c[:3] for c in CASES["ratios"]])
def test_reads_as_the_browser(text, symbol, legs):
    r = rs.parse(text)
    assert (r.symbol, list(r.legs)) == (symbol, legs)
    assert rs.parse(r.symbol).symbol == symbol


@pytest.mark.parametrize("text", CASES["not_ratios"])
def test_not_a_ratio(text):
    assert rs.parse(text) is None


def test_warrant_series_is_one_ticker():
    # (2026-12-22, wrong-candle class h) NE-WS-A was read as (NE-WS) - A: a spread near -156 for a $13 warrant
    for t in ("NE-WS-A", "NE-WS-B", "X-WT-A"):
        assert rs.parse(t) is None
    assert list(rs.parse("NE-WS-A/NE-WS").legs) == ["NE-WS-A", "NE-WS"]
    spread = rs.parse("NE-WS-(A)")
    assert list(spread.legs) == ["NE-WS", "A"] and spread.value({"NE-WS": 13.0, "A": 170.0}) == -157
    assert list(rs.parse("BRK-B-C").legs) == ["BRK-B", "C"]


def test_math():
    p = {"A": 8.0, "BB": 2.0, "CC": 3.0}
    assert rs.parse("A/BB").value(p) == 4
    assert rs.parse("A-BB*CC").value(p) == 2
    assert rs.parse("(A+BB)/CC").value(p) == pytest.approx(10 / 3)
    assert rs.parse("BB^CC^BB").value(p) == 512
    assert rs.parse("-A+BB").value(p) == -6


def test_no_value_is_none_never_a_guess():
    r = rs.parse("A/BB")
    assert r.value({"A": 1.0}) is None
    assert r.value({"A": 1.0, "BB": 0.0}) is None
    assert r.value({"A": 1.0, "BB": None}) is None
    assert rs.parse("(A-BB)^.5").value({"A": 1.0, "BB": 2.0}) is None
    assert rs.parse("A^BB").value({"A": 1e300, "BB": 9.0}) is None


def test_expand_and_prices():
    assert rs.expand(["QQQ/SPY", "AAPL", "SPY"]) == ["QQQ", "SPY", "AAPL"]
    assert rs.add_prices({"QQQ": {"price": 6}, "SPY": {"price": 3}}, ["QQQ/SPY", "IWM/SPY", "QQQ"],
                         lambda row: row["price"]) == {"QQQ/SPY": 2.0}


# ── price alerts ────────────────────────────────────────────────────────────

ROWS = {"QQQ": {"price": 600.0, "prev_close": 590.0}, "SPY": {"price": 300.0, "prev_close": 295.0}}


def _prices(monkeypatch, rows):
    from api.routers import live_prices as lp
    from api.services import price_alert_evaluator as ev
    asked = []
    monkeypatch.setattr(lp.cache, "get", lambda key: None)
    monkeypatch.setattr(ev, "_fetch", lambda t: (asked.extend(t), ({x: rows[x] for x in t if x in rows}, []))[1])
    return ev, asked


def test_alert_price_is_composed_from_the_legs_and_only_legs_are_asked(monkeypatch):
    ev, asked = _prices(monkeypatch, ROWS)
    out = ev.default_fetch_prices(["QQQ/SPY", "SPY"])
    assert asked == ["QQQ", "SPY"]
    assert set(out) == {"QQQ/SPY", "SPY"}                    # QQQ was not asked for by an alert
    assert out["QQQ/SPY"]["price"] == 2.0 and out["QQQ/SPY"]["prev_close"] == 2.0


@pytest.mark.parametrize("spy", [None, {"price": 0.0}, {"price": None}])
def test_no_alert_price_while_a_leg_has_none(monkeypatch, spy):
    ev, _ = _prices(monkeypatch, {"QQQ": ROWS["QQQ"], **({"SPY": spy} if spy else {})})
    assert "QQQ/SPY" not in ev.default_fetch_prices(["QQQ/SPY"])


def test_a_closed_leg_closes_the_ratio():
    from api.services import price_alert_evaluator as ev
    assert ev.ratio_row("QQQ/SPY", {**ROWS, "SPY": {**ROWS["SPY"], "market_closed": True}})["market_closed"] is True


def test_an_alert_on_a_ratio_is_checkable_when_its_symbols_are(monkeypatch):
    from api.services import alert_checkability as ac, price_alert_evaluator as ev
    monkeypatch.setattr(ac, "_held_recently", lambda *a, **k: False)
    monkeypatch.setattr(ev, "price_exists", lambda s: s != "ZZZZQ")
    monkeypatch.setenv("PRICE_ALERT_EVALUATOR_ENABLED", "0")
    assert ac.check("QQQ/SPY", ac.PRICE).state == ac.UNKNOWN          # never accepted while nothing would check it
    monkeypatch.setenv("PRICE_ALERT_EVALUATOR_ENABLED", "1")
    assert ac.check("QQQ/SPY", ac.PRICE).state == ac.OK
    bad = ac.check("QQQ/ZZZZQ", ac.PRICE)
    assert bad.state == ac.UNSUPPORTED and "ZZZZQ" in bad.reason
    assert ac.check("QQQ/SPY", ac.BARS, "D").state == ac.UNSUPPORTED
    assert ac.note("QQQ/SPY", ac.PRICE) is None


def test_no_delisted_ticker_reads_as_a_ratio():
    root = pathlib.Path(__file__).parents[1] / "api/data"
    keys = set()
    for f in root.glob("delisted_tickers*.json"):
        stack = [json.loads(f.read_text("utf-8"))]
        while stack:
            x = stack.pop()
            if isinstance(x, dict):
                keys.update(k for k in x if "-" in k and k == k.upper())
                keys.update(x[k] for k in ("ticker", "symbol", "sym", "key") if isinstance(x.get(k), str) and "-" in x[k])
                stack.extend(x.values())
            elif isinstance(x, list):
                stack.extend(x)
    assert "BSC-OLD" in keys and len(keys) > 40
    assert [k for k in sorted(keys) if rs.is_ratio(k)] == []


def test_a_vendor_request_never_exceeds_the_chunk(monkeypatch):
    from api.routers import live_prices as lp
    from api.services import price_alert_evaluator as ev
    sizes = []
    monkeypatch.setattr(lp.cache, "get", lambda key: None)
    monkeypatch.setattr(ev, "_fetch", lambda t: (sizes.append(len(t)), ({x: {"price": 1.0} for x in t}, []))[1])
    A = "ABCDEFGHIJ"
    syms = ["/".join(f"{a}{b}{c}" for c in A) for a in A for b in A[:5]]
    assert len(ev.default_fetch_prices(syms)) == 50
    assert sum(sizes) == 500 and max(sizes) <= ev.FETCH_CHUNK


def test_alert_wording():
    from api.services.watchlist_alert_service import price_text
    assert price_text("QQQ/SPY", 0.93124) == "0.9312"
    assert price_text("NVDA", 412.051) == "$412.05"
