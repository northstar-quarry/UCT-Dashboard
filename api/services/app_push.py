"""Native push for the UCT phone apps (iOS app program PR-8, website-build-spec section 2).

The iOS app is a WKWebView shell, and WKWebView has no Web Push. So a member who turns on
notifications inside the app hands the site an APNs device token, and alerts reach that phone
through Apple (`api/services/apns.py`). The Android app (its twin) hands over an FCM registration
token instead, and alerts reach it through Google (`api/services/fcm.py`, platform 'android').
This module owns the member side of that channel:

  * `app_push_devices`  one row per phone (token hash is the key, the token is needed to send);
  * `app_push_prefs`    one row per (member, category) the member turned OFF or ON explicitly;
  * `app_push_settings` the member's quiet hours and the Time Sensitive downgrade;
  * register / unregister / list, OWNER-scoped (every statement carries `user_id`);
  * `send_to_user`      the send, with pruning by Apple's answer (runs on the executor);
  * `dispatch`          the app-only channel (`alert_taxonomy/channels.py` kind `app_push`).
    Alerts go through `push_fanout.dispatch`, which calls this AND web push, with dedupe.
  * `send_direct`       one notification the MEMBER sends to their own phones (Send to my phone,
    `api/services/send_to_phone.py`): not an alert, so no category, no quiet hours, no sound.

⛔ NEVER BLOCKS OR RAISES INTO THE ALERT PATH (the `web_push` rule): `dispatch` reads env and
submits to this module's own two-thread executor; the DB read and every HTTP/2 POST run there.

DARK: `APP_PUSH_ENABLED` (read per call, unset = off). Off: the routes 404 before identity,
`dispatch` returns False before touching the database, and no executor thread is created.
INERT WITHOUT KEYS: see `apns.config` and `fcm.config` (one log line per process each). Each
platform needs its own sender: an iOS row is sent only with APNs configured, an Android row only
with FCM configured, and `register` refuses `platform='android'` while FCM is not configured.

CATEGORIES (closed set, `CATEGORIES`): what a member can switch per kind of notification
(plan v2 section 6.2). `community` (replies and mentions) is OFF until the member turns it on;
every other category is on by default. `price_alerts` and `scan_alerts` are Time Sensitive (they
break through Focus) unless the member downgrades them. Quiet hours hold back every category but
`account_security`; the alert still lands in the in-app bell.

⛔ Logs never carry a device token; the table keeps it because APNs needs it to send.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import Optional

_logger = logging.getLogger(__name__)

ENABLED_ENV = "APP_PUSH_ENABLED"
#: Phones one member may register (the web push cap). The oldest is dropped past this.
MAX_DEVICES_PER_USER = 10
PLATFORMS = ("ios", "android")

#: category -> (default on, label shown in Settings, time sensitive, APNs priority, expiry seconds[, has_sender])
#: `has_sender: False` = nothing sends it yet, so Settings does not offer its switch (`has_sender()` below).
CATEGORIES: dict[str, dict] = {
    "price_alerts":     {"default": True,  "label": "Price alerts", "ts": True, "priority": 10, "ttl": 15 * 60},
    "scan_alerts":      {"default": True,  "label": "Setup, indicator and S7 alerts", "ts": True, "priority": 10, "ttl": 15 * 60},
    "catalysts":        {"default": True,  "label": "Watchlist catalysts", "ts": False, "priority": 10, "ttl": 2 * 3600},
    "calendar":         {"default": True,  "label": "Earnings and economic calendar", "ts": False, "priority": 10, "ttl": 2 * 3600},
    "morning_wire":     {"default": True,  "label": "Morning Wire published", "ts": False, "priority": 10, "ttl": 6 * 3600},
    "uct20":            {"default": True,  "label": "UCT 20 changes", "ts": False, "priority": 10, "ttl": 6 * 3600},
    # No sender yet: push_fanout maps breadth/regime/exposure here, but no deliver_alert_payload caller uses those sources
    # and the S7 regime-change trigger is in-app only (`regime_change.CHANNELS_FIXED == ("in_app",)`). Audit round 3, T-4.
    "market_regime":    {"default": True,  "label": "Breadth and exposure shifts", "ts": False, "priority": 10, "ttl": 6 * 3600,
                         "has_sender": False},
    "awareness":        {"default": True,  "label": "Compass noticed", "ts": False, "priority": 10, "ttl": 6 * 3600},
    "study_reminders":  {"default": True,  "label": "Study reminders", "ts": False, "priority": 5, "ttl": 24 * 3600},
    "community":        {"default": False, "label": "Community replies and mentions", "ts": False, "priority": 5, "ttl": 24 * 3600},
    # No sender yet: only the member's own "Send a test" push uses it (`api/routers/app_push.py`); with the switch hidden,
    # `get_prefs` reads it as its default (on), so the test always goes out. The day a new-device sign-in push is built, its PR deletes this flag. Audit round 3, T-4.
    "account_security": {"default": True,  "label": "Account and security", "ts": False, "priority": 10, "ttl": 24 * 3600,
                         "has_sender": False},
}
DEFAULT_CATEGORY = "scan_alerts"


def has_sender(category: str) -> bool:
    """Does anything send this category yet? A category whose `has_sender` is False is left out of every list a member
    sees (Settings > Notifications reads `/api/app/push/prefs` and `/config` `available`), so the app never offers a
    switch that cannot fire (App Store 2.3.1; top-tier audit round 2, R-6). Absent means True. The sender's own PR
    flips its category's flag to True (or deletes the key) in the same change that wires the send."""
    meta = CATEGORIES.get(category)
    if not meta or meta.get("has_sender", True) is False:
        return False
    # Lane P: Morning Wire, UCT 20 and Community are sent by `push_senders`. Its kill switch turning one off also takes
    # the switch out of Settings, so the sender and the switch answer to ONE authority.
    from api.services import push_senders
    if category in push_senders.CATEGORIES:
        return push_senders.has_sender(category)
    return True


