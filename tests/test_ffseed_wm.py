"""The weekly and monthly seed packs (2026-12-02, api/services/ffseed.py `wm_full_window`).

The device derived W / M from its full-depth D copy and that was switched off on evidence: the server's W / M history
is the STORED weekly / monthly rows, not its D resampled. So W and M are seeded as their own packs. What is pinned here:

  * a W / M pack holds what `/api/bars` answers once the stored daily runs through the as-of session: the stored rows,
    with the periods from the one holding the stored tail onward rebuilt from the stored daily (`_wm_overlay`), the
    period IN PROGRESS at the as-of session included (a weekly bar's `t` is the week's Friday, after a Wednesday as-of);
  * the build never writes the store, and never asks this process's live-daily state (the worker runs no daily poll);
  * a symbol whose tail is NOT the daily's derivation (the daily is behind the as-of session, or the stored W / M row
    holds trading the daily lacks) is left out, counted `underived`: no device can reproduce its served answer;
  * W / M never join the first-frame packs' rules: `build` without `tfs` builds the six as before, only the nightly
    path adds them under `FFSEED_WM=full` (2026-12-10: tests/test_ffseed_wm_exceptions.py otherwise), and a W / M pack that is unfit is refused alone and starts no retry;
  * the format holds a W / M series like a D one (dates), and the daily delta carries it.

After the review of #3716:

  * nothing about W / M can stop the build: an exception while building or uploading one (not only an unfit pack) is
    recorded under `refused_wm` and the other timeframes are published;
  * a refused seam between the sealed history and the tail is not derived (the deep rows never went through the overlay);
  * a symbol whose corporate-action metadata is cold is derived only when the build's own split list answered and does
    not name it (the overlay tells a split-sized basis step only from declared splits);
  * the build starts no listing proof (a provider call) for a daily that begins inside the period.

Each behaviour rail has a CONTROL beside it: the same assertion run against the rule it replaces must fail.
All data synthetic.
"""
import re
from datetime import date, timedelta
from pathlib import Path

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_sqlite
from api.services import ffseed, ffseed_delta, ffseed_format as fmt

WED, TUE = date(2026, 11, 18), date(2026, 11, 17)
WED_YMD = 20261118
BUILD = "20261119T0130Z"
NO_SPLITS = frozenset()          # the split list answered and names nobody (`ffseed.wm_recent_splits`)
REPO = Path(__file__).resolve().parents[1]


@pytest.fixture
def store(monkeypatch, tmp_path):
    """A real bars.db in a temp dir; no provider, no live daily coverage, no live-daily poll state."""
    bars_fetch.end_request_budget()
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    bls._reset_for_tests()

    def _no_provider(*a, **k):
        raise AssertionError("the seed build must not reach a provider")
    for name in ("_recent_daily_iso", "_delta_weekly", "_delta_monthly", "_fetch_daily_full"):
        if hasattr(bars_fetch, name):
            monkeypatch.setattr(bars_fetch, name, _no_provider)
    for p in ("bars_AAA_", "bars_BBB_", "dhole_", "wmlisting_"):
        bars_fetch.cache.delete_prefix(p)
    monkeypatch.setattr(bls, "covered", lambda t, k: False)
    monkeypatch.setattr(ffseed, "_massive_split_rows", lambda s: (_ for _ in ()).throw(RuntimeError("offline")))
    # the W / M split list of the span: answered, nobody named (a rail below makes it fail, or name the symbol)
    monkeypatch.setattr(ffseed, "_massive_split_range", lambda a, b: [])
    from api.services import bars_sanitize
    for sym in ("AAA", "BBB"):                       # cold corporate-action metadata, as on a worker that never served
        bars_sanitize._META_CACHE.invalidate(bars_sanitize._META_KEY.format(sym))
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    monkeypatch.delenv("FFSEED_WM", raising=False)
    for tf in ("D", "W", "M"):
        monkeypatch.delenv(f"FFSEED_DEPTH_{tf}", raising=False)
    jobs = []
    monkeypatch.setattr(bars_fetch, "_bounded_job", lambda name, *a, **k: jobs.append(name))
    yield jobs
    bars_fetch.end_request_budget()
    bars_sqlite._drop_local_conn()
    bls._reset_for_tests()


def _sessions_through(last, n=130):
    out, d = [], last
    while len(out) < n:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


def _resample(tf, daily):
    return (bars_fetch._resample_weekly_iso if tf == "W" else bars_fetch._resample_monthly_iso)(daily)


def _seed(tf, last=WED, sym="AAA", extra=None):
    """A stored daily ending `last` and a stored W / M table whose CURRENT period is stale (close at the low, a smaller
    volume: a valid bar with old values). `extra`: one more daily bar the W / M table holds and the daily does not."""
    daily = [{"t": d.isoformat(), "o": 100 + i, "h": 101 + i, "l": 99 + i, "c": 100.5 + i, "v": 1000 + i}
             for i, d in enumerate(_sessions_through(last))]
    bars_sqlite.put_bars(sym, "D", daily, date_tf=True)
    if extra is not None:
        stored = [dict(p) for p in _resample(tf, daily + [extra])]
    else:
        stored = [dict(p) for p in _resample(tf, daily)]
        stored[-1]["c"] = stored[-1]["l"]
        stored[-1]["v"] = int(stored[-1]["v"]) - 1
    bars_sqlite.put_bars(sym, tf, stored, date_tf=True)
    return daily, _resample(tf, daily), stored


