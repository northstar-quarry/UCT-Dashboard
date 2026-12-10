"""Learning loop phase 1: the NIGHTLY REGRESSION GUARD for the Create Indicator door.

Runs a FIXED, NON-SEALED regression set through the door on the subscription local-door rig
(`C:/Users/Patrick/uct-sweep-tools/local-door`, `claude -p`), ONE turn at a time, and writes:

  * ``door_nightly_<YYYY-MM-DD>[_<n>].json``  every item's outcome, timings, and the summary
  * ``door_nightly_<YYYY-MM-DD>[_<n>].txt``   one screen: pass rate, p50/p95, over-90 s count, new failures vs the
                                              last run in the same folder

THE SET. Drawn once, by a fixed seed, from two sources only, and frozen into ``<out>/regression_set.json`` (every later
night reads the frozen file, so the set never drifts with the sources):
  1. the DEV halves of the golden sets: ``golden-set/matrix-*/set_*_dev.json``, one-shot items only;
  2. the fix agents' OWN asks: the ``ASKS`` literal of each ``diag*-own-asks/drive*.py`` (read by AST, never run).
⛔ NEVER a sealed file. ``is_forbidden`` refuses any path whose name says sealed, holdout, ``_all``, ``requests.json``
or ``make_set``, and the set builder only ever globs the two patterns above. The tool never opens such a file even to
look; ``build_set`` asserts it.

PASS. Deterministic and deliberately coarse (this is a regression ALARM, not the exam): an item expected to build
passes when the answer carries something to apply (ops or a script); an item expected to refuse, ask or be honest
passes when it was answered (``ok`` or a non-operational gate) with a non-empty reply. A transport error, a timeout,
an operational gate (``rate:``, ``cost:``, ``internal:``, ``model:transport``) or a driver error always fails.

RUN (the rig must already be up; this tool never starts one):

    cd C:/Users/Patrick/uct-sweep-tools/local-door
    python setup_source.py                                   # origin/master -> src/<sha12>/
    python -m rig.server --port 8099 --concurrency 1         # leave running
    python <repo>/tools/door_nightly.py --port 8099          # full fixed set
    python <repo>/tools/door_nightly.py --port 8099 --limit 3   # smoke

LEARNING ITEMS (phase 3). ``--learning PATH`` also runs a saved export of the production learning items (the asks that
failed members, deduplicated, PII-scrubbed) AFTER the frozen set. Save the export from an admin session first:

    GET /api/admin/indicator-demand/learning-set?status=new&limit=200   -> save the JSON as e.g. learning_set.json
    python <repo>/tools/door_nightly.py --port 8099 --learning C:/path/to/learning_set.json

The frozen set's pass rate, p50/p95 and new failures are computed on the frozen set ONLY (the learning items never move
the regression baseline). The learning items are reported apart: ``now passing`` = an item whose failure the coarse
grader can judge (a refusal, a question, a failed or empty build, expected to build) that now builds -- a CANDIDATE to
mark fixed (``POST /api/admin/indicator-demand/learning-set/<id>/status``), never marked by this tool; ``built, needs a
look`` = an item that failed by building the WRONG thing (not what I meant, undone, re-edited) and builds again: a build
proves nothing there. ⛔ The export holds member words: keep it on this PC (never commit it).

⛔ NOT REGISTERED IN TASK SCHEDULER. Exit: 0 ran (whatever the pass rate), 2 the door was not reachable.
"""
from __future__ import annotations

import argparse
import ast
import glob
import json
import os
import random
import re
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

TEARDOWN = Path("C:/Users/Patrick/deepvue-indicator-teardown")
RIG_RUNS = Path("C:/Users/Patrick/uct-sweep-tools/local-door/runs/nightly")
SEED = 20261207
PER_DEV_SET = 4
OVER_S = 90.0
DEFAULT_PORT = 8099
DEV_GLOB = "golden-set/matrix-*/set_*_dev.json"
OWN_GLOB = "diag*-own-asks/drive*.py"
ACCEPTS = ["note.by", "offer", "script", "js"]
VIEW = {"contract": "uct.authoring.view/1", "revision": 0, "empty": True, "definition": None, "intent": None,
        "requests": {"alerts": [], "infoValues": []}, "assumptions": [], "openQuestions": [],
        "capabilities": {"maxOutputs": 16, "maxOpsPerPatch": 12}, "truncated": False}
BUILD_EXPECTED = frozenset({"build", "build_default", "build_stand_in", "build_and_say"})
_OPERATIONAL = ("rate:", "cost:", "internal:", "model:transport", "model:unavailable", "driver:")
_FORBIDDEN = re.compile(r"sealed|holdout|_all\b|_all\.|requests\.json|make_set", re.I)


