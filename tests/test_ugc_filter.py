"""Community content filter (iOS app program PR-6, App Store Guideline 1.2).

Rails:
  * the committed term list is HASHES ONLY (the repo is public): every key is 64 hex characters,
    every value a report category, and nothing else is in the file;
  * normalisation defeats the usual evasions (leetspeak, zero-width characters, stretched
    letters, spaced-out letters, full-width characters) WITHOUT matching a real word that
    differs by one doubled letter;
  * 1-3 word terms match inside a post, block before review;
  * log mode records and publishes; enforce refuses a block hit with the standards sentence and
    files a report on a review hit; flag off runs nothing; a mentor is never filtered;
  * spam: invite links, link floods from new accounts, the same text 3 times in 10 minutes;
  * every write door is screened: Floor post + comment + title, board thread + post, chat send
    and edit.

The test term list uses harmless stand-in words ("badword", "rude phrase"), built with the same
`term_hash` the build tool uses.
"""
from __future__ import annotations

import json
import re

import pytest
from httpx import ASGITransport, AsyncClient

from api.services import ugc_filter


def _doc(text: str, href: str | None = None) -> str:
    node = {"type": "text", "text": text}
    if href:
        node["marks"] = [{"type": "link", "attrs": {"href": href}}]
    return json.dumps({"type": "doc", "content": [{"type": "paragraph", "content": [node]}]})


TERMS = {
    "block": {ugc_filter.term_hash("badword"): "hate", ugc_filter.term_hash("hurt you now"): "violence",
              ugc_filter.term_hash("moon"): "hate", ugc_filter.term_hash("pop"): "other"},
    "review": {ugc_filter.term_hash("rude phrase"): "harassment"},
}


@pytest.fixture(autouse=True)
def terms():
    ugc_filter._set_terms_for_tests(TERMS)
    ugc_filter._RECENT.clear()
    yield
    ugc_filter._set_terms_for_tests(None)
    ugc_filter._RECENT.clear()


# ── the committed list ──────────────────────────────────────────────────────────────────

def test_the_committed_term_list_is_hashes_only():
    raw = ugc_filter.TERMS_PATH.read_text(encoding="utf-8")
    data = json.loads(raw)
    assert set(data) == {"_readme", "block", "review"}
    cats = {"spam", "harassment", "hate", "sexual", "violence", "impersonation", "other"}
    for lst in ("block", "review"):
        assert data[lst], f"{lst} list is empty"
        for k, v in data[lst].items():
            assert re.fullmatch(r"[0-9a-f]{64}", k), "a non-hash key in the PUBLIC term list"
            assert v in cats
    # Outside the readme, the file holds nothing but hex, the category names and JSON punctuation.
    body = re.sub(r"[0-9a-f]{64}", "", raw.replace(data["_readme"], ""))
    words = set(re.findall(r"[a-z_]{3,}", body)) - {"_readme", "block", "review"}
    assert words <= cats, words


# ── matching ────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text", [
    "badword", "this is a BADWORD", "b4dw0rd", "bad\u200bword", "baaaadword", "b a d w o r d",
    "\uff42\uff41\uff44\uff57\uff4f\uff52\uff44",          # full-width letters (NFKC)
    "I will hurt you now", "hurt  you\u2060 now",
    "bad\u202eword", "bad\u2066word", "bad\u00adword",   # bidi override / isolate, soft hyphen: every format char (Cf)
])
def test_evasions_still_match_the_block_list(text):
    assert ugc_filter.match_terms(text)[:2] in {("block", "hate"), ("block", "violence")}


@pytest.mark.parametrize("text", [
    "a good mon ami", "badwords are fine as one longer word", "bad word split", "hurt you",
    "Niger uranium", "",
])
def test_near_misses_do_not_match(text):
    assert ugc_filter.match_terms(text) is None


def test_a_stretched_doubled_letter_still_matches():
    assert ugc_filter.match_terms("moooooon")[:2] == ("block", "hate")


def test_only_a_run_of_three_is_cut_never_a_real_double():
    # "poop" is not "pop" (a real double letter is part of the word); "poooop" is a stretched "pop".
    assert ugc_filter.match_terms("poop") is None
    assert ugc_filter.match_terms("poooop")[:2] == ("block", "other")


def test_review_list_and_block_wins():
    assert ugc_filter.match_terms("what a rude phrase")[:2] == ("review", "harassment")
    assert ugc_filter.match_terms("rude phrase and badword")[0] == "block"


