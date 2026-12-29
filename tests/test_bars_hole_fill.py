"""A newest-N read cut at an unproven gap is filled or proved in the background (bars_hole_fill.py; BARS_HOLE_FILL, off).

Production 2026-12-19 (bench GETs + Massive's own answer, C:/uct-runs/builders/HANDOFF-l10.md): 59 of 69 thin series were
short on REST, cut by `bars_fetch._contiguous_tail` at a > 7-day gap nothing proved; LLDR 60m answered 23 rows where
Massive holds ~160 more behind an 8-day gap, OTGAW 60m healed 7 -> 349 rows after one `to=` read filled its hole.
Rebuilt 2026-12-28: off by default, add-only inside the stretch, a proof only on a complete answer read back with no
hole and never before the series' company floor, every write logged for `undo`. Synthetic store, fake provider.
After the review of #6725:
  (R1) nothing is written unless the vendor's answer agrees with the rows held at both ends of the stretch (A), and a
       split pending or declared near the stretch refuses the read (S);
  (R2) the rows are logged BEFORE they are written (U4-U7);
  (R4) a cut read asks only with its own switch (H7).

  H0  off by default; only the exact "dry" and "1" arm it
  H1  a cut read queues ONE job for the gap it was cut at (and an uncut read queues nothing)
  H2  dedupe while queued, then a per-series cooldown; the sweep's claim and a read's job never share a series
  H3  a global budget of vendor reads per minute (a job waits for it, never the member)
  H4  LEADER only: a follower hands the ask to the leader (send_kick) and never reads the vendor
  H5  dry reads the vendor and writes nothing; on ADDS ONLY the bars inside the stretch the store lacks, and proves
  H6  the proof: a complete answer, every bar of it read back, never re-read once proven
  H7  off / not bars-api / a seed build / BARS_HOLE_FILL_ON_READ not exactly 1 (unset too): nothing queued
  H8  `_fetch_intraday_range` hands `facts` down to the 15m base read of a 60m ask
  H9  one job walks the read's next older cut (rounds)
  R   what is never read: wide, dense, no floor, before the floor, a stale daily, a known hole; and the hole rule
  S   a split not settled, or declared on or after the stretch's older day: never read
  A   the answer must hold the store's rows at both ends, on the store's price basis: else nothing is written
  W   the floor and the hole rule are the worker's own (ffseed_intraday), written out here and pinned equal
  Q   a silent stretch of the daily that nothing has judged since it ended may hide another company: never read across
  U   every write is logged by run BEFORE it is made, and `undo` takes exactly that run back (a killed fill too)
"""
from __future__ import annotations

import datetime as _dt
import json
from pathlib import Path

import pytest

from api.services import bars_api_roles, bars_fetch, bars_hole_fill as hf, bars_regrain, bars_sqlite, data_sync
from api.services import feature_flag_index as ffi
from tests.test_bars_no_splice import _days, _et, _h60_day, _halted, store  # noqa: F401 -- fixture + helpers

GAP = (_dt.date(2025, 3, 1), _dt.date(2025, 4, 30))          # `_halted`'s gap: 02-28 to 05-01
AFTER_MARCH = (_dt.date(2025, 3, 29), _dt.date(2025, 4, 30))  # what stays empty once `_gap_rows` (March) are in
_REAL_PENDING, _REAL_NEAR = bars_regrain._split_pending, data_sync._merge_split_near   # (the fixtures stand them down)


@pytest.fixture
def armed(store, monkeypatch, tmp_path):  # noqa: F811
    monkeypatch.setenv("BARS_HOLE_FILL", "1")
    monkeypatch.setenv("BARS_HOLE_FILL_ON_READ", "1")           # the reads' own switch (off unless set: H7)
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(hf, "_start_worker", lambda: None)      # jobs run only when a test drains them
    monkeypatch.setattr(bars_api_roles, "_role", "solo")
    _no_real_tables(monkeypatch)
    hf._reset_for_tests()
    yield
    hf._reset_for_tests()


def _no_real_tables(monkeypatch):
    """The invented tickers here must not meet the real run / company tables (CCC is in one) nor the split lists: a
    test that wants a start or a split sets it itself."""
    from api.services import bars_series_start, bars_symbol_since
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: None)
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: None)
    monkeypatch.setattr(bars_regrain, "_split_pending", lambda: set())
    monkeypatch.setattr(data_sync, "_merge_split_near", lambda ticker, floor: False)


class _Vendor:
    """A fake `_fetch_intraday_range`: answers `rows` inside the asked days and, as the vendor of record does, the rows
    THE STORE HOLDS of those days (`own`: the store got them from it; a bar of `rows` at a held key is the vendor's own
    version of that bar). `own=False`: only `rows` (a vendor that does not hold what the store holds). `clean`: is an
    empty answer a clean one; `complete`: was a non-empty one read to its end."""

    def __init__(self, rows=(), clean=True, complete=True, own=True):
        self.rows, self.clean, self.complete, self.own, self.asks = list(rows), clean, complete, own, []

    def __call__(self, ticker, tf, frm, to, raise_errors=False, facts=None):
        self.asks.append((ticker, tf, frm, to))
        lo, hi = bars_fetch._et_day_bounds(frm)[0], bars_fetch._et_day_bounds(to)[1]
        got = {b["t"]: dict(b) for b in self.rows if lo <= b["t"] <= hi}
        if self.own:
            for t, o, h, l, c, v in bars_sqlite._conn().execute(
                    "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?",
                    (ticker, tf, lo, hi)).fetchall():
                got.setdefault(t, {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v})
        got = [got[k] for k in sorted(got)]
        if facts is not None:
            if got:
                facts["complete"] = self.complete
            else:
                facts["clean_empty"] = self.clean
        return got


def _gap_rows():
    """Massive's bars inside the HALT-shaped gap (March 2025)."""
    return [b for d in _days(_dt.date(2025, 3, 3), _dt.date(2025, 3, 28)) for b in _h60_day(d, 5.5)]


def _daily(ticker, start=_dt.date(2024, 6, 3), end=_dt.date(2025, 6, 30), volume=5000, quiet=(GAP,), traded=()):
    """The store's daily of `ticker`: a bar each trading day from `start`, none inside the `quiet` stretches except on
    the `traded` days (their volume given: {day: shares})."""
    traded = dict(traded)
    rows = []
    for d in _days(start, end):
        v = traded.get(d, None if any(a <= d <= b for a, b in quiet) else volume)
        if v is not None:
            rows.append({"t": d.isoformat(), "o": 5.0, "h": 5.5, "l": 4.5, "c": 5.1, "v": v})
    bars_sqlite.put_bars(ticker, "D", rows, date_tf=True)


def _held(ticker, daily=True, **kw):
    """`_halted` (60m: January-February and May-June 2025, nothing between) with a daily that shows no trade between."""
    old, new = _halted(ticker)
    if daily:
        _daily(ticker, **kw)
    return old, new


def _cut(t):
    return len(bars_fetch.read_newest(t, "60", 5000))


def _stored(t, tf="60"):
    return {r[0]: tuple(r[1:6]) for r in bars_sqlite.get_bars(t, tf, 100000)}


def _logged(table, run=None):
    import sqlite3
    try:
        rows = bars_sqlite._conn().execute(f"SELECT * FROM {table}").fetchall()
    except sqlite3.OperationalError:
        return []
    return [r for r in rows if run is None or r[0] == run]


# ---- H0: the switch ------------------------------------------------------------------------------------------------

def test_H0_off_by_default_and_only_the_exact_values_arm_it(store, monkeypatch):  # noqa: F811
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.setattr(bars_api_roles, "_role", "solo")
    hf._reset_for_tests()
    for value, want in ((None, "off"), ("0", "off"), ("", "off"), ("on", "off"), ("true", "off"), ("yes", "off"),
                        ("2", "off"), ("dry", "dry"), (" DRY ", "dry"), ("1", "on")):
        if value is None:
            monkeypatch.delenv("BARS_HOLE_FILL", raising=False)
        else:
            monkeypatch.setenv("BARS_HOLE_FILL", value)
        assert hf.mode() == want, value
    monkeypatch.delenv("BARS_HOLE_FILL", raising=False)
    _halted("DFLT")
    _cut("DFLT")
    assert not hf._queue, "unset, a cut read queues nothing"
    assert hf.run_job("DFLT", "60", 1, 2)["why"] == "off"
    repo = Path(__file__).resolve().parents[1]
    flags = ffi.mode_flags(ffi.repo_roots(repo), repo)
    got = flags["BARS_HOLE_FILL"]
    assert got["default"] == "0" and tuple(got["allowed"]) == ("0", "dry", "1")
    got = flags["BARS_HOLE_FILL_ON_READ"]
    assert got["default"] == "0" and tuple(got["allowed"]) == ("0", "1"), "the reads' half is its own switch, off"


