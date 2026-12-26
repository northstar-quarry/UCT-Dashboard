"""The owner's "Check this bar" (Release 4, "Report this bar"): one reported bar, three readings, side by side.

A member pointed at a bar and said it looks off. The owner opens the report and presses "Check this bar".
`check_bar` answers with the bar as the member's chart drew it, the bar this web server has stored now, and
the same bar from our data provider, the cells that differ, and a reply the owner can edit and send himself.

⛔ READ ONLY. It reads at most two things and writes nothing:
  1. the stored bar: `bars_sqlite.get_bars_before` (and, for a daily bar, the same read once more inside
     `bars_corrections.raw_reads()` to see whether a correction is applied when it is served);
  2. the provider's bar: ONE request through the shared client and its shared 300 a minute bucket
     (`massive._get_client()._typed_get`, 8 seconds, no retry).
It writes to no bars table, cache or file, calls no refresh and no heal, and holds no operator secret. The
fix for a wrong stored bar stays the existing owner-run action; `fix_action` names it as text and nothing
here calls it. tests/test_bar_report.py walks this file's source and fails when it imports a writer.

⛔ IT SENDS NOTHING. No message, no email, no notice, nothing to the developers' queue. The reply is text.

⛔ EVERY SENTENCE IS TRUE IN EVERY CASE. "matches" is said only when a provider bar was really compared and
every number the screen prints is equal: the comparison is made on the printed words (bar_words.price,
bar_words.volume), never on a tolerance. Printed numbers that differ inside the audit's tolerance read "close to
the provider, with small differences". A bar that could not be read is "could not be read". A bar this web
server has no row for is "Not on this server.", never "we have no bar": a member's chart may read another copy.
A side that was not read says "Not read." "Still forming" is the clock's word: the report's own flag counts
only when the report was made before the bar's period ended (bar_words.bar_end).

WHAT CAN BE CHECKED. Timeframes 1, 5, 15, 30 and D of a plain ticker the provider itself serves (NVDA,
BRK-B). Not the hourly bar (ours is anchored to the session, the provider's to the clock hour: they are
different bars), not weekly or monthly (built here from daily), not a custom timeframe, and not a series we
compute or read elsewhere (breadth, market indicators, indexes, ratios, pairs, seeds, anything written with a
slash, a colon, an equals sign or a caret). Those answer "not auditable" and no read is made.

LIMITS. One check at a time in this process (a second one answers "busy" without waiting), and the last 32
answers are kept for 60 seconds by report, so a second press costs nothing. Worst case one worker thread for
8 seconds. ⚠️ Both are per-process state: correct while the web pod is one process.

Every import of a bars or provider module is inside a function: importing this module reads nothing.
"""
from __future__ import annotations

import math
import re
import threading
import time
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

from api.services import bar_words, report_context

AUDITABLE_TFS = ("1", "5", "15", "30", "D")
# A listed security's own ticker, with at most one class suffix. The bars route's fallback family is "provider"
# for ANY name no other family claims ("SPY/QQQ" included), so the family alone does not say the provider has it.
_PLAIN_TICKER = re.compile(r"[A-Z][A-Z0-9]{0,5}([.\-][A-Z]{1,2})?", re.ASCII)
PROVIDER_TIMEOUT_S = 8.0
GRACE_SECONDS = 15 * 60                  # the provider may not have a bar yet this soon after it ended
KEPT_RESULTS, KEPT_SECONDS = 32, 60
SAME_RATIO_BAND = 0.005                  # every price within 0.5% of one ratio, and that ratio not within 0.5% of 1

MATCH, DIFFERENCE, NOT_AUDITABLE, TOO_EARLY, UNAVAILABLE = "match", "difference", "not_auditable", "too_early", "unavailable"
KEPT_VERDICTS = (MATCH, DIFFERENCE, NOT_AUDITABLE)   # the others are worth asking again at once

FIELDS = ("o", "h", "l", "c", "vol")                 # the report's keys; the bars' own volume key is "v"
PRICE_FIELDS = ("o", "h", "l", "c")
FIELD_WORDS = {"o": "Open", "h": "High", "l": "Low", "c": "Close", "vol": "Volume"}
COLUMN_TITLES = {"seen": "Member saw", "stored": "Stored now", "provider": "Provider"}

