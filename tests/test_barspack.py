"""Universe Bars Pack builder (api/services/barspack.py).

The critical property: what the client reconstructs from a shard must be
byte-identical to the sanitized serve-shaped bars fed into the pack — because
those are exactly what /api/bars serves (barspack reads them via the same
_fmt_sqlite_bars serve path). These tests pin the encode/decode round-trip,
stable sharding, and the size-floor gate that stops an empty pack from
overwriting a good one.
"""
import gzip
import json
from datetime import datetime

import pytest

from api.services import barspack


def _et(y, mo, d, h, mi):
    return datetime(y, mo, d, h, mi, tzinfo=barspack._ET)


# 2026-08-18 = Tue, 08-17 = Mon, 08-14 = Fri, 08-15 = Sat, 08-16 = Sun.

def test_last_complete_session_post_close_is_today():
    assert barspack._last_complete_session_ymd(_et(2026, 8, 18, 17, 0)) == 20260818


def test_last_complete_session_midsession_is_prior_day():
    # Mid-session (before 16:30 ET) → today's bar is partial → last COMPLETE is Monday.
    assert barspack._last_complete_session_ymd(_et(2026, 8, 18, 14, 0)) == 20260817


def test_last_complete_session_weekend_is_friday():
    assert barspack._last_complete_session_ymd(_et(2026, 8, 15, 12, 0)) == 20260814  # Sat
    assert barspack._last_complete_session_ymd(_et(2026, 8, 16, 12, 0)) == 20260814  # Sun


def test_safe_to_build_never_mid_session():
    assert barspack._safe_to_build(_et(2026, 8, 18, 17, 0)) is True   # post-close weekday
    assert barspack._safe_to_build(_et(2026, 8, 18, 14, 0)) is False  # mid-session weekday
    assert barspack._safe_to_build(_et(2026, 8, 15, 12, 0)) is True   # weekend


def test_should_build_rebuilds_after_close(monkeypatch):
    monkeypatch.setattr(barspack, "_read_session_marker", lambda: (20260817, 1.0))  # Mon published
    assert barspack._should_build_now(_et(2026, 8, 18, 17, 0)) is True   # Tue closed → new session
    monkeypatch.setattr(barspack, "_read_session_marker", lambda: (20260818, 1.0))  # Tue, comprehensive
    assert barspack._should_build_now(_et(2026, 8, 18, 17, 0)) is False


def test_should_build_never_mid_session_even_when_stale(monkeypatch):
    monkeypatch.setattr(barspack, "_read_session_marker", lambda: (20260101, 1.0))  # very stale
    assert barspack._should_build_now(_et(2026, 8, 18, 14, 0)) is False  # market open → never build


def test_should_build_self_heals_a_behind_pack_on_weekend(monkeypatch):
    monkeypatch.setattr(barspack, "_read_session_marker", lambda: (20260813, 1.0))  # behind Friday
    assert barspack._should_build_now(_et(2026, 8, 15, 12, 0)) is True     # Sat → rebuild to Fri
    monkeypatch.setattr(barspack, "_read_session_marker", lambda: (20260814, 1.0))  # already at Friday
    assert barspack._should_build_now(_et(2026, 8, 15, 12, 0)) is False


def test_rebuilds_same_session_when_long_tail_coverage_improves(monkeypatch):
    # Published Tue at 50% coverage; long tail has since warmed to 80% → rebuild.
    monkeypatch.setattr(barspack, "_read_session_marker", lambda: (20260818, 0.50))
    monkeypatch.setattr(barspack, "_daily_coverage_ratio", lambda *a, **k: 0.80)
    assert barspack._should_build_now(_et(2026, 8, 18, 18, 0)) is True


def test_no_same_session_rebuild_when_coverage_barely_moved(monkeypatch):
    monkeypatch.setattr(barspack, "_read_session_marker", lambda: (20260818, 0.50))
    monkeypatch.setattr(barspack, "_daily_coverage_ratio", lambda *a, **k: 0.51)  # < +0.03
    assert barspack._should_build_now(_et(2026, 8, 18, 18, 0)) is False


def test_no_same_session_rebuild_once_comprehensive(monkeypatch):
    # At/above the comprehensive bar → stop rebuilding this session (even if it ticks up).
    monkeypatch.setattr(barspack, "_read_session_marker", lambda: (20260818, 0.95))
    monkeypatch.setattr(barspack, "_daily_coverage_ratio", lambda *a, **k: 1.0)
    assert barspack._should_build_now(_et(2026, 8, 18, 18, 0)) is False


