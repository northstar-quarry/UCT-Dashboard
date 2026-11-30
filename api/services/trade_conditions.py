"""SIP trade-condition eligibility — keep ghost prints out of the live candle.

The consolidated tapes (CTA for NYSE-listed, UTP for Nasdaq-listed) tag every
print with sale-condition codes. The SIP spec says which conditions are eligible
to update the LAST SALE and the session HIGH/LOW. Professional charts
(TC2000/TradingView) drop the ineligible ones so the tape's odd-lots, out-of-
sequence prints, form-T/extended-hours prints, average/derivatively-priced trades,
and corrected prints never move the last price or throw a "ghost wick" the stock
never actually traded.

Our developing intraday candle is built CLIENT-SIDE from raw trade ticks off two
feeds (Massive stock WS `T` events — primary; Finnhub trade WS — fallback), and
neither was consulting the condition array. This module is the single source of
truth for "may this print move last / high-low?" used at both ingest points.

Authority model (safe by default):
  • On startup we best-effort fetch the provider's OWN `update_rules` for every
    stock trade condition (Massive is Polygon-compatible: GET /v3/reference/
    conditions). That is the authoritative, always-correct, future-proof map.
  • Until/unless that loads we use a hardcoded fallback built from the published
    SIP consolidated-tape rules (the same condition IDs Massive documents).
  • classify() returns (True, True) — fully eligible — for an empty/missing
    condition list, an unknown code, or when the filter is disabled. So a real
    round-lot trade is NEVER hidden; the worst case is "no filtering" (status
    quo), and any residual ghost still self-heals via the server reconciliation.

Kill-switch: TRADE_CONDITION_FILTER_ENABLED=0 disables all filtering.
"""

from __future__ import annotations

import logging
import os
import threading

log = logging.getLogger(__name__)

# Default ON (2026-11-10). It went default-OFF after the 2026-07-16 extended-hours
# incident (filtering Form-T froze the post-market last-price cache); the Form-T /
# extended-hours codes are now exempt by id AND by name (_SESSION_CODES,
# _is_session_condition), the flag has been armed on web since, and the server
# push stream is the single source of the live candle — so the correct behaviour
# is the default. Kill-switch: TRADE_CONDITION_FILTER_ENABLED=0.
FILTER_ENABLED = os.environ.get("TRADE_CONDITION_FILTER_ENABLED", "1") == "1"

# Extended-hours session-classification codes — NOT print-quality defects. A
# post-market trade is Form T (12); a late-reported ext print is 13. During
# extended hours EVERY print carries one, so filtering them here freezes the
# whole session. RTH-vs-extended is a CLIENT decision (the Regular/Extended
# toggle already gates ext prints by time), so this module must never drop them
# — they are stripped from the ineligible sets whether hardcoded or provider-loaded.
#
# This was the 2026-07-16 NFLX incident: Form-T got filtered → the post-market
# last-price cache froze and the live candle flickered. The IDs below protect the
# hardcoded fallback; the provider-load path ALSO protects by NAME (see
# _is_session_condition) so a differently-numbered Form-T on the feed can never
# re-freeze the session.
_SESSION_CODES = frozenset({12, 13})

# Name markers that identify a session-classification (extended-hours / Form-T)
# condition regardless of its numeric ID. Matched case-insensitively against the
# provider's condition `name`. Deliberately narrow: "out of sequence" alone is a
# genuine ghost (ids 32/33) and must stay filtered — only the extended-session
# markers below exempt a code. Polygon names: 12 "Form T", 13 "Extended Trading
# Hours (Sold Out Of Sequence)".
_SESSION_NAME_MARKERS = ("form t", "extended")


def _is_session_condition(name: str) -> bool:
    """True if a provider condition NAME denotes the extended-hours session
    (Form-T / extended trading hours) — those ride EVERY ext print, so they must
    never be treated as ineligible or the whole session freezes."""
    n = (name or "").lower()
    return any(m in n for m in _SESSION_NAME_MARKERS)


def _parse_provider_rules(results) -> tuple[set[int], set[int]]:
    """Pure parse of the provider's condition list → (hl_ineligible, last_ineligible).
    The two-set shape every existing caller reads; `_parse_provider_rules3` adds the volume set."""
    hl, last, _vol = _parse_provider_rules3(results)
    return hl, last


