"""EVENTS vs ALL SESSIONS in the research block (research slice, 2026-12-05).

An outcome step that keeps a baseline (event_study by default; forward with baseline: true) measures the same horizons
from EVERY session where both the event's data and the outcome's are held, inside the plan's dates. The research
summary shows that baseline on its OWN row beside each event row, with its date span and its n, rounded like the event
row. One interpretation line states the difference of the medians with both n's, in comparative words only ("higher
than", "lower than", "the same as"), and only when both samples have at least MODEST_SAMPLE (30) cases; a smaller
sample keeps its small-sample caveat and gets no comparison.

Invented data only (the thrust suite's breadth world and the series suite's SPY)."""
from __future__ import annotations

import math
import re
import statistics

import pytest

from api.services.uct_agent.study import display as D
from api.services.uct_agent.study import present
from api.services.uct_agent.study import today as T
from tests.test_uct_agent_study_thrust import (SPY, FIRST, LAST, _read, _rec, _ref, _research, _run, tw)  # noqa: F401
from tests.test_uct_agent_study_series import world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

US50 = _ref(u="us", field="pct_above_50sma", n=None)
H = 10


def _plan(op="forward", cond=None, dates=None, baseline=True, h=H, show_stats=False):
    args = {"horizons": [{"sessions": h}]}
    if op == "forward":
        # R3 2026-12-05: forward keeps the baseline BY DEFAULT for a return from events; None leaves the key out
        args.update(kind="return", **({"baseline": baseline} if baseline is not None else {}))
    nodes = [{"id": "n1", "op": "find", "in": {"b": US50},
              "args": {"cond": cond or {"s": "b", "op": "cross_below", "v": 40}, "episodes": "all"}},
             {"id": "n2", "op": op, "in": {"s": SPY, "at": "$n1"}, "args": args}]
    p = {"v": 1, "nodes": nodes, "show": {"tables": ["$n1", "$n2"], "summary": "tables.v1"}}
    if dates:
        p["dates"] = dates
    return p


def _closes():
    return {r["date"]: r["close"] for r in _read(SPY).rows if isinstance(r.get("close"), (int, float))}


def _hand_baseline(lo=None, hi=None, h=H, off=1):
    """Every session where breadth (US) and SPY are both held, inside [lo, hi]: SPY's h-session return measured the way
    the step's events are (LIKE FOR LIKE, 2026-12-05): a breadth event enters at the next session's close (off 1), so
    each baseline session does too. Keyed by the session (the span is labelled by session)."""
    px = _closes()
    cal = T.calendar_through(T.latest_completed_session())
    start = max(FIRST["us"], min(px))
    end = min(LAST, max(px))
    out = {}
    for i, d in enumerate(cal):
        if d < start or d > end or (lo and d < lo) or (hi and d > hi):
            continue
        if i + off + h >= len(cal) or cal[i + off + h] > max(px):
            continue
        e, ex = cal[i + off], cal[i + off + h]
        if e in px and ex in px:
            out[d] = (px[ex] / px[e] - 1) * 100
    return out


def _rows(rs):
    return rs["summary"]["rows"]


# ── forward with baseline: true ──────────────────────────────────────────────────────────────────────────────

def test_the_baseline_row_follows_the_event_row_with_its_span_and_n(tw):
    norm, res = _run(_plan())
    rs = _research(norm, res)
    rows = _rows(rs)
    assert len(rows) == 2
    ev, base = rows
    want = _hand_baseline()
    first, last = min(want), max(want)
    assert base["measure"] == f"All sessions, {D.fmt_date(first)} to {D.fmt_date(last)}: {ev['measure']}"
    assert base["n"] == f"{len(want):,d}"
    med = statistics.median(want.values())
    assert base["median"] == D.fmt(med, "percent", signed=True)
    hit = sum(1 for v in want.values() if round(v, 8) > 0)
    assert base["positive"] == f"{hit / len(want) * 100:.0f}% ({hit} of {len(want)})"
    meta = res["tables"]["n2"].meta
    key = next(iter(meta["baseline_values"]))
    assert meta["baseline_span"][key] == {"from": first, "to": last}
    assert all(math.isclose(a, b, rel_tol=1e-12) for a, b in zip(sorted(meta["baseline_values"][key]), sorted(want.values())))


def test_the_baseline_keeps_inside_the_plans_dates(tw):
    norm, res = _run(_plan(dates={"from": "2015", "to": "2019"}))
    base = _rows(_research(norm, res))[1]
    want = _hand_baseline("2015-01-01", "2019-12-31")
    assert base["n"] == f"{len(want):,d}"
    assert base["measure"].startswith(f"All sessions, {D.fmt_date(min(want))} to {D.fmt_date(max(want))}: ")


