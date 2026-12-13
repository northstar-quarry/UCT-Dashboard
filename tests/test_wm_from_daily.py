"""W / M built from the store's own daily (2026-12-10, api/services/wm_from_daily.py). DARK: BARS_WM_FROM_D.

  W1 off by default: a run refuses, no loop starts, the seed manifest names nothing; the dry run writes nothing either way
  W2 on: every completed week / month becomes the server's own resample of its daily, each old row in the undo log; the
     period in progress is not touched; an undo restores and is never rewritten
  W3 a suspect daily writes nothing: splits unknown, a declared split missing (SMU's 1-for-6), an undeclared split-sized
     step, another price basis, a large disagreement; proving a ticker by hand lifts the last three, never the first two
  W4 rows older than the daily stay, and that ticker is not the device's
  W5 a period the daily lacks a session of stays as it is
  W6 a night writes at most its cap and the next goes on from there
  W7 the dry run's counts: volume only / under 0.1% / 0.1% to 1% / over 1%, and the biggest changes
  W8 the device's list: only a ticker checked in agreement, and not once its history has moved
  W10 `dry`: the nightly slot counts and logs on one prefix, writes nothing, stops on time and goes on the next night
  W11 the ledger: a correction published or RETIRED after the check un-checks the ticker, and the rows this job wrote follow
      their daily back; a daily whose ledger is not loaded here writes nothing; what is judged is what is SERVED
  W12 a wide daily on more volume past 5% is never taken for a partial stored bar unless the vendor's second read agrees
  W13 the devices' list: only a ticker bars-api published, recently, on the same daily; told between builds
  W14 one bulk undo: every rewrite of the job taken back (two on one row too), nothing else touched, free to run again
  W15 the plan is linear in the daily's rows
  W9 the device's own resample equals the server's, on a fixture both read (wm_from_daily_fixture.json)
All data synthetic.
"""
import json
from datetime import date, timedelta
from pathlib import Path

import pytest

from api.services import bars_fetch as bf, bars_sqlite as bs, ffseed, wm_from_daily as wfd
from tests.test_ffseed_wm import store  # noqa: F401 -- fixture

LAST = date(2026, 11, 18)          # a Wednesday: its week and its month are in progress
REPO = Path(__file__).resolve().parents[1]
FIXTURE = REPO / "app" / "src" / "data" / "deviceStore" / "__fixtures__" / "wm_from_daily.json"


def _sessions(n, last=LAST):
    out, d = [], last
    while len(out) < n:
        if bf._is_trading_day_ymd(d):
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


def _daily(n=130, last=LAST):
    return [{"t": d.isoformat(), "o": 100 + i / 4, "h": 101 + i / 4, "l": 99 + i / 4, "c": 100.5 + i / 4, "v": 1000 + i}
            for i, d in enumerate(_sessions(n, last))]


def _rs(tf, daily):
    return (bf._resample_weekly_iso if tf == "W" else bf._resample_monthly_iso)(daily)


def _key(p):
    return int(p["t"].replace("-", ""))


def _put(sym, tf, rows):
    bs.put_bars(sym, tf, rows, date_tf=True)


def _rows(sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in bs.get_bars(sym, tf, 60000)}


def _seed(sym="AAA", daily=None, spoil=None):
    """A daily and its own W / M, the completed ones changed by `spoil(tf, row)`."""
    daily = daily or _daily()
    _put(sym, "D", daily)
    for tf in wfd.TFS:
        rows = [dict(p) for p in _rs(tf, daily)]
        for p in rows[:-1]:
            if spoil:
                spoil(tf, p)
        _put(sym, tf, rows)
    return daily


def _want(tf, daily):
    """The resample as the STORE holds it: every price at its grain (`bars_fetch._px`, the write door's own rounding since
    #5214), so a float sum such as 126.44000000000001 is compared as the 126.44 the store keeps."""
    return {_key(p): (bf._px(p["o"]), bf._px(p["h"]), bf._px(p["l"]), bf._px(p["c"]), int(p["v"])) for p in _rs(tf, daily)}


def _stale(tf, p):
    """A completed bar frozen as its first days: the same open, a narrower range, less volume."""
    p["h"], p["l"] = (p["o"] + p["h"]) / 2, (p["o"] + p["l"]) / 2
    p["c"], p["v"] = (p["o"] + p["c"]) / 2, int(p["v"]) // 2


