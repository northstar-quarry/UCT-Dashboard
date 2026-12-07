"""The receipt behind the Discord alert link — the tier split, and the OCC trap.

WHAT THIS FILE EXISTS TO MAKE IMPOSSIBLE
----------------------------------------
`tests/test_flow_alert_link.py` proves the token is sound. This file proves the
thing that READS it does not give away more than the owner decided, and does not
silently read the wrong contract:

1. ⛔⛔ **THE SILENT OCC TRAP.** The token's canonical scope stores `Y-M-D`;
   `flow_print_conditions.occ_symbol` parses `M/D/Y`. Handing it the scope value
   directly does NOT raise -- it builds a DIFFERENT, non-existent contract, the
   vendor answers 200 with zero trades, and a $12.5M alert renders "0 prints".
   The rail pins the conversion AND pins that the unconverted form produces a
   different symbol, so the bug cannot come back as a refactor.
2. ⛔ **THE TIER SPLIT IS THE PAYWALL.** Summary free, per-print rows paid
   (owner decision, 2026-12-05). A rail asserts `prints is None` for an
   unpaid caller -- `is None`, not "falsy", because `[]` is falsy too and would
   mean "we looked and there were none", which is a different claim.
3. ⛔ **A VALID TOKEN IS NOT A PAID CREDENTIAL.** The token says WHAT, the
   session says WHO. A rail holds that a perfectly valid token on its own never
   yields a print row.
4. ⛔ **THE PAID CHECK FAILS CLOSED.** An auth.db failure must downgrade to the
   summary, never raise and never open.
5. ⛔ **THE REFUSAL PAGE REFLECTS CALLER-CONTROLLED QUERY PARAMETERS** before
   any token has been verified, so an unescaped one is reflected XSS on an
   anonymous surface. A rail feeds it a `<script>` tag.
6. ⛔ **THE PAGE MUST OUTRANK `spa_fallback`**, which answers any unmatched GET
   with index.html. A rail reads the real app's route table.

Every rail here was mutation-proved: see the module docstring note in
`api/routers/flow_alert_receipt.py` for which edits turn which test red.
"""
from __future__ import annotations

import os
import sys
import time

import re
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from api import flow_alert_link as fal            # noqa: E402
from api import flow_print_conditions as fpc      # noqa: E402
from api.routers import flow_alert_receipt as far  # noqa: E402

SECRET = "unit-test-alert-link-secret"
PUSH = "unit-test-push-secret"

SYM, CP, K, X = "NVDA", "C", "950", "2027-06-18"
DAY = "2026-12-02"

#: Two prints: one ordinary, one multi-leg (a spread leg) carrying most of the
#: premium. That asymmetry is the point of the summary band -- see
#: `flow_print_conditions.summarize`'s own note on premium vs count.
PRINTS = [
    {"ts_ns": 1_764_700_000_000_000_000, "price": 12.50, "size": 100,
     "premium": 125_000.0, "exchange": 1, "conditions": [219],
     "is_cancel": False, "is_multi_leg": False, "is_single_leg": False,
     "is_iso": True, "is_extended_hours": False},
    {"ts_ns": 1_764_700_500_000_000_000, "price": 13.00, "size": 900,
     "premium": 1_170_000.0, "exchange": 2, "conditions": [233],
     "is_cancel": False, "is_multi_leg": True, "is_single_leg": False,
     "is_iso": False, "is_extended_hours": False},
]


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("FLOW_ALERT_LINK_SECRET", SECRET)
    monkeypatch.delenv("FLOW_ALERT_LINK_TTL_SECONDS", raising=False)
    monkeypatch.delenv("PUSH_SECRET", raising=False)
    # A key, so `fpc.enabled()` is True; every test stubs the fetch itself.
    monkeypatch.setattr(fpc, "API_KEY", "unit-test-key", raising=False)


@pytest.fixture
def tape(monkeypatch):
    """The vendor tape, stubbed. Returns the mutable list the route will read."""
    box = {"prints": list(PRINTS)}

    def _contract_prints(symbol, cp, strike, exp_mdy, date_iso):
        box["calls"] = box.get("calls", []) + [(symbol, cp, strike, exp_mdy, date_iso)]
        return box["prints"]

    monkeypatch.setattr(fpc, "contract_prints", _contract_prints)
    return box


@pytest.fixture
def client(monkeypatch):
    """A bare app carrying ONLY this router, so nothing else can answer."""
    app = FastAPI()
    app.include_router(far.router)
    return TestClient(app)


def _token(scope_day=DAY, sym=SYM, cp=CP, k=K, x=X, ttl=None):
    return fal.mint(fal.scope_key(sym, cp, k, x, scope_day), ttl=ttl)


def _qs(**over):
    q = {"s": SYM, "cp": CP, "k": K, "x": X, "d": DAY, "t": _token()}
    q.update(over)
    return q


def _paid(monkeypatch, value: bool):
    monkeypatch.setattr(far, "_viewer_is_paid", lambda request: value)


# ── 1. The OCC date trap ────────────────────────────────────────────────────

def test_mdy_from_iso_converts_the_scope_date_to_the_form_occ_symbol_parses():
    assert far.mdy_from_iso("2027-06-18") == "6/18/2027"
    assert far.mdy_from_iso("2027-01-02") == "1/2/2027"


