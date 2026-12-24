"""Notification buttons for the phone apps (uct-ios lane N, roadmap X10).

An alert notification on the iPhone / Android app can carry buttons the member uses WITHOUT opening the app:

  View chart      opens the ticker's chart in the app (a deep link, no server call)
  Dismiss         marks the alert's bell row read            POST /api/app/alerts/action {action: "dismiss"}
  Snooze 1 hour   silences the alert for an hour             POST /api/app/alerts/action {action: "snooze"}

This module owns both halves of the server side:

  * `describe(...)`  WHICH buttons an alert push may offer. The answer rides on the push as `actions`
    (`push_fanout.dispatch(..., actions=...)`), and `apns.build_payload` / `fcm.build_message` spell it for each
    platform. Protocol: uct-ios docs/server-endpoints.md "Notification buttons".
  * `perform(...)`   the two background buttons. The app calls it natively, outside the WebView, so the member's
    cookie is not there: it authenticates with the scoped extension token the Home Screen widgets use
    (`app_extensions`, scope `app:alerts:act`). No new credential, no new table.
  * `for_bell_row(...)` the same buttons for the DESKTOP app's own toasts, served on each `GET /api/alerts` row. The
    desktop shell HAS the member's session (the app's own browser session), so it runs Dismiss / Snooze through the
    cookie twin `POST /api/alerts/action` (api/routers/alerts.py), which calls `perform` too: one function, two
    doors, the same answers.

SNOOZE IS AN INDICATOR-ALERT CONCEPT, AND ONLY THAT (checked 2026-12-21): `indicator_alert_service.snooze` is the one
snooze on the server. A price alert is one-shot (it is switched off the moment it fires, so there is nothing left to
silence), and catalyst / calendar / awareness alerts are single events. Those get View chart + Dismiss. Offering a
Snooze the server cannot honour would be a button that lies.

WHAT THE BUTTONS DO NOT CHANGE: who is notified. A member's category switches, quiet hours and Time Sensitive choice
are decided in `app_push.send_to_user` before any payload exists; `actions` only decorates a notification that was
already going out. The buttons carry nothing but the alert's own ids (no new data about the member).

OWNERSHIP: `perform` acts only on the caller's own rows. Dismiss goes through `alerts.mark_read(alert_id, user_id)`,
which searches the member's own list and the broadcast list and nowhere else. Snooze reads the indicator alert and
refuses (404, the same answer as "no such alert") unless its `user_id` is the caller's.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Optional

_logger = logging.getLogger(__name__)

#: The scoped-token permission the two background buttons need (`app_extensions.SCOPES`).
SCOPE = "app:alerts:act"

#: Notification categories. The apps register exactly these ids (uct-ios UCTAlertActions.swift / .java).
CATEGORY_ALERT = "UCT_ALERT"                # View chart, Dismiss
CATEGORY_SNOOZE = "UCT_ALERT_SNOOZE"        # View chart, Snooze 1 hour, Dismiss

#: The first phone bridge whose binary draws the buttons. Android needs a DATA-ONLY message for them (Android draws
#: a `notification` block itself, with no buttons, whenever the app is in the background), and a binary older than
#: this would show nothing at all for a data-only message. So `app_push` sends that shape only to a device whose
#: registration says so (`app_push_devices.bridge_version`); iOS needs no gate (an unknown category is ignored).
MIN_BRIDGE_VERSION = 6

SNOOZE_MINUTES = 60
#: What a snooze may last when a client names a length. One button today (60); the endpoint accepts these so a
#: later binary can offer more without a server change. Anything else is refused, never clamped.
SNOOZE_CHOICES = (15, 60, 240, 1440)
SNOOZE_KIND_INDICATOR = "indicator"

_ALERT_ID = re.compile(r"^[A-Za-z0-9_:.\-]{1,128}$")
_TARGET = re.compile(r"^([a-z_]{1,24}):([A-Za-z0-9_\-]{1,64})$")
_CHART_PATH = re.compile(r"^/charts(\?[\x21-\x7e]{0,280})?$")


class ActionError(Exception):
    """A refusal: the HTTP status and the sentence."""

    def __init__(self, status: int, reason: str):
        super().__init__(reason)
        self.status = status
        self.reason = reason


# ── which buttons a push may offer ────────────────────────────────────────────────────────────

def snooze_target(source: Any, data: Optional[dict]) -> Optional[str]:
    """`indicator:<id>` for an indicator alert's fire, else None (nothing else can be snoozed)."""
    if source != "indicator_alert" or not isinstance(data, dict):
        return None
    raw = data.get("alert_id")
    try:
        n = int(raw)
    except (TypeError, ValueError):
        return None
    return f"{SNOOZE_KIND_INDICATOR}:{n}" if n > 0 and str(raw) == str(n) else None


