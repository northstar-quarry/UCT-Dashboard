"""The daily field digest of members' chart switches (api/services/chart_field_digest.py; ROADMAP-100 P1).

  D1  a day's digest: the share under 60 ms in total and by client / trigger / tf / route, the 20 slowest read from the
      top of the histogram with the ds states and hold rules recorded beside them, the held:no-room switches; the rig
      is in none of it
  D2  off (the default): nothing stored, nothing alerted; on: every trading day that is over is digested once, a day
      under target raises ONE warning in the ops alert feed (never a page, never an email, even with a webhook set)
      and keeps it in the stored digest; today and a weekend are not digested
  D3  a day at target, or with too few switches, raises nothing
  D4  the read: a day not stored is computed now, its alert what WOULD be raised, nothing sent or written
  D5  perf_beacon's housekeeping beat calls the digest, and a digest that raises never stops the beat
  D6  a digest as log lines: the total, every dimension, the device-store states over 60 ms (and that none were
      recorded, when no page sent any), the slowest groups
  D7  off prints nothing; a digested day prints its share, then those lines; a day with no switch prints one
  D8  the stored days are said once per deploy, by one process of it; one mark file per kind is left
  D9  only the newest PRINT_DAYS stored days are said, and no line is over MAX_LINE whatever a digest holds
  D10 today so far: one line per clock hour while the session is open and the hour after it, never outside
  D11 the hourly line's window follows an early close and skips a holiday
  D12 a failure in the lines is printed and costs the digest nothing
  D13 the lines hold only names from perf_beacon's fixed lists, fixed words and numbers
  D14 today's line is not asked for while the beacon store's one-time rebuild runs, and is said on the next beat
(The presses by device, 2026-12-30: tests/test_chart_field_digest_presses.py; here they are the line NO_PRESSES. The prepared
chart, 2026-12-30: tests/test_chart_field_digest_prepared.py; here NO_PREPARED and TODAY_PREPARED.)
(The screens themselves, 2026-12-29: tests/test_perf_beacon_screen.py S4, S5; the extended-hours copies' bit:
tests/test_perf_beacon_eth_cohort.py.)
"""
from __future__ import annotations

import json
import threading
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import chart_field_digest as fd
from api.services import chart_health_alerts as cha
from api.services import perf_beacon as pb

