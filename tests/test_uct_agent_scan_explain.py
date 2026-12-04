"""SC-3 `screen.explain`: one stock against one screen's conditions (owner: agent-sc). Gap G3 of the P4 scan inventory
("explain why NVDA is in my scan results"; also "why isn't it", "which conditions does it pass", "how close is it").

A real screener snapshot (SCREENER_DB_PATH in tmp, made-up ZQ* tickers), the real engine statement builders
(`query.build_scan_sql` / `build_where` / `logic.to_sql`), the real gateway. Nothing calls a provider or a model.

What is railed:
  * every verdict is the ENGINE's: the stock is "in the results" exactly when `query.run_scan` returns it (parity over
    every fixture row and several specs), and each condition's pass / fail is the engine's own predicate for that one
    condition, evaluated on that one row (a blank fails a comparison, `not_in` keeps a blank, an earnings exclusion keeps
    a stock with no known date while grouped criteria are on, exactly as `screen.run` runs it);
  * the row's value for each field, and the margin to each threshold (signed: positive = room, negative = short by);
  * a stock the Screener does not hold, or leaves out of every screen (stopped price history), says so;
  * F-16: a screen naming a hidden rating is refused with the owner's sentence and no value is read;
  * MODEL ISOLATION (ADR-005): the kind is model-isolated and a scan kind, DORMANT unless armed on its own
    (UCT_AGENT_DATA_KINDS + UCT_AGENT_ISOLATED + UCT_AGENT_ISOLATED_KINDS + UCT_AGENT_SCAN), served for purpose
    "answer" only, and every row in it carries the `isolated` stamp. Not in production's lists (ships OFF).
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway as gw

KIND = "screen.explain"
_ROW = {"company": "Co", "sector": "Technology", "price": 50.0, "chg_pct_1d": 1.0, "chg_pct_1w": 2.0,
        "chg_pct_1m": 6.0, "chg_pct_3m": 20.0, "adr_pct": 6.0, "market_cap": 5e9, "dollar_vol_30d": 4e7,
        "days_to_earnings": 30, "bars_asof": 20261030, "snapshot_date": "2026-10-31",
        "security_type": "Common Stock"}


@pytest.fixture
def snap(tmp_path, monkeypatch):
    from api.services.screener import query, snapshot_db
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    monkeypatch.delenv("SCREENER_LOGIC_ENABLED", raising=False)
    snapshot_db.init_db()
    query._STALE_GATE_MEMO = None
    rows = [
        dict(_ROW, ticker="ZQAA"),                                                    # passes everything
        dict(_ROW, ticker="ZQAB", adr_pct=3.2, price=8.5),                            # misses ADR and price
        dict(_ROW, ticker="ZQAC", adr_pct=None),                                      # no ADR value
        dict(_ROW, ticker="ZQAD", days_to_earnings=None),                             # no known earnings date
        dict(_ROW, ticker="ZQAE", days_to_earnings=2),                                # reports in 2 days
        dict(_ROW, ticker="ZQAF", sector=None, chg_pct_1m=1.0),                       # no sector, 1M below 1W
        dict(_ROW, ticker="ZQAG", sector="Energy", price=120.0, adr_pct=5.0),         # Energy; ADR exactly 5
    ]
    snapshot_db.upsert_rows(rows)
    yield snapshot_db
    query._STALE_GATE_MEMO = None


@pytest.fixture
def armed(monkeypatch):
    for name, val in ((gw.DATA_ENV, "1"), (gw.SCAN_ENV, "1"), (gw.KINDS_ENV, KIND), (gw.ISOLATED_ENV, "1"),
                      (gw.ISOLATED_KINDS_ENV, KIND)):
        monkeypatch.setenv(name, val)
    gw._reset_for_test(None)
    yield
    gw._reset_for_test(None)


_turns = iter(range(10_000))


def _read(params, purpose="answer"):
    return gw.read(KIND, params, user_id=7, turn_id=f"x-{next(_turns)}", purpose=purpose)


ADR = {"key": "adr_pct", "op": "gt", "min": 5}
PRICE = {"key": "price", "op": "gte", "min": 10}
SPEC = {"filters": [ADR, PRICE], "sort": {"key": "chg_pct_3m", "dir": "desc"}}


def _cond(out, key):
    return next(c for c in out["data"]["conditions"] if c.get("key") == key)


# ── the kind: registered, isolated, dark ─────────────────────────────────────────────────────────

def test_registered_as_a_model_isolated_scan_kind_owned_by_agent_sc():
    gw._reset_for_test(None)
    k = gw.registry().get(KIND)
    assert k is not None and k.category == "scan" and k.owner == "agent-sc" and k.freshness == "periodic"
    assert k.model_isolated is True


@pytest.mark.parametrize("drop", [gw.DATA_ENV, gw.SCAN_ENV, gw.KINDS_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV])
def test_dormant_unless_every_switch_names_it(monkeypatch, snap, armed, drop):
    from api.services.uct_agent.scan import explain
    ran = []
    monkeypatch.setattr(explain, "explain", lambda *a, **k: ran.append(1))
    monkeypatch.delenv(drop)
    gw._reset_for_test(None)
    out = _read({"symbol": "ZQAA", "spec": SPEC})
    assert out["status"] == "refused" and out["data"] is None and ran == []


@pytest.mark.parametrize("purpose", ["scan", "research"])
def test_served_for_the_members_answer_only(snap, armed, purpose):
    out = _read({"symbol": "ZQAA", "spec": SPEC}, purpose=purpose)
    assert out["status"] == "refused" and "never used for research" in out["notes"][0]


def test_not_in_productions_lists_so_it_ships_off():
    from tests.test_uct_agent_data_kinds_allowlist import PROD_ISOLATED_KINDS, PROD_KINDS
    assert KIND not in PROD_KINDS.split(",") and KIND not in PROD_ISOLATED_KINDS.split(",")


@pytest.mark.parametrize("params", [{"spec": SPEC}, {"symbol": "", "spec": SPEC}, {"symbol": "ZQAA,ZQAB", "spec": SPEC},
                                    {"symbol": "ZQ AA", "spec": SPEC}, {"symbol": "ZQAA"}, {"symbol": "ZQAA,", "spec": SPEC},
                                    {"symbol": "ZQAA", "spec": {"filters": [{"key": "nope", "op": "gt", "min": 1}]}}])
def test_a_malformed_request_is_refused_before_admission(snap, armed, params):
    out = _read(params)
    assert out["status"] == "refused" and out["data"] is None
    # nothing was spent: the turn can still read
    t = "same-turn"
    gw.read(KIND, params, user_id=7, turn_id=t, purpose="answer")
    ok = gw.read(KIND, {"symbol": "ZQAA", "spec": SPEC}, user_id=7, turn_id=t, purpose="answer")
    assert ok["status"] == "ok"


# ── the answer ────────────────────────────────────────────────────────────────────────────────────

def test_a_stock_that_passes_every_condition_is_in_the_results_with_values_and_room(snap, armed):
    out = _read({"symbol": "zqaa", "spec": SPEC})
    assert env.validate_envelope(out) == [] and out["status"] == "ok"
    assert out["isolated"] is True and out["data"]["isolated"] is True
    assert out["provider_calls"] == 0 and out["freshness"] == "periodic" and out["source"] == "uct-screener"
    assert out["as_of"] == "2026-10-30T20:00:00Z"
    d = out["data"]
    assert d["symbol"] == "ZQAA" and d["verdict"] == "in" and d["in_results"] is True
    assert (d["passed"], d["failed"], d["unknown"]) == (2, 0, 0)
    adr = _cond(out, "adr_pct")
    assert adr["result"] == "pass" and adr["value"] == 6.0 and adr["margin"] == pytest.approx(1.0)
    assert adr["label"] == "ADR %" and adr["unit"] == "%" and adr["text"] == "ADR % is above 5%"
    assert adr["isolated"] is True                       # every row is stamped (QA F-21)
    price = _cond(out, "price")
    assert price["result"] == "pass" and price["margin"] == pytest.approx(40.0) and price["unit"] == "$"
    assert out["coverage"] == {"evaluated": 2, "answered": 2, "dropped": 0, "not_computable": 0}


def test_a_stock_that_misses_says_which_and_by_how_much(snap, armed):
    out = _read({"symbol": "ZQAB", "spec": SPEC})
    d = out["data"]
    assert d["verdict"] == "out" and d["in_results"] is False and (d["passed"], d["failed"]) == (0, 2)
    adr, price = _cond(out, "adr_pct"), _cond(out, "price")
    assert adr["result"] == "fail" and adr["value"] == 3.2 and adr["margin"] == pytest.approx(-1.8)
    assert price["result"] == "fail" and price["margin"] == pytest.approx(-1.5)


def test_a_blank_value_fails_a_comparison_and_is_said_as_no_value(snap, armed):
    out = _read({"symbol": "ZQAC", "spec": SPEC})
    adr = _cond(out, "adr_pct")
    assert adr["result"] == "fail" and adr["value"] is None and adr["margin"] is None and adr["missing"] is True
    assert out["data"]["verdict"] == "out"


def test_an_exact_threshold_follows_the_engine_operator(snap, armed):
    """ADR exactly 5: `gt 5` fails, `gte 5` passes (margin 0) — the engine's own operator, never a rounding."""
    gt = _cond(_read({"symbol": "ZQAG", "spec": {"filters": [ADR]}}), "adr_pct")
    gte = _cond(_read({"symbol": "ZQAG", "spec": {"filters": [{**ADR, "op": "gte"}]}}), "adr_pct")
    assert gt["result"] == "fail" and gt["margin"] == 0
    assert gte["result"] == "pass" and gte["margin"] == 0


