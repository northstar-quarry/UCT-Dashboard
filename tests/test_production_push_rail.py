"""Only promote-production.yml may move `production` (AUDIT-1, 2026-12-01).

The owner's ruleset change (design note §7 step 3) makes "GitHub Actions" the ONLY bypass actor for updates to
`production`. That bypass is shared by EVERY workflow token with `contents: write`, not just the promotion's: any
workflow that could push `production` would bypass the AUDIT gate (tools/audit_promote.py) entirely. These rails read
.github/workflows/*.yml only (no API) and assert:
  1. no workflow other than promote-production.yml PUSHES `production`: git push targets, update-ref, refspecs,
     `refs/heads/production`, API writes to git/refs/heads/production, contents/merges API writes onto branch production,
     and actions configured with `branch: production`;
  2. no other workflow both HOLDS `contents: write` (workflow or job level, `write-all` included) AND references a
     production ref at all;
  3. a workflow with NO permissions block anywhere runs on the repo's default token (`read` as of 2026-12-01, a setting
     these rails cannot see): the ones that reference a production ref are pinned in DEFAULT_TOKEN_READERS, so a new one
     fails here until it declares `contents: read` (or is reviewed and added).
Each rule is mutation-proved on a temporary copy of the directory with a planted workflow.
"""
from __future__ import annotations

import pathlib
import re
import shutil

import pytest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
WF_DIR = ROOT / ".github" / "workflows"
PROMOTER = "promote-production.yml"
#: workflows with no permissions block that READ production refs (ls-remote / fetch); repo default token is read-only.
#: Recommendation (integrator): give each an explicit `permissions: contents: read` and drop it from this set.
DEFAULT_TOKEN_READERS = {"master-deploy-gate.yml"}

_P = r"(?<![\w.-])production(?![\w-])"          # `production` as a branch token (not production-deps, not prod)
REF_PATTERNS = [
    r"refs/heads/production\b", r"\bheads/production\b", r"\borigin/production\b",
    r"\bref[=:]\s*['\"]?production\b", r"\bbranch(?:es)?[=:]\s*\[?\s*['\"]?production\b", r":production\b",
    r"\bgit\b[^\n]*\b(?:push|fetch|ls-remote|update-ref|checkout|switch|branch|reset|merge|rebase|rev-parse|log|diff)\b[^\n]*" + _P,
]
PUSH_PATTERNS = [
    r"\bgit\b[^\n]*\bpush\b[^\n]*(?:" + _P + r"|refs/heads/production)",         # git push … production / :refs/heads/production
    r"\bgit\b[^\n]*\bupdate-ref\b[^\n]*refs/heads/production",
    r"(?:-X|--method)\s*(?:PATCH|POST|PUT|DELETE)\b[^\n]*git/refs?/heads/production",
    r"git/refs?/heads/production[^\n]*(?:-X|--method)\s*(?:PATCH|POST|PUT|DELETE)\b",
    r"(?:-X|--method)\s*(?:POST|PUT)\b[^\n]*(?:/merges|/contents/)[^\n]*\b(?:base|branch)=['\"]?production\b",
    r"(?:/merges|/contents/)[^\n]*(?:-X|--method)\s*(?:POST|PUT)\b[^\n]*\b(?:base|branch)=['\"]?production\b",
    r"\b(?:base|branch)=['\"]?production\b[^\n]*(?:-X|--method)\s*(?:POST|PUT)\b[^\n]*(?:/merges|/contents/)",
    r"^\s*(?:branch|ref|target-branch|target_branch):\s*['\"]?production['\"]?\s*$",   # an action's `with:` input
]


def _joined(text: str) -> str:
    """Shell line continuations joined, so a multi-line `git push \\` / `gh api \\` command is one line."""
    return re.sub(r"\\\s*\n\s*", " ", text)


def references_production(text: str) -> bool:
    t = _joined(text)
    return any(re.search(p, t, re.M) for p in REF_PATTERNS)


def pushes_production(text: str) -> list[str]:
    t = _joined(text)
    hits = []
    for p in PUSH_PATTERNS:
        hits += [m.group(0).strip()[:160] for m in re.finditer(p, t, re.M)]
    return hits


def _perm_write(p) -> bool:
    return p == "write-all" or (isinstance(p, dict) and str(p.get("contents", "")).lower() == "write")


def contents_write(doc: dict) -> bool:
    if _perm_write(doc.get("permissions")):
        return True
    return any(_perm_write((j or {}).get("permissions")) for j in (doc.get("jobs") or {}).values())


def no_permissions_anywhere(doc: dict) -> bool:
    return doc.get("permissions") is None and all((j or {}).get("permissions") is None for j in (doc.get("jobs") or {}).values())


def scan(wf_dir: pathlib.Path) -> dict[str, list[str]]:
    """{rule: [violations]} over every *.yml / *.yaml in `wf_dir`."""
    out = {"push": [], "write_and_ref": [], "default_token_ref": []}
    files = sorted(list(wf_dir.glob("*.yml")) + list(wf_dir.glob("*.yaml")))
    assert files, f"no workflows found in {wf_dir}"
    for f in files:
        text = f.read_text(encoding="utf-8")
        doc = yaml.safe_load(text) or {}
        if f.name == PROMOTER:
            continue
        hits = pushes_production(text)
        if hits:
            out["push"].append(f"{f.name}: {hits}")
        if contents_write(doc) and references_production(text):
            out["write_and_ref"].append(f.name)
        if no_permissions_anywhere(doc) and references_production(text) and f.name not in DEFAULT_TOKEN_READERS:
            out["default_token_ref"].append(f.name)
    return out


