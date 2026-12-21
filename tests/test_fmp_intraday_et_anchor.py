"""The writer of the shifted copies (found 2026-12-20, the junk-removal review): FMP's intraday `date` is Eastern wall
time ("2026-04-14 09:30:00"). Before 87b7d8802d (2026-05-22) `_fetch_intraday_fmp` parsed it naive and called
`.timestamp()` on a UTC container, so every FMP fallback bar was keyed 4 h (EDT) / 5 h (EST) early: A's regular session
stored again at 05:30-12:00 ET from April to May 2026 (`bars_junk_remove.shifted_key` removes them). This rail holds
the anchor: on a runner whose clock is UTC (CI) a naive parse lands every bar off by the offset. Prices synthetic."""
import io
import json
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch as bf

ET = ZoneInfo("America/New_York")


class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.mark.parametrize("day", [(2026, 10, 30), (2026, 11, 2)], ids=["edt", "est"])
def test_an_fmp_intraday_bar_is_keyed_by_its_eastern_wall_time(monkeypatch, day):
    stamp = "%04d-%02d-%02d" % day
    rows = [{"date": f"{stamp} 09:35:00", "open": 10.1, "high": 10.2, "low": 10.0, "close": 10.15, "volume": 900},
            {"date": f"{stamp} 09:30:00", "open": 10.0, "high": 10.1, "low": 9.9, "close": 10.1, "volume": 1200}]
    monkeypatch.setenv("FMP_API_KEY", "test-key")
    monkeypatch.setattr("urllib.request.urlopen", lambda req, timeout=None: _Resp(json.dumps(rows).encode()))
    monkeypatch.setattr(bf._roles, "leader_only", lambda what: None)
    got = bf._fetch_intraday_fmp("A", "5", 100)
    want = int(datetime(*day, 9, 30, tzinfo=ET).timestamp())
    assert [b["t"] for b in got] == [want, want + 300], "09:30 ET, not 09:30 UTC"
