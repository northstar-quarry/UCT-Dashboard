"""
Watchlist alert service — per-symbol price alerts with multi-channel delivery.
Alerts are checked against live prices on each polling cycle.
"""

import uuid
import time
import logging
import threading
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from api.services.auth_db import get_connection
from api.services.alerts import (
    add_alert,
    CHANNEL_OK, CHANNEL_FAILED, CHANNEL_SKIPPED,
    CHANNEL_IN_APP, CHANNEL_DISCORD, CHANNEL_EMAIL,
)
from api.services.email_service import send_email, _wrap_html
from api.services import candle_count, view_urls

_logger = logging.getLogger(__name__)
_check_lock = threading.Lock()

# Every channel this hook is responsible for, in delivery order. Named once so
# the report and the code that fills it cannot disagree about what "every
# channel" is — a channel missing from this tuple would simply never be reported
# on, which is the silence this whole change exists to remove.
DELIVERY_CHANNELS = (CHANNEL_IN_APP, CHANNEL_DISCORD, CHANNEL_EMAIL)


def _delivery_report(claimed: bool, channels: dict, errors: dict) -> dict:
    """One channel map → the outcome its caller reads. **The counts are DERIVED.**

    ⛔ `channels_ok` IS NOT A SECOND AUTHORITY OVER `channels` — it is computed
    from it, here, at the single place a report is built. A counter incremented
    beside the map is this repo's most-repeated defect: the two drift, and the
    one that lies is whichever the reader happened to trust.

    `claimed` is NOT a channel. It says whether this call owned a delivery at
    all: the compare-and-set on the fired log refuses a duplicate, a snoozed
    alert and a fire another frame already took, and in every one of those cases
    ZERO channels ran and zero SHOULD have. A caller that read that as "nothing
    reached the member" would release a lease it never held and re-send.
    """
    return {
        "claimed": bool(claimed),
        "channels": dict(channels),
        "channels_ok": sum(1 for v in channels.values() if v == CHANNEL_OK),
        "channels_failed": sum(1 for v in channels.values() if v == CHANNEL_FAILED),
        "errors": dict(errors),
    }


def _alert_actions(**kw) -> dict | None:
    """The buttons a phone may draw on this alert's notification (`app_alert_actions.describe`), or None.
    Guarded like the push itself: a broken module costs the buttons, never the alert."""
    try:
        from api.services import app_alert_actions
        return app_alert_actions.describe(**kw)
    except Exception as e:  # noqa: BLE001
        _logger.warning("alert actions unavailable (%s)", type(e).__name__)
        return None


def _push_channel(user_id, title: str, message: str, url: str | None,
                  tag: str | None = None, category: str | None = None,
                  actions: dict | None = None, phones: bool = True) -> None:
    """BRK-04 + iOS PR-8: push (the phone app AND web push), AFTER every other channel.
    Fire-and-forget, through the ONE push door `push_fanout.dispatch` (app first, web push
    second, home-screen web push on an iPhone with the app skipped). `category` is the
    member's per-kind switch in the app (`app_push.CATEGORIES`).

    ⛔ NEVER RAISES AND NEVER BLOCKS. `push_fanout.dispatch` only reads env and
    submits to an executor; the import and the call are both guarded so a
    broken push module can never cost a member the alert the other channels
    already delivered. ⛔ Deliberately NOT a key in `channels`: its outcome is
    unknown when the report is built, and `channels_ok` decides lease release.
    """
    try:
        from api.services import push_fanout
        # `actions` (uct-ios lane N) is passed only when there are some, so a notification without
        # buttons makes exactly the call it always made.
        extra = {"actions": actions} if actions else {}
        if not phones:
            extra["phones"] = False
        push_fanout.dispatch(user_id, title, message, url=url, tag=tag, category=category, **extra)
    except Exception as e:
        _logger.warning("push channel failed (%s: %s)", type(e).__name__, e)


def _price_alert_url(alert: dict) -> str:
    """D3: where a price alert's notification opens -- the chart, on this alert
    (`/charts?sym=SYM&alert=<id>`). Falls back to the research page for a symbol the chart
    URL refuses (never None: every push door and the bell want a path)."""
    sym = str(alert.get("sym") or "").upper()
    # A % move alert draws no line on the chart (its target is a percent): it opens the chart on the symbol.
    alert_id = None if alert.get("alert_type") == "pct_move" else alert.get("id")
    return view_urls.chart_url(sym, alert_id=alert_id) or f"/research/{sym}"


def _email_chart_button(path: str | None) -> str:
    """An "Open on the chart" link for an alert email (an absolute https link: on a phone with
    the app it opens the app, else the site). Empty when there is no usable path."""
    from html import escape
    url = view_urls.absolute(path)
    if not url:
        return ""
    href = escape(url, quote=True)
    return ('<p style="margin:0 0 16px;"><a href="' + href + '" style="color:#c9a84c;'
            'font-size:14px;font-weight:600;">Open on the chart</a></p>')


#: The alert kinds a row can be. `pct_move` (audit #10, 2026-12-22): "tell me when NVDA is up (or down) N% on the
#: day". ⛔ ITS `target_price` IS THE PERCENT, NOT A PRICE (5.0 = 5%), and its level is measured from the session
#: before's close at check time (`_alert_level_now`). Every reader that takes `target_price` as a price (the chart's
#: alert lines, the Terminal, voice, the S7 projection) is kept away from these rows: `list_user_alerts` leaves them out
#: unless the caller asks (`include_moves=True`), and the S7 projection's SELECT names the price kinds.
ALERT_TYPES = ("price", "line", "trendline", "pct_move")
PCT_MOVE = "pct_move"
#: The kinds whose `target_price` is a price (what every pre-existing reader assumes).
PRICE_KINDS = ("price", "line", "trendline")

#: An "every time" alert waits, after it goes off, until the price is back across its level by this fraction of the
#: level before it can go off again, so a price wobbling on the line does not send a message per tick.
RESET_BAND = 0.002


_ET = ZoneInfo("America/New_York")


def utc_iso(value) -> str | None:
    """An expiry, as the one stored form (UTC ISO-8601, so a string compare in SQL orders it). None for none.
    Raises ValueError for anything that is not a date-time.

    A bare date means the END of that MARKET day: 11:59:59 PM in New York (ROUND-2 #4, Lane CTX), the instant the
    apps' "Ends today" writes (`app/src/lib/presentation/marketTime.etEndOfDay`). Both are railed on one table,
    `app/src/lib/presentation/__fixtures__/etEndOfDay.json` (tests/test_alert_expiry_et_day.py)."""
    if value is None or value == "":
        return None
    raw = str(value).strip()
    if len(raw) == 10:                                  # YYYY-MM-DD
        day = datetime.strptime(raw, "%Y-%m-%d")
        return day.replace(hour=23, minute=59, second=59, tzinfo=_ET).astimezone(timezone.utc).isoformat()
    d = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(timezone.utc).isoformat()


def create_alert(user_id: str, sym: str, target_price: float, direction: str,
                 alert_type: str = "price", anchors: tuple | None = None,
                 drawing_id: str | None = None, *, expires_at: str | None = None,
                 repeat: bool = False, note: str | None = None, template_id: str | None = None,
                 candle_mark: str | None = None) -> dict:
    """Create a price/line/trendline alert.

    `candle_mark` (trendline only): where the line stands on the chart it was drawn on (`candle_count`); None for a
    page that does not say.

    anchors (trendline only) = (t1, p1, t2, p2) — two chart-line anchor points as
    (unix-seconds, price). The server-side checker interpolates the line's level at
    check time from these; for 'price'/'line' they stay NULL and target_price is the
    fixed level.

    drawing_id BINDS the alert to a chart drawing ("follow this line", MOB-05).
    A bound alert is the SAME row evaluated the same way — binding only means the
    client re-pushes its geometry when the line moves, so no new evaluation
    semantics exist to get wrong. NULL = a fixed level, snapshotted at creation
    and thereafter independent: that is what every seeded price-context alert is,
    and it stays the honest expression of "alert me at this number".

    `note` / `template_id` (Alerts v2, 2026-12-28): the member's own words and the alert template it was set with.
    Neither changes how the alert is checked.

    `expires_at` (UTC ISO, see `utc_iso`): after it the alert is switched off unfired. `repeat`: "every time" -- when
    it goes off, a NEW armed row takes its place (`_trigger_alert`), so the fired row stays a record and this lane's
    one-shot rows (and the S7 fire key, `watchlist_price_alerts.fire_key_for`) keep meaning what they say.
    """
    at1 = ap1 = at2 = ap2 = None
    if alert_type == "trendline" and anchors and len(anchors) == 4:
        at1, ap1, at2, ap2 = anchors
    mark = _mark(sym, candle_mark) if at1 is not None else None
    rule = _level_rule({"alert_type": alert_type, "candle_mark": mark})
    conn = get_connection()
    try:
        alert_id = str(uuid.uuid4())[:12]
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "INSERT INTO watchlist_alerts (id, user_id, sym, target_price, direction, is_active, created_at, "
            "alert_type, anchor_t1, anchor_p1, anchor_t2, anchor_p2, drawing_id, expires_at, repeat, wait_reset, "
            "note, template_id, paused, candle_mark, level_rule) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,0,?,?)",
            (alert_id, user_id, sym.upper(), target_price, direction, 1, now,
             alert_type, at1, ap1, at2, ap2, drawing_id or None, expires_at, 1 if repeat else 0,
             note or None, template_id or None, mark, rule),
        )
        conn.commit()
        return {"id": alert_id, "user_id": user_id, "sym": sym.upper(),
                "target_price": target_price, "direction": direction,
                "is_active": 1, "created_at": now, "alert_type": alert_type,
                "anchor_t1": at1, "anchor_p1": ap1, "anchor_t2": at2, "anchor_p2": ap2,
                "drawing_id": drawing_id or None, "expires_at": expires_at,
                "repeat": 1 if repeat else 0, "wait_reset": 0,
                "note": note or None, "template_id": template_id or None, "paused": 0,
                "candle_mark": mark}
    finally:
        conn.close()