def _parse_provider_rules3(results) -> tuple[set[int], set[int], set[int]]:
    """Pure parse of the provider's condition list → (hl_ineligible, last_ineligible, vol_ineligible).

    ⭐ (2026-11-25, the candle-accuracy audit, class 1) `updates_volume` too: the vendor's minute
    aggregates (AM, REST) add a print's size only when its conditions update consolidated volume, so a
    developing bar that summed every print counted sizes the vendor's own final bar leaves out (the
    market centers' official open / close reports, a corrected consolidated close) until that minute's
    AM replaced it.

    Extracted from load_from_provider so the session-code exemption is unit-
    testable without a live HTTP call. Session-classification codes are removed
    by BOTH their hardcoded SIP ids (_SESSION_CODES) AND any code the provider
    NAMES as Form-T / extended-hours — belt and suspenders against the freeze.
    """
    hl: set[int] = set()
    last: set[int] = set()
    vol: set[int] = set()
    session_ids: set[int] = set(_SESSION_CODES)
    for cond in results or []:
        cid = cond.get("id")
        if cid is None:
            continue
        try:
            cid = int(cid)
        except (TypeError, ValueError):
            continue
        if _is_session_condition(cond.get("name")):
            session_ids.add(cid)
        rules = (cond.get("update_rules") or {}).get("consolidated") or {}
        if rules.get("updates_high_low") is False:
            hl.add(cid)
        if rules.get("updates_open_close") is False:
            last.add(cid)
        if rules.get("updates_volume") is False:
            vol.add(cid)
    # Never filter the extended session (by id OR by name) — the freeze guard.
    hl -= session_ids
    last -= session_ids
    vol -= session_ids
    return hl, last, vol

# Fallback sets (Massive/Polygon numeric condition IDs — see the Stock Trade
# Conditions reference). A condition here means a print carrying it must NOT move
# that metric. Derived from the SIP consolidated-tape update_rules; the runtime
# provider fetch below replaces these with the authoritative live values.
#
#   updates_high_low = FALSE (don't extend the developing bar's high/low). Form-T
#   (12/13) are EXCLUDED via _SESSION_CODES — extended hours is a client decision:
#     2  Average Price Trade      7  Cash Sale            10 Derivatively Priced
#     15 MC Official Close        16 MC Official Open      20 Next Day
#     21 Price Variation          22 Prior Reference Price 29 Seller
#     32 Sold (Out of Seq)        33 Sold (Out of Seq)     37 Odd Lot Trade
#     38 Corrected Consol Close   46 Contingent Trade      52 Contingent Trade
#     53 Qualified Contingent
_HL_INELIGIBLE_FALLBACK = frozenset(
    {2, 7, 10, 15, 16, 20, 21, 22, 29, 32, 33, 37, 38, 46, 52, 53}
)
#   updates_open_close = FALSE (don't move the last price / candle close):
#     same as above minus the official open/close prints (15/16 DO set last) plus
#     30 Sold Last (a late print that can mark a high/low but is not the "last").
_LAST_INELIGIBLE_FALLBACK = frozenset(
    {2, 7, 10, 16, 20, 21, 22, 29, 30, 32, 33, 37, 46, 52, 53}
)
#   ⭐ (2026-11-30, the 09:30 candle) 16 MC Official Open is NOT a last/open print: the vendor's table says
#   updates_open_close FALSE, and its AM open for AEHR 2026-11-30 09:30 was the opening CROSS (45.00, codes 9/17),
#   while a 4-share "official open" report (45.15, code 16) printed 0.4 s before it and became our forming open.
#   15 MC Official Close keeps its old fallback row until the closing minute is checked against the vendor's AM.
#   updates_volume = FALSE (the print's size is not part of the bar's volume): reports that are not a
#   trade of their own size in the minute they are stamped (SIP consolidated rules, the codes
#   Massive/Polygon publish with updates_volume false; the runtime provider load is the authority):
#     15 MC Official Close        16 MC Official Open      38 Corrected Consol Close
#   An odd lot (37), an out-of-sequence or an average-price print DOES add its size (true trades).
_VOL_INELIGIBLE_FALLBACK = frozenset({15, 16, 38})

