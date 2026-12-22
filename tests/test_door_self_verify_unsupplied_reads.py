"""(2026-12-21) A DATA READ THE RUN DECLARED AND THIS CHECK NEVER SUPPLIED IS NOT A SILENCE OF THE BUILD.

Rig set N capability-N116 (an earnings table with a "Latest EPS YoY" histogram): the script declared its earnings ids as
a list built in code (`data: ids`, and in another rep `data: [...EQ, ...SQ, 'EV-FED-T0', 'EV-FED-TB4']`). `js_supply` reads
the list off the source text, so the ids it could not see reached the sandbox as no column at all, every `bar.data()` of
them read null, and the member was told "`Latest EPS YoY` has no value on any bar" while the chart plotted 14.13%.
`BUILT_READ_LIST` (2026-12-20) skips `data: ids`; a SPREAD inside a literal list still passed it. The cause is closed where
it is: the run's own `meta.data` (the sandbox's reading of the list) is compared with what the check supplied
(`door_self_verify.unsupplied_data`), and an unsupplied read is `unread`, as a read that came back empty already was.
"""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

T0 = 1_700_000_000
ROWS = [{"t": T0 + 86400 * i, "o": 100 + i * .1, "h": 101 + i * .1, "l": 99 + i * .1, "c": 100.5 + i * .1, "v": 1e6}
        for i in range(260)]
CHART = {"sym": "AAPL", "tf": "D"}
#: the N116 shape: one id written in the list, the rest spread from an array built in code
SPREAD = """const more = ['EV-FED-QB4']
indicator({ name: 'EPS growth', pane: 'own', inputs: {}, data: [...more, 'EV-FED-Q0'], symbols: [], timeframes: [],
  outputs: { g: { type: 'line', label: 'Latest EPS YoY', color: '#26a69a' } },
  compute(bar) {
    const a = bar.data('EV-FED-Q0'), b = bar.data('EV-FED-QB4')
    return { g: a === null || b === null || b === 0 ? null : (a - b) / Math.abs(b) * 100 }
  } })"""
#: the same build with its list written out: what the check reads off the source is what the run declares
LITERAL = SPREAD.replace("const more = ['EV-FED-QB4']\n", "").replace("[...more, 'EV-FED-Q0']", "['EV-FED-QB4', 'EV-FED-Q0']")


def _supplied(*ids):
    """A supply holding a column of numbers for ``ids`` only (the server's earnings store is not read in a unit test)."""
    return lambda source, sym, tf: (lambda rows: {"data_columns": {d: [2.0 if d == "EV-FED-Q0" else 1.6] * len(rows)
                                                                   for d in ids}})


@pytest.fixture
def check(monkeypatch):
    monkeypatch.setattr(dsv, "enabled", lambda: True)

    def run(source, ids, ask="latest EPS growth as a histogram"):
        monkeypatch.setattr(dsv, "js_supply", _supplied(*ids))
        return dsv.verify_js(source, ask, CHART, list(ROWS))
    return run


def test_the_helper_names_what_the_run_declared_and_was_not_handed():
    assert dsv.unsupplied_data({"data": ["EV-FED-QB4", "EV-FED-Q0"]}, {"data_columns": {"EV-FED-Q0": [1.0]}}) == ["EV-FED-QB4"]
    assert dsv.unsupplied_data({"data": ["EV-FED-Q0"]}, {"data_columns": {"EV-FED-Q0": [1.0]}}) == []      # CONTROL: all handed
    assert dsv.unsupplied_data({"data": []}, {}) == []                                                    # CONTROL: none declared
    assert dsv.unsupplied_data(None, None) == [] and dsv.unsupplied_data({"data": "x"}, {}) == []        # never raises


def test_THE_GAP_the_spread_list_passes_the_source_text_check():
    """Why the fix sits after the run: no pattern over the source can see what a spread holds."""
    assert dsv.BUILT_READ_LIST.search(SPREAD) is None
    from api.services import script_js_conversation as sjs
    assert sjs.declared_data(SPREAD) == ["EV-FED-Q0"]


@pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
def test_THE_CASE_a_read_the_run_declared_and_the_check_did_not_supply_is_unread_never_no_value(check):
    v = check(SPREAD, ["EV-FED-Q0"])                    # what js_supply hands it: the literal id only
    assert v.ran and not v.skipped
    codes = [f.code for f in v.findings]
    assert not set(codes) & set(dsv.SILENCE_CODES), codes
    assert v.facts.get("unread") == ["EV-FED-QB4"]
    assert "no value" not in (dsv.line_for(v) or "")


@pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
def test_CONTROL_every_declared_read_handed_the_build_draws_and_nothing_is_unread(check):
    v = check(SPREAD, ["EV-FED-Q0", "EV-FED-QB4"])
    assert v.ran and "plots-empty" not in [f.code for f in v.findings]
    assert "unread" not in v.facts
    assert v.facts["last_values"][0]["value"] == pytest.approx(25.0)      # (2.0 - 1.6) / 1.6 * 100


@pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
def test_CONTROL_a_build_that_is_empty_with_every_read_handed_is_still_said_empty(check):
    """The fix moves no true silence: the same list written out, every id handed, a build that never returns a value."""
    empty_build = LITERAL.replace("return { g: a === null", "return { g: a !== null ? null : a === null")
    v = check(empty_build, ["EV-FED-Q0", "EV-FED-QB4"])
    assert v.ran and "plots-empty" in [f.code for f in v.findings]
    assert "unread" not in v.facts
    assert "has no value on any bar" in (dsv.line_for(v) or "")
