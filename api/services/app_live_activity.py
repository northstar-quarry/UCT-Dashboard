"""Lock-screen "Watch a ticker" for the phone apps: the server side (uct-ios lane L, roadmap X14).

A member pins ONE ticker from the chart. The iPhone shows it as a Live Activity (Lock Screen and
Dynamic Island), the Android phone as an ongoing notification: last price, today's change and the
distance to the member's nearest price alert. While the app is open the page feeds it the prices
it already shows. This module is what keeps it current with the app CLOSED, when push is armed:

  * `app_live_activities`  one row per running watch: whose it is, the symbol, the alert level,
                           and the push token to reach it (iPhone: the activity's own ActivityKit
                           token; Android: the phone's FCM token, the one app push already uses);
  * register / unregister, OWNER-scoped (the page calls them with the member's session, exactly
                           as it registers the APNs device token);
  * `on_quotes`            the sender. iPhone: an APNs `liveactivity` push on the existing client
                           (`apns.send`). Android: an FCM data message the app turns into its
                           notification (`fcm.send`);
  * `sweep`                ends a watch whose time is up (the session end, 8 hours at most), with the
                           last numbers it showed.

NO NEW POLLING LOOP. The price-alert evaluator (`price_alert_evaluator.py`, one cycle a minute,
04:00-20:00 ET on trading days) already fetches every armed symbol through the shared
live-prices cache. It asks `watched_symbols()` for the symbols to add to that same batch and
hands what it fetched to `on_quotes`. So a watch costs at most one more ticker in a vendor call
that was happening anyway, and nothing at all while the evaluator is off.

WHAT IS SENT is exactly what a Home Screen widget row may show (`app_extensions._row`: last,
change %, the price's own time), plus the member's own alert level. Stocks and ETFs only: a
currency pair carries a data credit the Lock Screen has no room for, so one is refused here.

THE WIRE FORMAT is uct-ios `UCTLiveWatch.State` (Swift) / `UCTLiveWatch.java`: ActivityKit decodes
`aps.content-state` by these exact key names, so `state_of` is the contract. Renaming a key here
stops every iPhone from updating. `tests/test_app_live_activity.py` pins the payload that the
Swift tests decode.

⛔ NEVER BLOCKS OR RAISES INTO THE ALERT PATH (the `app_push` rule): the evaluator's two calls
read env and the database and hand every HTTP request to this module's own one-thread executor.

DARK: `APP_LIVE_ACTIVITY_ENABLED` (read per call, unset = OFF). Off: every route answers 404
before identity, `watched_symbols` returns [] before touching the database and `on_quotes`
returns at once. Sending also needs `APP_PUSH_ENABLED` (the phone-push master switch) and a
configured sender for the row's platform. Nothing here can be proven against Apple or Google
until the developer accounts exist: arm it only after a TestFlight build has shown a watch
updating from a push (docs/feature_flags.json).

⛔ Logs carry the host, the status and the vendor's reason only, never a token.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Optional

_logger = logging.getLogger(__name__)

ENABLED_ENV = "APP_LIVE_ACTIVITY_ENABLED"
PLATFORMS = ("ios", "android")

#: Apple ends a Live Activity after 8 hours; a watch never runs longer on either platform.
MAX_SECONDS = 8 * 3600
#: Routine updates: at most one per watch per this many seconds (the evaluator's own cadence).
MIN_PUSH_SECONDS = 60
#: With nothing shown changing, one update this often keeps a quiet tape from reading as stale.
KEEP_FRESH_SECONDS = 150
#: The app marks a price stale this long after its own time (uct-ios UCTLiveWatch.staleAfter).
STALE_SECONDS = 180
#: A finished watch ("Hit 185.00", "Session ended") stays on the Lock Screen this long.
LINGER_SECONDS = 15 * 60
#: Ceilings: one member, one watch (8 h at one a minute), one evaluator cycle.
MAX_PER_USER = 2
MAX_PUSHES_PER_WATCH = 480
MAX_PUSHES_PER_CYCLE = 100
MAX_PRICE = 10_000_000.0

#: The APNs topic suffix and push type Apple requires for a Live Activity push.
APNS_TOPIC_SUFFIX = ".push-type.liveactivity"
APNS_PUSH_TYPE = "liveactivity"
#: The FCM data message's `kind` (uct-ios UCTMessagingService hands it to UCTLiveWatchNotifier).
FCM_KIND = "live_watch"

_ACTIVITY_ID = re.compile(r"^w[0-9a-f]{16}$")
_SYMBOL = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")
_LEVEL_KINDS = ("above", "below")
PHASES = ("live", "hit", "closed")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS app_live_activities (
  user_id       TEXT    NOT NULL,
  activity_id   TEXT    NOT NULL,
  platform      TEXT    NOT NULL,
  token         TEXT    NOT NULL,
  token_hash    TEXT    NOT NULL,
  environment   TEXT    NOT NULL DEFAULT 'production',
  bundle_id     TEXT    NOT NULL,
  symbol        TEXT    NOT NULL,
  level         REAL,
  level_kind    TEXT,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  last_sent_at  INTEGER,
  last_shown    TEXT,
  sent_count    INTEGER NOT NULL DEFAULT 0,
  last_status   INTEGER,
  last_reason   TEXT,
  PRIMARY KEY (user_id, activity_id)
);
CREATE INDEX IF NOT EXISTS idx_app_live_activities_user ON app_live_activities(user_id);
CREATE INDEX IF NOT EXISTS idx_app_live_activities_expires ON app_live_activities(expires_at);
"""


