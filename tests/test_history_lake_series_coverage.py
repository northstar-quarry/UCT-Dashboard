"""The nightly series-start checks: coverage (series_coverage.py), the events refresh (ticker_events.py) and their
wiring into the lake's daily run (daily.nightly), 2026-12-22. Numbers only; no network, no lake."""
import json
import os
import sys
from pathlib import Path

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
KEEP = {"KEPT": {"asof": "2019-06-28"}}
NOW = I.et_midnight("2026-12-22") + 3600


def test_the_check_names_every_recent_long_dark_run_the_table_misses():
    rep = C.check(lake(), TABLE, KEEP, events_mtime=NOW - 2 * DAY, now=NOW, known=["OLD"])
    assert (rep["covered"], rep["kept"], rep["misses"]) == (2, 1, 2)            # OK + EARLY covered; KEPT; MISS, OLD
    assert rep["miss_symbols"] == ["MISS", "OLD"]
    assert [m["t"] for m in rep["new_misses"]] == ["MISS"]                      # OLD was already known
    assert rep["new_misses"][0] == {"t": "MISS", "last_before": "2008-06-10", "back": "2026-11-23", "dark_days": 6740}
    # a table day after the current run's first bar would hide the current company's own rows
    assert rep["cuts_run"] == [{"t": "EARLY", "table": "2026-06-03", "run_first": "2026-02-11"},
                               {"t": "SPY", "table": "2015-01-02", "run_first": "2003-09-10"}]
    assert rep["events_stale"] is False and rep["alert"] is True
    # a fresh file, every miss known, no table day inside a run: quiet
    quiet = C.check(lake(), {"start": {"2026-02-11": "OK EARLY"}}, KEEP, events_mtime=NOW, now=NOW,
                    known=["MISS", "OLD"])
    assert quiet["alert"] is False and quiet["new_misses"] == [] and quiet["cuts_run"] == []


def test_a_stale_or_missing_events_file_alerts():
    clean = {"start": {"2026-02-11": "OK EARLY"}}
    assert C.check(lake(), clean, KEEP, events_mtime=NOW - 7 * DAY, now=NOW, known=["MISS", "OLD"])["alert"] is False
    late = C.check(lake(), clean, KEEP, events_mtime=NOW - 7.2 * DAY, now=NOW, known=["MISS", "OLD"])
    assert late["events_stale"] is True and late["alert"] is True and "7.2 days old" in C.summary(late)
    assert C.check(lake(), clean, KEEP, events_mtime=None, now=NOW, known=["MISS", "OLD"])["events_stale"] is True


def test_a_cut_the_lake_already_published_is_no_gap():
    idx = lake()
    # the lake applied MISS's cut: the old entry is gone and the run's first entry may carry `from`
    idx["MISS"] = {"v": 1, "symbol": "MISS", "series": {"1": {"2026-11": e("2026-11-23", "2026-12-21",
                                                                              **{"from": I.et_midnight("2026-11-23")})}}}
    rep = C.check(idx, TABLE, KEEP, events_mtime=NOW, now=NOW, known=["OLD"])
    assert "MISS" not in rep["miss_symbols"] and rep["new_misses"] == []


def test_the_first_run_seeds_the_baseline_and_a_later_miss_alerts(tmp_path):
    (tmp_path / "ref").mkdir()
    ev = tmp_path / "ref" / "ticker_events.jsonl"
    ev.write_text("", encoding="utf-8")
    os.utime(ev, (NOW, NOW))
    clean = {"start": {"2026-02-11": "OK EARLY"}}
    posted, said = [], []
    rep = C.run(tmp_path, lake(), clean, now=NOW, log=said.append, poster=posted.append, keep=KEEP)
    assert rep["baseline_seeded"] is True and rep["alert"] is False and posted == []
    assert json.loads((tmp_path / C.STATE).read_text())["known"] == ["MISS", "OLD"]
    assert json.loads((tmp_path / C.REPORT).read_text())["misses"] == 2
    idx = dict(lake(), NEWMISS=doc("NEWMISS", ("2005-01-03", "2008-06-10"), ("2026-12-01", "2026-12-21")))
    rep = C.run(tmp_path, idx, clean, now=NOW, log=said.append, poster=lambda t: posted.append(t) or True, keep=KEEP)
    assert [m["t"] for m in rep["new_misses"]] == ["NEWMISS"] and rep["posted"] is True
    assert len(posted) == 1 and "NEW misses (1): NEWMISS" in posted[0] and said[-1].startswith("[lake-daily] ALERT")
    # a poster that fails never fails the check
    rep = C.run(tmp_path, dict(idx, X2=idx["NEWMISS"] | {"symbol": "X2"}), clean, now=NOW, log=said.append,
                poster=lambda t: 1 / 0, keep=KEEP)
    assert rep["posted"] is False and "not posted (ZeroDivisionError)" in said[-1]


def test_the_webhook_is_optional():
    assert C.post("x", env={}) is False
    assert C.post("x", env={"SERIES_COVERAGE_WEBHOOK": "not-a-url"}) is False


# ── ticker_events.py ─────────────────────────────────────────────────────────────────────────────

