"""EVERY MAIN TICKER'S W / M DEVICE COPY IS COUNTED (2026-12-21, the rail of api/services/ffseed_wm_exceptions.py `main`,
with the reasons of api/services/wm_served.py `LEFT_KEY`).

Build 20261219T1041Z: 125 of the main D pack's 3,585 tickers had no weekly device copy and 112 no monthly one (KO, PG,
XOM, IBM, JNJ, XLF ...), so every W / M switch on them was painted by the server (about 1 in 100 of all chart switches,
median 604 ms), and the build's only line counted main and ext tickers together, named twelve a reason and never
counted a ticker whose D copy is partial.

  M1 every ticker of the MAIN D pack is counted once a timeframe, with a copy or under its reason, EVERY name told: the
     build's own refusals, a partial D copy (`d-partial`), and for `not-served` the reason bars-api gave; an ext ticker
     is never counted
  M2 the main D pack is the one the manifest NAMES (its sha256), in whatever order the packs come; a manifest that names
     another pack counts nothing and says UNKNOWN (an ERROR), never a number about the wrong pack
  M3 the line: one `[ffseed] W/M main coverage` a timeframe and version with the count, the share and the names; an ERROR
     `[ffseed] W/M MAIN COVERAGE BELOW FLOOR` under FFSEED_WM_MAIN_FLOOR_PCT, only for the copy a current reader takes
  M4 bars-api says why (`wm-served/left-out.json`), before its packs and of the same session: the overlay's own rule, a
     row past the grain, a series that ended with a correction pending, a listing with no completed period; another
     session's file, or none, or one that cannot be read, is no reason (plain `not-served`); a failed write of it costs
     no pack
  M5 THE MANDATE: a series from before 1970, a listing of this month and a ticker with a recent split are each COUNTED
     AS HELD, and daily + exceptions is the server's answer for every completed period of each (W; M where a month has
     completed). A ticker counted as held whose device bars are not the server's would be the rail lying.
  M6 the count read from OUTSIDE (tools/ffseed_wm_parity.py `coverage`, from the published trailers alone) is the worker's
     own, ticker for ticker; and the tool reads the packs a current client reads (the manifest's `v2` entries over `tfs`)
All data synthetic.
"""
import hashlib
import json
import logging

import pytest

from api.services import bars_fetch as bf, bars_sqlite as bs, data_sync, ffseed, ffseed_format as fmt
from api.services import ffseed_wm_exceptions as wx, wm_served
from tests.test_bars_wm_from_live_daily import clock  # noqa: F401 -- fixture
from tests.test_ffseed_wm import WED, WED_YMD, _resample, store  # noqa: F401 -- fixture
from tests.test_ffseed_wm_exceptions import (  # noqa: F401 -- r2 is a fixture
    BUILD, NOV04, TFS, _daily, _device, _export, _manifest, _old, _pack, _rows, _seed, _seed_ended, _served, r2)

KEY = f"{ffseed.PREFIX}/latest.json"
LINE = "[ffseed] W/M main coverage"
BELOW = "[ffseed] W/M MAIN COVERAGE BELOW FLOOR"


def _lack(sym):
    """A stored W the server serves one week short of its daily (`server-lacks`; M is whole)."""
    _seed(sym)
    gone = int(_resample("W", _daily())[0]["t"].replace("-", ""))
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker=? AND tf='W' AND ts=?", (sym, gone))
    bs._conn().commit()


def _hole(sym, ymd=20261117):
    """A stored daily without one session of the period in progress: bars-api's overlay derives nothing (`daily-hole`)."""
    _seed(sym)
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker=? AND tf='D' AND ts=?", (sym, ymd))
    bs._conn().commit()


def _listed(monkeypatch, sym, ymd=20261109):
    """The provider's proof that `sym` was LISTED on `ymd` (bars_fetch._wm_listing_start: nothing traded before its first
    daily bar), which a pod holds a day or so after a listing. Without it the month of a listing reads `daily-hole`."""
    real = bf._wm_listing_start
    monkeypatch.setattr(bf, "_wm_listing_start", lambda t, tf=None: ymd if t == sym else real(t, tf))


