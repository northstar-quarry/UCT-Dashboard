"""The full-population census (tools/pine_coverage/census_full.py, docs/pine/COVERAGE-MAP-FULL-2026-11-20.md).

The coverage map measures 679 scripts; the full census measures every open-source script the survey's query
vocabulary returns (~5,000), on GitHub runners, ALONGSIDE the 679 line (never replacing it). What is held here:

- the committed population file carries IDENTIFIERS ONLY (the repo is public; most of these scripts are
  licence-held): no title, author or text, a 64-hex sha256 per row, one key per script;
- the full map measured that population and says which of its scripts have no row;
- the full roadmap is what `parity_roadmap.build` derives from the full map and its own facts (one rule for both
  views), and the 679 map and roadmap are still the sample's;
- the shard split covers every row exactly once, and the envelope the rows travel in cannot be read without the
  operator's private key;
- the workflow uploads only the sealed envelope.
"""
from __future__ import annotations

import json
import pathlib
import re
import shutil
import subprocess
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools" / "pine_coverage"))

from tools.pine_coverage import census_full as cf  # noqa: E402
from tools.pine_coverage import parity_roadmap as pr  # noqa: E402

PINE = ROOT / "docs" / "pine"
POPULATION = PINE / "census-full" / "population.json"
FULL_MAP = PINE / "coverage-map-full.json"
FULL_ROADMAP = PINE / "parity-roadmap-full.json"
WORKFLOW = ROOT / ".github" / "workflows" / "pine-census-full.yml"

ROW_KEYS = {"key", "population", "scriptIdPart", "rev", "sha256", "agreeCount", "kind", "pineVersion", "inSample679",
            "textChangedSince679"}
EXAMPLE_KEYS = {"key", "sha256", "item", "collection"}


