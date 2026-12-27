"""(2026-12-27) A formula's ``vwap()`` on a coin starts over at 00:00 UTC, as the VWAP line on its chart does; a stock's at
midnight in New York. The JS twin: ``engine/ast/vwapCoinDay.test.js``."""
import pytest

from api.services import ast_interpret
from api.services.indicator_compute import compute_vwap_raw

D0 = 1794873600                                    # 2026-11-17 00:00 UTC, 19:00 the evening before in New York
BARS = [{"t": D0 + 3600 * i, "o": 10.0 + i, "h": 12.0 + i, "l": 9.0 + i, "c": 11.0 + i, "v": 5.0 + i % 3} for i in range(-6, 12)]
CALLS = {"vwap": {"type": "call", "name": "vwap", "args": []},
         "vwapOf": {"type": "call", "name": "vwapOf", "args": [{"type": "series", "name": "close"}]}}


@pytest.mark.parametrize("name", sorted(CALLS))
def test_it_starts_over_at_the_coins_own_midnight(name):
    price = [b["c"] for b in BARS] if name == "vwapOf" else None
    coin = ast_interpret.interpret(CALLS[name], [{**b, "utc_day": True} for b in BARS])
    stock = ast_interpret.interpret(CALLS[name], BARS)
    assert list(coin) == pytest.approx(compute_vwap_raw(BARS, price, utc_day=True))
    assert list(stock) == pytest.approx(compute_vwap_raw(BARS, price))
    first = BARS[6]
    assert coin[6] == pytest.approx(first["c"] if price else (first["h"] + first["l"] + first["c"]) / 3)
    assert stock[6] != pytest.approx(coin[6])