HEADLINES = {
    MATCH: "This bar matches the provider.",
    DIFFERENCE: "This bar differs from the provider.",
    "small": "This bar is close to the provider, with small differences.",
    "timeframe": "This timeframe cannot be checked yet.",
    "series": "This series cannot be checked yet.",
    "no_copy": "This server has no copy of this bar to compare.",
    "provider": "The data provider did not answer. Try again in a minute.",
    "rate_limited": "Too many provider requests right now. Try again in a minute.",
    "busy": "A check is already running.",
    "not_configured": "The data provider is not set up on this server.",
    "store": "Our stored bars could not be read. Try again in a minute.",
}
TOO_EARLY_HEADLINE = "This bar is still forming. Check again after {when}."
NOT_PUBLISHED_HEADLINE = "The provider does not have this bar yet. Check again after {when}."
EMPTY = {
    "close_only": "Close only (line chart).",
    "stored": "Not on this server.",
    "provider": "The provider has no bar at this time.",
    "not_read": "Not read.",
}
NOTE_COPY = "Stored now is this web server's copy. The member's chart may have read another copy."
NOTE_NO_COPY = "This web server has no copy of this bar. The member's chart may have read another copy."
NOTE_HA = ("The member had Heikin-Ashi on. Those values are calculated from several bars, so the comparison uses our"
           " stored bar.")
NOTE_FORMING = "The bar was still forming when it was reported, so the comparison uses our stored bar."
NOTE_CLOSE_ONLY = "The member's chart showed closes only, so the comparison uses our stored bar."
# The same three reasons on a server that has no row for the bar: there is no stored bar to compare instead.
NOTE_HA_NO_COPY = ("The member had Heikin-Ashi on. Those values are calculated from several bars, so they cannot be"
                   " compared with the provider's bar.")
NOTE_FORMING_NO_COPY = ("The bar was still forming when it was reported, so its values cannot be compared with the"
                        " provider's finished bar.")
NOTE_CLOSE_ONLY_NO_COPY = "The member's chart showed closes only, and what it showed is what the provider has."
NOTE_FORMING_HL = "A forming bar's high can only rise and its low can only fall, so this is a difference."
NOTE_SENT_LATE = ("The report said the bar was still forming, but it was sent after the bar's period ended, so its"
                  " values are compared as final. If the report was opened before the bar ended, the values were still"
                  " changing.")
NOTE_SMALL = ("Differences this small (within {unit} or {pct} on price, or within {shares} shares or {vpct} on volume)"
              " are usual between data feeds.")
NOTE_STORED_DIFFERS = "What we have stored now differs from the provider: {fields}."
NOTE_STORED_MATCHES = "What we have stored now matches the provider, so this bar may already be corrected."
NOTE_RATIO = ("Every price differs by the same ratio ({r}). That is what a split or an adjustment between the report"
              " and now looks like.")
NOTE_CORRECTION = "A correction is applied to this bar when it is served."
NOTE_EXT = "Extended hours were showing."
NOTE_PICK = {"held": "Picked as: the last bar held on.", "nearest": "Picked as: the nearest bar.",
             "newest": "Picked as: the newest bar."}

REPLY_STILL_OFF = " If it still looks off on your chart, reply here and tell us what you expected to see."
REPLY_MATCH = "This bar matches our data provider. We checked {which}: {values}.{extra}" + REPLY_STILL_OFF
REPLY_EXTRA_HA = (" With Heikin-Ashi on, each candle is calculated from several bars, so its values differ from this"
                  " bar's.")
REPLY_EXTRA_FORMING = " The bar was still forming when you reported it, so its values were changing at that moment."
REPLY_SMALL = ("We checked this bar against our data provider. The numbers are close but not the same: {we} {ours}, the"
               " provider has {theirs}. That is {which}. Differences this small are usual between data feeds."
               ) + REPLY_STILL_OFF
REPLY_LOOKING = " We are looking into it and will reply here with what we find."
REPLY_DIFFERENCE = "We found a difference on this bar: {we} {ours}, the provider has {theirs}. That is {which}." + REPLY_LOOKING
REPLY_WE = {"seen": "we showed", "stored": "our stored bar has"}
REPLY_PROVIDER_HAS_NONE = ("We found a difference on this bar: we showed a bar for {which}, and the provider has no bar"
                           " for that time.") + REPLY_LOOKING
