"""A TABLE CELL THAT COUNTS REGULAR HOURS ONLY KEEPS ITS LAST VALUE OUTSIDE THEM (2026-12-12, live check LC03).

"Table with VWAP, ..., relative volume against the last 20 bars" on TSLA 5-minute went out with an empty relative volume: the newest
bar was after hours, and so were the 20 before it, so the regular-hours average was 0 / 0. UCT's check saw it and the reply said only
"is blank on the newest bar". No model calls: the patch is the shape the assistant wrote.
"""
from __future__ import annotations

import copy
import datetime as dt

import pytest

from api.services import definition_conversation as dc
from api.services import door_self_verify as dsv


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def s(name):
    return {"type": "series", "name": name}


RVOL = op("/", s("volume"), {"type": "call", "name": "sum", "args": [op("?:", s("regularhours"), s("volume"), {"type": "num", "value": 0}),
                                                                    {"type": "num", "value": 20}]})
PATCH = {"contract": dc.PATCH_CONTRACT, "baseRevision": 0, "disposition": "change", "reply": "A table.", "ops": [
    {"op": "create", "name": "Stats", "placement": "price", "primary": "c", "outputs": [
        {"key": "c", "label": "Close", "hidden": True, "tree": s("close")}, {"key": "rvol", "label": "RVOL", "hidden": True, "tree": RVOL}]},
    {"op": "set_table", "position": "top_right", "cells": [
        {"row": 0, "col": 0, "text": "Close"}, {"row": 0, "col": 1, "output": "c"},
        {"row": 1, "col": 0, "text": "Rel. volume (20)"}, {"row": 1, "col": 1, "output": "rvol", "suffix": "x"}]}]}
CELLS = [{"key": "c", "label": "Close"}, {"key": "rvol", "label": "Rel. volume (20)"}]


def bars(day="2026-12-11", first=4 * 60, last=20 * 60, step=30):
    at = dt.datetime.fromisoformat(day).replace(tzinfo=dsv._ET)
    return [{"t": int((at + dt.timedelta(minutes=m)).timestamp())} for m in range(first, last, step)]


def column(rows, blank_after=False, blank_before=True):
    out = []
    for b in rows:
        m = (lambda x: x.hour * 60 + x.minute)(dt.datetime.fromtimestamp(b["t"], tz=dsv._ET))
        out.append(None if (blank_before and m < 570) or (blank_after and m >= 17 * 60) else 1.5)
    return out


def test_the_run_names_the_cell_that_goes_blank_after_the_close_whatever_the_hour():
    rows = bars()
    cols = {"c": [1.0] * len(rows), "rvol": column(rows, blank_after=True)}
    assert dsv.off_hours_cells(CELLS, cols, rows, "30") == ["rvol"]
    two = rows + bars("2026-12-14", last=12 * 60)         # checked at noon on Monday: Friday evening still shows it
    assert dsv.off_hours_cells(CELLS, {"c": [1.0] * len(two), "rvol": column(two, blank_after=True)}, two, "30") == ["rvol"]


def test_CONTROL_a_cell_not_known_yet_a_daily_chart_or_a_full_column_is_not_named():
    rows = bars()
    assert dsv.off_hours_cells(CELLS, {"c": [1.0] * len(rows), "rvol": column(rows)}, rows, "30") == []
    assert dsv.off_hours_cells(CELLS, {"c": [1.0] * len(rows), "rvol": column(rows, blank_after=True)}, rows, "D") == []
    assert dsv.off_hours_cells(None, {}, rows, "30") == []


def test_THE_CASE_the_cell_is_held_and_its_label_says_regular_hours():
    before = copy.deepcopy(PATCH)
    patch, names = dc.hold_regular_hours(PATCH, ["rvol"])
    assert names == ["Rel. volume (20)"] and PATCH == before
    out = {o["key"]: o["tree"] for o in patch["ops"][0]["outputs"]}
    assert out["rvol"] == {"type": "call", "name": "valuewhen", "args": [s("regularhours"), RVOL, {"type": "num", "value": dc.OFF_HOURS_HOLD_BARS}]}
    assert out["c"] == s("close")
    assert [c.get("text") for c in patch["ops"][1]["cells"]][::2] == ["Close", "Rel. volume (20) (reg. hours)"]


@pytest.mark.parametrize("change", ["drawn", "no regular hours", "not named"])
def test_CONTROL_a_drawn_line_or_a_value_of_all_hours_is_left_alone(change):
    patch = copy.deepcopy(PATCH)
    if change == "drawn":
        patch["ops"][0]["outputs"][1]["hidden"] = False
    if change == "no regular hours":
        patch["ops"][0]["outputs"][1]["tree"] = s("volume")
    assert dc.hold_regular_hours(patch, [] if change == "not named" else ["rvol"]) is None


def verdict(off, findings=()):
    return dsv.Verdict(ran=True, findings=list(findings), facts={"bars": 100, "sym": "TSLA", "tf": "5", "cells": 2, "blank": ["Rel. volume (20)"] if off else []},
                       off_hours=off)


def test_the_held_patch_ships_only_when_its_own_run_is_as_clean(monkeypatch):
    monkeypatch.setattr(dsv, "verify_formula", lambda *a, **k: verdict([]))
    patch, run = dc.with_regular_hours_held(PATCH, verdict(["rvol"]), "a table", {"sym": "TSLA", "tf": "5"}, None)
    assert run.off_hours == [] and patch["reply"].endswith("Outside regular hours `Rel. volume (20)` in the table keeps the last regular session's value.")
    monkeypatch.setattr(dsv, "verify_formula", lambda *a, **k: verdict(["rvol"]))
    old = verdict(["rvol"])
    assert dc.with_regular_hours_held(PATCH, old, "a table", {"sym": "TSLA", "tf": "5"}, None) == (PATCH, old)


def test_a_cell_that_could_not_be_held_says_why_it_is_empty():
    facts = {"bars": 100, "sym": "TSLA", "tf": "5", "cells": 2, "blank": ["RVOL"], "blank_why": ["RVOL"]}
    assert "outside regular hours" in dsv.verified_line(facts) and "outside regular hours" not in dsv.verified_line({**facts, "blank_why": []})