def test_the_UNCONVERTED_iso_date_builds_a_DIFFERENT_contract_and_does_not_raise():
    """⛔⛔ The whole reason `mdy_from_iso` exists. This is the bug's signature:
    no exception, just a different symbol the vendor has no trades for."""
    right = fpc.occ_symbol(SYM, CP, K, far.mdy_from_iso(X))
    wrong = fpc.occ_symbol(SYM, CP, K, X)          # the ISO string, straight in
    assert right == "O:NVDA270618C00950000"
    assert wrong != right                           # it "works", and it is wrong
    assert wrong == "O:NVDA18202706C00950000"


def test_the_route_hands_the_tape_the_MDY_form_not_the_scope_form(client, tape, monkeypatch):
    _paid(monkeypatch, False)
    r = client.get("/api/alert-receipt", params=_qs())
    assert r.status_code == 200
    assert tape["calls"] == [(SYM, CP, K, "6/18/2027", DAY)]


# ── 2 & 3. The tier split ──────────────────────────────────────────────────

def test_an_UNPAID_caller_with_a_valid_token_gets_the_summary_and_NO_prints(
        client, tape, monkeypatch):
    _paid(monkeypatch, False)
    b = client.get("/api/alert-receipt", params=_qs()).json()
    assert b["ok"] is True
    assert b["tier"] == "summary"
    assert b["summary"]["prints"] == 2
    # ⛔ `is None`, not falsy: `[]` would mean "we looked and found none".
    assert b["prints"] is None
    assert b["locked"]


def test_a_PAID_caller_gets_the_per_print_rows(client, tape, monkeypatch):
    _paid(monkeypatch, True)
    b = client.get("/api/alert-receipt", params=_qs()).json()
    assert b["tier"] == "prints"
    assert "locked" not in b
    assert len(b["prints"]) == 2
    assert b["prints"][1]["is_multi_leg"] is True


def test_the_summary_reports_the_spread_leg_share_BY_PREMIUM(client, tape, monkeypatch):
    """⭐ 2 prints, 1 multi-leg: by COUNT that is 50%, by PREMIUM it is 90%. The
    band must quote the premium share, which is the starker and truer number."""
    _paid(monkeypatch, False)
    sm = client.get("/api/alert-receipt", params=_qs()).json()["summary"]
    assert sm["ml_prints"] == 1
    assert round(sm["ml_premium_pct"]) == 90
    assert round(sm["ml_size_pct"]) == 90


# ── 4. The paid check is a separate question, and fails closed ─────────────

def test_a_VALID_TOKEN_ALONE_never_yields_a_print_row(client, tape, monkeypatch):
    """⛔ No session, no bearer, a perfect token. `_viewer_is_paid` is NOT stubbed
    here: this is the real predicate answering for an anonymous caller."""
    b = client.get("/api/alert-receipt", params=_qs()).json()
    assert b["ok"] is True and b["tier"] == "summary" and b["prints"] is None


def test_the_paid_check_FAILS_CLOSED_when_auth_db_raises(client, tape, monkeypatch):
    import api.services.auth_service as auth_service

    def _boom(_token):
        raise RuntimeError("auth.db is locked")

    monkeypatch.setattr(auth_service, "validate_session", _boom)
    r = client.get("/api/alert-receipt", params=_qs(),
                   cookies={"uct_session": "whatever"})
    assert r.status_code == 200                 # not a 500 for a paying member
    assert r.json()["prints"] is None           # and not the tape, either


def test_the_PUSH_SECRET_bearer_reads_the_full_payload(client, tape, monkeypatch):
    monkeypatch.setenv("PUSH_SECRET", PUSH)
    b = client.get("/api/alert-receipt", params=_qs(),
                   headers={"Authorization": f"Bearer {PUSH}"}).json()
    assert b["tier"] == "prints" and len(b["prints"]) == 2


def test_a_WRONG_bearer_does_not(client, tape, monkeypatch):
    monkeypatch.setenv("PUSH_SECRET", PUSH)
    b = client.get("/api/alert-receipt", params=_qs(),
                   headers={"Authorization": "Bearer not-the-secret"}).json()
    assert b["prints"] is None


# ── 5. Refusals ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("over,kind,status", [
    ({"t": ""}, fal.MISSING, 401),
    ({"t": "v1.garbage.signature"}, fal.INVALID, 403),
    ({"s": "AMD"}, fal.SCOPE_MISMATCH, 403),     # signed for NVDA, asked for AMD
    ({"k": "960"}, fal.SCOPE_MISMATCH, 403),
    ({"cp": "P"}, fal.SCOPE_MISMATCH, 403),
    ({"d": "2026-12-01"}, fal.SCOPE_MISMATCH, 403),
])
def test_a_refused_link_carries_the_classification_and_NO_data(
        client, tape, over, kind, status):
    r = client.get("/api/alert-receipt", params=_qs(**over))
    assert r.status_code == status
    b = r.json()
    assert b["ok"] is False and b["error"] == kind
    assert "summary" not in b and "prints" not in b


def test_an_EXPIRED_link_is_410_and_says_so_rather_than_refusing(client, tape):
    token = fal.mint(fal.scope_key(SYM, CP, K, X, DAY),
                     now=int(time.time()) - 100, ttl=1)
    r = client.get("/api/alert-receipt", params=_qs(t=token))
    assert r.status_code == 410
    assert r.json()["error"] == fal.EXPIRED
    assert "expired" in r.json()["message"].lower()


