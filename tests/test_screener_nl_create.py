"""One sentence -> a plan for a Screener board (`nl_create`). Recorded replies only: what is tested is that nothing the
model says reaches the page unless the engine can run it, and that what it could not see is not lost."""
from __future__ import annotations

from datetime import date

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import screener_nl as rx
from api.services import daily_counters
from api.services.screener import grammar, logic, nl_compile, nl_create as nc, own_rules, own_run

EMPTY = {"kind": "screen", "from_open": False, "name": "", "criteria": "", "own_rules": [], "sort_key": "", "sort_dir": "desc", "rank": [], "top_n": 0,
         "pool": "default", "tickers": [], "lists": [], "columns": [], "rows": "same", "day": "", "past_days": 0, "changes": False, "widget": "", "options": "", "fields": [], "measures": [], "board": [], "list_name": "", "more_lists": [], "screens": [], "formula": "", "notes": [], "say": ""}
WIDGETS = [{"type": "chart", "name": "Chart", "about": ""}]
OPEN = {"name": "Leaders", "filters": [{"key": "rs_rank", "op": "gte", "min": 90}, {"key": "scan", "op": "eq", "value": "mine"},
                                       {"key": "universe", "op": "eq", "value": "uct"}],
        "logic": None, "rank": None, "sort": {"key": "rs_rank", "dir": "desc"}, "columns": None}


@pytest.fixture(autouse=True)
def words(monkeypatch):
    monkeypatch.setattr(nc, "vocabulary", lambda: {
        "sector": {"Technology": "Technology", "Energy": "Energy"},
        "candle_type": {"Morning Star": ",morning-star,", "Hammer": ",hammer,"}})


def replies(*outs):
    def caller(messages):
        caller.calls.append(messages)
        return {"id": f"t{len(caller.calls)}", "input": {**EMPTY, **outs[len(caller.calls) - 1]}}
    caller.calls = []
    return caller


def plan(out, **k):
    return nc.create("x", caller=replies(out), widgets=WIDGETS, **k)


def test_a_screen_comes_back_whole_and_runnable():
    p = plan({"name": "Top tech", "criteria": 'sector in ["technology"] and rs_rank >= 80', "sort_key": "rs_rank", "pool": "uct",
              "rank": [{"key": "rs_rank", "weight": 2, "lower_is_better": False}], "top_n": 20, "columns": ["ticker", "short_ratio", "base_structure"]})
    assert p["spec"] == {
        "filters": [{"key": "sector", "op": "in", "values": ["Technology"]}, {"key": "rs_rank", "op": "gte", "min": 80},
                    {"key": "universe", "op": "eq", "value": "uct"}],
        "logic": None, "sort": {"key": "rs_rank", "dir": "desc"},
        "rank": {"criteria": [{"key": "rs_rank", "weight": 2, "ascending": False}], "top_n": 20}}
    assert p["columns"] == ["short_ratio", "base_render"]          # the symbol is always there; a list field shows in words


BY_RS = [{"key": "rs_rank", "weight": 1, "lower_is_better": False}]


def test_the_best_few_in_an_order_of_their_own():
    """The ranking picks them and the order only says how they stand. The field they were picked by is no order of its own."""
    p = plan({"name": "Top 20", "sort_key": "chg_pct_1d", "rank": BY_RS, "top_n": 20})
    assert p["spec"]["sort"] == {"key": "chg_pct_1d", "dir": "desc", "in_rank": True} and p["spec"]["rank"]["top_n"] == 20
    assert "in_rank" not in plan({"name": "Top 20", "sort_key": "rs_rank", "rank": BY_RS, "top_n": 20})["spec"]["sort"]
    assert "in_rank" not in plan({"name": "By change", "criteria": "rs_rank >= 80", "sort_key": "chg_pct_1d"})["spec"]["sort"]


def test_a_change_to_the_open_best_few_keeps_the_order_a_member_gave_them():
    rank = {"criteria": [{"key": "rs_rank", "weight": 1, "ascending": False}], "top_n": 50}
    now = {"from_open": True, "criteria": 'sector in ["Technology"]', "rank": BY_RS, "top_n": 50}
    for was, kept in (({"key": "chg_pct_1d", "dir": "asc", "in_rank": True}, True), ({"key": "chg_pct_1d", "dir": "asc"}, False)):   # the second: left over from the list before
        p = plan(now, screen={"name": "UCT 50", "filters": [], "logic": None, "rank": rank, "sort": was, "columns": None})
        assert p["spec"]["sort"] == (was if kept else None) and p["spec"]["rank"] == rank


def test_a_plan_the_engine_would_refuse_gets_one_repair_that_names_every_problem():
    c = replies({"criteria": 'sector in ["Tecnology"]', "columns": ["short_intrest"], "sort_key": "nope"}, {"criteria": 'sector in ["Technology"]'})
    nc.create("tech", caller=c)
    said = c.calls[1][-1]["content"][0]
    assert said["is_error"] and said["tool_use_id"] == "t1"
    for word in ("'Tecnology' is not a value of sector", "'Technology'", "'short_intrest' is not a column", "'nope' cannot be sorted by"):
        assert word in said["content"]


