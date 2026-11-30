"""⭐ THE STARTER LIBRARY (A2, owner-approved 2026-11-29): twenty asks, each PUBLISHED in the UCT tab or REFUSED by name.

`app/src/components/chart/house/houseIndicators.json` carries the twenty asks (`starters.asks`), the house entries that
answer them (`starter: "L01"` ...) and the asks that are not published, each with its reason (`starters.refused`).
This file holds:

  1. THE PARTITION IS TOTAL: every ask is published exactly once or refused with a reason, never both, never neither
     (an ask nobody decided about reds here by name). A refused ask has no stand-in in the set.
  2. EVERY PUBLISHED STARTER AGREES WITH AN INDEPENDENT CALCULATION ON REAL BARS: the server's own evaluator
     (`ast_interpret.interpret`) over 1,300 real NVDA sessions (and SPY for the relative strength reads), bar by bar,
     against `test_house_indicators_values.references`, plain Python written from what each indicator says it does.
     The synthetic-bar half of the same check is `test_house_indicators_values.py`.
  3. THE COLOURS ARE THE ASK'S: an indicator whose ask is a colour (extension, volume, inside / outside bars, the
     10/21 EMA trend) paints the colour the ask names on exactly the bars the reference says.
  4. THE H5 MARKS ARE TRUE: each `meta.expectations` mark says what the independent reference says on that bar.
"""
from __future__ import annotations

import io
import json
import math
import pathlib
import re

import pytest

from api.services import ast_interpret
from tests.test_house_indicators_values import _is_helper, _trees, num, ok, references

ROOT = pathlib.Path(__file__).resolve().parents[1]
HOUSE = json.loads(io.open(ROOT / "app/src/components/chart/house/houseIndicators.json", encoding="utf-8").read())
REAL = json.loads(io.open(ROOT / "tests/fixtures/house/starter_real_bars.json", encoding="utf-8").read())
NVDA, SPY = REAL["bars"]["NVDA"], REAL["bars"]["SPY"]
ASKS = HOUSE["starters"]["asks"]
REFUSED = {r["id"]: r["why"] for r in HOUSE["starters"]["refused"]}
PUBLISHED = [it for it in HOUSE["indicators"] if it.get("starter")]

#: smoothed outputs converge on their seed (the reference seeds an average with a simple mean, as the engine may not)
SMOOTHED = {"rsEma", "ext", "ema21", "ema10", "slow", "fast"}


def run(item, key, bars=NVDA):
    tree = _trees(item["definition"])[key]
    return [num(x) for x in ast_interpret.interpret(tree, bars, {}, None, None, {"tf": "D", "symbols": {"SPY": SPY}})]


# ── 1. the partition ──────────────────────────────────────────────────────────

def test_twenty_asks_each_with_a_theme_and_its_words():
    assert [a["id"] for a in ASKS] == [f"L{i:02d}" for i in range(1, 21)]
    assert all(a["theme"].strip() and len(a["ask"]) > 30 for a in ASKS)


def test_every_ask_is_published_once_or_refused_by_name_never_both():
    published = [it["starter"] for it in PUBLISHED]
    assert len(published) == len(set(published)), "an ask answered twice"
    ids = {a["id"] for a in ASKS}
    assert set(published) <= ids and set(REFUSED) <= ids
    assert not set(published) & set(REFUSED), "an ask both published and refused"
    assert set(published) | set(REFUSED) == ids, f"undecided: {sorted(ids - set(published) - set(REFUSED))}"
    for lid, why in REFUSED.items():
        assert why.startswith("Not published.") and len(why) > 80, lid


def test_what_is_refused_today_is_L14_and_L20():
    # the two asks this engine cannot answer correctly today; a change here is a decision, not a drift
    assert sorted(REFUSED) == ["L14", "L20"]


def test_a_published_starter_names_itself_in_a_members_words():
    for it in PUBLISHED:
        assert it["name"] == it["definition"]["meta"]["name"], it["slug"]
        assert it["definition"]["id"] == f"house_{it['slug']}"
        s = it["summary"]
        assert 30 < len(s) <= 200 and s.endswith("."), (it["slug"], s)
        assert "—" not in s and "—" not in it["name"], f"{it['slug']}: an em dash in member-facing words"


# ── 2. every published starter, on real bars ─────────────────────────────────

CASES = [(it["slug"], key) for it in PUBLISHED for key in _trees(it["definition"]) if not _is_helper(key)]


def test_every_published_output_has_a_reference():
    missing = [(s, k) for s, k in CASES if k not in references(s, NVDA, SPY)]
    assert not missing, missing


#: ⚠️ WHERE THE LAST 400 NVDA SESSIONS CANNOT ANSWER: NVDA closes below each new 52-week volume day's close within days,
#: so that line has a value on 2 of them. SPY's sessions after the warm-up (bar 520 on) hold it on 169.
WHERE = {"highest_volume_day_52_weeks": ("SPY", 520)}