def test_between_gives_the_room_to_the_nearest_edge_or_the_distance_outside(snap, armed):
    band = {"key": "price", "op": "between", "min": 10, "max": 60}
    inside = _cond(_read({"symbol": "ZQAA", "spec": {"filters": [band]}}), "price")
    above = _cond(_read({"symbol": "ZQAG", "spec": {"filters": [band]}}), "price")
    assert inside["result"] == "pass" and inside["margin"] == pytest.approx(10.0)
    assert above["result"] == "fail" and above["margin"] == pytest.approx(-60.0)
    below = _cond(_read({"symbol": "ZQAB", "spec": {"filters": [band]}}), "price")     # price 8.5
    assert below["result"] == "fail" and below["margin"] == pytest.approx(-1.5)


def test_an_upper_bound_gives_room_below_it_or_the_distance_above_it(snap, armed):
    """AUDIT-2 X3: for lt / lte the margin is `threshold - value` (positive = room under the cap)."""
    cap = {"key": "price", "op": "lt", "max": 60}
    under = _cond(_read({"symbol": "ZQAA", "spec": {"filters": [cap]}}), "price")                  # price 50
    over = _cond(_read({"symbol": "ZQAG", "spec": {"filters": [{**cap, "op": "lte"}]}}), "price")  # price 120
    assert under["result"] == "pass" and under["margin"] == pytest.approx(10.0)
    assert over["result"] == "fail" and over["margin"] == pytest.approx(-60.0)