def offered_categories() -> dict[str, dict]:
    """The categories a member is shown a switch for, in CATEGORIES order."""
    return {c: m for c, m in CATEGORIES.items() if has_sender(c)}


def category_on(user_id, category) -> bool:
    """The member's switch for one kind of notification (their choice, else the kind's default). ONE answer for every
    leg that asks: the phones (`send_to_user`), browser push (`web_push.send_to_user`) and the bell rows `push_senders`
    writes. The switches are set in Settings > Notifications on the website and the desktop app
    (`/api/notifications/kinds`) and in the phone app (`/api/app/push/prefs`): the same rows."""
    return bool(get_prefs(user_id)["categories"].get(category_of(category), False))
#: Never held back by quiet hours: a new-device sign-in is something to know at once.
QUIET_EXEMPT = frozenset({"account_security"})

_SCHEMA = """
CREATE TABLE IF NOT EXISTS app_push_devices (
  token_hash         TEXT    PRIMARY KEY,
  user_id            TEXT    NOT NULL,
  platform           TEXT    NOT NULL,
  token              TEXT    NOT NULL,
  environment        TEXT    NOT NULL DEFAULT 'production',
  bundle_id          TEXT    NOT NULL,
  app_version        TEXT,
  created_at         INTEGER NOT NULL,
  last_registered_at INTEGER NOT NULL,
  last_sent_at       INTEGER,
  last_status        INTEGER,
  last_reason        TEXT
);
CREATE INDEX IF NOT EXISTS idx_app_push_devices_user ON app_push_devices(user_id);
CREATE TABLE IF NOT EXISTS app_push_prefs (
  user_id  TEXT    NOT NULL,
  category TEXT    NOT NULL,
  enabled  INTEGER NOT NULL,
  PRIMARY KEY (user_id, category)
);
CREATE TABLE IF NOT EXISTS app_push_settings (
  user_id        TEXT    PRIMARY KEY,
  quiet_enabled  INTEGER NOT NULL DEFAULT 0,
  quiet_start    TEXT    NOT NULL DEFAULT '22:00',
  quiet_end      TEXT    NOT NULL DEFAULT '07:00',
  tz             TEXT    NOT NULL DEFAULT 'America/New_York',
  time_sensitive INTEGER NOT NULL DEFAULT 1,
  updated_at     INTEGER NOT NULL
);
"""


def is_enabled() -> bool:
    """Read PER CALL. Unset means OFF."""
    return os.environ.get(ENABLED_ENV, "0").strip().lower() in ("1", "true", "yes", "on")


def dedupe_days() -> int:
    """How long a registered iPhone keeps its home-screen web push silenced (app wins)."""
    try:
        return max(0, min(365, int(str(os.environ.get("APP_PUSH_DEDUPE_DAYS", "14")).strip())))
    except (TypeError, ValueError):
        return 14


# ── storage ─────────────────────────────────────────────────────────────────────────────────────

_ensured: set = set()


#: Columns added after the tables first shipped (CREATE TABLE IF NOT EXISTS never adds one to an existing table).
#:   bridge_version  lane N (2026-12-21): the `window.uctNative` bridge version the phone's binary carries, as
#:                   `uctNative.push.getToken()` reports it at registration. NULL = an older binary that did not say.
#:                   It decides ONE thing: whether an Android phone may be sent a notification with buttons
#:                   (`app_alert_actions.device_draws_buttons`). An attribute of the app build, like `app_version`.
_ADDED_COLUMNS = (("app_push_devices", "bridge_version", "INTEGER"),)


