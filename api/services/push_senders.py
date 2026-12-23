"""The three member notifications no alert produces (lane P; top-tier audit ROUND-2 R-6, build list #10).

Settings in the phone app offers a switch for "Morning Wire published", "UCT 20 changes" and "Community replies
and mentions" (`app_push.CATEGORIES`). Until this module nothing sent any of them: `push_fanout.dispatch` was
called only by the alert producers, and none of them is about the wire, the UCT 20 or the Floor.

WHAT EACH SENDS, AND WHEN
  morning_wire  The wire's publish: `POST /api/push` from the morning-wire engine (api/routers/push.py). ONE per wire
                date, held by the ledger below: the 15:20 CT UCT 20 refresh (morning-wire
                scripts/refresh_uct20_portfolio_live.py) re-pushes the same wire, and an engine retry re-sends it;
                neither notifies again. Only a wire dated TODAY (ET) is a publish: a re-push of an older file is not.
                Opens /morning-wire.
  uct20         The same push, when the list's names differ from the last list recorded for an EARLIER day
                (`uct20_nav` compositions, the list's own ledger). ONE notification for the whole change set: a
                rebalance of six names is one push, never six. Once per (date, list): the refresh re-pushes the same
                list and stays silent. No earlier list (the first ever) = silent, never "20 names added".
                Opens /uct-20.
  community     Someone else's comment on the member's Floor post, reply to the member's comment, reply to the
                member's chat message, or mention of the member in chat. Never the member's own action, never from
                someone the member has blocked (whether or not blocking is switched on for reads: a stored block is a
                "no"), never from a moderator-muted author, never about a held or removed post, never a chat event
                the member is watching live. Throttled: one per member per conversation per
                `COMMUNITY_CONVERSATION_SECONDS`, at most `COMMUNITY_HOURLY_MAX` per member per hour, counted in
                auth.db (`push_community_sends`) so every web process and every deploy shares ONE count; the phone
                collapses a conversation's notifications into one (the tag). Opens the post (/community?thread=<id>)
                or /community.

WHO: Morning Wire and UCT 20 are paid surfaces (`require_paid` on their reads), so only members `is_paid_user`
admits. The member's category switch (`app_push.get_prefs`: what they chose, else the category's default) decides
BOTH legs below. `community` is OFF until the member turns it on.

TWO LEGS PER MEMBER, the alert path's own (study reminders do the same, `study_jobs.run_reminders`):
  bell   `alerts.add_alert(<bell type>, ..., user_id=<member>)`: the member's bell AND the desktop app's toast (its
         shell toasts each new bell row, `AlertBell.jsx` capability `alert-notify`; a click opens `data.research_url`).
         Quiet hours do not hold the bell back (the alert rule: "the alert still lands in the in-app bell").
  push   `push_fanout.dispatch(..., category=<category>)`: the phone apps (APNs / FCM) and web push. Platform, quiet
         hours and Time Sensitive are decided there. While `APP_PUSH_ENABLED` is off (production until Apple
         enrollment) this is exactly web push.
BUTTONS: none. `app_alert_actions.describe` gives buttons to an alert about ONE ticker; these name no ticker (a bell
row without `data.symbol`), so `for_bell_row` answers None and the desktop toast and the phone draw none: a tap opens
the screen, which is the only action there is.

KILL SWITCHES (read per call; unset = on; 0 / false / no / off = that sender sends nothing, on either leg):
  MORNING_WIRE_PUSH_ENABLED, UCT20_PUSH_ENABLED, COMMUNITY_PUSH_ENABLED. `has_sender(category)` answers for Settings.

⛔ Never blocks or raises into its caller: the hooks copy what they need and submit to this module's one thread.
⛔ Logs carry counts only: never a member id, a name or a post's words.
"""
from __future__ import annotations

import hashlib
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
from typing import Callable, Iterable, Optional
from zoneinfo import ZoneInfo

_logger = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

MORNING_WIRE = "morning_wire"
UCT20 = "uct20"
COMMUNITY = "community"

MORNING_WIRE_ENV = "MORNING_WIRE_PUSH_ENABLED"
UCT20_ENV = "UCT20_PUSH_ENABLED"
COMMUNITY_ENV = "COMMUNITY_PUSH_ENABLED"
_OFF = ("0", "false", "no", "off")

