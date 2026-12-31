"""D1 (plan-beat-deepvue 2026-12-12) -- the data registry: every read right or refused by name, the same in every lane.

* every refusal, by its code and its sentence (``api/services/data_registry.py``);
* the shared parity fixture (``tests/fixtures/data_registry_cases.json``), which ``dataRegistry.test.js`` holds the chart to;
* coverage: every ``bar.data`` id of the vocabulary is owned by exactly one registry source; the index rows are a subset of
  ``crossContext.ambiguousBare`` and name served data reads; the intraday history ceilings are ``bars_fetch``'s own;
* the readers ask it: the alert / scan guard (``cross_symbol_refusal``), the server script lane (``read_refusal``), the door
  (``reads_problem``) and the reply (``script_reply.behaviour_notes``).

Regenerate the fixture (read every changed expectation first): ``python -m tests.test_data_registry --write``.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pytest

from api.services import data_registry as dr

ROOT = Path(__file__).resolve().parents[1]
CASES_PATH = ROOT / "tests" / "fixtures" / "data_registry_cases.json"
SECTORS = ["QQQ", "IWM", "DIA", "XLK", "XLF", "XLE", "XLV", "XLY", "XLP", "XLU", "XLB"]


def run_case(c: dict) -> dict:
    k = c["kind"]
    if k == "symbol":
        return dr.check_symbol(c["read"], c.get("chartTf"), c.get("noIntraday")).as_dict()
    if k == "timeframe":
        return dr.check_timeframe(c["read"], c.get("chartTf")).as_dict()
    if k == "data":
        return dr.check_data(c["read"], c.get("chartTf")).as_dict()
    vs = dr.check_declaration(c["symbols"], c["timeframes"], c["data"], c.get("chartTf"), c.get("noIntraday"))
    r = dr.refusal(vs)
    return {"refusal": r.as_dict() if r else None, "caveats": dr.caveats(vs), "sources": [v.source for v in vs]}


# -- each refusal by name ----------------------------------------------------------------------------------------------
@pytest.mark.parametrize("ticker,data_read,stand_in", [
    ("SPX", "INDEX:SPX", "SPY"), ("NDX", "INDEX:NDX", "QQQ"), ("RUT", "INDEX:RUT", "IWM"), ("DJI", "INDEX:DJX", "DIA"),
    ("VIX", "CBOE:VIX", None)])
def test_an_index_is_refused_naming_its_data_read_and_its_stand_in(ticker, data_read, stand_in):
    v = dr.check_symbol(ticker, "D")
    assert not v.served and v.code == dr.AMBIGUOUS and v.source == "index"
    assert ticker in v.sentence and f"bar.data('{data_read}')" in v.sentence
    assert (f"{stand_in} stands in" in v.sentence) if stand_in else ("stands in" not in v.sentence)


def test_a_commodity_or_breadth_letter_is_refused_without_a_stand_in():
    for t in ("GOLD", "ADVN", "DXY"):
        v = dr.check_symbol(t, "D")
        assert v.code == dr.AMBIGUOUS and v.source == "bars.other_symbol" and "cannot be settled" in v.sentence


def test_an_unservable_spelling_is_refused_and_case_is_never_forgiven():
    for t in ("BRK/B", "SPY;DROP", "spy", " SPY", "TOOLONG"):
        assert dr.check_symbol(t).code == dr.UNSERVABLE, t
    assert dr.check_symbol("BRK.B").served


def test_no_intraday_refuses_only_on_an_intraday_chart_and_only_when_proven():
    assert dr.check_symbol("ZZZQ", "15", ["ZZZQ"]).code == dr.NO_INTRADAY
    assert "15-minute" in dr.check_symbol("ZZZQ", "15", ["ZZZQ"]).sentence
    assert dr.check_symbol("ZZZQ", "D", ["ZZZQ"]).served           # daily bars are another source
    assert dr.check_symbol("ZZZQ", "15", None).served              # unknown is never claimed as absent
    assert dr.check_symbol("ZZZQ", "15", []).served


def test_fan_out_is_the_budget_of_distinct_store_tickers():
    full = SECTORS + ["SPY"] + [f"AA{a}{b}" for a in "AB" for b in "ABCDEFGHIJKLMN"]                    # 40 since 2026-12-30
    assert len(full) == 40
    assert dr.symbols_refusal_code(full) is None
    assert dr.symbols_refusal_code(full + ["ZZZZ"]) == dr.FAN_OUT
    assert dr.symbols_refusal_code(["SPY;X"] + full + ["ZZZZ"]) == dr.UNSERVABLE   # the old order holds
    assert dr.symbols_refusal_code(["VIX"] + full + ["ZZZZ"]) == dr.AMBIGUOUS


def test_a_timeframe_outside_the_script_timeframes_is_refused():
    for c in ("45", "2", "Q", "3"):          # (2026-12-13) 5, 10 and 15 are read now
        v = dr.check_timeframe(c)
        assert v.code == dr.TIMEFRAME and c in v.sentence
    assert dr.check_timeframe("D", "5").source == "bars.daily_on_intraday"
    assert dr.check_timeframe("W").served and dr.check_timeframe("60").caveats      # intraday carries its caveat


def test_an_unknown_data_id_is_refused_by_name():
    for rid in ("FOO:BAR", "USI:TICK", "EV-NOPE-D0", ""):
        v = dr.check_data(rid, "D")
        assert v.code == dr.UNKNOWN_READ and v.source is None and "data registry" in v.sentence


@pytest.mark.parametrize("rid,tf", [("UCTA50", "15"), ("EV-FRV-Q0", "60"), ("INDEX:SPX", "W"), ("SCR:BETA", "W")])
def test_a_data_id_on_a_chart_its_vocabulary_row_does_not_serve_is_refused(rid, tf):
    v = dr.check_data(rid, tf)
    assert v.code == dr.DATA_TIMEFRAME and rid in v.sentence and dr.tf_words(tf) in v.sentence


def test_served_reads_carry_their_caveats():
    assert any("forecasts" in c for c in dr.check_data("EV-FEN-D0", "D").caveats)
    assert any("own counts" in c for c in dr.check_data("UCTA50", "D").caveats)
    assert any("divided by 100" in c for c in dr.check_data("INDEX:DJX", "D").caveats)
    assert any("not been checked" in c for c in dr.check_data("EV-FOC-D0", "D").caveats)
    assert any("88.5%" in c for c in dr.check_symbol("SPY", "15").caveats)
    assert dr.check_symbol("SPY", "D").caveats == []                  # daily bars met their bar
    assert dr.check_data("EV-FRA-D0@NVDA", "D").source == "earnings_financials"


def test_a_source_below_its_bar_says_approximate_and_one_at_its_bar_does_not():
    src = {"label": "test bars", "verification": {"agreement": 90.0, "bar": 99.0, "against": "X", "date": "2026-12-12"}}
    assert "approximate" in dr.approximate_sentence(src) and "90.0%" in dr.approximate_sentence(src)
    assert dr.approximate_sentence({**src, "verification": {**src["verification"], "agreement": 99.0}}) == ""
    assert dr.approximate_sentence({**src, "verification": {"agreement": None, "bar": 99.0}}) == ""
    assert dr.source_caveats({**src, "caveat": ""}) == [dr.approximate_sentence(src)]


# -- the parity fixture (the chart answers the same: dataRegistry.test.js) --------------------------------------------
def test_every_parity_case_answers_as_recorded():
    doc = json.loads(CASES_PATH.read_text(encoding="utf-8"))
    assert len(doc["cases"]) >= 40
    for c in doc["cases"]:
        assert run_case(c) == c["expect"], c


# -- coverage rails -----------------------------------------------------------------------------------------------------
def test_every_vocabulary_id_is_owned_by_exactly_one_source():
    cov = dr.coverage()
    assert cov["unowned"] == []
    assert sum(cov["owned"].values()) == len(dr.vocabulary())
    fams = {r["family"] for r in dr.vocabulary().values()}
    owners: dict = {}
    for s in dr.sources():
        for f in s.get("families") or []:
            owners.setdefault(f, []).append(s["id"])
    assert fams <= set(owners), fams - set(owners)
    assert all(len(v) == 1 for v in owners.values()), owners


def test_the_index_rows_are_ambiguous_letters_and_name_served_reads():
    rows = dr.source("index")["indexes"]
    assert set(rows) <= set(dr.cross_context()["ambiguousBare"])
    for t, row in rows.items():
        if row["dataRead"]:
            assert row["dataRead"] in dr.vocabulary(), t
        if row["standIn"]:
            assert dr.check_symbol(row["standIn"]).served, t


def test_the_intraday_history_ceilings_are_bars_fetchs_own():
    src = (ROOT / "api" / "services" / "bars_fetch.py").read_text(encoding="utf-8")
    m = re.search(r"max_lookback = \{([^}]*)\}", src)
    measured = {k.strip(): int(v) for k, v in (p.split(":") for p in m.group(1).split(","))}
    assert dr.source("bars.intraday")["historyCeilingDays"] == measured


def test_every_source_is_complete_and_every_script_timeframe_is_a_registry_timeframe():
    need = {"id", "label", "reads", "extendedHours", "history", "gaps", "verification", "caveat"}
    ids = [s["id"] for s in dr.sources()]
    assert len(ids) == len(set(ids))
    for s in dr.sources():
        assert need <= set(s), (s["id"], need - set(s))
        assert {"date", "against", "agreement", "bar"} <= set(s["verification"]), s["id"]
    for c in dr.cross_context()["scriptTimeframes"]:
        assert dr.norm_tf(c) is not None, c


def test_every_new_code_is_registered_for_the_support_loop():
    codes = json.loads((ROOT / "app/src/components/chart/supportLoop/refusalCodes.json").read_text("utf-8"))["codes"]
    for c in (dr.UNKNOWN_READ, dr.DATA_TIMEFRAME, dr.NO_INTRADAY):
        assert c in codes, c


# -- the readers ask it -------------------------------------------------------------------------------------------------
def test_the_alert_and_scan_guard_is_the_registrys(monkeypatch):
    from api.services import alert_user_series as aus
    assert aus.cross_symbol_refusal(["VIX"]) == aus.OTHER_SYMBOL_AMBIGUOUS
    calls = []
    monkeypatch.setattr(dr, "symbols_refusal_code", lambda t: calls.append(list(t)) or "probe")
    assert aus.cross_symbol_refusal(["SPY"]) == "probe" and calls == [["SPY"]]


def test_the_server_script_lane_refuses_by_the_registrys_name():
    from api.services import script_server_lane as ssl
    doc = lambda **c: {"compute": {"kind": "script", "symbols": [], "timeframes": [], **c}}   # noqa: E731
    why = ssl.read_refusal(doc(symbols=["SPX"]))
    assert why.guard == dr.AMBIGUOUS and "INDEX:SPX" in why.sentence and "SPY stands in" in why.sentence
    why = ssl.read_refusal(doc(data=["FOO:BAR"]))
    assert why.guard == dr.UNKNOWN_READ and "FOO:BAR" in why.sentence
    assert ssl.read_refusal(doc(symbols=["SPY"], timeframes=["W"], data=["UCTA50", "MY:OWN_ENTRIES"])) is None


def test_the_door_names_the_index_data_read():
    from api.services import script_js_conversation as sjs
    assert "bar.data('INDEX:NDX')" in sjs.reads_problem("indicator({ symbols: ['NDX'] })")
    assert sjs.reads_problem("indicator({ symbols: ['SPY'] })") is None


def test_every_data_id_the_door_accepts_the_registry_serves():
    """The door's own unknown-data check (``definition_conversation.script_data_read_known``, run before
    ``reads_problem``) and the registry never disagree: an id the door lets through is owned by a registry source."""
    from api.services import definition_conversation as dconv
    ids = list(dr.vocabulary()) + ["MY:OWN_ENTRIES", "FOO:BAR", "USI:TICK", "EV-NOPE-D0"]
    for rid in ids:
        if dconv.script_data_read_known(rid):
            assert dr.check_data(rid).served, rid
    assert not dconv.script_data_read_known("FOO:BAR") and not dr.check_data("FOO:BAR").served


def test_the_reply_carries_the_caveats_of_what_the_program_reads():
    from api.services import script_reply
    notes = script_reply.behaviour_notes("indicator({ timeframes: ['60'], data: ['UCTA50', 'EV-FEN-D0'] })")
    assert any("88.5%" in n for n in notes) and any("own counts" in n for n in notes)
    assert any("forecasts" in n for n in notes)
    assert script_reply.behaviour_notes("indicator({ timeframes: ['W'] })") == []
    said = script_reply.with_notes("Here it is.", "indicator({ data: ['UCTA50'] })")
    assert said.startswith("Here it is.") and "own counts" in said


if __name__ == "__main__" and "--write" in sys.argv:
    doc = json.loads(CASES_PATH.read_text(encoding="utf-8"))
    for case in doc["cases"]:
        case["expect"] = run_case(case)
    tmp = CASES_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    tmp.replace(CASES_PATH)
    print("wrote", len(doc["cases"]), "cases")
