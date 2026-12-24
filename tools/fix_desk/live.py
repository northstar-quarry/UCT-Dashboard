# -*- coding: utf-8 -*-
"""Is a fix live? The proof behind "live", and the check behind "fixed".

The server cannot know what is deployed. This checkout can: it has the history, and the site says which commit
each of its two services is serving. A fix is live when every service that needs it has it.

    has it          the fix commit is in the history of what the service serves
    needs nothing   the service is behind the fix, and nothing between the two touches the files that redeploy it
    not yet         anything else

git and the site are asked through tools/live_check.py (git, is_ancestor, has_commit, touches, http_get), the
same helpers the "is everything live?" report uses. Nothing here sends the credential anywhere: the two site
questions are public pages.
"""
from __future__ import annotations

import json
import re
import time
from typing import Any, Callable, Optional

from tools import live_check
from tools.fix_desk import briefs
from tools.fix_desk.client import ref_of

HAS, NOTHING, WAITS = "has", "nothing", "waits"
#: key, the Railway service, its manifest (where its watch patterns live), and the verb that goes with the key.
SERVICES = (
    ("pages", "web-front", "front/service.json", "serve"),
    ("server", "web", "railway.web.json", "serves"),
)
NOT_ON_MASTER = "That commit is not on master yet. Record the fix after the pull request is merged."
FILES_SHOWN = 6
_SHA = re.compile(r"[0-9a-f]{7,40}")
_FULL = re.compile(r"[0-9a-f]{40}")
_STATE_WORDS = {"queued": "waiting to be picked up", "picked": "picked up", "live": "already marked live",
                "told": "already closed", "off": "taken back", "none": "not with the developers"}


class CantCheck(Exception):
    """A source did not answer, so nothing can be said. Never read as live. Exit code 2."""


def _sha(value: Any) -> Optional[str]:
    """A commit id as git may be given it: hex only, so it can never be read as an option."""
    text = value.strip().lower() if isinstance(value, str) else ""
    return text if _SHA.fullmatch(text) else None


def fetch() -> None:
    try:
        live_check.git("fetch", "--quiet", "origin")
    except live_check.SourceError:
        raise CantCheck("git fetch did not work. Try again, or pass --no-fetch when origin is already up to date"
                        ) from None


def on_master(commit: Any) -> str:
    """The full 40 character id of a commit that is on origin/master. Raises briefs.Refused otherwise."""
    sha = _sha(commit)
    if not sha or not live_check.has_commit(sha) or not live_check.is_ancestor(sha, "origin/master"):
        raise briefs.Refused(NOT_ON_MASTER)
    try:
        full = live_check.git("rev-parse", "--verify", "--quiet", sha + "^{commit}")
    except live_check.SourceError:
        raise briefs.Refused(NOT_ON_MASTER) from None
    if not _FULL.fullmatch(full):
        raise briefs.Refused(NOT_ON_MASTER)
    return full


def served(base: str, now: Optional[float] = None) -> dict:
    """What members get, as live_check's collect asks it: {"pages": sha, "server": sha}."""
    asked = (("server", f"{base}/api/health?leader=1", "the server"),
             ("pages", f"{base}/build.json?lc={int(time.time() if now is None else now)}", "the pages"))
    out = {}
    for key, url, who in asked:
        try:
            answer = json.loads(live_check.http_get(url))
        except Exception:  # noqa: BLE001  (no answer, or one that is not JSON)
            raise CantCheck(f"{who} did not answer") from None
        sha = _sha(answer.get("commit")) if isinstance(answer, dict) else None
        if not sha:
            raise CantCheck(f"{who} did not say which commit is served")
        if not live_check.has_commit(sha):
            raise CantCheck(f"this checkout does not have commit {live_check.short(sha)}, which {who} "
                            f"{'serve' if key == 'pages' else 'serves'}. Fetch and try again")
        out[key] = sha
    return out


def patterns_at(commit: str, manifest: str) -> Optional[list]:
    """A service's watch patterns as they were at the fix commit. None = no patterns: every file redeploys it."""
    try:
        build = json.loads(live_check.git("show", f"{commit}:{manifest}")).get("build") or {}
    except Exception:  # noqa: BLE001
        raise CantCheck(f"{manifest} could not be read at commit {live_check.short(commit)}") from None
    patterns = build.get("watchPatterns") if isinstance(build, dict) else None
    return [p for p in patterns if isinstance(p, str)] if isinstance(patterns, list) else None