ET = ZoneInfo("America/New_York")
THU = datetime(2026, 12, 10, 15, 0, tzinfo=ET).timestamp()          # a trading day, in session
SAT = datetime(2026, 12, 12, 12, 0, tzinfo=ET).timestamp()          # not a trading day
MON_NOON = datetime(2026, 12, 14, 12, 0, tzinfo=ET).timestamp()     # the beat that digests last week
ROUTE = {r: i for i, r in enumerate(pb.SWITCH_ROUTE)}
TRIG = {t: i for i, t in enumerate(pb.SWITCH_TRIGGER)}
DS = {d: i for i, d in enumerate(pb.SWITCH_DS)}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(tmp_path / "perf.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in (fd.FLAG, fd.TARGET_FLAG, fd.MIN_FLAG, pb.KILL_SWITCH):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    monkeypatch.setattr(fd, "_claimed", set(), raising=False)      # a new process: nothing said yet
    monkeypatch.delenv("RAILWAY_DEPLOYMENT_ID", raising=False)
    cha.clear()
    pages, mails = [], []
    monkeypatch.setattr(cha, "_page_discord", lambda *a, **k: pages.append(a))
    monkeypatch.setattr(cha, "_email_second_transport", lambda *a, **k: mails.append(a))
    monkeypatch.setenv("DISCORD_OPS_WEBHOOK_URL", "https://discord.invalid/ops")   # a page WOULD be possible
    yield tmp_path, pages, mails
    cha.clear()


def _cell(tf, store, trig, route, rth, counts):
    return [tf, store, trig, route, rth, *counts]


def _holds(by):
    """holds: {(trigger, rule): (all, under60)}"""
    v = [0] * (len(pb.SWITCH_TRIGGER) * len(pb.SWITCH_HOLD_WHY) * 2)
    for (trig, why), (n_all, n_under) in by.items():
        i = (TRIG[trig] * len(pb.SWITCH_HOLD_WHY) + pb.SWITCH_HOLD_WHY.index(why)) * 2
        v[i], v[i + 1] = n_all, n_under
    return v


def _seed(now=THU):
    # 100 switches from a desktop: 90 fast list keys (route now, store on), 10 typed daily holds, 6 of them 500+ ms
    fast = [40, 30, 20, 0, 0, 0, 0, 0, 0, 0, 0]
    held = [0, 0, 0, 0, 2, 0, 2, 0, 0, 0, 6]
    r1 = {"page": "/charts", "client": "desktop", "kind": "switches", "switches": {
        "v": 1, "counters": [3, 0, 0, 0, 0, 0, 0],
        "cells": [_cell(1, 1, TRIG["list-key"], ROUTE["now"], 1, fast),
                  _cell(2, 0, TRIG["typed"], ROUTE["daily-hold"], 1, held)],
        "ds": [[2, DS["held:no-room"], *[0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 4]],
               [2, DS["ready"], *[0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 2]]],
        "holds": _holds({("typed", "deep-device"): (10, 2)})}}
    # 20 browser clicks, 16 of them 100-150 ms, from another sender
    r2 = {"page": "/charts", "client": "browser", "kind": "switches", "switches": {
        "v": 1, "counters": [0, 0, 0, 0, 0, 0, 0],
        "cells": [_cell(1, 1, TRIG["click"], ROUTE["deferred"], 0, [4, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0])]}}
    # the rig: 50 switches of 500+ ms that must be in NONE of the members' numbers
    rig = {"page": "/charts", "client": "desktop", "kind": "switches", "switches": {
        "v": 1, "rig": 1, "counters": [0, 0, 0, 0, 0, 0, 0],
        "cells": [_cell(0, 1, TRIG["list-key"], ROUTE["now"], 1, [0] * 10 + [50])]}}
    for ip, r in (("198.51.100.1", r1), ("198.51.100.2", r2), ("198.51.100.3", rig)):
        assert pb.record(r, ip=ip, country_header="US", now=now)["stored"] == 1


def test_D1_a_days_digest_reads_shares_slowest_causes_and_no_room(store):
    _seed()
    d = fd.build_day("2026-12-10")
    assert (d["switches"], d["under_60"], d["over_60"]) == (120, 96, 24), "the rig's 50 are in no member number"
    assert d["under_60_pct"] == 80.0 and d["trading_day"] is True
    assert d["by"]["client"]["desktop"]["under_60"] == 92 and d["by"]["client"]["browser"]["under_60_pct"] == 20.0
    assert d["by"]["trigger"]["typed"] == {"switches": 10, "under_60": 2, "over_60": 8, "under_60_pct": 20.0}
    assert set(d["by"]["route"]) == {"now", "daily-hold", "deferred"} and d["by"]["session"]["extended"]["switches"] == 20
    # the slowest 20, read from the top bucket down: 500+ (the 6 typed holds), then 100-150 (14 of the 16 clicks)
    s = d["slowest"]
    assert sum(g["switches"] for g in s) == 20
    assert [(g["lo_ms"], g["hi_ms"], g["switches"], g["trigger"], g["route"]) for g in s] == [
        (500, None, 6, "typed", "daily-hold"), (100, 150, 14, "click", "deferred")]
    top = s[0]
    assert top["ds"] == [{"ds": "held:no-room", "switches": 4}, {"ds": "ready", "switches": 2}]
    assert top["hold"] == [{"rule": "deep-device", "over_60": 8}]
    assert "hold" not in s[1] and s[1]["ds"] == []
    assert d["no_room"]["switches"] == 6 and d["no_room"]["over_60"] == 6 and d["no_room"]["devices"] is None
    assert d["counters"]["superseded"] == 3
    assert d["under_target"] is True and d["alert"]["key"] == "chart_field_digest_under_target:2026-12-10"
    assert "80.0% of 120" in d["alert"]["message"] and "ds=held:no-room" in d["alert"]["message"]


def test_D2_off_by_default_then_one_warning_per_day_under_target_never_a_page(store, monkeypatch):
    tmp, pages, mails = store
    _seed()
    assert fd.step(now=MON_NOON) == []
    assert not (tmp / fd.STORE_FILE).exists() and cha.list_recent() == []

    monkeypatch.setenv(fd.FLAG, "1")
    done = fd.step(now=MON_NOON)
    # the trading days of the last week that are over: Mon 12-07 .. Fri 12-11, never Sat / Sun or today
    assert done == ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]
    stored = json.loads((tmp / fd.STORE_FILE).read_text())["days"]
    assert stored["2026-12-10"]["alert"]["sent"] is True and stored["2026-12-10"]["under_60_pct"] == 80.0
    assert stored["2026-12-09"]["insufficient"] is True and stored["2026-12-09"]["alert"] is None
    (a,) = cha.list_recent()
    assert a["alert_key"] == "chart_field_digest_under_target:2026-12-10" and a["severity"] == "warning"
    assert pages == [] and mails == [], "a warning must never page Discord or email"
    assert fd.step(now=MON_NOON + 600) == [] and len(cha.list_recent()) == 1, "a day is digested once"