@pytest.fixture(scope="module")
def population():
    return json.loads(POPULATION.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def full_map():
    return json.loads(FULL_MAP.read_text(encoding="utf-8"))


def identifier_problems(pop):
    """Every reason a population document is not identifiers-only ([] when it is)."""
    bad = []
    if pop.get("schema") != cf.POPULATION_SCHEMA:
        bad.append("schema")
    seen = set()
    for r in pop.get("rows", []):
        extra = set(r) - ROW_KEYS
        if extra:
            bad.append("%s carries %s" % (r.get("key"), sorted(extra)))
        if not re.fullmatch(r"[0-9a-f]{64}", str(r.get("sha256"))):
            bad.append("%s sha256" % r.get("key"))
        if r.get("population") not in cf.POPULATIONS or not str(r.get("key")).startswith(r.get("population", "?") + ":"):
            bad.append("%s population" % r.get("key"))
        if r.get("key") in seen:
            bad.append("%s twice" % r.get("key"))
        seen.add(r.get("key"))
    for e in pop.get("examples", []):
        if set(e) - EXAMPLE_KEYS:
            bad.append("example %s carries %s" % (e.get("key"), sorted(set(e) - EXAMPLE_KEYS)))
    return bad


def test_the_population_file_holds_identifiers_only(population):
    assert identifier_problems(population) == []
    assert population["total"] == len(population["rows"])
    assert sum(c["scripts"] for c in population["counts"].values()) == len(population["rows"])


def test_the_identifier_rail_can_fail(population):
    """Control: a row that carries a title or a source line, or a short hash, is refused by name."""
    r = dict(population["rows"][0])
    for bad_row in ({**r, "title": "x"}, {**r, "source": "//@version=5"}, {**r, "sha256": "abc"}):
        assert identifier_problems({**population, "rows": [bad_row]}) != []


def test_the_full_map_measured_the_population_and_names_what_it_did_not(population, full_map):
    keys = {r["key"] for r in population["rows"]}
    measured = {s["key"] for s in full_map["scripts"]}
    c = full_map["census"]
    assert measured <= keys
    assert sorted(keys - measured) == c["unmeasured"]
    assert c["populationScripts"] == len(keys) and c["measured"] == len(measured)
    raw = POPULATION.read_text(encoding="utf-8").replace("\r\n", "\n")
    import hashlib
    assert c["populationSha256"] == hashlib.sha256(raw.encode("utf-8")).hexdigest(), (
        "the full map was stamped against another population file: re-stamp (census_full.py stamp)")


def test_the_full_roadmap_is_what_the_full_map_gives():
    assert pr.check(str(FULL_MAP), str(FULL_ROADMAP)) == [], (
        "parity-roadmap-full.json is not what coverage-map-full.json gives; rebuild: python tools/pine_coverage/"
        "parity_roadmap.py build --map docs/pine/coverage-map-full.json --facts docs/pine/parity-roadmap-full.json "
        "--out docs/pine/parity-roadmap-full.json")


def test_the_full_demand_view_is_what_the_full_roadmap_gives(tmp_path):
    out = tmp_path / "demand.json"
    cf.main(["demand", "--population", str(POPULATION), "--roadmap", str(FULL_ROADMAP), "--out", str(out)])
    assert json.loads(out.read_text(encoding="utf-8")) == json.loads(
        (PINE / "demand-ranking-full.json").read_text(encoding="utf-8")), (
        "demand-ranking-full.json is stale: python tools/pine_coverage/census_full.py demand --population "
        "docs/pine/census-full/population.json --roadmap docs/pine/parity-roadmap-full.json "
        "--out docs/pine/demand-ranking-full.json")


def test_the_pages_tables_are_the_jsons(tmp_path):
    """The page's generated tables (headline, populations, versions, units, build order, demand) are what `report`
    derives from the committed JSON today: a re-measure that moves a number, or a hand edit, reds here."""
    out = tmp_path / "tables.md"
    cf.main(["report", "--full-map", str(FULL_MAP), "--full-roadmap", str(FULL_ROADMAP),
             "--map", str(PINE / "coverage-map.json"), "--roadmap", str(PINE / "parity-roadmap.json"),
             "--population", str(POPULATION), "--demand", str(PINE / "demand-ranking-full.json"), "--out", str(out)])
    page = (PINE / "COVERAGE-MAP-FULL-2026-11-20.md").read_text(encoding="utf-8").replace("\r\n", "\n")
    rows = [l for l in out.read_text(encoding="utf-8").splitlines() if l.startswith("| ") and "679 sample inside" not in l]
    missing = [l for l in rows if l not in page]
    assert len(rows) > 100 and not missing, "tables on the page differ from the JSON's: %s" % missing[:3]


def test_the_679_line_is_still_the_sample():
    """ALONGSIDE, never replacing: the comparable line keeps measuring the 679-script sample."""
    m = json.loads((PINE / "coverage-map.json").read_text(encoding="utf-8"))
    rd = json.loads((PINE / "parity-roadmap.json").read_text(encoding="utf-8"))
    assert m["headline"]["sample"] == 679 and rd["headline"]["sample"] == 679
    assert "census" not in m


def test_the_full_map_holds_no_source_text(full_map):
    """The map is aggregates and identifiers like the sample's map: no refusal text, no source line."""
    text = FULL_MAP.read_text(encoding="utf-8")
    assert "//@version" not in text and '"refusals"' not in text and '"text":' not in text


def test_the_shards_cover_every_row_once():
    rows = [{"key": "p:%03d" % i} for i in range(103)]
    for of in (1, 3, 4, 6, 8):
        parts = [cf.shard_of(rows, s, of) for s in range(1, of + 1)]
        keys = [r["key"] for p in parts for r in p]
        assert sorted(keys) == sorted(r["key"] for r in rows) and len(keys) == len(set(keys))
        assert max(map(len, parts)) - min(map(len, parts)) <= 1


def _shard_run(tmp_path, monkeypatch, answers):
    """cmd_shard over a 12-row ecosystem population whose pine-facade answers are `answers` (per row index)."""
    import hashlib
    rows = [{"key": "ecosystem:s%02d" % i, "population": "ecosystem", "scriptIdPart": "PUB;%02d" % i, "rev": "1.0",
             "sha256": hashlib.sha256(("src %d" % i).encode()).hexdigest()} for i in range(12)]
    pop = tmp_path / "pop.json"
    pop.write_text(json.dumps({"schema": cf.POPULATION_SCHEMA, "rows": rows, "examples": []}), encoding="utf-8")
    asked, slept = [], []

    def facade(sid, rev="last"):
        i = int(sid.split(";")[1])
        asked.append(i)
        a = answers(i)
        return ({"source": "src %d" % i, "scriptAccess": "open_no_auth", "version": rev, "kind": "study"}, "ok") \
            if a == "ok" else (None, a)
    monkeypatch.setattr(cf, "facade", facade)
    monkeypatch.setattr(cf.time, "sleep", lambda s: slept.append(s))
    cf.main(["shard", "--population", str(pop), "--shard", "1", "--of", "1", "--out", str(tmp_path / "w")])
    rep = json.loads((tmp_path / "w" / "fetch_report.json").read_text(encoding="utf-8"))
    return rep, asked, slept


def test_a_refusal_is_recorded_by_name_backed_off_from_and_never_retried(tmp_path, monkeypatch):
    rep, asked, slept = _shard_run(tmp_path, monkeypatch, lambda i: "http-429" if i in (3, 7) else "ok")
    assert sorted(asked) == list(range(12)) and len(asked) == 12, "every script asked once, a refused one never again"
    assert [u["key"] for u in rep["unfetched"]] == ["ecosystem:s03", "ecosystem:s07"]
    assert rep["ok"] == 10 and rep["refusals"] == 2 and rep["stopped"] is None
    assert sum(1 for s in slept if s >= 60) == 2, "each refusal is followed by a back-off of at least 60 s"


def test_the_shard_stops_asking_after_five_refusals_in_a_row(tmp_path, monkeypatch):
    rep, asked, _slept = _shard_run(tmp_path, monkeypatch, lambda i: "http-403" if i >= 2 else "ok")
    assert asked == [0, 1, 2, 3, 4, 5, 6], "five refusals in a row, then no further request"
    assert rep["stopped"] and rep["ok"] == 2
    assert [u["key"] for u in rep["unfetched"]] == ["ecosystem:s%02d" % i for i in range(2, 12)]


@pytest.mark.skipif(shutil.which("openssl") is None, reason="openssl is not on this machine")
def test_the_envelope_needs_the_private_key(tmp_path):
    priv, pub = tmp_path / "k.pem", tmp_path / "pub.pem"
    subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(priv)],
                   check=True, capture_output=True)
    subprocess.run(["openssl", "pkey", "-in", str(priv), "-pubout", "-out", str(pub)], check=True, capture_output=True)
    w = tmp_path / "w"
    (w / "prod").mkdir(parents=True)
    secret = '{"key":"reference:x","refusals":[{"text":"plot(close)  // a licence-held line"}]}\n'
    (w / "prod" / "census.jsonl").write_text(secret, encoding="utf-8")
    cf.main(["seal", "--pubkey", str(pub), "--root", str(w), "--out", str(tmp_path / "out" / "s1"),
             str(w / "prod" / "census.jsonl")])
    sealed = sorted(p.name for p in (tmp_path / "out").iterdir())
    assert sealed == ["s1.key.enc", "s1.tgz.enc"], "only the envelope is left beside the upload"
    blob = b"".join(p.read_bytes() for p in (tmp_path / "out").iterdir())
    assert b"licence-held" not in blob and b"reference:x" not in blob
    cf.main(["unseal", "--privkey", str(priv), "--sealed", str(tmp_path / "out" / "s1"), "--out", str(tmp_path / "un")])
    assert (tmp_path / "un" / "prod" / "census.jsonl").read_text(encoding="utf-8") == secret
    other = tmp_path / "other.pem"
    subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(other)],
                   check=True, capture_output=True)
    with pytest.raises(subprocess.CalledProcessError):
        cf.main(["unseal", "--privkey", str(other), "--sealed", str(tmp_path / "out" / "s1"), "--out", str(tmp_path / "x")])


