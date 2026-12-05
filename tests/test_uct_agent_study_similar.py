"""S7: the `similar` operator and the `analogs.breadth` preset on INVENTED fixtures.

* Hand-computed vectors on tiny series (one to three measures): z-scored weighted distance, ties, min_gap between
  analogs, the reference session and its min_gap neighbourhood excluded, missing values (the engine's 40% rule), weights,
  the top_n cap, forward columns (incomplete per S3's last-stored-close rule).
* Parity with the engine (`breadth_analogues`, used READ-ONLY): the live path (`find_analogues` over invented Breadth
  Monitor rows, its `get_history` patched) against this op over the same rows; the held path (the preset) against
  `breadth_analogues_held.held_analogues()`: dates, distances and order. The one stated difference (the engine skips
  only the newest five sessions; this op skips the reference's min_gap neighbourhood) is its own vector.
* A performance bound (sixteen measures over 4,700 sessions), D1 / D2 / D3, 0 sockets, value-free logs, digests.
* Mutants of ops/similar.py, each caught by the vectors.
No real market value appears here.
"""
from __future__ import annotations

import inspect
import math
import re
import socket
import time

import pytest

from api.services import breadth_analogues as BA
from api.services import breadth_analogues_held as BAH
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import catalog
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import policy, present
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.datasets import analogs as AN
from api.services.uct_agent.study.ops import similar as SIM
from api.services.uct_agent.study.ops import similar_math as SM
from api.services.uct_agent.study.store import STORE

from tests.test_uct_agent_study_series import BREADTH, NOW, SPY_CLOSE, world  # noqa: F401  (the S2b fixture)

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

SRC_A = ("fixture", "public")
SRC_B = ("fixture", "private")


# ── tiny fixtures ──────────────────────────────────────────────────────────────────────────────────────────────

def _sessions(n: int, first: str = "2024-01-02") -> list:
    cal = [d for d in T.calendar_through("2026-11-25") if d >= first]
    return cal[:n]


def _feat(cols: dict, cal: list, *, source=SRC_A, ds="breadth.daily", today=None) -> O.Table:
    """A series table: `cols` = {field: [value per session or None]}, on the sessions `cal`."""
    rows = []
    for i, d in enumerate(cal):
        r = {"date": d}
        for f, vs in cols.items():
            if vs[i] is not None:
                r[f] = float(vs[i])
        rows.append(r)
    info = {"today": today or cal[-1], "first": cal[0], "basis": "final", "behind": 0, "stale": False,
            "today_et": cal[-1], "member_source": "UCT breadth"}
    return O.Table(type="series", columns=[{"key": "date", "type": "date"}] +
                   [{"key": f, "type": "number", "source": source} for f in cols],
                   rows=rows, sources=frozenset({source}),
                   meta={"datasets": {ds: info}, "member_sources": ["UCT breadth"], "align": {}, "notes": [], "ds": ds})


def _close(cal: list, *, stop=None, source=SRC_A) -> O.Table:
    """closes 100 + i on session i, stored through `stop` (a store that stopped short) while today is cal[-1]."""
    t = _feat({"close": [100.0 + i for i in range(len(cal))]}, cal, source=source, ds="price.daily")
    if stop:
        t.rows = [r for r in t.rows if r["date"] <= stop]
    return t


def _run(inputs, args, mod=None):
    why = O.OPS["similar"].check_args(args)
    assert why is None, why
    fn = mod._similar if mod else O.OPS["similar"].run
    return fn(inputs, args, {})


def _textbook(values: list, weights: list, a: int, b: int) -> float:
    """The weighted z-scored Euclidean distance written out: population mean / deviation per measure (deviation
    floored at 0.01; fewer than two values -> 0 / 1), over the measures both sessions have."""
    stats = []
    for j in range(len(weights)):
        xs = [v[j] for v in values if v[j] is not None]
        if len(xs) < 2:
            stats.append((0.0, 1.0))
            continue
        m = sum(xs) / len(xs)
        stats.append((m, max(math.sqrt(max(sum(x * x for x in xs) / len(xs) - m * m, 0)), 0.01)))
    num = den = 0.0
    for j, w in enumerate(weights):
        if values[a][j] is None or values[b][j] is None:
            continue
        m, s = stats[j]
        num += w * ((values[a][j] - m) / s - (values[b][j] - m) / s) ** 2
        den += w
    return math.sqrt(num / den)


# ── hand-computed vectors (search, then the op) ────────────────────────────────────────────────────────────────

# x = 0 2 4 6 (mean 3, deviation sqrt 5), y constant (deviation floored, never a difference), z = 10 0 0 10 (mean 5,
# deviation 5); reference = the last session; min_gap 1 so all three earlier sessions are candidates.
HAND = [[0.0, 1.0, 10.0], [2.0, 1.0, 0.0], [4.0, 1.0, 0.0], [6.0, 1.0, 10.0]]