#: The bell row's `type` for each kind (AlertBell's icon falls back to the bell for a type it has no glyph for).
BELL_MORNING_WIRE = "morning_wire_published"
BELL_UCT20 = "uct20_change"
BELL_COMMUNITY_REPLY = "community_reply"
BELL_COMMUNITY_MENTION = "community_mention"

MORNING_WIRE_URL = "/morning-wire"
UCT20_URL = "/uct-20"
COMMUNITY_URL = "/community"
#: The Floor's post door (`app/src/floor2/Floor2.jsx` THREAD_PARAM): `/community?thread=<id>` opens that post.
COMMUNITY_THREAD_PARAM = "thread"

COMMUNITY_CONVERSATION_SECONDS = 10 * 60
COMMUNITY_HOURLY_MAX = 12
SNIPPET_CHARS = 140
#: Names a UCT 20 notification spells out per side before "and N more".
UCT20_NAMES_SHOWN = 6
#: How long the ledger remembers a sent event (a re-push of an older date is refused by date anyway).
LEDGER_KEEP_DAYS = 45


def morning_wire_on() -> bool:
    return os.environ.get(MORNING_WIRE_ENV, "1").strip().lower() not in _OFF


def uct20_on() -> bool:
    return os.environ.get(UCT20_ENV, "1").strip().lower() not in _OFF


def community_on() -> bool:
    return os.environ.get(COMMUNITY_ENV, "1").strip().lower() not in _OFF


_SWITCHES: dict[str, Callable[[], bool]] = {MORNING_WIRE: morning_wire_on, UCT20: uct20_on, COMMUNITY: community_on}
#: The `app_push.CATEGORIES` ids this module sends.
CATEGORIES = frozenset(_SWITCHES)


def has_sender(category) -> bool:
    """True when something sends `category` right now: wired here and its kill switch not set off. The alert
    categories have their producers elsewhere; this answers only for the three this module owns (False for others)."""
    on = _SWITCHES.get(category)
    return bool(on and on())


# ── the ledger: one notification per event, across retries, pods and redeploys ─────────────────────────────────

#: auth.db. One row per event SENT (no member id: an event is the wire of a date, not a person), so account erasure
#: has nothing to take here.
_SCHEMA = """
CREATE TABLE IF NOT EXISTS push_sender_events (
  sender     TEXT    NOT NULL,
  event_key  TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (sender, event_key)
);
-- The Community throttle's sends (one row per community notification SENT to a member, kept one hour). Keyed by the
-- member, so account deletion purges it (account_purge._DIRECT_USER_TABLES, tombstone_sweep.AUTH_SWEEP).
CREATE TABLE IF NOT EXISTS push_community_sends (
  user_id      TEXT    NOT NULL,
  conversation TEXT    NOT NULL,
  sent_at      REAL    NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_push_community_sends_user ON push_community_sends (user_id, sent_at);
"""
_ensured: set = set()


def _conn():
    from api.services import auth_db
    conn = auth_db.get_connection()
    if auth_db._DB_PATH not in _ensured:
        conn.executescript(_SCHEMA)
        _ensured.add(auth_db._DB_PATH)
    return conn


def claim(sender: str, key: str, now: Optional[float] = None) -> bool:
    """True exactly once per (sender, key): the caller that gets True sends, every later one does not."""
    ts = int(now if now is not None else time.time())
    with closing(_conn()) as conn:
        with conn:
            cur = conn.execute("INSERT OR IGNORE INTO push_sender_events (sender, event_key, created_at) "
                               "VALUES (?,?,?)", (sender, str(key)[:120], ts))
            conn.execute("DELETE FROM push_sender_events WHERE created_at < ?", (ts - LEDGER_KEEP_DAYS * 86400,))
        return cur.rowcount == 1


# ── who, and whether they want it ───────────────────────────────────────────────────────────────────────────────

