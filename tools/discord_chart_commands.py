"""One-shot Discord setup for the /chart command. Runs LOCALLY with the app's
bot token; nothing here ever runs on Railway.

  python tools/discord_chart_commands.py show
  python tools/discord_chart_commands.py list --guild <GUILD_ID>            (reads; changes nothing)
  python tools/discord_chart_commands.py add report --guild <GUILD_ID>      (adds ONE command; changes nothing else)
  python tools/discord_chart_commands.py register --guild <GUILD_ID> [--clear] [--allow-remove]
  python tools/discord_chart_commands.py endpoint --url https://uctintelligence.com/api/discord/interactions
  python tools/discord_chart_commands.py invite

Env (or --env-file, default .env at the repo root): DISCORD_CHART_BOT_TOKEN
(required), DISCORD_CHART_APP_ID (optional: `show` reports it),
DISCORD_CHART_GUILD_ID (default for --guild).

`endpoint` must run AFTER the API is deployed: Discord validates the URL by
sending a PING and a bad-signature request during the PATCH.

`register` REPLACES the whole set, so it first reads what is registered and
refuses (exit 2) when a registered command would disappear, unless
--allow-remove is given. `add` is the safe way to add one command: it posts
that command alone and touches no other. When Discord refuses it or cannot be
reached, `add` says so, says nothing was changed, and ends with exit 1; when
Discord gives no answer after the request left, it says the command may or may
not be there and to run `list`. Nothing here runs by itself: registering a
command is a step a person takes.
"""
from __future__ import annotations
import os as _uct_os  # noqa: E402
import sys as _uct_sys  # noqa: E402
_uct_repo_root = _uct_os.path.dirname(_uct_os.path.dirname(_uct_os.path.abspath(__file__)))
if _uct_repo_root not in _uct_sys.path:
    _uct_sys.path.insert(0, _uct_repo_root)
import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import

import argparse
import os
import pathlib
import sys

import httpx

_ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_ROOT))

from api.services.discord_interactions import DISCORD_API, build_commands  # noqa: E402


def make_client(token: str, transport=None) -> httpx.Client:
    return httpx.Client(base_url=DISCORD_API, timeout=20.0, transport=transport,
                        headers={"Authorization": f"Bot {token}",
                                 "User-Agent": "UCT-Charts (uctintelligence.com, 1.0)"})


def show(client: httpx.Client) -> dict:
    r = client.get("/applications/@me")
    r.raise_for_status()
    return r.json()


def _commands_path(app_id: str, guild_id: str | None) -> str:
    return (f"/applications/{app_id}/commands" if guild_id is None
            else f"/applications/{app_id}/guilds/{guild_id}/commands")


def list_commands(client: httpx.Client, app_id: str, guild_id: str | None) -> list:
    """What is registered now, globally (`guild_id=None`) or in one server. A GET: it changes nothing."""
    r = client.get(_commands_path(app_id, guild_id))
    r.raise_for_status()
    out = r.json()
    return out if isinstance(out, list) else []


def command_named(name: str) -> dict | None:
    """One command of the app by name, from the FULL set (the two optional ones included), or None."""
    name = name.lstrip("/")
    for command in build_commands(activity=True, renderhealth=True):
        if command.get("name") == name:
            return command
    return None


def add_command(client: httpx.Client, app_id: str, guild_id: str | None, name: str, *, admins_only: bool = False) -> dict:
    """POST ONE command. Discord creates it (or overwrites the one of that name) and leaves every other
    registered command as it is, which a PUT of the set does not. ValueError for a name the app does not have.
    `admins_only`: Discord shows it to administrators alone, until it is added again without that."""
    command = command_named(name)
    if command is None:
        raise ValueError(f"no command named {name.lstrip('/')}")
    r = client.post(_commands_path(app_id, guild_id), json={**command, "default_member_permissions": "0"} if admins_only else command)
    r.raise_for_status()
    return r.json()


def would_remove(registered: list, new_set: list) -> list:
    """The names registered now that a PUT of `new_set` would remove, in the order Discord listed them."""
    keeps = {c.get("name") for c in new_set if isinstance(c, dict)}
    return [c.get("name") for c in registered if isinstance(c, dict) and c.get("name") and c.get("name") not in keeps]