def _check_hand(m):
    # weights 2 / 1 / 1:  s2 sqrt(1.4), s1 sqrt(2.6), s0 sqrt(3.6), by hand
    got = m.search(_sessions(4), HAND, 3, top_n=3, min_gap=1, weights=[2.0, 1.0, 1.0])
    assert [i for i, _d in got["selected"]] == [2, 1, 0]
    for (i, d), want in zip(got["selected"], (1.4, 2.6, 3.6)):
        assert d == pytest.approx(math.sqrt(want), rel=1e-12)
    # equal weights: s2 sqrt(1.6) first; s0 and s1 both sqrt(2.4)
    got = m.search(_sessions(4), HAND, 3, top_n=3, min_gap=1, weights=[1.0, 1.0, 1.0])
    assert got["selected"][0][0] == 2 and got["selected"][0][1] == pytest.approx(math.sqrt(1.6), rel=1e-12)
    assert sorted(d for _i, d in got["selected"][1:]) == pytest.approx([math.sqrt(2.4)] * 2, rel=1e-12)
    # a single measure: distance = |difference| / deviation, the weight cancels
    one = [[v[0]] for v in HAND]
    got = m.search(_sessions(4), one, 3, top_n=3, min_gap=1, weights=[7.0])
    assert [(i, round(d, 12)) for i, d in got["selected"]] == [(2, round(2 / math.sqrt(5), 12)),
                                                                (1, round(4 / math.sqrt(5), 12)),
                                                                (0, round(6 / math.sqrt(5), 12))]
    # an exact tie keeps the EARLIER session first (find_analogues' stable sort): 0 and 4 around a reference of 2
    got = m.search(_sessions(3), [[0.0], [4.0], [2.0]], 2, top_n=2, min_gap=1, weights=[1.0])
    assert [i for i, _d in got["selected"]] == [0, 1] and got["selected"][0][1] == got["selected"][1][1]
    # the textbook formula agrees on a messier vector (weights, a constant column, a missing cell)
    vals = [[1.0, 5.0, 3.0], [2.5, 5.0, None], [0.5, 5.0, 9.0], [4.0, 5.0, 1.0], [3.0, 5.0, 2.0]]
    got = m.search(_sessions(5), vals, 4, top_n=4, min_gap=1, weights=[3.0, 0.5, 2.0])
    want = sorted(((_textbook(vals, [3.0, 0.5, 2.0], 4, i), i) for i in range(4)))
    assert [i for i, _d in got["selected"]] == [i for _d, i in want]
    assert [d for _i, d in got["selected"]] == pytest.approx([d for d, _i in want], rel=1e-12)


def _check_gap(m):
    # x = i: the nearest sessions are the newest ones. ref 29, min_gap 3: the reference and 27, 28 are never candidates;
    # 26 first, then every pick at least 3 sessions from the others
    vals = [[float(i)] for i in range(30)]
    got = m.search(_sessions(30), vals, 29, top_n=3, min_gap=3, weights=[1.0])
    assert [i for i, _d in got["selected"]] == [26, 23, 20]
    got = m.search(_sessions(30), vals, 29, top_n=10, min_gap=1, weights=[1.0])
    assert [i for i, _d in got["selected"]] == list(range(28, 18, -1))          # top_n caps; gap 1 = any neighbour
    assert all(d > 0 for _i, d in got["selected"])                              # the reference itself never appears


def _check_missing(m):
    # three measures: a session missing one (<= 40%) is compared on the other two; missing two (> 40%) is skipped
    vals = [[0.0, 0.0, 0.0], [1.0, None, 1.0], [5.0, None, None], [2.0, 2.0, 2.0], [3.0, 3.0, 3.0]]
    got = m.search(_sessions(5), vals, 4, top_n=4, min_gap=1, weights=[1.0, 1.0, 1.0])
    assert got["skipped"] == 1 and 2 not in [i for i, _d in got["selected"]]
    d1 = dict((i, d) for i, d in got["selected"])[1]
    assert d1 == pytest.approx(_textbook(vals, [1.0, 1.0, 1.0], 4, 1), rel=1e-12)
    # exactly 40% missing (two of five) is still compared, as `_extract_vector` does; three of five is skipped
    five = [[0.0] * 5, [1.0, None, None, 1.0, 1.0], [1.0, None, None, None, 1.0], [2.0] * 5, [3.0] * 5]
    got = m.search(_sessions(5), five, 4, top_n=4, min_gap=1, weights=[1.0] * 5)
    assert got["skipped"] == 1 and sorted(i for i, _d in got["selected"]) == [0, 1, 3]
    # a reference missing too many is refused upstream (no vector), never compared on what is left
    vals[4] = [3.0, None, None]
    assert m.search(_sessions(5), vals, 4, top_n=4, min_gap=1, weights=[1.0, 1.0, 1.0])["ref_vector"] is False


