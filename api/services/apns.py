"""APNs sender for the iOS app (iOS app program PR-8, website-build-spec section 2).

Apple Push Notification service, token-based (a .p8 key), over HTTP/2. It is the transport of the
`app_push` channel (`api/services/app_push.py`); nothing else calls it.

WHAT THIS MODULE OWNS
=====================
  * the provider token: an ES256 JWT (`kid` = key id, `iss` = team id, `iat`), signed with
    `cryptography` the way `web_push.vapid_jwt` signs VAPID (no new JWT library). Cached for
    50 minutes: Apple rejects a token older than 60 minutes and answers
    `TooManyProviderTokenUpdates` when it is refreshed faster than every 20 minutes;
  * the payload (`build_payload`): `aps` plus a sibling `uct` object (Apple: never add custom keys
    inside `aps`). The shell routes a tap from `uct.url` (uct-ios `bridge/uctNative.js`,
    `routeFromPush`), so the path lives there and must be same-origin;
  * one HTTP/2 POST per device (`send`), on ONE `httpx.Client(http2=True)` reused per process
    (Apple: "reuse a connection as long as possible"). HTTP/2 needs `h2` (requirements.txt).

INERT WITHOUT CONFIG (read per call, one log line per process, the `web_push._log_inert_once` way):
  APNS_KEY_ID        the 10-character key id of the APNs key (Apple Developer > Keys)
  APNS_TEAM_ID       the 10-character team id; unset = APPLE_TEAM_ID (the same team, PR-4's knob)
  APNS_PRIVATE_KEY   the .p8 file's PEM text (a Railway secret; never committed, the repo is
                     public). Accepted as the PEM itself, the PEM with literal `\\n`, or base64 of it
  APNS_TOPIC         the app's bundle id; unset = IOS_BUNDLE_ID; unset = com.uctintelligence.app
  APNS_ENV           which APNs environments may be used: `production` (default; TestFlight and the
                     App Store both register there, and the owner's key is a Production key),
                     `sandbox`, or `both`. A device registered for another environment is refused
                     at /register and never sent to.

⛔ Logs carry the APNs host, the status and Apple's reason only, never a device token.
"""
from __future__ import annotations

import base64
import json
import logging
import os
import re
import threading
import time
from typing import Optional

_logger = logging.getLogger(__name__)

HOSTS = {
    "production": "https://api.push.apple.com",
    "sandbox": "https://api.sandbox.push.apple.com",
}
DEFAULT_TOPIC = "com.uctintelligence.app"
#: Apple: 4096 bytes for a remote notification. Kept well under, like web push's 3000.
MAX_PAYLOAD_BYTES = 3500
#: Re-mint before Apple's 60-minute ceiling (and never faster than its 20-minute floor).
TOKEN_TTL_SECONDS = 50 * 60
MIN_REMINT_SECONDS = 20 * 60
HTTP_TIMEOUT_SECONDS = 10.0
#: The longest path a notification carries (`safe_path` cuts there). 600 = the longest view URL the site keeps
#: (`member_places.URL_MAX`; a screener link alone can pass 300, the limit until 2026-12-21, and a cut link opens
#: the wrong page). Title 120 + body 400 + this stay far under MAX_PAYLOAD_BYTES. A sender that must open EXACTLY
#: the page it names (send_to_phone) refuses a longer path instead of sending a cut one.
MAX_PATH_CHARS = 600
#: The longest media URL a payload carries (`push_media.media_url` makes ~130 characters).
MAX_MEDIA_CHARS = 400
_ID_RE = re.compile(r"^[A-Z0-9]{10}$")
_TOPIC_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.-]{2,154}$")
#: An APNs device token is hex. Apple says not to assume its size; today it is 32 bytes (64 hex).
TOKEN_RE = re.compile(r"^[0-9a-f]{64,200}$")

# ── config ──────────────────────────────────────────────────────────────────────────────────────

_inert_logged = False
_inert_lock = threading.Lock()


def _log_inert_once(reason: str) -> None:
    global _inert_logged
    with _inert_lock:
        if _inert_logged:
            return
        _inert_logged = True
    _logger.warning("app push (APNs) is INERT: %s (set APNS_KEY_ID, APNS_TEAM_ID or APPLE_TEAM_ID, "
                    "APNS_PRIVATE_KEY on web)", reason)


def _pem_text(raw: str) -> str:
    """The .p8 PEM from whatever form a Railway variable kept it in."""
    s = (raw or "").strip()
    if "\\n" in s and "\n" not in s:
        s = s.replace("\\n", "\n")
    if "-----BEGIN" not in s:
        try:
            s = base64.b64decode(s + "=" * (-len(s) % 4), validate=False).decode("utf-8").strip()
        except Exception:
            return ""
    return s