def test_no_baseline_row_when_the_plan_opts_out(tw):
    norm, res = _run(_plan(baseline=False))
    rows = _rows(_research(norm, res))
    assert len(rows) == 1 and not rows[0]["measure"].startswith("All sessions")


def test_a_return_from_events_keeps_its_baseline_by_default(tw):
    """R3 2026-12-05 (live: a plan without baseline: true showed no comparison): no key = the all-sessions row."""
    norm, res = _run(_plan(baseline=None))
    rows = _rows(_research(norm, res))
    assert len(rows) == 2 and rows[1]["measure"].startswith("All sessions, ")


# ── event_study keeps one by default ─────────────────────────────────────────────────────────────────────────

def test_an_event_study_shows_its_baseline_row(tw):
    norm, res = _run(_plan(op="event_study"))
    rows = _rows(_research(norm, res))
    assert len(rows) == 2 and rows[1]["measure"].startswith("All sessions, ")
    meta = res["tables"]["n2"].meta
    key = f"ret.{H}s"
    assert rows[1]["n"] == f"{len(meta['baseline_values'][key]):,d}"
    sp = meta["baseline_span"][key]
    assert rows[1]["measure"].startswith(f"All sessions, {D.fmt_date(sp['from'])} to {D.fmt_date(sp['to'])}: ")


# ── the interpretation: the difference, both n's, no causal words ────────────────────────────────────────────

CAUSAL = re.compile(r"\b(caus\w*|because|leads? to|led to|drives?|drove|predicts?|signals?|due to|results? in)\b", re.I)


def _cmp_line(rs):
    return [x for x in rs["interpretation"] if "over all sessions" in x]


def test_the_comparison_line_states_both_medians_and_both_ns(tw):
    norm, res = _run(_plan())
    rs = _research(norm, res)
    ev, base = _rows(rs)
    n_ev = int(ev["n"].replace(",", ""))
    assert n_ev >= D.MODEST_SAMPLE, "the world must give at least 30 events for this pin"
    (line,) = _cmp_line(rs)
    sp = res["tables"]["n2"].meta["baseline_span"][next(iter(res["tables"]["n2"].meta["baseline_span"]))]
    e_med, b_med = ev["median"], base["median"]
    word = present_word(e_med, b_med, res)
    assert line == (f"Over the next {H} sessions, the median return after these events was {e_med} (n = {ev['n']}), "
                    f"{word} the median of {b_med} over all sessions from {D.fmt_date(sp['from'])} to "
                    f"{D.fmt_date(sp['to'])} (n = {base['n']}).")
    assert not CAUSAL.search(line)


def present_word(e_med, b_med, res):
    t = res["tables"]["n2"]
    key = next(iter(t.meta["baseline_values"]))
    ev = statistics.median(r[key] for r in t.rows if r.get(key) is not None)
    bv = statistics.median(t.meta["baseline_values"][key])
    if e_med == b_med:
        return "the same as"
    return "higher than" if ev > bv else "lower than"


def test_no_comparison_line_under_thirty_events(tw):
    norm, res = _run(_plan(dates={"from": "2020", "to": "2021"}))
    rs = _research(norm, res)
    ev = _rows(rs)[0]
    assert 0 < int(ev["n"].replace(",", "")) < D.MODEST_SAMPLE
    assert not _cmp_line(rs)
    assert len(_rows(rs)) == 2                                   # the row is still shown: a description, not a claim