def test_a_condition_the_engine_adds_no_clause_for_passes(snap, armed):
    """AUDIT-2 X6: the whole-market universe renders no WHERE clause, which the engine reads as TRUE."""
    out = _read({"symbol": "ZQAA", "spec": {"filters": [{"key": "universe", "op": "in", "value": "all"}, PRICE]}})
    u = _cond(out, "universe")
    assert u["result"] == "pass" and u["kind"] == "scope"
    assert out["data"]["verdict"] == "in" and out["data"]["failed"] == 0


def test_a_pending_acquisition_is_left_out_of_every_screen(snap, armed, monkeypatch):
    """AUDIT-2 X10: the engine's own deal gate (query.deal_gate's shape) leaves the row out of every screen."""
    from api.services.screener import query
    monkeypatch.setattr(query, "deal_gate", lambda: {"sql": f"{query._DEAL_TICKER_SQL} NOT IN (?)",
                                                      "params": ["ZQAA"], "symbols": ["ZQAA"]})
    d = _read({"symbol": "ZQAA", "spec": SPEC})["data"]
    assert d["verdict"] == "left_out" and d["left_out"] == "deal" and d["in_results"] is False
    other = _read({"symbol": "ZQAG", "spec": {"filters": [PRICE]}})["data"]
    assert other["verdict"] == "in" and other["left_out"] is None


