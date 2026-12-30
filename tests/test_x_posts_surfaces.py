"""Posts from X (Twitter) are not shown inside the iPhone, iPad and Android apps (app/src/lib/xPosts.js).

They reach us through SocialData (api/services/socialdata.py), an independent service, not X's own API. App Store
guideline 5.2.2 lets a reviewer ask for written permission for any third-party service whose content an app shows,
so version 1.0 of the app goes to review without them (owner decision, 2026-12-29). A browser and the desktop app are
untouched. One rule decides, `showXPosts()`; this rail makes sure no file that reads posts forgets to ask it.

A source file under app/src whose CODE (comments taken out) names

  * a posts route:            /api/tweets/...  or the picture page's  /api/r/tweets
  * a posts hook:             useTweetFeed, useTickerTweets, useBatchTweetCounts, useTapeFeed
  * a feed that carries posts among other rows: /api/news-catalysts (the curated wire), /api/company-news and
    /api/research/news-desk (the store's `social` rows), the mention series' /polarity (its X posts), the Notebook's
    /api/j2/research-capture/tweets, the hook useNewsCatalysts, and the UCT Agent's gateway read of the news store
    (readData('news.company', ...)), and the member's alert feed /api/alerts?limit=... (an alert about a post)

must import app/src/lib/xPosts.js, or be listed below with its reason:

  EXEMPT      it cannot show a post inside the app, and why;
  STILL_OPEN  it STILL shows posts inside the app. Named here so the gap is on the record and cannot grow; take the
              entry out in the change that makes the file ask the rule.

An entry whose file is gone, no longer reads posts, or (STILL_OPEN) now asks the rule fails too, so neither list rots.

⛔ THE RULE IS NOT A SWITCH, AND A TEST HERE HOLDS IT TO THAT. Apple forbids an app from enabling after review what
was hidden from review (guideline 2.3.1), and a website deploy reaches the app with no review. So the rule may read
only which app the page runs in: no server setting, no feature flag, no environment variable, no account option.

The rendered behaviour (each surface in a browser and inside the app, against a fake network) is
app/src/lib/xPosts.test.jsx and app/src/lib/xPosts.surfaces.test.jsx. Stdlib only.

THE SERVER HAS THE SAME RULE for the answers a model writes (UCT Agent, AI Search): `x_posts_allowed(request)` in
api/services/x_posts.py, held by tests/test_x_posts_server.py. A page file may lean on it (see EXEMPT) only for a
read the server answers without the posts for a phone app, and that test must hold the read.
"""
from __future__ import annotations

import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
APP_SRC = REPO / "app" / "src"
RULE_MODULE = "app/src/lib/xPosts.js"
BRIDGE = "app/src/lib/nativeBridge.js"

READS = (
    ("a posts route", re.compile(r"/api/(?:r/)?tweets\b")),
    ("a posts hook", re.compile(r"\b(?:useTweetFeed|useTickerTweets|useBatchTweetCounts|useTapeFeed)\b")),
    ("a feed that carries posts", re.compile(
        r"/api/news-catalysts\b|/api/company-news\b|/api/research/news-desk\b|mention-series/\S*?/polarity\b"
        r"|/api/alerts\?limit\b|/api/j2/research-capture/tweets\b|\buseNewsCatalysts\b|readData\(\s*['\"]news\.company['\"]")),
)
RULE_IMPORT = re.compile(r"""from\s+['"](?:\.{1,2}/)+(?:lib/)?xPosts['"]""")

