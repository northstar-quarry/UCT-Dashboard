"""SINCE (`api/services/since_change.py`): which differences between two stored sessions are told; the paid route."""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
from api.routers import since_change as route
from api.services import since_change as S


class Sess:
    built_at = 1.0

    def __init__(self, rows):
        self.rows = rows

    def position(self, t):
        return 0 if t in self.rows else None

    def value(self, c, t):
        return self.rows[t].get(c)


def told(old, new, span="day", sessions=1):
    p = S._Pair(new.get, old.get, sessions, "2026-12-22", "2026-12-21", span)
    return [c["text"] for c in S.changes(p)]


def test_a_missing_value_on_either_day_is_no_change():
    row = {"rs_rank": 95, "pct_vs_sma50": 3, "accdis": "A", "short_float_pct": 9, "insider_buys_30d": 2, "iv_rank": 95, "index_sp500": 1, "pt_target": 50, "shares_outstanding": 10}
    assert told({}, row) == [] and told(row, {}) == [] and told(row, dict(row)) == []
    assert told({"rs_rank": float("nan")}, {"rs_rank": 95}) == []


def test_lines_crossed_the_same_way_are_one_sentence():
    old = {"pct_vs_sma200": -1, "pct_vs_sma50": -2, "pct_vs_ema21": 1}
    assert told(old, {"pct_vs_sma200": 1, "pct_vs_sma50": 2, "pct_vs_ema21": -1}) == ["Now above its 200-day and 50-day averages", "Now below its 21-day average"]
    assert told({"pct_vs_ema21": 5}, {"pct_vs_ema21": 0.1}) == []


def test_ratings_need_ten_points_and_a_grade_needs_a_new_letter():
    assert told({"uct_composite": 60, "rating_eps": 70}, {"uct_composite": 69, "rating_eps": 80}) == ["EPS rating 80, was 70"]
    assert told({"accdis": "B+"}, {"accdis": "B-"}) == []
    assert told({"accdis": "C"}, {"accdis": "A"}) == ["Accumulation grade A, was C"]
    assert told({"rs_rank": 79}, {"rs_rank": 81}) == ["RS rank 81, was 79"]
    assert told({"rs_rank": 82}, {"rs_rank": 88}) == []


def test_highs_count_only_since_the_older_day():
    assert told({}, {"high_52w_age": 0}) == ["New 52-week high"]
    assert told({}, {"high_52w_age": 1}) == []
    assert told({}, {"high_52w_age": 4}, "week", 5) == ["Made a new 52-week high"]
    assert told({}, {"high_52w_age": 0, "new_ath": 1}) == ["New all-time high"]


def test_a_report_is_told_with_only_the_figures_that_are_its_own():
    old = {"next_earnings_date": "2026-12-21", "eps_surprise_last": 3.0, "last_report_move_pct": 1.0}
    fresh = {"next_earnings_date": "2027-03-20", "eps_surprise_last": 7.63, "last_report_move_pct": 1.0}
    assert told(old, fresh) == ["Reported earnings: EPS +7.6% against estimates"]
    # the move is stored as a size: a fall must not be told as a rise
    assert told(old, {**fresh, "last_report_move_pct": 18.4}) == ["Reported earnings: EPS +7.6% against estimates, the stock moved as much as 18.4%"]
    # once the session after it has closed, the row knows which way: then that is told, not the size
    assert told({**old, "report_reaction_pct": 4.0}, {**fresh, "last_report_move_pct": 18.4, "report_reaction_pct": -12.06}) == [
        "Reported earnings: EPS +7.6% against estimates, the stock closed -12.1% on it"]
    # last quarter's reaction still standing there is not this one's
    assert told({**old, "report_reaction_pct": 4.0}, {**fresh, "report_reaction_pct": 4.0}) == ["Reported earnings: EPS +7.6% against estimates"]
    # not refreshed yet: last quarter's surprise is never passed off as this one
    assert told(old, {**old, "next_earnings_date": "2027-03-20"}) == ["Reported earnings"]
    assert told({"next_earnings_date": "2027-01-20"}, {"next_earnings_date": "2027-01-28"}) == ["Next report moved to Jan 28, 2027, was Jan 20, 2027"]
    assert told({}, {"next_earnings_date": "2027-01-28"}) == ["Next report set for Jan 28, 2027"]
    assert told({}, {"next_earnings_date": "2027-01-28"}, "month", 21) == []