class LiveActivityError(Exception):
    """A refusal: the HTTP status and the sentence the page may show."""

    def __init__(self, status: int, reason: str):
        super().__init__(reason)
        self.status = status
        self.reason = reason


def is_enabled() -> bool:
    """Read PER CALL. Unset means OFF."""
    return os.environ.get(ENABLED_ENV, "0").strip().lower() in ("1", "true", "yes", "on")


def push_armed() -> bool:
    """The flag AND the phone-push master switch: a member with push off gets no lock-screen pushes either."""
    from api.services import app_push
    return is_enabled() and app_push.is_enabled()


# ── storage ─────────────────────────────────────────────────────────────────────────────────────

_ensured: set = set()
_ensure_lock = threading.Lock()


def _conn():
    from api.services import auth_db
    conn = auth_db.get_connection()
    key = auth_db._DB_PATH
    if key not in _ensured:
        with _ensure_lock:
            conn.executescript(_SCHEMA)
            _ensured.add(key)
    return conn


def _token_hash(token: str) -> str:
    return hashlib.sha256((token or "").encode("utf-8")).hexdigest()[:40]


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _price(v: Any) -> Optional[float]:
    f = _num(v)
    return f if f is not None and 0 < f <= MAX_PRICE else None


def watchable(symbol: str) -> bool:
    """A plain stock or ETF ticker: never a currency pair, a ratio or a breadth series."""
    if not isinstance(symbol, str) or not _SYMBOL.match(symbol):
        return False
    try:
        from api.services import breadth_symbols
        if breadth_symbols.is_breadth_symbol(symbol):
            return False
    except Exception:  # noqa: BLE001 -- an unreadable helper never widens what is watchable
        return False
    try:
        from api.routers import live_prices
        if live_prices._is_pair(symbol):
            return False
    except Exception:  # noqa: BLE001
        return False
    return True


def sender_for(platform: str) -> Optional[dict]:
    """The configured sender for a platform (APNs for iOS, FCM for Android), or None."""
    from api.services import apns, fcm
    if platform == "ios":
        return apns.config()
    if platform == "android":
        return fcm.config()
    return None