def _rows(bars):
    return [(b["t"], float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for b in bars]


# ── the keys ────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_period_key_is_the_servers(tf):
    d = date(2025, 12, 20)
    for _ in range(420):                                   # over a year end, a leap day, every weekday
        ymd = int(d.strftime("%Y%m%d"))
        assert ffseed.wm_key_of(tf, ymd) == bars_fetch._wm_key_of(tf, ymd), ymd
        d += timedelta(days=1)


def test_a_weekly_bar_begins_on_its_monday_and_a_monthly_on_its_own_day():
    assert ffseed.period_start_ymd({"t": "2026-11-20"}, "W") == 20261116
    assert ffseed.period_start_ymd({"t": "2026-11-01"}, "M") == 20261101
    assert ffseed.period_start_ymd({"t": "2026-11-18"}, "D") == 20261118
    assert ffseed.reaches_asof({"t": "2026-11-20"}, "W", WED_YMD) and not ffseed.reaches_asof({"t": "2026-11-13"}, "W", WED_YMD)
    assert ffseed.reaches_asof({"t": "2026-11-01"}, "M", WED_YMD) and not ffseed.reaches_asof({"t": "2026-10-01"}, "M", WED_YMD)


# ── the window is the served answer ─────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_window_is_the_stored_rows_with_the_tail_rebuilt_from_the_daily(store, tf):
    daily, periods, stored = _seed(tf)
    bars, raw, derived = ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS)
    assert derived is True and raw == len(stored)
    assert _rows(bars) == _rows(periods), "the pack's rows are not the daily's derivation over the stored rows"
    assert bars[-1]["c"] == daily[-1]["c"] != stored[-1]["c"], "the stale stored tail was packed"
    # the period in progress at a Wednesday as-of is IN the window (a weekly `t` is the Friday after it)
    sel, whole, ok = ffseed.wm_full_window("AAA", tf, 60000, WED_YMD, recent=NO_SPLITS)
    assert ok and whole and _rows(sel) == _rows(periods)
    assert ffseed.reaches_asof(sel[-1], tf, WED_YMD)


@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_build_never_writes_the_store(store, tf):
    _, _, stored = _seed(tf)
    ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS)
    assert not [j for j in store if str(j).startswith("wmderive_")], "the seed build started a W/M store write"
    held = bars_sqlite.get_bars("AAA", tf, 1)[-1]
    assert float(held[4]) == float(stored[-1]["c"]), "the stored tail changed under a read-only build"
    # CONTROL: the request path's overlay (write on) does start that write on the same store
    rows = bars_sqlite.get_bars("AAA", tf, 600)
    assert bars_fetch._wm_overlay("AAA", tf, rows, 600, WED_YMD, daily_current=True) is not None
    assert [j for j in store if str(j).startswith("wmderive_")], "the control cannot see a write: the rail proves nothing"


@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_build_does_not_ask_this_process_for_the_live_daily(store, tf):
    _seed(tf)
    rows = bars_sqlite.get_bars("AAA", tf, 600)
    # CONTROL: asked the request path's way, a process with no live daily (the worker) derives nothing
    assert bars_fetch._wm_overlay("AAA", tf, rows, 600, WED_YMD, write=False) is None
    assert ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS)[2] is True


