"""FCM sender for the Android app (Firebase Cloud Messaging HTTP v1), the twin of `apns.py`.

The Android app (uct-ios repo, `native/uct-shell/android`, package `com.uctintelligence.app`) is the
iOS app's twin: a WebView shell with no Web Push. A member who turns notifications on hands the site
an FCM registration token (`uctNative.push.getToken()`, platform 'android'), and alerts reach that
phone through Google. This module is the transport of the `app_push` channel for `platform='android'`
rows; nothing else calls it.

WHAT THIS MODULE OWNS
=====================
  * the OAuth2 access token: a service-account JWT (RS256, signed with `cryptography`, no Google SDK)
    exchanged at Google's token endpoint for a bearer token with the `firebase.messaging` scope.
    Cached until 5 minutes before Google's `expires_in` (one hour today), re-minted when the key
    changes, and once on a 401 answer;
  * the message (`build_message`): `notification` (title, body) + `data` (STRINGS only, FCM's rule):
    `url` (the same-origin path; the shell's `routeFromPush` reads `data.uct.url` then `data.url`, and
    on Android `data.uct` arrives as a JSON string, so `data.url` is the one that routes), `uct` (the
    iOS `uct` object as JSON), `kind`. `android.notification.channel_id` = the member category id
    (`app_push.CATEGORIES`: the same ids iOS uses as `thread-id` / `uct.kind`), `android.ttl` and
    `android.priority` from the category, `collapse_key` + `notification.tag` from the alert's tag;
  * one POST per device (`send`) on ONE `httpx.Client` per process.

INERT WITHOUT CONFIG (read per call, one log line per process, the `apns._log_inert_once` way):
  FCM_SERVICE_ACCOUNT_JSON      the Firebase service account key file's JSON text (a Railway secret;
                                never committed: the repo is public)
  FCM_SERVICE_ACCOUNT_JSON_B64  the same file base64-encoded (used when the JSON one is unset)
  FCM_PROJECT_ID                the Firebase project id; unset = the key file's own `project_id`
  ANDROID_PACKAGE_NAME          the app's package; unset = com.uctintelligence.app (shared with
                                /.well-known/assetlinks.json, where unset means 404)
Without a usable service account, `app_push.register` refuses `platform='android'` exactly as
before this module ("Android push is not available yet") and nothing is ever sent.

⛔ Logs carry the HTTP status and FCM's error code only, never a registration token or a key.
⛔ The token endpoint is Google's, PINNED here: a `token_uri` inside the configured JSON is ignored.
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

TOKEN_URI = "https://oauth2.googleapis.com/token"
SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
SEND_URL = "https://fcm.googleapis.com/v1/projects/{project}/messages:send"
DEFAULT_PACKAGE = "com.uctintelligence.app"
#: FCM: 4096 bytes for a message's notification + data. Kept under, like apns.MAX_PAYLOAD_BYTES.
MAX_PAYLOAD_BYTES = 3500
#: Re-mint this long before Google's expiry (tokens live an hour).
TOKEN_SLACK_SECONDS = 5 * 60
HTTP_TIMEOUT_SECONDS = 10.0
#: An FCM registration token: URL-safe base64 plus ':' (the shell's own rule, uct-ios bridge). Google
#: does not promise a length; today about 160 characters.
TOKEN_RE = re.compile(r"^[A-Za-z0-9_:\-]{32,4096}$")
_PROJECT_RE = re.compile(r"^[a-z][a-z0-9\-]{4,62}[a-z0-9]$")
_PACKAGE_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

#: FCM answers that mean the token will never work again: delete the row (Firebase, "Manage FCM
#: registration tokens"). INVALID_ARGUMENT counts only when FCM says it is the TOKEN (`INVALID_TOKEN`
#: below): a payload bug of ours must never prune every Android member at once.
PRUNE_REASONS = frozenset({"UNREGISTERED", "SENDER_ID_MISMATCH", "INVALID_TOKEN"})

# ── config ──────────────────────────────────────────────────────────────────────────────────────

_inert_logged = False
_inert_lock = threading.Lock()


def _log_inert_once(reason: str) -> None:
    global _inert_logged
    with _inert_lock:
        if _inert_logged:
            return
        _inert_logged = True
    _logger.warning("app push (FCM, Android) is INERT: %s (set FCM_SERVICE_ACCOUNT_JSON or "
                    "FCM_SERVICE_ACCOUNT_JSON_B64, and FCM_PROJECT_ID, on web)", reason)


def package() -> str:
    raw = (os.environ.get("ANDROID_PACKAGE_NAME") or "").strip()
    return raw if _PACKAGE_RE.match(raw) else DEFAULT_PACKAGE


def _service_account_text() -> str:
    raw = (os.environ.get("FCM_SERVICE_ACCOUNT_JSON") or "").strip()
    if raw:
        return raw
    b64 = (os.environ.get("FCM_SERVICE_ACCOUNT_JSON_B64") or "").strip()
    if not b64:
        return ""
    try:
        return base64.b64decode(b64 + "=" * (-len(b64) % 4), validate=False).decode("utf-8").strip()
    except Exception:
        return "\x00"   # set but undecodable: reported as unreadable below


def config() -> Optional[dict]:
    """The validated FCM settings, or None (and one log line per process) when Android push cannot
    work. Read per call, so blanking a variable turns sending (and Android registration) off."""
    text = _service_account_text()
    if not text:
        _log_inert_once("no service account")
        return None
    try:
        sa = json.loads(text)
    except Exception:
        _log_inert_once("the service account is not JSON")
        return None
    if not isinstance(sa, dict) or sa.get("type") != "service_account":
        _log_inert_once("the JSON is not a service account key file")
        return None
    email = str(sa.get("client_email") or "").strip()
    pem = str(sa.get("private_key") or "")
    if "\\n" in pem and "\n" not in pem:
        pem = pem.replace("\\n", "\n")
    if not _EMAIL_RE.match(email) or "-----BEGIN" not in pem:
        _log_inert_once("client_email or private_key missing")
        return None
    project = (os.environ.get("FCM_PROJECT_ID") or "").strip() or str(sa.get("project_id") or "").strip()
    if not _PROJECT_RE.match(project):
        _log_inert_once("FCM_PROJECT_ID unset or malformed (and the key file names none)")
        return None
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        key = serialization.load_pem_private_key(pem.encode("utf-8"), password=None)
        if not isinstance(key, rsa.RSAPrivateKey):
            _log_inert_once("the service account key is not RSA")
            return None
    except Exception as e:  # malformed key material; the message never echoes the key
        _log_inert_once(f"the service account key is unreadable ({type(e).__name__})")
        return None
    return {"project_id": project, "client_email": email, "key_id": str(sa.get("private_key_id") or "")[:64],
            "private_key": key, "package": package()}


# ── access token ────────────────────────────────────────────────────────────────────────────────

def _b64u(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def assertion_jwt(cfg: dict, now: Optional[int] = None) -> str:
    """Google's service-account grant: RS256, claims {iss, scope, aud, iat, exp} (one hour)."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding
    iat = int(now if now is not None else time.time())
    header = {"alg": "RS256", "typ": "JWT"}
    if cfg.get("key_id"):
        header["kid"] = cfg["key_id"]
    claims = {"iss": cfg["client_email"], "scope": SCOPE, "aud": TOKEN_URI, "iat": iat, "exp": iat + 3600}
    signing_input = (_b64u(json.dumps(header, separators=(",", ":")).encode())
                     + "." + _b64u(json.dumps(claims, separators=(",", ":")).encode()))
    sig = cfg["private_key"].sign(signing_input.encode("ascii"), padding.PKCS1v15(), hashes.SHA256())
    return signing_input + "." + _b64u(sig)


