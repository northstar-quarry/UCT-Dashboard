"""A build's FIRST manifest names its W / M exceptions (ffseed.build_and_publish, ffseed_wm_exceptions.before_publish).

The defect this pins (build 20261222T0422Z): the manifest named the new D at 04:49:21Z and its W / M at 05:20:30Z. A
device answers W / M only beside a D copy of the pack's own build (resample.composeExceptions `wm-other-build`), so one
that read the manifest in those 31 minutes took the new D, kept the W / M of the build before, and sent every weekly /
monthly chart to the server until it read the manifest again (25 minutes on) and downloaded them.

What is pinned:
  * W1 with bars-api's rows of the session there, the manifest is published ONCE and already names D, W and M: no
    manifest of the build ever names its D without them, the packs are uploaded before it, and `wm_step` has nothing
    left to do;
  * W2 the entries are the ones the later step would have published (same packs, same bytes);
  * W3 bars-api's rows not there, or the W / M build failing: the manifest goes out without them, as before, and the
    later step adds them;
  * W4 `wm_first=False` (a caller with no time) and FFSEED_WM=0 / full build none before the manifest;
  * W5 the pre-open build asks for it only where the night has the room beside every publish still owed.
Synthetic data; the real bars.db (a private file), a stand-in bucket.
"""
from __future__ import annotations

import hashlib
import json
from datetime import date, datetime

import pytest

from api.services import data_sync, ffseed, ffseed_format as fmt
from api.services import ffseed_preopen as pre
from api.services import ffseed_wm_exceptions as wx
from tests.test_ffseed_wm import WED, store  # noqa: F401 -- fixture
from tests.test_ffseed_wm_exceptions import BUILD, TFS, _export, _manifest, _old, _pack, _seed, r2  # noqa: F401

LATEST = f"{ffseed.PREFIX}/latest.json"


@pytest.fixture
def night(r2, monkeypatch):  # noqa: F811
    """The worker at its publish: one D pack of AAA built and handed over, every manifest it publishes recorded."""
    monkeypatch.delenv("FFSEED_WM", raising=False)
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    _seed("AAA", spoil=_old)
    dpack = _pack(["AAA"])
    said = []

    def fake_build(on_pack=None, on_ext=None, **kw):
        m = _manifest(tfs={"D": {"key": f"ffseed/{BUILD}/D.ffs", "sha256": hashlib.sha256(dpack).hexdigest(),
                                 "symbols": 1, "bytes": len(dpack)}})
        on_pack("D", dpack, m["tfs"]["D"])
        return {"manifest": m, "packs": {}}
    monkeypatch.setattr(ffseed, "build", fake_build)
    real = data_sync.put_bytes

    def put(key, data, kind=None):
        if key == LATEST:
            said.append((json.loads(data), sorted(k for k in r2 if k.endswith(".ffs") and k.startswith("ffseed/"))))
        return real(key, data, kind)
    monkeypatch.setattr(data_sync, "put_bytes", put)
    monkeypatch.setattr(ffseed, "prune", lambda *a, **k: [])
    monkeypatch.setattr(ffseed, "_prove_no_rows_after_publish", lambda: None)
    return {"r2": r2, "said": said, "dpack": dpack}


def test_w1_the_first_manifest_of_a_build_names_d_and_its_w_and_m_together(night, monkeypatch):
    _export(["AAA"])                                             # bars-api's rows of the session are there
    m = ffseed.build_and_publish(asof=WED)
    assert len(night["said"]) == 1, "one manifest: never one that names this build's D without its W / M"
    first, up = night["said"][0]
    assert first == m and set(first["tfs"]) == {"D", "W", "M"}
    assert all(first["tfs"][tf]["exceptions"] is True for tf in TFS)
    assert {first["tfs"][tf]["key"] for tf in ("D", "W", "M")} <= set(up), "every pack is up before the manifest"
    for tf in TFS:
        assert fmt.read_trailer(night["r2"][first["tfs"][tf]["key"]])["build"] == BUILD
    # ...and the later step finds nothing to do
    monkeypatch.setattr(wx, "after_publish", lambda *a, **k: 1 / 0)
    assert ffseed.wm_step(datetime(2026, 11, 18, 22, tzinfo=ffseed.ET)) is False and len(night["said"]) == 1
    # (the step's own rule, not the hour: the same manifest without W / M IS its work)
    night["r2"][LATEST] = json.dumps({**first, "tfs": {"D": first["tfs"]["D"]}}).encode()
    with pytest.raises(ZeroDivisionError):
        ffseed.wm_step(datetime(2026, 11, 18, 22, tzinfo=ffseed.ET))


