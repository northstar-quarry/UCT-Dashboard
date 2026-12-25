# -*- coding: utf-8 -*-
"""python -m tools.fix_desk <command>: see the package docstring. Run from the repository root.

Exit codes: 0 done · 1 not done, and nothing was changed (the fix is not live yet, the server said no) ·
2 refused or could not be checked (an address that is not ours, a folder that is not private, no credential, a
source that did not answer, a fix that changed files the pages and the server do not deploy).
"""
from __future__ import annotations

import argparse
import os
import sys
from typing import Any, Callable, Optional

from tools import live_check
from tools.fix_desk import briefs, live, news
from tools.fix_desk.client import NO_CREDENTIAL, DeskError, FixDeskClient, host_of, number_of, ref_of
from tools.support_loop.client import ClientError, check_url, redact

#: Statuses where the server answered and said no: nothing was changed, exit 1.
_SERVER_SAID_NO = (400, 404, 409)


def _and(words: list[str]) -> str:
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m tools.fix_desk",
        description="The developers' fix desk. The credential is PUSH_SECRET from this shell's environment.")
    parser.add_argument("--url", default=None,
                        help="the site to talk to: the live site (the default), or a sandbox on this PC")
    sub = parser.add_subparsers(dest="command", required=True, metavar="command")
    folder = "the private folder (default: .uct-private/fix-desk in your home folder)"

    pull = sub.add_parser("pull", help="write the open briefs into the private folder")
    pull.add_argument("--dir", default=None, help=folder)

    sub.add_parser("list", help="one line per open brief: number, kind, state, page")

    picked = sub.add_parser("picked", help="mark a brief picked up")
    picked.add_argument("ref", help="the report, like R-1042")

    fixed = sub.add_parser("fixed", help="record the merged fix")
    fixed.add_argument("ref", help="the report, like R-1042")
    fixed.add_argument("--pr", type=int, required=True, help="the pull request's number")
    fixed.add_argument("--commit", required=True, help="the fix's commit on master")
    fixed.add_argument("--no-fetch", action="store_true", help="do not run git fetch first")

    alive = sub.add_parser("live", help="prove a fix is served and mark it live")
    alive.add_argument("ref", nargs="?", default=None, help="the report, like R-1042")
    alive.add_argument("--all", action="store_true", help="every brief whose fix is merged")
    alive.add_argument("--by-hand", default="", metavar="WHY",
                       help="for a fix that neither the pages nor the server serves: say why it is live")
    alive.add_argument("--no-fetch", action="store_true", help="do not run git fetch first")
    alive.add_argument("--dir", default=None, help=folder)

    news.commands(sub)          # news list | add | remove: draft lines for the weekly What's new
    return parser


def _pull(client: Any, top: Any, door: str, say: Callable[[str], None]) -> int:
    written, removed, left = briefs.pull(client, top, door)
    if written:
        say(f"{len(written)} brief{'' if len(written) == 1 else 's'}. Wrote {_and(written)} to "
            f"{briefs.desk(top, door)}. Read brief.md first. Nothing was marked picked up.")
    else:
        say("No briefs are waiting.")
    if removed:
        say(f"Removed the private brief{'' if len(removed) == 1 else 's'} for {_and(removed)}: "
            f"{'it is' if len(removed) == 1 else 'they are'} no longer waiting.")
    if left:
        say(f"Left {_and(left)} alone: this tool did not make {'that folder' if len(left) == 1 else 'those folders'}.")
    return 0


def _list(client: Any, say: Callable[[str], None]) -> int:
    rows = client.briefs("open")
    if not rows:
        say("No briefs are waiting.")
        return 0
    for row in rows:
        no = row.get("no")
        ref = ref_of(no) if isinstance(no, int) and not isinstance(no, bool) and no > 0 else "R-?"
        say(f"{ref:<8} {briefs._one_line(row.get('kind'), 12):<9} {briefs._one_line(row.get('state'), 12):<7} "
            f"{briefs._one_line(row.get('page'), 120)}".rstrip())
    return 0