REPLY_NOT_AUDITABLE = ("{what} is not one we can audit yet. Your report on {which} is saved with the values you saw,"
                       " and a person will look at it.")
REPLY_WHAT = {"timeframe": "This timeframe", "series": "This series"}

# The way to correct a stored bar, as text for an owner who is not a developer, then the line a developer needs.
FIX_NAME = "refresh-bars"
FIX_HOW = ("To correct our stored bars, send this report to the developers and ask for a bars refresh for {sym},"
           " {tf_words}. Nothing here runs it.")
FIX_DETAIL = "For the developers: POST /api/admin/refresh-bars/{sym}?tf={tf}."

_one_at_a_time = threading.BoundedSemaphore(1)
_kept: "OrderedDict[str, tuple[float, dict]]" = OrderedDict()
_kept_lock = threading.Lock()


class NoBar(ValueError):
    """What was handed in is not a reported bar (report_context.clean_bar refused it)."""


class _Unavailable(Exception):
    """A read could not be made. `reason` is one of HEADLINES' keys."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class _NotAuditable(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


# ─── the three reads ────────────────────────────────────────────────────────

def _served(sym: str) -> tuple[str, str]:
    """(family, served_as): which source the chart's bars route answers `sym` from, and under what name."""
    from api.routers import bars
    family, served_as = bars.serve_family(sym)
    return ("provider" if family == bars.PROVIDER else str(family)), str(served_as)


def _as_bar(row) -> dict | None:
    """A stored row (ts, o, h, l, c, v) as a bar, or None for no row."""
    if not row:
        return None
    return {"t": int(row[0]), "o": row[1], "h": row[2], "l": row[3], "c": row[4], "v": row[5]}


def _stored_bar(served_as: str, tf: str, key: int) -> tuple[dict | None, bool]:
    """The bar this web server has stored at `key` (unix seconds for an intraday bar, YYYYMMDD for a daily
    one), as it would be served, or None; and whether a correction is applied to it on the way out (daily
    only: the row as stored differs from the row as served)."""
    from api.services import bars_sqlite

    def at_key():
        rows = bars_sqlite.get_bars_before(served_as, tf, 1, key)
        row = rows[-1] if rows else None
        return row if row and int(row[0]) == key else None

    served = at_key()
    corrected = False
    if tf == "D":
        from api.services import bars_corrections
        with bars_corrections.raw_reads():
            raw = at_key()
        corrected = (tuple(raw) if raw else None) != (tuple(served) if served else None)
    return _as_bar(served), corrected


def _provider_bar(served_as: str, tf: str, key: int, start: str) -> dict | None:
    """The provider's bar for that one start, or None when it has none. ONE request, 8 seconds, no retry,
    through the shared client and its bucket. Raises _Unavailable (not set up, rate limited, no answer) and
    _NotAuditable("series") when the provider does not know the symbol."""
    from api.services import massive, provider_errors
    try:
        client = massive._get_client()
    except RuntimeError:
        raise _Unavailable("not_configured") from None
    if tf == "D":
        # The day before through the day after: since the 2026-12-07 session the provider stamps a daily bar at
        # 21:00 New York the evening BEFORE (massive.agg_bar_session_date), so a window of the one date can hold
        # the next session's bar and miss this one. The hit is still picked by its session date, below.
        day = datetime.strptime(start, "%Y-%m-%d").date()
        span, count = "day", 1
        frm, to = (day - timedelta(days=1)).isoformat(), (day + timedelta(days=1)).isoformat()
    else:
        span, count = "minute", int(tf)
        frm, to = key * 1000, (key + count * 60) * 1000 - 1          # the millisecond window of exactly that bar
    # The symbol came from a browser: it is the shape of a ticker (report_context._SYMBOL) and is still quoted
    # whole here, so nothing in it can add a path segment or a query.
    path = (f"/v2/aggs/ticker/{quote(massive.to_polygon_symbol(served_as), safe='')}/range/{count}/{span}/{frm}/{to}"
            f"?adjusted=true&sort=asc&limit=5000&apiKey={client._api_key}")
    try:
        answer = client._typed_get(path, timeout=PROVIDER_TIMEOUT_S)
    except provider_errors.ProviderRateLimited:
        raise _Unavailable("rate_limited") from None
    except provider_errors.ProviderNotFound:
        raise _NotAuditable("series") from None
    except Exception:  # noqa: BLE001 -- a timeout, a refused key, a 5xx: the provider did not answer. No retry.
        raise _Unavailable("provider") from None
    if not isinstance(answer, dict) or "__degraded__" in answer:
        raise _Unavailable("provider")
    results = answer.get("results")
    for row in results if isinstance(results, list) else ():
        if not isinstance(row, dict):
            continue
        if tf == "D":
            day = massive.agg_bar_session_date(row)
            hit = day is not None and day.isoformat() == start
        else:
            try:
                hit = int(row.get("t")) // 1000 == key
            except (TypeError, ValueError):
                hit = False
        if hit:
            bar = {"t": key}
            for ours, theirs in (("o", "o"), ("h", "h"), ("l", "l"), ("c", "c"), ("v", "v")):
                if _number(row.get(theirs)):
                    bar[ours] = float(row[theirs])
            if not all(k in bar for k in PRICE_FIELDS):
                raise _Unavailable("provider")              # a bar without its prices is no answer
            return bar
    return None


