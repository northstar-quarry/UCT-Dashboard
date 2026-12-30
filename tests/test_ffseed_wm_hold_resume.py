"""A pack list never takes away the W / M a previous build had (2026-12-25), and a W / M step a restart cuts resumes.

The incident (production, 2026-12-25, a market holiday): the pre-open re-read rebuilt the published session as build
20261225T1302Z; its W / M step ran out of its first-manifest budget 3,119 tickers in, the manifest went out naming the new
D and no W / M, `after_publish` began again from zero and a worker redeploy killed it. Every device then drew every
weekly / monthly chart from the server. What devices held before was the SAME session, D and W / M of one build.

What is pinned:
  H1 a rebuild of the published session whose W / M are not ready is HELD: no manifest is published, devices keep the
     build they hold; `wm_step` then builds its W / M and publishes ONE manifest naming D, W and M of the new build;
     its packs are the very bytes an uninterrupted step makes;
  H2 not held where nothing would be taken away: a NEW session's build, or a published build with no W / M of its own
     (each goes out as before); FFSEED_WM_HOLD=0 restores the old path;
  H3 a held build is DROPPED only once another build is out; one that ENDS (held as long as it may, or its session no
     longer the newest closed one) while devices hold the old build is PUBLISHED as it is (H3c); never pruned while held;
  R1 the W / M pass a kill cuts resumes from the journal: the packs are the same bytes, and only the tickers the journal
     lacks are computed again;
  R2 a journal of other inputs is never read, a torn last line is skipped, a ticker that failed is not journaled, and
     a build's journals are removed once its packs are up (another build's when a step begins);
  P1 the bars pre-warm's refresh pass yields to a running seed build, for a bounded time;
  N1 a W / M step that shared the worker with the pre-warm (inside its active window, or during its boot pass) never
     sets the next build's room: the 12-25 holiday step (5,593 s) would have set a 3 h first-manifest cap; the need is
     the median of the quiet steps, so the 12-26 night's cap is master's normal-night one (~53 min);
  S1 the switch rig stops at once, naming the server, when the server's main manifest names no W / M.
The review of #6493 (FIX FIRST), each with its mutants in ci/mutants/ffseed-wm-hold.json:
  H4 a hold never keeps the old D into the next session (owner's ruling: zero stale charts beats speed): at 09:25 ET or
     the extended open, whichever is sooner, the held manifest goes out AS IT IS (D without W / M), released before the
     regular session's gate; a turn whose next turn would be too late releases it now; its W / M build stops there;
  H5 FFSEED_WM_HOLD=0 releases a hold in place and drops its prune protection;
  H6 its publish records its refusals (`note_refused`); a gated retry never replaces a hold mid-W / M;
  H7 its base is checked and its manifest put under `_MANIFEST_LOCK`;  H8 the proofs and the journal removal follow it;
  P2 the pre-warm never yields in a trading day's regular session, never imports the seed (bars-api), and has a switch;
  R3 a resumed step is never timed;  R4 a journal is removed only once the manifest naming its packs is out;
  H9 a hold lasts at most max(2 x wm_need_s, 45 min) (round 2: a holiday or a weekend never keeps the old D for hours);
  H10 a pending gated retry keeps its window: the hold ends HOLD_RETRY_ROOM_S before the gap closes, and the retry
     runs once the held build is out;
  H11 (round 3, coordinator's ruling) members never keep an old D more than D_STALE_MAX_S (70 min) after the new D is
     ready: the hold ends at `d_ready_at` + 70 min whatever the W / M need, the first-manifest wait is capped at 70 min,
     and the record's `d_ready_at` is taken BEFORE that wait, so the two together are the 70 minutes;
  Round 4: R7 a manifest WITHOUT W / M (a missed budget, a hold released as it is) keeps the build's journal, so the
     step resumes; R3 a resumed step is timed as its attempts together (each attempt's span is kept beside the journal);
     H12 the pre-open's eth reserve comes out of the 70 minutes (the wait is capped at 70 min less it, and a hold that
     could not end in time is not taken); H13 a budget variable above the cap is said; H14 a rebuild that would be held
     is recorded before the wait, so a restart in it resumes the hold (and a named one leaves no record);
  R5 the journal key carries a digest of the deciding code;  R6 two records of a ticker merge, a torn line never glues
     onto the next record, and FFSEED_WM_JOURNAL=0 turns the journal off.
Synthetic data; the real bars.db (a private file), a stand-in bucket.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import time
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from api.services import bars_prewarm, data_sync, ffseed, ffseed_format as fmt
from api.services import ffseed_wm_exceptions as wx, wm_served
from api.services import ffseed_eth, ffseed_served  # noqa: F401 -- before any test moves the clock: they take theirs at import
from tests.test_ffseed_wm import WED, store  # noqa: F401 -- fixture
from tests.test_ffseed_wm_exceptions import BUILD, TFS, _export, _manifest, _old, _pack, _seed, r2, _daily  # noqa: F401
from tests.test_ffseed_wm_first_manifest import LATEST, night  # noqa: F401 -- fixture

REPO = Path(__file__).resolve().parents[1]
HELD = "20261119T0100Z"                        # the build devices hold: the same session (WED), with its W / M
AFTER = datetime(2026, 11, 18, 22, tzinfo=ffseed.ET)


def _hold_published(night, *, asof=WED.isoformat(), with_wm=True):
    tfs = {"D": {"key": f"ffseed/{HELD}/D.ffs", "sha256": "0" * 64}}
    if with_wm:
        tfs.update({tf: {"key": f"ffseed/{HELD}/{tf}.ffs", "exceptions": True} for tf in TFS})
    m = _manifest(build=HELD, asof=asof, tfs=tfs)
    night["r2"][LATEST] = json.dumps(m).encode()
    return m


def _not_in_budget(monkeypatch):
    """The first-manifest step runs out of its budget at its first ticker (its deadline already past)."""
    real = wx.before_publish
    monkeypatch.setattr(wx, "before_publish", lambda m, *a, **k: real(m, *a, **{**k, "deadline": 0.0}))


def test_h1_a_rebuild_whose_w_m_are_not_ready_is_held_then_published_with_them(night, monkeypatch):
    _export(["AAA"])
    held = _hold_published(night)
    _not_in_budget(monkeypatch)
    m = ffseed.build_and_publish(asof=WED)
    assert night["said"] == [], "no manifest without W / M while devices hold the session's W / M"
    assert json.loads(night["r2"][LATEST]) == held, "devices keep the build they hold"
    assert m == {**held, "held_build": BUILD}, "the caller is told what devices keep, and which build is held"
    assert ffseed.held_build() == BUILD
    # the step builds them and publishes ONE manifest: D, W and M of the new build together
    assert ffseed.wm_step(AFTER) is True
    assert len(night["said"]) == 1
    out, up = night["said"][0]
    assert out["build"] == BUILD and set(out["tfs"]) == {"D", "W", "M"}
    assert all(out["tfs"][tf]["exceptions"] is True for tf in TFS)
    assert {out["tfs"][tf]["key"] for tf in ("D", "W", "M")} <= set(up), "every pack is up before the manifest"
    assert ffseed.held_build() is None and ffseed.wm_step(AFTER) is False, "published once"
    keep = night["pruned"][-1][2]
    assert HELD in keep, "the build devices held is protected from that publish's prune"
    # the bytes are an uninterrupted step's (the first-manifest path of the same build)
    want = {tf: night["r2"][out["tfs"][tf]["key"]] for tf in TFS}
    monkeypatch.setattr(wx, "before_publish", _REAL_BEFORE)
    night["said"].clear()
    first = ffseed.build_and_publish(asof=WED)
    assert set(first["tfs"]) == {"D", "W", "M"} and {tf: night["r2"][first["tfs"][tf]["key"]] for tf in TFS} == want


def test_h1b_no_room_or_no_rows_from_bars_api_holds_too_and_the_step_waits_for_them(night, monkeypatch):
    _hold_published(night)                                       # bars-api's rows of the session are NOT there yet
    m = ffseed.build_and_publish(asof=WED)
    assert night["said"] == [] and m["build"] == HELD and ffseed.held_build() == BUILD
    assert ffseed.wm_step(AFTER) is False and night["said"] == [], "tried again: still held, nothing published"
    _export(["AAA"])                                             # they arrive
    assert ffseed.wm_step(AFTER) is True and set(night["said"][0][0]["tfs"]) == {"D", "W", "M"}


@pytest.mark.parametrize("case", ["new-session", "published-has-no-wm", "switch-off"])
def test_h2_not_held_where_nothing_would_be_taken_away(night, monkeypatch, case):
    _export(["AAA"])
    if case == "new-session":
        _hold_published(night, asof="2026-11-17")
    else:
        _hold_published(night, with_wm=case != "published-has-no-wm")
    if case == "switch-off":
        monkeypatch.setenv(ffseed.WM_HOLD_ENV, "0")
    _not_in_budget(monkeypatch)
    m = ffseed.build_and_publish(asof=WED)
    assert m["build"] == BUILD and set(m["tfs"]) == {"D"} and len(night["said"]) == 1, "out as before, W / M after"
    assert ffseed.held_build() is None


def test_h3_a_held_build_is_dropped_only_once_another_build_is_out(night, monkeypatch):
    _export(["AAA"])
    _hold_published(night)
    _not_in_budget(monkeypatch)
    ffseed.build_and_publish(asof=WED)
    assert ffseed.held_build() == BUILD
    other = _manifest(build="20261119T0200Z", tfs={"D": {"key": "x"}})
    night["r2"][LATEST] = json.dumps(other).encode()
    called = []
    monkeypatch.setattr(wx, "for_held", lambda *a, **k: called.append(a) or True)
    ffseed.wm_step(AFTER)
    assert called == [] and ffseed.held_build() is None
    assert all(s[0]["build"] != BUILD for s in night["said"]), "devices keep the newer build: the hold is dropped"


@pytest.mark.parametrize("why", ["later-session", "held-too-long"])
def test_h3c_a_hold_that_ends_while_the_old_build_is_out_is_published_never_dropped(night, monkeypatch, why):
    """Round 2 of the review (R2-1): an expired hold, or one whose session is no longer the newest closed one, while
    devices still hold the old build: its D is the fresher one, so it goes out as it is (master would have)."""
    calls = _held_now(night, monkeypatch)
    now = AFTER
    if why == "later-session":
        now = AFTER + timedelta(days=1)                          # Thu 22:00 ET: Thursday is the newest closed session
    else:
        _held_at(AFTER.timestamp() - 3 * 3600)                   # began 3 h before: past any cap
    ffseed.wm_step(now)
    assert calls == [], "it ends at once: no W / M build first"
    _released(night)


def test_h3b_a_held_build_is_never_pruned(night, monkeypatch, tmp_path):
    _export(["AAA"])
    _hold_published(night)
    _not_in_budget(monkeypatch)
    ffseed.build_and_publish(asof=WED)
    deleted = []

    class Page:
        def paginate(self, Bucket, Prefix):
            if Prefix == f"{ffseed.PREFIX}/":
                return [{"Contents": [{"Key": f"{ffseed.PREFIX}/{b}/D.ffs"} for b in (
                    "20261101T0100Z", HELD, BUILD, "20261120T0100Z", "20261121T0100Z")]}]
            return [{"Contents": [{"Key": Prefix + "D.ffs"}]}]

    class Client:
        def get_paginator(self, _):
            return Page()

        def delete_object(self, Bucket, Key):
            deleted.append(Key.split("/")[1])
    monkeypatch.setattr(data_sync, "_client", lambda: Client())
    monkeypatch.setattr(data_sync, "_bucket", lambda: "b")
    monkeypatch.setattr(ffseed, "prune", _REAL_PRUNE)          # (the night fixture stands one in)
    # two newer folders (a dead build's, the current one) and FFSEED_KEEP 1: by count alone the held build would go
    out = ffseed.prune(1, "20261121T0100Z", ())
    assert BUILD not in out and BUILD not in deleted, "the held build is the folder its W / M wait beside"
    assert {"20261101T0100Z", HELD, "20261120T0100Z"} <= set(deleted), "NON-VACUITY: the prune does delete"


_REAL_PRUNE = ffseed.prune
_REAL_BEFORE = wx.before_publish


# ---- R: the journal -----------------------------------------------------------------------------------------------------
NAMES = ["AAA", "BBB", "CCC", "DDD"]


def _inputs():
    for s in ("AAA", "DDD"):
        _seed(s, spoil=_old)
    _seed("BBB")
    whole = _daily(160)
    _seed("CCC", daily=whole[50:], stored_from=whole)
    _export(NAMES)
    tails = wx._tails(lambda tf: data_sync.get_bytes(wm_served.KEY.format(tf=tf)), WED.isoformat())
    dpack = _pack(NAMES)
    return tails, dpack


def _counting(stop_after=None):
    seen = []

    def older(sym, tf, first):
        if stop_after is not None and len(seen) >= stop_after:
            raise SystemExit("the worker is redeployed")
        seen.append((sym, tf))
        return wx.older_rows(sym, tf, first)
    return older, seen


def test_r1_a_pass_a_kill_cuts_resumes_and_makes_the_same_bytes(r2, monkeypatch, tmp_path):  # noqa: F811
    tails, dpack = _inputs()
    m = _manifest()
    clean = wx.build(m, lambda: iter([dpack]), tails, frozenset())
    path = wx.journal_path(m, tails, frozenset(), None)
    monkeypatch.setattr(wx, "JOURNAL_EVERY", 1)                  # every ticker flushed (a real kill keeps < 100)
    older, seen = _counting(stop_after=5)                       # killed in the third ticker (2 tfs a ticker)
    with pytest.raises(SystemExit):
        wx.build(m, lambda: iter([dpack]), tails, frozenset(), older=older, journal=path)
    assert len(open(path, encoding="ascii").read().splitlines()) == 2, "the two finished tickers are on disk"
    older, seen = _counting()
    again = wx.build(m, lambda: iter([dpack]), tails, frozenset(), older=older, journal=path)
    assert {s for s, _ in seen} == {"CCC", "DDD"}, "only what the journal lacks is computed again"
    for tf in TFS:
        assert again[tf][0] == clean[tf][0], "the same bytes as one uninterrupted pass"
        assert again[tf][1] == clean[tf][1]
    # a third step replays everything and computes nothing
    older, seen = _counting()
    third = wx.build(m, lambda: iter([dpack]), tails, frozenset(), older=older, journal=path)
    assert seen == [] and all(third[tf][0] == clean[tf][0] for tf in TFS)


def test_r1b_past_the_budget_the_tickers_done_are_kept(r2, monkeypatch):  # noqa: F811
    tails, dpack = _inputs()
    m = _manifest()
    path = wx.journal_path(m, tails, frozenset(), None)
    clock = iter([0.0, 0.0, 0.0, 10.0, 10.0, 10.0, 10.0, 10.0])
    monkeypatch.setattr(wx.time, "monotonic", lambda: next(clock, 10.0))
    with pytest.raises(wx.OverBudget):
        wx.build(m, lambda: iter([dpack]), tails, frozenset(), deadline=5.0, journal=path)
    kept = [json.loads(x)["s"] for x in open(path, encoding="ascii").read().splitlines()]
    assert kept and kept == NAMES[:len(kept)] and len(kept) < len(NAMES)


def test_r2_other_inputs_a_torn_line_and_a_failed_ticker(r2, monkeypatch):  # noqa: F811
    tails, dpack = _inputs()
    m = _manifest()
    path = wx.journal_path(m, tails, frozenset(), None)
    assert wx.journal_path(m, tails, frozenset({"AAA"}), None) != path, "another split list: another journal"
    assert wx.journal_path(m, tails, frozenset(), "1970-01-01") != path, "another floor: another journal"
    assert wx.journal_path(_manifest(build="20261119T0200Z"), tails, frozenset(), None) != path
    # a ticker that failed is never journaled (it is tried again)
    real = wx.older_rows

    def flaky(sym, tf, first):
        if sym == "BBB":
            raise OSError("database is locked")
        return real(sym, tf, first)
    got = wx.build(m, lambda: iter([dpack]), tails, frozenset(), older=flaky, journal=path)
    assert got["W"][1]["why"].get("error-OSError") == 1
    lines = open(path, encoding="ascii").read().splitlines()
    assert sorted(json.loads(x)["s"] for x in lines) == ["AAA", "CCC", "DDD"], "a ticker that failed is not journaled"
    # a torn last line (a kill mid-write) is skipped, the rest replayed
    with open(path, "a", encoding="ascii") as f:
        f.write('{"d":"x","s":"BB')
    older, seen = _counting()
    clean = wx.build(m, lambda: iter([dpack]), tails, frozenset())
    again = wx.build(m, lambda: iter([dpack]), tails, frozenset(), older=older, journal=path)
    assert {s for s, _ in seen} == {"BBB"} and all(again[tf][0] == clean[tf][0] for tf in TFS)
    # a journal recorded against OTHER D bytes is not replayed (each record carries the D pack's sha256)
    rec = json.loads(lines[0])
    assert rec["d"] == hashlib.sha256(dpack).hexdigest()


def test_r2b_journals_are_removed_once_the_packs_are_up(r2, tmp_path):  # noqa: F811
    tails, dpack = _inputs()
    jdir = tmp_path / wx.JOURNAL_DIR
    jdir.mkdir()
    (jdir / "20261101T0100Z.0123456789abcdef.jsonl").write_text("{}\n", encoding="ascii")
    m = _manifest(tfs={"D": {"key": "x", "sha256": hashlib.sha256(dpack).hexdigest()}})
    r2[LATEST] = json.dumps(m).encode()
    wx.journals_drop(keep_build=BUILD)
    assert os.listdir(jdir) == [], "another build's journal is removed when a step begins"
    out = wx.after_publish(m, lambda: iter([dpack]))
    assert set(out["tfs"]) == {"D", "W", "M"} and os.listdir(jdir) == [], "its own once its packs are up"


def test_r2c_the_step_writes_its_journal_and_resumes_it(r2, monkeypatch, tmp_path):  # noqa: F811
    tails, dpack = _inputs()
    m = _manifest(tfs={"D": {"key": "x", "sha256": hashlib.sha256(dpack).hexdigest()}})
    r2[LATEST] = json.dumps(m).encode()
    monkeypatch.setattr(wx, "JOURNAL_EVERY", 1)
    from api.services import bars_sqlite
    real, n = bars_sqlite.get_first_ts, []                       # (read once per ticker and timeframe, in `older_rows`)

    def killed(sym, tf):
        if tf == "D":                                            # (its daily's first day, beside it)
            return real(sym, tf)
        if len(n) >= 3:
            raise SystemExit("redeploy")
        n.append(sym)
        return real(sym, tf)
    monkeypatch.setattr(bars_sqlite, "get_first_ts", killed)
    with pytest.raises(SystemExit):
        wx.after_publish(m, lambda: iter([dpack]))
    assert os.listdir(tmp_path / wx.JOURNAL_DIR), "the step's journal is on disk"
    seen = []
    monkeypatch.setattr(bars_sqlite, "get_first_ts", lambda sym, tf: tf != "D" and seen.append(sym) or real(sym, tf))
    out = wx.after_publish(m, lambda: iter([dpack]))
    assert set(out["tfs"]) == {"D", "W", "M"}
    # the pass the kill cut (the version 1 one when both are built) resumes at BBB; AAA is read again only by a pass
    # that had not begun (the version 2 one)
    assert seen[:2] == ["BBB", "BBB"], seen
    assert seen.count("AAA") == (2 if ffseed.dual_v1_enabled() else 0)


# ---- P: the pre-warm yields ---------------------------------------------------------------------------------------------
HOLIDAY = datetime(2026, 12, 25, 9, 0, tzinfo=ffseed.ET).timestamp()       # inside the pre-warm's window, no session


def test_p1_the_refresh_pass_yields_to_a_seed_build_for_a_bounded_time(capsys, monkeypatch):
    monkeypatch.delenv(bars_prewarm.SEED_YIELD_ENV, raising=False)
    st, busy = {}, [True]
    b = lambda: busy[0]                                         # noqa: E731
    y = lambda t: bars_prewarm.yield_to_seed_build(st, t, b, limit=100, wall=HOLIDAY)   # noqa: E731
    assert y(0.0) is True
    assert y(99.0) is True
    assert y(100.0) is False, "bounded: past it the pass runs"
    assert y(400.0) is False
    busy[0] = False
    assert y(500.0) is False and st == {}
    busy[0] = True
    assert y(600.0) is True, "a new build: a new bound"
    out = capsys.readouterr().out
    assert out.count("waits for it") == 2 and out.count("refreshing anyway") == 1
    # the loop asks it, and the seed's own flag is what it reads
    src = Path(bars_prewarm.__file__).read_text(encoding="utf-8")
    assert "if yield_to_seed_build(_seed_yield, _t.monotonic()):\n                continue" in src.replace("\r\n", "\n")
    ffseed._building.set()
    try:
        assert bars_prewarm._seed_building() is True
    finally:
        ffseed._building.clear()
    assert bars_prewarm._seed_building() is False


# ---- N: the measured need ---------------------------------------------------------------------------------------------
def _ts(iso):
    return datetime.fromisoformat(iso).timestamp()


def test_n1_a_contended_step_never_sets_the_next_room(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    rec = tmp_path / ffseed._WM_SECS_FILE
    # production's record after 12-25 (written before this change: one measure): the holiday step, 12:10-13:43 ET
    rec.write_text(json.dumps({"secs": 5593.0, "build": "20261225T1302Z", "at": _ts("2026-12-25T17:43:25+00:00")}))
    assert ffseed.wm_need_s() == ffseed.WM_DEFAULT_S, "judged by its own clock: inside the pre-warm's window"
    # the night's step before it (23:18-23:37 ET): a measure
    rec.write_text(json.dumps({"secs": 1178.9, "build": "20261225T0346Z", "at": _ts("2026-12-25T04:37:44+00:00")}))
    night = 1178.9 * 1.25 + 120
    assert ffseed.wm_need_s() == night
    # ...and the holiday step noted after it moves nothing
    ffseed.note_wm_secs(5593.0, "20261225T1302Z", at=_ts("2026-12-25T17:43:25+00:00"))
    runs = json.loads(rec.read_text())["runs"]
    assert [r["contended"] for r in runs] == [False, True]
    assert ffseed.wm_need_s() == night
    # THE 12-26 NIGHT: the first manifest waits for its W / M no longer than master's normal night (2 x need)
    from api.services import ffseed_intraday
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: _ts("2026-12-29T09:00:00+00:00"))
    monkeypatch.delenv(ffseed.WM_BUDGET_ENV, raising=False)
    monkeypatch.delenv(ffseed.WM_FIRST_ENV, raising=False)
    budget, why = ffseed.wm_first_budget(WED, 0.0, now=_ts("2026-12-27T04:18:00+00:00"))
    assert why == "" and budget == 2 * night and budget < 54 * 60, budget
    # what master did with that record: the last measure, 5,593 s -> the 90-minute bound -> a 3 h cap
    assert min(90 * 60.0, 5593 * 1.25 + 120) * 2 == 3 * 3600
    # one slow QUIET night is outvoted by the median
    for s in (1200.0, 1250.0, 4000.0):
        ffseed.note_wm_secs(s, at=_ts("2026-12-27T04:30:00+00:00"))
    assert ffseed.wm_need_s() == 1225.0 * 1.25 + 120


def test_n1b_the_pre_warms_boot_pass_is_contention_too(monkeypatch):
    t = _ts("2026-12-27T04:30:00+00:00")                       # Sat 23:30 ET: outside the window
    monkeypatch.setitem(bars_prewarm._PREWARM_STATE, "phase", "steady")
    assert ffseed._wm_contended(t - 600, t) is False
    monkeypatch.setitem(bars_prewarm._PREWARM_STATE, "phase", "boot")
    assert ffseed._wm_contended(t - 600, t) is True
    monkeypatch.setitem(bars_prewarm._PREWARM_STATE, "phase", "steady")
    assert ffseed._wm_contended(_ts("2026-12-24T14:00:00+00:00"), _ts("2026-12-24T14:10:00+00:00")) is True


# ---- S: the rig ---------------------------------------------------------------------------------------------------------
@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_s1_the_rig_stops_at_once_when_the_server_names_no_w_m():
    lib = (REPO / "scripts" / "proofs" / "switch-rig" / "lib.mjs").as_uri()
    js = f"""
