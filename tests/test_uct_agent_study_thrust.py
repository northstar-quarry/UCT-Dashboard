"""Breadth thrust (P3, 2026-12-04): a `thrust` condition leaf, breadth fields derived from advancers and decliners
(`adv_share`, `adv_share_ema`), one NAMED thrust (Zweig), and what the answer states.

What this suite pins (the coordinator's four additions to the approved spec):
  1. A named thrust states its exact rule AND its universe; a universe held only from a later date is said so, and no
     other universe ever stands in for it.
  2. Thrusts are rare: under 30 the sample is "Small sample"; under 5 completed cases the answer says plainly it is too
     few to summarize (no summary figures), and every event is still in the table.
  3. POINT IN TIME: the leaf and the EMA read a session and earlier ones only; a later session, or a later revision of
     one, never moves an earlier event.
  4. The EMA warm-up count is stated; with a start date after the history's first session, the answer says the EMA
     seeded from stored sessions before it.
And the DIFFERENTIALS: the leaf against a hand scan (boundaries: exactly `from`, exactly `to`, N and N + 1 sessions,
an unknown session in the look-back), the EMA against a hand EMA (seeding, gaps, warm-up), adv_share against the
stored advancers and decliners.

Every value is INVENTED (synthetic breadth counts, the series suite's synthetic SPY walk). No real market value here.
"""
from __future__ import annotations

import math
import random

import pytest

from api.services.market_intel import breadth_reads
from api.services.uct_agent.study import conditions as C
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import guide
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study import series as S
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.ops import series_ops as SO

from tests.test_uct_agent_study_series import world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

LAST = "2026-11-24"                     # the series suite's breadth: finalized through the session before NOW
FIRST = {"us": "2008-01-02", "nyse": "2011-01-03", "nasdaq": "2011-01-03"}
TOTAL = 3000
#: the first session of each planted swing (NYSE): 4 sessions of a weak tape, then 8 of a strong one
EPISODES = ["2012-06-04", "2013-04-01", "2014-10-01", "2016-02-16", "2017-08-01", "2018-12-26", "2019-07-01",
            "2020-03-24", "2021-03-01", "2022-06-27", "2023-11-01", "2024-08-01", "2025-04-22"]
#: pct_above_50sma (NYSE): sessions set to exact values, to put the leaf's boundaries in real data
EXACT = {}


def _cal(u):
    return [d for d in T.calendar_through(LAST) if d >= FIRST[u]]


def _shares(u) -> dict:
    cal = _cal(u)
    idx = {d: i for i, d in enumerate(cal)}
    s = {d: 0.5 + 0.06 * math.sin(i / 9.0) for i, d in enumerate(cal)}
    for e in EPISODES:
        if e in idx:
            k = idx[e]
            for j in range(4):
                s[cal[k + j]] = 0.25
            for j in range(4, 12):
                s[cal[k + j]] = 0.85
    return s


def _pct50(u) -> dict:
    cal = _cal(u)
    out = {d: 50.0 + 20.0 * math.sin(i / 7.0) for i, d in enumerate(cal)}
    out.update({d: v for d, v in EXACT.items() if d in out})
    return out


class Breadth:
    def __init__(self):
        self.skip: set = set()              # sessions missing from BOTH advancers and decliners
        self.skip_dec: set = set()          # sessions missing from decliners only
        self.override: dict = {}            # (universe, metric) -> {session: value}

    def rows(self, u, m):
        if m in ("advancing", "declining"):
            sh = _shares(u)
            vals = {d: (round(TOTAL * v) if m == "advancing" else TOTAL - round(TOTAL * v)) for d, v in sh.items()}
        elif m == "pct_above_50sma":
            vals = _pct50(u)
        else:
            vals = {d: 50.0 for d in _cal(u)}
        vals.update(self.override.get((u, m), {}))
        drop = self.skip | (self.skip_dec if m == "declining" else set())
        return [(d, float(v)) for d, v in sorted(vals.items()) if d not in drop]


