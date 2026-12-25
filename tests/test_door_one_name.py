"""(2026-12-22, set n N070) ONE NAME FOR A JAVASCRIPT INDICATOR (`door_one_name`).

A JS build carries its name twice: the writer's tool field (what the legend, the settings panel and the saved
definition show) and the program's own `indicator({ name: '...' })` (what the reply describes). They are made one as
the answer ships: the program's on a first build and when the program was renamed this turn; the shown one when the
program keeps the name it had."""
from api.services import door_one_name as one


def prog(name="'Cross'", extra=""):
    head = f"  name: {name},\n" if name is not None else ""
    return ("indicator({\n" + head + "  pane: 'price',\n  inputs: { len: { type: 'int', default: 20, label: 'Length' } },\n"
            "  outputs: { ma: { type: 'line', label: 'Average' } },\n" + extra
            + "  compute(bar) {\n    return { ma: bar.ta.ema('close', bar.input.len) }\n  },\n})\n")


# ── the program's own name, read where the program declares it ──────────────────────────────────────────────────────

def test_the_programs_name_is_the_one_written_directly_in_indicator():
    assert one.name_of(prog("'Cross'")) == "Cross"
    assert one.name_of(prog('"Two  words"')) == "Two words"
    assert one.name_of(prog("`Tick`")) == "Tick"
    assert one.name_of("// name: 'In a comment'\nconst cfg = { name: 'Helper' }\n" + prog("'Cross'")) == "Cross"


def test_CONTROL_a_name_elsewhere_or_worked_out_in_code_is_not_the_programs_name():
    nested = prog(None).replace("label: 'Average' }", "label: 'Average', name: 'Inner' }")
    assert "name: 'Inner'" in nested and one.name_of(nested) == ""
    assert one.name_of(prog(None)) == ""
    assert one.name_of(prog("TITLE")) == ""
    assert one.name_of(prog("`Cross ${N}`")) == ""
    assert one.name_of(prog("'It\\'s'")) == ""
    assert one.name_of("plot(close)") == "" and one.name_of(None) == ""
    # a string that only mentions it, before the real one
    assert one.name_of(prog("'Real'", "").replace("pane: 'price'", "pane: 'price', note: \"name: 'No'\"")) == "Real"


# ── a first build: the program's name is the one name ────────────────────────────────────────────────────────────────

def test_a_first_build_with_two_names_ships_the_programs():
    src = prog("'Cross'")
    assert one.one(None, src, src, "Cross 6/20") == (src, "Cross", "program")


def test_a_first_build_with_no_tool_name_ships_the_programs():
    src = prog("'Cross'")
    assert one.one(None, src, src, "") == (src, "Cross", "program")


def test_CONTROL_names_that_already_agree_are_left_alone():
    src = prog("'Cross'")
    assert one.one(None, src, src, "Cross") == (src, "Cross", "")
    assert one.one({"source": src, "name": "Cross"}, src, src, "Cross") == (src, "Cross", "")


def test_CONTROL_a_program_with_no_name_of_its_own_keeps_the_tools_and_is_not_rewritten():
    src = prog(None)
    assert one.one(None, src, src, "Cross 6/20") == (src, "Cross 6/20", "")
    assert one.one({"source": src, "name": "Old"}, src, src, "Cross 6/20") == (src, "Cross 6/20", "")
    assert one.one(None, src, src, "") == (src, "", "")


def test_a_long_program_name_is_cut_to_the_cap_the_chart_shows():
    src = prog("'" + "A" * 80 + "'")
    got = one.one(None, src, src, "Short")
    assert got == (src, "A" * 60, "program")


# ── a follow-up ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_rename_written_in_the_program_wins_over_a_tool_name_left_as_it_was():
    prior = {"source": prog("'Cross'"), "name": "Cross"}
    new = prog("'Trend switch'")
    assert one.one(prior, new, new, "Cross") == (new, "Trend switch", "program")


def test_a_rename_written_in_both_places_differently_ships_the_programs():
    prior = {"source": prog("'EMA Cross'"), "name": "EMA Cross"}
    new = prog("'MA Cross'")
    assert one.one(prior, new, new, "MA 6/20 Cross") == (new, "MA Cross", "program")


def test_a_rename_written_only_in_the_tool_name_is_written_into_the_program():
    prior = {"source": prog("'Cross'"), "name": "Cross"}
    same = prog("'Cross'")
    src, name, why = one.one(prior, same, same, "Trend switch")
    assert (name, why) == ("Trend switch", "shown") and one.name_of(src) == "Trend switch"
    assert src == prog("'Trend switch'")                # nothing else in the program moved


def test_no_rename_is_introduced_where_neither_name_changed():
    # a working program whose two names differed before this change: the name the chart shows stays
    old = prog("'Cross'")
    prior = {"source": old, "name": "Cross 6/20"}
    src, name, why = one.one(prior, old, old, "Cross 6/20")
    assert (name, why) == ("Cross 6/20", "shown") and src == prog("'Cross 6/20'")