def paid_members() -> list[str]:
    """Every member the paid gate admits (`is_paid_user`, the one rule: admin, a paid plan, comped, a trial)."""
    from api.middleware.auth_middleware import is_paid_user
    from api.services import auth_db
    from api.services.auth_service import get_user_plan
    with closing(auth_db.get_connection()) as conn:
        rows = [dict(r) for r in conn.execute("SELECT id, role, created_at FROM users").fetchall()]
    out = []
    for u in rows:
        try:
            u["plan"] = get_user_plan(u["id"])
            if is_paid_user(u):
                out.append(u["id"])
        except Exception:  # noqa: BLE001 -- one unreadable member never stops the rest
            continue
    return out


def wants(user_id, category: str) -> bool:
    """The member's switch for `category` (their choice, else its default). Unreadable = no."""
    try:
        from api.services import app_push
        return bool(app_push.get_prefs(user_id)["categories"].get(category, False))
    except Exception as e:  # noqa: BLE001
        _logger.warning("push senders: prefs unreadable (%s)", type(e).__name__)
        return False


def deliver(user_id, category: str, bell_type: str, title: str, body: str, *, url: str, tag: str,
            data: Optional[dict] = None) -> bool:
    """One member, both legs: the bell (and so the desktop toast), then push. Each leg isolated. True = the bell row
    was written. The caller has already checked the member's switch."""
    wrote = False
    try:
        from api.services import alerts
        row = {"research_url": url, "source": bell_type, "category": category}
        row.update(data or {})
        alerts.add_alert(bell_type, title, body, severity="info", data=row, user_id=user_id)
        wrote = True
    except Exception as e:  # noqa: BLE001
        _logger.warning("push senders: bell write failed (%s)", type(e).__name__)
    try:
        from api.services import push_fanout
        push_fanout.dispatch(user_id, title, body, url=url, tag=tag, category=category)
    except Exception as e:  # noqa: BLE001
        _logger.warning("push senders: push failed (%s)", type(e).__name__)
    return wrote


def _fan_out(category: str, bell_type: str, event: dict, members: Iterable[str]) -> dict:
    out = {"members": 0, "off": 0, "delivered": 0}
    for uid in members:
        out["members"] += 1
        if not wants(uid, category):
            out["off"] += 1
            continue
        if deliver(uid, category, bell_type, event["title"], event["body"], url=event["url"], tag=event["tag"],
                   data=event.get("data")):
            out["delivered"] += 1
    return out


# ── the wire: Morning Wire published + UCT 20 changes ───────────────────────────────────────────────────────────

def _today_et(now: Optional[datetime] = None) -> str:
    return (now or datetime.now(_ET)).astimezone(_ET).date().isoformat()


def _wire_date(payload) -> str:
    return str((payload or {}).get("date") or "")[:10]


def morning_wire_event(payload: dict, now: Optional[datetime] = None) -> Optional[dict]:
    """What a wire push announces, or None when it is not today's wire (a re-push of an older file, no date)."""
    day = _wire_date(payload)
    if not day or day != _today_et(now):
        return None
    try:
        d = datetime.strptime(day, "%Y-%m-%d")
        when = f"{d.strftime('%A')}, {d.strftime('%B')} {d.day}"
    except ValueError:
        return None
    return {"key": day, "title": "The Morning Wire is out",
            "body": f"{when}: today's Morning Wire is ready to read.",
            "url": MORNING_WIRE_URL, "tag": f"uct-wire-{day}", "data": {"wire_date": day}}


def uct20_symbols(leadership) -> list[str]:
    """The list's tickers in its own order, the way `record_composition` reads them (`sym`), upper-cased, once each."""
    seen, out = set(), []
    for e in leadership if isinstance(leadership, list) else []:
        s = e.get("sym") if isinstance(e, dict) else None
        if isinstance(s, str) and s.strip():
            s = s.strip().upper()
            if s not in seen:
                seen.add(s)
                out.append(s)
    return out


def _names(syms: list[str]) -> str:
    shown = ", ".join(syms[:UCT20_NAMES_SHOWN])
    more = len(syms) - UCT20_NAMES_SHOWN
    return f"{shown} and {more} more" if more > 0 else shown


