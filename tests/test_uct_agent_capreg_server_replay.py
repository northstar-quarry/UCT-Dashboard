"""CAPABILITY REGRESSION · SERVER REPLAY (#4008's gap-closer).

The capability-regression corpus feeds the BROWSER a scripted plan; no corpus plan ever went through the server's gate
between the model and the browser (turn.expand_compact_ops -> turn.sanitize_envelope, with the targets
turn._context_refs reads from the request context). A plan the browser runs but the server refuses was invisible to CI:
every model-planned multiChart.set came back as "Which one do you mean?" in production (#4008), and the first run of
this replay found a second such defect (every model-planned screener.runSaved unreadable: #4011).

tests/fixtures/agent_capreg_server_replay/slice-<k>.json is recorded by app/src/agent/qa/capabilityRegression/
serverReplay.<k>.test.jsx (testing/serverReplaySuite.jsx) from the REAL panel's turn requests — value-free: each context
section's shape and its refs only; the capability schemas the request sent for the plan's actions (stored once per slice);
the plan is the corpus's own — and kept current there. Here every row is replayed through the same server functions
run_turn uses, and a plan the corpus expects to act (apply / propose) must come back acting: same disposition, every op
kept on its target, no ask. The corpus REFUSAL cases plan on purpose what must not happen (a target no chart has, ...):
they are recorded, never held to act.

KNOWN: rows that fail today, each naming the PR that fixes it. They are STRICT expected failures: when the fix lands the
row passes, the xfail turns into an error, and the entry must be removed (no decision needed).
Runs in the capability-regression job (agent-ci.yml runs tests/test_uct_agent_capreg_*.py). No market value appears here.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services.uct_agent import turn, turn_v2

ROOT = Path(__file__).resolve().parents[1]
SLICES = sorted(f for f in (ROOT / "tests/fixtures/agent_capreg_server_replay").glob("slice-*.json") if f.stem.split("-")[-1].isdigit())
SLICE_COUNT = 4                                           # testing/serverReplaySuite.jsx SLICES


def _rows() -> list[dict]:
    rows = []
    for f in SLICES:
        doc = json.loads(f.read_text(encoding="utf-8"))
        caps = doc["capabilities"]
        for r in doc["rows"]:
            rows.append({**r, "capabilities": [caps[k] for k in r["capabilities"]], "slice": f.stem})
    return rows


ROWS = _rows()
ACTING = {"apply", "propose"}
EXPECT_ACT = [r for r in ROWS if r["envelope"]["disposition"] in ACTING and not r["case"].startswith("refusal ")]

KNOWN = {
}


def _id(row: dict) -> str:
    return f"{row['case']}@{row['step']}"


def replay(row: dict) -> tuple[dict, dict]:
    """The row's plan through the server's gate, as run_turn applies it to a model envelope → (sent, came back)."""
    env = {"disposition": row["envelope"]["disposition"], "reply": "", "question": None, "unsupported_category": None,
           "research": None, "ops": [dict(o) for o in row["envelope"]["ops"]]}
    names = sorted({o["action"] for o in env["ops"]})
    ctx = row["context"]
    expanded = turn.expand_compact_ops(env, row["capabilities"], message=None, context=ctx)
    return env, turn.sanitize_envelope(expanded, turn._context_refs(ctx), set(names))


def test_the_recording_covers_the_corpus():
    assert len(SLICES) == SLICE_COUNT, [f.name for f in SLICES]
    assert len(ROWS) >= 250, len(ROWS)                    # 255 recorded 2026-12-05 (a drop = cases no longer reaching the server)
    assert len(EXPECT_ACT) >= 200, len(EXPECT_ACT)
    # both context shapes a provider publishes a ref in (a list section, one object) reach the replay
    shapes = {type(v).__name__ for r in ROWS for v in r["context"].values()}
    assert {"list", "dict"} <= shapes, shapes
    # every planned action carries the capability the request sent for it (the schema expand_compact_ops checks)
    missing = sorted({(r["case"], o["action"]) for r in ROWS for o in r["envelope"]["ops"]
                      if o["action"] not in {c["name"] for c in r["capabilities"]}})
    assert not missing, missing


def test_every_known_failure_is_a_recorded_row():
    """A KNOWN entry whose row is no longer recorded is stale (remove it): the list never outlives its cases."""
    ids = {_id(r) for r in EXPECT_ACT}
    assert set(KNOWN) <= ids, sorted(set(KNOWN) - ids)


def test_the_recording_is_value_free():
    """Only refs survive in the context: each section is a list of {ref} or one {ref}."""
    for r in ROWS:
        for k, v in r["context"].items():
            entries = v if isinstance(v, list) else [v]
            assert all(isinstance(e, dict) and set(e) == {"ref"} for e in entries), (r["case"], k)


def _ref_shape_violations(row: dict) -> list[str]:
    """Every recorded context ref, and every op target / arg value that names one, must be shaped like a production short
    ref (turn_v2._SHORT_REF): the server gates on that shape in places, so a replayed name it could never send proves nothing."""
    refs = set()
    for v in row["context"].values():
        refs |= {e["ref"] for e in (v if isinstance(v, list) else [v])}
    bad = [r for r in refs if not turn_v2._SHORT_REF.match(r)]

    def walk(x):
        if isinstance(x, str):
            return [x] if x in refs and not turn_v2._SHORT_REF.match(x) else []
        if isinstance(x, list):
            return [y for i in x for y in walk(i)]
        if isinstance(x, dict):
            return [y for i in x.values() for y in walk(i)]
        return []
    for o in row["envelope"]["ops"]:
        bad += walk(o.get("target")) + walk(o.get("args"))
    return bad


def test_every_recorded_ref_is_shaped_like_a_production_ref():
    """AUDIT-1 #4014: canonical() renames refs by position; the names must match the production pattern."""
    assert ROWS
    bad = {_id(r): v for r in ROWS if (v := _ref_shape_violations(r))}
    assert not bad, bad