def test_D3_at_target_or_too_few_switches_raises_nothing(store, monkeypatch):
    _seed()
    monkeypatch.setenv(fd.FLAG, "1")
    monkeypatch.setenv(fd.TARGET_FLAG, "75")
    fd.step(now=MON_NOON)
    assert fd.stored()["2026-12-10"]["under_target"] is False and cha.list_recent() == []
    (store[0] / fd.STORE_FILE).unlink()
    monkeypatch.setenv(fd.TARGET_FLAG, "100")
    monkeypatch.setenv(fd.MIN_FLAG, "500")
    fd.step(now=MON_NOON)
    assert fd.stored()["2026-12-10"]["insufficient"] is True and cha.list_recent() == []


def test_D4_the_read_computes_unstored_days_and_sends_nothing(store):
    tmp, pages, _ = store
    _seed()
    _seed(now=SAT)                                  # a weekend's switches: today so far, never a digested day
    r = fd.read(days=7, now=SAT + 3600)
    assert r["enabled"] is False and r["today"]["partial"] is True and r["today"]["switches"] == 120
    days = {x["day"]: x for x in r["days"]}
    assert "2026-12-12" not in days and set(days) == {"2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"}
    assert days["2026-12-10"]["stored"] is False and days["2026-12-10"]["alert"]["sent"] is False
    assert r["alerts"] == [{"day": "2026-12-10", **days["2026-12-10"]["alert"]}]
    assert cha.list_recent() == [] and pages == [] and not (tmp / fd.STORE_FILE).exists()


def test_D5_the_housekeeping_beat_calls_the_digest_and_survives_its_failure(store, monkeypatch):
    calls = []
    monkeypatch.setattr(pb, "_at_boot", lambda stop=None: None)
    monkeypatch.setattr(pb, "housekeep", lambda now=None: {})
    stop = threading.Event()

    def boom():
        calls.append(1)
        if len(calls) >= 2:
            stop.set()
        raise RuntimeError("digest down")
    monkeypatch.setattr(fd, "step", boom)
    t = threading.Thread(target=pb._housekeeping, args=(0.01, stop), daemon=True)
    t.start()
    t.join(timeout=5)
    assert not t.is_alive() and len(calls) >= 2, "the beat must go on after the digest raised"


# -- the log lines (2026-12-28): the digest's breakdown, printed by the same beat -------------------------------------

WEEK = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]
SHARE_LINE = "[field-digest] 2026-12-10: 80.0% of 120 under 60 ms UNDER TARGET (alert raised)"
DAY_LINES = [
    "2026-12-10 total: 80.0% of 120 under 60 ms (24 over); target 100%: UNDER; reports 3; senders at most 3;"
    " held:no-room 6 switches (6 over); no sample: superseded 3",
    "2026-12-10 by client: desktop 92.0% of 100 (8 over) | browser 20.0% of 20 (16 over)",
    "2026-12-10 by trigger: list-key 100.0% of 90 (0 over) | click 20.0% of 20 (16 over) | typed 20.0% of 10 (8 over)",
    "2026-12-10 by tf: intraday-other 85.5% of 110 (16 over) | daily-plus 20.0% of 10 (8 over)",
    "2026-12-10 by route: now 100.0% of 90 (0 over) | deferred 20.0% of 20 (16 over) | daily-hold 20.0% of 10 (8 over)",
    "2026-12-10 by screen: unknown 80.0% of 120 (24 over)",          # the seed's pages are from before the screens
    "2026-12-10 by eth copies: unknown 80.0% of 120 (24 over)",      # ...and before the extended-hours copies' bit
    "2026-12-10 by store: on 85.5% of 110 (16 over) | off 20.0% of 10 (8 over);"
    " by session: rth 92.0% of 100 (8 over) | extended 20.0% of 20 (16 over)",
    "2026-12-10 ds states with switches over 60 ms: held:no-room 6 over of 6 | ready 2 over of 4"
    " (8 of 24 switches over 60 ms carry a ds)",
    "2026-12-10 slowest: 6x 500+ ms desktop daily-plus typed route=daily-hold store=off rth senders=1"
    " ds=held:no-room,ready hold=deep-device; 14x 100-150 ms browser intraday-other click route=deferred store=on"
    " extended senders=1",
    "2026-12-10 by waiting chart: unknown 80.0% of 120 (24 over)",   # ...and before the pages said how it had waited
]
EMPTY_DAY = ("[field-digest] 2026-12-09 total: no switches; target 100%: insufficient; reports 0; senders at most 0;"
             " held:no-room 0 switches (0 over); no sample: none")
