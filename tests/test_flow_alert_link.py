"""The Discord alert's deep-link token — format, scope, and what it must not say.

WHAT THIS FILE EXISTS TO MAKE IMPOSSIBLE
----------------------------------------
This token rides inside a Discord webhook message. Every member of the channel
can read it, Discord retains it indefinitely, and anyone can forward it. That is
a wider blast radius than either of the repo's other signed artifacts, so three
properties are security-load-bearing and each has a rail here:

1. ⛔ **IT MUST NOT SAY WHO.** A per-member identifier in a URL posted to a
   shared channel publishes one member's identity to the whole channel. A rail
   pins the payload's exact key set, so adding `user_id` takes a deliberate edit
   and a reason, not a convenient afternoon.
2. ⛔ **THE SCOPE MUST HOLD.** A forwarded link may expose one contract's prints
   on one day. It must not be editable into a key to the tape, so every scope
   component is pinned independently: change the symbol, the strike, the call/put
   or the session date and the token must refuse.
3. ⛔ **THE DARK PATH MUST BE BYTE-IDENTICAL.** The feature ships dark, so with
   the flag unset the embed must gain nothing at all. A rail asserts the empty
   dict rather than "falsy", because `{"url": None}` is falsy in the wrong place
   and would put a null into a Discord payload.
"""
from __future__ import annotations

import base64
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from api import flow_alert_link as fal  # noqa: E402

SECRET = "unit-test-alert-link-secret"

ITEM = {
    "sym": "NVDA",
    "topContract": {"cp": "C", "K": 950, "exp": "6/18/2027", "hits": 14},
}
DAY = "2026-12-02"


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("FLOW_ALERT_LINK_SECRET", SECRET)
    monkeypatch.setenv("FLOW_ALERT_LINK_ENABLED", "1")
    monkeypatch.delenv("FLOW_ALERT_LINK_TTL_SECONDS", raising=False)
    monkeypatch.setenv("UCT_PUBLIC_BASE", "https://uctintelligence.com")


def _scope():
    return fal.scope_key("NVDA", "C", 950, "6/18/2027", DAY)


def _payload_of(token: str) -> dict:
    body = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))


# ── 1. It must not say who ─────────────────────────────────────────────────

def test_payload_key_set_is_exactly_four_and_names_nobody():
    payload = _payload_of(fal.mint(_scope()))
    assert set(payload) == {"v", "iat", "exp", "scp"}


def test_no_identity_field_reaches_the_url():
    url = fal.alert_detail_url(ITEM, session_date=DAY)
    lowered = url.lower()
    for forbidden in ("email", "@", "user_id", "userid", "session", "plan", "uid"):
        assert forbidden not in lowered, forbidden


# ── 2. The scope must hold ─────────────────────────────────────────────────

def test_right_scope_is_valid():
    assert fal.verify(fal.mint(_scope()), _scope())[0] == fal.VALID


@pytest.mark.parametrize("sym,cp,strike,exp", [
    ("AMD", "C", 950, "6/18/2027"),    # another underlying
    ("NVDA", "P", 950, "6/18/2027"),   # the put, not the call
    ("NVDA", "C", 960, "6/18/2027"),   # a neighbouring strike
    ("NVDA", "C", 950, "6/18/2026"),   # another expiry
])
def test_every_contract_component_is_pinned(sym, cp, strike, exp):
    token = fal.mint(_scope())
    other = fal.scope_key(sym, cp, strike, exp, DAY)
    assert fal.verify(token, other)[0] == fal.SCOPE_MISMATCH


def test_the_session_date_is_pinned_so_one_link_is_not_every_day():
    token = fal.mint(_scope())
    yesterday = fal.scope_key("NVDA", "C", 950, "6/18/2027", "2026-12-01")
    assert fal.verify(token, yesterday)[0] == fal.SCOPE_MISMATCH


def test_scope_is_checked_before_expiry():
    """⭐ A token aimed at the WRONG contract is the interesting event whether or
    not it has also expired. Reporting EXPIRED for it would file an attempt to
    widen a link under a routine-looking word."""
    token = fal.mint(_scope(), now=1000, ttl=10)
    other = fal.scope_key("AMD", "C", 950, "6/18/2027", DAY)
    assert fal.verify(token, other, now=9999)[0] == fal.SCOPE_MISMATCH