def test_control_a_dotted_ref_fails_the_shape_check():
    """The shape check is not vacuous: the dotted positional names of 5e24bc65ee7 ("charts.0") are caught."""
    row = next(r for r in EXPECT_ACT if r["context"] and r["envelope"]["ops"])
    k, v = next(iter(row["context"].items()))
    old = (v[0] if isinstance(v, list) else v)["ref"]
    dotted = f"{k}.0"
    ctx = {**row["context"], k: [{"ref": dotted}, *v[1:]] if isinstance(v, list) else {"ref": dotted}}
    ops = [{**o, "target": dotted if o["target"] == old else o["target"]} for o in row["envelope"]["ops"]]
    assert _ref_shape_violations({**row, "context": ctx, "envelope": {**row["envelope"], "ops": ops}})
    assert not turn_v2._SHORT_REF.match("charts.0") and not turn_v2._SHORT_REF.match("multiChart")


def _params():
    for r in EXPECT_ACT:
        known = KNOWN.get(_id(r))
        marks = [pytest.mark.xfail(strict=True, reason=f"KNOWN, fixed by {known}; remove the KNOWN entry when it lands")] if known else []
        yield pytest.param(r, id=_id(r), marks=marks)


@pytest.mark.parametrize("row", list(_params()))
def test_a_plan_the_corpus_expects_to_act_survives_the_servers_gate(row):
    sent, out = replay(row)
    assert out.get("disposition") == sent["disposition"], (out.get("disposition"), out.get("question"), out.get("reply"))
    assert not out.get("question"), out.get("question")
    assert [(o["action"], o["target"]) for o in out.get("ops") or []] == [(o["action"], o["target"]) for o in sent["ops"]], out


def test_control_an_unknown_target_still_asks():
    """The replay is not vacuous: a recorded plan with one target the context never published comes back as an ask."""
    row = next(r for r in EXPECT_ACT if r["envelope"]["disposition"] == "apply" and r["envelope"]["ops"] and _id(r) not in KNOWN)
    bad = {**row, "envelope": {**row["envelope"], "ops": [{**row["envelope"]["ops"][0], "target": "zz_unpublished"}]}}
    _, out = replay(bad)
    assert out["disposition"] == "clarify" and out["ops"] == [], out


# ── PLAN REPAIR a3k (blind review F1, #4152): no correct plan is ever a target-kind fault ─────────────────────────────────────
def _ctx_refs(row: dict) -> set[str]:
    return {e["ref"] for v in row["context"].values() for e in (v if isinstance(v, list) else [v])}


def _a3k(row: dict, ref_targets: dict | None) -> list[str]:
    env = {"disposition": row["envelope"]["disposition"], "reply": "", "question": None, "unsupported_category": None,
           "research": None, "ops": [dict(o) for o in row["envelope"]["ops"]]}
    refs = _ctx_refs(row)
    codes, errors = turn.plan_faults(env, turn.validate_manifest(row["capabilities"]), refs, turn.bounded_ref_targets(ref_targets, refs))
    return [e for c, e in zip(codes, errors) if c == "a3k_target_kind"] if "a3k_target_kind" in codes else []


def test_every_row_records_the_accepting_adapters_of_its_refs():
    """The browser's refTargets (real buildContext, real adapters) is recorded for every kept ref, and is in bounds."""
    missing = [_id(r) for r in ROWS if set((r.get("refTargets") or {})) != _ctx_refs(r)]
    assert not missing, missing[:20]
    dropped = [_id(r) for r in ROWS if turn.bounded_ref_targets(r["refTargets"], _ctx_refs(r)) is None]
    assert not dropped, dropped[:20]


def test_no_corpus_or_golden_plan_is_a_target_kind_fault():
    """Every plan the corpus and the golden workflows expect to act, with the refTargets the real browser sent: ZERO a3k
    (an adapter whose target is another kind than the ref it is given — gridCell takes a chart's ref — is never a fault)."""
    bad = {_id(r): got for r in EXPECT_ACT if (got := _a3k(r, r.get("refTargets")))}
    assert not bad, bad


def test_control_a_ref_no_adapter_of_its_action_accepts_is_a3k():
    row = next(r for r in EXPECT_ACT if r["envelope"]["disposition"] == "apply" and r["envelope"]["ops"]
               and r["envelope"]["ops"][0]["target"] in _ctx_refs(r))
    first = row["envelope"]["ops"][0]["target"]
    assert _a3k(row, {**row["refTargets"], first: []})


def test_the_a3k_rail_exercises_real_refs_never_zero():
    """#4152 blind review: refTargets is recorded only when the capture runs as a plan-repairing server. A capture without it
    would leave the zero-a3k rail vacuous; this counts what the rail actually replays."""
    exercised = sum(len(r.get("refTargets") or {}) for r in EXPECT_ACT)
    per_slice = {f.stem: sum(len(r.get("refTargets") or {}) for r in ROWS if r["slice"] == f.stem) for f in SLICES}
    print(f"the rail exercises {exercised} refs over {len(EXPECT_ACT)} acting rows; recorded per slice: {per_slice}")
    assert len(per_slice) == SLICE_COUNT and all(n > 0 for n in per_slice.values()), per_slice
    assert exercised >= 200, exercised
    assert all(r.get("refTargets") for r in EXPECT_ACT if _ctx_refs(r)), [_id(r) for r in EXPECT_ACT if _ctx_refs(r) and not r.get("refTargets")][:10]