def _fixed(client: Any, args: argparse.Namespace, say: Callable[[str], None]) -> int:
    no = number_of(args.ref)
    if args.pr <= 0:
        raise briefs.Refused("--pr is the pull request's number, a whole number above zero.")
    if not args.no_fetch:
        live.fetch()
    commit = live.on_master(args.commit)
    client.fixed(no, args.pr, commit)
    say(f"{ref_of(no)}: recorded pull request {args.pr}, commit {live_check.short(commit)}. "
        "Next: live, once it is deployed.")
    return 0


def _live(client: Any, args: argparse.Namespace, base: str, door: str, say: Callable[[str], None]) -> int:
    if args.all == bool(args.ref):
        raise briefs.Refused("Name one report, like R-1042, or pass --all.")
    if args.all and args.by_hand.strip():
        raise briefs.Refused("--by-hand goes with one report, never with --all.")
    root = briefs.desk(briefs.private_root(args.dir or briefs.default_dir()), door)
    if not args.all:
        return live.run(client, number_of(args.ref), base=base, root=root, door=door, by_hand=args.by_hand,
                        do_fetch=not args.no_fetch, say=say)
    numbers = [row.get("no") for row in client.briefs("merged")]
    numbers = [no for no in numbers if isinstance(no, int) and not isinstance(no, bool) and no > 0]
    if not numbers:
        say("No merged fixes are waiting to go live.")
        return 0
    if not args.no_fetch:
        live.fetch()
    worst = 0
    for no in numbers:
        try:
            code = live.run(client, no, base=base, root=root, door=door, do_fetch=False, say=say)
        except live.CantCheck as cant:
            say(f"{ref_of(no)}: couldn't check: {cant}.")
            code = 2
        except DeskError as said:
            say(f"{ref_of(no)}: {said}")
            code = 1 if said.status in _SERVER_SAID_NO else 2
        worst = max(worst, code)
    return worst


def _run(args: argparse.Namespace, say: Callable[[str], None], opener: Optional[Callable[..., Any]]) -> int:
    # The address first: the credential goes to the live site or to this PC, and nowhere else. Refused here,
    # before a folder is looked at and before a request is made.
    base = check_url((args.url or live_check.SITE).rstrip("/"))
    door = host_of(base)
    top = None
    if args.command == "pull":          # the folder is settled before a brief is even asked for
        top = briefs.private_root(args.dir or briefs.default_dir())
        briefs.desk(top, door)
    secret = os.environ.get("PUSH_SECRET", "").strip()
    client = FixDeskClient(base, secret, opener=opener)
    if args.command == "pull":
        return _pull(client, top, door, say)
    if args.command == "list":
        return _list(client, say)
    if args.command == "picked":
        no = number_of(args.ref)
        client.picked(no)
        say(f"{ref_of(no)} is marked picked up.")
        return 0
    if args.command == "fixed":
        return _fixed(client, args, say)
    if args.command == "news":
        return news.run(client, args, say)
    return _live(client, args, base, door, say)


def _writer(stream: Any, secret: str) -> Callable[[str], None]:
    def write(text: str) -> None:
        text = redact(text, secret)
        # a console that cannot show a character gets "?" for it, never a traceback
        encoding = getattr(stream, "encoding", None) or "utf-8"
        stream.write(text.encode(encoding, "replace").decode(encoding, "replace") + "\n")
    return write


def main(argv: Optional[list] = None, *, opener: Optional[Callable[..., Any]] = None) -> int:
    args = _parser().parse_args(argv)
    secret = os.environ.get("PUSH_SECRET", "").strip()
    say, complain = _writer(sys.stdout, secret), _writer(sys.stderr, secret)
    try:
        return _run(args, say, opener)
    except briefs.Refused as refused:
        complain(str(refused))
        return 2
    except live.CantCheck as cant:
        complain(f"Couldn't check: {cant}.")
        return 2
    except DeskError as said:
        complain(str(said))
        return 1 if said.status in _SERVER_SAID_NO else 2
    except ClientError as said:             # check_url: an address that is not ours, so the bearer was not sent
        complain(str(said))
        return 2
    except Exception as broke:  # noqa: BLE001  (never a traceback: one could carry what a brief holds)
        complain(f"The tool stopped on an error it did not expect ({type(broke).__name__}).")
        return 3


if __name__ == "__main__":
    sys.exit(main())