def describe(*, source: Any = None, alert: Optional[dict] = None, sym: Any = None,
             data: Optional[dict] = None, chart: Optional[str] = None) -> Optional[dict]:
    """The buttons for one alert push, or None for a notification that gets none.

    `alert` is the bell row `alerts.add_alert` returned (its id is what Dismiss marks read; None when the bell
    write failed). `chart` is the chart path when the caller already has the exact one (a price alert's
    `/charts?sym=NVDA&alert=<id>`); otherwise it is derived from `sym` (+ the alert's timeframe).

    Rule: an alert about ONE real ticker gets View chart + Dismiss; an indicator alert also gets Snooze 1 hour.
    No ticker (the Morning Wire, a study reminder, a multi-name digest filed under MARKET) = no buttons: there is
    no chart to view, and a lone Dismiss is what swiping the notification away already does.
    Never raises: a push must go out with or without its buttons.
    """
    try:
        from api.services import view_urls
        d = data if isinstance(data, dict) else {}
        path = chart if isinstance(chart, str) and _CHART_PATH.match(chart) else None
        if path is None:
            path = view_urls.chart_url(sym, tf=d.get("tf"))
        if not path or not _CHART_PATH.match(path):
            return None
        out: dict[str, Any] = {"category": CATEGORY_ALERT, "chart": path}
        alert_id = (alert or {}).get("id") if isinstance(alert, dict) else None
        if isinstance(alert_id, str) and _ALERT_ID.match(alert_id):
            out["alert"] = alert_id
        target = snooze_target(source, d)
        if target:
            out["snooze"] = target
            out["category"] = CATEGORY_SNOOZE
        return out
    except Exception as e:  # noqa: BLE001 -- the alert matters more than its buttons
        _logger.warning("alert actions: could not describe (%s)", type(e).__name__)
        return None


#: Bell row types whose `data.research_url` is the exact chart a View chart button opens.
_EXACT_CHART_SOURCES = ("price_alert", "price_alert_expired")


def for_bell_row(row: Any) -> Optional[dict]:
    """The buttons of one bell row, for the DESKTOP app (uct-desktop capability `notification-actions`), or None.

    The desktop app has no push: its alert bell asks the shell to draw a Windows toast for each new row
    (`alert-notify`), and `GET /api/alerts` serves this beside each row so that toast carries the same buttons a phone
    draws for the same alert. It is `describe` fed from the row, with exactly the inputs the fire sites pass it
    (`watchlist_alert_service`): the row is the `alert`, its `type` the source, its `data.symbol` the ticker, its
    `data` the data, and a price alert's `data.research_url` (its exact chart, `/charts?sym=..&alert=<id>`) the chart.
    An expired price alert's notice (`watchlist_alert_service.expiry_notice`, Lane R1) gets the same View chart +
    Dismiss, on phones and the desktop alike; it is quiet (no push, no toast), so these serve the row, not a banner.
    One rule, one authority: a change to `describe` reaches the phones and the desktop together.
    Never raises: the feed must load with or without its buttons."""
    try:
        if not isinstance(row, dict):
            return None
        d = row.get("data") if isinstance(row.get("data"), dict) else {}
        source = row.get("type")
        # A price alert's row, and an expired price alert's notice (Lane R1), name their exact chart: the alert's own
        # card on it (`/charts?sym=..&alert=<id>`), where the expired one is renewed. Neither can be snoozed.
        chart = d.get("research_url") if source in _EXACT_CHART_SOURCES else None
        return describe(source=source, alert=row, sym=d.get("symbol"), data=d, chart=chart)
    except Exception as e:  # noqa: BLE001 -- the feed matters more than its buttons
        _logger.warning("alert actions: could not describe a bell row (%s)", type(e).__name__)
        return None


def clean(actions: Any) -> Optional[dict]:
    """What a payload builder may trust: the known keys, each re-checked, or None. `describe` produced it, but the
    builders are the last door before Apple and Google, so they do not take it on faith."""
    if not isinstance(actions, dict):
        return None
    chart = actions.get("chart")
    category = actions.get("category")
    if category not in (CATEGORY_ALERT, CATEGORY_SNOOZE) or not isinstance(chart, str) or not _CHART_PATH.match(chart):
        return None
    out: dict[str, Any] = {"category": category, "chart": chart}
    alert_id = actions.get("alert")
    if isinstance(alert_id, str) and _ALERT_ID.match(alert_id):
        out["alert"] = alert_id
    target = actions.get("snooze")
    if isinstance(target, str) and _TARGET.match(target):
        out["snooze"] = target
    elif category == CATEGORY_SNOOZE:
        out["category"] = CATEGORY_ALERT  # no target, no Snooze button
    return out