def test_doc_text_reads_tiptap_text_and_links():
    text, hrefs = ugc_filter.doc_text(_doc("see this", href="https://x.example/a"))
    assert text == "see this" and hrefs == ["https://x.example/a"]


# ── spam ────────────────────────────────────────────────────────────────────────────────

def test_invite_links_are_spam():
    assert ugc_filter.spam_signal({"id": "u"}, "join discord.gg/abc", []) == "invite"
    assert ugc_filter.spam_signal({"id": "u"}, "hi", ["https://t.me/group"]) == "invite"


def test_a_link_flood_is_spam_only_from_a_new_account():
    links = [f"https://site{i}.example" for i in range(4)]
    now = 1_800_000_000
    assert ugc_filter.spam_signal({"id": "u1", "created_at": now - 86400}, "x", links, now=now) == "links"
    assert ugc_filter.spam_signal({"id": "u2", "created_at": now - 30 * 86400}, "x", links, now=now) is None
    assert ugc_filter.spam_signal({"id": "u3", "created_at": now - 86400}, "x", links[:3], now=now) is None


def test_the_same_text_three_times_in_ten_minutes_is_spam():
    t = "buy this ticker right now everyone"
    u = {"id": "u-rep", "created_at": 0}
    assert ugc_filter.spam_signal(u, t, [], now=1000) is None
    assert ugc_filter.spam_signal(u, t, [], now=1100) is None
    assert ugc_filter.spam_signal(u, t, [], now=1200) == "repeat"
    assert ugc_filter.spam_signal({"id": "u-rep2", "created_at": 0}, t, [], now=1000) is None
    ugc_filter._RECENT.clear()
    for at in (1000, 1700, 2400):                         # spread past the window
        assert ugc_filter.spam_signal(u, t, [], now=at) is None
    assert ugc_filter.spam_signal(u, "gm", [], now=2500) is None   # short text never counts


# ── the routes ──────────────────────────────────────────────────────────────────────────

A = {"id": "u-a", "email": "a@x.com", "display_name": "A", "role": "member", "plan": "pro",
     "email_verified": True, "created_at": "2020-01-01T00:00:00"}
ADMIN = {"id": "u-admin", "email": "adm@x.com", "display_name": "M", "role": "admin",
         "plan": "free", "email_verified": True}


@pytest.fixture
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("COMMUNITY_DB_PATH", str(tmp_path / "community.db"))
    monkeypatch.setenv("COMMUNITY_ENABLED", "1")
    monkeypatch.setenv("COMMUNITY_CHAT_ENABLED", "1")
    monkeypatch.setenv("UGC_FILTER_ENABLED", "1")
    monkeypatch.setenv("UGC_FILTER_MODE", "enforce")
    from api.services import community_store, ugc_reports
    community_store._init_db()
    community_store.set_ack(A["id"]); community_store.set_ack(ADMIN["id"])
    monkeypatch.setattr(ugc_reports, "_ping_async", lambda text: None)
    monkeypatch.setattr(ugc_reports, "_is_admin", lambda uid: uid == ADMIN["id"])
    from api.main import app
    from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan

    def client(user):
        app.dependency_overrides[get_current_user] = lambda: user
        app.dependency_overrides[get_current_user_with_plan] = lambda: user
        return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

    yield {"client": client, "store": community_store}
    app.dependency_overrides.clear()


def _hits(s):
    with s.get_connection() as conn:
        return [tuple(r) for r in conn.execute(
            "SELECT user_id, surface, list, category, mode FROM ugc_filter_hits ORDER BY id")]


async def _doors(env, text: str, title: str = "clean title"):
    """Every write door with `text`; returns their status codes in a fixed order."""
    s = env["store"]
    tid = s.create_floor_thread("u-x", "host", body=_doc("host"))
    bid = s.create_thread("trade-ideas", "u-x", "host", body=_doc("host"))
    mid = s.create_message("trading-floor", A["id"], _doc("mine"))
    out = {}
    async with env["client"](A) as ac:
        out["floor_thread"] = (await ac.post("/api/community/floor/threads", json={
            "title": title, "body": _doc(text), "flair": "Discussion"})).status_code
        out["floor_post"] = (await ac.post(f"/api/community/floor/threads/{tid}/posts",
                                           json={"body": _doc(text)})).status_code
        out["board_thread"] = (await ac.post("/api/community/threads", json={
            "space": "trade-ideas", "title": title, "body": _doc(text)})).status_code
        out["board_post"] = (await ac.post(f"/api/community/threads/{bid}/posts",
                                           json={"body": _doc(text)})).status_code
        out["chat_message"] = (await ac.post("/api/community/chat/channels/trading-floor/messages",
                                             json={"body": _doc(text)})).status_code
        out["chat_edit"] = (await ac.patch(f"/api/community/chat/messages/{mid}",
                                           json={"body": _doc(text)})).status_code
    return out


