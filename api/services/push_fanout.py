"""THE push door for alerts: the phone app (APNs) AND browser web push, with one dedupe rule.

iOS app program PR-8 (website-build-spec section 2). Every alert producer that used to call
`web_push.dispatch` calls `dispatch` here instead (`watchlist_alert_service._push_channel`,
`study_jobs.run_reminders`). One member-facing concept, "Push notifications": FT-036's routing
(`channels_allowed` "push") keeps gating BOTH legs, because the callers decide before calling this.

BEHAVIOUR
=========
* `APP_PUSH_ENABLED` unset, or neither APNs nor FCM configured: the call is handed to `web_push.dispatch` with
  the same arguments and the category, so browser push answers to the member's switch for that kind
  (`app_push.category_on`; every kind but Community is on until the member turns it off).
* Armed and configured: one job on `app_push`'s executor that
    1. loads the member's phones and sends through APNs (iPhone) or FCM (Android)
       (`app_push.send_to_user`: platform, category, quiet hours and Time Sensitive decided there);
    2. then sends web push (`web_push.send_to_user`) with the DEDUPE rule below.
* DEDUPE (plan v2 6.2, "app wins"): while the member has an iPhone app registered in the last
  `APP_PUSH_DEDUPE_DAYS` (default 14), web push endpoints on `*.push.apple.com` are skipped (kept,
  not deleted). Those are the same iPhone's home-screen web app and Safari; desktop Chrome, Edge and
  Firefox keep their pushes. A member with no app behaves exactly as before.

⛔ Never raises, never blocks: it reads env and submits; everything else runs on the executor.
"""
from __future__ import annotations

import logging
from typing import Optional
from urllib.parse import urlsplit

_logger = logging.getLogger(__name__)

APPLE_WEB_PUSH_SUFFIX = "push.apple.com"


def is_apple_web_push(endpoint: str) -> bool:
    try:
        host = (urlsplit(endpoint or "").hostname or "").lower()
    except ValueError:
        return False
    return host == APPLE_WEB_PUSH_SUFFIX or host.endswith("." + APPLE_WEB_PUSH_SUFFIX)


def _job(user_id, title, body, url, tag, category, apns_cfg, fcm_cfg=None, actions=None,
         phones: bool = True) -> dict:
    """App first, then web push with the dedupe. Each leg is isolated; nothing propagates."""
    from api.services import app_push, web_push
    report: dict = {"app": None, "web": None, "deduped": False}
    devices: list = []
    try:
        devices = app_push.list_devices(user_id)
        # `actions` only when there are some: the phone legs are the ONLY ones that draw buttons
        # (web push keeps its own payload below, unchanged).
        extra = {"actions": actions} if actions else {}
        if phones:
            report["app"] = app_push.send_to_user(user_id, title, body, url=url, tag=tag,
                                                  category=category, cfg=apns_cfg, fcm_cfg=fcm_cfg,
                                                  devices=devices, **extra)
    except Exception as e:
        _logger.warning("push fan-out: app leg failed (%s)", type(e).__name__)
    try:
        if web_push.is_enabled():
            vcfg = web_push.vapid_config()
            if vcfg is not None:
                fresh = app_push.has_fresh_ios_device(user_id, devices=devices)
                report["deduped"] = fresh
                payload = web_push.build_payload(title, body, url, tag)
                report["web"] = web_push.send_to_user(
                    user_id, payload, vcfg, exclude=is_apple_web_push if fresh else None,
                    category=app_push.category_of(category))
    except Exception as e:
        _logger.warning("push fan-out: web leg failed (%s)", type(e).__name__)
    return report


def dispatch(user_id, title: str, body: str, url: Optional[str] = None,
             tag: Optional[str] = None, category: Optional[str] = None,
             actions: Optional[dict] = None, phones: bool = True) -> bool:
    """Queue one alert for every push device of `user_id` (phones and browsers) and return.
    True means queued, not delivered. Never raises.

    `actions` (uct-ios lane N): the buttons the phone app may draw on this notification
    (`app_alert_actions.describe`: View chart / Dismiss / Snooze 1 hour). Phones only; a browser's
    web push is exactly what it was. None (every caller before lane N) = no buttons.

    `phones=False`: browsers only, nothing to a phone app (an alert about a post on X, which the apps do not
    show: app/src/lib/xPosts.js). The iPhone dedupe still holds, so that iPhone hears nothing of it."""
    try:
        from api.services import app_push, web_push
        # The member's switch for this kind (`category`) holds browser push too (Lane E2): one set of switches,
        # Settings > Notifications on every surface, decides every push leg.
        cat = app_push.category_of(category)
        if not app_push.is_enabled():
            return web_push.dispatch(user_id, title, body, url=url, tag=tag, category=cat)
        if not user_id:
            return False
        cfg, fcm_cfg = app_push.senders()
        if cfg is None and fcm_cfg is None:
            return web_push.dispatch(user_id, title, body, url=url, tag=tag, category=cat)
        app_push._get_executor().submit(_job, user_id, title, body, url, tag, category, cfg, fcm_cfg, actions,
                                        *(() if phones else (False,)))
        return True
    except Exception as e:
        _logger.warning("push fan-out: dispatch failed (%s)", type(e).__name__)
        return False


#: Which notification category an alert producer's `source` belongs to
#: (`watchlist_alert_service.deliver_alert_payload(source=...)`). Unknown -> scan_alerts.
_SOURCE_CATEGORY = (
    ("calendar", "calendar"),
    ("catalyst", "catalysts"),
    ("awareness", "awareness"),
    ("ai_briefing", "awareness"),
    ("ai_deep_report", "awareness"),
    ("study", "study_reminders"),
    ("breadth", "market_regime"),
    ("regime", "market_regime"),
    ("exposure", "market_regime"),
    ("uct20", "uct20"),
    ("uct_20", "uct20"),
    ("wire", "morning_wire"),
)


def category_for_source(source) -> str:
    s = str(source or "").lower()
    for needle, cat in _SOURCE_CATEGORY:
        if needle in s:
            return cat
    return "scan_alerts"
