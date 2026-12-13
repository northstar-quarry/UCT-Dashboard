"""Plan item 4: a member's indicator as a scan condition and a screener column (`indicator_scan`, its nightly store,
its on-demand job, the condition columns), each claim on a hand-built fixture with a known answer (real store, real
server lane). The chart-vs-scan parity, per kind and per bar, is `tests/test_scan_chart_parity.py`.

CLAIMED:
  * a level rule answers on the newest CLOSED bar (never the forming one), with the value it read;
  * a crossing is judged against the bar before, as an alert is;
  * the member's settings reach the scan (a moved setting moves the answer);
  * the coverage closes, and a symbol the budget did not reach is named ``not-reached``, never a "no";
  * the per-symbol cache serves a second ask of the same bars without a second computation, and a revised bar is a
    new computation;
  * a condition column's cell IS the scan's answer; a value column is computed at the member's settings;
  * a saved scan is run nightly over the universe and its list names its hits and refusals; deleted with the member;
  * the on-demand job answers off the request path; the HTTP doors refuse by name.
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.services import indicator_columns as ic
from api.services import indicator_scan as isc
from api.services import indicator_scan_run as runner
from api.services import indicator_scan_store as store_mod
from api.services import user_definitions as svc
from tests.test_indicator_columns import CLOSE, DAYS, NIGHT, Store, _at, _bars, _doc, _sma

USER = "u-isc"
OFF = {"type": "series", "name": "off"}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    monkeypatch.setenv(ic.FLAG, "1")
    monkeypatch.setenv(isc.FLAG, "1")
    isc.cache_clear()
    yield
    isc.cache_clear()


def _save(doc) -> dict:
    row = svc.save(USER, svc.new_def_id(), doc)
    return svc.get(USER, row["def_id"])


def _sma_len_doc() -> dict:
    """SMA(close, 3) + off with an `off` setting (default 0), and a yes/no `up`: close above that line."""
    sma = {"type": "op", "name": "+", "args": [_sma(3), OFF]}
    up = {"type": "op", "name": ">", "args": [CLOSE, sma]}
    trees = {"value": sma, "up": up}
    return {"schemaVersion": 1, "version": 1, "meta": {"name": "Len me"},
            "compute": {"kind": "ast", "ast": sma, "trees": trees, "scanPlot": "value",
                        "source": "sma(close, 3) + off", "sources": {"value": "sma(close, 3) + off", "up": "close > sma + off"},
                        "treesHash": svc.trees_hash(trees)},
            "placement": {"target": "overlay"},
            "plots": [{"key": "value", "style": "line", "role": "primary"},
                      {"key": "up", "style": "markers", "marker": {"shape": "circle", "position": "belowBar"}}],
            "inputs": [{"key": "off", "label": "Offset", "type": "float", "default": 0}]}


def _no_pause(_s):
    return None


def test_a_level_answers_on_the_newest_closed_bar_with_the_value_it_read(store):
    row = _save(_doc(_sma(3)))
    reader = Store({"AAPL": _bars(DAYS[:100]), "MSFT": _bars(DAYS[:100], [300.0 - i for i in range(100)])})
    out = isc.run(row, "value", {"kind": "level", "condition": "above", "threshold": 150}, ["aapl", "MSFT"],
                  now=NIGHT, reader=reader, pause=_no_pause)
    # AAPL closes 100 + i: the last three closed are 197..199 -> 198; MSFT 300 - i -> 202
    assert out["results"]["AAPL"] == {"state": isc.HIT, "value": pytest.approx(198.0), "t": DAYS[99].isoformat()}
    assert out["results"]["MSFT"]["state"] == isc.HIT and out["results"]["MSFT"]["value"] == pytest.approx(202.0)
    out = isc.run(row, "value", {"kind": "level", "condition": "below", "threshold": 200}, ["AAPL", "MSFT"],
                  now=NIGHT, reader=reader, pause=_no_pause)
    assert out["hits"] == ["AAPL"]
    assert out["coverage"] == {**out["coverage"], "universe": 2, "answered": 2, "hits": 1, "refused": 0,
                               "not_reached": 0}


def test_a_forming_bar_is_never_judged(store):
    row = _save(_doc(_sma(3)))
    noon = _at(DAYS[100], 12)                      # DAYS[100] is forming
    bars = _bars(DAYS[:100]) + [{"t": int(DAYS[100].strftime("%Y%m%d")), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]
    got = isc.run(row, "value", {"kind": "level", "condition": "above", "threshold": 150}, ["AAPL"], now=noon,
                  reader=Store({"AAPL": bars}), pause=_no_pause)["results"]["AAPL"]
    assert got["state"] == isc.HIT and got["t"] == DAYS[99].isoformat() and got["value"] == pytest.approx(198.0)


def test_a_cross_is_judged_against_the_bar_before(store):
    row = _save(_doc(_sma(1)))                      # the close itself
    closes = [100.0] * 98 + [99.0, 101.0]           # crosses 100 on the newest bar
    reader = Store({"X": _bars(DAYS[:100], closes)})
    run = lambda c, thr: isc.run(row, "value", {"kind": "level", "condition": c, "threshold": thr}, ["X"],  # noqa
                                 now=NIGHT, reader=reader, pause=_no_pause)["results"]["X"]["state"]
    assert run("cross_above", 100) == isc.HIT
    assert run("cross_above", 98) == isc.MISS       # already above on the bar before
    assert run("cross_below", 100) == isc.MISS


def test_the_members_settings_reach_the_scan(store):
    row = _save(_sma_len_doc())
    reader = Store({"AAPL": _bars(DAYS[:100])})
    rule = {"kind": "level", "condition": "above", "threshold": 197.5}
    at_default = isc.run(row, "value", rule, ["AAPL"], now=NIGHT, reader=reader, pause=_no_pause)
    at_ten = isc.run(row, "value", rule, ["AAPL"], now=NIGHT, reader=reader, params={"off": -3.5}, pause=_no_pause)
    assert at_default["results"]["AAPL"]["value"] == pytest.approx(198.0)      # 197..199
    assert at_ten["results"]["AAPL"]["value"] == pytest.approx(194.5)          # 198 - 3.5
    assert at_default["hits"] == ["AAPL"] and at_ten["hits"] == []


def test_a_signal_rule_reads_a_yes_no_and_refuses_a_number(store):
    row = _save(_sma_len_doc())
    reader = Store({"AAPL": _bars(DAYS[:100])})
    got = isc.run(row, "up", {"kind": "signal", "policy": "is_true"}, ["AAPL"], now=NIGHT, reader=reader,
                  pause=_no_pause)
    assert got["hits"] == ["AAPL"]
    got = isc.run(row, "up", {"kind": "signal", "policy": "becomes_true"}, ["AAPL"], now=NIGHT, reader=reader,
                  pause=_no_pause)
    assert got["hits"] == []                         # true on the bar before too
    with pytest.raises(isc.ScanConditionRefused) as exc:
        isc.admit(row, "value", {"kind": "signal", "policy": "is_true"})
    assert exc.value.gate == isc.G_CONDITION


def test_a_budget_names_what_it_did_not_reach(store):
    row = _save(_doc(_sma(3)))
    syms = [f"S{i}" for i in range(5)]
    reader = Store({s: _bars(DAYS[:100]) for s in syms})
    ticks = iter([0.0, 0.0, 0.0, 99.0, 99.0, 99.0, 99.0, 99.0, 99.0, 99.0])
    out = isc.run(row, "value", {"kind": "level", "condition": "above", "threshold": 1}, syms, now=NIGHT,
                  reader=reader, budget_s=10, clock=lambda: next(ticks), pause=_no_pause)
    assert out["coverage"]["not_reached"] == 3 and out["coverage"]["answered"] == 2
    assert out["results"]["S4"]["reason"] == isc.R_NOT_REACHED


def test_refusals_are_named_per_symbol(store):
    row = _save(_doc(_sma(3)))
    out = isc.run(row, "value", {"kind": "level", "condition": "above", "threshold": 1}, ["NONE", "WARM"],
                  now=NIGHT, reader=Store({"WARM": _bars(DAYS[98:100])}), pause=_no_pause)
    assert out["results"]["NONE"]["reason"] == isc.R_NO_BARS
    assert out["results"]["WARM"]["reason"] == isc.R_NO_VALUE        # two bars: SMA(3) has no value yet
    assert out["coverage"]["refused"] == 2 and out["coverage"]["answered"] == 0


def test_the_cache_serves_the_same_bars_once_and_recomputes_a_revised_bar(store, monkeypatch):
    from api.services import definition_recheck as dr
    calls = []
    real = dr.compute_columns
    monkeypatch.setattr(dr, "compute_columns", lambda *a, **k: calls.append(1) or real(*a, **k))
    row = _save(_doc(_sma(3)))
    bars = _bars(DAYS[:100])
    rule = {"kind": "level", "condition": "above", "threshold": 1}
    isc.run(row, "value", rule, ["AAPL"], now=NIGHT, reader=Store({"AAPL": bars}), pause=_no_pause)
    isc.run(row, "value", {**rule, "threshold": 2}, ["AAPL"], now=NIGHT, reader=Store({"AAPL": bars}),
            pause=_no_pause)
    assert len(calls) == 1
    revised = bars[:-1] + [dict(bars[-1], c=bars[-1]["c"] + 1)]
    got = isc.run(row, "value", rule, ["AAPL"], now=NIGHT, reader=Store({"AAPL": revised}), pause=_no_pause)
    assert len(calls) == 2 and got["results"]["AAPL"]["value"] == pytest.approx(198.0 + 1 / 3)
    older = [dict(bars[0], c=1.0)] + bars[1:]          # a revised OLDER bar, the newest unchanged: a new key
    isc.run(row, "value", rule, ["AAPL"], now=NIGHT, reader=Store({"AAPL": older}), pause=_no_pause)
    assert len(calls) == 3


def test_a_state_rule_reads_whole_number_states_and_refuses_a_price(store):
    sign = {"type": "op", "name": "-", "args": [
        {"type": "op", "name": ">", "args": [CLOSE, _sma(3)]}, {"type": "op", "name": "<", "args": [CLOSE, _sma(3)]}]}
    row = _save(_doc(sign))
    reader = Store({"UP": _bars(DAYS[:100])})
    got = isc.run(row, "value", {"kind": "state", "equals": 1, "mode": "is"}, ["UP"], now=NIGHT, reader=reader,
                  pause=_no_pause)
    assert got["hits"] == ["UP"]
    price = _save(_doc(_sma(3)))
    got = isc.run(price, "value", {"kind": "state", "equals": 198, "mode": "is"}, ["UP"], now=NIGHT, reader=reader,
                  pause=_no_pause)
    assert got["results"]["UP"]["reason"] == isc.R_NOT_DISCRETE


def test_a_condition_column_is_the_scans_answer_and_a_value_column_takes_the_settings(store):
    row = _save(_sma_len_doc())
    reader = Store({"AAPL": _bars(DAYS[:100]), "MSFT": _bars(DAYS[:100], [300.0 - i for i in range(100)])})
    rule = {"kind": "level", "condition": "above", "threshold": 197.5}
    key = f"ind:{row['def_id']}.value"
    out = ic.columns_for(USER, [key], ["AAPL", "MSFT"], now=NIGHT, reader=reader, settings={key: {"off": -3.5}},
                         conditions=[{"key": "cond:a", "def_id": row["def_id"], "output": "value", "test": rule,
                                      "params": {"off": -3.5}}])
    assert out[key]["cells"]["AAPL"]["value"] == pytest.approx(194.5)
    scan = isc.run(row, "value", rule, ["AAPL", "MSFT"], now=NIGHT, reader=reader, params={"off": -3.5},
                   pause=_no_pause)
    for sym in ("AAPL", "MSFT"):
        assert out["cond:a"]["cells"][sym]["fired"] == (scan["results"][sym]["state"] == isc.HIT)
    assert "above 197.5" in out["cond:a"]["label"]
    bad = ic.columns_for(USER, [], ["AAPL"], now=NIGHT, reader=reader,
                         conditions=[{"key": "cond:b", "def_id": row["def_id"], "output": "value",
                                      "test": {"kind": "signal", "policy": "is_true"}}])
    assert bad["cond:b"]["refused"]["reason"] == ic.R_NOT_COMPUTABLE


def test_a_saved_scan_runs_nightly_and_keeps_its_list(store):
    row = _save(_sma_len_doc())
    saved = store_mod.save(USER, row["def_id"], "value", {"kind": "level", "condition": "above", "threshold": 150},
                           params={"off": -3.5, "nope": 1}, name="Above 150")
    assert saved["params"] == {"off": -3.5}
    reader = Store({"AAPL": _bars(DAYS[:100]), "LOW": _bars(DAYS[:100], [10.0] * 100)})
    summary = store_mod.run_nightly(now=NIGHT, universe=["AAPL", "LOW", "NONE"], reader=reader, pause=_no_pause)
    assert summary["ran"] == 1 and summary["hits"] == 1
    [got] = store_mod.scans_for(USER)
    lst = got["list"]["result"]
    assert [h["sym"] for h in lst["hits"]] == ["AAPL"] and lst["hits"][0]["value"] == pytest.approx(194.5)
    assert lst["refusals"][isc.R_NO_BARS]["symbols"] == ["NONE"]
    assert lst["coverage"]["universe"] == 3
    with pytest.raises(store_mod.SaveRefused) as exc:
        store_mod.save(USER, row["def_id"], "value", {"kind": "signal", "policy": "is_true"})
    assert exc.value.gate == isc.G_CONDITION
    assert store_mod.delete(USER, saved["scan_id"]) and store_mod.scans_for(USER) == []


ABOVE_150 = {"kind": "level", "condition": "above", "threshold": 150}
UP = {"kind": "signal", "policy": "is_true"}
BELOW_50 = {"kind": "level", "condition": "below", "threshold": 50}


def _nightly_list(reader, universe=("AAPL", "LOW", "NONE")):
    store_mod.run_nightly(now=NIGHT, universe=list(universe), reader=reader, pause=_no_pause)
    return {s["scan_id"]: s for s in store_mod.scans_for(USER)}


def test_a_saved_scan_holds_several_conditions_joined_by_and_or_or(store):
    """(follow-up) AND: a miss decides, else a refusal, else a hit; OR: a hit decides, else a refusal, else a miss.
    A refused symbol is never a "no", and the coverage closes."""
    row = _save(_sma_len_doc())
    both = store_mod.save(USER, row["def_id"], conditions=[{"output": "value", "test": ABOVE_150},
                                                           {"output": "up", "test": UP}], op="and", params={"off": -3.5})
    either = store_mod.save(USER, row["def_id"], conditions=[{"output": "value", "test": ABOVE_150},
                                                             {"output": "value", "test": BELOW_50}], op="or")
    assert both["op"] == "and" and [c["output"] for c in both["conditions"]] == ["value", "up"]
    assert both["output"] == "value" and both["test"] == ABOVE_150        # the first, for one-condition readers
    reader = Store({"AAPL": _bars(DAYS[:100]), "LOW": _bars(DAYS[:100], [10.0] * 100)})
    got = _nightly_list(reader)
    a = got[both["scan_id"]]["list"]["result"]
    assert a["op"] == "and" and [h["sym"] for h in a["hits"]] == ["AAPL"]
    assert a["hits"][0]["values"][0] == pytest.approx(194.5) and a["hits"][0]["values"][1] == 1
    assert a["refusals"][isc.R_NO_BARS]["symbols"] == ["NONE"] and a["refusals"][isc.R_NO_BARS]["cond"] == 0
    cov = a["coverage"]
    assert (cov["universe"], cov["hits"], cov["answered"], cov["refused"]) == (3, 1, 2, 1)
    o = got[either["scan_id"]]["list"]["result"]
    assert o["op"] == "or" and sorted(h["sym"] for h in o["hits"]) == ["AAPL", "LOW"]
    assert o["refusals"][isc.R_NO_BARS]["symbols"] == ["NONE"]


def test_combine_never_reads_a_refusal_as_a_no():
    hit = {"state": isc.HIT, "value": 1.0}
    miss = {"state": isc.MISS, "value": 0.0}
    late = isc.refused(isc.R_DATA_LATE, "late")
    runs = [{"results": {"A": hit, "B": hit, "C": late, "D": miss}},
            {"results": {"A": hit, "B": miss, "C": hit, "D": late}}]
    and_ = isc.combine(runs, "and", ["A", "B", "C", "D", "E"])
    assert {s: r["state"] for s, r in and_["results"].items()} == {
        "A": isc.HIT, "B": isc.MISS, "C": isc.REFUSED, "D": isc.MISS, "E": isc.REFUSED}
    assert and_["results"]["C"]["reason"] == isc.R_DATA_LATE and and_["results"]["C"]["cond"] == 0
    assert and_["results"]["E"]["reason"] == isc.R_NOT_REACHED          # nobody answered: named, never a "no"
    assert and_["coverage"] == {**and_["coverage"], "universe": 5, "hits": 1, "answered": 3, "refused": 1,
                                "not_reached": 1}
    or_ = isc.combine(runs, "or", ["A", "B", "C", "D"])
    assert {s: r["state"] for s, r in or_["results"].items()} == {
        "A": isc.HIT, "B": isc.HIT, "C": isc.HIT, "D": isc.REFUSED}
    with pytest.raises(ValueError):
        isc.combine(runs, "xor", ["A"])


def test_a_several_condition_save_is_refused_by_name_and_keeps_the_caps(store):
    row = _save(_sma_len_doc())
    with pytest.raises(store_mod.SaveRefused) as exc:      # condition 2 is a signal rule on a number
        store_mod.save(USER, row["def_id"], conditions=[{"output": "value", "test": ABOVE_150},
                                                        {"output": "value", "test": UP}])
    assert exc.value.gate == isc.G_CONDITION and exc.value.sentence.startswith("condition 2: ")
    with pytest.raises(store_mod.SaveRefused) as exc:
        store_mod.save(USER, row["def_id"], conditions=[{"output": "value", "test": ABOVE_150}] * 5)
    assert exc.value.gate == isc.G_CONDITION and "at most 4" in exc.value.sentence
    with pytest.raises(store_mod.SaveRefused) as exc:
        store_mod.save(USER, row["def_id"], conditions=[{"output": "value", "test": ABOVE_150}] * 2, op="xor")
    assert exc.value.gate == isc.G_CONDITION
    assert store_mod.scans_for(USER) == []                  # nothing stored half-valid
    for _ in range(store_mod.MAX_PER_MEMBER):              # a several-condition scan is ONE scan against the cap
        store_mod.save(USER, row["def_id"], conditions=[{"output": "value", "test": ABOVE_150},
                                                        {"output": "up", "test": UP}], op="or")
    with pytest.raises(store_mod.SaveRefused) as exc:
        store_mod.save(USER, row["def_id"], "value", ABOVE_150)
    assert exc.value.gate == "too-many"


def test_a_row_saved_before_several_conditions_reads_as_its_one(store, monkeypatch):
    """A table created before `conditions_json` / `op` existed gains them, and its rows read as one condition."""
    import contextlib
    with contextlib.closing(svc._connect()) as c:
        c.executescript(store_mod._SCHEMA)
        c.execute("INSERT INTO indicator_scan_saved (user_id, scan_id, def_id, output, params_json, test_json, name,"
                  " created_at) VALUES (?,?,?,?,?,?,?,?)", (USER, "isc_old", "u_x", "value", "{}",
                                                            '{"kind": "signal", "policy": "is_true"}', None, 1.0))
        c.commit()
    [old] = store_mod.scans_for(USER)
    assert old["conditions"] == [{"output": "value", "test": UP}] and old["op"] == "and"


def test_the_member_tables_leave_with_the_member():
    from api.services import user_definitions_erasure as ude
    assert {"indicator_scan_saved", "indicator_scan_lists"} <= set(ude.MEMBER_TABLES)


def _client():
    from api.routers import user_definitions as router_mod
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": USER, "role": "user", "plan": "premium"}
    return TestClient(app)


def test_the_http_doors(store, monkeypatch):
    row = _save(_doc(_sma(3)))
    monkeypatch.setattr(ic, "_read_bars", Store({"AAPL": _bars(DAYS[:100])}))
    monkeypatch.setattr(isc.time, "time", lambda: NIGHT)
    c = _client()
    body = {"def_id": row["def_id"], "output": "value", "test": {"kind": "level", "condition": "above",
                                                                 "threshold": 150}}
    r = c.post("/api/user-definitions/scans/run", json={**body, "symbols": ["AAPL"]})
    assert r.status_code == 202, r.text
    runner._POOL.submit(lambda: None).result(timeout=60)        # the one worker has finished the job
    job = c.get(f"/api/user-definitions/scans/run/{r.json()['job']}").json()
    assert job["state"] == "done" and job["result"]["hits"] == ["AAPL"], job
    r = c.post("/api/user-definitions/scans/run", json={**body, "test": {"kind": "nope"}, "symbols": ["AAPL"]})
    assert r.status_code == 400 and r.json()["detail"]["gate"] == isc.G_CONDITION
    r = c.post("/api/user-definitions/scans", json={**body, "name": "x"})
    assert r.status_code == 200, r.text
    assert len(c.get("/api/user-definitions/scans").json()["scans"]) == 1
    sid = r.json()["scan"]["scan_id"]
    assert c.delete(f"/api/user-definitions/scans/{sid}").status_code == 200
    r = c.post("/api/user-definitions/columns", json={"keys": [], "syms": ["AAPL"], "conditions": [
        {"key": "cond:x", "def_id": row["def_id"], "output": "value", "test": body["test"]}]})
    assert r.status_code == 200 and r.json()["columns"]["cond:x"]["cells"]["AAPL"]["fired"] is True
    assert c.post("/api/user-definitions/columns", json={"keys": [], "syms": ["AAPL"]}).status_code == 422
    two = {"def_id": row["def_id"], "op": "or", "conditions": [
        {"output": "value", "test": body["test"]}, {"output": "value", "test": BELOW_50}]}
    r = c.post("/api/user-definitions/scans", json=two)
    assert r.status_code == 200, r.text
    assert r.json()["scan"]["op"] == "or" and len(r.json()["scan"]["conditions"]) == 2
    assert c.post("/api/user-definitions/scans", json={**two, "output": "value"}).status_code == 422
    assert c.post("/api/user-definitions/scans", json={"def_id": row["def_id"]}).status_code == 422
