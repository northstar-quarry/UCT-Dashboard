"""tools/fixture_provenance_guard.py: every rule, and the attack cases from AUDIT-2's review (2026-12-01).

Each case builds a throwaway git repository with a base commit and a head commit and asks the guard for its verdict on
base..head, exactly as CI does on a pull request. No network, no real data: every payload below is invented here.
"""
from __future__ import annotations

import io
import json
import subprocess
import sys
from contextlib import redirect_stdout
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import fixture_provenance_guard as g  # noqa: E402

SENTINEL = "ZZ-CONTENT-SENTINEL-7781"     # must never appear in the guard's output


# ------------------------------------------------------------------------------------------------------ harness

def _bars(n: int) -> list[dict]:
    return [{"t": i, "o": 1.0 + i, "h": 2.0 + i, "l": 0.5 + i, "c": 1.5 + i, "v": 10 + i} for i in range(n)]


GEN_SCRIPT = '''import json, pathlib
rows = [{"symbol": "EXMPL", "eps": 1.25, "src": "fmp-shaped"}]
out = pathlib.Path("tests/fixtures/fmp_like/est.json")
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps({"synthetic": True, "rows": rows}, indent=1) + "\\n", encoding="utf-8", newline="\\n")
'''
GEN_OUTPUT = json.dumps({"synthetic": True, "rows": [{"symbol": "EXMPL", "eps": 1.25, "src": "fmp-shaped"}]},
                        indent=1) + "\n"


def _manifest(generators=(), config=(), sec=("tests/fixtures/edgar/",)) -> str:
    return json.dumps({"schema": g.MANIFEST_SCHEMA, "generators": list(generators), "configFiles": list(config),
                       "publicDomain": {"secDirs": list(sec)}}, indent=1)


FMP_GEN = {"id": "fmp-like", "command": ["tests/fixtures/fmp_like/_generate.py"],
           "needs": ["tests/fixtures/fmp_like/_generate.py"], "outputs": ["tests/fixtures/fmp_like/est.json"]}


class Repo:
    def __init__(self, path: Path):
        self.path = path
        path.mkdir(parents=True)
        self.git("init", "-q", "-b", "master")

    def git(self, *args: str) -> str:
        return subprocess.run(["git", "-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.invalid",
                               "-c", "commit.gpgsign=false", "-C", str(self.path), *args],
                              check=True, capture_output=True, text=True).stdout.strip()

    def write(self, rel: str, data) -> None:
        p = self.path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))

    def rm(self, rel: str) -> None:
        self.git("rm", "-q", rel)

    def mv(self, a: str, b: str) -> None:
        (self.path / b).parent.mkdir(parents=True, exist_ok=True)
        self.git("mv", a, b)

    def allow(self, rows: dict[str, tuple]) -> None:
        """rows: path -> (reason, content-or-sha[, licenceRow]). Content is hashed."""
        out = {}
        for p, (reason, content, *lic) in rows.items():
            sha = content if len(content) == 64 and all(c in "0123456789abcdef" for c in content) else g._sha(
                content.encode() if isinstance(content, str) else content)
            out[p] = g.AllowRow(sha, p, reason, lic[0] if lic else "-")
        self.write(g.ALLOW_PATH, g.render_allow(out))

    def commit(self, msg: str = "c") -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", msg)
        return self.git("rev-parse", "HEAD")


REGISTER = "# register\n\n| # | Use |\n|---|---|\n| T-14 | invented row |\n| **ESC-05** | invented row |\n"
#: Rule tests run generators WITHOUT isolation (Windows dev boxes have none); isolation has its own tests below.
ISO = g.ISOLATE_NONE


@pytest.fixture
def repo(tmp_path):
    r = Repo(tmp_path / "r")
    r.write(g.MANIFEST_PATH, _manifest())
    r.write(g.REGISTER_PATH, REGISTER)
    r.write("tests/fixtures/keep/old.json", '{"a": 1}\n')
    r.allow({"tests/fixtures/keep/old.json": ("grandfathered@0000000000", '{"a": 1}\n')})
    r.base = r.commit("base")
    return r


def check(r: Repo, base: str | None = None) -> g.Report:
    head = r.commit("head")
    return g.evaluate(r.path, base or r.base, head, isolation=ISO)


def verdict(rep: g.Report, path: str) -> g.Verdict:
    [v] = [v for v in rep.verdicts if v.path == path]
    return v


# ------------------------------------------------------------------------------------------------------- scope