# ─── small pure parts ───────────────────────────────────────────────────────

def _number(n: Any) -> bool:
    return isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n)


def _seen_bar(bar: dict, key: int) -> dict:
    """The reported bar in the shape the comparison reads: {"t", "o", "h", "l", "c", "v"}, only what was sent."""
    out = {"t": key, "c": bar["c"]}
    if all(k in bar for k in ("o", "h", "l")):
        out.update(o=bar["o"], h=bar["h"], l=bar["l"])
    if "vol" in bar:
        out["v"] = bar["vol"]
    return out


def _printed_differs(ours: dict, theirs: dict) -> list[str]:
    """The fields whose PRINTED value differs between two columns' words, in reading order. Only a field both
    sides print is compared: a side with no bar, or no volume, has nothing to differ in."""
    return [k for k in FIELDS if k in ours and k in theirs and ours[k] != theirs[k]]


def _allowed(field: str, theirs: float) -> float:
    """How far a value may be from the provider's and still read "small": the audit's own tolerances (price: a
    cent or 0.05%, volume: 100 shares or 1%, the larger each time). Under one dollar the cent gives way to one
    unit of the last decimal the price prints with (bar_words.price_step): a cent is a fifth of a five cent stock."""
    from api.services import audit
    base = abs(theirs)
    if field == "vol":
        return max(audit.VOLUME_ABS_TOLERANCE, base * audit.VOLUME_PCT_TOLERANCE)
    unit = audit.PRICE_ABS_TOLERANCE if base >= 1 else bar_words.price_step(base)
    return max(unit, base * audit.PRICE_PCT_TOLERANCE)


def _is_small(field: str, ours: Any, theirs: Any) -> bool:
    """Is this one difference inside what _allowed gives? (The hair added is for doubles: 0.07 - 0.06 is not 0.01.)"""
    if not _number(ours) or not _number(theirs):
        return False
    return abs(ours - theirs) <= _allowed(field, theirs) * (1 + 1e-9) + 1e-12


def _percent(share: float) -> str:
    return f"{share * 100:g}%"


def _small_note(provider: dict, fields: list[str]) -> str:
    """NOTE_SMALL with the tolerance that was used for THIS bar: "a cent" from one dollar up, else the unit its
    prices print with ("0.0001"). The largest price among the cells that differ decides (a wider unit is true
    for the narrower ones too); a bar where only the volume differs is worded by its close."""
    from api.services import audit
    prices = [abs(provider[k]) for k in fields if k in PRICE_FIELDS] or [abs(provider["c"])]
    top = max(prices)
    if top >= 1:
        unit = "a cent" if audit.PRICE_ABS_TOLERANCE == 0.01 else bar_words.price(audit.PRICE_ABS_TOLERANCE)
    else:
        unit = format(Decimal(str(bar_words.price_step(top))), "f")       # "0.0001", "0.000001"
    return NOTE_SMALL.format(unit=unit, pct=_percent(audit.PRICE_PCT_TOLERANCE),
                             shares=f"{audit.VOLUME_ABS_TOLERANCE:g}", vpct=_percent(audit.VOLUME_PCT_TOLERANCE))


