"""⭐⭐ (2026-12-29) A PROGRAM USES A SAVED INDICATOR: the server's half.

A JavaScript indicator declares the saved indicators it reads (``uses: [...]``, ``bar.use(name)``). The server is the one
place a tree is copied (``definition_uses.resolve_for_script``), the store checks every copy it is handed
(``check_script_uses``), and every server run of a stored program computes each copy with the formula lane's own value
function (``alert_user_series._script_data_fns``), handed to the run under ``use:<name>``.

  S1 the names resolve to pinned copies of the member's own formula indicators, at their defaults
  S2 a name that cannot be used is refused in a sentence that says what to do, and then nothing is copied
  S3 a source that reads beyond the chart's own bars is refused by what it reads
  S4 the store's check of a program's copies: shape and hash
  S5 the handle counts the copies; a program that uses none hashes as it always did
  S6 the pin's state is told of a program as of a formula, and the update re-copies where the copy is held
  S7 a server run reads the copy's own numbers (the alert lane's value function, the sandbox)
  S8 the list the Code tab shows
  S9 a saved PROGRAM is used the same way: its text, the settings it was saved with and one number output
  S10 a used program may read other symbols, timeframes and UCT data: its copy carries them, its user lists them
  S11 a used program may itself use saved indicators: its copy carries the copies it was saved with, three layers deep
  S12 a used program whose symbol or timeframe is a setting is read at the choice it is saved with
  S15 the copy of a formula that came from a Pine script withholds what the saved one withholds
"""
from __future__ import annotations

import copy
import hashlib

import pytest

from api.services import alert_user_series as aus
from api.services import definition_uses as du
from api.services import script_definitions as sd
from api.services import user_definitions as ud

USER = "member-uses"
OTHER = "member-other"
SLOW = "u_5100aa000001"
GAP = "u_5100aa000002"
PROG = "u_5100aa0000f0"
CLOSE = {"type": "series", "name": "close"}
SMA3 = {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": 3}]}
SMA5 = {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": 5}]}
TIMES_MULT = {"type": "op", "name": "*", "args": [CLOSE, {"type": "series", "name": "mult"}]}
VERSUS_SPY = {"type": "op", "name": "/", "args": [CLOSE, {"type": "sym", "value": "SPY", "args": [CLOSE]}]}
VERSUS_WEEK = {"type": "op", "name": "/", "args": [CLOSE, {"type": "tf", "value": "W", "args": [CLOSE]}]}
FORMING_WEEK = {"type": "op", "name": "/", "args": [CLOSE, {"type": "tf_live", "value": "W", "args": [CLOSE]}]}
VERSUS_VVIX = {"type": "op", "name": "/", "args": [CLOSE, {"type": "sym", "value": "CBOE:VVIX", "args": [CLOSE]}]}
SOURCE = ("indicator({ name: 'Above my average', uses: { avg: 'Slow average' }, outputs: { gap: {}, avg: {} }, "
          "compute(bar) { const a = bar.use('avg'); return { gap: a === null ? null : bar.close - a, avg: a } } })")


def formula(def_id, name, tree, *, inputs=None, plots=None):
    return {"schemaVersion": 1, "id": def_id, "version": 1, "meta": {"name": name, "shortName": name[:8]},
            "compute": {"kind": "ast", "ast": tree}, "placement": {"target": "pane"},
            "plots": plots or [{"key": "value", "style": "line", "role": "primary"}], "inputs": inputs or []}


def program(uses=None, source=SOURCE, def_id=PROG):
    return {"schemaVersion": 1, "id": def_id, "version": 1, "meta": {"name": "Above my average"},
            "compute": {"kind": "script", "source": source, "data": [], **({"uses": uses} if uses is not None else {})},
            "placement": {"target": "pane"}, "inputs": [],
            "plots": [{"key": "gap", "style": "line"}, {"key": "avg", "style": "line"}]}


def _bars(n=30):
    return [{"t": 1_700_000_000 + i * 86_400, "o": 100.0 + i, "h": 103.0 + i, "l": 99.0 + i,
             "c": 101.0 + (i % 7) * 2 + i, "v": 1_000 + i} for i in range(n)]


BARS = _bars()


def sma3_at(i):
    return None if i < 2 else (BARS[i]["c"] + BARS[i - 1]["c"] + BARS[i - 2]["c"]) / 3


@pytest.fixture
def store(tmp_path, monkeypatch):
    path = tmp_path / "user_definitions.db"
    monkeypatch.setenv("USER_DEFINITIONS_DB_PATH", str(path))
    monkeypatch.setattr(ud, "_DB_PATH", str(path))
    ud._init_db()
    # a maths change to a saved formula migrates alert bindings (`tests/test_definition_uses.py`'s fixture)
    from api.services import alert_rev_migration as rev
    from api.services import indicator_alert_service as ias
    alert_db = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(alert_db))
    monkeypatch.setattr(ias, "_DB_PATH", str(alert_db))
    ias.init_schema()
    rev.init_schema()
    aus.forget()
    ud.save(USER, SLOW, formula(SLOW, "Slow average", SMA3))
    yield path
    aus.forget()


def pins(asked, user=USER):
    return du.resolve_for_script(user, asked)


# ─── S1 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_name_resolves_to_a_pinned_copy_of_the_members_own_indicator(store):
    got = pins([{"alias": "avg", "name": "Slow average"}])
    assert got["refused"] == []
    (use,) = got["uses"]
    assert use == {"alias": "avg", "def_id": SLOW, "version": 1, "output": "value", "name": "Slow average",
                   "tree_hash": ud.ast_hash(SMA3), "tree": SMA3, "semantics": 2}
    assert use["tree"] == du.source_tree(ud.get(USER, SLOW), "value")       # the copy H4 makes, from the one function


@pytest.mark.parametrize("name", ["slow AVERAGE", "  Slow average  ", SLOW], ids=["case", "spaces", "id"])
def test_the_name_is_matched_whatever_its_case_or_outer_spaces_and_an_id_is_taken_too(store, name):
    got = pins([{"alias": "a", "name": name}])
    assert [u["def_id"] for u in got["uses"]] == [SLOW] and got["refused"] == []


def test_without_a_short_name_the_indicators_own_name_is_what_it_is_read_by(store):
    assert pins([{"name": "Slow average"}])["uses"][0]["alias"] == "Slow average"


def test_the_copy_is_the_source_at_its_defaults_and_of_the_output_asked_for(store):
    ud.save(USER, GAP, formula(GAP, "Scaled", TIMES_MULT, inputs=[{"key": "mult", "type": "float", "default": 2.5}]),
            repaint_acknowledged=True)
    (use,) = pins([{"alias": "s", "name": "Scaled"}])["uses"]
    assert use["tree"] == {"type": "op", "name": "*", "args": [CLOSE, {"type": "num", "value": 2.5}]}
    assert use["tree_hash"] == ud.ast_hash(use["tree"])
    # an output named: that one; one it does not have: refused with the ones it has
    assert pins([{"alias": "s", "name": "Scaled", "output": "value"}])["uses"][0]["output"] == "value"
    why = pins([{"alias": "s", "name": "Scaled", "output": "signal"}])
    assert why["uses"] == [] and "has no output 'signal' (its outputs: value)" in why["refused"][0]["sentence"]


def test_another_members_indicator_is_not_this_members(store):
    why = du.resolve_for_script(OTHER, [{"alias": "avg", "name": "Slow average"}])
    assert why["uses"] == []
    assert why["refused"][0]["sentence"] == ("you have no saved indicator named 'Slow average' "
                                             "(you have no saved formula or JavaScript indicator yet)")


# ─── S2 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_an_unknown_name_is_refused_with_the_names_the_member_has(store):
    ud.save(USER, GAP, formula(GAP, "Gap from average", SMA5))
    why = pins([{"alias": "x", "name": "Slow avg"}])
    assert why == {"uses": [], "refused": [{"alias": "x", "name": "Slow avg", "sentence":
                   "you have no saved indicator named 'Slow avg' (your saved indicators: Gap from average, "
                   "Slow average)"}]}


def test_two_indicators_sharing_the_name_are_refused_until_one_is_renamed(store):
    ud.save(USER, GAP, formula(GAP, "slow average", SMA5))
    (r,) = pins([{"alias": "avg", "name": "Slow average"}])["refused"]
    assert r["sentence"] == "2 of your saved indicators are named 'Slow average'; rename one so the name says which is meant"
    assert pins([{"alias": "avg", "name": SLOW}])["uses"][0]["def_id"] == SLOW        # its id still says which


def test_a_saved_program_is_used_too_and_named_among_the_ones_a_member_has(store):
    ud.save(USER, PROG, program(source="indicator({ outputs: { gap: {}, avg: {} }, compute(bar) { return { gap: 1, avg: 1 } } })"))
    got = pins([{"alias": "p", "name": "Above my average"}])
    assert got["refused"] == [] and got["uses"][0]["output"] == "gap" and "source" in got["uses"][0]
    (r,) = pins([{"alias": "x", "name": "Nope"}])["refused"]
    assert r["sentence"].endswith("(your saved indicators: Above my average, Slow average)")


def test_one_refusal_copies_nothing_and_every_refusal_is_listed(store):
    got = pins([{"alias": "avg", "name": "Slow average"}, {"alias": "x", "name": "Nope"}, {"alias": "avg", "name": "Slow average"}])
    assert got["uses"] == []
    assert [r["alias"] for r in got["refused"]] == ["x", "avg"]
    assert got["refused"][1]["sentence"] == "uses names 'avg' twice; each name is read once"


def test_the_count_and_the_shape_of_what_is_asked(store):
    many = [{"alias": f"a{i}", "name": "Slow average"} for i in range(du.MAX_USES + 1)]
    assert pins(many) == {"uses": [], "refused": [{"alias": "", "name": "", "sentence":
                          f"a program uses at most {du.MAX_USES} saved indicators; this one declares {du.MAX_USES + 1}"}]}
    assert len(pins(many[:du.MAX_USES])["uses"]) == du.MAX_USES
    assert pins([{"alias": "a" * (du.MAX_ALIAS + 1), "name": "Slow average"}])["uses"] == []
    assert pins(["Slow average"])["uses"] == [] and pins([{"alias": "a"}])["uses"] == []
    assert pins(None) == {"uses": [], "refused": []} and pins([]) == {"uses": [], "refused": []}


# ─── S3 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("tree", [
    SMA3, CLOSE, {"type": "series", "name": "dayofweek"},
    {"type": "op", "name": "-", "args": [CLOSE, {"type": "offset", "value": 1, "args": [{"type": "series", "name": "high"}]}]},
], ids=["call", "price", "clock", "offset"])
def test_a_tree_of_the_charts_own_bars_reads_nothing_beyond_them(tree):
    assert du.beyond_bars(tree) is None


