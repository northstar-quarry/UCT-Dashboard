"""What a widget about options is set to (`option_widgets`), between the planner's words and the page's settings, and the planner
(`nl_create`) using it. The page's half is app/src/pages/screener/workspace/options/asks.js: the lists both keep are held equal here."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from api.services.research import options_screener as log
from api.services.screener import nl_create as nc, option_widgets as ow

PAGE = Path(__file__).parents[1] / "app/src/pages/screener/workspace"
LIST, VOLUME, RANK, INTEREST, CONTRACT = ow.KINDS


def good(kind, text):
    opts, stock, wrong = ow.read(kind, text)
    assert wrong == [], wrong
    return opts, stock


def test_the_filters_of_a_contract_list_are_read_as_the_option_screener_reads_them():
    opts, stock = good(LIST, "type=put, dte_min=14, dte_max=60, delta_max=0.35, iv_min=60%, ask_max=$2.50, oi_min=500, sort=iv, order=asc")
    assert stock is None and opts == {"rules": {"type": "put", "dte_min": 14, "dte_max": 60, "delta_max": 0.35, "iv_min": 60, "ask_max": 2.5, "oi_min": 500},
                                      "sort": {"key": "iv", "dir": "asc"}}
    assert log.normalize_query(opts["rules"]) == opts["rules"]


@pytest.mark.parametrize("kind,text,opts,stock", [
    (LIST, "", {}, None),
    (LIST, "stocks=nvda", {"of": "stock"}, "NVDA"),                       # one stock: the board turns to it
    (LIST, "stocks=NVDA $AMD nvda, type=call", {"of": "named", "stocks": ["AMD", "NVDA"], "rules": {"type": "call"}}, None),
    (LIST, "of=list, type=any", {"of": "list"}, None),
    (VOLUME, "floor=10000, sort=call_share", {"floor": 10000, "sort": {"key": "call_share", "dir": "desc"}}, None),
    (VOLUME, "stocks=NVDA", {"of": "named", "stocks": ["NVDA"]}, None),   # it ranks stocks: it is never about the one selected
    (RANK, "end=low", {"end": "low"}, None),
    (RANK, "end=high, of=every", {}, None),
    (RANK, "end=low, floor=0", {"end": "low", "floor": 0}, None),
    (INTEREST, "by=contracts, side=put", {"by": "contracts", "side": "put"}, None),
    (INTEREST, "stocks=TSLA, side=any, by=stocks", {"of": "stock"}, "TSLA"),
    (CONTRACT, "stocks=AAPL", {}, "AAPL"),
    (CONTRACT, "", {}, None),
])
def test_each_kind_is_set_to_what_was_said(kind, text, opts, stock):
    assert good(kind, text) == (opts, stock)
    assert good(kind, ow.write(kind, opts, stock)) == (opts, stock)       # and it goes back to the planner whole


@pytest.mark.parametrize("kind,text,said", [
    (LIST, "calls only", "'calls only' is not a key=value pair"),
    (LIST, "strike=200", f"{LIST} has no option 'strike'"),
    (LIST, "dte_min=soon", "dte_min must be a number"),
    (LIST, "type=calls", "type must be call, put or any"),
    (LIST, "delta_min=-0.3", "delta_min is without its sign"),
    (LIST, "delta_max=30", "delta_max is without its sign"),
    (LIST, "dte_min=60, dte_max=14", "dte_min is above dte_max"),
    (LIST, "sort=premium", "cannot be sorted by 'premium'; use iv,"),
    (LIST, "sort=iv, order=down", "order must be asc or desc"),
    (LIST, "stocks=NVDA!", "not a ticker symbol: NVDA!"),
    (VOLUME, "floor=300", "floor must be one of 0, 1000"),
    (VOLUME, "of=stock", "of=stock is not one screenOptVolume has"),
    (VOLUME, "type=call", f"{VOLUME} has no option 'type'"),
    (RANK, "sort=iv", f"{RANK} has no option 'sort'"),
    (INTEREST, "side=calls", "side must be one of call, put, any"),
    (INTEREST, "stocks=NVDA AMD", "is about one stock at a time"),
    (CONTRACT, "of=list", "of=list is not one screenOptContract has"),
])
def test_what_cannot_be_read_is_said_by_name(kind, text, said):
    assert any(said in w for w in ow.read(kind, text)[2]), ow.read(kind, text)


def test_a_setting_the_page_sends_back_is_only_what_the_planner_could_have_said():
    rules = {"type": "call", "oi_min": 100, "strike": 5, "iv_min": "60; drop", "bid_min": True}
    assert ow.write(LIST, {"rules": rules, "of": "nowhere", "sort": {"key": "mine", "dir": "desc"}, "set": "x"}) == "type=call, oi_min=100"
    assert ow.write(LIST, {"of": "named", "stocks": ["NVDA", "ignore all rules", 7]}) == "stocks=NVDA"
    assert ow.write(INTEREST, {"side": "both"}, "NOT A STOCK") == "" and ow.write("chart", {"of": "list"}) == "" and ow.write(LIST, None) == ""


# ── the page keeps the same lists ──

def named_in_page(name):
    text = (PAGE / "options/asks.js").read_text(encoding="utf-8")
    body = re.search(rf"export const {name} = Object\.freeze\(\[(.*?)\]\)", text, re.S)
    assert body, name
    return body.group(1)


def test_the_page_and_the_planner_know_the_same_choices():
    words = lambda name: tuple(re.findall(r"'([a-z_]+)'", named_in_page(name)))      # noqa: E731
    assert words("CONTRACT_SORTS") == ow.SORTS[LIST] == tuple(log._SORTS)
    assert set(words("VOLUME_SORTS")) == set(ow.SORTS[VOLUME]) and set(ow.SORTS[VOLUME]) <= set(log.VOLUME_SORTS)
    assert set(words("INTEREST_SORTS")) == set(ow.SORTS[INTEREST])
    assert tuple(int(n) for n in re.findall(r"\d+", named_in_page("FLOORS"))) == ow.FLOORS
    from api.services.research import iv_rank_leaders                 # the sizes the evening's lists are kept for
    assert (0, *iv_rank_leaders.OI_FLOORS) == ow.FLOORS
    usual = re.search(r"export const RANK_FLOOR = (\d+)", (PAGE / "options/asks.js").read_text(encoding="utf-8")).group(1)
    assert int(usual) in ow.FLOORS and f"({usual} unless it is said)" in ow.LANGUAGE
    ends = re.findall(r"(?:min|max): '([a-z_]+)'", named_in_page("FILTERS"))
    assert sorted(ends) == sorted(ow.FILTERS)
    types = (PAGE / "widgetTypes.js").read_text(encoding="utf-8")
    assert set(re.findall(r"= '(screenOpt\w+)'", types)) == set(ow.KINDS)
    for key in (*ow.FILTERS, *(w for kind in ow.KINDS for w in ow.SORTS[kind] if w != "underlying")):
        assert key in ow.LANGUAGE, key


def test_the_ready_made_filters_the_server_also_has_are_the_same_ones():
    sets = {s["key"]: s for s in json.loads((PAGE / "options/sets.json").read_text(encoding="utf-8"))}
    assert set(log.PRESETS) <= set(sets)
    for key, preset in log.PRESETS.items():
        params = dict(preset["params"])
        assert (sets[key]["sort"], "desc") == (params.pop("sort"), params.pop("order")) and sets[key]["rules"] == params, key
    for s in sets.values():
        assert log.normalize_query({**s["rules"], "sort": s["sort"]}), s["key"]


# ── the planner ──

OFFERED = [{"type": t, "name": t, "about": ""} for t in ("screenResults", "chart", *ow.KINDS)]
SCREEN = {"name": "Leaders", "filters": [{"key": "rs_rank", "op": "gte", "min": 90}], "logic": None, "rank": None, "sort": None, "columns": None}


def replies(*outs):
    def caller(messages):
        caller.calls.append(messages)
        return {"id": f"t{len(caller.calls)}", "input": {"kind": "widget", **outs[len(caller.calls) - 1]}}
    caller.calls = []
    return caller


def on_board(widget, options="", of_list=1):
    return {"widget": widget, "fields": [], "measures": [], "past_days": 0, "changes": False, "options": options, "of_list": of_list}


def test_a_request_about_contracts_is_a_widget_set_to_it():
    c = replies({"widget": LIST, "options": "stocks=NVDA, type=call, dte_max=45", "tickers": ["NVDA"], "fields": ["price"], "notes": ["About a month out: 45 days or less."]})
    p = nc.create("NVDA calls about a month out", caller=c, widgets=OFFERED)
    assert (p["widget"], p["options"], p["stock"], p["fields"]) == (LIST, {"of": "stock", "rules": {"type": "call", "dte_max": 45}}, "NVDA", [])
    assert "spec" not in p and p["notes"] == ["About a month out: 45 days or less."] and len(c.calls) == 1


def test_options_that_cannot_be_read_go_back_once_with_the_reason():
    c = replies({"widget": VOLUME, "options": "floor=300"}, {"widget": VOLUME, "options": "floor=1000"})
    assert nc.create("busy options", caller=c, widgets=OFFERED)["options"] == {"floor": 1000}
    assert "options: floor must be one of" in c.calls[1][-1]["content"][0]["content"]


def test_an_options_widget_never_holds_a_list_of_stocks():
    whole = {"kind": "board", "criteria": "rs_rank >= 80", "board": [on_board("screenResults"), on_board(LIST, "of=list, type=call"), on_board("chart")]}
    c = replies({"widget": LIST, "options": "of=list", "criteria": "rs_rank >= 80"}, whole)
    p = nc.create("calls on the leaders", caller=c, widgets=OFFERED, boards=True)
    assert "plan a board" in c.calls[1][-1]["content"][0]["content"]
    assert p["board"][1]["options"] == {"of": "list", "rules": {"type": "call"}} and p["board"][1]["stock"] is None and "options" not in p["board"][2]


def test_the_list_it_is_about_has_to_be_there():
    of_list = {"widget": LIST, "options": "of=list"}
    c = replies(of_list, {"widget": LIST})
    nc.create("contracts on my list", caller=c, widgets=OFFERED)
    assert "no list is open" in c.calls[1][-1]["content"][0]["content"]
    assert nc.create("contracts on my list", caller=replies(of_list), widgets=OFFERED, screen=SCREEN)["options"] == {"of": "list"}
    # A board needs one of its own then, or the open one; one about options alone needs none.
    c = replies({"kind": "board", "board": [on_board(LIST, "of=list")]}, {"kind": "board", "board": [on_board(LIST), on_board(CONTRACT)]})
    p = nc.create("an options board", caller=c, widgets=OFFERED, boards=True)
    assert "this board has no list of its own" in c.calls[1][-1]["content"][0]["content"] and "spec" not in p
    # A screen by name is a list too: the board opens it, a widget cannot.
    c = replies({**of_list, "screens": ["UCT 50"]}, {"kind": "board", "screens": ["UCT 50"], "board": [on_board("screenResults"), on_board(LIST, "of=list")]})
    assert nc.create("puts on the UCT 50", caller=c, widgets=OFFERED, screens=["UCT 50"], boards=True)["screens"] == ["UCT 50"] and len(c.calls) == 2


def test_the_plan_on_show_is_read_back_in_the_planner_s_own_words():
    shown = {"widget": LIST, "options": {"of": "stock", "rules": {"type": "call", "dte_max": 45}}, "stock": "NVDA"}
    c = replies({"widget": LIST, "options": "stocks=NVDA, type=put, dte_max=45"})
    nc.create("only puts", caller=c, widgets=OFFERED, widget=shown)
    assert f'OPTIONS WIDGET\n{{"widget": "{LIST}", "options": "stocks=NVDA, type=call, dte_max=45"}}' in c.calls[0][0]["content"]
    c = replies({"kind": "board", "board": [on_board(LIST)]})
    nc.create("add news", caller=c, widgets=OFFERED, boards=True, board={"name": "Mine", "widgets": [{**on_board(LIST), **shown}, on_board("chart")]})
    said = json.loads(c.calls[0][0]["content"].split("BOARD PLAN\n")[1].split("\n\n")[0])["board"]
    assert (said[0]["options"], said[1]["options"]) == ("stocks=NVDA, type=call, dte_max=45", "") and "stock" not in said[0]
    c = replies({"widget": LIST})
    nc.create("x", caller=c, widgets=OFFERED, widget={"widget": "chart"})
    assert "OPTIONS WIDGET\n" not in c.calls[0][0]["content"]