# ---- H1 - H4: who asks, how often, and who may ----------------------------------------------------------------------

def test_H1_a_cut_read_queues_one_job_for_its_gap(armed):
    old, new = _halted("LLDR")
    assert _cut("LLDR") == len(new)
    assert list(hf._queue) == [("LLDR", "60", old[-1]["t"], new[0]["t"], 5000)]


def test_H1c_an_uncut_read_queues_nothing(armed):
    new = [b for d in _days(_dt.date(2025, 5, 1), _dt.date(2025, 6, 30)) for b in _h60_day(d)]
    bars_sqlite.put_bars("DENS", "60", new)
    assert _cut("DENS") == len(new)
    assert not hf._queue


def test_H2_deduped_while_queued_then_cooling(armed):
    _halted("DUP")
    _cut("DUP")
    _cut("DUP")
    assert len(hf._queue) == 1 and hf.STATS["deduped"] == 1
    hf._queue.clear()
    hf._pending.clear()                              # the job ran
    _cut("DUP")
    assert not hf._queue and hf.STATS["cooling"] == 1
    hf._cooldown[("DUP", "60")] = 0.0                # the cooldown is over
    _cut("DUP")
    assert len(hf._queue) == 1


def test_H2b_the_sweeps_claim_and_a_reads_job_never_share_a_series(armed):
    _halted("SHR")
    assert hf.claim("SHR", "60") is True
    assert hf.claim("shr", "60") is False, "claimed already"
    _cut("SHR")
    assert not hf._queue, "a read cut while the sweep works the series queues no second job"
    hf.release("SHR", "60")
    _cut("SHR")
    assert not hf._queue and hf.STATS["cooling"] == 1, "the claim started the series' cooldown"
    _halted("QUE")
    _cut("QUE")
    assert hf.claim("QUE", "60") is False, "a read's job is queued for it: the sweep leaves it to that job"


def test_H3_the_budget_caps_vendor_reads_per_minute(armed, monkeypatch):
    monkeypatch.setattr(hf, "BUDGET_PER_MIN", 2)
    assert hf._take_budget(1000.0) == 0.0
    assert hf._take_budget(1000.0) == 0.0
    assert hf._take_budget(1001.0) > 0                # a third read inside the minute waits
    assert hf._take_budget(1061.0) == 0.0            # the minute has passed


def test_H3b_a_job_over_budget_waits_for_it(armed, monkeypatch):
    monkeypatch.setattr(hf, "BUDGET_PER_MIN", 1)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=False))
    slept = []

    def _sleep(s):
        slept.append(s)
        hf._spent.clear()                            # time passes
    for t in ("BUD1", "BUD2"):
        old, new = _held(t)
        assert hf.run_job(t, "60", old[-1]["t"], new[0]["t"], sleep=_sleep)["rounds"] == 1
    assert len(slept) == 1


def test_H4_a_follower_hands_the_ask_to_the_leader(armed, monkeypatch):
    old, new = _held("FOLL")                         # written as the leader (a follower never writes)
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    kicks = []
    monkeypatch.setattr(bars_api_roles, "send_kick", lambda kind, *a: kicks.append((kind,) + a))
    _cut("FOLL")
    _cut("FOLL")                                     # the follower's own burst dedupe
    assert kicks == [("holefill", "FOLL", "60", old[-1]["t"], new[0]["t"], 5000)]
    assert not hf._queue
    vendor = _Vendor(_gap_rows())                    # a vendor read that would NOT stop a follower by itself
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    with pytest.raises(bars_api_roles.LeaderOnly):
        hf.run_job("FOLL", "60", old[-1]["t"], new[0]["t"])
    with pytest.raises(bars_api_roles.LeaderOnly):
        hf.undo(None)
    assert vendor.asks == []
    monkeypatch.setattr(bars_api_roles, "_role", "leader")
    bars_api_roles._KICKS["holefill"](*kicks[0][1:])    # what the leader's /internal/kick runs
    assert list(hf._queue) == [("FOLL", "60", old[-1]["t"], new[0]["t"], 5000)]


# ---- H5: dry, and the add-only write --------------------------------------------------------------------------------

def test_H5_dry_reads_the_vendor_and_writes_nothing(armed, monkeypatch):
    monkeypatch.setenv("BARS_HOLE_FILL", "dry")
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _held("DRY")
    before = _stored("DRY")
    out = hf.run_job("DRY", "60", old[-1]["t"], new[0]["t"])
    assert len(vendor.asks) == 1 and out["vendor_rows"] == len(_gap_rows()) and out["new_rows"] == len(_gap_rows())
    assert out["why"] == "dry" and out["proved"] == 0
    assert _stored("DRY") == before
    assert bars_fetch.proven_spans("DRY", "60") == []
    assert _logged("hole_fill_rows") == [] and _logged("hole_fill_spans") == [] and _logged("hole_fill_refused") == []
    assert _cut("DRY") == len(new)


def test_H5b_on_fills_proves_and_the_read_is_whole(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    old, new = _held("ON", quiet=(AFTER_MARCH,))          # the daily trades only where the vendor has bars
    out = hf.run_job("ON", "60", old[-1]["t"], new[0]["t"])
    assert out["proved"] == 1 and out["new_rows"] == len(_gap_rows()) and out["why"] == ""
    assert _cut("ON") == len(old) + len(_gap_rows()) + len(new)
    assert bars_fetch.proven_spans("ON", "60") == [(old[-1]["t"], new[0]["t"])], "the stretch, and no more"
    assert sorted(r[3] for r in _logged("hole_fill_rows", "read")) == [b["t"] for b in _gap_rows()]
    assert [(r[1], r[2], r[3], r[4]) for r in _logged("hole_fill_spans", "read")] == [("ON", "60", old[-1]["t"], new[0]["t"])]


def test_H5c_add_only_no_held_row_is_rewritten_whatever_the_vendor_says_of_it(armed, monkeypatch):
    """Owner ruling 2026-12-26: a bar the store holds stays. The vendor answers another high, low and volume (the same
    open and close: the same bar, with more prints) for the two rows at the stretch's ends and for a held bar of the
    edge days outside it, and it has NO bar for an odd-lot row the store holds inside the stretch: none moves, and
    the fill goes on around them."""
    old, new = _held("KEEP")
    inside = {"t": _et(_dt.date(2025, 3, 14), 10, 30), "o": 7.0, "h": 7.0, "l": 7.0, "c": 7.0, "v": 3}   # an odd lot
    bars_sqlite.put_bars("KEEP", "60", [inside])
    before = _stored("KEEP")
    vendor_rows = ([b for b in _gap_rows() if b["t"] != inside["t"]]
                   + [dict(b, h=b["h"] * 1.2, l=b["l"] * 0.8, v=999) for b in (old[-2], old[-1], new[0], new[1])])
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(vendor_rows, own=False))
    older, newer = old[-1]["t"], new[0]["t"]
    out = hf.run_job("KEEP", "60", older, newer)
    after = _stored("KEEP")
    assert all(after[k] == v for k, v in before.items()), "every row held before is exactly as it was"
    added = set(after) - set(before)
    assert added == {b["t"] for b in _gap_rows()} - {inside["t"]} and all(older < k < newer for k in added)
    assert out["new_rows"] == len(added) and {r[3] for r in _logged("hole_fill_rows")} == added


def test_H5d_a_vendor_bar_of_the_edge_days_outside_the_stretch_is_never_written(armed, monkeypatch):
    """The read asks whole ET days, so the answer holds bars of the stretch's two edge days that lie OUTSIDE it. One
    the store lacks there is not this job's to add (its proof says nothing of those hours)."""
    old, new = _held("EDGE")
    older, newer = old[-1]["t"], new[0]["t"]
    before_older, after_newer = old[-3]["t"], new[1]["t"]     # 02-28 13:30 and 05-01 10:30: the store loses them
    bars_sqlite.delete_rows("EDGE", "60", [before_older, after_newer])
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(old + _gap_rows() + new))
    out = hf.run_job("EDGE", "60", older, newer)
    after = _stored("EDGE")
    assert before_older not in after and after_newer not in after
    assert out["new_rows"] == len(_gap_rows()) and all(b["t"] in after for b in _gap_rows())


# ---- H6: the proof --------------------------------------------------------------------------------------------------

