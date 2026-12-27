"""tools/history_lake/identity.py `_events_cut_day` (2026-12-27, DD): an EVENTS cut starts at the bars' run when every
other company's claim on the symbol ended by the run's first day.

DD's vendor record (DuPont de Nemours, CIK 1666700) holds ONE event, 2026-06-24: the day of its 1-for-3 reverse split.
EIDP's preferred records (CIK 30554) claim DD from 2003-09-10 until their next event, CTA on 2019-06-03. DD's own bars
stop 2017-08-31 (EIDP into DowDuPont) and start again 2019-06-03 (DowDuPont renamed DuPont, ticker DD), with no break
since. The events cut at 2026-06-24 dropped DuPont's 2019-06-03 .. 2026-06-23 bars from the lake while bars-api still
served them (series starts disagreed; PR #6617's DD seam). The records below are the vendor's, verbatim."""
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools" / "history_lake"))
sys.path.insert(0, str(ROOT))
import identity as I  # noqa: E402
import publish as P  # noqa: E402
from tools.history_lake import series_start as S  # noqa: E402

DD = {"ticker": "DD", "status": "ok", "name": "DuPont de Nemours, Inc. Common Stock",
      "composite_figi": "BBG00BN961G4", "cik": "0001666700", "events": [{"date": "2026-06-24", "ticker": "DD"}]}
CTAPA = {"ticker": "CTApA", "status": "ok", "name": "EIDP, Inc. Preferred Stock $3.50 Series", "composite_figi": None,
         "cik": "0000030554", "events": [{"date": "2019-06-03", "ticker": "CTA"}, {"date": "2003-09-10", "ticker": "DD"}]}
RECORDS = [DD, CTAPA]


def e(first_day, last_day):
    return {"bars": 10, "bytes": 100, "crc": 1, "first": I.et_midnight(first_day) + 9 * 3600,
            "last": I.et_midnight(last_day) + 16 * 3600, "off": 0}


def dd_doc():
    """DD's own 60m entries: EIDP's to 2017-08-31, the 21-month gap, DuPont's from 2019-06-03 through the split."""
    own = {"2016": e("2016-01-04", "2016-12-30"), "2017": e("2017-01-03", "2017-08-31"),
           "2019": e("2019-06-03", "2019-12-31"), "2026": e("2026-01-02", "2026-12-24")}
    own.update({str(y): e(f"{y}-01-02", f"{y}-12-31") for y in range(2020, 2026)})
    return {"v": 1, "symbol": "DD", "series": {"60": own}}


def lake():
    return {"DD": dd_doc()}


@pytest.fixture
def armed(monkeypatch):
    for mod in {I, P.identity, S.identity}:
        monkeypatch.setattr(mod, "EVENTS_RUN_BOUND", True)


def runs():
    return I.current_runs(lake(), RECORDS)


def test_off_by_default_the_cut_stays_at_the_event_day():
    assert I.EVENTS_RUN_BOUND is False
    assert I.plan(RECORDS, have={"DD"}, runs=runs())["DD"] == {"since": "2026-06-24", "cut": True, "segments": []}


def test_armed_dd_starts_at_its_run_where_eidps_claim_ended(armed):
    assert I.et_day_of(runs()["DD"]["first"]) == "2019-06-03"
    assert I.plan(RECORDS, have={"DD"}, runs=runs())["DD"] == {"since": "2019-06-03", "cut": True, "segments": []}


def test_armed_without_runs_the_event_day_stands(armed):
    assert I.plan(RECORDS, have={"DD"})["DD"]["since"] == "2026-06-24"


def test_armed_an_open_claim_keeps_the_event_day(armed):
    # the other company's newest event still names DD: it may hold DD over the run, so nothing moves
    open_claim = dict(CTAPA, events=[{"date": "2003-09-10", "ticker": "DD"}], ticker="DD2")
    p = I.plan([DD, open_claim], have={"DD"}, runs=I.current_runs(lake(), [DD, open_claim]))
    assert p["DD"]["since"] == "2026-06-24"


def test_armed_a_claim_that_ends_inside_the_run_keeps_the_event_day(armed):
    # (MSGE / CR shape) the other company held the symbol after the run's first bar: those bars may be its own
    late = dict(CTAPA, events=[{"date": "2020-03-02", "ticker": "CTA"}, {"date": "2003-09-10", "ticker": "DD"}])
    p = I.plan([DD, late], have={"DD"}, runs=I.current_runs(lake(), [DD, late]))
    assert p["DD"]["since"] == "2026-06-24"