# ── what is left out ────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("tf", ["W", "M"])
def test_a_daily_behind_the_asof_session_is_underived(store, tf):
    _seed(tf, last=TUE)
    bars, _raw, derived = ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS)
    assert derived is False and bars, "a W/M tail was derived from a daily that lacks the as-of session"
    assert ffseed.wm_full_window("AAA", tf, 60000, WED_YMD, recent=NO_SPLITS) == ([], False, False)
    _data, stats = ffseed.build_tf(tf, ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 0 and stats["underived"] == 1


@pytest.mark.parametrize("tf", ["W", "M"])
def test_a_stored_row_ahead_of_the_daily_is_underived(store, tf):
    nxt = date(2026, 11, 19)
    _seed(tf, last=WED, extra={"t": nxt.isoformat(), "o": 500, "h": 900, "l": 90, "c": 600, "v": 99999})
    assert ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS)[2] is False
    _data, stats = ffseed.build_tf(tf, ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 0 and stats["underived"] == 1


# ── the pack ────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_pack_holds_the_window_whole_and_says_its_tail_is_the_dailys(store, tf):
    _, periods, _ = _seed(tf)
    data, stats = ffseed.build_tf(tf, ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 1 and stats["underived"] == 0 and stats["stale"] == 0 and stats["partial"] == 0
    tr = fmt.read_trailer(data)
    assert tr["tf"] == tf and tr["tunit"] == 86400 and "AAA" in fmt.whole_symbols(tr)
    assert _rows(fmt.read_served(data, "AAA")) == _rows(periods)
    entry = ffseed.manifest_entry(tf, BUILD, data, stats)
    assert entry["tail"] == "daily" and entry["skipped"]["underived"] == 0 and entry["whole"] == {"partial": 0}
    assert "complete" not in entry, "a W/M pack was measured like an intraday one"


def test_the_week_in_progress_is_packed_CONTROL_the_old_date_rule_drops_it(store, monkeypatch):
    _seed("W")
    _data, stats = ffseed.build_tf("W", ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 1
    # CONTROL: selecting by the bar's own date (D's rule) drops the week whose Friday is after the as-of day
    monkeypatch.setattr(ffseed, "period_start_ymd", ffseed.session_ymd_of)
    _data, stats = ffseed.build_tf("W", ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 0 and stats["stale"] == 1


def test_a_daily_pack_is_built_as_before(store):
    daily, _, _ = _seed("W")
    data, stats = ffseed.build_tf("D", ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 1 and "underived" not in stats
    assert [b["t"] for b in fmt.read_served(data, "AAA")] == [b["t"] for b in daily]
    assert "tail" not in ffseed.manifest_entry("D", BUILD, data, stats)


# ── which builds hold them ──────────────────────────────────────────────────────────────────────────────────────

def test_only_the_nightly_path_adds_w_and_m(store, monkeypatch):
    assert ffseed.SEED_TFS == ("1", "5", "15", "30", "60", "D") and ffseed.GATED_TFS == ("5", "15", "30", "60")
    monkeypatch.setenv("FFSEED_WM", "full")
    assert ffseed.publish_tfs() == ffseed.SEED_TFS + ("W", "M")
    monkeypatch.setenv("FFSEED_WM", "0")
    assert ffseed.publish_tfs() == ffseed.SEED_TFS
    monkeypatch.setenv("FFSEED_WM", "full")
    from api.services import data_sync
    seen = {}

    def fake_build(**kw):
        seen.update(kw)
        return {"manifest": {"build": BUILD, "tfs": {}, "asof": WED.isoformat()}, "packs": {}}
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: None)
    monkeypatch.setattr(ffseed, "_publish_manifest", lambda m, keep=(): m)
    monkeypatch.setattr(ffseed, "_prune_cache", lambda b: None)
    monkeypatch.setattr(ffseed, "build", fake_build)
    ffseed.build_and_publish(asof=WED)
    assert tuple(seen["tfs"]) == ffseed.SEED_TFS + ("W", "M")
    monkeypatch.setenv("FFSEED_WM", "0")
    seen.clear()
    ffseed.build_and_publish(asof=WED)
    assert tuple(seen["tfs"]) == ffseed.SEED_TFS


def test_a_build_names_w_and_m_beside_d_and_an_unfit_one_is_refused_alone(store):
    _seed("W")
    _seed("M")
    none = lambda a, s: None    # noqa: E731
    m = ffseed.build(tfs=("D", "W", "M"), symbols=["AAA"], asof=WED, comp="raw", min_symbols=0, splits=none)["manifest"]
    assert set(m["tfs"]) == {"D", "W", "M"} and "refused_wm" not in m and "refused" not in m
    assert m["tfs"]["W"]["tail"] == m["tfs"]["M"]["tail"] == "daily"
    # BBB: a daily, and a W table ahead of it. D is published, W is refused alone, nothing raises, no gated retry
    daily = [{"t": d.isoformat(), "o": 50 + i, "h": 51 + i, "l": 49 + i, "c": 50.5 + i, "v": 10 + i}
             for i, d in enumerate(_sessions_through(WED))]
    bars_sqlite.put_bars("BBB", "D", daily, date_tf=True)
    ahead = _resample("W", daily + [{"t": "2026-11-19", "o": 500, "h": 900, "l": 40, "c": 600, "v": 99999}])
    bars_sqlite.put_bars("BBB", "W", ahead, date_tf=True)
    m = ffseed.build(tfs=("D", "W"), symbols=["BBB"], asof=WED, comp="raw", min_symbols=0, splits=none)["manifest"]
    assert set(m["tfs"]) == {"D"} and "refused" not in m
    assert m["refused_wm"]["W"]["underived"] == 1 and m["refused_wm"]["W"]["symbols"] == 0


# ── the format and the delta ────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("tf,times", [("W", ["2026-11-06", "2026-11-13", "2026-11-20"]),
                                      ("M", ["2026-09-01", "2026-10-01", "2026-11-01"])])
def test_the_format_holds_weekly_and_monthly_dates(tf, times):
    assert fmt.T_UNIT[tf] == 86400 and tf in fmt.DATE_TFS and tf in fmt.TFS
    bars = [{"t": t, "o": 10.25 + i, "h": 11.5 + i, "l": 9.75 + i, "c": 10.5 + i, "v": 1000 + i} for i, t in enumerate(times)]
    assert fmt.ints_to_served(fmt.served_to_ints(bars, tf), tf) == bars
    pb = fmt.PackBuilder(tf, asof="2026-11-18", build=BUILD, depth=60000, comp="gzip", whole=True)
    pb.add_served("AAA", bars)
    assert fmt.read_served(pb.finish(), "AAA") == bars
    with pytest.raises(fmt.SeedError):
        fmt.served_to_ints([{**bars[0], "t": 1763424000}], tf)        # an epoch time is not a W / M bar's time


def test_the_daily_delta_carries_a_weekly_pack(store):
    def pack(bars, build):
        pb = fmt.PackBuilder("W", asof="2026-11-18", build=build, depth=60000, comp="gzip", whole=True)
        pb.add_served("AAA", bars)
        return pb.finish()
    base = [{"t": t, "o": 10.0, "h": 12.0, "l": 9.0, "c": 11.0, "v": 500} for t in ("2026-11-06", "2026-11-13")]
    new = [base[0], {**base[1], "c": 11.5, "h": 12.5, "v": 900},
           {"t": "2026-11-20", "o": 11.5, "h": 13.0, "l": 11.0, "c": 12.0, "v": 100}]
    a, b = pack(base, "20261114T0130Z"), pack(new, BUILD)
    delta, st = ffseed_delta.build_delta(a, b)
    ffseed_delta.verify_delta(a, delta, b)
    assert st["merge"] + st["replace"] == 1 and len(delta) < len(b) + 4096


# ── the edge serves them ────────────────────────────────────────────────────────────────────────────────────────

def _strip_js_comments(src):
    return re.sub(r"//[^\n]*", "", re.sub(r"/\*.*?\*/", "", src, flags=re.S))


def test_the_edge_route_admits_w_and_m_packs():
    src = _strip_js_comments((REPO / "edge" / "bars-edge-router" / "seed.js").read_text(encoding="utf-8"))
    m = re.search(r"const TFS = new Set\(\[([^\]]*)\]\)", src)
    assert m, "edge seed.js no longer declares its timeframe set this way"
    tfs = set(re.findall(r'"([^"]+)"', m.group(1)))
    assert tfs == set(fmt.TFS), "the edge refuses (404) a pack the builder publishes, or admits one it never builds"
    # CONTROL: the comment stripper removes a commented-out set, so a set that only a comment names would not pass
    assert not re.search(r"const TFS", _strip_js_comments('// const TFS = new Set(["W"])\n/* const TFS = new Set(["M"]) */'))


# ── after the review of #3716 ───────────────────────────────────────────────────────────────────────────────────

def _publishing(monkeypatch, put):
    """`build_and_publish` over fakes: R2 is `put(key, data, content_type) -> bool`; nothing published before."""
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", put)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: None)
    monkeypatch.setattr(ffseed, "_publish_manifest", lambda m, keep=(): m)
    monkeypatch.setattr(ffseed, "_prune_cache", lambda b: None)
    monkeypatch.setattr(ffseed, "_cache_pack", lambda *a: None)


def test_an_upload_that_fails_for_w_does_not_stop_the_build(store, monkeypatch):
    _seed("W")
    _seed("M")
    put_keys = []

    def put(key, data, ct):
        put_keys.append(key)
        return not key.endswith("/W.ffs")
    _publishing(monkeypatch, put)
    m = ffseed.build_and_publish(asof=WED, tfs=("D", "W", "M"), symbols=["AAA"], comp="raw", min_symbols=0,
                                 splits=lambda a, s: None)
    assert set(m["tfs"]) == {"D", "M"}, "a failed W upload took another timeframe with it, or W was named anyway"
    assert m["refused_wm"]["W"]["reason"].startswith("error: SeedBuildError") and "refused" not in m
    assert any(k.endswith("/W.ffs") for k in put_keys), "the control cannot see the W upload: the rail proves nothing"


@pytest.mark.parametrize("exc", [MemoryError("big"), RuntimeError("read")])
def test_an_exception_while_building_w_is_recorded_and_d_is_published(store, monkeypatch, exc):
    _seed("W")
    # build_tf catches a per-symbol read error itself; an error it does not catch is the encoder's or memory's
    monkeypatch.setattr(ffseed, "build_tf", (lambda orig: lambda tf, *a, **k: (_ for _ in ()).throw(exc) if tf == "W"
                                             else orig(tf, *a, **k))(ffseed.build_tf))
    m = ffseed.build(tfs=("D", "W"), symbols=["AAA"], asof=WED, comp="raw", min_symbols=0, splits=lambda a, s: None)["manifest"]
    assert set(m["tfs"]) == {"D"} and m["refused_wm"]["W"]["reason"].startswith(f"error: {type(exc).__name__}")


def test_CONTROL_the_same_exception_in_d_still_stops_the_build(store, monkeypatch):
    _seed("W")
    orig = ffseed.build_tf
    monkeypatch.setattr(ffseed, "build_tf", lambda tf, *a, **k: (_ for _ in ()).throw(RuntimeError("read")) if tf == "D"
                        else orig(tf, *a, **k))
    with pytest.raises(RuntimeError):
        ffseed.build(tfs=("D", "W"), symbols=["AAA"], asof=WED, comp="raw", min_symbols=0, splits=lambda a, s: None)


def _weeks(n, last="2026-11-20", close=10.0):
    d = date.fromisoformat(last)
    return [{"t": (d - timedelta(days=7 * (n - 1 - i))).isoformat(), "o": close, "h": close + 1, "l": close - 1,
             "c": close, "v": 100 + i} for i in range(n)]


def test_a_refused_seam_is_not_derived_CONTROL_a_matching_seam_is():
    tail = _weeks(600)
    deep_ok = _weeks(700)
    deep_bad = [dict(b, c=b["c"] * 1.5) if b["t"] == tail[0]["t"] else b for b in deep_ok]
    wm_read = lambda sym, tf, count, asof, recent=None, why=None: (tail, 600, True)    # noqa: E731
    why = {}
    got = ffseed.wm_full_window("AAA", "W", 60000, WED_YMD, read=lambda s, tf, n: (deep_bad, 700), wm_read=wm_read, why=why)
    assert got == ([], False, False) and why == {"seam": 1}
    sel, whole, derived = ffseed.wm_full_window("AAA", "W", 60000, WED_YMD, read=lambda s, tf, n: (deep_ok, 700), wm_read=wm_read)
    assert derived and whole and len(sel) == 700


@pytest.mark.parametrize("tf", ["W", "M"])
def test_cold_metadata_is_derived_only_when_the_split_list_clears_the_symbol(store, tf):
    from api.services import bars_sanitize
    _seed(tf)
    read = lambda recent: (lambda why: (ffseed.wm_store_read("AAA", tf, 600, WED_YMD, recent, why)[2], why))({})   # noqa: E731
    assert read(frozenset()) == (True, {})                                  # the list answered, nobody named
    assert read(frozenset({"ZZZ"})) == (True, {})
    assert read(frozenset({"AAA"})) == (False, {"basis-unknown": 1})        # a split in the span, metadata cold
    assert read(None) == (False, {"basis-unknown": 1})                      # the list did not answer: fail closed
    # warm metadata: the overlay's own declared-split check decides, as on the web pod; no list needed
    bars_sanitize._META_CACHE.set(bars_sanitize._META_KEY.format("AAA"), {"ipo": None, "splits": [], "spinoffs": []}, ttl=60)
    try:
        assert read(None) == (True, {}) and read(frozenset({"AAA"})) == (True, {})
    finally:
        bars_sanitize._META_CACHE.invalidate(bars_sanitize._META_KEY.format("AAA"))


def test_the_split_list_is_one_read_of_the_span_and_a_failure_is_no_list(store, monkeypatch):
    asked = []

    def rows(lo, hi):
        asked.append((lo, hi))
        return [{"ticker": "aaa", "execution_date": "2026-11-02"}, {"ticker": None}]
    assert ffseed.wm_recent_splits(WED, rows) == frozenset({"AAA"})
    assert asked == [("2026-07-11", "2026-11-25")]
    assert ffseed.wm_recent_splits(WED, lambda a, b: (_ for _ in ()).throw(RuntimeError("down"))) is None
    # through the build: no list => the cold symbol is left out and the manifest says why
    _seed("W")
    monkeypatch.setattr(ffseed, "_massive_split_range", lambda a, b: (_ for _ in ()).throw(RuntimeError("down")))
    _data, stats = ffseed.build_tf("W", ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 0 and stats["underived"] == 1
    assert stats["underived_why"] == {"basis-unknown": 1} and stats["split_list"] is False


@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_manifest_says_why_symbols_were_left_out(store, tf):
    _seed(tf, last=TUE)                                                      # a late build: the daily is a session behind
    m = ffseed.build(tfs=("D", tf), symbols=["AAA"], asof=TUE, comp="raw", min_symbols=0, splits=lambda a, s: None)["manifest"]
    assert m["tfs"][tf]["underived_why"] == {} and m["tfs"][tf]["split_list"] is True
    _data, stats = ffseed.build_tf(tf, ["AAA"], WED, BUILD, comp="raw")
    assert stats["underived_why"] == {"daily-behind": 1}


def test_the_build_starts_no_listing_proof_CONTROL_a_request_does(store):
    """A daily that begins INSIDE the period: the overlay asks whether the series was listed there (a provider proof on
    a background job). Inside the build's sweep it reads the cached answer only."""
    daily = [{"t": d.isoformat(), "o": 100, "h": 101, "l": 99, "c": 100.5, "v": 1000} for d in (TUE, WED)]
    bars_sqlite.put_bars("AAA", "D", daily, date_tf=True)
    stored = [{"t": "2026-11-13", "o": 90, "h": 95, "l": 89, "c": 94, "v": 500},
              {"t": "2026-11-20", "o": 100, "h": 101, "l": 99, "c": 99, "v": 900}]
    bars_sqlite.put_bars("AAA", "W", stored, date_tf=True)
    ffseed.wm_store_read("AAA", "W", 600, WED_YMD, NO_SPLITS)
    assert not [j for j in store if str(j).startswith("wmlisting::")], "the seed build started a listing proof"
    # CONTROL: the request path, on the same store, starts that proof
    bars_fetch._wm_overlay("AAA", "W", bars_sqlite.get_bars("AAA", "W", 600), 600, WED_YMD, daily_current=True, write=False)
    assert [j for j in store if str(j).startswith("wmlisting::")], "the control cannot see a proof: the rail proves nothing"


# ── after the second review of #3716 ────────────────────────────────────────────────────────────────────────────

def test_both_split_reads_of_the_build_carry_a_real_timeout(monkeypatch):
    from api.services import massive_adapter, reference_corp_actions as rca
    seen = []

    class _R:
        value = []

    def get_pages(path, **kw):
        seen.append(kw.get("timeout", "ABSENT"))
        return _R()
    monkeypatch.setattr(massive_adapter, "get_pages", get_pages)
    assert ffseed.SPLIT_READ_TIMEOUT_S == 20.0
    rca.fetch_confirmed_splits_strict("2026-11-01", "2026-11-02", timeout=ffseed.SPLIT_READ_TIMEOUT_S)
    # CONTROL: a caller that passes none keeps the adapter's own default (the argument is not sent at all)
    rca.fetch_confirmed_splits_strict("2026-11-01", "2026-11-02")
    assert seen == [20.0, "ABSENT"]


def test_the_builds_own_readers_pass_that_timeout(monkeypatch):
    """(No `store` fixture here: it stubs the range reader, and the REAL readers are what is under test.)"""
    from api.services import reference_corp_actions as rca
    seen = []
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict",
                        lambda a, b, timeout=None: seen.append((a, b, timeout)) or [])
    ffseed._massive_split_range("2026-07-11", "2026-11-25")
    ffseed._massive_split_rows("2026-11-19")
    assert seen == [("2026-07-11", "2026-11-25", 20.0), ("2026-11-19", "2026-11-19", 20.0)]


def test_the_split_list_is_read_once_before_any_pack_and_shared_by_w_and_m(store, monkeypatch):
    _seed("W")
    _seed("M")
    seq = []
    monkeypatch.setattr(ffseed, "_massive_split_range", lambda a, b: seq.append("list") or [])
    ffseed.build(tfs=("D", "W", "M"), symbols=["AAA"], asof=WED, comp="raw", min_symbols=0, splits=lambda a, s: None,
                 on_pack=lambda tf, data, entry: seq.append(tf))
    assert seq == ["list", "D", "W", "M"]


def test_a_split_list_that_times_out_refuses_w_and_m_and_d_is_published(store, monkeypatch):
    _seed("W")
    _seed("M")
    import httpx

    def hang(a, b):
        raise httpx.ReadTimeout("stalled")
    monkeypatch.setattr(ffseed, "_massive_split_range", hang)
    m = ffseed.build(tfs=("D", "W", "M"), symbols=["AAA"], asof=WED, comp="raw", min_symbols=0,
                     splits=lambda a, s: None)["manifest"]
    assert set(m["tfs"]) == {"D"}
    assert set(m["refused_wm"]) == {"W", "M"}
    assert m["refused_wm"]["W"]["underived_why"] == {"basis-unknown": 1}


def test_the_failed_fetch_sentinel_is_cold_CONTROL_a_real_answer_is_warm(store):
    from api.services import bars_sanitize
    _seed("W")
    key = bars_sanitize._META_KEY.format("AAA")
    read = lambda recent: (lambda why: (ffseed.wm_store_read("AAA", "W", 600, WED_YMD, recent, why)[2], why))({})   # noqa: E731
    assert ffseed.meta_is_cold(None) and ffseed.meta_is_cold({"ipo": None, "splits": []})
    assert not ffseed.meta_is_cold({"ipo": None, "splits": [], "spinoffs": []})
    try:
        bars_sanitize._META_CACHE.set(key, {"ipo": None, "splits": []}, ttl=60)          # what a FAILED fetch caches
        assert read(None) == (False, {"basis-unknown": 1})
        assert read(frozenset({"AAA"})) == (False, {"basis-unknown": 1})
        bars_sanitize._META_CACHE.set(key, {"ipo": None, "splits": [], "spinoffs": []}, ttl=60)   # a provider's answer
        assert read(None) == (True, {})
    finally:
        bars_sanitize._META_CACHE.invalidate(key)


@pytest.mark.parametrize("tf", ["W", "M"])
def test_a_cold_symbol_whose_stored_tail_is_older_than_the_span_is_left_out(store, tf, monkeypatch):
    from api.services import bars_fetch, bars_sanitize
    _seed(tf)
    real = bars_fetch.read_newest
    old = {"W": 20260619, "M": 20260601}[tf]                    # a period starting before 2026-07-11 (asof - 130 d)

    def stale(sym, t, n, *a, **k):
        rows = real(sym, t, n, *a, **k)
        return [r for r in rows if int(r[0]) <= old] if t == tf else rows
    monkeypatch.setattr(bars_fetch, "read_newest", stale)
    why = {}
    assert ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS, why)[2] is False and why == {"stale-tail": 1}
    # CONTROL: warm metadata, the same stale tail: the overlay's own declared-split check decides
    key = bars_sanitize._META_KEY.format("AAA")
    bars_sanitize._META_CACHE.set(key, {"ipo": None, "splits": [], "spinoffs": []}, ttl=60)
    try:
        why2 = {}
        ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS, why2)
        assert "stale-tail" not in why2
    finally:
        bars_sanitize._META_CACHE.invalidate(key)


