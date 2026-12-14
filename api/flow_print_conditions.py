"""flow_print_conditions.py — per-print OPRA condition codes for ONE contract.

WHY THIS EXISTS
---------------
⛔ **`flow.db` HAS NO CONDITION-CODE COLUMN.** The codes live only on the live WS
message and on Massive REST. So the alert drill-down cannot say "this print at
11:15:02 was a spread leg" from the database: it has to re-read the tape, the
same way `backfill_rest.py` re-reads it to heal a side at exact-ns.

What the database DOES carry is `massive_processor`'s CLUSTER tag in `Type`
(`ML/`, size-weighted by `ML_MIN_SIZE_FRAC`). That is the floor this module
improves on, never replaces:

  * **Always available, from flow.db:** "this aggregate is multi-leg".
  * **This module, when the vendor answers:** "which prints, and how much of the
    premium".

⭐ SO EVERY FAILURE PATH RETURNS None AND THE CALLER FALLS BACK TO THE CLUSTER
TAG. A missing key, a vendor 500, a timeout, a contract with no prints: the
receipt still renders and still warns, it just warns coarsely. A drill-down that
500s because a third party is slow would be a worse product than one that says
"multi-leg" without a breakdown.

⛔ THE CANCEL SET HERE IS THE WHOLE 201-207, DELIBERATELY. `updates_volume ==
false` is the vendor's own definition of a cancel and it is exactly those seven.
Three files in this repo hardcode a narrower set (`build_gap_fill_csv.py` omits
206; `build_patches.py` and `flow_heal_enrich.py` omit 202, 204 and 206), which
is a live defect and the §7 open item. New code does not inherit it. ⚠️ 208
(OPNL, "Opening Trade and Late") has `updates_volume: true`: it is a valid late
report and must NOT be dropped.

⚠️ 209 (AUTO) IS ON NEARLY EVERY TRADE AND IS NOT A SWEEP CODE. It is
informational. 219 (ISOI) is the sweep marker. 248 (EXHT) is an extended-hours
trade, NOT multi-leg: the multi-leg block is 232-247 complete.

⚠️ The cache is a CACHE, not a correctness guard, so a second web process
doubling it is harmless (contrast the per-process locks CLAUDE.md lists).
"""
from __future__ import annotations

import concurrent.futures
import logging
import os
import threading
import time
import urllib.parse
from datetime import datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

_ET = ZoneInfo("America/New_York")

API_KEY = os.environ.get("MASSIVE_API_KEY", "")

#: ⛔ The vendor's own cancel definition: `update_rules.consolidated.updates_volume
#: == false` is exactly 201-207. Pulled live from
#: `/v3/reference/conditions?asset_class=options` on 2026-11-30 (33 codes).
CANCEL = frozenset(range(201, 208))

#: 232-247, complete. 248 is EXHT and is NOT one of these.
MULTI_LEG = frozenset(range(232, 248))

#: 227-231 (SLAN/SLAI/SLCN/SLCI/SLFT).
SINGLE_LEG = frozenset(range(227, 232))

ISO = 219          # ISOI, the real sweep marker
AUTO = 209         # informational, on nearly every print, NEVER a sweep tell
EXHT = 248         # extended-hours trade

#: A closed session is immutable, so its answer can be held a long time. Today's
#: is still growing, so it cannot.
TTL_CLOSED_S = 12 * 3600
TTL_TODAY_S = 60

_CACHE: dict[tuple[str, str], tuple[float, Optional[list]]] = {}
_CACHE_LOCK = threading.Lock()
_CACHE_MAX = 512


def enabled() -> bool:
    """A key is the only requirement. There is no feature flag: the caller's
    flag already gates whether the receipt is reachable at all, and a second
    switch here would only create a state where the page loads and silently
    refuses to explain itself."""
    return bool(API_KEY)


def occ_symbol(symbol: str, cp: str, strike, exp_mdy: str) -> str:
    """`NVDA C 950 6/18/2027` to `O:NVDA270618C00950000`.

    Same construction as `backfill_rest._occ`, kept here rather than imported so
    a member-facing read does not pull in the backfill module's sqlite and
    threadpool imports.
    """
    m, d, y = [int(x) for x in str(exp_mdy).replace("-", "/").split("/")]
    c = "C" if str(cp).upper().startswith("C") else "P"
    k = int(round(float(strike) * 1000))
    return f"O:{str(symbol).upper().strip()}{y % 100:02d}{m:02d}{d:02d}{c}{k:08d}"


