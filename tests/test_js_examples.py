"""⭐⭐ (2026-12-12, change B / J2) the bank of proven JavaScript programs and how the script lane picks from it
(`api/services/js_examples.py`, `api/data/js_example_bank.json`, built by `tools/js_example_bank.py`)."""
from __future__ import annotations

import json
import re

import pytest

from api.services import js_examples as je
from api.services import script_js_conversation as sjc

BANK = json.loads(je.PATH.read_text(encoding="utf-8"))["programs"]
CHART = {"sym": "AAPL", "tf": "D"}


def test_the_bank_is_dev_set_a_passes_only():
    assert len(BANK) >= 100
    for p in BANK:
        assert re.fullmatch(r"[a-z_]+-\d{3}", p["id"]), p["id"]                 # set A's ids; no sealed naming
        assert not re.search(r"600b|next|N100|HOLDOUT", p["id"], re.I)
        assert p["grade"] == "PASS" and p["asks"] and "indicator({" in p["source"]
        assert p["category"] != "picture"                                       # a picture ask's words need the picture
        assert "MY:" not in p["source"]                                         # no member data reads
        assert not re.search(r"https?://|@\w+\.\w", p["source"] + " ".join(p["asks"]))


def test_every_bank_program_runs_on_todays_prelude():
    from api.services import script_server_lane as ssl
    from tools.js_example_bank import _bars
    bars = _bars()
    for p in BANK:
        ssl.run(p["source"], bars)          # raises ScriptRefused by name if the runtime no longer runs it


def test_a_named_ask_gets_its_closest_programs_best_first():
    got = je.programs_for("anchored VWAP from the last earnings report")
    assert got and got[0]["id"] == "house_gallery-007"
    assert 1 <= len(je.programs_for("Supertrend with buy and sell arrows")) <= je.MAX_PROGRAMS


@pytest.mark.parametrize("ask", ["make the line red", "hello", "RSI 14", "Plot the 20 day EMA"])
def test_an_ask_the_bank_does_not_know_gets_none(ask):
    assert je.programs_for(ask) == [] and je.facts(ask) == ""


def test_the_programs_stay_under_the_caps():
    for p in BANK:
        found = je.programs_for(" ".join(p["asks"]))
        assert len(found) <= je.MAX_PROGRAMS and sum(len(x["source"]) for x in found) <= je.MAX_CHARS


def test_a_new_build_is_handed_them_an_edit_and_the_off_switch_are_not(monkeypatch):
    ask = "anchored VWAP from the last earnings report"
    new = sjc._messages(ask, CHART, None)[0]["content"]
    assert "PROVEN PROGRAMS" in new and "<proven_program asks=" in new and "```javascript" in new
    edit = sjc._messages(ask, CHART, None, prior={"source": "indicator({})", "name": "x"})[0]["content"]
    assert "PROVEN PROGRAMS" not in edit
    monkeypatch.setenv("DOOR_JS_EXAMPLES", "0")
    assert "PROVEN PROGRAMS" not in sjc._messages(ask, CHART, None)[0]["content"]


def test_the_contamination_check_finds_a_copied_ask(tmp_path):
    from tools import js_example_bank as tool
    sealed = tmp_path / "sealed.json"
    sealed.write_text(json.dumps({"items": [{"id": "zz-001", "ask": BANK[0]["asks"][0]},
                                            {"id": "zz-002", "ask": "nothing like any program in the bank at all"}]}))
    assert tool.main(["check", "--bank", str(je.PATH), str(sealed)]) == 1
    sealed.write_text(json.dumps({"items": [{"id": "zz-002", "ask": "nothing like any program in the bank at all"}]}))
    assert tool.main(["check", "--bank", str(je.PATH), str(sealed)]) == 0


# ⭐⭐ (2026-12-15) AUTHORED capability exemplars: kept apart from the bank, held to their own rails
EXEMPLARS = json.loads(je.EXEMPLARS.read_text(encoding="utf-8"))["programs"]
SEALED = ("ideas600b.json", "ideas-next-dev.json", "ideas-next-sealed.json")


def test_the_exemplars_are_authored_named_and_clean():
    assert len(EXEMPLARS) >= 7
    assert not any('bar.gradient' in p['source'] or 'bar.alpha' in p['source'] for p in EXEMPLARS)   # (2026-12-15) not offered
    for p in EXEMPLARS:
        assert re.fullmatch(r"capability-[a-z]+", p["id"]) and p["grade"] == "AUTHORED", p["id"]
        assert p["asks"] and "indicator({" in p["source"] and "MY:" not in p["source"]
    tools = " ".join(p["source"] for p in EXEMPLARS)
    for tool in ("bar.trade.enter", "bar.linefill", "bar.polyline", "bar.ta.sar", "barColor: true", "bar.ta.ichimoku",
                 "bar.ta.structure", "bar.ta.fvg", "bar.ta.orderBlocks", "bar.ta.volumeProfile", "bar.ta.seasonality"):
        assert tool in tools, tool                                              # each capability has its exemplar


def test_every_exemplar_runs_on_todays_prelude():
    from api.services import script_server_lane as ssl
    from tools.js_example_bank import _bars
    bars = _bars()
    for p in EXEMPLARS:
        ssl.run(p["source"], bars)


def test_every_exemplar_declares_an_output_the_chart_can_add():
    """(2026-12-16) The volume profile and seasonality exemplars declared `outputs: {}`: the server lane runs that, and
    the member's chart refuses it (`door_self_verify.NO_OUTPUT_GUARD`), so each build copied from them needed a repair
    round. Read off the run's own meta, and off the banked programs too."""
    from api.services import script_server_lane as ssl
    from tools.js_example_bank import _bars
    bars = _bars()
    for p in list(EXEMPLARS) + list(je.bank()["programs"] if hasattr(je, "bank") else []):
        meta = ssl.run(p["source"], bars).get("meta") or {}
        assert meta.get("outputs"), p.get("id")


def test_an_exemplar_is_never_retrieved_by_likeness():
    """(2026-12-16) likeness retrieval of the exemplars lowered quality (diag X): they ride only with their gated tool."""
    je._index.cache_clear()
    ids = {p["id"] for p in EXEMPLARS}
    for ask in ("backtest buying the dip with a stop and target and show the win rate",
                "mark breaks of structure and fair value gaps"):
        assert not ids & {p["id"] for p in je.programs_for(ask)}
