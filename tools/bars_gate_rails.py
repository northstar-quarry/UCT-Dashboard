"""THE BARS RAILS THE MASTER DEPLOY GATE RUNS: one declared list, derived from named patterns.

WHY (2026-11-17). Bars are the CRITICAL path (CLAUDE.md "Bars Freshness & Reliability Architecture ...
do not regress"), and `tests/test_bar_contract.py` sat red on master for a day with nobody told: its
heal rails read the wall clock behind a pinned seam and went red on a DATE, not a commit, and no
gate ran the file. The `bars-rails` job of `.github/workflows/master-deploy-gate.yml` now runs, as
its own parallel job, every file this tool prints.

THE LIST IS DERIVED, NEVER HAND-KEPT ALONE:
  * every file matching `PATTERNS` (`tests/test_bars_*.py`, `tests/test_bar_*.py`), so a new bars
    rail is gated the day it lands;
  * plus the bars rails named outside those patterns (`NAMED`);
  * minus `EXCLUDED`, each BY NAME with the reason it is not gated (red on a clean runner, and why);
    an exclusion is a visible debt, never a silent gap.
`REQUIRED` names the files the gate may never lose. `tests/test_bars_deploy_gate.py` (itself matched
by the pattern) rails all of it: the job, its place in the verdict, and `problems()` empty.

Usage:
    python tools/bars_gate_rails.py            # the gated files, space-separated (exit 1 on a problem)
    python tools/bars_gate_rails.py --check    # the problems, one per line (exit 1 if any)
    python tools/bars_gate_rails.py --serial   # of those files, the ones that run alone afterwards (usually none)
Pure stdlib: it reads file names only and never imports `api.*`.
"""
from __future__ import annotations

import pathlib
import sys

REPO = pathlib.Path(__file__).resolve().parents[1]

PATTERNS = ("tests/test_bars_*.py", "tests/test_bar_*.py")
NAMED = ("tests/test_index_developing_bar.py", "tests/test_intraday_tail_currentness.py",
         # 2026-11-20 (#2261): the D2 address book re-derives `bars_sqlite.py`'s own DDL and delta queries, and three
         # bar-store changes (05ff3d9bd9, #1102, #1098) left it red for 11 days with no lane running it
         "tests/test_canonical_address_book.py",
         # 2026-12-13: the other whole-api derivation rails (.github/workflows/derived-inventories.yml). That workflow is
         # PR-only and advisory, so the merge queue never ran them: #5160 merged with
         # test_alert_taxonomy_indicator_condition_schema.py red (a new indicator_alerts column) and every later api/ PR
         # carried the red. Here they gate the merge group and the master deploy gate, like the address book above.
         "tests/test_alert_taxonomy_indicator_condition_schema.py",
         "tests/test_entitlements_manifest.py",
         "tests/test_capability_registry.py",
         # 2026-12-17: the two writers of bars-api's store outside the bars_* modules. #5310 widened
         # pack_reconcile._differs and one_writer.compare_tf kept the old call: 11 one_writer rails went red on master
         # and bars-api's measuring pass died on every run, because no gated lane ran either file.
         "tests/test_one_writer.py",
         "tests/test_pack_reconcile.py",
         # 2026-12-17: the bars.db contract stamp's commit census and the shared history_rev base. Both sat red on master
         # (remote run 50057309046, a7ed22790d) with no lane running them: the census never learned of five store
         # writers born after it (#3411 #3422 #3425 #4556 #5214), and a stub kept answering `True` after #3232 made
         # `_history_keys` answer a dict.
         "tests/test_contract_stamp.py",
         "tests/test_history_rev_content_base.py",
         # 2026-12-20: bars_fetch's daily tail fill lays a session only on Massive's grouped proof (BARS_YF_TAIL_PROOF,
         # on by default); its rails are not named test_bars_*, and the old fill stored 393 phantom rows in the replay
         "tests/test_daily_tail_proof.py",
         # 2026-12-25 (#6493): the device packs' W / M (the weekly / monthly bars members draw from the device): a rebuild
         # never publishes a manifest without the W / M the build devices hold names, the step resumes after a restart,
         # and the first-manifest room. Their names are test_ffseed_*, so no gated lane ran them (the PR's own review)
         "tests/test_ffseed_wm_hold_resume.py",
         "tests/test_ffseed_wm_first_manifest.py",
         # 2026-12-28 (#6647): what bars-api's store repairs may write into the worker's store, which the device packs are
         # built from. Not named test_bars_*, and no pull-request lane ran it (its own PR's server lane planned 0 files)
         "tests/test_pack_reconcile_repairs.py",
         # 2026-12-28: which of the worker's rows of today the 20-minute merge may put in bars-api's store
         "tests/test_merge_own_today.py")
REQUIRED = ("tests/test_bar_contract.py", "tests/test_bars_server_include_today.py",
            "tests/test_index_developing_bar.py", "tests/test_intraday_tail_currentness.py")