@pytest.mark.parametrize("behind,stale", [(3, True), (1, False), (0, False)])
def test_values_more_than_one_session_behind_are_flagged_stale(snap, armed, monkeypatch, behind, stale):
    """AUDIT-2 X14: `stale` is "more than one NYSE session behind the last close" (screen.sessions_behind)."""
    from api.services.uct_agent.scan import screen
    monkeypatch.setattr(screen, "sessions_behind", lambda day, now=None: behind)
    out = _read({"symbol": "ZQAA", "spec": SPEC})
    assert out["stale"] is stale and env.validate_envelope(out) == []


def test_an_excluded_list_value_keeps_a_blank_and_an_included_one_does_not(snap, armed):
    no_energy = {"key": "sector", "op": "not_in", "values": ["Energy"]}
    only_tech = {"key": "sector", "op": "in", "values": ["Technology"]}
    blank_ex = _cond(_read({"symbol": "ZQAF", "spec": {"filters": [no_energy]}}), "sector")
    blank_in = _cond(_read({"symbol": "ZQAF", "spec": {"filters": [only_tech]}}), "sector")
    energy = _cond(_read({"symbol": "ZQAG", "spec": {"filters": [no_energy]}}), "sector")
    assert blank_ex["result"] == "pass" and blank_ex["value"] is None
    assert blank_in["result"] == "fail"
    assert energy["result"] == "fail" and energy["value"] == "Energy" and energy["margin"] is None


def test_a_field_against_a_field_reads_both_values(snap, armed):
    cmp_ = {"key": "chg_pct_1m", "op": "gt_col", "other": "chg_pct_1w"}
    ok = _cond(_read({"symbol": "ZQAA", "spec": {"filters": [cmp_]}}), "chg_pct_1m")
    bad = _cond(_read({"symbol": "ZQAF", "spec": {"filters": [cmp_]}}), "chg_pct_1m")
    assert ok["result"] == "pass" and ok["other_value"] == 2.0 and ok["margin"] == pytest.approx(4.0)
    assert ok["other_label"] and ok["other"] == "chg_pct_1w"
    assert bad["result"] == "fail" and bad["margin"] == pytest.approx(-1.0)
    below = {"key": "chg_pct_1w", "op": "lt_col", "other": "chg_pct_1m"}          # 1W below 1M
    ok_lo = _cond(_read({"symbol": "ZQAA", "spec": {"filters": [below]}}), "chg_pct_1w")   # 2 vs 6
    bad_lo = _cond(_read({"symbol": "ZQAF", "spec": {"filters": [below]}}), "chg_pct_1w")  # 2 vs 1
    assert ok_lo["result"] == "pass" and ok_lo["margin"] == pytest.approx(4.0)
    assert bad_lo["result"] == "fail" and bad_lo["margin"] == pytest.approx(-1.0)