def test_the_refresh_reads_new_tickers_then_new_runs_then_the_oldest_within_its_budget():
    records = {"AAA": {"ticker": "AAA", "fetched": "2026-12-01"}, "BBB": {"ticker": "BBB"},
               "CCC": {"ticker": "CCC", "fetched": "2026-12-20"}, "DDD": {"ticker": "DDD", "fetched": "2026-12-10"}}
    runs = {"CCC": {"first": I.et_midnight("2026-12-21") + 34200, "last": 0},          # back after its record
            "DDD": {"first": I.et_midnight("2026-11-02") + 34200, "last": 0}}          # back before it: nothing new
    today = ["AAA", "BBB", "CCC", "DDD", "NEW1", "NEW2"]
    order = T.plan(records, today, runs, 99, file_day="2026-11-16")
    assert order == ["NEW1", "NEW2", "CCC", "BBB", "AAA", "DDD"]                      # BBB: no stamp = the file's day
    assert T.plan(records, today, runs, 3, file_day="2026-11-16") == ["NEW1", "NEW2", "CCC"]
    assert T.plan(records, today, runs, 0, file_day="2026-11-16") == []


def test_the_refresh_merges_keeps_a_failed_record_and_rewrites_the_file_whole(tmp_path):
    path = tmp_path / "ticker_events.jsonl"
    old_b = {"ticker": "BBB", "status": "ok", "name": "B", "cik": "1", "composite_figi": None, "events": []}
    path.write_text(json.dumps({"ticker": "AAA", "status": "ok", "events": []}) + "\n" + json.dumps(old_b) + "\n",
                    encoding="utf-8")

    def read(t):
        if t == "BBB":
            return None                                                                 # failed: the old one stands
        return {"ticker": t, "status": "ok", "name": t, "cik": "9", "composite_figi": None,
                "events": [{"date": "2026-12-01", "ticker": t}]}
    st = T.refresh(path, ["CCC", "BBB", "AAA"], read, "2026-12-22")
    assert st == {"asked": 3, "new": 1, "changed": 1, "failed": 1}
    got = [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines()]
    assert [r["ticker"] for r in got] == ["AAA", "BBB", "CCC"]
    assert got[1] == old_b and got[2]["fetched"] == "2026-12-22" and got[0]["cik"] == "9"
    assert not (tmp_path / "ticker_events.jsonl.tmp").exists()
    assert I.current_since(I.load_records(path)[0]) == "2026-12-01"                    # the lake reads it as before


def test_the_switches_and_the_budget():
    assert T.enabled({}) and C.enabled({})
    assert not T.enabled({"LAKE_EVENTS_REFRESH": "0"}) and not C.enabled({"LAKE_SERIES_COVERAGE": "0"})
    assert T.budget({}) == 600 and T.budget({"LAKE_EVENTS_REFRESH_MAX": "50"}) == 50
    assert T.budget({"LAKE_EVENTS_REFRESH_MAX": "x"}) == 600 and T.budget({"LAKE_EVENTS_REFRESH_MAX": "-3"}) == 0


# ── daily.nightly: once a night, outside market hours, never failing the run ─────────────────────

def _night(hour):
    import datetime as dt
    return dt.datetime(2026, 12, 23, hour, 30).timestamp()


def _pass(tmp_path, t, env=None, reader=None, table=TABLE):
    (tmp_path / "ref").mkdir(exist_ok=True)
    status, said = {}, []
    got = D.nightly(tmp_path, status, log=said.append, now=lambda: t, env=env or {}, read_table=lambda: table,
                    events_reader=reader or (lambda: (lambda tk: None)), read_indexes=lambda folder: lake())
    return got, status, said


def test_the_nightly_pass_runs_once_a_night_outside_market_hours(tmp_path):
    assert _pass(tmp_path, _night(10))[0] is None                                       # market hours: skipped
    assert _pass(tmp_path, _night(15))[0] is None
    got, status, said = _pass(tmp_path, _night(0))
    assert status["nightly"] is got and got["coverage"]["misses"] == 3 and got["events"]["asked"] > 0
    assert (tmp_path / C.REPORT).exists()
    assert _pass(tmp_path, _night(6))[0] is None                                        # the same night: done
    assert _pass(tmp_path, _night(0) + 20 * 3600 + 3600 * 4)[0] is not None             # the next night


def test_the_nightly_switches_turn_each_part_off(tmp_path):
    got, _s, _l = _pass(tmp_path, _night(0), env={"LAKE_EVENTS_REFRESH": "0", "LAKE_SERIES_COVERAGE": "0"})
    assert got == {"events": "off", "coverage": "off"} and not (tmp_path / C.REPORT).exists()


def test_a_failing_nightly_part_never_fails_the_run(tmp_path):
    def boom():
        raise RuntimeError("no key")
    got, _s, said = _pass(tmp_path, _night(0), reader=boom, table=None)
    assert got["events"] == {"error": "RuntimeError"} and got["coverage"] == {"error": "no table"}
    assert any("ALERT series-start coverage" in s for s in said)


def test_the_daily_run_calls_the_nightly_pass_only_after_a_verified_publish():
    import inspect
    src = inspect.getsource(D._publish_and_verify)
    tail = src[src.index('state.put_json(lake_state.LEDGER, local_ledger)'):]
    assert "after(root, status" in tail and tail.index("after(root") < tail.index('reason=f"published through')
    assert "after=nightly" in inspect.getsource(D.main)
