"""GB post-run gate (AUDIT-1's condition on #3975 b01e, 12-05): for every turn of every item, the study.run plan's
TEXT length (vs the product's MAX_PLAN_TEXT) and its replay SKELETON length (vs the product's MAX_SKELETON_CHARS),
measured from the panel's recorded planned ops. Any item whose plan reaches either cap is INCOMPLETE, never PASS.

Input: the run's UNMASKED records, i.e. <sealed-dir>/graded.jsonl (sealed sets; AUDIT-2 runs this) or <out>/raw.jsonl
(public sets). results.json is refused: its record is masked (decimals rewritten), so lengths would be wrong.
The lengths are computed with the PRODUCT'S OWN code from --product-root (the provisioned head the run used, before
deprovision): kinds.MAX_PLAN_TEXT, plan.MAX_SKELETON_CHARS, and plan.validate's normalised copy, exactly as
plan.skeleton measures it (compact JSON of {v, dates, nodes, show}). Nothing here reads data or prints plan content:
only item ids, turn numbers and lengths.

Per turn:
  measured     a study.run op whose plan is text, parses and validates: plan_text_len, skeleton_len
  CAP          plan_text_len >= MAX_PLAN_TEXT or skeleton_len >= MAX_SKELETON_CHARS            -> item INCOMPLETE
  UNMEASURED   a study.run op whose plan is not text / does not parse / does not validate       -> item INCOMPLETE
  no-study     the turn planned no study.run op (listed explicitly; cannot reach a cap; no effect on the gate)
Exit code: 0 = no item INCOMPLETE, 3 = at least one INCOMPLETE, 2 = refused input.

plan.validate reads the process env (the listed study datasets, the data kinds), so the script rebuilds the RUN's env:
the run's manifest flags, the runner's own agent_bench_data.apply_env on the run's --data-store dir, and the data kinds
the server reported serving. It refuses if the manifest's product_head is not HEAD of --product-root.

Run (pl-venv): C:/w/pl-venv/Scripts/python.exe tools/bench_sets/check_study_caps.py --records <file> \
  --product-root <dir> --manifest <out>/manifest.json --data-store <the run's --data-store dir>
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys

KIND = "study.run"


def load_records(path):
    if os.path.basename(path) == "results.json":
        raise SystemExit("REFUSED: results.json carries MASKED records; use graded.jsonl (sealed) or raw.jsonl (public)")
    recs = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                r = json.loads(line)
                recs.append(r["record"] if "record" in r and "turns" not in r else r)
    return recs


def measure(plan_mod, max_text, max_skel, args):
    raw = (args or {}).get("plan") if isinstance(args, dict) else None
    if not isinstance(raw, str):
        return {"state": "UNMEASURED", "why": f"plan is {type(raw).__name__}, not text"}
    out = {"plan_text_len": len(raw)}
    if len(raw) >= max_text:
        return {**out, "state": "CAP", "why": f"plan text {len(raw)} >= MAX_PLAN_TEXT {max_text}"}
    try:
        parsed = json.loads(raw)
    except ValueError:
        return {**out, "state": "UNMEASURED", "why": "plan text does not parse"}
    if not isinstance(parsed, dict):
        return {**out, "state": "UNMEASURED", "why": "plan is not an object"}
    norm, why = plan_mod.validate(parsed)
    if why:
        return {**out, "state": "UNMEASURED", "why": "plan does not validate"}
    body = {k: norm[k] for k in ("v", "dates", "nodes", "show") if k in norm}
    sk = len(json.dumps(body, separators=(",", ":")))
    out["skeleton_len"] = sk
    if sk >= max_skel:
        return {**out, "state": "CAP", "why": f"skeleton {sk} >= MAX_SKELETON_CHARS {max_skel}"}
    return {**out, "state": "measured"}


def self_test() -> int:
    """measure()'s branches with a stand-in validate (identity), so the skeleton CAP branch is exercised: b01e's own
    limits (<= 12 nodes, <= 8 loads, <= 6 horizons, ids n1..n99) make a VALID plan with a 3000-char skeleton hard to build."""
    class Stand:
        @staticmethod
        def validate(p):
            return p, None
    small = json.dumps({"v": 1, "nodes": [{"id": "n1"}]}, separators=(",", ":"))
    wide = json.dumps({"v": 1, "nodes": [{"id": f"n{i}", "pad": "x" * 300} for i in range(1, 12)]}, separators=(",", ":"))
    cases = [("under", measure(Stand, 8000, 3000, {"plan": small}), "measured"),
             ("skeleton at cap", measure(Stand, 8000, 3000, {"plan": wide}), "CAP"),
             ("text at cap", measure(Stand, 8000, 3000, {"plan": " " * 8000}), "CAP"),
             ("object plan", measure(Stand, 8000, 3000, {"plan": {"v": 1}}), "UNMEASURED"),
             ("bad json", measure(Stand, 8000, 3000, {"plan": "{"}), "UNMEASURED")]
    ok = True
    for name, got, want in cases:
        print(f"self-test {name}: {got['state']} (want {want}) {got.get('why', '')}")
        ok &= got["state"] == want
    print("self-test", "OK" if ok else "FAILED")
    return 0 if ok else 1


def main() -> int:
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    ap = argparse.ArgumentParser()
    ap.add_argument("--records", required=True)
    ap.add_argument("--product-root", required=True)
    ap.add_argument("--manifest", required=True, help="the run's <out>/manifest.json")
    ap.add_argument("--data-store", required=True, help="the run's --data-store directory")
    ap.add_argument("--runner-root", default="C:/w/bench-prcheck", help="the pinned runner checkout")
    ap.add_argument("--json-out")
    a = ap.parse_args()
    with open(os.path.abspath(__file__), "rb") as fh:
        own = hashlib.sha256(fh.read()).hexdigest()
    root = os.path.abspath(a.product_root)
    head = subprocess.run(["git", "-C", root, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    with open(a.records, "rb") as fh:
        rec_sha = hashlib.sha256(fh.read()).hexdigest()
    # plan.validate's dataset rail reads the process env (UCT_AGENT_STUDY_DATASETS, the data kinds): rebuild the run's env
    # exactly as the runner built it: its flags (manifest arm.flags), the fixture store's env (the runner's own
    # agent_bench_data.apply_env on the run's --data-store dir), and the data kinds the server reported serving.
    with open(a.manifest, encoding="utf-8") as fh:
        man = json.load(fh)
    if man.get("product_head") and man["product_head"] != head:
        raise SystemExit(f"REFUSED: the run's product_head {man['product_head']} is not HEAD {head} of {root}")
    os.environ.update({k: str(v) for k, v in ((man.get("arm") or {}).get("flags") or {}).items()})
    sys.path.insert(0, os.path.abspath(a.runner_root))
    from tools import agent_bench_data as abd  # noqa: E402  (the runner's, before the product root goes first)
    abd.apply_env(a.data_store)
    kinds = (man.get("server_flags_read") or {}).get("data_kinds") or []
    os.environ["UCT_AGENT_DATA_KINDS"] = ",".join(kinds)
    sys.path.insert(0, root)
    from api.services.uct_agent.study import kinds as K, plan as P  # noqa: E402  (the product's own code)
    if not os.path.abspath(P.__file__).lower().startswith(root.lower()):
        raise SystemExit(f"REFUSED: plan.py came from {P.__file__}, not the product root {root}")
    print(f"env: manifest {a.manifest} (product_head {man.get('product_head')}), data store {a.data_store}, {len(kinds)} data kinds")
    max_text, max_skel = K.MAX_PLAN_TEXT, P.MAX_SKELETON_CHARS
    print(f"check_study_caps.py sha256 {own}")
    print(f"product root {root} HEAD {head or '?'}; MAX_PLAN_TEXT {max_text}, MAX_SKELETON_CHARS {max_skel}")
    print(f"records {a.records} sha256 {rec_sha}")
    rows, verdicts = [], {}
    for r in load_records(a.records):
        iid, bad = r.get("id"), []
        for n, t in enumerate(r.get("turns") or [], 1):
            ops = [o for o in t.get("planned_ops") or [] if o.get("action") == KIND]
            if not ops:
                rows.append({"id": iid, "turn": n, "state": "no-study", "why": "no study.run op planned"})
                continue
            for o in ops:
                m = measure(P, max_text, max_skel, o.get("args"))
                rows.append({"id": iid, "turn": n, **m})
                if m["state"] != "measured":
                    bad.append(f"turn {n}: {m['state']} ({m['why']})")
        verdicts[iid] = {"verdict": "INCOMPLETE" if bad else "OK", "why": bad}
    print("| item | turn | state | plan_text_len | skeleton_len | why |")
    print("|---|---|---|---|---|---|")
    for x in rows:
        print(f"| {x['id']} | {x['turn']} | {x['state']} | {x.get('plan_text_len', '')} | {x.get('skeleton_len', '')} | {x.get('why', '')} |")
    inc = sorted(i for i, v in verdicts.items() if v["verdict"] == "INCOMPLETE")
    unm = sum(1 for x in rows if x["state"] in ("UNMEASURED", "no-study"))
    print(f"**items {len(verdicts)}: OK {len(verdicts) - len(inc)}, INCOMPLETE {len(inc)} {inc}; "
          f"turn rows {len(rows)}, of which unmeasured/no-study {unm} (listed above)**")
    if a.json_out:
        with open(a.json_out, "w", encoding="utf-8") as fh:
            json.dump({"script_sha256": own, "product_head": head, "records_sha256": rec_sha, "max_plan_text": max_text,
                       "max_skeleton_chars": max_skel, "rows": rows, "verdicts": verdicts}, fh, indent=1)
    return 3 if inc else 0


if __name__ == "__main__":
    raise SystemExit(main())