def test_H6_an_answer_with_no_bar_inside_the_gap_proves_it(armed, monkeypatch):
    """The vendor holds the store's rows of the two edge days and nothing between them: a REAL gap. Nothing to add, and
    the stretch is proved (most of the cut answers measured 2026-12-19 were this)."""
    vendor = _Vendor()
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _held("EMPT")
    out = hf.run_job("EMPT", "60", old[-1]["t"], new[0]["t"])
    assert out["proved"] == 1 and out["new_rows"] == 0 and out["vendor_rows"] == 0 and len(vendor.asks) == 1
    assert _cut("EMPT") == len(old) + len(new)       # the vendor has nothing there: served through
    assert _logged("hole_fill_rows") == [] and len(_logged("hole_fill_spans", "read")) == 1


def test_H6c_never_across_a_proven_gap(armed, monkeypatch):
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _held("PROV")
    bars_fetch.note_provider_span("PROV", "60", old[0]["t"], new[-1]["t"])
    assert _cut("PROV") == len(old) + len(new) and not hf._queue
    hf.run_job("PROV", "60", old[-1]["t"], new[0]["t"])     # a job queued before the proof landed
    assert vendor.asks == []


def test_H6d_rows_not_read_to_their_end_are_added_and_prove_nothing(armed, monkeypatch):
    """A non-empty answer whose pages were not all OK, or that stopped at the page cap (`facts["complete"]` not True):
    its bars are the vendor's and are added, but it says nothing of what else the vendor holds: no proof."""
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows(), complete=False))
    old, new = _held("PART")
    out = hf.run_job("PART", "60", old[-1]["t"], new[0]["t"])
    assert out["new_rows"] == len(_gap_rows()) and out["proved"] == 0 and out["why"] == "incomplete"
    assert bars_fetch.proven_spans("PART", "60") == [] and _logged("hole_fill_spans") == []


def test_H6e_a_bar_of_the_answer_the_store_did_not_take_proves_nothing(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    real = bars_fetch._put_bars_bounded
    monkeypatch.setattr(bars_fetch, "_put_bars_bounded", lambda t, tf, rows, **kw: real(t, tf, rows[1:], **kw))
    old, new = _held("LOST")
    out = hf.run_job("LOST", "60", old[-1]["t"], new[0]["t"])
    assert out["new_rows"] == len(_gap_rows()) - 1 and out["proved"] == 0 and out["why"] == "unheld"
    assert bars_fetch.proven_spans("LOST", "60") == []
    assert len(_logged("hole_fill_rows")) == len(_gap_rows()) - 1, "the log holds exactly the rows that landed"


# ---- H7 - H9 --------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("env", [{"BARS_HOLE_FILL": "0"}, {"BARS_API_ENABLED": "0"}, {"BARS_HOLE_FILL_ON_READ": "0"},
                                 {"BARS_HOLE_FILL_ON_READ": None}, {"BARS_HOLE_FILL_ON_READ": ""},
                                 {"BARS_HOLE_FILL_ON_READ": "yes"}, {"BARS_HOLE_FILL_ON_READ": "true"}])
def test_H7_off_or_not_bars_api_or_reads_not_asked_queues_nothing(armed, monkeypatch, env):
    """R4 of the review of #6725: BARS_HOLE_FILL=1 alone (the sweep needs it) arms NO read-kicked job. A cut read asks
    only with BARS_HOLE_FILL_ON_READ exactly "1": unset, empty or any other word, nothing is queued, on the leader or
    by a follower."""
    for k, v in env.items():
        if v is None:
            monkeypatch.delenv(k, raising=False)
        else:
            monkeypatch.setenv(k, v)
    _halted("OFF")
    _cut("OFF")
    assert not hf._queue
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    kicks = []
    monkeypatch.setattr(bars_api_roles, "send_kick", lambda kind, *a: kicks.append(kind))
    _cut("OFF")
    assert kicks == [] and not hf._queue, "nor does a follower hand anything to the leader"


def test_H7b_a_seed_build_queues_nothing(armed):
    from api.services import bars_sanitize
    _halted("SEED")
    tok = bars_sanitize.frozen.set({"meta": {}, "proofs": {}, "at": 0.0})
    try:
        _cut("SEED")
    finally:
        bars_sanitize.frozen.reset(tok)
    assert not hf._queue


def test_H8_a_60m_range_read_reports_a_clean_empty_answer(monkeypatch):
    class _Client:
        _api_key = "k"

        def _get(self, url, timeout=None):
            assert "/range/15/minute/" in url
            return {"status": "OK", "resultsCount": 0, "results": []}
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: _Client())
    facts: dict = {}
    assert bars_fetch._fetch_intraday_range("EMPT", "60", "2025-03-01", "2025-03-31", facts=facts) == []
    assert facts.get("clean_empty") is True


def test_H8b_a_60m_range_read_reports_whether_its_15m_base_was_read_to_its_end(monkeypatch):
    page = {"status": "OK", "results": [{"t": _et(_dt.date(2025, 3, 3), 9, 30) * 1000, "o": 5, "h": 5, "l": 5, "c": 5, "v": 9}]}

    class _Client:
        _api_key = "k"

        def _get(self, url, timeout=None):
            return dict(page)
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: _Client())
    facts: dict = {}
    assert bars_fetch._fetch_intraday_range("BASE", "60", "2025-03-03", "2025-03-03", facts=facts)
    assert facts.get("complete") is True
    page["status"] = "DELAYED"
    facts = {}
    bars_fetch._fetch_intraday_range("BASE", "60", "2025-03-03", "2025-03-03", facts=facts)
    assert facts.get("complete") is False


def test_H9_one_job_walks_the_next_older_cut(armed, monkeypatch):
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    oldest = [b for d in _days(_dt.date(2024, 9, 3), _dt.date(2024, 10, 31)) for b in _h60_day(d, 4.0)]
    bars_sqlite.put_bars("ISL", "60", oldest)
    old, new = _held("ISL", quiet=(GAP, (_dt.date(2024, 11, 1), _dt.date(2025, 1, 1))))
    _cut("ISL")
    hf.drain_once()
    assert len(vendor.asks) == 2
    assert _cut("ISL") == len(oldest) + len(old) + len(new)


# ---- R: what is never read, and the hole rule -------------------------------------------------------------------------

def _never_read(ticker, why, older, newer, monkeypatch):
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    before = _stored(ticker)
    out = hf.run_job(ticker, "60", older, newer)
    assert out["why"] == why and out["rounds"] == 0 and vendor.asks == [], out
    assert _stored(ticker) == before and bars_fetch.proven_spans(ticker, "60") == []
    assert hf.refusal(bars_fetch, ticker, "60", older, newer) == why
    assert not hf._spent, "a stretch never read costs no part of the vendor budget"


def test_R1_no_served_daily_no_read(armed, monkeypatch):
    old, new = _held("NODY", daily=False)
    _never_read("NODY", "no_floor", old[-1]["t"], new[0]["t"], monkeypatch)


def test_R2_a_stretch_that_begins_before_the_served_daily_is_never_read(armed, monkeypatch):
    """The series' current company is not known to begin on or before the stretch's older row: its rows behind the cut
    may be an earlier company's (the worker's floor, `ffseed_intraday.span_floor_ts`)."""
    old, new = _held("YNG", start=_dt.date(2025, 4, 1), quiet=())
    _never_read("YNG", "before_floor", old[-1]["t"], new[0]["t"], monkeypatch)


def test_R2b_a_stretch_that_begins_before_the_symbols_current_run_is_never_read(armed, monkeypatch):
    from api.services import bars_symbol_since
    old, new = _held("RUN")
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: "2025-04-15")
    _never_read("RUN", "before_floor", old[-1]["t"], new[0]["t"], monkeypatch)


def test_R3_a_stretch_wider_than_one_read_is_never_read(armed, monkeypatch):
    island = [b for d in _days(_dt.date(2023, 9, 5), _dt.date(2023, 9, 29)) for b in _h60_day(d, 3.0)]
    bars_sqlite.put_bars("WIDE", "60", island)
    old, _new = _held("WIDE", start=_dt.date(2023, 6, 1), quiet=(GAP, (_dt.date(2023, 10, 1), _dt.date(2025, 1, 1))))
    assert (old[0]["t"] - island[-1]["t"]) / 86400 > hf.MAX_WINDOW_DAYS
    _never_read("WIDE", "wide", island[-1]["t"], old[0]["t"], monkeypatch)


