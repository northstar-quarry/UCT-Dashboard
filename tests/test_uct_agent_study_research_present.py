"""Professional study answers (owner live test 2026-12-03): a study answer is quantitative research, not a raw query dump.

Families, each general (never this prompt's words):
  * FORMAT: every shown cell is formatted by its declared measure type (percent, percentage points, count, ratio,
    price, z-score, date), never a raw float; every column has a human label from ONE label source (display.py).
  * SUMMARY: a deterministic, server-side block per outcome column (each field x each horizon): N, mean, median,
    % positive, the middle half, the lowest and highest with their dates. Computed by code, never by a model.
  * INTERPRETATION: plain-language lines grounded ONLY in the computed summary (a guard drops any line with a number
    the summary does not hold), with sample-size caveats.
  * PROXIES: a series that stands in for what the member named (SPY for the S&P 500) is DECLARED in the catalog and
    disclosed in the answer.
  * WINDOW: the events' count and first / last dates, stated.
All data here is the series fixtures' made-up data; no real market value is used or printed.
"""
from __future__ import annotations

import re
import statistics

import pytest

from api.services.uct_agent.study import catalog, present
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
from tests.test_uct_agent_study_examples import _ask, _cal, _breadth_rows  # noqa: F401
from tests.test_uct_agent_study_series import SPY_DAY, world  # noqa: F401 — fixture used by name

pytestmark = pytest.mark.usefixtures("study_datasets_listed")

FIELDS = ["pct_above_50sma", "net_new_high_low"]
OWNER = {"v": 1, "nodes": [
    {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -3}, "episodes": "all"}},
    {"id": "n2", "op": "forward", "in": {"s": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": FIELDS}, "at": "$n1"},
     "args": {"horizons": [{"sessions": 20}, {"sessions": 5}], "kind": "change", "entry": "event_close"}},
    {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "pct_above_50sma.20s"}}],
    "show": {"tables": ["$n2", "$n3"], "summary": "stats.v1"}}

#: a raw float artifact: three or more decimals, or an exponent
RAW_FLOAT = re.compile(r"\d\.\d{3,}|\de[+-]?\d")
#: an internal key: snake_case or a horizon code such as `.20s`
INTERNAL = re.compile(r"[a-z]+_[a-z0-9_]+|\.\d+[sdm]\b")
NUM = re.compile(r"\d[\d,]*(?:\.\d+)?")


def _research(monkeypatch, plan=OWNER, turn="t-rp"):
    out, tables, _s = _ask(monkeypatch, plan, turn)
    ans = out["data"]["answer"]
    assert "research" in ans, sorted(ans)
    return ans, ans["research"], tables


def _strings(x):
    if isinstance(x, str):
        yield x
    elif isinstance(x, dict):
        for v in x.values():
            yield from _strings(v)
    elif isinstance(x, list):
        for v in x:
            yield from _strings(v)


# ── SUMMARY ────────────────────────────────────────────────────────────────────────────────────────────────────

def test_summary_block_per_field_and_horizon_computed_server_side(world, monkeypatch):
    ans, r, tables = _research(monkeypatch)
    s = r["summary"]
    keys = [c["key"] for c in s["columns"]]
    # (2026-12-05, owner: numbers never break awkwardly; n in its own column) the cases and the cases up are their own
    # columns beside a bare percent, and the dates of the lowest / highest are their own columns, never inside a value cell
    assert keys == ["measure", "n", "up", "positive", "median", "mean", "middle", "low", "high", "low_on", "high_on"]
    assert all(c["label"] and not INTERNAL.search(c["label"]) for c in s["columns"])
    assert len(s["rows"]) == len(FIELDS) * 2                     # each field x each horizon
    # independent: the 20-session change of % above 50-day MA after each event, from the fixture's own generator
    fwd = tables["n2"]
    vals = [row["pct_above_50sma.20s"] for row in fwd.rows if row["pct_above_50sma.20s"] is not None]
    row = s["rows"][0]
    assert "50-Day MA" in row["measure"] and "20 sessions" in row["measure"]
    assert row["n"] == str(len(vals))
    pos = sum(1 for v in vals if v > 0)
    assert row["positive"] == f"{pos / len(vals) * 100:.0f}%" and row["up"] == f"{pos:,d}"
    assert row["median"] == f"{statistics.median(vals):+.2f} pp"     # a percent field's change is percentage points
    assert row["mean"] == f"{statistics.fmean(vals):+.2f} pp"
    assert row["low"] == f"{min(vals):+.2f} pp" and row["high"] == f"{max(vals):+.2f} pp"
    assert re.fullmatch(r"\w{3} \d{1,2}, \d{4}", row["low_on"]) and re.fullmatch(r"\w{3} \d{1,2}, \d{4}", row["high_on"])
    # a count field's change is a signed count, never a percent
    cnt = next(x for x in s["rows"] if "Highs-Lows" in x["measure"])
    assert not cnt["median"].endswith(("%", "pp"))
    for text in _strings(s):
        assert not RAW_FLOAT.search(text), text