#: path -> why it reads posts yet cannot show one inside the app. Keep each reason true.
EXEMPT: dict[str, str] = {
    "app/src/pages/journal-2-0/lib/tweetImportHelpers.js":
        "its fetches are called only by the Import a tweet sheet, and every door to that sheet asks "
        "tweetImportEnabled() (lib/tweetImport.js), which asks the rule",
    "app/src/agent/capabilities/marketDataFacts.js":
        "its gateway news read (answerNewsServed) is called only by agent/capabilities/news.js, which asks the rule "
        "first and never takes the gateway inside the phone apps",
    "app/src/agent/capabilities/catalysts.js":
        "its gateway news read (readData('news.company'): up to three stored headlines for a stock that is not on "
        "the catalyst board) is answered by the SERVER without the X rows when the request comes from a phone app "
        "(api/services/x_posts.py at /api/agent/data), so the app still gets the headlines from news outlets and "
        "filings; tests/test_x_posts_server.py holds that read, and test_the_server_holds_the_gateway_news_read "
        "below fails if it stops",
    "app/src/pages/journal-2-0/components/notebook/NoticesBox.jsx":
        "it lists only the four note notices (lib/notices.js matches their types), never an alert about a post",
    **{path: "every row it lists, counts or pops goes through isMutedRow (alerts2/inboxKinds.js), which asks the rule"
       for path in ("app/src/components/AlertBell.jsx", "app/src/alerts2/WorkspaceBell.jsx",
                    "app/src/alerts2/AlertPopHost.jsx")},
}

#: path -> the surface that STILL shows posts from X inside the app, and why it was left. Not a permission.
#: Empty since the server rule closed the last one (the UCT Agent's gateway news read, 2026-12-30).
STILL_OPEN: dict[str, str] = {}

_SUFFIXES = {".js", ".jsx", ".ts", ".tsx"}
_NOT_SOURCE = {"__tests__", "__fixtures__", "fixtures", "test", "testing"}


def code_only(text: str) -> str:
    """`text` with its comments taken out: // to the end of the line, /* ... */ and JSX's {/* ... */}.

    A string is kept whole, so the // of an address and the /* of a glob pattern are not read as comments (a regex
    that did so would drop real code after them, and a dropped reader is the one mistake this rail must not make).
    A quoted string ends at its line's end at the latest; a template may run on."""
    out: list[str] = []
    i, n = 0, len(text)
    quote = ""
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if quote:
            out.append(ch)
            if ch == "\\" and nxt and nxt != "\n":
                out.append(nxt)
                i += 2
                continue
            if ch == quote or (ch == "\n" and quote != "`"):
                quote = ""
            i += 1
        elif ch in "'\"`":
            quote = ch
            out.append(ch)
            i += 1
        elif ch == "/" and nxt == "/":
            end = text.find("\n", i)
            i = n if end == -1 else end
        elif ch == "/" and nxt == "*":
            end = text.find("*/", i + 2)
            i = n if end == -1 else end + 2
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def what_it_reads(text: str) -> list[str]:
    """The kinds of post reads in a file's code, by name (empty: it reads none)."""
    code = code_only(text)
    return [name for name, pattern in READS if pattern.search(code)]


def asks_the_rule(text: str) -> bool:
    return bool(RULE_IMPORT.search(code_only(text)))


def source_files(root: Path = APP_SRC) -> dict[str, str]:
    out = {}
    for p in root.rglob("*"):
        if p.suffix not in _SUFFIXES or ".test." in p.name or _NOT_SOURCE & set(p.relative_to(root).parts):
            continue
        out[p.relative_to(REPO).as_posix()] = p.read_text(encoding="utf-8", errors="replace")
    return out


def offenders(files: dict[str, str], exempt=EXEMPT, still_open=STILL_OPEN) -> list[str]:
    """Each file that reads posts without asking the rule, as `path: what it reads`."""
    return sorted(
        f"{path}: reads {' and '.join(what_it_reads(text))} without importing lib/xPosts"
        for path, text in files.items()
        if path not in exempt and path not in still_open and what_it_reads(text) and not asks_the_rule(text))


def stale_entries(files: dict[str, str], exempt=EXEMPT, still_open=STILL_OPEN) -> list[str]:
    errors = []
    for name, listed in (("EXEMPT", exempt), ("STILL_OPEN", still_open)):
        for path in sorted(listed):
            if path not in files:
                errors.append(f"{path}: in {name} but not in app/src any more: drop the entry")
            elif not what_it_reads(files[path]):
                errors.append(f"{path}: in {name} but it reads no posts any more: drop the entry")
            elif name == "STILL_OPEN" and asks_the_rule(files[path]):
                errors.append(f"{path}: in STILL_OPEN but it asks the rule now: drop the entry")
    for path in sorted(set(exempt) & set(still_open)):
        errors.append(f"{path}: in both lists")
    return errors


