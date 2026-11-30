"""The intraday fetch window is ADAPTIVE (2026-11-30, STLD 15m eth; review of #3394).

The first read keeps the dense assumption (`16*60/tf` a day), so a liquid name costs what it did. Only an answer
SHORT of the ask is extended, once, at the density the answer shows over FULL sessions, never past 3x the first window
or the per-TF ceiling. STLD prints ~34.5 of 64 15m slots: bars=30000 covered 708 days (~19k rows). A fake vendor that
answers from a per-symbol density; no network.
"""
import datetime as _dt
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch

ET = ZoneInfo("America/New_York")


class _Vendor:
    """Answers each range read with `per` 15m bars per weekday session (optionally a partial `today`)."""
    _api_key = "k"

    def __init__(self, per, partial_days=()):
        self.per, self.partial, self.reads = per, set(partial_days), []

    def _get(self, url):
        part = url.split("/range/")[1].split("/")
        frm = _dt.datetime.strptime(part[2], "%Y-%m-%d").date()
        to = _dt.datetime.strptime(part[3].split("?")[0], "%Y-%m-%d").date()
        self.reads.append((frm, to))
        out, d = [], frm
        while d <= to:
            if d.weekday() < 5:
                n = self.per // 4 if d in self.partial else self.per
                t0 = int(_dt.datetime(d.year, d.month, d.day, 4, 0, tzinfo=ET).timestamp()) * 1000
                out += [{"t": t0 + 900_000 * k, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for k in range(n)]
            d += _dt.timedelta(days=1)
        return {"results": out}


@pytest.fixture
def vendor(monkeypatch):
    monkeypatch.setattr(bars_fetch._roles, "leader_only", lambda *a, **k: None)

    def use(v):
        monkeypatch.setattr(bars_fetch, "_get_client", lambda: v)
        return v
    return use


def _days(reads):
    now = _dt.datetime.utcnow().date()
    return [(now - frm).days for frm, _to in reads]


def test_a_dense_cold_name_makes_ONE_read_of_the_same_size_as_before(vendor):
    v = vendor(_Vendor(per=64))
    out = bars_fetch._fetch_intraday_massive("SPY", "15", 30000)
    assert len(v.reads) == 1
    assert _days(v.reads)[0] == min(3200, int(30000 / 64 * 1.5) + 5)        # the old dense window
    assert len(out) >= 30000


def test_a_sparse_eth_name_is_extended_once_and_reaches_its_ask(vendor):
    v = vendor(_Vendor(per=34))
    out = bars_fetch._fetch_intraday_massive("STLD", "15", 30000)
    assert len(v.reads) == 2                                                 # the first window, then ONE extension
    first, wider = _days(v.reads)
    assert first == int(30000 / 64 * 1.5) + 5 and wider <= 3 * first
    assert len(out) >= 29000                                                 # ~30k rows, not ~19k
    assert len({int(b["t"]) for b in out}) == len(out)                       # no overlap between the two reads


def test_a_dense_name_misread_as_thin_is_bounded_to_3x(vendor):
    """A very thin answer (partial days, a gap): the extension is clamped to 3x the first window."""
    v = vendor(_Vendor(per=4))
    bars_fetch._fetch_intraday_massive("THIN", "15", 30000)
    first, wider = _days(v.reads)
    assert wider <= 3 * first and wider <= 3200


def test_partial_days_do_not_make_a_dense_name_read_as_thin(vendor):
    """Days holding under half the median are dropped from the density (a dense name's partial days)."""
    rows = []
    d = _dt.date(2026, 11, 2)
    for k in range(10):
        n = 64 if k % 3 else 10
        t0 = int(_dt.datetime(d.year, d.month, d.day, 4, 0, tzinfo=ET).timestamp()) * 1000
        rows += [{"t": t0 + 900_000 * i} for i in range(n)]
        d += _dt.timedelta(days=1)
    assert bars_fetch._full_session_density(rows) == pytest.approx(64.0)


class _Young(_Vendor):
    """A listing whose whole history starts `age` days ago."""
    def __init__(self, per, age):
        super().__init__(per)
        self.start = _dt.datetime.utcnow().date() - _dt.timedelta(days=age)

    def _get(self, url):
        got = super()._get(url)
        cut = int(_dt.datetime(self.start.year, self.start.month, self.start.day, tzinfo=ET).timestamp()) * 1000
        return {"results": [b for b in got["results"] if b["t"] >= cut]}


def test_a_young_listing_makes_ONE_read_not_a_second_empty_one(vendor):
    v = vendor(_Young(per=64, age=200))
    out = bars_fetch._fetch_intraday_massive("NEWCO", "15", 30000)
    assert len(v.reads) == 1 and 0 < len(out) < 30000


def test_a_sparse_name_with_history_before_the_window_is_still_extended(vendor):
    v = vendor(_Young(per=34, age=3000))
    bars_fetch._fetch_intraday_massive("STLD", "15", 30000)
    assert len(v.reads) == 2
