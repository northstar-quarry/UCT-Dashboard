"""MEASURE the proven Pine -> JavaScript translation on a census of scripts the Pine engine refuses (2026-12-12).

For each script of a seeded sample: the trigger (does the engine still refuse it?), ONE model call, the proof
(`api/services/pine_translate.translate`, the production path, cache off), and one row of numbers. The model call goes
through the subscription rig's client (`<rig>/rig/cli_adapter.py`, `claude -p`): NEVER an API key.

⛔ LICENCE-HELD INPUT: the scripts and their captures are read from local paths named in `--population` and never
written anywhere by this tool. The rows hold the script's census KEY, counts, timings and reasons only (a reason can
quote a value, never a line of source). Write `--out` OUTSIDE the repo.

    python tools/pine_translate_census.py --population pop.json --out C:/somewhere --sample 80 --captured 20 \
        --rig C:/Users/Patrick/uct-sweep-tools/local-door --concurrency 2

`pop.json`: `{"refused": [key, ...], "paths": {key: path}, "captured": {key: [capture files]}}`.
"""
from __future__ import annotations

import argparse
import collections
import concurrent.futures as cf
import json
import os
import pathlib
import random
import statistics
import sys
import time

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

import conftest  # noqa: E402,F401 -- every *_DB_PATH -> a sandbox, before any api.* import


def _rows(path: pathlib.Path) -> dict:
    out = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line)
                out[r["key"]] = r
    return out


def row_of(key: str, rec: dict, wall_s: float) -> dict:
    outs = rec.get("outputs") or {}
    by = collections.Counter(o.get("proof") for o in outs.values())
    refused = rec.get("refused") or []
    return {
        "key": key, "status": rec.get("status"), "why": rec.get("why"), "wall_s": round(wall_s, 1),
        "model_s": rec.get("model_s"), "proof_s": rec.get("proof_s"), "tokens": rec.get("tokens"),
        "cost_usd": rec.get("cost_usd"), "served_outputs": len(outs), "by_proof": dict(by),
        "refused_outputs": len(refused),
        "mismatched_outputs": sum(1 for r in refused if r.get("mismatch")),
        "refused_reasons": collections.Counter(_reason(r.get("why")) for r in refused).most_common(6),
        "settings_ok": (rec.get("settings") or {}).get("ok"),
        "settings_problems": len((rec.get("settings") or {}).get("problems") or []),
        "settings_fixed": len((rec.get("settings") or {}).get("fixed") or []),
        "drawings_refused": bool(rec.get("drawings")),
        "partial": {k: (rec.get("partial") or {}).get(k) for k in ("compiled", "steps", "spans", "stuck")},
    }


def _reason(why) -> str:
    """A refusal reason without its numbers (bar index, values), to count by kind."""
    if not isinstance(why, str):
        return str(why)
    for cut in (", bar ", " (", ": "):
        if cut in why:
            why = why.split(cut)[0]
    return why[:90]