#: ⭐ PINNED OUT OF HIGH/LOW, WHATEVER THE VENDOR'S TABLE SAYS (2026-11-26, the spike probe). The vendor counts these
#: toward a bar's high/low (its aggregates carried the SPY 2025-12-22 15:00 low from one derivatively priced TRF print,
#: the 2026-08-28 15:00 high from out-of-sequence and contingent TRF prints, the RDDT 2024-05-20 13:30 low from trades
#: reported four hours late); TradingView, and the fallback above, do not. Their size still counts (volume), their
#: price never makes a wick. This also moves some one-cent extremes, which is the point.
#: They are pinned out of the last price (open/close) too: bars are stretched to include their open and close
#: (`_derive`, `fold_minutes`), so a pinned print that could still set the close would keep its wick (#2825 review).
#:   10 Derivatively Priced   32 / 33 Sold (Out of Sequence)   52 Contingent Trade   53 Qualified Contingent Trade
_HL_PINNED = frozenset({10, 32, 33, 52, 53})

_lock = threading.Lock()
_hl_ineligible: set[int] = (set(_HL_INELIGIBLE_FALLBACK) | _HL_PINNED) - _SESSION_CODES
_last_ineligible: set[int] = (set(_LAST_INELIGIBLE_FALLBACK) | _HL_PINNED) - _SESSION_CODES
_vol_ineligible: set[int] = set(_VOL_INELIGIBLE_FALLBACK) - _SESSION_CODES
_loaded_from_provider = False
#: The extended-session codes (Form T / extended hours): by id, plus any code the provider NAMES so once loaded.
_session_ids: set[int] = set(_SESSION_CODES)


def _session_ids_from(results) -> set[int]:
    out = set(_SESSION_CODES)
    for cond in results or []:
        try:
            if _is_session_condition(cond.get("name")):
                out.add(int(cond.get("id")))
        except (TypeError, ValueError):
            continue
    return out


# Feeds whose condition codes ARE the SIP/Massive numeric table. Finnhub numbers
# its own codes (a different table), so classifying them against the SIP ids
# would hide real trades and keep ghosts at random (D10). Anything not listed
# here is treated as unclassifiable => fully eligible (the safe default).
_SIP_SOURCES = frozenset({"sip", "massive"})


def classify(conditions, source: str = "sip") -> tuple[bool, bool]:
    """Return (updates_high_low, updates_last) for a trade's condition list (see classify3)."""
    hl_ok, last_ok, _vol_ok = classify3(conditions, source)
    return hl_ok, last_ok


#: The regular session of a trading day as unix-ms [open, close), from the NYSE calendar (early closes included).
_SESSION_WINDOWS: dict = {}


def _regular_session_window(ts_ms: int):
    from datetime import datetime, time as _time
    from zoneinfo import ZoneInfo
    et = ZoneInfo("America/New_York")
    d = datetime.fromtimestamp(ts_ms / 1000.0, et).date()
    hit = _SESSION_WINDOWS.get(d)
    if hit is None:
        try:
            from api.services import session_calendar
            if not session_calendar.is_trading_day(d):
                hit = (0, 0)
            else:
                close = session_calendar.close_time(d)
                open_ms = int(datetime.combine(d, _time(9, 30), et).timestamp() * 1000)
                close_ms = (int(close.timestamp() * 1000) if close is not None
                            else int(datetime.combine(d, _time(16, 0), et).timestamp() * 1000))
                hit = (open_ms, close_ms)
        except Exception:  # noqa: BLE001 - no calendar: never call a print "in session" (the old behaviour), and
            return (0, 0)  # do not cache it: the next print asks the calendar again (review of #3474)
        if len(_SESSION_WINDOWS) > 64:
            _SESSION_WINDOWS.clear()
        _SESSION_WINDOWS[d] = hit
    return hit


def in_regular_session(ts_ms) -> bool:
    """True when unix-ms `ts_ms` falls inside its trading day's regular session (09:30 to the calendar close)."""
    try:
        t = int(ts_ms)
    except (TypeError, ValueError):
        return False
    lo, hi = _regular_session_window(t)
    return lo <= t < hi


