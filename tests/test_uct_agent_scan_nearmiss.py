"""SC-4 `screen.nearMisses`: the stocks that ALMOST made a screen, and (SC-3 follow-up Q4) where a stock places in a
ranked screen's top N (`screen.explain`). Owner: agent-sc. Stacked on SC-3 (#3829).

"which stocks almost made my screen", "near misses for my momentum scan", "what's closest to qualifying".

Railed here:
  * a near miss is a row that passes the screen's scope (universe / list / tickers) and the gates every scan carries
    (pending acquisition, stopped price history), and fails at least one and at most K of its conditions, each verdict
    being the ENGINE's own predicate. Parity: the rows that miss exactly condition i are exactly
    run_scan(every other condition) minus run_scan(the whole screen);
  * NO BLENDED SCORE. With K = 1 the rows are grouped by the one condition they miss and ranked INSIDE that group by
    normalised shortfall = shortfall / |threshold| (a field-vs-field threshold is the row's other value). When the
    threshold is 0 the share is undefined and the group is ranked by the raw shortfall in the field's unit; a list,
    yes/no or grouped condition has no distance and is listed by ticker. The basis is in the data, per group. Rows
    that miss several conditions are listed by how many they miss, then by ticker, never by a cross-unit score;
  * a blank value is never "close": it is listed after every measured row;
  * a ranked screen: rows passing every condition but outside its top N are counted (`outside_top_n`), and
    screen.explain says where a stock places (`rank_place`), from the engine's own ranked order;
  * model isolation, the gates and F-16 exactly as screen.explain.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway as gw

KIND = "screen.nearMisses"
EXPLAIN = "screen.explain"
_ROW = {"company": "Co", "sector": "Technology", "price": 50.0, "chg_pct_1d": 1.0, "chg_pct_1w": 2.0,
        "chg_pct_1m": 6.0, "chg_pct_3m": 20.0, "adr_pct": 6.0, "market_cap": 5e9, "dollar_vol_30d": 4e7,
        "days_to_earnings": 30, "bars_asof": 20261030, "snapshot_date": "2026-10-31",
        "security_type": "Common Stock"}
ROWS = [
    dict(_ROW, ticker="ZQAA"),                                              # passes everything
    dict(_ROW, ticker="ZQAB", adr_pct=3.2, price=8.5),                      # misses ADR and price
    dict(_ROW, ticker="ZQAC", adr_pct=None),                                # ADR blank
    dict(_ROW, ticker="ZQAG", adr_pct=5.0, sector="Energy", price=120.0),   # ADR exactly 5: misses `gt 5` by 0
    dict(_ROW, ticker="ZQAH", adr_pct=4.5),                                 # ADR short by 0.5 (10% of 5)
    dict(_ROW, ticker="ZQAI", price=9.0),                                   # price short by 1 (10% of 10)
    dict(_ROW, ticker="ZQAJ", price=9.8),                                   # price short by 0.2 (2% of 10)
    dict(_ROW, ticker="ZQAK", chg_pct_1d=-0.4, adr_pct=7.0),                # 1D below 0 by 0.4
    dict(_ROW, ticker="ZQAL", chg_pct_1d=-2.0, adr_pct=6.5),                # 1D below 0 by 2
    dict(_ROW, ticker="ZQAF", sector=None, chg_pct_1m=1.0),                 # no sector; 1M below 1W by 1
]
ALL = [r["ticker"] for r in ROWS]
ADR = {"key": "adr_pct", "op": "gt", "min": 5}
PRICE = {"key": "price", "op": "gte", "min": 10}
SPEC = {"filters": [ADR, PRICE]}


@pytest.fixture
def snap(tmp_path, monkeypatch):
    from api.services.screener import query, snapshot_db
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    monkeypatch.delenv("SCREENER_LOGIC_ENABLED", raising=False)
    snapshot_db.init_db()
    query._STALE_GATE_MEMO = None
    snapshot_db.upsert_rows([dict(r) for r in ROWS])
    yield snapshot_db
    query._STALE_GATE_MEMO = None


@pytest.fixture
def armed(monkeypatch):
    kinds = f"{KIND},{EXPLAIN}"
    for name, val in ((gw.DATA_ENV, "1"), (gw.SCAN_ENV, "1"), (gw.KINDS_ENV, kinds), (gw.ISOLATED_ENV, "1"),
                      (gw.ISOLATED_KINDS_ENV, kinds)):
        monkeypatch.setenv(name, val)
    gw._reset_for_test(None)
    yield
    gw._reset_for_test(None)


_turns = iter(range(10_000))


def _read(params, purpose="answer", kind=KIND):
    return gw.read(kind, params, user_id=7, turn_id=f"nm-{next(_turns)}", purpose=purpose)


def _group(out, key):
    return next(g for g in out["data"]["groups"] if g.get("key") == key)


def _counts(d):
    """The per-miss-count tally, without the gateway's isolation stamp (QA F-21 stamps every dict)."""
    return {k: v for k, v in d["counts"].items() if k != "isolated"}


