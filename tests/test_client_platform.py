from __future__ import annotations

import pytest

from api.services import client_platform as cp

SAFARI = ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)"
          " Mobile/15E148")


class _Req:
    def __init__(self, ua):
        self.headers = {"user-agent": ua} if ua is not None else {}


@pytest.mark.parametrize("ua, platform, version", [
    (SAFARI + " UCTApp/ios/1.0.0", "ios", "1.0.0"),
    ("Mozilla/5.0 (Linux; Android 15) UCTApp/android/2.10.3", "android", "2.10.3"),
    ("Mozilla/5.0 (Windows NT 10.0) UCTApp/desktop/1.4.0 Electron/38", "desktop", "1.4.0"),
    (SAFARI, "browser", None),                                    # mobile Safari is a browser
    ("Mozilla/5.0 UCTApp/ios", "browser", None),                  # no version: not the app's marker
    ("Mozilla/5.0 UCTApp/ios/1.0", "browser", None),
    ("Mozilla/5.0 XUCTApp/ios/1.0.0", "browser", None),           # word boundary
    ("Mozilla/5.0 UCTApp/watchos/1.0.0", "browser", None),
    ("", "browser", None),
    (None, "browser", None),
])
def test_platform_and_version(ua, platform, version):
    req = _Req(ua)
    assert cp.platform_of(req) == platform
    assert cp.app_version_of(req) == version
    assert cp.is_mobile_app(req) is (platform in ("ios", "android"))


def test_never_raises_on_odd_input():
    assert cp.platform_of(object()) == "browser"
    assert cp.platform_of_user_agent(12) == "browser"
    assert cp.platform_of_user_agent("x" * 5000 + " UCTApp/ios/1.0.0") == "browser"   # oversized header ignored


def test_session_label():
    assert cp.label_for_session(SAFARI + " UCTApp/ios/1.0.0") == "UCT iPhone app 1.0.0"
    ipad = SAFARI.replace("iPhone; CPU iPhone OS", "iPad; CPU OS")
    assert cp.label_for_session(ipad + " UCTApp/ios/1.0.0") == "UCT iPad app 1.0.0"
    assert cp.label_for_session(ipad + " UCTApp/android/1.0.0") == "UCT Android app 1.0.0"
    assert cp.label_for_session(SAFARI) is None
    win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)"
    assert cp.label_for_session(win + " UCTApp/desktop/0.1.22 Chrome/134.0.0.0 Electron/35.1.0") == "UCT desktop app 0.1.22"
    # a desktop shell before 0.1.22 has only Electron's own marker: labelled, without a version
    assert cp.label_for_session(win + " uct-desktop/0.1.21 Chrome/134.0.0.0 Electron/35.1.0 Safari/537.36") == "UCT desktop app"
    assert cp.label_for_session(win + " Chrome/134.0.0.0 Safari/537.36") is None    # a desktop browser stays a browser
    assert cp.label_for_session("x" * 3000 + " Electron/35") is None                # oversized header ignored