# -- follow-ups to the reviews of #3716 --------------------------------------------------------------------------

def test_the_whole_split_read_has_a_wall_clock_cap_CONTROL_a_fast_read_answers(monkeypatch):
    """Per-page limits alone allowed 20 pages x 20 s on the one seed-builder thread. The whole read is capped.
    The cap the read WAITS is SPLIT_READ_TOTAL_S: pinning the constant alone stayed green with `limit =
    SPLIT_READ_TIMEOUT_S` (review of #3745), so the stub outlasts both limits and the reads must end near the patched one."""
    import threading
    import time
    from api.services import reference_corp_actions as rca
    assert ffseed.SPLIT_READ_TOTAL_S == 60.0
    release = threading.Event()

    def slow(a, b, timeout=None):
        release.wait(30)                       # a vendor that answers every page just inside its own limit
                                               # (30 s: longer than the patched cap AND the 20 s per-page limit)
        return [{"ticker": "LATE"}]
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict", slow)
    monkeypatch.setattr(ffseed, "SPLIT_READ_TOTAL_S", 0.2)
    assert ffseed.SPLIT_READ_TIMEOUT_S >= 10, "the per-page limit must stay far from the patched cap to tell them apart"
    try:
        t0 = time.monotonic()
        with pytest.raises(ffseed.SplitReadTimeout):
            ffseed._massive_split_range("2026-07-11", "2026-11-25")
        with pytest.raises(ffseed.SplitReadTimeout):
            ffseed._massive_split_rows("2026-11-19")
        # what the build sees: no list (cold symbols left out), never an empty one
        assert ffseed.wm_recent_splits(WED) is None
        took = time.monotonic() - t0
        assert took < 2.0, f"three capped reads took {took:.1f} s: the read waited a limit other than SPLIT_READ_TOTAL_S"
    finally:
        release.set()
    # CONTROL: the same cap, a reader that answers: the rows come back, and its own error comes back as itself
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict", lambda a, b, timeout=None: [{"ticker": "AAA"}])
    assert ffseed._massive_split_range("2026-07-11", "2026-11-25") == [{"ticker": "AAA"}]
    assert ffseed.wm_recent_splits(WED) == frozenset({"AAA"})

    def down(a, b, timeout=None):
        raise rca.CorpActionsUnavailable("down")
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict", down)
    with pytest.raises(rca.CorpActionsUnavailable):
        ffseed._massive_split_rows("2026-11-19")