def _syms(group):
    return [r["symbol"] for r in group["rows"]]


def _engine(spec):
    from api.services.screener import query
    from api.services.uct_agent.scan import spec as scan_spec
    return {r["ticker"] for r in query.run_scan({**scan_spec.validate(spec), "page": 1, "page_size": 500})["rows"]}


# ── the kind ──────────────────────────────────────────────────────────────────────────────────────

def test_registered_as_a_model_isolated_scan_kind_owned_by_agent_sc():
    gw._reset_for_test(None)
    k = gw.registry().get(KIND)
    assert k is not None and k.category == "scan" and k.owner == "agent-sc" and k.freshness == "periodic"
    assert k.model_isolated is True


@pytest.mark.parametrize("drop", [gw.DATA_ENV, gw.SCAN_ENV, gw.KINDS_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV])
def test_dormant_unless_every_switch_names_it(monkeypatch, snap, armed, drop):
    monkeypatch.delenv(drop)
    gw._reset_for_test(None)
    out = _read({"spec": SPEC})
    assert out["status"] == "refused" and out["data"] is None


@pytest.mark.parametrize("purpose", ["scan", "research"])
def test_served_for_the_members_answer_only(snap, armed, purpose):
    out = _read({"spec": SPEC}, purpose=purpose)
    assert out["status"] == "refused" and "never used for research" in out["notes"][0]


def test_not_in_productions_lists_so_it_ships_off():
    from tests.test_uct_agent_data_kinds_allowlist import PROD_ISOLATED_KINDS, PROD_KINDS
    assert KIND not in PROD_KINDS.split(",") and KIND not in PROD_ISOLATED_KINDS.split(",")


@pytest.mark.parametrize("params", [{}, {"spec": SPEC, "max_missed": 0}, {"spec": SPEC, "max_missed": 4},
                                    {"spec": SPEC, "max_missed": "1"}, {"spec": SPEC, "show": 0},
                                    {"spec": SPEC, "show": 26}, {"spec": SPEC, "max_missed": True},
                                    {"spec": {"filters": [{"key": "nope", "op": "gt", "min": 1}]}},
                                    {"spec": {"filters": [{"key": "rs_rank", "op": "gte", "min": 80}]}}])
def test_a_malformed_or_hidden_request_is_refused_before_admission(snap, armed, params):
    turn = "pre-adm"
    bad = gw.read(KIND, params, user_id=7, turn_id=turn, purpose="answer")
    ok = gw.read(KIND, {"spec": SPEC}, user_id=7, turn_id=turn, purpose="answer")     # the one scan is not spent
    assert bad["status"] == "refused" and bad["data"] is None and ok["status"] == "ok"


def test_F16_says_the_owners_sentence(snap, armed):
    from api.services.uct_agent.scan import hidden
    out = _read({"spec": {"filters": [ADR, {"key": "rs_rank", "op": "gte", "min": 80}]}})
    assert out["notes"][0] in (hidden.RATINGS_REFUSAL, hidden.FLOW_REFUSAL)


def test_a_screen_with_no_conditions_has_no_near_misses_and_says_why(snap, armed):
    turn = "no-cond"
    out = gw.read(KIND, {"spec": {"filters": [{"key": "universe", "op": "in", "value": "uct"}]}}, user_id=7,
                  turn_id=turn, purpose="answer")
    assert out["status"] == "refused" and "no conditions" in out["notes"][0]
    # refused before admission: the turn's one scan is still there
    assert gw.read(KIND, {"spec": SPEC}, user_id=7, turn_id=turn, purpose="answer")["status"] == "ok"