def test_the_workflow_uploads_only_the_sealed_envelope():
    text = WORKFLOW.read_text(encoding="utf-8")
    uploads = re.findall(r"uses: actions/upload-artifact@v4\n(?:.*\n){0,3}?\s+path: (.+)", text)
    assert uploads and set(uploads) == {"${{ runner.temp }}/out/", "${{ runner.temp }}/clear/"}, uploads
    clear = [l.strip() for l in text.splitlines() if "RUNNER_TEMP/clear" in l or "runner.temp }}/clear" in l]
    assert all(l == 'mkdir -p "$RUNNER_TEMP/clear"' or l == "path: ${{ runner.temp }}/clear/"
               or '--counts-out "$RUNNER_TEMP/clear/' in l for l in clear), "only --counts-out writes there"
    lines = text.splitlines()
    writers = [i for i, line in enumerate(lines) if "$RUNNER_TEMP/out" in line]
    assert len(writers) == 2, "one sealed envelope per job (census shard, harness)"
    for i in writers:
        assert lines[i].strip().startswith('--out "$RUNNER_TEMP/out/') and "census_full.py seal" in lines[i - 1], (
            "only `census_full.py seal` writes into the uploaded directory (line %d)" % (i + 1))
    assert "on:\n  push:\n    branches: ['census-full/run/**']\n    paths: ['ci/census-full/run.json']" in text


