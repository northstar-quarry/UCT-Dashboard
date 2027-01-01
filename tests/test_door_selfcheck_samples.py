"""(2026-12-31) A build that reads a list as it stands now (headlines, prints, trades ...) is checked on the member's own bars
with MADE entries: a fault is found, no number of that run is said, and the member is told what the check was. ⛔ No real row
reaches it. Mutants: ci/mutants/selfcheck-samples.json."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import pytest

from api.services import chart_lists, chart_pictures, reply_claims
from api.services import door_chart_reads as der
from api.services import door_reply_lines as drl
from api.services import door_self_verify as dsv
from api.services import door_selfcheck_data as dsd
from api.services import door_selfcheck_samples as samples
from api.services import script_server_lane as ssl

needs_engine = pytest.mark.skipif(not ssl.available(), reason="the JavaScript engine is not installed here")
READERS = {"EV-FCX-D0": "congress", "EV-FSG-D0": "segments", "EV-FCL-D0": "calls", "EV-FHL-D0": "headlines", "EV-FDB-D0": "blocks",
           "EV-FPR-D0": "prints", "EV-FTH-D0": "holders", "EV-FCH-D0": "chain"}
#: a method that needs an argument is given one
CALL = {"calls": "bar.calls('cloud')"}


def _rows(n=420, close=40.0, step=86400):
    end = int(dt.datetime(2026, 12, 30, 5, tzinfo=dt.timezone.utc).timestamp())
    return [{"t": end - (n - 1 - i) * step, "o": close, "h": close * 1.01, "l": close * 0.99, "c": close + (i % 5) * 0.01, "v": 1e6}
            for i in range(n)]


def _source(did, body="return { n: got ? 7 : null };", outputs="n: { type: 'value', label: 'How many' }"):
    call = CALL.get(READERS[did], f"bar.{READERS[did]}()")
    return (f"indicator({{ name: 'x', pane: 'price', data: ['{did}'], outputs: {{ {outputs} }},\n"
            f"  compute(bar) {{ const got = {call}; {body} }} }})")


def _check(source, rows=None, tf="D"):
    return dsv.verify_js(source, "show me this", {"sym": "ACME", "tf": tf}, rows or _rows())


def test_every_list_a_program_reads_is_covered():
    assert dict((d, g) for d, (g, _f) in chart_pictures.READS.items()) == READERS
    assert set(samples.NAMES) == set(chart_pictures.GROUPS) and samples.ids() == set(READERS)


@needs_engine
@pytest.mark.parametrize("did", sorted(READERS))
def test_a_build_that_reads_a_list_is_run_and_the_line_says_with_what(did):
    v = _check(_source(did))
    assert v.ran and not v.findings, (v.skipped, v.findings)
    assert dsv.line_for(v) is None
    said = dsd.unchecked_line(v, _source(did))
    assert said == samples.SAMPLE_LINE.format(names=samples.NAMES[READERS[did]])
    assert reply_claims.DOOR_LINE.search(said) and drl.kind_of(said) == (drl.KNOW, "untested")


@needs_engine
@pytest.mark.parametrize("tf,step", [("W", 7 * 86400), ("5", 300)])
def test_on_a_weekly_and_an_intraday_chart_too(tf, step):
    v = _check(_source("EV-FHL-D0"), _rows(step=step), tf)
    assert v.ran and v.facts["made_up"] == ["EV-FHL-D0"], v.skipped


@needs_engine
def test_a_build_that_stops_is_a_finding():
    v = _check(_source("EV-FHL-D0", "return { n: got ? got[0].nothing.here : null };"))
    assert v.ran and [f.code for f in v.findings] == ["runtime-error"] and dsd.unchecked_line(v, _source("EV-FHL-D0")) is None


@needs_engine
@pytest.mark.parametrize("did, body, no, has", [
    ("EV-FSG-D0", "return { n: got ? (got[0].name || got[0].segment || 1) : null };", "'name'", "label, end, bar, currency, total, segments"),
    ("EV-FCH-D0", "return { n: got ? (got.expirations || []).length : null };", "'expirations'", "expiry, days, spot, move, contracts, expiries"),
    ("EV-FHL-D0", "return { n: got && got.items ? 1 : null };", "'items'", "title, source, day, time, mood, kind, bar, knownBar"),
    ("EV-FTH-D0", "return { n: got ? got.holders.map((h) => h.fund || 1).length : null };", "'fund'", "name, shares, percent, value, change, did")])
def test_a_guessed_name_is_found_and_the_real_ones_are_said(did, body, no, has):
    """The case: "which part of the business is growing fastest?" drew an empty table; the build had guessed `s.annual ?? s.yearly`."""
    v = _check(_source(did, body))
    assert [f.code for f in v.findings] == ["runtime-error"], v
    assert no in v.findings[0].sentence and has in v.findings[0].sentence, v.findings[0].sentence


@needs_engine
def test_control_what_a_program_may_do_with_a_list_is_not_a_guess():
    body = ("if (!got) return { n: null }; const rows = got.prints.slice().sort((a, b) => b.premium - a.premium).filter((p) => p.lean); "
            "rows.push({ mine: 1 }); const c = { ...got.contracts[0], extra: 2 }; got.prints[0].seen = true; const { of, since } = got; "
            "return { n: rows.length + c.extra + (got.prints[9999] ? 1 : 0) + JSON.stringify(got).length + (got.prints[0].seen ? of : 0) "
            "+ ('nothing' in got ? 1 : 0) + Object.keys(got).length + `${since}`.length };")
    v = _check(_source("EV-FPR-D0", body))
    assert v.ran and not v.findings, v.findings


@needs_engine
def test_a_members_own_list_is_handed_as_it_is():
    """No mark, no wrapping: a saved program that reads a name a list does not have still runs on the member's chart."""
    rows = _rows()
    given = der.made_up("EV-FCH-D0", rows)
    source = _source("EV-FCH-D0", "return { n: got ? (got.expirations ? 1 : 2) : null };")
    with pytest.raises(ssl.ScriptRefused):
        ssl.run(source, rows, data_columns=given)
    own = {**given, ssl.now_key("EV-FCH-D0"): {k: v for k, v in given[ssl.now_key("EV-FCH-D0")].items() if k != "check"}}
    assert ssl.run(source, rows, data_columns=own)["columns"]["n"][-1] == 2