def _conn():
    from api.services import auth_db
    conn = auth_db.get_connection()
    key = auth_db._DB_PATH
    if key not in _ensured:
        conn.executescript(_SCHEMA)
        for table, column, decl in _ADDED_COLUMNS:
            have = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
            if column not in have:
                try:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")
                    conn.commit()
                except Exception as e:  # another process added it between the read and the ALTER
                    if "duplicate column" not in str(e).lower():
                        raise
        _ensured.add(key)
    return conn


def token_hash(token: str) -> str:
    return hashlib.sha256((token or "").encode("utf-8")).hexdigest()[:40]


def normalize_token(token, platform: str = "ios") -> str:
    """APNs tokens arrive as UPPERCASE hex from the shell; one spelling is the key. FCM tokens are
    case-SENSITIVE (base64url), so an Android token is only stripped."""
    tok = str(token or "").strip()
    return tok if platform == "android" else tok.lower()


def clean_bridge_version(value) -> Optional[int]:
    """The shell's bridge version as a small positive int, or None (absent, junk, a bool)."""
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if 1 <= value <= 9999 else None


def register(user_id, token, *, platform: str, environment: str = "production",
             bundle_id: str = "", app_version: Optional[str] = None,
             bridge_version: Optional[int] = None) -> dict:
    """Register (or move) one phone to `user_id`. A token is a DEVICE, so it belongs to whoever
    registered it last (a shared phone signed into a second account stops getting the first
    account's alerts). Raises ValueError on anything malformed.

    `bridge_version` is stored as given at EVERY registration, NULL included: a phone that
    re-registers from an older binary (a restore, a downgrade) must stop being sent what only a
    newer one can draw."""
    from api.services import apns
    uid = str(user_id or "").strip()
    if not uid:
        raise ValueError("a device needs a member")
    if platform not in PLATFORMS:
        raise ValueError("unknown platform")
    tok = normalize_token(token, platform)
    if platform == "ios":
        if not apns.TOKEN_RE.match(tok):
            raise ValueError("not an APNs device token")
        if environment not in apns.HOSTS:
            raise ValueError("unknown APNs environment")
        if environment not in apns.allowed_environments():
            raise ValueError(f"{environment} push is not enabled on this server")
        if bundle_id != apns.topic():
            raise ValueError("this app is not the one the server sends to")
    else:
        # Android (FCM): refused while no FCM sender is configured, rather than store a token
        # nothing can use (fail closed: exactly the answer before the FCM sender existed).
        from api.services import fcm
        fcfg = fcm.config()
        if fcfg is None:
            raise ValueError("Android push is not available yet")
        if not fcm.TOKEN_RE.match(tok):
            raise ValueError("not an FCM registration token")
        if environment != "production":
            raise ValueError("unknown FCM environment")
        if bundle_id != fcfg["package"]:
            raise ValueError("this app is not the one the server sends to")
    ver = (str(app_version)[:20] if app_version else None)
    if ver and not re.match(r"^\d{1,4}\.\d{1,4}\.\d{1,4}$", ver):
        ver = None
    now = int(time.time())
    h = token_hash(tok)
    bridge = clean_bridge_version(bridge_version)
    with _conn() as conn:
        conn.execute(
            "INSERT INTO app_push_devices (token_hash, user_id, platform, token, environment, bundle_id, "
            "app_version, created_at, last_registered_at, bridge_version) VALUES (?,?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(token_hash) DO UPDATE SET user_id=excluded.user_id, platform=excluded.platform, "
            "environment=excluded.environment, bundle_id=excluded.bundle_id, app_version=excluded.app_version, "
            "last_registered_at=excluded.last_registered_at, bridge_version=excluded.bridge_version, "
            "created_at=CASE WHEN app_push_devices.user_id=excluded.user_id THEN app_push_devices.created_at "
            "ELSE excluded.created_at END",
            (h, uid, platform, tok, environment, bundle_id, ver, now, now, bridge))
        conn.execute(
            "DELETE FROM app_push_devices WHERE user_id=? AND token_hash NOT IN ("
            " SELECT token_hash FROM app_push_devices WHERE user_id=?"
            " ORDER BY last_registered_at DESC, rowid DESC LIMIT ?)",
            (uid, uid, MAX_DEVICES_PER_USER))
    return {"registered": True}


def unregister(user_id, token) -> bool:
    """The body names no platform, so both spellings are tried (an APNs token is stored lowercased,
    an FCM token as is)."""
    hashes = {token_hash(normalize_token(token, "ios")), token_hash(normalize_token(token, "android"))}
    with _conn() as conn:
        cur = conn.execute(
            f"DELETE FROM app_push_devices WHERE user_id=? AND token_hash IN ({','.join('?' * len(hashes))})",
            (str(user_id), *sorted(hashes)))
        return cur.rowcount > 0


