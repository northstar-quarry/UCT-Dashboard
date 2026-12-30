"""The W / M exceptions packs (2026-12-10, api/services/ffseed_wm_exceptions.py + wm_served.py): the server's weekly / monthly
bars a device cannot build from its daily, published beside the seed build.

  E1 the builder's resample of a D pack is the device's and the server's (one fixture, resample.exceptions.test.js reads it)
  E2 the rail itself: daily + exceptions IS what the server serves, for every completed period (old values, a bar older than
     the daily, a bar the daily lacks); a ticker with no exception ships its newest completed bar
  E3 a ticker that cannot be proven is in no pack: a bar the server does not serve, too many exceptions, a refused seam, a
     daily that is not whole, one bars-api did not publish
  E4 the history behind bars-api's newest rows is the worker's own
  E5 each ticker carries the history_rev /api/bars states for it, and a rewrite moves it
  E6 the publish: after the build's own, only W and M added; another build out, no rows from bars-api, an old list, an error:
     the build stands as it was published; nothing is ever raised
  E7 nothing is written to the store
  E8 when bars-api publishes: after the session's last daily poll and its own split pass, once, never in the day's trading
     hours, never with it off
  E9 the nightly path: no full W / M packs; the step is a pass's last work, after the build's marker, with the published
     build's D packs (ext's too), once a build, and tried again until it is done
  E10 a ticker with a recent split: only where both stores agree, from the newest bar before the split list's span on
      (a lone older bar that disagrees is an exception like any other); no split list, no packs
  E11 a series that ENDED before the as-of session (halted, acquired, thin): its STORED W / M are what /api/bars answers
      (`_get_bars_inner` itself, field by field), and daily + exceptions is that answer for EVERY period through its last
      session, the ticker marked `ended`; its rows only when the serve path would correct none; never the delisted branch;
      a worker daily that moved, or a served row after the end, is not proven; trading again drops the mark
  E12 a completed period stored without days the daily holds (2026-12-29): /api/bars asks the provider before it answers it
      (`bars_fetch._wm_short_since`), so no device may hold it: the ticker is in no pack and the reason says so
All data synthetic.
"""
import json
from datetime import date, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest

from api.services import bars_fetch as bf, bars_sqlite as bs, data_sync, ffseed, ffseed_format as fmt
from api.services import ffseed_wm_exceptions as wx, wm_served
from tests.test_ffseed_wm import WED, WED_YMD, _sessions_through, _resample, store  # noqa: F401 -- fixture
from tests.test_bars_wm_from_live_daily import clock  # noqa: F401 -- fixture

REPO = Path(__file__).resolve().parents[1]
FIXTURE = REPO / "app" / "src" / "data" / "deviceStore" / "__fixtures__" / "wm_from_daily.json"
BUILD = "20261119T0130Z"
TFS = ("W", "M")


def _daily(n=130, last=WED):
    return [{"t": d.isoformat(), "o": 100 + i / 4, "h": 101 + i / 4, "l": 99 + i / 4, "c": 100.5 + i / 4, "v": 1000 + i}
            for i, d in enumerate(_sessions_through(last, n))]


def _key(b):
    return int(b["t"].replace("-", ""))


def _seed(sym, daily=None, spoil=None, stored_from=None):
    """A stored daily, and the stored W / M of `stored_from` (the daily), their bars changed by `spoil(tf, i, bar)`."""
    daily = daily or _daily()
    bs.put_bars(sym, "D", daily, date_tf=True)
    for tf in TFS:
        rows = [dict(p) for p in _resample(tf, stored_from or daily)]
        for i, p in enumerate(rows[:-1]):
            if spoil:
                spoil(tf, i, p)
        bs.put_bars(sym, tf, rows, date_tf=True)
    return daily


def _quiet(sym):
    """The post-close pass's QUIET proof (ffseed_intraday.quiet_day): the day of a symbol's last trade, when its daily ends
    before the session (the D pack holds a series that ENDED only on that proof, as in production)."""
    last = bs.get_last_ts(sym, "D")
    return date(last // 10000, last // 100 % 100, last % 100) if last and last < WED_YMD else None


def _pack(syms):
    data, _s = ffseed.build_tf("D", list(syms), WED, BUILD, comp="raw", quiet=_quiet)
    return data


@pytest.fixture
def r2(store, monkeypatch, tmp_path):  # noqa: F811
    got = {}
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, t: got.__setitem__(k, b) or True)
    monkeypatch.setattr(data_sync, "get_bytes", got.get)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    return got


def _manifest(**k):
    return {"v": 1, "kind": fmt.KIND, "build": BUILD, "asof": WED.isoformat(), "tfs": {"D": {"key": "x"}}, **k}


def _export(names):
    return wm_served.export(WED, names=names, recent=frozenset(), rest=lambda s: None)


