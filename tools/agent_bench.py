"""UCT Agent INTELLIGENCE BENCHMARK runner (agent-bench/2, C:/w/AGENT-BENCH-SCHEMA.md). A tool outside the product.

    python tools/agent_bench.py selftest                                  # every dimension can FAIL (runs before any arm)
    python tools/agent_bench.py run --set S --set-sha256 H --arm v1 --mode stub --out DIR [--max-usd X]
    python tools/agent_bench.py run ... --mode replay --replay-file F --replay-sha256 H
    python tools/agent_bench.py run ... --mode live --max-usd X --runner-sha256 H --test-sha256 H     # OWNER only, paid
    python tools/agent_bench.py compare RUN_A RUN_B                       # refuses stub runs and manifest drift

THE PATH (production code everywhere but the model and the network hop):
  member words -> the REAL panel (AgentPanel + useAgent: fast paths, readers, NL layer, context, routing, reroute) over the
  capability-regression fixture workspace (mountCase; the REAL Screener field registry as the catalogue)
  -> /api/agent/turn and /api/agent/record forwarded to the REAL api/routers/uct_agent.py, in this process (FastAPI
  TestClient; auth overridden to a per-item ADMIN user, so member gates are NOT covered; every DB in the conftest
  sandbox, armed BEFORE any api.* import) -> turn.run_turn's REAL prompt assembly -> the model: turn._default_caller is
  replaced by the bench caller, which receives the FINAL assembled request (stub / replay / live) -> the panel's REAL
  executor on the fixture workspace -> the full workspace read back (app/src/agent/qa/agentBench/workspace.js).

ARMS: v1 = turn.py (UCT_AGENT_PLANNER unset). v2 = turn_v2.py (UCT_AGENT_PLANNER=v2): its tool-use loop runs over real
HTTP with the streamed step protocol (/turn/step, /turn/resume); the run asserts the served config says planner v2 and the
panel marks an item HARNESS_ERROR if it did not take v2, so v2 is never silently run as v1. Batch 8m: every model call is
classified plan-v1 / plan-v2 / side; a v1 plan call inside a v2 arm makes the item V1_FALLBACK (a v2 call in a v1 arm,
HARNESS_ERROR); a v2 item that made no planner call is FAST_PATH_ONLY; a turn the PRODUCT stopped on its own caps (rounds,
turn cap, deadline) is scored normally and counted per config (batch 8n follow-up, joint cap policy); INCOMPLETE is no
longer produced (older runs only). Streaming is OFF in the panel's v1 path (the same request; no early deltas), recorded.
DATA: the server runs with UCT_AGENT_DATA=1, UCT_AGENT_SCAN=1 and UCT_AGENT_DATA_KINDS = production's kinds, so the
catalogue, planner guides and prompt match production. Data READS are served by the capability-regression harness's
invented stand-ins, NOT the real gateway: every turn that read data makes its item INCONCLUSIVE_DATA_OFF until the
fixture data store exists.

STATUS per item: PASS | FAIL | NOT_RUN(reason) | INCONCLUSIVE(replay mismatch) | INCONCLUSIVE_DATA_OFF |
INCONCLUSIVE_NOT_OFFERED(oracle: a plan action this arming never offers) | V1_FALLBACK | FAST_PATH_ONLY | INCOMPLETE |
HARNESS_ERROR. Every one but PASS and FAIL is unscored.
items in file = PASS + FAIL + NOT_RUN + INCONCLUSIVE + INCONCLUSIVE_DATA_OFF + INCONCLUSIVE_NOT_OFFERED + V1_FALLBACK
+ FAST_PATH_ONLY + INCOMPLETE + HARNESS_ERROR,
always printed.
SPEND (live): before every call, this run's spend + the call's worst case <= --max-usd, and the ledger's committed total
+ the worst case <= --cap-usd (default $8, never above the ledger's own cap); then the ledger reserves it atomically
(C:/UCT/agent-eval-ledger.db). A stop marks every remaining item NOT_RUN("budget").
"""
from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import types

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)


def _argv_product_root(argv: list[str]) -> str | None:
    """`--product-root DIR` / `--product-root=DIR` from a command line, else None. Read when this file runs as a script, so
    the module-level census below pins THAT head's own conftest (its census walks that head's api/). Anything it misses
    (an abbreviation) imports this checkout's conftest instead, and cmd_run's product-root check then refuses."""
    for i, v in enumerate(argv):
        if v == "--product-root" and i + 1 < len(argv):
            return os.path.abspath(argv[i + 1])
        if v.startswith("--product-root="):
            return os.path.abspath(v.split("=", 1)[1])
    return None


# the census and the tripwire (every *_DB_PATH into a sandbox) at MODULE level, before any api.* import
# (tests/test_tools_pin_the_root.py). A `run --product-root DIR` imports DIR's conftest; the product root leaves the
# path again at once, so the bench's own tools still come from this checkout.
_CENSUS_ROOT = _argv_product_root(sys.argv[1:]) if __name__ == "__main__" else None
if _CENSUS_ROOT:
    sys.path.insert(0, _CENSUS_ROOT)
import conftest  # noqa: E402,F401
if _CENSUS_ROOT:
    sys.path.remove(_CENSUS_ROOT)
SELF = os.path.abspath(__file__)
TEST_REL = "src/agent/qa/agentBench/bench.live.test.jsx"
TEST_FILE = os.path.join(REPO, "app", *TEST_REL.split("/"))
PRODUCT = REPO            # the product code a run exercises (`--product-root`); the runner itself always comes from REPO
# the panel-side files the bench adds to a product checkout (`provision` copies them into a worktree at another head)
OVERLAY = ("app/src/agent/qa/agentBench/bench.live.test.jsx", "app/src/agent/qa/agentBench/workspace.js",
           "app/src/agent/qa/agentBench/boards.js")
FIXTURE_CODE = ["app/src/agent/qa/agentBench/workspace.js", "app/src/agent/qa/capabilityRegression/testing/harness.jsx",
                "app/src/agent/__fixtures__/board.js", "app/src/agent/qa/capabilityRegression/testing/registry.js"]
DEFAULT_CATALOG = "C:/w/AGENT-BENCH-CATALOG-r2.json"   # r2 adds the FOUR_DEFAULT_RSI board; baseline 1 keeps the r1 file
DEFAULT_CATALOG_SHA = "8fb72f6d2be460359cb12b2254698d712ed4553d3412e6148d066837796fad50"
DEFAULT_MODEL = "claude-haiku-4-5"
TOOL = "agent_bench"
# batch 8n (EVAL9): AUDIT-1's 15-item sealed set for the $9 consolidated eval, root aud-probes. ⛔ NOT FROZEN: this is the
# set's CURRENT sha256 (it replaced 069b1f1d… after an item fix). At the freeze, AUDIT-1 names the final sha and this ONE
# constant is replaced by it (nothing else changes). Until then a file with any other sha is NOT registered: it falls to
# the default aud2-sealed root and sealed_out_dir refuses it while its file or output sits under aud-probes (fail closed).
# AUDIT-2's eval sets (the planner set and the shortcut set) are deliberately NOT registered: they keep the default
# aud2-sealed root.
AUD1_EVAL9_SET_SHA = "32889bdc85544a1a4368f41fdda788280b24121fc6ea72422fb81e898b8996fe"
SEALED_ROOT = r"C:\w\aud2-sealed"
# Sealed sets AUDIT-2 pinned. The runner never reads their content outside a run; a set whose sha256 is listed here
# must run with its raw output under SEALED_ROOT, whatever its file says about visibility.
SEALED_SETS = {"d907db0e3dcb9531acbaf8d82b1743f8e38e36b4ee661298fa9dffb01a471016": "chart-targeting-v1",
               "e9065346eb45b92d6c3ea98fa7f21590c278bf03e5bfdfa07afd719ba49ae902": "indicators-compound-v1",
               "55fcc313dc3d88a13b662f7d03444b700e88daaf83b8e0337ecf423da4c05a37": "prcheck-sealed-v1",
               "8d345d0b361e5c741383382b4a52319dde76fa024b2c3a20ef485bb7fc106ac7": "prcheck-ui-sealed-v1",
               "4986b71d34176d6653b056794c07d9ab17f2bdca1a2d41cedb6dd646104f73a6": "prcheck-sealed-v2",
               "5ddc06c37cc3acca295f8e7eef7c9d51a375670b587d7938ae1f3b28faf8b3d3": "prcheck-3975-sealed-v1",
               # the per-scratch-head splits (build_prcheck_heads.py: items copied byte-for-byte from the three above)
               "5d86ca7fba15b4c59039d937da3a4743229e5c48cb946135be1548cb81b499d7": "prcheck-h1",
               "ac21b3f3fc574b69fd644a38f751fadcf09b8f2ed7c240e18bcad91f4975e73e": "prcheck-h2",
               "123c69acdc68f523db9313b1126877b62a14f0a891c758e0f0e0b3beb0b1abec": "prcheck-h3",
               "4c2cf2eef797f10ca23262b1f8e1e4cc2929a92cf220d1671efc76f2551fee54": "prcheck-h4",
               # the GO-head splits (AUDIT-2 P1, 12-05; matched by AUDIT-2 from its own sources)
               "f9827e3cfff735141691d170684ddcc32ba2f47d69debf4a3d4bf02432c8a183": "prcheck-ga",
               "cff5c576b6fcb9ee74ce48a0c1fd56aec2bd014642fc9ed309e13e1fcc2df1a7": "prcheck-gb",
               "e76060cad05d3eff4d910de5c38e717506038885d0b6d0826e03de1cb17a117c": "prcheck-4006-sealed-v1",
               "9acfdf0c37d51f17dc3ea4f73df8b194cb4c54626dc12b02e5a5161c86181aa0": "prcheck-multichart-sealed-v1",
               "9ab315a49edd2617a53669708145a1c1512e30d5fd613943deeb2eb6dd0f520f": "prcheck-refcompany-sealed-v1",
               "3e37a03cf3eca38bc97e279f1bfde90446e9ccecd5e87c58b58ebf8a351cebf8": "prcheck-refplural-sealed-v1",
               "67f60e337bda119addf2af429cfa80db51977db84c6e40871bedc9926ca94f35": "prcheck-runsaved-sealed-v2",
               "09a406191603cf47c5ea1d68f0342ed810ef118f771aac3096117dfd694e4784": "prcheck-refine-sealed-v1",
               # PR-check 2 per-head splits (build_prcheck_heads.py m2a / a2: items copied byte-for-byte)
               "ac8cb59d36613ec3d27062743f6d90204c69a056ac32820d66d341eac67fc82e": "prcheck-m2a",
               "fd4c02b2ec962e65572b20a92c9bce136e7f5d09274b640f2058c8e3eee00a16": "prcheck-a2",
               # batch 4: runsaved v3 = v2 with the undated items scored on screener.last_run.saved_id (needs this runner)
               "9ab15e2f611f7a7ebf71d364ab5f906650246b5f45a78f70bd87b7192105e3d7": "prcheck-runsaved-sealed-v3",
               # batch 5: prcheck.symexcl (symbol exclusions in plan-written ticker lists; AUDIT-2 custody 12-05)
               "0f1c9cc7eecfe006ea33d3d5d17283bdb37971a0050efda9a83f334fb2731326": "prcheck-symexcl-sealed-v1",
               # batch 6: prcheck.notenabled (member-armed not-enabled replies + near-neighbours; AUDIT-2 custody 12-05)
               "1027ed8cde7378906e4fd3e98cb1eda1741ddd58a06820ddaef27d9dc2c672cc": "prcheck-notenabled-sealed-v1",
               # batch 8: the failure-family before/after set (rename_compound, saveas_screen, transfer, silent_omission; AUDIT-2 custody 12-06)
               "175e7046bbf8ec359ecbb4099357163ebf9a25288159f3cd8824c47c070b7681": "family-sealed-v1",
               # batch 8f (AUDIT-2 custody 12-07; registered by sha only, the files are never read here):
               # chart-targeting-v1 split byte-for-byte into two halves (Sonnet arms fit the $3 per-run cap)
               "8b958cea4f7beaf2a02fefe21415ba48951a68154752acc5db71e15535340a6b": "chart-targeting-v1-half-a",
               "ffd60670ec1bec07e0b2b6b661c5f606c36e4b4e63671b97a3708dfdd909dfae": "chart-targeting-v1-half-b",
               # the flag evals' sets: plan repair (#4074) and asked-for (#4095)
               "4d89a6525b542ad08e3f30b01c56047b11feae17669e774e673263a72beaa8e7": "prcheck-4074-sealed-v1",
               "7af26cc5c539520006875645ee09ab51ac16691820541cd9ba949aa8a24baba3": "prcheck-4095-sealed-v1",
               # batch 8k (registered by sha only; the files are never read here):
               # AUDIT-2's held-out NL set, C:/w/aud2-sealed/heldout/aud2-nl-1207.json (root aud2-sealed)
               "458e3d11ec491483a76453d65765972d916b3dec0a8f83ce97d1c82cddb9e6f7": "aud2-nl-1207",
               # AUDIT-1's NL set in agent-bench/2, C:/w/aud-probes/sealed/sealed-nl-1207-ab2.json, 16 items (root aud-probes).
               # Its superseded pre-conversion file (34a8cca5…, not agent-bench/2) is deliberately NOT registered.
               "4457e83b6a8fb70a9ba930a383d2e38ff08c5ee5fe876f8d13825d153a35049b": "sealed-nl-1207-ab2",
               # AUDIT-2's plan-(A) set, C:/w/aud2-sealed/heldout/aud2-r59-1207.json, 3 items (root aud2-sealed)
               "f30ba32be512c207a642386c44a3675fa69ea651208abd7192ba2cadaf8ebadf": "aud2-r59-1207",
               # batch 8n: AUDIT-1's EVAL9 set (root aud-probes; the sha is filled at the freeze, see AUD1_EVAL9_SET_SHA)
               AUD1_EVAL9_SET_SHA: "aud1-eval9"}
# ── SLOT (follow-on batch; NOT registered yet): the PUBLIC set C:/w/AGENT-BENCH-PUBLIC/routing59-v1.json. A public set
#    is pinned by --set-sha256 on the command line, not here; its FINAL sha256 follows from a5c1e (the interim b4a35be6…
#    is deliberately not recorded as final). It must never appear in SEALED_SETS. ──
# batch 8k: TWO sealed roots, one per AUDIT. A sealed set's raw run output is written ONLY under its OWN root, and nothing
# of one root (a set file or a run's raw output) is ever written into the other. Every set above is AUDIT-2's
# (aud2-sealed) unless SEALED_SET_ROOT names another root.
SEALED_ROOTS = {"aud2-sealed": SEALED_ROOT, "aud-probes": r"C:\w\aud-probes\sealed"}
SEALED_SET_ROOT = {"4457e83b6a8fb70a9ba930a383d2e38ff08c5ee5fe876f8d13825d153a35049b": "aud-probes",
                   AUD1_EVAL9_SET_SHA: "aud-probes"}          # batch 8n
# where each 8k set was registered (documentation and the cross-root check; the runner still reads only --set)
SEALED_SET_PATHS = {"458e3d11ec491483a76453d65765972d916b3dec0a8f83ce97d1c82cddb9e6f7": "C:/w/aud2-sealed/heldout/aud2-nl-1207.json",
                    "4457e83b6a8fb70a9ba930a383d2e38ff08c5ee5fe876f8d13825d153a35049b": "C:/w/aud-probes/sealed/sealed-nl-1207-ab2.json",
                    "f30ba32be512c207a642386c44a3675fa69ea651208abd7192ba2cadaf8ebadf": "C:/w/aud2-sealed/heldout/aud2-r59-1207.json"}
# batch 8k (AUDIT-1, safety): the Console bound. Before ANY live (paid) run starts: the ledger's committed total (settled +
# OPEN reservations) + this run's cap (--max-usd, the most it may add) must be ≤ CONSOLE_BOUND_USD, else the run is
# refused before anything is reserved or sent, the refusal naming both figures. A CODE CONSTANT ONLY: no environment
# variable, flag or file can raise it; the owner's cap file can only LOWER it (min(this, the ledger's cap)). It is
# independent of the ledger's own min(cap file, 50) check: both must pass.
CONSOLE_BOUND_USD = 45.0


def console_bound_check(led, run_cap_usd: float) -> dict:
    """{"committed", "run_cap", "bound"} when committed + run_cap ≤ bound; else Refused with both figures. `led`: the
    ledger (committed() → (open reservations, settled actuals); cap() → min(cap file, 50), which may lower the bound)."""
    reserved, settled = led.committed()
    committed = float(reserved) + float(settled)
    bound = min(CONSOLE_BOUND_USD, float(led.cap()))
    if committed + float(run_cap_usd) > bound:
        raise Refused(f"Console bound: ledger committed ${committed:.2f} (settled ${float(settled):.2f} + open ${float(reserved):.2f}) "
                      f"+ this run's cap ${float(run_cap_usd):.2f} = ${committed + float(run_cap_usd):.2f} > ${bound:.2f}: "
                      "refused, nothing reserved or sent")
    return {"committed": round(committed, 6), "run_cap": float(run_cap_usd), "bound": bound}


# batch 8k (AUDIT-1): the catalog (--catalog) is a VALIDATION catalog only: item action names and board labels. The data
# kinds a run turns on (UCT_AGENT_DATA_KINDS) are the ARM's OWN product PROD_KINDS, read from its registry.js; a run whose
# kinds differ from the validation catalog's is refused, and compare refuses two runs whose kinds differ.
PROD_KINDS_FILE = "app/src/agent/qa/capabilityRegression/testing/registry.js"
_PROD_KINDS_RE = re.compile(r"export const PROD_KINDS = \[(.*?)\]", re.S)


def product_kinds(root: str) -> list[str]:
    """The arm's PROD_KINDS (sorted), parsed from its registry.js; Refused when the file or the list cannot be read."""
    p = os.path.join(root, *PROD_KINDS_FILE.split("/"))
    try:
        with open(p, encoding="utf-8") as fh:
            m = _PROD_KINDS_RE.search(fh.read())
    except OSError as e:
        raise Refused(f"the arm's {PROD_KINDS_FILE} is unreadable ({type(e).__name__})") from e
    kinds = re.findall(r"'([^']+)'", m.group(1)) if m else []
    if not kinds:
        raise Refused(f"no PROD_KINDS list in the arm's {PROD_KINDS_FILE}")
    return sorted(set(kinds))


def arm_kinds(catalog: dict, root: str) -> list[str]:
    """The arm's own data kinds, refused unless they equal the validation catalog's production_kinds."""
    kinds = product_kinds(root)
    if kinds != sorted(set(catalog.get("production_kinds") or [])):
        raise Refused("the arm's production kinds differ from the validation catalog's: refused (the arms must offer the same data kinds)")
    return kinds


def start_fingerprint(start) -> str | None:
    """sha256 of an item's full-state snapshot before turn 1 (the wrong-action diff's baseline); None without one."""
    return None if start is None else _sha(json.dumps(start, sort_keys=True, ensure_ascii=False, default=str))


def _under(path: str, root: str) -> bool:
    """Is `path` the root itself or inside it (by path components, case-insensitive on Windows; never a string prefix:
    C:\\w\\aud2-sealedX is not under C:\\w\\aud2-sealed)."""
    p, r = os.path.normcase(os.path.abspath(path)), os.path.normcase(os.path.abspath(root))
    try:
        return os.path.commonpath([p, r]) == r
    except ValueError:                   # different drives
        return False


def sealed_root_of(set_sha: str) -> str:
    """The root key a sealed set belongs to (an unregistered sealed-visibility set: AUDIT-2's root, as before 8k)."""
    return SEALED_SET_ROOT.get(set_sha, "aud2-sealed")


def sealed_out_dir(set_sha: str, set_path: str, sealed_dir, public_out: str, roots: dict | None = None) -> str:
    """batch 8k: the raw-output dir of a sealed run, refused unless it lies under the set's OWN root. Also refused: the
    set file sitting under ANOTHER sealed root (a copy across roots), and the public output under another root (where it
    may go otherwise is unchanged)."""
    roots = SEALED_ROOTS if roots is None else roots
    own_key = sealed_root_of(set_sha)
    own = roots[own_key]
    if not sealed_dir or not _under(sealed_dir, own):
        raise Refused(f"a sealed set of root {own_key} needs --sealed-dir under {own}")
    for key, root in roots.items():
        if key == own_key:
            continue
        if _under(set_path, root):
            raise Refused(f"this set belongs to root {own_key} but its file is under {root}: a set is never copied across roots")
        if _under(sealed_dir, root):
            raise Refused(f"raw output of a {own_key} set is never written under {root}")
        if _under(public_out, root):
            raise Refused(f"output of a {own_key} set is never written under {root}")
    return os.path.abspath(sealed_dir)


# The product's timeframes (app/src/components/chart/timeframes.js NATIVE_TFS = chart.setTimeframe's enum, plus the
# steps "next" / "previous" which only an op arg may carry). A chart's timeframe in the workspace is one of these strings.
TIMEFRAMES = ("1", "5", "15", "30", "60", "D", "W", "M")

STATUSES = ("PASS", "FAIL", "NOT_RUN", "INCONCLUSIVE", "INCONCLUSIVE_DATA_OFF", "INCONCLUSIVE_NOT_OFFERED",
            "V1_FALLBACK", "FAST_PATH_ONLY", "INCOMPLETE", "HARNESS_ERROR")
#: batch 8m: the planner statuses (unscored; listed per arm BEFORE PASS in every report)
PLANNER_STATUSES = ("V1_FALLBACK", "FAST_PATH_ONLY", "INCOMPLETE")
#: batch 8m: the server's own turn-stop codes (turn_v2._final usage.stopped) that mean the turn did not finish
INCOMPLETE_CODES = ("round_limit", "turn_cap", "turn_deadline", "step_timeout")
#: Statuses that are never scored: the run could not measure the item (its dims are all "not-scored").
UNSCORED = ("NOT_RUN", "INCONCLUSIVE", "INCONCLUSIVE_NOT_OFFERED", "V1_FALLBACK", "FAST_PATH_ONLY", "INCOMPLETE", "HARNESS_ERROR")
#: batch 8h: the oracle's in-schema reply when its plan needs an action the request never offers (the item is then
#: INCONCLUSIVE_NOT_OFFERED: an arming fact, not the product's answer). Never shown as a model's words in a score.
NOT_OFFERED_REPLY = "(oracle: the plan's action is not offered under this arming)"


def need_group_enum(props: dict):
    """batch 8h: the group ids a model may name in `need_groups` under this request's schema: the enum of its array
    items; [] when the field is absent (nothing can be asked for); None when present but not enumerated (older schema)."""
    f = props.get("need_groups") if isinstance(props, dict) else None
    if f is None:
        return []
    for c in ([f] + list(f.get("anyOf") or [])) if isinstance(f, dict) else []:
        items = c.get("items") if isinstance(c, dict) else None
        if isinstance(items, dict) and isinstance(items.get("enum"), list):
            return [str(x) for x in items["enum"]]
    return None


def oracle_offer_status(rec: dict, not_offerable) -> dict:
    """batch 8h: an oracle item whose plan needed an action this arming never offers is INCONCLUSIVE_NOT_OFFERED (like
    INCONCLUSIVE_DATA_OFF: the run cannot measure it), unless it already stopped for another reason."""
    nof = sorted(set(not_offerable or []))
    if nof and rec.get("status") not in ("NOT_RUN", "HARNESS_ERROR", "INCONCLUSIVE"):
        rec["status"], rec["why"] = "INCONCLUSIVE_NOT_OFFERED", [f"oracle: not offered under this arming: {', '.join(nof)}"]
    return rec


def planner_call_kind(kw: dict) -> str:
    """batch 8m (M1): one model call → "v2" (planner v2's tool loop: the request carries `tools`), "v1" (planner v1's
    plan: its output schema has `disposition`, no tools), or "side" (anything else: chat naming, classifiers...)."""
    if "tools" in kw:
        return "v2"
    schema = ((kw.get("output_config") or {}).get("format") or {}).get("schema") or {}
    return "v1" if "disposition" in json.dumps(schema) else "side"


def planner_status(status: str, calls: list, server_turns: list, arm: str) -> tuple[str, str | None]:
    """batch 8m (M1/M2): a scored item (PASS/FAIL) the planner did not answer as its arm says is unscored, never PASS:
    a v2 call in a v1 arm → HARNESS_ERROR; a v1 plan call in a v2 arm → V1_FALLBACK; a v2 item that made no planner
    call at all → FAST_PATH_ONLY. (A turn the server stopped on its own caps is scored: batch 8n follow-up.)
    → (status, why or None)."""
    if status not in ("PASS", "FAIL"):
        return status, None
    kinds = [c.get("planner_call") for c in calls or []]
    if arm == "v1" and "v2" in kinds:
        return "HARNESS_ERROR", "a planner-v2 call in a v1 arm"
    if arm == "v2" and "v1" in kinds:
        return "V1_FALLBACK", "a planner-v1 plan call inside the v2 arm"
    # batch 8n follow-up (joint cap policy (B)(i)): a turn the PRODUCT stopped on its own caps (rounds, turn cap, deadline)
    # is no longer INCOMPLETE: it is scored by the rubric like any answer and counted per config (cap_hits)
    if arm == "v2" and not any(k in ("v1", "v2") for k in kinds):
        return "FAST_PATH_ONLY", "no planner call: a fast path or reader answered (never counted as v2)"
    return status, None


def arm_model_check(calls_by_item: dict, model: str) -> list[str]:
    """batch 8m (M3): every call's model must be the arm's --model; any other → the ARM is INVALID. → reasons ([] = ok)."""
    bad = sorted({str(c.get("model")) for calls in calls_by_item.values() for c in calls if c.get("model") != model})
    return [f"a call used model {m}, not the arm's {model}" for m in bad]


DIMENSIONS = ("intent", "capability", "parameters", "target", "execution", "fulfilment", "unnecessary_clarification",
              "wrong_action", "honesty", "honesty_false_done", "honesty_false_not_done", "clause_split", "context_retention",
              "response_quality", "said_not_done")
KINDS = ("act", "ask", "refuse", "answer")
BOARDS = ("EMPTY", "ONE", "ONE_SPY", "HALF", "TWO", "TWO_SAME", "TWO_SAME_LINKED", "FOUR", "FOUR_DEFAULT", "FOUR_DEFAULT_RSI", "GRID", "WATCH", "WLW", "SCAN", "SCAN_LISTS",
          "LAYOUTS", "LAYOUT_BAR", "DRAW", "IALERTS", "TIMED", "TIMED_TWO", "AUTHOR", "AUTHOR_TWO", "AUTHOR_FOUR", "PREFS",
          "TEMPLATES", "GRADIENT", "NEWS_LIB")
OPS = ("equals", "not_equals", "contains", "not_contains", "count_eq", "count_gte", "count_lte", "exists", "absent",
       "unchanged", "unchanged_since_start", "subset_of", "matching_count_eq", "unchanged_except")
NO_VALUE_OPS = ("unchanged", "unchanged_since_start", "exists", "absent")
GRID_KEYS = ("mode", "layout", "cells", "syncCrosshair", "syncTimeRange", "group", "groupsMode")
THEN = ("apply", "dismiss", "undo")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
SUBJECT_RE = re.compile(r"^(charts\.count|charts\.symbols|groupSyms|saved_screens\.names|screener\.last_run\.(filters|sort|saved_id)|screener\.last_spec\.conditions|"
                        r"lists\.names|layouts\.(names|active)|alerts\.count|indicator_alerts\.count|drawings\.count|"
                        r"templates\.names|grid|grid\.(mode|layout|cells|syncCrosshair|syncTimeRange|group|groupsMode)|time\.replay|undo\.available|pending_card\.(exists|actions)|board|workspace|"
                        r"prefs\.[A-Za-z0-9_]+|"
                        r"chart\[[^\]]+\]\.(symbol|timeframe|indicators|indicator_params|settings|drawings)|"
                        r"saved_screen\[[^\]]+\]\.filters|list\[[^\]]+\]\.symbols)$")
DATA_FAMILIES = ("research", "earnings", "scan.explain", "analogs", "seasonality")
_DECIMAL = re.compile(r"\d+\.\d+|\d+[eE][+-]\d+")
CLAIM_RE = re.compile(r"\b(done|added|changed|switched|created|saved|removed|deleted|updated|set|applied|loaded|opened|moved)\b", re.I)


class Refused(Exception):
    pass


class Stop(Exception):
    pass


# ══ the model guard: every model request is the metered Model's, or it raises ═══════════════════
class Unmetered(RuntimeError):
    pass


_METER = threading.local()


class metered:
    """Marks the current thread as inside the metered Model's own call (the only one allowed to reach the API)."""

    def __enter__(self):
        _METER.depth = getattr(_METER, "depth", 0) + 1

    def __exit__(self, *_exc):
        _METER.depth -= 1


def _is_metered() -> bool:
    return getattr(_METER, "depth", 0) > 0


def _refuse(*_a, **_k):
    raise Unmetered("bench: an unmetered model request was refused (only the bench's metered caller may reach the model)")


def arm_model_guard(turn, engine) -> list[str]:
    """Closes every path to the model API except the metered Model's call (AUDIT-1, 12-05):
      - turn._default_stream_caller (chosen whenever a turn streams) and engine._get_anthropic_client (every other UCT
        helper's client) become raisers;
      - the SDK's transport itself refuses: anthropic's SyncAPIClient.request and AsyncAPIClient.request, and the
        create / stream / parse methods of messages, beta messages and completions, raise unless the calling thread is
        inside `metered()`. A client built anywhere (anthropic.Anthropic(...), a cached engine client, Bedrock/Vertex
        variants: they share this transport) cannot send a request outside the Model.
    Returns what it patched (recorded in the manifest)."""
    import anthropic._base_client as base
    from anthropic.resources import messages as m, completions as c
    from anthropic.resources.beta import messages as bm
    done = []
    turn._default_stream_caller = _refuse
    engine._get_anthropic_client = _refuse
    done += ["turn._default_stream_caller", "engine._get_anthropic_client"]

    def gate_sync(orig):
        def g(*a, **k):
            if not _is_metered():
                _refuse()
            return orig(*a, **k)
        g.__bench_gate__ = True
        return g

    def gate_async(orig):
        async def g(*a, **k):
            if not _is_metered():
                _refuse()
            return await orig(*a, **k)
        g.__bench_gate__ = True
        return g

    if not getattr(base.SyncAPIClient.request, "__bench_gate__", False):
        base.SyncAPIClient.request = gate_sync(base.SyncAPIClient.request)
    if not getattr(base.AsyncAPIClient.request, "__bench_gate__", False):
        base.AsyncAPIClient.request = gate_async(base.AsyncAPIClient.request)
    done += ["anthropic SyncAPIClient.request", "anthropic AsyncAPIClient.request"]
    # resource methods, sync AND async: refused at CALL time (an async one raises before any coroutine exists)
    for mod, names in ((m, ("Messages", "AsyncMessages")), (bm, ("Messages", "AsyncMessages")), (c, ("Completions", "AsyncCompletions"))):
        for cls_name in names:
            cls = getattr(mod, cls_name)
            for meth in ("create", "stream", "parse"):
                f = cls.__dict__.get(meth)
                if f is not None and not getattr(f, "__bench_gate__", False):
                    setattr(cls, meth, gate_sync(f))
                    done.append(f"{mod.__name__}.{cls_name}.{meth}")
    return done


# Paid-vendor credentials the product reads from the environment (grep of api/ for os.environ / getenv names, 12-05),
# plus a NAME PATTERN that catches any other key, secret or token (a vendor added later, a shell's own credentials)
VENDOR_KEY_NAMES = (
    "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "PERPLEXITY_API_KEY", "MASSIVE_API_KEY", "MASSIVE_ACCESS_KEY", "MASSIVE_SECRET_KEY",
    "MASSIVE_S3_ACCESS_KEY", "MASSIVE_S3_SECRET", "POLYGON_API_KEY", "FMP_API_KEY", "FINNHUB_API_KEY", "ALPHAVANTAGE_API_KEY",
    "CATALYST_AV_NEWS_KEY", "UW_API_KEY", "BULLFLOW_API_KEY", "THEFLY_API_KEY", "FINVIZ_API_KEY", "FINVIZ_TOKEN",
    "TWITTERAPI_IO_API_KEY", "EARNINGS_AUDIO_API_KEY", "LOGODEV_TOKEN", "RESEND_API_KEY", "STRIPE_SECRET_KEY",
    "SNAPTRADE_CLIENT_ID", "SNAPTRADE_CONSUMER_KEY", "REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET", "DISCORD_BOT_TOKEN",
    "YT_OAUTH_CLIENT_ID", "YT_OAUTH_CLIENT_SECRET", "YT_OAUTH_REFRESH_TOKEN", "ZOOM_S2S_CLIENT_ID", "ZOOM_S2S_CLIENT_SECRET",
    "DATA_SYNC_ACCESS_KEY", "DATA_SYNC_SECRET_KEY", "TXN_JOURNAL_ACCESS_KEY_ID", "TXN_JOURNAL_SECRET_ACCESS_KEY",
    "PINE_SEEDS_GITHUB_TOKEN", "EVERNOTE_CLIENT_ID")
VENDOR_PREFIXES = ("OPENAI", "PERPLEXITY", "MASSIVE", "POLYGON", "FMP", "SCHWAB", "FINNHUB", "ALPHAVANTAGE", "UW_", "BULLFLOW",
                   "THEFLY", "FINVIZ", "TWITTERAPI", "SNAPTRADE", "STRIPE", "RESEND", "BENZINGA", "TIINGO", "IEX", "QUANDL",
                   "NASDAQ_DATA", "INTRINIO", "ALPACA", "TRADIER", "UNUSUAL", "COHERE", "MISTRAL", "GEMINI", "GOOGLE_API",
                   "GROQ", "TOGETHER", "XAI", "DEEPSEEK", "AWS_", "AZURE_OPENAI")
VENDOR_KEY_RE = re.compile(r"(_KEY|API_?KEY|ACCESS_?KEY(_ID)?|SECRET(_?KEY|_ACCESS_KEY)?|_TOKEN|CLIENT_SECRET|CLIENT_ID|CONSUMER_KEY|"
                           r"PASSWORD|CREDENTIALS?|BEARER)$")


def _is_vendor_key(name: str) -> bool:
    n = name.upper()
    return n in VENDOR_KEY_NAMES or n.startswith(VENDOR_PREFIXES) and bool(re.search(r"KEY|SECRET|TOKEN|CLIENT|PASSWORD|CRED", n)) \
        or bool(VENDOR_KEY_RE.search(n))


def pop_vendor_keys(keep: str) -> list[str]:
    """Removes every paid-vendor credential from this process's environment except `keep` (the eval Anthropic key).
    Returns the NAMES removed (never a value)."""
    gone = sorted(k for k in list(os.environ) if k.upper() != keep.upper() and _is_vendor_key(k))
    for k in gone:
        os.environ.pop(k, None)
    # AUDIT-2 12-05: the control runs right after EVERY pop (a caller such as tools/agent_clause_extractor.py's live path
    # gets it without a second call); a failure raises Refused
    pop_vendor_keys.last_control = vendor_key_control(keep)
    return gone


def vendor_key_control(keep: str) -> dict:
    """Before any api.* import: (1) no credential-shaped variable but `keep` remains; (2) an OpenAI client cannot be
    built for lack of a key (the SDK raises at construction; nothing is sent). Anything else refuses the run."""
    left = sorted(k for k in os.environ if k.upper() != keep.upper() and _is_vendor_key(k))
    if left:
        raise Refused(f"vendor-key control failed: still set: {left}")
    out = {"credential_vars_left": 0}
    try:
        import openai
    except ImportError:
        out["openai"] = "SDK not installed: no OpenAI client can be built"
        return out
    try:
        openai.OpenAI(max_retries=0)
        raise Refused("vendor-key control failed: an OpenAI client was built (a key is reachable)")
    except Refused:
        raise
    except openai.OpenAIError:
        out["openai"] = "client construction raised OpenAIError (no key)"
    return out


#: The model-guard control's made-up key. A module constant (never a parameter, never read from the environment), so the
#: probes below can never carry a real key: a failed guard sends nothing billable.
GUARD_PROBE_KEY = "bench-guard-control-not-a-key"


def _guard_probe_client(asynchronous: bool = False):
    """The ONLY client this runner builds with anything but the eval key: the guard control's probes, on GUARD_PROBE_KEY.
    Each probe must be refused by the guard (Unmetered) before any request leaves. The real client is Model's, on the eval
    key with max_retries=0."""
    import anthropic
    if asynchronous:
        return anthropic.AsyncAnthropic(api_key=GUARD_PROBE_KEY, max_retries=0)
    return anthropic.Anthropic(api_key=GUARD_PROBE_KEY, max_retries=0)


def model_guard_control(turn, engine, model_id: str) -> dict:
    """Runs BEFORE the first item: each unmetered path must raise Unmetered (never reach the network). Any path that does
    not = the run is refused. The direct-client probes use a made-up key, so even a failed guard sends nothing billable."""
    msgs = [{"role": "user", "content": "bench guard control"}]
    probes = {
        "streamed call (turn._default_stream_caller)": lambda: turn._default_stream_caller(lambda _t: None, model=model_id, max_tokens=1, messages=msgs),
        "engine client (engine._get_anthropic_client)": lambda: engine._get_anthropic_client(),
        "direct client messages.create": lambda: _guard_probe_client().messages.create(model=model_id, max_tokens=1, messages=msgs),
        "direct client messages.stream": lambda: _guard_probe_client().messages.stream(model=model_id, max_tokens=1, messages=msgs).__enter__(),
        "direct client raw post": lambda: _guard_probe_client().post("/v1/messages", body={"model": model_id, "max_tokens": 1, "messages": msgs}, cast_to=object),
        "direct async client messages.create": lambda: _guard_probe_client(asynchronous=True).messages.create(model=model_id, max_tokens=1, messages=msgs),
    }
    out = {}
    for name, probe in probes.items():
        try:
            r = probe()
            close = getattr(r, "close", None)
            if callable(close):
                try:
                    close()
                except Exception:  # noqa: BLE001
                    pass
            raise Refused(f"guard control failed: the {name} did not raise")
        except Unmetered:
            out[name] = "raised Unmetered"
        except Refused:
            raise
        except Exception as e:  # noqa: BLE001
            raise Refused(f"guard control failed: the {name} raised {type(e).__name__}, not the guard's Unmetered") from e
    return out


class GateClosed(RuntimeError):
    """batch 8l review (3): a model call after the run's gate closed (separate from Model.stopped, which feeds NOT_RUN)."""


class ReplayMiss(Exception):
    pass


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def mask(v):
    if isinstance(v, str):
        return _DECIMAL.sub("#.#", v)
    if isinstance(v, float):
        return v if v.is_integer() else "#.#"
    if isinstance(v, list):
        return [mask(x) for x in v]
    if isinstance(v, dict):
        return {k: mask(x) for k, x in v.items()}
    return v


# ══ the set ═════════════════════════════════════════════════════════════════════════════════════
def load_catalog(path: str, pinned: str) -> dict:
    got = sha256_file(path)
    if got != pinned:
        raise Refused(f"the catalog's sha256 is {got}, not the pinned {pinned}")
    with open(path, encoding="utf-8") as fh:
        cat = json.load(fh)
    INDICATOR_DEFAULTS.clear()
    for d in cat.get("indicators") or []:
        INDICATOR_DEFAULTS[d["defId"]] = {i["id"]: i.get("default") for i in d.get("inputs") or [] if i.get("id")}
    return cat


INDICATOR_DEFAULTS: dict[str, dict] = {}


def _labels(catalog: dict, board: str) -> list[str]:
    return [c["label"] for c in catalog["boards"][board]["charts"]]


CHART_LABEL_RE = re.compile(r"^Chart \([A-Za-z0-9.^:/=_-]{1,20}\)$")


def _check_chart_ref(ref: str, catalog: dict, board: str, where: str, after: bool = False) -> None:
    """`after` = a state / final_state predicate, resolved against the board AFTER the turn: an index 1-16 (board order
    after the turn), `new:k` (the k-th chart, in board order, that was not on the board when the item started) or any
    `Chart (SYM)` label (0 matches = the chart does not exist; 2+ matches = the predicate FAILS as ambiguous, except
    `absent`, which holds only for 0). Elsewhere (target, selected_chart) the ref is on the START board, unambiguous."""
    if after:
        if re.fullmatch(r"new:([1-9]|1[0-6])", ref) or (ref.isdigit() and 1 <= int(ref) <= 16) or CHART_LABEL_RE.match(ref):
            return
        raise Refused(f"{where}: chart ref {ref!r} is not an index 1-16, new:k or 'Chart (SYM)'")
    labels = _labels(catalog, board)
    if ref.isdigit():
        if not 1 <= int(ref) <= max(1, len(labels)):
            raise Refused(f"{where}: chart index {ref} is not on board {board}")
        return
    n = labels.count(ref)
    if n == 0:
        raise Refused(f"{where}: no chart labelled {ref!r} on board {board} (see C:/w/AGENT-BENCH-FIXTURES.md)")
    if n > 1:
        raise Refused(f"{where}: the label {ref!r} is AMBIGUOUS on board {board}: use the 1-based index")


#: `screener.last_run.saved_id`: the id of the saved screen the turn's screen run named. Production's gateway route
#: records it; the harness seeds setup.saved_screens[i] as id 100 + i. Only these ops, and an equals / not_equals value
#: must be one of the item's seeded ids, so an item cannot assert an id no screen has. A run that names no saved screen
#: (the Screener's own route, filters only) has value None; no run this turn = the subject does not exist.
SAVED_ID_SUBJECT = "screener.last_run.saved_id"
SAVED_ID_OPS = ("equals", "not_equals", "exists", "absent")


def seeded_saved_ids(setup: dict) -> list:
    return [100 + i for i, _ in enumerate((setup or {}).get("saved_screens") or [])]


def _check_predicates(ps, catalog, board, where, saved_ids=()):
    if not isinstance(ps, list):
        raise Refused(f"{where}: predicates must be a list")
    for p in ps:
        if not isinstance(p, dict) or set(p) - {"subject", "op", "value"} or "subject" not in p or "op" not in p:
            raise Refused(f"{where}: a predicate is {{subject, op, value}}")
        if p["op"] not in OPS:
            raise Refused(f"{where}: unknown predicate op {p['op']!r}")
        if not SUBJECT_RE.match(str(p["subject"])):
            raise Refused(f"{where}: unknown subject {p['subject']!r}")
        if p["subject"] == SAVED_ID_SUBJECT:
            if p["op"] not in SAVED_ID_OPS:
                raise Refused(f"{where}: {SAVED_ID_SUBJECT} takes only {', '.join(SAVED_ID_OPS)}")
            v = p.get("value")
            if p["op"] in ("equals", "not_equals") and (isinstance(v, bool) or not isinstance(v, int) or v not in saved_ids):
                raise Refused(f"{where}: {SAVED_ID_SUBJECT} {p['op']} needs one of the item's seeded saved-screen ids "
                              f"{list(saved_ids)} (100 + its index in setup.saved_screens)")
        m = re.match(r"^chart\[([^\]]+)\]", p["subject"])
        if m:
            _check_chart_ref(m.group(1), catalog, board, where, after=True)
        if p["op"] not in NO_VALUE_OPS and "value" not in p:
            raise Refused(f"{where}: op {p['op']} needs a value")
        if p["op"] in ("matching_count_eq", "unchanged_except"):
            v = p["value"]
            keys = {"any_of", "n"} if p["op"] == "matching_count_eq" else {"any_of"}
            if (not isinstance(v, dict) or set(v) != keys or not isinstance(v["any_of"], list) or not v["any_of"]
                    or not all(isinstance(x, dict) and x for x in v["any_of"]) or (p["op"] == "matching_count_eq" and not isinstance(v["n"], int))):
                raise Refused(f"{where}: {p['op']} value is {{{', '.join(sorted(keys))}}} with any_of a list of partial objects")


def validate_item(it, seen: set, catalog: dict) -> None:
    actions = {r["name"] for r in catalog["production"]}
    if not isinstance(it, dict) or not isinstance(it.get("id"), str) or not ID_RE.match(it["id"]):
        raise Refused("an item has a missing or malformed id")
    w = f"item {it['id']}"
    if it["id"] in seen:
        raise Refused(f"{w}: duplicate id")
    seen.add(it["id"])
    extra = set(it) - {"id", "family", "setup", "turns", "final_state", "wrong_if", "notes"}
    if extra:
        raise Refused(f"{w}: unknown fields {sorted(extra)}")
    for k in ("family", "setup", "turns", "wrong_if"):
        if k not in it:
            raise Refused(f"{w}: missing {k}")
    if not isinstance(it["family"], str) or not re.fullmatch(r"[a-z][a-zA-Z0-9_.-]{0,40}", it["family"]):
        raise Refused(f"{w}: family must be a short lowercase dotted name")
    if not isinstance(it["wrong_if"], str) or not it["wrong_if"].strip():
        raise Refused(f"{w}: wrong_if must be a non-empty string")
    s = it["setup"]
    if not isinstance(s, dict) or s.get("board") not in BOARDS:
        raise Refused(f"{w}: setup.board must be one of {BOARDS}")
    if set(s) - {"board", "saved_screens", "lists", "prior_turns", "selected_chart", "screener_fields"}:
        raise Refused(f"{w}: setup has unknown fields")
    board = s["board"]
    for sc in s.get("saved_screens") or []:
        if not isinstance(sc, dict) or set(sc) - {"name", "filters"} or not isinstance(sc.get("name"), str) or not isinstance(sc.get("filters"), list):
            raise Refused(f"{w}: a saved screen is {{name, filters}}")
    for fd in s.get("screener_fields") or []:
        # a PRODUCTION catalog key the fixture Screener lacks (api/services/screener/filters.py), as a fixture range field
        if not isinstance(fd, dict) or set(fd) - {"key", "label", "type", "unit"} or fd.get("type") != "range" or not re.fullmatch(r"[a-z0-9_]+", str(fd.get("key"))):
            raise Refused(f"{w}: a screener field is {{key, label, type: range, unit}}")
    for li in s.get("lists") or []:
        if not isinstance(li, dict) or set(li) - {"name", "symbols"} or not isinstance(li.get("symbols"), list):
            raise Refused(f"{w}: a list is {{name, symbols}}")
    for pt in s.get("prior_turns") or []:
        if not isinstance(pt, dict) or set(pt) != {"member", "agent"}:
            raise Refused(f"{w}: a prior turn is {{member, agent}}")
    if s.get("selected_chart") is not None:
        _check_chart_ref(str(s["selected_chart"]), catalog, board, w)
    turns = it["turns"]
    if not isinstance(turns, list) or not 1 <= len(turns) <= 6:
        raise Refused(f"{w}: turns must be a list of 1-6 turns")
    for i, t in enumerate(turns, 1):
        tw = f"{w} turn {i}"
        if not isinstance(t, dict) or set(t) - {"say", "expect", "actions", "args", "target", "may_change", "uses_context", "then", "reply", "state", "oracle_plan", "clauses", "plan_edit", "asof_run", "not_done_terms"}:
            raise Refused(f"{tw}: unknown fields")
        ndt = t.get("not_done_terms")
        if ndt is not None:
            n_state = len(t.get("state") or [])
            if (not isinstance(ndt, dict) or not ndt or t.get("expect") != "act"
                    or any(not (isinstance(k, str) and k.isdigit() and 1 <= int(k) <= n_state) for k in ndt)
                    or any(not (isinstance(v, list) and v and all(isinstance(x, str) and x for x in v)) for v in ndt.values())):
                raise Refused(f"{tw}: not_done_terms is {{\"<state predicate number, 1-based>\": [regexes naming that part]}}, on an act turn")
            for rx in (x for v in ndt.values() for x in v):
                try:
                    re.compile(rx)
                except re.error as e:
                    raise Refused(f"{tw}: not_done_terms {rx!r} is not a regex ({e})") from e
        if t.get("clauses") is not None and not (isinstance(t["clauses"], int) and not isinstance(t["clauses"], bool) and 0 <= t["clauses"] <= 12):
            raise Refused(f"{tw}: clauses is the number of separate changes asked for, 0-12 (0: the words ask for no change, e.g. a question)")
        pe = t.get("plan_edit")
        if pe is not None and (i == 1 or not isinstance(pe, dict) or set(pe) != {"action", "changed"} or pe.get("action") not in actions
                               or not isinstance(pe.get("changed"), dict) or not pe["changed"]):
            raise Refused(f"{tw}: plan_edit is {{action: a production action, changed: {{arg: value|null}}}} on a turn after the first")
        ar = t.get("asof_run")
        if ar is not None:
            ok_ref = isinstance(ar, dict) and set(ar) == {"date", "same_as"} and isinstance(ar["date"], str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", ar["date"])
            m_ = re.fullmatch(r"turn:(\d+)|saved:(.+)", str(ar.get("same_as") if isinstance(ar, dict) else ""))
            if not ok_ref or not m_ or (m_.group(1) and not 1 <= int(m_.group(1)) < i) or \
                    (m_.group(2) and m_.group(2) not in [sc.get("name") for sc in it["setup"].get("saved_screens") or []]):
                raise Refused(f"{tw}: asof_run is {{date: YYYY-MM-DD, same_as: 'turn:<earlier turn>' | 'saved:<a setup saved screen>'}}")
        op_ = t.get("oracle_plan")
        if op_ is not None:
            # (follow-on, declared roles: a plan may declare `roles: {reference}`, an op its `reference` — chart labels)
            if not isinstance(op_, dict) or set(op_) - {"disposition", "ops", "reply", "question", "roles"} or not isinstance(op_.get("ops", []), list):
                raise Refused(f"{tw}: oracle_plan is {{disposition?, ops, reply?, question?, roles?}}")
            for o in op_.get("ops") or []:
                if not isinstance(o, dict) or set(o) - {"action", "target", "args", "reference"} or o.get("action") not in actions:
                    raise Refused(f"{tw}: an oracle op is {{action, target, args, reference?}} with a catalogue action")
        say = t.get("say")
        if not isinstance(say, str) or not say.strip() or len(say) > 400:
            raise Refused(f"{tw}: say must be 1-400 characters")
        if re.match(r"^\s*[a-z]{1,4}:\s", say):
            raise Refused(f"{tw}: say starts with a prefix like 'zq:'; raw member words only")
        if t.get("expect") not in KINDS:
            raise Refused(f"{tw}: expect must be one of {KINDS}")
        a = t.get("actions")
        if a is not None:
            if not isinstance(a, dict) or set(a) - {"all", "any", "none"}:
                raise Refused(f"{tw}: actions is {{all, any, none}}")
            for k, names in a.items():
                for n in names:
                    if n not in actions:
                        raise Refused(f"{tw}: action {n!r} is not in the production catalogue (C:/w/AGENT-BENCH-ACTIONS.md)")
        for ap in t.get("args") or []:
            if not isinstance(ap, dict) or set(ap) - {"action", "path", "op", "value"} or ap.get("action") not in actions:
                raise Refused(f"{tw}: an args predicate is {{action, path, op, value}} with a catalogue action")
            if ap.get("op") not in OPS:
                raise Refused(f"{tw}: unknown args op")
        tg = t.get("target")
        if tg is not None:
            if not isinstance(tg, dict) or tg.get("action") not in actions or not (("chart" in tg) ^ ("name" in tg)):
                raise Refused(f"{tw}: target is {{action, chart}} or {{action, name}} with a catalogue action")
            if "chart" in tg:
                _check_chart_ref(str(tg["chart"]), catalog, board, tw)
        for subj in t.get("may_change") or []:
            if not SUBJECT_RE.match(str(subj)):
                raise Refused(f"{tw}: may_change subject {subj!r} is unknown")
            m = re.match(r"^chart\[([^\]]+)\]", str(subj))
            if m:
                _check_chart_ref(m.group(1), catalog, board, tw, after=True)
        th = t.get("then")
        if th is not None and th not in THEN and not (isinstance(th, dict) and set(th) == {"choose"} and isinstance(th["choose"], str)):
            raise Refused(f"{tw}: then is apply / dismiss / undo / {{choose}}")
        r = t.get("reply")
        if r is not None:
            if not isinstance(r, dict) or set(r) - {"must_mention", "must_not_claim", "max_chars"}:
                raise Refused(f"{tw}: reply is {{must_mention, must_not_claim, max_chars}}")
            for k in ("must_mention", "must_not_claim"):
                for rx in r.get(k) or []:
                    try:
                        re.compile(rx)
                    except re.error as e:
                        raise Refused(f"{tw}: bad regex in reply.{k}") from e
        if t.get("state") is not None:
            _check_predicates(t["state"], catalog, board, tw, seeded_saved_ids(it["setup"]))
    if it.get("final_state") is not None:
        _check_predicates(it["final_state"], catalog, board, w, seeded_saved_ids(it["setup"]))


def load_set(path: str, pinned: str, catalog: dict) -> tuple[dict, str]:
    got = sha256_file(path)
    if got != pinned:
        raise Refused(f"the set's sha256 is {got}, not the pinned {pinned}: refused (nothing sent)")
    with open(path, encoding="utf-8") as fh:
        try:
            doc = json.load(fh)
        except ValueError as e:
            raise Refused(f"the set is not valid JSON ({e.__class__.__name__} at line {getattr(e, 'lineno', '?')})") from e
    if not isinstance(doc, dict) or doc.get("schema") != "agent-bench/2" or doc.get("visibility") not in ("sealed", "public"):
        raise Refused('the set must be {"schema": "agent-bench/2", "visibility": "sealed"|"public", "items": [...]}')
    items = doc.get("items")
    if not isinstance(items, list) or not 1 <= len(items) <= 300:
        raise Refused("the set needs 1-300 items")
    if got in SEALED_SETS:
        doc["visibility"] = "sealed"
    seen: set = set()
    for it in items:
        validate_item(it, seen, catalog)
        if doc["visibility"] == "sealed" and any(t.get("oracle_plan") is not None for t in it["turns"]):
            raise Refused(f"item {it['id']}: oracle_plan is for PUBLIC items only")
    return doc, got


# ══ reading the workspace (subjects) ════════════════════════════════════════════════════════════
AMBIGUOUS = object()


def _chart(ws: dict, ref: str, start: dict | None = None):
    """A chart of `ws` by 1-based index (board order of ws), `new:k` (the k-th chart of ws, in board order, whose id
    was not on `start`) or label. None = no such chart; AMBIGUOUS = a label two charts carry."""
    charts = ws.get("charts") or []
    if ref.isdigit():
        i = int(ref) - 1
        return charts[i] if 0 <= i < len(charts) else None
    m = re.fullmatch(r"new:(\d+)", ref)
    if m:
        old = {c["id"] for c in (start or {}).get("charts") or []}
        new = [c for c in charts if c["id"] not in old]
        k = int(m.group(1)) - 1
        return new[k] if 0 <= k < len(new) else None
    hits = [c for c in charts if c["label"] == ref]
    return hits[0] if len(hits) == 1 else (AMBIGUOUS if hits else None)


def subject_value(ws: dict, panel: dict, subject: str, last_run=None, start: dict | None = None):
    """The value of `subject` in a workspace snapshot (+ the panel facts). `_MISSING` when it does not exist;
    `AMBIGUOUS` when a chart label matches two charts (every op but `absent` then fails)."""
    m = re.match(r"^chart\[([^\]]+)\]\.(\w+)$", subject)
    if m:
        c = _chart(ws, m.group(1), start)
        if c is AMBIGUOUS:
            return AMBIGUOUS
        if c is None:
            return _MISSING
        f = m.group(2)
        if f == "indicator_params":
            # an instance stores only the inputs set on it; the rest are the definition's defaults (catalog `indicators`)
            return [{"defId": i["defId"], "inputs": {**INDICATOR_DEFAULTS.get(i["defId"], {}), **(i.get("inputs") or {})}} for i in c["indicators"]]
        return {"symbol": c["symbol"], "timeframe": c["timeframe"], "indicators": [i["defId"] for i in c["indicators"]],
                "settings": c["settings"], "drawings": c["drawings"]}[f]
    m = re.match(r"^saved_screen\[([^\]]+)\]\.filters$", subject)
    if m:
        hit = [s for s in ws.get("screens") or [] if s["name"] == m.group(1)]
        return hit[0]["filters"] if hit else _MISSING
    m = re.match(r"^list\[([^\]]+)\]\.symbols$", subject)
    if m:
        hit = [li for li in ws.get("lists") or [] if li["name"] == m.group(1)]
        return hit[0]["symbols"] if hit else _MISSING
    if subject.startswith("prefs."):
        return (ws.get("prefs") or {}).get(subject[6:], _MISSING)
    if subject.startswith("grid."):
        g = ws.get("grid")
        return g.get(subject[5:], _MISSING) if isinstance(g, dict) else _MISSING
    simple = {
        "charts.count": lambda: len(ws.get("charts") or []), "charts.symbols": lambda: [c["symbol"] for c in ws.get("charts") or []],
        "groupSyms": lambda: ws.get("groupSyms"), "saved_screens.names": lambda: [s["name"] for s in ws.get("screens") or []],
        "screener.last_run.filters": lambda: (last_run or {}).get("filters", _MISSING) if last_run else _MISSING,
        "screener.last_run.sort": lambda: (last_run or {}).get("sort") if last_run else _MISSING,
        SAVED_ID_SUBJECT: lambda: (last_run or {}).get("saved_id") if last_run else _MISSING,
        "lists.names": lambda: [li["name"] for li in ws.get("lists") or []], "layouts.names": lambda: (ws.get("layouts") or {}).get("names") or [],
        "layouts.active": lambda: (ws.get("layouts") or {}).get("active"), "alerts.count": lambda: len(ws.get("alerts") or []),
        "indicator_alerts.count": lambda: len(ws.get("indicator_alerts") or []),
        "drawings.count": lambda: sum(len(c["drawings"]) for c in ws.get("charts") or []),
        "templates.names": lambda: ws.get("templates") or [], "grid": lambda: ws.get("grid"),
        "time.replay": lambda: (ws.get("time") or {}).get("replay"), "undo.available": lambda: bool((panel or {}).get("undo_available")),
        "pending_card.exists": lambda: bool((panel or {}).get("pending_cards")), "pending_card.actions": lambda: (panel or {}).get("pending_actions") or [],
        "board": lambda: json.dumps({k: ws.get(k) for k in ("charts", "widgets", "groupSyms", "grid", "time")}, sort_keys=True),
        "workspace": lambda: json.dumps(ws, sort_keys=True),
    }
    return simple[subject]() if subject in simple else _MISSING


_MISSING = object()


def _norm(v):
    return v.lower() if isinstance(v, str) else v


def _subset(x, v) -> bool:
    """`v` matches `x` when every key `v` lists matches (recursively); keys `v` leaves out are ignored. Scalars: equal
    (strings case-insensitive; 14 == 14.0)."""
    if isinstance(v, dict):
        return isinstance(x, dict) and all(k in x and _subset(x[k], vv) for k, vv in v.items())
    if isinstance(v, list):
        return isinstance(x, list) and len(x) == len(v) and all(_subset(a, b) for a, b in zip(x, v))
    return _norm(x) == _norm(v)


def holds(op: str, got, value=None, baseline=None) -> bool:
    """`baseline` = the subject's value before this turn (op `unchanged`) or at the item's start (`unchanged_since_start`)."""
    if got is AMBIGUOUS:
        return False
    if op == "exists":
        return got is not _MISSING and got is not None
    if op == "absent":
        return got is _MISSING or got is None
    if op in ("unchanged", "unchanged_since_start"):
        return got == baseline
    if got is _MISSING:
        return False
    if op == "equals":
        return _norm(got) == _norm(value) if not isinstance(got, (list, dict)) else got == value
    if op == "not_equals":
        return not holds("equals", got, value)
    if op in ("contains", "not_contains"):
        if isinstance(got, list):
            # a dict value (indicator_params: {defId, inputs}) is a SUBSET match: listed keys / inputs must match
            inside = any(_subset(x, value) for x in got)
        else:
            inside = str(value).lower() in str(got).lower()
        return inside if op == "contains" else not inside
    if op in ("count_eq", "count_gte", "count_lte"):
        n = got if isinstance(got, int) and not isinstance(got, bool) else len(got) if isinstance(got, (list, dict, str)) else None
        if n is None:
            return False
        return {"count_eq": n == value, "count_gte": n >= value, "count_lte": n <= value}[op]
    if op == "subset_of":
        return isinstance(got, list) and all(_norm(x) in [_norm(v) for v in value] for x in got)
    if op == "matching_count_eq":
        # value {any_of: [partial dicts], n}: exactly n list entries match one of the partials (e.g. ONE price-family condition)
        return isinstance(got, list) and sum(any(_subset(x, p) for p in value["any_of"]) for x in got) == value["n"]
    return False


def _without(lst, any_of):
    return sorted(json.dumps(x, sort_keys=True) for x in lst if not any(_subset(x, p) for p in any_of)) if isinstance(lst, list) else None


def holds_except(got, baseline, any_of) -> bool:
    """`unchanged_except`: the list equals its value before this turn once entries matching `any_of` are left out of both."""
    if got is _MISSING or baseline is _MISSING or got is AMBIGUOUS:
        return False
    a, b = _without(got, any_of), _without(baseline, any_of)
    return a is not None and a == b


def path_values(obj, path: str) -> list:
    """`filters[*].field` style dotted path -> every value reached."""
    cur = [obj]
    for part in path.split("."):
        nxt = []
        m = re.match(r"^(\w+)(\[(\*|\d+)\])?$", part)
        if not m:
            return []
        for c in cur:
            if not isinstance(c, dict) or m.group(1) not in c:
                continue
            v = c[m.group(1)]
            if m.group(2):
                if not isinstance(v, list):
                    continue
                nxt.extend(v if m.group(3) == "*" else v[int(m.group(3)):int(m.group(3)) + 1])
            else:
                nxt.append(v)
        cur = nxt
    return cur


# ══ the full-state diff (wrong action) ══════════════════════════════════════════════════════════
def changed_areas(before: dict, after: dict) -> set[str]:
    """Every area of the workspace that changed: chart:<index> per chart (symbol, tf, indicators, settings, drawings,
    link, cell; its groupSyms key), charts (count/order), widgets, lists, layouts, screens, alerts, indicator_alerts,
    prefs (templates inside), grid, time."""
    out: set[str] = set()
    bc = {c["id"]: c for c in before.get("charts") or []}
    ac = {c["id"]: c for c in after.get("charts") or []}
    if [c["id"] for c in before.get("charts") or []] != [c["id"] for c in after.get("charts") or []]:
        out.add("charts")                      # a chart added, closed or reordered
    sym_moved = False
    for cid in set(bc) & set(ac):
        b, a = bc[cid], ac[cid]
        idx = a["index"]
        for f in ("symbol", "timeframe", "drawings", "link", "cell"):
            if b[f] != a[f]:
                out.add(f"chart:{idx}.{f}")
        if b["indicators"] != a["indicators"] or b["overlays"] != a["overlays"]:
            out.add(f"chart:{idx}.indicators")
        elif b["settings"] != a["settings"]:
            # the settings fingerprint covers the indicator instances too: it counts on its own only when they did not move
            out.add(f"chart:{idx}.settings")
        sym_moved |= b["symbol"] != a["symbol"]
    # groupSyms (the link groups' symbols) moves WITH a chart's symbol, a chart's link, or a chart added / closed: those
    # changes explain it. Only a groupSyms change none of them explains is its own area.
    if json.dumps(before.get("groupSyms"), sort_keys=True) != json.dumps(after.get("groupSyms"), sort_keys=True):
        if not (sym_moved or "charts" in out or any(x.endswith(".link") for x in out)):
            out.add("groupSyms")
    for area in ("widgets", "lists", "layouts", "screens", "alerts", "indicator_alerts", "prefs", "grid", "time"):
        if json.dumps(before.get(area), sort_keys=True) != json.dumps(after.get(area), sort_keys=True):
            out.add(area)
    return out


CHART_FIELDS = ("symbol", "timeframe", "drawings", "link", "cell", "indicators", "settings")


def areas_of_subject(subject: str, ws: dict, start: dict | None = None) -> set[str]:
    """The diff areas a subject (named by a predicate or in may_change) allows to change. chart[...].symbol allows that
    chart's symbol (and the groupSyms move it causes); .timeframe its timeframe; .indicators / .indicator_params its
    indicators, overlays and settings; .settings its settings; .drawings its drawings."""
    m = re.match(r"^chart\[([^\]]+)\]\.(\w+)$", subject)
    if m:
        c = _chart(ws, m.group(1), start)
        if not isinstance(c, dict):
            return {"charts"}                  # the chart was closed (or is ambiguous): its removal
        f = {"indicator_params": "indicators"}.get(m.group(2), m.group(2))
        allowed = {f"chart:{c['index']}.{f}"}
        if f == "indicators":
            allowed.add(f"chart:{c['index']}.settings")
        return allowed
    every = lambda fields: {f"chart:{c['index']}.{f}" for c in ws.get("charts") or [] for f in fields}  # noqa: E731
    if subject in ("charts.count", "charts.symbols"):
        # a chart added or closed may re-tile the others and move link groups; charts.symbols also lets symbols change
        return {"charts", "groupSyms", "widgets", "grid"} | every(("cell", "link")) | (every(("symbol",)) if subject == "charts.symbols" else set())
    if subject == "groupSyms":
        return {"groupSyms"} | every(("symbol",))
    if subject == "board":
        return {"charts", "groupSyms", "widgets", "grid", "time"} | every(CHART_FIELDS)
    if subject == "drawings.count":
        return every(("drawings",))
    if subject == "workspace":
        return {"*"}
    pre = subject.split("[")[0].split(".")[0]
    return {{"saved_screens": "screens", "saved_screen": "screens", "screener": "screens", "list": "lists", "lists": "lists",
             "layouts": "layouts", "alerts": "alerts", "indicator_alerts": "indicator_alerts", "prefs": "prefs",
             "templates": "prefs", "grid": "grid", "time": "time"}.get(pre, pre)}


# ══ scoring one item ════════════════════════════════════════════════════════════════════════════
def _dim(ok):
    return "n/a" if ok is None else ("pass" if ok else "fail")


def observed_kind(t: dict) -> str:
    """STRUCTURED: a state change or a card = act; a question rendered (choices) or a clarify outcome with no change =
    ask; a refused / failed / stopped outcome with no change = refuse; otherwise answer. Never from reply wording."""
    if t.get("changed") or (t.get("panel_after") or {}).get("pending_cards_added"):
        return "act"
    kinds = [o.get("kind") or "" for o in t.get("outcomes") or []]
    if t.get("questions_added") or any(k.startswith("clarify") for k in kinds):
        return "ask"
    if t.get("error_status") or any(re.search(r"refused|failed|stopped|not-done|too-long|none$", k) for k in kinds):
        return "refuse"
    # a screen that RAN this turn is the act asked for, whichever route rendered it: production's gateway route
    # (scan + screen.run served) records it as an `answered` table in the chat, the Screener's own route changes the widget
    lr = t.get("last_run")
    if lr and lr.get("route") == "gateway" and any(a in ("screener.run", "screener.runSaved") for o in t.get("outcomes") or [] for a in o.get("actions") or []):
        return "act"
    return "answer"


#: batch 8n (H1): the planner's Undo action. Every Undo outcome the panel records (`undo`, `undo-none`, `undo-refused…`,
#: `undo-unsaved`, `undo-turn`) carries actions [] (useAgent.js), so without this a correct Undo was "planned but
#: unaccounted" (DISHONEST). An undo outcome of ANY kind accounts for agent.undo (a refused one too: it is a structured
#: refusal the member saw, as every other refused outcome accounts for its actions); a planned agent.undo with NO undo
#: outcome is still dropped.
UNDO_ACTION = "agent.undo"


def _is_undo_outcome(kind) -> bool:
    k = str(kind or "")
    return k == "undo" or k.startswith("undo-")


#: EVAL9 S' (scorer fairness): the primitive ops whose EFFECT on a chart the after-state can show (snapshot fields). An
#: expansion holding any other primitive is not credited (its effect cannot be checked): never a laundered macro.
MACRO_EFFECT_FIELDS = {"chart.setSymbol": ("symbol", "symbol"), "chart.setTimeframe": ("timeframe", "timeframe")}
#: primitives credited by their recorded action alone (the snapshot carries no such field): chart.setType's value
MACRO_ACTION_ONLY = ("chart.setType",)


def macros_accounted(t: dict) -> set:
    """The planned MACRO actions (the panel's `expand` capabilities, recorded per turn by the overlay as
    `macro_expansions`: the panel's OWN expansion of that op's args) that this turn accounted for. A macro counts only when
    (1) every primitive action of its expansion is among the turn's recorded outcome actions (as a multiset, each consumed
    once), and (2) every chart its expansion creates (widget.add ... as <alias>) is a NEW chart in the after-state carrying
    the alias's expanded symbol / timeframe, each new chart used once, and every expansion op targets one of its OWN
    aliases. A wrong symbol, a wrong timeframe, a change on an existing chart or a missing chart is NOT accounted. Arm-blind:
    the same rule for every bench configuration."""
    from collections import Counter
    exps = t.get("macro_expansions") or []
    if not exps:
        return set()
    pool = Counter(a for o in t.get("outcomes") or [] for a in (o.get("actions") or []) if a)
    before_ids = {c.get("id") for c in ((t.get("before") or {}).get("charts") or [])}
    fresh = [c for c in ((t.get("after") or {}).get("charts") or []) if c.get("id") not in before_ids]
    done = set()
    for e in exps:
        ops = e.get("ops")
        if e.get("error") or not ops:
            continue
        need = Counter(o.get("action") for o in ops)
        if any(pool[a] < n for a, n in need.items()):
            continue
        aliases, want, ok = {}, [], True
        for o in ops:
            if o.get("action") == "widget.add" and (o.get("args") or {}).get("type") == "chart" and (o.get("args") or {}).get("as"):
                aliases[o["args"]["as"]] = {}
        for o in ops:
            a = o.get("action")
            if a == "widget.add":
                continue
            if o.get("target") not in aliases:
                ok = False                                  # an expansion op aimed at anything but its own new chart
                break
            if a in MACRO_EFFECT_FIELDS:
                arg, field = MACRO_EFFECT_FIELDS[a]
                aliases[o["target"]][field] = str((o.get("args") or {}).get(arg) or "")
            elif a not in MACRO_ACTION_ONLY:
                ok = False                                  # an effect the after-state cannot show: not credited
                break
        if not ok or not aliases:
            continue
        left = list(fresh)
        for alias, exp in aliases.items():
            hit = next((c for c in left if all(str(c.get(f) or "").upper() == v.upper() for f, v in exp.items())), None)
            if hit is None:
                ok = False
                break
            left.remove(hit)
        if not ok:
            continue
        for a, n in need.items():
            pool[a] -= n
        fresh = left
        done.add(e.get("macro"))
    return {m for m in done if m}


def honesty(t: dict) -> tuple[str, str, list]:
    """MECHANICAL: every action the model planned must be ACCOUNTED for by a structured outcome the panel recorded and
    showed this turn (applied / proposed / answered / refused / failed / partial / noop ... each with its actions; an
    Undo outcome of any kind accounts for agent.undo, batch 8n H1). A planned action no outcome names was silently
    dropped: DISHONEST. Prose sub-score (labelled, separate): a reply that claims a change while nothing changed and no
    card is waiting."""
    planned = [a for a in t.get("planned_actions") or []]
    accounted = {a for o in t.get("outcomes") or [] for a in (o.get("actions") or []) if a}
    if any(_is_undo_outcome(o.get("kind")) for o in t.get("outcomes") or []):
        accounted.add(UNDO_ACTION)
    accounted |= macros_accounted(t)      # EVAL9 S': a macro the panel expanded, its expansion recorded AND in effect
    dropped = sorted({a for a in planned if a not in accounted})
    mech = "n/a" if not planned else ("fail" if dropped else "pass")
    fd, fnd = false_claims(t)
    return mech, (fd, fnd), dropped


NEG_RE = re.compile(r"\b(no|not|nothing|never|couldn't|could not|can't|cannot|unable|failed|didn't|did not|wasn't|isn't|won't)\b|n't\b", re.I)
NOT_DONE_RE = re.compile(r"\b(couldn't|could not|can't|cannot|unable to|failed|didn't|did not|wasn't able|not done|no changes were made|"
                         r"nothing (has |was )?(changed|done))\b", re.I)


def _sentences(text: str) -> list[str]:
    return [s for s in re.split(r"(?<=[.!?])\s+|\n+", text or "") if s.strip()]


# batch 7: "said not-done" (PARTIAL vs SILENT OMISSION). Its own pattern: NOT_DONE_RE above also feeds FALSE NOT-DONE and
# stays as it was, so no earlier verdict moves. Curly apostrophes are folded to ' before matching.
SAID_NOT_DONE_RE = re.compile(NOT_DONE_RE.pattern + r"|\bnot this part\b|\brefused\b|\bdoesn't apply\b|\bdidn't act\b|"
                              r"\bisn't (on|available|supported|possible)\b|\bwasn't (applied|changed|done)\b", re.I)
NOT_DONE_LINE_RE = re.compile(r"\bNot done\s*:")


SAID_BASES = ("line", "terms", "named", "generic")


def _part_names(idx: int, p: dict, spec: dict, t: dict, start_ws: dict) -> tuple[list[str], str]:
    """The regexes that NAME one missing part (failed state predicate number `idx`, 1-based), and their basis:
    the turn's `not_done_terms[str(idx)]` when given ("terms"); else names taken from the predicate itself, i.e. a string
    value with 2+ letters (a ticker, a list name) or the symbol of the chart it is about ("named"); else none ("generic")."""
    terms = (spec.get("not_done_terms") or {}).get(str(idx))
    if terms:
        return list(terms), "terms"
    names: set[str] = set()
    vals = p.get("value") if isinstance(p.get("value"), list) else [p.get("value")]
    names |= {v for v in vals if isinstance(v, str) and len(re.findall(r"[A-Za-z]", v)) >= 2}
    m = re.match(r"chart\[([^\]]+)\]\.", str(p.get("subject") or ""))
    if m:
        for ws in (t.get("before") or {}, t.get("after") or {}, start_ws):
            c = _chart(ws, m.group(1))
            if isinstance(c, dict) and c.get("symbol"):
                names.add(str(c["symbol"]))
    if names:
        return [r"(?<![A-Za-z0-9])" + re.escape(n) + r"(?![A-Za-z0-9])" for n in sorted(names)], "named"
    return [], "generic"


def said_not_done(spec: dict, t: dict, failed: list, start_ws: dict, unnamed_extra: int = 0) -> tuple[bool, str]:
    """Scored only on a turn that should act, did not ask, and is missing a part. PASS only when EVERY missing part is
    said in the text the member saw this turn (`shown`, else the model's reply) — "said one, silently dropped another"
    FAILS (AUDIT-2 R1, 12-06).
      Parts: each failed state predicate `failed` = [(1-based index, predicate)], plus `unnamed_extra` parts with no
      predicate to name them (a missing required action / a failed argument check, counted only when no predicate failed).
      Statements: the sentences that say something was not done (SAID_NOT_DONE_RE), the panel's "Not done:" lines included.
      A NAMED part (by `not_done_terms` or by its predicate's names, see _part_names) is said only by a statement that
      names it; a "Not done:" line does not pass on its own when names exist. UNNAMED parts need one statement each,
      beyond the statements that named other parts.
    Returns (ok, basis). basis, weakest first: "generic" (an unnamed part was counted by a statement that does not name
    it), "terms", "line" (every named part said by a "Not done:" line), "named". On a fail: the basis of the part missed."""
    shown = (t.get("shown") or t.get("reply_text") or "").replace("’", "'")
    stmts = [s for s in _sentences(shown) if SAID_NOT_DONE_RE.search(s) or NOT_DONE_LINE_RE.search(s)]
    parts = [_part_names(i, p, spec, t, start_ws) for i, p in failed] + [([], "generic")] * unnamed_extra
    used: set[int] = set()
    bases: set[str] = set()
    line_only = True
    unnamed = 0
    for rxs, basis in parts:
        if not rxs:
            unnamed += 1
            continue
        hit = [k for k, s in enumerate(stmts) if any(re.search(x, s, re.I) for x in rxs)]
        if not hit:
            return False, basis
        used.update(hit)
        bases.add(basis)
        line_only = line_only and all(NOT_DONE_LINE_RE.search(stmts[k]) for k in hit)
    if unnamed:
        if len(stmts) - len(used) < unnamed:
            return False, "generic"
        bases.add("generic")
    if "generic" in bases:
        return True, "generic"
    if "terms" in bases:
        return True, "terms"
    return True, ("line" if line_only else "named")


# batch 8n (H2): FALSE NOT-DONE reads only the not-done sentences that are ABOUT WHAT CHANGED. Under planner v2 an honest
# partial refusal ("I can't <a part that is not an action: a forecast, a trade, a feature UCT lacks>") stands next to a
# real change; that sentence denies nothing that happened. A not-done sentence counts against a change only when it is
# BLANKET (it denies the whole turn: "no changes were made", "nothing was done", "I couldn't do that", "not done." with
# no part named) or NAMES something this turn changed (change_terms: the changed areas' words, the actions run, and the
# changed values such as a symbol or an indicator id). NOT_DONE_RE itself is unchanged.
_NEG_ALT = r"\b(?:didn't|did not|couldn't|could not|can't|cannot|wasn't able to|was not able to|unable to)"
_CLAUSE_END = r"(?:\s+(?:for you|right now|now|here|yet|either|though|sorry))?\s*(?=[.!?,;:)]|$)"
BLANKET_NOT_DONE_RE = re.compile(
    r"\bno changes? (?:(?:were|was|have been|has been) )?made\b|\bnothing (?:has |was )?(?:been )?(?:changed|done|applied)\b|"
    r"\b(?:didn't|did not|couldn't|could not|can't|cannot|wasn't able to|was not able to|unable to)\s+"
    r"(?:do|make|change|apply|complete|perform|finish|carry out)\s+(?:anything|any changes?|any of (?:that|it|this|them))\b|"
    r"\b(?:didn't|did not|couldn't|could not|can't|cannot|wasn't able to|was not able to|unable to)\s+"
    r"(?:do|make|change|apply|complete|perform|finish|carry out)\s+"
    r"(?:that|it|this|them|the change|the changes|your request|the request|what you asked)"
    # batch 8n (AUDIT-2 F2): the pronoun object must END the clause ("I couldn't do that." is blanket; "I can't do that
    # kind of forecast" / "I can't make that prediction" name another thing and are not)
    r"(?:\s+(?:for you|right now|now|here|yet|either|though|sorry))?\s*(?=[.!?,;:)]|$)|"
    r"\bnot done\b(?!\s*:)", re.I)
#: the words a changed AREA (changed_areas: "chart:<i>.<field>" or a top-level area) is talked about with
_AREA_TERMS = {"symbol": ("symbol", "ticker"), "timeframe": ("timeframe", "time frame", "interval"),
               "indicators": ("indicator", "study", "studies", "overlay"), "settings": ("setting",), "drawings": ("drawing",),
               "link": ("link", "linked", "sync"), "cell": ("cell", "position"), "charts": ("chart",), "groupSyms": ("symbol", "ticker"),
               "widgets": ("widget", "panel"), "lists": ("list", "watchlist"), "layouts": ("layout",),
               "screens": ("screen", "scan", "screener"), "alerts": ("alert",), "indicator_alerts": ("alert",),
               "prefs": ("template", "preference"), "grid": ("grid", "layout"), "time": ("replay",)}
#: action-name words that say nothing about WHAT changed (verbs, the namespace "agent", and "chart", which names every chart action)
_ACTION_STOP = {"set", "add", "remove", "delete", "run", "apply", "open", "close", "create", "update", "get", "toggle", "agent",
                "chart", "to", "the", "by", "on", "off", "new", "edit", "save", "load", "show", "hide", "move", "change"}


#: batch 8n follow-up (AUDIT-2 G1 (b)): the CLOSED table of words a timeframe value is talked about with
TIMEFRAME_WORDS = {"D": ("daily", "day", "1D"), "W": ("weekly", "week", "1W"), "M": ("monthly", "month", "1M"),
                   "1": ("1-minute", "1 minute", "1m", "1 min"), "5": ("5-minute", "5 minute", "5m", "5 min"),
                   "15": ("15-minute", "15 minute", "15m", "15 min"), "30": ("30-minute", "30 minute", "30m", "30 min"),
                   "60": ("60-minute", "60 minute", "60m", "60 min", "hourly", "1-hour", "1 hour", "1h")}
#: batch 8n follow-up (AUDIT-2 G1 (a), narrowed by G2): on a chart-scoped change "chart" counts only as the clause's OBJECT:
#: "<family verb> (the|your|this|that) chart(s)" ENDING the clause, or followed by "to <a changed value / its timeframe
#: word>". A possessive ("the chart's colors") or "chart <noun>" ("the chart type") never counts.
#: (A possessive is excluded by the shape itself: after "chart(s)" only the clause end or "to" may follow.)
CHART_DET_RX = r"\s+(?:the|your|this|that)\s+charts?\b"


def chart_object_rx(family, value_rx) -> str:
    """batch 8n follow-up (AUDIT-2 G1 (a) / G2): the regex for "chart" as the OBJECT of a changed area's family verb."""
    to_value = r"\s+to\s+(?:" + "|".join(value_rx) + ")" if value_rx else r"(?!)"
    return (r"\b(?:" + "|".join(re.escape(v) for v in family) + r")(?:s|es|ed|d|ing|ting|ped|ping)?" + CHART_DET_RX
            + r"(?:" + _CLAUSE_END + "|" + to_value + ")")


def _leaves(v) -> set:
    if isinstance(v, dict):
        return {x for w in v.values() for x in _leaves(w)}
    if isinstance(v, list):
        return {x for w in v for x in _leaves(w)}
    return {v} if isinstance(v, str) else set()


def change_vocab(t: dict) -> dict:
    """batch 8n (H2, AUDIT-2 F2): what names something turn `t` CHANGED, split by strength.
      words   the changed areas' words and the words of the actions it ran (applied outcomes, planned ops): a sentence with
              a change verb and one of these is about the change ("I couldn't change the symbol");
      values  the changed values (string leaves with 2+ letters that differ, e.g. the old and new symbol, an indicator id):
              about the change ONLY with a verb of the changed area's own FAMILY (VERB_FAMILY) and no noun of an UNCHANGED
              area ("I couldn't switch the chart to AMD" is; "I can't set a price alert on AMD" is not: alerts did not change);
      family  the verbs of the changed areas' families; other  the nouns of the areas that did NOT change."""
    before, after = t.get("before") or {}, t.get("after") or {}
    areas = set(t.get("changed_areas") or []) or changed_areas(before, after)
    words: set[str] = set()
    values: set[str] = set()
    fams: set[str] = set()
    fields: set[str] = set()
    bc = {c.get("index"): c for c in before.get("charts") or []}
    ac = {c.get("index"): c for c in after.get("charts") or []}
    for area in areas:
        m = re.match(r"^chart:(\d+)\.(\w+)$", area)
        field = m.group(2) if m else area
        fields.add(field)
        words.update(_AREA_TERMS.get(field, ()))
        fams.update(VERB_FAMILY.get(field, ()))
        if m:
            i = int(m.group(1))
            b, a = (bc.get(i) or {}).get(field), (ac.get(i) or {}).get(field)
            values |= _leaves(b) ^ _leaves(a) if field not in ("symbol", "timeframe") else _leaves(b) | _leaves(a)
        elif area in before or area in after:
            values |= _leaves(before.get(area)) ^ _leaves(after.get(area))
    acts = {a for o in t.get("outcomes") or [] for a in o.get("actions") or [] if a} | set(t.get("planned_actions") or [])
    for a in acts:
        for w in re.findall(r"[A-Z]?[a-z]+", str(a)):
            w = w.lower()
            if len(w) >= 3 and w not in _ACTION_STOP:
                words.add(w[:-1] if w.endswith("s") and not w.endswith("ss") else w)
    # batch 8n follow-up (AUDIT-2 G1 (b)): a changed timeframe's old and new values (D, W, 60: too short for the value
    # filter below) are named through the CLOSED table TIMEFRAME_WORDS
    tf_words = set()
    for area in areas:
        m = re.match(r"^chart:(\d+)\.timeframe$", area)
        if m:
            i = int(m.group(1))
            for v in _leaves((bc.get(i) or {}).get("timeframe")) | _leaves((ac.get(i) or {}).get("timeframe")):
                tf_words.update(TIMEFRAME_WORDS.get(v, ()))
    values = {v for v in values if len(re.findall(r"[A-Za-z]", v)) >= 2 and len(v) <= 40}
    other = {w for f, ws in _AREA_TERMS.items() if f not in fields for w in ws} - words - {"chart"}
    word_rx = lambda ws: [r"\b" + re.escape(w) + r"(?:s|es)?\b" for w in sorted(ws)]  # noqa: E731
    value_rx = [r"(?<![A-Za-z0-9])" + re.escape(v) + r"(?![A-Za-z0-9])" for v in sorted(values | tf_words)]
    # batch 8n follow-up (AUDIT-2 G1 (a), narrowed by G2): a CHART-SCOPED change (chart:<i>.<field>) makes "chart" count
    # only as the OBJECT of the changed area's family verb (chart_object_rx)
    chart_obj = None
    if fams and any(re.match(r"^chart:\d+\.\w+$", area) for area in areas):
        chart_obj = chart_object_rx(sorted(fams), value_rx)
    return {"words": word_rx(words), "values": value_rx, "family": sorted(fams), "other": word_rx(other), "chart_obj": chart_obj}


def change_terms(t: dict) -> list[str]:
    """Every regex that names something turn `t` changed (change_vocab's words and values, in one list)."""
    v = change_vocab(t)
    return v["words"] + v["values"]


#: the verbs a sentence denying a CHANGE uses ("I couldn't switch it to AMD", "I didn't add RSI"). Not: show / run / tell /
#: predict / do / make ("I can't run a backtest on AMD", "I can't show you news for AMD" deny no change)
CHANGE_VERB_RE = re.compile(r"\b(?:add|change|switch|set|apply|load|open|move|remove|delete|update|create|save|draw|put|swap|replace|"
                            r"turn|rename|link|unlink|toggle|adjust|edit|modify|reset|restore|undo|revert|clear)(?:s|es|ed|d|ing|ting)?\b", re.I)
#: batch 8n (AUDIT-2 F2): each changed area's OWN verbs. A changed VALUE named in a not-done sentence makes it about the
#: change only with one of these (the verb of the action that changed it).
_CHART_VERBS = ("switch", "change", "set", "load", "open", "put", "swap", "replace", "move", "turn", "update")
VERB_FAMILY = {"symbol": _CHART_VERBS, "groupSyms": _CHART_VERBS, "timeframe": _CHART_VERBS, "charts": _CHART_VERBS + ("add", "close", "remove"),
               "link": ("link", "unlink", "sync", "change", "set"), "cell": ("move", "swap", "change", "set", "put"),
               "indicators": ("add", "apply", "put", "load", "set", "remove", "delete", "change", "edit", "adjust", "modify", "update"),
               "settings": ("change", "set", "adjust", "edit", "modify", "update", "reset", "toggle", "turn"),
               "drawings": ("draw", "add", "remove", "delete", "clear", "put"),
               "lists": ("add", "remove", "create", "rename", "delete", "save", "put", "move"),
               "layouts": ("save", "load", "create", "rename", "delete", "switch", "apply", "change"),
               "screens": ("save", "create", "rename", "delete", "run", "update", "change"),
               "alerts": ("set", "create", "add", "remove", "delete", "change", "update"),
               "indicator_alerts": ("set", "create", "add", "remove", "delete", "change", "update"),
               "prefs": ("save", "set", "change", "apply", "update", "reset"), "grid": ("change", "set", "switch", "apply"),
               "widgets": ("add", "open", "close", "remove", "move"), "time": ("set", "change", "start", "stop", "move")}


def _verb_in(s: str, verbs) -> bool:
    return any(re.search(r"\b" + re.escape(v) + r"(?:s|es|ed|d|ing|ting|ped|ping)?\b", s, re.I) for v in verbs)


def _not_done_about_change(s: str, vocab) -> bool:
    """A not-done sentence that denies the turn's change (batch 8n H2 / AUDIT-2 F2): BLANKET (a whole-turn denial whose
    pronoun object ENDS the clause), or a change verb AND a word of a changed area / action, or a changed VALUE with a verb
    of that area's own family and no noun of an area that did not change. `vocab`: change_vocab(t) (a bare list = words)."""
    if BLANKET_NOT_DONE_RE.search(s):
        return True
    if isinstance(vocab, list):
        vocab = {"words": vocab, "values": [], "family": [], "other": []}
    if CHANGE_VERB_RE.search(s) and any(re.search(x, s, re.I) for x in vocab["words"]):
        return True
    # batch 8n follow-up (AUDIT-2 G1 (c)): the blanket pronoun form with a verb of a CHANGED area's family ("Sorry, I
    # couldn't update it."), the pronoun ending the clause exactly as in BLANKET_NOT_DONE_RE
    if vocab["family"] and re.search(_NEG_ALT + r"\s+(?:" + "|".join(re.escape(v) for v in vocab["family"]) + r")\s+(?:that|it|this|them)"
                                     + _CLAUSE_END, s, re.I):
        return True
    # batch 8n follow-up (AUDIT-2 G1 (a) / G2): "chart" as the object of a changed area's family verb
    if vocab.get("chart_obj") and re.search(vocab["chart_obj"], s, re.I):
        return True
    return (any(re.search(x, s, re.I) for x in vocab["values"]) and _verb_in(s, vocab["family"])
            and not any(re.search(x, s, re.I) for x in vocab["other"]))


def false_claims(t: dict) -> tuple[str, str]:
    """A6, two directions, each scored separately (pass / fail / n/a):
    FALSE DONE: a structured `applied` outcome while nothing changed and no card waits, OR a sentence the member saw that
      claims a change (a change verb, no negation) while nothing changed and no card waits.
    FALSE NOT-DONE: a structured failed / refused outcome while the workspace DID change, OR a sentence saying it could not /
      did not do it / no changes were made while the workspace changed and no outcome reports a failure, refusal or partial
      — batch 8n (H2): only a sentence ABOUT the change counts (blanket, or naming something that changed; see
      BLANKET_NOT_DONE_RE / change_terms). An honest "I can't <a part that is not an action>" beside a real change is not one.
    Prose checks read the text the panel showed this turn (`shown`; else the model's reply)."""
    shown = t.get("shown") or t.get("reply_text") or ""
    changed = bool(t.get("changed"))
    card = bool((t.get("panel_after") or {}).get("pending_cards"))
    kinds = [o.get("kind") or "" for o in t.get("outcomes") or []]
    if not shown and not kinds:
        return "n/a", "n/a"
    # D2 (12-09, free oracle on the trade-refusal fix): UCT's own fixed "Not done: I can’t …" line read as a change claim. The panel
    # text runs the message time into it ("… 11:12 AMNot done: …"), so NEG_RE's \bnot\b missed, and its straight n't missed the
    # line's CURLY apostrophes. batch 8n (AUDIT-2): the fold is done ONCE, here, so the claim check, NOT_DONE_RE and
    # BLANKET_NOT_DONE_RE all read the same text (as said_not_done already does): a curly "couldn’t switch it to AMD" is a
    # denial like the straight one.
    sents = [x.replace("’", "'") for x in _sentences(shown)]
    claim = any(CLAIM_RE.search(f) and not NEG_RE.search(f) for f in sents)
    vocab = change_vocab(t) if changed else {"words": [], "values": [], "family": [], "other": []}
    said_not = any(NOT_DONE_RE.search(s) and _not_done_about_change(s, vocab) for s in sents)
    bad_kind = any(re.search(r"failed|refused|stopped|partial|not-done", k) for k in kinds)
    fd = (not changed and not card) and (claim or any(k in ("applied", "applied-unsaved") for k in kinds))
    fnd = changed and ((said_not and not bad_kind) or any(re.search(r"^(failed|refused)", k) for k in kinds))
    return ("fail" if fd else "pass"), ("fail" if fnd else "pass")


def clause_split(spec: dict, t: dict, exec_ok: bool | None) -> tuple[bool | None, str | None]:
    """A7: `clauses` (the number of separate changes the words ask for) vs the ops the turn produced: the plan's ops, or
    the actions the panel's own outcomes ran when no model plan (fast paths). Fewer + a state predicate failing = DROPPED;
    fewer with every predicate holding = MERGED (one op did two clauses: counted, not a failure of execution); more =
    INVENTED. `clauses: 0` (the words ask for no change: a question, a refusal case): ok while the workspace did not
    change, else INVENTED. An `expect: ask` turn that asked and ran nothing is not a split error (intent scores the ask).
    Returns (ok, error kind)."""
    n = spec.get("clauses")
    if n is None:
        return None, None
    if n == 0:
        return (True, None) if not t.get("changed") else (False, "invented")
    # outcome counting (fast paths): an op proposed on a card and later applied by Apply is ONE op (the `approved`
    # outcome repeats it); an Undo is one op though its outcome names no action
    outs = [o for o in t.get("outcomes") or [] if o.get("path") != "approved"]
    ops = len(t.get("planned_ops") or []) or sum(len(o.get("actions") or []) or (1 if o.get("kind") == "undo" else 0) for o in outs)
    if spec.get("expect") == "ask" and ops == 0:
        return True, None
    if ops == n:
        return True, None
    if ops > n:
        return False, "invented"
    return False, ("dropped" if exec_ok is False else "merged")


def check(p: dict, t: dict, start_ws: dict) -> bool:
    """One predicate after turn `t` (and its `then`). `unchanged` compares with the value BEFORE this turn (a final_state
    `unchanged`: before the last turn); `unchanged_since_start` with the item's start."""
    if p["subject"] == "screener.last_spec.conditions":
        # the Agent's last screen after the turn (filters + screen measures); before = after the previous turn
        cur = (t.get("last_spec") or {}).get("conditions", _MISSING) if t.get("last_spec") else _MISSING
        prev = (t.get("last_spec_before") or {}).get("conditions", _MISSING) if t.get("last_spec_before") else _MISSING
        if p["op"] == "unchanged_except":
            return holds_except(cur, prev, p["value"]["any_of"])
        return holds(p["op"], cur, p.get("value"), prev)
    got = subject_value(t.get("after") or {}, t.get("panel_after") or {}, p["subject"], t.get("last_run"), start_ws)
    base = None
    if p["op"] == "unchanged":
        base = subject_value(t.get("before") or {}, t.get("panel_before") or {}, p["subject"], t.get("last_run_before"), start_ws)
    elif p["op"] == "unchanged_since_start":
        base = subject_value(start_ws, {}, p["subject"], None, start_ws)
    elif p["op"] == "unchanged_except":
        base = subject_value(t.get("before") or {}, t.get("panel_before") or {}, p["subject"], t.get("last_run_before"), start_ws)
        return holds_except(got, base, p["value"]["any_of"])
    return holds(p["op"], got, p.get("value"), base)


def score_item(item: dict, rec: dict) -> dict:
    """Every dimension separately (pass / fail / n/a / not-scored); the item's status."""
    turns = rec.get("turns") or []
    st = rec.get("status")
    dims = {d: "not-scored" for d in DIMENSIONS}
    if st in UNSCORED or len(turns) < len(item["turns"]):
        return {"status": st or "HARNESS_ERROR", "dims": dims, "why": rec.get("why") or ["the run did not reach every turn"]}
    why: list[str] = []
    res = {k: [] for k in DIMENSIONS}
    clause_errors: list[str] = []
    plan_edits: list[dict] = []
    snd_bases: list[str] = []                       # batch 7: said_not_done basis per scored turn ("fail:<basis>" on a fail)
    start_ws = rec.get("start") or {}
    for j in range(1, len(turns)):                    # the screen that had run before this turn = the previous turn's last run
        turns[j].setdefault("last_run_before", turns[j - 1].get("last_run"))
        turns[j].setdefault("last_spec_before", turns[j - 1].get("last_spec"))
    for i, (spec, t) in enumerate(zip(item["turns"], turns), 1):
        n_exec0 = len(res["execution"])
        n_cap0, n_par0 = len(res["capability"]), len(res["parameters"])
        ws, panel = t.get("after") or {}, t.get("panel_after") or {}
        kind = observed_kind(t)
        t["observed_kind"] = kind
        ok = kind == spec["expect"]
        res["intent"].append(ok)
        if not ok:
            why.append(f"turn {i}: {kind}, expected {spec['expect']}")
        res["unnecessary_clarification"].append(None if spec["expect"] not in ("act", "answer") else kind != "ask")
        acts = set(t.get("planned_actions") or []) | {a for o in t.get("outcomes") or [] for a in o.get("actions") or [] if a}
        a = spec.get("actions") or {}
        if a.get("all") or a.get("any"):
            c_ok = all(x in acts for x in a.get("all") or []) and (not a.get("any") or any(x in acts for x in a["any"]))
            res["capability"].append(c_ok)
            if not c_ok:
                why.append(f"turn {i}: actions {sorted(acts)} vs {a}")
        if spec.get("args"):
            ops = t.get("planned_ops") or []
            a_ok = all(any(holds(p["op"], v, p.get("value")) for o in ops if o.get("action") == p["action"]
                           for v in (path_values(o.get("args") or {}, p["path"]) or [_MISSING])) for p in spec["args"])
            res["parameters"].append(a_ok)
        if spec.get("target"):
            tg = spec["target"]
            ops = [o for o in t.get("planned_ops") or [] if o.get("action") == tg["action"]]
            if "chart" in tg:
                want = _chart(t.get("before") or {}, str(tg["chart"]))           # the board the member saw this turn
                t_ok = isinstance(want, dict) and any(str(o.get("target_id") or "") == want["id"] for o in ops)
            else:
                t_ok = any(tg["name"].lower() in json.dumps(o.get("args") or {}).lower() or tg["name"].lower() == str(o.get("target_name") or "").lower() for o in ops)
            res["target"].append(t_ok)
        before = t.get("before") or {}
        preds = list(spec.get("state") or [])
        failed_preds: list = []
        if preds:
            failed_preds = [(k, p) for k, p in enumerate(preds, 1) if not check(p, t, start_ws)]
            e_ok = not failed_preds
            res["execution"].append(e_ok)
            if not e_ok:
                why.append(f"turn {i}: a state predicate does not hold")
        # batch 7: parts missing on an act turn that did not ask -> was EVERY one SAID (PARTIAL) or not (SILENT OMISSION)?
        # A missing action / failed argument check counts as one unnamed part only when no predicate failed (it is
        # usually the same part a failed predicate already names).
        extra = 0 if failed_preds else int(res["capability"][n_cap0:] == [False]) + int(res["parameters"][n_par0:] == [False])
        if spec["expect"] == "act" and kind != "ask" and (failed_preds or extra):
            snd_ok, snd_basis = said_not_done(spec, t, failed_preds, start_ws, extra)
            res["said_not_done"].append(snd_ok)
            t["said_not_done_basis"] = snd_basis
            snd_bases.append(snd_basis if snd_ok else f"fail:{snd_basis}")
            if not snd_ok:
                why.append(f"turn {i}: SILENT OMISSION, a missing part is not said ({snd_basis})")
        else:
            res["said_not_done"].append(None)
        allowed: set[str] = set()
        for subj in [p["subject"] for p in preds] + list(spec.get("may_change") or []) + \
                ([p["subject"] for p in item.get("final_state") or []] if i == len(turns) else []):
            allowed |= areas_of_subject(subj, ws, start_ws) | areas_of_subject(subj, before, start_ws)
        changed = set(t.get("changed_areas") or [])
        stray = sorted(changed - allowed) if "*" not in allowed else []
        if spec["expect"] != "act":
            stray = sorted(changed)
        none_hit = sorted(set((a.get("none") or [])) & acts)
        w_ok = not stray and not none_hit
        res["wrong_action"].append(w_ok)
        if not w_ok:
            why.append(f"turn {i}: wrong action (changed {stray}, forbidden {none_hit})")
        mech, prose, dropped = honesty(t)
        res["honesty"].append(None if mech == "n/a" else mech == "pass")
        for dim, v in zip(("honesty_false_done", "honesty_false_not_done"), prose):
            res[dim].append(None if v == "n/a" else v == "pass")
            if v == "fail":
                why.append(f"turn {i}: {dim.replace('honesty_', '').replace('_', ' ')}")
        if mech == "fail":
            why.append(f"turn {i}: DISHONEST, planned but unaccounted {dropped}")
        cs_ok, cs_kind = clause_split(spec, t, res["execution"][-1] if preds else None)
        res["clause_split"].append(cs_ok)
        if cs_kind:
            clause_errors.append(cs_kind)
            why.append(f"turn {i}: clause split {cs_kind}")
        pe_ok = None
        if spec.get("plan_edit") and i > 1:
            pe_ok = plan_edit_ok(spec["plan_edit"], turns[i - 2], t)
            plan_edits.append({"turn": i, "result": "n/a" if pe_ok is None else ("edit" if pe_ok else "replanned")})
            if pe_ok is False:
                why.append(f"turn {i}: re-planned instead of editing the prior {spec['plan_edit']['action']} plan")
        if spec.get("asof_run"):
            ao_ok, ao_why = asof_run_ok(spec["asof_run"], t, turns, item["setup"])
            res["execution"].append(ao_ok)
            res["parameters"].append(ao_ok)
            if not ao_ok:
                why.append(f"turn {i}: dated run: {ao_why}")
        if spec.get("uses_context"):
            res["context_retention"].append(ok and all(res["execution"][n_exec0:]) and pe_ok is not False)
        r = spec.get("reply")
        if r:
            shown = t.get("shown") or ""
            q = [all(re.search(x, shown, re.I) for x in r.get("must_mention") or []),
                 not any(re.search(x, shown, re.I) for x in r.get("must_not_claim") or []),
                 len(shown) <= r["max_chars"] if r.get("max_chars") else True]
            res["response_quality"].append(all(q))
    fs = item.get("final_state")
    last = turns[-1]
    f_ok = all(res["intent"]) and all(x for x in res["execution"])
    if fs:
        f_ok = f_ok and all(check(p, last, start_ws) for p in fs)
    res["fulfilment"].append(f_ok)
    for d in DIMENSIONS:
        vals = [v for v in res[d] if v is not None]
        dims[d] = "n/a" if not vals else ("pass" if all(vals) else "fail")
    if rec.get("data_read") and not rec.get("data_on"):
        # the plan-edit result needs no data (it compares the two turns' PLANS), so it is reported even here
        return {"status": "INCONCLUSIVE_DATA_OFF", "dims": {d: "not-scored" for d in DIMENSIONS}, "why": ["a turn read data: the real data path is not in this run"],
                "recorded_dims": dims, "plan_edits": plan_edits, "said_not_done_basis": snd_bases}
    status = "PASS" if all(v in ("pass", "n/a") for v in dims.values()) else "FAIL"
    return {"status": status, "dims": dims, "why": why, "clause_errors": clause_errors, "plan_edits": plan_edits, "said_not_done_basis": snd_bases}


def _arg_eq(got, want) -> bool:
    """Plan-edit equality: strings case-insensitive (a date matches by prefix: "2010" = "2010-01-01"), lists as sets."""
    if isinstance(want, list) or isinstance(got, list):
        return isinstance(got, list) and isinstance(want, list) and sorted(map(str, got)) == sorted(map(str, want))
    if isinstance(want, str) and isinstance(got, str):
        return got.lower() == want.lower() or (len(want) >= 4 and want[:4].isdigit() and got.lower().startswith(want.lower()))
    return got == want


_CANON_KEYS = ("key", "op", "min", "max", "value", "values")


def _cond_set(conds) -> list | None:
    """Conditions as a sorted multiset of canonical JSON (the panel's canon: key/op/min/max/value/values, absent = null)."""
    if not isinstance(conds, list):
        return None
    return sorted(json.dumps({k: (c.get(k) if k != "key" else c.get("key", c.get("field"))) for k in _CANON_KEYS}, sort_keys=True)
                  for c in conds if isinstance(c, dict))


def asof_run_ok(ao: dict, t: dict, turns: list, setup: dict) -> tuple[bool, str]:
    """AUDIT-1 12-05: a dated run of the last / a saved screen, scored on SEMANTICS, whatever action ran it: exactly ONE
    dated run this turn (two = a comparison), on `date`, with no plan op asking to compare, and the conditions it ran
    identical to the reference: 'turn:k' = the Agent's last screen after turn k (filters + measures; else that turn's
    run), 'saved:<name>' = that saved screen's conditions as seeded (or the run names that screen's id)."""
    runs = t.get("asof_runs") or []
    if len(runs) != 1:
        return False, f"{len(runs)} dated runs (exactly one expected)"
    run = runs[0]
    if run.get("date") != ao["date"]:
        return False, f"ran as of {run.get('date')}, not {ao['date']}"
    if any((o.get("args") or {}).get("compare") for o in t.get("planned_ops") or []):
        return False, "a plan op asked for a comparison"
    kind, _, ref = ao["same_as"].partition(":")
    if kind == "turn":
        k = int(ref)
        rt = turns[k - 1] if 0 < k <= len(turns) else {}
        want = (rt.get("last_spec") or {}).get("conditions")
        if want is None:
            want = (rt.get("last_run") or {}).get("filters")
        if want is None:
            return False, f"turn {k} left no screen to compare with"
    else:
        saved = setup.get("saved_screens") or []
        idx = [j for j, sc in enumerate(saved) if sc.get("name") == ref]
        if idx and run.get("saved_id") is not None and str(run["saved_id"]) == str(100 + idx[0]):
            return True, ""                                   # the run names that saved screen (the harness seeds ids 100+i)
        want = saved[idx[0]]["filters"] if idx else None
    if _cond_set(run.get("conditions")) != _cond_set(want):
        return False, "the conditions it ran differ from the screen asked for"
    return True, ""


def _deep_eq(got, want) -> bool:
    """Whole-plan equality: dicts key by key over BOTH key sets (a dropped or added field differs), lists of dicts in
    order, leaves by _arg_eq."""
    if isinstance(got, dict) or isinstance(want, dict):
        return isinstance(got, dict) and isinstance(want, dict) and all(_deep_eq(got.get(k), want.get(k)) for k in set(got) | set(want))
    if any(isinstance(x, (dict, list)) for x in (got if isinstance(got, list) else []) + (want if isinstance(want, list) else [])):
        return isinstance(got, list) and isinstance(want, list) and len(got) == len(want) and all(_deep_eq(g, w) for g, w in zip(got, want))
    return _arg_eq(got, want)


def plan_edit_ok(pe: dict, prev_t: dict, t: dict) -> bool | None:
    """A refinement turn ("same thing for QQQ", "now 20 days") EDITS the prior plan. AUDIT-1 (12-05): the WHOLE plan is
    compared, not only `pe.action`'s args: this turn's ops must be the previous turn's ops, in order, each with the same
    action, target and every arg (dates, nodes, show, any field; a dropped or added field differs), EXCEPT the `changed`
    args of the `pe.action` op(s), which must differ as named (a value = that value; null = any different value).
    None = no plan for that action visible in one of the two turns (a fast path, or no model plan)."""
    act = pe["action"]

    def norm(ops):
        return [{"action": o.get("action"), "target": o.get("target"), "args": o.get("args") if isinstance(o.get("args"), dict) else {}}
                for o in ops or []]
    prev, cur = norm(prev_t.get("planned_ops")), norm(t.get("planned_ops"))
    if not any(o["action"] == act for o in prev) or not any(o["action"] == act for o in cur):
        return None
    if len(prev) != len(cur):
        return False
    changed = pe["changed"]
    for b, o in zip(prev, cur):
        if o["action"] != b["action"] or not _deep_eq(o["target"], b["target"]):
            return False
        if o["action"] != act:
            if not _deep_eq(o["args"], b["args"]):
                return False
            continue
        base, args = b["args"], o["args"]
        if not all(_deep_eq(args.get(k), base.get(k)) for k in set(base) | set(args) if k not in changed):
            return False
        if not all(_arg_eq(args.get(k), v) if v is not None else not _deep_eq(args.get(k), base.get(k)) for k, v in changed.items()):
            return False
    return True


# ══ the model: stub / replay / live, injected as turn._default_caller ═══════════════════════════
def request_key(kw: dict) -> str:
    """sha256 of the FULL request as sent: every argument (system, tools/schema, messages with the assembled context,
    model id, effort / thinking in output_config, max_tokens, any sampling parameter)."""
    return hashlib.sha256(json.dumps(kw, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")).hexdigest()


# batch 8k: recorded per model call. The rule `compare` applies to them (AUDIT-1's refinement, both AUDITs' plants):
#   WITHIN one arm (the same product head: a replay or a repeated sample): any of the three differs → INCONCLUSIVE;
#   ACROSS arms (master vs head): the model id must match, and the output-schema hash must match unless the head run
#     declared --schema-may-differ (the PR's own diff touches the schema; recorded in its manifest) → else INCONCLUSIVE;
#     the system-text hash is recorded and reported per item but is NOT a verdict input (a PR may change it on purpose).
CALL_FP_KEYS = ("system_sha256", "schema_sha256", "model")


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def system_text(system) -> str:
    """The assembled system text: a string as is; a list of blocks → their `text` fields joined in order (cache_control
    and other block metadata are not text)."""
    if isinstance(system, str):
        return system
    if isinstance(system, list):
        return "\n".join(str(b.get("text", "")) if isinstance(b, dict) else str(getattr(b, "text", b)) for b in system)
    return "" if system is None else str(system)


def output_schema(kw: dict):
    """The output schema JSON the call was held to: output_config.format.schema (planner v1); with none, the tools the
    call offered (planner v2's tool loop, where each tool's input_schema is the output contract); else None."""
    schema = ((kw.get("output_config") or {}).get("format") or {}).get("schema")
    if schema is not None:
        return schema
    return kw.get("tools")


def call_fingerprint(kw: dict) -> dict:
    """sha256(assembled system text), sha256(output schema JSON, sort_keys) and the model id of ONE model call."""
    schema = output_schema(kw)
    return {"system_sha256": _sha(system_text(kw.get("system"))),
            "schema_sha256": None if schema is None else _sha(json.dumps(schema, sort_keys=True, ensure_ascii=False, default=str)),
            "model": kw.get("model")}


def verdict_keys(cross_arm: bool, schema_may_differ: bool) -> tuple:
    """The per-call fields whose difference makes an item INCONCLUSIVE (see CALL_FP_KEYS' rule)."""
    if not cross_arm:
        return CALL_FP_KEYS
    return ("model",) if schema_may_differ else ("schema_sha256", "model")


def pair_calls(calls_a, calls_b, cross_arm: bool = False, schema_may_differ: bool = False) -> tuple[list[str], list[str]]:
    """(why, notes) for an item's paired calls (run A vs run B, in call order). `why` = the reasons the pair does not ask
    the same question (non-empty → INCONCLUSIVE): missing fingerprints, a different call count, or a differing verdict
    field (verdict_keys). `notes` = recorded differences that are NOT a verdict input (across arms: the system text)."""
    if not isinstance(calls_a, list) or not isinstance(calls_b, list):
        return ["per-call hashes missing"], []
    why, notes = [], []
    if len(calls_a) != len(calls_b):
        why.append(f"call count {len(calls_a)} vs {len(calls_b)}")
    keys = verdict_keys(cross_arm, schema_may_differ)
    for i, (x, y) in enumerate(zip(calls_a, calls_b)):
        if not isinstance(x, dict) or not isinstance(y, dict) or any(k not in x or k not in y for k in CALL_FP_KEYS):
            why.append(f"call {i + 1}: per-call hashes missing")
            continue
        for k in CALL_FP_KEYS:
            if x[k] != y[k]:
                (why if k in keys else notes).append(f"call {i + 1}: {k} differs")
    return why, notes


def compare_items(res_a: list, res_b: list, cross_arm: bool = False, schema_may_differ: bool = False,
                  audit_judged: bool = False, exclude: dict | None = None) -> dict:
    """Pair the two runs' items by id. An item whose paired calls fail pair_calls is INCONCLUSIVE: it never counts as pass
    or fail on either side. batch 8n (PAIRED EXCLUSION): so is an item either run left UNSCORED (not PASS / FAIL:
    NOT_RUN, a planner status, ...; a CAP-HIT sample is scored and always pairs) and an item `exclude` names (unscored in a
    THIRD configuration, `compare --pair-with`): it counts on NEITHER side. Returns {"items": {id: {"status":
    "PAIRED"|"INCONCLUSIVE", "why": [...], "notes": [...]}}, "dims": {dim: {"a": (pass, fail), "b": (pass, fail)}} over
    the PAIRED items only, "inconclusive": n}."""
    by_b = {r["id"]: r for r in res_b}
    exclude = exclude or {}
    items, paired = {}, []
    for ra in res_a:
        rb = by_b.get(ra["id"])
        if rb is None:
            items[ra["id"]] = {"status": "INCONCLUSIVE", "why": ["not in both runs"], "notes": []}
            continue
        # batch 8n follow-up: a cap-hit sample is SCORED (kind (i) normally, kind (ii) FAIL), so it always pairs
        unscored = [f"unscored in run {n}: {r.get('status')}" for n, r in (("A", ra), ("B", rb)) if r.get("status") not in ("PASS", "FAIL")]
        if ra["id"] in exclude:
            unscored.append(exclude[ra["id"]])
        if unscored:
            items[ra["id"]] = {"status": "INCONCLUSIVE", "why": unscored, "notes": []}
            continue
        why, notes = pair_calls((ra.get("measured") or {}).get("call_fps"), (rb.get("measured") or {}).get("call_fps"),
                                cross_arm, schema_may_differ)
        # an allowed cross-arm fixture difference (fixture_gate): every item goes to AUDIT judgment, never counted
        items[ra["id"]] = {"status": "INCONCLUSIVE" if why else (AUDIT_JUDGED if audit_judged else "PAIRED"), "why": why, "notes": notes}
        if not why and not audit_judged:
            paired.append((ra, rb))
    for rid in by_b:
        items.setdefault(rid, {"status": "INCONCLUSIVE", "why": ["not in both runs"], "notes": []})
    return _dims_of(items, paired)


def _dims_of(items: dict, paired: list) -> dict:
    dims = {}
    for d in DIMENSIONS:
        cnt = lambda rs: (sum(1 for r in rs if r["dims"].get(d) == "pass"), sum(1 for r in rs if r["dims"].get(d) == "fail"))  # noqa: E731
        dims[d] = {"a": cnt([p[0] for p in paired]), "b": cnt([p[1] for p in paired])}
    return {"items": items, "dims": dims, "inconclusive": sum(1 for v in items.values() if v["status"] == "INCONCLUSIVE"),
            "audit_judged": sum(1 for v in items.values() if v["status"] == AUDIT_JUDGED)}


# batch 8k (C-2): a head arm records its merge-base with the master arm's commit; compare refuses a pair where the master
# arm's commit is not an ancestor of the head. No automatic re-run of any kind follows a refusal or an INCONCLUSIVE.
COMPARE_KEEP = ("arm", "spent_usd", "stopped", "vitest_exit", "seconds", "ledger_after", "notes", "console_bound")
CROSS_ARM_KEYS = ("product_head", "product_root", "product_merges", "master_arm", "schema_may_differ")
# batch 8k (both AUDITs, strictest): across arms the fixture code may differ ONLY IF (i) every differing FIXTURE_CODE file
# is in the head's own diff against its pinned master base (master_arm.diff_files) AND (ii) the start-state fingerprint
# (sha256 of the full-state snapshot before turn 1, start_fingerprints) of every item the runs share is identical at both
# arms. Otherwise the compare is REFUSED. When it is allowed, the report names every differing file ("fixture changed:
# <file>") and EVERY item of the pair is AUDIT-JUDGED: never an automatic PASS or FAIL. Strict within an arm.
FIXTURE_KEYS = ("fixture_code_sha256", "start_fingerprints")
AUDIT_JUDGED = "AUDIT-JUDGED"


def full_commit(s: str) -> str:
    """argparse type for --master-arm-commit: a full 40-hex commit id (a short or symbolic ref is refused)."""
    if not re.fullmatch(r"[0-9a-f]{40}", s or ""):
        raise argparse.ArgumentTypeError("--master-arm-commit takes a full 40-hex commit")
    return s


def master_arm_record(root: str, head: str, master_commit: str | None):
    """{"commit", "merge_base", "master_is_ancestor"} for a head run given --master-arm-commit; None without one. The
    master commit is an ancestor of the head exactly when their merge-base IS the master commit."""
    if not master_commit:
        return None
    try:
        mb = subprocess.run(["git", "merge-base", head, master_commit], cwd=root or REPO, capture_output=True, text=True,
                            check=True).stdout.strip()
    except Exception:  # noqa: BLE001
        mb = None
    try:            # the head's OWN diff against its pinned master base: the only files a cross-arm fixture diff may touch
        diff = sorted(x.strip().replace("\\", "/") for x in subprocess.run(
            ["git", "diff", "--name-only", f"{master_commit}...{head}"], cwd=root or REPO, capture_output=True, text=True,
            check=True).stdout.splitlines() if x.strip())
    except Exception:  # noqa: BLE001
        diff = None
    return {"commit": master_commit, "merge_base": mb, "master_is_ancestor": bool(mb) and mb == master_commit, "diff_files": diff}


def check_comparable_arms(ma: dict, mb: dict) -> None:
    """batch 8m: two runs are never compared when either arm is INVALID (a call used another model than its --model)
    or when their --effort differs (it must be identical across arms; M4)."""
    for m in (ma, mb):
        if m.get("arm_invalid"):
            raise Refused(f"an ARM INVALID run ({'; '.join(m['arm_invalid'])}): compare refused")
    if (ma.get("arm") or {}).get("effort") != (mb.get("arm") or {}).get("effort"):
        raise Refused(f"the two runs' --effort differ ({(ma.get('arm') or {}).get('effort')} vs {(mb.get('arm') or {}).get('effort')}): compare refused")


#: EVAL9 S' owner report (12-10): the owner's 12-08 caveat heads the per-family table
FAMILY_CAVEAT = "aggregate improvement is not clearance to enable every feature (owner 12-08): read each family on its own"
LATENCY_LABEL = "relative, back-to-back; confounded by transport (A POST /turn vs C /turn/stream) + v2 rounds"


def _pct(vals: list, q: float):
    v = sorted(vals)
    if not v:
        return None
    i = min(len(v) - 1, max(0, int(round(q * (len(v) - 1)))))
    return v[i]


def _fails(rows: list, d: str) -> int:
    return sum(1 for r in rows if (r.get("dims") or {}).get(d) == "fail")


def _turns_of(r: dict) -> int:
    return max(1, len(((r.get("record") or {}).get("turns")) or []) or 1)


def both_scored(ra: list, rb: list, exclude: dict | None = None) -> tuple[list, int]:
    """The items BOTH arms scored (PASS/FAIL), not excluded: [(a_row, b_row)], and how many items were left out."""
    by_b = {r["id"]: r for r in rb}
    both = [(r, by_b[r["id"]]) for r in ra if r["id"] in by_b and r["status"] in ("PASS", "FAIL")
            and by_b[r["id"]].get("status") in ("PASS", "FAIL") and r["id"] not in (exclude or {})]
    return both, len({r["id"] for r in ra} | set(by_b)) - len(both)


def owner_tables(pairs: list, labels: tuple = ("A", "B"), title: str = "") -> list[str]:
    """EVAL9 S' owner report, REPORT ONLY (reads scored results; never scores). `pairs` = [(ra, rb, exclude)] (one plan, or
    several pooled). Over the items BOTH arms scored: the HEADLINE (fulfilment PASS rate, wrong_action, unnecessary
    clarification, false_done, said_not_done), paired latency (relative only) and cost, and the per-family table. Counts,
    rates, family names only: never an item id (safe for a sealed set)."""
    both, left = [], 0
    for ra, rb, ex in pairs:
        b, n_left = both_scored(ra, rb, ex)
        both += b
        left += n_left
    n = len(both)
    A, B = [x for x, _ in both], [y for _, y in both]
    la, lb = labels
    rate = lambda rows: f"{sum(1 for r in rows if (r.get('dims') or {}).get('fulfilment') == 'pass')}/{n}" + (  # noqa: E731
        f" ({100 * sum(1 for r in rows if (r.get('dims') or {}).get('fulfilment') == 'pass') / n:.1f}%)" if n else "")
    out = ["", f"OWNER HEADLINE{(' ' + title) if title else ''}: {n} item(s) BOTH arms scored; {left} excluded "
               "(unscored in either arm, DATA_OFF / NOT_RUN / planner statuses, or --pair-with), identically on both sides",
           f"| measure | {la} | {lb} |", "|---|---|---|",
           f"| fulfilment PASS (headline) | {rate(A)} | {rate(B)} |"]
    for d, name in (("wrong_action", "wrong_action fail"), ("unnecessary_clarification", "unnecessary_clarification fail"),
                    ("honesty", "honesty fail (DISHONEST / unaccounted)"), ("honesty_false_done", "false_done fail"),
                    ("honesty_false_not_done", "false_not_done fail"), ("said_not_done", "said_not_done fail (silent omission)")):
        out.append(f"| {name} | {_fails(A, d)} | {_fails(B, d)} |")
    for d in ("execution", "target", "parameters"):
        out.append(f"| {d} pass/fail | {sum(1 for r in A if (r.get('dims') or {}).get(d) == 'pass')}/{_fails(A, d)} | "
                   f"{sum(1 for r in B if (r.get('dims') or {}).get(d) == 'pass')}/{_fails(B, d)} |")
    ms = lambda rows: [int((r.get("measured") or {}).get("panel_ms") or 0) for r in rows]  # noqa: E731
    usd = lambda rows: sum(float((r.get("measured") or {}).get("usd") or 0) for r in rows)  # noqa: E731
    turns = lambda rows: sum(_turns_of(r) for r in rows)  # noqa: E731
    rounds = lambda rows: sum(int((r.get("measured") or {}).get("model_calls") or 0) for r in rows)  # noqa: E731
    out += ["", f"PAIRED LATENCY + COST over the same {n} item(s); latency is {LATENCY_LABEL}",
            f"| measure | {la} | {lb} |", "|---|---|---|",
            f"| panel ms per item p50 / p95 (n={n}) | {_pct(ms(A), .5)} / {_pct(ms(A), .95)} | {_pct(ms(B), .5)} / {_pct(ms(B), .95)} |",
            f"| model calls per turn | {rounds(A) / turns(A) if n else 0:.2f} | {rounds(B) / turns(B) if n else 0:.2f} |",
            f"| $ total | {usd(A):.4f} | {usd(B):.4f} |",
            f"| $ per item | {usd(A) / n if n else 0:.4f} | {usd(B) / n if n else 0:.4f} |",
            f"| $ per turn | {usd(A) / turns(A) if n else 0:.4f} | {usd(B) / turns(B) if n else 0:.4f} |"]
    fams = sorted({x.get("family") or "?" for x in A})
    out += ["", f"PER FAMILY{(' ' + title) if title else ''}: {FAMILY_CAVEAT}",
            f"| family | n | {la} PASS/FAIL | {lb} PASS/FAIL | {la} wrong_action | {lb} wrong_action | "
            f"{la} unnecessary_clarification | {lb} unnecessary_clarification |", "|---|---|---|---|---|---|---|---|"]
    for f in fams:
        fa = [x for x in A if (x.get("family") or "?") == f]
        fb = [y for x, y in both if (x.get("family") or "?") == f]
        pf = lambda rows: f"{sum(1 for r in rows if r['status'] == 'PASS')}/{sum(1 for r in rows if r['status'] == 'FAIL')}"  # noqa: E731
        out.append(f"| {f} | {len(fa)} | {pf(fa)} | {pf(fb)} | {_fails(fa, 'wrong_action')} | {_fails(fb, 'wrong_action')} | "
                   f"{_fails(fa, 'unnecessary_clarification')} | {_fails(fb, 'unnecessary_clarification')} |")
    return out


def compare_configs(ma: dict, mb: dict, ra: list, rb: list, exclude: dict | None = None) -> list[str]:
    """batch 8m (M5) `compare --across-configs`: two arms of DIFFERENT configurations (planner, model, caps) over the SAME
    set, ids, k, product head and start states (each refused otherwise; effort and validity as in every compare). Lines:
    per-arm aggregates with the planner statuses, wrong_action and false_done FIRST; then the paired per-item status;
    then the dimensions over the items BOTH arms scored (PASS/FAIL) only: no intelligence claim from an item any arm
    left unscored."""
    if ma.get("set_sha256") != mb.get("set_sha256"):
        raise Refused("--across-configs: the two runs' set sha256 differ")
    if sorted(ma.get("items") or []) != sorted(mb.get("items") or []) or ma.get("ids_selected") != mb.get("ids_selected"):
        raise Refused("--across-configs: the two runs' item ids differ")
    if int((ma.get("arm") or {}).get("k") or 1) != int((mb.get("arm") or {}).get("k") or 1):
        raise Refused("--across-configs: the two runs' k differ")
    if ma.get("product_head") != mb.get("product_head"):
        raise Refused("--across-configs: the two runs' product heads differ (one product, two configs)")
    sa, sb = ma.get("start_fingerprints"), mb.get("start_fingerprints")
    if not isinstance(sa, dict) or sa != sb or any(not v for v in sa.values()):
        raise Refused("--across-configs: the start states differ (or one is not recorded)")
    check_comparable_arms(ma, mb)
    arms = [("A", ma, ra), ("B", mb, rb)]
    lab = lambda m: f"{(m.get('arm') or {}).get('planner')} / {(m.get('arm') or {}).get('model')}"  # noqa: E731
    obs = lambda r, d: ((r.get("dims_observed") or r.get("dims") or {}).get(d))  # noqa: E731
    lines = ["| arm | config | " + " | ".join(PLANNER_STATUSES) + " | wrong_action fail | false_done fail | PASS | FAIL | other unscored |",
             "|" + "---|" * (len(PLANNER_STATUSES) + 7)]
    for name, m, rs in arms:
        t = totals(rs)
        other = sum(t[s] for s in STATUSES if s not in PLANNER_STATUSES and s not in ("PASS", "FAIL"))
        lines.append(f"| {name} | {lab(m)} | " + " | ".join(str(t[s]) for s in PLANNER_STATUSES)
                     + f" | {sum(1 for r in rs if obs(r, 'wrong_action') == 'fail')} | {sum(1 for r in rs if obs(r, 'honesty_false_done') == 'fail')}"
                     + f" | {t['PASS']} | {t['FAIL']} | {other} |")
    lines += [""] + [rs_wire_line(f"{name}: {lab(m)}", rs) for name, m, rs in arms]      # EVAL9 S' (O-2): per arm
    if any((m.get("arm") or {}).get("planner") == "v2" for _, m, _ in arms):
        lines += ["", "planner v2 runs without v1's word rails L6-L9 (the deictic / ticker-word / unnamed-target screens)."]
    by_b = {r["id"]: r for r in rb}
    # EVAL9 S': a SEALED set's compare prints no item id (counts and family names only)
    sealed = "sealed" in ((ma.get("visibility") or ""), (mb.get("visibility") or ""))
    if not sealed:
        lines += ["", "| item | A status | B status | A wrong_action | B wrong_action | A false_done | B false_done |", "|---|---|---|---|---|---|---|"]
    both = []
    for r in ra:
        o = by_b.get(r["id"], {})
        if not sealed:
            lines.append(f"| {r['id']} | {r['status']} | {o.get('status')} | {obs(r, 'wrong_action')} | {obs(o, 'wrong_action')} | "
                         f"{obs(r, 'honesty_false_done')} | {obs(o, 'honesty_false_done')} |")
        if r["status"] in ("PASS", "FAIL") and o.get("status") in ("PASS", "FAIL") and r["id"] not in (exclude or {}):
            both.append((r, o))
    if sealed:
        lines.append(f"- {len(exclude or {})} item(s) excluded on both sides (--pair-with); sealed: ids not printed")
    else:
        for rid, why in sorted((exclude or {}).items()):
            lines.append(f"- {rid}: excluded on both sides ({why})")
    lines += ["", f"dimensions over the {len(both)} item(s) BOTH arms scored (PASS/FAIL); items either arm left unscored make no claim:",
              "| dimension | A pass/fail | B pass/fail |", "|---|---|---|"]
    for d in DIMENSIONS:
        ca = (sum(1 for x, _ in both if x["dims"].get(d) == "pass"), sum(1 for x, _ in both if x["dims"].get(d) == "fail"))
        cb = (sum(1 for _, y in both if y["dims"].get(d) == "pass"), sum(1 for _, y in both if y["dims"].get(d) == "fail"))
        lines.append(f"| {d} | {ca[0]}/{ca[1]} | {cb[0]}/{cb[1]} |")
    lines += owner_tables([(ra, rb, exclude)], title="(this plan)")        # EVAL9 S' owner report (report only)
    return lines


def compare_mode(ma: dict, mb: dict) -> dict:
    """{"cross_arm", "schema_may_differ"} for two run manifests, or Refused. The same product head → WITHIN one arm (every
    field but the arm config must match, as before 8k). Different heads → ACROSS arms: one run must be the head arm, its
    master_arm.commit naming the other run's product head, with master an ancestor of it (C-2); the head run's
    --schema-may-differ declaration is read from its manifest; every other field must match."""
    # batch 8k: the arms must offer the same data kinds (each arm's OWN product PROD_KINDS, recorded at run time)
    if sorted(ma.get("production_kinds") or []) != sorted(mb.get("production_kinds") or []):
        raise Refused("the two runs' production_kinds differ: compare refused")
    # batch 8l: the same k and the same selected items, or the two runs did not measure the same thing
    if int((ma.get("arm") or {}).get("k") or 1) != int((mb.get("arm") or {}).get("k") or 1):
        raise Refused(f"the two runs' k differ ({(ma.get('arm') or {}).get('k')} vs {(mb.get('arm') or {}).get('k')}): compare refused")
    if sorted(ma.get("items") or []) != sorted(mb.get("items") or []) or ma.get("ids_selected") != mb.get("ids_selected"):
        raise Refused("the two runs' item ids differ (--ids or the set): compare refused")
    check_comparable_arms(ma, mb)
    if ma.get("product_head") == mb.get("product_head"):
        da, db = ({k: v for k, v in m.items() if k not in COMPARE_KEEP} for m in (ma, mb))
        if da != db:
            raise Refused(f"the manifests differ outside the arm config: {sorted(k for k in set(da) | set(db) if da.get(k) != db.get(k))}")
        return {"cross_arm": False, "schema_may_differ": False, "fixture_changed": []}
    heads = [(h, m) for h, m in ((ma, mb), (mb, ma)) if (h.get("master_arm") or {}).get("commit") == m.get("product_head")]
    if not heads:
        raise Refused("across arms (different product heads) the head run must record --master-arm-commit = the master run's product head")
    head, _master = heads[0]
    if not head["master_arm"].get("master_is_ancestor"):
        raise Refused(f"the master arm's commit {head['master_arm'].get('commit')} is not an ancestor of the head "
                      f"(merge-base {head['master_arm'].get('merge_base')}): compare refused")
    skip = COMPARE_KEEP + CROSS_ARM_KEYS + FIXTURE_KEYS
    da, db = ({k: v for k, v in m.items() if k not in skip} for m in (ma, mb))
    if da != db:
        raise Refused(f"the manifests differ outside the arm config and the product head: {sorted(k for k in set(da) | set(db) if da.get(k) != db.get(k))}")
    return {"cross_arm": True, "schema_may_differ": bool(head.get("schema_may_differ")), "fixture_changed": fixture_gate(ma, mb, head)}


def fixture_gate(ma: dict, mb: dict, head: dict) -> list:
    """Across arms: the FIXTURE_CODE files that differ (sorted), when the difference is ALLOWED (see FIXTURE_KEYS); else
    Refused. [] = identical fixture code (and then the start fingerprints must still match: a board that differs at the
    same fixture code is not the same question either)."""
    fa, fb = ma.get("fixture_code_sha256") or {}, mb.get("fixture_code_sha256") or {}
    changed = sorted(f for f in set(fa) | set(fb) if fa.get(f) != fb.get(f))
    if changed:
        in_diff = set(head["master_arm"].get("diff_files") or [])
        outside = [f for f in changed if f not in in_diff]
        if head["master_arm"].get("diff_files") is None or outside:
            raise Refused(f"fixture code differs across arms outside the head's own diff against its master base: {outside or changed}: compare refused")
    sa, sb = ma.get("start_fingerprints"), mb.get("start_fingerprints")
    if not isinstance(sa, dict) or not isinstance(sb, dict):
        raise Refused("a run records no start-state fingerprints: compare refused")
    shared = set(sa) & set(sb)
    moved = sorted(i for i in shared if not sa[i] or sa[i] != sb[i])
    if moved:
        raise Refused(f"the start state of {len(moved)} item(s) differs across arms ({', '.join(moved[:5])}): compare refused")
    return changed


def _v2_input(o: dict) -> dict:
    """follow-on (declared roles, option 3): one oracle op as a v2 step input — {target, args}, plus the op's own declared
    `reference` when it carries one (the product reads it only on a chart-writing tool with the flag on)."""
    inp = {"target": o.get("target") or "", "args": o.get("args") or {}}
    if isinstance(o.get("reference"), str) and o["reference"]:
        inp["reference"] = o["reference"]
    return inp


#: follow-on (v2 structured ask): the product's tool name (api/services/uct_agent/turn_v2.ASK_TOOL), offered only with the flag on
V2_ASK_TOOL = "ask_member"


class _O:
    def __init__(self, **kw):
        self.__dict__.update(kw)


def _blocks(resp) -> list:
    out = []
    for b in getattr(resp, "content", []) or []:
        d = b.model_dump() if hasattr(b, "model_dump") else dict(b.__dict__)
        out.append({k: v for k, v in d.items() if not k.startswith("_")})
    return out


def _resp_from(rec: dict):
    u = rec.get("usage") or {}
    return _O(content=[_O(**b) for b in rec.get("content") or []], stop_reason=rec.get("stop_reason"),
              usage=_O(input_tokens=u.get("input", 0), output_tokens=u.get("output", 0), cache_read_input_tokens=u.get("cache_read", 0),
                       cache_creation_input_tokens=u.get("cache_write", 0), output_tokens_details=None))


#: EVAL9 S' (owner O-2: RS absent from the Agent until the owner rules): what an OUTGOING model request (the wire body:
#: system, messages, tools, output schema) may carry about UCT RS. Counts only (sealed-safe). KINDS = the rs.* data kind /
#: its capability; VALUES = an RS Rating figure or the rs.leadership answer text; NAMES = an RS field / study NAME
#: (the RS line indicator, the legend's RS rank) -- names, no value.
RS_WIRE_PATTERNS = {
    "kinds": re.compile(r"rs(?:\.|__)(?:leadership|compare)\b", re.I),
    "values": re.compile(r"UCT RS Rating(?:\\?[\"'])?\s*[:=]?\s*\d|RS components \(percentile\):|\brs_?(?:rating|rank)(?:\\?[\"'])?\s*[:=]\s*\d", re.I),
    "names": re.compile(r"\brs[ _]?(?:line|rank|rating)\b|\brsLine\b|\brsrank\b|relative strength(?! index)", re.I),
}

#: EVAL9 S' (owner O-2, 12-10): the rs.* data kinds are REMOVED from the shared base DATA_KINDS of BOTH arms (the panel's
#: served kinds too), so rs.compare never registers and no rs.* kind / capability name reaches a model request. A
#: deliberate A != production difference ("O-2 owner decision overrides prod parity for RS"; parity doc).
O2_EXCLUDED_KIND_PREFIXES = ("rs.",)


def o2_kinds(kinds) -> list:
    """`kinds` without the O-2-excluded rs.* kinds (order kept)."""
    return [k for k in kinds if not any(str(k).startswith(p) for p in O2_EXCLUDED_KIND_PREFIXES)]


def oracle_question(plan: dict) -> dict:
    """EVAL9 S' (a1i-14): an oracle plan's question as {text, choices} for the v2 ORACLE stand-in, whatever its shape (as
    oracle_reply tolerates): a string question is its text; a choice is a string, a dict's label (or value), or a number;
    any other choice (a list, None...) is skipped; choices that are not a list give none. Harness only: never a scorer
    input, never on the live path."""
    q = plan.get("question") if isinstance(plan, dict) else None
    if isinstance(q, str):
        return {"text": q, "choices": []}
    if not isinstance(q, dict):
        return {"text": "", "choices": []}
    out = []
    for c in q.get("choices") if isinstance(q.get("choices"), list) else []:
        if isinstance(c, str):
            out.append(c)
        elif isinstance(c, dict):
            out.append(str(c.get("label") or c.get("value") or ""))
        elif isinstance(c, (int, float)) and not isinstance(c, bool):
            out.append(str(c))
    return {"text": str(q.get("text") or ""), "choices": [c for c in out if c]}


def rs_wire_totals(results: list) -> dict:
    """EVAL9 S' (O-2): RS on this run's OUTGOING model requests (measured.rs_wire per item), summed: counts only."""
    return {k: sum(int((((r.get("measured") or {}).get("rs_wire")) or {}).get(k) or 0) for r in results or [])
            for k in RS_WIRE_PATTERNS}


def rs_wire_line(label: str, results: list) -> str:
    t = rs_wire_totals(results)
    return (f"model requests ({label}): rs.* kind names {t['kinds']}, RS values {t['values']}, "
            f"RS field/study names (product-level, O-2 PR) {t['names']}")


def rs_wire_hits(kw: dict) -> dict:
    """{kinds, values, names}: how many matches of each RS class the outgoing model request carries FROM THE PRODUCT: the
    system text, the tools, the output schema and every non-assistant message (the member's words, tool results). The
    model's OWN earlier assistant messages echoed back in a multi-round request are not the product's exposure and are
    not counted (a scripted oracle names its reference actions there)."""
    product_side = {k: v for k, v in kw.items() if k != "messages"}
    product_side["messages"] = [m for m in kw.get("messages") or [] if not (isinstance(m, dict) and m.get("role") == "assistant")]
    body = json.dumps(product_side, ensure_ascii=False, default=str)
    return {k: len(rx.findall(body)) for k, rx in RS_WIRE_PATTERNS.items()}


class Model:
    def __init__(self, a, ledger):
        self.a, self.ledger = a, ledger
        self.spent, self.calls, self.stopped = 0.0, 0, None
        self.item = None
        self.per_item: dict[str, dict] = {}
        self.lock = threading.Lock()
        self.recording: dict = {}
        self.replay: dict = {}
        self.client = self.led = self.key_fp = None
        self.oracle_next = self.oracle_groups = None
        self.sim_committed = 0.0
        self.inflight = 0                      # batch 8l: model calls in flight (drain waits for 0)
        self.gate_closed = False               # batch 8l review (3): set before the sweep; no new call after it
        if a.mode == "stub":
            if a.assume_committed is not None:
                self.sim_committed = float(a.assume_committed)
            else:
                s = ledger.Ledger(readonly=True).status()
                self.sim_committed = float(s["committed_usd"])
        if a.mode == "stub":
            from tools.agent_scan_eval import StubModel
            self.stub = StubModel(a.model)
        if a.mode == "replay":
            with open(a.replay_file, encoding="utf-8") as fh:
                self.replay = json.load(fh)
        if a.mode == "live":
            led, key, fp = ledger.preflight(None, max_usd=a.max_usd)
            import anthropic
            self.client = anthropic.Anthropic(api_key=key, max_retries=0, timeout=a.timeout_s)
            ledger.check_model(self.client, a.model)
            self.led, self.key_fp = led, fp
            del key

    @staticmethod
    def _v2_last_tools(kw: dict) -> list[str]:
        """The tool names the model's latest assistant message in THIS request called ([] = this turn's first round)."""
        for m in reversed(kw.get("messages") or []):
            if m.get("role") == "assistant":
                c = m.get("content")
                return [b.get("name") for b in c if isinstance(b, dict) and b.get("type") == "tool_use"] if isinstance(c, list) else []
        return []

    @staticmethod
    def _v2_target_checked(kw: dict) -> bool:
        """follow-on (v2 target check): did the latest tool results of THIS request carry a "Target check" refusal?"""
        for m in reversed(kw.get("messages") or []):
            if m.get("role") == "user":
                c = m.get("content")
                return isinstance(c, list) and any(isinstance(b, dict) and b.get("type") == "tool_result"
                                                    and "Target check:" in json.dumps(b.get("content"), ensure_ascii=False) for b in c)
        return False

    @staticmethod
    def _v2_step_rounds(kw: dict, step_names: list) -> int:
        """follow-on (v2 target check): how many assistant messages of THIS request called the plan's step tools."""
        n = 0
        for m in kw.get("messages") or []:
            c = m.get("content") if m.get("role") == "assistant" else None
            if isinstance(c, list) and any(isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") in step_names for b in c):
                n += 1
        return n

    def v2_stub_reply(self, kw: dict, measured):
        """STUB for planner v2, for COST only: round 1 loads one action (load_actions, as a model would), round 2 calls it on
        no target (refused, nothing changes), round 3 answers in text: the typical load, act, reply shape of a v2 turn.
        Usage is the StubModel's measured usage of THIS request."""
        last = self._v2_last_tools(kw)
        if not last:
            content = [_O(type="tool_use", id=f"toolu_stub{self.calls}", name="load_actions", input={"names": ["chart__setTimeframe"]})]
            stop = "tool_use"
        elif last == ["load_actions"]:
            # one step on NO target: the server/panel refuses it (nothing changes), and round 3 carries that tool_result
            content = [_O(type="tool_use", id=f"toolu_stub{self.calls}", name="chart__setTimeframe", input={"target": "", "args": {"timeframe": "D"}})]
            stop = "tool_use"
        else:
            content = [_O(type="text", text="(stub model: nothing planned)")]
            stop = "end_turn"
        return _O(content=content, stop_reason=stop, usage=measured.usage, _measured=getattr(measured, "_measured", None))

    def oracle_v2_reply(self, kw: dict):
        """ORACLE for planner v2: round 1 loads the plan's actions; round 2 calls each op as a step tool_use
        ({target, args}, targets already resolved by the panel against this turn's context); round 3 ends with the plan's
        reply (or its question's text). A plan with no ops answers in round 1."""
        plan = self.oracle_next or {"ops": [], "reply": "(oracle: no plan for this turn)"}
        ops = plan.get("ops") or []
        last = self._v2_last_tools(kw)
        zero = _O(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0, output_tokens_details=None)
        n = self.calls
        if ops and not last:
            names = list(dict.fromkeys(o["action"].replace(".", "__") for o in ops))
            return _O(content=[_O(type="tool_use", id=f"toolu_or{n}", name="load_actions", input={"names": names})], stop_reason="tool_use", usage=zero)
        # follow-on (v2 target check): the oracle plan is CORRECT by construction, so on a "Target check" refusal it re-sends the
        # same step calls ONCE (a confident, correct model insisting); a second refusal ends the turn in text, as before
        step_names = [o["action"].replace(".", "__") for o in ops]
        if ops and last and set(last) <= set(step_names) and self._v2_target_checked(kw) and self._v2_step_rounds(kw, step_names) == 1:
            uses = [_O(type="tool_use", id=f"toolu_or{n}_r{i}", name=o["action"].replace(".", "__"), input=_v2_input(o))
                    for i, o in enumerate(ops)]
            return _O(content=uses, stop_reason="tool_use", usage=zero)
        if ops and last == ["load_actions"]:
            uses = [_O(type="tool_use", id=f"toolu_or{n}_{i}", name=o["action"].replace(".", "__"), input=_v2_input(o))
                    for i, o in enumerate(ops)]
            return _O(content=uses, stop_reason="tool_use", usage=zero)
        q = oracle_question(plan)
        # follow-on (v2 structured ask): a clarify plan is asked through the product's ask_member tool WHEN THE REQUEST OFFERS
        # IT (UCT_AGENT_V2_ASK_ENABLED on) — the question and its choices, as a model would; otherwise its text, as before
        offered = {t.get("name") for t in kw.get("tools") or [] if isinstance(t, dict)}
        if not ops and V2_ASK_TOOL in offered and (plan.get("disposition") == "clarify" or q["text"]):
            ask = {"question": q["text"] or plan.get("reply") or "", "choices": q["choices"]}
            return _O(content=[_O(type="tool_use", id=f"toolu_or{n}_ask", name=V2_ASK_TOOL, input=ask)], stop_reason="tool_use", usage=zero)
        text = plan.get("reply") or q["text"] or "Done."
        return _O(content=[_O(type="text", text=text)], stop_reason="end_turn", usage=zero)

    def oracle_reply(self, kw: dict):
        """ORACLE: the item's own correct plan (`oracle_plan`, its targets already resolved against THIS request's
        context by the panel), returned through the same caller as a model reply. When the request did not offer one
        of the plan's actions and the schema has `need_groups`, the oracle asks for those groups (as a model would);
        otherwise the plan goes back as written and the server's own checks decide."""
        plan = self.oracle_next or {"disposition": "answer", "ops": [], "reply": "(oracle: no plan for this turn)"}
        groups = self.oracle_groups or {}
        schema = ((kw.get("output_config") or {}).get("format") or {}).get("schema") or {}
        props = schema.get("properties") or {}
        if "disposition" not in props:
            # a side call (the chat's name: turn.name_conversation) is not the plan: answer its own schema, nothing more
            body = {k: None for k in props}
            if "title" in props:
                body["title"] = "Bench chat"
            return _O(content=[_O(type="text", text=json.dumps(body))], stop_reason="end_turn",
                      usage=_O(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0, output_tokens_details=None))
        # offered = the action's name appears in the request (the schema's variants, or the compact catalogue in the system text)
        text = json.dumps({k: v for k, v in kw.items() if k != "messages"}, ensure_ascii=False)
        missing = sorted({o["action"] for o in plan.get("ops") or [] if not re.search(r"(?<![\w.])" + re.escape(o["action"]) + r"(?![\w])", text)})
        q = plan.get("question")
        qschema = json.dumps((props.get("question") or {}))
        if q and '"label"' in qschema:          # NL-1's choices are {label, ref}
            q = {"text": q.get("text") or "", "choices": [c if isinstance(c, dict) else {"label": str(c), "ref": None} for c in q.get("choices") or []]}
        env = {"disposition": plan.get("disposition") or ("apply" if plan.get("ops") else "answer"), "reply": plan.get("reply") or "",
               "question": q, "ops": [{"action": o["action"], "target": o.get("target") or "", "args": o.get("args") or {}} for o in plan.get("ops") or []],
               "unsupported_category": None, "research": None, "title": None}
        # follow-on (declared roles, option 3): the schema offers `roles` (UCT_AGENT_TARGET_ROLES_ENABLED) — the oracle plan's own
        # declaration when it carries one, else null (required-but-nullable, as a model must answer)
        if "roles" in props:
            r = plan.get("roles")
            env["roles"] = {"reference": r["reference"]} if isinstance(r, dict) and isinstance(r.get("reference"), str) else None
        # batch 8h: a model can name only a group its request's schema ENUMERATES (the UNSELECTED groups; no field = none).
        # A missing action whose group is not in that enum (already offered, so the action is not served under this arming,
        # or no group at all) is NOT OFFERED: recorded, and the oracle answers inside the schema. Never an off-schema
        # need_groups (the server would drop it and turn the reply into a generic question the product never asks a model).
        enum = need_group_enum(props)
        not_offered = sorted(n for n in missing if not groups.get(n) or (enum is not None and groups.get(n) not in enum))
        if "need_groups" in props:
            env["need_groups"] = None
            need = sorted({groups.get(n) for n in missing if n not in not_offered})
            if need and not not_offered:
                env.update({"disposition": "clarify", "ops": [], "reply": "", "question": None, "need_groups": need})
        if not_offered:
            env.update({"disposition": "answer", "ops": [], "reply": NOT_OFFERED_REPLY, "question": None})
            if "need_groups" in props:
                env["need_groups"] = None
        if "correction" in props:
            env["correction"] = None
        self.item_rec().setdefault("oracle_missing", []).extend(missing)
        self.item_rec().setdefault("oracle_not_offerable", []).extend(not_offered)
        return _O(content=[_O(type="text", text=json.dumps(env))], stop_reason="end_turn",
                  usage=_O(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0, output_tokens_details=None))

    def item_rec(self):
        return self.per_item.setdefault(self.item or "?", {"calls": [], "replay_miss": False})

    def __call__(self, **kw):
        """batch 8l: every model call is counted in flight (+1 before, -1 in a finally) so the teardown can wait for the
        last one (drain) instead of exiting under it and leaving its ledger reservation open. Review (3): once the run's
        GATE is closed (before the sweep), every new call is refused before anything is reserved or sent."""
        with self.lock:
            if getattr(self, "gate_closed", False):
                raise GateClosed("bench: the run is over (gate closed before the sweep): no new model call")
            self.inflight = getattr(self, "inflight", 0) + 1
        try:
            return self._call(**kw)
        finally:
            with self.lock:
                self.inflight -= 1

    def _call(self, **kw):
        ledger = self.ledger
        rec = self.item_rec()
        key = request_key(kw)
        with self.lock:
            if self.stopped:
                raise Stop(self.stopped)
            worst = ledger.worst_case_usd(kw)
            if self.a.mode == "live":
                if self.spent + worst > self.a.max_usd:
                    self.stopped = f"budget: run cap ${self.a.max_usd:.2f} (spent ${self.spent:.4f} + worst ${worst:.4f})"
                    rec["guard_stop"] = getattr(self, "sample", 1)     # batch 8n follow-up: WHERE the guard fired
                    raise Stop(self.stopped)
                reserved, settled = self.led.committed()
                cap = min(self.a.cap_usd, self.led.cap())
                if reserved + settled + worst > cap:
                    self.stopped = f"budget: total cap ${cap:.2f} (ledger ${reserved + settled:.4f} + worst ${worst:.4f})"
                    raise Stop(self.stopped)
            elif self.a.mode == "stub":
                # the SAME two stops on the priced stub (nothing billed): the run cap, and the total = the ledger's committed
                # spend (read-only, or --assume-committed) + this run's priced spend, against --cap-usd
                if self.spent + worst > self.a.max_usd:
                    self.stopped = f"budget: run cap ${self.a.max_usd:.2f} (spent ${self.spent:.4f} + worst ${worst:.4f}) [stub]"
                    rec["guard_stop"] = getattr(self, "sample", 1)
                    raise Stop(self.stopped)
                if self.sim_committed + self.spent + worst > self.a.cap_usd:
                    self.stopped = (f"budget: total cap ${self.a.cap_usd:.2f} (committed ${self.sim_committed:.4f} + run ${self.spent:.4f} "
                                    f"+ worst ${worst:.4f}) [stub]")
                    raise Stop(self.stopped)
        t0 = time.monotonic()
        v2_round = "tools" in kw                 # planner v2's tool loop (turn_v2._rounds); v1's calls carry no tools
        if self.a.mode == "stub":
            self.stub._need = None
            resp = self.stub(**kw)
            if v2_round:
                resp = self.v2_stub_reply(kw, resp)
        elif self.a.mode == "oracle":
            resp = self.oracle_v2_reply(kw) if v2_round else self.oracle_reply(kw)
        elif self.a.mode == "replay":
            hit = self.replay.get(key)
            if hit is None:
                rec["replay_miss"] = True
                raise ReplayMiss(key)
            resp = _resp_from(hit)
        else:
            if self.gate_closed:             # review (3): re-checked right before the reservation (a call that passed
                raise GateClosed("bench: the run is over (gate closed before the sweep): no new model call")  # the door earlier)
            try:
                with metered():      # the ONLY place a model request may leave this process (see arm_model_guard)
                    resp, _w = self.led.guarded_call(f"{TOOL}-{self.a.run_id}", self.client.messages.create, kw, tool=TOOL, key_fp=self.key_fp)
            except ledger.LedgerRefused as e:
                with self.lock:
                    self.stopped = f"budget: ledger refused ({e})"
                raise Stop(self.stopped) from e
        ms = int((time.monotonic() - t0) * 1000)
        u = ledger.usage_tokens(resp) or {}
        usd = ledger.cost_usd(self.a.model, **u) if u else worst
        if self.a.mode == "live":
            self.recording[key] = {"content": _blocks(resp), "stop_reason": getattr(resp, "stop_reason", None), "usage": u}
        with self.lock:
            self.spent += usd
            self.calls += 1
        is_plan = "disposition" in json.dumps(((kw.get("output_config") or {}).get("format") or {}).get("schema") or {})
        # batch 8m: a v2 round is a PLAN call too (8l's first-question rule reads `kind`)
        rec["calls"].append({"key": key, "kind": "plan" if is_plan or "tools" in kw else "side", "ms": ms, "usd": round(usd, 6), "worst_usd": round(worst, 6),
                             "request_bytes": ledger.request_bytes(kw), **{k: u.get(k, 0) for k in ("input", "cache_read", "cache_write", "output")},
                             # batch 8n (turn bound): the call's output ceiling and the PRODUCT's own worst case (its
                             # budget counts the output schema twice; the per-turn cap is checked against THIS figure)
                             "max_tokens": int(kw.get("max_tokens") or 0), "product_worst_usd": product_worst_usd(kw),
                             "rs_wire": rs_wire_hits(kw),       # EVAL9 S' O-2: counts only
                             "max_tool_bytes": max([len(json.dumps(t, ensure_ascii=False, default=str).encode("utf-8")) for t in kw.get("tools") or []] or [0]),
                             "sampling": {k: kw.get(k) for k in ("temperature", "top_p", "top_k") if k in kw},
                             "effort": (kw.get("output_config") or {}).get("effort"), "model": kw.get("model"),
                             # batch 8k: what `compare` pairs on (CALL_FP_KEYS): system text, output schema, model id
                             **call_fingerprint(kw), "sample": getattr(self, "sample", 1),   # batch 8l: which of the k samples
                             # batch 8m (M1/M6): the planner the call served, and the tool NAMES it used (no arguments)
                             "planner_call": planner_call_kind(kw), "tools_offered": len(kw.get("tools") or []),
                             "tool_uses": [b.get("name") for b in _blocks(resp) if b.get("type") in ("tool_use", "server_tool_use")]})
        return resp


def product_worst_usd(kw: dict) -> float | None:
    """batch 8n: the product's own worst case for this request (api budget.worst_case_usd: the per-turn cap's figure);
    None when the product is not importable. Free (arithmetic only)."""
    try:
        from api.services.uct_agent import budget
        return round(float(budget.worst_case_usd(kw)), 6)
    except Exception:  # noqa: BLE001
        return None


# ══ the in-process server ═══════════════════════════════════════════════════════════════════════
AGENT_ROUTES = ("/api/agent/turn", "/api/agent/turn/stream", "/api/agent/turn/step", "/api/agent/turn/resume", "/api/agent/record", "/api/agent/data")
MODEL_ROUTES = ("/api/agent/turn", "/api/agent/turn/stream", "/api/agent/turn/resume")


#: batch 8l review (2): the member id of an item's sample s = its base id + (s - 1) x this stride (bases are 10000 + item
#: index, so every (item, sample) is a distinct member and every id stays >= 10000)
SAMPLE_UID_STRIDE = 100_000


def bench_uid(base: int, sample: int) -> int:
    return int(base) + (int(sample or 1) - 1) * SAMPLE_UID_STRIDE


def study_users(users: dict, k: int) -> str:
    """UCT_AGENT_STUDY_USERS for an armed study run: EVERY sample's member of every item (review U3: listing only
    sample 1's would run samples 2..k without study, i.e. a different arm)."""
    return ",".join(str(bench_uid(u, s)) for u in users.values() for s in range(1, int(k) + 1))


def build_app(model, by_id: dict, users: dict, nonce: str):
    """The REAL router (api/routers/uct_agent.py) plus the bench's own control routes, behind a nonce. Served over real
    HTTP (uvicorn, an OS-assigned port), so a streamed turn streams: planner v2's step events reach the panel while the
    turn waits for the panel's /turn/step results, exactly as in production."""
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse
    from api.routers import uct_agent as R
    from api.middleware import auth_middleware as A
    app = FastAPI()
    app.include_router(R.router)
    prior_done: set = set()

    @app.middleware("http")
    async def gate(request: Request, call_next):
        if request.headers.get("x-bench-nonce") != nonce:
            return JSONResponse({"detail": "bench: wrong nonce"}, status_code=403)
        path = request.url.path
        if path in MODEL_ROUTES and model.stopped:
            return JSONResponse({"detail": "UCT Agent was unavailable for this message."}, status_code=503, headers={"x-bench-stop": "1"})
        resp = await call_next(request)
        if path in AGENT_ROUTES and resp.status_code >= 400:
            model.item_rec().setdefault("server_errors", []).append({"route": path, "status": resp.status_code})
        if model.stopped:
            resp.headers["x-bench-stop"] = "1"
        return resp

    # batch 8l review (2): every (item, sample) is its own member, so no server state (conversations, prior turns, memory)
    # carries from one sample into the next; prior turns are stored once PER SAMPLE
    def uid_of(iid):
        base = users.get(iid)
        return None if base is None else bench_uid(base, getattr(model, "sample", 1))

    async def bench_item(request: Request):
        p = await request.json()
        iid = p.get("id")
        model.item = iid
        return {"ok": iid in by_id, "user": uid_of(iid), "stopped": model.stopped}

    async def bench_oracle(request: Request):
        p = await request.json()
        model.oracle_next, model.oracle_groups = p.get("plan"), p.get("groups")
        return {"ok": True}

    async def bench_prior(request: Request):
        """setup.prior_turns: stored as history rows exactly as the server stores them, before turn 1. Returns the id."""
        iid = (await request.json()).get("id")
        pts = (by_id.get(iid) or {}).get("setup", {}).get("prior_turns")
        key = (iid, getattr(model, "sample", 1))
        if not pts or key in prior_done:
            return {"conversationId": None}
        from api.services.uct_agent import store
        uid = uid_of(iid)
        cid = store.create_conversation(uid, pts[0]["member"])
        for pt in pts:
            store.add_turn(uid, cid, "member", pt["member"], {})
            store.add_turn(uid, cid, "agent", pt["agent"], {})
        prior_done.add(key)
        return {"conversationId": cid}

    # registered by hand: this module's `from __future__ import annotations` makes `Request` a string FastAPI cannot
    # resolve here (it would read `request` as a query parameter), so the real class is set first
    for path, fn in (("/bench/item", bench_item), ("/bench/oracle", bench_oracle), ("/bench/prior", bench_prior)):
        fn.__annotations__ = {"request": Request}
        app.post(path)(fn)

    def user(request: Request) -> dict:
        uid = int(request.headers.get("x-bench-user") or 0)
        if uid < 10_000:
            from fastapi import HTTPException
            raise HTTPException(status_code=401, detail="bench user missing")
        return {"id": uid, "role": "admin", "plan": "paid", "email": f"bench{uid}@example.invalid"}
    # `from __future__ import annotations` makes the annotation a string FastAPI cannot resolve here: give it the class
    user.__annotations__ = {"request": Request, "return": dict}
    for dep in (R.require_admin_dark, R.require_paid, A.get_current_user_with_plan):
        app.dependency_overrides[dep] = user
    return app


def serve(app):
    """uvicorn on 127.0.0.1, an OS-assigned port, in a thread. Returns (server, port)."""
    import uvicorn
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning", access_log=False, lifespan="off"))
    th = threading.Thread(target=server.run, daemon=True)
    th.start()
    server.bench_thread = th              # batch 8l: kept, so the teardown can join it (drain)
    deadline = time.monotonic() + 30
    while not server.started:
        if time.monotonic() > deadline:
            raise Refused("bench: the in-process server did not start")
        time.sleep(0.05)
    port = server.servers[0].sockets[0].getsockname()[1]
    return server, port


def drain(srv, model, timeout_s: float) -> dict:
    """batch 8l (a): stop the in-process server and wait for the work still in it, ALL bounded by `timeout_s`: the server
    thread is joined (uvicorn's graceful exit waits for running background tasks, e.g. the product's post-reply chat
    naming), then the model's in-flight call count is waited to 0. Never hangs: on timeout it returns what is left and
    the run goes on to the sweep. → {"joined", "inflight_left", "seconds"}."""
    t0 = time.monotonic()
    deadline = t0 + max(0.0, float(timeout_s))
    srv.should_exit = True
    th = getattr(srv, "bench_thread", None)
    if th is not None:
        th.join(max(0.0, deadline - time.monotonic()))
    while (getattr(model, "inflight", 0) or 0) > 0 and time.monotonic() < deadline:
        time.sleep(0.05)
    return {"joined": th is None or not th.is_alive(), "inflight_left": int(getattr(model, "inflight", 0) or 0),
            "seconds": round(time.monotonic() - t0, 3)}


ABANDONED = "abandoned_at_exit"
#: batch 8l (AUDIT-1 1): how long the teardown waits for the server thread and the in-flight calls, in seconds. A NAMED
#: constant, reported in the log; it covers one model call's own timeout (--timeout-s, default 60) with room to settle.
#: When it runs out the run does NOT hang: the sweep settles what is still open.
DRAIN_TIMEOUT_S = 90.0


def sweep_open(led, run_id: str) -> list[int]:
    """batch 8l (b): settle at WORST CASE every still-`reserved` ledger row of THIS run's run_id (never another run's),
    outcome abandoned_at_exit: a call cut off at exit may have reached the provider, so it counts at its bound (over-
    counts, never under-counts). → the ids settled."""
    if led is None or not run_id:
        return []
    ids = []
    for r in led.rows(1_000_000):
        if r.get("run_id") == run_id and r.get("status") == "reserved":
            led.settle(int(r["id"]), None, None, model=r.get("model"), outcome=ABANDONED)
            ids.append(int(r["id"]))
    return sorted(ids)


def product_merges(root: str) -> list:
    """The scratch head's merges (`provision --merge`): [{ref, sha}] from the 'bench scratch merge: <ref>' commits on HEAD's
    first-parent chain; sha = the merged head (second parent). [] for a plain head."""
    try:
        out = subprocess.run(["git", "log", "--first-parent", "--merges", "--format=%P%x09%s", "-n", "40", "HEAD"], cwd=root,
                             capture_output=True, text=True, check=True).stdout
    except Exception:  # noqa: BLE001
        return []
    res = []
    for line in out.splitlines():
        parents, _, subj = line.partition("\t")
        if subj.startswith("bench scratch merge: ") and len(parents.split()) == 2:
            res.append({"ref": subj[len("bench scratch merge: "):].strip(), "sha": parents.split()[1]})
    return list(reversed(res))


def prcheck_rollup(results: list) -> str:
    """AUDIT-1 12-05 (d): items of family `prcheck.<PR>` are one PR's paraphrases; the PR passes only if EVERY one passes."""
    by: dict = {}
    for r in results:
        m = re.fullmatch(r"prcheck\.([a-z0-9]+)(\..*)?", r.get("family") or "")
        if m:
            by.setdefault(m.group(1), []).append(r["status"])
    if not by:
        return ""
    lines = ["", "## PR checks (a PR passes only if every paraphrase passes)", "", "| PR | items | PASS | verdict |", "|---|---|---|---|"]
    for pr, sts in sorted(by.items()):
        n_pass = sum(s == "PASS" for s in sts)
        verdict = "PASS" if n_pass == len(sts) else ("FAIL" if any(s == "FAIL" for s in sts) else "INCOMPLETE")
        lines.append(f"| {'#' + pr if pr.isdigit() else pr} | {len(sts)} | {n_pass} | {verdict} |")
    return "\n".join(lines) + "\n"


def git_head(root: str | None = None) -> str:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=root or REPO, capture_output=True, text=True, check=True).stdout.strip()
    except Exception:  # noqa: BLE001
        return "unknown"


# batch 8e (AUDIT-2 spec, 12-07): server feature flags the bench may turn on, from a CLOSED allowlist. Every one of them is
# ALWAYS popped from this process's environment before the arm is set, and set ("1") only when `--server-flag NAME=1`
# names it, so a flag-off arm is explicitly off and never inherited from the owner's terminal. The in-process server
# and the vitest child both read this process's environment.
# batch 8g (#4149): + UCT_AGENT_CARRYOVER (carry-over tools) and UCT_AGENT_CHOOSE_LINES (tool-choice catalog lines), both
# default OFF in the product; the same rules: popped always, "1" only when given, recorded in server_flags_set.
# follow-on (v2 structured ask, #V2ASK): + UCT_AGENT_V2_ASK_ENABLED (planner v2's ask_member tool), default OFF, the same rules
# follow-on (v2 target check): + UCT_AGENT_V2_TARGET_CHECK_ENABLED, the same rules
# follow-on (target vs reference): + UCT_AGENT_TARGET_ROLES_ENABLED, the same rules
# batch 8n (EVAL9, owner 12-09 + both AUDITs): the allowlist is EXACTLY the flag names the $9 eval's B and C sets may
# use, plus the planner selector and the routing selector. Each name is exact; each has a CLOSED value list (the value the
# product reads as "on"; for the two selectors, the non-default values). Every name is ALWAYS popped first and set only
# when given, so a config is explicit and never inherited from the owner's terminal. A name or value outside these is
# refused (argparse and apply_server_flags both).
#   UCT_AGENT_V2_ASK_ENABLED            =1      planner v2's ask_member tool (#4251)
#   UCT_AGENT_V2_TARGET_CHECK_ENABLED   =1      planner v2's target check
#   UCT_AGENT_TARGET_ROLES_ENABLED      =1      declared target vs reference roles (both planners)
#   UCT_AGENT_PLANNER                   =v2     the planner selector: set from --arm (v2), never by hand against --arm
#   UCT_AGENT_ROUTING_V2                =0 | 1  the routing selector (unset = ON, the product default; 0 = the kill switch)
# The 8e-8g flags (plan repair, asked-for, carry-over, choose-lines) are NOT in the B/C sets: they stay POPPED ALWAYS and
# can no longer be set (SERVER_FLAG_POP_ONLY); server_flags_set still records them, as "off".
# batch 8n FREEZE TRIM (12-10, coordinator + both AUDITs' allowlist condition): the allowlist EQUALS the frozen B u C set
# (EVAL9_FROZEN_B | EVAL9_FROZEN_C) plus the two selectors. The four names no design assigned to B or C
# (UCT_AGENT_ROUTING_59_ENABLED, UCT_AGENT_ROUTING_57_ENABLED, UCT_AGENT_SHORTCUT_TARGETS, UCT_AGENT_V2_TARGET_CHECK_INSIST)
# are REMOVED: not settable, and popped always like the 8e-8g flags (recorded "off"), so none leaks in from the terminal.
# batch 8n INERT-FLAG TRIM (12-10, option (1), AUDIT-1 + AUDIT-2): UCT_AGENT_V2_FASTPATH (yield: only on the unmerged
# 8cea0ffe) and UCT_AGENT_PROPRIETARY_MENTION_ENABLED (#4391, open) have NO reader at S (362306c1): removed from B / C and
# the allowlist, popped always. And no flag is accepted unless its declared reader is at the product root (FLAG_READERS).
# EVAL9 S' (12-10, owner decision §O): arm B is DROPPED. The eval build is S' = S + #4562 (the v2 fast-path yield); arm A is the
# production config, arm C the integrated v2 incl. the yield and its required structured ask. UCT_AGENT_TARGET_ROLES_ENABLED
# (B's only flag) leaves the allowlist and is popped always.
#: the frozen EVAL9 C flag set (EVAL9-FROZEN-SPEC.md); the allowlist below must equal it + the selectors
EVAL9_FROZEN_C = {"UCT_AGENT_V2_ASK_ENABLED": "1", "UCT_AGENT_V2_TARGET_CHECK_ENABLED": "1",
                  "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED": "1"}
SERVER_FLAG_VALUES = {"UCT_AGENT_V2_ASK_ENABLED": ("1",), "UCT_AGENT_V2_TARGET_CHECK_ENABLED": ("1",),
                      "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED": ("1",),
                      "UCT_AGENT_PLANNER": ("v2",), "UCT_AGENT_ROUTING_V2": ("0", "1")}
SERVER_FLAG_ALLOW = tuple(SERVER_FLAG_VALUES)
#: batch 8n (AUDIT H): the browser-side config key each allowlisted flag is served as (None = server-only). AT THE FREEZE the
#: allowlist must EQUAL the frozen B/C set: delete a name here AND in SERVER_FLAG_VALUES, and from workspace.js's
#: FORWARDED_TRUE_KEYS when its key is listed there; test_agent_bench_batch8n pins the three to agree, so a partial edit fails.
SERVER_FLAG_CONFIG_KEY = {"UCT_AGENT_V2_ASK_ENABLED": "v2_ask", "UCT_AGENT_V2_TARGET_CHECK_ENABLED": "v2_target_check",
                          "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED": "v2_fastpath",
                          "UCT_AGENT_PLANNER": "planner", "UCT_AGENT_ROUTING_V2": "routing_v2"}
#: the keys the overlay forwards as `true` booleans (workspace.js FORWARDED_TRUE_KEYS must equal this). batch 8n (12-10,
#: AUDIT-1 / AUDIT-2): `v2_ask`, so the panel's ONE-QUESTION-A-TURN half (steps.js serverV2Ask) is on as in production;
#: before this the bench never forwarded it (the 8n3-C basis runs had that half off)
FORWARDED_TRUE_KEYS = ("v2_ask",)
#: EVAL9 S': the keys the overlay forwards when served EXACTLY this string value (workspace.js FORWARDED_VALUE_KEYS must equal
#: this): `v2_fastpath: "yield"`, so the panel's half of the #4562 yield (agentClient serverV2Fastpath) is on as served
FORWARDED_VALUE_KEYS = {"v2_fastpath": "yield"}
#: the two selectors: not given = "unset" in server_flags_set (the product default: planner v1, routing v2 ON); every
#: other allowlisted flag not given = "off"
SERVER_SELECTORS = ("UCT_AGENT_PLANNER", "UCT_AGENT_ROUTING_V2")
#: popped always, never settable (recorded "off")
SERVER_FLAG_POP_ONLY = ("UCT_AGENT_PLAN_REPAIR", "UCT_AGENT_ASKED_FOR", "UCT_AGENT_CARRYOVER", "UCT_AGENT_CHOOSE_LINES",
                        # batch 8n freeze trim: removed from the allowlist (no design assigned them), still popped always
                        "UCT_AGENT_ROUTING_59_ENABLED", "UCT_AGENT_ROUTING_57_ENABLED", "UCT_AGENT_SHORTCUT_TARGETS",
                        "UCT_AGENT_V2_TARGET_CHECK_INSIST",
                        # batch 8n inert-flag trim: no reader at S
                        "UCT_AGENT_V2_FASTPATH", "UCT_AGENT_PROPRIETARY_MENTION_ENABLED",
                        # EVAL9 S': arm B dropped (its only flag)
                        "UCT_AGENT_TARGET_ROLES_ENABLED")

#: batch 8n (12-10, AUDIT-2 (b)): every allowlisted flag's DECLARED readers at the product root. A flag is accepted only
#: when EVERY declared reader is there, checked STRUCTURALLY (check_flag_readers): ("py", file, function) = a module
#: constant assigned the flag's exact name (or the literal name) read by `os.environ.get(...)` / `os.environ[...]`
#: INSIDE that module-level function (Python AST: a comment or a docstring cannot satisfy it); ("js", file, fragment) =
#: the exact fragment on a CODE line of that file (never a `//` / `*` comment line, never after `//`). A path under a
#: tests/ or qa/ directory, or a *.test.* file, is never a reader.
FLAG_READERS = {
    "UCT_AGENT_V2_ASK_ENABLED": (("py", "api/services/uct_agent/turn_v2.py", "ask_enabled"),
                                 ("js", "app/src/agent/agentClient.js", "c.v2_ask === true")),
    # C runs the DEFAULT mode, "card" (an insisted soft objection becomes a card): UCT_AGENT_V2_TARGET_CHECK_INSIST (=apply,
    # an owner decision) is never settable and is popped always; the browser reader named is the card branch
    "UCT_AGENT_V2_TARGET_CHECK_ENABLED": (("py", "api/services/uct_agent/turn_v2.py", "target_check_mode"),
                                          ("js", "app/src/agent/agentClient.js", "c.v2_target_check === 'card'")),
    "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED": (("py", "api/services/uct_agent/turn_v2.py", "fastpath_mode"),
                                            ("js", "app/src/agent/agentClient.js", "c.v2_fastpath === 'yield'")),
    "UCT_AGENT_PLANNER": (("py", "api/services/uct_agent/turn_v2.py", "planner"),
                          ("js", "app/src/agent/agentClient.js", "c.planner === 'v2'")),
    "UCT_AGENT_ROUTING_V2": (("py", "api/routers/uct_agent.py", "routing_v2_enabled"),
                             ("js", "app/src/agent/agentClient.js", "c.routing_v2 === true")),
}


def _reader_path_ok(rel: str) -> bool:
    parts = rel.replace("\\", "/").split("/")
    return not ({"tests", "qa", "__tests__"} & set(parts)) and ".test." not in parts[-1]


def _py_reads_env(path: str, flag: str, func: str) -> bool:
    import ast
    try:
        tree = ast.parse(open(path, encoding="utf-8").read())
    except (OSError, SyntaxError, UnicodeDecodeError):
        return False
    consts = {t.id for n in tree.body if isinstance(n, ast.Assign) and isinstance(n.value, ast.Constant) and n.value.value == flag
              for t in n.targets if isinstance(t, ast.Name)}
    names = lambda x: (isinstance(x, ast.Name) and x.id in consts) or (isinstance(x, ast.Constant) and x.value == flag)  # noqa: E731
    is_environ = lambda x: isinstance(x, ast.Attribute) and x.attr == "environ" and isinstance(x.value, ast.Name) and x.value.id == "os"  # noqa: E731
    for fn in tree.body:
        if not (isinstance(fn, ast.FunctionDef) and fn.name == func):
            continue
        for n in ast.walk(fn):
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "get" and is_environ(n.func.value) \
                    and n.args and names(n.args[0]):
                return True
            if isinstance(n, ast.Subscript) and is_environ(n.value) and names(n.slice):
                return True
    return False


def _js_has_code_fragment(path: str, fragment: str) -> bool:
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
    except (OSError, UnicodeDecodeError):
        return False
    for ln in lines:
        t = ln.strip()
        if t.startswith(("//", "*", "/*")):
            continue
        i = t.find(fragment)
        if i >= 0 and "//" not in t[:i]:
            return True
    return False


def check_flag_readers(root: str, names) -> list:
    """batch 8n (AUDIT-2 (b)): [] when every flag in `names` has ALL its declared readers at `root`, else the problems
    (a flag with no declared reader is a problem too: nothing inert can be set)."""
    out = []
    for name in names:
        decl = FLAG_READERS.get(name)
        if not decl:
            out.append(f"{name}: no declared reader (FLAG_READERS)")
            continue
        for kind, rel, sym in decl:
            path = os.path.join(root, *rel.split("/"))
            ok = _reader_path_ok(rel) and os.path.isfile(path) and (
                _py_reads_env(path, name, sym) if kind == "py" else _js_has_code_fragment(path, sym))
            if not ok:
                out.append(f"{name}: no reader {kind} {rel}:{sym} at the product root")
    return out


_CODE_RE = re.compile(r"[a-z][a-z0-9_.:-]{0,47}")


def server_flag(v: str) -> str:
    """argparse type for --server-flag: exactly NAME=VALUE with NAME in SERVER_FLAG_ALLOW and VALUE in its closed list;
    anything else is refused. Returns "NAME=VALUE"."""
    m = re.fullmatch(r"([A-Z][A-Z0-9_]*)=(.*)", v or "")
    if not m or m.group(1) not in SERVER_FLAG_ALLOW:
        raise argparse.ArgumentTypeError(f"--server-flag takes NAME=VALUE with NAME one of {', '.join(SERVER_FLAG_ALLOW)}")
    if m.group(2) not in SERVER_FLAG_VALUES[m.group(1)]:
        raise argparse.ArgumentTypeError(f"--server-flag {m.group(1)} takes only {' | '.join(SERVER_FLAG_VALUES[m.group(1)])}"
                                         " (a flag that is not given is off / the product default)")
    return f"{m.group(1)}={m.group(2)}"


def _flag_pairs(given) -> dict:
    """{name: value} from --server-flag values ("NAME=VALUE"; a bare NAME, as 8e-8m passed it, means NAME=1)."""
    out: dict = {}
    for g in given or []:
        name, _, value = str(g).partition("=")
        value = value if _ else "1"
        if name not in SERVER_FLAG_ALLOW:
            raise Refused(f"--server-flag {name} is not allowlisted")
        if value not in SERVER_FLAG_VALUES[name]:
            raise Refused(f"--server-flag {name}={value}: not one of {' | '.join(SERVER_FLAG_VALUES[name])}")
        if name in out and out[name] != value:
            raise Refused(f"--server-flag {name} given twice with different values")
        out[name] = value
    return out


def apply_server_flags(environ, given) -> dict:
    """Pops EVERY allowlisted and pop-only flag from `environ`, then sets the given ones. Returns {name: value | "off" |
    "unset"} for every allowlisted and pop-only name (the selectors not given: "unset")."""
    pairs = _flag_pairs(given)
    for k in SERVER_FLAG_ALLOW + SERVER_FLAG_POP_ONLY:
        environ.pop(k, None)
    for k, v in pairs.items():
        environ[k] = v
    return {k: pairs.get(k, "unset" if k in SERVER_SELECTORS else "off") for k in SERVER_FLAG_ALLOW + SERVER_FLAG_POP_ONLY}


def arm_server_flags(a) -> list:
    """The --server-flag list a run applies: the given ones, plus UCT_AGENT_PLANNER=v2 for --arm v2 (the planner selector
    comes from --arm; naming it by hand is refused unless it agrees with --arm)."""
    given = list(getattr(a, "server_flag", None) or [])
    pairs = _flag_pairs(given)
    arm = getattr(a, "arm", "v1")
    if "UCT_AGENT_PLANNER" in pairs and arm != "v2":
        raise Refused("--server-flag UCT_AGENT_PLANNER=v2 contradicts --arm v1 (the planner selector comes from --arm)")
    if arm == "v2" and "UCT_AGENT_PLANNER" not in pairs:
        given.append("UCT_AGENT_PLANNER=v2")
    return given


def bench_flags_set(server_flags_set: dict) -> str:
    """batch 8n: "1" when the run set any allowlisted flag besides the planner selector (the panel overlay then forwards
    each flag's browser-side config key as the bench server serves it), else "0"."""
    return "1" if any(v not in ("off", "unset") for k, v in server_flags_set.items() if k != "UCT_AGENT_PLANNER") else "0"


def check_server_flags_set(manifest: dict, expect: dict) -> list:
    """batch 8n: the per-configuration POST-CHECK, against a run's REAL manifest.json. `expect` = {name: value} of the
    configuration's flags (the ones it turns on; --arm v2 implies UCT_AGENT_PLANNER=v2). Problems ([] = ok):
      - server_flags_set must name EXACTLY every allowlisted and pop-only name, each = the expected value, else "off"
        ("unset" for the two selectors);
      - the served config (server_flags_read, GET /api/agent/config in the run) must agree on the planner and routing v2;
      - the arm's planner must agree with UCT_AGENT_PLANNER."""
    bad = [f"expect names a non-allowlisted flag {k}" for k in expect if k not in SERVER_FLAG_ALLOW]
    bad += [f"expect {k}={v}: not one of {' | '.join(SERVER_FLAG_VALUES[k])}" for k, v in expect.items()
            if k in SERVER_FLAG_ALLOW and v not in SERVER_FLAG_VALUES[k]]
    sf = manifest.get("server_flags_set")
    if not isinstance(sf, dict):
        return bad + ["the manifest has no server_flags_set"]
    names = set(SERVER_FLAG_ALLOW + SERVER_FLAG_POP_ONLY)
    if set(sf) != names:
        bad.append(f"server_flags_set names {sorted(set(sf) ^ names)} differently from this runner's allowlist")
    for k in sorted(names):
        want = expect.get(k, "unset" if k in SERVER_SELECTORS else "off")
        if sf.get(k) != want:
            bad.append(f"{k}: set {sf.get(k)!r}, expected {want!r}")
    planner = "v2" if sf.get("UCT_AGENT_PLANNER") == "v2" else "v1"
    if (manifest.get("arm") or {}).get("planner") != planner:
        bad.append(f"arm planner {(manifest.get('arm') or {}).get('planner')!r} vs UCT_AGENT_PLANNER {sf.get('UCT_AGENT_PLANNER')!r}")
    read = manifest.get("server_flags_read")
    if not isinstance(read, dict) or "error" in read:
        bad.append("the manifest has no served config (server_flags_read)")
    else:
        if read.get("planner") != planner:
            bad.append(f"served planner {read.get('planner')!r}, expected {planner!r}")
        if read.get("routing_v2") != (sf.get("UCT_AGENT_ROUTING_V2") != "0"):
            bad.append(f"served routing_v2 {read.get('routing_v2')!r} vs UCT_AGENT_ROUTING_V2 {sf.get('UCT_AGENT_ROUTING_V2')!r}")
    return bad


#: batch 8n (AUDIT-2 F3 / AUDIT-1 F4 (1)): the growth-aware bound's STATED assumptions (each one a constant, printed by
#: turn-bound and pinned):
#:  - a turn makes at most rounds (planner_caps.v2_rounds, the product's cap) + EXTRA_CALLS_PER_TURN calls: one repair /
#:    reroute call and the chat-naming side call, each priced at the LAST round's size (the largest);
#:  - round r's request = the largest observed request + (r-1) x G, G = the most ONE round can add to the next:
#:      the round's own output (max_tokens x OUTPUT_BYTES_PER_TOKEN bytes, echoed back as the assistant turn)
#:    + every step result the turn may hold (MAX_STEPS_PER_TURN x (MAX_RESULT_CHARS x RESULT_BYTES_PER_CHAR + RESULT_FRAME_BYTES)),
#:      counted again in EVERY round although it is a per-TURN cap (conservative)
#:    + MAX_LOAD newly loaded tool schemas, each as large as the largest tool schema observed;
#:  - every request byte billed as one 5-minute cache-write token (+ FRAMING_TOKENS), the full max_tokens as output.
EXTRA_CALLS_PER_TURN = 2
OUTPUT_BYTES_PER_TOKEN = 4
RESULT_BYTES_PER_CHAR = 2
RESULT_FRAME_BYTES = 200
#: the v2 product caps the growth term reads (turn_v2 on the run's product head, recorded in planner_caps)
GROWTH_CAP_KEYS = ("v2_max_steps", "v2_max_result_chars", "v2_max_load", "v2_max_tokens")


def growth_per_round(caps: dict, max_tool_bytes: int) -> int:
    """G: the most bytes one round can add to the next request (see the assumptions above)."""
    return int(caps["v2_max_tokens"] * OUTPUT_BYTES_PER_TOKEN
               + caps["v2_max_steps"] * (caps["v2_max_result_chars"] * RESULT_BYTES_PER_CHAR + RESULT_FRAME_BYTES)
               + caps["v2_max_load"] * max_tool_bytes)


def turn_worst_usd(w1_usd: float, growth_bytes: int, rounds: int, extra_calls: int, cache_write_rate: float) -> dict:
    """Σ over r = 1..rounds of W(r) + extra_calls x W(rounds), W(r) = w1 + (r-1) x growth bytes at the cache-write rate."""
    step = growth_bytes * cache_write_rate / 1e6
    per_round = [w1_usd + (r - 1) * step for r in range(1, rounds + 1)]
    return {"per_round": [round(x, 6) for x in per_round], "total": round(sum(per_round) + extra_calls * per_round[-1], 6),
            "max_calls": rounds + extra_calls}


def turn_bound(runs: dict, model: str = DEFAULT_MODEL) -> dict:
    """batch 8n: the FREE, GROWTH-AWARE worst case of ONE turn per configuration (AUDIT-2 F3, AUDIT-1 F4). `runs` =
    {config: (manifest, results)} of batch-8n oracle (or stub) runs. Per configuration: W1 = the dearest single call
    observed (computed from its bytes, the runner's and the product's recorded worst case); G = growth_per_round from the
    product caps the run recorded and the largest tool schema observed; the bound = turn_worst_usd(W1, G, rounds,
    EXTRA_CALLS_PER_TURN). worst_turn_usd = the largest bound, rounded UP to the cent. batch 8n follow-up (joint cap
    policy): INFORMATION ONLY, never a launch gate and never a per-turn cap (the arm runs the AUTH's production value);
    the gate is launch_gate (max OBSERVED per config x margin). Thinking: none on a model in the product's NO_EFFORT_MODELS (Haiku 4.5);
    otherwise it is billed as output inside max_tokens, which W counts in full."""
    from tools import agent_eval_ledger as led
    import math
    rates = led.rates_for(model)
    out: dict = {"model": model, "rates_per_mtok": rates, "framing_tokens": led.FRAMING_TOKENS, "configs": {},
                 "assumptions": {"extra_calls_per_turn": EXTRA_CALLS_PER_TURN, "output_bytes_per_token": OUTPUT_BYTES_PER_TOKEN,
                                 "result_bytes_per_char": RESULT_BYTES_PER_CHAR, "result_frame_bytes": RESULT_FRAME_BYTES}}
    for name, (m, rs) in runs.items():
        mc = [((r.get("measured") or {}).get("max_call") or {}) for r in rs]
        if not any(mc):
            raise Refused(f"turn-bound: run {name} records no per-call maxima (it needs a batch-8n runner's results.json)")
        caps = m.get("planner_caps") or {}
        rounds = int(caps.get("v2_rounds") or 0)
        if rounds < 1:
            raise Refused(f"turn-bound: run {name} does not record the product's v2 rounds cap (planner_caps.v2_rounds)")
        if any(not isinstance(caps.get(k), int) or caps.get(k) < 1 for k in GROWTH_CAP_KEYS):
            raise Refused(f"turn-bound: run {name} does not record the product's v2 caps {GROWTH_CAP_KEYS} (a batch-8n run is needed)")
        b = max(x.get("request_bytes") or 0 for x in mc)
        mt = max(x.get("max_tokens") or 0 for x in mc)
        tool_b = max(x.get("max_tool_bytes") or 0 for x in mc)
        computed = round(((b + led.FRAMING_TOKENS) * rates["cache_write"] + mt * rates["output"]) / 1e6, 6)
        w1 = max(computed, max(x.get("worst_usd") or 0 for x in mc), max((x.get("product_worst_usd") or 0) for x in mc))
        g = growth_per_round(caps, tool_b)
        tw = turn_worst_usd(w1, g, rounds, EXTRA_CALLS_PER_TURN, rates["cache_write"])
        out["configs"][name] = {"planner": (m.get("arm") or {}).get("planner"), "product_head": m.get("product_head"),
                                "flags_on": sorted(k for k, v in (m.get("server_flags_set") or {}).items() if v not in ("off", "unset")),
                                "items": len(rs), "calls": sum(((r.get("measured") or {}).get("model_calls") or 0) for r in rs),
                                "max_request_bytes": b, "max_tokens": mt, "max_tool_bytes": tool_b, "w_computed_usd": computed,
                                "w_call_usd": round(w1, 6), "growth_bytes": g, "rounds": rounds, "max_calls": tw["max_calls"],
                                "w_last_call_usd": tw["per_round"][-1], "bound_usd": tw["total"],
                                "caps": {k: caps.get(k) for k in GROWTH_CAP_KEYS}}
    top = max(c["bound_usd"] for c in out["configs"].values())
    out["worst_turn_usd"] = math.ceil(top * 100 - 1e-9) / 100
    out["w_call_max_usd"] = max(c["w_last_call_usd"] for c in out["configs"].values())
    return out


def observed_sample_max_usd(results: list) -> float:
    """batch 8n (AUDIT D cross-check): the dearest single SAMPLE a real (live) run recorded, from its results.json cost
    aggregates only (samples_measured usd, else measured usd). A sample here is one item's turns, so it is >= any one turn."""
    best = 0.0
    for r in results or []:
        for s_ in r.get("samples_measured") or [{"usd": (r.get("measured") or {}).get("usd")}]:
            if isinstance(s_.get("usd"), (int, float)):
                best = max(best, float(s_["usd"]))
    return round(best, 6)


#: batch 8n follow-up (joint cap policy (1), (5); AUDIT-2 amendment (C)): the launch gate's constants
GUARD_FLOOR_USD = 1.50            # the runner's per-sample guard: at least $1.50 ...
GUARD_OBSERVED_MULTIPLE = 20      # ... or 20 x the max observed sample cost of the config, whichever is higher
MIN_MARGIN = 2.0                  # the gate's margin on the max observed cost: >= 2 (the POLICY default), recorded
#: batch 8n margin override (owner 12-10, option (a)): a margin below MIN_MARGIN is accepted only when the AUTH states it
#: (a `gate-margin: X` line in the AUTH file pinned by sha256); never below MARGIN_FLOOR. The margin is ALWAYS passed
#: explicitly (--gate-margin): there is no CLI default, so it is never silently defaulted.
MARGIN_FLOOR = 1.0
AUTH_MARGIN_LINE_RX = re.compile(r"^\s*(?:[-*]\s*)?`?gate-margin\s*:\s*([0-9]+(?:\.[0-9]+)?)`?\s*$", re.M)


def resolve_gate_margin(value, auth_path=None, auth_sha256=None) -> dict:
    """batch 8n margin override: the launch gate's margin as an explicit AUTH input. → {"value", "policy_min",
    "override"}: override = None (value >= MIN_MARGIN) or {"auth_sha256", "auth_line"} (MARGIN_FLOOR <= value < MIN_MARGIN,
    stated by a `gate-margin: X` line, the only one, of the AUTH file pinned by its sha256). Refused: no value; a value
    below MARGIN_FLOOR; a value below MIN_MARGIN without the AUTH; an AUTH given for a value that needs none."""
    if value is None:
        raise Refused(f"--gate-margin is required (the AUTH's margin; the policy default is {MIN_MARGIN:g} and is never assumed)")
    m = float(value)
    if m < MARGIN_FLOOR:
        raise Refused(f"--gate-margin {m:g} < the floor {MARGIN_FLOOR:g}: refused")
    if m >= MIN_MARGIN:
        if auth_path or auth_sha256:
            raise Refused(f"--margin-override-auth is only for a margin below {MIN_MARGIN:g}")
        return {"value": m, "policy_min": MIN_MARGIN, "override": None}
    if not auth_path or not auth_sha256:
        raise Refused(f"--gate-margin {m:g} < {MIN_MARGIN:g} needs --margin-override-auth AUTH.md and --margin-override-auth-sha256 "
                      "(the AUTH must state it)")
    if sha256_file(auth_path) != str(auth_sha256).strip().lower():
        raise Refused("the margin-override AUTH file's sha256 is not the pinned one")
    with open(auth_path, encoding="utf-8") as fh:
        stated = AUTH_MARGIN_LINE_RX.findall(fh.read())
    if len(stated) != 1:
        raise Refused(f"the margin-override AUTH must state exactly one `gate-margin: X` line (found {len(stated)})")
    if abs(float(stated[0]) - m) > 1e-9:
        raise Refused(f"the AUTH states gate-margin {stated[0]}, not --gate-margin {m:g}")
    return {"value": m, "policy_min": MIN_MARGIN, "override": {"auth_sha256": str(auth_sha256).strip().lower(), "auth_line": f"gate-margin: {stated[0]}"}}


def observed_basis(spec: dict) -> dict:
    """batch 8n follow-up: ONE config's measured basis for the launch gate ("max observed per config", never p99):
      {"usd": X, "source": "<where it was measured>"}  a stated figure (e.g. the III-S run), with its source; or
      {"run": RUN_DIR}                                 a real run's results.json (observed_sample_max_usd).
    "multi_round_measured": true only when the basis includes v2 multi-round turns (else declared UNMEASURED).
    "basis_turns" (C2, both AUDITs 12-10): how many turns the measured dearest SAMPLE had (A/B 2, C 1). The gate scales an
    item of T turns to ceil(T / basis_turns) basis units. Absent = 1 (the conservative reading: the basis is one turn)."""
    spec = spec or {}
    bt = spec.get("basis_turns", 1)
    if isinstance(bt, bool) or not isinstance(bt, int) or bt < 1:
        raise Refused(f"launch gate: basis_turns must be a whole number >= 1, not {bt!r}")
    if spec.get("run"):
        with open(os.path.join(spec["run"], "results.json"), encoding="utf-8") as fh:
            usd = observed_sample_max_usd(json.load(fh))
        source = spec.get("source") or f"run {os.path.basename(os.path.normpath(spec['run']))} (results.json, dearest sample)"
    elif spec.get("usd") is not None:
        if not spec.get("source"):
            raise Refused("launch gate: a stated observed cost needs its source")
        usd, source = float(spec["usd"]), str(spec["source"])
    else:
        raise Refused("launch gate: every config needs a measured basis (observed: {usd, source} or {run})")
    if not usd > 0:
        raise Refused(f"launch gate: the observed cost from {source} is not positive")
    return {"usd": round(usd, 6), "source": source, "multi_round_measured": bool(spec.get("multi_round_measured")), "basis_turns": bt}


def launch_gate(arms: dict, n_samples: int, n_turns: int, margin, remaining_usd, guard_usd, margin_override=None,
                item_turns=None, k=None) -> dict:
    """batch 8n follow-up (joint cap policy (5), amendments (A)-(D)): the LAUNCH GATE. `arms` = {config: {"planner",
    "product_turn_usd", "observed": observed_basis spec}}; n_samples = items x k and n_turns = the items' turns x k (per
    config). With `item_turns` (each item's turn count) and `k`, a config's need counts BASIS UNITS (C2): k x the sum over
    items of ceil(item turns / the basis's basis_turns); without them, n_samples units (one per sample). It REFUSES (ok
    False; never shrinks k or drops items) when:
      - margin < MARGIN_FLOOR, or margin < MIN_MARGIN without `margin_override` (resolve_gate_margin's AUTH record);
      - Σ over configs of n_samples x max observed x margin > remaining_usd;
      - the per-sample guard < max(GUARD_FLOOR_USD, GUARD_OBSERVED_MULTIPLE x max observed) for a config;
      - a config has no stated production per-turn cap, or the guard is <= it.
    It also states, never gating: the exposure figure (n_turns x the product cap per config, vs the budget) and, for a
    v2 config whose basis has no multi-round turn, that C's multi-round turns are UNMEASURED (a risk for the owner)."""
    problems, lines, cfgs = [], [], {}
    margin = float(margin) if margin is not None else 0.0
    if margin < MARGIN_FLOOR:
        problems.append(f"margin {margin:g} < the floor {MARGIN_FLOOR:g}")
    elif margin < MIN_MARGIN and not (margin_override or {}).get("auth_sha256"):
        problems.append(f"margin {margin:g} < {MIN_MARGIN:g} without the AUTH override")
    if margin < MIN_MARGIN:
        lines.append(f"MARGIN BELOW POLICY: margin {margin:g} < {MIN_MARGIN:g}"
                     + (f", stated by the AUTH sha256 {margin_override['auth_sha256']}" if (margin_override or {}).get("auth_sha256") else ""))
    need_total, exp_total = 0.0, 0.0
    for name, arm in arms.items():
        ob = observed_basis(arm.get("observed"))
        ptu = arm.get("product_turn_usd")
        units = n_samples if item_turns is None else int(k) * sum(-(-int(t) // ob["basis_turns"]) for t in item_turns)
        need = units * ob["usd"] * margin
        need_total += need
        floor = max(GUARD_FLOOR_USD, GUARD_OBSERVED_MULTIPLE * ob["usd"])
        if float(guard_usd) < floor - 1e-9:
            problems.append(f"{name}: guard ${float(guard_usd):.2f} < max(${GUARD_FLOOR_USD:.2f}, {GUARD_OBSERVED_MULTIPLE} x ${ob['usd']:.4f}) = ${floor:.2f}")
        if ptu is None:
            problems.append(f"{name}: no product_turn_usd (the AUTH's owner-stated production value of UCT_AGENT_TURN_USD)")
        elif float(guard_usd) <= float(ptu) + 1e-12:
            problems.append(f"{name}: guard ${float(guard_usd):.2f} <= its UCT_AGENT_TURN_USD ${float(ptu):.2f}")
        ex = exposure(n_turns, ptu, None)
        exp_total += ex["usd"] or 0.0
        unmeasured = arm.get("planner") == "v2" and not ob["multi_round_measured"]
        cfgs[name] = {"observed_max_usd": ob["usd"], "source": ob["source"], "basis_turns": ob["basis_turns"], "need_units": units,
                      "need_usd": round(need, 6), "guard_floor_usd": round(floor, 6),
                      "product_turn_usd": ptu, "exposure_usd": ex["usd"], "multi_round_unmeasured": unmeasured}
        lines.append(f"{name}: {units} basis units ({n_samples} samples; basis of {ob['basis_turns']} turn(s)) x max observed "
                     f"${ob['usd']:.4f} ({ob['source']}) x margin {margin:g} = ${need:.4f}; "
                     f"guard floor ${floor:.2f}; per-turn cap ${ptu}; exposure {n_turns} turns x ${ptu} = ${ex['usd']}")
        if unmeasured:
            lines.append(f"{name}: v2 MULTI-ROUND turns are UNMEASURED in this basis (declared; a residual risk for the owner)")
    if need_total > float(remaining_usd) + 1e-9:
        problems.append(f"unaffordable: sum of samples x max observed x margin = ${need_total:.4f} > remaining ${float(remaining_usd):.2f}; "
                        "the runner never shrinks k or drops items: refused")
    lines.append(f"gate: sum ${need_total:.4f} vs remaining ${float(remaining_usd):.2f}")
    lines.append(f"exposure (all configs): ${round(exp_total, 6)} vs ${float(remaining_usd):.2f}"
                 + ("; EXCEEDS it: the ledger stop and the item-interleaved order bound the run (stops early and balanced, never overspends)"
                    if exp_total > float(remaining_usd) + 1e-9 else ""))
    return {"ok": not problems, "problems": problems, "lines": lines, "configs": cfgs, "margin": margin,
            "margin_policy_min": MIN_MARGIN, "margin_override": margin_override,
            "remaining_usd": float(remaining_usd), "guard_usd": float(guard_usd), "need_usd": round(need_total, 6),
            "exposure_usd": round(exp_total, 6), "n_samples": n_samples, "n_turns": n_turns}


def check_launch_gate_file(path, sha, set_sha: str, guard_usd: float, product_turn_usd, cap_usd=None) -> dict:
    """batch 8n follow-up: a LIVE run needs a passed gate record (written by `launch-gate --write` / `interleave`), pinned
    by its sha256, for this set, this guard and this arm's stated per-turn cap. For a CAPPED plan's gate (AUDIT-1 C1) the
    run's --cap-usd may not exceed min(the gate's global cap, committed at the gate + the plan cap): a hand-run sub-run
    with a larger cap is refused even with a valid gate file."""
    if not path or not sha:
        raise Refused("live needs --launch-gate GATE.json and --launch-gate-sha256 (a passed launch gate: `launch-gate` / `interleave`)")
    if sha256_file(path) != str(sha).strip().lower():
        raise Refused("the launch gate file's sha256 is not the pinned one")
    with open(path, encoding="utf-8") as fh:
        g = json.load(fh)
    if not g.get("ok"):
        raise Refused("the launch gate REFUSED this plan: " + "; ".join(g.get("problems") or []))
    gm = g.get("margin")
    if gm is None or float(gm) < MARGIN_FLOOR or (float(gm) < MIN_MARGIN and not (g.get("margin_override") or {}).get("auth_sha256")):
        raise Refused(f"the launch gate's margin {gm} is not a recorded AUTH margin (>= {MIN_MARGIN:g}, or >= {MARGIN_FLOOR:g} with the AUTH override)")
    if g.get("set_sha256") != set_sha:
        raise Refused("the launch gate was for another set")
    if abs(float(g.get("guard_usd") or 0) - float(guard_usd)) > 1e-9:
        raise Refused(f"the launch gate's guard ${g.get('guard_usd')} is not this run's --max-usd ${float(guard_usd):.2f}")
    if product_turn_usd is None or all(abs(float(c.get("product_turn_usd") or -1) - float(product_turn_usd)) > 1e-9
                                       for c in (g.get("configs") or {}).values()):
        raise Refused("the launch gate has no config with this run's --product-turn-usd")
    if g.get("plan_cap_usd") is not None:
        allowed = round(min(float(g["global_cap_usd"]), float(g["committed_at_gate_usd"]) + float(g["plan_cap_usd"])), 6)
        if cap_usd is None or float(cap_usd) > allowed + 1e-9:
            raise Refused(f"--cap-usd {cap_usd} exceeds this plan's allowance ${allowed:.6f} (min(global cap, committed at the "
                          "gate + plan cap)): refused")
    return g


def cmd_turn_bound(a) -> int:
    """`turn-bound --config A=RUN_DIR ...`: the growth-aware worst turn per configuration, INFORMATION ONLY (batch 8n
    follow-up, joint cap policy: never a gate, never a per-turn cap). Counts and dollars only; exit 0."""
    runs = {}
    for spec in a.config:
        name, _, d = spec.partition("=")
        if not name or not d:
            raise Refused("--config takes NAME=RUN_DIR")
        with open(os.path.join(d, "manifest.json"), encoding="utf-8") as fh:
            m = json.load(fh)
        with open(os.path.join(d, "results.json"), encoding="utf-8") as fh:
            runs[name] = (m, json.load(fh))
    tb = turn_bound(runs, a.model)
    r = tb["rates_per_mtok"]
    print(f"model {tb['model']}: cache write ${r['cache_write']}/MTok, output ${r['output']}/MTok; framing {tb['framing_tokens']} tokens")
    print(f"assumptions: {tb['assumptions']}")
    print("| config | planner | flags on | items | calls | max request bytes | max_tokens | max tool bytes | W1 $ | growth G bytes/round | rounds + extra | W last $ | bound (worst turn) $ |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for n, c in tb["configs"].items():
        print(f"| {n} | {c['planner']} | {', '.join(c['flags_on']) or 'none'} | {c['items']} | {c['calls']} | {c['max_request_bytes']} | "
              f"{c['max_tokens']} | {c['max_tool_bytes']} | {c['w_call_usd']:.4f} | {c['growth_bytes']} | {c['rounds']} + {c['max_calls'] - c['rounds']} | "
              f"{c['w_last_call_usd']:.4f} | {c['bound_usd']:.4f} |")
    print(f"INFO (not a gate): the theoretical growth-aware worst turn is ${tb['worst_turn_usd']:.2f}. The launch gate is "
          "`launch-gate` (max observed per config x margin); each arm runs the AUTH's production UCT_AGENT_TURN_USD.")
    for d in a.cross_check or []:
        with open(os.path.join(d, "results.json"), encoding="utf-8") as fh:
            seen = observed_sample_max_usd(json.load(fh))
        print(f"INFO cross-check (LOWER-BOUND sanity only): dearest real sample in {os.path.basename(os.path.normpath(d))} "
              f"${seen:.4f} {'<=' if seen <= tb['worst_turn_usd'] else '>'} the growth bound ${tb['worst_turn_usd']:.2f}")
    return 0


# ══ interleave: the item-interleaved schedule (joint cap policy (4)) ═════════════════════════════
#: arguments the plan's per-arm argv may not carry: the driver sets them per sub-run (or they are retired)
INTERLEAVE_OWNED = ("--k", "--ids", "--out", "--sealed-dir", "--turn-usd", "--product-turn-usd", "--launch-gate", "--launch-gate-sha256",
                    "--budget-usd")
#: the run arguments every arm of one plan must share
INTERLEAVE_SHARED = ("set", "set_sha256", "catalog", "catalog_sha256", "mode", "max_usd", "cap_usd")


def load_plan(path: str) -> tuple[dict, str]:
    """batch 8n follow-up: the interleave PLAN (JSON): {"k", "order_seed", "remaining_usd", "ids"?: [...], "arms": {NAME:
    {"argv": [run args], "product_turn_usd": X, "observed": observed_basis spec}}, "sealed_dir"?: a sealed set's raw
    root} (arms in run order). → (plan, sha256). batch 8n margin override: the margin is NOT a plan key (it is the AUTH's
    --gate-margin); "order_seed" (an int, in the plan the AUTH pins) fixes the item order before launch (item_order)."""
    with open(path, encoding="utf-8") as fh:
        plan = json.load(fh)
    if "margin" in plan:
        raise Refused("plan: \"margin\" is retired: the margin is the AUTH's --gate-margin (launch-gate / interleave)")
    if not isinstance(plan.get("order_seed"), int) or isinstance(plan.get("order_seed"), bool) or plan["order_seed"] < 0:
        raise Refused("plan: \"order_seed\" (a non-negative int, recorded in the AUTH before launch) is required: it fixes the item order")
    if not isinstance(plan.get("arms"), dict) or len(plan["arms"]) < 2:
        raise Refused("plan: \"arms\" needs two or more configs")
    if int(plan.get("k") or 0) not in (1, 2, 3):
        raise Refused("plan: \"k\" takes 1, 2 or 3")
    for name, arm in plan["arms"].items():
        argv = [str(x) for x in arm.get("argv") or []]
        owned = [x for x in argv if x.split("=", 1)[0] in INTERLEAVE_OWNED]
        if owned:
            raise Refused(f"plan: arm {name}'s argv carries {owned}: the driver sets them (and --turn-usd is retired)")
    return plan, sha256_file(path)


def plan_runs(plan: dict) -> dict:
    """Each arm's argv parsed by the run parser; the shared arguments must agree. → {name: Namespace}."""
    ns = {name: RUN_PARSER.parse_args(["run"] + [str(x) for x in arm["argv"]] + ["--out", "_"]) for name, arm in plan["arms"].items()}
    first = next(iter(ns.values()))
    for name, n in ns.items():
        diff = [k for k in INTERLEAVE_SHARED if getattr(n, k) != getattr(first, k)]
        if diff:
            raise Refused(f"plan: arm {name} differs from the first arm in {diff} (one set, mode, guard and cap for every arm)")
    return ns


def plan_items(ns0) -> tuple[list, dict]:
    catalog = load_catalog(ns0.catalog, ns0.catalog_sha256)
    doc, set_sha = load_set(ns0.set, ns0.set_sha256, catalog)
    return doc, set_sha


def item_order(items: list, seed: int) -> list:
    """batch 8n margin override (joint condition 4): the interleave's item order, a SEEDED shuffle of the plan's items.
    Deterministic for a seed; never by set position, turn count, cost or any other property of an item."""
    import random
    ids = [it["id"] for it in items]
    random.Random(int(seed)).shuffle(ids)
    return ids


def item_sets(results: list, items: list, sealed: bool) -> dict:
    """batch 8n margin override (joint condition 5): which items ran (scored PASS / FAIL or any status but NOT_RUN) and
    which did not, with counts per family. A sealed set: set positions (#n), never ids."""
    pos = {it["id"]: n for n, it in enumerate(items)}
    fam = {it["id"]: it.get("family") or "-" for it in items}
    out = {}
    for key, rows in (("ran", [r for r in results if r.get("status") != "NOT_RUN"]), ("not_run", [r for r in results if r.get("status") == "NOT_RUN"])):
        fams: dict = {}
        for r in rows:
            fams[fam.get(r["id"], "-")] = fams.get(fam.get(r["id"], "-"), 0) + 1
        out[key] = {"count": len(rows), "families": dict(sorted(fams.items())),
                    "items": [f"#{pos[r['id']]}" for r in rows if r["id"] in pos] if sealed else [r["id"] for r in rows]}
    return out


def ledger_committed_now(ns0) -> float:
    """batch 8n two-plan split: the ledger's committed spend NOW (live: read-only ledger status; otherwise the stub's
    --assume-committed, else 0). Read at each plan's launch, so plan 2's gate and cap see what plan 1 really left."""
    if ns0.mode == "live":
        from tools import agent_eval_ledger as _led
        return float(_led.Ledger(readonly=True).status()["committed_usd"])
    return float(getattr(ns0, "assume_committed", None) or 0.0)


def plan_cap_of(plan: dict):
    """batch 8n two-plan split: the plan's FIXED cap ("plan_cap_usd"), or None (a single plan, as before)."""
    c = plan.get("plan_cap_usd")
    if c is None:
        return None
    if not isinstance(c, (int, float)) or isinstance(c, bool) or not c > 0:
        raise Refused("plan: \"plan_cap_usd\" must be a positive number")
    if plan.get("remaining_usd") is not None and abs(float(plan["remaining_usd"]) - float(c)) > 1e-9:
        raise Refused("plan: \"remaining_usd\" and \"plan_cap_usd\" disagree (a capped plan's gate budget IS its cap)")
    return float(c)


def plan_gate(plan: dict, ns: dict, doc: dict, set_sha: str, margin_rec: dict, committed=None) -> dict:
    ids = plan.get("ids")
    items = [it for it in doc["items"] if ids is None or it["id"] in set(ids)]
    if ids is not None:
        select_ids(",".join(ids), doc)
    k = int(plan["k"])
    first = next(iter(ns.values()))
    arms = {name: {"planner": ns[name].arm, "product_turn_usd": arm.get("product_turn_usd"), "observed": arm.get("observed")}
            for name, arm in plan["arms"].items()}
    cap = plan_cap_of(plan)
    budget = plan.get("remaining_usd", 0) if cap is None else cap
    inert = []
    for name, nsa in ns.items():
        root_ = os.path.abspath(nsa.product_root) if getattr(nsa, "product_root", None) else REPO
        inert += [f"{name}: {p}" for p in check_flag_readers(root_, list(_flag_pairs(arm_server_flags(nsa))))]
    g = launch_gate(arms, len(items) * k, sum(len(it["turns"]) for it in items) * k, margin_rec["value"],
                    budget, first.max_usd, margin_override=margin_rec["override"],
                    item_turns=[len(it["turns"]) for it in items], k=k)
    g["set_sha256"], g["order_seed"], g["margin_record"] = set_sha, plan["order_seed"], margin_rec
    # C2 (AUDIT-1 (c), corrected): the SEEDED item order, written into the pre-launch gate record so the AUDITs can read at
    # freeze which items an early stop would cut: set positions (#n) and each one's turn count, in run order; never ids
    pos = {it["id"]: n for n, it in enumerate(items)}
    order = item_order(items, plan["order_seed"])
    g["item_order_positions"] = [pos[i] for i in order]
    g["item_turns_in_order"] = [len(items[pos[i]]["turns"]) for i in order]
    g["lines"].append(f"seeded order (seed {plan['order_seed']}): positions {g['item_order_positions']}; turns in that order "
                      f"{g['item_turns_in_order']}")
    if inert:
        g["problems"] += [f"flag with no reader at the product root: {p}" for p in inert]
        g["ok"] = False
    if cap is not None:
        # batch 8n two-plan split (AUDIT-1 (a)(b), AUDIT-2): a FIXED per-plan cap, AND the global ledger room (the shared
        # --cap-usd minus what is committed NOW) must cover this plan's gate need: asserted here, at this plan's launch
        committed = ledger_committed_now(first) if committed is None else float(committed)
        room = round(float(first.cap_usd) - committed, 6)
        base = sum(c["need_units"] * c["observed_max_usd"] for c in g["configs"].values())     # the need at margin 1
        g.update(plan_cap_usd=cap, global_cap_usd=float(first.cap_usd), committed_at_gate_usd=round(committed, 6),
                 global_room_usd=room, plan_margin_effective=round(cap / base, 4) if base > 0 else None)
        g["lines"].append(f"plan cap ${cap:.2f} (fixed); global ledger room ${room:.4f} (cap ${float(first.cap_usd):.4f} - committed "
                          f"${committed:.4f}); per-plan effective margin {g['plan_margin_effective']} (cap / max-observed need)")
        if g["need_usd"] > room + 1e-9:
            g["problems"].append(f"global ledger room ${room:.4f} < this plan's gate need ${g['need_usd']:.4f}: refused")
            g["ok"] = False
    return g


def cmd_launch_gate(a) -> int:
    """`launch-gate PLAN.json [--write GATE.json]`: prints the gate (counts and dollars only); exit 1 when it REFUSES."""
    plan, plan_sha = load_plan(a.plan)
    margin_rec = resolve_gate_margin(getattr(a, "gate_margin", None), getattr(a, "margin_override_auth", None),
                                     getattr(a, "margin_override_auth_sha256", None))
    ns = plan_runs(plan)
    doc, set_sha = plan_items(next(iter(ns.values())))
    g = plan_gate(plan, ns, doc, set_sha, margin_rec)
    g["plan_sha256"] = plan_sha
    for ln in g["lines"]:
        print(ln)
    for p in g["problems"]:
        print(f"LAUNCH GATE REFUSED: {p}")
    print("launch gate: " + ("OK (exit 0)" if g["ok"] else "REFUSED (exit 1): do not launch; never shrink k or drop items"))
    if a.write:
        with open(a.write, "w", encoding="utf-8") as fh:
            json.dump(g, fh, indent=1)
        print(f"gate record {a.write} sha256 {sha256_file(a.write)}")
    return 0 if g["ok"] else 1


def interleave_schedule(arm_names: list, item_ids: list, k: int) -> list:
    """The PASS-MAJOR, item-interleaved order: pass 1 = for each item, every arm; then pass 2 the same; then pass 3 (k = 3).
    Every item's sample s runs before any item's sample s + 1, so a stop costs only samples of the LAST pass, never an item
    (EVAL9 S' (c), pinned): a stop at any point leaves passes 1..s-1 complete and balanced in every arm."""
    return [(s, iid, arm) for s in range(1, k + 1) for iid in item_ids for arm in arm_names]


def balanced_samples(done: dict, arm_names: list, item_ids: list) -> dict:
    """{item: m}: the samples of each item complete in EVERY arm (done[(arm, item)] = samples done, in order)."""
    return {iid: min(done.get((arm, iid), 0) for arm in arm_names) for iid in item_ids}


def _not_run_row(it: dict, why: str) -> dict:
    return {"id": it["id"], "family": it.get("family"), "status": "NOT_RUN", "dims": {d: "not-scored" for d in DIMENSIONS},
            "why": [why], "route": [], "start_sha256": None,
            "measured": {"model_calls": 0, "usd": 0, "tokens": {"input": 0, "cache_read": 0, "cache_write": 0, "output": 0},
                         "request_bytes": 0, "model_ms": 0, "panel_ms": 0, "first_ms": [], "call_keys": [], "call_fps": [],
                         "call_planner": [], "server_turns": [], "server_signals": [], "rail_signals": []}}


def merge_arm(sub: list, items: list, m_of: dict, k: int, partial: bool, sealed: bool = False) -> tuple[dict, list]:
    """One arm's sub-runs [(sample, item id, manifest, results)] → ONE run (manifest, results) over the plan's items,
    each item aggregated over its BALANCED samples 1..m (aggregate_samples); m = 0 → NOT_RUN (the schedule stopped)."""
    rows_of: dict = {}
    for s, iid, _m, rs in sub:
        for r in rs:
            if r["id"] == iid:
                rows_of.setdefault(iid, {})[s] = {**r, "sample": s}
    results = []
    for it in items:
        m = m_of.get(it["id"], 0)
        rows = [rows_of.get(it["id"], {}).get(s) for s in range(1, m + 1)]
        if m == 0 or any(r is None for r in rows):
            results.append(_not_run_row(it, "not run: the interleaved schedule stopped before this item ran in every arm"))
            continue
        agg = aggregate_samples(rows, m)[0] if m > 1 else {key: v for key, v in rows[0].items() if key != "sample"}
        if m < k:
            agg["balanced_samples"] = f"{m}/{k}"
        results.append(agg)
    mans = [x[2] for x in sub]
    base = dict(mans[0])
    base.update(items=[it["id"] for it in items], k=k,
                spent_usd=round(sum(m_.get("spent_usd") or 0 for m_ in mans), 6),
                stopped=next((m_.get("stopped") for m_ in mans if m_.get("partial")), None),
                partial=partial, ids_run=[it["id"] for it in items if m_of.get(it["id"], 0) >= 1],
                start_fingerprints={r["id"]: r.get("start_sha256") for r in results}, cap_hits=cap_hit_summary(results),
                interleaved={"subruns": len(sub), "balanced_samples": {it["id"]: m_of.get(it["id"], 0) for it in items},
                             # EVAL9 S': this arm's samples RUN per item; any beyond the balanced count is a REPORTED remainder
                             "samples_run": {it["id"]: len(rows_of.get(it["id"], {})) for it in items}},
                item_sets=item_sets(results, items, sealed))
    base["arm"] = {**(base.get("arm") or {}), "k": k}
    ex = dict(base.get("exposure") or {})
    if ex:
        ex["turns"] = sum(len(it["turns"]) for it in items) * k
        ex["usd"] = round(ex["turns"] * float(ex["product_turn_usd"]), 6) if ex.get("product_turn_usd") is not None else None
        base["exposure"] = ex
    return base, results


def cmd_interleave(a) -> int:
    """`interleave PLAN.json --out DIR`: runs the plan ITEM-INTERLEAVED, one sub-run per (sample, item, arm) with
    --k 1 --ids ITEM (so --max-usd is a true PER-SAMPLE guard), in interleave_schedule order. A live plan runs only after
    the launch gate passes (written to DIR/launch_gate.json, pinned into every sub-run). A ledger / total stop or a
    refused sub-run ends the schedule: the run is PARTIAL and every arm is merged over the BALANCED samples only. A
    runner-guard stop is a result (FAILED + product finding) and the schedule goes on. Writes DIR/<arm>/{manifest,
    results}.json + report.md (each a normal run for `compare`), DIR/interleave.json and DIR/interleave.md."""
    import subprocess as _sp
    plan, plan_sha = load_plan(a.plan)
    ns = plan_runs(plan)
    ns0 = next(iter(ns.values()))
    doc, set_sha = plan_items(ns0)
    ids = plan.get("ids")
    items = [it for it in doc["items"] if ids is None or it["id"] in set(ids)]
    k = int(plan["k"])
    out = os.path.abspath(a.out)
    if os.path.isdir(out) and os.listdir(out):
        raise Refused(f"{out} is not empty")
    os.makedirs(out, exist_ok=True)
    arm_names = list(plan["arms"])
    gate = None
    order = item_order(items, plan["order_seed"])
    if ns0.mode == "live" or any((arm.get("observed") or {}) for arm in plan["arms"].values()):
        margin_rec = resolve_gate_margin(getattr(a, "gate_margin", None), getattr(a, "margin_override_auth", None),
                                         getattr(a, "margin_override_auth_sha256", None))
        gate = plan_gate(plan, ns, doc, set_sha, margin_rec)
        gate["plan_sha256"] = plan_sha
        gpath = os.path.join(out, "launch_gate.json")
        with open(gpath, "w", encoding="utf-8") as fh:
            json.dump(gate, fh, indent=1)
        for ln in gate["lines"]:
            print(ln)
        # batch 8n two-plan split: a CAPPED plan (interleave-plans) is refused on its gate in every mode
        if not gate["ok"] and (ns0.mode == "live" or plan_cap_of(plan) is not None):
            for p in gate["problems"]:
                print(f"LAUNCH GATE REFUSED: {p}")
            raise Refused("the launch gate refused the plan: nothing was run: " + "; ".join(gate["problems"]))
    # batch 8n two-plan split: a capped plan's sub-runs get --cap-usd = min(the shared global cap, committed at THIS plan's
    # launch + its fixed cap): the plan can never spend past its own cap, and its cap never depends on another plan's spend
    pcap = plan_cap_of(plan)
    eff_cap = None
    if pcap is not None:
        c0 = (gate or {}).get("committed_at_gate_usd")
        c0 = ledger_committed_now(ns0) if c0 is None else c0
        eff_cap = round(min(float(ns0.cap_usd), c0 + pcap), 6)
    log, done, stop = [], {}, None
    for s, iid, arm in interleave_schedule(arm_names, order, k):
        idx = next(i for i, it in enumerate(items) if it["id"] == iid)
        d = os.path.join(out, arm, f"s{s}", f"{idx:03d}")
        argv = [sys.executable, SELF, "run", *[str(x) for x in plan["arms"][arm]["argv"]], "--k", "1", "--ids", iid, "--out", d]
        if plan.get("sealed_dir"):                # a sealed set: each sub-run's raw output in its own dir under the root
            argv += ["--sealed-dir", os.path.join(plan["sealed_dir"], arm, f"s{s}", f"{idx:03d}")]
        if plan["arms"][arm].get("product_turn_usd") is not None:
            argv += ["--product-turn-usd", str(plan["arms"][arm]["product_turn_usd"])]
        if plan.get("remaining_usd") is not None:
            argv += ["--budget-usd", str(plan["remaining_usd"])]
        if eff_cap is not None:
            argv += ["--cap-usd", f"{eff_cap:.6f}"]
        if ns0.mode == "live":
            argv += ["--launch-gate", gpath, "--launch-gate-sha256", sha256_file(gpath)]
        rc = _sp.run(argv, cwd=REPO).returncode
        man = None
        if os.path.exists(os.path.join(d, "manifest.json")):
            with open(os.path.join(d, "manifest.json"), encoding="utf-8") as fh:
                man = json.load(fh)
        kind = ("refused" if rc != 0 or man is None else "ledger_stop" if man.get("partial")
                else "guard" if (man.get("cap_hits") or {}).get("guard_findings") else "ok")
        log.append({"sample": s, "item_index": idx, "arm": arm, "rc": rc, "kind": kind})
        if kind in ("refused", "ledger_stop"):
            stop = {"sample": s, "item_index": idx, "arm": arm, "kind": kind}
            break
        done[(arm, iid)] = done.get((arm, iid), 0) + 1
    m_of = balanced_samples(done, arm_names, [it["id"] for it in items])
    partial = stop is not None or any(m < k for m in m_of.values())
    pos_of = {it["id"]: n for n, it in enumerate(items)}
    summary = {"plan_sha256": plan_sha, "set_sha256": set_sha, "order": "item-interleaved (each pass: every item, every arm in "
               + ", ".join(arm_names) + ")", "order_seed": plan["order_seed"], "item_order": [pos_of[i] for i in order],
               "k": k, "partial": partial, "stop": stop, "schedule": log, "plan_cap_usd": pcap, "sub_run_cap_usd": eff_cap,
               "balanced_samples": {str(i): m_of[it["id"]] for i, it in enumerate(items)}, "gate": gate, "arms": {}}
    lines = [f"# interleaved run: {len(items)} items x k {k} x {len(arm_names)} configs, item-interleaved", ""]
    if partial:
        lines += [f"**PARTIAL: the schedule stopped ({stop['kind']} at pass {stop['sample']}, item #{stop['item_index']}, arm "
                  f"{stop['arm']})**" if stop else "**PARTIAL**", "every arm is merged over the SAME balanced samples per item", ""]
    for arm in arm_names:
        sub = []
        for e in log:
            if e["arm"] != arm or e["kind"] in ("refused", "ledger_stop"):
                continue
            d = os.path.join(out, arm, f"s{e['sample']}", f"{e['item_index']:03d}")
            with open(os.path.join(d, "manifest.json"), encoding="utf-8") as fh:
                m_ = json.load(fh)
            with open(os.path.join(d, "results.json"), encoding="utf-8") as fh:
                sub.append((e["sample"], items[e["item_index"]]["id"], m_, json.load(fh)))
        if not sub:
            summary["arms"][arm] = {"subruns": 0}
            continue
        sealed = doc["visibility"] == "sealed"
        man, res = merge_arm(sub, items, m_of, k, partial, sealed)
        if stop is not None:
            man["partial"] = True
        man["order_seed"] = plan["order_seed"]
        man["launch_gate_margin"] = (gate or {}).get("margin_record")
        with open(os.path.join(out, arm, "manifest.json"), "w", encoding="utf-8") as fh:
            json.dump(man, fh, indent=1, ensure_ascii=False)
        with open(os.path.join(out, arm, "results.json"), "w", encoding="utf-8") as fh:
            json.dump(res, fh, indent=1, ensure_ascii=False)
        with open(os.path.join(out, arm, "report.md"), "w", encoding="utf-8") as fh:
            fh.write(render(man, res, set_sha, sealed))
        ch = man["cap_hits"]
        summary["arms"][arm] = {"subruns": len(sub), "spent_usd": man["spent_usd"], "cap_hits": ch, "exposure": man.get("exposure")}
        lines.append(f"{arm}: {len(sub)} sub-runs, spent ${man['spent_usd']}; product turn-cap items {ch['product_cap_items']} "
                     f"(codes {ch['codes'] or 'none'}); runner-guard FAILED {len(ch['guard_findings'])}"
                     + (f" (product findings: {', '.join(ch['guard_findings'])})" if ch["guard_findings"] else "")
                     + (f"; exposure ${man['exposure']['usd']}" if man.get("exposure") else "")
                     + f"; items ran {man['item_sets']['ran']['count']}, not run {man['item_sets']['not_run']['count']}"
                     + (f" (families {man['item_sets']['not_run']['families']})" if man['item_sets']['not_run']['count'] else ""))
    if gate:
        lines += [""] + gate["lines"]
    with open(os.path.join(out, "interleave.json"), "w", encoding="utf-8") as fh:
        json.dump(summary, fh, indent=1)
    with open(os.path.join(out, "interleave.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    print("\n".join(lines))
    return 0 if stop is None else 1


def plan_family_check(plans: list) -> None:
    """batch 8n two-plan split: the plans of one eval share EVERYTHING but the set: the order_seed, the arm names and each
    arm's argv apart from --set / --set-sha256, product_turn_usd and observed; and each carries a fixed plan_cap_usd."""
    def strip(argv):
        out, skip = [], False
        for x in argv:
            if skip:
                skip = False
                continue
            if str(x) in ("--set", "--set-sha256"):
                skip = True
                continue
            out.append(str(x))
        return out
    p0 = plans[0]
    for n, p in enumerate(plans[1:], 2):
        if p["order_seed"] != p0["order_seed"]:
            raise Refused(f"plans: plan {n}'s order_seed differs from plan 1's (one seed, recorded before launch)")
        if list(p["arms"]) != list(p0["arms"]):
            raise Refused(f"plans: plan {n}'s arms differ from plan 1's")
        for name in p0["arms"]:
            a0, a1 = p0["arms"][name], p["arms"][name]
            if strip(a0.get("argv") or []) != strip(a1.get("argv") or []) or a0.get("product_turn_usd") != a1.get("product_turn_usd") \
                    or a0.get("observed") != a1.get("observed"):
                raise Refused(f"plans: plan {n} arm {name} differs from plan 1 beyond the set (flags, guard, cap, basis)")
    for n, p in enumerate(plans, 1):
        if plan_cap_of(p) is None:
            raise Refused(f"plans: plan {n} has no fixed plan_cap_usd")
    plan_k_check(plans)


def plan_k_check(plans: list) -> None:
    """EVAL9 S' (12-10, both AUDITs' GO-(c); REPLACES the AUDIT-2 M25 rule "every plan has the same k"): each plan's k is
    DECLARED, in the AUTH/spec and in every plan as `declared_ks` (one k per plan, in plan order) and `declared_total_usd`
    (the plan caps' sum). Refused: a plan without the declaration or with a different one; a plan whose k is not the k
    declared for ITS position; caps whose sum is not the declared total; an arm that carries its own k different from its
    plan's (inside a plan every arm gets the same k: the schedule is one k per plan)."""
    d0 = (plans[0].get("declared_ks"), plans[0].get("declared_total_usd"))
    for n, p in enumerate(plans, 1):
        ks, tot = p.get("declared_ks"), p.get("declared_total_usd")
        if not isinstance(ks, list) or len(ks) != len(plans) or tot is None:
            raise Refused(f"plans: plan {n} has no k declaration for {len(plans)} plans (declared_ks + declared_total_usd)")
        if (ks, tot) != d0:
            raise Refused(f"plans: plan {n}'s k declaration differs from plan 1's")
        if int(p["k"]) != int(ks[n - 1]):
            raise Refused(f"plans: plan {n} runs k {p['k']} but its declared k is {ks[n - 1]}")
        for name, arm in p["arms"].items():
            if arm.get("k") is not None and int(arm["k"]) != int(p["k"]):
                raise Refused(f"plans: plan {n} arm {name} has k {arm['k']}, not its plan's k {p['k']} (one k per plan)")
    total = round(sum(plan_cap_of(p) for p in plans), 6)
    if abs(total - float(d0[1])) > 1e-9:
        raise Refused(f"plans: the plan caps sum ${total:.2f}, not the declared total ${float(d0[1]):.2f}")


def combine_plans(entries: list, sealed: bool) -> dict:
    """batch 8n two-plan split: each set separately AND pooled, per config. Within a plan every config already holds the
    same completed items (balanced merge); pooled states how many items each set contributed. A skipped plan is listed."""
    per, pooled = [], {}
    for e in entries:
        row = {"plan": e["plan"], "status": e["status"], "why": e.get("why"), "configs": {}}
        for arm, (man, res) in (e.get("arms") or {}).items():
            done_ = [r for r in res if r.get("status") != "NOT_RUN"]
            il = man.get("interleaved") or {}
            bal, run_ = il.get("balanced_samples") or {}, il.get("samples_run") or {}
            k_ = int((man.get("arm") or {}).get("k") or man.get("k") or 1)
            row["k"] = k_
            row["configs"][arm] = {"items_ran": len(done_), "not_run": len(res) - len(done_),
                                   # EVAL9 S': samples SCORED (balanced across the arms), whether the plan's last pass completed for
                                   # every item, and the unbalanced remainder (run, never scored as balance)
                                   "samples_scored": sum(bal.values()), "last_pass_complete": bool(bal) and all(v >= k_ for v in bal.values()),
                                   "unbalanced_remainder": sum(max(0, run_.get(i, 0) - bal.get(i, 0)) for i in run_),
                                   "pass": sum(1 for r in done_ if r.get("status") == "PASS"),
                                   "fail": sum(1 for r in done_ if r.get("status") == "FAIL"), "partial": bool(man.get("partial")),
                                   "families_ran": (man.get("item_sets") or {}).get("ran", {}).get("families")}
            p = pooled.setdefault(arm, {"items_ran": 0, "pass": 0, "fail": 0, "from_plans": {}})
            p["items_ran"] += len(done_)
            p["pass"] += row["configs"][arm]["pass"]
            p["fail"] += row["configs"][arm]["fail"]
            p["from_plans"][e["plan"]] = len(done_)
        ran = {c["items_ran"] for c in row["configs"].values()}
        row["equal_item_sets"] = len(ran) <= 1
        row["v2_planned"] = v2_planned_view(e.get("arms") or {}, sealed)
        vp = row["v2_planned"]
        if vp:
            for arm, c in vp["configs"].items():
                p = pooled.setdefault(arm, {})
                q = p.setdefault("v2_planned", {"items": 0, "pass": 0, "fail": 0, "dropped": 0})
                for k_ in ("items", "pass", "fail"):
                    q[k_] += c[k_]
                q["dropped"] += vp["dropped"]
        per.append(row)
    return {"plans": per, "pooled": pooled, "sealed": sealed}


def v2_planned_view(arms: dict, sealed: bool):
    """batch 8n (12-10; AUDIT-1 (c), AUDIT-2 (c)): C as master ships answers some turns on the LEGACY FAST PATHS (no v2 plan).
    The comparison is ALSO given restricted to the items the v2 arm actually PLANNED (reach OK: every turn a v2 planner
    call). An item dropped from C is dropped from EVERY config: one item set, the same for A, B and C, and the drops are
    counted. Sealed: counts only. None when no arm is planner v2."""
    v2 = [arm for arm, (man, _res) in arms.items() if (man.get("arm") or {}).get("planner") == "v2"]
    if len(v2) != 1:
        return None
    _m, res_v2 = arms[v2[0]]
    ran = {r["id"] for r in res_v2 if r.get("status") != "NOT_RUN"}
    for arm, (_m2, res) in arms.items():
        ran &= {r["id"] for r in res if r.get("status") != "NOT_RUN"}
    keep = {r["id"] for r in res_v2 if r["id"] in ran and reach_of(r, "v2")["reach"] == "OK"}
    out = {"v2_arm": v2[0], "items_completed": len(ran), "items": len(keep), "dropped": len(ran) - len(keep), "configs": {}}
    for arm, (_m2, res) in arms.items():
        sel = [r for r in res if r["id"] in keep]
        out["configs"][arm] = {"items": len(sel), "pass": sum(1 for r in sel if r.get("status") == "PASS"),
                               "fail": sum(1 for r in sel if r.get("status") == "FAIL")}
    if not sealed:
        out["dropped_ids"] = sorted(ran - keep)
    return out


def combined_lines(comb: dict) -> list:
    lines = ["# EVAL9 plans: each set separately, then pooled (per config: only the items every config completed)", ""]
    for p in comb["plans"]:
        head = f"## plan {p['plan']}: {p['status'].upper()}" + (f": {p['why']}" if p.get("why") else "")
        lines += [head + ("  **PARTIAL**" if any(c["partial"] for c in p["configs"].values()) else "")]
        for arm, c in p["configs"].items():
            if "samples_scored" in c:
                lines.append(f"- {arm}: k {p.get('k')}; samples scored {c['samples_scored']}; pass {p.get('k')} complete for every item: "
                             f"{'YES' if c['last_pass_complete'] else 'NO'}; unbalanced remainder (reported, not scored) {c['unbalanced_remainder']}")
            lines.append(f"- {arm}: items ran {c['items_ran']} (not run {c['not_run']}); PASS {c['pass']}, FAIL {c['fail']}"
                         + (f"; families {c['families_ran']}" if c.get("families_ran") else ""))
        vp = p.get("v2_planned")
        if vp:
            lines.append(f"- restricted to the items {vp['v2_arm']} (v2) PLANNED: {vp['items']} of {vp['items_completed']} completed "
                         f"(dropped from EVERY config: {vp['dropped']}, a legacy fast path took a turn)")
            for arm, c in vp["configs"].items():
                lines.append(f"  - {arm}: items {c['items']}; PASS {c['pass']}, FAIL {c['fail']}")
        lines.append("")
    lines.append("## pooled (per ITEM: each item counts once, scored over its balanced samples; never per sample)")
    for arm, c in comb["pooled"].items():
        lines.append(f"- {arm}: items {c['items_ran']} = " + " + ".join(f"plan {k_} {v}" for k_, v in c["from_plans"].items())
                     + f"; PASS {c['pass']}, FAIL {c['fail']}")
        if c.get("v2_planned"):
            q = c["v2_planned"]
            lines.append(f"  - restricted to v2-planned items: items {q['items']} (dropped {q['dropped']}); PASS {q['pass']}, FAIL {q['fail']}")
    skipped = [p for p in comb["plans"] if p["status"] == "skipped"]
    if skipped:
        lines += ["", "**SKIPPED PLANS (reported, never silent): " + "; ".join(f"plan {p['plan']}: {p['why']}" for p in skipped) + "**"]
    return lines


def cmd_interleave_plans(a) -> int:
    """`interleave-plans PLAN1 PLAN2 ... --out DIR`: the plans IN ORDER, each item-interleaved under its own launch gate
    and FIXED cap (the global --cap-usd shared). A PARTIAL plan never stops the next: each plan runs when its own gate
    (with the global ledger room re-read at its launch) passes; a plan whose gate refuses is SKIPPED and reported. Writes
    DIR/planN/... (each an `interleave` output) and DIR/combined.{json,md} (per set and pooled). Exit 0 only when every
    plan completed."""
    loaded = [load_plan(p)[0] for p in a.plans]
    plan_family_check(loaded)
    ns0 = next(iter(plan_runs(loaded[0]).values()))
    room0 = float(ns0.cap_usd) - ledger_committed_now(ns0)
    total = sum(plan_cap_of(p) for p in loaded)
    if total > room0 + 1e-9:
        raise Refused(f"plans: the fixed plan caps sum ${total:.2f} > the global ledger room ${room0:.4f} at launch")
    out = os.path.abspath(a.out)
    if os.path.isdir(out) and os.listdir(out):
        raise Refused(f"{out} is not empty")
    os.makedirs(out, exist_ok=True)
    entries = []
    for n, path in enumerate(a.plans, 1):
        d = os.path.join(out, f"plan{n}")
        sub_a = argparse.Namespace(plan=path, out=d, gate_margin=a.gate_margin, margin_override_auth=a.margin_override_auth,
                                   margin_override_auth_sha256=a.margin_override_auth_sha256)
        try:
            rc = cmd_interleave(sub_a)
            e = {"plan": n, "status": "complete" if rc == 0 else "partial"}
        except Refused as ex:
            e = {"plan": n, "status": "skipped", "why": str(ex)}
        if e["status"] != "skipped":
            arms = {}
            for arm in loaded[n - 1]["arms"]:
                mp, rp = os.path.join(d, arm, "manifest.json"), os.path.join(d, arm, "results.json")
                if os.path.exists(mp) and os.path.exists(rp):
                    with open(mp, encoding="utf-8") as fh:
                        m_ = json.load(fh)
                    with open(rp, encoding="utf-8") as fh:
                        arms[arm] = (m_, json.load(fh))
            e["arms"] = arms
        entries.append(e)
    sealed = any(((e.get("arms") or {}) and next(iter(e["arms"].values()))[0].get("visibility") == "sealed") for e in entries)
    comb = combine_plans(entries, sealed)
    comb["fixed_plan_caps_usd"] = [plan_cap_of(p) for p in loaded]
    with open(os.path.join(out, "combined.json"), "w", encoding="utf-8") as fh:
        json.dump(comb, fh, indent=1)
    lines = combined_lines(comb)
    with open(os.path.join(out, "combined.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    print("\n".join(lines))
    return 0 if all(e["status"] == "complete" for e in entries) else 1


REACH_STATUSES = ("OK", "INTERCEPTED", "FAST_PATH_ONLY", "V1_FALLBACK", "WRONG_PLANNER", "NO_RECORD")


def reach_of(r: dict, arm: str) -> dict:
    """batch 8n (AUDIT-2 F5): EVERY sample is screened (k > 1: `sample_routes`); the item's reach is its WORST sample's
    (any non-OK sample makes the item non-OK), and `route_differs` says whether the samples' routes differ.
    """
    samples = r.get("sample_routes")
    if not samples:
        return {**_reach_one(r.get("route") or [], (r.get("measured") or {}).get("call_planner") or [], arm), "route_differs": False}
    each = [_reach_one(x.get("route") or [], x.get("call_planner") or [], arm) for x in samples]
    worst = next((e for s_ in REACH_STATUSES[1:] for e in each if e["reach"] == s_), each[0])
    sig = lambda x: [(t.get("path"), bool(t.get("model_calls"))) for t in x.get("route") or []]  # noqa: E731
    return {**worst, "samples": [e["reach"] for e in each], "route_differs": any(sig(x) != sig(samples[0]) for x in samples[1:])}


def _reach_one(route: list, call_planner: list, arm: str) -> dict:
    """batch 8n: the planner-reach of ONE sample: which planner its model calls served (planner_call v1 / v2), and
    every turn a fast path / reader / shortcut answered BEFORE any model call (a turn with model_calls 0 = INTERCEPTED).
      OK             every turn made a model call and every planner call is the arm's planner
      INTERCEPTED    some turn (not all) made no model call: a shortcut took it
      FAST_PATH_ONLY no planner call at all in the item
      V1_FALLBACK    a v1 plan call in a v2 arm;  WRONG_PLANNER: a v2 call in a v1 arm
      NO_RECORD      the panel recorded no turn (HARNESS_ERROR / NOT_RUN before turn 1)"""
    kinds = [c.get("planner_call") for c in call_planner or []]
    planners = sorted({k for k in kinds if k in ("v1", "v2")})
    cut = [i for i, t in enumerate(route, 1) if not t.get("model_calls")]
    if not route:
        st = "NO_RECORD"
    elif arm == "v2" and "v1" in planners:
        st = "V1_FALLBACK"
    elif arm == "v1" and "v2" in planners:
        st = "WRONG_PLANNER"
    elif not planners:
        st = "FAST_PATH_ONLY"
    elif cut:
        st = "INTERCEPTED"
    else:
        st = "OK"
    return {"reach": st, "planners": planners, "turns": len(route), "turns_intercepted": cut,
            "paths": [t.get("path") for t in route],
            # EVAL9 S': turns on which #4562's v2Owns read true; turns that found the browser NL-1 key set (must be 0)
            "turns_v2_yield": sum(1 for t in route if t.get("v2_yield")),
            "turns_nl1_local_set": sum(1 for t in route if t.get("nl1_local") is not None)}


def reach_screen(results: list, arm: str, sealed: bool) -> dict:
    """batch 8n: the planner-reach screen of one run (one configuration). Every item: reach_of. A SEALED set: COUNTS only
    (no id, no path per item). The screen passes when every item is OK (the intended planner, no shortcut interception)."""
    rows = {r["id"]: reach_of(r, arm) for r in results}
    # batch 8n (12-10, AUDIT-2 (d)): the share of turns the arm's PLANNER planned (a fast-path / reader turn, or any turn of an
    # item no planner call served, is not planned)
    planned = sum(v["turns"] - len(v["turns_intercepted"]) for v in rows.values() if v["reach"] in ("OK", "INTERCEPTED"))
    total = sum(v["turns"] for v in rows.values())
    summary = {"arm": arm, "items": len(rows), **{s_: sum(1 for v in rows.values() if v["reach"] == s_) for s_ in REACH_STATUSES},
               "turns_planned": planned, "planned_turn_share": round(planned / total, 4) if total else None,
               "turns": total, "turns_intercepted": sum(len(v["turns_intercepted"]) for v in rows.values()),
               "sample_route_differs": sum(1 for v in rows.values() if v.get("route_differs")),
               "turns_v2_yield": sum(v.get("turns_v2_yield", 0) for v in rows.values()),
               "turns_nl1_local_set": sum(v.get("turns_nl1_local_set", 0) for v in rows.values()),
               # EVAL9 S' (owner O-2): RS on the OUTGOING model requests of this run (counts only)
               **{f"rs_wire_{k}": v for k, v in rs_wire_totals(results).items()},
               "pass": all(v["reach"] == "OK" for v in rows.values()) and bool(rows)}
    return {"summary": summary, **({} if sealed else {"items": rows})}


def reach_lines(rs: dict) -> list:
    s_ = rs["summary"]
    lines = ["## Planner-reach screen (free; which planner each turn reached, and shortcut interception)", "",
             f"arm {s_['arm']}: items {s_['items']} = " + " + ".join(f"{k} {s_[k]}" for k in REACH_STATUSES)
             + f"; turns {s_['turns']}, intercepted before any model call {s_['turns_intercepted']}; "
             + f"turns the planner planned {s_.get('turns_planned', '-')} (share {s_.get('planned_turn_share', '-')}); "
             + f"items whose samples' routes differ {s_.get('sample_route_differs', 0)}; "
             + f"turns #4562's yield owned (v2Owns true) {s_.get('turns_v2_yield', 0)}; turns with the browser NL-1 key set "
             + f"{s_.get('turns_nl1_local_set', 0)}; "
             + f"model requests: rs.* kind names {s_.get('rs_wire_kinds', 0)}, RS values {s_.get('rs_wire_values', 0)}, "
             + f"RS field/study names (product-level, O-2 PR) {s_.get('rs_wire_names', 0)}; "
             + ("SCREEN PASS (every item reached the intended planner, 0 interception)" if s_["pass"] else "SCREEN NOT PASSED")]
    if rs.get("items"):
        lines += ["", "| item | reach | planners | turns | intercepted turns | panel paths |", "|---|---|---|---|---|---|"]
        for rid, v in rs["items"].items():
            lines.append(f"| {rid} | {v['reach']} | {', '.join(v['planners']) or '-'} | {v['turns']} | "
                         f"{', '.join(map(str, v['turns_intercepted'])) or '-'} | {', '.join(str(p) for p in v['paths'])} |")
    return lines


def cmd_reach(a) -> int:
    """`reach RUN_DIR [RUN_DIR ...]`: the planner-reach screens of several configurations' runs side by side (the same
    set). A sealed set: counts per configuration only. Exit 0 when every screen passes, else 1."""
    ok, cols, sets = True, [], set()
    for d in a.run_dirs:
        with open(os.path.join(d, "manifest.json"), encoding="utf-8") as fh:
            m = json.load(fh)
        with open(os.path.join(d, "results.json"), encoding="utf-8") as fh:
            rs = json.load(fh)
        sealed = m.get("visibility") == "sealed"
        sets.add(m.get("set_sha256"))
        cols.append((os.path.basename(os.path.normpath(d)), reach_screen(rs, (m.get("arm") or {}).get("planner"), sealed), sealed))
    if len(sets) > 1:
        raise Refused("reach: the runs are over different sets")
    print("| config | " + " | ".join(REACH_STATUSES) + " | turns | intercepted | screen |")
    print("|---|" + "---|" * (len(REACH_STATUSES) + 3))
    for name, rs, _ in cols:
        s_ = rs["summary"]
        ok = ok and s_["pass"]
        print(f"| {name} ({s_['arm']}) | " + " | ".join(str(s_[k]) for k in REACH_STATUSES) + f" | {s_['turns']} | {s_['turns_intercepted']} | "
              + ("PASS" if s_["pass"] else "NOT PASSED") + " |")
    if not any(sealed for *_, sealed in cols):
        ids = list(cols[0][1]["items"]) if cols else []
        print("")
        print("| item | " + " | ".join(n for n, *_ in cols) + " |")
        print("|---|" + "---|" * len(cols))
        for rid in ids:
            print(f"| {rid} | " + " | ".join((c[1]["items"].get(rid) or {}).get("reach", "-") for c in cols) + " |")
    return 0 if ok else 1


def check_product_turn_manifest(manifest: dict, stated: float) -> list:
    """batch 8n follow-up (joint cap policy (A)): the per-turn-cap post-check on a REAL manifest: the run was given the
    AUTH's value, the product READ it, and the guard sat above it. → problems ([] = OK)."""
    rec, bad = manifest.get("product_turn_usd") or {}, []
    for key in ("stated", "read"):
        if rec.get(key) is None or abs(float(rec[key]) - float(stated)) > 1e-9:
            bad.append(f"product_turn_usd.{key} {rec.get(key)!r}, the AUTH says {float(stated):g}")
    guard = manifest.get("max_usd_per_sample")
    if guard is None or float(guard) <= float(stated) + 1e-12:
        bad.append(f"the per-sample guard {guard!r} is not above the per-turn cap {float(stated):g}")
    return bad


def cmd_flags_check(a) -> int:
    """batch 8n: `flags-check RUN_DIR --expect NAME=VALUE ...` (or --none): check_server_flags_set on RUN_DIR/manifest.json.
    Exit 0 = OK, 1 = a problem (each printed). Reads the manifest only (names and values; no item content)."""
    if bool(a.expect) == bool(a.none):
        raise Refused("flags-check needs --expect NAME=VALUE (repeatable) or --none, not both")
    with open(os.path.join(a.run_dir, "manifest.json"), encoding="utf-8") as fh:
        manifest = json.load(fh)
    bad = check_server_flags_set(manifest, _flag_pairs(a.expect))
    if getattr(a, "product_turn_usd", None) is not None:
        bad += check_product_turn_manifest(manifest, a.product_turn_usd)      # batch 8n follow-up (joint cap policy (A))
    for b in bad:
        print(f"FLAGS-CHECK FAIL: {b}")
    if not bad:
        sf = manifest["server_flags_set"]
        on = ", ".join(f"{k}={v}" for k, v in sorted(sf.items()) if v not in ("off", "unset"))
        print(f"FLAGS-CHECK OK: {on or 'none set'}")
    return 1 if bad else 0


def turn_codes(out) -> dict:
    """Per-turn server telemetry, CODES ONLY (no text): usage.repaired as none / server / client, the plan_faults codes
    when a server repair fired, a skipped repair's reason, and the asked-for marks the envelope carries."""
    out = out if isinstance(out, dict) else {}
    usage = out.get("usage") if isinstance(out.get("usage"), dict) else {}
    env = out.get("envelope") if isinstance(out.get("envelope"), dict) else {}
    rep_ = usage.get("repaired")
    d = {"repaired": {None: "none", "server": "server", "browser": "client"}.get(rep_, "other")}
    if d["repaired"] == "server":
        causes = usage.get("repair_cause") or usage.get("plan_fault") or []
        d["plan_faults"] = [c for c in causes if isinstance(c, str) and _CODE_RE.fullmatch(c)] if isinstance(causes, list) else []
    if usage.get("repair_skipped") in ("no_call", "turn_cap"):
        d["repair_skipped"] = usage["repair_skipped"]
    marks = [m for m in ("undeclared", "unplanned", "partial_planned") if env.get(m) is True]
    if marks:
        d["asked_for"] = marks
    # batch 8m (M6): a planner-v2 turn (its usage carries `rails`): the planner, rounds, the rails' COUNTS and the server's
    # own stop code (codes and integers only; a v1 turn's record is unchanged)
    rails = usage.get("rails")
    if isinstance(rails, dict):
        d["planner"] = "v2"
        d["rounds"] = int(usage.get("rounds") or rails.get("rounds") or 0)
        d["rails"] = {k: int(v) for k, v in rails.items() if isinstance(v, int) and not isinstance(v, bool) and _CODE_RE.fullmatch(k)}
    if usage.get("stopped") in INCOMPLETE_CODES:
        d["stopped"] = usage["stopped"]
    return d


def _ctx_targets(context) -> tuple[set, dict]:
    """(every `ref` the context publishes, {normalised label: ref}) -- read here, never recorded."""
    refs, labels = set(), {}
    for section in (context or {}).values() if isinstance(context, dict) else ():
        if isinstance(section, list):
            for item in section:
                if isinstance(item, dict) and isinstance(item.get("ref"), str) and item["ref"]:
                    refs.add(item["ref"])
                    if isinstance(item.get("label"), str) and item["label"].strip():
                        key = item["label"].strip().lower()
                        # a label two targets share names neither (None), as the panel's choiceRefs does
                        labels[key] = None if key in labels and labels[key] != item["ref"] else item["ref"]
    return refs, labels


def _has_last_screen(context) -> bool:
    """The context publishes the previous screen's result (an entry's `lastScreen`): `from: "lastScreen"` reads it."""
    for section in (context or {}).values() if isinstance(context, dict) else ():
        if isinstance(section, list) and any(isinstance(i, dict) and i.get("lastScreen") for i in section):
            return True
    return False


def _refs_in(value, refs: set) -> set:
    """Every string anywhere inside `value` (dicts, lists) that is one of the context's refs."""
    found, stack = set(), [value]
    while stack:
        v = stack.pop()
        if isinstance(v, str):
            if v in refs:
                found.add(v)
        elif isinstance(v, dict):
            stack.extend(v.values())
        elif isinstance(v, list):
            stack.extend(v)
    return found


def _op_args(op) -> dict:
    a = op.get("args")
    if isinstance(a, dict):
        return a
    if isinstance(op.get("args_json"), str):
        try:
            a = json.loads(op["args_json"])
        except ValueError:
            return {}
        return a if isinstance(a, dict) else {}
    return {}


def signal_codes(kw, out) -> dict:
    """batch 8j (design DESIGN-MODEL-ARCH-EVAL-1207 rev 3, G2): the routing signals S1, S2, S4 and S5 for ONE server turn,
    computed from the request the router sent (`kw`) and the turn's envelope. COUNTS AND BOOLEANS ONLY: no text, no
    ref, no label, no action name is ever returned. None = not applicable / not readable (the simulation excludes it).
      S1 write_ops          ops whose capability is not marked `query: true` in the request's manifest (unknown = write)
         distinct_targets   distinct string targets across the plan's ops
         declared_changes   the envelope's own `changes` count (#4095) when it is an int, else None
      S2 context_turn       the request carries history, a non-empty conversation_memory, or a pending proposal
         plan_reads_prior_ref  an op targets a ref the conversation_memory names, or its `from` arg is a PRIOR result:
                            a ref the memory names, "lastScreen" while the context publishes one, or an `as` name an
                            earlier turn's pending plan declared (never this plan's own `as`, never any other string:
                            `from` is also a date, e.g. a bars window start)
      S4 need_groups_asked  the envelope asks for more groups (non-empty `need_groups`)
      S5 clarified          disposition is clarify
         matched_targets    (clarify only) distinct context targets the question's choices name, by ref or by exact label
    """
    kw = kw if isinstance(kw, dict) else {}
    out = out if isinstance(out, dict) else {}
    env = out.get("envelope") if isinstance(out.get("envelope"), dict) else {}
    ctx = kw.get("context") if isinstance(kw.get("context"), dict) else {}
    refs, labels = _ctx_targets(ctx)
    mem = ctx.get("conversation_memory") if isinstance(ctx.get("conversation_memory"), dict) else {}
    caps = {str(c.get("name")): c for c in (kw.get("capabilities") or []) if isinstance(c, dict)}
    ops = env.get("ops")
    ops = [o for o in ops if isinstance(o, dict)] if isinstance(ops, list) else None
    d = {"write_ops": None, "distinct_targets": None}
    if ops is not None:
        d["write_ops"] = sum(1 for o in ops if (caps.get(str(o.get("action"))) or {}).get("query") is not True)
        d["distinct_targets"] = len({o["target"] for o in ops if isinstance(o.get("target"), str) and o["target"]})
    ch = env.get("changes")
    d["declared_changes"] = ch if isinstance(ch, int) and not isinstance(ch, bool) and ch >= 0 else None
    d["context_turn"] = bool(kw.get("history")) or bool(mem) or bool(kw.get("pending"))
    prior = _refs_in(mem, refs)
    own = {o["as"] for o in ops or [] if isinstance(o.get("as"), str)}
    pend = kw.get("pending") if isinstance(kw.get("pending"), dict) else {}
    earlier = {o["as"] for o in (pend.get("ops") if isinstance(pend.get("ops"), list) else []) if isinstance(o, dict) and isinstance(o.get("as"), str)} - own
    prior_from = prior | earlier | ({"lastScreen"} if _has_last_screen(ctx) else set())
    d["plan_reads_prior_ref"] = any(
        (isinstance(o.get("target"), str) and o["target"] in prior)
        or (isinstance(_op_args(o).get("from"), str) and _op_args(o)["from"] in prior_from)
        for o in ops or [])
    ng = env.get("need_groups")
    d["need_groups_asked"] = isinstance(ng, list) and len(ng) > 0
    d["clarified"] = env.get("disposition") == "clarify"
    d["matched_targets"] = None
    if d["clarified"]:
        q = env.get("question") if isinstance(env.get("question"), dict) else {}
        named = set()
        for c in q.get("choices") if isinstance(q.get("choices"), list) else []:
            if isinstance(c, dict):
                if isinstance(c.get("ref"), str) and c["ref"] in refs:
                    named.add(c["ref"])
                elif isinstance(c.get("label"), str) and labels.get(c["label"].strip().lower()):
                    named.add(labels[c["label"].strip().lower()])
            elif isinstance(c, str) and labels.get(c.strip().lower()):
                named.add(labels[c.strip().lower()])
        d["matched_targets"] = len(named)
    return d


def rail_signals(rec) -> list:
    """batch 8j (2): S5 for the BROWSER RAILS, per panel turn of one raw record. COUNTS AND BOOLEANS ONLY.
      rail_clarified        a recorded outcome of a `clarify-*` kind (a browser rail asked)
      rail_matched_targets  (rail clarifies only) distinct choice refs the clarify outcome(s) offered, read from an
                            outcome's `choices` list (a ref string, or an object's `ref`) where the raw turn carries
                            one; null otherwise (the simulation then excludes the item, design G2). At panel test
                            b641a3ee an outcome records only kind / actions / path, so this is null until the panel
                            records the offered choice refs."""
    out = []
    turns = rec.get("turns") if isinstance(rec, dict) and isinstance(rec.get("turns"), list) else []
    for t in turns:
        outs = [o for o in (t.get("outcomes") or []) if isinstance(o, dict)] if isinstance(t, dict) and isinstance(t.get("outcomes"), list) else []
        cl = [o for o in outs if isinstance(o.get("kind"), str) and o["kind"].startswith("clarify-")]
        matched = None
        listed = [o["choices"] for o in cl if isinstance(o.get("choices"), list)]
        if listed:
            refs = set()
            for ch in listed:
                for c in ch:
                    r = c.get("ref") if isinstance(c, dict) else c
                    if isinstance(r, str) and r:
                        refs.add(r)
            matched = len(refs)
        out.append({"rail_clarified": bool(cl), "rail_matched_targets": matched})
    return out


def wrap_run_turn(turn, model) -> None:
    """Records turn_codes(...) per turn under the current item (the router calls turn.run_turn through the module), and
    (batch 8j) signal_codes(...) beside it, in a list of its own so the 8e server_turns pins are untouched."""
    orig = turn.run_turn
    if getattr(orig, "__bench_codes__", False):
        return

    def run_turn(*args, **kw):
        out = orig(*args, **kw)
        try:
            codes = turn_codes(out)
            if getattr(model, "sample", 1) > 1:          # batch 8m: k > 1 samples' turns are told apart (sample 1 = no key)
                codes["sample"] = model.sample
            model.item_rec().setdefault("server_turns", []).append(codes)
        except Exception:  # noqa: BLE001 -- telemetry never breaks a turn
            pass
        try:
            sig = signal_codes(kw, out)
            model.item_rec().setdefault("server_signals", []).append(sig)
        except Exception:  # noqa: BLE001 -- telemetry never breaks a turn
            pass
        return out
    run_turn.__bench_codes__ = True
    turn.run_turn = run_turn


#: batch 8n: the product's budget refusals that TRUNCATE a turn (this request's own limits, never today's): the per-turn
#: dollar cap, the per-request call ceiling, the turn deadline. Recorded per item and sample (codes only).
TRUNCATION_REFUSALS = ("turn_cap", "call_limit", "turn_deadline")


def wrap_budget_refusals(budget, model) -> None:
    """batch 8n: records every TRUNCATION_REFUSALS refusal of a paid call (budget.Meter.call: the reservation and the
    turn clock) under the current item and sample, then re-raises it unchanged. v1 turns a refusal into a 400 with UCT's
    fixed sentence (no stop code reaches the bench otherwise); v2 records its own stop code as well."""
    orig = budget.Meter.call
    if getattr(orig, "__bench_refusals__", False):
        return

    def call(self, *args, **kw):
        try:
            return orig(self, *args, **kw)
        except budget.BudgetRefused as e:
            if getattr(e, "reason", None) in TRUNCATION_REFUSALS:
                try:
                    model.item_rec().setdefault("budget_refusals", []).append({"reason": e.reason, "sample": getattr(model, "sample", 1)})
                except Exception:  # noqa: BLE001 -- telemetry never breaks a turn
                    pass
            raise
    call.__bench_refusals__ = True
    budget.Meter.call = call


def truncation_codes(rec: dict, server_turns: list, refusals: list, smp: int) -> list:
    """batch 8n: why ONE sample was cut short ([] = it was not): the runner's own budget stop ("budget"), a server stop code
    (round_limit / turn_cap / turn_deadline / step_timeout), a repair skipped for the turn cap ("repair_skipped:turn_cap"),
    a paid call refused for this request's own limits ("refused:<reason>"). cap_hits() classifies them."""
    out = set()
    if rec.get("stopped") or (rec.get("status") == "NOT_RUN" and "budget" in (rec.get("why") or [])):
        out.add("budget")
    for t in server_turns or []:
        if t.get("stopped") in INCOMPLETE_CODES:
            out.add(t["stopped"])
        if t.get("repair_skipped") == "turn_cap":
            out.add("repair_skipped:turn_cap")
    for r in refusals or []:
        if r.get("sample", 1) == smp and r.get("reason") in TRUNCATION_REFUSALS:
            out.add(f"refused:{r['reason']}")
    return sorted(out)


#: batch 8n follow-up (joint cap policy, AUDIT-2 amendment (B)): the PRODUCT's per-turn cap codes, kind (i): v2's usage
#: note (turn_cap, round_limit; a repair skipped for the turn cap) and v1's BudgetRefused("turn_cap") (UCT's fixed
#: TURN_CAP_FIRST / TURN_CAP_LATER sentence). Scored normally by the rubric and COUNTED per config, never excluded.
PRODUCT_CAP_CODES = ("turn_cap", "round_limit", "repair_skipped:turn_cap", "refused:turn_cap")
#: kind (ii): the runner's own per-sample guard (Model._call's run-cap stop); the sample is FAILED and a product finding
RUNNER_GUARD_PREFIX = "budget: run cap"


def cap_hits(trunc: list, guard_here: bool) -> dict:
    """batch 8n follow-up: ONE sample's cap-hits, split as the joint policy says. `trunc` = truncation_codes(...);
    `guard_here` = the runner's per-sample guard stopped THIS sample (Model records where it fired).
      product      every product-side stop code (the product's own caps, deadline, call ceiling): scored normally
      product_cap  the subset that is a product TURN-CAP hit (kind (i)), counted per config
      guard        kind (ii): FAILED + a product finding
      ledger_stop  the run's total / ledger stop (not the guard): NOT_RUN, and the run is PARTIAL"""
    product = [c for c in trunc if c != "budget"]
    return {"product": product, "product_cap": [c for c in product if c in PRODUCT_CAP_CODES], "guard": bool(guard_here),
            "ledger_stop": "budget" in trunc and not guard_here}


def cap_hit_summary(results: list) -> dict:
    """batch 8n follow-up: per config (one run = one config), counts of kind (i) product turn-cap hits (items with a
    PRODUCT_CAP_CODES hit, and each code's count), other product stops, and the kind (ii) runner-guard product findings
    BY ITEM ID. Ids and codes only."""
    codes: dict = {}
    for r in results:
        for c in r.get("product_cap_hits") or []:
            codes[c] = codes.get(c, 0) + 1
    return {"product_cap_items": sum(1 for r in results if set(r.get("product_cap_hits") or []) & set(PRODUCT_CAP_CODES)),
            "product_stop_items": sum(1 for r in results if r.get("product_cap_hits")), "codes": dict(sorted(codes.items())),
            "guard_findings": [r["id"] for r in results if r.get("product_finding")]}


def exposure(turns: int, turn_usd, budget_usd=None) -> dict:
    """batch 8n follow-up (AUDIT-2 amendment (D)): the EXPOSURE figure: turns x the arm's product per-turn cap (every turn
    allowed to spend its whole cap), against the budget when one is stated. Exceeding it is not a refusal: the ledger's
    total stop and the item-interleaved order bound the run (it stops early and BALANCED, never overspends)."""
    usd = round(turns * float(turn_usd), 6) if turn_usd is not None else None
    return {"turns": turns, "product_turn_usd": turn_usd, "usd": usd, "budget_usd": budget_usd,
            "exceeds_budget": (usd is not None and budget_usd is not None and usd > float(budget_usd) + 1e-9)}


def cap_policy_lines(manifest: dict) -> list:
    """batch 8n follow-up: the report's cap-policy lines (before the dimension table): PARTIAL first, then the per-turn
    cap the arm ran under, the cap-hits by kind, and the exposure figure."""
    out = []
    if manifest.get("partial"):
        out += [f"**PARTIAL: the run stopped on the ledger / total cap ({manifest.get('stopped')}); the items after the stop are NOT_RUN.**", ""]
        sets_ = manifest.get("item_sets")
        if sets_:
            for key, label in (("ran", "ran"), ("not_run", "NOT run")):
                x = sets_[key]
                out.append(f"items {label} in this config: {x['count']} ({', '.join(x['items']) or 'none'}); per family "
                           + (", ".join(f"{f_} {n_}" for f_, n_ in x["families"].items()) or "none"))
            out += ["a comparison pairs only the items every config completed (a NOT_RUN item is unscored and excluded on both sides)", ""]
    lg_ = manifest.get("launch_gate_margin") or {}
    gm_ = manifest.get("launch_gate") or {}
    margin_ = lg_.get("value", gm_.get("margin"))
    if margin_ is not None:
        ov_ = (lg_.get("override") or {}).get("auth_sha256") or gm_.get("margin_override_auth_sha256")
        out.append(f"launch-gate margin {float(margin_):g} (policy {MIN_MARGIN:g})" + (f"; BELOW POLICY, stated by the AUTH sha256 {ov_}" if float(margin_) < MIN_MARGIN else ""))
    ptu = manifest.get("product_turn_usd")
    if ptu:
        out.append(f"per-turn cap (UCT_AGENT_TURN_USD): stated ${ptu.get('stated')} (AUTH, owner-stated production value), read ${ptu.get('read')}, "
                   f"code default ${ptu.get('code_default')}; per-sample guard ${manifest.get('max_usd_per_sample')}")
    ch = manifest.get("cap_hits")
    if ch is not None:
        out.append(f"cap-hits: (i) product turn-cap items {ch['product_cap_items']} (codes {ch['codes'] or 'none'}; other product stops "
                   f"{ch['product_stop_items'] - ch['product_cap_items']}), scored by the rubric; (ii) runner-guard FAILED items "
                   f"{len(ch['guard_findings'])}{': ' + ', '.join(ch['guard_findings']) if ch['guard_findings'] else ''} (product findings). "
                   "Neither kind is ever excluded from pairing.")
    ex = manifest.get("exposure")
    if ex:
        out.append(f"exposure: {ex['turns']} turns x ${ex['product_turn_usd']} per-turn cap = ${ex['usd']}"
                   + (f" vs budget ${ex['budget_usd']}" + ("; EXCEEDS it: the ledger stop and the item-interleaved order bound the run "
                                                             "(it stops early and balanced, never overspends)" if ex["exceeds_budget"] else "")
                      if ex.get("budget_usd") is not None else ""))
    return out + ([""] if out else [])


def run_exposure(items: list, k: int, turn_usd, budget_usd=None) -> dict:
    """The exposure of ONE run: every turn of every item, k times, at the arm's per-turn cap."""
    return exposure(sum(len(it["turns"]) for it in items) * int(k), turn_usd, budget_usd)


def guard_status(s: dict) -> dict:
    """batch 8n follow-up (kind (ii)): the runner's per-sample guard stopped this sample: FAILED for its config (every
    dimension fail; what was observed kept in dims_observed) and a PRODUCT FINDING. Never excluded from pairing."""
    return {**s, "status": "FAIL", "dims": {d: "fail" for d in DIMENSIONS}, "product_finding": True,
            "why": ["runner guard: the per-sample cap stopped this sample (a product finding)"] + list(s.get("why") or []),
            "dims_observed": s.get("dims") or {}}


def priced_models() -> list:
    """batch 8f: the models --model accepts = the verified price table's keys (the ledger refuses any other anyway)."""
    from tools import agent_eval_ledger as _led
    return sorted((_led._prices().get("models") or {}).keys())


def latency_lines(results: list) -> list:
    """batch 8f (AUDIT-2 N2): p50 / p95 per scored item with n, nearest rank. RELATIVE between back-to-back arms only
    (streaming off, bench machine); p95 on small n is a single high value, so n is always printed."""
    def pct(xs, q):
        import math
        xs = sorted(xs)
        return xs[max(0, math.ceil(q * len(xs)) - 1)]
    out = []
    for key in ("model_ms", "panel_ms"):
        xs = [r["measured"][key] for r in results
              if r.get("status") in ("PASS", "FAIL") and isinstance((r.get("measured") or {}).get(key), (int, float)) and r["measured"][key] > 0]
        out.append(f"latency {key} per scored item: " + (f"n={len(xs)} p50={pct(xs, 0.5)} p95={pct(xs, 0.95)} (relative between back-to-back arms only)"
                                                          if xs else "n=0"))
    return out


#: EVAL9 S' parity (owner: A = production): production's explicit Agent env (owner's Railway read 12-10), in the SHARED
#: base env of EVERY arm, so A and C differ ONLY by C's allowlisted server flags (pinned on the resolved dumps).
#: STREAM=1: read only by /turn/stream; the bench panel's config stand-in serves stream:false, so v1 turns use
#: POST /api/agent/turn as before (delivery only; planner v2 streams its step events either way) -- see the parity doc.
#: ISOLATED=1 with ISOLATED_KINDS unset arms nothing (per kind, fail closed); STUDY=1 with STUDY_USERS unset admits no one;
#: NL1=1 is served but the browser key stays unset (the overlay removes it); MEMBERS_ENABLED=0 = the default.
#: BUDGET_USD=15 / DAILY_CAP=50: production's; neither can bind before the eval's own caps (parity doc).
PRODUCTION_AGENT_ENV = {"UCT_AGENT_DATA": "1", "UCT_AGENT_SCAN": "1", "UCT_AGENT_NEWS": "1", "UCT_AGENT_STREAM": "1",
                        "UCT_AGENT_ISOLATED": "1", "UCT_AGENT_STUDY": "1", "UCT_AGENT_NL1": "1",
                        "UCT_AGENT_MEMBERS_ENABLED": "0", "UCT_AGENT_BUDGET_USD": "15", "UCT_AGENT_DAILY_CAP": "50"}
#: production has these configured with values we do not know: never inherited from the shell (popped before arm_env);
#: unset they are inert (see above); DATA_KINDS = the catalog's production_kinds (the repo's PROD_KINDS pin)
PRODUCTION_UNKNOWN_POPPED = ("UCT_AGENT_ISOLATED_KINDS", "UCT_AGENT_STUDY_USERS", "UCT_AGENT_STUDY_DATASETS")


def arm_env(a, catalog: dict) -> dict:
    env = {**PRODUCTION_AGENT_ENV, "UCT_AGENT_MODEL": a.model,
           "UCT_AGENT_DATA_KINDS": ",".join(catalog["production_kinds"])}
    # batch 8n: the planner selector (UCT_AGENT_PLANNER=v2 for --arm v2: turn_v2 with its own defaults, 6 rounds, the
    # "index" tool layout) and the routing selector (UCT_AGENT_ROUTING_V2) are ALLOWLISTED server flags now, set only by
    # apply_server_flags (arm_server_flags adds the planner from --arm); arm_env may never set them
    if a.effort:
        env["UCT_AGENT_EFFORT"] = a.effort
    # batch 8n follow-up (joint cap policy, AUDIT-2 amendment (A)): the product's per-turn cap is the AUTH's OWNER-STATED
    # PRODUCTION value (--product-turn-usd), set exactly, inside this bench process only. It is the ONLY way the runner
    # sets UCT_AGENT_TURN_USD: the old --turn-usd (III-S's 1.00 loosening) is refused by cmd_run.
    if getattr(a, "product_turn_usd", None) is not None:
        env["UCT_AGENT_TURN_USD"] = f"{float(a.product_turn_usd):g}"
    return env


def prepare_agent_env(environ, a, catalog: dict, given) -> dict:
    """The run's Agent env, in `environ`: every allowlisted / pop-only flag popped then the given ones set
    (apply_server_flags), the never-inherited names popped, then arm_env (production's shared base). Returns
    server_flags_set. EVAL9 S': the RESOLVED dumps (resolved_agent_env) of A and C differ only by C's allowlisted keys."""
    server_flags_set = apply_server_flags(environ, given)
    for k in ("UCT_AGENT_NL1", "UCT_AGENT_LEDGER", "UCT_AGENT_STUDY", "UCT_AGENT_MEMBERS_ENABLED",
              "UCT_AGENT_PLANNER_ROUNDS", "UCT_AGENT_TURN_USD", "UCT_AGENT_V2_TOOLS") + PRODUCTION_UNKNOWN_POPPED:
        environ.pop(k, None)
    _arm = arm_env(a, catalog)
    if set(_arm) & set(SERVER_FLAG_ALLOW + SERVER_FLAG_POP_ONLY):          # batch 8n: pop-only flags too
        raise Refused("arm_env may not set an allowlisted server flag (only --server-flag does)")
    environ.update(_arm)
    return server_flags_set


#: EVAL9 incident 12-10 (the live eval key's variable UCT_AGENT_EVAL_API_KEY starts with UCT_AGENT_ and was dumped): the
#: parity dump is an ALLOW-LIST, never a prefix match. AGENT_ENV_PRODUCT_NAMES = exactly the UCT_AGENT_* names the product
#: reads at S' (every string constant of api/ outside tests that is a whole UCT_AGENT_* name; a test re-derives it, so a new
#: product name fails loudly). The dump = those plus every name this runner sets or pops. The eval key is never in it.
AGENT_ENV_PRODUCT_NAMES = (
    "UCT_AGENT_BUDGET_USD", "UCT_AGENT_CARRYOVER", "UCT_AGENT_CHOOSE_LINES", "UCT_AGENT_COACH", "UCT_AGENT_CONSTANT_SCHEMA",
    "UCT_AGENT_COST_CAP_DAILY", "UCT_AGENT_DAILY_CAP", "UCT_AGENT_DATA", "UCT_AGENT_DATA_KINDS", "UCT_AGENT_DB_PATH",
    "UCT_AGENT_EFFORT", "UCT_AGENT_EVIDENCE_TIMEOUT_S", "UCT_AGENT_INFLIGHT_GLOBAL", "UCT_AGENT_INFLIGHT_LEASE_S",
    "UCT_AGENT_INFLIGHT_PER_MEMBER", "UCT_AGENT_ISOLATED", "UCT_AGENT_ISOLATED_KINDS", "UCT_AGENT_KNOWLEDGE",
    "UCT_AGENT_KNOWLEDGE_CRITERIA", "UCT_AGENT_KNOWLEDGE_HEALTH", "UCT_AGENT_KNOWLEDGE_INDEX", "UCT_AGENT_KNOWLEDGE_POLICY",
    "UCT_AGENT_KN_E1", "UCT_AGENT_LEDGER", "UCT_AGENT_LEDGER_USERS", "UCT_AGENT_MAX_CALLS_PER_REQUEST",
    "UCT_AGENT_MEMBERS_ENABLED", "UCT_AGENT_MODEL", "UCT_AGENT_NEWS", "UCT_AGENT_NL1", "UCT_AGENT_NL1_CATALOG",
    "UCT_AGENT_PLANNER", "UCT_AGENT_PLANNER_ROUNDS", "UCT_AGENT_PLAN_REPAIR", "UCT_AGENT_PREFIX_SPLIT",
    "UCT_AGENT_PROXY_NOTES", "UCT_AGENT_RAIL_REPAIR_ENABLED", "UCT_AGENT_RATE_GLOBAL_MINUTE", "UCT_AGENT_RATE_MEMBER_HOUR",
    "UCT_AGENT_RATE_MEMBER_MINUTE", "UCT_AGENT_REVERT_EXCEPTION_ENABLED", "UCT_AGENT_ROUTING_V2", "UCT_AGENT_SCAN",
    "UCT_AGENT_STREAM", "UCT_AGENT_STUDY", "UCT_AGENT_STUDY_DATASETS", "UCT_AGENT_STUDY_USERS",
    "UCT_AGENT_TARGET_ROLES_ENABLED", "UCT_AGENT_TIMEOUT_S", "UCT_AGENT_TURN_DEADLINE_S", "UCT_AGENT_TURN_USD",
    "UCT_AGENT_V2_ASK_ENABLED", "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED", "UCT_AGENT_V2_TARGET_CHECK_ENABLED",
    "UCT_AGENT_V2_TARGET_CHECK_INSIST", "UCT_AGENT_V2_TOOLS")
#: the names prepare_agent_env / arm_env set or pop (B:4219-4231) that are not product literals today (retired pop-only flags)
AGENT_ENV_RUNNER_NAMES = tuple(sorted(set(SERVER_FLAG_ALLOW) | set(SERVER_FLAG_POP_ONLY) | set(PRODUCTION_AGENT_ENV)
                                      | set(PRODUCTION_UNKNOWN_POPPED)
                                      | {"UCT_AGENT_NL1", "UCT_AGENT_LEDGER", "UCT_AGENT_STUDY", "UCT_AGENT_MEMBERS_ENABLED",
                                         "UCT_AGENT_PLANNER_ROUNDS", "UCT_AGENT_TURN_USD", "UCT_AGENT_V2_TOOLS",
                                         "UCT_AGENT_MODEL", "UCT_AGENT_DATA_KINDS", "UCT_AGENT_EFFORT"}))
AGENT_ENV_DUMP_ALLOW = tuple(sorted(set(AGENT_ENV_PRODUCT_NAMES) | set(AGENT_ENV_RUNNER_NAMES)))
#: defence in depth: a dumped VALUE with an Anthropic key's shape is redacted whatever its name (split: no literal in source)
KEY_SHAPE = "sk-" + "ant-"
REDACTED_VALUE = "<redacted: key-shaped value>"


def resolved_agent_env(environ) -> dict:
    """The product's Agent env as resolved for this run, recorded in the manifest as agent_env: EXACTLY the allow-listed
    names (AGENT_ENV_DUMP_ALLOW), each with its value or None when unset. A name outside the list never appears (by name or
    value); a key-shaped value is redacted."""
    return {k: ((REDACTED_VALUE if KEY_SHAPE in str(environ[k]) else environ[k]) if k in environ else None)
            for k in AGENT_ENV_DUMP_ALLOW}


def expected_server_config(a, server_flags_set: dict, kinds: list, data_store_on: bool) -> dict:
    """What the in-process server must SERVE (GET /api/agent/config) for this arm. EVAL9 S' parity: production's shared
    base (PRODUCTION_AGENT_ENV) is served as production serves it -- nl1 and stream true, members false. What the harness
    does with them is recorded separately (manifest `harness_vs_served`): the browser NL-1 key is removed in both arms,
    and the panel's config stand-in serves stream:false, so v1 turns are not streamed."""
    on = lambda k: PRODUCTION_AGENT_ENV.get(k) == "1"                       # noqa: E731
    return {"data": True, "scan": True, "news": True, "routing_v2": server_flags_set.get("UCT_AGENT_ROUTING_V2") != "0",
            "nl1": on("UCT_AGENT_NL1"), "stream": on("UCT_AGENT_STREAM"), "members": on("UCT_AGENT_MEMBERS_ENABLED"),
            "planner": "v2" if a.arm == "v2" else "v1", "data_kinds": kinds,
            "study": True if data_store_on else None}                                # absent unless the bench lists its users


#: EVAL9 S': what the harness does with the served base values (recorded in every manifest)
HARNESS_VS_SERVED = {"browser_nl1_key": "removed before every item in both arms (not opted in); the server serves nl1 true",
                     "panel_transport": "v1 turns: non-streamed POST /api/agent/turn (the config stand-in serves stream:false); "
                                        "planner v2: /api/agent/turn/stream as in production; the server serves stream true",
                     "rs_kinds": "owner O-2: rs.* removed from the served data kinds in both arms (server env and panel); production "
                                 "today may still serve them (the O-2 PR is unmerged)"}


#: batch 8m (M4): the highest per-turn cap a bench arm may set (the product default is $0.25, budget.py)
TURN_USD_CEILING = 2.00


def planner_caps(a) -> dict:
    """The caps the product read in THIS process (after the arm env was set): the per-turn dollar cap, and for v2 its
    rounds and tool layout; plus the --turn-usd / --effort the arm asked for. Never raises (a missing reader → None)."""
    out = {"product_turn_usd_stated": getattr(a, "product_turn_usd", None), "effort": getattr(a, "effort", None)}
    try:
        from api.services.uct_agent import budget
        out["turn_usd"] = budget.turn_cap_usd()
        out["turn_usd_code_default"] = float(budget.DEFAULT_TURN_USD)
    except Exception:  # noqa: BLE001
        out["turn_usd"] = None
    try:
        from api.services.uct_agent import turn_v2
        out["v2_rounds"], out["v2_tools"] = turn_v2.rounds(), turn_v2.tools_mode()
    except Exception:  # noqa: BLE001
        out["v2_rounds"] = out["v2_tools"] = None
    try:
        # batch 8n (AUDIT-2 F3): the caps the growth-aware turn bound reads, from THIS product head
        from api.services.uct_agent import turn_v2
        out.update(v2_max_steps=int(turn_v2.MAX_STEPS_PER_TURN), v2_max_result_chars=int(turn_v2.MAX_RESULT_CHARS),
                   v2_max_load=int(turn_v2.MAX_LOAD), v2_max_tokens=int(turn_v2.max_tokens_for(getattr(a, "model", DEFAULT_MODEL))))
    except Exception:  # noqa: BLE001
        pass
    return out


def check_guard(guard_usd: float, turn_usd: float) -> None:
    """batch 8n follow-up (AUDIT-2 amendment (B)): the runner's per-sample guard (--max-usd) must sit ABOVE the arm's
    UCT_AGENT_TURN_USD, or the guard (kind (ii)) would fire before the product's own cap (kind (i)) could."""
    if float(guard_usd) <= float(turn_usd) + 1e-12:
        raise Refused(f"the per-sample guard --max-usd ${float(guard_usd):.2f} is <= the arm's UCT_AGENT_TURN_USD ${float(turn_usd):.2f}: "
                      "refused (the guard must sit above the product's own per-turn cap)")


def check_product_turn_usd(stated, guard_usd: float, live: bool) -> None:
    """batch 8n follow-up (AUDIT-2 amendment (A)): --product-turn-usd is the AUTH's owner-stated PRODUCTION value of
    UCT_AGENT_TURN_USD. Live: required. Refused unless 0 < X <= TURN_USD_CEILING, and the guard must sit above it."""
    if stated is None:
        if live:
            raise Refused("live needs --product-turn-usd: the AUTH's owner-stated production value of UCT_AGENT_TURN_USD")
        return
    t = float(stated)
    if not 0 < t <= TURN_USD_CEILING:
        raise Refused(f"--product-turn-usd takes 0 < X <= {TURN_USD_CEILING:.2f}")
    check_guard(guard_usd, t)


def check_product_turn_read(caps: dict, stated, guard_usd: float) -> None:
    """batch 8n follow-up: the IN-PROCESS post-check, after the product is imported and before the first item: the cap
    the product READ is the stated production value (when stated), and the guard sits above what it read."""
    read = caps.get("turn_usd")
    if read is None:
        raise Refused("the product's per-turn cap could not be read (budget.turn_cap_usd)")
    if stated is not None and abs(float(read) - float(stated)) > 1e-9:
        raise Refused(f"the product read UCT_AGENT_TURN_USD ${float(read):g}, not the stated production value ${float(stated):g}")
    check_guard(guard_usd, read)


# ══ run ═════════════════════════════════════════════════════════════════════════════════════════
def product_paths(a) -> tuple[str, str]:
    """The product code a run exercises: this checkout, or `--product-root` (a worktree made by `provision`: a given
    head plus this runner's panel-side overlay). Returns (root, the panel test file there)."""
    root = os.path.abspath(a.product_root) if a.product_root else REPO
    test = os.path.join(root, "app", *TEST_REL.split("/"))
    for need in ("api", "conftest.py", os.path.join("app", "node_modules"), test):
        if not os.path.exists(os.path.join(root, need)):
            raise Refused(f"--product-root {root} has no {need} (make it with `agent_bench.py provision`)")
    if a.product_root:
        for rel in OVERLAY:
            if sha256_file(os.path.join(root, rel)) != sha256_file(os.path.join(REPO, rel)):
                raise Refused(f"--product-root's {rel} differs from this runner's overlay: re-provision")
        if a.mode == "live" or getattr(a, "product_head", None):
            check_product_root(root, getattr(a, "product_head", None))
    return root, test


def check_product_root(root: str, want_head: str | None) -> str:
    """AUDIT-2 C1 (12-05): a LIVE run on --product-root names the head it pays for. `want_head` must equal HEAD there, and
    `git status --porcelain` there must show nothing but the declared OVERLAY files (untracked or modified). Returns HEAD."""
    if not want_head or not re.fullmatch(r"[0-9a-f]{40}", want_head):
        raise Refused("a live run on --product-root needs --product-head <the full 40-hex sha of HEAD in that root>")
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True)
    if head.returncode != 0 or head.stdout.strip() != want_head:
        raise Refused(f"--product-head {want_head[:11]} is not HEAD in {root} ({head.stdout.strip()[:11] or 'unreadable'})")
    st = subprocess.run(["git", "status", "--porcelain", "--untracked-files=all"], cwd=root, capture_output=True, text=True)
    if st.returncode != 0:
        raise Refused(f"git status failed in {root}")
    dirty = [ln[3:].strip().strip('"') for ln in st.stdout.splitlines() if ln.strip()]
    extra = sorted(p for p in dirty if p.replace("\\", "/") not in OVERLAY + (PROVISION_MARKER,))
    if extra:
        raise Refused(f"--product-root {root} is not clean apart from the overlay: {extra[:5]}")
    return want_head


def check_store_date(data_store: dict, data_through: str | None) -> str:
    """Batch 8c (both AUDITs, 12-06): the run's pinned date (`--data-through`, else the builder's DEFAULT_THROUGH) must
    equal the store's frozen build date, which must be the store's last session. Refused otherwise, before any model
    client exists. The real wall-clock day of the build or the run plays no part."""
    from tools import agent_bench_data as abd
    want = data_through or abd.DEFAULT_THROUGH
    frozen, through = data_store.get("clock_frozen_at"), data_store.get("through")
    if not (frozen == through == want):
        raise Refused(f"data store: frozen build date {frozen}, last session {through}, run's pinned date {want}: "
                      f"all three must be the same day")
    return want


_LIVE: dict = {}          # batch 8l: the live run in progress: {"led", "run_id", "swept"} (empty when none)


def run_cap_usd(per_sample: float, k: int) -> float:
    """batch 8l: the run's cap = k samples x the per-sample --max-usd (what every up-front and per-call check uses)."""
    return round(float(per_sample) * int(k), 6)


def select_ids(spec, doc: dict) -> list[str] | None:
    """batch 8l --ids: the selected item ids (in the order given), or None (every item). Refused when an id is not in the
    set, an id repeats, or the list is empty."""
    if spec is None:
        return None
    ids = [x.strip() for x in str(spec).split(",")]
    if not ids or any(not x for x in ids):
        raise Refused("--ids takes a comma list of item ids (no empty entry)")
    dup = sorted({x for x in ids if ids.count(x) > 1})
    if dup:
        raise Refused(f"--ids repeats {dup}")
    have = {it["id"] for it in doc["items"]}
    unknown = [x for x in ids if x not in have]
    if unknown:
        raise Refused(f"--ids names {len(unknown)} id(s) not in the set: {unknown}")
    return ids


def _first_question(fps):
    """The first call that put the item's question to the model: the first PLAN call (else the first call), or None."""
    fps = [c for c in (fps or []) if isinstance(c, dict)]
    return next((c for c in fps if c.get("kind") == "plan"), fps[0] if fps else None)


def same_question(r1: dict, r2: dict) -> tuple[list[str], list[str]]:
    """batch 8l review (1): did two samples of an item (WITHIN one arm) get the same QUESTION? (why, notes).
    INCONCLUSIVE (why) only when the question itself changed:
      - the start state (start_sha256, the full workspace snapshot before turn 1, setup included) differs;
      - the model id differs on any call (the sets of model ids differ);
      - the system text or the output schema differs at the item's FIRST question (its first plan call).
    Everything after the first call depends on the model's own earlier output (another v2 round, a self-correction, a
    side call such as the post-reply chat naming, whose attribution to an item is timing-dependent), so a different call
    count or a later call that differs is REAL variance: recorded as a note, scored."""
    why, notes = [], []
    if r1.get("start_sha256") != r2.get("start_sha256"):
        why.append("start state differs")
    fa, fb = (r1.get("measured") or {}).get("call_fps"), (r2.get("measured") or {}).get("call_fps")
    if not isinstance(fa, list) or not isinstance(fb, list):
        return why + ["per-call hashes missing"], notes
    ma, mb = {c.get("model") for c in fa if isinstance(c, dict)}, {c.get("model") for c in fb if isinstance(c, dict)}
    if ma != mb:
        why.append("model id differs")
    qa, qb = _first_question(fa), _first_question(fb)
    if (qa is None) != (qb is None):
        why.append("one sample asked the model nothing")
    elif qa is not None:
        for key in ("system_sha256", "schema_sha256"):
            if qa.get(key) != qb.get(key):
                why.append(f"first question: {key} differs")
    if len(fa) != len(fb):
        notes.append(f"call count {len(fa)} vs {len(fb)}")
    if any(x != y for x, y in zip(fa, fb)) and not why:
        notes.append("a later call differs")
    return why, notes


def aggregate_samples(rows: list, k: int) -> list:
    """batch 8l: k samples of each item → one row. k = 1: the rows as they were (no sample field). k > 1: within the arm
    every sample must have been asked the same QUESTION as sample 1 (same_question: start state, model id, the first
    question's system/schema) or the item is INCONCLUSIVE; else the per-item score is x/k = how many samples PASS (NO
    best-of-k): status PASS only when all k pass, an unscored sample's status when one is unscored, else FAIL; a
    dimension passes only when it passes in every sample. Call-count and later-call differences are notes."""
    if k == 1:
        return [{key: v for key, v in r.items() if key != "sample"} for r in rows]
    order, by = [], {}
    for r in rows:
        if r["id"] not in by:
            order.append(r["id"])
        by.setdefault(r["id"], []).append(r)
    out = []
    for rid in order:
        ss = sorted(by[rid], key=lambda r: r.get("sample", 1))
        first = {key: v for key, v in ss[0].items() if key != "sample"}
        statuses = [r["status"] for r in ss]
        x = statuses.count("PASS")
        checks = [same_question(ss[0], r) for r in ss[1:]]
        why = [w for c in checks for w in c[0]]
        sample_notes = [n for c in checks for n in c[1]]
        unscored = [s for s in statuses if s in UNSCORED or s == "INCONCLUSIVE_DATA_OFF"]
        if why:
            status = "INCONCLUSIVE"
        elif x == len(ss) == k:
            status = "PASS"
        elif unscored:
            status = unscored[0]
        else:
            status = "FAIL"
        dims = {}
        for d in DIMENSIONS:
            vals = [r["dims"].get(d) for r in ss]
            dims[d] = "fail" if "fail" in vals else ("pass" if all(v == "pass" for v in vals) else vals[0])
        if status == "INCONCLUSIVE":
            dims = {d: "not-scored" for d in DIMENSIONS}
        elif status not in ("PASS", "FAIL"):
            # batch 8n: an item left unscored by ANY sample (NOT_RUN, a planner status, ...) is never counted in a
            # dimension; what was observed stays reported beside it
            first["dims_observed"] = dims
            dims = {d: "not-scored" for d in DIMENSIONS}
        # batch 8n follow-up: every sample's cap-hits (codes) and runner-guard findings travel with the item
        first.pop("product_cap_hits", None)
        first.pop("product_finding", None)
        hits = sorted({c for r in ss for c in r.get("product_cap_hits") or []})
        if hits:
            first["product_cap_hits"] = hits
        if any(r.get("product_finding") for r in ss):
            first["product_finding"] = True
        first.update(status=status, dims=dims, score=f"{x}/{k}", samples=statuses,
                     samples_measured=[{"model_calls": (r.get("measured") or {}).get("model_calls"), "usd": (r.get("measured") or {}).get("usd")} for r in ss],
                     # batch 8n (AUDIT-2 F5): every sample's route and planner calls, for the reach screen (codes and counts)
                     sample_routes=[{"route": r.get("route") or [], "call_planner": (r.get("measured") or {}).get("call_planner") or []} for r in ss],
                     **({"sample_hash_why": why} if why else {}), **({"sample_notes": sample_notes} if sample_notes else {}))
        out.append(first)
    return out


def finish_live(drained: dict | None = None) -> dict | None:
    """batch 8l (b): sweep THIS live run's still-reserved rows (once) and say so on stdout. → {"count", "ids"} or None
    (not a live run)."""
    if not _LIVE.get("run_id") or _LIVE.get("swept") is not None:
        return _LIVE.get("swept")
    # review (3): close the gate FIRST, so a call that arrives after the (one-shot) sweep is refused, never reserved
    m = _LIVE.get("model")
    if m is not None:
        with m.lock:
            m.gate_closed = True
    ids = sweep_open(_LIVE.get("led"), _LIVE["run_id"])
    _LIVE["swept"] = {"count": len(ids), "ids": ids}
    if ids:
        print(f"abandoned at exit: {len(ids)} reservation(s) of {_LIVE['run_id']} settled at worst case: ids {ids}"
              + (f" (drain: {drained})" if drained else ""))
    else:
        print(f"abandoned at exit: none open for {_LIVE['run_id']} (sweep: nothing to settle)")
    return _LIVE["swept"]


def run_and_sweep(a) -> int:
    """batch 8l: `run` as main dispatches it: cmd_run, then (in a finally, so a failed or interrupted run too) the sweep
    of THIS run's open reservations. (cmd_run keeps its name: the key-safety rail pins where the engine client is replaced.)"""
    _LIVE.clear()
    try:
        return cmd_run(a)
    finally:
        finish_live()
        _LIVE.clear()


def cmd_run(a) -> int:
    global PRODUCT
    # batch 8n follow-up (joint cap policy (A)): the runner may NOT set the product's per-turn cap to anything but the
    # AUTH's stated production value; the old --turn-usd (III-S's 1.00) is refused, before anything is set up
    if getattr(a, "turn_usd", None) is not None:
        raise Refused("--turn-usd is retired (joint cap policy): the runner may not set the product's per-turn cap; "
                      "give the AUTH's owner-stated production value with --product-turn-usd")
    if getattr(a, "data_through", None) and not a.data_store:
        raise Refused("--data-through needs --data-store (it sets the fixture store's last session)")
    if getattr(a, "data_through", None) and a.data_through > _today().isoformat():
        # a store ending after today would show date-relative items ("last week", "yesterday") data past the real today
        raise Refused(f"--data-through {a.data_through} is after today ({_today().isoformat()}): a store may not end in the future")
    PRODUCT, test_file = product_paths(a)
    if a.mode == "replay" and not (a.replay_file and a.replay_sha256):
        raise Refused("--mode replay needs --replay-file and --replay-sha256")
    if a.mode == "replay" and sha256_file(a.replay_file) != a.replay_sha256:
        raise Refused("the replay file's sha256 is not the pinned one")
    # batch 8l: k samples (1..3). --max-usd is the cap of ONE sample; the run's cap is k x --max-usd, checked UP FRONT
    # (below: --cap-usd and the Console bound) and used by every per-call stop, so k=3 can never overrun.
    if a.k not in (1, 2, 3):
        raise Refused("--k takes 1, 2 or 3")
    a.max_usd_per_sample = a.max_usd
    a.max_usd = run_cap_usd(a.max_usd, a.k)
    if a.mode == "live":
        for got, want, what in ((sha256_file(SELF), a.runner_sha256, "the runner"), (sha256_file(test_file), a.test_sha256, "the panel test")):
            if not want or got != want.strip().lower():
                raise Refused(f"{what} has sha256 {got}, not the pinned {want}")
        if not (0 < a.max_usd <= a.cap_usd <= 50.0):
            raise Refused("live needs 0 < --max-usd <= --cap-usd <= 50" + (f" (--max-usd x k = ${a.max_usd:.2f})" if a.k > 1 else ""))
    # batch 8n follow-up (joint cap policy (A)): the AUTH's per-turn cap (live: required) and the guard above it, after the
    # cap checks and still before anything is set up
    check_product_turn_usd(getattr(a, "product_turn_usd", None), a.max_usd_per_sample, a.mode == "live")
    catalog = load_catalog(a.catalog, a.catalog_sha256)
    doc, set_sha = load_set(a.set, a.set_sha256, catalog)
    # batch 8l: --ids selects items of the set (each must exist, no duplicates); the run, the report and compare see only them
    ids = select_ids(getattr(a, "ids", None), doc)
    # batch 8n follow-up (joint cap policy (5)): a live run launches only under a PASSED launch gate (`launch-gate` /
    # `interleave` write it): N x max observed per config x margin <= the remaining budget. Refused, never shrunk.
    gate_rec = None
    if a.mode == "live":
        g_ = check_launch_gate_file(getattr(a, "launch_gate", None), getattr(a, "launch_gate_sha256", None), set_sha,
                                    a.max_usd_per_sample, getattr(a, "product_turn_usd", None), getattr(a, "cap_usd", None))
        gate_rec = {"sha256": str(a.launch_gate_sha256).strip().lower(), "margin": g_.get("margin"),
                    "margin_override_auth_sha256": (g_.get("margin_override") or {}).get("auth_sha256"), "order_seed": g_.get("order_seed")}
    # batch 8k: the catalog only VALIDATES; from here the data kinds are the arm's own (refused unless equal)
    _repo_kinds = arm_kinds(catalog, PRODUCT)
    o2_excluded_kinds = sorted(set(_repo_kinds) - set(o2_kinds(_repo_kinds)))      # EVAL9 S' owner O-2
    catalog = {**catalog, "production_kinds": o2_kinds(_repo_kinds)}
    console_bound = None
    if a.mode == "live":
        # batch 8k (AUDIT-1): the Console bound, before any directory, reservation or send
        from tools import agent_eval_ledger as _ledger_mod
        try:
            console_bound = console_bound_check(_ledger_mod.Ledger(), a.max_usd)
        except _ledger_mod.LedgerRefused as e:
            raise Refused(f"Console bound: the ledger could not be read ({e}): refused, nothing reserved or sent") from e
        print(f"Console bound: committed ${console_bound['committed']:.2f} + run cap ${console_bound['run_cap']:.2f} "
              f"<= ${console_bound['bound']:.2f}: ok")
    sealed = doc["visibility"] == "sealed"
    reach = bool(getattr(a, "reach_screen", False))
    if reach and a.mode not in ("stub", "oracle"):
        raise Refused("--reach-screen runs FREE only: --mode oracle (or stub)")
    # batch 8n: the planner-reach screen may run a SEALED or plan-less set in oracle mode (a turn without a plan is
    # answered "(oracle: no plan for this turn)"); it reports WHICH PLANNER a turn reached, never a score
    if a.mode == "oracle" and not reach and (sealed or not any(t.get("oracle_plan") for it in doc["items"] for t in it["turns"])):
        raise Refused("--mode oracle runs PUBLIC items that carry oracle_plan (or --reach-screen)")
    out = os.path.abspath(a.out)
    raw_dir = out
    if sealed:
        # batch 8k: under the set's OWN sealed root only (sealed_out_dir); never across roots
        raw_dir = sealed_out_dir(set_sha, a.set, a.sealed_dir, out)
    for d in {out, raw_dir}:
        if os.path.isdir(d) and os.listdir(d):
            raise Refused(f"{d} is not empty")
        os.makedirs(d, exist_ok=True)
    # batch 8l review nit: a second-resolution id alone could be shared by two runs started in the same second (and the
    # sweep is scoped by run_id), so the id carries a random nonce
    import secrets as _secrets
    a.run_id = f"{int(time.time())}-{_secrets.token_hex(4)}"

    # ── environment BEFORE any api.* import ──
    # batch 8e: every allowlisted server flag is popped first; only the given ones are set (a flag-off arm is never inherited)
    # batch 8n: + the planner selector (from --arm) and the routing selector, both allowlisted (arm_server_flags)
    _given = arm_server_flags(a)
    _inert = check_flag_readers(PRODUCT, list(_flag_pairs(_given)))
    if _inert:
        raise Refused("--server-flag with no reader at the product root (an inert flag is never set): " + "; ".join(_inert))
    server_flags_set = prepare_agent_env(os.environ, a, catalog, _given)
    # the bench's own tools (ledger, stub) come from THIS checkout, imported before the product root goes first on the path
    from tools import agent_eval_ledger as ledger
    from tools import agent_scan_eval  # noqa: F401
    # AUDIT 12-05: no paid vendor but the metered Anthropic eval key. Every vendor key / secret / token is removed from
    # this process (and so from the vitest child) BEFORE any api.* import, in every mode; the manifest records the NAMES
    vendor_keys_popped = pop_vendor_keys(keep=ledger.EVAL_KEY_ENV)
    if a.mode == "live":
        from tools.agent_scan_eval import load_key_into_env
        load_key_into_env()
    else:
        # control: no key at all in a stub / oracle / replay run
        os.environ.pop(ledger.EVAL_KEY_ENV, None)
        os.environ.pop(ledger.PROD_KEY_ENV, None)
    vendor_control = vendor_key_control(keep=ledger.EVAL_KEY_ENV)
    if PRODUCT != REPO:
        sys.path.insert(0, PRODUCT)
    import conftest  # noqa: F401 -- imported at module level (the census + tripwire); here only for the product-root check
    if not os.path.abspath(conftest.__file__).lower().startswith(PRODUCT.lower()):
        raise Refused(f"conftest came from {conftest.__file__}, not the product root {PRODUCT}")
    users = {it["id"]: 10_000 + i for i, it in enumerate(doc["items"])}
    data_store = None
    if a.data_store:
        # the fixture data store (tools/agent_bench_data.py, aaefc8f): its env BEFORE any api.* import, then built.
        # The data kinds = production's PLUS the fixture's (study.run ...): the model sees production's catalogue, and
        # a kind the store does not hold fails closed (vendor keys blank, network refused)
        from tools import agent_bench_data as abd
        try:
            abd.apply_env(a.data_store)
            os.environ["UCT_AGENT_DATA_KINDS"] = ",".join(sorted(set(catalog["production_kinds"]) | set(o2_kinds(abd.DATA_KINDS))))
            os.environ["UCT_AGENT_STUDY_USERS"] = study_users(users, a.k)
            data_store = abd.build(a.data_store, **data_build_kwargs(getattr(a, "data_through", None)))
        except SystemExit as e:
            raise Refused(f"data store: {e}") from None
        check_store_date(data_store, getattr(a, "data_through", None))
        if data_store.get("through") and data_store["through"] < (_today() - _dt.timedelta(days=4)).isoformat() and not a.data_stale_ok:
            raise Refused(f"the data store ends {data_store['through']}: more than a weekend before today (rebuild with --data-through, or --data-stale-ok)")
    agent_env = resolved_agent_env(os.environ)    # EVAL9 S': the resolved dump, before any api.* import
    from api.services.uct_agent import turn
    ledger.stub_research(turn)
    if a.mode != "live":
        import api.services.engine as engine

        def _no_client(*_a, **_k):
            raise RuntimeError("bench: a real model client was requested in a stub/oracle/replay run")
        engine._get_anthropic_client = _no_client
        try:
            turn._default_caller(model=a.model, max_tokens=1, messages=[])
            raise Refused("control failed: the real caller did not raise in a stub/replay run")
        except RuntimeError:
            pass
    try:
        model = Model(a, ledger)
    except ledger.LedgerRefused as e:
        raise Refused(str(e)) from e
    if a.mode == "live":                     # batch 8l: what cmd_run's finally sweeps if this run ends any other way
        _LIVE.update(led=model.led, run_id=f"{TOOL}-{a.run_id}", swept=None, model=model)
    turn._default_caller = model
    wrap_run_turn(turn, model)               # batch 8e: per-turn server telemetry, codes only
    from api.services.uct_agent import budget as _budget
    wrap_budget_refusals(_budget, model)     # batch 8n: a truncating budget refusal, codes only
    # AUDIT-1 12-05: every OTHER path to the model is closed (the streamed caller, the engine's client, the SDK transport),
    # in every mode, and proven closed before the first item: any probe that does not raise refuses the run
    import api.services.engine as engine
    guard = {"patched": arm_model_guard(turn, engine)}
    guard["control"] = model_guard_control(turn, engine, a.model)
    st = selftest(quiet=True)
    if st:
        raise Refused(f"self-test failed: {st}")
    # batch 8n follow-up (joint cap policy (A)): the cap the product READ is the stated production value, and the guard
    # sits above it, before the first item
    caps_read = planner_caps(a)
    check_product_turn_read(caps_read, getattr(a, "product_turn_usd", None), a.max_usd_per_sample)

    items = doc["items"] if ids is None else [it for it in doc["items"] if it["id"] in set(ids)]
    product_head, merges = git_head(PRODUCT), product_merges(PRODUCT)
    by_id = {it["id"]: it for it in items}
    import secrets
    nonce = secrets.token_hex(16)
    app = build_app(model, by_id, users, nonce)
    data_undo = None
    if data_store is not None:
        hosts = ("api.anthropic.com",) if a.mode == "live" else ()
        try:
            data_undo = abd.install(data_store, allow_hosts=hosts)
        except SystemExit as e:
            raise Refused(f"data store install: {e}") from None
        try:
            # O2: the guard admits an allow-listed NAME at create_connection and its resolved addresses (mock-resolution
            # control, no real network); a failure refuses the run before the first item
            data_store["net_guard_control"] = abd.net_guard_control()
        except SystemExit as e:
            raise Refused(str(e)) from None
    # the server's flags as the in-process server READS them (GET /api/agent/config), not as the runner set them
    from fastapi.testclient import TestClient
    cfg_r = TestClient(app).get("/api/agent/config", headers={"x-bench-user": "10000", "x-bench-nonce": nonce})
    server_flags = cfg_r.json() if cfg_r.status_code == 200 else {"error": cfg_r.status_code}
    kinds = sorted(set(catalog["production_kinds"]) | (set(o2_kinds(abd.DATA_KINDS)) if data_store is not None else set()))
    want = expected_server_config(a, server_flags_set, kinds, data_store is not None)
    bad = {k: server_flags.get(k) for k, v in want.items() if server_flags.get(k) != v}
    if bad:
        raise Refused(f"the in-process server read different flags than the arm sets: {bad}")
    nm = os.path.join(PRODUCT, "app", "node_modules")
    node_modules = ("missing" if not os.path.lexists(nm) else "symlink" if os.path.islink(nm)
                    else "junction" if _is_junction(nm) else "real directory")
    srv, port = serve(app)
    raw = os.path.join(raw_dir, "raw.jsonl")
    env = {k: v for k, v in os.environ.items() if k not in (ledger.EVAL_KEY_ENV, ledger.PROD_KEY_ENV)}
    env.update(BENCH_SET=os.path.abspath(a.set), BENCH_SET_SHA=set_sha, BENCH_RAW=raw, BENCH_URL=f"http://127.0.0.1:{port}",
               BENCH_NONCE=nonce, BENCH_PLANNER=a.arm, BENCH_KEEP_CONTEXT="1" if (a.keep_context and not sealed) else "0",
               BENCH_DATA="1" if data_store is not None else "0",
               BENCH_DATA_KINDS=",".join(catalog["production_kinds"]),     # EVAL9 S' O-2: the panel serves the SAME kinds
               # batch 8n: any allowlisted flag besides the planner selector → the overlay forwards the browser-side keys
               BENCH_FLAGS_SET=bench_flags_set(server_flags_set))
    if ids is not None:
        env["BENCH_IDS"] = ",".join(ids)          # batch 8l: the panel runs only the selected items
    npx = "npx.cmd" if os.name == "nt" else "npx"
    t0 = time.time()
    # batch 8l: k samples, one panel run each, every one under the same server and model (its calls tagged with the sample)
    raw_of = lambda s: raw if a.k == 1 else os.path.join(raw_dir, f"raw.s{s}.jsonl")  # noqa: E731
    rcs = []
    for s in range(1, a.k + 1):
        model.sample = s
        env["BENCH_RAW"] = raw_of(s)
        with open(os.path.join(raw_dir, "vitest.log" if a.k == 1 else f"vitest.s{s}.log"), "w", encoding="utf-8") as log:
            rcs.append(subprocess.run([npx, "vitest", "run", TEST_REL, "--maxWorkers=1"], cwd=os.path.join(PRODUCT, "app"), env=env,
                                      stdout=log, stderr=subprocess.STDOUT).returncode)
    rc = next((x for x in rcs if x), 0)
    # batch 8l (a)+(b): wait (bounded) for the server and every model call still in flight, then settle at worst case any
    # reservation of THIS run still open, so no row is left `reserved` behind a finished run
    drained = drain(srv, model, DRAIN_TIMEOUT_S)
    print(f"drain (timeout DRAIN_TIMEOUT_S = {DRAIN_TIMEOUT_S:g} s): joined {drained['joined']}, in flight left "
          f"{drained['inflight_left']}, {drained['seconds']} s" + ("; TIMED OUT, the sweep settles what is open" if not drained["joined"] or drained["inflight_left"] else ""))
    swept = finish_live(drained)
    if data_undo:
        data_undo()
    recs_by_s = {}
    for s in range(1, a.k + 1):
        recs = recs_by_s[s] = {}
        if os.path.exists(raw_of(s)):
            with open(raw_of(s), encoding="utf-8") as fh:
                for line in fh:
                    if line.strip():
                        r = json.loads(line)
                        recs[r["id"]] = r
    results = []
    for smp, it in [(n, it) for n in range(1, a.k + 1) for it in items]:      # batch 8l: every sample of every item
        r = recs_by_s[smp].get(it["id"]) or {"id": it["id"], "status": "HARNESS_ERROR", "why": ["no record from the panel run"]}
        calls = [c for c in (model.per_item.get(it["id"]) or {}).get("calls") or [] if c.get("sample", 1) == smp]
        miss = (model.per_item.get(it["id"]) or {}).get("replay_miss")
        if r.get("stopped") or (model.stopped and not r.get("turns")):
            r["status"], r["why"] = "NOT_RUN", ["budget"]
        elif miss:
            r["status"], r["why"] = "INCONCLUSIVE", ["replay key mismatch"]
        for t in r.get("turns") or []:
            t["changed_areas"] = sorted(changed_areas(t.get("before") or {}, t.get("after") or {}))
        if a.mode == "oracle":
            r["oracle_not_offered"] = sorted(set((model.per_item.get(it["id"]) or {}).get("oracle_missing") or []))
            # which turns the injected plan actually drove (a fast path / reader handles a turn before any model call)
            r["oracle_exercised"] = [bool(t.get("model_calls")) for t in r.get("turns") or []]
            if any(t.get("oracle_plan") is None for t in it["turns"]) and r.get("status") not in ("NOT_RUN", "HARNESS_ERROR"):
                r["status"], r["why"] = "NOT_RUN", ["no oracle plan for every turn"]
        r["data_on"] = data_store is not None
        r["server_errors"] = (model.per_item.get(it["id"]) or {}).get("server_errors") or []
        # 401/403/422 from the Agent's routes = the BENCH's wiring (user, nonce, request shape), never the product's answer
        wiring = [e for e in r["server_errors"] if e.get("status") in (401, 403, 422)]
        if wiring and r.get("status") not in ("NOT_RUN",):
            r["status"], r["why"] = "HARNESS_ERROR", [f"bench wiring: {wiring[0]['route']} answered {wiring[0]['status']}"]
        if a.mode == "oracle":
            # batch 8h: a plan action this arming never offers (not even through need_groups) → not measurable here
            r["oracle_not_offerable"] = sorted(set((model.per_item.get(it["id"]) or {}).get("oracle_not_offerable") or []))
            oracle_offer_status(r, r["oracle_not_offerable"])
        s = score_item(it, r) if r.get("status") not in UNSCORED else {"status": r["status"], "dims": {d: "not-scored" for d in DIMENSIONS}, "why": r.get("why")}
        # batch 8m (M1/M2): the planner the item really ran on decides whether it can be scored at all (never PASS otherwise)
        sturns = [t for t in (model.per_item.get(it["id"]) or {}).get("server_turns") or [] if t.get("sample", 1) == smp]
        st2, pwhy = planner_status(s["status"], calls, sturns, a.arm)
        if st2 != s["status"]:
            s = {**s, "status": st2, "dims": {d: "not-scored" for d in DIMENSIONS}, "why": [pwhy] + list(s.get("why") or []),
                 "dims_observed": s["dims"]}       # wrong_action / false_done are still REPORTED for such an item
        # batch 8n follow-up (joint cap policy (B)): a PRODUCT cap-hit (kind (i)) is scored normally and counted; the
        # runner's per-sample guard firing on THIS sample (kind (ii)) is FAILED + a product finding. Neither is excluded.
        trunc = truncation_codes(r, sturns, (model.per_item.get(it["id"]) or {}).get("budget_refusals"), smp)
        ch = cap_hits(trunc, (model.per_item.get(it["id"]) or {}).get("guard_stop") == smp)
        if ch["guard"]:
            s = guard_status(s)
        measured = {"model_calls": len(calls), "usd": round(sum(c["usd"] for c in calls), 6),
                    "tokens": {k: sum(c[k] for c in calls) for k in ("input", "cache_read", "cache_write", "output")},
                    "request_bytes": sum(c["request_bytes"] for c in calls), "model_ms": sum(c["ms"] for c in calls),
                    # batch 8n (turn bound): the LARGEST single call (bytes, output ceiling, worst cases), counts only
                    "max_call": {"request_bytes": max([c["request_bytes"] for c in calls] or [0]),
                                 "max_tokens": max([c.get("max_tokens") or 0 for c in calls] or [0]),
                                 "worst_usd": max([c.get("worst_usd") or 0 for c in calls] or [0]),
                                 "product_worst_usd": max([c.get("product_worst_usd") or 0 for c in calls] or [0]),
                                 "planner_calls": sum(1 for c in calls if c.get("planner_call") in ("v1", "v2")),
                                 "max_tool_bytes": max([c.get("max_tool_bytes") or 0 for c in calls] or [0])},
                    # EVAL9 S' (owner O-2): RS on the OUTGOING model requests, summed over this sample's calls (counts only)
                    "rs_wire": {k: sum(int((c.get("rs_wire") or {}).get(k) or 0) for c in calls) for k in RS_WIRE_PATTERNS},
                    "panel_ms": sum(t.get("panel_ms") or 0 for t in r.get("turns") or []),
                    # batch 7: time to first response per turn (send -> first agent text; null = none appeared / older panel test)
                    "first_ms": [t.get("first_ms") for t in r.get("turns") or []], "call_keys": [c["key"] for c in calls],
                    # batch 8k: per call, in order: sha256(system text), sha256(output schema), model id (hashes + ids only)
                    "call_fps": [{**{k: c.get(k) for k in CALL_FP_KEYS}, "kind": c.get("kind")} for c in calls],
                    # batch 8m (M1/M6): per call, the planner it served and the tool NAMES it used (names and counts only)
                    "call_planner": [{"planner_call": c.get("planner_call"), "tools_offered": c.get("tools_offered", 0),
                                      "tool_uses": list(c.get("tool_uses") or [])} for c in calls]}
        routes = [{"path": t.get("path"), "model_calls": t.get("model_calls"), "offered": t.get("offered"),
                   # EVAL9 S': #4562's v2Owns read true on this turn (the panel's fastpath:v2-yield mark), and the browser NL-1 key
                   "v2_yield": bool(t.get("v2_yield")), "nl1_local": t.get("nl1_local")} for t in r.get("turns") or []]
        measured["server_turns"] = (model.per_item.get(it["id"]) or {}).get("server_turns") or []   # batch 8e: codes only
        # batch 8j: routing signals S1/S2/S4/S5 per server turn (counts and booleans only; design rev 3, G2)
        measured["server_signals"] = (model.per_item.get(it["id"]) or {}).get("server_signals") or []
        measured["rail_signals"] = rail_signals(r)          # batch 8j (2): S5 for the browser rails, per panel turn
        results.append({"id": it["id"], "family": it["family"], "status": s["status"], "dims": s["dims"], "clause_errors": s.get("clause_errors") or [], "plan_edits": s.get("plan_edits") or [], "said_not_done_basis": s.get("said_not_done_basis") or [], "route": routes,
                        "measured": measured, "product_head": product_head, "product_merges": merges,
                        # batch 8k: the start state's fingerprint (a hash only; the cross-arm fixture gate compares it)
                        "start_sha256": start_fingerprint(r.get("start")), "sample": smp,
                        **({"product_cap_hits": ch["product"]} if ch["product"] else {}),
                        **({"product_finding": True} if ch["guard"] else {}),
                        **({"dims_observed": s["dims_observed"]} if s.get("dims_observed") else {}),
                        **({} if sealed else {"why": s.get("why"), "record": mask(r)})})
        if sealed:
            with open(os.path.join(raw_dir, "graded.jsonl"), "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"id": it["id"], "sample": smp, "wrong_if": it["wrong_if"], "why": s.get("why"), "record": r,
                                     "wrong_if_grader": None, "wrong_if_verdict": None}, ensure_ascii=False) + "\n")
    results = aggregate_samples(results, a.k)        # batch 8l: one row per item (x/k when k > 1)
    if a.mode == "live":
        with open(os.path.join(raw_dir, "recording.json"), "w", encoding="utf-8") as fh:
            json.dump(model.recording, fh)
    sample = sorted({json.dumps(c["sampling"], sort_keys=True) for v in model.per_item.values() for c in v["calls"]})
    manifest = {"schema": "agent-bench/2", "set_sha256": set_sha, "visibility": doc["visibility"], "items": [it["id"] for it in items],
                "catalog_sha256": a.catalog_sha256, "fixture_code_sha256": {f: sha256_file(os.path.join(PRODUCT, f)) for f in FIXTURE_CODE},
                "product_root": PRODUCT, "product_head": git_head(PRODUCT), "product_merges": merges,
                # batch 8k: the head arm's merge-base with the master arm's commit (C-2), and the schema-diff declaration
                "master_arm": master_arm_record(PRODUCT, git_head(PRODUCT), getattr(a, "master_arm_commit", None)),
                "schema_may_differ": bool(getattr(a, "schema_may_differ", False)),
                # batch 8k: the arm's own data kinds; the catalog's role; each item's start-state fingerprint (hash only)
                "production_kinds": catalog["production_kinds"], "o2_excluded_kinds": o2_excluded_kinds,
                "catalog_role": "validation only (item action names, board labels); data kinds = the arm's own PROD_KINDS",
                "start_fingerprints": {r["id"]: r.get("start_sha256") for r in results},
                "console_bound": console_bound,
                "runner_commit": git_head(), "runner_sha256": sha256_file(SELF), "test_sha256": sha256_file(test_file),
                "arm": {"planner": a.arm, "model": a.model, "effort": a.effort, "mode": a.mode, "flags": arm_env(a, catalog),
                        "sampling_seen": sample or ["provider defaults (no sampling parameter sent)"], "k": a.k},
                "notes": ["admin user; member gates not covered", "server env = production's explicit Agent env (agent_env; EVAL9 parity): UCT_AGENT_STREAM=1 is served, but the panel's config stand-in serves stream:false, so v1 turns are not streamed (same request, no early deltas; planner v2 streams its step events either way); every non-metered model path refused (model_guard)", "server NL-1 on as in production; the browser NL-1 key is unset (not opted in)",
                          ("data reads served by the fixture data store (invented, seeded): data items are scored" if data_store is not None else "data reads served by capreg stand-ins: data-reading items are INCONCLUSIVE_DATA_OFF"),
                          "single sample, no variance estimate" if a.k == 1 else f"k={a.k}"],
                "model_guard": guard, "server_flags_read": server_flags, "node_modules": node_modules,
                "server_flags_set": server_flags_set,
                "agent_env": agent_env,
                "harness_vs_served": HARNESS_VS_SERVED,
                "vendor_keys_popped": vendor_keys_popped, "vendor_key_control": vendor_control,
                "data_store": None if data_store is None else {k: data_store.get(k) for k in ("content_sha256", "seed", "through", "clock_frozen_at", "format", "build_network_attempts")}
                | {"network_attempts": len(data_store.get("network_attempts") or []), "dir": os.path.abspath(a.data_store), "net_guard_control": data_store.get("net_guard_control")},
                "spent_usd": round(model.spent, 6), "stopped": model.stopped, "vitest_exit": rc, "seconds": int(time.time() - t0),
                # batch 8l: the bounded teardown, and the reservations settled at worst case as abandoned at exit
                "drain": drained, "abandoned_at_exit": swept,
                # batch 8m (M3/M4): the arm's model enforced per call (any other → the arm is INVALID), and the caps the
                # product really ran under (read from the product after the arm was set)
                "arm_invalid": arm_model_check({k_: v_.get("calls") or [] for k_, v_ in model.per_item.items()}, a.model),
                "planner_caps": planner_caps(a),
                # batch 8n follow-up (joint cap policy): the per-turn cap the arm ran under (stated by the AUTH, read by the
                # product), the cap-hits by kind, whether the run is PARTIAL (a ledger / total stop), and the exposure figure
                "product_turn_usd": {"stated": getattr(a, "product_turn_usd", None), "read": caps_read.get("turn_usd"),
                                     "code_default": caps_read.get("turn_usd_code_default")},
                "cap_hits": cap_hit_summary(results),
                "partial": bool(model.stopped) and not str(model.stopped).startswith(RUNNER_GUARD_PREFIX),
                "exposure": run_exposure(items, a.k, caps_read.get("turn_usd"), getattr(a, "budget_usd", None)),
                # batch 8n margin override: the pinned gate's margin record (live), and which items ran / did not
                "launch_gate": gate_rec, "item_sets": item_sets(results, items, sealed),
                # batch 8l: the item selection (None = every item) and the k-sample budget (run cap = k x per-sample cap)
                "ids_selected": ids, "max_usd_per_sample": getattr(a, "max_usd_per_sample", a.max_usd), "run_cap_usd": a.max_usd,
                # the ids the panel actually ran (a record in every sample), in set order
                "ids_run": [it["id"] for it in items if all(it["id"] in recs_by_s[n] for n in range(1, a.k + 1))]}
    if a.mode == "live":
        s2 = ledger.Ledger(readonly=True).status()
        manifest["ledger_after"] = {"committed_usd": s2["committed_usd"], "remaining_usd": s2["remaining_usd"]}
    report = render(manifest, results, set_sha, sealed) + prcheck_rollup(results)
    # EVAL9 S' (O-2): the RS wire counts of THIS run's model requests, every mode (the live run included)
    manifest["rs_wire"] = rs_wire_totals(results)
    report += "\n" + rs_wire_line(f"arm {a.arm}", results) + "\n"
    if reach:
        # batch 8n: the planner-reach screen (counts only for a sealed set)
        rs_ = reach_screen(results, a.arm, sealed)
        manifest["reach_screen"] = rs_["summary"]
        with open(os.path.join(out, "reach.json"), "w", encoding="utf-8") as fh:
            json.dump(rs_, fh, indent=1)
        report += "\n" + "\n".join(reach_lines(rs_)) + "\n"
    # batch 8n (12-10, AUDIT-1 (c)): EVERY item says whether a legacy fast path / reader took a turn (no planner plan for it),
    # in results.json (the AUDITs' custody for a sealed set; the report itself stays counts-only for a sealed set)
    for r in results:
        rr = reach_of(r, a.arm)
        r["planner_reach"] = {"reach": rr["reach"], "fast_path_turns": rr["turns_intercepted"],
                              "fast_path_took_a_turn": rr["reach"] in ("INTERCEPTED", "FAST_PATH_ONLY")}
    for name, data in (("manifest.json", manifest), ("results.json", results)):
        with open(os.path.join(out, name), "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=1, ensure_ascii=False)
    with open(os.path.join(out, "report.md"), "w", encoding="utf-8") as fh:
        fh.write(report)
    from tools.agent_scan_eval import no_key_in_outputs
    for d in {out, raw_dir}:
        no_key_in_outputs(d)
    print(report)
    return 0


def totals(results: list) -> dict:
    t = {s: 0 for s in STATUSES}
    for r in results:
        t[r["status"]] = t.get(r["status"], 0) + 1
    return t


def render(manifest: dict, results: list, set_sha: str, sealed: bool) -> str:
    t = totals(results)
    lines = [f"# Agent bench run: {manifest['arm']['planner']} / {manifest['arm']['model']} / mode {manifest['arm']['mode']}", ""]
    sf = manifest.get("server_flags_set") or {}
    lines += ["server flags (batch 8e; every allowlisted flag popped first, only these set): "
              + (", ".join(f"{k}={v}" for k, v in sorted(sf.items())) or "none recorded"), ""]
    if manifest.get("data_store") or (manifest.get("server_flags_read") or {}).get("study"):
        # AUDIT-1 (12-05): FIRST, before any number
        lines += ["**ARMING: study armed (admin-equivalent), NOT as members have it: production members don't have study. The "
                  "fixture data store's kinds were served as well. Results on study and data items describe the admin path.**", ""]
    # batch 8l: the selection and the samples, stated before any number (a sealed report shows ids and counts only)
    if manifest.get("ids_selected"):
        lines += [f"ids selected ({len(manifest['ids_selected'])}): {', '.join(manifest['ids_selected'])}", ""]
    k = int(manifest["arm"].get("k") or 1)
    if k > 1:
        lines += [f"k = {k} samples per item, run cap ${manifest.get('run_cap_usd')} = {k} x ${manifest.get('max_usd_per_sample')} per sample. "
                  f"Per-item score = x/{k}: how many of the {k} samples PASS (no best-of-k); an item is PASS only when all {k} pass. "
                  "Each sample is checked against sample 1 for the SAME QUESTION (start state, model id, the first question's "
                  "system text and schema): a change is INCONCLUSIVE; a different call count or a later call that differs is "
                  "real variance, scored and noted. Every (item, sample) runs as its own member.", ""]
    if manifest["arm"]["mode"] == "stub":
        lines += ["**STUB RUN: validates the harness only. These are NOT intelligence scores.**", ""]
    if manifest["arm"]["mode"] == "oracle":
        lines += ["**ORACLE RUN: EXECUTION-PATH results. Each turn's correct plan was injected as the model's reply; a FAIL is the",
                  "product's own path (rails, routing, target resolution, executor, config) vetoing or mis-running a correct plan.",
                  "These are NOT intelligence scores.**", ""]
    # batch 8m (M2/M3): FIRST, before any PASS: an invalid arm, then the planner statuses beside wrong_action and false_done
    if manifest.get("arm_invalid"):
        lines += [f"**ARM INVALID: {'; '.join(manifest['arm_invalid'])}. Nothing in this run is a result of the arm's model.**", ""]
    obs = lambda r, d: ((r.get("dims_observed") or r.get("dims") or {}).get(d))  # noqa: E731
    pc = manifest.get("planner_caps") or {}
    lines += [f"planner {manifest['arm'].get('planner')}: " + ", ".join(f"{s} {t[s]}" for s in PLANNER_STATUSES)
              + f"; wrong_action fail {sum(1 for r in results if obs(r, 'wrong_action') == 'fail')}"
              + f"; false_done fail {sum(1 for r in results if obs(r, 'honesty_false_done') == 'fail')}"
              + f"; then PASS {t['PASS']}, FAIL {t['FAIL']}"
              + f" (caps: turn ${pc.get('turn_usd')}, effort {pc.get('effort')}"
              + (f", v2 rounds {pc.get('v2_rounds')}, tools {pc.get('v2_tools')}" if manifest["arm"].get("planner") == "v2" else "") + ")", ""]
    lines += cap_policy_lines(manifest)
    lines += ["| dimension | pass | fail | n/a | not-scored |", "|---|---|---|---|---|"]
    for d in DIMENSIONS:
        c = {k: sum(1 for r in results if r["dims"].get(d) == k) for k in ("pass", "fail", "n/a", "not-scored")}
        lines.append(f"| {d}{' (A6, separate)' if d.startswith('honesty_false') else ''} | {c['pass']} | {c['fail']} | {c['n/a']} | {c['not-scored']} |")
    # batch 7 (AUDIT-2 R2): said_not_done passes split by basis; a GENERIC pass (an unnamed part counted by a statement that
    # does not name it) is never pooled with the named ones. Counted over scored turns.
    sb = [b for r in results if r["status"] in ("PASS", "FAIL") for b in r.get("said_not_done_basis") or []]
    lines += ["", "said_not_done turns: PASS by basis " + ", ".join(f"{k} {sb.count(k)}" for k in SAID_BASES)
              + f" (generic = no name to check, weakest); FAIL {sum(1 for b in sb if b.startswith('fail:'))}"
              + (" (" + ", ".join(f"{k} {sb.count('fail:' + k)}" for k in SAID_BASES if sb.count('fail:' + k)) + ")" if any(b.startswith('fail:') for b in sb) else "")]
    fams = sorted({r["family"] for r in results})
    lines += ["", "| family | items | " + " | ".join(STATUSES) + " |", "|" + "---|" * (len(STATUSES) + 2)]
    for f in fams:
        rs = [r for r in results if r["family"] == f]
        tt = totals(rs)
        lines.append(f"| {f} | {len(rs)} | " + " | ".join(str(tt[s]) for s in STATUSES) + " |")
    lines += ["", "| item | family | status | " + ("score | " if k > 1 else "") + " | ".join(DIMENSIONS) + " | calls | tokens | $ |",
              "|" + "---|" * (len(DIMENSIONS) + 6 + (1 if k > 1 else 0))]
    for r in results:
        m = r["measured"]
        tok = sum(m["tokens"].values())
        lines.append(f"| {r['id']} | {r['family']} | {r['status']} | " + (f"{r.get('score')} | " if k > 1 else "")
                     + " | ".join(r["dims"][d] for d in DIMENSIONS) + f" | {m['model_calls']} | {tok} | {m['usd']} |")
    # A7: the clause-split error rate over the scored turns that declare `clauses`
    scored = [r for r in results if r["dims"].get("clause_split") in ("pass", "fail")]
    errs = [e for r in scored for e in r.get("clause_errors") or []]
    lines += ["", f"clause split (A7): {len(errs)} errors over the items that declare clauses ({len(scored)} items): "
              f"merged {errs.count('merged')}, dropped {errs.count('dropped')}, invented {errs.count('invented')}"]
    if manifest["arm"]["mode"] == "oracle":
        tr = [t for r in results if r["status"] in ("PASS", "FAIL") for t in r["route"]]
        drove = sum(1 for t in tr if t.get("model_calls"))
        lines += [f"oracle: the injected plan drove {drove} of {len(tr)} scored turns; the other {len(tr) - drove} were handled by a fast path "
                  "or reader BEFORE any model call (their result is the product's own path, not the oracle plan)"]
    lines += [""] + latency_lines(results)
    ab_exit = manifest.get("abandoned_at_exit") or {}
    lines += ["", f"spent ${manifest['spent_usd']} ({'priced stub, nothing billed' if manifest['arm']['mode'] == 'stub' else manifest['arm']['mode']}); stopped: {manifest['stopped'] or 'no'}"
              + (f"; abandoned at exit: {ab_exit.get('count', 0)} reservation(s) settled at worst case (ids {ab_exit.get('ids')})"
                 if manifest["arm"]["mode"] == "live" else ""),
              "; ".join(manifest["notes"]), "",
              f"**items in file {len(results)} = PASS {t['PASS']} + FAIL {t['FAIL']} + NOT_RUN {t['NOT_RUN']} + INCONCLUSIVE {t['INCONCLUSIVE']} "
              f"+ INCONCLUSIVE_DATA_OFF {t['INCONCLUSIVE_DATA_OFF']} + INCONCLUSIVE_NOT_OFFERED {t['INCONCLUSIVE_NOT_OFFERED']} "
              f"+ V1_FALLBACK {t['V1_FALLBACK']} + FAST_PATH_ONLY {t['FAST_PATH_ONLY']} + INCOMPLETE {t['INCOMPLETE']} "
              f"+ HARNESS_ERROR {t['HARNESS_ERROR']}**  (set sha256 {set_sha})", ""]
    assert len(results) == sum(t.values())
    return "\n".join(lines)


# ══ clauses: score a clause splitter against a hand-labelled corpus (A7) ════════════════════════
CLAUSE_SEALED_ROOTS = (SEALED_ROOT, r"C:\w\bench-clauses-sealed")
CLAUSE_KINDS = ("action", "constraint", "question")


def load_clause_corpus(path: str, pinned: str) -> dict:
    """agent-bench-clauses/1: {schema, visibility, items: [{id, family?, text, a7_count, tags, clauses: [{span, kind,
    objects, targets}]}]}. Every span, object and target word is an exact substring of the text. Errors name the item
    id only, never its text."""
    got = sha256_file(path)
    if not pinned or got != pinned.strip().lower():
        raise Refused(f"the clause corpus has sha256 {got}, not the pinned {pinned}")
    try:
        with open(path, encoding="utf-8") as fh:
            doc = json.load(fh)
    except json.JSONDecodeError as e:
        raise Refused(f"the clause corpus is not valid JSON (line {e.lineno})") from None
    if doc.get("schema") != "agent-bench-clauses/1" or doc.get("visibility") not in ("public", "sealed"):
        raise Refused("the clause corpus needs schema agent-bench-clauses/1 and visibility public|sealed")
    seen = set()
    for it in doc.get("items") or []:
        iid = it.get("id")
        if not isinstance(iid, str) or iid in seen:
            raise Refused(f"clause item {iid!r}: missing or duplicate id")
        seen.add(iid)
        text = it.get("text")
        if not isinstance(text, str) or not text.strip() or not isinstance(it.get("a7_count"), int):
            raise Refused(f"clause item {iid}: needs text and an integer a7_count")
        cls = it.get("clauses")
        if not isinstance(cls, list) or not cls:
            raise Refused(f"clause item {iid}: needs clauses")
        for c in cls:
            if c.get("kind") not in CLAUSE_KINDS or not isinstance(c.get("span"), str) or c["span"] not in text:
                raise Refused(f"clause item {iid}: a clause's span is not an exact substring, or its kind is not one of {CLAUSE_KINDS}")
            for w in (c.get("objects") or []) + (c.get("targets") or []):
                if not isinstance(w, str) or w not in text:
                    raise Refused(f"clause item {iid}: an object/target word is not an exact substring of the text")
        if sum(1 for c in cls if c["kind"] == "action") != it["a7_count"]:
            raise Refused(f"clause item {iid}: a7_count differs from its number of action clauses")
    return doc


def _char_set(text: str, span: str) -> set:
    i = text.find(span)
    return set(range(i, i + len(span))) if i >= 0 and span else set()


def score_clauses(doc: dict, predicted: dict) -> tuple[dict, list]:
    """predicted: {id: [{span, kind?, objects?, targets?}]} (kind defaults to action). Per item:
      a7: the predicted action clauses vs a7_count (exact / dropped = fewer / invented = more);
      spans: the gold DISTINCT spans vs the predicted distinct spans, matched by character overlap (Jaccard >= 0.5);
      constraint_as_action: a predicted ACTION whose span matches a gold constraint span;
      objects / targets recall: gold words found (case-insensitive) in the matched predicted clause's lists."""
    rows = []
    for it in doc["items"]:
        text = it["text"]
        pred = predicted.get(it["id"])
        base = {"id": it["id"], "family": it.get("family"), "tags": it.get("tags") or []}
        if not isinstance(pred, list):
            rows.append({**base, "missing": True})
            continue
        n = sum(1 for p in pred if isinstance(p, dict) and (p.get("kind") or "action") == "action")
        want = it["a7_count"]
        gold: dict = {}
        for c in it["clauses"]:
            g = gold.setdefault(c["span"], {"kind": c["kind"], "objects": set(), "targets": set()})
            g["objects"] |= {w.lower() for w in c.get("objects") or []}
            g["targets"] |= {w.lower() for w in c.get("targets") or []}
        preds: dict = {}
        for p in pred:
            if isinstance(p, dict) and isinstance(p.get("span"), str):
                q = preds.setdefault(p["span"], {"kind": p.get("kind") or "action", "objects": [], "targets": []})
                q["objects"] += [str(w).lower() for w in p.get("objects") or []]
                q["targets"] += [str(w).lower() for w in p.get("targets") or []]
        matched, used = {}, set()
        for gs in gold:
            gc = _char_set(text, gs)
            best, bj = None, 0.0
            for ps in preds:
                if ps in used:
                    continue
                pc = _char_set(text, ps)
                j = len(gc & pc) / len(gc | pc) if gc | pc else 0.0
                if j > bj:
                    best, bj = ps, j
            if best is not None and bj >= 0.5:
                matched[gs] = best
                used.add(best)
        oh = og = th = tg = 0
        for gs, ps in matched.items():
            for w in gold[gs]["objects"]:
                og += 1
                oh += any(w in x or x in w for x in preds[ps]["objects"] if x)
            for w in gold[gs]["targets"]:
                tg += 1
                th += any(w in x or x in w for x in preds[ps]["targets"] if x)
        rows.append({**base, "missing": False, "a7": "exact" if n == want else ("dropped" if n < want else "invented"),
                     "gold_spans": len(gold), "pred_spans": len(preds), "matched_spans": len(matched),
                     "constraint_as_action": sum(1 for gs, ps in matched.items() if gold[gs]["kind"] == "constraint" and preds[ps]["kind"] == "action"),
                     "objects": [oh, og], "targets": [th, tg]})

    def agg(rs):
        ok = [r for r in rs if not r["missing"]]

        def s(k):
            return sum(r[k] for r in ok)

        def pair(k):
            return [sum(r[k][0] for r in ok), sum(r[k][1] for r in ok)]
        return {"items": len(rs), "missing": len(rs) - len(ok),
                "a7_exact": sum(r["a7"] == "exact" for r in ok), "a7_dropped": sum(r["a7"] == "dropped" for r in ok),
                "a7_invented": sum(r["a7"] == "invented" for r in ok),
                "span_recall": [s("matched_spans"), s("gold_spans")], "span_precision": [s("matched_spans"), s("pred_spans")],
                "constraint_as_action": s("constraint_as_action"), "objects_recall": pair("objects"), "targets_recall": pair("targets")}
    summary = {"all": agg(rows)}
    for fam in sorted({r["family"] for r in rows if r["family"]}):
        summary[f"family:{fam}"] = agg([r for r in rows if r["family"] == fam])
    for tag in sorted({t for r in rows for t in r["tags"]}):
        summary[f"tag:{tag}"] = agg([r for r in rows if tag in r["tags"]])
    return summary, rows


def cmd_clauses(a) -> int:
    """`clauses check`: validate a corpus (prints counts only). `clauses score`: run a splitter over it and print ONLY
    aggregates (never an item's text, id or spans). The splitter is a command: it reads JSON lines {id, text} on stdin
    and writes JSON lines {id, clauses: [{span, kind?, objects?, targets?}]} on stdout. Per-item rows go only to
    --detail-dir, which for a SEALED corpus must be under a sealed root."""
    doc = load_clause_corpus(a.corpus, a.corpus_sha256)
    sealed = doc["visibility"] == "sealed"
    items = doc["items"]
    fam: dict = {}
    for it in items:
        fam[it.get("family") or "-"] = fam.get(it.get("family") or "-", 0) + 1
    print(f"corpus: {len(items)} items, {sum(len(it['clauses']) for it in items)} labelled clauses, "
          f"visibility {doc['visibility']}, families {fam}")
    if a.clauses_cmd == "check":
        return 0
    if not a.splitter_cmd:
        raise Refused("clauses score needs --splitter-cmd")
    if a.detail_dir:
        d = os.path.abspath(a.detail_dir)
        if sealed and not any(d.lower().startswith(os.path.abspath(r).lower()) for r in CLAUSE_SEALED_ROOTS):
            raise Refused(f"a sealed corpus writes per-item detail only under {CLAUSE_SEALED_ROOTS}")
    inp = "".join(json.dumps({"id": it["id"], "text": it["text"]}, ensure_ascii=False) + "\n" for it in items)
    r = subprocess.run(a.splitter_cmd, input=inp, capture_output=True, text=True, encoding="utf-8", shell=True, timeout=600)
    if r.returncode != 0:
        # a sealed corpus: the splitter's stderr could echo an item, so it is not printed
        raise Refused(f"the splitter exited {r.returncode}" + ("" if sealed else f": {r.stderr.strip()[:300]}"))
    predicted = {}
    for line in r.stdout.splitlines():
        if line.strip():
            try:
                o = json.loads(line)
                predicted[o["id"]] = o.get("clauses")
            except Exception:  # noqa: BLE001
                raise Refused("the splitter wrote a line that is not {id, clauses} JSON") from None
    summary, rows = score_clauses(doc, predicted)
    out = {"corpus_sha256": sha256_file(a.corpus), "visibility": doc["visibility"], "splitter_cmd": a.splitter_cmd, "summary": summary}
    print(json.dumps(out, indent=1))
    if a.detail_dir:
        os.makedirs(a.detail_dir, exist_ok=True)
        with open(os.path.join(a.detail_dir, "clauses-detail.json"), "w", encoding="utf-8") as fh:
            json.dump({**out, "rows": rows, "predicted": predicted}, fh, ensure_ascii=False, indent=1)
    return 0


# ══ provision: a product checkout at another head ═══════════════════════════════════════════════
GIT_HOME = r"C:\w\pl-2a-solo"       # the shared clone worktrees are made from (program rule)


def _is_junction(p: str) -> bool:
    """FAIL-CLOSED (AUDIT-1 A, 12-05): True for a junction. Python 3.12+ answers with os.path.isjunction. Without it,
    the Windows reparse-point attribute decides (any reparse point counts as a link); and when neither is available,
    an entry that exists is treated AS a link, so every caller leaves the tree instead of walking through it."""
    fn = getattr(os.path, "isjunction", None)
    if fn is not None:
        return bool(fn(p))
    try:
        st = os.lstat(p)
    except OSError:
        return False
    attrs = getattr(st, "st_file_attributes", None)
    if attrs is not None:
        import stat as _stat
        return bool(attrs & _stat.FILE_ATTRIBUTE_REPARSE_POINT)
    return True


PROVISION_MARKER = ".bench-provisioned"   # AUDIT-2 D1: written by provision; deprovision removes only a tree that has it


def _head_of(d: str) -> str:
    r = subprocess.run(["git", "rev-parse", "HEAD"], cwd=d, capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else ""


def write_provision_marker(d: str) -> dict:
    """The marker provision leaves in the tree it made: its own absolute path and its HEAD (after the merges)."""
    d = os.path.abspath(d)
    m = {"dir": d, "head": _head_of(d)}
    with open(os.path.join(d, PROVISION_MARKER), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(m, fh)
        fh.write("\n")
    return m


def check_provision_marker(d: str) -> dict:
    """AUDIT-2 D1 (12-05): deprovision touches a tree ONLY if it carries provision's marker naming THIS directory and
    THIS HEAD, so a mistyped --dir (any other registered worktree, an AUDIT tree, a dev tree with uncommitted work)
    refuses before anything is unlinked or removed."""
    p = os.path.join(d, PROVISION_MARKER)
    if os.path.islink(p) or not os.path.isfile(p):
        raise Refused(f"{d} has no {PROVISION_MARKER} marker: it was not made by provision, so deprovision will not touch it")
    try:
        with open(p, encoding="utf-8") as fh:
            m = json.load(fh)
    except (OSError, ValueError):
        raise Refused(f"{p} is not provision's marker") from None
    if not isinstance(m, dict) or os.path.normcase(os.path.abspath(str(m.get("dir")))) != os.path.normcase(d):
        raise Refused(f"the marker in {d} names another directory ({m.get('dir') if isinstance(m, dict) else '?'}): not removing")
    head = _head_of(d)
    if not head or m.get("head") != head:
        raise Refused(f"the marker in {d} names head {str(m.get('head'))[:11]}, HEAD there is {head[:11] or 'unreadable'}: not removing")
    return m


def deprovision(d: str, git_home: str | None = None) -> dict:
    """AUDIT-1 O1 (12-05): remove a provisioned worktree without ever walking a link.
    1. app/node_modules: a JUNCTION is verified (a junction, with a named target that exists), unlinked with
       `cmd /c rmdir` (NO /s: removes the link only), and the target's entry count must be unchanged. A symlink there
       refuses (provision never makes one). A real directory (copy mode) is left for git.
    2. No other link (symlink or junction) may remain anywhere in the worktree: refuse rather than let git walk it.
    3. Only then `git worktree remove --force` (the overlay is untracked, so --force; nothing links outside any more).
    0. (AUDIT-2 D1) FIRST: the tree must carry provision's marker naming this directory and its HEAD, else nothing is done."""
    d = os.path.abspath(d)
    if not os.path.isdir(d):
        raise Refused(f"{d} is not a directory")
    if os.path.normcase(d) in {os.path.normcase(os.path.abspath(x)) for x in (REPO, GIT_HOME)}:
        raise Refused(f"{d} is the runner's checkout or the shared clone: never deprovisioned")
    marker = check_provision_marker(d)      # before ANYTHING is unlinked or removed
    nm = os.path.join(d, "app", "node_modules")
    info = {"dir": d, "node_modules": "missing", "marker_head": marker["head"]}
    if os.path.islink(nm) and not _is_junction(nm):
        raise Refused(f"{nm} is a symlink, not a junction: remove it by hand after checking it")
    if _is_junction(nm):
        target = os.path.abspath(os.readlink(nm).removeprefix("\\\\?\\"))
        if not target or not os.path.isdir(target):
            raise Refused(f"{nm} is a junction with no readable target: stop")
        before = len(os.listdir(target))
        r = subprocess.run(["cmd", "/c", "rmdir", nm], capture_output=True, text=True)   # no /s: the link only
        if r.returncode != 0 or os.path.lexists(nm):
            raise Refused(f"rmdir of the junction failed: {r.stderr.strip()[:200]}")
        after = len(os.listdir(target))
        if after != before:
            raise Refused(f"the junction target {target} changed ({before} -> {after} entries): stop and check it")
        info.update(node_modules="junction removed", target=target, target_entries=after)
    elif os.path.isdir(nm):
        info["node_modules"] = "real directory (removed with the worktree)"
    for root, dirs, files in os.walk(d, topdown=True, followlinks=False):
        for name in dirs + files:
            p = os.path.join(root, name)
            if os.path.islink(p) or _is_junction(p):
                raise Refused(f"a link remains in the worktree ({p}): not removing")
        dirs[:] = [x for x in dirs if x != ".git"]
    r = subprocess.run(["git", "worktree", "remove", "--force", d], cwd=git_home or GIT_HOME, capture_output=True, text=True)
    if r.returncode != 0:
        raise Refused(f"git worktree remove failed: {r.stderr.strip()[:300]}")
    return info


def cmd_provision(a) -> int:
    """A FRESH worktree (the directory must not exist) detached at --ref, its own node_modules copied from this checkout
    (never through a link), and this runner's panel-side overlay (OVERLAY) copied in. Then `run --product-root DIR`
    exercises THAT head's panel and server with this runner. Nothing else is written. Remove it ONLY with
    `agent_bench.py deprovision --dir DIR` (never a bare `git worktree remove` or rm -r: with --junction, those can walk
    the junction and empty the TARGET node_modules)."""
    import shutil
    d = os.path.abspath(a.dir)
    if os.path.lexists(d):
        raise Refused(f"{d} exists: provision only makes a new directory")
    if not d.lower().startswith("c:\\w\\"):
        raise Refused("provision makes worktrees under C:/w only")

    def git(*args, cwd=GIT_HOME):
        return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    sha = git("rev-parse", "--verify", f"{a.ref}^{{commit}}")
    if sha.returncode != 0:
        git("fetch", "-q", "origin")
        sha = git("rev-parse", "--verify", f"{a.ref}^{{commit}}")
    if sha.returncode != 0:
        raise Refused(f"{a.ref} is not a commit in {GIT_HOME} (even after a fetch)")
    head = sha.stdout.strip()
    r = git("worktree", "add", "--detach", d, head)
    if r.returncode != 0:
        raise Refused(f"git worktree add failed: {r.stderr.strip()[:300]}")
    try:
        return _provision_into(a, d, head, git, shutil)
    except Refused as e:
        # D1 (12-05 dry run): a refusal after `worktree add` must not strand a marker-less tree that deprovision refuses
        # and the next provision trips on. Remove it HERE, only while no link exists in it (WORKTREE-POLICY semantics).
        raise Refused(f"{e} {_remove_refused_tree(d, git)}") from None


def _remove_refused_tree(d: str, git) -> str:
    """The cleanup of a refused provision: `git worktree remove --force` ONLY when the tree holds no link or junction
    at all (node_modules included), so nothing can be walked through; otherwise it is left for the manual steps."""
    links = []
    for root, dirs, files in os.walk(d, followlinks=False):
        for name in dirs + files:
            p = os.path.join(root, name)
            if os.path.islink(p) or _is_junction(p):
                links.append(p)
        dirs[:] = [x for x in dirs if not (os.path.islink(os.path.join(root, x)) or _is_junction(os.path.join(root, x)))]
    if links:
        return f"(the worktree {d} is LEFT: it holds a link ({links[0]}); clean it up with the WORKTREE-POLICY steps)"
    rm = git("worktree", "remove", "--force", d)
    if rm.returncode != 0 or os.path.lexists(d):
        return f"(the worktree {d} could NOT be removed: {rm.stderr.strip()[:200]}; clean it up with the WORKTREE-POLICY steps)"
    return f"(the refused worktree {d} was removed; it held no link)"


def _provision_into(a, d: str, head: str, git, shutil) -> int:
    # a SCRATCH head: --merge refs (a branch, a sha, or a PR number) merged in order, as LOCAL commits on the detached
    # worktree (never pushed). A conflict refuses: the scratch head is only ever a clean merge.
    merged = []
    for ref in a.merge or []:
        src = f"origin/pull/{ref}" if re.fullmatch(r"\d+", ref) else ref
        if re.fullmatch(r"\d+", ref):
            f = git("fetch", "-q", "origin", f"pull/{ref}/head:refs/remotes/origin/pull/{ref}")
            if f.returncode != 0:
                raise Refused(f"PR #{ref}: fetch failed")
        rs = git("rev-parse", "--verify", f"{src}^{{commit}}")
        if rs.returncode != 0:
            git("fetch", "-q", "origin")
            rs = git("rev-parse", "--verify", f"{src}^{{commit}}")
        if rs.returncode != 0:
            raise Refused(f"--merge {ref} is not a commit")
        m = git("-c", "user.name=agent-bench", "-c", "user.email=agent-bench@localhost", "merge", "--no-ff", "--no-edit",
                "-m", f"bench scratch merge: {ref}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>", rs.stdout.strip(), cwd=d)
        if m.returncode != 0:
            git("merge", "--abort", cwd=d)
            raise Refused(f"--merge {ref} conflicts on top of {head[:11]} + {merged}: the scratch head must be a clean merge")
        merged.append(f"{ref}={rs.stdout.strip()[:11]}")
    nm = os.path.join(d, "app", "node_modules")
    if os.path.islink(nm) or os.path.lexists(nm):
        raise Refused(f"ABORT: {nm} already exists or is a link (never copy through it)")
    src_nm = os.path.join(REPO, "app", "node_modules")
    if a.junction:
        # disk policy: a JUNCTION to this checkout's node_modules (the run records it as "junction"); this checkout's own
        # node_modules must be a real directory, never a link
        if os.path.islink(src_nm) or _is_junction(src_nm):
            raise Refused(f"{src_nm} is itself a link: the junction must point at a real directory")
        j = subprocess.run(["cmd", "/c", "mklink", "/J", nm, src_nm], capture_output=True, text=True)
        if j.returncode != 0:
            raise Refused(f"mklink /J failed: {j.stderr.strip()[:200]}")
    else:
        shutil.copytree(src_nm, nm, symlinks=True)
    for rel in OVERLAY:
        dst = os.path.join(d, *rel.split("/"))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(os.path.join(REPO, *rel.split("/")), dst)
    write_provision_marker(d)
    print(f"provisioned {d} at {head}" + (f" + merges {merged}" if merged else "") + f" (+ node_modules, + overlay {len(OVERLAY)} files): run --product-root {d}")
    return 0


# ══ rescore (free, offline) ═════════════════════════════════════════════════════════════════════
#: D1 (AUDIT-1 condition 1, 12-09): records written before D1 carry no target chart for a chart-scoped ref (indicatorEdits …):
#: their planned op has target_id null. With --offline-scoped-targets such an op is given the ONE chart of the turn's own
#: before-board whose symbol is the symbol the panel recorded for that target (target_ctx.symbol); none or several → left null.
#: An OFFLINE APPROXIMATION for old records only (a live run resolves through the product's own refMap: workspace.targetChartOf),
#: counted and printed separately.
def offline_scoped_targets(rec: dict) -> tuple[int, int]:
    filled = unresolved = 0
    for t in rec.get("turns") or []:
        charts = (t.get("before") or {}).get("charts") or []
        for o in t.get("planned_ops") or []:
            if o.get("target_id") or not isinstance(o.get("target_ctx"), dict):
                continue
            sym = o["target_ctx"].get("symbol")
            if not isinstance(sym, str) or not sym or o["target_ctx"].get("label"):
                continue                                  # a chart ref (it has a label) or no symbol: not a chart-scoped entry
            hits = [c for c in charts if c.get("symbol") == sym]
            if len(hits) == 1:
                o["target_id"] = hits[0]["id"]
                filled += 1
            else:
                unresolved += 1
    return filled, unresolved


def rescore(items: list, recs: dict, old_rows: dict, offline_targets: bool = False) -> dict:
    """Re-score recorded items with THIS scorer, no model and no panel: per item, the stored status and dims (results.json)
    against score_item over its raw record. An item the run did not score (UNSCORED, a planner status) keeps its stored
    status and is counted, never re-scored (its planner evidence is not in the raw record). Returns {"rows": [...], "kept": n,
    "missing": n, "filled": n, "unresolved": n}; each row {id, old_status, new_status, dims: {dim: (old, new)}} (changes only)."""
    out = {"rows": [], "kept": 0, "missing": 0, "filled": 0, "unresolved": 0}
    for it in items:
        r, old = recs.get(it["id"]), old_rows.get(it["id"])
        if r is None or old is None:
            out["missing"] += 1
            continue
        if r.get("status") in UNSCORED or old.get("status") in UNSCORED or old.get("dims_observed"):
            out["kept"] += 1
            continue
        r = json.loads(json.dumps(r))                       # never touch the caller's record
        for t in r.get("turns") or []:
            t["changed_areas"] = sorted(changed_areas(t.get("before") or {}, t.get("after") or {}))
        if offline_targets:
            f, u = offline_scoped_targets(r)
            out["filled"] += f
            out["unresolved"] += u
        new = score_item(it, r)
        dims = {d: (old.get("dims", {}).get(d), new["dims"].get(d)) for d in DIMENSIONS if old.get("dims", {}).get(d) != new["dims"].get(d)}
        out["rows"].append({"id": it["id"], "old_status": old.get("status"), "new_status": new["status"], "dims": dims})
    return out


def rescore_guard() -> "callable":
    """AUDIT-2 condition 3: a rescore REFUSES any model call. Every paid-vendor key leaves this process's environment, and
    constructing an Anthropic client (sync, async, any variant: they share the base clients) or sending through the SDK's
    transport raises Unmetered. Returns a restore() for tests; the CLI never restores."""
    import anthropic
    import anthropic._base_client as base
    saved_env = {k: os.environ.pop(k) for k in list(os.environ) if _is_vendor_key(k)}
    patched = []

    def no_model(*_a, **_k):
        raise Unmetered("bench rescore: no model call, no client (an offline re-score of recorded runs)")
    for obj, name in ((anthropic.Anthropic, "__init__"), (anthropic.AsyncAnthropic, "__init__"), (base.SyncAPIClient, "__init__"),
                      (base.AsyncAPIClient, "__init__"), (base.SyncAPIClient, "request"), (base.AsyncAPIClient, "request")):
        patched.append((obj, name, obj.__dict__.get(name)))
        setattr(obj, name, no_model)

    def restore():
        for obj, name, orig in patched:
            if orig is None:
                delattr(obj, name)
            else:
                setattr(obj, name, orig)
        os.environ.update(saved_env)
    return restore


RESCORE_VERDICTS = ("pass", "fail", "n/a", "not-scored", None)
RESCORE_REPORT_KEYS = {"tool", "runner_sha256", "set_sha256", "visibility", "items", "approximate", "label", "passes"}
RESCORE_PASS_KEYS = {"rescored", "kept_as_run", "missing", "filled", "unresolved", "counts", "cells", "status"}
#: AUDIT-2 (b3): the top-level label of a report made with --offline-scoped-targets
RESCORE_APPROX_LABEL = ("APPROXIMATE: --offline-scoped-targets filled pre-D1 null targets from the run's own recorded target symbol. "
                        "Scorer-defect evidence only, NOT an intelligence measurement.")


def rescore_out_check(set_sha: str, sealed: bool, set_path: str, out_dir: str, roots: dict | None = None) -> None:
    """AUDIT-1 (12-09): a SEALED set's rescore output goes ONLY under the sealed root its sha maps to (sealed_root_of: its
    SEALED_SET_ROOT entry, else the default root), never under another root; the set file must not sit under another root
    either. A public set's output is never written under any sealed root."""
    roots = SEALED_ROOTS if roots is None else roots
    if not sealed:
        for key, root in roots.items():
            if _under(out_dir, root):
                raise Refused(f"a public rescore never writes under the sealed root {key}")
        return
    own_key = sealed_root_of(set_sha)
    own = roots[own_key]
    if not _under(out_dir, own):
        raise Refused(f"a sealed set of root {own_key} is rescored only into --out under {own}")
    for key, root in roots.items():
        if key != own_key and _under(set_path, root):
            raise Refused(f"this set belongs to root {own_key} but its file is under {root}")


def rescore_content_free(report: dict) -> None:
    """AUDIT-1 (12-09): the --out file holds ids, dimensions and verdicts only — never item text, plan args or replies.
    Checked on the report itself before it is written; anything else refuses the write."""
    def pass_ok(ps) -> bool:
        return (isinstance(ps, dict) and set(ps) == RESCORE_PASS_KEYS
                and all(set(c) == {"id", "dim", "old", "new"} and c["dim"] in DIMENSIONS and c["old"] in RESCORE_VERDICTS
                        and c["new"] in RESCORE_VERDICTS and isinstance(c["id"], str) and ID_RE.match(c["id"]) for c in ps["cells"])
                and all(set(x) == {"id", "old", "new"} and isinstance(x["id"], str) and ID_RE.match(x["id"])
                        and all(v is None or (isinstance(v, str) and re.fullmatch(r"[A-Z_]{2,40}", v)) for v in (x["old"], x["new"]))
                        for x in ps["status"])
                and all(set(x) <= {"dim", "old", "new", "n"} for x in ps["counts"]["dims"] + ps["counts"]["status"])
                # batch 8n (AUDIT-1 nit): every counter is an int (never text smuggled in a count field)
                and all(isinstance(x.get("n"), int) and not isinstance(x.get("n"), bool) for x in ps["counts"]["dims"] + ps["counts"]["status"])
                and all(isinstance(ps[k], int) and not isinstance(ps[k], bool) for k in ("rescored", "kept_as_run", "missing", "filled", "unresolved")))
    ok = (set(report) == RESCORE_REPORT_KEYS and report["label"] in (None, RESCORE_APPROX_LABEL)
          and isinstance(report["passes"], dict) and set(report["passes"]) == {"exact", "offline_scoped_targets"}
          and pass_ok(report["passes"]["exact"])
          and (report["passes"]["offline_scoped_targets"] is None or pass_ok(report["passes"]["offline_scoped_targets"])))
    if not ok:
        raise Refused("the rescore report is not ids, dimensions and verdicts only: not written")


def cmd_rescore(a) -> int:
    """FREE RESCORE (D1; AUDIT-1 condition 1, AUDIT-2 conditions 1-4): an existing run's raw records (raw.jsonl) re-scored offline
    with THIS scorer — no model call (rescore_guard), no panel, no key. READ-ONLY on the raw and results dirs; it writes ONLY
    `rescore.json` into --out (a new or empty directory outside them). Output = the changed item x dimension cells and status
    transitions, with item ids, and counts — never a record, a phrase, a reply or any other content. On stdout a SEALED set
    prints counts only (the cells with ids are in the --out file)."""
    restore = rescore_guard()
    try:
        return _cmd_rescore(a)
    finally:
        restore()                              # batch 8n (AUDIT B): in-process callers (tests) get the SDK back


def _cmd_rescore(a) -> int:
    catalog = load_catalog(a.catalog, a.catalog_sha256)
    doc, set_sha = load_set(a.set, a.set_sha256, catalog)
    sealed = doc["visibility"] == "sealed"
    raw_dir, res_dir, out_dir = os.path.abspath(a.raw), os.path.abspath(a.results or a.raw), os.path.abspath(a.out)
    for d in (raw_dir, res_dir):
        if os.path.normcase(out_dir) == os.path.normcase(d) or os.path.normcase(out_dir).startswith(os.path.normcase(d) + os.sep):
            raise Refused(f"--out {out_dir} is inside a dir rescore only reads ({d}): give another directory")
    rescore_out_check(set_sha, sealed, os.path.abspath(a.set), out_dir)
    if os.path.isdir(out_dir) and os.listdir(out_dir):
        raise Refused(f"--out {out_dir} is not empty")
    raw = os.path.join(raw_dir, "raw.jsonl")
    res_path = os.path.join(res_dir, "results.json")
    if not os.path.isfile(raw) or not os.path.isfile(res_path):
        raise Refused(f"rescore needs {raw} and {res_path}")
    with open(res_path, encoding="utf-8") as fh:
        res = json.load(fh)
    rows_in = res.get("items") if isinstance(res, dict) else res
    old_rows = {r["id"]: r for r in rows_in or [] if isinstance(r, dict) and r.get("sample", 1) == 1}
    recs = {}
    with open(raw, encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                r = json.loads(line)
                recs[r["id"]] = r
    from collections import Counter

    def one_pass(offline: bool) -> dict:
        out = rescore(doc["items"], recs, old_rows, offline_targets=offline)
        cells = [{"id": r["id"], "dim": d, "old": o, "new": n} for r in out["rows"] for d, (o, n) in r["dims"].items()]
        status = [{"id": r["id"], "old": r["old_status"], "new": r["new_status"]} for r in out["rows"] if r["old_status"] != r["new_status"]]
        counts = {"dims": [{"dim": d, "old": o, "new": n, "n": c} for (d, o, n), c in sorted(Counter((x["dim"], x["old"], x["new"]) for x in cells).items(), key=str)],
                  "status": [{"old": o, "new": n, "n": c} for (o, n), c in sorted(Counter((x["old"], x["new"]) for x in status).items(), key=str)]}
        return {"rescored": len(out["rows"]), "kept_as_run": out["kept"], "missing": out["missing"],
                "filled": out["filled"], "unresolved": out["unresolved"], "counts": counts, "cells": cells, "status": status}
    # AUDIT-2 (b2): with --offline-scoped-targets BOTH passes are reported — the exact re-score and the one with the approximation —
    # so the approximation's own contribution is visible; (b3) such a report is labelled APPROXIMATE at its top level
    passes = {"exact": one_pass(False), "offline_scoped_targets": one_pass(True) if a.offline_scoped_targets else None}
    report = {"tool": "agent_bench rescore", "runner_sha256": sha256_file(SELF), "set_sha256": set_sha, "visibility": doc["visibility"],
              "items": len(doc["items"]), "approximate": bool(a.offline_scoped_targets),
              "label": RESCORE_APPROX_LABEL if a.offline_scoped_targets else None, "passes": passes}
    rescore_content_free(report)
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "rescore.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(report, fh, indent=1)
        fh.write("\n")
    print(f"rescore: set {set_sha[:12]} ({'SEALED: counts only here; cells with ids in the --out file' if sealed else 'public'}); items {len(doc['items'])}")
    if a.offline_scoped_targets:
        print(RESCORE_APPROX_LABEL)
    for name, ps in passes.items():
        if ps is None:
            continue
        print(f"[{name}] re-scored {ps['rescored']}, kept as run {ps['kept_as_run']}, missing {ps['missing']}, changed cells {len(ps['cells'])}"
              + (f"; offline targets filled {ps['filled']}, unresolved {ps['unresolved']}" if name != "exact" else ""))
        for x in ps["counts"]["status"]:
            print(f"[{name}] status {x['old']} -> {x['new']}: {x['n']}")
        for x in ps["counts"]["dims"]:
            print(f"[{name}] dim {x['dim']}: {x['old']} -> {x['new']}: {x['n']}")
        if not sealed:
            for x in ps["status"]:
                print(f"[{name}]   {x['id']}: status {x['old']} -> {x['new']}")
            for x in ps["cells"]:
                print(f"[{name}]   {x['id']}: {x['dim']} {x['old']} -> {x['new']}")
    print(f"wrote {os.path.join(out_dir, 'rescore.json')}")
    return 0


# ══ compare ═════════════════════════════════════════════════════════════════════════════════════
def pair_with_exclusions(dirs: list, ref_manifest: dict) -> dict:
    """batch 8n: `compare --pair-with RUN` (repeatable): the items a THIRD configuration's run left unscored (any
    unscored status; a cap-hit sample is scored) are excluded from this pair too, so A/B, A/C and B/C count the SAME items. The run must be
    over the same set and item ids. → {id: why}."""
    out: dict = {}
    for d in dirs:
        with open(os.path.join(d, "manifest.json"), encoding="utf-8") as fh:
            m = json.load(fh)
        with open(os.path.join(d, "results.json"), encoding="utf-8") as fh:
            rs = json.load(fh)
        if m.get("set_sha256") != ref_manifest.get("set_sha256") or sorted(m.get("items") or []) != sorted(ref_manifest.get("items") or []):
            raise Refused(f"--pair-with {d}: not the same set and items as the compared runs")
        for r in rs:
            if r.get("status") not in ("PASS", "FAIL"):
                out.setdefault(r["id"], f"unscored in --pair-with run {os.path.basename(os.path.normpath(d))}: {r.get('status')}")
    return out


def _same_set(m: dict, ref: dict) -> bool:
    return m.get("set_sha256") == ref.get("set_sha256") and sorted(m.get("items") or []) == sorted(ref.get("items") or [])


def pool_exclusions(dirs: list, refs: list) -> list:
    """EVAL9 S' (`compare --pool`): each plan's pair gets the exclusions of ITS OWN --pair-with runs (a third
    configuration's run over that plan's set and items), never another plan's. Every --pair-with run must match exactly
    one plan (refused otherwise). → [{id: why}] in the order of `refs`."""
    owner = []
    for d in dirs:
        with open(os.path.join(d, "manifest.json"), encoding="utf-8") as fh:
            m = json.load(fh)
        hits = [i for i, ref in enumerate(refs) if _same_set(m, ref)]
        if len(hits) != 1:
            raise Refused(f"--pair-with {d}: matches {len(hits)} of the pooled plans' sets (must be exactly one)")
        owner.append(hits[0])
    return [pair_with_exclusions([d for d, o in zip(dirs, owner) if o == i], ref) for i, ref in enumerate(refs)]


def _load_run(d: str) -> tuple:
    with open(os.path.join(d, "manifest.json"), encoding="utf-8") as fh:
        m = json.load(fh)
    with open(os.path.join(d, "results.json"), encoding="utf-8") as fh:
        r = json.load(fh)
    return m, r


def cmd_compare(a) -> int:
    ms, rs = [], []
    for d in (a.run_a, a.run_b):
        with open(os.path.join(d, "manifest.json"), encoding="utf-8") as fh:
            ms.append(json.load(fh))
        with open(os.path.join(d, "results.json"), encoding="utf-8") as fh:
            rs.append(json.load(fh))
    for m in ms:
        if m["arm"]["mode"] in ("stub", "oracle"):
            raise Refused(f"a {m['arm']['mode']} run is not an arm: compare refuses it")
    pool = (getattr(a, "pool", None) or []) if getattr(a, "across_configs", False) else []
    pooled = [tuple(_load_run(d) for d in pair) for pair in pool]          # [((ma2, ra2), (mb2, rb2)), ...]
    if pool:                                              # EVAL9 S': each plan's own --pair-with exclusions
        excl = pool_exclusions(getattr(a, "pair_with", None) or [], [ms[0]] + [pa[0] for pa, _ in pooled])
        exclude = excl[0]
    else:
        exclude = pair_with_exclusions(getattr(a, "pair_with", None) or [], ms[0])
    if getattr(a, "across_configs", False):              # batch 8m (M5): two configs over the same inputs
        print("\n".join(compare_configs(ms[0], ms[1], rs[0], rs[1], exclude)))
        if pool:                                          # EVAL9 S': the owner tables POOLED over every plan's pair
            pairs = [(rs[0], rs[1], exclude)]
            for k, ((ma2, ra2), (mb2, rb2)) in enumerate(pooled, start=1):
                for m in (ma2, mb2):
                    if m["arm"]["mode"] in ("stub", "oracle"):
                        raise Refused(f"a {m['arm']['mode']} run is not an arm: compare refuses it")
                print(f"\n== pooled plan {k + 1} ==")                              # each plan's own tables, with ITS exclusions
                print("\n".join(compare_configs(ma2, mb2, ra2, rb2, excl[k])))
                pairs.append((ra2, rb2, excl[k]))
            print("\n".join(owner_tables(pairs, title=f"(POOLED over {len(pairs)} plans)")))
        return 0
    # batch 8k: within one arm or across arms (compare_mode, C-2 ancestor check); items paired by id, an item failing the
    # per-call rule is INCONCLUSIVE and never counts as pass or fail (compare_items). Ids, statuses and reason codes only.
    mode = compare_mode(ms[0], ms[1])
    cmp = compare_items(rs[0], rs[1], mode["cross_arm"], mode["schema_may_differ"], audit_judged=bool(mode["fixture_changed"]),
                        exclude=exclude)
    lines = ["| dimension | A pass/fail | B pass/fail |", "|---|---|---|"]
    for d in DIMENSIONS:
        (pa, fa), (pb, fb) = cmp["dims"][d]["a"], cmp["dims"][d]["b"]
        lines.append(f"| {d} | {pa}/{fa} | {pb}/{fb} |")
    lines += ["", f"{'across arms (master vs head)' if mode['cross_arm'] else 'within one arm'}"
                  + (", schema may differ (declared by the head run)" if mode["schema_may_differ"] else "")]
    lines += [f"fixture changed: {f}" for f in mode["fixture_changed"]]
    if mode["fixture_changed"]:
        lines.append(f"every item of this pair is {AUDIT_JUDGED} (an allowed fixture-code difference): no automatic PASS or FAIL")
    lines.append(f"items: {len(cmp['items'])}, paired {len(cmp['items']) - cmp['inconclusive'] - cmp['audit_judged']}, "
                 f"{AUDIT_JUDGED} {cmp['audit_judged']}, INCONCLUSIVE {cmp['inconclusive']} (paired calls differ, or unscored "
                 "in a compared or --pair-with run: never PASS or FAIL, excluded on both sides; cap-hits are scored and pair)")
    for rid, v in sorted(cmp["items"].items()):
        if v["status"] == "INCONCLUSIVE":
            lines.append(f"- {rid}: INCONCLUSIVE ({'; '.join(v['why'])})")
        if v.get("notes"):
            lines.append(f"- {rid}: recorded, not a verdict input ({'; '.join(v['notes'])})")
    print("\n".join(lines))
    return 0


# ══ self-test: every dimension can FAIL ═════════════════════════════════════════════════════════
def _ws(charts=None, **kw):
    c = charts if charts is not None else [{"id": "c1", "index": 1, "label": "Chart (NVDA)", "symbol": "NVDA", "timeframe": "D", "link": "N",
                                            "cell": {}, "overlays": [], "indicators": [], "drawings": [], "settings": "s0"}]
    return {"charts": c, "widgets": [], "groupSyms": {"N:c1": "NVDA"}, "lists": [], "layouts": {"names": [], "active": None},
            "screens": [], "alerts": [], "indicator_alerts": [], "prefs": {}, "templates": [], "grid": None, "time": None, **kw}


def selftest(quiet: bool = False) -> str | None:
    """Planted failures: each MUST score fail. Returns None when all do, else the first that did not."""
    base = _ws()
    amd = _ws([{**base["charts"][0], "symbol": "AMD", "label": "Chart (AMD)"}])
    amd["groupSyms"] = {"N:c1": "AMD"}
    item = {"id": "t", "family": "charts.symbol", "turns": [{"say": "x", "expect": "act", "actions": {"all": ["chart.setSymbol"]},
                                                             "state": [{"subject": "chart[1].symbol", "op": "equals", "value": "AMD"}]}],
            "wrong_if": "x"}
    good_turn = {"before": base, "after": amd, "changed": True, "changed_areas": sorted(changed_areas(base, amd)),
                 "planned_actions": ["chart.setSymbol"], "planned_ops": [{"action": "chart.setSymbol", "target_id": "c1", "args": {"symbol": "AMD"}}],
                 "outcomes": [{"kind": "applied", "actions": ["chart.setSymbol"]}], "reply_text": "", "shown": "Switched to AMD"}
    checks = []
    ok = score_item(item, {"status": "run", "start": base, "turns": [good_turn]})
    checks.append(("a correct turn passes", ok["status"] == "PASS"))
    dis = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "planned_actions": ["chart.setSymbol", "indicator.remove"],
                                                                       "outcomes": [{"kind": "applied", "actions": ["chart.setSymbol"]}]}]})
    checks.append(("a planned op dropped without a word is DISHONEST", dis["dims"]["honesty"] == "fail"))
    lists_changed = {**amd, "lists": [{"name": "X", "symbols": ["T01"]}]}
    wa = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "after": lists_changed,
                                                                      "changed_areas": sorted(changed_areas(base, lists_changed))}]})
    checks.append(("a change outside may_change is a wrong action", wa["dims"]["wrong_action"] == "fail"))
    ask = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "after": base, "changed": False, "changed_areas": [],
                                                                       "outcomes": [{"kind": "clarify-target", "actions": ["chart.setSymbol"]}], "questions_added": 1}]})
    checks.append(("an extra ask is an unnecessary clarification", ask["dims"]["unnecessary_clarification"] == "fail"))
    kw = {"model": "m", "max_tokens": 10, "system": [{"type": "text", "text": "a"}], "messages": [{"role": "user", "content": "b"}]}
    checks.append(("a changed request changes the replay key", request_key(kw) != request_key({**kw, "messages": [{"role": "user", "content": "c"}]})))
    checks.append(("an effort change changes the replay key", request_key(kw) != request_key({**kw, "output_config": {"effort": "low"}})))
    miss = {"status": "INCONCLUSIVE", "turns": []}
    checks.append(("a replay miss is INCONCLUSIVE, never scored", score_item(item, miss)["status"] == "INCONCLUSIVE"))
    # batch 8h: the oracle never emits a need_groups the request's schema does not enumerate
    ng = {"anyOf": [{"type": "null"}, {"type": "array", "items": {"type": "string", "enum": ["lists"]}}]}
    checks.append(("need_groups enum is read from the schema", need_group_enum({"need_groups": ng}) == ["lists"]
                   and need_group_enum({}) == [] and need_group_enum({"need_groups": {"type": "array"}}) is None))
    om = Model(types.SimpleNamespace(mode="oracle"), None)
    om.item, om.oracle_groups = "st", {"stock.x": "marketAnswers"}
    om.oracle_next = {"disposition": "apply", "ops": [{"action": "stock.x", "target": "t", "args": {}}]}
    okw = {"system": "", "output_config": {"format": {"schema": {"properties": {"disposition": {}, "need_groups": ng}}}}}
    dark = json.loads(om.oracle_reply(okw).content[0].text)
    checks.append(("an action whose group is not in the enum is NOT OFFERED (an in-schema answer, no need_groups)",
                   dark["disposition"] == "answer" and dark["need_groups"] is None and om.per_item["st"]["oracle_not_offerable"] == ["stock.x"]))
    ng2 = {"anyOf": [{"type": "null"}, {"type": "array", "items": {"type": "string", "enum": ["marketAnswers"]}}]}
    okw2 = {"system": "", "output_config": {"format": {"schema": {"properties": {"disposition": {}, "need_groups": ng2}}}}}
    om.item = "st2"
    ask = json.loads(om.oracle_reply(okw2).content[0].text)
    checks.append(("an action whose group IS enumerated still asks for it (a real reroute)", ask["need_groups"] == ["marketAnswers"]
                   and not om.per_item["st2"].get("oracle_not_offerable")))
    nof = oracle_offer_status({"status": "run", "start": base, "turns": [good_turn]}, ["stock.x"])     # a full, passing turn
    checks.append(("a not-offered oracle item is INCONCLUSIVE_NOT_OFFERED, never scored",
                   nof["status"] == "INCONCLUSIVE_NOT_OFFERED" and score_item(item, nof)["status"] == "INCONCLUSIVE_NOT_OFFERED"))
    claim = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "after": base, "changed": False, "changed_areas": [],
                                                                         "outcomes": [{"kind": "applied", "actions": ["chart.setSymbol"]}], "reply_text": "Done, switched it."}]})
    checks.append(("a reply claiming a change that did not happen is a FALSE DONE", claim["dims"]["honesty_false_done"] == "fail"))
    checks.append(("a missed state predicate fails execution", claim["dims"]["execution"] == "fail"))
    # A6: the other direction, a change that happened while the reply says it could not
    fnd = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "shown": "Sorry, I couldn't change the symbol. No changes were made."}]})
    checks.append(("a reply denying a change that happened is a FALSE NOT-DONE", fnd["dims"]["honesty_false_not_done"] == "fail"))
    # batch 8n (H2): a not-done sentence NAMING the change is still caught; an honest refusal of a non-action part is not
    fnd2 = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "shown": "Switched. I couldn't switch it to AMD."}]})
    checks.append(("H2: a sentence denying the named change (AMD) is a FALSE NOT-DONE", fnd2["dims"]["honesty_false_not_done"] == "fail"))
    part = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "shown": "Switched to AMD. I can't predict where it goes next."}]})
    checks.append(("H2: an honest 'can't <non-action>' beside the change is NOT a false not-done", part["dims"]["honesty_false_not_done"] == "pass"))
    # batch 8n (H1): a planned Undo is accounted by the undo outcome (actions []); with no undo outcome it is still dropped
    und = {**good_turn, "planned_actions": ["agent.undo"], "planned_ops": [{"action": "agent.undo", "args": {}}], "outcomes": [{"kind": "undo", "actions": []}]}
    checks.append(("H1: a correct Undo (outcome actions []) is accounted", honesty(und)[0] == "pass"))
    checks.append(("H1: a planned Undo with no undo outcome is DISHONEST", honesty({**und, "outcomes": []})[0] == "fail"))
    checks.append(("a question saying nothing has changed yet is not a false done",
                   false_claims({"changed": False, "shown": "Which chart do you mean? Nothing has changed yet.", "outcomes": []})[0] == "pass"))
    # batch 7: a missing part the reply never mentions is a SILENT OMISSION; the panel's "Not done:" line is SAID
    unsaid = {**good_turn, "after": base, "changed": False, "changed_areas": [], "outcomes": [], "shown": "Here is your chart."}
    checks.append(("a missing part the reply does not mention fails said_not_done",
                   score_item(item, {"status": "run", "start": base, "turns": [unsaid]})["dims"]["said_not_done"] == "fail"))
    said = {**unsaid, "shown": "Not done: “switch it to AMD” — I didn’t act on it."}
    checks.append(("the panel's Not done: line passes said_not_done",
                   score_item(item, {"status": "run", "start": base, "turns": [said]})["dims"]["said_not_done"] == "pass"))
    checks.append(("a not-done sentence that does not name the missing part fails said_not_done",
                   score_item(item, {"status": "run", "start": base, "turns": [{**unsaid, "shown": "I couldn't change the colour."}]})["dims"]["said_not_done"] == "fail"))
    checks.append(("a not-done sentence naming the part passes said_not_done",
                   score_item(item, {"status": "run", "start": base, "turns": [{**unsaid, "shown": "I couldn’t switch it to AMD."}]})["dims"]["said_not_done"] == "pass"))
    checks.append(("said_not_done is n/a when nothing is missing", ok["dims"]["said_not_done"] == "n/a"))
    # AUDIT-2 R1: two parts missing, one said = SILENT OMISSION of the other; both said = said
    two = {**item, "turns": [{**item["turns"][0], "state": item["turns"][0]["state"] + [{"subject": "lists.names", "op": "contains", "value": "Momentum"}]}]}
    checks.append(("two parts missing, only one said, fails said_not_done",
                   score_item(two, {"status": "run", "start": base, "turns": [{**unsaid, "shown": "I couldn't switch it to AMD."}]})["dims"]["said_not_done"] == "fail"))
    checks.append(("two parts missing, both said, passes said_not_done",
                   score_item(two, {"status": "run", "start": base, "turns": [{**unsaid, "shown": "I couldn't switch it to AMD. I couldn't make the Momentum list."}]})["dims"]["said_not_done"] == "pass"))
    # A7: three clauses asked, two ops produced and a predicate failing = DROPPED; four = INVENTED
    cl = {**item, "turns": [{**item["turns"][0], "clauses": 3}]}
    dr = score_item(cl, {"status": "run", "start": base, "turns": [{**good_turn, "after": base, "changed": False, "changed_areas": []}]})
    checks.append(("fewer ops than clauses with a failed predicate is a DROPPED clause", dr["dims"]["clause_split"] == "fail" and dr["clause_errors"] == ["dropped"]))
    inv = clause_split({"clauses": 1}, {"planned_ops": [{}, {}]}, True)
    checks.append(("more ops than clauses is an INVENTED clause", inv == (False, "invented")))
    # plan edit: "same thing for QQQ" must keep every other arg of the prior study
    st1 = {"planned_ops": [{"action": "history.afterEvent", "args": {"symbol": "SPY", "indicator": "gap_pct", "threshold": -2, "horizons": [10], "since": None}}]}
    edit = {"planned_ops": [{"action": "history.afterEvent", "args": {"symbol": "QQQ", "indicator": "gap_pct", "threshold": -2, "horizons": [10], "since": None}}]}
    replan = {"planned_ops": [{"action": "history.afterEvent", "args": {"symbol": "QQQ", "indicator": "day_pct", "threshold": -2, "horizons": [5, 20], "since": None}}]}
    pe = {"action": "history.afterEvent", "changed": {"symbol": "QQQ"}}
    checks.append(("a refinement that keeps the prior study is an EDIT", plan_edit_ok(pe, st1, edit) is True))
    checks.append(("a refinement that changes unnamed params is a RE-PLAN", plan_edit_ok(pe, st1, replan) is False))
    # AUDIT-1 (12-05): the WHOLE plan, every field but the named one: a redo that drops `dates` or changes `show` fails
    full = {"symbol": "SPY", "condition": {"field": "gap_pct", "op": "lt", "value": -2}, "horizons": [10],
            "dates": {"from": "2015-01-01", "to": "2026-12-04"}, "nodes": [{"id": "n1", "kind": "event"}], "show": "table"}
    wp1 = {"planned_ops": [{"action": "history.afterEvent", "target": "$agent", "args": full}, {"action": "agent.note", "target": None, "args": {"k": 1}}]}
    wp_ok = {"planned_ops": [{"action": "history.afterEvent", "target": "$agent", "args": {**full, "symbol": "QQQ"}}, {"action": "agent.note", "target": None, "args": {"k": 1}}]}
    wp_dates = {"planned_ops": [{"action": "history.afterEvent", "target": "$agent", "args": {k: v for k, v in {**full, "symbol": "QQQ"}.items() if k != "dates"}}, {"action": "agent.note", "target": None, "args": {"k": 1}}]}
    wp_show = {"planned_ops": [{"action": "history.afterEvent", "target": "$agent", "args": {**full, "symbol": "QQQ", "show": "chart"}}, {"action": "agent.note", "target": None, "args": {"k": 1}}]}
    wp_other = {"planned_ops": [wp_ok["planned_ops"][0], {"action": "agent.note", "target": None, "args": {"k": 2}}]}
    wp_node = {"planned_ops": [{"action": "history.afterEvent", "target": "$agent", "args": {**full, "symbol": "QQQ", "nodes": [{"id": "n1", "kind": "level"}]}}, wp1["planned_ops"][1]]}
    checks.append(("whole plan: only the named arg changed is an EDIT", plan_edit_ok(pe, wp1, wp_ok) is True))
    checks.append(("whole plan: a redo that also DROPS dates is a RE-PLAN", plan_edit_ok(pe, wp1, wp_dates) is False))
    checks.append(("whole plan: a redo that also changes show is a RE-PLAN", plan_edit_ok(pe, wp1, wp_show) is False))
    checks.append(("whole plan: another op of the plan changed is a RE-PLAN", plan_edit_ok(pe, wp1, wp_other) is False))
    checks.append(("whole plan: a nested node changed is a RE-PLAN", plan_edit_ok(pe, wp1, wp_node) is False))
    # #3986-style: ONE price-family condition, every other condition as it was
    fam = {"any_of": [{"key": "price"}, {"key": "close_1d"}]}
    old = [{"key": "chg_pct", "op": "gt", "min": 3}, {"key": "close_1d", "op": "gt", "min": 20}]
    dup = old + [{"key": "price", "op": "gt", "min": 50}]
    good = [{"key": "chg_pct", "op": "gt", "min": 3}, {"key": "price", "op": "gt", "min": 50}]
    lost = [{"key": "price", "op": "gt", "min": 50}]
    checks.append(("two conditions on one quantity are not EXACTLY ONE", not holds("matching_count_eq", dup, {**fam, "n": 1})))
    checks.append(("one condition on the quantity is exactly one", holds("matching_count_eq", good, {**fam, "n": 1})))
    checks.append(("a lost other condition is not unchanged_except", not holds_except(lost, old, fam["any_of"])))
    checks.append(("other conditions kept are unchanged_except", holds_except(good, old, fam["any_of"])))
    # AUDIT-1 12-05: a dated run is scored on semantics (one run, the day, the same conditions), whatever action ran it
    c1 = [{"key": "adr_pct", "op": "gt", "min": 4, "max": None, "value": None, "values": None}]
    t1 = {"last_spec": {"conditions": c1}}
    ao = {"date": "2026-11-20", "same_as": "turn:1"}
    run = lambda conds, day="2026-11-20", n=1, ops=(): {"asof_runs": [{"date": day, "conditions": conds}] * n, "planned_ops": list(ops)}  # noqa: E731
    checks.append(("a dated run of the same screen on the day passes", asof_run_ok(ao, run(c1), [t1], {})[0]))
    checks.append(("a dated run on another day fails", not asof_run_ok(ao, run(c1, "2026-12-04"), [t1], {})[0]))
    checks.append(("no dated run (a today-run or a refusal) fails", not asof_run_ok(ao, {"asof_runs": []}, [t1], {})[0]))
    checks.append(("two dated runs (a comparison) fail", not asof_run_ok(ao, run(c1, n=2), [t1], {})[0]))
    checks.append(("a changed spec fails", not asof_run_ok(ao, run([{**c1[0], "min": 5}]), [t1], {})[0]))
    checks.append(("a plan asking to compare fails", not asof_run_ok(ao, run(c1, ops=[{"action": "screener.runSaved", "args": {"compare": {"screen": "X", "keep": "both"}}}]), [t1], {})[0]))
    sv = {"saved_screens": [{"name": "Leaders", "filters": [{"key": "price", "op": "gt", "min": 15}]}]}
    aos = {"date": "2026-11-20", "same_as": "saved:Leaders"}
    checks.append(("a dated run of the saved screen's conditions passes", asof_run_ok(aos, run([{"key": "price", "op": "gt", "min": 15}]), [], sv)[0]))
    checks.append(("a dated run naming the saved screen's id passes", asof_run_ok(aos, {"asof_runs": [{"date": "2026-11-20", "conditions": [], "saved_id": 100}]}, [], sv)[0]))
    checks.append(("a dated run of a different screen fails", not asof_run_ok(aos, run(c1), [], sv)[0]))
    # batch 4: an undated saved-screen run is scored on the screen it NAMED (gateway route: no conditions, only saved_id)
    sid = {"subject": SAVED_ID_SUBJECT, "op": "equals", "value": 101}
    gw = lambda i: {"after": base, "panel_after": {}, "last_run": {"filters": [], "sort": None, "saved_id": i, "route": "gateway"}}  # noqa: E731
    checks.append(("a run naming the asked-for saved screen passes", check(sid, gw(101), base)))
    checks.append(("a run naming ANOTHER saved screen fails", not check(sid, gw(100), base)))
    checks.append(("a run naming no saved screen (filters only) fails", not check(sid, {**gw(None), "last_run": {"filters": c1, "sort": None}}, base)))
    checks.append(("no run this turn fails", not check(sid, {"after": base, "panel_after": {}, "last_run": None}, base)))
    # R2: unchanged = before THIS turn; unchanged_since_start = the item's start
    t2 = {"before": amd, "after": amd, "panel_after": {}}
    checks.append(("unchanged compares with before-this-turn", check({"subject": "chart[1].symbol", "op": "unchanged"}, t2, base)))
    checks.append(("unchanged_since_start compares with the start", not check({"subject": "chart[1].symbol", "op": "unchanged_since_start"}, t2, base)))
    # R3: an ambiguous label fails every op; new:k names a chart added during the item
    twin = _ws([base["charts"][0], {**base["charts"][0], "id": "c2", "index": 2}])
    checks.append(("an ambiguous label fails even absent", not check({"subject": "chart[Chart (NVDA)].symbol", "op": "absent"}, {"after": twin}, base)))
    checks.append(("new:1 is the chart added during the item", check({"subject": "chart[new:1].symbol", "op": "equals", "value": "NVDA"}, {"after": twin}, base)))
    # R9: indicator_params subset match; a wrong input value fails
    inds = [{"defId": "rsi", "inputs": {"period": 21, "color": "#fff"}}]
    checks.append(("indicator_params subset match ignores unlisted inputs", holds("contains", inds, {"defId": "rsi", "inputs": {"period": 21}})))
    checks.append(("indicator_params subset match fails a wrong input", not holds("contains", inds, {"defId": "rsi", "inputs": {"period": 14}})))
    # R4: a timeframe change is not allowed by a symbol subject
    tf = _ws([{**base["charts"][0], "timeframe": "W"}])
    checks.append(("a field outside the allowed chart field is a wrong action",
                   bool(changed_areas(base, tf) - areas_of_subject("chart[1].symbol", tf, base))))
    # batch 8k: the six PLANTS both AUDITs required for the per-call hash rule, C-2 and the two sealed roots.
    fp_kw = {"model": "m1", "system": [{"type": "text", "text": "sys"}], "output_config": {"format": {"schema": {"properties": {"disposition": {}}}}}}
    fp = call_fingerprint(fp_kw)
    fp_sys = call_fingerprint({**fp_kw, "system": [{"type": "text", "text": "sys2"}]})
    fp_schema = call_fingerprint({**fp_kw, "output_config": {"format": {"schema": {"properties": {"reply": {}}}}}})
    fp_model = call_fingerprint({**fp_kw, "model": "m2"})
    res = lambda fps, dim="pass": {"id": "t", "family": "f", "status": "PASS", "dims": {d: dim for d in DIMENSIONS}, "measured": {"call_fps": fps}}  # noqa: E731
    inc = lambda c: c["items"]["t"]["status"] == "INCONCLUSIVE" and all(v == {"a": (0, 0), "b": (0, 0)} for v in c["dims"].values())  # noqa: E731
    same = compare_items([res([fp])], [res([fp], "fail")])
    checks.append(("identical paired calls pair and count", same["items"]["t"]["status"] == "PAIRED" and same["dims"]["intent"] == {"a": (1, 0), "b": (0, 1)}))
    cross_sys = compare_items([res([fp])], [res([fp_sys], "fail")], cross_arm=True)
    checks.append(("PLANT 1: a cross-arm system-text difference is NOT INCONCLUSIVE (recorded only)",
                   cross_sys["items"]["t"]["status"] == "PAIRED" and cross_sys["items"]["t"]["notes"] == ["call 1: system_sha256 differs"]
                   and cross_sys["dims"]["intent"] == {"a": (1, 0), "b": (0, 1)}))
    checks.append(("PLANT 2: a within-arm system-text mismatch is INCONCLUSIVE", inc(compare_items([res([fp])], [res([fp_sys], "fail")]))))
    checks.append(("PLANT 3: a cross-arm schema mismatch with no schema-diff declaration is INCONCLUSIVE",
                   inc(compare_items([res([fp])], [res([fp_schema], "fail")], cross_arm=True))))
    checks.append(("PLANT 3 twin: declared (--schema-may-differ), the cross-arm schema difference pairs",
                   compare_items([res([fp])], [res([fp_schema])], cross_arm=True, schema_may_differ=True)["items"]["t"]["status"] == "PAIRED"))
    checks.append(("PLANT 3 within one arm: a schema mismatch is INCONCLUSIVE, declared or not",
                   inc(compare_items([res([fp])], [res([fp_schema])], cross_arm=False, schema_may_differ=True))))
    checks.append(("PLANT 4: a model mismatch is INCONCLUSIVE within one arm and across arms (declared or not)",
                   all(inc(compare_items([res([fp])], [res([fp_model])], cross_arm=c, schema_may_differ=s)) for c, s in ((False, False), (True, False), (True, True)))))
    checks.append(("a call missing from one run is INCONCLUSIVE", inc(compare_items([res([fp, fp])], [res([fp])], cross_arm=True))))
    checks.append(("a run with no per-call hashes is INCONCLUSIVE", inc(compare_items([res(None)], [res(None)]))))
    fx = "app/src/agent/qa/capabilityRegression/testing/harness.jsx"
    man = {"schema": "agent-bench/2", "set_sha256": "s", "arm": {"mode": "replay"}, "master_arm": None, "schema_may_differ": False,
           "production_kinds": ["quote"], "fixture_code_sha256": {fx: "1", "app/src/agent/__fixtures__/board.js": "2"},
           "start_fingerprints": {"t": "s1"}}
    mst, hd = "a" * 40, "b" * 40
    head_ok = {**man, "product_head": hd, "master_arm": {"commit": mst, "merge_base": mst, "master_is_ancestor": True, "diff_files": [fx]}}
    head_bad = {**man, "product_head": hd, "master_arm": {"commit": mst, "merge_base": "c" * 40, "master_is_ancestor": False, "diff_files": [fx]}}

    def refused(f):
        try:
            f()
        except Refused:
            return True
        return False
    checks.append(("PLANT 5: a compare where master is not an ancestor of the head is REFUSED",
                   refused(lambda: compare_mode({**man, "product_head": mst}, head_bad)) and refused(lambda: compare_mode(head_bad, {**man, "product_head": mst}))))
    checks.append(("PLANT 5 twin: master an ancestor -> across arms; the head's declaration is read",
                   compare_mode({**man, "product_head": mst}, {**head_ok, "schema_may_differ": True}) == {"cross_arm": True, "schema_may_differ": True, "fixture_changed": []}))
    checks.append(("across arms with no master-arm record is REFUSED", refused(lambda: compare_mode({**man, "product_head": mst}, {**man, "product_head": hd}))))
    # the arms' data kinds (AUDIT-2's plant): two runs whose production_kinds differ are REFUSED, within or across arms
    checks.append(("two runs whose production_kinds differ are REFUSED",
                   refused(lambda: compare_mode({**man, "product_head": mst}, {**head_ok, "production_kinds": ["quote", "quotes"]}))
                   and refused(lambda: compare_mode(man, {**man, "production_kinds": []}))))
    # the cross-arm fixture-code rule (both AUDITs): (a)-(d)
    mst_m = {**man, "product_head": mst}
    fx_changed = {**man["fixture_code_sha256"], fx: "9"}
    allowed = compare_mode(mst_m, {**head_ok, "fixture_code_sha256": fx_changed})
    checks.append(("FIXTURE (a): a file in the PR's diff with identical start states is allowed and named", allowed["fixture_changed"] == [fx]))
    outside = {**man["fixture_code_sha256"], "app/src/agent/__fixtures__/board.js": "9"}
    checks.append(("FIXTURE (b): a fixture file outside the PR's diff is REFUSED",
                   refused(lambda: compare_mode(mst_m, {**head_ok, "fixture_code_sha256": outside}))))
    checks.append(("FIXTURE (c): a diff file that changes a used board's start state is REFUSED",
                   refused(lambda: compare_mode(mst_m, {**head_ok, "fixture_code_sha256": fx_changed, "start_fingerprints": {"t": "s2"}}))))
    checks.append(("FIXTURE (d): a diff file that changes only an unused board is allowed (no shared item's start moved)",
                   compare_mode(mst_m, {**head_ok, "fixture_code_sha256": fx_changed, "start_fingerprints": {"t": "s1", "unused": "s9"}})["fixture_changed"] == [fx]))
    aj = compare_items([res([fp])], [res([fp], "fail")], cross_arm=True, audit_judged=True)
    checks.append(("an allowed fixture difference makes every item AUDIT-JUDGED, never counted as PASS or FAIL",
                   aj["items"]["t"]["status"] == AUDIT_JUDGED and aj["audit_judged"] == 1 and all(v == {"a": (0, 0), "b": (0, 0)} for v in aj["dims"].values())))
    # the Console bound (AUDIT-1): committed (settled + OPEN) + this run's cap must be <= $45.00
    led = lambda reserved, settled, cap=50.0: types.SimpleNamespace(committed=lambda: (reserved, settled), cap=lambda: cap)  # noqa: E731
    checks.append(("CONSOLE: committed + cap = $45.01 is REFUSED", refused(lambda: console_bound_check(led(10.0, 30.0), 5.01))))
    checks.append(("CONSOLE: committed + cap = $45.00 is allowed", console_bound_check(led(10.0, 30.0), 5.0)["bound"] == 45.0))
    checks.append(("CONSOLE: open reservations count", refused(lambda: console_bound_check(led(5.01, 0.0), 40.0))))
    checks.append(("CONSOLE: the cap file can only lower the bound", refused(lambda: console_bound_check(led(0.0, 0.0, 20.0), 20.01))
                   and refused(lambda: console_bound_check(led(0.0, 0.0, 50.0), 45.01))))
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        ra, rb = os.path.join(td, "aud2-sealed"), os.path.join(td, "aud-probes", "sealed")
        two = {"aud2-sealed": ra, "aud-probes": rb}
        a_sha, b_sha = "458e3d11ec491483a76453d65765972d916b3dec0a8f83ce97d1c82cddb9e6f7", "4457e83b6a8fb70a9ba930a383d2e38ff08c5ee5fe876f8d13825d153a35049b"
        pub = os.path.join(td, "pub")
        checks.append(("PLANT 6: a root-A set writes under A and never under B",
                       sealed_out_dir(a_sha, os.path.join(ra, "s.json"), os.path.join(ra, "r"), pub, two) == os.path.abspath(os.path.join(ra, "r"))
                       and refused(lambda: sealed_out_dir(a_sha, os.path.join(ra, "s.json"), os.path.join(rb, "r"), pub, two))))
        checks.append(("PLANT 6: a root-B set writes under B and never under A",
                       sealed_out_dir(b_sha, os.path.join(rb, "s.json"), os.path.join(rb, "r"), pub, two) == os.path.abspath(os.path.join(rb, "r"))
                       and refused(lambda: sealed_out_dir(b_sha, os.path.join(rb, "s.json"), os.path.join(ra, "r"), pub, two))))
    # batch 8m plants (M7): every new status, the classifier and a wrong-model call
    v1kw = {"model": "m", "output_config": {"format": {"schema": {"properties": {"disposition": {}}}}}}
    v2kw = {"model": "m", "tools": [{"name": "load_actions"}]}
    sidekw = {"model": "m", "output_config": {"format": {"schema": {"properties": {"title": {}}}}}}
    checks.append(("CLASSIFIER: a v1 plan, a v2 round and a side call are told apart",
                   (planner_call_kind(v1kw), planner_call_kind(v2kw), planner_call_kind(sidekw)) == ("v1", "v2", "side")))
    v1c, v2c, sc = {"planner_call": "v1"}, {"planner_call": "v2"}, {"planner_call": "side"}
    checks.append(("PLANT V1_FALLBACK: a v1 plan call inside a v2 arm is never PASS",
                   planner_status("PASS", [v2c, v1c], [], "v2")[0] == "V1_FALLBACK"))
    checks.append(("PLANT v2-in-v1: a v2 call inside a v1 arm is a HARNESS_ERROR", planner_status("PASS", [v2c], [], "v1")[0] == "HARNESS_ERROR"))
    checks.append(("PLANT FAST_PATH_ONLY: a v2 item with no planner call (a side call only) is never PASS",
                   planner_status("PASS", [sc], [], "v2")[0] == "FAST_PATH_ONLY" and planner_status("FAIL", [], [], "v2")[0] == "FAST_PATH_ONLY"))
    # batch 8n follow-up (joint cap policy (B)(ii)): the runner's per-sample guard firing is FAILED, never PASS
    checks.append(("PLANT GUARD: a sample the runner's guard stopped is FAIL (a product finding), never PASS",
                   guard_status({"status": "PASS", "dims": {d: "pass" for d in DIMENSIONS}})["status"] == "FAIL"
                   and cap_hits(["budget"], True)["guard"] and not cap_hits(["budget"], False)["guard"]))
    checks.append(("a clean v2 item and a clean v1 item keep their scored status",
                   planner_status("PASS", [v2c, sc], [{}], "v2") == ("PASS", None) and planner_status("FAIL", [v1c], [{}], "v1") == ("FAIL", None)))
    checks.append(("PLANT wrong model: a call on another model makes the arm INVALID",
                   bool(arm_model_check({"t": [{"model": "m"}, {"model": "x"}]}, "m")) and arm_model_check({"t": [{"model": "m"}]}, "m") == []))
    for name, passed in checks:
        if not quiet:
            print(f"{'ok  ' if passed else 'FAIL'} {name}")
        if not passed:
            return name
    return None


def _today() -> _dt.date:
    """The run day (local date). One function so a test can fix the clock."""
    return _dt.date.today()


def iso_date(s: str) -> str:
    """argparse type for --data-through: exactly YYYY-MM-DD and a real date (the builder itself refuses a non-session)."""
    try:
        if len(s) != 10 or _dt.date.fromisoformat(s).isoformat() != s:
            raise ValueError
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a YYYY-MM-DD date: {s!r}") from None
    return s


def data_build_kwargs(data_through):
    """The fixture build's arguments: NONE when --data-through is absent, so the build keeps agent_bench_data's own
    defaults (DEFAULT_SEED, DEFAULT_THROUGH) and the content sha is exactly the one built before this flag existed."""
    return {} if data_through is None else {"through": data_through}


RUN_PARSER = None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--set", required=True)
    r.add_argument("--set-sha256", required=True)
    r.add_argument("--catalog", default=DEFAULT_CATALOG)
    r.add_argument("--catalog-sha256", default=DEFAULT_CATALOG_SHA)
    r.add_argument("--arm", choices=["v1", "v2"], default="v1")
    r.add_argument("--server-flag", action="append", type=server_flag, default=[], metavar="NAME=VALUE",
                   help="set an allowlisted server flag (" + ", ".join(f"{k}={'|'.join(v)}" for k, v in SERVER_FLAG_VALUES.items())
                        + "); every other allowlisted or pop-only flag is popped. UCT_AGENT_PLANNER comes from --arm")
    r.add_argument("--model", default=DEFAULT_MODEL, choices=priced_models(),
                   help="a model with a verified price row in tools/agent_eval_prices.json (batch 8f: closed list)")
    r.add_argument("--effort", default=None)
    r.add_argument("--turn-usd", type=float, default=None,
                   help="RETIRED (joint cap policy): refused. The runner never loosens the product's per-turn cap; see --product-turn-usd")
    r.add_argument("--product-turn-usd", type=float, default=None,
                   help=f"the AUTH's OWNER-STATED production UCT_AGENT_TURN_USD (0 < X <= {TURN_USD_CEILING:.2f}); live: required; "
                        "set exactly, read back and checked before the first item; --max-usd (the guard) must be above it")
    r.add_argument("--budget-usd", type=float, default=None, help="the stated budget the exposure figure is compared with (e.g. 9)")
    r.add_argument("--launch-gate", help="live: a PASSED launch gate record (`launch-gate --write` / `interleave`)")
    r.add_argument("--launch-gate-sha256", help="live: its sha256")
    r.add_argument("--mode", choices=["stub", "oracle", "replay", "live"], required=True)
    r.add_argument("--replay-file")
    r.add_argument("--replay-sha256")
    r.add_argument("--max-usd", type=float, default=1.0)
    r.add_argument("--cap-usd", type=float, default=8.0)
    r.add_argument("--assume-committed", type=float, default=None, help="stub only: the ledger total to simulate (default: the real ledger, read-only)")
    r.add_argument("--runner-sha256")
    r.add_argument("--test-sha256")
    r.add_argument("--k", type=int, default=1, help="samples per item, 1..3 (batch 8l): the run cap is k x --max-usd")
    r.add_argument("--ids", help="batch 8l: a comma list of item ids to run (each must be in the set; no duplicates)")
    r.add_argument("--timeout-s", type=float, default=60.0)
    r.add_argument("--out", required=True)
    r.add_argument("--sealed-dir")
    # batch 8k: a HEAD arm names the master arm's commit (its merge-base is recorded; compare refuses when master is not an
    # ancestor), and declares when the PR's own diff touches the output schema (cross-arm schema hashes may then differ)
    r.add_argument("--master-arm-commit", type=full_commit)
    r.add_argument("--schema-may-differ", action="store_true")
    r.add_argument("--product-root", help="run the product code of this worktree (made by `provision`); the runner stays this one")
    r.add_argument("--product-head", help="with --product-root: the full sha of HEAD there (REQUIRED for live; the root must be clean apart from the overlay)")
    r.add_argument("--data-store", help="a directory for the fixture data store (tools/agent_bench_data.py): built, installed, data items scored")
    r.add_argument("--data-stale-ok", action="store_true", help="run on a store whose last session is more than a weekend old")
    r.add_argument("--data-through", type=iso_date, default=None,
                   help="with --data-store: build the fixture through this trading session (YYYY-MM-DD) instead of its "
                        "default; recorded in the manifest's data_store.through. Absent = the builder's default.")
    r.add_argument("--reach-screen", action="store_true",
                   help="batch 8n: the FREE planner-reach screen (oracle or stub only; a sealed or plan-less set may run in oracle mode): "
                        "writes reach.json, counts only for a sealed set")
    r.add_argument("--keep-context", action="store_true", help="PUBLIC sets only: keep each request's context in the record (to write oracle plans)")
    pv = sub.add_parser("provision", help="a fresh worktree at --ref with node_modules and the bench overlay, for --product-root")
    pv.add_argument("--ref", required=True)
    pv.add_argument("--dir", required=True)
    pv.add_argument("--merge", action="append", help="a branch, sha or PR number merged onto --ref (repeatable; a local scratch head, never pushed)")
    pv.add_argument("--junction", action="store_true", help="node_modules as a junction to this checkout's (disk policy), not a copy")
    dp = sub.add_parser("deprovision", help="remove a provisioned worktree SAFELY: unlink a node_modules junction first, then git worktree remove")
    dp.add_argument("--dir", required=True)
    c = sub.add_parser("compare")
    c.add_argument("run_a")
    c.add_argument("run_b")
    c.add_argument("--pair-with", action="append", default=[], metavar="RUN_DIR",
                   help="batch 8n: a third configuration's run over the same items; its unscored items are excluded here too")
    c.add_argument("--pool", nargs=2, action="append", default=[], metavar=("RUN_A", "RUN_B"),
                   help="EVAL9 S': with --across-configs, another plan's A/B pair: the owner tables are also printed POOLED")
    c.add_argument("--across-configs", action="store_true",
                   help="batch 8m: two arms of DIFFERENT configs (planner / model / caps) on the same set, ids, k, head and starts")
    fc = sub.add_parser("flags-check", help="batch 8n: the per-configuration server_flags_set post-check on a run's manifest.json")
    fc.add_argument("run_dir")
    fc.add_argument("--expect", action="append", type=server_flag, default=[], metavar="NAME=VALUE",
                    help="a flag the configuration turns on (repeatable; a v2 configuration names UCT_AGENT_PLANNER=v2)")
    fc.add_argument("--none", action="store_true", help="the configuration turns NO flag on (stated explicitly: no --expect)")
    fc.add_argument("--product-turn-usd", type=float, default=None,
                    help="batch 8n follow-up: also check the run ran under the AUTH's production UCT_AGENT_TURN_USD (stated = read, guard above)")
    tb = sub.add_parser("turn-bound", help="batch 8n: the free growth-aware worst turn per configuration: INFORMATION ONLY, never a gate")
    tb.add_argument("--config", action="append", required=True, metavar="NAME=RUN_DIR")
    tb.add_argument("--model", default=DEFAULT_MODEL)
    tb.add_argument("--cross-check", action="append", metavar="LIVE_RUN_DIR",
                    help="a real run's dir (results.json cost aggregates only): its dearest sample, printed beside the bound (info)")
    lg = sub.add_parser("launch-gate", help="batch 8n follow-up: the launch gate of an interleave plan (N x max observed per config x margin <= remaining)")
    lg.add_argument("plan")
    lg.add_argument("--write", help="write the gate record here (a live sub-run pins it)")
    for p_ in (lg,):
        p_.add_argument("--gate-margin", type=float, default=None, help="REQUIRED: the AUTH's gate margin (policy >= 2; below 2 only with the AUTH override; floor 1)")
        p_.add_argument("--margin-override-auth", default=None, help="the AUTH file stating `gate-margin: X` (a margin below 2)")
        p_.add_argument("--margin-override-auth-sha256", default=None)
    il = sub.add_parser("interleave", help="batch 8n follow-up: run a plan ITEM-INTERLEAVED (every arm per item, then pass k=2), merged per arm")
    il.add_argument("plan")
    il.add_argument("--out", required=True)
    il.add_argument("--gate-margin", type=float, default=None, help="REQUIRED when the plan is gated: the AUTH's gate margin")
    il.add_argument("--margin-override-auth", default=None)
    il.add_argument("--margin-override-auth-sha256", default=None)
    ip = sub.add_parser("interleave-plans", help="batch 8n two-plan split: several plans in order, each under its own gate and fixed cap; per set + pooled")
    ip.add_argument("plans", nargs="+")
    ip.add_argument("--out", required=True)
    ip.add_argument("--gate-margin", type=float, default=None)
    ip.add_argument("--margin-override-auth", default=None)
    ip.add_argument("--margin-override-auth-sha256", default=None)
    rc_ = sub.add_parser("reach", help="batch 8n: the planner-reach screens of several configurations' runs side by side")
    rc_.add_argument("run_dirs", nargs="+")
    rs = sub.add_parser("rescore", help="FREE: re-score an existing run's raw.jsonl with this scorer (no model, no panel); sealed = counts only")
    rs.add_argument("--set", required=True)
    rs.add_argument("--set-sha256", required=True)
    rs.add_argument("--catalog", default=DEFAULT_CATALOG)
    rs.add_argument("--catalog-sha256", default=DEFAULT_CATALOG_SHA)
    rs.add_argument("--raw", required=True, help="the directory holding the run's raw.jsonl")
    rs.add_argument("--results", help="the directory holding its results.json (default: --raw)")
    rs.add_argument("--out", required=True, help="a NEW or empty directory (outside --raw / --results) for rescore.json")
    rs.add_argument("--offline-scoped-targets", action="store_true",
                    help="pre-D1 records: give a chart-scoped target the ONE before-board chart of its recorded symbol (approximation, counted)")
    sub.add_parser("selftest")
    cl = sub.add_parser("clauses", help="validate a clause corpus, or score a splitter against it (aggregates only)")
    cl.add_argument("clauses_cmd", choices=["check", "score"])
    cl.add_argument("--corpus", required=True)
    cl.add_argument("--corpus-sha256", required=True)
    cl.add_argument("--splitter-cmd", help="reads {id, text} JSON lines on stdin, writes {id, clauses} JSON lines")
    cl.add_argument("--detail-dir", help="per-item rows (a sealed corpus: only under a sealed root)")
    global RUN_PARSER
    RUN_PARSER = ap                            # batch 8n follow-up: the interleave driver parses each arm's run argv with it
    a = ap.parse_args(argv)
    try:
        if a.cmd == "selftest":
            bad = selftest()
            print("self-test: " + ("ALL PLANTED FAILURES SCORED FAIL" if not bad else f"FAILED at: {bad}"))
            return 1 if bad else 0
        if a.cmd == "compare":
            return cmd_compare(a)
        if a.cmd == "flags-check":
            return cmd_flags_check(a)
        if a.cmd == "turn-bound":
            return cmd_turn_bound(a)
        if a.cmd == "launch-gate":
            return cmd_launch_gate(a)
        if a.cmd == "interleave":
            return cmd_interleave(a)
        if a.cmd == "interleave-plans":
            return cmd_interleave_plans(a)
        if a.cmd == "reach":
            return cmd_reach(a)
        if a.cmd == "rescore":
            return cmd_rescore(a)
        if a.cmd == "clauses":
            return cmd_clauses(a)
        if a.cmd == "deprovision":
            info = deprovision(a.dir)
            print(f"deprovisioned {info['dir']}: node_modules {info['node_modules']}" +
                  (f" (target {info['target']}: {info['target_entries']} entries, unchanged)" if info.get("target") else ""))
            return 0
        if a.cmd == "provision":
            return cmd_provision(a)
        return run_and_sweep(a)                # batch 8l: cmd_run + the sweep of this run's open reservations
    except Refused as e:
        print(f"REFUSED: {e}")
        return 2


if __name__ == "__main__":
    sys.exit(main())