@pytest.mark.parametrize("path,expected", [
    ("tests/fixtures/a.json", True),
    ("tests/fixtures/sub/deep/x.csv", True),
    ("tests/fixtures/sub/_generate.py", False),            # code is reviewed as code
    ("tests/fixtures/README.md", False),
    ("tests/fundamentals_pit/fixtures/x.json", True),
    ("app/src/components/calendar/__fixtures__/x.json", True),
    ("edge/bars-edge-router/__fixtures__/x.json", True),
    ("corpus/reference/x.pine", True),
    ("api/data/x.json", True),
    ("api/services/x/fixtures/y.json", True),
    ("api/services/x.json", False),
    ("docs/study/bank/x.json", True),
    ("docs/notebook/evidence/run/walk.json", True),
    ("docs/notes.md", False),
    ("docs/shot.png", False),
    ("tests/golden_judged/x.json", True),
    ("tests/test_x.py", False),
    ("ci/mutants/x.json", False),
    ("app/src/components/chart/x.json", False),
    (g.ALLOW_PATH, False),
    (g.MANIFEST_PATH, False),
])
def test_scope(path, expected):
    assert g.in_scope(path) is expected


# -------------------------------------------------------------------------------------------- rule 1: synthetic

def test_synthetic_fmp_shaped_fixture_with_matching_generator_passes_despite_the_fmp_marker(repo):
    repo.write(g.MANIFEST_PATH, _manifest([FMP_GEN]))
    repo.write("tests/fixtures/fmp_like/_generate.py", GEN_SCRIPT)
    repo.write("tests/fixtures/fmp_like/est.json", GEN_OUTPUT)
    rep = check(repo)
    v = verdict(rep, "tests/fixtures/fmp_like/est.json")
    assert v.passed and v.rule == "synthetic(fmp-like)", v
    assert rep.ok
    assert g.vendor_markers(v.path, GEN_OUTPUT.encode()) == ["fmp"]   # the marker is there; rule order ignores it


def test_synthetic_claim_whose_generator_does_not_reproduce_it_fails(repo):
    repo.write(g.MANIFEST_PATH, _manifest([FMP_GEN]))
    repo.write("tests/fixtures/fmp_like/_generate.py", GEN_SCRIPT)
    swapped = json.dumps({"synthetic": True, "rows": [{"symbol": "REAL", "eps": 9.99, "note": SENTINEL}]})
    repo.write("tests/fixtures/fmp_like/est.json", swapped)
    rep = check(repo)
    v = verdict(rep, "tests/fixtures/fmp_like/est.json")
    assert not v.passed and v.reasons == ["synthetic-not-reproduced(generator-output-differs)"]
    assert not rep.ok


def test_synthetic_claim_is_never_laundered_through_the_allow_list(repo):
    """A file that SAYS synthetic but has no declared generator fails even with a matching allow-list row."""
    content = json.dumps({"synthetic": True, "rows": [1, 2, 3]})
    repo.write("tests/fixtures/claims/x.json", content)
    repo.allow({"tests/fixtures/keep/old.json": ("grandfathered@0000000000", '{"a": 1}\n'),
                "tests/fixtures/claims/x.json": ("hand-written test rows", content)})
    v = verdict(check(repo), "tests/fixtures/claims/x.json")
    assert not v.passed and "synthetic-claim-without-declared-generator" in v.reasons


@pytest.mark.parametrize("content", [
    '{"_note": "SYNTHETIC: invented"}', '{"_meta": {"synthetic": true}}', "# synthetic\na,b\n1,2\n"])
def test_every_claim_form_is_recognised(content):
    name = "x.csv" if content.startswith("#") else "x.json"
    assert g.claims_synthetic(name, content.encode())


def test_a_generator_that_writes_nothing_does_not_reproduce_the_committed_file(repo):
    """The committed outputs are deleted from the scratch tree before the run, so a no-op generator fails, even
    when its `needs` exports the folder that holds the committed output."""
    repo.write(g.MANIFEST_PATH, _manifest([dict(FMP_GEN, needs=["tests/fixtures/fmp_like/_generate.py",
                                                                "tests/fixtures/fmp_like/est.json"])]))
    repo.write("tests/fixtures/fmp_like/_generate.py", "pass\n")
    repo.write("tests/fixtures/fmp_like/est.json", GEN_OUTPUT)
    v = verdict(check(repo), "tests/fixtures/fmp_like/est.json")
    assert not v.passed and v.reasons == ["synthetic-not-reproduced(generator-did-not-write-it)"]


def test_a_crashing_generator_fails_without_echoing_its_output(repo):
    repo.write(g.MANIFEST_PATH, _manifest([FMP_GEN]))
    repo.write("tests/fixtures/fmp_like/_generate.py", f"print('{SENTINEL}'); raise SystemExit(3)\n")
    repo.write("tests/fixtures/fmp_like/est.json", GEN_OUTPUT)
    rep = check(repo)
    assert verdict(rep, "tests/fixtures/fmp_like/est.json").reasons == ["synthetic-not-reproduced(generator-failed(rc=3))"]
    buf = io.StringIO()
    with redirect_stdout(buf):
        g.print_report(rep)
    assert SENTINEL not in buf.getvalue()


def test_changing_a_generator_without_regenerating_its_outputs_fails(repo):
    repo.write(g.MANIFEST_PATH, _manifest([FMP_GEN]))
    repo.write("tests/fixtures/fmp_like/_generate.py", GEN_SCRIPT)
    repo.write("tests/fixtures/fmp_like/est.json", GEN_OUTPUT)
    base = repo.commit("generator in")
    repo.write("tests/fixtures/fmp_like/_generate.py", GEN_SCRIPT.replace("1.25", "2.5"))
    rep = check(repo, base)
    assert not rep.ok
    assert any(e.startswith("declared-output-does-not-reproduce tests/fixtures/fmp_like/est.json")
               for e in rep.policy_errors)


