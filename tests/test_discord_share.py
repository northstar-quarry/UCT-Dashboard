"""Send a widget picture to Discord (`api/services/discord_share.py`, `api/routers/discord_share.py`).
Discord is a fake at the module's one HTTP seam; nothing here reaches the network."""
from __future__ import annotations

import io
import json
import time
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from api.middleware.auth_middleware import get_current_user_optional, get_current_user_with_plan
from api.routers import discord_share as door
from api.services import auth_db, discord_share as svc

GUILD, CHAN, OTHER_CHAN, ROLE, BOT_ROLE, WHO, BOT = "900", "111", "222", "901", "902", "4194304000", "555"
TALK = svc.VIEW | svc.SEND | svc.ATTACH | svc.EMBED


class R:
    def __init__(self, status=200, body=None):
        self.status_code, self._body = status, body

    def json(self):
        return self._body


class Discord:
    """Just enough of Discord. Tests change its state, then look at `posts`."""

    def __init__(self):
        self.channel = {"id": CHAN, "type": 0, "name": "dev-chat", "guild_id": GUILD, "permission_overwrites": []}
        self.guild = {"id": GUILD, "name": "UCT Intelligence", "owner_id": "1",
                      "roles": [{"id": GUILD, "permissions": str(TALK)}, {"id": ROLE, "permissions": "0"}, {"id": BOT_ROLE, "permissions": str(svc.MANAGE_WEBHOOKS)}]}
        self.member = {"nick": "Brac", "roles": [], "avatar": None,
                       "user": {"id": WHO, "username": "braczyy", "global_name": "Braczyy", "avatar": "abc"}}
        self.bot = {"roles": [BOT_ROLE], "user": {"id": BOT}}
        self.more = []                                         # other channels and categories of the server
        self.hooks, self.posts, self.calls, self.dead = [], [], [], set()
        self.post_status = 200

    def __call__(self, method, url, **kw):
        path = urlparse(url).path.removeprefix("/api/v10")
        self.calls.append((method, path))
        if path == "/oauth2/token":
            return R(200, {"access_token": "tok"}) if kw["data"]["code"] == "good" else R(400, {})
        if path == "/oauth2/token/revoke":
            return R(200, {})
        if path == "/users/@me":
            return R(200, {"id": BOT} if kw["headers"]["Authorization"].startswith("Bot ") else self.member["user"])
        if path == f"/channels/{CHAN}":
            return R(200, self.channel)
        if path == f"/guilds/{GUILD}":
            return R(200, self.guild)
        if path == f"/guilds/{GUILD}/channels":
            return R(200, [self.channel, *self.more])
        if path == f"/guilds/{GUILD}/members/{BOT}":
            return R(200, self.bot)
        if path.startswith(f"/guilds/{GUILD}/members/"):
            return R(200, self.member) if self.member and path.endswith(WHO) else R(404, {})
        if path == f"/channels/{CHAN}/webhooks":
            if method == "GET":
                return R(200, self.hooks)
            hook = {"id": str(500 + len(self.hooks)), "token": "t", "name": kw["json"]["name"], "user": {"id": BOT}}
            self.hooks.append(hook)
            return R(200, hook)
        if path.startswith("/webhooks/"):
            hid = path.split("/")[2]
            if hid in self.dead:
                self.hooks = [h for h in self.hooks if h["id"] != hid] or [{"id": "7", "token": "x", "name": "someone else"}]
                return R(404, {})
            if self.post_status == 200:
                self.posts.append((json.loads(kw["data"]["payload_json"]), kw["files"]["files[0]"]))
            return R(self.post_status, {"id": "777"})
        return R(403, {})


