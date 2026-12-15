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
from api import oi_snapshots as _oi            # noqa: E402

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
    # ⛔ NO LOCAL OI DATABASE MAY REACH THIS SUITE. `prior_oi` reads a real file
    # (`/data/oi_snapshots.db`), so on any box that happens to HAVE one the band
    # would grow Open interest and Volume / OI cells and these pages would stop
    # matching CI's. Pinned to a path that cannot exist, so the default is
    # always "no snapshot"; the OI rails set their own value over this.
    # ⚠️ Pinning DB_PATH rather than stubbing `far.prior_oi`, because
    # `test_prior_oi_NEVER_RAISES_and_never_authors_a_database` calls the real
    # function and a blanket stub would have it testing the stub.
    monkeypatch.setattr(_oi, "DB_PATH",
                        os.path.join(os.sep, "uct-tests", "no-such-oi.db"),
                        raising=False)
    # ⛔ NO TEST MAY REACH THE NETWORK FOR OI. `prior_oi` calls the worker over
    # WORKER_INTERNAL_URL; on a box where that is exported, every render in this
    # file would make a real 2s HTTP attempt to a host CI cannot resolve. Pinned
    # empty so the worker path is only ever exercised by a rail that stubs it.
    monkeypatch.setattr(far, "WORKER_INTERNAL_URL", "", raising=False)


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


def _h1(page: str) -> str:
    """The masthead heading's TEXT, tags stripped and entities resolved.

    ⛔ WHY A HEADING READER AND NOT `"… " in page`. The contract's name now
    exists on this page TWICE in two different shapes: as markup in the `<h1>`
    (ticker, then a chip, then the dates) and as the plain `_contract_label`
    string inside `<title>`. A substring check for the plain form finds the tab
    title and reports the heading it was aimed at -- that is how the rail below
    went vacuous. Reading the element by itself is what makes the two separable.
    """
    m = re.search(r"<h1>(.*?)</h1>", page, re.S)
    assert m, "the page has no <h1>"
    import html as _html
    return _html.unescape(re.sub(r"<[^>]+>", "", m.group(1))).strip()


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
    # ⚰️⚰️ THIS READ `assert "NVDA $950 Call" in body` AND WENT VACUOUS ON
    # 2026-12-12 WITHOUT GOING RED. The masthead became `NVDA<span …>$950
    # CALL</span>`, so that contiguous string is no longer anywhere in the
    # heading -- but `_contract_label` still builds it for the `<title>`, and
    # `in body` found it there. A green rail that had stopped reading the thing
    # it names is the exact defect this file's own header warns about, so it now
    # reads the HEADING, by itself.
    assert _h1(body) == "NVDA$950 CALLJun 18, 2027 · 198 DTE", _h1(body)
    # ⚰️ This asserted "Spread-leg premium" until 2026-12-11, when the owner
    # struck the whole stat row and the paragraph under it. The band's free-page
    # content is now the session's own volume; see `_render_band`.
    assert "Session volume" in body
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


def _top_level_index(tree, pred):
    """Index of the first MODULE-LEVEL statement of `tree` for which `pred` holds
    anywhere inside it (module-level statements run in source order at import)."""
    import ast
    hits = [i for i, stmt in enumerate(tree.body) if any(pred(n) for n in ast.walk(stmt))]
    return hits[0] if hits else None


def test_the_page_is_registered_AHEAD_of_the_spa_catch_all(real_app):
    """⛔ `spa_fallback` answers ANY unmatched GET with index.html. Registered
    after it, /flow/alert would hand the member an SPA shell that renders
    nothing for that URL.

    ⚰️ 2026-12-14: this read ONLY the real app's route table, and `api/main.py`
    mounts the catch-all only when `app/dist` is built (`if os.path.exists(DIST):`).
    A runner that builds no front-end has no catch-all to find, so the rail was
    red there for a reason unrelated to the order it guards. It now holds the
    order in BOTH shapes: the route table when the bundle is mounted, and in
    every checkout the import order in `api/main.py` itself (the include is a
    module-level statement ABOVE the module-level `if os.path.exists(DIST):`
    that registers `spa_fallback`; module statements run in source order)."""
    import ast
    from pathlib import Path
    import api.main as main_mod

    # (1) build-independent: the source order that decides the route-table order
    tree = ast.parse(Path(main_mod.__file__).read_text(encoding="utf-8"))
    include_at = _top_level_index(tree, lambda n: (
        isinstance(n, ast.Call) and ast.unparse(n.func) == "app.include_router"
        and n.args and ast.unparse(n.args[0]) == "flow_alert_receipt_router.router"))
    catch_all_at = _top_level_index(tree, lambda n: (
        isinstance(n, ast.FunctionDef) and n.name == "spa_fallback"
        and any(isinstance(d, ast.Call) and d.args
                and isinstance(d.args[0], ast.Constant) and d.args[0].value == "/{full_path:path}"
                for d in n.decorator_list)))
    assert include_at is not None, "flow_alert_receipt's include_router moved; re-derive this rail"
    assert catch_all_at is not None, "the SPA catch-all (spa_fallback) moved; re-derive this rail"
    assert include_at < catch_all_at, (
        "flow_alert_receipt is included AFTER the SPA catch-all: /flow/alert would be the SPA shell")

    # (2) when the bundle is built, the catch-all is mounted: ask the real table too
    paths = [getattr(r, "path", "") for r in real_app.routes]
    if "/{full_path:path}" in paths:
        assert paths.index("/flow/alert") < paths.index("/{full_path:path}")
    else:
        assert not os.path.exists(main_mod.DIST), (
            "app/dist is built but the SPA catch-all is not mounted: re-derive this rail")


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


def _bar_leans(out):
    """Every lean token actually on a bar, in render order.

    ⚰️ THE MUTANT HARNESS WROTE THIS, 2026-12-11. These rails used to check
    substrings -- `"class='b up'" not in out` and `"down" not in out` -- and the
    mutant that folds AT-THE-ASK premium into the bullish lean SURVIVED them,
    twice over:

      * the leaning bar in `_spread()` is the PEAK bar, so its class is
        `b pk up` and the literal `class='b up'` never appears in it; and
      * the side INKS are in the stylesheet, not in this markup, so every
        `ink not in out` assertion was vacuously true and proved nothing.

    ⛔ So a lean is read as a CLASS TOKEN on a parsed bar. A rail that pattern
    matches rendered HTML is guessing at the markup's shape; this one asks it.
    """
    import re as _re
    return [t
            for cls in _re.findall(r"<span class='([^']+)'", out)
            for t in cls.split()
            if t in ("up", "down")]