def _build(r2, main, ext=(), *, served=None, manifest=None, order=None, **k):  # noqa: F811
    """bars-api publishes `served` (default: every ticker), the worker builds from the main and ext D packs."""
    _export(list(served if served is not None else [*main, *ext]))
    tails = wx._tails(lambda tf: r2[wm_served.KEY.format(tf=tf)], WED.isoformat())
    packs = [_pack(list(main))] + ([_pack(list(ext))] if ext else [])
    m = manifest(packs) if manifest else _manifest()
    left = wx._left_out(r2.get, WED.isoformat())
    return wx.build(m, lambda: iter(order(packs) if order else packs), tails, frozenset(), left=left, **k)


def test_M1_every_main_ticker_is_counted_once_and_named_under_its_reason(r2, store, monkeypatch):  # noqa: F811
    _seed("AAA", spoil=_old)
    _seed("BBB")
    _lack("LACK")
    _hole("HOLE")
    _seed("NOSRV")                                           # bars-api is never asked for it
    _seed("PART")                                            # its D copy is not its whole series
    _seed_ended("UNSET", NOV04, recent=(-3,))                # ended, a completed week the serve path would correct
    _seed("EXTA", spoil=_old)
    _lack("EXTL")
    main = ["AAA", "BBB", "HOLE", "LACK", "NOSRV", "PART", "UNSET"]
    real = fmt.whole_symbols
    monkeypatch.setattr(fmt, "whole_symbols", lambda tr: real(tr) - {"PART"})
    got = _build(r2, main, ["EXTA", "EXTL"], served=[s for s in main if s != "NOSRV"] + ["EXTA", "EXTL"])
    w, m = got["W"][1], got["M"][1]
    assert w["main"] == {"of": 7, "have": 2, "without": {
        "d-partial": ["PART"], "not-served": ["NOSRV"], "not-served:ended:ended-unsettled": ["UNSET"],
        "not-served:overlay-daily-hole": ["HOLE"], "server-lacks": ["LACK"]}}
    assert m["main"]["of"] == 7 and m["main"]["have"] == 3 and "server-lacks" not in m["main"]["without"], "M holds LACK"
    for st in (w, m):
        c = st["main"]
        named = [s for v in c["without"].values() for s in v]
        assert c["of"] == c["have"] + len(named) and len(set(named)) == len(named), "once each"
        assert not {"EXTA", "EXTL"} & set(named), "an ext ticker is never counted"
    # what the build said before is unchanged: every WHOLE ticker of both packs, the build's own reasons
    assert w["tickers"] == 8 and w["why"] == {"ok": 3, "server-lacks": 2, "not-served": 3}
    assert set(fmt.read_trailer(got["W"][0])["symbols"]) == {"AAA", "BBB", "EXTA"}, "CONTROL: the account matches the pack"


def test_M2_the_main_pack_is_the_one_the_manifest_names(r2, store, caplog):  # noqa: F811
    _seed("AAA", spoil=_old)
    _lack("LACK")
    _seed("EXTA")
    named = lambda packs: _manifest(tfs={"D": {"key": "x", "sha256": hashlib.sha256(packs[0]).hexdigest()}})   # noqa: E731
    want = {"of": 2, "have": 1, "without": {"server-lacks": ["LACK"]}}
    assert _build(r2, ["AAA", "LACK"], ["EXTA"], manifest=named)["W"][1]["main"] == want
    # the ext pack first (the main one read second): still the named one
    assert _build(r2, ["AAA", "LACK"], ["EXTA"], manifest=named, order=lambda p: p[::-1])["W"][1]["main"] == want
    # version 2 beside version 1: the manifest's `v2` entry names the pack a version 2 build reads
    v2 = lambda packs: _manifest(tfs={"D": {"key": "x", "sha256": "0" * 64}},   # noqa: E731
                                 v2={"tfs": {"D": {"key": "y", "sha256": hashlib.sha256(packs[0]).hexdigest()}}})
    assert _build(r2, ["AAA", "LACK"], ["EXTA"], manifest=v2)["W"][1]["main"] == want
    # the manifest names a pack that was not read: nothing is counted, and the line says so
    other = lambda packs: _manifest(tfs={"D": {"key": "x", "sha256": "0" * 64}})   # noqa: E731
    st = _build(r2, ["AAA", "LACK"], ["EXTA"], manifest=other)["W"][1]
    assert st["main"] == {"of": 0, "have": 0, "without": {}} and st["tickers"] == 3
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        assert wx.main_coverage(_manifest(), "W", "v2", st) is None
    assert [r.levelno for r in caplog.records] == [logging.ERROR] and "UNKNOWN" in caplog.records[0].getMessage()


