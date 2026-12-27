"""tests/test_crypto_chart_iq.py: Chart IQ on a coin (2026-12-26): its own seven-day candles, its own prices, no stock words."""
import datetime as dt
import json
import re

import pytest

from api import crypto_bars
from api.routers import chart_iq as R
from api.services.chart_iq import pipeline
from api.services.chart_iq.v6 import common as C
from tests.coin_bars import days

TINY = 1e-7


@pytest.fixture
def coin(monkeypatch):
    book = {}
    monkeypatch.setattr(crypto_bars, "held_candles", lambda s, tf, n: [dict(b) for b in book.get(s, [])[-n:]])
    return book


def _iso(b):
    s = str(b["t"])
    return "%s-%s-%s" % (s[:4], s[4:6], s[6:])


def _labels(x):
    if isinstance(x, dict):
        for k, v in x.items():
            if k == "label" and isinstance(v, str):
                yield v
            yield from _labels(v)
    elif isinstance(x, list):
        for v in x:
            yield from _labels(v)


def test_the_latest_read_is_of_finished_utc_days(coin):
    coin["BTCUSD"] = days(seed=5)
    out = pipeline.analyze_v6("BTCUSD")
    assert "error" not in out, out
    yesterday = (dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=1)).isoformat()
    assert out["asof"] == yesterday == _iso(coin["BTCUSD"][-2])
    assert {dt.date.fromisoformat(b["t"]).weekday() for b in out["bars"]} == set(range(7))
    past = _iso(coin["BTCUSD"][-40])
    assert pipeline.analyze_v6("BTCUSD", past)["asof"] == past
    assert C.COIN.get() is False                      # the next stock read on this thread is a stock's


def test_a_coin_with_no_or_old_candles_says_so(coin):
    assert "no daily bars" in pipeline.analyze_v6("BTCUSD")["error"]
    coin["BTCUSD"] = days(seed=5, last=dt.date(2024, 5, 1))
    assert "since 2024-05-01" in pipeline.analyze_v6("BTCUSD")["error"]


def test_no_stock_words_reach_a_coins_read(coin):
    for seed in range(1, 5):
        coin["BTCUSD"] = days(seed=seed)
        out = pipeline.analyze_v6("BTCUSD")
        words = json.dumps({k: v for k, v in out.items() if k not in ("bars", "series", "debug")}).lower()
        for w in ("spy", "earnings session", "after earnings", "friday", "under $3", "sector"):
            assert w not in words, (seed, w)


def test_the_smallest_coin_reads_like_the_biggest(coin):
    """The same chart at a ten-millionth of the price: the same drawings, each label with a price of the coin's own."""
    seen = 0
    for seed in range(1, 5):
        coin["BTCUSD"], coin["PEPEUSD"] = days(seed=seed), days(seed=seed, scale=TINY)
        big, tiny = pipeline.analyze_v6("BTCUSD"), pipeline.analyze_v6("PEPEUSD")
        assert "error" not in tiny
        for area, marks in big["areas"].items():         # (four figures of a price: a mark at the edge of a rule may differ)
            assert abs(len(tiny["areas"][area]) - len(marks)) <= 1, area
        for label in _labels(tiny["areas"]):
            for number in re.findall(r"\d+\.\d+", label):
                if float(number) < 0.01:
                    seen += 1
                    assert len(number.lstrip("0.")) >= 3, label
                assert number != "0.0000", label
    assert seen >= 4


def test_prices_weeks_and_years_of_a_coin():
    assert (C.px(0.0000036124), C.week_len(), C.year_len()) == ("0.0000", 5, 252)
    token = C.COIN.set(True)
    try:
        assert [C.px(p) for p in (64123.456, 2.14561, 0.35126, 0.0000036124)] == ["64123.46", "2.1456", "0.3513", "0.000003612"]
        assert C.rp(0.0000036124) == 0.000003612
        assert (C.week_len(), C.year_len(), C.weeks(21)) == (7, 365, 3)
        assert C.week_over("2026-12-27") and not C.week_over("2026-12-25")      # a Sunday, a Friday
    finally:
        C.COIN.reset(token)
    assert C.week_over("2026-12-25") and not C.week_over("2026-12-27") and C.weeks(21) == 4


def test_the_route_takes_a_pair_and_still_refuses_nonsense():
    assert R._clean_sym("ethusd") == "ETHUSD" and R._clean_sym("nvda") == "NVDA"
    assert R._clean_sym("1inchusd") == "1INCHUSD" and R._clean_sym("fartcoinusd") == "FARTCOINUSD"
    for bad in ("ETH USD", "../x", "ABCDEFGHIJKLM"):
        with pytest.raises(Exception):
            R._clean_sym(bad)
