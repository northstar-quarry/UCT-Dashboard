"""The BLOCKING half of the mobile lane: a page this pull request changed must render on an iPhone and in the iPad app.

Owner rule, 2026-12-20: what changes on desktop changes on the iPhone, iPad and Android apps, and all of them load
this website. The full-route `mobile webkit audit` stays ADVISORY (it ratchets old debt). This tool decides which
member routes the pull request can have changed, audits ONLY those in WebKit at

    phone390          iPhone, 390 x 844
    ipadApp           the iPad app, portrait 1032 x 1376 (the shell's bridge mocked: the touch tier)
    ipadAppLandscape  the iPad app, landscape 1376 x 1032

and FAILS when a changed route, at any of the three:

  * overflows horizontally (overflowX > 2 px): zero tolerance, today's baseline is 0 on every route;
  * has an uncaught page error;
  * did not measure (the page was not reached, or the touch emulation was lost): an unmeasured page is not a pass;
  * has MORE overlapped controls (`overlapTaps`: a control whose centre point another element covers) or clipped
    controls (`clippedControls`: a control cut off by the screen edge or an overflow-hidden box), or pans further
    sideways inside its own scroller (`pageScrollX`: the app scrolls <main>, so `overflowX` alone reads 0 there), than
    docs/test-data/mobile-webkit/changed-surface-baseline.json records for that route and viewport. A route or
    viewport the baseline does not know (a NEW page) must have zero.

WHICH ROUTES CHANGED. Every `<Route path="/x" element={...}>` in app/src/App.jsx names components; each component's
import, and everything it imports (relative imports, CSS modules included), is that route's file set. A changed file
in a route's set changes that route. A change to the app shell (main.jsx, App.jsx and everything they import
statically: the layout, the nav, contexts, global CSS), to the build (app/index.html, vite.config.js, the lockfile,
app/public) or to this gate's own files changes EVERY auditable route. Tests do not count. Routes with parameters,
public pages and render-only routes are not auditable here (named in the output, advisory).

    python tools/mobile_changed_surface.py routes --base origin/master            # what would be audited, and why
    python tools/mobile_changed_surface.py gate --base <sha> --audit-base http://127.0.0.1:8077 --out DIR
    python tools/mobile_changed_surface.py gate --all ...                         # every auditable route
    python tools/mobile_changed_surface.py judge --report DIR/report.json --routes /a /b   # re-judge a report

Pure-Python graph + judge (tests/test_mobile_changed_surface.py, no browser); `gate` runs tools/mobile_audit.py.
Runbook: docs/runbooks/one-change-everywhere.md.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
APP = REPO / "app"
SRC = APP / "src"
APP_JSX = SRC / "App.jsx"
MAIN_JSX = SRC / "main.jsx"
BASELINE = REPO / "docs" / "test-data" / "mobile-webkit" / "changed-surface-baseline.json"
VIEWPORTS = ("phone390", "ipadApp", "ipadAppLandscape")
OVERFLOW_PX = 2
RATCHETED = ("overlapTaps", "clippedControls", "pageScrollX")
#: import() edges a route's file set may cross (see Graph.closure).
LAZY_HOPS = 2

#: Member routes the sandbox's signed-in admin can open with no parameter and no data. The rest of App.jsx's routes
#: are public, parameterised, redirects or render-only pages for Discord images.
AUDITABLE = (
    "/today", "/morning-wire", "/uct-20", "/breadth", "/charts", "/ai-search", "/calendar", "/screener",
    "/options-flow", "/flow-scoreboard", "/live-massive", "/model-book", "/desk", "/journal", "/journal/notebook",
    "/community", "/portfolio-heat", "/formulas/reference", "/catalysts/history", "/settings", "/support",
)
#: Nested routes App.jsx declares with a relative path inside a parent <Route>: route -> component names.
NESTED = {"/journal/notebook": ("JournalShellSelector", "NotebookSurface")}
#: Files whose change re-audits everything (the build, and this gate itself).
ALL_ROUTE_FILES = (
    "app/index.html", "app/vite.config.js", "app/package.json", "app/package-lock.json",
    "tools/mobile_audit.py", "tools/mobile_changed_surface.py",
    "docs/test-data/mobile-webkit/changed-surface-baseline.json", ".github/workflows/mobile-changed-surface.yml",
)
ALL_ROUTE_PREFIXES = ("app/public/",)
SOURCE_SUFFIXES = (".js", ".jsx", ".ts", ".tsx", ".mjs", ".css")
RESOLVE_TRY = ("", ".js", ".jsx", ".ts", ".tsx", ".mjs", "/index.js", "/index.jsx", "/index.ts", "/index.tsx")

_STATIC_IMPORT = re.compile(r"""^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]""", re.M)
_CSS_IMPORT = re.compile(r"""@import\s+(?:url\()?\s*['"]([^'"]+)['"]""")
_DYNAMIC_IMPORT = re.compile(r"""\bimport\(\s*['"]([^'"]+)['"]\s*\)""")
_ROUTE = re.compile(r"""<Route\s+path="(/[^"]*)"\s+element=\{(.*?)\}\s*/?>""", re.S)
_COMPONENT = re.compile(r"<([A-Z]\w*)")
_LAZY_DECL = re.compile(r"""const\s+([A-Z]\w*)\s*=\s*lazy(?:Page)?\([^;]*?import\(\s*['"]([^'"]+)['"]\s*\)""")
_STATIC_DECL = re.compile(r"""^\s*import\s+([A-Z]\w*)\s*(?:,\s*\{[^}]*\})?\s*from\s*['"]([^'"]+)['"]""", re.M)
_NAMED_DECL = re.compile(r"""^\s*import\s+(?:[A-Za-z_]\w*\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]""", re.M)
_LOCAL_FN = re.compile(r"^function\s+([A-Z]\w*)\s*\(", re.M)


