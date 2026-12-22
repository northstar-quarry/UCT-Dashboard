"""No new platform-name branch without a parity decision (owner rule 2026-12-20: "any and all changes to
functionality ... that I make to the desktop app are also made on the iPhone and Android app").

The desktop app, the iPhone / iPad app and the Android app all load this website, so a change reaches every one of
them on deploy UNLESS the code branches on which app it runs in. Such a branch is exactly where the apps drift apart.
This rail finds every one in app/src (JS, JSX, TS and CSS, tests excluded) by its token:

  isDesktopApp( · hasDesktopFeature( · isMobileApp( · isNativeApp( · nativePlatform( · uctDesktop · data-native ·
  a userAgent test for iPhone / iPad / Android / Electron / UCTApp / Macintosh

and refuses a file that gains one unless that occurrence carries, on its line or one of the 3 lines above, either

  parity:exempt <reason>          the other apps deliberately do not get this (why, in words), or
  parity:counterpart <where>      the other apps get it another way (name the file / capability)

Everything that existed when the rail landed is counted per file in docs/platform_branches.json, with its
classification (correct / capability-candidate / drift) and why. The count is EXACT: a file that gains a bare branch
fails, and a file that loses one fails too until its count is lowered, so the ledger never carries slack a new
branch could hide in. The two doors themselves (lib/nativeBridge.js, lib/desktopBridge.js) are not scanned.

Prefer a capability (hasNativeCapability('x'), declared for every shell in docs/native_capabilities.json) or a
layout tier (the touch tier, a width) over a platform name: a capability is decided per shell by
tests/test_native_contract.py. Release flow: docs/runbooks/one-change-everywhere.md. Stdlib only.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
APP_SRC = REPO / "app" / "src"
LEDGER = REPO / "docs" / "platform_branches.json"
DOORS = frozenset({"app/src/lib/nativeBridge.js", "app/src/lib/desktopBridge.js"})
SUFFIXES = frozenset({".js", ".jsx", ".ts", ".tsx", ".css"})
CLASSES = frozenset({"correct", "capability-candidate", "drift"})

_UA_WORDS = r"(?:iPhone|iPad|Android|Electron|UCTApp|Macintosh)"
TOKEN = re.compile(
    r"\b(?:isDesktopApp|hasDesktopFeature|isMobileApp|isNativeApp|nativePlatform)\s*\("
    r"|\buctDesktop\b"
    r"|data-native"
    rf"|\buserAgent\b[^\n]*{_UA_WORDS}|{_UA_WORDS}[^\n]*\buserAgent\b"
)
ANNOTATION = re.compile(r"parity:(?:exempt|counterpart)\s+\S.{9,}")
LOOKBACK = 3


def _is_comment(line: str) -> bool:
    s = line.strip()
    return s.startswith(("//", "/*", "*"))


def scan(text: str) -> tuple[int, int]:
    """(bare, annotated) platform-branch occurrences in one file's text. Comment lines are not code."""
    lines = text.splitlines()
    bare = annotated = 0
    for i, line in enumerate(lines):
        if _is_comment(line):
            continue
        n = len(TOKEN.findall(line))
        if not n:
            continue
        window = "\n".join(lines[max(0, i - LOOKBACK): i + 1])
        if ANNOTATION.search(window):
            annotated += n
        else:
            bare += n
    return bare, annotated


def source_files(root: Path = APP_SRC) -> dict[str, str]:
    out = {}
    for p in root.rglob("*"):
        if p.suffix not in SUFFIXES or ".test." in p.name or "__tests__" in p.parts or "__fixtures__" in p.parts:
            continue
        rel = p.relative_to(REPO).as_posix()
        if rel not in DOORS:
            out[rel] = p.read_text(encoding="utf-8", errors="replace")
    return out


def load_ledger() -> dict:
    return json.loads(LEDGER.read_text(encoding="utf-8"))["files"]


def ledger_shape_errors(ledger: dict) -> list[str]:
    errors = []
    for path, row in ledger.items():
        if not isinstance(row.get("count"), int) or row["count"] < 1:
            errors.append(f"{path}: count must be a positive integer (drop the row when it reaches 0)")
        if row.get("class") not in CLASSES:
            errors.append(f"{path}: class must be one of {sorted(CLASSES)}")
        if len(str(row.get("why", "")).strip()) < 15:
            errors.append(f"{path}: say why (and what the other apps get)")
    return errors


