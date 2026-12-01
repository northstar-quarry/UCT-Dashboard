#!/usr/bin/env python3
"""Fixture provenance guard: stop NEW real vendor data from being committed to this PUBLIC repository.

WHY (2026-12-01). The repository is public and stays public (owner decision 12-01). Real vendor data (TradingView
screen captures, FMP transcripts and estimates, Massive/Yahoo bars, an ICE series) had been committed as test
fixtures, and anything committed is readable by anyone, forever, through history and `refs/pull/*`. Deleting a file
from the tip does not take it back. This guard runs on every pull request and refuses a data file whose provenance
it cannot PROVE. It never prints file contents: only paths, rule names and marker NAMES.

WHAT IT CHECKS. Every file the change Adds, Modifies, Renames or type-changes (`--diff-filter=AMRT`, base..head)
inside the DATA SCOPE (see `in_scope`). Deleted files are ignored. For each such file the rules run IN ORDER and the
first that holds passes the file:

  1. synthetic   The file is an output declared in tools/fixture_generators.json, and running that declared generator
                 (in a scratch export of the head tree, never in the checkout) reproduces it BYTE FOR BYTE.
                 G1: a generator's `needs` may hold only generator scripts, other DECLARED outputs, or Python source
                 outside the data scope; any other repo file fails it (no copying a real file into "synthetic").
                 G2: generators run with the NETWORK DISABLED (`unshare -rn` on Linux, probed before use) and a
                 minimal environment; if isolation cannot be established the guard fails closed (exit 2). Off Linux
                 the CLI refuses to run generators unless `--local-unisolated-generators` is given, and that flag is
                 refused when CI/GITHUB_ACTIONS is set: CI always isolates.
                 G4: a generator's source is scanned: no distinctive vendor marker, at most 1,000 numeric literals,
                 no string/bytes literal over 4 KB, no container display over 500 elements (the same caps apply to a
                 Python `needs` file this change adds or modifies).
                 A file that CLAIMS to be synthetic (a top-level `"synthetic": true`, a top-level `_note`/`_meta`
                 starting "SYNTHETIC", or a first line `# synthetic`) and is not proven by rule 1 FAILS outright:
                 a claim is either verified or refused, never taken on trust and never laundered through rule 2.
  2. allowlist   tools/fixture_provenance_allow.tsv records this exact path at this exact sha256. For an Added or
                 Renamed path the entry must be introduced BY THIS DIFF (a stale entry left behind by a deletion
                 cannot authorise a re-add). A Modified path passes when the head allow-list records the new sha256,
                 i.e. the allow-list is updated in the same, reviewable diff. A changed or new entry must carry a
                 reason of its own: the bootstrap reason `grandfathered@...` cannot be reused.
                 G3: a NEW (or non-grandfathered changed) row must name, in its licenceRow column, a row id that
                 exists in the licensing register (e.g. T-14). A REFRESH of a grandfathered row may keep licenceRow
                 `-` only while the new content has no distinctive vendor marker, is not bar-shaped (>= 50 OHLC
                 rows) and has not grown by more than 25 %; otherwise it needs a register row id like a new row.
  3. sec         Public domain (SEC EDGAR / data.sec.gov): the path is under a declared SEC fixture folder, the
                 content has an SEC document's structure (see `sec_structure`), it carries no distinctive vendor
                 marker and it is not a bar payload.
  -  config      The exact path is declared in the manifest's `configFiles` (our own catalogs and flags, not test
                 data). It passes unless it outgrows its declared `maxBytes` or becomes a bar payload.
  5. backstop   (G5) OUTSIDE the data scope, every A/M/R file with a data extension fails if it is over 256 KB,
                 bar-shaped or carries a distinctive vendor marker. Only BACKSTOP_EXEMPT names are skipped (lockfiles,
                 package/tsconfig-style configs, this guard's own policy files).
  4. FAIL        Anything else. A failing file is additionally reported with: vendor-marker hits (marker NAMES only),
                 size over 256 KB, bar-shaped payload. These are REPORTS on failing files only, so a synthetic,
                 FMP-shaped fixture with a verified generator passes even though it mentions "fmp".

USAGE
  python tools/fixture_provenance_guard.py                    # check HEAD^1..HEAD (a PR merge / merge-group commit)
  python tools/fixture_provenance_guard.py --base B --head H  # check an explicit range
  python tools/fixture_provenance_guard.py --needs-generators # print true/false: must generator deps be installed?
  python tools/fixture_provenance_guard.py --record PATH... --reason TEXT [--licence-row ROW]
                                                              # add/refresh allow-list rows from the working tree
  python tools/fixture_provenance_guard.py --local-unisolated-generators   # LOCAL ONLY (non-Linux dev boxes):
                                                              # run generators without network isolation
  python tools/fixture_provenance_guard.py --check-allowlist  # every row still matches the tree (slow, ~1 GB read)
  python tools/fixture_provenance_guard.py --bootstrap        # write the initial allow-list (refuses to overwrite)

Exit codes: 0 pass, 1 a file failed, 2 the guard could not decide (fails closed). Standard library only.
"""
from __future__ import annotations

import argparse
import dataclasses
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ALLOW_PATH = "tools/fixture_provenance_allow.tsv"
MANIFEST_PATH = "tools/fixture_generators.json"
MANIFEST_SCHEMA = "uct.fixture-generators/v1"
GRANDFATHER_PREFIX = "grandfathered@"
SIZE_REPORT = 256 * 1024
GENERATOR_MAX_BYTES = 128 * 1024
BAR_ROWS = 50                     # >= this many OHLC rows is a bar payload (108 of 163 real uct_* fixtures hold 50-200)
GROWTH_CAP = 1.25                 # a grandfathered refresh may grow by at most 25 % without a register row
GEN_MAX_NUMERIC_LITERALS = 1000
GEN_MAX_STRING_LITERAL = 4096
GEN_MAX_DISPLAY_ELEMENTS = 500
REASON_MAX = 200
REGISTER_PATH = "docs/terminal-research/09-security-licensing-cost/licensing-register.md"
_REGISTER_ROW = re.compile(r"^\| \*{0,2}([A-Z]+-\d+[a-z]?)\*{0,2} \|", re.M)
PARSE_CAP = 64 * 1024 * 1024
GENERATOR_TIMEOUT_S = 180