def rel(p: Path) -> str:
    return p.resolve().relative_to(REPO).as_posix()


def is_test(path: str) -> bool:
    return ".test." in path or "/__tests__/" in path or "/__fixtures__/" in path or "/test-stubs/" in path


def resolve(spec: str, from_file: Path) -> Path | None:
    if not spec.startswith("."):
        return None  # a package: never a member-visible change of ours (the lockfile covers versions)
    base = (from_file.parent / spec.split("?")[0]).resolve()
    for suffix in RESOLVE_TRY:
        cand = Path(str(base) + suffix)
        if cand.is_file():
            return cand
    return None


class Graph:
    """Relative-import graph of app/src, built lazily per file."""

    def __init__(self) -> None:
        self._edges: dict[Path, tuple[list[Path], list[Path]]] = {}

    def edges(self, f: Path) -> tuple[list[Path], list[Path]]:
        if f not in self._edges:
            static, dynamic = [], []
            if f.suffix == ".css":
                text = f.read_text(encoding="utf-8", errors="replace")
                for m in _CSS_IMPORT.finditer(text):
                    t = resolve(m.group(1), f)
                    if t:
                        static.append(t)
            elif f.suffix in SOURCE_SUFFIXES:
                text = f.read_text(encoding="utf-8", errors="replace")
                for m in _STATIC_IMPORT.finditer(text):
                    t = resolve(m.group(1) or m.group(2), f)
                    if t:
                        static.append(t)
                for m in _DYNAMIC_IMPORT.finditer(text):
                    t = resolve(m.group(1), f)
                    if t:
                        dynamic.append(t)
            self._edges[f] = (static, dynamic)
        return self._edges[f]

    def closure(self, roots: list[Path], lazy_hops: int = 0) -> set[str]:
        """Files reachable from `roots` by static imports, crossing at most `lazy_hops` import() edges on any path
        (a route's page often lazy-loads its real body, e.g. ChartsDeskHost -> ChartsWorkspace; a sheet the member
        opens later is another hop away and is not on screen when the route is audited)."""
        best: dict[Path, int] = {}
        todo = [(r, 0) for r in roots]
        while todo:
            f, hops = todo.pop()
            if f in best and best[f] <= hops:
                continue
            best[f] = hops
            static, dynamic = self.edges(f)
            todo.extend((t, hops) for t in static)
            if hops < lazy_hops:
                todo.extend((t, hops + 1) for t in dynamic)
        return {rel(p) for p in best}


def route_components(app_text: str) -> dict[str, set[str]]:
    out: dict[str, set[str]] = {}
    for path, element in _ROUTE.findall(app_text):
        out.setdefault(path, set()).update(_COMPONENT.findall(element))
    for path, names in NESTED.items():
        out.setdefault(path, set()).update(names)
    return out


def component_files(app_text: str) -> dict[str, Path]:
    out = {}
    pairs = _LAZY_DECL.findall(app_text) + _STATIC_DECL.findall(app_text)
    for names, spec in _NAMED_DECL.findall(app_text):
        for n in names.split(","):
            n = n.strip().split(" as ")[-1].strip()
            if n[:1].isupper():
                pairs.append((n, spec))
    for name, spec in pairs:
        p = resolve(spec, APP_JSX)
        if p:
            out[name] = p
    return out


