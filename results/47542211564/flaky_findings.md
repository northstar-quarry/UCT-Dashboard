# Flaky tests — DERIVED

⚠️ Written by `tools/ci_inventory.py --flaky`. **Not hand-edited, and not a quarantine list**: it is re-derived from the record on every run, so a test leaves it the moment the evidence stops supporting it.

**The rule (F-CI-30).** A test is FLAKY when the record shows it in BOTH states across two runs that no code change can distinguish — the same commit SHA, or a diff that cannot reach a test. It leaves after **5** consecutive stable runs. ⛔ There is NO rerun-on-failure anywhere in this pipeline.

| FLAKY_SIZE | FLAKY_NEW | FLAKY_FIXED |
|---|---|---|
| **0** | 0 | 0 |

## The pairs the record could compare

| runs | comparable | why |
|---|---|---|
| #1531 → #1533 | no | the shard plan differs (ed109ff4a vs b3feec261): who shares a process changed |
| #1533 → #1535 | no | the shard plan differs (b3feec261 vs 122415103): who shares a process changed |
| #1535 → #1539 | no | the shard plan differs (122415103 vs 62a2ae497): who shares a process changed |
| #1539 → #1542 | no | the shard plan differs (62a2ae497 vs 876cc44af): who shares a process changed |
| #1542 → #1545 | no | the shard plan differs (876cc44af vs 133112075): who shares a process changed |
| #1545 → #1548 | no | the shard plan differs (133112075 vs e61df33fc): who shares a process changed |
| #1548 → #1551 | no | the shard plan differs (e61df33fc vs ad2636001): who shares a process changed |
| #1551 → #1554 | no | the shard plan differs (ad2636001 vs 24dd6be23): who shares a process changed |
| #1554 → #1556 | no | the shard plan differs (24dd6be23 vs 1ec23a48a): who shares a process changed |
| #1556 → #1558 | no | the shard plan differs (1ec23a48a vs ea412a8fc): who shares a process changed |
| #1558 → #1561 | no | the shard plan differs (ea412a8fc vs d5a2368c6): who shares a process changed |
| #1561 → #1564 | no | the shard plan differs (d5a2368c6 vs 0335d82b0): who shares a process changed |
| #1564 → #1567 | no | the shard plan differs (0335d82b0 vs 2dd288d67): who shares a process changed |

⛔ **0 of 13 consecutive pairs were comparable.** A pair that is not comparable contributes NO evidence in either direction — it cannot make a test flaky and it cannot clear one.

## No test qualifies

⭐ That is a statement about the EVIDENCE, not a clean bill of health: with 0 comparable pair(s) in the record, the set can only be as large as what those pairs could show.

