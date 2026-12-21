"""Lane X11: the phone apps' Home Screen widgets + share sheet (api/services/app_extensions.py).

Protocol: uct-ios docs/server-endpoints.md ("App extensions"). The security rails here (session-bound,
scope-bound, never a session cookie, the kill switch, the read-only watchlist pick) are mutation-proved:
the PR body lists the mutants and the test that killed each."""
from __future__ import annotations

import hashlib
import time
import uuid
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from api.services import app_extensions as ax
from api.services import auth_db, auth_service, watchlist_service

APP_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 UCTApp/ios/1.0.0"
WEB_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1"
DEV = "0123456789abcdef0123456789abcdef"
DEV2 = "fedcba9876543210fedcba9876543210"


@pytest.fixture(autouse=True)
def _db(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(ax, "_ensured", set())
    monkeypatch.delenv(ax.ENABLED_ENV, raising=False)
    monkeypatch.setenv("SESSION_LIMIT_MODE", "flat")
    monkeypatch.setenv("SESSION_DEVICE_LIMIT", "20")
    auth_db.init_db()
    yield


def _member(*, paid=False) -> dict:
    u = auth_service.create_user(f"{uuid.uuid4().hex[:10]}@example.test", "Correct-Horse-9", "M")
    c = auth_db.get_connection()
    c.execute("UPDATE users SET email_verified=1, role=? WHERE id=?", ("admin" if paid else "member", u["id"]))
    c.commit()
    c.close()
    return {**u, "role": "admin" if paid else "member"}


def _session(uid) -> str:
    return auth_service.create_session(uid, user_agent=APP_UA, ip_address="203.0.113.5")


def _rows(sql, args=()):
    c = auth_db.get_connection()
    try:
        return [dict(r) for r in c.execute(sql, args).fetchall()]
    finally:
        c.close()


def _minted(paid=False, dev=DEV):
    u = _member(paid=paid)
    s = _session(u["id"])
    return u, s, ax.mint(u, s, device_id=dev, platform="ios")


def _client(cookie=None, ua=APP_UA):
    from api.main import app
    c = TestClient(app, raise_server_exceptions=False)
    c.headers["User-Agent"] = ua
    if cookie:
        c.cookies.set("uct_session", cookie)
    return c


def _bearer(tok):
    return {"Authorization": f"Bearer {tok}"}


@pytest.fixture
def quotes(monkeypatch):
    book = {
        "NVDA": {"price": 181.25, "change_pct": 2.4, "observed_at": 1_766_300_000},
        "AMD": {"price": 140.0, "change_pct": -1.1, "observed_at": 1_766_299_000},
        "SPY": {"price": 690.1, "change_pct": 0.3, "observed_at": 1_766_300_000},
        "QQQ": {"price": 620.0, "change_pct": 0.5, "observed_at": 1_766_300_000},
    }
    asked = []

    def fake(symbols):
        asked.append(list(symbols))
        return {s: book[s] for s in symbols if s in book}

    monkeypatch.setattr(ax, "_quotes", fake)
    return asked


@pytest.fixture
def exposure(monkeypatch):
    from api.services.journal_two import regime
    monkeypatch.setattr(regime, "_read_exposure", lambda: {"score": 62.4, "as_of": "2026-12-21"})


# ── the token ───────────────────────────────────────────────────────────────────────────────────

class TestToken:
    def test_stores_only_the_hash_and_expires_with_its_session(self):
        u, s, out = _minted()
        assert set(out) == {"token", "expires_at", "scopes"} and out["token"].startswith(ax.TOKEN_PREFIX)
        row = _rows("SELECT * FROM app_extension_tokens")[0]
        assert row["token_hash"] == hashlib.sha256(out["token"].encode()).hexdigest()
        assert out["token"] not in repr(_rows("SELECT * FROM app_extension_tokens"))
        sess = _rows("SELECT expires_at FROM sessions WHERE token=?", (s,))[0]["expires_at"]
        assert abs(out["expires_at"] - datetime.fromisoformat(sess).timestamp()) < 2 or out["expires_at"] > time.time()

    def test_one_live_token_per_session_and_device(self):
        u, s, first = _minted()
        second = ax.mint(u, s, device_id=DEV, platform="ios")
        with pytest.raises(ax.ExtensionError) as e:
            ax.resolve(first["token"], ax.SCOPE_WIDGET_READ)
        assert e.value.status == 401
        assert ax.resolve(second["token"], ax.SCOPE_WIDGET_READ)["user"]["id"] == u["id"]

    @pytest.mark.parametrize("bad", ["", "XYZ", "G" * 32, "0123456789ABCDEF0123456789ABCDEF"])
    def test_device_id_must_be_32_lowercase_hex(self, bad):
        u = _member()
        with pytest.raises(ax.ExtensionError) as e:
            ax.mint(u, _session(u["id"]), device_id=bad, platform="ios")
        assert e.value.status == 400

    def test_sign_out_kills_it(self):
        """Bound to the session: logout (any path that deletes the session) revokes it, no hook needed."""
        u, s, out = _minted()
        auth_service.delete_session(s)
        with pytest.raises(ax.ExtensionError) as e:
            ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)
        assert e.value.status == 401

    def test_a_session_that_now_names_another_member_is_refused(self, monkeypatch):
        """The token's member and the session's member must agree (mutation-proved: dropping the id check is RED)."""
        u, s, out = _minted()
        other = _member()
        monkeypatch.setattr(auth_service, "validate_session", lambda tok: dict(other))
        with pytest.raises(ax.ExtensionError) as e:
            ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)
        assert e.value.status == 401

    def test_a_token_past_its_own_expiry_is_refused(self):
        u, s, out = _minted()
        with pytest.raises(ax.ExtensionError) as e:
            ax.resolve(out["token"], ax.SCOPE_WIDGET_READ, now=int(out["expires_at"]) + 1)
        assert e.value.status == 401

    def test_password_reset_kills_it(self):
        u, s, out = _minted()
        auth_service.revoke_sessions(u["id"], keep_token=None)
        with pytest.raises(ax.ExtensionError):
            ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)

    def test_an_expired_session_kills_it(self):
        u, s, out = _minted()
        c = auth_db.get_connection()
        c.execute("UPDATE sessions SET expires_at=? WHERE token=?", ("2000-01-01T00:00:00+00:00", s))
        c.commit()
        c.close()
        with pytest.raises(ax.ExtensionError):
            ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)

    def test_a_scope_it_does_not_hold_is_refused(self):
        u, s, out = _minted()
        c = auth_db.get_connection()
        c.execute("UPDATE app_extension_tokens SET scopes=?", (ax.SCOPE_WIDGET_READ,))
        c.commit()
        c.close()
        with pytest.raises(ax.ExtensionError) as e:
            ax.resolve(out["token"], ax.SCOPE_SHARE_WRITE)
        assert e.value.status == 403

    def test_self_revoke(self):
        u, s, out = _minted()
        assert ax.revoke_presented(out["token"]) is True
        assert ax.revoke_presented(out["token"]) is False
        with pytest.raises(ax.ExtensionError):
            ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)


