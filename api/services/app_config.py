"""Phone app release safety: the minimum supported app version per platform (iOS app lane E, 2026-12).

The iOS (and later Android) app is a native shell that loads this website. Almost every change ships
with a web deploy, but a change that needs NEW native code only works in a new binary, and a binary
with a dangerous bug can only be retired by asking members to update. This module is the server's one
switch for that: the lowest shell version the site still supports, per platform.

Read by:
  * `GET /api/app/config` (anonymous: the shell reads it BEFORE it loads the site, so a version
    too old to even sign in is caught) -> `{"min_version": {...}, "store_url": {...}}`
  * `/api/auth/me` under `app` (the page reads it; `lib/appUpdate.js` compares it with the shell's
    `uctNative.appVersion` and offers the update through the `app-update` bridge capability)

Knobs (docs/feature_flags.json `knobs`), read per request so a Railway change needs no deploy:
  APP_MIN_VERSION_IOS, APP_MIN_VERSION_ANDROID, APP_MIN_VERSION_DESKTOP  `1.2.3`; unset or malformed =
      no minimum (every version supported). Malformed never blocks: a typo must not lock every member out.
  APP_STORE_URL_IOS, APP_STORE_URL_ANDROID, APP_STORE_URL_DESKTOP  the page the update prompt opens; unset =
      the defaults below (https only; anything else falls back to the default). Desktop: the installer page
      (the update feed's latest release), used only when the app has not downloaded the update itself yet.

The desktop app (Windows, Electron) reads the same block: the page compares `min_version.desktop` with the
shell's own version (components/PhoneAppUpdate.jsx, which covers every installed shell, old ones included), and
the shell itself reads `/api/app/config` at launch to fetch the update at once when it is below the floor
(uct-desktop src/main/updates.ts checkMinShell).

⛔ RAISING A MINIMUM LOCKS OUT EVERY MEMBER ON AN OLDER BUILD until they update. Raise it only after
the new build is live in the store for that platform (App Store review can take days), and say why in
the ledger row. Lowering or unsetting it is always safe.
"""
from __future__ import annotations

import os
import re

PLATFORMS = ("ios", "android", "desktop")
_VERSION = re.compile(r"(\d{1,4})\.(\d{1,4})\.(\d{1,4})")
DEFAULT_STORE_URL = {
    # The App Store id is known only once the app record exists (owner step); the search URL works today.
    "ios": "https://apps.apple.com/us/search?term=UCT%20Intelligence",
    "android": "https://play.google.com/store/apps/details?id=com.uctintelligence.app",
    # the desktop app's update feed (uct-desktop src/main/updates.ts STABLE_INSTALLER_URL): the newest installer
    "desktop": "https://github.com/unchartedterritory5995-cyber/uct-desktop-releases/releases/latest",
}


def parse_version(value: str | None) -> tuple[int, int, int] | None:
    """`1.2.3` (a pre-release suffix is ignored) -> (1, 2, 3); anything else -> None."""
    if not isinstance(value, str):
        return None
    m = _VERSION.match(value.strip())
    return (int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else None


def min_version(platform: str) -> str | None:
    if platform not in PLATFORMS:
        return None
    # literal names, so the knob ledger's AST scan sees each one read (tests/test_flag_ledger_knobs.py)
    if platform == "ios":
        raw = os.environ.get("APP_MIN_VERSION_IOS", "")
    elif platform == "android":
        raw = os.environ.get("APP_MIN_VERSION_ANDROID", "")
    else:
        raw = os.environ.get("APP_MIN_VERSION_DESKTOP", "")
    v = parse_version(raw)
    return ".".join(map(str, v)) if v else None


def store_url(platform: str) -> str:
    if platform not in PLATFORMS:
        return ""
    if platform == "ios":
        raw = os.environ.get("APP_STORE_URL_IOS") or ""
    elif platform == "android":
        raw = os.environ.get("APP_STORE_URL_ANDROID") or ""
    else:
        raw = os.environ.get("APP_STORE_URL_DESKTOP") or ""
    raw = raw.strip()
    return raw if raw.startswith("https://") and len(raw) < 300 else DEFAULT_STORE_URL[platform]


def update_required(platform: str, app_version: str | None) -> bool:
    """True only when a minimum is set AND the version is readable AND below it. An unreadable
    version is never blocked here (the shell decides; it knows its own version)."""
    floor = parse_version(min_version(platform))
    have = parse_version(app_version)
    return bool(floor and have and have < floor)


def features() -> dict:
    """Which server-side app features are switched on (each its own ledgered gate, read per call).
    The shell and the page offer a feature only when it says True. Never raises."""
    out = {"push": False, "device_login": False}
    try:
        from api.services import app_push
        out["push"] = bool(app_push.is_enabled())
    except Exception:  # noqa: BLE001 -- the universal /me path must never fail on this
        pass
    try:
        from api.services import device_login
        out["device_login"] = bool(device_login.is_enabled())
    except Exception:  # noqa: BLE001
        pass
    return out


def public_config() -> dict:
    """What `/api/app/config` and `/api/auth/me` (key `app`) carry. No member data: safe anonymous."""
    return {
        "min_version": {p: min_version(p) for p in PLATFORMS},
        "store_url": {p: store_url(p) for p in PLATFORMS},
        "features": features(),
    }
