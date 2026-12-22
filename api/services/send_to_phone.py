"""Send to my phone (Lane P, roadmap X8, 2026-12-21): the member is looking at something on the computer, presses one
control, and their phone gets a notification that opens exactly that thing in the UCT app.

WHAT IS SENT. One notification, to the member's OWN registered phones only (`app_push_devices`, every statement keyed
by the session's member), through the push channel that already exists (`app_push.send_direct`: APNs for an iPhone or
iPad, FCM for Android). Its link is a VIEW URL the phone app already opens from a notification
(`NativePushTapRouter`): a chart and its timeframe, a price alert on its chart, the ticker hub, a Morning Wire issue
and section, a Notebook note, a screener, any plain page.

⛔ THE TARGET IS REBUILT, NEVER PASSED THROUGH (`target_url`). The page says what the member is looking at; the server
rebuilds the link from the allow-list "Pick up where you left off" already keeps (`member_places.place_url`: a known
route, and per route only the parameters that name the view), plus the two views a notification opens that a place
never is: the ticker hub (`view_urls.hub_url`) and an alert on its chart (`view_urls.chart_url`). A full URL, another
site, a sign-in / share / checkout / settings / admin page, a token in a query string: none of them can be sent.

⛔ NOTHING IS STORED. No log of sends, no new table, no new column: the device row's last-send stamp is the one the
push channel already writes for every notification. So the account-erasure census and the store privacy answers are
unchanged. Logs carry counts and statuses, never the link, the title or a device token.

THE MEMBER'S SETTINGS (decided, stated in `app_push.send_direct`): a hand-off is something the member does, not an
alert UCT raises, so the per-category switches and quiet hours do not hold it back; it makes no sound on an iPhone and
is never Time Sensitive, so the phone's own Focus / Do Not Disturb still does. A member who turned notifications off
for the app has no registered phone, and gets the "no phone" answer.

THE SWITCH. `SEND_TO_PHONE_ENABLED`, ON by default, read per call: 0 / false / no / off = the status read answers
`available: false` and the send answers 404. It also needs the push channel itself: while `APP_PUSH_ENABLED` is off
or no sender is configured (production until the Apple and Google developer accounts exist), the answer is a clean
"not available yet" and nothing is sent. Paid members only, like every other route of the push channel.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
from concurrent.futures import TimeoutError as FutureTimeout
from typing import Optional
from urllib.parse import parse_qsl, urlsplit

from api.services import apns, app_push, member_places, view_urls

_logger = logging.getLogger(__name__)

ENABLED_ENV = "SEND_TO_PHONE_ENABLED"
#: How long the request waits for Apple / Google before it answers "sending" instead of "sent".
WAIT_SECONDS = 8.0

REASON_OFF = "off"
REASON_PUSH_OFF = "push_off"
REASON_PLAN = "plan"
REASON_NO_PHONE = "no_phone"
REASON_FAILED = "failed"

#: What a member reads for each answer that is not "sent". Sentences for a person, never a status code.
MESSAGES = {
    REASON_OFF: "Send to my phone is switched off.",
    REASON_PUSH_OFF: "Send to my phone is not available yet.",
    REASON_PLAN: "Send to my phone needs a paid plan.",
    REASON_NO_PHONE: "No phone is connected yet. Open the UCT app on your phone, sign in and turn on notifications.",
    REASON_FAILED: "Could not reach your phone. Open the UCT app on it, then try again.",
}
BAD_TARGET = "That page cannot be sent to a phone."
UNKNOWN_DEVICE = "That phone is not connected to your account."
SENDING = "Sending to your phone."


class BadTarget(ValueError):
    """The page asked for something that is not a view the phone app opens."""


class UnknownDevice(LookupError):
    """The chosen device is not one of this member's phones."""


def is_enabled() -> bool:
    """Read PER CALL. Unset means ON (a kill switch)."""
    return os.environ.get(ENABLED_ENV, "1").strip().lower() not in ("0", "false", "no", "off")


# ── the target ────────────────────────────────────────────────────────────────────────────────────

