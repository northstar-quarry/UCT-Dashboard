"""⭐⭐ THE BROWSER'S OWN FORMULA AND PINE ENGINE, RUN ON THE WEB POD FOR THE DOOR'S SELF-CHECK (2026-12-07).

``app/dist-server/door-verify.mjs`` (built by ``app/scripts/build-door-verify.mjs`` in the Docker frontend stage, from the
same tree as the browser's bundle) applies a formula patch with the builder's own ``applyTurn`` or turns a Pine script
into the chart door's host document (``memberPaneDefinition``), and computes it with ``computeHeadless``. This module runs
it as a SHORT-LIVED ``node`` per check: one JSON request on stdin, one answer on stdout, a hard timeout, no network
(the entry replaces ``fetch`` with a refusal), and it never calls the pine-runtime service: a script the chart door hands
to the runtime lane comes back ``skip: runtime-lane`` and is not checked.

⛔ PINNED (``pinned``): the bundle's manifest records the sha256 of every source module it was built from; a bundle whose
recorded sources are not byte-identical to the source shipped beside it is never run (it would check a build with code
the browser does not run). Checked once per process. ⛔ NEVER RAISES: anything that goes wrong is ``None``.
"""
from __future__ import annotations

import functools
import hashlib
import json
import logging
import os
import pathlib
import shutil
import subprocess
from typing import Any, Dict, Mapping, Optional

logger = logging.getLogger(__name__)

ROOT = pathlib.Path(__file__).resolve().parents[2]
BUNDLE = ROOT / "app" / "dist-server" / "door-verify.mjs"
#: the hard stop on one check's process (start, load, both runs); past it the check says nothing
TIMEOUT_S = 3.0


def manifest_path(bundle: pathlib.Path) -> pathlib.Path:
    return bundle.with_name(bundle.name[:-len(".mjs")] + ".manifest.json")


def node() -> Optional[str]:
    return shutil.which("node")


def pin_problem(bundle: pathlib.Path = BUNDLE, root: pathlib.Path = ROOT) -> Optional[str]:
    """Why ``bundle`` may not run here, or None: its manifest's sha256 for itself and for every source it was built from
    must match the files beside it."""
    try:
        manifest = json.loads(manifest_path(bundle).read_text(encoding="utf-8"))
        if hashlib.sha256(bundle.read_bytes()).hexdigest() != manifest.get("sha256"):
            return "the bundle is not the one its manifest describes"
        inputs = manifest.get("inputs") or {}
        if not inputs:
            return "the manifest names no source"
        for rel, digest in inputs.items():
            path = root / rel
            if not path.is_file():
                return f"{rel} is not shipped"
            if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                return f"{rel} differs from the source the bundle was built from"
    except (OSError, ValueError) as exc:
        return f"no readable bundle ({type(exc).__name__})"
    return None


@functools.lru_cache(maxsize=1)
def pinned() -> bool:
    why = pin_problem()
    if why:
        logger.warning("[self-verify] the formula/Pine engine bundle is not used: %s", why)
    return why is None


def available() -> bool:
    return node() is not None and BUNDLE.is_file() and pinned()


def chart_bars(rows: Any) -> list:
    """Local-store rows as the chart holds bars: a daily ``YYYYMMDD`` as ``'YYYY-MM-DD'`` (the chart's date string), an
    intraday time as unix seconds."""
    out = []
    for r in rows or []:
        t = r.get("t")
        if isinstance(t, int) and 19000101 <= t <= 99991231:
            t = f"{t // 10000:04d}-{t // 100 % 100:02d}-{t % 100:02d}"
        elif isinstance(t, (int, float)) and t > 1e11:
            t = t / 1000.0
        out.append({"t": t, "o": r["o"], "h": r["h"], "l": r["l"], "c": r["c"], "v": r.get("v") or 0})
    return out


def _child_env() -> Dict[str, str]:
    """The engine process's environment: PATH and NODE_ENV only, plus the OS's own system root where there is one.
    ⭐ (2026-12-10) node started without SYSTEMROOT aborts on Windows (exit 134), so the self-verify never ran on a
    Windows rig: the rig measured a door production (Linux) does not run. Nothing else of the parent's is passed."""
    env = {"PATH": os.environ.get("PATH", ""), "NODE_ENV": "production"}
    if os.environ.get("SYSTEMROOT"):
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    return env


def run(request: Mapping[str, Any], *, bundle: pathlib.Path = BUNDLE, timeout: float = TIMEOUT_S) -> Optional[Dict[str, Any]]:
    """The bundle's answer to one request (``doorVerifyEntry.answer``), or None when it could not answer."""
    exe = node()
    if exe is None:
        return None
    try:
        proc = subprocess.run([exe, str(bundle)], input=json.dumps(request), capture_output=True, text=True,
                              timeout=timeout, env=_child_env(),
                              check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0 or not proc.stdout.strip():
        logger.info("[self-verify] engine exited %s: %s", proc.returncode, (proc.stderr or "")[-300:])
        return None
    try:
        out = json.loads(proc.stdout)
    except ValueError:
        return None
    return out if isinstance(out, dict) else None