@needs_engine
def test_nothing_the_run_counted_is_kept():
    v = _check(_source("EV-FPR-D0", "return { n: got ? got.prints.length : null, up: !!got && got.prints.length > 0 };",
                       "n: { type: 'line', label: 'Prints' }, up: { type: 'marker', label: 'Seen' }"))
    assert v.ran and v.facts["events"] == [] and v.record == {} and v.trade_book is None and v.advice == []
    assert set(v.facts) == {*samples.KEPT_FACTS, "events", "lines", "made_up"}, sorted(v.facts)


@needs_engine
def test_a_build_that_draws_nothing_on_samples_is_not_called_empty():
    v = _check(_source("EV-FHL-D0", "return { n: null };", "n: { type: 'line', label: 'Never' }"))
    assert v.ran and not [f for f in v.findings if f.code in dsv.SILENCE_CODES]


@needs_engine
def test_no_real_row_is_read(monkeypatch):
    def real(*a, **k):
        raise AssertionError("the store was read")
    for name in ("build", "held_all"):
        monkeypatch.setattr(chart_pictures, name, real)
    from api.services import ast_data_supply, pine_financial
    monkeypatch.setattr(ast_data_supply, "financial_document", real)
    monkeypatch.setattr(pine_financial, "read", real)
    for did in READERS:
        assert _check(_source(did)).ran


