"""Generated JavaScript indicators, the chart's engine against the server's (`tests/test_generated_script_parity.py`).

    python tools/generated_js_parity.py --from 1 --count 500

Each seed is one program (`app/src/components/chart/engine/__tests__/generatedParity/jsGen.js`) over six bar sets. The chart's
QuickJS (WebAssembly) runs in node; `api/services/script_server_lane.run` runs the same text here. The answers must be the
same numbers, digit for digit, and a refusal must be a refusal on both. Prints each disagreement with its seed; exit 1 if any.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for _p in (str(ROOT), str(ROOT / "tools")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import conftest  # noqa: E402,F401  the shared-data-root census, before any `api.*` import (never on a production pod)
import ast_conformance as conf                                     # noqa: E402
from api.services import script_server_lane as lane                # noqa: E402

ENGINE = ROOT / "app" / "src" / "components" / "chart" / "engine"
DRIVER = r"""
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
register('./jsonhook.mjs', import.meta.url)
let raw = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) raw += chunk
const P = JSON.parse(raw)
const at = (p) => import(pathToFileURL(`${P.engine}/${p}`).href)
const { loadSandbox } = await at('jsLane/jsSandbox.js')
const gen = await at('__tests__/generatedParity/jsGen.js')
const { askJs } = await at('__tests__/generatedParity/jsHunt.js')
const Q = await loadSandbox()
const out = []
if (P.programs) for (const p of P.programs) out.push({ seed: p.seed, ...askJs(Q, p, p.sets) })
else for (let s = P.from; s < P.from + P.count; s += 1) out.push({ seed: s, program: P.withPrograms ? gen.generateJs(s) : undefined, ...askJs(Q, gen.generateJs(s)) })
process.stdout.write(JSON.stringify({ ok: true, out }))
"""


def chart(start: int, count: int, **extra) -> list:
    return conf._node_run(DRIVER, {"engine": str(ENGINE), "from": start, "count": count, **extra})["out"]


def server(source: str, bars: list) -> dict:
    try:
        got = lane.run(source, bars)
    except lane.ScriptRefused as exc:
        return {"refused": str(exc)[:200]}
    return {"columns": {k: v for k, v in got["columns"].items()}}


def disagreements(case: dict, answer=server) -> list:
    """[{seed, set, output, bar, chart, server}] over one program's bar sets; the first bar of each output."""
    out = []
    for run in case["runs"]:
        other = answer(case["source"], run["bars"])
        if ("refused" in run) != ("refused" in other):
            out.append({"seed": case["seed"], "set": run["set"], "chart": run.get("refused", "answers"), "server": other.get("refused", "answers")})
            continue
        if "refused" in run:
            continue
        for key, col in run["columns"].items():
            theirs = other["columns"].get(key)
            if theirs is None or len(theirs) != len(col):
                out.append({"seed": case["seed"], "set": run["set"], "output": key, "server": "no such column"})
                continue
            bad = [i for i, (a, b) in enumerate(zip(col, theirs)) if a != b]
            if bad:
                out.append({"seed": case["seed"], "set": run["set"], "output": key, "bar": bad[0], "bars": len(bad),
                            "chart": col[bad[0]], "server": theirs[bad[0]]})
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--from", dest="start", type=int, default=1)
    ap.add_argument("--count", type=int, default=100)
    args = ap.parse_args(argv)
    lane.TIME_LIMIT_S, lane.MEMORY_BYTES = 60, 512 * 1024 * 1024
    bad = bars = compared = refused = 0
    for at in range(args.start, args.start + args.count, 40):
        for case in chart(at, min(40, args.start + args.count - at)):
            found = disagreements(case) + [{"seed": case["seed"], **f} for f in case["findings"]]
            for run in case["runs"]:
                refused += "refused" in run
                bars += len(run["bars"])
                compared += sum(len(c) for c in run.get("columns", {}).values())
            for row in found:
                print(json.dumps(row))
            if found:
                bad += 1
                print(case["source"])
    print(f"{args.count} programs, {bars} bars, {compared} values compared, {refused} runs refused by both, "
          f"{bad} programs with a disagreement")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
