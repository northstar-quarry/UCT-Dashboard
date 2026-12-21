"""The speed rig's CANDIDATE BUILDS (2026-11-28, the #3010 audit): build a ref's front end without running its code on
the runner, and hand it to the pass jobs as an archive they verify before they open it.

    python scripts/proofs/speed-rig/build_candidate.py build --out <dir> [--build-ref R] [--base-ref R] [--build-env K=V,..]
        Without the flags the refs and build_env are read from the workflow_dispatch payload ($GITHUB_EVENT_PATH),
        never from an `env:` block (the public log prints those). For each side (A = base_ref, or PRODUCTION'S OWN web
        commit when base_ref is empty, so both sides are always built and served alike; B = build_ref):
          1. resolve the ref: a branch of this repository (exact refname) or a commit on master (GIT_NO_LAZY_FETCH,
             master's commit captured at its fetch: a fork's commit, fetchable by sha, never passes);
          2. fetch only app/ and Dockerfile.web at that commit;
          3. npm ci + vite build INSIDE a container (node:20.18.0-bookworm-slim, pinned by digest: Dockerfile.web's
             frontend stage), as the runner's uid with every capability dropped, mounting ONLY the checkout's app/ and
             an empty output directory: no docker socket, no runner directory, no token. The candidate's install
             scripts and vite.config run there, never as the runner user, so they cannot reach the job's later steps,
             the actions' code or the cache/artifact token;
          4. on the HOST: the output holds only directories and regular files with one link each (no symlink, no
             hardlink, no device), the hidden .map files are dropped, build-meta.json is written (vite_env.meta: the
             parity check against production's entry script);
          5. pack it ourselves (regular files only, relative names, fixed owner/mode/mtime) into <out>/dist-<side>.tar
             and print its sha256 as the step outputs sha_A / sha_B, which the pass jobs check BEFORE opening it.
    python scripts/proofs/speed-rig/build_candidate.py unpack --tar <dist-X.tar> --sha <hex> --out <new dir>
        The pass job's side: the sha256 first (a mismatch never opens the archive), then a member at a time: regular
        files only, no absolute name, no '..', no backslash, bounded sizes, each written O_EXCL|O_NOFOLLOW inside <out>.
    python scripts/proofs/speed-rig/build_candidate.py dist --out <dir> [--sha <40 hex> [--branch <branch>]]
        (2026-12-20, .github/workflows/rig-dist.yml) ONE commit's front end for the OWNER PC's rig, built exactly as above
        (same container, same vite-env.json + Dockerfile.web constants, same heap cap) so the PC never spends its heavy
        lock on a vite build. Differences from `build`, both to match the PC's own build (build2.sh) file for file: the
        hidden .map files STAY in the build (the PC reads CPU profiles by name), and a parity MISMATCH on production's
        commit is a warning, not a refusal (the PC build has no such check). The commit: --sha (or the dispatch input
        `sha`, or a pull request's head) must be on master, or on --branch (input `branch`, or the pull request's own
        branch of THIS repository): an ancestor of that branch's head. A fork's commit never passes. The build is
        scanned for credential shapes (scan_secrets: refused on any). Writes <out>/dist-<sha>.tar and its .sha256, and
        the step outputs `commit` and `tar_sha`.
    python scripts/proofs/speed-rig/build_candidate.py --self-check
Standard library only (and git and docker for `build`).
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import stat
import subprocess
import sys
import tarfile

_REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))


def heap_mb() -> int:
    """(2026-11-29, sweep 46242698620: side B's vite build died at 3,825 MB of a 4,096 cap, exit 134) the candidate
    build's Node heap cap: the REPO'S ONE cap (tools/build_heap.one_value, every Railway frontend build and the CI build
    that measures it), never a number restated here. Read from the rig's own checkout."""
    if _REPO not in sys.path:
        sys.path.insert(0, _REPO)
    from tools import build_heap
    return int(build_heap.one_value())
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import vite_env as V  # noqa: E402

#: Dockerfile.web's frontend stage, pinned by the digest Docker Hub served for the tag on 2026-11-28
IMAGE = "node:20.18.0-bookworm-slim@sha256:28fbbb764069c698ead61d6a739a7615e8f0e07a4b8fe1473ceca70c1c3d6aaa"
SHA_RE = re.compile(r"[0-9a-f]{7,40}")
BRANCH_RE = re.compile(r"[A-Za-z0-9._/-]{1,200}")
MAX_FILE = 64 * 1024 * 1024
MAX_TOTAL = 512 * 1024 * 1024
MAX_FILES = 20000


def repo_url() -> str:
    return f"https://github.com/{os.environ.get('GITHUB_REPOSITORY', 'northstar-quarry/UCT-Dashboard')}.git"


def git(args: list[str], cwd: str, lazy: bool = False) -> str:
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    if not lazy:
        env["GIT_NO_LAZY_FETCH"] = "1"   # a partial clone never fetches a missing object on demand
    p = subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=600)
    if p.returncode != 0:
        raise SystemExit(f"git {args[0]} failed ({p.returncode}): {p.stderr.strip()[:300]}")
    return p.stdout