def _run(r2, names, **k):
    """bars-api publishes `names`' rows, the worker builds: {tf: (pack, trailer)}."""
    _export(names)
    m = _manifest()
    r2[f"{ffseed.PREFIX}/latest.json"] = json.dumps(m).encode()
    dpack = _pack(names)
    out = wx.after_publish(m, lambda: iter([dpack]))
    if set(out["tfs"]) != {"D", "W", "M"}:
        return None
    return {tf: (r2[out["tfs"][tf]["key"]], fmt.read_trailer(r2[out["tfs"][tf]["key"]])) for tf in TFS}


def _rows(bars):
    return {b["t"]: (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for b in bars}


def _device(sym, tf, packs):
    """The bars a device draws: its daily's, with the pack's laid over."""
    got = _rows(_resample(tf, fmt.read_served(_pack([sym]), sym)))
    got.update(_rows(fmt.read_served(packs[tf][0], sym)))
    return got


def _served(sym, tf):
    return _rows(ffseed.wm_store_read(sym, tf, 600, WED_YMD, recent=frozenset())[0])


def _old(tf, i, p):
    if i in (2, 3, 5):
        p.update(h=p["h"] + 1, l=p["l"] - 1, v=p["v"] + 7)


def test_E1_the_builders_resample_is_the_devices_and_the_servers():
    fix = json.loads(FIXTURE.read_text(encoding="utf-8"))
    bars = [{"t": wx._iso(r[0]), **dict(zip("ohlcv", r[1:]))} for r in fix["D"]]
    cols = fmt.served_to_ints(bars, "D")
    for tf in TFS:
        got = wx.derive(cols, tf)
        assert [[int(fmt.iso_of_day_seconds(t).replace("-", "")), *r] for t, r in got.items()] == fix[tf]
        assert {fmt.iso_of_day_seconds(t): r for t, r in got.items()} == _rows(_resample(tf, bars))
        assert len(got) > 15


def test_E2_daily_plus_exceptions_is_what_the_server_serves(r2):
    _seed("AAA", spoil=_old)
    _seed("BBB")
    whole = _daily(160)
    _seed("CCC", daily=whole[50:], stored_from=whole)            # (W / M older than the daily)
    packs = _run(r2, ["AAA", "BBB", "CCC"])
    n = 0
    for tf in TFS:
        now_in = bf._wm_key_of(tf, WED_YMD)
        for sym in ("AAA", "BBB", "CCC"):
            done = lambda rows: {t: r for t, r in rows.items() if int(t.replace("-", "")) < now_in}   # noqa: E731
            want, built = done(_served(sym, tf)), done(_rows(_resample(tf, fmt.read_served(_pack([sym]), sym))))
            assert done(_device(sym, tf, packs)) == want, (sym, tf)
            ship = fmt.read_served(packs[tf][0], sym)
            if sym == "BBB":
                assert want == built and [b["t"] for b in ship] == [max(want)], "no exception: its newest completed bar"
            else:
                assert want != built, "NON-VACUITY"
                assert {b["t"] for b in ship} == {t for t in want if built.get(t) != want[t]}
            n += len(ship)
        assert packs[tf][1].get("whole") is None
    assert n < 45, "only what differs ships"


def _why(r2, names, **k):
    _export(names)
    tails = wx._tails(lambda tf: r2[wm_served.KEY.format(tf=tf)], WED.isoformat())
    dpack = _pack(names)
    return wx.build(_manifest(), lambda: iter([dpack]), tails, frozenset(), **k)


def test_E3_a_ticker_that_cannot_be_proven_is_in_no_pack(r2, monkeypatch):
    _seed("AAA", spoil=_old)
    _seed("LACK")
    gone = _key(_resample("W", _daily())[0])              # (a hole inside is filled on read)
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='LACK' AND tf='W' AND ts=?", (gone,))
    bs._conn().commit()
    _seed("MANY", spoil=lambda tf, i, p: p.update(v=p["v"] + 3))
    monkeypatch.setattr(wx, "MAX_ROWS", 10)
    got = _why(r2, ["AAA", "LACK", "MANY"])
    data, st = got["W"]
    assert list(fmt.read_trailer(data)["symbols"]) == ["AAA"] and st["why"] == {"ok": 1, "server-lacks": 1, "too-many": 1}
    # a refused seam; a daily that is not whole; one bars-api did not publish
    first = _resample("W", _daily())[0]
    seam = lambda s, tf, t: [{**first, "t": fmt.iso_of_day_seconds(t), "c": first["c"] * 1.1}]   # noqa: E731
    assert _why(r2, ["AAA"], older=seam)["W"][1]["why"] == {"seam": 1}
    old = lambda s, tf, t: [{**first, "t": "1799-12-27"}]   # noqa: E731
    assert _why(r2, ["AAA"], older=old)["W"][1]["why"] == {"before-floor": 1}   # (1969 ships: E2b)
    _export(["LACK"])
    tails = wx._tails(lambda tf: r2[wm_served.KEY.format(tf=tf)], WED.isoformat())
    dpack = _pack(["AAA"])
    assert wx.build(_manifest(), lambda: iter([dpack]), tails, frozenset())["W"][1]["why"] == {"not-served": 1}
    monkeypatch.setattr(fmt, "whole_symbols", lambda tr: frozenset())
    assert wx.build(_manifest(), lambda: iter([dpack]), tails, frozenset())["W"][1]["tickers"] == 0


def test_E3b_a_ticker_whose_every_week_differs_ships_them_all(r2):
    """(2026-12-15) PAA / TRMD / GBCI: in the M pack, in no W pack (build 20261215T0754Z; 218 of the main D pack's 3,579
    tickers so). Their served weeks differ from the daily's in more than the 400 the cap allowed (`too-many`, W 526 against
    M 18 on build 20261212T2131Z), and every W chart of theirs was read from the server. The cap was a size choice: daily +
    the bars shipped is the server's answer however many they are."""
    whole = _daily(2300)
    _seed("MANY", daily=whole, spoil=lambda tf, i, p: p.update(v=p["v"] + 3))
    packs = _run(r2, ["MANY"])
    assert packs is not None
    now_in = bf._wm_key_of("W", WED_YMD)
    done = lambda rows: {t: r for t, r in rows.items() if int(t.replace("-", "")) < now_in}   # noqa: E731
    want = done(_served("MANY", "W"))
    built = done(_rows(_resample("W", fmt.read_served(_pack(["MANY"]), "MANY"))))
    assert len(want) > 400 and sum(built.get(t) != r for t, r in want.items()) > 400, "NON-VACUITY: past the old cap"
    assert "MANY" in packs["W"][1]["symbols"]
    assert len(fmt.read_served(packs["W"][0], "MANY")) > 400
    assert done(_device("MANY", "W", packs)) == want, "the device's weeks are the server's, bar for bar"


def test_E3_bars_api_publishes_only_settled_rows(r2, monkeypatch):
    """A daily behind the session, and a history that moved under the read: not published."""
    _seed("AAA")
    _seed("LATE", daily=_daily(130, WED - timedelta(days=1)))
    _export(["AAA", "LATE"])
    tr = fmt.read_trailer(r2["wm-served/W.ffs"])
    # (2026-12-15) a daily that ENDED before the session is published as such, marked (E11); AAA's is the session's
    assert list(tr["symbols"]) == ["AAA", "LATE"] and tr["asof"] == WED.isoformat()
    assert tr["ended"] == {"LATE": fmt._day_seconds((WED - timedelta(days=1)).isoformat())}
    assert wm_served.symbols(WED_YMD) == ["AAA"]
    now_in = wx._label("W", WED.isoformat())
    assert max(fmt.decode_symbol(r2["wm-served/W.ffs"], tr, "AAA")["t"]) < now_in, "completed weeks only"
    real = ffseed.wm_store_read

    def races(sym, tf, *a, **k):                           # a correction lands just after the rows were read
        got = real(sym, tf, *a, **k)
        row = bs.get_bars(sym, tf, 600)[3]
        bf._wm_write(sym, tf, [{"t": wx._iso(row[0]), **dict(zip("ohlcv", row[1:5])), "v": int(row[5]) + 1}], [row])
        return got
    monkeypatch.setattr(ffseed, "wm_store_read", races)
    st = _export(["AAA"])
    assert fmt.read_trailer(r2["wm-served/M.ffs"])["symbols"] == {} and st["why"]["moved"] == 2


def test_E2b_a_series_from_before_1970_daily_plus_exceptions_is_the_servers_answer(r2, monkeypatch):
    """(2026-12-19, format version 2) BA / CAT / IBM: a daily from before 1970 (the D pack held it from 1970 on, PARTIAL, so
    no W / M was built at all); KO / XOM: W / M rows older than the daily, before 1970 (`before-1970`). Both now pack WHOLE,
    and daily + exceptions is the server's answer for every completed period, the pre-1970 ones included. The old rows come
    from the worker's history behind bars-api's newest (WM_TAIL_READ), as in production."""
    monkeypatch.setattr(ffseed, "WM_TAIL_READ", 8)
    monkeypatch.setenv("FFSEED_V1", "0")                        # version 2 alone (DUAL-PUBLISH: test_ffseed_dual_publish.py)
    deep = _daily(14600)                                        # every session since 1969 (a gap would be served as one)
    assert deep[0]["t"] < "1970" < deep[300]["t"]
    _seed("OLDD", daily=deep, spoil=_old)
    _seed("OLDW", daily=deep[300:], stored_from=deep)
    dtr = fmt.read_trailer(_pack(["OLDD", "OLDW"]))
    assert dtr["v"] == 2 and set(dtr["t_base"]) == {"OLDD"} and {"OLDD", "OLDW"} <= fmt.whole_symbols(dtr)
    packs = _run(r2, ["OLDD", "OLDW"])
    assert packs is not None
    for tf in TFS:
        now_in = bf._wm_key_of(tf, WED_YMD)
        for sym in ("OLDD", "OLDW"):
            done = lambda rows: {t: r for t, r in rows.items() if int(t.replace("-", "")) < now_in}   # noqa: E731
            want = done(_rows(ffseed.wm_store_read(sym, tf, 60000, WED_YMD, recent=frozenset())[0]))   # every row
            assert min(want) < "1970", (sym, tf, "NON-VACUITY: the server serves rows before 1970")
            assert done(_device(sym, tf, packs)) == want, (sym, tf)
        tr = packs[tf][1]
        assert set(tr["symbols"]) == {"OLDD", "OLDW"} and tr["v"] == 2 and "OLDW" in tr["t_base"], tf


def test_E4_the_history_behind_the_newest_rows_is_the_workers(r2, monkeypatch):
    monkeypatch.setattr(ffseed, "WM_TAIL_READ", 8)
    _seed("AAA", spoil=_old)
    packs = _run(r2, ["AAA"])
    assert fmt.read_trailer(r2["wm-served/W.ffs"])["symbols"]["AAA"][2] <= 8
    want = _rows(_resample("W", _daily()))
    for i, t in enumerate(sorted(want)):
        if i in (2, 3, 5):
            assert _device("AAA", "W", packs)[t] == _served("AAA", "W")[t] != want[t]


def test_E5_the_history_rev_of_each_ticker(r2):
    from api.services import bar_contract
    daily = _seed("AAA", spoil=_old)
    packs = _run(r2, ["AAA"])
    for tf in TFS:
        said = packs[tf][1]["series_from"]["AAA"]
        rows = ffseed.wm_store_read("AAA", tf, 600, WED_YMD, recent=frozenset())[0]
        assert said == bar_contract.compute("AAA", tf, None, rows)["history_rev"]
    old = bs.get_bars("AAA", "W", 600)[4]
    bf._wm_write("AAA", "W", [{"t": wx._iso(old[0]), "o": 1, "h": 2, "l": 1, "c": 2, "v": 5}], [old])
    assert _run(r2, ["AAA"])["W"][1]["series_from"]["AAA"] > packs["W"][1]["series_from"]["AAA"]
    assert daily


def test_E6_the_publish(r2, monkeypatch):
    _seed("AAA", spoil=_old)
    m, key = _manifest(absent={"x": 1}), f"{ffseed.PREFIX}/latest.json"
    r2[key] = json.dumps(m).encode()
    dpack = _pack(["AAA"])
    go = lambda: wx.after_publish(m, lambda: iter([dpack]))   # noqa: E731
    base = r2[key]
    assert go() == m and r2[key] == base, "bars-api has published nothing"
    _export(["AAA"])
    for tf in TFS:                                                                        # an older session's rows
        r2[f"wm-served/{tf}.ffs"] = r2[f"wm-served/{tf}.ffs"].replace(b'"asof":"2026-11-18"', b'"asof":"2026-11-17"')
    assert go() == m and r2[key] == base
    _export(["AAA"])
    r2[key] = json.dumps({**m, "build": "20261119T0900Z"}).encode()
    other = r2[key]
    assert go() == m and r2[key] == other, "another build is out"
    r2[key] = base
    monkeypatch.setattr(wx, "build", lambda *a, **k: 1 / 0)
    assert go() == m and r2[key] == base, "an error"
    monkeypatch.undo()


def test_E6_a_good_publish_adds_w_and_m_only(r2):
    _seed("AAA", spoil=_old)
    _export(["AAA"])
    m, key = _manifest(absent={"x": 1}), f"{ffseed.PREFIX}/latest.json"
    r2[key] = json.dumps(m).encode()
    dpack = _pack(["AAA"])
    out = wx.after_publish(m, lambda: iter([dpack]))
    said = json.loads(r2[key])
    assert said == out and {**said, "tfs": {"D": {"key": "x"}}} == m and set(said["tfs"]) == {"D", "W", "M"}
    for tf in TFS:
        e = said["tfs"][tf]
        assert e["exceptions"] is True and "tail" not in e and "whole" not in e
        assert e["url"] == f"/api/seed/v1/{BUILD}/{tf}.ffs" and e["bytes"] == len(r2[e["key"]]) and e["symbols"] == 1
        assert fmt.read_trailer(r2[e["key"]])["build"] == BUILD


def test_E7_the_store_is_not_written(r2, store):  # noqa: F811
    _seed("AAA", spoil=_old)
    before = list(bs._conn().iterdump())
    assert _run(r2, ["AAA"])
    assert list(bs._conn().iterdump()) == before and store == [], "no write, no background job"


def test_E8_when_bars_api_publishes(r2, monkeypatch):
    at = lambda d, h, m=0: datetime(2026, 11, d, h, m, tzinfo=ffseed.ET)   # noqa: E731
    settled = [True]
    monkeypatch.setattr(bf, "_wm_daily_poll_settled", lambda now: settled[0])
    monkeypatch.delenv("FFSEED_WM", raising=False)
    assert [wm_served.due(at(18, h, m)) for h, m in ((3, 59), (4, 0), (12, 0), (20, 44), (20, 45))] == \
        [date(2026, 11, 17), None, None, None, WED]
    assert wm_served.due(at(21, 12)) == date(2026, 11, 20), "a Saturday at noon: Friday's, if it is not out yet"
    settled[0] = False
    assert wm_served.due(at(18, 21)) is None
    settled[0] = True
    # this store's split pass: waited for while it is on and at work or due, until 23:30
    import sys
    import types
    sa = types.ModuleType("api.services.split_auto")
    how, sa._status, coming = ["on"], {"running": True}, [False]
    sa.mode, sa.due = (lambda: how[0]), (lambda now: coming[0])
    monkeypatch.setitem(sys.modules, "api.services.split_auto", sa)
    import api.services as pkg
    monkeypatch.setattr(pkg, "split_auto", sa, raising=False)
    assert [wm_served.due(at(18, 20, 45)), wm_served.due(at(18, 23, 29)), wm_served.due(at(18, 23, 30))] == [None, None, WED]
    sa._status["running"], coming[0] = False, True
    assert wm_served.due(at(18, 21)) is None, "it has not run yet"
    coming[0] = False
    assert wm_served.due(at(18, 21)) == WED, "it is over"
    how[0], coming[0] = "dry", True
    assert wm_served.due(at(18, 21)) == WED, "it writes nothing"
    for v in ("0", "full"):
        monkeypatch.setenv("FFSEED_WM", v)
        assert wm_served.due(at(18, 21)) is None and wm_served.start_nightly_loop() is False
    monkeypatch.delenv("FFSEED_WM")
    ran, seen = [], {}
    monkeypatch.setattr(wm_served, "export", lambda asof: ran.append(asof))
    assert wm_served.tick(at(18, 21), seen) and ran == [WED]
    assert not wm_served.tick(at(18, 21, 5), seen) and not wm_served.tick(at(18, 23), {}), "once a session"
    monkeypatch.setattr(wm_served, "export", lambda asof: 1 / 0)
    seen = {}
    with pytest.raises(ZeroDivisionError):
        wm_served.tick(at(19, 21), seen)
    assert not wm_served.tick(at(19, 21, 1), seen), "a failure waits"


def test_E9_the_nightly_path(r2, monkeypatch):
    monkeypatch.delenv("FFSEED_WM", raising=False)
    assert ffseed.publish_tfs() == ffseed.SEED_TFS
    order, put = [], {"D": b"main daily", "ext": b"ext daily"}
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: None)
    monkeypatch.setattr(ffseed, "_publish_manifest", lambda m, keep=(): order.append("publish") or m)
    import hashlib
    e = lambda b, k: {"key": f"ffseed/{BUILD}/{k}.ffs", "sha256": hashlib.sha256(b).hexdigest(), "symbols": 1, "bytes": len(b)}   # noqa: E731

    def fake_build(on_pack=None, on_ext=None, **kw):
        m = _manifest(tfs={"D": e(put["D"], "D")}, ext={"D": e(put["ext"], "ext/D")})
        on_pack("D", put["D"], m["tfs"]["D"])
        on_ext("D", put["ext"], m["ext"]["D"])
        return {"manifest": m, "packs": {}}
    monkeypatch.setattr(ffseed, "build", fake_build)
    monkeypatch.setattr(ffseed, "_upload_pack", lambda entry, data: None)
    monkeypatch.setattr(ffseed, "_write_marker", lambda ymd: order.append("marker"))
    monkeypatch.setattr(wx, "after_publish", lambda m, d, d2=None: order.append((list(d()), ffseed.building())) or said[0])
    said = [ffseed.build_and_publish(asof=WED)]
    assert order == ["publish"], "the build waits for none of it"
    from api.services import ffseed_intraday, ffseed_onemin
    monkeypatch.setattr(ffseed_onemin, "backfill_enabled", lambda: False)
    monkeypatch.setattr(ffseed_onemin, "retention", lambda a: None)
    monkeypatch.setattr(ffseed_intraday, "enabled", lambda: False)
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)
    monkeypatch.setattr(ffseed, "tick", lambda: ffseed.nightly(WED) and order.append("tick"))
    night = datetime(2026, 11, 18, 22, tzinfo=ffseed.ET)
    monkeypatch.setattr(ffseed, "datetime", type("D", (datetime,), {"now": classmethod(lambda c, tz=None: night)}))
    out = []                                                     # what is published: this build, then with its W / M
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: out[-1] if out else None)
    out.append(said[0])
    order.clear()
    ffseed._loop_once()
    work = ([put["D"], put["ext"]], True)
    assert order == ["publish", "marker", "tick", work] and ffseed.building() is False
    monkeypatch.setattr(ffseed, "tick", lambda: 1 / 0)           # a pass with nothing to build, or a failed one
    order.clear()
    ffseed._loop_once()
    assert order == [work], "not there yet: tried again"
    out.append({**said[0], "tfs": {**said[0]["tfs"], "W": {"exceptions": True}}})
    order.clear()
    ffseed._loop_once()
    assert order == [], "once a build"
    out.append({**said[0], "asof": "2026-11-17"})
    assert ffseed.wm_step() is False and order == [], "the session before's"
    out.append(said[0])
    assert ffseed.wm_step(datetime(2026, 11, 19, 11, tzinfo=ffseed.ET)) is False and order == [], "in the regular session"
    for v in ("0", "full"):
        monkeypatch.setenv("FFSEED_WM", v)
        assert ffseed.wm_step() is False and order == []


