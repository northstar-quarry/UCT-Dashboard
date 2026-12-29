"""The weeks and months of the names bars-api's evening export leaves out (2026-12-30, FFSEED_WM_LEFT_OUT): bars-api states the rows
/api/bars answers of them in a second pack (api/services/wm_served.py), the worker proves them against its D pack
(api/services/ffseed_wm_left_out.py).

  X1 the rows of the second pack are /api/bars' own answer (`_get_bars_inner` itself, field by field), whatever the reason
  X2 they are read: nothing is written, no job begins, no provider is asked
  X3 only for a reason that leaves the completed periods alone
  X4 whatever goes wrong with them, the two packs and the reasons are the same bytes
  X5 they are out before the packs a reader waits for
  X6 a series longer than the page's first read: the same rows at the deepest a view asks, or it is left out and named
  P1 the candle of the period in progress: the daily's own, or the name stays out, counted by what the server has instead
  P2 another price scale   P3 a period the server lacks   P4 a series that ended, a daily of another day
  P5 older periods are the worker's own
  B1 only "1" changes a pack; dry says what it would add, name by name
  B2 through the export and the build, a device draws what /api/bars answers
  B3 without a second pack of the session everything is as it was
  B4 a name the export states rows of is never taken from here   B5 a recent split, a row without its history
  B6 both versions of the packs, and a step begun again          B7 an error costs nothing else
All data synthetic.
"""
import json
from datetime import timedelta

import pytest

from api.services import bars_fetch as bf, bars_sqlite as bs, data_sync, ffseed, ffseed_format as fmt
from api.services import ffseed_wm_exceptions as wx, ffseed_wm_left_out as lw, wm_served
from tests.test_bars_wm_from_live_daily import clock  # noqa: F401 -- fixture
from tests.test_ffseed_wm import WED, _resample, _sessions_through, store  # noqa: F401 -- fixture
from tests.test_ffseed_wm_exceptions import (BUILD, MON, NOV04, TFS, _daily, _device, _export, _manifest, _old,  # noqa: F401
                                             _pack, _rows, _run, _seed, _seed_ended, quiet_provider, r2)

ENV = lw.ENV


@pytest.fixture
def page(quiet_provider, monkeypatch):  # noqa: F811
    """`/api/bars` with nothing new behind it: (sym, tf) -> the bars it answers."""
    for name in ("_fetch_weekly", "_fetch_monthly", "_fetch_daily"):
        monkeypatch.setattr(bf, name, lambda *a, **k: [])

    def ask(sym, tf, bars=600):
        bf.cache.delete_prefix(f"bars_{sym}_")
        return json.loads(bf._get_bars_inner(sym, tf, bars).body)["bars"]
    return ask


def _thin(sym, spoil=_old, daily=None, gone=20261117):
    """A name without a trade on Tuesday, in the week and the month of the session: a hole in the daily."""
    daily = _seed(sym, daily=daily, spoil=spoil)
    bs.delete_rows(sym, "D", [gone])
    return [b for b in daily if b["t"] != wx._iso(gone)]


def _put(sym, tf, *rows):
    bs.put_bars(sym, tf, [dict(b) for b in rows], date_tf=True)


def _second(r2, tf):  # noqa: F811
    data = r2[wm_served.APART_KEY.format(tf=tf)]
    return data, fmt.read_trailer(data)