def test_the_ledger_note_names_every_reason_a_symbol_is_left_out():
    """The reasons are read off the code (`_why(..., "<reason>")` in ffseed.py), so a new one must reach the note."""
    import json
    import pathlib
    import re
    root = pathlib.Path(__file__).resolve().parents[1]
    src = (root / "api" / "services" / "ffseed.py").read_text(encoding="utf-8")
    reasons = set(re.findall(r'_why\(why, "([a-z-]+)"\)', src))
    assert reasons == {"daily-behind", "basis-unknown", "stale-tail", "overlay", "seam"}, reasons
    ledger = json.loads((root / "docs" / "feature_flags.json").read_text(encoding="utf-8"))
    # a `knobs` row: the `flags` rail admits only gate names (ENABLED / DISABLE / _ON), and called this entry rot
    assert "FFSEED_WM" not in ledger["flags"]
    note = ledger["knobs"]["FFSEED_WM"]["note"]
    missing = sorted(r for r in reasons if r not in note)
    assert not missing, f"FFSEED_WM's ledger note does not name: {missing}"


# ── 2026-12-06: `overlay` says which of the overlay's rules refused ─────────────────────────────────────────────────
# One build left 2,044 symbols out of the M pack under `overlay` alone (W: 9), and that one word covers every rule the
# overlay has. Each rule now counts beside it as `overlay-<reason>` (ffseed.OVERLAY_REASONS). COUNTERS ONLY: what is
# packed and what is left out is unchanged, which the rails below also pin.

