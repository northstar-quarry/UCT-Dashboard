"""A Screener board as a member shares it (`api/services/screener/shared_boards.py`), and the gallery that holds it beside
the older scan-board layouts.

  * WHAT NEVER LEAVES: a screen, a filter, a part of a list, a stock, a past day, a name a member typed. Sent anyway, by a
    changed client, it is not stored and no other member is ever handed it.
  * One list in two files: the client's sharedBoard.js and this service name the same options and the same words.
  * The scan board's page, which cannot draw one of these boards, is never sent one.
"""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path

import pytest

from api.services.screener import filters, match_days, shared_boards as sb
from tests.test_screener_layout_gallery import (  # noqa: F401 -- the fixtures and the signed-in members of the gallery's own file
    A, ADMIN, B, BASE, BOARD, _fresh_limiter, app, approve, as_user, client, db_path, publish, shared, svc,
)

WORKSPACE = Path(__file__).resolve().parents[1] / "app" / "src" / "pages" / "screener"
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "screener_shared_boards.json"


def w(kind, x, y, width, height, color="A", **more):
    return {"type": kind, "x": x, "y": y, "w": width, "h": height, "color": color, **more}


def board(*widgets, place="wide"):
    return {"v": 2, "for": place, "widgets": list(widgets)}


# ── what leaves, and what never does ──

SECRET = "SECRET"


def test_nothing_that_names_a_screen_a_stock_a_day_or_typed_words_is_stored():
    private = {
        "spec": {"filters": [{"key": SECRET, "op": "gte", "min": 1}]}, "screen": {"id": SECRET, "name": SECRET}, "part": {"text": SECRET, "filters": []},
        "asOf": SECRET, "sym": SECRET, "symbol": SECRET, "of": {"id": SECRET}, "with": {"name": SECRET}, "settings": {"note": SECRET, "fontSize": 13},
    }
    kinds = ["screenResults", "screenNumber", "screenGroups", "screenSpread", "screenPlot", "screenHeat", "screenDays", "screenCompare",
             "screenWhy", "screenList", "chart", "watchlist", "news", "notes"]
    sent = board(*[w(k, 0, i, 24, 1, opts=copy.deepcopy(private), title=SECRET, mainTabName=SECRET, id=SECRET,
                     tabs=[{"type": k, "color": "B", "opts": copy.deepcopy(private), "name": SECRET, "id": SECRET}]) for i, k in enumerate(kinds)])
    sent.update(name=SECRET, settings={"theme": SECRET})
    out = sb.validate(sent)
    assert SECRET not in json.dumps(out)
    assert len(out["widgets"]) == len(kinds)
    assert out["widgets"][0]["opts"] == {"settings": {"fontSize": 13}}   # what may travel did
    assert "opts" not in out["widgets"][kinds.index("chart")]


def test_of_an_options_list_the_ready_made_settings_travel_and_the_members_own_stay():
    own = {"stocks": [SECRET], "stock": SECRET, "rules": {"iv_min": 61}, "of": "named"}
    kept = {"screenOptList": {"of": "stock", "set": "deep_calls", "sort": {"key": "ask", "dir": "asc"}},
            "screenOptVolume": {"of": "list", "floor": 10000, "sort": {"key": "call_share", "dir": "desc"}},
            "screenOptRank": {"end": "low", "floor": 1000, "sort": {"key": "iv", "dir": "asc"}},
            "screenOptInterest": {"of": "stock", "by": "contracts", "side": "put"}}
    for kind, opts in kept.items():
        assert sb.validate(board(w(kind, 0, 0, 24, 20, opts=opts)))["widgets"][0]["opts"] == opts
        assert "opts" not in sb.validate(board(w(kind, 0, 0, 24, 20, opts=own)))["widgets"][0]
    bad = {"of": "stock", "set": SECRET, "sort": {"key": SECRET, "dir": "asc"}}
    assert sb.validate(board(w("screenOptList", 0, 0, 24, 20, opts=bad)))["widgets"][0]["opts"] == {"of": "stock"}


def test_the_settings_that_travel_do():
    look = {"bgMode": "gradient", "bg": "#101010", "bgGradient": {"top": "#112233", "bottom": "#000000"}, "textColor": "#ffffff", "upColor": "#00ff00",
            "downColor": "#ff0000", "fontSize": 12}
    sent = [
        w("screenResults", 0, 0, 6, 20, opts={"rows": "table", "cols": ["rs_rank", "price"], "widths": {"rs_rank": 80, "setup": 150}, "setup": True, "lineWidths": {"ticker": 90, "rs_rank": 28}, "grid": "2x3", "nth": 1, "logos": True}),
        w("screenNumber", 6, 0, 9, 4, opts={"figures": [{"stat": "count"}, {"stat": "avg", "field": "rs_rank"}, {"stat": "share", "field": "above_50sma"}]}),
        w("screenGroups", 6, 4, 9, 6, opts={"by": "theme", "stat": "median", "field": "adr_pct", "settings": look, "ownLook": True}),
        w("screenSpread", 6, 10, 9, 5, opts={"field": "adr_pct"}),
        w("screenPlot", 6, 15, 9, 5, opts={"x": "dist_52w_high_pct", "y": "rs_rank", "size": "market_cap"}),
        w("screenHeat", 15, 0, 9, 8, opts={"by": "none", "size": "none", "tint": "chg_pct_1d"}),
        w("screenDays", 15, 8, 9, 6, opts={"look": 126, "show": "moves"}),
        w("chart", 15, 14, 9, 6, "B", opts={"tf": "W"}, tabs=[{"type": "chart", "color": "C", "opts": {"tf": "60"}}]),
    ]
    assert sb.validate(board(*sent))["widgets"] == sent


