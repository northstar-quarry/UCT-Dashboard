"""The Screener's reads on a web FOLLOWER (2026-12-24): the same answer as the leader's, or the leader's own.

Why: every Screener request went to the leader process, so an evening of its background work held up a member's first
list (45 first opens: 2.1 s in the middle, 15.6 s at worst). A scan needs two facts only the leader holds, the live
sweep's receipt and the buyout set: `screener/shared_state.py` and the saved set carry them over.
"""
import json
import os
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
from api.routers import screener as screener_mod
from api.services import deal_status, web_follower_proxy as wfp, web_roles
from api.services.screener import live_tier, on_lists, query, shared_state, snapshot_db as db

PAID = {"id": "u1", "role": "member", "plan": "pro"}
LOW = {"filters": [{"key": "price", "op": "gte", "min": 5}], "sort": {"key": "price", "dir": "desc"}}
ASKS = {
    "/api/screener/scan": LOW,
    "/api/screener/scan/batch": {"specs": [LOW, {"filters": []}]},
    "/api/screener/count/batch": {"specs": [LOW, {"filters": []}]},
    "/api/screener/analyze": {"asks": [{"kind": "number", "spec": LOW, "stat": "count"}]},
}
#: The same reads behind an address of their own.
GETS = ("/api/screener/on-lists",)
ON_A_LIST = {"base_matches": ",cup-with-handle,", "rs_rank": 85, "above_50sma": 1, "dollar_vol_30d": 5e7}


@pytest.fixture(autouse=True)
def pod(tmp_path, monkeypatch):
    """One volume, two processes: `be(role)` is the switch, and a follower remembers nothing the leader's memory holds."""
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SCREENER_LIVE_TIER_ENABLED", "1")
    monkeypatch.setattr(shared_state, "_root", lambda: str(tmp_path / "shared"))
    monkeypatch.setattr(deal_status, "enabled", lambda: True)
    monkeypatch.setattr(deal_status, "names_cold", lambda: False)
    monkeypatch.setattr(deal_status, "screener_excludes", lambda: {"PIN"})
    monkeypatch.setattr(deal_status, "hand_list", lambda: frozenset())
    monkeypatch.setattr(deal_status, "mirror_list", lambda: frozenset())
    monkeypatch.setattr(query, "_spawn", lambda fn: fn())
    query._reset_deal_memo()
    db.init_db()
    db.upsert_rows([{"ticker": t, "price": p, "security_type": "Stock", "snapshot_date": "2026-12-24", **more}
                    for t, p, more in (("AAA", 100.0, ON_A_LIST), ("BBB", 50.0, {}), ("PIN", 30.0, ON_A_LIST))])
    on_lists.forget()
    monkeypatch.setattr(live_tier, "_LAST_RECEIPT", None)
    monkeypatch.setattr(live_tier, "_EFFECTIVE_COLUMNS", None)
    monkeypatch.setattr(web_roles, "_role", "leader")

    def be(role):
        monkeypatch.setattr(web_roles, "_role", role)
        if role == "follower":
            monkeypatch.setattr(live_tier, "_LAST_RECEIPT", None)
            monkeypatch.setattr(live_tier, "_EFFECTIVE_COLUMNS", None)
            query._reset_deal_memo()
            on_lists.forget()
    yield be
    query._reset_deal_memo()


def _sweep(monkeypatch, columns=("price", "chg_pct"), **over):
    """The leader's half minute: a cycle that recomputed these columns."""
    receipt = live_tier._blank_receipt(**{"as_of": 1_798_140_000.0, "rows_written": 3, "duration_ms": 1.0,
                                          "columns_not_recomputed": ("rvol",), **over})

    def ran():
        live_tier._EFFECTIVE_COLUMNS = tuple(columns)
        return receipt
    monkeypatch.setattr(live_tier, "run_sweep", ran)
    monkeypatch.setattr(live_tier, "_LAST_WORK", [])
    try:
        live_tier.sweep_job()
    except KeyError:                       # the log line reads fields only a real cycle fills in; the receipt is kept first
        pass


def _post(url):
    app = FastAPI()
    app.include_router(screener_mod.router)
    app.dependency_overrides[get_current_user] = lambda: dict(PAID)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(PAID)
    return TestClient(app).get(url) if url in GETS else TestClient(app).post(url, json=ASKS[url])


def _handed(r):
    return r.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


def test_every_read_post_has_a_question_here():
    assert set(ASKS) == set(wfp.READ_POSTS) and set(GETS) <= set(wfp.FOLLOWER_ROUTES)


@pytest.mark.parametrize("url", [*ASKS, *GETS])
def test_a_follower_says_exactly_what_the_leader_says(pod, monkeypatch, url):
    _sweep(monkeypatch)
    lead = _post(url)
    assert lead.status_code == 200 and not _handed(lead), lead.text
    pod("follower")
    monkeypatch.setattr(deal_status, "screener_excludes", lambda: pytest.fail("a follower built the buyout set"))
    follow = _post(url)
    assert follow.status_code == 200 and not _handed(follow)
    assert follow.json() == lead.json()
    if url.endswith("/scan"):              # what is compared is not empty: the pinned stock is out, the live block is said
        said = lead.json()
        assert [r["ticker"] for r in said["rows"]] == ["AAA", "BBB"]
    if url in GETS:
        assert list(lead.json()["on"]) == ["AAA"]