def _check_op(m):
    """The op over tables: weights by feature name, the forward columns, counts and notes."""
    cal = _sessions(30)
    x = [float(i) for i in range(30)]
    y = [float((i * 7) % 11) for i in range(30)]
    t = _feat({"x": x, "y": y}, cal)
    base = _run({"a": t}, {"min_gap": "3S", "top_n": 3}, m)
    heavy = _run({"a": t}, {"min_gap": "3S", "top_n": 3, "weights": {"y": 9.0}}, m)
    vals = [[a, b] for a, b in zip(x, y)]
    for res, w in ((base, [1.0, 1.0]), (heavy, [1.0, 9.0])):
        want = [_textbook(vals, w, 29, int(cal.index(r["date"]))) for r in res.table.rows]
        assert [r["distance"] for r in res.table.rows] == [round(d, 3) for d in want]
        assert [r["distance"] for r in res.table.rows] == sorted(r["distance"] for r in res.table.rows)
    assert [r["date"] for r in base.table.rows] != [r["date"] for r in heavy.table.rows]   # the weight matters
    # forward columns over S2b's forward: 5 sessions after each analog, on closes 100 + i. KNOWABILITY (2026-12-05):
    # the features are breadth (published after the close), the closes price, so each window starts at the NEXT close
    one = _feat({"x": x}, cal)
    res = _run({"a": one, "fwd": _close(cal)}, {"min_gap": "3S", "top_n": 3, "horizons": [{"sessions": 5}]}, m)
    # (the profile readings are the default since 2026-12-04: the measure "x" sits after distance)
    assert res.table.keys() == ["date", "distance", "x", "entry", "close.5s"]
    assert all(r["entry"] == cal[cal.index(r["date"]) + 1] for r in res.table.rows)
    got = {r["date"]: r["close.5s"] for r in res.table.rows}
    assert got[cal[26]] is None                                          # 27 + 5 is past the last stored close
    assert got[cal[23]] == pytest.approx(((100 + 29) / (100 + 24) - 1) * 100)
    assert got[cal[20]] == pytest.approx(((100 + 26) / (100 + 21) - 1) * 100)
    assert res.counts["fwd_incomplete_note"] == "1 too recent to measure" and res.counts["fwd_n"] == 2
    # a store that stopped short: a window ending after the LAST STORED close is incomplete (S3), never missing
    res = _run({"a": one, "fwd": _close(cal, stop=cal[27])}, {"min_gap": "3S", "top_n": 3,
                                                               "horizons": [{"sessions": 5}]}, m)
    assert [r["close.5s"] is None for r in res.table.rows] == [True, True, False]
    assert res.counts["fwd_incomplete_note"] == "2 too recent to measure" and "fwd_missing_note" not in res.counts


@pytest.mark.parametrize("check", [_check_hand, _check_gap, _check_missing, _check_op],
                         ids=["hand", "gap", "missing", "op"])
def test_hand_computed_vectors(check):
    check(SIM)


def test_a_reference_date_compares_only_earlier_sessions_and_counts_what_is_missing():
    cal = _sessions(40)
    x = [float(i % 10) for i in range(40)]
    x[5] = None
    t = _feat({"x": x}, cal)
    res = _run({"a": t}, {"ref": cal[30], "min_gap": "2S", "top_n": 10})
    dates = [r["date"] for r in res.table.rows]
    assert all(d <= cal[28] for d in dates)                     # nothing after the reference, nor its neighbourhood
    assert res.counts["ref"] == cal[30] and res.counts["window_to"] == cal[30]
    assert res.counts["missing_values"] == 1 and res.counts["skipped"] == 1 and "skipped_note" in res.counts
    # the value recurs every ten sessions: the exact matches (distance 0) of cal[30] are sessions 0, 10 and 20, the
    # earlier first (session 5's value is unknown, so it is skipped)
    assert dates[:3] == [cal[0], cal[10], cal[20]] and res.table.rows[0]["distance"] == 0.0
    # lookback narrows the window (and so the statistics) to the sessions ending at the reference
    res = _run({"a": t}, {"ref": cal[30], "min_gap": "2S", "top_n": 10, "lookback": 20})
    assert res.counts["window_from"] == cal[11] and all(r["date"] >= cal[11] for r in res.table.rows)
    # too few measures on the reference itself: refused, never compared on what is left
    t2 = _feat({"x": x, "y": [1.0] * 30 + [None] * 10}, cal)
    with pytest.raises(O.OpRefused) as e:
        _run({"a": t2}, {"ref": cal[35]})
    assert e.value.code == "ref_incomplete"


# ── the plan: arguments and nodes ──────────────────────────────────────────────────────────────────────────────

US = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": BREADTH}


def _plan(node, summary="tables.v1"):
    return {"v": 1, "nodes": [{"id": "n1", "op": "similar", **node}], "show": {"tables": ["$n1"], "summary": summary}}


