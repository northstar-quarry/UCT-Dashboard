"""tests/test_coin_patterns.py: the pattern layers of a stock's chart, on a coin (2026-12-26)."""
import datetime as dt
import re

import pytest

from api import crypto_bars
from api.routers import patterns
from api.services import auto_structures, coin_patterns, setup_tags
from tests.coin_bars import days

FLAGS = ("", "_MEMBERS", "_METRICS", "_TEXTBOOK_NUMBERS", "_SHAPES", "_RARE_PREVIEW", "_SHELF", "_SR", "_G4_SETUPS")
BIG, TINY = "AAAUSD", "BBBUSD"          # the same chart; TINY trades at a ten-millionth of BIG's price
SHRINK = 1e7
SEEDS = (5, 20, 21, 55, 57, 58, 59, 91)      # between them 14 kinds of drawing


def _clear():
    for name in ("_CACHE", "_SHELF_CACHE", "_SR_CACHE", "_SETUP_CACHE", "_DRAWN_CACHE"):
        cache = getattr(auto_structures, name, None)
        if cache is not None:
            cache.clear()
    coin_patterns._EXP.clear()


@pytest.fixture
def coin(monkeypatch, tmp_path):
    monkeypatch.setenv("PATTERN_DB_PATH", str(tmp_path / "patterns.db"))
    for f in FLAGS:
        monkeypatch.setenv("AUTO_STRUCTURES%s_ENABLED" % f, "1")
    book = {}
    monkeypatch.setattr(crypto_bars, "held_candles", lambda s, tf, n: [dict(b) for b in book.get(s, [])[-n:]])
    _clear()
    yield book
    _clear()


def _read(sym, role="admin"):
    return patterns.get_detections(sym, _user={"role": role}, tf="D", types=None, min_conf=50.0, confirmed_only=False,
                                   include_structures=True)


def _leaves(x, path=""):
    if isinstance(x, dict):
        for k, v in x.items():
            yield from _leaves(v, path + "." + str(k))
    elif isinstance(x, (list, tuple)):
        for v in x:
            yield from _leaves(v, path + "[]")
    else:
        yield path, x


def test_a_coins_chart_gets_drawings_and_every_price_of_them_is_its_own(coin):
    """The two charts are one drawing. A price key or sentence that `coin_patterns` does not know comes back at the reading
    scale, a tenth of BIG's number: this names it."""
    strays, drawn, prices = set(), set(), 0
    for seed in SEEDS:
        _clear()
        coin[BIG], coin[TINY] = days(seed=seed), days(seed=seed, scale=1 / SHRINK)
        big, tiny = _read(BIG), _read(TINY)
        rows = (tiny.get("structures") or []) + (tiny.get("setup_draws") or [])
        drawn.update(r["pattern_id"] for r in rows)
        drawn.update(["drawn"] if tiny.get("drawn") else [])
        drawn.update(["zones"] if (tiny.get("levels_sr") or {}).get("zones") else [])
        a, b = list(_leaves(big)), list(_leaves(tiny))
        if [p for p, _ in a] != [p for p, _ in b]:
            continue                      # a rounding at the edge of a rule: another seed covers the keys
        for (path, x), (_, y) in zip(a, b):
            if isinstance(x, str) and isinstance(y, str):
                for m, n in zip(re.findall(r"\d+\.\d+", x), re.findall(r"\d+\.\d+", y)):
                    if float(m) > 100 and abs(float(n) * 10 / float(m) - 1) < 0.01:
                        strays.add((path, x, y))
            elif isinstance(x, float) and isinstance(y, float) and x:
                if abs(y * SHRINK / x - 1) < 0.01:
                    prices += 1
                elif abs(y * 10 / x - 1) < 0.01:
                    strays.add((path, x, y))
    assert not strays
    assert prices > 200
    assert {"drawn", "zones", "bc:base"} <= drawn and len(drawn) >= 10, drawn


def test_a_member_gets_them_too_and_the_words_carry_the_coins_price(coin):
    words = []
    for seed in SEEDS:
        _clear()
        coin[TINY] = days(seed=seed, scale=1 / SHRINK)
        out = _read(TINY, "member")
        words += [z["label"] for z in (out.get("levels_sr") or {}).get("zones") or []]
    assert words
    for w in words:
        assert re.fullmatch(r"(Support|Resistance) 0\.0000\d{4,6}-0\.0000\d{4,6}", w), w


def test_only_finished_utc_days_are_read(coin):
    coin[BIG] = days(seed=3)
    today = coin[BIG][-1]["t"]
    yesterday = coin[BIG][-2]["t"]
    assert coin_patterns.last_done_day() == yesterday
    assert auto_structures._daily_bars(BIG)[-1]["t"] == yesterday
    assert auto_structures._shelf_bars(BIG)[-1]["t"] == yesterday
    assert setup_tags._completed_daily_bars(BIG)[-1]["t"] == yesterday
    assert auto_structures.latest_completed_bar_t(BIG, "D") == yesterday
    assert today not in [b["t"] for b in auto_structures._daily_bars(BIG)]
    late = dt.datetime(2026, 12, 26, 23, 59, tzinfo=dt.timezone.utc)
    assert coin_patterns.last_done_day(late) == 20261225
    assert coin_patterns.last_done_day(late + dt.timedelta(minutes=1)) == 20261226


def test_the_session_clock_is_the_coins_own_only_while_its_chart_is_read(monkeypatch):
    from api.services import barspack
    monkeypatch.setattr(barspack, "_last_complete_session_ymd", lambda now=None: 20261224)
    sunday = 20261220
    assert auto_structures.levels_session_state(20261225) == "forming"
    with coin_patterns.chart_of("BTCUSD") as is_coin:
        assert is_coin
        assert coin_patterns.session_done() == coin_patterns.last_done_day()
        assert auto_structures.levels_session_state(sunday) == "complete"
    assert coin_patterns.session_done() == 20261224
    with coin_patterns.chart_of("NVDA") as is_coin:
        assert not is_coin and coin_patterns.session_done() == 20261224


def test_the_reading_scale_holds_while_the_price_moves(coin):
    """The layers keep answers: a coin that crosses a power of ten must not be read back by another one."""
    coin[TINY] = days(seed=2, scale=1 / SHRINK)
    first = coin_patterns.daily(TINY, 5)
    k = first[-1]["c"] / coin[TINY][-2]["c"]
    assert 20 <= first[-1]["c"] < 200
    coin[TINY] = [{**b, **{f: b[f] * 20 for f in "ohlc"}} for b in coin[TINY]]
    assert coin_patterns.daily(TINY, 5)[-1]["c"] == pytest.approx(coin[TINY][-2]["c"] * k)


def test_a_stock_is_not_touched(monkeypatch):
    body = {"count": 1, "structures": [{"levels": {"entry": 26.071}, "label": "pivot 26.07"}]}
    monkeypatch.setitem(coin_patterns._EXP, "NVDA", 3)
    read = patterns._coin_aware(lambda sym: body)
    assert read("NVDA") is body
    monkeypatch.setitem(coin_patterns._EXP, "BBBUSD", 3)
    assert read("BBBUSD")["structures"] == [{"levels": {"entry": 0.026071}, "label": "pivot 0.02607"}]
    assert body["structures"][0]["levels"]["entry"] == 26.071      # a kept answer is never changed in place


def test_words_that_are_not_prices_stay():
    for text in ("3.7 ATR above price", "12.5% deep", "volume 1.4x", "5.2 wks", "10-day range", "2026-10-18-v3"):
        assert coin_patterns._PRICE_TEXT.sub("#", text) == text