def local_components(app_text: str) -> dict[str, set[str]]:
    """App.jsx's own route wrappers (function OptionsFlowRoute() {...}) -> the components their body renders."""
    out = {}
    for m in _LOCAL_FN.finditer(app_text):
        end = app_text.find("\n}\n", m.start())  # the function's closing brace at column 0
        body = app_text[m.start(): end if end > 0 else len(app_text)]
        out[m.group(1)] = set(_COMPONENT.findall(body)) - {m.group(1)}
    return out


def expand(names: set[str], local: dict[str, set[str]]) -> set[str]:
    seen, todo = set(), list(names)
    while todo:
        n = todo.pop()
        if n in seen:
            continue
        seen.add(n)
        todo.extend(local.get(n, ()))
    return seen


def route_file_sets(graph: Graph | None = None) -> dict[str, set[str]]:
    graph = graph or Graph()
    text = APP_JSX.read_text(encoding="utf-8")
    files = component_files(text)
    comps = route_components(text)
    local = local_components(text)
    out = {}
    for route in AUDITABLE:
        names = expand(comps.get(route) or set(), local)
        if not names:
            raise SystemExit(f"REFUSING: auditable route {route} is not declared in app/src/App.jsx (update AUDITABLE)")
        roots = [files[n] for n in names if n in files]
        if not roots:
            raise SystemExit(f"REFUSING: no component file found for {route} ({sorted(names)})")
        out[route] = graph.closure(roots, lazy_hops=LAZY_HOPS)
    return out


def shell_files(graph: Graph | None = None) -> set[str]:
    """main.jsx + App.jsx and their static imports, plus every lazy component App.jsx mounts OUTSIDE the route table
    (the voice layer, DesktopBridgeSync, PhoneAppUpdate...): they draw on every page."""
    graph = graph or Graph()
    text = APP_JSX.read_text(encoding="utf-8")
    routed = set().union(*route_components(text).values())
    routed = expand(routed, local_components(text))
    lazy_names = {n for n, _ in _LAZY_DECL.findall(text)}
    files = component_files(text)
    always = [files[n] for n in sorted(lazy_names - routed) if n in files]
    return graph.closure([MAIN_JSX, APP_JSX]) | graph.closure(always)


def changed_routes(changed: list[str], route_sets: dict[str, set[str]], shell: set[str]) -> tuple[list[str], dict[str, str]]:
    """(routes to audit, why: route or '*' -> the file that pulled it in)."""
    why: dict[str, str] = {}
    live = [c for c in changed if not is_test(c)]
    for c in live:
        if c in ALL_ROUTE_FILES or c.startswith(ALL_ROUTE_PREFIXES) or c in shell:
            why.setdefault("*", c)
    if "*" in why:
        return list(AUDITABLE), why
    for route, files in route_sets.items():
        hit = next((c for c in live if c in files), None)
        if hit:
            why[route] = hit
    return [r for r in AUDITABLE if r in why], why


def git_changed(base: str) -> list[str]:
    mb = subprocess.run(["git", "merge-base", base, "HEAD"], capture_output=True, text=True, cwd=REPO)
    ref = mb.stdout.strip() if mb.returncode == 0 and mb.stdout.strip() else base
    out = subprocess.run(["git", "diff", "--name-only", ref, "HEAD"], capture_output=True, text=True, cwd=REPO, check=True)
    return [line.strip() for line in out.stdout.splitlines() if line.strip()]


# --- the verdict (pure) ---

def judge(results: list[dict], routes: list[str], baseline: dict) -> list[str]:
    """Every failure as a sentence; [] = the changed surface renders on phone and iPad app."""
    fails = []
    seen = {(r.get("route"), r.get("viewport")) for r in results}
    for route in routes:
        for vp in VIEWPORTS:
            if (route, vp) not in seen:
                fails.append(f"{route} @ {vp}: not measured (no row in the report)")
    for r in results:
        key = f"{r.get('route')}|{r.get('viewport')}"
        if r.get("route") not in routes or r.get("viewport") not in VIEWPORTS:
            continue
        where = f"{r['route']} @ {r['viewport']}"
        if r.get("error"):
            fails.append(f"{where}: the audit errored ({str(r['error'])[:120]})")
            continue
        if r.get("measurementInvalid"):
            fails.append(f"{where}: not measured ({str(r['measurementInvalid'])[:120]})")
            continue
        if (r.get("overflowX") or 0) > OVERFLOW_PX:
            fails.append(f"{where}: horizontal overflow {r['overflowX']} px (the page scrolls sideways)")
        if (r.get("pageErrors") or 0) > 0:
            fails.append(f"{where}: {r['pageErrors']} uncaught page error(s): {(r.get('pageErrorsList') or [''])[0][:120]}")
        for m in RATCHETED:
            have = r.get(m)
            if have is None:
                fails.append(f"{where}: {m} was not measured")
                continue
            allowed = (baseline.get(key) or {}).get(m, 0)
            if have > allowed:
                sample = ", ".join(x.get("el", "?") for x in (r.get(f"{m}List") or [])[:3])
                fails.append(f"{where}: {m} {allowed} -> {have} ({sample})")
    return fails


