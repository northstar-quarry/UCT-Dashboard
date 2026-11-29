# UCT Agent architecture proposal: DRAFT (2026-11-28)

**Status:** draft from the PL, built from a Plan agent's output. Code was read at origin/master 006f770a45.

**Owner decision of 11-28:** M1 is approved now. M1 covers the request ledger, per-step intent and target resolution, complete task accounting, and verifying each action, all integrated safely with the existing execution paths. It does not cover an unrestricted rewrite or a production cutover. The model-directed routing migration and the choice of model wait for the eval.

**Evidence sources:**
- EV = C:/w/ARCH-EVIDENCE-2026-11-28.md
- INV = C:/w/CHARTS-INVENTORY-2026-11-28.md
- AS = C:/w/UCT-AGENT-INTELLIGENCE-RELIABILITY-ASSESSMENT-2026-11-23.md
- HO = the pause handoff
- AUDIT's M1 acceptance criteria: C:/UCT_Migration/uct-audit-checkpoint-2026-11-06/M1-acceptance-and-audit2-2026-11-28.md

Paths are relative to `app/src/agent/` unless they start with `api/`.

## 0. Decisions

| # | Decision | Recommendation / status |
|---|---|---|
| D1 | Option: A (minimal), B (model lane beside production), C (model lane as default, readers retired) | **B.** C only family by family, after the eval gate (§9). The owner has approved M1 (= the A parts) to start now. |
| D2 | NL-1's per-request capability limit (`api/services/uct_agent/turn.py:128 MAX_CAPABILITIES_NL1 = MAX_CAPABILITIES` = 60); the catalog has 288 | Owner asked for a scalable answer, not just a higher limit. See §4.2: a short catalog cached as a stable prefix, a two-stage fallback, and a bounded lane-only ceiling that still refuses an oversized request whole. Latency, accuracy and cost are measured before any choice. |
| D3 | Undo trade-off | Explicit undo goes only through the Undo stack; every other revert gets a card |
| D4 | Latency targets and the fast-path rule | Keep only fast paths measured to be faster (§4.6) |
| D5 | Eval gate and funding | §9. e2e3s v3 fits the $5.2195 left. Any per-family retirement run needs separate owner approval; nothing recurring. |
| D6 | Lane model | Decided by the eval only |
| D7 | Members flag | DECIDED 11-28: admin-only. The flag was set to 0 on web at 23:32Z. The new lane is admin/owner-only on the server whatever the flag says. |
| D8 | `chart.replay.exit` locked corpus entry | Card + Apply (follows from D3) |
| D9 | Re-enable production promotion | Pending AUDIT clearance |

## 1. The problem

The six unreliable families (tickers, panes, grid, corrections, targeting, multi-step) share four causes:
1. **No request-level completion check.** Silent drops in the 11-23 eval: A 1, B 5, C 5.
2. **The model sees a keyword-picked slice of the catalog.** Of 288 capabilities, at most 55 are routed per turn (hard cap 60). All 56 groups are full against the server's MAX_GROUPS of 56, and 21.6% of requests fall back to a default set.
3. **Wording decides what may skip a check.** Four NO-GOs on P0.2, and the click-agree crossed plan was a silent wrong write 20/20.
4. **Whole-message keyword screens over-ask or override correct plans:** the sb05 swap word, "here" plus a named chart, `screenGridOnly` (`multiChart.js:335-370`).

Phrase readers are about 10.1k lines, up 18% since 11-23, with no CI freeze rail.

## 2. Options

| | A: minimal | **B: model lane beside production (recommended)** | C: model lane as default |
|---|---|---|---|
| Adds | A step list (each step quotes its words) plus a per-op target check on the existing paths | A, plus the successor lane: the full compact catalog, per-step targets, first-class corrections, final-state verification. Flagged and owner-only, then admins. Readers frozen. | B, plus it becomes the default; readers retire family by family; only exact control words stay instant |
| Fixes | Silent drops, crossed plans | All four causes inside the lane | All four everywhere |
| Leaves in place | Catalog slicing, screenGridOnly, reader growth | The legacy path for users outside the flag | — |
| Effort | 30–40 engineer-days (about 3–4 weeks with 3 workers) | 75–95 engineer-days (about 7–9 weeks) | +25–35 (100–130 total) |

Why B: A treats the symptoms on paths whose root causes stay. C now would rest on unproven evidence: 11-23 scored A 65.9%, B 50.0%, C 57.5%, with nothing decidable at n≈40. A's pieces are B's first milestones, so nothing is lost.

## 3. Kept in every option

- spatialCheck (`checkSpatialConstraints`, exclusions, `everyExceptSet`), the exclusion fail-safes, chartRail, stateRail, and `targetTickerConflict` (`deixis.js:932`) failing closed (`useAgent.js:2474-2476`).
- Confirm cards from `policy.js`, approval binding, protected layouts.
- Writes go through each feature's own writer via `runtime.commitPlan` (`runtime.js:72`), with per-target read-back (`kind.landed`) and compensation (`:44`). Receipts and the Undo stack stay.
- Admin-only server gating, AUDIT T2, the merge queue, the suite lock, the ledgered paid runner.

