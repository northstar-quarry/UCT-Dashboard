"""review-6504 #10 — a board REPLACED in another window must never be reverted by this window's pending autosave.

The scenario (two monitors, the desktop app plus a browser): window A has an autosave pending (500 ms, up to 3.5 s
while input continues) when window B applies a template. A's save names the revision it loaded at, so the server
refuses it (409, ``write_pref_checked``) instead of writing A's old board over B's. A then ADOPTS the server's board
and keeps its own refused board in Version History (``POST /api/workspace/doc/supersede``) without touching the
board. The client half (detect the replacement, adopt, re-seed) is ``app/src/hooks/usePreferences.adopt.test.jsx``.

REAL auth router, REAL workspace router, REAL document store (a SQLite file in ``tmp_path``); only the identity is
substituted. Rails: the two-writer race, a stale keepalive/beacon that never reads its answer, an old client that
sends no base, one tab saving alone, and the supersede route's own refusals.
"""
from __future__ import annotations

import json
import re
import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import auth as auth_router
from api.services import auth_service
from api.services import workspace_doc_store as wds
from tests.authclients import authorize

LAYOUT = "charts_workspace_layout"
ACTIVE = "charts_active_template"
GROUPS = "charts_workspace_groups"


def board(*ids, tf="D"):
    return json.dumps({"version": 2, "cols": 24, "widgets": [
        {"id": i, "type": "chart", "x": 0, "y": 0, "w": 12, "h": 20, "color": "A", "opts": {"tf": tf}} for i in ids]})


def pointer(i):
    return json.dumps({"id": i, "name": f"L{i}", "scope": "user"})


def _member():
    return {"id": f"lc-{uuid.uuid4().hex[:12]}", "email": "lc@example.test", "role": "member", "plan": "free"}


@pytest.fixture
def armed(tmp_path, monkeypatch):
    monkeypatch.setattr(wds, "_DB_PATH", str(tmp_path / "workspace_docs.db"))
    monkeypatch.setenv(wds.ENABLED_ENV, "1")
    return tmp_path / "workspace_docs.db"


def _client(user):
    from api.routers import workspace_doc
    from api.services import auth_db
    auth_db.init_db()
    app = FastAPI()
    app.include_router(auth_router.router)
    app.include_router(workspace_doc.router)
    authorize(app, user)
    return TestClient(app)


def _read(client):
    r = client.get("/api/auth/preferences")
    assert r.status_code == 200
    m = re.search(r"\bv=(\d+)", r.headers.get("X-Workspace-Doc") or "")
    return r.json(), (int(m.group(1)) if m else 0)


def _save(client, key, value, base):
    body = {"key": key, "value": value}
    if base is not None:
        body["base_version"] = base
    return client.post("/api/auth/preferences", json=body)


def _apply_template(client, prefs):
    """Window B's template apply, exactly as ``boardDocument.commitBoardDocument`` sends it."""
    head = client.get("/api/workspace/doc").json()["version"]
    r = client.post("/api/workspace/doc/apply", json={"board": "charts", "base_version": head, "prefs": prefs})
    assert r.status_code == 200, r.text
    return r.json()["version"]


def _supersede(client, value, base, key=LAYOUT):
    return client.post("/api/workspace/doc/supersede", json={"key": key, "value": value, "base_version": base})


def _history(client):
    return client.get("/api/workspace/doc/versions").json()["versions"]


def _setup(user, **prefs):
    """The member's board as it stands, with its first document copy taken (a 409 implies one exists)."""
    for k, v in prefs.items():
        auth_service.set_user_preference(user["id"], k, v)
    wds.ensure_snapshot(user["id"], auth_service.get_user_preferences)


# ═══ the two-writer race ══════════════════════════════════════════════════════
def test_a_template_applied_in_B_is_not_reverted_by_As_pending_autosave_and_As_board_is_kept_in_history(armed):
    user = _member()
    a, b = _client(user), _client(user)
    _setup(user, **{LAYOUT: board("w-chart", "w-watchlist"), ACTIVE: pointer(1)})
    _, rev_a = _read(a)
    _read(b)
    template = board("t1", "t2", "t3")
    _apply_template(b, {LAYOUT: template, ACTIVE: pointer(2)})

    # A's timer (or its pagehide flush) fires its WHOLE old board, a timeframe press included
    stale = board("w-chart", "w-watchlist", tf="W")
    r = _save(a, LAYOUT, stale, rev_a)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "workspace_conflict"
    assert auth_service.get_user_preferences(user["id"])[LAYOUT] == template

    # A re-reads (adopts) and keeps its refused board in the history only
    prefs, head = _read(a)
    assert prefs[LAYOUT] == template
    k = _supersede(a, stale, head)
    assert k.status_code == 200, k.text
    body = k.json()
    assert body["kept"] is True and body["kept_version"] == head + 1 and body["version"] == head + 2

    # the board is still exactly what B chose, in BOTH stores
    assert auth_service.get_user_preferences(user["id"])[LAYOUT] == template
    prefs, rev = _read(a)
    assert prefs[LAYOUT] == template and json.loads(prefs[ACTIVE])["id"] == 2 and rev == head + 2
    hist = {v["version"]: v for v in _history(a)}
    assert hist[head + 1]["source"] == "superseded"
    assert hist[head + 2]["source"] == "adopted" and hist[head + 2]["restored_from"] is None   # pins nothing
    kept_doc = a.get(f"/api/workspace/doc/versions/{head + 1}").json()["doc"]
    assert kept_doc["prefs"][LAYOUT] == stale                                  # A's change is recoverable
    assert hist[head + 2]["content_sha256"] == hist[head]["content_sha256"]    # the head is B's board, byte for byte


