"""THE TAKEAWAY of a study answer (owner 2026-12-05: "research responses should be useful to actual traders, not merely
dumps of calculated statistics"; "insufficient interpretation of research results").

What this suite pins (study/takeaway.py):
  * SHAPE: two to four reading lines, then ONE "what this tells you / what it doesn't" line, fixed per study type
    (event, seasonality, analog, thrust), carrying no number.
  * THE LEAD IS A COMPARISON: against the all-sessions baseline when one was kept and both samples have 30 or more
    cases (above / below / in line with / mixed against, the hit rate against the normal one); with a smaller sample
    no comparative verdict; with no baseline, said plainly that nothing compares.
  * GROUNDING: every number in every line is a summary cell as displayed (or the window's event dates); templates only.
  * CALENDAR: no tendency word, ever.
  * ORDER: the takeaway is its own field of the research block, beside (never inside) the interpretation.
Invented values only: the summaries below are made up, the integration runs use the series fixtures' synthetic data.
"""
from __future__ import annotations

import re

import pytest

from api.services.uct_agent.study import display as D
from api.services.uct_agent.study import takeaway as TK
from api.services.uct_agent.study.ops.outcomes import summarize

NUM = re.compile(r"\d[\d,]*(?:\.\d+)?")
TENDENCY = ("usually", "more often than not", "consistent direction")


def _entry(vals, h="20 sessions", label="SPY: return over the next 20 sessions", of="SPY"):
    s = summarize([(None, v) for v in vals], [0.25, 0.75], {"op": "gt", "v": 0})
    col = {"key": "close.20s", "measure": "return", "horizon": h, "of_label": of}
    return {"col": col, "label": label, "horizon": h, "direction": None, "stats": s, "total": len(vals),
            "kind": "percent"}


def _base(entry, vals):
    s = summarize([(None, v) for v in vals], [0.25, 0.75], {"op": "gt", "v": 0})
    return {**entry, "label": "All sessions: " + entry["label"], "stats": s, "span": {"from": "2001-01-02", "to": "2020-12-31"},
            "total": len(vals)}


def _run(kind, ev, base=None, win=None, **kw):
    summ = [ev]
    rows = D.summary_rows(summ)
    bases = [base]
    lines = TK.takeaway(kind, summ, rows, bases, win, **kw)
    return lines, rows, ([D.summary_rows([base])[0]] if base else [])


def _cells(rows):
    out = set()
    for r in rows:
        for v in r.values():
            out |= {t.replace(",", "") for t in NUM.findall(str(v))}
    return out


WIN = {"first": "2003-03-10", "last": "2019-08-05", "kind": "events", "events": 40}
# invented outcomes: 40 events, mostly up; 400 all-session outcomes, about half up
UP = [1.5 + (i % 7) * 0.4 - (3.0 if i % 5 == 0 else 0) for i in range(40)]
FLAT = [((i * 37) % 21 - 10) * 0.3 for i in range(400)]


def test_shape_reading_lines_then_one_does_and_doesnt_line():
    lines, _rows, _b = _run("event", _entry(UP), _base(_entry(UP), FLAT), WIN)
    assert 3 <= len(lines) <= 5
    assert lines[-1]["text"] == TK.DOES["event"]
    assert "What this tells you" in lines[-1]["text"] and "What it doesn't" in lines[-1]["text"]
    assert not NUM.search(lines[-1]["text"])


@pytest.mark.parametrize("kind", TK.KINDS)
def test_each_study_type_has_its_own_does_and_doesnt_line(kind):
    noun = "Decembers" if kind == "calendar" else None
    lines, _r, _b = _run(kind, _entry(UP), None, WIN, noun=noun)
    assert lines[-1]["text"] == TK.DOES[kind]
    assert len(set(TK.DOES.values())) == len(TK.KINDS)


def test_the_lead_compares_with_the_baseline_and_quotes_both_hit_rates():
    lines, rows, brows = _run("event", _entry(UP), _base(_entry(UP), FLAT), WIN)
    lead = lines[0]["text"]
    e_share = re.match(r"\d+%", rows[0]["positive"]).group(0)
    b_share = re.match(r"\d+%", brows[0]["positive"]).group(0)
    assert "ran above a typical 20 sessions" in lead, lead
    assert f"up in {e_share} of cases against {b_share} normally (more often)" in lead, lead
    assert "a higher median than all sessions" in lead


def test_the_verdict_is_mixed_when_the_median_and_the_hit_rate_disagree():
    # invented: events with a higher median but up less often than all sessions
    ev = [2.0] * 22 + [-0.5] * 18
    base = [0.2] * 300 + [-0.1] * 100
    lines, _r, _b = _run("event", _entry(ev), _base(_entry(ev), base), WIN)
    assert "was mixed against a typical 20 sessions" in lines[0]["text"], lines[0]["text"]