def test_a_distance_below_a_high_has_a_sign_and_the_model_is_told():
    c = replies({"criteria": "dist_52w_high_pct <= 2"}, {"criteria": "dist_52w_high_pct >= -2"})
    p = nc.create("within 2% of its high", caller=c)
    assert "never positive" in c.calls[1][-1]["content"][0]["content"] and p["spec"]["filters"] == [{"key": "dist_52w_high_pct", "op": "gte", "min": -2}]
    assert any(line.startswith("dist_52w_high_pct |") and "negative below it" in line for line in nc.tables().splitlines())
    own = {**OPEN, "filters": [{"key": "dist_52w_high_pct", "op": "lte", "max": 2}]}  # their own rule stays as they wrote it
    c = replies({"from_open": True, "criteria": "dist_52w_high_pct <= 2 and price > 5"})
    assert nc.create("above $5", screen=own, caller=c)["from_open"] and len(c.calls) == 1


def test_stocks_are_companies_as_on_the_sites_own_screens():
    from api.services.screener.saved_screens import STOCKS_ONLY
    assert 'security_type not in ["ETF"]' in nc.SYSTEM
    assert grammar.parse('security_type not in ["ETF"]') == STOCKS_ONLY


def test_two_bad_plans_are_a_sentence():
    c = replies({"criteria": 'sector in ["Tech"]'}, {"criteria": 'sector in ["Tech"]'})
    with pytest.raises(nc.CompileError, match="could not be turned into"):
        nc.create("tech", caller=c)
    assert len(c.calls) == 2


@pytest.mark.parametrize("bad, why", [
    ({}, "at least one rule"), ({"kind": "widget", "widget": "toaster"}, "not one of the WIDGETS"), ({"kind": "columns"}, "are all empty"),
    ({"kind": "formula"}, "formula is empty"), ({"kind": "poem"}, "kind must be"), ({"criteria": "price > 5%"}, "criteria:"),
    ({"rank": [{"key": "sector", "weight": 1, "lower_is_better": False}]}, "rank:"),
    ({"kind": "widget", "widget": "chart", "fields": ["zzz"]}, "is not a field")])
def test_every_part_is_checked(bad, why):
    assert any(why in p for p in nc.check({**EMPTY, **bad}, screen=None, widgets=WIDGETS)[1])


def test_changing_the_open_screen_keeps_what_the_model_could_not_see():
    c = replies({"from_open": True, "criteria": 'rs_rank >= 90 and sector in ["Technology"]'})
    p = nc.create("only tech", screen=OPEN, caller=c)
    asked = c.calls[0][0]["content"]
    assert '"criteria": "rs_rank >= 90"' in asked and "parts you cannot see" in asked and "mine" not in asked
    assert [f["key"] for f in p["spec"]["filters"]] == ["rs_rank", "sector", "universe", "scan"]
    assert p["spec"]["sort"] == OPEN["sort"] and p["kept"] and p["from_open"]


def test_a_fresh_screen_takes_nothing_from_the_open_one():
    p = nc.create("energy", screen=OPEN, caller=replies({"criteria": 'sector in ["Energy"]'}))
    assert [f["key"] for f in p["spec"]["filters"]] == ["sector"] and p["spec"]["sort"] is None and not p["kept"]


def test_grouped_rules_the_language_cannot_say_are_kept_too():
    sums = {"any": [{"key": "arith", "op": "gt", "lhs": {"f": "price"}, "rhs": {"n": 1}}, {"key": "rs_rank", "op": "gte", "min": 1}]}
    p = nc.create("x", screen={**OPEN, "logic": sums}, caller=replies({"from_open": True, "criteria": "price > 5 or price < 1"}))
    assert p["spec"]["logic"] == {"all": [sums, grammar.parse("price > 5 or price < 1")]}
    assert [r["text"] for r in p["rules"]] == ["Your own calculation or scan, as it was", "Any of the following:"]


# ── a widget's numbers, and screens by name ──

def widget(**k):
    return {**EMPTY, "kind": "widget", "widget": "chart", **k}


def test_a_widget_says_what_it_works_out():
    said = [{"stat": "median", "field": "rs_rank"}, {"stat": "share", "field": "above_50sma"}, {"stat": "count", "field": "price"}]
    p, bad = nc.check(widget(fields=["sector"], measures=said), screen=None, widgets=WIDGETS)
    assert bad == [] and p["fields"] == ["sector"]
    assert p["measures"] == [*said[:2], {"stat": "count", "field": None}]              # a count is of nothing
    assert "spec" not in p                                                              # nothing said about stocks: the list in use
    assert len(nc.check(widget(measures=said * 4), screen=None, widgets=WIDGETS)[0]["measures"]) == nc.MAX_MEASURES