#: path -> why it is not gated. Each one is red on a clean runner (`tools/remote_tests.py`), named here so
#: the gap is read in review rather than discovered later; fix the file, then delete its line.
#: ⚰️ tests/test_bars_ordinal_census.py stood here (2026-11-17 -> 11-20): the census recorded the LINE NUMBER of every
#: bars-reader call site and the count of modules walked, so an unrelated edit made it stale. Since schema 2 it records
#: only which modules call the bars family and how they read it (`bars_ordinal_census.stable`), and it is gated.
EXCLUDED: dict[str, str] = {}
#: path -> why it runs ALONE, after the files that run side by side (`tools/ci_side_by_side.py`, 2026-12-12): it clashes with
#: another file on the same machine. Still gated, still required to pass.
#: Two kinds, both about time. Some hold an answer to a limit of 2 s or less, which a busy machine can miss with nothing
#: wrong. The others test code that decides by how long a step took, or run threads against waits under a second:
#: test_bars_reader_watch.py read a busy machine as a busy database (merge group of #5042, 2026-12-12).
SERIAL: dict[str, str] = {
    "tests/test_bar_stream_ingest_telemetry.py": "holds that a busy loop gets over half of a processor's time (0.42 beside three others, #5053's run 48994445337)",
    "tests/test_bar_stream_liveness.py": "a stream is called dead after a wait under a second",
    "tests/test_bars_api_follower_never_writes.py": "threads against waits under a second",
    "tests/test_bars_api_multiproc.py": "threads against waits under a second",
    "tests/test_bars_boot_warm.py": "threads against waits under a second",
    "tests/test_bars_bydate_index_build.py": "an answer within 1 s",
    "tests/test_bars_clustered_snapshot.py": "threads against waits under a second",
    "tests/test_bars_cold_small_cap_first_answer.py": "refusals within 0.2 to 1 s",
    "tests/test_bars_derived_tail_local_first.py": "a first answer within 1 s",
    "tests/test_bars_history_proxy_breaker.py": "threads against waits under a second",
    "tests/test_bars_live_ckpt_off_push.py": "threads against waits under a second",
    "tests/test_bars_live_derived_15.py": "answers within 0.5 to 1 s",
    "tests/test_bars_live_flush_wake.py": "wakes within 0.5 s of their time",
    "tests/test_bars_live_reheal.py": "threads against waits under a second",
    "tests/test_bars_live_settle.py": "threads against waits under a second",
    "tests/test_bars_own_pool.py": "answers within 0.2 s",
    "tests/test_bars_reader_watch.py": "a read is called contended by how long its rows take",
    "tests/test_bars_refresh_ends_with_its_test.py": "threads against waits under a second",
    "tests/test_bars_request_deadline.py": "a shed within 0.1 s",
    "tests/test_bars_review_followups.py": "threads against waits under a second",
    "tests/test_bars_seed_pool_shutdown.py": "a stop within 0.5 s",
    "tests/test_bars_tail_first_and_budget.py": "answers within 0.5 to 2 s",
    "tests/test_bars_warm_pool_shutdown.py": "a stop within 0.5 s",
    "tests/test_bars_wm_from_live_daily.py": "threads against waits under a second",
    "tests/test_bars_write_lock_observability.py": "threads against waits under a second",
    "tests/test_intraday_tail_currentness.py": "an answer within 1 s",
}


def _rel(p: pathlib.Path, root: pathlib.Path) -> str:
    return p.relative_to(root).as_posix()


def matched(root: pathlib.Path = REPO) -> set[str]:
    """Every file the patterns match, plus the named ones that exist."""
    out = {_rel(p, root) for pat in PATTERNS for p in root.glob(pat) if p.is_file()}
    out |= {n for n in NAMED if (root / n).is_file()}
    return out


def gated(root: pathlib.Path = REPO, excluded: dict[str, str] | None = None) -> list[str]:
    ex = EXCLUDED if excluded is None else excluded
    return sorted(matched(root) - set(ex))


def problems(root: pathlib.Path = REPO, excluded: dict[str, str] | None = None) -> list[str]:
    ex = EXCLUDED if excluded is None else excluded
    out: list[str] = []
    files = gated(root, ex)
    if not files:
        out.append("the gated list is empty: pytest with no paths would run the whole tests/ tree")
    for n in NAMED:
        if not (root / n).is_file():
            out.append(f"NAMED file is missing: {n}")
    for r in REQUIRED:
        if r in ex:
            out.append(f"a REQUIRED file is excluded: {r}")
        elif r not in files:
            out.append(f"a REQUIRED file is not gated: {r}")
    every = matched(root)
    for path, why in ex.items():
        if path not in every:
            out.append(f"stale exclusion (no such bars rail): {path}")
        if not (isinstance(why, str) and why.strip()):
            out.append(f"an exclusion without a reason: {path}")
    for path, why in SERIAL.items():
        if path not in files and root == REPO:
            out.append(f"a SERIAL file is not gated: {path}")
        if not (isinstance(why, str) and why.strip()):
            out.append(f"a SERIAL file without a reason: {path}")
    return out


def main(argv: list[str]) -> int:
    found = problems()
    if "--check" in argv:
        for p in found:
            print(p)
        return 1 if found else 0
    if found:
        for p in found:
            print(f"bars_gate_rails: {p}", file=sys.stderr)
        return 1
    print(" ".join(sorted(SERIAL) if "--serial" in argv else gated()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
