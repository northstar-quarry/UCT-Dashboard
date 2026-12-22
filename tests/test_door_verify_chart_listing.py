"""⭐⭐ (2026-12-21, set d pine_edit-D004 on JPM 1D) THE SELF-CHECK RUNS A SCRIPT AS THE MEMBER'S DAILY CHART RUNS IT.

A Pine script the chart runs bar by bar starts at the symbol's listing. A daily chart starts there only when its first
bar IS the first trading day; a long-listed name's never is, and that chart refuses the whole script
(``runtime:history-start``). The check ran every such script on a daily chart from its first bar and passed it: across
the saved rig arms 35 builds passed the check and drew nothing on the chart.

* ``listing_history.chart_from_listing``: the chart's own rule, asked of held facts only; ``False`` only on a FINAL
  first-trade decision that the store's own first bar confirms; ``None`` (nothing claimed) otherwise;
* a run that rested on the listing says so (``fromListing``), and where the chart is known not to start there the engine
  is asked again as that chart (``chartFromListing: false``): its refusal is the finding ``chart-refuses``, which the
  lanes already act on. CONTROLS: not known, known true, another timeframe, a run that did not rest on it: one request,
  the answer as it was.
No network. Synthetic script and bars."""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from api.services import listing_history as lh
from api.services import local_bars
from api.services import ticker_ipo
from tests.test_door_verify_every_lane import BARS, engine, prod_bundle  # noqa: F401 -- fixtures by name

CHART = {"sym": "OLD", "tf": "D"}
#: labels kept in a list, and a plot that reads the newest one back: only a bar-by-bar run holds the plot
READS_BACK = ('//@version=5\nindicator("Swing marks", overlay=true, max_labels_count=500)\n'
              'var marks = array.new_label()\nup = close > close[1] and close[1] < close[2]\nif up\n'
              '    array.push(marks, label.new(bar_index, low, "T", style=label.style_label_up))\n'
              '    if array.size(marks) > 10\n        label.delete(array.shift(marks))\n'
              'plot(array.size(marks) > 0 ? label.get_y(array.last(marks)) : na, "Newest mark")\n')
FIRST_BAR = "2025-01-02"                     # `BARS[0]`
FINAL = {"symbol": "OLD", "list_date": "1969-03-05", "first_trade_date": "1969-03-05", "first_trade_final": True}
OFF = dict(FINAL, history_from_first_trade=False)


@pytest.fixture
def facts(monkeypatch):
    """What this pod holds for the symbol: its cached listing answer and its daily store. No provider is reachable."""
    held = {"ipo": None, "bars": list(BARS), "peeks": 0}

    def peek(sym):
        held["peeks"] += 1
        return held["ipo"]

    monkeypatch.setattr(ticker_ipo, "peek", peek)
    monkeypatch.setattr(ticker_ipo, "get_ipo_date", lambda *a, **k: pytest.fail("a provider path was asked"))
    monkeypatch.setattr(local_bars, "read_bars", lambda sym, tf, want: list(held["bars"]) if tf == "D" else [])
    return held


# ── the fact ───────────────────────────────────────────────────────────────────────────────────────────────────────

def test_FALSE_only_on_a_final_decision_the_store_confirms(facts):
    facts["ipo"] = OFF
    assert lh.chart_from_listing("OLD") is False
    assert lh.chart_from_listing("old") is False


@pytest.mark.parametrize("ipo,why", [
    (None, "never asked on this pod"),
    ({"symbol": "OLD", "list_date": None}, "no answer worth the name"),
    (dict(OFF, first_trade_final=False), "still resolving"),
    (FINAL, "a final answer from before the history fact was kept"),
])
def test_CONTROL_not_known_is_none_never_false(facts, ipo, why):
    facts["ipo"] = ipo
    assert lh.chart_from_listing("OLD") is None, why


def test_CONTROL_true_where_the_history_starts_on_the_first_trade(facts):
    facts["ipo"] = dict(FINAL, history_from_first_trade=True)
    assert lh.chart_from_listing("OLD") is True
    # ... and where the store's own first bar is dated on the reference day, whatever the older fact says
    facts["ipo"] = dict(OFF, list_date=FIRST_BAR, first_trade_date=FIRST_BAR)
    assert lh.chart_from_listing("OLD") is True
    facts["ipo"] = dict(FINAL, list_date=FIRST_BAR, first_trade_date=FIRST_BAR)
    assert lh.chart_from_listing("OLD") is True


def test_CONTROL_no_bars_in_the_store_is_not_known(facts):
    facts["ipo"], facts["bars"] = OFF, []
    assert lh.chart_from_listing("OLD") is None
    for bad in (None, "", "  ", 7):
        assert lh.chart_from_listing(bad) is None


def test_the_deepest_page_is_the_charts_own(facts):
    """`fullBarsFor('D')` in the chart, `_DEEP_REQUEST_BARS` in the resolve: one depth, or "first bar" means two things."""
    import pathlib
    import re
    assert lh.CHART_DAILY_DEPTH == ticker_ipo._DEEP_REQUEST_BARS
    js = (pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "utils" / "barsBackfill.js").read_text(encoding="utf-8")
    assert int(re.search(r"case 'D': return (\d+)", js).group(1)) == lh.CHART_DAILY_DEPTH