NO_DS = ("2026-12-10 ds states with switches over 60 ms: NONE RECORDED: 0 of 24 switches over 60 ms carry a ds,"
         " so held:no-room above is not a measurement")
TODAY_LINE = ("[field-digest] today so far 2026-12-10 15:00 ET: 80.0% of 120 under 60 ms (24 over);"
              " by store: on 85.5% of 110 (16 over) | off 20.0% of 10 (8 over);"
              " by session: rth 92.0% of 100 (8 over) | extended 20.0% of 20 (16 over);"
              " by eth copies: unknown 80.0% of 120 (24 over); by screen: unknown 80.0% of 120 (24 over)")
# ...and how the charts shown had been waiting, on a line of its own (the first one is cut at MAX_LINE)
TODAY_REST = "[field-digest] today so far 2026-12-10 15:00 ET by waiting chart: unknown 80.0% of 120 (24 over)"


#: the presses by device when the store holds none
NO_PRESSES = "[field-digest] 2026-11-28 to 2026-12-11 presses by cores and memory: none recorded"
NO_PREPARED = {d: f"[field-digest] {d} prepared chart shown, per chart: none recorded" for d in WEEK}
TODAY_PREPARED = "[field-digest] today so far 2026-12-10 15:00 ET prepared chart shown, per chart: none recorded"


def _said(capsys, holding=""):
    return [s for s in capsys.readouterr().out.splitlines() if s.startswith("[field-digest]") and holding in s]


def test_D6_a_digest_as_log_lines_every_dimension_and_the_slowest(store):
    _seed()
    dg = fd.build_day("2026-12-10")
    assert fd.lines(dg) == DAY_LINES
    # a state recorded by two clients is one entry: its switches over 60 ms and all its switches, summed
    more = [{"client": "browser", "tf": "intraday-1m", "ds": "ready", "switches": 10, "over_60": 3}]
    assert fd.lines({**dg, "ds_over_60": dg["ds_over_60"] + more})[8] == (
        "2026-12-10 ds states with switches over 60 ms: held:no-room 6 over of 6 | ready 5 over of 14"
        " (11 of 24 switches over 60 ms carry a ds)")
    # no page sent a `ds` row (every member page until the beacon passes them on): the line must not read "none"
    assert fd.lines({**dg, "ds_over_60": []})[8] == NO_DS
    assert fd.lines({**dg, "ds_over_60": [], "over_60": 0})[8] == (
        "2026-12-10 ds states with switches over 60 ms: none (no switch over 60 ms)")


def test_D7_off_prints_nothing_and_a_digested_day_prints_its_share_then_its_breakdown(store, monkeypatch, capsys):
    _seed()
    fd.step(now=MON_NOON)
    assert _said(capsys) == [], "off: not one line"
    monkeypatch.setenv(fd.FLAG, "1")
    assert fd.step(now=MON_NOON) == WEEK
    said = _said(capsys)
    assert said.index(SHARE_LINE) == 3 and [s[15:25] for s in said[:5]] == WEEK, "the five share lines come first, as before"
    assert [s for s in said if s.startswith("[field-digest] 2026-12-10 ")] == [*(fd.PREFIX + s for s in DAY_LINES), NO_PREPARED["2026-12-10"]]
    assert [s for s in said if s.startswith("[field-digest] 2026-12-09 ")] == [EMPTY_DAY, NO_PREPARED["2026-12-09"]], "a day with no switch: one line"
    assert not any("said once per deploy" in s for s in said), "the days this beat digested are not said twice"
    assert said[-9:] == ["[field-digest] today so far 2026-12-14 12:00 ET: no switches; by store: none; by session: none;"
                         " by eth copies: none; by screen: none", "[field-digest] today so far 2026-12-14 12:00 ET by waiting chart: none",
                         "[field-digest] today so far 2026-12-14 12:00 ET prepared chart shown, per chart: none recorded",
                         NO_PRESSES, *NO_PREPARED.values()]
    assert len(said) == 5 + 4 + 11 + 3 + 1 + 5 and all(len(s) <= fd.MAX_LINE for s in said)


