"""SERIES_FROM in the device packs (2026-12-09, FIX 2): a pack states the server's own `series_from` for a short copy read
from every stored row, through THE one authority the /api/bars full answer states it through (bars_fetch.series_from).

A device holds the whole series while its rows reach back to it, so the mark is a PROOF; each rule here is one way it
could be given falsely, or computed a second way.
  F1 the authority: a full fetch at least that deep recorded AND the store still starting at its recorded first row
  F2 the answer and the pack both go through it (the router's stamp and the build's default), never a second computation
  F3 the build names only a SHORT copy read from EVERY stored row, never clipped, with the authority's yes; 1m included;
     D names none; a proof that raises names nothing
  F4 the trailer names only symbols of the pack and refuses a malformed map; an older pack has no key
  F5 the delta carries the new pack's map and its proof refuses one that does not
"""
from datetime import date

import pytest

from api.services import bars_fetch, ffseed, ffseed_delta, ffseed_format as fmt
from tests.test_ffseed import _ALL, _eth_day, _fake_read, _trading_days
from tests.test_ffseed_delta import _days, _window

ASOF = date(2026, 11, 18)


def _table():
    days = _trading_days(date(2026, 11, 2), 13)
    assert days[-1] == ASOF
    return {("DEEP", "5"): [b for d in days for b in _eth_day(d, 5)],
            ("THIN", "5"): [b for b in _eth_day(ASOF, 5)],
            ("UNSTATED", "5"): [b for b in _eth_day(ASOF, 5)],
            ("THIN", "1"): [b for b in _eth_day(ASOF, 1)]}


def test_F1_the_authority_states_the_first_row_only_for_a_recorded_full_fetch_that_still_starts_there(monkeypatch):
    from api.services import bars_sqlite as bs, histfull_marker as hfm
    seen = []
    monkeypatch.setattr(bars_fetch, "_history_complete", lambda t, tf, bars=None: seen.append((t, tf, bars)) or bars <= 1152)
    monkeypatch.setattr(bs, "get_first_ts", lambda t, tf: 1_765_000_000)
    monkeypatch.setattr(hfm, "recorded_first", lambda t, tf: 1_765_000_000)
    assert bars_fetch.series_from("thin", "5", 1152) == 1_765_000_000
    assert seen[-1] == ("THIN", "5", 1152)
    assert bars_fetch.series_from("THIN", "5", 1153) is None                  # a shallower fetch: no claim
    monkeypatch.setattr(hfm, "recorded_first", lambda t, tf: 1_764_000_000)
    assert bars_fetch.series_from("THIN", "5", 1152) is None                  # the store no longer starts there
    monkeypatch.setattr(bs, "get_first_ts", lambda t, tf: (_ for _ in ()).throw(RuntimeError("db")))
    assert bars_fetch.series_from("THIN", "5", 1152) is None                  # unreadable: no claim, never raises


