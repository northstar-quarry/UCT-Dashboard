"""Daily health check of the App Review demo account (iOS app lane E, 2026-12).

Apple rejects under Guideline 2.1 when the demo sign-in in the review notes does not work, and a review can
start any day. So once a day the web service signs in AS THE REVIEWER WOULD (a real HTTP login through the
public site, Cloudflare included), checks what the reviewer will see, signs out, and alerts OPS on any failure:

  sign_in        POST /api/auth/login answers 200 with a session (no 2-step challenge: reviewers cannot
                 receive a code)
  paid           /api/auth/me: a paid plan (or the server's paid-equivalent verdict); never a paywall
  verified       the email is verified (a member must be; the reviewer cannot click a link)
  not_admin      the role is NOT admin: admin-only features (the joystick hub, Admin, Analogues ...) must
                 be off for the reviewer (plan v2 section 14)
  joystick_off   the `joystick_hub` preference is not enabled on the account
  has_data       the account shows real content: at least one own watchlist and one Journal note
  guard_exempt   WARNING only: the account is exempt from the device limit and the sharing alarm
                 (api/services/session_guard.is_exempt: `@uctintelligence.internal`, and since Lane X12 the
                 APP_REVIEW_EMAIL account itself). A reviewer signs in on several devices from Apple's
                 networks; a non-exempt account gets signed out mid-review. This check's own sign-in is a
                 `probe` session (its User-Agent), which never replaces a reviewer's session either way.

Credentials: APP_REVIEW_EMAIL / APP_REVIEW_PASSWORD on the `web` service (Railway variables, owner sets them;
never in the repo). Base: APP_REVIEW_CHECK_BASE (default https://uctintelligence.com).
DARK: APP_REVIEW_CHECK_ENABLED=1 turns the daily run on (it rides the hourly desktop-telemetry tick in
api/main.py: from 06:00 ET, hourly until it passes once that day). With the flag on and the
credentials missing, the run alerts (a check that cannot run must say so). An alert is posted at most once a
day; a pass is logged, never posted.
"""
from __future__ import annotations

import logging
import os
import time
from datetime import datetime
from typing import Any, Callable
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

FLAG = "APP_REVIEW_CHECK_ENABLED"
DEFAULT_BASE = "https://uctintelligence.com"
EXEMPT_DOMAIN = "@uctintelligence.internal"   # session_guard.EXEMPT_DOMAIN, re-read below when importable
_ET = ZoneInfo("America/New_York")
_UA = "Mozilla/5.0 (compatible; UCT-AppReviewCheck/1; +https://uctintelligence.com)"
PAID_PLANS = ("pro", "premium", "annual", "monthly")


def enabled() -> bool:
    return (os.environ.get(FLAG) or "").strip().lower() in {"1", "true", "yes", "on"}


def _exempt_domain() -> str:
    try:
        from api.services.session_guard import EXEMPT_DOMAIN as dom
        return dom
    except Exception:  # noqa: BLE001
        return EXEMPT_DOMAIN


def _is_exempt(email: str) -> bool:
    try:
        from api.services.session_guard import is_exempt
        return bool(is_exempt(email))
    except Exception:  # noqa: BLE001
        return (email or "").lower().endswith(_exempt_domain())


def evaluate(me: dict | None, prefs: dict | None, watchlists: Any, notes: Any, email: str) -> dict[str, Any]:
    """Pure: the checks over what the reviewer's session returned. {check: (ok, detail)}."""
    checks: dict[str, Any] = {}
    me = me or {}
    user = me.get("user") or {}
    plan = me.get("plan")
    checks["paid"] = (bool(me.get("paid_equiv")) or plan in PAID_PLANS, f"plan={plan}")
    checks["verified"] = (bool(user.get("email_verified")), "")
    checks["not_admin"] = (user.get("role") != "admin", f"role={user.get('role')}")
    hub = (prefs or {}).get("joystick_hub")
    if isinstance(hub, str):
        try:
            import json
            hub = json.loads(hub)
        except ValueError:
            hub = None
    hub_on = isinstance(hub, dict) and hub.get("enabled") is True
    checks["joystick_off"] = (not hub_on, "")
    wl = watchlists if isinstance(watchlists, list) else (watchlists or {}).get("watchlists") or []
    nt = notes if isinstance(notes, list) else (notes or {}).get("notes") or (notes or {}).get("items") or []
    checks["has_data"] = (len(wl) > 0 and len(nt) > 0, f"watchlists={len(wl)} notes={len(nt)}")
    checks["guard_exempt"] = (_is_exempt(email), "warning only")
    return checks


FAILING = ("sign_in", "paid", "verified", "not_admin", "joystick_off", "has_data")