@pytest.mark.parametrize("slug,key", CASES)
def test_every_bar_agrees_with_the_independent_calculation_on_real_bars(slug, key):
    item = next(i for i in PUBLISHED if i["slug"] == slug)
    sym, start = WHERE.get(slug, ("NVDA", len(NVDA) - 400))  # past every warm-up (the deepest is 832 bars)
    bars = REAL["bars"][sym]
    got = run(item, key, bars)
    exp = references(slug, bars, SPY)[key]
    tail = range(start, len(bars))
    both = [i for i in tail if ok(got[i]) and ok(exp[i])]
    assert len(both) >= 40, f"only {len(both)} comparable bars: the check would prove nothing"
    assert not [i for i in tail if ok(got[i]) != ok(exp[i])][:3], "the two disagree about WHICH bars have a value"
    slack = 5e-4 if key in SMOOTHED else 0.0
    bad = [(bars[i]["t"], got[i], exp[i]) for i in both
           if abs(got[i] - exp[i]) > 1e-6 * max(1.0, abs(exp[i])) + slack * max(1.0, abs(exp[i]))]
    assert not bad, bad[:3]


def test_the_new_starters_draw_on_real_bars_and_their_events_happen():
    """A line that never draws, or a mark that never fires, would agree with anything."""
    for slug, key, least in (("trailing_stop_21_ema", "stop", 100), ("highest_volume_day_52_weeks", "level", 40),
                             ("avwap_highest_volume_60", "avwap", 350), ("swing_anchored_vwaps", "vwapHigh", 350),
                             ("swing_anchored_vwaps", "vwapLow", 350), ("gap_up_on_volume", "gapLevel", 20)):
        item = next(i for i in PUBLISHED if i["slug"] == slug)
        sym, start = WHERE.get(slug, ("NVDA", len(NVDA) - 400))
        assert sum(1 for x in run(item, key, REAL["bars"][sym])[start:] if ok(x)) >= least, (slug, key)
    for slug, key in (("highest_volume_day_52_weeks", "hvDay"), ("gap_up_on_volume", "gapSignal"),
                      ("relative_strength_vs_spy", "rsNewHigh")):
        item = next(i for i in PUBLISHED if i["slug"] == slug)
        fired = [x for x in run(item, key)[-400:] if ok(x)]
        assert 0 < sum(fired) < len(fired), (slug, key)


def test_the_trailing_stop_only_moves_up_within_one_run():
    item = next(i for i in PUBLISHED if i["slug"] == "trailing_stop_21_ema")
    stop = run(item, "stop")
    steps = [(i, stop[i - 1], stop[i]) for i in range(1, len(stop)) if ok(stop[i - 1]) and ok(stop[i])]
    assert len(steps) > 100
    # a run that continues never steps down (a new run starts after a bar with no stop)
    assert not [s for s in steps if s[2] < s[1] - 1e-9][:3]


def test_CONTROL_a_stop_that_ignores_the_ratchet_is_caught():
    """The real-bar check can fail: the same stop WITHOUT its ratchet (`max(self, highest close - 2 ATR)` becomes the
    bare `highest close - 2 ATR`, free to fall when the ATR widens) disagrees with the reference on real bars."""
    item = next(i for i in PUBLISHED if i["slug"] == "trailing_stop_21_ema")
    tree = _trees(item["definition"])["stop"]
    loose = json.loads(json.dumps(tree))

    def drop_ratchet(n):
        if isinstance(n, dict):
            if (n.get("type") == "call" and n.get("name") == "max" and n["args"][0] == {"type": "series", "name": "self"}
                    and n["args"][1].get("name") == "-"):
                return drop_ratchet(n["args"][1])
            return {k: drop_ratchet(v) for k, v in n.items()}
        if isinstance(n, list):
            return [drop_ratchet(x) for x in n]
        return n
    loose = drop_ratchet(loose)
    assert loose != tree
    got = [num(x) for x in ast_interpret.interpret(loose, NVDA, {}, None, None, {"tf": "D"})]
    exp = references("trailing_stop_21_ema", NVDA, SPY)["stop"]
    assert any(ok(got[i]) and ok(exp[i]) and abs(got[i] - exp[i]) > 1e-6 for i in range(len(NVDA) - 400, len(NVDA)))


# ── 3. the colours the asks name ─────────────────────────────────────────────

#: slug -> (the output or paint the colours ride, the colours in order, which reference outputs choose each colour)
COLOURS = {
    "atr_extension": ("ext", ["#F23645", "#FF9800"], lambda R, i: 0 if R["ext"][i] > 7 else 1 if R["ext"][i] > 4 else 2),
    "volume_with_50_average": ("vol", ["#2962FF", "#E91E63"], lambda R, i: 0 if R["upSurge"][i] == 1 else 1 if R["downSurge"][i] == 1 else 2),
    "inside_outside_bars": (None, ["#787B86", "#9C27B0"], lambda R, i: 0 if R["insideBar"][i] == 1 else 1 if R["outsideBar"][i] == 1 else 2),
    "ema_10_21_trend": ("slow", ["#089981", "#F23645"], lambda R, i: 0 if R["bull"][i] == 1 else 1 if R["bear"][i] == 1 else 2),
}


