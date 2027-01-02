"""(2026-12-24) A NAME THAT STILL NAMES A FIXED THING THE EDIT MADE A SETTING IS SENT BACK ONCE (`door_literal_names`).

A follow-up turns a fixed exchange (or symbol) into a setting and the build keeps a name saying that exchange: right
for the default, wrong for every other pick. Positives and controls on fixtures written for this file; the wired tests
run the JavaScript lane with a stubbed model. ``DOOR_LITERAL_NAMES=off`` is master."""
from __future__ import annotations

import pytest

from api.services import door_literal_names as dln

FIXED = """indicator({
  name: 'NYSE Advancing Issues',
  pane: 'own',
  inputs: {
    upCol: { type: 'color', default: '#26a69a', label: 'Above zero colour' },
  },
  data: ['ADVN.NY'],
  outputs: {
    net: { type: 'histogram', label: 'NYSE Advancing Issues', color: '#26a69a', decimals: 0 },
  },
  compute(bar) {
    const v = bar.data('ADVN.NY')
    return { net: v === null ? null : { value: v, color: bar.input.upCol } }
  },
})
"""
PICKED = (FIXED.replace("    upCol:", "    exch: { type: 'choice', options: ['NYSE', 'Nasdaq'], default: 'NYSE', "
                                     "label: 'Exchange' },\n    upCol:")
          .replace("data: ['ADVN.NY']", "data: ['ADVN.NY', 'ADVN.NQ']")
          .replace("bar.data('ADVN.NY')", "bar.data(bar.input.exch === 'Nasdaq' ? 'ADVN.NQ' : 'ADVN.NY')"))
RENAMED = PICKED.replace("NYSE Advancing Issues", "Advancing Issues")
ASK = "let me pick the exchange in settings"


def test_THE_FINDING_a_name_and_a_label_still_saying_the_exchange_now_a_setting():
    got = dln.found(FIXED, PICKED, ASK)
    assert got == [{"word": "NYSE", "setting": "Exchange", "names": ["NYSE Advancing Issues"]}]
    text = dln.note(got)
    assert text.startswith("[js:edit-names]") and "`NYSE Advancing Issues`" in text and "`Exchange`" in text


def test_THE_FINDING_only_the_label_left_stale_is_named():
    half = PICKED.replace("name: 'NYSE Advancing Issues'", "name: 'Advancing Issues'")
    assert dln.found(FIXED, half, ASK)[0]["names"] == ["NYSE Advancing Issues"]
    other = PICKED.replace("label: 'NYSE Advancing Issues'", "label: 'Net'")
    assert dln.found(FIXED, other, ASK)[0]["names"] == ["NYSE Advancing Issues"]


def test_THE_FINDING_a_data_read_option_is_read_by_its_catalog_name():
    # 'ADVN.NY' is "NYSE advancing issues" in UCT's data catalog: the default picks NYSE, the other option Nasdaq
    coded = PICKED.replace("options: ['NYSE', 'Nasdaq'], default: 'NYSE'",
                           "options: ['ADVN.NY', 'ADVN.NQ'], default: 'ADVN.NY'")
    assert dln.found(FIXED, coded, ASK) == [{"word": "NYSE", "setting": "Exchange", "names": ["NYSE Advancing Issues"]}]
    worded = PICKED.replace("options: ['NYSE', 'Nasdaq'], default: 'NYSE'",
                            "options: ['NYSE advancing', 'Nasdaq advancing'], default: 'NYSE advancing'")
    assert dln.found(FIXED, worded, ASK)[0]["word"] == "NYSE"


SYM_FIXED = """indicator({
  name: 'Ratio to SPY',
  pane: 'own',
  inputs: { len: { type: 'int', default: 20, label: 'Average length' } },
  symbols: ['SPY'],
  outputs: { r: { type: 'line', label: 'Close / SPY' } },
  compute(bar) { const s = bar.symbol('SPY'); return { r: s ? bar.close / s.close : null } },
})
"""
SYM_PICKED = (SYM_FIXED.replace("inputs: { len:", "inputs: { bench: { type: 'symbol', default: 'SPY', label: 'Benchmark' },"
                                                 " len:")
              .replace("symbols: ['SPY'],\n", "").replace("bar.symbol('SPY')", "bar.symbol(bar.input.bench)"))


def test_a_symbol_made_a_setting_keeps_its_ticker_in_the_name():
    """(2027-01-02) `numberSettings.js::nameAtSettings` writes the ticker the member picks into the name."""
    assert dln.found(SYM_FIXED, SYM_PICKED, "let me choose the benchmark") == []