def test_below_thirty_cases_there_is_no_comparative_verdict():
    small = UP[:12]
    lines, rows, brows = _run("event", _entry(small), _base(_entry(small), FLAT), WIN)
    lead = lines[0]["text"]
    assert "too few cases to say whether that differs" in lead and f"n = {brows[0]['n']}" in lead
    assert not any(w in lead for w in ("ran above", "ran below", "in line with", "mixed against"))


def test_without_a_baseline_it_says_nothing_compares():
    lines, rows, _b = _run("event", _entry(UP), None, WIN)
    lead = lines[0]["text"]
    assert f"with a median of {rows[0]['median']}" in lead
    assert "no all-sessions comparison" in lead


@pytest.mark.parametrize("vals,word", [([1.0 + i * 0.1 for i in range(40)], "Most outcomes were gains"),
                                       ([-1.0 - i * 0.1 for i in range(40)], "Most outcomes were losses"),
                                       ([(-1) ** i * (1 + i * 0.1) for i in range(40)], "Outcomes ran both ways")])
def test_the_spread_is_read_in_words_never_a_new_number(vals, word):
    lines, _r, _b = _run("event", _entry(vals), None, WIN)
    spread = lines[1]["text"]
    assert spread.startswith(word) and not NUM.search(spread)


@pytest.mark.parametrize("n,word", [(6, "not a dependable edge"), (20, "a modest sample"), (40, "enough to describe")])
def test_the_sample_line_states_n_the_event_dates_and_their_weight(n, word):
    lines, rows, _b = _run("event", _entry(UP[:n] if n <= 40 else UP), None, WIN)
    sample = lines[2]["text"]
    assert sample.startswith(f"Based on {rows[0]['n']} completed cases, with events from Mar 10, 2003 to Aug 5, 2019")
    assert word in sample


def test_every_number_in_every_line_is_a_summary_cell_or_a_window_date():
    for base in (None, _base(_entry(UP), FLAT)):
        lines, rows, brows = _run("event", _entry(UP), base, WIN)
        ok = _cells(rows + brows)
        for y in lines:
            assert D.grounded_line(y["text"], y["figures"], y["names"]), y
            rest = y["text"]
            for nm in y["names"]:
                rest = rest.replace(nm, " ")
            assert all(t.replace(",", "") in ok for t in NUM.findall(rest)), y["text"]


def test_a_line_with_a_number_outside_its_cells_is_dropped():
    ev = _entry(UP)
    good = TK.takeaway_lines("event", [ev], D.summary_rows([ev]), [None], WIN)
    assert good and good[0].startswith("Over the next 20 sessions after these events")
    bad = {"text": "Up in 99% of cases.", "figures": [{"what": "share", "value": "62%"}], "names": []}
    assert not D.grounded_line(bad["text"], bad["figures"], bad["names"])


def test_a_calendar_takeaway_never_uses_a_tendency_word():
    for vals in (UP, [-v for v in UP]):
        lines, _r, _b = _run("calendar", _entry(vals), _base(_entry(vals), FLAT), WIN, noun="Decembers",
                             small_below=D.MODEST_SAMPLE)
        assert not any(w in y["text"] for y in lines for w in TENDENCY), lines
        assert "after Decembers" in lines[0]["text"]


def test_no_completed_case_no_takeaway():
    assert TK.takeaway("event", [_entry([])], D.summary_rows([_entry([])]), [None], WIN) == []


# ── integration: the research block carries the takeaway, grounded in what the member sees ───────────────────

from tests._study_fixtures import study_datasets_listed  # noqa: E402,F401 — fixture used by name
from tests.test_uct_agent_study_research_present import _research, _strings  # noqa: E402
from tests.test_uct_agent_study_series import world  # noqa: E402,F401 — fixture used by name


@pytest.mark.usefixtures("study_datasets_listed")
def test_the_research_block_leads_with_a_grounded_takeaway(world, monkeypatch):
    _ans, r, _t = _research(monkeypatch, turn="t-tk")
    take = r["takeaway"]
    assert 2 <= len(take) <= 5 and take[-1] == TK.DOES["event"]
    allowed = set()
    for text in list(_strings(r["summary"])) + [r["window"]["text"]]:
        allowed |= {t.replace(",", "") for t in NUM.findall(text)}
    for x in take:
        rest = re.sub(r"[A-Z][a-z]{2} \d{1,2}, \d{4}", " ", x)          # the window's event dates are names
        rest = rest.replace("20 sessions", " ")
        assert all(t.replace(",", "") in allowed for t in NUM.findall(rest)), x
    assert not set(take) & set(r["interpretation"])