def is_forbidden(path: Any) -> bool:
    """True for a file this tool must never open (a sealed half, a holdout, a set builder)."""
    return bool(_FORBIDDEN.search(Path(str(path)).name))


# ── the set ──────────────────────────────────────────────────────────────────

def _dev_items(path: Path, rng: random.Random, n: int) -> List[Dict[str, Any]]:
    assert not is_forbidden(path), f"refusing a sealed file: {path}"
    d = json.loads(path.read_text(encoding="utf-8"))
    pool = [i for i in (d.get("items") or []) if i.get("kind") == "oneshot" and i.get("turns")]
    pool.sort(key=lambda i: str(i.get("id")))
    out = []
    for it in rng.sample(pool, min(n, len(pool))):
        out.append({"id": f"dev:{it['id']}", "source": path.name, "message": it["turns"][0]["request"],
                    "expected": it.get("expected") or "build", "chart": {"sym": it.get("sym") or "AAPL",
                                                                         "tf": str(it.get("tf") or "D")}})
    return out


def own_asks(path: Path) -> List[Dict[str, Any]]:
    """The ``ASKS`` literal of a fix agent's driver, read by AST (the driver is never run). Its module-level string
    constants are resolved, so an ask carrying a script (``{"lane": .., "source": ZONES}``) keeps it."""
    assert not is_forbidden(path), f"refusing a sealed file: {path}"
    tree = ast.parse(path.read_text(encoding="utf-8"))
    consts: Dict[str, Any] = {}
    asks_node = None
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            name = node.targets[0].id
            if name == "ASKS":
                asks_node = node.value
                continue
            try:
                consts[name] = _literal(node.value, consts)
            except ValueError:
                pass
    if asks_node is None:
        return []
    raw = _literal(asks_node, consts)
    entries = list(raw.items()) if isinstance(raw, dict) else list(raw)
    out = []
    stem = f"{path.parent.name}/{path.stem}"
    for e in entries:
        if isinstance(e, tuple) and isinstance(e[1], str) and len(e) >= 2:
            kind, msg = e[0], e[1]
            script = e[2] if len(e) > 2 and isinstance(e[2], dict) else None
            chart = e[3] if len(e) > 3 and isinstance(e[3], dict) else {"sym": "AAPL", "tf": "D"}
        else:
            continue
        item = {"id": f"own:{stem}:{kind}", "source": stem, "message": msg, "expected": "build", "chart": chart}
        if script:
            item["script"] = script
        out.append(item)
    return out


def _literal(node: ast.AST, consts: Dict[str, Any]) -> Any:
    if isinstance(node, ast.Name):
        if node.id in consts:
            return consts[node.id]
        if node.id in ("None", "True", "False"):
            return {"None": None, "True": True, "False": False}[node.id]
        raise ValueError(node.id)
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.JoinedStr):
        raise ValueError("f-string")
    if isinstance(node, (ast.Tuple, ast.List)):
        vals = [_literal(e, consts) for e in node.elts]
        return tuple(vals) if isinstance(node, ast.Tuple) else vals
    if isinstance(node, ast.Dict):
        return {_literal(k, consts): _literal(v, consts) for k, v in zip(node.keys, node.values)}
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        return _literal(node.left, consts) + _literal(node.right, consts)
    return ast.literal_eval(node)


def build_set(teardown: Path = TEARDOWN, *, seed: int = SEED, per_dev_set: int = PER_DEV_SET) -> List[Dict[str, Any]]:
    """The fixed regression set: dev halves (seeded sample) + own asks, de-duplicated by id, in a stable order."""
    rng = random.Random(seed)
    items: List[Dict[str, Any]] = []
    for p in sorted(glob.glob(str(teardown / DEV_GLOB))):
        if is_forbidden(p):
            continue
        items += _dev_items(Path(p), rng, per_dev_set)
    for p in sorted(glob.glob(str(teardown / OWN_GLOB))):
        if is_forbidden(p):
            continue
        items += own_asks(Path(p))
    seen, out = set(), []
    for it in items:
        if it["id"] not in seen:
            seen.add(it["id"])
            out.append(it)
    return out


def frozen_set(out_dir: Path, teardown: Path = TEARDOWN) -> List[Dict[str, Any]]:
    """The frozen set in ``out_dir`` (written on the first night from ``build_set``)."""
    f = out_dir / "regression_set.json"
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))["items"]
    items = build_set(teardown)
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps({"seed": SEED, "frozen_at": datetime.now().isoformat(timespec="seconds"),
                               "items": items}, indent=1), encoding="utf-8")
    os.replace(tmp, f)
    return items