def unregister_all(user_id) -> int:
    with _conn() as conn:
        return conn.execute("DELETE FROM app_push_devices WHERE user_id=?", (str(user_id),)).rowcount


def list_devices(user_id) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT token_hash, platform, token, environment, bundle_id, app_version, created_at, "
            "last_registered_at, last_sent_at, last_status, last_reason, bridge_version FROM app_push_devices "
            "WHERE user_id=? ORDER BY last_registered_at DESC", (str(user_id),)).fetchall()
    return [dict(r) for r in rows]


#: How much of the token hash names a device to its owner (Settings, Send to my phone). Never the token.
PUBLIC_ID_CHARS = 12


def public_devices(user_id) -> list[dict]:
    """What Settings may show: never the token, only a short id."""
    return [{"id": d["token_hash"][:PUBLIC_ID_CHARS], "platform": d["platform"], "app_version": d["app_version"],
             "last_registered_at": d["last_registered_at"], "last_status": d["last_status"]}
            for d in list_devices(user_id)]


def has_fresh_ios_device(user_id, devices: Optional[list] = None, now: Optional[float] = None) -> bool:
    days = dedupe_days()
    if days <= 0:
        return False
    cutoff = float(now if now is not None else time.time()) - days * 86400
    rows = devices if devices is not None else list_devices(user_id)
    return any(d["platform"] == "ios" and int(d["last_registered_at"] or 0) >= cutoff for d in rows)


def _prune(h: str) -> None:
    with _conn() as conn:
        conn.execute("DELETE FROM app_push_devices WHERE token_hash=?", (h,))


def _stamp(h: str, status: int, reason: Optional[str]) -> None:
    with _conn() as conn:
        conn.execute("UPDATE app_push_devices SET last_sent_at=?, last_status=?, last_reason=? "
                     "WHERE token_hash=?", (int(time.time()), int(status), reason, h))


# ── preferences ─────────────────────────────────────────────────────────────────────────────────

_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def get_prefs(user_id) -> dict:
    uid = str(user_id)
    with _conn() as conn:
        rows = conn.execute("SELECT category, enabled FROM app_push_prefs WHERE user_id=?", (uid,)).fetchall()
        s = conn.execute("SELECT quiet_enabled, quiet_start, quiet_end, tz, time_sensitive "
                         "FROM app_push_settings WHERE user_id=?", (uid,)).fetchone()
    chosen = {r["category"]: bool(r["enabled"]) for r in rows}
    # A kind flagged `has_sender: False` has no switch on screen, so a choice stored before the switch was hidden must not
    # hold anything back (the member could never turn it on again): it reads as its default. The row stays, so the
    # choice comes back the day the sender ships and the flag goes.
    cats = {c: (meta["default"] if meta.get("has_sender", True) is False else chosen.get(c, meta["default"]))
            for c, meta in CATEGORIES.items()}
    settings = dict(s) if s else {"quiet_enabled": 0, "quiet_start": "22:00", "quiet_end": "07:00",
                                  "tz": "America/New_York", "time_sensitive": 1}
    return {
        "categories": cats,
        "quiet_hours": {"enabled": bool(settings["quiet_enabled"]), "start": settings["quiet_start"],
                        "end": settings["quiet_end"], "tz": settings["tz"]},
        "time_sensitive": bool(settings["time_sensitive"]),
    }


def _valid_tz(tz: str) -> bool:
    try:
        from zoneinfo import ZoneInfo
        ZoneInfo(tz)
        return True
    except Exception:
        return False


def set_prefs(user_id, *, categories: Optional[dict] = None, quiet_hours: Optional[dict] = None,
              time_sensitive: Optional[bool] = None) -> dict:
    """Merge a partial update. Unknown categories and malformed times raise ValueError."""
    uid = str(user_id or "").strip()
    if not uid:
        raise ValueError("no member")
    cats = categories or {}
    for c, v in cats.items():
        if c not in CATEGORIES:
            raise ValueError(f"unknown category {c!r}")
        if not isinstance(v, bool):
            raise ValueError("a category is on or off")
    cur = get_prefs(uid)
    q = dict(cur["quiet_hours"])
    if quiet_hours is not None:
        if "enabled" in quiet_hours:
            q["enabled"] = bool(quiet_hours["enabled"])
        for k in ("start", "end"):
            if k in quiet_hours:
                if not isinstance(quiet_hours[k], str) or not _HHMM.match(quiet_hours[k]):
                    raise ValueError("quiet hours are HH:MM")
                q[k] = quiet_hours[k]
        if "tz" in quiet_hours:
            if not isinstance(quiet_hours["tz"], str) or len(quiet_hours["tz"]) > 64 or not _valid_tz(quiet_hours["tz"]):
                raise ValueError("unknown time zone")
            q["tz"] = quiet_hours["tz"]
    ts = cur["time_sensitive"] if time_sensitive is None else bool(time_sensitive)
    with _conn() as conn:
        for c, v in cats.items():
            conn.execute("INSERT INTO app_push_prefs (user_id, category, enabled) VALUES (?,?,?) "
                         "ON CONFLICT(user_id, category) DO UPDATE SET enabled=excluded.enabled",
                         (uid, c, 1 if v else 0))
        conn.execute(
            "INSERT INTO app_push_settings (user_id, quiet_enabled, quiet_start, quiet_end, tz, time_sensitive, "
            "updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET "
            "quiet_enabled=excluded.quiet_enabled, quiet_start=excluded.quiet_start, quiet_end=excluded.quiet_end, "
            "tz=excluded.tz, time_sensitive=excluded.time_sensitive, updated_at=excluded.updated_at",
            (uid, 1 if q["enabled"] else 0, q["start"], q["end"], q["tz"], 1 if ts else 0, int(time.time())))
    return get_prefs(uid)