def _all_the_reasons():
    """A name for each reason whose rows are stated: {name: the reason}."""
    _thin("HOLE")
    # ... and with a completed week and month frozen as their first days, which the answer corrects from the daily
    _thin("FROZEN", spoil=lambda tf, i, p: p["t"] in ("2026-11-13", "2026-10-01") and p.update(
        c=p["o"], h=p["o"] + 0.25, v=p["v"] // 3))
    _seed_ended("UNSET", NOV04, recent=(-3,))
    for sym, k in (("RANGE", {"h": 9}), ("SHARES", {"c": -0.5, "v": 9}), ("LATER", None)):
        daily = _seed(sym, spoil=_old)
        for tf, after in (("W", "2026-11-27"), ("M", "2026-12-01")):
            last = _resample(tf, daily)[-1]
            _put(sym, tf, {**last, "t": after} if k is None else {**last, **{x: last[x] + n for x, n in k.items()}})
    return {"HOLE": "overlay-daily-hole", "FROZEN": "overlay-daily-hole", "UNSET": "ended:ended-unsettled",
            "RANGE": "overlay-ahead-range", "SHARES": "overlay-ahead-volume", "LATER": "overlay-tail-period"}


# ---- bars-api's side
@pytest.mark.parametrize("source", ["stored", "d"])
def test_X1_the_rows_are_the_answer_of_api_bars_itself(r2, page, monkeypatch, source):  # noqa: F811
    monkeypatch.setenv("BARS_WM_SOURCE", source)
    why = _all_the_reasons()
    _seed("AAA", spoil=_old)
    st = _export(["AAA", *why])
    assert {k: v for k, v in json.loads(r2[wm_served.LEFT_KEY]).items() if k != "asof"} == {tf: why for tf in TFS}
    rev = {(s, tf): wm_served.history_rev(s, tf, []) for s in why for tf in TFS}
    for tf in TFS:
        data, tr = _second(r2, tf)
        assert set(tr["symbols"]) == set(why) and tr["asof"] == WED.isoformat() and tr["tf"] == tf
        assert tr["ended"] == {"UNSET": fmt._day_seconds(NOV04.isoformat())}
        assert tr["series_from"] == {s: rev[s, tf] for s in why}
        assert st["apart"][tf] == {"symbols": len(why), "bytes": len(data)}
        corrected = set()
        for s in why:
            stored = _rows(bf._fmt_sqlite_bars(bf.read_newest(s, tf, 600), tf, s))
            told = _rows(fmt.read_served(data, s))
            corrected |= {s} if told != stored else set()
            assert told == _rows(page(s, tf)), (s, tf)
        assert corrected >= {"FROZEN", "UNSET"} and (len(corrected) > 2) == (source == "d"), "NON-VACUITY"
    assert st["apart"]["tried"] == 2 * len(why) and st["apart"]["why"] == {} and st["apart"]["secs"] >= 0


def test_X2_nothing_is_written_and_nobody_asked(r2, store, monkeypatch):  # noqa: F811
    why = _all_the_reasons()
    for name in ("_fetch_weekly", "_fetch_monthly", "_fetch_daily", "_delta_weekly", "_delta_monthly", "_delta_daily",
                 "_recent_daily_iso"):
        monkeypatch.setattr(bf, name, lambda *a, _n=name, **k: pytest.fail(_n))
    before = list(bs._conn().iterdump())
    monkeypatch.setattr(ffseed, "WM_TAIL_READ", 10)          # (both depths are read)
    assert _export(list(why))["apart"]["W"]["symbols"] == len(why)
    assert list(bs._conn().iterdump()) == before and store == [], "no write, no background job"


def test_X3_only_where_the_completed_periods_are_not_in_doubt(r2, monkeypatch):  # noqa: F811
    _thin("HOLE")
    said = {*(f"overlay-{x}" for x in ffseed.OVERLAY_REASONS), "ended-unsettled", "basis-unknown", "stale-tail", "daily-behind",
            "moved", "pre-1970", "no-completed", None}
    taken = set()
    for why in said:
        def served(sym, tf, ymd, recent, n, why=why):
            if why:
                n[why] = n.get(why, 0) + 1
        monkeypatch.setattr(wm_served, "served", served)
        st = _export(["HOLE"])
        assert ("HOLE" in _second(r2, "W")[1]["symbols"]) == (st["apart"]["tried"] == 2)
        taken |= {why} if st["apart"]["tried"] else set()
    assert taken == {"overlay-daily-hole", "overlay-no-period", "overlay-tail-period", "overlay-ahead-range",
                     "overlay-ahead-volume", "ended-unsettled"}
    monkeypatch.undo()
    # no rows, a row before 1970, a history that moved while it was read
    assert wm_served.answered("NOBODY", "W") == (None, "no-rows") and wm_served.answered("HOLE", "W")[0]
    _seed("OLDER", [{**b, "t": f"1969-{b['t'][5:]}"} for b in _daily(30)])
    assert wm_served.answered("OLDER", "W") == (None, "pre-1970")
    revs = iter((7, 8, 7, 7, None, None))
    monkeypatch.setattr(wm_served, "history_rev", lambda *a: next(revs))
    assert wm_served.answered("HOLE", "W") == (None, "moved")
    assert wm_served.answered("HOLE", "W")[1] == 7, "CONTROL"
    assert wm_served.answered("HOLE", "W") == (None, "moved"), "a history nobody can state"


@pytest.mark.parametrize("broken", ["answered", "finish", "put", "refused"])
def test_X4_whatever_goes_wrong_costs_the_packs_nothing(r2, monkeypatch, broken, caplog):  # noqa: F811
    _thin("HOLE")
    _seed("AAA", spoil=_old)
    _export(["AAA", "HOLE"])
    want = {k: v for k, v in r2.items() if ".left-out.ffs" not in k}
    r2.clear()
    put = data_sync.put_bytes
    if broken == "answered":
        monkeypatch.setattr(wm_served, "answered", lambda *a: 1 / 0)
    elif broken == "finish":
        monkeypatch.setattr(wm_served, "_add_apart", lambda pb, *a: setattr(pb, "finish", lambda: 1 / 0))
    else:
        monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, t: put(k, b, t) if ".left-out.ffs" not in k
                            else False if broken == "refused" else 1 / 0)
    with caplog.at_level("WARNING"):
        st = _export(["AAA", "HOLE"])
    assert {k: v for k, v in r2.items() if ".left-out.ffs" not in k} == want and st["failed"] == 0
    if broken == "answered":
        assert st["apart"]["why"] == {"error-ZeroDivisionError": {"n": 2, "names": ["HOLE W", "HOLE M"]}}
    else:
        assert {st["apart"][tf]["error"] for tf in TFS} == {"upload failed" if broken == "refused" else "ZeroDivisionError"}
    assert '"apart": {' in caplog.text, "the evening's line says it"


def test_X5_they_are_out_before_the_packs_a_reader_waits_for(r2, monkeypatch):  # noqa: F811
    _thin("HOLE")
    _seed("AAA", spoil=_old)
    keys = []
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, t: keys.append(k) or True)
    _export(["AAA", "HOLE"])
    assert keys == ["wm-served/left-out.json", "wm-served/W.left-out.ffs", "wm-served/M.left-out.ffs", "wm-served/W.ffs",
                    "wm-served/M.ffs"]