def test_window_and_proxy_are_disclosed(world, monkeypatch):
    _ans, r, tables = _research(monkeypatch, turn="t-rp-w")
    dates = [row["date"] for row in tables["n1"].rows]
    w = r["window"]
    assert w["events"] == len(dates) and w["first"] == dates[0] and w["last"] == dates[-1]
    assert str(len(dates)) in w["text"] and dates[0][:4] in w["text"] and dates[-1][:4] in w["text"]
    assert not re.search(r"\d{4}-\d{2}-\d{2}", w["text"])          # readable dates, not ISO keys
    assert "Using SPY (S&P 500 ETF) as the S&P 500 stand-in." in r["proxies"], r["proxies"]


def test_proxies_are_declared_in_the_catalog_not_per_prompt():
    assert catalog.proxy_of("price.daily", {"symbol": "SPY"})["stands_for"] == "S&P 500"
    assert catalog.proxy_of("price.daily", {"symbol": "QQQ"}) is not None
    assert catalog.proxy_of("price.daily", {"symbol": "AAPL"}) is None
    assert catalog.proxy_of("breadth.daily", {"universe": "us"}) is None
    plan = {"nodes": [{"id": "n1", "op": "read", "in": {"s": {"ds": "price.daily", "key": {"symbol": "QQQ"}, "field": "close"}}}]}
    lines = present.proxy_lines(plan)
    assert len(lines) == 1 and "QQQ" in lines[0] and "Nasdaq-100" in lines[0]
    assert present.proxy_lines({"nodes": [{"id": "n1", "op": "read", "in": {"s": {"ds": "price.daily", "key": {"symbol": "AAPL"}, "field": "close"}}}]}) == []


# ── INTERPRETATION ─────────────────────────────────────────────────────────────────────────────────────────────

def test_interpretation_answers_from_the_summary_only(world, monkeypatch):
    _ans, r, _t = _research(monkeypatch, turn="t-rp-i")
    lines = r["interpretation"]
    assert lines and any("20 sessions" in x for x in lines)
    allowed = set()
    for text in list(_strings(r["summary"])) + [r["window"]["text"]]:
        allowed |= {t.replace(",", "") for t in NUM.findall(text)}
    for x in lines:
        for t in NUM.findall(x):
            assert t.replace(",", "") in allowed, (t, x)
        assert not INTERNAL.search(x), x


def test_grounding_guard_drops_a_line_with_an_invented_number():
    from api.services.uct_agent.study import display as D
    kept = D.grounded(["Rose in 7 of 10 cases (70%).", "It will rise 12.5% next month."], ["7", "10", "70%"])
    assert kept == ["Rose in 7 of 10 cases (70%)."]


def test_coverage_counts_are_disclosed_by_cause():
    """The research-dates fields (expected names: too_recent, before_history, missing, overlapping), each its own line."""
    from api.services.uct_agent.study import display as D
    lines = D.caveats([], None, {"too_recent": 1, "before_history": 2, "missing": 0, "overlapping": 3})
    text = " ".join(lines)
    assert "1 event(s) too recent to measure" in text and "2 event(s) before that series' history starts" in text
    assert "3 event(s) whose window starts inside an earlier event's window" in text and "missing data" not in text