@pytest.mark.parametrize("measure, why", [
    ({"stat": "avg", "field": "sector"}, "avg of sector: sector is not a number"),
    ({"stat": "median", "field": "above_50sma"}, "above_50sma is not a number"),
    ({"stat": "share", "field": "rs_rank"}, "rs_rank is not a yes/no field"),
    ({"stat": "avg", "field": "rs_rnk"}, "'rs_rank'"),
    ({"stat": "mode", "field": "rs_rank"}, "'mode' is not a stat")])
def test_a_number_that_cannot_be_worked_out_is_named(measure, why):
    assert any(why in p for p in nc.check(widget(measures=[measure]), screen=None, widgets=WIDGETS)[1])


def test_the_page_can_draw_every_statistic_the_planner_knows():
    from api.services.screener import analysis
    assert set(nc.STATS) - {"count"} <= set(analysis.STATS)


SCREENS = ["Gap Movers", "UCT 50", "My \"best\" list"]


def test_a_screen_is_named_in_the_page_s_own_spelling_and_only_what_is_added_is_said():
    c = replies({"screens": ["gap movers"], "from_open": True, "criteria": 'sector in ["Technology"]'})
    p = nc.create("gap movers but only tech", screen=OPEN, screens=SCREENS, caller=c)
    asked = c.calls[0][0]["content"]
    assert "SCREENS (names)\nGap Movers\nUCT 50" in asked and asked.index("SCREENS") < asked.index("REQUEST")
    assert p["screens"] == ["Gap Movers"]
    assert [f["key"] for f in p["spec"]["filters"]] == ["sector"]                      # nothing of the open screen comes along
    assert not p["from_open"] and not p["kept"] and p["spec"]["sort"] is None


def test_a_name_alone_is_a_whole_plan_and_a_wrong_one_is_sent_back_with_the_nearest():
    c = replies({"screens": ["Gap Mover"]}, {"screens": ["Gap Movers"]})
    p = nc.create("open gap movers", screens=SCREENS, caller=c)
    assert "'Gap Mover' is not one of the SCREENS" in c.calls[1][-1]["content"][0]["content"] and "'Gap Movers'" in c.calls[1][-1]["content"][0]["content"]
    assert p["screens"] == ["Gap Movers"] and p["spec"]["filters"] == []


def test_two_screens_at_most_and_each_one_once():
    p, bad = nc.check(widget(screens=["uct 50", "UCT 50", "Gap Movers", 'My "best" list']), screen=None, widgets=WIDGETS, screens=SCREENS)
    assert bad == [] and p["screens"] == ["UCT 50", "Gap Movers"]


def test_a_page_that_sends_no_names_has_none_to_name():
    c = replies({"criteria": "price > 5"})
    assert nc.create("x", caller=c)["screens"] == [] and "SCREENS (names)" not in c.calls[0][0]["content"]
    assert any("not one of the SCREENS" in p for p in nc.check({**EMPTY, "screens": ["Gap Movers"]}, screen=None, widgets=[])[1])


def test_a_pattern_is_stored_as_the_engine_stores_it_and_read_as_a_name():
    assert plan({"criteria": 'candle_type in ["hammer"]'})["spec"]["filters"] == [{"key": "candle_type", "op": "in", "values": [",hammer,"]}]
    either = plan({"criteria": 'candle_type in ["hammer"] or price > 5'})["rules"][0]
    assert "hammer" in either["sub"][0] and ",hammer," not in either["sub"][0]


def test_the_rules_come_one_by_one_in_the_screen_s_own_order():
    p = plan({"criteria": 'price > 5 and (rs_rank >= 90 or (rs_rank >= 80 and sector in ["Energy"])) and not (price > 900)'})
    kinds = [next(iter(n)) for n in p["spec"]["logic"]["all"]]
    assert kinds == ["key", "any", "not"]                           # what the page takes out by its place in this list
    assert [r["text"].split(":")[0] for r in p["rules"]] == ["Price is above 5" if "Price is above 5" in p["rules"][0]["text"] else p["rules"][0]["text"], "Any of the following", "NOT"]
    assert len(p["rules"][1]["sub"]) == 4 and p["rules"][1]["sub"][2].startswith("\u2003")
    assert plan({"criteria": "price > 5"})["rules"] == []           # plain filters: the page has its own words for those


def test_a_table_only_when_it_was_asked_for_and_there_is_something_to_show():
    assert plan({"criteria": "price > 5", "columns": ["short_ratio"], "rows": "table"})["rows"] == "table"
    assert plan({"criteria": "price > 5", "columns": ["short_ratio"]})["rows"] is None
    assert plan({"criteria": "price > 5", "rows": "table"})["rows"] is None
    assert [plan({"criteria": "price > 5", "rows": r})["rows"] for r in ("charts", "list", "same")] == ["charts", "list", None]


@pytest.fixture
def dec_23(monkeypatch):
    monkeypatch.setattr(nc, "_today", lambda: date(2026, 12, 23))


