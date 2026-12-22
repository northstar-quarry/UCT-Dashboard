"""The member's last places: what they were looking at, per device, so another device can offer "Pick up where you
left off" (Lane Y4 / continuity spec X5 §3.4, 2026-12-20).

⭐ Owner decision D5 (2026-12-20): YES, record the member's last places on the server for 30 days, with an opt-out in
Settings > Privacy & data.

THE RECORD. One row per place: the device that was there (`device_id`, a random id the browser keeps; `device_class`
phone | tablet | desktop; `client` ios | android | desktop | browser, read from the user agent), the VIEW URL, a short
title, and when. Kept: the newest `KEEP_PER_CLASS` per device class, none older than `RETENTION_DAYS`.

⛔ PRIVACY, IN THIS ORDER:
  * member-only: every read and write is the session's own member (`get_current_user`); no route takes a member id;
  * only a VIEW URL is stored, never what the browser had in its address bar. `place_url` rebuilds the URL from a
    route allow-list and, per route, the few parameters that name the view (`/charts?sym=&tf=`, a Wire date, a note
    id, the screener spec, the Options Flow ticker). Anything else, a token included, is dropped; sign-in, share,
    checkout and one-time pages are never recorded;
  * the opt-out (`set_enabled(False)`) stops recording AND deletes every row the member has;
  * both tables reference `users(id) ON DELETE CASCADE`, so deleting the account deletes them
    (`auth._cascade_delete_user` walks every foreign key to users);
  * rows older than 30 days are swept on the way in (at most once an hour per process) and never read.

THE READ. `recent(user, device_id)`: the newest places from the member's OTHER devices in the last
`READ_WINDOW_H` hours, one per URL, minus any this device has opened since (the card offers what is new to it).
"""
from __future__ import annotations

import re
import threading
import time
from contextlib import closing
from datetime import date
from urllib.parse import parse_qsl, urlencode, urlsplit

from api.services import view_urls

RETENTION_DAYS = 30
KEEP_PER_CLASS = 10
READ_WINDOW_H = 12
READ_LIMIT = 3
SWEEP_EVERY_S = 3600

DEVICE_CLASSES = ("phone", "tablet", "desktop")
CLIENTS = ("ios", "android", "desktop", "browser")
TITLE_MAX = 80
URL_MAX = 600

_SCHEMA = """
CREATE TABLE IF NOT EXISTS member_places (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id    TEXT    NOT NULL,
  device_class TEXT    NOT NULL,
  client       TEXT    NOT NULL,
  url          TEXT    NOT NULL,
  title        TEXT    NOT NULL,
  at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_member_places_user_at ON member_places(user_id, at);
CREATE INDEX IF NOT EXISTS idx_member_places_at ON member_places(at);
CREATE TABLE IF NOT EXISTS member_places_off (
  user_id TEXT    PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  at      INTEGER NOT NULL
);
"""

# ── the view URL ──────────────────────────────────────────────────────────────────────────────────

#: Plain app routes (the desktop app's `last-page.ts` ROUTE, widened to the ticker segment `/research/BRK.B`).
_ROUTE = re.compile(r"^/[a-z0-9-]{1,40}(?:/[A-Za-z0-9.^=-]{1,40}){0,3}$")
#: Never a place: sign-in, account, share, purchase, one-time links, the error and admin pages (`last-page.ts` NEVER
#: plus the site's own).
_NEVER = re.compile(
    r"^/(login|logout|signup|register|subscribe|reset-password|forgot-password|verify|verify-email|smoke-login|"
    r"share|s|invite|unsubscribe|checkout|billing|oauth|auth|desktop-auth|device-login|coming-soon|maintenance|"
    r"pricing|join|welcome|admin|settings|account|support|privacy|terms|404)(/|$)")
_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_ANCHOR = re.compile(r"^[a-z0-9][a-z0-9-]{0,59}$")
_SPEC = re.compile(r"^[A-Za-z0-9_-]{1,400}$")


def _date(v: str) -> str | None:
    try:
        return date.fromisoformat(v).isoformat() if len(v) == 10 else None
    except ValueError:
        return None


def _ticker(v: str) -> str | None:
    return view_urls._clean_sym(v) or None


#: Per route, the parameters that NAME THE VIEW, each with its check. Everything else in a query is dropped.
_PARAMS = {
    "/morning-wire": {"date": _date},
    "/journal/notebook": {"note": lambda v: v if _ID.match(v) else None},
    "/screener": {"s": lambda v: v if _SPEC.match(v) else None},
    "/options-flow": {"ticker": _ticker, "view": lambda v: v if v in ("gex", "flow") else None},
}