def test_an_UNSIDED_bucket_draws_GREY_whatever_else_it_carries():
    """⛔ GREY IS A CLAIM AND IT HAS TO STAY TRUE: "this premium was not priced".

    ⚰️ Until 2026-12-11 the bars carried no hue at all, on the argument that
    colouring a time bucket invites reading it as a direction. The owner asked
    for the lean, so the rule narrowed rather than vanished -- and the half that
    survives is this one. `_spread()` is a tape with no `side` on any print,
    which is exactly the FREE tier, and not one bar may be painted.

    ⛔ IT READS CLASS TOKENS, NOT SUBSTRINGS. See `_bar_leans`.
    """
    leans = _bar_leans(far._render_session_chart(fpc.bucket_premium(_spread())))
    assert leans == [], f"an unsided session leaned anyway: {leans}"
    # ⛔ AND THE PAGE MUST SAY WHY IT IS GREY. Without the sentence a reader
    # takes an unsided chart for a balanced one, which is a confident wrong
    # answer rather than a missing one.
    assert "no side here" in far._render_session_chart(fpc.bucket_premium(_spread()))


def _sided_spread(aa_at=(11, 22), bb_at=(14, 45)):
    """`_spread()`, with a side on each print: one AA bucket, one BB bucket."""
    rows = _spread(peak_at=aa_at, quiet_at=bb_at)
    rows[0]["side"] = "AA"
    rows[1]["side"] = "BB"
    return rows


def test_a_bucket_LEANS_by_its_own_ASK_versus_BID_premium():
    """⛔ THE WHOLE ASK SIDE AGAINST THE WHOLE BID SIDE.

    The fixture's two buckets lean opposite ways, so one rail catches both a
    missing colour and a colour applied to every bar regardless of side.
    """
    out = far._render_session_chart(fpc.bucket_premium(_sided_spread()))
    assert sorted(_bar_leans(out)) == ["down", "up"]
    assert far._DIR_INK["up"] in far._CSS and far._DIR_INK["down"] in far._CSS
    # the hover text names the direction in words, never colour alone, AND says
    # which side of the quote produced it so the inversion stays legible
    assert "ask side, bullish" in out and "bid side, bearish" in out


def test_AT_the_ask_LEANS_TOO_and_the_CRM_bar_is_not_grey():
    """⛔⛔ THE DEFECT THIS RULE WAS CHANGED FOR, 2026-12-14.

    ⚰️ The old rule counted AA and BB alone, and the measured CRM $165 PUT
    session is what killed it: the day's one real order -- 61 fills, 3,669 lots,
    $2.73M, 96% of the session's premium -- printed AT the ask, scored `A`, and
    drew GREY on a page whose whole subject was that order. Lifting the offer
    prints AT the ask; `AA` needs a stale or crossed quote. So a bucket that is
    entirely at the ask MUST lean, and on a PUT it must lean BEARISH.

    ⛔ Both halves are asserted, because either alone passes a broken rule: the
    lean alone passes an implementation that ignores call/put, and the inversion
    alone passes one that still refuses to count `A`.
    """
    rows = _spread()
    rows[0]["side"] = "A"          # at the ask, the CRM case exactly
    rows[1]["side"] = "A"
    buckets = fpc.bucket_premium(rows)

    puts = _bar_leans(far._render_session_chart(buckets, "P"))
    assert puts == ["down", "down"], f"at-the-ask premium on a PUT drew {puts}"

    # ...and the CONTROL that makes it an inversion rather than a constant: the
    # same tape on a CALL is bullish.
    calls = _bar_leans(far._render_session_chart(buckets, "C"))
    assert calls == ["up", "up"], f"at-the-ask premium on a CALL drew {calls}"


def test_the_BID_side_inverts_on_a_put_as_well():
    """⛔ THE OTHER HALF, or the rule is "puts are red" rather than an inversion.

    A put sold into the bid is bullish, and a rail that only ever checks the ask
    side cannot tell a real inversion from a hard-coded hue per contract type.
    """
    rows = _spread()
    rows[0]["side"] = "B"
    rows[1]["side"] = "BB"
    buckets = fpc.bucket_premium(rows)
    assert _bar_leans(far._render_session_chart(buckets, "P")) == ["up", "up"]
    assert _bar_leans(far._render_session_chart(buckets, "C")) == ["down", "down"]


def test_MID_and_UNPRICED_premium_LEAN_NOTHING():
    """⛔⛔ THE INFERENCE THIS CHART IS STILL NOT ALLOWED TO MAKE.

    ⚰️ `A` and `B` were on this list until 2026-12-14 and are not any more --
    see the CRM rail above. What survives is the half that was never about
    caution: a print that struck BETWEEN the quotes picked no side, and one that
    was never priced has no side to read. Neither may be rounded to the nearer
    rung, and a tie between the two halves is two-sided trade, not a coin flip.
    """
    for a, b in (("MID", "MID"), (None, "MID"), (None, None)):
        rows = _spread()
        rows[0]["side"] = a
        rows[1]["side"] = b
        leans = _bar_leans(far._render_session_chart(fpc.bucket_premium(rows)))
        assert leans == [], f"{a}/{b} premium leaned {leans}"
    # ...and a TIE between the two halves is grey too
    assert far._bucket_lean({"by_side": {"AA": 3.0, "A": 2.0, "B": 5.0}}) == ""
    assert far._bucket_lean({"by_side": {"MID": 9_999.0}}) == ""


def test_the_GREY_SENTENCE_counts_what_the_CHART_actually_paints_grey():
    """⛔⛔ THE PARAGRAPH AND THE PICTURE MUST SHARE ONE DEFINITION OF GREY.

    ⚰️ Measured on the live CRM receipt, 2026-12-14: the footnote read "Grey is
    premium with no side: 0% of this session" directly beneath a chart whose
    biggest bar was grey. It summed all five rungs while `_bucket_lean` counted
    two, so each was telling the truth about a different colour on one page.
    """
    rows = _spread()
    rows[0]["side"] = "MID"        # half the premium leans nothing...
    rows[1]["side"] = "A"          # ...and half of it leans
    out = far._render_session_chart(fpc.bucket_premium(rows), "P")
    mid_share = rows[0]["premium"] / (rows[0]["premium"] + rows[1]["premium"])
    assert f"{mid_share * 100:.0f}% of this session" in out
    # the control: the leaning half really did paint, so the number above is a
    # measurement of grey and not a page that simply drew nothing
    assert "down" in _bar_leans(out)