def test_legacy_int_marker_reads_zero_coverage(monkeypatch, tmp_path):
    # A pre-coverage marker file (plain int) → (session, 0.0) so a rebuild can fire.
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    (tmp_path / barspack._SESSION_MARKER_FILE).write_text("20260818")
    assert barspack._read_session_marker() == (20260818, 0.0)
    # round-trip of the new format
    barspack._write_session_marker(20260818, 0.732)
    assert barspack._read_session_marker() == (20260818, 0.732)


def _synthetic_bars(sym, tf, depth):
    """Deterministic per (sym, tf) bars in the server shape (ISO date t)."""
    base = abs(hash((sym, tf))) % 50
    n = 3 + (abs(hash(sym)) % 4)   # 3..6 bars
    return [
        {
            "t": f"2026-08-{10 + i:02d}",
            "o": round(base + i + 0.1, 4),
            "h": round(base + i + 1.2, 4),
            "l": round(base + i - 0.3, 4),
            "c": round(base + i + 0.7, 4),
            "v": (base + i + 1) * 1000,
        }
        for i in range(n)
    ]


def _decode_shard(gz: bytes) -> dict:
    """Client-side reconstruction: columnar arrays → row bars [{t,o,h,l,c,v}]."""
    obj = json.loads(gzip.decompress(gz).decode("utf-8"))
    out = {}
    for sym, tfs in obj["tickers"].items():
        out[sym] = {}
        for tf, cols in tfs.items():
            n = len(cols["t"])
            out[sym][tf] = [
                {k: cols[k][i] for k in ("t", "o", "h", "l", "c", "v")}
                for i in range(n)
            ]
    return out


def test_columnar_roundtrip_is_exact():
    bars = _synthetic_bars("AAPL", "D", 300)
    cols = barspack._columnar(bars)
    n = len(cols["t"])
    rebuilt = [{k: cols[k][i] for k in ("t", "o", "h", "l", "c", "v")} for i in range(n)]
    assert rebuilt == bars


def test_shard_of_is_stable_and_in_range():
    for sym in ("AAPL", "NVDA", "BRK-B", "SPY", "A", "ZZZZ"):
        idx = barspack._shard_of(sym, 12)
        assert 0 <= idx < 12
        assert idx == barspack._shard_of(sym, 12)  # deterministic


def test_build_encodes_every_ticker_and_decodes_identically(monkeypatch):
    monkeypatch.setattr(barspack, "_sanitized_bars", _synthetic_bars)
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)
    universe = [f"T{i:03d}" for i in range(200)]

    built = barspack.build(depth=300, num_shards=8, tickers=universe, date="2026-08-14")
    manifest = built["manifest"]
    shards = built["shards"]

    assert manifest["version"] == "2026-08-14"
    assert manifest["format"] == barspack.PACK_FORMAT
    assert manifest["ticker_count"] == 200
    # Numbered shards: every one named in the manifest is present, and vice-versa
    # (the delta file is tracked under manifest["delta"], the hot shard under
    # manifest["hot"] — both separate from the numbered set).
    numbered = {k for k in shards if not (k.endswith("/delta.json.gz")
                                          or k.endswith("/hot.json.gz"))}
    assert {s["name"] for s in manifest["shards"]} == numbered
    assert manifest["delta"]["name"] in shards

    # Hot shard: present, tracked under manifest["hot"], and carries the priority
    # names (e.g. SPY) so a first-visit browser can ingest just this one file.
    assert manifest["hot"]["name"] in shards
    assert manifest["hot"]["name"].endswith("/hot.json.gz")
    hot_decoded = _decode_shard(shards[manifest["hot"]["name"]])
    assert "SPY" in hot_decoded and "QQQ" in hot_decoded

    # Reconstruct the WHOLE universe from the numbered shards and compare.
    seen = {}
    total_bars = 0
    for key in numbered:
        for sym, tfs in _decode_shard(shards[key]).items():
            seen[sym] = tfs
            for tf, bars in tfs.items():
                total_bars += len(bars)
                assert bars == _synthetic_bars(sym, tf, 300)  # byte-identical
    assert set(seen) == set(universe)
    assert total_bars == manifest["bar_count"]


