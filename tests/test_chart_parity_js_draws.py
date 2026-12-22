"""A JavaScript indicator DRAWS on `/r/chart`: the case, its definition file, and its gate.

⭐ (2026-12-21) Until this case no JavaScript indicator drew on a DEV-served page: vite pre-bundled
QuickJS, its emscripten module asked for its `.wasm` beside the bundle, the dev server answered with
`index.html`, and the sandbox never loaded (the chart said "UCT is running this script" for ever).
`tools/chart_parity_draws_cases.json::js_script_draws_line_label_table` is the picture rail; this file
holds what can be checked without a browser:

  * the case and its definition file agree (the file exists, its id is the one the instance names,
    its script draws the very object ids the case gates on);
  * the gate itself: `objects_verdict`, `validate_expect_objects`, `validate_unsigned_pixels` and the
    `?userdefsfile=` door in `case_url` (these import `tools/chart_parity.py`, which imports
    Playwright at module scope, so they skip where it is not installed, as their neighbours in
    `test_chart_parity_harness.py` do).
"""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
CASE = "js_script_draws_line_label_table"
DEFS = ROOT / "app" / "src" / "pages" / "parityDefs"


def _case():
    doc = json.loads((ROOT / "tools" / "chart_parity_draws_cases.json").read_text(encoding="utf-8"))
    for c in doc["cases"]:
        if c["name"] == CASE:
            return {**doc["defaults"], **c}
    raise AssertionError(f"{CASE} is gone from chart_parity_draws_cases.json")


def test_the_draws_file_preset_IS_the_corpus_preset():
    main = json.loads((ROOT / "tools" / "chart_parity_cases.json").read_text(encoding="utf-8"))
    draws = json.loads((ROOT / "tools" / "chart_parity_draws_cases.json").read_text(encoding="utf-8"))
    assert draws["defaults"]["preset"] == "classic_flat"
    assert draws["presets"] == {"classic_flat": main["presets"]["classic_flat"]}


def test_the_draws_case_is_NOT_in_the_exact_count_corpus():
    # that corpus requires an exact `expect` on every live case; a draws case that cannot sign one lives apart
    doc = json.loads((ROOT / "tools" / "chart_parity_cases.json").read_text(encoding="utf-8"))
    assert CASE not in {c["name"] for c in doc["cases"]}
    assert not any("unsignedPixelsReason" in c for c in doc["cases"])


