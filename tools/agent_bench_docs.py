"""Agent bench: render the GENERATED action-name list and fixture description into the published, sha256-pinned docs.

    cd app && BENCH_GEN_OUT=<catalog.json> npx vitest run src/agent/qa/agentBench/catalog.gen.test.jsx --maxWorkers=1
    python tools/agent_bench_docs.py <catalog.json> --actions C:/w/AGENT-BENCH-ACTIONS.md --fixtures C:/w/AGENT-BENCH-FIXTURES.md

The JSON comes from the REAL capability registry (production's data kinds) and the REAL capability-regression mounts
(app/src/agent/qa/agentBench/workspace.js). This script only formats it; it prints each doc's sha256. The validator in
tools/agent_bench.py reads the same JSON (pinned by its sha256), never these Markdown files.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import os

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def commit() -> str:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO, capture_output=True, text=True, check=True).stdout.strip()
    except Exception:  # noqa: BLE001
        return "unknown"


def actions_md(cat: dict, src_sha: str, head: str) -> str:
    rows = cat["production"]
    out = ["# Agent bench: action names (GENERATED, do not edit)", "",
           f"Generated from the capability registry at commit `{head}` by `app/src/agent/qa/agentBench/catalog.gen.test.jsx`",
           f"(source JSON sha256 `{src_sha}`). The production catalogue: the built-ins plus the server-gated capabilities for",
           f"production's {len(cat['production_kinds'])} data kinds. `tools/agent_bench.py` refuses any name not in this list, in",
           "`actions` (all / any / none), `args` and `target`.", "",
           f"## Production actions ({len(rows)})", "", "| action | target kind | risk | first line of its description |", "|---|---|---|---|"]
    for r in rows:
        about = (r.get("about") or "").replace("|", "\\|")
        out.append(f"| `{r['name']}` | {r.get('target') or ''} | {r.get('risk') or ''} | {about} |")
    dark = cat.get("dark_not_offered") or []
    out += ["", f"## Registered but NOT offered in production ({len(dark)}): refused in items", "",
            ", ".join(f"`{n}`" for n in dark) or "(none)", ""]
    inds = cat.get("indicators") or []
    out += [f"## Indicator definition ids the Agent may add ({len(inds)})", "",
            "GENERATED from `addableRows()` (app/src/agent/capabilities/indicatorEdits.js: the `indicatorCatalog` context the model",
            "reads) and each definition's declared inputs (`nativeRegistry.getDefinition(defId).inputs`). `defaults` are the values an",
            "instance has for every input it does not set. `chart[...].indicator_params` reports each live instance's inputs WITH",
            "these defaults filled in, so a predicate may name a default it never set.", "",
            "| defId | name | inputs (id type = default) |", "|---|---|---|"]
    for d in inds:
        ins = "; ".join(f"{i['id']} {i.get('type') or ''} = {json.dumps(i.get('default'))}" for i in d.get("inputs") or [])
        out.append(f"| `{d['defId']}` | {d.get('name') or ''} | {ins.replace('|', '/')} |")
    out += ["", "## Arg schemas of the indicator.* actions (GENERATED from each capability's `args`)", ""]
    for r in rows:
        if r["name"].startswith("indicator."):
            out += [f"### `{r['name']}`", "", "```json", json.dumps(r.get("args"), indent=1, sort_keys=True), "```", ""]
    return "\n".join(out)


def _ind(c: dict) -> str:
    parts = [f"{o.get('type')}({o.get('period')})" for o in c.get("overlays") or []]
    parts += [f"{i['defId']}{json.dumps(i.get('inputs') or {}, sort_keys=True)}" for i in c.get("indicators") or []]
    return ", ".join(parts) or "none"


def fixtures_md(cat: dict, src_sha: str, head: str) -> str:
    out = ["# Agent bench: fixture boards (GENERATED, do not edit)", "",
           f"Generated at commit `{head}` by `app/src/agent/qa/agentBench/catalog.gen.test.jsx` from the REAL capability-regression",
           f"mounts (`mountCase`), read by `app/src/agent/qa/agentBench/workspace.js` (source JSON sha256 `{src_sha}`). Every",
           "symbol, list, screen and alert is a made-up fixture. A chart label is `Chart (<symbol>)`. Where a board has two",
           "charts with one symbol, that label is AMBIGUOUS and the validator refuses it: use the 1-based index.",
           "Chart order = top-to-bottom, then left-to-right. `link` = the chart's link colour (`N` = unlinked).",
           "Overlays are the chart's built-in moving averages; indicators are indicator instances with their inputs.", ""]
    for name, w in cat["boards"].items():
        out += [f"## {name}", ""]
        charts = w.get("charts") or []
        labels = [c["label"] for c in charts]
        if charts:
            out += ["| # | label | symbol | tf | link | cell x,y,w,h | overlays + indicators | drawings |", "|---|---|---|---|---|---|---|---|"]
            for c in charts:
                amb = " (ambiguous)" if labels.count(c["label"]) > 1 else ""
                cell = c["cell"]
                out.append(f"| {c['index']} | {c['label']}{amb} | {c['symbol']} | {c['timeframe']} | {c['link']} | "
                           f"{cell['x']},{cell['y']},{cell['w']},{cell['h']} | {_ind(c)} | {', '.join(c.get('drawings') or []) or 'none'} |")
        else:
            out.append("No charts.")
        if w.get("widgets"):
            out.append("")
            out.append("Other widgets: " + "; ".join(f"{x['type']} ({x['cell']['x']},{x['cell']['y']},{x['cell']['w']},{x['cell']['h']})" for x in w["widgets"]))
        lists = w.get("lists") or []
        out += ["", "Lists: " + ("; ".join(f"{l['name']} [{', '.join(l['symbols'])}]" for l in lists) if lists else "none")]
        lay = w.get("layouts") or {}
        out.append("Layouts: " + (", ".join(lay.get("names") or []) + (f" (active: {lay.get('active')})" if lay.get("active") else "") if lay.get("names") else "none"))
        out.append("Saved screens: " + ("; ".join(f"{s['name']} {json.dumps(s['filters'])}" for s in w.get("screens") or []) or "none"))
        out.append("Price alerts: " + (", ".join(f"{a['sym']} {a['type']}{'' if a['active'] else ' (off)'}" for a in w.get("alerts") or []) or "none"))
        out.append("Indicator alerts: " + (", ".join(f"{a['sym']} {a['indicator']}{'' if a['active'] else ' (off)'}" for a in w.get("indicator_alerts") or []) or "none"))
        out.append("Chart templates: " + (", ".join(w.get("templates") or []) or "none"))
        prefs = {k: v for k, v in (w.get("prefs") or {}).items() if k not in ("chart_templates",)}
        out.append("Preferences: " + (", ".join(f"{k}={str(v)[:60]}" for k, v in prefs.items()) or "none"))
        out.append("groupSyms: " + json.dumps(w.get("groupSyms") or {}, sort_keys=True))
        if w.get("grid"):
            g = w["grid"]
            out.append(f"Chart grid: mode {g.get('mode')}, layout {g.get('layout')}, cells "
                       + "; ".join(f"{c.get('id')}={c.get('sym') or 'empty'}/{c.get('tf')}" for c in g.get("cells") or [])
                       + f"; sync crosshair {g.get('syncCrosshair')}, sync time range {g.get('syncTimeRange')}")
        if w.get("time") is not None:
            t = w["time"]
            out.append(f"Time navigator: on (synthetic history); Replay Mode cutoff {t.get('replay') or 'off'}")
        out.append("")
    return "\n".join(out)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("catalog")
    ap.add_argument("--actions", required=True)
    ap.add_argument("--fixtures", required=True)
    a = ap.parse_args(argv)
    raw = open(a.catalog, "rb").read()
    cat, src = json.loads(raw.decode("utf-8")), sha256_bytes(raw)
    head = commit()
    for path, text in ((a.actions, actions_md(cat, src, head)), (a.fixtures, fixtures_md(cat, src, head))):
        data = (text + "\n").encode("utf-8")
        with open(path, "wb") as fh:
            fh.write(data)
        print(f"{path}  sha256 {sha256_bytes(data)}")
    print(f"{a.catalog}  sha256 {src}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
