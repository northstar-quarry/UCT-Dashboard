"""DUAL-PUBLISH (2026-12-19, api/services/ffseed.py V2_DIR): format version 2 (a per-symbol `t_base`, series from before
1970 packed WHOLE) ships beside an unchanged version 1, so a tab still running the version 1 reader after the deploy keeps
every D / W / M pack it reads.

  DP1 one build: version 1 at the OLD keys is byte for byte the version 1 build of the same rows (clipped at 1970, partial),
      named where it always was; version 2 at `<build>/v2/`, named under the manifest's `v2` field; main and ext
  DP2 FFSEED_V1=0 retires version 1: the old keys hold version 2, no `v2` field
  DP3 a build with no series before 1970: ONE copy, no `v2` field (version 1 IS version 2)
  DP4 the nightly path over three builds: each copy uploaded with its own delta; version 1's from version 1, version 2's
      from the base's version 2 copy (from its version 1 at the first dual build: what devices hold then); every delta
      applies to its base and gives its pack
  DP5 the W / M exceptions: version 1 built from the version 1 D pack exactly as before at the old keys, version 2 from the
      version 2 D pack at `v2/`
All data synthetic.
"""
from __future__ import annotations

import hashlib
import json
from datetime import date, datetime
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from api.services import data_sync, ffseed
from api.services import ffseed_delta as dl
from api.services import ffseed_format as fmt
from tests.test_ffseed_ext import _days, _fake_read

ASOF = date(2026, 11, 18)
NOW = datetime(2026, 11, 19, 1, 31, tzinfo=ZoneInfo("UTC"))


def _row(t, i=0):
    return {"t": t, "o": 10.0 + i, "h": 11.0 + i, "l": 9.5 + i, "c": 10.5 + i, "v": 7 + i}


def _table(asof=ASOF):
    days = [d.isoformat() for d in _days(asof)]
    out = {("OLD", "D"): [_row("1962-01-02"), _row("1969-12-31")] + [_row(d, i) for i, d in enumerate(days)],
           ("NEW", "D"): [_row(d, i) for i, d in enumerate(days)],
           ("ANCIENT", "D"): [_row("1799-06-03"), _row("1962-01-02")] + [_row(d) for d in days],
           ("XOLD", "D"): [_row("1965-03-01")] + [_row(d, 2) for d in days],
           ("XNEW", "D"): [_row(d, 3) for d in days]}
    return out


MAIN, EXT = ["OLD", "NEW", "ANCIENT"], ["XOLD", "XNEW"]


@pytest.fixture
def full_daily(monkeypatch):
    monkeypatch.setenv("FFSEED_DEPTH_D", "12500")             # the full-depth daily: whole / partial marks
    monkeypatch.delenv("FFSEED_V1", raising=False)


def _build(table, main=MAIN, ext=EXT, **k):
    return ffseed.build(tfs=["D"], symbols=main, ext_symbols=ext, asof=ASOF, read=_fake_read(table), now=NOW,
                        min_symbols=1, **k)


def _version1_reader(data: bytes) -> dict:
    """What the reader before 2026-12-19 took: version 1 exactly, no `t_base` (its read_trailer refused anything else)."""
    tr = fmt.read_trailer(data)
    assert tr["v"] == 1 and "t_base" not in tr, "a version 1 reader refuses this pack WHOLE"
    return tr