def test_a_token_minted_under_a_DIFFERENT_secret_is_INVALID(client, tape, monkeypatch):
    monkeypatch.setenv("FLOW_ALERT_LINK_SECRET", "somebody-elses-key")
    forged = _token()
    monkeypatch.setenv("FLOW_ALERT_LINK_SECRET", SECRET)
    assert client.get("/api/alert-receipt", params=_qs(t=forged)).status_code == 403


# ── 6. The vendor cannot 500 a member's page ───────────────────────────────

def test_a_vendor_failure_reads_as_UNAVAILABLE_not_as_a_confident_zero(
        client, tape, monkeypatch):
    """⚠️ `contract_prints` returns None on every failure path. The receipt must
    say "could not read", never render a confident 0 for a $12.5M alert."""
    tape["prints"] = None
    b = client.get("/api/alert-receipt", params=_qs()).json()
    assert b["ok"] is True
    assert b["available"] is False
    assert "summary" not in b
    assert b["reason"]


def test_an_EMPTY_tape_is_available_and_reports_zero(client, tape):
    tape["prints"] = []
    b = client.get("/api/alert-receipt", params=_qs()).json()
    assert b["available"] is True and b["summary"]["prints"] == 0


def test_no_vendor_key_says_NOT_CONFIGURED_rather_than_zero(client, monkeypatch):
    monkeypatch.setattr(fpc, "API_KEY", "", raising=False)
    b = client.get("/api/alert-receipt", params=_qs()).json()
    assert b["available"] is False and "configured" in b["reason"]


# ── 7. The page ────────────────────────────────────────────────────────────

def test_the_page_renders_the_band_and_a_TEASER_for_an_unpaid_caller(
        client, tape, monkeypatch):
    _paid(monkeypatch, False)
    r = client.get("/flow/alert", params=_qs())
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/html")
    body = r.text
    assert "NVDA $950 Call" in body
    assert "Spread-leg premium" in body
    assert "Sign in" in body
    # ⛔ The print table must not be on an unpaid page at all.
    assert "<table" not in body


def test_the_page_renders_the_TABLE_for_a_paid_caller(client, tape, monkeypatch):
    _paid(monkeypatch, True)
    body = client.get("/flow/alert", params=_qs()).text
    assert "<table" in body
    # ⚰️ This read `"SPREAD LEG" in body and "ISO" in body` until the Type
    # column landed. The SAME two facts are still on the row, in the member
    # vocabulary the rest of the product uses: 219 is a SWEEP and a multi-leg
    # print is a SPREAD. The rename is the point, so the rail follows it rather
    # than pinning wording the page no longer uses.
    # ⚰️ Asserted uppercase SPREAD/SWEEP until the C2 restyle title-cased the
    # Type cell (house style is sentence case). The rail is about the member
    # VOCABULARY -- 219 is a sweep, a multi-leg print is a spread -- not about
    # the casing, so it now reads case-insensitively and still fails if either
    # word leaves the row.
    low = body.lower()
    assert "spread" in low and "sweep" in low
    assert "Sign in" not in body


def test_the_SUCCESS_page_escapes_the_symbol_it_reflects(client, tape, monkeypatch):
    """⛔ Reflected-XSS rail, aimed at the path that actually reflects.

    ⚰️ This test used to hit the REFUSED page and was VACUOUS: that page renders
    only the fixed strings in `_MESSAGE`, never `s`, so "no <script> in the body"
    held for every implementation and the rail stayed green with `_esc` gutted
    (caught by mutation, 2026-12-05). The reflection is on the SUCCESS page,
    through `_contract_label`.

    `scope_key` puts no character restriction on the symbol, so a hostile one is
    a mintable scope -- which is why this test can hold the secret and build the
    link the page must survive.
    """
    _paid(monkeypatch, False)
    hostile = "<script>alert(1)</script>"
    r = client.get("/flow/alert", params=_qs(s=hostile, t=_token(sym=hostile)))
    assert r.status_code == 200, "the hostile symbol must reach the SUCCESS page"
    assert "<script>" not in r.text and "</script>" not in r.text
    assert "&lt;script&gt;" in r.text          # present, and inert


def test_a_refused_page_reflects_nothing_the_caller_controls(client, tape):
    """The other half of the pair: the refusal page is fixed copy by design, so
    it cannot carry an injection whatever the query said."""
    r = client.get("/flow/alert", params=_qs(s="<script>alert(1)</script>", t=""))
    assert r.status_code == 401
    assert "script" not in r.text.lower()
    assert "This link cannot be opened" in r.text


def test_both_routes_refuse_to_be_cached_indexed_or_to_leak_the_token_as_a_referer(
        client, tape, monkeypatch):
    _paid(monkeypatch, False)
    for path in ("/api/alert-receipt", "/flow/alert"):
        h = client.get(path, params=_qs()).headers
        assert "no-store" in h["cache-control"]
        # ⭐ The token is in the QUERY STRING, so this header is what stops a
        # click off the page handing the whole signed link to a third party.
        assert h["referrer-policy"] == "no-referrer"
        assert "noindex" in h["x-robots-tag"]


# ── 8. Wiring in the REAL app ──────────────────────────────────────────────

