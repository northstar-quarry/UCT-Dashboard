"""flow_alert_receipt.py — the receipt a Discord flow alert links to.

WHY THIS EXISTS
---------------
`api/flow_alert_link.py` mints a scoped, signed deep link onto the Discord flow
cards. This is the other end of it: the read that verifies the token and the
page that renders what it unlocks. Until this module existed the flag could not
be armed at all, because every minted link pointed at a 404 (recorded in the
minting commit and in `docs/feature_flags.json`).

THE TWO TIERS, AND WHY THEY SPLIT HERE (owner decision, 2026-12-05)
-------------------------------------------------------------------
The link arrives inside a Discord message that every member of the channel can
read and forward, so "who is holding this link" is genuinely unknown. The owner's
ruling is that the receipt answers the alert's own claim to anybody holding a
valid link, and opens the tape row by row only to a paid session:

    SUMMARY  (valid token, NO session needed)
        How many prints, how much size and premium, what share of the premium
        was a spread leg, how many were ISO. This is exactly the question the
        alert provokes -- "was that AA nine prints or one, and was any of it a
        spread leg?" -- and it is an AGGREGATE, not the tape.

    PRINTS   (valid token AND a paid session)
        The per-print rows. This is paid market data: `/api/live/massive/recent`
        and `/by-contract` are both classified `paid` in
        `api/open_reads_gate.py`, under the 2026-10-02 "everything is paywall"
        ruling, and a receipt that handed the rows to an anonymous caller would
        be a hole in it.

⛔ THE TOKEN IS NOT THE PAID CREDENTIAL, AND THAT IS THE WHOLE POINT. A valid
token proves "this link was minted by us for THIS contract on THIS session". It
proves nothing about who is holding it. `flow_alert_link.verify()`'s own
docstring says so ("MINTING IS NOT ENTITLEMENT"), which is why the paid check
below is a SEPARATE question asked of web's `auth.db`, never inferred from the
token.

⛔ WHY THIS LIVES ON WEB AND NOT ON FLOW-WORKER. The flow-worker cannot answer
"is this member paid", for two separate reasons, and both were re-measured
against master on 2026-12-05:

  * `flow_proxy._inject_proxy_auth` builds its vouch out of
    `auth_service.validate_session`, which does NOT return a plan
    (`open_reads_gate.decide` reads it separately with `get_user_plan`). So the
    payload's `"plan": user.get("plan")` is ALWAYS None.
  * The vouch payload is exactly `{id, email, role, plan}`. `validate_session`
    does return `created_at`, but the payload drops it, and `created_at` is what
    the trial window reads.

So a paid gate built on the vouch would refuse every paying member AND every
member in trial. auth.db lives only on web, so the tier decision lives only on
web.

⛔ AND THE PATH MUST NOT START WITH `/api/flow`. `flow_proxy.PROXY_PREFIXES`
forwards every path under `/api/flow` to the flow-worker by plain prefix match,
so `/api/flow-alert/...` would be proxied away from the one pod that can answer
it. Hence `/api/alert-receipt`.

⚰️ WHAT THIS SAID WAS DEFERRED, AND WHY BOTH HALVES WERE WRONG. This paragraph
used to read: "the per-print BID/ASK SIDE (A/AA/B/BB) and the PRIOR OI both live
in `flow.db`, which exists only on the flow-worker's volume, so showing them
needs a route on that pod and therefore a hand-shipped flow-worker deploy."
Neither is true, and each was wrong for its own reason:

  * SIDE never needed flow.db at all. It ships from the vendor's
    `/v3/quotes/{occ}?timestamp.lte=` CONSOLIDATED NBBO, which is a BETTER
    source than the card's own per-exchange sided quote -- so the receipt
    arbitrates the card rather than echoing it. Bounded by `SIDE_LOOKUP_CAP`
    and spent on the biggest prints by premium.
  * PRIOR OI did live in flow.db, and stopped before this module was written.
    The 2026-07-17 lock-contention fix moved `contract_oi_snapshots` out into
    its own `/data/oi_snapshots.db`, which is a WEB file -- the same pod this
    router runs on. See `prior_oi` below. It costs one local SQLite read.

⭐ So NOTHING here is deferred to the flow-worker any more, and nothing in this
file has ever needed a worker deploy to arm. ⛔ The lesson worth keeping is the
one that cost the time: "it lives in flow.db" was true when it was written and
quietly stopped being true, and it was re-read as a constraint for months after
the file had moved. Check the path, do not inherit the sentence.
"""
from __future__ import annotations

import hmac
import html
import logging
import os
from datetime import date, datetime
from typing import Optional
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, Response

from api import flow_alert_link as _link
from api import flow_print_conditions as _cond

logger = logging.getLogger(__name__)

router = APIRouter()

#: Print clocks are quoted in ET, the session's own timezone and the one flow.db
#: stores. Declared here rather than reaching for `flow_print_conditions._ET`,
#: which is module-private.
ET = ZoneInfo("America/New_York")

#: Never cached, by anybody. The URL carries a token and the body carries market
#: data whose paid tier depends on the caller's session, so a shared cache could
#: replay one viewer's answer to another. Same reasoning as
#: `open_reads_gate.PrivateCacheForGatedReads`, applied at the source.
#:
#: ⭐ `Referrer-Policy: no-referrer` IS LOAD-BEARING, not boilerplate. The token
#: rides in the QUERY STRING, so without it any click off this page would hand
#: the whole signed link to a third-party site in the `Referer` header.
_NO_STORE = {
    "Cache-Control": "no-store, private",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
}

# Status per classification. EXPIRED is 410 and not 403: the link WAS ours and
# simply ran out, which is a different thing to tell a member than "refused".
_STATUS = {
    _link.MISSING: 401,
    _link.INVALID: 403,
    _link.SCOPE_MISMATCH: 403,
    _link.EXPIRED: 410,
}

_MESSAGE = {
    _link.MISSING: "This link is missing its token.",
    _link.INVALID: "This link could not be verified.",
    _link.SCOPE_MISMATCH: "This link does not match the contract it was asked for.",
    _link.EXPIRED: "This link has expired.",
}
# ⚰️ THE EXPIRED LINE USED TO END "Alert links are good for 14 days." -- a
# HAND-TYPED number beside the setting that owns it, and it was wrong for every
# link minted under a different TTL. See `_expired_message`.


def _expired_message(seconds: Optional[int]) -> str:
    """The expired line, carrying the lifetime THIS link was minted with.

    ⛔⛔ THE NUMBER COMES FROM THE TOKEN, NOT FROM THE SETTING. The old copy
    read "good for 14 days" off nothing at all -- it was typed -- so a holder of
    a 2-day link was told 14 in confident type (the owner hit this on 2026-12-12
    and reasonably read it as a deploy that had not landed). A link's lifetime
    is sealed into its signature when it is minted and can never be changed
    afterwards, so the only honest source is `exp - iat` on the link in hand.

    ⚠️ NO NUMBER IS BETTER THAN A WRONG ONE. When the lifetime cannot be read
    the sentence simply stops, rather than falling back to today's setting --
    which is the precise mistake this replaces.
    """
    if seconds is None:
        return _MESSAGE[_link.EXPIRED]
    days = seconds // 86400
    if days >= 1:
        return f"This link has expired. It was good for {days:,} day{'' if days == 1 else 's'}."
    hours = seconds // 3600
    if hours >= 1:
        return f"This link has expired. It was good for {hours:,} hour{'' if hours == 1 else 's'}."
    return _MESSAGE[_link.EXPIRED]


def _refusal_message(kind: str, t: Optional[str], scope: str) -> str:
    """One refusal line for BOTH readers, for the same reason there is one
    verifier: the JSON read and the HTML page must not drift on what they tell
    a member. Only EXPIRED carries a number, and only its own.
    """
    if kind != _link.EXPIRED:
        return _MESSAGE.get(kind, "This link is not valid.")
    return _expired_message(_link.expired_lifetime_seconds(t, scope))


def mdy_from_iso(iso: str) -> str:
    """`2027-06-18` to `6/18/2027`.

    ⛔⛔ THIS CONVERSION IS NOT COSMETIC AND IT MUST NOT BE SKIPPED.
    `flow_print_conditions.occ_symbol` parses `M/D/Y`, and the token's canonical
    scope stores `Y-M-D`. Handing it the scope value directly does NOT raise --
    it silently builds a DIFFERENT, non-existent contract:

        occ_symbol('NVDA','C',950,'2027-06-18') -> 'O:NVDA18202706C00950000'
        occ_symbol('NVDA','C',950,'6/18/2027')  -> 'O:NVDA270618C00950000'

    The vendor then answers 200 with zero trades for the garbage symbol, so the
    receipt would render "0 prints" for a $12.5M alert and look like a data
    problem rather than a bug. Railed in tests/test_flow_alert_receipt.py.
    """
    y, m, d = iso.split("-")
    return f"{int(m)}/{int(d)}/{int(y)}"


def _viewer_is_paid(request: Request) -> bool:
    """Is the CALLER (not the link) entitled to the per-print rows?

    ⚠️ FAILS CLOSED, AND NEVER RAISES. Any problem -- no cookie, an expired
    session, an auth.db hiccup -- resolves to False, which downgrades the
    response to the summary tier. The alternative (raising) would turn a
    database blip into a broken page for a paying member, and the alternative
    (failing open) would publish the tape.

    The predicate is the same one every `require_paid` surface uses --
    `is_paid_user` = admin OR paid plan OR in-trial -- read the same way
    `open_reads_gate.decide` reads it, so this surface cannot drift into its own
    private definition of "paid".
    """
    # The one bypass, same as open_reads_gate's: the service credential every
    # server-to-server caller already holds. It widens access to nobody who
    # could not already do strictly more.
    secret = (os.environ.get("PUSH_SECRET") or "").strip()
    if secret:
        auth = request.headers.get("authorization") or ""
        if hmac.compare_digest(auth.encode(), f"Bearer {secret}".encode()):
            return True
    try:
        from api.services.auth_service import get_user_plan, validate_session
        from api.middleware.auth_middleware import is_paid_user
        user = validate_session(request.cookies.get("uct_session"))
        if not user:
            return False
        user = dict(user)
        user["plan"] = get_user_plan(user["id"])
        return bool(is_paid_user(user))
    except Exception as e:  # noqa: BLE001 - see the docstring: never raise, never open
        logger.warning("[alert-receipt] paid check unavailable (%s); serving the "
                       "summary tier", type(e).__name__)
        return False


def verify_scope_token(s: str, cp: str, k: str, x: str, d: str,
                       t: Optional[str]) -> tuple[str, str]:
    """`(classification, scope)` for the query as given.

    Split out so the JSON read and the HTML page cannot drift apart on what they
    consider a valid link: there is one verifier and both call it.

    ⛔ THE NAME IS THE AUDITOR'S MARKER. `api/auth_surface_read_baseline.json`
    records both routes as `kind=inline` with marker `verify_scope_token`, and
    `tests/test_auth_surface_reads.py` requires that string to stay in each
    handler's comment-stripped body. So it is deliberately specific rather than
    `classify`: a generic word could be reintroduced by something that is not a
    gate, and the whole point of the marker is that deleting the gate turns the
    auditor red instead of quietly opening the tape.
    """
    scope = _link.scope_key(s, cp, k, x, d)
    return _link.verify(t, scope)[0], scope


