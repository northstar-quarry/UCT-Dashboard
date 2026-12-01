"""S5: scan steps of a study plan (scan.find / scan.explain / scan.run), the `this_week` window, the study.explain kind.

A real screener snapshot and a real auth DB (both in tmp, invented rows: no market value), the real saved_screens
service, the real screener engine (`query.run_scan`), the real gateway counter. The starter list is fixed by the test
(the real one reads deployment flags). No model, no provider, no network.

Covers: generated plans for the family (name variants, ambiguous and missing names, explain, run + rank + exclude + top,
run -> the browser's ticker output), null-aware exclusion over the FULL match set, the stated earnings window (weekday,
weekend, holiday Friday), budget accounting (scan.find spends nothing; refusals before the charge spend nothing; two
scans per plan; the turn's allowance), F-16 (columns, compose order chain `sort.then`, criteria text, a saved screen's
own order chain), RS fail-closed (AUDIT D6), Q-A3 conformance of scan.explain, D1 (the door), 0 provider calls, and
mutants of the rules that matter.
"""
from __future__ import annotations

import inspect
import json
import re
import socket
from datetime import datetime
from pathlib import Path

import pytest

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.scan import hidden
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import kinds as skinds
from api.services.uct_agent.study import names as N
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import policy, present, today as T, weeks
from api.services.uct_agent.study.ops import scan as SC
from api.services.uct_agent.study.ops import table as TB
from api.services.uct_agent.study.store import STORE

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

ROOT = Path(__file__).resolve().parents[1]
CONTRACT = json.loads((ROOT / "app/src/agent/contract/studyScanNames.contract.json").read_text(encoding="utf-8"))
ME, OTHER = 7, 8
ROLE = {"role": "admin"} if "role" in inspect.signature(gw.read).parameters else {}
#: Wednesday 2026-12-02, 10:00 ET: "this week" is Mon 2026-11-30 .. Fri 2026-12-04
NOW = datetime(2026, 12, 2, 10, 0, tzinfo=T.ET)
THIS_WEEK = ("2026-11-30", "2026-12-04")
N_ROWS = 80

_ROW = {"company": "Co", "sector": "Technology", "price": 50.0, "chg_pct_1d": 1.0, "vol_ratio": 1.0, "rsi14": 50,
        "bars_asof": 20261201, "snapshot_date": "2026-12-02", "security_type": "Common Stock",
        "avg_dollar_vol_30d": 5e7}


