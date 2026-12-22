"""⭐⭐ (2026-11-30) ANOTHER SYMBOL'S EARNINGS, READ BY A FORMULA, AT THE SERVER'S DOORS: `sym('EV-FRA-D0@NVDA', close)`.

The browser places the read (`app/src/components/chart/engine/otherSymbolEarnings.test.js`: identical point-in-time
placement from NVDA's own entry of the financial door). Here, the server's half:

  * the vocabulary (`formula_data_symbol.DataReads`) answers the spelling for exactly the reads the generated vocabulary
    marks `otherSymbol` (derived from the catalog), said of that symbol, and lists nothing new when enumerated;
  * the chart door admits it in a patch (schema, scopes, placement), counts NVDA as a symbol the change reads (so the
    member must have named it), and refuses BY NAME a read not served for another symbol (`envelope:data-read-symbol`);
  * the server's own lanes (alerts, scans, backtests) refuse it by name, never answering the chart symbol's figures.

No paid calls: every model call is the scripted stub of ``test_p2_truth_server``.
"""
from __future__ import annotations

import json
import re

import pytest

from api.services import ast_data_supply, ast_interpret
from api.services import definition_conversation as dconv
from api.services import formula_data_symbol as fds
from api.services import pine_data_catalog as cat
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    conv, emits, empty_view, env, model,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "AAPL", "tf": "D"}
SYM = lambda t: {"type": "sym", "value": t, "args": [{"type": "series", "name": "close"}]}  # noqa: E731
SURPRISE = {"type": "op", "name": "-", "args": [SYM("EV-FRA-D0@NVDA"), SYM("EV-FRS-D0@NVDA")]}


def _create(tree):
    return {"op": "create", "name": "NVDA surprise", "placement": "pane", "outputs": [{"key": "s", "tree": tree}]}


# ── the vocabulary ──────────────────────────────────────────────────────────────

def test_the_spelling_reads_the_base_entry_for_that_symbol_and_enumerating_lists_nothing_new():
    data = dconv.formula_data_reads()
    got = data["EV-FRA-D0@NVDA"]
    assert got["ticker"] == "EV-FRA-D0@NVDA" and got["symbol"] == "NVDA" and got["field"] == "UCT_EARNINGS_EPS_ACTUAL"
    assert got["words"] == "NVDA's " + data["EV-FRA-D0"]["words"]
    assert "EV-FRA-D0@NVDA" in data and data.get("EV-FRA-DB3@BRK.B")["symbol"] == "BRK.B"
    assert not any("@" in t for t in data) and not any("@" in t for t in sorted(data))
    for t in ("EV-FRG-D0@NVDA", "EV-FNE-D0@NVDA", "EV-FED-Q0@NVDA", "EV-FRA-D0@nvda", "EV-FRA-D0@TOOLONG", "EV-FRA-D0@"):
        assert t not in data and data.get(t) is None, t
        with pytest.raises(KeyError):
            data[t]  # noqa: B018
    # the server's evaluator reads the same vocabulary the same way
    assert ast_interpret._formula_data_reads()["EV-FRS-D0@NVDA"]["symbol"] == "NVDA"


def test_which_reads_are_served_for_another_symbol_is_derived_from_the_catalog():
    """The generated `otherSymbol` (`pineFinancial.js::financialOtherSymbolServed`): a field read one earnings report at a
    time, not derived on the chart's own bars (the gap), not a current level. Read here from the catalog, independently."""
    fields = cat.families()["financial"]["fields"]
    served = {s["code"] for k, s in fields.items() if not k.startswith("_") and isinstance(s, dict)
              and isinstance(s.get("reportLag"), int) and s.get("derive") != "gap" and not s.get("current")}
    assert served == {"RA", "RS", "RD"}
    data = dconv.formula_data_reads()
    marked = {t for t, r in dict.items(data) if r.get("otherSymbol") is True}
    assert marked == {t for t, r in dict.items(data) if r.get("family") == "financial" and t[4:6] in served}
    assert len(marked) == 24
    pattern = re.compile(dconv.other_symbol_reads_pattern())
    assert all(pattern.match(f"{t}@NVDA") for t in marked)
    assert not pattern.match("EV-FRG-D0@NVDA") and not pattern.match("EV-FRA-D0") and not pattern.match("NVDA")


# ── the chart door ─────────────────────────────────────────────────────────────

