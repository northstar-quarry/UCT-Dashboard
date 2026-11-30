"""The intraday fetch window is sized from the series' OBSERVED rows per session (2026-11-30, STLD 15m eth).

`16*60/tf` bars per day assumed every extended-hours slot prints: STLD prints ~40 of 64 15m slots, so a bars=30000
fetch covered 708 days (~19k rows), and the client dropped the lake's older rows as unproven. A real bars.db; the
provider URL is recorded, never called.
"""
import datetime as _dt

import pytest

from api.services import bars_fetch, bars_sqlite


class _Client:
    _api_key = "k"

    def __init__(self):
        self.urls = []

    def _get(self, url):
        self.urls.append(url)
        return {"results": []}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    monkeypatch.setattr(bars_fetch._roles, "leader_only", lambda *a, **k: None)
    c = _Client()
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: c)
    yield c
    bars_sqlite.bump_db_epoch()


def _from_days(url):
    part = url.split("/range/")[1].split("/")
    frm = _dt.datetime.strptime(part[2], "%Y-%m-%d")
    return (_dt.datetime.utcnow() - frm).days


def _sparse(sym, sessions=40, per=40):
    """`per` 15m rows a session for `sessions` sessions (a sparse extended-hours printer)."""
    rows, d, n = [], _dt.date(2026, 11, 27), 0
    while n < sessions:
        if d.weekday() < 5:
            from zoneinfo import ZoneInfo
            t0 = int(_dt.datetime(d.year, d.month, d.day, 4, 0, tzinfo=ZoneInfo("America/New_York")).timestamp())
            rows += [{"t": t0 + 900 * k, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for k in range(per)]
            n += 1
        d -= _dt.timedelta(days=1)
    bars_sqlite.put_bars(sym, "15", rows)


def test_a_sparse_eth_series_is_fetched_deep_enough_for_its_ask(store):
    _sparse("STLD", per=40)
    bars_fetch._fetch_intraday_massive("STLD", "15", 30000)
    days = _from_days(store.urls[0])
    # 30000 rows at ~40 a session need ~750 sessions (~1,090 days); x1.5 + 5 is ~1,130 trading-day-sized days
    assert days >= int(30000 / 40 * 1.5), days
    assert days <= 3200                                                  # the 15m ceiling still bounds it


def test_an_unobserved_series_is_sized_from_the_regular_session_not_every_eth_slot(store):
    bars_fetch._fetch_intraday_massive("NEWNAME", "15", 30000)
    assert _from_days(store.urls[0]) >= int(30000 / 26 * 1.5)           # 390/15 = 26 a session, not 64


def test_a_dense_series_is_not_over_fetched(store):
    _sparse("SPY", per=64)
    bars_fetch._fetch_intraday_massive("SPY", "15", 6400)
    assert _from_days(store.urls[0]) <= int(6400 / 64 * 1.5) + 6