def test_F2_the_answer_and_the_pack_state_it_through_the_one_authority(monkeypatch):
    from api.routers import bars as br
    calls = []
    monkeypatch.setattr(bars_fetch, "series_from", lambda t, src, asked: calls.append((t, src, asked)) or 1_765_000_000)
    p = {"bars": [{"t": 1_765_000_000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]}
    br._stamp_series_from(p, "THIN", "5", "rth", 1152)
    assert p["series_from"] == 1_765_000_000 and calls[-1] == ("THIN", "5", 1152)
    # the build's default (no caller gate): the same function object, looked up when the pack is built
    import inspect
    src = inspect.getsource(ffseed.build_tf)
    assert "series_from = bars_fetch.series_from" in src
    assert "get_first_ts" not in src and "recorded_first" not in src and "_history_complete" not in src


def test_F3_the_build_names_a_short_copy_read_from_every_row_with_the_authoritys_yes():
    calls = []

    def proof(sym, tf, asked):
        calls.append((sym, tf, asked))
        return None if sym == "UNSTATED" else 1_763_000_000
    data, st = ffseed.build_tf("5", ["DEEP", "THIN", "UNSTATED"], ASOF, "B1", depth=300, read=_fake_read(_table()),
                               complete=_ALL, series_from=proof)
    tr = fmt.read_trailer(data)
    assert tr["series_from"] == {"THIN": 1_763_000_000} and st["series_from"] == 1
    assert ("DEEP", "5", 300) not in calls                                   # a copy at full depth is never asked
    assert ("THIN", "5", 300) in calls                                       # asked for the pack's own depth
    # 1m too (no rth_whole there)
    d1, s1 = ffseed.build_tf("1", ["THIN"], ASOF, "B1", depth=900, read=_fake_read(_table()), series_from=proof)
    assert fmt.read_trailer(d1)["series_from"] == {"THIN": 1_763_000_000} and s1["series_from"] == 1
    # no authority given with a caller's own gate: nothing named, the key absent (an older reader's pack)
    d2, s2 = ffseed.build_tf("5", ["THIN"], ASOF, "B1", depth=300, read=_fake_read(_table()), complete=_ALL)
    assert "series_from" not in fmt.read_trailer(d2) and s2["series_from"] == 0


def test_F3_a_read_that_stopped_before_the_stores_end_or_a_clipped_copy_names_nothing(monkeypatch):
    rows = _table()[("THIN", "5")]
    monkeypatch.setattr(ffseed, "seed_window_all", lambda *a, **k: (rows[-40:], False))
    data, st = ffseed.build_tf("5", ["THIN"], ASOF, "B1", depth=300, read=_fake_read(_table()), complete=_ALL,
                               series_from=lambda s, t, n: 1)
    assert "series_from" not in fmt.read_trailer(data) and st["series_from"] == 0 and st["symbols"] == 1
    monkeypatch.setattr(ffseed, "seed_window_all", lambda *a, **k: (rows[-40:], True))
    monkeypatch.setattr(ffseed, "clip_before_floor", lambda bars, tf, *floor: (bars, True))
    data, st = ffseed.build_tf("5", ["THIN"], ASOF, "B1", depth=300, read=_fake_read(_table()), complete=_ALL,
                               series_from=lambda s, t, n: 1)
    assert "series_from" not in fmt.read_trailer(data) and st["series_from"] == 0 and st["symbols"] == 1


def test_F3_a_proof_that_raises_names_nothing_and_a_daily_pack_names_none():
    def boom(sym, tf, asked):
        raise RuntimeError("marker")
    data, st = ffseed.build_tf("5", ["THIN"], ASOF, "B1", depth=300, read=_fake_read(_table()), complete=_ALL,
                               series_from=boom)
    assert "series_from" not in fmt.read_trailer(data) and st["symbols"] == 1
    src = __import__("inspect").getsource(ffseed.build_tf)
    assert "tf not in fmt.DATE_TFS and every_row and not clipped" in src


def _pack(tf, named, build="B2", asof="2026-11-20", end=date(2026, 11, 20)):
    pb = fmt.PackBuilder(tf, asof=asof, build=build, depth=300)
    for k, sym in enumerate(["AAA", "BBB"]):
        pb.add_served(sym, _window(_days(end, 3), 20.0 + k, seed=k))
    for s, t in named.items():
        pb.mark_series_from(s, t)
    return pb.finish()


def test_F4_the_trailer_names_only_symbols_of_the_pack_and_refuses_a_malformed_map():
    tr = fmt.read_trailer(_pack("5", {"BBB": 7, "GONE": 9}))
    assert tr["series_from"] == {"BBB": 7}
    assert "series_from" not in fmt.read_trailer(_pack("5", {}))
    with pytest.raises(fmt.SeedError):
        fmt.PackBuilder("5", asof="2026-11-20", build="B", depth=300).mark_series_from("AAA", -1)
    import json
    data = _pack("5", {"BBB": 7})
    tail = fmt._TAIL.size + len(fmt.MAGIC)
    tlen = fmt._TAIL.unpack(data[-tail:-len(fmt.MAGIC)])[0]
    body, raw = data[:-tail - tlen], json.loads(data[-tail - tlen:-tail])
    for bad in ({"ZZZ": 7}, {}, ["BBB"], {"BBB": -1}, {"BBB": "7"}, {"BBB": True}):
        raw["series_from"] = bad
        t2 = fmt._json(raw)
        with pytest.raises(fmt.SeedError):
            fmt.read_trailer(body + t2 + fmt._TAIL.pack(len(t2)) + fmt.MAGIC)


def test_F5_the_delta_carries_the_new_packs_map_and_the_proof_refuses_one_that_does_not():
    base = _pack("5", {}, build="B1", asof="2026-11-19", end=date(2026, 11, 19))
    new = _pack("5", {"BBB": 7})
    delta, _stats = ffseed_delta.build_delta(base, new)
    assert ffseed_delta.read_delta_trailer(delta)["series_from"] == {"BBB": 7}
    ffseed_delta.verify_delta(base, delta, new)
    other = _pack("5", {"BBB": 8})
    with pytest.raises(ffseed_delta.DeltaError):
        ffseed_delta.verify_delta(base, delta, other)
