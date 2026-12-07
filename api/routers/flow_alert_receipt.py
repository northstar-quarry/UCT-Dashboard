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

⚠️ WHAT THIS DELIBERATELY DOES NOT SHOW (deferred, not forgotten). The per-print
BID/ASK SIDE (A/AA/B/BB) and the PRIOR OI both live in `flow.db`, which exists
only on the flow-worker's volume, so showing them needs a route on that pod and
therefore a hand-shipped flow-worker deploy. Everything here is served from the
vendor's `/v3/trades` instead, so this change needs NO worker deploy to arm.
Adding side is a follow-up that should ride the worker deploy the minting side
needs anyway.
"""
from __future__ import annotations

import hmac
import html
import logging
import os
from datetime import datetime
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
    _link.EXPIRED: "This link has expired. Alert links are good for 14 days.",
}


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
        # ⛔ The KEY IS PRESENT AND NULL on purpose, with the reason beside it, so
        # the page renders a teaser rather than an empty table and a reader can
        # tell "locked" from "no prints".
        out["prints"] = None
        out["locked"] = "Sign in with a paid plan to see the individual prints."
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
                             "message": _MESSAGE.get(kind, "This link is not valid.")},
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


_CSS = """
*{box-sizing:border-box}
body{margin:0;background:#0b0e13;color:#e6e9ef;
  font:15px/1.55 ui-sans-serif,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:760px;margin:0 auto;padding:28px 18px 64px}