def register(user_id, *, activity_id: str, platform: str, token: str, environment: str = "production",
             bundle_id: str = "", symbol: str = "", level=None, level_kind: Optional[str] = None,
             ends_at=None, now: Optional[float] = None) -> dict:
    """Register (or refresh) one running watch for `user_id`. Raises LiveActivityError.

    The same activity id again replaces its row (a rotated token, a moved alert level). A phone has
    one watch at a time, so an Android registration replaces any other row with the same FCM token;
    a member keeps at most `MAX_PER_USER` rows (the oldest goes).
    """
    from api.services import apns, fcm
    uid = str(user_id or "").strip()
    if not uid:
        raise LiveActivityError(401, "Sign in first")
    aid = str(activity_id or "").strip()
    if not _ACTIVITY_ID.match(aid):
        raise LiveActivityError(400, "unknown watch id")
    if platform not in PLATFORMS:
        raise LiveActivityError(400, "unknown platform")
    sym = str(symbol or "").strip().upper()
    if not watchable(sym):
        raise LiveActivityError(400, "this symbol cannot be watched on the Lock Screen")
    lvl = None
    kind = None
    if level is not None:
        lvl = _price(level)
        if lvl is None:
            raise LiveActivityError(400, "the alert level is not a price")
        if level_kind not in _LEVEL_KINDS:
            raise LiveActivityError(400, "an alert level is above or below the price")
        kind = level_kind
    t = float(now if now is not None else time.time())
    end = _num(ends_at)
    if end is not None and end > 1e11:
        end = end / 1000.0
    expires = int(min(end, t + MAX_SECONDS)) if end is not None and end > t + 60 else int(t + MAX_SECONDS)

    if platform == "ios":
        cfg = apns.config()
        if cfg is None:
            raise LiveActivityError(503, "Lock Screen updates are not configured yet")
        tok = str(token or "").strip().lower()
        if not apns.TOKEN_RE.match(tok):
            raise LiveActivityError(400, "not a Live Activity push token")
        if environment not in apns.HOSTS or environment not in cfg["environments"]:
            raise LiveActivityError(400, f"{str(environment)[:16]} push is not enabled on this server")
        if bundle_id != cfg["topic"]:
            raise LiveActivityError(400, "this app is not the one the server sends to")
    else:
        fcfg = fcm.config()
        if fcfg is None:
            raise LiveActivityError(503, "Lock Screen updates are not configured yet")
        tok = str(token or "").strip()
        if not fcm.TOKEN_RE.match(tok):
            raise LiveActivityError(400, "not an FCM registration token")
        if environment != "production":
            raise LiveActivityError(400, "unknown FCM environment")
        if bundle_id != fcfg["package"]:
            raise LiveActivityError(400, "this app is not the one the server sends to")
    h = _token_hash(tok)
    with _conn() as conn:
        if platform == "android":
            # one watch per phone: the FCM token IS the phone
            conn.execute("DELETE FROM app_live_activities WHERE token_hash=? AND NOT (user_id=? AND activity_id=?)",
                         (h, uid, aid))
        conn.execute(
            "INSERT INTO app_live_activities (user_id, activity_id, platform, token, token_hash, environment, "
            "bundle_id, symbol, level, level_kind, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(user_id, activity_id) DO UPDATE SET platform=excluded.platform, token=excluded.token, "
            "token_hash=excluded.token_hash, environment=excluded.environment, bundle_id=excluded.bundle_id, "
            "symbol=excluded.symbol, level=excluded.level, level_kind=excluded.level_kind, "
            "expires_at=excluded.expires_at",
            (uid, aid, platform, tok, h, environment, bundle_id, sym, lvl, kind, int(t), expires))
        conn.execute(
            "DELETE FROM app_live_activities WHERE user_id=? AND activity_id NOT IN ("
            " SELECT activity_id FROM app_live_activities WHERE user_id=?"
            " ORDER BY created_at DESC, rowid DESC LIMIT ?)", (uid, uid, MAX_PER_USER))
    return {"registered": True, "expires_at": expires}


def unregister(user_id, activity_id: str) -> bool:
    with _conn() as conn:
        cur = conn.execute("DELETE FROM app_live_activities WHERE user_id=? AND activity_id=?",
                           (str(user_id), str(activity_id or "")))
        return cur.rowcount > 0