def test_E9_the_builders_loop_the_builds_then_w_and_m_then_the_extended_hours(monkeypatch):
    from api.services import ffseed_eth
    order = []

    class Stop(Exception):
        pass

    def sleep(s):
        if order:
            raise Stop
    monkeypatch.setattr(ffseed.time, "sleep", sleep)
    monkeypatch.setattr(ffseed, "tick", lambda: order.append("tick"))
    monkeypatch.setattr(ffseed, "wm_step", lambda: order.append("wm"))
    monkeypatch.setattr(ffseed_eth, "run_due", lambda: order.append("eth"))
    with pytest.raises(Stop):
        ffseed._loop()
    assert order == ["tick", "wm", "eth"]


def _scale(when, k=2.0, every=False):
    """spoil: the first completed bar dated `when` or later (`every`: every bar before `when`) on another scale"""
    seen = set()

    def spoil(tf, i, p):
        if (p["t"] < when) if every else (p["t"] >= when and tf not in seen):
            seen.add(tf)
            p.update({c: round(p[c] * k, 4) for c in "ohlc"})
    return spoil


def test_E10_a_recent_split_needs_both_stores(r2, monkeypatch):
    names = lambda packs: list(packs["W"][1]["symbols"]) if packs else None    # noqa: E731
    # (WED 2026-11-18: the split list's span starts 2026-07-11; the daily, 2026-05-13)
    _seed("NEAR", spoil=_old)                                                  # (within 2% of its daily: they agree)
    _seed("FAR", spoil=_scale("2026-10-01"))                                   # one bar on another scale, inside the span
    _seed("BASIS", spoil=_scale("2026-09-01", 0.5, every=True))                # a split one store has not applied
    whole = _daily(160)
    _seed("OLDER", daily=whole[110:], stored_from=whole)                       # bars inside the span no daily confirms
    all_ = ["BASIS", "FAR", "NEAR", "OLDER"]
    # (2026-12-29) a period on another scale than its daily: the server asks the provider first (`_wm_short_since`, E12).
    # Here it was asked, and what is stored is what it has.
    monkeypatch.setattr(bf, "_wm_asked", type(bf._wm_asked)(max_size=100))
    assert names(_run(r2, all_)) == ["BASIS", "NEAR", "OLDER"], "not asked yet: FAR's week is in no pack"
    for tf in TFS:
        for sym in ("BASIS", "FAR"):
            bf._wm_note_asked(sym, tf, bf._wm_back_start(tf, WED_YMD), True)
    assert names(_run(r2, all_)) == all_, "CONTROL: no split listed"
    listed = [frozenset(all_)]
    monkeypatch.setattr(ffseed, "wm_recent_splits", lambda asof, rows=None: listed[0])
    assert names(_run(r2, all_)) == ["NEAR"]
    listed[0] = None
    assert _run(r2, all_) is None, "no list: no packs"


