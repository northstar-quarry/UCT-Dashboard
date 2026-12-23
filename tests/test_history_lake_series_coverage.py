"""The nightly series-start checks: coverage (series_coverage.py), the STAGED events refresh (ticker_events.py) and
their wiring into the lake's daily run (daily.nightly / daily._after_publish), 2026-12-22, review of #6041.
Numbers only; no network, no lake."""
import json
import os
import sys
import urllib.error
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools" / "history_lake"))
import daily as D  # noqa: E402
import identity as I  # noqa: E402
import series_coverage as C  # noqa: E402
import ticker_events as T  # noqa: E402

DAY = 86400


def e(first_day, last_day, **k):
    return dict({"bars": 10, "bytes": 100, "crc": 1, "first": I.et_midnight(first_day) + 9 * 3600 + 1800,
                 "last": I.et_midnight(last_day) + 16 * 3600, "off": 0}, **k)


def doc(sym, *spans):
    return {"v": 1, "symbol": sym, "series": {"1": {a + f"#{i}": e(a, b) for i, (a, b) in enumerate(spans)}}}


def lake():
    return {
        "OK": doc("OK", ("2005-01-03", "2008-06-10"), ("2026-02-11", "2026-12-21")),       # in the table
        "KEPT": doc("KEPT", ("2019-01-02", "2019-06-28"), ("2020-08-03", "2026-12-21")),    # on the keep list
        "MISS": doc("MISS", ("2005-01-03", "2008-06-10"), ("2026-11-23", "2026-12-21")),    # neither
        "OLD": doc("OLD", ("2005-01-03", "2008-06-10"), ("2025-01-02", "2026-12-21")),      # a known miss
        "SHORT": doc("SHORT", ("2020-01-02", "2024-03-01"), ("2024-04-15", "2026-12-21")),  # 45 days: not long dark
        "GONE": doc("GONE", ("2005-01-03", "2008-06-10"), ("2019-03-01", "2019-12-31")),    # not trading
        "EARLY": doc("EARLY", ("2005-01-03", "2008-06-10"), ("2026-02-11", "2026-12-21")),  # table day inside the run
        "SPY": doc("SPY", ("2003-09-10", "2026-12-21")),
    }


TABLE = {"version": 2, "start": {"2026-02-11": "OK", "2026-06-03": "EARLY", "2015-01-02": "SPY"}}
CLEAN = {"start": {"2026-02-11": "OK EARLY"}}
KEEP = {"KEPT": {"asof": "2019-06-28"}}
NOW = I.et_midnight("2026-12-22") + 3600


def test_the_check_names_every_recent_long_dark_run_the_table_misses():
    rep = C.check(lake(), TABLE, KEEP, events_read_at=NOW - 2 * DAY, now=NOW, known=["OLD"],
                  reasons={"MISS": {"why": "the same name under ids that cannot prove another company"}})
    assert (rep["covered"], rep["kept"], rep["misses"]) == (2, 1, 2)            # OK + EARLY covered; KEPT; MISS, OLD
    assert rep["miss_symbols"] == ["MISS", "OLD"]
    assert [m["t"] for m in rep["new_misses"]] == ["MISS"]                      # OLD was already known
    # a same-name / untyped return the plan left as doubt is FLAGGED, never silently counted
    assert rep["new_misses"][0] == {"t": "MISS", "last_before": "2008-06-10", "back": "2026-11-23", "dark_days": 6740,
                                    "doubt": "the same name under ids that cannot prove another company"}
    assert [m["t"] for m in rep["doubts"]] == ["MISS"] and "MISS(doubt)" in C.summary(rep)
    # a table day after the current run's first bar would hide the current company's own rows
    assert rep["cuts_run"] == [{"t": "EARLY", "table": "2026-06-03", "run_first": "2026-02-11"},
                               {"t": "SPY", "table": "2015-01-02", "run_first": "2003-09-10"}]
    assert rep["events_stale"] is False and rep["alert"] is True
    # known cuts and known misses, a fresh file: quiet (a standing case does not alert every night, review L3)
    quiet = C.check(lake(), TABLE, KEEP, events_read_at=NOW, now=NOW, known=["MISS", "OLD"], known_cuts=["EARLY", "SPY"])
    assert quiet["alert"] is False and quiet["new_cuts_run"] == [] and len(quiet["cuts_run"]) == 2
    # a reviewed CUT verdict is not "kept": it must be in the table
    cut = C.check(lake(), CLEAN, {"KEPT": {"asof": "2019-06-28", "verdict": "cut"}}, events_read_at=NOW, now=NOW)
    assert "KEPT" in cut["miss_symbols"]