def target_url(raw) -> Optional[str]:
    """The view URL to put in the notification for what the page says the member is looking at, or None when it is
    not something a phone may be sent. Pure.

    `member_places.place_url` is the allow-list (the route, and per route only the parameters that name the view);
    this adds the ticker hub over a page (always spelled as Today's, which the phone re-aims over the page it is on)
    and the alert a chart link names. Never longer than a notification carries (`apns.MAX_PATH_CHARS`)."""
    base = member_places.place_url(raw)
    if base is None:
        return None
    try:
        q = dict(parse_qsl(urlsplit(raw).query, keep_blank_values=False))
    except ValueError:
        return None
    out = view_urls.hub_url(q.get(view_urls.HUB_PARAM))
    if out is None:
        out = base
        if urlsplit(base).path == view_urls.CHARTS_PATH and q.get(view_urls.CHART_ALERT_PARAM):
            sym = q.get(view_urls.CHART_PARAMS["sym"]) or q.get(view_urls.CHART_SYMBOL_ALIAS)
            out = view_urls.chart_url(sym, tf=q.get(view_urls.CHART_PARAMS["tf"]),
                                      alert_id=q.get(view_urls.CHART_ALERT_PARAM)) or base
    return out if len(out) <= apns.MAX_PATH_CHARS else None


def _tf_label(tf: str) -> str:
    """"1D", "1W", "5m", "1h" for a chart timeframe code (app/src/lib/places.js `tfLabel`)."""
    t = str(tf or "").strip()
    if t.isdigit():
        n = int(t)
        return f"{n // 60}h" if n >= 60 and n % 60 == 0 else f"{n}m"
    return f"1{t}" if t in ("D", "W", "M") else t


_RESEARCH = re.compile(r"^/research/([A-Za-z0-9.^=-]{1,24})$")

#: The second line of the notification: where it came from, by the client that sent it.
_FROM = {"desktop": "Sent from the UCT desktop app.", "browser": "Sent from your browser."}
_FROM_OTHER = "Sent from your other device."


def notification(url: str, title=None, client: str = "browser") -> tuple[str, str]:
    """(title, body) of the notification for a target `target_url` returned. Pure.

    A ticker's views are named from the LINK ("Open NVDA 1D chart", "Open your NVDA alert", "Open NVDA"), so the
    words always match what the tap opens. Any other page is named by the page's own short title
    ("Open Morning Wire, Top picks"), cleaned the way a place's title is."""
    parts = urlsplit(url)
    q = dict(parse_qsl(parts.query))
    hub = q.get(view_urls.HUB_PARAM)
    sym = q.get(view_urls.CHART_PARAMS["sym"])
    research = _RESEARCH.match(parts.path)
    if hub:
        head = f"Open {hub}"
    elif parts.path == view_urls.CHARTS_PATH and sym:
        if q.get(view_urls.CHART_ALERT_PARAM):
            head = f"Open your {sym} alert"
        else:
            tf = _tf_label(q.get(view_urls.CHART_PARAMS["tf"]) or "")
            head = f"Open {sym}{f' {tf}' if tf else ''} chart"
    elif research:
        head = f"Open {research.group(1).upper()} research"
    else:
        name = member_places._title(title, url)
        head = "Open in UCT" if name.startswith("/") else f"Open {name}"
    return head, _FROM.get(client, _FROM_OTHER)


def _tag(url: str) -> str:
    """Sending the same view again replaces its notification on the phone; a different view stacks."""
    return "stp-" + hashlib.sha256(url.encode("utf-8")).hexdigest()[:20]


# ── the member's phones ───────────────────────────────────────────────────────────────────────────

def _label(platform: str, classes: set) -> str:
    tablet_only = classes == {"tablet"}
    if platform == "android":
        return "Android tablet" if tablet_only else "Android phone"
    return "iPad" if tablet_only else "iPhone"