def test_a_caller_that_cannot_canonicalise_gets_no_for_an_answer():
    """An empty expectation must never admit a token. Without this, a route that
    failed to parse its own query string would serve whatever it was handed."""
    assert fal.verify(fal.mint(_scope()), "")[0] == fal.SCOPE_MISMATCH


# ── Canonicalisation: one contract, one signature ──────────────────────────

def test_float_int_and_string_strikes_canonicalise_together():
    """Without this the same contract mints two signatures depending on whether
    the strike arrived as a float from JSON or a string from a CSV."""
    assert (fal.scope_key("NVDA", "C", 950, "6/18/2027", DAY)
            == fal.scope_key("NVDA", "C", 950.0, "6/18/2027", DAY)
            == fal.scope_key("NVDA", "C", "950.00", "6/18/2027", DAY))


def test_all_three_date_forms_canonicalise_together():
    assert (fal.scope_key("NVDA", "C", 950, "6/18/2027", DAY)
            == fal.scope_key("NVDA", "C", 950, "06-18-2027", DAY)
            == fal.scope_key("NVDA", "C", 950, "2027-06-18", DAY))


def test_a_fractional_strike_survives():
    assert fal.scope_key("F", "P", 12.5, "6/18/2027", DAY).split("|")[2] == "12.5"


@pytest.mark.parametrize("sym,cp,strike,exp", [
    ("", "C", 950, "6/18/2027"),
    ("NVDA", "X", 950, "6/18/2027"),     # neither call nor put
    ("NVDA", "C", None, "6/18/2027"),
    ("NVDA", "C", 950, ""),
    ("NVDA", "C", "abc", "6/18/2027"),
    ("NVDA", "C", 950, "not-a-date"),
])
def test_an_unreadable_payload_yields_no_scope_and_so_no_link(sym, cp, strike, exp):
    assert fal.scope_key(sym, cp, strike, exp, DAY) == ""
    assert fal.mint("") is None


# ── Forgery, staleness, rotation ───────────────────────────────────────────

def test_a_tampered_signature_is_invalid():
    token = fal.mint(_scope())
    assert fal.verify(token[:-4] + "AAAA", _scope())[0] == fal.INVALID


def test_a_tampered_payload_is_invalid():
    v, body, sig = fal.mint(_scope()).split(".")
    forged = json.dumps({"v": 1, "iat": 0, "exp": 9999999999,
                         "scp": "AMD|C|950|2027-06-18|2026-12-02"}).encode()
    body2 = base64.urlsafe_b64encode(forged).decode().rstrip("=")
    assert fal.verify(f"{v}.{body2}.{sig}", _scope())[0] == fal.INVALID


@pytest.mark.parametrize("bad", ["", "nope", "a.b", "a.b.c.d", "v9.x.y"])
def test_malformed_tokens_never_say_valid(bad):
    assert fal.verify(bad, _scope())[0] in (fal.INVALID, fal.MISSING)


def test_expiry_is_enforced():
    token = fal.mint(_scope(), now=1000, ttl=10)
    assert fal.verify(token, _scope(), now=1005)[0] == fal.VALID
    assert fal.verify(token, _scope(), now=1010)[0] == fal.EXPIRED


def test_rotating_the_key_invalidates_outstanding_links(monkeypatch):
    token = fal.mint(_scope())
    monkeypatch.setenv("FLOW_ALERT_LINK_SECRET", "a-different-secret")
    assert fal.verify(token, _scope())[0] == fal.INVALID


def test_the_chart_edge_key_cannot_sign_this_token(monkeypatch):
    """⛔ Separate keys, separate jobs. If these ever shared a secret, a
    compromise of the edge key would also mint member drill-down links."""
    token = fal.mint(_scope())
    monkeypatch.delenv("FLOW_ALERT_LINK_SECRET", raising=False)
    monkeypatch.setenv("CHART_EDGE_SECRET", SECRET)
    assert fal.verify(token, _scope())[0] == fal.INVALID


