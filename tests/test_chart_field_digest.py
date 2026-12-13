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