# ── the check asks again as the member's chart ─────────────────────────────────────────────────────────────────────

RAN = {"ok": True, "lane": "runtime", "fromListing": True, "meta": {"pane": "price", "outputs": {"value": {"type": "line", "label": "Newest mark", "hidden": False}}},
       "columns": {"value": [100.0 + i % 7 for i in range(len(BARS))]}, "prefix": None, "ms": 5, "drawings": {"withheld": []}}
REFUSED = {"ok": False, "skip": "runtime:runtime:history-start",
           "why": "this script is drawn bar by bar from its first bar, and this chart's history is not known to start at the symbol's first bar"}


@pytest.fixture
def stub(monkeypatch, facts):
    seen = {"requests": []}

    def run(request, **k):
        seen["requests"].append(request)
        return dict(REFUSED) if request.get("chartFromListing") is False else dict(seen.get("first") or RAN)

    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", run)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    dsv.SKIPS.clear()
    return seen


def test_THE_FINDING_a_run_from_the_listing_is_asked_again_as_the_chart_that_does_not_start_there(stub, facts):
    facts["ipo"] = OFF
    v = dsv.verify_pine(READS_BACK, "mark each turn up", CHART, runtime_permitted=True)
    assert [r.get("chartFromListing") for r in stub["requests"]] == [None, False]
    assert "chartFromListing" not in stub["requests"][0]
    assert v.ran and [dsv.finding_tag(f) for f in v.findings] == [f"chart-refuses:{dsv.HISTORY_START}"]
    assert v.findings[0].sentence == dsv.REFUSED_SAYS[dsv.HISTORY_START]
    assert dsv.chart_cannot_draw([dsv.finding_tag(f) for f in v.findings])


@pytest.mark.parametrize("ipo,chart,first,why", [
    (None, CHART, None, "the listing is not known here"),
    (dict(FINAL, history_from_first_trade=True), CHART, None, "the chart does start at the listing"),
    (dict(OFF, first_trade_final=False), CHART, None, "not a final decision"),
    (OFF, CHART, {k: v for k, v in RAN.items() if k != "fromListing"}, "the run did not rest on the listing"),
    (OFF, CHART, dict(RAN, fromListing="true"), "only the engine's own true"),
    (OFF, {"sym": "OLD", "tf": "W"}, None, "not a daily chart"),
])
def test_CONTROL_one_request_and_the_answer_as_it_was(stub, facts, ipo, chart, first, why):
    facts["ipo"] = ipo
    if first is not None:
        stub["first"] = first
    v = dsv.verify_pine(READS_BACK, "mark each turn up", chart, runtime_permitted=True)
    assert len(stub["requests"]) == 1 and "chartFromListing" not in stub["requests"][0], why
    assert v.ran and "chart-refuses" not in [f.code for f in v.findings], why


def test_CONTROL_a_run_that_did_not_rest_on_it_asks_no_fact(stub, facts):
    facts["ipo"] = OFF
    stub["first"] = {k: v for k, v in RAN.items() if k != "fromListing"}
    dsv.verify_pine(READS_BACK, "mark each turn up", CHART, runtime_permitted=True)
    assert facts["peeks"] == 0


def test_an_engine_that_cannot_answer_the_second_time_claims_nothing(monkeypatch, stub, facts):
    facts["ipo"] = OFF
    monkeypatch.setattr(dve, "run", lambda request, **k: None if request.get("chartFromListing") is False else dict(RAN))
    v = dsv.verify_pine(READS_BACK, "mark each turn up", CHART, runtime_permitted=True)
    assert not v.ran and not v.findings and not v.facts


# ── the REAL bundle: the engine the member's browser runs ──────────────────────────────────────────────────────────

def test_IT_RUNS_the_script_the_members_chart_refuses_is_caught(engine, facts):
    """⚰️ BEFORE (master): the check passed this script on every daily chart; the chart of a long-listed name refused it."""
    facts["ipo"] = OFF
    v = dsv.verify_pine(READS_BACK, "mark each turn up with a label and plot the newest mark", CHART, runtime_permitted=True)
    assert v.ran, v.skipped
    tags = [dsv.finding_tag(f) for f in v.findings]
    assert dsv.chart_cannot_draw(tags), tags
    assert f"chart-refuses:{dsv.HISTORY_START}" in tags or dsv.PAINT_WITHHELD in tags, tags


def test_IT_RUNS_CONTROL_the_same_script_where_the_chart_starts_at_the_listing_or_it_is_not_known(engine, facts):
    for ipo in (None, dict(FINAL, history_from_first_trade=True), dict(FINAL, list_date=FIRST_BAR, first_trade_date=FIRST_BAR)):
        facts["ipo"] = ipo
        v = dsv.verify_pine(READS_BACK, "mark each turn up with a label and plot the newest mark", CHART, runtime_permitted=True)
        assert v.ran, v.skipped
        assert not dsv.chart_cannot_draw([dsv.finding_tag(f) for f in v.findings]), (ipo, [f.code for f in v.findings])
        assert v.facts.get("bars") == len(BARS) and v.facts.get("lines") == 1