def _daily_through(last=WED):
    return [{"t": d.isoformat(), "o": 100 + i, "h": 101 + i, "l": 99 + i, "c": 100.5 + i, "v": 1000 + i}
            for i, d in enumerate(_sessions_through(last))]


def _put(tf, daily, stored, sym="AAA"):
    bars_sqlite.put_bars(sym, "D", daily, date_tf=True)
    bars_sqlite.put_bars(sym, tf, stored, date_tf=True)


def _refusal(tf):
    why = {}
    bars, _raw, derived = ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS, why)
    assert derived is False and bars, "a refused symbol was derived"
    assert ffseed.wm_full_window("AAA", tf, 60000, WED_YMD, recent=NO_SPLITS) == ([], False, False)
    return why


def _ahead_volume(tf):
    daily = _daily_through()
    stored = [dict(p) for p in _resample(tf, daily)]
    stored[-1]["v"] = int(stored[-1]["v"]) + 5                # inside the same range, five more shares than the daily
    stored[-1]["c"] = float(stored[-1]["c"]) - 0.25           # ...and another close: not the same sessions
    _put(tf, daily, stored)


def _only_more_volume(tf):
    """The month (or week) the worker re-bought after the day: the same four prices, the after-hours volume on top; and
    the completed period behind it stored stale, as a first-arriving partial row sticks."""
    daily = _daily_through()
    derived = _resample(tf, daily)
    stored = [dict(p) for p in derived]
    stored[-1]["v"] = int(stored[-1]["v"]) + 5
    stored[-2]["v"] = int(stored[-2]["v"]) - 1
    _put(tf, daily, stored)
    return daily, derived, stored