def test_B_keeps_saving_after_A_kept_its_board_in_history(armed):
    """The history entry moves the head by two without changing a value, so B's next save on its own base commits."""
    user = _member()
    a, b = _client(user), _client(user)
    _setup(user, **{LAYOUT: board("w1"), ACTIVE: pointer(1)})
    _, rev_a = _read(a)
    _read(b)
    v_b = _apply_template(b, {LAYOUT: board("t1"), ACTIVE: pointer(2)})
    assert _save(a, LAYOUT, board("w1", tf="W"), rev_a).status_code == 409
    _, head = _read(a)
    assert _supersede(a, board("w1", tf="W"), head).json()["kept"] is True
    r = _save(b, LAYOUT, board("t1", tf="60"), v_b)                            # B moves on from where it was
    assert r.status_code == 200, r.text
    assert auth_service.get_user_preferences(user["id"])[LAYOUT] == board("t1", tf="60")
    # ...and so does B's next template apply (it reads the head first)
    _apply_template(b, {LAYOUT: board("t9"), ACTIVE: pointer(3)})


def test_restoring_the_kept_version_brings_As_board_back(armed):
    user = _member()
    a, b = _client(user), _client(user)
    _setup(user, **{LAYOUT: board("w1"), ACTIVE: pointer(1)})
    _, rev_a = _read(a)
    _apply_template(b, {LAYOUT: board("t1"), ACTIVE: pointer(2)})
    stale = board("w1", tf="W")
    assert _save(a, LAYOUT, stale, rev_a).status_code == 409
    _, head = _read(a)
    kept = _supersede(a, stale, head).json()
    r = a.post("/api/workspace/doc/restore", json={"version": kept["kept_version"], "base_version": kept["version"]})
    assert r.status_code == 200, r.text
    assert auth_service.get_user_preferences(user["id"])[LAYOUT] == stale


# ═══ a stale keepalive / beacon: it cannot read a 409, so the server alone must refuse it ════════════════════════
def test_a_stale_pagehide_save_that_never_reads_its_answer_changes_nothing(armed):
    user = _member()
    a, b = _client(user), _client(user)
    _setup(user, **{LAYOUT: board("w1"), ACTIVE: pointer(1)})
    _, rev_a = _read(a)
    _apply_template(b, {LAYOUT: board("t1"), ACTIVE: pointer(2)})
    before = [(v["version"], v["content_sha256"]) for v in _history(b)]
    _save(a, LAYOUT, board("w1", tf="W"), rev_a)                              # fire and forget: nobody reads it
    assert auth_service.get_user_preferences(user["id"])[LAYOUT] == board("t1")
    assert [(v["version"], v["content_sha256"]) for v in _history(b)] == before   # not even a history row
    prefs, _ = _read(b)
    assert prefs[LAYOUT] == board("t1")


# ═══ an old client that sends no base ═════════════════════════════════════════
def test_an_old_client_without_a_base_saves_as_before_on_a_key_no_revision_aware_client_wrote(armed):
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w0")})
    r = _save(c, LAYOUT, board("w1"), None)
    assert r.status_code == 200 and r.json() == {"ok": True}
    r = _save(c, LAYOUT, board("w2"), None)                                     # last writer wins, as before
    assert r.status_code == 200
    assert auth_service.get_user_preferences(user["id"])[LAYOUT] == board("w2")
    assert not [v for v in _history(c) if v["source"] == "superseded"]