@pytest.fixture(scope="module")
def real_app():
    from api.main import app
    return app


def test_both_routes_are_SERVED_by_the_real_app(real_app):
    served = {(r.path, m) for r in real_app.routes
              for m in (getattr(r, "methods", None) or set())}
    assert ("/api/alert-receipt", "GET") in served
    assert ("/flow/alert", "GET") in served


def test_the_page_is_registered_AHEAD_of_the_spa_catch_all(real_app):
    """⛔ `spa_fallback` answers ANY unmatched GET with index.html. Registered
    after it, /flow/alert would hand the member an SPA shell that renders
    nothing for that URL."""
    paths = [getattr(r, "path", "") for r in real_app.routes]
    assert "/{full_path:path}" in paths, "the SPA catch-all moved; re-derive this rail"
    assert paths.index("/flow/alert") < paths.index("/{full_path:path}")


def test_the_page_is_passed_through_by_the_FRONT_DOOR_not_answered_with_the_shell():
    """⛔ THE SECOND LAYER, and the one this suite originally missed.

    `api/front_app.py` is a separate service in front of `web`: it serves the
    built frontend itself and passes everything else through. A GET outside
    `/api` that is neither a file it serves nor listed in `PROXY_PATHS` gets the
    APP SHELL, so a member tapping an alert card would land on an SPA with no
    route for this URL and see nothing.

    ⚰️ Caught by CI, not here, on 2026-12-06 (`Front door / parity`).
    `test_the_page_is_registered_AHEAD_of_the_spa_catch_all` passes and is about
    ordering INSIDE `api.main`; the front door sits ABOVE that, so the in-app
    rail cannot see this and the two facts need two tests.

    The JSON read needs no entry: it is under `/api`, which is passed through
    wholesale.
    """
    from api import front_app
    assert "/flow/alert" in front_app.PROXY_PATHS
    assert not any(p == "/api/alert-receipt" for p in front_app.PROXY_PATHS), (
        "/api/* is already passed through wholesale; listing it would be noise")


def test_the_receipt_path_is_NOT_under_the_flow_proxy_prefixes():
    """⛔ `/api/flow...` is forwarded to the flow-worker by plain prefix match,
    and that pod cannot answer "is this member paid" (the vouch carries no
    plan). A path under those prefixes would be proxied away from the only pod
    that can serve the paid tier."""
    from api import flow_proxy
    for path in ("/api/alert-receipt", "/flow/alert"):
        assert not any(path.startswith(p) for p in flow_proxy.PROXY_PREFIXES), path


def test_neither_route_is_classified_by_the_staged_read_gate():
    """⚠️ Deliberate: the staged gate would 401 the anonymous SUMMARY the link
    exists to serve. The paid tier is gated in-handler instead. If somebody adds
    these to GATED_READS, that is a product decision and this rail should be the
    thing that makes them say so."""
    from api import open_reads_gate as org
    assert org.family_of("/api/alert-receipt") is None
    assert org.family_of("/flow/alert") is None


def test_both_routes_are_RECORDED_in_the_read_baseline_with_a_live_marker():
    """⛔ The auditor counts an inline-gated read as gated only while its marker
    is in the handler's comment-stripped code, so deleting the verify call turns
    tests/test_auth_surface_reads.py red. This rail pins that the recorded
    marker is the real function name, which is what makes that work."""
    from api import auth_surface_check as asc
    baseline = asc.load_read_baseline()
    for path in ("/api/alert-receipt", "/flow/alert"):
        entry = baseline[("GET", path)]
        assert entry["kind"] == "inline"
        assert entry["marker"] == "verify_scope_token"
        assert entry["reason"].strip()
        assert hasattr(far, entry["marker"])


def test_the_handlers_really_CALL_the_marker_so_the_audit_is_not_vacuous():
    import inspect
    for fn in (far.alert_receipt, far.alert_receipt_page):
        assert "verify_scope_token(" in inspect.getsource(fn)


# ===========================================================================
# 7. Side, type, and the order the prints arrive in
# ===========================================================================
#
# ⛔⛔ The receipt shipped WITHOUT the two columns it exists for, because both
# were believed to need flow.db. Only one ever did, and neither does now. These
# rails hold the three decisions that make the columns honest: the sort order,
# the dash that is not a word, and the fact that a view preference can never
# become part of the signed scope.


def _sided(ns, price, size, side=None, **tags):
    row = {"ts_ns": ns, "price": price, "size": size,
           "premium": size * price * 100.0, "side": side, "type": "BLOCK",
           "is_multi_leg": False, "is_iso": False, "is_single_leg": True,
           "is_extended_hours": False}
    row.update(tags)
    return row


def test_the_default_order_is_biggest_first_not_oldest_first():
    """⛔⛔ THE DEFECT THE COLUMNS WERE ADDED TO FIX.

    The vendor returns the tape in time order, so the receipt used to open on
    the 07:30 pre-market one-lots. On the measured NVDA 150C session that is
    42.5% of the rows carrying 2.9% of the premium, and the member had tapped an
    alert about $30M. The first screen has to answer the question the alert
    provoked.
    """
    rows = [_sided(1_000, 0.01, 1), _sided(2_000, 9.00, 1_500),
            _sided(3_000, 0.02, 2)]
    big_first = far._order_prints(rows, "premium")
    # 2_000 carries $1.35M, 3_000 carries $4, 1_000 carries $1.
    assert [r["ts_ns"] for r in big_first] == [2_000, 3_000, 1_000]
    # ⚠️ And time order is KEPT, not thrown away: clustering and pacing are real
    # reads that premium order destroys.
    assert [r["ts_ns"] for r in far._order_prints(rows, "time")] == [1_000, 2_000, 3_000]