def _earn(i: int):
    """Invented: every 5th has earnings this week, every 7th (not 5th) has no known date, the rest are later."""
    if i % 5 == 0:
        return ["2026-11-30", "2026-12-01", "2026-12-03", "2026-12-04"][(i // 5) % 4]
    if i % 7 == 0:
        return None
    return "2027-01-2" + str(i % 8)


def _strength(i: int):
    """Invented 3-month change: rising with i, two names without a value."""
    return None if i in (13, 41) else float(i)


def ROWS():
    return [dict(_ROW, ticker=f"T{i:02d}", chg_pct_3m=_strength(i), next_earnings_date=_earn(i), rsi14=i % 60,
                 market_cap=1e9 + i * 1e7, rs_rating_6m=50 + i % 40) for i in range(N_ROWS)]


SCREENS = {
    "Momentum Leaders": {"filters": [{"key": "chg_pct_3m", "op": "gte", "min": 5}]},
    "Swing Board": {"filters": [{"key": "rsi14", "op": "gte", "min": 10}], "sort": {"key": "rsi14", "dir": "desc"}},
    "RS Picks": {"filters": [{"key": "rs_rating_6m", "op": "gte", "min": 80}]},
    "Sneaky Order": {"filters": [{"key": "price", "op": "gte", "min": 1}],
                     "sort": {"key": "price", "dir": "desc", "then": {"key": "rs_rank", "dir": "desc"}}},
    "Big Caps": {"filters": [{"key": "market_cap", "op": "gte", "min": 1.5e9},
                             {"key": "sector", "op": "in", "values": ["Technology"]}],
                 "sort": {"key": "market_cap", "dir": "desc"}},
}
STARTERS = [
    {"id": "st-mom", "name": "Momentum", "group": "Momentum", "spec": {"filters": [{"key": "rsi14", "op": "gte", "min": 0}]}},
    {"id": "st-hid", "name": "Retired List", "hidden": True, "spec": {"filters": []}},
]


@pytest.fixture(autouse=True)
def world(tmp_path, monkeypatch):
    from api.services import auth_db
    from api.services.screener import saved_screens, snapshot_db
    for name in (gw.DATA_ENV, gw.SCAN_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV, gw.KINDS_ENV, skinds.STUDY_ENV,
                 skinds.STUDY_USERS_ENV, "UCT_AGENT_MEMBERS_ENABLED"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    snapshot_db.init_db()
    snapshot_db.upsert_rows(ROWS())
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    saved_screens.init()
    ids = {name: saved_screens.create(ME, name, spec)["id"] for name, spec in SCREENS.items()}
    saved_screens.create(OTHER, "Theirs Only", {"filters": [{"key": "price", "op": "gte", "min": 1}]})
    monkeypatch.setattr(saved_screens, "starters", lambda user=None: [dict(s) for s in STARTERS])
    monkeypatch.setattr(T, "now_et", lambda: NOW)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.SCAN_ENV, "1")
    gw._reset_for_test(None)
    STORE.clear()
    yield ids
    gw._reset_for_test(None)


def _plan(nodes, show=None, summary="tables.v1"):
    return {"v": 1, "nodes": nodes, "show": {"tables": show or [f"${nodes[-1]['id']}"], "summary": summary}}


def _run(plan, turn="t1", user=ME):
    norm, why = P.validate(plan)
    assert why is None, why
    return X.run(norm, user_id=user, turn_id=turn, role="admin")


def _by(res, nid):
    return next(n for n in res["nodes"] if n["id"] == nid)


def _scans(user=ME, turn="t1"):
    t = gw._turns.get((user, turn)) if hasattr(gw, "_turns") else None
    return getattr(t, "scans", 0) if t is not None else 0


FIND = lambda name, scope=None: {"id": "n1", "op": "scan.find", "args": {"name": name, **({"scope": scope} if scope else {})}}  # noqa: E731


# ── scan.find: generated name variants ──────────────────────────────────────────────────────────────────────────

def _variants(name: str) -> list:
    """The member's ways of naming one screen: case, filler words, a trailing scan/screen, one typo in a long word."""
    low = name.lower()
    out = [name, low, name.upper(), f"my {low}", f"the {low} screen", f"my {low} scan", f"{low} screen", f"  {low}  "]
    words = low.split(" ")
    long_i = max(range(len(words)), key=lambda i: len(words[i]))
    if len(words[long_i]) >= 5:
        w = words[long_i]
        typo = w[:2] + w[3] + w[2] + w[4:]                      # one adjacent transposition
        out.append(" ".join(words[:long_i] + [typo] + words[long_i + 1:]))
    return out


@pytest.mark.parametrize("name", ["Momentum Leaders", "Swing Board", "Big Caps", "Momentum"])
def test_scan_find_resolves_every_variant_of_a_name_and_spends_no_scan(name):
    for i, words in enumerate(_variants(name)):
        res = _run(_plan([FIND(words)]), turn=f"f-{i}")
        n1 = _by(res, "n1")
        assert n1["status"] == "ok", (words, n1)
        assert res["tables"]["n1"].rows[0]["name"] == name
        assert _scans(turn=f"f-{i}") == 0                          # a lookup, never charged


@pytest.mark.parametrize("words,expect_kind,cands", [
    ("leaders", "pick", ["Momentum Leaders"]),
    ("swing", "pick", ["Swing Board"]),
    ("board", "pick", ["Swing Board"]),
    ("caps", "pick", ["Big Caps"]),
])
def test_scan_find_asks_with_candidates_and_never_runs_a_guess(words, expect_kind, cands):
    res = _run(_plan([FIND(words), {"id": "n2", "op": "scan.run", "in": {"screen": "$n1"}, "args": {}}]))
    n1 = _by(res, "n1")
    assert n1["status"] == "asked" and n1["outcome"] == "asked" and n1["cause"] == expect_kind
    assert n1["ask"]["candidates"] == cands
    assert _by(res, "n2")["status"] == "refused" and _by(res, "n2")["cause"] == "dependency"
    assert _scans() == 0


def test_two_equally_close_names_are_a_pick_between_both(world):
    from api.services.screener import saved_screens
    saved_screens.create(ME, "Swing Long", {"filters": []})
    saved_screens.create(ME, "Swing Lone", {"filters": []})
    res = _run(_plan([FIND("swing lonx")]))
    assert _by(res, "n1")["cause"] == "pick" and sorted(_by(res, "n1")["ask"]["candidates"]) == ["Swing Lone", "Swing Long"]


def test_a_miss_is_a_question_listing_only_the_members_and_offered_names():
    res = _run(_plan([FIND("totally different")]))
    n1 = _by(res, "n1")
    assert n1["status"] == "asked" and n1["cause"] == "question" and n1["code"] == "not_found"
    names = n1["ask"]["candidates"]
    assert set(SCREENS) <= set(names) and "Momentum" in names
    assert "Theirs Only" not in names and "Retired List" not in names   # never another member's, never a hidden starter
    assert "Theirs Only" not in n1["detail"]


def test_scope_mine_never_finds_a_starter():
    res = _run(_plan([FIND("momentum", "mine")]))
    assert _by(res, "n1")["status"] == "asked"                       # "Momentum" is a starter: not in scope
    assert _by(res, "n1")["ask"]["candidates"] == ["Momentum Leaders"]
    assert _by(_run(_plan([FIND("momentum", "starters")]), turn="t2"), "n1")["status"] == "ok"


def test_another_members_screen_is_never_found():
    res = _run(_plan([FIND("theirs only")]), user=ME)
    assert _by(res, "n1")["status"] == "asked"


@pytest.mark.parametrize("args", [{}, {"name": ""}, {"name": "x" * 81}, {"name": "a", "scope": "everyone"}])
def test_scan_find_args_are_checked_before_admission(args):
    _norm, why = P.validate(_plan([{"id": "n1", "op": "scan.find", "args": args}]))
    assert why and why["code"] == "bad_args"


# ── the shared name vectors (parity with the browser) ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("row", CONTRACT["match"], ids=lambda r: repr(r["query"]))
def test_server_match_name_agrees_with_the_browser_vectors(row):
    assert N.match_name(row["query"], CONTRACT["names"]) == row["expect"]


@pytest.mark.parametrize("row", CONTRACT["resolve"], ids=lambda r: repr(r["query"]))
def test_server_resolve_agrees_with_the_contract(row):
    r = N.resolve(row["query"], CONTRACT["library"])
    got = {"kind": r["kind"], "tier": r.get("tier")}
    if r["kind"] == "one":
        got["name"] = r["screen"]["name"]
    if r["kind"] == "ask":
        got["candidates"] = r["candidates"]
    if r["kind"] == "miss":
        got["names"] = r["names"]
    assert got == row["expect"]


def test_the_server_only_tier_never_picks_on_its_own():
    for row in CONTRACT["resolve"]:
        if row["expect"]["tier"] == "contains":
            assert row["expect"]["kind"] == "ask"


# ── scan.explain ───────────────────────────────────────────────────────────────────────────────────────────────

def _no_sql(monkeypatch):
    from api.services.screener import query
    for fn in ("run_scan", "preview_count", "coverage_for", "build_scan_sql"):
        monkeypatch.setattr(query, fn, lambda *a, _fn=fn, **k: (_ for _ in ()).throw(AssertionError(f"{_fn} ran")))


def test_scan_explain_says_the_criteria_and_order_without_running(monkeypatch):
    _no_sql(monkeypatch)
    res = _run(_plan([FIND("big caps"), {"id": "n2", "op": "scan.explain", "in": {"screen": "$n1"}}],
                     summary="scan_explain.v1"))
    n2 = _by(res, "n2")
    assert n2["status"] == "ok"
    lines = [r["line"] for r in res["tables"]["n2"].rows]
    assert lines == ["Market Cap is at least $1.5B", "Sector is one of Technology", "Ordered by Market Cap, highest first"]
    assert _scans() == 0
    text = present.for_member(res, P.validate(_plan(
        [FIND("big caps"), {"id": "n2", "op": "scan.explain", "in": {"screen": "$n1"}}], summary="scan_explain.v1"))[0],
        res["tables"])["answer"]["text"]
    assert text == ["The criteria of “Big Caps” (3 lines), in the table. Nothing was run."]


def test_scan_explain_refuses_a_screen_with_a_hidden_field_and_says_none_of_its_criteria(monkeypatch):
    _no_sql(monkeypatch)
    res = _run(_plan([FIND("sneaky order"), {"id": "n2", "op": "scan.explain", "in": {"screen": "$n1"}}]))
    n2 = _by(res, "n2")
    assert n2["status"] == "refused" and n2["detail"] == hidden.RATINGS_REFUSAL
    assert "n2" not in res["tables"] and "price" not in json.dumps(n2).lower()


_NUM = re.compile(r"\d+(?:\.\d+)?")


def _numbers_of(spec) -> set:
    """Every number the member typed, in the forms the screener's words print it."""
    from api.services.screener import grammar
    out = set()

    def walk(v):
        if isinstance(v, dict):
            for k, x in v.items():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
        elif isinstance(v, (int, float)) and not isinstance(v, bool):
            for unit in (None, "%", "$"):
                out.update(_NUM.findall(grammar._fmt(v, unit)))
    walk(spec)
    return out


@pytest.mark.parametrize("name", ["Momentum Leaders", "Swing Board", "Big Caps", "RS Picks"])
def test_q_a3_explain_carries_no_number_but_the_members_own_thresholds(name):
    """AUDIT Q-A3: the only numbers in scan.explain output are the member's own thresholds (and years: none here)."""
    from api.services.uct_agent.scan import spec as scan_spec
    from api.services.screener import filters
    spec = scan_spec.validate(SCREENS[name])
    text = " ".join(x["text"] for x in SC.explain_lines(spec, True))
    for k in scan_spec.named_fields(SCREENS[name]):                  # a field's own catalog label ("RSI (14)") is
        text = text.replace(filters.FILTERS[k]["label"], "")          # registry text, not a value
    assert set(_NUM.findall(text)) <= _numbers_of(SCREENS[name]), text


# ── scan.run + rank + exclude + top (the family) ────────────────────────────────────────────────────────────────

def _family(screen_words, *, rank_by="chg_pct_3m", n=4, window="this_week", internal=None, compose=None):
    run_args = {"columns": [rank_by, "next_earnings_date"]}
    if internal:
        run_args["internal_rows"] = internal
    if compose:
        run_args["compose"] = compose
    return _plan([
        FIND(screen_words),
        {"id": "n2", "op": "scan.run", "in": {"screen": "$n1"}, "args": run_args},
        {"id": "n3", "op": "exclude", "in": {"t": "$n2"},
         "args": {"where": {"s": "next_earnings_date", "op": "within", "v": window}, "unknown": "keep"}},
        {"id": "n4", "op": "rank", "in": {"t": "$n3"}, "args": {"by": rank_by, "dir": "desc", "nulls": "last"}},
        {"id": "n5", "op": "top", "in": {"t": "$n4"}, "args": {"n": n}}],
        ["$n4"], "scan_rank_exclude.v1")


def _expected(pred, n, lo=THIS_WEEK[0], hi=THIS_WEEK[1]):
    """Independent of the operators: the fixture rows the screen matches, earnings window excluded (unknown kept),
    ranked by the 3-month change (nulls last, ties by the scan's own order)."""
    rows = [r for r in ROWS() if pred(r)]
    kept = [r for r in rows if not (r["next_earnings_date"] and lo <= r["next_earnings_date"] <= hi)]
    known = sorted([r for r in kept if r["chg_pct_3m"] is not None], key=lambda r: -r["chg_pct_3m"])
    return [r["ticker"] for r in known[:n]], len(rows) - len(kept), sum(1 for r in kept if r["next_earnings_date"] is None)


@pytest.mark.parametrize("words", ["momentum leaders", "my momentum leaders scan", "Momentum Leaders screen"])
@pytest.mark.parametrize("n", [1, 4, 10])
def test_run_rank_exclude_top_over_the_full_match_set(words, n):
    res = _run(_family(words, n=n))
    assert all(x["status"] == "ok" for x in res["nodes"]), [x for x in res["nodes"] if x["status"] != "ok"]
    want, excluded, unknown = _expected(lambda r: r["chg_pct_3m"] is not None and r["chg_pct_3m"] >= 5, n)
    assert [r["symbol"] for r in res["tables"]["n5"].rows] == want
    n2, n3 = _by(res, "n2"), _by(res, "n3")
    assert n2["counts"]["total"] == n2["counts"]["fetched"] > 50          # more than one 50-row page: the full set
    assert n3["counts"]["excluded"] == excluded and n3["counts"]["unknown_kept"] == unknown > 0
    assert (n3["counts"]["window_from"], n3["counts"]["window_to"]) == THIS_WEEK
    assert _scans() == 1 and res["provider_calls"] == 0


def test_the_member_answer_states_the_window_the_unknowns_and_the_top():
    plan = _family("momentum leaders")
    res = _run(plan)
    ans = present.for_member(res, P.validate(plan)[0], res["tables"])
    want, excluded, unknown = _expected(lambda r: r["chg_pct_3m"] is not None and r["chg_pct_3m"] >= 5, 4)
    total = _by(res, "n2")["counts"]["total"]
    assert ans["answer"]["text"] == [
        f"Ran your screen “Momentum Leaders”: {total} matches.",
        f"Excluded {excluded} with Next Earnings Date this week (2026-11-30 to 2026-12-04).",
        f"Kept {unknown} with no known Next Earnings Date.",
        "Ranked by Change 3M; 0 without a value are listed last.",
        f"Top 4: {', '.join(want)}."]
    assert ans["outputs"]["n5"]["symbols"] == want                       # the browser's `from` chain (charts, watchlists)
    assert ans["outputs"]["n5"]["ref"] == "rs:t1:n5"
    assert "UCT Screener" in ans["answer"]["header"]


def test_unknown_values_of_the_rank_key_are_listed_last_and_never_top():
    res = _run(_family("momentum", n=60))                               # the starter: every row (rsi14 >= 0)
    n4 = _by(res, "n4")
    assert n4["counts"]["null"] == 2 and n4["counts"]["null_placement"] == "listed last"
    tops = [r["symbol"] for r in res["tables"]["n5"].rows]
    assert "T13" not in tops and "T41" not in tops


def test_internal_paging_reads_every_page(monkeypatch):
    monkeypatch.setattr(SC, "PAGE", 20)                               # 80 rows: four pages
    res = _run(_family("momentum"))
    n2 = _by(res, "n2")
    assert n2["counts"]["total"] == n2["counts"]["fetched"] == N_ROWS
    syms = [r["symbol"] for r in res["tables"]["n2"].rows]
    assert len(set(syms)) == N_ROWS                                   # no page repeats a name


def test_a_screen_larger_than_the_cap_says_so_and_refuses_a_rerank_by_another_field():
    res = _run(_family("momentum", internal=30))
    n2 = _by(res, "n2")
    assert n2["counts"]["truncated_total"] == N_ROWS and n2["counts"]["fetched"] == 30
    assert any("Only the first 30 of 80" in x for x in res["tables"]["n2"].meta["notes"])
    n4 = _by(res, "n4")
    assert n4["status"] == "refused" and n4["code"] == "partial_set"
    assert _by(res, "n5")["cause"] == "dependency"


def test_ordering_the_scan_itself_ranks_every_match_in_sql_then_top_is_its_prefix():
    """H-b: the order goes into the scan (compose sort), so the SQL orders EVERY match; with a cap the top is still right."""
    res = _run(_family("momentum", internal=30, compose={"sort": {"key": "chg_pct_3m", "dir": "desc"}}))
    assert all(x["status"] == "ok" for x in res["nodes"]), [x for x in res["nodes"] if x["status"] != "ok"]
    want, _e, _u = _expected(lambda r: True, 4)
    assert [r["symbol"] for r in res["tables"]["n5"].rows] == want


def test_run_from_criteria_text_and_from_a_spec():
    spec = {"filters": [{"key": "chg_pct_3m", "op": "gte", "min": 5}]}
    a = _run(_plan([{"id": "n1", "op": "scan.run", "args": {"spec": spec, "columns": ["chg_pct_3m"]}}]), turn="ta")
    assert _by(a, "n1")["status"] == "ok" and _by(a, "n1")["counts"]["label"] == "the screen"
    bad = P.validate(_plan([{"id": "n1", "op": "scan.run", "args": {"spec": spec, "text": "price > 1"}}]))[1]
    assert bad["code"] == "bad_args"
    none = P.validate(_plan([{"id": "n1", "op": "scan.run", "args": {}}]))[1]
    assert none["code"] == "bad_args"


def test_run_then_join_with_other_screener_fields_on_symbol():
    """Combine results with fundamentals: a second column set from the same snapshot, joined on symbol."""
    plan = _plan([FIND("momentum leaders"),
                  {"id": "n2", "op": "scan.run", "in": {"screen": "$n1"}, "args": {"columns": ["chg_pct_3m"]}},
                  {"id": "n3", "op": "scan.run", "args": {"spec": {"filters": [{"key": "price", "op": "gte", "min": 0}]},
                                                          "columns": ["eps_growth", "rev_growth"]}},
                  {"id": "n4", "op": "join", "in": {"a": "$n2", "b": "$n3"}, "args": {"on": "symbol"}}])
    res = _run(plan)
    assert _by(res, "n4")["status"] == "ok" and _scans() == 2
    assert {"chg_pct_3m", "eps_growth", "rev_growth"} <= set(res["tables"]["n4"].keys())


# ── the window ─────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("now,token,frm,to,shifted", [
    (datetime(2026, 12, 2, 10, tzinfo=T.ET), "this_week", "2026-11-30", "2026-12-04", False),   # Wednesday
    (datetime(2026, 11, 30, 8, tzinfo=T.ET), "this_week", "2026-11-30", "2026-12-04", False),   # Monday, pre-open
    (datetime(2026, 12, 4, 20, tzinfo=T.ET), "this_week", "2026-11-30", "2026-12-04", False),   # Friday evening
    (datetime(2026, 12, 5, 12, tzinfo=T.ET), "this_week", "2026-12-07", "2026-12-11", True),    # Saturday
    (datetime(2026, 12, 6, 12, tzinfo=T.ET), "this_week", "2026-12-07", "2026-12-11", True),    # Sunday
    (datetime(2026, 12, 25, 12, tzinfo=T.ET), "this_week", "2026-12-28", "2027-01-01", True),   # holiday Friday
    (datetime(2026, 12, 2, 10, tzinfo=T.ET), "next_week", "2026-12-07", "2026-12-11", False),
    (datetime(2026, 12, 5, 12, tzinfo=T.ET), "next_week", "2026-12-14", "2026-12-18", True),
])
def test_week_windows_are_resolved_by_code_on_the_nyse_calendar(now, token, frm, to, shifted):
    w = weeks.resolve(token, now)
    assert (w["from"], w["to"], w["shifted"]) == (frm, to, shifted)


