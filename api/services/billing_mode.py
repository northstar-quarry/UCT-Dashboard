"""Billing mode per app platform: may the iOS / Android app sell, and how.

  web      sell exactly as the website does (never the phone default)
  none     no purchase surface at all (DEFAULT: App Store v1.0 is a sign-in app)
  iap      reserved: in-app purchase (v1.1)
  linkout  reserved: an external purchase link where the store allows it (v1.2)

Knobs APP_BILLING_MODE_IOS / APP_BILLING_MODE_ANDROID, read per call; unset or unknown = `none`
(fail closed). Browsers and the desktop app are always `web`: this module never changes them.
Reported to the client as `billing.app_modes` on every auth answer (api/routers/auth.py
_access_payload) and enforced server-side on /api/auth/checkout and /portal for app user agents.
Never raises.
"""
from __future__ import annotations

import os
from typing import Any

from api.services import client_platform

MODES = ("web", "none", "iap", "linkout")
KNOBS = {"ios": "APP_BILLING_MODE_IOS", "android": "APP_BILLING_MODE_ANDROID"}
REFUSAL = "Purchases aren't available in the app."


def _raw(platform: str) -> str | None:
    # literal names, so the flag ledger's AST scan sees each knob read (tests/test_flag_ledger_knobs.py)
    if platform == "ios":
        return os.environ.get("APP_BILLING_MODE_IOS")
    if platform == "android":
        return os.environ.get("APP_BILLING_MODE_ANDROID")
    return None


def app_mode(platform: str) -> str:
    """The billing mode for 'ios' or 'android'; 'web' for anything else (browser, desktop)."""
    if platform not in KNOBS:
        return "web"
    try:
        v = (_raw(platform) or "").strip().lower()
    except Exception:
        return "none"
    return v if v in MODES else "none"


def app_modes() -> dict[str, str]:
    return {p: app_mode(p) for p in KNOBS}


def checkout_allowed(request: Any) -> bool:
    """False when the request comes from a phone app whose mode does not sell through the web checkout.
    Only `web` may open Stripe from inside the app; `linkout` buys in the external browser (no app UA)."""
    platform = client_platform.platform_of(request)
    if platform not in KNOBS:
        return True
    return app_mode(platform) == "web"