def unregister_all(user_id) -> int:
    """Sign-out, a deletion request: every watch of the member stops being pushed to."""
    with _conn() as conn:
        return conn.execute("DELETE FROM app_live_activities WHERE user_id=?", (str(user_id),)).rowcount


def list_for_user(user_id) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute("SELECT * FROM app_live_activities WHERE user_id=? ORDER BY created_at DESC",
                            (str(user_id),)).fetchall()
    return [dict(r) for r in rows]


def _active_rows(now: float) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute("SELECT * FROM app_live_activities WHERE expires_at > ? ORDER BY created_at",
                            (int(now),)).fetchall()
    return [dict(r) for r in rows]


def _delete(user_id: str, activity_id: str) -> None:
    with _conn() as conn:
        conn.execute("DELETE FROM app_live_activities WHERE user_id=? AND activity_id=?", (user_id, activity_id))


def _stamp(user_id: str, activity_id: str, *, status: int, reason: Optional[str], shown: Optional[str],
           sent: bool, now: float) -> None:
    with _conn() as conn:
        if sent:
            conn.execute("UPDATE app_live_activities SET last_sent_at=?, last_shown=?, sent_count=sent_count+1, "
                         "last_status=?, last_reason=NULL WHERE user_id=? AND activity_id=?",
                         (int(now), shown, int(status), user_id, activity_id))
        else:
            conn.execute("UPDATE app_live_activities SET last_status=?, last_reason=? WHERE user_id=? AND activity_id=?",
                         (int(status), reason, user_id, activity_id))


# ── what a watch shows (the wire format: uct-ios UCTLiveWatch.State) ───────────────────────────────