@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_same_prices_with_only_more_volume_are_packed_with_that_volume(store, tf):
    """(2026-12-10) 2,385 monthly symbols, and so the whole M pack, were refused for this."""
    _daily, derived, stored = _only_more_volume(tf)
    why = {}
    bars, _raw, ok = ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS, why)
    assert ok is True and why == {}
    assert _rows(bars)[-1] == _rows([{**derived[-1], "v": stored[-1]["v"]}])[-1], "the stored row's own volume"
    assert _rows(bars)[-2] == _rows(derived)[-2], "the completed period behind it is the daily's, as for any symbol"
    data, stats = ffseed.build_tf(tf, ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 1 and stats["underived"] == 0


@pytest.mark.parametrize("tf", ["W", "M"])
@pytest.mark.parametrize("k", ["o", "h", "l", "c"])
def test_CONTROL_any_other_price_is_still_left_out(store, tf, k):
    daily = _daily_through()
    stored = [dict(p) for p in _resample(tf, daily)]
    stored[-1]["v"] = int(stored[-1]["v"]) + 5
    stored[-1][k] = float(stored[-1][k]) + (-0.25 if k in ("h", "c") else 0.25)     # inside the daily's range
    _put(tf, daily, stored)
    assert _refusal(tf) == {"overlay": 1, "overlay-ahead-volume": 1}


@pytest.mark.parametrize("tf", ["W", "M"])
def test_CONTROL_a_read_still_refuses_it(store, tf):
    """Only the builder asks for it: what `/api/bars` answers is unchanged."""
    _only_more_volume(tf)
    rows = bars_fetch.read_newest("AAA", tf, 600)
    said = []
    assert bars_fetch._wm_overlay("AAA", tf, rows, 600, WED_YMD, daily_current=True, write=False, note=said.append) is None
    assert said == ["ahead-volume"]


def _ahead_range(tf):
    daily = _daily_through()
    stored = [dict(p) for p in _resample(tf, daily)]
    stored[-1]["h"] = float(stored[-1]["h"]) + 1.0            # the same volume, a high the daily never reached
    _put(tf, daily, stored)


def _ahead_low_and_volume(tf):
    daily = _daily_through()
    stored = [dict(p) for p in _resample(tf, daily)]
    stored[-1]["l"] = float(stored[-1]["l"]) - 1.0
    stored[-1]["v"] = int(stored[-1]["v"]) + 5                # more volume AND a lower low: the range is what is named
    _put(tf, daily, stored)


def _daily_hole(tf):
    daily = _daily_through()
    stored = [dict(p) for p in _resample(tf, daily)]
    stored[-1]["v"] = int(stored[-1]["v"]) - 1
    _put(tf, [b for b in daily if b["t"] != TUE.isoformat()], stored)      # the daily lacks a session of the period


def _daily_empty(tf):
    daily = _daily_through()
    later = {"W": "2026-11-27", "M": "2026-12-01"}[tf]        # a stored row of the period AFTER the daily's last
    _put(tf, daily, [dict(p) for p in _resample(tf, daily)] + [{"t": later, "o": 230, "h": 231, "l": 229, "c": 230, "v": 9}])


def _basis(tf):
    daily = _daily_through()
    stored = [dict(p) for p in _resample(tf, daily)][:-1]     # the stored tail is the period BEFORE the one in progress
    for k in ("o", "h", "l", "c"):
        stored[-1][k] = float(stored[-1][k]) / 3.0            # and it sits a 3:1 step under the daily
    _put(tf, daily, stored)


@pytest.mark.parametrize("tf", ["W", "M"])
@pytest.mark.parametrize("seed, reason", [
    (_ahead_volume, "ahead-volume"), (_ahead_range, "ahead-range"), (_ahead_low_and_volume, "ahead-range"),
    (_daily_hole, "daily-hole"), (_daily_empty, "daily-empty"), (_basis, "basis")])
def test_a_refused_overlay_is_counted_under_the_rule_that_refused_it(store, tf, seed, reason):
    seed(tf)
    assert _refusal(tf) == {"overlay": 1, "overlay-" + reason: 1}
    # through the build: still left out, still ONE underived symbol, and the manifest carries both counts
    data, stats = ffseed.build_tf(tf, ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 0 and stats["underived"] == 1
    assert stats["underived_why"] == {"overlay": 1, "overlay-" + reason: 1}
    entry = ffseed.manifest_entry(tf, BUILD, data, stats)
    assert entry["skipped"]["underived"] == 1 and entry["underived_why"] == {"overlay": 1, "overlay-" + reason: 1}


@pytest.mark.parametrize("tf", ["W", "M"])
def test_a_symbol_the_overlay_derives_is_counted_under_no_reason(store, tf):
    """No change for a symbol that was fine: packed as before, and nothing is counted."""
    _, periods, _ = _seed(tf)
    why = {}
    bars, _raw, derived = ffseed.wm_store_read("AAA", tf, 600, WED_YMD, NO_SPLITS, why)
    assert derived is True and why == {} and _rows(bars) == _rows(periods)
    _data, stats = ffseed.build_tf(tf, ["AAA"], WED, BUILD, comp="raw")
    assert stats["symbols"] == 1 and stats["underived"] == 0 and stats["underived_why"] == {}


@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_reason_is_told_and_changes_no_answer(store, tf):
    """`note` is a counter: with it and without it the overlay answers the same, refused or derived."""
    _seed(tf)
    rows = bars_sqlite.get_bars("AAA", tf, 600)
    ask = lambda **k: bars_fetch._wm_overlay("AAA", tf, rows, 600, WED_YMD, daily_current=True, write=False, **k)   # noqa: E731
    said = []
    assert ask(note=said.append) == ask() and ask() is not None and said == []
    # a note that raises is swallowed: the refusal stands, and nothing escapes into the read
    down = lambda r: (_ for _ in ()).throw(RuntimeError("counter down"))   # noqa: E731
    assert bars_fetch._wm_overlay("AAA", tf, rows, 600, WED_YMD, write=False, note=down) is None
    # the two rules the build's own read cannot reach on a real store, asked directly:
    said = []
    assert bars_fetch._wm_overlay("AAA", tf, rows, 600, WED_YMD, write=False, note=said.append) is None
    assert said == ["no-source"]                               # the request path's way on a process with no live daily
    said = []
    assert bars_fetch._wm_overlay("AAA", tf, rows, 600, 20261231, daily_current=True, write=False, note=said.append) is None
    assert said == ["tail-period"]                             # a daily tail claimed for a period the rows do not reach


@pytest.mark.parametrize("tf", ["W", "M"])
def test_an_overlay_that_raises_or_derives_no_period_is_counted_as_that(store, tf, monkeypatch):
    _seed(tf)
    with monkeypatch.context() as mp:
        mp.setattr(bars_fetch, "_resample_weekly_iso" if tf == "W" else "_resample_monthly_iso", lambda *a, **k: [])
        assert _refusal(tf) == {"overlay": 1, "overlay-no-period": 1}
    with monkeypatch.context() as mp:
        mp.setattr(bars_fetch, "_wm_key_of", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
        assert _refusal(tf) == {"overlay": 1, "overlay-error": 1}


@pytest.mark.parametrize("tf", ["W", "M"])
def test_a_refusal_with_no_known_reason_is_counted_unknown_never_dropped(store, tf, monkeypatch):
    _seed(tf)
    monkeypatch.setattr(bars_fetch, "_wm_overlay", lambda *a, **k: None)                        # tells nothing
    assert _refusal(tf) == {"overlay": 1, "overlay-unknown": 1}
    monkeypatch.setattr(bars_fetch, "_wm_overlay", lambda *a, note=None, **k: note("a-new-rule"))   # a word not listed
    assert _refusal(tf) == {"overlay": 1, "overlay-unknown": 1}


def test_a_refused_pack_carries_the_overlay_reasons_too(store):
    _ahead_volume("M")
    m = ffseed.build(tfs=("D", "M"), symbols=["AAA"], asof=WED, comp="raw", min_symbols=0,
                     splits=lambda a, s: None)["manifest"]
    assert set(m["tfs"]) == {"D"} and m["refused_wm"]["M"]["underived"] == 1
    assert m["refused_wm"]["M"]["underived_why"] == {"overlay": 1, "overlay-ahead-volume": 1}


def test_every_overlay_reason_is_one_the_overlay_tells_and_the_ledger_names():
    import json
    src = (REPO / "api" / "services" / "bars_fetch.py").read_text(encoding="utf-8")
    seg = src[src.index("def _wm_derived_periods("):src.index("#: how far behind the tail the overlay re-derives")]
    told = set(re.findall(r'_wm_note\(note, "([a-z-]+)"', seg)) | set(re.findall(r'else "([a-z-]+)"\)', seg))
    assert told == set(ffseed.OVERLAY_REASONS) - {"unknown"}, told
    assert seg.count("return None") == len(re.findall(r"_wm_note\(note,", seg)) + 1, (
        "a `return None` of the overlay tells no reason (the one allowed: the derive's own refusal, already told)")
    note = json.loads((REPO / "docs" / "feature_flags.json").read_text(encoding="utf-8"))["knobs"]["FFSEED_WM"]["note"]
    missing = sorted(r for r in ffseed.OVERLAY_REASONS if "overlay-" + r not in note)
    assert not missing, f"FFSEED_WM's ledger note does not name: {missing}"