def test_D8_stored_days_are_said_once_per_deploy_by_one_process(store, monkeypatch, capsys):
    tmp = store[0]
    _seed()
    monkeypatch.setenv(fd.FLAG, "1")
    monkeypatch.setenv("RAILWAY_DEPLOYMENT_ID", "deploy-a")
    fd.step(now=MON_NOON)
    capsys.readouterr()
    # the next deploy: a new process over the same store
    monkeypatch.setattr(fd, "_claimed", set())
    monkeypatch.setenv("RAILWAY_DEPLOYMENT_ID", "deploy-b")
    assert fd.step(now=MON_NOON + 600) == []
    said = _said(capsys)
    assert said[0] == "[field-digest] stored days, said once per deploy: 2026-12-07 to 2026-12-11 (5 of 5 stored)"
    assert [s for s in said if s.startswith("[field-digest] 2026-12-10 ")] == [*(fd.PREFIX + s for s in DAY_LINES), NO_PREPARED["2026-12-10"]]
    assert len(said) == 1 + 4 + 11 + 5 and said[-5:] == [*NO_PREPARED.values()], "nothing else: the hour's line was said by the deploy before"
    # a later beat of that process, then another process of the same deploy (its own memory, the same DATA_DIR): silent
    fd.step(now=MON_NOON + 1200)
    monkeypatch.setattr(fd, "_claimed", set())
    fd.step(now=MON_NOON + 1800)
    assert _said(capsys) == []
    assert sorted(p.name for p in tmp.glob("*" + fd.MARK_SUFFIX)) == [
        "chart_field_digest.json.deploy.deploy-b.said", "chart_field_digest.json.hour.2026-12-14T12.said",
        "chart_field_digest.json.prepared-deploy.deploy-b.said", "chart_field_digest.json.prepared.2026-12-11.said",
        "chart_field_digest.json.presses.2026-12-11.said"]
    # a folder that takes no mark: each process says it once, from its own memory
    monkeypatch.setenv("DATA_DIR", str(tmp / "absent"))
    assert [fd._claim("deploy", "deploy-c"), fd._claim("deploy", "deploy-c")] == [True, False]


def test_D9_only_the_newest_stored_days_are_said_and_no_line_is_over_the_cap(store, capsys):
    _seed()
    dg = fd.build_day("2026-12-10")
    many = [{**dg["slowest"][0], "switches": 1, "lo_ms": 440 - i} for i in range(60)]     # far more than one line holds
    days = {f"2026-11-{d:02d}": {**dg, "day": f"2026-11-{d:02d}", "slowest": many} for d in range(2, 11)}
    fd._say_more(days, [], SAT)
    said = _said(capsys)
    assert said[0] == "[field-digest] stored days, said once per deploy: 2026-11-04 to 2026-11-10 (7 of 9 stored)"
    assert len(said) == 1 + fd.PRINT_DAYS * 11 and not any(" 2026-11-03 " in s for s in said)
    slow = [s for s in said if " slowest: " in s]
    assert len(slow) == 7 and all(fd.MAX_LINE - 150 < len(s) <= fd.MAX_LINE for s in slow)
    assert all(s.endswith(" more groups)") and " 1x 440+ ms " in s for s in slow), "whole groups, slowest first, and how many are left"
    assert max(len(s) for s in said) <= fd.MAX_LINE