@pytest.mark.parametrize("tree,words", [
    ({"type": "tf_live", "value": "W", "args": [CLOSE]}, "the forming bar of a higher timeframe"),
    ({"type": "sym", "value": "SPY", "args": [{"type": "tf_merge", "value": "W", "args": [CLOSE]}]}, "the forming bar of a higher timeframe"),
    ({"type": "sym", "args": [CLOSE]}, "another symbol or a UCT data series"),
    ({"type": "op", "name": "/", "args": [CLOSE, {"type": "tf", "value": "Q", "args": [CLOSE]}]}, "a higher timeframe"),
    ({"type": "ltf", "value": "5", "args": [CLOSE]}, "a lower timeframe"),
    ({"type": "call", "name": "sma", "args": [{"type": "series", "name": "beta"}, {"type": "num", "value": 3}]},
     "beta, which is not one of the chart's own bar fields"),
    ({"type": "symtext", "value": "x"}, "something beyond the chart's own bars"),
], ids=["forming", "merge-inside-sym", "sym-unnamed", "tf-undeclarable", "ltf", "scalar", "other"])
def test_what_a_tree_reads_beyond_the_bars_is_said(tree, words):
    assert du.beyond_bars(tree) == words


def test_a_source_that_reads_a_forming_bar_is_refused_by_what_it_reads(store):
    rows = [{"def_id": GAP, "version": 2, "definition": formula(GAP, "Versus the week", FORMING_WEEK)}]
    got = du.resolve_for_script(USER, [{"alias": "rel", "name": "Versus the week"}], rows=rows)
    assert got["uses"] == []
    assert got["refused"][0]["sentence"] == (
        "Versus the week reads the forming bar of a higher timeframe; a program uses a saved formula that reads the "
        "chart's own bars, other symbols, UCT data and the last closed bar of a higher timeframe. Read that in the "
        "program itself and do the rest of the maths there")


# ─── S4 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def good_use(**over):
    return {"alias": "avg", "def_id": SLOW, "version": 1, "output": "value", "name": "Slow average",
            "tree_hash": ud.ast_hash(SMA3), "tree": copy.deepcopy(SMA3), **over}


def test_a_well_formed_copy_passes_the_stores_check_and_a_program_without_any_is_not_asked():
    du.check_script_uses(program([good_use()]))
    du.check_script_uses(program())
    sd.validate(program([good_use()]))


@pytest.mark.parametrize("uses,words", [
    ({"avg": 1}, "a list of at most 8"),
    ([good_use(alias=f"a{i}") for i in range(du.MAX_USES + 1)], "a list of at most 8"),
    (["avg"], "each entry is one pinned saved indicator"),
    ([good_use(), good_use()], "each entry has its own name"),
    ([good_use(alias="")], "each entry has its own name"),
    ([good_use(version=True)], "does not say which saved indicator, version and output"),
    ([good_use(def_id=None)], "does not say which saved indicator, version and output"),
    ([good_use(tree="sma")], "carries no formula tree"),
    ([good_use(tree={"type": "call", "name": "sma", "args": [CLOSE], "extra": 1})], "a tree the engine cannot run"),
    ([good_use(tree=SMA5)], "is not the one its pin names"),
    ([good_use(tree_hash="sha256:0")], "is not the one its pin names"),
], ids=["not-a-list", "too-many", "not-an-entry", "same-name", "no-name", "bool-version", "no-id", "no-tree",
        "not-canonical", "other-tree", "other-hash"])
def test_a_copy_that_is_not_what_its_pin_says_is_never_stored(uses, words):
    with pytest.raises(ValueError, match="compute.uses: ") as exc:
        sd.validate(program(uses))
    assert words in str(exc.value)


def test_the_store_takes_a_program_with_its_copies_and_refuses_a_forged_one(store):
    use = pins([{"alias": "avg", "name": "Slow average"}])["uses"][0]
    row = ud.save(USER, PROG, program([use]))
    assert ud.get(USER, PROG)["definition"]["compute"]["uses"] == [use]
    assert row["version"] == 1
    with pytest.raises(ValueError, match="is not the one its pin names"):
        ud.save(USER, "u_5100aa0000f1", program([dict(use, tree=SMA5)], def_id="u_5100aa0000f1"))


# ─── S5 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_handle_counts_the_copies_and_is_the_sources_own_without_any():
    plain = program()
    assert sd.handle(plain) == sd.HASH_PREFIX + hashlib.sha256(SOURCE.encode("utf-8")).hexdigest()
    assert sd.handle(program([])) == sd.handle(plain)
    three, five = program([good_use()]), program([good_use(tree=SMA5, tree_hash=ud.ast_hash(SMA5))])
    assert len({sd.handle(plain), sd.handle(three), sd.handle(five)}) == 3
    assert sd.handle(three) == sd.handle(program([good_use(version=9, name="Renamed")]))     # the maths, not the label


# ─── S6 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_programs_pin_is_told_and_updated_as_a_formulas_is(store):
    use = pins([{"alias": "avg", "name": "Slow average"}])["uses"][0]
    ud.save(USER, PROG, program([use]))
    row = ud.get(USER, PROG)
    assert du.uses_of(row["definition"]) == [{k: v for k, v in use.items() if k not in ("tree", "semantics")}]
    assert [s["state"] for s in du.status_for(USER, row)] == [du.STATE_CURRENT]
    with pytest.raises(du.UseRefused, match="nothing to update"):
        du.update(USER, PROG)

    ud.save(USER, SLOW, formula(SLOW, "Slow average", SMA5))                    # the member edits the source's maths
    (state,) = du.status_for(USER, ud.get(USER, PROG))
    assert state["state"] == du.STATE_CHANGED and state["offer_update"] is True
    assert "version 1 to 2" in state["sentence"]
    assert ud.get(USER, PROG)["definition"]["compute"]["uses"][0]["tree"] == SMA3          # still the pinned maths

    updated = du.update(USER, PROG)
    held = updated["definition"]["compute"]["uses"]
    assert held == [{"alias": "avg", "def_id": SLOW, "version": 2, "output": "value", "name": "Slow average",
                     "tree_hash": ud.ast_hash(SMA5), "tree": SMA5, "semantics": 2}]
    assert updated["version"] == 2 and updated["definition"]["compute"]["source"] == SOURCE
    assert [s["state"] for s in du.status_for(USER, updated)] == [du.STATE_CURRENT]


def test_a_formulas_pins_are_read_where_they_always_were():
    doc = formula(GAP, "Built on", SMA3)
    doc["meta"]["uses"] = [{"def_id": SLOW, "version": 1, "output": "value", "tree_hash": "h", "name": "Slow average"}]
    assert du.uses_of(doc) == doc["meta"]["uses"]
    assert du.script_uses_of(doc) == [] and du.uses_of(program()) == []


# ─── S7 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_alert_lane_computes_each_copy_with_the_formula_lanes_own_value_function():
    fns = aus._script_data_fns(PROG, program([good_use()]))
    assert list(fns) == [du.use_key("avg")] == ["use:avg"]
    cols = aus._script_data_supply(fns, BARS, "D", "AAPL")
    got = cols["use:avg"]
    assert len(got) == len(BARS) and got[0] is None and got[1] is None
    for i in (2, 9, 29):
        assert got[i] == pytest.approx(sma3_at(i))
    assert aus._script_data_fns(PROG, program()) == {}                         # CONTROL: none used, none handed


def test_a_copy_the_formula_lane_refuses_refuses_the_program_naming_the_indicator():
    spy = {"type": "sym", "value": "NOT A TICKER", "args": [CLOSE]}
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._script_data_fns(PROG, program([good_use(tree=spy, tree_hash=ud.ast_hash(spy))]))
    assert str(exc.value).startswith(f"{PROG!r} uses Slow average: ")


def test_a_server_run_reads_the_copys_own_numbers():
    pytest.importorskip("quickjs")
    fn = aus._make_script_value_fn(PROG, "avg", program([good_use()]))
    col = aus.call_series(fn.column, BARS, {}, tf="D", sym="AAPL")
    gap = aus.call_series(aus._make_script_value_fn(PROG, "gap", program([good_use()])).column, BARS, {}, tf="D", sym="AAPL")
    for i in (2, 9, 29):
        assert col[i] == pytest.approx(sma3_at(i))
        assert gap[i] == pytest.approx(BARS[i]["c"] - sma3_at(i))
    # CONTROL: the same program with no copy stored reads null on every bar
    bare = aus.call_series(aus._make_script_value_fn(PROG, "avg", program()).column, BARS, {}, tf="D", sym="AAPL")
    assert all(v is None or v != v for v in bare)


def test_the_route_answers_the_members_own_copies(store):
    from api.routers import user_definitions as router
    body = router._UsesResolveBody(uses=[{"alias": "avg", "name": "Slow average"}])
    got = router.resolve_program_uses(body, user={"id": USER})
    assert got["refused"] == [] and got["uses"][0]["tree"] == SMA3
    assert router.resolve_program_uses(router._UsesResolveBody(uses=[{"alias": "x", "name": "Nope"}]),
                                       user={"id": USER})["uses"] == []


# ─── S8 the list the Code tab shows: every saved indicator, usable or why not, from the check itself ─────────────────

def test_the_list_says_which_saved_indicators_a_program_can_use_and_why_not(store):
    ud.save(USER, GAP, formula(GAP, "Versus the week", FORMING_WEEK), repaint_acknowledged=True)
    ud.save(USER, PROG, program(source="indicator({ outputs: { gap: {}, avg: {} }, compute(bar) { return { gap: 1, avg: 1 } } })"))
    got = du.usable_for_script(USER)
    assert [(e["name"], e["usable"]) for e in got] == [("Above my average", True), ("Slow average", True), ("Versus the week", False)]
    by = {e["name"]: e for e in got}
    assert by["Slow average"] == {"def_id": SLOW, "name": "Slow average", "version": 1, "usable": True, "why": None,
                                  "output": "value", "outputs": ["value"]}
    assert (by["Above my average"]["output"], by["Above my average"]["outputs"]) == ("gap", ["gap", "avg"])
    assert "output" not in by["Versus the week"] and "outputs" not in by["Versus the week"]
    assert by["Above my average"]["usable"] is True and by["Above my average"]["why"] is None
    assert by["Versus the week"]["why"].startswith("Versus the week reads the forming bar of a higher timeframe; a program uses a saved formula")
    assert all("tree" not in e and "source" not in e for e in got)


def test_the_list_is_the_checks_own_answer_name_by_name(store):
    """ONE AUTHORITY: whatever the check answers for a name alone is what the list says of it."""
    ud.save(USER, GAP, formula(GAP, "slow average", SMA5))                  # now two share the name
    ud.save(USER, "u_5100aa000003", formula("u_5100aa000003", "Fast", SMA5))
    for entry in du.usable_for_script(USER):
        alone = du.resolve_for_script(USER, [{"alias": "a", "name": entry["name"]}])
        assert entry["usable"] is bool(alone["uses"]), entry
        assert entry["why"] == (alone["refused"][0]["sentence"] if alone["refused"] else None), entry
    by = {e["def_id"]: e for e in du.usable_for_script(USER)}
    assert by["u_5100aa000003"]["usable"] is True
    assert by[SLOW]["usable"] is False and "rename one" in by[SLOW]["why"] and "rename one" in by[GAP]["why"]