def _log_refusal(request: Request, kind: str, scope: str) -> None:
    """⛔ NEVER THE TOKEN, NEVER THE QUERY STRING. The scope is the alert's own
    public contract id, which is safe to log and is the only part worth having.

    SCOPE_MISMATCH is logged at WARNING and on its own line because
    `flow_alert_link` goes out of its way not to fold it into INVALID: a
    correctly signed token aimed at a different contract is someone editing a
    link, which is worth noticing, and a forged signature is not.
    """
    if kind == _link.SCOPE_MISMATCH:
        logger.warning("[alert-receipt] SCOPE_MISMATCH scope=%s ua=%s", scope or "-",
                       (request.headers.get("user-agent") or "-")[:60])
    else:
        logger.info("[alert-receipt] refused=%s scope=%s", kind, scope or "-")


#: How many order rows the table shows before the "show every" link.
DEFAULT_ROWS = 10
_ROW_CHOICES = (5, 10, 25, 50)


def _row_limit(n: str):
    """`None` means every row. Anything unrecognised means the default.

    ⚠️ An unparsable `n` must not 400 and must not show everything. This value
    arrives on a link a member may have edited or a client may have mangled,
    and a receipt that answers with 3,644 rows on a phone because of a typo is
    a worse failure than one that quietly shows ten.
    """
    v = (n or "").strip().lower()
    if v == "all":
        return None
    try:
        iv = int(v)
    except (TypeError, ValueError):
        return DEFAULT_ROWS
    return iv if iv in _ROW_CHOICES else DEFAULT_ROWS


def _order_prints(rows: list, order: str) -> list:
    """Biggest first by default; chronological on request.

    ⛔ SIZE DESCENDING IS THE DEFAULT AND THAT IS A CORRECTNESS CHOICE, not a
    preference. The vendor returns the tape in time order, so the old default
    opened the receipt on the 07:30 pre-market one-lots: on the measured NVDA
    session 42.5% of the rows are size-1 prints carrying 2.9% of the premium,
    and the hundred prints that carry half the money were thousands of rows
    down. A member who taps an alert about $30M is answering "what was that",
    and the first screen has to be able to answer it.

    ⚠️ Ranked by CONTRACTS, not premium. They order almost identically on one
    contract in one session, because premium is size x price x 100 and the
    price moves in a narrow band, but they are not the same question and the
    owner asked for size.

    ⚠️ Time order is kept, not thrown away: clustering and pacing are real reads
    and size order destroys both.
    """
    if order == "time":
        return sorted(rows, key=lambda r: int(r.get("ts_ns") or 0))
    return sorted(rows, key=lambda r: int(r.get("size") or 0), reverse=True)


# ⛔ THE WORKER OWNS THE OI FILE. web's copy froze at the P5 cutover (see
# `prior_oi`), so this is the private-network base `flow_proxy` already uses to
# forward every other flow.db-backed read: http://<worker>.railway.internal:PORT
WORKER_INTERNAL_URL = os.environ.get("WORKER_INTERNAL_URL", "").rstrip("/")

# ⚠️ A GARNISH MAY NOT HOLD THE PAGE. The receipt renders synchronously, so a
# worker that is slow or down would stall the whole response behind this. Two
# seconds, then the cells are simply dropped.
OI_HTTP_TIMEOUT = 2.0

# The oldest capture still worth calling "the session's open", in days.
MAX_OI_AGE_DAYS = 10


def _oi_from_worker(s: str, cp: str, k: str, x: str, d: str):
    """(oi, source, snap_date) from the pod that writes the file, or None.

    Never raises: every failure here -- no URL configured, connection refused,
    timeout, non-200, malformed body, found:false -- means the band drops the
    cells, exactly as a missing snapshot does.
    """
    if not WORKER_INTERNAL_URL:
        return None
    try:
        import httpx
        r = httpx.get(
            WORKER_INTERNAL_URL + "/api/oi-snapshot/lookup-asof",
            params={"sym": s, "cp": cp, "strike": k,
                    "exp": mdy_from_iso(x), "on_or_before": d},
            timeout=OI_HTTP_TIMEOUT,
        )
        if r.status_code != 200:
            logger.warning("prior OI worker call -> HTTP %s for %s", r.status_code, s)
            return None
        j = r.json()
        if not j.get("found"):
            return None
        return (j.get("oi"), j.get("source"), j.get("snap_date"))
    except Exception:  # noqa: BLE001 - OI is a garnish; the receipt is the page
        logger.warning("prior OI worker call failed for %s %s", s, d, exc_info=True)
        return None


def _oi_from_local_file(s: str, cp: str, k: str, x: str, d: str):
    """(oi, source, snap_date) from THIS pod's own oi_snapshots.db, or None.

    ⚠️ ON WEB THIS READS A FOSSIL and is kept only so the receipt still works
    when it runs somewhere that owns the file (the worker itself, a dev box).
    The age ceiling in `prior_oi` is what stops the fossil reaching the page.
    """
    try:
        from api import oi_snapshots as _oi
    except Exception:  # noqa: BLE001
        return None
    # ⚠️ EXISTENCE CHECK BEFORE CONNECT. `sqlite3.connect` CREATES a missing
    # file, so without this a web pod with no OI volume -- and every unit test
    # on this box -- would quietly author an empty /data/oi_snapshots.db and
    # then read confident zeros out of it.
    try:
        if not os.path.exists(_oi.DB_PATH):
            return None
        return _oi.get_snapshot_asof(_oi.make_key(s, cp, k, mdy_from_iso(x)), d)
    except Exception:  # noqa: BLE001
        logger.warning("prior OI local lookup failed for %s %s", s, d, exc_info=True)
        return None


def prior_oi(s: str, cp: str, k: str, x: str, d: str) -> Optional[dict]:
    """Open interest the session STARTED with, or None. Never raises.

    ⚰️⚰️ I SHIPPED THIS READING WEB'S OWN FILE ON 2026-12-11 AND THE HERO CAME
    OUT EMPTY ON EVERY ALERT. The docstring here used to say prior OI "lives in
    flow.db, which exists only on the flow-worker's volume", so it needed a route
    on that pod. I overrode that: the 2026-07-17 contention fix did move
    `contract_oi_snapshots` out of flow.db into `/data/oi_snapshots.db`, and web
    does have that file, so I called it one local read and deleted the deferral.
    MEASURED ON THE POD THE NEXT DAY: web's copy is a FOSSIL -- 136 MB, 793,490
    rows, `snap_date` spanning 2026-05-31..2026-07-15 and nothing since. The P5
    cutover gated the 5:30 ET cron behind `MASSIVE_WS_ENABLED`, set on
    flow-worker and not on web, so web's copy froze the week it was created.
    flow-worker's is 1.4 GB / 7.5M rows and reaches the current session.

    ⛔ THE LESSON, AND IT IS NOT THE ONE I WROTE LAST TIME: "check the path" is
    not "check that the file exists". I verified the file and the table were on
    web and never asked whether anything still WROTE there. A populated-looking
    database can be a fossil. CHECK THE WRITER, NOT THE FILE.

    So the original sentence was RIGHT and this now goes to the worker over
    `WORKER_INTERNAL_URL` -- the same private-network idiom `flow_proxy` already
    uses for every other flow.db-backed read. (Volume never needed any of this:
    it is the tape's own `size`.)

    ⛔ THE SNAPSHOT'S DATE IS CHECKED, NOT ASSUMED. The 5:30 ET job only covers
    contracts with flow in the past 30 days, so a dormant name alerting for the
    first time has no row for its own session, and `get_snapshot_asof` answers
    with an older capture. Returning its date lets the band say "as of Dec 9"
    instead of quoting a stale number as though it were this session's open.

    ⛔ AND IT FAILS TO None, NEVER TO ZERO. "No snapshot" and "open interest is
    zero" are opposite facts: 0 with volume above it is the strongest possible
    opening-position tell, so inventing one would manufacture a signal. The
    band drops the cells instead.
    """
    # ⛔ THE OUTER GUARD IS NOT REDUNDANT WITH THE HELPERS' OWN. Both of them
    # catch their own failures, but "never raises" must hold STRUCTURALLY, not
    # by the goodwill of two functions somebody may edit later: an OI garnish is
    # never worth a 500 on a receipt the member paid to read.
    try:
        hit = _oi_from_worker(s, cp, k, x, d)
        if hit is None:
            hit = _oi_from_local_file(s, cp, k, x, d)
    except Exception:  # noqa: BLE001 - a garnish may never 500 the receipt
        logger.warning("prior OI lookup failed for %s %s", s, d, exc_info=True)
        return None
    if not hit:
        return None
    try:
        oi = int(hit[0])
    except (TypeError, ValueError):
        return None
    if oi < 0:
        return None
    snap_date = hit[2]
    # ⛔ A CAPTURE OLDER THAN THIS IS NOT "THE OPEN", IT IS ARCHAEOLOGY. Without
    # a ceiling, web's July fossil would have rendered "Open interest, as of
    # Jul 14" on a December session -- dated, technically honest, and useless,
    # which is worse than the blank the page shows now, because it looks fine.
    try:
        age = (date.fromisoformat(d) - date.fromisoformat(snap_date)).days
    except Exception:  # noqa: BLE001
        return None
    if age < 0 or age > MAX_OI_AGE_DAYS:
        logger.info("prior OI for %s is %sd stale (%s), dropping", s, age, snap_date)
        return None
    return {"oi": oi, "source": hit[1], "snap_date": snap_date, "stale": snap_date != d}