@pytest.fixture()
def tw(world, monkeypatch):
    b = Breadth()

    def sealed(universe, metric):
        return {"status": "ok", "rows": b.rows(universe, metric), "coverage": {"authority": "fixture"}}
    monkeypatch.setattr(breadth_reads, "sealed_series", sealed)
    return b


def _ref(u="nyse", field="adv_share_ema", n=10):
    r = {"ds": "breadth.daily", "key": {"universe": u}, "field": field}
    if n is not None:
        r["params"] = {"n": n}
    return r


SPY = {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}
ZWEIG = {"s": "b", "op": "thrust", "v": [0.40, 0.615], "within": 10}


def _plan(cond=ZWEIG, ref=None, *, name="zweig", dates=None, horizon=20):
    args = {"cond": cond, "episodes": "all", **({"name": name} if name else {})}
    nodes = [{"id": "n1", "op": "find", "in": {"b": ref or _ref()}, "args": args},
             {"id": "n2", "op": "forward", "in": {"s": SPY, "at": "$n1"},
              "args": {"horizons": [{"sessions": horizon}], "kind": "return"}},    # (breadth events: the next close)
             {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": f"close.{horizon}s"}}]
    p = {"v": 1, "nodes": nodes, "show": {"tables": ["$n1", "$n2", "$n3"], "summary": "stats.v1"}}
    if dates:
        p["dates"] = dates
    return p


def _run(plan):
    norm, why = P.validate(plan)
    assert why is None, why
    return norm, X.run(norm, user_id=7, turn_id="t-thrust")


def _rec(res, nid="n1"):
    return next(n for n in res["nodes"] if n["id"] == nid)


def _research(norm, res):
    return present.for_member(res, norm, res["tables"])["answer"]["research"]


def _read(ref):
    norm, res = _run({"v": 1, "nodes": [{"id": "n1", "op": "read", "in": {"s": ref}, "args": {}}],
                      "show": {"tables": ["$n1"], "summary": "tables.v1"}})
    assert _rec(res)["status"] == "ok", _rec(res)
    return res["tables"]["n1"]


# ── the INDEPENDENT hand computations ──────────────────────────────────────────────────────────────────────────

def hand_ema(pairs: list, n: int, sessions: list) -> tuple:
    """Written apart from series.ema_pit: split the sessions into runs of stored values, then a textbook EMA per run."""
    vals = dict(pairs)
    runs, cur = [], []
    for s in sessions:
        if s in vals:
            cur.append(s)
        elif cur:
            runs.append(cur)
            cur = []
    if cur:
        runs.append(cur)
    out, warm = {}, 0
    for run in runs:
        if len(run) < n:
            warm += len(run)
            continue
        warm += n - 1
        e = sum(vals[s] for s in run[:n]) / n
        out[run[n - 1]] = e
        k = 2.0 / (n + 1)
        for s in run[n:]:
            e = vals[s] * k + e * (1 - k)
            out[s] = e
    return out, warm


def hand_thrust(values: dict, sessions: list, a: float, b: float, n: int) -> list:
    """Written apart from conditions.thrust_truth: the sessions where the series first reaches b, with an a-or-less
    session no more than n sessions back and nothing unknown in between."""
    out = []
    for i in range(1, len(sessions)):
        today, yday = values.get(sessions[i]), values.get(sessions[i - 1])
        if today is None or yday is None or not (round(today, 8) >= round(b, 8) > round(yday, 8)):
            continue
        back = sessions[max(0, i - n): i][::-1]
        for s in back:
            v = values.get(s)
            if v is None:
                break
            if round(v, 8) <= round(a, 8):
                out.append(sessions[i])
                break
    return out


# ── adv_share and its EMA: differentials ───────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("metric", ["advancing", "declining"])
def test_a_negative_stored_count_is_a_missing_session_and_restarts_the_ema(tw, metric):
    # AUDIT-2 E5 (12-04): a negative count would give a share outside 0..1; that session is MISSING, never a value
    bad = "2015-03-10"
    big = TOTAL * 3                                  # with the guard gone, the other side's share would leave 0..1
    tw.override[("nyse", metric)] = {bad: -5.0}
    other = "declining" if metric == "advancing" else "advancing"
    tw.override[("nyse", other)] = {bad: float(big)}
    t = _read(_ref(field="adv_share", n=None))
    assert bad not in {r["date"] for r in t.rows if r.get("adv_share") is not None}
    assert all(0.0 <= r["adv_share"] <= 1.0 for r in t.rows if r.get("adv_share") is not None)
    e = _read(_ref(n=10))
    assert e.meta["warmup"]["adv_share_ema"]["sessions"] == 2 * 9           # the start, and the restart after it
    cal = _cal("nyse")
    k = cal.index(bad)
    got = {r["date"] for r in e.rows if r.get("adv_share_ema") is not None}
    assert not any(d in got for d in cal[k: k + 10]) and cal[k + 10] in got


def test_a_session_with_no_advancers_and_no_decliners_is_skipped_and_restarts_the_ema(tw):
    # AUDIT-2 (12-04): adv = dec = 0 stored (a dead or halted feed day) would divide by zero and crash the study;
    # that session is MISSING, like a negative count
    bad = "2015-03-10"
    tw.override[("nyse", "advancing")] = {bad: 0.0}
    tw.override[("nyse", "declining")] = {bad: 0.0}
    t = _read(_ref(field="adv_share", n=None))
    got = {r["date"] for r in t.rows if r.get("adv_share") is not None}
    cal = _cal("nyse")
    k = cal.index(bad)
    assert bad not in got and cal[k - 1] in got and cal[k + 1] in got
    e = _read(_ref(n=10))
    assert e.meta["warmup"]["adv_share_ema"]["sessions"] == 2 * 9           # the start, and the restart after it
    got = {r["date"] for r in e.rows if r.get("adv_share_ema") is not None}
    assert not any(d in got for d in cal[k: k + 10]) and cal[k + 10] in got


def test_adv_share_is_advancers_over_advancers_plus_decliners(tw):
    tw.skip_dec = {"2015-03-10"}
    t = _read(_ref(field="adv_share", n=None))
    adv, dec = dict(tw.rows("nyse", "advancing")), dict(tw.rows("nyse", "declining"))
    want = {d: adv[d] / (adv[d] + dec[d]) for d in adv if d in dec}
    got = {r["date"]: r["adv_share"] for r in t.rows if r.get("adv_share") is not None}
    assert "2015-03-10" not in got and set(got) == set(want)
    assert all(math.isclose(got[d], want[d], abs_tol=1e-12) for d in want)


@pytest.mark.parametrize("n", [2, 10, 50])
def test_the_ema_matches_a_hand_ema_with_gaps_and_warmup(tw, n):
    tw.skip = {"2013-05-14", "2019-08-01", "2019-08-02"}
    t = _read(_ref(n=n))
    adv, dec = dict(tw.rows("nyse", "advancing")), dict(tw.rows("nyse", "declining"))
    share = [(d, adv[d] / (adv[d] + dec[d])) for d in sorted(adv)]
    want, warm = hand_ema(share, n, _cal("nyse"))
    got = {r["date"]: r["adv_share_ema"] for r in t.rows if r.get("adv_share_ema") is not None}
    assert set(got) == set(want)
    assert all(math.isclose(got[d], want[d], abs_tol=1e-12) for d in want)
    assert t.meta["warmup"] == {"adv_share_ema": {"n": n, "sessions": warm}}
    assert warm == 3 * (n - 1)                         # the start, and after each of the two gaps


@pytest.mark.parametrize("n", [1, 51])
def test_the_ema_period_is_bounded(n):
    assert S.check_ref(_ref(n=n), single=True) is not None


# ── the thrust leaf: unit boundaries and the differential ──────────────────────────────────────────────────────

CAL10 = [f"d{i:02d}" for i in range(12)]


def _tt(vals, a=20, b=80, n=3):
    known = dict(zip(CAL10, vals))
    return C.thrust_truth({"s": "x", "op": "thrust", "v": [a, b], "within": n}, CAL10, known)


@pytest.mark.parametrize("vals,want", [
    ([50, 50, 20, 50, 80, 50, 50, 50, 50, 50, 50, 50], {"d04": True}),               # exactly a, exactly b
    ([50, 50, 20.0001, 50, 80, 50, 50, 50, 50, 50, 50, 50], {"d04": False}),         # just above a: no
    ([50, 50, 20, 50, 79.9999, 50, 50, 50, 50, 50, 50, 50], {"d04": False}),         # just below b: no
    ([50, 20, 50, 50, 80, 50, 50, 50, 50, 50, 50, 50], {"d04": True}),               # a exactly N sessions back
    ([20, 50, 50, 50, 80, 50, 50, 50, 50, 50, 50, 50], {"d04": False}),              # N + 1 sessions back: no
    ([50, 20, None, 50, 80, 50, 50, 50, 50, 50, 50, 50], {"d04": None}),             # unknown before the a: unknown
    ([50, 50, 20, None, 80, 50, 50, 50, 50, 50, 50, 50], {"d04": None}),             # unknown previous session
    ([50, 50, 20, 85, 90, 50, 50, 50, 50, 50, 50, 50], {"d03": True, "d04": False}),  # already at b: fires once
    ([20, 80, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50], {"d01": True}),
    ([50, 80, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50], {"d01": None}),               # look-back runs past the span
])
def test_the_thrust_leaf_boundaries(vals, want):
    got = _tt(vals)
    for d, w in want.items():
        assert got[d] is w, (d, got[d])


def test_a_thrust_on_an_as_of_series_fires_only_on_a_publication_session():
    known = dict(zip(CAL10, [50, 50, 20, 50, 80, 80, 50, 50, 50, 50, 50, 50]))
    leaf = {"s": "x", "op": "thrust", "v": [20, 80], "within": 3}
    assert C.thrust_truth(leaf, CAL10, known, pubs={"d00", "d02", "d05"})["d04"] is False


def test_zweig_events_match_the_hand_scan_and_find_every_planted_swing(tw):
    norm, res = _run(_plan())
    t = _read(_ref())
    vals = {r["date"]: r["adv_share_ema"] for r in t.rows if r.get("adv_share_ema") is not None}
    want = hand_thrust(vals, _cal("nyse"), 0.40, 0.615, 10)
    got = [r["date"] for r in res["tables"]["n1"].rows]
    assert got == want
    assert len(got) == len(EPISODES)


def test_a_thrust_on_pct_above_50sma_matches_the_hand_scan_at_exact_boundaries(tw):
    cal = _cal("nyse")
    i = cal.index("2017-05-01")
    tw.override[("nyse", "pct_above_50sma")] = {cal[i]: 20.0, cal[i + 1]: 50.0, cal[i + 2]: 80.0,       # exact: fires
                                                cal[i + 40]: 20.0, cal[i + 51]: 80.0}                # 11 back: no
    cond = {"s": "b", "op": "thrust", "v": [20, 80], "within": 10}
    norm, res = _run(_plan(cond, _ref(field="pct_above_50sma", n=None), name=None))
    vals = dict(tw.rows("nyse", "pct_above_50sma"))
    want = hand_thrust(vals, cal, 20, 80, 10)
    got = [r["date"] for r in res["tables"]["n1"].rows]
    assert got == want and cal[i + 2] in got and cal[i + 51] not in got


def test_an_unknown_session_in_the_look_back_is_never_an_event(tw):
    cal = _cal("nyse")
    k = cal.index(EPISODES[0])
    tw.skip = {cal[k + 6]}                              # inside the first swing: the EMA restarts, no event there
    norm, res = _run(_plan())
    got = [r["date"] for r in res["tables"]["n1"].rows]
    assert len(got) == len(EPISODES) - 1 and all(d > cal[k + 12] for d in got)


# ── 3. point in time ───────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("seed", range(6))
def test_a_later_session_or_revision_never_moves_an_earlier_thrust_or_ema(seed):
    rnd = random.Random(seed)
    cal = [f"s{i:03d}" for i in range(160)]
    vals = {d: rnd.choice([None] + [rnd.uniform(0, 100) for _ in range(12)]) for d in cal}
    known = {d: v for d, v in vals.items()}
    leaf = {"s": "x", "op": "thrust", "v": [25, 75], "within": 6}
    full = C.thrust_truth(leaf, cal, known)
    pairs = [(d, v) for d, v in vals.items() if v is not None]
    ema_full, _w = S.ema_pit(pairs, 5, cal)
    for cut in (40, 90, 140):
        later = dict(known)
        for d in cal[cut:]:
            later[d] = rnd.uniform(0, 100)            # every later session revised
        prefix = C.thrust_truth(leaf, cal[:cut], {d: known[d] for d in cal[:cut]})
        revised = C.thrust_truth(leaf, cal, later)
        assert all(prefix[d] is full[d] is revised[d] for d in cal[:cut])
        ema_cut, _ = S.ema_pit([p for p in pairs if p[0] < cal[cut]], 5, cal[:cut])
        assert ema_cut == [p for p in ema_full if p[0] < cal[cut]]


def test_a_revised_later_session_does_not_move_an_earlier_zweig_event(tw):
    norm, res = _run(_plan())
    before = [r["date"] for r in res["tables"]["n1"].rows]
    cal = _cal("nyse")
    last_ev = cal.index(before[-1])
    tw.override[("nyse", "advancing")] = {d: TOTAL * 0.9 for d in cal[last_ev + 20:]}
    norm, res = _run(_plan())
    assert [r["date"] for r in res["tables"]["n1"].rows][: len(before)] == before


# ── 1. named thrusts: the exact rule and the universe ──────────────────────────────────────────────────────────

def test_a_zweig_thrust_states_its_rule_and_universe(tw):
    norm, res = _run(_plan())
    rs = _research(norm, res)
    line = ("Zweig breadth thrust as defined here: the 10-session EMA of NYSE advancers / (advancers + decliners) "
            "rising from 0.40 or less to 0.615 or more within 10 sessions; the event is the session it reaches 0.615, "
            "read from that session and earlier ones only.")
    assert line in rs["alignment"], rs["alignment"]


def test_a_generic_thrust_states_its_rule_and_universe(tw):
    cond = {"s": "b", "op": "thrust", "v": [20, 80], "within": 10}
    norm, res = _run(_plan(cond, _ref(u="us", field="pct_above_50sma", n=None), name=None))
    lab = next(c["label"] for c in res["tables"]["n1"].columns if c["key"] == "pct_above_50sma")
    line = (f"Breadth thrust as defined here: {lab} (US) rising from 20 or less to 80 or more within 10 session(s); "
            "the event is the session it reaches 80, read from that session and earlier ones only.")
    assert line in _research(norm, res)["alignment"]


@pytest.mark.parametrize("bad", [
    {"cond": {**ZWEIG, "v": [0.40, 0.6]}}, {"cond": {**ZWEIG, "within": 12}},
    {"ref": _ref(n=12)}, {"ref": _ref(field="adv_share", n=None)},
    {"cond": {"all": [ZWEIG, {"s": "b", "op": "gt", "v": 0}]}}])
def test_a_named_thrust_is_exactly_its_definition(bad):
    p = _plan(bad.get("cond", ZWEIG), bad.get("ref"))
    norm, why = P.validate(p)
    want = SO.NAMED_THRUSTS["zweig"]["rule"].format(universe="the chosen universe’s")
    assert why is not None and want in why["detail"], why


def test_an_unknown_thrust_name_is_refused():
    norm, why = P.validate(_plan(name="deemer"))
    assert why is not None
    p = _plan(name="deemer")
    del p["nodes"][0]["args"]["cond"]
    assert P.validate(p)[1] is not None


def test_a_named_thrust_without_cond_is_its_definition(tw):
    # the guide never states the thresholds (it is value-free): the name supplies its own leaf
    p = _plan()
    del p["nodes"][0]["args"]["cond"]
    norm, res = _run(p)
    full = _run(_plan())[1]
    assert [r["date"] for r in res["tables"]["n1"].rows] == [r["date"] for r in full["tables"]["n1"].rows]
    assert res["tables"]["n1"].rows
    assert _research(norm, res)["alignment"] == _research(*_run(_plan()))["alignment"]


def test_a_named_thrust_without_cond_reads_one_series():
    p = _plan()
    del p["nodes"][0]["args"]["cond"]
    p["nodes"][0]["in"]["c"] = _ref(n=12)
    norm, why = P.validate(p)
    assert why is not None and "exactly one series" in why["detail"]
    p2 = _plan(ref=_ref(n=12))
    del p2["nodes"][0]["args"]["cond"]
    assert SO.NAMED_THRUSTS["zweig"]["rule"].format(universe="the chosen universe’s") in P.validate(p2)[1]["detail"]


def test_a_universe_held_from_a_later_date_is_stated_and_never_swapped(tw):
    norm, res = _run(_plan(dates={"from": "2009"}))
    rs = _research(norm, res)
    first = _read(_ref())  # the EMA's first value: the first NYSE session after its warm-up
    first = next(r["date"] for r in first.rows if r.get("adv_share_ema") is not None)
    assert first > FIRST["nyse"]
    from api.services.uct_agent.study import display as D
    floor = present.TH_FLOOR.format(universe="NYSE", first=D.fmt_date(first))
    assert any(floor in x for x in rs["alignment"]), rs["alignment"]
    assert norm["nodes"][0]["in"]["b"]["key"] == {"universe": "nyse"}
    assert all(r["date"] >= FIRST["nyse"] for r in res["tables"]["n1"].rows)


def test_no_floor_sentence_when_the_dates_start_inside_the_history(tw):
    norm, res = _run(_plan(dates={"from": "2015"}))
    assert not any("no other universe stands in" in x for x in _research(norm, res)["alignment"])


# ── 4. warm-up stated; seeding before the start bound stated ───────────────────────────────────────────────────

def test_the_warmup_is_stated(tw):
    tw.skip = {"2019-08-01"}
    norm, res = _run(_plan())
    rs = _research(norm, res)
    assert present.TH_WARM.format(n=10, w="18", seed="") in rs["alignment"], rs["alignment"]


def test_a_start_bound_after_the_history_seeds_from_earlier_sessions_and_says_so(tw):
    norm, res = _run(_plan(dates={"from": "2016-02-16"}))
    got = [r["date"] for r in res["tables"]["n1"].rows]
    assert got and got[0] == "2016-02-16" or got[0] >= "2016-02-16"
    full = [r["date"] for r in _run(_plan())[1]["tables"]["n1"].rows]
    assert got == [d for d in full if d >= "2016-02-16"]          # the bound never moves an event
    seed = present.TH_SEED.format(start="Feb 16, 2016")
    assert any(x.endswith(seed) for x in _research(norm, res)["alignment"])


# ── 2. rare events: small sample, too few to summarize ─────────────────────────────────────────────────────────

def test_under_thirty_thrusts_is_a_small_sample(tw):
    norm, res = _run(_plan())
    rs = _research(norm, res)
    n = _rec(res, "n2")["counts"]["n"]
    assert 10 <= n < 30 and rs["summary"] is not None          # 10 to 29: "Modest" elsewhere, "Small" for a thrust
    assert rs["caveats"][0].startswith(f"Small sample: only {n} completed cases")


@pytest.mark.parametrize("dates,want", [({"from": "2018", "to": "2020"}, 3), ({"from": "2019", "to": "2021"}, 4)])
def test_too_few_thrusts_are_not_summarized_but_still_listed(tw, dates, want):
    norm, res = _run(_plan(dates=dates))
    rows = res["tables"]["n2"].rows
    n = sum(1 for r in rows if r.get("close.20s") is not None)
    assert n == want and n < present.THRUST_TOO_FEW
    rs = _research(norm, res)
    assert rs["summary"] is None
    assert rs["interpretation"] == [present.TH_TOO_FEW.format(n=f"{n}")]
    page = present.for_member(res, norm, res["tables"])["answer"]["tables"]
    assert len(next(p for p in page if p["id"] == "n2")["rows"]) == len(rows)


def test_five_thrusts_are_summarized(tw):
    norm, res = _run(_plan(dates={"from": "2016", "to": "2023"}))
    n = _rec(res, "n2")["counts"]["n"]
    assert n >= present.THRUST_TOO_FEW
    assert _research(norm, res)["summary"] is not None


def test_a_study_without_a_thrust_keeps_its_own_sample_rule(tw):
    from api.services.uct_agent.study import display as D
    summ = [{"stats": {"n": 3}, "total": 3}]
    assert D.caveats(summ, None)[0].startswith("Small sample")
    assert D.caveats([{"stats": {"n": 20}, "total": 20}], None)[0].startswith("Modest sample")


# ── validation, the card bound, the guide ──────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("leaf", [
    {"s": "b", "op": "thrust", "v": [80, 20], "within": 10}, {"s": "b", "op": "thrust", "v": [20, 20], "within": 10},
    {"s": "b", "op": "thrust", "v": 20, "within": 10}, {"s": "b", "op": "thrust", "v": [20, 80]},
    {"s": "b", "op": "thrust", "v": [20, 80], "within": 0}, {"s": "b", "op": "thrust", "v": [20, 80], "within": 61},
    {"s": "b", "op": "thrust", "v": [20, 80], "within": True}, {"s": "b", "op": "gt", "v": 1, "within": 3}])