import {{ serverLacks, serverLacksWhy }} from {json.dumps(lib)}
const req = ['D', 'W', 'M', 'x5']
const main = (tfs) => ({{ status: 200, build: '20261225T1302Z', tfs }})
const out = {{
  none: serverLacks(main({{ D: {{}}, '5': {{}} }}), req),
  onlyW: serverLacks(main({{ D: {{}}, W: {{}} }}), req),
  both: serverLacks(main({{ D: {{}}, W: {{}}, M: {{}} }}), req),
  unread: serverLacks({{ status: 503 }}, req),
  notAsked: serverLacks(main({{ D: {{}} }}), ['D', 'x5']),
  why: serverLacksWhy(['W', 'M'], main({{}})),
}}
console.log(JSON.stringify(out))
"""
    got = json.loads(subprocess.run(["node", "--input-type=module", "-e", js], capture_output=True, text=True,
                                    check=True, timeout=60).stdout)
    assert got == {"none": ["W", "M"], "onlyW": ["M"], "both": [], "unread": [], "notAsked": [],
                   "why": "server names no W / M (build 20261225T1302Z)"}
    src = (REPO / "scripts" / "proofs" / "switch-rig" / "sweep.mjs").read_text(encoding="utf-8").replace("\r\n", "\n")
    body = src.split("async function waitForPacks() {", 1)[1].split("\n}\n", 1)[0]
    stop = body.index("throw new Error(serverLacksWhy(lacks, want))")
    assert stop < body.index("await seedBoard()") and stop < body.index("for (;;)"), "before any wait"


def test_p2_never_in_the_regular_session_never_by_importing_the_seed_and_a_switch(monkeypatch):
    import sys
    monkeypatch.delenv(bars_prewarm.SEED_YIELD_ENV, raising=False)
    busy = lambda: True                                         # noqa: E731
    rth = datetime(2026, 12, 24, 10, 0, tzinfo=ffseed.ET).timestamp()      # a trading day's regular session
    st = {}
    assert bars_prewarm.yield_to_seed_build(st, 0.0, busy, wall=rth) is False, "members' bars come first"
    assert st == {}
    after = datetime(2026, 12, 24, 13, 30, tzinfo=ffseed.ET).timestamp()   # 12-24 is an early close (13:00)
    assert bars_prewarm.yield_to_seed_build(st, 0.0, busy, wall=after) is True
    monkeypatch.setattr(bars_prewarm._time, "time", lambda: rth)
    assert bars_prewarm.yield_to_seed_build({}, 0.0, busy) is False, "the wall clock by default"
    monkeypatch.setattr(bars_prewarm._time, "time", lambda: after)
    assert bars_prewarm.yield_to_seed_build({}, 0.0, busy) is True
    monkeypatch.setenv(bars_prewarm.SEED_YIELD_ENV, "0")
    assert bars_prewarm.yield_to_seed_build({}, 0.0, busy, wall=HOLIDAY) is False, "PREWARM_SEED_YIELD=0: off"
    # the seed module is read only where it is loaded already (bars-api never loads it): asked in a fresh interpreter
    # that loaded the pre-warm alone, it answers "nothing is building" and the seed is still not loaded
    js = ("import sys; from api.services import bars_prewarm as p; b = p._seed_building(); "
          "print(b, 'api.services.ffseed' in sys.modules)")
    got = subprocess.run([sys.executable, "-c", js], cwd=REPO, capture_output=True, text=True, timeout=120,
                         env={**os.environ, "DATA_DIR": os.environ.get("DATA_DIR", "")})
    assert got.stdout.strip().splitlines()[-1:] == ["False False"], (got.stdout[-500:], got.stderr[-2000:])


# ---- H4-H8 (review of #6493): the hold never reaches the session; the switch releases it; its publish ---------------------
THU = datetime(2026, 11, 19, tzinfo=ffseed.ET)


def _held_now(night, monkeypatch, **kw):
    _export(["AAA"])
    _hold_published(night)
    _not_in_budget(monkeypatch)
    ffseed.build_and_publish(asof=WED)
    assert ffseed.held_build() == BUILD and night["said"] == []
    calls = []
    monkeypatch.setattr(wx, "for_held", lambda m, *a, **k: calls.append(k.get("deadline")) or kw.get("done", False))
    return calls


def _held_at(ts, d_ready=None, **manifest):
    """The record of the hold in place, as if it began at `ts` (its D ready at `d_ready`, default then; its manifest
    updated with `manifest`)."""
    st = ffseed.read_held()
    st["at"] = ts
    st["d_ready_at"] = ts if d_ready is None else d_ready
    st["manifest"].update(manifest)
    with open(ffseed._held_path(), "w", encoding="ascii") as fh:
        json.dump(st, fh)


def _released(night):
    """The held manifest went out as it is; outside the session the same turn's step then adds its W / M (master's
    path: one more manifest, of the same build)."""
    assert night["said"], "published"
    out = night["said"][0][0]
    assert out["build"] == BUILD and set(out["tfs"]) == {"D"}, "AS IT IS: the new D, W / M from the server"
    assert all(s[0]["build"] == BUILD for s in night["said"]) and len(night["said"]) <= 2
    assert ffseed.read_held() is None
    return out


def test_h4_a_held_build_is_published_as_it_is_at_0925_even_in_the_regular_session(night, monkeypatch, caplog):
    calls = _held_now(night, monkeypatch)
    assert ffseed.wm_step(THU.replace(hour=8)) is False and night["said"] == [], "the next turn is before 09:25: held"
    assert len(calls) == 1
    # a worker that comes back at 09:40 (the regular session): released before the session's gate, its W / M not built
    assert ffseed.wm_step(THU.replace(hour=9, minute=40)) is False
    _released(night)
    assert len(calls) == 1 and len(night["said"]) == 1, "no W / M build in the session"
    assert "a hold never keeps the old D into it" in caplog.text


def test_h4b_the_extended_open_is_the_release_when_it_is_sooner(night, monkeypatch):
    from api.services import ffseed_intraday
    calls = _held_now(night, monkeypatch)
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: THU.replace(hour=4).timestamp())
    assert ffseed.release_at(WED) == THU.replace(hour=4).timestamp()
    ffseed.wm_step(THU.replace(hour=2))
    assert night["said"] == [] and len(calls) == 1
    assert abs(calls[0] - (time.monotonic() + 2 * 3600)) < 60, "its W / M build stops at the release"
    ffseed.wm_step(THU.replace(hour=4, minute=1))
    _released(night)


def test_h4c_a_turn_whose_next_turn_is_too_late_releases_it_now(night, monkeypatch):
    from api.services import ffseed_intraday
    _held_now(night, monkeypatch)
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: THU.replace(hour=4).timestamp())
    ffseed.wm_step(THU.replace(hour=4) - timedelta(seconds=ffseed._SLEEP_SECONDS + 60))
    assert night["said"] == []
    ffseed.wm_step(THU.replace(hour=4) - timedelta(seconds=ffseed._SLEEP_SECONDS - 60))
    _released(night)


def test_h5_the_switch_off_releases_a_hold_in_place_and_its_prune_protection(night, monkeypatch):
    calls = _held_now(night, monkeypatch)
    monkeypatch.setenv(ffseed.WM_HOLD_ENV, "0")
    assert ffseed.held_build() is None, "no prune protection with the switch off"
    ffseed.wm_step(AFTER)
    out = _released(night)
    assert calls == [] and out["build"] == BUILD


def test_h6_its_publish_records_its_refusals_and_a_gated_retry_waits_for_the_hold(night, monkeypatch):
    from api.services import ffseed_intraday
    calls = _held_now(night, monkeypatch, done=True)
    monkeypatch.setattr(ffseed_intraday, "enabled", lambda: True)
    monkeypatch.setattr(ffseed_intraday, "cannot_run", lambda asof, ts: None)
    ffseed._write_retry({"asof": WED.isoformat(), "tries": 0, "tfs": ["5"]})
    assert ffseed.gated_retry_due(AFTER) is None, "a retry would replace the hold mid-W / M"
    noted = []
    monkeypatch.setattr(ffseed, "note_refused", lambda asof, m, **k: noted.append((asof, m["build"])))
    assert ffseed.wm_step(AFTER) is True and len(calls) == 1
    assert noted == [(WED, BUILD)], "the held build's refusals are recorded once it is out"
    assert ffseed.gated_retry_due(AFTER) == WED, "no hold: the retry is due again"


def test_h7_the_held_publish_is_checked_and_uploaded_under_the_manifest_lock(night, monkeypatch):
    _held_now(night, monkeypatch, done=True)
    real_lock, inside, seen = ffseed._MANIFEST_LOCK, [False], []

    class Lock:
        def __enter__(self):
            real_lock.acquire()
            inside[0] = True

        def __exit__(self, *a):
            inside[0] = False
            real_lock.release()
    monkeypatch.setattr(ffseed, "_MANIFEST_LOCK", Lock())
    put = data_sync.put_bytes
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, d, kind=None: (seen.append(inside[0]) if k == LATEST else 0)
                        or put(k, d, kind))
    real_read = ffseed._read_published_manifest
    reads = []
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: reads.append(inside[0]) or real_read())
    assert ffseed.wm_step(AFTER) is True
    assert seen == [True] and True in reads, "the base is read and the manifest put inside the lock"


def test_h8_the_proofs_and_the_journal_removal_follow_the_held_manifest(night, monkeypatch):
    _held_now(night, monkeypatch, done=True)
    at = {}
    monkeypatch.setattr(ffseed, "_prove_no_rows_after_publish", lambda: at.setdefault("proofs", len(night["said"])))
    real_drop = wx.journals_drop
    monkeypatch.setattr(wx, "journals_drop", lambda **k: at.setdefault("drop", (len(night["said"]), k)) and None
                        or real_drop(**k))
    put = data_sync.put_bytes
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, d, kind=None: False if k == LATEST else put(k, d, kind))
    assert ffseed.wm_step(AFTER) is False and at == {}, "an upload that fails: nothing after it runs, still held"
    assert ffseed.held_build() == BUILD
    monkeypatch.setattr(data_sync, "put_bytes", put)            # (the fixture's: it records each manifest in `said`)
    assert ffseed.wm_step(AFTER) is True
    assert at == {"proofs": 1, "drop": (1, {"only_build": BUILD})}


# ---- R3-R6 (review of #6493): the journal ---------------------------------------------------------------------------------
def test_r3_a_resumed_step_is_timed_as_its_attempts_together(r2, monkeypatch, tmp_path):  # noqa: F811
    """Round 4 (R4-4): neither its own fraction (it would shrink the room) nor nothing (the need would freeze at an old
    figure, every night overrunning its budget and resuming): the attempts' SUM, contended if any part was."""
    tails, dpack = _inputs()
    m = _manifest(tfs={"D": {"key": "x", "sha256": hashlib.sha256(dpack).hexdigest()}})
    r2[LATEST] = json.dumps(m).encode()
    monkeypatch.setattr(wx, "JOURNAL_EVERY", 1)
    noted = []
    monkeypatch.setattr(ffseed, "note_wm_secs", lambda secs, build=None, **k: noted.append((build, secs,
                                                                                            k.get("contended"))))
    monkeypatch.setattr(ffseed, "_wm_contended", lambda a, e: a == 1000.0)     # (the earlier attempt's span below)
    from api.services import bars_sqlite
    real, n = bars_sqlite.get_first_ts, []

    def killed(sym, tf):
        if tf == "D":                                            # (its daily's first day, beside it)
            return real(sym, tf)
        if len(n) >= 3:
            raise SystemExit("redeploy")
        n.append(sym)
        return real(sym, tf)
    monkeypatch.setattr(bars_sqlite, "get_first_ts", killed)
    with pytest.raises(SystemExit):
        wx.after_publish(m, lambda: iter([dpack]))
    jdir = tmp_path / wx.JOURNAL_DIR
    spans = sorted(p for p in os.listdir(jdir) if p.endswith(".t"))
    assert spans, "the killed attempt left its span beside its journal"
    for p in spans:
        a, e = json.loads((jdir / p).read_text(encoding="ascii").splitlines()[-1])
        assert 0 <= e - a < 60 and abs(e - time.time()) < 60, "its [start, last flush], wall clock"
    for p in spans:                                              # say it ran 600 s, inside the pre-warm's window
        with open(jdir / p, "w", encoding="ascii") as fh:
            fh.write("[1000.0, 1600.0]\n")
    monkeypatch.setattr(bars_sqlite, "get_first_ts", real)
    assert set(wx.after_publish(m, lambda: iter([dpack]))["tfs"]) == {"D", "W", "M"}
    assert len(noted) == 1 and noted[0][0] == BUILD
    used = 1 if not ffseed.dual_v1_enabled() else len(spans)     # (the passes that replayed something)
    assert 600 * used <= noted[0][1] < 600 * len(spans) + 60, noted
    assert noted[0][2] is True, "contended where any part was"
    r2[LATEST] = json.dumps(m).encode()
    noted.clear()
    wx.after_publish(m, lambda: iter([dpack]))                    # its journal is gone: a whole step, its own time
    assert len(noted) == 1 and noted[0][1] < 60 and noted[0][2] is None