def baseline_rows(results: list[dict]) -> dict:
    out = {}
    for r in results:
        if r.get("viewport") in VIEWPORTS and not r.get("error") and not r.get("measurementInvalid"):
            row = {m: r[m] for m in RATCHETED if r.get(m) is not None}
            if row:
                out[f"{r['route']}|{r['viewport']}"] = row
    return dict(sorted(out.items()))


def load_baseline() -> dict:
    return json.loads(BASELINE.read_text(encoding="utf-8"))["rows"] if BASELINE.exists() else {}


def summary(routes, why, fails, out=sys.stdout) -> None:
    print("### mobile changed-surface gate", file=out)
    if not routes:
        print("No auditable member route changed: nothing to audit (PASS).", file=out)
        return
    star = why.get("*")
    print(f"Audited {len(routes)} route(s) at {', '.join(VIEWPORTS)}" + (f" (every route: `{star}` changed)" if star else ""), file=out)
    for r in routes:
        if r in why:
            print(f"- `{r}` (changed via `{why[r]}`)", file=out)
    if fails:
        print(f"\n**FAIL: {len(fails)}**", file=out)
        for f in fails:
            print(f"- {f}", file=out)
    else:
        print("\nPASS: no overflow, overlap, clipping or page error on the changed surface.", file=out)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("routes", "gate"):
        p = sub.add_parser(name)
        p.add_argument("--base", default="origin/master", help="diff base (a sha or ref)")
        p.add_argument("--all", action="store_true", help="every auditable route")
        if name == "routes":
            p.add_argument("--github-output", help="append n=<count> and routes=<list> to this file (GITHUB_OUTPUT)")
        if name == "gate":
            p.add_argument("--audit-base", required=True, help="the server to audit, e.g. http://127.0.0.1:8077")
            p.add_argument("--out", required=True)
            p.add_argument("--summary", help="append the verdict (markdown) to this file")
    j = sub.add_parser("judge")
    j.add_argument("--report", required=True)
    j.add_argument("--routes", nargs="+", required=True)
    args = ap.parse_args(argv)

    if args.cmd == "judge":
        results = json.loads(Path(args.report).read_text(encoding="utf-8"))["results"]
        fails = judge(results, args.routes, load_baseline())
        summary(args.routes, {}, fails)
        return 1 if fails else 0

    if args.all:
        routes, why = list(AUDITABLE), {"*": "--all"}
    else:
        graph = Graph()
        routes, why = changed_routes(git_changed(args.base), route_file_sets(graph), shell_files(graph))
    if args.cmd == "routes":
        summary(routes, why, [])
        if args.github_output:
            with open(args.github_output, "a", encoding="utf-8") as fh:
                fh.write(f"n={len(routes)}\nroutes={' '.join(routes)}\n")
        return 0

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    fails: list[str] = []
    if routes:
        cmd = [sys.executable, str(REPO / "tools" / "mobile_audit.py"), "--base", args.audit_base, "--auth",
               "--engine", "webkit", "--gate", "--viewport", *VIEWPORTS, "--routes", *routes, "--out", str(out)]
        print("+", " ".join(cmd), flush=True)
        subprocess.run(cmd, cwd=REPO, check=False)  # its own exit code is the advisory ratchet; judged below
        report = out / "report.json"
        if not report.exists():
            fails = ["the audit wrote no report.json"]
        else:
            results = json.loads(report.read_text(encoding="utf-8"))["results"]
            fails = judge(results, routes, load_baseline())
            (out / "changed-surface-baseline.candidate.json").write_text(
                json.dumps({"rows": baseline_rows(results)}, indent=1) + "\n", encoding="utf-8")
    summary(routes, why, fails)
    if args.summary:
        with open(args.summary, "a", encoding="utf-8") as fh:
            summary(routes, why, fails, out=fh)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