def test_a_price_target_is_not_compared_across_a_split():
    assert told({"pt_target": 200, "shares_outstanding": 10}, {"pt_target": 220, "shares_outstanding": 10}) == ["Average price target $220, was $200"]
    assert told({"pt_target": 200, "shares_outstanding": 10}, {"pt_target": 100, "shares_outstanding": 20}) == []
    assert told({"pt_target": 200}, {"pt_target": 100}) == []


def test_owners_and_options():
    assert told({"insider_buys_30d": 0}, {"insider_buys_30d": 2, "insider_buy_value_30d": 2.04e6}) == ["2 new insider buys ($2.0M in 30 days)"]
    assert told({"short_float_pct": 10}, {"short_float_pct": 12.5}) == ["Short interest 12.5% of the float, was 10%"]
    assert told({"short_float_pct": 30}, {"short_float_pct": 31.5}) == []
    assert told({"index_sp500": 0}, {"index_sp500": 1}) == ["Joined the S&P 500"]
    assert told({"iv_rank": 30}, {"iv_rank": 85}) == ["Options turned expensive for this stock: IV rank 85, was 30"]
    assert told({"iv_rank": 70}, {"iv_rank": 85}) == []


def test_the_answer_names_both_days_and_the_stocks_it_does_not_hold():
    held = {20261217: Sess({"AAA": {"rs_rank": 50}, "NEWCO": {}}), 20261218: Sess({"AAA": {"rs_rank": 50}}),
            20261222: Sess({"AAA": {"rs_rank": 90, "chg_pct_1d": 2.345, "company": "Aaa", "high_52w_age": 1}, "NEWCO": {}})}
    got = S.since(["AAA", "NEWCO", "ZZZ"], sessions=lambda: list(held), load=held.get)
    assert (got["from"], got["to"], got["absent"]) == ("2026-12-18", "2026-12-22", ["NEWCO", "ZZZ"])
    # 12-21 is missing from the record: its high is still told, and the one-day move (half the story) is not
    assert got["rows"][0]["move"] is None and [c["text"] for c in got["rows"][0]["changes"]] == ["New 52-week high", "RS rank 90, was 50"]


def test_a_week_starts_five_market_sessions_back_whatever_the_record_is_missing():
    days = [20261211, 20261214, 20261215, 20261216, 20261217, 20261218, 20261222]     # 12-21 is missing
    held = {d: Sess({"AAA": {"chg_pct_1w": 4.12}}) for d in days}
    ask = lambda ds: S.since(["AAA"], "week", sessions=lambda: ds, load=held.get)
    got = ask(days)
    # not 12-14, five RECORDS back: the week's move is measured from 12-15
    assert (got["from"], got["to"], got["rows"][0]["move"]) == ("2026-12-15", "2026-12-22", 4.12)
    # the start itself is missing: the nearest earlier day, and no move, since the week's own move starts later
    got = ask([d for d in days if d != 20261215])
    assert (got["from"], got["rows"][0]["move"]) == ("2026-12-14", None)
    # nothing is held that far back
    assert ask(days[3:]) == {"status": "unavailable"}


def test_no_record_is_unavailable_never_nothing_changed():
    assert S.since(["AAA"], sessions=lambda: [20261222], load=lambda s: None) == {"status": "unavailable"}
    assert S.since(["AAA"], sessions=lambda: [20261221, 20261222], load=lambda s: None) == {"status": "unavailable"}


def client(user):
    app = FastAPI()
    app.include_router(route.router)
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_current_user_with_plan] = lambda: user
    return TestClient(app)


def test_route(monkeypatch):
    seen = []
    monkeypatch.setattr(S, "since", lambda syms, span: seen.append((syms, span)) or {"status": "ok"})
    monkeypatch.setattr(route, "is_paid_user", lambda u: u["paid"])
    paid = client({"id": 1, "paid": True})
    assert client({"id": 2, "paid": False}).get("/api/research/since?symbols=NVDA").status_code == 402
    assert paid.get("/api/research/since?symbols=nvda,NVDA,AAPL&span=week").status_code == 200
    assert seen == [(["NVDA", "AAPL"], "week")]
    assert paid.get("/api/research/since?symbols=NVDA&span=year").status_code == 422
    assert paid.get("/api/research/since?symbols=,").status_code == 422