def test_no_secret_means_no_token_not_an_exception(monkeypatch):
    """⚠️ None is the safe answer. Raising here would turn a missing environment
    variable into a failed Discord post, i.e. a silent alerting outage."""
    monkeypatch.delenv("FLOW_ALERT_LINK_SECRET", raising=False)
    assert fal.mint(_scope()) is None
    assert fal.alert_detail_url(ITEM, session_date=DAY) is None
    assert fal.embed_link_fields(ITEM, session_date=DAY) == {}


# ── 3. The dark path must be byte-identical ────────────────────────────────

def test_dark_adds_exactly_nothing(monkeypatch):
    monkeypatch.setenv("FLOW_ALERT_LINK_ENABLED", "0")
    assert fal.embed_link_fields(ITEM, session_date=DAY) == {}
    assert fal.description_link_line(ITEM, session_date=DAY) is None
    assert fal.alert_detail_url(ITEM, session_date=DAY) is None


@pytest.mark.parametrize("value", ["", "0", "true", "yes", "TRUE", "on", " "])
def test_only_the_literal_one_arms_it(monkeypatch, value):
    """A stray "true" must not arm a member-facing surface."""
    monkeypatch.setenv("FLOW_ALERT_LINK_ENABLED", value)
    assert fal.links_enabled() is False
    assert fal.embed_link_fields(ITEM, session_date=DAY) == {}


def test_armed_adds_a_url_and_a_footer_and_nothing_else():
    fields = fal.embed_link_fields(ITEM, session_date=DAY)
    assert set(fields) == {"url", "footer"}
    assert fields["url"].startswith("https://uctintelligence.com/flow/alert?")


def test_the_description_line_is_a_markdown_link_in_BOLD_CAPS():
    """⭐ A webhook cannot send buttons, so the title URL and a description link
    are the only two click targets available.

    ⚰️ THIS PINNED "See all 14 prints" UNTIL 2026-12-11. The owner replaced the
    count-naming label with one fixed call to action in caps and bold, so the
    rail follows the decision rather than the wording it replaced.

    ⛔ THE ASTERISKS ARE INSIDE THE BRACKETS, AND THAT IS THE ONLY ORDER DISCORD
    RENDERS. `**[x](url)**` emboldens nothing and shows the stars as literal
    text, which is why the markup is asserted and not just the words.
    """
    line = fal.description_link_line(ITEM, session_date=DAY)
    assert "[**SEE DETAILS**](" in line
    assert line.strip().startswith("[") and "](https://" in line


def test_the_label_is_the_SAME_with_or_without_a_hit_count():
    """⛔ ONE LABEL FOR EVERY CARD. The two-label split is what was removed; a
    reintroduced count-aware branch would turn this green-on-both into a
    difference, so the rail compares the shapes rather than checking each.
    """
    item = {"sym": "NVDA", "topContract": {"cp": "C", "K": 950, "exp": "6/18/2027"}}
    bare = fal.description_link_line(item, session_date=DAY)
    assert "[**SEE DETAILS**](" in bare
    # ⚠️ The URLs differ (different scope), so only the label is compared.
    assert (bare.split("](")[0]
            == fal.description_link_line(ITEM, session_date=DAY).split("](")[0])


def test_the_url_carries_the_readable_scope_and_the_token():
    url = fal.alert_detail_url(ITEM, session_date=DAY)
    for part in ("s=NVDA", "cp=C", "k=950", "x=2027-06-18", f"d={DAY}", "t=v1."):
        assert part in url, part


def test_a_url_built_from_the_item_verifies_against_its_own_scope():
    """The round trip the receiving route will actually perform."""
    from urllib.parse import parse_qs, urlparse
    q = parse_qs(urlparse(fal.alert_detail_url(ITEM, session_date=DAY)).query)
    scope = fal.scope_key(q["s"][0], q["cp"][0], q["k"][0], q["x"][0], q["d"][0])
    assert fal.verify(q["t"][0], scope)[0] == fal.VALID


def test_a_bad_item_shape_is_none_not_a_crash():
    for bad in (None, "", [], {}, {"sym": "NVDA"}, {"topContract": {}}):
        assert fal.alert_detail_url(bad, session_date=DAY) is None


# ── Both alert shapes, and the OCC trap ────────────────────────────────────