_FILES: dict[str, str] | None = None


def _files() -> dict[str, str]:
    global _FILES
    if _FILES is None:
        _FILES = source_files()
    return _FILES


# --- the rails ---

def test_every_file_that_reads_posts_asks_the_rule():
    assert offenders(_files()) == []


def test_no_listed_file_outlives_its_reason():
    assert stale_entries(_files()) == []
    for listed in (EXEMPT, STILL_OPEN):
        assert all(len(why.strip()) >= 20 for why in listed.values()), "say why, in words"


def test_the_scan_is_not_vacuous():
    files = _files()
    assert len(files) > 1000, "the scan did not walk app/src"
    readers = {p for p, t in files.items() if what_it_reads(t)}
    asking = {p for p, t in files.items() if asks_the_rule(t)}
    assert len(readers) >= 20, sorted(readers)
    assert len(asking) >= 22, sorted(asking)
    # each kind of read is found in the real tree, in the file known to make it
    assert what_it_reads(files["app/src/hooks/useTweetFeed.js"])[0] == "a posts route"
    assert "a posts hook" in what_it_reads(files["app/src/components/MoversSidebar.jsx"])
    assert what_it_reads(files["app/src/pages/research/depth/SocialPolarity.jsx"]) == ["a feed that carries posts"]


def test_the_surfaces_known_to_draw_posts_all_ask_the_rule():
    """By name, so a file that stops importing the rule fails here even if it also stops matching a pattern."""
    files = _files()
    for path in (
        "app/src/hooks/useTweetFeed.js", "app/src/hooks/useTickerTweets.js", "app/src/hooks/useBatchTweetCounts.js",
        "app/src/hooks/useTapeFeed.js", "app/src/components/MoversSidebar.jsx",
        "app/src/components/mobile/TickerHubSheet.jsx", "app/src/components/tiles/TapeFeed.jsx",
        "app/src/pages/MorningWire.jsx", "app/src/pages/desk/Desk.jsx", "app/src/pages/desk/PostsSection.jsx",
        "app/src/pages/terminal/functions.js", "app/src/pages/terminal/panels/TwtPanel.jsx",
        "app/src/pages/TweetsRender.jsx", "app/src/pages/journal-2-0/lib/tweetImport.js",
        "app/src/pages/research/depth/SocialPolarity.jsx", "app/src/pages/research/depth/NewsDeskPanel.jsx",
        "app/src/components/research/sections/CatalystsSection.jsx",
        "app/src/components/provenance/AbsenceReceipt.jsx",
        # the company news list, the News & Catalysts widget and its capture, and the UCT Agent's news answer
        "app/src/pages/charts/widgets/DockNews.jsx", "app/src/pages/charts/widgets/dockPrefetch.js",
        "app/src/pages/charts/widgets/NewsWidget.jsx", "app/src/hooks/useNewsCatalysts.js",
        "app/src/pages/charts/widgets/captures/newsCapture.js", "app/src/agent/capabilities/news.js",
        # the alert feed, where an alert can be about a post
        "app/src/alerts2/inboxKinds.js", "app/src/pages/today/Today.jsx",
    ):
        assert path in files, path
        assert asks_the_rule(files[path]), f"{path} no longer imports lib/xPosts"


def test_the_server_holds_the_gateway_news_read():
    """EXEMPT lets agent/capabilities/catalysts.js read the gateway's news because the SERVER leaves the posts out
    for a phone app. That reason is only true while the route asks the server rule and the kind obeys it: checked
    here on the source, by name, so the page entry cannot outlive the server's half (the behaviour itself is
    tests/test_x_posts_server.py)."""
    route = (REPO / "api" / "routers" / "uct_agent.py").read_text(encoding="utf-8")
    assert re.search(r"def agent_data\(.*\brequest: Request\b", route), "the route no longer holds the request"
    assert "x_posts=x_posts.x_posts_allowed(request)" in route, "/api/agent/data no longer asks the server rule"
    gateway = (REPO / "api" / "services" / "uct_agent" / "marketdata" / "gateway.py").read_text(encoding="utf-8")
    assert re.search(r'X_POSTS_CTX_KINDS = \([^)]*"news\.company"', gateway), "news.company is no longer told"
    kind = (REPO / "api" / "services" / "uct_agent" / "marketdata" / "news_company.py").read_text(encoding="utf-8")
    assert "source_classes=x_posts.NEWS_CLASSES_NO_POSTS" in kind, "the news kind no longer leaves the posts out"
    assert (REPO / "tests" / "test_x_posts_server.py").exists()


