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
    return {_key(p): (float(p["o"]), float(p["h"]), float(p["l"]), float(p["c"]), int(p["v"])) for p in _rs(tf, daily)}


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
    return monkeypatch


def _run(**k):
    k.setdefault("splits", lambda: {})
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
    assert wfd.device_symbols() == []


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
    daily = _daily()
    _seed(daily=daily, spoil=_stale)
    old = [{"t": "2019-03-01", "o": 5, "h": 6, "l": 4, "c": 5, "v": 9}]          # (a Friday, and a month's first day)
    for tf in wfd.TFS:
        _put("AAA", tf, old)
    first = {tf: bf._wm_key_of(tf, _key(daily[0])) for tf in wfd.TFS}
    edge = {tf: _rows("AAA", tf).get(first[tf]) for tf in wfd.TFS}
    assert _run()["written"] == 1
    for tf in wfd.TFS:
        now = _rows("AAA", tf)
        assert now[20190301] == (5, 6, 4, 5, 9)
        assert now[first[tf]] == edge[tf], "the daily's first period may lack days: kept"
    assert wfd.device_symbols() == []


def test_W5_a_period_the_daily_lacks_a_session_of_stays(on):
    daily = _daily()
    gone = daily[60]["t"]
    _seed(daily=[b for b in daily if b["t"] != gone], spoil=_stale)
    wk = bf._wm_key_of("W", int(gone.replace("-", "")))
    before = _rows("AAA", "W")[wk]
    assert _run()["written"] == 1, "the other weeks are written"
    assert _rows("AAA", "W")[wk] == before
    assert wfd.device_symbols() == [], "and the ticker is not the device's"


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
    assert wfd.device_symbols() == ["AAA", "BBB", "CCC"]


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
    assert wfd.device_symbols() == ["AAA"]
    m = ffseed.build(tfs=("D",), symbols=["AAA"], asof=LAST, comp="raw", min_symbols=1, splits=lambda a, s: None,
                     workers=1)["manifest"]
    assert m["wm_from_d"] == {"symbols": ["AAA"]}
    _put("AAA", "D", [{**daily[20], "c": daily[20]["c"] + 0.2}])       # a correction of an old day
    assert wfd.device_symbols() == [], "its daily moved after the check"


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
    assert [wfd.night_due(at(*x), None) for x in ((3, 9), (3, 10), (4, 59), (5, 0), (12, 0))] == [False, True, True, False, False]
    assert wfd.night_due(at(3, 30), date(2026, 12, 10)) is False, "once a day"
    now = _t.monotonic()
    assert wfd.night_over(at(3, 30), now) is False
    assert wfd.night_over(at(6, 0), now) is True and wfd.night_over(at(3, 30), now - wfd.NIGHT_MAX_S - 1) is True
    on.setattr(ffseed, "building", lambda: True)
    assert wfd.night_due(at(3, 30), None) is False and wfd.night_over(at(3, 30), now) is True


def test_W10_the_switch_picks_the_nights_work(on):
    ran, started = [], []
    on.setattr(wfd, "dry_run", lambda **k: ran.append("dry") or {})
    on.setattr(wfd, "run", lambda **k: ran.append("run") or {})
    import api.services.bars_cpu_pin as pin
    on.setattr(pin, "background_thread", lambda fn, name: type("T", (), {"start": lambda self: started.append(name)})())
    for v, loop, work in (("dry", True, "dry"), ("DRY", True, "dry"), ("1", True, "run")):
        on.setenv("BARS_WM_FROM_D", v)
        ran.clear()
        assert wfd.start_nightly_loop() is loop
        wfd.night()
        assert ran == [work], v
    assert len(started) == 3
    for v in ("0", "", "yes"):
        on.setenv("BARS_WM_FROM_D", v)
        assert wfd.start_nightly_loop() is False, v
    assert len(started) == 3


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