def test_an_oversized_generator_is_refused(repo):
    repo.write(g.MANIFEST_PATH, _manifest([FMP_GEN]))
    repo.write("tests/fixtures/fmp_like/_generate.py", GEN_SCRIPT + "#" + "x" * g.GENERATOR_MAX_BYTES + "\n")
    repo.write("tests/fixtures/fmp_like/est.json", GEN_OUTPUT)
    [reason] = verdict(check(repo), "tests/fixtures/fmp_like/est.json").reasons
    assert reason.startswith("synthetic-not-reproduced(generator-refused(") and "generator-too-large" in reason


# -------------------------------------------------------------------------------------------- rule 2: allow-list

def test_real_file_swapped_into_a_grandfathered_path_fails(repo):
    repo.write("tests/fixtures/keep/old.json", json.dumps({"rows": _bars(300), "src": "polygon", "n": SENTINEL}))
    rep = check(repo)
    v = verdict(rep, "tests/fixtures/keep/old.json")
    assert not v.passed and v.status == "M" and v.reasons == ["allowlist-sha256-mismatch"]
    assert "bar-shaped-without-generator" in v.flags and "vendor-markers:polygon" in v.flags
    buf = io.StringIO()
    with redirect_stdout(buf):
        g.print_report(rep)
    assert SENTINEL not in buf.getvalue() and "FAIL M tests/fixtures/keep/old.json" in buf.getvalue()


def test_modified_file_passes_when_the_allow_list_is_updated_in_the_same_diff(repo):
    new = '{"a": 2}\n'
    repo.write("tests/fixtures/keep/old.json", new)
    repo.allow({"tests/fixtures/keep/old.json": ("test data update: field a", new)})
    rep = check(repo)
    assert verdict(rep, "tests/fixtures/keep/old.json").rule == "allowlist" and rep.ok


def test_a_refreshed_row_may_not_reuse_the_bootstrap_reason(repo):
    new = '{"a": 2}\n'
    repo.write("tests/fixtures/keep/old.json", new)
    repo.allow({"tests/fixtures/keep/old.json": ("grandfathered@0000000000", new)})
    rep = check(repo)
    assert not rep.ok and rep.policy_errors == ["allowlist-row-reuses-bootstrap-reason tests/fixtures/keep/old.json"]


def test_new_file_allow_listed_in_the_same_diff_passes(repo):
    repo.write("tests/fixtures/new/x.json", '{"k": 1}\n')
    repo.allow({"tests/fixtures/keep/old.json": ("grandfathered@0000000000", '{"a": 1}\n'),
                "tests/fixtures/new/x.json": ("hand-made schema sample, no vendor bytes", '{"k": 1}\n', "T-14")})
    rep = check(repo)
    assert verdict(rep, "tests/fixtures/new/x.json").rule == "allowlist" and rep.ok
    assert "allow-list rows added/changed by this diff: 1" in rep.notes


def test_new_big_file_fails_and_is_reported_by_size(repo):
    repo.write("tests/fixtures/new/big.json", json.dumps({"blob": "x" * (g.SIZE_REPORT + 10)}))
    v = verdict(check(repo), "tests/fixtures/new/big.json")
    assert not v.passed and v.reasons == ["not-allowlisted"] and "size>256KB" in v.flags


def test_new_bar_csv_fails_and_is_reported_as_bar_shaped(repo):
    rows = "date,open,high,low,close,volume\n" + "".join(f"2026-01-{i % 28 + 1:02d},1,2,0.5,1.5,10\n" for i in range(250))
    repo.write("docs/study/bank/new.csv", rows)
    v = verdict(check(repo), "docs/study/bank/new.csv")
    assert not v.passed and "bar-shaped-without-generator" in v.flags


def test_a_stale_row_cannot_authorise_a_re_add(repo):
    repo.rm("tests/fixtures/keep/old.json")
    base = repo.commit("deleted, row left behind")
    repo.write("tests/fixtures/keep/old.json", '{"a": 1}\n')
    v = verdict(check(repo, base), "tests/fixtures/keep/old.json")
    assert not v.passed and v.reasons == ["allowlist-row-not-introduced-by-this-diff"]


def test_rename_of_an_allow_listed_file_without_moving_its_row_fails(repo):
    repo.mv("tests/fixtures/keep/old.json", "tests/fixtures/moved/old.json")
    v = verdict(check(repo), "tests/fixtures/moved/old.json")
    assert v.status == "R" and not v.passed and v.reasons == ["renamed-allowlisted-file-row-not-moved"]


