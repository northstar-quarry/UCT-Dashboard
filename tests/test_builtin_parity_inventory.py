"""(2026-12-07) Every TradingView built-in in the census is classified in `docs/indicators/builtin-parity-inventory.json`,
and every one classified `covered` resolves to a name UCT's catalogue or native registry actually holds."""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INV = json.loads((ROOT / "docs/indicators/builtin-parity-inventory.json").read_text(encoding="utf-8"))
STATUSES = {"covered", "formula-gap", "script-gap", "needs-data", "chart-tool", "strategy"}


def _norm(x: str) -> str:
    return re.sub(r"[^a-z0-9]", "", x.lower().replace("039", ""))


def _census_slugs():
    doc = json.loads((ROOT / "docs/pine/census-full/population.json").read_text(encoding="utf-8"))
    rows = doc["rows"] if isinstance(doc, dict) and "rows" in doc else doc
    rows = rows if isinstance(rows, list) else list(rows.values())
    return {re.sub(r"^builtin:", "", r["key"]).split("__")[0] for r in rows if r.get("population") == "builtin"}


def _held_names():
    lib = json.loads((ROOT / "api/data/named_indicators.json").read_text(encoding="utf-8"))
    names = set()
    for e in list(lib["indicators"]) + [h for h in lib.get("held", []) if isinstance(h, dict)]:
        names.add(_norm(e["name"]))
        names |= {_norm(a) for a in e.get("aliases", [])}
    native = json.loads((ROOT / "app/src/components/chart/builder/authoring/builtInNames.json").read_text(encoding="utf-8"))
    for r in native["names"]:
        names |= {_norm(r["name"]), _norm(r.get("shortName") or "")}
    return names


def test_every_census_builtin_is_classified_once():
    slugs = [o["slug"] for o in INV["builtins"]]
    assert len(slugs) == len(set(slugs))
    assert set(slugs) == _census_slugs()
    for o in INV["builtins"]:
        assert o["status"] in STATUSES, o


RECIPES = json.loads((ROOT / "app/src/components/chart/supportLoop/assistantRecipes/index.json").read_text(encoding="utf-8"))
SERVED = {r["id"] for r in json.loads((ROOT / "app/src/components/chart/supportLoop/assistantRecipes.json")
                                      .read_text(encoding="utf-8"))["recipes"] if r.get("served") is True}


def _recipe_asks():
    """{recipe id: its asks, normalised}: a built-in covered by a recipe is covered only when the member's words for it
    (its TradingView name, or `as`) are one of that recipe's asks, so the script turn is handed that recipe."""
    return {r["id"]: {_norm(a) for a in r["asks"]} for r in RECIPES["recipes"]}


def test_a_covered_builtin_resolves_to_a_name_uct_holds():
    held, asks = _held_names(), _recipe_asks()
    for o in INV["builtins"]:
        if o["status"] != "covered":
            continue
        name = _norm(o.get("as") or o["slug"])
        if o.get("recipe"):
            assert name in asks.get(o["recipe"], set()), o           # the recipe exists AND its asks name it
            assert o["recipe"] in SERVED, o                          # ... and is served (a withheld one covers nothing)
        else:
            assert name in held, o


def test_a_recipe_covered_builtin_that_is_new_says_its_capture_is_pending():
    """The seven recipes written for TradingView built-ins on 2026-12-07 are reference-checked, capture pending."""
    new = [o for o in INV["builtins"] if o.get("recipe") and o.get("capture") == "needed"]
    # (2026-12-08) 7 again: ghost pivots' recipe was withheld (6) until its redesign gave it its own swing helper
    # and ghost projection; served again, its built-in is covered again
    assert len(new) == 7, [o["slug"] for o in new]
    for o in new:
        assert "capture pending" in o["note"], o
        r = next(r for r in RECIPES["recipes"] if r["id"] == o["recipe"])
        assert "capture pending" in r["shows"], r["id"]


def test_a_gap_says_how_it_is_built_and_that_it_needs_a_capture():
    for o in INV["builtins"]:
        if o["status"] == "formula-gap":
            assert o["defaults"] and o["formula"] and o["capture"] == "needed", o
        if o["status"] == "script-gap":
            assert o["via"] and o["capture"] == "needed", o
