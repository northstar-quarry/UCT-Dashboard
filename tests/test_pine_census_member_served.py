"""The census PRODUCTION lane as production runs it (2026-12-09): `coverage_map.member_served`.

Synthetic rows only (no script text): the predicate reads door rows and an admission answer."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools", "pine_coverage"))
import coverage_map as CM  # noqa: E402

IND = {"features": set(), "orders": []}
STRAT_ORDERS = {"features": {"strategy-decl"}, "orders": ["strategy.entry"]}
ADMITTED = {"status": "capability", "missing": [], "historyOnly": False}


def host(clean):
    return {"clean": clean, "attached": clean, "steps": [{"lane": "host" if clean else None}]}


def rt(**over):
    st = {"lane": "runtime", "attached": True, "installed": True, "lossVerdict": "clean", "withheldPaints": 0,
          "withheldObjects": False, "refusals": [{"guard": "pine:state", "line": 8}]}
    st.update(over)
    return {"attached": True, "clean": False, "steps": [st]}


def test_host_clean_is_served_whatever_the_runtime_says():
    assert CM.member_served(host(True), rt(lossVerdict="partial"), IND, None, None) is True


def test_runtime_own_clean_and_admitted_is_served_despite_the_host_refusal_it_replaced():
    assert CM.member_served(host(False), rt(), IND, None, ADMITTED) is True


def test_not_admitted_killed_or_unknown_is_not_served():
    for adm in ({"status": "not-admitted", "missing": ["x"]}, {"status": "killed", "missing": []}, None):
        assert CM.member_served(host(False), rt(), IND, None, adm) is False, adm


def test_closed_bar_history_only_runtime_document_is_served_on_its_closed_bars():
    """⭐⭐ owner ruling 2026-12-10: the member door draws a history-only runtime document on every closed bar
    (`runtime/__tests__/historyOnlyClosedBars.test.js`), so its clean closed-bar result is served, by the runtime."""
    assert CM.served_by(host(False), rt(), IND, None, dict(ADMITTED, historyOnly=True)) == "runtime"
    assert CM.member_served(host(False), rt(), IND, None, dict(ADMITTED, historyOnly=True)) is True


def test_CONTROL_history_only_still_needs_admission_a_clean_run_and_no_orders():
    hist = dict(ADMITTED, historyOnly=True)
    assert CM.member_served(host(False), rt(lossVerdict="partial"), IND, None, hist) is False
    assert CM.member_served(host(False), rt(), STRAT_ORDERS, None, hist) is False
    for adm in ({"status": "not-admitted", "missing": ["x"], "historyOnly": True},
                {"status": "killed", "missing": [], "historyOnly": True}):
        assert CM.member_served(host(False), rt(), IND, None, adm) is False, adm


def test_runtime_result_must_itself_be_clean():
    for bad in (dict(lossVerdict="partial"), dict(withheldPaints=1), dict(withheldObjects=True),
                dict(installed=False), dict(lane="host"),
                dict(refusals=[{"guard": "runtime:conditional-history"}])):
        assert CM.member_served(host(False), rt(**bad), IND, None, ADMITTED) is False, bad


def owned(state, verdict, held=()):
    """A run-owned step (2026-12-10): its verdict is the bound run's, the host translation's beside it."""
    return rt(runOwnsDrawings=True, hostLossVerdict="partial", withheldObjectsHost=True, lossVerdict=verdict,
              runObjects={"state": state, "held": list(held), "live": {"label": 3}, "verdict": verdict})


def test_a_run_that_draws_its_own_drawings_is_served_though_the_host_program_lost_them():
    assert CM.member_served(host(False), owned("drawn", "clean"), IND, None, ADMITTED) is True


def test_CONTROL_a_run_that_holds_back_a_kind_or_stops_is_not_served():
    assert CM.member_served(host(False), owned("held", "partial", ["box"]), IND, None, ADMITTED) is False
    assert CM.member_served(host(False), owned("stopped", "withheld"), IND, None, ADMITTED) is False


def test_CONTROL_a_run_owned_step_with_no_bound_reading_is_never_credited():
    row = rt(runOwnsDrawings=True, hostLossVerdict="clean", lossVerdict="clean")
    assert CM.runtime_own_clean(row) is False
    assert CM.served_by(host(False), row, IND, None, ADMITTED) is None


def test_an_order_placing_strategy_is_never_served_by_the_runtime_branch():
    assert CM.member_served(host(False), rt(), STRAT_ORDERS, None, ADMITTED) is False


def test_assemble_rewrites_production_rows_and_keeps_the_host_verdict(tmp_path):
    import json
    import census_full as CF
    src = tmp_path / "s.pine"
    src.write_text("//@version=5\nindicator('synthetic')\nvar float x = 0.0\nx := nz(x[1]) + close\nplot(x)\n",
                   encoding="utf-8")
    line = lambda r: json.dumps(r) + "\n"  # noqa: E731
    rows = {"a": line(host(False)), "b": line(host(True)), "c": line(host(False))}
    out = CF.member_served_rows(rows, {"a": rt(), "c": rt(lossVerdict="partial")},
                                {"a": str(src), "b": str(src), "c": str(src)})
    a, b, c = (json.loads(out[k]) for k in "abc")
    assert (a["clean"], a["cleanHostOnly"], a["servedBy"]) == (True, False, "runtime")
    assert (b["clean"], b["cleanHostOnly"], b["servedBy"]) == (True, True, "host")
    assert (c["clean"], c["cleanHostOnly"], c["servedBy"]) == (False, False, None)


# ⭐ 2026-12-09 (coordinator) — a run half that served on the runtime-on census is production's answer too.
def rh(**over):
    r = rt(lane="host", lossVerdict="partial")
    r["steps"][0]["lane"] = "host"
    r["cleanByRunHalf"] = True
    r.update(over)
    return r


def test_a_served_run_half_is_credited_as_runtime_run_half():
    assert CM.served_by(host(False), rh(), IND, None, ADMITTED) == "runtime-run-half"
    assert CM.member_served(host(False), rh(), IND, None, ADMITTED) is True


def test_a_run_half_that_did_not_serve_is_not_credited():
    assert CM.served_by(host(False), rh(cleanByRunHalf=False), IND, None, ADMITTED) is None


def test_a_run_half_answers_to_the_runtime_lanes_gates():
    for adm in ({"status": "not-admitted", "missing": ["x"]}, {"status": "killed", "missing": []}, None,
                dict(ADMITTED, historyOnly=True)):
        assert CM.served_by(host(False), rh(), IND, None, adm) is None, adm
    assert CM.served_by(host(False), rh(), STRAT_ORDERS, None, ADMITTED) is None


def test_a_run_half_on_a_host_listed_script_is_not_credited():
    assert CM.served_by(host(False), rh(), IND, None, ADMITTED, host_listed=True) is None


def test_assemble_records_runtime_run_half_and_keeps_the_host_verdict(tmp_path):
    import json
    import census_full as CF
    src = tmp_path / "s.pine"
    src.write_text("//@version=5\nindicator('synthetic')\nplot(close)\n", encoding="utf-8")
    line = lambda r: json.dumps(r) + "\n"  # noqa: E731
    out = CF.member_served_rows({"a": line(host(False)), "b": line(host(False))},
                                {"a": rh(), "b": rh(cleanByRunHalf=False)}, {"a": str(src), "b": str(src)})
    a, b = json.loads(out["a"]), json.loads(out["b"])
    assert (a["clean"], a["cleanHostOnly"], a["servedBy"]) == (True, False, "runtime-run-half")
    assert (b["clean"], b["cleanHostOnly"], b["servedBy"]) == (False, False, None)


def test_assemble_asks_the_host_known_divergence_list_for_a_run_half(tmp_path, monkeypatch):
    import json
    import census_full as CF
    src = tmp_path / "s.pine"
    src.write_text("//@version=5\nindicator('synthetic')\nplot(close)\n", encoding="utf-8")
    monkeypatch.setattr(CM, "is_host_listed", lambda s, listed=None: True)
    out = CF.member_served_rows({"a": json.dumps(host(False)) + "\n"}, {"a": rh()}, {"a": str(src)})
    assert json.loads(out["a"])["servedBy"] is None


# ── ⭐⭐ 2026-12-21 — a host document whose withheld paint colours the run reads and draws (`host-run-colour`) ──────
def painted_prod(**over):
    """The production row (pane off): the host document attached, one paint colour withheld."""
    r = {"clean": False, "attached": True, "steps": [{"lane": "host", "withheldPaints": 1}]}
    r.update(over)
    return r


def painted_rt(**over):
    """The runtime-on row of the same script: the HOST document, its paint read from the run, bound."""
    st = {"lane": "host", "attached": True, "installed": True, "lossVerdict": "clean", "withheldPaints": 0,
          "withheldPaintsTranslated": 1, "withheldObjects": False, "refusals": []}
    st.update({k: v for k, v in over.items() if k in st})
    r = {"attached": True, "clean": True, "cleanBound": True, "cleanByRunHalf": False, "steps": [st]}
    r.update({k: v for k, v in over.items() if k not in st})
    return r


def test_a_host_document_whose_paint_the_run_draws_is_credited_as_host_run_colour():
    assert CM.host_run_paints_served(painted_prod(), painted_rt()) is True
    assert CM.served_by(painted_prod(), painted_rt(), IND, None, ADMITTED) == "host-run-colour"
    assert CM.member_served(painted_prod(), painted_rt(), IND, None, ADMITTED) is True


def test_CONTROL_a_paint_the_run_did_not_draw_is_not_credited():
    # still withheld with the pane on; not clean; clean but the colour was not served on the bound bars
    for bad in (dict(withheldPaints=1), dict(clean=False), dict(cleanBound=False), dict(cleanBound=None)):
        assert CM.served_by(painted_prod(), painted_rt(**bad), IND, None, ADMITTED) is None, bad


def test_CONTROL_only_a_host_document_that_withheld_a_paint_takes_this_branch():
    # a runtime document answers to `runtime_own_clean`, never to this branch
    assert CM.host_run_paints_served(painted_prod(), painted_rt(lane="runtime")) is False
    # nothing was withheld by the translation: the run draws no paint, so there is nothing of the run's to credit
    assert CM.served_by(painted_prod(), painted_rt(withheldPaintsTranslated=0), IND, None, ADMITTED) is None
    # the production row is not this host document with a paint withheld (refused, or short for another reason)
    assert CM.served_by(painted_prod(attached=False), painted_rt(), IND, None, ADMITTED) is None
    assert CM.served_by(painted_prod(steps=[{"lane": "host", "withheldPaints": 0}]), painted_rt(), IND, None,
                        ADMITTED) is None
    assert CM.served_by(painted_prod(), None, IND, None, ADMITTED) is None


def test_a_run_colour_answers_to_the_run_halfs_gates():
    for adm in ({"status": "not-admitted", "missing": ["x"]}, {"status": "killed", "missing": []}, None,
                dict(ADMITTED, historyOnly=True)):
        assert CM.served_by(painted_prod(), painted_rt(), IND, None, adm) is None, adm
    assert CM.served_by(painted_prod(), painted_rt(), STRAT_ORDERS, None, ADMITTED) is None
    assert CM.served_by(painted_prod(), painted_rt(), IND, None, ADMITTED, host_listed=True) is None


def test_assemble_records_host_run_colour_and_keeps_the_host_verdict(tmp_path):
    import json
    import census_full as CF
    src = tmp_path / "s.pine"
    src.write_text("//@version=5\nindicator('synthetic')\nplot(close)\n", encoding="utf-8")
    line = lambda r: json.dumps(r) + "\n"  # noqa: E731
    out = CF.member_served_rows({"a": line(painted_prod()), "b": line(painted_prod())},
                                {"a": painted_rt(), "b": painted_rt(cleanBound=False)},
                                {"a": str(src), "b": str(src)})
    a, b = json.loads(out["a"]), json.loads(out["b"])
    assert (a["clean"], a["cleanHostOnly"], a["servedBy"]) == (True, False, "host-run-colour")
    assert (b["clean"], b["cleanHostOnly"], b["servedBy"]) == (False, False, None)


# ⭐ 2026-12-10 — `serve` credits the production rows ON THE RUNNER (census9 was reported raw: assemble, which credits,
# needed a local source cache that was gone). Idempotent: a credited row is never credited twice.
def _shard(tmp_path, prod_rows, rt_rows):
    import json
    src = tmp_path / "s.pine"
    src.write_text("//@version=5\nindicator('synthetic')\nvar float x = 0.0\nx := nz(x[1]) + close\nplot(x)\n",
                   encoding="utf-8")
    (tmp_path / "prod").mkdir()
    (tmp_path / "rt").mkdir()
    (tmp_path / "items.json").write_text(json.dumps([{"key": k, "path": str(src), "cap": 8} for k in prod_rows]),
                                         encoding="utf-8")
    (tmp_path / "prod" / "census.jsonl").write_text(
        "".join(json.dumps({"key": k, **r}) + "\n" for k, r in prod_rows.items()), encoding="utf-8")
    if rt_rows is not None:
        (tmp_path / "rt" / "census.jsonl").write_text(
            "".join(json.dumps({"key": k, **r}) + "\n" for k, r in rt_rows.items()), encoding="utf-8")


def _serve(tmp_path):
    import json
    import census_full as CF
    CF.main(["serve", "--items", str(tmp_path / "items.json"), "--prod", str(tmp_path / "prod"),
             "--rt", str(tmp_path / "rt")])
    return {r["key"]: r for r in (json.loads(l) for l in open(tmp_path / "prod" / "census.jsonl", encoding="utf-8"))}


def test_serve_credits_the_runtime_served_row_on_the_runner_and_is_idempotent(tmp_path):
    _shard(tmp_path, {"a": host(False), "b": host(True), "c": host(False)}, {"a": rt(), "c": rt(lossVerdict="partial")})
    once = _serve(tmp_path)
    assert [(once[k]["clean"], once[k]["servedBy"]) for k in "abc"] == [(True, "runtime"), (True, "host"), (False, None)]
    assert once["a"]["cleanHostOnly"] is False and once["b"]["cleanHostOnly"] is True
    twice = _serve(tmp_path)                                  # a credited row is never read as host-only again
    assert twice == once


def test_CONTROL_serve_with_no_runtime_lane_keeps_every_host_verdict(tmp_path):
    _shard(tmp_path, {"a": host(False), "b": host(True)}, None)
    out = _serve(tmp_path)
    assert [(out[k]["clean"], out[k]["servedBy"]) for k in "ab"] == [(False, None), (True, "host")]


# ── ⭐⭐ owner ruling 2026-12-11: a strategy whose witnessed trade markers are drawn is served ────────────────────
def armed(transfers=True, markers="ok", guard=None):
    return {"schema": CM.ARMED_SCHEMA, "transfers": transfers, "wall": None,
            "markers": {"status": markers, **({"guard": guard} if guard else {})}}


def strat_rt(**over):
    r = rt(refusals=[{"guard": "pine:strategy-call"}], lossVerdict="partial")
    r["strategyArmed"] = armed(**over)
    return r


def test_a_strategy_whose_witnessed_markers_are_drawn_is_served_by_its_markers():
    assert CM.served_by(host(False), strat_rt(), STRAT_ORDERS, None, ADMITTED) == "strategy-markers"
    assert CM.member_served(host(False), strat_rt(), STRAT_ORDERS, None, ADMITTED) is True


def test_CONTROL_a_strategy_whose_markers_are_refused_by_name_stays_unserved():
    for guard in ("runtime:strategy-unpinned", "runtime:strategy-markers-unwitnessed",
                  "runtime:strategy-markers-tie-order", "runtime:strategy-markers-unlabelled"):
        r = strat_rt(markers="refused", guard=guard)
        assert CM.served_by(host(False), r, STRAT_ORDERS, None, ADMITTED) is None, guard


def test_CONTROL_a_run_that_does_not_transfer_or_is_not_admitted_stays_unserved():
    assert CM.served_by(host(False), strat_rt(transfers=False), STRAT_ORDERS, None, ADMITTED) is None
    for adm in ({"status": "not-admitted", "missing": ["strategy-decl"]}, {"status": "killed", "missing": []}, None):
        assert CM.served_by(host(False), strat_rt(), STRAT_ORDERS, None, adm) is None, adm
    # a row with no armed counterfactual (an older census) is never read as served
    assert CM.served_by(host(False), rt(), STRAT_ORDERS, None, ADMITTED) is None


def test_CONTROL_an_indicator_is_never_credited_by_the_marker_branch():
    r = rt(lossVerdict="partial")
    r["strategyArmed"] = armed()
    assert CM.strategy_markers_served(r, IND, ADMITTED) is False