def test_rename_of_an_allow_listed_file_with_its_row_moved_passes(repo):
    repo.mv("tests/fixtures/keep/old.json", "tests/fixtures/moved/old.json")
    repo.allow({"tests/fixtures/moved/old.json": ("moved from tests/fixtures/keep/", '{"a": 1}\n')})
    rep = check(repo)
    assert verdict(rep, "tests/fixtures/moved/old.json").rule == "allowlist" and rep.ok


def test_deleted_files_are_ignored(repo):
    repo.rm("tests/fixtures/keep/old.json")
    rep = check(repo)
    assert rep.verdicts == [] and rep.ok


def test_grandfathered_rows_may_only_shrink(repo):
    repo.write("tests/fixtures/new/x.json", '{"k": 1}\n')
    repo.allow({"tests/fixtures/keep/old.json": ("grandfathered@0000000000", '{"a": 1}\n'),
                "tests/fixtures/new/x.json": ("grandfathered@0000000000", '{"k": 1}\n')})
    rep = check(repo)
    assert "grandfathered-rows-grew 1->2" in rep.policy_errors and not rep.ok


def test_out_of_scope_changes_are_not_checked(repo):
    repo.write("api/services/x.py", "x = 1\n")
    repo.write("docs/readme.md", "words\n")
    assert check(repo).verdicts == []


# ---------------------------------------------------------------------------------------- rule 3: SEC, config

FORM4 = ('<?xml version="1.0"?>\n<!-- invented -->\n<ownershipDocument><issuer><issuerCik>0000000000</issuerCik>'
         '</issuer></ownershipDocument>\n')


def test_sec_structured_document_in_an_sec_folder_passes(repo):
    repo.write("tests/fixtures/edgar/form4_x.xml", FORM4)
    assert verdict(check(repo), "tests/fixtures/edgar/form4_x.xml").rule == "sec-public-domain"


def test_sec_folder_does_not_pass_a_vendor_file(repo):
    repo.write("tests/fixtures/edgar/facts.json", json.dumps({"cik": 1, "entityName": "X", "facts": {},
                                                              "source": "financialmodelingprep"}))
    v = verdict(check(repo), "tests/fixtures/edgar/facts.json")
    assert not v.passed and "in-sec-dir-but-not-sec-structured" in v.reasons


def test_sec_structure_outside_an_sec_folder_does_not_pass(repo):
    repo.write("tests/fixtures/other/form4_x.xml", FORM4)
    assert not verdict(check(repo), "tests/fixtures/other/form4_x.xml").passed


@pytest.mark.parametrize("name,body,expected", [
    ("a.json", {"companyfacts": {"cik": 1, "entityName": "X", "facts": {}}, "source": "s"}, True),
    ("a.json", {"accessionNumber": [], "filingDate": [], "form": []}, True),
    ("a.json", {"0": {"cik_str": 1, "ticker": "X", "title": "X"}}, True),
    ("a.json", {"symbol": "X", "eps": 1}, False),
    ("10q_x_0000000000-26-000001_excerpt.htm", "<html><body>x</body></html>", True),
    ("page.htm", "<html><body>x</body></html>", False),
    ("feed_x.atom", '<feed xmlns="http://www.w3.org/2005/Atom"><id>https://www.sec.gov/x</id></feed>', True),
])
def test_sec_structure(name, body, expected):
    data = (json.dumps(body) if isinstance(body, dict) else body).encode()
    assert g.sec_structure(name, data) is expected


def test_config_file_passes_within_its_cap_and_fails_as_bars(repo):
    repo.write(g.MANIFEST_PATH, _manifest(config=[{"path": "docs/flags.json", "maxBytes": 100000, "reason": "flags"}]))
    repo.write("docs/flags.json", '{"f": true}\n')
    base = repo.commit("flags")
    repo.write("docs/flags.json", '{"f": false}\n')
    assert verdict(check(repo, base), "docs/flags.json").rule == "config-file"
    repo.write("docs/flags.json", json.dumps({"bars": _bars(300)}))
    v = verdict(check(repo, base), "docs/flags.json")
    assert not v.passed and "config-file-over-maxBytes-or-bar-shaped" in v.reasons


# ------------------------------------------------------------------------------------------------ probes, CLI

def test_bar_shape_probe_forms():
    assert g.bar_shaped("x.json", json.dumps(_bars(g.BAR_ROWS)).encode())
    assert not g.bar_shaped("x.json", json.dumps(_bars(g.BAR_ROWS - 1)).encode())
    cols = {k: [1.0] * 250 for k in ("open", "high", "low", "close")}
    assert g.bar_shaped("x.json", json.dumps({"series": cols}).encode())
    assert g.bar_shaped("x.json", json.dumps([[i, 1.0, 2.0, 0.5, 1.5, 9] for i in range(250)]).encode())
    import gzip
    assert g.bar_shaped("x.json.gz", gzip.compress(json.dumps(_bars(250)).encode()))