def test_r4_the_journal_is_kept_until_the_manifest_naming_its_packs_is_out(r2, monkeypatch, tmp_path):  # noqa: F811
    tails, dpack = _inputs()
    m = _manifest(tfs={"D": {"key": "x", "sha256": hashlib.sha256(dpack).hexdigest()}})
    r2[LATEST] = json.dumps(m).encode()
    put = data_sync.put_bytes
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, d, kind=None: False if k == LATEST else put(k, d, kind))
    out = wx.after_publish(m, lambda: iter([dpack]))
    assert set(out["tfs"]) == {"D"} and os.listdir(tmp_path / wx.JOURNAL_DIR), "the upload failed: the journal stays"
    assert wx.for_held(dict(m), lambda: iter([dpack])) is True
    assert os.listdir(tmp_path / wx.JOURNAL_DIR), "for_held names them; the caller removes it once the manifest is out"
    src = Path(ffseed.__file__).read_text(encoding="utf-8").replace("\r\n", "\n")
    tail = src.split("    m = _publish_manifest(built[\"manifest\"], keep)\n", 1)[1].split("\ndef prune(", 1)[0]
    assert "journals_drop(only_build=m[\"build\"])" in tail, "build_and_publish removes it after its manifest"


@pytest.mark.parametrize("fn", ["exceptions", "derive", "_rows", "split_window", "older_rows", "_seam_refuses"])
def test_r5_the_journal_key_carries_the_deciding_code(r2, monkeypatch, fn):  # noqa: F811
    tails, _dpack = _inputs()
    m = _manifest()
    monkeypatch.setattr(wx, "_CODE_KEY", [])
    path = wx.journal_path(m, tails, frozenset(), None)
    owner = ffseed if fn == "_seam_refuses" else wx
    real = getattr(owner, fn)
    monkeypatch.setattr(owner, fn, lambda *a, **k: real(*a, **k))   # other code
    monkeypatch.setattr(wx, "_CODE_KEY", [])
    assert wx.journal_path(m, tails, frozenset(), None) != path, f"a redeploy that changed {fn} replays nothing"
    monkeypatch.setattr(owner, fn, real)
    monkeypatch.setattr(wx, "_CODE_KEY", [])
    assert wx.journal_path(m, tails, frozenset(), None) == path, "the same code: the same journal"