def build_receipt(s: str, cp: str, k: str, x: str, d: str,
                  paid: bool) -> dict:
    """The receipt body for an ALREADY VERIFIED scope.

    ⛔ TAKES `paid` AS AN ARGUMENT RATHER THAN A REQUEST. The tier decision is
    made once, by `_viewer_is_paid`, and passed in; this function cannot
    accidentally re-derive it from something weaker (a token, a header) because
    it is never given one.
    """
    out: dict = {
        "ok": True,
        "contract": {"ticker": s, "cp": cp, "strike": k, "expiry": x},
        "session_date": d,
        "tier": "prints" if paid else "summary",
    }

    if not _cond.enabled():
        # No vendor key configured. Say so rather than rendering a confident
        # "0 prints", which is the same shape as a real empty answer.
        out["available"] = False
        out["reason"] = "The print tape is not configured on this service."
        return out

    prints = _cond.contract_prints(s, cp, k, mdy_from_iso(x), d)
    summary = _cond.summarize(prints)
    if summary is None:
        # ⚠️ The vendor could not be read. `contract_prints` returns None on
        # EVERY failure path precisely so a timeout cannot 500 a member's page.
        out["available"] = False
        out["reason"] = "The print tape could not be read just now. Try again shortly."
        return out

    out["available"] = True
    out["summary"] = summary
    # ⭐ AGGREGATE, SO IT IS NOT BEHIND THE PAYWALL. Open interest is a
    # once-daily OCC figure about the contract, not about anybody's tape: it
    # names no print and belongs on the free band beside the session's own
    # volume, which is what gives that volume a scale to be read against.
    out["prior_oi"] = prior_oi(s, cp, k, x, d)
    if paid:
        # ⭐ Type is FREE: every tag it reads is already on the print from the
        # tape fetch. Side costs one consolidated-NBBO lookup per distinct
        # timestamp, bounded by `SIDE_LOOKUP_CAP` and spent on the biggest
        # prints. Neither needs flow.db, which is why both are here and not
        # deferred to the worker.
        try:
            occ = _cond.occ_symbol(s, cp, k, mdy_from_iso(x))
        except (ValueError, TypeError, AttributeError):
            occ = ""
        rows = _cond.annotate(prints, occ, d) if occ else prints
        out["sides"] = _cond.side_summary(rows)
        # ⛔ TAPE ORDER, DELIBERATELY. Sorting is a VIEW concern and this is the
        # JSON contract: `/api/alert-receipt` has answered in tape order since
        # it shipped, and reordering it here would change what an existing
        # caller reads while looking like a cosmetic change. The page calls
        # `_order_prints` on its own copy.
        out["prints"] = rows
    else:
        rows = prints
        # ⛔ The KEY IS PRESENT AND NULL on purpose, with the reason beside it, so
        # the page renders a teaser rather than an empty table and a reader can
        # tell "locked" from "no prints".
        out["prints"] = None
        out["locked"] = "Sign in with a paid plan to see the individual prints."

    # ⭐ AGGREGATE, SO IT IS NOT BEHIND THE PAYWALL. A premium-per-quarter-hour
    # curve names no print, no size and no price, so it sits on the free page
    # with the band. It costs nothing extra: `prints` is already fetched above.
    # ⚠️ Additive key on `/api/alert-receipt`. The warning above is about
    # REORDERING `prints`, which would change what an existing caller reads; a
    # new key beside it cannot.
    #
    # ⛔⛔ BUCKETED AFTER THE TIER BRANCH, AND THAT IS THE WHOLE REASON IT MOVED.
    # It used to run on the raw `prints` before the branch, which was correct
    # while the bars were one measure. Now that a bar is coloured by the lean of
    # its own sided premium, it has to see the ANNOTATED copy -- `annotate`
    # returns a new list and does not touch the original, so bucketing the
    # pre-branch value would have produced an all-grey chart on the paid tier
    # and looked like "this session has no direction" rather than a wiring bug.
    # On the free tier `rows` IS `prints`, carries no side, and the bars stay
    # grey on purpose.
    out["buckets"] = _cond.bucket_premium(rows)
    return out


@router.get("/api/alert-receipt", include_in_schema=False)
def alert_receipt(request: Request,
                  s: str = Query(default=""), cp: str = Query(default=""),
                  k: str = Query(default=""), x: str = Query(default=""),
                  d: str = Query(default=""), t: str = Query(default="")):
    """The JSON behind the receipt page.

    ⚠️ ANONYMOUS-REACHABLE BY DESIGN, GATED INLINE BY THE TOKEN. Recorded in
    `api/auth_surface_read_baseline.json` as `kind=inline`, marker
    `flow_alert_link.verify` -- the auditor requires the marker to stay in this
    handler's comment-stripped code, so deleting the verify call turns
    tests/test_auth_surface_reads.py red rather than quietly opening the tape.

    ⭐ THE SIGNATURE IS ALSO THE RATE LIMIT. A caller cannot enumerate contracts
    here: every distinct scope needs a token minted with `FLOW_ALERT_LINK_SECRET`,
    so the reachable surface is exactly the set of links we actually posted, and
    `contract_prints` caches each one (60s for today, 12h for a closed session).
    """
    kind, scope = verify_scope_token(s, cp, k, x, d, t)
    if kind != _link.VALID:
        _log_refusal(request, kind, scope)
        return JSONResponse({"ok": False, "error": kind,
                             "message": _refusal_message(kind, t, scope)},
                            status_code=_STATUS.get(kind, 403), headers=_NO_STORE)
    body = build_receipt(s, cp.upper()[:1], k, x, d, _viewer_is_paid(request))
    return JSONResponse(body, headers=_NO_STORE)


# ── The page ───────────────────────────────────────────────────────────────

def _fmt_money(v) -> str:
    try:
        v = float(v or 0)
    except (TypeError, ValueError):
        return "$0"
    for cut, suf in ((1e9, "B"), (1e6, "M"), (1e3, "K")):
        if abs(v) >= cut:
            return f"${v / cut:.2f}{suf}"
    return f"${v:,.0f}"


def _fmt_day(iso) -> str:
    """"2026-12-09" -> "Dec 9". Falls back to whatever it was handed.

    ⚠️ NOT `%-d`, for the same reason `_contract_label` avoids it: that is a
    glibc extension and this repo's tests run on Windows.
    """
    try:
        dt = datetime.strptime(str(iso), "%Y-%m-%d")
        return f"{dt.strftime('%b')} {dt.day}"
    except (ValueError, TypeError):
        return str(iso or "")


def _esc(v) -> str:
    """⛔ EVERY interpolated value goes through this.

    Where the exposure actually is, stated precisely rather than generously: the
    REFUSAL page reflects nothing a caller controls -- it renders one of the
    fixed strings in `_MESSAGE` -- so the vector is the SUCCESS page, which
    renders `s`, `k`, `x` and `d` back through `_contract_label`.

    ⚠️ That path needs a VALID token, so it is not reachable by a stranger. It is
    escaped anyway for two concrete reasons. `scope_key` constrains `cp` to C/P,
    `k` to something float-parseable and both dates to a real calendar date, but
    it puts NO character restriction on the symbol beyond refusing a leading
    `O:` -- so `<SCRIPT>` is a mintable scope. And the holder of the minting
    secret is our own card builder today; "only we can mint it" is an argument
    about who signs, not about what the page does with what it was handed.
    """
    return html.escape(str(v if v is not None else ""), quote=True)