def run_check(*, client_factory: Callable | None = None) -> dict[str, Any]:
    """Sign in, read, sign out. Never raises: every failure becomes a failed check."""
    email = (os.environ.get("APP_REVIEW_EMAIL") or "").strip()
    password = os.environ.get("APP_REVIEW_PASSWORD") or ""
    base = (os.environ.get("APP_REVIEW_CHECK_BASE") or DEFAULT_BASE).rstrip("/")
    if not email or not password:
        return {"ok": False, "failed": ["sign_in"],
                "checks": {"sign_in": (False, "APP_REVIEW_EMAIL / APP_REVIEW_PASSWORD are not set")}}
    import httpx
    factory = client_factory or (lambda: httpx.Client(base_url=base, timeout=20, follow_redirects=False,
                                                       headers={"User-Agent": _UA}))
    checks: dict[str, Any] = {}
    try:
        with factory() as c:
            r = c.post("/api/auth/login", json={"email": email, "password": password})
            body = r.json() if "json" in (r.headers.get("content-type") or "") else {}
            if r.status_code != 200:
                edge = " (Cloudflare refused the check itself: a 403 page, not the app)" \
                    if r.status_code == 403 and "cf-ray" in r.headers and not body else ""
                checks["sign_in"] = (False, f"HTTP {r.status_code}{edge}")
            elif body.get("requires_totp"):
                checks["sign_in"] = (False, "the account has 2-step sign-in on: a reviewer cannot pass it")
            else:
                checks["sign_in"] = (True, "")
                try:
                    me = c.get("/api/auth/me").json()
                    prefs = c.get("/api/auth/preferences", params={"keys": "joystick_hub"}).json()
                    wl = c.get("/api/watchlists", params={"include_items": 0, "include_prebuilt": 0}).json()
                    notes = c.get("/api/j2/notes", params={"limit": 1}).json()
                    checks.update(evaluate(me, prefs if isinstance(prefs, dict) else {}, wl, notes, email))
                finally:
                    try:
                        c.post("/api/auth/logout")   # never leave a session behind (2-device limit)
                    except Exception:  # noqa: BLE001
                        pass
    except Exception as e:  # noqa: BLE001
        checks.setdefault("sign_in", (False, f"{type(e).__name__}: {str(e)[:120]}"))
    # a check that never ran (the reads raised after sign-in) is a failure, never a pass
    failed = [k for k in FAILING if not checks.get(k, (False, ""))[0]]
    if not checks.get("sign_in", (False,))[0]:
        failed = ["sign_in"]
    return {"ok": not failed, "failed": failed, "checks": checks}


def alert_text(result: dict[str, Any]) -> str:
    lines = ["App Review demo account check FAILED (Apple rejects under 2.1 when the demo sign-in fails):"]
    for k, (ok, detail) in result["checks"].items():
        if not ok and k in FAILING:
            lines.append(f"- {k}: {detail or 'failed'}")
    if not result["checks"].get("guard_exempt", (True,))[0]:
        lines.append("- warning: not exempt from the device limit; reviewers may be signed out mid-review")
    return "\n".join(lines)


START_HOUR_ET = 6


def daily_tick(*, now: float | None = None, post=None, runner=None) -> dict[str, Any] | None:
    """Rides the hourly desktop-telemetry tick. From START_HOUR_ET it runs once an hour until it PASSES
    once that day (then not again until tomorrow: one sign-in a day when healthy); a failure is posted to
    OPS at most once a day and retried next hour. Claims live in the desktop events store, so two
    processes never both post."""
    if not enabled():
        return None
    from api.services import desktop_events
    now = time.time() if now is None else now
    et = datetime.fromtimestamp(now, _ET)
    if et.hour < START_HOUR_ET:
        return None
    day = et.strftime("%Y-%m-%d")
    conn = desktop_events._connect()
    try:
        done = conn.execute("SELECT 1 FROM desktop_event_alerts WHERE alert_key = ?",
                            (f"app-review-pass|{day}",)).fetchone()
    finally:
        conn.close()
    if done:
        return None
    result = (runner or run_check)()
    conn = desktop_events._connect()
    try:
        if result["ok"]:
            desktop_events._claim(conn, f"app-review-pass|{day}", now)
            claimed = False
        else:
            claimed = desktop_events._claim(conn, f"app-review-alert|{day}", now)
        conn.commit()
    finally:
        conn.close()
    if result["ok"]:
        logger.info("[app-review-check] pass: %s", {k: v[1] for k, v in result["checks"].items()})
    elif claimed:
        from api.services.client_scorecard import _post_ops
        (post or _post_ops)(alert_text(result))
    return result