def resolve(ref: str, work: str) -> str:
    """The commit a ref names: a branch of this repository (exact refname), or a commit on master."""
    os.makedirs(work, exist_ok=True)
    if not os.path.isdir(os.path.join(work, ".git")):
        git(["init", "-q"], work)
        git(["remote", "add", "origin", repo_url()], work)
    if SHA_RE.fullmatch(ref):
        git(["fetch", "-q", "--filter=tree:0", "origin", "refs/heads/master"], work)
        master = git(["rev-parse", "--verify", "FETCH_HEAD"], work).strip()   # captured at once: any fetch rewrites it
        p = subprocess.run(["git", "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"], cwd=work, capture_output=True, text=True,
                           env=dict(os.environ, GIT_NO_LAZY_FETCH="1"))
        sha = p.stdout.strip()
        if p.returncode != 0 or not sha:
            raise SystemExit(f"refused: a commit of {len(ref)} hex digits that is not on master: name a branch of this repository")
        if subprocess.run(["git", "merge-base", "--is-ancestor", sha, master], cwd=work, env=dict(os.environ, GIT_NO_LAZY_FETCH="1")).returncode != 0:
            raise SystemExit(f"refused: {sha[:12]} is not on master: name a branch of this repository")
        return sha
    if BRANCH_RE.fullmatch(ref) and ".." not in ref and not ref.startswith("-"):
        want = f"refs/heads/{ref}"
        for line in git(["ls-remote", "--heads", "origin", want], work).splitlines():
            parts = line.split("\t")
            if len(parts) == 2 and parts[1] == want:   # ls-remote matches a pattern as a SUFFIX: the exact name only
                return parts[0]
        raise SystemExit("refused: no branch of that name in this repository")
    raise SystemExit(f"refused: a ref of {len(ref)} characters that is neither a branch name nor a master commit")


def resolve_commit(sha: str, branch: str, work: str) -> str:
    """(dist) A full commit sha that is on master (branch empty) or an ancestor of `branch`'s head in this repository."""
    if not re.fullmatch(r"[0-9a-f]{40}", sha or ""):
        raise SystemExit(f"refused: a commit must be 40 lowercase hex digits (got {len(sha or '')} characters)")
    if not branch:
        return resolve(sha, work)
    head = resolve(branch, work)   # the exact branch of this repository, or refused
    os.makedirs(work, exist_ok=True)
    git(["fetch", "-q", "--filter=tree:0", "origin", f"refs/heads/{branch}"], work)
    tip = git(["rev-parse", "--verify", "FETCH_HEAD"], work).strip()
    if tip != head:
        raise SystemExit("refused: the branch moved while it was resolved: run it again")
    env = dict(os.environ, GIT_NO_LAZY_FETCH="1")
    p = subprocess.run(["git", "rev-parse", "--verify", "--quiet", f"{sha}^{{commit}}"], cwd=work, capture_output=True, text=True, env=env)
    if p.returncode != 0 or p.stdout.strip() != sha or \
            subprocess.run(["git", "merge-base", "--is-ancestor", sha, tip], cwd=work, env=env).returncode != 0:
        raise SystemExit(f"refused: {sha[:12]} is not on that branch of this repository")
    return sha