#: ⛔⛔ THE COLOURS HERE ARE A COPY, AND `app/src/styles/tokens.css` IS THE
#: ORIGINAL. This page is server-rendered standalone HTML -- it is read with no
#: JS bundle and no stylesheet of the SPA's -- so it cannot reference
#: `var(--signature-panel)` and has to carry the literal. That makes it the
#: second authority over a value, which is the defect this repo keeps recording,
#: so it is pinned rather than trusted: `test_the_receipt_wears_the_house_palette`
#: PARSES tokens.css and fails if any pair below drifts from it. Re-point a
#: colour in tokens.css and that rail tells you to come here; invent one here
#: and it tells you it is not the house's.
#:
#: ⚠️ `_SIDE_INK` IS DELIBERATELY NOT IN THAT SET, and since 2026-12-14 neither
#: are its two siblings, `_SIDE_INK_PUT` and `_DIR_INK`. All three are the SAME
#: five values re-dealt -- tuned for colour-vision deficiency against each other
#: (see their own note) and this page's alone; the house green and red are a
#: different decision. ⛔ Because they are one palette in three arrangements,
#: adding a sixth colour to any of them breaks the measured contrast steps in
#: all three. Re-run the dataviz validator, do not eyeball it.
_CSS = """
*{box-sizing:border-box}
body{margin:0;background:#0f1012;color:#ededed;
  font:15px/1.55 ui-sans-serif,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:760px;margin:0 auto;padding:22px 16px 40px}
/* ⭐ ONE CARD, not a scrolling document (owner's call, 2026-12-11). The page
   had grown into a stack of free-standing sections that read as a report; the
   border and a single padding box are what make it land as one receipt. The
   section rhythm below is tightened to match -- the card is the reason the
   numbers can sit closer together without running into each other. */
.card{background:#111214;border:1px solid #2a2c31;border-radius:14px;
  padding:24px 26px 20px}
.num{font-variant-numeric:tabular-nums}
.eyebrow{font-size:11.5px;color:#93939a}
h1{font-size:26px;margin:.18em 0 .06em;letter-spacing:-.02em;color:#f8f7f3;font-weight:700}
/* ⚰️ `.sub` stood here until 2026-12-12 and is deleted, not left mounted: its
   one caller was the masthead line the owner struck. See `_render_head`. */
/* ⭐ THE CALL/PUT CHIP (owner's call, 2026-12-12). Green call, red put.
   ⛔⛔ IT WEARS THE BRAND PAIR, NOT THE SIDE PALETTE, AND THE DIFFERENCE IS THE
   WHOLE POINT. `--ut-green-bright` / `--ut-red-bright` are what the site paints
   up and down with everywhere else. The chart below spends a DIFFERENT green
   and red (`.b.up` / `.b.down`, from `_DIR_INK`) on a bucket's lean, and those
   two are CVD-tuned and must not be borrowed up here: if the
   chip wore them, a red pill on a SOLD put would be claiming the same thing the
   chart's red claims, which is the opposite of what that trade is. Two roles,
   two inks, on purpose. Re-pointing either at the other re-opens that.
   ⛔⛔ THE 2026-12-14 INVERSION MAKES THIS SHARPER, NOT MOOT. The chart's red now
   means BEARISH outright, so the gap between it and a chip whose red means only
   "this contract is a put" is the whole distance between an instrument and a
   direction: the chip is red on every put, bought or sold, while the bar is red
   only when the money leaned bearish. One is a noun, the other a verb.
   ⛔ THE WORD STAYS INSIDE THE PILL for the same reason -- the hue restates
   CALL or PUT rather than asserting a direction. Do not shorten it to "C"/"P".
   ⚠️ The FILL is a grouping surface, not an identifier, so its own contrast is
   low by design; the TEXT carries the meaning and clears 4.5:1 (8.04:1 call,
   4.75:1 put on these fills, measured not eyeballed). */
.cp{display:inline-block;font-size:14px;font-weight:700;padding:3px 9px;
  border-radius:7px;vertical-align:4px;margin-left:9px;letter-spacing:.02em;
  font-variant-numeric:tabular-nums}
/* ⭐ EACH INK IS DECLARED ONCE, HERE, AND NOWHERE ELSE IN THIS SHEET. The chip
   and the headline premium are ONE cue read twice (owner's call, 2026-12-12:
   the premium carries the instrument's colour too), so they must never be able
   to disagree -- which a second literal, in a rule somebody edits later, is
   exactly how they would. A custom property costs nothing here: the page
   inlines its own stylesheet, so it can declare what the SPA gets from
   tokens.css even though it cannot reference tokens.css itself.
   ⚠️ IT ALSO REMOVES AN ORDERING TRAP. `.ribbon .big` sets a colour and outranks
   a bare `.cp-c` on specificity, so an ink shared by both would otherwise have
   to win by rule ORDER -- the same fragility the chart's `.pk`-versus-lean
   rules already need a dedicated rail to hold. Here neither rule fights. */
:root{--call:#34d17c;--put:#f24b42}
.cp-c{background:#14251e;color:var(--call)}
.cp-p{background:#281819;color:var(--put)}
.ribbon .big.call{color:var(--call)}
.ribbon .big.put{color:var(--put)}
/* The contract's dates, trailing the chip ON the heading line. `nowrap` keeps
   the expiry and its DTE together when the heading wraps on a phone. */
.when{font-size:13.5px;font-weight:400;color:#93939a;margin-left:10px;
  white-space:nowrap;letter-spacing:0;font-variant-numeric:tabular-nums}
.when .exp{color:#f8f7f3;font-weight:600}
/* ⭐ THE RIBBON (owner picked it, 2026-12-14). One framed row, every measure
   in the same cell shape, premium first and largest because it is the headline.
   ⚰️ It replaced a 38px number sitting beside a loose `.stats` row with no
   container: five figures a reader compares against each other, at three
   different weights, with nothing holding them together. The frame is the
   point -- it says these belong to one reading. */
/* ⚠️ 13.5px, NOT THE 11.5px IT SHIPPED AT (owner, 2026-12-14). At the smaller
   size the sector and the earnings date read as a caption on the heading; they
   are facts about the underlying, and the reader uses them. */
.ctxline{font-size:13.5px;color:#9b9ba2;margin:10px 0 0;line-height:1.5}
.ctxline b{color:#c9c6be;font-weight:600}
.ctxline .sct{font-weight:700}
.ribbon{display:flex;flex-wrap:wrap;background:#1a1b1f;border:1px solid #26282c;
  border-radius:10px;margin:14px 0 0;overflow:hidden}
.ribbon>div{flex:1 1 110px;min-width:0;padding:11px 13px 12px;border-right:1px solid #26282c}
.ribbon>div:last-child{border-right:0}
/* ⛔ SENTENCE CASE, NEVER UPPERCASED. `docs/uct-signature-style.md` is the
   authority and a rail holds this whole sheet to it -- uppercasing every label
   is most of why the page used to read as a spreadsheet. Without the caps the
   label needs its own size rather than letter-spacing to sit under the value. */
.ribbon .l{font-size:11px;font-weight:600;color:#8a8c93}
.ribbon .n{font-size:17px;font-weight:600;color:#ededed;margin-top:6px;
  font-variant-numeric:tabular-nums}
.ribbon .big{font-size:23px;font-weight:700;letter-spacing:-.02em;color:#f8f7f3;
  margin-top:4px;font-variant-numeric:tabular-nums}
.ribbon .hl .n{color:#dcbb5e}
/* ⭐ THE SPLIT BAR. Its inks are the CHART'S, not a second palette: this bar is
   those buckets totalled, so a reader meeting both meets one claim twice. */
.split{margin:12px 0 0}
.split .bar{display:flex;height:9px;border-radius:5px;overflow:hidden;background:#26282c}
.split .bar i{display:block;height:100%}
.split .key{display:flex;flex-wrap:wrap;align-items:center;gap:15px;margin-top:9px;
  font-size:12px;color:#a9a59b}
.split .key span{display:flex;align-items:center;gap:6px}
.split .key span i{display:block;width:8px;height:8px;border-radius:2px;flex:none}
.split .key b{color:#ededed;font-weight:600;font-variant-numeric:tabular-nums}
.split .key .of{color:#8a8c93;margin-left:auto}
/* ⭐ THE TAIL FOLDS (owner's ask, 2026-12-14: "collapsed and expand on click").
   ⛔ `<details>`, NEVER A CLIENT-CODE TOGGLE. This page carries no client code of
   its own, and a disclosure built from some would make the rows a member PAID
   for the one part of the receipt that needs a working runtime to appear. The
   element gives the keyboard and the screen reader the right behaviour free.
   ⛔⛔ AND MIND THE WORDS THIS SHEET CONTAINS AT ALL. It is inlined into EVERY
   page this router serves, the REFUSAL page included, and that page's rail
   forbids one substring -- the browser runtime's name, and any word that
   contains it -- because a refusal must reflect nothing a caller sent. A
   comment is page bytes here, not source. See the refused-page rail in
   `tests/test_flow_alert_receipt.py` before writing one. */
details.ord{margin:14px 0 0}
details.ord>summary{list-style:none;cursor:pointer;display:flex;align-items:center;
  gap:10px;padding:10px 12px;background:#1a1b1f;border:1px solid #26282c;
  border-radius:9px}
details.ord>summary::-webkit-details-marker{display:none}
details.ord>summary h2{margin:0;font-size:13px;font-weight:600;color:#f8f7f3}
details.ord>summary .cnt{margin-left:auto;font-size:11.5px;color:#8a8c93;
  font-variant-numeric:tabular-nums}
details.ord>summary .cv{width:7px;height:7px;flex:none;margin-top:-3px;
  border-right:1.5px solid #8a8c93;border-bottom:1.5px solid #8a8c93;
  transform:rotate(45deg)}
details.ord[open]>summary{border-radius:9px 9px 0 0}
details.ord[open]>summary .cv{margin-top:2px;transform:rotate(-135deg)}
.note{color:#93939a;font-size:12px;margin:11px 0 0;line-height:1.5}
.sec{margin:18px 0 0}
.sec h2{font-size:13px;margin:0 0 3px;font-weight:600;color:#f8f7f3}
.sec p.lead{margin:0 0 10px;font-size:11.5px;color:#93939a;line-height:1.5}
/* the session chart: a premium scale on the left, bars leaning by side */
.plot{display:flex;gap:9px;align-items:stretch}
/* ⭐ The scale's height is pinned to the chart's, NOT to its own content, so
   the top rung sits on the peak bar's cap and the bottom one on the baseline.
   Both numbers move together in the phone block at the end of this sheet. */
.scale{display:flex;flex-direction:column;justify-content:space-between;
  height:132px;flex:none;text-align:right;font-size:10px;color:#6f7076;
  font-variant-numeric:tabular-nums}
.col{flex:1 1 auto;min-width:0}
.chart{display:flex;align-items:flex-end;gap:2px;height:132px}
.chart .b{flex:1 1 0;min-width:0;display:flex;flex-direction:column;
  justify-content:flex-end;height:100%}
.chart .b i{display:block;background:#383b41;border-radius:3px 3px 0 0}
.chart .b.pk i{background:#c9c6be}
/* ⛔ THE LEAN RULES COME AFTER `.pk` ON PURPOSE. Same specificity, so the last
   one wins: a peak bar that leans is coloured by its lean, and the peak keeps
   its own cue -- the printed figure above it -- rather than spending the one
   place on this chart where colour now means a direction. Reorder these and the
   busiest quarter hour of the session silently loses its side.
   ⚰️ THESE WERE "the ladder's OUTER rungs, AA and BB" UNTIL 2026-12-14. They are
   now DIRECTIONS -- `up` is bullish and `down` is bearish, whichever side of the
   quote produced them on this contract (`_bucket_lean` reads call/put). The two
   values are unchanged, and `_DIR_INK` is their Python copy; keep the pair in
   step with it. ⛔ Still the BRIGHT members of each pair, never the deep ones:
   at 2px wide against #111214 a bar needs the lighter ink to read at all. */
.chart .b.up i{background:#74ead0}
.chart .b.down i{background:#ff8b78}
.chart .b em{font-style:normal;font-size:9.5px;color:#f8f7f3;text-align:center;
  white-space:nowrap;height:13px;line-height:13px;font-variant-numeric:tabular-nums}
.axis{display:flex;justify-content:space-between;border-top:1px solid #26282c;
  padding-top:5px;font-size:10.5px;color:#6f7076;font-variant-numeric:tabular-nums}
/* one row per order. A table, because it is tabular data. */
/* ⚠️ A SCROLL BOX, NOT A PROMISE THAT IT FITS. Four columns at 390px is
   close, and a row carrying a mixed-side split is wider still; without
   this the overflow becomes PAGE-wide horizontal scroll, which drags the
   heading and the chart sideways too. Costs nothing when it does fit. */
.tw{overflow-x:auto;-webkit-overflow-scrolling:touch}
.tw table{min-width:330px}
table{width:100%;border-collapse:collapse;margin-top:2px;font-variant-numeric:tabular-nums}
th{text-align:left;font-size:11px;font-weight:500;color:#93939a;padding:0 10px 7px;
  border-bottom:1px solid #26282c}
th.r,td.r{text-align:right}
td{padding:9px 10px;border-bottom:1px solid #26282c;font-size:13px;vertical-align:middle}
/* STRIPING IN CSS, NEVER A CLASS PER ROW: a class on every other row also
   halves the row count the cap rails measure, so the markup stays uniform
   and the stylesheet does the work. Keep row-tag literals OUT of this
   stylesheet -- it is inlined into the page, so anything written here is
   counted by those same rails. */
tbody tr:nth-child(even) td{background:#17181b}
td.when{border-left:3px solid #383b41;white-space:nowrap}
.fills{display:block;font-size:10.5px;color:#6f7076;margin-top:1px}
.sd{display:flex;align-items:center;gap:6px}
.sd i{width:8px;height:8px;border-radius:2px;flex:none}
.sd span{font-size:11.5px;font-weight:600;color:#c9c6be}
.s-none{color:#5f6066}
.ty{display:block;font-size:10.5px;color:#6f7076;margin-top:1px}
.sx{display:block;margin-top:2px;color:#6f7076;font-size:10.5px}
.prem{font-size:16px;font-weight:700;color:#f8f7f3;letter-spacing:-.02em;white-space:nowrap}
.tag{display:inline-block;font-size:10px;padding:1.5px 5px;border-radius:4px;margin-left:5px;
  vertical-align:1px}
.eh{background:#2b281e;color:#dcbb5e}
.ord{font-size:11.5px;color:#93939a;margin:13px 0 0;line-height:1.6}
.ord a{color:#c9c6be}
.lock{border:1px solid #26282c;border-radius:9px;padding:20px;margin-top:22px;background:#1a1b1f}
.lock h2{font-size:15px;margin:0 0 6px;color:#f8f7f3}
.lock p{color:#a9a59b;font-size:13px;margin:0 0 14px}
.btn{display:inline-block;background:#f8f7f3;color:#15161a;text-decoration:none;
  font-weight:600;font-size:13.5px;padding:10px 17px;border-radius:7px}
.foot{color:#6f7076;font-size:11.5px;margin-top:34px;border-top:1px solid #26282c;padding-top:14px}
.bad{border:1px solid #3a2026;background:#160f12;border-radius:9px;padding:22px}
.bad h1{font-size:19px;margin:0 0 8px}
.bad p{color:#a9a59b;font-size:13.5px;margin:0}
@media (max-width:560px){
  h1{font-size:22px}
  .wrap{padding:14px 10px 30px}
  .card{padding:18px 15px 16px;border-radius:12px}
  .ribbon>div{flex-basis:46%}
  .ribbon .big{font-size:20px}
  td,th{padding-left:7px;padding-right:7px}
  .prem{font-size:14.5px}
  /* ⛔ BOTH, ALWAYS. The scale is a sibling of the chart, not a child, so a
     height set on one and not the other detaches the rungs from the bars. */
  .chart,.scale{height:104px}
}
"""


def _page(title: str, body: str) -> str:
    return (
        "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'>"
        # Belt and braces with the X-Robots-Tag header: a receipt URL that
        # reaches a crawler must not become a search result.
        "<meta name='robots' content='noindex,nofollow'>"
        "<meta name='referrer' content='no-referrer'>"
        f"<title>{_esc(title)}</title><style>{_CSS}</style></head>"
        f"<body><div class='wrap'><div class='card'>{body}</div></div></body></html>"
    )


