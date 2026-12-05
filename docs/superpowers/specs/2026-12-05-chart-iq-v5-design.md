# Chart IQ v5 — measured rebuild (design)

Date: 2026-12-05 · Owner: Patrick · Status: approved by owner ("you decide and do it all", 2026-12-05)
Research behind it: `C:\Users\Patrick\chart-iq-research\reports\Chart IQ improvement research.md` (local, private).

## Why

The owner rates Chart IQ v4.38 2.5/10 on intelligence, analysis, capability, recognition, visuals, aesthetics and
adjustability. The research found the causes are structural, not tuning:

1. No ground truth. v4 was certified 20/20 "useful" on curated momentum charts; the only independent check found
   18% base recall and 7% line recall against a 33% random control.
2. One base, one scale, ending within 20 bars. No base sequence, count or stage; no saucer, ascending, IPO or
   base-on-base; weekly charts get levels only.
3. Single-bar candle events fill the 6-object budget though UCT's own 2018+ study found none beats the average name.
4. Levels come from a preference table and hold no better than random levels; gap-down resistance is dropped in
   downtrends.
5. A patch-stacked engine (v2 → v3 → ports → v4 compose → v4.4 read; 60+ ticker-specific cases; thesis by regex).

## Goal

A member-ready Chart IQ that (a) matches or beats MarketSurge/Deepvue on industry-standard base recognition and
setup-quality analysis, and (b) is uniquely accurate on the team's own vocabulary (oops at a higher low, UnR, wedge
pop, EMA crossback, HVC, MA remount, launch pad, ER gapper, mid-range pivot, Kell cycle, Drendel gaps) — with high
signal and minimal noise.