def register(client: httpx.Client, app_id: str, guild_id: str | None, *, clear: bool = False, activity: bool = False,
             renderhealth: bool = False) -> list:
    """PUT the command set. `guild_id=None` registers GLOBALLY (every server the
    app is installed in — the right choice when it lives in more than one);
    a guild id registers for that server only (instant, useful for testing)."""
    body = [] if clear else build_commands(activity=activity, renderhealth=renderhealth)
    r = client.put(_commands_path(app_id, guild_id), json=body)
    r.raise_for_status()
    return r.json()


def set_endpoint(client: httpx.Client, url: str) -> dict:
    r = client.patch("/applications/@me", json={"interactions_endpoint_url": url})
    r.raise_for_status()
    return r.json()


# What a chart bot actually needs, and nothing else. Measured 2026-08-26: the
# app was installed in Uncharted Territory with `scope=applications.commands`
# and NO permissions, so it inherited whatever the pre-existing role happened to
# have - Send Messages but NOT Attach Files. A chart IS a file attachment, so
# every /chart there accepted the command, rendered fine, and then Discord
# refused the upload: 0 of 71 channels could post one.
INVITE_PERMISSIONS = (
    0x400          # View Channel      - see the channel it is answering in
    | 0x800        # Send Messages     - post the reply
    | 0x8000       # Attach Files      - THE CHART ITSELF
    | 0x80000000   # Use Application Commands
)


def invite_url(app_id: str, permissions: int = INVITE_PERMISSIONS) -> str:
    """Re-authorising an app the server already has UPDATES its permissions, so
    this link is also the fix when a chart cannot be attached."""
    return ("https://discord.com/oauth2/authorize"
            f"?client_id={app_id}&scope=bot+applications.commands&permissions={permissions}")


def _load_env(path: str | None) -> None:
    from dotenv import load_dotenv
    p = pathlib.Path(path) if path else _ROOT / ".env"
    if p.exists():
        load_dotenv(p, override=False)


def _where(args) -> tuple:
    """(guild id or None for global, ok). The rule every command that names a place shares: --global, else
    --guild, else DISCORD_CHART_GUILD_ID; with none of them it says so and the command stops."""
    if args.global_:
        return None, True
    guild = (args.guild or os.environ.get("DISCORD_CHART_GUILD_ID", "")).strip()
    if not guild:
        print("--guild, DISCORD_CHART_GUILD_ID, or --global required", file=sys.stderr)
        return None, False
    return guild, True


def _place(guild: str | None) -> str:
    return "globally" if guild is None else f"server {guild}"


