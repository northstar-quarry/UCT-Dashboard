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

The site answers for TWO services, the pages and the web server. A fix can also change files that another
service deploys (flow-worker, bars-api, the stream edge, the worker and so on), and nothing here can ask those
what they run. So "served" is accepted as proof only when every file the fix changed is on the pages' or the web
server's deploy list and on no other service's, or is a test or a doc (elsewhere()). Anything else is named,
the tool exits 2, and the session checks that service and says why with --by-hand. The deploy lists are read
from the repository at the fix commit: each service's manifest (build.watchPatterns), and for flow-worker the
header of its entry file, the list tools/flow_worker_watch_coverage.py reads. A list that cannot be read is a
refusal, never a guess.
"""
from __future__ import annotations

import json
import re
import time
from typing import Any, Callable, Optional

from tools import flow_worker_watch_coverage, live_check
from tools.fix_desk import briefs, news
from tools.fix_desk.client import DeskError, ref_of

HAS, NOTHING, WAITS = "has", "nothing", "waits"
#: key, the Railway service, its manifest (where its watch patterns live), and the verb that goes with the key.
SERVICES = (
    ("pages", "web-front", "front/service.json", "serve"),
    ("server", "web", "railway.web.json", "serves"),
)
#: The other services whose manifest records a deploy list (build.watchPatterns): (service, manifest).
LISTED = (
    ("bars-api", "railway.bars.json"),
    ("edge", "railway.edge.json"),
    ("stream-ingest", "railway.ingest.json"),
    ("pine-runtime", "services/pine_runtime/railway.json"),
    ("trade-exchange-news-receiver", "services/trade_exchange_news_receiver/railway.json"),
)
#: flow-worker deploys by hand; its list is the header of its entry file.
FLOW_WORKER = "flow-worker"
#: Services whose manifest records no list (they deploy by hand, or are built from their own folder). The
#: repository says nothing about which shared files they run, so only their own files count as theirs.
UNLISTED = (
    ("worker", ("api/worker_main.py", "railway.json")),
    ("econ-ingest", ("api/econ_main.py", "railway.econ.json")),
    ("chart-renderer", ("services/chart_renderer/**",)),
    ("trade-exchange-news-staging-web", ("services/trade_exchange_news_staging_web/**",)),
)
#: Files that deploy nowhere: tests and docs.
NOWHERE = ("tests/**", "docs/**", ".github/**", "**/*.md")
NO_LIST = ""                # the "service" of a file that is on nobody's list and is not a test or a doc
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


def changed_by(commit: str) -> list[str]:
    """Every file the fix commit changed, against its first parent (a squash merge and a merge commit both read
    right that way)."""
    try:
        listed = live_check.git("diff", "--name-only", commit + "^1", commit)
    except live_check.SourceError:
        raise CantCheck(f"git could not list the files commit {live_check.short(commit)} changed") from None
    return [name.strip() for name in listed.splitlines() if name.strip()]


def flow_worker_list(commit: str) -> list[str]:
    """flow-worker's deploy list as it was at the fix commit: the header of its entry file."""
    entry = flow_worker_watch_coverage.ENTRY
    try:
        source = live_check.git("show", f"{commit}:{entry}")
    except live_check.SourceError:
        raise CantCheck(f"{entry} could not be read at commit {live_check.short(commit)}") from None
    found = flow_worker_watch_coverage._WATCH_RE.search(source)
    names = [name.strip() for name in found.group(1).split(",") if name.strip()] if found else []
    if not names:
        raise CantCheck(f"flow-worker's deploy list could not be read from {entry} at commit "
                        f"{live_check.short(commit)}")
    return [f"api/{name}.py" for name in names] + list(flow_worker_watch_coverage._EXTRA_WATCHED)


def elsewhere(commit: str, files: list[str]) -> list[tuple[str, list[str]]]:
    """The files of the fix that the pages and the web server cannot prove: [(service, its files)], in the order
    the services are listed here, and last (NO_LIST, files) for a file that is on nobody's list and is not a
    test or a doc. Empty when "served" is proof enough. Raises CantCheck when a list cannot be read."""
    ours: set = set()
    for _key, _service, manifest, _verb in SERVICES:
        ours.update(live_check.touches(files, patterns_at(commit, manifest)))
    out, theirs = [], set()
    lists = [(service, patterns_at(commit, manifest)) for service, manifest in LISTED]
    lists.append((FLOW_WORKER, flow_worker_list(commit)))
    lists += [(service, list(own)) for service, own in UNLISTED]
    for service, patterns in lists:
        hits = live_check.touches(files, patterns)
        if hits:
            out.append((service, hits))
            theirs.update(hits)
    nowhere = set(live_check.touches(files, list(NOWHERE)))
    unknown = [name for name in files if name not in ours and name not in theirs and name not in nowhere]
    if unknown:
        out.append((NO_LIST, unknown))
    return out


def _named(files: list[str]) -> str:
    more = f" (and {len(files) - FILES_SHOWN} more)" if len(files) > FILES_SHOWN else ""
    return ", ".join(files[:FILES_SHOWN]) + more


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


def run(client: Any, no: int, *, base: str, root: Any, door: str, by_hand: str = "", do_fetch: bool = True,
        say: Callable[[str], None] = print) -> int:
    """Prove one fix is live, mark it, and delete its private brief. 0 marked live · 1 not live (nothing was
    changed) · 2 could not be checked, or the pages and the server cannot prove it. root is this site's folder
    in the private folder and door is the site's name in a folder's marker."""
    ref = ref_of(no)
    try:
        brief = client.brief(no)
    except DeskError as gone:
        if gone.status == 404 and briefs.remove(root, ref, door):      # the server no longer sends this brief
            say(f"Removed the private brief for {ref}: it is no longer with the developers.")
        raise
    state = brief.get("state")
    if state != "merged":
        say(f"{ref} is {_STATE_WORDS.get(state, 'not merged')}, not merged. Nothing was changed.")
        if state in ("queued", "picked"):
            briefs.refresh(root, door, no, brief)       # what this PC holds is what the server sends now
        elif briefs.remove(root, ref, door):
            say(f"Removed the private brief for {ref}.")
        return 1
    briefs.refresh(root, door, no, brief)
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
    # The pages and the server have it. That proves the fix only when they are the ones that deploy it.
    others = elsewhere(commit, changed_by(commit)) if result == "live" else []
    if others and not why:
        say(f"{ref}: this fix also changed files the pages and the server do not prove:")
        for service, files in others:
            say(f"  {service or 'on no deploy list'}: {_named(files)}")
        services = [service for service, _files in others if service]
        where = briefs._and(services) if services else "where those files run"
        say(f'Check {where} by hand, then run: live {ref} --by-hand "why".')
        say("Nothing was changed.")
        return 2
    how = "served" if result == "live" and not others else "by_hand"
    client.live(no, site["pages"], site["server"], how, why if how == "by_hand" else "")
    # Only now, with the server's yes in hand, does the private brief go.
    then = "closes it" if brief.get("self") is True else "decides when the reporter is told"
    say(f'{ref} is marked live{" by hand" if how == "by_hand" else ""}. The owner sees "Fixed and live" and {then}.')
    if briefs.remove(root, ref, door):
        say(f"Removed the private brief for {ref}.")
    say(news.hint(ref, own=brief.get("self") is True))      # a fix members can see is news: the session drafts a line
    return 0