def test_the_list_is_the_members_own_and_empty_without_any(store):
    assert du.usable_for_script(OTHER) == []
    from api.routers import user_definitions as router
    assert router.usable_program_uses(user={"id": USER}) == {"indicators": du.usable_for_script(USER)}
    assert [e["name"] for e in router.usable_program_uses(user={"id": USER})["indicators"]] == ["Slow average"]


# ─── S9 a saved PROGRAM is used the same way: its text, its settings and one number output ─────────────────────────

BASE = "u_5100aa0000b0"
BASE_SOURCE = ("indicator({ name: 'Scaled close', inputs: { k: { type: 'int', default: 3 } }, "
               "outputs: { scaled: {}, mark: { type: 'marker' }, half: { type: 'histogram' } }, "
               "compute(bar) { return { scaled: bar.close * bar.input.k, mark: bar.close > bar.open, half: bar.close / 2 } } })")
BASE_PLOTS = [{"key": "scaled", "style": "line"}, {"key": "mark", "style": "markers", "marker": {"shape": "circle"}},
              {"key": "half", "style": "histogram"}, {"key": "half__color", "style": "line", "hidden": True}]
OVER = ("indicator({ name: 'Above my average', uses: { base: 'Scaled close' }, outputs: { gap: {}, avg: {} }, "
        "compute(bar) { const a = bar.use('base'); return { gap: a === null ? null : a - bar.close, avg: a } } })")


def base_program(source=BASE_SOURCE, *, k=3, plots=None, compute=None, inputs=None, name="Scaled close", def_id=BASE):
    return {"schemaVersion": 1, "id": def_id, "version": 1, "meta": {"name": name},
            "compute": {"kind": "script", "source": source, "data": [], **(compute or {})},
            "placement": {"target": "pane"},
            "inputs": inputs if inputs is not None else [{"key": "k", "type": "int", "default": k, "label": "K"}],
            "plots": plots or copy.deepcopy(BASE_PLOTS)}


def program_use(**over):
    use = {"alias": "base", "def_id": BASE, "version": 1, "output": "scaled", "name": "Scaled close",
           "source": BASE_SOURCE, "settings": {"k": 3}, **over}
    if "tree_hash" not in use:
        use["tree_hash"] = du.program_copy_hash(use["source"], use["output"], use["settings"])
    return use


def test_a_saved_program_is_copied_with_its_text_its_settings_and_its_first_number_output(store):
    ud.save(USER, BASE, base_program(k=4))
    got = pins([{"alias": "base", "name": "Scaled close"}])
    assert got["refused"] == []
    (use,) = got["uses"]
    assert use == {"alias": "base", "def_id": BASE, "version": 1, "output": "scaled", "name": "Scaled close",
                   "source": BASE_SOURCE, "settings": {"k": 4},
                   "tree_hash": du.program_copy_hash(BASE_SOURCE, "scaled", {"k": 4})}
    assert "tree" not in use and use["tree_hash"].startswith(sd.HASH_PREFIX)
    sd.validate(program([use], source=OVER))                                   # and the store takes it as handed


def test_an_output_of_a_program_is_asked_by_name_and_only_a_number_one(store):
    ud.save(USER, BASE, base_program())
    (use,) = pins([{"alias": "h", "name": "Scaled close", "output": "half"}])["uses"]
    assert use["output"] == "half" and use["tree_hash"] != du.program_copy_hash(BASE_SOURCE, "scaled", {"k": 3})
    (r,) = pins([{"alias": "m", "name": "Scaled close", "output": "mark"}])["refused"]
    assert r["sentence"] == "Scaled close's 'mark' is not a number on each bar (its number outputs: scaled, half)"
    (r,) = pins([{"alias": "m", "name": "Scaled close", "output": "nope"}])["refused"]
    assert r["sentence"] == "Scaled close's 'nope' is not one of its outputs (its number outputs: scaled, half)"
    (r,) = pins([{"alias": "c", "name": "Scaled close", "output": "half__color"}])["refused"]
    assert "is not a number on each bar" in r["sentence"]


def test_the_number_outputs_of_a_program_are_its_lines_steps_areas_histograms_and_dots():
    doc = {"plots": [{"key": "a", "style": "line"}, {"key": "b", "style": "stepline"}, {"key": "c", "style": "area"},
                     {"key": "d", "style": "histogram"}, {"key": "e", "style": "markers"},
                     {"key": "f", "style": "markers", "marker": {"shape": "arrowUp"}}, {"key": "g", "style": "candles"},
                     {"key": "g__open", "style": "line", "hidden": True}, {"key": "h", "style": "hlines"},
                     {"key": "i", "style": "line", "hidden": True}, {"style": "line"}, "x"]}
    assert du.number_outputs(doc) == ["a", "b", "c", "d", "e", "i"]
    assert du.number_outputs({}) == [] and du.number_outputs(None) == []


@pytest.mark.parametrize("over, said", [
    ({"plots": [{"key": "mark", "style": "markers", "marker": {"shape": "circle"}}]},
     "Scaled close has no output that is a number on each bar (a line, step, area, histogram or value), so there is "
     "nothing in it for another program to read"),
    ({"source": "   "}, "Scaled close holds no program text"),
])
def test_a_program_with_no_number_or_no_text_is_refused_by_what_it_is(over, said):
    row = {"def_id": BASE, "version": 2, "definition": base_program(**over)}
    with pytest.raises(du.UseRefused) as exc:
        du.copy_for_script(row, None)
    assert str(exc.value).startswith(said)


def test_a_program_that_uses_saved_indicators_itself_is_copied_with_them():
    row = {"def_id": BASE, "version": 1, "definition": base_program(compute={"uses": [good_use()]})}
    use = du.copy_for_script(row, None)
    assert use["uses"] == [good_use()]                                         # (S11 has the rest)


def test_a_pasted_pine_script_is_not_copied():
    doc = base_program()
    doc["compute"] = {"kind": "runtime", "source": "//@version=5\nindicator('x')\nplot(close)", "outputs": {"p": 0}}
    assert aus.is_runtime_document(doc)                                        # CONTROL: the lane reader sees Pine
    with pytest.raises(du.UseRefused) as exc:
        du.copy_for_script({"def_id": BASE, "version": 1, "definition": doc}, None)
    assert str(exc.value) == ("Scaled close is a pasted Pine script; a program can use a formula indicator or a "
                              "JavaScript indicator")


def test_the_stores_check_of_a_programs_copy_is_its_text_its_settings_and_their_hash():
    du.check_script_uses(program([program_use()], source=OVER))
    for bad, said in [
        (program_use(source="  ", tree_hash="js1:x"), "'base' carries no program text a copy can hold"),
        (program_use(source="x" * (sd.MAX_SOURCE_CHARS + 1), tree_hash="js1:x"), "'base' carries no program text a copy can hold"),
        (program_use(tree=copy.deepcopy(SMA3)), "'base' carries no program text a copy can hold"),
        (program_use(settings=[1], tree_hash="js1:x"), "'base' carries no settings a copy can hold"),
        (program_use(settings={"k": float("inf")}, tree_hash="js1:x"), "'base' carries no settings a copy can hold"),
        (program_use(settings={"k": {"a": 1}}, tree_hash="js1:x"), "'base' carries no settings a copy can hold"),
        (program_use(settings={"k": "x" * (du.MAX_SETTING_TEXT + 1)}, tree_hash="js1:x"), "'base' carries no settings a copy can hold"),
        (program_use(tree_hash=du.program_copy_hash(BASE_SOURCE, "scaled", {"k": 9})), "'base''s program is not the one its pin names"),
        (program_use(tree_hash=du.program_copy_hash(BASE_SOURCE, "half", {"k": 3})), "'base''s program is not the one its pin names"),
        (program_use(tree_hash=du.program_copy_hash(BASE_SOURCE + " ", "scaled", {"k": 3})), "'base''s program is not the one its pin names"),
    ]:
        with pytest.raises(ValueError) as exc:
            du.check_script_uses(program([bad], source=OVER))
        assert said in str(exc.value), (bad.get("settings"), str(exc.value))
    assert du.program_copy_hash(BASE_SOURCE, "scaled", {"k": 3, "on": True}) != du.program_copy_hash(BASE_SOURCE, "scaled", {"k": 3})


def test_a_pin_of_a_saved_program_is_told_and_updated_as_a_formulas_is(store):
    ud.save(USER, BASE, base_program())
    (use,) = pins([{"alias": "base", "name": "Scaled close"}])["uses"]
    ud.save(USER, PROG, program([use], source=OVER))
    row = ud.get(USER, PROG)
    (st,) = du.status_for(USER, row)
    assert st["state"] == du.STATE_CURRENT and st["sentence"] == "Uses Scaled close version 1, its newest."
    # the same text saved again under a new presentation: nothing to update
    ud.save(USER, BASE, base_program(plots=[dict(BASE_PLOTS[0], width=3)] + BASE_PLOTS[1:]), expected_version=1)
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_SAME_MATHS and st["offer_update"] is False
    # its SETTING moved: the copy still computes the old one, and the update takes the new
    ud.save(USER, BASE, base_program(k=7), expected_version=2)
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_CHANGED and st["offer_update"] is True and st["pinned"] == 1 and st["latest"] == 3
    after = du.update(USER, PROG)
    (now,) = after["definition"]["compute"]["uses"]
    assert now["settings"] == {"k": 7} and now["version"] == 3 and now["source"] == BASE_SOURCE
    assert now["tree_hash"] == du.program_copy_hash(BASE_SOURCE, "scaled", {"k": 7}) and now["alias"] == "base"
    (st,) = du.status_for(USER, after)
    assert st["state"] == du.STATE_CURRENT
    # and one it can no longer use says why, still computing the copy it holds
    ud.save(USER, BASE, base_program(plots=[BASE_PLOTS[1]]), expected_version=3)
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_SOURCE_UNUSABLE and "'scaled' is not one of its outputs" in st["sentence"]


def test_the_handle_of_a_program_counts_its_program_copies():
    one = sd.handle(program([program_use()], source=OVER))
    assert one != sd.handle(program([program_use(settings={"k": 4})], source=OVER))
    assert one != sd.handle(program([program_use(output="half")], source=OVER))
    assert one == sd.handle(program([program_use()], source=OVER))