def test_the_door_admits_it_and_counts_the_symbol_it_reads():
    dconv._check_scopes("s", SURPRISE)                        # no refusal
    dconv.check_data_reads({"ops": [_create(SURPRISE)]}, CHART)
    assert dconv.scope_tickers([("s", SURPRISE)]) == ["NVDA"]
    assert dconv.scope_tickers([("s", SYM("EV-FRA-D0"))]) == []          # the chart's own read is no symbol
    assert dconv.house_term_tickers([]) == []


def test_a_read_not_served_for_another_symbol_is_refused_by_name_with_why():
    for ticker, why in (("EV-FRG-D0@NVDA", "daily bars of the symbol it is about"),
                        ("EV-FNE-D0@NVDA", "current level"),
                        ("EV-FED-Q0@NVDA", "earnings reports")):
        with pytest.raises(dconv._Refused) as e:
            dconv._check_scopes("s", SYM(ticker))
        assert e.value.gate == "envelope:data-read-symbol" and why in e.value.reason and "NVDA" in e.value.reason, ticker
    assert dconv.other_symbol_read_refusal("EV-FRA-D0@NVDA") is None
    assert dconv.other_symbol_read_refusal("NVDA") is None and dconv.other_symbol_read_refusal("EV-FRA-D0") is None


def test_its_placement_is_the_base_reads():
    """(2026-12-22) The days since a report are served on a weekly chart now, so the read for another symbol is too;
    on a chart of two weeks neither is."""
    for read in ("EV-FRD-D0", "EV-FRD-D0@NVDA"):
        dconv.check_data_reads({"ops": [_create(SYM(read))]}, {"sym": "AAPL", "tf": "W"})       # served: no refusal
        with pytest.raises(dconv._Refused) as e:
            dconv.check_data_reads({"ops": [_create(SYM(read))]}, {"sym": "AAPL", "tf": "2W"})
        assert e.value.gate == "envelope:data-read-placement", read


def test_the_member_who_named_nvda_gets_it_and_one_who_did_not_does_not(conv, clean_env, model):
    client = model([emits(env(0, [_create(SURPRISE)], reply="Built NVDA's surprise."))])
    r = conv.converse("Plot NVDA's last reported EPS minus its estimate", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and r.get("disposition") == "change" and len(client.calls) == 1, r
    assert r["envelope"]["ops"][0]["outputs"][0]["tree"] == SURPRISE
    # CONTROL: the same change for a member who never named NVDA is the substitution the backstop refuses
    model([emits(env(0, [_create(SURPRISE)], reply="Built."))] * 3)
    r = conv.converse("Plot the last reported EPS minus its estimate", user_id="u2", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and r["gate"] == "unsupported:symbol-unasked", r


# ── the server's own lanes ─────────────────────────────────────────────────────

def test_the_servers_lanes_refuse_it_by_name_and_never_read_the_chart_symbols_figures():
    assert ast_data_supply.read_of("EV-FRA-D0@NVDA")["symbol"] == "NVDA"
    assert ast_data_supply.financial_read_of("EV-FRA-D0@NVDA") is None
    code, said = ast_data_supply.lane_refusal("EV-FRA-D0@NVDA")
    assert code == ast_data_supply.NOT_ON_SERVER and "NVDA's reported earnings per share" in said
    bars = [{"t": f"2026-01-{d:02d}", "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1.0} for d in (5, 6, 7)]
    with pytest.raises(ast_interpret.TableRefusal) as e:
        ast_interpret.interpret(SYM("EV-FRA-D0@NVDA"), bars, {})
    assert "NVDA's" in str(e.value)


def test_the_spelling_helpers():
    assert fds.split("EV-FRA-D0@NVDA") == ("EV-FRA-D0", "NVDA")
    assert fds.split("EV-FRA-D0@BRK.B") == ("EV-FRA-D0", "BRK.B")
    assert fds.split("EV-FRA-D0") is None and fds.split("EV-FRA-D0@nvda1") is None
    data = dconv.formula_data_reads()
    assert fds.other_symbol_of("EV-FRA-D0@NVDA", data) == "NVDA"
    assert fds.other_symbol_of("EV-FRG-D0@NVDA", data) is None
    assert json.loads(json.dumps(data["EV-FRA-D0@NVDA"]))["symbol"] == "NVDA"
