"""construct_rows.py - open a Pine library by what it is written in, not by one capture per version.

WHY (2026-12-23). A member's own script is drawn when every construct it uses is admitted; nobody captures that script on
TradingView first. A library is the same Pine, linked into the script at its pinned code, yet each version waited for two
captures of its own, so 8 versions of the hundreds in use were served. Sixty popular scripts that import a library were read on
TradingView with every version linked: 41 match in full, 11 could not be compared, 8 differ, and none of the 8 was traced to
a library's own code (seven are named gaps of the importing script; one, a colour on 27 opening bars, is not explained yet).

THE RULE a row with `"admittedBy": "constructs"` meets (held by tests/test_pine_library_pinning.py):
  * pinned by the sha256 of the code that was read, under a licence the store serves, not denied, held out or never promoted;
  * `constructs` = what `pine_capabilities.capabilities_of` finds in that code (`detectorVersion`), each one admitted;
  * every library it imports is promoted too.
`runtime_definitions.admitted_capabilities` reads the row again on every call: a construct taken back closes its libraries.

    python tools/pine_library/construct_rows.py --store DIR            # what would change
    python tools/pine_library/construct_rows.py --store DIR --write    # write the allowlist
    python tools/pine_library/construct_rows.py --store DIR --keep-only OUT   # copy the promoted entries to a new store

DIR is a local store (`PINE_LIBRARY_DIR=DIR python tools/pine_library/fetch_library.py ...`). Library code is never committed.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import promotion_check as PC  # noqa: E402
from api.services import pine_capabilities as caps  # noqa: E402
from api.services import pine_library_store as store  # noqa: E402

#: what every library source says about itself, or what its own import lines are read for (`imports`)
OWN = frozenset({"library-decl", "import"})
REASON = "opened by its constructs: every part of Pine this code uses is admitted (tools/pine_library/construct_rows.py)"


def constructs_of(source: str) -> list[str]:
    return sorted(c for c in caps.capabilities_of(source) if c not in OWN and not caps.is_library_capability(c))


def plan(root: str, doc: dict, admitted: set) -> tuple[list[dict], dict]:
    """``(rows, waiting)``: the promote rows this store supports, and why each other served-licence version waits."""
    evidenced = {r["path"]: r for r in doc.get("promote") or [] if r.get("admittedBy") != "constructs"}
    closed = {r["path"] for r in doc.get("heldOut") or []} | set((doc.get("neverPromoted") or {}).get("paths") or [])
    found, waiting = {}, {}
    for path in PC.stored_paths(root):
        status, got = store.stored_status(path, root=root)
        if status != "ok" or path in closed:
            continue
        found[path] = {"path": path, "sha256": got["sha256"], "licence": got["licence"], "licenceBasis": got.get("licenceBasis"),
                       "imports": PC.imports_of(got["source"]), "constructs": constructs_of(got["source"])}
        missing = [c for c in found[path]["constructs"] if c not in admitted]
        if missing:
            waiting[path] = missing
    while True:
        more = {p: ["library:" + i for i in r["imports"] if i not in found or i in waiting]
                for p, r in found.items() if p not in waiting}
        more = {p: m for p, m in more.items() if m}
        if not more:
            break
        waiting.update(more)
    rows = []
    for path, row in evidenced.items():
        got = found.get(path)
        if got is None or got["sha256"] != row["sha256"]:
            raise SystemExit("%s: this store does not hold the promoted code (fetch it first)" % path)
        rows.append({**row, "constructs": got["constructs"]})
    rows += [{**{k: v for k, v in r.items() if v is not None}, "admittedBy": "constructs"}
             for p, r in sorted(found.items()) if p not in waiting and p not in evidenced]
    return rows, {p: waiting[p] for p in sorted(waiting) if p not in evidenced}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--store", required=True)
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--keep-only", metavar="OUT")
    a = ap.parse_args(argv)
    from api.services import runtime_definitions
    doc = PC.load_allowlist()
    rows, waiting = plan(a.store, doc, set(runtime_definitions.admitted_capabilities()["admitted"]))
    before = {r["path"] for r in doc["promote"]}
    print("promoted %d -> %d, waiting %d" % (len(before), len(rows), len(waiting)))
    for path in sorted({r["path"] for r in rows} - before):
        print("OPEN     %s" % path)
    for path, why in waiting.items():
        print("WAITING  %s  %s" % (path, ", ".join(why)))
    if a.write:
        doc["promote"] = rows
        doc["constructRows"] = {"rule": REASON, "detectorVersion": caps.DETECTOR_VERSION, "waiting": waiting}
        tmp = PC.ALLOWLIST + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            json.dump(doc, f, ensure_ascii=False, indent=1)
            f.write("\n")
        os.replace(tmp, PC.ALLOWLIST)
    if a.keep_only:
        for r in rows:
            store.write_entry(store.stored_entry(r["path"], root=a.store), root=a.keep_only)
        print("wrote %d entries to %s" % (len(rows), a.keep_only))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