def test_R4_a_dense_series_is_read_only_as_far_as_one_read_may_bring(armed, monkeypatch):
    """The reach of a read follows the density the stored series shows: a dense one could answer more rows than a read
    is sized for, so its long stretch is not read (`dense`), while a thin one's is."""
    monkeypatch.setattr(hf, "READ_ROWS", 400)
    old, new = _held("DNS")                                # seven bars every session after the gap: dense
    older, newer = old[-1]["t"], new[0]["t"]
    assert hf.reach_days(bars_fetch, "DNS", "60", newer) < (newer - older) / 86400 < hf.MAX_WINDOW_DAYS
    _never_read("DNS", "dense", older, newer, monkeypatch)
    thin_old, thin_new = _held("THI")
    bars_sqlite.delete_rows("THI", "60", [b["t"] for b in thin_new[3:]])    # three bars after the same gap: thin
    assert hf.reach_days(bars_fetch, "THI", "60", thin_new[0]["t"]) == hf.MAX_WINDOW_DAYS
    assert hf.refusal(bars_fetch, "THI", "60", thin_old[-1]["t"], thin_new[0]["t"]) is None
    monkeypatch.setattr(hf, "READ_ROWS", 60000)
    assert hf.refusal(bars_fetch, "DNS", "60", older, newer) is None, "at the real size a 60m series is never dense"


def test_R5_a_daily_that_does_not_reach_the_stretch_is_never_read(armed, monkeypatch):
    old, new = _held("STAL", end=_dt.date(2025, 4, 30), quiet=())
    _never_read("STAL", "stale_daily", old[-1]["t"], new[0]["t"], monkeypatch)


def test_R6_a_hole_stops_the_proof_and_is_not_read_again(armed, monkeypatch):
    """R1 of #6116 on bars-api: the vendor answers some bars, but a stretch of over 7 days stays empty while the daily
    shows real volume on its days: the vendor never aggregated them. The proof starts after the hole, the read stays
    cut AT the hole, and the same stretch is not read a second time."""
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _held("HOLE", traded={_dt.date(2025, 4, 9): 40000, _dt.date(2025, 4, 10): 52000})
    older, newer = old[-1]["t"], new[0]["t"]
    out = hf.run_job("HOLE", "60", older, newer)
    assert out["proved"] == 0 and out["why"] == "hole" and out["new_rows"] == len(_gap_rows())
    assert _cut("HOLE") == len(new), "still cut: at the hole now, and its far side's rows are behind it"
    assert bars_fetch.proven_spans("HOLE", "60") == [], "the hole runs to the stretch's end: nothing after it to prove"
    assert hf.refusal(bars_fetch, "HOLE", "60", older, newer) == "known_hole"
    again = hf.run_job("HOLE", "60", older, newer)
    assert again["why"] == "known_hole" and again["rounds"] == 0 and len(vendor.asks) == 1


def test_R6b_days_under_the_thin_limit_are_no_hole_unless_the_knob_says_so(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    thin = {_dt.date(2025, 4, 9): 300, _dt.date(2025, 4, 10): 12}
    old, new = _held("THN", traded=thin)
    assert hf.run_job("THN", "60", old[-1]["t"], new[0]["t"])["proved"] == 1
    monkeypatch.setenv("BARS_HOLE_FILL_THIN_HOLES", "0")
    old, new = _held("STR", traded=thin)
    out = hf.run_job("STR", "60", old[-1]["t"], new[0]["t"])
    assert out["proved"] == 0 and out["why"] == "hole" and _cut("STR") == len(new)


# ---- S: a split that is not settled, or declared near the stretch (review of #6725, R1; local, never a read) --------------

def _forget_pending():
    hf._pending_splits[:] = [0.0, None]                   # the minute's copy of the split check's list


def test_S1_a_symbol_whose_split_is_not_settled_is_never_read(armed, monkeypatch):
    """The split check has not finished the symbol's split, or was told to leave it (`bars_regrain._split_pending`, the
    REAL one here, off the split check's own record): the store's rows may sit on two bases. No vendor read."""
    from api.services import split_auto
    monkeypatch.setattr(bars_regrain, "_split_pending", _REAL_PENDING)
    old, new = _held("PEND")
    older, newer = old[-1]["t"], new[0]["t"]
    assert hf.refusal(bars_fetch, "PEND", "60", older, newer) is None, "CONTROL: no record, nothing pending"
    for state, want in (("waiting", "split_pending"), ("failed", "split_pending"), ("refused", "split_pending"),
                        ("done", None)):
        Path(split_auto._path()).write_text('{"tickers": {"PEND": {"state": "%s"}}}' % state, encoding="utf-8")
        _forget_pending()
        assert hf.refusal(bars_fetch, "PEND", "60", older, newer) == want, state
    Path(split_auto._path()).write_text('{"tickers": {"PEND": {"state": "waiting"}}}', encoding="utf-8")
    _forget_pending()
    _never_read("PEND", "split_pending", older, newer, monkeypatch)
    _held("FREE")
    assert hf.refusal(bars_fetch, "FREE", "60", older, newer) is None, "another symbol is not held back by it"


def test_S1b_a_list_that_cannot_be_read_refuses_every_symbol_and_is_read_once_a_minute(armed, monkeypatch):
    old, new = _held("ANY")
    older, newer = old[-1]["t"], new[0]["t"]
    reads = []

    def pending():
        reads.append(1)
        return None if len(reads) == 1 else {"BRK-B"}
    monkeypatch.setattr(bars_regrain, "_split_pending", pending)
    assert hf.refusal(bars_fetch, "ANY", "60", older, newer) == "split_pending", "no list: every symbol is refused"
    assert hf.refusal(bars_fetch, "ANY", "60", older, newer) is None, "an unreadable list is not kept: it is read again"
    assert len(reads) == 2
    assert hf.split_unsettled("brk.b", older) == "split_pending", "the split check's own spelling of a symbol"
    assert hf.refusal(bars_fetch, "ANY", "60", older, newer) is None
    assert len(reads) == 2, "a list that was read is kept for a minute: a pass judges thousands of series"
    _forget_pending()
    hf.refusal(bars_fetch, "ANY", "60", older, newer)
    assert len(reads) == 3


def test_S2_a_split_declared_on_or_after_the_stretchs_older_day_is_never_read(armed, monkeypatch):
    """`data_sync._merge_split_near` (the REAL one here): a split declared for a day on or after the older day of the
    stretch, less the merge's own pad. The vendor's answer is adjusted for it; the store's rows before it may not be."""
    from api.services import intraday_split_heal
    monkeypatch.setattr(data_sync, "_merge_split_near", _REAL_NEAR)
    old, new = _held("DECL")
    older, newer = old[-1]["t"], new[0]["t"]                       # 2025-02-28 and 2025-05-01
    for day, want in (("2024-06-03", None), ("2025-02-10", None), ("2025-02-20", "split_near"),
                      ("2025-03-17", "split_near"), ("2025-06-20", "split_near")):
        monkeypatch.setattr(intraday_split_heal, "declared_splits_cached", lambda t, d=day: [(d, 0.1)])
        assert hf.refusal(bars_fetch, "DECL", "60", older, newer) == want, day
    _never_read("DECL", "split_near", older, newer, monkeypatch)


def test_S3_the_split_rules_are_asked_about_the_stretchs_older_row(armed, monkeypatch):
    old, new = _held("ARGS")
    asked = []
    monkeypatch.setattr(data_sync, "_merge_split_near", lambda ticker, floor: asked.append((ticker, floor)) or False)
    assert hf.refusal(bars_fetch, "args", "60", old[-1]["t"], new[0]["t"]) is None
    assert asked == [("ARGS", old[-1]["t"])]
    assert hf.LOCAL_REFUSALS == ("undone", "wide", "dense", "no_floor", "before_floor", "stale_daily", "split_pending",
                                 "split_near", "known_hole", "known_unanchored")


# ---- A: the answer must agree with the rows the store holds (review of #6725, R1) ------------------------------------

def _split_store(ticker, old_px, new_px=5.0):
    """A store fetched in two halves around a split it was never re-based for: the rows before the gap at `old_px` (as
    the vendor adjusted them on the day they were fetched), the rows after it at `new_px` (today's scale)."""
    old = [b for d in _days(_dt.date(2025, 1, 2), _dt.date(2025, 2, 28)) for b in _h60_day(d, old_px)]
    new = [b for d in _days(_dt.date(2025, 5, 1), _dt.date(2025, 6, 30)) for b in _h60_day(d, new_px)]
    bars_sqlite.put_bars(ticker, "60", old + new)
    _daily(ticker, quiet=(AFTER_MARCH,))
    return old, new


def _at(rows, px):
    return [dict(b, o=px, h=px, l=px, c=px) for b in rows]


def _nothing_written(ticker, before, new, why, out):
    assert out["why"] == why and out["proved"] == 0 and out["new_rows"] == 0 and out["rounds"] == 1, out
    assert _stored(ticker) == before, "not one row was added"
    assert bars_fetch.proven_spans(ticker, "60") == [] and _cut(ticker) == len(new), "nothing proved: cut as before"
    assert [r for r in _logged("hole_fill_rows") + _logged("hole_fill_spans") if r[1] == ticker] == []


@pytest.mark.parametrize("old_px, ratio, what", [(0.5, 10.0, "a 1-for-10 reverse split"),
                                                 (50.0, 0.1, "a 10-for-1 forward split"),
                                                 (7.5, 0.6667, "a 3-for-2")])
def test_A1_a_split_inside_the_gap_is_a_basis_step_and_nothing_is_filled_or_proved(armed, monkeypatch, caplog,
                                                                               old_px, ratio, what):
    """The store holds the rows before the gap as they were adjusted when they were fetched (0.50, 50.00 or 7.50) and
    the rows after it at today's 5.00. The vendor's answer is adjusted AS OF TODAY: 5.00 throughout. Filled and proved,
    the read would run on into the old rows: a tenfold step on the member's chart and in the next packs. The answer's
    bar at the stretch's older end is not the store's: `basis`, nothing written, nothing proved."""
    old, new = _split_store("SPLT", old_px)
    answer = _at(old, 5.0) + _at(_gap_rows(), 5.0) + new
    vendor = _Vendor(answer)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    before = _stored("SPLT")
    older, newer = old[-1]["t"], new[0]["t"]
    assert hf.refusal(bars_fetch, "SPLT", "60", older, newer) is None, "CONTROL: no local rule sees it (no split listed)"
    assert hf.anchors(bars_fetch, "SPLT", "60", older, newer, {b["t"]: b for b in answer}) == ("basis", ratio), what
    with caplog.at_level("WARNING", logger=hf.__name__):
        out = hf.run_job("SPLT", "60", older, newer)
    assert len(vendor.asks) == 1
    _nothing_written("SPLT", before, new, "basis", out)
    assert f"proved=False (basis x{ratio})" in caplog.text, "the line says how far apart the two bases are"
    assert hf.refusal(bars_fetch, "SPLT", "60", older, newer) is None, "not remembered: a split repair may re-base the rows"


def test_A2_an_answer_on_another_basis_at_both_ends_is_never_filled(armed, monkeypatch):
    """The split came after the whole stretch and the store was never re-based: both ends are on the old basis, the
    vendor's whole answer on today's (half). Its bars inside would stand between rows at twice their price."""
    old, new = _held("SHFT", quiet=(AFTER_MARCH,))
    answer = [dict(b, **{k: b[k] / 2 for k in "ohlc"}) for b in old + _gap_rows() + new]
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(answer))
    before = _stored("SHFT")
    older, newer = old[-1]["t"], new[0]["t"]
    assert hf.anchors(bars_fetch, "SHFT", "60", older, newer, {b["t"]: b for b in answer}) == ("basis", 0.5)
    _nothing_written("SHFT", before, new, "basis", hf.run_job("SHFT", "60", older, newer))