def as_of_of(quote: dict, now: float) -> int:
    """The price's OWN time (unix seconds), the way a widget row reads it; the fetch time when the
    row carries none. Never later than now."""
    observed = quote.get("observed_at") or (quote.get("fetched_at_ms") and int(quote["fetched_at_ms"]) // 1000)
    t = _num(observed)
    if t is None or t < 1e9:
        return int(now)
    return int(min(t, now))


def state_of(row: dict, quote: dict, *, now: float, phase: str = "live", session: Optional[str] = None) -> Optional[dict]:
    """One state for one watch from one live-prices row, or None when the row has no usable price.
    Keys = the Swift `UCTLiveWatch.State` property names. `level` / `levelKind` are left out when the
    member has no alert on the symbol; `phase` is always sent."""
    last = _price(quote.get("price"))
    if last is None:
        return None
    out: dict[str, Any] = {"last": last}
    chg = _num(quote.get("change_pct"))
    if chg is not None and abs(chg) <= 1000:
        out["changePct"] = round(chg, 2)
    out["asOf"] = as_of_of(quote, now)
    lvl = _price(row.get("level"))
    if lvl is not None and row.get("level_kind") in _LEVEL_KINDS:
        out["level"] = lvl
        out["levelKind"] = row["level_kind"]
    out["phase"] = phase if phase in PHASES else "live"
    if session in ("rth", "pre", "post", "closed"):
        out["session"] = session
    return out


def is_hit(state: dict) -> bool:
    """The price has reached the member's level (the app applies the same rule to local updates)."""
    last, lvl, kind = state.get("last"), state.get("level"), state.get("levelKind")
    if last is None or lvl is None:
        return False
    return last >= lvl if kind == "above" else (last <= lvl if kind == "below" else False)


def last_state_of(row: dict) -> Optional[dict]:
    """The state last pushed to this watch (`last_shown` holds it as JSON), or None when nothing was ever
    pushed or the column is unreadable. Only the wire keys come back, with numbers checked again."""
    raw = row.get("last_shown")
    if not isinstance(raw, str) or not raw.startswith("{"):
        return None
    try:
        doc = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(doc, dict) or _price(doc.get("last")) is None:
        return None
    out: dict[str, Any] = {"last": _price(doc.get("last"))}
    chg = _num(doc.get("changePct"))
    if chg is not None and abs(chg) <= 1000:
        out["changePct"] = chg
    as_of = _num(doc.get("asOf"))
    if as_of is not None and as_of >= 1e9:
        out["asOf"] = int(as_of)
    lvl = _price(doc.get("level"))
    if lvl is not None and doc.get("levelKind") in _LEVEL_KINDS:
        out["level"], out["levelKind"] = lvl, doc["levelKind"]
    out["phase"] = doc.get("phase") if doc.get("phase") in PHASES else "live"
    if doc.get("session") in ("rth", "pre", "post", "closed"):
        out["session"] = doc["session"]
    return out


def shown_key(state: dict) -> str:
    """What the views print from a state: two states with the same key need no push."""
    last = state.get("last") or 0.0
    digits = 4 if abs(last) < 1 else 2
    chg = state.get("changePct")
    return f"{last:.{digits}f}|{'' if chg is None else f'{chg:.2f}'}|{state.get('level') or ''}|{state.get('phase')}"


# ── payloads ────────────────────────────────────────────────────────────────────────────────────

def apns_payload(state: dict, *, event: str, now: float, linger: bool = True) -> bytes:
    """The `liveactivity` push: `aps` = {timestamp, event, content-state} plus `stale-date` on an update
    and `dismissal-date` on an end (Apple: "Starting and updating Live Activities with ActivityKit push
    notifications"). No `alert`: the member's own price alert is the notification; this only redraws.

    An end normally lingers (`dismissal-date` 15 minutes on: "Hit 185.00" stays readable). `linger=False`
    sets it to now, which removes the activity at once: for an end that has no numbers to show, because
    a push REPLACES the whole state on iPhone and a state with no price would draw as "--"."""
    aps: dict[str, Any] = {"timestamp": int(now), "event": "end" if event == "end" else "update",
                           "content-state": state}
    if event == "end":
        aps["dismissal-date"] = int(now) + (LINGER_SECONDS if linger else 0)
    else:
        aps["stale-date"] = int(state.get("asOf") or now) + STALE_SECONDS
    return json.dumps({"aps": aps}, separators=(",", ":")).encode("utf-8")


def fcm_message(row: dict, state: dict, *, event: str, high_priority: bool) -> dict:
    """The Android twin: a DATA-ONLY message (FCM data values are strings) the app turns into its ongoing
    notification. No `notification` block: Android would draw one itself and it could not be updated in place."""
    data = {"kind": FCM_KIND, "watch": str(row["activity_id"]), "symbol": str(row["symbol"]),
            "event": "end" if event == "end" else "update"}
    for key, value in state.items():
        data[key] = value if isinstance(value, str) else repr(float(value)) if isinstance(value, float) else str(value)
    return {"token": row["token"], "data": data,
            "android": {"priority": "HIGH" if high_priority else "NORMAL", "ttl": f"{STALE_SECONDS}s",
                        "collapse_key": f"uct-live-{row['activity_id']}"}}


# ── the plan for one evaluator cycle (pure) ────────────────────────────────────────────────────

def plan(rows: list[dict], quotes: dict, *, now: float, session: Optional[str] = None) -> list[dict]:
    """What to send this cycle: [{row, state, event, priority}], hits first, at most MAX_PUSHES_PER_CYCLE.

      * the level was reached            -> ONE `end` at priority 10 (the watch is over);
      * a shown value changed            -> an `update` at priority 5, at most one per MIN_PUSH_SECONDS;
      * nothing shown changed            -> an `update` only once KEEP_FRESH_SECONDS have passed;
      * MAX_PUSHES_PER_WATCH reached     -> nothing more for that watch (a hit is still sent).
    A symbol the cycle has no usable quote for gets nothing: the app labels its own last price as old.
    """
    hits: list[dict] = []
    updates: list[dict] = []
    for row in rows:
        quote = quotes.get(row.get("symbol"))
        if not isinstance(quote, dict) or quote.get("market_closed") or quote.get("stale"):
            continue
        state = state_of(row, quote, now=now, session=session)
        if state is None:
            continue
        if is_hit(state):
            state["phase"] = "hit"
            hits.append({"row": row, "state": state, "event": "end", "priority": 10})
            continue
        if int(row.get("sent_count") or 0) >= MAX_PUSHES_PER_WATCH:
            continue
        since = now - float(row.get("last_sent_at") or 0)
        if since < MIN_PUSH_SECONDS:
            continue
        last = last_state_of(row)
        if last is not None and shown_key(state) == shown_key(last) and since < KEEP_FRESH_SECONDS:
            continue
        updates.append({"row": row, "state": state, "event": "update", "priority": 5})
    # the watch that has waited longest goes first when the cycle's ceiling bites
    updates.sort(key=lambda j: float(j["row"].get("last_sent_at") or 0))
    return (hits + updates)[:MAX_PUSHES_PER_CYCLE]


# ── delivery ────────────────────────────────────────────────────────────────────────────────────

#: Apple's answers that mean this activity's token will never work again: drop the row.
PRUNE_400_REASONS = frozenset({"BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered", "ExpiredToken"})


def _send_one(job: dict, *, apns_cfg: Optional[dict], fcm_cfg: Optional[dict], now: float) -> str:
    """Send one job. Returns "sent" | "pruned" | "failed" | "skipped". Never raises."""
    from api.services import apns, fcm
    row, state, event = job["row"], job["state"], job["event"]
    uid, aid = str(row["user_id"]), str(row["activity_id"])
    try:
        if row["platform"] == "ios":
            if apns_cfg is None or row["environment"] not in apns_cfg["environments"] \
                    or row["bundle_id"] != apns_cfg["topic"]:
                return "skipped"
            cfg = {**apns_cfg, "topic": apns_cfg["topic"] + APNS_TOPIC_SUFFIX}
            status, reason = apns.send(cfg, row["token"], row["environment"],
                                       apns_payload(state, event=event, now=now, linger=job.get("linger", True)),
                                       priority=int(job["priority"]), expiration=int(now) + STALE_SECONDS,
                                       push_type=APNS_PUSH_TYPE)
            pruned = status == 410 or (status == 400 and reason in PRUNE_400_REASONS)
            host = apns.HOSTS.get(row["environment"], "?")
        else:
            if fcm_cfg is None or row["bundle_id"] != fcm_cfg["package"]:
                return "skipped"
            status, reason = fcm.send(fcm_cfg, fcm_message(row, state, event=event,
                                                           high_priority=int(job["priority"]) >= 10))
            pruned = reason in fcm.PRUNE_REASONS
            host = "fcm.googleapis.com"
    except Exception as e:  # noqa: BLE001 -- a transport error is this watch's problem only
        _logger.warning("live activity: send failed (%s)", type(e).__name__)
        return "failed"
    try:
        if status == 200:
            if event == "end":
                _delete(uid, aid)
            else:
                _stamp(uid, aid, status=status, reason=None, shown=json.dumps(state, separators=(",", ":")),
                       sent=True, now=now)
            return "sent"
        if pruned:
            _delete(uid, aid)
            return "pruned"
        _stamp(uid, aid, status=status, reason=reason, shown=None, sent=False, now=now)
        _logger.warning("live activity: %s answered %s %s", host, status, reason or "")
        return "failed"
    except Exception as e:  # noqa: BLE001
        _logger.warning("live activity: could not record a send (%s)", type(e).__name__)
        return "failed"


def deliver(jobs: list[dict], *, now: Optional[float] = None, apns_cfg=None, fcm_cfg=None) -> dict:
    """Send every job (runs on the executor). Never raises."""
    out = {"sent": 0, "pruned": 0, "failed": 0, "skipped": 0}
    t = float(now if now is not None else time.time())
    for job in jobs:
        out[_send_one(job, apns_cfg=apns_cfg, fcm_cfg=fcm_cfg, now=t)] += 1
    return out


_executor: Optional[ThreadPoolExecutor] = None
_executor_lock = threading.Lock()


def _get_executor() -> ThreadPoolExecutor:
    global _executor
    with _executor_lock:
        if _executor is None:
            _executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="live-activity")
        return _executor