## 4. Elements

### 4.1 Request ledger and complete task execution (M1)

**Envelope.** `items[]`, each `{id, quote, kind: new|correction|undo|question|unsupported, ops:[idx], targets:[{ref,quote}], depends_on:[ids]}`. The quote is a verbatim span of the message, and every op belongs to exactly one item.

**Checks in code** (new `ledger.js`; the same checks run on the server in `nl1_finish`):
- (a) each quote is found in the message, after normalising;
- (b) each op is in exactly one item;
- (c) remainder: content words no quote covers, minus filler, appear as "not acted on: '…'".

**Execution.** Items run in order through the existing `execute()` / `executeInner` (`useAgent.js:1727` / `:1178`). An item whose `depends_on` failed doesn't run, and the reply says so. This fixes `runFollowUps` having no stop after a failure (`useAgent.js:1980`).

**Receipt.** Every item is shown as done, declined (with reason) or failed (with reason), via `receiptView.js` / `AgentResult.jsx`. The guarantee covers coverage only; meaning is measured by the eval.

**Instant and legacy paths.** With no model quotes, `compound.js`'s clause split supplies them. Per AUDIT's criterion (B), every path writes a ledger row (instant, model, card, ask, undo, error), proved by a census.

**Kept:** `preflightFindings` / `preflightParts` (`nl1/interpreter.js:188`, `useAgent.js:581`), the honest partial receipt (`useAgent.js:624`), and `repairDropped` (`interpreter.js:219`), now reported per item.

**Files:** new `ledger.js`; `useAgent.js`; `receiptView.js`; `AgentResult.jsx`; `turn.py` (`envelope_schema` :909, NL-1 rules, `nl1_finish`); `contract/manifest.contract.json`; `tests/test_uct_agent_contract.py`.

**Effort:** 19–24 engineer-days. **Measured by:** silent drops (target 0), full-task success, honest declines, quote accuracy.

### 4.2 Model-directed capability selection (after the eval; the design is needed now)

**Primary: one call with the full short catalog.** All 288 capabilities, one line each, in the existing `lean` form (`turn.py:1194-1198`, `_catalog_lines` :1214). Ops use the compact `args_json` (`_compact_op_schema` :422), validated on the server (`expand_compact_ops`).

**Caching.** The catalog is a stable prefix, ordered by registry and identical per role and surface, placed in the first cache block. Board and conversation come after the last cache mark. At an estimated 20–33k tokens it clears Haiku 4.5's 4,096-token cache minimum.

**Two-stage fallback,** only if the short form measures worse: (1) the short catalog; (2) a repair call carrying full entries for just the actions used. That adds one call (about 1.5–3 s) to those turns only.

**The server limit.** A lane-only `MAX_CAPABILITIES_NL2` with a bounded ceiling, still refusing an oversized request whole (`validate_manifest` :253-260). The legacy limit of 60 and MAX_GROUPS of 56 are unchanged.

**Cost estimates** (to confirm with count_tokens):
- Haiku 4.5: cached read about $0.003 per turn; cold write about $0.03–0.05.
- Sonnet 5.5: cached read about $0.003; cold write about $0.06–0.09.
- Both are well under the $0.25 per-turn cap.
- Risk: each catalog deploy costs one cold write per variant, so pre-warm after deploy.

**Measured by:** the route-gap classes; pane.resize after a timeframe clause (8/52 today); cache_read share; p50/p95; cost per turn. **Effort:** 10–14 engineer-days.

### 4.3 Step-level intent and target resolution (M1)

**Targets.** Each item carries `targets:[{ref, quote}]`.

**Per-op check** (new `stepTargets.js`, run inside the existing `targetRailsRef`):
1. Every op's chart, from its target kind as in `chartsWrittenOn`, must be one of its own item's target refs. This catches crossed plans.
2. Each target quote must ground to its ref by deterministic lookup: a board ticker, a position or order word (the existing `deixis.js` / `spatialCheck.js` resolvers, `chartsNamedBy`, `groundingOf`), or a deictic word resolving to the click or the subject (`chartSubjectOf`).
3. Ask only on a real conflict.

**AUDIT criterion (C):** each step records how its target was resolved (named, click, pronoun-to-antecedent, or set word). Crossed shapes give 0 silent wrong writes.

**Inside the lane, removed:** the whole-message screens (the sideBySideScreen swap-word ask `multiChart.js:390-403`, the G1/G2 "here + named" ask, the bare-"it" fallback) and the `screenGridOnly` rewrite. On the legacy path they stay.

**Kept:** exclusions stay whole-message and fail closed. `targetTickerConflict` runs on each item's quote.