def test_an_unpriced_print_renders_a_DASH_and_never_a_word():
    """⛔ `side is None` means two different things and must stay unreadable.

    A print we did not spend a lookup on, and one whose quote could not be read,
    both arrive as None. Any word here -- "none", "n/a", "mid", "unknown" --
    would tell a reader those two silences apart when they are not. How many
    rows were priced is stated ONCE, in the footnote, where it is true.
    """
    html = far._render_prints([_sided(1_000, 1.0, 10, side=None)])
    assert "s-none" in html and ">-<" in html
    for word in ("None", "n/a", "N/A", "unknown", "MID"):
        assert word not in html
    # The control: a print that DOES carry a side renders that side.
    # ⚰️ Asserted the bare code "AA" until the C2 restyle, which names the rung
    # in words on the row and maps word to code in the ladder legend. What this
    # control is for is unchanged: a priced row must say its side, so that the
    # dash above is proof of silence and not of a renderer that says nothing.
    assert "above the ask" in far._render_prints(
        [_sided(1_000, 1.0, 10, side="AA")])


def test_the_sort_order_is_NOT_part_of_the_signed_scope(client, tape, monkeypatch):
    """⛔⛔ A VIEW PREFERENCE MUST NEVER INVALIDATE A MEMBER'S LINK.

    The token signs the contract and the session. If `o` were folded into the
    scope, tapping "show oldest first" would break the very link the member is
    holding -- and worse, it would make the sort order forgeable-looking by
    putting it inside a signature that does not actually cover it.
    """
    _paid(monkeypatch, True)
    q = _qs()
    plain = client.get("/flow/alert", params=q)
    assert plain.status_code == 200
    for order in ("time", "premium", "../../etc/passwd", "<script>"):
        r = client.get("/flow/alert", params={**q, "o": order})
        assert r.status_code == 200, f"o={order!r} must not break the token"
    # An unknown value falls back to the default rather than erroring.
    odd = client.get("/flow/alert", params={**q, "o": "banana"})
    # ⚰️ This read "Sorted by premium" until 2026-12-06, when the table became
    # one row per ORDER and the footnote was rewritten. The rail is unchanged
    # and is now stated both ways: an unknown `o` lands on the default ranking,
    # and specifically NOT on time order.
    assert "Show oldest first" in odd.text, "unknown o did not fall back to the default"
    assert "Show biggest first" not in odd.text, "unknown o was treated as time order"


def test_the_unpaid_tier_spends_no_vendor_quote_calls(client, tape, monkeypatch):
    """⛔ The paywall is also the budget.

    Side costs one consolidated-NBBO call per distinct timestamp. An anonymous
    caller gets the summary, so it must not be able to make the service spend
    those calls at all.
    """
    def explode(*a, **k):  # pragma: no cover - the point is it is never hit
        raise AssertionError("the summary tier must not price prints")

    monkeypatch.setattr(fpc, "_fetch_quote_at", explode)
    _paid(monkeypatch, False)
    r = client.get("/flow/alert", params=_qs())
    assert r.status_code == 200
    assert "Where the premium hit the quote" not in r.text


# ── 8. Ten orders, not three thousand prints ───────────────────────────────


def _many(n_orders=40, per_order=3):
    """A tape of `n_orders` distinct orders, each split into `per_order` fills.

    Order i is 10s apart from its neighbours (so it cannot cluster with them),
    priced uniquely (so price cannot merge them) and sized so that bigger
    orders come LATER in tape order -- which is what makes a time-ordered
    table and a size-ordered one visibly different.
    """
    rows = []
    for i in range(n_orders):
        size = 10 * (i + 1)
        price = 1.0 + i          # unique per order
        for j in range(per_order):
            rows.append({
                "ts_ns": 1_764_700_000_000_000_000 + i * 10_000_000_000 + j * 1_000_000,
                "price": price, "size": size, "premium": size * price * 100.0,
                "exchange": 1, "conditions": [227],
                "is_cancel": False, "is_multi_leg": False,
                "is_single_leg": True, "is_iso": False,
                "is_extended_hours": False})
    return rows


def _row_sizes(html: str) -> list[int]:
    """Contracts per order row, in render order.

    ⚰️ The two rails below indexed `body.split("<td>")` with a stride of SIX and
    read the Size column at `cells[4 + 6*i]`. The C2 restyle merged size and
    price into one cell -- four columns, not six -- and both rails began reading
    the Side cell of the wrong row while still looking like they worked (one
    passed an `in` check against a string that happened to contain the digits).
    A stride over a flat split is a claim about the column COUNT, which no rail
    here means to make; parsing row by row says what they actually assert.
    """
    body = html[html.index("<tbody>"):html.index("</tbody>")]
    out = []
    for row in body.split("<tr>")[1:]:
        m = re.search(r"<td class='r'>([\d,]+) <span", row)
        assert m, f"no size cell in row: {row[:160]!r}"
        out.append(int(m.group(1).replace(",", "")))
    return out