def _et_day_bounds_ns(date_iso: str) -> tuple[int, int]:
    """The whole ET calendar day in epoch ns.

    ⭐ The WHOLE day, not 09:30-16:00: condition 248 (EXHT) exists, so a session
    window would silently drop the extended-hours prints this module is partly
    here to identify.
    """
    day = datetime.strptime(date_iso, "%Y-%m-%d").date()
    start = datetime(day.year, day.month, day.day, 0, 0, 0, tzinfo=_ET)
    end = start + timedelta(days=1)
    return int(start.timestamp() * 1e9), int(end.timestamp() * 1e9) - 1


def _http_json(path: str) -> Optional[dict]:
    """One page of Massive's answer through the adapter (`api/services/massive.py`, the one module that holds the
    vendor's host and adds the key), or None. Imported here: it pulls in `httpx`, which the flow-worker container
    does not have, and this module must stay importable there (the read then answers None)."""
    try:
        from api.services.massive import _get_client
        return _get_client().get_rest_json(path, timeout=12.0)
    except Exception:  # noqa: BLE001 - a vendor problem is a None, never a 500 here
        return None


def _fetch_raw(occ: str, start_ns: int, end_ns: int) -> Optional[list]:
    """Every print for the contract over the window, ascending, paginated."""
    if not API_KEY:
        return None
    out: list = []
    page = (f"/v3/trades/{urllib.parse.quote(occ)}"
            f"?timestamp.gte={start_ns}&timestamp.lte={end_ns}"
            f"&limit=50000&sort=timestamp&order=asc")
    for _ in range(20):  # page guard, same as backfill_rest
        d = _http_json(page)
        if d is None:
            # A failed page mid-walk would make a PARTIAL day look complete, and
            # a partial day understates the multi-leg share. Nothing is better.
            return None
        out.extend(d.get("results") or [])
        page = d.get("next_url")
        if not page:
            break
    return out


def _as_conditions(raw) -> tuple[int, ...]:
    """⛔ THE WHOLE ARRAY, NEVER `conds[0]`. Keeping only the first code is the
    exact bug that silently hid cancel, ISO and multi-leg codes in the live path
    until `RawTrade.conditions` became a tuple."""
    if raw is None:
        return ()
    if isinstance(raw, (int, float)):
        return (int(raw),)
    try:
        return tuple(int(c) for c in raw)
    except (TypeError, ValueError):
        return ()


def classify(conditions) -> dict:
    """One print's condition array, read."""
    cs = set(_as_conditions(conditions))
    return {
        "conditions": sorted(cs),
        "is_cancel": bool(cs & CANCEL),
        "is_multi_leg": bool(cs & MULTI_LEG),
        "is_single_leg": bool(cs & SINGLE_LEG),
        "is_iso": ISO in cs,
        "is_extended_hours": EXHT in cs,
    }


def contract_prints(symbol: str, cp: str, strike, exp_mdy: str,
                    date_iso: str) -> Optional[list[dict]]:
    """Every non-cancelled print for one contract on one ET day, classified.

    Returns None whenever the tape cannot be read, so the caller falls back to
    flow.db's cluster `ML/` tag. Cancelled prints are dropped here, so a caller
    can sum what it gets without re-deriving the cancel set (which is how the
    three divergent copies of it happened).
    """
    try:
        occ = occ_symbol(symbol, cp, strike, exp_mdy)
    except (ValueError, TypeError, AttributeError):
        return None

    key = (occ, date_iso)
    today = datetime.now(_ET).date().isoformat()
    ttl = TTL_TODAY_S if date_iso >= today else TTL_CLOSED_S

    with _CACHE_LOCK:
        hit = _CACHE.get(key)
        if hit and (time.time() - hit[0]) < ttl:
            return hit[1]

    try:
        start_ns, end_ns = _et_day_bounds_ns(date_iso)
    except ValueError:
        return None

    raw = _fetch_raw(occ, start_ns, end_ns)
    if raw is None:
        return None

    prints: list[dict] = []
    for t in raw:
        tags = classify(t.get("conditions"))
        if tags["is_cancel"]:
            continue  # not real volume, never real premium
        size = int(t.get("size") or 0)
        price = float(t.get("price") or 0.0)
        prints.append({
            "ts_ns": int(t.get("sip_timestamp") or 0),
            "price": price,
            "size": size,
            "premium": size * price * 100.0,
            "exchange": t.get("exchange"),
            **tags,
        })

    with _CACHE_LOCK:
        if len(_CACHE) >= _CACHE_MAX:
            _CACHE.clear()  # a cache, not a ledger: dropping it costs one refetch
        _CACHE[key] = (time.time(), prints)
    return prints