def verdict(commit: str, serving: str, patterns: Optional[list]) -> tuple[str, list]:
    if live_check.is_ancestor(commit, serving):
        return HAS, []
    try:
        changed = [f for f in live_check.git("diff", "--name-only", serving, commit).splitlines() if f.strip()]
    except live_check.SourceError:
        raise CantCheck(f"git could not compare {live_check.short(serving)} with the fix") from None
    waits = live_check.touches(changed, patterns)
    if live_check.is_ancestor(serving, commit) and not waits:
        return NOTHING, []
    return WAITS, waits


def check(commit: str, site: dict) -> list[dict]:
    rows = []
    for key, service, manifest, verb in SERVICES:
        what, files = verdict(commit, site[key], patterns_at(commit, manifest))
        rows.append({"key": key, "service": service, "verb": verb, "serving": site[key], "verdict": what,
                     "files": files})
    return rows


def outcome(rows: list[dict]) -> str:
    """"live" when every service has the fix or needs nothing and at least one has it; "neither" when no
    service needs it (it cannot be proved here); "not yet" otherwise."""
    if any(r["verdict"] == WAITS for r in rows):
        return "not yet"
    return "live" if any(r["verdict"] == HAS for r in rows) else "neither"


def line(row: dict) -> str:
    head = f"  {row['key']:<6} {'(' + row['service'] + ')':<11} {row['verb']} {live_check.short(row['serving'])}: "
    if row["verdict"] == HAS:
        return head + "has the fix"
    if row["verdict"] == NOTHING:
        return head + "needs nothing from this fix"
    files = row["files"]
    if not files:
        return head + "not yet. What it serves is not on the fix's history"
    more = f" (and {len(files) - FILES_SHOWN} more)" if len(files) > FILES_SHOWN else ""
    return head + "not yet. Waits for " + ", ".join(files[:FILES_SHOWN]) + more


def run(client: Any, no: int, *, base: str, root: Any, by_hand: str = "", do_fetch: bool = True,
        say: Callable[[str], None] = print) -> int:
    """Prove one fix is live, mark it, and delete its private brief. 0 marked live · 1 not live (nothing was
    changed) · 2 could not be checked."""
    ref = ref_of(no)
    brief = client.brief(no)
    state = brief.get("state")
    if state != "merged":
        say(f"{ref} is {_STATE_WORDS.get(state, 'not merged')}, not merged. Nothing was changed.")
        return 1
    commit = _sha(brief.get("commit"))
    if not commit:
        raise CantCheck(f"{ref} has no fix commit recorded")
    if do_fetch:
        fetch()
    if not live_check.has_commit(commit):
        raise CantCheck(f"this checkout does not have the fix commit {live_check.short(commit)}. Fetch and try again")
    site = served(base)
    rows = check(commit, site)
    pr = brief.get("pr")
    say(f"{ref}: fix {live_check.short(commit)}" + (f" (pull request {pr})" if isinstance(pr, int) else ""))
    for row in rows:
        say(line(row))
    result = outcome(rows)
    if result == "not yet":
        say(f"{ref} is not live yet. Nothing was changed.")
        return 1
    why = (by_hand or "").strip()
    if result == "neither" and not why:
        say(f"{ref}: neither the pages nor the server needs this fix, so it cannot be proved here.")
        say(f'If it is live another way (another service, a data repair), run: live {ref} --by-hand "why".')
        say("Nothing was changed.")
        return 1
    how = "served" if result == "live" else "by_hand"
    client.live(no, site["pages"], site["server"], how, why if how == "by_hand" else "")
    # Only now, with the server's yes in hand, does the private brief go.
    then = "closes it" if brief.get("self") is True else "decides when the reporter is told"
    say(f'{ref} is marked live{" by hand" if how == "by_hand" else ""}. The owner sees "Fixed and live" and {then}.')
    if briefs.remove(root, ref):
        say(f"Removed the private brief for {ref}.")
    return 0