def test_a_server_run_reads_the_used_programs_own_output_at_the_settings_it_was_saved_with():
    pytest.importorskip("quickjs")
    doc = program([program_use()], source=OVER)
    fns = aus._script_data_fns(PROG, doc)
    assert list(fns) == ["use:base"]
    col = aus._script_data_supply(fns, BARS, "D", "AAPL")["use:base"]
    assert len(col) == len(BARS)
    for i in (0, 9, 29):
        assert col[i] == pytest.approx(BARS[i]["c"] * 3)
    avg = aus.call_series(aus._make_script_value_fn(PROG, "avg", doc).column, BARS, {}, tf="D", sym="AAPL")
    gap = aus.call_series(aus._make_script_value_fn(PROG, "gap", doc).column, BARS, {}, tf="D", sym="AAPL")
    for i in (0, 9, 29):
        assert avg[i] == pytest.approx(BARS[i]["c"] * 3) and gap[i] == pytest.approx(BARS[i]["c"] * 2)
    # the SETTING in the copy is what the copy's run is handed, and the OUTPUT in it is the one read
    five = program([program_use(settings={"k": 5})], source=OVER)
    assert aus.call_series(aus._make_script_value_fn(PROG, "avg", five).column, BARS, {}, tf="D", sym="AAPL")[9] \
        == pytest.approx(BARS[9]["c"] * 5)
    half = program([program_use(output="half")], source=OVER)
    assert aus.call_series(aus._make_script_value_fn(PROG, "avg", half).column, BARS, {}, tf="D", sym="AAPL")[9] \
        == pytest.approx(BARS[9]["c"] / 2)


def test_a_used_program_that_stops_stops_the_program_that_uses_it():
    pytest.importorskip("quickjs")
    from api.services import script_server_lane as ssl
    broken = "indicator({ outputs: { scaled: {} }, compute(bar) { return { scaled: nope } } })"
    doc = program([program_use(source=broken, settings={})], source=OVER)
    with pytest.raises(ssl.ScriptRefused):
        aus.call_series(aus._make_script_value_fn(PROG, "avg", doc).column, BARS, {}, tf="D", sym="AAPL")



def test_a_caller_that_places_the_data_itself_still_gets_the_saved_indicators_the_program_uses():
    """A screen hands a program the UCT data it placed (``data=``). The saved indicators it uses are not in that."""
    pytest.importorskip("quickjs")
    for doc, want in ((program([good_use()]), sma3_at(9)), (program([program_use()], source=OVER), BARS[9]["c"] * 3)):
        column = aus._make_script_value_fn(PROG, "avg", doc).column
        assert column(BARS, None, "D", "AAPL", data={})[9] == pytest.approx(want)
        assert column(BARS, None, "D", "AAPL", data={"BREADTH:X": [1.0] * len(BARS)})[9] == pytest.approx(want)
    # CONTROL: what the caller placed is still what the run reads for a UCT data id
    assert aus._used_only({"use:avg": 1, "BREADTH:X": 2, "CBOE:VVIX": 3}) == {"use:avg": 1}


# ─── S10 a used PROGRAM may read other symbols, timeframes and UCT data: its copy carries them, its user lists them ───

READS = {"symbols": ["SPY", "QQQ"], "timeframes": ["W"], "data": ["CBOE:VVIX"]}
READER = ("indicator({ name: 'Scaled close', symbols: ['SPY', 'QQQ'], timeframes: ['W'], data: ['CBOE:VVIX'], "
          "outputs: { scaled: {} }, compute(bar) { return { scaled: bar.symbol('SPY', 'close') } } })")


def reading_use(**over):
    use = {"alias": "base", "def_id": BASE, "version": 1, "output": "scaled", "name": "Scaled close",
           "source": READER, "settings": {}, "reads": copy.deepcopy(READS), **over}
    if "tree_hash" not in use:
        use["tree_hash"] = du.program_copy_hash(use["source"], use["output"], use["settings"], use.get("reads"))
    return use


def listing(uses, **lists):
    doc = program(uses, source=OVER)
    doc["compute"].update(lists)
    return doc


def test_the_copy_of_a_program_carries_the_reads_its_text_declares(store):
    ud.save(USER, BASE, base_program(READER, compute=copy.deepcopy(READS), inputs=[], plots=[{"key": "scaled", "style": "line"}]))
    (use,) = pins([{"alias": "base", "name": "Scaled close"}])["uses"]
    assert use["reads"] == READS
    assert use["tree_hash"] == du.program_copy_hash(READER, "scaled", {}, READS)
    assert use["tree_hash"] != du.program_copy_hash(READER, "scaled", {})                # the reads are part of the copy
    # one read fewer is another copy; a program that reads nothing carries no list and hashes as it always did
    assert du.program_copy_hash(READER, "scaled", {}, {"symbols": ["SPY"]}) != use["tree_hash"]
    assert du.program_copy_hash(BASE_SOURCE, "scaled", {"k": 3}, None) == du.program_copy_hash(BASE_SOURCE, "scaled", {"k": 3}, {})
    ud.save(USER, BASE, base_program(), expected_version=1)
    (plain,) = pins([{"alias": "base", "name": "Scaled close"}])["uses"]
    assert "reads" not in plain
    assert du.reads_of({"symbols": ["SPY", " ", 7], "timeframes": [], "data": "x"}) == {"symbols": ["SPY"]}
    assert du.reads_of(None) == {}


def test_a_declaration_no_lane_can_supply_is_said_when_the_copy_is_asked_for():
    for compute, said in (({"symbols": ["NOT A TICKER"]}, "Scaled close cannot be read here: NOT A TICKER is a spelling the bar store cannot hold"),
                          ({"data": ["NOPE:X"]}, "Scaled close cannot be read here: NOPE:X is not a data source UCT serves"),
                          ({"timeframes": ["7"]}, "Scaled close cannot be read here: 7 is not a timeframe a JavaScript indicator reads"),
                          ({"symbols": [f"S{chr(65 + i // 26)}{chr(65 + i % 26)}" for i in range(du.MAX_COPY_READS + 1)]},
                           "Scaled close declares more reads than a copy can hold (at most 64 of a kind)")):
        with pytest.raises(du.UseRefused) as exc:
            du.copy_for_script({"def_id": BASE, "version": 1, "definition": base_program(compute=compute)}, None)
        assert str(exc.value).startswith(said), str(exc.value)


def test_the_store_takes_a_copy_that_reads_only_when_the_program_lists_what_it_reads():
    du.check_script_uses(listing([reading_use()], symbols=["AAPL", "spy", "QQQ"], timeframes=["W", "M"], data=["CBOE:VVIX"]))
    sd.validate(listing([reading_use()], symbols=["SPY", "QQQ"], timeframes=["W"], data=["CBOE:VVIX"]))
    for lists, missing in (({}, "SPY, QQQ, W, CBOE:VVIX"),
                           ({"symbols": ["SPY"], "timeframes": ["W"], "data": ["CBOE:VVIX"]}, "QQQ"),
                           ({"symbols": ["SPY", "QQQ"], "data": ["CBOE:VVIX"]}, "W"),
                           ({"symbols": ["SPY", "QQQ"], "timeframes": ["W"], "data": []}, "CBOE:VVIX")):
        with pytest.raises(ValueError) as exc:
            du.check_script_uses(listing([reading_use()], **lists))
        assert str(exc.value) == (f"compute.uses: 'base' reads {missing}, which this program's own symbols, timeframes or "
                                  "data lists do not hold; check the program again so what it uses is listed")
    whole = {"symbols": ["SPY", "QQQ"], "timeframes": ["W"], "data": ["CBOE:VVIX"]}
    for bad, said in (
        (reading_use(reads={}, tree_hash="js1:x"), "'base' carries no list of reads a copy can hold"),
        (reading_use(reads=["SPY"], tree_hash="js1:x"), "'base' carries no list of reads a copy can hold"),
        (reading_use(reads={"symbols": []}, tree_hash="js1:x"), "'base' carries no list of reads a copy can hold"),
        (reading_use(reads={"symbols": ["SPY"], "other": ["x"]}, tree_hash="js1:x"), "'base' carries no list of reads a copy can hold"),
        (reading_use(reads={"symbols": ["SPY", 7]}, tree_hash="js1:x"), "'base' carries no list of reads a copy can hold"),
        (reading_use(reads={"symbols": ["S"] * (du.MAX_COPY_READS + 1)}, tree_hash="js1:x"), "'base' carries no list of reads a copy can hold"),
        # the reads are hashed: a copy handed with other reads than its pin names is not the pinned program
        (reading_use(reads={"symbols": ["SPY"]}, tree_hash=du.program_copy_hash(READER, "scaled", {}, READS)), "'s program is not the one its pin names"),
        (reading_use(tree_hash=du.program_copy_hash(READER, "scaled", {})), "'s program is not the one its pin names"),
    ):
        with pytest.raises(ValueError) as exc:
            du.check_script_uses(listing([bad], **whole))
        assert said in str(exc.value), str(exc.value)


def test_a_server_run_gives_the_copy_its_own_reads(monkeypatch):
    built = []
    real = aus._make_script_value_fn

    def spy(def_id, plot_key, definition):
        built.append((def_id, plot_key, copy.deepcopy(definition)))
        return real(def_id, plot_key, {**definition, "compute": {k: v for k, v in definition["compute"].items()
                                                              if k not in du.READ_KINDS or k == "data" and not v} | {"data": []}})
    monkeypatch.setattr(aus, "_make_script_value_fn", spy)
    fns = aus._script_data_fns(PROG, listing([reading_use()], **READS))
    assert "use:base" in fns
    ((def_id, plot_key, copied),) = [b for b in built if b[0].endswith("[use:base]")]
    assert plot_key == "scaled" and copied["compute"]["source"] == READER
    assert {k: copied["compute"].get(k) for k in du.READ_KINDS} == READS
    # CONTROL: a copy that reads nothing is a document that declares nothing
    built.clear()
    aus._script_data_fns(PROG, program([program_use()], source=OVER))
    ((_, _, bare),) = built
    assert bare["compute"]["data"] == [] and "symbols" not in bare["compute"] and "timeframes" not in bare["compute"]


def test_the_update_lists_what_the_new_copy_reads_in_the_programs_own_lists(store):
    ud.save(USER, BASE, base_program())
    (use,) = pins([{"alias": "base", "name": "Scaled close"}])["uses"]
    doc = program([use], source=OVER)
    doc["compute"]["symbols"] = ["AAPL", "qqq"]                                 # what the program reads itself
    ud.save(USER, PROG, doc)
    ud.save(USER, BASE, base_program(READER, compute=copy.deepcopy(READS), inputs=[], plots=[{"key": "scaled", "style": "line"}]),
            expected_version=1)
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_CHANGED
    after = du.update(USER, PROG)["definition"]["compute"]
    assert after["uses"][0]["reads"] == READS
    assert after["symbols"] == ["AAPL", "qqq", "SPY"]                           # added once, the member's own kept as written
    assert after["timeframes"] == ["W"] and after["data"] == ["CBOE:VVIX"]
    sd.validate(ud.get(USER, PROG)["definition"])                              # and the store's check agrees


