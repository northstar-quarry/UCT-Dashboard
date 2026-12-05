"""AUDIT-2 C1 (12-05): a live bench run on --product-root names the head it pays for, and the root must be clean apart from
the declared overlay. A temporary git repo stands in for the provisioned worktree."""
import os
import subprocess

import pytest

from tools import agent_bench as ab


def _git(root, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", *args], cwd=root, check=True, capture_output=True)


@pytest.fixture
def root(tmp_path):
    r = str(tmp_path / "wt")
    os.makedirs(r)
    _git(r, "init", "-q")
    with open(os.path.join(r, "a.txt"), "w", encoding="utf-8") as fh:
        fh.write("a\n")
    _git(r, "add", "a.txt")
    _git(r, "commit", "-q", "-m", "a")
    for rel in ab.OVERLAY:                                   # the overlay, as provision copies it in (untracked)
        p = os.path.join(r, *rel.split("/"))
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as fh:
            fh.write("overlay\n")
    return r


def _head(r):
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=r, capture_output=True, text=True, check=True).stdout.strip()


def test_clean_root_with_the_overlay_passes(root):
    assert ab.check_product_root(root, _head(root)) == _head(root)


def test_a_missing_or_short_head_is_refused(root):
    with pytest.raises(ab.Refused, match="--product-head"):
        ab.check_product_root(root, None)
    with pytest.raises(ab.Refused, match="--product-head"):
        ab.check_product_root(root, _head(root)[:11])


def test_a_different_head_is_refused(root):
    with pytest.raises(ab.Refused, match="is not HEAD"):
        ab.check_product_root(root, "0" * 40)


def test_a_dirty_root_is_refused(root):
    with open(os.path.join(root, "a.txt"), "a", encoding="utf-8") as fh:   # a tracked product file changed
        fh.write("edited\n")
    with pytest.raises(ab.Refused, match="not clean apart from the overlay"):
        ab.check_product_root(root, _head(root))


def test_an_untracked_non_overlay_file_is_refused(root):
    with open(os.path.join(root, "stray.py"), "w", encoding="utf-8") as fh:
        fh.write("x = 1\n")
    with pytest.raises(ab.Refused, match="stray.py"):
        ab.check_product_root(root, _head(root))