@pytest.fixture
def discord(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    svc._ensured.clear()
    svc._hooks.clear()
    svc._bot_ids.clear()
    monkeypatch.setenv("DISCORD_SHARE_CLIENT_SECRET", "s")
    monkeypatch.setenv("DISCORD_BOT_TOKEN", "b")
    monkeypatch.setenv("DISCORD_SHARE_SERVERS", GUILD)
    monkeypatch.setattr("api.middleware.auth_middleware.get_user_plan", lambda _uid: "pro")
    fake = Discord()
    monkeypatch.setattr(svc, "_http", fake)
    from api.limiter import limiter
    limiter.reset()
    yield fake
    limiter.reset()


def png(size=(8, 8)):
    b = io.BytesIO()
    Image.new("RGB", size, "red").save(b, "PNG")
    return b.getvalue()


def connect(user="u1"):
    state = parse_qs(urlparse(svc.begin(user)).query)["state"][0]
    return svc.finish(user, "good", state)


def refused(code, *args, **kw):
    with pytest.raises(svc.ShareError) as e:
        svc.send(*args, **kw)
    assert e.value.code == code
    return e.value


def test_the_post_carries_the_members_discord_name_picture_and_the_exact_image(discord):
    connect()
    data = png()
    out = svc.send("u1", CHAN, data, "uct-watchlist.png", " my list @everyone ")
    (payload, (name, sent, kind)), = discord.posts
    assert (payload["username"], payload["content"]) == ("Brac", "my list @everyone")
    assert payload["avatar_url"] == f"{svc.CDN}/avatars/{WHO}/abc.png?size=256"
    assert payload["allowed_mentions"] == {"parse": []}        # nobody is pinged through us
    assert (name, sent, kind) == ("uct-watchlist.png", data, "image/png")
    assert out["url"] == f"https://discord.com/channels/{GUILD}/{CHAN}/777"


def test_connecting_asks_only_who_you_are_and_the_state_works_once_for_its_own_member(discord):
    q = parse_qs(urlparse(svc.begin("u1")).query)
    assert q["scope"] == ["identify"] and q["client_id"] == [svc.DEFAULT_APP_ID]
    state = q["state"][0]
    for user, code in (("u2", "good"),):                       # someone else's session
        with pytest.raises(svc.ShareError):
            svc.finish(user, code, state)
    svc.finish("u1", "good", state)
    assert ("POST", "/oauth2/token/revoke") in discord.calls
    with pytest.raises(svc.ShareError):
        svc.finish("u1", "good", state)


def test_members_may_connect_through_another_app_than_the_bots(discord, monkeypatch):
    monkeypatch.setenv("DISCORD_SHARE_APP_ID", "777")
    assert parse_qs(urlparse(svc.begin("u1")).query)["client_id"] == ["777"]
    connect()
    assert [c["id"] for c in svc.channels_for("u1")["channels"]] == [CHAN]
    svc.send("u1", CHAN, png())
    svc._hooks.clear()
    svc.send("u1", CHAN, png())
    assert len(discord.hooks) == 1 and len(discord.posts) == 2


def test_an_old_state_is_refused(discord, monkeypatch):
    state = parse_qs(urlparse(svc.begin("u1")).query)["state"][0]
    now = time.time()
    monkeypatch.setattr(svc.time, "time", lambda: now + svc.STATE_TTL_S + 5)
    with pytest.raises(svc.ShareError):
        svc.finish("u1", "good", state)


def test_one_discord_account_belongs_to_one_uct_account(discord):
    connect("u1")
    connect("u2")
    assert svc.link_of("u1") is None and svc.link_of("u2")["discord_id"] == WHO


def test_who_cannot_post(discord):
    refused("not_connected", "u1", CHAN, png())
    connect()
    refused("no_channel", "u1", OTHER_CHAN, png())
    refused("bad_image", "u1", CHAN, b"<html>")
    refused("too_long", "u1", CHAN, png(), "", "x" * (svc.MESSAGE_MAX + 1))
    discord.member["communication_disabled_until"] = "2999-01-01T00:00:00+00:00"
    refused("no_permission", "u1", CHAN, png())
    discord.member["communication_disabled_until"] = "2020-01-01T00:00:00+00:00"
    discord.channel["permission_overwrites"] = [{"id": GUILD, "type": 0, "allow": "0", "deny": str(svc.SEND)}]
    refused("no_permission", "u1", CHAN, png())
    assert svc.channels_for("u1") == {"channels": [], "in_server": True, "bot_blocked": False}
    discord.member = None
    refused("not_in_server", "u1", CHAN, png())
    assert svc.channels_for("u1") == {"channels": [], "in_server": False, "bot_blocked": False}
    assert discord.posts == []


def ch(cid, name, position=0, parent=None, kind=0, **over):
    return {"id": cid, "type": kind, "name": name, "guild_id": GUILD, "position": position, "parent_id": parent,
            "permission_overwrites": [{"id": i.strip("_"), "allow": str(a), "deny": str(d)} for i, (a, d) in over.items()]}


def test_every_channel_of_the_server_they_can_post_in_in_discords_own_order(discord):
    connect()
    hide = {f"_{GUILD}": (0, svc.VIEW)}
    discord.more = [ch("20", "Trades", 2, kind=4), ch("10", "Chat", 1, kind=4), ch("21", "alerts", 0, "20"), ch("12", "memes", 5, "10"),
                    ch("11", "main", 3, "10"), ch("13", "voice", 0, "10", kind=2), ch("22", "staff", 1, "20", **hide)]
    got = svc.channels_for("u1")["channels"]
    assert [(c["group"], c["name"]) for c in got] == [("", "dev-chat"), ("Chat", "main"), ("Chat", "memes"), ("Trades", "alerts")]


def test_a_channel_the_bot_cannot_carry_is_not_offered_and_a_bot_without_the_permission_is_named(discord):
    connect()
    discord.more = [ch("11", "main", **{f"_{BOT}": (0, svc.MANAGE_WEBHOOKS)})]
    assert [c["name"] for c in svc.channels_for("u1")["channels"]] == ["dev-chat"]
    discord.bot["roles"] = []
    assert svc.channels_for("u1") == {"channels": [], "in_server": True, "bot_blocked": True}


def test_a_channel_of_another_server_is_refused(discord, monkeypatch):
    connect()
    monkeypatch.setenv("DISCORD_SHARE_SERVERS", "901")
    refused("no_channel", "u1", CHAN, png())
    refused("no_channel", "u1", "../guilds/900", png())


def test_uncharted_territory_is_the_server_unless_told_otherwise(monkeypatch):
    monkeypatch.delenv("DISCORD_SHARE_SERVERS", raising=False)
    assert svc.server_ids() == ["882293203485720596"]


def test_permission_order_role_beats_everyone_member_beats_role_admin_beats_all():
    guild = {"id": "g", "owner_id": "0", "roles": [{"id": "g", "permissions": str(TALK)}, {"id": "r", "permissions": "0"}]}
    member = {"roles": ["r"]}

    def can(*over):
        ch = {"permission_overwrites": [{"id": i, "allow": str(a), "deny": str(d)} for i, a, d in over]}
        return bool(svc.permissions(guild, ch, member, "me") & svc.SEND)
    S = svc.SEND
    assert can() and not can(("g", 0, S)) and can(("g", 0, S), ("r", S, 0))
    assert not can(("g", 0, S), ("r", S, 0), ("me", 0, S)) and can(("r", 0, S), ("me", S, 0))
    guild["roles"][1]["permissions"] = str(svc.ADMIN)
    assert can(("me", 0, S))


def test_the_bots_webhook_is_made_once_reused_and_remade_after_someone_deletes_it(discord):
    connect()
    svc.send("u1", CHAN, png())
    svc._hooks.clear()                                          # a restart
    svc.send("u1", CHAN, png())
    assert len(discord.hooks) == 1
    discord.dead.add("500")
    svc.send("u1", CHAN, png())
    assert len(discord.posts) == 3 and discord.calls.count(("POST", f"/channels/{CHAN}/webhooks")) == 2


def test_slow_mode_holds_a_member_but_not_a_moderator(discord):
    connect()
    discord.channel["rate_limit_per_user"] = 30
    svc.send("u1", CHAN, png())
    assert "slow mode" in refused("slowmode", "u1", CHAN, png()).message
    discord.guild["roles"][0]["permissions"] = str(TALK | svc.MANAGE_MESSAGES)
    svc.send("u1", CHAN, png())


def test_a_send_discord_never_confirmed_is_not_repeated(discord, monkeypatch):
    connect()
    tries = []

    def drop(method, url, **kw):
        if "/webhooks/" in url and method == "POST" and "?wait" in url:
            tries.append(1)
            raise TimeoutError
        return discord(method, url, **kw)
    monkeypatch.setattr(svc, "_http", drop)
    refused("unsure", "u1", CHAN, png())
    assert len(tries) == 1


def test_a_name_discord_would_refuse_is_still_sent():
    out = svc.poster_name({"nick": "Discord Clyde", "user": {}})
    assert "discord" not in out.lower() and "clyde" not in out.lower() and out.replace("\u200b", "") == "Discord Clyde"


# ── the routes ──────────────────────────────────────────────────────────────

def client(user):
    app = FastAPI()
    app.include_router(door.router)
    if user:
        app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
        app.dependency_overrides[get_current_user_optional] = lambda: dict(user)
    return TestClient(app, follow_redirects=False)


PAID, FREE = {"id": "u1", "role": "user", "plan": "pro"}, {"id": "u1", "role": "user", "plan": "free"}


def test_the_whole_trip_over_http(discord):
    c = client(PAID)
    assert c.get("/api/discord-share/status").json() == {"available": True, "linked": False, "name": None, "avatar": None}
    go = c.get("/api/discord-share/connect")
    state = parse_qs(urlparse(go.headers["location"]).query)["state"][0]
    page = c.get("/api/discord-share/callback", params={"code": "good", "state": state})
    assert page.status_code == 200 and "Connected as Braczyy" in page.text
    assert c.get("/api/discord-share/channels").json()["channels"] == [{"id": CHAN, "name": "dev-chat", "group": "", "server": "UCT Intelligence"}]

    def post():
        return c.post("/api/discord-share/send", data={"channel_id": CHAN, "message": "hi"}, files={"image": ("a.png", png(), "image/png")})
    assert post().json()["sent"] is True and discord.posts[0][0]["content"] == "hi"
    assert [post().status_code for _ in range(5)][-1] == 429
    assert c.delete("/api/discord-share/link").json() == {"linked": False} and svc.link_of("u1") is None


def test_the_page_escapes_a_discord_name(discord):
    discord.member["user"]["global_name"] = "<script>x</script>"
    c = client(PAID)
    state = parse_qs(urlparse(c.get("/api/discord-share/connect").headers["location"]).query)["state"][0]
    assert "<script>x" not in c.get("/api/discord-share/callback", params={"code": "good", "state": state}).text


def test_a_signed_out_browser_is_told_to_sign_in_and_nothing_is_connected(discord):
    state = parse_qs(urlparse(svc.begin("u1")).query)["state"][0]
    page = client(None).get("/api/discord-share/callback", params={"code": "good", "state": state})
    assert page.status_code == 401 and "Sign in to UCT" in page.text and svc.link_of("u1") is None


def test_signed_out_free_and_unset(discord, monkeypatch):
    assert client(None).get("/api/discord-share/status").status_code == 401
    assert client(None).post("/api/discord-share/send").status_code == 401
    assert client(FREE).get("/api/discord-share/channels").status_code == 402
    assert client(FREE).get("/api/discord-share/status").json()["available"] is False
    monkeypatch.delenv("DISCORD_SHARE_CLIENT_SECRET")
    assert client(PAID).get("/api/discord-share/status").json()["available"] is False