def test_a_weekend_window_is_stated_as_shifted_in_the_answer(monkeypatch):
    monkeypatch.setattr(T, "now_et", lambda: datetime(2026, 12, 5, 12, tzinfo=T.ET))
    plan = _family("momentum leaders")
    res = _run(plan)
    text = present.for_member(res, P.validate(plan)[0], res["tables"])["answer"]["text"]
    assert any("(2026-12-07 to 2026-12-11)" in x for x in text)
    assert any(x.startswith("Today (2026-12-05) is past the last session") for x in text)


def test_window_tokens_are_closed_and_never_evaluated_unresolved():
    from api.services.uct_agent.study import where as W
    assert W.check({"s": "d", "op": "within", "v": "this_week"}) is None
    assert W.check({"s": "d", "op": "within", "v": "last_quarter"})
    with pytest.raises(ValueError):
        W.evaluate({"s": "d", "op": "within", "v": "this_week"}, {"d": "2026-12-01"})


def test_an_unparseable_date_is_unknown_and_kept_and_counted(world):
    from api.services.screener import snapshot_db
    snapshot_db.upsert_rows([dict(_ROW, ticker="ODD", chg_pct_3m=99.0, next_earnings_date="soon", rs_rating_6m=1,
                                  market_cap=1e9)])
    res = _run(_family("momentum leaders"))
    assert res["tables"]["n2"].rows and any(r["symbol"] == "ODD" and r["next_earnings_date"] is None
                                            for r in res["tables"]["n2"].rows)
    assert res["tables"]["n5"].rows[0]["symbol"] == "ODD"


