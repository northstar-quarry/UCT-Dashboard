"""Late-reported volume, found by the whole market's daily bar (2026-12-11, api/services/bars_late_volume.py;
BARS_LATE_VOLUME 0 | dry | 1). A real bars.db in a temp dir; the vendor's grouped daily (and, for the dry sample, its
5m) stubbed. Volumes synthetic.
"""
from __future__ import annotations

import inspect
import json
from datetime import datetime, timedelta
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
    for k in ("BARS_LATE_VOLUME", "BARS_LATE_VOLUME_REL", "BARS_LATE_VOLUME_ABS", "BARS_LATE_VOLUME_SESSIONS",
              "BARS_LATE_VOLUME_BOUND", "BARS_DAILY_HOLES", "BARS_LATE_VOLUME_QUIET_DAYS"):
        monkeypatch.delenv(k, raising=False)
    sq.bump_db_epoch()
    sq.init_db()
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    monkeypatch.setitem(dh._server, "name", "bars-api")
    monkeypatch.setitem(bls._settle, "running", False)
    from api.services import intraday_split_heal
    monkeypatch.setattr(intraday_split_heal, "declared_splits_cached", lambda t: [])
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    yield tmp_path
    sq.bump_db_epoch()


def _five(v):
    return [{"t": _ts(4, 0) + i * 300, "o": 10, "h": 10.1, "l": 9.9, "c": 10, "v": v} for i in range(192)]


def _day(sym, v=1000, with1=False):
    """A session of 5m bars, 04:00 to 20:00 ET: 192 bars of `v` shares; and its daily bar."""
    sq.put_bars(sym, "5", _five(v))
    if with1:
        sq.put_bars(sym, "1", [{"t": _ts(9, 30), "o": 10, "h": 10.1, "l": 9.9, "c": 10, "v": v}])
    sq.put_bars(sym, "D", [{"t": "2026-12-09", "o": 10, "h": 10.1, "l": 9.9, "c": 10, "v": 192 * v}], date_tf=True)
    return 192 * v


def _market(extra=None):
    ko = _day("KO", with1=True)
    spy = _day("SPY")
    zz = _day("ZZ")
    asked = []
    rows = {"KO": (10, 10.1, 9.9, 10, ko + BLOCK), "SPY": (10, 10.1, 9.9, 10, spy + 5),
            "ZZ": (10, 10.1, 9.9, 10, zz + 500), "AAA": (1, 1, 1, 1, 5_000_000), **(extra or {})}

    def read(ymd):
        asked.append(ymd)
        return dict(rows) if ymd == DAY else {}
    return read, asked


def _vendor_five(monkeypatch):
    """The vendor's 5m of KO's day, for the dry sample: one bar carries the block."""
    rows = _five(1000)
    rows[60]["v"] += BLOCK
    monkeypatch.setattr(bls, "_fetch", lambda sym, mult, frm, to: [dict(b) for b in rows] if sym == "KO" else [])


def _no_settle(monkeypatch):
    monkeypatch.setattr(bls, "_settle_one", lambda *a, **k: (_ for _ in ()).throw(AssertionError("a re-settle")))


def test_off_by_default_nothing_is_read(store, monkeypatch):
    read, asked = _market()
    assert lv.mode() == "0" and lv.tick(NOW, read=read) is None and asked == []


def test_dry_lists_the_session_its_distribution_and_whether_the_settle_would_write(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "dry")
    _no_settle(monkeypatch)
    _vendor_five(monkeypatch)
    read, asked = _market()
    out = lv.tick(NOW, read=read)
    assert out["flagged"] == 1 and "resettled" not in out and len(asked) == lv.sessions_back() and DAY in asked
    got = json.loads((store / "bars_late_volume_2026-12-10.json").read_text())["pairs"]
    assert got == [{"sym": "KO", "ymd": DAY, "vendor_v": 192_000 + BLOCK, "stored_5m_v": 192_000, "bars5": 192,
                    "stored_D_v": 192_000, "dv": BLOCK, "rel": round(BLOCK / (192_000 + BLOCK), 6), "block": True,
                    "has1": True}]
    d = out["distribution"][str(DAY)]
    assert (d["compared"], d["over_threshold"], d["over_bound"], d["split"], d["quiet"]) == (3, 1, 1, 0, 0)
    assert d["p99"] == pytest.approx(BLOCK / (192_000 + BLOCK), abs=1e-6) and d["median"] < 0.01
    assert out["would_write"] == [{"sym": "KO", "ymd": DAY, "vendor_bars": 192, "would_write": 1,
                                   "blocks": [[_ts(4, 0) + 60 * 300, BLOCK]]}]


