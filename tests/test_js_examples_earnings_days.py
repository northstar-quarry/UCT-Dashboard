"""(2026-12-30) THE EXAMPLES THE SCRIPT WRITER IS HANDED PUT EACH EARNINGS REPORT ON THE RIGHT DAY. `EV-FRD-D0` falls on the session a
report is first traded on: its own day for one made before the open, the next session for one made after the close
(`pine_financial_uct.report_points`). The gap tracker moved every after-the-close report back a day and gave the day BEFORE the
reaction, the lines example read the latest report only, and the dots example missed a report whose EPS equalled the one before."""
from __future__ import annotations

import json

from api.services import js_examples as je
from api.services import script_server_lane as ssl

BANK = {p["id"]: p["source"] for p in json.loads(je.PATH.read_text(encoding="utf-8"))["programs"]}
DAY = 86400
N, PRE, POST = 90, 40, 70                    # bar 40: a report before that open; bar 70: one after bar 69's close


def _bars():
    out = [{"o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0, "v": 1000.0, "t": 1_760_000_000 + k * DAY} for k in range(N)]
    out[PRE] = {**out[PRE], "o": 110.0, "h": 125.0, "l": 109.0, "c": 121.0, "v": 5000.0}
    out[POST] = {**out[POST], "o": 90.0, "h": 91.0, "l": 80.0, "c": 81.0, "v": 3000.0}
    return out


def _run(pid):
    since = [None if k < PRE else k - PRE if k < POST else k - (POST - 1) for k in range(N)]
    data = {"EV-FRD-D0": since, "EV-FRA-D0": [None if k <= PRE else 1.0 for k in range(N)],   # the same EPS both times
            "EV-FRL-D0": [None if k < POST else k - (POST - 1) for k in range(N)], "EV-FRG-D0": [None] * N, "EV-FLS-D0": [2.0] * N}
    return ssl.run(BANK[pid], _bars(), data_columns=data, raw_drawings=True)


def _drawn(got, kind):
    return [d["props"] for d in got["drawings_raw"] if d["kind"] == kind]


def test_the_gap_tracker_measures_the_reaction_day_of_both_kinds_of_report():
    cols = _run("multi_part-027")["columns"]
    assert [k for k, v in enumerate(cols["gap"]) if v is not None] == [PRE, POST]
    assert [round(cols["gap"][k], 6) for k in (PRE, POST)] == [10.0, -10.0]
    assert [round(cols["cc"][k], 6) for k in (PRE, POST)] == [10.0, -10.0]
    assert [round(cols["rvol"][k], 2) for k in (PRE, POST)] == [5.0, 3.0]


def test_the_lines_example_marks_every_report_on_its_own_date():
    got = _run("drawing_set-023")
    assert [d["x1"] for d in _drawn(got, "line")] == [PRE, POST - 1]           # the day of the report itself
    assert [d["text"] for d in _drawn(got, "label")] == ["+10.0%", "-10.0%"]
    assert [d["left"] for d in _drawn(got, "box")] == [PRE, POST]              # the days it is traded on


def test_the_dots_example_marks_a_report_whose_eps_repeats():
    assert [d["x"] for d in _drawn(_run("style_heavy-027"), "label")] == [PRE, POST]


def test_no_example_moves_a_report_by_its_session_code():
    for pid, source in BANK.items():
        assert "EV-FLS-D0" not in source, pid


def test_the_contract_says_the_helper_is_already_on_the_reaction_day():
    from api.services import script_js_conversation as sjc
    assert "`bar.earnings().reported` is already on the reaction day" in sjc.contract()
