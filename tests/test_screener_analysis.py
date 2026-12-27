"""POST /api/screener/analyze -- what a Screener board's analysis widgets draw.

⭐ The rule every test here comes back to: a widget may never disagree with the list beside it. So the
expected numbers are not typed in, they are what `/scan` answers for the same screen narrowed the same way.
"""
import math

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
from api.routers import screener as screener_mod
from api.services.screener import analysis
from api.services.screener import query as scr_query
from api.services.screener import snapshot_db as db

PAID = {"id": "u1", "role": "member", "plan": "pro"}
FREE = {"id": "f1", "role": "member", "plan": "free"}
URL = "/api/screener/analyze"
SECTORS = ["Technology", "Energy", "Healthcare", None]
CANDLES = [",hammer,doji,", ",doji,", "", None, ",engulfing,"]  # wrapped in commas, as the build stores them


def _client(user=PAID):
    app = FastAPI()
    app.include_router(screener_mod.router)
    app.dependency_overrides[get_current_user] = lambda: dict(user)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    return TestClient(app)


@pytest.fixture(autouse=True)
def snap(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    db.init_db()
    db.upsert_rows([{
        "ticker": f"T{i:03d}", "price": round(5.0 + i * 1.37, 2), "snapshot_date": "2026-12-22",
        "sector": SECTORS[i % 4], "candle_matches": CANDLES[i % 5], "security_type": "ETF" if i % 11 == 0 else "Stock",
        "rsi14": None if i % 9 == 0 else 20.0 + (i * 7) % 60, "days_to_earnings": i % 30,
        "optionable": None if i % 13 == 0 else i % 3 != 0, "market_cap": 1e9 * (i + 1),
    } for i in range(80)])


def ask(*asks, user=PAID):
    r = _client(user).post(URL, json={"asks": list(asks)})
    assert r.status_code == 200, r.text
    return r.json()["answers"]


def scan(filters=(), **spec):
    """Every row of a screen, off the door the list itself uses."""
    r = _client().post("/api/screener/scan", json={"filters": list(filters), "page_size": 200, **spec})
    assert r.status_code == 200, r.text
    return r.json()


CHEAP = [{"key": "price", "op": "lte", "min": None, "max": 70}]


# ── one number ────────────────────────────────────────────────────────────

def test_the_count_is_the_lists_own_total():
    for f in ([], CHEAP):
        got = ask({"kind": "number", "spec": {"filters": f}})[0]
        assert got["value"] == got["n"] == scan(f)["total"]
    assert scan(CHEAP)["total"] < scan()["total"]  # the filter does something


@pytest.mark.parametrize("stat", ["avg", "median", "sum", "min", "max"])
def test_a_statistic_is_over_the_stocks_that_have_the_value(stat):
    rows = [r["rsi14"] for r in scan(CHEAP, columns=["rsi14"])["rows"]]
    have = sorted(v for v in rows if v is not None)
    assert 0 < len(have) < len(rows)
    mid = len(have) // 2
    want = {"avg": sum(have) / len(have), "sum": sum(have), "min": have[0], "max": have[-1],
            "median": have[mid] if len(have) % 2 else (have[mid - 1] + have[mid]) / 2}[stat]
    got = ask({"kind": "number", "spec": {"filters": CHEAP}, "field": "rsi14", "stat": stat})[0]
    assert got["value"] == pytest.approx(want) and got["blank"] == len(rows) - len(have)


def test_the_share_of_a_yes_or_no_field_leaves_out_the_stocks_with_no_answer():
    rows = [r["optionable"] for r in scan(columns=["optionable"])["rows"]]
    answered = [v for v in rows if v is not None]
    assert len(answered) < len(rows)
    got = ask({"kind": "number", "field": "optionable", "stat": "share"})[0]
    assert got["value"] == pytest.approx(100 * sum(map(bool, answered)) / len(answered))


def test_a_number_over_an_empty_list_is_no_number_not_a_zero():
    none = {"filters": [{"key": "price", "op": "gte", "min": 1e6}]}
    count, avg = ask({"kind": "number", "spec": none}, {"kind": "number", "spec": none, "field": "rsi14"})
    assert count["value"] == 0 and avg["value"] is None


# ── groups ────────────────────────────────────────────────────────────────

def test_each_group_is_as_long_as_the_list_filtered_to_it():
    got = ask({"kind": "groups", "spec": {"filters": CHEAP}, "by": "sector"})[0]
    assert len(got["groups"]) == 3 and got["blank"] > 0
    for g in got["groups"]:
        assert g["n"] == scan([*CHEAP, {"key": "sector", "op": "in", "values": [g["key"]]}])["total"], g
    assert sum(g["n"] for g in got["groups"]) + got["blank"] == got["n"]


def test_a_stock_with_two_candles_is_in_both_groups():
    got = ask({"kind": "groups", "by": "candle_type"})[0]
    assert got["many"] is True and {g["key"] for g in got["groups"]} == {"hammer", "doji", "engulfing"}
    for g in got["groups"]:
        assert g["n"] == scan([{"key": "candle_type", "op": "in", "values": [g["key"]]}])["total"], g


def test_groups_can_carry_a_statistic_and_be_ordered_by_it():
    a = {"kind": "groups", "by": "sector", "field": "rsi14", "stat": "avg"}
    by_size, by_value = ask(a, {**a, "order": "value"})
    for g in by_size["groups"]:
        rows = scan([{"key": "sector", "op": "in", "values": [g["key"]]}], columns=["rsi14"])["rows"]
        have = [r["rsi14"] for r in rows if r["rsi14"] is not None]
        assert g["value"] == pytest.approx(sum(have) / len(have))
    assert [g["value"] for g in by_value["groups"]] == sorted((g["value"] for g in by_size["groups"]), reverse=True)
    assert [g["n"] for g in by_size["groups"]] == sorted((g["n"] for g in by_size["groups"]), reverse=True)


def test_a_group_can_carry_what_it_is_colored_by_beside_its_own_number():
    a = {"kind": "groups", "by": "sector", "tint": "rsi14"}
    plain, with_number, share, without = ask(a, {**a, "field": "price", "stat": "max"}, {**a, "field": "optionable", "stat": "share"},
                                             {"kind": "groups", "by": "sector"})
    assert "value" not in plain["groups"][0] and "tint" not in without["groups"][0]
    for g, n, s in zip(plain["groups"], with_number["groups"], share["groups"]):
        rows = scan([{"key": "sector", "op": "in", "values": [g["key"]]}], columns=["rsi14", "price"])["rows"]
        have = [r["rsi14"] for r in rows if r["rsi14"] is not None]
        assert g["tint"] == n["tint"] == s["tint"] == pytest.approx(sum(have) / len(have))
        assert n["value"] == max(r["price"] for r in rows)


def test_the_groups_left_off_are_counted_not_forgotten():
    whole, cut = ask({"kind": "groups", "by": "sector"}, {"kind": "groups", "by": "sector", "limit": 1})
    assert whole["rest"] is None and len(cut["groups"]) == 1
    assert cut["rest"] == {"groups": 2, "n": sum(g["n"] for g in whole["groups"][1:])}


def test_a_group_can_be_set_against_the_whole_market():
    got = ask({"kind": "groups", "spec": {"filters": CHEAP}, "by": "sector", "of_all": True})[0]
    for g in got["groups"]:
        assert g["of"] == scan([{"key": "sector", "op": "in", "values": [g["key"]]}])["total"] > g["n"]


def test_the_groups_with_the_largest_share_on_the_list_are_the_ones_kept():
    """Cut by how many instead, a small group that is wholly on the list is the first to go."""
    every = scan(columns=["price"])["rows"]
    db.upsert_rows([{"ticker": r["ticker"], "price": r["price"], "snapshot_date": "2026-12-22",
                     "sector": "Tiny" if r["ticker"] == "T001" else SECTORS[int(r["ticker"][1:]) % 3]} for r in every])
    asked = {"kind": "groups", "spec": {"filters": CHEAP}, "by": "sector", "of_all": True}
    whole = ask({**asked, "limit": 40})[0]["groups"]
    share = [g["n"] / g["of"] for g in whole]
    assert len(whole) > 2 and share == sorted(share, reverse=True)
    assert whole[0]["key"] == "Tiny" and whole[0]["n"] == whole[0]["of"] == 1
    assert ask({**asked, "limit": 2})[0]["groups"] == whole[:2]


def test_when_not_all_fit_the_largest_are_the_ones_drawn():
    a = {"kind": "points", "fields": ["rsi14", "market_cap"], "limit": 7}
    every, first, largest = ask({**a, "limit": 600}, a, {**a, "largest": "market_cap"})
    assert first["points"] == every["points"][:7]
    assert largest["points"] == sorted(every["points"], key=lambda p: -p[2])[:7] != first["points"]
    assert largest["with_values"] == every["with_values"] > 7 and largest["blank"] == every["blank"]


@pytest.mark.parametrize("largest", ["price", "sector", "nothing"])
def test_the_largest_is_only_ever_of_a_number_that_was_asked_for(largest):
    said = ask({"kind": "points", "fields": ["rsi14", "sector"], "largest": largest})[0]
    assert said["error"] == "the largest of a number that is not one of the fields"


# ── the spread of a field ─────────────────────────────────────────────────

def _bar_as_filters(field, got, i):
    """What clicking a bar asks the list for: from its left edge up to, not including, its right one. An open
    end has no edge there, and the last bar takes its own."""
    lo, hi, _ = got["bins"][i]
    last = i == len(got["bins"]) - 1
    out = [] if i == 0 and got["open"][0] else [{"key": field, "op": "gte", "min": lo}]
    if not (last and got["open"][1]):
        out.append({"key": field, "op": "lte" if last else "lt", "max": hi})
    return out


@pytest.mark.parametrize("field", ["price", "rsi14", "days_to_earnings", "market_cap"])
def test_every_bar_is_as_long_as_the_list_it_makes(field):
    got = ask({"kind": "spread", "field": field})[0]
    assert len(got["bins"]) >= 5
    for i, (lo, hi, n) in enumerate(got["bins"]):
        assert n == scan(_bar_as_filters(field, got, i))["total"], (lo, hi, got["open"])
    assert sum(b[2] for b in got["bins"]) + got["blank"] == got["n"] == 80


def test_the_edges_are_numbers_people_count_in_and_touch_each_other():
    got = ask({"kind": "spread", "field": "price"})[0]
    step = got["bins"][0][1] - got["bins"][0][0]
    assert step / 10 ** math.floor(math.log10(step)) in (1, 2, 5)
    assert all(a[1] == b[0] for a, b in zip(got["bins"], got["bins"][1:]))


def test_one_far_value_does_not_flatten_the_picture_and_is_still_counted():
    db.upsert_rows([{"ticker": "FAR", "price": 900000.0, "snapshot_date": "2026-12-22", "security_type": "Stock"}])
    got = ask({"kind": "spread", "field": "price"})[0]
    assert got["open"][1] is True and got["bins"][-1][1] < 200 and got["max"] == 900000.0
    assert sum(b[2] for b in got["bins"]) == got["n"] == 81


def test_a_field_that_spans_many_sizes_is_cut_by_how_many_times_bigger():
    """In equal steps three quarters of a real list stood in market cap's first bin."""
    db.upsert_rows([{"ticker": f"Z{i}", "market_cap": 5e7 * 1.2 ** i, "snapshot_date": "2026-12-22", "sector": "Sizes"} for i in range(60)])
    sizes = {"filters": [{"key": "sector", "op": "in", "values": ["Sizes"]}]}
    got, few = (ask({"kind": "spread", "field": "market_cap", "bins": n, "spec": sizes})[0] for n in (18, 6))
    assert got["times"] is True and [b[0] for b in got["bins"][:4]] == [5e7, 1e8, 2e8, 5e8]
    assert max(b[2] for b in got["bins"]) <= 6 and sum(b[2] for b in got["bins"]) == 60
    assert [b[0] for b in few["bins"]] == [1e7, 1e8, 1e9, 1e10, 1e11, 1e12]
    for a in (got, few):
        for i, (lo, hi, n) in enumerate(a["bins"]):
            assert n == scan([*sizes["filters"], *_bar_as_filters("market_cap", a, i)])["total"], (lo, hi)


def test_a_short_list_with_one_giant_is_cut_that_way_too():
    db.upsert_rows([{"ticker": f"Z{i}", "market_cap": v, "snapshot_date": "2026-12-22", "sector": "Sizes"} for i, v in enumerate([1e9, 2e9, 3e9, 4e9, 9e11])])
    got = ask({"kind": "spread", "field": "market_cap", "spec": {"filters": [{"key": "sector", "op": "in", "values": ["Sizes"]}]}})[0]
    assert got["times"] is True and [b[2] for b in got["bins"]] == [1, 3, 0, 0, 0, 0, 0, 0, 1]


def test_numbers_close_together_keep_equal_steps_however_they_lean():
    db.upsert_rows([{"ticker": f"Z{i}", "market_cap": v, "snapshot_date": "2026-12-22", "sector": "Sizes"} for i, v in enumerate([1e9, 1.001e9, 1.002e9, 1.003e9, 2e9])])
    got = ask({"kind": "spread", "field": "market_cap", "spec": {"filters": [{"key": "sector", "op": "in", "values": ["Sizes"]}]}})[0]
    assert got["times"] is False and len(got["bins"]) >= 5


def test_the_ends_are_only_left_open_when_drawing_them_would_take_more_than_two_bars():
    rows = [{"ticker": f"Z{i}", "rsi14": 40.0 + i % 20, "snapshot_date": "2026-12-22", "sector": "Ends"} for i in range(100)]
    only = {"filters": [{"key": "sector", "op": "in", "values": ["Ends"]}]}
    for far, first, last, is_open in ((61.0, 40.0, 62.0, [False, False]), (65.0, 40.0, 60.0, [False, True]), (95.0, 40.0, 60.0, [False, True]),
                                      (38.0, 38.0, 60.0, [False, False]), (31.0, 40.0, 60.0, [True, False])):
        db.upsert_rows([*rows, {**rows[0], "ticker": "FAR", "rsi14": far}])
        got = ask({"kind": "spread", "field": "rsi14", "bins": 20, "spec": only})[0]
        assert (got["open"], got["bins"][0][0], got["bins"][-1][1]) == (is_open, first, last), (far, got["bins"])
        assert sum(b[2] for b in got["bins"]) == 101


def test_a_field_with_values_at_or_under_zero_keeps_equal_steps():
    db.upsert_rows([{"ticker": f"Z{i}", "market_cap": 5e7 * 1.2 ** i if i else 0.0, "snapshot_date": "2026-12-22", "sector": "Sizes"} for i in range(60)])
    got = ask({"kind": "spread", "field": "market_cap", "spec": {"filters": [{"key": "sector", "op": "in", "values": ["Sizes"]}]}})[0]
    assert got["times"] is False and sum(b[2] for b in got["bins"]) == 60


def test_whole_numbers_are_never_cut_between():
    soon = {"filters": [{"key": "days_to_earnings", "op": "lte", "max": 5}]}  # six values, forty bars asked for
    got = ask({"kind": "spread", "field": "days_to_earnings", "bins": 40, "spec": soon})[0]
    assert got["whole"] is True and all(float(b[0]).is_integer() and b[1] - b[0] >= 1 for b in got["bins"])
    assert ask({"kind": "spread", "field": "price"})[0]["whole"] is False


@pytest.mark.parametrize("price", [0.0, 7.0, 12.34])
def test_a_list_where_every_stock_has_the_same_value_still_draws_one_bar(price):
    db.upsert_rows([{"ticker": t, "price": price, "snapshot_date": "2026-12-22", "sector": "Alone"} for t in ("S1", "S2")])
    got = ask({"kind": "spread", "field": "price", "spec": {"filters": [{"key": "sector", "op": "in", "values": ["Alone"]}]}})[0]
    assert [b[2] for b in got["bins"] if b[2]] == [2] and got["median"] == price


def test_a_list_where_nearly_every_stock_has_zero_still_draws_its_bars():
    db.upsert_rows([{"ticker": f"Z{i:03d}", "price": 900.0, "snapshot_date": "2026-12-22", "chg_pct_1d": 0.5 if i == 7 else 0.0}
                    for i in range(120)])
    got = ask({"kind": "spread", "spec": {"filters": [{"key": "price", "op": "gte", "min": 900, "max": None}]}, "field": "chg_pct_1d"})[0]
    assert "error" not in got and got["n"] == 120
    assert sum(b[2] for b in got["bins"]) == 120 and 1 <= len(got["bins"]) <= analysis.MAX_BINS
    assert next(b for b in got["bins"] if b[0] <= 0 < b[1])[2] >= 119


def test_a_field_nobody_has_draws_nothing_and_says_how_many_are_blank():
    got = ask({"kind": "spread", "field": "rsi14", "spec": {"filters": [{"key": "rsi14", "op": "gte", "min": 1e9}]}})[0]
    assert got["bins"] == [] and got["blank"] == got["n"] == 0


# ── fields side by side ───────────────────────────────────────────────────

def test_points_come_in_the_lists_own_order_without_the_stocks_that_miss_a_number():
    spec = {"filters": CHEAP, "sort": {"key": "price", "dir": "desc"}}
    got = ask({"kind": "points", "spec": spec, "fields": ["price", "rsi14", "sector"]})[0]
    rows = scan(CHEAP, sort=spec["sort"], columns=["price", "rsi14", "sector"])["rows"]
    want = [[r["ticker"], r["price"], r["rsi14"], r["sector"]] for r in rows if r["rsi14"] is not None]
    assert got["points"] == want and None in [w[3] for w in want]  # a missing word does not drop a stock
    assert got["blank"] == len(rows) - len(want) > 0


def test_points_are_capped_and_say_how_many_there_were():
    got = ask({"kind": "points", "fields": ["price"], "limit": 10})[0]
    assert len(got["points"]) == 10 and got["with_values"] == 80


# ── two lists ─────────────────────────────────────────────────────────────

def test_two_lists_against_each_other():
    other = [{"key": "sector", "op": "in", "values": ["Energy"]}]
    got = ask({"kind": "compare", "spec": {"filters": CHEAP}, "other": {"filters": other}})[0]
    a, b = ({r["ticker"] for r in scan(f)["rows"]} for f in (CHEAP, other))
    assert a & b and a - b and b - a
    for side, want in (("both", a & b), ("only", a - b), ("only_other", b - a)):
        assert set(got[side]["tickers"]) == want and got[side]["n"] == len(want), side
    assert (got["n"], got["other_n"]) == (len(a), len(b))


# ── which rows ────────────────────────────────────────────────────────────

def test_a_ranked_list_that_keeps_its_top_twenty_is_those_twenty():
    rank = {"criteria": [{"key": "rsi14"}], "top_n": 20}
    got = ask({"kind": "points", "spec": {"filters": CHEAP, "rank": rank}, "fields": ["price"]})[0]
    assert [p[0] for p in got["points"]] == [r["ticker"] for r in scan(CHEAP, rank=rank)["rows"]]
    assert got["n"] == 20


def test_widgets_over_one_list_are_one_read(monkeypatch):
    built = []
    real = scr_query.build_scan_sql
    monkeypatch.setattr(scr_query, "build_scan_sql", lambda *a, **k: built.append(a[0]["columns"]) or real(*a, **k))
    spec = {"filters": CHEAP, "sort": {"key": "price", "dir": "desc"}}
    out = analysis.run_batch([
        {"kind": "number", "spec": {**spec, "page": 3, "view": "technical"}, "field": "rsi14"},
        {"kind": "groups", "spec": spec, "by": "sector", "field": "rsi14"},
        {"kind": "spread", "spec": {**spec, "columns": ["ticker"]}, "field": "market_cap"},
        {"kind": "spread", "spec": {"filters": []}, "field": "price"},
    ], user_id="u1")
    assert not [r for r in out if isinstance(r, Exception)], out
    assert built == [["rsi14", "sector", "market_cap"], ["price"]]


def test_one_connection_and_one_overlay_decision_for_the_whole_board(monkeypatch):
    opened, decided = [], []
    real_connect, real_overlay = db.connect, scr_query._overlay
    monkeypatch.setattr(db, "connect", lambda *a, **k: opened.append(1) or real_connect(*a, **k))
    monkeypatch.setattr(scr_query, "_overlay", lambda c, user=None: decided.append(1) or real_overlay(c, user))
    analysis.run_batch([{"kind": "number", "spec": {"filters": f}} for f in ([], CHEAP)], user_id="u1")
    assert opened == [1] and decided == [1]


def test_the_most_fields_a_board_can_ask_of_one_list_still_fit_in_one_read():
    """SQLite holds 127 values in one json_array on older builds; the page's limits must stay under that."""
    from api.services.screener import filters as f
    known = scr_query._known_columns(db.connect())
    keys = [k for k, v in f.FILTERS.items() if v["type"] == "range" and v["column"] in known]
    held = analysis._List({"filters": []})
    held.wants(sorted({f.FILTERS[k]["column"] for k in keys})[:analysis.MAX_ASKS * analysis.MAX_FIELDS])
    with db.connect() as conn:
        held.read(conn, scr_query._overlay(conn), "u1")
    assert len(held) == 80 and 40 < len(held._rows[0]) <= 120


# ── what comes with an answer ─────────────────────────────────────────────

def test_the_answer_carries_the_same_provenance_as_the_list():
    got, listed = ask({"kind": "number", "spec": {"filters": CHEAP}})[0], scan(CHEAP)
    assert got["snapshot"] == listed["snapshot"] and got["snapshot_date"] == listed["snapshot_date"]


def test_the_receipt_is_the_lists_own_and_made_once_per_list(monkeypatch):
    monkeypatch.setenv("COVERAGE_RECEIPTS_SCANS_ENABLED", "1")
    made = []
    real = scr_query.coverage_for
    monkeypatch.setattr(scr_query, "coverage_for", lambda *a, **k: made.append(1) or real(*a, **k))
    weak = [{"key": "rsi14", "op": "lte", "max": 50}]  # some stocks have no RSI, so its receipt is its own
    a = {"spec": {"filters": weak}}
    out = ask({"kind": "number", **a}, {"kind": "spread", "field": "price", **a}, {"kind": "number"})
    assert made == [1, 1]
    assert out[0]["coverage"] == out[1]["coverage"] == scan(weak)["coverage"] != out[2]["coverage"]


# ── the door ──────────────────────────────────────────────────────────────

@pytest.mark.parametrize("bad, says", [
    ({"kind": "pie"}, "pie"),
    ({"kind": "groups", "by": "price"}, "price"),
    ({"kind": "groups"}, "None"),
    ({"kind": "groups", "by": "sector", "tint": "sector"}, "sector"),
    ({"kind": "spread", "field": "sector"}, "sector"),
    ({"kind": "spread", "field": "price; DROP TABLE x"}, "DROP"),
    ({"kind": "number", "field": "price", "stat": "mode"}, "mode"),
    ({"kind": "number", "field": "price", "stat": "share"}, "price"),
    ({"kind": "points", "fields": []}, "fields"),
    ({"kind": "points", "fields": ["price"] * 5}, "fields"),
    ({"kind": "compare"}, "second list"),
    ({"kind": "number", "spec": {"filters": [{"key": "nope", "op": "gte", "min": 1}]}}, "nope"),
])
def test_a_question_that_cannot_be_answered_says_why_and_empties_nobody_else(bad, says):
    out = ask({"kind": "number"}, bad, {"kind": "spread", "field": "price"})
    assert says in out[1]["error"] and "value" not in out[1]
    assert out[0]["value"] == 80 and out[2]["bins"]


def test_an_unexpected_failure_is_generic_to_the_member_and_logged_with_its_slot(monkeypatch, caplog):
    def crash(*a, **k):
        raise RuntimeError("secret internal path /data/screener.db")
    monkeypatch.setattr(analysis, "_spread", crash)
    with caplog.at_level("ERROR"):
        out = ask({"kind": "number"}, {"kind": "spread", "field": "price"})
    assert out[0]["value"] == 80 and out[1] == {"error": "analysis failed"}
    assert [x for x in caplog.records if "analysis slot 1 failed" in x.getMessage()]


def test_an_unopenable_database_fails_every_slot_and_is_logged_once(monkeypatch, caplog):
    def refuse(*a, **k):
        raise RuntimeError("secret internal path")
    monkeypatch.setattr(db, "connect", refuse)
    with caplog.at_level("ERROR"):
        assert ask(*[{"kind": "number"}] * 3) == [{"error": "analysis failed"}] * 3
    assert len([x for x in caplog.records if "[screener] analysis" in x.getMessage()]) == 1


def test_the_user_id_comes_from_the_dependency_not_the_body(monkeypatch):
    seen = []
    monkeypatch.setattr(analysis, "run_batch",
                        lambda asks, user_id=None, user=None: seen.append(user_id) or [ValueError("x") for _ in asks])
    _client().post(URL, json={"asks": [{"kind": "number", "user_id": "someone-else"}], "user_id": "someone-else"})
    assert seen == ["u1"]


def test_it_is_for_paying_members_and_the_number_of_questions_is_bounded():
    assert _client(FREE).post(URL, json={"asks": [{"kind": "number"}]}).status_code in (402, 403)
    c, most = _client(), analysis.MAX_ASKS
    assert c.post(URL, json={"asks": [{"kind": "number"}] * most}).status_code == 200
    assert c.post(URL, json={"asks": [{"kind": "number"}] * (most + 1)}).status_code == 422
    assert c.post(URL, json={"asks": []}).status_code == 422


# ── only these of the list's own stocks: what pressing a bar shows ────────

def _narrowed(only, filters=(), **spec):
    return scan(filters, only=list(only), **spec)


@pytest.mark.parametrize("top", [None, 20])
def test_a_pressed_bar_shows_exactly_the_stocks_it_counted_on_a_plain_and_a_ranked_list(top):
    spec = {"filters": CHEAP, **({"rank": {"criteria": [{"key": "rsi14", "weight": 1}], "top_n": top}} if top else {})}
    whole = [r["ticker"] for r in scan(**spec)["rows"]]
    by, spread = ask({"kind": "groups", "by": "sector", "spec": spec}, {"kind": "spread", "field": "price", "spec": spec})
    assert len(whole) == (top or spread["n"]) and len(by["groups"]) == 3
    for g in by["groups"]:
        got = _narrowed([{"key": "sector", "op": "in", "values": [g["key"]]}], **spec)
        assert got["total"] == len(got["rows"]) == g["n"] > 0
        assert [r["ticker"] for r in got["rows"]] == [t for t in whole if t in {r["ticker"] for r in got["rows"]}]  # the list's order
    for i, (lo, hi, n) in enumerate(spread["bins"]):
        assert _narrowed(_bar_as_filters("price", spread, i), **spec)["total"] == n, (lo, hi)


def test_part_of_a_top_twenty_is_never_twenty_others():
    """The trap: a filter runs before the ranking, so as a filter it answers another question."""
    spec = {"rank": {"criteria": [{"key": "rsi14", "weight": 1}], "top_n": 20}}
    tech = [{"key": "sector", "op": "in", "values": ["Technology"]}]
    top = {r["ticker"] for r in scan(**spec)["rows"]}
    part = {r["ticker"] for r in _narrowed(tech, **spec)["rows"]}
    as_a_filter = {r["ticker"] for r in scan(tech, **spec)["rows"]}
    assert part and part < top and part < as_a_filter


def test_part_of_a_ranked_list_keeps_its_scores_and_pages_like_any_list():
    spec = {"rank": {"criteria": [{"key": "rsi14", "weight": 1}], "top_n": 30}}
    only = [{"key": "price", "op": "lte", "min": None, "max": 70}]
    whole = {r["ticker"]: r["rank_score"] for r in scan(**spec)["rows"]}
    one, two = _narrowed(only, **spec, page_size=4), _narrowed(only, **spec, page_size=4, page=2)
    assert one["total"] == two["total"] > 8
    rows = one["rows"] + two["rows"]
    assert len({r["ticker"] for r in rows}) == 8 and all(whole[r["ticker"]] == r["rank_score"] for r in rows)
    assert not any("in_part" in r for r in rows)


def test_the_widgets_beside_a_narrowed_list_read_the_narrowed_list():
    spec = {"rank": {"criteria": [{"key": "rsi14", "weight": 1}], "top_n": 20}, "only": [{"key": "sector", "op": "in", "values": ["Technology"]}]}
    n, by = ask({"kind": "number", "spec": spec}, {"kind": "groups", "by": "sector", "spec": spec})
    assert n["value"] == scan(**spec)["total"] and [g["key"] for g in by["groups"]] == ["Technology"]
    count = _client().post("/api/screener/count", json=spec).json()
    assert count["count"] == n["value"]


def test_a_receipt_is_the_screens_and_not_the_part_being_looked_at(monkeypatch):
    monkeypatch.setenv("COVERAGE_RECEIPTS_ENABLED", "1")
    whole = scr_query.coverage_for({"filters": CHEAP})
    assert scr_query.coverage_for({"filters": CHEAP, "only": [{"key": "rsi14", "op": "gte", "min": 40, "max": None}]}) == whole


def test_a_bad_narrowing_is_refused_like_a_bad_filter():
    r = _client().post("/api/screener/scan", json={"filters": [], "only": [{"key": "nope", "op": "gte", "min": 1}]})
    assert r.status_code == 400


@pytest.mark.parametrize("top", [None, 20])
def test_part_of_a_list_says_how_many_the_whole_of_it_is(top):
    spec = {"filters": CHEAP, **({"rank": {"criteria": [{"key": "rsi14", "weight": 1}], "top_n": top}} if top else {})}
    whole, part = scan(**spec), _narrowed([{"key": "sector", "op": "in", "values": ["Technology"]}], **spec)
    assert part["whole"] == len(whole["rows"]) > part["total"] > 0
    assert "whole" not in whole
    # Fewer stocks than its top N: the whole is what there is (a stock without the number it is ranked by is not).
    all_of_it = {"filters": CHEAP, "rank": {"criteria": [{"key": "rsi14", "weight": 1}], "top_n": 200}}
    few = _narrowed([{"key": "sector", "op": "in", "values": ["Technology"]}], **all_of_it)
    assert few["whole"] == len(scan(**all_of_it)["rows"]) < scan(CHEAP)["total"]


def test_a_list_reads_one_more_field_for_a_widget_beside_it_and_never_fails_for_it(monkeypatch):
    """A saved widget can name a field this build does not have, or has not filled yet. That is the widget's loss alone."""
    base = {"filters": CHEAP, "columns": ["ticker", "price"]}
    plain, more = scan(**base), scan(**base, also=["rsi14", "not_a_field", "price", 'x"; drop table screener_rows'])
    assert [r["ticker"] for r in more["rows"]] == [r["ticker"] for r in plain["rows"]]
    assert set(more["rows"][0]) - set(plain["rows"][0]) == {"rsi14"}
    known = scr_query._known_columns
    monkeypatch.setattr(scr_query, "_known_columns", lambda conn=None: known(conn) - {"rsi14"})
    assert "rsi14" not in scan(**base, also=["rsi14"])["rows"][0]
    assert analysis.list_key({**base, "also": ["rsi14"]}) == analysis.list_key(base)  # the same list, read once


def test_the_page_asks_no_more_at_once_than_the_server_takes():
    import re
    from pathlib import Path
    from api.services.screener import analysis
    page = (Path(__file__).resolve().parents[1] / "app/src/pages/screener/workspace/analysis/askAbout.js").read_text(encoding="utf-8")
    assert int(re.search(r"ASKS_MAX = (\d+)", page).group(1)) == analysis.MAX_ASKS