def test_r6_two_records_of_a_ticker_merge_a_torn_line_ends_and_the_switch(r2, monkeypatch, tmp_path):  # noqa: F811
    p = str(tmp_path / wx.JOURNAL_DIR / "b.k.jsonl")
    os.makedirs(os.path.dirname(p))
    with open(p, "w", encoding="ascii", newline="") as f:
        f.write('{"d":"x","s":"AAA","o":{"W":["fresh",[]]}}\n{"d":"x","s":"AAA","o":{"M":["fresh",[]]}}\n{"d":"x","s":"BB')
    jr = wx._Journal(p)
    assert set(jr.get("x", "AAA")) == {"W", "M"}, "a ticker's timeframes decided by two steps are both replayed"
    jr.put("x", "CCC", {"W": ["fresh", []]})
    jr.close()
    again = wx._Journal(p)
    again.close()
    assert again.get("x", "CCC") == {"W": ["fresh", []]}, "the record after a torn line is not glued onto it"
    monkeypatch.setenv(wx.JOURNAL_ENV, "0")
    tails, _dpack = _inputs()
    assert wx.journal_path(_manifest(), tails, frozenset(), None) is None, "FFSEED_WM_JOURNAL=0: no journal"


# ---- H9-H10 (round 2 of the review): the hold is capped by the W / M need, and a pending retry keeps its window --------
def test_h9_a_hold_lasts_at_most_twice_the_w_m_need_and_never_less_than_45_minutes(night, monkeypatch):
    calls = _held_now(night, monkeypatch)
    _held_at(AFTER.timestamp())
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 35 * 60.0)
    st = ffseed.read_held()
    assert ffseed.hold_until(st) == AFTER.timestamp() + 70 * 60, "2 x the need (a holiday: not until the next session)"
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 10 * 60.0)
    assert ffseed.hold_until(st) == AFTER.timestamp() + ffseed.HOLD_MIN_S, "never less than 45 minutes"
    ffseed.wm_step(AFTER + timedelta(minutes=5))
    assert night["said"] == [] and len(calls) == 1, "inside the cap: held, its W / M being built"
    assert abs(calls[0] - (time.monotonic() + 40 * 60)) < 60, "its W / M build stops at the cap"
    ffseed.wm_step(AFTER + timedelta(minutes=45))
    _released(night)
    assert len(calls) == 1


