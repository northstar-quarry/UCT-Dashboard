"""THE SHIPPED LIST of the candles nobody traded (api/data/ffseed_no_trade.json; ffseed_no_trade, FFSEED_NO_TRADE): the real
file, read as the worker reads it. A slip in it would otherwise show only after the night, as "NOTHING IS LEFT OUT" in the
build's line, and the candles it had left out until then would be back in the packs."""
from datetime import datetime

import pytest

from api.services import ffseed_no_trade as nt
from api.services.rth_calendar import ET, RTH_OPEN_MIN, is_trading_day, rth_close_min


def test_the_worker_uses_the_shipped_list(monkeypatch):
    monkeypatch.setenv(nt.ENV, "1")
    monkeypatch.delenv(nt.MAX_ENV, raising=False)
    nt._load.cache_clear()
    for tf in nt.TFS:
        stats = {}
        got = nt.begin(tf, stats)
        assert got is not None and got.names, stats
    n = nt._load(nt.PATH)["n"]
    assert 0 < n <= nt.MAX_CANDLES


@pytest.mark.parametrize("tf", nt.TFS)
def test_every_listed_time_is_a_candle_of_a_regular_session(tf):
    """On the chart's own grid from 09:30 ET, before that day's close. A time off it would leave out nothing."""
    days, wrong = {}, []
    for sym, text in nt._load(nt.PATH)["tfs"][tf].items():
        assert sym == sym.upper().strip() and sym
        for t in nt.times(text):
            d = datetime.fromtimestamp(t, ET)
            if d.date() not in days:
                ymd = d.year * 10000 + d.month * 100 + d.day
                days[d.date()] = rth_close_min(ymd) if is_trading_day(d.date()) else 0
            m = d.hour * 60 + d.minute
            if not RTH_OPEN_MIN <= m < days[d.date()] or (m - RTH_OPEN_MIN) % int(tf):
                wrong.append((sym, d.isoformat()))
    assert not wrong[:5]