def phones(user_id, rows: list) -> list[dict]:
    """What the page may know about each phone: a short id, the platform and a name. Never the token.

    The push registration does not say iPhone or iPad, so the name comes from where that app was last seen in the
    member's places (`member_places.device_classes`): "iPad" only when every place it recorded was on a tablet."""
    seen: dict[str, set] = {}
    out = []
    for d in rows:
        plat = d["platform"]
        if plat not in seen:
            try:
                seen[plat] = member_places.device_classes(user_id, plat)
            except Exception:
                seen[plat] = set()
        out.append({"id": d["token_hash"][:app_push.PUBLIC_ID_CHARS], "platform": plat,
                    "label": _label(plat, seen[plat])})
    return out


def _unavailable(reason: str) -> dict:
    return {"available": False, "reason": reason, "message": MESSAGES[reason], "phones": []}


def status(user_id, *, paid: bool) -> dict:
    """Can this member send to a phone right now? {"available", "reason", "message", "phones"}. The page shows the
    control only when `available`; "no_phone" is the answer Settings explains."""
    if not is_enabled():
        return _unavailable(REASON_OFF)
    if not app_push.is_enabled():
        return _unavailable(REASON_PUSH_OFF)
    cfg, fcm_cfg = app_push.senders()
    if cfg is None and fcm_cfg is None:
        return _unavailable(REASON_PUSH_OFF)
    if not paid:
        return _unavailable(REASON_PLAN)
    rows = [d for d in app_push.list_devices(user_id) if app_push.sendable(d, cfg, fcm_cfg)]
    if not rows:
        return _unavailable(REASON_NO_PHONE)
    return {"available": True, "reason": None, "message": None, "phones": phones(user_id, rows)}


# ── the send ──────────────────────────────────────────────────────────────────────────────────────

def _not_sent(reason: str) -> dict:
    return {"sent": False, "reason": reason, "message": MESSAGES[reason]}


def send(user_id, raw_url, title=None, *, client: str = "browser", device: Optional[str] = None,
         wait_s: float = WAIT_SECONDS) -> dict:
    """Send one hand-off to the member's phones (or the one named by `device`) and say what happened.

    Raises BadTarget for a page that may not be sent and UnknownDevice for a device that is not the member's.
    Otherwise answers, never raises:
      {"sent": True, "count", "label", "phones", "url", "title"}      delivered to Apple / Google for `count` phones
      {"sent": False, "queued": True, "message"}                      still sending after `wait_s`
      {"sent": False, "reason": "push_off" | "no_phone" | "failed", "message"}
    The caller has already checked the switch, the member and the plan."""
    url = target_url(raw_url)
    if url is None:
        raise BadTarget(BAD_TARGET)
    if not app_push.is_enabled():
        return _not_sent(REASON_PUSH_OFF)
    cfg, fcm_cfg = app_push.senders()
    if cfg is None and fcm_cfg is None:
        return _not_sent(REASON_PUSH_OFF)
    head, body = notification(url, title, client)
    try:
        fut = app_push._get_executor().submit(app_push.send_direct, user_id, head, body, url=url, device=device,
                                              tag=_tag(url), cfg=cfg, fcm_cfg=fcm_cfg)
        out = fut.result(timeout=max(0.0, float(wait_s)))
    except FutureTimeout:
        return {"sent": False, "queued": True, "message": SENDING}
    except Exception as e:
        _logger.warning("send to phone: could not send (%s)", type(e).__name__)
        return _not_sent(REASON_FAILED)
    if out.get("skipped") == "unknown_device":
        raise UnknownDevice(UNKNOWN_DEVICE)
    if out.get("skipped") == "inert":
        return _not_sent(REASON_PUSH_OFF)
    if out.get("skipped") == "no_devices":
        return _not_sent(REASON_NO_PHONE)
    reached = phones(user_id, out.get("reached") or [])
    if not reached:
        # Apple / Google said every token is dead (the rows are gone now): the phone has to register again.
        return _not_sent(REASON_NO_PHONE if out.get("pruned") and not out.get("failed") else REASON_FAILED)
    label = reached[0]["label"] if len(reached) == 1 else f"{len(reached)} devices"
    return {"sent": True, "count": len(reached), "label": label, "phones": reached, "url": url, "title": head}