def test_the_table_shows_TEN_orders_not_every_print(client, tape, monkeypatch):
    """⛔⛔ THE DEFECT THIS SECTION IS ABOUT.

    The measured NVDA session is 3,644 prints. A member on a phone opening an
    alert about $51M cannot be handed every one of them, and the ones at the
    top were the 07:30 one-lots.
    """
    _paid(monkeypatch, True)
    tape["prints"] = _many(40, 3)
    html = client.get("/flow/alert", params=_qs()).text
    assert html.count("<tr>") == far.DEFAULT_ROWS + 1, "header row plus ten orders"


def test_the_page_SAYS_how_many_orders_it_is_hiding(client, tape, monkeypatch):
    """⛔ Otherwise the tenth row reads as the smallest order of the session."""
    _paid(monkeypatch, True)
    tape["prints"] = _many(40, 3)
    html = client.get("/flow/alert", params=_qs()).text
    assert "Showing the 10 biggest of 40 orders" in html
    assert "grouped from 120 tape prints" in html
    assert "Show every order" in html


def test_show_every_order_actually_shows_every_order(client, tape, monkeypatch):
    _paid(monkeypatch, True)
    tape["prints"] = _many(40, 3)
    html = client.get("/flow/alert", params=_qs(n="all")).text
    assert html.count("<tr>") == 40 + 1
    assert "Showing all 40 orders" in html


def test_the_default_ranking_is_by_SIZE_and_not_the_tape_order(client, tape,
                                                               monkeypatch):
    """The biggest order is LAST on the tape, so tape order cannot produce it."""
    _paid(monkeypatch, True)
    tape["prints"] = _many(40, 3)
    html = client.get("/flow/alert", params=_qs()).text
    sizes = _row_sizes(html)
    # order 39 is 3 fills of 400 = 1,200 contracts, and it is LAST on the tape
    assert sizes[0] == 1_200, f"top row was not the biggest order: {sizes[:3]}"
    assert len(sizes) == far.DEFAULT_ROWS
    assert sizes == sorted(sizes, reverse=True), f"rows are not size-ordered: {sizes}"
    assert sizes[-1] < sizes[0]


def test_an_unparsable_row_count_shows_the_default_not_everything(client, tape,
                                                                  monkeypatch):
    """⚠️ A mangled link must not hand a phone every row of the session."""
    _paid(monkeypatch, True)
    tape["prints"] = _many(40, 3)
    for bad in ("banana", "", "-1", "999999", "all; drop", "1e9"):
        html = client.get("/flow/alert", params=_qs(n=bad)).text
        assert html.count("<tr>") == far.DEFAULT_ROWS + 1, f"n={bad!r} escaped the cap"


def test_the_row_count_is_NOT_part_of_the_signed_scope(client, tape, monkeypatch):
    """⛔ Same rail as `o`: a view preference cannot invalidate a live link."""
    _paid(monkeypatch, True)
    tape["prints"] = _many(12, 2)
    for n in ("all", "5", "banana", "<script>", "../../etc/passwd"):
        r = client.get("/flow/alert", params=_qs(n=n))
        assert r.status_code == 200, f"n={n!r} broke the token"


def test_a_rolled_up_row_admits_it_is_a_rollup(client, tape, monkeypatch):
    """⛔ 3,999 as one print and 3,999 as three fills are different facts."""
    _paid(monkeypatch, True)
    tape["prints"] = _many(3, 4)
    html = client.get("/flow/alert", params=_qs()).text
    # ⚰️ Was "x4". The C2 restyle spells it out under the timestamp; what must
    # not change is that the row ADMITS it is a rollup rather than presenting
    # four fills as one print.
    assert "4 fills" in html, "a four-fill order did not admit it is a rollup"


def test_a_single_print_order_carries_NO_count_badge(client, tape, monkeypatch):
    """The control for the badge: it must mean something."""
    _paid(monkeypatch, True)
    tape["prints"] = _many(3, 1)
    html = client.get("/flow/alert", params=_qs()).text
    assert "x1" not in html


def test_ranking_is_by_CONTRACTS_and_premium_order_would_differ(client, tape,
                                                                monkeypatch):
    """⛔ The owner asked for size, and on this tape the two disagree.

    A 5,000-lot at $0.10 is 5,000 contracts and $50,000; a 100-lot at $40.00 is
    100 contracts and $400,000. Ranking by premium puts the small one first, so
    this fixture can tell the two implementations apart -- which the ordinary
    fixture cannot, because there size and premium rise together.
    """
    _paid(monkeypatch, True)
    base = 1_764_700_000_000_000_000
    tape["prints"] = [
        {"ts_ns": base, "price": 0.10, "size": 5000, "premium": 50_000.0,
         "exchange": 1, "conditions": [227], "is_cancel": False,
         "is_multi_leg": False, "is_single_leg": True, "is_iso": False,
         "is_extended_hours": False},
        {"ts_ns": base + 60_000_000_000, "price": 40.00, "size": 100,
         "premium": 400_000.0, "exchange": 1, "conditions": [227],
         "is_cancel": False, "is_multi_leg": False, "is_single_leg": True,
         "is_iso": False, "is_extended_hours": False},
    ]
    html = client.get("/flow/alert", params=_qs()).text
    # ⛔ EXACT, NOT `in`. "100" is a substring of "5,000" once the commas go, so
    # an `in` check here passed for the premium ranking too and proved nothing.
    assert _row_sizes(html) == [5_000, 100], "not ranked by contracts"