class FcmAuthError(RuntimeError):
    """Google refused the service account (or could not be reached). Never carries the key."""


_tok_lock = threading.Lock()
_tok: dict = {"token": None, "expires": 0.0, "fingerprint": None}


def _fingerprint(cfg: dict) -> tuple:
    nums = cfg["private_key"].public_key().public_numbers()
    return (cfg["client_email"], cfg.get("key_id"), nums.n, cfg["project_id"])


def access_token(cfg: dict, *, force: bool = False, now: Optional[float] = None) -> str:
    """The cached bearer token; minted on first use, near expiry, on a key change, or when forced
    (a 401 from FCM). Raises FcmAuthError when Google refuses."""
    t = float(now if now is not None else time.time())
    fp = _fingerprint(cfg)
    with _tok_lock:
        if (not force and _tok["token"] and _tok["fingerprint"] == fp
                and t < _tok["expires"] - TOKEN_SLACK_SECONDS):
            return _tok["token"]
        status, doc = _post_form(TOKEN_URI, {
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": assertion_jwt(cfg, now=int(t)),
        })
        token = (doc or {}).get("access_token") if status == 200 else None
        if not isinstance(token, str) or not token:
            err = str((doc or {}).get("error") or "")[:64]
            raise FcmAuthError(f"token endpoint answered {status} {err}".strip())
        try:
            ttl = max(60, int((doc or {}).get("expires_in") or 3600))
        except (TypeError, ValueError):
            ttl = 3600
        _tok.update({"token": token, "expires": t + ttl, "fingerprint": fp})
        return token