def test_an_earnings_exclusion_keeps_a_stock_with_no_known_date_when_groups_are_on(snap, armed, monkeypatch):
    """The same H-a rule screen.run runs by (scan/unknowns.py): with grouped criteria on, no known date is KEPT."""
    excl = {"key": "days_to_earnings", "op": "gt", "min": 5}
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    kept = _read({"symbol": "ZQAD", "spec": {"filters": [excl]}})
    c = _cond(kept, "days_to_earnings")
    assert c["result"] == "pass" and c["value"] is None and c["kept_unknown"] is True
    assert kept["data"]["verdict"] == "in"
    soon = _cond(_read({"symbol": "ZQAE", "spec": {"filters": [excl]}}), "days_to_earnings")
    assert soon["result"] == "fail" and soon["margin"] == pytest.approx(-3)
    known = _cond(_read({"symbol": "ZQAA", "spec": {"filters": [excl]}}), "days_to_earnings")   # 30 days out
    assert known["result"] == "pass" and known["kept_unknown"] is False and known["margin"] == pytest.approx(25)
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "0")
    dropped = _read({"symbol": "ZQAD", "spec": {"filters": [excl]}})
    assert _cond(dropped, "days_to_earnings")["result"] == "fail" and dropped["data"]["verdict"] == "out"


def test_a_logic_group_is_decided_by_the_engine_and_its_conditions_are_listed(snap, armed, monkeypatch):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    tree = {"any": [{"key": "price", "op": "gt", "min": 100}, {"key": "adr_pct", "op": "gt", "min": 5.5}]}
    a = _read({"symbol": "ZQAA", "spec": {"filters": [], "logic": tree}})["data"]   # price 50, ADR 6 -> any passes
    b = _read({"symbol": "ZQAB", "spec": {"filters": [], "logic": tree}})["data"]   # price 8.5, ADR 3.2 -> none
    ga = next(c for c in a["conditions"] if c["kind"] == "group")
    assert ga["result"] == "pass" and ga["group"] == "any"
    gb = next(c for c in b["conditions"] if c["kind"] == "group")
    assert gb["result"] == "fail"                      # AUDIT-2 X13: the group's verdict is the engine's, never a pass
    leaves = [c for c in a["conditions"] if c.get("depth", 0) > 0]
    assert [c["result"] for c in leaves] == ["fail", "pass"]
    assert a["verdict"] == "in" and b["verdict"] == "out"


def test_a_ranked_screen_needs_every_ranked_value_and_its_top_n_is_said_not_guessed(snap, armed):
    rank = {"criteria": [{"key": "adr_pct", "weight": 1}], "top_n": 3}
    ok = _read({"symbol": "ZQAA", "spec": {"filters": [PRICE], "rank": rank}})["data"]
    blank = _read({"symbol": "ZQAC", "spec": {"filters": [PRICE], "rank": rank}})["data"]
    r_ok = next(c for c in ok["conditions"] if c["kind"] == "rank")
    r_blank = next(c for c in blank["conditions"] if c["kind"] == "rank")
    assert r_ok["result"] == "pass" and r_blank["result"] == "fail"
    # SC-4 Q4 (was `top_n_checked is False` in SC-3): a stock passing every condition is now placed in the ranked order
    assert ok["top_n"] == 3 and ok["top_n_checked"] is True and ok["rank_place"] == 1
    assert blank["verdict"] == "out" and blank["top_n_checked"] is False and blank["rank_place"] is None


def test_a_stock_the_screener_does_not_hold_says_so_and_decides_nothing(snap, armed):
    out = _read({"symbol": "ZQZZ", "spec": SPEC})
    d = out["data"]
    assert d["verdict"] == "not_in_screener" and d["in_results"] is False
    assert all(c["result"] == "unknown" for c in d["conditions"]) and d["passed"] == d["failed"] == 0
    assert out["as_of"] is None
    assert out["status"] == "partial"                  # AUDIT-2 X15: nothing decided is never an "ok" answer