def test_cli_exit_codes_and_needs_generators(repo, capsys):
    repo.write("tests/fixtures/new/x.json", '{"k": 1}\n')
    head = repo.commit("unlisted")
    assert g.main(["--repo", str(repo.path), "--base", repo.base, "--head", head]) == 1
    assert g.main(["--repo", str(repo.path), "--base", repo.base, "--head", head, "--needs-generators"]) == 0
    assert capsys.readouterr().out.strip().endswith("false")
    assert g.main(["--repo", str(repo.path), "--base", repo.base, "--head", repo.base]) == 0


def test_cli_record_refuses_the_bootstrap_reason_and_bootstrap_refuses_to_overwrite(repo):
    assert g.main(["--repo", str(repo.path), "--record", "tests/fixtures/keep/old.json",
                   "--reason", "grandfathered@x"]) == 2
    assert g.main(["--repo", str(repo.path), "--bootstrap"]) == 2
    assert g.main(["--repo", str(repo.path), "--record", "tests/fixtures/keep/old.json", "--reason", "re-check"]) == 0
    rows = g.parse_allow((repo.path / g.ALLOW_PATH).read_text(encoding="utf-8"))
    assert rows["tests/fixtures/keep/old.json"].reason == "re-check"


def test_malformed_policy_files_fail_closed(repo):
    repo.write(g.ALLOW_PATH, "not-a-sha\tpath\treason\t-\n")
    head = repo.commit("bad")
    assert g.main(["--repo", str(repo.path), "--base", repo.base, "--head", head]) == 2


# ------------------------------------------------------------------------- the committed policy files (this repo)

def test_committed_manifest_and_allow_list_are_well_formed():
    m = g.parse_manifest((ROOT / g.MANIFEST_PATH).read_text(encoding="utf-8"))
    rows = g.parse_allow((ROOT / g.ALLOW_PATH).read_text(encoding="utf-8"))
    assert len(m.generators) >= 4 and len(rows) > 5000
    for out in m.outputs:
        assert (ROOT / out).is_file() and g.in_scope(out), out
        assert out not in rows, f"{out} is proven by its generator; an allow-list row would be a second, weaker path"
    for p in m.config_files:
        assert (g.in_scope(p) or g.backstop_subject(p)) and p not in rows, p
    assert all(g.in_scope(p) for p in rows)


def test_committed_generators_reproduce_their_outputs_byte_for_byte():
    """The companion check for AUDIT-2 item 3: every declared synthetic fixture is regenerated at HEAD and compared."""
    m = g.parse_manifest((ROOT / g.MANIFEST_PATH).read_text(encoding="utf-8"))
    blobs = g.Blobs(ROOT)
    try:
        res = g.verify_generators(ROOT, "HEAD", m, blobs, isolation=ISO)
    finally:
        blobs.close()
    assert set(res) == set(m.outputs)
    assert {k: v for k, v in res.items() if v != "ok"} == {}


# ============================================================================ AUDIT-2 round 2 (NO-GO at 138576879e)
# Every attack below starts from a grandfathered REAL-BAR-SHAPED fixture under tests/fixtures/uct_*/ (invented bars
# here, 120 rows: the real uct_* fixtures hold 50-200), and must FAIL on the new head.

REAL = "tests/fixtures/uct_demo/bars_X.json"
REAL_BYTES = json.dumps({"symbol": "X", "bars": _bars(120)}, indent=1) + "\n"
OTHER_BYTES = json.dumps({"symbol": "Y", "bars": [dict(b, c=b["c"] + 0.25) for b in _bars(120)]}, indent=1) + "\n"


@pytest.fixture
def real_repo(tmp_path):
    r = Repo(tmp_path / "r")
    r.write(g.MANIFEST_PATH, _manifest())
    r.write(g.REGISTER_PATH, REGISTER)
    r.write(REAL, REAL_BYTES)
    r.write("tests/fixtures/keep/old.json", '{"a": 1}\n')
    r.rows = {REAL: ("grandfathered@0000000000", REAL_BYTES), "tests/fixtures/keep/old.json":
              ("grandfathered@0000000000", '{"a": 1}\n')}
    r.allow(r.rows)
    r.base = r.commit("base")
    return r


COPY_GEN = '''import pathlib, shutil
dst = pathlib.Path("tests/fixtures/uct_demo/synth_X.json")
dst.parent.mkdir(parents=True, exist_ok=True)
shutil.copyfile("tests/fixtures/uct_demo/bars_X.json", dst)
'''


def test_attack_A_generator_copying_a_real_file_listed_in_needs_fails(real_repo):
    gen = {"id": "copy", "command": ["tests/fixtures/uct_demo/_generate.py"],
           "needs": ["tests/fixtures/uct_demo/_generate.py", REAL], "outputs": ["tests/fixtures/uct_demo/synth_X.json"]}
    real_repo.write(g.MANIFEST_PATH, _manifest([gen]))
    real_repo.write("tests/fixtures/uct_demo/_generate.py", COPY_GEN)
    real_repo.write("tests/fixtures/uct_demo/synth_X.json", REAL_BYTES)
    v = verdict(check(real_repo), "tests/fixtures/uct_demo/synth_X.json")
    assert not v.passed
    assert v.reasons == [f"synthetic-not-reproduced(generator-refused(needs-undeclared-file:{REAL}))"]