def symbol_of(actions: Any) -> Optional[str]:
    """The one ticker a notification with buttons is about (its View chart path's `sym`), or None. Lane RN threads
    those notifications by symbol and draws that symbol's small chart on them: a notification earns both by being
    about ONE real ticker, which is exactly what `describe` already decided when it gave it a chart button."""
    acts = clean(actions)
    if not acts:
        return None
    try:
        from urllib.parse import parse_qs, urlsplit
        sym = (parse_qs(urlsplit(acts["chart"]).query).get("sym") or [None])[0]
    except Exception:  # noqa: BLE001
        return None
    sym = str(sym or "").strip().upper()
    return sym if re.match(r"^[A-Z0-9^][A-Z0-9.\-^:]{0,19}$", sym) else None


def thread_of(actions: Any) -> Optional[str]:
    """`sym:NVDA` for a notification about one ticker (iPhone `thread-id`, Android group), else None (the category)."""
    sym = symbol_of(actions)
    return f"sym:{sym}" if sym else None


def device_draws_buttons(device: Optional[dict]) -> bool:
    """True when this registered phone's binary draws notification buttons (see `MIN_BRIDGE_VERSION`)."""
    try:
        return int((device or {}).get("bridge_version") or 0) >= MIN_BRIDGE_VERSION
    except (TypeError, ValueError):
        return False


# ── the two background buttons ────────────────────────────────────────────────────────────────

def _unread(user_id: str) -> Optional[int]:
    from api.services import app_push
    return app_push.unread_alert_count(user_id)


def _mark_read(alert_id: Optional[str], user_id: str) -> bool:
    if not alert_id:
        return False
    from api.services import alerts
    try:
        return bool(alerts.mark_read(alert_id, user_id))
    except Exception as e:  # noqa: BLE001 -- the caller reports `read: false`
        _logger.warning("alert actions: mark_read failed (%s)", type(e).__name__)
        return False


def _sync_other_phones(user_id: str, read: bool) -> None:
    """A Dismiss on one phone (or the desktop toast) read a bell row: the member's other phones' badges follow
    (lane RN). The phone that pressed it sets its own badge from this call's `unread`. Never raises."""
    if not read:
        return
    try:
        from api.services import app_push
        app_push.sync_badge(user_id)
    except Exception:  # noqa: BLE001
        pass


def perform(user: dict, *, action: Any, alert_id: Any = None, target: Any = None,
            minutes: Any = None) -> dict[str, Any]:
    """Run one notification button for `user`. Raises ActionError(400 / 404).

    dismiss  {alert_id}                      -> the bell row is read. An id that is not theirs (or is gone: the
             bell keeps a bounded window) is NOT an error: the notification is cleared on the phone either way
             and there is nothing left to do, so the answer is 200 with `read: false`.
    snooze   {target, minutes?, alert_id?}   -> the indicator alert is silent for `minutes` (default 60), and its
             bell row is read. An alert that is not theirs, or no longer exists, is 404: the phone tells the member
             the snooze did not go through, because the alert can still fire.
    """
    uid = str((user or {}).get("id") or "").strip()
    if not uid:
        raise ActionError(401, "Sign in to UCT Intelligence")
    aid: Optional[str] = None
    if alert_id is not None:
        if not isinstance(alert_id, str) or not _ALERT_ID.match(alert_id):
            raise ActionError(400, "alert_id is not an alert id")
        aid = alert_id

    if action == "dismiss":
        if aid is None:
            raise ActionError(400, "dismiss needs alert_id")
        read = _mark_read(aid, uid)
        _sync_other_phones(uid, read)
        return {"ok": True, "read": read, "unread": _unread(uid)}

    if action == "snooze":
        m = _TARGET.match(target) if isinstance(target, str) else None
        if not m or m.group(1) != SNOOZE_KIND_INDICATOR or not m.group(2).isdigit():
            raise ActionError(400, "This alert cannot be snoozed")
        mins = SNOOZE_MINUTES if minutes is None else minutes
        if isinstance(mins, bool) or not isinstance(mins, int) or mins not in SNOOZE_CHOICES:
            raise ActionError(400, f"minutes must be one of {', '.join(str(c) for c in SNOOZE_CHOICES)}")
        from api.services import indicator_alert_service as ias
        row = ias.get(int(m.group(2)))
        if not row or str(row.get("user_id")) != uid:
            raise ActionError(404, "Alert not found")
        try:
            out = ias.snooze(int(row["id"]), mins)
        except ValueError as e:
            raise ActionError(400, str(e)) from e
        read = _mark_read(aid, uid)
        _sync_other_phones(uid, read)
        return {"ok": True, "read": read, "snooze_until": out.get("snooze_until"), "unread": _unread(uid)}

    raise ActionError(400, "action must be dismiss or snooze")
