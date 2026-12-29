"""How a stock's group moves today (`api/services/screener/its_group.py`). Every figure is invented.

The rule the module stands on: what a member reads about a group is what they find when they open that group's list."""
import json
import pathlib
import random
import re
from statistics import median

import pytest

from api.services.screener import analysis, asof_scan, filters, its_group, on_lists, query, saved_screens, worked_out
from api.services.screener import snapshot_db as sdb

DAY = "2026-12-24"
REPO = pathlib.Path(__file__).resolve().parents[1]
OPS = (("gte", "min"), ("gt", "min"), ("lte", "max"), ("lt", "max"), ("eq", "value"))


def _row(ticker, chg, theme=None, industry=None, **over):
    return {"ticker": ticker, "snapshot_date": DAY, "price": 40.0, "chg_pct_1d": chg, "theme": theme, "industry": industry,
            "dollar_vol_30d": 5e7, "security_type": "CS", **over}


QUANTUM = [_row("QA", -5.1, "Quantum", "Hardware"), _row("QB", -5.2, "Quantum", "Hardware"), _row("QC", -5.0, "Quantum", "Hardware"),
           _row("QD", -4.7, "Quantum", "Hardware"), _row("QE", -5.7, "Quantum", "Software")]
HARDWARE = [_row("HA", 0.5, None, "Hardware"), _row("HB", -0.2, None, "Hardware"), _row("HC", 6.0, None, "Hardware")]
CHIPS = [_row("CA", 2.0, "Chips", "Semis"), _row("CB", 3.0, "Chips", "Semis"), _row("CC", 4.0, "Chips", "Semis"), _row("CD", -1.0, "Chips", "Semis")]
OIL = [_row("OA", 4.0, "Oil", "Energy"), _row("OB", 5.0, "Oil", "Energy"), _row("OC", 9.0, "Oil", "Energy")]
MIXED = [_row("MA", 6.0, "Mixed", "Retail"), _row("MB", 7.0, "Mixed", "Retail"), _row("MC", -1.0, "Mixed", "Retail")]          # 2 of 3 up