def summary(rows: list) -> dict:
    n = len(rows)
    st = collections.Counter(r["status"] for r in rows)
    served = [r for r in rows if r["status"] == "served"]
    attempted = [r for r in rows if r["status"] in ("served", "refused")]
    mism = [r for r in attempted if r["mismatched_outputs"]]
    costs = [r["cost_usd"] for r in rows if isinstance(r.get("cost_usd"), (int, float))]
    model_s = [r["model_s"] for r in rows if isinstance(r.get("model_s"), (int, float))]
    proof_s = [r["proof_s"] for r in rows if isinstance(r.get("proof_s"), (int, float))]
    out_served = sum(r["served_outputs"] for r in rows)
    out_refused = sum(r["refused_outputs"] for r in rows)
    out_mism = sum(r["mismatched_outputs"] for r in rows)
    whys = collections.Counter(r["why"] for r in rows if r["status"] != "served")
    reasons = collections.Counter()
    for r in rows:
        for k, v in r["refused_reasons"]:
            reasons[k] += v
    q = lambda xs, p: round(sorted(xs)[min(len(xs) - 1, int(p * len(xs)))], 1) if xs else None   # noqa: E731
    return {
        "scripts": n, "status": dict(st),
        "served_scripts": len(served), "served_share": round(len(served) / n, 3) if n else None,
        "translations_with_a_failed_proof": len(mism),
        "outputs": {"served": out_served, "refused": out_refused, "failed_proof": out_mism,
                    "served_by_proof": dict(sum((collections.Counter(r["by_proof"]) for r in rows), collections.Counter()))},
        "whole_script_reasons": dict(whys.most_common(12)),
        "output_refusal_reasons": dict(reasons.most_common(15)),
        "cost_usd": {"total": round(sum(costs), 2), "mean": round(statistics.mean(costs), 3) if costs else None,
                     "p50": q(costs, .5), "p90": q(costs, .9)},
        "model_s": {"mean": round(statistics.mean(model_s), 1) if model_s else None, "p50": q(model_s, .5), "p90": q(model_s, .9)},
        "proof_s": {"mean": round(statistics.mean(proof_s), 1) if proof_s else None, "p50": q(proof_s, .5), "p90": q(proof_s, .9)},
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--population", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--sample", type=int, default=80)
    ap.add_argument("--captured", type=int, default=20, help="extra scripts drawn from those with a TradingView capture")
    ap.add_argument("--seed", type=int, default=20261212)
    ap.add_argument("--rig", default="C:/Users/Patrick/uct-sweep-tools/local-door")
    ap.add_argument("--concurrency", type=int, default=2)
    ap.add_argument("--model", default=None)
    ap.add_argument("--summary-only", action="store_true")
    ap.add_argument("--reprove", default=None,
                    help="a finished run's directory: prove its stored translations again with the bundle as built now "
                         "(no model call), into --out; the model's numbers are carried over from that run")
    a = ap.parse_args(argv)
    out = pathlib.Path(a.out)
    if REPO in out.resolve().parents or out.resolve() == REPO:
        print("--out must be outside the repo (licence-held results)", file=sys.stderr)
        return 2
    out.mkdir(parents=True, exist_ok=True)
    rows_path = out / "rows.jsonl"
    done = _rows(rows_path)
    if a.summary_only:
        s = summary(list(done.values()))
        (out / "summary.json").write_text(json.dumps(s, indent=1), encoding="utf-8")
        print(json.dumps(s, indent=1))
        return 0
    pop = json.loads(pathlib.Path(a.population).read_text(encoding="utf-8"))
    if a.reprove:
        return reprove(pathlib.Path(a.reprove), out, pop)
    rng = random.Random(a.seed)
    refused = sorted(pop["refused"])
    sample = rng.sample(refused, min(a.sample, len(refused)))
    extra = [k for k in sorted(pop.get("captured") or {}) if k not in sample]
    sample += rng.sample(extra, min(a.captured, len(extra)))
    (out / "sample.json").write_text(json.dumps(sample, indent=0), encoding="utf-8")
    todo = [k for k in sample if k not in done]
    print(f"{len(sample)} sampled, {len(todo)} to run", flush=True)

    os.environ["PINE_TRANSLATE_DB"] = str(out / "translations.db")
    os.environ.setdefault("LOCAL_DOOR_CLI_CONCURRENCY", str(min(2, a.concurrency)))
    sys.path.insert(0, str(REPO))
    sys.path.insert(0, a.rig)
    from rig import guards                                       # noqa: E402  -- the rig's own refusals first
    from rig.cli_adapter import CliClient                        # noqa: E402
    guards.refuse_railway()
    from api.services import pine_translate as pt                # noqa: E402

    def one(key: str) -> dict:
        pine = pathlib.Path(pop["paths"][key]).read_text(encoding="utf-8", errors="replace")
        t0 = time.monotonic()
        rec = pt.translate(pine, client=CliClient(timeout=pt.MODEL_TIMEOUT_S), model=a.model, use_cache=False)
        return row_of(key, rec, time.monotonic() - t0)

    with cf.ThreadPoolExecutor(max_workers=max(1, min(4, a.concurrency))) as ex, rows_path.open("a", encoding="utf-8") as f:
        futs = {ex.submit(one, k): k for k in todo}
        for i, fut in enumerate(cf.as_completed(futs), 1):
            k = futs[fut]
            try:
                r = fut.result()
            except Exception as exc:                             # noqa: BLE001 -- one script never stops the census
                r = {"key": k, "status": "failed", "why": f"census:{type(exc).__name__}", "served_outputs": 0,
                     "refused_outputs": 0, "mismatched_outputs": 0, "refused_reasons": [], "by_proof": {}}
            f.write(json.dumps(r) + "\n")
            f.flush()
            print(f"[{i}/{len(todo)}] {r['status']:<14} served {r['served_outputs']:>2} refused {r['refused_outputs']:>2} "
                  f"mismatch {r['mismatched_outputs']} {r.get('why') or ''} ({r.get('wall_s')}s)", flush=True)
    s = summary(list(_rows(rows_path).values()))
    (out / "summary.json").write_text(json.dumps(s, indent=1), encoding="utf-8")
    print(json.dumps(s, indent=1))
    return 0


def reprove(src: pathlib.Path, out: pathlib.Path, pop: dict) -> int:
    """The same translations, proven again (a new proof build): one row per script of the earlier run."""
    import sqlite3
    sys.path.insert(0, str(REPO))
    from api.services import pine_translate as pt                # noqa: E402
    before = _rows(src / "rows.jsonl")
    con = sqlite3.connect(str(src / "translations.db"))
    stored = {h: json.loads(r) for h, r in con.execute("SELECT hash, record FROM pine_translations")}
    rows_path = out / "rows.jsonl"
    done = _rows(rows_path)
    with rows_path.open("a", encoding="utf-8") as f:
        for key, old in before.items():
            if key in done:
                continue
            pine = pathlib.Path(pop["paths"][key]).read_text(encoding="utf-8", errors="replace")
            rec = stored.get(pt.script_hash(pine))
            if not rec or not rec.get("translation"):
                f.write(json.dumps(old) + "\n")            # no program to prove again: the row stands as it was
                continue
            t0 = time.monotonic()
            proof = pt.run_bundle({"op": "prove", "pine": pine, "js": rec["translation"], "map": rec.get("output_map") or [],
                                   "sets": pt.reference_sets(), "captures": pt.captures_for(pine)}, timeout=pt.PROVE_TIMEOUT_S)
            new = dict(rec)
            if proof is None:
                new.update(status="failed", why="proof-unavailable")
            else:
                new.update(status="served" if proof.get("served") else "refused", why=proof.get("why"),
                           outputs=proof.get("outputs") or {}, refused=proof.get("refused") or [],
                           settings=proof.get("settings"), drawings=proof.get("drawings"), partial=proof.get("partial"),
                           proof_s=round(time.monotonic() - t0, 2))
            r = row_of(key, new, (old.get("model_s") or 0) + new.get("proof_s", 0))
            f.write(json.dumps(r) + "\n")
            f.flush()
            print(f"{key[:60]:<60} {r['status']:<10} served {r['served_outputs']} refused {r['refused_outputs']} "
                  f"mismatch {r['mismatched_outputs']}", flush=True)
    s = summary(list(_rows(rows_path).values()))
    (out / "summary.json").write_text(json.dumps(s, indent=1), encoding="utf-8")
    print(json.dumps(s, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