def _fix_action(served_as: str, tf: str) -> dict:
    return {"name": FIX_NAME, "how": FIX_HOW.format(sym=served_as, tf_words=bar_words.tf_words(tf)),
            "detail": FIX_DETAIL.format(sym=quote(served_as, safe=""), tf=tf)}


def _value(bar: dict, field: str):
    return bar.get("v" if field == "vol" else field)


def _whole(n: float) -> str:
    return f"{int(Decimal(float(n)).quantize(Decimal(1), rounding=ROUND_HALF_UP)):,}"


def _words(bar: dict | None, exact_volume: bool) -> dict:
    """A bar's values as the screen prints them. `exact_volume`: a volume that differs is written in full, since
    two volumes a percent apart read the same as "1.2M"."""
    out = {}
    for field in FIELDS:
        n = _value(bar, field) if bar else None
        if not _number(n):
            continue
        said = (_whole(n) if exact_volume else bar_words.volume(n)) if field == "vol" else bar_words.price(n)
        if said:
            out[field] = said
    return out


def _listed(values: dict, fields: list[str]) -> str:
    """"High 134.80 and Close 134.55": only these fields, joined with "and"."""
    said = [f"{FIELD_WORDS[k]} {values[k]}" for k in fields if k in values]
    return said[0] if len(said) == 1 else ", ".join(said[:-1]) + " and " + said[-1] if said else ""


def _all_values(values: dict) -> str:
    return ", ".join(f"{FIELD_WORDS[k]} {values[k]}" for k in FIELDS if k in values)


def _same_ratio(seen: dict, provider: dict) -> str:
    """"0.25" when every price the member saw is the provider's times one ratio that is not 1, else ""."""
    ratios = []
    for field in PRICE_FIELDS:
        a, b = seen.get(field), provider.get(field)
        if not _number(a) or not _number(b) or a <= 0 or b <= 0:
            return ""
        ratios.append(a / b)
    if len(ratios) < len(PRICE_FIELDS):
        return ""
    mid = sorted(ratios)[len(ratios) // 2]
    if abs(mid - 1) <= SAME_RATIO_BAND or any(abs(r / mid - 1) > SAME_RATIO_BAND for r in ratios):
        return ""
    said = str(Decimal(mid).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))
    return said.rstrip("0").rstrip(".") if "." in said else said


def _new_york(seconds: float) -> datetime:
    return datetime.fromtimestamp(seconds, ZoneInfo(bar_words.NEW_YORK))


def _clock_words(at: float, now: float) -> str:
    """"10:35 ET"; "Dec 28 10:35 ET" when that is not today in New York; "Jan 5, 2099 20:15 ET" when it is not
    this year either."""
    when, today = _new_york(at), _new_york(now)
    clock = f"{when.hour:02d}:{when.minute:02d} ET"
    if when.date() == today.date():
        return clock
    year = "" if when.year == today.year else f", {when.year}"
    return f"{bar_words.MONTHS[when.month - 1]} {when.day}{year} {clock}"


def _answer(bar: dict, now: float, verdict: str, reason: str = "", *, headline: str, columns: dict, basis=None,
            notes=(), reply=None, check_again_at=None, fix_action=None, small=False) -> dict:
    cols = []
    for key in ("seen", "stored", "provider"):
        col = columns.get(key) or {}
        cols.append({"key": key, "title": COLUMN_TITLES[key], "values": col.get("values") or {},
                     "differs": col.get("differs") or [], "empty": col.get("empty") or ""})
    return {"verdict": verdict, "reason": reason, "small": bool(small), "headline": headline,
            "caption": bar_words.caption(bar, now), "basis": basis, "columns": cols, "notes": list(notes),
            "reply": reply, "check_again_at": check_again_at, "fix_action": fix_action, "checked_at": int(now)}


def _picked_notes(bar: dict) -> list[str]:
    notes = []
    if bar["ext"] and bar_words.is_intraday(bar["tf"]):
        notes.append(NOTE_EXT)
    if bar["pick"] in NOTE_PICK:
        notes.append(NOTE_PICK[bar["pick"]])
    return notes


