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
  5. ⭐ (2026-11-30) A STARTER THAT READS COMPANY FILINGS (L20) is evaluated the same way with the server's OWN filing
     supply (`ast_data_supply.supply`, the door answering NVIDIA's real SEC filings: `depth_nvda.json`, whose issuer is
     the NVDA of the real bars), against the reference's plain reading of the same filings, and its numbers are the
     filed figures' ratios, checked by hand below.
  6. ⭐ (2026-11-30) A STARTER WRITTEN IN JAVASCRIPT (L14, a stored script document) is run by the server's script lane
     (`script_server_lane.run`, quickjs: CI; skipped where the binding is not installed) over the same real bars, and
     its every column and its drawings agree with an independent flat-base finder written from the same rule.
"""
from __future__ import annotations

import importlib.util
import io
import json
import math
import pathlib
import re
from unittest import mock

import pytest

from api.services import ast_interpret
from tests.test_house_indicators_values import _is_helper, _trees, flat_base_boxes, num, ok, outputs_of, references

ROOT = pathlib.Path(__file__).resolve().parents[1]
HOUSE = json.loads(io.open(ROOT / "app/src/components/chart/house/houseIndicators.json", encoding="utf-8").read())
REAL = json.loads(io.open(ROOT / "tests/fixtures/house/starter_real_bars.json", encoding="utf-8").read())
NVDA, SPY = REAL["bars"]["NVDA"], REAL["bars"]["SPY"]
ASKS = HOUSE["starters"]["asks"]
REFUSED = {r["id"]: r["why"] for r in HOUSE["starters"]["refused"]}
PUBLISHED = [it for it in HOUSE["indicators"] if it.get("starter")]


def _reference_tool():
    spec = importlib.util.spec_from_file_location("house_starter_reference", ROOT / "tools" / "house_starter_reference.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


#: NVIDIA's company-filings document, as the financial door serves it for the fixture issuer
FILINGS = _reference_tool().filings_document("NVDA")

#: smoothed outputs converge on their seed (the reference seeds an average with a simple mean, as the engine may not)
SMOOTHED = {"rsEma", "ext", "ema21", "ema10", "slow", "fast"}


def filings_supply(reads, bars, symbol="NVDA", doc=None):
    """The server's OWN supply of the filing reads (`ast_data_supply.supply`: placed on the first session at or after
    each filing's public instant, lag forms read point in time), the financial door answering `doc`."""
    from api.services import ast_data_supply as fds
    answer = FILINGS if doc is None else doc
    fds.clear_cache()
    try:
        with mock.patch("api.services.pine_financial.read", lambda s, now=None: answer),                 mock.patch("api.services.pine_financial.stage", lambda: "admins"):
            symbols, refused = fds.supply(list(reads), bars, tf="D", symbol=symbol)
    finally:
        fds.clear_cache()
    assert refused == {}, refused
    return symbols


def run(item, key, bars=NVDA, tree=None, doc=None):
    tree = tree if tree is not None else _trees(item["definition"])[key]
    symbols = {"SPY": SPY}
    reads = item["definition"]["meta"].get("formulaDataReads") or []
    if reads:
        symbols.update(filings_supply(reads, bars, doc=doc))
    return [num(x) for x in ast_interpret.interpret(tree, bars, {}, None, None, {"tf": "D", "symbols": symbols})]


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


def test_nothing_is_refused_today():
    # ⭐ (2026-11-30) the last two, L14 (a JavaScript document, the server's script lane) and L20 (company filings, the
    # server's filing supply), are published with their values proved below; a refusal here again is a decision
    assert sorted(REFUSED) == []
    assert sorted(it["starter"] for it in PUBLISHED) == [a["id"] for a in ASKS]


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
    missing = [(it["slug"], k) for it in PUBLISHED for k in outputs_of(it["definition"])
               if k not in references(it["slug"], NVDA, SPY, FILINGS)]
    assert not missing, missing
    # every formula starter's outputs are cases here; a JavaScript starter's are held by its script lane (section 6)
    scripts = {it["slug"] for it in PUBLISHED if it["definition"]["compute"]["kind"] == "script"}
    assert scripts == {"flat_base_box"}
    assert {s for s, _ in CASES} == {it["slug"] for it in PUBLISHED} - scripts


#: ⚠️ WHERE THE LAST 400 NVDA SESSIONS CANNOT ANSWER: NVDA closes below each new 52-week volume day's close within days,
#: so that line has a value on 2 of them. SPY's sessions after the warm-up (bar 520 on) hold it on 169.
WHERE = {"highest_volume_day_52_weeks": ("SPY", 520)}