# ── budgets ────────────────────────────────────────────────────────────────────────────────────────────────────

def test_two_scans_per_plan_are_charged_and_a_third_in_the_turn_is_refused():
    spec = {"filters": [{"key": "price", "op": "gte", "min": 0}]}
    two = _plan([{"id": "n1", "op": "scan.run", "args": {"spec": spec}}, {"id": "n2", "op": "scan.run", "args": {"spec": spec}}])
    res = _run(two)
    assert [x["status"] for x in res["nodes"]] == ["ok", "ok"] and _scans() == 2
    again = _run(_plan([{"id": "n1", "op": "scan.run", "args": {"spec": spec}}]))
    assert _by(again, "n1")["code"] == "scan_budget" and _scans() == 2
    three = _plan([{"id": f"n{i}", "op": "scan.run", "args": {"spec": spec}} for i in (1, 2, 3)])
    assert P.validate(three)[1]["code"] == "too_many_scans"


def test_a_study_scan_counts_against_a_later_screen_read_in_the_same_turn():
    _run(_plan([{"id": "n1", "op": "scan.run", "args": {"spec": {"filters": []}}}]), turn="tx")
    assert _scans(turn="tx") == 1


@pytest.mark.parametrize("words,code,sentence", [
    ("sneaky order", "hidden_field", hidden.RATINGS_REFUSAL),
    ("rs picks", "rs_pending", policy.RS_SCREEN_REFUSAL),
])
def test_a_saved_screens_own_hidden_or_rs_criteria_are_refused_before_the_charge(words, code, sentence, monkeypatch):
    from api.services.screener import query
    ran = []
    monkeypatch.setattr(query, "run_scan", lambda *a, **k: ran.append(1))
    res = _run(_plan([FIND(words), {"id": "n2", "op": "scan.run", "in": {"screen": "$n1"}, "args": {}}]))
    n2 = _by(res, "n2")
    assert n2["status"] == "refused" and n2["code"] == code and n2["detail"] == sentence
    assert _scans() == 0 and ran == []