# ── one miss, grouped and ranked inside its condition ───────────────────────────────────────────────

def test_exactly_one_miss_grouped_by_condition_closest_first_by_share_of_the_threshold(snap, armed):
    out = _read({"spec": SPEC})
    assert env.validate_envelope(out) == [] and out["status"] == "ok"
    assert out["isolated"] is True and out["provider_calls"] == 0 and out["source"] == "uct-screener"
    d = out["data"]
    assert d["max_missed"] == 1 and _counts(d) == {"1": 5}
    adr, price = _group(out, "adr_pct"), _group(out, "price")
    assert adr["basis"] == "share_of_threshold" and price["basis"] == "share_of_threshold"
    assert _syms(adr) == ["ZQAG", "ZQAH", "ZQAC"]                     # 0% short, 10% short, then the blank
    assert adr["rows"][1]["shortfall"] == pytest.approx(0.5) and adr["rows"][1]["shortfall_rel"] == pytest.approx(0.1)
    assert adr["rows"][0]["shortfall"] == 0 and adr["rows"][0]["shortfall_rel"] == 0
    assert adr["rows"][2]["missing"] is True and adr["rows"][2]["shortfall"] is None
    assert _syms(price) == ["ZQAJ", "ZQAI"]                           # 2% short, then 10% short
    assert price["rows"][0]["value"] == 9.8 and price["rows"][0]["shortfall_rel"] == pytest.approx(0.02)
    assert adr["total"] == 3 and price["total"] == 2 and adr["text"] == "ADR % is above 5%"
    assert "ZQAB" not in _syms(adr) + _syms(price)                    # misses two: not a one-miss near miss
    assert all(r["isolated"] is True for r in adr["rows"])


def test_parity_the_rows_missing_only_condition_i_are_the_engines_others_minus_all(snap, armed):
    specs = [SPEC, {"filters": [ADR, PRICE, {"key": "sector", "op": "in", "values": ["Technology"]}]},
             {"filters": [{"key": "chg_pct_1m", "op": "gt_col", "other": "chg_pct_1w"}, PRICE]}]
    for spec in specs:
        out = _read({"spec": spec, "show": 25})
        whole = _engine(spec)
        for i, f in enumerate(spec["filters"]):
            others = {"filters": [g for j, g in enumerate(spec["filters"]) if j != i]}
            want = _engine(others) - whole
            g = next((g for g in out["data"]["groups"] if g["index"] == i), None)
            assert set(_syms(g) if g else []) == want, (spec, f)


def test_a_zero_threshold_has_no_share_so_the_group_is_ranked_by_the_raw_shortfall(snap, armed):
    out = _read({"spec": {"filters": [{"key": "chg_pct_1d", "op": "gt", "min": 0}]}})
    g = _group(out, "chg_pct_1d")
    assert g["basis"] == "raw" and _syms(g) == ["ZQAK", "ZQAL"]
    assert g["rows"][0]["shortfall"] == pytest.approx(0.4) and g["rows"][0]["shortfall_rel"] is None


def test_a_field_against_a_field_is_normalised_by_the_rows_own_other_value(snap, armed):
    out = _read({"spec": {"filters": [{"key": "chg_pct_1m", "op": "gt_col", "other": "chg_pct_1w"}]}})
    g = _group(out, "chg_pct_1m")
    assert _syms(g) == ["ZQAF"] and g["basis"] == "share_of_threshold"
    r = g["rows"][0]
    assert r["value"] == 1.0 and r["other_value"] == 2.0 and r["shortfall"] == pytest.approx(1.0)
    assert r["shortfall_rel"] == pytest.approx(0.5)