def _job(jobs: list[dict], now: float, apns_cfg, fcm_cfg) -> None:
    try:
        deliver(jobs, now=now, apns_cfg=apns_cfg, fcm_cfg=fcm_cfg)
    except Exception as e:  # noqa: BLE001
        _logger.warning("live activity: job failed (%s)", type(e).__name__)


def _senders() -> tuple[Optional[dict], Optional[dict]]:
    from api.services import apns, fcm
    return apns.config(), fcm.config()


def _session(now: float) -> Optional[str]:
    try:
        from api.services import app_extensions
        return app_extensions.market_clock(now).get("session")
    except Exception:  # noqa: BLE001
        return None


# ── the evaluator's two doors, and the expiry sweep ──────────────────────────────────────────────

def watched_symbols(now: Optional[float] = None) -> list[str]:
    """The symbols of every running watch, for the price-alert evaluator to add to its batch.
    [] before touching the database while the feature or push is off. Never raises."""
    try:
        if not push_armed():
            return []
        cfg, fcfg = _senders()
        if cfg is None and fcfg is None:
            return []
        t = float(now if now is not None else time.time())
        return sorted({r["symbol"] for r in _active_rows(t) if r.get("symbol")})
    except Exception as e:  # noqa: BLE001
        _logger.warning("live activity: watched symbols unavailable (%s)", type(e).__name__)
        return []


