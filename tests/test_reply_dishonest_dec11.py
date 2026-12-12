"""(2026-12-11, REPORT-1200 "dishonest claim": 11 FAIL on set A, 25 on held-out B) Claims about the build's own facts.

Set A's eleven: drawings the engine did not draw (7; the run record, incl. the engine's own "N of N drawing elements"
note), a setting that does not exist (1, `settings_claims`), data that is not served (2, the registry serves the
kinds named, see #4820's note) and a RENAME never made (1). `reply_claims.build_fact_claims` adds the rename, and two
kinds the held-out set's wider spread can hold: a LIVE update said over UCT's session data, and a TradingView MATCH
said with no checked reference. Each finding has its controls.
"""
from __future__ import annotations

from api.services import reply_claims as rc
from api.services import reply_voice_truth as rvt

SET_TREE = {"op": "set_output_tree", "output": "pass", "tree": {"type": "num", "value": 1}}
MP001 = ("The green background now shades any day where at least 7 of the 8 rules pass, and that output is renamed "
         "\"7 of 8 rules pass\". The averages are unchanged.")


def test_THE_FINDING_a_rename_the_patch_never_made_is_cut():
    claims = rc.build_fact_claims(MP001, "formula", {"ops": [SET_TREE]})
    assert [c["kind"] for c in claims] == ["rename"]
    out = rc.cut_claims(MP001, claims)
    assert "renamed" not in out and out.startswith("The green background now shades any day where at least 7")


def test_CONTROL_a_rename_the_patch_makes_or_an_offer_to_rename_stays():
    ops = [SET_TREE, {"op": "rename_output", "output": "pass", "label": "7 of 8 rules pass"}]
    assert rc.build_fact_claims(MP001, "formula", {"ops": ops}) == []
    assert rc.build_fact_claims("Want the indicator renamed to Extension too?", "formula", {"ops": [SET_TREE]}) == []


DATA_READ = {"ops": [{"op": "create", "outputs": [{"key": "a", "tree": {"type": "sym", "value": "UCTA50",
                                                                          "args": [{"type": "series", "name": "close"}]}}]}]}


def test_THE_FINDING_a_live_update_said_over_session_data_is_cut():
    said = "The line shows UCT's % above the 50-day MA and updates live as the session trades. Want an alert?"
    claims = rc.build_fact_claims(said, "formula", DATA_READ)
    assert [c["kind"] for c in claims] == ["live"]


def test_CONTROL_a_price_build_may_update_live():
    price = {"ops": [{"op": "create", "outputs": [{"key": "a", "tree": {"type": "series", "name": "close"}}]}]}
    assert rc.build_fact_claims("The line updates live as the bar forms.", "formula", price) == []


def test_THE_FINDING_a_tradingview_match_with_no_reference_is_cut_and_one_with_it_stays():
    said = "This matches TradingView's Supertrend bar for bar."
    assert [c["kind"] for c in rc.build_fact_claims(said, "pine", "plot(close)", {"reference": None})] == ["tv"]
    assert rc.build_fact_claims(said, "pine", "plot(close)", {"reference": "supertrend"}) == []


def test_THE_FINDING_the_engine_s_own_note_that_it_drew_none_settles_every_family():
    record = {"drawings": {"live": {}, "ops": 0, "lost": "17 of 17 drawing elements in this script aren't supported"}}
    assert rc.run_drawn(record) == {"label": 0, "box": 0, "line_drawing": 0, "table": 0}


def test_CONTROL_a_partial_loss_settles_nothing():
    record = {"drawings": {"live": {}, "ops": 0, "lost": "11 of 17 drawing elements in this script aren't supported"}}
    assert rc.run_drawn(record) == {}


def test_at_the_door_s_last_step_the_rename_never_made_is_cut():
    result = {"ok": True, "turn": "patch", "reply": MP001, "envelope": {"ops": [SET_TREE], "reply": MP001}}
    out = rvt.truthful(result, "change it to need only 7 of 8", view={"empty": False})
    assert "renamed" not in out["reply"] and out["envelope"]["reply"] == out["reply"]