@pytest.mark.parametrize("why,before,after,message,earlier", [
    ("the writer renamed both", FIXED, RENAMED, ASK, ()),
    ("the old name never named the literal (the writer named it now)", FIXED.replace("NYSE Advancing Issues",
                                                                                     "Advancing Issues"), PICKED, ASK, ()),
    ("the literal stayed fixed (a colour edit)", FIXED, FIXED.replace("#26a69a", "#00ff00"), "make it brighter", ()),
    ("the setting was there already", PICKED, PICKED.replace("#26a69a", "#00ff00"), "use a brighter green", ()),
    ("the member named it in this follow-up", FIXED, PICKED, "make the exchange a setting and call it NYSE Advancing Issues",
     ()),
    ("the member named it earlier", FIXED, PICKED, ASK, ("advancing issues as a histogram", "rename it to NYSE Advancing Issues")),
    ("the name names every choice", FIXED.replace("NYSE Advancing Issues", "NYSE / Nasdaq Advancing Issues"),
     PICKED.replace("NYSE Advancing Issues", "NYSE / Nasdaq Advancing Issues"), ASK, ()),
    ("a code the catalog does not know is not guessed at", FIXED,
     PICKED.replace("options: ['NYSE', 'Nasdaq'], default: 'NYSE'", "options: ['QQ.NY', 'QQ.NQ'], default: 'QQ.NY'"),
     ASK, ()),
    ("a look choice leaves the name true", FIXED.replace("NYSE Advancing Issues", "Advancing Histogram"),
     FIXED.replace("NYSE Advancing Issues", "Advancing Histogram").replace(
         "    upCol:", "    look: { type: 'choice', options: ['Line', 'Histogram'], default: 'Histogram', label: 'Style' },"
                      "\n    upCol:"), ASK, ()),
    ("a choice of one is no choice", FIXED, PICKED.replace("options: ['NYSE', 'Nasdaq']", "options: ['NYSE']"), ASK, ()),
    ("only the setting's own label says it", FIXED.replace("NYSE Advancing Issues", "Advancing Issues"),
     RENAMED.replace("label: 'Exchange'", "label: 'NYSE or Nasdaq'"), ASK, ()),
    ("a number setting is the number rule's", FIXED.replace("NYSE Advancing Issues", "20 Advancing Issues"),
     FIXED.replace("NYSE Advancing Issues", "20 Advancing Issues").replace(
         "    upCol:", "    n: { type: 'int', default: 20, label: 'Length' },\n    upCol:"), ASK, ()),
])
def test_CONTROL_nothing_to_send_back(why, before, after, message, earlier):
    assert dln.found(before, after, message, list(earlier)) == [], why


def test_CONTROL_the_member_named_it_earlier_reads_the_naming_ask_only():
    # the first ask held the words but asked for no name: it is the build's name, not the member's
    assert dln.found(FIXED, PICKED, ASK, ["NYSE advancing issues as a histogram"])


def test_the_switch_off_finds_nothing(monkeypatch):
    monkeypatch.setenv(dln.ENV, "off")
    assert dln.found(FIXED, PICKED, ASK) == [] and dln.found(SYM_FIXED, SYM_PICKED, "let me choose the benchmark") == []


def test_never_raises():
    assert dln.found(None, PICKED) == [] and dln.found(FIXED, 7) == [] and dln.found("inputs: {", "inputs: {") == []


# ── wired: the JS lane's edit repair (`script_js_conversation`), after the number rule, in its one repair ─────────────
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: E402,F401
from tests.test_p2_truth_server import conv, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name

CARRIED = {"lane": "js", "source": FIXED, "name": "NYSE Advancing Issues"}


def test_THE_WIRE_the_kept_name_is_sent_back_once_and_the_rename_ships(conv, clean_env, model, lane):
    client = model([writes_js(PICKED, name="NYSE Advancing Issues", reply="Added an Exchange setting."),
                    writes_js(RENAMED, name="Advancing Issues", reply="Added an Exchange setting; renamed Advancing Issues.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2, len(client.calls)
    repair = client.calls[1]["messages"][-1]["content"][0]["content"]
    assert repair.startswith("[js:edit-names]") and "`NYSE Advancing Issues`" in repair
    assert r["ok"] is True and r["script"]["name"] == "Advancing Issues" and "name: 'Advancing Issues'" in r["script"]["source"]
    assert "js:literal_names" in (r.get("usage") or {}).get("routes", "")


def test_THE_WIRE_a_writer_that_keeps_the_name_ships_it(conv, clean_env, model, lane):
    client = model([writes_js(PICKED, name="NYSE Advancing Issues", reply="Added an Exchange setting."),
                    writes_js(PICKED, name="NYSE Advancing Issues", reply="Added an Exchange setting.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["name"] == "NYSE Advancing Issues"


def test_THE_WIRE_CONTROL_a_renamed_build_is_not_sent_back(conv, clean_env, model, lane):
    client = model([writes_js(RENAMED, name="Advancing Issues", reply="Added an Exchange setting; renamed Advancing Issues.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 1 and r["ok"] is True
    assert "js:literal_names" not in ((r.get("usage") or {}).get("routes") or "")


def test_THE_WIRE_switch_off_is_master(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setenv(dln.ENV, "off")
    client = model([writes_js(PICKED, name="NYSE Advancing Issues", reply="Added an Exchange setting.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 1 and r["ok"] is True and r["script"]["name"] == "NYSE Advancing Issues"