def test_the_live_facts_cross_over_whole(pod, monkeypatch):
    _sweep(monkeypatch)
    lead = json.loads(json.dumps(query.live_tier_state()))
    assert lead["state"] == "on" and lead["columns"] == ["price", "chg_pct"] and lead["as_of"] == 1_798_140_000.0
    pod("follower")
    assert json.loads(json.dumps(query.live_tier_state())) == lead


def test_a_cycle_that_failed_is_said_too(pod, monkeypatch):
    _sweep(monkeypatch)
    monkeypatch.setattr(live_tier, "run_sweep", lambda: 1 / 0)
    monkeypatch.setattr(live_tier, "_LAST_WORK", [])
    with pytest.raises(ZeroDivisionError):
        live_tier.sweep_job()
    pod("follower")
    assert live_tier.last_receipt()["skipped_reason"] == "error"


@pytest.mark.parametrize("url", [*ASKS, *GETS])
@pytest.mark.parametrize("missing", ["receipt", "buyouts"])
def test_without_one_of_the_leaders_facts_the_leader_answers(pod, monkeypatch, url, missing):
    _sweep(monkeypatch)
    query._deal_excludes()
    assert os.path.exists(query._deal_last_path())
    os.remove(query._deal_last_path() if missing == "buyouts" else
              os.path.join(shared_state._root(), live_tier.SHARED_NAME + ".json"))
    assert not _handed(_post(url)), "the leader never hands anything over"
    if missing == "buyouts":
        os.remove(query._deal_last_path()) if os.path.exists(query._deal_last_path()) else None
    pod("follower")
    assert _handed(_post(url))


def test_a_switched_off_fact_is_not_waited_for(pod, monkeypatch):
    monkeypatch.setenv("SCREENER_LIVE_TIER_ENABLED", "0")
    monkeypatch.setattr(deal_status, "enabled", lambda: False)
    pod("follower")
    assert not query.another_process_must_answer()
    assert not _handed(_post("/api/screener/scan"))


def test_an_old_buyout_set_is_served_and_the_leader_is_asked_for_a_new_one(pod, monkeypatch):
    query._save_deal_last({"PIN"})
    said = json.load(open(query._deal_last_path(), encoding="utf-8"))
    said["at"] = time.time() - query.DEAL_GATE_MAX_AGE_S - 5
    json.dump(said, open(query._deal_last_path(), "w", encoding="utf-8"))
    pod("follower")
    assert query._deal_excludes() == {"PIN"} and query._deal_excludes() == {"PIN"}
    pod("leader")
    monkeypatch.setattr(deal_status, "screener_excludes", lambda: {"PIN", "NEW"})
    query.refresh_what_was_asked_for()
    pod("follower")
    assert query._deal_excludes() == {"PIN", "NEW"}
    pod("leader")                          # the note is down: the next tick starts nothing
    monkeypatch.setattr(query, "warm_deal_gate", lambda: pytest.fail("nobody asked"))
    query.refresh_what_was_asked_for()


def test_a_name_a_release_adds_is_out_before_the_leader_saves_a_new_set(pod, monkeypatch):
    # 2026-12-27: the leader saves nothing while company names are cold, so eight screens still listed CZR and XIFR.
    query._save_deal_last({"PIN"})
    monkeypatch.setattr(deal_status, "hand_list", lambda: frozenset({"BRK.B"}))
    monkeypatch.setattr(deal_status, "mirror_list", lambda: frozenset({"PC"}))
    pod("follower")
    assert query._deal_excludes() == {"PIN", "BRK-B", "PC"}
    assert set(query.deal_gate()["symbols"]) == {"PIN", "BRK-B", "PC"}


def test_a_fresh_set_asks_for_nothing(pod):
    query._save_deal_last({"PIN"})
    pod("follower")
    assert query._deal_excludes() == {"PIN"}
    assert not os.path.exists(os.path.join(shared_state._root(), "want-" + query.DEAL_GATE_ASK))


def test_one_process_writes_and_reads_nothing(pod, monkeypatch):
    pod("solo")
    _sweep(monkeypatch)
    assert live_tier.last_receipt()["rows_written"] == 3
    assert not os.path.exists(shared_state._root())
    assert not query.another_process_must_answer()


def test_a_file_that_cannot_be_read_is_a_missing_fact(pod, monkeypatch):
    _sweep(monkeypatch)
    pod("follower")
    assert live_tier.last_receipt()
    with open(os.path.join(shared_state._root(), live_tier.SHARED_NAME + ".json"), "w", encoding="utf-8") as fh:
        fh.write("{half a")
    assert live_tier.last_receipt() is None and query.another_process_must_answer()


def test_the_leaders_tick_looks_for_the_note():
    src = open(os.path.join(os.path.dirname(__file__), "..", "api", "main.py"), encoding="utf-8").read()
    tick = src[src.index("def _run_live_tier():"):src.index('id="screener_live_tier"')]
    assert "refresh_what_was_asked_for()" in tick and tick.index("refresh_what_was_asked_for()") < tick.index("live_tier.sweep_job()")
