"""Lane X13: an account deletion erases the member's AI Search history (ai_search_member.db), and a restored backup of
that store replays the same purge.

Before this, `ai_search_member.db` (threads + turns, saved answers, deep research jobs, briefings) was listed in the
census ledger as "UNPURGED member data": a deleted member's AI conversations outlived the account. Now
`member_store_erasure.purge_user` reaches it (the one call `account_purge.purge_user_data` already makes), and
`account_tombstones.STORE_REPLAYS["ai_search_member"]` re-runs it on a restored copy.
"""
from __future__ import annotations

import sqlite3

import pytest

GONE, STAYS = "member-gone-0001", "member-stays-0002"


def _reset_stores():
    from api.services import ai_search_briefings, ai_search_deep, ai_search_member as mem
    mem._reset_for_tests()
    for mod in (ai_search_deep, ai_search_briefings):
        if hasattr(mod, "_reset_for_tests"):
            mod._reset_for_tests()
        elif hasattr(mod, "_INIT_DONE"):
            mod._INIT_DONE = False


@pytest.fixture(autouse=True)
def _fresh_store_state():
    # The stores remember "schema made" per process. Leaving that set after this test's temp file is gone makes the
    # NEXT test's store (on its own path) skip its schema: "no such table". Reset on both sides.
    _reset_stores()
    yield
    _reset_stores()


def _seed(tmp_path, monkeypatch) -> str:
    from api.services import ai_search_briefings, ai_search_deep, ai_search_member as mem
    path = str(tmp_path / "ai_search_member.db")
    monkeypatch.setenv("AI_SEARCH_MEMBER_DB_PATH", path)
    mem._reset_for_tests()
    for mod in (ai_search_deep, ai_search_briefings):
        if hasattr(mod, "_reset_for_tests"):
            mod._reset_for_tests()
        else:
            monkeypatch.setattr(mod, "_INIT_DONE", False, raising=False)
    for uid in (GONE, STAYS):
        assert mem.save_thread(uid, f"t-{uid}", [{"q": f"q {uid}", "a": f"a {uid}"}, {"q": "q2", "a": "a2"}])["ok"]
        assert mem.save_answer(uid, {"answer_id": f"ans-{uid}", "q": "q", "answer": "an answer"})
    ai_search_deep._ensure_init()
    ai_search_briefings._ensure_init()
    conn = sqlite3.connect(path)
    for uid in (GONE, STAYS):
        conn.execute("INSERT INTO ais_deep_jobs (job_id, user_id, query, status) VALUES (?, ?, 'q', 'done')",
                     (f"job-{uid}", uid))
        conn.execute("INSERT INTO ais_briefings (briefing_id, user_id, query) VALUES (?, ?, 'q')", (f"b-{uid}", uid))
    conn.commit()
    conn.close()
    return path


def _counts(path, uid):
    conn = sqlite3.connect(path)
    try:
        out = {t: conn.execute(f"SELECT COUNT(*) FROM {t} WHERE user_id = ?", (uid,)).fetchone()[0]
               for t in ("ais_threads", "ais_saved", "ais_deep_jobs", "ais_briefings")}
        out["ais_turns"] = conn.execute("SELECT COUNT(*) FROM ais_turns WHERE thread_id = ?",
                                        (f"t-{uid}",)).fetchone()[0]
        return out
    finally:
        conn.close()


def test_the_live_purge_erases_the_member_and_keeps_the_other(tmp_path, monkeypatch):
    from api.services import member_store_erasure as mse
    path = _seed(tmp_path, monkeypatch)
    full = {"ais_threads": 1, "ais_saved": 1, "ais_deep_jobs": 1, "ais_briefings": 1, "ais_turns": 2}
    assert _counts(path, GONE) == full and _counts(path, STAYS) == full          # non-vacuity: both seeded
    rep = mse._purge_live_store(mse.BY_NAME["ai_search_member"], GONE)
    assert rep["ok"], rep
    assert rep["rows_deleted"] == {"ais_turns": 2, "ais_saved": 1, "ais_deep_jobs": 1, "ais_briefings": 1,
                                   "ais_threads": 1}
    assert _counts(path, GONE) == {k: 0 for k in full}
    assert _counts(path, STAYS) == full


def test_a_restored_copy_replays_the_purge(tmp_path, monkeypatch):
    from api.services import account_tombstones as at
    path = _seed(tmp_path, monkeypatch)
    assert "ai_search_member" in at.STORE_REPLAYS and "ai_search_member" in at.STORE_MEMBERS
    conn = sqlite3.connect(path)
    try:
        assert at.STORE_MEMBERS["ai_search_member"](conn) == sorted([GONE, STAYS])
        out = at.STORE_REPLAYS["ai_search_member"](conn, [GONE])
        assert out["errors"] == [] and out["still_present"] == [] and out["replayed"] == [GONE]
        assert out["rows_deleted"] == 6
        assert at.STORE_MEMBERS["ai_search_member"](conn) == [STAYS]
    finally:
        conn.close()
    assert _counts(path, GONE)["ais_turns"] == 0 and _counts(path, STAYS)["ais_turns"] == 2


def test_the_store_is_backed_up_so_it_must_have_a_replay():
    from api.services import account_tombstones as at, member_store_erasure as mse, store_backup
    backed = {s.name for s in store_backup.STORES}
    for store in mse.STORES:
        if store.name in backed:
            assert store.name in mse.BACKED_UP and store.name in at.STORE_REPLAYS, store.name