def summarize(prints: Optional[list[dict]]) -> Optional[dict]:
    """The numbers the drill-down band needs, or None.

    ⭐ PREMIUM, not just size, because premium is the starker number and the one
    the alert itself quotes. Measured on the vendor's own unusual-activity feed
    for 2026-11-27: multi-leg was 20.0% of prints, 71.1% of size and **89.6% of
    premium**. A band that reports only a print count understates it fourfold.
    """
    if prints is None:
        return None
    n = len(prints)
    if n == 0:
        return {"prints": 0, "ml_prints": 0, "ml_size_pct": 0.0,
                "ml_premium_pct": 0.0, "ml_premium": 0.0, "premium": 0.0,
                "size": 0, "ml_size": 0, "iso_prints": 0}

    ml = [p for p in prints if p["is_multi_leg"]]
    size = sum(p["size"] for p in prints)
    prem = sum(p["premium"] for p in prints)
    ml_size = sum(p["size"] for p in ml)
    ml_prem = sum(p["premium"] for p in ml)
    return {
        "prints": n,
        "size": size,
        "premium": prem,
        "ml_prints": len(ml),
        "ml_size": ml_size,
        "ml_premium": ml_prem,
        "ml_size_pct": (ml_size / size * 100.0) if size else 0.0,
        "ml_premium_pct": (ml_prem / prem * 100.0) if prem else 0.0,
        "iso_prints": sum(1 for p in prints if p["is_iso"]),
    }


def cluster_is_multi_leg(flow_type: Optional[str]) -> bool:
    """The FALLBACK, straight off flow.db's `Type`.

    `massive_processor` writes `ML/` for a cluster whose multi-leg prints carry
    at least `ML_MIN_SIZE_FRAC` of its size. This is always available and needs
    no vendor call, so it is what the band renders when `contract_prints()`
    returns None.
    """
    return str(flow_type or "").upper().startswith("ML/")


# ---------------------------------------------------------------------------
# Type, side, and the quote that decides it
# ---------------------------------------------------------------------------

#: How many prints get a quote lookup on one page build. Each side costs ONE
#: `/v3/quotes` call, so this is a LATENCY budget, not a correctness knob.
#: Measured on NVDA 150C 2/19/2027, session 2026-12-04 (3,644 prints, $51.35M):
#: the top 120 by premium carry just over half the premium, and the >=$10K slice
#: (616 prints) carries 83.7%. Siding every print would be 3,644 vendor calls on
#: a member's page load, which is why the budget exists and why it is spent on
#: the biggest prints rather than the first ones.
SIDE_LOOKUP_CAP = 120

#: Option prices are quoted in cents, so a strict float `==` would read an exact
#: at-the-ask print as MID the moment the vendor's JSON round-trips 11.45 to
#: 11.449999999999999.
_TICK_EPS = 1e-6

_SIDE_POOL_WORKERS = 8

#: (occ, date_iso) -> (fetched_at, cap_used, {ts_ns: (bid, ask)})
_SIDE_CACHE: dict[tuple[str, str], tuple[float, int, dict]] = {}
_SIDE_CACHE_LOCK = threading.Lock()

#: The five places a print can land. Ordered worst-bid to best-ask for display.
SIDE_CODES = ("AA", "A", "MID", "B", "BB")

#: ⛔ The ONLY two that mean a direction. See `classify_side`.
DIRECTIONAL_SIDES = ("AA", "BB")


def classify_side(price, bid, ask) -> Optional[str]:
    """Where one print hit the quote: AA, A, MID, B, BB, or None.

    ⛔ AA AND BB ARE THE ONLY DIRECTIONAL READS. That is a house rule with a
    reason, not caution for its own sake: at-the-bid is NOT automatically a
    sell. A market maker filling at the bid, a leg of a spread, and a seller
    hitting the bid are the same print from here. So `A` and `B` are REPORTED
    and never counted as direction, and `MID` is reported as itself rather than
    forced to the nearer side. Anything that computes a side-accuracy percentage
    over A and B is measuring noise.

    ⚠️ Returns None when there is no usable two-sided quote. That is a real
    answer and is NOT the same as MID: an unquoted print is not a mid print, and
    the caller must keep the two apart.
    """
    try:
        p = float(price)
        b = float(bid)
        a = float(ask)
    except (TypeError, ValueError):
        return None
    if not (p > 0 and b > 0 and a > 0) or a < b:
        return None
    if p > a + _TICK_EPS:
        return "AA"
    if p >= a - _TICK_EPS:
        return "A"
    if p < b - _TICK_EPS:
        return "BB"
    if p <= b + _TICK_EPS:
        return "B"
    return "MID"