def test_A2b_only_the_newer_end_on_another_basis_is_refused_too(armed, monkeypatch):
    old, new = _held("NEWR", quiet=(AFTER_MARCH,))
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows() + _at([new[0]], 12.0)))
    before = _stored("NEWR")
    _nothing_written("NEWR", before, new, "basis", hf.run_job("NEWR", "60", old[-1]["t"], new[0]["t"]))


def test_A3_a_clean_nothing_for_days_the_store_holds_rows_on_is_no_proof(armed, monkeypatch):
    """(Before the review a clean empty answer PROVED the gap.) The vendor answers "nothing, cleanly" for a range whose
    two edge days the store holds rows on: a renamed symbol, the rows of an earlier fallback vendor. A contradiction is
    not a proof: the read would run across into rows the vendor of record does not vouch for. Remembered: the same
    stretch is not read again."""
    vendor = _Vendor(clean=True, own=False)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _held("GONE")
    before = _stored("GONE")
    older, newer = old[-1]["t"], new[0]["t"]
    _nothing_written("GONE", before, new, "unanchored", hf.run_job("GONE", "60", older, newer))
    assert hf.refusal(bars_fetch, "GONE", "60", older, newer) == "known_unanchored"
    again = hf.run_job("GONE", "60", older, newer)
    assert again["why"] == "known_unanchored" and again["rounds"] == 0 and len(vendor.asks) == 1


@pytest.mark.parametrize("lacks", ["older", "newer"])
def test_A3b_an_answer_without_the_stores_row_at_one_end_is_unanchored(armed, monkeypatch, lacks):
    """Held rows the vendor omits: its complete answer holds bars inside the gap and the store's row at ONE end only."""
    old, new = _held("ANCH", quiet=(AFTER_MARCH,))
    older, newer = old[-1]["t"], new[0]["t"]
    answer = [b for b in old + _gap_rows() + new if b["t"] != (older if lacks == "older" else newer)]
    vendor = _Vendor(answer, own=False)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    before = _stored("ANCH")
    assert hf.anchors(bars_fetch, "ANCH", "60", older, newer, {b["t"]: b for b in answer}) == ("unanchored", None)
    _nothing_written("ANCH", before, new, "unanchored", hf.run_job("ANCH", "60", older, newer))
    assert hf.refusal(bars_fetch, "ANCH", "60", older, newer) == "known_unanchored"


def test_A3c_an_answer_not_read_to_its_end_that_lacks_an_end_is_asked_again(armed, monkeypatch):
    """An unclear empty answer, or rows that stopped at a failed page: nothing is written, and nothing is REMEMBERED (the
    missing end may be on the page that was not read): the next ask reads the vendor again."""
    for name, vendor in (("UNCL", _Vendor(clean=False, own=False)),
                         ("PART", _Vendor(_gap_rows(), complete=False, own=False))):
        monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
        old, new = _held(name)
        before = _stored(name)
        older, newer = old[-1]["t"], new[0]["t"]
        _nothing_written(name, before, new, "unanchored", hf.run_job(name, "60", older, newer))
        assert hf.refusal(bars_fetch, name, "60", older, newer) is None and _logged("hole_fill_refused") == [], name
        hf.run_job(name, "60", older, newer)
        assert len(vendor.asks) == 2, name


def test_A3d_a_row_that_left_the_store_since_the_cut_was_seen_is_unanchored(armed, monkeypatch):
    old, new = _held("WENT")
    older, newer = old[-1]["t"], new[0]["t"]
    answer = {b["t"]: b for b in old + new}
    assert hf.anchors(bars_fetch, "WENT", "60", older, newer, answer) == ("", None), "CONTROL"
    bars_sqlite.delete_rows("WENT", "60", [older])
    assert hf.anchors(bars_fetch, "WENT", "60", older, newer, answer) == ("unanchored", None)


def test_A4_the_tolerance_is_bars_apis_own_basis_rule(armed, monkeypatch):
    """`spike_share.BASIS_TOL` (0.5%), on the open AND on the close, at either end. Within it the two are one bar."""
    from api.services import spike_share
    assert spike_share.BASIS_TOL == 0.005
    old, new = _held("NEAR")
    near = [dict(b, **{k: round(b[k] * 1.003, 4) for k in "ohlc"}) for b in (old[-1], new[0])]
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(near))
    assert hf.run_job("NEAR", "60", old[-1]["t"], new[0]["t"])["proved"] == 1, "0.3% off at both ends: the same bars"
    for name, end, field in (("FARA", 0, "o"), ("FARB", 0, "c"), ("FARC", 1, "o"), ("FARD", 1, "c")):
        old, new = _held(name)
        bar = (old[-1], new[0])[end]
        far = [dict(bar, **{field: round(bar[field] * 1.006, 4)})]
        monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(far))
        before = _stored(name)
        _nothing_written(name, before, new, "basis", hf.run_job(name, "60", old[-1]["t"], new[0]["t"]))


def test_A5_a_held_row_inside_the_stretch_on_another_basis_refuses_too(armed, monkeypatch):
    """Every row of the stretch that both hold is compared, not the two ends alone: rows held INSIDE it on another basis
    would be a step on each side of them once the gaps around them are filled."""
    old, new = _held("ISLD")
    island = _h60_day(_dt.date(2025, 3, 14), 5.5)
    bars_sqlite.put_bars("ISLD", "60", island)
    before = _stored("ISLD")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows() + _at(island, 16.5)))
    out = hf.run_job("ISLD", "60", old[-1]["t"], new[0]["t"])
    _nothing_written("ISLD", before, new, "basis", out)


