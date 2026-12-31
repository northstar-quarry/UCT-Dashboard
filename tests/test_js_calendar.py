"""(2026-12-30) `bar.calendar(kind)` reads the days the market waits for from one file, `jsLane/marketDays.json`
(`jsLaneCalendar.test.js` holds the sandbox to it day for day). This holds that file to the server's own lists, so a member's
indicator and UCT's calendar never name two different days, and holds the writer to being told of it."""
import datetime as dt
import json
from pathlib import Path

import pytest

from api.services import econ_release_schedule as ers
from api.services import script_js_conversation as js

ROOT = Path(__file__).resolve().parents[1]
DAYS = json.loads((ROOT / "app/src/components/chart/engine/jsLane/marketDays.json").read_text(encoding="utf-8"))
ECON = ROOT / "api/services/econ/calendars"
FAMILY = {"cpi": "bls:cpi", "jobs": "bls:empsit", "ppi": "bls:ppi"}


def test_mk1_the_fed_days_are_the_servers_own():
    """The reminder too: the day somebody gives the server its next year of meetings, this turns red until the program's list
    has it (the file says how)."""
    ours = sorted(str(d)[:10] for d in ers.FOMC_DECISION_DATES)
    assert len(ours) >= 15
    assert [d for d in DAYS["fed"] if d >= ours[0]] == ours


@pytest.mark.parametrize("kind", sorted(FAMILY))
def test_mk2_a_reports_past_days_are_the_ones_it_came_out_on(kind):
    rows = json.loads((ECON / "release_history.json").read_text(encoding="utf-8"))["families"][FAMILY[kind]]
    released = {row[0] for row in rows.values() if row[0] and row[0] >= DAYS["from"]}
    assert len(released) > 150
    last = max(released)
    assert {d for d in DAYS[kind] if d <= last} == released


@pytest.mark.parametrize("kind", sorted(FAMILY))
def test_mk3_the_days_to_come_are_the_bureaus_schedule(kind):
    calendars = json.loads((ECON / "bls_2026.json").read_text(encoding="utf-8"))["calendars"]
    planned = [day for day, _month in calendars[FAMILY[kind]]["events"]]
    assert len(planned) >= 5
    assert [d for d in DAYS[kind] if planned[0] <= d <= planned[-1]] == planned


def test_mk4_every_list_is_in_order_on_weekdays_and_reaches_the_year_it_says():
    for kind in ("fed", "cpi", "jobs", "ppi"):
        days = DAYS[kind]
        assert days == sorted(set(days)), kind
        assert all(dt.date.fromisoformat(d).weekday() < 5 for d in days), kind
        assert days[0][:4] == DAYS["from"][:4] and days[-1][:4] == DAYS["through"][:4], kind


def test_mk5_the_writer_is_told_of_it_once_and_told_not_to_remember_days():
    text = js.contract()
    assert text.count("bar.calendar(kind)") == 1
    row = next(line for line in text.splitlines() if "bar.calendar(kind)" in line)
    assert "'fed'" in row and "never type such dates" in row