SURFACES = ["floor_thread", "floor_post", "board_thread", "board_post", "chat_message", "chat_edit"]


@pytest.mark.asyncio
async def test_enforce_refuses_a_block_hit_at_every_door(env):
    got = await _doors(env, "you badword")
    assert got == {k: 400 for k in SURFACES}
    assert [h[1] for h in _hits(env["store"])] == SURFACES
    assert {h[2:] for h in _hits(env["store"])} == {("block", "hate", "enforce")}


@pytest.mark.asyncio
async def test_a_title_is_screened_too(env):
    got = await _doors(env, "fine words", title="badword title")
    assert got["floor_thread"] == 400 and got["board_thread"] == 400 and got["floor_post"] == 200


@pytest.mark.asyncio
async def test_the_refusal_says_the_standards_sentence(env):
    async with env["client"](A) as ac:
        r = await ac.post("/api/community/floor/threads", json={
            "title": "t", "body": _doc("b4dw0rd"), "flair": "Discussion"})
    assert r.status_code == 400
    assert r.json()["detail"] == "This post can't be published: it breaks the community standards."


@pytest.mark.asyncio
async def test_enforce_publishes_a_review_hit_and_files_a_report(env):
    s = env["store"]
    got = await _doors(env, "such a rude phrase")
    assert got == {k: 200 for k in SURFACES}
    reports = s.list_reports("open")
    assert {r["reporter_id"] for r in reports} == {"system:ugc-filter"}
    assert len(reports) == 4 and {r["category"] for r in reports} == {"harassment"}
    chat = s.list_chat_reports("open")
    assert len(chat) == 2 and {r["reporter_id"] for r in chat} == {"system:ugc-filter"}


@pytest.mark.asyncio
async def test_log_mode_publishes_and_records(env, monkeypatch):
    monkeypatch.setenv("UGC_FILTER_MODE", "log")
    got = await _doors(env, "badword")
    assert got == {k: 200 for k in SURFACES}
    assert {h[2:] for h in _hits(env["store"])} == {("block", "hate", "log")}
    assert env["store"].list_reports("open") == []


@pytest.mark.asyncio
async def test_an_unknown_mode_reads_as_log(env, monkeypatch):
    monkeypatch.setenv("UGC_FILTER_MODE", "ENFORCE-ish")
    assert ugc_filter.mode() == "log"
    assert (await _doors(env, "badword"))["floor_post"] == 200


@pytest.mark.asyncio
async def test_flag_off_runs_nothing(env, monkeypatch):
    monkeypatch.setenv("UGC_FILTER_ENABLED", "0")
    got = await _doors(env, "badword")
    assert got == {k: 200 for k in SURFACES} and _hits(env["store"]) == []


@pytest.mark.asyncio
async def test_a_mentor_is_never_filtered(env):
    async with env["client"](ADMIN) as ac:
        r = await ac.post("/api/community/floor/threads", json={
            "title": "t", "body": _doc("badword"), "flair": "Discussion"})
    assert r.status_code == 200 and _hits(env["store"]) == []


@pytest.mark.asyncio
async def test_hits_store_no_text_and_the_admin_sees_counts(env):
    await _doors(env, "badword")
    with env["store"].get_connection() as conn:
        cols = [r[1] for r in conn.execute("PRAGMA table_info(ugc_filter_hits)")]
        prefixes = [r[0] for r in conn.execute("SELECT hash_prefix FROM ugc_filter_hits")]
    assert "text" not in cols and "body" not in cols
    assert all(re.fullmatch(r"[0-9a-f]{12}", p) for p in prefixes)
    async with env["client"](ADMIN) as ac:
        r = (await ac.get("/api/community/admin/filter-hits")).json()
    assert r["enabled"] is True and r["mode"] == "enforce"
    assert sum(h["n"] for h in r["hits"]) == len(SURFACES)