# ── the clear step summary: per-reason SOLE-blocker counts, counts only (2026-12-07) ──────────────────
def test_sole_drop_counts_is_the_maps_sole_rule():
    from tools.pine_coverage import coverage_map as cm
    rows = [
        (False, {("drop", "loop:empty")}),                          # sole
        (False, {("drop", "loop:empty")}),                          # sole
        (False, {("drop", "update:props")}),                        # sole
        (False, {("drop", "loop:empty"), ("item", "ta.sma")}),      # two walls: not sole
        (False, {("drop", "loop:empty"), ("drop", "update:props")}),  # two drops: not sole
        (True, {("drop", "update:props")}),                         # clean: not a blocker
        (False, {("item", "ta.sma")}),                              # sole, but not a drop
    ]
    assert cm.sole_drop_counts(rows) == {"loop:empty": 2, "update:props": 1}


def test_the_clear_summary_names_only_the_named_reasons(tmp_path, monkeypatch, capsys):
    import coverage_map as cm   # the module object census_full imports (its own directory is on sys.path)
    walls = {"a": {("drop", "loop:empty")}, "b": {("drop", "fn:mySecretHelper")}, "c": {("drop", "update:props")},
             "d": {("drop", "loop:empty"), ("drop", "update:props")}}
    items = []
    for k in walls:
        (tmp_path / (k + ".pine")).write_text("//@version=6\nindicator('%s')\nplot(close)\n" % k, encoding="utf-8")
        items.append({"key": "ecosystem:" + k, "path": str(tmp_path / (k + ".pine")), "cap": 8})
    items.append({"key": "example:z", "path": str(tmp_path / "a.pine"), "cap": 1})
    lane = tmp_path / "prod"
    lane.mkdir()
    (lane / "census.jsonl").write_text("".join(json.dumps({"key": i["key"], "src": "plot(close) // a held line"}) + "\n"
                                               for i in items), encoding="utf-8")
    (tmp_path / "items.json").write_text(json.dumps(items), encoding="utf-8")
    (tmp_path / "ref.json").write_text("{}", encoding="utf-8")
    monkeypatch.setattr(cm, "script_walls", lambda c, u, src, inv: ("indicator", set(walls[c["key"].split(":")[1]]), []))
    monkeypatch.setattr(cm, "transfers_fully", lambda c, u, src: False)
    cf.main(["clear-summary", "--items", str(tmp_path / "items.json"), "--ref", str(tmp_path / "ref.json"),
             "--keys-out", str(tmp_path / "sole_keys.json"), "--counts-out", str(tmp_path / "counts.json"),
             "--lanes", str(lane)])
    assert json.loads((tmp_path / "sole_keys.json").read_text(encoding="utf-8")) == {"prod": {
        "ecosystem:a": "loop:empty", "ecosystem:b": "fn:mySecretHelper", "ecosystem:c": "update:props"}}
    out = capsys.readouterr().out
    assert "prod: 4 scripts, 4 not clean" in out, out
    assert "`loop:empty` 1" in out and "`update:props` 1" in out and "`other drop reasons` 1" in out, out
    assert "mySecretHelper" not in out and "held line" not in out and "ecosystem:" not in out
    raw = (tmp_path / "counts.json").read_text(encoding="utf-8")
    assert json.loads(raw) == {"schema": cf.CLEAR_COUNTS_SCHEMA, "lanes": {"prod": {"scripts": 4, "notClean": 4,
        "soleDrop": {"loop:empty": 1, "update:props": 1, "other drop reasons": 1}, "causes": {}}}}, raw
    assert "mySecretHelper" not in raw and "held line" not in raw and "ecosystem:" not in raw, "counts only, unsealed"


