"""What a report carries besides the member's words (Release 2, "Report a problem, from the page it happened on").

Two halves, kept apart in the store (`report_context.client_json` and `server_json`, auth_db):

* `clean_context(raw)`: what the BROWSER sent, cleaned. The page shows the member exactly these rows before
  they press Send ("What we send"), so nothing outside the declared shape is ever kept.
* `server_context(user, request)`: what the SERVER knows already and attaches itself: how many errors this
  member's own pages reported in the last 24 hours, their plan, which client they are on, and the browser's
  user agent.

⛔ CONTEXT NEVER REFUSES A REPORT. A member who typed what went wrong must not lose it to a field we added.
Anything that is not the declared shape is dropped, key by key; a context that is still too large after that
loses its lists and then everything. `clean_context` returns a dict for ANY input and never raises.

⛔ EVERY PATH IS REDUCED HERE, whatever the client did (an old bundle, a caller that is not our page). A query
string and a fragment are cut first (search words, share and login tokens ride there). Then:
  * a page path (`page.path`, `trail`): `client_errors.reduce_path`, the same rule the error beacon stores
    under: an id or a token in the path becomes `:id`;
  * a FAILED REQUEST's path (`failed`): the app's own route TEMPLATE, never the path (`failed_path`). ⚰️ Until
    2026-12-23 these went through reduce_path too, which keeps any segment that looks like a lowercase word, so
    "/api/terminal/aliases/mom" was stored whole: a name a member chose, in a row about something else.

⛔ THE WORK NEVER GROWS WITH WHAT IS SENT. Every list is cut to its item count before an item is looked at,
and every string is sliced before a pattern runs.

⛔ A REPORTED BAR IS CLEANED HERE AND NOTHING ELSE HAPPENS TO IT (Release 4, "Report this bar"). `clean_bar`
keeps one bar of one public symbol in the declared shape, or drops it whole: a bar that is off the shape never
costs the member their report. It rides out of `clean_context` under "bar" and the store keeps it beside the
context (report_context.payload_json), never in client_json. This module imports nothing from the bars, the
providers or the audit, and a test holds it to that: storing a bar reads no price and asks nobody.

Pure: this module opens no database and makes no network call of its own. `server_context` asks
`client_errors.count_for_user`, which never raises, and reads the plan the caller resolved.
"""
from __future__ import annotations

import json
import math
import re
import time
from datetime import datetime
from typing import Any

from api.services import client_errors

SCHEMA_V = 1
MAX_CLIENT_BYTES = 8192          # client_json, in UTF-8 bytes

PATH_MAX = 200
PAGE_NAME_MAX = 80
BOARD_MAX = 60
INDICATORS_MAX, INDICATOR_NAME_MAX = 12, 40
TRAIL_MAX = FAILED_MAX = 8
SCREEN_MAX = 20000
DPR_MAX = 8
STATUS_MAX = 599
USER_AGENT_MAX = 300
ERRORS_WINDOW_S = 86400

_SYMBOL = re.compile(r"[A-Z0-9.\-:=^/]{1,24}", re.ASCII)
_TIMEFRAME = re.compile(r"[A-Za-z0-9]{1,8}", re.ASCII)
_BUILD = re.compile(r"[\w./-]{1,80}", re.ASCII)
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
# An unpaired UTF-16 surrogate half: a str can hold one and UTF-8 cannot encode it, so the row could not be
# written and the admin's thread could not be sent.
_SURROGATE = re.compile("[" + chr(0xD800) + "-" + chr(0xDFFF) + "]")
_REPLACEMENT = chr(0xFFFD)
_AT_MAX = 10 ** 13               # a clock in seconds or in milliseconds, with room
# Release 3, `shot`: how the report's picture went on the member's device, so the team can count how automatic
# pictures do on real devices. Exactly these words; anything else is dropped like any other undeclared value.
#   page         a picture of the page was attached          chosen       a picture the member chose was attached
#   removed      the member took the picture off             slow         the capture was stopped by the clock
#   unavailable  the browser cannot take one                 none         not offered, or not asked for
# It says what the panel HELD when Send was pressed. Whether a picture was stored is report_context.attachment_id.
SHOT_WORDS = ("page", "chosen", "removed", "slow", "unavailable", "none")