@pytest.mark.parametrize("slug,key", CASES)
def test_every_bar_agrees_with_the_independent_calculation_on_real_bars(slug, key):
    item = next(i for i in PUBLISHED if i["slug"] == slug)
    sym, start = WHERE.get(slug, ("NVDA", len(NVDA) - 400))  # past every warm-up (the deepest is 832 bars)
    bars = REAL["bars"][sym]
    got = run(item, key, bars)
    exp = references(slug, bars, SPY, FILINGS)[key]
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
                             ("swing_anchored_vwaps", "vwapLow", 350), ("gap_up_on_volume", "gapLevel", 20),
                             ("eps_sales_growth_4q", "epsGrowth3", 380), ("eps_sales_growth_4q", "salesGrowth3", 380)):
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
    # the chart's lane is handed the document the server's supply was handed, and the reference's boxes
    assert committed["filings"]["NVDA"] == json.loads(json.dumps(FILINGS))
    assert set(committed["drawings"]) == {"flat_base_box"} and len(committed["drawings"]["flat_base_box"]) >= 5


def test_the_real_bars_are_what_the_fixture_says():
    assert len(NVDA) == len(SPY) == 1300
    assert [b["t"] for b in NVDA] == [b["t"] for b in SPY]
    assert all(math.isfinite(b["v"]) and b["v"] > 0 for b in NVDA)


# ── 5. L20: company filings, the server's own supply, NVIDIA's real SEC filings ─────────────────────────────────────

L20 = "eps_sales_growth_4q"


def _l20(key, day, doc=None, tree=None):
    item = next(i for i in PUBLISHED if i["slug"] == L20)
    col = run(item, key, tree=tree, doc=doc)
    return col[next(k for k, b in enumerate(NVDA) if b["t"] == day)]


def test_L20_reads_only_filings_and_draws_its_table_top_right():
    d = next(i for i in PUBLISHED if i["slug"] == L20)["definition"]
    assert sorted(d["meta"]["formulaDataReads"]) == sorted(
        ["EV-FED-Q0"] + ["EV-FED-QB%d" % k for k in range(1, 8)] + ["EV-FRV-Q0"] + ["EV-FRV-QB%d" % k for k in range(1, 8)])
    assert d["placement"]["target"] == "price" and all(p.get("hidden") for p in d["plots"])
    cells = [op for op in d["objects"]["ops"] if op["k"] == "cell"]
    assert len(cells) == 15                                 # a header row, and a row per quarter: name, EPS, sales
    create = next(op for op in d["objects"]["ops"] if op["k"] == "create")
    assert create["props"]["position"]["value"] == "top_right"


#: ⭐ HAND-CHECKED against NVIDIA's own filings (diluted EPS in dollars, revenue in $ millions, each quarter as filed,
#: every per-share figure on today's share count after the 2021 4:1 and 2024 10:1 splits):
#:
#:   quarter ended (fiscal)     EPS    revenue  | a year earlier          EPS   revenue  | EPS growth   sales growth
#:   2026-07-26 (Q2 FY2027)     2.46    96,221  | 2025-07-27 (Q2 FY2026)  1.08   46,743  | +127.78%     +105.85%
#:   2026-04-26 (Q1 FY2027)     2.39    81,615  | 2025-04-27 (Q1 FY2026)  0.76   44,062  | +214.47%     +85.23%
#:   2026-01-25 (Q4 FY2026)     1.76    68,127  | 2025-01-26 (Q4 FY2025)  0.90   39,331  | +95.56%      +73.21%
#:   2025-10-26 (Q3 FY2026)     1.30    57,006  | 2024-10-27 (Q3 FY2025)  0.78   35,082  | +66.67%      +62.49%
#:
#: e.g. 2.46 / 1.08 = 2.2778, so +127.78%; 96,221 / 46,743 = 2.0585, so +105.85%. On the chart's last bar (2026-11-13)
#: the newest filing is the Q2 FY2027 10-Q (public 2026-08-27), so the table's four rows are those four quarters.
HAND = {"2026-11-13": {"epsGrowth0": 127.78, "epsGrowth1": 214.47, "epsGrowth2": 95.56, "epsGrowth3": 66.67,
                       "salesGrowth0": 105.85, "salesGrowth1": 85.23, "salesGrowth2": 73.21, "salesGrowth3": 62.49},
        # between the Q3 FY2026 10-Q (public 2025-11-20) and the FY2026 10-K: Q3 leads, and Q2 FY2026 (1.08 against
        # 0.67, 46,743 against 30,040) is the row below it
        "2025-12-01": {"epsGrowth0": 66.67, "epsGrowth1": 61.19, "salesGrowth0": 62.49, "salesGrowth1": 55.60}}


@pytest.mark.parametrize("day,key", [(d, k) for d, row in HAND.items() for k in row])
def test_L20_the_numbers_are_nvidias_filed_figures_checked_by_hand(day, key):
    assert _l20(key, day) == pytest.approx(HAND[day][key], abs=0.005)


def test_L20_a_filing_lands_on_the_session_after_it_became_public():
    """The FY2026 10-K was accepted 2026-02-25 16:42 ET, after the close: that session still leads with Q3 (+66.67%), the
    next one with Q4 (+95.56%)."""
    assert _l20("epsGrowth0", "2026-02-25") == pytest.approx(66.67, abs=0.005)
    assert _l20("epsGrowth0", "2026-02-26") == pytest.approx(95.56, abs=0.005)