# ─── S11 a used PROGRAM may itself use saved indicators: its copy carries the copies it was saved with ────────────

MID = "u_5100aa0000c0"
TOP = ("indicator({ name: 'Top', uses: { mid: 'Above my average' }, outputs: { got: {} }, "
       "compute(bar) { return { got: bar.use('mid') } } })")


def mid_use(nested=None, **over):
    """The copy of 'Above my average' (``SOURCE``: gap = close - its own copy of Slow average), copies included."""
    use = {"alias": "mid", "def_id": MID, "version": 1, "output": "gap", "name": "Above my average",
           "source": SOURCE, "settings": {}, "uses": [good_use()] if nested is None else nested, **over}
    if "tree_hash" not in use:
        use["tree_hash"] = du.program_copy_hash(use["source"], use["output"], use["settings"], use.get("reads"), use.get("uses"))
    return use


def top(uses):
    doc = program(uses, source=TOP)
    doc["plots"] = [{"key": "got", "style": "line"}]
    return doc


def test_the_copy_of_a_program_carries_the_copies_it_was_saved_with():
    row = {"def_id": MID, "version": 4, "definition": program([good_use()], def_id=MID)}
    use = du.copy_for_script(row, None)
    assert use["uses"] == [good_use()] and use["source"] == SOURCE and use["output"] == "gap" and use["version"] == 4
    assert use["tree_hash"] == du.program_copy_hash(SOURCE, "gap", {}, None, [good_use()])
    # the copies are part of what it computes: another tree inside is another copy, and so is none
    five = good_use(tree=copy.deepcopy(SMA5), tree_hash=ud.ast_hash(SMA5))
    assert du.program_copy_hash(SOURCE, "gap", {}, None, [five]) != use["tree_hash"]
    assert du.program_copy_hash(SOURCE, "gap", {}, None, None) != use["tree_hash"]
    assert du.program_copy_hash(SOURCE, "gap", {}, None, [good_use(alias="other")]) != use["tree_hash"]
    assert du.program_copy_hash(SOURCE, "gap", {}) == du.program_copy_hash(SOURCE, "gap", {}, None, [])
    # the copy is its own: changing it does not reach the saved document
    use["uses"][0]["tree"]["name"] = "ema"
    assert row["definition"]["compute"]["uses"][0]["tree"]["name"] == "sma"
    # CONTROL: a program that uses none carries no list
    assert "uses" not in du.copy_for_script({"def_id": BASE, "version": 1, "definition": base_program()}, None)


def test_saved_indicators_are_used_three_layers_deep_and_the_fourth_is_said():
    assert du.copies_depth(None) == 0 and du.copies_depth([]) == 0 and du.copies_depth([good_use()]) == 1
    one = du.copy_for_script({"def_id": MID, "version": 1, "definition": program([good_use()], def_id=MID)}, None)
    two = du.copy_for_script({"def_id": MID, "version": 2, "definition": program([{**one, "alias": "avg"}], def_id=MID)}, None)
    assert du.copies_depth([one]) == 2 and du.copies_depth([two]) == 3
    du.check_script_uses(top([{**two, "alias": "mid"}]))                       # three layers: taken
    with pytest.raises(du.UseRefused) as exc:
        du.copy_for_script({"def_id": MID, "version": 3, "definition": program([{**two, "alias": "avg"}], def_id=MID)}, None)
    assert str(exc.value) == ("Above my average already uses saved indicators 3 layers deep (Above my average), and a "
                              "program reads saved indicators at most 3 layers deep; use Above my average in this "
                              "program directly")
    # and a list that is not copies is never taken as "uses none"
    for held in ("x", [{"alias": "a"}], [good_use(), 7]):
        with pytest.raises(du.UseRefused) as exc:
            du.copy_for_script({"def_id": BASE, "version": 1, "definition": base_program(compute={"uses": held})}, None)
        assert str(exc.value) == "Scaled close holds a list of used indicators a copy cannot take; save Scaled close again"


def test_the_stores_check_reaches_the_copies_inside_a_copy():
    du.check_script_uses(top([mid_use()]))
    sd.validate(top([mid_use()]))
    reading = reading_use(alias="r")
    du.check_script_uses(listing([mid_use([good_use(), reading], reads=copy.deepcopy(READS))], **READS))
    deep = mid_use([{**mid_use([{**mid_use([{**mid_use(), "alias": "avg"}]), "alias": "avg"}]), "alias": "avg"}])
    for bad, said in (
        # a forged tree inside: the inner pin no longer names it
        (mid_use([good_use(tree=copy.deepcopy(SMA5))]), "'mid > avg''s tree is not the one its pin names"),
        # an inner copy swapped whole (its own hash right): the OUTER pin no longer names what it computes
        (mid_use(tree_hash=du.program_copy_hash(SOURCE, "gap", {}, None,
                                                [good_use(tree=copy.deepcopy(SMA5), tree_hash=ud.ast_hash(SMA5))])),
         "'mid''s program is not the one its pin names"),
        (mid_use(tree_hash=du.program_copy_hash(SOURCE, "gap", {})), "'mid''s program is not the one its pin names"),
        (mid_use([], tree_hash="js1:x"), "mid > a list of at most 8 saved indicators"),
        (mid_use("x", tree_hash="js1:x"), "mid > a list of at most 8 saved indicators"),
        (mid_use([good_use(), good_use()], tree_hash="js1:x"), "mid > each entry has its own name"),
        (mid_use([7], tree_hash="js1:x"), "mid > each entry is one pinned saved indicator"),
        (deep, "saved indicators are used at most 3 layers deep"),
        ({**good_use(alias="mid"), "uses": [good_use()]}, "'mid' carries a list of used indicators a formula's copy cannot hold"),
        # a copy inside reads what the copy holding it does not list: nothing would be fetched for it
        (mid_use([good_use(), reading], tree_hash="js1:x"), "'mid > r' reads SPY, QQQ, W, CBOE:VVIX, which"),
        (mid_use([good_use(), reading], reads={"symbols": ["SPY"], "timeframes": ["W"], "data": ["CBOE:VVIX"]}, tree_hash="js1:x"),
         "'mid > r' reads QQQ, which"),
    ):
        with pytest.raises(ValueError) as exc:
            du.check_script_uses(listing([bad], **READS))
        assert said.replace("''", "'") in str(exc.value).replace('"', "'").replace("''", "'"), str(exc.value)


def test_a_server_run_computes_the_layers_from_the_inside_out():
    pytest.importorskip("quickjs")
    doc = top([mid_use()])
    got = aus.call_series(aus._make_script_value_fn(PROG, "got", doc).column, BARS, {}, tf="D", sym="AAPL")
    assert got[0] is None or got[0] != got[0]                                  # no average yet: no value
    for i in (2, 9, 29):
        assert got[i] == pytest.approx(BARS[i]["c"] - sma3_at(i))
    # the copy INSIDE is what the middle one computes from: another tree there is another number here
    five = top([mid_use([good_use(tree=copy.deepcopy(SMA5), tree_hash=ud.ast_hash(SMA5))])])
    got5 = aus.call_series(aus._make_script_value_fn(PROG, "got", five).column, BARS, {}, tf="D", sym="AAPL")
    assert got5[9] == pytest.approx(BARS[9]["c"] - sum(BARS[i]["c"] for i in range(5, 10)) / 5)
    # three layers: a program over the top one
    over = ("indicator({ name: 'Over top', uses: { t: 'Top' }, outputs: { got: {} }, "
            "compute(bar) { const v = bar.use('t'); return { got: v === null ? null : v * 2 } } })")
    t = {"alias": "t", "def_id": PROG, "version": 1, "output": "got", "name": "Top", "source": TOP, "settings": {},
         "uses": [mid_use()]}
    t["tree_hash"] = du.program_copy_hash(TOP, "got", {}, None, t["uses"])
    three = program([t], source=over, def_id="u_5100aa0000d0")
    three["plots"] = [{"key": "got", "style": "line"}]
    du.check_script_uses(three)
    got3 = aus.call_series(aus._make_script_value_fn("u_5100aa0000d0", "got", three).column, BARS, {}, tf="D", sym="AAPL")
    assert got3[9] == pytest.approx((BARS[9]["c"] - sma3_at(9)) * 2)
    # a copy inside that the formula lane refuses refuses the whole, naming each layer
    spy = {"type": "sym", "value": "NOT A TICKER", "args": [CLOSE]}
    bad = top([mid_use([good_use(tree=spy, tree_hash=ud.ast_hash(spy))])])
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._make_script_value_fn(PROG, "got", bad)
    assert str(exc.value).startswith(f"{PROG!r} uses Above my average: '{PROG}[use:mid]' uses Slow average: ")


def test_a_pin_of_a_layered_program_is_told_and_updated_with_its_copies(store):
    (slow,) = pins([{"alias": "avg", "name": "Slow average"}])["uses"]
    ud.save(USER, MID, program([slow], def_id=MID))
    (use,) = pins([{"alias": "mid", "name": "Above my average"}])["uses"]
    assert use["uses"] == [slow] and use["output"] == "gap"
    ud.save(USER, PROG, {**top([use]), "meta": {"name": "Top"}})
    row = ud.get(USER, PROG)
    (st,) = du.status_for(USER, row)
    assert st["state"] == du.STATE_CURRENT
    # what the member is told of a pin never carries a copy (text, tree or the copies inside)
    (told,) = du.uses_of(row["definition"])
    assert set(told) == {"alias", "def_id", "version", "output", "name", "tree_hash"}
    # the SOURCE OF THE INNER COPY changes: the middle program still computes its own pinned copy, so the top is current
    ud.save(USER, SLOW, formula(SLOW, "Slow average", SMA5), expected_version=1)
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_CURRENT
    # the middle program takes the new one: now the top's copy is behind, and its update carries the new inner copy
    du.update(USER, MID)
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_CHANGED and st["offer_update"] is True
    (now,) = du.update(USER, PROG)["definition"]["compute"]["uses"]
    assert now["uses"][0]["tree"] == SMA5 and now["uses"][0]["version"] == 2 and now["version"] == 2
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_CURRENT


# ─── S12 a used PROGRAM whose symbol or timeframe is a SETTING is read at the choice it is saved with ───────────

RATIO = [{"key": "ratio", "style": "line"}]


def bench_text(default="SPY"):
    return ("indicator({ name: 'Against a benchmark', inputs: { bench: { type: 'symbol', default: '%s' } }, "
            "outputs: { ratio: {} }, compute(bar) { const s = bar.symbol(bar.input.bench, 'close'); "
            "return { ratio: s === null ? null : bar.close / s } } })" % default)


BENCH = bench_text()