def print_type(p: dict) -> str:
    """SWEEP, BLOCK or SPREAD for one already-classified print.

    ⭐ NO VENDOR CALL. Every tag this reads was put on the print by `classify()`
    when the tape was fetched, so the Type column costs nothing beyond the
    rendering. It was absent from the receipt for a while because it was assumed
    to need flow.db; it never did.

    ⛔ SPREAD WINS over SWEEP. A multi-leg print that also carries the ISO marker
    is a leg of a spread that swept, and handing a reader the word SWEEP for a
    print that is not a directional bet is exactly the misread the receipt
    exists to prevent.

    ⚠️ 209 (AUTO) rides on nearly every print and is NOT a sweep tell, which is
    why the fallback here is BLOCK and is not derived from it.
    """
    if p.get("is_multi_leg"):
        return "SPREAD"
    if p.get("is_iso"):
        return "SWEEP"
    return "BLOCK"


#: ⛔⛔ KEEP IN SYNC WITH `massive_processor.py`. These two numbers and the
#: five-step ladder in `cluster_type` are the ALERT's own classifier; the whole
#: point of porting them here is that the receipt and the card say the same word
#: about the same order. Change one copy and the receipt starts arbitrating the
#: card on a difference that is an accident rather than a finding.
SWEEP_BREADTH_OVERRIDE = 4
ML_MIN_SIZE_FRAC = 0.20


def cluster_type(group: Optional[list[dict]]) -> str:
    """SWEEP, BLOCK or SPREAD for a GROUP of fills -- the alert's own ladder.

    ⛔⛔ THE DEFECT THIS EXISTS FOR, measured on the CRM $165 PUT 1/15/27 alert
    of 2026-12-14. The card said SWEEP; the receipt said Block on the very row
    the card was about -- 61 fills, 3,669 lots, one price, $2.73M. Both were
    reading the same tape. The receipt was using `print_type`, which is a
    PER-PRINT reading and knows only two of the five steps below, so every
    cross-venue sweep that does not happen to carry condition 219 fell through
    to BLOCK. Handing a reader the word "Block" for the sweep they tapped
    through to see is the exact misread this page exists to prevent.

    ⭐ EXCHANGE BREADTH IS THE WHOLE MISSING HALF, and it was never missing from
    the DATA -- `contract_prints` has put `exchange` on every print since it was
    written. Steps 3 and 5 are the ones that catch a real sweep, because an
    intermarket sweep is defined by spanning venues and most of them never carry
    219. One order cannot trade on four exchanges at one instant.

    ⛔ SPREAD STILL WINS, and by SIZE, not by presence. A 16-lot multi-leg
    sliver must not void a 1,891-lot sweep's type (the 10/2 AVGO 355C case that
    put `ML_MIN_SIZE_FRAC` in the processor), and a multi-leg print that also
    carries the ISO marker is a leg of a spread that swept, never a directional
    SWEEP.

    ⚰️⚰️ THIS DOCSTRING CALLED THE WALKED-BOOK DISAGREEMENT "a reporting
    difference, by design" UNTIL 2026-12-14, AND THAT WAS WRONG. It is a defect,
    and the owner found it the same day on RBLX $77.5 CALL 1/15/27. The caller
    is what fixed it: `cluster_prints` now hands this function THE WHOLE ORDER
    (see `_order_bursts`), so a sweep that walked six price levels is six rows
    with ONE word between them. Pass this function a single price rung of a
    walked order and it will still answer BLOCK, correctly -- a rung is not an
    order, and the fix was never to teach the ladder to guess at one.
    """
    rows = [p for p in (group or []) if p is not None]
    if not rows:
        return "BLOCK"

    total = sum(int(p.get("size") or 0) for p in rows)
    ml = sum(int(p.get("size") or 0) for p in rows if p.get("is_multi_leg"))
    if ml > 0 and (total <= 0 or ml >= total * ML_MIN_SIZE_FRAC):
        return "SPREAD"
    if any(p.get("is_iso") for p in rows):
        return "SWEEP"
    # ⚠️ None is a real exchange id to `set` but not to the tape, so it is
    # dropped: counting it would let two unattributed prints fake a breadth of
    # one venue plus "unknown" and climb a step of the ladder on nothing.
    venues = {p.get("exchange") for p in rows if p.get("exchange") is not None}
    if len(venues) >= SWEEP_BREADTH_OVERRIDE:
        return "SWEEP"
    if any(p.get("is_single_leg") for p in rows):
        return "BLOCK"
    return "SWEEP" if len(venues) >= 2 else "BLOCK"


def _fetch_quote_at(occ: str, ns: int) -> Optional[tuple]:
    """The CONSOLIDATED NBBO at or just before `ns`, as (bid, ask), or None.

    ⭐ CONSOLIDATED, and that is the whole point. The live classifier sides
    prints off the Q-pool's PER-EXCHANGE books, which is the documented reason
    our side agrees with an external tape only about two thirds of the time: a
    print one venue sees below its bid can legitimately be at another's ask.
    This endpoint answers with the consolidated quote, so the receipt sides a
    print MORE accurately than the alert that linked to it. Same call
    `backfill_rest._fetch_quote_at` has been making for months.
    """
    if not API_KEY or int(ns or 0) <= 0:
        return None
    d = _http_json(f"/v3/quotes/{urllib.parse.quote(occ)}"
                   f"?timestamp.lte={int(ns)}&order=desc&sort=timestamp&limit=1")
    res = (d or {}).get("results") or []
    if not res:
        return None
    q = res[0]
    bid, ask = q.get("bid_price"), q.get("ask_price")
    if bid is None or ask is None:
        return None
    return (bid, ask)