def _contract_label(s: str, cp: str, k: str, x: str) -> str:
    # ⚠️ NOT `%-d`: that is a glibc extension. It is not portable to Windows,
    # where this repo's tests run, so the zero is stripped by hand instead.
    try:
        dt = datetime.strptime(x, "%Y-%m-%d")
        exp = f"{dt.strftime('%b')} {dt.day} {dt.year}"
    except (ValueError, TypeError):
        exp = x
    side = "Call" if str(cp).upper().startswith("C") else "Put"
    return f"{s} ${k} {side} - {exp}"


def _is_call(cp: str) -> bool:
    """⛔ ONE READING OF `cp`, SHARED BY THE WORD AND THE COLOUR.

    `_contract_label` already decided Call-vs-Put with `startswith("C")`. A chip
    that re-derived it with its own expression could disagree with the title on
    the same page -- a green pill reading PUT is worse than no pill at all, and
    it would take a malformed `cp` to show it, which is exactly the case nobody
    looks at. Both callers come here instead.
    """
    return str(cp).upper().startswith("C")


def _days_to_expiry(x: str, d: str) -> Optional[int]:
    """Calendar days from the SESSION to expiry, or None if either date is junk.

    ⛔ FROM THE SESSION, NOT FROM TODAY. A receipt is a record of one past day
    and the link lives for a fortnight, so a DTE counted from `date.today()`
    would shrink every time the member re-opened the same page and would read
    "expired" on a contract that was 3 days out when the alert fired.

    ⚠️ NEGATIVE IS NOT RETURNED. An expiry before its own session is not a
    reportable "-2 days", it is a contradiction in the scope the token signed;
    the caller drops the clause rather than printing nonsense beside real
    numbers.
    """
    try:
        dte = (date.fromisoformat(str(x)) - date.fromisoformat(str(d))).days
    except (ValueError, TypeError):
        return None
    return dte if dte >= 0 else None


#: One ink per sector, so the tag is read as a category rather than as a word.
#:
#: ⛔⛔ NO SECTOR IS GREEN, RED OR GOLD. All three are spent on this page already
#: -- green and red are the instrument and the side, gold is "current or chosen"
#: (`docs/uct-signature-style.md`, section 2b) -- and a Health Care tag in green
#: sitting above a PUT receipt reads as a bullish verdict to anyone skimming.
#:
#: ⚠️ REPEATS ARE DELIBERATE AND STAY INSIDE A FAMILY. Eleven sectors on seven
#: hues, so two blues or two clays may share a family but a repeat never pairs
#: two sectors a reader would otherwise tell apart by colour alone.
#:
#: ⚠️ TWO VENDORS SPELL THESE DIFFERENTLY and both reach us: `ticker_meta`'s
#: chain is FMP first ("Technology", "Healthcare", "Consumer Cyclical"), then
#: yfinance, and GICS spellings ("Information Technology", "Health Care") arrive
#: too. Both families are keyed; an unkeyed sector renders in the line's own
#: grey rather than borrowing a colour that already means another sector.
#:
#: Every ink clears 4.5:1 on the card surface; the lowest measured is Energy at
#: 6.4:1. Re-measure before editing one.
_SECTOR_INK = {
    "information technology": "#6ea8ff", "technology": "#6ea8ff",
    "communication services": "#9a8cf5",
    "health care": "#46b6e8", "healthcare": "#46b6e8",
    "financials": "#8aa4c8", "financial services": "#8aa4c8",
    "consumer discretionary": "#d98cb4", "consumer cyclical": "#d98cb4",
    "consumer staples": "#c79bbd", "consumer defensive": "#c79bbd",
    "industrials": "#9aa7b2",
    "energy": "#c58a5c",
    "materials": "#b2977c", "basic materials": "#b2977c",
    "real estate": "#b58cf0",
    "utilities": "#6fb0c9",
}


def _sector_ink(sector) -> Optional[str]:
    """The ink for a sector name, or None for one this page has no colour for."""
    if not isinstance(sector, str):
        return None
    return _SECTOR_INK.get(sector.strip().lower())


def _render_context(s: str, d: str) -> str:
    """Sector and the next earnings date, under the masthead. "" when neither is
    known, so the line never renders as an empty rule.

    ⛔⛔ BOTH READERS ARE CACHE-ONLY OR CHEAP, AND NEITHER MAY RAISE. This runs on
    a member's own request for a page that is ALREADY making a worker hop for OI.
    `peek_ticker_meta` is documented as "a cache read, never a provider" -- the
    plain `get_ticker_meta` beside it runs the FMP -> yfinance -> Finnhub chain and
    must never be called from here -- and `_next_report_date` is the fundamentals
    card's own calendar-aware cached lookup, measured at 0.03 s on the pod.

    ⚠️ A FAILURE DROPS THE LINE, IT DOES NOT FAIL THE PAGE. This is context; the
    page's subject is the tape, and a receipt that 500s because a sector lookup
    raised would trade the whole thing for a decoration.

    ⛔ MARKET CAP IS NOT HERE, and that is a deploy-tier decision rather than a
    design one. `_base_meta` merges only name/sector/industry/exchange, so the
    `market_cap_musd` the FMP leg already computes is dropped before caching;
    widening it means editing `api/services/ticker_meta.py`, which is on
    `railway.bars.json`'s watch list, so a receipt change would restart bars-api.
    """
    bits = []
    try:
        from api.services.ticker_meta import peek_ticker_meta
        sector = (peek_ticker_meta(s) or {}).get("sector")
        if isinstance(sector, str) and sector.strip():
            ink = _sector_ink(sector)
            style = f" style='color:{ink}'" if ink else ""
            bits.append(f"<span class='sct'{style}>{_esc(sector.strip())}</span>")
    except Exception:
        pass
    try:
        from api.services.discord_chart_context import _next_earnings
        nxt = _next_earnings(s, datetime.strptime(str(d), "%Y-%m-%d").date()) or {}
        if nxt.get("report_date"):
            bits.append(f"Next earnings <b>{_esc(_fmt_day(nxt['report_date']))}</b>")
    except Exception:
        pass
    if not bits:
        return ""
    return "<div class='ctxline'>" + " &middot; ".join(bits) + "</div>"


def _render_head(s: str, cp: str, k: str, x: str, d: str) -> str:
    """The page's masthead: ticker, a CALL/PUT chip, then the contract's facts.

    ⭐ THE SHAPE IS THE OWNER'S, 2026-12-12: "NVDA $210 CALL, Jan 15 2027, 36
    DTE", all on the title line. The symbol carries the eye, the chip carries
    the instrument, and the contract's dates trail them in a smaller ink. The
    old `<h1>` ran "AMD $330 Put - Jun 17 2027" as one flat sentence where the
    word a reader scans for was the fifth thing in it.

    ⚠️ "Expires" IS NOT PRINTED, AND THE DATE IS STILL UNAMBIGUOUS. Two dates
    sit in this masthead -- the session in the eyebrow above, the expiry here.
    What separates them is position and company: this one follows CALL/PUT, the
    way every options chain in the industry writes a contract, and the DTE
    beside it can only be a distance to an expiry. The eyebrow names its own.

    ⛔ `_contract_label` IS STILL THE `<title>`. That string goes in the browser
    tab and in the no-data page, where there is no stylesheet to carry a chip --
    so the two must not be merged, and the plain one must stay plain.
    """
    def _long_day(iso):
        # ⚠️ The YEAR is kept here where `_fmt_day` drops it. That helper labels a
        # capture against the session already on the page, so "Dec 9" is
        # unambiguous there; these two dates are the page's own anchors and one
        # of them is an expiry up to three years out.
        try:
            dt = datetime.strptime(str(iso), "%Y-%m-%d")
            return f"{dt.strftime('%b')} {dt.day}, {dt.year}"
        except (ValueError, TypeError):
            return str(iso or "")

    exp = _long_day(x)
    call = _is_call(cp)
    chip = (f"<span class='cp {'cp-c' if call else 'cp-p'}'>"
            f"${_esc(k)} {'CALL' if call else 'PUT'}</span>")
    # ⭐ THE EXPIRY IS LIFTED OUT OF THE SENTENCE (owner's call, 2026-12-12).
    # "Expires" and the day-count are context; the DATE is the fact a reader
    # came for, and in a flat grey line it was the same weight as both. It wears
    # the page's brightest text ink rather than an accent colour: gold already
    # means "the session traded more than the whole prior position" one row
    # below (`.stats .hl`), and green and red mean a side everywhere else on
    # this page, so any of the three would be a second meaning for one cue.
    meta = [f"<b class='exp'>{_esc(exp)}</b>"]
    dte = _days_to_expiry(x, d)
    if dte is not None:
        meta.append(f"{dte:,} DTE")
    # ⚰️ A `.sub` line stood here until 2026-12-12: "Every print the tape
    # recorded for this contract on this session, cancellations removed." The
    # owner struck it. It explained the page to a reader who has already tapped
    # through from an alert and can see a table of prints below it, and it cost
    # the masthead a third line. The claim it made is not lost -- `_render_prints`
    # and the order note still say what the rows are.
    # ⛔ INSIDE THE `<h1>`, NOT A SIBLING LINE UNDER IT. The owner asked for one
    # line, and the heading is what makes it one: a `<div>` after the heading
    # always starts a new block however it is styled. ⚠️ The `.when` span is the
    # unit that wraps on a phone -- it carries `white-space:nowrap` so the
    # expiry and its DTE break together, never "Jan 15," on one line and "2027"
    # on the next.
    return (f"<div class='eyebrow'>Alert receipt &middot; {_esc(_long_day(d))}</div>"
            f"<h1>{_esc(s)}{chip}"
            f"<span class='when'>{' &middot; '.join(meta)}</span></h1>")


#: Ask side green, bid side red, neutral between -- owner's call, 2026-12-06.
#:
#: ⛔ THE TWO GREENS DIFFER BY LIGHTNESS, NOT HUE, AND SO DO THE TWO REDS. The
#: palette this replaced put AA and A at a CVD delta-E of 6.6 in NORMAL vision,
#: under the 15 floor: the only bullish rung was near-indistinguishable from the
#: ambiguous one beside it, for every reader, not only a colour-blind one.
#: Re-stepping on lightness takes that pair to 34.6 and B/BB to 20.6 while
#: keeping the ask side green, and every rung clears 3:1 on this surface.
#: Checked with the dataviz validator, not by eye; re-run it before editing.
_SIDE_INK = {"AA": "#74ead0", "A": "#0f7a5a", "MID": "#8a8c93",
             "B": "#b84a40", "BB": "#ff8b78"}

#: The same five inks, re-dealt for a PUT (owner's ruling, 2026-12-14).
#:
#: ⛔⛔ A HUE SWAP, NEVER A NEW PALETTE, AND THAT IS WHAT KEEPS THE CVD WORK
#: VALID. Every pair above is reused whole: the ask side takes the red pair on a
#: put and the bid side takes the green pair, with the OUTER rung (AA/BB) still
#: the bright member and the INNER one (A/B) still the deep member. So the two
#: deltas the validator measured -- 34.6 across the bright/deep green pair and
#: 20.6 across the red -- are not recomputed, only reassigned, and every rung
#: still clears 3:1 on this surface. Invent a sixth colour here and that stops
#: being true; re-run the dataviz validator before you do.
#:
#: ⛔ THE WORD DOES NOT SWAP WITH THE COLOUR. `_SIDE_WORD` still says "at the
#: ask" on a put wearing red, because that is literally where the print hit the
#: quote. The chip carries the direction, the word carries the fact, and a
#: reader who reads the two together gets the inversion for free.
_SIDE_INK_PUT = {"AA": "#ff8b78", "A": "#b84a40", "MID": "#8a8c93",
                 "B": "#0f7a5a", "BB": "#74ead0"}