def test_E10b_a_bar_no_split_in_the_span_can_touch_is_an_exception(r2, monkeypatch):
    """(2026-12-19) Build 20261219T1041Z refused 239 W tickers as `split`, MNST / SOXX on one 2010 week, CAN / SITM on
    their listing week: a split rescales every bar before it, so a bar older than the span that disagrees ALONE is a
    vendor value the server serves. It ships, and daily + exceptions is still the server's answer; the bar before the
    span is always compared, so a store on the other side of a split in it is still refused."""
    names = lambda packs: list(packs["W"][1]["symbols"]) if packs else None    # noqa: E731
    _seed("OLDBAR", spoil=lambda tf, i, p: i == 0 and p.update({c: p[c] * 2 for c in "ohlc"}))   # its first bar
    _seed("EDGE", spoil=_scale("2026-06-29"))                                  # the newest bar wholly before the span
    whole = _daily(160)
    _seed("OLDER", daily=whole[50:], stored_from=whole)                        # bars older than the daily, before the span
    all_ = ["EDGE", "OLDBAR", "OLDER"]
    monkeypatch.setattr(ffseed, "wm_recent_splits", lambda asof, rows=None: frozenset(all_))
    packs = _run(r2, all_)
    assert names(packs) == ["OLDBAR", "OLDER"]
    # M: OLDER's daily starts in June, the month wholly before the span's (July): the bar that must agree cannot
    assert list(packs["M"][1]["symbols"]) == ["OLDBAR"]
    for tf in TFS:
        now_in = bf._wm_key_of(tf, WED_YMD)
        for sym in (("OLDBAR", "OLDER") if tf == "W" else ("OLDBAR",)):
            done = lambda rows: {t: r for t, r in rows.items() if int(t.replace("-", "")) < now_in}   # noqa: E731
            want = done(_served(sym, tf))
            assert want != done(_rows(_resample(tf, fmt.read_served(_pack([sym]), sym)))), ("NON-VACUITY", sym, tf)
            assert done(_device(sym, tf, packs)) == want, (sym, tf)