@pytest.mark.parametrize("node", [
    {"in": {"a": US}, "args": {"top_n": 11}},
    {"in": {"a": US}, "args": {"top_n": 0}},
    {"in": {"a": US}, "args": {"min_gap": "0S"}},
    {"in": {"a": US}, "args": {"min_gap": "61S"}},
    {"in": {"a": US}, "args": {"min_gap": "10"}},
    {"in": {"a": US}, "args": {"lookback": 19}},
    {"in": {"a": US}, "args": {"lookback": 4701}},
    {"in": {"a": US}, "args": {"ref": "yesterday"}},
    {"in": {"a": US}, "args": {"weights": {"pct_above_50sma": 0}}},
    {"in": {"a": US}, "args": {"weights": {"nope": 1.0}}},
    {"in": {"a": US}, "args": {"weights": {"pct_above_50sma": 11}}},
    {"in": {"a": US}, "args": {"kind": "change"}},
    {"in": {"a": US}, "args": {"horizons": [{"sessions": 5}]}},                       # horizons without fwd
    {"in": {"a": US, "fwd": SPY_CLOSE}, "args": {}},                                  # fwd without horizons
    {"in": {"a": US, "fwd": {**SPY_CLOSE, "field": ["close", "open"]}}, "args": {"horizons": [{"sessions": 5}]}},
    {"in": {"a": SPY_CLOSE}, "args": {}},                                             # a dataset that is not similar's
    {"in": {}, "args": {}},
    {"in": {k: {**US, "key": {"universe": u}} for k, u in zip("abcde", ("us", "nyse", "nasdaq", "us", "nyse"))},
     "args": {}},                                                                     # twenty measures
    {"in": {"a": US}, "args": {"bogus": 1}},
], ids=lambda n: str(sorted((n.get("args") or {}).items()))[:40] + str(len(n.get("in") or {})))
def test_bad_arguments_are_refused_before_admission(world, node):
    _norm, why = P.validate(_plan(node))
    assert why is not None and why["code"] in ("bad_args", "bad_series", "bad_inputs"), why


@pytest.mark.parametrize("args", [{"preset": "analogs.breadth", "ref": "2026-01-02"},
                                  {"preset": "analogs.breadth", "weights": {"vix": 1.0}},
                                  {"preset": "analogs.breadth", "min_gap": "5S"},
                                  {"preset": "analogs.breadth", "lookback": 100},
                                  {"preset": "analogs.other"}])
def test_the_preset_takes_only_its_own_settings(world, monkeypatch, args):
    monkeypatch.setattr(AN, "check_available", lambda: None)
    _norm, why = P.validate(_plan({"in": {}, "args": args}))
    assert why is not None and why["code"] == "bad_args"
    _norm, why = P.validate(_plan({"in": {"a": US}, "args": {"preset": "analogs.breadth"}}))
    assert why is not None and "no feature inputs" in why["detail"]


# ── end to end through the executor (the S2b world: breadth + SPY) ──────────────────────────────────────────────

def _e2e(turn, extra_args=None, fwd=True):
    args = {"top_n": 5, **({"horizons": [{"sessions": 20}, {"months": 1}]} if fwd else {}), **(extra_args or {})}
    ins = {"a": US, **({"fwd": SPY_CLOSE} if fwd else {})}
    norm, why = P.validate(_plan({"in": ins, "args": args}, "similar.v1"))
    assert why is None, why
    return norm, X.run(norm, user_id=7, turn_id=turn)


def test_end_to_end_breadth_today_with_what_followed(world):
    norm, res = _e2e("t-sim")
    n = res["nodes"][0]
    assert n["status"] == "ok", n
    t = res["tables"]["n1"]
    assert t.keys() == ["date", "distance", *BREADTH, "entry", "close.20s", "close.1m"]   # profile: the default
    assert len(t.rows) == 5 and [r["distance"] for r in t.rows] == sorted(r["distance"] for r in t.rows)
    assert n["counts"]["ref"] == "2026-11-24"            # breadth's own today (one session behind)
    dates = [r["date"] for r in t.rows]
    cal = list(T.calendar_through("2026-11-24"))
    idx = [cal.index(d) for d in dates]
    assert all(cal.index("2026-11-24") - i >= 10 for i in idx)
    assert all(abs(a - b) >= 10 for a in idx for b in idx if a != b)
    # 4,700-session cap stated; the template renders with no gap and no invented number
    assert any("latest 4700 sessions" in x for x in n["notes"])
    ans = present.for_member(res, norm, res["tables"])["answer"]
    text = "\n".join(ans["text"])
    assert not re.search(r"\{|\}", text) and "most like 2026-11-24, over 4 measures" in text
    assert "20 sessions after them, the outcome was higher" in text
    assert ans["text"][-1] == "A record of what followed similar sessions, not a forecast."
    assert "UCT breadth: final · 2026-11-24, 1 session behind." in ans["header"]


def test_deterministic_rows_and_digest(world):
    a = _e2e("t-det-a")[1]["nodes"][0]["handle"]["digest"]
    b = _e2e("t-det-b")[1]["nodes"][0]["handle"]["digest"]
    assert a == b


def test_d2_another_user_cannot_read_a_similar_handle_and_the_model_gets_its_type_only(world):
    ref = _e2e("t-d2")[1]["nodes"][0]["handle"]["ref"]
    assert STORE.get(7, ref) is not None
    assert STORE.get(8, ref) is None and STORE.describe(8, ref) is None
    assert STORE.get(8, ref.replace("t-d2", "t-d2x")) is None
    assert STORE.describe(7, ref, for_model=True) == {"type": "table"}