def test_the_list_as_it_is_can_be_shown_another_way(dec_23):
    assert plan({"kind": "columns", "rows": "charts"}, screen=OPEN)["rows"] == "charts"
    assert plan({"kind": "columns", "day": "2026-12-01"}, screen=OPEN) == {"kind": "columns", "name": "", "notes": [], "columns": [], "rows": None, "day": "2026-12-01"}
    c = replies({"kind": "columns"}, {"kind": "columns", "rows": "charts"})
    nc.create("x", caller=c, screen=OPEN)
    assert "all empty" in c.calls[1][-1]["content"][0]["content"]


def test_a_day_is_a_past_one_that_can_be_looked_up(dec_23):
    assert plan({"criteria": "price > 5", "day": "2026-12-01"})["day"] == "2026-12-01"
    assert plan({"criteria": "price > 5", "day": "2026-12-23"})["day"] is None      # today's list is the plain one
    for bad, words in (("2026-12-24", "must be a past day"), ("1999-01-04", "must be a past day, from 2006"), ("last Friday", "not a date like")):
        c = replies({"criteria": "price > 5", "day": bad}, {"criteria": "price > 5"})
        nc.create("x", caller=c)
        assert words in c.calls[1][-1]["content"][0]["content"], bad


def test_the_model_is_told_what_today_is(dec_23):
    c = replies({"criteria": "price > 5"})
    nc.create("what was new last Friday", caller=c)
    assert "TODAY\nWednesday, 2026-12-23\n" in c.calls[0][0]["content"]


def test_a_widget_about_past_days_says_how_far_back(dec_23):
    p = plan({"kind": "widget", "widget": "chart", "past_days": 126, "changes": True, "day": "2026-12-01"})
    assert (p["past_days"], p["changes"], p["day"]) == (126, True, None)            # one day is for a list, never for a widget
    assert plan({"kind": "widget", "widget": "chart", "past_days": -5})["past_days"] == 0


def test_a_list_is_the_members_own_or_a_sentence(monkeypatch):
    from api.services.screener import list_universe
    monkeypatch.setattr(list_universe, "available", lambda uid: [{"value": "wl:7", "label": "Swing Ideas (12)"}] if uid == "me" else [])
    assert plan({"lists": ["Swing Ideas"]}, user_id="me")["spec"]["filters"] == [{"key": "list", "op": "in", "value": "wl:7"}]
    with pytest.raises(nc.CompileError, match='no single list called "Swing Ideas"'):
        plan({"lists": ["Swing Ideas"]}, user_id="someone else")
    assert plan({"lists": ["Swing Ideas"]}, user_id="me")["lists"] == ["Swing Ideas"]


@pytest.mark.parametrize("text", [
    "price > 10", "price between 5 and 20", 'sector not in ["Energy"]', "gross_margin > op_margin", 'candle_type in ["Hammer"]',
    'sector in ["Energy"] and (price > 5 or rs_rank >= 90)', "not (price > 5)", "rs_rank < 0.5"])
def test_a_screen_written_out_reads_back_as_the_same_screen(text):
    tree = nc.settle_values(grammar.parse(text), [])
    assert nc.settle_values(grammar.parse(nc.write(tree)), []) == tree


def test_the_prompt_holds_every_field_and_the_data_s_values():
    from api.services.screener import filters
    said = nc._system()[0]["text"]
    for f in filters.field_catalog():
        assert f.get("agent_omit") or f"\n{f['key']} | " in said
    for f in filters.worked_out().values():                       # their labels alone do not say what they are
        assert f"\n{f['key']} | {f['label']} | " in said and f["description"] in said
    assert "sector: Technology; Energy" in said


def test_every_field_has_a_column_and_the_page_shows_it_the_same_way():
    import re
    from pathlib import Path
    from api.services.screener import filters
    assert [k for k in (*filters.FILTERS, *filters.worked_out()) if nc._column(k) is None and k not in filters.RETIRED] == []
    page = (Path(__file__).resolve().parents[1] / "app/src/pages/screener/focus/tableColumns.js").read_text(encoding="utf-8")
    line = re.search(r"const SHOWN_AS = \{(.*)\}", page).group(1)
    assert dict(re.findall(r"(\w+): '(\w+)'", line)) == nc.SHOWN_AS


def test_the_tool_is_sent_strict():
    from api.services import door_call_shape
    assert door_call_shape.strict_schema(nc._TOOL["input_schema"])


# ── the route ─────────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def client(monkeypatch):
    from api.middleware.auth_middleware import get_current_user_with_plan
    daily_counters.clear()
    monkeypatch.setattr(nl_compile, "_et_day", lambda: "2026-12-22")
    monkeypatch.setattr(rx, "is_paid_user", lambda u: u["plan"] == "pro")
    for flag in (nl_compile.FLAG, logic.FLAG, "SCREENER_WORKSPACE_ENABLED"):
        monkeypatch.setenv(flag, "1")
    app = FastAPI()
    app.include_router(rx.router)
    web = TestClient(app)
    web.user = {"id": "u1", "plan": "pro"}
    app.dependency_overrides[get_current_user_with_plan] = lambda: web.user
    return web