def _reset_token_cache_for_tests() -> None:
    with _tok_lock:
        _tok.update({"token": None, "expires": 0.0, "fingerprint": None})


# ── message ─────────────────────────────────────────────────────────────────────────────────────

def build_message(token: str, title: str, body: str, *, url=None, category: str = "general",
                  tag=None, ttl_seconds: int = 3600, high_priority: bool = True,
                  actions: Optional[dict] = None, channel: Optional[str] = None,
                  image: Optional[str] = None, group: Optional[str] = None) -> dict:
    """The FCM v1 `message` (the caller wraps it as {"message": ...}). Truncated, never refused.

    `image` (lane RN, `push_media.for_push`): the signed https URL of the alert's small chart. A data-only message
    carries it as `data.image` (the app downloads it within its time budget and draws BigPictureStyle, else the
    words); a message Android draws itself gets `android.notification.image` (Android's own BigPicture).
    `group` (lane RN): `data.group`, the stack the app files the notification in (`sym:NVDA`; else the category).
    An older binary ignores both keys.

    `channel`: the Android notification channel when it is not the category's own. The app creates one channel per
    member category and nothing else (uct-ios UCTChannels), so a notification that is not one of those categories
    (Send to my phone) names the existing channel it rides on; `data.kind` still says what it is.

    `actions` (lane N, `app_alert_actions.describe`) makes it a DATA-ONLY message: no `notification` block at all,
    and the words, the channel, the tag and the buttons' ids ride in `data` for the app to draw (uct-ios
    UCTMessagingService). Android draws a `notification` block itself whenever the app is in the background, and
    what it draws cannot carry buttons. ⛔ The caller passes `actions` ONLY for a phone whose binary draws data
    messages (`app_alert_actions.device_draws_buttons`): an older binary would show nothing for one.
    """
    from api.services import apns
    path = apns.safe_path(url)
    kind = str(category)[:64]
    note = {"title": str(title or "UCT alert")[:120], "body": str(body or "")[:400]}
    acts = None
    if actions:
        from api.services import app_alert_actions
        acts = app_alert_actions.clean(actions)
    android: dict = {"priority": "HIGH" if high_priority else "NORMAL",
                     "ttl": f"{max(0, int(ttl_seconds))}s"}
    data: dict = {"url": path, "kind": kind,
                  "uct": json.dumps({"v": 1, "kind": kind, "url": path}, separators=(",", ":"))}
    t = str(tag)[:64] if tag else None
    if t:
        android["collapse_key"] = t
    msg: dict = {"token": token, "data": data, "android": android}
    img = image if isinstance(image, str) and image.startswith("https://") and len(image) <= apns.MAX_MEDIA_CHARS \
        else None
    if acts:
        # FCM data values are strings. The app reads these flat keys (uct-ios UCTAlertActions.java).
        if img:
            data["image"] = img
        if group:
            data["group"] = str(group)[:64]
        data["title"] = note["title"]
        data["body"] = note["body"]
        data["category"] = acts["category"]
        if t:
            data["tag"] = t
        for key in ("alert", "chart", "snooze"):
            if acts.get(key):
                data[key] = str(acts[key])
    else:
        android_note: dict = {"channel_id": str(channel)[:64] if channel else kind}
        if t:
            android_note["tag"] = t
        if img:
            android_note["image"] = img
        android["notification"] = android_note
        msg["notification"] = note
    while len(json.dumps(msg, separators=(",", ":")).encode("utf-8")) - len(token) > MAX_PAYLOAD_BYTES \
            and note["body"]:
        note["body"] = note["body"][: len(note["body"]) // 2]
        if acts:
            data["body"] = note["body"]
    return msg


# ── transport ───────────────────────────────────────────────────────────────────────────────────

_client = None
_client_lock = threading.Lock()


def _get_client():
    """ONE HTTP client per process (created on first send, never at import)."""
    global _client
    with _client_lock:
        if _client is None:
            import httpx
            _client = httpx.Client(timeout=httpx.Timeout(HTTP_TIMEOUT_SECONDS, connect=5.0))
        return _client


def _post_form(url: str, form: dict) -> tuple[int, Optional[dict]]:
    r = _get_client().post(url, data=form, headers={"accept": "application/json"})
    try:
        return r.status_code, r.json()
    except Exception:
        return r.status_code, None


def _post_json(url: str, doc: dict, headers: dict) -> tuple[int, Optional[dict]]:
    r = _get_client().post(url, json=doc, headers=headers)
    if r.status_code == 200:
        return 200, None
    try:
        return r.status_code, r.json()
    except Exception:
        return r.status_code, None


def error_reason(doc: Optional[dict]) -> Optional[str]:
    """FCM's error code from an error body: the FcmError `errorCode` when present (UNREGISTERED,
    SENDER_ID_MISMATCH, QUOTA_EXCEEDED, ...), `INVALID_TOKEN` for an INVALID_ARGUMENT that names
    the registration token, else the google.rpc status (INVALID_ARGUMENT, UNAVAILABLE, ...)."""
    err = (doc or {}).get("error") if isinstance(doc, dict) else None
    if not isinstance(err, dict):
        return None
    code = None
    names_token = "registration token" in str(err.get("message") or "").lower()
    for d in err.get("details") or []:
        if not isinstance(d, dict):
            continue
        if str(d.get("@type", "")).endswith("google.firebase.fcm.v1.FcmError") and d.get("errorCode"):
            code = str(d["errorCode"])
        for v in d.get("fieldViolations") or []:
            if isinstance(v, dict) and str(v.get("field") or "") == "message.token":
                names_token = True
    status = str(err.get("status") or "") or None
    if (code or status) == "INVALID_ARGUMENT" and names_token:
        return "INVALID_TOKEN"
    return (code or status or None) and str(code or status)[:64]


def send(cfg: dict, message: dict) -> tuple[int, Optional[str]]:
    """Send one message. A 401 re-mints the access token and retries ONCE. Returns (status, reason).
    Raises only on a transport or token-endpoint error; the caller (app_push) catches it."""
    url = SEND_URL.format(project=cfg["project_id"])

    def _headers(force: bool) -> dict:
        return {"authorization": f"Bearer {access_token(cfg, force=force)}",
                "content-type": "application/json; charset=utf-8"}

    status, doc = _post_json(url, {"message": message}, _headers(False))
    if status == 401:
        status, doc = _post_json(url, {"message": message}, _headers(True))
    return status, (None if status == 200 else error_reason(doc))