def test_field_vs_field_ranks_by_share_not_raw_and_a_zero_other_value_falls_back_to_raw(snap, armed):
    cmp_ = {"filters": [{"key": "chg_pct_1m", "op": "gt_col", "other": "chg_pct_1w"}]}
    # ZQAN: 8.5 vs 10, short 1.5 = 15% of its own 1W; ZQAF: 1 vs 2, short 1 = 50%. Share order != raw order.
    snap.upsert_rows([dict(_ROW, ticker="ZQAN", chg_pct_1w=10.0, chg_pct_1m=8.5)])
    g = _group(_read({"spec": cmp_}), "chg_pct_1m")
    assert g["basis"] == "share_of_threshold" and _syms(g) == ["ZQAN", "ZQAF"]
    # a row whose other value is 0 has no share: the whole group is ranked by the raw shortfall instead
    snap.upsert_rows([dict(_ROW, ticker="ZQAM", chg_pct_1w=0.0, chg_pct_1m=-1.2)])
    g = _group(_read({"spec": cmp_}), "chg_pct_1m")
    assert g["basis"] == "raw" and _syms(g) == ["ZQAF", "ZQAM", "ZQAN"]       # 1, 1.2, 1.5


def test_between_is_normalised_by_the_bound_the_value_is_outside_of(snap, armed):
    g = _group(_read({"spec": {"filters": [{"key": "price", "op": "between", "min": 10, "max": 60}]}, "show": 25}), "price")
    rel = {r["symbol"]: r["shortfall_rel"] for r in g["rows"]}
    assert rel["ZQAI"] == pytest.approx(0.1) and rel["ZQAG"] == pytest.approx(1.0)      # 1 under 10; 60 over 60


def test_a_condition_the_engine_adds_no_clause_for_is_never_missed(snap, armed):
    out = _read({"spec": {"filters": [ADR, {"key": "sector", "op": "in", "values": []}]}})
    assert [g["key"] for g in out["data"]["groups"]] == ["adr_pct"]


def test_an_earnings_exclusion_keeps_no_known_date_as_screen_run_does(snap, armed, monkeypatch):
    snap.upsert_rows([dict(_ROW, ticker="ZQAO", days_to_earnings=None, adr_pct=6.0)])
    spec = {"filters": [{"key": "days_to_earnings", "op": "gt", "min": 5}, ADR]}
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    on = _read({"spec": spec})["data"]
    assert all("ZQAO" not in _syms(g) for g in on["groups"])                  # kept: passes, not a near miss
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "0")
    off = _group(_read({"spec": spec}), "days_to_earnings")
    assert "ZQAO" in _syms(off)                                               # dropped by the run: a miss here


def test_a_list_condition_has_no_distance_and_is_listed_by_ticker(snap, armed):
    out = _read({"spec": {"filters": [{"key": "sector", "op": "in", "values": ["Technology"]}]}})
    g = _group(out, "sector")
    assert g["basis"] == "none" and _syms(g) == ["ZQAF", "ZQAG"]
    assert all(r["shortfall"] is None for r in g["rows"])


def test_a_negative_threshold_is_normalised_by_its_size_closest_first(snap, armed):
    """AUDIT-2 P8: share = shortfall / |threshold|. "1-day change above -5%": -5.5 is 10% short, -7 is 40% short."""
    snap.upsert_rows([dict(_ROW, ticker="ZQNA", chg_pct_1d=-5.5), dict(_ROW, ticker="ZQNB", chg_pct_1d=-7.0)])
    g = _group(_read({"spec": {"filters": [{"key": "chg_pct_1d", "op": "gt", "min": -5}]}}), "chg_pct_1d")
    assert g["basis"] == "share_of_threshold" and _syms(g) == ["ZQNA", "ZQNB"]
    assert g["rows"][0]["shortfall_rel"] == pytest.approx(0.1) and g["rows"][1]["shortfall_rel"] == pytest.approx(0.4)


def test_more_near_misses_than_the_cap_are_refused_never_ranked_in_part(snap, armed, monkeypatch):
    """AUDIT-2 P13: past CAP the answer is the refusal sentence, never a partial ranking."""
    from api.services.uct_agent.scan import nearmiss
    monkeypatch.setattr(nearmiss, "CAP", 1)
    out = _read({"spec": SPEC})                                                     # 5 one-miss rows
    assert out["status"] == "refused" and out["data"] is None
    assert "more than 1 stocks are that close, too many to rank" in out["notes"][0]