def test_A6_dry_says_it_would_not_prove_and_why(armed, monkeypatch, caplog):
    monkeypatch.setenv("BARS_HOLE_FILL", "dry")
    old, new = _split_store("DRYS", 0.5)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_at(old, 5.0) + _at(_gap_rows(), 5.0) + new))
    with caplog.at_level("WARNING", logger=hf.__name__):
        out = hf.run_job("DRYS", "60", old[-1]["t"], new[0]["t"])
    assert out["why"] == "dry" and out["new_rows"] == 0, "it would add nothing"
    assert "new=0 would_prove=False (basis x10.0)" in caplog.text
    caplog.clear()
    old, new = _held("DRYO", quiet=(AFTER_MARCH,))
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    with caplog.at_level("WARNING", logger=hf.__name__):
        out = hf.run_job("DRYO", "60", old[-1]["t"], new[0]["t"])
    assert out["new_rows"] == len(_gap_rows()) and f"new={len(_gap_rows())} would_prove=True" in caplog.text
    assert _logged("hole_fill_refused") == [], "dry remembers nothing"


# ---- U: the log, and taking a run back -------------------------------------------------------------------------------

def test_U1_undo_takes_a_run_back_exactly(armed, monkeypatch):
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    old, new = _held("UNDO", quiet=(AFTER_MARCH,))
    mid = _et(_dt.date(2025, 3, 15), 0, 0)                 # a proof that stood before the run: it reaches INTO the gap,
    stood = (old[0]["t"], mid)                             # not across it (the read is still cut)
    bars_fetch.note_provider_span("UNDO", "60", *stood)
    assert _cut("UNDO") == len(new)
    before = _stored("UNDO")
    older, newer = old[-1]["t"], new[0]["t"]
    assert hf.run_job("UNDO", "60", older, newer, run="sweep-A")["proved"] == 1
    assert _cut("UNDO") == len(old) + len(_gap_rows()) + len(new)
    assert [r["run"] for r in hf.runs()] == ["sweep-A"] and hf.runs()[0]["rows"] == len(_gap_rows())
    late = {"t": _gap_rows()[3]["t"], "o": 8.0, "h": 8.0, "l": 8.0, "c": 8.0, "v": 77}
    bars_sqlite.put_bars("UNDO", "60", [late])                             # one added row was rewritten since
    assert hf.undo("other-run") == {"spans": 0, "rows": 0, "kept": 0, "not_forgotten": 0, "tickers": [], "stays_out": []}
    out = hf.undo("sweep-A")
    assert out["spans"] == 1 and out["rows"] == len(_gap_rows()) - 1 and out["kept"] == 1 and out["tickers"] == ["UNDO"]
    after = _stored("UNDO")
    assert set(after) - set(before) == {late["t"]}, "the rows it added are gone, but for the one written since"
    assert all(after[k] == v for k, v in before.items())
    assert _cut("UNDO") < len(old) + len(new), "the proof is gone: the read is cut again"
    assert bars_fetch.proven_spans("UNDO", "60") == [stood], "what stood before stands after, though rows left it"
    assert hf.undo("sweep-A")["spans"] == 0 and hf.undo("sweep-A")["rows"] == 0, "once"
    assert hf.runs()[0]["rows_undone"] == len(_gap_rows()) - 1 and hf.runs()[0]["spans_undone"] == 1


def test_U2_undo_of_one_run_or_one_ticker_leaves_the_others(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    for t, run in (("AAA", "r1"), ("BBB", "r1"), ("CCC", "r2")):
        old, new = _held(t)
        assert hf.run_job(t, "60", old[-1]["t"], new[0]["t"], run=run)["proved"] == 1
    whole = len(old) + len(new)
    assert hf.undo("r1", ["bbb"])["tickers"] == ["BBB"]
    assert (_cut("AAA"), _cut("BBB") < whole, _cut("CCC")) == (whole, True, whole)
    assert hf.undo("r1")["tickers"] == ["AAA"]
    assert _cut("AAA") < whole and _cut("CCC") == whole
    assert hf.undo(None)["tickers"] == ["CCC"] and _cut("CCC") < whole


def test_U3_the_cli_lists_and_undoes(armed, monkeypatch, capsys):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    old, new = _held("CLI")
    hf.run_job("CLI", "60", old[-1]["t"], new[0]["t"], run="tok")
    assert hf._cli(["runs"]) == 0 and '"run": "tok"' in capsys.readouterr().out
    assert hf._cli(["undo", "tok", "CLI"]) == 0 and '"spans": 1' in capsys.readouterr().out
    assert hf._cli(["undo"]) == 2 and hf._cli([]) == 2 and hf._cli(["back"]) == 2
    assert _cut("CLI") == len(new)
    capsys.readouterr()
    assert hf._cli(["out"]) == 0 and json.loads(capsys.readouterr().out) == {"CLI": "tok"}
    assert hf._cli(["back", "cli"]) == 0 and json.loads(capsys.readouterr().out) == {}


def test_U8_a_ticker_undone_by_name_is_never_filled_again_until_it_is_put_back(armed, monkeypatch):
    """Review of the sweep's stages, M1: every new token begins at A again, and wrote the undone rows back."""
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _held("BAD", quiet=(AFTER_MARCH,))
    _held("GOOD", quiet=(AFTER_MARCH,))
    gap = (old[-1]["t"], new[0]["t"])
    before = _stored("BAD")
    for t in ("BAD", "GOOD"):
        assert hf.run_job(t, "60", *gap, run="one")["proved"] == 1
    assert hf.undo("one", ["bad"])["stays_out"] == ["BAD"] == list(hf.stays_out())
    vendor.asks.clear()
    for run in ("one", "two", hf.READ_RUN):
        got = hf.run_job("bad", "60", *gap, run=run)
        assert (got["why"], got["rounds"], got["proved"]) == ("undone", 0, 0), run
    assert vendor.asks == [] and _stored("BAD") == before and _logged("hole_fill_rows", "two") == []
    assert {hf.refusal(bars_fetch, t, tf, *gap) for t in ("BAD", "bad") for tf in ("1", "5", "15", "30", "60")} == {"undone"}
    assert hf.refusal(bars_fetch, "GOOD", "60", *gap) is None
    assert hf.undo(None, ["ALSO"])["stays_out"] == ["ALSO", "BAD"], "a ticker the run never wrote stays out too"
    assert hf.stays_out() == {"ALSO": "ALL", "BAD": "one"}
    assert hf.put_back(["bad", "NOBODY"]) == {"ALSO": "ALL"}
    assert hf.run_job("BAD", "60", *gap, run="two")["proved"] == 1


def test_U9_an_undo_of_a_whole_run_keeps_nobody_out(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    old, new = _held("AGAIN")
    gap = (old[-1]["t"], new[0]["t"])
    hf.run_job("AGAIN", "60", *gap, run="one")
    assert hf.undo("one")["tickers"] == ["AGAIN"] and hf.stays_out() == {}
    assert hf.run_job("AGAIN", "60", *gap, run="two")["proved"] == 1


def test_U10_the_name_is_written_down_before_anything_is_taken_back(armed, monkeypatch):
    from api.services import proven_span_store as pss
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    old, new = _held("FIRST")
    hf.run_job("FIRST", "60", old[-1]["t"], new[0]["t"], run="one")
    seen, forget = [], pss.forget
    monkeypatch.setattr(pss, "forget", lambda *a, **k: seen.append(hf.stays_out()) or forget(*a, **k))
    hf.undo("one", ["FIRST"])
    assert seen == [{"FIRST": "one"}]


def test_U11_on_a_list_that_cannot_be_read_nothing_is_filled(armed, monkeypatch):
    import sqlite3
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    old, new = _held("BUSY")
    gap = (old[-1]["t"], new[0]["t"])
    assert hf.stays_out() == {} and hf.refusal(bars_fetch, "BUSY", "60", *gap) is None    # no table yet: nobody is out
    real = bars_sqlite._conn()

    class _Conn:
        def execute(self, sql, *a):
            if "hole_fill_out" in sql:
                raise sqlite3.OperationalError("database is locked")
            return real.execute(sql, *a)

        def __getattr__(self, name):
            return getattr(real, name)
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: _Conn())
    for ask in (hf.stays_out, lambda: hf.refusal(bars_fetch, "BUSY", "60", *gap),
                lambda: hf.run_job("BUSY", "60", *gap, run="one")):
        with pytest.raises(sqlite3.OperationalError):
            ask()
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: real)
    assert bars_fetch.proven_spans("BUSY", "60") == []