def test_the_LEAN_RULES_OUTRANK_the_peak_ink_in_the_stylesheet():
    """⛔⛔ ORDER IS THE WHOLE MECHANISM, and nothing else in this file reads it.

    `.pk` and `.up` have identical specificity, so the LAST rule wins. The peak
    bar is the busiest quarter hour of the session; if `.pk` were moved back
    below the lean rules it would silently repaint itself neutral and lose the
    one direction a reader most wants from it. A control pins that all three
    rules are actually present, so the check cannot pass by finding nothing.
    """
    css = far._CSS
    pk, up, down = (css.index(".chart .b.pk i"), css.index(".chart .b.up i"),
                    css.index(".chart .b.down i"))
    assert pk < up and pk < down, "the peak ink would override the lean"
    # ⛔ And the neutral ink is still the default, so an unsided bar has one.
    chart_css = " ".join(l for l in css.splitlines() if ".chart" in l)
    # ⚰️ This read `#3a3c42` until 2026-12-12, when the page moved onto the house
    # palette and the neutral bar took `--signature-outline`. The rail did its
    # job: it said "re-point this rail" rather than passing on a colour nobody
    # paints with any more. It stays a LITERAL on purpose -- the point here is
    # that an unsided bar HAS an ink and that the three chart rules are present
    # in order, not which hex it is; `test_the_receipt_wears_the_house_palette`
    # is what pins the value against tokens.css.
    assert "#383b41" in chart_css, "the neutral bar ink is gone; re-point this rail"


def test_the_PAID_chart_leans_from_the_ANNOTATED_copy_of_the_tape(
        client, tape, monkeypatch):
    """⛔⛔ THE WIRING THE RENDERER CANNOT PROVE ON ITS OWN.

    `annotate` returns a NEW list and leaves the original untouched, so the page
    only leans if `build_receipt` buckets the annotated copy. Every other chart
    rail here calls `_render_session_chart` with hand-built buckets and would
    stay green while the real page drew all-grey bars -- which would read as
    "this session had no direction", a confident wrong answer, not a blank.
    """
    rows = _spread()
    tape["prints"] = rows
    aa_ns, bb_ns = rows[0]["ts_ns"], rows[1]["ts_ns"]

    def quote(_occ, ns):
        # 9.56 prints ABOVE a 9.50 ask; 1.00 prints BELOW a 1.50 bid.
        return (9.00, 9.50) if ns == aa_ns else (1.50, 2.00)

    monkeypatch.setattr(fpc, "_fetch_quote_at", quote)
    # ⚠️ The side cache is module state keyed on (occ, session) and this suite
    # reuses one contract and one date, so a neighbouring test's answers would
    # be served here instead of the stub above.
    monkeypatch.setattr(fpc, "_SIDE_CACHE", {}, raising=False)
    _paid(monkeypatch, True)
    body = client.get("/flow/alert", params=_qs()).text
    assert "up'" in body, "the paid chart drew no bullish lean"
    assert "down'" in body, "the paid chart drew no bearish lean"
    assert far._SIDE_INK["AA"] in body or far._SIDE_INK["AA"] in far._CSS


def test_the_chart_carries_a_PREMIUM_SCALE_pinned_to_the_bars():
    """⚠️ Only the peak bar prints a figure, so without a scale every other bar

    is a shape with no number. Three rungs: the peak, half of it, and zero.

    ⛔ The scale is a SIBLING of the chart, so its height has to be set with the
    chart's at every breakpoint or the rungs float away from the bars they
    measure. The phone block is checked here because that is the one place the
    two can drift apart.
    """
    out = far._render_session_chart(fpc.bucket_premium(_spread()))
    assert "class='scale'" in out
    assert out.count("<span>") >= 3
    phone = far._CSS.split("@media (max-width:560px)")[1]
    assert ".chart,.scale" in phone, "the scale detaches from the bars on a phone"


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


def test_the_LADDER_IS_GONE_and_stays_gone(client, tape, monkeypatch):
    """⚰️ THREE LADDER RAILS STOOD HERE UNTIL 2026-12-11.

    They pinned the stacked AA/A/MID/B/BB bar: that its legend named every rung
    in words, that its segments summed to exactly 100%, and that a rung of zero
    drew no segment. The owner removed the section outright -- "we do not need
    both" -- because the session chart above it now leans each bucket by the
    same AA-versus-BB comparison, so the ladder restated the chart's own finding
    in a second grammar directly underneath it.

    ⛔ THIS RAIL REPLACES THEM RATHER THAN LEAVING THE SLOT EMPTY, because the
    thing to protect has inverted: the risk is no longer "the ladder renders
    badly", it is "the ladder quietly comes back" -- as a renderer, as dead CSS,
    or as a reader restoring it from git without the reason it went.
    """
    assert not hasattr(far, "_render_ladder"), "the ladder renderer is back"
    for sel in (".stack", ".legend"):
        assert sel not in far._CSS, f"dead ladder CSS {sel} is still shipped"

    tape["prints"] = _spread()
    _paid(monkeypatch, True)
    body = client.get("/flow/alert", params=_qs()).text
    assert "Where the premium hit the quote" not in body


def test_what_the_LADDER_CARRIED_still_reaches_the_page(client, tape, monkeypatch):
    """⛔ A DELETION HAS TO PROVE IT DROPPED NOTHING LOAD-BEARING.

    The ladder was the only place three facts appeared TOGETHER, and each one
    had to survive somewhere or its removal is a regression wearing a tidy-up's
    clothes. All three are checked on a real paid render:

      * the rung-to-WORDS mapping -- the Side column still spells it out, which
        is what keeps colour from being the only cue anywhere on the page;
      * how much of the tape carries a side at all -- the coverage sentence in
        `_render_order_note`, so dashes never read as missing data;
      * and the ambiguity caveat -- the session chart's own footnote, which
        names how much of the session's premium leans NEITHER way.
        ⚰ This read "only AA and BB mean a direction" and checked for the
        string "no side" until 2026-12-14. The caveat did not leave the page;
        the RULE changed under it (at-the-ask now leans, MID and unpriced do
        not), so the rail was re-pointed at the sentence that carries it today
        rather than deleted -- what it guards is "the page still admits what it
        cannot colour", never one particular wording.
    """
    rows = _spread()
    tape["prints"] = rows
    aa_ns = rows[0]["ts_ns"]
    monkeypatch.setattr(fpc, "_fetch_quote_at",
                        lambda _o, n: (9.00, 9.50) if n == aa_ns else (1.50, 2.00))
    monkeypatch.setattr(fpc, "_SIDE_CACHE", {}, raising=False)
    _paid(monkeypatch, True)
    body = client.get("/flow/alert", params=_qs()).text
    assert "above the ask" in body and "below the bid" in body
    assert "Side is filled for the" in body
    assert "leans neither way" in body, \
        "the ambiguity caveat left the page with the ladder"