# ── E11 a series that ENDED ─────────────────────────────────────────────────────────────────────────────────────────
NOV04, MON = date(2026, 11, 4), date(2026, 11, 16)       # (WED's month; NOV04 an earlier week, MON the same week as WED)


def _seed_ended(sym, last, spoil=(1, 2), recent=()):
    """A stored daily ending `last` and its W / M as a provider left them: the periods `spoil` (old vendor values, older
    than the serve path's corrections reach), the newest period (the one holding `last`) the vendor's (more volume than the
    daily, so the serve-time reconcile keeps it: `_reconcile_developing_period`), and the `recent` ones
    (completed, within the corrections' reach) frozen as a partial bar."""
    daily = _daily(130, last)
    bs.put_bars(sym, "D", daily, date_tf=True)
    for tf in TFS:
        rows = [dict(p) for p in _resample(tf, daily)]
        for i in spoil:
            rows[i].update(h=rows[i]["h"] + 1, l=rows[i]["l"] - 1, v=rows[i]["v"] + 7)
        rows[-1].update(c=rows[-1]["l"], v=rows[-1]["v"] + 7)
        for i in recent:
            rows[i].update(h=rows[i]["o"] + 0.25, c=rows[i]["o"], v=rows[i]["v"] // 3)
        bs.put_bars(sym, tf, rows, date_tf=True)
    return daily


@pytest.fixture
def quiet_provider(monkeypatch, clock):  # noqa: F811
    """/api/bars' revalidation finds no new bar (the series ended), on the morning after the build (Thursday 06:00 ET)."""
    for name in ("_recent_daily_iso", "_delta_weekly", "_delta_monthly", "_delta_daily"):
        monkeypatch.setattr(bf, name, lambda *a, **k: [])
    clock(2026, 11, 19, 6, 0)


def _answer(sym, tf):
    """What /api/bars answers (`_get_bars_inner`, the serve path itself)."""
    for p in (f"bars_{sym}_",):
        bf.cache.delete_prefix(p)
    return _rows(json.loads(bf._get_bars_inner(sym, tf, 600).body)["bars"])


def test_E11_a_series_that_ended_daily_plus_exceptions_is_the_servers_answer(r2, store, quiet_provider):  # noqa: F811
    _seed_ended("ENDW", NOV04)
    _seed_ended("ENDS", MON)
    _seed("AAA", spoil=_old)
    packs = _run(r2, ["AAA", "ENDS", "ENDW"])
    for tf in TFS:
        tr = packs[tf][1]
        assert tr["ended"] == {"ENDS": fmt._day_seconds(MON.isoformat()), "ENDW": fmt._day_seconds(NOV04.isoformat())}, tf
        for sym, last in (("ENDW", NOV04), ("ENDS", MON)):
            server = _answer(sym, tf)
            device = _device(sym, tf, packs)
            built = _rows(_resample(tf, fmt.read_served(_pack([sym]), sym)))
            assert server != built, "NON-VACUITY: the stored rows are not the daily resampled"
            assert max(server) == max(device) == max(built), "through the period of its last session"
            assert sorted(device) == sorted(server), (sym, tf)
            for t in server:                                 # field by field
                assert device[t] == server[t], (sym, tf, t)
            assert server[max(server)] != built[max(server)], "the period of its last session ships (it is stale)"
    assert "AAA" not in packs["W"][1]["ended"]


def test_E11_only_rows_the_serve_path_answers_unchanged_and_nothing_is_written(r2, store):  # noqa: F811
    _seed_ended("UNSET", NOV04, recent=(-3,))               # a completed week the serve path corrects from the daily
    _seed_ended("ENDW", NOV04)
    before = list(bs._conn().iterdump())
    st = _export(["ENDW", "UNSET"])
    assert st["why"].get("ended-unsettled") == 2 and st["ended"] == 2
    assert list(fmt.read_trailer(r2["wm-served/W.ffs"])["symbols"]) == ["ENDW"]
    assert list(bs._conn().iterdump()) == before and store == [], "no write, no background job"


def test_E11_never_a_ticker_the_delisted_branch_answers(r2, store, monkeypatch):  # noqa: F811
    from api.routers import bars as router
    _seed_ended("DEAD", NOV04)
    _seed_ended("ENDW", NOV04)
    real = router.serve_family
    monkeypatch.setattr(router, "serve_family", lambda t, **k: ("delisted", t) if t == "DEAD" else real(t, **k))
    _export(["DEAD", "ENDW"])
    tr = fmt.read_trailer(r2["wm-served/W.ffs"])
    assert list(tr["symbols"]) == ["ENDW"] and tr["ended"] == {"ENDW": fmt._day_seconds(NOV04.isoformat())}


def test_E11_a_worker_daily_that_moved_or_a_served_row_after_the_end_is_not_proven(r2, store):  # noqa: F811
    _seed_ended("MOVED", NOV04)
    _seed_ended("AHEAD", NOV04)
    _export(["AHEAD", "MOVED"])
    tails = wx._tails(lambda tf: r2[wm_served.KEY.format(tf=tf)], WED.isoformat())
    # after bars-api published: the worker's daily of MOVED holds one more session; bars-api's AHEAD a later period
    bs.put_bars("MOVED", "D", [{"t": "2026-11-05", "o": 1, "h": 2, "l": 1, "c": 2, "v": 3}], date_tf=True)
    dpack = _pack(["AHEAD", "MOVED"])
    got = wx.build(_manifest(), lambda: iter([dpack]), tails, frozenset())
    assert got["W"][1]["why"] == {"ok": 1, "ended-moved": 1}
    for tf in TFS:
        blob, ttr = tails[tf]
        cols = fmt.decode_symbol_fast(blob, ttr, "AHEAD")
        later = dict(cols, t=np.append(cols["t"][:-1], wx._label(tf, "2026-12-02")))   # (a period after its end's)
        rows, why = wx.exceptions("AHEAD", tf, fmt.decode_symbol_fast(dpack, fmt.read_trailer(dpack), "AHEAD"), later,
                                  wx._label(tf, WED.isoformat()), ended=fmt._day_seconds(NOV04.isoformat()))
        assert (rows, why) == (None, "ended-ahead"), tf
        assert wx.exceptions("AHEAD", tf, fmt.decode_symbol_fast(dpack, fmt.read_trailer(dpack), "AHEAD"), cols,
                             wx._label(tf, WED.isoformat()), ended=fmt._day_seconds(NOV04.isoformat()))[1] == "ok", "CONTROL"


@pytest.mark.parametrize("last,reason", [(WED, "short"), (NOV04, "ended:ended-unsettled")])
def test_E12_a_half_week_the_server_asks_for_first_is_in_no_pack(r2, store, clock, monkeypatch, last, reason):  # noqa: F811
    """10-28 had no trade, and HALF's week (and October) was stored after 10-27; GOOD's is whole."""
    bf._wm_asked.clear()
    days = [b for b in _daily(130, last) if b["t"] != "2026-10-28"]
    for sym, through in (("GOOD", "2026-10-31"), ("HALF", "2026-10-27")):
        bs.put_bars(sym, "D", days, date_tf=True)
        for tf, label in (("W", "2026-10-30"), ("M", "2026-10-01")):
            then = next(p for p in _resample(tf, [b for b in days if b["t"] <= through]) if p["t"] == label)
            bs.put_bars(sym, tf, [then if p["t"] == label else p for p in _resample(tf, days)], date_tf=True)
    monkeypatch.setenv("BARS_WM_TURN", "0")
    _export(["GOOD", "HALF"])
    assert all(set(fmt.read_trailer(r2[f"wm-served/{tf}.ffs"])["symbols"]) == {"GOOD", "HALF"} for tf in TFS), "what it was"
    monkeypatch.delenv("BARS_WM_TURN")
    before = list(bs._conn().iterdump())
    _export(["GOOD", "HALF"])
    left = json.loads(r2[wm_served.LEFT_KEY])
    for tf in TFS:
        assert set(fmt.read_trailer(r2[f"wm-served/{tf}.ffs"])["symbols"]) == {"GOOD"} and left[tf] == {"HALF": reason}, tf
    assert list(bs._conn().iterdump()) == before and store == [], "no write, no background job"
    for name in ("_recent_daily_iso", "_delta_weekly", "_delta_monthly", "_delta_daily"):
        monkeypatch.setattr(bf, name, lambda *a, **k: [])
    clock(2026, 11, 18, 21, 0)
    for sym in ("GOOD", "HALF"):
        for tf in TFS if last == WED else ("M",):           # (any week of a series that ended waits: `_is_cold_stale_weekly`)
            _answer(sym, tf)
            assert (bf.get_serve_layer() == "fetch") == (sym == "HALF"), (sym, tf, "the pack and /api/bars by one rule")


def test_E11_trading_again_drops_the_mark_at_the_next_build(r2, store):  # noqa: F811
    _seed_ended("RSME", MON)
    packs = _run(r2, ["RSME"])
    assert packs["W"][1]["ended"] == {"RSME": fmt._day_seconds(MON.isoformat())}
    for d in (date(2026, 11, 17), WED):                     # it printed again, through the session
        bs.put_bars("RSME", "D", [{"t": d.isoformat(), "o": 133, "h": 134, "l": 132, "c": 133.5, "v": 900}], date_tf=True)
    again = _run(r2, ["RSME"])
    assert again is not None
    for tf in TFS:
        assert "ended" not in fmt.read_trailer(r2[wm_served.KEY.format(tf=tf)]), tf
        assert "ended" not in again[tf][1] and "RSME" in again[tf][1]["symbols"], tf


def test_numpy_floats_are_the_packs_own():
    """int / scale is the same double in numpy as in the decoder the device's port follows."""
    x = np.arange(1, 5000) * 7919
    assert (x / 10000.0).tolist() == [int(i) / 10000.0 for i in x]