def test_a_follow_up_with_no_tool_name_keeps_the_name_the_chart_was_showing():
    old = prog("'Cross'")
    assert one.one({"source": old, "name": "Cross 6/20"}, old, old, "") == (prog("'Cross 6/20'"), "Cross 6/20", "shown")
    assert one.one({"source": old, "name": "Cross"}, old, old, "") == (old, "", "")
    assert one.one({"source": old, "name": ""}, old, old, "") == (old, "Cross", "program")


def test_the_rename_is_judged_on_the_program_as_written_not_as_retitled_by_the_door():
    # the door moved a number in the title after the writer sent it (`synced_title_js`): that is no rename by the writer
    prior = {"source": prog("'Cross 20'"), "name": "Fast cross 20"}
    written, synced = prog("'Cross 20'"), prog("'Cross 30'")
    src, name, why = one.one(prior, written, synced, "Fast cross 30")
    assert (name, why) == ("Fast cross 30", "shown") and src == prog("'Fast cross 30'")


def test_a_program_after_a_script_of_another_lane_is_a_new_program():
    pine = {"lane": "pine", "source": 'indicator("Zig")\nplot(close)', "name": "Zig"}
    new = prog("'Cross'")
    assert one.one(pine, new, new, "Zig") == (new, "Cross", "program")


def test_a_shown_name_is_written_so_the_program_still_parses():
    old = prog("'Cross'")
    src, name, why = one.one({"source": old, "name": "Trader's cross"}, old, old, "Trader's cross")
    assert why == "shown" and name == "Traders cross" and src == prog("'Traders cross'")
    tick = prog("`Cross`")
    src, name, _ = one.one({"source": tick, "name": "x"}, tick, tick, "A ${b} `c`")
    assert name == one.name_of(src) == "A {b} c"


def test_CONTROL_the_kill_switch_returns_what_it_was_given(monkeypatch):
    src = prog("'Cross'")
    monkeypatch.setenv(one.ENV, "off")
    assert one.one(None, src, src, "Cross 6/20") == (src, "Cross 6/20", "")
    monkeypatch.setenv(one.ENV, "on")
    assert one.one(None, src, src, "Cross 6/20")[1] == "Cross"


def test_nothing_it_is_handed_makes_it_raise():
    assert one.one(None, None, None, None) == (None, None, "")
    assert one.one("x", 3, "indicator({ name: 'A' })", None) == ("indicator({ name: 'A' })", "A", "program")
    assert one.one({"source": 5}, "", "indicator({ name: 'unclosed", "T") == ("indicator({ name: 'unclosed", "T", "")


# ── wired into the JS lane's answer (`script_js_conversation.js_turn` -> `ship`) ─────────────────────────────────────
from tests.test_ai_edit_script_indicators import (ACCEPTS_JS, RANGE_JS, SNIPPETS, ask, lane,  # noqa: E402,F401
                                                  writes_js)
from tests.test_p2_truth_server import conv, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name


def test_THE_WIRE_a_first_build_ships_one_name(conv, clean_env, model, lane):
    from api.services import definition_conversation as dc
    from api.services import script_js_conversation as sjs
    model([writes_js(RANGE_JS, reply="Draws the bar's range as a percent of its close.", name="Range % of close")])
    r = sjs.js_turn("draw each bar's range as a percent", user_id="u1", chart={"sym": "NVDA", "tf": "D"}, cap_usd=5.0,
                    calls=[], revision=0, contract_id=dc.PATCH_CONTRACT)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert r["script"]["name"] == "Range %" == one.name_of(r["script"]["source"])


def test_THE_WIRE_an_asked_rename_in_the_program_reaches_the_legend(conv, clean_env, model, lane):
    renamed = RANGE_JS.replace("name: 'Range %'", "name: 'Bar spread'")
    model([writes_js(renamed, reply="The indicator is now called Bar spread.", name="Range %")])
    r = ask(conv, "rename it to Bar spread", accepts=ACCEPTS_JS,
            script={"lane": "js", "source": RANGE_JS, "name": "Range %"}, snippets=SNIPPETS)
    assert r["ok"] is True and r["script"]["name"] == "Bar spread" and "name: 'Bar spread'" in r["script"]["source"]


def test_THE_WIRE_an_edit_that_renames_nothing_keeps_the_shown_name(conv, clean_env, model, lane):
    edited = RANGE_JS.replace("default: 14", "default: 20")
    model([writes_js(edited, name="Range % of close")])
    r = ask(conv, "use 20 bars", accepts=ACCEPTS_JS,
            script={"lane": "js", "source": RANGE_JS, "name": "Range % of close"}, snippets=SNIPPETS)
    assert r["ok"] is True and r["script"]["name"] == "Range % of close"
    assert "name: 'Range % of close'" in r["script"]["source"]


def test_THE_WIRE_CONTROL_one_name_is_shipped_as_written(conv, clean_env, model, lane):
    edited = RANGE_JS.replace("default: 14", "default: 20")
    model([writes_js(edited, name="Range %")])
    r = ask(conv, "use 20 bars", accepts=ACCEPTS_JS, script={"lane": "js", "source": RANGE_JS, "name": "Range %"},
            snippets=SNIPPETS)
    assert r["ok"] is True and r["script"]["name"] == "Range %" and r["script"]["source"] == edited