def test_the_summary_never_passes_its_row_bound(tw):
    p = _plan(h=H)
    p["nodes"][1]["args"]["horizons"] = [{"sessions": k} for k in (1, 2, 3, 5, 10, 20)]
    norm, res = _run(p)
    rows = _rows(_research(norm, res))
    assert len(rows) <= D.MAX_SUMMARY_ROWS
    assert [r["measure"].startswith("All sessions") for r in rows] == [False, True] * (len(rows) // 2)


# ── units (pins for the comparison rail and the row bound) ───────────────────────────────────────────────────

def _entry(n, med, horizon="10 sessions", measure="return", key="close.10s"):
    return {"col": {"key": key, "measure": measure}, "kind": "percent", "horizon": horizon, "label": key,
            "stats": {"n": n, "median": med}}


def _base(n, med, key="close.10s"):
    return {**_entry(n, med, key=key), "span": {"from": "2010-01-04", "to": "2020-12-31"}}


def test_no_comparison_when_the_baseline_sample_is_under_thirty():
    assert D.baseline_lines([_entry(40, 1.0)], [None], [_base(D.BASELINE_MIN_N - 1, 0.5)]) == []
    assert len(D.baseline_lines([_entry(40, 1.0)], [None], [_base(D.BASELINE_MIN_N, 0.5)])) == 1


def test_the_comparison_skips_a_column_without_a_horizon():
    summ = [_entry(40, 9.0, horizon=None, measure="level", key="lvl"), _entry(40, 1.0)]
    (line,) = D.baseline_lines(summ, [None, None], [_base(40, 9.0, key="lvl"), _base(40, 0.5)])
    assert line["text"].startswith("Over the next 10 sessions, ") and "higher than" in line["text"]


def test_an_event_row_and_its_baseline_row_are_never_split_at_the_bound(monkeypatch):
    monkeypatch.setattr(D, "summary_rows", lambda xs: xs)
    summ = [_entry(40, 1.0, key=f"k{i}") for i in range(8)]
    base = [None] + [_base(40, 0.5, key=f"k{i}") for i in range(1, 8)]
    out = D.summary_with_baseline(summ, base)
    assert len(out) == 11 and out[-1] is base[5]          # 1 + 5 pairs; the 6th pair would pass 12, so it is left out


def test_the_guides_event_to_outcome_example_runs_with_its_baseline_and_the_next_close(tw):
    import copy
    from api.services.uct_agent.study import guide
    (plan,) = [p for w, p in guide.EXAMPLES if w.startswith("what SPY did in the N sessions after a breadth reading")]
    plan = copy.deepcopy(plan)
    plan["nodes"][0]["args"]["cond"]["v"] = 40          # its threshold inside the invented breadth range
    norm, res = _run(plan)
    assert all(n["status"] == "ok" for n in res["nodes"]), [(n["id"], n.get("code")) for n in res["nodes"]]
    t = res["tables"]["n2"]
    assert t.rows and all(r["entry"] != r["date"] for r in t.rows)             # breadth: the next session's close
    rs = _research(norm, res)
    assert [r["measure"].startswith("All sessions") for r in _rows(rs)] == [False, True]
    assert any(x.endswith(present.ALIGN_AFTER_CLOSE.format(src="UCT breadth")) for x in rs["alignment"])


def test_each_horizon_has_its_own_baseline(tw):
    # AUDIT-2 B3 (12-05): every horizon's baseline is measured to ITS OWN exit, never the first horizon's
    p = _plan()
    p["nodes"][1]["args"]["horizons"] = [{"sessions": 5}, {"sessions": 20}]
    norm, res = _run(p)
    rows = _rows(_research(norm, res))
    assert [r["measure"].startswith("All sessions") for r in rows] == [False, True, False, True]
    got = {}
    for h, base in ((5, rows[1]), (20, rows[3])):
        want = _hand_baseline(h=h)
        assert base["n"] == f"{len(want):,d}", h
        assert base["median"] == D.fmt(statistics.median(want.values()), "percent", signed=True), h
        assert base["measure"].startswith(f"All sessions, {D.fmt_date(min(want))} to {D.fmt_date(max(want))}: "), h
        got[h] = (base["n"], base["median"])
    assert got[5][0] != got[20][0] and got[5][1] != got[20][1]       # the two horizons really differ in this world


# ── AUDIT-2 B7 (12-05): the interpretation keeps a line only when every number in it is a bound figure ──────────

def test_grounded_line_rejects_a_number_in_neither_figures_nor_names():
    figs = [{"what": "median", "value": "+1.25%"}, {"what": "n", "value": "41"}]
    assert D.grounded_line("The median was +1.25% (n = 41).", figs, ["10 sessions"])
    assert not D.grounded_line("The median was +1.25% (n = 41), 7 above.", figs, ["10 sessions"])
    assert not D.grounded_line("The median was +1.35% (n = 41).", figs, ["10 sessions"])


def test_a_named_date_never_licenses_a_stray_number_elsewhere_in_the_line():
    figs = [{"what": "median", "value": "+1.25%"}]
    name = D.fmt_date("2015-03-02")
    assert D.grounded_line(f"From {name} the median was +1.25%.", figs, [name])
    assert not D.grounded_line(f"From {name} the median was +1.25%, the best since 2015.", figs, [name])
    assert not D.grounded_line("From 2015-03-02 the median was +1.25%, the best since 2015.", figs, ["2015-03-02"])


def test_a_comparison_line_with_an_altered_figure_is_dropped(tw, monkeypatch):
    norm, res = _run(_plan())
    real = D.baseline_lines
    good = {}

    def altered(summ, rows, base):
        out = real(summ, rows, base)
        assert out, "the world must give a comparison line for this pin"
        x = out[0]
        good["text"] = x["text"]
        b_med = next(f["value"] for f in x["figures"] if f["what"] == "baseline_median")
        bad = x["text"].replace(f"median of {b_med}", "median of +9.87%")
        assert bad != x["text"]
        good["bad"] = bad
        return [{**x, "text": bad}]

    monkeypatch.setattr(D, "baseline_lines", altered)
    interp = _research(norm, res)["interpretation"]
    assert good["bad"] not in interp and not any("over all sessions" in s for s in interp)
    monkeypatch.setattr(D, "baseline_lines", real)
    assert good["text"] in _research(norm, res)["interpretation"]          # the true line is kept