def bench(default="SPY", *, compute=None):
    """A saved program whose symbol is a SETTING, as the editor stores it: the setting with its default, and the
    symbol that default names among the document's symbols (the text declares it, `prelude.js::__inputSymbols`)."""
    return base_program(bench_text(default), plots=RATIO, name="Against a benchmark",
                        inputs=[{"key": "bench", "type": "string", "default": default, "case": "upper", "scriptRead": "symbol"}],
                        compute=compute if compute is not None else ({"symbols": [default]} if default else {}))


def test_a_symbol_or_timeframe_setting_is_copied_as_a_read_at_its_saved_choice():
    use = du.copy_for_script({"def_id": BASE, "version": 1, "definition": bench()}, None)
    assert use["reads"] == {"symbols": ["SPY"]} and use["settings"] == {"bench": "SPY"} and use["output"] == "ratio"
    assert use["tree_hash"] == du.program_copy_hash(BENCH, "ratio", {"bench": "SPY"}, {"symbols": ["SPY"]})
    # another saved choice is another copy: its read and the setting its run is handed move together
    other = du.copy_for_script({"def_id": BASE, "version": 2, "definition": bench("IWM")}, None)
    assert other["reads"] == {"symbols": ["IWM"]} and other["settings"] == {"bench": "IWM"}
    assert other["tree_hash"] != use["tree_hash"] and other["source"] == bench_text("IWM")
    # beside what else the text declares, each name once
    both = du.copy_for_script({"def_id": BASE, "version": 1, "definition": bench(compute={"symbols": ["QQQ", "SPY"]})}, None)
    assert both["reads"] == {"symbols": ["QQQ", "SPY"]}
    # ⭐ and a document whose lists do NOT hold the saved choice (an older one) still reads it: the reads are those of
    # the document as its own run makes it at its saved settings, a timeframe setting the same way
    old = du.copy_for_script({"def_id": BASE, "version": 1, "definition": bench(compute={})}, None)
    assert old["reads"] == {"symbols": ["SPY"]}
    weekly = base_program(inputs=[{"key": "k", "type": "int", "default": 3},
                                  {"key": "t", "type": "string", "default": "W", "scriptRead": "timeframe"}],
                          compute={"symbols": ["SPY"]})
    tf = du.copy_for_script({"def_id": BASE, "version": 1, "definition": weekly}, None)
    assert tf["reads"] == {"symbols": ["SPY"], "timeframes": ["W"]} and tf["settings"] == {"k": 3, "t": "W"}
    # a setting not set yet reads nothing, and the copy carries no list
    unset = du.copy_for_script({"def_id": BASE, "version": 1, "definition": bench("")}, None)
    assert "reads" not in unset and unset["settings"] == {"bench": ""}
    # and the store takes the copy when the program lists the read (the one rule for every copy that reads)
    du.check_script_uses(listing([{**use, "alias": "base"}], symbols=["SPY"]))
    with pytest.raises(ValueError) as exc:
        du.check_script_uses(listing([{**use, "alias": "base"}]))
    assert "'base' reads SPY, which" in str(exc.value)


def test_a_saved_choice_no_lane_can_supply_is_said_when_the_copy_is_asked_for():
    with pytest.raises(du.UseRefused) as exc:
        du.copy_for_script({"def_id": BASE, "version": 1, "definition": bench("NOT A TICKER")}, None)
    assert str(exc.value).startswith("Against a benchmark cannot be read here: NOT A TICKER is a spelling the bar store "
                                     "cannot hold")
    # also where only the SETTING names it (the document's own lists hold nothing): the choice is what is judged
    with pytest.raises(du.UseRefused) as exc:
        du.copy_for_script({"def_id": BASE, "version": 1, "definition": bench("NOT A TICKER", compute={})}, None)
    assert "NOT A TICKER is a spelling the bar store cannot hold" in str(exc.value)


def test_a_server_run_hands_the_copy_its_saved_choice_and_the_read_it_names(monkeypatch):
    use = {**du.copy_for_script({"def_id": BASE, "version": 1, "definition": bench()}, None), "alias": "base"}
    built = []
    real = aus._make_script_value_fn

    def spy(def_id, plot_key, definition):
        built.append(copy.deepcopy(definition))
        return real(def_id, plot_key, {**definition, "compute": {**{k: v for k, v in definition["compute"].items()
                                                                  if k not in du.READ_KINDS}, "data": []}})
    monkeypatch.setattr(aus, "_make_script_value_fn", spy)
    aus._script_data_fns(PROG, listing([use], symbols=["SPY"]))
    (copied,) = built
    assert copied["compute"]["symbols"] == ["SPY"] and copied["compute"]["source"] == BENCH
    assert copied["inputs"] == [{"key": "bench", "default": "SPY"}]
    # the run is handed the saved choice, and the document it runs as lists that symbol: one and the same read
    assert aus.script_inputs_for(copied, None) == {"bench": "SPY"}
    from api.services import script_server_lane as ssl
    assert list(ssl.script_reads(copied)[0]) == ["SPY"] and ssl.read_refusal(copied) is None


def test_a_new_saved_choice_reaches_the_program_through_its_update(store):
    ud.save(USER, BASE, bench())
    (use,) = pins([{"alias": "base", "name": "Against a benchmark"}])["uses"]
    doc = program([use], source=OVER)
    doc["compute"]["symbols"] = ["SPY"]
    ud.save(USER, PROG, doc)
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_CURRENT
    ud.save(USER, BASE, bench("IWM"), expected_version=1)
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_CHANGED and st["offer_update"] is True
    after = du.update(USER, PROG)["definition"]["compute"]
    assert after["uses"][0]["settings"] == {"bench": "IWM"} and after["uses"][0]["reads"] == {"symbols": ["IWM"]}
    assert after["uses"][0]["source"] == bench_text("IWM")
    assert after["symbols"] == ["SPY", "IWM"]                               # listed, so it is fetched


def test_an_indicator_cannot_use_its_own_saved_version(store):
    ud.save(USER, BASE, base_program())
    (use,) = pins([{"alias": "base", "name": "Scaled close"}])["uses"]
    du.check_script_uses(program([use], source=OVER))                           # CONTROL: another indicator's copy
    mine = program([use], source=OVER, def_id=BASE)                             # the same copy in ITS OWN document
    with pytest.raises(ValueError) as exc:
        du.check_script_uses(mine)
    assert str(exc.value) == ("compute.uses: 'base' is this indicator itself; an indicator cannot use its own saved "
                              "version. Take that name out of uses, or save the part you want to reuse as its own "
                              "indicator")
    with pytest.raises(ValueError):
        ud.save(USER, BASE, mine, expected_version=1)                          # and the store never takes it
    # a copy INSIDE another may be an earlier version of this one: a snapshot, held by the depth limit
    du.check_script_uses(top([mid_use([good_use(def_id=PROG)])]))


# ─── S13 a used FORMULA may read other symbols on the chart's timeframe: its copy lists them ───────────────────────

REL = "u_5100aa0000e0"
OVER_REL = ("indicator({ name: 'Above my average', uses: { rel: 'Versus SPY' }, outputs: { gap: {}, avg: {} }, "
            "compute(bar) { const r = bar.use('rel'); return { gap: r === null ? null : r * 100, avg: r } } })")


def rel_use(tree=None, **over):
    tree = copy.deepcopy(VERSUS_SPY if tree is None else tree)
    return {"alias": "rel", "def_id": REL, "version": 1, "output": "value", "name": "Versus SPY",
            "tree_hash": ud.ast_hash(tree), "tree": tree, "reads": {"symbols": ["SPY"]}, **over}


def test_a_formula_that_reads_another_symbol_is_copied_with_the_symbols_it_reads(store):
    ud.save(USER, REL, formula(REL, "Versus SPY", VERSUS_SPY))
    (use,) = pins([{"alias": "rel", "name": "Versus SPY"}])["uses"]
    assert use == {"alias": "rel", "def_id": REL, "version": 1, "output": "value", "name": "Versus SPY",
                   "tree_hash": ud.ast_hash(VERSUS_SPY), "tree": VERSUS_SPY, "reads": {"symbols": ["SPY"]}, "semantics": 2}
    assert use == rel_use(semantics=2)
    by = {e["name"]: e for e in du.usable_for_script(USER)}
    assert by["Versus SPY"]["usable"] is True and by["Versus SPY"]["why"] is None
    # each symbol once, upper-cased (the formula lane upper-cases a sym before it looks its bars up), sorted
    two = {"type": "op", "name": "-", "args": [{"type": "sym", "value": "qqq", "args": [CLOSE]}, {"type": "op", "name": "+", "args": [
        {"type": "sym", "value": "SPY", "args": [CLOSE]}, {"type": "sym", "value": " QQQ ", "args": [{"type": "series", "name": "high"}]}]}]}
    assert du.tree_reads(two) == {"symbols": ["QQQ", "SPY"]} and du.beyond_bars(two) is None
    # CONTROL: a tree of the chart's own bars lists none, and its copy carries no reads at all
    assert du.tree_reads(SMA3) == {}
    assert "reads" not in pins([{"alias": "avg", "name": "Slow average"}])["uses"][0]


def test_a_symbol_no_lane_can_supply_and_too_many_symbols_are_said_when_the_copy_is_asked_for():
    def asked(tree):
        with pytest.raises(du.UseRefused) as exc:
            du.copy_for_script({"def_id": REL, "version": 1, "definition": formula(REL, "Versus", tree)}, None)
        return str(exc.value)
    from api.services import data_registry
    ambiguous = data_registry.cross_context()["ambiguousBare"][0]
    said = asked({"type": "sym", "value": ambiguous, "args": [CLOSE]})
    assert said.startswith(f"Versus reads {ambiguous}, which cannot be read as another symbol (")
    most = int(data_registry.cross_context()["maxOtherSymbols"])
    names = [f"A{chr(65 + i // 26)}{chr(65 + i % 26)}" for i in range(most + 1)]
    many = {"type": "op", "name": "+", "args": [{"type": "sym", "value": n, "args": [CLOSE]} for n in names[:2]]}
    for n in names[2:]:
        many = {"type": "op", "name": "+", "args": [many, {"type": "sym", "value": n, "args": [CLOSE]}]}
    assert asked(many).startswith(f"Versus reads {most + 1} other symbols ({', '.join(names)}), and one indicator may read at most {most}")


