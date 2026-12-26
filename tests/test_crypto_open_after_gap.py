"""(2026-12-26) Where a forming candle opens when the prices stopped around its boundary (web restarting)."""
import pytest

from api.services import crypto_live as cl

B = 1798263060
SERIES = [{"t": B - 120, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0, "v": 1.0}]


def opened(monkeypatch, rows, series=SERIES, saved_at=B - 100):
    monkeypatch.setattr(cl, "ticks", lambda pair, since: [r for r in rows if r[0] >= since])
    monkeypatch.setattr(cl, "volume_in", lambda *a: None)
    bars, _ = cl.overlay_intraday("BTCUSD", series, 60, saved_at, B + 30)
    assert bars[-1]["t"] == B
    return bars[-1]


@pytest.mark.parametrize("rows, want, why", [
    ([(B - 30, 100.5), (B - 2, 101.0), (B + 1, 100.0)], 101.0, "prices every second or two: the close opens the next bar"),
    ([(B - 13, 101.0), (B + 5, 100.0)], 100.0, "a restart: the first price of the bar is nearer to the boundary"),
    ([(B - 13, 101.0), (B + 20, 100.0)], 101.0, "the close is nearer: it is carried"),
])
def test_a_bar_opens_at_the_price_heard_nearest_to_its_boundary(monkeypatch, rows, want, why):
    bar = opened(monkeypatch, rows)
    assert bar["o"] == want, why
    assert bar["h"] == max(want, 100.0) and bar["l"] == 100.0        # a false open would be a false high


PREV = SERIES + [{"t": B - 60, "o": 100.0, "h": 101.0, "l": 99.0, "c": 101.0, "v": 1.0}]


@pytest.mark.parametrize("saved_at, want", [
    (B + 200, 101.0),        # FMP's finished bar: its close is the boundary's own price, however long nobody listened
    (B - 40, 100.0),         # FMP's bar as it stood 40 s before it ended
])
def test_a_close_from_fmps_own_bar(monkeypatch, saved_at, want):
    heard = [(B - 45, 99.5)] if saved_at > B else []
    assert opened(monkeypatch, heard + [(B + 5, 100.0)], PREV, saved_at)["o"] == want