def test_malformed_thrust_leaves_are_refused(leaf):
    assert C.check(leaf, {"b"}) is not None


def test_the_thrust_lines_fit_the_card_with_every_other_disclosure():
    from tests.test_uct_agent_study_multi import _worst_case_plan
    plan = _worst_case_plan()
    th = {"name": "zweig", "leaves": [{"v": [0.40, 0.615], "within": 60, "label": "L" * 120, "universe": "nasdaq",
                                       "first": "2011-01-03", "warmup": {"n": 50, "sessions": 99999}}]}
    lines = present.thrust_lines(th, {"from": "2005-01-01", "to": None})
    lines2 = present.thrust_lines(th, {"from": "2020-01-01", "to": None})
    assert len(lines) == len(lines2) == present.TH_MAX_LINES
    assert 1 + len(present.proxy_lines(plan)) + len(present.alignment_lines(plan)) + present.TH_MAX_LINES \
        <= present.STUDY_MAX_FACTS
    assert all(len(x) <= present.STUDY_MAX_FACT_CHARS for x in lines + lines2)
    # #3910's calendar lines (up to 3) and the thrust lines together could pass the card, so a plan holds ONE such
    # rule (plan.validate: one_event_rule), pinned below
    cal_max = present.calendar_line_count({"rule": "before_holiday", "n": 10, "holiday": "presidents", "years": "midterm"})
    assert 1 + len(present.proxy_lines(plan)) + len(present.alignment_lines(plan)) + cal_max <= present.STUDY_MAX_FACTS