def _move_level(alert: dict, prev_close) -> float | None:
    """A % move alert's level: the session before's close moved by its percent. None without that close (such an
    alert cannot be checked this time; it is never compared as if its percent were a price)."""
    try:
        pc = float(prev_close)
        pct = float(alert["target_price"])
    except (TypeError, ValueError, KeyError):
        return None
    if not pc > 0:
        return None
    return pc * (1 + pct / 100.0) if alert.get("direction") == "above" else pc * (1 - pct / 100.0)


def _mark(sym: str, raw) -> str | None:
    """What a page says of the line on its chart, checked, or None. Round the clock is a coin's; anything else drawn at
    night (futures, the overnight view) keeps the plain rule."""
    mark = candle_count.parse(raw)
    if mark is None:
        return None
    from api.services import crypto_rows
    return raw if (mark.hours == "all") == bool(crypto_rows.round_the_clock(sym)) else None


def _level_rule(alert: dict) -> int:
    """How this alert's level is worked out today: 1 = by the candles its chart draws, 0 = in plain clock time."""
    return int(alert.get("alert_type") == "trendline" and candle_count.on()
               and candle_count.parse(alert.get("candle_mark")) is not None)


def _alert_level_now(alert: dict, now_sec: float, rule: int | None = None) -> float:
    """The alert's level at `now_sec`. For a trendline, interpolate/extrapolate from the two anchors, by candles or in
    clock time (`_level_rule`, or the `rule` asked for); otherwise the fixed target_price. (A % move alert's level is
    `_move_level`.)"""
    if (alert.get("alert_type") == "trendline"):
        t1, p1 = alert.get("anchor_t1"), alert.get("anchor_p1")
        t2, p2 = alert.get("anchor_t2"), alert.get("anchor_p2")
        if None not in (t1, p1, t2, p2) and t2 != t1:
            by_candles = _level_rule(alert) if rule is None else rule
            return candle_count.level(t1, p1, t2, p2, now_sec, alert.get("candle_mark") if by_candles else None)
    return alert["target_price"]


def _is_past(direction: str, price: float, level: float) -> bool:
    return price >= level if direction == "above" else direction == "below" and price <= level


def _is_back(direction: str, price: float, level: float) -> bool:
    """Back across the level, by the band an alert that waits asks for."""
    return price <= level * (1 - RESET_BAND) if direction == "above" else price >= level * (1 + RESET_BAND)


def _candle_due(alert: dict, price: float, now_sec: float) -> int | None:
    """While the switch is off: where this alert would be if its level were counted in candles, for the daily count
    (`log_candle_count`). ⛔ A note beside the alert (`candle_due`); nothing is decided or sent by it.

        None  not looked at yet      0  waits for its level
        -1    past that level when first looked at, not past today's: the switch would let it wait for the price to come back
        > 0   the time it would have gone off"""
    due = alert.get("candle_due")
    if (due or 0) > 0:
        return due
    level = _alert_level_now(alert, now_sec, 1)
    if due == -1:
        return 0 if _is_back(alert["direction"], price, level) else -1
    if not _is_past(alert["direction"], price, level):
        return 0
    if due is None and (alert.get("wait_reset") or not _is_past(alert["direction"], price, _alert_level_now(alert, now_sec, 0))):
        return -1
    return int(now_sec)


def _note_candle_due(notes: list[tuple]) -> None:
    """`notes`: (what, alert id, its mark). A line moved meanwhile has another mark, and its old answer is not kept."""
    conn = get_connection()
    try:
        conn.executemany("UPDATE watchlist_alerts SET candle_due = ? WHERE id = ? AND candle_mark = ? "
                         "AND COALESCE(candle_due, 0) <= 0", notes)
        conn.commit()
    finally:
        conn.close()


def _set_level_rule(alert_id: str, rule: int, wait: bool) -> None:
    conn = get_connection()
    try:
        conn.execute("UPDATE watchlist_alerts SET level_rule = ?, wait_reset = MAX(COALESCE(wait_reset, 0), ?) "
                     "WHERE id = ? AND is_active = 1", (rule, int(wait), alert_id))
        conn.commit()
    finally:
        conn.close()


_counted_on: str | None = None


#: Two fires this close are one: the checkers look at an alert once a minute.
_SAME_TIME = 300


def _candle_fires(rows: list[dict], since: float) -> tuple[int, int, int, int]:
    """Of `rows`, the alerts that went off since `since` or would have by candles: (went off, at the same time by both, by candles
    earlier or while they have not gone off yet, by candles not yet when they went off)."""
    went = same = early = late = 0
    for r in rows:
        due = r["candle_due"] if (r["candle_due"] or 0) > 0 else None
        fired = datetime.fromisoformat(r["triggered_at"]).timestamp() if r["triggered_at"] and not r["is_active"] else None
        went += (fired or 0) >= since
        if due is None:
            late += 1
        elif fired is not None and abs(fired - due) <= _SAME_TIME:
            same += 1
        else:
            early += 1
    return went, same, early, late


def _session_before(now_sec: float) -> float:
    """This time of day on the last trading day before today: "the last day" of a Monday begins on Friday."""
    from api.services.session_calendar import is_trading_day
    t = datetime.fromtimestamp(now_sec, _ET) - timedelta(days=1)
    while not is_trading_day(t.date()):
        t -= timedelta(days=1)
    return t.timestamp()


