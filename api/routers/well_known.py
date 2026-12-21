"""well_known.py — `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`.

WHY THIS EXISTS
---------------
The iOS app (bundle `com.uctintelligence.app`) and the later Android app open
`uctintelligence.com` links in the app (universal links / app links) and fill
saved passwords on the sign-in screen (webcredentials / get_login_creds). Both
platforms fetch a JSON file from `/.well-known/` on the site to prove the site
trusts the app. Before this module the SPA catch-all answered both paths with
index.html and a 200, which Apple and Google read as "no association".

INERT UNTIL CONFIGURED
----------------------
Each file is built from knobs read PER REQUEST, and answers 404 while they are
unset (the VAPID pattern in `api/services/web_push.py`):

    APPLE_TEAM_ID         the 10-character Apple Developer team id (unset = 404)
    IOS_BUNDLE_ID         unset = "com.uctintelligence.app"
    ANDROID_PACKAGE_NAME  unset = 404 for assetlinks.json
    ANDROID_CERT_SHA256   comma list of signing-cert SHA-256 fingerprints
                          (include the Play App Signing key); unset = 404

WHAT APPLE AND GOOGLE REQUIRE (and the tests pin)
-------------------------------------------------
* status 200 directly: no redirect, no extension, no trailing-slash variant;
* `Content-Type: application/json`;
* no sign-in; HEAD answered too.

⛔ Paths that must open in the BROWSER, never the app, are excluded from the
universal links: the purchase pages (App Store guideline 3.1.1: the app never
links into web checkout), the marketing pages, `/api/*`, built assets, and the
Whop live-trading-room product.

⛔ MOUNT ORDER: `spa_fallback` at the end of api/main.py answers any unmatched GET
with index.html, so this router is included with the others, far above it.
`api/front_app.py` passes both paths through to `web` (PROXY_PATHS).

⚠️ Cloudflare (manual, owner/infra): Bot Fight Mode or a WAF rule can challenge
Apple's fetcher (`app-site-association.cdn-apple.com`) and Google's Digital Asset
Links verifier; `/.well-known/*` needs a skip rule, and no rule may redirect it
between apex and www.

  MEASURED 2026-12-20 (anonymous curl, browser UA and the bot UAs
  `Google-Digital-Asset-Links/1.0`, `AASA-Bot/1.0.0`, Googlebot, plain curl): both
  paths on https://uctintelligence.com reach the origin (404 from this router with
  `Cache-Control: no-store`, `x-uct-app: 1`, cf-cache-status DYNAMIC), no challenge,
  no redirect. www.uctintelligence.com 301s to the apex: fine as long as the apps
  declare ONLY the apex host (Android `autoVerify` checks every host in the intent
  filter; a www host there would need its own file).

  THE RULE TO ADD (Cloudflare dashboard > Security > WAF > Custom rules), so a later
  Bot Fight / Super Bot Fight change or a new WAF rule can never challenge them:
      name:       well-known: never challenge
      expression: (http.host eq "uctintelligence.com" and starts_with(http.request.uri.path, "/.well-known/"))
      action:     Skip -> All remaining custom rules, Rate limiting rules, Managed rules,
                  Super Bot Fight Mode (and Browser Integrity Check)
  and no Page Rule / Redirect Rule / Transform may match `/.well-known/*`.
  Re-check after any Cloudflare security change:
      curl -sI -A "Google-Digital-Asset-Links/1.0" https://uctintelligence.com/.well-known/assetlinks.json
  must answer 200 (or 404 while unset) with no `cf-mitigated` header and no 403/503.
"""
from __future__ import annotations

import os
import re

from fastapi import APIRouter
from fastapi.responses import JSONResponse, Response

router = APIRouter()

DEFAULT_IOS_BUNDLE_ID = "com.uctintelligence.app"
CACHE_CONTROL = "public, max-age=3600"

#: Universal-link paths that stay in the browser, in Apple's `components` order
#: (the first match wins, so the catch-all `/*` comes last).
IOS_EXCLUDED_PATHS = (
    "/api/*",
    "/pricing*",
    "/subscribe*",
    "/checkout*",
    "/compare*",
    "/landing*",
    "/live-trading-room*",
    "/assets/*",
    "/fonts/*",
    "/.well-known/*",
)

_TEAM_ID_RE = re.compile(r"^[A-Z0-9]{10}$")
_BUNDLE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.\-]*$")
_SHA256_RE = re.compile(r"^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$")


def ios_app_id() -> str | None:
    """`TEAMID.BUNDLE`, or None while APPLE_TEAM_ID is unset or malformed."""
    team = (os.environ.get("APPLE_TEAM_ID") or "").strip().upper()
    bundle = (os.environ.get("IOS_BUNDLE_ID") or "").strip() or DEFAULT_IOS_BUNDLE_ID
    if not _TEAM_ID_RE.match(team) or not _BUNDLE_RE.match(bundle):
        return None
    return f"{team}.{bundle}"


def apple_app_site_association() -> dict | None:
    app_id = ios_app_id()
    if app_id is None:
        return None
    components = [{"/": p, "exclude": True} for p in IOS_EXCLUDED_PATHS]
    components.append({"/": "/*"})
    return {
        "applinks": {"details": [{"appIDs": [app_id], "components": components}]},
        "webcredentials": {"apps": [app_id]},
    }


def android_asset_links() -> list | None:
    package = (os.environ.get("ANDROID_PACKAGE_NAME") or "").strip()
    certs = [c.strip().upper() for c in (os.environ.get("ANDROID_CERT_SHA256") or "").strip().split(",") if c.strip()]
    certs = [c for c in certs if _SHA256_RE.match(c)]
    if not package or not _BUNDLE_RE.match(package) or not certs:
        return None
    return [{
        "relation": [
            "delegate_permission/common.handle_all_urls",
            "delegate_permission/common.get_login_creds",
        ],
        "target": {
            "namespace": "android_app",
            "package_name": package,
            "sha256_cert_fingerprints": certs,
        },
        # X7 (2026-12-20): Android 15+ Dynamic App Links. The app's manifest claims the whole host (scheme + host
        # only, as Google recommends); these rules keep the SAME paths in the browser that the iPhone app leaves
        # there (purchase, marketing, API, assets), first match wins, then everything else opens the app.
        # Android 14 and older ignore the extension (the manifest's whole-host claim stands there).
        # https://developer.android.com/training/app-links/configure-assetlinks#configure-dynamic
        "relation_extensions": {
            "delegate_permission/common.handle_all_urls": {
                "dynamic_app_link_components": android_link_components(),
            },
        },
    }]


def android_link_components() -> list[dict]:
    """The Dynamic App Links rules: each iOS exclusion, then the catch-all. Derived, never restated."""
    return [{"/": p, "exclude": True} for p in IOS_EXCLUDED_PATHS] + [{"/": "*"}]


def _answer(body) -> Response:
    if body is None:
        return Response(status_code=404, headers={"Cache-Control": "no-store"})
    return JSONResponse(body, media_type="application/json",
                        headers={"Cache-Control": CACHE_CONTROL})


@router.api_route("/.well-known/apple-app-site-association", methods=["GET", "HEAD"],
                  include_in_schema=False)
def serve_apple_app_site_association() -> Response:
    return _answer(apple_app_site_association())


@router.api_route("/.well-known/assetlinks.json", methods=["GET", "HEAD"],
                  include_in_schema=False)
def serve_android_asset_links() -> Response:
    return _answer(android_asset_links())