@pytest.fixture
def on(store, monkeypatch, tmp_path):  # noqa: F811
    import api.services.bars_api_roles as roles
    monkeypatch.setattr(roles, "leader_only", lambda *a, **k: None)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BARS_WM_FROM_D", "1")
    monkeypatch.delenv("BARS_WM_FROM_D_CAP", raising=False)
    monkeypatch.delenv("BARS_WM_BACK_WRITE", raising=False)
    monkeypatch.setenv("BARS_CORRECTIONS_SERVE", "0")
    monkeypatch.setenv("BARS_REBUILD_SERVE", "0")
    monkeypatch.setattr(wfd, "_today", lambda: LAST)
    r2 = {}
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, t: r2.__setitem__(k, b) or True)
    monkeypatch.setattr(data_sync, "get_bytes", r2.get)
    monkeypatch.r2 = r2              # {key: bytes}: the bucket
    return monkeypatch


def _no_second(*a):
    raise AssertionError("the vendor was asked again")


def _run(**k):
    k.setdefault("splits", lambda: {})
    k.setdefault("second", _no_second)
    return wfd.run(pause=0, **k)


def test_W1_off_by_default(on):
    daily = _seed(spoil=_stale)
    before = {tf: _rows("AAA", tf) for tf in wfd.TFS}
    for v in (None, "0"):
        on.delenv("BARS_WM_FROM_D", raising=False) if v is None else on.setenv("BARS_WM_FROM_D", v)
        assert _run() == {"refused": "BARS_WM_FROM_D is off"}
        assert wfd.start_nightly_loop() is False
        wfd._record("AAA", wfd.OK)
        m = ffseed.build(tfs=("D",), symbols=["AAA"], asof=LAST, comp="raw", min_symbols=1, splits=lambda a, s: None,
                         workers=1)["manifest"]
        assert "wm_from_d" not in m
    got = wfd.count(["AAA"], splits=lambda: {})
    assert got["changed"] == 1, "NON-VACUITY: there is something to change"
    assert {tf: _rows("AAA", tf) for tf in wfd.TFS} == before
    assert daily


def test_W2_a_completed_period_becomes_its_days(on):
    daily = _seed(spoil=_stale)
    before = {tf: _rows("AAA", tf) for tf in wfd.TFS}
    res = _run()
    assert res["written"] == 1 and res["agree"] == 1 and res["done"] is True
    n = 0
    for tf in wfd.TFS:
        want, now = _want(tf, daily), _rows("AAA", tf)
        tail = max(want)
        assert now[tail] == before[tf][tail], "the period in progress is the read overlay's"
        for k in now:
            if k != tail:
                assert now[k] == want[k], (tf, k)
                n += now[k] != before[tf][k]
    logged = bs._conn().execute("SELECT COUNT(*) FROM wm_rewrite_undo WHERE reverted IS NULL").fetchone()[0]
    assert n == logged == res["rows"] > 20, "every rewritten row is in the undo log"
    assert _run()["written"] == 0, "nothing left to write"
    wfd.undo("AAA")
    for tf in wfd.TFS:
        assert _rows("AAA", tf) == before[tf]
    wfd._save_state({})
    again = _run()
    assert again["written"] == 0 and again["agree"] == 0, "an undone period is never rewritten, nor called equal"


def _suspects(on, reason, *, splits=lambda: {}):
    before = {tf: _rows("AAA", tf) for tf in ("D", "W", "M")}
    wfd._save_state({})
    res = _run(splits=splits)
    assert res["skipped"] == {reason: 1} and res["written"] == 0
    assert {tf: _rows("AAA", tf) for tf in ("D", "W", "M")} == before
    assert wfd.device_symbols() == {}


def test_W3_splits_unknown(on):
    _seed(spoil=_stale)
    _suspects(on, "splits-unknown", splits=lambda: None)


def _unapplied(at=100, k=6):
    """A 1-for-`k` reverse split at row `at` that the stored daily does not carry: the rows before it are `k` times too low."""
    daily = _daily()
    for b in daily[:at]:
        for f in ("o", "h", "l", "c"):
            b[f] = b[f] / k
    return daily, daily[at]["t"]


