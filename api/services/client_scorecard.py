"""The weekly three-client scorecard: browser, desktop app, iOS (and Android) app side by side (lane E, 2026-12).

One post a week to the OPS destination, so a client that got slower, started erroring or started crashing
is seen even when nobody opens an admin page. It READS stores that already exist and writes nothing but
its once-a-week claim:

  speed       perf_beacon.db `perf_loads`: page loads and p75 of first paint / largest paint / load per
              client (+ per form factor, phone | tablet | desktop, once the beacon sends `form`), and the
              share of /api calls that failed (`perf_api`, 5xx / 408 / 429).
  errors      client_errors.db: JS errors per client. The client is read from the stored user agent:
              `UCTApp/ios` and `UCTApp/android` are the phone shells (capacitor `appendUserAgent`),
              `Electron/` the desktop app, anything else a browser (`client_of_user_agent`).
  app health  desktop_events.db: launches, load failures and crash-class events per client (the shells'
              own reports: renderer/GPU crash and unclean exit on desktop; WebContent terminated, i.e. an
              iOS jetsam reload, on the phone). The `client` column arrives with `/api/app/event`; rows
              without it are desktop.
  sign-in     failed device sign-ins the shells report (`device_login_failed`) and failed second-factor
              codes (`activity_log`, `login_totp_failed`). ⚠️ A wrong password is not recorded anywhere
              today (the 401 is raised before any log), so this is NOT every failed sign-in; the post says so.
  crashes     native crash counts are Apple's (App Store Connect > Crashes / TestFlight) and Sentry's when
              configured; neither has a pull API wired here, so the post links where to look.

DARK: `CLIENT_SCORECARD_ENABLED=1` on `web` turns the weekly post on: the first hourly desktop-telemetry tick
(api/main.py, :23) on a Monday from 08:00 ET posts it, once per ISO week.
`GET /api/admin/client-scorecard` reads the same numbers any time, flag or not.
"""
from __future__ import annotations

import logging
import os
import sqlite3
import time
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

FLAG = "CLIENT_SCORECARD_ENABLED"
_ET = ZoneInfo("America/New_York")
CLIENTS = ("browser", "desktop", "ios", "android")
CRASH_EVENTS = ("renderer_crash", "gpu_crash", "unclean_exit", "site_unresponsive", "webcontent_terminated")
POST_HOUR_ET = 8
LAUNCH_EVENTS = ("launch_ok",)
LOAD_FAIL_EVENTS = ("load_failed",)
SIGNIN_FAIL_EVENTS = ("device_login_failed",)


def enabled() -> bool:
    return (os.environ.get(FLAG) or "").strip().lower() in {"1", "true", "yes", "on"}


def client_of_user_agent(ua: str | None) -> str:
    from api.services.client_errors import client_of_user_agent as of
    return of(ua)


def _pct(values: list, p: int) -> int | None:
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    k = max(0, min(len(vals) - 1, round(p / 100 * (len(vals) - 1))))
    return int(vals[k])


def _cols(conn: sqlite3.Connection, table: str) -> set[str]:
    return {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}


def speed(since: float) -> dict[str, Any]:
    from api.services import perf_beacon
    out: dict[str, Any] = {}
    conn = perf_beacon._connect()
    try:
        form = "form" in _cols(conn, "perf_loads")
        form_col = "form" if form else "''"
        rows = conn.execute(
            f"SELECT client, {form_col}, fcp, lcp, load FROM perf_loads WHERE created_at > ?",
            (since,)).fetchall()
        api = conn.execute(
            "SELECT l.client, COUNT(*), SUM(a.ok = 0) FROM perf_api a JOIN perf_loads l ON l.id = a.load_id"
            " WHERE l.created_at > ? GROUP BY l.client", (since,)).fetchall()
    finally:
        conn.close()
    groups: dict[str, list] = {}
    for client, fm, fcp, lcp, load in rows:
        groups.setdefault(client, []).append((fcp, lcp, load))
        if fm:
            groups.setdefault(f"{client}/{fm}", []).append((fcp, lcp, load))
    for key, vals in sorted(groups.items()):
        out[key] = {"loads": len(vals), "fcp_p75": _pct([v[0] for v in vals], 75),
                    "lcp_p75": _pct([v[1] for v in vals], 75), "load_p75": _pct([v[2] for v in vals], 75)}
    for client, calls, failed in api:
        out.setdefault(client, {})["api_failed_pct"] = round(100 * (failed or 0) / calls, 2) if calls else None
    return out


def errors(since: float) -> dict[str, Any]:
    from api.services import client_errors
    out = {c: {"errors": 0, "sources": 0} for c in CLIENTS}
    conn = client_errors._connect()
    try:
        rows = conn.execute("SELECT user_agent, rate_key FROM client_errors WHERE created_at >= ?", (since,)).fetchall()
    finally:
        conn.close()
    sources: dict[str, set] = {c: set() for c in CLIENTS}
    for ua, key in rows:
        c = client_of_user_agent(ua)
        out[c]["errors"] += 1
        sources[c].add(key)
    for c in CLIENTS:
        out[c]["sources"] = len(sources[c])
    return out