def test_NO_OI_SNAPSHOT_drops_the_cells_instead_of_printing_a_zero(
        client, tape, monkeypatch):
    """⛔⛔ A FABRICATED 0 HERE WOULD MANUFACTURE THE STRONGEST SIGNAL ON THE PAGE.

    ⚰️ This slot held `test_ORDERS_is_on_the_paid_band_and_absent_from_the_free_one`
    until 2026-12-11, when the owner struck the Orders cell with the rest of the
    stat row. The fact it protected -- the band never states a count it did not
    measure -- is the same one, so the rail follows it to the cell that now
    carries the risk rather than being deleted with the old one.

    Volume against an open interest of zero is a position that did not exist
    yesterday. "We have no snapshot for this contract" renders identically to
    that if a missing lookup is allowed to fall back to 0, and the 5:30 ET job
    misses exactly the dormant names where the reading would be most dramatic.
    So no OI means no OI cells at all: volume alone, which is honest.
    """
    tape["prints"] = _spread()
    monkeypatch.setattr(far, "prior_oi", lambda *a, **k: None)
    body = client.get("/flow/alert", params=_qs()).text
    assert "Session volume" in body
    assert "Open interest" not in body
    assert "Volume / OI" not in body

    # ...and with one, all three cells appear, so the check above cannot pass by
    # finding nothing. 25,493 + 4,000 contracts against a prior OI of 10,000.
    monkeypatch.setattr(far, "prior_oi",
                        lambda *a, **k: {"oi": 10_000, "source": "massive",
                                         "snap_date": DAY, "stale": False})
    body = client.get("/flow/alert", params=_qs()).text
    assert "Open interest" in body and "10,000" in body
    assert "2.95x" in body, "volume / OI is not being divided"


def test_a_STALE_OI_SNAPSHOT_says_which_day_it_came_from(
        client, tape, monkeypatch):
    """⛔ TWO DIFFERENT FACTS MUST NOT RENDER IDENTICALLY.

    A contract with no row for its own session falls back to an earlier capture.
    That is still worth showing, and it is NOT this session's opening OI, so the
    date rides in the label where a reader cannot miss it.
    """
    tape["prints"] = _spread()
    monkeypatch.setattr(far, "prior_oi",
                        lambda *a, **k: {"oi": 10_000, "source": "massive",
                                         "snap_date": "2026-11-28", "stale": True})
    body = client.get("/flow/alert", params=_qs()).text
    assert "as of Nov 28" in body


def test_prior_oi_NEVER_RAISES_and_never_authors_a_database(monkeypatch, tmp_path):
    """⛔ OI IS A GARNISH; THE RECEIPT IS THE PAGE. Every failure path returns None.

    ⛔⛔ AND THE EXISTENCE CHECK IS NOT BELT-AND-BRACES. `sqlite3.connect`
    CREATES a missing file, so without it a pod with no OI volume -- and every
    run of this suite -- would author an empty /data/oi_snapshots.db and then
    read confident zeros out of it. The rail proves no file appears.
    """
    from api import oi_snapshots as oi
    # ⚠️ The PARENT EXISTS on purpose. Point this at a missing directory and
    # `sqlite3.connect` fails for that reason instead, so the rail would pass
    # with the existence check deleted -- it would be proving the wrong thing.
    missing = tmp_path / "oi_snapshots.db"
    monkeypatch.setattr(oi, "DB_PATH", str(missing), raising=False)
    assert far.prior_oi(SYM, CP, K, X, DAY) is None
    assert not missing.exists(), "a missing OI database was created by a read"

    def _boom(*a, **k):
        raise RuntimeError("oi db is on fire")

    monkeypatch.setattr(oi, "DB_PATH", str(tmp_path), raising=False)  # exists
    monkeypatch.setattr(oi, "get_snapshot_asof", _boom, raising=False)
    assert far.prior_oi(SYM, CP, K, X, DAY) is None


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


def test_prior_oi_PREFERS_THE_WORKER_over_this_pod_s_own_file(monkeypatch):
    """⚰️ THE BUG THIS WHOLE CHANGE EXISTS FOR, 2026-12-12.

    Shipped 12-11 reading web's own `/data/oi_snapshots.db` because the file was
    there and the table was there. Measured on the pod the next day: that copy
    is a FOSSIL, `snap_date` 2026-05-31..2026-07-15, frozen when the P5 cutover
    gated the 5:30 ET cron behind MASSIVE_WS_ENABLED (set on flow-worker, not on
    web). The hero rendered EMPTY on every alert. The worker's copy is the live
    one, so the worker WINS and the local file is a fallback, not a peer.
    """
    monkeypatch.setattr(far, "WORKER_INTERNAL_URL", "http://w.internal:8080")
    monkeypatch.setattr(far, "_oi_from_worker",
                        lambda *a: (10381, "massive", DAY), raising=False)
    monkeypatch.setattr(far, "_oi_from_local_file",
                        lambda *a: (777, "fossil", DAY), raising=False)
    got = far.prior_oi(SYM, CP, K, X, DAY)
    assert got["oi"] == 10381, "the stale local file beat the live worker"
    assert got["source"] == "massive"


def test_the_local_file_is_used_ONLY_when_the_worker_has_nothing(monkeypatch):
    """The fallback still works where this pod DOES own the file (worker, dev)."""
    monkeypatch.setattr(far, "_oi_from_worker", lambda *a: None, raising=False)
    monkeypatch.setattr(far, "_oi_from_local_file",
                        lambda *a: (4242, "local", DAY), raising=False)
    assert far.prior_oi(SYM, CP, K, X, DAY)["oi"] == 4242


