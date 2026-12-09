"""UCT Agent — the SERVER-GATE SWEEP: valid plans the server deterministically refuses, asks about, or alters.

The class (capreg server replay, 2026-12-05): a plan the browser runs, refused by the server's gate between the model and
the browser (turn.run_turn → expand_compact_ops / normalize_embedded_ops → sanitize_envelope). Found so far: a target in a
single-object context section (#4008), a nullable object argument refusing its own null (#4011), an array `as` alias the
server does not read (#3997's chartGrid.set).

For every capability in a manifest (default: the golden manifest) the sweep builds schema-VALID args variants — every
nullable null, optional keys left out, nullables filled, each enum value in turn, each anyOf branch, empty arrays, nested
objects with their nullables null — judged by an INDEPENDENT validator (`ok`, never the server's own `_value_ok`), and sends
each through the real run_turn with a scripted model, on BOTH op paths (compact args_json: the production default; embedded
args: UCT_AGENT_CONSTANT_SCHEMA off), with the target in a list context section and in a single-object section. A plan must
come back acting (apply / propose), every op on its target, its args as sent (absent nullables filled as null).
No model call; no market value. tests/test_uct_agent_server_gate_sweep.py runs it in CI.

  python tools/agent_server_gate_sweep.py [--manifest PATH] [--replay DIR]   # grouped findings
"""
from __future__ import annotations

import argparse
import contextlib
import copy
import glob
import json
import logging
import os
import sys
import types
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import conftest  # noqa: E402,F401 -- every *_DB_PATH -> a sandbox, before any api.* import
from api.services.uct_agent import turn  # noqa: E402

GOLDEN = ROOT / "app/src/agent/contract/manifest.golden.json"
REPLAY = ROOT / "tests/fixtures/agent_capreg_server_replay"
PATHS = ("compact", "embedded")
SAMPLE = {"string": "x", "integer": 2, "number": 2, "boolean": True}
ACTING = ("apply", "propose")


def load_manifest(path: Path | str = GOLDEN) -> list[dict]:
    return json.loads(Path(path).read_text(encoding="utf-8"))["capabilities"]


def tlist(s: dict) -> list[str]:
    t = s.get("type")
    return [t] if isinstance(t, str) else list(t or [])


# ── the independent validator (JSON-schema semantics for the keywords the manifest uses; objects closed, all required) ──
def ok(s: dict, v) -> bool:
    ts = tlist(s)
    if v is None and "null" in ts:
        return True
    if s.get("anyOf"):
        return any(ok(b, v) for b in s["anyOf"])

    def is_t(t: str) -> bool:
        return {"null": v is None, "string": isinstance(v, str), "boolean": isinstance(v, bool),
                "integer": isinstance(v, int) and not isinstance(v, bool),
                "number": isinstance(v, (int, float)) and not isinstance(v, bool),
                "object": isinstance(v, dict), "array": isinstance(v, list)}.get(t, False)
    if ts and not any(is_t(t) for t in ts):
        return False
    if "enum" in s and v not in s["enum"]:
        return False
    if isinstance(v, list) and isinstance(s.get("items"), dict):
        return all(ok(s["items"], x) for x in v)
    if isinstance(s.get("properties"), dict) and isinstance(v, dict):
        return set(v) == set(s["properties"]) and all(ok(s["properties"][k], v[k]) for k in v)
    return True


def filled(cap: dict, args: dict) -> dict:
    """Args with every ABSENT nullable as null (what a left-out nullable means)."""
    a = dict(args)
    for k, sp in (cap["args"].get("properties") or {}).items():
        if k not in a and "null" in tlist(sp):
            a[k] = None
    return a


def valid(cap: dict, args: dict) -> bool:
    return ok(cap["args"], filled(cap, args))


# ── the variants ────────────────────────────────────────────────────────────────────────────────────────────────────
def gen(s: dict, mode: str, depth: int = 0):
    """One valid value for schema node `s`. mode 'null': nullables (below the top) null; 'full': nullables filled."""
    if s.get("anyOf"):
        return gen(s["anyOf"][0], mode, depth)
    ts = tlist(s)
    if mode == "null" and "null" in ts and depth > 0:
        return None
    if "enum" in s:
        vals = [e for e in s["enum"] if e is not None]
        return vals[0] if vals else None
    nn = [t for t in ts if t != "null"]
    t = nn[0] if nn else None
    if t == "object" or (t is None and "properties" in s):
        return {k: gen(v, mode, depth + 1) for k, v in (s.get("properties") or {}).items()}
    if t == "array":
        it = s.get("items")
        return [gen(it, mode, depth + 1)] if isinstance(it, dict) else []
    return SAMPLE.get(t)


def variants(cap: dict) -> dict[str, dict]:
    props = cap["args"].get("properties") or {}
    nulls = {k: gen(v, "null", 1) for k, v in props.items()}
    out = {"nulls": nulls, "full": {k: gen(v, "full", 1) for k, v in props.items()},
           "absent": {k: v for k, v in nulls.items() if "null" not in tlist(props[k])}}
    for k, v in props.items():
        for e in v.get("enum") or []:
            out[f"enum:{k}={e!r}"] = {**nulls, k: e}
        for i, b in enumerate(v.get("anyOf") or []):
            out[f"anyOf:{k}#{i}"] = {**nulls, k: gen(b, "full", 1)}
            if "properties" in b:
                out[f"anyOf:{k}#{i}:nulls"] = {**nulls, k: gen(b, "null", 1)}
        if "array" in tlist(v):
            out[f"empty:{k}"] = {**nulls, k: []}
        if isinstance(v.get("properties"), dict):
            out[f"nested-nulls:{k}"] = {**nulls, k: {kk: gen(vv, "null", 2) for kk, vv in v["properties"].items()}}
    return {n: a for n, a in out.items() if valid(cap, a)}