# ═══ one tab saving alone sees no change ══════════════════════════════════════
def test_a_single_tab_saving_rapidly_never_conflicts_and_never_grows_a_superseded_entry(armed):
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w1"), ACTIVE: pointer(1)})
    _, rev = _read(c)
    for tf in ("W", "M", "60", "D", "W"):
        r = _save(c, LAYOUT, board("w1", tf=tf), rev)
        assert r.status_code == 200, r.text
        rev = r.json()["version"]
    assert auth_service.get_user_preferences(user["id"])[LAYOUT] == board("w1", tf="W")
    assert {v["source"] for v in _history(c)} <= {"migration", "write"}


# ═══ the supersede route's own refusals ═══════════════════════════════════════
def test_R3_the_other_window_saving_again_before_the_supersede_still_keeps_the_refused_board(armed):
    """review-6508 #3: the head moved between this window's re-read and its supersede (the desktop app writes the board
    on every symbol switch). The refused board is kept all the same, on the head as it is NOW."""
    user = _member()
    a, b = _client(user), _client(user)
    _setup(user, **{LAYOUT: board("w1"), ACTIVE: pointer(1)})
    _, rev_a = _read(a)
    v_b = _apply_template(b, {LAYOUT: board("t1"), ACTIVE: pointer(2)})
    stale = board("w1", tf="W")
    assert _save(a, LAYOUT, stale, rev_a).status_code == 409
    _, reread = _read(a)
    assert _save(b, LAYOUT, board("t1", tf="60"), v_b).status_code == 200      # B again, before A's supersede
    r = _supersede(a, stale, reread)
    assert r.status_code == 200 and r.json()["kept"] is True, r.text
    kept = a.get(f"/api/workspace/doc/versions/{r.json()['kept_version']}").json()["doc"]["prefs"]
    assert kept[LAYOUT] == stale and kept[ACTIVE] == pointer(2)
    assert auth_service.get_user_preferences(user["id"])[LAYOUT] == board("t1", tf="60")   # B's newest board stands
    prefs, _ = _read(a)
    assert prefs[LAYOUT] == board("t1", tf="60")


def test_supersede_naming_a_version_AHEAD_of_the_head_is_409_and_writes_nothing(armed):
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w1")})
    _, rev = _read(c)
    before = _history(c)
    r = _supersede(c, board("w9"), rev + 5)
    assert r.status_code == 409 and r.json()["detail"]["error"] == "version_conflict"
    assert _history(c) == before


def test_supersede_is_rate_limited_per_member_and_says_when_to_retry(armed, monkeypatch):
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w1")})
    now = [1_800_000_000]
    monkeypatch.setattr(wds, "_clock", lambda: now[0])
    _, rev = _read(c)
    assert _supersede(c, board("w2"), rev).json()["kept"] is True
    n = len(_history(c))
    now[0] += wds.SUPERSEDE_MIN_INTERVAL_S - 3
    r = _supersede(c, board("w3"), rev)
    assert r.status_code == 429
    assert r.json()["detail"] == {"error": "too_soon", "retry_after": 3} and r.headers["Retry-After"] == "3"
    assert len(_history(c)) == n                                                   # nothing written
    now[0] += 3
    assert _supersede(c, board("w3"), rev).json()["kept"] is True
    other = _member()                                                              # another member is not held by it
    co = _client(other)
    _setup(other, **{LAYOUT: board("o1")})
    _, rev_o = _read(co)
    assert _supersede(co, board("o2"), rev_o).json()["kept"] is True


def test_R2_4_the_kept_board_lookups_use_an_index_not_a_scan_of_every_version_body(armed, monkeypatch):
    """review-6508 round 2, R2-4: the rate-limit lookup (inside BEGIN IMMEDIATE) and kept_versions read through
    idx_workspace_doc_source; neither may SCAN the member's versions (their bodies sit on overflow pages).
    The statements checked are the ones the store RUNS (traced), not a copy of them."""
    import contextlib
    user = _member()
    _setup(user, **{LAYOUT: board("w1")})
    seen = []
    real = wds._connect

    def traced():
        conn = real()
        conn.set_trace_callback(seen.append)
        return conn
    monkeypatch.setattr(wds, "_connect", traced)
    head = wds.history(user["id"], "charts", 1)[0]["version"]
    assert wds.keep_superseded(user["id"], LAYOUT, board("w2"), base_version=head)["kept"] is True
    wds.kept_versions(user["id"], "charts")
    monkeypatch.setattr(wds, "_connect", real)
    lookups = [q for q in seen if q.lstrip().upper().startswith("SELECT") and "'superseded'" in q]
    assert len(lookups) == 2, lookups                                   # the rate limit + the list
    with contextlib.closing(real()) as conn:
        names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}
        assert "idx_workspace_doc_source" in names
        conn.executescript(wds._SCHEMA)                                 # idempotent: a second connect changes nothing
        for q in lookups:
            plan = " | ".join(str(r[-1]) for r in conn.execute("EXPLAIN QUERY PLAN " + q))
            assert "idx_workspace_doc_source" in plan and "TEMP B-TREE" not in plan, (q, plan)


