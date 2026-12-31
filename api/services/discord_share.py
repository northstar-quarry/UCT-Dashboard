"""Send a widget picture to a Discord channel under the member's own Discord name (owner 2026-12-30).

WHO POSTS. Discord lets no app write as a member's account, so the UCT Intelligence bot posts through a webhook it
makes in the channel, with the member's server name and picture on the message. Both are read from Discord at send
time and never taken from the browser, so nobody can post under another name.

WHO MAY POST. The member proves which Discord account is theirs once (OAuth, scope `identify`; the token is used for
one read, revoked and never stored). EVERY send then asks Discord again: are they in the server, not timed out, and
may they see, write and attach files in that channel. So they can post exactly where Discord already lets them, and
only in the servers of DISCORD_SHARE_SERVERS.

SETTINGS, read per call. Both of these must be set or the feature answers "not available":
  DISCORD_SHARE_CLIENT_SECRET   the OAuth secret of the app members connect through (DISCORD_SHARE_APP_ID)
  DISCORD_BOT_TOKEN             the bot that posts, of any app (it needs Manage Webhooks and View Channel in each channel)
Optional: DISCORD_SHARE_SERVERS (comma-separated server ids, default: Uncharted Territory), DISCORD_SHARE_APP_ID (default: UCT Intelligence), DISCORD_SHARE_REDIRECT_URI (default: DASHBOARD_URL's).

⛔ Never logged: a token, a code, a webhook URL, the member's message.
"""
from __future__ import annotations

import json
import logging
import os
import re
import secrets
import threading
import time
from datetime import datetime, timezone
from urllib.parse import urlencode

log = logging.getLogger(__name__)

API = "https://discord.com/api/v10"
CDN = "https://cdn.discordapp.com"
DEFAULT_APP_ID = "1474900505917653142"      # UCT Intelligence
DEFAULT_SERVER = "882293203485720596"       # Uncharted Territory
WEBHOOK_NAME = "UCT Intelligence sharing"
STATE_TTL_S = 600
MESSAGE_MAX = 500
MAX_IMAGE_BYTES = 10 * 1024 * 1024          # Discord's own cap for a server without boosts

VIEW, SEND, EMBED, ATTACH = 1 << 10, 1 << 11, 1 << 14, 1 << 15
ADMIN, MANAGE_CHANNELS, MANAGE_MESSAGES, BYPASS_SLOWMODE = 1 << 3, 1 << 4, 1 << 13, 1 << 52
MANAGE_WEBHOOKS = 1 << 29
MEMBER_NEEDS, BOT_NEEDS = VIEW | SEND | ATTACH, VIEW | MANAGE_WEBHOOKS
TEXT_CHANNELS = (0, 5)                      # text, announcement
CATEGORY = 4
SUPPRESS_EMBEDS = 1 << 2

_SCHEMA = """
CREATE TABLE IF NOT EXISTS discord_share_links (
  user_id    TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  avatar     TEXT,
  linked_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS discord_share_states (
  state      TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_discord_share_states_user ON discord_share_states(user_id);
CREATE TABLE IF NOT EXISTS discord_share_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL,
  discord_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_discord_share_log_user ON discord_share_log(user_id, channel_id, created_at);
"""
_ensured: set = set()
_hooks: dict[str, tuple[str, str]] = {}     # channel id -> (webhook id, token); memory only
_hook_lock = threading.Lock()
_bot_ids: dict[str, str] = {}              # bot token -> its user id; memory only


class ShareError(Exception):
    """A refusal the member can read."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


# ── settings ────────────────────────────────────────────────────────────────

def _token() -> str:
    return (os.environ.get("DISCORD_BOT_TOKEN") or "").strip()


def _secret() -> str:
    return (os.environ.get("DISCORD_SHARE_CLIENT_SECRET") or "").strip()


def app_id() -> str:
    return (os.environ.get("DISCORD_SHARE_APP_ID") or "").strip() or DEFAULT_APP_ID


def bot_id() -> str:
    """The bot's own user id. It may belong to another app than the one members connect through."""
    token = _token()
    if token not in _bot_ids:
        r = _bot("GET", "/users/@me")
        if r.status_code != 200:
            raise _busy()
        _bot_ids[token] = str(r.json()["id"])
    return _bot_ids[token]