def _seen_column(bar: dict, differs=(), exact_volume=False) -> dict:
    close_only = not all(k in bar for k in ("o", "h", "l"))
    values = _words(_seen_bar(bar, 0), exact_volume)
    return {"values": values, "differs": list(differs), "empty": EMPTY["close_only"] if close_only else ""}


def _not_compared(bar: dict, now: float, verdict: str, reason: str, *, headline=None, reply=None,
                  check_again_at=None) -> dict:
    """An answer with no comparison in it: the member's values, and both other sides "Not read."."""
    return _answer(bar, now, verdict, reason, headline=headline or HEADLINES[reason],
                   columns={"seen": _seen_column(bar), "stored": {"empty": EMPTY["not_read"]},
                            "provider": {"empty": EMPTY["not_read"]}},
                   notes=_picked_notes(bar), reply=reply, check_again_at=check_again_at)


# ─── the check ──────────────────────────────────────────────────────────────

def check_bar(bar: dict, *, now: float | None = None, reported_at: float | None = None) -> dict:
    """Compare one reported bar with what is stored now and with the provider. `bar` is a report's bar
    (report_context.clean_bar's shape; it is cleaned again here, and NoBar is raised when it is not one).
    `reported_at` is when the report was made (seconds since 1970): the bar's own "forming" flag counts only when
    that is before the bar's period ended. None (not known): the flag stands as it was sent.

    The answer, the same shape for every verdict:
      verdict         match | difference | not_auditable | too_early | unavailable
      reason          timeframe | series | no_copy | not_published | busy | provider | rate_limited |
                      not_configured | store | ""
      small           True on a difference whose every differing cell is inside the tolerance (_allowed)
      headline        one sentence for the owner
      caption         "NVDA, 5 minute, Dec 22 10:30 ET"
      basis           seen | stored (which bar was compared with the provider's), None when nothing was compared
      columns         seen, stored, provider: {key, title, values (ready strings by o, h, l, c, vol),
                      differs (that column's cells whose PRINTED value is not the provider's), empty (what to
                      print where it has no value)}
      notes           sentences, each only when true
      reply           a reply the owner can edit and send, or None (too early, unavailable, no copy to compare)
      check_again_at  seconds since 1970, for too_early
      fix_action      {"name", "how", "detail"} as text, only on a real (not small) difference where the bar
                      THIS SERVER stores is the one that is off; never on a match
      checked_at      seconds since 1970

    "match" is said of the bar named by `basis`: every cell of that column prints what the provider's prints.
    The "Member saw" column is marked wherever its print differs, also when the stored bar is the basis
    (Heikin-Ashi, a forming bar): the notes say why those are not this bar's final values.
    """
    now = time.time() if now is None else float(now)
    bar = report_context.clean_bar(bar)
    if not bar:
        raise NoBar("not a reported bar")
    sym, tf = bar["sym"], bar["tf"]
    which = bar_words.caption(bar, now)

    def not_auditable(reason: str) -> dict:
        return _not_compared(bar, now, NOT_AUDITABLE, reason,
                             reply=REPLY_NOT_AUDITABLE.format(what=REPLY_WHAT[reason], which=which))

    # 1. Can it be checked at all? No read is made for one that cannot.
    if tf not in AUDITABLE_TFS:
        return not_auditable("timeframe")
    key = int(bar["start"].replace("-", "")) if tf == "D" else bar_words.start_seconds(bar["start"])
    finished_at = bar_words.bar_end(bar)
    if key is None or finished_at is None:
        raise NoBar("not a reported bar")
    try:
        family, served_as = _served(sym)
    except Exception:  # noqa: BLE001 -- which source serves it could not be worked out: nothing was read
        return _not_compared(bar, now, UNAVAILABLE, "store")
    if family != "provider" or not _PLAIN_TICKER.fullmatch(served_as):
        return not_auditable("series")

    # 2. Is the bar finished now? A bar still forming has no final values anywhere. No read is made.
    if now < finished_at:
        return _not_compared(bar, now, TOO_EARLY, "", check_again_at=int(finished_at),
                             headline=TOO_EARLY_HEADLINE.format(when=_clock_words(finished_at, now)))

    # 3 and 4. The two reads, one check at a time.
    if not _one_at_a_time.acquire(blocking=False):
        return _not_compared(bar, now, UNAVAILABLE, "busy")
    try:
        try:
            stored, corrected = _stored_bar(served_as, tf, key)
        except Exception:  # noqa: BLE001 -- our own store could not be read: say so, and ask the provider nothing
            return _not_compared(bar, now, UNAVAILABLE, "store")
        try:
            provider = _provider_bar(served_as, tf, key, bar["start"])
        except _NotAuditable as refused:
            return not_auditable(refused.reason)
        except _Unavailable as refused:
            return _not_compared(bar, now, UNAVAILABLE, refused.reason)
    finally:
        _one_at_a_time.release()

    # 5. The three bars in the words the screen prints. Every comparison below is made on THESE: a cell differs
    # when its print differs. A volume that differs anywhere is printed in full on every side ("1.2M" hides a
    # percent), and the full digits are then what is compared.
    seen = _seen_bar(bar, key)
    close_only = "o" not in seen
    said = {"seen": _words(seen, False), "stored": _words(stored, False), "provider": _words(provider, False)}
    if stored is not None and "c" not in said["stored"]:
        return _not_compared(bar, now, UNAVAILABLE, "store")            # a row without a close is not a readable bar
    if provider is not None and "c" not in said["provider"]:
        return _not_compared(bar, now, UNAVAILABLE, "provider")
    if any("vol" in _printed_differs(said[name], said["provider"]) for name in ("seen", "stored")):
        said = {"seen": _words(seen, True), "stored": _words(stored, True), "provider": _words(provider, True)}
    seen_differs = _printed_differs(said["seen"], said["provider"])
    stored_differs = _printed_differs(said["stored"], said["provider"])
    columns = {
        "seen": {"values": said["seen"], "differs": seen_differs, "empty": EMPTY["close_only"] if close_only else ""},
        "stored": {"values": said["stored"], "differs": stored_differs, "empty": "" if stored else EMPTY["stored"]},
        "provider": {"values": said["provider"], "empty": "" if provider else EMPTY["provider"]},
    }
    # No row here is said as that, never as "we have no bar": this is one server's copy.
    notes = [NOTE_COPY if stored else NOTE_NO_COPY]

    # 6. The provider has no bar at this time. Soon after the bar ended that is "not yet"; later, a difference.
    if provider is None:
        if now < finished_at + GRACE_SECONDS:
            again = finished_at + GRACE_SECONDS
            return _answer(bar, now, TOO_EARLY, "not_published", columns=columns, notes=notes + _picked_notes(bar),
                           headline=NOT_PUBLISHED_HEADLINE.format(when=_clock_words(again, now)),
                           check_again_at=int(again))
        return _answer(bar, now, DIFFERENCE, "", headline=HEADLINES[DIFFERENCE], columns=columns, basis="seen",
                       notes=notes + _picked_notes(bar), reply=REPLY_PROVIDER_HAS_NONE.format(which=which),
                       fix_action=_fix_action(served_as, tf) if stored else None)

    # 7. Which bar is compared. The member's, unless it could not be the provider's bar by construction:
    # Heikin-Ashi values, a bar that was still forming (by the clock, not by the flag alone), or a line chart's
    # close that agrees and so cannot settle the rest of the bar. Then it is the stored bar.
    forming = bar["forming"] and (reported_at is None or reported_at < finished_at)
    if bar["forming"] and not forming:
        notes.append(NOTE_SENT_LATE)
    # A forming bar's high only rises and its low only falls: a high above the final one, or a low below it,
    # is a difference in what the member saw, whatever else was still changing.
    past_final = [k for k in ("h", "l") if forming and not bar["ha"] and not close_only and k in seen_differs
                  and (seen[k] > provider[k] if k == "h" else seen[k] < provider[k])]
    if bar["ha"]:
        basis = "stored"
    elif forming:
        basis = "seen" if past_final else "stored"
    elif close_only:
        basis = "seen" if seen_differs else "stored"
    else:
        basis = "seen"

    if basis == "stored":
        why = ((bar["ha"], NOTE_HA, NOTE_HA_NO_COPY), (forming, NOTE_FORMING, NOTE_FORMING_NO_COPY),
               (close_only and not bar["ha"] and not forming, NOTE_CLOSE_ONLY, NOTE_CLOSE_ONLY_NO_COPY))
        notes += [(with_copy if stored else without) for on, with_copy, without in why if on]
        if stored is None:      # nothing here to compare instead: no verdict on the bar, no reply, no fix line
            return _answer(bar, now, NOT_AUDITABLE, "no_copy", headline=HEADLINES["no_copy"], columns=columns,
                           notes=notes + _picked_notes(bar))
        ours, ours_differs = stored, stored_differs
    else:
        ours, ours_differs = seen, (past_final or seen_differs)
        if past_final:
            notes.append(NOTE_FORMING_HL)
        if stored_differs:
            notes.append(NOTE_STORED_DIFFERS.format(fields=_listed(said["stored"], stored_differs)))
        elif stored and ours_differs:
            notes.append(NOTE_STORED_MATCHES)

    # 8. The verdict. A match: the close was compared and no cell of the compared bar prints differently.
    # Small: cells differ in print and every one of them is inside the tolerance.
    verdict = DIFFERENCE if ours_differs else MATCH
    small = bool(ours_differs) and all(_is_small(k, _value(ours, k), _value(provider, k)) for k in ours_differs)
    if small:
        notes.append(_small_note(provider, ours_differs))
    if not bar["ha"] and not close_only:
        ratio = _same_ratio(seen, provider)
        if ratio:
            notes.append(NOTE_RATIO.format(r=ratio))
    if corrected:
        notes.append(NOTE_CORRECTION)
    notes += _picked_notes(bar)

    if verdict == MATCH:
        extra = (REPLY_EXTRA_HA if bar["ha"] else "") + (REPLY_EXTRA_FORMING if forming else "")
        reply = REPLY_MATCH.format(which=which, values=_all_values(said["provider"]), extra=extra)
    else:
        reply = (REPLY_SMALL if small else REPLY_DIFFERENCE).format(
            we=REPLY_WE[basis], ours=_listed(said[basis], ours_differs),
            theirs=_listed(said["provider"], ours_differs), which=which)

    # The fix line: only on a real difference, and only when the bar THIS SERVER stores is itself really off.
    stored_is_off = stored is not None and any(
        not _is_small(k, _value(stored, k), _value(provider, k)) for k in stored_differs)
    fix_action = _fix_action(served_as, tf) if verdict == DIFFERENCE and not small and stored_is_off else None
    return _answer(bar, now, verdict, "", headline=HEADLINES["small" if small else verdict], columns=columns,
                   basis=basis, notes=notes, reply=reply, fix_action=fix_action, small=small)