def _lines(caplog, head):
    return [r for r in caplog.records if r.getMessage().startswith(head)]


def test_M3_the_line_and_the_floor(r2, store, monkeypatch, caplog):  # noqa: F811
    _seed("AAA", spoil=_old)
    _seed("BBB")
    _lack("LACK")
    names = ["AAA", "BBB", "LACK"]
    _export(names)
    m = _manifest(universe={"count": 5, "ext": 0})
    dpack = _pack(names)

    def publish():
        r2[KEY] = json.dumps(m).encode()
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            out = wx.after_publish(m, lambda: iter([dpack]))
        assert set(out["tfs"]) == {"D", "W", "M"}, "CONTROL: published"
        return {(r.getMessage().split(" tf=")[1][:1], r.getMessage().split(" tf=")[1].split(":")[0][2:]): r
                for r in _lines(caplog, LINE)}

    said = publish()                                          # DUAL-PUBLISH (the default): a line for each version
    assert set(said) == {(tf, v) for tf in TFS for v in ("v1", "v2")}
    msg = said[("W", "v2")].getMessage()
    assert msg == (f"{LINE} build={BUILD} tf=W v2: 2 of 3 main tickers have a device copy (66.67%), 1 without; main "
                   'universe 5, 2 of it with no D copy: {"server-lacks": ["LACK"]}')
    assert said[("M", "v2")].getMessage().split(": ", 1)[1].startswith("3 of 3 main tickers have a device copy (100.00%), 0")
    assert all(r.levelno == logging.WARNING for r in said.values())
    below = _lines(caplog, BELOW)
    assert [r.levelno for r in below] == [logging.ERROR], "W alone is under the floor, and only its version 2 copy is judged"
    assert f"build={BUILD} tf=W v2: 66.67% < 97.00% (1 of 3 main" in below[0].getMessage()
    assert below[0].getMessage().endswith('{"server-lacks": 1}')
    monkeypatch.setenv("FFSEED_WM_MAIN_FLOOR_PCT", "60")      # the floor is the switch's
    publish()
    assert _lines(caplog, BELOW) == []
    monkeypatch.setenv("FFSEED_WM_MAIN_FLOOR_PCT", "0")       # off
    publish()
    assert _lines(caplog, BELOW) == []
    monkeypatch.setenv("FFSEED_WM_MAIN_FLOOR_PCT", "not a number")
    assert wx.main_floor_pct() == wx.MAIN_FLOOR_PCT == 97.0
    monkeypatch.delenv("FFSEED_WM_MAIN_FLOOR_PCT")
    monkeypatch.setenv("FFSEED_V1", "0")                      # version 1 retired: the one copy is judged
    said = publish()
    assert set(said) == {(tf, "v2") for tf in TFS} and len(_lines(caplog, BELOW)) == 1
    # a count that fails costs no pack: the build is published with W and M all the same, and the failure is said
    monkeypatch.setattr(wx, "main_coverage", lambda *a, **k: 1 / 0)
    said = publish()                                          # (it asserts W and M are in the manifest)
    assert set(said) == {(tf, "v2") for tf in TFS}
    assert all(r.levelno == logging.ERROR and "the count failed" in r.getMessage() for r in said.values())