def test_U12_a_follower_may_not_change_the_list(armed, monkeypatch):
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    for call, what in ((lambda: hf.put_back(["X"]), "hole fill list"), (lambda: hf.undo("one", ["X"]), "hole fill undo")):
        with pytest.raises(bars_api_roles.LeaderOnly, match=what):         # said at the door, before anything is read
            call()
    monkeypatch.setattr(bars_api_roles, "_role", "solo")
    assert hf.stays_out() == {}


class _Killed(BaseException):
    """The process dies (bars-api restarts about 20 times a day)."""


def test_U4_a_fill_killed_in_its_write_leaves_no_row_the_undo_does_not_know(armed, monkeypatch):
    """R2 of the review of #6725. The rows were logged AFTER they were written: a fill killed after its first slices
    left rows in the store that no log held, the next turn saw them as held, and `undo` left them (they can uncut a
    read with no proof at all). Logged first, as the store will write them, every row that landed is found."""
    px = 5.123456789                                            # past the store's grain: the log must hold it AS STORED
    rows = _at(_gap_rows(), px)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(rows))
    old, new = _held("KILL", quiet=(AFTER_MARCH,))
    before = _stored("KILL")
    older, newer = old[-1]["t"], new[0]["t"]
    real = bars_fetch._put_bars_bounded

    def dies(t, tf, bars, **kw):
        real(t, tf, bars[: len(bars) // 2], **kw)               # its first slices land ...
        raise _Killed()                                         # ... and the process dies
    monkeypatch.setattr(bars_fetch, "_put_bars_bounded", dies)
    with pytest.raises(_Killed):
        hf.run_job("KILL", "60", older, newer, run="tok")
    now = _stored("KILL")
    landed = set(now) - set(before)
    assert len(landed) == len(rows) // 2 > 0, "CONTROL: half the rows are in the store"
    logged = {r[3]: tuple(r[4:9]) for r in _logged("hole_fill_rows", "tok")}
    assert landed <= set(logged), "every row that landed was logged BEFORE it was written"
    assert all(logged[k] == now[k] for k in landed), "and as the store holds it: the undo's compare is exact"
    assert all(now[k][0] != px for k in landed), "CONTROL: the store grained the price"
    out = hf.undo("tok")
    assert out["rows"] == len(landed) and _stored("KILL") == before, "the undo takes back every row of the killed fill"
    monkeypatch.setattr(bars_fetch, "_put_bars_bounded", real)   # the next turn does the stretch again, whole
    assert hf.run_job("KILL", "60", older, newer, run="tok")["proved"] == 1
    assert {r[3] for r in _logged("hole_fill_rows", "tok") if r[10] is None} == {b["t"] for b in rows}
    hf.undo("tok")
    assert _stored("KILL") == before


def test_U5_a_logged_key_that_was_never_written_is_not_this_runs_row(armed, monkeypatch):
    """Killed between the log and the write: the log holds keys the store never got. An undo removes nothing for them,
    and a row another writer puts at such a key later, with its own values, stays."""
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    old, new = _held("KIL2", quiet=(AFTER_MARCH,))
    before = _stored("KIL2")

    def dies(*_a, **_k):
        raise _Killed()
    monkeypatch.setattr(bars_fetch, "_put_bars_bounded", dies)
    with pytest.raises(_Killed):
        hf.run_job("KIL2", "60", old[-1]["t"], new[0]["t"], run="tok")
    assert len(_logged("hole_fill_rows", "tok")) == len(_gap_rows()) and _stored("KIL2") == before
    other = dict(_gap_rows()[0], o=8.0, h=8.0, l=8.0, c=8.0, v=77)
    bars_sqlite.put_bars("KIL2", "60", [other])
    out = hf.undo("tok")
    assert out["rows"] == 0 and out["kept"] == len(_gap_rows()) and other["t"] in _stored("KIL2")


def test_U6_the_log_is_settled_to_what_the_store_holds(armed, monkeypatch):
    """After the write the log is made the store's: a row stored with other values than were logged is logged as
    stored (so the undo's exact compare finds it), and a key the store did not take loses its log row (H6e)."""
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    old, new = _held("SETL", quiet=(AFTER_MARCH,))
    before = _stored("SETL")
    real = bars_fetch._put_bars_bounded
    monkeypatch.setattr(bars_fetch, "_put_bars_bounded",
                        lambda t, tf, bars, **kw: real(t, tf, [dict(b, v=b["v"] + 1) for b in bars], **kw))
    out = hf.run_job("SETL", "60", old[-1]["t"], new[0]["t"], run="tok")
    assert out["new_rows"] == len(_gap_rows())
    now = _stored("SETL")
    logged = {r[3]: tuple(r[4:9]) for r in _logged("hole_fill_rows", "tok")}
    assert logged == {k: now[k] for k in set(now) - set(before)} and all(v[4] == 101 for v in logged.values())
    assert hf.undo("tok")["rows"] == len(_gap_rows()) and _stored("SETL") == before


def test_U7_the_log_is_written_in_slices_that_give_the_lock_away(armed, monkeypatch):
    """A fill of tens of thousands of 1m rows logged in ONE transaction held the store's write lock while members'
    reads waited (the review of #6725, under R4). LOG_SLICE rows a transaction, the lock given away between two."""
    monkeypatch.setattr(hf, "LOG_SLICE", 50)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    gave, during = [], {}
    monkeypatch.setattr(bars_sqlite, "between_write_slices", lambda: gave.append(1) or 0.0)
    for name in ("_log_rows", "_log_settle"):
        def counted(*a, _real=getattr(hf, name), _name=name, **k):
            n0 = len(gave)
            out = _real(*a, **k)
            during[_name] = len(gave) - n0
            return out
        monkeypatch.setattr(hf, name, counted)
    old, new = _held("SLIC", quiet=(AFTER_MARCH,))
    n = len(_gap_rows())
    assert hf.run_job("SLIC", "60", old[-1]["t"], new[0]["t"], run="tok")["new_rows"] == n
    assert len(_logged("hole_fill_rows", "tok")) == n
    assert during == {"_log_rows": (n - 1) // 50, "_log_settle": (n - 1) // 50} and (n - 1) // 50 >= 2


# ---- W: the worker's rules, written out in bars_hole_fill, are the worker's ------------------------------------------

def test_W1_the_floor_is_the_workers_own(armed, monkeypatch):
    """`hf.floor_ts` against `ffseed_intraday.span_floor_ts` on the same store: a short daily, one longer than the read
    (DAILY_READ rows back, not its first day), a later run, a later company, no daily."""
    from api.services import bars_series_start, bars_symbol_since, ffseed_intraday as fi, ffseed_onemin_depth as depth
    assert hf.DAILY_READ == depth.DAILY_READ
    _daily("SHRT", start=_dt.date(2025, 2, 3), quiet=())
    _daily("LONG", start=_dt.date(2023, 6, 1), quiet=())
    _daily("GAPD", start=_dt.date(2024, 6, 3))
    assert len(bars_sqlite.get_bars("LONG", "D", 100000)) > hf.DAILY_READ
    seen = set()
    for since, start in ((None, None), ("2025-03-10", None), (None, ("2025-04-07", 0)), ("2025-03-10", ("2025-04-07", 0)),
                         ("2019-01-02", ("2020-01-02", 0))):
        monkeypatch.setattr(bars_symbol_since, "since_of", lambda s, v=since: v)
        monkeypatch.setattr(bars_series_start, "start_of", lambda s, v=start: v)
        for sym in ("SHRT", "LONG", "GAPD", "NONE"):
            mine, theirs = hf.floor_ts(sym), fi.span_floor_ts(sym)
            assert mine == theirs, (sym, since, start)
            seen.add((sym, mine))
    assert ("NONE", None) in seen and len({v for _s, v in seen}) >= 5, "non-vacuous: the cases differ"
    assert dict(seen).get("LONG") is not None
    first_long = bars_sqlite.get_first_ts("LONG", "D")
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: None)
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: None)
    assert hf._et_date(hf.floor_ts("LONG")).strftime("%Y%m%d") > str(first_long), "the read's reach, not the first day"
    judged = {}                                           # GAPD's daily is silent from 2025-02-28 to 2025-05-01 (Q)
    for made in ("2025-04-30", "2025-05-01"):
        monkeypatch.setattr(bars_series_start, "_doc", lambda d=made: {"generated": d})
        judged[made] = hf.floor_ts("GAPD")
        assert judged[made] == fi.span_floor_ts("GAPD"), made
    assert [str(hf._et_date(judged[k])) for k in sorted(judged)] == ["2025-05-01", "2024-06-03"]


def test_W2_the_hole_rule_is_the_workers_own(armed, monkeypatch):
    """`hf.traded_gap_end` / `daily_traded` / `thin_day_shares` / `_day_bounds` against ffseed_intraday's, over a few
    hundred invented stretches (held rows and traded days drawn at random, the day and 7-day edges among them)."""
    import random
    from api.services import ffseed_intraday as fi
    rng = random.Random(20261228)
    days = _days(_dt.date(2025, 1, 2), _dt.date(2025, 6, 30))
    assert all(hf._day_bounds(d) == fi.day_bounds(d) for d in days + [_dt.date(2025, 3, 9), _dt.date(2025, 11, 2)])
    hits = 0
    for _ in range(400):
        a, b = sorted(rng.sample(range(len(days)), 2))
        lo, hi = _et(days[a], 15, 30), _et(days[b], 9, 30)
        held = sorted({rng.choice((lo, hi, _et(rng.choice(days), rng.choice((0, 4, 9, 15, 23)), rng.choice((0, 30)))))
                       for _i in range(rng.randrange(0, 12))} | {lo, hi})
        traded = [d for d in days if rng.random() < rng.choice((0.0, 0.05, 0.3))]
        mine, theirs = hf.traded_gap_end(bars_fetch, lo, hi, held, traded), fi.traded_gap_end(lo, hi, held, traded)
        assert mine == theirs, (lo, hi, held, traded)
        hits += mine is not None
    assert 0 < hits < 400, "non-vacuous: holes found and not found"
    _daily("DTRD", quiet=(), traded={_dt.date(2025, 4, 9): 300, _dt.date(2025, 4, 10): 0, _dt.date(2025, 4, 11): 1000})
    a, b = _dt.date(2025, 4, 1), _dt.date(2025, 4, 30)
    for m in (0, 1, 300, 301, 1000, 1001, 10 ** 9):
        assert hf.daily_traded(bars_fetch, "DTRD", a, b, m) == fi._daily_traded("DTRD", a, b, m), m
    assert _dt.date(2025, 4, 10) not in hf.daily_traded(bars_fetch, "DTRD", a, b), "a zero-volume day never traded"
    for value in (None, "0", "250", "junk", ""):
        if value is None:
            monkeypatch.delenv("FFSEED_THIN_DAY_SHARES", raising=False)
        else:
            monkeypatch.setenv("FFSEED_THIN_DAY_SHARES", value)
        assert hf.thin_day_shares() == fi.thin_day_shares(), value


# ---- Q: a silent stretch of the daily that nothing has judged since it ended ---------------------------------------------

def _answers(monkeypatch, **of):
    """The saved listing answers: {ticker: (the listing day it names or None, the day it was taken)}."""
    from api.services import split_known

    def known(ticker):
        if ticker not in of:
            return {"listed": [], "meta": None, "at": 0.0}
        ipo, day = of[ticker]
        return {"listed": [], "meta": {"ipo": ipo, "splits": [], "spinoffs": []}, "at": float(_et(day, 12, 0))}
    monkeypatch.setattr(split_known, "known", known)


def _table_made(monkeypatch, day):
    """The reused-symbol table as if made on `day` (None: unreadable); the real one is newer than every row here."""
    from api.services import bars_series_start
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {"generated": day} if day else {})