def test_attack_A_without_listing_it_the_real_file_is_not_in_the_scratch_tree(real_repo):
    gen = {"id": "copy", "command": ["tests/fixtures/uct_demo/_generate.py"],
           "needs": ["tests/fixtures/uct_demo/_generate.py"], "outputs": ["tests/fixtures/uct_demo/synth_X.json"]}
    real_repo.write(g.MANIFEST_PATH, _manifest([gen]))
    real_repo.write("tests/fixtures/uct_demo/_generate.py", COPY_GEN)
    real_repo.write("tests/fixtures/uct_demo/synth_X.json", REAL_BYTES)
    v = verdict(check(real_repo), "tests/fixtures/uct_demo/synth_X.json")
    assert not v.passed and v.reasons[0].startswith("synthetic-not-reproduced(generator-failed")


def test_G1_a_python_import_outside_the_data_scope_is_an_allowed_need(repo):
    repo.write("api/helpers/rows.py", "ROWS = [{'symbol': 'EXMPL', 'eps': 1.25, 'src': 'fmp-shaped'}]\n")
    gen_src = GEN_SCRIPT.replace('rows = [{"symbol": "EXMPL", "eps": 1.25, "src": "fmp-shaped"}]',
                                 'import sys; sys.path.insert(0, "."); from api.helpers.rows import ROWS as rows')
    repo.write(g.MANIFEST_PATH, _manifest([dict(FMP_GEN, needs=["tests/fixtures/fmp_like/_generate.py",
                                                                "api/helpers/rows.py"])]))
    repo.write("tests/fixtures/fmp_like/_generate.py", gen_src)
    repo.write("tests/fixtures/fmp_like/est.json", GEN_OUTPUT)
    assert verdict(check(repo), "tests/fixtures/fmp_like/est.json").passed


def test_G1_a_folder_in_needs_is_refused_by_the_manifest_parser():
    with pytest.raises(g.GuardError):
        g.parse_manifest(_manifest([dict(FMP_GEN, needs=["tests/fixtures/fmp_like/"])]))


def test_attack_B_copy_to_a_new_path_with_a_record_reason_but_no_register_row_fails(real_repo):
    real_repo.write("tests/fixtures/uct_demo/copy_X.json", REAL_BYTES)
    real_repo.allow({**real_repo.rows, "tests/fixtures/uct_demo/copy_X.json": ("needed for the detector test", REAL_BYTES)})
    rep = check(real_repo)
    v = verdict(rep, "tests/fixtures/uct_demo/copy_X.json")
    assert not v.passed and v.reasons == ["allowlist-new-row-needs-register-row-id"]
    assert "allowlist-row-new-row-needs-register-row-id tests/fixtures/uct_demo/copy_X.json" in rep.policy_errors


@pytest.mark.parametrize("licence", ["T-999", "t-14", "T-14 ", "-"])
def test_attack_B_an_unknown_register_id_fails(real_repo, licence):
    real_repo.write("tests/fixtures/uct_demo/copy_X.json", REAL_BYTES)
    real_repo.allow({**real_repo.rows, "tests/fixtures/uct_demo/copy_X.json": ("reason", REAL_BYTES, licence)})
    assert not verdict(check(real_repo), "tests/fixtures/uct_demo/copy_X.json").passed


def test_attack_B_a_register_row_added_in_the_same_change_does_not_count(real_repo):
    real_repo.write(g.REGISTER_PATH, REGISTER + "| T-900 | added by the same change |\n")
    real_repo.write("tests/fixtures/uct_demo/copy_X.json", REAL_BYTES)
    real_repo.allow({**real_repo.rows, "tests/fixtures/uct_demo/copy_X.json": ("reason", REAL_BYTES, "T-900")})
    assert not verdict(check(real_repo), "tests/fixtures/uct_demo/copy_X.json").passed


def test_G3_a_new_row_naming_an_existing_register_id_passes(real_repo):
    real_repo.write("tests/fixtures/new/x.json", '{"k": 1}\n')
    real_repo.allow({**real_repo.rows, "tests/fixtures/new/x.json": ("schema sample", '{"k": 1}\n', "ESC-05")})
    assert check(real_repo).ok


def test_attack_C_grandfathered_bars_overwritten_with_other_real_bars_and_refreshed_fails(real_repo):
    real_repo.write(REAL, OTHER_BYTES)
    real_repo.allow({**real_repo.rows, REAL: ("refresh: data update", OTHER_BYTES)})
    rep = check(real_repo)
    v = verdict(rep, REAL)
    assert not v.passed and v.reasons == ["allowlist-refresh-needs-register-row(bar-shaped)"]