@pytest.fixture(autouse=True)
def table(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    sdb.init_db()
    its_group.forget(); on_lists.forget()
    sdb.upsert_rows([*QUANTUM, *HARDWARE, *CHIPS, *OIL, *MIXED, _row("PAIR", 1.0, "Pair", "Semis"), _row("PAIR2", 1.0, "Pair", "Energy"),
                     _row("ALONE", 1.0, None, "Alone"), _row("NONE", 1.0)])
    yield
    its_group.forget(); on_lists.forget()


COLS = sorted(its_group.COLUMNS)


def _scan(rules=(), **more):
    got = query.run_scan({"filters": list(rules), "sort": {"key": "ticker", "dir": "asc"}, "page_size": 500, **more})
    return {r["ticker"]: r for r in got["rows"]}


def _rows(**more):
    return _scan(columns=["chg_pct_1d", "theme", "industry", *COLS], **more)


# ── the number ────────────────────────────────────────────────────────────────

def _opened(name):
    """The list that opens from a group's name."""
    return _scan([{"key": "group_name", "op": "in", "values": [name]}, *its_group.COUNTS])


def test_a_group_is_what_a_member_finds_when_they_open_its_list():
    seen, shown = set(), {}
    for t, r in _rows().items():
        name = r["group_name"]
        if name is None:
            continue
        opened = _opened(name)
        moves = [x["chg_pct_1d"] for x in opened.values()]
        assert t in opened
        assert (r["group_n"], r["group_up"], r["group_down"]) == (len(moves), sum(c > 0 for c in moves), sum(c < 0 for c in moves)), t
        assert r["group_chg_1d"] == round(median(moves), 2), t
        assert r["group_up_pct"] == round(100 * r["group_up"] / len(moves), 1), t
        assert r["vs_group_1d"] == pytest.approx(round(r["chg_pct_1d"] - r["group_chg_1d"], 2)), t
        seen.add(name)
        shown.setdefault(name, set(opened))
    assert seen == {"Quantum", "Chips", "Oil", "Mixed", "Hardware"}
    assert sum(map(len, shown.values())) == len(set().union(*shown.values())), "every stock is in one group"


def test_the_theme_comes_first_and_the_industry_holds_only_the_rest():
    r = _rows()
    assert (r["QE"]["group_name"], r["QE"]["group_chg_1d"], r["QE"]["group_n"], r["QE"]["group_down"]) == ("Quantum", -5.1, 5, 5)
    assert (r["HC"]["group_name"], r["HC"]["group_chg_1d"], r["HC"]["group_n"], r["HC"]["group_up"]) == ("Hardware", 0.5, 3, 2), \
        "the hardware makers that are told by their theme do not move it"
    for t in ("PAIR", "PAIR2", "ALONE", "NONE"):
        assert {r[t][c] for c in COLS} == {None}, f"{t}: two stocks of a theme, or of an industry, are no group"


def test_a_theme_with_too_few_stocks_falls_to_its_industry():
    sdb.upsert_rows([_row("E1", 1.0, None, "Energy"), _row("E2", 2.0, None, "Energy")])
    r = _rows()
    assert {t: (r[t]["group_name"], r[t]["group_n"]) for t in ("PAIR2", "E1", "OA", "PAIR")} == \
        {"PAIR2": ("Energy", 3), "E1": ("Energy", 3), "OA": ("Oil", 3), "PAIR": (None, None)}


def test_a_theme_and_an_industry_of_the_same_name_are_one_group():
    sdb.upsert_rows([_row("S1", 1.0, None, "Chips"), _row("S2", 9.0, None, "Chips")])
    r = _rows()
    assert {(r[t]["group_name"], r[t]["group_n"], r[t]["group_chg_1d"]) for t in ("CA", "S1", "S2")} == {("Chips", 6, 2.5)}
    assert sorted(_opened("Chips")) == ["CA", "CB", "CC", "CD", "S1", "S2"]


def test_an_industry_that_is_a_theme_by_another_name_is_that_group():
    assert set(its_group.SAME) & set(its_group.SAME.values()) == set()
    sdb.upsert_rows([_row("B1", 1.0, "Biotech", "Biotechnology"), _row("B2", 2.0, "Biotech", "Biotechnology"), _row("B3", 3.0, "Biotech", "Drugs"),
                     _row("B4", 9.0, None, "Biotechnology"), _row("B5", 8.0, None, "Biotechnology"),
                     *(_row(f"D{i}", 2.0, None, "Medical Devices") for i in range(3))])
    r = _rows()
    assert {(r[f"B{i}"]["group_name"], r[f"B{i}"]["group_n"], r[f"B{i}"]["group_chg_1d"]) for i in range(1, 6)} == {("Biotech", 5, 3.0)}
    assert sorted(_opened("Biotech")) == ["B1", "B2", "B3", "B4", "B5"]
    assert r["D0"]["group_name"] == "Med Devices", "said by one name, also when no stock has the theme"


def test_the_themes_it_names_are_themes():
    """A theme that is renamed would otherwise split its group in two, or bring back one that is no business."""
    themes = {t["name"] for t in json.loads((REPO / "themes_taxonomy.json").read_text(encoding="utf-8"))["themes"]}
    assert set(its_group.SAME.values()) | its_group.NO_BUSINESS <= themes


def test_stocks_that_share_only_their_listing_date_are_told_by_their_industry():
    sdb.upsert_rows([_row("N1", 7.0, "Recent IPOs & Spinoffs", "Hardware"), *(_row(f"N{i}", 7.0, "Recent IPOs & Spinoffs", f"Other {i}") for i in (2, 3, 4))])
    r = _rows()
    assert (r["N1"]["group_name"], r["N1"]["group_n"], r["HA"]["group_n"]) == ("Hardware", 4, 4) and "N1" in _opened("Hardware")
    assert [r[f"N{i}"]["group_name"] for i in (2, 3, 4)] == [None] * 3 and not _opened("Recent IPOs & Spinoffs")


def test_a_fund_has_no_group():
    """Its industry is Asset Management, its company's business and not what it holds."""
    sdb.upsert_rows([*(_row(f"M{i}", 1.0, None, "Asset Management") for i in range(3)), _row("SPY", 1.0, None, "Asset Management", security_type="ETF"),
                     _row("QTUM", 1.0, "Quantum", "Asset Management", security_type="ETF")])
    r = _rows()
    assert r["M0"]["group_name"] == "Asset Management"
    for t in ("SPY", "QTUM"):
        assert {r[t][c] for c in COLS} == {None}, t
    assert not {"SPY", "QTUM"} & set(_scan([{"key": "group_up_pct", "op": "gte", "min": 0}]))


def test_a_theme_too_small_does_not_borrow_a_group_that_has_its_name():
    """Its two stocks are told by their industry, on the row as in the rule."""
    sdb.upsert_rows([*(_row(f"P{i}", 7.0, None, "Pair") for i in range(3)), _row("E1", 1.0, None, "Energy"), _row("E2", 2.0, None, "Energy")])
    r = _rows()
    assert (r["P0"]["group_name"], r["P0"]["group_n"], r["PAIR2"]["group_name"]) == ("Pair", 3, "Energy")
    assert sorted(_opened("Pair")) == ["P0", "P1", "P2"] and "PAIR2" in _opened("Energy")


def test_stocks_that_hardly_trade_are_told_their_group_but_do_not_make_it():
    before = _rows()["QA"]
    sdb.upsert_rows([_row("THIN", 30.0, "Quantum", "Hardware", dollar_vol_30d=9_900_000), _row("PENNY", 30.0, "Quantum", "Hardware", price=4.99),
                     _row("FUND", 30.0, "Quantum", "Hardware", security_type="ETF"), _row("QUIET", None, "Quantum", "Hardware")])
    r = _rows()
    assert {c: r["QA"][c] for c in COLS} == {c: before[c] for c in COLS}
    for t in ("THIN", "PENNY"):
        assert (r[t]["group_name"], r[t]["group_n"], r[t]["vs_group_1d"]) == ("Quantum", 5, 35.1), t
    assert (r["QUIET"]["group_chg_1d"], r["QUIET"]["vs_group_1d"]) == (-5.1, None), "no change of its own, so nothing against the group's"


def test_a_stock_left_out_of_every_list_is_left_out_of_its_group(monkeypatch):
    """A takeover does not move, and a stock whose bars stopped moved on another day."""
    monkeypatch.setattr(query, "deal_gate", lambda: {"sql": "ticker NOT IN (?)", "params": ["QE"]})
    assert _rows()["QA"]["group_n"] == 4


def test_places_go_to_the_groups_that_rise_together_the_strongest_first():
    r = _rows()
    assert {t: r[t]["group_place_1d"] for t in ("OA", "CA", "CD", "MA", "QA", "HC", "NONE")} == \
        {"OA": 1, "CA": 2, "CD": 2, "MA": None, "QA": None, "HC": None, "NONE": None}
    assert (r["CA"]["group_up_pct"], r["MA"]["group_up_pct"]) == (75.0, 66.7), "three in four is enough, two in three is not"


def test_two_groups_that_move_the_same_have_a_place_each_whatever_order_the_rows_come_in():
    """A place shared by two would mix their stocks in the list that stands in this order."""
    for names in (("Alpha", "Zeta"), ("Zeta", "Alpha")):
        sdb.upsert_rows([_row(f"{t}{i}", 20.0, name, None) for t, name in zip("XY", names) for i in range(3)])
        r = _rows()
        assert {r[t]["group_name"]: r[t]["group_place_1d"] for t in ("X0", "Y0", "OA")} == {"Alpha": 1, "Zeta": 2, "Oil": 3}


def test_a_stock_of_a_falling_theme_has_no_place_though_its_industry_rises():
    sdb.upsert_rows([_row(f"K{i}", 3.0, None, "Hardware") for i in range(5)])
    r = _rows()
    assert (r["HA"]["group_place_1d"], r["QA"]["group_place_1d"], r["QA"]["group_name"]) == (2, None, "Quantum")


def test_a_stock_that_has_not_moved_is_neither_up_nor_down():
    sdb.upsert_rows([_row("OD", 0.0, "Oil", "Energy")])
    assert {c: _rows()["OA"][c] for c in ("group_n", "group_up", "group_down")} == {"group_n": 4, "group_up": 3, "group_down": 0}


# ── every place that asks ─────────────────────────────────────────────────────

def _random_rows(n=240):
    rng = random.Random(7)
    return [_row(f"R{i:03d}", None if i % 9 == 4 else round(rng.uniform(-9, 9), 2), rng.choice([None, "T1", "T2", "T3", "T4"]), rng.choice([None, "I1", "I2", "I3"]),
                 dollar_vol_30d=rng.choice([1e6, 5e7]), security_type=rng.choice(["CS", "CS", "CS", "ETF"])) for i in range(n)]


@pytest.mark.parametrize("key", [k for k in its_group.FIELDS if k != "group_name"])
def test_a_rule_keeps_exactly_the_rows_whose_number_passes_it(key):
    sdb.upsert_rows(_random_rows())
    rows = _rows()
    values = sorted({r[key] for r in rows.values() if r[key] is not None})
    assert len(values) >= (4 if key != "group_place_1d" else 2)
    for v in {values[0], values[len(values) // 2], values[-1]}:
        for op, name in OPS:
            rule = {"key": key, "op": op, name: v}
            ok = worked_out.holds(rule, its_group.FIELDS[key])
            want = sorted(t for t, r in rows.items() if r[key] is not None and ok(r[key]))
            assert sorted(_scan([rule])) == want, rule
            assert query.preview_count({"filters": [rule]})["count"] == len(want), rule


def test_the_rule_on_the_name_keeps_or_leaves_out_whole_groups():
    rows = _rows()
    for rule, want in (({"op": "in", "values": ["Oil", "Quantum"]}, lambda g: g in ("Oil", "Quantum")), ({"op": "eq", "value": "Oil"}, lambda g: g == "Oil"),
                       ({"op": "not_in", "values": ["Oil", "Quantum"]}, lambda g: g not in ("Oil", "Quantum")), ({"op": "in", "values": ["Gone"]}, lambda g: False)):
        rule = {"key": "group_name", **rule}
        got = sorted(_scan([rule]))
        assert got == sorted(t for t, r in rows.items() if want(r["group_name"])), rule
        assert query.preview_count({"filters": [rule]})["count"] == len(got)
    for bad in ({"op": "in", "values": []}, {"op": "in"}, {"op": "eq"}, {"op": "in", "values": [7]}, {"op": "contains", "value": "Oil"}):
        with pytest.raises(ValueError, match="Its Group needs the name of a group."):
            _scan([{"key": "group_name", **bad}])


def test_in_the_order_of_the_groups_each_stays_together_from_its_strongest_stock_down():
    sdb.upsert_rows([_row("TA", 5.0, "Twin"), _row("TB", 4.0, "Twin"), _row("TC", 9.0, "Twin")])      # moves exactly as Oil does
    its_group.forget()

    def order(*of, **sort):
        spec = {"filters": [{"key": "group_name", "op": "in", "values": list(of) or ["Oil", "Twin", "Chips"]}], "columns": ["price"], "page_size": 500, "sort": sort}
        return " ".join(r["ticker"] for r in query.run_scan(spec)["rows"])
    assert order(key="group_chg_1d", dir="desc") == "OC OB OA TC TA TB CC CB CA CD"
    assert order(key="group_chg_1d", dir="asc") == "CC CB CA CD OC OB OA TC TA TB"
    assert order(key="group_place_1d", dir="asc") == "OC OB OA TC TA TB CC CB CA CD"
    assert order(key="group_chg_1d", dir="desc", then={"key": "ticker", "dir": "asc"}) == "OA OB OC TA TB TC CA CB CC CD", "a second order of the member's own stays"
    assert order("Oil", "Mixed", "Hardware", key="group_place_1d", dir="asc") == "OC OB OA MB HC MA HA HB MC", "the stocks of no rising group are one lot"


def test_a_ranked_list_stands_under_its_groups_too():
    """UCT 50 sorted by its group: the five best first, then those five by group. Two groups that move the same do not mix."""
    sdb.upsert_rows([_row("TA", 5.0, "Twin"), _row("TB", 4.0, "Twin"), _row("TC", 9.0, "Twin")])
    its_group.forget()
    spec = {"filters": [{"key": "group_name", "op": "in", "values": ["Oil", "Twin"]}], "columns": ["price"], "rank": {"criteria": [{"key": "chg_pct_1d", "weight": 1}], "top_n": 5}}
    assert [r["ticker"] for r in query.run_scan({**spec, "sort": {"key": "group_chg_1d", "dir": "desc", "in_rank": True}})["rows"]] == ["OC", "OB", "OA", "TC", "TA"]


def test_it_can_sort_and_a_stock_without_a_group_comes_last_either_way():
    for way in ("asc", "desc"):
        got = [r["vs_group_1d"] for r in query.run_scan({"filters": [], "columns": ["price"], "sort": {"key": "vs_group_1d", "dir": way}, "page_size": 500})["rows"]]
        said = [v for v in got if v is not None]
        assert said == sorted(said, reverse=way == "desc") and got[len(said):] == [None] * 4


def test_the_widgets_and_the_open_stock_read_the_same_number():
    rows = _rows()
    got = query.rows_for(["QA", "HC", "NONE"], ["group_name", "group_chg_1d", "vs_group_1d"])
    assert {t: got[t]["row"]["group_chg_1d"] for t in got} == {"QA": -5.1, "HC": 0.5, "NONE": None}
    said = analysis.run_batch([{"kind": "spread", "spec": {"filters": []}, "field": "vs_group_1d"}])[0]
    assert not isinstance(said, Exception), said
    values = [r["vs_group_1d"] for r in rows.values() if r["vs_group_1d"] is not None]
    assert (said["blank"], said["min"], said["max"], said["median"]) == (4, min(values), max(values), pytest.approx(median(values)))


def test_a_list_is_drawn_by_group_and_every_stock_counts_once():
    ask = {"kind": "groups", "spec": {"filters": [{"key": "price", "op": "gte", "min": 1}]}, "by": "group_name", "field": "chg_pct_1d", "stat": "median", "order": "value"}
    said = analysis.run_batch([ask, {**ask, "of_all": True, "spec": {"filters": [{"key": "chg_pct_1d", "op": "gte", "min": 6}]}}])
    assert not [x for x in said if isinstance(x, Exception)], said
    assert [(g["key"], g["n"], g["value"]) for g in said[0]["groups"]] == \
        [("Mixed", 3, 6.0), ("Oil", 3, 5.0), ("Chips", 4, 2.5), ("Hardware", 3, 0.5), ("Quantum", 5, -5.1)], "the numbers its rows show"
    assert said[0]["blank"] == 4
    assert {g["key"]: (g["n"], g["of"]) for g in said[1]["groups"]} == {"Mixed": (2, 3), "Oil": (1, 3), "Hardware": (1, 3)}
    heat = analysis.run_batch([{"kind": "points", "spec": ask["spec"], "fields": ["chg_pct_1d", "group_name"], "limit": 300}])[0]
    rows = query.run_scan({**ask["spec"], "columns": ["chg_pct_1d", "group_name"], "page_size": 100})["rows"]
    assert {t: name for t, _move, name in heat["points"]} == {r["ticker"]: r["group_name"] for r in rows if r["chg_pct_1d"] is not None}, "a heat map by group"
    offered = {f["key"]: f for f in filters.meta()["filters"]}["group_name"]
    assert (offered["type"], offered["picker_hidden"], offered["to_group_by"]) == ("enum", True, True)


def test_beside_another_list_it_is_read_without_becoming_a_column():
    got = query.run_scan({"filters": [], "columns": ["price"], "also": ["group_name", "group_chg_1d", "no_such"], "sort": {"key": "ticker"}})
    assert got["rows"][0]["group_name"] and "no_such" not in got["rows"][0]


def test_any_of_and_none_of_hold_it_too():
    assert sorted(_scan([], logic={"any": [{"key": "group_chg_1d", "op": "gte", "min": 5}, {"key": "vs_group_1d", "op": "lte", "max": -7}]})) == ["MA", "MB", "MC", "OA", "OB", "OC"]


def test_the_agent_can_scan_by_it_and_say_why_a_stock_is_on_the_list():
    from api.services.uct_agent.scan import explain, spec as scan_spec
    best, alone = ({k: v for k, v in s["spec"].items() if k != "view"} for s in saved_screens.group_starters())
    for spec in (best, alone, {"filters": [], "sort": {"key": "group_name"}, "columns": ["ticker", *its_group.FIELDS]}):
        got = scan_spec.validate(spec)
        assert {k: got[k] for k in spec} == spec
    for sym, verdict in (("HC", "in"), ("MA", "out")):
        said = explain.explain({"symbol": sym, "spec": alone}, {"user_id": None})
        said = said.get("data") or said
        assert said["verdict"] == verdict, (sym, said)
        assert {c["label"]: c["result"] for c in said["conditions"]}["Group Today"] == {"in": "pass", "out": "fail"}[verdict]


def _planned(**said):
    from api.services.screener import nl_create
    return nl_create.check({"kind": "screen", **said}, screen=None, widgets=[{"type": "groups", "name": "Breakdown", "about": ""}])


def test_create_finds_stocks_by_their_group(monkeypatch):
    """In the words the model answers in: a rule, an order, the columns beside each stock, and what a widget draws."""
    from api.services.screener import nl_create
    monkeypatch.setattr(nl_create, "_vocab_memo", None)
    assert "\ngroup_name: Chips; Hardware; Mixed; Oil; Quantum" in nl_create.tables(), "the groups there are now, by name"
    plan, wrong = _planned(criteria='vs_group_1d >= 1 and group_name not in ["chips"]', sort_key="group_chg_1d", columns=["group_name", "vs_group_1d", "on_lists"])
    assert wrong == [] and plan["columns"] == ["group_name", "vs_group_1d", "on_lists"]
    got = query.run_scan({**plan["spec"], "columns": ["price", *plan["columns"]], "page_size": 500})["rows"]
    assert [(r["ticker"], r["group_name"]) for r in got] == [("MB", "Mixed"), ("OC", "Oil"), ("HC", "Hardware")]
    plan, wrong = _planned(criteria="group_place_1d <= 2 or vs_group_1d >= 5")
    assert wrong == [] and [r["text"] for r in plan["rules"]] == ["Any of the following:"]
    assert sorted(r["ticker"] for r in query.run_scan({**plan["spec"], "page_size": 500})["rows"]) == ["CA", "CB", "CC", "CD", "HC", "OA", "OB", "OC"]
    plan, wrong = _planned(kind="widget", widget="groups", fields=["group_name"], measures=[{"stat": "avg", "field": "vs_group_1d"}])
    assert wrong == [] and plan["fields"] == ["group_name"] and plan["measures"] == [{"stat": "avg", "field": "vs_group_1d"}]


def test_create_is_told_what_a_group_is_not_called_and_cannot_do(monkeypatch):
    from api.services.screener import nl_create
    monkeypatch.setattr(nl_create, "_vocab_memo", None)
    monkeypatch.setenv("SCREENER_ALERT_GRAMMAR_ENABLED", "1")
    assert _planned(criteria='group_name in ["Chip"]')[1] == ["'Chip' is not a value of group_name; the closest are 'Chips'"]
    for text, why in (("vs_group_1d * 2 > 1", "Against Its Group Today cannot be used in arithmetic"),
                      ("chg_pct_1d > group_chg_1d", "cannot be compared"), ("group_name > 3", "Its Group does not take a number")):
        assert any(why in w for w in _planned(criteria=text)[1]), (text, _planned(criteria=text)[1])


def test_the_open_list_of_the_strongest_groups_is_told_whole():
    """So "now only tech" on it keeps its rules, and the member can take one out."""
    from api.services.screener import nl_create
    for s in saved_screens.group_starters():
        said, kept, tree = nl_create._split_open(s["spec"])
        assert kept == [] and tree is None and s["spec"]["filters"][0]["key"] in said


def test_a_past_day_says_it_is_known_for_today_only():
    said = asof_scan.refusals({"filters": [{"key": "group_chg_1d", "op": "gte", "min": 1}]}, {"price"})
    assert [(r["label"], r["reason"]) for r in said] == [("Group Today", "is known for today only")]


def test_a_rule_without_a_number_is_refused_in_words():
    with pytest.raises(ValueError, match="Against Its Group Today needs a number."):
        _scan([{"key": "vs_group_1d", "op": "gte", "min": None}])


def test_a_screen_without_it_is_the_statement_it_always_was():
    with sdb.connect() as conn:
        ov = query._overlay(conn, None)
        spec = {"filters": [{"key": "price", "op": "gte", "min": 1}]}
        plain = query.build_scan_sql(spec, ov, conn=conn)
        assert "json_each" not in plain["sql"] and plain["describe_params"] == [*ov.join_params, 1]
        assert "gt_group_chg_1d" in query.build_scan_sql({**spec, "sort": {"key": "group_chg_1d"}}, ov, conn=conn)["sql"]
        assert ov.groups is None, "the shared overlay is never changed"


def test_counting_a_list_does_not_join_what_its_rows_show():
    """The two together, so also in the order they are bound."""
    spec = {"filters": [{"key": "price", "op": "gte", "min": 1}], "columns": ["price"], "also": ["on_lists", "group_name"], "sort": {"key": "vs_group_1d"}}
    with sdb.connect() as conn:
        plan = query.build_scan_sql(spec, query._overlay(conn, None), conn=conn)
        assert plan["sql"].count("json_each") == 3 and "json_each" not in plan["from_sql"]
    got = query.run_scan(spec)
    assert got["total"] == len(got["rows"]) == 22 and (got["rows"][0]["ticker"], got["rows"][0]["on_lists"]) == ("HC", 1)


# ── now ───────────────────────────────────────────────────────────────────────

def test_in_the_session_it_moves_with_the_live_prices(monkeypatch):
    import time

    from api.services.screener import live_tier
    monkeypatch.setenv("SCREENER_LIVE_TIER_ENABLED", "1")
    monkeypatch.setattr(live_tier, "_session", lambda: "regular")
    monkeypatch.setattr(live_tier, "_calendar_session", lambda now=None: "rth")
    today = live_tier.session_ymd()
    sdb.upsert_rows([{**r, "bars_asof": today - 1} for r in QUANTUM])
    assert _rows()["QA"]["group_chg_1d"] == -5.1
    sdb.upsert_live_rows([{**{c: None for c in live_tier.LIVE_COLUMNS}, "ticker": t, "chg_pct_1d": 8.0, "price": 43.0, "live_session_ymd": today,
                           "live_asof": time.time(), "anchor_bars_asof": today - 1, "src_price": 43.0, "anchor_price": 40.0, "live_cols": 2}
                          for t in ("QA", "QB", "QC")])
    r = _rows()
    assert (r["QA"]["chg_pct_1d"], r["QA"]["group_chg_1d"], r["QA"]["group_up"], r["QA"]["vs_group_1d"]) == (8.0, 8.0, 3, 0.0)
    assert sorted(_scan([{"key": "group_chg_1d", "op": "gte", "min": 8}])) == ["QA", "QB", "QC", "QD", "QE"]


def test_one_answer_serves_everybody_until_the_data_moves(monkeypatch):
    worked, real = [], its_group._work_out
    monkeypatch.setattr(its_group, "_work_out", lambda *a: worked.append(1) or real(*a))
    _rows(); _scan([{"key": "group_chg_1d", "op": "gte", "min": 1}]); query.rows_for(["QA"], ["group_n"])
    assert len(worked) == 1
    sdb.upsert_rows([_row("NEW", 1.0, "Oil", "Energy")])
    assert _rows()["OA"]["group_n"] == 4 and len(worked) == 2


# ── what a member is offered ──────────────────────────────────────────────────

def test_the_rules_are_offered_with_words_and_every_choice_works():
    offered = {f["key"]: f for f in filters.meta()["filters"]}
    for key, f in its_group.FIELDS.items():
        assert offered[key]["label"] == f["label"] and offered[key]["description"].endswith("industry when it has none."), key
        assert bool(offered[key].get("picker_hidden")) == (key == "group_name"), key
        for p in f["presets"][1:]:
            _scan([{"key": key, **{k: v for k, v in p.items() if k != "label"}}])


def _js(name):
    """One constant of the page's `itsGroup.js`, as Python."""
    page = (REPO / "app/src/pages/screener/focus/itsGroup.js").read_text(encoding="utf-8")
    text = re.search(rf"const {name} = (.*)", page).group(1)
    return json.loads(re.sub(r"(\w+):", r'"\1":', text.replace("'", '"')))


def test_the_page_opens_a_group_with_the_stocks_it_is_measured_on():
    """Its name on a stock's card opens `groupSpec`: with other floors that list would not be the "5 of 5" it was pressed for."""
    assert _js("COUNTS") == [dict(r) for r in its_group.COUNTS]
    assert set(_js("GROUP_FIELDS")) <= its_group.COLUMNS and tuple(_js("APART")) == its_group.IN_GROUPS


def test_the_two_lists_find_what_they_say():
    lists = {s["id"]: s for s in saved_screens.starters()}
    best, alone = lists[its_group.STRONGEST], lists[its_group.ALONE]
    got = query.run_scan({**best["spec"], "page_size": 500})["rows"]
    assert [r["ticker"] for r in got] == ["OC", "OB", "OA", "CC", "CB", "CA", "CD"], "group by group, each from its strongest stock"
    assert [r["ticker"] for r in query.run_scan({**alone["spec"], "page_size": 500})["rows"]] == ["HC"]
    sdb.upsert_rows([{**r, "chg_pct_1d": -1.0} for r in (*OIL, *CHIPS, *MIXED, *HARDWARE)])
    assert query.run_scan(best["spec"])["total"] == 0 and best["empty"]["text"].startswith("No group is rising together right now.")
