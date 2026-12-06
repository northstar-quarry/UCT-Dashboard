"""Hunt: valid plans the server deterministically refuses/asks/alters. Evidence only."""
import json, os, sys, types, copy, logging, itertools
from collections import defaultdict
sys.path.insert(0, os.getcwd())
logging.disable(logging.CRITICAL)
from api.services.uct_agent import turn

G = json.load(open(os.environ.get("MANIFEST", "app/src/agent/contract/manifest.golden.json"), encoding="utf-8"))["capabilities"]

def tlist(s):
    t = s.get("type"); return [t] if isinstance(t, str) else list(t or [])

SAMPLE = {"string": "x", "integer": 2, "number": 2, "boolean": True}

def gen(s, mode, depth=0):
    """One valid value for schema node s. mode: 'null' (nullables null), 'full' (nullables filled)."""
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
    if t in SAMPLE: return SAMPLE[t]
    return None

def variants(cap):
    a = cap["args"]; props = a.get("properties") or {}
    out = {}
    out["nulls"] = {k: gen(v, "null", 1) for k, v in props.items()}
    out["full"] = {k: gen(v, "full", 1) for k, v in props.items()}
    out["absent"] = {k: v for k, v in out["nulls"].items() if not ("null" in tlist(props[k]))}
    # each enum value of each top-level enum prop, and each anyOf branch, one at a time (others = nulls)
    for k, v in props.items():
        for e in (v.get("enum") or []):
            out[f"enum:{k}={e!r}"] = {**out["nulls"], k: e}
        for i, b in enumerate(v.get("anyOf") or []):
            out[f"anyOf:{k}#{i}"] = {**out["nulls"], k: gen(b, "full", 1)}
            if "properties" in b:
                out[f"anyOf:{k}#{i}:nulls"] = {**out["nulls"], k: gen(b, "null", 1)}
        if "array" in tlist(v):
            out[f"empty:{k}"] = {**out["nulls"], k: []}
        if isinstance(v.get("properties"), dict):
            out[f"nested-nulls:{k}"] = {**out["nulls"], k: gen(v, "null", 1) if True else None}
            out[f"nested-nulls:{k}"][k] = {kk: gen(vv, "null", 2) for kk, vv in v["properties"].items()}
    return out

def ok(s, v):
    """An INDEPENDENT validator (JSON-schema semantics for the keywords the manifest uses; objects closed, all required)."""
    ts = tlist(s)
    if v is None and "null" in ts: return True
    if s.get("anyOf"): return any(ok(b, v) for b in s["anyOf"])
    def is_t(t):
        if t == "null": return v is None
        if t == "string": return isinstance(v, str)
        if t == "boolean": return isinstance(v, bool)
        if t == "integer": return isinstance(v, int) and not isinstance(v, bool)
        if t == "number": return isinstance(v, (int, float)) and not isinstance(v, bool)
        if t == "object": return isinstance(v, dict)
        if t == "array": return isinstance(v, list)
        return False
    if ts and not any(is_t(t) for t in ts): return False
    if "enum" in s and v not in s["enum"]: return False
    if isinstance(v, list) and isinstance(s.get("items"), dict): return all(ok(s["items"], x) for x in v)
    if isinstance(s.get("properties"), dict) and isinstance(v, dict):
        return set(v) == set(s["properties"]) and all(ok(s["properties"][k], v[k]) for k in v)
    return True

def valid(cap, args):
    a = dict(args)
    for k, sp in (cap["args"].get("properties") or {}).items():
        if k not in a and "null" in tlist(sp): a[k] = None
    return ok(cap["args"], a)

def resp(env):
    return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(env))], stop_reason="end_turn",
                                 usage=types.SimpleNamespace(input_tokens=1, output_tokens=1))

def run(cap, args, path, ctx_shape):
    os.environ[turn.CONSTANT_SCHEMA_ENV] = "1" if path == "compact" else "0"
    op = {"action": cap["name"], "target": "r1"}
    if path == "compact": op["args_json"] = json.dumps(args)
    else: op["args"] = args
    env = {"disposition": "apply", "reply": "", "question": None, "unsupported_category": None, "research": None, "ops": [op]}
    if path == "embedded":
        env = {**env, "ops": [{**op}]}
    ctx = {"surface": "charts", "zsec": [{"ref": "r1"}] if ctx_shape == "list" else {"ref": "r1"}}
    try:
        out = turn.run_turn(message="do that", context=ctx, history=[], capabilities=[cap], caller=lambda **kw: resp(env))
    except turn.TurnError as e:
        return ("TurnError", getattr(e, "reason", None), str(e)[:100])
    except Exception as e:
        return ("EXC", type(e).__name__, str(e)[:100])
    e = out["envelope"]
    if e["disposition"] not in ("apply", "propose"):
        return ("disp", e["disposition"], (e.get("question") or {}).get("text") or e.get("reply", "")[:100])
    ops = e["ops"]
    if [(o["action"], o["target"]) for o in ops] != [(cap["name"], "r1")]:
        return ("ops", [(o["action"], o["target"]) for o in ops], "")
    want = turn._fill_absent_nullables(cap["args"], args)
    if ops[0]["args"] != want:
        diff = {k: (want.get(k), ops[0]["args"].get(k)) for k in set(want) | set(ops[0]["args"]) if want.get(k) != ops[0]["args"].get(k)}
        return ("args-changed", json.dumps(diff, default=str)[:160], "")
    return None

