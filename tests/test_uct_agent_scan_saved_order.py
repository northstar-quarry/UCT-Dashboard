"""H-b — "run my screen, ranked by X": the order is applied by the Screener over EVERY match before the row cap.

Before the fix `screen.run {saved_id, sort}` dropped the asked-for order without a word: the rows came back in the
saved screen's own order, cut to the limit, and any "top N by X" the Agent then gave was a ranking of that truncated
page. Real screener snapshot + real auth DB (tmp), the real saved_screens service, the real gateway. No model.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway

ME = "admin-1"
_ROW = {"company": "Co", "sector": "Technology", "price": 50.0, "chg_pct_1d": 1.0, "vol_ratio": 1.0,
        "rsi14": 50, "market_cap": 5e9, "bars_asof": 20261030, "snapshot_date": "2026-10-31",
        "security_type": "Common Stock", "avg_dollar_vol_30d": 5e7}
# 120 matches. The saved order is market cap (desc): T00 largest. The asked-for order is 3-month change (desc), and
# its top names (T119, T118, ...) are the SMALLEST caps, so they are never inside the saved order's first 50 rows.
ROWS = [dict(_ROW, ticker=f"T{i:03d}", market_cap=1e10 - i * 1e7, chg_pct_3m=float(i), rsi14=60) for i in range(120)]
# 5 more matches with no 3-month change: a sort lists them last; a weighted rank leaves them out (ranking.py)
ROWS += [dict(_ROW, ticker=f"U{i}", market_cap=2e10 + i, chg_pct_3m=None, rsi14=60) for i in range(5)]
SAVED = {"filters": [{"key": "rsi14", "op": "gte", "min": 50}], "sort": {"key": "market_cap", "dir": "desc"}}


@pytest.fixture
def world(tmp_path, monkeypatch):
    from api.services import auth_db
    from api.services.screener import saved_screens, snapshot_db
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    snapshot_db.init_db()
    snapshot_db.upsert_rows(ROWS)
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    saved_screens.init()
    mine = saved_screens.create(ME, "Momentum", SAVED)
    monkeypatch.setenv("UCT_AGENT_DATA", "1")
    monkeypatch.setenv(gateway.KINDS_ENV, ",".join(gateway.registry().names()))
    monkeypatch.setenv("UCT_AGENT_SCAN", "1")
    gateway._reset_for_test()
    yield mine["id"]
    gateway._reset_for_test()


def _read(kind, params, turn):
    return gateway.read(kind, params, user_id=ME, turn_id=turn, purpose="scan")


def test_repro_saved_screen_ranked_by_another_field_is_the_top_of_every_match(world):
    out = _read("screen.run", {"saved_id": world, "sort": {"key": "chg_pct_3m", "dir": "desc"}, "limit": 4}, "hb-1")
    assert env.validate_envelope(out) == []
    assert out["status"] in ("ok", "partial")
    assert out["data"]["total_matches"] == 125
    # the true top four by 3-month change over all 120 matches, not a re-ranking of the first 50 by market cap
    assert [r["symbol"] for r in out["data"]["rows"]] == ["T119", "T118", "T117", "T116"]
    assert out["data"]["spec"]["filters"] == SAVED["filters"]                # the saved criteria, unchanged
    assert out["data"]["origin"]["order"] == {"sort": {"key": "chg_pct_3m", "dir": "desc"}}
    assert any("across all 125 matches" in n for n in out["notes"])
    # one scan for the whole request: the order costs no second read
    assert _read("screen.run", {"saved_id": world}, "hb-1")["status"] == "refused"


def test_without_an_order_the_saved_order_is_unchanged(world):
    out = _read("screen.run", {"saved_id": world, "limit": 3}, "hb-2")
    assert [r["symbol"] for r in out["data"]["rows"]] == ["U4", "U3", "U2"]
    assert "order" not in out["data"]["origin"]
    assert not any("across all" in n for n in out["notes"])


def test_a_weighted_rank_may_replace_the_saved_order(world):
    rank = {"criteria": [{"key": "chg_pct_3m", "weight": 1}]}
    out = _read("screen.run", {"saved_id": world, "rank": rank, "limit": 2}, "hb-3")
    assert [r["symbol"] for r in out["data"]["rows"]] == ["T119", "T118"]
    assert "sort" not in out["data"]["spec"]
    # AUDIT: the sentence counts the rows actually ranked, never "all N matches"
    assert out["data"]["total_matches"] == 120
    assert any("120 of the saved screen's 125 matches were ranked before any row was cut; 5 more matched but are "
               "missing a ranked value, so they were left out." in n for n in out["notes"]), out["notes"]
    assert not any("across all" in n for n in out["notes"])


@pytest.mark.parametrize("extra,why", [
    ({"sort": {"key": "no_such_field", "dir": "desc"}}, "cannot sort by"),
    ({"sort": {"key": "chg_pct_3m", "dir": "desc"}, "rank": {"criteria": [{"key": "chg_pct_3m", "weight": 1}]}},
     "can't also be sorted"),
    ({"sort": {"key": "rs_rank", "dir": "desc"}}, ""),                          # hidden: the F-16 sentence
])
def test_a_bad_order_is_refused_before_admission_and_spends_nothing(world, extra, why):
    out = _read("screen.run", {"saved_id": world, **extra}, "hb-4")
    assert out["status"] == "refused"
    assert why in out["notes"][0]
    assert _read("screen.run", {"saved_id": world}, "hb-4")["status"] in ("ok", "partial")