.eyebrow{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#7d8699}
h1{font-size:25px;margin:.3em 0 .1em;letter-spacing:-.01em}
.sub{color:#9aa3b5;font-size:13px;margin-bottom:26px}
.band{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:1px;
  background:#1b2030;border:1px solid #1b2030;border-radius:10px;overflow:hidden;margin:0 0 12px}
.cell{background:#111622;padding:13px 14px}
.cell .n{font-size:19px;font-weight:620;letter-spacing:-.02em}
.cell .l{font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;color:#7d8699;margin-top:3px}
.hl .n{color:#f0b32d}
.note{color:#9aa3b5;font-size:12.5px;margin:14px 0 0}
table{width:100%;border-collapse:collapse;margin-top:20px;font-variant-numeric:tabular-nums}
th{text-align:right;font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;
  color:#7d8699;font-weight:600;padding:8px 10px;border-bottom:1px solid #1b2030}
th:first-child,td:first-child{text-align:left}
td{text-align:right;padding:8px 10px;border-bottom:1px solid #141927;font-size:13.5px}
.tag{display:inline-block;font-size:10px;letter-spacing:.05em;padding:1.5px 5px;
  border-radius:4px;margin-left:4px;vertical-align:1px}
.ml{background:#2a2136;color:#c9a6f0}
.sd{display:inline-block;min-width:34px;text-align:center;font-size:10.5px;
  font-weight:650;letter-spacing:.04em;padding:2px 6px;border-radius:4px}
.s-AA{background:#0f2b20;color:#5fd3a3}
.s-A{background:#17241f;color:#93c9ae}
.s-MID{background:#1a2030;color:#9aa3b5}
.s-B{background:#2a1d1f;color:#d7a19e}
.s-BB{background:#36181b;color:#f0736a}
.s-none{color:#4b5365}
.n{display:inline-block;margin-left:6px;padding:1px 5px;border-radius:4px;background:#1d1f24;color:#8f9098;font-size:10.5px;font-weight:600}
.sx{display:block;margin-top:3px;color:#7a7b82;font-size:10.5px;font-variant-numeric:tabular-nums}
.ty{display:inline-block;font-size:10px;letter-spacing:.06em;color:#8e9ab5}
.lad{margin:18px 0 0;border:1px solid #1b2030;border-radius:10px;padding:14px 15px;background:#0f141f}
.lad h2{font-size:12.5px;margin:0 0 11px;font-weight:620;color:#e6e9ef}
.lrow{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.lbar{flex:1 1 auto;height:15px;background:#0b0e13;border-radius:3px;overflow:hidden}
.lbar i{display:block;height:100%;border-radius:3px}
.lamt{width:74px;text-align:right;font-size:12.5px;font-variant-numeric:tabular-nums}
.lpct{width:42px;text-align:right;font-size:11.5px;color:#7d8699;font-variant-numeric:tabular-nums}
.ord{font-size:12px;color:#7d8699;margin:16px 0 0}
.ord a{color:#f0b32d}
.iso{background:#13262c;color:#7fd4c1}
.eh{background:#2b2318;color:#e0b878}
.lock{border:1px solid #1b2030;border-radius:10px;padding:20px;margin-top:20px;background:#0f141f}
.lock h2{font-size:15px;margin:0 0 6px}
.lock p{color:#9aa3b5;font-size:13px;margin:0 0 14px}
.btn{display:inline-block;background:#f0b32d;color:#15120a;text-decoration:none;
  font-weight:620;font-size:13.5px;padding:9px 16px;border-radius:7px}
.foot{color:#5f677a;font-size:11.5px;margin-top:34px;border-top:1px solid #141927;padding-top:14px}
.bad{border:1px solid #3a2026;background:#160f12;border-radius:10px;padding:22px}
.bad h1{font-size:19px;margin:0 0 8px}
.bad p{color:#9aa3b5;font-size:13.5px;margin:0}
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
        f"<body><div class='wrap'>{body}</div></body></html>"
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


#: The bar colour for each rung. Lightness differs as well as hue, so the
#: ladder is still readable to a reader who cannot separate red from green.
_SIDE_INK = {"AA": "#3fbf9a", "A": "#7fb79d", "MID": "#5c6478",
             "B": "#c9817d", "BB": "#e8665a"}

_SIDE_WORD = {"AA": "above the ask", "A": "at the ask", "MID": "between",
              "B": "at the bid", "BB": "below the bid"}


def _render_prints(clusters: list) -> str:
    """One row per ORDER, biggest first, not one row per tape print.

    ⛔ THE COUNT BADGE IS LOAD-BEARING. A row reading 3,999 at 9.56 that was
    actually three fills is a different fact from one print of 3,999, and a
    reader pricing liquidity needs to tell them apart. `x3` is how the row
    admits it is a rollup.

    ⚠️ A mixed-side cluster names its dominant side AND shows the split. One
    sweep crossing venues whose quotes differ is genuinely AA on one and A on
    another; printing only the dominant would state a cleaner fact than the
    tape supports.
    """
    rows = []
    for c in clusters:
        tags = ""
        if c.get("is_extended_hours"):
            tags += "<span class='tag eh'>EXT</span>"
        ts = c.get("ts_ns") or 0
        try:
            clock = datetime.fromtimestamp(ts / 1e9, tz=ET).strftime("%H:%M:%S")
        except (ValueError, OSError, OverflowError, TypeError):
            clock = "-"
        n = int(c.get("count") or 1)
        if n > 1:
            tags += f"<span class='n'>x{n}</span>"
        side = c.get("side")
        # ⚠️ A dash, never a word. `side` is None both for a cluster we did not
        # spend a lookup on and for one whose quote could not be read, and a
        # word here would tell a reader those two silences apart when they are
        # not. How many rows were priced is said once, in the footnote.
        side_cell = (f"<span class='sd s-{_esc(side)}'>{_esc(side)}</span>"
                     if side else "<span class='s-none'>-</span>")
        if c.get("mixed"):
            by = c.get("sides") or {}
            split = " ".join(f"{code} {by[code]:,}"
                             for code in _cond.SIDE_CODES if by.get(code))
            side_cell += f"<span class='sx'>{_esc(split)}</span>"
        rows.append(
            f"<tr><td>{_esc(clock)}{tags}</td>"
            f"<td>{side_cell}</td>"
            f"<td><span class='ty'>{_esc(c.get('type') or '')}</span></td>"
            f"<td>{c.get('size') or 0:,}</td>"
            f"<td>{float(c.get('price') or 0):,.2f}</td>"
            f"<td>{_esc(_fmt_money(c.get('premium')))}</td></tr>")
    if not rows:
        return "<p class='note'>No prints on the tape for this contract on this session.</p>"
    return ("<table><thead><tr><th>Time (ET)</th><th>Side</th><th>Type</th>"
            "<th>Size</th><th>Price</th><th>Premium</th></tr></thead><tbody>"
            + "".join(rows) + "</tbody></table>")


def _render_ladder(sides: dict) -> str:
    """Where the priced premium hit the quote.

    ⛔ AA AND BB ARE THE ONLY RUNGS THAT MEAN A DIRECTION, and the footnote says
    so rather than leaving a reader to assume at-the-bid is a sell. The measured
    NVDA session is the argument for saying it out loud: 43% of the priced
    premium went off AT the ask and 38% between the quotes, so a page that
    folded A into "bullish" would report four times the conviction the tape
    supports.
    """
    by = (sides or {}).get("by_side") or {}
    sided = float((sides or {}).get("sided_premium") or 0.0)
    if sided <= 0:
        return ""
    peak = max([float(v or 0.0) for v in by.values()] or [0.0]) or 1.0
    out = ["<div class='lad'><h2>Where the premium hit the quote</h2>"]
    for code in _cond.SIDE_CODES:
        amt = float(by.get(code) or 0.0)
        out.append(
            "<div class='lrow'>"
            f"<span class='sd s-{code}'>{code}</span>"
            f"<span class='lpct' style='width:86px;text-align:left;color:#9aa3b5'>"
            f"{_SIDE_WORD[code]}</span>"
            f"<span class='lbar'><i style='width:{amt / peak * 100:.1f}%;"
            f"background:{_SIDE_INK[code]}'></i></span>"
            f"<span class='lamt'>{_esc(_fmt_money(amt))}</span>"
            f"<span class='lpct'>{amt / sided * 100:.0f}%</span>"
            "</div>")
    amb = float((sides or {}).get("ambiguous_premium") or 0.0)
    out.append(
        "<p class='note' style='margin-top:11px'>Read from the consolidated NBBO "
        "at each print. Only <b>AA</b> and <b>BB</b> carry a direction: a print "
        "at the bid is not automatically a sell, and one at the ask is not "
        f"automatically a buy, so {amb / sided * 100:.0f}% of this premium stays "
        "ambiguous rather than being counted as a lean.</p></div>")
    return "".join(out)


def _render_band(sm: dict) -> str:
    def cell(n, label, hl=False):
        klass = "cell hl" if hl else "cell"
        return (f"<div class='{klass}'><div class='n'>{n}</div>"
                f"<div class='l'>{label}</div></div>")
    ml_pct = sm.get("ml_premium_pct") or 0.0
    return "<div class='band'>" + "".join([
        cell(f"{sm.get('prints') or 0:,}", "Prints"),
        cell(f"{sm.get('size') or 0:,}", "Contracts"),
        cell(_esc(_fmt_money(sm.get("premium"))), "Premium"),
        cell(f"{ml_pct:.0f}%", "Spread-leg premium", hl=ml_pct >= 50),
        cell(f"{sm.get('iso_prints') or 0:,}", "ISO sweeps"),
    ]) + "</div>"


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
                f"<p>{_esc(_MESSAGE.get(kind, 'This link is not valid.'))}</p></div>"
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

    head = (f"<div class='eyebrow'>Alert receipt - {_esc(d)}</div>"
            f"<h1>{_esc(label)}</h1>"
            "<div class='sub'>Every print the tape recorded for this contract on "
            "this session, cancellations removed.</div>")

    if not r.get("available"):
        body = head + f"<div class='bad'><p>{_esc(r.get('reason'))}</p></div>"
        return Response(content=_page(label, body),
                        media_type="text/html; charset=utf-8", headers=_NO_STORE)

    sm = r["summary"]
    parts = [head, _render_band(sm)]

    # ⭐ The one line that answers the question the alert provokes. Spread-leg
    # share is quoted BY PREMIUM, not by count: on the vendor's own
    # unusual-activity feed multi-leg was 20% of prints but 90% of premium, so a
    # count understates it fourfold (measured in flow_print_conditions.summarize).
    if (sm.get("prints") or 0) > 0:
        parts.append(
            f"<p class='note'>{sm['prints']:,} print(s) made up this alert. "
            f"{_fmt_money(sm.get('ml_premium'))} of the "
            f"{_fmt_money(sm.get('premium'))} total "
            f"({(sm.get('ml_premium_pct') or 0):.0f}%) printed as a spread leg, "
            "which is premium that was hedged or paired rather than an outright bet.</p>")

    if paid:
        # ⛔ CLUSTER FIRST, THEN RANK. Ranking raw prints puts each shard of one
        # routed order in the table separately and lets a third of an order
        # outrank a whole one somewhere else.
        clusters = _cond.cluster_prints(r.get("prints") or []) or []
        ranked = _order_prints(clusters, order)
        shown = ranked if limit is None else ranked[:limit]
        parts.append(_render_ladder(r.get("sides") or {}))
        parts.append(_render_prints(shown))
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