def test_d3_a_none_input_taints_the_answer(monkeypatch):
    monkeypatch.setitem(policy.AI_USE, SRC_A, "values")
    cal = _sessions(40)
    pub = _feat({"x": [float(i % 7) for i in range(40)]}, cal)
    priv = _feat({"y": [float(i % 5) for i in range(40)]}, cal, source=SRC_B)
    assert X.model_level(_run({"a": pub}, {}).table) == "values"
    assert X.model_level(_run({"a": pub, "b": priv}, {}).table) == "none"
    assert X.model_level(_run({"a": pub, "fwd": _close(cal, source=SRC_B)}, {"horizons": [{"sessions": 1}]}).table) == "none"
    assert X.model_level(_run({"a": pub, "fwd": _close(cal)}, {"horizons": [{"sessions": 1}]}).table) == "values"
    # the distance column carries the most restrictive feature source
    t = _run({"a": pub, "b": priv}, {}).table
    assert t.column("distance")["source"] == SRC_B
    # by default every source is `none` (default-deny): the preset's source has no AI_USE entry at all
    assert policy.level_of(AN.SOURCE) == "none" and AN.SOURCE not in policy.AI_USE


def test_d1_the_census_covers_similar_and_the_preset():
    from tests.test_uct_agent_study_catalog import _census, _study_files
    files = {p.name: p for p in _study_files()}
    for name in ("similar.py", "analogs.py"):
        p = files[name]
        assert _census(p, p.read_text(encoding="utf-8")) == [], name
    p = files["similar.py"]
    mutant = p.read_text(encoding="utf-8").replace("import math\n", "import math\nfrom api.services.uct_agent.turn_v2 import ISOLATED_NOTE\n", 1)
    assert _census(p, mutant)


def test_zero_sockets_and_value_free_logs(world, monkeypatch, caplog):
    attempts = []
    monkeypatch.setattr(socket.socket, "connect", lambda *a, **k: attempts.append(1))
    monkeypatch.setattr(socket, "create_connection", lambda *a, **k: attempts.append(1))
    import logging
    caplog.set_level(logging.DEBUG)
    res = _e2e("t-net")[1]
    assert attempts == [] and res["provider_calls"] == 0 and res["nodes"][0]["status"] == "ok"
    for rec in caplog.records:
        if rec.name.startswith("uct_agent.study"):
            assert re.fullmatch(r"uct_agent\.study op=[a-z_.]+ status=[a-z]+ ms=\d+", rec.getMessage())


# ── performance ────────────────────────────────────────────────────────────────────────────────────────────────

def test_sixteen_measures_over_4700_sessions_within_500_ms():
    cal = [d for d in T.calendar_through("2026-11-25")][-4700:]
    assert len(cal) == 4700
    tabs = {}
    for k in "abcd":
        cols = {f"{k}{j}": [None if (i * 31 + j) % 97 == 0 else math.sin(i / (7.0 + j) + ord(k)) * (1 + j)
                            for i in range(4700)] for j in range(4)}
        tabs[k] = _feat(cols, cal)
    best = math.inf
    for _ in range(3):
        t0 = time.perf_counter()
        res = _run(tabs, {"top_n": 10})
        best = min(best, time.perf_counter() - t0)
    assert len(res.table.rows) == 10 and res.counts["measures"] == 16 and res.counts["sessions"] == 4700
    print(f"\nS7 similar: 16 measures x 4700 sessions in {best * 1000:.0f} ms")
    assert best <= 0.5


# ── parity with the engine ─────────────────────────────────────────────────────────────────────────────────────

def _monitor_rows(n: int = 520, *, twin_at: int = None) -> list:
    """Invented Breadth Monitor rows (oldest first), every ANALOGUE_METRICS key, a few missing values, some rows
    missing more than 40% (skipped by both). `twin_at`: plant a copy of the newest row that many sessions before it."""
    cal = [d for d in T.calendar_through("2026-11-20")][-n:]
    rows = []
    for i, d in enumerate(cal):
        r = {"date": d, "sp500_close": 4000.0 + 3.0 * i + 25.0 * math.sin(i / 9.0)}
        for j, (k, _w) in enumerate(BA.ANALOGUE_METRICS):
            v = round((math.sin(i * 12.9898 + j * 78.233) * 43758.5453) % 1.0 * 100.0, 2)   # scrambled, deterministic
            if (i * 13 + j * 7) % 89 == 0:
                v = None                                   # an isolated missing cell
            if i % 61 == 7 and j < 8:
                v = None                                   # half the measures missing: the whole row is skipped
            r[k] = v
        rows.append(r)
    if twin_at:
        rows[-1 - twin_at] = {**rows[-1], "date": rows[-1 - twin_at]["date"],
                              "sp500_close": rows[-1 - twin_at]["sp500_close"]}
    return rows


def _engine_answer(monkeypatch, rows, top_n=10):
    monkeypatch.setattr(BA, "get_history", lambda lookback_days: list(reversed(rows))[:lookback_days])
    BA.invalidate_cache()
    return BA.find_analogues(top_n=top_n)


def _op_over(rows, top_n=10):
    """This op over the same rows: four inputs of four measures, in ANALOGUE_METRICS order, the engine's weights."""
    cal = [r["date"] for r in rows]
    keys = [k for k, _w in BA.ANALOGUE_METRICS]
    tabs = {name: _feat({k: [r[k] for r in rows] for k in keys[4 * q: 4 * q + 4]}, cal)
            for q, name in enumerate("abcd")}
    return _run(tabs, {"top_n": top_n, "lookback": 500, "weights": dict(BA.ANALOGUE_METRICS)})


