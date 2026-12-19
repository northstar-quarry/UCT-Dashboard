"""Seed pack format version 2 (2026-12-19): a per-symbol time base, so a D / W / M series from before 1970 is packed WHOLE.

The format held no negative bar time: BA, CAT, DIS, IBM, JNJ, PG ... were packed from 1970 on as partial (no device W / M at
all), and AEP, BP, CVX, KO, XOM ... had no device W / M (`before-1970`). Now such a symbol's record holds `t - T_BASE`
(body, first / last, column CRC: the record rules unchanged) and the trailer's `t_base` names it; the pack says version 2.

  T1 a pre-1970 series round-trips exactly, through both decoders; its record is all stored times
  T2 a pack with no such symbol is version 1 and has no `t_base` (every other pack: byte for byte as before)
  T3 the reader refuses a version and a `t_base` that disagree, and any malformed `t_base`
  T4 what the format still cannot hold is refused, never shifted: an intraday time before 1970, a date before 1800
  T5 splice carries the base and the version follows it
  T6 the delta: version 3 exactly when the new pack has a base; a base change is a replace; an applier refuses keep / merge
     across one; a version-3 trailer without its base is refused
All data synthetic.
"""
from __future__ import annotations

import json

import pytest

from api.services import ffseed_delta as dl
from api.services import ffseed_format as fmt

ASOF = "2026-11-20"


def _rows(dates, px=20.0):
    return [{"t": d, "o": px + i, "h": px + i + 1, "l": px + i - 1, "c": px + i + 0.5, "v": 100 + i}
            for i, d in enumerate(dates)]


OLD = _rows(["1962-01-02", "1965-06-01", "1969-12-31", "1970-01-02", "2026-11-19", "2026-11-20"])
NEW = _rows(["2026-11-18", "2026-11-19", "2026-11-20"], 50.0)


def _pack(series, tf="D", build="20261121T0131Z", asof=ASOF):
    pb = fmt.PackBuilder(tf, asof=asof, build=build, depth=60000, whole=True)
    for s, rows in sorted(series.items()):
        pb.add_served(s, rows)
    return pb.finish()


def _retrail(pack: bytes, fn) -> bytes:
    """`pack` with its trailer edited by `fn` (blobs unchanged)."""
    tr = fmt.read_trailer(pack)
    end = tr.pop("blob_bytes")
    fn(tr)
    t = fmt._json(tr)
    return bytes(pack[:end]) + t + fmt._TAIL.pack(len(t)) + fmt.MAGIC


@pytest.mark.parametrize("tf", ["D", "W", "M"])
def test_T1_a_series_from_before_1970_round_trips_exactly(tf):
    rows = OLD if tf == "D" else _rows(["1962-01-05", "1969-12-26", "2026-11-20"])
    if tf == "M":
        rows = _rows(["1962-01-01", "1969-12-01", "2026-11-01"])
    pack = _pack({"OLD": rows, "NEW": NEW if tf == "D" else _rows([r["t"] for r in rows[-1:]], 50.0)}, tf=tf)
    tr = fmt.read_trailer(pack)
    assert tr["v"] == 2 and tr["t_base"] == {"OLD": fmt.T_BASE}
    assert fmt.read_served(pack, "OLD", tr) == rows                           # TRUE times, every row, exactly
    fast = fmt.decode_symbol_fast(pack, tr, "OLD")
    slow = fmt.decode_symbol(pack, tr, "OLD")
    assert fast["t"].tolist() == slow["t"].tolist() == [fmt._day_seconds(r["t"]) for r in rows]
    assert int(fast["t"][0]) < 0                                              # NON-VACUITY: before 1970
    stored = fmt.decode_symbol_fast(pack, tr, "OLD", stored=True)
    e = dict(zip(fmt.ENTRY_FIELDS, tr["symbols"]["OLD"]))
    assert (int(stored["t"][0]), int(stored["t"][-1])) == (e["first"], e["last"]) and e["first"] >= 0
    assert stored["t"].tolist() == [t - fmt.T_BASE for t in fast["t"].tolist()]


