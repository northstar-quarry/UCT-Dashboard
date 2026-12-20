"""Vendor (or check) every app shell's bridge contract into tests/fixtures/ — one command, three shells.

The website reads three contracts it does not own:

  desktop  unchartedterritory5995-cyber/uct-desktop  contract/bridge.json          -> tests/fixtures/desktop_bridge.json
  ios      northstar-quarry/uct-ios                  contract/bridge.json          -> tests/fixtures/ios_bridge.json
  android  northstar-quarry/uct-ios                  contract/bridge.android.json  -> tests/fixtures/android_bridge.json

A copy that falls behind its shell is drift nobody sees: on 2026-12-20 the android copy was still the empty v1 stub
while uct-ios shipped a v3 contract, and the desktop copy lacked two capabilities (lake-mirror, lake-index).

    python tools/sync_native_contracts.py --check              # exit 1 and name each stale copy (default)
    python tools/sync_native_contracts.py --write              # copy every shell's contract over its fixture
    python tools/sync_native_contracts.py --write --ref ios=feat/x --ref desktop=my-branch   # a shell PR's branch

After --write: run tests/test_native_contract.py. A new capability fails it until docs/native_capabilities.json
decides it for EVERY shell (platforms / not_applicable / gap). That decision IS the parity review. The shells' own
CI checks the reverse direction (their contract vs this repo's master copy): docs/runbooks/one-change-everywhere.md.

Reads through `gh api` (uct-ios is private), so it needs a signed-in gh. Compares parsed JSON, not bytes.
"""
from __future__ import annotations

import argparse
import base64
import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / "tests" / "fixtures"
SHELLS = {
    "desktop": ("unchartedterritory5995-cyber/uct-desktop", "main", "contract/bridge.json"),
    "ios": ("northstar-quarry/uct-ios", "main", "contract/bridge.json"),
    "android": ("northstar-quarry/uct-ios", "main", "contract/bridge.android.json"),
}


def fetch(repo: str, ref: str, path: str) -> str:
    out = subprocess.run(
        ["gh", "api", f"repos/{repo}/contents/{path}?ref={ref}", "--jq", ".content"],
        capture_output=True, text=True, check=False,
    )
    if out.returncode != 0:
        raise RuntimeError(f"gh api {repo}:{path}@{ref} failed: {out.stderr.strip()[:200]}")
    return base64.b64decode(out.stdout.strip()).decode("utf-8")


def stale(platform: str, upstream_text: str) -> bool:
    mine = FIXTURES / f"{platform}_bridge.json"
    return not mine.exists() or json.loads(mine.read_text(encoding="utf-8")) != json.loads(upstream_text)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="report stale copies, exit 1 if any (default)")
    mode.add_argument("--write", action="store_true", help="overwrite the fixtures with the shells' contracts")
    ap.add_argument("--ref", action="append", default=[], metavar="PLATFORM=REF",
                    help="read a shell from this branch/sha instead of main (repeatable)")
    args = ap.parse_args(argv)
    refs = {}
    for r in args.ref:
        k, _, v = r.partition("=")
        if k not in SHELLS or not v:
            ap.error(f"--ref {r!r}: want one of {sorted(SHELLS)}=<ref>")
        refs[k] = v
    if "ios" in refs and "android" not in refs:
        refs["android"] = refs["ios"]  # one repo, one branch

    bad = 0
    for platform, (repo, ref, path) in SHELLS.items():
        ref = refs.get(platform, ref)
        try:
            text = fetch(repo, ref, path)
        except RuntimeError as e:
            print(f"ERROR   {platform}: {e}")
            bad += 1
            continue
        if not stale(platform, text):
            print(f"ok      {platform}: tests/fixtures/{platform}_bridge.json == {repo}:{path}@{ref}")
            continue
        if args.write:
            parsed = json.loads(text)  # refuse to vendor something that is not JSON
            (FIXTURES / f"{platform}_bridge.json").write_text(
                text if text.endswith("\n") else text + "\n", encoding="utf-8", newline="\n")
            print(f"WROTE   {platform}: bridgeVersion {parsed.get('bridgeVersion')} from {repo}:{path}@{ref}")
        else:
            print(f"STALE   {platform}: tests/fixtures/{platform}_bridge.json != {repo}:{path}@{ref} "
                  "(python tools/sync_native_contracts.py --write)")
            bad += 1
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