def test_w2_they_are_the_packs_the_later_step_would_have_published(night):
    _export(["AAA"])
    m = ffseed.build_and_publish(asof=WED, wm_first=False)       # as before: D alone, then the step
    assert set(night["said"][0][0]["tfs"]) == {"D"}
    later = wx.after_publish(m, *ffseed._wm_dailies(m))
    bytes_later = {tf: night["r2"][later["tfs"][tf]["key"]] for tf in TFS}
    night["said"].clear()
    first = ffseed.build_and_publish(asof=WED)
    assert {tf: first["tfs"][tf] for tf in TFS} == {tf: later["tfs"][tf] for tf in TFS}
    assert {tf: night["r2"][first["tfs"][tf]["key"]] for tf in TFS} == bytes_later


@pytest.mark.parametrize("why", ["no-rows", "another-session", "error"])
def test_w3_without_bars_apis_rows_the_manifest_goes_out_as_before_and_the_step_adds_them(night, monkeypatch, why):
    if why == "another-session":
        _export(["AAA"])
        for tf in TFS:
            night["r2"][f"wm-served/{tf}.ffs"] = night["r2"][f"wm-served/{tf}.ffs"].replace(
                b'"asof":"2026-11-18"', b'"asof":"2026-11-17"')
    if why == "error":
        _export(["AAA"])
        monkeypatch.setattr(wx, "build", lambda *a, **k: 1 / 0)
    m = ffseed.build_and_publish(asof=WED)
    assert len(night["said"]) == 1 and set(m["tfs"]) == {"D"}, "published all the same, without W / M"
    if why != "error":
        _export(["AAA"])                                         # bars-api's rows arrive
        out = wx.after_publish(m, *ffseed._wm_dailies(m))
        assert set(out["tfs"]) == {"D", "W", "M"} and len(night["said"]) == 2


def test_w4_a_caller_with_no_time_and_the_switches_build_none_before_the_manifest(night, monkeypatch):
    _export(["AAA"])
    called = []
    monkeypatch.setattr(wx, "before_publish", lambda *a, **k: called.append(a) or False)
    ffseed.build_and_publish(asof=WED, wm_first=False)
    for v in ("0", "full"):
        monkeypatch.setenv("FFSEED_WM", v)
        ffseed.build_and_publish(asof=WED, tfs=ffseed.SEED_TFS)
    assert called == []
    monkeypatch.delenv("FFSEED_WM")
    ffseed.build_and_publish(asof=WED)
    assert len(called) == 1


def test_w5_the_pre_open_build_names_them_first_only_where_the_night_has_the_room(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(pre, "_runs", {})
    monkeypatch.setattr(pre, "reread", lambda asof, symbols=None: {"changed": {"main": True, "eth": False, "ext": False}})
    monkeypatch.setattr(pre.ffseed_eth, "enabled", lambda: False)
    monkeypatch.setattr(pre, "main_enabled", lambda: True)
    monkeypatch.setattr(pre, "wm_now", lambda: True)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: None)
    seen = []
    monkeypatch.setattr(pre, "_publish_main", lambda asof, wm_first=False: seen.append(wm_first) or {"build": "B"})
    gap_end = 2_000_000_000.0
    monkeypatch.setattr(pre.intraday, "gap_end", lambda asof: gap_end)
    room = pre.MAIN_PUBLISH_S + pre.WM_PUBLISH_S + pre.OPEN_MARGIN_S
    for asof, left in ((date(2026, 11, 19), room), (date(2026, 11, 20), room - 1)):
        monkeypatch.setattr(pre.time, "time", lambda left=left: gap_end - left)
        assert pre.run(asof)["published"] == {"main": "B"}
    assert seen == [True, False]
    # an extended publish still owed takes its share of the room first
    monkeypatch.setattr(pre.ffseed_eth, "enabled", lambda: True)
    monkeypatch.setattr(pre, "reread", lambda asof, symbols=None: {"changed": {"main": True, "eth": True, "ext": False}})
    monkeypatch.setattr(pre.ffseed_eth, "publish", lambda *a, **k: {"build": "E"})
    monkeypatch.setattr(pre.time, "time", lambda: gap_end - room)
    pre.run(date(2026, 11, 18))
    assert seen[-1] is False
    monkeypatch.setattr(pre.time, "time", lambda: gap_end - room - pre.ETH_PUBLISH_S)
    pre.run(date(2026, 11, 17))
    assert seen[-1] is True