CURATED = {
    # live_massive_router._row_to_alert: FLAT, and `symbol` is the OCC.
    "ticker": "NVDA",
    "symbol": "O:NVDA270618C00950000",
    "cp": "C",
    "strike": 950.0,
    "exp": "6/18/2027",
    "_type": "ML/SWEEP",
    "alertPremium": 1_900_000.0,
}


def test_the_curated_tier_shape_is_read():
    """`_row_to_alert`'s payload is flat and names the underlying `ticker`."""
    url = fal.alert_detail_url(CURATED, session_date=DAY)
    assert url is not None
    for part in ("s=NVDA", "cp=C", "k=950", "x=2027-06-18"):
        assert part in url, part


def test_both_producers_sign_the_SAME_contract_identically():
    """⭐ The whole point of reading both shapes: one contract, one scope, so a
    link minted by either producer verifies against the other's reading."""
    assert (fal.alert_detail_url(CURATED, session_date=DAY)
            == fal.alert_detail_url(ITEM, session_date=DAY))


def test_an_occ_string_is_never_signed_as_a_ticker():
    """⛔ THE TRAP. `symbol` holds `O:NVDA270618C00950000` in the curated shape.
    A reader that fell back to it would sign a scope whose underlying field is a
    whole contract id, and the route would then compare that against a real
    ticker and refuse every link. Guarded in BOTH places, so each is tested."""
    assert fal.scope_key("O:NVDA270618C00950000", "C", 950, "6/18/2027", DAY) == ""
    only_occ = {"symbol": "O:NVDA270618C00950000", "cp": "C",
                "strike": 950, "exp": "6/18/2027"}
    assert fal.alert_detail_url(only_occ, session_date=DAY) is None


def test_a_nested_topContract_still_wins_over_flat_keys():
    """A payload carrying both must resolve to the nested contract, which is the
    one `build_hot_ticker_embed` renders."""
    mixed = {"sym": "NVDA", "strike": 123, "cp": "P",
             "topContract": {"cp": "C", "K": 950, "exp": "6/18/2027"}}
    url = fal.alert_detail_url(mixed, session_date=DAY)
    assert "k=950" in url and "cp=C" in url


def test_a_curated_url_verifies_against_its_own_scope():
    from urllib.parse import parse_qs, urlparse
    q = parse_qs(urlparse(fal.alert_detail_url(CURATED, session_date=DAY)).query)
    scope = fal.scope_key(q["s"][0], q["cp"][0], q["k"][0], q["x"][0], q["d"][0])
    assert fal.verify(q["t"][0], scope)[0] == fal.VALID


def test_the_curated_shape_has_no_hit_count_and_still_gets_a_label():
    line = fal.description_link_line(CURATED, session_date=DAY)
    assert "[**SEE DETAILS**](" in line


@pytest.mark.parametrize("item", [
    {"ticker": "NVDA", "cp": "C", "strike": 950},                 # no expiry
    {"ticker": "NVDA", "cp": "C", "exp": "6/18/2027"},            # no strike
    {"cp": "C", "strike": 950, "exp": "6/18/2027"},               # no ticker
    {"ticker": "NVDA", "strike": 950, "exp": "6/18/2027"},        # no cp
    {"ticker": "NVDA", "topContract": "not-a-dict",
     "cp": "C", "strike": 950, "exp": "6/18/2027"},               # junk nest
])
def test_an_incomplete_curated_payload_is_none(item):
    out = fal.alert_detail_url(item, session_date=DAY)
    # the junk-nest row is complete at the flat level, so it must still work
    if item.get("topContract") == "not-a-dict":
        assert out is not None
    else:
        assert out is None


def test_a_caller_that_owns_its_footer_keeps_it():
    """⛔ The curated builder sets `author` or `footer` on every card. Splatting
    a footer in would replace the "UCT Massive" branding, so that caller asks for
    the url alone."""
    fields = fal.embed_link_fields(CURATED, session_date=DAY, include_footer=False)
    assert set(fields) == {"url"}


def test_include_footer_still_defaults_to_true():
    """Notable Flow's embed has no footer of its own, so it wants both."""
    assert set(fal.embed_link_fields(ITEM, session_date=DAY)) == {"url", "footer"}