def test_G3_refresh_that_gains_a_vendor_marker_or_grows_fails(real_repo):
    for new, why in (('{"a": 1, "src": "financialmodelingprep"}\n', "vendor-marker"),
                     ('{"a": 1, "pad": "' + "x" * 40 + '"}\n', "grew>25%")):
        real_repo.write("tests/fixtures/keep/old.json", new)
        real_repo.allow({**real_repo.rows, "tests/fixtures/keep/old.json": ("refresh", new)})
        v = verdict(check(real_repo), "tests/fixtures/keep/old.json")
        assert not v.passed and v.reasons[0].startswith("allowlist-refresh-needs-register-row(") and why in v.reasons[0]


def test_G3_a_small_clean_refresh_of_a_grandfathered_row_passes_without_a_register_row(real_repo):
    real_repo.write("tests/fixtures/keep/old.json", '{"a": 22}\n')
    real_repo.allow({**real_repo.rows, "tests/fixtures/keep/old.json": ("refresh: a=22", '{"a": 22}\n')})
    assert check(real_repo).ok


def test_attack_E_real_bars_outside_the_scope_fail_the_backstop(real_repo):
    real_repo.write("app/src/data/zz_real.json", REAL_BYTES)
    rep = check(real_repo)
    v = verdict(rep, "app/src/data/zz_real.json")
    assert not v.passed and v.reasons == ["backstop-out-of-scope-data"] and v.flags == ["bar-shaped"]


@pytest.mark.parametrize("path,body,flag", [
    ("app/src/x/big.json", json.dumps({"k": "x" * (g.SIZE_REPORT + 1)}), "size>256KB"),
    ("scripts/x/vendor.csv", "a,b\n1,tradingview\n", "vendor-markers:tradingview"),
    ("api/services/x/rows.json.gz", None, "bar-shaped"),
], ids=["size", "marker", "gz-bars"])
def test_G5_backstop_rules(repo, path, body, flag):
    import gzip
    repo.write(path, gzip.compress(REAL_BYTES.encode()) if body is None else body)
    v = verdict(check(repo), path)
    assert not v.passed and flag in v.flags


def test_G5_exemptions_and_clean_files(repo):
    big = json.dumps({"k": "x" * (g.SIZE_REPORT + 1)})
    for p in ("app/package-lock.json", "app/tsconfig.node.json", "edge/x/wrangler.json"):
        repo.write(p, big)
    repo.write("app/src/x/small.json", '{"ok": true}\n')
    repo.allow({"tests/fixtures/keep/old.json": ("grandfathered@0000000000", '{"a": 1}\n')} |
               {f"tests/fixtures/pad/{i}.json": ("pad " + "x" * 150, '{"a": 1}\n', "T-14") for i in range(1200)})
    rep = check(repo)
    assert len((repo.path / g.ALLOW_PATH).read_bytes()) > g.SIZE_REPORT    # the allow-list itself is exempt
    assert rep.verdicts == [] and rep.ok, [(v.path, v.reasons) for v in rep.verdicts] + rep.policy_errors
    assert g.backstop_exempt(g.ALLOW_PATH) and g.backstop_exempt(g.MANIFEST_PATH)


# ----------------------------------------------------------------------------------------- G2: network isolation

NET_GEN = '''import json, pathlib, socket
socket.create_connection(("1.1.1.1", 443), timeout=5).close()       # a "generator" that fetches
out = pathlib.Path("tests/fixtures/fmp_like/est.json")
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps({"synthetic": True, "rows": [{"symbol": "EXMPL", "eps": 1.25, "src": "fmp-shaped"}]},
                          indent=1) + "\\n", encoding="utf-8", newline="\\n")
'''


def test_a_network_fetching_generator_fails_under_the_cli(repo, monkeypatch):
    """CLI default = isolation required. On Linux with `unshare` the fetch has no network and the generator fails
    (exit 1); anywhere isolation cannot be established the guard refuses to decide (exit 2). Never exit 0."""
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    repo.write(g.MANIFEST_PATH, _manifest([FMP_GEN]))
    repo.write("tests/fixtures/fmp_like/_generate.py", NET_GEN)
    repo.write("tests/fixtures/fmp_like/est.json", GEN_OUTPUT)
    head = repo.commit("net")
    assert g.main(["--repo", str(repo.path), "--base", repo.base, "--head", head]) in (1, 2)


def test_isolation_is_refused_off_linux(monkeypatch):
    monkeypatch.setattr(g.sys, "platform", "win32")
    with pytest.raises(g.GuardError, match="network disabled"):
        g.isolation_prefix(g.ISOLATE_REQUIRE, sys.executable)


def test_isolation_fails_closed_without_unshare_or_when_the_probe_reaches_the_network(monkeypatch):
    monkeypatch.setattr(g.sys, "platform", "linux")
    monkeypatch.setattr(g.shutil, "which", lambda _: None)
    with pytest.raises(g.GuardError, match="unshare"):
        g.isolation_prefix(g.ISOLATE_REQUIRE, sys.executable)
    monkeypatch.setattr(g.shutil, "which", lambda _: "/usr/bin/unshare")
    monkeypatch.setattr(g.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 3, b"", b""))
    with pytest.raises(g.GuardError, match="probe returned 3"):
        g.isolation_prefix(g.ISOLATE_REQUIRE, sys.executable)
    monkeypatch.setattr(g.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 0, b"", b""))
    assert g.isolation_prefix(g.ISOLATE_REQUIRE, sys.executable) == [
        "/usr/bin/unshare", "--user", "--map-root-user", "--net", "--"]


