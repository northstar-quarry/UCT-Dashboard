"""The served <head> of the public legal pages: /help, /privacy, /terms and /delete-account.

WHY. The app shell (`app/dist/index.html`) carries ONE title and description for every
path. While the site is pre-launch (`VITE_COMING_SOON=1`), the build rewrites them to
"UCT Intelligence: Coming soon" (app/vite.config.js `comingSoonMeta`), so a crawler or
link preview that reads the served HTML without running JS saw "Coming soon" for the
App Store Support URL (/help), the Privacy Policy URL (/privacy), the Terms (/terms) and
Google Play's Data deletion URL (/delete-account), even though the page itself renders the real text once the script runs. App Store review
and search engines both open those URLs signed out.

WHAT. For exactly these paths the shell is served with the page's own title, description,
canonical URL and Open Graph / Twitter title, description and URL. Every other path is
served byte-for-byte as before (the caller sends the file untouched). Pre-launch gating
of every other route is unchanged: it lives in the client (`PreLaunchGate`, App.jsx).

ONE implementation for both servers: `api.main.spa_index_response` (web) and
`api.front_app` (the front door) call `shell_response`; rails in
tests/test_public_page_head.py.
"""
from __future__ import annotations

import html as _html
import os
import re
import threading

SITE = "https://uctintelligence.com"

#: path -> (title, description). The ONLY paths whose shell head is rewritten.
PUBLIC_PAGE_HEADS: dict[str, tuple[str, str]] = {
    "/help": (
        "Help and support | UCT Intelligence",
        "Contact UCT Intelligence (patrick@uctintelligence.com), delete your account, report content, "
        "and find the Terms of Service and Privacy Policy.",
    ),
    "/privacy": (
        "Privacy Policy | UCT Intelligence",
        "What UCT Intelligence collects, why, who it is shared with, how long it is kept, "
        "and how to delete your account. Operated by Uncharted Territory LLC.",
    ),
    "/terms": (
        "Terms of Service | UCT Intelligence",
        "The terms for using UCT Intelligence, a market research and education service "
        "operated by Uncharted Territory LLC.",
    ),
    "/delete-account": (
        "Delete your account | UCT Intelligence",
        "How to delete your UCT Intelligence account and data, in the app, on the web or by email: "
        "the steps, what is deleted, what is kept and for how long. Operated by Uncharted Territory LLC.",
    ),
}


def page_path(full_path: str) -> str | None:
    """The PUBLIC_PAGE_HEADS key this request path names, or None. Exact page, one optional
    trailing slash; never a prefix (/helpers, /privacy/x stay the plain shell)."""
    path = "/" + (full_path or "").strip("/")
    return path if path in PUBLIC_PAGE_HEADS else None


def _attr(value: str) -> str:
    return _html.escape(value, quote=True)


def _set_meta(doc: str, key_attr: str, key: str, value: str) -> str:
    pattern = re.compile(r'(<meta\s+' + key_attr + r'="' + re.escape(key) + r'"\s+content=")[^"]*(")')
    return pattern.sub(lambda m: m.group(1) + _attr(value) + m.group(2), doc, count=1)


def rewrite_head(doc: str, path: str) -> str:
    """`doc` (the shell's HTML) with `path`'s title, description, canonical and social tags."""
    title, desc = PUBLIC_PAGE_HEADS[path]
    url = SITE + path
    doc = re.sub(r"<title>[\s\S]*?</title>", lambda _m: f"<title>{_html.escape(title)}</title>", doc, count=1)
    doc = _set_meta(doc, "name", "description", desc)
    doc = _set_meta(doc, "property", "og:title", title)
    doc = _set_meta(doc, "property", "og:description", desc)
    doc = _set_meta(doc, "property", "og:url", url)
    doc = _set_meta(doc, "name", "twitter:title", title)
    doc = _set_meta(doc, "name", "twitter:description", desc)
    doc = re.sub(r'(<link\s+rel="canonical"\s+href=")[^"]*(")',
                 lambda m: m.group(1) + _attr(url) + m.group(2), doc, count=1)
    return doc


_CACHE: dict[tuple, bytes] = {}
_LOCK = threading.Lock()


def page_bytes(index_path: str, path: str) -> bytes:
    """The rewritten shell for `path`, cached per (file, mtime, size) so a new build is read once."""
    st = os.stat(index_path)
    key = (index_path, st.st_mtime_ns, st.st_size, path)
    with _LOCK:
        hit = _CACHE.get(key)
    if hit is not None:
        return hit
    with open(index_path, encoding="utf-8") as fh:
        out = rewrite_head(fh.read(), path).encode("utf-8")
    with _LOCK:
        if len(_CACHE) > 32:
            _CACHE.clear()
        _CACHE[key] = out
    return out


def shell_response(index_path: str, full_path: str, headers: dict):
    """The app shell's response: the file untouched, or for a public legal page the same
    file with that page's head. Same headers either way."""
    from fastapi.responses import FileResponse, Response

    path = page_path(full_path)
    if path is None:
        return FileResponse(index_path, headers=headers)
    return Response(page_bytes(index_path, path), media_type="text/html; charset=utf-8", headers=headers)