def test_a_FOSSIL_capture_NEVER_REACHES_THE_PAGE(monkeypatch):
    """⛔ A DATED WRONG NUMBER IS WORSE THAN A BLANK, because it looks fine.

    Without the age ceiling, web's July copy would have rendered "Open interest,
    as of Jul 14" on a December session: honest, dated, and useless. The ceiling
    is what makes "we could not get it" visible instead of plausible.
    """
    monkeypatch.setattr(far, "_oi_from_worker",
                        lambda *a: (10381, "massive", "2026-07-14"), raising=False)
    monkeypatch.setattr(far, "_oi_from_local_file", lambda *a: None, raising=False)
    assert far.prior_oi(SYM, CP, K, X, "2026-12-11") is None

    # and the boundary itself is load-bearing, in both directions
    import datetime as _dt
    day = _dt.date.fromisoformat(DAY)
    inside = (day - _dt.timedelta(days=far.MAX_OI_AGE_DAYS)).isoformat()
    outside = (day - _dt.timedelta(days=far.MAX_OI_AGE_DAYS + 1)).isoformat()
    monkeypatch.setattr(far, "_oi_from_worker",
                        lambda *a, _d=inside: (1, "massive", _d), raising=False)
    assert far.prior_oi(SYM, CP, K, X, DAY) is not None, "the ceiling is too tight"
    monkeypatch.setattr(far, "_oi_from_worker",
                        lambda *a, _d=outside: (1, "massive", _d), raising=False)
    assert far.prior_oi(SYM, CP, K, X, DAY) is None, "the ceiling does not hold"


def test_prior_oi_NEVER_RAISES_EVEN_IF_A_HELPER_DOES(monkeypatch):
    """⛔ STRUCTURAL, NOT BY GOODWILL. Both helpers catch their own failures;
    this proves the caller survives one that does not, because an OI garnish is
    never worth a 500 on a receipt a member paid to read."""
    def _boom(*a, **k):
        raise RuntimeError("worker is on fire")

    monkeypatch.setattr(far, "_oi_from_worker", _boom, raising=False)
    assert far.prior_oi(SYM, CP, K, X, DAY) is None
    monkeypatch.setattr(far, "_oi_from_worker", lambda *a: None, raising=False)
    monkeypatch.setattr(far, "_oi_from_local_file", _boom, raising=False)
    assert far.prior_oi(SYM, CP, K, X, DAY) is None


def test_NO_WORKER_URL_means_NO_HTTP_CALL_AT_ALL(monkeypatch):
    """A dev box and CI have no private network; they must not try to use one."""
    called = []
    monkeypatch.setattr(far, "WORKER_INTERNAL_URL", "", raising=False)

    class _Trip:
        def get(self, *a, **k):
            called.append(a)
            raise AssertionError("prior_oi reached for the network with no URL set")

    import sys
    monkeypatch.setitem(sys.modules, "httpx", _Trip())
    assert far._oi_from_worker(SYM, CP, K, X, DAY) is None
    assert called == []


def test_the_worker_is_ASKED_WITH_THE_MDY_EXPIRY_not_the_iso_one(monkeypatch):
    """⛔ THE SAME TRAP AS `occ_symbol`, ONE LAYER OUT.

    The token's scope stores `Y-M-D`; the OI rows are keyed on unpadded
    `M/D/YYYY` (`WULF|C|19.5|8/14/2026`, read off the live pod). Handing the
    worker the ISO string does not raise and does not 500 -- it asks about a
    contract nobody ever wrote a row for, the answer is found:false, and the
    hero goes quietly blank. Exactly the failure this change exists to fix.
    """
    seen = {}

    class _Resp:
        status_code = 200

        @staticmethod
        def json():
            return {"found": True, "oi": 10381, "source": "massive",
                    "snap_date": DAY}

    class _Httpx:
        @staticmethod
        def get(url, params=None, timeout=None):
            seen.update(url=url, params=params or {})
            return _Resp()

    import sys
    monkeypatch.setattr(far, "WORKER_INTERNAL_URL", "http://w.internal:8080")
    monkeypatch.setitem(sys.modules, "httpx", _Httpx())
    assert far._oi_from_worker(SYM, CP, K, "2027-01-15", DAY) is not None
    assert seen["params"]["exp"] == "1/15/2027", (
        "the worker was asked with %r -- an ISO expiry matches no row"
        % (seen["params"].get("exp"),))
    assert seen["url"].endswith("/api/oi-snapshot/lookup-asof")


# ── 12. The masthead: the CALL/PUT chip, the expiry and the DTE ─────────────
#
# ⛔ The whole section reads the `<h1>` through `_h1`, never `in body`. See that
# helper for the vacuous-rail this file already shipped once.

def test_a_CALL_wears_the_GREEN_chip_and_a_PUT_wears_the_RED_one(client, tape,
                                                                 monkeypatch):
    """⛔ BOTH DIRECTIONS, IN ONE TEST, ON PURPOSE. A rail that only ever asks
    about a call passes for an implementation that hard-codes CALL -- and the
    receipt is reached from a Discord card whose own alert may be either."""
    _paid(monkeypatch, False)
    call = client.get("/flow/alert", params=_qs()).text
    assert "CALL" in _h1(call) and "PUT" not in _h1(call)
    assert "class='cp cp-c'" in call and "class='cp cp-p'" not in call

    put = client.get("/flow/alert",
                     params=_qs(cp="P", t=_token(cp="P"))).text
    assert "PUT" in _h1(put) and "CALL" not in _h1(put)
    assert "class='cp cp-p'" in put and "class='cp cp-c'" not in put


def test_the_chip_COLOUR_and_the_chip_WORD_can_never_disagree():
    """⛔⛔ The one failure the chip must not have: a GREEN pill reading PUT.

    The colour is a class and the word is a string, so nothing in the markup
    ties them together -- only `_is_call` being asked once does. This walks
    every `cp` spelling the route can be handed, including the malformed ones
    `scope_key` would not mint but a refactor could pass through.
    """
    for cp in ("C", "c", "P", "p", "", "?", "CALL", "X"):
        head = far._render_head("NVDA", cp, "950", "2027-06-18", "2026-12-02")
        m = re.search(r"<span class='cp (cp-[cp])'>(.*?)</span>", head)
        assert m, f"no chip rendered for cp={cp!r}"
        klass, text = m.group(1), m.group(2)
        word = "CALL" if klass == "cp-c" else "PUT"
        assert text.endswith(word), f"cp={cp!r}: {klass} pill reads {text!r}"


def test_the_DTE_is_counted_from_the_SESSION_and_not_from_today():
    """⚰️ A DTE from `date.today()` shrinks every time a member re-opens the
    same receipt, and a fortnight-old link would read fourteen days short. The
    session is fixed; today is not. Two sessions, one expiry, two answers."""
    assert far._days_to_expiry("2027-06-18", "2026-12-02") == 198
    assert far._days_to_expiry("2027-06-18", "2026-12-12") == 188
    # ⭐ The control: a helper that ignored its session argument would return
    # the SAME number for both, so the pair is what makes this fail.