def run_plan(caps, ops, ctx, path):
    os.environ[turn.CONSTANT_SCHEMA_ENV] = "1" if path == "compact" else "0"
    mops = [({"action": o["action"], "target": o["target"], "args_json": json.dumps(o["args"])} if path == "compact"
             else {"action": o["action"], "target": o["target"], "args": o["args"]}) for o in ops]
    env = {"disposition": "apply", "reply": "", "question": None, "unsupported_category": None, "research": None, "ops": mops}
    try:
        out = turn.run_turn(message="do that", context=ctx, history=[], capabilities=caps, caller=lambda **kw: resp(env))
    except turn.TurnError as e:
        return ("TurnError", getattr(e, "reason", None), str(e)[:100])
    except Exception as e:
        return ("EXC", type(e).__name__, str(e)[:100])
    e = out["envelope"]
    if e["disposition"] not in ("apply", "propose"):
        return ("disp", e["disposition"], (e.get("question") or {}).get("text") or e.get("reply", "")[:100])
    if [(o["action"], o["target"]) for o in e["ops"]] != [(o["action"], o["target"]) for o in ops]:
        return ("ops", [(o["action"], o["target"]) for o in e["ops"]], "")
    for a, b in zip(ops, e["ops"]):
        if a["args"] != b["args"]:
            return ("args-changed", json.dumps({k: (a["args"].get(k), b["args"].get(k)) for k in set(a["args"]) | set(b["args"]) if a["args"].get(k) != b["args"].get(k)}, default=str)[:160], "")
    return None

def main():
    caps = turn.validate_manifest(G, 1000)
    vnames = {c["name"] for c in caps}
    dropped = [c["name"] for c in G if c["name"] not in vnames]
    print("validate_manifest dropped:", dropped)
    vby = {c["name"]: c for c in caps}
    fails = defaultdict(list); n = 0; invalid_gen = 0
    for c0 in G:
        cap = vby.get(c0["name"])
        if not cap: continue
        for vname, args in variants(c0).items():
            if not valid(c0, args):
                invalid_gen += 1; continue
            for path in (("compact",) if vname == "absent" else ("compact", "embedded")):
                for shape in ("list", "dict"):
                    n += 1
                    r = run(cap, copy.deepcopy(args), path, shape)
                    if r: fails[(r[0], str(r[1])[:80], r[2][:80])].append((c0["name"], vname, path, shape))
    import glob
    for f in sorted(glob.glob(os.environ["REPLAYFX"] + "/slice-*.json")):
        d = json.load(open(f, encoding="utf-8"))
        for r in d["rows"]:
            if r["case"].startswith("refusal ") or r["envelope"]["disposition"] not in ("apply", "propose"): continue
            rcaps = [d["capabilities"][k] for k in r["capabilities"]]
            for path in ("compact", "embedded"):
                n += 1
                res = run_plan(rcaps, r["envelope"]["ops"], r["context"], path)
                if res: fails[(res[0], str(res[1])[:80], res[2][:80])].append((r["case"], "golden-row", path, "recorded"))
    print("runs", n, "generator-invalid variants skipped", invalid_gen)
    for k, v in sorted(fails.items(), key=lambda kv: -len(kv[1])):
        for shp in sorted({x[3] for x in v}):
            sub = [x for x in v if x[3] == shp]
            print(f"   shape={shp}: {len(sub)} runs, {len({x[0] for x in sub})} caps/cases" + (f": {sorted({x[0] for x in sub})}" if shp != "dict" else ""))
        caps_ = sorted({x[0] for x in v}); paths = sorted({x[2] for x in v}); shapes = sorted({x[3] for x in v})
        print(f"\n[{len(v)}] {k}\n   paths={paths} shapes={shapes} caps({len(caps_)})={caps_[:12]}\n   e.g. {v[0]}")
main()