def test_L20_a_loss_a_year_earlier_reads_no_growth():
    """A percentage against a loss (or zero) is no growth figure: the row says nothing, never a sign-flipped number."""
    doc = json.loads(json.dumps(FILINGS))
    pts = doc["fields"]["EARNINGS_PER_SHARE_DILUTED:FQ"]["points"]
    next(p for p in pts if p["periodEnd"] == "2025-07-27")["v"] = -0.10
    assert ok(_l20("epsGrowth0", "2026-11-13"))
    assert not ok(_l20("epsGrowth0", "2026-11-13", doc=doc))
    assert not ok(references(L20, NVDA, SPY, doc)["epsGrowth0"][-1])
    assert _l20("salesGrowth0", "2026-11-13", doc=doc) == pytest.approx(105.85, abs=0.005)   # sales untouched


def test_CONTROL_L20_a_table_read_one_quarter_late_is_caught():
    item = next(i for i in PUBLISHED if i["slug"] == L20)
    tree = json.loads(json.dumps(_trees(item["definition"])["epsGrowth0"]).replace('"EV-FED-QB4"', '"EV-FED-QB5"')
                      .replace('"EV-FED-Q0"', '"EV-FED-QB1"'))
    late = {**item, "definition": {**item["definition"], "meta": {**item["definition"]["meta"],
                                                                  "formulaDataReads": ["EV-FED-QB1", "EV-FED-QB5"]}}}
    got = run(late, "epsGrowth0", tree=tree)
    exp = references(L20, NVDA, SPY, FILINGS)["epsGrowth0"]
    assert any(ok(got[i]) and ok(exp[i]) and abs(got[i] - exp[i]) > 1e-6 for i in range(len(NVDA) - 400, len(NVDA)))


# ── 6. L14: a JavaScript document, the server's script lane, an independent flat-base finder ────────────────────────

L14 = "flat_base_box"


def _l14():
    return next(i for i in PUBLISHED if i["slug"] == L14)


def test_L14_is_a_stored_script_document_that_reads_nothing_but_the_chart():
    from api.services import presentation_schema as ps, script_definitions as sd
    d = _l14()["definition"]
    sd.validate(d)
    assert ps.presentation_errors(d) == []
    assert d["compute"]["kind"] == "script" and d["compute"]["data"] == []
    assert "symbols" not in d["compute"] and "timeframes" not in d["compute"]
    assert d["placement"] == {"target": "price"}
    assert [p["key"] for p in d["plots"]] == ["pivot", "baseLow", "baseBars"]
    src = d["compute"]["source"]
    assert "const MIN = 25" in src and "const MAX = 150" in src and src.count("* 1.15") == 2   # the rule checked here


def test_L14_the_reference_finds_bases_and_each_is_the_rule_exactly():
    """Each box the independent finder draws frames a window of 25 to 150 sessions whose highest high is under 15% above
    its lowest low, and no longer window ending on the same bar is (so it is the LONGEST)."""
    cols, boxes = flat_base_boxes(NVDA)
    h, l = [b["h"] for b in NVDA], [b["l"] for b in NVDA]
    assert len(boxes) >= 5 and 40 <= sum(1 for x in cols["baseBars"] if ok(x)) < len(NVDA) // 2
    for b in boxes:
        size = b["right"] - b["left"] + 1
        assert 25 <= size <= 150
        assert b["top"] == max(h[b["left"]:b["right"] + 1]) and b["bottom"] == min(l[b["left"]:b["right"] + 1])
        assert b["top"] < b["bottom"] * 1.15
        if size < 150 and b["left"] > 0:
            assert not max(h[b["left"] - 1:b["right"] + 1]) < min(l[b["left"] - 1:b["right"] + 1]) * 1.15


@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


def _server_run(source):
    from api.services import script_server_lane as ssl
    return ssl.run(source, NVDA)


def test_L14_the_server_script_lane_draws_what_the_reference_says_on_every_bar(qjs):
    r = _server_run(_l14()["definition"]["compute"]["source"])
    cols, boxes = flat_base_boxes(NVDA)
    for key, exp in cols.items():
        got = r["columns"][key]
        assert len(got) == len(NVDA)
        assert not [(NVDA[i]["t"], got[i], exp[i]) for i in range(len(NVDA))
                    if (got[i] is None) != (not ok(exp[i])) or (got[i] is not None and got[i] != exp[i])][:3], key
    # a box and its pivot line for each base, and nothing else
    assert r["drawings"]["count"] == 2 * len(boxes) and r["drawings"]["kinds"] == ["box", "line"]


def test_CONTROL_L14_a_finder_with_another_range_is_caught(qjs):
    src = _l14()["definition"]["compute"]["source"].replace("1.15", "1.2")
    r = _server_run(src)
    cols, _ = flat_base_boxes(NVDA)
    assert any((r["columns"]["baseBars"][i] is None) != (not ok(cols["baseBars"][i])) for i in range(len(NVDA)))