def test_X6_a_longer_series_is_read_at_both_depths(r2, page, monkeypatch, caplog):  # noqa: F811
    for s in ("HOLE", "ALSO"):
        _thin(s)
    monkeypatch.setattr(ffseed, "WM_TAIL_READ", 5)
    real, asked = wm_served._answer, []

    def answer(sym, tf, n):
        asked.append((sym, tf, n))
        rows = real(sym, tf, n)
        assert _rows(rows) == _rows(page(sym, tf, n)), "the page's own answer at that depth"
        if (sym, n) == ("ALSO", 4000):                       # (cleaned another way when the older rows are seen too)
            rows[-3] = {**rows[-3], "h": rows[-3]["h"] + 1}
        return rows
    monkeypatch.setattr(wm_served, "_answer", answer)
    monkeypatch.setattr(wm_served, "APART_NAMED", 1)
    with caplog.at_level("WARNING"):
        st = _export(["ALSO", "HOLE"])
    assert asked == [(s, tf, n) for s in ("ALSO", "HOLE") for tf in TFS for n in (5, {"W": 4000, "M": 1200}[tf])]
    assert [set(_second(r2, tf)[1]["symbols"]) for tf in TFS] == [{"HOLE"}, {"ALSO", "HOLE"}]
    assert st["apart"]["why"] == {"depth": {"n": 1, "names": ["ALSO W"]}} and "ALSO W" in caplog.text
    assert len(fmt.read_served(_second(r2, "W")[0], "HOLE")) == 5
    asked.clear()
    monkeypatch.setattr(ffseed, "WM_TAIL_READ", 600)
    assert _export(["ALSO"])["apart"]["why"] == {} and asked == [("ALSO", tf, 600) for tf in TFS], "all of it is in one read"


# ---- the proof
def _cols(sym, tf, rows):
    pb = fmt.PackBuilder(tf, asof=WED.isoformat(), build=BUILD, depth=600)
    pb.add_served(sym, rows)
    data = pb.finish()
    return fmt.decode_symbol_fast(data, fmt.read_trailer(data), sym)


def _proven(sym, tf, rows, **k):
    d = _pack([sym])
    return lw.proven(sym, tf, fmt.decode_symbol_fast(d, fmt.read_trailer(d), sym), _cols(sym, tf, rows), WED.isoformat(), **k)