def test_h10_a_pending_gated_retry_keeps_its_window_and_runs_once_the_hold_is_out(night, monkeypatch):
    from api.services import ffseed_intraday
    calls = _held_now(night, monkeypatch)
    gap = (AFTER + timedelta(hours=6)).timestamp()
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: gap)
    monkeypatch.setattr(ffseed_intraday, "enabled", lambda: True)
    monkeypatch.setattr(ffseed_intraday, "cannot_run", lambda asof, ts: None if ts < gap else "a later session")
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 35 * 60.0)
    _held_at(gap - 3600)                                         # a hold that would last to the gap's close
    assert ffseed.hold_until(ffseed.read_held()) == gap, "no retry pending: until the gap closes"
    # ...and one that would end 50 min before it; the held build refused the 5m too (what a retry is for)
    _held_at(gap - 2 * 3600, refused={"5": {"reason": "the vendor's tail is short"}})
    st = ffseed.read_held()
    assert ffseed.hold_until(st) == gap - 50 * 60
    ffseed._write_retry({"asof": WED.isoformat(), "tries": 0, "tfs": ["5"]})
    assert ffseed.hold_until(st) == gap - ffseed.HOLD_RETRY_ROOM_S, "a retry pending: it keeps its room"
    early = datetime.fromtimestamp(gap - 2 * 3600 + 60, ffseed.ET)
    assert ffseed.gated_retry_due(early) is None, "the hold is building its W / M"
    now = datetime.fromtimestamp(gap - ffseed.HOLD_RETRY_ROOM_S + 60, ffseed.ET)
    ffseed.wm_step(now)
    _released(night)
    assert calls == []
    assert ffseed.gated_retry_due(now) == WED, "the hold is out: the retry runs inside the gap"