def uct20_event(payload: dict, compositions: list, now: Optional[datetime] = None) -> Optional[dict]:
    """The UCT 20 change set a wire push carries against the last list recorded for an EARLIER day, as ONE
    notification, or None (not today's wire, no list, no earlier list, no change)."""
    day = _wire_date(payload)
    if not day or day != _today_et(now):
        return None
    new = uct20_symbols((payload or {}).get("leadership"))
    if not new:
        return None
    earlier = [c for c in compositions or [] if isinstance(c, dict) and str(c.get("date") or "") < day
               and isinstance(c.get("holdings"), list)]
    if not earlier:
        return None
    base_list = [str(s).strip().upper() for s in max(earlier, key=lambda c: str(c["date"]))["holdings"] if s]
    base = set(base_list)
    added = [s for s in new if s not in base]
    removed = [s for s in base_list if s not in set(new)]
    if not added and not removed:
        return None
    parts = []
    if added:
        parts.append(f"In: {_names(added)}.")
    if removed:
        parts.append(f"Out: {_names(removed)}.")
    digest = hashlib.sha256(",".join(sorted(new)).encode()).hexdigest()[:12]
    return {"key": f"{day}:{digest}", "title": "UCT 20 changes", "body": " ".join(parts),
            "url": UCT20_URL, "tag": f"uct-uct20-{day}",
            "data": {"wire_date": day, "added": added[:20], "removed": removed[:20]}}


def _compositions() -> list:
    from api.services import uct20_nav
    return uct20_nav._load_compositions()


def run_wire_push(payload: dict, *, now: Optional[datetime] = None,
                  members: Optional[Callable[[], list]] = None,
                  compositions: Optional[Callable[[], list]] = None) -> dict:
    """Both wire senders for one `POST /api/push`. Claims each event before its fan-out (a crash part way leaves
    members un-notified, never notified twice). Returns what happened, as counts."""
    report: dict = {MORNING_WIRE: None, UCT20: None}
    members = members or paid_members
    audience: Optional[list] = None

    def who() -> list:
        nonlocal audience
        if audience is None:
            audience = members()
        return audience

    if morning_wire_on():
        ev = morning_wire_event(payload, now)
        if ev is None:
            report[MORNING_WIRE] = "not_today"
        elif not claim(MORNING_WIRE, ev["key"]):
            report[MORNING_WIRE] = "already_sent"
        else:
            report[MORNING_WIRE] = _fan_out(MORNING_WIRE, BELL_MORNING_WIRE, ev, who())
    else:
        report[MORNING_WIRE] = "off"
    if uct20_on():
        ev = uct20_event(payload, (compositions or _compositions)(), now)
        if ev is None:
            report[UCT20] = "no_change"
        elif not claim(UCT20, ev["key"]):
            report[UCT20] = "already_sent"
        else:
            report[UCT20] = _fan_out(UCT20, BELL_UCT20, ev, who())
    else:
        report[UCT20] = "off"
    _logger.info("push senders: wire push %s", report)
    return report


def on_wire_push(payload: dict) -> bool:
    """`POST /api/push`'s hook: copy the two fields the senders read and return at once. True = queued."""
    try:
        if not (morning_wire_on() or uct20_on()) or not isinstance(payload, dict):
            return False
        lite = {"date": payload.get("date"), "leadership": list(payload.get("leadership") or [])}
        return _submit(run_wire_push, lite)
    except Exception as e:  # noqa: BLE001
        _logger.warning("push senders: wire hook failed (%s)", type(e).__name__)
        return False


# ── the Floor and its chat: Community replies and mentions ──────────────────────────────────────────────────────

# ⛔ THE COUNT LIVES IN auth.db, NOT IN THIS PROCESS (2026-12-23, Lane E2). It was two dicts in memory: web runs
# four processes (serve_dual: one leader, three followers) and restarts on every deploy, so a member could get four
# notifications per conversation per window and four hourly caps, and every deploy reset them. One table, read and
# written under one write lock (BEGIN IMMEDIATE), so two processes deciding about the same member at the same moment
# cannot both pass. Wall-clock seconds (time.time()), the one clock every process shares; rows older than the hour
# are pruned on every send.
_THROTTLE_KEEP_SECONDS = 3600