def app_health(since: float) -> dict[str, Any]:
    from api.services import desktop_events
    conn = desktop_events._connect()
    try:
        has_client = "client" in _cols(conn, "desktop_events")
        client_col = "client" if has_client else "'desktop'"
        rows = conn.execute(
            f"SELECT {client_col}, event, COUNT(*),"
            " COUNT(DISTINCT NULLIF(install_hash, '')) FROM desktop_events WHERE created_at >= ?"
            " GROUP BY 1, 2", (since,)).fetchall()
    finally:
        conn.close()
    out: dict[str, Any] = {}
    for client, event, n, machines in rows:
        row = out.setdefault(client, {"launches": 0, "load_failed": 0, "crashes": 0, "signin_failed": 0,
                                      "installs": 0})
        if event in LAUNCH_EVENTS:
            row["launches"] += n
            row["installs"] = max(row["installs"], machines)
        elif event in LOAD_FAIL_EVENTS:
            row["load_failed"] += n
        elif event in CRASH_EVENTS:
            row["crashes"] += n
        elif event in SIGNIN_FAIL_EVENTS:
            row["signin_failed"] += n
    return out


def totp_failures(since: float) -> int | None:
    try:
        from api.services.auth_db import get_connection
        conn = get_connection()
        try:
            stamp = datetime.utcfromtimestamp(since).strftime("%Y-%m-%d %H:%M:%S")
            return int(conn.execute("SELECT COUNT(*) FROM activity_log WHERE action = 'login_totp_failed'"
                                    " AND created_at >= ?", (stamp,)).fetchone()[0])
        finally:
            conn.close()
    except Exception as e:  # noqa: BLE001 -- one missing store never sinks the whole card
        logger.warning("[scorecard] totp failures unreadable: %s", e)
        return None


def build(days: int = 7, now: float | None = None) -> dict[str, Any]:
    now = time.time() if now is None else now
    since = now - days * 86400
    card: dict[str, Any] = {"days": days, "generated_at": int(now)}
    for name, fn in (("speed", speed), ("errors", errors), ("app_health", app_health)):
        try:
            card[name] = fn(since)
        except Exception as e:  # noqa: BLE001 -- said in the card, never a silent zero
            card[name] = None
            card.setdefault("unreadable", []).append(f"{name}: {type(e).__name__}")
    card["totp_failures"] = totp_failures(since)
    return card


def _ms(v) -> str:
    return "-" if v is None else (f"{v / 1000:.1f}s" if v >= 1000 else f"{v}ms")


def text(card: dict[str, Any]) -> str:
    lines = [f"Weekly client scorecard, last {card['days']} days (browser / desktop app / iOS app)."]
    sp = card.get("speed") or {}
    for key in sorted(sp, key=lambda k: (k.split("/")[0] not in CLIENTS, k)):
        r = sp[key]
        if "loads" not in r:
            continue
        fail = f", API failed {r['api_failed_pct']}%" if r.get("api_failed_pct") is not None else ""
        lines.append(f"- speed {key}: {r['loads']} loads, p75 first paint {_ms(r['fcp_p75'])}, "
                     f"largest paint {_ms(r['lcp_p75'])}, load {_ms(r['load_p75'])}{fail}")
    er = card.get("errors") or {}
    if er:
        lines.append("- JS errors: " + ", ".join(f"{c} {er[c]['errors']} ({er[c]['sources']} sources)"
                                                  for c in CLIENTS if c in er))
    ah = card.get("app_health") or {}
    for c in sorted(ah):
        r = ah[c]
        lines.append(f"- {c} app: {r['launches']} launches on {r['installs']} installs, "
                     f"{r['load_failed']} load failures, {r['crashes']} crash-class events, "
                     f"{r['signin_failed']} failed device sign-ins")
    if card.get("totp_failures") is not None:
        lines.append(f"- failed 2-step codes: {card['totp_failures']} "
                     "(wrong passwords are not recorded anywhere yet)")
    lines.append("- native crashes: App Store Connect > TestFlight/Crashes, and Sentry when configured.")
    if card.get("unreadable"):
        lines.append("UNREADABLE: " + ", ".join(card["unreadable"]))
    return "\n".join(lines)


def _post_ops(content: str) -> bool:
    from api.services.alert_destination import ops_webhook
    webhook = (ops_webhook() or "").strip()
    if not webhook:
        return False
    try:
        import json
        import urllib.request
        req = urllib.request.Request(
            webhook, data=json.dumps({"content": content[:1900]}).encode(),
            headers={"Content-Type": "application/json", "User-Agent": "uct-client-scorecard/1"})
        with urllib.request.urlopen(req, timeout=10) as r:
            r.read(64)
        return True
    except Exception as e:  # noqa: BLE001 -- best effort, logged
        logger.warning("[scorecard] ops post failed: %s", e)
        return False


def weekly_tick(*, now: float | None = None, post=None) -> bool:
    """The Monday job. Posts once per ISO week (a claim in the desktop events store, so two
    processes never both post). Returns whether it posted."""
    if not enabled():
        return False
    from api.services import desktop_events
    now = time.time() if now is None else now
    et = datetime.fromtimestamp(now, _ET)
    if et.weekday() != 0 or et.hour < POST_HOUR_ET:   # Mondays from 08:00 ET (it rides an hourly tick)
        return False
    week = et.strftime("%G-W%V")
    conn = desktop_events._connect()
    try:
        claimed = desktop_events._claim(conn, f"scorecard|{week}", now)
        conn.commit()
    finally:
        conn.close()
    if not claimed:
        return False
    (post or _post_ops)(text(build(7, now)))
    return True