# ── one plan through the real run_turn ──────────────────────────────────────────────────────────────────────────────
def _resp(env: dict):
    return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(env))], stop_reason="end_turn",
                                 usage=types.SimpleNamespace(input_tokens=1, output_tokens=1))


@contextlib.contextmanager
def op_path(path: str):
    old = os.environ.get(turn.CONSTANT_SCHEMA_ENV)
    os.environ[turn.CONSTANT_SCHEMA_ENV] = "1" if path == "compact" else "0"
    try:
        yield
    finally:
        if old is None:
            os.environ.pop(turn.CONSTANT_SCHEMA_ENV, None)
        else:
            os.environ[turn.CONSTANT_SCHEMA_ENV] = old


def run_plan(caps: list[dict], ops: list[dict], ctx: dict, path: str, message: str = "do that"):
    """→ None when the plan comes back acting, on its targets, args as sent (absent nullables null); else (kind, detail)."""
    by = {c["name"]: c for c in caps}
    mops = [({"action": o["action"], "target": o["target"], "args_json": json.dumps(o["args"])} if path == "compact"
             else {"action": o["action"], "target": o["target"], "args": o["args"]}) for o in ops]
    env = {"disposition": "apply", "reply": "", "question": None, "unsupported_category": None, "research": None, "ops": mops}
    log = logging.getLogger("api.services.uct_agent")
    was = log.disabled
    log.disabled = True
    try:
        with op_path(path):
            out = turn.run_turn(message=message, context=ctx, history=[], capabilities=caps, caller=lambda **kw: _resp(env))
    except turn.TurnError as e:
        return ("TurnError", f"{getattr(e, 'reason', None)}: {str(e)[:90]}")
    finally:
        log.disabled = was
    e = out["envelope"]
    if e["disposition"] not in ACTING:
        return ("disposition", f"{e['disposition']}: {(e.get('question') or {}).get('text') or str(e.get('reply') or '')[:90]}")
    if [(o["action"], o["target"]) for o in e["ops"]] != [(o["action"], o["target"]) for o in ops]:
        return ("ops", str([(o["action"], o["target"]) for o in e["ops"]]))
    for a, b in zip(ops, e["ops"]):
        want = filled(by[a["action"]], a["args"]) if a["action"] in by and path == "compact" else a["args"]
        if b["args"] != want:
            return ("args", json.dumps({k: (want.get(k), b["args"].get(k)) for k in set(want) | set(b["args"]) if want.get(k) != b["args"].get(k)}, default=str)[:160])
    return None


def context(shape: str, ref: str = "r1") -> dict:
    return {"surface": "charts", "zsec": [{"ref": ref}] if shape == "list" else {"ref": ref}}


def sweep_capability(cap: dict, shapes=("list",), paths=PATHS) -> list[tuple]:
    """Every variant of one capability → [(variant, path, shape, finding)] for each one that does not come back acting."""
    out = []
    for vname, args in variants(cap).items():
        for path in (("compact",) if vname == "absent" else paths):   # the strict grammar always writes every key
            for shape in shapes:
                r = run_plan([cap], [{"action": cap["name"], "target": "r1", "args": copy.deepcopy(args)}], context(shape), path)
                if r:
                    out.append((vname, path, shape, r))
    return out


def replay_rows(fixture_dir: Path | str = REPLAY):
    """The #4014 recorded corpus plans (apply / propose, refusal cases excluded): [(id, caps, ops, context)]."""
    for f in sorted(glob.glob(str(Path(fixture_dir) / "slice-*.json"))):
        if not Path(f).stem.split("-")[-1].isdigit():
            continue
        d = json.loads(Path(f).read_text(encoding="utf-8"))
        for r in d["rows"]:
            if r["case"].startswith("refusal ") or r["envelope"]["disposition"] not in ACTING:
                continue
            yield f"{r['case']}@{r['step']}", [d["capabilities"][k] for k in r["capabilities"]], r["envelope"]["ops"], r["context"]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", default=str(GOLDEN))
    ap.add_argument("--replay", default=str(REPLAY))
    a = ap.parse_args(argv)
    caps = turn.validate_manifest(load_manifest(a.manifest), 1000)
    groups = defaultdict(list)
    for cap in caps:
        for vname, path, shape, r in sweep_capability(cap, shapes=("list", "dict")):
            groups[r].append((cap["name"], vname, path, shape))
    for rid, rcaps, ops, ctx in replay_rows(a.replay):
        for path in PATHS:
            r = run_plan(rcaps, ops, ctx, path)
            if r:
                groups[r].append((rid, "recorded", path, "recorded"))
    for k, v in sorted(groups.items(), key=lambda kv: -len(kv[1])):
        print(f"[{len(v)}] {k}\n   caps/cases ({len({x[0] for x in v})}): {sorted({x[0] for x in v})[:10]}\n   e.g. {v[0]}")
    return 1 if groups else 0


if __name__ == "__main__":
    sys.exit(main())