def test_the_screener_switch_off_refuses_before_the_charge(monkeypatch):
    monkeypatch.setenv(gw.SCAN_ENV, "")
    res = _run(_plan([{"id": "n1", "op": "scan.run", "args": {"spec": {"filters": []}}}]))
    assert _by(res, "n1")["code"] == "scan_off" and _scans() == 0


# ── F-16 and RS (before admission) ─────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("args", [
    {"spec": {"filters": []}, "columns": ["rs_rank"]},
    {"spec": {"filters": [], "sort": {"key": "price", "then": {"key": "rs_rank"}}}},
    {"spec": {"filters": []}, "compose": {"sort": {"key": "price", "then": {"key": "rs_rank"}}}},
    {"spec": {"filters": []}, "compose": {"add": [{"key": "uct_composite", "op": "gte", "min": 1}]}},
    {"spec": {"filters": []}, "compose": {"rank": {"criteria": [{"key": "price", "weight": 1, "column": "rs_rank"}]}}},
    {"spec": {"filters": [], "logic": {"all": [{"key": "rs_rank", "op": "gte", "min": 90}]}}},
    {"text": "price > 5 and rs rank over 90"},
    {"spec": {"filters": []}, "columns": ["opt_net_premium_1d"]},
    {"spec": {"filters": []}, "columns": ["rs_rating_ibd"]},           # hidden on master by #3142 (EXTRA_RATINGS)
])
def test_f16_a_hidden_field_anywhere_in_the_step_is_refused_with_the_owners_sentence(args):
    _norm, why = P.validate(_plan([{"id": "n1", "op": "scan.run", "args": args}]))
    assert why and why["code"] == "hidden_field"
    assert why["detail"] in (hidden.RATINGS_REFUSAL, hidden.FLOW_REFUSAL)


