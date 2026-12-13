"""flow_alert_link.py — the Discord alert's deep link into the prints behind it.

WHY THIS EXISTS
---------------
`build_hot_ticker_embed` (api/notable_flow.py) ships a Hot Ticker alert that
asserts a conclusion, "NVDA 950C, $12.5M, 14x, grade A+, AA", and gives the
reader no way to check it. A member cannot see whether that AA came from nine
prints or one, whether the contracts opened a position or closed one, or whether
any of the premium was a spread leg. This module mints the link that answers
those questions for ONE contract, and nothing else.

⛔ NOT `PUSH_SECRET`, AND NOT `CHART_EDGE_SECRET`. Same reasoning as
chart_edge_token.py, one step further out. `PUSH_SECRET` is UCT's canonical
INTERNAL service credential and also signs webcal export tokens, capture tokens
and OAuth state, so rotating it breaks every member's calendar subscription.
`CHART_EDGE_SECRET` is verified by third-party edge infrastructure. This token
travels inside a Discord webhook message, readable by every member of the
channel and retained by Discord indefinitely, which is the widest blast radius
of the three. It gets its own key with one job, so rotating it invalidates
outstanding alert links and costs nothing else.

⛔ WHAT THE TOKEN DELIBERATELY DOES NOT CARRY. No email, no username, no user
id, no session id, no plan. Because the message is readable by the whole
channel, a per-member identifier in the URL would publish one member's identity
to all of them. The question the link answers is "may the bearer read THIS
contract's prints on THIS session", never "who is this".

⛔ THE SCOPE IS THE SECURITY CONTROL, NOT TIDINESS. The token names one symbol,
one contract and one session date, canonicalised into `scp`, and `verify()`
refuses the token for any other scope. So a link forwarded out of the channel
exposes one contract's prints on one day. It is not a key to the tape, and it
cannot be edited into one: changing any query parameter breaks the signature.

⭐ DARK BY DEFAULT, AND THE DARK PATH IS BYTE-IDENTICAL. With
`FLOW_ALERT_LINK_ENABLED` unset, `embed_link_fields()` returns `{}` and
`description_link_line()` returns None, so an embed built today is exactly the
embed built before this module existed. House convention, the same way
`DARKPOOL_RECORDS_ENABLED` and `CREAM_EOD_ENABLED` ship.

⚠️ MINTING IS NOT ENTITLEMENT. This module answers "is this link well formed and
in scope". Whether the BEARER may read member data is the receiving route's
question, and that route still has to go through `auth_surface_check` and
`open_reads_gate` deliberately. Do not read a VALID classification here as
permission to serve anything.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import time
from datetime import datetime
from typing import Optional, Tuple
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

ET = ZoneInfo("America/New_York")

#: Wire format version. Bump to retire a format without a flag day: mint v2 and
#: let the v1 links expire on their own TTL.
TOKEN_VERSION = 1

#: Classifications returned by `verify()`. SCOPE_MISMATCH is deliberately NOT
#: folded into INVALID: a correctly signed token aimed at the wrong contract is
#: a different event from a forged one, and only one of the two is worth an
#: alarm.
VALID = "VALID"
MISSING = "MISSING"
EXPIRED = "EXPIRED"
INVALID = "INVALID"
SCOPE_MISMATCH = "SCOPE_MISMATCH"

#: Default TTL. A Discord alert is read for days, not minutes: members scroll
#: back to a Friday alert on Monday, and a dead link there is worse than no link.
#: 14 days is long enough for that and short enough that a rotated key or a
#: changed policy drains out in a fortnight without a migration.
DEFAULT_TTL_SECONDS = 14 * 24 * 3600

#: The words on the description link. Owner's call, 2026-12-11: caps and bold,
#: one label for every card.
#:
#: ⛔ CAPS HERE IS NOT A HOUSE-STYLE VIOLATION, AND THE DIFFERENCE MATTERS. The
#: receipt page is sentence case and railed that way
#: (`test_the_page_SHOUTS_at_nobody` reads `_CSS` for `text-transform`). This
#: string is not on that page: it is one call-to-action inside somebody else's
#: chat client, where it is competing with the card's own bold field names for a
#: thumb. Do not "fix" it to sentence case, and do not borrow it back onto the
#: page as a precedent.
LINK_LABEL = "SEE DETAILS"


def _secret() -> str:
    return (os.environ.get("FLOW_ALERT_LINK_SECRET") or "").strip()


def links_enabled() -> bool:
    """⭐ Dark by default. Only "1" arms it, so a stray "false" or "0" stays off."""
    return (os.environ.get("FLOW_ALERT_LINK_ENABLED") or "").strip() == "1"


def ttl_seconds() -> int:
    raw = (os.environ.get("FLOW_ALERT_LINK_TTL_SECONDS") or "").strip()
    if not raw:
        return DEFAULT_TTL_SECONDS
    try:
        value = int(raw)
    except ValueError:
        logger.warning("FLOW_ALERT_LINK_TTL_SECONDS=%r is not an int, using default", raw)
        return DEFAULT_TTL_SECONDS
    return value if value > 0 else DEFAULT_TTL_SECONDS


def public_base() -> str:
    return (os.environ.get("UCT_PUBLIC_BASE") or "https://uctintelligence.com").rstrip("/")


def _b64u(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64u_decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign(payload_b64: str, secret: str) -> str:
    return _b64u(hmac.new(secret.encode("utf-8"),
                          payload_b64.encode("ascii"),
                          hashlib.sha256).digest())


# ── Canonical scope ────────────────────────────────────────────────────────

def _canon_strike(strike) -> str:
    """950 and 950.0 and "950.00" are ONE strike, so they must canonicalise to
    one string. Otherwise the same contract mints two different signatures and a
    link built from a float payload fails against a link verified from a CSV
    string."""
    try:
        value = float(strike)
    except (TypeError, ValueError):
        return ""
    if value != value or value in (float("inf"), float("-inf")):
        return ""
    text = f"{value:.4f}".rstrip("0").rstrip(".")
    return text or "0"


def _canon_date(raw) -> str:
    """Any of 6/20/2026, 06-20-2026, 2026-06-20 to 2026-06-20. Returns "" when
    it cannot be read, and callers treat "" as "no scope, no link"."""
    if not raw:
        return ""
    text = str(raw).strip()
    if not text:
        return ""
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m-%d-%Y", "%m/%d/%y", "%m-%d-%y"):
        try:
            return datetime.strptime(text, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return ""


def scope_key(sym: str, cp: str, strike, expiry, session_date) -> str:
    """The one canonical string the signature covers.

    ⛔ ONE STRING, NOT FIVE FIELDS, ON PURPOSE. A multi-field comparison invites
    a partial check ("we compared symbol and strike"), and a partial scope check
    is the whole vulnerability. There is exactly one value to compare, and an
    empty component makes the whole key empty so nothing is minted for a payload
    we could not read.
    """
    s = (str(sym or "").strip().upper())
    c = (str(cp or "").strip().upper()[:1])
    k = _canon_strike(strike)
    x = _canon_date(expiry)
    d = _canon_date(session_date)
    # ⛔ AN OCC STRING IS NOT A TICKER. The curated tiers' `symbol` key holds the
    # whole contract id (`O:NVDA270618C00950000`), so a reader that fell back to
    # it would sign a scope whose first field is a contract, not an underlying.
    # Refused here rather than in the reader, because this is the one place every
    # caller funnels through.
    if s.startswith("O:"):
        return ""
    if not (s and c in ("C", "P") and k and x and d):
        return ""
    return f"{s}|{c}|{k}|{x}|{d}"


# ── Mint and verify ────────────────────────────────────────────────────────

def mint(scope: str, now: Optional[int] = None, ttl: Optional[int] = None) -> Optional[str]:
    """Return a signed token for `scope`, or None.

    ⚠️ NONE IS THE SAFE ANSWER, NOT AN EXCEPTION. An unset secret, a disabled
    flag or an unreadable payload must mean "this alert simply ships without a
    link", which is exactly today's behaviour. Raising here would turn a missing
    environment variable into a failed Discord post, i.e. a silent alerting
    outage, which is far worse than an alert with no link.
    """
    if not scope:
        return None
    secret = _secret()
    if not secret:
        return None
    issued = int(now if now is not None else time.time())
    lifetime = ttl if ttl is not None else ttl_seconds()
    payload = {"v": TOKEN_VERSION, "iat": issued, "exp": issued + lifetime, "scp": scope}
    payload_b64 = _b64u(json.dumps(payload, separators=(",", ":"),
                                   sort_keys=True).encode("utf-8"))
    return f"v{TOKEN_VERSION}.{payload_b64}.{_sign(payload_b64, secret)}"


def _verified_payload(token: Optional[str],
                      expect_scope: str) -> Tuple[Optional[dict], Optional[str]]:
    """`(payload, None)` once a token is proven OURS and proven IN SCOPE, else
    `(None, classification)` naming the refusal that stopped it.

    ⭐ EVERYTHING `verify` DOES EXCEPT THE CLOCK, split out so the expired page
    can ask what lifetime a dead link carried WITHOUT a second, drifting copy of
    the signature check. One place decides a token is ours; both callers use it.

    ⛔ PRIVATE, AND ITS PAYLOAD STAYS PRIVATE. `verify` still hands a body back
    only for VALID, and the one other caller takes an integer out of this and
    never the dict itself.
    """
    if not token:
        return None, MISSING
    secret = _secret()
    if not secret:
        # No key: nothing can be trusted. Not MISSING, the token was present.
        return None, INVALID
    if not expect_scope:
        # The caller could not canonicalise what it is serving, so there is
        # nothing to compare against and no safe way to say yes.
        return None, SCOPE_MISMATCH

    parts = token.split(".")
    if len(parts) != 3:
        return None, INVALID
    version_tag, payload_b64, sig = parts
    if version_tag != f"v{TOKEN_VERSION}":
        return None, INVALID

    # ⛔ SIGNATURE FIRST, ALWAYS. Parsing attacker-controlled JSON before proving
    # it is ours would let an unsigned payload steer the code that runs next.
    if not hmac.compare_digest(sig, _sign(payload_b64, secret)):
        return None, INVALID

    try:
        payload = json.loads(_b64u_decode(payload_b64).decode("utf-8"))
    except Exception:  # noqa: BLE001 - any malformed body is simply not a token
        return None, INVALID
    if not isinstance(payload, dict) or payload.get("v") != TOKEN_VERSION:
        return None, INVALID

    exp = payload.get("exp")
    iat = payload.get("iat")
    if not isinstance(exp, int) or not isinstance(iat, int):
        return None, INVALID

    scope = payload.get("scp")
    if not isinstance(scope, str) or not scope:
        return None, INVALID

    # ⭐ SCOPE BEFORE EXPIRY. A token for the wrong contract is the interesting
    # event whether or not it has also expired, and reporting EXPIRED for it
    # would hide an attempt to widen a link behind a routine-looking word.
    if not hmac.compare_digest(scope, expect_scope):
        return None, SCOPE_MISMATCH

    return payload, None


def verify(token: Optional[str], expect_scope: str,
           now: Optional[int] = None) -> Tuple[str, Optional[dict]]:
    """Classify a token against the scope the caller is about to serve.

    Returns (classification, payload). The payload is returned only for VALID,
    so no caller can read a field off an unverified body by accident.
    """
    payload, refusal = _verified_payload(token, expect_scope)
    if refusal is not None:
        return refusal, None

    moment = int(now if now is not None else time.time())
    if moment >= payload["exp"]:
        return EXPIRED, None

    return VALID, payload


def expired_lifetime_seconds(token: Optional[str], expect_scope: str,
                             now: Optional[int] = None) -> Optional[int]:
    """How long a DEAD link was minted to live: its own `exp - iat`.

    ⛔⛔ THE LIFETIME IS THE TOKEN'S OWN, NEVER `ttl_seconds()`. The expired
    page used to tell every holder "good for 14 days" because it read today's
    SETTING, so a link minted under a 2-day TTL was told, in confident type, a
    number that had never applied to it -- the owner hit exactly this on
    2026-12-12 holding a 12/09 link, and reasonably read it as a failed deploy.
    The setting describes what we mint NEXT. Only `exp - iat` describes the link
    that is actually in somebody's hand.

    ⚠️ NOTHING UNLESS IT IS OURS, IN SCOPE, AND ALREADY EXPIRED. This must not
    become a way to learn anything about a token that failed for some other
    reason, and a live link has no business rendering expired copy.
    """
    payload, refusal = _verified_payload(token, expect_scope)
    if refusal is not None:
        return None

    moment = int(now if now is not None else time.time())
    if moment < payload["exp"]:
        return None

    span = payload["exp"] - payload["iat"]
    return span if span > 0 else None


# ── The link ───────────────────────────────────────────────────────────────

def _read_contract(item: dict) -> tuple:
    """`(sym, cp, strike, expiry)` from EITHER alert shape.

    Two producers, two shapes, one reader, because the alert family this links
    from is the owner's open question and the module must not care:

      * **Notable Flow** (`notable_flow.build_hot_ticker_embed`) nests the
        contract under `topContract` and names the strike `K`.
      * **The curated tiers** (`live_massive_router._row_to_alert`) are FLAT and
        name the underlying `ticker`.

    ⛔ `item["symbol"]` IS NOT THE TICKER in the curated shape: it is the OCC
    string. It is deliberately NOT consulted here, and `scope_key` refuses an
    `O:` value as a second line of defence.
    """
    top = item.get("topContract") or {}
    if not isinstance(top, dict):
        top = {}

    def pick(*pairs):
        for src_, key in pairs:
            val = src_.get(key)
            if val is not None and val != "":
                return val
        return None

    sym = pick((item, "sym"), (item, "ticker")) or ""
    cp = pick((top, "cp"), (top, "CP"), (item, "cp"), (item, "CP")) or ""
    strike = pick((top, "K"), (top, "strike"), (item, "strike"), (item, "K"))
    expiry = pick((top, "exp"), (top, "E"),
                  (item, "exp"), (item, "E"), (item, "ExpirationDate")) or ""
    return sym, cp, strike, expiry


def alert_detail_url(item: dict, session_date=None,
                     now: Optional[int] = None) -> Optional[str]:
    """Build the member-facing link for one alert item, or None.

    `item` is either producer's payload; see `_read_contract` for why this reads
    both rather than picking one.
    """
    if not links_enabled():
        return None
    if not isinstance(item, dict):
        return None

    sym, cp, strike, expiry = _read_contract(item)
    day = session_date or datetime.now(ET).date().isoformat()

    scope = scope_key(sym, cp, strike, expiry, day)
    if not scope:
        return None
    token = mint(scope, now=now)
    if not token:
        return None

    # The query carries the scope in readable form AND the token that signs it.
    # Readable, because a support conversation about a broken link should not
    # need a base64 decoder; signed, because readable is not the same as
    # trustworthy and the route compares the two.
    s, c, k, x, d = scope.split("|")
    from urllib.parse import urlencode
    query = urlencode({"s": s, "cp": c, "k": k, "x": x, "d": d, "t": token})
    return f"{public_base()}/flow/alert?{query}"


def embed_link_fields(item: dict, session_date=None,
                      now: Optional[int] = None,
                      include_footer: bool = True) -> dict:
    """The embed keys to merge in, or `{}` when the feature is dark.

    Returning a dict to splat keeps each call site a single line and keeps the
    dark path provably identical to the old output.

    ⛔ `include_footer=False` FOR AN EMBED THAT ALREADY HAS A FOOTER. The curated
    tiers' builder (`live_massive_router._massive_embed`) sets either `author`
    (with the UCT logo) or `footer` ("... · UCT Massive") on every card, so
    splatting a footer in would silently REPLACE that branding. `url` is free on
    both builders; `footer` is not. The caller that owns a footer passes False
    and puts the link in the description instead.
    """
    url = alert_detail_url(item, session_date=session_date, now=now)
    if not url:
        return {}
    if not include_footer:
        return {"url": url}
    return {"url": url, "footer": {"text": "UCT, tap the title for the prints"}}


def description_link_line(item: dict, session_date=None,
                          now: Optional[int] = None) -> Optional[str]:
    """A markdown link for the embed description, or None when dark.

    ⭐ WHY BOTH THIS AND THE TITLE URL. A Discord webhook CANNOT send message
    components, so there is no button available: components are bot-only, and
    the bot took a 403 on this surface (hence FLOW_CMD_WEBHOOK_URL). The title
    link and a description link are the only two click targets a webhook has,
    and on a phone the description line is the larger tap target of the two.

    ⛔ ONE FIXED LABEL, CAPS AND BOLD (owner's call, 2026-12-11). It replaced a
    pair of labels that named the print count ("See all 329 prints, side by
    side" / "See the prints behind this"), so `hits` is deliberately no longer
    read here. If the count is ever wanted back it belongs OUTSIDE the link
    text, because the count is a fact about the alert and this line is a verb.

    ⚠️ AND THE COLOUR IS NOT OURS TO SET. The owner asked for the link to stop
    reading dull blue; Discord gives no way to do it. A masked link renders in
    the client's own link colour, embeds carry no inline-text colour, and the
    one ANSI surface that can colour text (a code block) cannot hold a link at
    all. Caps and bold are the whole of the available lever here; the other one
    is the embed's accent bar, which belongs to the card builder, not to this.
    """
    url = alert_detail_url(item, session_date=session_date, now=now)
    if not url:
        return None
    return f"\n[**{LINK_LABEL}**]({url})"