@pytest.mark.parametrize("slug", sorted(COLOURS))
def test_each_bar_is_painted_the_colour_its_ask_names(slug):
    item = next(i for i in PUBLISHED if i["slug"] == slug)
    d = item["definition"]
    plot_key, palette, choose = COLOURS[slug]
    if plot_key:
        holder = next(p for p in d["plots"] if p["key"] == plot_key)
    else:
        holder = next(p for p in d.get("paints") or [] if p["kind"] == "barcolor")
    assert holder["colorPalette"][:len(palette)] == palette, holder["colorPalette"]
    column = holder["colorMode"].split(":", 1)[1]
    got = run(item, column)
    R = references(slug, NVDA, SPY)
    lead = next(k for k in R if not _is_helper(k))
    idx = [i for i in range(len(NVDA) - 400, len(NVDA)) if ok(got[i]) and all(ok(v[i]) for v in R.values() if isinstance(v, list))]
    assert len(idx) > 300, (slug, lead)
    want = {i: choose(R, i) for i in idx}
    assert {want[i] for i in idx} == {0, 1, 2}, "every colour is used on these bars"
    assert not [(NVDA[i]["t"], got[i], want[i]) for i in idx if got[i] != want[i]][:3]


def test_the_rs_new_high_is_a_blue_dot_on_the_line():
    d = next(i for i in PUBLISHED if i["slug"] == "relative_strength_vs_spy")["definition"]
    p = next(p for p in d["plots"] if p["key"] == "rsNewHigh")
    assert p["style"] == "markers" and p["marker"]["shape"] == "circle" and p["marker"]["position"] == "inBar"
    colour = p["color"][1:] if p["color"].startswith("$") else None
    assert next(i["default"] for i in d["inputs"] if i["key"] == colour).upper() == "#2962FF"
    assert d["placement"]["target"] == "pane"                 # the line is in a lower pane


def test_the_ema_trend_grey_is_the_third_colour():
    d = next(i for i in PUBLISHED if i["slug"] == "ema_10_21_trend")["definition"]
    pal = next(p for p in d["plots"] if p["key"] == "slow")["colorPalette"]
    assert pal == ["#089981", "#F23645", "#787B86"]          # green, red, grey otherwise


# ── 4. the H5 marks ──────────────────────────────────────────────────────────

MARKED = [(it["slug"], m) for it in PUBLISHED for m in it["definition"]["meta"].get("expectations") or []]


def test_every_indicator_that_marks_events_carries_marks_both_ways():
    events = {"distribution_day_count": {"isDD"}, "follow_through_day": {"ftd"}, "relative_strength_vs_spy": {"rsNewHigh"},
              "rs_new_high_vs_spy": {"sig"}, "highest_volume_day_52_weeks": {"hvDay"}, "gap_up_on_volume": {"gapSignal"},
              "inside_outside_bars": {"insideBar", "outsideBar"}}
    for slug, outputs in events.items():
        marks = [m for s, m in MARKED if s == slug]
        for o in outputs:
            assert {m["expect"] for m in marks if m["output"] == o} == {True, False}, (slug, o)


@pytest.mark.parametrize("slug,mark", MARKED, ids=[f"{s}:{m['output']}:{m['t']}" for s, m in MARKED])
def test_every_mark_says_what_the_reference_says_on_its_bar(slug, mark):
    bars = REAL["bars"][mark["symbol"]]
    assert mark["tf"] == "D" and re.fullmatch(r"\d{4}-\d{2}-\d{2}", mark["t"])
    i = next(k for k, b in enumerate(bars) if b["t"] == mark["t"])
    ref = references(slug, bars, SPY)[mark["output"]][i]
    assert ok(ref) and (ref == 1.0) is mark["expect"]
    item = next(x for x in PUBLISHED if x["slug"] == slug)
    assert (run(item, mark["output"], bars)[i] == 1.0) is mark["expect"]


def test_the_reference_the_chart_lane_is_held_to_is_the_reference_today():
    """`IndicatorHouseTab.starters.test.jsx` holds the chart's own lane to this file; it is the independent reference,
    recomputed, so it cannot go stale."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("house_starter_reference", ROOT / "tools" / "house_starter_reference.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    committed = json.loads(io.open(ROOT / "tests/fixtures/house/starter_reference_values.json", encoding="utf-8").read())
    assert committed == json.loads(json.dumps(mod.build()))
    assert set(committed["values"]) == {it["slug"] for it in PUBLISHED}


def test_the_real_bars_are_what_the_fixture_says():
    assert len(NVDA) == len(SPY) == 1300
    assert [b["t"] for b in NVDA] == [b["t"] for b in SPY]
    assert all(math.isfinite(b["v"]) and b["v"] > 0 for b in NVDA)
