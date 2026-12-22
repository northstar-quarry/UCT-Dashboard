"""The one reader of the frontend build manifest (`<dist>/.vite/manifest.json`).

Two answers come out of that file and both are sent to browsers:

* the build's identity: the entry chunk's path, `assets/index-<hash>.js`, which the
  page compares with its own entry `<script>` to notice a newer frontend;
* the `Link` preload header for the app shell (Cloudflare turns it into Early Hints).

They live here, away from `api/main.py`, so that a process which serves the built
frontend without running the API can send exactly the same answers. Keep this module
free of every import except `json` and `os`: importing the API costs seconds and starts
schedulers. `tests/test_build_manifest.py` pins that.

Nothing here raises. A missing, unreadable or malformed manifest is an empty answer,
because both callers sit on paths that must not fail (a health check, a page load).
"""
from __future__ import annotations

import json
import os


def _manifest(dist: str):
    """The parsed manifest, or None when it cannot be read."""
    try:
        with open(os.path.join(dist, ".vite", "manifest.json"), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _entry_row(manifest):
    """The `index.html` row when it is the build's entry with a usable file, else None."""
    if not isinstance(manifest, dict):
        return None
    row = manifest.get("index.html")
    if isinstance(row, dict) and row.get("isEntry") and isinstance(row.get("file"), str):
        return row
    return None


def entry_build_id(dist: str) -> str:
    """The entry chunk's path with no leading slash (`assets/index-abc123.js`), or ""."""
    try:
        row = _entry_row(_manifest(dist))
        return row["file"].lstrip("/") if row else ""
    except Exception:
        return ""


#: The build's own time, written by the frontend build itself (app/vite.config.js `uctBuiltAt`, the same string the
#: bundle carries as `__UCT_BUILT_AT__`). An open page applies a different build by itself (app/src/lib/quietReload.js)
#: only when this is LATER than its own: two processes on different builds can then never bounce a page between them.
BUILT_AT_FILE = os.path.join(".vite", "uct-built-at.json")


def built_at(dist: str) -> str:
    """The build's ISO-8601 UTC time (`2026-12-09T22:04:05.123Z`), or "" when it cannot be read."""
    try:
        with open(os.path.join(dist, BUILT_AT_FILE), encoding="utf-8") as f:
            v = json.load(f).get("built_at")
        if isinstance(v, str) and len(v) >= 20 and v[4] == "-" and v[10] == "T" and v.endswith("Z"):
            return v
    except Exception:
        pass
    return ""


#: ⭐ THE BUILD THE ASKER WAS SERVED, NOT THE BUILD `web` WAS MADE WITH (Lane V, 2026-12-22). Members are served the
#: frontend by web-front, which redeploys only when its own watch paths change; `web` redeploys on its own. So `web`'s
#: `/api/health` `build_id` named a bundle no page loads (measured: health `assets/index-Dnt6v8Hy.js` -> 404, while
#: the page, its preload header and /build.json named `assets/index-DajDDEdh.js` -> 200), and `app/src/lib/buildVersion.js`
#: falls back to that field whenever /build.json fails. web-front therefore stamps the build IT serves on every
#: `/api/health` request it passes to `web` (and drops any copy a client sent, on every path); `web` answers with the
#: stamped values when they are well formed and with its own build otherwise (asked directly, `web` serves its own).
FRONT_BUILD_HEADER = "x-uct-front-build"
FRONT_BUILT_AT_HEADER = "x-uct-front-built-at"
FRONT_STAMP_HEADERS = (FRONT_BUILD_HEADER, FRONT_BUILT_AT_HEADER)
#: The paths web-front stamps (matched exactly, no query string).
STAMPED_PATHS = ("/api/health",)

_ID_CHARS = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")
_AT_CHARS = frozenset("0123456789-:.TZ")


def valid_build_id(value) -> bool:
    """An entry path as `entry_build_id` writes it: `assets/<name>.js`, one segment, plain characters."""
    if not isinstance(value, str) or not (len("assets/x.js") <= len(value) <= 200):
        return False
    rest = value[len("assets/"):]
    return value.startswith("assets/") and value.endswith(".js") and ".." not in rest and set(rest) <= _ID_CHARS


def valid_built_at(value) -> bool:
    """A build time as `built_at` returns it (`2026-12-09T22:04:05.123Z`)."""
    return (isinstance(value, str) and 20 <= len(value) <= 40 and value[4] == "-" and value[10] == "T"
            and value.endswith("Z") and set(value) <= _AT_CHARS)


def front_stamp(dist: str) -> list:
    """The request headers web-front adds to a STAMPED_PATHS request: [(name, value)] as latin-1 bytes; [] when its
    build cannot be read (then `web` answers with its own)."""
    try:
        build, at = entry_build_id(dist), built_at(dist)
        if not valid_build_id(build):
            return []
        out = [(FRONT_BUILD_HEADER.encode("latin-1"), build.encode("latin-1"))]
        if valid_built_at(at):
            out.append((FRONT_BUILT_AT_HEADER.encode("latin-1"), at.encode("latin-1")))
        return out
    except Exception:
        return []


def served_build(header, own_build_id: str, own_built_at: str) -> tuple:
    """(build_id, built_at) for `/api/health`: the front door's stamp when it is well formed, else this process's own.
    `header(name)` reads one request header (None when absent). A stamped build with a malformed time answers "" for
    the time, never this process's: the two always describe ONE build."""
    try:
        build = header(FRONT_BUILD_HEADER)
        if valid_build_id(build):
            at = header(FRONT_BUILT_AT_HEADER)
            return build, (at if valid_built_at(at) else "")
    except Exception:
        pass
    return own_build_id, own_built_at


def early_hint_link(dist: str) -> str:
    """The `Link` header for the app shell: entry script, its static imports, then its CSS.

    Every hint carries `crossorigin` because index.html loads each of these files with
    `crossorigin`; a hint whose mode differs is fetched twice. Returns "" on any failure.
    """
    try:
        manifest = _manifest(dist)
        entry = _entry_row(manifest)
        if not entry:
            return ""
        scripts = [entry["file"]] + [
            manifest[k]["file"] for k in entry.get("imports", [])
            if isinstance(manifest.get(k), dict) and isinstance(manifest[k].get("file"), str)
        ]
        styles = [c for c in entry.get("css", []) if isinstance(c, str)]
        parts = [f"</{f.lstrip('/')}>; rel=preload; as=script; crossorigin" for f in scripts]
        parts += [f"</{c.lstrip('/')}>; rel=preload; as=style; crossorigin" for c in styles]
        return ", ".join(parts)
    except Exception:
        return ""


def build_info(dist: str, commit: str | None) -> dict:
    """The body of `/build.json`: `{"build_id": ..., "commit": ..., "built_at": ...}`, all always strings."""
    return {
        "build_id": entry_build_id(dist),
        "commit": commit if isinstance(commit, str) else "",
        "built_at": built_at(dist),
    }