def test_a_gap_within_chance_is_not_called_above_or_below():
    # REAL-UI CHECK 2026-12-05: 46% against 48% over 108 cases, medians a few hundredths apart, read "ran below"; a
    # gap smaller than about two standard errors (binomial for the hit rate, the median's from the middle half) is
    # "in line with", and the line says it is within chance (invented values)
    ev = [0.5] * 50 + [-0.5] * 58
    base = [0.45] * 480 + [-0.45] * 520
    lines, rows, _b = _run("event", _entry(ev), _base(_entry(ev), base), WIN)
    lead = lines[0]["text"]
    assert "was in line with a typical 20 sessions" in lead, lead
    assert "a median close to that of all sessions" in lead and "about as often" in lead
    assert f"within chance for {rows[0]['n']} cases" in lead
    assert not any(w in lead for w in ("ran above", "ran below", "mixed against"))
    assert D.grounded_line(lead, lines[0]["figures"], lines[0]["names"])


# ── follow-ups from the real-UI check (2026-12-05): one home for the sample caution; the instrument as the subject ──

CAUTION = ("Small sample", "Modest sample")


@pytest.mark.parametrize("n", [6, 20])
def test_the_sample_caution_is_said_once_by_the_caveats_not_again_by_the_takeaway(n):
    ev = _entry(UP[:n])
    caveats = D.caveats([ev], WIN)
    assert sum(c.startswith(CAUTION) for c in caveats) == 1
    lines = TK.takeaway_lines("event", [ev], D.summary_rows([ev]), [None], WIN, caveats=caveats)
    sample = next(x for x in lines if x.startswith("Based on"))
    assert sample == f"Based on {n} completed cases, with events from Mar 10, 2003 to Aug 5, 2019.", sample
    assert not any(w in x for x in lines for w in ("dependable edge", "modest sample", "is noise"))


def test_a_sample_without_a_caveat_keeps_its_weight_in_the_takeaway():
    ev = _entry(UP)
    caveats = D.caveats([ev], WIN)
    assert not any(c.startswith(CAUTION) for c in caveats)
    lines = TK.takeaway_lines("event", [ev], D.summary_rows([ev]), [None], WIN, caveats=caveats)
    assert any("enough to describe a pattern" in x for x in lines)


def test_the_subject_is_the_instrument_not_the_field_label():
    ev = _entry(UP, of="Close")
    lines = TK.takeaway_lines("event", [ev], D.summary_rows([ev]), [None], WIN, subject="SPY")
    assert lines[0].startswith("Over the next 20 sessions after these events, SPY was up in"), lines[0]
    vol = _entry(UP, of="Volume")
    lines = TK.takeaway_lines("event", [vol], D.summary_rows([vol]), [None], WIN, subject="SPY")
    assert ", SPY volume was up in" in lines[0], lines[0]


def test_the_series_subject_comes_from_the_plan_for_a_price_series_only():
    plan = {"nodes": [{"id": "n1", "op": "find", "in": {"x": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "x"}}},
                      {"id": "n2", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": "QQQ"}, "field": "close"},
                                                          "at": "$n1"}}]}
    assert TK.series_subject(plan, "n2") == "QQQ"
    assert TK.series_subject(plan, "n1") is None                     # a breadth series names itself in its label
    two = {"nodes": [{"id": "n2", "op": "forward", "in": {"s": {"ds": "price.daily", "key": {"symbol": ["QQQ", "SPY"]}, "field": "close"}}}]}
    assert TK.series_subject(two, "n2") is None                      # several instruments: no single subject


# ── SHORT MEASURE LABELS (2026-12-05): the summary's Measure cell leads with the horizon, so two horizons stay apart when
# a narrow panel clamps the pinned column ("10-session return: Close", never two "Close: return…") ──

@pytest.mark.parametrize("col,want", [
    ({"key": "close.10s", "measure": "return", "horizon": "10 sessions", "of_label": "Close"}, "10-session return: Close"),
    ({"key": "x.20s", "measure": "change", "horizon": "20 sessions", "of_label": "% of Stocks Above 50-Day MA"},
     "20-session change: % of Stocks Above 50-Day MA"),
    ({"key": "x.b1m", "measure": "change", "horizon": "1 month", "direction": "before", "of_label": "Net Advancers"},
     "Prior 1-month change: Net Advancers"),
    ({"key": "close.window", "measure": "return", "of_label": "Close"}, None),            # no horizon: the full label
    ({"key": "close.w", "measure": "return", "horizon": "the window", "of_label": "Close"}, None),
    ({"key": "c", "label": "A catalog label", "measure": "return", "horizon": "5 sessions"}, "A catalog label"),
])
def test_short_label_leads_with_the_horizon_and_falls_back_to_the_full_label(col, want):
    assert D.short_label(col) == (want if want is not None else D.label(col))