def in_quiet_hours(quiet: dict, now: Optional[datetime] = None) -> bool:
    """True when `now` (aware; default the real clock) falls in the member's quiet window.
    A window may wrap midnight (22:00-07:00). start == end means no window."""
    if not quiet or not quiet.get("enabled"):
        return False
    try:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo(quiet.get("tz") or "America/New_York")
        local = (now or datetime.now(tz)).astimezone(tz)
        sh, sm = map(int, quiet["start"].split(":"))
        eh, em = map(int, quiet["end"].split(":"))
    except Exception:
        return False
    m, s, e = local.hour * 60 + local.minute, sh * 60 + sm, eh * 60 + em
    if s == e:
        return False
    return s <= m < e if s < e else (m >= s or m < e)


def category_of(value) -> str:
    return value if value in CATEGORIES else DEFAULT_CATEGORY


# ── delivery ────────────────────────────────────────────────────────────────────────────────────

#: Apple's answers that mean the token will never work again: delete the row.
PRUNE_400_REASONS = frozenset({"BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"})

_UNSET = object()


def senders() -> tuple[Optional[dict], Optional[dict]]:
    """(APNs config, FCM config), each None when that platform's sender is not configured."""
    from api.services import apns, fcm
    return apns.config(), fcm.config()


#: The bell's window: AlertBell reads `/api/alerts?limit=20`, so the icon badge counts the same 20 rows and the
#: two never disagree (owner decision D4, 2026-12-20: the app icon carries the unread alert count).
BADGE_WINDOW = 20


def badge_enabled() -> bool:
    """`APP_PUSH_BADGE=0` takes the count off the payload (the icon keeps whatever it shows). On by default."""
    return os.environ.get("APP_PUSH_BADGE", "1").strip() != "0"


def unread_alert_count(user_id) -> Optional[int]:
    """The member's unread bell alerts (the app icon badge), or None when it cannot be read: a payload without
    `aps.badge` leaves the icon as it is, which is better than a wrong number. Never raises."""
    try:
        from api.services import alerts
        rows = alerts.get_alerts(BADGE_WINDOW, user_id=user_id)
        # A post on X is not listed inside the phone apps (alerts2/inboxKinds.js isMutedRow), so it is not counted there.
        return sum(1 for a in rows if isinstance(a, dict) and not a.get("read")
                   and not (a.get("data") or {}).get("tweet_url"))
    except Exception as e:
        _logger.warning("app push: unread count unavailable (%s)", type(e).__name__)
        return None


