"""What happens after a member reports something on The Floor or in chat (iOS app program PR-5).

App Store Guideline 1.2 asks an app with user-generated content for four things: a way to report
it, a way to block a member, a filter, and a published promise to act on reports quickly. This
module is the "act quickly" half on the server:

  * ``after_report``: every new report pings the ops channel once (the ops-class destination,
    ``alert_destination.ops_webhook``), and an item reported by ``auto_hide_threshold()`` distinct
    members is HELD (hidden from members, body kept) until a moderator decides. The author of a
    held item is never told who reported it.
  * ``sla_tick``: the hourly job ``ugc_report_sla_tick``. An open report older than
    ``SLA_PING_AFTER_S`` (20 hours, so a moderator still has 4 hours of the 24-hour promise) is
    pinged ONCE more (``community_store.mark_sla_pinged`` claims it, so two ticks or two processes
    cannot ping twice).

⛔ Never a member's content or identity in a ping: the ops channel is a Discord webhook. A ping
names the report number, the kind of item and the reason category, and points at the admin page.

⛔ A mentor's (admin's) post and a system post (no author) are never auto-held: three members
agreeing must not be able to take down a moderator notice. They are still reported and pinged.
"""
from __future__ import annotations

import logging
import os
import threading
import time

from api.services import community_store as store

log = logging.getLogger("ugc_reports")

#: The knob. Read per call. 0 turns auto-hide off; otherwise clamped to 2..50 (one member alone
#: must never be able to hide another member's post).
AUTO_HIDE_ENV = "UGC_AUTO_HIDE_REPORTS"
AUTO_HIDE_DEFAULT = 3

#: The promise members are told (Terms, the report sheet, the community standards): a moderator
#: reviews every report within 24 hours. The reminder goes at 20 so there is time to act.
SLA_HOURS = 24
SLA_PING_AFTER_S = 20 * 3600

ADMIN_PATH = "/admin?section=community"

CATEGORY_LABELS = {
    "spam": "Spam or scam / pump",
    "harassment": "Harassment or bullying",
    "hate": "Hate speech",
    "sexual": "Sexual content",
    "violence": "Violence or self-harm",
    "impersonation": "Impersonation",
    "other": "Something else",
}


def auto_hide_threshold() -> int:
    """Distinct reporters that hold an item. 0 = auto-hide off. A malformed value is the default."""
    raw = (os.environ.get(AUTO_HIDE_ENV) or "").strip()
    if not raw:
        return AUTO_HIDE_DEFAULT
    try:
        n = int(raw)
    except ValueError:
        return AUTO_HIDE_DEFAULT
    if n <= 0:
        return 0
    return max(2, min(50, n))


def _post_ops(content: str) -> bool:
    """One best-effort Discord post to the ops destination. Never raises."""
    try:
        from api.services.alert_destination import ops_webhook
        url = (ops_webhook("warning", producer="ugc_reports") or "").strip()
    except Exception:  # noqa: BLE001 -- a destination lookup must never break a report
        return False
    if not url:
        return False
    try:
        import json
        import urllib.request
        req = urllib.request.Request(
            url, data=json.dumps({"content": content[:1900]}).encode(),
            headers={"Content-Type": "application/json", "User-Agent": "uct-ugc-reports/1"})
        with urllib.request.urlopen(req, timeout=10) as r:
            r.read(64)
        return True
    except Exception as e:  # noqa: BLE001
        log.warning("[ugc_reports] ops ping failed: %s", e)
        return False


def _ping_async(content: str) -> None:
    threading.Thread(target=_post_ops, args=(content,), daemon=True).start()


def _label(kind: str) -> str:
    return {"thread": "Floor post", "post": "Floor comment", "message": "chat message"}.get(kind, kind)


def report_ping_text(kind: str, report_id: int, category: str, *, held: bool) -> str:
    cat = CATEGORY_LABELS.get(category, CATEGORY_LABELS["other"])
    text = f"New community report #{report_id}: a {_label(kind)}, reason: {cat}."
    if held:
        text += " Enough members reported it that it is now hidden from members until a moderator decides."
    return text + f" Review within {SLA_HOURS} hours: {ADMIN_PATH}"


def after_report(kind: str, item_id: int, report_id: int, category: str, *,
                 ping=None) -> dict:
    """Run after a report is stored. Returns {"held": bool}. Never raises."""
    held = False
    try:
        n = auto_hide_threshold()
        if n:
            exists, author = store.item_author(kind, item_id)
            protected = author is None or _is_admin(author)
            if exists and not protected and store.open_reporter_count(kind, item_id) >= n:
                held = store.hold_item(kind, item_id)
    except Exception as e:  # noqa: BLE001 -- a report is stored either way
        log.warning("[ugc_reports] auto-hide check failed: %s", e)
    try:
        (ping or _ping_async)(report_ping_text(kind, report_id, category, held=held))
    except Exception:  # noqa: BLE001
        pass
    return {"held": held}


def _is_admin(user_id: str) -> bool:
    try:
        from contextlib import closing
        from api.services.auth_db import get_connection
        with closing(get_connection()) as conn:
            row = conn.execute("SELECT role FROM users WHERE id=?", (user_id,)).fetchone()
        return bool(row) and row["role"] == "admin"
    except Exception:  # noqa: BLE001 -- unknown means not protected
        return False


def sla_tick(*, now: int | None = None, ping=None) -> dict:
    """Ping once for each open report about to miss the 24-hour promise."""
    now = int(now if now is not None else time.time())
    sent = 0
    for table, rid, category, created_at in store.overdue_open_reports(SLA_PING_AFTER_S, now=now):
        if not store.mark_sla_pinged(table, rid, now=now):
            continue
        hours = max(0, (now - int(created_at)) // 3600)
        kind = "chat message" if table == "chat_reports" else "Floor item"
        cat = CATEGORY_LABELS.get(category, CATEGORY_LABELS["other"])
        text = (f"Community report #{rid} ({kind}, {cat}) has been open {hours} hours. "
                f"The promise to members is {SLA_HOURS} hours: {ADMIN_PATH}")
        try:
            (ping or _post_ops)(text)
        except Exception:  # noqa: BLE001
            pass
        sent += 1
    return {"pinged": sent}


def register_jobs(scheduler) -> bool:
    """Hourly `ugc_report_sla_tick`, max one at a time. On the clock, never an interval: an interval counts from process
    start, so on a day with a site update every hour the 24-hour promise was watched by nobody."""
    from apscheduler.triggers.cron import CronTrigger

    def _job() -> None:
        try:
            rep = sla_tick()
            if rep["pinged"]:
                print(f"[ugc-report-sla] pinged {rep['pinged']} open report(s)")
        except Exception as e:  # noqa: BLE001 -- never break the scheduler
            print(f"[ugc-report-sla] failed: {e}")

    scheduler.add_job(_job, CronTrigger(minute=41, timezone="UTC"), id="ugc_report_sla_tick",
                      max_instances=1, replace_existing=True, coalesce=True,
                      misfire_grace_time=1800)
    return True
