"""(2026-12-06, Deepvue h2h item 6 follow-ups) The JS lane's title follows the edit, and its loops are estimated against
the sandbox's run (`reply_claims.synced_title_js`, `reply_claims.js_step_line`). Deepvue IM118: the card still read
"10 EMA" after a 50 SMA and a fill were added."""
from api.services import reply_claims as rc

EMA = """indicator({
  name: '21 EMA',
  pane: 'price',
  inputs: { len: { type: 'int', default: 21, label: 'Length' } },
  outputs: { ema: { type: 'line', label: 'EMA' } },
  compute(bar) { return { ema: bar.ta.ema(bar.close, bar.input.len) } },
})"""
EMA10 = EMA.replace("default: 21", "default: 10")
EMA10_SMA = EMA10.replace("outputs: { ema: { type: 'line', label: 'EMA' } }",
                          "outputs: { ema: { type: 'line', label: '10 EMA' }, sma: { type: 'line', label: '50 SMA' } }")


def test_a_moved_setting_moves_the_title_and_the_name():
    src, name = rc.synced_title_js(EMA, "21 EMA", EMA10, "21 EMA")
    assert name == "10 EMA" and "name: '10 EMA'" in src


def test_a_peer_line_is_appended_to_the_old_name():
    # (2026-12-07 ruling) a new line of a different study is a PEER: appended, the old name never dropped
    src, name = rc.synced_title_js(EMA10, "10 EMA", EMA10_SMA, "10 EMA")
    assert name == "10 EMA + 50 SMA" and "name: '10 EMA + 50 SMA'" in src


VWAP = """indicator({
  name: 'Session VWAP',
  pane: 'price',
  outputs: { vwap: { type: 'line', label: 'VWAP' } },
  compute(bar) { return { vwap: bar.close } },
})"""
VWAP_BAND = VWAP.replace("outputs: { vwap: { type: 'line', label: 'VWAP' } }",
                         "outputs: { vwap: { type: 'line', label: 'VWAP' }, up: { type: 'line', label: 'Upper' } }")
VWAP_FILL = VWAP.replace("outputs: { vwap: { type: 'line', label: 'VWAP' } }",
                         "outputs: { vwap: { type: 'line', label: 'VWAP' }, area: { type: 'fill' } }")


def test_a_derived_band_keeps_the_title():
    # (2026-12-07 ruling) every line the title named is still drawn and the new one is a band of it: no churn
    assert rc.synced_title_js(VWAP, "Session VWAP", VWAP_BAND, "Session VWAP") == (VWAP_BAND, "Session VWAP")


def test_a_derived_fill_keeps_the_title():
    assert rc.synced_title_js(VWAP, "Session VWAP", VWAP_FILL, "Session VWAP") == (VWAP_FILL, "Session VWAP")


def test_a_named_line_gone_renames_to_what_is_drawn():
    # (2026-12-07 ruling) the turn replaced the subject: the title follows what is drawn
    only_sma = EMA10_SMA.replace("ema: { type: 'line', label: '10 EMA' }, ", "")
    src, name = rc.synced_title_js(EMA10_SMA, "10 EMA + 50 SMA", only_sma, "10 EMA + 50 SMA")
    assert name == "50 SMA" and "name: '50 SMA'" in src


def test_a_program_the_model_retitled_keeps_its_own_title():
    # the subject changed, but the answer already carries its own title: it is not overwritten with output keys
    rewritten = EMA10_SMA.replace("ema: { type: 'line', label: '10 EMA' }, ", "").replace("name: '21 EMA'", "name: 'Trend'")
    assert rc.synced_title_js(EMA10_SMA, "10 EMA", rewritten, "10 EMA") == (rewritten, "10 EMA")


def test_CONTROL_a_peer_is_not_read_as_derived():
    # the derived reading can say no: a 50 SMA beside a 10 EMA shares no base word and is no band
    kept = [{"key": "ema", "label": "10 EMA", "type": "line"}]
    assert rc._js_derived({"key": "sma", "label": "50 SMA", "type": "line"}, kept) is False
    assert rc._js_derived({"key": "up", "label": "Upper", "type": "line"}, kept) is True


def test_a_name_the_model_already_changed_is_kept():
    assert rc.synced_title_js(EMA10, "10 EMA", EMA10_SMA, "EMA and SMA")[1] == "EMA and SMA"
    assert rc.synced_title_js(EMA, "21 EMA", EMA, "21 EMA") == (EMA, "21 EMA")


LOOPS = """indicator({
  name: 'Volume profile',
  inputs: { lookback: { type: 'int', default: 500 }, rows: { type: 'int', default: 24 } },
  outputs: { poc: { type: 'line' } },
  compute(bar) {
    for (let i = 0; i < bar.input.lookback; i++) {
      for (let r = 0; r < bar.input.rows; r++) { }
    }
    return { poc: null }
  },
})"""