def test_a_stale_or_missing_events_file_alerts():
    assert C.check(lake(), CLEAN, KEEP, events_read_at=NOW - 7 * DAY, now=NOW, known=["MISS", "OLD"])["alert"] is False
    late = C.check(lake(), CLEAN, KEEP, events_read_at=NOW - 7.2 * DAY, now=NOW, known=["MISS", "OLD"])
    assert late["events_stale"] is True and late["alert"] is True and "7.2 days old" in C.summary(late)
    assert C.check(lake(), CLEAN, KEEP, events_read_at=None, now=NOW, known=["MISS", "OLD"])["events_stale"] is True


def test_the_events_age_is_its_newest_successful_read_not_the_files_mtime(tmp_path):
    p = tmp_path / "ticker_events.jsonl"
    assert T.newest_read(p) is None
    p.write_text(json.dumps({"ticker": "A", "status": "ok", "events": []}) + "\n", encoding="utf-8")
    os.utime(p, (NOW - 40 * DAY, NOW - 40 * DAY))
    assert T.newest_read(p) == NOW - 40 * DAY                                   # no stamps: the file's own date
    lines = [{"ticker": "A", "status": "ok", "events": [], "fetched": "2026-11-01"},
             {"ticker": "B", "status": "not_found", "events": [], "fetched": "2026-12-21"}]
    p.write_text("".join(json.dumps(r) + "\n" for r in lines), encoding="utf-8")   # rewritten today ...
    assert T.newest_read(p) == I.et_midnight("2026-11-01")                      # ... its last good read is 11-01


def test_a_cut_the_lake_already_published_is_no_gap():
    idx = lake()
    idx["MISS"] = {"v": 1, "symbol": "MISS", "series": {"1": {"2026-11": e("2026-11-23", "2026-12-21",
                                                                              **{"from": I.et_midnight("2026-11-23")})}}}
    rep = C.check(idx, TABLE, KEEP, events_read_at=NOW, now=NOW, known=["OLD"])
    assert "MISS" not in rep["miss_symbols"] and rep["new_misses"] == []


def _ref(tmp_path, records=(), fetched="2026-12-21"):
    (tmp_path / "ref").mkdir(parents=True, exist_ok=True)
    ev = tmp_path / "ref" / "ticker_events.jsonl"
    ev.write_text("".join(json.dumps(dict(r, fetched=fetched)) + "\n" for r in records), encoding="utf-8")
    return ev


def test_the_first_run_seeds_the_baseline_and_a_later_miss_alerts(tmp_path):
    _ref(tmp_path, [{"ticker": "SPY", "status": "ok", "events": [{"date": "2003-09-10", "ticker": "SPY"}]}])
    posted, said = [], []
    rep = C.run(tmp_path, lake(), CLEAN, now=NOW, log=said.append, poster=posted.append, keep=KEEP, holders={})
    assert rep["baseline_seeded"] is True and rep["alert"] is False and posted == []
    assert json.loads((tmp_path / C.STATE).read_text())["known"] == ["MISS", "OLD"]
    assert json.loads((tmp_path / C.REPORT).read_text())["misses"] == 2
    idx = dict(lake(), NEWMISS=doc("NEWMISS", ("2005-01-03", "2008-06-10"), ("2026-12-01", "2026-12-21")))
    rep = C.run(tmp_path, idx, CLEAN, now=NOW, log=said.append, poster=lambda t: posted.append(t) or True, keep=KEEP,
                holders={})
    assert [m["t"] for m in rep["new_misses"]] == ["NEWMISS"] and rep["posted"] is True
    assert len(posted) == 1 and "NEW misses (1): NEWMISS" in posted[0] and said[-1].startswith("[lake-daily] ALERT")
    assert rep["line"] == posted[0]
    rep = C.run(tmp_path, dict(idx, X2=idx["NEWMISS"] | {"symbol": "X2"}), CLEAN, now=NOW, log=said.append,
                poster=lambda t: 1 / 0, keep=KEEP, holders={})
    assert rep["posted"] is False and "not posted (ZeroDivisionError)" in said[-1]