def _closes(values, day=1):
    return [{"t": f"2026-08-{day + i:02d}", "o": 1.0, "h": 1.0, "l": 1.0, "c": c, "v": 1} for i, c in enumerate(values)]


def test_spark_code_places_each_close_between_the_lowest_and_the_highest():
    # (64 steps: 'A' is the lowest close, '_' the highest; the first character says which way it went)
    assert barspack._spark_code(_closes([10, 20, 15, 10, 20])) == "+A_gA_"
    assert barspack._spark_code(_closes([20, 10, 20, 15, 19.99])) == "-_A_g_"    # (one cent down still reads down)
    assert barspack._spark_code(_closes([5, 5, 5, 5, 5])) == "+AAAAA"
    assert barspack._spark_code(_closes([1, 2, 3, 4])) is None
    assert barspack._spark_code(_closes([1, 2, float("nan"), 3, 4])) is None
    assert barspack._spark_code(_closes([1, 2, None, 3, 4, 5])) == "+AQgv_"
    assert len(barspack._spark_code(_closes(range(1, 29)) + _closes(range(1, 29)))) == 1 + barspack.SPARK_BARS


def test_build_emits_one_sparkline_file(monkeypatch):
    def bars(sym, tf, depth):
        if sym == "T001":
            return _closes([3, 2])                         # too short to draw
        return _closes([1, 2, 3, 4, 5 if tf == "D" else 0])   # (a weekly or monthly row here would read '-')
    monkeypatch.setattr(barspack, "_sanitized_bars", bars)
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)
    built = barspack.build(num_shards=2, tickers=["T000", "T001", "T002"], date="2026-08-05")
    assert "spark" not in built["manifest"]               # (publish names it, once it is uploaded)
    assert not [k for k in built["shards"] if "spark" in k]
    spark = built["spark"]["meta"]
    assert spark["name"] == "barspack/2026-08-05/spark.json.gz"
    raw = built["spark"]["body"]
    assert spark["bytes"] == len(raw) and spark["tickers"] == 2
    body = json.loads(gzip.decompress(raw))
    assert body["asof"] == "2026-08-05"
    assert body["tickers"] == {"T000": "+AQgv_", "T002": "+AQgv_"}


def test_a_sparkline_that_fails_never_costs_the_pack_its_ticker(monkeypatch):
    def boom(_bars):
        raise ValueError("no")
    monkeypatch.setattr(barspack, "_spark_code", boom)
    monkeypatch.setattr(barspack, "_sanitized_bars", _synthetic_bars)
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)
    built = barspack.build(num_shards=2, tickers=["T000", "T001"], date="2026-08-14")
    assert built["manifest"]["ticker_count"] == 2
    assert built["spark"] is None


def test_a_sparkline_file_that_fails_never_costs_the_pack(monkeypatch):
    monkeypatch.setattr(barspack, "_sanitized_bars", lambda sym, tf, depth: _closes([1, 2, 3, 4, 5]))
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)
    real = json.dumps

    def dumps(obj, *a, **k):
        if isinstance(obj, dict) and "asof" in obj:
            raise ValueError("no")
        return real(obj, *a, **k)
    monkeypatch.setattr(barspack.json, "dumps", dumps)
    built = barspack.build(num_shards=2, tickers=["T000"], date="2026-08-05")
    assert built["spark"] is None and built["manifest"]["ticker_count"] == 1


@pytest.mark.parametrize("fails", ["false", "raises", None])
def test_publish_uploads_the_sparklines_apart_and_names_them_only_once_they_are_there(monkeypatch, fails):
    from api.services import data_sync
    put = {}

    def put_bytes(key, body, _type):
        if key.endswith("/spark.json.gz") and fails:
            if fails == "raises":
                raise OSError("no")
            return False
        put[key] = body
        return True
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", put_bytes)
    monkeypatch.setattr(barspack, "_prune", lambda *a: None)
    meta = {"name": "barspack/2026-08-05/spark.json.gz", "bytes": 1, "tickers": 1}
    barspack.publish({"manifest": {"version": "2026-08-05"}, "shards": {"barspack/2026-08-05/000.json.gz": b"x"},
                      "spark": {"meta": meta, "body": b"s"}})
    latest = json.loads(put["barspack/latest.json"])
    assert latest["version"] == "2026-08-05"
    assert latest.get("spark") == (None if fails else meta)
    assert (meta["name"] in put) is (not fails)