@pytest.mark.parametrize("kind,opts,left", [
    ("screenResults", {"rows": "wide", "logos": 1, "nth": 0, "nth_": 2, "grid": "10x10"}, None),
    ("screenResults", {"setup": 1, "lineWidths": {"ticker": 9000, "price": "60", "company": 80, "my_own_formula": 80}}, None),
    ("screenResults", {"cols": ["rs_rank", "my_own_formula", 7, "rs_rank"], "widths": {"rs_rank": 9000, "price": True}}, {"cols": ["rs_rank"]}),
    ("screenNumber", {"figures": [{"stat": "avg", "field": "sector"}, {"stat": "share", "field": "rs_rank"}, {"stat": "of_all"}, "count"]}, None),
    ("screenGroups", {"by": "rs_rank", "stat": "avg"}, None),
    ("screenGroups", {"by": "sector", "stat": "avg", "field": "above_50sma"}, {"by": "sector"}),
    ("screenDays", {"look": 64, "show": "all"}, None),
    ("screenDays", {"look": True}, None),
    ("chart", {"tf": "D; drop"}, None),
    ("screenWhy", {"settings": {"bg": "red", "bgGradient": {"top": "#112233"}, "fontSize": 90}, "ownLook": True}, None),
    ("screenWhy", "none", None),
    ("screenWhy", {"settings": {"fontSize": 12}, "ownLook": "yes"}, {"settings": {"fontSize": 12}}),
    ("screenResults", {"cols": list(filters.FILTERS)}, {"cols": list(filters.FILTERS)[:sb.MAX_COLUMNS]}),
    ("screenNumber", {"figures": [{"stat": "count"}] * 7}, {"figures": [{"stat": "count"}] * 6}),
])
def test_a_setting_that_cannot_be_read_is_left_out_and_the_board_stays(kind, opts, left):
    [got] = sb.validate(board(w(kind, 0, 0, 24, 20, opts=opts)))["widgets"]
    assert got.get("opts") == left


@pytest.mark.parametrize("sent,sentence", [
    ({"v": 2, "for": "watch", "widgets": [w("chart", 0, 0, 8, 8)]}, sb.S_UNREADABLE),
    ({"v": 2, "for": "wide", "widgets": {}}, sb.S_UNREADABLE),
    (board(), sb.S_COUNT),
    (board(*[w("chart", 0, 0, 1, 1)] * 17), sb.S_COUNT),
    (board("chart"), sb.S_WIDGET),
    (board(w("see my site.com", 0, 0, 8, 8)), sb.S_WIDGET),
    (board(w("chart", 0, 0, 8, 8, "Z")), sb.S_WIDGET),
    (board(w("chart", 0, 0, 8, 8, tabs="news")), sb.S_WIDGET),
    (board(w("chart", 0, 0, 8, 8, tabs=[{"type": "news", "color": "A"}] * 13)), sb.S_WIDGET),
    (board(w("chart", 0, 0, 8, 8, tabs=[{"color": "A"}])), sb.S_WIDGET),
    (board(w("chart", 20, 0, 8, 8)), sb.S_BOX),
    (board(w("chart", -1, 0, 8, 8)), sb.S_BOX),
    (board(w("chart", 0, 13, 8, 8)), sb.S_BOX),
    (board(w("chart", 0, 0, 8.5, 8)), sb.S_BOX),
    (board(w("chart", True, 0, 8, 8)), sb.S_BOX),
    (board(w("chart", 0, 0, 8, 8), w("news", 7, 7, 8, 8)), sb.S_OVERLAP),
])
def test_what_is_not_a_board_is_refused_with_a_sentence(sent, sentence):
    with pytest.raises(sb.BoardRefused, match=re.escape(sentence)):
        sb.validate(sent)


# ── one list in two files ──

def _js(path):
    return (WORKSPACE / path).read_text(encoding="utf-8")


