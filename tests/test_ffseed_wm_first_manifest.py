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
  * W5 the pre-open build asks for it only where the night has the room beside every publish still owed;
  * W6 FFSEED_WM_FIRST=0 and no room before the next session (a late gated retry, a forced rebuild, the pre-open build:
    every caller of `build_and_publish` goes through the one check) publish D first, W / M after, as before;
  * W7 the step past its budget stops: the manifest goes out with D alone, and the line says which path ran;
  * W8 W uploaded, then M failing: the manifest names NEITHER (never a W / M of the build without the other);
  * W9 a restart between the packs and the manifest publishes the built manifest, never builds the packs again;
  * W10 the build devices hold is protected from the prune (a dead build's folder can never evict it);
  * W11 the room is the LAST MEASURED W / M step (persisted), not a constant.
Synthetic data; the real bars.db (a private file), a stand-in bucket.
"""
from __future__ import annotations

import hashlib
import json
from datetime import date, datetime

import pytest

import logging
import time

from api.services import data_sync, ffseed, ffseed_format as fmt, ffseed_intraday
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
    pruned = []
    monkeypatch.setattr(ffseed, "prune", lambda *a, **k: pruned.append(a) or [])
    monkeypatch.setattr(ffseed, "_prove_no_rows_after_publish", lambda: None)
    monkeypatch.delenv(ffseed.WM_FIRST_ENV, raising=False)
    monkeypatch.delenv(ffseed.WM_BUDGET_ENV, raising=False)
    # the night has hours before the next session (the as-of session is a past one: its own gap closed long ago)
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: time.time() + 6 * 3600)
    return {"r2": r2, "said": said, "dpack": dpack, "pruned": pruned, "build": fake_build}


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
    """The pre-open build hands the publishes it still owes (the extended packs) to the one room check."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(pre, "_runs", {})
    monkeypatch.setattr(pre, "reread", lambda asof, symbols=None: {"changed": {"main": True, "eth": False, "ext": False}})
    monkeypatch.setattr(pre.ffseed_eth, "enabled", lambda: False)
    monkeypatch.setattr(pre, "main_enabled", lambda: True)
    monkeypatch.setattr(pre, "wm_now", lambda: True)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: None)
    seen = []
    monkeypatch.setattr(ffseed, "build_and_publish", lambda **kw: seen.append(kw.get("wm_reserve_s")) or {"build": "B"})
    gap_end = 2_000_000_000.0
    monkeypatch.setattr(pre.intraday, "gap_end", lambda asof: gap_end)
    monkeypatch.setattr(pre.time, "time", lambda: gap_end - 3 * 3600)
    assert pre.run(date(2026, 11, 19))["published"] == {"main": "B"}
    assert seen == [0]                                           # nothing owed after it
    monkeypatch.setattr(pre.ffseed_eth, "enabled", lambda: True)
    monkeypatch.setattr(pre, "reread", lambda asof, symbols=None: {"changed": {"main": True, "eth": True, "ext": False}})
    monkeypatch.setattr(pre.ffseed_eth, "publish", lambda *a, **k: {"build": "E"})
    pre.run(date(2026, 11, 18))
    assert seen[-1] == pre.ETH_PUBLISH_S                          # the extended publish still owed takes its share
    # ...and the check itself: the room is the next open less what is owed, the margin and the measured need
    need = ffseed.wm_need_s()
    now = gap_end - (need + ffseed.WM_MARGIN_S + pre.ETH_PUBLISH_S)
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: gap_end)
    assert ffseed.wm_first_budget(date(2026, 11, 18), pre.ETH_PUBLISH_S, now=now)[0] > 0
    budget, why = ffseed.wm_first_budget(date(2026, 11, 18), pre.ETH_PUBLISH_S, now=now + 1)
    assert budget == 0 and "no room" in why


def test_w6_the_switch_and_no_room_publish_d_first_and_w_m_after(night, monkeypatch):
    _export(["AAA"])
    called = []
    monkeypatch.setattr(wx, "before_publish", lambda *a, **k: called.append(k) or False)
    monkeypatch.setenv(ffseed.WM_FIRST_ENV, "0")
    ffseed.build_and_publish(asof=WED)
    assert called == []
    monkeypatch.delenv(ffseed.WM_FIRST_ENV)
    # a late gated retry / forced rebuild / pre-open build: less room than the step needs before the next session
    monkeypatch.setattr(ffseed_intraday, "gap_end",
                        lambda asof: time.time() + ffseed.wm_need_s() + ffseed.WM_MARGIN_S - 60)
    ffseed.build_and_publish(asof=WED)
    assert called == []
    monkeypatch.setattr(ffseed_intraday, "gap_end",
                        lambda asof: time.time() + ffseed.wm_need_s() + ffseed.WM_MARGIN_S + 600)
    ffseed.build_and_publish(asof=WED)
    assert len(called) == 1 and called[0]["deadline"] > time.monotonic()
    # every such caller goes through build_and_publish without a say of its own
    import inspect
    assert "build_and_publish(asof=asof)" in inspect.getsource(ffseed.retry_gated)