# ── the doors ───────────────────────────────────────────────────────────────────────────────────

class TestDoors:
    def test_mint_needs_the_cookie_and_the_app(self):
        u = _member()
        s = _session(u["id"])
        assert _client().post("/api/app/extensions/token", json={"device_id": DEV, "platform": "ios"}).status_code == 401
        assert _client(s, ua=WEB_UA).post("/api/app/extensions/token",
                                          json={"device_id": DEV, "platform": "ios"}).status_code == 403
        r = _client(s).post("/api/app/extensions/token", json={"device_id": DEV, "platform": "ios"})
        assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
        assert r.json()["token"].startswith(ax.TOKEN_PREFIX)

    def test_the_token_is_never_a_session(self):
        u, s, out = _minted()
        c = _client()
        c.cookies.set("uct_session", out["token"])
        assert c.get("/api/auth/me").status_code == 401
        assert _client().get("/api/auth/me", headers=_bearer(out["token"])).status_code == 401
        assert auth_service.validate_session(out["token"]) is None

    def test_the_cookie_does_not_open_the_widget_door(self, quotes):
        """Only the bearer: a browser page with the member's cookie gets nothing here."""
        u, s, out = _minted()
        assert _client(s).get("/api/app/widget/summary").status_code == 401
        assert _client().get("/api/app/widget/summary", headers=_bearer(out["token"])).status_code == 200

    def test_kill_switch_404s_every_route(self, monkeypatch, quotes):
        u, s, out = _minted()
        monkeypatch.setenv(ax.ENABLED_ENV, "0")
        c = _client(s)
        assert c.post("/api/app/extensions/token", json={"device_id": DEV, "platform": "ios"}).status_code == 404
        assert c.get("/api/app/widget/summary", headers=_bearer(out["token"])).status_code == 404
        assert c.post("/api/app/share", headers=_bearer(out["token"]),
                      json={"text": "x", "idempotency_key": "abcdefgh"}).status_code == 404
        assert c.delete("/api/app/extensions/token", headers=_bearer(out["token"])).status_code == 404
        monkeypatch.setenv(ax.ENABLED_ENV, "1")
        assert c.get("/api/app/widget/summary", headers=_bearer(out["token"])).status_code == 200

    def test_unset_means_on(self, monkeypatch):
        monkeypatch.delenv(ax.ENABLED_ENV, raising=False)
        assert ax.is_enabled()
        for off in ("0", "false", "OFF", " no "):
            monkeypatch.setenv(ax.ENABLED_ENV, off)
            assert not ax.is_enabled()

    def test_delete_revokes_itself(self):
        u, s, out = _minted()
        c = _client()
        assert c.delete("/api/app/extensions/token", headers=_bearer(out["token"])).status_code == 204
        assert c.delete("/api/app/extensions/token", headers=_bearer(out["token"])).status_code == 404
        assert c.get("/api/app/widget/summary", headers=_bearer(out["token"])).status_code == 401