def send_to_user(user_id, title: str, body: str, *, url=None, tag=None, category=None,
                 cfg=_UNSET, fcm_cfg=_UNSET, devices: Optional[list] = None,
                 now: Optional[datetime] = None, actions: Optional[dict] = None) -> dict:
    """Send one notification to every phone of one member: iOS rows through APNs (`cfg`), Android
    rows through FCM (`fcm_cfg`). Either config left out is read here; passed as None, that
    platform is not configured. Runs on the executor. Never raises.

    `actions` (lane N, `app_alert_actions.describe`): the notification's buttons. They are added
    AFTER every decision about whether this member is notified at all (devices, the category
    switch, quiet hours, Time Sensitive), so they can never widen who hears what. iPhone: always
    (an app that does not know the category ignores it). Android: only a phone whose registration
    says its binary draws them, because they need a data-only message an older binary cannot show."""
    from api.services import app_alert_actions, apns, fcm
    out = {"sent": 0, "pruned": 0, "failed": 0, "skipped": None}
    cat = category_of(category)
    try:
        if cfg is _UNSET:
            cfg = apns.config()
        if fcm_cfg is _UNSET:
            fcm_cfg = fcm.config()
        if cfg is None and fcm_cfg is None:
            out["skipped"] = "inert"
            return out
        rows = devices if devices is not None else list_devices(user_id)
        if not rows:
            out["skipped"] = "no_devices"
            return out
        prefs = get_prefs(user_id)
        if not prefs["categories"].get(cat, False):
            out["skipped"] = "category_off"
            return out
        if cat not in QUIET_EXEMPT and in_quiet_hours(prefs["quiet_hours"], now):
            out["skipped"] = "quiet_hours"
            return out
        meta = CATEGORIES[cat]
        level = "time-sensitive" if (meta["ts"] and prefs["time_sensitive"]) else (
            "passive" if meta["priority"] == 5 else "active")
        # iPhone: the icon badge = the unread bell alerts, counted AFTER the alert being sent was added
        # (watchlist_alert_service.deliver_alert_payload writes the bell first, pushes last).
        badge = unread_alert_count(user_id) if (cfg is not None and badge_enabled()) else None
        # Lane RN: an alert about one ticker stacks with that ticker's other alerts and carries its small chart
        # (built and cached here, on the executor, so the phone's download is a cache hit). Both are decided AFTER
        # who is notified, like the buttons, and the chart is dropped (words only) whenever it cannot be built.
        thread = app_alert_actions.thread_of(actions)
        media = _media_for(app_alert_actions.symbol_of(actions), user_id)
        payload = apns.build_payload(title, body, url=url, category=cat, interruption_level=level, badge=badge,
                                     actions=actions, thread=thread, media=media) if cfg is not None else None
        expiration = int(time.time()) + meta["ttl"]
        # Android: HIGH for everything a member would want at once (FCM may deprioritise an app whose
        # HIGH messages show nothing; ours always show), NORMAL for the low-priority categories.
        fcm_high = meta["priority"] == 10
    except Exception as e:
        _logger.warning("app push: could not prepare (%s)", type(e).__name__)
        out["failed"] += 1
        return out
    _deliver(rows, out, cfg=cfg, fcm_cfg=fcm_cfg, apns_payload=payload,
             fcm_message=lambda d: fcm.build_message(
                 d["token"], title, body, url=url, category=cat, tag=tag, ttl_seconds=meta["ttl"],
                 high_priority=fcm_high,
                 actions=actions if (actions and app_alert_actions.device_draws_buttons(d)) else None,
                 image=media, group=thread),
             priority=meta["priority"], expiration=expiration, collapse_id=(str(tag)[:64] if tag else None))
    return out


def _media_for(symbol: Optional[str], user_id) -> Optional[str]:
    """The signed chart URL for this member's push (`push_media.for_push`), or None. Never raises."""
    if not symbol:
        return None
    try:
        from api.services import push_media
        return push_media.for_push(symbol, user_id)
    except Exception as e:  # noqa: BLE001 -- the words go out without the picture
        _logger.warning("app push: no chart for this push (%s)", type(e).__name__)
        return None


def sendable(d: dict, cfg: Optional[dict], fcm_cfg: Optional[dict]) -> bool:
    """Can this device row be sent to with these senders? An Android row needs FCM and the package FCM sends to;
    an iOS row needs APNs, an environment APNs may use and the topic APNs sends to. The ONE rule: `_deliver` skips
    what this refuses, and Send to my phone counts a member's phones with it."""
    if d["platform"] == "android":
        return fcm_cfg is not None and d["bundle_id"] == fcm_cfg["package"]
    return (cfg is not None and d["platform"] == "ios" and d["environment"] in cfg["environments"]
            and d["bundle_id"] == cfg["topic"])


def _deliver(rows: list, out: dict, *, cfg: Optional[dict], fcm_cfg: Optional[dict], apns_payload: Optional[bytes],
             fcm_message, priority: int, expiration: int, collapse_id: Optional[str]) -> list[dict]:
    """One notification to each sendable row: iOS through APNs (`apns_payload`), Android through FCM
    (`fcm_message(row)` builds that phone's message). Counts into `out` (sent / pruned / failed), prunes a token the
    vendor says is dead, stamps the rest, and returns the rows that answered 200. Never raises."""
    from api.services import apns, fcm
    reached = []
    for d in rows:
        h = d["token_hash"]
        try:
            if not sendable(d, cfg, fcm_cfg):
                continue
            if d["platform"] == "android":
                status, reason = fcm.send(fcm_cfg, fcm_message(d))
                pruned = reason in fcm.PRUNE_REASONS
                host = "fcm.googleapis.com"
            else:
                status, reason = apns.send(cfg, d["token"], d["environment"], apns_payload,
                                           priority=priority, expiration=expiration, collapse_id=collapse_id)
                pruned = status == 410 or (status == 400 and reason in PRUNE_400_REASONS)
                host = apns.HOSTS.get(d["environment"], "?")
            if status == 200:
                _stamp(h, status, None)
                out["sent"] += 1
                reached.append(d)
            elif pruned:
                _prune(h)
                out["pruned"] += 1
            else:
                _stamp(h, status, reason)
                out["failed"] += 1
                _logger.warning("app push: %s answered %s %s", host, status, reason or "")
        except Exception as e:
            out["failed"] += 1
            _logger.warning("app push: send failed (%s)", type(e).__name__)
    return reached