def test_nested_loops_are_estimated_from_the_defaults_and_said():
    assert rc.js_loop_iterations(LOOPS) == 500 * 24
    line = rc.js_step_line(LOOPS)
    assert "12,000 steps on every bar" in line and "60,000,000" in line


def test_a_short_loop_or_none_says_nothing():
    assert rc.js_step_line(LOOPS.replace("default: 500", "default: 10")) == ""
    assert rc.js_loop_iterations(EMA) == 0 and rc.js_step_line(EMA) == ""


def test_work_done_on_the_newest_bar_alone_is_not_counted_on_every_bar():
    """(2027-01-01) a table worked out once was said to take 339 million steps."""
    once = LOOPS.replace("  compute(bar) {\n", "  compute(bar) {\n    if (!bar.isLast) return { poc: null }\n")
    assert rc.js_loop_iterations(once) == 0 and rc.js_step_line(once) == ""
    block = LOOPS.replace("    for (let i = 0; i < bar.input.lookback", "    if (bar.isLast) {\n    for (let i = 0; i < bar.input.lookback") \
                 .replace("    return { poc: null }", "    }\n    return { poc: null }")
    assert rc.js_loop_iterations(block) == 0
    # CONTROL: a guard inside a loop, a guard that is not the newest bar's, and work before the guard still count
    inside = LOOPS.replace("bar.input.rows; r++) { }", "bar.input.rows; r++) { if (!bar.isLast) return { poc: 1 } }")
    assert rc.js_loop_iterations(inside) == 500 * 24
    assert rc.js_loop_iterations(once.replace("!bar.isLast", "!bar.isFirst")) == 500 * 24
    some = once.replace("if (!bar.isLast) return { poc: null }", "if (bar.input.rows > 9) { if (!bar.isLast) return { poc: null } }")
    assert rc.js_loop_iterations(some) == 500 * 24                      # a guard only some settings reach
    assert rc.js_loop_iterations(LOOPS.replace("    return { poc: null }", "    if (!bar.isLast) return { poc: null }\n    return { poc: 1 }")) == 500 * 24
    assert rc.js_loop_iterations(once.replace("!bar.isLast", "!bar.isLast && bar.index > 9")) == 500 * 24


def test_sibling_loops_do_not_multiply():
    sib = LOOPS.replace("for (let r = 0; r < bar.input.rows; r++) { }\n    }", "}\n    for (let r = 0; r < bar.input.rows; r++) { }")
    assert rc.js_loop_iterations(sib) == 500


# ── wired into the JS lane's answer (`script_js_conversation.js_turn` -> `ship`) ─────────────────────────────────────
from tests.test_ai_edit_script_indicators import (ACCEPTS_JS, RANGE_JS, SNIPPETS, ask, lane,  # noqa: E402,F401
                                                  writes_js)
from tests.test_p2_truth_server import conv, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name

RANGE_14 = RANGE_JS.replace("name: 'Range %'", "name: 'Range 14'")
RANGE_LOOPS = RANGE_JS.replace(
    "inputs: { len: { type: 'int', default: 14, label: 'Length' } },",
    "inputs: { len: { type: 'int', default: 50, label: 'Length' }, rows: { type: 'int', default: 12, label: 'Rows' } },"
).replace("    return { r:", "    let s = 0\n    for (let i = 0; i < bar.input.len; i++) {\n"
          "      for (let k = 0; k < bar.input.rows; k++) { s += 1 }\n    }\n    return { r:")


def test_THE_WIRE_an_edited_programs_title_follows_its_setting(conv, clean_env, model, lane):
    model([writes_js(RANGE_14.replace("default: 14", "default: 20"), name="Range 14")])
    r = ask(conv, "use 20 bars", accepts=ACCEPTS_JS, script={"lane": "js", "source": RANGE_14, "name": "Range 14"},
            snippets=SNIPPETS)
    assert r["ok"] is True and r["script"]["name"] == "Range 20" and "name: 'Range 20'" in r["script"]["source"]


def test_THE_WIRE_loops_near_the_run_deadline_are_said(conv, clean_env, model, lane):
    from api.services import definition_conversation as dc
    from api.services import script_js_conversation as sjs
    model([writes_js(RANGE_LOOPS, reply="Draws the range.", name="Range %")])
    r = sjs.js_turn("draw the range with a heavy loop", user_id="u1", chart={"sym": "NVDA", "tf": "D"}, cap_usd=5.0,
                    calls=[], revision=0, contract_id=dc.PATCH_CONTRACT)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "600 steps on every bar" in r["reply"]