def test_small_sample_caveat(world, monkeypatch):
    plan = {**OWNER, "nodes": [{**OWNER["nodes"][0], "args": {**OWNER["nodes"][0]["args"], "last": 4}}] + OWNER["nodes"][1:]}
    _ans, r, _t = _research(monkeypatch, plan, turn="t-rp-s")
    assert any("sample" in c.lower() for c in r["caveats"]), r["caveats"]


# ── FORMAT + LABELS: every shown table ─────────────────────────────────────────────────────────────────────────

def test_shown_tables_are_labelled_and_formatted(world, monkeypatch):
    ans, _r, _t = _research(monkeypatch, turn="t-rp-f")
    for page in ans["tables"]:
        assert page["cells"] and len(page["cells"]) == len(page["rows"])
        for c in page["columns"]:
            assert c["label"] and not INTERNAL.search(c["label"]), c
        for row in page["cells"]:
            assert len(row) == len(page["columns"])
            for cell in row:
                assert isinstance(cell, str) and not RAW_FLOAT.search(cell), cell
                assert not re.fullmatch(r"\d{4}-\d{2}-\d{2}", cell), cell
    # the stats table names the measure by its label, never its key
    st = ans["tables"][1]
    ci = [c["key"] for c in st["columns"]].index("column")
    assert all("." not in row[ci] and "_" not in row[ci] for row in st["cells"])
    # the member text names the measure by label too
    assert not any(INTERNAL.search(x) for x in ans["text"]), ans["text"]


def test_format_by_measure_type():
    from api.services.uct_agent.study import display as D
    assert D.fmt(1.23456, "percent", signed=True) == "+1.23%"
    assert D.fmt(-0.3333333, "pp", signed=True) == "-0.33 pp"
    assert D.fmt(1234.0, "count") == "1,234"
    assert D.fmt(12.0, "count", signed=True) == "+12"
    assert D.fmt(1.23456, "ratio") == "1.23"
    assert D.fmt(4321.987, "price") == "4,321.99"
    assert D.fmt(-1.9876, "zscore") == "-1.99"
    assert D.fmt(None, "percent") == "—"
    assert D.fmt_date("2020-03-09") == "Mar 9, 2020"
    assert D.fmt_kind({"type": "percent", "unit": "percent_change"}) == "percent"
    assert D.fmt_kind({"type": "number", "measure": "change", "of_unit": "percent"}) == "pp"
    assert D.fmt_kind({"type": "number", "measure": "change", "of_unit": "count"}) == "count"
    assert D.fmt_kind({"type": "number", "unit": "price_units"}) == "price"
    assert D.fmt_kind({"type": "date"}) == "date"


def test_one_label_source():
    from api.services.uct_agent.study import display as D
    assert D.label({"key": "lvl.20s", "measure": "change", "of_label": "% of Stocks Above 50-Day MA",
                    "horizon": "20 sessions", "direction": "after"}) == "% of Stocks Above 50-Day MA: change over the next 20 sessions"
    assert D.label({"key": "entry"}) == "Entry date"
    assert D.label({"key": "hit_rate"}) == "Hit rate"
    assert D.label({"key": "some_new_field"}) == "Some new field"          # never the raw key
    assert D.label({"key": "day_pct", "label": "one-day change, close vs the previous close (%)"}).startswith("One-day")


def test_nothing_new_reaches_the_model(world, monkeypatch):
    """The model-bound handle is unchanged: {type} at `none` (breadth / price sources), never a label, cell or summary."""
    out, _t, _s = _ask(monkeypatch, OWNER, "t-rp-m")
    from api.services.uct_agent.study.store import STORE
    for n in out["data"]["nodes"]:
        h = n["handle"]
        assert set(h) - {"isolated"} == {"type", "ref", "columns", "rowCount", "digest", "level"}
        assert all(set(c) - {"isolated"} <= {"key", "type", "unit"} for c in h["columns"])
        assert STORE.describe(7, h["ref"], for_model=True) == {"type": h["type"]}
    assert out["isolated"] is True


# ── the window used, coverage by cause, skipped overlaps (merged with research-dates, #3820) ──────────────────