def test_the_check_names_the_plans_doubts(tmp_path):
    """A same-CIK, same-name return with no share type is DOUBT in the plan: the check names it (review of #6041)."""
    _ref(tmp_path, [{"ticker": "MISS", "status": "ok", "name": "Misscorp Inc", "cik": "0000000005",
                     "events": [{"date": "2026-11-23", "ticker": "MISS"}]}])
    holders = {"MISS": {"asof": "2008-06-10", "name": "MISSCORP INC COM STK", "cik": "0000000005", "type": None,
                        "composite_figi": None, "list_date": None}}
    rep = C.run(tmp_path, lake(), CLEAN, now=NOW, log=lambda _l: None, poster=lambda _t: False, keep=KEEP,
                holders=holders)
    assert [m["t"] for m in rep["doubts"]] == ["MISS"] and "DOUBT" in rep["line"]


def test_the_webhook_is_optional():
    assert C.post("x", env={}) is False
    assert C.post("x", env={"SERIES_COVERAGE_WEBHOOK": "not-a-url"}) is False


# ── ticker_events.py: staged, never the live file ───────────────────────────────────────────────

def test_the_refresh_reads_new_tickers_then_new_runs_then_the_oldest_within_its_budget():
    records = {"AAA": {"ticker": "AAA", "fetched": "2026-12-01"}, "BBB": {"ticker": "BBB"},
               "CCC": {"ticker": "CCC", "fetched": "2026-12-20"}, "DDD": {"ticker": "DDD", "fetched": "2026-12-10"}}
    runs = {"CCC": {"first": I.et_midnight("2026-12-21") + 34200, "last": 0},
            "DDD": {"first": I.et_midnight("2026-11-02") + 34200, "last": 0}}
    today = ["AAA", "BBB", "CCC", "DDD", "NEW1", "NEW2"]
    assert T.plan(records, today, runs, 99, file_day="2026-11-16") == ["NEW1", "NEW2", "CCC", "BBB", "AAA", "DDD"]
    assert T.plan(records, today, runs, 3, file_day="2026-11-16") == ["NEW1", "NEW2", "CCC"]
    assert T.plan(records, today, runs, 0, file_day="2026-11-16") == []


META = {"ticker": "META", "status": "ok", "name": "Meta", "cik": "0001326801", "composite_figi": None,
        "events": [{"date": "2012-05-18", "ticker": "FB"}, {"date": "2022-06-09", "ticker": "META"}]}
FBETF = {"ticker": "FB", "status": "ok", "name": "ProShares", "cik": "0001174610", "composite_figi": None,
         "events": [{"date": "2025-06-26", "ticker": "FB"}]}


def test_a_downgraded_record_never_replaces_a_good_one():
    records = {"META": dict(META), "FB": dict(FBETF)}

    def read(t):
        return {"META": {"ticker": "META", "status": "not_found", "events": []},
                "FB": {"ticker": "FB", "status": "ok", "events": [{"date": "2025-06-26", "ticker": "OTHER"}]}}.get(t)
    st = T.merge(records, ["META", "FB", "NEWT"], read, "2026-12-22")
    assert [d["ticker"] for d in st["downgrades"]] == ["META", "FB"]
    assert records["META"] == META and records["FB"] == FBETF                   # the old records stand
    assert st["failed"] == 1 and st["asked"] == 3                               # NEWT: no answer


