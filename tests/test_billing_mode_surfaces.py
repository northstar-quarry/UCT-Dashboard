"""Every purchase surface on the website goes through the billing gate (app/src/lib/billingMode.js).

Inside the iOS / Android app nothing may show a price, a trial, a subscribe / checkout / billing-portal
button or a link to buy (App Store Guideline 3.1.1; v1.0 sells nothing), and Whop (the live trading
group, a separate product) is never linked. The gate makes that one decision; this rail makes sure no
file that sells forgets to ask it.

A source file under app/src whose text carries a purchase SIGNATURE must import from lib/billingMode,
or be listed in EXEMPT with the reason it cannot show inside the app. An EXEMPT entry whose file no
longer matches fails too, so the list cannot rot. Stdlib only.
"""
from __future__ import annotations

import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
APP_SRC = REPO / "app" / "src"

SIGNATURE = re.compile(
    r"startCheckout\(|openPortal\(|['\"`]/(?:pricing|subscribe|compare)\b|UPGRADE_PATH|whop\.com|"
    r"checkout\.stripe\.com|billing\.stripe\.com|\$\d{2,4}\s*(?:/|a |per )(?:mo|month|yr|year)\b|"
    r"free trial|Manage billing"
)
GATE_IMPORT = re.compile(r"""from\s+['"][./]*(?:lib/)?billingMode['"]""")

# path -> why it may match without importing the gate. Keep reasons true.
EXEMPT: dict[str, str] = {
    "app/src/App.jsx": "route level: /, /landing, /pricing, /compare, /brokers, /subscribe, /signup sit inside NoSaleInApp",
    "app/src/constants/freePages.js": "the UPGRADE_PATH constant only (the route it names is gated in App.jsx)",
    "app/src/components/AuthGuard.jsx": "redirects to UPGRADE_PATH, which is the gated /subscribe route",
    "app/src/components/auth/PublicOnly.jsx": "redirects to UPGRADE_PATH, the gated /subscribe route",
    "app/src/pages/Login.jsx": "navigates to UPGRADE_PATH, the gated /subscribe route",
    "app/src/pages/VerifyEmail.jsx": "navigates to /subscribe, the gated route",
    "app/src/pages/Subscribe.jsx": "rendered only at /subscribe, which NoSaleInApp replaces in-app",
    "app/src/pages/Pricing.jsx": "rendered only at /pricing, redirected in-app by NoSaleInApp",
    "app/src/pages/Compare.jsx": "rendered only at /compare, redirected in-app by NoSaleInApp",
    "app/src/pages/Landing.jsx": "rendered only at / and /landing, redirected in-app by NoSaleInApp",
    "app/src/pages/BrokersPage.jsx": "rendered only at /brokers, redirected in-app by NoSaleInApp",
    "app/src/pages/Admin.jsx": "admin only, never on the App Review account",
    "app/src/components/brand/UTMark.jsx": "a code comment naming the whop.com lockup asset, nothing rendered",
    "app/src/agent/capabilities/terminalDataWave10.js": "assistant instruction text ('never ... a free trial'), not a surface",
    "app/src/pages/journal-2-0/lib/widgetEmbedCore.js": "the Notebook '/compare' slash command, not the /compare page",
    "app/src/pages/journal-2-0/components/notebook/SlashMenu.jsx": "the Notebook '/compare' slash command, not the /compare page",
}

_SUFFIXES = {".js", ".jsx", ".ts", ".tsx"}


def source_files(root: Path) -> list[Path]:
    return [
        p for p in root.rglob("*")
        if p.suffix in _SUFFIXES and ".test." not in p.name and "__tests__" not in p.parts
        and "fixtures" not in p.parts and "test" not in p.parts
    ]


def rel(p: Path) -> str:
    return p.relative_to(REPO).as_posix()


def offenders(files: dict[str, str], exempt: dict[str, str]) -> list[str]:
    return sorted(path for path, text in files.items()
                  if SIGNATURE.search(text) and path not in exempt and not GATE_IMPORT.search(text))


