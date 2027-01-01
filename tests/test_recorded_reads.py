"""`recorded_reads`: a reply about data UCT began recording lately says from when."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import definition_conversation as conv
from api.services import recorded_reads as rr
from api.services import screener_series as ss
from api.services import universe_pit as up


@pytest.fixture(autouse=True)
def records(monkeypatch):
    monkeypatch.setattr(up, "record_begins", lambda record, conn=None: {"groups": "2026-12-01", "volume": "2026-12-02"}[record])
    monkeypatch.setattr(ss, "manifest", lambda: {"begins": {"insider_buys_30d": 20261204, "rs_rating": 20200106}})
    monkeypatch.setattr(ss, "next_session", lambda s: {20261204: "2026-12-07", 20200106: "2020-01-07"}[s])
    monkeypatch.setattr(rr, "_today", lambda: date(2027, 1, 1))


def js(source, reply="Built."):
    return {"ok": True, "turn": "js", "reply": reply, "script": {"source": source}}


def said(source, reply="Built."):
    return conv.with_read_caveats_said(js(source, reply))["reply"]


def test_a_script_that_reads_the_screeners_history_says_from_when():
    assert said("indicator({ data: ['SCR:INSIDER_BUYS_30D'] })") == (
        "Built. UCT's own history of insider buys (30 days) begins 2026-12-07, so the part that reads it is empty on earlier bars.")


def test_reads_of_one_record_are_one_sentence():
    got = said("data: ['SECTOR:RANK', 'SECTOR:A50', 'THEME:A50', 'VOL:TRIN']")
    assert "UCT began recording sectors and themes on 2026-12-01, so the part that reads it is empty on earlier bars." in got
    assert "UCT began recording up and down volume on 2026-12-02" in got
    assert got.count("2026-12-01") == 1


def test_the_fund_read_says_what_its_earlier_bars_assume():
    got = said("data: ['SECTOR:FUND']")
    assert got.endswith("assumed to have been in the sector it was in then.") and "empty" not in got
    assert said("data: ['SECTOR:FUND']", "Before December it assumes the same sector.") == "Before December it assumes the same sector."


@pytest.mark.parametrize("reply", ["Its record starts 2026-12-01.", "Nothing is drawn before December 1.", "It starts on 1 Dec 2026."])
def test_a_reply_that_names_the_day_is_untouched(reply):
    assert said("data: ['SECTOR:RANK']", reply) == reply


def test_CONTROL_another_day_is_not_that_day():
    assert said("data: ['SECTOR:RANK']", "Nothing is drawn before December 15.") != "Nothing is drawn before December 15."


def test_a_long_record_and_no_read_say_nothing(monkeypatch):
    assert said("data: ['SCR:RS_RATING']") == "Built."
    assert said("const s = 'sector: etf'") == "Built."
    monkeypatch.setattr(rr, "_today", lambda: date(2028, 6, 1))
    assert said("data: ['SECTOR:RANK']") == "Built."


def test_a_record_that_cannot_be_read_says_nothing(monkeypatch):
    def broken(*a, **k):
        raise RuntimeError("no store")
    monkeypatch.setattr(up, "record_begins", broken)
    assert said("data: ['SECTOR:RANK']") == "Built."


def test_a_formula_is_read_too():
    tree = {"type": "sym", "value": "SECTOR:RANK", "args": [{"type": "series", "name": "close"}]}
    out = conv.with_read_caveats_said({"ok": True, "turn": "patch", "reply": "Done.",
                                       "envelope": {"reply": "Done.", "ops": [{"op": "add_output", "key": "x", "tree": tree}]}})
    assert "2026-12-01" in out["reply"] and out["envelope"]["reply"] == out["reply"]
