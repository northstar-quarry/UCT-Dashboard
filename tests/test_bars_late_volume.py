"""Late-reported volume, found by the whole market's daily bar (2026-12-11, api/services/bars_late_volume.py;
BARS_LATE_VOLUME 0 | dry | 1). A real bars.db in a temp dir; the vendor's grouped daily stubbed. Volumes synthetic.
"""
from __future__ import annotations

import json
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_daily_holes as dh
from api.services import bars_late_volume as lv
from api.services import bars_live_store as bls
from api.services import bars_sqlite as sq

ET = ZoneInfo("America/New_York")
NOW = datetime(2026, 12, 10, 6, 0, tzinfo=ET)                   # inside bars-api's morning window
DAY = 20261209
BLOCK = 1_000_000


def _ts(h, m):
    return int(datetime(2026, 12, 9, h, m, tzinfo=ET).timestamp())


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in ("BARS_LATE_VOLUME", "BARS_LATE_VOLUME_REL", "BARS_LATE_VOLUME_ABS", "BARS_LATE_VOLUME_SESSIONS"):
        monkeypatch.delenv(k, raising=False)
    sq.bump_db_epoch()
    sq.init_db()
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    monkeypatch.setitem(dh._server, "name", "bars-api")
    yield tmp_path
    sq.bump_db_epoch()


def _day(sym, v=1000, with1=False):
    """A session of 5m bars, 04:00 to 20:00 ET: 192 bars of `v` shares; and its daily bar."""
    rows = [{"t": _ts(4, 0) + i * 300, "o": 10, "h": 10.1, "l": 9.9, "c": 10, "v": v} for i in range(192)]
    sq.put_bars(sym, "5", rows)
    if with1:
        sq.put_bars(sym, "1", [{"t": _ts(9, 30), "o": 10, "h": 10.1, "l": 9.9, "c": 10, "v": v}])
    sq.put_bars(sym, "D", [{"t": "2026-12-09", "o": 10, "h": 10.1, "l": 9.9, "c": 10, "v": 192 * v}], date_tf=True)
    return 192 * v


def _market():
    ko = _day("KO", with1=True)
    spy = _day("SPY")
    zz = _day("ZZ")
    asked = []

    def read(ymd):
        asked.append(ymd)
        if ymd != DAY:
            return {}
        return {"KO": (10, 10.1, 9.9, 10, ko + BLOCK), "SPY": (10, 10.1, 9.9, 10, spy + 5),
                "ZZ": (10, 10.1, 9.9, 10, zz + 500), "AAA": (1, 1, 1, 1, 5_000_000)}
    return read, asked


def _no_settle(monkeypatch):
    monkeypatch.setattr(bls, "_settle_one", lambda *a, **k: (_ for _ in ()).throw(AssertionError("a vendor re-read")))


def test_off_by_default_nothing_is_read(store, monkeypatch):
    read, asked = _market()
    assert lv.mode() == "0" and lv.tick(NOW, read=read) is None and asked == []


def test_dry_lists_only_the_session_whose_intraday_volume_lacks_the_vendors_and_changes_nothing(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "dry")
    _no_settle(monkeypatch)
    read, asked = _market()
    out = lv.tick(NOW, read=read)
    assert out["flagged"] == 1 and "resettled" not in out and len(asked) == lv.sessions_back() and DAY in asked
    got = json.loads((store / "bars_late_volume_2026-12-10.json").read_text())["pairs"]
    assert got == [{"sym": "KO", "ymd": DAY, "vendor_v": 192_000 + BLOCK, "stored_5m_v": 192_000, "bars5": 192,
                    "stored_D_v": 192_000, "dv": BLOCK, "has1": True}]


def test_on_settles_the_flagged_session_again_5m_1m_and_its_derived_bars(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "1")
    calls = []
    monkeypatch.setattr(bls, "_settle_one", lambda sym, tf, lo, hi: calls.append((sym, tf, lo, hi)) or (3, 0, 0, True, 99.0))
    monkeypatch.setattr(bls, "_settle_rederive", lambda sym, lo, hi, at: calls.append((sym, "rederive", at)))
    read, _asked = _market()
    out = lv.tick(NOW, read=read)
    lo, hi = _ts(4, 0), _ts(20, 0)
    assert calls == [("KO", "5", lo, hi), ("KO", "1", lo, hi), ("KO", "rederive", 99.0)]
    assert out["resettled"] == {"asked": 1, "rows": 6, "failed": 0, "days": [DAY]}


def test_only_on_bars_api_inside_its_window_once_a_morning_per_mode(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "dry")
    read, asked = _market()
    monkeypatch.setitem(dh._server, "name", "worker")
    assert lv.tick(NOW, read=read) is None
    monkeypatch.setitem(dh._server, "name", "bars-api")
    monkeypatch.setattr(dh, "quiet", lambda now: False)
    assert lv.tick(NOW, read=read) is None and asked == []
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    assert lv.tick(NOW, read=read)["flagged"] == 1
    assert lv.tick(NOW, read=read) is None, "once a morning"
    monkeypatch.setenv("BARS_LATE_VOLUME", "1")
    monkeypatch.setattr(bls, "_settle_one", lambda *a: (0, 0, 0, False, 0.0))
    assert lv.tick(NOW, read=read)["mode"] == "1", "a new mode runs that morning"


def test_the_threshold_is_the_larger_of_a_share_and_a_count(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "dry")
    read, _ = _market()
    monkeypatch.setenv("BARS_LATE_VOLUME_ABS", str(BLOCK + 1))
    assert lv.tick(NOW, read=read)["flagged"] == 0
    monkeypatch.setenv("BARS_LATE_VOLUME_ABS", "100")
    monkeypatch.setenv("BARS_LATE_VOLUME_REL", "0.0001")
    assert {p["sym"] for p in lv.check([DAY], read)} == {"KO", "ZZ"}, "500 shares over 0.01% of 192,500 and 100"


def test_a_session_without_a_proven_answer_concludes_nothing(store, monkeypatch):
    _market()

    def read(ymd):
        raise ValueError(f"{ymd}: not the whole market's answer")
    assert lv.check([DAY], read) == []