# ── the rails on the real directory ────────────────────────────────────────────────────────────────────────────

def test_no_workflow_but_the_promoter_pushes_production():
    assert scan(WF_DIR)["push"] == []


def test_no_other_workflow_holds_contents_write_and_references_production():
    assert scan(WF_DIR)["write_and_ref"] == []


def test_default_token_workflows_that_reference_production_are_pinned():
    assert scan(WF_DIR)["default_token_ref"] == []
    for name in DEFAULT_TOKEN_READERS:            # each pinned one must still exist, read production, and not push it
        text = (WF_DIR / name).read_text(encoding="utf-8")
        assert references_production(text) and not pushes_production(text), name


# ── controls: the detectors see the real promoter, and do not fire on mere words ────────────────────────────────

def test_the_detectors_see_the_real_promotion_push():
    text = (WF_DIR / PROMOTER).read_text(encoding="utf-8")
    assert pushes_production(text), "the promoter's own push must be detected, or the rail proves nothing"
    assert contents_write(yaml.safe_load(text)) and references_production(text)


@pytest.mark.parametrize("text", [
    "name: UCT Agent server tests (production dependency set)\n",
    'on:\n  workflow_run:\n    workflows: ["promote to production"]\n',
    "run: python census.py --lane production\n",
    "run: echo production-deps\n",
])
def test_plain_words_are_not_production_refs(text):
    assert not references_production(text) and not pushes_production(text)


@pytest.mark.parametrize("cmd", [
    "git push origin HEAD:production",
    "git push origin $SHA:refs/heads/production",
    "git push --force origin production",
    "git push origin \\\n  \"$T\":refs/heads/production",
    "git update-ref refs/heads/production $SHA",
    "gh api --method PATCH repos/$R/git/refs/heads/production -f sha=$S",
    "gh api repos/$R/git/refs/heads/production -X PATCH -f sha=$S -F force=true",
    "gh api --method POST repos/$R/merges -f base=production -f head=master",
    "gh api --method PUT repos/$R/contents/x.txt -f branch=production -f content=eA==",
    "curl -X PATCH https://api.github.com/repos/o/r/git/refs/heads/production -d '{}'",
])
def test_every_push_form_is_detected(cmd):
    assert pushes_production(cmd), cmd


def test_an_action_input_branch_production_is_a_push():
    text = "      - uses: some/push-action@v1\n        with:\n          branch: production\n"
    assert pushes_production(text)


# ── mutation proofs: plant a workflow in a COPY of the directory; each rule must fail ─────────────────────────────

PLANT_PUSH = """name: planted pusher
on: workflow_dispatch
permissions:
  contents: read
jobs:
  p:
    runs-on: ubuntu-latest
    steps:
      - run: git push origin "$GITHUB_SHA":refs/heads/production
"""
PLANT_WRITE_REF = """name: planted writer
on: workflow_dispatch
jobs:
  w:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - run: git ls-remote origin refs/heads/production
"""
PLANT_WRITE_ALL_REF = """name: planted write-all
on: workflow_dispatch
permissions: write-all
jobs:
  w:
    runs-on: ubuntu-latest
    steps:
      - run: git fetch origin production
"""
PLANT_DEFAULT_TOKEN_REF = """name: planted default-token reader
on: workflow_dispatch
jobs:
  r:
    runs-on: ubuntu-latest
    steps:
      - run: git rev-parse origin/production
"""


@pytest.fixture()
def wf_copy(tmp_path):
    d = tmp_path / "workflows"
    shutil.copytree(WF_DIR, d)
    assert scan(d) == {"push": [], "write_and_ref": [], "default_token_ref": []}      # the copy starts clean
    return d


def _plant(d: pathlib.Path, name: str, text: str) -> None:
    with open(d / name, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)


def test_mutation_a_planted_pusher_fails_the_push_rail(wf_copy):
    _plant(wf_copy, "planted-pusher.yml", PLANT_PUSH)
    assert any(v.startswith("planted-pusher.yml") for v in scan(wf_copy)["push"])
    (wf_copy / "planted-pusher.yml").unlink()
    assert scan(wf_copy)["push"] == []                                                  # restored: green again


@pytest.mark.parametrize("name,text", [("planted-writer.yml", PLANT_WRITE_REF), ("planted-write-all.yml", PLANT_WRITE_ALL_REF)])
def test_mutation_contents_write_plus_a_production_ref_fails(wf_copy, name, text):
    _plant(wf_copy, name, text)
    assert name in scan(wf_copy)["write_and_ref"]
    (wf_copy / name).unlink()
    assert scan(wf_copy)["write_and_ref"] == []


def test_mutation_a_new_default_token_reader_fails(wf_copy):
    _plant(wf_copy, "planted-reader.yml", PLANT_DEFAULT_TOKEN_REF)
    assert "planted-reader.yml" in scan(wf_copy)["default_token_ref"]
    (wf_copy / "planted-reader.yml").unlink()
    assert scan(wf_copy)["default_token_ref"] == []


def test_mutation_a_copy_of_the_promoter_under_another_name_fails(wf_copy):
    _plant(wf_copy, "promote-production-copy.yml", (WF_DIR / PROMOTER).read_text(encoding="utf-8"))
    s = scan(wf_copy)
    assert any(v.startswith("promote-production-copy.yml") for v in s["push"])
    assert "promote-production-copy.yml" in s["write_and_ref"]