def test_W3_a_declared_split_missing_from_the_daily(on, tmp_path):
    daily, day = _unapplied()
    _seed(daily=daily, spoil=_stale)
    _suspects(on, "split-missing", splits=lambda: {"AAA": [(day, 1 / 6)]})
    (tmp_path / "wm_from_daily_proven.txt").write_text("AAA\n")
    _suspects(on, "split-missing", splits=lambda: {"AAA": [(day, 1 / 6)]})


def test_W3_an_undeclared_split_sized_step(on, tmp_path):
    daily, _day = _unapplied()
    _seed(daily=daily, spoil=_stale)
    _suspects(on, "step")


@pytest.mark.parametrize("reason, spoil", [
    ("basis", lambda tf, p: p.update({f: p[f] * 1.4 for f in ("o", "h", "l", "c")})),
    ("disagree", lambda tf, p: p.update(h=p["h"] * 1.2)),
])
def test_W3_a_doubted_daily_and_one_proven_by_hand(on, tmp_path, reason, spoil):
    daily = _seed(spoil=spoil)
    _suspects(on, reason)
    (tmp_path / "wm_from_daily_proven.txt").write_text("# checked\nAAA\n")
    wfd._save_state({})
    assert _run()["written"] == 1
    for tf in wfd.TFS:
        want = _want(tf, daily)
        assert all(v == want[k] for k, v in _rows("AAA", tf).items())


def test_W4_rows_older_than_the_daily_stay(on):
    whole = _daily(190)
    daily = whole[63:]
    _seed(daily=whole, spoil=_stale)
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='AAA' AND tf='D' AND ts<?", (_key(daily[0]),))
    bs._conn().commit()
    first = {tf: bf._wm_key_of(tf, _key(daily[0])) for tf in wfd.TFS}
    before = {tf: _rows("AAA", tf) for tf in wfd.TFS}
    assert _run()["written"] == 1
    for tf in wfd.TFS:
        now = _rows("AAA", tf)
        kept = {k: v for k, v in before[tf].items() if k <= first[tf]}       # (the daily's first period may lack days)
        assert len(kept) > 2 and {k: now[k] for k in kept} == kept
    assert wfd.device_symbols() == {}


def test_W5_a_period_the_daily_lacks_a_session_of_stays(on):
    daily = _daily()
    gone = daily[60]["t"]
    _seed(daily=[b for b in daily if b["t"] != gone], spoil=_stale)
    wk = bf._wm_key_of("W", int(gone.replace("-", "")))
    before = _rows("AAA", "W")[wk]
    assert _run()["written"] == 1, "the other weeks are written"
    assert _rows("AAA", "W")[wk] == before
    assert wfd.device_symbols() == {}, "and the ticker is not the device's"


def test_W6_the_cap_and_the_resume(on):
    for s in ("AAA", "BBB", "CCC"):
        _seed(s, spoil=_stale)
    for s in ("CCC",):
        from api.services import bars_sanitize
        bars_sanitize._META_CACHE.invalidate(bars_sanitize._META_KEY.format(s))
    seen = []
    real = bf._wm_write
    on.setattr(bf, "_wm_write", lambda t, *a: seen.append(t) or real(t, *a))
    for i, want in enumerate(("AAA", "BBB", "CCC")):
        seen.clear()
        res = _run(cap=1)
        assert set(seen) == {want}, i
        assert res["written"] == 1 and res["done"] is (want == "CCC")
    assert wfd._load_state() == {**wfd._load_state(), "cursor": "", "passes": 1}
    assert sorted(wfd.device_symbols()) == ["AAA", "BBB", "CCC"]


def test_W7_the_dry_run_counts(on):
    daily = _daily()
    weeks = [_key(p) for p in _rs("W", daily)]
    spoil = {weeks[3]: lambda p: p.update(v=p["v"] + 1),
             weeks[4]: lambda p: p.update(c=p["c"] * 1.0005),
             weeks[5]: lambda p: p.update(h=p["h"] * 1.005),
             weeks[6]: lambda p: p.update(l=p["l"] * 0.97)}
    _seed(daily=daily, spoil=lambda tf, p: spoil[_key(p)](p) if tf == "W" and _key(p) in spoil else None)
    before = _rows("AAA", "W")
    got = wfd.count(["AAA"], splits=lambda: {})
    assert got["bars"]["W"] == {"volume only": 1, "under 0.1%": 1, "0.1% to 1%": 1, "over 1%": 1}
    assert got["bars"]["M"] == {b: 0 for b in wfd.BUCKETS}
    assert (got["tickers"], got["changed"], got["same"], got["skipped"]) == (1, 1, 0, {})
    (top,) = got["top"]
    assert top["sym"] == "AAA" and top["tf"] == "W" and _key(top) == weeks[6]
    assert top["pct"] == pytest.approx(100 * (1 / 0.97 - 1), abs=0.01)
    assert tuple(top["old"]) == before[weeks[6]] and tuple(top["new"]) == _want("W", daily)[weeks[6]]
    assert _rows("AAA", "W") == before


