"""The settle's replaced rows reach the worker (2026-12-11, api/services/settle_share.py; SETTLE_SHARE 0 | dry | 1).

The day's sweep found days-old closed bars whose volume changed after the first paint (KO 60m 2026-12-01 13:30
+1,000,000; 21 of 24 such bars painted first from the device pack): bars-api's settle re-reads the vendor and replaces
what differs; the worker, whose store the packs are built from, never saw it. A real bars.db for each side, the settle's
own harness (tests/test_bars_live_settle.py) and a stubbed vendor.
"""
from __future__ import annotations

import gzip
import json
import logging
from datetime import date, datetime

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls
from api.services import settle_share
from tests.test_bars_live_settle import _AFTER, _row, _rows, _stream_day, _ts, env  # noqa: F401

DAY = date(2026, 11, 11)
YMD = 20261111
T = _ts(15, 45)


@pytest.fixture
def r2(monkeypatch):
    from api.services import data_sync
    held = {}
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: held.__setitem__(k, b) or True)
    monkeypatch.setattr(data_sync, "get_bytes", lambda k: held.get(k))
    return held


def _late(vendor, five, sym="SPY", dv=1_000_000):
    """The vendor's day as the settle reads it: the 15:45 bar with a block reported late."""
    rows = [dict(b) for b in five]
    k = next(i for i, b in enumerate(rows) if b["t"] == T)
    rows[k]["v"] = rows[k]["v"] + dv
    vendor["rows"][(sym, "5")] = rows
    return rows[k]


def _obj(r2_):
    return json.loads(gzip.decompress(r2_[settle_share.KEY.format(ymd=YMD)]))


# ── bars-api ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_off_by_default_nothing_is_recorded_or_published(env, r2, monkeypatch):
    sq, vendor = env
    monkeypatch.delenv("SETTLE_SHARE", raising=False)
    _late(vendor, _stream_day(sq))
    bls.settle_pass(_AFTER)
    assert settle_share.mode() == "0" and r2 == {}
    assert sq._conn().execute("SELECT name FROM sqlite_master WHERE name='settle_replaced'").fetchone() is None


@pytest.mark.parametrize("m", ["dry", "1"])
def test_the_settle_publishes_its_replaced_rows_and_the_buckets_holding_them(env, r2, monkeypatch, m, caplog, tmp_path):
    sq, vendor = env
    monkeypatch.setenv("SETTLE_SHARE", m)
    monkeypatch.setenv("SETTLE_SHARE_PROBE", "")
    five = _stream_day(sq)
    old = next(b for b in five if b["t"] == T)
    new = _late(vendor, five)
    with caplog.at_level(logging.WARNING, logger="api.services.settle_share"):
        bls.settle_pass(_AFTER)
    obj = _obj(r2)
    spy = obj["tickers"]["SPY"]
    assert list(obj["tickers"]) == ["SPY"] and obj["ymd"] == YMD and len(obj["digest"]) == 64
    assert [r[0] for r in spy["rows"]["5"]] == [T] and spy["rows"]["5"][0][5] == new["v"]
    assert "before" not in spy, "(review of #4806) the pre-images stay in bars-api's own dry JSON"
    kept = json.loads((tmp_path / f"settle_share_publish_{YMD}.json").read_text())["changes"]
    assert [(c["tf"], c["t"], c["old"][4], c["new"][4]) for c in kept] == [("5", T, old["v"], new["v"])]
    assert json.loads(r2[settle_share.INDEX_KEY]) == {str(YMD): obj["digest"]}
    for tf in ("15", "30", "60"):                      # the settle re-derived them from the corrected 5m
        b = bars_fetch._derived_bucket_start(tf, T)
        got = spy["rows"][tf]
        assert [r[0] for r in got] == [b] and got[0][5] == _row(sq, "SPY", tf, b)[5], tf
    assert spy["rows"]["60"][0][5] >= 1_000_000
    assert any("bars-api 20261111 SPY tf=5" in r.getMessage() and "+1000000" in r.getMessage() for r in caplog.records)
    assert spy["at"] > 0