def test_the_refresh_is_bounded_by_time_and_by_failures_in_a_row():
    clock = iter(range(100))
    st = T.merge({}, ["A", "B", "C", "D"], lambda t: None, "2026-12-22", deadline=2, clock=lambda: next(clock))
    assert st["asked"] == 2 and st["stopped"] == "time budget"
    st = T.merge({}, [f"T{i}" for i in range(30)], lambda t: None, "2026-12-22", max_failures=10)
    assert st["asked"] == 10 and st["stopped"] == "10 failed reads in a row"
    ok = lambda t: {"ticker": t, "status": "ok", "events": [{"date": "2026-01-02", "ticker": t}]}  # noqa: E731
    reads = iter([None] * 9 + [1] + [None] * 9)
    st = T.merge({}, [f"T{i}" for i in range(19)], lambda t: ok(t) if next(reads) else None, "2026-12-22")
    assert st["stopped"] is None and st["asked"] == 19                          # a success resets the count


def test_the_staged_refresh_never_touches_the_live_file_and_lists_the_plan_change(tmp_path):
    live = _ref(tmp_path, [META, FBETF], fetched="2026-11-16")
    before = live.read_bytes()
    idx = {"META": doc("META", ("2022-06-09", "2026-12-21")), "FB": doc("FB", ("2012-05-18", "2026-12-21"))}
    reads = {"META": {"ticker": "META", "status": "not_found", "events": []},
             "FB": dict(FBETF, events=[{"date": "2025-07-01", "ticker": "FB"}])}
    st = T.refresh(tmp_path, idx, lambda t: reads.get(t), limit=10, today="2026-12-22", log=lambda _l: None)
    assert live.read_bytes() == before                                          # ⛔ never the live file
    staged = T.read_all(tmp_path / "ref" / T.STAGED)
    assert staged["META"] == dict(META, fetched="2026-11-16") and staged["FB"]["fetched"] == "2026-12-22"
    assert [d["ticker"] for d in st["downgrades"]] == ["META"] and st["pending"] is True
    diff = json.loads((tmp_path / "ref" / T.DIFF).read_text())
    assert diff["plan_diff"] == {"added": 0, "removed": 0, "changed": 1}
    assert diff["diff"]["changed"]["FB"]["to"]["since"] == "2025-07-01"
    # promote: refused without --yes; with it the staged file replaces the live one, the old kept
    assert T.promote(tmp_path, yes=False, log=lambda _l: None) == 2 and live.read_bytes() == before
    assert T.promote(tmp_path, yes=True, log=lambda _l: None) == 0
    assert T.read_all(live)["FB"]["fetched"] == "2026-12-22"
    assert (tmp_path / "ref" / "ticker_events.prev.jsonl").read_bytes() == before
    assert not (tmp_path / "ref" / T.STAGED).exists()


class _Resp:
    def __init__(self, body):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return self.body


def test_a_vendor_read_retries_then_gives_up_and_a_404_is_not_found():
    calls, naps = [], []

    def flaky(req, timeout):
        calls.append(timeout)
        if len(calls) < 3:
            raise urllib.error.HTTPError(req.full_url, 500, "x", {}, None)
        return _Resp(json.dumps({"results": {"name": "N", "cik": "1", "events": [
            {"type": "ticker_change", "date": "2026-01-02T00:00:00", "ticker_change": {"ticker": "AB"}}]}}).encode())
    read = T.vendor_events("k", tries=3, timeout=7, sleep=naps.append, urlopen=flaky)
    assert read("AB") == {"ticker": "AB", "status": "ok", "name": "N", "composite_figi": None, "cik": "1",
                          "events": [{"date": "2026-01-02", "ticker": "AB"}]}
    assert calls == [7, 7, 7] and naps == [1.5, 3.0]
    calls.clear()
    read = T.vendor_events("k", tries=3, sleep=naps.append, urlopen=lambda req, timeout: (_ for _ in ()).throw(OSError()))
    assert read("AB") is None
    gone = T.vendor_events("k", urlopen=lambda req, timeout: (_ for _ in ()).throw(
        urllib.error.HTTPError(req.full_url, 404, "x", {}, None)))
    assert gone("ZZ") == {"ticker": "ZZ", "status": "not_found", "events": []}