def test_on_settles_the_flagged_session_again_5m_1m_and_its_derived_bars(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "1")
    calls = []
    monkeypatch.setattr(bls, "_settle_one", lambda sym, tf, lo, hi: calls.append((sym, tf, lo, hi)) or (3, 0, 0, True, 99.0))
    monkeypatch.setattr(bls, "_settle_rederive", lambda sym, lo, hi, at: calls.append((sym, "rederive", at)))
    read, _asked = _market()
    out = lv.tick(NOW, read=read)
    lo, hi = _ts(4, 0), _ts(20, 0)
    assert calls == [("KO", "5", lo, hi), ("KO", "1", lo, hi), ("KO", "rederive", 99.0)]
    assert out["resettled"] == {"asked": 1, "rows": 6, "failed": 0, "nothing_written": 0, "unanswered": 0,
                                "days": [DAY]}


def test_a_re_settle_that_writes_nothing_is_remembered_and_not_asked_again(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "1")
    monkeypatch.setenv("BARS_LATE_VOLUME_QUIET_DAYS", "1")
    calls = []
    monkeypatch.setattr(bls, "_settle_one", lambda *a: calls.append(a) or (0, 0, 5, True, 1.0))
    monkeypatch.setattr(bls, "_settle_rederive", lambda *a: None)
    read, _ = _market()
    assert lv.tick(NOW, read=read)["resettled"]["nothing_written"] == 1
    n = len(calls)
    nxt = lv.tick(NOW + timedelta(days=1), read=read)
    assert nxt["flagged"] == 0 and nxt["distribution"][str(DAY)]["quiet"] == 1 and len(calls) == n
    later = lv.tick(NOW + timedelta(days=2), read=read)
    assert later["flagged"] == 1, "asked again once the memory runs out"


def test_a_ticker_with_a_split_in_the_window_is_skipped(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "dry")
    _vendor_five(monkeypatch)
    from api.services import intraday_split_heal
    monkeypatch.setattr(intraday_split_heal, "declared_splits_cached", lambda t: [("2026-12-08", 2.0)] if t == "KO" else [])
    read, _ = _market()
    out = lv.tick(NOW, read=read)
    assert out["flagged"] == 0 and out["distribution"][str(DAY)]["split"] == 1