def test_dark_adds_nothing_whichever_footer_choice(monkeypatch):
    monkeypatch.setenv("FLOW_ALERT_LINK_ENABLED", "0")
    assert fal.embed_link_fields(CURATED, session_date=DAY, include_footer=False) == {}
    assert fal.embed_link_fields(ITEM, session_date=DAY) == {}


# ── 6. The session date the ROUTER derives, not the one a test hands it ────
#
# ⛔⛔ EVERY RAIL ABOVE PASSES `session_date=DAY` EXPLICITLY, AND THAT IS HOW A
# REAL BUG SHIPPED. The question those tests ask is "given a session, is the link
# correct"; the question nobody asked is "does the producer work out the right
# session in the first place". `_build_massive_embed` answers the second one, so
# these rails call IT and read the `d` back off the finished URL.
#
# ⚰️ Production, 2026-12-06. A single-print alert carries `timestamp`; an
# ACCUMULATION rollup does not -- it spans a multi-day lookback and carries
# `first_ts` / `last_ts`. The producer read only `timestamp`, so `_sess` was None
# for every accumulation card and the link fell back to `datetime.now(ET)`. A
# force-pushed NVDA 150C whose build was on 12/4 minted a link for 12/6, a
# SUNDAY, and the receipt answered 200 with a confident, well-formatted ZERO.
# Nothing raised: "no prints on this session" is a true answer to the wrong day.

_ACC_LAST_TS = 1796417061.0      # 2026-12-04 15:44 ET, the session that fired it
_ACC_SESSION = "2026-12-04"


def _accumulation_alert() -> dict:
    """An accumulation rollup, shaped like the live /by-contract payload.

    ⛔ `timestamp` IS DELIBERATELY ABSENT. That absence is the whole defect, so a
    fixture that carries one would pass against the broken producer too.
    """
    return {
        "ticker": "NVDA", "cp": "C", "strike": 150.0, "exp": "2/19/2027",
        "first_ts": 1796401088.0, "last_ts": _ACC_LAST_TS,
        "total_premium": 30326428.0, "total_volume": 31959,
        "qualifying_hits": 15, "hit_count": 55,
        "day_hits": [{"date": "12/4/2026", "hits": 55}],
        "spot": 139.31, "dte": 77, "sided_pct": 79,
    }


def _session_of(embed: dict) -> str | None:
    """The `d` query parameter of whatever link the embed ended up carrying."""
    from urllib.parse import parse_qs, urlparse
    url = embed.get("url")
    if not url:
        blob = json.dumps(embed)
        start = blob.find("https://uctintelligence.com/flow/alert?")
        if start == -1:
            return None
        url = blob[start:].split('"')[0].split("\n")[0].rstrip(")")
    got = parse_qs(urlparse(url).query).get("d")
    return got[0] if got else None


def test_an_accumulation_card_is_scoped_to_its_LAST_HIT_not_to_today():
    """⛔ THE REGRESSION. No `timestamp`, so a producer that reads only that key
    falls through to today and this rail goes red."""
    from api import live_massive_router as lmr
    embed = lmr._build_massive_embed(_accumulation_alert(), mode="accumulation")
    assert _session_of(embed) == _ACC_SESSION


def test_the_accumulation_session_is_not_merely_todays_date_by_luck():
    """⭐ THE CONTROL, and it is why this file does not just assert equality.

    Run on 2026-12-04 the broken producer would ALSO say "2026-12-04", so the
    rail above would pass on the one day of the year it must not. This pins the
    derived session against the clock: they have to differ.
    """
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from api import live_massive_router as lmr
    today = datetime.now(ZoneInfo("America/New_York")).date().isoformat()
    assert _ACC_SESSION != today, (
        "this fixture's session has aged into today; move _ACC_LAST_TS back a day")
    assert _session_of(lmr._build_massive_embed(
        _accumulation_alert(), mode="accumulation")) != today


def test_a_single_print_alert_still_uses_its_own_timestamp():
    """The shape that already worked keeps working: `timestamp` wins when present."""
    from api import live_massive_router as lmr
    alert = _accumulation_alert()
    alert["timestamp"] = 1796243000.0          # 2026-12-02 ET, a different session
    alert["tradeSize"] = 1000
    got = _session_of(lmr._build_massive_embed(alert, mode="single"))
    assert got == "2026-12-02", got