def test_P1_the_candle_of_the_period_in_progress(r2):  # noqa: F811
    daily = _thin("HOLE")
    for tf in TFS:
        rows = _resample(tf, daily)
        assert _proven("HOLE", tf, rows)[1] == "ok"
        for k in "ohlc":                                      # (a hair, where the bar stays a valid one)
            off = [*rows[:-1], {**rows[-1], k: rows[-1][k] + (0.01 if k in "oh" else -0.01)}]
            assert _proven("HOLE", tf, off) == (None, "running"), (tf, k)
        got, why = _proven("HOLE", tf, [*rows[:-1], {**rows[-1], "v": rows[-1]["v"] + 9}])
        assert why == "ok" and [b["t"] for b in got] == [rows[-2]["t"]], "never shipped: the newest completed one is the proof"
        inside = [b for b in daily if ffseed.wm_key_of(tf, int(b["t"].replace("-", ""))) == int(rows[-1]["t"].replace("-", ""))]
        assert len(inside) == (2 if tf == "W" else 12)
        for n in range(1, len(inside)):                       # the server's row as an earlier day left it
            then = _resample(tf, inside[:n])[-1]
            assert _proven("HOLE", tf, [*rows[:-1], then]) == (None, "running-behind"), (tf, n)
            assert _proven("HOLE", tf, [*rows[:-1], {**then, "l": then["l"] - 0.01}]) == (None, "running"), (tf, n)
        assert _proven("HOLE", tf, rows[:-1]) == (None, "running-absent")
        later = {**rows[-1], "t": "2026-11-27" if tf == "W" else "2026-12-01"}
        assert _proven("HOLE", tf, [*rows, later]) == (None, "ahead")


def test_P2_another_price_scale(r2):  # noqa: F811
    daily = _seed("SAN", _daily(200))
    rows = _resample("W", daily)

    def scaled(*at, k=0.5):
        return [{**b, **{x: round(b[x] * k, 4) for x in "ohlc"}} if i in at else b for i, b in enumerate(rows)]
    for at in ((10, 11, 12), (0, 1, 2), (-4, -3, -2)):
        at = [i % len(rows) for i in at]
        assert _proven("SAN", "W", scaled(*at)) == (None, "scale")
        assert _proven("SAN", "W", scaled(*at, k=1.03)) == (None, "scale")
    for at in ((10, 11), (10, 11, 13, 14, 16), ()):
        got, why = _proven("SAN", "W", scaled(*at))
        assert why == "ok" and [b["t"] for b in got] == [rows[i]["t"] for i in at or (-2,)]
    assert _proven("SAN", "W", scaled(10, 11, 12, k=1.01))[1] == "ok", "a dividend's worth: the server's candles"
    # a series that ended: its last period counts too
    daily = _seed("ENDW", _daily(130, NOV04))
    rows, end = _resample("W", daily), fmt._day_seconds(NOV04.isoformat())
    n = len(rows)
    assert _proven("ENDW", "W", scaled(n - 3, n - 2, n - 1), ended=end) == (None, "scale")
    assert _proven("ENDW", "W", scaled(n - 2, n - 1), ended=end)[1] == "ok"


def test_P3_a_period_the_server_lacks(r2):  # noqa: F811
    daily = _seed("MUSA", _daily(200))
    rows = _resample("M", daily)
    before = [{"t": wx._iso(ymd), "o": 15, "h": 16, "l": 14, "c": 15, "v": 5} for ymd in (20230101, 20230201, 20230301)]
    got, why = _proven("MUSA", "M", before + rows)
    assert why == "ok" and [b["t"] for b in got] == [b["t"] for b in before], "more months than the daily has: the server's word"
    assert _proven("MUSA", "M", before + rows[1:]) == (None, "server-lacks")
    assert _proven("MUSA", "M", [*rows[:-2], rows[-1]]) == (None, "server-lacks")
    assert _proven("MUSA", "M", rows[:-2]) == (None, "running-absent"), "a table months behind"