def test_row_causes_reads_refusals_probe_and_drops_and_counts_codes_only():
    rows = [
        {"steps": [{"refusals": [{"guard": "pine:request", "cause": "request:tf-unservable", "subject": "240"}],
                    "rtProbe": {"guard": "runtime:block", "cause": "runtime:block", "subject": "mySecret"},
                    "dropCauses": [{"op": "create:label", "guard": "pine:text-value", "cause": "text-value:call",
                                    "subject": "mySecretFn"}]}]},
        {"steps": [{"refusals": [{"guard": "pine:state"}]},                       # no cause: the guard stands in
                   {"refusals": [{"guard": "pine:request", "cause": "request:tf-unservable"}],
                    "dropCauses": [{"guard": "x", "cause": "fn:mysecrethelper"}]}]},   # not an engine family
    ]
    assert cf.row_causes(rows[0]) == {"request:tf-unservable", "runtime:block", "text-value:call"}
    got = cf.cause_counts(rows)
    assert got == {"request:tf-unservable": 2, "other": 1, "pine:state": 1, "runtime:block": 1,
                   "text-value:call": 1}, got
    assert list(got)[0] == "request:tf-unservable", "ranked by scripts"
    assert "mySecret" not in json.dumps(got) and "mysecrethelper" not in json.dumps(got)


def test_the_shard_bound_and_the_aggregate_fetch_rate():
    text = WORKFLOW.read_text(encoding="utf-8").replace("\r\n", "\n")
    assert "assert 1 <= n <= 8" in text and "max-parallel: 4" in text
    assert "round(1.2 * min(int('$OF'), 4), 2)" in text, "one 1.2 s stream across the (at most 4) concurrent shards"


def test_the_clear_summary_runs_before_the_seal_and_its_errors_are_sealed():
    text = WORKFLOW.read_text(encoding="utf-8").replace("\r\n", "\n")
    seal = text.index("- name: Seal the rows to the operator's public key")
    step = text[seal:text.index("- uses: actions/upload-artifact@v4", seal)]
    assert step.index("census_full.py clear-summary") < step.index("census_full.py seal"), "computed before sealing"
    sealed = step.split("census_full.py seal", 1)[1]
    assert '"$W/clear_summary.err"' in sealed and '"$W/sole_keys.json"' in sealed, "its stderr and keys are sealed"
    assert 'cat "$W/clear_summary.md" >> "$GITHUB_STEP_SUMMARY"' in step