@pytest.fixture(scope="module")
def cp():
    pytest.importorskip("playwright.sync_api", reason="chart_parity imports playwright at module scope")
    spec = importlib.util.spec_from_file_location("chart_parity_js_draws", ROOT / "tools" / "chart_parity.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


# ─── the case and its definition file ────────────────────────────────────────

def test_the_case_reads_its_definition_from_a_FILE_that_exists():
    case = _case()
    name = case["userDefsFile"]
    # ChartRender sanitises the name to [A-Za-z0-9_-] before importing it: a name it would rewrite
    # names a file the page never reads
    assert name == "".join(ch for ch in name if ch.isalnum() or ch in "_-")
    assert (DEFS / f"{name}.json").is_file()
    assert "userDefs" not in case, "the definition rides the file door, not the URL"


def test_the_definition_is_the_one_the_instance_names_and_it_is_a_SCRIPT():
    case = _case()
    defs = json.loads((DEFS / f"{case['userDefsFile']}.json").read_text(encoding="utf-8"))
    assert isinstance(defs, list) and len(defs) == 1
    d = defs[0]
    (inst,) = case["instancesB"]
    assert inst["defId"] == d["id"] and inst["defVersion"] == d["version"]
    assert d["compute"]["kind"] == "script" and d["compute"]["fn"] == f"script:{d['id']}"


def test_the_script_draws_exactly_the_objects_the_case_gates_on():
    case = _case()
    d = json.loads((DEFS / f"{case['userDefsFile']}.json").read_text(encoding="utf-8"))[0]
    src = d["compute"]["source"]
    # a JavaScript indicator's drawing `id` reaches the layer as `js:<id>` (`jsLane/scriptDrawings.js`)
    assert sorted(case["expectObjectsB"]["ids"]) == ["js:railLabel", "js:railTable"]
    assert "bar.label('railLabel'" in src and "bar.table('railTable'" in src
    # ...and a line, so the picture holds all three kinds the rail is named for
    assert any(p.get("style") == "line" and not p.get("hidden") for p in d["plots"])


def test_the_case_signs_its_exact_pixel_count():
    # (2026-12-22) the baseline holds still now (StockChart's owed future axis), so the picture is gated to the pixel too
    case = _case()
    assert case["expect"] == 47070
    assert "unsignedPixelsReason" not in case


# ─── the gate ────────────────────────────────────────────────────────────────

IDS = ["js:railLabel", "js:railTable"]


def _entry(cp, **over):
    return cp.case_entry({"name": "t", "expectObjectsB": {"ids": IDS},
                          "unsignedPixelsReason": "the baseline flips by 2,329 px on this build", **over},
                         tolerance=0, expect=None)


def _run(a=(), b=IDS, changed=49208):
    layer = lambda ids: [{"instance": "inst:u:0", "ids": list(ids), "tables": 1}] if ids else []
    return {"run": 1, "changed": changed, "size_mismatch": False,
            "objects_a": None if a is None else layer(a), "objects_b": None if b is None else layer(b)}


def test_the_gate_passes_the_drawn_chart(cp):
    assert cp.run_failures(_entry(cp), _run()) == []


@pytest.mark.parametrize("run, says", [
    (dict(b=[]), "hold []"),                                   # nothing drew (the QuickJS defect)
    (dict(b=["js:railLabel"]), "expected EXACTLY"),             # a drawing lost
    (dict(b=IDS + ["js:extra"]), "expected EXACTLY"),           # a drawing nobody declared
    (dict(b=None), "could not be read"),
    (dict(a=["js:railTable"]), "baseline (side A) already holds"),
    (dict(a=None), "baseline is unproved"),
    (dict(changed=0), "nothing was painted"),                   # held, but not painted
])
def test_the_gate_REFUSES(cp, run, says):
    failures = cp.run_failures(_entry(cp), _run(**run))
    assert len(failures) == 1 and says in failures[0], failures


def test_a_nonzero_change_with_no_drawings_still_FAILS(cp):
    # the case's own mutation run (QuickJS pre-bundled again): the only change was the baseline's 2,329 px
    failures = cp.run_failures(_entry(cp), _run(b=[], changed=2329))
    assert failures and "hold []" in failures[0]


def test_a_case_without_expectObjectsB_keeps_its_pixel_gate(cp):
    entry = cp.case_entry({"name": "t"}, tolerance=0, expect=None)
    assert entry["expect_objects_b"] is None and entry["unsigned_pixels_reason"] is None
    assert "over tolerance" in cp.run_failures(entry, _run())[0]


@pytest.mark.parametrize("declared", [{}, {"ids": []}, {"ids": [""]}, {"ids": "js:x"}, ["js:x"],
                                      {"ids": ["js:x", "js:x"]}])
def test_an_expectObjectsB_that_gates_nothing_is_REFUSED(cp, declared):
    with pytest.raises(SystemExit):
        cp.validate_expect_objects(declared, "t")


@pytest.mark.parametrize("case", [
    {"name": "t", "unsignedPixelsReason": "the baseline flips by 2,329 px on this build"},   # no objects gate
    {"name": "t", "expectObjectsB": {"ids": IDS}, "unsignedPixelsReason": "flaky"},          # no sentence
    {"name": "t", "expectObjectsB": {"ids": IDS}, "expect": 5,
     "unsignedPixelsReason": "the baseline flips by 2,329 px on this build"},                 # contradiction
])
def test_unsignedPixelsReason_can_never_switch_a_gate_off(cp, case):
    with pytest.raises(SystemExit):
        cp.case_entry(case, tolerance=0, expect=None)


def test_the_draws_file_loads_through_the_same_construction_main_uses(cp):
    (case,) = cp.load_cases(ROOT / "tools" / "chart_parity_draws_cases.json", None, False)
    entry = cp.case_entry(case, tolerance=0, expect=None)
    assert entry["expect_objects_b"] == {"ids": IDS} and entry["unsigned_pixels_reason"] is None
    assert entry["expect"] == 47070   # (2026-12-22) signed: the baseline holds still since StockChart's owed future axis
    assert entry["expect_provenance"] == [[None, "inst:u_7a11d4a3c0de:0::x"]]


def test_the_file_door_reaches_the_url_on_both_sides(cp):
    case = _case()
    case["_settings"] = {}
    for side in ("a", "b"):
        url = cp.case_url("http://h", case, "", side=side, instances_mode="b")
        assert "userdefsfile=js_draw_rail" in url and "userdefs=" not in url.replace("userdefsfile=", "")