def test_P4_a_series_that_ended_and_a_daily_of_another_day(r2):  # noqa: F811
    for last, sym in ((NOV04, "ENDW"), (MON, "ENDS")):
        daily = _seed(sym, _daily(130, last))
        end = fmt._day_seconds(last.isoformat())
        for tf in TFS:
            rows = _resample(tf, daily)
            rows[-1] = {**rows[-1], "h": rows[-1]["h"] + 1}
            got, why = _proven(sym, tf, rows, ended=end)
            assert why == "ok" and [b["t"] for b in got] == [rows[-1]["t"]], "through the period of its last session"
            assert _proven(sym, tf, rows) == (None, "daily-behind"), "without the export's mark"
            assert _proven(sym, tf, rows, ended=end - 86400) == (None, "ended-moved")
        weeks = _resample("W", daily)
        later = {**weeks[-1], "t": wx._iso(ffseed.wm_key_of("W", int((last + timedelta(days=7)).strftime("%Y%m%d"))))}
        assert _proven(sym, "W", weeks + [later], ended=end) == (None, "ended-ahead")
    d = _pack(["ENDS"])
    cols = fmt.decode_symbol_fast(d, fmt.read_trailer(d), "ENDS")
    assert lw.proven("ENDS", "W", cols, _cols("ENDS", "W", _resample("W", _daily(130, MON))), "2026-11-13") == (None, "daily-ahead")


def test_P5_older_periods_are_the_workers_own(r2):  # noqa: F811
    full = _daily(400)
    _seed("DEEP", full[-130:], stored_from=full)
    whole = _resample("W", full)
    rows = whole[-40:]
    got, why = _proven("DEEP", "W", rows)
    assert why == "ok" and {b["t"] for b in whole[:-40]} <= {b["t"] for b in got}, "as far back as /api/bars-history goes"
    off = [{**b, **{x: round(b[x] * 1.5, 4) for x in "ohlc"}} if i == 0 else b for i, b in enumerate(rows)]
    assert _proven("DEEP", "W", off) == (None, "seam")
    # rows that go back as far as the worker's own are joined to nothing: their first period is the server's word
    rows = _resample("W", _seed("SAME", _daily(130)))
    rows[0] = {**rows[0], **{x: round(rows[0][x] * 1.5, 4) for x in "ohlc"}}
    got, why = _proven("SAME", "W", rows)
    assert why == "ok" and [b["t"] for b in got] == [rows[0]["t"]]


# ---- the build
def _lines(caplog):
    return [r.getMessage() for r in caplog.records if "[ffseed-wm-left-out]" in r.getMessage()]


def test_B1_only_1_changes_a_pack_and_dry_names_what_it_would_add(r2, monkeypatch, caplog):  # noqa: F811
    _seed("AAA", spoil=_old)
    for s in ("HOLE", "ALSO"):
        _thin(s)
    daily = _seed("RANGE")
    for tf in TFS:
        last = _resample(tf, daily)[-1]
        _put("RANGE", tf, {**last, "h": last["h"] + 9})
    last = _resample("W", _daily())[-1]
    _put("ALSO", "W", {**last, "v": last["v"] + 9})
    _seed("BASIS")
    real = ffseed.wm_store_read

    def read(sym, tf, *a, why=None, **k):
        if sym != "BASIS":
            return real(sym, tf, *a, why=why, **k)
        why["overlay-basis"] = why.get("overlay-basis", 0) + 1
        return [], 0, False
    monkeypatch.setattr(ffseed, "wm_store_read", read)
    names = ["AAA", "ALSO", "BASIS", "HOLE", "RANGE"]
    old = _run(r2, names)
    assert all(set(old[tf][1]["symbols"]) == {"AAA"} for tf in TFS), "CONTROL"
    for word in ("0", "", "dry", "on", "true", "2"):
        monkeypatch.setenv(ENV, word)
        caplog.clear()
        with caplog.at_level("WARNING"):
            got = _run(r2, names)
        assert {tf: got[tf][0] for tf in TFS} == {tf: old[tf][0] for tf in TFS}, word
        said = _lines(caplog)
        if word != "dry":
            assert said == [], word
            continue
        assert len(said) == 8 and said[0].startswith(f"[ffseed-wm-left-out] dry build={BUILD} tf=W: bars-api states 3; "
                                                     "2 would be added (")
        assert said[0].endswith(' bytes), 2 of them main, 1 with another volume in the period in progress; not: '
                                '{"running": 1, "unstated-overlay-basis": 1}')
        assert said[1:4] == ["[ffseed-wm-left-out] tf=W ok 1-2 of 2: ALSO HOLE",
                             "[ffseed-wm-left-out] tf=W running 1-1 of 1: RANGE",
                             "[ffseed-wm-left-out] tf=W unstated-overlay-basis 1-1 of 1: BASIS"]
    monkeypatch.setenv(ENV, "1")
    monkeypatch.setattr(lw, "LINE", 1)
    caplog.clear()
    with caplog.at_level("WARNING"):
        got = _run(r2, names)
    assert all(set(got[tf][1]["symbols"]) == {"AAA", "ALSO", "HOLE"} for tf in TFS)
    said = _lines(caplog)
    assert "tf=M: bars-api states 3; 2 added (" in said[5] and said[6:8] == [
        "[ffseed-wm-left-out] tf=M ok 1-1 of 2: ALSO", "[ffseed-wm-left-out] tf=M ok 2-2 of 2: HOLE"]
    assert "3 of 5 main tickers have a device copy" in caplog.text