def test_D10_today_so_far_once_per_clock_hour_while_the_session_is_open(store, monkeypatch, capsys):
    _seed()                                                       # Thursday 12-10, 15:00 ET
    monkeypatch.setenv(fd.FLAG, "1")
    fd.step(now=THU)
    assert _said(capsys, "today so far") == [TODAY_LINE, TODAY_REST, TODAY_PREPARED]
    fd.step(now=THU + 600)                                        # the same hour: this process again,
    monkeypatch.setattr(fd, "_claimed", set())
    fd.step(now=THU + 1200)                                       # and another process
    assert _said(capsys, "today so far") == []
    fd.step(now=THU + 3600)                                       # 16:00 ET, the hour after the close: the whole session
    assert _said(capsys, "today so far") == [s.replace("15:00 ET", "16:00 ET") for s in (TODAY_LINE, TODAY_REST, TODAY_PREPARED)]
    fd.step(now=THU + 2 * 3600)                                   # 17:00 ET
    fd.step(now=SAT)                                              # no session
    assert _said(capsys, "today so far") == []


def test_D11_the_hourly_window_follows_an_early_close_and_skips_a_holiday(store):
    at = lambda d, h, m: datetime(2026, 12, d, h, m, tzinfo=ET).timestamp()
    assert fd._session_hour(at(10, 9, 29)) is None and fd._session_hour(at(10, 9, 30)) == "2026-12-10T09"
    assert fd._session_hour(at(10, 16, 59)) == "2026-12-10T16" and fd._session_hour(at(10, 17, 0)) is None
    assert fd._session_hour(at(24, 13, 59)) == "2026-12-24T13" and fd._session_hour(at(24, 14, 0)) is None, "13:00 close"
    assert fd._session_hour(at(25, 11, 0)) is None and fd._session_hour(at(12, 11, 0)) is None, "a holiday, a Saturday"


def test_D12_a_failing_line_is_printed_and_costs_the_digest_nothing(store, monkeypatch, capsys):
    _seed()
    monkeypatch.setenv(fd.FLAG, "1")
    monkeypatch.setattr(fd, "lines", lambda dg: 1 / 0)
    assert fd.step(now=MON_NOON) == WEEK
    assert fd.stored()["2026-12-10"]["under_60_pct"] == 80.0 and len(cha.list_recent()) == 1
    said = _said(capsys)
    assert SHARE_LINE in said and said[-7:] == [
        "[field-digest] breakdown lines failed (non-fatal): ZeroDivisionError", NO_PRESSES, *NO_PREPARED.values()], "...nor what is said after it"


def test_D13_the_lines_hold_only_fixed_names_and_numbers(store):
    import re
    _seed()
    names = {*pb.CLIENTS, *pb.SWITCH_TF, *pb.SWITCH_TRIGGER, *pb.SWITCH_ROUTE, *pb.SWITCH_DS, *pb.SWITCH_COUNTERS,
             *pb.SWITCH_HOLD_WHY, *pb.SWITCH_SCREEN, *pb.SWITCH_REST, *pb.SWITCH_ETH, "on", "off", "rth", "extended"}
    words = set("total of under over ms target UNDER met insufficient reports senders at most switches no sample none by"
                " client trigger tf route screen waiting chart eth copies room store session ds states with slowest hold more"
                " groups today so"
                " far ET x"
                " carry a NONE RECORDED above is not measurement".split())
    text = fd.lines(fd.build_day("2026-12-10")) + [fd.today_line(fd.build_day("2026-12-10"), THU), NO_DS]
    for token in re.split(r"[\s|;,=()%+]+", " ".join(text)):
        bare = re.sub(r"^\d+x$", "x", token.rstrip(":"))
        assert not bare or bare in names or bare in words or re.fullmatch(r"[\d.:-]+", bare), f"not a fixed name: {token!r}"


def test_D14_todays_line_waits_out_the_beacon_stores_rebuild(store, monkeypatch, capsys):
    _seed()
    monkeypatch.setenv(fd.FLAG, "1")
    monkeypatch.setattr(pb, "_migrating", threading.Event())
    pb._migrating.set()                                  # the one-time rebuild after a boot has the store
    fd.step(now=THU)
    assert _said(capsys, "today so far") == [] and not list(store[0].glob("*.hour.*")), "not said, and the hour not taken"
    pb._migrating.clear()
    fd.step(now=THU + 600)                               # the next beat, the same hour
    assert _said(capsys, "today so far") == [s.replace("15:00 ET", "15:10 ET") for s in (TODAY_LINE, TODAY_REST, TODAY_PREPARED)]