# ---- H11 (round 3 of the review, coordinator's ruling): never an old D more than 70 minutes after the new D is ready ---
def test_h11_the_hold_ends_70_minutes_after_the_d_was_ready_whatever_the_w_m_need(night, monkeypatch):
    calls = _held_now(night, monkeypatch)
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 90 * 60.0)          # the need at its clamp: 2 x = 3 h
    ready = AFTER.timestamp() - 20 * 60                                 # the D was ready 20 min before the hold began
    _held_at(AFTER.timestamp(), d_ready=ready)
    assert ffseed.hold_until(ffseed.read_held()) == ready + ffseed.D_STALE_MAX_S == ready + 70 * 60
    ffseed.wm_step(datetime.fromtimestamp(ready + 69 * 60 - ffseed._SLEEP_SECONDS - 60, ffseed.ET))
    assert night["said"] == [] and len(calls) == 1, "inside the 70 minutes: held"
    assert abs(calls[0] - (time.monotonic() + ffseed._SLEEP_SECONDS + 60 + 60)) < 60, "its W / M build stops there"
    ffseed.wm_step(datetime.fromtimestamp(ready + 70 * 60, ffseed.ET))
    _released(night)


def test_h11b_the_first_manifest_wait_is_never_longer_than_70_minutes(monkeypatch):
    from api.services import ffseed_intraday
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: time.time() + 12 * 3600)
    monkeypatch.delenv(ffseed.WM_FIRST_ENV, raising=False)
    monkeypatch.delenv(ffseed.WM_BUDGET_ENV, raising=False)
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 90 * 60.0)
    assert ffseed.wm_first_budget(WED) == (ffseed.D_STALE_MAX_S, ""), "2 x the clamp would be 3 h"
    monkeypatch.setenv(ffseed.WM_BUDGET_ENV, str(4 * 3600))
    assert ffseed.wm_first_budget(WED) == (ffseed.D_STALE_MAX_S, ""), "whatever the variable says"
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 20 * 60.0)
    monkeypatch.delenv(ffseed.WM_BUDGET_ENV)
    assert ffseed.wm_first_budget(WED) == (45 * 60.0, ""), "a normal night: unchanged"