def annotate(prints: Optional[list[dict]], occ: str, date_iso: str,
             cap: Optional[int] = None) -> Optional[list[dict]]:
    """Copy `prints` with `type` on every row and `side` on the biggest `cap`.

    ⛔ THE BIGGEST BY PREMIUM, NOT THE FIRST BY TIME. Spending a bounded budget
    on the first N would spend all of it on the pre-market one-lots: on the
    measured NVDA session, 42.5% of the rows are size-1 prints carrying 2.9% of
    the premium. Ranking by premium is what makes the budget honest.

    ⚠️ A print that was not looked up carries `side: None`, the SAME value as one
    whose quote could not be read. The renderer must therefore never print a
    word that means "no side existed"; it shows a dash and says in the footnote
    how many rows were priced. Two different silences that render identically
    are how a confident wrong answer gets built.

    ⭐ Never raises. A vendor failure costs the Side column and nothing else.
    """
    if prints is None:
        return None
    limit = SIDE_LOOKUP_CAP if cap is None else max(0, int(cap))

    out = [dict(p) for p in prints]
    for row in out:
        row["type"] = print_type(row)
        row["side"] = None
    if not out or limit == 0 or not API_KEY:
        return out

    ranked = sorted(range(len(out)),
                    key=lambda i: float(out[i].get("premium") or 0.0),
                    reverse=True)[:limit]

    # ⭐ A quote is a property of an INSTANT, so two prints at the same ns share
    # one lookup. The NVDA session has repeated timestamps (two prints at
    # 07:49:06), and fetching per ROW would pay twice for one answer.
    want_ns = sorted({int(out[i].get("ts_ns") or 0) for i in ranked})

    today = datetime.now(_ET).date().isoformat()
    ttl = TTL_TODAY_S if date_iso >= today else TTL_CLOSED_S
    key = (occ, date_iso)
    quotes: Optional[dict] = None
    with _SIDE_CACHE_LOCK:
        hit = _SIDE_CACHE.get(key)
        # ⚠️ A cache built with a SMALLER cap is a miss, not a hit. Reusing it
        # would hand the extra rows `side: None` and call it an answer.
        if hit and (time.time() - hit[0]) < ttl and hit[1] >= limit:
            quotes = hit[2]

    if quotes is None:
        quotes = {}
        try:
            with concurrent.futures.ThreadPoolExecutor(
                    max_workers=_SIDE_POOL_WORKERS) as pool:
                for ns, q in pool.map(lambda n: (n, _fetch_quote_at(occ, n)), want_ns):
                    if q is not None:
                        quotes[ns] = q
        except Exception:  # noqa: BLE001 - costs the column, never the page
            logger.warning("side lookup failed for %s %s", occ, date_iso,
                           exc_info=True)
            return out
        with _SIDE_CACHE_LOCK:
            if len(_SIDE_CACHE) >= _CACHE_MAX:
                _SIDE_CACHE.clear()  # a cache, not a ledger
            _SIDE_CACHE[key] = (time.time(), limit, quotes)

    for i in ranked:
        q = quotes.get(int(out[i].get("ts_ns") or 0))
        if q is not None:
            out[i]["side"] = classify_side(out[i].get("price"), q[0], q[1])
    return out


def side_summary(prints: Optional[list[dict]]) -> dict:
    """Premium by side, over the prints that actually carry one.

    ⛔ `graded_premium` IS AA AND BB ONLY. A, B and MID are reported as their own
    numbers so a reader can see how much of the money is ambiguous, and they are
    never folded into a bullish or bearish total. `ambiguous_premium` names that
    share out loud rather than leaving it to be inferred from a subtraction.
    """
    by: dict[str, float] = {c: 0.0 for c in SIDE_CODES}
    sided_prints = 0
    sided_premium = 0.0
    for p in (prints or []):
        s = p.get("side")
        if s in by:
            prem = float(p.get("premium") or 0.0)
            by[s] += prem
            sided_prints += 1
            sided_premium += prem
    graded = sum(by[c] for c in DIRECTIONAL_SIDES)
    return {
        "by_side": by,
        "sided_prints": sided_prints,
        "sided_premium": sided_premium,
        "graded_premium": graded,
        "ambiguous_premium": sided_premium - graded,
    }


