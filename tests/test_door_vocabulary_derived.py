"""THE CREATE INDICATOR DOOR KNOWS THE MEMBER'S OWN JOURNAL SERIES AND THE MACRO SERIES, DERIVED (2026-11-30).

The door's prompt never listed ``MY:OWN_*`` (G14) nor Part I2's economic series, and its "data UCT has no formula read
for" table still called CPI, yields, the fed funds rate, unemployment and jobless claims missing after I2 served them
(``tests/test_ask_for_missing_data.py`` was red on master for it). Held here:

  * both lists reach every turn's ``uct_language_notes`` (and the script lanes' requests) DERIVED from their single
    source: the own-data catalogue (``member_own_data.CATALOG``) and the data catalogue (``pineDataCatalog.json``'s
    financial fields stored in ``pine_financial_econ.ECON_STORES``, spelled as the formula vocabulary spells them);
  * a NEW entry in either source reaches the prompt with no edit to the prompt (the rails below add one);
  * their limits are said: own data daily only, private, never shared; macro point in time from its release;
  * the model may write an own-data read (the schema), the server holds it to ``close`` on a daily chart, and the
    browser gate's shape is the server's (``engine/ast/parse.js::OWN_DATA_READ_TICKER``).
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from api.services import definition_conversation as dc
from api.services import member_own_data as own
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ROOT = Path(__file__).resolve().parents[1]
I2 = {"UCT_US10Y_YIELD", "UCT_US2Y_YIELD", "UCT_US10Y2Y_SPREAD", "UCT_FED_FUNDS_RATE", "UCT_CPI_YOY",
      "UCT_UNEMPLOYMENT_RATE", "UCT_INITIAL_CLAIMS"}
OWN = {"MY:OWN_ENTRIES", "MY:OWN_EXITS", "MY:OWN_SHARES", "MY:OWN_ALERTS", "MY:OWN_AVG_R", "MY:OWN_AVG_R_<SETUP>", "MY:OWN_PNL", "MY:OWN_CUM_PNL", "MY:OWN_WINRATE",
       # ⭐ (2026-11-30, gap #8) the member's own watchlist breadth
       "MY:OWN_WL_A20", "MY:OWN_WL_A50", "MY:OWN_WL_A200", "MY:OWN_WL_A50_<LIST>"}
DAILY = {"sym": "AAPL", "tf": "D"}


def test_the_macro_series_are_the_catalogs_economic_fields_and_every_one_reaches_a_daily_turn():
    got = dc.macro_data_reads()
    assert {r["field"] for r in got} == I2
    notes = dc.data_turn_notes(DAILY, "an RSI of 14")                     # words that name none of them
    assert {r["ticker"] for r in notes["data_reads_macro"]} == {r["ticker"] for r in got}
    for r in notes["data_reads_macro"]:
        assert r["ticker"] in dc.formula_data_reads()                      # a ticker the schema lets the model write
        # its point-in-time rule rides with it (the catalogue's own words): placed from its release, never earlier
        assert re.search(r"on the session its|known from the session after", r["means"]), r


def test_the_members_own_series_and_their_limits_reach_every_turn():
    notes = dc.own_data_turn_notes()
    assert {r["ticker"] for r in notes["own_data_reads"]} == OWN
    limits = notes["own_data_limits"]
    assert "daily charts only" in limits and "private" in limits and "never shared" in limits
    rule = dc.system_prompt()
    for key in ("own_data_reads", "own_data_limits", "data_reads_macro"):
        assert f"uct_language_notes.{key}" in rule
    assert "MY:OWN_ENTRIES" not in rule and "UCT_US10Y_YIELD" not in rule   # never a hand-written second list


def test_a_new_own_series_reaches_the_prompt_and_the_schema_with_no_edit_to_either(monkeypatch):
    monkeypatch.setitem(own.CATALOG, "OWN_FEES", "the fees you paid in the chart's symbol that session")
    notes = dc.own_data_turn_notes()
    assert {"ticker": "MY:OWN_FEES", "means": "the fees you paid in the chart's symbol that session"} \
        in notes["own_data_reads"]
    enums = [a.get("enum") or [] for a in dc._scope_defs()["sym"]["properties"]["value"]["anyOf"]]
    assert any("MY:OWN_FEES" in e for e in enums)
    from api.services import script_conversation
    assert "MY:OWN_FEES" in script_conversation.formula_only_data_line()
    assert "MY:OWN_FEES" in script_conversation._request_text("plot my fees", DAILY)    # the Pine lane is told


def test_a_new_economic_field_reaches_the_prompt_with_no_edit_to_it(monkeypatch):
    from api.services import pine_data_catalog as cat
    fams = cat.families()
    fields = dict(fams["financial"]["fields"])
    fields["UCT_PPI_YOY"] = {"code": "PY", "unit": "percent", "periods": {"D": "ppi_yoy"}, "store": "econ_release",
                             "formulaOnly": True}
    monkeypatch.setattr(cat, "families", lambda catalog=None: {**fams, "financial": {**fams["financial"],
                                                                                      "fields": fields}})
    reads = dict(dc.formula_data_reads())
    reads["EV-FPY-D0"] = {"ticker": "EV-FPY-D0", "family": "financial", "field": "UCT_PPI_YOY", "period": "D",
                          "words": "the latest daily PPI year over year (each month's on the session its release "
                                   "came out, never the month it describes)", "charts": ["D", "W", "M"]}
    monkeypatch.setattr(dc, "formula_data_reads", lambda: reads)
    assert "UCT_PPI_YOY" in {r["field"] for r in dc.macro_data_reads()}
    assert "EV-FPY-D0" in {r["ticker"] for r in dc.data_turn_notes(DAILY, "anything")["data_reads_macro"]}
    from api.services import script_conversation
    assert "UCT_PPI_YOY" in script_conversation.formula_only_data_line()


def test_the_js_lane_is_handed_the_macro_series_and_the_own_data_with_its_limits():
    # (2026-12-01) the member's own series are read with bar.data on their own chart, under the catalog's limits
    from api.services import script_js_conversation as js
    text = js._request_text("plot something", DAILY)
    for r in dc.macro_data_reads():
        assert r["ticker"] in text
    assert "MY:OWN_ENTRIES" in text and dc.own_data_turn_notes()["own_data_limits"] in text


def test_a_real_turn_hands_the_assistant_both_lists(conv, clean_env, model):
    import json
    from tests.test_p2_truth_server import call, CLOSE, num, emits, env, empty_view
    client = model([emits(env(0, [{"op": "create", "name": "x", "outputs": [{"tree": call("sma", CLOSE, num(10))}]}],
                              reply="Built it."))])
    r = conv.converse("a 10 day average", user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 1
    text = client.calls[0]["messages"][0]["content"]
    notes = json.loads(text[text.index("<uct_language_notes>") + 20:text.index("</uct_language_notes>")])
    assert {x["ticker"] for x in notes["own_data_reads"]} == OWN and notes["own_data_limits"] == own.LIMITS
    assert {x["ticker"] for x in notes["data_reads_macro"]} == {x["ticker"] for x in dc.macro_data_reads()}


# ── the model may write it, and it is held to its rule ───────────────────────────────────────────────────────────

def _sym(value, field="close"):
    return {"type": "sym", "value": value, "args": [{"type": "series", "name": field}]}


def _envelope(tree):
    return {"disposition": "change", "ops": [{"op": "create", "name": "x", "placement": "pane",
                                              "outputs": [{"key": "a", "tree": tree}]}]}


@pytest.mark.parametrize("ticker", ["MY:OWN_ENTRIES", "MY:OWN_AVG_R", "MY:OWN_AVG_R_VCP", "MY:OWN_AVG_R_EP_GAP"])
def test_an_own_read_passes_on_a_daily_chart_and_is_refused_by_name_below_it(ticker):
    assert own.is_door_ticker(ticker)
    dc._check_scopes("a", _sym(ticker))
    dc.check_data_reads(_envelope(_sym(ticker)), DAILY)
    with pytest.raises(dc._Refused) as e:
        dc.check_data_reads(_envelope(_sym(ticker)), {"sym": "AAPL", "tf": "5"})
    assert e.value.gate == "envelope:data-read-placement"
    with pytest.raises(dc._Refused) as e:
        dc._check_scopes("a", _sym(ticker, "high"))
    assert e.value.gate == "envelope:data-field"


def test_a_name_outside_the_catalogue_is_still_no_ticker():
    for bad in ("MY:OWN_FOO", "MY:OWN_AVG_R_", "MY:OWN_AVG_R_vcp", "MY:VIX_TERM"):
        assert not own.is_door_ticker(bad)
        with pytest.raises(dc._Refused):
            dc._check_scopes("a", _sym(bad))


def test_the_browser_gates_shape_is_the_servers():
    js = (ROOT / "app/src/components/chart/engine/ast/parse.js").read_text(encoding="utf-8")
    pattern = re.search(r"export const OWN_DATA_READ_TICKER = /(.+)/\n", js).group(1)
    rx = re.compile(pattern)
    for t in own.door_tickers() + ["MY:OWN_AVG_R_VCP", "MY:OWN_AVG_R_EP_GAP"]:
        assert rx.match(t), t
    for bad in ("MY:OWN_FOO", "MY:OWN_AVG_R_vcp", "MY:VIX_TERM"):
        assert not rx.match(bad) and not own.is_door_ticker(bad)