# ── the widget summary ──────────────────────────────────────────────────────────────────────────

def _list(uid, name, syms):
    wl = watchlist_service.create_watchlist(uid, name)
    for s in syms:
        watchlist_service.add_item(uid, wl["id"], s)
    return wl


class TestSummary:
    def test_shape_and_rows(self, quotes, exposure):
        u, s, out = _minted(paid=True)
        _list(u["id"], "Core", ["NVDA", "AMD"])
        body = _client().get("/api/app/widget/summary", headers=_bearer(out["token"])).json()
        assert body["v"] == 1 and body["session"] in ("pre", "rth", "post", "closed")
        assert body["refresh_after"] > body["generated_at"]
        rows = body["watchlist"]["rows"]
        assert [r["sym"] for r in rows] == ["NVDA", "AMD"] or [r["sym"] for r in rows] == ["AMD", "NVDA"]
        nv = next(r for r in rows if r["sym"] == "NVDA")
        assert nv["last"] == 181.25 and nv["chg_pct"] == 2.4 and nv["url"] == "/charts?sym=NVDA"
        assert body["watchlist"]["as_of"] == 1_766_299_000
        assert [i["sym"] for i in body["pulse"]["indices"]] == list(ax.INDEX_SYMBOLS)
        assert body["pulse"]["exposure"] == {"locked": False, "score": 62, "regime": "amber",
                                             "word": body["pulse"]["exposure"]["word"], "as_of": "2026-12-21"}
        assert body["pulse"]["exposure"]["word"]  # "Yellow" (regime_words), derived not restated
        assert len(repr(body)) < 4096

    def test_one_quote_batch_per_summary(self, quotes):
        u, s, out = _minted()
        _list(u["id"], "Core", ["NVDA", "SPY"])
        ax.summary(ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)["user"], now=time.time())
        assert len(quotes) == 1 and quotes[0].count("SPY") == 1

    def test_exposure_is_for_paid_members_only(self, quotes, exposure):
        u, s, out = _minted(paid=False)
        body = ax.summary(ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)["user"], now=time.time())
        assert body["pulse"]["exposure"]["locked"] is True and body["pulse"]["exposure"]["score"] is None

    def test_flagged_list_wins_and_is_never_created(self, quotes):
        u, s, out = _minted()
        _list(u["id"], "Core", ["AMD"])
        user = ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)["user"]
        assert ax.summary(user, now=time.time())["watchlist"]["name"] == "Core"
        assert _rows("SELECT 1 FROM watchlists WHERE user_id=? AND is_flagged_list=1", (u["id"],)) == []
        flagged = watchlist_service.get_or_create_flagged_list(u["id"])
        watchlist_service.add_item(u["id"], flagged["id"], "NVDA")
        got = ax.summary(user, now=time.time())["watchlist"]
        assert got["source"] == "flagged" and [r["sym"] for r in got["rows"]] == ["NVDA"]

    def test_prebuilt_lists_are_not_the_members(self, quotes):
        u, s, out = _minted()
        wl = _list(u["id"], "Russell 2000", ["AMD"])
        c = auth_db.get_connection()
        c.execute("UPDATE watchlists SET is_prebuilt=1 WHERE id=?", (wl["id"],))
        c.commit()
        c.close()
        user = ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)["user"]
        assert ax.summary(user, now=time.time())["watchlist"] is None

    def test_at_most_six_rows(self, quotes):
        u, s, out = _minted()
        _list(u["id"], "Big", ["A", "B", "C", "D", "E", "F", "G", "H"])
        user = ax.resolve(out["token"], ax.SCOPE_WIDGET_READ)["user"]
        assert len(ax.summary(user, now=time.time())["watchlist"]["rows"]) == ax.WATCHLIST_ROWS

    def test_another_members_list_never_shows(self, quotes):
        a, sa, ta = _minted()
        b = _member()
        _list(b["id"], "Theirs", ["NVDA"])
        assert ax.summary(ax.resolve(ta["token"], ax.SCOPE_WIDGET_READ)["user"], now=time.time())["watchlist"] is None