@pytest.fixture()
def clean_engine():
    BA.invalidate_cache()
    yield
    BA.invalidate_cache()


def test_parity_live_the_op_equals_find_analogues_over_the_same_rows(monkeypatch, clean_engine):
    rows = _monitor_rows()
    eng = _engine_answer(monkeypatch, rows)
    assert len(eng["analogues"]) == 10 and eng["reference_date"] == rows[-1]["date"]
    # precondition for exact parity: no engine match inside the op's excluded neighbourhood (5 to 9 sessions back)
    cal = [r["date"] for r in rows]
    assert all(len(cal) - 1 - cal.index(a["date"]) >= 10 for a in eng["analogues"])
    got = _op_over(rows)
    assert [(r["date"], r["distance"]) for r in got.table.rows] == [(a["date"], a["distance"]) for a in eng["analogues"]]
    assert got.counts["skipped"] > 0                         # the 40% rule fired, the same rows on both sides
    # the arithmetic itself, not just its rounding: search() against the engine's own functions, bit for bit
    keys = [k for k, _w in BA.ANALOGUE_METRICS]
    window = rows[-500:]
    means, stds = BA._compute_stats(window)
    ref = BA._extract_vector(window[-1])
    s = SIM.search([r["date"] for r in window], [[r[k] for k in keys] for r in window], 499, top_n=10, min_gap=10,
                   weights=[w for _k, w in BA.ANALOGUE_METRICS])
    for i, d in s["selected"]:
        assert d == BA._normalized_distance(ref, BA._extract_vector(window[i]), means, stds)
    # the skip rule is the engine's: a session is skipped exactly when _extract_vector gives None
    assert s["skipped"] == sum(1 for r in window[:490] if BA._extract_vector(r) is None)


def test_the_stated_difference_the_engine_may_return_a_session_inside_the_gap(monkeypatch, clean_engine):
    rows = _monitor_rows(twin_at=7)
    eng = _engine_answer(monkeypatch, rows)
    assert eng["analogues"][0]["date"] == rows[-8]["date"] and eng["analogues"][0]["distance"] == 0.0
    got = _op_over(rows)
    assert rows[-8]["date"] not in [r["date"] for r in got.table.rows]
    # apart from the twin (and what its gap shadowed) the answers agree in order
    rest = [a["date"] for a in eng["analogues"][1:]]
    mine = [r["date"] for r in got.table.rows]
    assert [d for d in mine if d in rest] == [d for d in rest if d in mine] and len(set(mine) & set(rest)) >= 8


def _preset(top_n=5, fwd=None, horizons=None):
    args = {"preset": "analogs.breadth", "top_n": top_n, **({"horizons": horizons} if horizons else {})}
    return _run({**({"fwd": fwd} if fwd else {})}, args)


def test_parity_held_the_preset_serves_exactly_what_the_engine_holds(monkeypatch, clean_engine):
    monkeypatch.setattr(T, "now_et", lambda: NOW)
    monkeypatch.setattr(AN, "check_available", lambda: None)
    rows = _monitor_rows()
    eng = _engine_answer(monkeypatch, rows, top_n=10)
    monkeypatch.setattr(BA, "get_history", lambda *_a, **_k: pytest.fail("the preset searched"))
    held, _built, how = BAH.held_analogues()
    assert how == "held" and held["analogues"] == eng["analogues"]
    for n in (1, 5, 10):
        res = _preset(n)
        assert [(r["date"], r["distance"]) for r in res.table.rows] == \
               [(a["date"], a["distance"]) for a in held["analogues"][:n]]
        assert res.counts["ref"] == eng["reference_date"] and res.counts["held"] == 10
    # the held answer and a fresh computation by this op over the same rows agree (held = live)
    live = _op_over(rows)
    assert [(r["date"], r["distance"]) for r in live.table.rows] == [(r["date"], r["distance"]) for r in _preset(10).table.rows]
    # forward columns on the held dates, S2b's rules (the store stops at the reference: the latest are too recent)
    cal = [r["date"] for r in rows]
    res = _preset(10, fwd=_close(cal), horizons=[{"sessions": 20}])
    assert "close.20s" in res.table.keys()
    recent = [r for r in res.table.rows if len(cal) - 1 - cal.index(r["date"]) < 20]
    assert all(r["close.20s"] is None for r in recent)
    assert all(r["close.20s"] is not None for r in res.table.rows if r not in recent)
    if recent:
        assert res.counts["fwd_incomplete_note"] == f"{len(recent)} too recent to measure"
    assert X.model_level(res.table) == "none"


def test_the_preset_never_searches_and_says_when_nothing_is_held(monkeypatch, clean_engine):
    monkeypatch.setattr(T, "now_et", lambda: NOW)
    monkeypatch.setattr(AN, "check_available", lambda: None)
    monkeypatch.setattr(BA, "get_history", lambda *_a, **_k: pytest.fail("the preset searched"))
    with pytest.raises(O.OpRefused) as e:
        _preset()
    assert e.value.code == "not_held" and e.value.outcome == "unsupported" and not BA._cache
    # an expired entry is served, labelled stale, and never worked out again
    BA._cache[5] = {"ts": time.time() - 7 * 3600, "data": {"reference_date": "2026-11-24", "reference_metrics": {},
                                                           "analogues": [{"date": "2025-01-06", "distance": 0.5}]}}
    res = _preset(5)
    assert [r["date"] for r in res.table.rows] == ["2025-01-06"] and "stale_note" in res.counts
    assert res.table.meta["datasets"]["analogs.breadth"]["stale"] is True and "fewer_note" in res.counts