def allowed_environments() -> tuple[str, ...]:
    raw = (os.environ.get("APNS_ENV") or "production").strip().lower()
    if raw == "both":
        return ("production", "sandbox")
    if raw == "sandbox":
        return ("sandbox",)
    return ("production",)


def topic() -> str:
    raw = (os.environ.get("APNS_TOPIC") or os.environ.get("IOS_BUNDLE_ID") or "").strip()
    return raw if _TOPIC_RE.match(raw) else DEFAULT_TOPIC


def config() -> Optional[dict]:
    """The validated APNs settings, or None (and one log line per process) when the channel cannot
    work. Read per call, so blanking a variable turns sending off at the next send."""
    key_id = (os.environ.get("APNS_KEY_ID") or "").strip()
    team_id = (os.environ.get("APNS_TEAM_ID") or os.environ.get("APPLE_TEAM_ID") or "").strip()
    pem = _pem_text(os.environ.get("APNS_PRIVATE_KEY") or "")
    if not (key_id and team_id and pem):
        _log_inert_once("key id, team id or private key unset")
        return None
    if not _ID_RE.match(key_id) or not _ID_RE.match(team_id):
        _log_inert_once("APNS_KEY_ID / team id must be 10 capital letters or digits")
        return None
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        key = serialization.load_pem_private_key(pem.encode("utf-8"), password=None)
        if not isinstance(key, ec.EllipticCurvePrivateKey) or key.curve.name != "secp256r1":
            _log_inert_once("APNS_PRIVATE_KEY is not a P-256 (ES256) key")
            return None
    except Exception as e:  # malformed key material; the message never echoes the key
        _log_inert_once(f"APNS_PRIVATE_KEY unreadable ({type(e).__name__})")
        return None
    return {"key_id": key_id, "team_id": team_id, "private_key": key, "topic": topic(),
            "environments": allowed_environments()}


# ── provider token ──────────────────────────────────────────────────────────────────────────────

