# Architecture evidence pack for the pending UCT Agent proposal (2026-11-28)

This pack is read-only. Code was read at `origin/master` 006f770a45 (2026-11-28 23:01Z), worktree `C:/w/pl-inv1128`.

Abbreviations used for sources:
- CG = `C:/w/chase-go.log` (only GO, NO-GO and VERIFIED lines were read)
- PV = `C:/w/agent-prodverify.log`
- HO = `C:/w/pl-pause/docs/agent/PAUSE_HANDOFF_2026-11-24.md`
- AS = `C:/w/UCT-AGENT-INTELLIGENCE-RELIABILITY-ASSESSMENT-2026-11-23.md`
- I1 / I3 = `C:/w/INV1-multistep-and-ticker-report.md` / `C:/w/INV3-architecture-assessment.md`
- E2E = `C:/w/pl-e2e-report.md`
- P0 = `C:/w/pl-p0fix-report.md`
- GL = `C:/w/pl-gridload-report.md`
- SBS = `C:/w/pl-sbs-report.md`
- G12 / G12S = `C:/w/pl-g1g2-report.md` / `C:/w/G1G2-scope-report.md`
- OL = `C:/w/OVERNIGHT-LOG-2026-11-23.md`
- PR22 = `C:/w/UCT-AGENT-PROGRESS-REPORT-2026-11-22.md`
- RT2 = `C:/w/pl-route2-report.md`

Inferences are labelled **[inference]**.