def test_A_TABLES_FIGURES_ARE_NO_PEER_LINES_AND_A_TITLE_GROWS_BY_TWO_PARTS_AT_MOST():
    """(2026-12-13, set d stats_table-D001) "add the average volume for each bucket" added five hidden figures for the
    table and the title became "Daily move buckets + Avg volume, lowest bucket + Avg volume…"."""
    from api.services import reply_claims as rc
    head = "indicator({ name: 'Daily move buckets', pane: 'price', inputs: {}, outputs: { t: { type: 'value', label: 'Days' }"
    tail = " }, compute(bar) { return {} } })"
    prior = head + tail
    figures = head + "".join(f", v{i}: {{ type: 'value', label: 'Avg volume, bucket {i}' }}" for i in range(5)) + tail
    assert rc.synced_title_js(prior, "Daily move buckets", figures, "Daily move buckets")[1] == "Daily move buckets"
    lines3 = head + "".join(f", l{i}: {{ type: 'line', label: 'EMA {i}' }}" for i in range(3)) + tail
    assert rc.synced_title_js(prior, "Daily move buckets", lines3, "Daily move buckets")[1] == "Daily move buckets"
    one = head + ", e: { type: 'line', label: '50 SMA' }" + tail            # CONTROL: one drawn peer is still appended
    assert rc.synced_title_js(prior, "Daily move buckets", one, "Daily move buckets")[1] == "Daily move buckets + 50 SMA"


# ⭐ (2026-12-15, failure map class 13: "% days beating + midLine") a guide, or an output with no label, never grows the title
def test_a_guide_or_an_unlabelled_output_never_grows_the_title():
    base = ("indicator({ name: '% days beating', pane: 'own', inputs: {}, outputs: {\n"
            "  pct: { type: 'line', label: '% days beating' } }, compute(bar) { return { pct: 50 } } })")
    guide = base.replace("label: '% days beating' }", "label: '% days beating' },\n  midLine: { type: 'hline', price: 50 }")
    src, name = rc.synced_title_js(base, "% days beating", guide, "% days beating")
    assert name == "% days beating" and "name: '% days beating'" in src
    bare = base.replace("label: '% days beating' }", "label: '% days beating' },\n  avg: { type: 'line' }")
    assert rc.synced_title_js(base, "% days beating", bare, "% days beating")[1] == "% days beating"
    peer = base.replace("label: '% days beating' }", "label: '% days beating' },\n  avg: { type: 'line', label: '20-day average' }")
    assert rc.synced_title_js(base, "% days beating", peer, "% days beating")[1] == "% days beating + 20-day average"  # CONTROL


def test_a_line_the_title_already_names_adds_nothing_to_it():
    # (2026-12-30, canary multi_part-002: "BB/KC squeeze panel + Squeeze")
    named = EMA10_SMA.replace("'10 EMA',\n  pane", "'EMA and SMA panel',\n  pane").replace("label: '50 SMA'", "label: 'SMA'")
    before = EMA10.replace("'21 EMA'", "'EMA and SMA panel'").replace("'10 EMA'", "'EMA and SMA panel'")
    named = named.replace("name: '21 EMA'", "name: 'EMA and SMA panel'")
    assert rc.synced_title_js(before, "EMA and SMA panel", named, "EMA and SMA panel")[1] == "EMA and SMA panel"


def _program(name, *labels):
    return ("indicator({ name: '%s', outputs: { " % name
            + ", ".join("%s: { type: 'line', label: '%s' }" % (k, label) for k, label in labels) + " } })")


def test_THE_FINDING_a_dropped_line_leaves_the_title_and_nothing_else_enters_it():
    """(2027-01-01, multi_part-023) BEFORE: every line still drawn, joined, became the name."""
    lines = [("adl", "A/D line"), ("ma", "A/D average"), ("cmf", "CMF (scaled)"), ("zero", "CMF zero (scaled)")]
    was, now = _program("CMF + A/D line", *lines), _program("CMF + A/D line", *lines[1:])
    assert rc.synced_title_js(was, "CMF + A/D line", now, "CMF + A/D line", message="drop A/D")[1] == "CMF"
    # a title of one part, its line gone: what is drawn names it, at most two lines, no second reading of a named one
    was, now = _program("A/D line", *lines), _program("A/D line", *lines[1:])
    assert rc.synced_title_js(was, "A/D line", now, "A/D line", message="drop A/D")[1] == "A/D average + CMF (scaled)"
    # CONTROL: two lines that only share a word both stay in the name
    pair = [("o", "Old line"), ("f", "Fast EMA"), ("s", "Slow EMA")]
    assert rc.synced_title_js(_program("Old line", *pair), "Old line", _program("Old line", *pair[1:]), "Old line",
                              message="drop it")[1] == "Fast EMA + Slow EMA"