#: The two directional bar inks, by lean. ⛔ `.b.up` / `.b.down` in `_CSS` are
#: these, and a bar's class is a DIRECTION now, not a rung -- so a put's red bar
#: and a put's red chip are finally the same claim.
_DIR_INK = {"up": "#74ead0", "down": "#ff8b78"}


def _side_ink(side: Optional[str], call: bool) -> str:
    """The chip ink for one rung on this contract, direction-aware."""
    table = _SIDE_INK if call else _SIDE_INK_PUT
    return table.get(side or "", "#5f6066")

#: ⚠️ The deep green and deep red clear 3:1 as a SWATCH and not 4.5:1 as 11px
#: TEXT, so a side is named in a text ink with a colour chip beside it. Text
#: wears text tokens; the chip carries the identity.
_INK_TEXT = "#c9c6be"

_SIDE_WORD = {"AA": "above the ask", "A": "at the ask", "MID": "between",
              "B": "at the bid", "BB": "below the bid"}


def _render_orders_fold(heading: str, n: int, premium: float, table: str) -> str:
    """The orders table, shut (owner's ask, 2026-12-14: "show them as collapsed
    and expand on click"), behind a summary that is also the section heading.

    ⛔ THE HEADING MOVES INTO THE SUMMARY, IT IS NOT DUPLICATED ABOVE IT. A
    `<h2>` outside the disclosure plus a label inside is the same sentence twice,
    and the outer one would stay put while the inner one toggles.

    ⚠️ THE CLOSED STATE STILL SAYS SOMETHING. A summary reading only "Orders"
    asks a member to tap to find out whether tapping is worth it. The premium
    and the count are the two facts that answer that, so they ride the summary.

    ⚠️ `<h2>` INSIDE `<summary>` IS VALID -- summary takes phrasing content
    "optionally intermixed with heading content" -- and it is what keeps the
    page's outline intact for a screen reader now that the heading moved.
    """
    return (f"<details class='ord'><summary><h2>{_esc(heading)}</h2>"
            f"<span class='cnt'>{_esc(_fmt_money(premium))} &middot; "
            f"{n:,} {'order' if n == 1 else 'orders'}</span>"
            f"<i class='cv'></i></summary>{table}</details>")


def _render_prints(clusters: list, cp: str = "C") -> str:
    """One row per ORDER, biggest first, not one row per tape print.

    ⛔ THE COUNT BADGE IS LOAD-BEARING. A row reading 3,999 at 9.56 that was
    actually three fills is a different fact from one print of 3,999, and a
    reader pricing liquidity needs to tell them apart. "3 fills" is how the row
    admits it is a rollup.

    ⚠️ A mixed-side cluster names its dominant side AND shows the split. One
    sweep crossing venues whose quotes differ is genuinely AA on one and A on
    another; printing only the dominant would state a cleaner fact than the
    tape supports.

    ⛔ STILL A `<table>`, DELIBERATELY. The look is one object per row, but this
    is five measures for each of ten orders, which is tabular data: a screen
    reader needs the column a cell belongs to, and a stack of flex divs cannot
    say it. Size and price share a cell because they are one fact, "1,037 at
    9.65", not two.
    """
    rows = []
    call = _is_call(cp)
    for c in clusters:
        ts = c.get("ts_ns") or 0
        try:
            clock = datetime.fromtimestamp(ts / 1e9, tz=ET).strftime("%H:%M:%S")
        except (ValueError, OSError, OverflowError, TypeError):
            clock = "-"
        tag = "<span class='tag eh'>EXT</span>" if c.get("is_extended_hours") else ""
        n = int(c.get("count") or 1)
        fills = f"<span class='fills'>{n:,} fills</span>" if n > 1 else ""

        side = c.get("side")
        # ⚠️ A dash, never a word. `side` is None both for a cluster we did not
        # spend a lookup on and for one whose quote could not be read, and a
        # word here would tell a reader those two silences apart when they are
        # not. How many rows were priced is said once, in the footnote.
        if side:
            cell = (f"<span class='sd'><i style='background:{_side_ink(side, call)}'></i>"
                    f"<span>{_esc(_SIDE_WORD.get(side, side))}</span></span>")
        else:
            cell = "<span class='s-none'>-</span>"
        cell += f"<span class='ty'>{_esc((c.get('type') or '').title())}</span>"
        if c.get("mixed"):
            by = c.get("sides") or {}
            split = " &middot; ".join(f"{code} {by[code]:,}"
                                      for code in _cond.SIDE_CODES if by.get(code))
            size_extra = f"<span class='sx'>{split}</span>"
        else:
            size_extra = ""

        ink = _side_ink(side, call) if side else "#383b41"
        rows.append(
            "<tr>"
            f"<td class='when' style='border-left-color:{ink}'>"
            f"{_esc(clock)}{tag}{fills}</td>"
            f"<td>{cell}</td>"
            f"<td class='r'>{c.get('size') or 0:,} "
            f"<span style='color:#6f7076'>at</span> "
            f"{float(c.get('price') or 0):,.2f}{size_extra}</td>"
            f"<td class='r'><span class='prem'>"
            f"{_esc(_fmt_money(c.get('premium')))}</span></td></tr>")
    if not rows:
        return "<p class='note'>No prints on the tape for this contract on this session.</p>"
    return ("<div class='tw'><table><thead><tr><th>Time (ET)</th><th>Side</th>"
            "<th class='r'>Size at price</th><th class='r'>Premium</th>"
            "</tr></thead><tbody>" + "".join(rows) + "</tbody></table></div>")


# ⚰️ `_render_ladder` STOOD HERE UNTIL 2026-12-11, and it is DELETED rather than
# left unmounted. It drew the session's priced premium as one stacked bar across
# the five rungs AA/A/MID/B/BB, with a labelled legend and a footnote naming the
# ambiguous share.
#
# ⛔ THE OWNER'S REASON WAS "we do not need both", AND IT IS THE RIGHT CALL. On
# the same page the session chart leans each bucket by that same comparison, so
# the ladder restated the one fact the chart had just made, in a second visual
# grammar, directly under it. ⚠️ Since 2026-12-14 the chart's comparison is the
# WHOLE ask side against the WHOLE bid side, read through call/put, which is
# wider than the AA-versus-BB pair the ladder drew -- so the ladder is further
# from recoverable from the chart than it was, and is still not coming back.
#
# ⭐ WHAT SURVIVED IT, SO NOBODY RE-ADDS IT TO RECOVER THESE. The rung-to-words
# mapping is `_SIDE_WORD`, which the Side COLUMN still renders; how much of the
# tape carries a side at all is the coverage sentence in `_render_order_note`;
# and the chart's own footnote names how much premium leans nothing at all. `side_summary` is untouched and `/api/alert-receipt` still answers
# with `sides`, so a caller that wants the five-rung split still has it -- this
# was a PAGE decision, not a data one.
#
# ⛔ DELETED, NOT KEPT AS DEAD CODE, on this repo's own standing rule: a renderer
# that reaches no page is the most convincing wrong precedent in the tree (see
# the "DOCUMENTED BUT UNREACHABLE" table in CLAUDE.md). git history is the
# rollback. Its `.stack` / `.legend` rules went with it out of `_CSS` -- the
# stylesheet is inlined into every page, so dead selectors there are bytes on
# the wire, and nothing else on the page used either rule.


def _render_band(sm: dict, oi: Optional[dict] = None,
                 cp: Optional[str] = None) -> str:
    """Premium as the headline, then volume against open interest.

    ⭐ THE HEADLINE PREMIUM IS COLOURED BY THE INSTRUMENT (owner's call,
    2026-12-12): green on a call, red on a put, the SAME brand pair as the
    masthead chip directly above it. The two are one cue read twice, which is
    why they must stay the same two inks -- if the chip and the number beneath
    it ever disagreed, neither would mean anything.

    ⛔⛔ AND THIS IS NOT THE CHART'S GREEN AND RED. The chart below spends
    `_DIR_INK` on a bucket's lean, which since 2026-12-14 is a claim about which
    WAY the premium leaned. This is a claim about what the contract IS. A reader meets both on one page, so the two tiers are kept apart by
    hue: brand pair up here, side palette down there. Re-point either at the
    other and a $3.37M call headline starts asserting the flow was bought.

    ⚠️ NO `cp` MEANS NO COLOUR, deliberately. The band is called directly by
    tests and by any future caller that has a summary but no contract; a
    missing instrument must render the neutral headline it always did rather
    than defaulting to green, which would call every such page bullish.

    ⚰️ WHAT THIS ROW USED TO BE, AND WHY IT IS NOT THAT ANY MORE (owner's call,
    2026-12-11). It carried Contracts, Orders, Prints, Spread-leg premium and
    ISO sweeps -- five counts about the TAPE, with nothing to read any of them
    against. The owner struck the lot and asked for OI and volume, which is the
    pair that actually sets a scale: 33,961 contracts is a number, and 33,961
    against a prior OI of 10,381 is a position being built.

    ⛔ THE SPREAD-LEG CELL IS GONE DELIBERATELY, AND SO IS THE PARAGRAPH THAT
    USED TO SIT UNDER THIS BAND. The previous ruling in this docstring said it
    "KEEPS ITS WORDING AND ITS PLACE ON THE FREE PAGE"; the owner reversed that
    on 2026-12-11 and asked for it off the page entirely, chip and all. It is
    still computed, still in `summarize`, and still answered on
    `/api/alert-receipt` as `ml_premium_pct` -- this is a PAGE decision, not a
    data one, so a caller that wants it still has it.

    ⛔ Vol/OI HERE WILL NOT MATCH THE DISCORD CARD, AND NEITHER NUMBER IS WRONG.
    The card divides ASK-SIDE volume by OI (17,275 / 10,381 = 1.66x on the WULF
    example); this divides the session's WHOLE volume (33,961 / 10,381 = 3.27x)
    because the receipt's job is to account for every print on the tape, not to
    restate the card's lean. The label says "session volume" for that reason --
    if it ever reads a bare "Volume" again, this difference becomes a bug
    report about one of the two surfaces being broken.

    ⚠️ NO OI MEANS NO OI CELLS, not a zero and not a dash-filled row. See
    `prior_oi` for why a fabricated 0 would be the worst of the three.
    """
    def stat(n, label, hl=False):
        # ⚠️ LABEL FIRST, VALUE SECOND -- the reverse of the row this replaced.
        # In a framed cell the label is what tells a reader which measure they
        # are about to read, and a number arriving before its name is read twice.
        return (f"<div class='{'hl' if hl else ''}'><div class='l'>{_esc(label)}</div>"
                f"<div class='n'>{n}</div></div>")

    size = int(sm.get("size") or 0)
    cells = [stat(f"{size:,}", "Session volume")]
    if oi and oi.get("oi"):
        n = int(oi["oi"])
        # ⚠️ The date rides in the LABEL, not as a separate cell, so a stale
        # capture cannot be read as this session's open at a glance.
        label = "Open interest"
        if oi.get("stale"):
            label = f"Open interest, as of {_fmt_day(oi.get('snap_date'))}"
        cells.append(stat(f"{n:,}", label))
        # ⛔ GOLD ONLY WHEN THE SESSION TRADED MORE THAN THE WHOLE PRIOR
        # POSITION. 1.0x is the line where volume stops being churn inside an
        # existing position and starts being a position that did not exist
        # yesterday; highlighting anything lower spends the one accent on the
        # band for a fact that is not yet a fact.
        # ⛔ "(session)" IS LOAD-BEARING, NOT DECORATION. The Discord card a
        # reader arrives FROM prints its own Vol/OI from ASK-SIDE volume; this
        # divides the whole session's. Both are right and they differ, so the
        # one that does not say which it is reads as the other one being broken.
        cells.append(stat(f"{size / n:.2f}x", "Volume / OI (session)",
                          hl=size >= n))
    # ⭐ WHAT THE SESSION PAID, PER CONTRACT. Premium is the headline and volume
    # is beside it, so the price that connects them is already implied -- naming
    # it saves the reader the division and is the one number on this band they
    # can check against their own fill.
    # ⛔ THE 100 IS THE CONTRACT MULTIPLIER, NOT A PERCENTAGE. `premium` is
    # dollars and `size` is contracts, so premium / size alone is the cost of a
    # whole contract (100x the quoted price) and would print $3,106.00 where the
    # tape read $31.06. Verified against the vendor's own card for AMD 330P on
    # 2026-12-10: $15,980,009 / (5,145 x 100) = $31.06, their AVG exactly.
    # ⚠️ NO SIZE MEANS NO CELL. A zero-volume session is already rendered as a
    # zero above; dividing by it here would be the only way this band can raise.
    if size > 0:
        avg = float(sm.get("premium") or 0.0) / (size * 100.0)
        cells.append(stat(f"${avg:,.2f}", "Average fill"))
    tone = "" if cp is None else (" call" if _is_call(cp) else " put")
    # ⭐ PREMIUM IS A CELL OF THE RIBBON NOW, NOT A HEADLINE BESIDE IT, and it
    # keeps its size and its instrument ink so it still leads the reading.
    # ⚰️ The caption "traded on this contract" went with the old hero: in a
    # labelled cell the label already says what the number is, and the sentence
    # was the band's only prose.
    return ("<div class='ribbon'>"
            "<div><div class='l'>Premium</div>"
            f"<div class='big{tone}'>{_esc(_fmt_money(sm.get('premium')))}</div>"
            "</div>" + "".join(cells) + "</div>")


