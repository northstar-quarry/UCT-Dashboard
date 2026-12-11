# Flaky tests — DERIVED

⚠️ Written by `tools/ci_inventory.py --flaky`. **Not hand-edited, and not a quarantine list**: it is re-derived from the record on every run, so a test leaves it the moment the evidence stops supporting it.

**The rule (F-CI-30).** A test is FLAKY when the record shows it in BOTH states across two runs that no code change can distinguish — the same commit SHA, or a diff that cannot reach a test. It leaves after **5** consecutive stable runs. ⛔ There is NO rerun-on-failure anywhere in this pipeline.

| FLAKY_SIZE | FLAKY_NEW | FLAKY_FIXED |
|---|---|---|
| **0** | 0 | 0 |

## The pairs the record could compare

| runs | comparable | why |
|---|---|---|
| #1545 → #1548 | no | the shard plan differs (133112075 vs e61df33fc): who shares a process changed |
| #1548 → #1551 | no | the shard plan differs (e61df33fc vs ad2636001): who shares a process changed |
| #1551 → #1554 | no | the shard plan differs (ad2636001 vs 24dd6be23): who shares a process changed |
| #1554 → #1556 | no | the shard plan differs (24dd6be23 vs 1ec23a48a): who shares a process changed |
| #1556 → #1558 | no | the shard plan differs (1ec23a48a vs ea412a8fc): who shares a process changed |
| #1558 → #1561 | no | the shard plan differs (ea412a8fc vs d5a2368c6): who shares a process changed |
| #1561 → #1564 | no | the shard plan differs (d5a2368c6 vs 0335d82b0): who shares a process changed |
| #1564 → #1567 | no | the shard plan differs (0335d82b0 vs 2dd288d67): who shares a process changed |
| #1567 → #1570 | no | the shard plan differs (2dd288d67 vs d4a10da8c): who shares a process changed |
| #1570 → #1573 | no | the shard plan differs (d4a10da8c vs c8299406a): who shares a process changed |
| #1573 → #1576 | no | the shard plan differs (c8299406a vs e47b42e93): who shares a process changed |
| #1576 → #1579 | no | the shard plan differs (e47b42e93 vs bc67bfb75): who shares a process changed |
| #1579 → #1582 | no | the shard plan differs (bc67bfb75 vs 59ffe8ea2): who shares a process changed |

⛔ **0 of 13 consecutive pairs were comparable.** A pair that is not comparable contributes NO evidence in either direction — it cannot make a test flaky and it cannot clear one.

## No test qualifies

⭐ That is a statement about the EVIDENCE, not a clean bill of health: with 0 comparable pair(s) in the record, the set can only be as large as what those pairs could show.