def test_differences_immaterial_bars_can_hold_are_not_flagged(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME_ABS", "100")
    monkeypatch.setenv("BARS_LATE_VOLUME_REL", "0.0001")
    read, _ = _market({"ZZ": (10, 10.1, 9.9, 10, 192_000 + 20_037)})
    pairs, _d, bounded = lv.check([DAY], read)
    assert {p["sym"] for p in pairs} == {"KO"}, "20,037 shares fit in 192 bars the settle would leave (2% + 100 each)"
    assert [b["sym"] for b in bounded] == ["ZZ"]
    monkeypatch.setenv("BARS_LATE_VOLUME_BOUND", "0")
    assert {p["sym"] for p in lv.check([DAY], read)[0]} == {"KO", "ZZ"}


def test_ranked_round_lot_blocks_first_then_by_relative_size(store, monkeypatch):
    _day("BLK", v=10_000)
    _day("BIG")
    _day("MID")
    read, _ = _market({"BLK": (10, 10.1, 9.9, 10, 1_920_000 + 500_000), "BIG": (10, 10.1, 9.9, 10, 192_000 + 1_234_567),
                       "MID": (10, 10.1, 9.9, 10, 192_000 + 300_001)})
    pairs, _d, _b = lv.check([DAY], read)
    assert [p["sym"] for p in pairs] == ["KO", "BLK", "BIG", "MID"]
    assert [p["block"] for p in pairs] == [True, True, False, False] and pairs[0]["rel"] > pairs[1]["rel"]


def test_only_on_bars_api_inside_its_window_with_the_daily_hole_read_off_settle_once_a_morning(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "dry")
    _vendor_five(monkeypatch)
    read, asked = _market()
    monkeypatch.setitem(dh._server, "name", "worker")
    assert lv.tick(NOW, read=read) is None
    monkeypatch.setitem(dh._server, "name", "bars-api")
    monkeypatch.setattr(dh, "quiet", lambda now: False)
    assert lv.tick(NOW, read=read) is None
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    monkeypatch.setitem(bls._settle, "running", True)
    assert lv.tick(NOW, read=read) is None, "never beside the settle"
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setenv("BARS_DAILY_HOLES", "0")
    assert lv.tick(NOW, read=read) is None and asked == [], "no vendor read of its own with the daily-hole pass off"
    monkeypatch.delenv("BARS_DAILY_HOLES")
    assert lv.tick(NOW, read=read)["flagged"] == 1
    assert lv.tick(NOW, read=read) is None, "once a morning"
    monkeypatch.setenv("BARS_LATE_VOLUME", "1")
    monkeypatch.setattr(bls, "_settle_one", lambda *a: (0, 0, 0, False, 0.0))
    assert lv.tick(NOW, read=read)["mode"] == "1", "a new mode runs that morning"


def test_the_daily_hole_loop_calls_the_check():
    assert "bars_late_volume.tick(now)" in inspect.getsource(dh.start)


def test_a_session_without_a_proven_answer_concludes_nothing(store, monkeypatch):
    _market()

    def read(ymd):
        raise ValueError(f"{ymd}: not the whole market's answer")
    assert lv.check([DAY], read) == ([], {}, [])


# ── follow-up review of #4823: a block is never hidden by the bound; a failed read is not remembered ───────────────────

SPY_BAR = 300_000                                                  # 192 bars: 57.6M shares; the bound ~1.17M


def test_a_spy_sized_block_is_flagged_despite_the_bound(store, monkeypatch):
    _day("SPYB", v=SPY_BAR)
    read, _ = _market({"SPYB": (10, 10.1, 9.9, 10, 192 * SPY_BAR + 453_200)})
    assert 453_200 < lv.immaterial_bound(192 * SPY_BAR, 192), "NON-VACUITY: the bound alone would hide it"
    pairs, _d, _b = lv.check([DAY], read)
    spyb = [p for p in pairs if p["sym"] == "SPYB"]
    assert spyb and spyb[0]["block"] and spyb[0]["dv"] == 453_200


def test_a_block_in_one_5m_bar_is_found_where_the_days_total_is_not_round(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "dry")
    _day("SPYC", v=SPY_BAR)
    rows = _five(SPY_BAR)
    rows[100]["v"] += 453_200                                      # the block, in one bar
    rows[7]["v"] += 37                                             # and late odd lots elsewhere
    ko_rows = _five(1000)
    ko_rows[60]["v"] += BLOCK
    monkeypatch.setattr(bls, "_fetch", lambda sym, mult, frm, to: [dict(b) for b in
                                                                    (rows if sym == "SPYC" else ko_rows)])
    read, _ = _market({"SPYC": (10, 10.1, 9.9, 10, 192 * SPY_BAR + 453_237)})
    out = lv.tick(NOW, read=read)
    got = json.loads((store / "bars_late_volume_2026-12-10.json").read_text())["pairs"]
    spyc = [p for p in got if p["sym"] == "SPYC"]
    assert out["promoted_blocks"] == 1 and spyc and spyc[0]["block_bars"] == [[_ts(4, 0) + 100 * 300, 453_200]]
    d = out["distribution"][str(DAY)]
    assert d["bound_removed"] == 1 and d["bound_largest"] == [{"sym": "SPYC", "dv": 453_237}]


def test_a_re_settle_whose_read_failed_is_asked_again(store, monkeypatch):
    monkeypatch.setenv("BARS_LATE_VOLUME", "1")
    monkeypatch.setattr(bls, "_settle_one", lambda *a: (0, 0, 0, False, 0.0))     # no answer from the vendor
    monkeypatch.setattr(bls, "_settle_rederive", lambda *a: None)
    read, _ = _market()
    assert lv.tick(NOW, read=read)["resettled"]["unanswered"] == 1
    assert lv.tick(NOW + timedelta(days=1), read=read)["flagged"] == 1, "not remembered as quiet"


def test_a_promoted_block_is_judged_against_splits_from_the_windows_first_session(store, monkeypatch):
    """(review of #4833) a split on 12-05, before the flagged session (12-09) but inside the window, skips it as
    `check` would."""
    monkeypatch.setenv("BARS_LATE_VOLUME", "dry")
    _day("SPYC", v=SPY_BAR)
    rows = _five(SPY_BAR)
    rows[100]["v"] += 453_200
    rows[7]["v"] += 37
    monkeypatch.setattr(bls, "_fetch", lambda sym, mult, frm, to: [dict(b) for b in rows] if sym == "SPYC" else [])
    from api.services import intraday_split_heal
    monkeypatch.setattr(intraday_split_heal, "declared_splits_cached",
                        lambda t: [("2026-12-05", 2.0)] if t == "SPYC" else [])
    read, _ = _market({"SPYC": (10, 10.1, 9.9, 10, 192 * SPY_BAR + 453_237)})
    out = lv.tick(NOW, read=read)
    assert out["promoted_blocks"] == 0