def test_W8_the_devices_list_follows_the_history(on):
    daily = _seed(spoil=_stale)
    _run()
    assert list(wfd.device_symbols()) == ["AAA"] and wfd.publish_served()
    m = ffseed.build(tfs=("D",), symbols=["AAA"], asof=LAST, comp="raw", min_symbols=1, splits=lambda a, s: None,
                     workers=1)["manifest"]
    assert m["wm_from_d"] == {"symbols": ["AAA"]}
    _put("AAA", "D", [{**daily[20], "c": daily[20]["c"] + 0.2}])       # a correction of an old day
    assert wfd.device_symbols() == {}, "its daily moved after the check"


def _store_dump():
    return list(bs._conn().iterdump())


def test_W10_dry_logs_the_count_and_writes_nothing(on, caplog):
    daily = _seed("AAA", spoil=_stale)
    _seed("BBB", spoil=lambda tf, p: p.update(v=p["v"] + 1))
    _seed("CCC", spoil=lambda tf, p: p.update({f: p[f] * 1.4 for f in ("o", "h", "l", "c")}))
    on.setenv("BARS_WM_FROM_D", "dry")
    on.setattr(wfd, "vendor_splits", lambda: {})
    before = _store_dump()
    with caplog.at_level("WARNING"):
        res = wfd.dry_run(splits=lambda: {}, pause=0)
    assert _store_dump() == before, "the bars store was written"
    assert wfd.run(pause=0) == {"refused": "BARS_WM_FROM_D is off"}, "dry is never the run"
    m = ffseed.build(tfs=("D",), symbols=["AAA"], asof=LAST, comp="raw", min_symbols=1, splits=lambda a, s: None,
                     workers=1)["manifest"]
    assert "wm_from_d" not in m
    lines = [r.getMessage() for r in caplog.records if r.name == wfd._log.name]
    assert lines and all(x.startswith(wfd.DRY_PREFIX + " ") for x in lines)
    (head,) = [x for x in lines if " summary " in x]
    got = json.loads(head[head.index("{"):])
    assert (got["tickers"], got["changed"], got["skipped"], got["done"]) == (3, 2, {"basis": 1}, True)
    assert got["bars"]["W"]["volume only"] > 20 and got["bars"]["W"]["0.1% to 1%"] > 5
    (top,) = [x for x in lines if " top " in x]
    assert top.startswith("[wm-dry] top 1 AAA ") and res["top"][0]["t"] in top and "%" in top and " old " in top
    assert daily


def test_W10_a_night_that_runs_out_of_time_goes_on(on, caplog):
    for s in ("AAA", "BBB", "CCC"):
        _seed(s)
    left = [2]

    def stop():
        left[0] -= 1
        return left[0] < 0
    assert (wfd.dry_run(splits=lambda: {}, pause=0, stop=stop)["tickers"], wfd._load_state(wfd._DRY_STATE)["cursor"]) == (2, "BBB")
    res = wfd.dry_run(splits=lambda: {}, pause=0)
    assert res["tickers"] == 1 and res["done"] and wfd._load_state(wfd._DRY_STATE)["cursor"] == ""
    assert wfd._load_state() == {}, "its place is its own, not the run's"


def test_W10_the_slot_is_off_hours_bounded_and_never_beside_a_pack_build(on):
    import time as _t
    from datetime import datetime
    at = lambda h, m: datetime(2026, 12, 10, h, m)       # noqa: E731
    on.setattr(ffseed, "building", lambda: False)
    assert [wfd.night_due(at(*x), None) for x in ((3, 9), (3, 10), (3, 59), (4, 0), (12, 0))] == [False, True, True, False, False]
    sat = lambda h, m: datetime(2026, 12, 12, h, m)      # noqa: E731
    assert [wfd.night_due(sat(*x), None) for x in ((3, 9), (3, 10), (7, 59), (8, 0))] == [False, True, True, False]
    assert wfd.night_due(at(3, 30), date(2026, 12, 10)) is False, "once a day"
    now = _t.monotonic()
    assert wfd.night_over(at(3, 30), now) is False
    assert wfd.night_over(at(4, 0), now) is True and wfd.night_over(sat(4, 0), now) is False and wfd.night_over(at(3, 30), now - wfd.NIGHT_MAX_S - 1) is True
    on.setattr(ffseed, "building", lambda: True)
    assert wfd.night_due(at(3, 30), None) is False and wfd.night_over(at(3, 30), now) is True


