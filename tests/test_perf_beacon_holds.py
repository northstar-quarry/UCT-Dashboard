"""(2026-12-09) The daily hold's REASON in the members' switch report (`switches.holds`, optional).

Members' field data said only `daily-hold`, 2 of 24 within 60 ms. The page now counts each held switch under the rule
that held it (app/src/hooks/useSymbolHandoff.js dailyHoldWhy; lib/switchSpeed.js SWITCH_HOLD_WHY), one pair
[switches, under 60 ms] per (trigger, rule). The server stores them as day counters and reads them back by day.
  H1 a report with `holds` is stored as `hold:<trigger>:<rule>:all|under60` and read back in `holds_by_day`
  H2 a report from before (no `holds`) is valid as ever, and stores no hold counter
  H3 a `holds` of the wrong length, a pair whose under60 exceeds its all, or more holds than the report's daily-hold
     cells hold: the report is refused whole
  H4 a rig's holds go under the rig prefix only, never into the members' read
  H5 the page's list is the server's (counted by INDEX)
"""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import pytest

from api.services import perf_beacon as pb

_T = datetime(2026, 11, 19, 3, 30, tzinfo=timezone.utc).timestamp()   # 22:30 ET on the 18th
_N_HOLDS = len(pb.SWITCH_TRIGGER) * len(pb.SWITCH_HOLD_WHY) * 2


@pytest.fixture
def store(tmp_path, monkeypatch):
    path = tmp_path / "perf.db"
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(path))
    monkeypatch.delenv(pb.KILL_SWITCH, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    return path


def _counters(path):
    if not path.exists():
        return {}
    conn = sqlite3.connect(path)
    try:
        return {name: n for name, n in conn.execute("SELECT name, SUM(n) FROM perf_switch_counters GROUP BY name")}
    finally:
        conn.close()


def _hold_cell(trig=2, counts=None):
    # tf daily-plus, store on, the trigger, route daily-hold, in session: 4 switches, one under 60 ms (bucket 0)
    return [2, 1, trig, pb.SWITCH_ROUTE.index("daily-hold"), 1, *(counts or [1, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0])]


def _holds(pairs):
    """{(trigger, rule): (all, under60)} as the page's flat list."""
    out = [0] * _N_HOLDS
    for (trig, why), (n_all, n_under) in pairs.items():
        i = (pb.SWITCH_TRIGGER.index(trig) * len(pb.SWITCH_HOLD_WHY) + pb.SWITCH_HOLD_WHY.index(why)) * 2
        out[i], out[i + 1] = n_all, n_under
    return out


def _report(cells, holds=None, **sw_over):
    sw = {"v": 1, "cells": cells, "counters": [0] * len(pb.SWITCH_COUNTERS), **sw_over}
    if holds is not None:
        sw["holds"] = holds
    return {"page": "/charts", "client": "browser", "kind": "switches", "switches": sw}


def test_h1_holds_are_stored_by_trigger_and_rule_and_read_back_by_day(store):
    holds = _holds({("typed", "deep-device"): (3, 1), ("typed", "promote"): (1, 0)})
    assert pb.record(_report([_hold_cell()], holds), ip="203.0.113.9", country_header="US", now=_T)["stored"] == 1
    c = _counters(store)
    assert c["hold:typed:deep-device:all"] == 3 and c["hold:typed:deep-device:under60"] == 1
    assert c["hold:typed:promote:all"] == 1 and "hold:typed:promote:under60" not in c
    s = pb.switch_summary(1, now=_T)
    assert s["holds_by_day"] == {"2026-11-18": {"typed:promote": {"all": 1, "under60": 0},
                                                "typed:deep-device": {"all": 3, "under60": 1}}}
    assert "deep-device" in s["legend"]["holds_by_day"]


def test_h2_a_report_from_before_has_no_holds_and_is_valid(store):
    assert pb.record(_report([_hold_cell()]), ip="203.0.113.9", country_header="US", now=_T)["stored"] == 1
    assert not any(k.startswith("hold:") for k in _counters(store))
    assert pb.switch_summary(1, now=_T)["holds_by_day"] == {}


@pytest.mark.parametrize("holds", [
    [0] * (_N_HOLDS - 1),                                   # the wrong length
    _holds({("typed", "deep-short"): (1, 2)}),              # under60 over its all
    _holds({("typed", "deep-short"): (5, 0)}),              # more holds than the typed daily-hold cell's 4 switches
    _holds({("click", "promote"): (1, 0)}),                 # holds for a trigger with no daily-hold cell
    "x",
])
def test_h3_a_malformed_holds_refuses_the_report_whole(store, holds):
    assert pb.record(_report([_hold_cell()], holds), ip="203.0.113.9", country_header="US", now=_T) == {
        "stored": 0, "dropped": 0, "invalid": 1}
    assert _counters(store) == {}


def test_h4_a_rigs_holds_stay_apart(store):
    holds = _holds({("typed", "deep-short"): (2, 0)})
    assert pb.record(_report([_hold_cell()], holds, rig=1), ip="203.0.113.9", country_header="US", now=_T)["stored"] == 1
    c = _counters(store)
    assert c[f"{pb.SWITCH_RIG_PREFIX}hold:typed:deep-short:all"] == 2
    assert not any(k.startswith("hold:") for k in c)
    assert pb.switch_summary(1, now=_T)["holds_by_day"] == {}


def test_h5_the_pages_hold_list_is_the_servers():
    src = (Path(__file__).resolve().parents[1] / "app" / "src" / "lib" / "switchSpeed.js").read_text(encoding="utf-8")
    m = re.search(r"^export const SWITCH_HOLD_WHY = (.+?)\s*$", src, re.M)
    assert m, "SWITCH_HOLD_WHY is not declared on one line in switchSpeed.js"
    assert tuple(json.loads(m.group(1).replace("'", '"'))) == pb.SWITCH_HOLD_WHY
    g = re.search(r"^export const SWITCH_GOAL_MS = (\d+)\s*$", src, re.M)
    assert g and int(g.group(1)) == pb.GOAL_MS