def used():
    return int(daily_counters.value("2026-12-22", nl_compile.SCOPE, "u1"))


def test_the_route_answers_the_plan_and_spends_one_of_the_day(client, monkeypatch):
    seen = {}
    monkeypatch.setattr(nc, "create", lambda text, **k: seen.update(text=text, **k) or {"kind": "screen"})
    r = client.post("/api/screener/create", json={"text": "hi", "screen": {"name": "L", "filters": []}, "widgets": WIDGETS, "screens": ["UCT 50"]})
    assert r.status_code == 200 and r.json() == {"kind": "screen"} and used() == 1
    assert seen["user_id"] == "u1" and seen["screen"]["name"] == "L" and seen["widgets"] == WIDGETS and seen["screens"] == ["UCT 50"]


def test_the_options_widget_of_the_plan_on_show_goes_along(client, monkeypatch):
    seen = {}
    monkeypatch.setattr(nc, "create", lambda text, **k: seen.update(k) or {"kind": "widget"})
    shown = {"widget": "screenOptList", "options": {"rules": {"type": "call"}}, "stock": "NVDA"}
    assert client.post("/api/screener/create", json={"text": "only puts", "widget": shown, "board": {"name": "B", "widgets": [shown]}}).status_code == 200
    assert {k: seen["widget"][k] for k in shown} == shown and seen["board"]["widgets"][0]["options"] == shown["options"]


def test_a_failure_gives_the_day_back(client, monkeypatch):
    def fail(*a, **k):
        raise nc.CompileError("Say what you want to see.")
    monkeypatch.setattr(nc, "create", fail)
    r = client.post("/api/screener/create", json={"text": ""})
    assert (r.status_code, r.json()["detail"], used()) == (400, "Say what you want to see.", 0)


@pytest.mark.parametrize("flag", [nl_compile.FLAG, logic.FLAG, "SCREENER_WORKSPACE_ENABLED"])
def test_it_is_not_there_unless_all_of_it_is_on(client, monkeypatch, flag):
    monkeypatch.delenv(flag)
    assert client.post("/api/screener/create", json={"text": "x"}).status_code == 404


def test_while_the_boards_are_an_admins_preview_so_is_the_door(client, monkeypatch):
    monkeypatch.setattr(nc, "create", lambda text, **k: {"kind": "screen"})
    monkeypatch.setenv("SCREENER_WORKSPACE_ENABLED", "admin")
    assert client.post("/api/screener/create", json={"text": "x"}).status_code == 404
    client.user = {"id": "u1", "plan": "pro", "role": "admin"}
    assert client.post("/api/screener/create", json={"text": "x"}).status_code == 200


def test_it_is_for_paid_members(client):
    client.user = {"id": "u1", "plan": "free"}
    assert client.post("/api/screener/create", json={"text": "x"}).status_code == 402


def test_the_model_follows_the_call_shape_s_kill_switch(monkeypatch):
    from api.services import door_call_shape, forced_tool_choice
    monkeypatch.delenv("SCREENER_CREATE_MODEL", raising=False)
    for shape in (door_call_shape.SHAPE_AUTO, door_call_shape.SHAPE_FORCED):
        monkeypatch.setenv(door_call_shape.SHAPE_ENV, shape)
        assert forced_tool_choice.rejects(nc.model()) == (shape == door_call_shape.SHAPE_AUTO)


# ── a whole board from one sentence ──

OFFERED = [{"type": t, "name": t, "about": ""} for t in ("screenResults", "chart", "news", "screenHeat", "screenGroups")]


def on_board(widget, **k):
    return {"widget": widget, "fields": [], "measures": [], "past_days": 0, "changes": False, "options": "", "of_list": 1, **k}


def a_list(**k):
    return {"name": "", "screen": "", "criteria": "", "sort_key": "", "sort_dir": "desc", "top_n": 0, **k}


def boarded(*outs, **k):
    return nc.create("x", caller=replies(*outs), widgets=OFFERED, boards=True, **k)


def test_a_board_is_its_list_and_the_widgets_about_it():
    p = boarded({"kind": "board", "name": "Energy", "list_name": '"Oil and gas"', "criteria": 'sector in ["energy"]', "sort_key": "rs_rank",
                 "board": [on_board("screenResults"), on_board("screenHeat", fields=["industry", "market_cap", "chg_pct_1d"]), on_board("chart")]})
    assert p["kind"] == "board" and (p["name"], p["list_name"]) == ("Energy", "Oil and gas") and p["more"] == [] and not p["from_open"]
    assert p["spec"]["filters"] == [{"key": "sector", "op": "in", "values": ["Energy"]}]
    assert [(w["widget"], w["fields"], w["of_list"]) for w in p["board"]] == [
        ("screenResults", [], 1), ("screenHeat", ["industry", "market_cap", "chg_pct_1d"], 1), ("chart", [], 1)]