def test_a_stock_whose_price_history_stopped_is_left_out_of_every_screen(snap, armed):
    snap.upsert_rows([dict(_ROW, ticker=f"ZQB{i}", bars_asof=20261030) for i in range(5)]
                     + [dict(_ROW, ticker="ZQST", bars_asof=20260901)])
    from api.services.screener import query
    query._STALE_GATE_MEMO = None
    d = _read({"symbol": "ZQST", "spec": SPEC})["data"]
    assert d["verdict"] == "left_out" and d["left_out"] == "stale" and d["in_results"] is False


def test_F16_a_screen_naming_a_hidden_rating_is_refused_and_no_value_is_read(snap, armed, monkeypatch):
    from api.services.screener import query
    from api.services.uct_agent.scan import hidden
    ran = []
    monkeypatch.setattr(query, "build_where", lambda *a, **k: ran.append(1))
    out = _read({"symbol": "ZQAA", "spec": {"filters": [{"key": "rs_rank", "op": "gte", "min": 80}]}})
    assert out["status"] == "refused" and out["data"] is None
    assert out["notes"][0] in (hidden.RATINGS_REFUSAL, hidden.FLOW_REFUSAL)
    assert ran == []


def test_F16_is_refused_before_admission_so_the_turns_one_scan_is_not_spent(snap, armed):
    """The hidden-rating refusal is the pre-admission check (precheck), not only the adapter's re-validation."""
    turn = "f16-turn"
    bad = gw.read(KIND, {"symbol": "ZQAA", "spec": {"filters": [{"key": "rs_rank", "op": "gte", "min": 80}]}},
                  user_id=7, turn_id=turn, purpose="answer")
    ok = gw.read(KIND, {"symbol": "ZQAA", "spec": SPEC}, user_id=7, turn_id=turn, purpose="answer")
    assert bad["status"] == "refused" and ok["status"] == "ok"


def test_the_members_own_saved_screen_by_id(snap, armed, monkeypatch):
    from api.services.uct_agent.scan import sources
    monkeypatch.setattr(sources, "read_saved", lambda uid, sid=None: {"id": 4, "name": "ZQ Momentum", "spec": SPEC}
                        if (uid, sid) == (7, 4) else None)
    out = _read({"symbol": "ZQAB", "saved_id": 4})
    assert out["data"]["origin"] == {"source": "saved", "id": 4, "name": "ZQ Momentum", "isolated": True}
    assert out["data"]["verdict"] == "out"


# ── parity: the verdict IS the engine's run ───────────────────────────────────────────────────────

@pytest.mark.parametrize("spec", [
    SPEC,
    {"filters": [{"key": "sector", "op": "not_in", "values": ["Energy"]}, {"key": "adr_pct", "op": "gte", "min": 5}]},
    {"filters": [{"key": "price", "op": "between", "min": 9, "max": 100}, {"key": "chg_pct_1m", "op": "gt_col", "other": "chg_pct_1w"}]},
    {"filters": [{"key": "universe", "op": "in", "value": "uct"}]},
])
def test_in_results_matches_the_engines_own_run_for_every_row(snap, armed, spec):
    from api.services.screener import query
    from api.services.uct_agent.scan import spec as scan_spec
    run = query.run_scan({**scan_spec.validate(spec), "page": 1, "page_size": 500})
    engine = {r["ticker"] for r in run["rows"]}
    for t in ("ZQAA", "ZQAB", "ZQAC", "ZQAD", "ZQAE", "ZQAF", "ZQAG"):
        d = _read({"symbol": t, "spec": spec})["data"]
        assert d["in_results"] is (t in engine), t
        # the conditions agree with the overall verdict (each decided by the engine's predicate on its own)
        decided = [c for c in d["conditions"] if c.get("depth", 0) == 0]
        assert all(c["result"] == "pass" for c in decided) is (t in engine), t