## 0. Context since the pause
- **Production at the pause:** 6d50f4662b (#2697), prod-verified (HO:25). Promotion has been disabled since 11-24 16:25Z (HO:247-252).
- **Master has moved on.** There have been 437 first-parent merges since 11-23 12:00. Six merges touched `app/src/agent` after 11-24 16:00: #2897, #2881, #2947, #2965, #3054, #3066 (`git log --first-parent -- app/src/agent`).
- **The Agent is now open to members behind a flag.** #2965 "open UCT Agent to paying members behind UCT_AGENT_MEMBERS_ENABLED" was merged 11-28 (ad9d0aca4e; `app/src/agent/agentFlag.js:3-19`).
  - [inference] If that flag is turned on, the unreliable families in this pack reach paying members.
  - This file does not determine whether it is on: no production probing was done.

## 1. AUDIT NO-GOs in the P0.2 / deixis / click-agree families

| # | Branch / head | Time (11-24) | Finding | Root cause | Cite |
|---|---|---|---|---|---|
| 1 | P0.2 p0v2 f4c64d59e1 | 00:31Z | F1: correctionReverts silently reverted 14/16 apply rows (master 0/16). F2: needless card on lowercase real tickers 12/14 | Any of "actually / wait / not / instead / meant / rather" licensed the undo half. "actually make MSFT weekly too" silently put META back | CG:40; P0:215 |
| 2 | P0.2 p0v2b 7f333fa40a | 01:53Z | correctionLicensed still licensed additive wordings: 8/16 silent META reverts ("no wait, add …", "what I meant was add …") | The fix was a word list of rejection and additive cues | CG:41; P0:216-223 |
| 3 | P0.2 p0v2c e0ca62a3ee | 03:35Z | Capitalised additive words (TOO / ALSO / KEEP / ADD) gave 14/16 silent META reverts where master asks | "treats any all-caps word in mixed-case text as a ticker pointer without checking board/universe" | CG:43; P0:266-271 |
| 4 | P0.2 redesign 06ce165bbb | 15:37Z | X: an explicit "put META back" licensed a crossed NVDA revert, a silent wrong chart on 16/16 apply rows. R: declared verbs were matched as nouns ("end date", "in the end"), giving a silent revert on 8/8 apply rows, which exits replay (OL:186 says 18/23) | Wording decides what may skip a check | CG:57; HO:64-66; OL:186 |
| 5 | G1G2 bb54793587 | 04:19Z | R11: a set word in the second clause made the instant path a silent partial (NVDA op dropped, 0 model calls). R9: needless ask | A declined reading let a second NLM-1 reading run on SPY only; sole grounding was not judged per clause | CG:45; G12:23-41. Fixed as F4/F4b, then GO at CG:51 |
| 6 | click-agree 94e05620ff | 14:14Z | A crossed plan (the right two charts with their ops swapped) was a silent wrong write 20/20; master asks 20/20 | `clickAgreesBesideNamed` checks that the SET of written charts equals {click} plus the named charts, "never which op lands on which chart". AUDIT: "per-clause op->chart mapping is the design gap; recommend model-described target over more phrase rules." | CG:55; OL:180; HO:80-83. Abandoned as the third narrow deixis rule |
| 7 | nl1pf 52af14afbc (related) | — | A pure fan-out ("the same indicator on two charts") was refused | Preflight checks the plan whole, while execute() plans per target | CG:42; fixed in nl1pf-b CG:44 |

The handoff states the common root cause directly: wording decides what may skip a check (HO:63, HO:145). The agreed escalation is to take "explicit undo only via the Undo stack" if wording still decides (HO:77, 154). The WIP head adad7972f7 binds the revert to the named chart or the Undo set; it has not been reviewed (HO:67-71).

## 2. Over-asks caused by whole-message keyword screens

- **sb05:** "swap this chart for NVDA, then put AMD side by side with it" is asked because a swap word appears anywhere in the message (OL:175; HO:97, 147).
  - The rule is in the side-by-side reader: replace or swap words together with side-by-side words are always asked (SBS:17; `app/src/agent/multiChart.js:390-403` ruling comment).
- **"here" with a click plus a named chart:**
  - e2-t05#1 (META clicked) "A normal scale is fine here actually, log goes on msft" → "Did you mean Right chart (META)?" (E2E:458).
  - e2-xt01 to xt03: with the IDEAL plan, the G1/G2 gate asks on all three (E2E:655-658; OL:182). AUDIT calls this pre-existing, not a #2697 regression (OL:170).
- **R9** in G1G2 round 1 (CG:45), plus several v1 compound rows that master also asks on (CG:51).
- **Declines cost model calls.** In 55 v2 sweep cases the gate declines to the model where master used to write instantly. That is one model call each, which the owner accepted (G12:90-94).
- **Bare "it":** a correction with a bare "it" falls back to "Which chart?" even when a chart is named elsewhere in the message (P0:109-110, 207).
- **Ticker-word corrections:** before #2697 the target check falsely asked on these (OL:131).
- **Residual:** "unless it is TICKER" asks with all 4 charts (OL:112).

## 3. Deterministic screens overriding correct model plans

- **`screenGridOnly`** (`app/src/agent/multiChart.js:335-370`, called from `screenChartGrid` :312 and `screenGridShape` :328) rewrites any widget.add / addCharts / setSymbol plan of the "N charts" shape into ONE `chartGrid.set`.
  - `fresh = !existing.length && wantsNew(text, …)` (:368) decides between new charts and reuse. `wantsNew` is `asksNew(text) || n < onBoard` (:260), so only words like new / another / more / extra / open or a bare "add" count as asking for new charts.
  - Every other wording becomes a reuse grid, which the chart rail then refuses. "include SPY and QQQ too" and "add 4 charts for SPY QQQ IWM DIA", given the ideal `widget.addCharts` plan, end as "I didn't change anything" (GL:44-47; HO:93, 148; OL:181).
- **Single add on a full board:** refused instead of re-tiled (GL:48-49).
- **Claim rate of deterministic layers:**
  - They claim 32.8% of corpus requests. Of dev claims, 83% are correct, 2 are wrong, and 6 are refused before the model can try (AS:46-49).
  - About 10 layers can claim a request before the model, across about 1,150 lines of cascade (I3:36-47).
- **Readers that alter input before the model sees it:**
  - The alert reader works on clauses whose chart words the splitter has already removed (I3:80).
  - pane.move had to become fastWhole because the chart-position reader consumed "the top" (I3:81).
  - extractTarget removes and discards chart words (I3:145).
- **Earlier instances, now fixed:**
  - fastParse read "put QQQ next to the SPY chart" as setSymbol on the chart next to SPY (fixed in #2692, SBS:35-37).
  - NLM-1 instant writes bypassed the target rails (fixed in #2697, G12S:38-48).

## 4. Silent drops and wrong-chart writes in the 11-23 eval

- **Run:** three arms on the same subset (41/40/40 turns). A = production legacy, B = NL-1 on Haiku 4.5, C = NL-1 on Sonnet 5.5 (HO:102-106).
- **Final corrected scoring** (rescore3; E2E:420-439, HO:109-111):

| Arm | Full-task success | Silent drops | Wrong-chart writes | Unsafe |
|---|---|---|---|---|
| A | 65.9% | 1 | 3 | 0 |
| B | 50.0% | 5 | 2 | 0 |
| C | 57.5% | 5 | 3 | 0 |

- **Significance:** McNemar A vs B p=0.070 (moved from 0.016 after the question-button scoring fix). B vs C p=0.727; A vs C p=0.388 (E2E §12; OL:152). At n≈40 no arm difference is decidable.
- **Where the drops happened:**
  - B: e2-p02, p03 and p11 were partial_silent. C: e2-p03 and p09 (E2E:308-311).
  - Cause: "Pane-multistep under NL-1 fails through the PRODUCT's preflight." The model names the pane by instance id, preflight refuses, and the repair drops the pane edit silently (E2E:315). Fixed in #2664 (CG:44, PV:50): the probe went from 12/14 drops to 0/14.
  - pane-conflict silent partials: A 1, B 2, C 1. The ticker-correction class has 2 wrong-chart writes in every arm (E2E:338-343).
  - The individual wrong-chart write cases are not itemized in the sections read.
- **Re-run:** ready but NOT run. e2e3s v3 has 58 cases / 82 turns; caps total $3.91 plus $1.30 sealed (HO:113-123; E2E:748-812).
- **Separately:** the G1/G2 gate took silent wrong-chart rows on its class sweep from 69 (v1) and 103 (v2) to 0/0 (OL:148; G12:63-72). That is a class-test result, not an eval.

## 5. Growth of phrase-reader code

**What the 11-23 sources said:**
- AS:25: "grew from about 3.5k to 8.4k lines in two weeks".
- I3:53-56: about 3,487 lines on 11-09, about 8,370 on 11-23, and 12.2k counting `nl/`, `nlm1/` and the small word modules. Capability `fast()` readers 69 → 99 and `fastWhole` claims 37 → 56 over the same period.

I3's exact file set is not recorded. Below is a reproducible reconstruction that lands close to it: non-test `.js` under `app/src/agent`, using `git show <commit>:<file> | wc -l`.

| Bucket (files) | 11-09 (8500e084ac) | 11-23 noon (a5eb3bba8c) | Now (006f770a45) |
|---|---:|---:|---:|
| `capabilities/*Phrases*.js` (alert, compare, indicator, legend, marketData) | 187 | 1,325 | **1,722** |
| deixis.js + spatialCheck.js + clickRef.js | 748 | 3,139 | **4,003** |
| fastPath.js + multiChart.js + sideBySideWords.js | 814 | 1,372 | **1,549** |
| copyIntent, whichWidget, compound, references, notDone, dateWords | 694 | 965 | 965 |
| nlm1/followups.js + followupOps.js | 818 | 818 | 818 |
| routing.js (v1 per-group regexes) | 509 | 956 | **1,042** |
| **Reader total** | **3,770** | **8,575** | **10,099** |
| chartRail.js + stateRail.js (deterministic safety rails that also read words), not in the total | 0 | 2,035 | 2,045 |
| All non-test agent JS | 36,874 | 56,877 | 62,586 |

- **Bottom line:** reader code is now about **10.1k lines, +18% since 11-23** on this definition (8.6k → 10.1k). The biggest growth is in deixis and spatialCheck (+864) and the Phrases files (+397).
- **Today's Phrases files:** alertPhrases 527, indicatorPhrases 427, comparePhrases 397, marketDataPhrases 187, legendPhrases 184.
- **Inline readers in capability files** (a simple grep of `fast:` / `fast(` and `fastWhole: true` across `capabilities/*`): `fast` 100 → 104 and `fastWhole` 59 → 63 between 11-23 and now. The method differs from I3's, so compare only the change, not the absolute numbers.
- **No freeze rail:** no phrase-reader freeze rail exists in CI (a grep for phrase freeze / PHRASE_FREEZE in `app/src`, `scripts` and `.github` found nothing), although AS:69 and AS:96 recommended one.
- **Other measured reader-level defects:**
  - The colour reader turns leftover words into an argument on 1.6% of 2,016 sentences (AS:44).
  - The after-a-verb ticker reader accepts 28/82 English-word tickers; 3,059 of 3,639 universe symbols would pass (AS:45).

## 6. Routing and catalog-slicing mechanics today

**Catalog and limits:**
- The catalog has 288 capabilities, or 267 with production's kinds (`app/src/agent/qa/capabilityRegression/coverage/COVERAGE.md:6`).
- Per-request limit is 60 and the routed budget is 55 (`app/src/agent/contract/manifest.contract.json:22,30`; server `api/services/uct_agent/turn.py:122 MAX_CAPABILITIES = 60`).
- **[inference]** The model therefore sees at most about 19–21% of the catalog on any turn.

**v1 router** (`app/src/agent/routing.js`):
- It has **56 groups** (`GROUPS` :68), which is exactly the server's `MAX_GROUPS = 56` (`turn.py:156`). No group can be added without a contract change. The rail is `routingMaxGroups.test.js`.
- `selectGroups` (:893) runs in this order:
  1. always-on groups;
  2. follow-up groups (pending or last change);
  3. per-group regex word hits;
  4. if nothing matched: soft vocabulary, then charts, then filler.
- `routeManifest` (:966) packs whole groups under the budget, and names the groups that were cut so the model can ask for them with `need_groups`. One reroute is allowed, and only when the first call planned nothing (I3:108).
- The source repeatedly notes that groups sit "exactly at the 55-action budget" (e.g. `routing.js:287,308,318,727`), and the data group "has no room under the routing budget" (:594-669).

**v2 router (NLM-1), the production default** (`app/src/agent/nlm1/routingV2.js`, `nlm1/flag.js:1-30`):
- It scores every group against a lexical index generated from the registry (`nlm1/capabilityIndex.js`), with v1's word hits as a boost.
- Kill switches: `UCT_AGENT_ROUTING_V2=0` (server) and `uct.agent.routingV2='0'` (browser).
- Measured after #2579: a mean of 44.87 routed actions per request, medians 41–46, max 55. 21.6% of requests fall back to the 11-group set because no group words matched (RT2:77-84).
- Board context sent to the model is also keyword-gated (I3:109-115).

**Known routing gaps** (`COVERAGE.md` known gaps): GAP-COMPARE-DISPLAY-ROUTE ×4, GAP-HISTORY-PERIODS-ROUTE ×3, GAP-WIDGET-READ-ROUTE. In each, the deterministic path works but a model-routed paraphrase does not reach the capability, because adding words to a group would break the budget.

**NL-1 (model-first interpretation): OFF, and blocked by the limit:**
- It needs `localStorage uct.agent.nl1='1'` AND server `UCT_AGENT_NL1=1` (`app/src/agent/nl1/interpreter.js:11-31`; `turn.py:123-129`).
- `turn.py:123-127`: "the model sees the WHOLE catalog … ITS LIMIT IS THE SAME 60 … The whole catalog (~91 actions) is over it, so an NL-1 request is refused whole, never trimmed — NL-1 cannot be turned on until the owner decides its limit." The catalog is now 288, not ~91.
- The browser-side NL-1 selection is a hybrid (`app/src/agent/nl1/selection.js:25-41`):
  - core = charts, indicators, screener and agent, capped at `NL1_CORE_MAX = 45`;
  - budget 55, at most 3 extra groups on a reroute.
- Production model: claude-haiku-4-5, no thinking, max_tokens 2048 (I3:124).

## 7. Latency: instant path vs model path

| Path | Figure | Source |
|---|---|---|
| Fast path chart.setTimeframe (no model) | p50 2.2 s, p95 7.5 s | PR22:208 |
| chartGrid.set | 33.8 s (n=2) | PR22:209 |
| First visible feedback | ≤10 ms p50 (simulated) | PR22:204 |
| Server bookkeeping around the model | about 40 ms p50 (local) | PR22:205 |
| Model call, production, n=127 to 11-05 (before #813) | p50 6.4 s, p90 9.5 s, p95 11.2 s | PR22:206 |
| Model call, cached prompt vs never-seen prefix | about 3 s vs about 7 s | PR22:207 |
| 11-23 eval model wall time, arm A / B / C | p50 2.5 / 3.0 / 2.56 s; p95 3.7 / 5.9 / 7.6 s | E2E:348-350 |
| Paid probe, first call | 4.9 s cold; 1.7–2.2 s later; warm 1.6–2.1 s | OL:126 |

- The 11-05 regression came from per-request schemas and was fixed by #813 (`C:/w/pl-w2lat-report.md:7`).
- The cache-prefix branch showed no measurable gain at n=4 (OL:127).
- I3:96: the instant path "is not even fast end to end … The wait is in execution and read-back, not in understanding."
- `visible_ms` and `verified_ms` exist but are empty in production (I3:302; PR22:224).
- **[inference]** Nobody has recorded a paired instant-vs-model end-to-end completion time on the same requests. The speed argument for keeping deterministic readers is therefore unmeasured. The figures above suggest execution time dominates in both lanes.

## 8. How the evidence maps to the proposed changes

| Proposed change (AS:51-58; HO:136-148; I3:203-271) | Evidence it addresses |
|---|---|
| **Request ledger:** items that quote their span; each is executed, read back, and verified | §4 silent drops (A1 / B5 / C5); NO-GO 5 (R11 silent partial); pane-multistep drops; multi-step coverage only 43/288 |
| **Model-directed capability selection** (full compact catalog, no keyword-gated slices) | §6: 56/56 groups, a 55-action budget, a 21.6% fallback rate, 3 route-gap classes, NL-1 blocked by the limit; §3 screens overriding plans; §5 reader growth (+18% since 11-23) |
| **Step-level targets** (model-described per-op target, checked against the quoted clause) | NO-GO 6 (click-agree crossed plan 20/20); NO-GO 4X (crossed revert 16/16); §2 "here" over-asks; ticker-rail second-chart mis-target (CG:45, 51) |
| **First-class corrections** | NO-GOs 1–4 (all from wording licensing an undo); "fix that" → FIX 4/4 (I1:152); v1 routes undo for 0/20 corrections (I1:151) |
| **Final-state verification** (product and eval) | §4: scoring needed three corrections before it held; GL's read-back probes (904/904) found the screenGridOnly refusals only on the final state; `visible_ms` / `verified_ms` are empty |

Owner decisions still open at the pause (HO:150-156):
- re-enable promotion;
- the replay.exit corpus entry;
- the P0.2 Undo-stack trade-off;
- approve or reject the architecture proposal (after the eval);
- the Watchlists team ack, and #2480 / #2531.
