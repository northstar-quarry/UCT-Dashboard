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


def test_the_runner_checkout_is_never_deprovisioned():
    with pytest.raises(ab.Refused, match="never deprovisioned"):
        ab.deprovision(ab.REPO)
