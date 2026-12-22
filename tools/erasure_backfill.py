"""Erasure backfill: finish the deletion of accounts deleted before the purge reached every store.

    python tools/erasure_backfill.py                      # DRY RUN (the default): counts only, writes nothing
    python tools/erasure_backfill.py --find-unknown       # also list account ids with rows, no account, no tombstone
    python tools/erasure_backfill.py --id <uuid> ...      # include ids deleted before tombstones existed
    python tools/erasure_backfill.py --apply              # DESTRUCTIVE: back up, then delete; nothing else does

What it acts on: every tombstoned account with no `users` row, plus each `--id`. An id that still has an
account is refused. What it does, and the backup it takes first: `api/services/erasure_backfill.py`.

It prints counts, table names and account ids. Never a row's content, an email address or a secret.

Run it where the data is (the web service: `railway ssh --service web`, then
`cd /app; PYTHONPATH=/app /opt/venv/bin/python tools/erasure_backfill.py`). The dry run opens every database
read-only. `--apply` imports the deletion code (the same code the web process runs) in this second process.

Exit: 0 nothing left to do, or the dry run found nothing | 1 the dry run found something to backfill, or
`--apply` left something behind | 2 refused or could not run (a live account named, a backup that failed).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

#: The variables Railway sets on every service it runs: `conftest._RAILWAY_IDENTITY_ENV`, held equal to it by
#: tests/test_erasure_backfill.py (it cannot be imported from there: importing conftest IS the pin below).
_RAILWAY_IDENTITY_ENV = (
    "RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_ENVIRONMENT_ID",
    "RAILWAY_PROJECT_ID", "RAILWAY_SERVICE_ID", "RAILWAY_SERVICE_NAME",
    "RAILWAY_DEPLOYMENT_ID")


def _in_a_deployed_service() -> bool:
    return any(os.environ.get(k) for k in _RAILWAY_IDENTITY_ENV)


def _table(plan: dict) -> list[str]:
    inv, who = plan["inventory"], plan["targets"]
    lines = [f"deleted accounts on record (tombstones): {len(who['tombstones'])}",
             f"accounts this run acts on: {len(who['ids'])}"
             + (f" ({len(who['without_tombstone'])} given by --id, no tombstone)" if who["without_tombstone"] else "")]
    for uid in who["ids"]:
        lines.append(f"  {uid}  deleted {who['tombstones'].get(uid, '(no tombstone)')}")
    if who["tombstoned_but_live"]:
        lines.append(f"tombstoned but still has an account (never touched): {who['tombstoned_but_live']}")
    lines.append("")
    lines.append(f"{'store':<28} {'table.column':<46} {'rows':>8} {'accounts':>9}")
    for r in sorted(inv["rows"], key=lambda r: (r["db"], r["table"], r["column"])):
        lines.append(f"{r['db']:<28} {(r['table'] + '.' + r['column']):<46} {r['rows']:>8} {r['accounts']:>9}")
    if not inv["rows"]:
        lines.append("(no row of these accounts in any store)")
    lines.append(f"{'TOTAL':<28} {'':<46} {inv['total_rows']:>8} {inv['accounts_with_rows']:>9}")
    for kind, n in sorted(inv["files"].items()):
        lines.append(f"files: {kind}: {n['files']} for {n['accounts']} account(s)")
    for key, n in sorted(plan["orphans"].items()):
        lines.append(f"orphaned rows (parent row gone): {key}: {n}")
    if not plan["orphans"]:
        lines.append("orphaned rows (parent row gone): none")
    if inv["absent"]:
        lines.append(f"stores not on this machine (hold nobody): {', '.join(inv['absent'])}")
    for e in inv["errors"]:
        lines.append(f"!! could not read: {e}")
    return lines


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true", help="back up, then delete. Without it nothing is written")
    ap.add_argument("--id", action="append", default=[], metavar="UUID",
                    help="also act on this account id (no account row, no tombstone). Repeatable")
    ap.add_argument("--find-unknown", action="store_true",
                    help="list account ids that own rows but have no account and no tombstone (read only)")
    ap.add_argument("--backup-dir", type=Path, default=None,
                    help="where --apply puts its copies (default: <volume>/backups/erasure-backfill-<stamp>)")
    ap.add_argument("--allow-unbacked", action="append", default=[], metavar="DB",
                    help="a database too large to copy that you have backed up another way. Repeatable")
    ap.add_argument("--json", action="store_true", help="print the report as JSON")
    args = ap.parse_args(argv)

    if not _in_a_deployed_service():
        # Anywhere but a deployed service, this tool sees a SANDBOX and nothing else: the census pins and the
        # shared-root tripwire are armed before the first `api.*` import, so on a developer's machine (where
        # C:\data is real) neither the dry run nor --apply can reach a real store. In the web service nothing
        # is pinned and the paths are the live ones, which is where this tool is meant to run.
        import conftest  # noqa: F401
        print("not a deployed service: running against the test sandbox, not real data", file=sys.stderr)

    from api.services import erasure_backfill as eb

    if args.find_unknown:
        found = eb.unknown_ids()
        if args.json:
            print(json.dumps(found, indent=1, sort_keys=True))
        else:
            print(f"account ids with rows, no account and no tombstone: {len(found['ids'])}")
            for uid, (rows, places) in sorted(found["ids"].items(), key=lambda kv: -kv[1][0]):
                print(f"  {uid}  {rows} row(s) in {places} table column(s)")
            for e in found["errors"]:
                print(f"!! could not read: {e}")
            print("Candidates only. Pass one with --id once you know it was an account.")

    if not args.apply:
        plan = eb.plan(args.id)
        if plan["targets"]["refused"]:
            print(f"refused: {plan['targets']['refused']} still has an account", file=sys.stderr)
            return 2
        if args.json:
            print(json.dumps({k: v for k, v in plan.items() if k != "paths"}, indent=1, sort_keys=True))
        else:
            print("DRY RUN: nothing was written. Re-run with --apply to back up and delete.")
            if plan.get("note"):
                print(plan["note"])
            print("\n".join(_table(plan)))
        return 0 if plan["nothing_to_do"] else 1

    try:
        report = eb.apply(args.id, backup_dir=args.backup_dir, allow_unbacked=args.allow_unbacked)
    except (ValueError, eb.BackupFailed) as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps({k: ({kk: vv for kk, vv in v.items() if kk != "paths"} if isinstance(v, dict) else v)
                          for k, v in report.items()}, indent=1, sort_keys=True, default=str))
    else:
        print("BEFORE")
        print("\n".join(_table(report["before"])))
        if report["backup"]:
            print(f"\nBACKUP: {report['backup']['dir']}")
            for name, size in sorted(report["backup"]["copies"].items()):
                print(f"  {name}: {size} bytes")
            print("  This copy still holds the erased accounts. Remove it once the result below is verified.")
        for uid, what in sorted(report["accounts"].items()):
            print(f"account {uid}: {what}")
        for key, n in sorted(report["orphans_deleted"].items()):
            print(f"orphaned rows deleted: {key}: {n}")
        print("\nAFTER")
        print("\n".join(_table(report["after"])))
        print("\nOK: nothing left behind." if report["ok"] else "\n!! NOT CLEAN: see above.")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