# ── the icon badge follows the bell (lane RN) ──────────────────────────────────────────────────

#: A burst of reads (Mark all read, then a few single reads) becomes one badge push per member.
BADGE_SYNC_DELAY_SECONDS = 2.0
#: The Android data message that says "the bell changed": the app clears its alert notifications when the count is
#: 0 (Android launchers draw the badge from the notifications in the shade). No title: an older Android binary, and
#: the page, ignore it (uct-ios UCTAlertActions.isOurs needs a title; nothing on the site listens to it).
BADGE_KIND = "badge"
_badge_pending: set = set()
_badge_lock = threading.Lock()


def badge_payload(count: int) -> bytes:
    """A badge-only APNs notification: no alert, no sound, so iOS changes the number on the icon and shows nothing."""
    import json
    return json.dumps({"aps": {"badge": max(0, int(count))}}, separators=(",", ":")).encode("utf-8")


def badge_message(token: str, count: int) -> dict:
    """The FCM data message for the same (strings only, FCM's rule)."""
    return {"token": token, "data": {"kind": BADGE_KIND, "unread": str(max(0, int(count)))},
            "android": {"priority": "NORMAL", "ttl": "3600s", "collapse_key": "uct-badge"}}


def send_badge(user_id, *, cfg=_UNSET, fcm_cfg=_UNSET, devices: Optional[list] = None,
               count: Optional[int] = None) -> dict:
    """Tell every phone of one member the bell's unread count: iPhone sets its icon badge, Android clears its alert
    notifications at 0. Never raises. {"sent", "pruned", "failed", "skipped", "unread"}."""
    from api.services import apns, fcm
    out = {"sent": 0, "pruned": 0, "failed": 0, "skipped": None, "unread": None}
    try:
        if not badge_enabled():
            out["skipped"] = "badge_off"
            return out
        if cfg is _UNSET:
            cfg = apns.config()
        if fcm_cfg is _UNSET:
            fcm_cfg = fcm.config()
        if cfg is None and fcm_cfg is None:
            out["skipped"] = "inert"
            return out
        rows = [d for d in (devices if devices is not None else list_devices(user_id)) if sendable(d, cfg, fcm_cfg)]
        if not rows:
            out["skipped"] = "no_devices"
            return out
        n = unread_alert_count(user_id) if count is None else count
        if n is None:
            out["skipped"] = "unknown_count"
            return out
        out["unread"] = n
    except Exception as e:
        _logger.warning("app push: could not prepare a badge (%s)", type(e).__name__)
        out["failed"] += 1
        return out
    _deliver(rows, out, cfg=cfg, fcm_cfg=fcm_cfg, apns_payload=badge_payload(n),
             fcm_message=lambda d: badge_message(d["token"], n),
             priority=5, expiration=int(time.time()) + 3600, collapse_id="uct-badge")
    return out


def _badge_job(user_id) -> None:
    with _badge_lock:
        _badge_pending.discard(user_id)
    try:
        send_badge(user_id)
    except Exception as e:  # noqa: BLE001
        _logger.warning("app push: badge job failed (%s)", type(e).__name__)


def sync_badge(user_id) -> bool:
    """The member read something in the bell (any door: the site, the desktop app, a notification's Dismiss): queue
    ONE badge update for their phones, `BADGE_SYNC_DELAY_SECONDS` later, coalescing a burst. Off / inert / no
    member => False before anything is read. Never raises, never blocks."""
    try:
        uid = str(user_id or "").strip()
        if not uid or not is_enabled() or not badge_enabled():
            return False
        cfg, fcm_cfg = senders()
        if cfg is None and fcm_cfg is None:
            return False
        with _badge_lock:
            if uid in _badge_pending:
                return True
            _badge_pending.add(uid)
        timer = threading.Timer(BADGE_SYNC_DELAY_SECONDS, lambda: _get_executor().submit(_badge_job, uid))
        timer.daemon = True
        timer.start()
        return True
    except Exception as e:
        _logger.warning("app push: badge sync failed (%s)", type(e).__name__)
        return False


# ── a notification the member sends to themselves ───────────────────────────────────────────────

