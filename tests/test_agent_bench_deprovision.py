"""AUDIT-1 O1 (12-05): `agent_bench.py deprovision` removes a provisioned worktree whose node_modules is a JUNCTION
without emptying the junction's target. A throwaway repo, worktree and junction target under the pytest temp dir."""
import os
import subprocess
import sys

import pytest

from tools import agent_bench as ab

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="junctions are Windows-only")


def _git(cwd, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", *args], cwd=cwd, check=True, capture_output=True)


@pytest.fixture
def pair(tmp_path):
    home = str(tmp_path / "home")
    os.makedirs(home)
    _git(home, "init", "-q")
    with open(os.path.join(home, "a.txt"), "w", encoding="utf-8") as fh:
        fh.write("a\n")
    _git(home, "add", "a.txt")
    _git(home, "commit", "-q", "-m", "a")
    wt = str(tmp_path / "wt")
    _git(home, "worktree", "add", "-q", "--detach", wt)
    target = str(tmp_path / "target_node_modules")
    os.makedirs(os.path.join(target, "pkg"))
    for i in range(5):
        with open(os.path.join(target, f"f{i}.js"), "w", encoding="utf-8") as fh:
            fh.write("x\n")
    with open(os.path.join(target, "pkg", "index.js"), "w", encoding="utf-8") as fh:
        fh.write("y\n")
    os.makedirs(os.path.join(wt, "app"))
    subprocess.run(["cmd", "/c", "mklink", "/J", os.path.join(wt, "app", "node_modules"), target], check=True, capture_output=True)
    ab.write_provision_marker(wt)          # what provision leaves (AUDIT-2 D1)
    return home, wt, target


def _unlink(*links):
    for link in links:
        if os.path.lexists(link):
            subprocess.run(["cmd", "/c", "rmdir", link], check=True, capture_output=True)


def test_no_marker_refuses_before_anything_is_touched(pair):
    home, wt, target = pair
    os.remove(os.path.join(wt, ab.PROVISION_MARKER))
    with pytest.raises(ab.Refused, match="no .bench-provisioned marker"):
        ab.deprovision(wt, git_home=home)
    nm = os.path.join(wt, "app", "node_modules")
    assert ab._is_junction(nm) and len(os.listdir(target)) == 6      # the junction was not even unlinked
    assert os.path.isfile(os.path.join(wt, "a.txt"))
    _unlink(nm)


def test_a_marker_naming_another_directory_refuses(pair, tmp_path):
    home, wt, target = pair
    with open(os.path.join(wt, ab.PROVISION_MARKER), "w", encoding="utf-8") as fh:
        fh.write('{"dir": "%s", "head": "%s"}\n' % (str(tmp_path / "elsewhere").replace("\\", "/"), ab._head_of(wt)))
    with pytest.raises(ab.Refused, match="names another directory"):
        ab.deprovision(wt, git_home=home)
    assert os.path.exists(wt) and ab._is_junction(os.path.join(wt, "app", "node_modules"))
    _unlink(os.path.join(wt, "app", "node_modules"))


def test_a_marker_from_another_head_refuses(pair):
    home, wt, target = pair
    _git(wt, "commit", "-q", "--allow-empty", "-m", "moved on")       # HEAD is no longer the marked one
    with pytest.raises(ab.Refused, match="names head"):
        ab.deprovision(wt, git_home=home)
    assert os.path.exists(wt) and len(os.listdir(target)) == 6
    _unlink(os.path.join(wt, "app", "node_modules"))


def test_a_registered_worktree_without_marker_is_never_removed(tmp_path):
    """A mistyped --dir: another registered worktree (no marker, uncommitted work) is refused and keeps its work."""
    home = str(tmp_path / "h2")
    os.makedirs(home)
    _git(home, "init", "-q")
    _git(home, "commit", "-q", "--allow-empty", "-m", "a")
    other = str(tmp_path / "audit_tree")
    _git(home, "worktree", "add", "-q", "--detach", other)
    with open(os.path.join(other, "wip.txt"), "w", encoding="utf-8") as fh:
        fh.write("uncommitted\n")
    with pytest.raises(ab.Refused, match="marker"):
        ab.deprovision(other, git_home=home)
    assert os.path.isfile(os.path.join(other, "wip.txt"))


def test_deprovision_unlinks_the_junction_and_keeps_the_target(pair):
    home, wt, target = pair
    before = sorted(os.listdir(target))
    info = ab.deprovision(wt, git_home=home)
    assert info["node_modules"] == "junction removed"
    assert os.path.normcase(info["target"]) == os.path.normcase(os.path.abspath(target))
    assert sorted(os.listdir(target)) == before                       # the target is untouched
    assert os.path.isfile(os.path.join(target, "pkg", "index.js"))
    assert not os.path.exists(wt)                                     # the worktree is gone
    wl = subprocess.run(["git", "worktree", "list"], cwd=home, capture_output=True, text=True).stdout
    assert os.path.basename(wt) not in wl


def test_another_link_in_the_worktree_refuses_and_keeps_everything(pair, tmp_path):
    home, wt, target = pair
    other = str(tmp_path / "other_target")
    os.makedirs(other)
    with open(os.path.join(other, "keep.txt"), "w", encoding="utf-8") as fh:
        fh.write("k\n")
    subprocess.run(["cmd", "/c", "mklink", "/J", os.path.join(wt, "stray_link"), other], check=True, capture_output=True)
    with pytest.raises(ab.Refused, match="a link remains"):
        ab.deprovision(wt, git_home=home)
    assert os.path.isfile(os.path.join(other, "keep.txt"))
    assert os.path.exists(wt)
    assert len(os.listdir(target)) == 6
    # leave nothing for the temp-dir cleanup to walk: unlink both junctions (rmdir without /s = the links only)
    _unlink(os.path.join(wt, "stray_link"), os.path.join(wt, "app", "node_modules"))   # node_modules may already be unlinked


def _conflicting_home(tmp_path):
    """A repo whose branches `a` and `b` change the same line of the base commit differently."""
    home = str(tmp_path / "chome")
    os.makedirs(home)
    _git(home, "init", "-q")
    with open(os.path.join(home, "f.txt"), "w", encoding="utf-8") as fh:
        fh.write("base\n")
    os.makedirs(os.path.join(home, "app"))
    with open(os.path.join(home, "app", "keep.txt"), "w", encoding="utf-8") as fh:
        fh.write("k\n")
    _git(home, "add", "f.txt", "app/keep.txt")
    _git(home, "commit", "-q", "-m", "base")
    base = subprocess.run(["git", "rev-parse", "HEAD"], cwd=home, capture_output=True, text=True).stdout.strip()
    for br in ("a", "b"):
        _git(home, "checkout", "-q", "-b", br, base)
        with open(os.path.join(home, "f.txt"), "w", encoding="utf-8") as fh:
            fh.write(f"{br}\n")
        _git(home, "commit", "-q", "-am", br)
    _git(home, "checkout", "-q", "--detach", base)
    return home, base


def test_a_refused_provision_leaves_no_worktree_and_the_next_provision_works(tmp_path, monkeypatch):
    """D1 (12-05 dry run): a merge conflict refuses AND removes the half-made worktree (it holds no link yet), so the
    next provision into the same directory succeeds and deprovision removes it cleanly."""
    if not str(tmp_path).lower().startswith("c:\\w\\"):
        pytest.skip("provision makes worktrees under C:/w only: run with --basetemp under C:/w")
    import argparse
    home, base = _conflicting_home(tmp_path)
    runner = tmp_path / "runner"
    os.makedirs(runner / "app" / "node_modules" / "pkg")
    (runner / "app" / "node_modules" / "pkg" / "index.js").write_text("y\n", encoding="utf-8")
    monkeypatch.setattr(ab, "GIT_HOME", home)
    monkeypatch.setattr(ab, "REPO", str(runner))
    monkeypatch.setattr(ab, "OVERLAY", ())
    wt = str(tmp_path / "scratch")
    with pytest.raises(ab.Refused, match="conflicts.*was removed"):
        ab.cmd_provision(argparse.Namespace(dir=wt, ref=base, merge=["a", "b"], junction=True))
    assert not os.path.lexists(wt)
    wl = subprocess.run(["git", "worktree", "list"], cwd=home, capture_output=True, text=True).stdout
    assert "scratch" not in wl
    assert os.path.isfile(runner / "app" / "node_modules" / "pkg" / "index.js")
    assert ab.cmd_provision(argparse.Namespace(dir=wt, ref=base, merge=["a"], junction=True)) == 0
    assert os.path.isfile(os.path.join(wt, ab.PROVISION_MARKER)) and ab._is_junction(os.path.join(wt, "app", "node_modules"))
    info = ab.deprovision(wt, git_home=home)
    assert info["node_modules"] == "junction removed" and not os.path.exists(wt)
    assert os.path.isfile(runner / "app" / "node_modules" / "pkg" / "index.js")


def test_a_refused_provision_with_a_link_inside_is_left_alone(tmp_path, monkeypatch):
    """The cleanup never removes a tree that holds a link: it is left for the WORKTREE-POLICY steps."""
    calls = []
    wt = tmp_path / "t"
    os.makedirs(wt)
    target = tmp_path / "tgt"
    os.makedirs(target)
    (target / "keep.txt").write_text("k\n", encoding="utf-8")
    subprocess.run(["cmd", "/c", "mklink", "/J", str(wt / "lnk"), str(target)], check=True, capture_output=True)
    msg = ab._remove_refused_tree(str(wt), lambda *a, **k: calls.append(a))
    assert "LEFT" in msg and not calls and (target / "keep.txt").is_file()
    _unlink(str(wt / "lnk"))


def test_is_junction_without_isjunction_still_sees_a_junction(tmp_path, monkeypatch):
    """AUDIT-1 A: on a Python without os.path.isjunction (< 3.12) a junction must NOT read as 'not a link'."""
    target = tmp_path / "tgt"
    os.makedirs(target)
    link = tmp_path / "lnk"
    subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], check=True, capture_output=True)
    plain = tmp_path / "plain"
    os.makedirs(plain)
    monkeypatch.delattr(os.path, "isjunction", raising=False)
    assert ab._is_junction(str(link)) is True              # the reparse-point attribute decides
    assert ab._is_junction(str(plain)) is False
    _unlink(str(link))


def test_is_junction_fails_closed_when_nothing_can_tell(tmp_path, monkeypatch):
    """No isjunction and no st_file_attributes: an existing entry counts AS a link, so the refused-tree cleanup leaves
    the tree (never walks or removes it)."""
    plain = tmp_path / "plain"
    os.makedirs(plain)
    (plain / "f.txt").write_text("x\n", encoding="utf-8")
    real_lstat = os.lstat

    class _St:
        def __init__(self, st):
            self.st_mode = st.st_mode

    monkeypatch.delattr(os.path, "isjunction", raising=False)
    monkeypatch.setattr(os, "lstat", lambda p, *a, **k: _St(real_lstat(p, *a, **k)))
    assert ab._is_junction(str(plain)) is True
    calls = []
    msg = ab._remove_refused_tree(str(plain), lambda *a, **k: calls.append(a))
    assert "LEFT" in msg and not calls and (plain / "f.txt").is_file()


def test_the_runner_checkout_is_never_deprovisioned():
    with pytest.raises(ab.Refused, match="never deprovisioned"):
        ab.deprovision(ab.REPO)