def test_window_sentence_in_the_members_terms(world, monkeypatch):
    plan = {**OWNER, "dates": {"from": "2015"}}
    _ans, r, tables = _research(monkeypatch, plan, turn="t-rp-wd")
    w = r["window"]
    dates = [row["date"] for row in tables["n1"].rows]
    assert dates and dates[0] >= "2015-01-01"
    assert w["text"].startswith("Since 2015: "), w["text"]
    assert f"events from {present.D.fmt_date(dates[0])} to {present.D.fmt_date(dates[-1])}" in w["text"]
    used = tables["n1"].meta["window_used"]
    assert f"(searched {present.D.fmt_date(used['from'])} to {present.D.fmt_date(used['to'])})" in w["text"]
    assert not re.search(r"\d{4}-\d{2}-\d{2}", w["text"])
    # no dates asked: the same sentence without the member's words
    _a2, r2, _t2 = _research(monkeypatch, OWNER, turn="t-rp-wd2")
    assert r2["window"]["text"].startswith("Events from ") and "(searched " in r2["window"]["text"]


def test_asked_words():
    from api.services.uct_agent.study import display as D
    assert D.asked_words({"from": "2015"}) == "Since 2015"
    assert D.asked_words({"after": "2020-03"}) == "After Mar 2020"
    assert D.asked_words({"from": "2015-08-24", "to": "2020"}) == "From Aug 24, 2015 through 2020"
    assert D.asked_words({"before": "2010"}) == "Before 2010"
    assert D.asked_words({"from": "-5Y"}) == "Over the last 5 years"
    assert D.asked_words({"from": "-1Y", "to": "today"}) == "Over the last year"
    assert D.asked_words(None) is None


def test_coverage_from_the_outcome_tables_meta_all_four():
    """Made-up result: the forward table's meta["coverage"] (research-dates' field) holds all four causes."""
    from api.services.uct_agent.study.ops import Table
    cols = [{"key": "date", "type": "date", "role": "event"},
            {"key": "x.5s", "type": "number", "measure": "change", "of": "x", "of_label": "Made-up level",
             "of_unit": "percent", "horizon": "5 sessions", "direction": "after"}]
    rows = [{"date": f"2019-0{m}-10", "x.5s": v} for m, v in ((1, 1.0), (2, -2.0), (3, 3.0), (4, None))]
    t = Table(type="table", columns=cols, rows=rows, meta={"coverage": {"too_recent": 1, "before_history": 2,
                                                                        "missing": 3, "overlapping": 4}})
    nodes = [{"id": "n2", "op": "forward", "status": "ok", "counts": {}, "handle": {"ref": "rs:x:n2"}}]
    plan = {"nodes": [{"id": "n2", "op": "forward", "in": {}}], "show": {"tables": ["$n2"], "summary": "tables.v1"}}
    r = present.research(plan, nodes, {"n2": t}, None)
    text = " ".join(r["caveats"])
    for want in ("1 event(s) too recent to measure", "2 event(s) before that series' history starts",
                 "3 event(s) with missing data", "4 event(s) whose window starts inside an earlier event's window"):
        assert want in text, (want, text)


def test_coverage_end_to_end_reads_forward_meta(world, monkeypatch):
    _ans, r, tables = _research(monkeypatch, turn="t-rp-cov")
    cov = tables["n2"].meta["coverage"]
    text = " ".join(r["caveats"])
    for k, words in (("too_recent", "too recent to measure"), ("overlapping", "earlier event's window")):
        if cov[k]:
            assert f"{cov[k]} event(s) {words}" in text or f"{cov[k]} event(s) whose window starts inside an {words}" in text, (k, text)
    assert cov["overlapping"] >= 1                      # the fixture's March 2020 run overlaps


def test_non_overlapping_says_how_many_were_skipped(world, monkeypatch):
    n2 = {**OWNER["nodes"][1], "args": {**OWNER["nodes"][1]["args"], "non_overlapping": True}}
    plan = {**OWNER, "nodes": [OWNER["nodes"][0], n2, OWNER["nodes"][2]]}
    out, tables, _s = _ask(monkeypatch, plan, "t-rp-no")
    skipped = next(n for n in out["data"]["nodes"] if n["id"] == "n2")["counts"]["skipped_overlapping"]
    assert skipped >= 1
    caveats = " ".join(out["data"]["answer"]["research"]["caveats"])
    assert f"{skipped} overlapping event(s) were skipped" in caveats, caveats