#: What `uct.kind` / `data.kind` and the iPhone's `thread-id` say for a hand-off. NOT a member category (it has no
#: switch in Settings and no row in `CATEGORIES`): the member presses a button for each one.
DIRECT_KIND = "send_to_phone"
#: The Android channel a hand-off rides on. The app creates one channel per member category and nothing else
#: (uct-ios UCTChannels, held to `CATEGORIES` by that repo's contract check), so a new channel is a shell release.
#: "Account and security" is the one about the member's own devices; it is also the channel of the test notification.
DIRECT_ANDROID_CHANNEL = "account_security"
#: A hand-off is for now: a phone that was off for longer than this does not get it late.
DIRECT_TTL_SECONDS = 10 * 60


def send_direct(user_id, title: str, body: str, *, url, device: Optional[str] = None, tag: Optional[str] = None,
                cfg=_UNSET, fcm_cfg=_UNSET, devices: Optional[list] = None) -> dict:
    """Send one notification the MEMBER asked for (Send to my phone, `api/services/send_to_phone.py`) to their own
    phones: all of them, or the one whose public id (`public_devices`) is `device`. Never raises.

    It is not an alert, so the alert rules do not apply, by decision:
      * no category switch: the member pressed a button for this one notification (the switches say which kinds of
        alert UCT may send on its own);
      * quiet hours do NOT hold it back: they stop UCT waking the member, and the member is awake and asked;
      * it makes no sound on an iPhone (`aps.sound` left out), is never Time Sensitive (`active`: the phone's own
        Focus still holds it), and leaves the icon badge alone (the badge counts unread ALERTS, and this is not one).
        On Android the channel decides the sound (`DIRECT_ANDROID_CHANNEL`).
    Everything else is the alert path's own: the same devices, the same senders, the same pruning (`_deliver`).

    Returns {"sent", "pruned", "failed", "skipped", "reached": [device rows that answered 200]}. `skipped`:
    "inert" (no sender configured), "no_devices" (no phone these senders can reach), "unknown_device"."""
    from api.services import apns, fcm
    out = {"sent": 0, "pruned": 0, "failed": 0, "skipped": None, "reached": []}
    try:
        if cfg is _UNSET:
            cfg = apns.config()
        if fcm_cfg is _UNSET:
            fcm_cfg = fcm.config()
        if cfg is None and fcm_cfg is None:
            out["skipped"] = "inert"
            return out
        rows = [d for d in (devices if devices is not None else list_devices(user_id)) if sendable(d, cfg, fcm_cfg)]
        if not rows:
            out["skipped"] = "no_devices"
            return out
        if device is not None:
            rows = [d for d in rows if d["token_hash"][:PUBLIC_ID_CHARS] == device]
            if not rows:
                out["skipped"] = "unknown_device"
                return out
        payload = apns.build_payload(title, body, url=url, category=DIRECT_KIND, interruption_level="active",
                                     sound=False) if cfg is not None else None
        expiration = int(time.time()) + DIRECT_TTL_SECONDS
        collapse = str(tag)[:64] if tag else None
    except Exception as e:
        _logger.warning("app push: could not prepare a hand-off (%s)", type(e).__name__)
        out["failed"] += 1
        return out
    out["reached"] = _deliver(
        rows, out, cfg=cfg, fcm_cfg=fcm_cfg, apns_payload=payload,
        fcm_message=lambda d: fcm.build_message(
            d["token"], title, body, url=url, category=DIRECT_KIND, tag=tag, ttl_seconds=DIRECT_TTL_SECONDS,
            high_priority=True, channel=DIRECT_ANDROID_CHANNEL),
        priority=10, expiration=expiration, collapse_id=collapse)
    return out


_executor: Optional[ThreadPoolExecutor] = None
_executor_lock = threading.Lock()


def _get_executor() -> ThreadPoolExecutor:
    global _executor
    with _executor_lock:
        if _executor is None:
            _executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="app-push")
        return _executor


def _job(user_id, title, body, url, tag, category, cfg, fcm_cfg=None, actions=None) -> None:
    try:
        send_to_user(user_id, title, body, url=url, tag=tag, category=category, cfg=cfg, fcm_cfg=fcm_cfg,
                     actions=actions)
    except Exception as e:
        _logger.warning("app push: job failed (%s)", type(e).__name__)


def dispatch(user_id, title: str, body: str, url: Optional[str] = None,
             tag: Optional[str] = None, category: Optional[str] = None,
             actions: Optional[dict] = None) -> bool:
    """The app-only channel: queue one notification for every phone of `user_id` and return.
    Off => False before anything is read; inert => False with one log line; else True = queued."""
    try:
        if not is_enabled() or not user_id:
            return False
        cfg, fcm_cfg = senders()
        if cfg is None and fcm_cfg is None:
            return False
        _get_executor().submit(_job, user_id, title, body, url, tag, category, cfg, fcm_cfg, actions)
        return True
    except Exception as e:
        _logger.warning("app push: dispatch failed (%s)", type(e).__name__)
        return False