# ── 8. One order, not the shards the tape broke it into ────────────────────
#
# ⛔ A FILL IS NOT A PRINT. A single order routed across venues lands as several
# prints at the same instant: on the measured NVDA 150C session the three rows
# at 11:22:01 (1,599 + 1,200 + 1,200, all at 9.56) are one $3.8M order, and a
# table that lists them separately reports the same order three times and ranks
# each third of it against whole orders elsewhere. The owner's read of the page
# is "what was the biggest thing that happened", so the row has to be the order.

CLUSTER_WINDOW_NS = 2_000_000_000   # 2s; an order's shards land together


def _order_bursts(rows: list[dict], window_ns: int) -> list[list[dict]]:
    """Partition time-sorted prints into ORDERS. PRICE IS NOT IN THE KEY.

    ⛔⛔ THAT OMISSION IS THE WHOLE FUNCTION, and it is not a new idea here: it
    is `massive_processor`'s Fix 3 of 2026-07-03, whose own comment reads "bucket
    key changed from (ticker, price) to just ticker ... a sweep that walked
    prices got split into 3 sub-$1M events by price bucket. BBS and Bullflow
    both aggregate the whole walk as one event with weighted-average price."
    The receipt re-introduced that exact split on 2026-12-06 by keying
    `cluster_prints` on price, and inherited the exact same failure with it.

    ⚰️⚰️ WHAT IT COST, measured on the owner's RBLX $77.5 CALL 1/15/27 receipt
    of 2026-12-14. One smart-routed order walked the book from 2.75 to 2.85 in
    about one second and landed as SIX of the page's TEN "biggest orders":
    3,435@2.85, 245@2.78, 214@2.75, 78@2.81, 14@2.73, 14@2.74. That is 3,972
    lots at a size-weighted 2.8395, and the external tape printed it as one line,
    `4015@2.839_AA` -- the same order, the same average, to the third decimal.
    Every one of the six rows said BLOCK, because breadth is a property of the
    ORDER and no single price rung of it can carry four venues.

    ⛔ SPREAD-OR-NOT STILL SPLITS, for the reason it always did: a spread leg
    and an outright at one instant are two orders, not one that walked.

    ⚠️ The window is ANCHORED on the burst's first print, like `cluster_prints`
    and unlike the processor's 500ms SLIDING gap. Anchoring is what stops a
    steady drizzle from chaining into one burst that spans the session; the cost
    is that the two files can cut a very long walk at different places. The WORD
    is what has to agree with the card, and the word survives that cut.
    """
    bursts: list[list[dict]] = []
    open_by_kind: dict[bool, tuple[int, list[dict]]] = {}
    for p in rows:
        at = int(p.get("ts_ns") or 0)
        kind = bool(p.get("is_multi_leg"))
        opened = open_by_kind.get(kind)
        if opened is not None and at - opened[0] <= window_ns:
            opened[1].append(p)
            continue
        burst = [p]
        bursts.append(burst)
        open_by_kind[kind] = (at, burst)
    return bursts