def test_an_expiry_BEFORE_its_own_session_prints_no_DTE_at_all():
    """⚠️ Not "-3 DTE" beside real numbers. It is a contradiction in the signed
    scope, so the clause is dropped and the expiry still shows."""
    assert far._days_to_expiry("2026-12-01", "2026-12-02") is None
    head = far._render_head("NVDA", "C", "950", "2026-12-01", "2026-12-02")
    assert "DTE" not in head
    assert "Dec 1, 2026" in head, "the expiry itself must still be shown"


def test_a_JUNK_expiry_NEVER_RAISES_and_still_renders_a_masthead():
    for bad in ("", "not-a-date", "2027-13-45", None):
        head = far._render_head("NVDA", "C", "950", bad, "2026-12-02")
        assert "<h1>" in head and "DTE" not in head


def test_the_TAB_TITLE_keeps_the_PLAIN_label_with_no_markup_in_it(client, tape,
                                                                  monkeypatch):
    """⛔ `_contract_label` is still the `<title>`, and must stay plain: the tab
    and the no-data page have no stylesheet to carry a chip."""
    _paid(monkeypatch, False)
    body = client.get("/flow/alert", params=_qs()).text
    title = re.search(r"<title>(.*?)</title>", body).group(1)
    assert title == "NVDA $950 Call - Jun 18 2027"
    assert "<span" not in title and "cp-c" not in title


def test_the_struck_DESCRIPTION_LINE_is_gone_and_took_its_RULE_with_it(
        client, tape, monkeypatch):
    """⚰️ Owner struck it 2026-12-12. Unreachable CSS is deleted here, not left
    mounted -- the stylesheet is inlined into every page, so a dead rule is
    bytes on every member's render."""
    _paid(monkeypatch, False)
    body = client.get("/flow/alert", params=_qs()).text
    assert "cancellations removed" not in body
    assert ".sub{" not in far._CSS and "class='sub'" not in body


# ── 13. Average fill ───────────────────────────────────────────────────────

def test_AVERAGE_FILL_divides_by_the_CONTRACT_MULTIPLIER_not_by_contracts():
    """⛔⛔ THE 100 IS THE WHOLE TEST. `premium` is dollars and `size` is
    contracts, so premium/size is the cost of a whole contract -- 100x the
    quoted price. Dropping the multiplier prints $3,106.00 where the tape read
    $31.06, which looks like a plausible number and is off by two orders.

    ⭐ The numbers are the vendor's own card for AMD 330P on 2026-12-10:
    $15,980,009 over 5,145 contracts, which they printed as AVG $31.06.
    """
    band = far._render_band({"premium": 15_980_009.0, "size": 5_145})
    assert "$31.06" in band, band
    assert "$3,106" not in band
    assert "Average fill" in band


def test_a_ZERO_VOLUME_session_renders_NO_average_and_does_not_raise():
    """⚠️ The only division on this band. A zero-volume session is already
    reported as a zero above it; it must not become a ZeroDivisionError."""
    band = far._render_band({"premium": 0.0, "size": 0})
    assert "Average fill" not in band
    assert "Session volume" in band


# ── 15. The headline premium carries the instrument's colour ───────────────

def test_the_HEADLINE_PREMIUM_is_GREEN_on_a_call_and_RED_on_a_put(client, tape,
                                                                  monkeypatch):
    """⭐ Owner's call, 2026-12-12: the premium wears the contract's colour, the
    same cue as the chip above it. ⛔ Both directions in one test, for the same
    reason the chip rail checks both -- a hard-coded "call" passes a one-sided
    test and this page is reached from alerts of either kind."""
    _paid(monkeypatch, False)
    call = client.get("/flow/alert", params=_qs()).text
    assert "class='big call'" in call and "class='big put'" not in call

    put = client.get("/flow/alert", params=_qs(cp="P", t=_token(cp="P"))).text
    assert "class='big put'" in put and "class='big call'" not in put


def test_NO_CONTRACT_means_a_NEUTRAL_headline_and_never_a_green_one():
    """⚠️ `_render_band` is called directly, by tests and by any future caller
    holding a summary but no contract. A missing instrument must render the
    plain headline it always did -- defaulting to the call colour would paint
    every such page green and assert something nobody measured."""
    band = far._render_band({"premium": 1_000.0, "size": 10})
    assert "class='big'" in band
    assert "call" not in band and "put" not in band


def test_the_headline_tone_reads_cp_THE_SAME_WAY_the_chip_does():
    """⛔ One reading of `cp` for both, so the pill and the number beneath it
    cannot disagree on a malformed value -- the case nobody looks at."""
    for cp in ("C", "c", "P", "p", "", "?", "X"):
        chip_is_call = "cp-c" in far._render_head("NVDA", cp, "950",
                                                  "2027-06-18", "2026-12-02")
        band_is_call = "class='big call'" in far._render_band(
            {"premium": 1.0, "size": 1}, None, cp)
        assert chip_is_call == band_is_call, f"cp={cp!r}: chip and headline disagree"


# ── 16. The expired line reports the LINK's lifetime, not today's setting ──

def _dead(ttl, age=100):
    """A token that WAS ours, minted with `ttl`, and is now `age` seconds dead."""
    return fal.mint(fal.scope_key(SYM, CP, K, X, DAY),
                    now=int(time.time()) - ttl - age, ttl=ttl)


def test_the_EXPIRED_line_reports_the_LINKS_OWN_lifetime_not_todays_setting(
        client, tape, monkeypatch):
    """⛔⛔ THE EXACT BUG THE OWNER HIT ON 2026-12-12. A link minted under the old
    2-day TTL was told, in confident type, "Alert links are good for 14 days" --
    because the sentence read today's SETTING, which had never applied to it. It
    reads as a deploy that failed. The setting says what we mint NEXT; only the
    token says what the link in somebody's hand was worth.

    ⭐ The setting is deliberately raised to 14 days HERE, so the rail fails if
    anyone wires the number back to `ttl_seconds()`.
    """
    monkeypatch.setenv("FLOW_ALERT_LINK_TTL_SECONDS", str(14 * 86400))
    r = client.get("/api/alert-receipt", params=_qs(t=_dead(2 * 86400)))
    assert r.status_code == 410
    msg = r.json()["message"]
    assert "2 days" in msg, msg
    assert "14" not in msg, f"the setting leaked back into the copy: {msg}"


def test_the_JSON_read_and_the_HTML_page_give_the_SAME_expired_line(client, tape):
    """⛔ One refusal builder for both readers, for the same reason there is one
    verifier. Two copies drift, and then a member is told different things by
    the page and by the thing the page fetches."""
    token = _dead(3 * 86400)
    j = client.get("/api/alert-receipt", params=_qs(t=token)).json()["message"]
    h = client.get("/flow/alert", params=_qs(t=token)).text
    assert "3 days" in j, j
    assert _esc_in(j, h), f"the page does not carry the JSON's line: {j!r}"