def test_the_dry_pass_probes_bars_api_s_own_consistency(env, r2, monkeypatch):
    """(the coordinator's KO 60m 2026-12-01 13:30) the stored bar beside the sum of its stored 5m and 15m."""
    sq, vendor = env
    monkeypatch.setenv("SETTLE_SHARE", "dry")
    five = _stream_day(sq)
    _late(vendor, five)
    t60 = _ts(13, 30)
    sq.put_bars("SPY", "60", [{"t": t60, "o": 10, "h": 11, "l": 9, "c": 10.5, "v": 2_352_592}])
    monkeypatch.setenv("SETTLE_SHARE_PROBE", "SPY@60@2026-11-11T13:30,BAD")
    st = settle_share.publish_day(DAY)
    p = st["probes"]
    want5 = sum(b["v"] for b in five if t60 <= b["t"] < t60 + 3600)
    assert p[0]["stored"][4] == 2_352_592 and p[0]["sum_5m"]["v"] == want5 and p[0]["sum_5m"]["bars"] == 12
    assert p[0]["v_minus_5m"] == 2_352_592 - want5 and p[0]["sum_15m"]["bars"] == 4
    assert p[1] == {"probe": "BAD", "error": "ValueError"}
    assert settle_share.DEFAULT_PROBE == "KO@60@2026-12-01T13:30"


# ── the worker ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _worker_store(sq, tmp_path, monkeypatch, name="worker.db"):
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / name))
    sq.bump_db_epoch()
    sq.init_db()


def _published(env, r2, monkeypatch, tmp_path):
    """bars-api's object of the day (the settle with the late block), then the worker's own store, which read the day
    once, before the block: the same bars, the old volume."""
    sq, vendor = env
    monkeypatch.setenv("SETTLE_SHARE", "dry")
    monkeypatch.setenv("SETTLE_SHARE_PROBE", "")
    five = _stream_day(sq)
    _late(vendor, five)
    bls.settle_pass(_AFTER)
    obj = _obj(r2)
    _worker_store(sq, tmp_path, monkeypatch)
    _stream_day(sq)
    nxt = _ts(10, 0, (2026, 11, 12))                    # the next session: the 11th is held history
    for tf in ("5", "15", "30", "60"):
        sq.put_bars("SPY", tf, [{"t": bars_fetch._derived_bucket_start(tf, nxt), "o": 10, "h": 10.1, "l": 9.9,
                                 "c": 10, "v": 5}])
    return sq, obj


def test_the_worker_dry_pass_lists_what_it_would_change_and_writes_nothing(env, r2, monkeypatch, tmp_path):
    sq, obj = _published(env, r2, monkeypatch, tmp_path)
    before = {tf: _row(sq, "SPY", tf, bars_fetch._derived_bucket_start(tf, T)) for tf in ("5", "15", "30", "60")}
    st = settle_share.apply_day(obj, write=False)
    assert {(c["tf"], c["dv"]) for c in st["changes"]} == {(tf, 1_000_000) for tf in ("5", "15", "30", "60")}
    assert st["rows"] == 0
    assert {tf: _row(sq, "SPY", tf, bars_fetch._derived_bucket_start(tf, T)) for tf in before} == before, "dry"


def test_the_worker_takes_the_settled_volume_and_history_rev_moves(env, r2, monkeypatch, tmp_path):
    sq, obj = _published(env, r2, monkeypatch, tmp_path)
    revs = {tf: sq.series_meta("SPY", tf)["history_rev"] for tf in ("5", "15", "30", "60")}
    old5 = _row(sq, "SPY", "5", T)
    st = settle_share.apply_day(obj, write=True)
    assert st["rows"] == 4 and st["basis"] == 0
    assert _row(sq, "SPY", "5", T)[5] == old5[5] + 1_000_000
    for tf in ("15", "30", "60"):
        b = bars_fetch._derived_bucket_start(tf, T)
        assert _row(sq, "SPY", tf, b)[5] == next(r for r in obj["tickers"]["SPY"]["rows"][tf] if r[0] == b)[5], tf
    assert all(sq.series_meta("SPY", tf)["history_rev"] > revs[tf] for tf in revs), "held copies re-read"
    assert settle_share.apply_day(obj, write=True)["rows"] == 0, "applied: unchanged"


def test_the_open_close_guard_and_bars_the_worker_does_not_hold(env, r2, monkeypatch, tmp_path):
    sq, obj = _published(env, r2, monkeypatch, tmp_path)
    row = _row(sq, "SPY", "5", T)
    sq.put_bars("SPY", "5", [{"t": T, "o": row[1] * 2, "h": row[2] * 2, "l": row[3] * 2, "c": row[4] * 2, "v": row[5]}])
    obj["tickers"]["NOPE"] = {"at": 1.0, "rows": {"5": [[T, 1, 1.1, 0.9, 1, 10]]}, "before": {}}
    st = settle_share.apply_day(obj, write=True)
    assert st["basis"] == 1 and st["skipped"] == 1
    assert _row(sq, "SPY", "5", T)[5] == row[5] and sq.get_bars_since("NOPE", "5", 0) == []