@pytest.mark.parametrize("second", [
    {"id": "n9", "op": "calendar_events", "in": {"s": SPY}, "args": {"rule": "month", "month": 12}},
    {"id": "n9", "op": "find", "in": {"b": _ref(u="us", field="pct_above_50sma", n=None)},
     "args": {"cond": {"s": "b", "op": "thrust", "v": [20, 80], "within": 10}, "episodes": "all"}},
    {"id": "n9", "op": "find", "in": {"b": _ref(u="us", field="pct_above_50sma", n=None)},
     "args": {"cond": {"not": {"s": "b", "op": "thrust", "v": [20, 80], "within": 10}}, "episodes": "all"}},
    {"id": "n9", "op": "find", "in": {"b": _ref(u="us", field="pct_above_50sma", n=None)},
     "args": {"cond": {"any": [{"s": "b", "op": "gt", "v": 1},
                               {"s": "b", "op": "thrust", "v": [20, 80], "within": 10}]}, "episodes": "all"}},
    {"id": "n9", "op": "find", "in": {"b": _ref()}, "args": {"name": "zweig", "episodes": "all"}}])
def test_one_event_rule_per_plan(tw, second):
    p = _plan()
    p["nodes"].append(second)
    norm, why = P.validate(p)
    assert why is not None and why["code"] == "one_event_rule", why
    lone = {"v": 1, "nodes": [second], "show": {"tables": ["$n9"], "summary": "tables.v1"}}
    assert P.validate(lone)[1] is None, P.validate(lone)[1]