def _esc_in(message: str, page: str) -> bool:
    import html as _html
    return message in page or _html.escape(message) in page


def test_a_SINGULAR_day_is_not_printed_as_1_days(client, tape):
    """⚠️ The off-by-one nobody reads back: plural is arithmetic, not decoration."""
    msg = client.get("/api/alert-receipt", params=_qs(t=_dead(86400))).json()["message"]
    assert "1 day." in msg and "1 days" not in msg, msg


def test_a_SUB_DAY_link_reports_HOURS_rather_than_rounding_down_to_zero(client, tape):
    """⚠️ `seconds // 86400` is 0 for a six-hour link, and "good for 0 days" is
    worse than saying nothing. The chart-edge TTL is 900s, so short-lived link
    families are not hypothetical in this repo."""
    msg = client.get("/api/alert-receipt", params=_qs(t=_dead(6 * 3600))).json()["message"]
    assert "6 hours" in msg, msg
    assert "0 day" not in msg, msg


def test_an_UNREADABLE_lifetime_prints_NO_NUMBER_rather_than_a_wrong_one():
    """⭐ The whole point. If the lifetime cannot be read the sentence stops --
    it must never fall back to today's setting, which is the bug being fixed."""
    assert far._expired_message(None) == "This link has expired."
    assert "day" not in far._expired_message(None)


def test_the_OTHER_refusals_are_untouched_and_carry_no_number(client, tape):
    """⛔ Only EXPIRED learned a number. A missing or forged token must not start
    reporting lifetimes -- that would be answering a question nobody may ask."""
    for kind in (fal.MISSING, fal.INVALID, fal.SCOPE_MISMATCH):
        line = far._refusal_message(kind, None, "scope")
        assert line == far._MESSAGE[kind]
        assert "good for" not in line


# ── 20. The ribbon, the sector line and the folded orders (2026-12-14) ─────

def test_the_band_is_ONE_FRAME_and_the_premium_is_a_CELL_OF_IT():
    """⭐ THE FRAME IS THE POINT (owner picked the ribbon, 2026-12-14).

    What it replaced was a 38px headline sitting BESIDE a separate `.stats` row:
    two containers, so the five measures a reader compares against each other
    had nothing saying they belong to one reading. A rail on the markup rather
    than on the CSS, because the two-container version could be restored with a
    stylesheet that still contained every `.ribbon` rule.
    """
    band = far._render_band({"premium": 1_764_000.0, "size": 2_705}, cp="C")
    assert band.count("<div class='ribbon'>") == 1
    assert band.startswith("<div class='ribbon'>") and band.endswith("</div>")
    assert "class='hero'" not in band and "class='stats'" not in band
    # the premium is inside the frame, not a sibling of it
    head, _, _ = band.partition("class='big")
    assert "class='ribbon'" in head, "the premium escaped the ribbon"


def test_EVERY_LABEL_PRECEDES_ITS_VALUE_in_the_ribbon():
    """⚠️ In a framed cell the label is what tells a reader which measure they
    are about to read. The loose row this replaced put the number first, which
    in a grid of five cells means reading each number twice."""
    import re as _re
    band = far._render_band({"premium": 1_000.0, "size": 10}, cp="C")
    for label in ("Premium", "Session volume", "Average fill"):
        assert f"<div class='l'>{label}</div>" in band, label
    labels = [m.start() for m in _re.finditer(r"class='l'", band)]
    values = [m.start() for m in _re.finditer(r"class='(?:n|big[^']*)'", band)]
    assert len(labels) == len(values) == 3, (labels, values)
    assert all(a < b for a, b in zip(labels, values)), \
        "a value is rendered before the label that names it"


def test_NO_SECTOR_IS_EVER_GREEN_RED_OR_GOLD():
    """⛔⛔ All three inks are already spent on this page -- green and red are
    the instrument and the side, gold is "current or chosen" -- so a sector
    wearing one states a second meaning with the same colour. A Health Care tag
    in green above a PUT receipt reads as a bullish verdict to anyone skimming.

    ⭐ Structural: it reads the page's OWN declarations rather than a list of
    hexes typed here, so re-pointing `--call` cannot leave this rail passing."""
    import re as _re
    taken = set(_re.findall(r"--(?:call|put):(#[0-9a-fA-F]{6})", far._CSS))
    taken |= set(_re.findall(r"#dcbb5e", far._CSS))          # the page's gold
    taken |= set(far._DIR_INK.values()) | set(far._SIDE_INK.values())
    assert taken, "nothing was read from the stylesheet -- the rail is blind"
    clash = {k: v for k, v in far._SECTOR_INK.items() if v.lower() in
             {t.lower() for t in taken}}
    assert not clash, f"a sector borrowed a colour that already means something: {clash}"


def test_BOTH_VENDOR_SPELLINGS_of_a_sector_resolve_to_ONE_ink():
    """⚠️ `ticker_meta`'s chain is FMP first ("Technology", "Healthcare",
    "Consumer Cyclical") and GICS spellings reach it too. Keying only one family
    makes the colour depend on WHICH vendor answered for that ticker today."""
    for a, b in (("Technology", "Information Technology"),
                 ("Healthcare", "Health Care"),
                 ("Financial Services", "Financials"),
                 ("Consumer Cyclical", "Consumer Discretionary"),
                 ("Consumer Defensive", "Consumer Staples"),
                 ("Basic Materials", "Materials")):
        assert far._sector_ink(a) is not None, f"{a} has no ink"
        assert far._sector_ink(a) == far._sector_ink(b), f"{a} != {b}"
    assert far._sector_ink("Fintech") is None       # unknown stays uncoloured
    assert far._sector_ink(None) is None


