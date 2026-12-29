"""How many of the ready-made lists a stock is on (`api/services/screener/on_lists.py`). Every figure is invented.

The rule the whole module stands on: the number a member reads is the number of lists they can open and find the stock on."""
import types

import pytest

from api.services.screener import asof_scan, filters, logic, on_lists, query, saved_screens, worked_out
from api.services.screener import snapshot_db as sdb

DAY = "2026-12-24"
MINE = {"key": "on_lists", "op": "gte", "min": 2}


def _row(ticker, **over):
    """A liquid stock nobody's list wants: above its 50 day, weak, no base."""
    return {"ticker": ticker, "snapshot_date": DAY, "price": 97.0, "chg_pct_1d": 1.0, "rs_rank": 10, "above_50sma": 1,
            "dollar_vol_30d": 5e7, "security_type": "CS", **over}


NEAR = {"rs_rank": 95, "base_matches": ",square-box,", "base_pivot_px": 100.0, "base_pivot_dist_pct": -3.0}
CUP = {"rs_rank": 85, "base_matches": ",cup-with-handle,"}
GROWTH = {"eps_yoy_last": 60.0, "eps_yoy_low_3": 40.0, "sales_yoy_last": 30.0}


@pytest.fixture(autouse=True)
def table(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    sdb.init_db()
    on_lists.forget()
    sdb.upsert_rows([
        _row("NONE"),
        _row("ONE", **CUP),                                                       # Cup with Handle
        _row("TWO", **{**CUP, **NEAR, "base_matches": ",cup-with-handle,"}),      # that, and Near a buy point
        _row("THREE", **{**CUP, **GROWTH, "base_matches": ",cup-with-handle,vcp,"}),   # Cup, VCP, Earnings leaders
        _row("FUND", **{**CUP, **NEAR, "security_type": "ETF"}),
    ])
    yield
    on_lists.forget()


def _scan(rules, **more):
    got = query.run_scan({"filters": rules, "sort": {"key": "ticker", "dir": "asc"}, **more})
    return [r["ticker"] for r in got["rows"]], got


def _by_hand():
    """{ticker: the counted lists it is on}, by opening every one of them the way a member does."""
    on = {}
    for s in on_lists.counted():
        for r in query.run_scan({**s["spec"], "page_size": 500})["rows"]:
            on.setdefault(r["ticker"], []).append(s["id"])
    return on


# ── the number ──────────────────────────────────────────────────────────────

def test_the_number_is_the_lists_a_member_can_open_and_find_the_stock_on():
    got = on_lists.answer()
    names = [x["id"] for x in got["lists"]]
    assert {t: [names[i] for i in places] for t, places in got["on"].items()} == _by_hand()
    assert {t: len(p) for t, p in got["on"].items()} == {"ONE": 1, "TWO": 2, "THREE": 3}
    assert [names[i] for i in got["on"]["THREE"]] == ["starter_earnings_leaders", "starter_setup_cup_with_handle", "starter_setup_vcp"]
    menu = {s["id"]: s["name"] for s in saved_screens.starters()}
    assert all(menu[x["id"]] == x["name"] for x in got["lists"]), "named as in the menu"


def test_every_offered_list_counts_or_says_why_not():
    offered = {s["id"] for s in saved_screens.starters_with_the_rs_screens()} | {s["id"] for s in saved_screens.premarket_starters()}
    counted = {s["id"] for s in on_lists.counted()}
    left_out = {i for i in offered - counted if i in on_lists.NOT_COUNTED}
    rs = {s["id"] for s in saved_screens.starters_with_the_rs_screens() if s["id"].startswith("starter_rs_") or s.get("hidden")}
    assert offered - counted - left_out <= rs, "an RS list counts only while it is offered"
    assert all(why.strip() for why in on_lists.NOT_COUNTED.values())


def test_a_list_put_away_does_not_count(monkeypatch):
    """The menu no longer offers it, so "Also on" could not open it."""
    monkeypatch.setattr(saved_screens, "pattern_presets_enabled", lambda: True)
    put_away = {s["id"] for s in saved_screens.starters() if s.get("hidden")}
    assert put_away and not put_away & {s["id"] for s in on_lists.counted()}


def test_no_list_that_counts_asks_how_many_lists_a_stock_is_on():
    """It would wait for its own answer."""
    from api.services.screener.membership import _walk
    for s in on_lists.counted():
        assert on_lists.KEY not in {n.get("key") for n in _walk(s["spec"])}, s["id"]


def test_a_list_inside_another_is_counted_once():
    both = _row("BOTH", **{**NEAR, **GROWTH})
    sdb.upsert_rows([both])
    on_lists.forget()
    assert set(_by_hand()["BOTH"]) == {"starter_near_buy_point", "starter_growth_near_buy_point", "starter_earnings_leaders"}
    got = on_lists.answer()
    assert [got["lists"][i]["id"] for i in got["on"]["BOTH"]] == ["starter_growth_near_buy_point", "starter_earnings_leaders"]
    ids = {s["id"] for s in saved_screens.starters_with_the_rs_screens()} | {"starter_rs_new_high", "starter_rs_nh_before_price"}
    assert set(on_lists.WITHIN) | set(on_lists.WITHIN.values()) <= ids


def test_a_list_of_more_than_200_stocks_says_nothing_about_one_of_them():
    sdb.upsert_rows([_row(f"C{i:03d}", **CUP) for i in range(on_lists.MOST - 3)])          # with ONE, TWO and THREE: 200
    on_lists.forget()
    assert len(on_lists.answer()["on"]["ONE"]) == 1
    sdb.upsert_rows([_row("C999", **CUP)])
    on_lists.forget()
    got = on_lists.answer()
    assert "ONE" not in got["on"] and "C999" not in got["on"]
    assert "starter_setup_cup_with_handle" in [x["id"] for x in got["lists"]], "still a list, it only does not count"


def test_a_ranked_list_counts_the_stocks_it_keeps(monkeypatch):
    """UCT 50 is the best fifty, and which those are depends on every other stock: its own question, not one condition of many."""
    best = {"id": "starter_best", "name": "The strongest one", "spec": {
        "filters": [{"key": "security_type", "op": "not_in", "values": ["ETF"]}], "rank": {"criteria": [{"key": "rs_rank"}], "top_n": 1}}}
    cup = next(s for s in saved_screens.starters() if s["id"] == "starter_setup_cup_with_handle")
    monkeypatch.setattr(on_lists, "counted", lambda: [best, cup])
    on_lists.forget()
    assert on_lists.answer()["on"] == {"ONE": [1], "THREE": [1], "TWO": [0, 1]}


def test_a_list_that_cannot_run_costs_only_itself(monkeypatch):
    real = query.build_scan_sql
    vcp = next(s for s in saved_screens.starters() if s["id"] == "starter_setup_vcp")["spec"]["filters"]
    monkeypatch.setattr(query, "build_scan_sql", lambda spec, *a, **k: 1 / 0 if spec["filters"] == vcp else real(spec, *a, **k))
    got = on_lists.answer()
    assert "starter_setup_vcp" not in [x["id"] for x in got["lists"]]
    assert len(got["on"]["THREE"]) == 2


def test_in_the_session_the_lists_are_the_live_ones(monkeypatch):
    """A stock that has come up to its buy point since the build, and one that has run away from it."""
    import time

    from api.services.screener import live_tier
    monkeypatch.setenv("SCREENER_LIVE_TIER_ENABLED", "1")
    monkeypatch.setattr(live_tier, "_session", lambda: "regular")
    monkeypatch.setattr(live_tier, "_calendar_session", lambda now=None: "rth")
    today = live_tier.session_ymd()
    sdb.upsert_rows([_row("CAME", bars_asof=today - 1, **{**NEAR, "base_pivot_dist_pct": -9.0}), _row("LEFT", bars_asof=today - 1, **NEAR)])

    def live(ticker, dist):
        sdb.upsert_live_rows([{**{c: None for c in live_tier.LIVE_COLUMNS}, "ticker": ticker, "base_pivot_dist_pct": dist, "price": 97.0,
                               "live_session_ymd": today, "live_asof": time.time(), "anchor_bars_asof": today - 1, "src_price": 97.0,
                               "anchor_price": 97.0, "live_cols": 2}])
    live("CAME", -2.0)
    live("LEFT", 6.0)
    on_lists.forget()
    got = on_lists.answer()
    names = [x["id"] for x in got["lists"]]
    assert [names[i] for i in got["on"]["CAME"]] == ["starter_near_buy_point"] and "LEFT" not in got["on"]
    assert {t: [names[i] for i in p] for t, p in got["on"].items()} == _by_hand()
    order, _got = _scan([{"key": "on_lists", "op": "eq", "value": 1}, {"key": "base_pivot_dist_pct", "op": "gte", "min": -5}],
                        sort={"key": "on_lists", "dir": "desc"}, columns=["price", "on_lists"])
    assert order == ["CAME"]
    live("CAME", -30.0)
    assert "CAME" not in on_lists.answer()["on"], "the next refresh of the live values is a new question"


# ── the rule, the order and the column ──────────────────────────────────────

@pytest.mark.parametrize("rule,want", [
    ({"op": "gte", "min": 1}, ["ONE", "THREE", "TWO"]), ({"op": "gte", "min": 2}, ["THREE", "TWO"]), ({"op": "gt", "min": 2}, ["THREE"]),
    ({"op": "eq", "value": 2}, ["TWO"]), ({"op": "between", "min": 1, "max": 2}, ["ONE", "TWO"]), ({"op": "gte", "min": 9}, []),
    # a stock on no list passes these too
    ({"op": "lte", "max": 1}, ["FUND", "NONE", "ONE"]), ({"op": "lt", "max": 1}, ["FUND", "NONE"]), ({"op": "gte", "min": 0}, ["FUND", "NONE", "ONE", "THREE", "TWO"]),
])
def test_the_rule_keeps_the_stocks_on_that_many_lists(rule, want):
    assert _scan([{"key": "on_lists", **rule}])[0] == want
    assert query.preview_count({"filters": [{"key": "on_lists", **rule}]})["count"] == len(want)


@pytest.mark.parametrize("rule", [{"op": "gte"}, {"op": "gte", "min": "4"}, {"op": "gte", "min": True}, {"op": "contains", "value": "x"}, {}])
def test_a_rule_that_asks_for_nothing_is_refused_in_words(rule):
    with pytest.raises(ValueError):
        _scan([{"key": "on_lists", **rule}])


def test_the_ready_made_list_opens_with_the_stocks_on_most_lists():
    spec = next(s for s in saved_screens.starters() if s["id"] == on_lists.SCREEN_ID)["spec"]
    assert query.run_scan(dict(spec))["rows"] == [], "nothing is on four"
    sdb.upsert_rows([_row("FOUR", **{**CUP, **GROWTH, "base_matches": ",cup-with-handle,vcp,flat-base,"}),
                     _row("FIVE", **{**CUP, **GROWTH, **NEAR, "base_matches": ",cup-with-handle,vcp,flat-base,", "rs_rank": 95}),
                     _row("FOURTOO", **{**CUP, **GROWTH, "base_matches": ",cup-with-handle,vcp,flat-base,", "rs_rank": 88})])
    on_lists.forget()
    got = query.run_scan(dict(spec))
    assert [(r["ticker"], r["on_lists"]) for r in got["rows"]] == [("FIVE", 5), ("FOURTOO", 4), ("FOUR", 4)], "then the strongest"
    assert got["total"] == 3


def test_the_number_can_be_shown_and_sorted_by_on_any_list():
    order, got = _scan([], sort={"key": "on_lists", "dir": "desc"}, columns=["price"])
    assert order[:3] == ["THREE", "TWO", "ONE"] and [r["on_lists"] for r in got["rows"]] == [3, 2, 1, 0, 0]
    order, got = _scan([], sort={"key": "rs_rank", "dir": "desc", "then": {"key": "on_lists", "dir": "desc"}}, columns=["price"])
    assert order == ["TWO", "FUND", "THREE", "ONE", "NONE"], "the equally strong in the order of their lists"
    order, got = _scan([MINE], columns=["price", "on_lists"])
    assert [(r["ticker"], r["on_lists"]) for r in got["rows"]] == [("THREE", 3), ("TWO", 2)]
    order, got = _scan([MINE], columns=["price"], also=["on_lists"])
    assert [r["on_lists"] for r in got["rows"]] == [3, 2]
    assert "on_lists" not in _scan([MINE], columns=["price"])[1]["rows"][0], "nothing is joined for a list that does not show it"
    rows = query.rows_for(["THREE", "NONE"], ["price", "on_lists"])
    assert {t: r["row"]["on_lists"] for t, r in rows.items()} == {"THREE": 3, "NONE": 0}


def test_a_list_with_no_columns_named_has_the_number_too():
    got = query.run_scan({"filters": [MINE], "sort": {"key": "on_lists", "dir": "desc"}})
    assert [(r["ticker"], r["on_lists"], r["rs_rank"]) for r in got["rows"]] == [("THREE", 3, 85), ("TWO", 2, 95)]


def test_it_goes_together_with_every_other_kind_of_rule():
    pattern = {"key": "base_structure", "op": "contains", "value": ",vcp,"}
    order, got = _scan([MINE, pattern], columns=["price", "on_lists", "base_pivot_px"])
    assert order == ["THREE"] and got["rows"][0]["on_lists"] == 3, "the one-pattern screen's own buy point changes no other list"
    assert _scan([MINE], logic={"any": [{"key": "rs_rank", "op": "gte", "min": 90}]})[0] == ["TWO"]
    assert _scan([MINE], rank={"criteria": [{"key": "rs_rank"}], "top_n": 1}, columns=["price", "on_lists"])[0] == ["TWO"]
    got = query.coverage_for({"filters": [MINE]})
    assert (got["evaluated"], got["not_computable"], got["missing_keys"]) == (5, 0, {}), "no list is an answer, not a blank"


def test_a_group_and_a_past_day_refuse_it_in_words(monkeypatch):
    with pytest.raises(ValueError):
        _scan([], logic={"any": [MINE]})
    said = asof_scan.refusals({"filters": [MINE]}, {"price"})
    assert [(r["label"], r["reason"]) for r in said] == [("On ready-made lists", "is known for today only")]


def test_a_screen_without_it_is_the_statement_it_always_was():
    with sdb.connect() as conn:
        ov = query._overlay(conn, None)
        plain = query.build_scan_sql({"filters": [{"key": "price", "op": "gte", "min": 1}]}, ov, conn=conn)
        asked = query.build_scan_sql({"filters": [], "sort": {"key": "on_lists"}}, ov, conn=conn)
        assert "json_each" not in plain["sql"] and "ol_n" not in plain["sql"]
        assert plain["describe_params"] == [*ov.join_params, 1]
        assert "json_each" in asked["sql"] and ov.lists is None, "the shared overlay is never changed"


# ── one answer, kept while the data has not moved ───────────────────────────

def test_the_lists_are_read_the_same_way_whatever_the_screen_that_asks_adds():
    """One answer serves every member: the read carries nothing of the screen that happened to ask first."""
    def read(overlay):
        on_lists.forget()
        said = []
        with sdb.connect() as conn:
            conn.set_trace_callback(said.append)
            got = on_lists.now(conn, overlay)
        return got, [s for s in said if "FILTER (WHERE" in s]
    with sdb.connect() as conn:
        plain = query._overlay(conn, None)
    busy = plain.with_own_pivot("flat-base")
    busy.lists, busy.groups = '{"ONE":9}', ["[]", "[]"]
    busy.pm_on, busy.pm_params = True, ["{}"]
    alone = read(plain)
    assert len(alone[1]) == 1 and len(alone[0]["on"]) == 3, "one read answers for every list"
    assert read(busy) == alone
    assert busy.pm_on and busy.lists and busy.own_pivot, "the screen that asked keeps its own"


def test_the_answer_is_worked_out_once_until_the_data_moves(monkeypatch):
    worked, real = [], on_lists._work_out
    monkeypatch.setattr(on_lists, "_work_out", lambda *a: worked.append(1) or real(*a))
    _scan([MINE]); _scan([MINE], sort={"key": "on_lists"}); on_lists.answer()
    assert len(worked) == 1
    sdb.upsert_rows([_row("NEW", **{**CUP, **GROWTH})])
    assert _scan([MINE])[0] == ["NEW", "THREE", "TWO"], "a rebuilt table is a new question"
    assert len(worked) == 2


def test_an_answer_is_never_more_than_a_minute_old(monkeypatch):
    """Which lists there are and which stocks were bought out can change while the table stands still."""
    worked, real, clock = [], on_lists._work_out, [1000.0]
    monkeypatch.setattr(on_lists, "_work_out", lambda *a: worked.append(1) or real(*a))
    monkeypatch.setattr(worked_out, "time", types.SimpleNamespace(monotonic=lambda: clock[0]))
    on_lists.answer()
    clock[0] += 59
    on_lists.answer()
    assert len(worked) == 1
    clock[0] += 2
    on_lists.answer()
    assert len(worked) == 2


def test_many_ask_at_once_and_one_works_it_out(monkeypatch):
    import threading
    worked, real, start = [], on_lists._work_out, threading.Barrier(6)

    def slow(*a):
        worked.append(1)
        threading.Event().wait(0.15)
        return real(*a)
    monkeypatch.setattr(on_lists, "_work_out", slow)
    got = []

    def ask():
        start.wait()
        got.append(len(on_lists.answer()["on"]))
    threads = [threading.Thread(target=ask) for _ in range(6)]
    [t.start() for t in threads]; [t.join() for t in threads]
    assert got == [3] * 6 and len(worked) == 1


# ── what the page and the agent are told ────────────────────────────────────

def test_the_page_is_offered_the_filter_and_the_agents_field_list_is_not():
    offered = [f for f in filters.meta()["filters"] if f["key"] == "on_lists"]
    assert len(offered) == 1 and offered[0]["type"] == "range" and offered[0]["agent_omit"] is True
    assert [p["min"] for p in offered[0]["presets"][1:]] == [2, 3, 4, 5, 6]
    assert "on_lists" not in {f["key"] for f in filters.field_catalog()}
    assert "on_lists" not in {f["key"] for f in filters.meta()["comparable_fields"]}
    said = filters.wording({"filters": [MINE], "sort": {"key": "on_lists"}})
    assert [(w["key"], w["label"]) for w in said] == [("on_lists", "On ready-made lists")]


def test_the_analysis_widgets_can_measure_it():
    from api.services.screener import analysis
    most, points, by = analysis.run_batch([
        {"kind": "number", "field": "on_lists", "stat": "max"}, {"kind": "points", "fields": ["rs_rank", "on_lists"], "largest": "on_lists"},
        {"kind": "groups", "by": "on_lists"}])
    assert most["value"] == 3 and most["blank"] == 0
    assert not isinstance(points, Exception), points
    assert isinstance(by, ValueError), "it is a number, so nothing is grouped by it"


def test_the_agent_can_open_it_and_say_why_a_stock_is_on_it():
    from api.services.uct_agent.scan import explain, spec as scan_spec
    spec = {"filters": [MINE], "sort": {"key": "on_lists", "dir": "desc"}}
    assert scan_spec.validate(spec)["filters"] == [MINE]
    for sym, verdict in (("TWO", "in"), ("ONE", "out")):
        said = explain.explain({"symbol": sym, "spec": spec}, {"user_id": None})
        said = said.get("data") or said
        assert said["verdict"] == verdict, (sym, said)
        assert [c["label"] for c in said["conditions"]] == ["On ready-made lists"]


# ── where a scan goes besides the page ──────────────────────────────────────

def test_a_board_shared_with_other_members_keeps_the_rule_and_the_column():
    from api.services import terminal_shared_board
    from api.services.screener import shared_boards
    assert shared_boards._columns(["price", "on_lists", "no_such_column"]) == ["price", "on_lists"]
    assert shared_boards._field("range")("on_lists") == "on_lists" and shared_boards._field("bool")("on_lists") is shared_boards._LEFT_OUT
    table = {"filters": [MINE], "columns": ["ticker", "on_lists"], "sort": {"key": "on_lists", "dir": "desc"}}
    assert terminal_shared_board._table(table) == table


def test_the_nightly_record_takes_its_stocks_so_new_today_can_be_said(monkeypatch):
    from api.services.screener import membership
    several = saved_screens.several_lists()["spec"]
    want = {**several, "filters": [MINE]}
    monkeypatch.setattr(saved_screens, "starters_to_record", lambda: [{"spec": want}])
    monkeypatch.setattr(saved_screens, "all_specs", lambda: [])
    monkeypatch.setattr(membership, "_build_identity", lambda: (DAY, DAY))
    assert membership.record_all()["recorded"] == 1
    sdb.upsert_rows([_row("TWO"), _row("NEW", **{**CUP, **NEAR, "base_matches": ",cup-with-handle,"})])
    monkeypatch.setattr(membership, "_build_identity", lambda: ("2026-12-28", "2026-12-28"))
    assert membership.record_all()["recorded"] == 1
    got = membership.diff(want)
    assert (got["state"], got["entered"], got["exited"]) == ("ok", ["NEW"], ["TWO"])


def test_the_scan_is_in_the_menu_with_the_columns_a_trader_needs_beside_it():
    s = next(x for x in saved_screens.starters() if x["id"] == on_lists.SCREEN_ID)
    assert s["group"] == "Momentum leaders" and s["spec"]["sort"]["key"] == "on_lists"
    assert {"base_render", "base_pivot_px", "base_pivot_dist_pct", "rs_rank"} <= set(filters.VIEWS[s["spec"]["view"]]["columns"])