def test_the_store_takes_a_formulas_copy_only_with_the_symbols_its_tree_reads_and_the_program_listing_them():
    du.check_script_uses(listing([rel_use()], symbols=["SPY"]))
    du.check_script_uses(listing([rel_use()], symbols=["AAPL", "spy"]))                 # whatever its case, among others
    sd.validate(listing([rel_use()], symbols=["SPY"]))
    for doc, words in [
        (listing([rel_use()]), "'rel' reads SPY, which this program's own symbols, timeframes or data lists do not hold"),
        (listing([rel_use()], symbols=["QQQ"]), "'rel' reads SPY, which this program's own symbols"),
        (listing([rel_use(reads=None)], symbols=["SPY"]), "'rel' does not list what its formula reads (SPY)"),
        (listing([{k: v for k, v in rel_use().items() if k != "reads"}], symbols=["SPY"]), "does not list what its formula reads (SPY)"),
        (listing([rel_use(reads={"symbols": ["SPY", "QQQ"]})], symbols=["SPY", "QQQ"]), "does not list what its formula reads (SPY)"),
        (listing([rel_use(reads={"symbols": ["SPY"], "timeframes": ["W"]})], symbols=["SPY"], timeframes=["W"]), "does not list what its formula reads (SPY)"),
        (listing([good_use(reads={"symbols": ["SPY"]})], symbols=["SPY"]), "'avg' does not list what its formula reads (none)"),
    ]:
        with pytest.raises(ValueError) as exc:
            du.check_script_uses(doc)
        assert words in str(exc.value), (words, str(exc.value))
    # a formula's copy INSIDE a program's copy: its symbols are held by the reads of the copy that holds it
    held = mid_use([rel_use()], reads={"symbols": ["SPY"]})
    held["tree_hash"] = du.program_copy_hash(held["source"], held["output"], held["settings"], held["reads"], held["uses"])
    doc = top([held])
    doc["compute"]["symbols"] = ["SPY"]
    du.check_script_uses(doc)
    bare = mid_use([rel_use()])
    with pytest.raises(ValueError) as exc:
        du.check_script_uses(top([bare]))
    assert "compute.uses: 'mid > rel' reads SPY, which this program's own symbols" in str(exc.value)


def test_a_server_run_gives_a_formulas_copy_the_other_symbols_bars(monkeypatch):
    pytest.importorskip("quickjs")
    spy_bars = [{**b, "c": 50.0 + i, "o": 50.0 + i, "h": 51.0 + i, "l": 49.0 + i} for i, b in enumerate(BARS)]
    asked = []

    def bars_of(ticker, tf, want=None, *a, **k):
        asked.append(ticker)
        return spy_bars if str(ticker).upper() == "SPY" else None
    monkeypatch.setattr(aus, "_symbol_bars", bars_of)
    doc = listing([rel_use()], symbols=["SPY"])
    doc["compute"]["source"] = OVER_REL
    avg = aus.call_series(aus._make_script_value_fn(PROG, "avg", doc).column, BARS, {}, tf="D", sym="AAPL")
    gap = aus.call_series(aus._make_script_value_fn(PROG, "gap", doc).column, BARS, {}, tf="D", sym="AAPL")
    assert "SPY" in asked
    for i in (0, 9, 29):
        assert avg[i] == pytest.approx(BARS[i]["c"] / spy_bars[i]["c"])
        assert gap[i] == pytest.approx(100 * BARS[i]["c"] / spy_bars[i]["c"])
    # and it is the saved formula's own column, bar for bar
    own = aus.call_series(aus._make_value_fn(REL, "value", formula(REL, "Versus SPY", VERSUS_SPY)).column, BARS, {}, tf="D", sym="AAPL")
    assert [None if v is None or v != v else round(v, 9) for v in own] == [None if v is None or v != v else round(v, 9) for v in avg]


def test_a_new_version_that_reads_another_symbol_reaches_the_program_through_its_update(store):
    ud.save(USER, REL, formula(REL, "Versus SPY", copy.deepcopy(SMA3)))
    (use,) = pins([{"alias": "rel", "name": "Versus SPY"}])["uses"]
    assert "reads" not in use
    doc = program([use], source=OVER_REL)
    doc["compute"]["symbols"] = ["AAPL"]
    ud.save(USER, PROG, doc)
    ud.save(USER, REL, formula(REL, "Versus SPY", VERSUS_SPY), expected_version=1)
    (st,) = du.status_for(USER, ud.get(USER, PROG))
    assert st["state"] == du.STATE_CHANGED and st["offer_update"] is True
    after = du.update(USER, PROG)["definition"]["compute"]
    assert after["uses"][0]["reads"] == {"symbols": ["SPY"]} and after["uses"][0]["tree"] == VERSUS_SPY
    assert after["symbols"] == ["AAPL", "SPY"]                              # listed, so it is fetched
    sd.validate(ud.get(USER, PROG)["definition"])


# ─── S13b (2026-12-30) UCT data and the last closed bar of a higher timeframe are carried the same way ────────────

ALL_THREE = {"type": "op", "name": "+", "args": [VERSUS_SPY, {"type": "op", "name": "+", "args": [
    {"type": "sym", "value": "cboe:vvix", "args": [CLOSE]},
    {"type": "sym", "value": "QQQ", "args": [{"type": "tf", "value": "W", "args": [{"type": "tf", "value": "M", "args": [CLOSE]}]}]}]}]}


def _wide_use(tree, **reads):
    return rel_use(tree, name="Wide", reads=reads)


def test_a_formula_that_reads_uct_data_and_a_higher_timeframe_is_copied_with_what_it_reads(store):
    assert du.tree_reads(ALL_THREE) == {"symbols": ["QQQ", "SPY"], "timeframes": ["M", "W"], "data": ["CBOE:VVIX"]}
    ud.save(USER, REL, formula(REL, "Versus volatility", VERSUS_VVIX))
    ud.save(USER, GAP, formula(GAP, "Versus the week", VERSUS_WEEK))
    vol, week = pins([{"alias": "a", "name": "Versus volatility"}, {"alias": "b", "name": "Versus the week"}])["uses"]
    assert vol["reads"] == {"data": ["CBOE:VVIX"]} and week["reads"] == {"timeframes": ["W"]}
    assert all(e["usable"] for e in du.usable_for_script(USER) if e["name"].startswith("Versus"))
    # exactly what a program may declare itself, and nothing a program could not
    assert du.beyond_bars({"type": "tf", "value": "W", "args": [CLOSE]}) is None
    assert du.beyond_bars({"type": "tf", "value": "Q", "args": [CLOSE]}) == "a higher timeframe"


def test_the_store_holds_the_program_to_listing_the_data_and_timeframes_its_copy_reads():
    vol, week = _wide_use(VERSUS_VVIX, data=["CBOE:VVIX"]), _wide_use(VERSUS_WEEK, timeframes=["W"])
    du.check_script_uses(listing([vol], data=["CBOE:VVIX"]))
    du.check_script_uses(listing([week], timeframes=["W"]))
    for doc, words in [
        (listing([vol]), "'rel' reads CBOE:VVIX, which this program's own symbols, timeframes or data lists do not hold"),
        (listing([week], timeframes=["M"]), "'rel' reads W, which this program's own symbols"),
        (listing([_wide_use(VERSUS_VVIX, symbols=["CBOE:VVIX"])], symbols=["CBOE:VVIX"]), "does not list what its formula reads (CBOE:VVIX)"),
        (listing([_wide_use(VERSUS_WEEK, timeframes=["M"])], timeframes=["M"]), "does not list what its formula reads (W)"),
    ]:
        with pytest.raises(ValueError) as exc:
            du.check_script_uses(doc)
        assert words in str(exc.value), (words, str(exc.value))


def _same(a, b):
    clean = lambda col: [None if v is None or v != v else round(v, 9) for v in col]
    return clean(a) == clean(b)


@pytest.mark.parametrize("name,tree,lists", [("data", VERSUS_VVIX, {"data": ["CBOE:VVIX"]}), ("week", VERSUS_WEEK, {"timeframes": ["W"]})])
def test_a_server_run_reads_the_saved_formulas_own_numbers_from_a_copy_that_reads_more(monkeypatch, name, tree, lists):
    pytest.importorskip("quickjs")
    import datetime
    from api.services import ast_data_supply as fds
    days = [d for d in (datetime.date(2026, 3, 2) + datetime.timedelta(days=i) for i in range(60)) if d.weekday() < 5]
    bars = [{**BARS[i % 30], "t": d.year * 10_000 + d.month * 100 + d.day} for i, d in enumerate(days)]
    vvix = [{"t": d.isoformat(), "o": 90.0 + i, "h": 90.0 + i, "l": 90.0 + i, "c": 90.0 + i, "v": 0} for i, d in enumerate(days)]
    monkeypatch.setattr(fds, "bars_payload", lambda t, symbol=None: {"ticker": t, "bars": vvix})
    doc = listing([_wide_use(tree, **lists)], **lists)
    doc["compute"]["source"] = OVER_REL
    got = aus.call_series(aus._make_script_value_fn(PROG, "avg", doc).column, bars, {}, tf="D", sym="AAPL")
    own = aus.call_series(aus._make_value_fn(REL, "value", formula(REL, "Wide", tree)).column, bars, {}, tf="D", sym="AAPL")
    assert _same(own, got) and sum(v is not None and v == v for v in got) > 10
    if name == "data":
        for i in (0, 9, 40):
            assert got[i] == pytest.approx(bars[i]["c"] / (90.0 + i))


# ─── S14 a formula's copy is computed under the comparison rule its SOURCE is computed under ────────────────────────

ABOVE = {"type": "op", "name": ">", "args": [CLOSE, SMA3]}
ASKS = ("indicator({ name: 'Above my average', uses: { avg: 'Slow average' }, outputs: { gap: {}, avg: {} }, "
        "compute(bar) { const a = bar.use('avg'); return { gap: a === null ? -1 : a, avg: a } } })")


def above_use(**over):
    return good_use(tree=copy.deepcopy(ABOVE), tree_hash=ud.ast_hash(ABOVE), **over)


def test_the_copy_says_which_comparison_rule_its_source_is_computed_under(store):
    from api.services import ast_interpret as ai
    two = formula(SLOW, "Slow average", ABOVE)
    two["meta"]["semantics"] = 2
    assert du.copy_for_script({"def_id": SLOW, "version": 1, "definition": two}, None)["semantics"] == 2
    one = formula(SLOW, "Slow average", ABOVE)                               # no stamp: the older rule
    assert du.copy_for_script({"def_id": SLOW, "version": 1, "definition": one}, None)["semantics"] == 1
    pine = formula(SLOW, "Slow average", ABOVE)
    pine["meta"].update({"semantics": 2, "recurrenceOrigin": "pine"})        # a Pine translation keeps Pine's rule
    assert ai.semantics_for(pine) == 1
    assert du.copy_for_script({"def_id": SLOW, "version": 1, "definition": pine}, None)["semantics"] == 1
    # the store's own decision for a formula saved now is what the copy of it says
    (use,) = pins([{"alias": "avg", "name": "Slow average"}])["uses"]
    assert use["semantics"] == ai.semantics_for(ud.get(USER, SLOW)["definition"]) == 2
    # and a program's copy says none: its text is its own rule
    assert "semantics" not in du.copy_for_script({"def_id": BASE, "version": 1, "definition": base_program()}, None)