def test_W10_the_switch_picks_the_nights_work(on):
    ran, started = [], []
    on.setattr(wfd, "dry_run", lambda **k: ran.append("dry") or {})
    on.setattr(wfd, "run", lambda **k: ran.append("run") or {})
    import api.services.bars_cpu_pin as pin
    on.setattr(pin, "background_thread", lambda fn, name: type("T", (), {"start": lambda self: started.append(name)})())
    on.setattr(wfd, "undo_all", lambda **k: ran.append("undo") or {})
    on.setattr(wfd, "tell", lambda serves: ran.append("tell"))
    on.setattr(ffseed, "building", lambda: False)
    from datetime import datetime
    night, noon = datetime(2026, 12, 10, 3, 30), datetime(2026, 12, 10, 12, 0)
    for v, at_night, at_noon in (("dry", ["dry"], []), ("DRY", ["dry"], []), ("1", ["run", "tell"], ["tell"]),
                                 ("undo", ["undo", "tell"], ["undo", "tell"])):
        on.setenv("BARS_WM_FROM_D", v)
        assert wfd.start_nightly_loop() is True
        for now, want in ((night, at_night), (noon, at_noon)):
            ran.clear()
            seen = {}
            wfd.tick(now, seen, True)
            assert ran == want, (v, now)
            ran.clear()
            wfd.tick(now, seen, True)
            assert ran == [], "once a night, and once an hour"
    assert len(started) == 4
    for v in ("0", "", "yes"):
        on.setenv("BARS_WM_FROM_D", v)
        assert wfd.start_nightly_loop() is False, v
    assert len(started) == 4


# ── W11: the ledger ──

@pytest.fixture
def ledgered(on, tmp_path):
    from api.services import bars_corrections as K
    on.delenv("BARS_CORRECTIONS_SERVE")

    def publish(version, entries, retired=()):
        K._cache.clear()
        d = tmp_path / "bars_corrections" / f"v{version}"
        d.mkdir(parents=True, exist_ok=True)
        if entries:
            (d / "AAA.json.gz").write_bytes(K.encode_payload("AAA", version, entries))
        (tmp_path / "bars_corrections" / "manifest.json").write_text(json.dumps(
            {"version": version, "symbols": ["AAA"] if entries else [], "retired": list(retired)}))
        assert K.load_local()
    on.publish = publish
    K._state.update(version=0, symbols=frozenset(), retired=frozenset(), loaded=False)
    K._cache.clear()
    yield on
    K._state.update(version=0, symbols=frozenset(), retired=frozenset(), loaded=False)
    K._cache.clear()


def _corrected(f=1.07):
    """A daily whose row 60 is `f` times its price, and the ledger entry that says it is not."""
    good = _daily()
    b = good[60]
    bad = {**b, **{k: round(b[k] * f, 4) for k in ("o", "h", "l", "c")}}
    daily = good[:60] + [bad] + good[61:]
    entry = {"tf": "D", "src": "store", "d": b["t"], "op": "set", "f": {k: [bad[k], b[k]] for k in ("o", "h", "l", "c")}}
    return good, daily, entry


def test_W11_a_retired_correction_heals(ledgered):
    good, daily, entry = _corrected()
    _seed(daily=good, spoil=_stale)
    _put("AAA", "D", daily)
    ledgered.publish(2, [entry])
    wk = bf._wm_key_of("W", _key(good[60]))
    assert _run()["written"] == 1 and list(wfd.device_symbols()) == ["AAA"]
    assert _rows("AAA", "W")[wk] == _want("W", good)[wk]
    assert _run()["agree"] == 1, "nothing moved"
    ledgered.publish(3, [], ["AAA"])
    assert wfd.device_symbols() == {}, "the daily it was checked on is gone"
    assert _want("W", daily)[wk][1] > 1.05 * _want("W", good)[wk][1], "NON-VACUITY: a change the doubts would refuse"
    res = _run()
    assert res["written"] == 1 and res["skipped"] == {}
    for tf in wfd.TFS:
        k = bf._wm_key_of(tf, _key(good[60]))
        assert _rows("AAA", tf)[k] == _want(tf, daily)[k]
    assert list(wfd.device_symbols()) == ["AAA"]