def cluster_prints(prints: Optional[list[dict]],
                   window_ns: int = CLUSTER_WINDOW_NS) -> Optional[list[dict]]:
    """Group prints that landed together, as one row each.

    Two prints join the same cluster when they share a `type` and the later one
    is within `window_ns` of the cluster's FIRST print.

    ⛔ THE WINDOW IS MEASURED FROM THE CLUSTER'S FIRST PRINT, NEVER FROM THE
    PREVIOUS ONE. Chaining off the previous print lets a steady drizzle of fills
    two seconds apart merge into one cluster spanning the whole session: every
    gap passes the test, so the cluster never closes. Anchoring on the first
    bounds every cluster to `window_ns` of real time, which is the only version
    of "came in together" that stays true on a busy contract.

    ⛔ SPREAD-OR-NOT AND PRICE SPLIT A CLUSTER, SIDE DOES NOT. A spread leg and
    an outright block at one instant are two different orders and must not be
    summed. Price is what keeps `price` an honest number: merging fills at 9.56
    and 9.65 reports an average nobody traded at. Side is the opposite case:
    one sweep crosses several venues whose quotes differ, so its shards
    legitimately classify AA on one and A on another. Splitting on side would
    shatter exactly the order this function exists to reassemble, so the
    cluster keeps the full breakdown BY SIZE and names a dominant.

    ⚠️ MEASURED, 2026-12-06, NVDA 150C: an exact same-SECOND rule does NOT do
    what it sounds like. The three 11:22:01 prints that are visibly one 3,999
    order carry different nanosecond stamps, so equality leaves them split; a
    2s window joins them. Price in the key is what then keeps the 1-lot that
    printed at a different price in the same breath out of the row.

    ⚠️ A sweep that walks the book across three price levels is still three
    rows -- that is the cost of an honest `price` -- but since 2026-12-14 they
    carry ONE WORD between them, because `type` is read off the ORDER
    (`_order_bursts`) and not off the rung. ⚰️ This paragraph used to end "the
    count badge plus the adjacent timestamps make the pattern legible anyway",
    and on the RBLX receipt that produced ten rows reading BLOCK of which six
    were one sweep. A reader is not required to reassemble an order by eye from
    six adjacent timestamps; that is this module's job.

    ⚠️ `price` is derived from the summed premium rather than copied off the
    first print, so it stays consistent with `premium` by construction. Because
    price is in the key the cluster is single-priced anyway, which is what
    makes the column safe to label Price rather than an average.

    ⛔⛔ THE KEY SPLITS ON SPREAD-OR-NOT, NOT ON THE FULL TYPE WORD, AND THAT
    DISTINCTION IS THE FIX OF 2026-12-14. SWEEP and BLOCK are what `cluster_type`
    DECIDES ABOUT A GROUP, so keying on them decides the answer before the group
    exists: one ISO-marked fill among sixty unmarked ones at the same price in
    the same breath used to open a second cluster, leaving a SWEEP of 1 beside a
    BLOCK of 60 where the tape holds one routed order. The alert's own aggregator
    does not split them either. Multi-leg is different in kind and still splits,
    because a spread leg and an outright at one instant really are two orders --
    which is the whole content of the rule this replaces.
    """
    if prints is None:
        return None
    rows = sorted((p for p in prints if p is not None),
                  key=lambda p: int(p.get("ts_ns") or 0))

    # ⛔ THE ORDER FIRST, ITS PRICE RUNGS SECOND. Row boundaries are unchanged
    # -- deliberately, because the Side column is read per fill and the owner
    # confirmed on 2026-12-14 that it reads correctly. Only the TYPE moves up a
    # level, to the burst these rungs belong to.
    bursts = _order_bursts(rows, window_ns)
    burst_of: dict[int, int] = {}
    for _bi, _b in enumerate(bursts):
        for _p in _b:
            burst_of[id(_p)] = _bi

    groups: list[list[dict]] = []
    open_by_type: dict[tuple, tuple[int, list[dict]]] = {}
    for p in rows:
        ts = int(p.get("ts_ns") or 0)
        # round: the vendor's float price is not safe as a raw dict key
        key = (bool(p.get("is_multi_leg")), round(float(p.get("price") or 0.0), 4))
        start_and_group = open_by_type.get(key)
        if start_and_group is not None and ts - start_and_group[0] <= window_ns:
            start_and_group[1].append(p)
            continue
        group = [p]
        groups.append(group)
        open_by_type[key] = (ts, group)

    out = []
    for g in groups:
        size = sum(int(p.get("size") or 0) for p in g)
        premium = sum(float(p.get("premium") or 0.0) for p in g)
        by_side: dict[str, int] = {}
        for p in g:
            sd = p.get("side")
            if sd:
                by_side[sd] = by_side.get(sd, 0) + int(p.get("size") or 0)
        # Dominant by SIZE, and ties break by the ladder's own order so the
        # answer is stable rather than dict-insertion order.
        dominant = None
        if by_side:
            dominant = max(by_side, key=lambda s: (by_side[s], -SIDE_CODES.index(s)))
        # ⛔⛔ THE ORDER'S LADDER, NEVER THE RUNG'S AND NEVER THE FIRST PRINT'S
        # WORD. Exchange breadth is a property of the ORDER: no single fill can
        # carry it, and neither can one price level of a walked sweep. A rung
        # can straddle a burst boundary when its first fill lands late in one,
        # so the row is typed by the burst holding most of its SIZE, ties to the
        # earlier burst -- never by dict order.
        tally: dict[int, int] = {}
        for p in g:
            bi = burst_of.get(id(p))
            if bi is not None:
                tally[bi] = tally.get(bi, 0) + int(p.get("size") or 0)
        home = bursts[min(tally, key=lambda b: (-tally[b], b))] if tally else g
        out.append({
            "ts_ns": int(g[0].get("ts_ns") or 0),
            "end_ns": int(g[-1].get("ts_ns") or 0),
            "type": cluster_type(home),
            # ⚠️ The ORDER's venue count, which is the evidence for the word
            # above it, not a count of where this one price rung printed.
            "venues": len({p.get("exchange") for p in home
                           if p.get("exchange") is not None}),
            "size": size,
            "premium": premium,
            # size*100 is the contract multiplier the premium was built with
            "price": (premium / (size * 100.0)) if size > 0 else 0.0,
            "count": len(g),
            "side": dominant,
            "sides": by_side,
            "mixed": len(by_side) > 1,
            "is_extended_hours": any(p.get("is_extended_hours") for p in g),
        })
    return out