def log_candle_count(price_data: dict, now_sec: float) -> None:
    """While the switch is off: once a day, how many sloped alerts would stand elsewhere if their level were counted in
    candles, how far, and how many of them would have gone off at another time since the session before (`_candle_due`).
    The owner decides by it. Numbers only: no member, no ticker. Changes nothing."""
    global _counted_on
    day = datetime.fromtimestamp(now_sec, _ET).date().isoformat()
    if candle_count.on() or _counted_on == day:
        return
    _counted_on = day
    conn = get_connection()
    try:
        rows = [dict(r) for r in conn.execute("SELECT * FROM watchlist_alerts WHERE is_active = 1 AND alert_type = 'trendline'")]
        since = _session_before(now_sec)
        looked_at = [dict(r) for r in conn.execute(
            "SELECT is_active, triggered_at, candle_due FROM watchlist_alerts WHERE candle_due IS NOT NULL "
            "AND (candle_due >= ? OR triggered_at >= ?)", (since, datetime.fromtimestamp(since, timezone.utc).isoformat()))]
    finally:
        conn.close()
    known = [r for r in rows if candle_count.parse(r.get("candle_mark"))]
    moves, past = [], 0
    for r in known:
        old, new = _alert_level_now(r, now_sec, 0), _alert_level_now(r, now_sec, 1)
        if old:
            moves.append(abs(new / old - 1) * 100)
        price = price_data.get(r["sym"])
        past += price is not None and _is_past(r["direction"], price, new) and not _is_past(r["direction"], price, old)
    moves.sort()
    _logger.info("[alert-candles] off: %d sloped alert(s), %d say where their line stands; counted in candles the level "
                 "would move by %.2f%% (middle), %.2f%% (most); %d are past that level now and would wait",
                 len(rows), len(known), moves[len(moves) // 2] if moves else 0, moves[-1] if moves else 0, past)
    went, same, early, late = _candle_fires(looked_at, since)
    _logger.info("[alert-candles] off: since %s ET %d of those went off; counted in candles %d at the same time, %d at another "
                 "time (%d earlier, or have not gone off yet; %d not yet when they went off)",
                 datetime.fromtimestamp(since, _ET).strftime("%m-%d %H:%M"), went, same, early + late, early, late)


def list_user_alerts(user_id: str, active_only: bool = True, *, include_moves: bool = False) -> list[dict]:
    """The member's alerts, newest first. `active_only`: armed ones (an alert past its expiry is not armed, even
    before the next check switches it off). `include_moves`: also the % move alerts, whose `target_price` is a
    percent (see `ALERT_TYPES`); off by default so a reader that takes it as a price never meets one."""
    conn = get_connection()
    try:
        q = "SELECT * FROM watchlist_alerts WHERE user_id = ?"
        params = [user_id]
        if not include_moves:
            q += " AND COALESCE(alert_type, 'price') != ?"
            params.append(PCT_MOVE)
        if active_only:
            q += " AND is_active = 1 AND (expires_at IS NULL OR expires_at > ?)"
            params.append(datetime.now(timezone.utc).isoformat())
        q += " ORDER BY created_at DESC"
        rows, now = [dict(r) for r in conn.execute(q, params).fetchall()], time.time()
        for r in rows:
            if _level_rule(r):
                r["level_now"] = _alert_level_now(r, now)     # (so no page works the candles out a second time)
        return rows
    finally:
        conn.close()


def delete_alert(user_id: str, alert_id: str) -> bool:
    conn = get_connection()
    try:
        result = conn.execute(
            "DELETE FROM watchlist_alerts WHERE id = ? AND user_id = ?", (alert_id, user_id)
        )
        conn.commit()
        return result.rowcount > 0
    finally:
        conn.close()


#: `edit_alert`'s refusals, in the member's words (the router turns each into a 409).
EDIT_REFUSED_OFF = "This alert already went off. Set it again at a new level instead."
EDIT_REFUSED_BOUND = "This alert follows a line on your chart. Move the line to change it."


_UNSET = object()


def edit_alert(user_id: str, alert_id: str, *, target_price: float, direction: str,
               expires_at=_UNSET, repeat: bool | None = None, note=_UNSET, template_id=_UNSET):
    """X1 (2026-12-20): change an ARMED alert's level and side in place -- the chart's alert card
    and the bell edit through here.

    Returns the updated row, None when the member has no such alert, or one of the
    ``EDIT_REFUSED_*`` sentences:

    ⛔ A TRIGGERED ALERT IS NEVER EDITED. It is a record ("NVDA crossed 140 on Tuesday", the same
    rule `resync_bound_alerts` keeps); "set it again" creates a NEW alert. The UPDATE is a
    compare-and-set on ``is_active = 1``, so an alert that fires between the read and the write is
    refused too, never rewritten after the member was told about it.
    ⛔ A BOUND OR SLOPED ALERT IS NEVER EDITED HERE. Its level belongs to its drawing (the chart
    re-pushes it whenever the line moves), so a typed number would be overwritten at the next move.

    Audit #10 (2026-12-22): the phone's alert sheet edits here too. `expires_at` (UTC ISO or None to clear; left
    out = unchanged) and `repeat` (None = unchanged). For a % move alert `target_price` is the percent.
    """
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM watchlist_alerts WHERE id = ? AND user_id = ?",
                           (alert_id, user_id)).fetchone()
        if row is None:
            return None
        row = dict(row)
        # (no separate "is it still armed?" check: the UPDATE below is the one guard for that, race included)
        if row.get("drawing_id") or row.get("alert_type") == "trendline":
            return EDIT_REFUSED_BOUND
        sets, args = ["target_price = ?", "direction = ?"], [float(target_price), direction]
        if expires_at is not _UNSET:
            sets.append("expires_at = ?")
            args.append(expires_at)
        if repeat is not None:
            sets.append("repeat = ?")
            args.append(1 if repeat else 0)
        if note is not _UNSET:
            sets.append("note = ?")
            args.append(note or None)
        if template_id is not _UNSET:
            sets.append("template_id = ?")
            args.append(template_id or None)
        if (float(target_price), direction) != (float(row["target_price"]), row["direction"]):
            sets.append("wait_reset = 0")       # a new level is a new question: it may go off at once
        cur = conn.execute(
            f"UPDATE watchlist_alerts SET {', '.join(sets)} "
            "WHERE id = ? AND user_id = ? AND is_active = 1 AND drawing_id IS NULL",
            (*args, alert_id, user_id),
        )
        conn.commit()
        if cur.rowcount != 1:
            return EDIT_REFUSED_OFF
        return dict(conn.execute("SELECT * FROM watchlist_alerts WHERE id = ?", (alert_id,)).fetchone())
    finally:
        conn.close()


def resync_bound_alerts(user_id: str, drawing_id: str, *, target_price: float,
                        alert_type: str = "trendline", anchors: tuple | None = None,
                        candle_mark: str | None = None) -> int:
    """Re-point every ACTIVE alert bound to `drawing_id` at the line's new geometry.

    ⛔ ACTIVE ROWS ONLY, and that is the whole safety property. A TRIGGERED alert
    is a historical fact — "price crossed this line on Tuesday" — and moving the
    line on Thursday must not rewrite what Tuesday said. Scoping the UPDATE to
    `is_active = 1` is what keeps a bound alert from editing its own past.

    Returns the number of rows re-pointed (0 = nothing bound here, which is a
    normal answer, not an error).
    """
    at1 = ap1 = at2 = ap2 = None
    if alert_type == "trendline" and anchors and len(anchors) == 4:
        at1, ap1, at2, ap2 = anchors
    conn = get_connection()
    try:
        row = conn.execute("SELECT sym FROM watchlist_alerts WHERE user_id = ? AND drawing_id = ? AND is_active = 1 LIMIT 1",
                           (user_id, drawing_id)).fetchone()
        mark = _mark(row["sym"], candle_mark) if row and at1 is not None else None
        # (a moved line is a new question: its next check may set it off, by whichever rule holds now)
        cur = conn.execute(
            "UPDATE watchlist_alerts SET target_price = ?, alert_type = ?, "
            "anchor_t1 = ?, anchor_p1 = ?, anchor_t2 = ?, anchor_p2 = ? "
            "WHERE user_id = ? AND drawing_id = ? AND is_active = 1",
            (target_price, alert_type, at1, ap1, at2, ap2, user_id, drawing_id),
        )
        # (after the ends: the database drops the mark of a line whose ends move, see `auth_db`)
        conn.execute("UPDATE watchlist_alerts SET candle_mark = ?, level_rule = ?, candle_due = NULL "
                     "WHERE user_id = ? AND drawing_id = ? AND is_active = 1",
                     (mark, _level_rule({"alert_type": alert_type, "candle_mark": mark}), user_id, drawing_id))
        conn.commit()
        return cur.rowcount
    finally:
        conn.close()


def mark_bound_alerts(user_id: str, drawing_id: str, candle_mark: str) -> int:
    """Nobody moved the line; a chart that shows it says where it stands there (`candle_count`). Written once, on armed rows
    that do not know it, and nothing else of the row changes: ⛔ never its price or its ends."""
    conn = get_connection()
    try:
        row = conn.execute("SELECT sym FROM watchlist_alerts WHERE user_id = ? AND drawing_id = ? AND is_active = 1 LIMIT 1",
                           (user_id, drawing_id)).fetchone()
        mark = _mark(row["sym"], candle_mark) if row else None
        if mark is None:
            return 0
        cur = conn.execute(
            "UPDATE watchlist_alerts SET candle_mark = ? WHERE user_id = ? AND drawing_id = ? "
            "AND is_active = 1 AND alert_type = 'trendline' AND candle_mark IS NULL",
            (mark, user_id, drawing_id),
        )
        conn.commit()
        return cur.rowcount
    finally:
        conn.close()


def delete_bound_alerts(user_id: str, drawing_id: str) -> int:
    """Drop every ACTIVE alert bound to a drawing that no longer exists.

    ⛔ AGAIN ACTIVE-ONLY. An alert that already fired is a record of something
    that happened; deleting the drawing afterwards must not erase the evidence
    from the bell or the Alerts widget. Only the still-armed rows go.
    """
    conn = get_connection()
    try:
        cur = conn.execute(
            "DELETE FROM watchlist_alerts WHERE user_id = ? AND drawing_id = ? AND is_active = 1",
            (user_id, drawing_id),
        )
        conn.commit()
        return cur.rowcount
    finally:
        conn.close()


def _trigger_alert(alert_id: str) -> dict | None:
    conn = get_connection()
    try:
        now = datetime.now(timezone.utc).isoformat()
        # Compare-and-set: only the checker that flips is_active 1 -> 0 owns the
        # fire. /api/live-prices (run_alert_check) and the scheduled
        # price_alert_evaluator can both have read the row as armed; the loser
        # gets rowcount 0 and delivers nothing.
        cur = conn.execute(
            "UPDATE watchlist_alerts SET is_active = 0, triggered_at = ? "
            "WHERE id = ? AND is_active = 1",
            (now, alert_id),
        )
        if cur.rowcount != 1:
            conn.commit()
            return None
        row = conn.execute("SELECT * FROM watchlist_alerts WHERE id = ?", (alert_id,)).fetchone()
        row = dict(row) if row else None
        if row and row.get("repeat"):
            # "EVERY TIME": a NEW armed row for the next crossing, in the same transaction as the fire. ⛔ Never
            # `SET is_active = 1` on the fired row: it is the record of this crossing, and the S7 fire key is per row
            # (`test_nothing_re_arms_a_watchlist_alert_row`). The new row waits for the price to come back across
            # the level (`wait_reset`), so it does not go off again on the next tick.
            nxt = str(uuid.uuid4())[:12]
            conn.execute(
                "INSERT INTO watchlist_alerts (id, user_id, sym, target_price, direction, is_active, created_at, "
                "alert_type, anchor_t1, anchor_p1, anchor_t2, anchor_p2, drawing_id, expires_at, repeat, wait_reset, "
                "note, template_id, paused, candle_mark, level_rule) "
                "VALUES (?,?,?,?,?,1,?,?,?,?,?,?,?,?,1,1,?,?,0,?,?)",
                (nxt, row["user_id"], row["sym"], row["target_price"], row["direction"], now,
                 row.get("alert_type") or "price", row.get("anchor_t1"), row.get("anchor_p1"),
                 row.get("anchor_t2"), row.get("anchor_p2"), row.get("drawing_id"), row.get("expires_at"),
                 row.get("note"), row.get("template_id"), row.get("candle_mark"), row.get("level_rule")),
            )
            row["next_id"] = nxt
        conn.commit()
        return row
    finally:
        conn.close()


def set_paused(user_id: str, alert_id: str, paused: bool):
    """Alerts v2 (2026-12-28): pause or resume one of the member's WAITING alerts. A paused alert is kept as it is
    (level, options, expiry) and is simply not checked (`check_alerts_against_prices` and the S7 projection skip
    `paused = 1`); its expiry still runs. Resuming does not go off for a crossing that happened while paused unless
    the price is still past the level at the next check -- the same question the alert always asks.

    Returns the updated row, None when the member has no such alert, or ``EDIT_REFUSED_OFF`` when it already went off
    (a record is never paused)."""
    conn = get_connection()
    try:
        cur = conn.execute(
            "UPDATE watchlist_alerts SET paused = ? WHERE id = ? AND user_id = ? AND is_active = 1",
            (1 if paused else 0, alert_id, user_id))
        conn.commit()
        if cur.rowcount != 1:
            exists = conn.execute("SELECT 1 FROM watchlist_alerts WHERE id = ? AND user_id = ?",
                                  (alert_id, user_id)).fetchone()
            return EDIT_REFUSED_OFF if exists else None
        return dict(conn.execute("SELECT * FROM watchlist_alerts WHERE id = ?", (alert_id,)).fetchone())
    finally:
        conn.close()


#: The bell row type of an expiry notice (Lane R1, 2026-12-22). Its own type, never `price_alert`: it is not a fire,
#: and every reader that counts or acts on fires keys on that type.
EXPIRED_TYPE = "price_alert_expired"


def expire_due(now_iso: str | None = None, *, notify: bool = True) -> int:
    """Switch off every armed alert whose expiry has passed, unfired (`triggered_at` stays NULL: it never went off).
    Returns how many. Run at the start of each check so an expired alert can never fire.

    Lane R1 (2026-12-22): the member is TOLD, quietly: one bell row per alert, "Alert expired: NVDA above 189.00"
    (`expiry_notice`). No push, no email, no Discord, and the bell neither chimes nor toasts it (`data.quiet`,
    components/AlertBell.jsx). ⛔ EXACTLY ONCE: /api/live-prices and price_alert_evaluator both run this, so each row
    is switched off by its own compare-and-set on `is_active = 1`, and only the checker whose UPDATE flipped the row
    writes its notice. A notice that fails is logged and never stops the sweep (the alert is off either way)."""
    now_iso = now_iso or datetime.now(timezone.utc).isoformat()
    conn = get_connection()
    gone: list[dict] = []
    try:
        due = conn.execute(
            "SELECT * FROM watchlist_alerts "
            "WHERE is_active = 1 AND expires_at IS NOT NULL AND expires_at <= ?", (now_iso,)).fetchall()
        for row in due:
            cur = conn.execute("UPDATE watchlist_alerts SET is_active = 0 WHERE id = ? AND is_active = 1",
                               (row["id"],))
            if cur.rowcount == 1:
                gone.append(dict(row))
        conn.commit()
    finally:
        conn.close()
    if notify:
        for alert in gone:
            try:
                expiry_notice(alert)
            except Exception as e:  # noqa: BLE001 - the notice is a courtesy; the alert is already off
                _logger.warning("alert expiry notice failed (%s: %s)", type(e).__name__, e)
    return len(gone)


def expiry_text(alert: dict) -> str:
    """"NVDA above 189.00" / "NVDA up 5% on the day": what the alert was watching, in the bell's words."""
    sym = str(alert.get("sym") or "").upper()
    side = "above" if alert.get("direction") == "above" else "below"
    try:
        level = float(alert.get("target_price"))
    except (TypeError, ValueError):
        return sym
    if alert.get("alert_type") == PCT_MOVE:
        pct = f"{level:g}"
        return f"{sym} {'up' if side == 'above' else 'down'} {pct}% on the day"
    return f"{sym} {side} {price_text(sym, level).lstrip('$')}"


def expiry_notice(alert: dict) -> dict:
    """The one bell row that says an alert expired before it went off. In-app only (`add_alert` with the member's
    id: their bell and its durable copy, never Discord); no push and no email are sent from here. It opens the
    alert's own card on its chart (`/charts?sym=..&alert=<id>`), where Renew sets it again."""
    sym = str(alert.get("sym") or "").upper()
    url = view_urls.chart_url(sym, alert_id=alert.get("id")) or f"/research/{sym}"
    return add_alert(
        EXPIRED_TYPE,
        f"Alert expired: {expiry_text(alert)}",
        "It ended before it went off. Renew it from your alerts.",
        severity="info",
        data={"symbol": sym, "research_url": url, "alert_id": alert.get("id"), "quiet": True},
        user_id=alert["user_id"],
    )


def _clear_wait(alert_id: str) -> None:
    conn = get_connection()
    try:
        conn.execute("UPDATE watchlist_alerts SET wait_reset = 0 WHERE id = ? AND is_active = 1", (alert_id,))
        conn.commit()
    finally:
        conn.close()


def _get_user_email(user_id: str) -> str | None:
    conn = get_connection()
    try:
        row = conn.execute("SELECT email FROM users WHERE id = ?", (user_id,)).fetchone()
        return row["email"] if row else None
    finally:
        conn.close()


def price_text(sym: str, v: float) -> str:
    """`$412.05`; a ratio has no currency and moves in its fourth decimal (`0.9312`)."""
    from api.services import ratio_symbol
    if ratio_symbol.is_ratio(sym):
        return f"{v:.4f}" if abs(v) < 100 else f"{v:.2f}"
    from api.services import crypto_rows
    if crypto_rows.pair_shaped(sym):
        return f"${crypto_rows.price_text(v)}"         # (a coin worth 0.0000036 read "$0.00")
    return f"${v:.2f}"


def prev_close_of(info) -> float | None:
    """The close of the session before, off one price row: a stock's `prev_close`, a breadth value less its change."""
    if not isinstance(info, dict):
        return None
    try:
        if info.get("breadth"):
            return float(info["price"]) - float(info["change"])
        v = float(info.get("prev_close") or 0)
        return v if v > 0 else None
    except (KeyError, TypeError, ValueError):
        return None


_DAY_SEC = 86400.0


def _crossed_earlier(alert: dict, prev_close, now_sec: float) -> bool:
    """Was the level already behind the price at the close of the session BEFORE this one, for an alert set before today?

    ⚰️ (2026-12-12) While nobody's page polls a symbol and the scheduled check is off, a crossing goes unseen. The first check
    that does look (the day `PRICE_ALERT_EVALUATOR_ENABLED` is switched on, or a member opening a page after a week) read every
    one as "crossed above" NOW, one message each. A crossing of today, seen late today, is still today's: told as one.
    An alert set today past its own level fires as it always has. Anything unreadable: not earlier."""
    if prev_close is None or alert.get("alert_type") == PCT_MOVE:
        return False                                # (a day's move is measured from that close: never "earlier")
    from api.services import crypto_rows
    coin = crypto_rows.round_the_clock(alert.get("sym"))
    if coin and alert.get("repeat"):
        return False                                # (it went off, waited and was set again: this crossing is a new one)
    try:
        from zoneinfo import ZoneInfo
        # a coin's day ends at 00:00 UTC, and `prev_close` is its price then: judged on New York's day, an alert set at
        # 9 PM ET that goes off after midnight ET would be called "earlier" for a close from before it existed
        et = timezone.utc if coin else ZoneInfo("America/New_York")
        made = datetime.fromisoformat(str(alert.get("created_at")))
        if made.tzinfo is None:
            made = made.replace(tzinfo=timezone.utc)
        if made.astimezone(et).date() >= datetime.fromtimestamp(now_sec, et).date():
            return False
    except (TypeError, ValueError):
        return False
    level = _alert_level_now(alert, now_sec - _DAY_SEC)          # (a sloped line stood elsewhere a day ago)
    return prev_close >= level if alert["direction"] == "above" else prev_close <= level


def check_alerts_against_prices(price_data: dict,
                                reports: list | None = None,
                                prev_closes: dict | None = None) -> list[dict]:
    """Check all active alerts against current prices. Returns triggered alerts.

    ⭐ ``reports`` IS AN OUT-LIST, and it exists because "triggered" and
    "delivered" are different facts. The returned list says the price crossed —
    which is true whether or not a single channel landed. Handed a list, this
    appends one `_delivery_report` per fire so the caller can say which members
    were actually told; handed nothing, it behaves exactly as before.

    ⛔ NOT ON THE RETURNED ALERT DICTS. Those rows are the `watchlist_alerts`
    records; a delivery-status key on them would be a second authority over the
    same fact, in the artifact rather than beside it. Same shape as
    `add_alert`'s `channels` out-dict, for the same reason.

    ``prev_closes`` ({sym: the close of the session before}) lets a level that was passed in an EARLIER session say so: those
    are gathered into ONE notice per member (`_deliver_earlier`), never a burst of "just crossed". Absent: as before.
    """
    try:
        expire_due()
    except Exception as e:  # noqa: BLE001 - an expiry sweep that fails must not stop the check
        _logger.warning("alert expiry sweep failed (%s: %s)", type(e).__name__, e)
    conn = get_connection()
    try:
        active = conn.execute(
            "SELECT * FROM watchlist_alerts WHERE is_active = 1 AND COALESCE(paused, 0) = 0 "
            "AND (expires_at IS NULL OR expires_at > ?)", (datetime.now(timezone.utc).isoformat(),)
        ).fetchall()
    finally:
        conn.close()

    now_sec = time.time()
    triggered = []
    earlier: dict[str, list] = {}                    # member -> [(alert, price now, level)]
    jumps: list[float] = []                          # how far a level moved because the RULE changed, in percent
    rebased = 0
    notes: list[tuple] = []                          # (switch off) what the count in candles would have done
    counting = not candle_count.on()
    # TERM-048: read ONCE per cycle so every fire in one cycle takes the same
    # route. Off (the default) never imports the S7 bridge at all.
    via_s7 = _s7_route_enabled()
    for row in active:
        alert = dict(row)
        sym = alert["sym"]
        if sym not in price_data:
            continue
        current_price = price_data[sym]
        # For a trendline alert the level moves over time; interpolate it at "now". A % move alert's level is
        # the session before's close moved by its percent; without that close it cannot be checked this time.
        if alert.get("alert_type") == PCT_MOVE:
            target = _move_level(alert, (prev_closes or {}).get(sym))
            if target is None:
                continue
        else:
            target = _alert_level_now(alert, now_sec)
        direction = alert["direction"]
        if counting and alert.get("alert_type") == "trendline" and candle_count.parse(alert.get("candle_mark")):
            try:
                due = _candle_due(alert, current_price, now_sec)
                if due != alert.get("candle_due"):
                    notes.append((due, alert["id"], alert["candle_mark"]))
            except Exception as e:  # noqa: BLE001 - a count never costs the check
                _logger.warning("[alert-candles] note failed: %s", type(e).__name__)
        # ⛔ A CHANGED RULE NEVER SETS AN ALERT OFF (2026-12-29). The switch, or a page naming the line's chart, moves the
        # level of every such alert at once: one that is past its level only because of that waits, like an "every
        # time" alert, until the price has been back on the other side.
        rule, was = _level_rule(alert), int(alert.get("level_rule") or 0)
        if rule != was:
            before = _alert_level_now(alert, now_sec, was)
            try:
                wait = _is_past(direction, current_price, target) and not _is_past(direction, current_price, before)
                jumps.append(abs(target / before - 1) * 100)
            except (TypeError, ZeroDivisionError):
                wait = False
            _set_level_rule(alert["id"], rule, wait)
            if wait:
                rebased += 1
                continue
        if alert.get("wait_reset"):
            # An "every time" alert that just went off: armed again only once the price is back across the level.
            try:
                back = _is_back(direction, current_price, target)
            except TypeError:
                back = False
            if back:
                _clear_wait(alert["id"])
            continue

        fire = False
        if direction == "above" and current_price >= target:
            fire = True
        elif direction == "below" and current_price <= target:
            fire = True

        if fire:
            triggered_alert = _trigger_alert(alert["id"])
            if triggered_alert:
                if _crossed_earlier(alert, (prev_closes or {}).get(sym), now_sec):
                    triggered.append(triggered_alert)
                    earlier.setdefault(str(alert["user_id"]), []).append((triggered_alert, current_price, target))
                    continue
                if via_s7:
                    report = _deliver_via_s7(triggered_alert, current_price,
                                             target, now_sec,
                                             prev_close=(prev_closes or {}).get(sym))
                    if report is None:
                        # S7 says this crossing is already owned (a second
                        # checker saw the row armed before either deactivated
                        # it). Deliver nothing, report nothing.
                        continue
                    triggered.append(triggered_alert)
                else:
                    triggered.append(triggered_alert)
                    report = _deliver_alert(triggered_alert, current_price,
                                            prev_close=(prev_closes or {}).get(sym))
                if reports is not None:
                    reports.append(report)

    if notes:
        try:
            _note_candle_due(notes)
        except Exception as e:  # noqa: BLE001 - (as above; the next check writes it)
            _logger.warning("[alert-candles] note failed: %s", type(e).__name__)
    if jumps:                                        # (numbers only: no member, no ticker)
        jumps.sort()
        _logger.info("[alert-candles] the rule changed for %d alert(s): level moved by %.2f%% (middle), %.2f%% (most); "
                     "%d would have gone off and wait instead", len(jumps), jumps[len(jumps) // 2], jumps[-1], rebased)

    for user_id, items in earlier.items():
        try:
            report = _deliver_earlier(user_id, items, now_sec, via_s7)
        except Exception as e:  # noqa: BLE001 - one member's notice never costs the next member theirs
            _logger.warning("earlier-crossing notice failed (%s: %s)", type(e).__name__, e)
            report = _delivery_report(True, {CHANNEL_IN_APP: CHANNEL_FAILED}, {CHANNEL_IN_APP: f"{type(e).__name__}: {e}"})
        if reports is not None and report is not None:
            reports.append(report)

    return triggered


def _earlier_line(alert: dict, price: float, level: float) -> str:
    from api.services import crypto_rows
    when = "when the day began at 00:00 UTC" if crypto_rows.round_the_clock(alert["sym"]) else "at the last close"
    return (f"{alert['sym']} was already {'above' if alert['direction'] == 'above' else 'below'} your {price_text(alert['sym'], level)} level "
            f"{when} (now {price_text(alert['sym'], price)})")


def _deliver_earlier(user_id: str, items: list, now_sec: float, via_s7: bool) -> dict | None:
    """ONE notice for every level of this member's that was passed in an earlier session, with today's prices. The alerts are
    already off (`_trigger_alert`), exactly as one that fires. Same channels and the same S7 receipts as a single fire."""
    opened: list = []
    rule = None
    if via_s7:
        from api.services.alert_taxonomy import watchlist_price_alerts as _wpa
        mine = []
        for alert, price, level in items:
            try:
                fire_id = _wpa.open_fire(alert, price, level, now_sec)
            except Exception as e:  # noqa: BLE001 - told without a receipt rather than not told (as `_deliver_via_s7`)
                _logger.warning("S7 receipt unavailable for price alert %s (%s: %s)", alert.get("id"), type(e).__name__, e)
                mine.append((alert, price, level))
                continue
            if fire_id is not None:
                opened.append(fire_id)
                mine.append((alert, price, level))
        items = mine
        if not items:
            return None
        rule = _routing_rule_for(user_id)
    if rule is not None and rule.suspended:
        report = {"claimed": True, "channels": {"routing": "suspended"}, "channels_ok": 0, "channels_failed": 0,
                  "errors": {}, "suspended": True}
    else:
        n = len(items)
        lines = [_earlier_line(*i) for i in items]
        first = items[0][0]
        title = (f"Alert: {first['sym']} passed your level earlier" if n == 1
                 else f"{n} price alerts passed their levels earlier")
        data = {"crossed_earlier": True, "symbols": [a["sym"] for a, _p, _l in items]}
        if n == 1:
            data.update({"symbol": first["sym"], "target_price": first["target_price"], "current_price": items[0][1],
                         "direction": first["direction"],
                         # D3: the click-through opens the chart on this alert (view_urls.py)
                         "research_url": _price_alert_url(first)})
        report = _deliver_notice(
            user_id, title, "; ".join(lines) + (". This alert is now off." if n == 1 else ". These alerts are now off."),
            data, lines, None if rule is None else rule.channels_allowed(), tag=f"price-earlier-{first.get('id')}")
    for fire_id in opened:
        try:
            _wpa.close_fire(fire_id, report)
        except Exception as e:  # noqa: BLE001
            _logger.warning("S7 receipt %s: could not record delivery channels (%s: %s)", fire_id, type(e).__name__, e)
    return report


def _deliver_notice(user_id: str, title: str, message: str, data: dict, lines: list, channels_allowed, *, tag: str) -> dict:
    """Bell, email and push for one notice, reported per channel in `_deliver_alert`'s own words."""
    from html import escape
    channels: dict[str, str] = {}
    errors: dict[str, str] = {}
    raised = False
    bell = None
    try:
        bell = add_alert("price_alert", title, message, severity="warning", data=data, user_id=user_id,
                         channels=channels)
    except Exception as e:  # noqa: BLE001
        raised = True
        _logger.warning("AlertBell delivery failed: %s", e)
        errors[CHANNEL_IN_APP] = f"{type(e).__name__}: {e}"
    channels.setdefault(CHANNEL_IN_APP, CHANNEL_FAILED if raised else CHANNEL_OK)
    channels.setdefault(CHANNEL_DISCORD, CHANNEL_SKIPPED)
    try:
        allowed = channels_allowed is None or "email" in channels_allowed
        email = _get_user_email(user_id) if allowed else None
        if not email:
            channels[CHANNEL_EMAIL] = CHANNEL_SKIPPED
        else:
            rows = "".join(f'<p style="color:#e8e0d0;font-size:14px;margin:0 0 8px;">{escape(x)}</p>' for x in lines)
            ok = send_email(email, f"UCT Alert: {title}", _wrap_html(
                f'<h2 style="color:#c9a84c;font-size:16px;margin:0 0 16px;">{escape(title)}</h2>{rows}'
                '<p style="color:#6b6a60;font-size:12px;margin:0;">Alerts listed here are now off. Set new ones from a '
                'chart.</p>'))
            channels[CHANNEL_EMAIL] = CHANNEL_OK if ok else CHANNEL_FAILED
            if not ok:
                errors[CHANNEL_EMAIL] = "send_email reported failure (see email log)"
    except Exception as e:  # noqa: BLE001
        _logger.warning("Email delivery failed: %s", e)
        channels[CHANNEL_EMAIL] = CHANNEL_FAILED
        errors[CHANNEL_EMAIL] = f"{type(e).__name__}: {e}"
    if channels_allowed is None or "push" in channels_allowed:
        # Buttons (uct-ios lane N) only for ONE name: a multi-name notice has no single chart to open.
        extra = {}
        if data.get("symbol"):
            actions = _alert_actions(source="price_alert", alert=bell, sym=data.get("symbol"),
                                     chart=data.get("research_url"))
            if actions:
                extra["actions"] = actions
        _push_channel(user_id, title, message, data.get("research_url") or "/charts", tag=tag,
                      category="price_alerts", **extra)
    return _delivery_report(True, channels, errors)


def _s7_route_enabled() -> bool:
    """TERM-048's flag, read through the bridge that owns it (one authority).

    ⛔ Fails to the CURRENT behaviour: if the bridge cannot even be imported,
    the answer is "off" and members are told exactly as before."""
    try:
        from api.services.alert_taxonomy import watchlist_price_alerts as _wpa
        return _wpa.enabled()
    except Exception as e:
        _logger.warning("TERM-048 flag unreadable (%s: %s) -- legacy delivery",
                        type(e).__name__, e)
        return False


def _deliver_via_s7(alert: dict, current_price: float, level: float,
                    now_sec: float, *, prev_close=None) -> dict | None:
    """TERM-048 (dark): the same fire, routed through S7's receipt and lease.

    Record the fire in `alert_fires` and claim its lease BEFORE any channel
    runs; tell the member with the UNCHANGED `_deliver_alert` (same bell entry,
    same email); stamp the channel outcome on the receipt.

    Returns None when S7 reports the crossing is already recorded or claimed --
    a duplicate, so NOTHING is delivered.

    ⛔ If the receipt store itself fails, the member is STILL told, once, on the
    legacy path: the row is already deactivated and this lane has no retry, so
    refusing to deliver would turn a store outage into a silently missed alert.
    Only a positive "somebody else owns it" answer suppresses delivery.
    """
    from api.services.alert_taxonomy import watchlist_price_alerts as _wpa
    try:
        fire_id = _wpa.open_fire(alert, current_price, level, now_sec)
    except Exception as e:
        _logger.warning(
            "S7 receipt unavailable for price alert %s (%s: %s) -- delivered on "
            "the legacy path with NO alert_fires receipt",
            alert.get("id"), type(e).__name__, e)
        return _deliver_alert(alert, current_price, prev_close=prev_close)
    if fire_id is None:
        _logger.info("price alert %s: S7 fire already recorded/claimed -- "
                     "not delivered again", alert.get("id"))
        return None
    # FT-036: the member's one routing rule, applied on THIS bridge too (it has
    # its own fan-out, so `alert_taxonomy.delivery.deliver` never sees it).
    # None while ALERT_ROUTING_RULE_ENABLED is off -> byte-identical to before.
    rule = _routing_rule_for(alert.get("user_id"))
    if rule is not None and rule.suspended:
        # ⛔ Suspended: the fire is RECORDED in alert_fires (above), its lease is
        # held, and its outcome says why nothing went out. The row stays where
        # it is -- suspend never deletes.
        report = {"claimed": True, "channels": {"routing": "suspended"},
                  "channels_ok": 0, "channels_failed": 0, "errors": {},
                  "suspended": True}
        try:
            _wpa.close_fire(fire_id, report)
        except Exception as e:
            _logger.warning("S7 receipt %s: could not record the suspended outcome (%s: %s)",
                            fire_id, type(e).__name__, e)
        return report
    report = _deliver_alert(alert, current_price, prev_close=prev_close,
                            **({"channels_allowed": rule.channels_allowed()}
                               if rule is not None else {}))
    try:
        _wpa.close_fire(fire_id, report)
    except Exception as e:
        _logger.warning("S7 receipt %s: could not record delivery channels (%s: %s)",
                        fire_id, type(e).__name__, e)
    return report


def _routing_rule_for(user_id):
    """FT-036's effective rule for this member, or None (dark, or unreadable --
    a routing lookup that fails must never cost the member the alert)."""
    try:
        from api.services.alert_taxonomy import routing_rule as _routing
        return _routing.effective(user_id)
    except Exception as e:  # noqa: BLE001
        _logger.warning("FT-036 routing rule unreadable (%s: %s) -- unrouted delivery",
                        type(e).__name__, e)
        return None


def _deliver_alert(alert: dict, current_price: float, *,
                   channels_allowed: frozenset | set | None = None, prev_close=None) -> dict:
    """Multi-channel delivery: AlertBell + Email + Discord. **Reports per channel.**

    🔴 THE OTHER LANE OF THE SAME DEFECT `deliver_alert_payload` CLOSED IN
    `c5e1bb2c`, left deliberately then and closed now. Every channel was wrapped
    in its own `try/except` and this returned ``None`` whether all three landed
    or all three raised, so a member whose email bounced and whose webhook 403'd
    was byte-indistinguishable from one told on every channel. The alert is
    deactivated BEFORE delivery (`_trigger_alert`), so the silence was terminal:
    there is no second attempt in this lane and nothing anywhere said a member
    missed the alert they had asked for.

    ⛔ THE DEDUP ORDER IS UNTOUCHED. This lane fires once because `_trigger_alert`
    deactivates the row before any channel runs, so the next poll cycle no longer
    selects it. Since desktop Task 7 that deactivation is also a COMPARE-AND-SET
    (`WHERE is_active = 1`, loser gets None): when `/api/live-prices` and the
    scheduled `price_alert_evaluator` both read the row as armed, only one of them
    delivers. (It was an unconditional UPDATE before, so both did.) That ordering is deliberate —
    an alert that fired must never re-fire because a channel was slow — and
    nothing below moves it. ⚠️ It also means a failed delivery is NOT retried,
    which is exactly why the report has to exist: the failure is permanent and
    must at least be visible.

    ⭐ THREE STATES, AND PARTIAL SUCCESS IS REPRESENTABLE — the same vocabulary
    `alerts.py` owns (`ok` / `failed` / `skipped`). A member with no address on
    file is SKIPPED, not failed: read as a failure it sends somebody hunting a
    Resend outage that does not exist. The counts are DERIVED from the channel
    map by `_delivery_report`; there is no counter beside it to drift.

    :returns: ``{"claimed", "channels", "channels_ok", "channels_failed",
        "errors"}``. ``claimed`` is always True — reaching this function IS the
        claim in this lane, because the row was already deactivated.
    """
    sym = alert["sym"]
    direction = alert["direction"]
    target = alert["target_price"]
    is_move = alert.get("alert_type") == PCT_MOVE
    if is_move:
        what = f"{'up' if direction == 'above' else 'down'} {target:g}% on the day"
        msg = f"{sym} is {what} (now {price_text(sym, current_price)})"
        subject = f"UCT Alert: {sym} {what}"
    else:
        what = f"{'crossed above' if direction == 'above' else 'dropped below'} {price_text(sym, target)}"
        msg = f"{sym} {what} (now {price_text(sym, current_price)})"
        subject = f"UCT Alert: {sym} hit {price_text(sym, target)}"
    # Alerts v2 (2026-12-28): the member's own note rides with every channel ("breakout level from the base").
    note = (alert.get("note") or "").strip()
    if note:
        msg = f"{msg} · {note}"
    after = ("This alert stays on: it will tell you the next time too." if alert.get("repeat")
             else "This alert is now off. Open it on the chart to set it again.")

    channels: dict[str, str] = {}
    errors: dict[str, str] = {}

    # 1. AlertBell (in-app) — PRIVATE to the member who set the alert.
    # `user_id` is what keeps this out of the broadcast feed every other member
    # reads. Without it a price alert is visible to the whole membership.
    #
    # ⭐ …and 3. Discord, which `add_alert` fires itself and therefore reports on
    # itself (see the note at the foot of this function). `channels` is its
    # out-dict; this layer never restates what that function said.
    in_app_raised = False
    bell = None
    try:
        bell = add_alert(
            "price_alert",
            f"Alert: {sym} {price_text(sym, current_price)}",
            msg,
            severity="warning",
            data={
                "symbol": sym, "target_price": target, "current_price": current_price,
                "direction": direction,
                **({"alert_type": PCT_MOVE, "move_pct": target} if is_move else {}),
                # Alerts v2: the center alert shows the note and plays the alert's template sound on every device.
                **({"note": note} if note else {}),
                **({"template_id": alert["template_id"]} if alert.get("template_id") else {}),
                # ⭐ D3 (owner, 2026-12-20): the click-through opens the CHART with this
                # alert's line highlighted and the alert editable there
                # (`/charts?sym=SYM&alert=<id>`, view_urls.py), never /research/SYM.
                # The key keeps its name: it is every reader's click-through key.
                "research_url": _price_alert_url(alert),
            },
            user_id=alert["user_id"],
            channels=channels,
        )
    except Exception as e:
        in_app_raised = True
        _logger.warning("AlertBell delivery failed: %s", e)
        errors[CHANNEL_IN_APP] = f"{type(e).__name__}: {e}"
    # ⚠️ `setdefault`, NEVER AN ASSIGNMENT — `add_alert` is the authority on the
    # two channels it owns. 🔴 And the in-app default is keyed on whether it
    # RAISED, not on whether it reported: a silent-but-successful call defaulted
    # to `failed` is a false negative, and this repo has already measured that
    # one turning a quiet alert into three deliveries in the indicator lane.
    channels.setdefault(CHANNEL_IN_APP,
                        CHANNEL_FAILED if in_app_raised else CHANNEL_OK)
    channels.setdefault(CHANNEL_DISCORD, CHANNEL_SKIPPED)

    # 2. Email
    try:
        email = _get_user_email(alert["user_id"])
        if channels_allowed is not None and "email" not in channels_allowed:
            # FT-036: the member's routing rule turned email off. Skipped, not failed.
            channels[CHANNEL_EMAIL] = CHANNEL_SKIPPED
            email = None
        elif not email:
            # No address on file. Nothing was attempted and nothing failed.
            channels[CHANNEL_EMAIL] = CHANNEL_SKIPPED
        if email:
            html = _wrap_html(f"""
                <h2 style="color:#c9a84c;font-size:16px;margin:0 0 16px;">Price Alert Triggered</h2>
                <p style="color:#e8e0d0;font-size:14px;margin:0 0 8px;">
                    <strong>{sym}</strong> {what}
                </p>
                <p style="color:#e8e0d0;font-size:14px;margin:0 0 16px;">
                    Current price: <strong>{price_text(sym, current_price)}</strong>
                </p>
                {_email_chart_button(_price_alert_url(alert))}
                <p style="color:#6b6a60;font-size:12px;margin:0;">
                    {after}
                </p>
            """)
            # ⭐ `send_email` HAS RETURNED A BOOL SINCE IT WAS WRITTEN, and this
            # call site threw it away. Resend unconfigured, a 10s timeout and a
            # 429 all return False there and all read as a sent email here — the
            # production failure mode is a False RETURN, not a raise.
            ok = send_email(email, subject, html)
            channels[CHANNEL_EMAIL] = CHANNEL_OK if ok else CHANNEL_FAILED
            if not ok:
                errors[CHANNEL_EMAIL] = "send_email reported failure (see email log)"
    except Exception as e:
        _logger.warning("Email delivery failed: %s", e)
        channels[CHANNEL_EMAIL] = CHANNEL_FAILED
        errors[CHANNEL_EMAIL] = f"{type(e).__name__}: {e}"

    # 3. Discord — DECIDED BY `add_alert` in step 1, WHICH IS ALSO WHERE
    #    ITS OUTCOME COMES FROM (`channels["discord"]`, filled by that function).
    #
    # ⚰️ TERM-011 step 7 (rows 4/5), 2026-09-27: this call always carries a real
    # `user_id` (the alert's owner), so `add_alert` now retires the Discord leg
    # outright and step 1 reports `skipped` unconditionally, whatever severity
    # is passed — the double-post history below is why an explicit re-add is
    # refused; it is no longer even possible to reach the admin channel here.
    #
    # ⛔ DO NOT RE-ADD AN EXPLICIT `_fire_discord` HERE. `add_alert` USED TO post
    # to the webhook itself for severity warning/critical, and step 1 passes
    # severity="warning" — so the explicit second call that used to sit here put
    # every single triggered alert into the admin channel TWICE (verified on
    # production 2026-08-06). `add_alert` is the single owner of the webhook;
    # `tests/test_alerts_privacy.py` counts real `requests.post` calls and fails
    # on anything but zero for this lane.
    #
    # ⛔ AND DO NOT "FIX" THE REPORTING BY POSTING ONE HERE TO SEE THE RESULT.
    # A private alert has no Discord leg any more — this room is for something
    # an operator or the whole audience should see, not one member's alert.

    # 4. Web Push (BRK-04, dark) — last, off-thread, never raises.
    if channels_allowed is not None and "push" not in channels_allowed:
        return _delivery_report(True, channels, errors)
    # Buttons on the phone's notification (uct-ios lane N): View chart + Dismiss. No Snooze: this alert
    # switched itself off when it fired, so there is nothing left to silence.
    actions = _alert_actions(source="price_alert", alert=bell, sym=sym, chart=_price_alert_url(alert))
    extra = {"actions": actions} if actions else {}
    # The phone's words (uct-ios lane RN), the brokers' shape: "NVDA crossed above 189.00" over
    # "Now 189.20 · +2.31% today · 10:42 AM ET". The bell row and the email keep theirs.
    push_title, push_body = _push_words(alert, current_price, prev_close, fallback=(
        f"Alert: {sym} {price_text(sym, current_price)}", msg))
    _push_channel(alert["user_id"], push_title, push_body,
                  _price_alert_url(alert), tag=f"price-{alert.get('id')}", category="price_alerts", **extra)
    return _delivery_report(True, channels, errors)


def _push_words(alert: dict, current_price: float, prev_close, *, fallback: tuple) -> tuple:
    """A price alert's push title and body (`push_media.price_alert_text`), or `fallback` if they cannot be made."""
    try:
        from api.services import push_media
        return push_media.price_alert_text(
            str(alert["sym"]), direction=alert["direction"], level=float(alert["target_price"]),
            price=float(current_price), prev_close=prev_close, is_move=alert.get("alert_type") == PCT_MOVE)
    except Exception as e:  # noqa: BLE001 -- the old words are still the alert
        _logger.warning("push words unavailable (%s)", type(e).__name__)
        return fallback


#: The last line of an alert email: where the member turns that alert off. Most alerts are set
#: from a chart, so that is the default. An alert that is switched on somewhere else names that
#: place instead (the RS screens' daily "joined and left" message is a switch on the screen
#: itself, `screener/rs_screen_alerts.py`); sending its reader to the chart toolbar would send
#: them to a place that does not hold the switch.
EMAIL_FOOTER_DEFAULT = "Manage your alerts from the chart toolbar."
EMAIL_FOOTERS = {
    "rs_screen_alert": ("To stop this message, open the screen in the Screener and switch off "
                        '"Tell me what joins and leaves".'),
    "transcript_keyword": ("To stop this message, remove the word from your earnings call alerts: "
                           "search it in the UCT Terminal with TSRC, or open a company's earnings "
                           "call transcript and use SEARCH ALL TRANSCRIPTS."),
    # The Terminal list alerts (`list_alerts.py`): one switch per list, drawn on the list
    # itself (H52, CONFL, ACCUM) and again in Settings, Notifications.
    "list_alert": ("To stop this message, open the list in the UCT Terminal (H52, CONFL or "
                   'ACCUM) and switch off "Alert me when a stock I follow appears here", or '
                   "open Settings, Notifications, List alerts."),
    "news_match": ("To stop this message, open the news wire in the UCT Terminal (UNEWS), press "
                   '"My news alerts" and remove the alert.'),
}


def email_footer(source) -> str:
    """The email's last line for one alert source (the default for any other)."""
    return EMAIL_FOOTERS.get(str(source or ""), EMAIL_FOOTER_DEFAULT)


def deliver_alert_payload(
    user_id: str,
    sym: str,
    title: str,
    message: str,
    source: str = "indicator_alert",
    extra_data: dict | None = None,
    severity: str = "warning",
    *,
    channels_allowed: frozenset | set | None = None,
    outside_message: str | None = None,
) -> dict:
    """Public delivery hook reusable by other alert systems (e.g. indicator alerts).

    `channels_allowed` (FT-036, keyword-only, default None = every channel,
    i.e. exactly the behaviour every existing caller already gets) lets a
    member's routing rule turn OFF the email and push legs. The in-app write
    is never optional here: it is the member's own record of the alert, and a
    delivery with zero OK channels releases the caller's lease and re-sends.

    `outside_message` (keyword-only, default None = `message` everywhere) is what
    the EMAIL and the PUSH say instead of `message`. For a source whose words may
    be shown inside UCT but have no recorded permission to be sent out of it (the
    Trade Exchange headlines, `news_match.py`): the bell carries the headline, and
    what leaves UCT is our own sentence with a link back.

    Mirrors the multi-channel delivery in ``_deliver_alert`` but accepts a
    generic title/message instead of price-alert specifics. Each channel is
    isolated in its own try/except so a single failure does not block the
    others. Safe to call from a background thread (no Flask/FastAPI context
    is required).

    🔴 **IT NOW REPORTS WHAT ACTUALLY HAPPENED, PER CHANNEL.** This returned
    ``None`` whether every channel landed or every one raised, and the caller
    stamped `delivered_at` either way — so an alert whose email bounced, whose
    Discord webhook 403'd and whose in-app write failed was recorded, forever,
    as delivered. Measured in-tree: **20 fires → 20/20 rows stamped delivered,
    zero retry, one warning line.** A trader believed they had been told and
    they had not.

    ⭐ PARTIAL SUCCESS IS THE COMMON CASE AND IS REPRESENTABLE. "in-app ok,
    email failed" is the truth most of the time — Resend is unset in dev, the
    Discord webhook is one global admin hook, a member may have no address —
    and collapsing it EITHER way is a lie. `channels` names each one; the
    counts are derived from it.

    ⛔ A FAILING CHANNEL STILL DOES NOT ABORT THE OTHERS. Each stays in its own
    `try/except`, exactly as before. The change is that the exception is now
    also RECORDED instead of only logged.

    ⛔ AND THE FIRE-ONCE GATE IS UNTOUCHED. The `claim_delivery` compare-and-set
    below still runs BEFORE any channel, still exactly once per recorded fire.
    A refused claim returns ``claimed: False`` with an empty channel map — NOT a
    failure, because nothing was owed. `_delivery_failed` reads that flag first
    for precisely that reason.

    :returns: ``{"claimed", "channels", "channels_ok", "channels_failed",
        "errors"}`` — see `_delivery_report`.
    """
    # ⭐ FIRE-ONCE FOR THE CHART INDICATOR LANE (Phase C Task 11) — the ONE gate
    # every channel below is downstream of.
    #
    # `indicator_alert_evaluator._run_one_cycle` calls this on EVERY cycle the
    # condition is true, and `above`/`below` are LEVEL conditions with no
    # reference to `prev`, so before this line an armed alert re-delivered bell +
    # email + Discord every 60 seconds for as long as it stayed true. The claim
    # is an atomic compare-and-set on the fired log: it succeeds exactly once per
    # RECORDED fire and refuses for a duplicate, a snoozed alert, or a fire
    # already delivered.
    #
    # ⚠️ MATCHED ON THE EXACT SOURCE. Every other caller of this function passes
    # its own (`awareness_engine`, `calendar_alert`, `catalyst_alert`,
    # `catalyst_mustknow`, `catalyst_digest`, `indicator_alert_migration`), and
    # `indicator_alert` is both the parameter default and the only value the
    # indicator evaluator sends. A prefix match would have swallowed the
    # migration notice, which is a DIFFERENT event ("the maths changed") that
    # must not be deduped against a fire.
    if source == "indicator_alert":
        from api.services import indicator_alert_service as _ias
        if not _ias.claim_delivery((extra_data or {}).get("alert_id")):
            return _delivery_report(False, {}, {})

    data = {"symbol": sym, "source": source}
    if extra_data:
        data.update(extra_data)
    # Alert Return-to-Research Consistency V1 — reuse S7's own established
    # convention (a bare f"/research/{sym}" against the canonical route, no
    # shared helper to import) so a security-scoped alert isn't a click dead
    # end. setdefault, never an assignment, so a producer that already supplied
    # its own research_url via extra_data (document_arrival's own fires) wins
    # unchanged. "MARKET" excluded — catalyst_digest's own fallback for a
    # multi-name digest with no single ticker — never a real security.
    # ⭐ D3 (2026-12-20): an indicator alert was set ON A CHART at a timeframe, so it opens
    # that chart at that timeframe (view_urls.py); every other source keeps /research/SYM.
    if source == "indicator_alert" and view_urls.chart_url(sym):
        data.setdefault("research_url", view_urls.chart_url(sym, tf=data.get("tf")))
    # ⭐ Lane Y4 (2026-12-20): a catalyst, news or filing alert opens the ticker hub over the member's page
    # (`/today?hub=SYM`, view_urls.HUB_SOURCES), never a trip to /research/SYM.
    if source in view_urls.HUB_SOURCES and view_urls.hub_url(sym):
        data.setdefault("research_url", view_urls.hub_url(sym))
    if sym and sym.upper() != "MARKET":
        data.setdefault("research_url", f"/research/{sym.upper()}")

    outside = message if outside_message is None else outside_message

    # The two maps the report is built from. `channels` is handed straight to
    # `add_alert`, which owns two of the three channels and fills its own two
    # entries; nothing here restates what that function reports about them.
    channels: dict[str, str] = {}
    errors: dict[str, str] = {}

    # 1. AlertBell (in-app) — PRIVATE to `user_id`.
    #    …and 3. Discord, which `add_alert` fires itself (see the note below).
    #
    # ⭐ EVERY CALLER OF THIS FUNCTION ALREADY HAS A REAL MEMBER ID — it is the
    # first parameter, and the indicator evaluator, catalyst alerts + must-know,
    # calendar alerts and the awareness engine all pass one. Passing it through
    # is what makes this alert the member's instead of the whole membership's.
    in_app_raised = False
    bell = None
    try:
        bell = add_alert(
            source,
            title,
            message,
            # severity is the Discord gate (add_alert fires the global admin
            # webhook on warning/critical only) — bulk member content like the
            # AI briefings passes "info" so 200 personalized briefs never flood
            # the admin channel (2026-08-28 review).
            severity=severity,
            data=data,
            user_id=user_id,
            channels=channels,
        )
    except Exception as e:
        in_app_raised = True
        _logger.warning("AlertBell delivery failed: %s", e)
        errors[CHANNEL_IN_APP] = f"{type(e).__name__}: {e}"
    # ⚠️ `setdefault`, NEVER AN ASSIGNMENT. `add_alert` is the authority on the
    # two channels it owns; overwriting its answer here would be a second
    # opinion about a send this layer cannot see. These fill in only what it did
    # not get to.
    #
    # 🔴 AND THE IN-APP DEFAULT IS KEYED ON WHETHER IT **RAISED**, NOT ON
    # WHETHER IT REPORTED. Defaulting a silent-but-successful call to `failed`
    # is a false negative, and it is not a harmless one: with the other two
    # channels skipped it makes `channels_ok` zero, which releases the lease and
    # re-sends on the next cycle. Measured against the existing suites the
    # moment it was written — `test_the_alert_stays_quiet_across_TWELVE_TRUE_
    # cycles` went from one delivery to three. A call that returned normally
    # did not fail; a call that raised did.
    channels.setdefault(CHANNEL_IN_APP,
                        CHANNEL_FAILED if in_app_raised else CHANNEL_OK)
    channels.setdefault(CHANNEL_DISCORD, CHANNEL_SKIPPED)

    # 2. Email
    try:
        email = _get_user_email(user_id)
        if channels_allowed is not None and "email" not in channels_allowed:
            # The member's routing rule turned email off. Skipped, not failed.
            channels[CHANNEL_EMAIL] = CHANNEL_SKIPPED
        elif not email:
            # No address on file. Nothing was attempted and nothing failed.
            channels[CHANNEL_EMAIL] = CHANNEL_SKIPPED
        else:
            # LLM/web-derived text now flows through here (AI briefings) —
            # escape before interpolating into markup ('P/E <20' used to
            # swallow the rest of the email as a bogus tag).
            import html as _html
            html = _wrap_html(f"""
                <h2 style="color:#c9a84c;font-size:16px;margin:0 0 16px;">{_html.escape(title)}</h2>
                <p style="color:#e8e0d0;font-size:14px;margin:0 0 16px;">{_html.escape(outside)}</p>
                <p style="color:#6b6a60;font-size:12px;margin:0;">
                    {_html.escape(email_footer(source))}
                </p>
            """)
            # ⭐ `send_email` HAS RETURNED A BOOL SINCE IT WAS WRITTEN, and this
            # call site threw it away. Resend not configured, a 10s timeout and
            # a 429 all return False there and all read as a sent email here.
            ok = send_email(email, f"UCT Alert: {title}", html)
            channels[CHANNEL_EMAIL] = CHANNEL_OK if ok else CHANNEL_FAILED
            if not ok:
                errors[CHANNEL_EMAIL] = "send_email reported failure (see email log)"
    except Exception as e:
        _logger.warning("Email delivery failed: %s", e)
        channels[CHANNEL_EMAIL] = CHANNEL_FAILED
        errors[CHANNEL_EMAIL] = f"{type(e).__name__}: {e}"

    # 3. Discord — DECIDED BY `add_alert` in step 1, WHICH IS ALSO WHERE
    #    ITS OUTCOME COMES FROM (`channels["discord"]`, filled by that function).
    #
    # ⚰️ TERM-011 step 7 (rows 4/5), 2026-09-27: this call always carries a real
    # `user_id`, so `add_alert` now retires the Discord leg outright and step 1
    # reports `skipped` unconditionally — the "posted a SECOND, near-identical
    # embed" history below is why an explicit re-add is refused; it is no
    # longer even possible to reach the admin channel from this call at all.
    #
    # ⛔ DO NOT RE-ADD AN EXPLICIT `_fire_discord` HERE. Step 1 passes
    # severity="warning", which is exactly the severity `add_alert` USED TO fire
    # the webhook on, so the explicit call that used to sit here posted a SECOND,
    # near-identical embed for every delivered alert (same title, same message,
    # same footer — only the footer timestamp's timezone differed). Removing it
    # loses no information from the admin channel and halves its volume.
    #
    # ⛔ AND DO NOT "FIX" THE REPORTING BY POSTING ONE HERE TO SEE THE RESULT.
    # A private alert has no Discord leg any more — this room is for something
    # an operator or the whole audience should see, not one member's alert.

    # 4. Web Push (BRK-04, dark) — last, off-thread, never raises.
    if channels_allowed is not None and "push" not in channels_allowed:
        return _delivery_report(True, channels, errors)
    from api.services.push_fanout import category_for_source
    # Buttons on the phone's notification (uct-ios lane N): View chart + Dismiss for an alert about one real
    # ticker, plus Snooze 1 hour when it is an indicator alert (the one kind the server can snooze).
    actions = _alert_actions(source=source, alert=bell, sym=sym, data=data)
    extra = {"actions": actions} if actions else {}
    if data.get("tweet_url"):
        extra["phones"] = False     # posts from X are not shown in the phone apps (app/src/lib/xPosts.js), nor announced there
    _push_channel(user_id, title, outside, data.get("research_url"),
                  tag=str(data.get("alert_id") or "") or None, category=category_for_source(source), **extra)
    return _delivery_report(True, channels, errors)


#: ⭐ (2026-12-01, review of #3544 A1) Prices a call could not check at once because another check held `_check_lock`.
#: They used to be DROPPED: with web followers answering most live-prices polls the leader builds fewer sets, so a
#: dropped price might not be checked again until its next fetch, and a brief crossing could be missed. Now they
#: are merged here per symbol (the latest price wins) and the running check drains them before it lets go.
_pending_prices: dict = {}
_pending_lock = threading.Lock()


def _check_prices(price_data: dict) -> None:
    """One alert check + delivery over `price_data`. Never raises."""
    try:
        prices_flat = {sym: info["price"] if isinstance(info, dict) else info for sym, info in price_data.items()}
        reports: list[dict] = []
        triggered = check_alerts_against_prices(prices_flat, reports=reports,
                                                prev_closes={s: prev_close_of(i) for s, i in price_data.items()})
        if triggered:
            # 🔴 THE ONLY PLACE THIS LANE EVER SAYS ANYTHING, so it may not
            # say "triggered" and mean "delivered". A fire that reached
            # nobody is not retried here — the row is already deactivated —
            # so this line is the whole audit trail and it names the
            # channels that failed instead of counting to N and stopping.
            _logger.info("Triggered %d price alert(s)", len(triggered))
            bad = [r for r in reports if r["channels_failed"]]
            if bad:
                _logger.warning(
                    "PRICE ALERT DELIVERY INCOMPLETE: %d of %d fire(s) missed "
                    "a channel and will NOT be retried — %s",
                    len(bad), len(reports),
                    [r["errors"] or r["channels"] for r in bad],
                )
    except Exception as e:
        _logger.warning("Alert check failed: %s", e)


def _drain_pending() -> None:
    """Holding `_check_lock`: check every pending price set until none is left, then let go. A set queued between
    the last drain and the release is picked up by re-taking the lock (or by whoever took it first)."""
    while True:
        try:
            while True:
                with _pending_lock:
                    batch = dict(_pending_prices)
                    _pending_prices.clear()
                if not batch:
                    break
                _check_prices(batch)
        finally:
            _check_lock.release()
        with _pending_lock:
            more = bool(_pending_prices)
        if not more or not _check_lock.acquire(blocking=False):
            return


def run_alert_check(price_data: dict):
    """Run the alert check + delivery OFF the caller's thread; a set that arrives while a check runs is QUEUED
    (merged per symbol, latest price wins) and checked when the running one finishes, never dropped.

    This is called from the /api/live-prices poll (an anyio threadpool worker). The
    work — an auth.db scan, then per-fire email (Resend) + Discord + DB writes — used
    to run INLINE despite this docstring, so a slow delivery pinned the poll worker
    (and, under load, starved the shared pool). Now the worker returns immediately and
    a daemon thread does the delivery; one check runs at a time (no pileup).
    """
    if not price_data:
        return
    with _pending_lock:
        _pending_prices.update(price_data)
    if not _check_lock.acquire(blocking=False):
        return                                  # the running check drains it before it releases
    threading.Thread(target=_drain_pending, daemon=True, name="alert-check").start()