def test_build_emits_delta_tail(monkeypatch):
    monkeypatch.setattr(barspack, "_sanitized_bars", _synthetic_bars)
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)
    monkeypatch.setattr(barspack, "_DELTA_TAIL", 2)
    universe = [f"T{i:03d}" for i in range(50)]

    built = barspack.build(depth=300, num_shards=4, tickers=universe, date="2026-08-14")
    dkey = built["manifest"]["delta"]["name"]
    assert dkey == "barspack/2026-08-14/delta.json.gz"
    assert dkey in built["shards"]

    # The delta holds the LAST _DELTA_TAIL bars of each series (or fewer).
    dpayload = _decode_shard(built["shards"][dkey])
    assert set(dpayload) == set(universe)
    for sym, tfs in dpayload.items():
        for tf, bars in tfs.items():
            full = _synthetic_bars(sym, tf, 300)
            assert bars == full[-2:]  # tail of exactly the full series


def test_build_seed_is_set_fingerprint(monkeypatch):
    monkeypatch.setattr(barspack, "_sanitized_bars", _synthetic_bars)
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)
    seed = lambda ts: barspack.build(depth=50, num_shards=4, tickers=ts, date="2026-08-14")["manifest"]["seed"]
    a = seed(["AAA", "BBB", "CCC"])
    assert a == seed(["CCC", "BBB", "AAA"])   # order-independent
    assert a != seed(["AAA", "BBB"])          # different SET → different seed
    assert len(a) == 12


def test_build_refuses_below_floor(monkeypatch):
    monkeypatch.setattr(barspack, "_sanitized_bars", _synthetic_bars)
    monkeypatch.setattr(barspack, "MIN_TICKERS", 10_000)  # unreachable
    with pytest.raises(barspack.BarsPackError):
        barspack.build(depth=300, num_shards=4, tickers=["AAPL", "MSFT"], date="2026-08-14")


def test_build_refuses_stale_pack(monkeypatch):
    """Freshness floor: a pack whose newest daily bar is well behind the built-for
    day's expected session must be refused (the worker-bars.db-frozen guard).
    _synthetic_bars ends ~2026-08-15; building it FOR 2026-09-15 makes it a month
    stale → BarsPackError."""
    monkeypatch.setattr(barspack, "_sanitized_bars", _synthetic_bars)
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)
    with pytest.raises(barspack.BarsPackError, match="stale"):
        barspack.build(depth=50, num_shards=4, tickers=["AAA", "BBB"], date="2026-09-15")


def test_build_skips_tickers_with_no_bars(monkeypatch):
    def _sparse(sym, tf, depth):
        return _synthetic_bars(sym, tf, depth) if sym == "AAPL" else []
    monkeypatch.setattr(barspack, "_sanitized_bars", _sparse)
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)

    built = barspack.build(depth=300, num_shards=4, tickers=["AAPL", "EMPTY1", "EMPTY2"], date="2026-08-14")
    assert built["manifest"]["ticker_count"] == 1
    decoded = {}
    for gz in built["shards"].values():
        decoded.update(_decode_shard(gz))
    assert set(decoded) == {"AAPL"}