# --- the rule is a plain rule in code, never a switch (App Store 2.3.1) ---

_RULE_BODY = re.compile(r"export function showXPosts\(\)\s*\{(?P<body>[^{}]*)\}")


def rule_errors(bridge_text: str, module_text: str) -> list[str]:
    """Why the rule is no longer the plain rule (empty: it is)."""
    errors = []
    found = _RULE_BODY.search(code_only(bridge_text))
    if not found:
        errors.append(f"{BRIDGE}: `export function showXPosts()` with no argument was not found")
    elif " ".join(found["body"].split()) != "return !isMobileApp()":
        errors.append(
            f"{BRIDGE}: showXPosts() must be exactly `return !isMobileApp()`. It may read only which app the page "
            "runs in: a setting, a flag or any other switch could turn the posts on inside the app with no review "
            "(App Store 2.3.1)")
    if " ".join(code_only(module_text).split()) != "export { showXPosts } from './nativeBridge'":
        errors.append(f"{RULE_MODULE}: must be the one re-export of the bridge rule and nothing else")
    return errors


def test_the_rule_reads_nothing_but_which_app_it_runs_in():
    assert rule_errors((REPO / BRIDGE).read_text(encoding="utf-8"),
                       (REPO / RULE_MODULE).read_text(encoding="utf-8")) == []


def test_the_rule_rail_refuses_a_switch():
    bridge = (REPO / BRIDGE).read_text(encoding="utf-8")
    module = (REPO / RULE_MODULE).read_text(encoding="utf-8")
    plain = "return !isMobileApp()"
    assert bridge.count(plain) >= 2, "showUnfinished and showXPosts both read this way"
    head, _, tail = bridge.rpartition(plain)
    for switched in ("return !isMobileApp() || window.__UCT_FLAGS__?.xPosts === true",
                     "return !isMobileApp() || import.meta.env.VITE_X_POSTS_IN_APP === '1'",
                     "return !isMobileApp() || getMobileBridge()?.capabilities.includes('x-posts')"):
        assert any("switch" in e for e in rule_errors(head + switched + tail, module)), switched
    assert rule_errors(bridge.replace("export function showXPosts()", "export function showXPosts(force)"), module)
    assert rule_errors(bridge, module + "\nexport const X_POSTS_ON = window.__X === 1\n")
    assert rule_errors(bridge, module) == []


# --- the rail against planted defects ---

IMPORT = "import { showXPosts } from '../lib/xPosts'\n"


def test_rail_refuses_a_new_reader_that_ignores_the_rule():
    for planted, kind in (
        ("const r = await fetch('/api/tweets/feed?hours=12')", "a posts route"),
        ("fetch(`/api/tweets/ticker/${sym}?hours=24`)", "a posts route"),
        ("fetch(`/api/r/tweets?token=${t}`)", "a posts route"),
        ("import useTweetFeed from '../hooks/useTweetFeed'", "a posts hook"),
        ("const { data } = useTickerTweets(sym)", "a posts hook"),
        ("useBatchTweetCounts(tickers)", "a posts hook"),
        ("const tape = useTapeFeed()", "a posts hook"),
        ("useSWR(`/api/news-catalysts/${sym}`)", "a feed that carries posts"),
        ("fetch(`/api/company-news/${sym}?limit=20`)", "a feed that carries posts"),
        ("useSWR(`/api/research/news-desk/${sym}`)", "a feed that carries posts"),
        ("const u = `/api/research/mention-series/${encodeURIComponent(s)}/polarity`", "a feed that carries posts"),
        ("call('/api/j2/research-capture/tweets/recent')", "a feed that carries posts"),
        ("useSWR(['/api/alerts?limit=20', userId])", "a feed that carries posts"),
        ("const { events } = useNewsCatalysts(sym)", "a feed that carries posts"),
        ("const env = await readData('news.company', { symbol: sym, limit: 3 }, { purpose: 'answer', turnId })",
         "a feed that carries posts"),
    ):
        assert offenders({"app/src/pages/New.jsx": planted}) == [
            f"app/src/pages/New.jsx: reads {kind} without importing lib/xPosts"], planted


