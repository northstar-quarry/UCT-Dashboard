"""Phone app extensions: Home Screen widgets and the share sheet (uct-ios lane X11).

The iOS widget extension, the iOS share extension and the Android App Widget run OUTSIDE the app's
WebView, so they cannot use the member's `uct_session` cookie. The app mints them one small,
scoped credential instead:

  POST   /api/app/extensions/token   cookie + UCTApp UA   -> {token, expires_at, scopes}
  DELETE /api/app/extensions/token   bearer (itself)      -> 204
  GET    /api/app/widget/summary     bearer, widget scope -> the compact widget payload
  POST   /api/app/share              bearer, share scope  -> a Notebook note from a shared URL/text
  POST   /api/app/alerts/action      bearer, alerts scope -> a notification's Dismiss / Snooze button
                                     (lane N; rules in api/services/app_alert_actions.py)

WHAT THE TOKEN IS WORTH (the security claim, stated once):
  * It is NOT a session. `get_current_user` never reads it; only the three routes above resolve it
    (`resolve`), and each demands its own scope. It cannot read notes, change settings or sign in.
    The alerts scope can do two things, to the member's own alerts only: mark a bell row read, and
    snooze one of their indicator alerts.
  * It is BOUND TO THE SESSION THAT MINTED IT and dies with it: `resolve` re-validates that session
    through `auth_service.validate_session` on every use. So sign-out, password change or reset,
    "sign out other sessions", 2FA changes, the sharing alarm, account deletion and plain session
    expiry all revoke every extension token of that session with no extra hook. The session
    token is kept in this table (same database, same trust boundary as `sessions` itself, which
    stores it as its primary key) purely for that join; it is never returned or logged.
  * Its own secret is 256 bits from `secrets`, stored only as sha256; one live token per
    (session, device): a re-mint revokes the previous one.

Gate: `APP_EXTENSIONS_ENABLED` (read per call). Unset = ON (owner rule: no members yet, arm fully);
"0"/"false"/"off" turns every route into a 404, which the shell reads as "dark this run".
Ledger row: docs/feature_flags.json. Shell side: uct-ios docs/server-endpoints.md.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import secrets
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional
from zoneinfo import ZoneInfo

from api.services import auth_db, view_urls

_logger = logging.getLogger(__name__)

ENABLED_ENV = "APP_EXTENSIONS_ENABLED"
_OFF_VALUES = ("0", "false", "no", "off")

SCOPE_WIDGET_READ = "app:widget:read"
SCOPE_SHARE_WRITE = "app:share:write"
#: Lane N (2026-12-21): the Dismiss / Snooze buttons on an alert notification (api/services/app_alert_actions.py).
#: A token minted before this existed lacks it and gets 403 there; the app then mints a new one.
SCOPE_ALERTS_ACT = "app:alerts:act"
SCOPES = (SCOPE_WIDGET_READ, SCOPE_SHARE_WRITE, SCOPE_ALERTS_ACT)
TOKEN_PREFIX = "uctx_"  # a label for humans reading a crash log, never trusted by the server

_DEVICE_ID = re.compile(r"^[0-9a-f]{32}$")
_PLATFORMS = ("ios", "android")
_IDEMPOTENCY_KEY = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_SYMBOL = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")

WATCHLIST_ROWS = 6
INDEX_SYMBOLS = ("SPY", "QQQ", "IWM", "DIA")
SUMMARY_CACHE_SECONDS = 30
ET = ZoneInfo("America/New_York")

# Refresh hints for the widgets (seconds). iOS grants a frequently viewed widget 40-70 reloads a day;
# Android's WorkManager floor is 15 minutes. Outside the session nothing moves, so the hint is the next
# pre-open (the shells add their own jitter so every phone does not knock at 09:25:00 sharp).
REFRESH_RTH = 15 * 60
REFRESH_EXTENDED = 30 * 60
PRE_OPEN_LEAD = 5 * 60

_SCHEMA = """
CREATE TABLE IF NOT EXISTS app_extension_tokens (
  id             TEXT    PRIMARY KEY,
  user_id        TEXT    NOT NULL,
  token_hash     TEXT    NOT NULL UNIQUE,
  session_token  TEXT    NOT NULL,
  device_id      TEXT    NOT NULL,
  platform       TEXT    NOT NULL,
  scopes         TEXT    NOT NULL,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL,
  last_used_at   INTEGER,
  revoked_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_app_ext_tokens_session ON app_extension_tokens(session_token);
CREATE INDEX IF NOT EXISTS idx_app_ext_tokens_user ON app_extension_tokens(user_id);
CREATE TABLE IF NOT EXISTS app_share_receipts (
  user_id     TEXT    NOT NULL,
  key         TEXT    NOT NULL,
  note_id     TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
"""

LAST_USED_WRITE_INTERVAL = 300
RECEIPT_DAYS = 30


class ExtensionError(Exception):
    """A refusal: the HTTP status and the member-facing sentence."""

    def __init__(self, status: int, reason: str):
        super().__init__(reason)
        self.status = status
        self.reason = reason


def is_enabled() -> bool:
    """Read PER CALL. Unset means ON (see the module docstring); an explicit off value is the kill switch."""
    raw = os.environ.get(ENABLED_ENV)
    return raw is None or raw.strip().lower() not in _OFF_VALUES


def _hash(secret: str) -> str:
    return hashlib.sha256((secret or "").encode("utf-8")).hexdigest()


_ensured: set = set()
_ensure_lock = threading.Lock()


def _conn():
    conn = auth_db.get_connection()
    key = auth_db._DB_PATH
    if key not in _ensured:
        with _ensure_lock:
            conn.executescript(_SCHEMA)
            _ensured.add(key)
    return conn


def _session_expiry(conn, session_token: str) -> Optional[int]:
    row = conn.execute("SELECT expires_at FROM sessions WHERE token = ?", (session_token,)).fetchone()
    if row is None:
        return None
    try:
        exp = datetime.fromisoformat(str(row[0]))
    except ValueError:
        return None
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    return int(exp.timestamp())


# ── mint / resolve / revoke ───────────────────────────────────────────────────────────────────

def mint(user: dict, session_token: str, *, device_id: str, platform: str,
         now: Optional[int] = None) -> dict[str, Any]:
    """A new extension token for this member's app on this device, bound to the calling session.

    The caller has already authenticated the session (`get_current_user`). Expires with the session.
    """
    did = (device_id or "").strip()
    if not _DEVICE_ID.match(did):
        raise ExtensionError(400, "device_id must be 32 lowercase hex characters")
    plat = (platform or "").strip().lower()
    if plat not in _PLATFORMS:
        raise ExtensionError(400, "platform must be ios or android")
    if not session_token:
        raise ExtensionError(401, "Sign in first")
    t = int(now if now is not None else time.time())
    conn = _conn()
    try:
        expires = _session_expiry(conn, session_token)
        if expires is None or expires <= t:
            raise ExtensionError(401, "Sign in first")
        conn.execute(
            "UPDATE app_extension_tokens SET revoked_at = ? "
            "WHERE session_token = ? AND device_id = ? AND revoked_at IS NULL",
            (t, session_token, did))
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)
        conn.execute(
            "INSERT INTO app_extension_tokens (id, user_id, token_hash, session_token, device_id, platform, "
            "scopes, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)",
            (secrets.token_hex(16), str(user["id"]), _hash(token), session_token, did, plat,
             " ".join(SCOPES), t, expires))
        conn.commit()
        return {"token": token, "expires_at": expires, "scopes": list(SCOPES)}
    finally:
        conn.close()


def resolve(presented: Optional[str], scope: str, *, now: Optional[int] = None) -> dict[str, Any]:
    """Bearer -> {user, token_id}, or ExtensionError(401/403). Fails closed on every path: unknown,
    revoked, expired, a session that is gone or expired, a missing scope."""
    from api.services.auth_service import validate_session

    tok = (presented or "").strip()
    if not tok or len(tok) > 256:
        raise ExtensionError(401, "Sign in to UCT Intelligence")
    t = int(now if now is not None else time.time())
    conn = _conn()
    try:
        row = conn.execute("SELECT * FROM app_extension_tokens WHERE token_hash = ?", (_hash(tok),)).fetchone()
        if row is None or row["revoked_at"] or int(row["expires_at"]) <= t:
            raise ExtensionError(401, "Sign in to UCT Intelligence")
        session_token = row["session_token"]
        token_id = row["id"]
        scopes = set(str(row["scopes"]).split())
        if not row["last_used_at"] or t - int(row["last_used_at"]) >= LAST_USED_WRITE_INTERVAL:
            conn.execute("UPDATE app_extension_tokens SET last_used_at = ? WHERE id = ?", (t, token_id))
            conn.commit()
    finally:
        conn.close()
    # The session is the authority: signed out, expired, revoked or a different member = no access.
    user = validate_session(session_token)
    if not user or str(user.get("id")) != str(row["user_id"]):
        raise ExtensionError(401, "Sign in to UCT Intelligence")
    if scope not in scopes:
        raise ExtensionError(403, "This app credential cannot do that")
    return {"user": user, "token_id": token_id}


def revoke_presented(presented: Optional[str], *, now: Optional[int] = None) -> bool:
    """The shell's sign-out: the token revokes itself. Unknown/already revoked -> False."""
    tok = (presented or "").strip()
    if not tok:
        return False
    t = int(now if now is not None else time.time())
    conn = _conn()
    try:
        cur = conn.execute("UPDATE app_extension_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
                           (t, _hash(tok)))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def purge_expired(now: Optional[int] = None) -> int:
    """Housekeeping: drop rows that can never resolve again and old share receipts."""
    t = int(now if now is not None else time.time())
    conn = _conn()
    try:
        n = conn.execute("DELETE FROM app_extension_tokens WHERE expires_at <= ? OR revoked_at <= ?",
                         (t - 86400, t - 7 * 86400)).rowcount
        conn.execute("DELETE FROM app_share_receipts WHERE created_at <= ?", (t - RECEIPT_DAYS * 86400,))
        conn.commit()
        return n
    finally:
        conn.close()


# ── the market clock for refresh hints ────────────────────────────────────────────────────────

def _next_open(now_et: datetime) -> datetime:
    from api.services import session_calendar as cal
    d: date = now_et.date()
    open_today = datetime.combine(d, datetime.min.time(), tzinfo=ET).replace(hour=9, minute=30)
    if cal.is_trading_day(d) and now_et < open_today:
        return open_today
    for _ in range(14):
        d = d + timedelta(days=1)
        if cal.is_trading_day(d):
            return datetime.combine(d, datetime.min.time(), tzinfo=ET).replace(hour=9, minute=30)
    return open_today + timedelta(days=1)


def market_clock(now: Optional[float] = None) -> dict[str, Any]:
    """{session: rth|pre|post|closed, next_open, refresh_after} (unix seconds)."""
    from api.services import session_calendar as cal
    t = float(now if now is not None else time.time())
    now_et = datetime.fromtimestamp(t, tz=ET)
    session = cal.session_at(now_et)
    nxt = _next_open(now_et)
    if session == "rth":
        refresh = t + REFRESH_RTH
        next_open = None
    elif session in ("pre", "post"):
        refresh = min(t + REFRESH_EXTENDED, max(t + 60, nxt.timestamp() - PRE_OPEN_LEAD)) \
            if session == "pre" else t + REFRESH_EXTENDED
        next_open = int(nxt.timestamp())
    else:
        refresh = max(t + REFRESH_RTH, nxt.timestamp() - PRE_OPEN_LEAD)
        next_open = int(nxt.timestamp())
    return {"session": session, "next_open": next_open, "refresh_after": int(refresh)}


# ── the widget summary ────────────────────────────────────────────────────────────────────────

def _watchlist(user_id: str) -> Optional[dict[str, Any]]:
    """The list the Today page's "My watchlist" shows: the Flagged list when it holds symbols, else the
    member's most recently edited own list that holds symbols (app/src/pages/today/Today.jsx
    primaryWatchlist). READ ONLY: never creates the Flagged list (get_or_create_flagged_list does)."""
    conn = auth_db.get_connection()
    try:
        def items(wl_id: str) -> list[str]:
            rows = conn.execute(
                "SELECT sym FROM watchlist_items WHERE watchlist_id = ? ORDER BY sort_order ASC, added_at DESC LIMIT 50",
                (wl_id,)).fetchall()
            out: list[str] = []
            for r in rows:
                s = str(r[0] or "").strip().upper()
                if _SYMBOL.match(s) and s not in out:
                    out.append(s)
                if len(out) == WATCHLIST_ROWS:
                    break
            return out

        flagged = conn.execute("SELECT id, name FROM watchlists WHERE user_id = ? AND is_flagged_list = 1 LIMIT 1",
                               (user_id,)).fetchone()
        if flagged is not None:
            syms = items(flagged["id"])
            if syms:
                return {"id": flagged["id"], "name": flagged["name"] or "Flagged", "source": "flagged", "symbols": syms}
        lists = conn.execute(
            "SELECT id, name FROM watchlists WHERE user_id = ? AND (is_flagged_list = 0 OR is_flagged_list IS NULL) "
            "AND (is_prebuilt = 0 OR is_prebuilt IS NULL) ORDER BY updated_at DESC LIMIT 20", (user_id,)).fetchall()
        for wl in lists:
            syms = items(wl["id"])
            if syms:
                return {"id": wl["id"], "name": wl["name"] or "Watchlist", "source": "list", "symbols": syms}
        return None
    finally:
        conn.close()


def _num(v: Any) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def _quotes(symbols: list[str]) -> dict[str, dict[str, Any]]:
    """Last price + % change from the shared live-prices cache (15 s, one vendor batch on a miss)."""
    if not symbols:
        return {}
    try:
        from api.routers import live_prices
        got = live_prices.get_live_prices(tickers=",".join(symbols), user=None, response=None)
    except Exception as e:  # noqa: BLE001 -- a widget shows "as of" data rather than an error
        _logger.warning("app widget: quotes failed (%s)", type(e).__name__)
        return {}
    return got if isinstance(got, dict) else {}


def _row(sym: str, q: Optional[dict[str, Any]]) -> dict[str, Any]:
    q = q or {}
    observed = q.get("observed_at") or (q.get("fetched_at_ms") and int(q["fetched_at_ms"]) // 1000) \
        or q.get("session_close_at")
    return {
        "sym": sym,
        "last": _num(q.get("price")),
        "chg_pct": _num(q.get("change_pct")),
        "closed": bool(q.get("market_closed")),
        "as_of": int(observed) if _num(observed) else None,
        "url": view_urls.chart_url(sym) or view_urls.CHARTS_PATH,
    }


def _exposure(user: dict) -> dict[str, Any]:
    """The wire's UCT Exposure Rating (the one exposure authority), for paid members only (as /api/breadth)."""
    from api.middleware.auth_middleware import is_paid_user
    from api.services.auth_service import get_user_plan
    try:
        paid = is_paid_user({**user, "plan": get_user_plan(user["id"])})
    except Exception:  # noqa: BLE001 -- any doubt = not paid
        paid = False
    if not paid:
        return {"locked": True, "score": None, "regime": None, "word": None, "as_of": None}
    try:
        from api.services.journal_two.regime import get_current_regime, regime_word
        r = get_current_regime()
    except Exception as e:  # noqa: BLE001
        _logger.warning("app widget: exposure failed (%s)", type(e).__name__)
        r = {}
    score = _num(r.get("score"))
    regime = r.get("regime")
    word = None
    if regime:
        try:
            word = regime_word(regime)
        except Exception:  # noqa: BLE001
            word = None
    return {"locked": False, "score": round(score) if score is not None else None, "regime": regime,
            "word": word, "as_of": r.get("asOf")}


def summary(user: dict, *, now: Optional[float] = None) -> dict[str, Any]:
    """The compact widget payload (a few hundred bytes). Cached per member for 30 s."""
    from api.services.cache import cache
    uid = str(user["id"])
    key = f"app_widget_summary:{uid}"
    hit = cache.get(key)
    if hit is not None and now is None:
        return hit
    t = float(now if now is not None else time.time())
    wl = _watchlist(uid)
    syms = list(wl["symbols"]) if wl else []
    quotes = _quotes(syms + [s for s in INDEX_SYMBOLS if s not in syms])
    rows = [_row(s, quotes.get(s)) for s in syms]
    stamps = [r["as_of"] for r in rows if r["as_of"]]
    out = {
        "v": 1,
        "generated_at": int(t),
        **market_clock(t),
        "watchlist": ({"name": wl["name"], "source": wl["source"], "rows": rows,
                       "as_of": min(stamps) if stamps else None, "url": view_urls.CHARTS_PATH} if wl else None),
        "pulse": {
            "exposure": _exposure(user),
            "indices": [_row(s, quotes.get(s)) for s in INDEX_SYMBOLS],
            "url": "/today",
        },
    }
    if now is None:
        cache.set(key, out, ttl=SUMMARY_CACHE_SECONDS)
    return out


# ── share into the Notebook ───────────────────────────────────────────────────────────────────

def _md_escape(s: str) -> str:
    return re.sub(r"([\\`*_\[\]<>#|])", r"\\\1", s)


def _share_markdown(url: Optional[str], title: str, text: str, thought: str) -> str:
    parts: list[str] = []
    if thought:
        parts.append(_md_escape(thought))
    if url:
        parts.append(f"[{_md_escape(title or url)}]({url})")
    if text:
        parts.append("\n".join("> " + _md_escape(line) if line.strip() else ">" for line in text.splitlines()))
    return "\n\n".join(parts)


_URL_IN_TEXT = re.compile(r"https?://[^\s<>\"']+", re.I)
_TRAILING_PUNCT = ".,;:!?'\""  # ')' is legal inside URLs (shareTarget.js trimUrlTail)


def _urls_in(text: str) -> list[str]:
    return [m.group(0).rstrip(_TRAILING_PUNCT) for m in _URL_IN_TEXT.finditer(text or "")]


def parse_share(*, title: str = "", text: str = "", url: str = "") -> dict[str, str]:
    """One share payload, read exactly as the website's share sheet reads it
    (app/src/pages/journal-2-0/lib/shareTarget.js parseShare): an explicit url wins, else the first
    URL in the text; the passage is what the sending app said ABOUT the link (never the link, never a
    repeat of the title); with no link, title + text become the member's own thought."""
    clean_title, clean_text, given = (title or "").strip(), (text or "").strip(), (url or "").strip()
    if given and not re.match(r"^https?://", given, re.I):
        given = ""
    in_text = _urls_in(clean_text)
    resolved = given or (in_text[0] if in_text else "")
    if not resolved:
        parts = []
        if clean_title and not clean_text.startswith(clean_title):
            parts.append(clean_title)
        if clean_text:
            parts.append(clean_text)
        return {"url": "", "title": "", "passage": "", "thought": "\n\n".join(parts)}
    remainder = clean_text if given else re.sub(r"[ \t]{2,}", " ", clean_text.replace(in_text[0], " ", 1)).strip()
    passage = remainder if remainder and remainder != clean_title else ""
    return {"url": resolved, "title": " ".join(clean_title.split()), "passage": passage, "thought": ""}


def share(user: dict, *, url: Any = None, text: Any = None, title: Any = None, thought: Any = None,
          idempotency_key: Any = None, now: Optional[int] = None) -> dict[str, Any]:
    """A shared URL / text / tweet -> a new Notebook note, through the SAME doors as the website:
    the note is created by `note_personal_api.create_note_from_markdown` (the personal API's note
    door) and a shared URL is attached as a web source by `web_capture_store.capture_web_source`
    (the one capture path every door uses: rights tier, provenance, tenant isolation). The
    website's share sheet (/journal/share, ShareTargetPage.jsx) feeds that same capture path.

    Idempotent per (member, key): the share extension retries with the same key after a timeout,
    and a repeat returns the first note instead of a duplicate (Evernote's offline-share bug).
    """
    from api.middleware.auth_middleware import is_paid_user
    from api.services.auth_service import get_user_plan
    from api.services.journal_two import note_personal_api as papi
    from api.services.journal_two import web_capture, web_capture_store

    key = str(idempotency_key or "")
    if not _IDEMPOTENCY_KEY.match(key):
        raise ExtensionError(400, "idempotency_key must be 8-64 characters of A-Z a-z 0-9 _ -")
    try:
        paid = is_paid_user({**user, "plan": get_user_plan(user["id"])})
    except Exception:  # noqa: BLE001
        paid = False
    if not paid:
        raise ExtensionError(402, "Saving to the Notebook isn't included in this account.")

    def clean(v: Any, limit: int) -> str:
        return str(v).strip()[:limit] if isinstance(v, str) else ""

    parsed = parse_share(title=clean(title, 300), text=clean(text, 20000), url=clean(url, 2048))
    thought_s = "\n\n".join(p for p in (clean(thought, 4000), parsed["thought"]) if p)
    url_s, title_s, text_s = parsed["url"], parsed["title"], parsed["passage"]
    if not url_s and not text_s and not thought_s:
        raise ExtensionError(400, "Nothing to save: share a link or some text.")

    with _share_lock:  # check + create + receipt as one step: a retry racing its original makes ONE note
        return _share_once(str(user["id"]), key, url_s, title_s, text_s, thought_s,
                           int(now if now is not None else time.time()))


_share_lock = threading.Lock()


def _share_once(uid: str, key: str, url_s: str, title_s: str, text_s: str, thought_s: str, t: int) -> dict[str, Any]:
    from api.services.journal_two import note_personal_api as papi
    from api.services.journal_two import web_capture, web_capture_store

    conn = _conn()
    try:
        prior = conn.execute("SELECT note_id FROM app_share_receipts WHERE user_id = ? AND key = ?",
                             (uid, key)).fetchone()
    finally:
        conn.close()
    if prior is not None:
        return {"note_id": prior["note_id"], "url": papi.note_url(prior["note_id"]), "deduped": True}

    note_title = title_s or (text_s.splitlines()[0][:120] if text_s else "") or url_s or "Shared"
    try:
        note = papi.create_note_from_markdown(uid, title=note_title,
                                              markdown=_share_markdown(url_s or None, title_s, text_s, thought_s))
    except papi.PersonalApiError as e:
        raise ExtensionError(e.status, e.message) from e
    note_id = note["id"]
    source_attached = False
    if url_s:
        try:
            payload = {"tier": web_capture.TIER_REFERENCE, "url": url_s, "title": title_s or None}
            if text_s:
                try:
                    web_capture_store.capture_web_source(uid, note_id, {**payload, "tier": web_capture.TIER_PASSAGE,
                                                                        "passage": text_s})
                    source_attached = True
                except web_capture.CaptureRightsError:
                    pass  # a passage over the rights limit is kept as a reference, as the web dialog does
            if not source_attached:
                web_capture_store.capture_web_source(uid, note_id, payload)
                source_attached = True
        except Exception as e:  # noqa: BLE001 -- the note (with the link) is saved either way
            _logger.info("app share: source not attached (%s)", type(e).__name__)
    conn = _conn()
    try:
        conn.execute("INSERT OR IGNORE INTO app_share_receipts (user_id, key, note_id, created_at) VALUES (?,?,?,?)",
                     (uid, key, note_id, t))
        conn.commit()
    finally:
        conn.close()
    return {"note_id": note_id, "url": papi.note_url(note_id), "deduped": False, "source": source_attached}