def test_the_switches_and_the_budget():
    assert not T.enabled({}) and C.enabled({})                                  # the refresh is OFF by default
    assert T.enabled({"LAKE_EVENTS_REFRESH": "1"}) and not T.enabled({"LAKE_EVENTS_REFRESH": "yes"})
    assert not C.enabled({"LAKE_SERIES_COVERAGE": "0"})
    assert T.budget({}) == 600 and T.budget({"LAKE_EVENTS_REFRESH_MAX": "50"}) == 50
    assert T.budget({"LAKE_EVENTS_REFRESH_MAX": "x"}) == 600 and T.budget({"LAKE_EVENTS_REFRESH_MAX": "-3"}) == 0


# ── daily: step 9 once a night, outside market hours, after the lease and the status, never failing ──

def _night(hour):
    import datetime as dt
    return dt.datetime(2026, 12, 23, hour, 30).timestamp()


def _pass(tmp_path, t, env=None, reader=None, table=TABLE, status=None, fetched="2026-12-21"):
    _ref(tmp_path, [{"ticker": "SPY", "status": "ok", "events": [{"date": "2003-09-10", "ticker": "SPY"}]}], fetched)
    status, said = ({} if status is None else status), []
    got = D.nightly(tmp_path, status, log=said.append, now=lambda: t, env={} if env is None else env,
                    read_table=lambda: table, events_reader=reader or (lambda: (lambda tk: None)),
                    read_indexes=lambda folder: lake())
    return got, status, said


def test_the_nightly_pass_runs_once_a_night_outside_market_hours(tmp_path):
    assert _pass(tmp_path, _night(10))[0] is None                                       # market hours: skipped
    assert _pass(tmp_path, _night(15))[0] is None
    got, status, said = _pass(tmp_path, _night(0))
    assert status["nightly"] is got and got["coverage"]["misses"] == 3 and got["events"] == "off"
    assert (tmp_path / C.REPORT).exists() and not (tmp_path / "ref" / T.STAGED).exists()
    assert _pass(tmp_path, _night(6))[0] is None                                        # the same night: done
    assert _pass(tmp_path, _night(0) + 24 * 3600)[0] is not None                        # the next night


def test_the_nightly_alert_is_a_line_in_the_status(tmp_path):
    got, status, said = _pass(tmp_path, _night(0), table=TABLE, fetched="2026-11-16")      # 37 days: stale
    assert got["coverage"]["alert"] is True and "ticker_events.jsonl is" in status["alert"]
    assert any(s.startswith("[lake-daily] ALERT") for s in said)


def test_the_staged_refresh_runs_only_when_switched_on_and_within_the_budget(tmp_path, monkeypatch):
    got, _s, _l = _pass(tmp_path, _night(0), env={"LAKE_EVENTS_REFRESH": "1"},
                        reader=lambda: (lambda tk: {"ticker": tk, "status": "ok",
                                                    "events": [{"date": "2026-12-01", "ticker": tk}]}))
    assert got["events"]["asked"] > 0 and (tmp_path / "ref" / T.STAGED).exists()
    seen = {}
    monkeypatch.setattr(T, "refresh", lambda root, idx, read, **k: seen.update(k) or {
        "asked": 0, "new": 0, "changed": 0, "failed": 0, "stopped": None, "plan_diff": {}, "pending": False,
        "downgrades": []})
    _pass(tmp_path / "b", _night(0), env={"LAKE_EVENTS_REFRESH": "1"})
    assert seen["deadline"] == _night(0) + D.NIGHTLY_BUDGET_S and seen["limit"] == 600


def test_the_nightly_switches_turn_each_part_off(tmp_path):
    got, _s, _l = _pass(tmp_path, _night(0), env={"LAKE_EVENTS_REFRESH": "0", "LAKE_SERIES_COVERAGE": "0"})
    assert got == {"events": "off", "coverage": "off"} and not (tmp_path / C.REPORT).exists()


def test_a_failing_nightly_part_never_fails_the_run(tmp_path, monkeypatch):
    def boom():
        raise RuntimeError("no key")
    got, status, said = _pass(tmp_path, _night(0), env={"LAKE_EVENTS_REFRESH": "1"}, reader=boom, table=None)
    assert got["events"] == {"error": "RuntimeError"} and got["coverage"] == {"error": "no table"}
    assert "master's table could not be read" in status["alert"]
    # an unwritable stamp is logged, never raised (review L2)
    monkeypatch.setattr(D.os, "replace", lambda a, b: (_ for _ in ()).throw(OSError("disk")))
    got, _s, said = _pass(tmp_path / "c", _night(0))
    assert got is not None and any("stamp not written" in s for s in said)