# ---------------------------------------------------------------------------
# 9. When the money traded
# ---------------------------------------------------------------------------

BUCKET_MINUTES = 15


def bucket_premium(prints: Optional[list[dict]],
                   minutes: int = BUCKET_MINUTES) -> Optional[list[dict]]:
    """Premium per wall-clock bucket, as a CONTIGUOUS series.

    Measured on the 4 Dec 2026 NVDA $150C session, which is the whole argument
    for this function existing: $30.91M of the $51.35M total, 60.2%, landed in
    the single 15-minute bucket 11:15-11:30, and 63% in the 11:00 hour. Every
    one of the ten biggest orders sits inside that one bar. A table of the top
    orders cannot say that, because every row it shows is from the spike -- the
    page reads as a busy session instead of one burst and a quiet day.

    ⛔ EMPTY BUCKETS ARE EMITTED, and that is the point. Returning only the
    buckets that have prints would pack 11:15 up against 13:00 and draw a
    comfortable-looking spread of activity; the isolation of the spike IS the
    finding, and it only survives if the quiet buckets take up their real width.
    So the series runs from the first print's bucket to the last one's with no
    holes.

    ⛔ BOUNDARIES ARE WALL-CLOCK IN ET, not offsets from the first print. A
    bucket has to be nameable ("11:15") for the label under the chart to mean
    anything, and anchoring on the first print would slide every boundary by
    however many seconds into the session the first trade happened to land.

    ⚠️ The floor is taken in ET, not UTC, and then converted back. Flooring the
    epoch directly would be correct only while the offset is a whole multiple of
    the bucket -- true for 15 minutes at -05:00, and the kind of thing that
    stops being true the moment somebody passes minutes=20 or India ships a
    30-minute offset into a test fixture.
    """
    if prints is None:
        return None
    minutes = max(1, int(minutes or 1))
    rows = [p for p in prints if p is not None and (p.get("ts_ns") or 0) > 0]
    if not rows:
        return []

    step_ns = minutes * 60 * 1_000_000_000

    def floor_ns(ts_ns: int) -> tuple[int, str]:
        dt = datetime.fromtimestamp(int(ts_ns) / 1e9, tz=_ET)
        dt = dt.replace(minute=(dt.minute // minutes) * minutes,
                        second=0, microsecond=0)
        return int(dt.timestamp() * 1_000_000_000), dt.strftime("%H:%M")

    tally: dict[int, dict] = {}
    for p in rows:
        start, label = floor_ns(p.get("ts_ns") or 0)
        b = tally.get(start)
        if b is None:
            b = tally[start] = {"start_ns": start, "label": label,
                                "premium": 0.0, "size": 0, "prints": 0,
                                "by_side": {}}
        b["premium"] += float(p.get("premium") or 0.0)
        b["size"] += int(p.get("size") or 0)
        b["prints"] += 1
        # ⭐ SIDE IS TALLIED ONLY IF IT IS ALREADY ON THE PRINT. This function
        # never looks a quote up -- `annotate` does, on the paid branch, under
        # SIDE_LOOKUP_CAP -- so an unannotated call costs exactly what it did
        # before and `by_side` comes back empty. That empty dict is what makes
        # the chart's "no sided premium here, so no colour" branch reachable
        # without a second code path for the free tier.
        side = p.get("side")
        if side in SIDE_CODES:
            b["by_side"][side] = b["by_side"].get(side, 0.0) + float(p.get("premium") or 0.0)

    first, last = min(tally), max(tally)
    out: list[dict] = []
    placed: set[int] = set()
    # ⚠️ Each slot is RE-FLOORED and advanced from its own floored start, so a
    # boundary cannot drift away from the wall clock as the walk accumulates.
    cur = first
    while cur <= last and len(out) <= 4096:
        start, label = floor_ns(cur)
        b = tally.get(start)
        if b is None:
            b = {"start_ns": start, "label": label,
                 "premium": 0.0, "size": 0, "prints": 0, "by_side": {}}
        if start not in placed:
            out.append(b)
            placed.add(start)
        nxt = start + step_ns
        cur = nxt if nxt > cur else cur + step_ns   # never stall
    # ⛔ A BUCKET WITH PRINTS CAN NEVER BE DROPPED. The walk above is the shape
    # of the series; this is the guarantee about its contents. If any arithmetic
    # above ever failed to land on a real bucket, its premium would vanish from
    # a page that exists to account for every dollar -- so the leftovers are
    # appended and the series re-sorted rather than trusted to be complete.
    missed = [b for k, b in tally.items() if k not in placed]
    if missed:
        out.extend(missed)
        out.sort(key=lambda b: b["start_ns"])
    return out