def test_the_worker_runs_in_the_spike_share_window_by_mode_once_per_digest(env, r2, monkeypatch, tmp_path):
    sq, obj = _published(env, r2, monkeypatch, tmp_path)
    from api.services import spike_share
    monkeypatch.setattr(spike_share, "due", lambda now=None: DAY)
    asked = []
    get = lambda k: asked.append(k) or r2.get(k)                                       # noqa: E731
    monkeypatch.setenv("SETTLE_SHARE", "0")
    assert settle_share.run_due(get=get) is None and asked == [], "off: nothing is read"
    monkeypatch.setenv("SETTLE_SHARE", "dry")
    out = settle_share.run_due(get=get)
    assert [d["write"] for d in out["days"]] == [False] and _row(sq, "SPY", "5", T)[5] < 1_000_000
    assert settle_share.run_due(get=get)["days"] == [], "the same object: once"
    monkeypatch.setenv("SETTLE_SHARE", "1")
    out = settle_share.run_due(get=get)
    assert [d["write"] for d in out["days"]] == [True] and _row(sq, "SPY", "5", T)[5] > 1_000_000
    monkeypatch.setattr(spike_share, "due", lambda now=None: None)
    assert settle_share.run_due(get=get) is None, "outside the window: nothing"


# ── review of #4806 ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_worker_reads_the_index_and_a_day_only_when_its_digest_moved(env, r2, monkeypatch, tmp_path):
    sq, obj = _published(env, r2, monkeypatch, tmp_path)
    from api.services import spike_share
    monkeypatch.setattr(spike_share, "due", lambda now=None: DAY)
    asked = []
    get = lambda k: asked.append(k) or r2.get(k)                                       # noqa: E731
    assert [d["ymd"] for d in settle_share.run_due(get=get)["days"]] == [YMD]
    asked.clear()
    assert settle_share.run_due(get=get)["days"] == [] and asked == [settle_share.INDEX_KEY], "one read a pass"


def _spike_object(sq, high, at):
    """bars-api's spike repair of the 15:45 5m bar, in the spike share's own object (#4768): after its settle (`at`)."""
    r = _row(sq, "SPY", "5", T)
    from api.services import spike_share
    return {"v": spike_share.VERSION, "ymd": YMD, "digest": "spike1", "tickers": {"SPY": {
        "at": at, "keys": {"5": [T]}, "rows": {"5": [[T, r[1], high, r[3], r[4], r[5]]]}}}}


def _vendor_wick(sq, obj, wick):
    """The settle's row of the 15:45 bar: the vendor's, with the print's longer wick and the late block."""
    row = next(r for r in obj["tickers"]["SPY"]["rows"]["5"] if r[0] == T)
    row[2] = wick
    return obj


def test_on_a_spike_repaired_bar_the_worker_keeps_its_own_high_and_low(env, r2, monkeypatch, tmp_path):
    sq, obj = _published(env, r2, monkeypatch, tmp_path)
    from api.services import spike_repair
    r = _row(sq, "SPY", "5", T)
    spike_repair.record_keys("SPY", "5", [T], 1.0)                                     # repaired here, as r[2]
    st = settle_share.apply_day(_vendor_wick(sq, obj, r[2] + 0.5), write=True)
    assert st["kept_hl"] >= 1
    got = _row(sq, "SPY", "5", T)
    assert got[2] == r[2] and got[5] == r[5] + 1_000_000, "the repaired high stays, the settled volume lands"


def test_the_settle_share_runs_before_the_spike_share_in_a_pass(monkeypatch):
    from api.services import ffseed, spike_share
    order = []
    monkeypatch.setattr(settle_share, "run_due", lambda *a, **k: order.append("settle"))
    monkeypatch.setattr(spike_share, "run_due", lambda *a, **k: order.append("spike"))
    ffseed.share_steps()
    assert order == ["settle", "spike"]