def test_step_9_runs_after_the_lease_is_released_and_the_status_written(tmp_path):
    order = []

    class Lease:
        holder = "pc"

        def take(self, holder, ttl):
            order.append("take")

        def release(self):
            order.append("release")

    def work(*a, **k):
        order.append("work")
        (tmp_path / "daily-status.json").write_text('{"step": "verify"}', encoding="utf-8")
        a[8](0, ok=True, step="verify", reason="published through 2026-12-21")
        return D.EXIT_OK
    tree = tmp_path / "packs-7"
    tree.mkdir()
    (tree / "ledger.json").write_text(json.dumps({"days": {}}), encoding="utf-8")
    import unittest.mock as um
    with um.patch.object(D, "_work", work), um.patch.object(D, "days_to_fold", lambda *a, **k: {"asked": []}), \
            um.patch.object(D, "plan_days", lambda p: ["2026-12-21"]):
        def after(root, status, **k):
            order.append("after")
            assert json.loads((tmp_path / "daily-status.json").read_text())["exit"] == 0   # finish() already wrote it
            status["alert"] = "series-start: x"
        code = D.run(tmp_path, "packs-7", "b", "p/", runner=lambda c, log: 0, log=lambda _l: None, state=Lease(),
                     after=after)
    assert code == D.EXIT_OK and order == ["take", "work", "release", "after"]
    assert json.loads((tmp_path / "daily-status.json").read_text())["alert"] == "series-start: x"


def test_step_9_never_runs_after_a_failed_or_skipped_publish(tmp_path):
    ran = []
    for code, reason in ((D.EXIT_FAILED, "publish failed"), (D.EXIT_OK, "another writer holds the lake"),
                         (D.EXIT_OK, "the bucket holds days this PC lacks")):
        assert D._after_publish(tmp_path, code, {"reason": reason}, lambda *a, **k: ran.append(1),
                                log=lambda _l: None, now=lambda: 0, dry_run=False) == code
    assert ran == []
    def bad(*a, **k):
        raise ValueError("x")
    st = {"reason": "published through 2026-12-21"}
    assert D._after_publish(tmp_path, D.EXIT_OK, st, bad, log=lambda _l: None, now=lambda: 0, dry_run=False) == D.EXIT_OK
    assert st["nightly"] == {"error": "ValueError"}


def test_main_wires_the_nightly_pass():
    import inspect
    assert "after=nightly" in inspect.getsource(D.main)


# ── re-review r2 of #6041: staleness is an episode, never a permanent alert; the summary line carries the alert ──

def _cov(tmp_path, now, refresh_on=False):
    return C.run(tmp_path, lake(), CLEAN, now=now, log=lambda _l: None, poster=lambda _t: False, keep=KEEP, holders={},
                 refresh_on=refresh_on)


def test_a_stale_live_file_alerts_once_per_episode_when_the_refresh_is_off(tmp_path):
    _ref(tmp_path, [{"ticker": "SPY", "status": "ok", "events": []}], fetched="2026-11-16")
    C.run(tmp_path, lake(), CLEAN, now=NOW, log=lambda _l: None, poster=lambda _t: False, keep=KEEP, holders={},
          refresh_on=False)                                                   # the first run seeds the baseline
    (tmp_path / C.STATE).unlink()
    first = _cov(tmp_path, NOW)
    assert first["events_stale"] is True and first["alert"] is True and first["events_mode"] == "live"
    again = _cov(tmp_path, NOW + DAY)
    assert again["events_stale"] is True and again["alert"] is False and "(said before)" in again["line"]
    _ref(tmp_path, [{"ticker": "SPY", "status": "ok", "events": []}], fetched="2026-12-21")
    assert _cov(tmp_path, NOW + 2 * DAY)["events_stale"] is False                       # a fresh read: the episode ends
    assert _cov(tmp_path, NOW + 10 * DAY)["alert"] is True                              # stale again: a new episode