# ── 9. The session chart and the C2 restyle ────────────────────────────────

def _spread(peak_at=(11, 22), quiet_at=(14, 45)):
    """A tape with one burst and one lone print hours later."""
    from datetime import datetime
    from zoneinfo import ZoneInfo

    def ns(h, m, s=0):
        return int(datetime(2026, 12, 4, h, m, s,
                            tzinfo=ZoneInfo("America/New_York")).timestamp() * 1e9)
    base = dict(exchange=1, conditions=[227], is_cancel=False,
                is_multi_leg=False, is_single_leg=True, is_iso=False,
                is_extended_hours=False)
    return [
        {"ts_ns": ns(*peak_at), "price": 9.56, "size": 4000,
         "premium": 9.56 * 4000 * 100, **base},
        # ⚠️ Sized so the burst is 60% of the session, as the measured 4 Dec
        # session was. A token 100-lot here makes the share round to 100% and
        # the share assertion then holds for almost any implementation.
        {"ts_ns": ns(*quiet_at), "price": 1.00, "size": 25_493,
         "premium": 1.00 * 25_493 * 100, **base},
    ]


def test_the_chart_is_ABOVE_the_paywall_because_it_names_no_print(
        client, tape, monkeypatch):
    """⛔ The owner's tier rule is summary free, per-print rows paid.

    A premium-per-quarter-hour curve names no print, no size and no price, so it
    belongs with the band on the free page. It is also the one thing that tells
    an unpaid reader whether the alert was a burst or a day of accumulation,
    which is most of what they came to find out.
    """
    _paid(monkeypatch, False)
    tape["prints"] = _spread()
    html = client.get("/flow/alert", params=_qs()).text
    assert "When the money traded" in html
    assert "class='chart'" in html
    # ...and still no print table for them
    assert "<table" not in html
    assert "Sign in" in html


def test_the_chart_SAYS_what_share_the_busiest_quarter_hour_carries():
    """⛔⛔ THE FINDING THE CHART EXISTS FOR, in words as well as a picture.

    Measured on the real 4 Dec NVDA $150C session: $30.90M of $51.35M, 60.2%,
    in the single bucket 11:15-11:30, with all ten of the biggest orders inside
    it. A reader who only skims must still get that fact.
    """
    buckets = fpc.bucket_premium(_spread())
    out = far._render_session_chart(buckets)
    assert "The busiest quarter hour, 11:15," in out
    assert "60% of the session's premium" in out      # $3.82M of $6.37M


def test_only_the_PEAK_bar_is_labelled():
    """⚠️ A number on each of 35 bars is unreadable and buries the one that
    matters. The peak carries its value; the rest carry a hover title."""
    out = far._render_session_chart(fpc.bucket_premium(_spread()))
    assert out.count("class='b pk'") == 1
    # every bar is hoverable, so no value is actually hidden
    assert out.count("title='") == len(fpc.bucket_premium(_spread()))
    # exactly one bar prints a visible figure
    assert len([e for e in out.split("<em>")[1:] if not e.startswith("</em>")]) == 1


def test_the_chart_bars_carry_NO_SIDE_COLOUR():
    """⛔ ONE MEASURE, SO NO HUE.

    Painting a bar green or red would invite reading it as a direction, which is
    the exact inference the ladder's own footnote refuses to support: only AA
    and BB mean anything directional, and a time bucket is neither.
    """
    out = far._render_session_chart(fpc.bucket_premium(_spread()))
    for ink in far._SIDE_INK.values():
        assert ink not in out, f"a side colour {ink} reached the session chart"

    # ⛔⛔ AND THE BAR COLOURS LIVE IN THE STYLESHEET, NOT IN THAT MARKUP.
    # ⚰️ This rail checked the rendered markup ONLY, so repainting the peak bar
    # green in _CSS sailed straight past it -- found by the CI mutant harness,
    # not by this test, which is the wrong way round.
    # a space joins them: the check is substring presence, so the
    # separator is irrelevant and a literal newline is one more thing
    # a heredoc can mangle.
    chart_css = " ".join(l for l in far._CSS.splitlines() if ".chart" in l)
    assert chart_css, "no .chart rules found: this check would pass by finding nothing"
    assert "#3a3c42" in chart_css, "the neutral bar ink is gone; re-point this rail"
    for ink in far._SIDE_INK.values():
        assert ink not in chart_css, f"a side colour {ink} paints the session chart"


def test_a_single_bucket_draws_NO_chart():
    """One bar is not a distribution, and the band already states the total."""
    one = [{"ts_ns": 1_764_700_000_000_000_000, "price": 1.0, "size": 10,
            "premium": 1000.0, "exchange": 1, "conditions": [227],
            "is_cancel": False, "is_multi_leg": False, "is_single_leg": True,
            "is_iso": False, "is_extended_hours": False}]
    assert far._render_session_chart(fpc.bucket_premium(one)) == ""
    assert far._render_session_chart([]) == ""
    assert far._render_session_chart(None) == ""