def test_the_summary_measure_cell_is_the_short_label_and_two_horizons_differ_in_their_first_word():
    a = _entry(UP, h="5 sessions", label="x", of="Close")
    a["col"] = {**a["col"], "horizon": "5 sessions"}
    b = _entry(UP)
    from api.services.uct_agent.study import display as DD

    class T:   # a minimal outcome table: two horizons of one field (invented values)
        columns = [{"key": "close.5s", "measure": "return", "horizon": "5 sessions", "of_label": "Close"},
                   {"key": "close.20s", "measure": "return", "horizon": "20 sessions", "of_label": "Close"}]
        rows = [{"close.5s": v, "close.20s": v * 2} for v in UP]
        meta = {}

        def column(self, k):
            return next((c for c in self.columns if c["key"] == k), None)
    summ = DD.outcome_summary(T())
    cells = [r["measure"] for r in DD.summary_rows(summ)]
    assert cells == ["5-session return: Close", "20-session return: Close"]
    assert cells[0].split()[0] != cells[1].split()[0]
# ── AUDIT on #3977 (12-05): the 2-SE threshold is PINNED from both sides, and overlapping windows count once ──

def _spread_events(pos, n=100):
    """Invented: `pos` positive outcomes of `n`, spread so the median gap stays inside its own noise."""
    return [-0.1 - i * 0.05 for i in range(n - pos)] + [0.05 + i * 0.05 for i in range(pos)]


HALF = [(-1) ** i * (0.05 + (i // 2) * 0.005) for i in range(1000)]          # 50% up, median about 0 (invented)


def test_a_gap_between_one_and_two_standard_errors_is_within_chance():
    ev = _entry(_spread_events(58))                  # 58% vs 50%, n = 100: 1.6 standard errors
    lines, rows, _b = _run("event", ev, _base(ev, HALF), WIN)
    lead = lines[0]["text"]
    assert "about as often" in lead and f"within chance for {rows[0]['n']} cases" in lead, lead


def test_a_gap_just_past_two_standard_errors_is_called():
    ev = _entry(_spread_events(61))                  # 61% vs 50%, n = 100: 2.2 standard errors
    lines, _r, _b = _run("event", ev, _base(ev, HALF), WIN)
    lead = lines[0]["text"]
    assert "(more often" in lead and "within chance" not in lead, lead


def test_independent_episodes_merge_overlapping_windows_on_the_session_calendar():
    cal = [f"2020-01-{d:02d}" for d in range(1, 32)]                          # invented sessions
    # 10-session windows: sessions 0, 3, 8 chain into one episode (each starts before the previous one ends); 20 is
    # new; 25 starts inside 20's window
    entries = [cal[0], cal[3], cal[8], cal[20], cal[25]]
    assert TK.independent_episodes(entries, 10, cal) == 2
    assert TK.independent_episodes([cal[0], cal[10], cal[20]], 10, cal) == 3              # back to back: no overlap
    assert TK.independent_episodes([cal[0], "1999-01-01"], 10, cal) is None              # a date off the calendar


def test_clustered_events_use_the_episodes_in_the_error_and_say_so():
    ev = _entry(_spread_events(61))                  # past 2 SE with n = 100, but only 25 independent episodes
    lines, rows, _b = _run("event", ev, _base(ev, HALF), WIN, episodes=25)
    lead = lines[0]["text"]
    assert "about as often" in lead and "within chance" in lead, lead
    assert f"these windows overlap, so the {rows[0]['n']} cases hold fewer independent episodes than that" in lead
    assert D.grounded_line(lead, lines[0]["figures"], lines[0]["names"])
    plain, _r, _b = _run("event", ev, _base(ev, HALF), WIN, episodes=100)
    assert "overlap" not in plain[0]["text"]


@pytest.mark.usefixtures("study_datasets_listed")
def test_the_research_block_counts_episodes_from_the_outcome_tables_own_entries(world, monkeypatch):
    from api.services.uct_agent.study import today as T
    _ans, r, tables = _research(monkeypatch, turn="t-tk-ep")
    t = tables["n2"]
    key = next(c["key"] for c in t.columns if c.get("measure") in ("change", "return"))
    h = int(next(c for c in t.columns if c["key"] == key)["horizon"].split()[0])
    entries = sorted(row["entry"] for row in t.rows if isinstance(row.get(key), (int, float)))
    cal = list(T.calendar_through(entries[-1]))
    idx = {d: i for i, d in enumerate(cal)}
    eps, end = 0, -1
    for e in entries:                                 # an independent hand count
        if idx[e] >= end:
            eps += 1
        end = max(end, idx[e] + h)
    lead = r["takeaway"][0]
    assert (eps < len(entries)) == ("windows overlap, so the" in lead), (eps, len(entries), lead)
    assert eps < len(entries)                         # the fixture's 20-session windows do cluster (a real check)