#: (dist) shapes that mean a CREDENTIAL reached the build (the repo is public and so is the dist). Narrow on purpose: a
#: scanner that flags `apiKey:` in vendor code is one people mute. Measured 2026-12-20 on a full local dist (2,874
#: files with maps): no hit.
SECRET_SHAPES = (
    ("github-token", re.compile(rb"gh[pousr]_[A-Za-z0-9]{36}")), ("github-pat", re.compile(rb"github_pat_[A-Za-z0-9_]{60,}")),
    ("aws-key", re.compile(rb"AKIA[0-9A-Z]{16}")), ("private-key", re.compile(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("anthropic-key", re.compile(rb"sk-ant-[A-Za-z0-9_-]{20,}")), ("openai-key", re.compile(rb"sk-(?:proj-)?[A-Za-z0-9_-]{40,}")),
    ("stripe-live", re.compile(rb"[sr]k_live_[A-Za-z0-9]{20,}")), ("slack-token", re.compile(rb"xox[abpr]-[A-Za-z0-9-]{20,}")),
    ("jwt", re.compile(rb"eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{20,}")),
)


def scan_secrets(dist: str) -> list[tuple[str, str]]:
    """(relative file, shape) for every credential shape in the build. NEVER returns or prints the matched value."""
    hits = []
    for rel in check_tree(dist):
        with open(os.path.join(dist, rel), "rb") as f:
            data = f.read()
        hits += [(rel, kind) for kind, pat in SECRET_SHAPES if pat.search(data)]
    return hits


def production_commit() -> str:
    req = urllib.request.Request(V.base() + "/build.json", headers={"User-Agent": V.UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        c = str(json.loads(r.read().decode()).get("commit") or "")
    if not re.fullmatch(r"[0-9a-f]{40}", c):
        raise SystemExit("production's /build.json names no commit: give base_ref")
    return c


def checkout(sha: str, dest: str) -> None:
    os.makedirs(dest, exist_ok=False)
    git(["init", "-q"], dest)
    git(["remote", "add", "origin", repo_url()], dest)
    git(["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", sha], dest)
    git(["sparse-checkout", "set", "--no-cone", "/app/", "/Dockerfile.web"], dest, lazy=True)
    git(["checkout", "-q", "--detach", sha], dest, lazy=True)   # the sparse files' blobs, of THIS verified commit only


def check_tree(out: str) -> list[str]:
    """Every file of a build, relative; refuses anything but directories and single-link regular files, and a file or a
    build larger than a build can be (MAX_FILE, MAX_TOTAL, MAX_FILES: the same bounds unpack holds)."""
    files, total = [], 0
    for root, dirs, names in os.walk(out, followlinks=False):
        for d in dirs:
            st = os.lstat(os.path.join(root, d))
            if not stat.S_ISDIR(st.st_mode):
                raise SystemExit("refused: the build holds a link or special file where a directory should be")
        for n in names:
            p = os.path.join(root, n)
            st = os.lstat(p)
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                raise SystemExit(f"refused: the build holds a symlink, hardlink or special file ({len(files)} files in)")
            total += st.st_size
            if st.st_size > MAX_FILE or total > MAX_TOTAL or len(files) >= MAX_FILES:
                raise SystemExit(f"refused: the build is larger than a build can be ({len(files)} files, {total} bytes in)")
            files.append(os.path.relpath(p, out).replace(os.sep, "/"))
    return sorted(files)


def pack(out: str, tar_path: str) -> str:
    files = check_tree(out)
    with tarfile.open(tar_path, "w", format=tarfile.PAX_FORMAT) as t:
        for rel in files:
            ti = tarfile.TarInfo(rel)
            ti.size, ti.mode, ti.mtime, ti.uid, ti.gid, ti.uname, ti.gname = os.path.getsize(os.path.join(out, rel)), 0o644, 0, 0, 0, "", ""
            with open(os.path.join(out, rel), "rb") as f:
                t.addfile(ti, f)
    return sha256_file(tar_path)


def split_maps(dist: str, maps: str, keep: bool) -> int:
    """Take vite.config's hidden .map files out of `dist` (no page asks for one): moved under `maps` (same relative
    paths) when `keep`, else deleted. Returns how many were taken."""
    n = 0
    for root, _d, names in os.walk(dist, followlinks=False):
        for nm in names:
            fp = os.path.join(root, nm)
            if nm.endswith(".map") and stat.S_ISREG(os.lstat(fp).st_mode):
                if keep:
                    dst = os.path.join(maps, os.path.relpath(fp, dist))
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    os.replace(fp, dst)
                else:
                    os.remove(fp)
                n += 1
    return n


def sha256_file(p: str) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_name(name: str) -> str | None:
    if not name or name.startswith("/") or "\\" in name or "\x00" in name or re.match(r"^[A-Za-z]:", name):
        return None
    parts = name.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return None
    return "/".join(parts)


def unpack(tar_path: str, want_sha: str, out: str) -> int:
    if not re.fullmatch(r"[0-9a-f]{64}", want_sha or ""):
        raise SystemExit("refused: no sha256 from the build job")
    got = sha256_file(tar_path)
    if got != want_sha:
        raise SystemExit("refused: the archive's sha256 is not the build job's: it is never opened")
    os.makedirs(out, exist_ok=False)
    root = os.path.realpath(out)
    total = n = 0
    with tarfile.open(tar_path, "r:") as t:
        for m in t:
            n += 1
            name = safe_name(m.name)
            if not m.isreg() or name is None or m.size > MAX_FILE or n > MAX_FILES:
                raise SystemExit(f"refused: archive member {n} is not a plain relative regular file within the limits")
            total += m.size
            if total > MAX_TOTAL:
                raise SystemExit("refused: the archive is larger than a build")
            dest = os.path.join(root, *name.split("/"))
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            if not (os.path.realpath(os.path.dirname(dest)) + os.sep).startswith(root + os.sep):
                raise SystemExit(f"refused: archive member {n} lands outside the build")
            src = t.extractfile(m)
            fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0), 0o644)
            with os.fdopen(fd, "wb") as f:
                left = m.size
                while left:
                    b = src.read(min(left, 1 << 20))
                    if not b:
                        raise SystemExit(f"refused: archive member {n} is truncated")
                    f.write(b)
                    left -= len(b)
    print(f"unpacked {n} files ({total} bytes) into {out}")
    return n


def build_side(side: str, ref: str, sha: str, extra: str, out_root: str, tmp: str, keep_maps: bool = False,
               maps_in_dist: bool = False, strict_parity: bool = True, tar_name: str | None = None) -> dict:
    src = os.path.join(tmp, f"src-{side}")
    checkout(sha, src)
    shipped = json.load(open(os.path.join(HERE, "vite-env.json"), encoding="utf-8"))["env"]
    try:
        env = V.build_env(shipped, extra, open(os.path.join(src, "Dockerfile.web"), encoding="utf-8").read())
    except ValueError as e:
        raise SystemExit(f"refused: {e}")
    env_file = os.path.join(tmp, f"vite-{side}.env")
    with open(env_file, "w", encoding="utf-8") as f:
        f.write("".join(f"{k}={v}\n" for k, v in sorted(env.items())))
    print(f"side {side}: {ref} at {sha}; VITE_* set: {','.join(sorted(env))}", flush=True)
    dist = os.path.join(tmp, f"dist-{side}")
    os.makedirs(dist)
    uid, gid = os.getuid(), os.getgid()
    cmd = ["docker", "run", "--rm", "--user", f"{uid}:{gid}", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
           "--pids-limit", "4096", "-e", "HOME=/tmp", "-e", "npm_config_cache=/tmp/.npm", "-e", f"NODE_OPTIONS=--max-old-space-size={heap_mb()}",
           "--env-file", env_file, "-v", f"{os.path.join(src, 'app')}:/app", "-v", f"{dist}:/app/dist", "-w", "/app", IMAGE,
           "sh", "-c", "npm ci --no-audit --no-fund && npx vite build --outDir dist --emptyOutDir --logLevel warn"]
    # (2026-12-20) the output is mounted at app/dist, where vite writes it in production (Dockerfile.web) and on the PC
    # (build2.sh): a hidden map's `sources` then read ../../src/... as theirs do (an /out mount made them ../../app/src/...)
    import secrets
    import time
    t0 = time.time()
    # the container's output is the CANDIDATE's: a line it prints like `::set-output::` / `::add-mask::` would be read
    # as a workflow command. GitHub ignores every command between ::stop-commands::<token> and ::<token>::, and the
    # token is random, so the candidate cannot end the window early.
    token = secrets.token_hex(16)
    print(f"::stop-commands::{token}", flush=True)
    try:
        p = subprocess.run(cmd, timeout=1800)
    finally:
        print(f"::{token}::", flush=True)
    if p.returncode != 0:
        raise SystemExit(f"the side {side} build failed in its container (exit {p.returncode})")
    print(f"side {side}: built in its container in {round(time.time() - t0)} s", flush=True)
    # (2026-11-29) `source_maps`: the hidden maps are MOVED out of the build into their own archive (maps-<side>.tar,
    # the speed-rig-maps artifact) so a CPU profile of the candidate can be read by name; the served build never holds
    # them either way
    maps = os.path.join(tmp, f"maps-{side}")
    if not maps_in_dist:
        split_maps(dist, maps, keep_maps)
    check_tree(dist)
    _rec, code = V.meta(dist, side, ref, sha, sorted(env))
    if code and strict_parity:
        raise SystemExit(code)
    if code:
        print("::warning::parity MISMATCH on production's own commit: vite-env.json has drifted from production's build "
              "(the PC's build2.sh reads the same file, so its build would differ alike)", flush=True)
    tar_path = os.path.join(out_root, tar_name or f"dist-{side}.tar")
    digest = pack(dist, tar_path)
    print(f"side {side}: {os.path.getsize(tar_path)} bytes, sha256 {digest}", flush=True)
    if keep_maps and os.path.isdir(maps):
        mt = os.path.join(out_root, f"maps-{side}.tar")
        print(f"side {side}: source maps {os.path.getsize(mt) if pack(maps, mt) else 0} bytes in maps-{side}.tar", flush=True)
    return {"sha": digest, "tar": tar_path, "commit": sha, "env": env}


def cmd_build(a: list[str]) -> int:
    opt = lambda k: a[a.index(k) + 1] if k in a else None  # noqa: E731
    out = opt("--out")
    if not out:
        raise SystemExit("--out is required")
    inputs = {}
    if os.environ.get("GITHUB_EVENT_PATH") and not opt("--build-ref"):
        inputs = (json.load(open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8")) or {}).get("inputs") or {}
    build_ref = opt("--build-ref") or str(inputs.get("build_ref") or "")
    base_ref = opt("--base-ref") or str(inputs.get("base_ref") or "")
    extra = opt("--build-env") or str(inputs.get("build_env") or "")
    keep_maps = ("--source-maps" in sys.argv) or str(inputs.get("source_maps") or "0") == "1"
    if not build_ref:
        raise SystemExit("no build_ref: nothing to build")
    tmp = os.environ.get("RUNNER_TEMP") or os.path.join(out, "..")
    tmp = os.path.join(tmp, "speed-rig-build")
    os.makedirs(tmp, exist_ok=False)
    os.makedirs(out, exist_ok=False)
    res = os.path.join(tmp, "resolve")
    sha_b = resolve(build_ref, res)
    if base_ref:
        sha_a, ref_a = resolve(base_ref, res), base_ref
    else:
        sha_a = resolve(production_commit(), res)   # production's own web commit (on master), built like B
        ref_a = "production"
    sides = {"A": build_side("A", ref_a, sha_a, "", out, tmp, keep_maps=keep_maps)}
    if sha_b == sha_a and not extra:
        # the same commit and constants (an A/A calibration): B is the same build, packed again (identical bytes)
        import shutil
        shutil.copyfile(sides["A"]["tar"], os.path.join(out, "dist-B.tar"))
        sides["B"] = {**sides["A"], "tar": os.path.join(out, "dist-B.tar")}
        print("side B: the same commit and constants as A: the same build", flush=True)
    else:
        sides["B"] = build_side("B", build_ref, sha_b, extra, out, tmp, keep_maps=keep_maps)
    gh = os.environ.get("GITHUB_OUTPUT")
    if gh:
        with open(gh, "a", encoding="utf-8") as f:
            f.write(f"sha_A={sides['A']['sha']}\nsha_B={sides['B']['sha']}\n")
    return 0


def cmd_dist(a: list[str]) -> int:
    opt = lambda k: a[a.index(k) + 1] if k in a else None  # noqa: E731
    out = opt("--out")
    if not out:
        raise SystemExit("--out is required")
    sha, branch = opt("--sha"), opt("--branch") or ""
    if not sha and os.environ.get("GITHUB_EVENT_PATH"):
        # read from the event payload, never through an `env:` block (the speed rig's rule)
        ev = json.load(open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8")) or {}
        pr = ev.get("pull_request")
        if pr:
            head = pr.get("head") or {}
            if (head.get("repo") or {}).get("full_name") != os.environ.get("GITHUB_REPOSITORY"):
                raise SystemExit("refused: a pull request from a fork is never built here")
            sha, branch = str(head.get("sha") or ""), str(head.get("ref") or "")
        else:
            inputs = ev.get("inputs") or {}
            sha, branch = str(inputs.get("sha") or "").strip().lower(), str(inputs.get("branch") or "").strip()
    tmp = os.path.join(os.environ.get("RUNNER_TEMP") or os.path.join(out, ".."), "rig-dist-build")
    os.makedirs(tmp, exist_ok=False)
    os.makedirs(out, exist_ok=False)
    commit = resolve_commit(sha or "", branch, os.path.join(tmp, "resolve"))
    name = f"dist-{commit}.tar"
    side = build_side("B", branch or "master", commit, "", out, tmp, maps_in_dist=True, strict_parity=False, tar_name=name)
    hits = scan_secrets(os.path.join(tmp, "dist-B"))
    if hits:
        for rel, kind in hits:
            print(f"::error::credential shape '{kind}' in {rel} (value not printed)")
        os.remove(side["tar"])
        raise SystemExit(f"refused: {len(hits)} credential shape(s) in the build: never uploaded")
    with open(os.path.join(out, name + ".sha256"), "w", encoding="utf-8") as f:
        f.write(f"{side['sha']}  {name}\n")
    gh = os.environ.get("GITHUB_OUTPUT")
    if gh:
        with open(gh, "a", encoding="utf-8") as f:
            f.write(f"commit={commit}\ntar_sha={side['sha']}\n")
    print(f"dist {commit}: {name} sha256 {side['sha']}", flush=True)
    return 0


def _self_check_maps() -> bool:
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        def mk():
            d = os.path.join(td, "dist" + str(len(os.listdir(td))))
            os.makedirs(os.path.join(d, "assets"))
            for nm in ("a.js", "a.js.map", "b.css"):
                open(os.path.join(d, "assets", nm), "w").write("x")
            return d
        d1, m1 = mk(), os.path.join(td, "maps1")
        ok = split_maps(d1, m1, True) == 1 and os.path.isfile(os.path.join(m1, "assets", "a.js.map"))
        ok = ok and sorted(os.listdir(os.path.join(d1, "assets"))) == ["a.js", "b.css"]
        d2, m2 = mk(), os.path.join(td, "maps2")
        ok = ok and split_maps(d2, m2, False) == 1 and not os.path.exists(m2) and sorted(os.listdir(os.path.join(d2, "assets"))) == ["a.js", "b.css"]
        return ok


def self_check() -> int:
    import tempfile
    ok = True
    with tempfile.TemporaryDirectory() as d:
        b = os.path.join(d, "b")
        os.makedirs(os.path.join(b, "assets"))
        open(os.path.join(b, "index.html"), "w").write("<html>")
        open(os.path.join(b, "assets", "index-X.js"), "w").write("x")
        tp = os.path.join(d, "dist.tar")
        sha = pack(b, tp)
        ok &= unpack(tp, sha, os.path.join(d, "u1")) == 2 and open(os.path.join(d, "u1", "assets", "index-X.js")).read() == "x"
        # a sha mismatch never opens it; and every bad member is refused
        def refused(fn):
            try:
                fn()
                return False
            except SystemExit as e:
                return str(e).startswith("refused")
        ok &= refused(lambda: unpack(tp, "0" * 64, os.path.join(d, "u2")))

        def crafted(name, kind=tarfile.REGTYPE, link=""):
            p = os.path.join(d, f"bad{abs(hash((name, kind)))}.tar")
            with tarfile.open(p, "w") as t:
                ti = tarfile.TarInfo(name)
                ti.type, ti.linkname = kind, link
                data = b"" if kind != tarfile.REGTYPE else b"evil"
                ti.size = len(data)
                t.addfile(ti, io.BytesIO(data))
            return p
        for name, kind, link in (("/etc/x", tarfile.REGTYPE, ""), ("../x", tarfile.REGTYPE, ""), ("a/../../x", tarfile.REGTYPE, ""),
                                 ("a\\..\\x", tarfile.REGTYPE, ""), ("C:/x", tarfile.REGTYPE, ""), ("l", tarfile.SYMTYPE, "/proc/self/environ"),
                                 ("h", tarfile.LNKTYPE, "index.html"), ("dir", tarfile.DIRTYPE, ""), ("./x", tarfile.REGTYPE, "")):
            p = crafted(name, kind, link)
            if not refused(lambda: unpack(p, sha256_file(p), os.path.join(d, f"u-{abs(hash(name))}"))):
                ok = False
                print(f"self-check FAILED: a crafted member ({kind!r}) was not refused")
        # the host check refuses a hardlink in the build (and a symlink where one can be made)
        os.link(os.path.join(b, "index.html"), os.path.join(b, "assets", "hl"))
        ok &= refused(lambda: check_tree(b))
        os.remove(os.path.join(b, "assets", "hl"))
        # and a file larger than a build's bound
        global MAX_FILE
        keep, MAX_FILE = MAX_FILE, 3
        try:
            ok &= refused(lambda: check_tree(b))
        finally:
            MAX_FILE = keep
        try:
            os.symlink("/proc/self/environ", os.path.join(b, "assets", "sl.js"))
            ok &= refused(lambda: check_tree(b))
        except (OSError, NotImplementedError):
            pass   # no symlink privilege here (Windows); the tar rails above refuse a symlink member anyway
    for r, good in (("master", True), ("infra/x-y.z", True), ("a..b", False), ("-x", False), ("a b", False)):
        ok &= bool(BRANCH_RE.fullmatch(r) and ".." not in r and not r.startswith("-")) == good
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(os.path.join(d, "assets"))
        open(os.path.join(d, "assets", "a.js"), "w").write("const apiKey = cfg.key; // ghp_ placeholder")
        ok &= scan_secrets(d) == []
        fake = "gh" + "p_" + "A1" * 18   # assembled: this file never holds the shape it hunts
        open(os.path.join(d, "assets", "b.js"), "w").write(f"x='{fake}'")
        ok &= scan_secrets(d) == [("assets/b.js", "github-token")]
    for bad_sha in ("", "abc", "F" * 40, "g" * 40):
        try:
            resolve_commit(bad_sha, "", os.path.join(tempfile.gettempdir(), "never-used"))
            ok = False
            print("self-check FAILED: a malformed commit was not refused")
        except SystemExit as e:
            ok &= str(e).startswith("refused")
    if not _self_check_maps():
        print("self-check FAILED: the source maps were not split out of the build (kept or dropped)")
        ok = False
    print(f"build_candidate self-check: {'ok' if ok else 'FAILED'} (source maps kept apart or dropped; pack/unpack round trip; sha mismatch, absolute, '..', backslash, drive, symlink, "
          "hardlink, directory and dot members refused; hardlink in a build refused; credential shapes found, prose not; malformed dist commits refused)")
    return 0 if ok else 1


def main() -> int:
    a = sys.argv[1:]
    if "--self-check" in a:
        return self_check()
    if a[:1] == ["build"]:
        return cmd_build(a[1:])
    if a[:1] == ["dist"]:
        return cmd_dist(a[1:])
    if a[:1] == ["unpack"]:
        opt = lambda k: a[a.index(k) + 1] if k in a else None  # noqa: E731
        unpack(opt("--tar"), opt("--sha"), opt("--out"))
        return 0
    print(__doc__)
    return 1


if __name__ == "__main__":
    sys.exit(main())