# Release 4, `bar`: the one bar a member pointed at ("Report this bar"), as their chart drew it.
#   {"v": 1, "sym": "NVDA", "tf": "5", "start": "2026-12-22T15:30:00Z", "o": 134.2, "h": 134.8, "l": 133.9,
#    "c": 134.55, "vol": 1200000, "forming": false, "ha": false, "ext": true, "style": "candles", "pick": "pointed"}
# `tf` is the chart's timeframe CODE: digits (minutes), or D, W, M with an optional count in front. `start` is UTC
# to the second with Z for a code of digits only, and the drawn date for every other code.
BAR_V = 1
BAR_PRICE_MAX = 1e9                       # the absolute value of a price
BAR_VOLUME_MAX = 1e13
BAR_STYLES = ("candles", "hollow", "hlc", "bars", "line", "area")
BAR_PICKS = ("pointed", "held", "nearest", "newest")
BAR_YEARS = (1970, 2100)
_BAR_TF = re.compile(r"\d{1,8}|\d{0,7}[DWM]", re.ASCII)
_BAR_START = re.compile(r"\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z)?", re.ASCII)


def _text(value: Any, cap: int) -> str:
    """A short label a member's page sent: one line, no control characters, at most `cap` characters."""
    if not isinstance(value, str):
        return ""
    s = _SURROGATE.sub(_REPLACEMENT, _CONTROL.sub(" ", value[:cap * 4]))
    return " ".join(s.split())[:cap]


def _matching(value: Any, pattern: "re.Pattern[str]", longest: int) -> str:
    if not isinstance(value, str) or len(value) > longest:
        return ""
    return value if pattern.fullmatch(value) else ""


def clean_path(value: Any) -> str:
    """A page or request path: it starts with "/", loses its query and fragment, is cut to 200 characters, and
    is then reduced segment by segment (ids and token positions become `:id`). "" for anything else."""
    if not isinstance(value, str) or not value.startswith("/"):
        return ""
    path = value[:PATH_MAX * 4]
    for mark in "?#":
        cut = path.find(mark)
        if cut != -1:
            path = path[:cut]
    return client_errors.reduce_path(path[:PATH_MAX])


def _unmatched(path: str) -> str:
    """A request path no route of ours answers: its first two segments (each still reduced: an id there becomes
    `:id`), then "/:id" for everything after them."""
    segments = [s for s in path.split("/") if s]
    head = client_errors.reduce_path("/" + "/".join(segments[:2]))
    return head + ("/:id" if len(segments) > 2 else "")


def failed_path(value: Any, route_of=None) -> str:
    """A failed request's path as it is stored: the route TEMPLATE it matches ("/api/terminal/aliases/{name}"),
    so nothing a member typed into a path is kept. `route_of` is the caller's resolver, path -> template or None,
    built from the app's own routes (api/routers/auth.py); this module imports no app. A path that matches no
    template, a resolver that fails, and no resolver at all are stored the same way: `_unmatched`.
    "" for anything that is not a path."""
    if not isinstance(value, str) or not value.startswith("/"):
        return ""
    path = value[:PATH_MAX * 4]
    for mark in "?#":
        cut = path.find(mark)
        if cut != -1:
            path = path[:cut]
    path = path[:PATH_MAX]
    template = None
    if route_of is not None:
        try:
            template = route_of(path)
        except Exception:  # noqa: BLE001 -- context never refuses a report (module header)
            template = None
    if isinstance(template, str) and template.startswith("/") and not _CONTROL.search(template):
        return _SURROGATE.sub(_REPLACEMENT, template[:PATH_MAX])
    return _unmatched(path)


def _int(value: Any, low: int, high: int) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        value = int(round(value))
    return value if low <= value <= high else None


def _screen(raw: Any) -> dict:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}
    for key in ("w", "h"):
        n = _int(raw.get(key), 0, SCREEN_MAX)
        if n is not None:
            out[key] = n
    dpr = raw.get("dpr")
    if isinstance(dpr, (int, float)) and not isinstance(dpr, bool) and math.isfinite(dpr) and 0 <= dpr <= DPR_MAX:
        out["dpr"] = round(float(dpr), 2)
    if isinstance(raw.get("touch"), bool):
        out["touch"] = raw["touch"]
    return out