def drift_errors(files: dict[str, str], ledger: dict) -> list[str]:
    errors = []
    for path, text in sorted(files.items()):
        bare, _ = scan(text)
        allowed = ledger.get(path, {}).get("count", 0)
        if bare > allowed:
            errors.append(
                f"{path}: {bare - allowed} new platform branch(es) with no parity decision. Branch on a capability "
                "(hasNativeCapability) or a layout tier instead, or annotate the line with "
                "`parity:exempt <why the other apps do not get this>` / `parity:counterpart <where they get it>`")
        elif bare < allowed:
            errors.append(f"{path}: has {bare} bare platform branch(es), docs/platform_branches.json says {allowed}: "
                          "lower the count (or drop the row at 0)")
    for path in sorted(set(ledger) - set(files)):
        errors.append(f"{path}: in docs/platform_branches.json but not in app/src any more: drop the row")
    return errors


# --- the rails ---

def test_the_ledger_is_well_formed():
    assert ledger_shape_errors(load_ledger()) == []


def test_no_platform_branch_without_a_parity_decision():
    files = source_files()
    assert files, "the scan found no source files"
    assert sum(scan(t)[0] + scan(t)[1] for t in files.values()) > 0, "the scan found no platform branch at all"
    assert drift_errors(files, load_ledger()) == []


# --- each rail against a planted defect ---

def test_rail_counts_every_token_kind():
    code = "\n".join([
        "if (isDesktopApp()) a()", "hasDesktopFeature('x')", "isMobileApp() && b()", "isNativeApp()",
        "nativePlatform() || 'browser'", "win.uctDesktop", "':global(html[data-native]) .x {'",
        "/iPhone/.test(navigator.userAgent)", "navigator.userAgent.includes('Electron')",
    ])
    assert scan(code) == (9, 0)
    assert scan("// isDesktopApp() in a comment\n * isMobileApp() in a doc block") == (0, 0)
    assert scan("navigator.userAgent.length") == (0, 0)


def test_rail_accepts_an_annotated_branch_and_refuses_an_empty_one():
    ok = "// parity:exempt pop-out windows only exist on desktop\nconst x = 1\nif (isDesktopApp()) open()"
    assert scan(ok) == (0, 1)
    ok2 = "if (isMobileApp()) a() // parity:counterpart desktop gets AppUpdateToast"
    assert scan(ok2) == (0, 1)
    too_far = "// parity:exempt pop-out windows only exist on desktop\n\n\n\n\nif (isDesktopApp()) open()"
    assert scan(too_far) == (1, 0)
    empty = "if (isDesktopApp()) open() // parity:exempt"
    assert scan(empty) == (1, 0)


def test_rail_refuses_a_new_bare_branch_and_a_stale_count():
    ledger = {"app/src/a.jsx": {"count": 1, "class": "correct", "why": "desktop pop-outs only"}}
    assert drift_errors({"app/src/a.jsx": "isDesktopApp()"}, ledger) == []
    grown = drift_errors({"app/src/a.jsx": "isDesktopApp()\nisDesktopApp()"}, ledger)
    assert len(grown) == 1 and "1 new platform branch" in grown[0]
    new_file = drift_errors({"app/src/a.jsx": "isDesktopApp()", "app/src/b.jsx": "if (isDesktopApp()) x()"}, ledger)
    assert len(new_file) == 1 and new_file[0].startswith("app/src/b.jsx: 1 new platform branch")
    shrunk = drift_errors({"app/src/a.jsx": "const nothing = 1"}, ledger)
    assert len(shrunk) == 1 and "lower the count" in shrunk[0]
    gone = drift_errors({}, ledger)
    assert gone == ["app/src/a.jsx: in docs/platform_branches.json but not in app/src any more: drop the row"]


def test_rail_refuses_a_ledger_row_without_a_reason():
    assert ledger_shape_errors({"x.js": {"count": 1, "class": "fine", "why": ""}}) == [
        "x.js: class must be one of ['capability-candidate', 'correct', 'drift']",
        "x.js: say why (and what the other apps get)"]
