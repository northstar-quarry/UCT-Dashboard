"""/help, /privacy, /terms and /delete-account are public while the site is pre-launch (App Store and Google Play
review open them signed out; /delete-account is Play Console's Data deletion URL).

The client half: the three routes are bare elements in App.jsx, outside <PreLaunchGate/>, <AuthGuard/> and
<NoSaleInApp/>, so a signed-out browser renders the real text with VITE_COMING_SOON=1.
The server half (api/services/public_page_head.py): the SERVED html of those three paths carries the page's
own title and description, never the build's "Coming soon" ones; every other path is the shell untouched.
Crawler half: sitemap lists them, robots.txt does not disallow them.

Mutation proof (run before calling these done):
    1. page_path returns None always             -> test_the_three_pages_are_served_with_their_own_head RED
    2. page_path matches by prefix               -> test_only_the_exact_pages_are_rewritten RED
    3. rewrite_head drops the description swap   -> test_every_head_tag_names_the_page RED
    4. cache key without mtime                   -> test_a_new_build_is_read_again RED
    5. wrap /help in <PreLaunchGate> in App.jsx  -> test_the_routes_are_bare_in_app_jsx RED
"""
from __future__ import annotations

import os
import re
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import public_page_head as pph

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "app" / "index.html"
COMING_SOON_TITLE = "UCT Intelligence: Coming soon"
COMING_SOON_DESC = "The Trading Brain you need as a companion. Join the launch list."
PAGES = ("/help", "/privacy", "/terms", "/delete-account")


def _coming_soon_shell() -> str:
    """app/index.html as the pre-launch build serves it (vite.config.js comingSoonMeta, title + descriptions)."""
    doc = INDEX.read_text(encoding="utf-8")
    doc = re.sub(r"<title>[\s\S]*?</title>", f"<title>{COMING_SOON_TITLE}</title>", doc, count=1)
    for key in ('name="description"', 'property="og:description"', 'name="twitter:description"'):
        doc = re.sub(r'(<meta\s+' + key + r'\s+content=")[^"]*(")', r"\g<1>" + COMING_SOON_DESC + r"\g<2>", doc, count=1)
    for key in ('property="og:title"', 'name="twitter:title"'):
        doc = re.sub(r'(<meta\s+' + key + r'\s+content=")[^"]*(")', r"\g<1>" + COMING_SOON_TITLE + r"\g<2>", doc, count=1)
    assert doc.count(COMING_SOON_TITLE) == 3 and doc.count(COMING_SOON_DESC) == 3, "fixture no longer emulates the build"
    return doc


def _head(doc: str) -> dict:
    def meta(attr, key):
        m = re.findall(r'<meta\s+' + attr + r'="' + re.escape(key) + r'"\s+content="([^"]*)"', doc)
        assert len(m) == 1, (key, m)
        return m[0]
    return {
        "title": re.findall(r"<title>([\s\S]*?)</title>", doc),
        "description": meta("name", "description"),
        "og:title": meta("property", "og:title"),
        "og:description": meta("property", "og:description"),
        "og:url": meta("property", "og:url"),
        "twitter:title": meta("name", "twitter:title"),
        "twitter:description": meta("name", "twitter:description"),
        "canonical": re.findall(r'<link\s+rel="canonical"\s+href="([^"]*)"', doc),
    }


@pytest.mark.parametrize("path", PAGES)
def test_every_head_tag_names_the_page(path):
    title, desc = pph.PUBLIC_PAGE_HEADS[path]
    got = _head(pph.rewrite_head(_coming_soon_shell(), path))
    assert got == {
        "title": [title], "description": desc, "og:title": title, "og:description": desc,
        "og:url": "https://uctintelligence.com" + path, "twitter:title": title, "twitter:description": desc,
        "canonical": ["https://uctintelligence.com" + path],
    }
    assert "Coming soon" not in title and "launch list" not in desc