def test_with_the_refresh_on_only_a_staged_change_waiting_over_7_days_alerts(tmp_path):
    _ref(tmp_path, [{"ticker": "SPY", "status": "ok", "events": []}], fetched="2026-11-16")   # live 36 days old
    (tmp_path / C.STATE).write_text(json.dumps({"known": ["MISS", "OLD"], "known_cuts": []}), encoding="utf-8")
    assert _cov(tmp_path, NOW, refresh_on=True)["events_stale"] is False            # the live file's age: not counted
    (tmp_path / "ref" / T.STAGED).write_text("", encoding="utf-8")
    (tmp_path / "ref" / T.DIFF).write_text(json.dumps({"pending": True, "waiting_since": NOW - 3 * DAY}), encoding="utf-8")
    assert _cov(tmp_path, NOW, refresh_on=True)["alert"] is False
    late = _cov(tmp_path, NOW + 5 * DAY, refresh_on=True)
    assert late["events_stale"] is True and late["alert"] is True and "waited 8.0 days for review" in late["line"]
    assert _cov(tmp_path, NOW + 6 * DAY, refresh_on=True)["alert"] is False         # said once
    (tmp_path / "ref" / T.DIFF).write_text(json.dumps({"pending": False, "waiting_since": None}), encoding="utf-8")
    assert _cov(tmp_path, NOW + 7 * DAY, refresh_on=True)["events_stale"] is False


def test_a_staged_change_keeps_its_waiting_day_until_it_is_promoted(tmp_path):
    _ref(tmp_path, [META, FBETF], fetched="2026-11-16")
    idx = {"META": doc("META", ("2022-06-09", "2026-12-21")), "FB": doc("FB", ("2012-05-18", "2026-12-21"))}
    moved = lambda t: dict(FBETF, events=[{"date": "2025-07-01", "ticker": "FB"}]) if t == "FB" else None  # noqa: E731
    st = T.refresh(tmp_path, idx, moved, limit=10, today="2026-12-22", log=lambda _l: None, clock=lambda: 100.0)
    assert st["pending"] is True and st["waiting_since"] == 100.0 and T.staged_waiting(tmp_path) == 100.0
    st = T.refresh(tmp_path, idx, moved, limit=10, today="2026-12-23", log=lambda _l: None, clock=lambda: 200.0)
    assert st["waiting_since"] == 100.0                                               # still the first night's
    assert T.promote(tmp_path, yes=True, log=lambda _l: None) == 0 and T.staged_waiting(tmp_path) is None
    st = T.refresh(tmp_path, idx, lambda t: None, limit=10, today="2026-12-24", log=lambda _l: None, clock=lambda: 300.0)
    assert st["pending"] is False and st["waiting_since"] is None and T.staged_waiting(tmp_path) is None


def test_a_pending_staged_change_alone_is_no_nightly_alert(tmp_path):
    got, status, _l = _pass(tmp_path, _night(0), env={"LAKE_EVENTS_REFRESH": "1"},       # SPY's ok record: a downgrade
                            reader=lambda: (lambda tk: {"ticker": tk, "status": "not_found", "events": []}))
    assert got["events"]["pending"] is True and got["events"]["downgrades"] == 1 and "alert" not in status                # said in the log, not alerted


def test_the_runs_summary_line_carries_the_alert_and_is_written_last():
    assert D.summary_line(0, {"step": "verify", "ok": True, "reason": "published"}) == \
        '[lake-daily] exit 0: {"step": "verify", "days": null, "ok": true, "reason": "published"}'
    said, st = [], {"step": "verify", "ok": True, "reason": "published through 2026-12-21"}

    def after(root, status, **k):
        status["alert"] = "series-start coverage: x"
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        D._after_publish(Path(tmp), D.EXIT_OK, st, after, log=said.append, now=lambda: 0, dry_run=False)
    assert said[-1].startswith("[lake-daily] exit 0: ") and json.loads(said[-1].split(": ", 1)[1])["alert"] == \
        "series-start coverage: x"