def test_made_prices_are_around_the_members_own():
    for did, key in (("EV-FDB-D0", "price"), ("EV-FPR-D0", "strike")):
        rows = der.made_up(did, _rows(close=2000.0))[ssl.now_key(did)]["items"]
        assert all(1500 < r[key] < 2500 for r in rows)
    leg = der.made_up("EV-FCH-D0", _rows(close=2000.0))[ssl.now_key("EV-FCH-D0")]["items"][1]
    assert 1900 < leg["spot"] < 2100 and all(1000 < c["strike"] < 3000 for c in leg["contracts"])
    base = chart_lists.probe("chain", dt.date(2026, 12, 30))["items"][1]
    assert leg["move"] == pytest.approx(base["move"] * leg["spot"] / 100, rel=0.02) or leg["move"] == pytest.approx(base["move"], rel=0.02)
    day = der.made_up("EV-FDB-D0", _rows())[ssl.now_key("EV-FDB-D0")]["items"][0]["day"]
    assert day == "2026-12-29"


def test_another_read_not_in_hand_keeps_its_own_line():
    class V:
        ran, findings, skipped = True, [], ""
        facts = {"unread": ["EV-FHL-D0", "EV-FOR-D0"], "made_up": ["EV-FHL-D0"]}
    assert samples.said(V) is None
    V.facts = {"unread": ["EV-FCX-D0", "EV-FHL-D0"], "made_up": ["EV-FCX-D0", "EV-FHL-D0"]}
    assert "sample congress trades and headlines, not the real ones" in samples.said(V)
    V.ran = False
    assert samples.said(V) is None


def _example(key):
    lib = json.loads((Path(__file__).parents[1] / "api/data/js_capability_examples.json").read_text(encoding="utf-8"))
    return next(e["source"] for e in lib["programs"] if e["id"] == key)


def _with_items(did, rows, items):
    given = der.made_up(did, rows)
    key = ssl.now_key(did)
    return {**given, key: {**given[key], "items": items, "of": len(items)}}


@needs_engine
def test_prints_every_day_do_not_put_a_label_on_every_bar():
    """AMD had 4 to 17 sweeps of $1M or more in each of eight sessions (the tape, 2026-12-31); the example labelled them all."""
    rows = _rows(120)
    one = der.made_up("EV-FPR-D0", rows)[ssl.now_key("EV-FPR-D0")]["items"][0]
    days = [dt.datetime.fromtimestamp(r["t"], tz=dt.timezone.utc).date().isoformat() for r in rows[-60:]]
    items = [{**one, "day": d, "at": None, "premium": 1e6 + 1e5 * k + n} for k, d in enumerate(days) for n in range(6)]
    drawn = ssl.run(_example("capability-prints"), rows, data_columns=_with_items("EV-FPR-D0", rows, items))["drawings"]
    assert drawn["count"] == 11, drawn["count"]                 # ten labels and the table
    assert drawn["texts"][0]["text"].startswith("$"), drawn["texts"]


@needs_engine
def test_blocks_at_nearly_one_price_are_one_level():
    rows = _rows(120)
    items = der.made_up("EV-FDB-D0", rows)[ssl.now_key("EV-FDB-D0")]["items"][:4]
    assert len(items) == 4
    items = [{**b, "price": p, "dollars": 5e6} for b, p in zip(items, (40.0, 40.1, 40.2, 45.0))]
    drawn = ssl.run(_example("capability-blocks"), rows, data_columns=_with_items("EV-FDB-D0", rows, items))["drawings"]
    assert drawn["count"] == 4, drawn["count"]                  # two levels: a line and its text each
    assert drawn["texts"][0]["text"] == "$15.00M in 3", drawn["texts"]


@needs_engine
def test_every_example_passes_its_own_check():
    lib = json.loads((Path(__file__).parents[1] / "api/data/js_capability_examples.json").read_text(encoding="utf-8"))
    entries = lib if isinstance(lib, list) else next(v for v in lib.values() if isinstance(v, list))
    seen = 0
    for e in entries:
        if any(d in e.get("source", "") for d in READERS):
            seen += 1
            for close in (8.0, 40.0, 900.0):
                v = _check(e["source"], _rows(close=close))
                assert v.ran and not v.findings, (e.get("id") or e.get("key"), close, v.skipped, v.findings)
    assert seen >= 8, seen