#: Code and prose inside fixture folders is reviewed as code; everything else there is data.
CODE_EXT = {".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".md"}
CODE_NAMES = {".gitignore", ".gitkeep", ".gitattributes"}
#: Outside fixture folders (docs/**, tests/**), only these extensions are data.
DATA_EXT = {".json", ".jsonl", ".ndjson", ".csv", ".tsv", ".gz", ".zip", ".parquet", ".xml", ".pine", ".xlsx",
            ".xls", ".bin", ".npz", ".npy", ".pkl", ".pickle", ".feather", ".arrow", ".sqlite", ".db", ".atom",
            ".htm", ".html"}
_FIXTURE_DIR_RES = (
    re.compile(r"^tests/(?:.+/)?(?:fixtures|testdata)/"),
    re.compile(r"(?:^|/)__fixtures__/"),
    re.compile(r"^corpus/"),
    re.compile(r"^api/data/"),
    re.compile(r"^api/(?:.+/)?(?:fixtures|testdata)/"),
)
_DATA_EXT_ROOTS = ("docs/", "tests/")
#: The guard's own policy files are reviewed as code (they are outside every scope root anyway).
_POLICY_FILES = {ALLOW_PATH, MANIFEST_PATH}

#: Report-only marker NAMES (case-insensitive substring over path and content). Printed by name, never in context.
VENDOR_MARKERS = ("tradingview", "tv-capture", "captureid", "api.polygon.io", "polygon", "massive",
                  "financialmodelingprep", "fmp", "yfinance", "yahoo", "finviz", "deepvue", "mcclellan", "ice bofa",
                  "baml", "barchart", "benzinga", "zacks")
#: The distinctive subset: no English word collides with these, so they also veto rule 3 (an SEC filing's prose can
#: say "massive" or "polygon"; it never says "financialmodelingprep").
VENDOR_MARKERS_STRICT = ("tradingview", "tv-capture", "captureid", "api.polygon.io", "financialmodelingprep",
                         "yfinance", "finviz", "deepvue", "barchart.com", "benzinga", "zacks")
_OHLC_KEYSETS = ({"o", "h", "l", "c"}, {"open", "high", "low", "close"})
_SYNTH_NOTE_KEYS = ("_note", "_meta", "_comment", "_provenance")
#: G5 backstop exemptions: code-config files by NAME (any folder), plus the guard's policy files by PATH.
BACKSTOP_EXEMPT_NAMES = ("package.json", "package-lock.json", "npm-shrinkwrap.json", "composer.json", "composer.lock",
                         "deno.json", "deno.lock", "bun.lockb", "renovate.json", ".prettierrc.json", "jsconfig.json",
                         "manifest.webmanifest")
BACKSTOP_EXEMPT_GLOBS = ("tsconfig*.json", "jsconfig*.json", ".eslintrc*.json", "eslint.config.*", "vite.config.*",
                         "vitest.config.*", "*.lock", "babel.config.json", ".babelrc.json", "wrangler.json",
                         "wrangler.jsonc")
BACKSTOP_EXEMPT_PATHS = frozenset({ALLOW_PATH, MANIFEST_PATH})


class GuardError(RuntimeError):
    """The guard cannot decide. Exit 2: CI goes red (fails closed)."""


# ----------------------------------------------------------------------------------------------------------- scope

def in_scope(path: str) -> bool:
    """The DATA SCOPE, stated once. Fixture folders: every file but code/prose. docs/** and tests/**: data extensions."""
    if path in _POLICY_FILES:
        return False
    name = path.rsplit("/", 1)[-1]
    ext = os.path.splitext(name)[1].lower()
    if any(rx.search(path) for rx in _FIXTURE_DIR_RES):
        return not (ext in CODE_EXT or name in CODE_NAMES)
    if path.startswith(_DATA_EXT_ROOTS):
        return ext in DATA_EXT
    return False


# ------------------------------------------------------------------------------------------------------------- git

def _git(repo: Path, *args: str, binary: bool = False, check: bool = True):
    proc = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, timeout=600)
    if check and proc.returncode != 0:
        raise GuardError(f"git {args[0]} failed (rc={proc.returncode})")
    return proc.stdout if binary else proc.stdout.decode("utf-8", "surrogateescape")