def test_a_plain_find_beside_a_thrust_is_fine(tw):
    p = _plan()
    p["nodes"].append({"id": "n9", "op": "find", "in": {"x": {"ds": "price.daily", "key": {"symbol": "SPY"},
                                                             "field": "day_pct"}},
                       "args": {"cond": {"s": "x", "op": "lte", "v": -3}, "episodes": "all"}})
    assert P.validate(p)[1] is None


def test_the_guide_teaches_thrusts_with_a_valid_plan(tw):
    assert "thrust" in guide.THRUST_RULE and "zweig" in guide.THRUST_RULE
    ex = [p for _w, p in guide.EXAMPLES if any((n.get("args") or {}).get("name") == "zweig" for n in p["nodes"])]
    assert len(ex) == 1 and P.validate(ex[0])[1] is None


def test_thresholds_are_written_as_the_rule_writes_them():
    assert [present._num_words(v) for v in (0.4, 0.615, 80, 20.0, 1.5)] == ["0.40", "0.615", "80", "20", "1.50"]


# ── after the #3910 merge: both families side by side ─────────────────────────────────────────────────────────

from tests.test_uct_agent_study_guide import live_env  # noqa: F401,E402 — fixture used by name


def test_both_families_rules_are_in_the_guide(live_env):
    lines = guide.guide_lines()
    assert guide.CALENDAR_RULE in lines and guide.THRUST_RULE in lines
    assert lines.index(guide.CALENDAR_RULE) < lines.index(guide.THRUST_RULE)


def test_too_few_is_for_thrusts_only_a_short_calendar_study_is_still_summarized(tw):
    # a calendar study with fewer than THRUST_TOO_FEW windows keeps its summary (its own rule: "Small sample" under 30)
    p = {"v": 1, "dates": {"from": "2021", "to": "2023"}, "nodes": [
        {"id": "n1", "op": "calendar_events", "in": {"s": SPY}, "args": {"rule": "month", "month": 12}},
        {"id": "n2", "op": "stats", "in": {"t": "$n1"}, "args": {"of": "close.window"}}],
        "show": {"tables": ["$n1", "$n2"], "summary": "stats.v1"}}
    norm, res = _run(p)
    n = sum(1 for r in res["tables"]["n1"].rows if r.get("close.window") is not None)
    assert 0 < n < present.THRUST_TOO_FEW
    rs = _research(norm, res)
    assert rs["summary"] is not None and rs["interpretation"] != [present.TH_TOO_FEW.format(n=f"{n}")]
    assert rs["caveats"][0].startswith(f"Small sample: only {n} completed")
