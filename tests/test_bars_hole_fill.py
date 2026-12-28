"""A newest-N read cut at an unproven gap is filled or proved in the background (bars_hole_fill.py; BARS_HOLE_FILL, off).

Production 2026-12-19 (bench GETs + Massive's own answer, C:/uct-runs/builders/HANDOFF-l10.md): 59 of 69 thin series were
short on REST, cut by `bars_fetch._contiguous_tail` at a > 7-day gap nothing proved; LLDR 60m answered 23 rows where
Massive holds ~160 more behind an 8-day gap, OTGAW 60m healed 7 -> 349 rows after one `to=` read filled its hole.
Rebuilt 2026-12-28: off by default, add-only inside the stretch, a proof only on a complete answer read back with no
hole and never before the series' company floor, every write logged for `undo`. Synthetic store, fake provider.

  H0  off by default; only the exact "dry" and "1" arm it
  H1  a cut read queues ONE job for the gap it was cut at (and an uncut read queues nothing)
  H2  dedupe while queued, then a per-series cooldown; the sweep's claim and a read's job never share a series
  H3  a global budget of vendor reads per minute (a job waits for it, never the member)
  H4  LEADER only: a follower hands the ask to the leader (send_kick) and never reads the vendor
  H5  dry reads the vendor and writes nothing; on ADDS ONLY the bars inside the stretch the store lacks, and proves
  H6  the proof: a complete answer, every bar of it read back, never re-read once proven
  H7  off / not bars-api / a seed build / BARS_HOLE_FILL_ON_READ=0: nothing queued
  H8  `_fetch_intraday_range` hands `facts` down to the 15m base read of a 60m ask
  H9  one job walks the read's next older cut (rounds)
  R   what is never read: wide, dense, no floor, before the floor, a stale daily, a known hole; and the hole rule
  W   the floor and the hole rule are the worker's own (ffseed_intraday), written out here and pinned equal
  U   every write is logged by run, and `undo` takes exactly that run back
"""
from __future__ import annotations

import datetime as _dt
from pathlib import Path

import pytest

from api.services import bars_api_roles, bars_fetch, bars_hole_fill as hf, bars_sqlite, feature_flag_index as ffi
from tests.test_bars_no_splice import _days, _et, _h60_day, _halted, store  # noqa: F401 -- fixture + helpers

GAP = (_dt.date(2025, 3, 1), _dt.date(2025, 4, 30))          # `_halted`'s gap: 02-28 to 05-01
AFTER_MARCH = (_dt.date(2025, 3, 29), _dt.date(2025, 4, 30))  # what stays empty once `_gap_rows` (March) are in


@pytest.fixture
def armed(store, monkeypatch, tmp_path):  # noqa: F811
    monkeypatch.setenv("BARS_HOLE_FILL", "1")
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(hf, "_start_worker", lambda: None)      # jobs run only when a test drains them
    monkeypatch.setattr(bars_api_roles, "_role", "solo")
    _no_real_tables(monkeypatch)
    hf._reset_for_tests()
    yield
    hf._reset_for_tests()


def _no_real_tables(monkeypatch):
    """The invented tickers here must not meet the real run / company tables (CCC is in one): a test that wants a
    start sets it itself."""
    from api.services import bars_series_start, bars_symbol_since
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: None)
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: None)


class _Vendor:
    """A fake `_fetch_intraday_range`: answers `rows` inside the asked days. `clean`: is an empty answer a clean one;
    `complete`: was a non-empty one read to its end."""

    def __init__(self, rows=(), clean=True, complete=True):
        self.rows, self.clean, self.complete, self.asks = list(rows), clean, complete, []

    def __call__(self, ticker, tf, frm, to, raise_errors=False, facts=None):
        self.asks.append((ticker, tf, frm, to))
        lo, hi = bars_fetch._et_day_bounds(frm)[0], bars_fetch._et_day_bounds(to)[1]
        got = [dict(b) for b in self.rows if lo <= b["t"] <= hi]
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
    got = ffi.mode_flags(ffi.repo_roots(repo), repo)["BARS_HOLE_FILL"]
    assert got["default"] == "0" and tuple(got["allowed"]) == ("0", "dry", "1")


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
    """Owner ruling 2026-12-26: a bar the store holds stays. The vendor answers other prices for the two rows at the
    stretch's ends, for a bar held INSIDE the stretch, and for a held bar of the edge days outside it: none moves."""
    old, new = _held("KEEP")
    inside = {"t": _et(_dt.date(2025, 3, 14), 10, 30), "o": 7.0, "h": 7.0, "l": 7.0, "c": 7.0, "v": 3}   # an odd lot
    bars_sqlite.put_bars("KEEP", "60", [inside])
    before = _stored("KEEP")
    vendor_rows = ([dict(b, o=9.9, h=9.9, l=9.9, c=9.9, v=999) for b in (old[-2], old[-1], inside, new[0], new[1])]
                   + _gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(vendor_rows))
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

def test_H6_a_clean_empty_answer_proves_the_gap(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    old, new = _held("EMPT")
    out = hf.run_job("EMPT", "60", old[-1]["t"], new[0]["t"])
    assert out["proved"] == 1 and out["new_rows"] == 0
    assert _cut("EMPT") == len(old) + len(new)       # the vendor has nothing there: served through
    assert _logged("hole_fill_rows") == [] and len(_logged("hole_fill_spans", "read")) == 1


def test_H6b_an_unclear_empty_answer_proves_nothing(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=False))
    old, new = _held("UNCL")
    out = hf.run_job("UNCL", "60", old[-1]["t"], new[0]["t"])
    assert out["proved"] == 0 and out["why"] == "incomplete" and bars_fetch.proven_spans("UNCL", "60") == []
    assert _cut("UNCL") == len(new) and _logged("hole_fill_spans") == []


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

@pytest.mark.parametrize("env", [{"BARS_HOLE_FILL": "0"}, {"BARS_API_ENABLED": "0"}, {"BARS_HOLE_FILL_ON_READ": "0"}])
def test_H7_off_or_not_bars_api_or_reads_not_asked_queues_nothing(armed, monkeypatch, env):
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    _halted("OFF")
    _cut("OFF")
    assert not hf._queue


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
    assert hf.undo("other-run") == {"spans": 0, "rows": 0, "kept": 0, "not_forgotten": 0, "tickers": []}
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
    assert hf._cli(["undo"]) == 2 and hf._cli([]) == 2
    assert _cut("CLI") == len(new)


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