class Blobs:
    """`git cat-file --batch` reader: read(rev, path) -> bytes | None. Bytes are the committed blob (no eol filter)."""

    def __init__(self, repo: Path):
        self._p = subprocess.Popen(["git", "-C", str(repo), "cat-file", "--batch"],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self._cache: dict[tuple[str, str], bytes | None] = {}

    def read(self, rev: str, path: str) -> bytes | None:
        key = (rev, path)
        if key in self._cache:
            return self._cache[key]
        if "\n" in path:
            raise GuardError("a path with a newline cannot be checked")
        self._p.stdin.write(f"{rev}:{path}\n".encode("utf-8", "surrogateescape"))
        self._p.stdin.flush()
        header = self._p.stdout.readline().decode("utf-8", "surrogateescape").rstrip("\n")
        parts = header.split(" ")
        if len(parts) == 2 and parts[1] == "missing":
            data = None
        elif len(parts) == 3 and parts[1] == "blob":
            size = int(parts[2])
            data = self._p.stdout.read(size)
            self._p.stdout.read(1)
        elif len(parts) == 3:              # a tree or submodule at that path: not a file
            self._p.stdout.read(int(parts[2]) + 1)
            data = None
        else:
            raise GuardError("unexpected cat-file reply")
        if len(self._cache) < 4096 and (data is None or len(data) < 8 * 1024 * 1024):
            self._cache[key] = data
        return data

    def close(self) -> None:
        try:
            self._p.stdin.close()
            self._p.wait(timeout=30)
        except Exception:
            self._p.kill()


@dataclasses.dataclass(frozen=True)
class Change:
    status: str          # A, M, R, T
    path: str            # the path at head
    old: str | None      # the path at base (M/R/T)


def diff(repo: Path, base: str, head: str) -> list[Change]:
    out = _git(repo, "diff", "--no-ext-diff", "--no-textconv", "--name-status", "-z", "-M", "--diff-filter=AMRT",
               base, head)
    toks = out.split("\0")
    changes, i = [], 0
    while i < len(toks) and toks[i]:
        st = toks[i]
        if st[0] == "R":
            changes.append(Change("R", toks[i + 2], toks[i + 1]))
            i += 3
        else:
            changes.append(Change(st[0], toks[i + 1], toks[i + 1] if st[0] in "MT" else None))
            i += 2
    return changes


# ------------------------------------------------------------------------------------------------ allow-list/manifest

@dataclasses.dataclass(frozen=True)
class AllowRow:
    sha256: str
    path: str
    reason: str
    licence_row: str


def parse_allow(text: str | None) -> dict[str, AllowRow]:
    """TSV: `sha256<TAB>path<TAB>reason<TAB>licenceRow`. `#` lines are comments. Sorted by path, one row per path."""
    rows: dict[str, AllowRow] = {}
    if text is None:
        return rows
    for n, line in enumerate(text.splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        cols = line.split("\t")
        if len(cols) != 4 or not re.fullmatch(r"[0-9a-f]{64}", cols[0]) or not cols[1] or not cols[2].strip():
            raise GuardError(f"{ALLOW_PATH}: malformed row at line {n}")
        if cols[1] in rows:
            raise GuardError(f"{ALLOW_PATH}: duplicate path at line {n}")
        if len(cols[2]) > REASON_MAX or len(cols[3]) > 40:
            raise GuardError(f"{ALLOW_PATH}: reason/licenceRow too long at line {n} (rows are metadata, not data)")
        rows[cols[1]] = AllowRow(cols[0], cols[1], cols[2], cols[3])
    return rows


def render_allow(rows: dict[str, AllowRow]) -> str:
    head = [
        "# Fixture provenance allow-list (tools/fixture_provenance_guard.py rule 2). METADATA ONLY: path + sha256.",
        "# Columns: sha256<TAB>path<TAB>reason<TAB>licenceRow. A row authorises that exact path at that exact sha256.",
        "# `grandfathered@<sha>` rows are the bootstrap debt list: it may only shrink. A new or changed row needs a",
        "# reason of its own (and the licensing-register row when the bytes are third-party). Edit with --record.",
    ]
    body = [f"{r.sha256}\t{r.path}\t{r.reason}\t{r.licence_row}" for r in sorted(rows.values(), key=lambda r: r.path)]
    return "\n".join(head + body) + "\n"


@dataclasses.dataclass
class Manifest:
    generators: list[dict]
    config_files: dict[str, dict]
    sec_dirs: tuple[str, ...]

    @property
    def outputs(self) -> dict[str, str]:
        return {o: g["id"] for g in self.generators for o in g["outputs"]}

    @property
    def scripts(self) -> dict[str, str]:
        return {g["command"][0]: g["id"] for g in self.generators}


def parse_manifest(text: str | None) -> Manifest:
    if text is None:
        return Manifest([], {}, ())
    try:
        doc = json.loads(text)
    except ValueError:
        raise GuardError(f"{MANIFEST_PATH}: not JSON") from None
    if doc.get("schema") != MANIFEST_SCHEMA:
        raise GuardError(f"{MANIFEST_PATH}: schema is not {MANIFEST_SCHEMA}")
    gens, seen_ids, seen_out = [], set(), set()
    for g in doc.get("generators", []):
        gid, cmd, outs, needs = g.get("id"), g.get("command"), g.get("outputs"), g.get("needs")
        ok = (isinstance(gid, str) and gid and isinstance(cmd, list) and cmd and all(isinstance(c, str) for c in cmd)
              and cmd[0].startswith("tests/") and cmd[0].endswith(".py") and isinstance(outs, list) and outs
              and isinstance(needs, list) and needs and all(isinstance(n, str) and n and not n.endswith("/")
                                                              for n in needs))
        if not ok:
            raise GuardError(f"{MANIFEST_PATH}: generator entry {gid!r} malformed (id, command[tests/**.py, ...], "
                             "outputs, needs[files only])")
        if gid in seen_ids or seen_out & set(outs):
            raise GuardError(f"{MANIFEST_PATH}: generator {gid!r} repeats an id or an output")
        seen_ids.add(gid)
        seen_out |= set(outs)
        gens.append({"id": gid, "command": cmd, "outputs": list(outs), "needs": list(needs)})
    cfg = {}
    for c in doc.get("configFiles", []):
        if not (isinstance(c.get("path"), str) and isinstance(c.get("maxBytes"), int) and c.get("reason")
                and set(c.get("allowMarkers", [])) <= set(VENDOR_MARKERS_STRICT)):
            raise GuardError(f"{MANIFEST_PATH}: configFiles entry malformed")
        cfg[c["path"]] = c
    sec = tuple(d if d.endswith("/") else d + "/" for d in doc.get("publicDomain", {}).get("secDirs", []))
    return Manifest(gens, cfg, sec)


# ------------------------------------------------------------------------------------------------- content probes

def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _decoded(path: str, data: bytes) -> tuple[str, bytes]:
    """(inner name, bytes) with one layer of gzip removed, capped. Never raises."""
    if path.lower().endswith(".gz"):
        try:
            with gzip.GzipFile(fileobj=io.BytesIO(data)) as gz:
                return path[:-3], gz.read(PARSE_CAP)
        except Exception:
            return path, b""
    return path, data[:PARSE_CAP]


def _json(data: bytes):
    try:
        return json.loads(data.decode("utf-8-sig"))
    except Exception:
        return None


def claims_synthetic(path: str, data: bytes) -> bool:
    name, body = _decoded(path, data)
    doc = _json(body) if name.lower().endswith(".json") else None
    if isinstance(doc, dict):
        if doc.get("synthetic") is True:
            return True
        for k in _SYNTH_NOTE_KEYS:
            v = doc.get(k)
            if isinstance(v, str) and v.lstrip().upper().startswith("SYNTHETIC"):
                return True
            if isinstance(v, dict) and v.get("synthetic") is True:
                return True
        return False
    first = body.split(b"\n", 1)[0].strip().lower()
    return first.startswith((b"# synthetic", b"// synthetic", b"#synthetic"))


def vendor_markers(path: str, data: bytes, markers=VENDOR_MARKERS) -> list[str]:
    _, body = _decoded(path, data)
    hay = path.lower().encode() + b"\n" + body.lower()
    return [m for m in markers if m.encode() in hay]


def _rowkeys(row) -> set[str]:
    return {str(k).lower() for k in row} if isinstance(row, dict) else set()


def _is_bar_rows(seq) -> bool:
    if not isinstance(seq, list) or len(seq) < BAR_ROWS:
        return False
    sample = seq[:50]
    if all(isinstance(r, dict) for r in sample):
        return sum(any(ks <= _rowkeys(r) for ks in _OHLC_KEYSETS) for r in sample) >= 0.8 * len(sample)
    if all(isinstance(r, list) and 5 <= len(r) <= 8 for r in sample):
        return all(all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in r[1:5]) for r in sample)
    return False


def _walk_bars(node, depth: int = 0) -> bool:
    if depth > 6:
        return False
    if _is_bar_rows(node):
        return True
    if isinstance(node, dict):
        keys = {str(k).lower(): v for k, v in node.items()}
        for ks in _OHLC_KEYSETS:
            if ks <= set(keys) and all(isinstance(keys[k], list) and len(keys[k]) >= BAR_ROWS for k in ks):
                return True
        return any(_walk_bars(v, depth + 1) for v in node.values() if isinstance(v, (dict, list)))
    if isinstance(node, list):
        return any(_walk_bars(v, depth + 1) for v in node[:200] if isinstance(v, (dict, list)))
    return False


def bar_shaped(path: str, data: bytes) -> bool:
    name, body = _decoded(path, data)
    low = name.lower()
    if low.endswith(".json"):
        return _walk_bars(_json(body))
    if low.endswith((".jsonl", ".ndjson")):
        rows = [_json(line) for line in body.splitlines()[:BAR_ROWS + 51] if line.strip()]
        return _is_bar_rows(rows)
    if low.endswith((".csv", ".tsv", ".txt")):
        lines = body.splitlines()
        if len(lines) - 1 < BAR_ROWS:
            return False
        header = {c.decode("utf-8", "replace").strip().strip('"').lower() for c in re.split(rb"[,\t;]", lines[0])}
        return any(ks <= header for ks in _OHLC_KEYSETS)
    return False


_XML_ROOT = re.compile(rb"<(?!\?|!)([A-Za-z_][\w.:-]*)")
_SEC_XML_ROOTS = {b"ownershipdocument", b"informationtable", b"edgarsubmission", b"xbrl", b"xbrli:xbrl"}


def sec_structure(path: str, data: bytes) -> bool:
    """Does the content have the structure of an SEC EDGAR / data.sec.gov document? (Structure, not a keyword.)"""
    name, body = _decoded(path, data)
    low = name.lower()
    if low.endswith(".xml"):
        m = _XML_ROOT.search(body[:4096])
        return bool(m) and m.group(1).lower() in _SEC_XML_ROOTS
    if low.endswith((".htm", ".html")):
        head = body[:65536].lower()
        if b"http://www.xbrl.org/2013/inlinexbrl" in head or b"<sec-document" in head or b"<sec-header" in head:
            return True
        # An EDGAR document excerpt: the file is NAMED by its accession number (##########-##-######) and is HTML.
        return bool(_ACCESSION.search(name.rsplit("/", 1)[-1])) and b"<html" in head
    if low.endswith(".atom"):
        head = body[:8192].lower()
        return b"<feed" in head and b"sec.gov" in head
    if low.endswith(".json"):
        doc = _json(body)
        if isinstance(doc, dict):
            # data.sec.gov shapes, at the top level or one wrapper level down ({"companyfacts": {...}, "source": ...})
            return _sec_json(doc) or any(_sec_json(v) for v in doc.values() if isinstance(v, dict))
    return False


_ACCESSION = re.compile(r"(?<!\d)\d{10}-\d{2}-\d{6}(?!\d)")


def _sec_json(doc: dict) -> bool:
    k = set(doc)
    if {"cik", "entityName", "facts"} <= k or {"cik", "name", "filings"} <= k:
        return True                                    # companyfacts / submissions
    if {"accessionNumber", "filingDate", "form"} <= k:
        return True                                    # a submissions `filings.recent` page (parallel arrays)
    vals = list(doc.values())[:20]
    return bool(vals) and all(isinstance(v, dict) and {"cik_str", "ticker", "title"} <= set(v) for v in vals)


# ------------------------------------------------------------------------------------------- G4/G5/G3 helpers

def backstop_exempt(path: str) -> bool:
    import fnmatch
    name = path.rsplit("/", 1)[-1]
    return (path in BACKSTOP_EXEMPT_PATHS or name in BACKSTOP_EXEMPT_NAMES
            or any(fnmatch.fnmatchcase(name, pat) for pat in BACKSTOP_EXEMPT_GLOBS))


def backstop_subject(path: str) -> bool:
    """G5: a data-extension file OUTSIDE the data scope (inside it the full rules apply)."""
    ext = os.path.splitext(path)[1].lower()
    return not in_scope(path) and ext in DATA_EXT and not backstop_exempt(path)


def backstop_problems(path: str, data: bytes, cfg: dict | None = None) -> list[str]:
    """G5 checks. A manifest `configFiles` entry for an out-of-scope path raises the size cap to its `maxBytes` and
    may name `allowMarkers` (marker NAMES its own content legitimately carries); bar shape is always checked."""
    out = []
    cap = cfg["maxBytes"] if cfg else SIZE_REPORT
    if len(data) > cap:
        out.append(f"size>{SIZE_REPORT // 1024}KB" if not cfg else "size>maxBytes")
    if bar_shaped(path, data):
        out.append("bar-shaped")
    allowed = set(cfg.get("allowMarkers", ())) if cfg else set()
    hits = [m for m in vendor_markers(path, data, VENDOR_MARKERS_STRICT) if m not in allowed]
    if hits:
        out.append("vendor-markers:" + ",".join(hits))
    return out


def source_problems(source: bytes, *, markers: bool) -> list[str]:
    """G4: refuse generator source that could be smuggling a payload. Names only."""
    import ast
    problems = []
    if markers:
        hits = vendor_markers("", source, VENDOR_MARKERS_STRICT)
        if hits:
            problems.append("source-vendor-markers:" + ",".join(hits))
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return problems + ["source-does-not-parse"]
    numbers, long_str, big_display = 0, 0, 0
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant):
            v = node.value
            if isinstance(v, (int, float, complex)) and not isinstance(v, bool):
                numbers += 1
            elif isinstance(v, (str, bytes)) and len(v) > GEN_MAX_STRING_LITERAL:
                long_str += 1
        elif isinstance(node, (ast.List, ast.Tuple, ast.Set)) and len(node.elts) > GEN_MAX_DISPLAY_ELEMENTS:
            big_display += 1
        elif isinstance(node, ast.Dict) and len(node.keys) > GEN_MAX_DISPLAY_ELEMENTS:
            big_display += 1
    if numbers > GEN_MAX_NUMERIC_LITERALS:
        problems.append(f"source-numeric-literals>{GEN_MAX_NUMERIC_LITERALS}")
    if long_str:
        problems.append(f"source-string-literal>{GEN_MAX_STRING_LITERAL}B")
    if big_display:
        problems.append(f"source-container>{GEN_MAX_DISPLAY_ELEMENTS}-elements")
    return problems