def test_M4_bars_api_says_why_before_its_packs(r2, store, monkeypatch):  # noqa: F811
    _seed("AAA", spoil=_old)
    _hole("HOLE")
    _seed("NEW", daily=_daily(8))                             # listed this month: no completed month yet
    _seed("NEWER", daily=_daily(8))                           # ...and one whose listing the pod has not proven yet
    _listed(monkeypatch, "NEW")
    _seed_ended("UNSET", NOV04, recent=(-3,))
    # (under a dollar: from a dollar up such a row is packed at the grain since 2026-12-29, ffseed_format.at_grain)
    _seed("GRAIN", daily=[{**b, **dict.fromkeys("ohlc", 0.53)} for b in _daily()])
    row = bs.get_bars("GRAIN", "W", 600)[2]
    bs._conn().execute("UPDATE ohlcv SET h=? WHERE ticker='GRAIN' AND tf='W' AND ts=?", (float(row[2]) + 0.000001, row[0]))
    bs._conn().commit()
    order = []
    real = data_sync.put_bytes
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, t: order.append(k) or real(k, b, t))
    names = ["AAA", "GRAIN", "HOLE", "NEW", "NEWER", "UNSET"]
    st = _export(names)
    apart = [wm_served.APART_KEY.format(tf=tf) for tf in TFS]  # (2026-12-30: the rows of those left out for a hole)
    assert order == [wm_served.ENDS_KEY, wm_served.LEFT_KEY, *apart, "wm-served/W.ffs", "wm-served/M.ffs"], "the reasons first"
    said = json.loads(r2[wm_served.LEFT_KEY])
    assert said == {"asof": WED.isoformat(),
                    "W": {"GRAIN": "error-OffGrainError", "HOLE": "overlay-daily-hole", "UNSET": "ended:ended-unsettled"},
                    "M": {"HOLE": "overlay-daily-hole", "NEW": "no-completed", "NEWER": "overlay-daily-hole",
                          "UNSET": "ended:ended-unsettled"}}
    for tf in TFS:                                            # every ticker asked is in the pack or has a reason, never both
        held = set(fmt.read_trailer(r2[wm_served.KEY.format(tf=tf)])["symbols"])
        assert held | set(said[tf]) == set(names) and not held & set(said[tf]), tf
        assert st[tf]["left"] == len(said[tf]) and st[tf]["symbols"] == len(held)
    assert st["why"]["no-completed"] == 1
    # the worker reads only the reasons of ITS session, and a file it cannot read is no reason
    assert wx._left_out(r2.get, WED.isoformat()) == {tf: said[tf] for tf in TFS}
    assert wx._left_out(r2.get, "2026-11-17") == {}
    assert wx._left_out({}.get, WED.isoformat()) == {}
    assert wx._left_out({wm_served.LEFT_KEY: b"{not json"}.get, WED.isoformat()) == {}
    assert wx._left_out({wm_served.LEFT_KEY: b'{"asof":"2026-11-18","W":7}'}.get, WED.isoformat()) == {}
    # ...and names them beside `not-served`; with no file they are plain `not-served`
    tails = wx._tails(lambda tf: r2[wm_served.KEY.format(tf=tf)], WED.isoformat())
    dpack = _pack(names)
    go = lambda left: wx.build(_manifest(), lambda: iter([dpack]), tails, frozenset(), left=left)["M"][1]["main"]   # noqa: E731
    assert go(wx._left_out(r2.get, WED.isoformat()))["without"] == {
        "not-served:ended:ended-unsettled": ["UNSET"], "not-served:no-completed": ["NEW"],
        "not-served:overlay-daily-hole": ["HOLE", "NEWER"]}
    assert go(None)["without"] == {"not-served": ["HOLE", "NEW", "NEWER", "UNSET"]}
    # a reasons file that cannot be written costs no pack
    for fail in (lambda k, b, t: False, lambda k, b, t: 1 / 0):
        r2.clear()
        monkeypatch.setattr(data_sync, "put_bytes",
                            lambda k, b, t, f=fail: f(k, b, t) if k == wm_served.LEFT_KEY else real(k, b, t))
        _export(names)
        assert set(r2) == {wm_served.ENDS_KEY, *apart, "wm-served/W.ffs", "wm-served/M.ffs"}
        assert "AAA" in fmt.read_trailer(r2["wm-served/W.ffs"])["symbols"]