def place_url(raw) -> str | None:
    """The view URL to store for what the member's browser shows, or None when it is not a place we keep.

    Path from the allow-list; the chart's symbol and timeframe through `view_urls.chart_url` (the X7 spelling);
    per route, only the parameters in `_PARAMS`; a section anchor (`#top-picks`). Pure."""
    if not isinstance(raw, str) or not raw.startswith("/") or raw.startswith("//") or "\\" in raw or len(raw) > 2048:
        return None
    try:
        parts = urlsplit(raw)
    except ValueError:
        return None
    path = parts.path.rstrip("/") or "/"
    if path == "/" or not _ROUTE.match(path) or _NEVER.match(path):
        return None
    q = dict(parse_qsl(parts.query, keep_blank_values=False))
    if path == view_urls.CHARTS_PATH:
        sym = q.get(view_urls.CHART_PARAMS["sym"]) or q.get(view_urls.CHART_SYMBOL_ALIAS)
        out = view_urls.chart_url(sym, tf=q.get(view_urls.CHART_PARAMS["tf"])) if sym else None
        out = out or path
    else:
        keep = {}
        for name, check in _PARAMS.get(path, {}).items():
            v = q.get(name)
            ok = check(v.strip()) if isinstance(v, str) else None
            if ok:
                keep[name] = ok
        out = f"{path}?{urlencode(keep)}" if keep else path
    anchor = (parts.fragment or "").strip()
    if anchor and _ANCHOR.match(anchor):
        out += f"#{anchor}"
    return out if len(out) <= URL_MAX else None


def _title(raw, url: str) -> str:
    t = re.sub(r"\s+", " ", str(raw or "")).strip()
    t = "".join(c for c in t if c.isprintable())
    return (t[:TITLE_MAX].rstrip() if t else url.split("?")[0].split("#")[0])


# ── storage ───────────────────────────────────────────────────────────────────────────────────────

_ensured: set = set()
_sweep_lock = threading.Lock()
_last_sweep = {"at": 0.0}


def _conn():
    from api.services import auth_db
    conn = auth_db.get_connection()
    key = auth_db._DB_PATH
    if key not in _ensured:
        conn.executescript(_SCHEMA)
        _ensured.add(key)
    return conn


def _reset_for_tests() -> None:
    _ensured.clear()
    _last_sweep["at"] = 0.0


def _cutoff(now: float) -> int:
    return int(now) - RETENTION_DAYS * 86400


def _maybe_sweep(conn, now: float) -> None:
    """Delete every member's rows older than the retention, at most once per `SWEEP_EVERY_S` in this process."""
    with _sweep_lock:
        if now - _last_sweep["at"] < SWEEP_EVERY_S:
            return
        _last_sweep["at"] = now
    conn.execute("DELETE FROM member_places WHERE at < ?", (_cutoff(now),))


def is_enabled(user_id) -> bool:
    with closing(_conn()) as conn:
        row = conn.execute("SELECT 1 FROM member_places_off WHERE user_id = ?", (str(user_id),)).fetchone()
    return row is None


def set_enabled(user_id, enabled: bool, *, now: float | None = None) -> dict:
    """On: record again. Off: stop recording AND delete every place the member has (D5's opt-out)."""
    t = int(now if now is not None else time.time())
    uid = str(user_id)
    with closing(_conn()) as conn:
        if enabled:
            conn.execute("DELETE FROM member_places_off WHERE user_id = ?", (uid,))
        else:
            conn.execute("INSERT INTO member_places_off (user_id, at) VALUES (?, ?) "
                         "ON CONFLICT(user_id) DO UPDATE SET at = excluded.at", (uid, t))
            conn.execute("DELETE FROM member_places WHERE user_id = ?", (uid,))
        conn.commit()
    return {"enabled": bool(enabled)}


def clean_device_id(raw) -> str | None:
    s = str(raw or "").strip()
    return s if _ID.match(s) and len(s) >= 8 else None