def register_ids(text: str | None) -> set[str]:
    """Row ids of the licensing register: the first cell of a table row (`| T-14 |`, `| **ESC-05** |`)."""
    return set(_REGISTER_ROW.findall(text or ""))


# ------------------------------------------------------------------------------------------- G2: network isolation

ISOLATE_REQUIRE = "require"
ISOLATE_NONE = "none"           # Python API / --local-unisolated-generators only; the CLI refuses it under CI
_NET_PROBE = ("import socket,sys\n"
              "try:\n socket.create_connection(('1.1.1.1', 53), timeout=3).close()\n"
              "except OSError:\n sys.exit(0)\n"
              "sys.exit(3)\n")


def isolation_prefix(mode: str, python: str) -> list[str]:
    """The argv prefix that runs a generator with NO network. Probed before use; raises (fail closed) when it
    cannot be established."""
    if mode == ISOLATE_NONE:
        return []
    if mode != ISOLATE_REQUIRE:
        raise GuardError(f"unknown isolation mode {mode!r}")
    if not sys.platform.startswith("linux"):
        raise GuardError("generators must run with the network disabled and this platform has no `unshare`; "
                         "locally, pass --local-unisolated-generators (refused in CI)")
    unshare = shutil.which("unshare")
    if not unshare:
        raise GuardError("network isolation unavailable: `unshare` not found")
    prefix = [unshare, "--user", "--map-root-user", "--net", "--"]
    try:
        probe = subprocess.run([*prefix, python, "-c", _NET_PROBE], capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        raise GuardError("network isolation unavailable: the unshare probe did not run") from None
    if probe.returncode != 0:
        raise GuardError(f"network isolation unavailable: the probe returned {probe.returncode}")
    return prefix


def _generator_env(scratch: Path) -> dict[str, str]:
    """A minimal environment: no tokens, no workspace paths, no proxies."""
    keep = ("PATH", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "LANG", "LC_ALL")
    env = {k: os.environ[k] for k in keep if k in os.environ}
    env.update({"HOME": str(scratch), "USERPROFILE": str(scratch), "TMPDIR": str(scratch), "TEMP": str(scratch),
                "TMP": str(scratch), "PYTHONDONTWRITEBYTECODE": "1", "PYTHONHASHSEED": "0"})
    return env


# ------------------------------------------------------------------------------------------------ generator runner

def _export(repo: Path, rev: str, paths: list[str], dest: Path) -> None:
    """Materialise `paths` at `rev` into `dest` via `git archive` (works in a blobless clone; never touches HEAD)."""
    proc = subprocess.run(["git", "-C", str(repo), "archive", "--format=tar", rev, "--", *paths],
                          capture_output=True, timeout=600)
    if proc.returncode != 0:
        raise GuardError("git archive failed for a generator's `needs`")
    with tarfile.open(fileobj=io.BytesIO(proc.stdout), mode="r:") as tar:
        if hasattr(tarfile, "data_filter"):
            tar.extractall(dest, filter="data")
        else:                                                        # pragma: no cover - old Pythons
            for m in tar.getmembers():
                if m.name.startswith(("/", "..")) or ".." in m.name.split("/"):
                    raise GuardError("unsafe archive member")
            tar.extractall(dest)


def needs_problems(manifest: Manifest, rev: str, blobs: Blobs, changed: frozenset = frozenset()) -> dict[str, list[str]]:
    """G1 + G4 per generator id. `needs` may hold only: a declared generator script, a DECLARED output, or Python
    source outside the data scope (an import). Anything else is a repo file being copied into "synthetic"."""
    scripts, outputs = set(manifest.scripts), set(manifest.outputs)
    out: dict[str, list[str]] = {}
    for g in manifest.generators:
        probs = []
        for n in g["needs"]:
            if n in scripts or n in outputs:
                continue
            if not (n.endswith(".py") and not in_scope(n)):
                probs.append(f"needs-undeclared-file:{n}")
                continue
            src = blobs.read(rev, n)
            if src is None:
                probs.append(f"needs-missing:{n}")
            elif n in changed:
                probs += [f"{x}:{n}" for x in source_problems(src, markers=False)]
        sblob = blobs.read(rev, g["command"][0])
        if sblob is None:
            probs.append("generator-missing")
        else:
            if len(sblob) > GENERATOR_MAX_BYTES:
                probs.append("generator-too-large")
            probs += source_problems(sblob, markers=True)
        out[g["id"]] = probs
    return out


def verify_generators(repo: Path, rev: str, manifest: Manifest, blobs: Blobs, python: str = sys.executable,
                      isolation: str = ISOLATE_REQUIRE, changed: frozenset = frozenset()) -> dict[str, str]:
    """Run EVERY declared generator, in manifest order, in ONE scratch export of `rev`, with the network disabled;
    compare each declared output with its committed blob. Returns {output path: "ok" | reason}. Generator
    stdout/stderr are discarded, never shown (a failing generator could echo data). A generator refused by G1/G4 is
    not run at all, and every generator after it in a chain reads from a scratch tree without its outputs."""
    results: dict[str, str] = {}
    refused = needs_problems(manifest, rev, blobs, changed)
    prefix = isolation_prefix(isolation, python)         # raises (fail closed) before anything runs
    scratch = Path(tempfile.mkdtemp(prefix="fixture-provenance-"))
    try:
        needs = sorted({p for g in manifest.generators if not refused[g["id"]]
                        for p in g["needs"] + [g["command"][0]]})
        present = [p for p in needs if blobs.read(rev, p) is not None]
        if present:
            _export(repo, rev, present, scratch)
        # The committed outputs must NOT be in the scratch tree: a generator that writes nothing would otherwise
        # "reproduce" them. Chained generators (one reads another's output) read the REGENERATED file.
        for out in manifest.outputs:
            target = scratch / out
            if target.is_file():
                target.unlink()
            target.parent.mkdir(parents=True, exist_ok=True)
        env = _generator_env(scratch)
        for g in manifest.generators:
            if refused[g["id"]]:
                results.update({o: "generator-refused(" + ";".join(refused[g["id"]]) + ")" for o in g["outputs"]})
                continue
            try:
                proc = subprocess.run([*prefix, python, "-E", "-s", *g["command"]], cwd=scratch, env=env,
                                      stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL, timeout=GENERATOR_TIMEOUT_S)
                rc = proc.returncode
            except subprocess.TimeoutExpired:
                rc = "timeout"
            for out in g["outputs"]:
                if rc != 0:
                    results[out] = f"generator-failed(rc={rc})"
                    continue
                produced = scratch / out
                committed = blobs.read(rev, out)
                if committed is None:
                    results[out] = "output-not-committed"
                elif not produced.is_file():
                    results[out] = "generator-did-not-write-it"
                elif produced.read_bytes() != committed:
                    results[out] = "generator-output-differs"
                else:
                    results[out] = "ok"
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    return results


# ------------------------------------------------------------------------------------------------------- evaluate

@dataclasses.dataclass
class Verdict:
    path: str
    status: str
    passed: bool
    rule: str                                    # the rule that passed it, or "fail"
    reasons: list[str] = dataclasses.field(default_factory=list)
    flags: list[str] = dataclasses.field(default_factory=list)


@dataclasses.dataclass
class Report:
    base: str
    head: str
    verdicts: list[Verdict]
    policy_errors: list[str]
    notes: list[str]

    @property
    def ok(self) -> bool:
        return not self.policy_errors and all(v.passed for v in self.verdicts)


def generator_run_needed(changes: list[Change], manifest: Manifest, manifest_changed: bool) -> bool:
    touched = {c.path for c in changes} | {c.old for c in changes if c.old}
    needs = {n for g in manifest.generators for n in g["needs"]}
    return bool(manifest.generators) and (manifest_changed or bool(touched & (set(manifest.outputs)
                                                                             | set(manifest.scripts) | needs)))


def evaluate(repo: Path, base: str, head: str, *, python: str = sys.executable,
             base_allow: dict[str, AllowRow] | None = None, head_allow: dict[str, AllowRow] | None = None,
             manifest: Manifest | None = None, run_generators: bool = True,
             isolation: str = ISOLATE_REQUIRE) -> Report:
    """The whole decision for base..head. The `*_allow` / `manifest` overrides exist for replays and tests."""
    blobs = Blobs(repo)
    try:
        base = _git(repo, "rev-parse", "--verify", base + "^{commit}").strip()
        head = _git(repo, "rev-parse", "--verify", head + "^{commit}").strip()
        changes = diff(repo, base, head)
        base_allow_text = blobs.read(base, ALLOW_PATH)
        if base_allow is None:
            base_allow = parse_allow(None if base_allow_text is None else base_allow_text.decode("utf-8"))
        if head_allow is None:
            t = blobs.read(head, ALLOW_PATH)
            head_allow = parse_allow(None if t is None else t.decode("utf-8"))
        manifest_changed = blobs.read(base, MANIFEST_PATH) != blobs.read(head, MANIFEST_PATH)
        if manifest is None:
            t = blobs.read(head, MANIFEST_PATH)
            manifest = parse_manifest(None if t is None else t.decode("utf-8"))
        bootstrap = base_allow_text is None

        policy_errors, notes = [], []
        # Allow-list rows this diff introduces or changes must state their own reason.
        changed_rows = {p: r for p, r in head_allow.items() if base_allow.get(p) != r}
        for p, r in sorted(changed_rows.items()):
            if r.reason.startswith(GRANDFATHER_PREFIX) and not bootstrap:
                policy_errors.append(f"allowlist-row-reuses-bootstrap-reason {p}")
        gf_base = sum(r.reason.startswith(GRANDFATHER_PREFIX) for r in base_allow.values())
        gf_head = sum(r.reason.startswith(GRANDFATHER_PREFIX) for r in head_allow.values())
        if not bootstrap and gf_head > gf_base:
            policy_errors.append(f"grandfathered-rows-grew {gf_base}->{gf_head}")
        # G3: what each changed row is allowed to authorise.
        # Read at BASE: a row id the same change adds to the register cannot authorise that change's own data.
        ids = register_ids((blobs.read(base, REGISTER_PATH) or b"").decode("utf-8", "replace"))
        renamed_from = {c.path: c.old for c in changes if c.status == "R"}
        row_state: dict[str, str] = {}
        for p, r in sorted(changed_rows.items()):
            if bootstrap and r.reason.startswith(GRANDFATHER_PREFIX):
                row_state[p] = "ok"
                continue
            if r.licence_row in ids:
                row_state[p] = "ok"
                continue
            prev = base_allow.get(p)
            src = renamed_from.get(p)
            if (prev is None and src in base_allow and base_allow[src].reason.startswith(GRANDFATHER_PREFIX)
                    and base_allow[src].sha256 == r.sha256):
                row_state[p] = "ok"                       # a pure move of a grandfathered row: no new bytes
                continue
            if prev is not None and prev.reason.startswith(GRANDFATHER_PREFIX):
                old, new = blobs.read(base, p), blobs.read(head, p)
                why = []
                if old is None or new is None:
                    why.append("no-base-or-head-content")
                else:
                    if vendor_markers(p, new, VENDOR_MARKERS_STRICT):
                        why.append("vendor-marker")
                    if bar_shaped(p, new):
                        why.append("bar-shaped")
                    if len(new) > GROWTH_CAP * max(len(old), 1):
                        why.append("grew>25%")
                row_state[p] = ("refresh-needs-register-row(" + ",".join(why) + ")") if why else "ok"
            else:
                row_state[p] = "new-row-needs-register-row-id"
        bad_rows = {p: st for p, st in row_state.items() if st != "ok"}
        for p, st in sorted(bad_rows.items()):
            policy_errors.append(f"allowlist-row-{st} {p}")
        if changed_rows:
            notes.append(f"allow-list rows added/changed by this diff: {len(changed_rows)}")
        removed = sorted(set(base_allow) - set(head_allow))
        if removed:
            notes.append(f"allow-list rows removed by this diff: {len(removed)}")

        gen_results: dict[str, str] = {}
        if run_generators and generator_run_needed(changes, manifest, manifest_changed):
            touched = frozenset({c.path for c in changes})
            gen_results = verify_generators(repo, head, manifest, blobs, python=python, isolation=isolation,
                                            changed=touched)
            for out, res in sorted(gen_results.items()):
                if res != "ok":
                    # A declared output that does not reproduce fails even when this diff did not touch it: the
                    # generator or the manifest changed under it.
                    if not any(c.path == out for c in changes):
                        policy_errors.append(f"declared-output-does-not-reproduce {out} ({res})")

        verdicts = []
        backstop_checked = 0
        for c in changes:
            if not in_scope(c.path):
                # G5: the repo-wide backstop for data files outside the scope.
                if backstop_subject(c.path):
                    data = blobs.read(head, c.path)
                    if data is None:
                        continue
                    backstop_checked += 1
                    probs = backstop_problems(c.path, data, manifest.config_files.get(c.path))
                    if probs:
                        verdicts.append(Verdict(c.path, c.status, False, "fail", ["backstop-out-of-scope-data"], probs))
                continue
            data = blobs.read(head, c.path)
            if data is None:                      # a submodule/tree: nothing to read
                continue
            v = Verdict(c.path, c.status, False, "fail")
            sha = _sha(data)
            claim = claims_synthetic(c.path, data)
            # Rule 1: synthetic, proven by its declared generator.
            if c.path in manifest.outputs:
                res = gen_results.get(c.path, "generator-not-run")
                if res == "ok":
                    v.passed, v.rule = True, f"synthetic({manifest.outputs[c.path]})"
                    verdicts.append(v)
                    continue
                v.reasons.append(f"synthetic-not-reproduced({res})")
            elif claim:
                v.reasons.append("synthetic-claim-without-declared-generator")
            if claim or c.path in manifest.outputs:
                # A synthetic claim is verified or refused; never laundered through the allow-list or rule 3.
                _flags(v, c.path, data)
                verdicts.append(v)
                continue
            # Rule 2: allow-listed at this exact sha256.
            row = head_allow.get(c.path)
            if row is not None and row.sha256 == sha:
                introduced = base_allow.get(c.path) != row
                if c.status in ("A", "R") and not introduced:
                    v.reasons.append("allowlist-row-not-introduced-by-this-diff")
                elif c.path in bad_rows:
                    v.reasons.append(f"allowlist-{bad_rows[c.path]}")
                else:
                    v.passed, v.rule = True, "allowlist"
                    if c.status == "R" and c.old in head_allow:
                        notes.append(f"renamed-but-old-row-kept {c.old}")
                    verdicts.append(v)
                    continue
            elif row is not None:
                v.reasons.append("allowlist-sha256-mismatch")
            elif c.status == "R" and c.old in base_allow and base_allow[c.old].sha256 == sha:
                v.reasons.append("renamed-allowlisted-file-row-not-moved")
            else:
                v.reasons.append("not-allowlisted")
            # Rule 3: SEC public domain.
            if any(c.path.startswith(d) for d in manifest.sec_dirs):
                if (sec_structure(c.path, data) and not vendor_markers(c.path, data, VENDOR_MARKERS_STRICT)
                        and not bar_shaped(c.path, data)):
                    v.passed, v.rule, v.reasons = True, "sec-public-domain", []
                    verdicts.append(v)
                    continue
                v.reasons.append("in-sec-dir-but-not-sec-structured")
            # Config: our own catalogs/flags, exact paths only.
            cfg = manifest.config_files.get(c.path)
            if cfg is not None:
                if len(data) <= cfg["maxBytes"] and not bar_shaped(c.path, data):
                    v.passed, v.rule, v.reasons = True, "config-file", []
                    verdicts.append(v)
                    continue
                v.reasons.append("config-file-over-maxBytes-or-bar-shaped")
            _flags(v, c.path, data)
            verdicts.append(v)
        if backstop_checked:
            notes.append(f"backstop (out-of-scope data files) checked: {backstop_checked}")
        return Report(base, head, verdicts, policy_errors, notes)
    finally:
        blobs.close()


def _flags(v: Verdict, path: str, data: bytes) -> None:
    hits = vendor_markers(path, data)
    if hits:
        v.flags.append("vendor-markers:" + ",".join(hits))
    if len(data) > SIZE_REPORT:
        v.flags.append(f"size>{SIZE_REPORT // 1024}KB")
    if bar_shaped(path, data):
        v.flags.append("bar-shaped-without-generator")


def print_report(r: Report, out=None) -> None:
    out = out or sys.stdout
    fails = [v for v in r.verdicts if not v.passed]
    print(f"fixture-provenance: base={r.base[:12]} head={r.head[:12]} in-scope={len(r.verdicts)} "
          f"pass={len(r.verdicts) - len(fails)} fail={len(fails)} policy-errors={len(r.policy_errors)}", file=out)
    for v in r.verdicts:
        if v.passed:
            print(f"  PASS {v.status} {v.path}  rule={v.rule}", file=out)
    for v in fails:
        print(f"  FAIL {v.status} {v.path}  reasons={','.join(v.reasons)}"
              + (f"  flags={';'.join(v.flags)}" if v.flags else ""), file=out)
    for e in r.policy_errors:
        print(f"  POLICY {e}", file=out)
    for n in r.notes:
        print(f"  note: {n}", file=out)
    if not r.ok:
        print("How to fix (pick one per file): declare a generator in tools/fixture_generators.json that reproduces "
              "it byte for byte; or, if the bytes are ours or licensed for this, add a reviewed row with "
              "`--record PATH --reason ... --licence-row <register row id, e.g. T-14>` (a small clean refresh of a "
              "grandfathered row may keep `-`); real vendor data goes to the private store, never here.", file=out)


# -------------------------------------------------------------------------------------------------- maintenance

def _tracked_in_scope(repo: Path, rev: str) -> list[str]:
    out = _git(repo, "ls-tree", "-r", "-z", "--name-only", rev)
    return sorted(p for p in out.split("\0") if p and in_scope(p))


def bootstrap(repo: Path, rev: str, manifest: Manifest) -> dict[str, AllowRow]:
    rev_full = _git(repo, "rev-parse", "--verify", rev + "^{commit}").strip()
    reason = GRANDFATHER_PREFIX + rev_full[:10]
    skip = set(manifest.outputs) | set(manifest.config_files)
    rows = {}
    blobs = Blobs(repo)
    try:
        for p in _tracked_in_scope(repo, rev_full):
            if p in skip:
                continue
            data = blobs.read(rev_full, p)
            if data is not None:
                rows[p] = AllowRow(_sha(data), p, reason, "-")
    finally:
        blobs.close()
    return rows


def check_allowlist(repo: Path, rev: str, rows: dict[str, AllowRow]) -> list[str]:
    problems = []
    blobs = Blobs(repo)
    try:
        for p, r in sorted(rows.items()):
            data = blobs.read(rev, p)
            if data is None:
                problems.append(f"stale-row {p}")
            elif _sha(data) != r.sha256:
                problems.append(f"sha256-mismatch {p}")
    finally:
        blobs.close()
    return problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--repo", default=str(ROOT))
    ap.add_argument("--base", default="HEAD^1")
    ap.add_argument("--head", default="HEAD")
    ap.add_argument("--python", default=sys.executable, help="interpreter that runs declared generators")
    ap.add_argument("--needs-generators", action="store_true")
    ap.add_argument("--local-unisolated-generators", action="store_true",
                    help="LOCAL ONLY: run generators WITHOUT network isolation (refused when CI/GITHUB_ACTIONS is set)")
    ap.add_argument("--record", nargs="+", metavar="PATH")
    ap.add_argument("--reason")
    ap.add_argument("--licence-row", default="-")
    ap.add_argument("--check-allowlist", action="store_true")
    ap.add_argument("--bootstrap", action="store_true")
    a = ap.parse_args(argv)
    repo = Path(a.repo)
    try:
        if a.bootstrap:
            target = repo / ALLOW_PATH
            if target.exists():
                print(f"refusing: {ALLOW_PATH} exists; new rows go through --record", file=sys.stderr)
                return 2
            m = parse_manifest((repo / MANIFEST_PATH).read_text(encoding="utf-8"))
            rows = bootstrap(repo, a.head, m)
            target.write_bytes(render_allow(rows).encode("utf-8"))
            print(f"wrote {ALLOW_PATH}: {len(rows)} rows")
            return 0
        if a.record:
            if not a.reason or a.reason.startswith(GRANDFATHER_PREFIX):
                print("--record needs --reason of its own (not the bootstrap reason)", file=sys.stderr)
                return 2
            target = repo / ALLOW_PATH
            rows = parse_allow(target.read_text(encoding="utf-8"))
            for p in a.record:
                rel = Path(p).resolve().relative_to(repo.resolve()).as_posix() if os.path.isabs(p) else p.replace("\\", "/")
                if not in_scope(rel):
                    print(f"not in the data scope, no row needed: {rel}", file=sys.stderr)
                    continue
                rows[rel] = AllowRow(_sha((repo / rel).read_bytes()), rel, a.reason, a.licence_row)
                print(f"recorded {rel}")
            target.write_bytes(render_allow(rows).encode("utf-8"))
            return 0
        if a.check_allowlist:
            rows = parse_allow((repo / ALLOW_PATH).read_text(encoding="utf-8"))
            problems = check_allowlist(repo, a.head, rows)
            for p in problems:
                print(p)
            print(f"allow-list rows={len(rows)} problems={len(problems)}")
            return 1 if problems else 0
        if a.needs_generators:
            blobs = Blobs(repo)
            try:
                base = _git(repo, "rev-parse", "--verify", a.base + "^{commit}").strip()
                head = _git(repo, "rev-parse", "--verify", a.head + "^{commit}").strip()
                t = blobs.read(head, MANIFEST_PATH)
                m = parse_manifest(None if t is None else t.decode("utf-8"))
                changed = blobs.read(base, MANIFEST_PATH) != t
            finally:
                blobs.close()
            print("true" if generator_run_needed(diff(repo, base, head), m, changed) else "false")
            return 0
        isolation = ISOLATE_REQUIRE
        if a.local_unisolated_generators:
            if os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS"):
                print("fixture-provenance: --local-unisolated-generators is refused in CI", file=sys.stderr)
                return 2
            isolation = ISOLATE_NONE
            print("fixture-provenance: WARNING generators run WITHOUT network isolation (local only)", file=sys.stderr)
        report = evaluate(repo, a.base, a.head, python=a.python, isolation=isolation)
        print_report(report)
        return 0 if report.ok else 1
    except GuardError as e:
        print(f"fixture-provenance: cannot decide: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