def _throttle_ok(member: str, conversation: str, now: Optional[float] = None) -> bool:
    """One per member per conversation per window, and an hourly cap per member, shared by every process.
    Records the send when True. Unreadable store = no (a notification is never worth an error)."""
    t = time.time() if now is None else float(now)
    member, conversation = str(member), str(conversation)[:200]
    try:
        with closing(_conn()) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                last = conn.execute(
                    "SELECT MAX(sent_at) FROM push_community_sends WHERE user_id=? AND conversation=?",
                    (member, conversation)).fetchone()[0]
                if last is not None and t - last < COMMUNITY_CONVERSATION_SECONDS:
                    conn.execute("ROLLBACK")
                    return False
                recent = conn.execute(
                    "SELECT COUNT(*) FROM push_community_sends WHERE user_id=? AND sent_at > ?",
                    (member, t - 3600)).fetchone()[0]
                if recent >= COMMUNITY_HOURLY_MAX:
                    conn.execute("ROLLBACK")
                    return False
                conn.execute("INSERT INTO push_community_sends (user_id, conversation, sent_at) VALUES (?,?,?)",
                             (member, conversation, t))
                conn.execute("DELETE FROM push_community_sends WHERE sent_at < ?", (t - _THROTTLE_KEEP_SECONDS,))
                conn.execute("COMMIT")
                return True
            except BaseException:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
    except Exception as e:  # noqa: BLE001
        _logger.warning("push senders: throttle unreadable (%s)", type(e).__name__)
        return False


def _reset_throttle_for_tests() -> None:
    try:
        with closing(_conn()) as conn:
            with conn:
                conn.execute("DELETE FROM push_community_sends")
    except Exception:  # noqa: BLE001
        pass


def _display_name(user_id) -> str:
    """The actor as the Floor names them to other members (their display name), never their email."""
    try:
        from api.services import auth_db
        with closing(auth_db.get_connection()) as conn:
            r = conn.execute("SELECT display_name FROM users WHERE id=?", (str(user_id),)).fetchone()
        name = (r["display_name"] if r else "") or ""
        return " ".join(name.split())[:40] or "Someone"
    except Exception:  # noqa: BLE001
        return "Someone"


def _snippet(body) -> str:
    """A post's or message's opening words: a chat message is a TipTap doc, a Floor post plain text."""
    from api.services import community_store as store
    text = ""
    if isinstance(body, str) and body.lstrip().startswith("{"):
        text = store.message_plaintext(body, SNIPPET_CHARS + 1)
    if not text and isinstance(body, str) and not body.lstrip().startswith("{"):
        text = " ".join(body.split())
    return text if len(text) <= SNIPPET_CHARS else text[:SNIPPET_CHARS - 1].rstrip() + "\u2026"


def _may_notify(target, actor) -> bool:
    """The rules every community notification passes: a real other member, who has not blocked the actor, about
    an author moderators have not muted."""
    from api.services import community_store as store
    from api.services.community_erasure import FORMER_MEMBER_ID
    if not target or not actor or str(target) == str(actor) or target == FORMER_MEMBER_ID:
        return False
    if store.has_blocked(target, actor) or store.is_muted(actor):
        return False
    return True


def _community_send(target, actor, conversation: str, bell_type: str, title: str, body: str, *, url: str,
                    tag: str, data: dict) -> str:
    if not wants(target, COMMUNITY):
        return "off"
    if not _throttle_ok(str(target), conversation):
        return "throttled"
    deliver(target, COMMUNITY, bell_type, title, body, url=url, tag=tag, data=data)
    return "sent"


def run_floor_post(*, kind: str, actor_id, target_id, thread_id, post_id) -> str:
    """A comment on someone's Floor post ("comment") or a reply to their comment ("reply")."""
    if not community_on():
        return "off"
    if kind not in ("comment", "reply"):
        return "kind"
    if not _may_notify(target_id, actor_id):
        return "refused"
    from api.services import community_store as store
    post = store.get_post(post_id)
    if not post or post.get("deleted") or post.get("thread_id") != thread_id:
        return "gone"
    name = _display_name(actor_id)
    title = f"{name} replied to your comment" if kind == "reply" else f"{name} commented on your post"
    body = (_snippet(post.get("body")) or (store.floor_title(thread_id) or {}).get("title")
            or "Open The Floor to read it.")
    url = f"{COMMUNITY_URL}?{COMMUNITY_THREAD_PARAM}={int(thread_id)}"
    return _community_send(target_id, actor_id, f"t{int(thread_id)}", BELL_COMMUNITY_REPLY, title, body, url=url,
                           tag=f"uct-community-t{int(thread_id)}",
                           data={"thread_id": int(thread_id), "post_id": int(post_id), "kind": kind})