def on_quotes(quotes: dict, now: Optional[float] = None, *, run_inline: bool = False) -> int:
    """The evaluator fetched these live-prices rows ({symbol: row}): queue this cycle's pushes and return
    how many. Off or inert => 0 before anything is read. Never raises, never blocks on the network."""
    try:
        if not quotes or not push_armed():
            return 0
        cfg, fcfg = _senders()
        if cfg is None and fcfg is None:
            return 0
        t = float(now if now is not None else time.time())
        jobs = plan(_active_rows(t), quotes, now=t, session=_session(t))
        if not jobs:
            return 0
        if run_inline:
            deliver(jobs, now=t, apns_cfg=cfg, fcm_cfg=fcfg)
        else:
            _get_executor().submit(_job, jobs, t, cfg, fcfg)
        return len(jobs)
    except Exception as e:  # noqa: BLE001
        _logger.warning("live activity: on_quotes failed (%s)", type(e).__name__)
        return 0


def sweep(now: Optional[float] = None, *, run_inline: bool = False) -> int:
    """End every watch whose time is up, then the row goes. The `end` push carries the LAST NUMBERS this
    server pushed to the watch with the phase set to `closed` ("Session ended", kept 15 minutes). A watch
    it never pushed to (fed only by the page) has no numbers here: its end removes the activity at once
    instead of replacing a real price with an empty one. With no sender the rows are simply removed (the
    app ends its own watch when it next opens). Cheap when idle: one indexed read. Never raises."""
    try:
        if not is_enabled():
            return 0
        t = float(now if now is not None else time.time())
        with _conn() as conn:
            rows = [dict(r) for r in conn.execute(
                "SELECT * FROM app_live_activities WHERE expires_at <= ?", (int(t),)).fetchall()]
            if not rows:
                return 0
            conn.execute("DELETE FROM app_live_activities WHERE expires_at <= ?", (int(t),))
        if not push_armed():
            return len(rows)
        cfg, fcfg = _senders()
        jobs = []
        for row in rows[:MAX_PUSHES_PER_CYCLE]:
            last = last_state_of(row)
            state: dict[str, Any] = dict(last) if last is not None else {}
            state["phase"] = "closed"
            jobs.append({"row": row, "state": state, "event": "end", "priority": 5, "linger": last is not None})
        if cfg is None and fcfg is None:
            return len(rows)
        if run_inline:
            deliver(jobs, now=t, apns_cfg=cfg, fcm_cfg=fcfg)
        else:
            _get_executor().submit(_job, jobs, t, cfg, fcfg)
        return len(rows)
    except Exception as e:  # noqa: BLE001
        _logger.warning("live activity: sweep failed (%s)", type(e).__name__)
        return 0
