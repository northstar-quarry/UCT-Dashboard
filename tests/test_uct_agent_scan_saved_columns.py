"""S-A (owner live test 2026-12-05: "the table doesn't show what I screened on"): a saved screen run BY ID takes the
columns the caller asks for (the Agent sends the screen's own condition columns), as the criteria-text source already
does. Without them the server answered in the Overview view and every condition's cell was empty. The screen's
conditions, order and rank stay the stored ones; the columns are validated like any spec (a hidden one is refused).
Made-up rows. No model, no provider.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.marketdata import gateway

ME = "admin-1"
_ROW = {"company": "Co", "sector": "Technology", "price": 50.0, "chg_pct_1d": 1.0, "vol_ratio": 1.0, "rsi14": 50,
        "adr_pct": 4.5, "market_cap": 5e9, "bars_asof": 20261030, "snapshot_date": "2026-10-31",
        "security_type": "Common Stock", "avg_dollar_vol_30d": 5e7, "rs_rank": 90, "uct_composite": 88}


@pytest.fixture
def world(tmp_path, monkeypatch):
    from api.services import auth_db
    from api.services.screener import saved_screens, snapshot_db
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    snapshot_db.init_db()
    snapshot_db.upsert_rows([dict(_ROW, ticker=f"T{i:02d}", price=10.0 + i, market_cap=1e9 * (i + 1), rsi14=i)
                             for i in range(30)])
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    saved_screens.init()
    plain = saved_screens.create(ME, "Plain", {"filters": [{"key": "rsi14", "op": "gte", "min": 10}]})
    monkeypatch.setenv("UCT_AGENT_DATA", "1")
    monkeypatch.setenv(gateway.KINDS_ENV, ",".join(gateway.registry().names()))
    monkeypatch.setenv("UCT_AGENT_SCAN", "1")
    gateway._reset_for_test()
    yield {"plain": plain["id"]}
    gateway._reset_for_test()


def _run(params, turn):
    return gateway.read("screen.run", params, user_id=ME, turn_id=turn, purpose="answer")


def _cols(out):
    return set().union(*(set(r) for r in out["data"]["rows"]))


def test_a_saved_screen_by_id_answers_in_the_columns_asked_for(world):
    out = _run({"saved_id": world["plain"], "limit": 5, "columns": ["ticker", "company", "rsi14", "adr_pct", "price"]}, "c1")
    assert out["status"] in ("ok", "partial"), out["notes"]
    assert {"rsi14", "adr_pct", "price"} <= _cols(out)
    assert out["data"]["total_matches"] == 20                       # the stored condition (rsi14 >= 10), not the caller's


def test_without_columns_it_answers_as_before(world):
    out = _run({"saved_id": world["plain"], "limit": 5}, "c2")
    assert out["status"] in ("ok", "partial"), out["notes"]
    assert "adr_pct" not in _cols(out)                               # the default view, exactly as before
    assert out["data"]["total_matches"] == 20


def test_a_hidden_column_asked_for_by_id_is_refused_never_returned(world):
    out = _run({"saved_id": world["plain"], "limit": 5, "columns": ["ticker", "rs_rank"]}, "c3")
    assert out["status"] == "refused"
    assert "rs_rank" not in str(out.get("data"))