def _watching_live() -> set:
    """Members on the live chat right now (they see a message as it lands; the mention email skips them too)."""
    try:
        from api import chat_stream
        hub = chat_stream.get_hub()
        live: set = set()
        for ch in hub.active_channels():
            live.update(hub.presence_users(ch))
        return live
    except Exception:  # noqa: BLE001
        return set()


def run_chat_message(*, actor_id, channel_slug: str, message_id, mention_ids=()) -> dict:
    """A chat message: a reply to someone's message, and the members it mentions. ONE notification per member
    (mentioned AND replied to = one), none for members watching the chat live."""
    out = {"sent": 0, "skipped": 0}
    if not community_on():
        return out
    from api.services import community_store as store
    msg = store.get_message(message_id)
    if not msg or msg.get("deleted") or str(msg.get("author_id")) != str(actor_id):
        return out
    targets: dict = {}
    parent_id = msg.get("reply_to_message_id")
    if parent_id:
        parent = store.get_message(parent_id)
        if parent and not parent.get("deleted") and parent.get("author_id"):
            targets[str(parent["author_id"])] = "reply"
    for uid in list(mention_ids or [])[:store.CHAT_MENTION_CAP]:
        targets.setdefault(str(uid), "mention")
    if not targets:
        return out
    live = _watching_live()
    name = _display_name(actor_id)
    room = str(channel_slug).replace("board:", "")
    body = _snippet(msg.get("body")) or f"In #{room}."
    for uid, why in targets.items():
        if uid in live or not _may_notify(uid, actor_id):
            out["skipped"] += 1
            continue
        title = f"{name} replied to you in #{room}" if why == "reply" else f"{name} mentioned you in #{room}"
        bell = BELL_COMMUNITY_REPLY if why == "reply" else BELL_COMMUNITY_MENTION
        got = _community_send(uid, actor_id, f"c{room}", bell, title, body, url=COMMUNITY_URL,
                              tag=f"uct-community-c{room}"[:64],
                              data={"channel": room, "message_id": int(message_id), "kind": why})
        out["sent" if got == "sent" else "skipped"] += 1
    return out


def on_floor_post(*, kind: str, actor_id, target_id, thread_id, post_id) -> bool:
    """The Floor comment route's hook. True = queued."""
    try:
        if not community_on() or not target_id:
            return False
        return _submit(run_floor_post, kind=kind, actor_id=actor_id, target_id=target_id, thread_id=thread_id,
                       post_id=post_id)
    except Exception as e:  # noqa: BLE001
        _logger.warning("push senders: floor hook failed (%s)", type(e).__name__)
        return False


def on_chat_message(*, actor_id, channel_slug: str, message_id, mention_ids=()) -> bool:
    """The chat send route's hook. True = queued."""
    try:
        if not community_on():
            return False
        return _submit(run_chat_message, actor_id=actor_id, channel_slug=channel_slug, message_id=message_id,
                       mention_ids=list(mention_ids or []))
    except Exception as e:  # noqa: BLE001
        _logger.warning("push senders: chat hook failed (%s)", type(e).__name__)
        return False


# ── the one thread ──────────────────────────────────────────────────────────────────────────────────────────────

_executor: Optional[ThreadPoolExecutor] = None
_executor_lock = threading.Lock()


def _run(fn, args, kwargs) -> None:
    try:
        fn(*args, **kwargs)
    except Exception as e:  # noqa: BLE001
        _logger.warning("push senders: job failed (%s)", type(e).__name__)


def _submit(fn, *args, **kwargs) -> bool:
    """Off the request path, one at a time (a fan-out to every member, then a Floor reply, in order)."""
    global _executor
    with _executor_lock:
        if _executor is None:
            _executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="push-senders")
        ex = _executor
    ex.submit(_run, fn, args, kwargs)
    return True