def test_the_client_and_the_server_name_the_same_options():
    types = dict(re.findall(r"export const ([A-Z_]+) = '(screen\w+)'", _js("workspace/widgetTypes.js")))
    block = re.search(r"const TRAVELS = \{\n(.*?)\n\}", _js("workspace/sharedBoard.js"), re.S).group(1)
    named = {}
    for line in block.splitlines():
        m = re.match(r"\s*(?:\[(\w+)\]|(\w+)): \[(.*)\],$", line)
        assert m, line
        kind = types[m.group(1)] if m.group(1) else m.group(2)
        named[kind] = set(re.findall(r"'(\w+)'", m.group(3))) | (set(sb.SWITCHES) if "...SWITCHES" in line else set())
    server = {k: set(v) for k, v in sb._OPTIONS.items()}
    server["screenGroups"] |= {"stat", "field"}          # read together (`_measure`)
    server["screenResults"] -= {"nth"}                   # not a setting of the member's: toShared numbers the lists
    assert named == server
    colors = re.search(r"const COLORS = \[(.*?)\]", _js("workspace/sharedBoard.js")).group(1)
    assert set(re.findall(r"'(\w+)'", colors)) | {"fontSize"} == set(sb._LOOK)


def test_the_ready_made_filters_are_the_clients():
    assert tuple(s["key"] for s in json.loads(_js("workspace/options/sets.json"))) == sb.OPTION_SETS


def test_the_words_an_option_can_be_are_the_clients():
    old, looks, asks = _js("focus/board/boardModel.js"), _js("workspace/widgetLook.js"), _js("workspace/analysis/asks.js")
    pairs = lambda src, name: tuple(re.findall(r"\[(?:'(\w+)'|\d+),", re.search(rf"export const {name} = (?:Object\.freeze\()?\[(.*?)\](?:\))?\n", src, re.S).group(1)))
    rows = pairs(old, "ROW_STYLES")
    more = tuple(re.findall(r"\['(\w+)', '", re.search(r"export const LIST_STYLES = \[(.*?)\]\n", looks).group(1)))
    assert rows + more == sb.ROW_STYLES
    assert tuple(re.findall(r"\['(\w+)', '", re.search(r"export const SWITCHES = \[(.*?)\n\]", old, re.S).group(1))) == sb.SWITCHES
    assert {s for s in re.findall(r"\['(\w+)', '", re.search(r"export const STATS = (.*)\n", asks).group(1))} == set(sb.STATS)
    assert tuple(int(n) for n in re.findall(r"\[(\d+), '", re.search(r"export const LOOKS = (.*)\n", asks).group(1))) == match_days.LOOKS
    assert tuple(re.findall(r"\['(\w+)', '", re.search(r"export const DAY_SHOWS = (.*)\n", asks).group(1))) == sb.DAY_SHOWS
    line = _js("workspace/lineColumns.js")
    assert tuple(re.findall(r"^  (\w+): \{ label", line, re.M)) == sb.LINE_COLUMNS
    least, most = min(int(n) for n in re.findall(r"min: (\d+)", line)), int(re.search(r"const MAX = (\d+)", line).group(1))
    assert (least, most) == sb.LINE_WIDTHS
    assert int(re.search(r"export const MAX_FIGURES = (\d+)", asks).group(1)) == sb.MAX_FIGURES


def test_every_board_the_client_shares_is_taken_whole():
    """The file is what `toShared` writes for each ready-made board (sharedBoard.test.js holds it to that)."""
    boards = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert len(boards) >= 15
    for name, sent in boards.items():
        assert sb.validate(copy.deepcopy(sent)) == sent, name


# ── in the gallery ──

NEW = board(w("screenResults", 0, 0, 8, 20, opts={"rows": "line"}), w("chart", 8, 0, 16, 20))


def test_a_board_waits_for_review_and_the_scan_boards_page_is_never_sent_one(app, client):
    got = publish(app, client, A, "New kind", NEW)
    assert got.status_code == 200, got.text
    gid = got.json()["item"]["id"]
    assert got.json()["item"]["layout"] == NEW
    older = shared(app, client, A, "Old kind")
    read = lambda who, q="": (as_user(app, who), client.get(BASE + q).json())[1]
    assert [i["name"] for i in read(ADMIN, "?boards=1")["queue"]] == ["New kind"]
    assert read(ADMIN)["queue"] == []                      # the older page cannot draw it, so it is not asked to review it
    assert [i["name"] for i in read(B, "?boards=1")["items"]] == ["Old kind"]   # not reviewed yet
    approve(app, client, gid)
    assert {i["name"] for i in read(B, "?boards=1")["items"]} == {"New kind", "Old kind"}
    assert [i["id"] for i in read(B)["items"]] == [older]
    assert [i["name"] for i in read(A)["mine"]] == ["Old kind"]
    assert {i["name"] for i in read(A, "?boards=1")["mine"]} == {"New kind", "Old kind"}


def test_a_board_that_is_refused_is_a_400_with_its_sentence(app, client):
    got = publish(app, client, A, "Broken", board(w("chart", 0, 0, 8, 8), w("news", 0, 0, 8, 8)))
    assert (got.status_code, got.json()["detail"]) == (400, sb.S_OVERLAP)
