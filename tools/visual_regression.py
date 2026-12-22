"""Visual regression for the main routes at phone, tablet and desktop width (iOS app lane E, 2026-12).

Three commands:

    # 1. capture: screenshots of each route at each viewport into a folder
    python tools/visual_regression.py capture --base http://127.0.0.1:8077 --auth --out vr-out

    # 2. compare: candidates against the committed baselines; exit 1 on a difference over tolerance
    python tools/visual_regression.py compare --candidates vr-out --report vr-report

    # 3. adopt (the UPDATE command): make candidates the new baselines, from a local folder or
    #    straight from a CI run's artifact (the only source that matches CI's fonts, see below)
    python tools/visual_regression.py adopt --candidates vr-out
    python tools/visual_regression.py adopt --from-run <github-run-id>

WHY IT DOES NOT FLAKE ON LIVE DATA
----------------------------------
It never looks at live data. The lane runs the site on a LOCAL backend booted in CI with an
empty, throwaway DATA_DIR and every outbound request from the server sent to a dead proxy
(HTTPS_PROXY=http://127.0.0.1:9), so every data panel renders its empty / unavailable state, the
same on every run. On top of that, each capture:
  * freezes the page clock at FIXED_TIME (clocks, "market open" badges, relative dates);
  * blocks every request that leaves the local origin (fonts, images, analytics);
  * turns off animations, transitions and the text caret, with reduced motion;
  * MASKS regions that are dynamic by nature: every <canvas> (charts), <video>, <iframe>,
    <time>, and anything marked `data-vr-mask` (add the attribute to a new live region), plus
    the per-route selectors in config.json;
  * marks the joystick hub's one-time hint as SEEN before the first shot (`pin_one_time_hints`). It
    leaves by itself after 8 s and saves that on the account, so whether a shot had it depended on
    how fast the pages before it loaded: two exact pictures of the same code (2026-12-22);
  * takes the screenshot TWICE, a second apart: if the two differ, the route is UNSTABLE and is
    reported, never compared (an animation or timer the rules above missed is a finding about
    the instrument, not a regression).
Compare then allows a small tolerance (config.json: a pixel counts when a channel moved more
than `pixel_threshold`, and a route fails when more than `max_diff_ratio` of its pixels did),
which absorbs anti-aliasing.

⛔ BASELINES COME FROM CI, NEVER FROM A WINDOWS PC. Font rasterisation differs between Linux
WebKit and Windows WebKit, so a baseline captured on this PC would differ everywhere. The lane
uploads its captures as the `visual-candidates` artifact on every run; `adopt --from-run`
downloads that artifact and copies it in. A route with no baseline is reported as NEW (never a
failure), so a new route lands, and its first CI capture becomes its baseline.

Baselines: docs/test-data/visual-baselines/<viewport>/<route-slug>.png (+ config.json).
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
BASELINES = REPO / "docs" / "test-data" / "visual-baselines"
CONFIG = BASELINES / "config.json"

_spec = importlib.util.spec_from_file_location("mobile_audit", Path(__file__).with_name("mobile_audit.py"))
mobile_audit = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mobile_audit)

FREEZE_CSS = """
*, *::before, *::after {
  animation: none !important; transition: none !important; caret-color: transparent !important;
  scroll-behavior: auto !important;
}
"""
DEFAULT_MASKS = ["canvas", "video", "iframe", "time", "[data-vr-mask]"]


def load_config(path: Path = CONFIG) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


# ── Comparing (pure: needs Pillow, no browser) ───────────────────────────────────────────────

MASK_COLOR = (255, 0, 255)


def _mask_of(img):
    """L-mode mask: 255 where the pixel is exactly MASK_COLOR."""
    from PIL import ImageChops
    r, g, b = img.split()
    on = lambda v, want: 255 if v == want else 0  # noqa: E731
    return ImageChops.multiply(ImageChops.multiply(r.point(lambda v: on(v, 255)), g.point(lambda v: on(v, 0))),
                               b.point(lambda v: on(v, 255)))


def diff_ratio(a_path: Path, b_path: Path, pixel_threshold: int, diff_out: Path | None = None):
    """(ratio of pixels that differ, reason). A size difference is a ratio of 1.0."""
    from PIL import Image, ImageChops

    a = Image.open(a_path).convert("RGB")
    b = Image.open(b_path).convert("RGB")
    if a.size != b.size:
        return 1.0, f"size {a.size} -> {b.size}"
    # A masked region (painted MASK_COLOR at capture) in EITHER image is excluded from BOTH, so adding
    # a mask selector to the config does not turn every old baseline into a diff.
    masked = ImageChops.lighter(_mask_of(a), _mask_of(b))
    if masked.getbbox():
        a = Image.composite(Image.new("RGB", a.size, MASK_COLOR), a, masked)
        b = Image.composite(Image.new("RGB", b.size, MASK_COLOR), b, masked)
    diff = ImageChops.difference(a, b)
    # a pixel differs when ANY channel moved more than the threshold
    channels = diff.split()
    mask = None
    for ch in channels:
        m = ch.point(lambda v: 255 if v > pixel_threshold else 0)
        mask = m if mask is None else ImageChops.lighter(mask, m)
    hist = mask.histogram()
    changed = hist[255]
    total = a.size[0] * a.size[1]
    if diff_out is not None and changed:
        diff_out.parent.mkdir(parents=True, exist_ok=True)
        red = Image.new("RGB", a.size, (255, 0, 64))
        faded = Image.blend(b, Image.new("RGB", a.size, (0, 0, 0)), 0.6)
        Image.composite(red, faded, mask).save(diff_out)
    return changed / total, ""


def compare(candidates: Path, baselines: Path, cfg: dict, report: Path | None) -> dict:
    """Compare every candidate PNG with its baseline. Returns the verdict dict (also written)."""
    out = {"failed": [], "passed": [], "new": [], "unstable": [], "missing": []}
    unstable = set()
    meta = candidates / "capture.json"
    if meta.is_file():
        unstable = set(json.loads(meta.read_text(encoding="utf-8")).get("unstable", []))
    tol_default = cfg.get("max_diff_ratio", 0.002)
    thr = cfg.get("pixel_threshold", 32)
    seen = set()
    for cand in sorted(candidates.glob("*/*.png")):
        rel = cand.relative_to(candidates).as_posix()
        seen.add(rel)
        if rel in unstable:
            out["unstable"].append(rel)
            continue
        base = baselines / rel
        if not base.is_file():
            out["new"].append(rel)
            continue
        slug = cand.stem
        tol = (cfg.get("routes_override", {}).get(slug, {}) or {}).get("max_diff_ratio", tol_default)
        ratio, why = diff_ratio(base, cand, thr, (report / "diff" / rel) if report else None)
        row = {"shot": rel, "ratio": round(ratio, 5), "tolerance": tol}
        if why:
            row["why"] = why
        (out["failed"] if ratio > tol else out["passed"]).append(row)
    # a baseline whose route/viewport the run did not capture: the route vanished or broke
    for base in sorted(baselines.glob("*/*.png")):
        rel = base.relative_to(baselines).as_posix()
        if rel not in seen and rel not in unstable:
            out["missing"].append(rel)
    if report:
        report.mkdir(parents=True, exist_ok=True)
        (report / "verdict.json").write_text(json.dumps(out, indent=1), encoding="utf-8")
        lines = ["# Visual regression", ""]
        for k in ("failed", "missing", "unstable", "new"):
            for r in out[k]:
                lines.append(f"- **{k}** {r if isinstance(r, str) else json.dumps(r)}")
        lines.append(f"- passed: {len(out['passed'])}")
        (report / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return out


# ── Capturing (needs Playwright and a running site) ──────────────────────────────────────────

HUB_PREF_KEY = "joystick_hub"      # app/src/hub: the hub's settings blob, saved on the account
HUB_HINT_SEEN = "coachMarkSeen"    # ...and the flag HubCoachMark.jsx sets once its hint has gone


def pin_one_time_hints(request, base: str) -> None:
    """Mark the hub's one-time hint as seen on the signed-in account, so no shot can have it.

    `POST /api/auth/preferences` REPLACES the whole value, so this reads, merges and writes. It raises when the
    server refuses: a capture that silently went on would be back to two possible pictures."""
    url = f"{base}/api/auth/preferences"
    got = request.get(url)
    if not got.ok:
        raise RuntimeError(f"could not read the account's preferences (HTTP {got.status})")
    stored = (got.json() or {}).get(HUB_PREF_KEY)
    hub = json.loads(stored) if isinstance(stored, str) and stored else (stored or {})
    if hub.get(HUB_HINT_SEEN) is True:
        return
    put = request.post(url, data={"key": HUB_PREF_KEY, "value": json.dumps({**hub, HUB_HINT_SEEN: True})})
    if not put.ok:
        raise RuntimeError(f"could not save the hub hint as seen (HTTP {put.status})")


def capture(args, cfg: dict) -> int:
    from playwright.sync_api import sync_playwright

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    base = args.base.rstrip("/")
    routes = args.routes or cfg["routes"]
    viewports = args.viewports or cfg["viewports"]
    origin = base
    unstable, errors = [], []
    with sync_playwright() as p:
        browser = p.webkit.launch() if args.engine == "webkit" else p.chromium.launch()
        for vp_name in viewports:
            vp = mobile_audit.VIEWPORTS[vp_name]
            ua = vp.get("userAgent")
            if args.engine == "webkit" and vp.get("isMobile", True) and vp["width"] < 641 and not ua:
                ua = mobile_audit.IPHONE_UA
            ctx = browser.new_context(
                viewport={"width": vp["width"], "height": vp["height"]},
                device_scale_factor=1,  # 1x keeps the committed PNGs small; layout is what we compare
                is_mobile=vp.get("isMobile", True), has_touch=vp.get("hasTouch", True),
                user_agent=ua, reduced_motion="reduce", storage_state=args.storage_state or None,
            )
            if vp.get("app"):  # the iPad app sizes: the shell's bridge before any page script
                ctx.add_init_script(mobile_audit.NATIVE_APP_MOCK)
            ctx.route("**/*", lambda route: route.continue_() if route.request.url.startswith(origin)
                      or route.request.url.startswith("data:") else route.abort())
            page = ctx.new_page()
            page.clock.set_fixed_time(cfg.get("fixed_time", "2026-12-15T15:30:00Z"))
            if args.auth and not args.storage_state:
                mobile_audit.do_login(page, base)
            if args.auth or args.storage_state:
                try:
                    pin_one_time_hints(page.request, base)
                except Exception as e:  # noqa: BLE001 -- reported as a capture error (exit 1), never ignored
                    errors.append(f"{vp_name}: {e}")
            (out / vp_name).mkdir(exist_ok=True)
            for route in routes:
                rel = f"{vp_name}/{mobile_audit.slug(route)}.png"
                try:
                    try:
                        page.goto(base + route, wait_until="domcontentloaded", timeout=30000)
                    except Exception:  # noqa: BLE001 -- a partial load still renders
                        pass
                    mobile_audit._dismiss_intro(page)
                    try:
                        page.wait_for_load_state("networkidle", timeout=8000)
                    except Exception:  # noqa: BLE001 -- streaming pages never idle
                        pass
                    page.add_style_tag(content=FREEZE_CSS)
                    page.wait_for_timeout(int(cfg.get("settle_ms", 1500)))
                    probe = page.evaluate(mobile_audit.PROBE_JS)
                    reach = mobile_audit.check_reached(route, probe)
                    if reach:
                        errors.append(f"{rel}: {reach}")
                        continue
                    sels = DEFAULT_MASKS + (cfg.get("routes_override", {}).get(mobile_audit.slug(route), {})
                                            or {}).get("mask", []) + cfg.get("mask", [])
                    masks = [page.locator(s) for s in sels]
                    kw = dict(animations="disabled", caret="hide", scale="css", mask=masks,
                              mask_color="#ff00ff")
                    first = page.screenshot(**kw)
                    page.wait_for_timeout(1000)
                    target = out / rel
                    page.screenshot(path=str(target), **kw)
                    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
                        tf.write(first)
                    ratio, _ = diff_ratio(Path(tf.name), target, cfg.get("pixel_threshold", 32))
                    Path(tf.name).unlink(missing_ok=True)
                    if ratio > cfg.get("max_diff_ratio", 0.002):
                        unstable.append(rel)
                    print(f"[{vp_name:11}] {route:22} captured{'  UNSTABLE' if rel in unstable else ''}")
                except Exception as e:  # noqa: BLE001
                    errors.append(f"{rel}: {e}")
                    print(f"[{vp_name:11}] {route:22} ERROR {e}", file=sys.stderr)
            ctx.close()
        browser.close()
    (out / "capture.json").write_text(json.dumps({"unstable": unstable, "errors": errors}, indent=1),
                                      encoding="utf-8")
    for e in errors:
        print(f"  capture error: {e}")
    return 1 if errors else 0


def adopt(args) -> int:
    src = Path(args.candidates) if args.candidates else None
    tmp = None
    if args.from_run:
        tmp = Path(tempfile.mkdtemp(prefix="vr-adopt-"))
        cmd = ["gh", "run", "download", str(args.from_run), "-n", "visual-candidates", "-D", str(tmp)]
        print("$ " + " ".join(cmd))
        if subprocess.run(cmd).returncode != 0:
            return 2
        src = tmp
    if not src or not src.is_dir():
        print("adopt: no candidates folder", file=sys.stderr)
        return 2
    unstable = set()
    if (src / "capture.json").is_file():
        unstable = set(json.loads((src / "capture.json").read_text(encoding="utf-8")).get("unstable", []))
    n = 0
    for cand in sorted(src.glob("*/*.png")):
        rel = cand.relative_to(src).as_posix()
        if rel in unstable:
            print(f"  skipped (unstable in that run): {rel}")
            continue
        if args.only and not any(o in rel for o in args.only):
            continue
        dest = BASELINES / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(cand, dest)
        n += 1
    print(f"adopted {n} baseline(s) into {BASELINES.relative_to(REPO)}; review `git diff --stat` and commit")
    if tmp:
        shutil.rmtree(tmp, ignore_errors=True)
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("capture")
    c.add_argument("--base", required=True)
    c.add_argument("--auth", action="store_true")
    c.add_argument("--storage-state")
    c.add_argument("--engine", choices=("webkit", "chromium"), default="webkit")
    c.add_argument("--routes", nargs="+")
    c.add_argument("--viewports", nargs="+", choices=list(mobile_audit.VIEWPORTS))
    c.add_argument("--out", required=True)
    k = sub.add_parser("compare")
    k.add_argument("--candidates", required=True)
    k.add_argument("--baselines", default=str(BASELINES))
    k.add_argument("--report")
    a = sub.add_parser("adopt")
    a.add_argument("--candidates")
    a.add_argument("--from-run")
    a.add_argument("--only", nargs="+", help="adopt only shots whose path contains one of these")
    args = ap.parse_args(argv)
    cfg = load_config()
    if args.cmd == "capture":
        for r in (args.routes or []):
            err = mobile_audit.validate_route(r)
            if err:
                print(f"REFUSING TO RUN -- {r!r}: {err}", file=sys.stderr)
                return 2
        return capture(args, cfg)
    if args.cmd == "compare":
        v = compare(Path(args.candidates), Path(args.baselines), cfg, Path(args.report) if args.report else None)
        for k_ in ("failed", "missing", "unstable", "new"):
            for r in v[k_]:
                print(f"  {k_.upper()}: {r}")
        print(f"Visual: {len(v['failed'])} failed, {len(v['missing'])} missing, {len(v['unstable'])} unstable, "
              f"{len(v['new'])} new (no baseline yet), {len(v['passed'])} passed.")
        return 1 if (v["failed"] or v["missing"]) else 0
    return adopt(args)


if __name__ == "__main__":
    sys.exit(main())