def test_a_tickers_scope_stays_hard_and_is_never_a_missed_condition(snap, armed, monkeypatch):
    """AUDIT-2 P28: a `tickers` filter is the screen's scope (FT-029 v2): a stock outside it is never a near miss."""
    monkeypatch.setenv("SCREENER_ALERT_GRAMMAR_ENABLED", "1")                       # the engine's ticker scope (dark flag)
    spec = {"filters": [{"key": "tickers", "op": "in", "values": ["ZQAA", "ZQAH", "ZQAI"]}, ADR]}
    out = _read({"spec": spec})
    assert out["status"] == "ok"
    assert [g["key"] for g in out["data"]["groups"]] == ["adr_pct"]                 # never "tickers"
    assert _syms(_group(out, "adr_pct")) == ["ZQAH"]                                 # ZQAG/ZQAC miss ADR but are out of scope
    assert out["data"]["counts"].get("1") == 1


def test_show_caps_the_rows_but_never_the_count(snap, armed):
    g = _group(_read({"spec": SPEC, "show": 1}), "adr_pct")
    assert _syms(g) == ["ZQAG"] and g["total"] == 3


# ── up to K misses: by how many, never a blended score ──────────────────────────────────────────────

def test_up_to_two_misses_lists_the_two_miss_rows_by_count_then_ticker(snap, armed):
    out = _read({"spec": SPEC, "max_missed": 2})
    d = out["data"]
    assert d["max_missed"] == 2 and _counts(d) == {"1": 5, "2": 1}
    assert [r["symbol"] for r in d["multi"]] == ["ZQAB"]
    m = d["multi"][0]
    assert m["missed"] == 2 and [c["key"] for c in m["conditions"]] == ["adr_pct", "price"]
    assert m["conditions"][0]["shortfall"] == pytest.approx(1.8) and m["conditions"][1]["shortfall"] == pytest.approx(1.5)
    assert _syms(_group(out, "adr_pct")) == ["ZQAG", "ZQAH", "ZQAC"]    # the one-miss groups are unchanged

def test_up_to_three_misses_lists_fewest_misses_first(snap, armed):
    snap.upsert_rows([dict(_ROW, ticker="ZQAP", adr_pct=3.0, price=8.0, chg_pct_1d=-1.0)])     # misses all three
    spec = {"filters": [ADR, PRICE, {"key": "chg_pct_1d", "op": "gt", "min": 0}]}
    d = _read({"spec": spec, "max_missed": 3})["data"]
    assert [(m["symbol"], m["missed"]) for m in d["multi"]] == [("ZQAB", 2), ("ZQAP", 3)]


# ── scope, gates, groups, rank ───────────────────────────────────────────────────────────────────────

def test_the_screens_scope_stays_hard_a_stock_outside_the_universe_is_not_a_near_miss(snap, armed):
    snap.upsert_rows([dict(_ROW, ticker="ZQSC", adr_pct=4.9, dollar_vol_30d=1e6)])
    out = _read({"spec": {"filters": [{"key": "universe", "op": "in", "value": "uct"}, ADR]}})
    syms = _syms(_group(out, "adr_pct"))
    assert "ZQSC" not in syms and "ZQAH" in syms
    assert all(g.get("key") != "universe" for g in out["data"]["groups"])


def test_a_stale_row_and_a_pending_acquisition_are_never_near_misses(snap, armed, monkeypatch):
    from api.services.screener import query
    snap.upsert_rows([dict(_ROW, ticker="ZQST", adr_pct=4.9, bars_asof=20260901)])
    query._STALE_GATE_MEMO = None
    monkeypatch.setattr(query, "deal_gate", lambda: {"sql": f"{query._DEAL_TICKER_SQL} NOT IN (?)",
                                                      "params": ["ZQAH"], "symbols": ["ZQAH"]})
    syms = _syms(_group(_read({"spec": {"filters": [ADR]}}), "adr_pct"))
    assert "ZQST" not in syms and "ZQAH" not in syms and "ZQAG" in syms


def test_a_logic_group_is_one_condition_decided_by_the_engine(snap, armed, monkeypatch):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    tree = {"any": [{"key": "price", "op": "gt", "min": 100}, {"key": "adr_pct", "op": "gt", "min": 6.2}]}
    out = _read({"spec": {"filters": [PRICE], "logic": tree}, "show": 25})
    g = next(g for g in out["data"]["groups"] if g["kind"] == "group")
    assert g["basis"] == "none"
    want = _engine({"filters": [PRICE]}) - _engine({"filters": [PRICE], "logic": tree})
    assert set(_syms(g)) == want and "ZQAA" in want and "ZQAK" not in want