def reported_seconds(stamp: Any) -> float | None:
    """When a report was made, from its stored creation time ("2026-12-22 15:31:07.123456", UTC), as seconds
    since 1970. None for a stamp that cannot be read."""
    if _number(stamp):
        return float(stamp)
    if not isinstance(stamp, str):
        return None
    try:
        at = datetime.fromisoformat(stamp.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return (at if at.tzinfo else at.replace(tzinfo=timezone.utc)).timestamp()


def check_ticket_bar(ticket_id: str, bar: dict, *, now: float | None = None, reported_at: float | None = None) -> dict:
    """`check_bar` for a report, with the 60 second memory: a second press on the same report within a minute
    gets the first answer back (its `checked_at` says when it was made) and reads nothing. Only an answer that
    came from a finished check is kept; "busy", "did not answer" and "still forming" are asked again.
    `reported_at`: when the report was made (reported_seconds of its creation time)."""
    moment = time.time() if now is None else float(now)
    name = str(ticket_id)
    with _kept_lock:
        held = _kept.get(name)
        if held and 0 <= moment - held[0] < KEPT_SECONDS:
            return held[1]
    answer = check_bar(bar, now=now, reported_at=reported_at)
    if answer["verdict"] in KEPT_VERDICTS:
        with _kept_lock:
            _kept[name] = (moment, answer)
            _kept.move_to_end(name)
            while len(_kept) > KEPT_RESULTS:
                _kept.popitem(last=False)
    return answer


def forget_kept() -> None:
    """Drop the kept answers (tests)."""
    with _kept_lock:
        _kept.clear()