def test_the_rule_a_copy_is_computed_under_is_what_it_says_and_two_when_it_says_none():
    assert du.semantics_of_copy(above_use(semantics=1)) == 1
    assert du.semantics_of_copy(above_use(semantics=2)) == 2
    assert du.semantics_of_copy(above_use()) == 2                             # a copy stored before the copy said
    assert du.semantics_of_copy(above_use(semantics=True)) == 2


def test_a_server_run_compares_a_bar_with_no_value_as_the_source_does():
    def column(use):
        fns = aus._script_data_fns(PROG, program([use]))
        return aus._script_data_supply(fns, BARS, "D", "AAPL")["use:avg"]
    # bars 0 and 1 have no three-bar average yet: unknown under 2 (the program reads null), false under 1 (it reads 0)
    two, one, old = column(above_use(semantics=2)), column(above_use(semantics=1)), column(above_use())
    assert two[:2] == [None, None] and one[:2] == [0, 0]
    assert old == two                                                          # what the server always computed
    assert two[2:] == one[2:] and set(two[2:]) <= {0, 1, 0.0, 1.0}             # CONTROL: where there is a value they agree
    # and each is the saved formula's own column under that rule, bar for bar
    for semantics, got in ((2, two), (1, one)):
        doc = formula(SLOW, "Slow average", ABOVE)
        if semantics == 2:
            doc["meta"]["semantics"] = 2
        own = aus.call_series(aus._make_value_fn(SLOW, "value", doc).column, BARS, {}, tf="D", sym="AAPL")
        assert [None if v is None or v != v else v for v in own] == got


def test_a_program_reads_what_the_rule_gives_it():
    pytest.importorskip("quickjs")
    def gap(use):
        return aus.call_series(aus._make_script_value_fn(PROG, "gap", program([use], source=ASKS)).column, BARS, {}, tf="D", sym="AAPL")
    assert gap(above_use(semantics=2))[:2] == [-1, -1]                         # null on the bar: the program's own branch
    assert gap(above_use(semantics=1))[:2] == [0, 0]


@pytest.mark.parametrize("use,ok", [
    (above_use(semantics=1), True), (above_use(semantics=2), True), (above_use(), True),
    (above_use(semantics=3), False), (above_use(semantics=True), False), (above_use(semantics="2"), False),
    (above_use(semantics=None), False),
], ids=["one", "two", "none", "three", "bool", "text", "null"])
def test_the_store_takes_a_formulas_copy_with_rule_one_or_two_or_none(use, ok):
    if ok:
        du.check_script_uses(program([use]))
        return
    with pytest.raises(ValueError) as exc:
        du.check_script_uses(program([use]))
    assert "'avg' carries a comparison rule a copy cannot hold" in str(exc.value)


def test_a_programs_copy_carries_no_comparison_rule():
    du.check_script_uses(program([program_use()], source=OVER))                # CONTROL
    with pytest.raises(ValueError) as exc:
        du.check_script_uses(program([program_use(semantics=2)], source=OVER))
    assert "'base' carries a comparison rule a copy cannot hold" in str(exc.value)


# ─── S15 (2026-12-30) the copy of a formula that came from a Pine script keeps what that means ───────────────────────

BARINDEX = {"type": "series", "name": "barindex"}
PINE_META = {"recurrenceOrigin": "pine", "pineVersion": 5, "doorVersion": 3}


def pine_formula(tree=BARINDEX, name="Slow average", **meta):
    doc = formula(SLOW, name, tree)
    doc["meta"].update({**PINE_META, **meta})
    return doc


def _copy_of(doc):
    return {"alias": "avg", **du.copy_for_script({"def_id": SLOW, "version": 1, "definition": doc}, None)}


def test_the_copy_says_its_formula_came_from_pine_and_nothing_else_of_it():
    assert _copy_of(pine_formula(liveIds=["x"], naConditionFalse=False))["pine"] == PINE_META
    old = _copy_of(pine_formula(pineVersion=None, naConditionFalse=True))
    assert old["pine"] == {"recurrenceOrigin": "pine", "pineVersion": None, "doorVersion": 3, "naConditionFalse": True}
    assert old["semantics"] == 1
    applied = formula(SLOW, "Slow average", BARINDEX)
    applied["meta"]["importedFrom"] = {"dialect": "pine", "name": "kept out"}
    assert _copy_of(applied)["pine"] == {"importedFrom": {"dialect": "pine"}}
    applied["meta"]["semantics"] = 2                                          # its maths were rewritten here since
    assert "pine" not in _copy_of(applied)
    assert "pine" not in _copy_of(formula(SLOW, "Slow average", BARINDEX))     # CONTROL: a formula written here


def test_a_server_run_withholds_what_the_saved_pine_formula_withholds():
    """An alert on the saved indicator is refused (its `bar_index` counts from a bar this server does not hold), so an
    alert on a program that reads it is refused in the same words, naming it. Before, it armed on the window's count."""
    pytest.importorskip("quickjs")
    with pytest.raises(aus.AdmissionRefused) as own:
        aus._make_value_fn(SLOW, "value", pine_formula())
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._make_script_value_fn(PROG, "avg", program([_copy_of(pine_formula())]))
    assert exc.value.gate == own.value.gate == "withheld"
    assert str(exc.value).startswith(f"{PROG!r} uses Slow average: ") and "bar-index:window" in str(exc.value)
    # CONTROLS: one whose values need no such bar answers as before, and a formula written here reads its own position
    fine = aus._make_script_value_fn(PROG, "avg", program([_copy_of(pine_formula(SMA3))]))
    assert aus.call_series(fine.column, BARS, {}, tf="D", sym="AAPL")[29] == pytest.approx(sma3_at(29))
    here = aus._make_script_value_fn(PROG, "avg", program([_copy_of(formula(SLOW, "Slow average", BARINDEX))]))
    assert aus.call_series(here.column, BARS, {}, tf="D", sym="AAPL")[29] == 29


def test_a_pine_formula_whose_document_holds_values_back_is_not_copied():
    with pytest.raises(du.UseRefused, match="Slow average is a Pine script computed on the chart's last bars only"):
        _copy_of(pine_formula(SMA3, calcBarsCount=500))
    gates = {"keys": [{"key": "value", "gates": [{"why": "a call in an if block", "guard": CLOSE}]}]}
    with pytest.raises(du.UseRefused, match="has code behind its output 'value' that runs only on some bars"):
        _copy_of(pine_formula(SMA3, blockRuns=gates))
    gates["keys"][0]["key"] = "another"                                       # CONTROL: another output's gate
    assert _copy_of(pine_formula(SMA3, blockRuns=gates))["tree"] == SMA3


@pytest.mark.parametrize("pine", [{}, [], None, {"recurrenceOrigin": "tc2000"}, {**PINE_META, "liveIds": []},
                                  {**PINE_META, "doorVersion": True}, {**PINE_META, "naConditionFalse": False},
                                  {"importedFrom": {"dialect": "pine", "name": "x"}}])
def test_the_store_takes_only_pine_facts_a_copy_can_hold(pine):
    good = _copy_of(pine_formula(SMA3))
    du.check_script_uses(program([good]))                                     # CONTROL
    with pytest.raises(ValueError, match="'avg' carries Pine facts a copy cannot hold"):
        du.check_script_uses(program([{**good, "pine": pine}]))
    with pytest.raises(ValueError, match="'avg' carries Pine facts a copy cannot hold"):
        du.check_script_uses(program([{**good, "semantics": 2}]))


def test_a_copy_taken_before_copies_kept_it_offers_the_update(store):
    ud.save(USER, GAP, {**pine_formula(SMA3, name="From Pine"), "id": GAP})
    use = pins([{"alias": "avg", "name": "From Pine"}])["uses"][0]
    assert use["pine"] == PINE_META
    ud.save(USER, PROG, program([{k: v for k, v in use.items() if k != "pine"}]))
    (state,) = du.status_for(USER, ud.get(USER, PROG))
    assert state["state"] == du.STATE_CHANGED and state["offer_update"] is True
    assert "came from a Pine script" in state["sentence"]
    after = du.update(USER, PROG)
    assert after["definition"]["compute"]["uses"] == [use]
    assert [s["state"] for s in du.status_for(USER, after)] == [du.STATE_CURRENT]


@pytest.mark.parametrize("how,length", [("none", None), ("ema", 3)])
def test_a_formula_made_of_a_pine_formula_is_computed_as_it_is(store, how, length):
    ud.save(USER, GAP, {**pine_formula(SMA3, name="From Pine"), "id": GAP})
    made = du.compose(USER, GAP, "value", how, length)
    assert du.pine_facts(made["definition"]) == PINE_META and made["definition"]["meta"]["name"] != "From Pine"
    ud.save(USER, GAP, {**pine_formula(name="From Pine"), "id": GAP})           # it counts bars now
    after = du.update(USER, made["def_id"])
    with pytest.raises(aus.AdmissionRefused, match="bar-index:window"):
        aus._make_value_fn(made["def_id"], "value", after["definition"])
    ud.save(USER, PROG[:-2] + "e1", {**formula(PROG[:-2] + "e1", "Written here", BARINDEX)})
    here = du.compose(USER, PROG[:-2] + "e1", "value", how, length)             # CONTROL
    assert du.pine_facts(here["definition"]) is None
    with pytest.raises(du.UseRefused, match="computed on the chart's last bars only"):
        du.source_tree({"def_id": GAP, "version": 1, "definition": pine_formula(calcBarsCount=9)}, "value")


def test_a_formula_made_of_a_pine_formula_spells_its_symbols_as_the_script_did(store):
    rows = [{"ticker": "SPY", "spellings": ["AMEX"]}, {"ticker": "QQQ", "spellings": ["NASDAQ"]}]
    ud.save(USER, GAP, {**pine_formula(VERSUS_SPY, name="From Pine", otherSymbols=rows, lowerTf=["60"]), "id": GAP})
    meta = du.compose(USER, GAP, "value", "ema", 3)["definition"]["meta"]
    assert meta["otherSymbols"] == rows[:1] and "lowerTf" not in meta          # only what the copied output reads


def test_a_copy_that_keeps_its_pine_facts_is_another_result():
    """The hash of a copy is its tree's, the same before and after the update; its values are not, so nothing filed for
    the one is read for the other (the saved handle, a night's screen, and a program that holds it one layer down)."""
    from api.services.screener import scan_script
    kept = _copy_of(pine_formula(SMA3))
    bare = {k: v for k, v in kept.items() if k != "pine"}
    assert sd.handle(program([kept])) != sd.handle(program([bare]))
    assert scan_script.handle(program([kept]), "gap") != scan_script.handle(program([bare]), "gap")
    assert du.program_copy_hash("s", "o", {}, None, [kept]) != du.program_copy_hash("s", "o", {}, None, [bare])
    assert du.mark_of(bare) == bare["tree_hash"]                               # CONTROL: any other copy hashes as before