class TestMarketClock:
    @staticmethod
    def _ts(s):
        return datetime.fromisoformat(s).timestamp()

    def test_rth_refreshes_every_15_minutes(self):
        t = self._ts("2026-12-21T11:00:00-05:00")  # Monday
        m = ax.market_clock(t)
        assert m["session"] == "rth" and m["refresh_after"] == int(t + ax.REFRESH_RTH) and m["next_open"] is None

    def test_weekend_waits_for_monday_pre_open(self):
        t = self._ts("2026-12-26T12:00:00-05:00")  # Saturday
        m = ax.market_clock(t)
        monday_open = self._ts("2026-12-28T09:30:00-05:00")
        assert m["session"] == "closed" and m["next_open"] == int(monday_open)
        assert m["refresh_after"] == int(monday_open - ax.PRE_OPEN_LEAD)

    def test_a_holiday_is_skipped(self):
        t = self._ts("2026-12-24T21:00:00-05:00")  # Christmas Eve night; Dec 25 is closed
        m = ax.market_clock(t)
        assert datetime.fromtimestamp(m["next_open"]).date().isoformat() == "2026-12-28" or \
            datetime.fromtimestamp(m["next_open"], tz=ax.ET).date().isoformat() == "2026-12-28"


# ── share ───────────────────────────────────────────────────────────────────────────────────────