def test_the_head_copy_pins_nothing_against_retention(armed):
    """review-6508 #6: an automatic door must not pin an old version forever (a restore's `restored_from` does)."""
    import contextlib
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w1")})
    _, rev = _read(c)
    r = _supersede(c, board("w2"), rev).json()
    with contextlib.closing(wds._connect()) as conn:
        protected = wds._protected_versions(conn, user["id"], wds.BOARD_CHARTS, r["version"])
    assert rev not in protected and r["kept_version"] not in protected


def test_the_kept_entry_stays_listed_after_the_newest_50_move_past_it(armed):
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w1")})
    _, rev = _read(c)
    kept_v = _supersede(c, board("w-kept"), rev).json()["kept_version"]
    _, rev = _read(c)
    for i in range(55):                                                            # a busy board: one version per save
        r = _save(c, LAYOUT, board("w1", tf=f"x{i}"), rev)
        assert r.status_code == 200
        rev = r.json()["version"]
    plain = [v["version"] for v in c.get("/api/workspace/doc/versions?limit=50").json()["versions"]]
    listed = c.get("/api/workspace/doc/versions?limit=50&kept=1").json()["versions"]
    assert kept_v not in plain
    assert kept_v in [v["version"] for v in listed]
    assert [v["version"] for v in listed] == sorted((v["version"] for v in listed), reverse=True)
    assert listed[0]["version"] == rev                                              # the head still comes first


def test_supersede_of_the_value_the_head_already_holds_keeps_nothing(armed):
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w1")})
    _, rev = _read(c)
    r = _supersede(c, board("w1"), rev)
    assert r.status_code == 200 and r.json()["kept"] is False and r.json()["version"] == rev
    assert len(_history(c)) == 1


def test_supersede_refuses_a_non_board_key_and_a_value_the_schema_refuses(armed):
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w1")})
    _, rev = _read(c)
    assert _supersede(c, "x", rev, key="joystick_hub").status_code == 400       # its own schema refuses it
    assert _supersede(c, "on", rev, key="alert_sound").status_code == 400       # a valid value, but not a board key
    assert c.post("/api/workspace/doc/supersede", json={"key": LAYOUT, "base_version": rev}).status_code == 422
    assert len(_history(c)) == 1


def test_supersede_is_held_to_the_board_size_bound_like_every_board_door(armed):
    from api.services import board_bound
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w1")})
    _, rev = _read(c)
    huge = board(*[f"w{i}" for i in range(board_bound.MAX_BOARD_WIDGETS + 1)])
    r = _supersede(c, huge, rev)
    assert r.status_code == 400
    assert len(_history(c)) == 1


def test_supersede_on_a_tombstoned_board_keeps_nothing(armed):
    user = _member()
    c = _client(user)
    _setup(user, **{LAYOUT: board("w1")})
    _, rev = _read(c)
    t = c.delete(f"/api/workspace/doc?base_version={rev}")
    assert t.status_code == 200
    head = t.json()["version"]
    r = _supersede(c, board("w9"), head)
    assert r.status_code == 200 and r.json()["kept"] is False


def test_supersede_is_one_member_only(armed):
    alice, bob = _member(), _member()
    ca, cb = _client(alice), _client(bob)
    _setup(alice, **{LAYOUT: board("a1")})
    _setup(bob, **{LAYOUT: board("b1")})
    _, rev_a = _read(ca)
    _read(cb)
    assert _supersede(ca, board("a9"), rev_a).json()["kept"] is True
    assert [v["source"] for v in _history(cb)] == ["migration"]
    assert auth_service.get_user_preferences(bob["id"])[LAYOUT] == board("b1")


def test_the_store_function_is_atomic_and_append_only(armed):
    """Both rows land in one transaction: a failure in the second append leaves neither."""
    user = _member()
    wds.write(user["id"], wds.BOARD_CHARTS, wds.doc_from_prefs({LAYOUT: board("w1")}), base_version=0)
    real = wds._append
    calls = []

    def boom(c, uid, bid, version, **kw):
        calls.append(kw["source"])
        if kw["source"] == "adopted":
            raise RuntimeError("disk full")
        return real(c, uid, bid, version, **kw)

    import unittest.mock as um
    with um.patch.object(wds, "_append", boom):
        with pytest.raises(RuntimeError):
            wds.keep_superseded(user["id"], LAYOUT, board("w9"), base_version=1)
    assert calls == ["superseded", "adopted"]
    assert [v["version"] for v in wds.history(user["id"])] == [1]
