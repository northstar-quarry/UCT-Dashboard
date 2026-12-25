# Flaky tests — DERIVED

⚠️ Written by `tools/ci_inventory.py --flaky`. **Not hand-edited, and not a quarantine list**: it is re-derived from the record on every run, so a test leaves it the moment the evidence stops supporting it.

**The rule (F-CI-30).** A test is FLAKY when the record shows it in BOTH states across two runs that no code change can distinguish — the same commit SHA, or a diff that cannot reach a test. It leaves after **5** consecutive stable runs. ⛔ There is NO rerun-on-failure anywhere in this pipeline.

| FLAKY_SIZE | FLAKY_NEW | FLAKY_FIXED |
|---|---|---|
| **0** | 0 | 0 |

## The pairs the record could compare

| runs | comparable | why |
|---|---|---|
| #1585 → #1588 | no | the shard plan differs (56245bbd5 vs 06790a504): who shares a process changed |
| #1588 → #1591 | no | the shard plan differs (06790a504 vs d8125d8fa): who shares a process changed |
| #1591 → #1594 | no | the shard plan differs (d8125d8fa vs 36c4ce699): who shares a process changed |
| #1594 → #1597 | no | the shard plan differs (36c4ce699 vs 83a48b714): who shares a process changed |
| #1597 → #1602 | no | the shard plan differs (83a48b714 vs 467d913fd): who shares a process changed |
| #1602 → #1605 | no | the shard plan differs (467d913fd vs e18e208ba): who shares a process changed |
| #1605 → #1608 | no | the shard plan differs (e18e208ba vs d6af0f49a): who shares a process changed |
| #1608 → #1611 | no | the shard plan differs (d6af0f49a vs d233ab8ac): who shares a process changed |
| #1611 → #1614 | no | the shard plan differs (d233ab8ac vs a0a12d4c0): who shares a process changed |
| #1614 → #1616 | no | the shard plan differs (a0a12d4c0 vs 74305ae6a): who shares a process changed |
| #1616 → #1620 | no | the shard plan differs (74305ae6a vs a0154ab12): who shares a process changed |
| #1620 → #1623 | no | the shard plan differs (a0154ab12 vs 3781aab0b): who shares a process changed |
| #1623 → #1626 | no | the shard plan differs (3781aab0b vs b087b1d45): who shares a process changed |

⛔ **0 of 13 consecutive pairs were comparable.** A pair that is not comparable contributes NO evidence in either direction — it cannot make a test flaky and it cannot clear one.

## No test qualifies

⭐ That is a statement about the EVIDENCE, not a clean bill of health: with 0 comparable pair(s) in the record, the set can only be as large as what those pairs could show.