def test_DP1_one_build_publishes_version_1_unchanged_at_the_old_keys_and_version_2_beside_it(full_daily):
    table = _table()
    built = _build(table)
    m, packs = built["manifest"], built["packs"]
    bid = m["build"]
    assert set(packs) == {"D", "ext/D", "v2/D", "v2/ext/D"}
    read = _fake_read(table)
    for side, syms, key1, key2 in (("tfs", MAIN, "D", "v2/D"), ("ext", EXT, "ext/D", "v2/ext/D")):
        # VERSION 1, BYTE FOR BYTE: what one version 1 build of the same rows writes (clipped at 1970, partial)
        want1, st1 = ffseed.build_tf("D", syms, ASOF, bid, read=read, v1=True)
        assert packs[key1] == want1, side
        tr1 = _version1_reader(packs[key1])
        old = {"tfs": "OLD", "ext": "XOLD"}[side]
        assert fmt.read_served(packs[key1], old, tr1)[0]["t"] >= "1970" and old in tr1["partial"]
        # VERSION 2: the whole series
        want2, st2 = ffseed.build_tf("D", syms, ASOF, bid, read=read)
        assert packs[key2] == want2, side
        tr2 = fmt.read_trailer(packs[key2])
        assert tr2["v"] == 2 and old in tr2["t_base"] and old not in tr2["partial"]
        assert fmt.read_served(packs[key2], old, tr2)[0]["t"] < "1970"
        # NAMED: version 1 where it always was, version 2 under `v2`
        e1, e2 = m[side]["D"], m["v2"][side]["D"]
        base = f"{bid}/ext/D" if side == "ext" else f"{bid}/D"
        assert (e1["key"], e1["url"]) == (f"ffseed/{base}.ffs", f"/api/seed/v1/{base}.ffs")
        assert (e2["key"], e2["url"]) == (f"ffseed/{bid}/v2/{base[len(bid) + 1:]}.ffs",
                                          f"/api/seed/v1/{bid}/v2/{base[len(bid) + 1:]}.ffs")
        for e, data, st in ((e1, packs[key1], st1), (e2, packs[key2], st2)):
            assert e["sha256"] == hashlib.sha256(data).hexdigest() and e["bytes"] == len(data)
            assert e["bars"] == st["bars"] == sum(v[2] for v in fmt.read_trailer(data)["symbols"].values())
            assert e["whole"]["partial"] == st["partial"]
    assert m["tfs"]["D"]["whole"]["partial"] == 2 and m["v2"]["tfs"]["D"]["whole"]["partial"] == 1   # OLD; ANCIENT both
    assert set(m["v2"]) == {"tfs", "ext"} and set(m["v2"]["tfs"]) == {"D"}
    assert ffseed.v2_view(m)["tfs"]["D"] == m["v2"]["tfs"]["D"] and ffseed.v2_view(m)["ext"]["D"] == m["v2"]["ext"]["D"]


def test_DP2_the_switch_retires_version_1(full_daily, monkeypatch):
    monkeypatch.setenv("FFSEED_V1", "0")
    table = _table()
    built = _build(table)
    m, packs = built["manifest"], built["packs"]
    assert set(packs) == {"D", "ext/D"} and "v2" not in m
    assert packs["D"] == ffseed.build_tf("D", MAIN, ASOF, m["build"], read=_fake_read(table))[0]
    assert fmt.read_trailer(packs["D"])["v"] == 2


def test_DP3_no_series_before_1970_one_copy(full_daily):
    table = _table()
    handed = []
    built = _build(table, main=["NEW"], ext=["XNEW"], on_pack=lambda tf, d, e: handed.append(e["key"]),
                   on_ext=lambda tf, d, e: handed.append(e["key"]))
    m = built["manifest"]
    assert "v2" not in m and handed == [f"ffseed/{m['build']}/D.ffs", f"ffseed/{m['build']}/ext/D.ffs"]


