"""⭐⭐ E106 (2026-11-28) -- THE DOOR AND THE FORMULA DATA VOCABULARY.

A formula may read UCT data (financials, earnings, dividends, splits, breadth) as ``sym(<ticker>, close)`` of the
formula data vocabulary (``app/src/components/chart/engine/ast/formulaDataReads.json``, generated from the engine's
served lists). The door holds the browser gate's rules (``applyPatch.js``): a read is admitted as its value, on a chart
timeframe it is served on, is no other symbol (never counted, never an unasked ticker), and the turn is told which reads
this chart can use. These rails drive the real turn with a scripted model."""
from __future__ import annotations

import json

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    conv, emits, empty_view, env, model,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
FIFTEEN = {"sym": "AAPL", "tf": "15"}
CLOSE = {"type": "series", "name": "close"}
WORDS = "Plot the stock's P/E: its price over its trailing twelve month diluted EPS"


def data(ticker, child=CLOSE):
    return {"type": "sym", "value": ticker, "args": [child]}


def created(*trees):
    return env(0, [{"op": "create", "name": "x", "placement": "pane",
                    "outputs": [{"key": f"o{k}", "tree": t} for k, t in enumerate(trees)]}])


PE = {"type": "op", "name": "/", "args": [CLOSE, data("EV-FED-T0")]}


def test_the_vocabulary_is_the_engines_generated_file():
    reads = dc.formula_data_reads()
    assert {"EV-FED-T0", "EV-FRV-Q0", "EV-EA-00", "EV-DG-00", "ADVN.NY"} <= set(reads)
    assert reads["ADVN.NY"]["charts"] == ["D"] and reads["EV-FED-T0"]["charts"] == ["D", "W", "M"]


def test_a_pe_line_on_a_daily_chart_builds_in_one_call(conv, clean_env, model):
    client = model([emits(created(PE))])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), chart=DAILY)
    assert len(client.calls) == 1 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    told = json.dumps(client.calls[0]["messages"])
    assert "data_reads_inside" in told and "EV-FED-T0" in told          # the turn was told what this chart reads


def test_on_a_chart_below_a_day_the_door_places_it_in_the_last_finished_day(conv, clean_env, model):
    """Below a day a daily-served read is told where it is served, and a bare read is placed inside the last finished
    day (`tf(<read>, 'D')`) by the door, with no repair call. Until b795919c8e (2026-12-08 maint1, 3) the bare read was
    sent back for the model to place, and it placed it the same way again."""
    client = model([emits(created(PE))])
    r = conv.converse(WORDS, user_id="u1", view=empty_view(0), chart=FIFTEEN)
    assert len(client.calls) == 1 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "data_reads_where" in json.dumps(client.calls[0]["messages"])
    built = json.dumps(r)
    assert '"type": "tf", "value": "D", "args": [{"type": "sym", "value": "EV-FED-T0"' in built, built[:2000]


def test_a_data_read_is_no_other_symbol(conv, clean_env, model):
    """Two data reads and two real symbols: the bound counts the symbols only, and no data read is an unasked ticker."""
    trees = [PE, data("ADVN.NY"), data("EV-FRV-Q0")]
    assert dc.scope_tickers([("a", t) for t in trees]) == []
    client = model([emits(created(*trees))])
    r = conv.converse("Plot the P/E, NYSE advancing issues and the latest quarterly revenue", user_id="u1",
                      view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))


def test_a_data_read_of_anything_but_its_value_is_refused_by_name():
    bad = env(1, [{"op": "set_output_tree", "output": "value", "tree": data("EV-FRV-Q0", {"type": "series", "name": "high"})}])
    try:
        dc.check_envelope(bad, 1)
    except dc._Refused as exc:
        assert exc.gate == "envelope:data-field"
    else:
        raise AssertionError("a data read of `high` was admitted")


def test_CONTROL_an_internal_spelling_outside_the_vocabulary_is_a_schema_fault():
    bad = env(1, [{"op": "set_output_tree", "output": "value", "tree": data("EV-FZZ-Q0")}])
    try:
        dc.check_envelope(bad, 1)
    except dc._Refused as exc:
        assert exc.gate == "envelope:schema"
    else:
        raise AssertionError("an internal spelling outside the vocabulary was admitted")