def classify3(conditions, source: str = "sip", ts_ms=None) -> tuple[bool, bool, bool]:
    """Return (updates_high_low, updates_last, updates_volume) for a trade's condition list.

    ⭐ `ts_ms` (the trade's own timestamp, 2026-11-30, the 09:30 candle): a Form T / extended-hours print (_SESSION_CODES
    and any code the provider names so) stamped INSIDE the regular session is a trade executed outside it and reported
    late (pre-market trades reported at 09:30): the vendor's table says it updates neither open/close nor high/low, and
    its AM bars leave it out, so it moves neither here. Outside the session it stays fully eligible (every extended
    print carries one: the freeze guard above). Measured: 6 of 12 names opened 2026-11-30 09:30 at such a print, and
    AMD's forming high reached 434.70 on one, then fell back to the AM's 434.65. Without `ts_ms`: as before.

    `source` names the feed the codes came from. Only SIP/Massive codes are
    classified; codes from another feed (e.g. "finnhub") return (True, True).

    A print is eligible for a metric unless one of its conditions forbids it (the
    most-restrictive condition wins — matches the SIP rule). Empty/missing
    conditions, unknown codes, or a disabled filter => fully eligible (True, True),
    so we never suppress a genuine trade.
    """
    if not FILTER_ENABLED or not conditions or source not in _SIP_SOURCES:
        return True, True, True
    hl_ok = True
    last_ok = True
    vol_ok = True
    for c in conditions:
        try:
            ci = int(c)
        except (TypeError, ValueError):
            # Non-numeric code (e.g. a lettered feed) we don't recognize — leave
            # the trade eligible rather than risk hiding real price action.
            continue
        if ci in _hl_ineligible:
            hl_ok = False
        if ci in _last_ineligible:
            last_ok = False
        if ts_ms is not None and ci in _session_ids and in_regular_session(ts_ms):
            hl_ok = False
            last_ok = False
        if ci in _vol_ineligible:
            vol_ok = False
        if not hl_ok and not last_ok and not vol_ok:
            break
    return hl_ok, last_ok, vol_ok


def load_from_provider() -> None:
    """Best-effort replace the fallback sets with the provider's authoritative
    `update_rules`. One-shot, blocking (call off the request path — e.g. a startup
    daemon thread). Any failure keeps the safe fallback in place.
    """
    global _hl_ineligible, _last_ineligible, _vol_ineligible, _loaded_from_provider, _session_ids
    if _loaded_from_provider or not FILTER_ENABLED:
        return
    key = os.environ.get("MASSIVE_API_KEY", "")
    if not key:
        return
    try:
        import httpx

        url = (
            "https://api.massive.com/v3/reference/conditions"
            f"?asset_class=stocks&data_type=trade&limit=1000&apiKey={key}"
        )
        r = httpx.get(url, timeout=10.0)
        r.raise_for_status()
        results = r.json().get("results", []) or []
        # The provider's rules are RTH-consolidated, so they mark Form-T /
        # extended-hours ineligible. _parse_provider_rules strips those (by id AND
        # by name) — extended hours is a client decision, never dropped here.
        hl, last, vol = _parse_provider_rules3(results)
        if hl or last:
            with _lock:
                _hl_ineligible = set(hl) | _HL_PINNED      # the pinned codes stay out of high/low (see _HL_PINNED)
                _last_ineligible = set(last) | _HL_PINNED    # nor the close: a close stretches the bar's high/low
                _vol_ineligible = vol
                _session_ids = _session_ids_from(results)
                _loaded_from_provider = True
            log.info(
                "[trade_conditions] loaded authoritative rules: "
                "%d high/low-ineligible, %d last-ineligible, %d volume-ineligible codes",
                len(hl),
                len(last),
                len(vol),
            )
    except Exception as e:  # noqa: BLE001 — never let this break startup
        log.warning("[trade_conditions] provider load failed, using fallback: %s", e)


def start_background_load() -> None:
    """Spawn the one-shot provider load in a daemon thread (non-blocking startup)."""
    if not FILTER_ENABLED:
        return
    threading.Thread(target=load_from_provider, name="trade-cond-load", daemon=True).start()


def status() -> dict:
    """Diagnostics for the startup fingerprint / an admin probe."""
    return {
        "enabled": FILTER_ENABLED,
        "loaded_from_provider": _loaded_from_provider,
        "hl_ineligible_count": len(_hl_ineligible),
        "hl_pinned": sorted(_HL_PINNED),
        "last_ineligible_count": len(_last_ineligible),
        "vol_ineligible_count": len(_vol_ineligible),
    }