def test_DP4_the_nightly_path_each_copy_with_its_own_delta(full_daily, monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(ffseed, "_massive_split_rows", lambda s: (_ for _ in ()).throw(RuntimeError("offline")))
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    monkeypatch.setattr(ffseed, "wm_exceptions_enabled", lambda: False)
    store, puts = {}, []
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: store.get(key))
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: puts.append(k) or store.__setitem__(k, b) or True)
    # B0: the last build before the deploy, version 1 alone (what every device holds)
    a0, b0 = date(2026, 11, 17), "20261118T0131Z"
    t0 = _table(a0)
    base, _s = ffseed.build_tf("D", ["OLD", "NEW"], a0, b0, read=_fake_read(t0), v1=True)
    store["ffseed/latest.json"] = json.dumps({"v": 1, "kind": "ffseed", "build": b0, "asof": a0.isoformat(), "tfs": {
        "D": {"key": f"ffseed/{b0}/D.ffs", "sha256": hashlib.sha256(base).hexdigest()}}}).encode()
    store[f"ffseed/{b0}/D.ffs"] = base

    def night(asof, when, table):
        puts.clear()
        return ffseed.build_and_publish(tfs=["D"], symbols=["OLD", "NEW"], ext_symbols=[], asof=asof,
                                        read=_fake_read(table), min_symbols=1, now=when)

    def holds(delta_key, base_pack, new_pack, magic):
        delta = store[delta_key]
        assert delta.endswith(magic), delta_key
        got = dl.apply_delta(base_pack, delta)
        ntr = fmt.read_trailer(new_pack)
        assert set(got) == set(ntr["symbols"])
        for sym, cols in got.items():
            want = fmt.decode_symbol(new_pack, ntr, sym, stored=True)
            assert all(np.array_equal(cols[k], want[k]) for k in fmt.COLUMNS), (delta_key, sym)

    # B1, the first dual build
    t1 = _table(ASOF)
    m1 = night(ASOF, NOW, t1)
    b1 = m1["build"]
    e1, e2 = m1["tfs"]["D"], m1["v2"]["tfs"]["D"]
    v1, v2 = store[e1["key"]], store[e2["key"]]
    _version1_reader(v1)
    assert v1 == ffseed.build_tf("D", ["OLD", "NEW"], ASOF, b1, read=_fake_read(t1), v1=True)[0]
    assert fmt.read_trailer(v2)["t_base"] == {"OLD": fmt.T_BASE}
    assert puts == [e1["key"], e1["delta"]["key"], e2["key"], e2["delta"]["key"], "ffseed/latest.json"]
    assert e1["delta"]["key"] == f"ffseed/{b1}/D.delta.ffs" and e2["delta"]["key"] == f"ffseed/{b1}/v2/D.delta.ffs"
    assert e2["delta"]["url"] == f"/api/seed/v1/{b1}/v2/D.delta.ffs"
    assert e1["delta"]["base"] == e2["delta"]["base"] == b0
    holds(e1["delta"]["key"], base, v1, dl.MAGIC)                # version 1, from version 1: as ever
    holds(e2["delta"]["key"], base, v2, dl.MAGIC_V3)             # version 2, from what devices hold now (version 1)
    assert json.loads(store["ffseed/latest.json"]) == m1
    # B2: version 2 diffs against B1's version 2 copy, version 1 against version 1
    a2, now2 = date(2026, 11, 19), datetime(2026, 11, 20, 1, 31, tzinfo=ZoneInfo("UTC"))
    t2 = _table(a2)
    m2 = night(a2, now2, t2)
    f1, f2 = m2["tfs"]["D"], m2["v2"]["tfs"]["D"]
    assert f1["delta"]["base"] == f2["delta"]["base"] == b1
    holds(f1["delta"]["key"], v1, store[f1["key"]], dl.MAGIC)
    holds(f2["delta"]["key"], v2, store[f2["key"]], dl.MAGIC_V3)
    # both copies kept for tomorrow's deltas
    assert open(ffseed._cache_path(m2["build"], "D"), "rb").read() == store[f1["key"]]
    assert open(ffseed._cache_path(m2["build"], "v2-D"), "rb").read() == store[f2["key"]]