def test_h11c_the_wait_and_the_hold_count_from_one_instant_the_d_ready(night, monkeypatch):
    """The first-manifest wait of a rebuild that is then held is part of the 70 minutes: the record carries when the D
    was ready (before the wait), and the hold ends 70 minutes after THAT."""
    _export(["AAA"])
    _hold_published(night)
    real_time, skew = time.time, [0.0]
    monkeypatch.setattr(ffseed.time, "time", lambda: real_time() + skew[0])

    def waits(m, *a, **k):                                            # the wait spends 50 minutes, then gives up
        skew[0] += 50 * 60
        return False
    monkeypatch.setattr(wx, "before_publish", waits)
    ffseed.build_and_publish(asof=WED)
    st = ffseed.read_held()
    assert st["at"] - st["d_ready_at"] >= 50 * 60 - 5, "the D was ready before the wait"
    assert ffseed.hold_until(st) <= st["d_ready_at"] + ffseed.D_STALE_MAX_S <= st["at"] + 20 * 60 + 5


# ---- Round 4 of the review: the journal outlives a manifest WITHOUT W / M; the eth reserve is part of the 70 minutes ----
def _journal_of(build):
    d = os.path.join(os.environ["DATA_DIR"], wx.JOURNAL_DIR)
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, f"{build}.0123456789abcdef.jsonl")
    with open(p, "w", encoding="ascii") as fh:
        fh.write('{"d":"x","s":"AAA","o":{"W":["fresh",[]]}}\n')
    return p