def test_an_alert_with_no_usable_time_at_all_still_mints_a_link():
    """⭐ FAIL SOFT. With neither key the producer falls back to today, and that
    is correct for a live intraday card -- it must not drop the link entirely."""
    from api import live_massive_router as lmr
    alert = _accumulation_alert()
    alert.pop("last_ts", None)
    alert.pop("first_ts", None)
    assert _session_of(lmr._build_massive_embed(alert, mode="accumulation")) is not None


# ── The lifetime a dead link was minted with ───────────────────────────────

def _lifetime_scope():
    return fal.scope_key("NVDA", "C", 950, "2027-06-18", "2026-12-02")


def _lifetime_dead_token(ttl, age=100):
    import time as _t
    return fal.mint(_lifetime_scope(), now=int(_t.time()) - ttl - age, ttl=ttl)


def test_the_expired_lifetime_is_the_TOKENS_OWN_arithmetic():
    """⛔⛔ `exp - iat`, never `ttl_seconds()`. A link's lifetime is sealed into
    its signature at mint time and can never be changed afterwards, so the
    SETTING describes only what we mint NEXT. Reading the setting is how the
    expired page came to tell a 2-day link it was good for 14."""
    for ttl in (2 * 86400, 14 * 86400, 900):
        assert fal.expired_lifetime_seconds(_lifetime_dead_token(ttl), _lifetime_scope()) == ttl


def test_the_expired_lifetime_IGNORES_the_setting_even_when_it_changes(monkeypatch):
    """⭐ The rail that would have caught the bug: move the setting, the answer
    for an already-minted link must not move with it."""
    token = _lifetime_dead_token(2 * 86400)
    seen = []
    for setting in ("172800", "1209600", ""):
        monkeypatch.setenv("FLOW_ALERT_LINK_TTL_SECONDS", setting)
        seen.append(fal.expired_lifetime_seconds(token, _lifetime_scope()))
    assert seen == [2 * 86400] * 3, seen


def test_the_expired_lifetime_is_NONE_unless_OURS_IN_SCOPE_and_ALREADY_DEAD():
    """⚠️ It must not become a side channel. A forged token, a token for another
    contract, and a LIVE token all answer nothing -- a live link has no business
    rendering expired copy, and the other two have no business being read."""
    import time as _t
    live = fal.mint(_lifetime_scope(), ttl=14 * 86400)
    assert fal.expired_lifetime_seconds(live, _lifetime_scope()) is None
    assert fal.expired_lifetime_seconds(_lifetime_dead_token(86400), "ANOTHER-CONTRACT") is None
    assert fal.expired_lifetime_seconds("v1.not.atoken", _lifetime_scope()) is None
    assert fal.expired_lifetime_seconds(None, _lifetime_scope()) is None
    assert fal.expired_lifetime_seconds(_lifetime_dead_token(86400), "") is None
    # ⛔ A tampered body must not answer either: the signature covers the dates.
    good = _lifetime_dead_token(86400)
    v, body, sig = good.split(".")
    assert fal.expired_lifetime_seconds(f"{v}.{body}x.{sig}", _lifetime_scope()) is None


def test_verify_STILL_WITHHOLDS_the_body_on_every_refusal_after_the_split():
    """⛔⛔ THE INVARIANT THE REFACTOR HAD TO KEEP. `verify` returns a payload
    ONLY for VALID, so no caller can read a field off an unverified body by
    accident. Splitting the signature check out into `_verified_payload` moved
    that code; this proves it did not move the guarantee."""
    import time as _t
    assert fal.verify(_lifetime_dead_token(86400), _lifetime_scope()) == (fal.EXPIRED, None)
    assert fal.verify(_lifetime_dead_token(86400), "ANOTHER") == (fal.SCOPE_MISMATCH, None)
    assert fal.verify("v1.not.atoken", _lifetime_scope()) == (fal.INVALID, None)
    assert fal.verify(None, _lifetime_scope()) == (fal.MISSING, None)
    kind, body = fal.verify(fal.mint(_lifetime_scope(), ttl=900), _lifetime_scope())
    assert kind == fal.VALID and isinstance(body, dict), (kind, body)