def test_the_head_text_is_escaped(monkeypatch):
    monkeypatch.setitem(pph.PUBLIC_PAGE_HEADS, "/help", ('A "b" <c>', 'd "e" & <f>'))
    out = pph.rewrite_head('<title>x</title><meta name="description" content="y" />', "/help")
    assert out == '<title>A &quot;b&quot; &lt;c&gt;</title><meta name="description" content="d &quot;e&quot; &amp; &lt;f&gt;" />'


@pytest.fixture
def spa(tmp_path, monkeypatch):
    import api.main as main
    (tmp_path / "index.html").write_text(_coming_soon_shell(), encoding="utf-8")
    monkeypatch.setattr(main, "DIST", str(tmp_path))
    fa = FastAPI()
    fa.api_route("/{full_path:path}", methods=["GET", "HEAD"])(main.spa_index_response)
    return TestClient(fa), tmp_path


@pytest.mark.parametrize("path", PAGES + ("/help/", "/privacy/", "/terms/", "/delete-account/"))
def test_the_three_pages_are_served_with_their_own_head(spa, path):
    client, _ = spa
    r = client.get(path)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/html")
    assert r.headers["cache-control"] == "no-cache, no-store, must-revalidate"
    head = _head(r.text)
    want_title = pph.PUBLIC_PAGE_HEADS[path.rstrip("/")][0]
    assert head["title"] == [want_title]
    assert COMING_SOON_TITLE not in r.text and COMING_SOON_DESC not in r.text
    # the rest of the shell is the shell: the app still boots
    assert '<div id="root">' in r.text
    assert client.head(path).status_code == 200


@pytest.mark.parametrize("path", ["/", "/charts", "/pricing", "/helpers", "/help/x", "/privacy-x", "/termsx",
                                  "/support", "/live-help", "/account/delete", "/delete-account/x",
                                  "/delete-accounts", "/api/auth/delete-account"])
def test_only_the_exact_pages_are_rewritten(spa, path):
    client, dist = spa
    r = client.get(path)
    assert r.status_code == 200
    assert r.content == (dist / "index.html").read_bytes(), f"{path}: the shell was changed"


def test_a_new_build_is_read_again(spa):
    client, dist = spa
    assert "Help and support" in client.get("/help").text
    doc = (dist / "index.html").read_text(encoding="utf-8").replace('<div id="root">', '<div id="root" data-build="2">')
    (dist / "index.html").write_text(doc, encoding="utf-8")
    st = os.stat(dist / "index.html")
    os.utime(dist / "index.html", ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
    assert 'data-build="2"' in client.get("/help").text


def test_the_routes_are_bare_in_app_jsx():
    src = (ROOT / "app" / "src" / "App.jsx").read_text(encoding="utf-8")
    for path, comp in (("/help", "Help"), ("/privacy", "Privacy"), ("/terms", "Terms"),
                       ("/delete-account", "DeleteAccountInfo")):
        lines = [ln.strip() for ln in src.splitlines() if f'<Route path="{path}" ' in ln]
        assert lines == [f'<Route path="{path}" element={{<{comp} />}} />'], (
            f"{path} must stay a bare public route (no PreLaunchGate/AuthGuard/NoSaleInApp): {lines}")


def test_sitemap_lists_them_and_robots_allows_them():
    sitemap = (ROOT / "app" / "public" / "sitemap.xml").read_text(encoding="utf-8")
    robots = (ROOT / "app" / "public" / "robots.txt").read_text(encoding="utf-8")
    disallowed = [ln.split(":", 1)[1].strip() for ln in robots.splitlines() if ln.lower().startswith("disallow:")]
    for path in PAGES:
        assert f"<loc>https://uctintelligence.com{path}</loc>" in sitemap, path
        assert not any(d and (path == d or path.startswith(d.rstrip("/") + "/") or d == "/") for d in disallowed), path