def load_learning(path: Path) -> List[Dict[str, Any]]:
    """The items of a saved learning-set export (``{"items": [...]}`` or a bare list), as rig items. An item without
    words is skipped; an unknown expectation reads as ``build``."""
    assert not is_forbidden(path), f"refusing a sealed file: {path}"
    doc = json.loads(Path(path).read_text(encoding="utf-8"))
    raw = doc.get("items") if isinstance(doc, dict) else doc
    out: List[Dict[str, Any]] = []
    seen = set()
    for i, it in enumerate(raw or []):
        if not isinstance(it, dict) or not isinstance(it.get("message"), str) or not it["message"].strip():
            continue
        lid = it.get("learning_id", i)
        iid = str(it.get("id") or f"learn:{lid}")
        if not iid.startswith("learn:"):
            iid = f"learn:{iid}"
        if iid in seen:
            continue
        seen.add(iid)
        chart = it.get("chart") if isinstance(it.get("chart"), dict) else {}
        expected = it.get("expected") if isinstance(it.get("expected"), str) else "build"
        out.append({"id": iid, "source": "learning", "learning_id": lid, "message": it["message"],
                    "expected": expected, "chart": {"sym": chart.get("sym") or "AAPL", "tf": str(chart.get("tf") or "D")},
                    "kind": it.get("kind"), "followup": bool(it.get("followup")),
                    "judgeable": bool(it.get("judgeable")) and expected in BUILD_EXPECTED})
    return out