def test_T2_a_pack_with_no_old_series_is_version_1_without_the_key():
    pack = _pack({"NEW": NEW})
    tr = fmt.read_trailer(pack)
    assert tr["v"] == 1 and "t_base" not in tr
    assert b'"t_base"' not in pack
    assert fmt.read_served(pack, "NEW", tr) == NEW
    # intraday, the same
    pb = fmt.PackBuilder("5", asof=ASOF, build="20261121T0131Z", depth=300)
    pb.add_served("X", [{"t": 1794000000 + 300 * i, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for i in range(3)])
    assert fmt.read_trailer(pb.finish())["v"] == 1


def test_T3_version_and_t_base_must_agree_and_be_well_formed():
    good = _pack({"OLD": OLD, "NEW": NEW})
    fmt.read_trailer(good)
    bad = [
        lambda tr: tr.pop("t_base"),                                          # v2 without the key
        lambda tr: tr.update(v=1),                                            # the key in a v1 pack
        lambda tr: tr.update(v=3),
        lambda tr: tr.update(v=True),
        lambda tr: tr.update(t_base={}),
        lambda tr: tr.update(t_base=["OLD"]),
        lambda tr: tr.update(t_base={"OLD": fmt.T_BASE + 86400}),             # only THE base
        lambda tr: tr.update(t_base={"OLD": 0}),
        lambda tr: tr.update(t_base={"OLD": str(fmt.T_BASE)}),
        lambda tr: tr.update(t_base={"OLD": fmt.T_BASE, "GONE": fmt.T_BASE}),  # a name the file does not hold
    ]
    for fn in bad:
        with pytest.raises(fmt.SeedError):
            fmt.read_trailer(_retrail(good, fn))

    # an intraday pack never carries one
    pb = fmt.PackBuilder("5", asof=ASOF, build="20261121T0131Z", depth=300)
    pb.add_served("X", [{"t": 1794000000, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}])
    with pytest.raises(fmt.SeedError):
        fmt.read_trailer(_retrail(pb.finish(), lambda tr: tr.update(v=2, t_base={"X": fmt.T_BASE})))


def test_T4_what_the_format_cannot_hold_is_refused_never_shifted():
    pb = fmt.PackBuilder("5", asof=ASOF, build="B", depth=300)
    with pytest.raises(fmt.SeedError, match="negative"):
        pb.add_served("X", [{"t": -300, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}])
    pb = fmt.PackBuilder("D", asof=ASOF, build="B", depth=300)
    with pytest.raises(fmt.SeedError, match="1800"):
        pb.add_served("X", _rows(["1799-12-31", "2026-11-20"]))
    assert len(pb) == 0
    pb.add_served("Y", _rows(["1800-01-01", "2026-11-20"]))                   # the floor itself holds
    tr = fmt.read_trailer(pb.finish())
    assert tr["symbols"]["Y"][3] == 0 and tr["t_base"] == {"Y": fmt.T_BASE}
    with pytest.raises(fmt.SeedError):
        fmt.encode_body(fmt.served_to_ints(_rows(["1969-12-31"]), "D"), "D")  # no base: a negative stored time
    with pytest.raises(fmt.SeedError):
        fmt.encode_body(fmt.served_to_ints(_rows(["1969-12-31"]), "D"), "D", base=-86400)   # only THE base


def test_T5_splice_carries_the_base_and_the_version_follows_it():
    with_old = _pack({"OLD": OLD, "NEW": NEW})
    without = _pack({"OLD": _rows(["1970-01-02", "2026-11-20"]), "NEW": NEW})
    assert fmt.read_trailer(without)["v"] == 1
    got = fmt.splice(without, with_old, ["OLD"])
    tr = fmt.read_trailer(got)
    assert (tr["v"], tr["t_base"]) == (2, {"OLD": fmt.T_BASE}) and fmt.read_served(got, "OLD", tr) == OLD
    back = fmt.splice(with_old, without, ["OLD"])
    tr = fmt.read_trailer(back)
    assert tr["v"] == 1 and "t_base" not in tr and fmt.read_served(back, "OLD", tr)[0]["t"] == "1970-01-02"


def _night(base_series, new_series):
    base = _pack(base_series, build="20261120T0131Z", asof="2026-11-19")
    new = _pack(new_series)
    return base, new, dl.build_delta(base, new)[0]


def test_T6_the_delta_is_version_3_with_a_base_and_replaces_across_a_change():
    clipped = OLD[3:]                                                          # last night: from 1970 on
    base, new, delta = _night({"OLD": clipped[:-1], "KEEP": OLD[:-1], "NEW": NEW[:-1]},
                              {"OLD": OLD, "KEEP": OLD, "NEW": NEW})
    tr = dl.read_delta_trailer(delta)
    assert bytes(delta[-8:]) == dl.MAGIC_V3 and tr["v"] == 3 and tr["t_base"] == fmt.read_trailer(new)["t_base"]
    ops = {s: dl.OP_NAMES[e[0]] for s, e in tr["symbols"].items()}
    assert ops == {"OLD": "replace", "KEEP": "merge", "NEW": "merge"}       # a base change: the whole record
    got = dl.apply_delta(base, delta)
    ntr = fmt.read_trailer(new)
    for s in ("OLD", "KEEP", "NEW"):
        want = fmt.decode_symbol_fast(new, ntr, s, stored=True)
        assert got[s]["t"].tolist() == want["t"].tolist(), s
    # a pack with no base on either night: version 2, as before
    _b, _n, plain = _night({"NEW": NEW[:-1]}, {"NEW": NEW})
    assert bytes(plain[-8:]) == dl.MAGIC and dl.read_delta_trailer(plain)["v"] == 2


def _redelta(delta: bytes, fn, magic=None) -> bytes:
    import gzip
    tr = dl.read_delta_trailer(delta)
    start = tr.pop("blob_bytes")
    fn(tr)
    t = gzip.compress(json.dumps(tr, sort_keys=True, separators=(",", ":")).encode("ascii"), 9, mtime=0)
    return bytes(delta[:start]) + t + dl._TAIL.pack(len(t)) + (magic or bytes(delta[-8:]))


def test_T6_an_applier_refuses_keep_or_merge_across_a_base_change_and_a_trailer_without_its_base():
    base, new, delta = _night({"OLD": OLD[3:-1]}, {"OLD": OLD})
    tr = dl.read_delta_trailer(delta)
    assert tr["symbols"]["OLD"][0] == dl.OPS["replace"]
    # forged: the same entry as a merge of nothing (the base rows in the window)
    forged = _redelta(delta, lambda t: t["symbols"]["OLD"].__setitem__(0, dl.OPS["keep"]))
    with pytest.raises(dl.DeltaError, match="time base"):
        list(dl.apply_delta_iter(base, forged))
    for fn, magic in ((lambda t: t.pop("t_base"), None),                     # v3 without the key
                      (lambda t: t.update(v=2), dl.MAGIC),                    # the key in a v2 delta
                      (lambda t: t.update(t_base={"OLD": 0}), None),
                      (lambda t: t.update(t_base={"GONE": fmt.T_BASE}), None)):
        with pytest.raises(dl.DeltaError):
            dl.read_delta_trailer(_redelta(delta, fn, magic))
    # the builder's own proof: a delta that does not carry the new pack's base is not published
    with pytest.raises(dl.DeltaError):
        dl.verify_delta(base, _redelta(delta, lambda t: t.update(v=2) or t.pop("t_base"), dl.MAGIC), new)