@pytest.mark.parametrize("node", [
    {"id": "n2", "op": "rank", "in": {"t": "$n1"}, "args": {"by": "rs_rating_6m"}},
    {"id": "n2", "op": "filter", "in": {"t": "$n1"}, "args": {"where": {"s": "rs_rating_3m", "op": "gt", "v": 80}}},
])
def test_rs_ranking_is_refused_plainly_while_the_policy_field_is_unset(node):
    run = {"id": "n1", "op": "scan.run", "args": {"spec": {"filters": []}}}
    _norm, why = P.validate(_plan([run, node]))
    assert why == {"code": "rs_pending", "detail": policy.RS_REFUSAL}
    assert "3-month price change" in why["detail"]                     # the public alternative, never a silent swap


@pytest.mark.parametrize("args", [
    {"spec": {"filters": []}, "columns": ["rs_rating_6m"]},
    {"spec": {"filters": []}, "compose": {"sort": {"key": "rs_rating_6m", "dir": "desc"}}},
    {"spec": {"filters": [{"key": "mansfield", "op": "gte", "min": 0}]}},
])
def test_rs_fields_in_a_scan_step_are_refused_while_the_policy_field_is_unset(args):
    assert P.validate(_plan([{"id": "n1", "op": "scan.run", "args": args}]))[1]["code"] == "rs_pending"


def test_rs_refusal_is_the_constant_and_fails_closed(monkeypatch):
    assert policy.RS_SORT_FIELD is None
    monkeypatch.setattr(policy, "RS_SORT_FIELD", "rs_rating_6m")        # the owner's act (O-2), simulated
    assert P.validate(_plan([{"id": "n1", "op": "scan.run", "args": {"spec": {"filters": []}, "columns": ["rs_rating_6m"]}}]))[1] is None
    # a hidden field stays hidden even if it were named the RS field (master #3142: rs_rating_ibd)
    monkeypatch.setattr(policy, "RS_SORT_FIELD", "rs_rating_ibd")
    assert P.validate(_plan([{"id": "n1", "op": "scan.run", "args": {"spec": {"filters": []}, "columns": ["rs_rating_ibd"]}}]))[1]["code"] == "hidden_field"
    monkeypatch.setattr(policy, "RS_SORT_FIELD", "rs_rating_6m")
    assert P.validate(_plan([{"id": "n1", "op": "scan.run", "args": {"spec": {"filters": []}, "columns": ["rs_rating_3m"]}}]))[1]["code"] == "rs_pending"


# ── the kinds ──────────────────────────────────────────────────────────────────────────────────────────────────

def _arm(monkeypatch, kinds=(skinds.RUN_KIND, skinds.EXPLAIN_KIND)):
    monkeypatch.setenv(gw.KINDS_ENV, ",".join(kinds))
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, str(ME))
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, skinds.RUN_KIND)


def _read(kind, params, turn="t-k", purpose="answer"):
    return gw.read(kind, params, user_id=ME, turn_id=turn, purpose=purpose, **ROLE)


def test_study_run_carries_an_ask_to_the_member(monkeypatch):
    _arm(monkeypatch)
    out = _read(skinds.RUN_KIND, _family("leaders"))
    assert out["status"] == "partial" and out["isolated"] is True and env.validate_envelope(out) == []
    ask = out["data"]["answer"]["ask"]
    assert ask["kind"] == "pick" and ask["candidates"] == ["Momentum Leaders"]
    assert ask["text"] == "Did you mean your screen “Momentum Leaders”?"


def test_study_run_family_end_to_end_through_the_gateway(monkeypatch):
    _arm(monkeypatch)
    out = _read(skinds.RUN_KIND, _family("momentum leaders"), turn="t-e2e")
    assert out["status"] == "ok" and out["provider_calls"] == 0 and out["isolated"] is True
    want, _e, _u = _expected(lambda r: r["chg_pct_3m"] is not None and r["chg_pct_3m"] >= 5, 4)
    assert out["data"]["outputs"]["n5"]["symbols"] == want
    assert gw._turns[(ME, "t-e2e")].scans == 1


