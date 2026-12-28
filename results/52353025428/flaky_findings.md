# Flaky tests — DERIVED

⚠️ Written by `tools/ci_inventory.py --flaky`. **Not hand-edited, and not a quarantine list**: it is re-derived from the record on every run, so a test leaves it the moment the evidence stops supporting it.

**The rule (F-CI-30).** A test is FLAKY when the record shows it in BOTH states across two runs that no code change can distinguish — the same commit SHA, or a diff that cannot reach a test. It leaves after **5** consecutive stable runs. ⛔ There is NO rerun-on-failure anywhere in this pipeline.

| FLAKY_SIZE | FLAKY_NEW | FLAKY_FIXED |
|---|---|---|
| **0** | 0 | 0 |

## The pairs the record could compare

| runs | comparable | why |
|---|---|---|
| #1597 → #1602 | no | the shard plan differs (83a48b714 vs 467d913fd): who shares a process changed |
| #1602 → #1605 | no | the shard plan differs (467d913fd vs e18e208ba): who shares a process changed |
| #1605 → #1608 | no | the shard plan differs (e18e208ba vs d6af0f49a): who shares a process changed |
| #1608 → #1611 | no | the shard plan differs (d6af0f49a vs d233ab8ac): who shares a process changed |
| #1611 → #1614 | no | the shard plan differs (d233ab8ac vs a0a12d4c0): who shares a process changed |
| #1614 → #1616 | no | the shard plan differs (a0a12d4c0 vs 74305ae6a): who shares a process changed |
| #1616 → #1620 | no | the shard plan differs (74305ae6a vs a0154ab12): who shares a process changed |
| #1620 → #1623 | no | the shard plan differs (a0154ab12 vs 3781aab0b): who shares a process changed |
| #1623 → #1626 | no | the shard plan differs (3781aab0b vs b087b1d45): who shares a process changed |
| #1626 → #1629 | no | the shard plan differs (b087b1d45 vs facc5f15e): who shares a process changed |
| #1629 → #1632 | no | the shard plan differs (facc5f15e vs 177b43f5d): who shares a process changed |
| #1632 → #1635 | no | the shard plan differs (177b43f5d vs 8edd6d68d): who shares a process changed |
| #1635 → #1637 | no | the shard plan differs (8edd6d68d vs dbcf8f67f): who shares a process changed |

⛔ **0 of 13 consecutive pairs were comparable.** A pair that is not comparable contributes NO evidence in either direction — it cannot make a test flaky and it cannot clear one.

## No test qualifies

⭐ That is a statement about the EVIDENCE, not a clean bill of health: with 0 comparable pair(s) in the record, the set can only be as large as what those pairs could show.