def summarize_learning(items: List[Dict[str, Any]], rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """The learning items' own report: which now pass (fix candidates), which built again where a build proves
    nothing, which still fail."""
    by_id = {r["id"]: r for r in rows}
    now_passing, needs_look, failing = [], [], []
    for it in items:
        r = by_id.get(it["id"])
        if r is None:
            continue
        entry = {"id": it["id"], "learning_id": it.get("learning_id"), "message": it["message"][:160],
                 "kind": it.get("kind"), "followup": it.get("followup"), "why": r["why"]}
        if not r["passed"]:
            failing.append(entry)
        elif it.get("judgeable"):
            now_passing.append(entry)
        else:
            needs_look.append(entry)
    return {"items": len(items), "now_passing": now_passing, "built_needs_a_look": needs_look,
            "still_failing": len(failing), "failing": failing}


# ── running and grading ──────────────────────────────────────────────────────

def body_of(item: Dict[str, Any]) -> Dict[str, Any]:
    body = {"message": item["message"], "view": VIEW, "authoring": {"assumptions": [], "openQuestions": []},
            "snippets": [], "chart": item.get("chart") or {"sym": "AAPL", "tf": "D"}, "accepts": ACCEPTS}
    if item.get("script"):
        body["script"] = item["script"]
    return body


def post_turn(base: str, item: Dict[str, Any], timeout: float = 400) -> Dict[str, Any]:
    req = urllib.request.Request(base + "/api/user-definitions/converse", json.dumps(body_of(item)).encode(),
                                 {"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=timeout).read())


def grade(item: Dict[str, Any], r: Dict[str, Any]) -> Dict[str, Any]:
    gate = r.get("gate") if r.get("ok") is not True else None
    built = bool(r.get("script") or (r.get("envelope") or {}).get("ops"))
    reply = str(r.get("reply") or r.get("reason") or "").strip()
    if gate and str(gate).startswith(_OPERATIONAL):
        passed, why = False, f"operational {gate}"
    elif item.get("expected", "build") in BUILD_EXPECTED:
        passed, why = built, "built" if built else f"not built ({gate or r.get('turn') or 'no gate'})"
    else:
        passed, why = bool(reply), "answered" if reply else "empty reply"
    return {"passed": passed, "why": why, "built": built, "gate": gate, "turn": r.get("turn")}


def run(items: List[Dict[str, Any]], send: Callable[[Dict[str, Any]], Dict[str, Any]],
        clock: Callable[[], float] = time.monotonic, log: Callable[[str], None] = print) -> List[Dict[str, Any]]:
    """Every item, one at a time (concurrency 1). A driver error is a failed row, never a stopped night."""
    rows = []
    for it in items:
        t0 = clock()
        try:
            r = send(it)
        except Exception as e:                     # noqa: BLE001
            r = {"ok": False, "gate": f"driver:{type(e).__name__}"}
        s = round(clock() - t0, 1)
        row = {"id": it["id"], "expected": it.get("expected"), "s": s, **grade(it, r)}
        rows.append(row)
        log(json.dumps(row))
    return rows


def pct(values: List[float], q: float) -> Optional[float]:
    if not values:
        return None
    v = sorted(values)                             # linear interpolation between closest ranks
    pos = q * (len(v) - 1)
    lo = int(pos)
    hi = min(lo + 1, len(v) - 1)
    return round(v[lo] + (v[hi] - v[lo]) * (pos - lo), 1)


def previous_run(out_dir: Path, exclude: Optional[Path] = None) -> Optional[Dict[str, Any]]:
    runs = sorted(p for p in out_dir.glob("door_nightly_*.json") if p != exclude)
    for p in reversed(runs):
        try:
            doc = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not doc.get("limit"):                   # a smoke run is never the baseline a full night is compared to
            return doc
    return None


def summarize(rows: List[Dict[str, Any]], prev: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    times = [r["s"] for r in rows]
    failed = sorted(r["id"] for r in rows if not r["passed"])
    prev_passed = {r["id"] for r in (prev or {}).get("rows", []) if r.get("passed")}
    return {"items": len(rows), "passed": len(rows) - len(failed),
            "pass_rate": round((len(rows) - len(failed)) / len(rows), 4) if rows else None,
            "p50_s": pct(times, 0.5), "p95_s": pct(times, 0.95), "over_90": sum(1 for t in times if t > OVER_S),
            "failed": failed, "new_failures": [i for i in failed if i in prev_passed],
            "previous": (prev or {}).get("stamp")}


def screen(summary: Dict[str, Any], stamp: str, door: str, learning: Optional[Dict[str, Any]] = None) -> str:
    rate = summary["pass_rate"]
    lines = [f"DOOR NIGHTLY {stamp}  door {door}",
             f"pass {summary['passed']}/{summary['items']} ({rate * 100:.1f}%)" if rate is not None else "pass n/a",
             f"p50 {summary['p50_s']} s  p95 {summary['p95_s']} s  over {OVER_S:.0f} s: {summary['over_90']}",
             f"new failures vs {summary['previous'] or 'no previous run'}: {len(summary['new_failures'])}"]
    lines += [f"  NEW  {i}" for i in summary["new_failures"][:12]]
    still = [i for i in summary["failed"] if i not in summary["new_failures"]]
    lines.append(f"other failures: {len(still)}")
    lines += [f"       {i}" for i in still[:8]]
    if learning is not None:
        lines.append(f"LEARNING ITEMS {learning['items']}: now passing {len(learning['now_passing'])} (candidates to mark"
                     f" fixed), built but needs a look {len(learning['built_needs_a_look'])},"
                     f" still failing {learning['still_failing']}")
        lines += [f"  FIX? {e['id']}  {e['message'][:80]}" for e in learning["now_passing"][:12]]
        lines += [f"  LOOK {e['id']}  {e['message'][:80]}" for e in learning["built_needs_a_look"][:6]]
    return "\n".join(lines) + "\n"


def _out_path(out_dir: Path, day: str) -> Path:
    p, n = out_dir / f"door_nightly_{day}.json", 1
    while p.exists():
        n += 1
        p = out_dir / f"door_nightly_{day}_{n}.json"
    return p


def _write(path: Path, text: str) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--out", type=Path, default=RIG_RUNS)
    ap.add_argument("--teardown", type=Path, default=TEARDOWN)
    ap.add_argument("--limit", type=int, default=0, help="run only the first N items (a smoke)")
    ap.add_argument("--learning", type=Path, default=None,
                    help="a saved learning-set export (GET /api/admin/indicator-demand/learning-set) to run as well")
    a = ap.parse_args(argv)
    base = f"http://127.0.0.1:{a.port}"
    try:
        health = json.loads(urllib.request.urlopen(base + "/api/health", timeout=10).read())
    except Exception as e:                         # noqa: BLE001
        print(f"door not reachable on {base}: {e}", file=sys.stderr)
        return 2
    items = frozen_set(a.out, a.teardown)
    if a.limit:
        items = items[:a.limit]
    learn_items = load_learning(a.learning) if a.learning else []
    rows = run(items, lambda it: post_turn(base, it))
    learn_rows = run(learn_items, lambda it: post_turn(base, it)) if learn_items else []
    day = datetime.now().strftime("%Y-%m-%d")
    path = _out_path(a.out, day)
    prev = previous_run(a.out, exclude=path)
    summary = summarize(rows, prev)                # the frozen set only: learning items never move the baseline
    learning = summarize_learning(learn_items, learn_rows) if a.learning else None
    stamp = path.stem.replace("door_nightly_", "")
    doc = {"stamp": stamp, "door": base, "health": health, "limit": a.limit or None, "summary": summary, "rows": rows}
    if learning is not None:
        doc.update({"learning": learning, "learning_rows": learn_rows, "learning_source": str(a.learning)})
    _write(path, json.dumps(doc, indent=1))
    text = screen(summary, stamp, f"{base} {health.get('commit') or health.get('build_id') or ''}".strip(), learning)
    _write(path.with_suffix(".txt"), text)
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