def test_the_preset_is_dormant_by_default_and_needs_a_licensing_row(world, monkeypatch, clean_engine):
    _norm, why = P.validate(_plan({"in": {}, "args": {"preset": "analogs.breadth"}}))
    assert why is not None and "isn't available for studies right now" in why["detail"]
    # arming market.analogs alone (an owner act) is not enough: the source has no display row (class U)
    monkeypatch.setenv(gw.KINDS_ENV, f"bars.daily,{'study.run'},market.analogs")
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, "market.analogs")
    assert catalog.available(AN.spec()) is True
    assert catalog.licensing_class(AN.SOURCE) == "U"
    _norm, why = P.validate(_plan({"in": {}, "args": {"preset": "analogs.breadth"}}))
    assert why is not None and "can't be shown to members" in why["detail"]
    # and the run re-checks at run time (a plan validated while armed, run after disarming)
    monkeypatch.setattr(catalog, "displayable", lambda src: True)
    norm, why = P.validate(_plan({"in": {}, "args": {"preset": "analogs.breadth"}}))
    assert why is None
    monkeypatch.delenv(gw.ISOLATED_KINDS_ENV)
    res = X.run(norm, user_id=7, turn_id="t-disarmed")
    assert res["nodes"][0]["status"] == "unavailable" and res["nodes"][0]["code"] == "not_available"


def test_the_preset_dataset_is_derived_from_the_engine():
    s = AN.spec()
    assert s is not None and s.gate == ("kind:market.analogs",) and s.ops == frozenset({"similar"})
    assert [f.key for f in s.fields()] == [k for k, _w in BA.ANALOGUE_METRICS]
    assert s.loader == "api.services.breadth_analogues_held.held_analogues"
    assert not gw.isolated_enabled("market.analogs")         # O-8: the kind it inherits is off


# ── mutants ────────────────────────────────────────────────────────────────────────────────────────────────────

def _check_all(m):
    for c in (_check_hand, _check_gap, _check_missing, _check_op):
        c(m)


MUTANTS = [
    ("distance not z-scored", "    means, stds = ba._compute_stats(rows)\n",
     "    means, stds = ba._compute_stats(rows)\n    means, stds = {k: 0.0 for k in slots}, {k: 1.0 for k in slots}\n"),
    ("weights ignored in the distance", "stds[slots[j]] * math.sqrt(eng_w[j] / weights[j])", "stds[slots[j]]"),
    ("weights ignored by name", "weights = [float(wmap.get(n, 1.0)) for n in names]", "weights = [1.0 for n in names]"),
    ("min_gap between analogs off by one", "if any(abs(i - j) < min_gap for j, _d in selected):",
     "if any(abs(i - j) <= min_gap for j, _d in selected):"),
    ("ref neighbourhood off by one", "range(0, ref_idx - min_gap + 1)", "range(0, ref_idx - min_gap + 2)"),
    ("the reference date included", "range(0, ref_idx - min_gap + 1)", "range(0, ref_idx + 1)"),
    ("sorted descending", "cands.sort(key=lambda x: (x[0], x[1]))", "cands.sort(key=lambda x: (x[0], x[1]), reverse=True)"),
    ("ties keep the later session", "cands.sort(key=lambda x: (x[0], x[1]))", "cands.sort(key=lambda x: (x[0], -x[1]))"),
    ("missing rule at 40% inclusive", "if missing > nf * MAX_MISSING_SHARE:", "if missing >= nf * MAX_MISSING_SHARE:"),
]


def _mutant_module(src: str):
    body = src[: src.index("register_op(OpSpec(")]              # no registration: the mutant runs unregistered
    ns: dict = {"__name__": "similar_mutant"}
    exec(compile(body, "similar_mutant.py", "exec"), ns)  # noqa: S102 — a test mutant of our own module
    return type("M", (), {k: staticmethod(v) if callable(v) else v for k, v in ns.items()
                          if k in ("search", "_similar", "_generic")})


@pytest.mark.parametrize("name,old,new", MUTANTS, ids=[m[0] for m in MUTANTS])
def test_each_mutant_is_caught(name, old, new):
    src = inspect.getsource(SIM)
    assert src.count(old) == 1, name
    _check_all(_mutant_module(src))                             # the unmutated copy passes
    with pytest.raises((AssertionError, TypeError, KeyError, ValueError, IndexError)):
        _check_all(_mutant_module(src.replace(old, new)))


# ── the copied math (AUDIT S7 option c): drift from the engine goes red here ─────────────────────────────────────