def _visits(raw: Any, limit: int, *, with_status: bool, route_of=None) -> list[dict]:
    """`trail` (pages the member came through) or `failed` (requests that failed): a path, when, and for a
    failed request its status. An item without a usable path is left out, as is a failed one with no status.
    A page's path is reduced (clean_path); a failed request's is its route template (failed_path)."""
    if not isinstance(raw, list):
        return []
    out = []
    for item in raw[:limit]:
        if not isinstance(item, dict):
            continue
        path = failed_path(item.get("path"), route_of) if with_status else clean_path(item.get("path"))
        if not path:
            continue
        row: dict[str, Any] = {"path": path}
        if with_status:
            status = _int(item.get("status"), 0, STATUS_MAX)
            if status is None:
                continue
            row["status"] = status
        at = item.get("at")
        if isinstance(at, int) and not isinstance(at, bool) and 0 <= at <= _AT_MAX:
            row["at"] = at
        out.append(row)
    return out


def encoded(context: dict) -> str:
    """How a cleaned context is stored: compact JSON, UTF-8."""
    return json.dumps(context, ensure_ascii=False, separators=(",", ":"))


def _bar_number(value: Any, low: float, high: float):
    """A number a chart sent: an int or a float (never a bool), finite, from `low` to `high`. None otherwise."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value if low <= value <= high else None


def _bar_start(value: Any, intraday: bool) -> str:
    """When the bar started, in the ONE form its timeframe has: UTC to the second with Z for a code of digits
    only ("2026-12-22T15:30:00Z"), the drawn date for every other code ("2026-12-22"). It must be a real date
    from 1970 to 2100. "" for anything else, the other code's form included."""
    if not isinstance(value, str) or len(value) > 20:
        return ""
    form = _BAR_START.fullmatch(value)
    if not form or bool(form.group(1)) != intraday:
        return ""
    try:
        when = datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ" if intraday else "%Y-%m-%d")
    except ValueError:
        return ""
    return value if BAR_YEARS[0] <= when.year <= BAR_YEARS[1] else ""


def clean_bar(raw: Any) -> dict | None:
    """The bar a member pointed at, in the declared shape (the note above BAR_V), or None. Never raises.

    ⛔ ANYTHING OFF THE SHAPE DROPS THE WHOLE BAR, NEVER THE REPORT, and never a part of it that would then
    read as another bar: a symbol that is not one, a timeframe that is not a code the chart has, a start in
    the wrong form for its timeframe or that is no real date, a close that is not a finite number in range.
    `o`, `h`, `l` are kept together or not at all (a line chart draws the close only). A bad `vol` is dropped
    alone. `forming`, `ha` and `ext` are always present and true only for a JSON true. `style` is kept when it
    is one of the six chart styles; `pick` is one of the four ways a bar is picked, else "pointed". Every other
    key is dropped. What is kept is about 300 bytes at most: every string and number in it is capped."""
    try:
        if not isinstance(raw, dict):
            return None
        sym = _matching(raw.get("sym"), _SYMBOL, 24)
        tf = _matching(raw.get("tf"), _BAR_TF, 8)
        if not sym or not tf:
            return None
        start = _bar_start(raw.get("start"), tf.isdigit())
        close = _bar_number(raw.get("c"), -BAR_PRICE_MAX, BAR_PRICE_MAX)
        if not start or close is None:
            return None
        bar: dict[str, Any] = {"v": BAR_V, "sym": sym, "tf": tf, "start": start}
        drawn = [_bar_number(raw.get(k), -BAR_PRICE_MAX, BAR_PRICE_MAX) for k in ("o", "h", "l")]
        if all(n is not None for n in drawn):
            bar.update(zip(("o", "h", "l"), drawn))
        bar["c"] = close
        vol = _bar_number(raw.get("vol"), 0, BAR_VOLUME_MAX)
        if vol is not None:
            bar["vol"] = vol
        for flag in ("forming", "ha", "ext"):
            bar[flag] = raw.get(flag) is True
        style = raw.get("style")
        if isinstance(style, str) and style in BAR_STYLES:
            bar["style"] = style
        pick = raw.get("pick")
        bar["pick"] = pick if isinstance(pick, str) and pick in BAR_PICKS else BAR_PICKS[0]
        return bar
    except Exception:  # noqa: BLE001 -- a bar never refuses a report (module header)
        return None