def test_a_second_list_is_checked_like_the_first_and_can_be_a_screen_by_name():
    out = {"kind": "board", "criteria": 'sector in ["Energy"]', "board": [on_board("screenResults"), on_board("screenResults", of_list=2), on_board("screenResults", of_list=3)],
           "more_lists": [a_list(name="Tech", criteria='sector in ["Technology"]', sort_key="rs_rank", top_n=20), a_list(screen="gap movers")]}
    p = boarded(out, screens=["Gap movers"])
    tech, gaps = p["more"]
    assert tech["name"] == "Tech" and tech["spec"]["rank"] == {"criteria": [{"key": "rs_rank", "weight": 1, "ascending": False}], "top_n": 20}
    assert gaps["screens"] == ["Gap movers"]
    assert [w["of_list"] for w in p["board"]] == [1, 2, 3]
    low = boarded({"kind": "board", "board": [on_board("chart")], "more_lists": [a_list(name="Cheap", sort_key="price", sort_dir="asc", top_n=5)]})["more"][0]
    assert low["spec"]["rank"]["criteria"][0]["ascending"] is True


def test_lists_side_by_side_search_the_same_stocks():
    pool = {"key": "universe", "op": "eq", "value": "uct"}
    more = [a_list(name="Tech", criteria='sector in ["Technology"]'), a_list(screen="Gap movers")]
    out = {"kind": "board", "criteria": 'sector in ["Energy"]', "board": [on_board("chart")], "more_lists": more}
    tech, gaps = boarded({**out, "pool": "uct"}, screens=["Gap movers"])["more"]
    assert pool in tech["spec"]["filters"] and pool not in (gaps.get("spec") or {}).get("filters", [])   # a screen by name is as it was made
    assert pool in boarded({**out, "from_open": True, "criteria": ""}, screen=OPEN, screens=["Gap movers"])["more"][0]["spec"]["filters"]
    assert pool not in boarded(out, screen=OPEN, screens=["Gap movers"])["more"][0]["spec"]["filters"]


@pytest.mark.parametrize("bad, why", [
    ({"board": []}, "board is empty"),
    ({"board": [on_board("toaster")]}, "'toaster' is not one of the WIDGETS"),
    ({"board": [on_board("screenHeat", fields=["zzz"])]}, "'zzz' is not a field"),
    ({"board": [on_board("screenGroups", measures=[{"stat": "avg", "field": "sector"}])]}, "avg of sector"),
    ({"board": [on_board("chart", of_list=2)]}, "about list 2, and the board has 1"),
    ({"board": [on_board("chart")], "more_lists": [a_list(criteria='sector in ["Tecnology"]')]}, "list 2: 'Tecnology' is not a value of sector"),
    ({"board": [on_board("chart")], "more_lists": [a_list(name="Nothing in it")]}, "list 2: a screen needs at least one rule")])
def test_every_part_of_a_board_is_checked(bad, why):
    assert any(why in p for p in nc.check({**EMPTY, "kind": "board", **bad}, screen=None, widgets=OFFERED, boards=True)[1])


def test_a_page_that_cannot_make_a_board_is_never_sent_one():
    c = replies({"kind": "board", "board": [on_board("chart")]}, {"kind": "widget", "widget": "chart"})
    p = nc.create("x", caller=c, widgets=OFFERED)
    assert p["kind"] == "widget" and "cannot be made on this page" in c.calls[1][-1]["content"][0]["content"]


def test_a_board_about_no_stocks_has_no_list():
    p = boarded({"kind": "board", "name": "News desk", "board": [on_board("news"), on_board("chart")]})
    assert "spec" not in p and len(p["board"]) == 2


def test_the_board_on_show_is_said_in_the_models_words_and_its_list_can_stay():
    shown = {"name": "Mine", "widgets": [on_board("chart")], "more": [{"name": "Tech", "filters": [{"key": "sector", "op": "in", "values": ["Technology"]}],
             "logic": None, "sort": None, "rank": {"criteria": [{"key": "rs_rank", "weight": 1, "ascending": True}], "top_n": 5}}]}
    c = replies({"kind": "board", "from_open": True, "board": [on_board("chart"), on_board("news")]})
    p = nc.create("add news", caller=c, widgets=OFFERED, boards=True, screen=OPEN, board=shown)
    asked = c.calls[0][0]["content"]
    assert "BOARD PLAN\n" in asked and '"widget": "chart"' in asked
    assert '"criteria": "sector in [\\"Technology\\"]", "own_rules": [], "sort_key": "rs_rank", "sort_dir": "asc", "top_n": 5' in asked
    assert p["from_open"] and "spec" not in p                       # said nothing about its list: that list is untouched
    c = replies({"kind": "board", "from_open": True, "criteria": "rs_rank >= 95", "board": [on_board("chart")]})
    assert nc.create("rs over 95", caller=c, widgets=OFFERED, boards=True, screen=OPEN, board=shown)["spec"]["filters"][0] == {"key": "rs_rank", "op": "gte", "min": 95}