def main(argv=None, *, transport=None) -> int:
    """`transport` is for tests: an httpx transport that stands in for Discord."""
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--env-file", default=None)
    ap.add_argument("--token-var", default="DISCORD_CHART_BOT_TOKEN",
                    help="env var holding the bot token (e.g. DISCORD_BOT_TOKEN when reusing another app's .env)")
    ap.add_argument("--app-id", default=None, help="override DISCORD_CHART_APP_ID")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("show")
    reg = sub.add_parser("register")
    reg.add_argument("--guild", default=None, help="register for ONE server (instant)")
    reg.add_argument("--activity", action="store_true", help="also register the Entry Point (Activity launch) command - only once Activities are enabled on the app")
    reg.add_argument("--global", dest="global_", action="store_true",
                     help="register globally: every server the app is installed in")
    reg.add_argument("--renderhealth", action="store_true",
                     help="also register the admin-only /renderhealth command - only with DISCORD_RENDER_V2_ENABLED on")
    reg.add_argument("--clear", action="store_true")
    reg.add_argument("--allow-remove", action="store_true",
                     help="register even when a command that is registered now would be removed")
    lst = sub.add_parser("list", help="print the names registered now; changes nothing")
    lst.add_argument("--guild", default=None, help="the commands of ONE server")
    lst.add_argument("--global", dest="global_", action="store_true", help="the global commands")
    add = sub.add_parser("add", help="add ONE command by name; every other command is left as it is")
    add.add_argument("name", help="the command's name, for example report")
    add.add_argument("--guild", default=None, help="add it to ONE server (instant)")
    add.add_argument("--global", dest="global_", action="store_true", help="add it globally")
    add.add_argument("--admins-only", action="store_true", help="show it to the server's administrators alone, for a first try")
    ep = sub.add_parser("endpoint")
    ep.add_argument("--url", required=True)
    sub.add_parser("invite")
    args = ap.parse_args(argv)

    _load_env(args.env_file)
    token = os.environ.get(args.token_var, "").strip()
    if not token:
        print(f"{args.token_var} is not set", file=sys.stderr)
        return 2
    client = make_client(token, transport)
    try:
        app_id = (args.app_id or os.environ.get("DISCORD_CHART_APP_ID", "")).strip() or str(show(client)["id"])
    except httpx.HTTPError as e:
        if args.cmd != "add":
            raise
        # The look that finds the application is a read: whatever went wrong with it, nothing was changed.
        why = (f"answered {e.response.status_code}" if isinstance(e, httpx.HTTPStatusError)
               else f"could not be reached ({type(e).__name__})" if isinstance(e, (httpx.ConnectError, httpx.ConnectTimeout))
               else f"did not answer ({type(e).__name__})")
        print(f"Discord {why} when asked which application this is, so /{args.name.lstrip('/')} was not added."
              " Nothing was changed.", file=sys.stderr)
        return 1

    if args.cmd == "show":
        info = show(client)
        print(f"application_id={info['id']}\nname={info.get('name')}\npublic_key={info.get('verify_key')}")
        print(f"interactions_endpoint_url={info.get('interactions_endpoint_url')}")
    elif args.cmd == "list":
        guild, ok = _where(args)
        if not ok:
            return 2
        names = [c.get("name") for c in list_commands(client, app_id, guild) if isinstance(c, dict)]
        print(f"{len(names)} command(s) registered {'globally' if guild is None else 'in ' + _place(guild)}:")
        for name in names:
            print(f"/{name}")
    elif args.cmd == "add":
        guild, ok = _where(args)
        if not ok:
            return 2
        try:
            out = add_command(client, app_id, guild, args.name, admins_only=args.admins_only)
        except ValueError as e:
            print(f"{e}. Nothing was changed.", file=sys.stderr)
            return 2
        except httpx.HTTPStatusError as e:              # Discord answered, and the answer was no
            print(f"Discord answered {e.response.status_code}, so /{args.name.lstrip('/')} was not added."
                  " Nothing was changed.", file=sys.stderr)
            return 1
        except (httpx.ConnectError, httpx.ConnectTimeout) as e:   # the request never left
            print(f"Discord could not be reached ({type(e).__name__}), so /{args.name.lstrip('/')} was not added."
                  " Nothing was changed.", file=sys.stderr)
            return 1
        except httpx.HTTPError as e:                    # it left and no answer came back: Discord may have taken it
            print(f"Discord did not answer ({type(e).__name__}), so /{args.name.lstrip('/')} may or may not have"
                  " been added. Run list to see. Nothing else was changed.", file=sys.stderr)
            return 1
        hidden = out.get("default_member_permissions") == "0"       # what Discord says it stored, not what was asked
        print(f"Added /{out.get('name') or args.name.lstrip('/')} {'globally' if guild is None else 'to ' + _place(guild)}"
              f"{', shown to administrators alone' if hidden else ''}. Nothing else was changed.")
        if args.admins_only and not hidden:
            print("Discord did not hide it: everyone in the server can see it.", file=sys.stderr)
            return 1
    elif args.cmd == "register":
        guild, ok = _where(args)
        if not ok:
            return 2
        if not args.clear and not args.allow_remove:
            # A PUT replaces the whole set. Read what is there first, and stop before a registered command
            # disappears by accident (a set built without --activity would drop the Activity's launch command).
            try:
                registered = list_commands(client, app_id, guild)
            except httpx.HTTPError as e:
                print(f"Could not read what is registered ({type(e).__name__}), so nothing was changed.", file=sys.stderr)
                return 2
            gone = would_remove(registered, build_commands(activity=args.activity, renderhealth=args.renderhealth))
            if gone:
                print(f"This would remove: {', '.join(gone)}. Run it again with the flag that keeps it,"
                      " or add --allow-remove.", file=sys.stderr)
                return 2
        out = register(client, app_id, guild, clear=args.clear, activity=args.activity,
                       renderhealth=args.renderhealth)
        if guild is None:
            print(f"registered {len(out)} GLOBAL command(s): {[c.get('name') for c in out]}")
        else:
            print(f"registered {len(out)} command(s) in guild {guild}: {[c.get('name') for c in out]}")
    elif args.cmd == "endpoint":
        info = set_endpoint(client, args.url)
        print(f"interactions_endpoint_url={info.get('interactions_endpoint_url')}")
    elif args.cmd == "invite":
        print(invite_url(app_id))
    return 0


if __name__ == "__main__":
    sys.exit(main())