def test_study_explain_is_model_visible_through_the_one_door_and_runs_nothing(monkeypatch):
    _arm(monkeypatch)
    _no_sql(monkeypatch)
    out = _read(skinds.EXPLAIN_KIND, {"name": "my big caps scan"})
    assert out["status"] == "ok" and env.validate_envelope(out) == [] and not out.get("isolated")
    assert out["data"] == {"screen": {"name": "Big Caps", "kind": "yours"}, "lines": [
        {"text": "Market Cap is at least $1.5B", "depth": 0}, {"text": "Sector is one of Technology", "depth": 0},
        {"text": "Ordered by Market Cap, highest first", "depth": 0}]}
    assert out["provider_calls"] == 0
    asked = _read(skinds.EXPLAIN_KIND, {"name": "leaders"}, turn="t-k2")
    assert asked["data"] == {"ask": {"text": "Did you mean your screen “Momentum Leaders”?",
                                     "candidates": ["Momentum Leaders"]}}
    refused = _read(skinds.EXPLAIN_KIND, {"name": "sneaky order"}, turn="t-k3")
    assert refused["status"] == "refused" and hidden.RATINGS_REFUSAL in refused["notes"][0]


def test_study_explain_is_dormant_and_admin_only(monkeypatch):
    assert skinds.EXPLAIN_KIND not in gw.enabled_kinds()
    assert _read(skinds.EXPLAIN_KIND, {"name": "big caps"})["status"] == "refused"
    _arm(monkeypatch)
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, "999")
    assert _read(skinds.EXPLAIN_KIND, {"name": "big caps"}, turn="t-o")["status"] == "refused"


def test_the_explain_projection_is_a_closed_shape():
    leaky = {"screen": {"name": "A", "kind": "yours", "rows": 5}, "lines": [{"line": "x", "depth": 0, "value": 1.5}],
             "total": 42}
    assert policy.project_for_model("scan.explain", leaky) == {"screen": {"name": "A", "kind": "yours"},
                                                               "lines": [{"text": "x", "depth": 0}]}


# ── 0 provider calls, value-free logs ──────────────────────────────────────────────────────────────────────────

def test_zero_network_attempts_over_the_whole_family(monkeypatch):
    def boom(*a, **k):
        raise AssertionError("network")
    monkeypatch.setattr(socket.socket, "connect", boom)
    monkeypatch.setattr(socket, "create_connection", boom)
    res = _run(_family("momentum leaders"))
    assert all(x["status"] == "ok" for x in res["nodes"]) and res["provider_calls"] == 0


def test_logs_are_value_free(caplog):
    caplog.set_level("INFO", logger="uct_agent.study")
    _run(_family("momentum leaders"))
    text = caplog.text
    assert "Momentum" not in text and "T0" not in text and "2026-" not in text


# ── mutants: each rule above, broken, is caught ────────────────────────────────────────────────────────────────

def _family_ok() -> bool:
    try:
        test_run_rank_exclude_top_over_the_full_match_set("momentum leaders", 4)
        return True
    except AssertionError:
        return False


def test_mutant_exclude_drops_unknowns_is_caught(monkeypatch):
    real = TB._exclude
    spec = O.OPS["exclude"]
    O.OPS["exclude"] = O.OpSpec(spec.name, spec.inputs, spec.out_type, lambda i, a, c: real(i, dict(a, unknown="drop"), c),
                                spec.check_args, columns_used=spec.columns_used)
    try:
        assert not _family_ok()
    finally:
        O.OPS["exclude"] = spec


def test_mutant_find_charging_a_scan_is_caught(monkeypatch):
    spec = O.OPS["scan.find"]
    O.OPS["scan.find"] = O.OpSpec(spec.name, spec.inputs, spec.out_type, spec.run, spec.check_args, scan=True)
    try:
        with pytest.raises(AssertionError):
            test_scan_find_resolves_every_variant_of_a_name_and_spends_no_scan("Big Caps")
    finally:
        O.OPS["scan.find"] = spec


def test_mutant_one_page_only_is_caught(monkeypatch):
    monkeypatch.setattr(SC, "MAX_PAGES", 1)
    monkeypatch.setattr(SC, "PAGE", 40)
    assert not _family_ok()


def test_mutant_no_order_chain_walk_is_caught(monkeypatch):
    from api.services.uct_agent.scan import spec as scan_spec
    real = scan_spec.named_fields
    monkeypatch.setattr(scan_spec, "named_fields",
                        lambda s, depth=0: real({k: v for k, v in s.items() if k != "sort"} if isinstance(s, dict) else s, depth))
    with pytest.raises(AssertionError):
        test_f16_a_hidden_field_anywhere_in_the_step_is_refused_with_the_owners_sentence(
            {"spec": {"filters": [], "sort": {"key": "price", "then": {"key": "rs_rank"}}}})


def test_mutant_contains_tier_picking_on_its_own_is_caught(monkeypatch):
    real = N.resolve

    def picks(words, screens):
        r = real(words, screens)
        if r["kind"] == "ask" and r.get("tier") == "contains":
            return {"kind": "one", "screen": next(s for s in screens if s["name"] == r["candidates"][0]), "tier": "contains"}
        return r
    monkeypatch.setattr(N, "resolve", picks)
    with pytest.raises(AssertionError):
        test_scan_find_asks_with_candidates_and_never_runs_a_guess("leaders", "pick", ["Momentum Leaders"])


#: AUDIT S5 (before arming): the shift vectors with their EXACT dates, in the result AND in the member's answer
SHIFT_VECTORS = [
    # (now ET, the window's stated first and last day, the reason)
    (datetime(2026, 12, 25, 12, tzinfo=T.ET), "2026-12-28", "2027-01-01", "holiday Friday"),
    (datetime(2026, 12, 5, 12, tzinfo=T.ET), "2026-12-07", "2026-12-11", "Saturday"),
    (datetime(2026, 12, 6, 12, tzinfo=T.ET), "2026-12-07", "2026-12-11", "Sunday"),
]