def test_Q0_what_has_judged_a_silent_stretch(monkeypatch):
    """`bars_series_start.judged_by`: the later of the day the reused-symbol table was made and the day of the saved
    listing answer, while the daily's cutoff reads a listing day."""
    from api.services import bars_sanitize, bars_series_start
    assert bars_series_start.SILENT_DAYS == bars_sanitize._GAP_MIN_DAYS
    made, later, early = _dt.date(2025, 4, 30), _dt.date(2025, 5, 2), _dt.date(2025, 4, 1)
    _table_made(monkeypatch, "2025-04-30")
    _answers(monkeypatch, QJA=("2020-01-02", later), QJB=("2020-01-02", early), QJC=(None, later), QJE=("2020-01-02", later))
    # a failed ask leaves the cutoff without the listing day for a while, whatever the file holds
    bars_sanitize._META_CACHE.set(bars_sanitize._META_KEY.format("QJE"), {"ipo": None, "splits": []}, ttl=600)
    want = {"QJA": later, "QJB": made, "QJC": made, "QJD": made, "QJE": made}
    assert {t: bars_series_start.judged_by(t) for t in want} == want
    _table_made(monkeypatch, None)
    assert bars_series_start.judged_by("QJD") is None and bars_series_start.judged_by("QJA") == later


def test_Q1_the_newest_silent_stretch_that_ended_after_that_day(monkeypatch):
    from api.services import bars_series_start as ss
    D = _dt.date
    days = [D(2025, 1, 2), D(2025, 1, 23), D(2025, 1, 24), D(2025, 2, 13), D(2025, 4, 1), D(2025, 4, 2)]
    by = {}                                               # silent: the 21 days to 01-23 and the 47 to 04-01; not the 20
    monkeypatch.setattr(ss, "judged_by", lambda ticker: by["day"])
    for by["day"], whole, first in ((None, D(2025, 4, 1), D(2025, 1, 23)), (D(2025, 1, 22), D(2025, 4, 1), D(2025, 1, 23)),
                                    (D(2025, 1, 23), D(2025, 4, 1), None), (D(2025, 3, 31), D(2025, 4, 1), None),
                                    (D(2025, 4, 1), None, None)):
        assert (ss.unjudged_from("ANY", days), ss.unjudged_from("ANY", days[:4])) == (whole, first), by
    by["day"] = None
    assert [ss.unjudged_from("ANY", d) for d in ([], days[:1], days[2:4])] == [None, None, None]


def test_Q2_nothing_is_read_filled_or_proved_across_a_stretch_nothing_has_judged(armed, monkeypatch):
    """L1 of the review of the weekend's order. The daily is silent from 2025-02-28 to 2025-05-01: 62 days, too short for
    the cutoff to call it another company without the listing day. The reused-symbol table was made before trading came
    back and no listing answer was taken since: whoever trades from May on may be another company, and joining the
    two would draw one chart of both. Judged since, by either, the same stretch is read, filled and proved."""
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    back = _dt.date(2025, 5, 1)
    _answers(monkeypatch, QOLD=("2020-01-02", back - _dt.timedelta(days=1)), QNON=(None, back), QNEW=("2020-01-02", back))
    _table_made(monkeypatch, "2025-04-30")
    for t in ("QBAR", "QOLD", "QNON"):                    # no answer; one from before it came back; one with no listing day
        old, new = _held(t, quiet=(GAP,))
        before = _stored(t)
        assert str(hf._et_date(hf.floor_ts(t))) == "2025-05-01", t
        out = hf.run_job(t, "60", old[-1]["t"], new[0]["t"])
        assert (out["why"], out["rounds"], out["proved"], out["new_rows"]) == ("before_floor", 0, 0, 0), t
        assert vendor.asks == [] and _stored(t) == before and bars_fetch.proven_spans(t, "60") == [] and _cut(t) == len(new), t
    assert _logged("hole_fill_rows") == [] and _logged("hole_fill_spans") == []
    old, new = _held("QNEW", quiet=(GAP,))
    out = hf.run_job("QNEW", "60", old[-1]["t"], new[0]["t"])
    assert (out["why"], out["proved"], out["new_rows"]) == ("", 1, len(_gap_rows())) and len(vendor.asks) == 1
    _table_made(monkeypatch, "2025-05-01")                # the table's plan has asked the vendor who held it before
    old, new = _held("QTAB", quiet=(GAP,))
    assert hf.run_job("QTAB", "60", old[-1]["t"], new[0]["t"])["proved"] == 1
    assert _cut("QTAB") == len(old) + len(_gap_rows()) + len(new)


def test_Q3_a_gap_after_the_stretch_is_worked_as_before(armed, monkeypatch):
    """The floor moves to the day trading came back, no further: the current company's own quiet weeks are proved."""
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    _table_made(monkeypatch, "2025-04-30")
    _answers(monkeypatch)
    quiet = (_dt.date(2025, 6, 2), _dt.date(2025, 6, 13))
    rows = [b for d in _days(_dt.date(2025, 5, 1), _dt.date(2025, 6, 30)) if not quiet[0] <= d <= quiet[1] for b in _h60_day(d)]
    bars_sqlite.put_bars("QOWN", "60", rows)
    _daily("QOWN", quiet=(GAP, quiet))
    older, newer = _et(_dt.date(2025, 5, 30), 15, 30), _et(_dt.date(2025, 6, 16), 9, 30)
    assert {older, newer} <= {b["t"] for b in rows} and _cut("QOWN") < len(rows)
    assert hf.run_job("QOWN", "60", older, newer)["proved"] == 1 and _cut("QOWN") == len(rows)