#: Which half of the quote a rung belongs to. MID is on neither, by name.
_SIDE_HALF = {"AA": "ask", "A": "ask", "MID": None, "B": "bid", "BB": "bid"}


def _lean_of(half: Optional[str], call: bool) -> str:
    """"up" / "down" / "" -- a half of the quote read as the ALERT reads it.

    ⛔⛔ THE PUT INVERSION IS THE WHOLE POINT, and it is the owner's ruling of
    2026-12-14 on the CRM $165 PUT: ask-side money on a PUT is BEARISH and draws
    red, ask-side money on a CALL is bullish and draws green. The chart exists to
    back the alert up, and the alert's own verdict on a put bought at the offer
    is bearish -- a page that painted the same tape green would contradict the
    card a reader tapped through from.
    """
    if half == "ask":
        return "up" if call else "down"
    if half == "bid":
        return "down" if call else "up"
    return ""


def _bucket_lean(b: dict, call: bool = True) -> str:
    """"up" / "down" / "" for one bucket, from its own sided premium.

    ⛔⛔ THE WHOLE ASK SIDE IS ONE THING: AA AND A TOGETHER, B AND BB TOGETHER.
    Owner's ruling, 2026-12-14, in his own words -- "if there is sweep on the ask
    or above ask or block can mix with sweeps on the ask side". A fill's TYPE
    does not decide which side of the quote it is on, and neither does the
    difference between hitting the offer and paying through it.

    ⚰️ THIS COUNTED AA AND BB ONLY UNTIL 2026-12-14, and the measured session is
    what overturned it. On the CRM $165 PUT of that morning the single biggest
    order of the day -- 61 fills, 3,669 lots, $2.73M, 96% of the session's
    premium -- printed AT the ask, so it scored `A`, so the one bar that mattered
    drew GREY on a page whose entire subject was that order. That is not the rule
    being conservative, it is the rule being wrong about what an aggressive buyer
    looks like: lifting the offer prints AT the ask, and `AA` needs a stale or
    crossed quote. The old rule painted the rare accident and ignored the trade.

    ⛔ THE HOUSE AA/BB RULE IS NOT REPEALED, IT IS SCOPED. `classify_side` and
    `side_summary` still grade direction on AA and BB alone, because GRADING is a
    claim about whether we called a trade right and at-the-bid is genuinely not
    always a sell. This is the other question -- which way the money leaned, as
    the card already answers it -- and the card has always built its own verdict
    on ask-side volume. Two questions, two rules; do not collapse them back.

    ⛔ AND A TIE IS GREY, NOT A COIN FLIP. Equal ask-side and bid-side premium in
    a quarter hour is two-sided trade, which is a real and reportable state;
    picking one because the float comparison fell that way would invent a lean.
    """
    by = b.get("by_side") or {}
    ask = bid = 0.0
    for code, prem in by.items():
        half = _SIDE_HALF.get(code)
        if half is None:
            continue
        try:
            v = float(prem or 0.0)
        except (TypeError, ValueError):
            continue
        if half == "ask":
            ask += v
        else:
            bid += v
    if ask > bid:
        return _lean_of("ask", call)
    if bid > ask:
        return _lean_of("bid", call)
    return ""


def _render_split(buckets: list, cp: str = "C") -> str:
    """The session's premium across the quote: ask side, between, bid side.

    ⭐⭐ THIS IS A REVERSAL, AND IT IS THE OWNER'S, 2026-12-14. On 2026-12-11 he
    struck the five-rung ladder that stood roughly here -- "we do not need both"
    -- and that ruling is still recorded at the ladder's deletion a few hundred
    lines below. He asked for this bar back by name on 2026-12-14, having seen it
    drawn. ⛔ DO NOT RE-DELETE IT CITING THE 12-11 COMMENT: the later instruction
    is the live one, and that comment is kept because its reasoning still binds
    the SHAPE of what came back.

    ⛔⛔ WHICH IS WHY IT TOTALS THE CHART'S OWN BUCKETS AND NOT `sides`. The
    objection in 12-11 was that a second graphic restated the chart in a second
    grammar, and the way to answer it is not to argue but to make the restatement
    impossible to disagree with. `side_summary` grades on AA and BB alone; the
    chart leans a bucket on the WHOLE ask side against the WHOLE bid side, read
    through call/put. Summing the buckets makes this bar the chart totalled.
    Re-point it at `sides` and the page gains two numbers for one fact.

    ⛔ THE DENOMINATOR IS SIDED PREMIUM, AND THE CAPTION SAYS SO OUT LOUD.
    Premium carrying no side is not "between" -- it is premium nobody priced,
    and MID is a real and different fact. Folding the two together would let
    three percentages that sum to 100 be read as "we saw all of it". The caption
    names what share of the session carries a side at all, for that reason.

    ⚠️ "" WHEN NOTHING CARRIES A SIDE. That is the free tier, where `annotate`
    never ran, every bucket's `by_side` is empty and the chart above is all grey
    on purpose. An empty bar would be a claim, not a blank.
    """
    call = _is_call(cp)
    tot = {"ask": 0.0, "bid": 0.0, "mid": 0.0}
    for b in (buckets or []):
        for code, v in (b.get("by_side") or {}).items():
            if code not in _SIDE_HALF:
                continue
            try:
                prem = float(v or 0.0)
            except (TypeError, ValueError):
                continue
            half = _SIDE_HALF[code]
            tot["mid" if half is None else half] += prem
    sided = tot["ask"] + tot["bid"] + tot["mid"]
    if sided <= 0:
        return ""
    session = sum(float(b.get("premium") or 0.0) for b in (buckets or []))
    segs = (("ask", "Ask side", _DIR_INK[_lean_of("ask", call)]),
            ("mid", "Between", "#383b41"),
            ("bid", "Bid side", _DIR_INK[_lean_of("bid", call)]))
    bars, keys = [], []
    for key, word, ink in segs:
        pct = tot[key] / sided * 100.0
        if tot[key] > 0:
            bars.append(f"<i style='width:{pct:.4f}%;background:{ink}'></i>")
        keys.append(f"<span><i style='background:{ink}'></i>"
                    f"{_esc(word)} <b>{pct:.0f}%</b></span>")
    cap = ""
    if session > 0:
        cap = (f"<span class='of'>of {_esc(_fmt_money(sided))}, "
               f"{sided / session * 100:.0f}% of the session</span>")
    return ("<div class='split'><div class='bar'>" + "".join(bars) + "</div>"
            f"<div class='key'>{''.join(keys)}{cap}</div></div>")