DRIFT_ROWS = [
    {"breadth_score": 40.0, "uct_exposure": 50.0, "vix": 18.5, "pct_above_50sma": 55.0, "aaii_spread": -4.0},
    {"breadth_score": 62.5, "uct_exposure": 50.0, "vix": None, "pct_above_50sma": 71.0, "aaii_spread": 12.5,
     "stage2_count": 900.0},
    {"breadth_score": 51.0, "uct_exposure": 50.0, "vix": 31.0, "pct_above_50sma": 33.0, "aaii_spread": 0.0,
     "stage2_count": 400.0},
    {"breadth_score": 51.0, "uct_exposure": 50.0, "vix": 31.0, "pct_above_50sma": 33.0, "hi_ratio": 2.0},
]
_KEYS = [k for k, _w in BA.ANALOGUE_METRICS]


def _vec(r):
    return [r.get(k) for k in _KEYS]


def _check_drift_math(copy):
    """The copy's arithmetic against the LIVE engine's, bit-equal, on fixed vectors and on the live-parity fixture
    (and its metric list and weights)."""
    assert copy.ANALOGUE_METRICS == BA.ANALOGUE_METRICS
    for rows in (DRIFT_ROWS, _monitor_rows()[-500:]):
        mc, sc = copy._compute_stats(rows)
        me, se = BA._compute_stats(rows)
        assert mc == me and sc == se
        vecs = [_vec(r) for r in rows]
        for a in vecs[-3:]:
            for b in vecs:
                assert copy._normalized_distance(a, b, mc, sc) == BA._normalized_distance(a, b, me, se)


def test_the_copied_math_equals_the_live_engine():
    import textwrap
    _check_drift_math(SM)
    for name in ("_compute_stats", "_normalized_distance"):         # and the text itself: verbatim
        assert textwrap.dedent(inspect.getsource(getattr(SM, name))) ==                textwrap.dedent(inspect.getsource(getattr(BA, name))), name
    assert SIM._engine() is SM                                   # the op computes with the copy, never the engine
    assert re.search(r"blob [0-9a-f]{40}", inspect.getsource(SM))   # the header names the engine blob it came from
    # no study module touches a private engine name (the preset reads only the public ANALOGUE_METRICS): AST, not text
    import ast
    from tests.test_uct_agent_study_catalog import _study_files
    for p in _study_files():
        tree = ast.parse(p.read_text(encoding="utf-8"))
        aliases = {a.asname or a.name for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) and n.module == "api.services"
                   for a in n.names if a.name == "breadth_analogues"}
        bad = [n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name)
               and n.value.id in aliases and n.attr.startswith("_")]
        assert bad == [], (p.name, bad)


DRIFT_MUTANTS = [
    ("deviation floor", "max(math.sqrt(max(var, 0)), 0.01)", "max(math.sqrt(max(var, 0)), 0.1)"),
    ("sample variance", "var = (sq_sums[key] / n) - (mu * mu)", "var = (sq_sums[key] / (n - 1)) - (mu * mu)"),
    ("weight dropped", "total += weight * (diff * diff)", "total += (diff * diff)"),
    ("a metric weight", '("vix",                2.0)', '("vix",                2.5)'),
]


@pytest.mark.parametrize("name,old,new", DRIFT_MUTANTS, ids=[m[0] for m in DRIFT_MUTANTS])
def test_a_drifted_copy_is_caught(name, old, new):
    src = inspect.getsource(SM)
    assert src.count(old) == 1, name

    def load(text):
        ns: dict = {"__name__": "similar_math_mutant"}
        exec(compile(text, "similar_math_mutant.py", "exec"), ns)  # noqa: S102 — a test mutant of our own module
        return type("M", (), {"ANALOGUE_METRICS": ns["ANALOGUE_METRICS"],
                              "_compute_stats": staticmethod(ns["_compute_stats"]),
                              "_normalized_distance": staticmethod(ns["_normalized_distance"])})
    _check_drift_math(load(src))                                  # the unmutated copy passes
    with pytest.raises(AssertionError):
        _check_drift_math(load(src.replace(old, new)))


# ── sessions, not stored rows (AUDIT S7) ───────────────────────────────────────────────────────────────────────

def test_sessions_missing_from_the_store_are_said_on_the_dates_line():
    cal = _sessions(40)
    x = [float(i % 10) for i in range(40)]
    y = [float(i % 4) for i in range(40)]
    for i in (12, 13, 21):
        x[i] = y[i] = None                       # no measure stored on three sessions: gaps in the store
    y[30] = None                                 # one measure missing on one session is not a store gap
    res = _run({"a": _feat({"x": x, "y": y}, cal)}, {"min_gap": "2S", "top_n": 3})
    assert res.counts["store_gaps"] == 3
    assert res.counts["dates"].endswith("(3 sessions missing from the store in this window)")
    assert any(n.startswith("3 sessions missing from the store in this window") for n in res.notes)
    clean = _run({"a": _feat({"x": [float(i % 10) for i in range(40)]}, cal)}, {"min_gap": "2S", "top_n": 3})
    assert "store_gaps" not in clean.counts and "missing from the store" not in clean.counts["dates"]


def test_the_store_gap_reaches_the_member_answer(world):
    world.breadth_skip = {"2026-06-01", "2026-06-02"}
    norm, res = _e2e("t-gap", fwd=False)
    text = " ".join(present.for_member(res, norm, res["tables"])["answer"]["text"])
    assert "(2 sessions missing from the store in this window)." in text