def test_rail_accepts_a_reader_that_imports_the_rule():
    for path, line in (("app/src/pages/New.jsx", "import { showXPosts } from '../lib/xPosts'"),
                       ("app/src/lib/new.js", "import { showXPosts } from './xPosts'"),
                       ("app/src/pages/a/b/New.jsx", 'import { showXPosts } from "../../../lib/xPosts"')):
        assert offenders({path: line + "\nconst { data } = useTweetFeed()"}) == [], path


def test_rail_does_not_take_a_comment_for_an_import_or_for_a_read():
    # a commented-out import is not asking the rule
    assert offenders({"app/src/pages/New.jsx": "// " + IMPORT + "useTweetFeed()"}) != []
    assert offenders({"app/src/pages/New.jsx": "/* " + IMPORT + " */\nuseTweetFeed()"}) != []
    # and a file that only TALKS about posts is not a reader
    for prose in ("// useTweetFeed wraps useMobileSWR", "/* reads /api/tweets/feed */",
                  "/**\n * the same read as /api/company-news/{sym}\n */", "<div>{/* TapeFeed: see useTweetFeed */}</div>",
                  "const x = 1 // was useTickerTweets(sym)"):
        assert what_it_reads(prose) == [], prose


def test_the_comment_stripper_keeps_real_code():
    # the // of an address and the /* of a glob are inside strings: the code after them is still read
    assert what_it_reads("const a = 'https://x.com/a'; useTweetFeed()") == ["a posts hook"]
    assert what_it_reads("const g = import.meta.glob('../pages/**/*.jsx')\nuseTapeFeed() /* note */") == ["a posts hook"]
    assert what_it_reads('const s = "/* not a comment"\nfetch("/api/tweets/feed")') == ["a posts route"]
    assert what_it_reads("const t = `// not a comment ${a}`\nuseTickerTweets(s)") == ["a posts hook"]
    assert what_it_reads("<p>Why it's moving</p>\n{useTweetFeed()}") == ["a posts hook"]
    assert code_only("a // b\nc /* d\n e */ f") == "a \nc  f"


def test_rail_sees_a_real_file_that_loses_its_import():
    """The control on the real tree: take the import out of files that have it and each is named."""
    files = _files()
    for path in ("app/src/hooks/useTweetFeed.js", "app/src/components/MoversSidebar.jsx",
                 "app/src/pages/research/depth/NewsDeskPanel.jsx"):
        text = files[path]
        assert asks_the_rule(text), path
        broken = RULE_IMPORT.sub("from './somewhereElse'", text)
        assert broken != text
        named = offenders({**files, path: broken})
        assert len(named) == 1 and named[0].startswith(path + ": reads "), named


def test_rail_flags_stale_entries():
    files = {"app/src/a.js": "useTweetFeed()", "app/src/b.js": "nothing here",
             "app/src/c.js": IMPORT + "useTweetFeed()"}
    assert stale_entries(files, exempt={"app/src/b.js": "r", "app/src/gone.js": "r"}, still_open={}) == [
        "app/src/b.js: in EXEMPT but it reads no posts any more: drop the entry",
        "app/src/gone.js: in EXEMPT but not in app/src any more: drop the entry"]
    assert stale_entries(files, exempt={}, still_open={"app/src/c.js": "r"}) == [
        "app/src/c.js: in STILL_OPEN but it asks the rule now: drop the entry"]
    assert stale_entries(files, exempt={"app/src/a.js": "r"}, still_open={"app/src/a.js": "r"}) == [
        "app/src/a.js: in both lists"]
    assert stale_entries(files, exempt={"app/src/a.js": "r"}, still_open={}) == []