def _render_session_chart(buckets: list, cp: str = "C") -> str:
    """Premium per quarter hour, across the whole session, leaning by side.

    ⛔⛔ THIS IS THE ONE THING THE TABLE CANNOT SAY. On the measured 4 Dec 2026
    NVDA $150C session, $30.90M of the $51.35M -- 60.2% -- landed in the single
    bucket 11:15-11:30, and every one of the ten biggest orders is inside it. A
    reader given only the top orders sees a busy session; the truth is one burst
    and a quiet day either side of it, and that changes what the alert means.

    ⚰️ THE BARS USED TO CARRY NO HUE AT ALL, on the argument that painting one
    invites reading a time bucket as a direction. The owner overruled that on
    2026-12-11 and asked for the lean. ⚰️ The rule it became -- AA versus BB only
    -- was overruled in turn on 2026-12-14, because it painted grey over the one
    order the page existed to show. A bar now leans by ASK-SIDE versus BID-SIDE
    premium inside that bucket, read through call/put (`_bucket_lean`), so the
    colour means what the alert means. A bar with no leaning premium of its own
    stays grey.

    ⛔⛔ GREY IS STILL A REAL AND COMMON ANSWER, AND NOT A GAP. A print carries a
    side only after a consolidated-NBBO lookup, those cost a vendor call each,
    and `SIDE_LOOKUP_CAP` spends 120 of them on the biggest prints by premium --
    which cluster in the busy buckets by construction. On the FREE tier nothing
    is sided at all and the whole chart is grey. MID premium leans nothing on any
    tier. The footnote says how much of the premium is actually coloured; without
    it a reader would take a grey bar for "balanced" when it means "not priced".

    ⚠️ The peak's value is the only direct label, and the scale beside the chart
    is what gives every other bar a number. A figure on each of 35 bars is
    unreadable and buries the one that matters.
    """
    rows = [b for b in (buckets or []) if b is not None]
    if len(rows) < 2:
        # One bucket is not a distribution; the band already says the total.
        return ""
    peak = max((float(b.get("premium") or 0.0) for b in rows), default=0.0)
    if peak <= 0:
        return ""
    call = _is_call(cp)
    bars = []
    for b in rows:
        v = float(b.get("premium") or 0.0)
        hit = v >= peak
        # A floor of 2px: a bucket that traded something must not render as
        # nothing, or a quiet hour and a dead one look identical.
        px = max(2, round(v / peak * 117)) if v > 0 else 1
        lean = _bucket_lean(b, call)
        # ⛔ THE LEAN IS A CLASS, NEVER AN INLINE COLOUR. The stylesheet owns
        # every bar ink, which is what lets one rail read `_CSS` and know what
        # the chart can possibly paint -- a `style='background:…'` here would be
        # invisible to it. Only the HEIGHT is inline, because it is per-bucket data.
        klass = " ".join(x for x in ("b", "pk" if hit else "", lean) if x)
        money = _esc(_fmt_money(v))
        label = _esc(b.get("label"))
        # ⛔ THE HOVER NAMES THE DIRECTION IN WORDS, never colour alone, and it
        # names the SIDE OF THE QUOTE with it -- "bearish" on its own hides the
        # fact the colour was derived from, and a reader who disagrees with the
        # put inversion can still see what the tape did.
        half = "ask" if _lean_of("ask", call) == lean else "bid"
        word = {"up": f" {half} side, bullish",
                "down": f" {half} side, bearish"}.get(lean, "")
        bars.append(
            f"<span class='{klass}' title='{label} {money}{word}'>"
            f"<em>{money if hit else ''}</em>"
            f"<i style='height:{px}px'></i></span>")
    marks = [rows[0], rows[len(rows) // 2], rows[-1]]
    axis = "".join(f"<span>{_esc(m.get('label'))}</span>" for m in marks)
    # ⭐ THE SCALE THE CHART WAS MISSING. Three rungs, not a full gridline set:
    # the question a reader asks of a bar is "roughly how big", and top / half /
    # zero answers it in the width a 132px chart can spare.
    scale = "".join(f"<span>{_esc(_fmt_money(peak * f))}</span>"
                    for f in (1.0, 0.5, 0.0))
    share = ""
    total = sum(float(b.get("premium") or 0.0) for b in rows)
    if total > 0:
        top = max(rows, key=lambda b: float(b.get("premium") or 0.0))
        share = (f" The busiest quarter hour, {_esc(top.get('label'))}, carries "
                 f"{peak / total * 100:.0f}% of the session's premium on its own.")
    # ⛔⛔ WHAT COUNTS AS GREY HERE MUST BE WHAT `_bucket_lean` PAINTS GREY, and
    # for two days it was not. This summed all five rungs, so a session whose
    # every print was priced read "Grey is premium with no side: 0%" directly
    # under a chart that was almost entirely grey -- the paragraph and the
    # picture each describing a different definition of the same colour, on the
    # same page. Grey is premium that LEANS NOTHING: unpriced, or MID.
    leaning = sum(float(v or 0.0)
                  for b in rows
                  for code, v in (b.get("by_side") or {}).items()
                  if _SIDE_HALF.get(code) is not None)
    if leaning > 0 and total > 0:
        bull, bear = ("ask", "bid") if call else ("bid", "ask")
        note = (f"<p class='note'>Green is bullish premium, red bearish, counted "
                f"per bucket: on a {'call' if call else 'put'} the "
                f"{bull} side leans bullish and the {bear} side bearish. "
                f"Grey is premium that leans neither way: "
                f"{(total - leaning) / total * 100:.0f}% of this session, either "
                f"because the print was not priced against the quote or because "
                f"it struck between the two, which is not a direction.</p>")
    else:
        note = ("<p class='note'>The bars carry no side here. Pricing a print "
                "against the consolidated quote is a paid read, so an unsigned "
                "session shows size only.</p>")
    return ("<div class='sec'><h2>When the money traded</h2>"
            "<p class='lead'>Premium per 15 minutes, in ET."
            f"{share}</p>"
            f"<div class='plot'><div class='scale'>{scale}</div>"
            f"<div class='col'><div class='chart'>{''.join(bars)}</div>"
            f"<div class='axis'>{axis}</div></div></div>{note}</div>")


def _render_order_note(r: dict, order: str, s: str, cp: str, k: str, x: str,
                       d: str, t: str, shown: int = 0, total: int = 0,
                       limit=None) -> str:
    """The sort toggle, the row cap, and how much of the tape carries a side.

    ⛔ THE COVERAGE SENTENCE IS NOT OPTIONAL. The Side column is filled for the
    biggest prints only, so without this line a reader seeing dashes down the
    page would reasonably conclude the tape had no quote for them. Saying how
    many rows were priced, and what share of the premium that is, is what keeps
    a bounded budget from reading as missing data.

    ⛔ AND NEITHER IS SAYING WHAT WAS HIDDEN. The table shows ten orders out of
    however many there were; a reader who is not told that reads the tenth row
    as the smallest order of the session.
    """
    rows = r.get("prints") or []
    if not rows:
        return ""

    def _q(**over):
        base = {"s": s, "cp": cp, "k": k, "x": x, "d": d, "t": t, "o": order}
        base.update(over)
        return urlencode(base)

    nxt = "premium" if order == "time" else "time"
    word = "biggest first" if nxt == "premium" else "oldest first"

    bits = [f"Showing the {shown:,} biggest of {total:,} orders"
            if (limit is not None and total > shown)
            else f"Showing all {total:,} orders"]
    bits.append(f"grouped from {len(rows):,} tape prints that landed within "
                f"{_cond.CLUSTER_WINDOW_NS // 1_000_000_000}s of each other")

    links = [f"<a href='/flow/alert?{_q(o=nxt, n=('all' if limit is None else limit))}'>"
             f"Show {word}</a>"]
    if limit is not None and total > shown:
        links.append(f"<a href='/flow/alert?{_q(n='all')}'>Show every order</a>")
    else:
        links.append(f"<a href='/flow/alert?{_q(n=DEFAULT_ROWS)}'>"
                     f"Show the top {DEFAULT_ROWS}</a>")

    sides = r.get("sides") or {}
    sided = int(sides.get("sided_prints") or 0)
    total_prem = float((r.get("summary") or {}).get("premium") or 0.0)
    sided_prem = float(sides.get("sided_premium") or 0.0)
    cover = ""
    if sided and total_prem > 0:
        cover = (f" Side is filled for the {sided:,} biggest prints, "
                 f"{sided_prem / total_prem * 100:.0f}% of the session's premium; "
                 "the rest show a dash.")
    return (f"<p class='ord'>{_esc(', '.join(bits))}. "
            + " &middot; ".join(links) + f".{_esc(cover)}</p>")


@router.get("/flow/alert", include_in_schema=False)
def alert_receipt_page(request: Request,
                       s: str = Query(default=""), cp: str = Query(default=""),
                       k: str = Query(default=""), x: str = Query(default=""),
                       d: str = Query(default=""), t: str = Query(default=""),
                       o: str = Query(default="premium"),
                       n: str = Query(default="")):
    """The member-facing page the Discord card links to.

    ⚠️ `o` IS NOT PART OF THE SCOPE AND MUST NEVER BECOME PART OF IT. The token
    signs the contract and the session; the sort order is a view preference, so
    flipping it cannot be allowed to invalidate a link a member is holding.
    `verify_scope_token` reads only the five scope parameters, which is what
    makes adding this one safe.

    ⛔ SERVER-RENDERED, AND NOT A ROUTE IN THE SPA. The summary tier answers a
    caller with NO session, so it cannot live behind `AuthGuard`; and rendering
    it here means the page needs neither the JS bundle nor a second round trip
    to be readable, which is what a member tapping a Discord card on a phone
    actually gets.

    ⛔ IT MUST STAY REGISTERED AHEAD OF `spa_fallback` in api/main.py, which
    answers ANY unmatched path with index.html -- an SPA shell that renders
    nothing for this URL. Railed in tests/test_flow_alert_receipt.py.
    """
    kind, scope = verify_scope_token(s, cp, k, x, d, t)
    if kind != _link.VALID:
        _log_refusal(request, kind, scope)
        body = ("<div class='bad'><h1>This link cannot be opened</h1>"
                f"<p>{_esc(_refusal_message(kind, t, scope))}</p></div>"
                "<p class='foot'>UCT Massive - alert receipt</p>")
        return Response(content=_page("Link unavailable", body),
                        media_type="text/html; charset=utf-8",
                        status_code=_STATUS.get(kind, 403), headers=_NO_STORE)

    cp1 = cp.upper()[:1]
    paid = _viewer_is_paid(request)
    order = "time" if o == "time" else "premium"
    limit = _row_limit(n)
    r = build_receipt(s, cp1, k, x, d, paid)
    label = _contract_label(s, cp1, k, x)

    head = _render_head(s, cp1, k, x, d)

    if not r.get("available"):
        body = head + f"<div class='bad'><p>{_esc(r.get('reason'))}</p></div>"
        return Response(content=_page(label, body),
                        media_type="text/html; charset=utf-8", headers=_NO_STORE)

    sm = r["summary"]
    # ⛔ CLUSTER FIRST, THEN RANK. Ranking raw prints puts each shard of one
    # routed order in the table separately and lets a third of an order outrank
    # a whole one somewhere else. It is done here rather than inside the paid
    # branch only so the band can print the order count; `clusters` is empty for
    # an unpaid caller because `prints` is None, which is what keeps "Orders"
    # off the free page instead of showing it as 0.
    clusters = _cond.cluster_prints(r.get("prints") or []) or []
    # ⚰️ The spread-leg paragraph stood here until 2026-12-11. See
    # `_render_band` for the owner's ruling and for where the number still is.
    parts = [head, _render_context(s, d), _render_band(sm, r.get("prior_oi"), cp1)]

    # ⭐ Aggregate, so it is above the paywall with the band: it names no print.
    # ⛔ THE BAR GOES ABOVE THE CHART IT SUMS, not below it. A total read after
    # its own breakdown is a footnote; read first it is the sentence the chart
    # then spends its height qualifying by time.
    parts.append(_render_split(r.get("buckets") or [], cp1))
    parts.append(_render_session_chart(r.get("buckets") or [], cp1))

    if paid:
        ranked = _order_prints(clusters, order)
        shown = ranked if limit is None else ranked[:limit]
        head_n = (f"The {len(shown):,} biggest orders"
                  if limit is not None and len(ranked) > len(shown)
                  else f"All {len(ranked):,} orders")
        parts.append(_render_orders_fold(
            head_n, len(shown),
            sum(float(c.get("premium") or 0.0) for c in shown),
            _render_prints(shown, cp1)))
        parts.append(_render_order_note(r, order, s, cp1, k, x, d, t,
                                        shown=len(shown), total=len(ranked),
                                        limit=limit))
    else:
        parts.append(
            "<div class='lock'><h2>The individual prints</h2>"
            f"<p>{_esc(r.get('locked'))}</p>"
            "<a class='btn' href='/login'>Sign in</a></div>")

    parts.append("<p class='foot'>UCT Massive - alert receipt. This link is scoped "
                 "to one contract on one session and expires.</p>")
    return Response(content=_page(label, "".join(parts)),
                    media_type="text/html; charset=utf-8", headers=_NO_STORE)