def test_B2_a_device_draws_what_api_bars_answers(r2, page, monkeypatch):  # noqa: F811
    _seed("AAA", spoil=_old)
    why = _all_the_reasons()
    old = _run(r2, ["AAA", *why])
    monkeypatch.setenv(ENV, "1")
    packs = _run(r2, ["AAA", *why])
    for tf in TFS:
        data, tr = packs[tf]
        assert set(tr["symbols"]) == {"AAA", "HOLE", "FROZEN", "UNSET"}
        assert tr["ended"] == {"UNSET": fmt._day_seconds(NOV04.isoformat())}
        assert fmt.read_served(data, "AAA") == fmt.read_served(old[tf][0], "AAA")
        for s in ("HOLE", "FROZEN", "UNSET"):
            assert tr["series_from"][s] == wm_served.history_rev(s, tf, [])
            server, device = _rows(page(s, tf)), _device(s, tf, packs)
            built = _rows(_resample(tf, fmt.read_served(_pack([s]), s)))
            assert s == "FROZEN" or server != built, ("NON-VACUITY", s, tf)
            now_in = max(server)
            assert device.keys() == server.keys()
            assert {t for t in server if device[t] != server[t]} <= (set() if s == "UNSET" else {now_in}), (s, tf)
            assert device[now_in][:4] == server[now_in][:4]
            assert s == "UNSET" or now_in not in _rows(fmt.read_served(data, s))


@pytest.mark.parametrize("gone", ["absent", "of 2026-11-17", "error"])
def test_B3_without_a_second_pack_of_the_session_nothing_changes(r2, monkeypatch, gone, caplog):  # noqa: F811
    _seed("AAA", spoil=_old)
    _thin("HOLE")
    old = _run(r2, ["AAA", "HOLE"])
    monkeypatch.setenv(ENV, "1")
    get = r2.get

    def other(key):
        if ".left-out.ffs" not in key:
            return get(key)
        if gone == "absent":
            return None
        if gone == "error":
            raise OSError("no door")
        tf = key.split("/")[1][0]
        pb = fmt.PackBuilder(tf, asof="2026-11-17", build=BUILD, depth=600)
        pb.add_served("HOLE", _resample(tf, _daily()))
        return pb.finish()
    monkeypatch.setattr(data_sync, "get_bytes", other)
    with caplog.at_level("WARNING"):
        got = _run(r2, ["AAA", "HOLE"])
    assert {tf: got[tf][0] for tf in TFS} == {tf: old[tf][0] for tf in TFS}
    assert _lines(caplog) == [f"[ffseed-wm-left-out] {WED.isoformat()}: bars-api's {tf} rows of the names it left out are "
                              f"{'OSError' if gone == 'error' else gone}" for tf in TFS]


def _rest(r2, **packs):  # noqa: F811
    return lw.LeftOut(WED.isoformat(), "on", {tf: _second(r2, tf) for tf in TFS} | packs)