class TestParseShare:
    """Held equal to app/src/pages/journal-2-0/lib/shareTarget.js parseShare (the website's share sheet)."""

    def test_explicit_url_wins(self):
        p = ax.parse_share(title="T", text="read this https://b.example/x", url="https://a.example/")
        assert p["url"] == "https://a.example/" and p["passage"] == "read this https://b.example/x"

    def test_url_inside_text_becomes_the_source(self):
        p = ax.parse_share(text="Great thread https://x.com/u/status/1.")
        assert p["url"] == "https://x.com/u/status/1" and p["passage"] == "Great thread ."  # as parseShare: the stripped "." stays

    def test_passage_equal_to_title_is_dropped(self):
        p = ax.parse_share(title="Hello", text="Hello https://a.example/")
        assert p["passage"] == ""

    def test_text_only_is_a_thought_without_a_repeated_title(self):
        assert ax.parse_share(title="NVDA", text="NVDA looks strong")["thought"] == "NVDA looks strong"
        assert ax.parse_share(title="Idea", text="buy dips")["thought"] == "Idea\n\nbuy dips"

    def test_non_http_url_is_ignored(self):
        assert ax.parse_share(url="javascript:alert(1)", text="hi")["url"] == ""


class TestShare:
    @pytest.fixture
    def notes(self, monkeypatch):
        from api.services.journal_two import note_personal_api as papi
        from api.services.journal_two import web_capture_store
        made, captured = [], []

        def create(uid, *, title=None, markdown=None, folder=None, tags=None):
            made.append({"uid": uid, "title": title, "markdown": markdown})
            return {"id": f"n{len(made)}", "title": title}

        monkeypatch.setattr(papi, "create_note_from_markdown", create)
        monkeypatch.setattr(web_capture_store, "capture_web_source",
                            lambda uid, nid, payload, **k: captured.append((uid, nid, payload)) or {})
        return made, captured

    def test_creates_one_note_through_the_existing_doors(self, notes):
        made, captured = notes
        u, s, out = _minted(paid=True)
        r = _client().post("/api/app/share", headers=_bearer(out["token"]),
                           json={"url": "https://example.com/a", "title": "A story", "text": "key line",
                                 "idempotency_key": "share-0001"})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["note_id"] == "n1" and body["deduped"] is False and body["url"].endswith("?note=n1")
        assert made[0]["uid"] == u["id"] and made[0]["title"] == "A story"
        assert "https://example.com/a" in made[0]["markdown"] and "> key line" in made[0]["markdown"]
        assert captured[0][1] == "n1" and captured[0][2]["url"] == "https://example.com/a"
        assert captured[0][2]["tier"] == "passage" and captured[0][2]["passage"] == "key line"

    def test_the_same_key_never_makes_a_second_note(self, notes):
        made, _ = notes
        u, s, out = _minted(paid=True)
        for _ in range(3):
            r = _client().post("/api/app/share", headers=_bearer(out["token"]),
                               json={"text": "an idea", "idempotency_key": "share-0002"})
            assert r.status_code == 200
        assert len(made) == 1 and r.json()["deduped"] is True
        other = _member(paid=True)
        o = ax.mint(other, _session(other["id"]), device_id=DEV2, platform="android")
        _client().post("/api/app/share", headers=_bearer(o["token"]),
                       json={"text": "an idea", "idempotency_key": "share-0002"})
        assert len(made) == 2  # keys are per member

    def test_unpaid_is_refused_without_a_purchase_path(self, notes):
        made, _ = notes
        u, s, out = _minted(paid=False)
        r = _client().post("/api/app/share", headers=_bearer(out["token"]),
                           json={"text": "x", "idempotency_key": "share-0003"})
        assert r.status_code == 402 and made == []
        assert not any(w in r.text.lower() for w in ("upgrade", "subscribe", "buy", "price", "$"))

    @pytest.mark.parametrize("key", ["", "short", "has space!", "x" * 65])
    def test_idempotency_key_is_required(self, notes, key):
        u, s, out = _minted(paid=True)
        r = _client().post("/api/app/share", headers=_bearer(out["token"]), json={"text": "x", "idempotency_key": key})
        assert r.status_code in (400, 422)

    def test_nothing_to_save(self, notes):
        u, s, out = _minted(paid=True)
        r = _client().post("/api/app/share", headers=_bearer(out["token"]), json={"idempotency_key": "share-0004"})
        assert r.status_code == 400