def stale_exemptions(files: dict[str, str], exempt: dict[str, str]) -> list[str]:
    return sorted(path for path in exempt if path not in files or not SIGNATURE.search(files[path]))


def _files() -> dict[str, str]:
    return {rel(p): p.read_text(encoding="utf-8") for p in source_files(APP_SRC)}


def test_every_file_that_sells_asks_the_billing_gate():
    assert offenders(_files(), EXEMPT) == []


def test_no_exemption_outlives_its_reason():
    assert stale_exemptions(_files(), EXEMPT) == []


def test_the_scan_is_not_vacuous():
    files = _files()
    assert sum(1 for t in files.values() if SIGNATURE.search(t)) >= 10
    assert sum(1 for t in files.values() if GATE_IMPORT.search(t)) >= 8


# --- the rail against planted defects ---

def test_rail_refuses_a_new_purchase_surface_that_ignores_the_gate():
    for planted in ("<Link to='/pricing'>Plans</Link>", "await startCheckout()", "Only $19 per month",
                    "<a href='https://whop.com/x'>", "Start your free trial", "window.location='https://checkout.stripe.com/x'"):
        assert offenders({"app/src/pages/New.jsx": planted}, EXEMPT) == ["app/src/pages/New.jsx"], planted


def test_rail_accepts_a_surface_that_imports_the_gate():
    text = "import { PurchaseSurface } from '../lib/billingMode'\n<PurchaseSurface><Link to='/pricing'/></PurchaseSurface>"
    assert offenders({"app/src/pages/New.jsx": text}, EXEMPT) == []


def test_rail_flags_a_stale_exemption():
    assert stale_exemptions({"app/src/x.js": "nothing to sell"}, {"app/src/x.js": "r", "app/src/gone.js": "r"}) == [
        "app/src/gone.js", "app/src/x.js"]


# --- routes that sell or lead to buying are wrapped at the route (App.jsx) ---

_ROUTE = re.compile(r'<Route path="(?P<path>/[a-z-]*)" element=\{(?P<el>.*?)\} />')


def _route_elements(text: str) -> dict[str, str]:
    return {m["path"]: m["el"] for m in _ROUTE.finditer(text)}


def test_signup_never_opens_inside_the_phone_app():
    """Top-tier audit round 2, R-2 (App Store 3.1.1 / 5.1.1): /signup says "You'll choose your plan next", so inside
    the app it would create an account that dead-ends on the no-access screen. NoSaleInApp sends it to /login there
    (signed in: home); a browser and the desktop app keep the page."""
    routes = _route_elements((APP_SRC / "App.jsx").read_text(encoding="utf-8"))
    for path in ("/signup", "/subscribe", "/pricing", "/compare", "/brokers", "/landing"):
        assert path in routes, path
        assert routes[path].startswith("<NoSaleInApp"), f"{path} is not wrapped in NoSaleInApp: {routes[path]}"


def test_the_route_reader_sees_an_unwrapped_route():
    planted = '<Route path="/signup" element={<PreLaunchGate><Signup /></PreLaunchGate>} />'
    assert not _route_elements(planted)["/signup"].startswith("<NoSaleInApp")


# --- locked content is not drawn in the phone apps (owner decision 2026-12-22, App Store 3.1.1 / 3.1.3(b)) ---

#: QA pass 2's neutral lock line. Since 2026-12-22 a locked feature is LEFT OUT in the apps instead, so the line has no
#: surface left to appear on; a file that brings it (or its constant) back is re-drawing a lock row inside the app.
LOCK_LINE = re.compile(r"Not included in your current plan|NOT_IN_PLAN")


def test_no_surface_draws_the_in_app_lock_line():
    assert sorted(path for path, text in _files().items() if LOCK_LINE.search(text)) == []


def test_the_lock_line_rail_sees_a_planted_line():
    assert LOCK_LINE.search("title={`Compass — ${NOT_IN_PLAN}`}")
    assert LOCK_LINE.search("<p>Not included in your current plan.</p>")