def record(user_id, *, device_id, device_class, client, url, title=None, now: float | None = None) -> dict:
    """Record one place. Returns {"recorded": bool, "reason"?: str}. Never records for an opted-out member.

    The same URL again from the same device only moves its time (and title): the list is of PLACES, not visits."""
    t = int(now if now is not None else time.time())
    did = clean_device_id(device_id)
    if not did:
        return {"recorded": False, "reason": "device"}
    dclass = device_class if device_class in DEVICE_CLASSES else None
    if not dclass:
        return {"recorded": False, "reason": "device_class"}
    cl = client if client in CLIENTS else "browser"
    u = place_url(url)
    if not u:
        return {"recorded": False, "reason": "url"}
    ttl = _title(title, u)
    uid = str(user_id)
    with closing(_conn()) as conn:
        if conn.execute("SELECT 1 FROM member_places_off WHERE user_id = ?", (uid,)).fetchone():
            return {"recorded": False, "reason": "off"}
        _maybe_sweep(conn, t)
        hit = conn.execute(
            "SELECT id FROM member_places WHERE user_id = ? AND device_id = ? AND url = ? ORDER BY at DESC LIMIT 1",
            (uid, did, u)).fetchone()
        if hit:
            conn.execute("UPDATE member_places SET at = ?, title = ?, device_class = ?, client = ? WHERE id = ?",
                         (t, ttl, dclass, cl, hit[0]))
        else:
            conn.execute(
                "INSERT INTO member_places (user_id, device_id, device_class, client, url, title, at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)", (uid, did, dclass, cl, u, ttl, t))
        # The newest KEEP_PER_CLASS of this device class; anything older than the retention goes too.
        conn.execute(
            "DELETE FROM member_places WHERE user_id = ? AND device_class = ? AND id NOT IN ("
            " SELECT id FROM member_places WHERE user_id = ? AND device_class = ? ORDER BY at DESC, id DESC LIMIT ?)",
            (uid, dclass, uid, dclass, KEEP_PER_CLASS))
        conn.execute("DELETE FROM member_places WHERE user_id = ? AND at < ?", (uid, _cutoff(t)))
        conn.commit()
    return {"recorded": True, "url": u}


def _label(client: str, device_class: str) -> str:
    """"your desktop", "your iPhone", "your iPad", "your Android phone"… for "On your desktop · NVDA chart"."""
    if client == "ios":
        return "your iPad" if device_class == "tablet" else "your iPhone"
    if client == "android":
        return "your Android tablet" if device_class == "tablet" else "your Android phone"
    if client == "desktop":
        return "the desktop app"
    return {"phone": "your phone", "tablet": "your tablet"}.get(device_class, "your computer")


def recent(user_id, device_id=None, *, limit: int = READ_LIMIT, window_h: int = READ_WINDOW_H,
           now: float | None = None) -> dict:
    """{"enabled": bool, "places": [...]}: the newest places from the member's OTHER devices in the window, one per
    URL, minus any this device opened since. Each: url, title, at (unix s), device_class, client, device_label."""
    t = int(now if now is not None else time.time())
    uid = str(user_id)
    did = clean_device_id(device_id) or ""
    since = max(t - int(window_h) * 3600, _cutoff(t))
    with closing(_conn()) as conn:
        if conn.execute("SELECT 1 FROM member_places_off WHERE user_id = ?", (uid,)).fetchone():
            return {"enabled": False, "places": []}
        # ONE clause leaves out this device: its own rows (each one matches itself) AND another device's place this
        # device has opened since. A second `device_id != ?` would be a guard no test could prove.
        rows = conn.execute(
            "SELECT url, title, at, device_class, client FROM member_places p "
            "WHERE user_id = ? AND at >= ? "
            "AND NOT EXISTS (SELECT 1 FROM member_places m WHERE m.user_id = p.user_id AND m.device_id = ? "
            "                AND m.url = p.url AND m.at >= p.at) "
            "ORDER BY at DESC, id DESC LIMIT 50", (uid, since, did)).fetchall()
    out, seen = [], set()
    for url, title, at, dclass, client in rows:
        if url in seen:
            continue
        seen.add(url)
        out.append({"url": url, "title": title, "at": int(at), "device_class": dclass, "client": client,
                    "device_label": _label(client, dclass)})
        if len(out) >= max(1, int(limit)):
            break
    return {"enabled": True, "places": out}


def device_classes(user_id, client: str) -> set[str]:
    """The device classes (phone | tablet) the member's `client` app was last seen on, from the places kept. Empty
    for a member who switched places off or whose app recorded none. Send to my phone words its answer with it
    ("Sent to your iPad"); it decides nothing else."""
    with closing(_conn()) as conn:
        rows = conn.execute("SELECT DISTINCT device_class FROM member_places WHERE user_id = ? AND client = ?",
                            (str(user_id), str(client))).fetchall()
    return {r[0] for r in rows}


def export_rows(user_id) -> list[dict]:
    """Every place the member has, for the data export."""
    with closing(_conn()) as conn:
        rows = conn.execute(
            "SELECT url, title, at, device_class, client FROM member_places WHERE user_id = ? ORDER BY at DESC",
            (str(user_id),)).fetchall()
    return [{"url": r[0], "title": r[1], "at": int(r[2]), "device_class": r[3], "client": r[4]} for r in rows]