def test_the_CONTEXT_LINE_NEVER_FAILS_THE_PAGE_and_never_calls_a_provider(
        monkeypatch):
    """⛔⛔ TWO FAILURES, ONE RULE. This runs on a member's own request for a page
    already making a worker hop, so (a) a raising reader drops the LINE, never
    the receipt, and (b) it may only ever read the CACHE -- `get_ticker_meta`
    runs the FMP → yfinance → Finnhub chain and would put a member's paint time
    at the mercy of a vendor.
    """
    import api.services.ticker_meta as tm
    called = []
    monkeypatch.setattr(tm, "get_ticker_meta",
                        lambda *a, **k: called.append("provider") or {})
    monkeypatch.setattr(tm, "peek_ticker_meta",
                        lambda *a, **k: (_ for _ in ()).throw(RuntimeError("cache down")))
    import api.services.discord_chart_context as dcc
    monkeypatch.setattr(dcc, "_next_earnings",
                        lambda *a, **k: (_ for _ in ()).throw(RuntimeError("vendor down")))
    assert far._render_context(SYM, DAY) == ""
    assert not called, "the context line reached the PROVIDER chain"

    # ...and with both answering, the line carries each fact exactly once.
    monkeypatch.setattr(tm, "peek_ticker_meta", lambda *a, **k: {"sector": "Technology"})
    monkeypatch.setattr(dcc, "_next_earnings", lambda *a, **k: {"report_date": "2027-01-28"})
    line = far._render_context(SYM, DAY)
    assert "Technology" in line and "Next earnings" in line
    assert far._SECTOR_INK["technology"] in line
    assert line.count("ctxline") == 1


def test_the_ORDERS_TABLE_IS_FOLDED_SHUT_and_its_summary_says_what_is_inside():
    """⭐ Owner's ask, 2026-12-14: "show them as collapsed and expand on click".

    ⛔ SHUT, so no `open` attribute. ⚠️ And the closed state must still say
    something -- a summary reading only "Orders" asks a member to tap to find
    out whether tapping is worth it, so the premium and the count ride it.
    ⛔ The heading moves INTO the summary rather than being repeated above it.
    """
    table = far._render_prints([_sided(1_000, 1.0, 10, side="AA")])
    out = far._render_orders_fold("The 10 biggest orders", 10, 427_000.0, table)
    assert out.startswith("<details class='ord'>")
    assert "<details class='ord' open" not in out and "<details open" not in out
    summary = out[out.index("<summary>"):out.index("</summary>")]
    assert "<h2>The 10 biggest orders</h2>" in summary
    assert "$427.00K" in summary and "10 orders" in summary
    assert table in out, "the fold dropped the table it wraps"
    # the heading is not ALSO rendered outside the disclosure
    assert out.count("The 10 biggest orders") == 1


def test_THE_PAGE_CARRIES_NO_CLIENT_CODE_so_the_PAID_rows_cannot_need_any(
        client, tape, monkeypatch):
    """⛔⛔ THE DISCLOSURE IS `<details>`, AND THIS IS WHY IT HAS TO BE. The rows
    behind the fold are the PAID half of this receipt. Built on a client-side
    toggle they would be the one part of the page that fails to appear when the
    runtime is blocked, slow or broken -- for the only readers who paid.
    """
    _paid(monkeypatch, True)
    body = client.get("/flow/alert", params=_qs()).text
    assert "<details class='ord'>" in body
    assert "<" + "script" not in body.lower()
    assert " on" + "click" not in body.lower()


# ── 21. The ask/between/bid split bar, back by owner's ask 2026-12-14 ──────

def test_the_SPLIT_BAR_INVERTS_ON_A_PUT_exactly_as_the_chart_does():
    """⛔⛔ Ask-side money is bullish on a CALL and bearish on a PUT, which is the
    12-14 ruling the chart already runs on. The bar sits directly above that
    chart, so a bar that did not invert would paint the same tape the opposite
    colour to the picture under it, on one screen."""
    b = [{"premium": 1_000.0, "by_side": {"A": 900.0, "MID": 70.0, "B": 30.0}}]
    call, put = far._render_split(b, "C"), far._render_split(b, "P")
    up, down = far._DIR_INK["up"], far._DIR_INK["down"]
    assert call.index(up) < call.index(down), "ask side is not bullish on a call"
    assert put.index(down) < put.index(up), "ask side is not bearish on a put"
    # and the inks are the CHART's, never a second palette
    for ink in (up, down):
        assert f".b.up i{{background:{up}}}" in far._CSS or ink in far._CSS


def test_the_SPLIT_BAR_IS_THE_CHART_TOTALLED_not_a_second_opinion():
    """⛔⛔ The 12-11 objection to having both was that a second graphic restates
    the chart in a second grammar. The answer is structural: this bar totals the
    SAME buckets the chart leans, so the two cannot disagree. A bar fed from
    `side_summary` would grade on AA and BB alone and could show a bid-side
    majority under an all-green chart."""
    b = [{"premium": 100.0, "by_side": {"AA": 60.0}},
         {"premium": 100.0, "by_side": {"A": 40.0}}]
    out = far._render_split(b, "C")
    # AA and A are ONE side here, as _bucket_lean reads them
    assert "Ask side <b>100%</b>" in out, out
    assert "Bid side <b>0%</b>" in out
    # ⛔ THE PERCENTAGE ALONE CANNOT SEE A DROPPED RUNG -- drop `A` and the ask
    # side is still 100% of what is left. The CAPTION is what catches it: 100 of
    # a 200 session is 50%, and without `A` the same bar would read 30%.
    assert "50% of the session" in out, out
    # free tier: no annotate ran, so no bar at all rather than an empty one
    assert far._render_split([{"premium": 9.0, "by_side": {}}], "C") == ""
    assert far._render_split([], "C") == "" and far._render_split(None, "C") == ""


def test_UNPRICED_PREMIUM_IS_NOT_FOLDED_INTO_BETWEEN():
    """⛔⛔ Premium nobody priced is not premium that traded between the quotes.
    Folding the two would let three percentages summing to 100 be read as "we
    saw all of it", on a page whose side coverage is capped at the biggest
    prints. The caption names the share that carries a side, for that reason."""
    b = [{"premium": 1_000.0, "by_side": {"A": 400.0, "MID": 100.0}}]
    out = far._render_split(b, "C")
    assert "Between <b>20%</b>" in out, out      # 100 of the 500 that is sided
    assert "Ask side <b>80%</b>" in out
    assert "50% of the session" in out, "the caption does not name the coverage"


def test_the_CONTEXT_LINE_DOES_NOT_SHRINK_BACK_to_a_caption():
    """⚠️ The owner raised it from 11.5px to 13.5px on 2026-12-14. At the smaller
    size the sector and the earnings date read as a caption hanging off the
    heading; they are facts about the underlying and a reader uses them.

    ⭐ A FLOOR, NOT A PIN. Rounding this to an exact literal would make every
    future nudge a red test for no reason; what the ruling actually forbids is
    it going back to caption size."""
    import re as _re
    m = _re.search(r"\.ctxline\{[^}]*font-size:([0-9.]+)px", far._CSS)
    assert m, "the context line has no font-size of its own"
    assert float(m.group(1)) >= 13.0, f"it shrank back to {m.group(1)}px"