def test_r7_a_manifest_without_w_m_keeps_the_journal_after_publish_resumes_from(night, monkeypatch):
    """R4-1: a missed budget (published without W / M) and a hold released as it is both leave the build's journal, so
    `after_publish` resumes the step instead of beginning again at the first ticker."""
    _export(["AAA"])
    _hold_published(night, asof="2026-11-17")                      # a NEW session: published at once, W / M after
    _not_in_budget(monkeypatch)
    p = _journal_of(BUILD)
    m = ffseed.build_and_publish(asof=WED)
    assert set(m["tfs"]) == {"D"} and os.path.exists(p), "the missed budget's journal is kept"


def test_r7b_a_hold_released_as_it_is_keeps_the_journal(night, monkeypatch):
    _held_now(night, monkeypatch)
    p = _journal_of(BUILD)
    monkeypatch.setenv(ffseed.WM_HOLD_ENV, "0")                    # released as it is at the next turn
    monkeypatch.setattr(wx, "after_publish", lambda m, *a, **k: m)   # (the step that would resume it: not here)
    ffseed.wm_step(AFTER)
    _released(night)
    assert os.path.exists(p), "released without W / M: the journal stays for the step"


def test_h12_the_pre_open_eth_reserve_comes_out_of_the_70_minutes(night, monkeypatch):
    """R4-2: the 70 minutes run until members HAVE the new D: the pre-open publishes its eth packs (`wm_reserve_s`) after
    the wait and before its release, so the wait is capped at 70 min less that, and a hold that could not end in time
    is not taken (published as it is)."""
    _export(["AAA"])
    _hold_published(night)
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 90 * 60.0)
    reserve = 8 * 60.0
    seen, real_time, skew = [], time.time, [0.0]
    monkeypatch.setattr(ffseed.time, "time", lambda: real_time() + skew[0])

    def waits(m, *a, deadline=None, **k):                          # the wait spends all it is given, then gives up
        seen.append(deadline - time.monotonic())
        skew[0] += seen[-1]
        return False
    monkeypatch.setattr(wx, "before_publish", waits)
    m = ffseed.build_and_publish(asof=WED, wm_reserve_s=reserve)
    assert len(seen) == 1 and ffseed.D_STALE_MAX_S - reserve - 5 <= seen[0] <= ffseed.D_STALE_MAX_S - reserve
    assert ffseed.read_held() is None and m["build"] == BUILD and set(m["tfs"]) == {"D"}, "not held: out as it is"
    assert night["said"][0][0]["build"] == BUILD


def test_h12b_a_hold_with_time_left_after_the_reserve_is_still_taken(night, monkeypatch):
    _export(["AAA"])
    _hold_published(night)
    _not_in_budget(monkeypatch)
    m = ffseed.build_and_publish(asof=WED, wm_reserve_s=8 * 60.0)
    assert m.get("held_build") == BUILD and night["said"] == []


def test_h13_a_budget_variable_above_the_cap_is_said(monkeypatch, caplog):
    from api.services import ffseed_intraday
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: time.time() + 12 * 3600)
    monkeypatch.delenv(ffseed.WM_FIRST_ENV, raising=False)
    monkeypatch.setenv(ffseed.WM_BUDGET_ENV, str(3 * 3600))
    assert ffseed.wm_first_budget(WED)[0] == ffseed.D_STALE_MAX_S
    assert f"{ffseed.WM_BUDGET_ENV}=10800 is above D_STALE_MAX_S" in caplog.text
    caplog.clear()
    monkeypatch.setenv(ffseed.WM_BUDGET_ENV, str(30 * 60))
    assert ffseed.wm_first_budget(WED)[0] == 30 * 60 and "is above D_STALE_MAX_S" not in caplog.text


def test_h14_a_restart_in_the_first_manifest_wait_finds_the_hold(night, monkeypatch):
    """R4-3: a rebuild that would be held is recorded BEFORE the wait (with `d_ready_at`), so a worker killed in the wait
    resumes it at its first turn; one that is then named (or not held) leaves no record."""
    _export(["AAA"])
    _hold_published(night)

    def killed(m, *a, **k):
        assert ffseed.held_build() == BUILD and ffseed.read_held()["d_ready_at"] <= time.time()
        raise SystemExit("redeploy")
    monkeypatch.setattr(wx, "before_publish", killed)
    with pytest.raises(SystemExit):
        ffseed.build_and_publish(asof=WED)
    assert night["said"] == [] and ffseed.held_build() == BUILD, "the restart finds the hold"
    monkeypatch.setattr(wx, "for_held", lambda m, *a, **k: True)
    assert ffseed.wm_step(AFTER) is True and night["said"][0][0]["build"] == BUILD
    # named in the wait: published with them, no record left behind
    ffseed._clear_held()
    night["said"].clear()
    _hold_published(night)
    monkeypatch.setattr(wx, "before_publish", _REAL_BEFORE)
    m = ffseed.build_and_publish(asof=WED)
    assert set(m["tfs"]) == {"D", "W", "M"} and ffseed.read_held() is None