def test_armed_a_run_that_starts_at_the_event_day_is_unchanged(armed):
    # (FB shape) the bars break right before the event day: the cut day is the event day either way
    doc = {"v": 1, "symbol": "DD", "series": {"60": {"2017": e("2017-01-03", "2017-08-31"),
                                                     "2026": e("2026-06-24", "2026-12-24")}}}
    p = I.plan(RECORDS, have={"DD"}, runs=I.current_runs({"DD": doc}, RECORDS))
    assert p["DD"]["since"] == "2026-06-24"


def test_armed_no_break_before_the_event_day_keeps_it(armed):
    # bars with no 21-day gap at all: nothing separates the companies (AA 2016's same-day handover), never moved
    doc = {"v": 1, "symbol": "DD", "series": {"60": {str(y): e(f"{y}-01-02", f"{y}-12-31") for y in range(2015, 2027)}}}
    assert I.current_runs({"DD": doc}, RECORDS) == {}
    assert I.plan(RECORDS, have={"DD"}, runs={})["DD"]["since"] == "2026-06-24"


def test_armed_a_stitched_series_keeps_the_event_day(armed):
    # a stitched window ends at the event day: moving the cut earlier would overlap it
    renamed = dict(DD, events=[{"date": "2026-06-24", "ticker": "DD"}, {"date": "2019-06-03", "ticker": "DDX"}])
    idx = {"DD": dd_doc(), "DDX": {"v": 1, "symbol": "DDX", "series": {"60": {"2019": e("2019-06-03", "2019-12-31")}}}}
    p = I.plan([renamed, CTAPA], have=idx.keys(), runs=I.current_runs(idx, [renamed, CTAPA]))
    assert p["DD"]["segments"] and p["DD"]["since"] == "2026-06-24"


def test_publish_applies_it_in_dry_and_proven_modes_never_under_0(armed):
    said = []
    assert P.proven_plans(lake(), RECORDS, "dry", say=said.append)["DD"]["since"] == "2019-06-03"
    assert P.proven_plans(lake(), RECORDS, "1", say=said.append, liquid={})["DD"]["since"] == "2019-06-03"
    assert P.proven_plans(lake(), RECORDS, "0", say=said.append)["DD"]["since"] == "2026-06-24"


def test_publish_off_is_the_event_day_in_every_mode():
    said = []
    for mode in ("dry", "0"):
        assert P.proven_plans(lake(), RECORDS, mode, say=said.append)["DD"]["since"] == "2026-06-24"


def test_the_table_and_the_lake_agree(armed):
    plans = P.proven_plans(lake(), RECORDS, "dry", say=lambda *_a: None)
    found = S.starts(lake(), RECORDS, {}, keep={})
    assert found["DD"] == {"since": plans["DD"]["since"], "proof": "events"} == {"since": "2019-06-03", "proof": "events"}
    applied = {"DD": dd_doc()}
    I.apply(applied, plans)
    firsts = [v["first"] for v in applied["DD"]["series"]["60"].values()]
    assert min(firsts) >= I.et_midnight("2019-06-03")                    # EIDP's 2016-2017 entries dropped
    assert any(f < I.et_midnight("2026-06-24") for f in firsts)          # DuPont's 2019-2026 entries kept


def test_the_table_over_the_published_index_keeps_the_lakes_day(armed):
    # the table reads the PUBLISHED indexes: after an armed publish DD's entries before 2019-06-03 are gone, so the run
    # cannot be re-derived there. The table states the day the lake applied, not the event day
    plans = P.proven_plans(lake(), RECORDS, "dry", say=lambda *_a: None)
    published = {"DD": dd_doc()}
    I.apply(published, plans)
    assert published["DD"]["identity"]["since"] == "2019-06-03"
    assert S.starts(published, RECORDS, {}, keep={})["DD"] == {"since": "2019-06-03", "proof": "events"}


def test_the_table_over_an_index_published_off_keeps_the_event_day():
    plans = P.proven_plans(lake(), RECORDS, "dry", say=lambda *_a: None)
    published = {"DD": dd_doc()}
    I.apply(published, plans)
    assert S.starts(published, RECORDS, {}, keep={})["DD"] == {"since": "2026-06-24", "proof": "events"}