def test_B4_a_name_the_export_states_rows_of_is_never_taken_from_here(r2, monkeypatch):  # noqa: F811
    _seed("AAA", spoil=_old)
    _thin("HOLE")
    old = _run(r2, ["AAA", "HOLE"])
    packs = {}
    for tf in TFS:
        pb = fmt.PackBuilder(tf, asof=WED.isoformat(), build=BUILD, depth=600)
        pb.add_served("AAA", _resample(tf, _daily()))
        pb.mark_series_from("AAA", 9)
        packs[tf] = (pb.finish(), fmt.read_trailer(pb.finish()))
    monkeypatch.setenv(ENV, "1")
    monkeypatch.setattr(lw, "load", lambda *a: lw.LeftOut(WED.isoformat(), "on", packs))
    got = _run(r2, ["AAA", "HOLE"])
    assert {tf: got[tf][0] for tf in TFS} == {tf: old[tf][0] for tf in TFS}


def test_B5_a_recent_split_and_a_row_without_its_history_stay_out(r2, monkeypatch, caplog):  # noqa: F811
    _seed("AAA", spoil=_old)
    _thin("HOLE")
    monkeypatch.setenv(ENV, "1")
    assert "HOLE" in _run(r2, ["AAA", "HOLE"])["W"][1]["symbols"], "CONTROL: no split listed"
    real = ffseed.wm_recent_splits
    monkeypatch.setattr(ffseed, "wm_recent_splits", lambda asof, rows=None: frozenset({"HOLE"}))
    with caplog.at_level("WARNING"):
        assert "HOLE" not in _run(r2, ["AAA", "HOLE"])["W"][1]["symbols"]
    assert "tf=W split 1-1 of 1: HOLE" in caplog.text
    monkeypatch.setattr(ffseed, "wm_recent_splits", real)
    data, tr = _second(r2, "W")
    left = _rest(r2, W=(data, {k: v for k, v in tr.items() if k != "series_from"}))
    d = _pack(["HOLE"])
    assert left.take("W", "HOLE", fmt.decode_symbol_fast(d, fmt.read_trailer(d), "HOLE")) is None
    assert left.said["W"] == {"no-rev": ["HOLE"]}


def test_B6_both_versions_and_a_step_begun_again(r2, monkeypatch, tmp_path):  # noqa: F811
    _seed("AAA", spoil=_old)
    _thin("HOLE")
    _export(["AAA", "HOLE"])
    d, tails = _pack(["AAA", "HOLE"]), wx._tails(lambda tf: r2.get(wm_served.KEY.format(tf=tf)), WED.isoformat())
    built, replayed, left = [], [], _rest(r2)
    for _ in range(2):
        built.append(wx.build(_manifest(), lambda: iter([d]), tails, frozenset(), journal=str(tmp_path / "step"),
                              replayed=replayed, apart=left))
    assert [r["n"] for r in replayed] == [0, 2], "(AAA's two outcomes; HOLE has no row in the export, so no outcome)"
    for tf in TFS:
        assert built[0][tf][0] == built[1][tf][0] and set(fmt.read_trailer(built[1][tf][0])["symbols"]) == {"AAA", "HOLE"}
    assert left.said == {tf: {"ok": ["HOLE"]} for tf in TFS}, "each pass counts anew"
    asked, real = [], wx.build
    monkeypatch.setenv(ENV, "1")
    monkeypatch.setattr(ffseed, "dual_v1_enabled", lambda: True)
    monkeypatch.setattr(wx, "build", lambda *a, **k: asked.append(k.get("apart")) or real(*a, **k))
    assert "HOLE" in _run(r2, ["AAA", "HOLE"])["W"][1]["symbols"]
    assert len(asked) == 2 and None not in asked and asked[0] is asked[1]


def test_B7_an_error_costs_nothing_else(r2, monkeypatch, caplog):  # noqa: F811
    _seed("AAA", spoil=_old)
    _thin("HOLE")
    old = _run(r2, ["AAA", "HOLE"])
    whole = {tf: old[tf][0] for tf in TFS}
    monkeypatch.setenv(ENV, "1")
    for name in ("proven", "stepped"):
        real = getattr(lw, name)
        monkeypatch.setattr(lw, name, lambda *a, **k: 1 / 0)
        caplog.clear()
        with caplog.at_level("WARNING"):
            got = _run(r2, ["AAA", "HOLE"])
        assert {tf: got[tf][0] for tf in TFS} == whole and "tf=W error-ZeroDivisionError 1-1 of 1: HOLE" in caplog.text
        monkeypatch.setattr(lw, name, real)
    left = _rest(r2)
    left.said = None
    left.close(BUILD)                                         # (the lines alone cannot be written: nothing is raised)