def server_ids() -> list[str]:
    raw = (os.environ.get("DISCORD_SHARE_SERVERS") or "").strip() or DEFAULT_SERVER
    return list(dict.fromkeys(c.strip() for c in raw.split(",") if c.strip().isdigit()))


def is_configured() -> bool:
    return bool(_secret() and _token() and server_ids())


def redirect_uri() -> str:
    base = ((os.environ.get("DASHBOARD_URL") or "").strip() or "https://uctintelligence.com").rstrip("/")
    return (os.environ.get("DISCORD_SHARE_REDIRECT_URI") or "").strip() or f"{base}/api/discord-share/callback"


# ── storage ─────────────────────────────────────────────────────────────────

def _conn():
    from api.services import auth_db
    conn = auth_db.get_connection()
    if auth_db._DB_PATH not in _ensured:
        conn.executescript(_SCHEMA)
        _ensured.add(auth_db._DB_PATH)
    return conn


def link_of(user_id) -> dict | None:
    conn = _conn()
    try:
        row = conn.execute("SELECT discord_id, name, avatar FROM discord_share_links WHERE user_id = ?",
                           (str(user_id),)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def unlink(user_id) -> None:
    conn = _conn()
    try:
        conn.execute("DELETE FROM discord_share_links WHERE user_id = ?", (str(user_id),))
        conn.commit()
    finally:
        conn.close()


# ── Discord over HTTP (one seam, faked in tests) ────────────────────────────

def _http(method: str, url: str, **kw):
    import httpx
    return httpx.request(method, url, timeout=15.0, **kw)


def _busy() -> ShareError:
    return ShareError(503, "discord_down", "Discord isn’t answering right now. Try again in a minute.")


def _bot(method: str, path: str, **kw):
    """A call as the bot. Raises only when Discord is unreachable, busy or refuses the token itself."""
    try:
        r = _http(method, f"{API}{path}", headers={"Authorization": f"Bot {_token()}"}, **kw)
    except Exception as e:  # noqa: BLE001
        log.warning("[discord-share] %s %s failed: %s", method, path.split("/")[1], type(e).__name__)
        raise _busy() from None
    if r.status_code == 401:
        log.error("[discord-share] Discord refused DISCORD_BOT_TOKEN")
        raise ShareError(503, "not_available", "Sharing to Discord isn’t available right now.")
    if r.status_code == 429 or r.status_code >= 500:
        raise _busy()
    return r


# ── connecting an account ───────────────────────────────────────────────────

def begin(user_id) -> str:
    """The Discord page that asks the member to connect. The state is single-use and theirs alone."""
    if not is_configured():
        raise ShareError(503, "not_available", "Sharing to Discord isn’t available right now.")
    state, now = secrets.token_urlsafe(32), int(time.time())
    conn = _conn()
    try:
        conn.execute("DELETE FROM discord_share_states WHERE created_at < ?", (now - STATE_TTL_S,))
        conn.execute("INSERT INTO discord_share_states VALUES (?, ?, ?)", (state, str(user_id), now))
        conn.commit()
    finally:
        conn.close()
    return "https://discord.com/oauth2/authorize?" + urlencode({
        "client_id": app_id(), "response_type": "code", "scope": "identify",
        "redirect_uri": redirect_uri(), "state": state})


def finish(user_id, code: str, state: str) -> dict:
    """Trade the code for "which account is this", keep that, throw the token away."""
    expired = ShareError(400, "expired", "That took too long. Close this window and connect again.")
    conn = _conn()
    try:
        hit = conn.execute("DELETE FROM discord_share_states WHERE state = ? AND user_id = ? AND created_at >= ?",
                           (state or "", str(user_id), int(time.time()) - STATE_TTL_S)).rowcount
        conn.commit()
    finally:
        conn.close()
    if not hit or not code:
        raise expired
    creds = {"client_id": app_id(), "client_secret": _secret()}
    try:
        r = _http("POST", f"{API}/oauth2/token", data={
            **creds, "grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri()})
        token = r.json().get("access_token") if r.status_code == 200 else None
        if not token:
            log.warning("[discord-share] code exchange refused: HTTP %s", r.status_code)
            raise expired
        me = _http("GET", f"{API}/users/@me", headers={"Authorization": f"Bearer {token}"})
        who = me.json() if me.status_code == 200 else {}
    except ShareError:
        raise
    except Exception as e:  # noqa: BLE001
        log.warning("[discord-share] connect failed: %s", type(e).__name__)
        raise _busy() from None
    try:
        _http("POST", f"{API}/oauth2/token/revoke", data={**creds, "token": token})
    except Exception:  # noqa: BLE001 -- it is not stored, and expires by itself
        pass
    if not str(who.get("id") or "").isdigit():
        raise _busy()
    link = {"discord_id": str(who["id"]), "name": who.get("global_name") or who.get("username") or "Member",
            "avatar": avatar_url(who)}
    conn = _conn()
    try:
        # One Discord account belongs to one UCT account: whoever proved it last.
        conn.execute("DELETE FROM discord_share_links WHERE discord_id = ? OR user_id = ?",
                     (link["discord_id"], str(user_id)))
        conn.execute("INSERT INTO discord_share_links VALUES (?, ?, ?, ?, ?)",
                     (str(user_id), link["discord_id"], link["name"], link["avatar"], int(time.time())))
        conn.commit()
    finally:
        conn.close()
    return link


def avatar_url(user: dict, member: dict | None = None, guild_id: str = "") -> str:
    uid = str(user.get("id"))
    if member and member.get("avatar"):
        return f"{CDN}/guilds/{guild_id}/users/{uid}/avatars/{member['avatar']}.png?size=256"
    if user.get("avatar"):
        return f"{CDN}/avatars/{uid}/{user['avatar']}.png?size=256"
    return f"{CDN}/embed/avatars/{(int(uid) >> 22) % 6}.png"


# ── who may post where ──────────────────────────────────────────────────────

def permissions(guild: dict, channel: dict, member: dict, uid: str) -> int:
    """Discord's documented order: roles, then the channel's @everyone, role and member overwrites."""
    if str(guild.get("owner_id")) == uid:
        return ~0
    gid, mine = str(guild["id"]), {str(r) for r in member.get("roles") or []}
    perms = 0
    for role in guild.get("roles") or []:
        if str(role["id"]) == gid or str(role["id"]) in mine:
            perms |= int(role["permissions"])
    if perms & ADMIN:
        return ~0
    over = {str(o["id"]): (int(o["allow"]), int(o["deny"])) for o in channel.get("permission_overwrites") or []}
    allow, deny = over.get(gid, (0, 0))
    perms = (perms & ~deny) | allow
    allow = deny = 0
    for rid in mine - {gid}:
        a, d = over.get(rid, (0, 0))
        allow, deny = allow | a, deny | d
    perms = (perms & ~deny) | allow
    allow, deny = over.get(uid, (0, 0))
    return (perms & ~deny) | allow


def _timed_out(member: dict) -> bool:
    until = member.get("communication_disabled_until")
    if not until:
        return False
    try:
        return datetime.fromisoformat(str(until).replace("Z", "+00:00")) > datetime.now(timezone.utc)
    except ValueError:
        return True


def _server(gid: str, discord_id: str) -> dict | None:
    """The server and this member of it (None = not a member), from Discord now. None = the bot is not in the server."""
    g = _bot("GET", f"/guilds/{gid}")
    m = _bot("GET", f"/guilds/{gid}/members/{discord_id}")
    if g.status_code != 200 or m.status_code not in (200, 404):
        log.warning("[discord-share] server %s: HTTP %s, member HTTP %s", gid, g.status_code, m.status_code)
        return None
    return {"guild": g.json(), "member": m.json() if m.status_code == 200 else None}


def _member_perms(server: dict, channel: dict, discord_id: str) -> int:
    member = server["member"]
    if not member or member.get("pending") or _timed_out(member):
        return 0
    return permissions(server["guild"], channel, member, discord_id)


def _discord_order(channels: list) -> list[tuple[dict, str]]:
    """(channel, its category's name) in the order Discord's own list shows them."""
    cats = {str(c["id"]): c for c in channels if c.get("type") == CATEGORY}

    def key(c):
        cat = cats.get(str(c.get("parent_id")))
        return ((1, int(cat.get("position") or 0), int(cat["id"])) if cat else (0, 0, 0),
                int(c.get("position") or 0), int(c["id"]))
    return [(c, (cats.get(str(c.get("parent_id"))) or {}).get("name") or "")
            for c in sorted((c for c in channels if c.get("type") in TEXT_CHANNELS), key=key)]


def channels_for(user_id) -> dict:
    """Where this member may post AND the bot can carry it. `bot_blocked`: they may post, the bot may not anywhere."""
    link = _need_link(user_id)
    uid, out, in_server, allowed = link["discord_id"], [], False, 0
    for gid in server_ids():
        server = _server(gid, uid)
        if not server or not server["member"]:
            continue
        in_server = True
        listed = _bot("GET", f"/guilds/{gid}/channels")
        bot = _bot("GET", f"/guilds/{gid}/members/{bot_id()}")
        if listed.status_code != 200 or bot.status_code != 200:
            log.warning("[discord-share] server %s: channels HTTP %s, bot HTTP %s", gid, listed.status_code, bot.status_code)
            raise _busy()
        for channel, group in _discord_order(listed.json()):
            if _member_perms(server, channel, uid) & MEMBER_NEEDS != MEMBER_NEEDS:
                continue
            allowed += 1
            if permissions(server["guild"], channel, bot.json(), bot_id()) & BOT_NEEDS == BOT_NEEDS:
                out.append({"id": str(channel["id"]), "name": channel["name"], "group": group,
                            "server": server["guild"]["name"]})
    if allowed and not out:
        log.error("[discord-share] the bot needs Manage Webhooks and View Channel")
    return {"channels": out, "in_server": in_server, "bot_blocked": bool(allowed and not out)}


def _need_link(user_id) -> dict:
    if not is_configured():
        raise ShareError(503, "not_available", "Sharing to Discord isn’t available right now.")
    link = link_of(user_id)
    if not link:
        raise ShareError(409, "not_connected", "Connect your Discord account first.")
    return link


# ── sending ─────────────────────────────────────────────────────────────────

def _hook(channel_id: str) -> tuple[str, str]:
    """This channel's webhook: remembered, else the one the bot already made, else a new one."""
    with _hook_lock:
        if channel_id in _hooks:
            return _hooks[channel_id]
        r = _bot("GET", f"/channels/{channel_id}/webhooks")
        found = None
        if r.status_code == 200:
            mine = bot_id()
            found = next((h for h in r.json() if h.get("token") and h.get("name") == WEBHOOK_NAME
                          and str((h.get("user") or {}).get("id")) == mine), None)
            if not found:
                r = _bot("POST", f"/channels/{channel_id}/webhooks", json={"name": WEBHOOK_NAME})
                found = r.json() if r.status_code == 200 else None
        if not found:
            log.error("[discord-share] no webhook in channel %s: HTTP %s (the bot needs Manage Webhooks)",
                      channel_id, r.status_code)
            raise ShareError(503, "bot_permission", "The UCT bot isn’t allowed to post in that channel yet.")
        _hooks[channel_id] = (str(found["id"]), found["token"])
        return _hooks[channel_id]


def poster_name(member: dict) -> str:
    """The member's name in that server. Discord refuses a webhook name holding "discord" or "clyde"."""
    user = member.get("user") or {}
    name = str(member.get("nick") or user.get("global_name") or user.get("username") or "").strip()
    name = re.sub(r"(?i)(d)(iscord)|(c)(lyde)", lambda m: "\u200b".join(g for g in m.groups() if g), name)
    return name[:80] or "UCT member"


def _slowmode(user_id, channel: dict, perms: int) -> None:
    wait = int(channel.get("rate_limit_per_user") or 0)
    if not wait or perms & (MANAGE_CHANNELS | MANAGE_MESSAGES | BYPASS_SLOWMODE):
        return
    conn = _conn()
    try:
        last = conn.execute("SELECT MAX(created_at) FROM discord_share_log WHERE user_id = ? AND channel_id = ?",
                            (str(user_id), str(channel["id"]))).fetchone()[0]
    finally:
        conn.close()
    left = wait - (int(time.time()) - last) if last else 0
    if left > 0:
        raise ShareError(429, "slowmode", f"This channel is in slow mode. Try again in {left} seconds.")


def check_png(data: bytes) -> None:
    import io

    from PIL import Image
    try:
        with Image.open(io.BytesIO(data)) as img:
            ok = img.format == "PNG"
            img.verify()
    except Exception:  # noqa: BLE001
        ok = False
    if not ok:
        raise ShareError(400, "bad_image", "That picture couldn’t be read. Take it again.")


def send(user_id, channel_id: str, data: bytes, filename: str = "", message: str = "") -> dict:
    link = _need_link(user_id)
    message = (message or "").strip()
    if len(message) > MESSAGE_MAX:
        raise ShareError(400, "too_long", f"Keep the message under {MESSAGE_MAX} characters.")
    check_png(data)
    no_channel = ShareError(404, "no_channel", "That channel isn’t available.")
    if not re.fullmatch(r"[0-9]{1,20}", channel_id or ""):
        raise no_channel
    r = _bot("GET", f"/channels/{channel_id}")
    channel = r.json() if r.status_code == 200 else {}
    gid = str(channel.get("guild_id") or "")
    if gid not in server_ids() or channel.get("type") not in TEXT_CHANNELS:
        raise no_channel
    server = _server(gid, link["discord_id"])
    if not server:
        raise _busy()
    member = server["member"]
    if not member:
        raise ShareError(403, "not_in_server", f"You’re not in the {server['guild']['name']} Discord.")
    perms = _member_perms(server, channel, link["discord_id"])
    if perms & MEMBER_NEEDS != MEMBER_NEEDS:
        raise ShareError(403, "no_permission", "You can’t post pictures in that channel.")
    _slowmode(user_id, channel, perms)

    payload = {"username": poster_name(member), "avatar_url": avatar_url(member["user"], member, gid),
               "content": message, "allowed_mentions": {"parse": []}}
    if not perms & EMBED:
        payload["flags"] = SUPPRESS_EMBEDS
    safe = re.sub(r"[^A-Za-z0-9._-]+", "-", filename or "")[-100:].strip("-.") or "uct.png"
    r = None
    for _ in range(2):     # a second go only when somebody deleted the webhook in Discord
        hid, token = _hook(channel_id)
        try:
            r = _http("POST", f"{API}/webhooks/{hid}/{token}?wait=true", data={"payload_json": json.dumps(payload)},
                      files={"files[0]": (safe, data, "image/png")})
        except Exception as e:  # noqa: BLE001 -- it may have arrived: never send it twice by ourselves
            log.warning("[discord-share] send failed: %s", type(e).__name__)
            raise ShareError(502, "unsure", "Discord didn’t confirm it. Check the channel before you send it again.") from None
        if r.status_code != 404:
            break
        with _hook_lock:
            _hooks.pop(channel_id, None)
    if r.status_code == 413:
        raise ShareError(413, "too_big", "That picture is too big for Discord.")
    if r.status_code == 429 or r.status_code >= 500:
        raise _busy()
    if r.status_code != 200:
        log.warning("[discord-share] Discord refused a send: HTTP %s", r.status_code)
        raise ShareError(502, "refused", "Discord didn’t accept it. Try again.")
    mid = str(r.json().get("id") or "")
    conn = _conn()
    try:
        conn.execute("INSERT INTO discord_share_log (user_id, discord_id, channel_id, message_id, created_at) "
                     "VALUES (?, ?, ?, ?, ?)", (str(user_id), link["discord_id"], channel_id, mid, int(time.time())))
        conn.commit()
    finally:
        conn.close()
    return {"sent": True, "channel": channel["name"], "url": f"https://discord.com/channels/{gid}/{channel_id}/{mid}"}