def clean_context(raw: Any, route_of=None) -> dict:
    """The browser's context, cleaned to the declared shape (module header). Unknown keys are dropped, a value
    of the wrong kind is dropped, and a key with nothing left is left out. `{}` for anything that is not a dict,
    and for a context still over 8192 bytes after its lists are gone. `route_of`: see failed_path.

    A reported bar (`clean_bar`) rides out under "bar", on whatever is left of the rest, the empty context
    included. It does not count against the 8192 bytes: it is small by construction and the store keeps it in a
    column of its own (auth_service.create_ticket takes it out before client_json is written)."""
    if not isinstance(raw, dict):
        return {}
    bar = clean_bar(raw.get("bar"))
    out: dict = {}
    try:
        cleaned = _cleaned(raw, route_of)
        for droppable in (None, "trail", "failed", "indicators"):
            if droppable:
                cleaned.pop(droppable, None)
            if len(encoded(cleaned).encode("utf-8")) <= MAX_CLIENT_BYTES:
                out = cleaned
                break
    except Exception:  # noqa: BLE001 -- context never refuses a report (module header)
        out = {}
    if bar:
        out["bar"] = bar
    return out


def _cleaned(raw: dict, route_of=None) -> dict:
    out: dict[str, Any] = {"v": SCHEMA_V}
    page = raw.get("page")
    if isinstance(page, dict):
        kept = {"path": clean_path(page.get("path")), "name": _text(page.get("name"), PAGE_NAME_MAX)}
        kept = {k: v for k, v in kept.items() if v}
        if kept:
            out["page"] = kept
    symbol = _matching(raw.get("symbol"), _SYMBOL, 24)
    if symbol:
        out["symbol"] = symbol
    timeframe = _matching(raw.get("timeframe"), _TIMEFRAME, 8)
    if timeframe:
        out["timeframe"] = timeframe
    indicators = raw.get("indicators")
    if isinstance(indicators, list):
        names = [n for n in (_text(i, INDICATOR_NAME_MAX) for i in indicators[:INDICATORS_MAX]) if n]
        if names:
            out["indicators"] = names
    board = _text(raw.get("board"), BOARD_MAX)
    if board:
        out["board"] = board
    screen = _screen(raw.get("screen"))
    if screen:
        out["screen"] = screen
    build = _matching(raw.get("build"), _BUILD, 80)
    if build:
        out["build"] = build
    trail = _visits(raw.get("trail"), TRAIL_MAX, with_status=False)
    if trail:
        out["trail"] = trail
    failed = _visits(raw.get("failed"), FAILED_MAX, with_status=True, route_of=route_of)
    if failed:
        out["failed"] = failed
    if raw.get("crash") is True:
        out["crash"] = True
    shot = raw.get("shot")
    if isinstance(shot, str) and shot in SHOT_WORDS:
        out["shot"] = shot
    return out


def columns(context: dict) -> dict:
    """The five values of a cleaned context that have a column of their own (the inbox reads them without
    opening the JSON)."""
    page = context.get("page") if isinstance(context.get("page"), dict) else {}
    return {
        "page_path": page.get("path", ""),
        "page_name": page.get("name", ""),
        "symbol": context.get("symbol", ""),
        "timeframe": context.get("timeframe", ""),
        "build_id": context.get("build", ""),
    }


def server_context(user: dict, request: Any, *, now: float | None = None) -> dict:
    """What the server attaches to a report by itself: the member's stored client errors in the last 24 hours
    (by their id), their plan (`user["plan"]` when the caller resolved it), which client sent it and the first
    300 characters of its user agent. Never raises."""
    now = time.time() if now is None else now
    ua = ""
    try:
        ua = request.headers.get("user-agent") or ""
    except Exception:  # noqa: BLE001 -- a request with no headers to read is a report all the same
        pass
    ua = _SURROGATE.sub(_REPLACEMENT, _CONTROL.sub("", str(ua)[:USER_AGENT_MAX * 4]))[:USER_AGENT_MAX]
    user = user if isinstance(user, dict) else {}
    plan = user.get("plan")
    return {
        "errors_24h": client_errors.count_for_user(user.get("id"), now - ERRORS_WINDOW_S, now),
        "plan": plan if isinstance(plan, str) else "",
        "client": client_errors.client_of_user_agent(ua),
        "ua": ua,
    }