def test_a_ranked_screen_counts_the_stocks_that_pass_everything_but_sit_outside_its_top_n(snap, armed):
    rank = {"criteria": [{"key": "adr_pct", "weight": 1}], "top_n": 2}
    d = _read({"spec": {"filters": [PRICE], "rank": rank}})["data"]
    complete = _engine({"filters": [PRICE, {"key": "adr_pct", "op": "gte", "min": -1e9}]})
    assert d["top_n"] == 2 and d["outside_top_n"] == len(complete) - 2
    r = next(g for g in d["groups"] if g["kind"] == "rank")
    assert set(_syms(r)) == {"ZQAC"} and r["basis"] == "none"           # missing the ranked value


# ── Q4: where a stock places in a ranked screen (screen.explain) ────────────────────────────────────

RANK = {"criteria": [{"key": "adr_pct", "weight": 1}], "top_n": 2}


def _engine_order(spec):
    from api.services.screener import query
    from api.services.uct_agent.scan import spec as scan_spec
    s = scan_spec.validate({**spec, "rank": {k: v for k, v in spec["rank"].items() if k != "top_n"}})
    return [r["ticker"] for r in query.run_scan({**s, "page": 1, "page_size": 500})["rows"]]


def test_explain_places_a_stock_in_the_engines_ranked_order(snap, armed):
    spec = {"filters": [PRICE], "rank": RANK}
    order = _engine_order(spec)
    first, third = order[0], order[2]
    a = _read({"symbol": first, "spec": spec}, kind=EXPLAIN)["data"]
    c = _read({"symbol": third, "spec": spec}, kind=EXPLAIN)["data"]
    assert a["rank_place"] == 1 and a["rank_of"] == len(order) and a["top_n_checked"] is True
    assert a["verdict"] == "in" and a["in_results"] is True and a["outside_top_n"] is False
    assert c["rank_place"] == 3 and c["outside_top_n"] is True
    edge = _read({"symbol": order[1], "spec": spec}, kind=EXPLAIN)["data"]           # place == top N is IN
    assert edge["rank_place"] == 2 and edge["outside_top_n"] is False and edge["verdict"] == "in"
    assert c["verdict"] == "out" and c["in_results"] is False and c["failed"] == 0


def test_explain_without_a_top_n_still_places_and_keeps_the_stock_in(snap, armed):
    spec = {"filters": [PRICE], "rank": {"criteria": [{"key": "adr_pct", "weight": 1}]}}
    order = _engine_order(spec)
    d = _read({"symbol": order[-1], "spec": spec}, kind=EXPLAIN)["data"]
    assert d["rank_place"] == len(order) and d["verdict"] == "in" and d["outside_top_n"] is False


def test_explain_does_not_place_a_stock_that_fails_a_condition(snap, armed):
    d = _read({"symbol": "ZQAI", "spec": {"filters": [PRICE], "rank": RANK}}, kind=EXPLAIN)["data"]
    assert d["rank_place"] is None and d["verdict"] == "out" and d["outside_top_n"] is False


def test_explain_a_passing_stock_beyond_the_rows_read_is_outside_the_top_n_never_assumed_in(snap, armed, monkeypatch):
    """AUDIT-2 P21: not found within PLACE_ROWS (here one page of one row) → outside the top N, no place invented."""
    from api.services.uct_agent.scan import explain
    monkeypatch.setattr(explain, "PLACE_PAGE", 1)
    monkeypatch.setattr(explain, "PLACE_ROWS", 1)
    spec = {"filters": [PRICE], "rank": RANK}
    third = _engine_order(spec)[2]
    d = _read({"symbol": third, "spec": spec}, kind=EXPLAIN)["data"]
    assert d["failed"] == 0 and d["top_n_checked"] is True and d["rank_place"] is None and d["rank_scanned"] == 1
    assert d["outside_top_n"] is True and d["in_results"] is False and d["verdict"] == "out"
