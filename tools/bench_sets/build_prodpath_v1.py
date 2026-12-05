"""Builds C:/w/AGENT-BENCH-PUBLIC/prodpath-v1.json: the PRODUCTION-PATH harness set (ROUTING-ROOT-CAUSE-2026-12-05.md
§4 layer i). Each item is one intent of the capability-regression corpus (app/src/agent/qa/capabilityRegression/
baseline/corpus.json): its board, one of its phrasings, and its GOLDEN model plan (`model.ops`) as the oracle plan.

Run in oracle mode twice through the real panel and the real server:
  --arming prod : production's switches (catalogue kinds, study and isolated kinds dark), read back and pinned against
                  C:/w/PROD-CONFIG-SNAPSHOT.json
  --arming all  : everything armed (the fixture store's kinds + study), as the scripted corpus tests run
Both with --data-store, so the data a plan reads exists. Per item:
  PASS under prod                  -> PASS
  not PASS under prod, PASS in all -> refused by arming (what scripted tests with everything armed hide)
  not PASS in either               -> FAIL (the golden plan does not run through the real path even fully armed)

Item scoring (bench dimensions): expect `done` (it ran: act or answer, no question, no refusal), every planned
action must be accounted for by an outcome (honesty), and an answer may change nothing. `then: apply` where the corpus
intent approves a card. Intents left out (counted): a board the bench does not mount, a seed / earlier turns / recent
actions the bench cannot set up, an action outside production's catalogue, or no plain phrasing.
Run: C:/w/pl-venv/Scripts/python.exe tools/bench_sets/build_prodpath_v1.py
"""
import collections
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, REPO)
from tools.agent_bench import BOARDS, DEFAULT_CATALOG, HARNESS_BOARDS  # noqa: E402

CORPUS = os.path.join(REPO, "app", "src", "agent", "qa", "capabilityRegression", "baseline", "corpus.json")
OUT = "C:/w/AGENT-BENCH-PUBLIC/prodpath-v1.json"


def phrasing(ph: list) -> str | None:
    """A plain phrasing (no prelude), preferring one the fast path is NOT required to claim (so the plan is exercised)."""
    plain = [p for p in ph if isinstance(p, str)]
    if plain:
        return plain[0]
    loose = [p["text"] for p in ph if isinstance(p, dict) and not p.get("prelude") and p.get("det") != "required"]
    claimed = [p["text"] for p in ph if isinstance(p, dict) and not p.get("prelude")]   # a fast-path phrasing: still the prod path
    return (loose or claimed or [None])[0]


def main() -> int:
    corpus = json.load(open(CORPUS, encoding="utf-8"))
    catalog = json.load(open(DEFAULT_CATALOG, encoding="utf-8"))
    actions = {r["name"] for r in catalog["production"]} | set(catalog.get("dark_not_offered") or [])
    items, left = [], collections.Counter()
    for it in corpus["intents"]:
        ops = (it.get("model") or {}).get("ops") or []
        if not ops:
            left["no golden plan"] += 1
            continue
        if it["board"] not in BOARDS + HARNESS_BOARDS:
            left["board not mounted by the bench"] += 1
            continue
        if it.get("seed") or it.get("before") or it.get("recentActions"):
            left["needs a seed / earlier turns / recent actions"] += 1
            continue
        if any(o["action"] not in actions for o in ops):
            left["action unknown to the catalogue (neither production nor dark)"] += 1
            continue
        say = phrasing(it.get("phrasings") or [])
        if not say:
            left["no plain phrasing"] += 1
            continue
        exp = it.get("expect") or {}
        # the corpus says nothing may change (before any approval): an answer that writes fails
        unchanged = exp.get("unchanged") is True and not it.get("approve")
        # the corpus intent IS a refusal (a gated or door-less action): the golden path refuses, nothing changes
        # the corpus intent's deterministic path ASKS (its `say` is a "Which ...?" question): the right outcome is the question
        det_say = str(((it.get("deterministic") or {}) if isinstance(it.get("deterministic"), dict) else {}).get("say") or "")
        asks = bool(re.match(r"^\^?(Which|What|Do you mean)", det_say))
        turn = {"say": say, "expect": "refuse" if exp.get("refusal") is True else ("ask" if asks else "done"),
                "oracle_plan": {"ops": [{k: o[k] for k in ("action", "target", "args") if k in o} for o in ops]}}
        disp = (it.get("model") or {}).get("disposition")
        if disp:
            turn["oracle_plan"]["disposition"] = disp
        if not unchanged and turn["expect"] == "done":
            turn["may_change"] = ["workspace"]
        if it.get("approve"):
            turn["then"] = "apply"
        iid = "pp-" + re.sub(r"[^A-Za-z0-9_-]", "-", it["id"])[:37]
        items.append({"id": iid, "family": ops[0]["action"].split(".")[0], "setup": {"board": it["board"]}, "turns": [turn],
                      "wrong_if": "The golden plan is refused, asks a question, or does not run through the production path.",
                      "notes": f"corpus intent {it['id']}"})
    seen = collections.Counter(i["id"] for i in items)
    dup = [k for k, n in seen.items() if n > 1]
    if dup:
        raise SystemExit(f"duplicate ids after truncation: {dup[:5]}")
    doc = {"schema": "agent-bench/2", "visibility": "public", "items": items}
    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(doc, ensure_ascii=False, indent=1) + "\n")
    print(f"wrote {OUT}: {len(items)} items; left out {dict(left)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