def test_w7_a_step_past_its_budget_publishes_d_alone_and_says_which_path_ran(night, monkeypatch, caplog):
    _export(["AAA"])
    monkeypatch.setenv(ffseed.WM_BUDGET_ENV, "0.000001")
    with caplog.at_level(logging.WARNING):
        m = ffseed.build_and_publish(asof=WED)
    assert set(m["tfs"]) == {"D"} and len(night["said"]) == 1 and set(night["said"][0][0]["tfs"]) == {"D"}
    assert "not built within the budget" in caplog.text and "W / M path: AFTER the manifest" in caplog.text
    caplog.clear()
    monkeypatch.delenv(ffseed.WM_BUDGET_ENV)
    with caplog.at_level(logging.WARNING):
        m = ffseed.build_and_publish(asof=WED)
    assert set(m["tfs"]) == {"D", "W", "M"} and "W / M path: FIRST" in caplog.text


def test_w8_w_uploaded_then_m_failing_names_neither(night, monkeypatch):
    _export(["AAA"])
    real = ffseed._upload_pack

    def upload(entry, data):
        if entry["key"].endswith("/M.ffs"):
            raise ffseed.SeedBuildError("upload failed: M")
        return real(entry, data)
    monkeypatch.setattr(ffseed, "_upload_pack", upload)
    m = ffseed.build_and_publish(asof=WED)
    assert set(m["tfs"]) == {"D"} and set(night["said"][0][0]["tfs"]) == {"D"}
    assert "v2" not in m or not any(tf in (m.get("v2") or {}).get("tfs", {}) for tf in TFS)


def test_w9_a_restart_between_the_packs_and_the_manifest_publishes_what_was_built(night, monkeypatch):
    _export(["AAA"])

    def killed(*a, **k):
        raise KeyboardInterrupt("the worker restarts")
    monkeypatch.setattr(wx, "before_publish", killed)
    with pytest.raises(KeyboardInterrupt):
        ffseed.build_and_publish(asof=WED)
    assert night["said"] == []                                   # nothing published
    built = []
    monkeypatch.setattr(ffseed, "build", lambda **kw: built.append(kw) or 1 / 0)
    done = []
    monkeypatch.setattr(ffseed, "_night_done", lambda asof, m, forced: done.append(m) or m)
    m = ffseed._nightly(WED)
    assert built == [] and len(night["said"]) == 1 and night["said"][0][0] == m == done[0]
    assert m["build"] == BUILD and set(m["tfs"]) == {"D"}         # its W / M follow by wm_step
    assert ffseed.resume_pending(WED) is None                    # published once
    # a record of another session, or one older than the bound, is never published
    monkeypatch.setattr(wx, "before_publish", killed)
    monkeypatch.setattr(ffseed, "build", night["build"])
    night["r2"].pop(f"{ffseed.PREFIX}/latest.json")
    with pytest.raises(KeyboardInterrupt):
        ffseed.build_and_publish(asof=WED)
    assert ffseed.resume_pending(date(2026, 11, 19)) is None
    monkeypatch.setattr(ffseed.time, "time", lambda: 2_000_000_000.0)
    assert ffseed.resume_pending(WED) is None


def test_w10_the_build_devices_hold_is_never_pruned_by_the_next_publish(night):
    _export(["AAA"])
    night["r2"][f"{ffseed.PREFIX}/latest.json"] = json.dumps(_manifest(build="20261118T0130Z", asof="2026-11-17", tfs={})).encode()
    ffseed.build_and_publish(asof=WED)
    keep, current, protect = night["pruned"][-1]
    assert current == BUILD and "20261118T0130Z" in protect


def test_w11_the_room_is_the_last_measured_step(night, monkeypatch, tmp_path):
    # (2026-12-25) a step is judged contended by the clock it ran at: pinned quiet here (test_ffseed_wm_hold_resume N1
    # pins the contended case), so this rail is no function of the hour it runs at
    monkeypatch.setattr(ffseed, "_wm_contended", lambda start, end: False)
    assert ffseed.wm_need_s() == ffseed.WM_DEFAULT_S                # never measured here
    _export(["AAA"])
    ffseed.build_and_publish(asof=WED)
    rec = json.loads((tmp_path / ffseed._WM_SECS_FILE).read_text())
    assert rec["build"] == BUILD and rec["secs"] >= 0
    (tmp_path / ffseed._WM_SECS_FILE).unlink()                    # (the median of the newest quiet steps: one alone)
    ffseed.note_wm_secs(40 * 60)
    assert ffseed.wm_need_s() == 40 * 60 * 1.25 + 120
    ffseed.note_wm_secs(2 * 3600)
    assert ffseed.wm_need_s() == 90 * 60                            # bounded