def test_DP5_the_w_m_exceptions_each_version_from_its_own_daily(monkeypatch, store, r2):  # noqa: F811
    from api.services import ffseed_wm_exceptions as wx
    from tests import test_ffseed_wm_exceptions as E
    monkeypatch.setattr(ffseed, "WM_TAIL_READ", 8)
    monkeypatch.delenv("FFSEED_V1", raising=False)
    deep = E._daily(14600)
    E._seed("OLDD", daily=deep, spoil=E._old)                    # a daily from before 1970 (BA, CAT, IBM)
    E._seed("OLDW", daily=deep[300:], stored_from=deep)          # W / M rows before 1970, the daily after (KO, XOM)
    E._seed("AAA", daily=deep[-130:], spoil=E._old)              # neither
    names = ["AAA", "OLDD", "OLDW"]
    E._export(names)
    m, key = E._manifest(), f"{ffseed.PREFIX}/latest.json"
    r2[key] = json.dumps(m).encode()
    d1, _s = ffseed.build_tf("D", names, E.WED, E.BUILD, comp="raw", quiet=E._quiet, v1=True)
    d2 = E._pack(names)
    out = wx.after_publish(m, lambda: iter([d1]), lambda: iter([d2]))
    assert json.loads(r2[key]) == out and set(out["tfs"]) == {"D", "W", "M"} and set(out["v2"]["tfs"]) == {"W", "M"}
    ref = wx.build(m, lambda: iter([d1]), wx._tails(lambda tf: r2[f"wm-served/{tf}.ffs"], m["asof"]),
                   ffseed.wm_recent_splits(E.WED), floor=ffseed.V1_FLOOR_ISO)
    for tf in E.TFS:
        e1, e2 = out["tfs"][tf], out["v2"]["tfs"][tf]
        assert e1["key"] == f"ffseed/{E.BUILD}/{tf}.ffs" and e2["key"] == f"ffseed/{E.BUILD}/v2/{tf}.ffs"
        p1, p2 = r2[e1["key"]], r2[e2["key"]]
        assert p1 == ref[tf][0], tf                              # version 1: exactly the build before 2026-12-19
        tr1, tr2 = _version1_reader(p1), fmt.read_trailer(p2)
        assert set(tr1["symbols"]) == {"AAA"} and set(tr2["symbols"]) == {"AAA", "OLDD", "OLDW"} and tr2["v"] == 2
        assert fmt.read_served(p1, "AAA", tr1) == fmt.read_served(p2, "AAA", tr2)
        assert e1["sha256"] == hashlib.sha256(p1).hexdigest() and e2["sha256"] == hashlib.sha256(p2).hexdigest()


from tests.test_ffseed_wm import store  # noqa: E402,F401 -- fixture
from tests.test_ffseed_wm_exceptions import r2  # noqa: E402,F401 -- fixture


def test_DP6_the_split_check_runs_in_both_builds(monkeypatch, store, r2):  # noqa: F811
    """The W / M split check (#5473: compared from the newest bar before the split span, `split_window`) holds for the
    version 1 build and the version 2 build alike."""
    from api.services import ffseed_wm_exceptions as wx
    from tests import test_ffseed_wm_exceptions as E
    monkeypatch.delenv("FFSEED_V1", raising=False)
    E._seed("AAA", spoil=E._old)
    E._export(["AAA"])
    m, key = E._manifest(), f"{ffseed.PREFIX}/latest.json"
    r2[key] = json.dumps(m).encode()
    monkeypatch.setattr(ffseed, "wm_recent_splits", lambda asof, rows=None: frozenset({"AAA"}))
    seen, real = [], wx.exceptions

    def spy(*a, **k):
        seen.append((k.get("floor"), k.get("split"), k.get("span_from")))
        return real(*a, **k)
    monkeypatch.setattr(wx, "exceptions", spy)
    d1 = ffseed.build_tf("D", ["AAA"], E.WED, E.BUILD, comp="raw", quiet=E._quiet, v1=True)[0]
    wx.after_publish(m, lambda: iter([d1]), lambda: iter([E._pack(["AAA"])]))
    floors = {f for f, split, span in seen if split is True and span is not None}
    assert floors == {ffseed.V1_FLOOR_ISO, None}, seen          # v1 (1970 floor) and v2 (the format's), both checked