def test_a_session_of_ZERO_premium_draws_no_chart_instead_of_dividing_by_it():
    """⚠️ Every bar is a share of the peak, so a peak of 0 is a ZeroDivisionError
    on a member's page rather than a quiet empty state."""
    rows = [{"ts_ns": 1_764_700_000_000_000_000 + i * 900_000_000_000,
             "price": 0.0, "size": 0, "premium": 0.0, "exchange": 1,
             "conditions": [227], "is_cancel": False, "is_multi_leg": False,
             "is_single_leg": True, "is_iso": False, "is_extended_hours": False}
            for i in range(3)]
    assert far._render_session_chart(fpc.bucket_premium(rows)) == ""


def test_the_ladder_legend_names_each_rung_so_colour_is_never_the_only_cue():
    """⛔ The rows say "above the ask"; without the word here nothing on the

    page maps that to AA. It is also what makes the deep shades legal: a reader
    who cannot separate the two greens still has the code and the amount.
    """
    out = far._render_ladder({"by_side": {"AA": 1.0, "A": 2.0, "MID": 3.0,
                                          "B": 4.0, "BB": 5.0},
                              "sided_premium": 15.0, "ambiguous_premium": 9.0})
    for code, word in far._SIDE_WORD.items():
        assert code in out and word in out


def test_the_stacked_ladder_sums_to_ONE_HUNDRED_percent():
    """⚰️ Built from the rounded percentages the legend prints, the bar came to
    101% and overflowed. The segments use the exact shares."""
    def widths(by, sided):
        out = far._render_ladder({"by_side": by, "sided_premium": sided,
                                  "ambiguous_premium": sided / 2})
        # ⚠️ `min-width:` contains "width:", so a plain split counts it too.
        return [float(w) for w in re.findall(r"(?<!min-)width:([\d.]+)%", out)]

    # ⚰️ THIS RAIL USED ONLY THE REAL NVDA SPLIT AND A ROUNDED IMPLEMENTATION
    # SURVIVED IT: those five shares are 5, 48, 39, 8 and 0 to the nearest
    # point, which sum to exactly 100 by luck, so the rounding bug the rail
    # exists to catch was invisible. These five round UP to 101.
    assert sum(widths({"AA": 207, "A": 207, "MID": 207, "B": 207, "BB": 172},
                      1000.0)) == 100.0
    # and the real session, which is the case that was actually shipped broken
    assert abs(sum(widths({"AA": 1.44, "A": 12.91, "MID": 10.45,
                           "B": 2.11, "BB": 0.0945}, 27.0045)) - 100.0) < 0.05


def test_a_rung_with_NO_premium_draws_no_segment_at_all():
    """⛔ A minimum-width floor keeps a 0.35% rung visible; applied blindly it

    also puts a 4px mark on the bar for a rung that traded nothing, which reads
    as real premium. Zero draws nothing; the legend still lists it at $0.
    """
    out = far._render_ladder({"by_side": {"AA": 0.0, "A": 10.0, "MID": 0.0,
                                          "B": 0.0, "BB": 0.05},
                              "sided_premium": 10.05, "ambiguous_premium": 10.0})
    widths = re.findall(r"(?<!min-)width:([\d.]+)%", out)
    assert len(widths) == 2, f"a zero rung drew a segment: {widths}"
    # the tiny one survives and is floored so it cannot read as an artefact
    assert out.count("min-width:4px") == 2
    # every rung is still NAMED, including the ones with nothing in them
    for code in far._SIDE_WORD:
        assert code in out


def test_ORDERS_is_on_the_paid_band_and_absent_from_the_free_one(
        client, tape, monkeypatch):
    """⚠️ Clustering happens on the paid branch, so an unpaid page has no order

    count. Printing 0 there would state a false fact about the session.
    """
    tape["prints"] = _spread()
    _paid(monkeypatch, True)
    assert "Orders" in client.get("/flow/alert", params=_qs()).text
    _paid(monkeypatch, False)
    assert "Orders" not in client.get("/flow/alert", params=_qs()).text


def test_the_page_SHOUTS_at_nobody():
    """⛔ House style: sentence case, no tracked-out capitals. The stylesheet is

    the authority on this, and the old one uppercased every band and column
    label, which is most of why the page read as a spreadsheet.
    """
    assert "text-transform:uppercase" not in far._CSS
    assert "letter-spacing:.14em" not in far._CSS


def test_the_stylesheet_carries_no_row_tag_literal(client, tape, monkeypatch):
    """⚰️ A CSS comment mentioning the row tag inflated every row-cap rail by

    two, because the stylesheet is inlined into the page and those rails count
    the whole document. Cost: three green-looking failures.
    """
    i = far._CSS.find("{")
    assert "<tr" not in far._CSS, "a row-tag literal is back in the stylesheet"
    assert i > 0


def test_the_order_table_sits_in_a_SCROLL_BOX_so_a_phone_never_scrolls_the_page():
    """⚠️ Most of these links are opened on a phone.

    Four columns at 390px is close, and a row carrying a mixed-side split is
    wider again. Without the box the overflow is PAGE-wide horizontal scroll,
    which drags the heading, the chart and the ladder sideways with it.
    """
    out = far._render_prints([_sided(1_000, 1.0, 10, side="AA")])
    assert out.startswith("<div class='tw'>") and out.endswith("</div>")
    assert ".tw{overflow-x:auto" in far._CSS