def test_W11_only_our_own_rows_and_only_a_moved_ledger_are_trusted(ledgered):
    good, daily, _entry = _corrected()
    ledgered.publish(2, [])
    _seed(daily=good, spoil=_stale)
    assert _run()["written"] == 1
    _put("AAA", "D", daily)                      # the same change with no word from the ledger: a doubt as ever
    assert _run()["skipped"] == {"disagree": 1}


def test_W11_a_ledger_not_loaded_here_writes_nothing(ledgered):
    _seed(spoil=_stale)
    _suspects(ledgered, "ledger-unread")


def test_W11_what_is_served_is_what_is_judged(ledgered):
    daily = _seed(spoil=_stale)
    wk = bf._wm_key_of("W", _key(daily[60]))
    c = _want("W", daily)[wk][3]
    ledgered.publish(2, [{"tf": "W", "src": "store", "d": wfd._iso(wk), "op": "set", "f": {"c": [c, c - 0.1]}}])
    assert _run()["written"] == 1
    assert _rows("AAA", "W")[wk][3] == bf._px(c - 0.1), "NON-VACUITY: the store's own door serves the corrected weekly close"
    assert wfd.device_symbols() == {}


# ── W12: the second read ──

def _wide():
    good = _daily()
    b = good[60]
    daily = good[:60] + [{**b, "h": b["h"] * 1.09, "c": b["c"] * 1.09, "v": b["v"] * 3}] + good[61:]
    _seed(daily=good)
    _put("AAA", "D", daily)
    return daily


def _read_again(daily, f=1.0):
    return lambda sym, a, z: {_key(b): (b["h"] * f, b["l"] * f, b["c"] * f) for b in daily if a <= _key(b) <= z}


@pytest.mark.parametrize("second", [lambda d: None, lambda d: (lambda *a: None), lambda d: (lambda *a: {}),
                                    lambda d: _read_again(d, 0.98), lambda d: _read_again(_daily())])
def test_W12_a_wide_daily_is_not_trusted(on, second):
    daily = _wide()
    before = _rows("AAA", "W")
    res = _run(second=second(daily))
    assert res["skipped"] == {"wide": 1} and res["written"] == 0 and _rows("AAA", "W") == before


def test_W12_the_vendors_second_read_confirms_it(on):
    daily = _wide()
    assert _run(second=_read_again(daily))["written"] == 1
    k = bf._wm_key_of("W", _key(daily[60]))
    assert _rows("AAA", "W")[k] == _want("W", daily)[k]


# ── W13: the devices' list ──

def test_W13_only_what_bars_api_serves_on_the_same_daily(on):
    import time
    _seed(spoil=_stale)
    _run()
    assert wfd.named() == [], "bars-api has said nothing"
    assert wfd.publish_served() and wfd.named() == ["AAA"]
    said = json.loads(on.r2[wfd.SERVED_KEY])
    for other in ({**said, "symbols": {"BBB": "x"}}, {**said, "symbols": {"AAA": "another daily"}},
                  {**said, "at": time.time() - wfd.SERVED_MAX_AGE_S - 600}, {"at": said["at"]}, [1]):
        on.r2[wfd.SERVED_KEY] = json.dumps(other).encode()
        assert wfd.named() == [], other
    on.setenv("BARS_WM_FROM_D", "0")
    on.r2[wfd.SERVED_KEY] = json.dumps(said).encode()
    assert wfd.named() == []
    assert wfd.publish_served() and json.loads(on.r2[wfd.SERVED_KEY])["symbols"] == {}


def test_W13_the_list_is_told_between_builds(on):
    _seed(spoil=_stale)
    _run()
    key = f"{ffseed.PREFIX}/latest.json"
    m = {"v": 1, "kind": ffseed.fmt.KIND, "build": "20261118T0130Z", "tfs": {"D": {"key": "x"}}}
    on.r2[key] = json.dumps(m).encode()
    assert wfd.tell(True) and wfd.tell(False)
    assert json.loads(on.r2[key]) == {**m, "wm_from_d": {"symbols": ["AAA"]}}
    assert wfd.tell(False) is False, "already so"
    on.setenv("BARS_WM_FROM_D", "undo")
    assert wfd.tell(False) and json.loads(on.r2[key]) == m