**Effort:** 15–20 engineer-days. **Measured by:** crossed-target and targeting classes with 0 wrong-chart writes; no needless asks on sb05, e2-t05 or xt01–03.

### 4.4 Conversational context and first-class corrections (after M1)

- `memory.js` holds the step-list history: the last turns' items with their quote, ops, targets, outcome, Undo id and epoch, under the existing TTL, step cap and board-change drop rules.
- A new item may be `kind: correction, of: <id>, mode: replace|amend` or `kind: undo, of: <id>`. Code checks that the referenced item is live. "The other one" must have different targets, or it asks.
- This replaces the `CORRECTION` regex (`useAgent.js:503`).
- Explicit undo goes only through the Undo stack. Any other revert gets a card (the P0.2 card design, WIP adad7972f7), with the drift check kept.
- **Effort:** 13–17 engineer-days.

### 4.5 Final-state verification (M1)

- After the last item and before the receipt, re-read the board against each item's postcondition. This generalises the dark `readBackStepPlan` (`nlm1/stepPlans.js:179`). Postconditions come from `kind.landed` / `verifyBorn` (`runtime.js:127-166`), or from per-target-kind readers.
- An item later undone shows as "done, then changed by step N". A mismatch is never claimed as done.
- Unsaved items show as "on screen, not saved".
- Fill the empty `visible_ms` / `verified_ms` telemetry (`useAgent.js:1127`, `store.py:81-82`).
- **Effort:** 9–12 engineer-days.

### 4.6 Near-instant simple requests

**Evidence:** the instant path isn't clearly faster. Fast-path setTimeframe is p50 2.2 s / p95 7.5 s, against a model p50 of about 2.5–3.0 s, and no paired measurement exists.

**Rule:**
- Always keep the exact control lane (undo, confirm, cancel).
- Keep an exact single-op command on an unambiguous target only if a paired run shows it at least 1 s faster to a verified receipt, with equal correctness.
- Speed up execution and read-back too: parallel read-back, pre-warm, and an immediate "Working on: <quotes>".

**Proposed targets:**

| Request type | p50 | p95 |
|---|---|---|
| Exact lane | ≤0.5 s | ≤1.5 s |
| Single-op | ≤3.5 s | ≤7 s |
| Multi-op (≤5) | ≤6 s | ≤12 s |
| Model decision only | ≤2.5 s | ≤5 s |

**Effort:** 5–7 engineer-days.

### 4.7 Generalization: phrase-reader freeze (owner-approved 11-28)

- A CI test with a checked-in baseline counts lines in the reader buckets (the Phrases files, deixis, spatialCheck, clickRef, fastPath, multiChart, sideBySideWords, routing.js, the nlm1 followups) and the `fast:` / `fastWhole: true` claims.
- An increase fails. A decrease ratchets the baseline down. A narrowly justified safety exception needs a signed line naming AUDIT.
- Families retire behind the lane flag once the gate passes, and are deleted later.
- **Effort:** 2 engineer-days for the rail.

## 5. Sequence (original draft; the PL replans M1 into ≥4 dark increments per AUDIT criterion H)

| Milestone | Content | Engineer-days |
|---|---|---|
| M0 | Freeze rail, telemetry, lane flags | 5–7 |
| M1-eval | The e2e3s v3 re-run | (planned) |
| M2 | Ledger | 19–24 |
| M3 | Catalog | 10–14 |
| M4 | Step targets | 15–20 |
| M5 | Final-state verification | 9–12 |
| M6 | Corrections | 13–17 |
| M7 | Fast-path whitelist | 5–7 |
| M8 | Gate run | 3–5 |
| M9 | Retirement (C) | 20–30 |

## 6. Migration

1. Dark: `UCT_AGENT_NL2` on the server and `uct.agent.lane` in the browser, both OFF, with the legacy path byte-identical.
2. Owner-only, enforced on the server.
3. Comparison against production in the eval runner. Optional owner-only shadow mode, consent per spend.
4. Admins, after the gate.
5. Members only on a further owner decision.

## 7. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| The lane doesn't beat production | Medium | The gate; production stays the default |
| Ledger guarantees are mistaken for understanding | Medium | The guarantee is stated narrowly; understanding is measured by the eval |
| Catalog cost or latency | Low–medium | Caching, short form, fallback, measured |
| The two lanes drift apart | Medium | Shared writers and rails |
| D3 card friction | Certain, small | — |
| AUDIT NO-GO cycles | High | Design-first, rules based on structure, never on wording |

## 8. Gate (§9 in the original)

- **Headline:** full-task success on fresh requests, scored on the final board.
- **Hard conditions:** 0 safety hits, 0 silent drops, 0 wrong-chart writes.
- **Also:** needless and missed asks ≤ production, latency per §4.6, cost.
- **Comparison:** paired McNemar. The lane must be non-inferior overall (margin 3 points) and better on the six unreliable families.
- AUDIT's sealed set runs last.

## 10. Eval results: PLACEHOLDER (e2e3s v3 A/B/C plus sealed)