def test_same_key_both_shares_in_one_pass_the_repaired_high_survives(env, r2, monkeypatch, tmp_path):
    """The settle's row (the vendor's wick, the late block) and the spike repair's high for ONE bar, in one pass."""
    sq, obj = _published(env, r2, monkeypatch, tmp_path)
    from api.services import ffseed, spike_share
    monkeypatch.setenv("SETTLE_SHARE", "1")
    monkeypatch.setenv("SPIKE_SHARE", "1")
    monkeypatch.setattr(spike_share, "due", lambda now=None: DAY)
    r = _row(sq, "SPY", "5", T)
    repaired = r[2] - 0.02
    sq.put_bars("SPY", "5", [{"t": T, "o": r[1], "h": r[2] + 0.5, "l": r[3], "c": r[4], "v": r[5]}])   # the print here
    r2[settle_share.KEY.format(ymd=YMD)] = gzip.compress(json.dumps(_vendor_wick(sq, obj, r[2] + 0.5)).encode())
    r2[settle_share.INDEX_KEY] = json.dumps({str(YMD): "another"}).encode()
    r2[f"spike-repaired/{YMD}.json.gz"] = gzip.compress(json.dumps(_spike_object(sq, repaired, obj["tickers"]["SPY"]["at"] + 10)).encode())
    ffseed.share_steps()
    got = _row(sq, "SPY", "5", T)
    assert round(got[2], 4) == round(repaired, 4) and got[5] == r[5] + 1_000_000


def test_a_session_the_worker_read_again_after_the_settle_keeps_its_own_rows(env, r2, monkeypatch, tmp_path):
    sq, obj = _published(env, r2, monkeypatch, tmp_path)
    at = obj["tickers"]["SPY"]["at"]
    (tmp_path / "ffseed_intraday_complete.json").write_text(json.dumps(
        {"v": 1, "asof": "2026-11-12", "tfs": {"5": {"SPY": [1, "2026-11-11", at + 100]}}}))
    old5 = _row(sq, "SPY", "5", T)
    st = settle_share.apply_day(obj, write=True)
    assert st["newer_read"] == 1 and _row(sq, "SPY", "5", T) == old5
    assert st["rows"] == 3, "the 15m / 30m / 60m this store did not read again still take the settled rows"


def test_the_publish_reports_its_size_and_keeps_14_days_of_dry_files(env, r2, monkeypatch, tmp_path):
    sq, vendor = env
    monkeypatch.setenv("SETTLE_SHARE", "dry")
    monkeypatch.setenv("SETTLE_SHARE_PROBE", "")
    for name in ("settle_share_publish_20261001.json", "settle_share_dry_20261001.json",
                 "settle_share_publish_20261110.json"):
        (tmp_path / name).write_text("{}")
    _late(vendor, _stream_day(sq))
    bls.settle_pass(_AFTER)
    st = json.loads((tmp_path / f"settle_share_publish_{YMD}.json").read_text())["stats"]
    assert st["rows"] == 4 and st["bytes_gz"] < st["bytes_raw"] and st["build_ms"] >= 0
    assert not (tmp_path / "settle_share_publish_20261001.json").exists()
    assert not (tmp_path / "settle_share_dry_20261001.json").exists()
    assert (tmp_path / "settle_share_publish_20261110.json").exists() and settle_share.KEEP_DAYS == 14


def test_the_dry_pass_counts_what_a_newer_seal_would_drop_instead_of_listing_it(env, r2, monkeypatch, tmp_path):
    """(pack reconcile PR) `put_bars(checked_at=at)` drops a row inside a seal a NEWER provider check of the worker took;
    the dry pass, which never writes, counted it as a change. Now it is `sealed`, and the write leaves it as it is."""
    sq, obj = _published(env, r2, monkeypatch, tmp_path)
    at = obj["tickers"]["SPY"]["at"]
    for tf in ("5", "15", "30", "60"):
        sq.record_sealed("SPY", tf, float(_ts(20, 0, (2026, 11, 12))), float(_ts(4, 0) - 1), at + 100)
    sq.flush_meta()
    assert sq.series_meta("SPY", "5")["sealed_checked_at"] == at + 100
    dry = settle_share.apply_day(obj, write=False)
    assert dry["changes"] == [] and dry["sealed"] == 4
    old5 = _row(sq, "SPY", "5", T)
    wet = settle_share.apply_day(obj, write=True)
    assert wet["sealed"] == 4 and wet["rows"] == 0 and _row(sq, "SPY", "5", T) == old5