# ── interpretation: one count, per-figure binding (re-verification of 7598fc1c36) ─────────────────────────────

def test_interpretation_counts_are_the_summarys_n_and_say_why_the_window_differs(world, monkeypatch):
    n2 = {**OWNER["nodes"][1], "args": {**OWNER["nodes"][1]["args"], "horizons": [{"sessions": 30}]}}
    plan = {**OWNER, "nodes": [OWNER["nodes"][0], n2, {**OWNER["nodes"][2], "args": {"of": "pct_above_50sma.30s"}}]}
    _ans, r, tables = _research(monkeypatch, plan, turn="t-rp-n")
    events = len(tables["n1"].rows)
    n = sum(1 for row in tables["n2"].rows if row["pct_above_50sma.30s"] is not None)
    assert n < events                                   # the last fixture event is too recent for 30 sessions
    line = r["interpretation"][0]
    assert f"of {events} qualifying days, {n} had a complete window of 30 sessions" in line, line
    assert re.search(rf"up in \d+ of {n} cases", line), line
    assert f"the {events} qualifying days," not in line


def test_interpretation_without_a_gap_states_one_count(world, monkeypatch):
    _ans, r, tables = _research(monkeypatch, turn="t-rp-n1")
    events = len(tables["n1"].rows)
    line = r["interpretation"][0]
    assert f"after {events} qualifying days" in line and f"of {events} cases" in line and "complete window" not in line


def test_guard_binds_each_number_to_a_figure_not_to_labels_or_dates():
    from api.services.uct_agent.study import display as D
    figs = [{"what": "hit", "value": "7"}, {"what": "n", "value": "10"}, {"what": "share", "value": "70%"}]
    names = ["% of Stocks Above 50-Day MA", "20 sessions"]
    ok = "% of Stocks Above 50-Day MA rose over the next 20 sessions: up in 7 of 10 cases (70%)."
    assert D.grounded([ok], figs, names) == [ok]
    # an invented number that happens to appear in a LABEL is still dropped
    assert D.grounded(["% of Stocks Above 50-Day MA rose: up in 7 of 10 cases, by 50 on average."], figs, names) == []
    # ... and one that happens to appear in a DATE (a window line's year or day) too: dates are no source of numbers
    assert D.grounded(["Up in 7 of 10 cases since 2015."], figs, names) == []
    assert D.grounded(["Up in 7 of 10 cases, 24 more."], figs + [{"what": "low_date", "value": "Mar 24, 2020"}], names) == []
    # a figure must match AS DISPLAYED: 70 is not 70.4
    assert D.grounded(["Up in 7 of 10 cases (70.4%)."], figs, names) == []


def test_skipped_overlapping_is_in_meta_coverage(world, monkeypatch):
    n2 = {**OWNER["nodes"][1], "args": {**OWNER["nodes"][1]["args"], "non_overlapping": True}}
    out, tables, _s = _ask(monkeypatch, {**OWNER, "nodes": [OWNER["nodes"][0], n2, OWNER["nodes"][2]]}, "t-rp-sk")
    skipped = next(n for n in out["data"]["nodes"] if n["id"] == "n2")["counts"]["skipped_overlapping"]
    assert tables["n2"].meta["coverage"]["skipped_overlapping"] == skipped >= 1


def test_a_period_field_label_names_its_period(monkeypatch):
    """A catalog label with the period written as N ("% from its N-day SMA") is shown with the plan's period."""
    from api.services.uct_agent.study import series as S
    from api.services.uct_agent.study import today as T
    days = [d for d in T.calendar_through("2026-11-25") if d >= "2026-10-01"]
    monkeypatch.setattr(S, "_raw", lambda ds, key, field, n: {"status": "ok", "rows": [(d, 1.0) for d in days],
                                                                "alignment": "session", "max_staleness_days": None})
    t, err = S.load({"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "pct_from_sma", "params": {"n": 50}})
    assert err is None, err
    lab = t.column("pct_from_sma")["label"]
    assert "50-day" in lab and "N-day" not in lab, lab