# ── W14: the bulk undo ──

def test_W14_one_undo_takes_the_whole_job_back(on):
    for s in ("AAA", "BBB"):
        daily = _seed(s, spoil=_stale)
    before = {(s, tf): _rows(s, tf) for s in ("AAA", "BBB") for tf in wfd.TFS}
    assert _run()["written"] == 2
    _put("AAA", "D", [{**daily[60], "h": daily[60]["h"] + 2}])
    assert _run()["written"] == 1, "a second rewrite of the same rows"
    weeks = sorted(before["BBB", "W"])
    other, moved = weeks[2], weeks[5]
    at = lambda k, v: (*before["BBB", "W"][k][:4], v)                                  # noqa: E731
    row = lambda k, v: [{"t": wfd._iso(k), **dict(zip("ohlcv", at(k, v)))}]             # noqa: E731
    bf._wm_write("BBB", "W", row(other, 7), [(other, *_rows("BBB", "W")[other])])     # the read overlay's, not this job's
    _put("BBB", "W", row(moved, 9))                                                    # changed since by somebody else
    res = wfd.undo_all(pause=0)
    assert res["done"] and res["kept"] == 2 and res["rewrites"] == 5
    for (s, tf), want in before.items():
        got = _rows(s, tf)
        if (s, tf) == ("BBB", "W"):
            assert (got[other], got[moved]) == (at(other, 7), at(moved, 9))
            got = {**got, other: want[other], moved: want[moved]}
        assert got == want, (s, tf)
    assert wfd.device_symbols() == {}
    assert wfd.undo_all(pause=0)["rewrites"] == 0, "once"
    assert _run()["written"] == 2, "and it may run again"


def test_W14_an_undo_goes_on_from_where_it_stopped(on):
    for s in ("AAA", "BBB"):
        _seed(s, spoil=_stale)
    before = {(s, tf): _rows(s, tf) for s in ("AAA", "BBB") for tf in wfd.TFS}
    _run()
    left = [1]

    def stop():
        left[0] -= 1
        return left[0] < 0
    res = wfd.undo_all(pause=0, stop=stop)
    assert (res["rewrites"], res["done"]) == (1, False)
    assert wfd.undo_all(pause=0)["rewrites"] == 3
    assert {k: _rows(*k) for k in before} == before


def test_W15_the_plan_is_linear(on):
    calls = [0]
    real, sessions = bf._wm_key_of, bf._wm_period_rows_complete
    on.setattr(bf, "_wm_key_of", lambda *a: calls.__setitem__(0, calls[0] + 1) or real(*a))
    on.setattr(bf, "_wm_period_rows_complete", lambda tf, k, rows, *a: calls.__setitem__(0, calls[0] + len(rows)) or sessions(tf, k, rows, *a))
    n = 780
    _seed(daily=_daily(n), spoil=_stale)
    p = wfd.plan_symbol("AAA", {})
    assert sum(len(x) for x in p["tfs"].values()) > n / 7, "NON-VACUITY: most periods differ"
    assert calls[0] < 4 * n


def _fixture():
    daily = _daily(400, date(2026, 12, 8))
    for i, b in enumerate(daily):                                      # (a range that moves both ways)
        w = ((i * 7) % 23) / 8
        b.update(o=round(50 + w, 2), h=round(51.5 + w + (i % 5) / 10, 2), l=round(48.75 + w - (i % 3) / 10, 2),
                 c=round(50.5 + w, 2), v=100000 + (i * 37) % 991)
    cut = lambda rows: [[_key(b), b["o"], b["h"], b["l"], b["c"], int(b["v"])] for b in rows]   # noqa: E731
    return {"D": cut(daily), "W": cut(_rs("W", daily)), "M": cut(_rs("M", daily))}


def test_W9_the_fixture_the_device_reads_is_the_servers_own_resample():
    """Regenerate: python -m tests.test_wm_from_daily"""
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == json.loads(json.dumps(_fixture()))


if __name__ == "__main__":
    FIXTURE.write_text(json.dumps(_fixture(), separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