**Anti-goals.** Shipping anything that has not beaten v4 on the answer key. Marks that are not attached to structure.
Unexplained probabilities or "predictions" (UCT's own outcome studies found no return edge in isolated signals).
Ticker-specific special cases. Any work, scratch or job on the D: drive.

## Decisions

| Decision | Call | Why |
|---|---|---|
| Who labels the answer key | The owner | The bar is the owner's eye (`feedback_owner_eye_beats_ai_judge_bar`); AI judges passed what he rejected |
| Labelling UX | Lab review server (127.0.0.1:8836), `label.html`, batches of 10-20, one question per screen | His proven workflow; never a multi-step page |
| Second instrument | Team ledger recall (no owner time) | Independent of the owner's labels |
| Where v5 lives | `api/services/chart_iq/v5/` in this repo (pure Python + numpy) | Source of truth must not live on a lab drive again |
| Labels and ledger data | Lab folder on C:, never the public repo | Private trading content |
| v4 | Stays live until v5 beats it per layer | No regression for members |

## Architecture (v5)

One pipeline, typed output, each stage a pure function of bars (+ context):

```
bars (D, W) ─► swings (multi-scale, ATR zigzag) ─► structure (all bases in view, templates scored, sequence/stage)
          └──► levels (candidates → confluence rank) ─► gaps (Drendel zones, classified, both directions)
          └──► cycle (two-sided Kell state machine, 10/20 EMA, ATR extension)
structure + levels + cycle ─► setups (declarative team specs, must attach to structure)
everything ─► grade (named factors) ─► Read (typed object) ─► thesis (rendered from fields) + drawings (one budget)
```

- `v5/swings.py` — ZigZag at several ATR multiples (e.g. 2, 3.5, 6 × ATR14) on daily and weekly; pivots carry bar
  index, price, scale.
- `v5/structure.py` — enumerate candidate bases: a left-side high (swing high at any scale) followed by a correction
  and a right side that returns near it. Score each against templates (cup, cup w/ handle, saucer, double bottom,
  flat, ascending, consolidation, IPO, HTF, base-on-base, VCP footprint) with continuous fit scores, so a near miss
  lowers confidence instead of flipping the label. Non-maximum suppression across scales. Sequence: stage number
  advances when the move from the prior pivot to the new left-side high ≥ 20%, else letter; reset on an undercut of
  the prior base low; reset after a market correction (UCT exposure/regime). Faulty flags with named reasons. Lifecycle:
  forming → actionable (within buy zone) → triggered → failed / played out; never silently deleted.
- `v5/levels.py` — candidates: Drendel gap edges, anchored VWAP from earnings/gap/major pivots, base pivots
  (breakout-retest), clustered swing pivots with ≥ 1 ATR reactions, 50/200 SMA, round numbers. Rank by confluence
  within 0.5 ATR, reaction strength, recency, event weight, distance. Default show nearest two per side; always keep
  the nearest gap resistance in a downtrend.
- `v5/gaps.py` — gap when the whole gap-day range is beyond the prior close; zone prior close → gap-day low (up) /
  high (down); shrinks on partial fill, removed on a close through it (UCT choice, labelled as such); classified
  earnings / breakaway / runaway / common; common gaps hidden by default (Bulkowski: median fill 3-4 days).
- `v5/cycle.py` — states reversal extension, wedge pop, EMA crossback, base n' break, exhaustion extension, wedge drop
  and the downside mirror; extension = |close − EMA10| ≥ k·ATR (k = 1.5 default, configurable); 10 < 20 EMA = no-long
  gate; one current-state banner, not arrows on every bar.
- `v5/setups.py` — each team setup is a data spec: trigger, required structure/level/cycle anchor, context modifiers,
  stop, evidence tier. Undercut-and-reclaim is one detector with a typed reference (prior low → oops, swing low, 20EMA,
  50SMA). A setup that cannot attach to structure is not emitted.
- `v5/grade.py` — factor table (depth vs market, length, right-side tightness, volume dry-up, RS line, closing range,
  breakout volume, stage, faulty flags), each factor visible; no composite probability.
- `v5/read.py` — the typed Read object; `thesis()` renders from fields (no regex over English).

## Measurement (Phase 0 — before detector work)

- **Answer key.** ~300 (ticker, as-of) charts from `C:/data/bars.db`, stratified: leaders in uptrends, downtrends,
  ranges, recent IPOs, big-gap names, low-quality/junk, ordinary mid-caps. Frozen with a sha; split dev / tune /
  sealed test (≈100 each). The sealed third is never looked at while tuning.
- **Labels per chart (owner, one question per screen):** (1) bases: tap start, end, pivot — repeat, or "none";
  (2) levels/zones that matter: tap prices (gap zones by two taps); (3) cycle stage: one button; (4) setup bars:
  tap a bar, pick a name (optional, skippable).
- **Scoring (`v5/eval/`):** base match = span overlap (IoU ≥ 0.5) and pivot within 1 ATR; level match within 0.5 ATR;
  cycle = exact state; setup = same name within ±2 bars. Every metric is printed beside a random control (random
  spans / random levels at the same count) and beside v4.38.
- **Ledger recall:** for each scored team call of a named setup, did the engine mark that setup within ±2 bars.
- **Owner blind review:** per-dimension 1-10 on randomly sampled uncurated charts, v5 vs v4 shown blind.
- **Release rule:** a layer replaces v4's only when, on the sealed test third, it beats v4 and the random control, and
  ledger recall does not drop. Proposed gates (owner may change): base recall ≥ 70% and precision ≥ 70%; level recall
  ≥ 60%; cycle agreement ≥ 80%; per-setup ledger recall ≥ 75%.

## Build order

0. Plumbing restored (done 12/05: lab back on C:, pinned engine export, pack for 12/04 published). Labelling tool,
   sampler, scoring harness, v4 baseline.
1. Swings + structure (bases, sequence, stage, faulty, lifecycle) — daily, then weekly.
2. Gaps + levels.
3. Cycle state machine.
4. Team setups library.
5. Grade + typed Read + thesis.
6. Rendering at Deepvue parity or better (base boxes, pivot line, buy-zone band, filled zones, hover card, label
   layout pass, one object budget, weekly analysis).
7. Adjustability (trader-language knobs), speed (< 1 s cold, compute once), alerts (pivot cross on volume, buy zone).

Each phase: tests on synthetic fixtures in the repo; scored on the answer key; reported to the owner before it
replaces v4 for members.

## Status, 2026-12-05 (end of the first build day)

**Built (Phases 1-5, plus the Phase 6 essentials):** the v5 engine (`api/services/chart_iq/v5/`: series, swings, structure, gaps,
levels, cycle, setups, grade, read), 19 engine rails + 13 harness rails (all mutation-checked), and an admin-only way to see
it on the real chart: `GET /api/chart-iq/{sym}?engine=v5` is honoured for admins only (a member gets v4), never served from the
v4 pack, cached apart. The Chart IQ panel shows a v4 / v5 switch on admin reads, the v5 grade factor table, and the overlay
draws the live base's +5% buy-zone cap. No Railway flag is needed: the switch rides `CHART_IQ_ENABLED`, which is already
admin-only. v5 computes a read in ~10 ms (v4 ~150 ms+).

**Ledger recall, dev half** (1,259 team calls, 15 setup cards; edge = recall minus the same marks' rate on other cards' charts):
mean edge v4 +0.123 (v4 was tuned on this ledger in-sample) vs v5 +0.124. v5 is far more specific on bases (+0.20 vs +0.02),
reversal extensions (+0.39 vs +0.09), EMA crossbacks and pullbacks; v4 still leads on ER gaps, launch pads, flat-top
breakouts, HVC and inside days (recall). Overall recall v4 0.58, v5 0.51. The TEST half is still sealed.

**Not yet decided by evidence:**
- The owner's answer key: 0 of 300 charts labelled. The runner exists in the lab (`gt_score.py`, private); it refuses the
  test split unless unsealed and logs every unsealing; self-check: v5 against its own labels scores 1.00, random far below.
- Known tuning item for the answer key: v5's label lists every setup DETECTED in view (~66 per chart), so setup precision
  will be low against owner labels until it is cut to the setups v5 would draw. Tune on dev once labels exist.
- The replacement gate is unchanged: v5 replaces v4 for members only after it beats v4 and random on BOTH sealed test sets.

**Remaining phases:** 6 (hover card per object, read box polish), 7 (alerts on watch items, knobs exposed in the panel), then
the member rollout decision, which is the owner's.