def _assert_shift_dates(monkeypatch, now, frm, to):
    """The window's dates, exactly, on the resolver, on the exclude step's counts and in the answer's lines."""
    w = weeks.resolve("this_week", now)
    assert (w["from"], w["to"]) == (frm, to), f"WINDOW DATES {w['from']}..{w['to']} != {frm}..{to}"
    assert w["shifted"] is True, "WINDOW NOT MARKED SHIFTED"
    monkeypatch.setattr(T, "now_et", lambda: now)
    plan = _family("momentum leaders")
    res = _run(plan, turn=f"shift-{frm}")
    c = _by(res, "n3")["counts"]
    assert (c["window_from"], c["window_to"]) == (frm, to), f"COUNTS DATES {c['window_from']}..{c['window_to']} != {frm}..{to}"
    _want, excluded, unknown = _expected(lambda r: r["chg_pct_3m"] is not None and r["chg_pct_3m"] >= 5, 4, frm, to)
    assert c["excluded"] == excluded and c["unknown_kept"] == unknown
    text = present.for_member(res, P.validate(plan)[0], res["tables"])["answer"]["text"]
    want_line = f"Excluded {excluded} with Next Earnings Date this week ({frm} to {to})."
    assert want_line in text, f"ANSWER DATES: {want_line!r} not in {text!r}"
    shift_line = (f"Today ({now.date().isoformat()}) is past the last session of its week, so "
                  "“this week” is counted from the next trading week.")
    assert shift_line in text, f"ANSWER SHIFT LINE missing from {text!r}"


@pytest.mark.parametrize("now,frm,to,why", SHIFT_VECTORS, ids=[v[3] for v in SHIFT_VECTORS])
def test_a_shifted_window_states_its_exact_dates_in_the_result_and_the_answer(monkeypatch, now, frm, to, why):
    _assert_shift_dates(monkeypatch, now, frm, to)


def _mutate_weeks(monkeypatch, fn: str, old: str, new: str) -> None:
    """A TEXTUAL mutant of one weeks.py function: its own source with one line changed, compiled into the module."""
    import textwrap
    src = textwrap.dedent(inspect.getsource(getattr(weeks, fn)))
    assert src.count(old) == 1, old
    ns = vars(weeks)
    saved = ns[fn]
    exec(compile(src.replace(old, new), weeks.__file__, "exec"), ns)  # noqa: S102 - test-only mutant of our own code
    mutated = ns[fn]
    ns[fn] = saved
    monkeypatch.setattr(weeks, fn, mutated)


@pytest.mark.parametrize("mutant,fn,old,new,vector", [
    # holidays ignored: every weekday is a session, so Christmas Friday is "still this week"
    ("holidays ignored", "_is_session", "return bool(sc.is_trading_day(d))", "return True", 0),
    # never shifts: a weekend or a holiday Friday keeps the week that just ended
    ("never shifts", "resolve", "shifted = not any(d >= today for d in sessions)", "shifted = False", 0),
    ("never shifts", "resolve", "shifted = not any(d >= today for d in sessions)", "shifted = False", 1),
    ("never shifts", "resolve", "shifted = not any(d >= today for d in sessions)", "shifted = False", 2),
    # shifts one week too far
    ("shifts two weeks", "resolve", "    if shifted:\n        monday += timedelta(days=7)",
     "    if shifted:\n        monday += timedelta(days=14)", 1),
    # off by one: the window starts on the Sunday before
    ("starts a day early", "resolve", '"from": days[0].isoformat()', '"from": (days[0] - timedelta(days=1)).isoformat()', 2),
])
def test_mutant_window_shift_fails_on_a_date_assertion(monkeypatch, mutant, fn, old, new, vector):
    now, frm, to, _why = SHIFT_VECTORS[vector]
    _mutate_weeks(monkeypatch, fn, old, new)
    with pytest.raises(AssertionError) as e:
        _assert_shift_dates(monkeypatch, now, frm, to)
    assert str(e.value).startswith(("WINDOW DATES", "COUNTS DATES", "ANSWER DATES")), (mutant, str(e.value))


def test_mutant_rs_precharge_removed_is_caught(monkeypatch):
    monkeypatch.setattr(SC, "_rs_check", lambda spec: None)
    with pytest.raises(AssertionError):
        test_a_saved_screens_own_hidden_or_rs_criteria_are_refused_before_the_charge(
            "rs picks", "rs_pending", policy.RS_SCREEN_REFUSAL, monkeypatch)


@pytest.mark.parametrize("old,new,first", [
    # the step states the wrong dates though the resolver is right: caught on the counts and the answer
    ('"window_from": w["from"]', '"window_from": w["today"]', "COUNTS DATES"),
    # the step evaluates a window one day short: the stated dates are caught
    ('"window_to": w["to"]', '"window_to": w["from"]', "COUNTS DATES"),
])
def test_mutant_stated_window_fails_on_a_date_assertion_past_the_resolver(monkeypatch, old, new, first):
    import textwrap
    src = textwrap.dedent(inspect.getsource(TB._window_counts))
    assert src.count(old) == 1
    ns = dict(vars(TB))
    exec(compile(src.replace(old, new), TB.__file__, "exec"), ns)  # noqa: S102 - test-only mutant of our own code
    monkeypatch.setattr(TB, "_window_counts", ns["_window_counts"])
    now, frm, to, _why = SHIFT_VECTORS[0]
    with pytest.raises(AssertionError) as e:
        _assert_shift_dates(monkeypatch, now, frm, to)
    assert str(e.value).startswith(first), str(e.value)