def test_sanitized_bars_uses_the_serve_path(monkeypatch):
    """_sanitized_bars must go through _fmt_sqlite_bars WITH the ticker (so the
    serve-time sanitize is applied) and never trigger a provider fetch."""
    calls = {}

    def _fake_get_bars(ticker, tf, depth):
        calls["get_bars"] = (ticker, tf, depth)
        return [(20260813, 1.0, 2.0, 0.5, 1.5, 100)]

    def _fake_fmt(rows, tf, ticker):
        calls["fmt"] = (tuple(rows), tf, ticker)
        return [{"t": "2026-08-13", "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 100}]

    import api.services.bars_sqlite as bs
    import api.services.bars_fetch as bf
    monkeypatch.setattr(bs, "get_bars", _fake_get_bars)
    monkeypatch.setattr(bf, "_fmt_sqlite_bars", _fake_fmt)

    out = barspack._sanitized_bars("AAPL", "D", 300)
    assert out and out[0]["t"] == "2026-08-13"
    assert calls["get_bars"] == ("AAPL", "D", 300)
    # ticker WAS passed to the formatter (→ sanitize applied)
    assert calls["fmt"][2] == "AAPL"


def test_build_suppresses_meta_warm(monkeypatch):
    """The builder must sanitize with warm-suppression active, so a universe
    sweep never schedules a provider (FMP) corporate-action fetch."""
    import api.services.bars_sanitize as san
    seen = {}

    def _fake_fmt(rows, tf, ticker):
        # Capture whether suppression is active at the moment sanitize runs.
        seen["suppressed"] = san._suppress_warm.get()
        return [{"t": "2026-08-13", "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 100}]

    import api.services.bars_sqlite as bs
    import api.services.bars_fetch as bf
    monkeypatch.setattr(bs, "get_bars", lambda *a: [(20260813, 1.0, 2.0, 0.5, 1.5, 100)])
    monkeypatch.setattr(bf, "_fmt_sqlite_bars", _fake_fmt)

    barspack._sanitized_bars("AAPL", "D", 300)
    assert seen["suppressed"] is True
    # and the flag is reset afterwards (context cleanly exited)
    assert san._suppress_warm.get() is False


# ── Universe snapshot stabilizer (widened active-universe pack, 2026-09-03) ──────
# The pack universe grew from the static ~3.7k cap list to the LIVE ~13k active
# stock+ETF reference feed. The seed = md5(included tickers), and the delta path
# can only UPDATE tickers (never ADD), so any ticker-set change forces every browser
# to re-download the whole pack. These pin that the live feed is snapshotted so the
# seed stays stable between weekly refreshes (and degrades safely when the feed is
# down). See barspack._universe.
import os
import time as _time


def _fake_syms(n, prefix):
    return [f"{prefix}{i}" for i in range(n)]


def test_universe_persists_snapshot_from_reference_feed(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(barspack, "_reference_universe_syms", lambda: set(_fake_syms(2000, "REF")))
    uni = barspack._universe()
    assert "REF0" in uni and "REF1999" in uni
    assert os.path.exists(barspack._universe_snapshot_path())  # persisted for reuse


def test_universe_reuses_fresh_snapshot_without_hitting_feed(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with open(barspack._universe_snapshot_path(), "w") as f:
        json.dump(_fake_syms(2000, "SNAP"), f)
    calls = {"n": 0}

    def _boom():
        calls["n"] += 1
        return set(_fake_syms(2000, "LIVE"))

    monkeypatch.setattr(barspack, "_reference_universe_syms", _boom)
    uni = barspack._universe()
    assert calls["n"] == 0                       # fresh snapshot → feed never called
    assert "SNAP0" in uni and "LIVE0" not in uni


def test_universe_refreshes_when_snapshot_is_stale(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    p = barspack._universe_snapshot_path()
    with open(p, "w") as f:
        json.dump(_fake_syms(2000, "OLD"), f)
    old = _time.time() - (barspack._UNIVERSE_SNAPSHOT_TTL_DAYS + 1) * 86400
    os.utime(p, (old, old))
    monkeypatch.setattr(barspack, "_reference_universe_syms", lambda: set(_fake_syms(2000, "NEW")))
    uni = barspack._universe()
    assert "NEW0" in uni and "OLD0" not in uni   # stale → refreshed from feed


def test_universe_prefers_stale_snapshot_over_floor_when_feed_down(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    p = barspack._universe_snapshot_path()
    with open(p, "w") as f:
        json.dump(_fake_syms(2000, "GOOD"), f)
    old = _time.time() - (barspack._UNIVERSE_SNAPSHOT_TTL_DAYS + 1) * 86400
    os.utime(p, (old, old))
    monkeypatch.setattr(barspack, "_reference_universe_syms", lambda: set())  # feed down
    uni = barspack._universe()
    assert "GOOD0" in uni                         # stale snapshot beats floor-only
    assert "GOOD0" in json.load(open(p))          # + not overwritten (empty ref → no save)


def test_universe_falls_back_to_floor_when_no_snapshot_and_feed_down(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))  # empty dir → no snapshot
    monkeypatch.setattr(barspack, "_reference_universe_syms", lambda: set())
    uni = barspack._universe()
    assert len(uni) >= barspack.MIN_TICKERS       # cap∪themes floor still ships


# ── (2026-12-09) the vendor's lowercase-marked tickers are no universe symbol ─────────────────────────────────────────
# 19 typed tickers of the 2026-12-08 runs (WRBPF, CFGPH, OTAIR...) were named ABSENT by the device seed while the
# serving pods answered 5m rows for them. Each is a preferred or a right the vendor writes `WRBpF` / `OTAIr`
# (api/services/vendor_symbols.py): the reference read upper-cased it into the universe as `WRBPF`, the nightly pass
# asked the vendor for `WRBPF` (nothing, cleanly), and the seed called it absent; the serving pods still hold the 5m
# rows their minute stream wrote under that key up to 2026-11-17. A marked ticker never enters the universe now, so the
# seed claims nothing about it under ANY spelling, and the chart asks the server, as for any symbol outside the build.
import pytest as _pytest


def _fake_reference(monkeypatch, stocks):
    # the vendor's listing: ETFs are `type: ETF` under `stocks`; a market it does not list is refused (None)
    from api.services import massive
    monkeypatch.setattr(massive, "list_reference_tickers_complete",
                        lambda market, active=True: [{"ticker": t} for t in stocks] if market == "stocks" else None)


@_pytest.mark.parametrize("vendor, spellings", [
    ("WRBpF", ("WRBPF", "WRB-PF", "WRB.PF", "WRBpF")),     # a preferred series
    ("CFGpH", ("CFGPH", "CFG-PH", "CFG.PH", "CFGpH")),
    ("OTAIr", ("OTAIR", "OTAI-R", "OTAI.R", "OTAIr")),     # a right
    ("BCpC", ("BC-PC", "BC.PC", "BCpC")),                  # Brunswick pref C; Balchem's common BCPC stays (below)
])
def test_a_vendor_marked_ticker_is_in_the_universe_under_no_spelling(monkeypatch, vendor, spellings):
    _fake_reference(monkeypatch, [vendor, "BCPC", "BRK.B", "SJW", "AAPL", "SPY"])
    got = barspack._reference_universe_syms()
    assert got == {"BCPC", "BRK.B", "SJW", "AAPL", "SPY"}         # the plain and class-share names exactly as before
    for s in spellings:
        assert s not in got


def test_a_v1_snapshot_is_never_read_fresh_and_a_v2_one_is(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with open(tmp_path / barspack._UNIVERSE_SNAPSHOT_FILE_V1, "w") as f:      # fresh, but written before the rule
        json.dump(_fake_syms(2000, "V1") + ["WRBPF"], f)
    _fake_reference(monkeypatch, _fake_syms(2000, "LIVE") + ["WRBpF"])
    uni = barspack._universe()
    assert "LIVE0" in uni and "V10" not in uni and "WRBPF" not in uni
    assert os.path.basename(barspack._universe_snapshot_path()) == ".barspack_universe.v2.json"
    assert "WRBPF" not in json.load(open(barspack._universe_snapshot_path()))
    # the next build reads the v2 snapshot (the feed is not asked)
    monkeypatch.setattr(barspack, "_reference_universe_syms", lambda: (_ for _ in ()).throw(AssertionError("asked")))
    assert "LIVE0" in barspack._universe()


def test_the_v1_snapshot_is_still_the_feed_down_fallback(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with open(tmp_path / barspack._UNIVERSE_SNAPSHOT_FILE_V1, "w") as f:
        json.dump(_fake_syms(2000, "V1"), f)
    monkeypatch.setattr(barspack, "_reference_universe_syms", lambda: set())   # feed down, no v2 file yet
    assert "V10" in barspack._universe()                                     # never the 13k -> 3.8k shrink


def test_the_universe_reads_the_whole_listing_or_none(tmp_path, monkeypatch):
    # (2026-12-09) the best-effort listing keeps a list CUT at a failed page (and caches it 24 h); the universe reads
    # the whole listing (`list_reference_tickers_complete`) and a market that cannot be read whole is no listing at all
    from api.services import massive
    monkeypatch.setattr(massive, "list_reference_tickers",
                        lambda **k: (_ for _ in ()).throw(AssertionError("the best-effort listing was read")))
    monkeypatch.setattr(massive, "list_reference_tickers_complete",
                        lambda market, active=True: None)                  # the listing cut at a failed page
    assert barspack._reference_universe_syms() == set()
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with open(tmp_path / barspack._UNIVERSE_SNAPSHOT_FILE_V1, "w") as f:
        json.dump(_fake_syms(2000, "V1"), f)
    assert "V10" in barspack._universe()                                     # the last snapshot, as when the feed is down
    assert not os.path.exists(barspack._universe_snapshot_path())            # and nothing saved


def test_a_market_the_vendor_does_not_list_never_blocks_the_refresh(tmp_path, monkeypatch):
    # (2026-12-09) the reference endpoint lists stocks / crypto / fx / otc / indices, ETFs under `stocks`. The universe
    # asked `market=etf` too, which the vendor does not list; IF the vendor refuses it (None), the whole-or-nothing read
    # would never refresh the snapshot. A vendor that refuses every unlisted market must not block the refresh.
    asked = []
    from api.services import massive

    def listing(market, active=True):
        asked.append(market)
        if market not in ("stocks", "crypto", "fx", "otc", "indices"):
            return None                                                   # the vendor refuses a market it does not list
        return [{"ticker": t} for t in _fake_syms(2000, "NEW") + ["SPY", "MTEKW", "CAQUU"]] if market == "stocks" else []
    monkeypatch.setattr(massive, "list_reference_tickers_complete", listing)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with open(tmp_path / barspack._UNIVERSE_SNAPSHOT_FILE, "w") as f:      # last week's snapshot, past its TTL
        json.dump(_fake_syms(2000, "OLD"), f)
    old = _time.time() - (barspack._UNIVERSE_SNAPSHOT_TTL_DAYS + 1) * 86400
    os.utime(tmp_path / barspack._UNIVERSE_SNAPSHOT_FILE, (old, old))
    uni = barspack._universe()
    assert {"NEW0", "SPY", "MTEKW", "CAQUU"} <= set(uni) and "OLD0" not in uni       # refreshed: the new listing
    assert "NEW0" in json.load(open(barspack._universe_snapshot_path()))             # and saved as the snapshot
    assert asked and set(asked) <= {"stocks", "crypto", "fx", "otc", "indices"}


@_pytest.mark.parametrize("v2_first", [False, True])
def test_a_reference_list_much_smaller_than_the_last_snapshot_is_refused(tmp_path, monkeypatch, v2_first):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    last = tmp_path / (barspack._UNIVERSE_SNAPSHOT_FILE if v2_first else barspack._UNIVERSE_SNAPSHOT_FILE_V1)
    with open(last, "w") as f:
        json.dump(_fake_syms(20000, "S"), f)
    if v2_first:                                                             # a v2 snapshot past its TTL
        old = _time.time() - (barspack._UNIVERSE_SNAPSHOT_TTL_DAYS + 1) * 86400
        os.utime(last, (old, old))
    before = os.path.getmtime(last)
    _fake_reference(monkeypatch, _fake_syms(10000, "S"))                     # a listing that lost half its names
    uni = barspack._universe()
    assert "S19999" in uni and "S0" in uni                                   # the last snapshot, whole
    assert os.path.getmtime(last) == before and len(json.load(open(last))) == 20000
    if not v2_first:
        assert not os.path.exists(barspack._universe_snapshot_path())        # no v2 file from a cut list
    # a list at the floor's share or more is taken (the marked names the v2 rule drops are ~3%)
    _fake_reference(monkeypatch, _fake_syms(19500, "S"))
    uni = barspack._universe()
    assert "S19499" in uni and "S19999" not in uni
    assert len(json.load(open(barspack._universe_snapshot_path()))) >= 19500


def test_manifest_sample_is_sorted_and_names_only_built_daily_series(monkeypatch):
    """(2026-12-12) a browser's presence probe asks for PRESENCE_SAMPLE `${sym}_D` keys by name: the manifest names
    them, sorted (every browser asks the same keys), and only tickers the pack built a D series for."""
    def bars(sym, tf, depth):
        if sym.startswith("NOD") and tf == "D":
            return []                                  # built W/M only: never a presence key
        if sym.startswith("NONE"):
            return []                                  # nothing built at all
        return _synthetic_bars(sym, tf, 30)
    monkeypatch.setattr(barspack, "_sanitized_bars", bars)
    monkeypatch.setattr(barspack, "MIN_TICKERS", 1)
    monkeypatch.setattr(barspack, "MIN_BARS", 1)
    universe = [f"T{i:03d}" for i in range(99, -1, -1)] + ["NOD1", "NONE1", "A00"]   # out of order on purpose
    m = barspack.build(depth=30, num_shards=8, tickers=universe, date="2026-08-14")["manifest"]
    want = sorted([f"T{i:03d}" for i in range(100)] + ["A00"])[: barspack.PRESENCE_SAMPLE]
    assert m["sample"] == want
    assert "NOD1" not in m["sample"] and "NONE1" not in m["sample"]