def test_M5_before_1970_a_new_listing_and_a_split_are_held_and_equal_the_server(r2, store, monkeypatch):  # noqa: F811
    monkeypatch.setattr(ffseed, "WM_TAIL_READ", 8)            # (the old rows come from the worker's history, as in production)
    monkeypatch.setenv("FFSEED_V1", "0")
    deep = _daily(14600)                                      # every session since 1969
    assert deep[0]["t"] < "1970"
    _seed("OLD", daily=deep, spoil=_old)                      # KO / IBM: a series from before 1970
    _seed("NEW", daily=_daily(8))                             # listed nine days ago
    _listed(monkeypatch, "NEW")
    _seed("SPLIT", spoil=lambda tf, i, p: i == 0 and p.update({c: p[c] * 2 for c in "ohlc"}))   # MNST: one old vendor bar
    names = ["NEW", "OLD", "SPLIT"]
    monkeypatch.setattr(ffseed, "wm_recent_splits", lambda asof, rows=None: frozenset(["SPLIT"]))
    _export(names)
    m = _manifest()
    r2[KEY] = json.dumps(m).encode()
    dpack = _pack(names)
    out = wx.after_publish(m, lambda: iter([dpack]))
    packs = {tf: (r2[out["tfs"][tf]["key"]], fmt.read_trailer(r2[out["tfs"][tf]["key"]])) for tf in TFS}
    tails = wx._tails(lambda tf: r2[wm_served.KEY.format(tf=tf)], WED.isoformat())
    acct = wx.build(m, lambda: iter([dpack]), tails, frozenset(["SPLIT"]), left=wx._left_out(r2.get, WED.isoformat()))
    assert acct["W"][1]["main"] == {"of": 3, "have": 3, "without": {}}
    assert acct["M"][1]["main"] == {"of": 3, "have": 2, "without": {"not-served:no-completed": ["NEW"]}}
    seen = 0
    for tf in TFS:
        now_in = bf._wm_key_of(tf, WED_YMD)
        done = lambda rows: {t: r for t, r in rows.items() if int(t.replace("-", "")) < now_in}   # noqa: E731
        for sym in names:
            held = sym in packs[tf][1]["symbols"]
            assert held == (sym not in [s for v in acct[tf][1]["main"]["without"].values() for s in v]), (sym, tf)
            if not held:
                continue
            want = done(_rows(ffseed.wm_store_read(sym, tf, 60000, WED_YMD, recent=frozenset())[0]))   # every served row
            assert want and done(_device(sym, tf, packs)) == want, (sym, tf)
            seen += 1
            if sym == "OLD":
                assert min(want) < "1970", "NON-VACUITY: the server serves rows before 1970"
            if sym == "SPLIT":
                assert want != done(_rows(_resample(tf, fmt.read_served(dpack, sym)))), "NON-VACUITY: a bar ships"
            if sym == "NEW":
                assert tf == "W" and len(want) == 1, "its one completed week"
    assert seen == 5


def test_M6_the_count_from_outside_is_the_workers(r2, store, monkeypatch):  # noqa: F811
    from tools import ffseed_wm_parity as parity
    _seed("AAA", spoil=_old)
    _seed("BBB")
    _lack("LACK")
    _hole("HOLE")
    _seed("PART")
    _seed("EXTA")
    main = ["AAA", "BBB", "HOLE", "LACK", "PART"]
    real = fmt.whole_symbols
    monkeypatch.setattr(fmt, "whole_symbols", lambda tr: real(tr) - {"PART"})
    got = _build(r2, main, ["EXTA"])
    dtr = fmt.read_trailer(_pack(main))
    dtr["partial"] = ["PART"]                                 # (as the trailer of a pack that marked it says)
    out = parity.coverage(dtr, {tf: fmt.read_trailer(got[tf][0]) for tf in TFS})
    for tf in TFS:
        c = got[tf][1]["main"]
        assert out[tf] == {"of": c["of"], "have": c["have"], "without": sorted(s for v in c["without"].values() for s in v)}
    assert out["W"]["without"] == ["HOLE", "LACK", "PART"] and out["M"]["without"] == ["HOLE", "PART"], "NON-VACUITY"
    # a D pack that does not say `whole` holds no whole copy at all
    assert parity.coverage({**dtr, "whole": False}, {"W": fmt.read_trailer(got["W"][0])})["W"]["have"] == 0
    # the packs a current client reads
    m = {"tfs": {"D": {"url": "d1"}, "W": {"url": "w1"}, "5": {"url": "f"}}, "v2": {"tfs": {"D": {"url": "d2"}}}}
    assert parity.reader_view(m) == {"D": {"url": "d2"}, "W": {"url": "w1"}, "5": {"url": "f"}}
    assert parity.reader_view({"tfs": {"D": {"url": "d1"}}, "v2": "x"}) == {"D": {"url": "d1"}}
