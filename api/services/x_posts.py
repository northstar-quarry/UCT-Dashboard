"""The ONE server rule for posts from X (Twitter) and the phone apps: a request that comes from the iPhone, iPad or
Android app is never given one.

Not its text, not its author or handle, not a link to it, not a count of posts: neither in what the server sends to
the app nor in what the server hands to a model that writes an answer for the app. A browser and the desktop app are
untouched: they are answered exactly as before. The page has the same rule (`showXPosts()`, app/src/lib/xPosts.js);
this is the server's half, for the answers a model writes (UCT Agent, AI Search, Compass).

WHY. The posts reach us through SocialData (api/services/socialdata.py), an independent service, not X's own API.
App Store guideline 5.2.2 lets a reviewer ask for written permission for any third-party service whose content an
app shows. Version 1.0 of the app goes to review without the posts (owner decision, 2026-12-29).

⛔ THIS IS A PLAIN RULE IN CODE. DO NOT TURN IT INTO A SWITCH. No environment variable, no feature flag, no server
setting and no account option may turn the posts on for the phone apps. Apple forbids an app from enabling after
review something that was hidden from review (guideline 2.3.1), and a server deploy reaches the app with no review at
all. To give posts to the app: get the permission, change this rule AND the page's rule in the same change, and send a
new version of the app through review. tests/test_x_posts_server.py holds this function to its exact text and refuses
a switch.

HOW THE SERVER KNOWS. The phone shells add ` UCTApp/ios/<semver>` or ` UCTApp/android/<semver>` to the `User-Agent`
header of every request their WebView makes (api/services/client_platform.py, the one place that reads it). A request
without that marker is a browser (or the desktop app) and is answered as before: this rule never takes anything away
from a browser. The header can be faked, which only ever lets a browser ask to be treated as the app (it then gets
fewer rows); the app itself cannot drop the marker, the shell adds it.

HOW A READ USES IT. The route that holds the request asks `x_posts_allowed(request)` ONCE and passes the answer down
as a plain argument (`x_posts=`). A read that is told `x_posts=False` leaves the posts out and keeps the rest: the
news store's rows of class `social` are the posts (NEWS_CLASS_OF_POSTS), so a news read names every other class
(NEWS_CLASSES_NO_POSTS) and the store sends none; a read of the posts store itself is not made at all. Never a
module-level variable and never a default taken from somewhere else: a read that is not told is a read with no phone
app behind it (a scheduled job, a test).
"""
from __future__ import annotations

from typing import Any

from api.services import client_platform

#: The app platforms that are never given a post (client_platform.PLATFORMS minus the desktop app).
PHONE_APPS = ("ios", "android")
#: The news store's class for a post from X (api/services/news/sources.py CLASS_SOCIAL): its only rows of that class.
NEWS_CLASS_OF_POSTS = "social"
#: Every class the default company feed shows, without the posts (news/sources.py DISPLAYABLE minus CLASS_SOCIAL).
#: The page's twin is NEWS_CLASSES_NO_POSTS in app/src/agent/capabilities/news.js; a test holds the two equal.
NEWS_CLASSES_NO_POSTS = ("primary", "wire", "journalism")
_PLATFORM_NAMES = client_platform.PLATFORMS + ("browser",)


def x_posts_allowed(request_or_platform: Any) -> bool:
    """False for a request from the iPhone, iPad or Android app; True for a browser and the desktop app.

    Takes the request (anything with `.headers`), or a platform name client_platform already worked out ('ios',
    'android', 'desktop', 'browser'), or a raw user agent string. Reads nothing but which app the request came from:
    no setting, no flag, no environment variable (App Store 2.3.1, see the module text). Never raises."""
    if isinstance(request_or_platform, str):
        platform = (request_or_platform if request_or_platform in _PLATFORM_NAMES
                    else client_platform.platform_of_user_agent(request_or_platform))
    else:
        platform = client_platform.platform_of(request_or_platform)
    return platform not in PHONE_APPS