def test_every_part_the_model_fills_is_required_at_every_level():
    schema = nc._TOOL["input_schema"]["properties"]
    for one in (schema["board"]["items"], schema["more_lists"]["items"]):
        assert one["required"] == list(one["properties"]) and one["additionalProperties"] is False
    assert set(EMPTY) == set(schema)


# ── a rule no field holds ──

UP3 = {"rule": "every(close > close[1], 3)", "name": "Three up days"}
CROSS = {"rule": "within(crossed_above(close, sma(50)), 15)", "name": "Crossed the 50-day"}


def handle(r):
    return own_rules.handle(own_rules.definition(r["rule"], r["name"]))


def test_a_rule_of_its_own_stands_beside_the_fields_as_a_scan_the_list_can_read():
    p = plan({"criteria": "price > 5", "own_rules": [UP3]}, own=True)
    price, scan = p["spec"]["filters"]
    assert price["key"] == "price" and scan == {"key": "scan", "op": "in", "value": handle(UP3), "label": "Three up days", "own": [
        {"handle": handle(UP3), "name": "Three up days", "rule": UP3["rule"], "lines": own_rules.say(own_rules.read(UP3["rule"]))}]}
    assert p["kind"] == "screen" and not p["kept"]


def test_two_of_them_are_one_filter_that_wants_both():
    """The page's editor holds one filter for each key, and a list of scans must all hold."""
    [scan] = plan({"own_rules": [UP3, CROSS, dict(UP3)]}, own=True)["spec"]["filters"]
    assert scan["value"] == [handle(UP3), handle(CROSS)] and scan["label"] == "Three up days and Crossed the 50-day"


def test_a_rule_the_language_does_not_have_goes_back_with_the_reason():
    c = replies({"own_rules": [UP3, {"rule": "zigzag(close, 5) > 0", "name": "Zigzag"}]}, {"own_rules": [UP3]})
    p = nc.create("x", caller=c, own=True)
    assert "own_rules 2: " in c.calls[1][-1]["content"][0]["content"] and "zigzag" in c.calls[1][-1]["content"][0]["content"]
    assert p["spec"]["filters"][0]["value"] == handle(UP3)
    c = replies({"own_rules": [UP3] * 4}, {"own_rules": [UP3]})
    nc.create("x", caller=c, own=True)
    assert "at most 3 own_rules" in c.calls[1][-1]["content"][0]["content"]


def test_a_page_that_cannot_run_one_gets_the_formula_as_before():
    c = replies({"own_rules": [UP3]}, {"kind": "formula", "formula": "Three up days in a row"})
    assert nc.create("x", caller=c)["kind"] == "formula"
    assert "OWN RULES ARE OFF" in c.calls[0][0]["content"] and "kind formula" in c.calls[1][-1]["content"][0]["content"]
    c = replies({"own_rules": [UP3]})
    nc.create("x", caller=c, own=True)
    assert "OWN RULES ARE OFF" not in c.calls[0][0]["content"]


def test_a_change_to_a_list_with_its_own_rule_is_told_the_rule_and_can_drop_it():
    scan = {"key": "scan", "op": "in", "value": [handle(UP3), "saved"], "label": "Three up days", "own": [{**UP3, "handle": handle(UP3), "lines": []}]}
    shown = {**OPEN, "filters": [{"key": "rs_rank", "op": "gte", "min": 90}, scan]}
    c = replies({"from_open": True, "criteria": "rs_rank >= 90 and price > 5", "own_rules": [UP3]})
    p = nc.create("above $5", caller=c, screen=shown, own=True)
    assert '"own_rules": [{"rule": "every(close > close[1], 3)", "name": "Three up days"}]' in c.calls[0][0]["content"]
    [mine] = [f for f in p["spec"]["filters"] if f["key"] == "scan"]
    assert mine["value"] == [handle(UP3), "saved"] and p["kept"]                      # the saved scan it cannot see stays
    [left] = [f for f in plan({"from_open": True, "criteria": "rs_rank >= 90"}, screen=shown, own=True)["spec"]["filters"] if f["key"] == "scan"]
    assert left["value"] == "saved" and "own" not in left


def test_a_boards_other_lists_have_their_own_rules_too():
    p = nc.create("x", caller=replies({"kind": "board", "criteria": "price > 5", "board": [on_board("chart")],
                                       "more_lists": [{"name": "Up", "screen": "", "criteria": "", "own_rules": [UP3], "sort_key": "", "sort_dir": "desc", "top_n": 0}]}),
                  widgets=OFFERED, boards=True, own=True)
    assert p["more"][0]["spec"]["filters"][0]["value"] == handle(UP3)
    said = nc._board_text({"name": "B", "widgets": [], "more": [p["more"][0]["spec"]]})
    assert '"own_rules": [{"rule": "every(close > close[1], 3)"' in said


