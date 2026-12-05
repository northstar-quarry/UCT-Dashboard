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
    return home, wt, target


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
    for link in (os.path.join(wt, "stray_link"), os.path.join(wt, "app", "node_modules")):
        if os.path.lexists(link):                     # node_modules' junction was already unlinked before the refusal
            subprocess.run(["cmd", "/c", "rmdir", link], check=True, capture_output=True)


def test_the_runner_checkout_is_never_deprovisioned():
    with pytest.raises(ab.Refused, match="never deprovisioned"):
        ab.deprovision(ab.REPO)