def _b64u(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def provider_jwt(key_id: str, team_id: str, private_key, now: Optional[int] = None) -> str:
    """Apple's provider authentication token: ES256, header {alg, kid}, claims {iss, iat}."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
    header = {"alg": "ES256", "kid": key_id}
    claims = {"iss": team_id, "iat": int(now if now is not None else time.time())}
    signing_input = (_b64u(json.dumps(header, separators=(",", ":")).encode())
                     + "." + _b64u(json.dumps(claims, separators=(",", ":")).encode()))
    der = private_key.sign(signing_input.encode("ascii"), ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    return signing_input + "." + _b64u(r.to_bytes(32, "big") + s.to_bytes(32, "big"))


_tok_lock = threading.Lock()
_tok: dict = {"jwt": None, "iat": 0, "fingerprint": None}


def _fingerprint(cfg: dict) -> tuple:
    from cryptography.hazmat.primitives import serialization
    pub = cfg["private_key"].public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return (cfg["key_id"], cfg["team_id"], pub)


def provider_token(cfg: dict, *, force: bool = False, now: Optional[float] = None) -> str:
    """The cached provider token, re-minted after 50 minutes, when the key changes, or when
    `force` asks (an `ExpiredProviderToken` answer) and the last mint is at least 20 minutes old."""
    t = float(now if now is not None else time.time())
    fp = _fingerprint(cfg)
    with _tok_lock:
        age = t - _tok["iat"]
        stale = (_tok["jwt"] is None or _tok["fingerprint"] != fp or age >= TOKEN_TTL_SECONDS
                 or (force and age >= MIN_REMINT_SECONDS))
        if stale:
            _tok["jwt"] = provider_jwt(cfg["key_id"], cfg["team_id"], cfg["private_key"], now=int(t))
            _tok["iat"] = t
            _tok["fingerprint"] = fp
        return _tok["jwt"]


def _reset_token_cache_for_tests() -> None:
    with _tok_lock:
        _tok.update({"jwt": None, "iat": 0, "fingerprint": None})


# ── payload ─────────────────────────────────────────────────────────────────────────────────────

def safe_path(url) -> str:
    """A same-origin path, or "/": the shell refuses anything else, and so does this."""
    if isinstance(url, str) and url.startswith("/") and not url.startswith("//") and "\\" not in url:
        return url[:MAX_PATH_CHARS]
    return "/"


def build_payload(title: str, body: str, *, url=None, category: str = "general",
                  interruption_level: str = "active", badge: Optional[int] = None,
                  actions: Optional[dict] = None, sound: bool = True, thread: Optional[str] = None,
                  media: Optional[str] = None) -> bytes:
    """The notification JSON. Truncated, never refused (web_push.build_payload's rule).

    `thread` (lane RN): the conversation the notification is stacked in (`aps.thread-id`); default the category.
    An alert about one ticker threads by its symbol (`sym:NVDA`), so a stock's alerts stack together.
    `media` (lane RN, `push_media.for_push`): the signed https URL of the alert's small chart. It sets
    `aps.mutable-content` so the app's Notification Service Extension (uct-ios `UCTNotificationService`) downloads it
    and attaches it; an app without the extension, or a download that fails or runs out of time, shows the words.

    `sound=False` leaves `aps.sound` out: the notification shows and makes no sound (Send to my phone: the member
    sent it to themselves and is holding the phone; every alert keeps the default sound).

    `actions` (lane N, `app_alert_actions.describe`): the notification's buttons. `aps.category` names the button
    set the app registered (View chart / Dismiss, plus Snooze 1 hour on an indicator alert) and `uct` gains the ids
    those buttons need. An app that does not know the category shows the notification with no buttons, as before.
    """
    alert = {"title": str(title or "UCT alert")[:120], "body": str(body or "")[:400]}
    aps: dict = {"alert": alert, "sound": "default", "thread-id": str(thread or category)[:64],
                 "interruption-level": interruption_level}
    if not sound:
        del aps["sound"]
    if badge is not None:
        aps["badge"] = max(0, int(badge))
    uct: dict = {"v": 1, "kind": str(category)[:64], "url": safe_path(url)}
    if actions:
        from api.services import app_alert_actions
        acts = app_alert_actions.clean(actions)
        if acts:
            aps["category"] = acts["category"]
            for key in ("alert", "chart", "snooze"):
                if acts.get(key):
                    uct[key] = acts[key]
    if isinstance(media, str) and media.startswith("https://") and len(media) <= MAX_MEDIA_CHARS:
        aps["mutable-content"] = 1
        uct["media"] = media
    doc = {"aps": aps, "uct": uct}
    raw = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    while len(raw) > MAX_PAYLOAD_BYTES and alert["body"]:
        alert["body"] = alert["body"][: len(alert["body"]) // 2]
        raw = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    return raw


# ── transport ───────────────────────────────────────────────────────────────────────────────────

_client = None
_client_lock = threading.Lock()


def _get_client():
    """ONE HTTP/2 client per process (created on first send, never at import)."""
    global _client
    with _client_lock:
        if _client is None:
            import httpx
            _client = httpx.Client(http2=True, timeout=httpx.Timeout(HTTP_TIMEOUT_SECONDS, connect=5.0))
        return _client


def _post(url: str, body: bytes, headers: dict) -> tuple[int, Optional[str]]:
    """POST one notification. Returns (status, Apple's `reason` or None)."""
    r = _get_client().post(url, content=body, headers=headers)
    reason = None
    if r.status_code != 200 and r.content:
        try:
            reason = (r.json() or {}).get("reason")
        except Exception:
            reason = None
    return r.status_code, (str(reason)[:64] if reason else None)


def send(cfg: dict, token: str, environment: str, payload: bytes, *, priority: int = 10,
         expiration: Optional[int] = None, collapse_id: Optional[str] = None,
         push_type: str = "alert") -> tuple[int, Optional[str]]:
    """Send one notification to one device. A 403 with an expired/invalid provider token re-mints
    the token (subject to the 20-minute floor) and retries ONCE. Raises only on a transport error;
    the caller (app_push) catches it."""
    env = environment if environment in HOSTS else "production"
    url = f"{HOSTS[env]}/3/device/{token}"

    def _headers(force: bool) -> dict:
        h = {"authorization": f"bearer {provider_token(cfg, force=force)}",
             "apns-topic": cfg["topic"], "apns-push-type": push_type,
             "apns-priority": str(int(priority)), "content-type": "application/json"}
        if expiration is not None:
            h["apns-expiration"] = str(int(expiration))
        if collapse_id:
            h["apns-collapse-id"] = str(collapse_id).encode("utf-8")[:64].decode("utf-8", "ignore")
        return h

    status, reason = _post(url, payload, _headers(False))
    if status == 403 and reason in ("ExpiredProviderToken", "InvalidProviderToken"):
        status, reason = _post(url, payload, _headers(True))
    return status, reason