def test_the_model_is_given_every_word_of_the_language():
    assert own_rules.LANGUAGE in nc._system()[0]["text"]


# ── the doors for such a rule ──

def test_running_one_says_how_it_was_read_and_how_far_it_is(client, monkeypatch):
    asked = []
    monkeypatch.setattr(own_run, "ask", lambda uid, doc: asked.append((uid, own_rules.handle(doc))) or {"handle": own_rules.handle(doc), "state": "running", "checked": 90, "of": 200, "found": 3})
    r = client.post("/api/screener/rules/run", json={"rules": [UP3, CROSS]})
    assert r.status_code == 200 and asked == [("u1", handle(UP3)), ("u1", handle(CROSS))]
    assert r.json()["rules"][0] == {"handle": handle(UP3), "state": "running", "checked": 90, "of": 200, "found": 3, "lines": own_rules.say(own_rules.read(UP3["rule"]))}


def test_a_run_that_may_not_start_waits_its_turn_or_says_why(client, monkeypatch):
    def full(uid, doc):
        if doc["meta"]["name"] == UP3["name"]:
            raise own_run.RunRefused(own_run.MEMBER_BUSY)
        return {"handle": "h", "state": "failed", "checked": 0, "of": 0, "why": own_run.DAY_CAP}
    monkeypatch.setattr(own_run, "ask", full)
    got = client.post("/api/screener/rules/run", json={"rules": [UP3, CROSS]}).json()["rules"]
    assert [(g["state"], g["why"]) for g in got] == [("waiting", own_run.MEMBER_BUSY), ("failed", own_run.DAY_CAP)]


def test_a_member_reading_too_many_stocks_at_once_is_told(client):
    with own_run.reading("u1"), own_run.reading("u1"), own_run.reading("u1"):
        r = client.post("/api/screener/rules/why", json={"rules": [UP3], "symbol": "AAA"})
    assert r.status_code == 429 and r.json()["detail"] == own_run.WHY_BUSY
    assert client.post("/api/screener/rules/why", json={"rules": [UP3], "symbol": "AAA"}).json() == {"rules": [{"day": None, "parts": []}]}


@pytest.mark.parametrize("door, more", [("run", {}), ("why", {"symbol": "AAA"}), ("keep", {})])
def test_the_doors_take_words_only_and_are_shut_with_the_switch(client, monkeypatch, door, more):
    monkeypatch.setattr(own_run, "ask", lambda uid, doc: {})
    bad = client.post(f"/api/screener/rules/{door}", json={"rules": [{"rule": "zigzag(close) > 0"}], **more})
    assert bad.status_code == 400 and "zigzag" in bad.json()["detail"]
    assert client.post(f"/api/screener/rules/{door}", json={"rules": [UP3] * 4, **more}).status_code == 422
    client.user = {"id": "u1", "plan": "free"}
    assert client.post(f"/api/screener/rules/{door}", json={"rules": [UP3], **more}).status_code == 402
    client.user = {"id": "u1", "plan": "pro"}
    monkeypatch.setenv(own_run.FLAG, "0")
    assert client.post(f"/api/screener/rules/{door}", json={"rules": [UP3], **more}).status_code == 404


def test_the_switch_and_the_page_both_have_to_say_yes(client, monkeypatch):
    seen = []
    monkeypatch.setattr(nc, "create", lambda text, **k: seen.append(k["own"]) or {"kind": "screen"})
    for said, flag in ((True, None), (False, None), (True, "0")):
        monkeypatch.setenv(own_run.FLAG, flag) if flag else monkeypatch.delenv(own_run.FLAG, raising=False)
        client.post("/api/screener/create", json={"text": "x", "own": said})
    assert seen == [True, False, False]


def test_keeping_one_puts_it_among_the_members_scans_once(client):
    from api.services import scan_definition, user_definitions
    client.user = {"id": "keeps", "plan": "pro"}
    for _ in range(2):
        assert client.post("/api/screener/rules/keep", json={"rules": [UP3]}).json() == {"rules": [{"handle": handle(UP3), "saved": True}]}
    [row] = user_definitions.list_for_user("keeps")
    assert scan_definition.def_hash(row["definition"]) == handle(UP3) and row["definition"]["meta"]["name"] == "Three up days"


def test_one_that_cannot_be_kept_says_why(client, monkeypatch):
    from api.services import user_definitions
    client.user = {"id": "full", "plan": "pro"}
    monkeypatch.setattr(user_definitions, "save", lambda *a, **k: (_ for _ in ()).throw(ValueError("You have 50 saved.")))
    assert client.post("/api/screener/rules/keep", json={"rules": [UP3]}).json()["rules"] == [{"handle": handle(UP3), "saved": False, "why": "You have 50 saved."}]