def test_the_local_unisolated_flag_is_refused_in_ci(repo, monkeypatch):
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    assert g.main(["--repo", str(repo.path), "--base", repo.base, "--head", repo.base,
                   "--local-unisolated-generators"]) == 2


def test_generators_get_a_minimal_environment(tmp_path, monkeypatch):
    monkeypatch.setenv("GITHUB_TOKEN", "x")
    monkeypatch.setenv("GITHUB_WORKSPACE", "/w")
    env = g._generator_env(tmp_path)
    assert "GITHUB_TOKEN" not in env and "GITHUB_WORKSPACE" not in env and env["HOME"] == str(tmp_path)


# ------------------------------------------------------------------------------------------- G4: source scan

@pytest.mark.parametrize("src,problem", [
    ('URL = "https://financialmodelingprep.com/x"\n', "source-vendor-markers:financialmodelingprep"),
    ("X = (" + ",".join(str(i) for i in range(1001)) + ",)\n", "source-numeric-literals>1000"),
    ('B = "' + "A" * 5000 + '"\n', "source-string-literal>4096B"),
    ("L = [" + ",".join(["'a'"] * 501) + "]\n", "source-container>500-elements"),
], ids=["marker", "numbers", "long-string", "big-container"])
def test_G4_generator_source_scan(repo, src, problem):
    assert problem in g.source_problems(src.encode(), markers=True)
    repo.write(g.MANIFEST_PATH, _manifest([FMP_GEN]))
    repo.write("tests/fixtures/fmp_like/_generate.py", GEN_SCRIPT + src)
    repo.write("tests/fixtures/fmp_like/est.json", GEN_OUTPUT)
    [reason] = verdict(check(repo), "tests/fixtures/fmp_like/est.json").reasons
    assert reason.startswith("synthetic-not-reproduced(generator-refused(") and problem in reason


def test_G4_a_changed_python_need_is_capped_too(repo):
    repo.write("api/helpers/rows.py", 'BLOB = "' + "A" * 5000 + '"\n')
    repo.write(g.MANIFEST_PATH, _manifest([dict(FMP_GEN, needs=["tests/fixtures/fmp_like/_generate.py",
                                                                "api/helpers/rows.py"])]))
    repo.write("tests/fixtures/fmp_like/_generate.py", GEN_SCRIPT)
    repo.write("tests/fixtures/fmp_like/est.json", GEN_OUTPUT)
    [reason] = verdict(check(repo), "tests/fixtures/fmp_like/est.json").reasons
    assert "source-string-literal>4096B:api/helpers/rows.py" in reason


def test_committed_generators_pass_the_source_scan_and_needs_rules():
    m = g.parse_manifest((ROOT / g.MANIFEST_PATH).read_text(encoding="utf-8"))
    blobs = g.Blobs(ROOT)
    try:
        assert g.needs_problems(m, "HEAD", blobs) == {x["id"]: [] for x in m.generators}
    finally:
        blobs.close()


def test_G5_a_declared_config_entry_raises_the_size_cap_and_names_its_markers_but_bars_still_fail(repo):
    cfg = {"path": "app/src/x/catalog.json", "maxBytes": 400000, "allowMarkers": ["tradingview"], "reason": "ours"}
    repo.write(g.MANIFEST_PATH, _manifest(config=[cfg]))
    base = repo.commit("cfg")
    repo.write("app/src/x/catalog.json", json.dumps({"provider": "tradingview", "pad": "x" * (g.SIZE_REPORT + 1)}))
    assert check(repo, base).ok
    repo.write("app/src/x/catalog.json", json.dumps({"provider": "tradingview", "src": "finviz"}))
    assert verdict(check(repo, base), "app/src/x/catalog.json").flags == ["vendor-markers:finviz"]
    repo.write("app/src/x/catalog.json", json.dumps({"rows": _bars(80)}))
    assert verdict(check(repo, base), "app/src/x/catalog.json").flags == ["bar-shaped"]
    with pytest.raises(g.GuardError):
        g.parse_manifest(_manifest(config=[dict(cfg, allowMarkers=["anything"])]))


def test_every_config_cap_is_at_most_125_percent_of_the_file_at_head():
    """AUDIT-2 condition (a): a config exemption is a tight cap, not headroom. A config that grows must bump its
    `maxBytes` in the same reviewed diff."""
    import math
    m = g.parse_manifest((ROOT / g.MANIFEST_PATH).read_text(encoding="utf-8"))
    blobs = g.Blobs(ROOT)
    try:
        for path, cfg in m.config_files.items():
            data = blobs.read("HEAD", path)
            assert data is not None, path
            assert len(data) <= cfg["maxBytes"] <= math.ceil(1.25 * len(data)), (path, len(data), cfg["maxBytes"])
    finally:
        blobs.close()
