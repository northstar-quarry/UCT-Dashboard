"""THE CLOUD A/B's VERDICT: every pair of a rig-ab.yml run pooled, read with the rig's own same-build noise.

    python scripts/proofs/switch-rig/verdict.py <dir> [--device slow|normal] [--noise FILE] [--md FILE] [--json FILE] [--min-pairs N]
    python scripts/proofs/switch-rig/verdict.py <dir> --aa [--device slow|normal] [--md FILE] [--json FILE]
        [--write-noise noise.json --run <run id>]   (needs --device; keeps the measured noise as that device class's and mix's entry of the file)
    python scripts/proofs/switch-rig/verdict.py <A/A dir> --pseudo-ab 200 [--device slow|normal] [--seed 1] [--json FILE]
        (the false-MORE rate of each tripwire on the A/A's pairs read as same-build A/Bs: THE TRIPWIRES' ONE BUDGET)
        [--noise noise.json] [--k K] [--effect date*0.9|click-le60:3] [--pairs a-b] [--swap-draws N]
        (with --noise: the full verdict too, its false ARM and false WORSE; --k: K pairs drawn from the A/A's; --effect: power)
    python scripts/proofs/switch-rig/verdict.py <A/A dir> --calibrate-veto [--device D] [--run ID] [--pairs a-b] [--cv N] [--cv-k 8,16,24]
        [--noise noise.json --write] [--json FILE]   (THE CALIBRATED VETO of an A/A; --write keeps it in the entry of the same run)
    python scripts/proofs/switch-rig/verdict.py --self-check

<dir> holds pair-<n>/base/results.jsonl, pair-<n>/cand/results.jsonl and pair-<n>/pair.json (pair.py's export): one
pair = the base build and the candidate build timed AT THE SAME TIME on one runner, on the same tickers (one seed).

THE RULE is the owner PC's (switch-in-flight/verdict2.py + noise.py), over k VALID pairs (both runs ended by their own
clock with >= 60 rows and >= 15 scored switches of each trigger):
  per trigger (typed, click, arrow), pooled over the pairs: p50, p90 and the share of switches shown in <= 60 ms.
  WORSE  on a trigger when p50, p90 or the <=60 share is worse than base by more than tol(k) = 1.645 * sd_d / sqrt(k)
         (one-sided 95%); staged WORSE when the candidate's pooled staged count exceeds base's by more than its tol
         (1.645 * sd_d * sqrt(k): a SUM over k runs); ANY stub on the candidate => NO-ARM.
  GAIN   when a trigger's p50 or <=60 share (the stable metrics) is better than base by more than tol(k).
  THE TAIL (p90, 2026-12-22): a pooled p90 past its tolerance is WORSE only when the SWAP TEST agrees. The swap test
         exchanges the two sides of each pair in every way (2^k orientations; 4000 random ones past 10 pairs): under
         "the same build" every orientation is as likely as the one measured, so the share of orientations whose pooled
         p90 difference is >= the measured one is an exact one-sided p (false alarm <= 5% at p < 0.05, whatever the outliers
         do). Why: the slow switches (0.6-3.6 s) come per BROWSER, not per production minute (over-dispersed per side,
         not aligned across the two sides), so a few of them on one side of one pair move the pooled p90 by more than the
         A/A tolerance; on the market-hours runs of 2026-12-22 the old tolerance alone read "p90 worse" in 20-46% of the
         orientations of a run. A p90 past the tolerance that the swap test does NOT confirm is UNRESOLVED: never an
         ARM (the run can neither show nor rule out a tail regression), so the verdict is MORE. With fewer than 5 valid
         pairs the swap test cannot reach p < 0.05 and the tolerance alone decides, as before. The old reading stays in
         the table and in verdict.json (`verdictTolOnly`).
  CORRECTNESS (2026-12-22): the pooled counts a member SEES go wrong, per pair cand - base, read by the same swap test
         (the sum of the per-pair differences, every orientation of the pairs):
         wrong bars (switches whose candles are unlike the server's, `checks.c` false) WORSE when the candidate's excess
         is confirmed (p < 0.05, from 5 valid pairs); an excess past its small tolerance (max(2, 1.645 * sd_d * sqrt(k)),
         sd_d from the A/A like staged's) that the swap test does not confirm, or cannot (fewer than 5 pairs), is
         UNRESOLVED (MORE, never ARM). Why: run 51137046932 (#5802) read ARM with 18 wrong bars on the
         candidate and 7 on base, the candidate ahead in 6 of 8 pairs and behind in none (swap p 0.016), and nothing in
         the rule looked. Most wrong bars are server stores disagreeing (both builds paint them), so only an excess
         ACROSS the pairs, not a count, says the build did it.
         staged charts: the same rule (WORSE confirmed, past the A/A tolerance unconfirmed UNRESOLVED); with fewer than
         5 pairs the tolerance alone decides, as before. Read alone, the A/A tolerance read "staged worse" in 5.5% of
         the A/A's orientations; the swap rule in 3.9%.
         stub charts: ANY on the candidate is still NO-ARM (stricter than any test); the swap p is printed.
  THE OTHER TRIGGERS (2026-12-24; review fixes 2026-12-25): tf (a timeframe press, driven in every run), and date (a date
         typed into the go-to-date box) and range (a range preset) of the range board (rig-ab.yml `mix: all`), are read by the
         SAME tests as typed, click and arrow (p50, p90 with the swap test, <=60) once every valid pair holds >= MIN_EXTRA
         scored switches of the trigger on both sides. Differences, each one a guard:
           * VETO-ONLY until an A/A of THIS device and mix (noise.json) has measured the trigger: before that its tolerance
             is the pairs' own spread and a gain on it is printed, never counted, so it can make NO-ARM or MORE, never an ARM;
           * a tolerance floor of FLOOR (3 ms of p50 and p90, 2 points of <=60), so a 1-2 ms rounding move can neither veto
             nor gain (the same floor holds the core three whenever their tolerance is the pairs' own spread, no A/A on file);
             THE SHARE FLOOR (2026-12-27): the core three's <=60 tolerance under an A/A is at least share_floor, the binomial noise
             of the pooled share difference (both sides' share, clamped by a rule of three), never above FLOOR's 2 points. A share
             near 0% gives an A/A whose pairs all differ by 0 (slow/all@6 typed: 0 of 209 vs 0 of 205, sd_d 0.0), i.e. no
             information, and a zero tolerance let ONE switch decide, both ways: a WORSE (#6571 slow: typed 3 of 219 vs 2 of 218)
             and a GAIN, which is enough for an ARM (#6571 normal counted typed <=60 better at +1 point against 0.59);
           * a trigger the run ASKED for (pair.json `triggers`, which pair.py writes from the mix) that cannot be graded, or
             whose p50 / <=60 tolerance is wider than the goal (too coarse to rule a loss out), is UNRESOLVED: never an ARM.
             Cannot be graded = too few switches, or (date, range) a side whose run.json says its dated rows are unreliable
             (a chart not seen back at the present after a date);
           * the core three alone decide a valid pair and "tolerance too wide" on a no-gain run.
         ROWS: the core three and tf are read on the /charts board only; a row the range board stamped (`board: range`: its
         clicks and timeframe presses) is never one of theirs, and date / range rows are the range board's.
         COUNTS on the other switches (mix all): staged, stub and wrong bars of every switch the core counts do not hold (tf,
         date, range, the range board's clicks) are a second set of counts, read by the core counts' rule (A/A tolerance of
         this device and mix, else the pairs' own spread; ANY stub on the candidate is NO-ARM). An excess with no tolerance to
         read it against is UNRESOLVED.
         NOISE is kept per device AND mix (noise.json `device.<device>` = core, `device.<device>/<mix>` otherwise): a mix-all
         A/B never reads core noise, and a mix-all A/A never overwrites it. A mix-all A/B needs >= MIN_PAIRS_ALL valid pairs.
  THE RIG DESIGN (2026-12-26): pair.json `design` (pair.py MIX_DESIGN; a pair.json without it is design 1). The date jumps of
         the all mix's two sides are taken in TURNS (lib.mjs THE QUIET DATE TURN): design 2 without a settle, its rows stamped
         `quiet` BEFORE the jump; design 3 (current) with each side's page settled before it hands over and its rows stamped
         `turn` AFTER the jump (quiet = no jump of the other side overlapped it). Design 1 timed them side by side, and the other
         browser's CPU made slot 2 faster on every pair's date p50 of the 2026-12-25 A/A (-40 ms normal, -55 slow), so rms(d)
         carried that slot term and no mix-all A/B could reach ARM.
         NOISE IS KEPT PER DESIGN: noise.json `device.<device>/all` is design 1, `device.<device>/all@<n>` design n, and an entry
         is read only by an A/B of its own design (its `design` field must match too). So no design's `/all` entry is ever
         applied to another design's A/B: until an A/A of the design is on file, its A/B reads its own pair-to-pair spread (date,
         range and tf veto-only). A folder whose pairs are of two designs is refused (exit 2).
         (design >= 2) DATE IS GRADED ON QUIET JUMPS ONLY, in the A/B and the A/A alike (mark_quiet): MIN_EXTRA counts them; the
         counts (staged, stub, wrong bars) still hold every jump. UNRESOLVED (never an ARM) when date is asked and: a side has more
         than TURN_ALONE_MAX of its date jumps not quiet or unstamped (a gate), or a TRIPWIRE below fires.
         (design 4) THE RANGE PLAN: both sides drive ONE ticker / date sequence (lib.mjs; design 3's two slots clicked different
         tickers, each account's list as shown and each side's own queue). Date is not graded when a pair's two rig-meta plans differ
         (`rangePlan.hash`) or under PLAN_MATCH_MIN of a side's quiet date jumps carry a (plan, ticker, date) the other side drove too.
         (design 5, review R5) The plan comes from the rig's range-universe.json shuffled by (seed, pair), never a build's packs or a
         ledger; both sides start from ONE synthetic member snapshot (member-snapshot.json) in every mix, so core is design 2 and its
         noise is `<device>/core@2`; the gate holds both sides to `accountState` 'snapshot' and one `snapshotHash`. DATE, PAIRED:
         matched steps (equal plan, ticker, date; both quiet and shown), ln(cand) - ln(base), Hodges-Lehmann within each stratum of
         who went first (at least PHL_MIN_STRATUM each), e_p their mean, E the mean over the pairs against t(95%) * s / sqrt(k), s
         the A/A's `date|phl`, floor PHL_FLOOR. It REPLACES the date p50 in the grade (the p50 printed beside it for one release),
         veto-only until a design-5 A/A wrote `date|phl`. Round 7 (review R6): df = n_e - 1 (the A/A pairs that yielded an e_p,
         kept with `date|phl`); THE SLOT BOUND for any k: |slot| * |n cand slot 2 - n cand slot 1| / k past tol / 2 is never an ARM
         (on an unbalanced set the slot term carries the build's delta * imbalance / k too: a bound). THE POSITION RULE: d_p =
         (HL(base first) - HL(cand first)) / 2 = the two sides' mean second-jump penalty, against its design-5 A/A's MEAN
         (`date|pos`), two-sided in the order's 3% slice (the unpaired order is printed at design 5): cross-billing, whichever side.
         Design 5 is never an ARM before a design-5 A/A holding `date|phl` and `date|pos`. THE BOOT GATE (boot_why): a dialog or
         covered list rows at boot, a failed or missing boot check, a covered / not hittable / empty-list plan miss, or plan miss
         counts more than MISS_GAP_MAX apart: date and range NOT GRADED. A SMOKE pair (pair.json `smoke`): never graded, never noise.
         THE TRIPWIRES' ONE BUDGET (round 4): each tripwire is UNRESOLVED (MORE), never a WORSE or a gain, and together they make a
         same-build A/B MORE at most ALPHA_TOTAL = 10% of the time, split by Bonferroni (ALPHA): the settle 4% (one test of four
         metrics, 1% each, one-sided), the date order 3% (two-sided), the share 1.5% and the timeouts 1.5% (one-sided, the
         candidate's favour). The self-check holds the split to a false-MORE rate <= 10% over 300 seeded same-build A/Bs with
         realistic event rates, and `--pseudo-ab N` measures it on a real A/A's pairs (below). Round 3's per-pair rules (a share
         10 points apart, a capped share 10 points apart, one side's timeouts 2 more, in ANY pair) fired on 15-99% of same builds.
         THE SHARE (design >= 2, pooled): per pair cand - base of the date jumps NOT quiet (design 3: overlapped by a peer jump or
         taken alone); the sum >= SHARE_MIN_EXCESS and the swap test (the pairs' signs flipped every way, one-sided) p < 1.5%.
         The other side's stopped turns are not counted (which side is stopped at a window's end is a coin flip).
         (design 3) THE SETTLE, VETO-ONLY: each turn's settles (`turn.settleMs`: arrive before the hand-over, done after the
         jump) are this side's page going quiet, a tail the rig settles away untimed that lands on the OTHER side's next jump.
         Per pair cand - base of settle-done p50 and p90, settle-ARRIVE p90 and the share of settles at SETTLE_CAP_MS (the page
         never went quiet); the mean over the pairs past t(0.99, df) * sd / sqrt(pairs) (sd the A/A's `settle|<metric>`, df its
         pairs - 1; else the pairs' own spread; at least SETTLE_FLOOR) is UNRESOLVED, and so is a side with no settle recorded.
         (design 3) THE TIMEOUTS (pooled): a turn whose wait ran the whole TURN_WAIT_MS ("did not answer in 45 s") waited out the
         other side's turn (counted from the date rows' stamps or rig-meta turns.why, the larger: a turn with no row counts too).
         Base giving up on a slow candidate jumps over its open turn, so BOTH rows leave the grade and the candidate's slowest
         turns are censored. Per pair base - cand; the sum >= TIMEOUT_MIN_EXCESS and the swap test p < 1.5%.
         THE DATE ORDER, A TRIPWIRE, NOT A GUARANTEE: per pair cand - base of each side's Hodges-Lehmann shift of log(ms) from its
         quiet jumps taken FIRST to those taken SECOND (the median of every pairwise log difference), the mean over the pairs
         (the pair is the block), past t(0.985, df) * sd / sqrt(pairs) (sd the A/A's `dateorder|hl`, df its pairs - 1; else the
         pairs' own, df pairs - 1; at least ORDER_FLOOR), is UNRESOLVED: the sign of one build's tail landing on the other's
         jumps. On the round-1 A/A's quiet jumps (12 a position, 12 pairs, at 5%) it saw a 40 ms shift on every second jump of one
         side 96% of the time on normal, 38% on slow; a tail on a few jumps it sees far less. The table prints its detectable
         effect. The settle and the timeouts are the checks that carry the weight.
         THE TURNS table (design 3) prints, per pair and side, the jumps, not quiet, alone, timeouts, the settle and the rig-meta
         turn facts (settleSec, settleCapped, waitSec); THE TRIPWIRES' BUDGET line names the split and what tripped.
         `--pseudo-ab N [--seed S]` (an A/A folder): N pseudo-A/Bs of the A/A's pairs, each pair's two sides swapped by a coin
         flip, each read as an A/B (the noise of the folder's device, mix and design on file); prints the false-MORE rate overall
         and per tripwire, and (THE GAIN BUDGET) the grade's own p50 / <=60 readings (grade_reads, #6593), and the full verdict's counts and false-ARM rate with its Wilson 95% interval. On a real A/A every MORE is a false one.
  THE CALIBRATED VETO (2026-12-27): the WORSE side is ONE family. Every reading that can make a NO-ARM (p50, p90, <=60 per
         trigger; the paired date; staged and wrong bars, core and other switches) is WORSE past c(k) * sqrt(a + b/k): sqrt(a + b/k) is
         that reading's own between-run spread, fitted (fit_var) to the mean squares of the A/A's pairs resampled with replacement
         into same-build runs of 4, 8, 16 and 24 pairs, sides coin-flipped (veto_draws): no sqrt(k) shrinkage assumed (`a` is the
         part more pairs do not average away). Each reading is read against the LARGER of that A/A spread and the run's own
         (veto_own: sd of its one-pair differences, centred, / sqrt(pairs)): the A/A's halves differ (calibrated on pairs 1-4, read on 5-8, the
         A/A spread alone made ~30% of same builds NO-ARM), and a run in a noisier stretch must be judged on its own noise. c(k) is
         one multiplier for the family, the 90% quantile of the run's worst reading in units of that spread (a max-statistic:
         VETO_FW = 10% family-wise whatever the readings' correlation), at least 1.645.
         The run's own spread can only turn a veto into "not shown", never into "within noise" (review #6616): a regression in some
         pairs only (or one that scales with each pair's level) widens the run's own spread by itself (x / own <= sqrt(k - 1) *
         sqrt(p / (1 - p)), 1.53 at 8 pairs and a quarter of them, under every c(k)). So a reading past cAA(k) * sqrt(a + b/k)
         (cAA: the same 90% max-statistic quantile against the A/A's spread alone, so ~10% of same builds cross it) but not WORSE
         reads UNRESOLVED ("this run is noisier than its A/A"; MORE, never an ARM): every ARM rests on the A/A's tolerance alone.
         p90 and the counts keep the swap test on top (past the calibrated tolerance AND swap p < 0.05 = WORSE; past it, not
         confirmed = UNRESOLVED); the legacy floors still hold under it (FLOOR, the share floor, PHL_FLOOR); the coarseness rules
         ("too coarse", "wide") read the veto's tolerance. Gains keep the A/A tolerance and THE GAIN BUDGET. Why: with a 95% tolerance
         per reading (~20 readings) same builds read some WORSE in 31% (normal) / 42% (slow) of 8-pair runs of the design-6 A/As and
         ~50% / 34% at 16, so good PRs were blocked a third of the time. The calibration lives in the noise entry's `veto` (c, the
         models, cAA, calibratedOn: run, pairs, mix, design, ks, draws, seed, refused when they are not the entry's own; heldOut: the 2-fold result of --calibrate-veto --cv); an entry without
         one (before 2026-12-27) still loads, reads the legacy tolerance and prints VETO NOT CALIBRATED (it can only over-veto).
  THE TYPED GAP (design 6, 2026-12-26; printed at design 5): a matched typed ticker (typed and scored on both sides of a pair)
         whose two switches were under TYPED_CLOSE_S apart was timed with the other build's request warming the server for the
         side that typed it second (design 5: the second typist painted faster within 4 s of the first, median ln -0.41 / -0.69 /
         -0.21 under 1 / 1-2 / 2-4 s on normal, -0.21 / -0.16 / -0.05 on slow; nothing past 4 s), and which side was second was
         whichever ran behind, not the slot. Design 6 spaces them in the rig (lib.mjs typedGap: 8 s from the peer's stamp) and the
         /charts stage takes its tickers by its window's length (the same tickers on both sides while both run every stage; the
         matched typed / typed rows share is printed beside the gap); past TYPED_CLOSE_MAX (and at least TYPED_CLOSE_MIN) of the matched typed steps still under
         TYPED_CLOSE_S apart, typed is UNRESOLVED (MORE, never an ARM). Design 6 reads only its own A/A (`<device>/all@6`).
         An --aa of design 6 prints the gap too, with each side's typed p50 of the rows that waited against the rest, and when
         the gap did not hold its WHOLE noise entry is REFUSED (exit 2, --write-noise writes nothing): the pair's sync failed.
  THE GAIN BUDGET (2026-12-27): an ARM needs ONE gain and no WORSE, and a run reads about 12 gain readings (p50 and <=60 of each
         graded trigger, the paired date in place of its p50), each past its tolerance in ~5% of same builds: --pseudo-ab of the
         design-6 A/As ARMed 14.0% (normal, Wilson 95% 10.9-17.7%, 400 runs) and 20.3% (slow, 16.6-24.5%) of same-build runs. So
         a gain past its tolerance counts only when its OWN test survives Holm's step-down at GAIN_ALPHA (5%) family-wise across
         every gain reading the run could count (past its tolerance or not; veto-only ones are not in the family): the pooled
         p50 / <=60 by the swap test in the gain direction (swap_gain_p: exact over the 2^k orientations, so with 8 pairs the
         smallest p is 1/256 and only a gain seen in essentially every pair survives 5% / 12), the paired date by its own t test
         (paired_gain_p: the A/A's `date|phl`, df n_e - 1). A gain past its tolerance that Holm does not confirm makes MORE (more
         pairs can confirm it), never an ARM. The WORSE side is not touched. Same builds then ARM 1.5% (normal, 0.7-3.2%) and
         2.8% (slow, 1.5-4.9%). THE COST: a real 10% date gain ARMs 15% (normal) / 23% (slow) of runs at 8 pairs, against 64% /
         48% before (and before it every one of those ARMs was a run with no WORSE: the gain was always past its tolerance).
         Both are capped by the WORSE side: a same build reads some WORSE (NO-ARM) in 31% (normal) / 42% (slow) of 8-pair runs and
         ~50% / 34% of 16-pair ones (the A/A tolerance shrinks with sqrt(k), the pooled spread does not), and a run with a 10% date
         gain is free of any WORSE / UNRESOLVED in only ~48% (slow, 8 pairs) / ~46% (16 pairs) of runs. At 16 pairs (projected:
         the A/A's pairs resampled) the budget confirms the date gain in 96-100% of those clean runs (ARM 44% normal / 45% slow,
         false ARM 0% / 2%), so no GAIN rule can reach 80% power until the WORSE side's family-wise false rate is cut (a
         separate, owner-level call: it loosens the veto). `verdictTolOnly` and `gainTolOnly` keep the old reading.
  THE RANGE PRESS'S FIRST PAINT (design 7, 2026-12-27): the move of its view (page-probe viewThere), never the store's rows arriving
         under the old view (design 6 timed an Origin press pending on a 60m pane there and scored the real move STAGED: Origin@60
         44 of 115 slow, 25 of 189 normal on master's own design-6 rows, one view change for the member); a watch's views are read
         in their order (lib.mjs viewSteps). The range rows' times and every staged count of the all mix are not design 6's, so
         DESIGN 7 IS NEVER AN ARM WITHOUT ITS OWN A/A (`<device>/all@7`): with none on file the A/B is MORE ("needs its A/A"),
         and design 6's noise is never read for it (load_noise keys by design). reclassify.mjs reads design-6 rows the design-7
         way, offline, and changes no verdict.
  ARM    only with no WORSE, no UNRESOLVED tail, count or asked trigger, and at least one GAIN confirmed by THE GAIN BUDGET.
  NO-ARM a WORSE, or no gain while the tolerance is tight enough to have seen one (<= 8 points of <=60, <= 15 ms p50).
  MORE   fewer than --min-pairs valid pairs, an UNRESOLVED tail or count, or no gain and no loss while the tolerance is
         still wider than that.
sd_d is the noise of ONE run against ONE run of the SAME build side by side on one runner: measured by an A/A run
(`--aa`, both sides one commit) and kept in noise.json beside this file, per device class. Without an entry the pairs'
own spread is used (t quantile * sd of the per-pair differences / sqrt(k)), and the table says so.

ALSO PRINTED, never in the rule: a bootstrap 90% interval of each pooled difference (pairs resampled); the MATCHED
switches (the same ticker by the same trigger on both sides of a pair: the median of cand - base); hangs, rig errors,
HTTP 429/503 answers and the requests a minute each browser sent.

Exit: 0 ARM, 1 NO-ARM (worse), 3 NO-ARM (no gain), 4 MORE, 2 nothing usable, 5 SMOKE (a pair.json says `smoke`: never graded, never
noise, whatever is asked; round 7). `--aa` exits 0 once it measured a noise.
Standard library only.
"""
from __future__ import annotations

import functools
import glob
import json
import math
import os
import random
import re
import sys

TRIGGERS = ("typed", "click", "arrow")
#: graded when every valid pair holds MIN_EXTRA scored switches of it on both sides (THE OTHER TRIGGERS above)
EXTRA = ("tf", "date", "range")
DATED = ("date", "range")
MIN_EXTRA = 8
SIDES = ("base", "cand")
#: the smallest tolerance (ms of p50 and p90, points of <=60) of an other trigger, and of a core trigger read on the pairs' own
#: spread: below it a 1-2 ms rounding move would decide (c-r3n's tf p50 tolerance was 0.73 ms). A real move of 4-5 ms is past it.
#: FLOOR['le60'] also caps THE SHARE FLOOR (share_floor) of the core three's <=60 under an A/A (an A/A of a ~0% share measures sd_d 0)
FLOOR = {"p50": 3.0, "p90": 3.0, "le60": 2.0}
#: valid pairs a mix-all A/B needs (plan_ab.py refuses fewer asked)
MIN_PAIRS_ALL = 8
#: the rig design of each mix (pair.py MIX_DESIGN, held to this by the self-check): THE RIG DESIGN above
DESIGN = {"core": 2, "all": 7}
#: (design >= 7) THE RANGE PRESS'S FIRST PAINT: from this design an A/B of the all mix is never an ARM without an A/A of its own design
OWN_AA_FROM = 7
#: (design >= 6) THE TYPED GAP (lib.mjs typedGap, DESIGN 6): a matched typed step (one ticker typed, scored, on both sides of a pair)
#: whose two switches are under TYPED_CLOSE_S apart was timed with the peer's request warming the server for the side that typed it
#: second (design 5: second over first median ln -0.41 / -0.69 / -0.21 under 1 / 1-2 / 2-4 s on normal, nothing past 4 s). Past
#: TYPED_CLOSE_MAX of a run's matched typed steps so close, typed is UNRESOLVED (never an ARM). Design 5 printed: c-d5w 44%, c-d5n 66%
TYPED_CLOSE_S = 4.0
TYPED_CLOSE_MAX = 0.05
#: (review F5) and at least this many close steps: one close step of a few matched ones is a race, not the gap failing
TYPED_CLOSE_MIN = 2
#: (design >= 6, review F2) an --aa readout: a typed row whose gap waited more than this (ms) sat idle before its switch
TYPED_WAITED_MS = 500
#: (design >= 2) the share of a side's date jumps that may be ALONE (no turn with the other side) before its dates are not graded
TURN_ALONE_MAX = 0.25
#: THE TRIPWIRES' ONE BUDGET (design >= 2, round 4): the chance a same-build A/B comes out MORE from any of them, at most ALPHA_TOTAL,
#: split by Bonferroni: the settle (one test of SETTLE_METRICS, ALPHA["settle"] / 4 each, one-sided), the date order (two-sided),
#: the pooled share and the pooled timeouts (one-sided, the candidate's favour), and (design >= 4, round 5) the cross-warm share
#: (one-sided, the candidate's favour). The 25% turns gate and the range plan are gates, not in the budget
ALPHA_TOTAL = 0.10
ALPHA = {"settle": 0.03, "order": 0.03, "share": 0.0125, "timeouts": 0.0125, "warm": 0.015}
#: (design >= 2) THE SHARE, pooled: the candidate's not-quiet jumps over base's, as EVENTS (round 5, R4-2), at least this many more
#: (and the one-sided binomial test at ALPHA["share"]) before it is UNRESOLVED
SHARE_MIN_EXCESS = 3
#: (round 5, R4-2) the events a pair adds to a side's count at most: events cluster in a session, so one pair's run is capped and
#: the excess must come from at least 2 pairs (6 + 0 one pair: P = 1/64, over ALPHA["share"]); 2 pairs of 5 fire (P = 1/1024)
EVENT_CAP = 6
#: (design >= 4) THE CROSS-WARM SHARE: at least this many more of the candidate's quiet date jumps than expected found a window the
#: peer had asked the server for first (and the pair-stratified Mantel-Haenszel test at ALPHA["warm"], one-sided)
WARM_MIN_EXCESS = 3
#: two-sided 95% t quantiles by degrees of freedom, every df to 30 (the date ORDER check: the gap may move either way)
T975 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228, 11: 2.201, 12: 2.179, 13: 2.160,
        14: 2.145, 15: 2.131, 16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093, 20: 2.086, 21: 2.080, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.060,
        26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042}
Z975 = 1.96
#: the one-sided 80% normal quantile (the date order's detectable effect: 80% power at two-sided 95%)
Z80 = 0.842
#: the fewest quiet date jumps of each order (first, second) a side needs for its second-minus-first gap
ORDER_MIN = 4
#: the date order's smallest tolerance, in log(ms) (3%)
ORDER_FLOOR = 0.03
#: (design >= 3) sweep.mjs's SETTLE_CAP_MS and TURN_WAIT_MS (held to it by the rail): a settle at the cap did not see a quiet page;
#: a turn whose wait ran the whole TURN_WAIT_MS gave up on the other side
SETTLE_CAP_MS = 8000
TURN_WAIT_MS = 45000
#: the settle's smallest tolerance (ms of settle-done p50 / p90 and settle-arrive p90, points of the capped share): settlePage polls
#: every 100 ms
SETTLE_FLOOR = {"p50": 100.0, "p90": 100.0, "arrive90": 100.0, "capped": 2.0}
SETTLE_METRICS = ("p50", "p90", "arrive90", "capped")
#: (design >= 3) THE TIMEOUTS, pooled: base's turns that waited out the candidate's over the reverse, summed over the pairs, at
#: least this many (and confirmed by the swap test at ALPHA["timeouts"]) before it is UNRESOLVED
TIMEOUT_MIN_EXCESS = 3
METRICS = ("p50", "p90", "le60")
MIN_ROWS = 60
MIN_PER_TRIGGER = 15
GOAL_LE60 = 8.0      # points of <=60 share
GOAL_P50 = 15.0      # ms
Z95 = 1.645
SWAP_ALPHA = 0.05    # the swap test's one-sided level for a p90 WORSE
SWAP_MIN_PAIRS = 5   # 2^-k must be below SWAP_ALPHA: with 4 pairs the smallest possible p is 1/16
SWAP_EXACT_MAX = 10  # every orientation up to 10 pairs (1024); past that SWAP_DRAWS random ones
SWAP_DRAWS = 4000
#: THE GAIN BUDGET (2026-12-27): the family-wise level of the gains an ARM may rest on (Holm across the run's countable gain readings)
GAIN_ALPHA = 0.05
#: THE CALIBRATED VETO (2026-12-27): the family-wise level of a same build's WORSE (any veto reading, one run), the pair counts the
#: calibration measures, its resampled pseudo-runs per pair count and its seed. VETO_VERSION is the noise entry's `veto` format
VETO_FW = 0.10
VETO_KS = (4, 8, 16, 24)
VETO_DRAWS = 2000   # (review #6616: at 400, c(k) moved by sd ~0.05-0.08 between seeds; it runs once per A/A)
VETO_SEED = 23
VETO_VERSION = 1
#: the pooled counts read as a SUM over k runs (their tolerance grows with sqrt(k)), and each one's smallest tolerance
COUNTS = ("staged", "wrongBar", "stub")
COUNT_FLOOR = {"staged": 0.0, "wrongBar": 2.0, "stub": 0.0}
#: one-sided 95% t quantiles by degrees of freedom (k - 1), for the pairs' own spread
T95 = {1: 6.314, 2: 2.920, 3: 2.353, 4: 2.132, 5: 2.015, 6: 1.943, 7: 1.895, 8: 1.860, 9: 1.833, 10: 1.812, 11: 1.796, 12: 1.782, 15: 1.753, 20: 1.725, 30: 1.697}
HERE = os.path.dirname(os.path.abspath(__file__))


def pct(a, p):
    a = sorted(a)
    if not a:
        return None
    k = (len(a) - 1) * p / 100
    f = int(k)
    c = min(f + 1, len(a) - 1)
    return a[f] + (a[c] - a[f]) * (k - f)


def t95(df):
    if df <= 0:
        return float("inf")
    for d in sorted(T95):
        if df <= d:
            return T95[d]
    return Z95


def read_rows(path):
    rows = []
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        rows.append(json.loads(line))
                    except ValueError:
                        pass
    except OSError:
        return None
    return rows


def scored_any(r):
    """a timed switch, quiet or not"""
    return r.get("surface") == "charts" and not r.get("prof") and not r.get("trace") and r.get("ms") is not None and on_board(r)


def scored(r):
    """a timed switch that is graded: (design >= 2, mark_quiet) never a date jump that was not quiet"""
    return scored_any(r) and not r.get("_ungraded")


def on_board(r):
    """a row of the board its trigger is read on: date and range are the range board's, every other trigger the /charts board's
    (the range board's own clicks and timeframe presses, `board: range`, are counted apart, never timed with the core)"""
    return r.get("trigger") in DATED or r.get("board", "charts") == "charts"


def charts_of(rows):
    return [c for r in rows if r.get("surface") == "charts" and r.get("trigger") in TRIGGERS and r.get("ms") is not None for c in (r.get("charts") or [])]


def is_stub(c):
    return any(x.get("why") == "forming" and x.get("tail") is None and x.get("dev") is not None for x in (c.get("join") or []))


def wrong_kinds(sw):
    """{kind: switches} of the wrong-bar switches (checks.c false): each kind of difference lib.mjs compareBars names (its
    digits read as N), a wrong session, or "not recorded"; a switch counts once per kind, so the kinds can add up to more
    than wrongBar. (2026-12-25: c-r3n's 1274 were 1270 of one rig kind, "behind the server", on a half day.)"""
    out = {}
    for r in sw:
        if (r.get("checks") or {}).get("c") is not False:
            continue
        ks = set()
        for ch in r.get("charts") or []:
            if ch.get("wrongSession"):
                ks.add("wrong session")
            ks.update(k for k, n in ((ch.get("mism") or {}).get("kinds") or {}).items() if k != "rounding" and n)
        for k in ks or {"not recorded"}:
            out[k] = out.get(k, 0) + 1
    return dict(sorted(out.items(), key=lambda kv: (-kv[1], kv[0])))


def metrics(rows):
    """One run's (or one pooled side's) numbers; None when a trigger has too few scored switches."""
    out, by = {}, {t: [] for t in TRIGGERS}
    for r in rows:   # (one pass, each row's scored() once: the self-check and the farms spend most of their time here)
        if r.get("trigger") in by and scored(r):
            by[r["trigger"]].append(r["ms"])
    for t in TRIGGERS:
        ms = by[t]
        if not ms:
            return None
        out[t] = {"n": len(ms), "p50": pct(ms, 50), "p90": pct(ms, 90), "le60": 100.0 * sum(m <= 60 for m in ms) / len(ms)}
    C = charts_of(rows)
    out["staged"] = sum(1 for c in C if c.get("staged"))
    out["stub"] = sum(1 for c in C if is_stub(c))
    out["devStaged"] = sum(1 for c in C if c.get("staged") and c.get("painted") == "device")
    sw = [r for r in rows if r.get("surface") == "charts" and r.get("trigger") in TRIGGERS]
    out["hang"] = sum(1 for r in sw if r.get("status") == "hang" or any(c.get("hang") for c in (r.get("charts") or [])))
    out["wrongBar"] = sum(1 for r in sw if (r.get("checks") or {}).get("c") is False)
    out["wrongKinds"] = wrong_kinds(sw)
    out["rigError"] = sum(1 for r in sw if r.get("status") == "rig-error")
    out["void"] = sum(1 for r in sw if r.get("status") == "void")
    out["switches"] = len(sw)
    return out


def other_switch(r):
    """a switch the core counts do not hold: another trigger, or any row of the range board"""
    return r.get("surface") == "charts" and (r.get("trigger") not in TRIGGERS or r.get("board", "charts") != "charts")


def metrics_ext(rows, extra=(), other=False):
    """metrics() of the /charts board's rows, plus each of the other triggers `extra` where it has a scored switch, plus (other)
    the counts of the other switches as xstaged / xstub / xwrongBar (THE OTHER TRIGGERS)."""
    out = metrics([r for r in rows if r.get("board", "charts") == "charts"])
    if out is None:
        return None
    by = {t: [] for t in extra}
    for r in rows:
        if r.get("trigger") in by and scored(r):
            by[r["trigger"]].append(r["ms"])
    for t in extra:
        ms = by[t]
        if ms:
            out[t] = {"n": len(ms), "p50": pct(ms, 50), "p90": pct(ms, 90), "le60": 100.0 * sum(m <= 60 for m in ms) / len(ms)}
    if other:
        sw = [r for r in rows if other_switch(r)]
        C = [c for r in sw if r.get("ms") is not None for c in (r.get("charts") or [])]
        out["xstaged"] = sum(1 for c in C if c.get("staged"))
        out["xstub"] = sum(1 for c in C if is_stub(c))
        out["xwrongBar"] = sum(1 for r in sw if (r.get("checks") or {}).get("c") is False)
    return out


def mix_of(pairs):
    """the trigger mix of the run (pair.json `mix`; a pair from before the mix: core)"""
    return "all" if any(p["meta"].get("mix") == "all" for p in pairs) else "core"


def design_of(pairs):
    """the rig design of the run's pairs (pair.json `design`; none: 1), or None when its pairs are of two designs"""
    ds = {int(p["meta"].get("design") or 1) for p in pairs if not p.get("noMeta")}
    return None if len(ds) > 1 else (ds.pop() if ds else 1)


def noise_key(device, mix, design=1):
    """noise.json's entry of a device, mix and rig design: the bare device is core (every entry before the mix), <device>/<mix>
    design 1 of another mix, <device>/<mix>@<design> a later design"""
    return device if mix == "core" and design == 1 else f"{device}/{mix}" if design == 1 else f"{device}/{mix}@{design}"


def design_stamp_why(pairs):
    """(design 7, review of #6608) why a run's pair.json design (pair.py MIX_DESIGN) and the design its sweeps stamped (lib.mjs TURN_DESIGN in
    rig-meta `turns` / `rangePlan`, the all mix) disagree, or None: a checkout mixing one design's probe with another's pair.py is never
    graded as either. A side without a stamp (the core mix, designs before 3) is not compared."""
    bad = []
    for p in pairs:
        if p.get("noMeta"):
            continue
        d = int(p["meta"].get("design") or 1)
        for s in SIDES:
            m = side_meta(p, s)
            for k in ("turns", "rangePlan"):
                x = (m.get(k) or {}).get("design") if isinstance(m.get(k), dict) else None
                if x is not None and int(x) != d:
                    bad.append(f"pair {p['n']} {s} {k} {x}")
    return f"pair.json says design {sorted({int(p['meta'].get('design') or 1) for p in pairs if not p.get('noMeta')})} but the sweep stamped another ({', '.join(bad[:4])})" if bad else None


def design_of_pair(p):
    return int(p["meta"].get("design") or 1)


def is_quiet(r, design):
    """a date jump taken in a turn with nothing of the other side's over it: design 3 the stamp AFTER the jump (`turn.quiet`,
    the peer's jump intervals read back), design 2 the stamp before it (`quiet.alone` false)"""
    if design >= 3:
        t = r.get("turn")
        return isinstance(t, dict) and t.get("quiet") is True
    q = r.get("quiet")
    return isinstance(q, dict) and q.get("alone") is False


def first_of(r, design):
    """(a quiet date jump) did this side jump first in its turn"""
    x = r.get("turn") if design >= 3 else r.get("quiet")
    return bool((x or {}).get("first"))


def mark_quiet(pairs):
    """(design >= 2) the date jumps that were not quiet are not GRADED (scored() leaves them out: their times, MIN_EXTRA's count,
    the swap test, the A/A's noise), while every count (staged, stub, wrong bars) still holds them. Idempotent."""
    for p in pairs:
        d = design_of_pair(p)
        if d < 2:
            continue
        for s in SIDES:
            for r in p[s]:
                if r.get("trigger") == "date" and scored_any(r) and not is_quiet(r, d):
                    r["_ungraded"] = True


def t975(df):
    """the two-sided 95% t quantile (df past 30: 30's, a little wide)"""
    return float("inf") if df <= 0 else T975.get(df, T975[30])


def _betacf(a, b, x):
    """the continued fraction of the regularized incomplete beta (Numerical Recipes betacf)"""
    qab, qap, qam, c, d = a + b, a + 1.0, a - 1.0, 1.0, 1.0 - (a + b) * x / (a + 1.0)
    d = 1.0 / (d if abs(d) > 1e-300 else 1e-300)
    h = d
    for m in range(1, 300):
        m2 = 2 * m
        for aa in (m * (b - m) * x / ((qam + m2) * (a + m2)), -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))):
            d = 1.0 + aa * d
            d = 1.0 / (d if abs(d) > 1e-300 else 1e-300)
            c = 1.0 + aa / c
            c = c if abs(c) > 1e-300 else 1e-300
            h *= d * c
            last = d * c
        if abs(last - 1.0) < 1e-12:
            break
    return h


def t_cdf(x, df):
    """P(T <= x) of Student's t with df degrees of freedom"""
    if x == 0:
        return 0.5
    z = df / (df + x * x)
    lb = math.lgamma(df / 2 + 0.5) - math.lgamma(df / 2) - math.lgamma(0.5)
    front = math.exp(lb + (df / 2) * math.log(z) + 0.5 * math.log(1 - z))
    ib = front * _betacf(df / 2, 0.5, z) / (df / 2) if z < (df / 2 + 1) / (df / 2 + 0.5 + 2) else 1 - front * _betacf(0.5, df / 2, 1 - z) / 0.5
    return 1 - 0.5 * ib if x > 0 else 0.5 * ib


@functools.lru_cache(maxsize=None)
def t_q(p, df):
    """the p quantile (p > 0.5) of Student's t with df degrees of freedom (inf without one), by bisection on t_cdf"""
    if df <= 0:
        return float("inf")
    lo, hi = 0.0, 1e4
    for _ in range(200):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if t_cdf(mid, df) < p else (lo, mid)
    return (lo + hi) / 2


def side_turns(p, s):
    """(design >= 3) the side's rig-meta turn facts (pair.json sides.<side>.meta.turns), {} without them"""
    return ((((p["meta"].get("sides") or {}).get(s) or {}).get("meta") or {}).get("turns")) or {}


def stamps_of(rows):
    """(design >= 3) the turn stamps of a side's date rows, one per timed date jump (quiet or not, scored or not)"""
    return [r["turn"] for r in rows if r.get("surface") == "charts" and r.get("trigger") == "date" and isinstance(r.get("turn"), dict)]


def not_quiet_share(p, s):
    """(design >= 2) (not quiet, of) a side's date jumps, or None without one. Design 3 counts as not quiet, beside the jumps a
    peer jump overlapped, a jump taken ALONE (`turn.alone`: the peer gone, left, timed out). (Round 4: the turns the PEER was
    stopped at are no longer added: which side is stopped at a window's end is a coin flip, not the build)"""
    d = design_of_pair(p)
    dates = [r for r in p[s] if scored_any(r) and r.get("trigger") == "date"]
    if not dates:
        return None
    return (sum(1 for r in dates if not is_quiet(r, d) or (d >= 3 and (r.get("turn") or {}).get("alone"))), len(dates))


def binom_tail(b, n):
    """P(Bin(n, 1/2) >= b), exact"""
    if b <= 0:
        return 1.0
    return sum(math.comb(n, j) for j in range(b, n + 1)) / 2.0 ** n if n else 1.0


def event_excess(counts, alpha, min_excess, cap=None):
    """THE POOLED RULE, by EVENTS (round 5, R4-2; it replaces round 4's swap of the pairs' signs, which needed 7 of 8 pairs to carry
    the excess): counts are per pair (fav, other), fav the side whose events favour the candidate. Under one build each event falls
    on either side with chance 1/2; a pair adds at most `cap` (EVENT_CAP) to each side, so one session's run cannot fire alone.
    UNRESOLVED when b - c >= min_excess AND P(Bin(b + c, 1/2) >= b) < alpha, one-sided. (fired, b, c, p)"""
    cap = EVENT_CAP if cap is None else cap
    b = sum(min(cap, f) for f, _o in counts)
    c = sum(min(cap, o) for _f, o in counts)
    pv = binom_tail(b, b + c)
    return (b - c >= min_excess and pv < alpha), b, c, pv


def event_detectable(alpha, min_excess, cap=None):
    """the smallest excess the event rule fires on at all (the other side at 0): b with 2^-b < alpha and b >= min_excess, and the
    fewest pairs it must come from (EVENT_CAP a pair)"""
    cap = EVENT_CAP if cap is None else cap
    b = max(min_excess, 1)
    while binom_tail(b, b) >= alpha:
        b += 1
    return b, -(-b // cap)


def share_why(pairs):
    """(design >= 2) THE SHARE, pooled (round 4): why the candidate's date jumps were NOT quiet more often than base's across the
    pairs, or None (its contended jumps leave the grade: a late or slow side makes the other's turns overlap). Per pair cand - base
    of the not-quiet count, as events (event_excess, EVENT_CAP a pair) at ALPHA["share"], at least SHARE_MIN_EXCESS"""
    counts, cells = [], []
    for p in pairs:
        if design_of_pair(p) < 2:
            continue
        b, c = not_quiet_share(p, "base"), not_quiet_share(p, "cand")
        if b and c:
            counts.append((c[0], b[0]))
            cells.append(f"{p['n']} {c[0]}/{c[1]} vs {b[0]}/{b[1]}")
    fired, nb, nc, pv = event_excess(counts, ALPHA["share"], SHARE_MIN_EXCESS)
    return (f"the candidate's date jumps were NOT quiet (overlapped or alone) {nb} times against base's {nc} over the pairs (at most {EVENT_CAP} a pair; "
            f"binomial p {pv:.4f} < {ALPHA['share']}; pair cand vs base: {'; '.join(cells)}): how often a side is contended is itself something the candidate can cause") if fired else None


def hl_log(one, two):
    """the Hodges-Lehmann shift of log(ms) from `one` to `two`: the median of every log(b) - log(a). Robust (a 3 s jump moves it
    no more than any jump above the median) and it uses every jump, where a p50 of 12 heavy-tailed jumps throws most away"""
    lg = lambda x: math.log(max(1.0, x))  # noqa: E731
    return pct([lg(b) - lg(a) for a in one for b in two], 50)


def order_gaps(pairs):
    """(design >= 2) per pair, cand - base of each side's quiet date jumps' shift jumping SECOND vs jumping FIRST (hl_log: log(ms),
    so 0.10 = the second ~10% slower): a build whose tail lands on the other side's next jump moves this (cross-billing). [d, ...]
    over the pairs where both sides have ORDER_MIN of each. (2026-12-25 round 3: the p50 gap it replaces had 25% power at 40 ms
    on the round-1 A/A's quiet jumps, normal, 12 pairs; this one 96%; slow 8% / 38%)"""
    out = []
    for p in pairs:
        d = design_of_pair(p)
        if d < 2:
            continue
        gap = {}
        for s in SIDES:
            q = [r for r in p[s] if scored(r) and r.get("trigger") == "date"]
            one, two = [r["ms"] for r in q if first_of(r, d)], [r["ms"] for r in q if not first_of(r, d)]
            gap[s] = hl_log(one, two) if len(one) >= ORDER_MIN and len(two) >= ORDER_MIN else None
        if gap["base"] is not None and gap["cand"] is not None:
            out.append(gap["cand"] - gap["base"])
    return out


def settle_of(rows):
    """(design >= 3) a side's settles, from its date rows' stamps: settle-done (the jump's own tail, settled away untimed) p50 and
    p90 and settle-ARRIVE p90 (the range presses' tail before the hand-over) in ms, the share (%) of its settles, arrival and done,
    at SETTLE_CAP_MS (the page never went quiet), and n; None without"""
    S = [t["settleMs"] for t in stamps_of(rows) if isinstance(t.get("settleMs"), dict)]
    if not S:
        return None
    done = [float(x.get("done") or 0) for x in S]
    arrive = [float(x.get("arrive") or 0) for x in S]
    # (round 4) the times are read on the settles UNDER the cap: a capped settle is counted by `capped` alone, and a p90 taken over
    # them saturates at the cap once 10% are capped (both sides 8000 in an A/A, sd 0, then any A/B pair a little under it fires)
    under = lambda v: [x for x in v if x < SETTLE_CAP_MS]  # noqa: E731
    return {"n": len(S), "p50": pct(under(done), 50), "p90": pct(under(done), 90), "arrive90": pct(under(arrive), 90),
            "capped": 100.0 * sum(v >= SETTLE_CAP_MS for v in done + arrive) / (2 * len(S))}


def settle_diffs(pairs):
    """(design >= 3) per pair with both sides' settles: cand - base of each SETTLE_METRICS. {metric: [d, ...]}"""
    out = {m: [] for m in SETTLE_METRICS}
    for p in pairs:
        if design_of_pair(p) < 3:
            continue
        b, c = settle_of(p["base"]), settle_of(p["cand"])
        if b and c:
            for m in SETTLE_METRICS:
                if b[m] is not None and c[m] is not None:   # (every settle of a side capped: its times are not read)
                    out[m].append(c[m] - b[m])
    return out


def timed_out(t):
    """(design >= 3) did this turn give up on the other side after the whole TURN_WAIT_MS (`why`: the other side did not answer
    in 45 s): this side waited out the other's turn. A lost side's one look (`... in 0 s`) is not one: it follows one"""
    m = re.search(r"did not answer in (\d+) s", str(t.get("why") or ""))
    return bool(m and int(m.group(1)) * 1000 >= TURN_WAIT_MS)


def timeouts_of(rows):
    return sum(1 for t in stamps_of(rows) if timed_out(t))


def timeouts_side(p, s):
    """(design >= 3) a side's turns that waited out the other's: the larger of its date rows' count and rig-meta turns.why's (a turn
    whose jump wrote no row, no date box, is counted only there)"""
    meta = sum(int(n or 0) for w, n in (side_turns(p, s).get("why") or {}).items() if timed_out({"why": w}))
    return max(timeouts_of(p[s]), meta)


def timeouts_why(pairs):
    """(design >= 3) THE TIMEOUTS, pooled (round 4): why base waited out the candidate's turns more often than the reverse across the
    pairs, or None. Base giving up on a slow candidate jumps over the candidate's open turn: both rows leave the grade, so the
    candidate's SLOWEST turns are censored. Per pair (base's, the candidate's), the candidate's favour first; as events (event_excess,
    EVENT_CAP a pair) at ALPHA["timeouts"], at least TIMEOUT_MIN_EXCESS. (The reverse, the candidate waiting out base, censors
    base's slowest: never an ARM it did not earn)"""
    counts, cells = [], []
    for p in pairs:
        if design_of_pair(p) < 3:
            continue
        b, c = timeouts_side(p, "base"), timeouts_side(p, "cand")
        counts.append((b, c))
        cells.append(f"{p['n']} {b} vs {c}")
    fired, nb, nc, pv = event_excess(counts, ALPHA["timeouts"], TIMEOUT_MIN_EXCESS)
    return (f"base waited the whole {TURN_WAIT_MS // 1000} s for the candidate's turn {nb} times against the reverse's {nc} over the pairs "
            f"(at most {EVENT_CAP} a pair; binomial p {pv:.4f} < {ALPHA['timeouts']}; pair base vs cand: {'; '.join(cells)}): the candidate's slowest turns leave the grade") if fired else None


def cross_warm(r):
    """(design >= 4) did this date row find a window the peer had asked the server for first (`turn.windows.peerFirst`)"""
    return bool(((r.get("turn") or {}).get("windows") or {}).get("peerFirst"))


def warm_counts(p):
    """(design >= 4) per side (cross-warmed, quiet date rows with a cross-warm stamp), and by position (first, second) both sides"""
    out = {}
    for s in SIDES:
        rows = [r for r in p[s] if scored(r) and r.get("trigger") == "date" and isinstance((r.get("turn") or {}).get("windows"), dict)
                and not ((r.get("turn") or {}).get("windows") or {}).get("askedError")]   # (R5-5: a jump whose asked() threw is not cold: apart)
        out[s] = (sum(1 for r in rows if cross_warm(r)), len(rows))
        out[s + "Pos"] = {pos: (sum(1 for r in rows if bool((r.get("turn") or {}).get("first")) == (pos == "first") and cross_warm(r)),
                                sum(1 for r in rows if bool((r.get("turn") or {}).get("first")) == (pos == "first"))) for pos in ("first", "second")}
    return out


def asked_errors(p, s):
    """(design >= 4, R5-5) a side's date rows whose asked() threw: their windows are unknown, counted apart from the warm share"""
    return sum(1 for r in p[s] if r.get("trigger") == "date" and ((r.get("turn") or {}).get("windows") or {}).get("askedError"))


def touch_cells(p, s):
    """(design >= 4, R5-5) of a side's quiet date jumps by position: (touched the server, of), and the p50 ms of the cold ones (no
    window the peer asked for first) and the warm ones (peerFirst)"""
    out = {}
    for pos in ("first", "second"):
        rows = [r for r in p[s] if scored(r) and r.get("trigger") == "date" and isinstance((r.get("turn") or {}).get("windows"), dict)
                and bool((r.get("turn") or {}).get("first")) == (pos == "first")]
        touched = sum(1 for r in rows if ((r["turn"]["windows"]).get("asked") or 0) > 0)
        cold = [r["ms"] for r in rows if r.get("ms") is not None and not cross_warm(r)]
        warm = [r["ms"] for r in rows if r.get("ms") is not None and cross_warm(r)]
        out[pos] = {"touched": touched, "n": len(rows), "coldP50": pct(cold, 50) if cold else None, "coldN": len(cold), "warmP50": pct(warm, 50) if warm else None, "warmN": len(warm)}
    return out


#: (design >= 5, review R5-4) THE PAIRED DATE ESTIMATOR, `date|phl`: the fewest matched steps a stratum (who went first) needs in a
#: pair, its smallest tolerance in log(ms), and its one-sided level (the date p50's: 95%)
PHL_MIN_STRATUM = 4
PHL_FLOOR = 0.02
PHL_Q = 0.95
#: (design >= 5, round 7, review R6-1) THE BOOT AND THE PLAN'S MISSES, a gate on date and range (never in the budget): a side that
#: booted with a dialog open, list rows covered, or no boot check read; a planned ticker it could not click because the list was
#: covered, not hittable or empty; or two sides whose plan misses differ by more than MISS_GAP_MAX (a candidate that changes the
#: list drives other steps on its unpaired rows: p90 and <=60 are read on them, even though the matched estimator is safe)
BAD_MISSES = ("covered", "not hittable", "no list rows")
MISS_GAP_MAX = 2


def hl1(xs):
    """the one-sample Hodges-Lehmann estimate: the median of the Walsh averages (x_i + x_j) / 2, i <= j"""
    w = sorted((xs[i] + xs[j]) / 2.0 for i in range(len(xs)) for j in range(i, len(xs)))
    n = len(w)
    return (w[n // 2] if n % 2 else (w[n // 2 - 1] + w[n // 2]) / 2.0) if n else None


def wrong_bar(r):
    """a switch whose drawn candles are unlike the server's (lib.mjs compareBars: `checks.c` false)"""
    return (r.get("checks") or {}).get("c") is False


def phl_steps(p, drop_wrong=False):
    """(design >= 5) a pair's MATCHED date steps: a base row and a cand row with equal (plan, sym, date), both scored (quiet),
    shown, with ms; the first row of a key on each side. [(x = ln cand - ln base, who went first: 'cand' | 'base')]; a step both or
    neither side stamped first is dropped. `drop_wrong` (round 9, review guard a): also a step where EITHER side drew wrong bars"""
    def first_rows(s):
        out = {}
        for r in p[s]:
            if r.get("trigger") != "date" or not scored(r) or r.get("status") != "shown" or r.get("ms") is None or r.get("plan") is None:
                continue
            out.setdefault((r.get("plan"), r.get("sym"), r.get("date")), r)
        return out
    B, C = first_rows("base"), first_rows("cand")
    steps = []
    for key, c in C.items():
        b = B.get(key)
        if b is None or (drop_wrong and (wrong_bar(b) or wrong_bar(c))):
            continue
        cf, bf = bool((c.get("turn") or {}).get("first")), bool((b.get("turn") or {}).get("first"))
        if cf == bf:
            continue
        steps.append((math.log(max(c["ms"], 1)) - math.log(max(b["ms"], 1)), "cand" if cf else "base"))
    return steps


def phl_strata(p, drop_wrong=False):
    """(design >= 5) a pair's two strata of matched steps: (HL(cand first), HL(base first)), or None under PHL_MIN_STRATUM in one"""
    st = phl_steps(p, drop_wrong)
    C = [x for x, f in st if f == "cand"]
    Bf = [x for x, f in st if f == "base"]
    if len(C) < PHL_MIN_STRATUM or len(Bf) < PHL_MIN_STRATUM:
        return None
    return hl1(C), hl1(Bf)


def phl_pair(p, drop_wrong=False):
    """(design >= 5) e_p = (HL(cand first) + HL(base first)) / 2, or None under PHL_MIN_STRATUM steps in a stratum. The mean of the
    two strata cancels any additive position effect (a warm server, a settled CPU, the order)"""
    h = phl_strata(p, drop_wrong)
    return None if h is None else (h[0] + h[1]) / 2.0


def pos_pair(p):
    """(design >= 5, round 7, review R6-3) d_p = (HL(base first) - HL(cand first)) / 2 on the same matched steps. With x = ln cand -
    ln base, a step the candidate jumped first reads delta - pi_b (base paid its second-jump penalty), one base jumped first
    delta + pi_c, so e_p = delta + (pi_c - pi_b) / 2 and d_p = (pi_c + pi_b) / 2: the two sides' second-jump penalties, with the
    matched steps' noise and no step cost. Its A/A MEAN is the same build's penalty (real, not 0); THE POSITION RULE reads an A/B
    whose mean moved off it: one side's second jumps billed differently, whichever side moved"""
    h = phl_strata(p)
    return None if h is None else (h[1] - h[0]) / 2.0


def phl_reading(pairs, noise, base_median=None, drop_wrong=False):
    """(design >= 5) THE PAIRED DATE ESTIMATOR across the pairs (review R5-4): E = the mean of e_p over the pairs read; tolerance
    t(PHL_Q, df) * s / sqrt(k), s the A/A's `date|phl` (df n_e - 1: the A/A pairs that YIELDED an e_p, round 7 R6-4a) else sd(e_p)
    (df k - 1), at least PHL_FLOOR. WORSE above, GAIN below its negative (veto-only until an A/A of `date|phl` is on file). Prints E
    in % and ms, the detectable effect, and the slot term (slot 2 - slot 1 of e_p). THE SLOT BOUND (round 7, R6-4b), for ANY k: with
    the pairs read unbalanced between the candidate's slots (imbalance = |n cand slot 2 - n cand slot 1|), E carries about
    slot * imbalance / k of the slot's effect; past tol / 2 it is never an ARM. On an unbalanced set the slot term itself carries
    delta * imbalance / k, so it is a BOUND on the slot's share, not a pure slot reading"""
    es, slot_terms, n_slot = [], [], {1: 0, 2: 0}
    for p in pairs:
        if design_of_pair(p) < 5:
            continue
        e = phl_pair(p, drop_wrong)
        if e is None:
            continue
        es.append(e)
        cs = (p["meta"].get("slots") or {}).get("cand")
        if cs in (1, 2):
            slot_terms.append(e if cs == 2 else -e)
            n_slot[cs] += 1
    if len(es) < 2:
        return None
    k = len(es)
    E = sum(es) / k
    sdn, n_e = aa_phl(noise)
    if sdn is not None:
        df, spread, src = max(1, n_e - 1), sdn, "aa"
    else:
        df, spread, src = k - 1, (sd(es) if sd(es) is not None else float("inf")), "pairs"
    q = t_q(PHL_Q, df)
    tol = max(PHL_FLOOR, q * spread / math.sqrt(k))
    det = max(tol, (q + Z80) * spread / math.sqrt(k))
    pc = lambda x: None if math.isinf(x) else round(100.0 * (math.exp(x) - 1), 1)  # noqa: E731
    slot = sum(slot_terms) / len(slot_terms) if slot_terms else None
    imb = abs(n_slot[2] - n_slot[1])
    bias = None if slot is None else abs(slot) * imb / k
    return {"E": round(E, 4), "pct": pc(E), "ms": None if base_median is None else round((math.exp(E) - 1) * base_median, 1),
            "tol": None if math.isinf(tol) else round(tol, 4), "tolPct": pc(tol), "detectablePct": pc(det), "pairs": k, "perPair": [round(x, 4) for x in es],
            "from": src, "df": df, "vetoOnly": sdn is None, "slotTerm": None if slot is None else round(slot, 4), "slotImbalance": imb,
            "slotBias": None if bias is None else round(bias, 4), "slotUnbalanced": bool(bias is not None and not math.isinf(tol) and bias > tol / 2),
            "reading": "worse" if E > tol else "better" if E < -tol else "within noise"}


def aa_phl(noise):
    """(design >= 5) the A/A's `date|phl`: (sd, n_e) or (None, None). An entry without its n_e (the A/A pairs that yielded an e_p)
    is not read: its df would be guessed (round 7, R6-4a)"""
    e = ((noise or {}).get("paired") or {}).get(("date", "phl")) or {}
    sdn, n_e = e.get("sd"), e.get("n")
    return (sdn, int(n_e)) if sdn is not None and n_e and int(n_e) >= 2 else (None, None)


def aa_pos(noise):
    """(design >= 5) the A/A's `date|pos`: {"mean", "sd", "n"} or None"""
    e = ((noise or {}).get("paired") or {}).get(("date", "pos")) or {}
    return e if e.get("mean") is not None and e.get("sd") is not None and e.get("n") and int(e["n"]) >= 2 else None


def pos_reading(pairs, noise):
    """(design >= 5, round 7, review R6-3) THE POSITION RULE, a TRIPWIRE in the order rule's slice (ALPHA["order"]): the mean over
    the pairs of d_p (pos_pair) against the design-5 A/A's MEAN of it, two-sided: |mean_AB - mean_AA| > t(1 - a/2, n_aa - 1) *
    s_d * sqrt(1/k + 1/n_aa). It fires on any one-mechanism asymmetry between the sides' second-jump penalties (cross-billing:
    one build's tail billed to the other's jumps, E moved by half of it), whichever side moved; it is blind only to equal and
    opposite shifts. (reading or None, why or None); None without the A/A's `date|pos` (design 5 is then never an ARM)"""
    ds = [d for d in (pos_pair(p) for p in pairs if design_of_pair(p) >= 5) if d is not None]
    aa = aa_pos(noise)
    if len(ds) < 2 or aa is None:
        return None, None
    k, n_aa = len(ds), int(aa["n"])
    m = sum(ds) / k
    q = t_q(1 - ALPHA["order"] / 2, max(1, n_aa - 1))
    tol = q * aa["sd"] * math.sqrt(1.0 / k + 1.0 / n_aa)
    pc = lambda x: round(100.0 * (math.exp(x) - 1), 1)  # noqa: E731
    rd = {"mean": round(m, 4), "aaMean": round(aa["mean"], 4), "d": round(m - aa["mean"], 4), "dPct": pc(m - aa["mean"]), "tol": round(tol, 4), "tolPct": pc(tol),
          "detectablePct": pc((q + Z80) * aa["sd"] * math.sqrt(1.0 / k + 1.0 / n_aa)), "pairs": k, "aaPairs": n_aa, "alpha": ALPHA["order"], "perPair": [round(x, 4) for x in ds]}
    why = (f"date position: the two sides' second-jump penalty moved {f1(rd['dPct'])}% off the same build's (its A/A mean {aa['mean']:+.3f} log over {n_aa} pairs; "
           f"tolerance {f0(rd['tolPct'])}%, two-sided {ALPHA['order']}): one side's second jumps are billed differently, so the paired estimate carries half of it") \
        if abs(m - aa["mean"]) > tol else None
    return rd, why


#: (round 9, review guard a) the triggers whose matched-step tail is read with and without the wrong-bar steps
WRONG_BAR_GUARD = ("date", "range")


def matched_tail(pairs, t, drop_wrong=False):
    """(design >= 5) trigger t's MATCHED steps over the pairs: the first scored, shown row of a key on each side, the key (plan, sym,
    date) for date and (plan, sym, range) for range. (p90 cand - p90 base in ms, n matched), or (None, 0) with none. `drop_wrong`:
    without a step where either side drew wrong bars (checks.c false)"""
    key = (lambda r: (r.get("plan"), r.get("sym"), r.get("date"))) if t == "date" else (lambda r: (r.get("plan"), r.get("sym"), r.get("range")))
    cs, bs = [], []
    for p in pairs:
        firsts = []
        for s in SIDES:
            out = {}
            for r in p[s]:
                if r.get("trigger") == t and scored(r) and r.get("status") == "shown" and r.get("ms") is not None:
                    out.setdefault(key(r), r)
            firsts.append(out)
        B, C = firsts
        for k, c in C.items():
            b = B.get(k)
            if b is None or (drop_wrong and (wrong_bar(b) or wrong_bar(c))):
                continue
            cs.append(c["ms"])
            bs.append(b["ms"])
    return (pct(cs, 90) - pct(bs, 90), len(cs)) if cs else (None, 0)


#: (round 10, review G1) the classes of a reading, from the candidate's best to its worst: the guard fires only UP this order
GUARD_RANK = {"better": 0, "within noise": 1, "within": 1, "worse": 2}


#: (round 11, the design-5 A/A) a pair's clean tail counts toward the clean tolerance with at least this many clean matched steps
GUARD_MIN_STEPS = 8
#: (round 11) the fewest pairs a clean reading stands on (the paired estimate: clean e_p's; a tail: pairs with GUARD_MIN_STEPS clean
#: matched steps); with fewer, guard (a) is NOT READ (clean strata too thin), printed, never MORE
GUARD_MIN_PAIRS = 4
#: (round 11) THE GUARD'S OWN SLICE: its (up to) three clean readings share GUARD_ALPHA one-sided, Bonferroni: each clean class is
#: read at 1 - GUARD_ALPHA / 3 instead of the grade's 95% (three tests at 5% each made about 12% same-build MORE on their own)
GUARD_ALPHA = 0.04
GUARD_TESTS = 3


#: (round 12, review H2) THE CLEAN SPREAD COMES FROM THE A/A: the noise entries of the clean readings, (trigger, name) in `paired`
CLEAN_AA = {"phl": ("date", "phl_clean"), "date": ("date", "p90clean"), "range": ("range", "p90clean")}


def clean_aa_entries(pairs):
    """(round 12, review H2) the A/A's clean spreads, the same build: the rms over the pairs of the clean e_p (date|phl_clean) and of
    each tail's clean matched-step p90 difference (date|p90clean, range|p90clean: pairs with GUARD_MIN_STEPS clean matched steps).
    {(trigger, name): {"sd", "n"}} with at least 2 pairs each"""
    out = {}
    es = [e for e in (phl_pair(p, True) for p in pairs if design_of_pair(p) >= 5) if e is not None]
    if len(es) >= 2:
        out[CLEAN_AA["phl"]] = {"sd": round(rms(es), 4), "n": len(es)}
    for t in ("date", "range"):
        ds = [x for x, m in (matched_tail([p], t, drop_wrong=True) for p in pairs) if m >= GUARD_MIN_STEPS and x is not None]
        if len(ds) >= 2:
            out[CLEAN_AA[t]] = {"sd": round(rms(ds), 3), "n": len(ds)}
    return out


def aa_clean(noise, which):
    """(round 12) the A/A's clean spread `which` (phl / date / range): (sd, n) or (None, None)"""
    e = ((noise or {}).get("paired") or {}).get(CLEAN_AA[which]) or {}
    return (float(e["sd"]), int(e["n"])) if e.get("sd") is not None and e.get("n") and int(e["n"]) >= 2 else (None, None)


def _tol_finite(*xs):
    v = [x for x in xs if x is not None and not math.isinf(x)]
    return max(v) if v else float("inf")


def wrong_bar_guard(pairs, noise, phl, T, ext, base_median=None):
    """(design >= 5, round 9, review guard a; round 10, G1 ONE-DIRECTIONAL; round 11, THE CLEAN STRATUM'S OWN TOLERANCE) WRONG BARS
    MUST NOT HIDE A LOSS. The paired date estimate and the date / range p90 on matched steps are read again without the steps where
    either side drew wrong bars (checks.c false). Only where the CLEAN reading is worse for the candidate than the one with them (date
    paired: better or within -> within or worse; a tail: within -> worse) do the wrong bars carry a gain or hide a loss: MORE.
    ⛔ (round 11) THE CLEAN READING IS JUDGED ON ITS OWN SPREAD. On the design-5 A/A (c-d5n / c-d5w, 8 pairs each) 43-48% of range
    steps and ~10% of date steps drew wrong bars, the SAME step on both sides (a property of the ticker and date, not of the build)
    slower at the median than the clean ones but with a lighter tail (the clean steps hold the p90). Without them a tail stands on
    about half its steps, and the full reading's tolerance made it flip to worse in a quarter of same-build runs (--pseudo-ab 500:
    24.2% normal, 26.8% slow; not correlated with the slot: 41-48% of range steps wrong on either slot, either side). The clean
    class is read against the larger of the grade's
    tolerance and the clean per-pair spread (the pairs with GUARD_MIN_STEPS clean matched steps; the paired estimate: its clean
    e_p's), both at the guard's own quantile 1 - GUARD_ALPHA / GUARD_TESTS; with fewer than GUARD_MIN_PAIRS such pairs: "guard (a)
    not read (clean strata too thin)", printed, never MORE. Where the clean reading is better the class with them stands.
    (lines, unresolved)"""
    lines, unresolved = [], []
    up = lambda a, b: a in GUARD_RANK and b in GUARD_RANK and GUARD_RANK[b] > GUARD_RANK[a]  # noqa: E731  (clean b worse than a)
    q_g = 1 - GUARD_ALPHA / GUARD_TESTS
    widen = lambda df: t_q(q_g, max(1, df)) / t_q(0.95, max(1, df))  # noqa: E731  (a 95% tolerance to the guard's quantile)
    if "date" in ext:
        clean = phl_reading(pairs, noise, base_median, drop_wrong=True)
        a = (phl or {}).get("reading", "not read")
        if clean is None or len(clean["perPair"]) < GUARD_MIN_PAIRS:
            if phl is not None:
                lines.append(f"- date paired: guard (a) not read (clean strata too thin: {len((clean or {}).get('perPair') or [])} pair(s) with "
                             f"{PHL_MIN_STRATUM} clean steps in each stratum, {GUARD_MIN_PAIRS} needed)")
        else:
            es = clean["perPair"]
            sc, nc = aa_clean(noise, "phl")
            if sc is not None:
                # (round 12, H2) THE A/A's CLEAN SPREAD is the clean reading's one authority (df n - 1 of the A/A, floor PHL_FLOOR):
                # never the A/B's own, which a loss varying across pairs would widen; nor the full reading's
                tol0, src0 = max(PHL_FLOOR, t_q(q_g, nc - 1) * sc / math.sqrt(len(es))), "the A/A's clean spread"
                tol_b = max(PHL_FLOOR, t_q(PHL_Q, nc - 1) * sc / math.sqrt(len(es)))
            else:   # (no clean A/A on file: round 11's rule, the larger of the full tolerance and the A/B's own clean spread)
                own0, src0 = (t_q(q_g, len(es) - 1) * sd(es) / math.sqrt(len(es)) if len(es) >= 2 and sd(es) is not None else None), "its own spread"
                tol0 = _tol_finite(None if clean["tol"] is None else clean["tol"] * t_q(q_g, clean["df"]) / t_q(PHL_Q, clean["df"]), own0)
                tol_b = clean["tol"] if clean["tol"] is not None else tol0
            # (a gain is LOST without the wrong bars only if the clean estimate is not better at its own 95% tolerance: a wider
            # tolerance alone, less resolution, never moves "better" to "within noise")
            b = "worse" if clean["E"] > tol0 else "better" if clean["E"] < -tol_b else "within noise"
            lines.append(f"- date paired, without the wrong-bar steps: {clean['E']:+.4f} against {'-' if math.isinf(tol0) else '%.4f' % tol0} ({src0}), {b} "
                         f"(with them: {a})" + (": MORE" if phl is not None and up(a, b) else f": the class with them stands ({a})" if a != b else ""))
            if phl is not None and up(a, b):
                unresolved.append(f"date paired estimate reads {a} with the wrong-bar steps and {b} without them: the wrong bars carry the reading")
    for t in WRONG_BAR_GUARD:
        if t not in ext:
            continue
        tol = T.get((t, "p90"), float("inf"))
        d, n = matched_tail(pairs, t)
        if not n:
            continue
        d0, n0 = matched_tail(pairs, t, drop_wrong=True)
        ds0 = [x for x, m in (matched_tail([p], t, drop_wrong=True) for p in pairs) if m >= GUARD_MIN_STEPS]
        cls = lambda x, tl: "not read" if x is None else "worse" if x > tl else "within"  # noqa: E731
        if len(ds0) < GUARD_MIN_PAIRS or d0 is None:
            lines.append(f"- {t} p90 on matched steps: {d:+.0f} ms over {n} ({cls(d, tol)}); guard (a) not read (clean strata too thin: "
                         f"{len(ds0)} pair(s) with {GUARD_MIN_STEPS} clean matched steps, {GUARD_MIN_PAIRS} needed)")
            continue
        sc, nc = aa_clean(noise, t)
        if sc is not None:   # (round 12, H2) the A/A's clean spread alone (floor FLOOR p90): a loss varying across pairs cannot widen it
            tol0, src0 = max(FLOOR["p90"], t_q(q_g, nc - 1) * sc / math.sqrt(len(ds0))), "the A/A's clean"
        else:   # (no clean A/A on file: round 11's rule)
            own0, src0 = t_q(q_g, len(ds0) - 1) * (sd(ds0) or 0.0) / math.sqrt(len(ds0)), "its own"
            tol0 = _tol_finite(None if math.isinf(tol) else tol * widen(len(pairs) - 1), own0)
        lines.append(f"- {t} p90 on matched steps: {d:+.0f} ms over {n} ({cls(d, tol)}" + ("" if math.isinf(tol) else f", tolerance {tol:.0f} ms")
                     + f"); without the wrong-bar steps {d0:+.0f} ms over {n0} ({cls(d0, tol0)}" + ("" if math.isinf(tol0) else f", {src0} tolerance {tol0:.0f} ms") + ")")
        if up(cls(d, tol), cls(d0, tol0)):
            unresolved.append(f"{t} p90 on matched steps reads {cls(d, tol)} with the wrong-bar steps and {cls(d0, tol0)} without them ({n - n0} removed): the wrong bars carry the reading")
    return lines, unresolved


def paired_decision(phl, aa_missing=()):
    """(design >= 5) what the date's paired reading adds to its row: {"worse": [...], "gain": [...], "gainCounts": bool, "marks": [...],
    "unresolved": [why]}. Not read: unresolved (never an ARM). A slot bias past tol / 2 (the slot bound, any k): unresolved. A gain
    counts only with the A/A's `date|phl` on file (veto-only before). `aa_missing` (round 7, R6-3): the design-5 A/A noise it lacks
    (`date|phl`, `date|pos`): design 5 is never an ARM until a design-5 A/A holding both is on file (MORE, "needs its A/A")"""
    need = [f"date: design 5 needs its A/A before an ARM (a design-5 A/A holding {' and '.join(aa_missing)} is not on file)"] if aa_missing else []
    if phl is None:
        return {"worse": [], "gain": [], "gainCounts": False, "marks": ["paired not read"],
                "unresolved": [f"date paired estimator not read: fewer than 2 pairs with {PHL_MIN_STRATUM} matched quiet steps in each stratum (who went first)"] + need}
    out = {"worse": ["paired worse"] if phl["reading"] == "worse" else [], "gain": [], "gainCounts": not phl["vetoOnly"], "marks": ["needs its A/A"] if need else [], "unresolved": list(need)}
    if phl["reading"] == "better":
        out["gain"].append("paired better" + (" (not counted: veto-only until a design-5 A/A of date|phl)" if phl["vetoOnly"] else ""))
    if phl["slotUnbalanced"]:
        out["marks"].append("slot term")
        out["unresolved"].append(f"date paired: {phl['pairs']} pairs unbalanced by {phl['slotImbalance']} between the candidate's slots, a slot term {phl['slotTerm']:+.3f} "
                                 f"(a bound: it carries the build's effect too): about {phl['slotBias']:.3f} of E, past half the tolerance {phl['tol']:.3f}")
    return out


def norm_sf(z):
    return 0.5 * math.erfc(z / math.sqrt(2.0))


def warm_reading(pairs):
    """(design >= 4) THE CROSS-WARM SHARE (round 5, R4-5b): one sequence lets the side that jumps second find the server's caches warm
    for windows the first asked for. In an A/A the turns alternate, so it is even; a candidate that fetches LESS than base (or other
    windows) is warmed by base more often than base by it, a gain from the server, not the build. Pair-stratified Mantel-Haenszel:
    per pair the candidate's cross-warmed count against its expectation given the pair's total, summed; one-sided at ALPHA["warm"],
    at least WARM_MIN_EXCESS. Returns (reading or None, why or None)"""
    obs = exp = var = 0.0
    cells, n_p = [], 0
    for p in pairs:
        if design_of_pair(p) < 4:
            continue
        w = warm_counts(p)
        (a, n1), (b, n0) = w["cand"], w["base"]
        N, m = n1 + n0, a + b
        if not n1 or not n0:
            continue
        n_p += 1
        obs += a
        exp += n1 * m / N
        if N > 1:
            var += n1 * n0 * m * (N - m) / (N * N * (N - 1))
        cells.append(f"{p['n']} {a}/{n1} vs {b}/{n0}")
    if not n_p:
        return None, None
    z = (obs - exp) / math.sqrt(var) if var > 0 else 0.0
    pv = norm_sf(z) if var > 0 else 1.0
    zq = -statistics_normal_q(ALPHA["warm"])
    rd = {"excess": round(obs - exp, 1), "p": round(pv, 4), "pairs": n_p, "detectable": round((zq + Z80) * math.sqrt(var), 1) if var > 0 else None, "cells": cells}
    fired = obs - exp >= WARM_MIN_EXCESS and pv < ALPHA["warm"]
    why = (f"date: the candidate's quiet date jumps found a window base had asked the server for first {obs - exp:+.1f} times more than "
           f"expected (Mantel-Haenszel by pair, p {pv:.4f} < {ALPHA['warm']}; pair cand vs base cross-warmed: {'; '.join(cells)}): its date numbers "
           "were moved by base's requests through the server, not by its build") if fired else None
    return rd, why


def statistics_normal_q(p):
    """the normal quantile of p (Acklam-free: by bisection on norm_sf)"""
    lo, hi = -10.0, 10.0
    for _ in range(100):
        mid = (lo + hi) / 2
        if 1 - norm_sf(mid) < p:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def settle_reading(pairs, noise, k, aa_pairs=None):
    """(design >= 3) THE SETTLE, veto-only, ONE test of SETTLE_METRICS at ALPHA["settle"] (Bonferroni: each metric one-sided at
    ALPHA["settle"] / 4): per metric the mean over the pairs of cand - base against t(1 - a, df) * sd / sqrt(pairs), sd the A/A's
    `settle|<metric>` (df its pairs - 1) else the pairs' own (df pairs - 1), at least SETTLE_FLOOR; plus a side with no settle.
    Returns (readings {metric: {...}}, [why unresolved])"""
    D = settle_diffs(pairs)
    a = ALPHA["settle"] / len(SETTLE_METRICS)
    out, why = {}, []
    for m in SETTLE_METRICS:
        d = D[m]
        if not d:
            continue
        mean = sum(d) / len(d)
        sdn = ((noise or {}).get("sd") or {}).get(("settle", m))
        own_sd = sd(d)   # (0 is a spread: a constant move in every pair is read against the floor, never an infinite tolerance)
        df = ((aa_pairs or (noise or {}).get("pairs") or 2) - 1) if sdn is not None else len(d) - 1
        spread = sdn if sdn is not None else (float("inf") if own_sd is None else own_sd)
        tol = max(SETTLE_FLOOR[m], t_q(1 - a, df) * spread / math.sqrt(len(d)))
        det = max(tol, (t_q(1 - a, df) + Z80) * spread / math.sqrt(len(d)))   # (80% power, the spread's own: the A/A's when on file)
        worse = mean > tol
        out[m] = {"d": round(mean, 1), "tol": None if math.isinf(tol) else round(tol, 1), "detectable": None if math.isinf(det) else round(det, 1),
                  "pairs": len(d), "from": "aa" if sdn is not None else "pairs", "reading": "worse" if worse else "within noise"}
        if worse:
            unit = "points" if m == "capped" else "ms"
            name = {"capped": "capped share", "arrive90": "arrive p90"}.get(m, "done " + m)
            why.append(f"settle {name}: the candidate's {mean:+.0f} {unit} over base's (tolerance {tol:.0f}, one-sided {a:.3f}): its page "
                       "took longer to go quiet, a tail the rig settles away untimed and that lands on the other side's jumps")
    none = [f"{p['n']} {s}" for p in pairs if design_of_pair(p) >= 3 for s in SIDES if settle_of(p[s]) is None]
    if none:
        why.append(f"settle: no settle recorded (pair side: {', '.join(none)})")
    return out, why


def order_reading(pairs, noise):
    """(design >= 2) THE DATE ORDER, a TRIPWIRE: (reading or None, why or None). Two-sided at ALPHA["order"]: t(1 - a/2, df) * sd /
    sqrt(pairs), sd the A/A's `dateorder|hl` (df its pairs - 1) else the pairs' own (df pairs - 1), at least ORDER_FLOOR"""
    og = order_gaps(pairs)
    if len(og) < 2:
        return None, None
    m = sum(og) / len(og)
    sdn = (noise or {}).get("sd", {}).get(("dateorder", "hl")) if noise else None
    q = t_q(1 - ALPHA["order"] / 2, ((noise.get("pairs") or 2) - 1) if sdn is not None else len(og) - 1)
    spread = sdn if sdn is not None else (float("inf") if sd(og) is None else sd(og))
    tol = max(ORDER_FLOOR, q * spread / math.sqrt(len(og)))
    mde = (q + Z80) * spread / math.sqrt(len(og))
    pc = lambda x: None if math.isinf(x) else round(100.0 * (math.exp(x) - 1), 1)  # noqa: E731
    order = {"d": round(m, 4), "dPct": pc(m), "tol": None if math.isinf(tol) else round(tol, 4), "tolPct": pc(tol), "detectablePct": pc(max(tol, mde)),
             "pairs": len(og), "from": "aa" if sdn is not None else "pairs", "alpha": ALPHA["order"], "estimator": "hodges-lehmann log(ms), pair-blocked"}
    why = (f"date order: the candidate's second-vs-first shift differs from base's by {f1(order['dPct'])}% (tolerance {f0(order['tolPct'])}%, two-sided "
           f"{ALPHA['order']}): one build's tail is billed to the other's jumps") if abs(m) > tol else None
    return order, why


def tripwires(good, noise, design, ext, asked):
    """THE TRIPWIRES of the date turns, under ONE budget (ALPHA_TOTAL, split in ALPHA): the date order (design >= 2, date graded),
    the pooled share (design >= 2, date asked), the settle and the pooled timeouts (design >= 3, date asked). Returns
    {"unresolved": [why], "tripped": [rule], "order", "settle", "lines"}; every one is UNRESOLVED (MORE), never a WORSE or a gain"""
    un, tripped, lines, order, settle, pos = [], [], [], None, {}, None
    if design >= 2 and "date" in ext:
        order, why = order_reading(good, noise)
        if order:
            lines += ["", f"date ORDER (a TRIPWIRE, not a guarantee; cand - base of the second-vs-first shift of log(ms), Hodges-Lehmann per side, the mean over "
                      f"{order['pairs']} pairs): {order['d']:+.3f} ({f1(order['dPct'])}%), tolerance {order['tol'] if order['tol'] is not None else float('inf'):.3f} "
                      f"(+-{f0(order['tolPct'])}%, {order['from']}, two-sided {ALPHA['order']}); detectable at 80% power: about {f0(order['detectablePct'])}% on one side's second jumps"]
        else:
            lines += ["", f"date ORDER: not read (fewer than 2 pairs with {ORDER_MIN} quiet jumps of each order a side)"]
        if design >= 5:   # (round 7, R6-3: the position rule holds the order's slice; the unpaired order is printed, not a tripwire)
            if order:
                lines.append(f"  (design 5: the unpaired order is PRINTED, not a tripwire{' (it would have fired)' if why else ''}: the position rule below holds its {ALPHA['order']} slice)")
            pos, p_why = pos_reading(good, noise)
            if pos:
                lines.append(f"DATE POSITION (design 5, a TRIPWIRE in the order's slice; d_p = (HL(base first) - HL(cand first)) / 2 on the matched steps, the mean over "
                             f"{pos['pairs']} pairs, against its design-5 A/A's mean {pos['aaMean']:+.4f} over {pos['aaPairs']} pairs): {pos['mean']:+.4f}, moved {f1(pos['dPct'])}%, "
                             f"tolerance +-{f0(pos['tolPct'])}% (two-sided {ALPHA['order']}); detectable at 80% about {f0(pos['detectablePct'])}%")
            else:
                lines.append("DATE POSITION: not read (" + ("no design-5 A/A of date|pos on file" if aa_pos(noise) is None else
                                                          f"fewer than 2 pairs with {PHL_MIN_STRATUM} matched quiet steps in each stratum") + ")")
            if p_why:
                un.append(p_why)
                tripped.append("pos")
        elif why:
            un.append(why)
            tripped.append("order")
    if design >= 3 and "date" in asked:
        settle, s_why = settle_reading(good, noise, len(good))
        if s_why:
            un.extend(s_why)
            tripped.append("settle")
        to_why = timeouts_why(good)
        if to_why:
            un.append(f"date: {to_why}")
            tripped.append("timeouts")
        if settle:
            lines += ["", f"THE SETTLE (veto-only, one test at {ALPHA['settle']}: each metric one-sided at {ALPHA['settle'] / len(SETTLE_METRICS):.3f}; per pair cand - base, the mean): " + "; ".join(
                f"{m_} {x['d']:+.0f}{' points' if m_ == 'capped' else ' ms'} (tol {f0(x['tol'])}, detectable at 80% about {f0(x['detectable'])}, {x['from']}; read on {x['pairs']} of {len(good)} pairs) {x['reading']}" for m_, x in settle.items())]
            if "capped" in settle:
                lines.append(f"  (the capped share is a per-SIDE regime, not a coin per settle: a side caps none of its settles or a third of them. So a candidate that adds "
                             f"less than about {f0(settle['capped']['detectable'])} points of capped settles passes unseen: on the c-d3 A/As about +31, so a +20 to +25 point regression is not seen)")
        lines += turn_lines(good)
    sw_why = share_why(good) if design >= 2 and "date" in asked else None
    if sw_why:
        un.append(f"date: {sw_why}")
        tripped.append("share")
    warm = None
    if design >= 4 and "date" in asked:
        warm, w_why = warm_reading(good)
        if w_why:
            un.append(w_why)
            tripped.append("warm")
        if warm:
            lines += ["", f"THE CROSS-WARM SHARE (a TRIPWIRE, one-sided {ALPHA['warm']}; quiet date jumps that found a window the peer asked the server for first, "
                      f"cand vs base by pair: {'; '.join(warm['cells'])}): the candidate {warm['excess']:+.1f} over its expectation (p {warm['p']:.3f}); detectable at 80% about "
                      f"{f0(warm['detectable'])} jumps over the {warm['pairs']} pairs"]
            for p in good:
                if design_of_pair(p) >= 4:
                    w = warm_counts(p)
                    lines.append(f"- pair {p['n']} cross-warmed by position: " + "; ".join(f"{s_} first {w[s_ + 'Pos']['first'][0]}/{w[s_ + 'Pos']['first'][1]}, second "
                                                                                       f"{w[s_ + 'Pos']['second'][0]}/{w[s_ + 'Pos']['second'][1]}" for s_ in SIDES))
    if design >= 2 and "date" in asked:
        if design >= 3:
            for rule, mx in (("share", SHARE_MIN_EXCESS), ("timeouts", TIMEOUT_MIN_EXCESS)):
                b_, k_ = event_detectable(ALPHA[rule], mx)
                lines.append(f"THE {rule.upper()} (events, at most {EVENT_CAP} a pair): fires from about {b_} more of the candidate's than base's (base at 0), over at least {k_} pairs")
        lines += ["", f"THE TRIPWIRES' BUDGET: a same-build A/B is MORE from them at most {ALPHA_TOTAL:.0%} of the time (Bonferroni: settle {ALPHA['settle']}, "
                  f"{'position' if design >= 5 else 'order'} {ALPHA['order']}, share {ALPHA['share']}, timeouts {ALPHA['timeouts']}{', warm ' + str(ALPHA['warm']) if design >= 4 else ''}); tripped: {', '.join(tripped) or 'none'}"]
    return {"unresolved": un, "tripped": tripped, "order": order, "settle": settle, "warm": warm, "pos": pos, "lines": lines}


def turn_lines(pairs):
    """(design >= 3) THE TURNS per pair and side, for the table: jumps, not quiet (share rule's count), alone, timeouts, settle
    done p50 / p90, arrive p90, capped share; and the rig-meta turn facts (taken, stopped, skipped, settleSec, settleCapped, waitSec)"""
    L = ["", "THE TURNS (design 3 and later; per side: date jumps stamped; not quiet of the share rule; alone; turns it waited out the other side's "
         f"({TURN_WAIT_MS // 1000} s, rows or rig-meta); settle done p50 / p90 and arrive p90 ms; settles at the {SETTLE_CAP_MS // 1000} s cap; rig-meta taken / stopped / skipped, settleSec, settleCapped, waitSec):", "",
         "| pair | side | jumps | not quiet | alone | waited out | settle done p50 / p90 | arrive p90 | capped | taken / stopped / skipped | settleSec | settleCapped | waitSec | "
         "server touched first / second (design 4+) | cold p50 / warm p50 ms, first; second | asked() threw |",
         "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for p in pairs:
        if design_of_pair(p) < 3:
            continue
        for s in SIDES:
            st, sq, m = settle_of(p[s]), not_quiet_share(p, s), side_turns(p, s)
            nq = "-" if not sq else "%d of %d" % sq
            sp = "-" if not st else f"{f0(st['p50'])} / {f0(st['p90'])}"
            sa = "-" if not st else f0(st["arrive90"])
            sc = "-" if not st else "%.0f%%" % st["capped"]
            L.append(f"| {p['n']} | {s} | {len(stamps_of(p[s]))} | {nq} | {sum(1 for t in stamps_of(p[s]) if t.get('alone'))} | "
                     f"{timeouts_side(p, s)} | {sp} | {sa} | {sc} | "
                     f"{m.get('taken', '-')} / {m.get('stopped', '-')} / {m.get('skipped', '-')} | {m.get('settleSec', '-')} | {m.get('settleCapped', '-')} | {m.get('waitSec', '-')} | "
                     + (lambda tc: (f"{tc['first']['touched']}/{tc['first']['n']} / {tc['second']['touched']}/{tc['second']['n']} | "
                                    + "; ".join(f"{f0(tc[q]['coldP50'])} ({tc[q]['coldN']}) / {f0(tc[q]['warmP50'])} ({tc[q]['warmN']})" for q in ("first", "second"))
                                    + f" | {asked_errors(p, s)} |") if design_of_pair(p) >= 4 else "- | - | - |")(touch_cells(p, s)))
    return L


#: (design >= 4) the share of a side's quiet date jumps whose (plan step, ticker, date) the other side also drove, in every pair
PLAN_MATCH_MIN = 0.8


def side_meta(p, s):
    return (((p["meta"].get("sides") or {}).get(s) or {}).get("meta")) or {}


def plan_match(p):
    """(design >= 4) of base's and the candidate's quiet date jumps, the share whose (plan, sym, date) the other side drove too
    (any of its date rows): (base share, cand share), None for a side without one"""
    keys = {s: {(r.get("plan"), r.get("sym"), r.get("date")) for r in p[s] if r.get("trigger") == "date" and r.get("plan") is not None} for s in SIDES}
    out = []
    for s, o in (("base", "cand"), ("cand", "base")):
        mine = [r for r in p[s] if scored(r) and r.get("trigger") == "date"]
        out.append(sum(1 for r in mine if r.get("plan") is not None and (r.get("plan"), r.get("sym"), r.get("date")) in keys[o]) / len(mine) if mine else None)
    return tuple(out)


def plan_why(pairs):
    """(design >= 4) why the two sides of a pair did not drive ONE ticker / date sequence (THE RANGE PLAN), or None: their rig-meta
    plans differ (or one has none), a side did not start from a new member's board (rig-meta isolation.accountState 'fresh', isolate.mjs
    THE ACCOUNT'S STARTING STATE), or under PLAN_MATCH_MIN of a side's quiet date jumps were the other side's too"""
    bad = []
    for p in pairs:
        if design_of_pair(p) < 4:
            continue
        hb, hc = ((side_meta(p, s).get("rangePlan") or {}).get("hash") for s in SIDES)
        if not hb or hb != hc:
            bad.append(f"{p['n']} plans {hb or 'none'} vs {hc or 'none'}")
            continue
        iso = [side_meta(p, s).get("isolation") or {} for s in SIDES]
        st = [x.get("accountState") for x in iso]
        want = "snapshot" if design_of_pair(p) >= 5 else "fresh"   # (design 5: the member snapshot; design 4: a new member's board)
        if st != [want, want]:
            bad.append(f"{p['n']} account states {st[0] or 'none'} vs {st[1] or 'none'} (isolate.mjs: both {'the member snapshot' if want == 'snapshot' else 'a new member' + chr(39) + 's board'})")
            continue
        if want == "snapshot" and (not iso[0].get("snapshotHash") or iso[0].get("snapshotHash") != iso[1].get("snapshotHash")):
            bad.append(f"{p['n']} member snapshots {iso[0].get('snapshotHash') or 'none'} vs {iso[1].get('snapshotHash') or 'none'}")
            continue
        mb, mc = plan_match(p)
        if (mb is not None and mb < PLAN_MATCH_MIN) or (mc is not None and mc < PLAN_MATCH_MIN):
            bad.append(f"{p['n']} matched {f0(None if mb is None else 100 * mb)}% / {f0(None if mc is None else 100 * mc)}%")
    return (f"its two sides did not drive one ticker / date sequence (the range plan; pair: {'; '.join(bad)})") if bad else None


def boot_why(pairs):
    """(design >= 5, round 7, review R6-1) why the date and range rows of the run cannot be graded for what a side's board did at
    boot or to the plan, or None: on either side of a pair a dialog open or list rows covered at boot (rig-meta bootCheck), a boot
    check that failed or was not read, a planned ticker missed because the list was covered / not hittable / empty (rangePlan.missWhy),
    or the two sides' plan misses differing by more than MISS_GAP_MAX"""
    bad = []
    for p in pairs:
        if design_of_pair(p) < 5:
            continue
        miss = {}
        for s in SIDES:
            m = side_meta(p, s)
            b, rp = m.get("bootCheck"), m.get("rangePlan") or {}
            if not b:
                bad.append(f"{p['n']} {s} no boot check")
            elif b.get("err"):
                bad.append(f"{p['n']} {s} boot check failed")
            elif (b.get("dialogs") or 0) > 0 or (b.get("covered") or 0) > 0:
                bad.append(f"{p['n']} {s} booted with {b.get('dialogs') or 0} dialog(s) open, {b.get('covered') or 0} of {b.get('rows', '?')} list rows covered"
                           + (f" ({', '.join((b.get('dialogNames') or [])[:2])})" if b.get("dialogNames") else ""))
            mw = rp.get("missWhy") or {}
            hit = {w: mw[w] for w in BAD_MISSES if mw.get(w)}
            if hit:
                bad.append(f"{p['n']} {s} plan misses " + ", ".join(f"{w} {n}" for w, n in hit.items()))
            miss[s] = rp.get("miss")
        if all(isinstance(miss.get(s), int) for s in SIDES) and abs(miss["base"] - miss["cand"]) > MISS_GAP_MAX:
            bad.append(f"{p['n']} plan misses base {miss['base']} vs cand {miss['cand']} (more than {MISS_GAP_MAX} apart: the sides drove other steps)")
    return (f"a side's board at boot or its plan's misses (pair side: {'; '.join(bad)})") if bad else None


def strata_counts(p):
    """(design >= 5) a pair's matched date steps per stratum: (cand first, base first)"""
    st = phl_steps(p)
    return sum(1 for _x, f in st if f == "cand"), sum(1 for _x, f in st if f == "base")


def strata_why(pairs):
    """(design >= 5, round 8, review B1c) why the paired estimator's two strata are not both filled, or None: a pair whose matched
    date steps hold PHL_MIN_STRATUM or more in one stratum (who went first) and NONE in the other. That is a pattern, not chance
    (c-d5s: pane B never jumped and the pane shared the turn's bit, so every matched step was cand-first): date not graded"""
    bad = []
    for p in pairs:
        if design_of_pair(p) < 5:
            continue
        c, b = strata_counts(p)
        if min(c, b) == 0 and max(c, b) >= PHL_MIN_STRATUM:
            bad.append(f"{p['n']} cand first {c} / base first {b}")
    return (f"its matched date steps fill one stratum of who went first and not the other (a pane or parity pattern; pair: {'; '.join(bad)})") if bad else None


def turns_why(pairs):
    """(design >= 2) why a side's date jumps were not taken in turns, or None: more than TURN_ALONE_MAX of them not quiet
    (design 3: another jump of the other side over them; design 2: alone) or with no turn stamped on the row"""
    bad = []
    for p in pairs:
        if design_of_pair(p) < 2:
            continue
        for s in SIDES:
            dates = [r for r in p[s] if scored_any(r) and r.get("trigger") == "date"]
            off = sum(1 for r in dates if not is_quiet(r, design_of_pair(p)))
            if dates and off > TURN_ALONE_MAX * len(dates):
                bad.append(f"{p['n']} {s} {off} of {len(dates)}")
    return f"its date jumps were not taken in turns with the other side (not quiet or unstamped, pair side: {', '.join(bad)})" if bad else None


def n_of(rows, t):
    return sum(1 for r in rows if scored(r) and r.get("trigger") == t)


def asked_of(pairs):
    """The other triggers the run asked to be graded (pair.json `triggers`; a pair from before the mix asked none: its tf rows are
    graded where there are enough of them, and nothing is UNRESOLVED for want of one)."""
    out = []
    for p in pairs:
        for t in p["meta"].get("triggers") or []:
            if t in EXTRA and t not in out:
                out.append(t)
    return tuple(t for t in EXTRA if t in out)


def gradable(good):
    """{trigger: None (graded) or why not} for every other trigger seen in or asked by the valid pairs."""
    out = {}
    for t in EXTRA:
        if not any(scored_any(r) and r.get("trigger") == t for p in good for s in SIDES for r in p[s]):
            out[t] = "no scored switch"
            continue
        # (design >= 2: n_of counts the QUIET date jumps, scored(); the turns' own failure is named first)
        short = [f"{p['n']} {s} {n_of(p[s], t)}" for p in good for s in SIDES if n_of(p[s], t) < MIN_EXTRA]
        bad = [f"{p['n']} {s}" for p in good for s in SIDES if t in DATED and (p.get("unreliable") or {}).get(s)]
        out[t] = (turns_why(good) if t == "date" else None) or (plan_why(good) if t == "date" else None) or (strata_why(good) if t == "date" else None) or (boot_why(good) if t in ("date", "range") else None) or \
                 (f"fewer than {MIN_EXTRA} scored{' quiet' if t == 'date' and any(design_of_pair(p) >= 2 for p in good) else ''} switches a side (pair side n: {', '.join(short)})" if short else None) or \
                 (f"its rows are unreliable on pair {', '.join(bad)} (run.json: a chart not seen back at the present after a date)" if bad else None)
    return out


def valid_run(rows):
    if rows is None or len(rows) < MIN_ROWS:
        return False
    return all(sum(1 for r in rows if scored(r) and r.get("trigger") == t) >= MIN_PER_TRIGGER for t in TRIGGERS)


def clock_why(meta):
    """(a time-boxed mix: sweep.mjs --timebox, pair.json sides.<side>.meta.box) why the pair's two sides were NOT on one clock, or
    None: both boxed from the same epoch, so on the same board at the same moment. A pair of sides boxed apart (one alone, the
    other's packs late) is no pair. A pair from before the time box (no box on either side) is read as it was."""
    box = {s: ((((meta.get("sides") or {}).get(s) or {}).get("meta") or {}).get("box")) for s in SIDES}
    if not any(box.values()):
        return None
    b, c = box["base"] or {}, box["cand"] or {}
    if b.get("alone") or c.get("alone") or not b.get("epoch") or b.get("epoch") != c.get("epoch"):
        side = lambda x: f"{x.get('epoch') or 'no box'}{' alone' if x.get('alone') else ''}"
        return f"the two sides were not on one clock (time box: base {side(b)}, cand {side(c)}): their boards were not paired"
    return None


def load(root):
    """[{n, base rows, cand rows, meta, ok, why}] for every pair-* folder of `root`."""
    pairs = []
    for d in sorted(glob.glob(os.path.join(root, "pair-*")), key=lambda p: (len(os.path.basename(p)), os.path.basename(p))):
        if not os.path.isdir(d):
            continue
        meta, no_meta = {}, False
        try:
            with open(os.path.join(d, "pair.json"), encoding="utf-8") as f:
                meta = json.load(f)
        except (OSError, ValueError):
            meta, no_meta = {}, True
        b, c = read_rows(os.path.join(d, "base", "results.jsonl")), read_rows(os.path.join(d, "cand", "results.jsonl"))
        unreliable = {}
        for side in SIDES:  # (sweep.mjs run.json: why its date and range rows cannot be relied on, or null)
            try:
                with open(os.path.join(d, side, "run.json"), encoding="utf-8") as f:
                    unreliable[side] = (json.load(f) or {}).get("unreliable")
            except (OSError, ValueError):
                unreliable[side] = None
        why = []
        for side, rows in (("base", b), ("cand", c)):
            if rows is None:
                why.append(f"{side}: no rows exported")
            elif not valid_run(rows):
                why.append(f"{side}: {len(rows)} rows, too few scored switches")
            ended = ((meta.get("sides") or {}).get(side) or {}).get("ended")
            if ended not in (None, "limit", "tickers"):
                why.append(f"{side}: ended by {ended}")
        if clock_why(meta):
            why.append(clock_why(meta))
        pairs.append({"n": os.path.basename(d)[5:], "base": b or [], "cand": c or [], "meta": meta, "ok": not why, "why": why, "unreliable": unreliable, "noMeta": no_meta})
    return pairs


def diffs_of(pairs, extra=(), other=False):
    """Per valid pair: cand - base of each run's own metric. {(trigger, metric): [d, ...], ('all', <count>): [...],
    ('other', <count>): [...] (other: the other switches' counts)}"""
    out = {}
    for p in pairs:
        mb, mc = metrics_ext(p["base"], extra, other), metrics_ext(p["cand"], extra, other)
        if not mb or not mc:
            continue
        for t in (*TRIGGERS, *extra):
            if t not in mb or t not in mc:
                continue
            for k in METRICS:
                out.setdefault((t, k), []).append(mc[t][k] - mb[t][k])
        for c in COUNTS:
            out.setdefault(("all", c), []).append(mc[c] - mb[c])
            if other:
                out.setdefault(("other", c), []).append(mc["x" + c] - mb["x" + c])
    return out


def rms(v):
    return math.sqrt(sum(d * d for d in v) / len(v)) if v else None


def sd(v):
    if len(v) < 2:
        return None
    m = sum(v) / len(v)
    return math.sqrt(sum((d - m) ** 2 for d in v) / (len(v) - 1))


def pooled_diff(pairs, extra=(), other=False):
    B = metrics_ext([r for p in pairs for r in p["base"]], extra, other)
    C = metrics_ext([r for p in pairs for r in p["cand"]], extra, other)
    return B, C


def bootstrap(pairs, n=1000, seed=7, extra=()):
    """90% interval of each pooled cand - base difference, the pairs resampled with replacement."""
    rnd = random.Random(seed)
    acc = {}
    ts = (*TRIGGERS, *extra)
    # (each pair's graded switches per trigger once, metrics_ext's own selection: the resamples only pool them; the same draws and
    # numbers as pooled_diff of the picked pairs, which re-read every row of every pick)
    G = [tuple({t: graded_ms(p[side], t) for t in ts} for side in ("base", "cand")) for p in pairs]

    def num(ms, k):
        return 100.0 * sum(m <= 60 for m in ms) / len(ms) if k == "le60" else pct(ms, 50 if k == "p50" else 90)
    for _ in range(n):
        pick = [G[rnd.randrange(len(pairs))] for _ in pairs]
        B = {t: [v for b, _c in pick for v in b[t]] for t in ts}
        C = {t: [v for _b, c in pick for v in c[t]] for t in ts}
        if any(not B[t] or not C[t] for t in TRIGGERS):
            continue
        for t in ts:
            if not B[t] or not C[t]:
                continue
            for k in METRICS:
                acc.setdefault((t, k), []).append(num(C[t], k) - num(B[t], k))
    return {key: (pct(v, 5), pct(v, 95)) for key, v in acc.items()}


def matched(pairs):
    """The same ticker by the same trigger on both sides of a pair: {trigger: {n, median, lo, hi, better, worse}} where
    better / worse count switches that crossed the 60 ms goal one way or the other. Interval: pairs resampled."""
    per_pair = []
    for p in pairs:
        b = {(r.get("sym"), r.get("trigger")): r["ms"] for r in p["base"] if scored(r) and r.get("trigger") in TRIGGERS}
        d = {t: [] for t in TRIGGERS}
        for r in p["cand"]:
            key = (r.get("sym"), r.get("trigger"))
            if scored(r) and key in b:
                d[key[1]].append((r["ms"] - b[key], b[key], r["ms"]))
        per_pair.append(d)
    out = {}
    rnd = random.Random(11)
    for t in TRIGGERS:
        allv = [x for d in per_pair for x in d[t]]
        if not allv:
            out[t] = {"n": 0}
            continue
        meds = []
        for _ in range(600):
            pick = [per_pair[rnd.randrange(len(per_pair))] for _ in per_pair]
            v = [x[0] for d in pick for x in d[t]]
            if v:
                meds.append(pct(v, 50))
        out[t] = {"n": len(allv), "median": pct([x[0] for x in allv], 50), "lo": pct(meds, 5), "hi": pct(meds, 95),
                  "better": sum(1 for _d, b0, c0 in allv if b0 > 60 >= c0), "worse": sum(1 for _d, b0, c0 in allv if c0 > 60 >= b0)}
    return out


def swap_null(pairs, t, q=90, seed=13):
    """trigger t's pooled p<q> difference (cand - base) under every exchange of the two sides of the pairs: (measured,
    [one difference per orientation], exact). Orientation i flips pair j when bit j of i is set (i = 0: as measured).
    All 2^k orientations up to SWAP_EXACT_MAX pairs; past that SWAP_DRAWS random ones. None when a side has no switch."""
    S = [([r["ms"] for r in p["base"] if scored(r) and r.get("trigger") == t], [r["ms"] for r in p["cand"] if scored(r) and r.get("trigger") == t]) for p in pairs]
    if not S or any(not b or not c for b, c in S):
        return None

    def d_of(flips):
        b, c = [], []
        for (x, y), f in zip(S, flips):
            b += y if f else x
            c += x if f else y
        return pct(c, q) - pct(b, q)

    k = len(S)
    if k <= SWAP_EXACT_MAX:
        return d_of((0,) * k), [d_of([(i >> j) & 1 for j in range(k)]) for i in range(2 ** k)], True
    rnd = random.Random(seed)
    return d_of((0,) * k), [d_of([rnd.randrange(2) for _ in range(k)]) for _ in range(SWAP_DRAWS)], False


def swap_test(pairs, t, q=90, seed=13):
    """THE SWAP TEST of trigger t's pooled p<q> difference: {d, p, null95, exact, n}. p = the share of orientations whose
    difference is >= the measured one (exact: the measured orientation is one of them; drawn: (1 + hits) / (1 + draws));
    null95 = the 95th percentile of the orientations' differences (how far chance reaches in this run)."""
    got = swap_null(pairs, t, q, seed)
    if got is None:
        return None
    obs, null, exact = got
    hits = sum(1 for v in null if v >= obs - 1e-9)
    return {"d": obs, "p": hits / len(null) if exact else (1 + hits) / (1 + len(null)), "null95": pct(null, 95), "exact": exact, "n": len(null)}


def swap_sum(d, seed=17):
    """THE SWAP TEST of a pooled count: d = the per-pair differences (cand - base). Under "the same build" each pair's
    difference is as likely turned around, so p = the share of the sign flips (all 2^k up to SWAP_EXACT_MAX pairs, else
    SWAP_DRAWS random ones) whose sum is >= the measured sum. {d, p, null95, exact, n}; None without a pair."""
    k = len(d)
    if not k:
        return None
    obs = sum(d)
    if k <= SWAP_EXACT_MAX:
        null, exact = [sum(-x if (i >> j) & 1 else x for j, x in enumerate(d)) for i in range(2 ** k)], True
    else:
        rnd = random.Random(seed)
        null, exact = [sum(-x if rnd.randrange(2) else x for x in d) for _ in range(SWAP_DRAWS)], False
    hits = sum(1 for v in null if v >= obs - 1e-9)
    return {"d": obs, "p": hits / len(null) if exact else (1 + hits) / (1 + len(null)), "null95": pct(null, 95), "exact": exact, "n": len(null)}


def graded_ms(rows, t):
    """the switches a trigger's pooled numbers are read from (metrics_ext's own selection): scored, and for the core three and tf
    the /charts board's rows only"""
    return [r["ms"] for r in rows if scored(r) and r.get("trigger") == t and (t in EXTRA or r.get("board", "charts") == "charts")]


def swap_gain_p(pairs, t, m, seed=19):
    """THE GAIN BUDGET's swap test of a pooled reading (m: "p50" or "le60") in the GAIN direction: the share of the orientations
    (every exchange of the two sides of the pairs, as swap_null) whose gain (base - cand p50; cand - base <=60 share) is >= the
    measured one. Exact up to SWAP_EXACT_MAX pairs: with k pairs the smallest p is 2^-k. None when a side has no switch"""
    S = [(graded_ms(p["base"], t), graded_ms(p["cand"], t)) for p in pairs]
    if not S or any(not b or not c for b, c in S):
        return None

    F = [(sum(v <= 60 for v in x), len(x), sum(v <= 60 for v in y), len(y)) for x, y in S]   # (the share's counts per pair, once)

    def g_of(flips):
        if m != "p50":
            fb = nb = fc = nc = 0
            for (bx, lx, cy, ly), f in zip(F, flips):
                fb, nb, fc, nc = (fb + cy, nb + ly, fc + bx, nc + lx) if f else (fb + bx, nb + lx, fc + cy, nc + ly)
            return 100.0 * (fc / nc - fb / nb)
        b, c = [], []
        for (x, y), f in zip(S, flips):
            b += y if f else x
            c += x if f else y
        return pct(b, 50) - pct(c, 50)

    k = len(S)
    obs = g_of((0,) * k)
    if k <= SWAP_EXACT_MAX:
        null = [g_of([(i >> j) & 1 for j in range(k)]) for i in range(2 ** k)]
        return sum(1 for v in null if v >= obs - 1e-9) / len(null)
    rnd = random.Random(seed)
    null = [g_of([rnd.randrange(2) for _ in range(k)]) for _ in range(SWAP_DRAWS)]
    return (1 + sum(1 for v in null if v >= obs - 1e-9)) / (1 + len(null))


def paired_gain_p(phl, noise):
    """THE GAIN BUDGET's p of the paired date reading in the gain direction: its own t test (E against s / sqrt(k), s and df as
    phl_reading reads them: the A/A's `date|phl`, df n_e - 1), lower tail. None without a reading"""
    if not phl or phl.get("E") is None or not phl.get("pairs"):
        return None
    sdn, n_e = aa_phl(noise)
    spread, df = (sdn, max(1, n_e - 1)) if sdn is not None else (sd(phl["perPair"]), phl["pairs"] - 1)
    if not spread or df < 1:
        return None
    return t_cdf(phl["E"] / (spread / math.sqrt(phl["pairs"])), df)


def holm(ps, alpha=GAIN_ALPHA):
    """Holm's step-down over {key: p} (None = not testable: counted in the family, never rejected): the keys rejected at a
    family-wise alpha. Valid under any dependence between the readings"""
    m = len(ps)
    order = sorted(ps, key=lambda k: (ps[k] is None, ps[k] if ps[k] is not None else 1.0))
    out = set()
    for i, key in enumerate(order):
        if ps[key] is None or ps[key] >= alpha / (m - i):
            break
        out.add(key)
    return out


def count_reading(key, excess, tol, sw, k, calibrated=False):
    """(reading, decided by) of a pooled count's excess on the candidate: 'worse' (the swap test confirms it), 'unresolved'
    (past the tolerance but not confirmed, or too few pairs to confirm anything: never an ARM), 'within noise'. A wrong
    bar is mostly the SERVER's stores disagreeing (both builds paint it), so a count alone never decides. `calibrated` (THE
    CALIBRATED VETO, 2026-12-27): the count is one reading of the veto's family, so a WORSE needs the excess past its calibrated
    tolerance AND the swap test (before, the swap test alone at 5%: ~4 counts made ~15% of same builds NO-ARM by themselves)"""
    if k >= SWAP_MIN_PAIRS and sw is not None and excess > 0 and sw["p"] < SWAP_ALPHA and (not calibrated or excess > tol):
        return "worse", "swap test"
    if excess > tol:
        if k < SWAP_MIN_PAIRS or sw is None:
            return "unresolved", f"fewer than {SWAP_MIN_PAIRS} pairs: the swap test cannot reach p < {SWAP_ALPHA}"
        return "unresolved", "swap test"
    return "within noise", "tolerance"


def load_noise(path, device, mix="core", design=1):
    try:
        with open(path, encoding="utf-8") as f:
            j = json.load(f)
    except (OSError, ValueError):
        return None
    e = (j.get("device") or {}).get(noise_key(device, mix, design))
    if not e or not e.get("sd") or e.get("mix", "core") != mix or int(e.get("design") or 1) != design:
        return None
    return noise_of_entry(e, mix, design)


def noise_of_entry(e, mix, design):
    """a noise.json entry (or run_aa's `noise`) as the A/B reads it: sd and (design 5) the paired entries keyed (trigger, metric)"""
    return {"pairs": e.get("pairs"), "minutes": e.get("minutes"), "at": e.get("at"), "run": e.get("run"), "mix": mix, "design": design,
            "sd": {tuple(k.split("|")): v for k, v in e["sd"].items()},
            "paired": {tuple(k.split("|")): dict(v) for k, v in (e.get("paired") or {}).items() if isinstance(v, dict)},
            **dict(zip(("veto", "vetoWhy"), veto_of_entry(e)))}


def veto_of_entry(e):
    """THE CALIBRATED VETO of a noise.json entry: ({"c": {k: c}, "model": {"t|m": {"a", "b"}}, "fw", "calibratedOn", "heldOut"}, None)
    or (None, why) for an entry without one (written before 2026-12-27) or of another format: that entry still loads and the WORSE
    side reads the legacy tolerance, printed as VETO NOT CALIBRATED (it over-vetoes same builds; never under-vetoes)"""
    v = (e or {}).get("veto")
    if v is None:
        return None, "the entry has no `veto` (written before THE CALIBRATED VETO): run --calibrate-veto on its A/A folder"
    if not isinstance(v, dict) or v.get("version") != VETO_VERSION:
        return None, f"the entry's `veto` is of format {(v or {}).get('version') if isinstance(v, dict) else type(v).__name__!r}, this verdict reads {VETO_VERSION}"
    try:
        c = {int(k): float(x) for k, x in v["c"].items()}
        c_aa = {int(k): float(x) for k, x in (v.get("cAA") or {}).items()}
        model = {str(k): {"a": float(m["a"]), "b": float(m["b"])} for k, m in v["model"].items()}
        on = dict(v["calibratedOn"])
    except (KeyError, TypeError, ValueError, AttributeError) as ex:
        return None, f"the entry's `veto` is malformed ({type(ex).__name__}: {ex})"
    if not c or not model or any(x <= 0 or math.isnan(x) for x in (*c.values(), *c_aa.values())) or any(m["a"] < 0 or m["b"] < 0 for m in model.values()) or not on.get("pairs"):
        return None, "the entry's `veto` is malformed (an empty or negative c / model, or calibratedOn without its pairs)"
    # (review #6616 nit) the veto must be the same A/A's as the entry's sd: a block copied from another entry is refused
    for field, mine in (("run", e.get("run")), ("mix", e.get("mix")), ("design", e.get("design")), ("pairCount", e.get("pairs") if isinstance(e.get("pairs"), int) else None)):
        if mine is not None and on.get(field) is not None and str(on[field]) != str(mine):
            return None, f"the entry's `veto` was calibrated on {field} {on[field]}, its noise on {mine}: not the same A/A, so not read"
    # (cAA missing, a block from before review #6616: the band reads c, which is tighter, so more runs read UNRESOLVED, never fewer)
    return {"c": c, "cAA": c_aa or c, "model": model, "fw": v.get("fw"), "calibratedOn": on, "heldOut": v.get("heldOut")}, None


def veto_x(B, C, E, ext, other, design, k):
    """THE CALIBRATED VETO's readings of one run, each in the WORSE direction (a positive x is the candidate worse): {(t, m): x}
    for p50 (cand - base ms; not the date at design >= 5, the paired reading stands for it), p90 (cand - base ms), <=60 (base - cand
    points), ("date", "phl") the paired date's E (log), and the counts per pair ((cand - base) / k: staged and wrong bars, on the
    core and, mix all, the other switches). One authority: run_ab compares these same numbers"""
    x = {}
    for t in (*TRIGGERS, *ext):
        b, c = (B or {}).get(t) or {}, (C or {}).get(t) or {}
        if not b.get("n") or not c.get("n"):
            continue
        if not (t == "date" and design >= 5):
            x[(t, "p50")] = c["p50"] - b["p50"]
        x[(t, "p90")] = c["p90"] - b["p90"]
        x[(t, "le60")] = b["le60"] - c["le60"]
    if E is not None:
        x[("date", "phl")] = E
    for key in ("staged", "wrongBar"):
        if B and C and key in B and key in C:
            x[("all", key)] = (C[key] - B[key]) / k
        if other and B and C and "x" + key in B and "x" + key in C:
            x[("other", key)] = (C["x" + key] - B["x" + key]) / k
    return x


def fit_var(pts):
    """THE VARIANCE MODEL of one veto reading: v(k) = a + b / k fitted to [(k, v)] (v the resampled mean square at k pairs) by least
    squares with relative weights (1 / v^2), a, b >= 0. `a` is the part of the run-to-run spread that more pairs do NOT average
    away (a pooled median moving by a whole frame, a share moving by one switch); with a = 0 it is the old sqrt(k) shrinkage"""
    pts = [(k, v) for k, v in pts if v is not None and v > 0]
    if not pts:
        return {"a": 0.0, "b": 0.0}
    w = [1.0 / (v * v) for _, v in pts]
    w = [wi / sum(w) for wi in w]   # (normalised: the determinant's scale is the readings' units squared)
    u = [1.0 / k for k, _ in pts]
    S, Su, Suu = sum(w), sum(wi * ui for wi, ui in zip(w, u)), sum(wi * ui * ui for wi, ui in zip(w, u))
    Sv, Suv = sum(wi * v for wi, (_, v) in zip(w, pts)), sum(wi * ui * v for wi, ui, (_, v) in zip(w, u, pts))
    det = S * Suu - Su * Su
    a, b = ((Suu * Sv - Su * Suv) / det, (S * Suv - Su * Sv) / det) if det > 1e-12 * S * Suu else (Sv / S, 0.0)
    if a < 0:
        a, b = 0.0, Suv / Suu
    if b < 0:
        a, b = Sv / S, 0.0
    return {"a": a, "b": b}


def veto_scale(m, k):
    """the null spread of a veto reading at k pairs, sqrt(a + b / k)"""
    return math.sqrt(m["a"] + m["b"] / k)


def veto_c(cal, k, which="c"):
    """the family's multiplier at k pairs: linear between the calibrated pair counts, the nearest one outside them (which "cAA":
    the A/A-only multiplier of the UNRESOLVED band, c where the block has none)"""
    cs = cal.get(which) or cal["c"]
    ks = sorted(cs)
    if k <= ks[0]:
        return cs[ks[0]]
    if k >= ks[-1]:
        return cs[ks[-1]]
    lo = max(x for x in ks if x <= k)
    hi = min(x for x in ks if x >= k)
    return cs[lo] if hi == lo else cs[lo] + (cs[hi] - cs[lo]) * (k - lo) / (hi - lo)


def veto_own(D, es, k):
    """THIS run's own between-pair spread of each veto reading, at the reading's scale: the sd of its one-pair differences AROUND
    THEIR MEAN / sqrt(pairs) ({(t, m): s}; D = diffs_of of the run's pairs, es the paired date's e_p; 0 below 2 pairs). THE CALIBRATED
    VETO reads a reading against the larger of its A/A spread and this: a run in a noisier stretch than the A/A (the design-6 A/As'
    halves differ: normal click <=60 one-pair differences 0.2-2.7 points in pairs 1-4, 6.3-7.1 in pairs 5-8) is judged on its own
    noise, never on the A/A's quieter one. Centred, so a regression (or a gain) the same in every pair does not widen it"""
    def spread(v):
        return sd(v) / math.sqrt(len(v)) if len(v) >= 2 and sd(v) is not None else 0.0
    out = {key: spread(v) for key, v in (D or {}).items() if v}
    for key in [x for x in out if x[0] in ("all", "other")]:   # (a count's reading is its sum over the n pairs / k)
        out[key] = out[key] * len(D[key]) / k
    if es and len(es) >= 2:
        out[("date", "phl")] = spread(es)
    return out


def veto_draws(pairs, ks=VETO_KS, draws=VETO_DRAWS, seed=VETO_SEED):
    """same-build pseudo-runs of an A/A's pairs: for each k in ks, `draws` runs of k pairs drawn WITH replacement, each pair's two
    sides exchanged by a coin flip, read by veto_x and veto_own. {k: [(x, own), ...]}, and the run's (ext, other, design)"""
    good = [p for p in pairs if p["ok"]]
    mark_quiet(good)
    design = design_of(good) or 1
    ext = tuple(t for t in EXTRA if gradable(good).get(t) is None)
    other = mix_of(good) == "all"
    both = [(p, swap_pair(p)) for p in good]
    e_of, d_of = {}, {}
    for i, pq in enumerate(both):
        for o in (0, 1):
            d_of[(i, o)] = diffs_of([pq[o]], ext, other)
            if design >= 5 and "date" in ext:
                e_of[(i, o)] = phl_pair(pq[o])
    rnd = random.Random(seed)
    X = {}
    for k in ks:
        rows = []
        for _ in range(draws):
            pick = [(rnd.randrange(len(both)), rnd.randrange(2)) for _ in range(k)]
            B, C = pooled_diff([both[i][o] for i, o in pick], ext, other)
            if not B or not C:
                continue
            es = [e_of[(i, o)] for i, o in pick if e_of.get((i, o)) is not None]
            D = {}
            for i, o in pick:
                for key, v in d_of[(i, o)].items():
                    D.setdefault(key, []).extend(v)
            rows.append((veto_x(B, C, sum(es) / len(es) if len(es) >= 2 else None, ext, other, design, k), veto_own(D, es, k)))
        X[k] = rows
    return X, (ext, other, design)


def veto_family_c(X, model, fw=VETO_FW, use_own=True):
    """{k: c}: the (1 - fw) quantile over the pseudo-runs at k pairs of max over the readings of x / max(s(k), own) (the run's WORST
    reading in units of its spread: the A/A's model, or the run's own when larger; one multiplier for the whole family, a
    max-statistic, so the family-wise rate is fw whatever the readings' correlation), never under the one-sided 95% of one reading"""
    out = {}
    for k, rows in X.items():
        z = []
        for x, own in rows:
            own = own if use_own else {}   # (use_own False: `cAA`, the same quantile against the A/A's model alone)
            zz = [v / max(veto_scale(model[key], k), own.get(key, 0.0)) for key, v in x.items()
                  if key in model and max(veto_scale(model[key], k), own.get(key, 0.0)) > 0]
            z.append(max(zz) if zz else 0.0)
        out[k] = max(Z95, pct(z, 100 * (1 - fw))) if z else None
    return {k: c for k, c in out.items() if c is not None}


def calibrate_veto(pairs, ks=VETO_KS, draws=VETO_DRAWS, seed=VETO_SEED, fw=VETO_FW, run=None):
    """THE CALIBRATED VETO from an A/A's pairs (the empirical between-run distribution, never a hand-picked number per metric): the
    pairs resampled into same-build pseudo-runs of every k in ks (veto_draws); per reading the variance model v(k) = a + b / k
    fitted to the resampled mean squares (fit_var: no sqrt(k) assumed); then one family multiplier c(k), the max-statistic's (1 - fw)
    quantile (veto_family_c). A reading is WORSE past c(k) * sqrt(a + b / k). Returns the noise entry's `veto` block, recording what
    it was calibrated on"""
    good = [p for p in pairs if p["ok"]]
    X, (ext, other, design) = veto_draws(good, ks, draws, seed)
    keys = sorted({key for rows in X.values() for x, _o in rows for key in x})
    model = {}
    for key in keys:
        pts = [(k, sum(x[key] ** 2 for x, _o in rows if key in x) / max(1, sum(1 for x, _o in rows if key in x))) for k, rows in X.items()]
        model[key] = fit_var(pts)
    c = veto_family_c(X, model, fw)
    c_aa = veto_family_c(X, model, fw, use_own=False)
    return {"version": VETO_VERSION, "fw": fw, "c": {str(k): round(v, 4) for k, v in sorted(c.items())},
            "cAA": {str(k): round(v, 4) for k, v in sorted(c_aa.items())},
            "model": {f"{a}|{b}": {"a": float(f"{m['a']:.6g}"), "b": float(f"{m['b']:.6g}")} for (a, b), m in sorted(model.items())},
            "calibratedOn": {"run": run, "pairs": [p["n"] for p in good], "pairCount": len(good), "mix": "all" if other else "core", "design": design,
                             "graded": [*TRIGGERS, *ext], "ks": list(ks), "draws": draws, "seed": seed,
                             "method": "pairs resampled with replacement, sides coin-flipped; per reading v(k) = a + b/k (least squares, a, b >= 0); "
                                       "c(k) = the (1 - fw) quantile of the run's max over readings of x / max(sqrt(a + b/k), the run's own centred sd/sqrt(k)), at least 1.645; "
                                       "cAA(k) = the same quantile against sqrt(a + b/k) alone; past cAA(k) * sqrt(a + b/k) but not WORSE reads UNRESOLVED"}}


def phl_veto(phl, TV):
    """the paired date's reading under THE CALIBRATED VETO: WORSE past its calibrated tolerance (`tolVeto`), a gain past the A/A's
    tolerance as before (THE GAIN BUDGET confirms it); unchanged without a calibration"""
    if phl is None or TV is None or ("date", "phl") not in TV:
        return phl
    tv = TV[("date", "phl")]
    return {**phl, "tolVeto": round(tv, 4), "reading": "worse" if phl["E"] > tv else "better" if phl["tol"] is not None and phl["E"] < -phl["tol"] else "within noise"}


def veto_table(noise, k, ext, own_ext, floored, B0, C0, own=None, aa=False):
    """THE CALIBRATED VETO's tolerances at k pairs, {(t, m): tol} (the counts as a pooled SUM, like the legacy table), or None without
    a calibration on file. The legacy floors still hold under them: FLOOR for the floored triggers, the share floor on <=60,
    PHL_FLOOR on the paired date. A trigger the A/A did not time (own_ext) is not in it"""
    cal = (noise or {}).get("veto")
    if not cal:
        return None
    c = veto_c(cal, k, "cAA" if aa else "c")   # (aa: the A/A's tolerance alone, cAA(k) * sqrt(a + b/k): the UNRESOLVED band's lower edge)
    TV = {}
    for ks_, m in cal["model"].items():
        key = tuple(ks_.split("|"))
        if len(key) != 2 or key[0] in own_ext:
            continue
        TV[key] = c * max(veto_scale(m, k), 0.0 if aa else (own or {}).get(key, 0.0)) * (k if key[0] in ("all", "other") else 1)
    for t in floored:
        for m in METRICS:
            if (t, m) in TV:
                TV[(t, m)] = max(FLOOR[m], TV[(t, m)])
    for t in (*TRIGGERS, *ext):
        if (t, "le60") not in TV or t in floored:
            continue
        f = share_floor((B0 or {}).get(t), (C0 or {}).get(t))
        if f is not None:
            TV[(t, "le60")] = max(f, TV[(t, "le60")])
    if ("date", "phl") in TV:
        TV[("date", "phl")] = max(PHL_FLOOR, TV[("date", "phl")])
    return TV


def tol_of(sd_d, k):
    return {key: Z95 * v * (math.sqrt(k) if key[1] in COUNTS else 1 / math.sqrt(k)) for key, v in sd_d.items() if v is not None}


def load_facts(pairs):
    """What the browsers asked of production: per family the busiest minute of any browser, the mean, and 429/503 answers."""
    fam, refused, waits, n, routes, edge = {}, {}, [], 0, {}, {}
    for p in pairs:
        for side in ("base", "cand"):
            m = ((p["meta"].get("sides") or {}).get(side) or {}).get("meta") or {}
            ld = m.get("load") or {}
            if ld:
                n += 1
            for f, v in (ld.get("families") or {}).items():
                o = fam.setdefault(f, {"peak": 0, "mean": []})
                o["peak"] = max(o["peak"], v.get("peakPerMin") or 0)
                o["mean"].append(v.get("meanPerMin") or 0)
            for f, by in (ld.get("refused") or {}).items():
                for st, c in by.items():
                    refused[f"{f} {st}"] = refused.get(f"{f} {st}", 0) + c
            for r, c in (ld.get("routes") or {}).items():
                routes[r] = routes.get(r, 0) + c
            for f, by in (ld.get("edgeCache") or {}).items():
                for st, c in by.items():
                    edge.setdefault(f, {})[st] = edge.setdefault(f, {}).get(st, 0) + c
            if m.get("packsWaitSec") is not None:
                waits.append(m["packsWaitSec"])
    return {"browsers": n, "families": {f: {"peakPerMin": v["peak"], "meanPerMin": round(sum(v["mean"]) / len(v["mean"])) if v["mean"] else 0} for f, v in fam.items()},
            "refused": refused, "routes": dict(sorted(routes.items(), key=lambda kv: -kv[1])[:12]), "edgeCache": edge, "packsWaitSec": {"min": min(waits), "median": pct(waits, 50), "max": max(waits)} if waits else None}


def f0(x):
    return "-" if x is None else f"{x:.0f}"


def f1(x):
    return "-" if x is None else f"{x:+.1f}"


def side_cell(x):
    """one trigger's numbers of one side: n / p50 / p90 / <=60%"""
    return f"{x['n']} / {x['p50']:.0f} / {x['p90']:.0f} / {x['le60']:.0f}%"


def pair_facts_line(p):
    """(design >= 4) one pair's plan, isolation and boot facts, as run_aa and the smoke print them"""
    mb, mc = plan_match(p)
    iso = {s: side_meta(p, s).get("isolation") or {} for s in SIDES}
    rp = {s: side_meta(p, s).get("rangePlan") or {} for s in SIDES}
    boot = lambda b: "-" if not b else ("error " + str(b.get("err"))[:60] if b.get("err") else f"{b.get('dialogs')} dialogs {b.get('dialogNames') or ''}, {b.get('covered')}/{b.get('rows')} rows covered {b.get('coveredBy') or ''}")  # noqa: E731
    return (f"- pair {p['n']} range plan {rp['base'].get('hash')} / {rp['cand'].get('hash')} (pair {rp['base'].get('pair', '?')} / {rp['cand'].get('pair', '?')}; scrolled "
            f"{rp['base'].get('scrolled', '-')} / {rp['cand'].get('scrolled', '-')}): quiet date jumps the other side drove too base {f0(None if mb is None else 100 * mb)}%, "
            f"cand {f0(None if mc is None else 100 * mc)}%; account state "
            + ", ".join(f"{s} {iso[s].get('accountState') or 'none'} {iso[s].get('snapshotHash') or ''} ({(iso[s].get('dropped') or {}).get('n', '?')} keys dropped, "
                        f"answered {iso[s].get('answered', '?')}, passed writes {iso[s].get('passedWrites', '?')})" for s in SIDES)
            + "; plan misses " + ", ".join(f"{s} {rp[s].get('miss', '?')} {rp[s].get('missWhy') or ''}" for s in SIDES)
            + "; boot check " + ", ".join(f"{s} {boot(side_meta(p, s).get('bootCheck'))}" for s in SIDES)
            + "; packs wait " + ", ".join(f"{s} {packs_fact(side_meta(p, s))}" for s in SIDES))


def packs_fact(m):
    """(round 9) one side's wait for the required packs: its seconds and what was still missing (rig-meta packsWaitSec, packsMissing,
    packReopens, packStall; a record from before them: the missing list read from its stop reason)"""
    w, miss = m.get("packsWaitSec"), m.get("packsMissing")
    if miss is None:
        x = re.search(r"after (\d+) s the device still lacks the required packs ([^;]+)", str(m.get("stopWhy") or ""))
        if x:
            w, miss = int(x.group(1)), x.group(2).split()
    if w is None and miss is None:
        return "not read"
    out = f"{'-' if w is None else w} s, " + (f"still missing {' '.join(miss)}" if miss else "all held")
    if m.get("packReopens"):
        out += f", {m['packReopens']} reopen(s)"
    if miss and m.get("packStall"):
        out += f" ({str(m['packStall'])[:160]})"
    return out


#: (round 7) THE SMOKE (rig-ab.yml `smoke`, plan_ab.py): pair.py stamps `smoke` into every pair.json. A folder holding ANY smoke pair
#: is never graded and never yields noise, whatever is asked (--aa, --write-noise, --pseudo-ab, an A/B): it prints the pairs' facts
#: and THE TURNS, and says SMOKE
SMOKE_EXIT = 5


def smoke_pairs(pairs):
    return [p["n"] for p in pairs if (p.get("meta") or {}).get("smoke")]


def run_smoke(pairs, device):
    """THE SMOKE's reading: facts only (exit SMOKE_EXIT, verdict SMOKE, no `noise`, no ARM / NO-ARM). Round 8 (review B3): every fact
    is read over ALL the pairs, valid or not (a smoke's pair is usually too short to be valid), and a gate says "clear" only when
    it was evaluated on at least one pair"""
    good = [p for p in pairs if p["ok"]]
    lines = [f"## SMOKE ({device} device): {len(pairs)} pair(s), {len(good)} valid. NOT GRADED: no ARM, no NO-ARM, no noise (a smoke only shows the rig boots and drives)", ""]
    for p in pairs:
        if not p["ok"]:
            lines.append(f"- pair {p['n']} not valid (its facts are read below all the same): {'; '.join(p['why'])}")
    mark_quiet(pairs)
    for p in pairs:
        if design_of_pair(p) >= 4:
            lines.append(pair_facts_line(p))
        if design_of_pair(p) >= 2:
            lines.append(f"- pair {p['n']} date jumps NOT quiet: base {not_quiet_share(p, 'base')}, cand {not_quiet_share(p, 'cand')}")
    for p in pairs:
        n = {s: {t: n_of(p[s], t) for t in (*TRIGGERS, *EXTRA)} for s in SIDES}
        lines.append(f"- pair {p['n']} scored switches: " + "; ".join(f"{s} " + ", ".join(f"{t} {v}" for t, v in n[s].items()) for s in SIDES)
                     + f" (a valid side needs {MIN_PER_TRIGGER} of each of {', '.join(TRIGGERS)} and {MIN_ROWS} rows)")
        c, b = strata_counts(p)
        st = phl_strata(p)
        lines.append(f"- pair {p['n']} matched date steps: cand first {c}, base first {b} (" + (f"a stratum under {PHL_MIN_STRATUM}: e_p and d_p not read" if st is None else f"e_p {phl_pair(p):+.4f}, d_p {pos_pair(p):+.4f}") + ")")
    d5 = [p for p in pairs if design_of_pair(p) >= 5]
    bw = boot_why(pairs) if d5 else None
    sw = strata_why(pairs) if d5 else None
    # (round 9) the strata gate with NO matched step read nothing: "not read", never "clear"
    stepped = sum(1 for p in d5 if sum(strata_counts(p)))
    for lab, why, read in (("the boot and plan gate (R6-1)", bw, len(d5)), ("the strata gate (B1)", sw, stepped)):
        lines.append((f"- {lab}: " + (why or (f"clear (evaluated on {read} pair(s))" if read else "not read: 0 matched steps"))) if d5 else f"- {lab}: NOT EVALUATED (no design-5 pair)")
    lines += turn_lines(pairs)
    return SMOKE_EXIT, lines, {"verdict": "SMOKE", "why": "a diagnostic smoke: never graded, never noise", "smokePairs": smoke_pairs(pairs), "valid": len(good),
                               "bootGate": bw, "strataGate": sw if (sw or stepped) else "not read: 0 matched steps", "gatesEvaluatedOn": len(d5)}


def run_aa(pairs, device, minutes):
    if smoke_pairs(pairs):   # (THE SMOKE: never noise)
        return run_smoke(pairs, device)
    good = [p for p in pairs if p["ok"]]
    lines = [f"## cloud A/A noise ({device} device): {len(good)} valid pairs of {len(pairs)}", ""]
    for p in pairs:
        if not p["ok"]:
            lines.append(f"- pair {p['n']} not counted: {'; '.join(p['why'])}")
    if len(good) < 2:
        lines.append("NOISE NOT MEASURED: fewer than 2 valid pairs")
        return 2, lines, {"verdict": "NOISE-NOT-MEASURED", "valid": len(good)}
    mark_quiet(good)   # (design >= 2: the noise of the population an A/B grades, the quiet date jumps)
    gr = gradable(good)
    ext = tuple(t for t, why in gr.items() if why is None)  # (their noise is kept too: a later A/B reads it)
    if "date" in gr and gr["date"] and gr["date"] != "no scored switch":
        lines.append(f"- DATE NOISE NOT KEPT: {gr['date']} (a later A/B of this design reads date veto-only)")
    for p in good:
        if design_of_pair(p) >= 4:
            lines.append(pair_facts_line(p))
        if design_of_pair(p) >= 2:
            lines.append(f"- pair {p['n']} date jumps NOT quiet: base {not_quiet_share(p, 'base')}, cand {not_quiet_share(p, 'cand')} (not graded, not in the noise)")
    mix = mix_of(pairs)
    D = diffs_of(good, ext, mix == "all")
    sd_d = {key: rms(v) for key, v in D.items()}
    og = order_gaps(good) if "date" in ext else []
    if len(og) >= 2:   # (the date ORDER tripwire's noise: cand - base of the second-vs-first log shift, same build)
        sd_d[("dateorder", "hl")] = rms(og)
    es = [e for e in (phl_pair(p) for p in good if design_of_pair(p) >= 5) if e is not None] if "date" in ext else []
    paired = {}
    if len(es) >= 2:   # (design 5: THE PAIRED DATE ESTIMATOR's noise, e_p of the same build, with n_e; its slot term below)
        sd_d[("date", "phl")] = rms(es)
        paired["date|phl"] = {"sd": round(rms(es), 4), "n": len(es)}
    ds = [d for d in (pos_pair(p) for p in good if design_of_pair(p) >= 5) if d is not None] if "date" in ext else []
    if len(ds) >= 2:   # (round 7, R6-3: THE POSITION RULE's A/A, d_p's MEAN (the same build's second-jump penalty is real) and its sd)
        paired["date|pos"] = {"mean": round(sum(ds) / len(ds), 4), "sd": round(sd(ds), 4), "n": len(ds)}
    if design_of(good) >= 5:   # (round 12, review H2) guard (a)'s clean spreads, the same build
        paired.update({f"{t}|{k}": v for (t, k), v in clean_aa_entries(good).items() if t in ext})
    SD = settle_diffs(good)   # (design >= 3: THE SETTLE's noise, cand - base of settle-done p50 / p90 and the capped share)
    for m, v in SD.items():
        if len(v) >= 2:
            sd_d[("settle", m)] = rms(v)
    # the SLOT's own effect: slot 2 (the second bench account, the second browser started) minus slot 1, pair by pair. It is
    # why the sides alternate slots; it is inside sd_d (an rms), so the tolerance already pays for it
    S = diffs_of([{"base": p["cand"] if (p["meta"].get("slots") or {}).get("cand") == 1 else p["base"],
                   "cand": p["base"] if (p["meta"].get("slots") or {}).get("cand") == 1 else p["cand"]} for p in good], ext, mix == "all")
    bias = {key: sum(v) / len(v) for key, v in S.items()}
    lines += ["same build on both sides of every pair; d = one side minus the other; sd_d = rms(d) = the noise of one run against one run",
              "", "| trigger | metric | sd_d | slot 2 - slot 1, mean | tol k=4 | k=8 | k=12 | k=16 | k for the goal (95% one-sided) |", "|---|---|---|---|---|---|---|---|---|"]
    need = {}
    for t in (*TRIGGERS, *ext):
        for k in METRICS:
            s = sd_d[(t, k)]
            goal = GOAL_LE60 if k == "le60" else GOAL_P50 if k == "p50" else None
            kk = math.ceil((Z95 * s / goal) ** 2) if goal else None
            if kk and t in TRIGGERS:  # (the pairs the goal needs: the core three's, as before)
                need[(t, k)] = max(1, kk)
            unit = "pp" if k == "le60" else "ms"
            lines.append(f"| {t} | {k} | {s:.1f} {unit} | {bias.get((t, k), 0):+.1f} | " + " | ".join(f"{Z95 * s / math.sqrt(n):.1f}" for n in (4, 8, 12, 16)) + f" | {max(1, kk) if kk else '-'} |")
    for c in ("staged", "wrongBar"):
        s = sd_d[("all", c)]
        lines.append(f"| all | {c} (a sum) | {s:.1f} per run | {bias[('all', c)]:+.1f} | " + " | ".join(f"{max(COUNT_FLOOR[c], Z95 * s * math.sqrt(n)):.1f}" for n in (4, 8, 12, 16)) + " | - |")
    kmax = max(need.values()) if need else None
    lines += ["", f"pairs needed so every trigger's tolerance is <= {GOAL_LE60:.0f} points of <=60 share and <= {GOAL_P50:.0f} ms p50: **{kmax}**"
              f" (per metric: {', '.join(f'{t} {k} {v}' for (t, k), v in sorted(need.items()))})"]
    B, C = pooled_diff(good)
    lines += ["", "| pooled | typed n / p50 / p90 / <=60 | click | arrow | staged | stub | hang | wrong bar | rig error |", "|---|---|---|---|---|---|---|---|---|"]
    for lab, X in (("named base", B), ("named cand", C)):
        lines.append(f"| {lab} | " + " | ".join(side_cell(X[t]) for t in TRIGGERS) + f" | {X['staged']} | {X['stub']} | {X['hang']} | {X['wrongBar']} | {X['rigError']} |")
    mt = matched(good)
    lines += ["", "matched switches (the same ticker by the same trigger on both sides): " + "; ".join(
        f"{t} n {mt[t]['n']}, median d {mt[t].get('median', 0):+.0f} ms [{f0(mt[t].get('lo'))}, {f0(mt[t].get('hi'))}]" for t in TRIGGERS if mt[t]["n"])]
    if og:
        lines += ["", f"date ORDER (tripwire): sd_d {sd_d.get(('dateorder', 'hl'), float('nan')):.3f} log(ms) over {len(og)} pairs (per pair cand - base of the second-vs-first log shift: "
                  + " ".join("%+.3f" % x for x in og) + ")"]
    if any(SD.values()):
        lines += ["", "THE SETTLE (cand - base per pair; sd_d = rms): " + "; ".join(
            f"{m} sd_d {sd_d[('settle', m)]:.1f}{' points' if m == 'capped' else ' ms'} ({' '.join('%+.0f' % x for x in SD[m])})" for m in SETTLE_METRICS if ("settle", m) in sd_d)]
    if len(es) >= 2:
        ph = phl_reading(good, None)
        lines += ["", f"DATE, PAIRED (design 5; e_p per pair: {' '.join('%+.4f' % x for x in es)}): sd_d {sd_d[('date', 'phl')]:.4f} log, "
                  f"slot 2 - slot 1 {'-' if not ph or ph['slotTerm'] is None else '%+.4f' % ph['slotTerm']}; tolerance at k=8 about "
                  f"{100 * (math.exp(max(PHL_FLOOR, t_q(PHL_Q, len(es) - 1) * sd_d[('date', 'phl')] / math.sqrt(8))) - 1):.1f}% (df n_e - 1 = {len(es) - 1})"]
    if "date|pos" in paired:
        x = paired["date|pos"]
        lines += [f"DATE POSITION (design 5; d_p per pair: {' '.join('%+.4f' % v for v in ds)}): mean {x['mean']:+.4f} log (the same build's second-jump penalty), "
                  f"sd {x['sd']:.4f}, over {x['n']} pairs: an A/B is MORE when its mean moves off it (two-sided {ALPHA['order']})"]
    lines += turn_lines(good)
    # (design >= 6, review F1) THE TYPED GAP in the A/A too: a run whose gap did not hold measured a cross-warmed typed spread, and that
    # would be every later A/B's typed tolerance. The WHOLE entry is refused (not typed alone): a gap that failed means the pair's sync
    # did not work as designed, so nothing else of the run is the design's noise either
    tg, tg_why = typed_gap_reading(good) if design_of(good) and design_of(good) >= 5 else (None, None)
    if tg and tg["matched"]:
        lines += ["", typed_gap_line(tg, design_of(good))]
    refused = tg_why if design_of(good) and design_of(good) >= 6 else None
    if design_of(good) and design_of(good) >= 6:   # (review F2) does the follower's idle before its switch move its typed time
        wc = typed_wait_cells(good)
        lines += ["THE TYPED GAP's waits (per side, typed p50 of the rows that waited more than "
                  f"{TYPED_WAITED_MS} ms before their switch, against the rest): " + "; ".join(
                      f"{s} waited n {w[0]} p50 {f0(w[1])} ms, not n {w[2]} p50 {f0(w[3])} ms" for s, w in wc.items())]
    if refused:
        lines += ["", f"NOISE REFUSED (not written by --write-noise): {refused}"]
    out = {"verdict": "NOISE-REFUSED" if refused else "NOISE", "valid": len(good), "pairsNeeded": kmax, "noiseRefused": refused, "typedGap": tg,
           "noise": {"pairs": len(good), "minutes": minutes, "mix": mix, "design": design_of(pairs) or 1, "sd": {f"{t}|{k}": round(v, 3) for (t, k), v in sd_d.items()}, **({"paired": paired} if paired else {}), "slot2MinusSlot1": {f"{t}|{k}": round(v, 3) for (t, k), v in bias.items()}},
           "load": load_facts(pairs)}
    return (2 if refused else 0), lines, out


def share_floor(b, c):
    """THE SHARE FLOOR of a trigger's <=60 tolerance (points), from its pooled metrics on the two sides (None without switches):
    min(FLOOR['le60'], Z95 * 100 * sqrt(p (1 - p) (1/n_base + 1/n_cand))), p the POOLED share of both sides (so a worse candidate
    cannot widen its own tolerance) clamped to [3/(2n), 1 - 3/(2n)] (n the smaller side: a rule of three, never p = 0 or 1).
    The one-sided 95% noise of the pooled difference were the switches independent; the A/A's paired spread is the authority above
    it, this only keeps an A/A that saw no event (sd_d 0) from making one switch decide. It tightens near 0% and 100% (99% at
    300 a side: 1.34 points) where a flat 2 points would hide a 99.5 -> 97.5% loss half the time"""
    if not b or not c or not b.get("n") or not c.get("n"):
        return None
    nb, nc = b["n"], c["n"]
    n = min(nb, nc)
    if n < 2:   # (review #6593 r2 nit 1: the clamp would cross below 2 switches a side; unreachable today, n >= 8)
        return FLOOR["le60"]
    p = (b["le60"] * nb + c["le60"] * nc) / 100.0 / (nb + nc)
    p = min(max(p, 1.5 / n), 1 - 1.5 / n)
    return min(FLOOR["le60"], Z95 * 100 * math.sqrt(p * (1 - p) * (1 / nb + 1 / nc)))


def compare_metric(m, b, c, tol):
    """ONE comparison of a pooled metric (run_ab and grade_reads): "worse" when the candidate is worse than base by more than tol
    (p50 / p90 higher, <=60 share lower), "better" when better by more than tol, else None"""
    d = (b[m] - c[m]) if m == "le60" else (c[m] - b[m])
    return "worse" if d > tol else "better" if -d > tol else None


def tolerance_table(good, ext, other, noise, k, mix, design):
    """THE GRADE'S TOLERANCES (one authority: run_ab and guard_run read them): {(trigger, metric): one-sided 95% tolerance}, from the
    A/A noise when one is on file for this device, mix and design, else the pairs' own spread, floored (FLOOR) for the other
    triggers and, without an A/A, the core three. (T, src, own_ext, floored)"""
    D = diffs_of(good, ext, other)
    own = {key: t95(k - 1) * (sd(v) or float('inf')) / math.sqrt(k) * (k if key[1] in COUNTS else 1) for key, v in D.items()}
    if noise:
        T = tol_of(noise["sd"], k)


        src = f"the A/A of {noise.get('at') or '?'} ({noise.get('pairs')} same-build pairs, run {noise.get('run') or '?'}, {mix} mix, rig design {design})"

        own_ext = [t for t in ext if not any((t, m) in T for m in METRICS)]

        T.update({key: v for key, v in own.items() if key[0] in own_ext})  # a trigger the A/A did not time: the pairs' own spread

        T.update({key: v for key, v in own.items() if key[0] == "other" and key not in T})

        if own_ext:

            src += f"; {', '.join(own_ext)}: this run's own pair-to-pair spread (not in that A/A)"

    else:

        T = dict(own)

        own_ext = list(ext)

        src = f"THIS run's own pair-to-pair spread (no A/A noise on file for this device class, the {mix} mix and rig design {design})"

    # a floor under every tolerance of the other triggers, and of the core three when no A/A gave theirs; the other triggers are

    # veto-only while no A/A of this device and mix measured them

    floored = [*ext, *(TRIGGERS if not noise else ())]

    for t in floored:

        for m in METRICS:

            T[(t, m)] = max(FLOOR[m], T.get((t, m), float("inf")))

    if own_ext:

        src += f"; {', '.join(own_ext)} VETO-ONLY (no A/A of them for this device and mix)"

    # (2026-12-27) THE SHARE FLOOR: the core three's <=60 tolerance under an A/A is never under share_floor (the binomial noise of
    # the pooled share difference, at most FLOOR['le60']). A share near 0% gives an A/A whose pairs all differ by 0 (slow/all@6
    # typed: 0 of 209 vs 0 of 205, sd_d 0.0), and a zero tolerance made ONE switch a WORSE or a GAIN (#6571 slow read typed <=60
    # worse at 3 of 219 vs 2 of 218; #6571 normal counted typed <=60 better at +1 point against 0.59: a one-switch ARM path)
    B0, C0 = pooled_diff(good, ext, other)
    share_floored = []
    for t in (*TRIGGERS, *ext):
        if t in floored:   # (already at >= FLOOR['le60']: the share floor is never computed for them)
            continue
        f = share_floor((B0 or {}).get(t), (C0 or {}).get(t))
        if f is not None and T.get((t, "le60"), float("inf")) < f:
            T[(t, "le60")] = f
            share_floored.append(f"{t} {f:.1f}")
    if floored:

        src += f"; {', '.join(floored)}: tolerance at least {FLOOR['p50']:.0f} ms p50 and p90, {FLOOR['le60']:.0f} points <=60"
    if share_floored:
        src += f"; <=60 tolerance raised to the share floor (binomial of the pooled share, at most {FLOOR['le60']:.0f} points; the A/A's was under it): {', '.join(share_floored)}"

    return T, src, own_ext, floored


def typed_close(p):
    """(design >= 5) (close, matched) of a pair's typed steps: a ticker typed and scored on both sides (each side's first row of it,
    with its switch time), close = its two switches under TYPED_CLOSE_S apart (THE TYPED GAP)"""
    def first(s):
        out = {}
        for r in p[s]:
            if r.get("trigger") == "typed" and scored(r) and isinstance(r.get("switchAt"), (int, float)):
                out.setdefault(r.get("sym"), r)
        return out
    B, C = first("base"), first("cand")
    keys = [k for k in C if k in B]
    return sum(1 for k in keys if abs(C[k]["switchAt"] - B[k]["switchAt"]) < TYPED_CLOSE_S), len(keys), len(B) + len(C)


def typed_gap_reading(pairs):
    """(design >= 5) THE TYPED GAP over the pairs: ({close, matched, share, cells}, why or None). The why (a gate at design >= 6):
    more than TYPED_CLOSE_MAX of the matched typed steps typed under TYPED_CLOSE_S apart on the two sides"""
    close = matched = rows = 0
    cells = []
    for p in pairs:
        c, n, t = typed_close(p)
        close, matched, rows = close + c, matched + n, rows + t
        cells.append(f"{p['n']} {c}/{n}")
    share = close / matched if matched else 0.0
    # (review F3) the share of the typed rows that are matched (2 rows a matched step): a re-split of the two sides' sequences shows here
    rd = {"close": close, "matched": matched, "share": round(share, 4), "cells": cells, "typedRows": rows, "matchedShare": round(2 * matched / rows, 4) if rows else None}
    why = (f"typed: {close} of {matched} matched typed steps ({100 * share:.0f}%, more than {100 * TYPED_CLOSE_MAX:.0f}% and at least {TYPED_CLOSE_MIN}) were typed under "
           f"{TYPED_CLOSE_S:.0f} s apart on the two sides (pair close/matched: {'; '.join(cells)}): the side typing second met the server warmed "
           "by the other build's request (THE TYPED GAP did not hold)") if matched and close >= TYPED_CLOSE_MIN and share > TYPED_CLOSE_MAX else None
    return rd, why


def typed_gap_line(tg, design):
    """the printed line of THE TYPED GAP (A/B and A/A)"""
    ms = "-" if tg.get("matchedShare") is None else f"{100 * tg['matchedShare']:.0f}%"
    return (f"THE TYPED GAP (design {design}: {'a gate' if design >= 6 else 'printed, not a gate (design 6 spaces them)'}): {tg['close']} of {tg['matched']} matched typed "
            f"steps typed under {TYPED_CLOSE_S:.0f} s apart on the two sides ({100 * tg['share']:.0f}%; from design 6 at most {100 * TYPED_CLOSE_MAX:.0f}% or fewer than "
            f"{TYPED_CLOSE_MIN}); matched typed / typed rows {ms} ({2 * tg['matched']} of {tg['typedRows']}); pair close/matched: {'; '.join(tg['cells'])}")


def typed_wait_cells(pairs):
    """(design >= 6, review F2) per side, typed p50 of the rows whose gap waited more than TYPED_WAITED_MS against the rest:
    {side: (n waited, p50 waited, n not, p50 not)}. Only the follower ever idles before its switch: this says whether it pays"""
    out = {}
    for s in SIDES:
        rows = [r for p in pairs for r in p[s] if r.get("trigger") == "typed" and scored(r)]
        w = [r["ms"] for r in rows if ((r.get("typedGap") or {}).get("waitedMs") or 0) > TYPED_WAITED_MS]
        n = [r["ms"] for r in rows if ((r.get("typedGap") or {}).get("waitedMs") or 0) <= TYPED_WAITED_MS]
        out[s] = (len(w), pct(w, 50) if w else None, len(n), pct(n, 50) if n else None)
    return out


def run_ab(pairs, device, noise, min_pairs, ci_on=True):
    if smoke_pairs(pairs):   # (THE SMOKE: never graded)
        return run_smoke(pairs, device)
    good = [p for p in pairs if p["ok"]]
    k = len(good)
    lines = [f"## cloud A/B ({device} device): {k} valid pairs of {len(pairs)}", ""]
    for p in pairs:
        if not p["ok"]:
            lines.append(f"- pair {p['n']} not counted: {'; '.join(p['why'])}")
    if k < 1:
        lines.append("VERDICT: MORE (no valid pair)")
        return 4, lines, {"verdict": "MORE", "why": "no valid pair", "valid": 0}
    mark_quiet(good)
    why_not = gradable(good)
    ext = tuple(t for t in EXTRA if why_not.get(t) is None)
    asked = asked_of(pairs)
    mix = mix_of(pairs)
    other = mix == "all"
    if mix == "all":
        min_pairs = max(min_pairs, MIN_PAIRS_ALL)
    design = design_of(pairs) or 1
    if noise and (noise.get("mix", "core") != mix or int(noise.get("design") or 1) != design):
        noise = None  # (main reads the entry of this mix and design; a caller's noise of another mix or rig design is never used)
    B, C = pooled_diff(good, ext, other)
    D = diffs_of(good, ext, other)
    T, src, own_ext, floored = tolerance_table(good, ext, other, noise, k, mix, design)
    gain_tol, fam = [], {}   # the gains past their tolerance (the rule before THE GAIN BUDGET); {(trigger, reading): past its tolerance}
    # (design >= 5, review R5-4) THE PAIRED DATE ESTIMATOR replaces the date p50 in the grade; the p50 is printed beside it
    phl = phl_reading(good, noise, B["date"]["p50"] if "date" in B and B["date"].get("n") else None) if design >= 5 and "date" in ext else None
    # THE CALIBRATED VETO (2026-12-27): the WORSE side reads TW (T where the calibration holds no reading); gains read T;
    # each reading against the larger of its A/A spread and this run's own (veto_own)
    own_v = veto_own(D, phl["perPair"] if phl else [], k)
    TV = veto_table(noise, k, ext, own_ext, floored, B, C, own_v)
    TW = {**T, **(TV or {})}
    # (review #6616, finding 1) the A/A's tolerance alone (cAA(k) * sqrt(a + b/k), floors kept; cAA the family's 90% against the A/A's
    # spread alone, so a same build crosses it in ~10% of runs): a reading past it but within this run's own
    # spread is UNRESOLVED (MORE, never an ARM). The own spread may only turn a veto into "not shown", never into "within noise": a
    # regression in some pairs only (or one that scales with each pair's level) widens the run's own spread by itself
    TM = veto_table(noise, k, ext, own_ext, floored, B, C, aa=True) if TV is not None else None
    noisier = []

    def past_aa(key, x, tw, unit, floor=0.0):
        tm = (TM or {}).get(key)
        if tm is None or not (max(floor, tm) < x <= tw):
            return False
        tm = max(floor, tm)
        noisier.append(f"{key[0]} {'paired' if key[1] == 'phl' else '<=60' if key[1] == 'le60' else key[1]} {x:+.1f}{unit} past its A/A's tolerance {tm:.1f}{unit} but within this run's own spread "
                       f"({tw:.1f}{unit}): this run is noisier than its A/A on it")
        return True
    cal = (noise or {}).get("veto") if TV is not None else None
    if cal:
        on = cal["calibratedOn"]
        veto_line = (f"THE CALIBRATED VETO: a reading is WORSE past c(k) * sqrt(a + b/k) (its own between-run spread, fitted to the A/A's pairs "
                     f"resampled at {', '.join(str(x) for x in on.get('ks') or [])} pairs; no sqrt(k) assumed), c({k}) = {veto_c(cal, k):.2f} for a family-wise "
                     f"{cal['fw']:.0%} false WORSE; calibrated on run {on.get('run') or '?'} pairs {', '.join(map(str, on['pairs']))}"
                     + (f"; held out: {cal['heldOut'].get('summary')}" if isinstance(cal.get("heldOut"), dict) and cal["heldOut"].get("summary") else "")
                     + f"; past cAA({k}) * sqrt(a + b/k) = {veto_c(cal, k, 'cAA'):.2f} * its A/A spread but not WORSE: UNRESOLVED (this run is noisier than its A/A; MORE, never an ARM)"
                     + "; gains read the A/A tolerance and THE GAIN BUDGET")
    else:
        veto_line = (f"VETO NOT CALIBRATED: {(noise or {}).get('vetoWhy') or 'no A/A noise on file'}; the WORSE side reads the legacy tolerance "
                     "(1.645 * sd_d / sqrt(k), one-sided 95% per reading: same builds read some WORSE in ~31-42% of 8-pair runs)")
    ci = bootstrap(good, extra=ext) if k >= 2 and ci_on else {}   # (printed only; --pseudo-ab skips it)
    lines += [f"tolerance: one-sided 95%, from {src}; k = {k}", veto_line, "",
              "| trigger | cand n / p50 / p90 / <=60 | base n / p50 / p90 / <=60 | d p50 / p90 / <=60 | tol p50 / p90 / <=60 | 90% interval of d (p50; <=60) | reading |", "|---|---|---|---|---|---|---|"]
    worse, gain, wide, unresolved, tails, worse_tol = [], [], [], [], {}, []
    phl_v = phl_veto(phl, TV)
    for t in (*TRIGGERS, *ext):
        b, c, r, g, u = B[t], C[t], [], [], []
        tp50, tp90, tle = T.get((t, "p50"), float("inf")), T.get((t, "p90"), float("inf")), T.get((t, "le60"), float("inf"))
        wp50, wp90, wle = TW.get((t, "p50"), float("inf")), TW.get((t, "p90"), float("inf")), TW.get((t, "le60"), float("inf"))
        paired = t == "date" and design >= 5
        if paired:
            pd = paired_decision(phl_v, tuple(x for x, ok in (("date|phl", aa_phl(noise)[0] is not None), ("date|pos", aa_pos(noise) is not None)) if not ok))
            r += pd["worse"]
            u += pd["marks"]
            unresolved += pd["unresolved"]
            if phl is not None:   # its tolerance in ms of base's quiet-date median stands for the p50's in the coarseness rule
                tp50 = (math.exp(phl["tol"]) - 1) * b["p50"] if phl["tol"] is not None and b.get("n") else float("inf")
                wv = phl_v.get("tolVeto", phl["tol"])
                wp50 = (math.exp(wv) - 1) * b["p50"] if wv is not None and b.get("n") else float("inf")
        elif compare_metric("p50", b, c, wp50) == "worse":
            r.append("p50 worse")
        elif b.get("n") and c.get("n") and past_aa((t, "p50"), c["p50"] - b["p50"], wp50, " ms"):
            u.append("p50 noisier than its A/A")
        if paired and phl_v is not None and "tolVeto" in phl_v and phl_v["reading"] != "worse" and past_aa(("date", "phl"), phl_v["E"], phl_v["tolVeto"], ""):
            u.append("paired noisier than its A/A")
        sw = swap_test(good, t) if k >= 2 else None
        tail = {"d": c["p90"] - b["p90"], "tol": None if math.isinf(wp90) else wp90, "swap": sw, "reading": "within noise", "decidedBy": "tolerance"}
        if c["p90"] - b["p90"] > wp90:
            if k < SWAP_MIN_PAIRS or sw is None:
                r.append("p90 worse")
                tail.update(reading="worse", decidedBy=f"tolerance (fewer than {SWAP_MIN_PAIRS} pairs: the swap test cannot reach p < {SWAP_ALPHA})")
            elif sw["p"] < SWAP_ALPHA:
                r.append("p90 worse")
                tail.update(reading="worse", decidedBy="swap test")
            else:
                u.append("p90 unresolved")
                unresolved.append(f"{t} p90 {c['p90'] - b['p90']:+.0f} ms past its tolerance {wp90:.0f} but not across pairs (swap p {sw['p']:.2f}; chance reaches {sw['null95']:+.0f} ms in this run)")
                tail.update(reading="unresolved", decidedBy="swap test")
        if tail["reading"] == "within noise" and b.get("n") and c.get("n") and past_aa((t, "p90"), c["p90"] - b["p90"], wp90, " ms"):
            u.append("p90 noisier than its A/A")
            tail.update(reading="unresolved", decidedBy="past the A/A's tolerance, within the run's own spread")
        tails[t] = tail
        if compare_metric("le60", b, c, wle) == "worse":
            r.append("<=60 worse")
        elif b.get("n") and c.get("n") and past_aa((t, "le60"), b["le60"] - c["le60"], wle, " pt"):
            u.append("<=60 noisier than its A/A")
        if paired:
            g += pd["gain"]
        elif compare_metric("p50", b, c, tp50) == "better":
            g.append("p50 better")
        if compare_metric("le60", b, c, tle) == "better":
            g.append("<=60 better")
        if r:
            worse.append(f"{t} {'+'.join(r)}")
        rt = list(r)  # the same trigger read by the tolerance alone (an unresolved tail counted WORSE, as before the swap test)
        if u:
            rt.insert(1 if "p50 worse" in r else 0, "p90 worse")
        if rt:
            worse_tol.append(f"{t} {'+'.join(rt)}")
        if g and t in own_ext:  # veto-only: printed, never counted (no A/A of this trigger for this device and mix)
            g = [f"{x} (not counted: veto-only)" for x in g]
        elif g and not (paired and not pd["gainCounts"]):   # (a veto-only paired gain is printed, never counted)
            gain_tol.append(f"{t} {'+'.join(g)}")
        if t not in own_ext:   # THE GAIN BUDGET's family: every gain reading this run could count, past its tolerance or not
            for lab in (["paired better"] if paired and pd["gainCounts"] else [] if paired else ["p50 better"]) + ["<=60 better"]:
                fam[(t, lab)] = lab in g
        if (wp50 > GOAL_P50 or wle > GOAL_LE60) and t in TRIGGERS:   # (the veto's tolerance: can this run rule a loss of the goal's size out)
            wide.append(t)
        if (wp50 > GOAL_P50 or wle > GOAL_LE60) and t in asked:  # asked and too coarse to rule a loss out: never an ARM
            u.append("too coarse")
            unresolved.append(f"{t} too coarse to rule out a loss: tolerance {wp50:.0f} ms p50 / {wle:.0f} points <=60, wider than the goal {GOAL_P50:.0f} / {GOAL_LE60:.0f}")
        i50, i60 = ci.get((t, "p50")), ci.get((t, "le60"))
        lines.append(f"| {t} | {side_cell(c)} | {side_cell(b)} | "
                     f"{c['p50'] - b['p50']:+.0f} / {c['p90'] - b['p90']:+.0f} / {c['le60'] - b['le60']:+.0f} | {wp50:.1f} / {wp90:.1f} / {wle:.1f}"
                     f"{'' if (wp50, wle) == (tp50, tle) else f' (gain {tp50:.1f} / {tle:.1f})'} | "
                     f"{'[%s, %s]; [%s, %s]' % (f1(i50[0]), f1(i50[1]), f1(i60[0]), f1(i60[1])) if i50 and i60 else '-'} | {', '.join(r + u + g) or 'within noise'} |")
    # THE GAIN BUDGET (2026-12-27): a gain past its tolerance counts only when its own test survives Holm across the family
    gps = {key: (paired_gain_p(phl, noise) if key[1] == "paired better" else swap_gain_p(good, key[0], "p50" if key[1] == "p50 better" else "le60"))
           if k >= 2 else None for key in fam}
    held = holm(gps)
    gain_unconfirmed = []
    for t in (*TRIGGERS, *ext):
        ok = [lab for (tt, lab), past in fam.items() if tt == t and past and (tt, lab) in held]
        no = [lab for (tt, lab), past in fam.items() if tt == t and past and (tt, lab) not in held]
        if ok:
            gain.append(f"{t} {'+'.join(ok)}")
        if no:
            gain_unconfirmed.append(f"{t} {'+'.join(no)}")
    budget = {"alpha": GAIN_ALPHA, "family": len(fam), "p": {f"{a} {b}": (None if v is None else round(v, 4)) for (a, b), v in gps.items()},
              "pastTol": [f"{a} {b}" for (a, b), past in fam.items() if past], "confirmed": gain, "unconfirmed": gain_unconfirmed}
    lines += ["", f"THE GAIN BUDGET: {len(fam)} gain readings, Holm at {GAIN_ALPHA:.0%} family-wise (each reading's own test: the swap test of its "
              f"pooled number, the paired date its t test); past the tolerance: {', '.join(budget['pastTol']) or 'none'}; confirmed: "
              f"{', '.join(gain) or 'none'}" + (f"; NOT confirmed (MORE, never an ARM on them): {', '.join(gain_unconfirmed)}" if gain_unconfirmed else "")
              + "; p: " + ", ".join(f"{key} {'-' if v is None else f'{v:.4f}'}" for key, v in budget["p"].items())]
    no_meta = [p["n"] for p in pairs if p.get("noMeta")]
    if no_meta:  # (a pair with no pair.json: its mix and the triggers it asked are not known, so the run is never read as core)
        unresolved.append(f"pair.json missing on pair {', '.join(no_meta)}: the mix and the triggers asked are not known")
    tv_pct = None if not phl_v or "tolVeto" not in phl_v else 100 * (math.exp(phl_v["tolVeto"]) - 1)
    if phl:
        lines += ["", f"DATE, PAIRED (design 5: it REPLACES the date p50 in the grade; position-stratified Hodges-Lehmann of the matched steps' ln(cand) - ln(base), "
                  f"the mean over {phl['pairs']} pairs): {phl['E']:+.4f} ({f1(phl['pct'])}%{'' if phl['ms'] is None else ', ' + f1(phl['ms']) + ' ms'}), tolerance "
                  f"{f0(phl['tolPct'])}% ({phl['from']}, one-sided {PHL_Q:.0%}, floor {PHL_FLOOR} log){' VETO-ONLY until a design-5 A/A of date|phl' if phl['vetoOnly'] else ''}"
                  f"{'' if tv_pct is None else f'; WORSE past the calibrated veto {tv_pct:.1f}%'}; "
                  f"detectable at 80% about {f0(phl['detectablePct'])}%; slot 2 - slot 1 {'-' if phl['slotTerm'] is None else '%+.4f' % phl['slotTerm']}; {phl_v['reading']}",
                  f"  (the unpaired date p50, printed for one release as a cross-check, not in the grade: cand {f0(C['date']['p50'])} vs base {f0(B['date']['p50'])} ms)"]
    elif design >= 5 and "date" in ext:
        lines += ["", "DATE, PAIRED: not read (fewer than 2 pairs with matched quiet steps in each stratum)"]
    if design >= 5:   # (round 9, review guard a) the wrong bars must not decide date or range
        gl, gu = wrong_bar_guard(good, noise, phl, T, ext, B["date"]["p50"] if "date" in B and B["date"].get("n") else None)
        if gl:
            lines += ["", "WRONG BARS (guard a): date and range read again without the steps where either side drew wrong bars; a class that changes is MORE", *gl]
        unresolved.extend(gu)
    # (design >= 5) THE TYPED GAP: printed at design 5, a gate from design 6 (outside the tripwires' budget, like the plan's gates)
    tg, tg_why = typed_gap_reading(good) if design >= 5 else (None, None)
    if tg and tg["matched"]:
        lines += ["", typed_gap_line(tg, design)]
    if design >= 6 and tg_why:
        unresolved.append(tg_why)
    if design >= OWN_AA_FROM and mix == "all" and not noise:   # (design 7) fails closed: never another design's noise, never the pairs' own
        unresolved.append(f"rig design {design} needs its own A/A before an ARM: no {noise_key(device, mix, design)} in noise.json (a range press's first paint "
                          f"and the staged counts changed meaning at design {OWN_AA_FROM}; design {design - 1}'s noise is never read for it)")
        lines += ["", f"RIG DESIGN {design}: NO A/A OF THIS DESIGN ON FILE ({noise_key(device, mix, design)}): never an ARM (the noise of another design is never read)"]
    tw = tripwires(good, noise, design, ext, asked)   # (the date turns' tripwires, one budget)
    unresolved.extend(tw["unresolved"])
    lines += tw["lines"]
    order, settle = tw["order"], tw["settle"]
    not_graded = {t: why_not[t] for t in asked if why_not.get(t)}
    for t, why in not_graded.items():  # asked and not graded: never an ARM
        unresolved.append(f"{t} not graded: {why}")
        lines.append(f"| {t} | - | - | - | - | - | NOT GRADED (asked): {why} |")
    lines += ["", "THE TAIL (p90): past its tolerance it is WORSE only if the swap test agrees (the two sides of every pair exchanged in every way; "
              f"p = the share of orientations at least as bad as the measured one; WORSE at p < {SWAP_ALPHA}, from {SWAP_MIN_PAIRS} valid pairs):", "",
              "| trigger | pooled p90 d | tol | swap p | chance's reach in this run (95th pct of the swaps) | tail reading | decided by |", "|---|---|---|---|---|---|---|"]
    for t in (*TRIGGERS, *ext):
        x, sw = tails[t], tails[t]["swap"]
        lines.append(f"| {t} | {x['d']:+.0f} | {f0(x['tol'])} | {'-' if not sw else ('%.3f' % sw['p']) + ('' if sw['exact'] else ' (drawn)')} | "
                     f"{'-' if not sw else '%+.0f' % sw['null95']} | {x['reading']} | {x['decidedBy'] if x['reading'] != 'within noise' else 'tolerance'} |")
    # THE COUNTS a member sees go wrong: the excess of the candidate, per pair, read by the swap test (CORRECTNESS above)
    counts = {}
    for key in COUNTS:
        tol = TW.get(("all", key))
        if tol is None and key != "staged":  # an A/A on file from before this count was kept: the pairs' own spread
            tol = t95(k - 1) * (sd(D.get(("all", key)) or []) or float("inf")) / math.sqrt(k) * k
        tol = max(COUNT_FLOOR[key], float("inf") if tol is None else tol)
        d = D.get(("all", key)) or []
        sw = swap_sum(d) if k >= 2 else None
        reading, by = count_reading(key, C[key] - B[key], tol, sw, k, calibrated=TV is not None and ("all", key) in TV)
        if reading == "within noise" and key != "stub" and past_aa(("all", key), C[key] - B[key], tol, "", COUNT_FLOOR[key]):
            reading, by = "unresolved", "own spread"   # (its line is in `noisier`)
        counts[key] = {"cand": C[key], "base": B[key], "d": C[key] - B[key], "perPair": d, "tol": None if math.isinf(tol) else tol, "swap": sw,
                       "reading": reading, "decidedBy": by}
    cs, cw, cu = counts["staged"], counts["wrongBar"], counts["stub"]
    staged_worse = cs["d"] > cs["tol"] if cs["tol"] is not None else False  # the tolerance alone (the rule before the swap test)
    if staged_worse:
        worse_tol.append("staged")
    if k < SWAP_MIN_PAIRS and staged_worse:  # too few pairs for the swap test: the tolerance alone decides, as before
        cs.update(reading="worse", decidedBy=f"tolerance (fewer than {SWAP_MIN_PAIRS} pairs: the swap test cannot reach p < {SWAP_ALPHA})")
    if cs["reading"] == "worse":
        worse.append("staged" + (f" {cs['cand']} vs {cs['base']} (swap p {cs['swap']['p']:.3f})" if cs["decidedBy"] == "swap test" else ""))
    elif cs["reading"] == "unresolved" and cs["decidedBy"] != "own spread":
        unresolved.append(f"staged {cs['cand']} vs {cs['base']}: {cs['d']:+d} past its tolerance {cs['tol']:.0f} but not across pairs (swap p {cs['swap']['p']:.2f})")
    if cw["reading"] == "worse":
        worse.append(f"wrong bars {cw['cand']} vs {cw['base']} (swap p {cw['swap']['p']:.3f})")
    elif cw["reading"] == "unresolved" and cw["decidedBy"] != "own spread":
        unresolved.append(f"wrong bars {cw['cand']} vs {cw['base']}: {cw['d']:+d} past its tolerance {cw['tol']:.1f} but not confirmed across pairs "
                          + (f"(swap p {cw['swap']['p']:.2f})" if cw["decidedBy"] == "swap test" else f"({cw['decidedBy']})"))
    cu.update(reading="worse" if C["stub"] > 0 else "within noise", decidedBy="any stub on the candidate")
    if C["stub"] > 0:
        worse.append("stub")
        worse_tol.append("stub")
    # the same counts on the OTHER switches (mix all): tf, date, range and the range board's clicks
    xcounts = {}
    for key in COUNTS if other else ():
        tol = max(COUNT_FLOOR[key], TW.get(("other", key), float("inf")))
        d = D.get(("other", key)) or []
        sw = swap_sum(d) if k >= 2 else None
        ex = C["x" + key] - B["x" + key]
        if key == "stub":
            reading, by = ("worse" if C["xstub"] > 0 else "within noise"), "any stub on the candidate"
        else:
            reading, by = count_reading(key, ex, tol, sw, k, calibrated=TV is not None and ("other", key) in TV)
            if reading == "within noise" and past_aa(("other", key), ex, tol, "", COUNT_FLOOR[key]):
                reading, by = "unresolved", "own spread"   # (its line is in `noisier`)
            if reading == "within noise" and ex > 0 and math.isinf(tol):
                reading, by = "unresolved", "no tolerance to read the excess against"
        xcounts[key] = {"cand": C["x" + key], "base": B["x" + key], "d": ex, "perPair": d, "tol": None if math.isinf(tol) else tol, "swap": sw, "reading": reading, "decidedBy": by}
        if reading == "worse":
            worse.append(f"{key} on the other switches {C['x' + key]} vs {B['x' + key]}")
            worse_tol.append(f"{key} (other switches)")
        elif reading == "unresolved" and by != "own spread":
            unresolved.append(f"{key} on the other switches {C['x' + key]} vs {B['x' + key]}: {ex:+d} ({by})")

    def swap_cell(x):
        sw = x["swap"]
        return "-" if not sw else ("%.3f" % sw["p"]) + ("" if sw["exact"] else " (drawn)")
    lines += ["", f"THE COUNTS (pooled; per pair cand - base; swap p = the share of the 2^k sign flips of the pairs at least as bad; "
              f"WORSE at swap p < {SWAP_ALPHA} from {SWAP_MIN_PAIRS} valid pairs, past the tolerance but not confirmed UNRESOLVED; "
              f"staged with fewer pairs: its tolerance alone; ANY stub on cand is NO-ARM):", "",
              "| count (pooled) | cand | base | per pair cand - base | tol | swap p | reading |", "|---|---|---|---|---|---|---|",
              f"| wrong bars (switches with candles unlike the server) | {cw['cand']} | {cw['base']} | {' '.join('%+d' % x for x in cw['perPair'])} | {f0(cw['tol'])} | {swap_cell(cw)} | {cw['reading']} |",
              f"| staged charts | {cs['cand']} | {cs['base']} | {' '.join('%+d' % x for x in cs['perPair'])} | {f0(cs['tol'])} | {swap_cell(cs)} | {cs['reading']} |",
              f"| stub charts (a forming bar with no tail under the device copy) | {cu['cand']} | {cu['base']} | {' '.join('%+d' % x for x in cu['perPair'])} | 0 on cand | {swap_cell(cu)} | {'NO-ARM' if C['stub'] else 'ok'} |",
              f"| staged after a device-copy first frame (a rail, not in the rule) | {C['devStaged']} | {B['devStaged']} | - | - | - | - |",
              f"| hangs | {C['hang']} | {B['hang']} | - | - | - | - |",
              f"| rig errors / void switches | {C['rigError']} / {C['void']} | {B['rigError']} / {B['void']} | - | - | - | - |"]
    kinds_cell = lambda X: "; ".join(f"{k} {n}" for k, n in X.get("wrongKinds", {}).items()) or "none"  # noqa: E731
    lines += ["", "wrong bars by kind (switches; one switch can carry more than one kind): "
              f"cand {kinds_cell(C)} | base {kinds_cell(B)}"]
    mt = matched(good)
    lines += ["", "matched switches (the same ticker by the same trigger on both sides of a pair; cand - base; never in the rule):", ""]
    lines += ["| trigger | n | median d ms | 90% interval | crossed to <=60 | crossed to >60 |", "|---|---|---|---|---|---|"]
    for t in TRIGGERS:
        m = mt[t]
        if m["n"]:
            lines.append(f"| {t} | {m['n']} | {m['median']:+.0f} | [{f1(m['lo'])}, {f1(m['hi'])}] | {m['better']} | {m['worse']} |")
    pm = [(p, metrics_ext(p["cand"]), metrics_ext(p["base"])) for p in good]   # (each side's numbers once)
    lines += ["", "per pair (cand - base, p50 ms / <=60 points): " + "; ".join(
        f"{p['n']}[{'cand' if (p['meta'].get('slots') or {}).get('cand') == 1 else 'base'} first] " + " ".join(
            f"{t[0]} {mc[t]['p50'] - mb[t]['p50']:+.0f}/{mc[t]['le60'] - mb[t]['le60']:+.0f}" for t in TRIGGERS) for p, mc, mb in pm)]
    if xcounts:  # (mix all) the same counts on the OTHER switches
        lines += ["", "THE COUNTS on the other switches (tf, date, range, the range board's clicks; the same rule):", "",
                  "| count (pooled) | cand | base | per pair cand - base | tol | swap p | reading |", "|---|---|---|---|---|---|---|"]
        for key, x in xcounts.items():
            lines.append(f"| {key} | {x['cand']} | {x['base']} | {' '.join('%+d' % y for y in x['perPair'])} | "
                         f"{'0 on cand' if key == 'stub' else f0(x['tol'])} | {swap_cell(x)} | {x['reading']} |")
    unresolved.extend(noisier)   # (review #6616: past the A/A's tolerance, within the run's own spread: never an ARM)
    v, code, why = decide(worse, unresolved, gain, wide, k, min_pairs, gain_unconfirmed)
    v_tol, _c, why_tol = decide(worse_tol, [], gain_tol, wide, k, min_pairs)
    lines += ["", f"VERDICT: {v} ({why})"]
    if (v, why) != (v_tol, why_tol):
        lines.append(f"(the tolerance alone, the rule before the swap test: {v_tol} ({why_tol}); "
                     + ("the swap test decided)" if v != v_tol else "the same verdict)"))
    out = {"verdict": v, "why": why, "valid": k, "pairs": len(pairs), "worse": worse, "gain": gain, "unresolved": unresolved,
           "graded": [*TRIGGERS, *ext], "asked": list(asked), "mix": mix, "design": design, "datePaired": phl, "datePos": tw["pos"], "dateOrder": order, "settle": settle, "crossWarm": tw["warm"], "typedGap": tg, "tripped": tw["tripped"], "vetoOnly": list(own_ext),
           "otherCounts": {key: {kk: x[kk] for kk in ("cand", "base", "d", "perPair", "reading", "decidedBy")} for key, x in xcounts.items()}, "notGraded": {t: w for t, w in why_not.items() if w and (t in asked or w != "no scored switch")},
           "verdictTolOnly": v_tol, "whyTolOnly": why_tol, "gainBudget": budget, "gainTolOnly": gain_tol,
           "counts": {key: {"cand": x["cand"], "base": x["base"], "d": x["d"], "perPair": x["perPair"], "tol": None if x["tol"] is None else round(x["tol"], 2),
                            "swapP": None if not x["swap"] else round(x["swap"]["p"], 4), "reading": x["reading"], "decidedBy": x["decidedBy"]} for key, x in counts.items()},
           "tail": {t: {"d": round(x["d"], 2), "tol": None if x["tol"] is None else round(x["tol"], 2), "swapP": None if not x["swap"] else round(x["swap"]["p"], 4),
                        "swapNull95": None if not x["swap"] else round(x["swap"]["null95"], 2), "reading": x["reading"], "decidedBy": x["decidedBy"]} for t, x in tails.items()},
           "pooled": {"cand": C, "base": B}, "tol": {f"{a}|{b}": (None if math.isinf(x) else round(x, 2)) for (a, b), x in T.items()},
           "tolVeto": {f"{a}|{b}": (None if math.isinf(x) else round(x, 2)) for (a, b), x in TW.items()}, "vetoCalibrated": TV is not None,
           "tolVetoAA": None if TM is None else {f"{a}|{b}": round(x, 2) for (a, b), x in TM.items()}, "noisierThanAA": noisier,
           "veto": None if not cal else {"c": round(veto_c(cal, k), 4), "fw": cal["fw"], "calibratedOn": cal["calibratedOn"]},
           "vetoWhy": None if cal else ((noise or {}).get("vetoWhy") or "no A/A noise on file"),
           "noiseFrom": "aa" if noise else "pairs", "matched": mt, "load": load_facts(pairs)}
    return code, lines, out


def decide(worse, unresolved, gain, wide, k, min_pairs, gain_unconfirmed=()):
    """(verdict, exit code, why) of the readings: a WORSE first, then too few pairs, then an UNRESOLVED tail or count (never an ARM),
    then a confirmed gain (ARM), then a gain past its tolerance that THE GAIN BUDGET did not confirm (MORE)."""
    if worse:
        return "NO-ARM", 1, "worse on " + "; ".join(worse)
    if k < min_pairs:
        return "MORE", 4, f"only {k} valid pairs (wanted {min_pairs})" + (f"; so far a gain on {'; '.join(gain)}" if gain else "")
    if unresolved:
        return "MORE", 4, "unresolved (neither shown nor ruled out across the pairs): " + "; ".join(unresolved) + (f"; a gain on {'; '.join(gain)}" if gain else "")
    if gain:
        return "ARM", 0, "gain on " + "; ".join(gain)
    if gain_unconfirmed:
        return "MORE", 4, (f"a gain past its tolerance on {'; '.join(gain_unconfirmed)} that THE GAIN BUDGET does not confirm (Holm at {GAIN_ALPHA:.0%} "
                           "across the gain readings): never an ARM; more pairs can confirm it")
    if wide:
        return "MORE", 4, f"no gain and no loss yet, and the tolerance is still wider than the goal on {', '.join(wide)}"
    return "NO-ARM", 3, "no gain beyond noise"


def load_lines(facts):
    if not facts or not facts.get("browsers"):
        return []
    fam = facts["families"]
    out = ["", f"load on production: {facts['browsers']} signed-in browsers ('edge-r2' = device packs and deep history, answered by the edge from R2, never by the web pod); requests a minute per browser, busiest minute (mean): " + ", ".join(
        f"{f} {v['peakPerMin']} ({v['meanPerMin']})" for f, v in sorted(fam.items())) + f"; HTTP 429/503 answers: {facts['refused'] or 'none'}"]
    if facts.get("routes"):
        out.append("busiest routes, requests in all browsers together: " + ", ".join(f"{r} {c}" for r, c in facts["routes"].items()))
    for f, by in sorted((facts.get("edgeCache") or {}).items()):
        tot = sum(by.values())
        if tot and f == "market-data":
            hit = sum(c for st, c in by.items() if st in ("hit", "revalidated", "updating", "stale"))
            out.append(f"{f}: {100 * hit / tot:.0f}% answered by the edge's cache ({', '.join(f'{st} {c}' for st, c in sorted(by.items(), key=lambda kv: -kv[1]))})")
    if facts.get("packsWaitSec"):
        w = facts["packsWaitSec"]
        out.append(f"device packs on a new profile: held after {w['min']:.0f}-{w['max']:.0f} s (median {w['median']:.0f} s), before anything was timed")
    return out


def swap_pair(p):
    """the pair with its two sides exchanged (rows, rig-meta sides, slots, unreliable): a same-build pair read the other way round"""
    q, meta = dict(p), dict(p["meta"])
    q["base"], q["cand"] = p["cand"], p["base"]
    for key in ("sides", "slots"):
        if isinstance(meta.get(key), dict):
            meta[key] = {**meta[key], "base": meta[key].get("cand"), "cand": meta[key].get("base")}
    q["meta"] = meta
    if isinstance(p.get("unreliable"), dict):
        q["unreliable"] = {"base": p["unreliable"].get("cand"), "cand": p["unreliable"].get("base")}
    return q


def tripwire_run(pairs, noise):
    """the date turns' tripwires (and the 25% turns gate) of one run read as an A/B: [rule tripped, ...]"""
    good = [p for p in pairs if p["ok"]]
    mark_quiet(good)
    gr = gradable(good)
    ext = tuple(t for t in EXTRA if gr.get(t) is None)
    asked = asked_of(good)
    tw = tripwires(good, noise, design_of(good) or 1, ext, asked)
    return tw["tripped"] + (["gate"] if "date" in asked and gr.get("date") and gr["date"] != "no scored switch" and "turns" in gr["date"] else [])


def guard_run(pairs, noise):
    """(round 10, review G1) guard (a) of one run read as an A/B, with the grade's own tolerances (tolerance_table) and the paired
    date reading: its unresolved [why, ...]. Outside THE TRIPWIRES' BUDGET: its same-build MORE rate is printed beside it"""
    good = [p for p in pairs if p["ok"]]
    mark_quiet(good)
    design = design_of(good) or 1
    if design < 5 or not good:
        return []
    ext = tuple(t for t in EXTRA if gradable(good).get(t) is None)
    mix = mix_of(good)
    if noise and (noise.get("mix", "core") != mix or int(noise.get("design") or 1) != design):
        noise = None
    T = tolerance_table(good, ext, mix == "all", noise, len(good), mix, design)[0]
    B = pooled_diff(good, ext, mix == "all")[0] or {}
    bm = B["date"]["p50"] if "date" in B and B["date"].get("n") else None
    phl = phl_reading(good, noise, bm) if "date" in ext else None
    return wrong_bar_guard(good, noise, phl, T, ext, bm)[1]


def grade_reads(pairs, noise):
    """(2026-12-27) the tolerance-decided readings of one run read as an A/B, with the grade's own tolerances (tolerance_table):
    ["<trigger> <metric> worse|better", ...] for p50 and the <=60 share (the date p50 at design >= 5 is the paired reading's, apart).
    --pseudo-ab counts them: on an A/A every one is a false WORSE or GAIN (one-sided 95% each)"""
    good = [p for p in pairs if p["ok"]]
    if not good:
        return []
    mark_quiet(good)
    design = design_of(pairs) or 1   # (review #6593 r2 nit 3: mix and design from every pair, as run_ab reads them)
    ext = tuple(t for t in EXTRA if gradable(good).get(t) is None)
    mix = mix_of(pairs)
    if noise and (noise.get("mix", "core") != mix or int(noise.get("design") or 1) != design):
        noise = None
    T, _src, own_ext, floored = tolerance_table(good, ext, mix == "all", noise, len(good), mix, design)
    B, C = pooled_diff(good, ext, mix == "all")
    TW = {**T, **(veto_table(noise, len(good), ext, own_ext, floored, B, C, veto_own(diffs_of(good, ext, mix == "all"), [], len(good))) or {})}   # (THE CALIBRATED VETO: a WORSE reads its tolerance)
    out = []
    for t in (*TRIGGERS, *ext):
        b, c = (B or {}).get(t) or {}, (C or {}).get(t) or {}
        if not b.get("n") or not c.get("n"):
            continue
        for m in ("p50", "le60"):
            if m == "p50" and t == "date" and design >= 5:
                continue
            w, g = compare_metric(m, b, c, TW.get((t, m), float("inf"))), compare_metric(m, b, c, T.get((t, m), float("inf")))
            rd = "worse" if w == "worse" else "better" if g == "better" and t not in own_ext else None   # (a veto-only gain: never counted)
            if rd:
                out.append(f"{t} {m} {rd}")
    return out


def apply_effect(run, spec):
    """a synthetic effect on the candidate's rows of a pseudo-A/B (copies; the A/A's rows are never touched). spec "<trigger>*<f>":
    every scored ms of the trigger times f ("date*0.9" a 10% date gain, "date*1.1" a 10% loss); "<trigger>-le60:<points>": that many
    points of the trigger's switches moved from <= 60 ms to over it (the ones nearest 60 first, mirrored about 60.5 ms)"""
    if not spec:
        return run
    out = []
    for p in run:
        q = dict(p)
        q["cand"] = [dict(r) for r in p["cand"]]
        if "*" in spec:
            t, f = spec.split("*")
            for r in q["cand"]:
                if r.get("trigger") == t and isinstance(r.get("ms"), (int, float)):
                    r["ms"] = r["ms"] * float(f)
        else:
            t, pts = spec.split("-le60:")
            rows = [r for r in q["cand"] if r.get("trigger") == t and scored(r)]
            fast = sorted((r for r in rows if r["ms"] <= 60), key=lambda r: -r["ms"])
            for r in fast[:round(float(pts) / 100 * len(rows))]:
                r["ms"] = 121 - r["ms"]
        out.append(q)
    return out


def pseudo_ab(pairs, noise, n=200, seed=1, device=None, k=0, effect=None):
    """`--pseudo-ab N`: N pseudo-A/Bs of an A/A's pairs (each pair's sides swapped by a coin flip), their tripwires read; every MORE
    from them is a false one. {"runs", "falseMore" (any tripwire), "perRule" {rule: rate}, "budget"}; with a device (2026-12-27,
    THE GAIN BUDGET) each one also read by the FULL verdict (run_ab): "verdicts" {verdict: runs} and "falseArm" with its Wilson 95%; "grade"
    {"<trigger> <metric> worse|better": rate} (grade_reads, #6593: the p50 / <=60 readings, one-sided 95% each); (THE CALIBRATED VETO)
    "falseWorse" (any NO-ARM) with its Wilson 95%. `k` (--k): runs of k pairs drawn WITH replacement from the A/A's (more pairs than
    the A/A holds); `effect` (--effect, apply_effect): a synthetic effect on the candidate, so ARM / NO-ARM read as power"""
    rnd = random.Random(seed)
    hit, per, ph, gh, both = 0, {}, {"worse": 0, "better": 0, "read": 0}, 0, 0
    verdicts = {}
    gr = {}
    for _ in range(n):
        src = pairs if not k else [dict(rnd.choice(pairs), n=str(j + 1)) for j in range(k)]
        run = apply_effect([swap_pair(p) if rnd.random() < 0.5 else p for p in src], effect)
        got = tripwire_run(run, noise)
        hit += bool(got)
        for r in set(got):
            per[r] = per.get(r, 0) + 1
        for r in grade_reads(run, noise):
            gr[r] = gr.get(r, 0) + 1
        g = guard_run(run, noise)
        gh += bool(g)
        both += bool(g or got)
        if device:
            vv = run_ab(run, device, noise, 4, ci_on=False)[2]["verdict"]
            verdicts[vv] = verdicts.get(vv, 0) + 1
        rd = phl_reading([q for q in run if q["ok"]], noise) if (design_of(run) or 1) >= 5 else None   # (design 5: the date's grade, read apart)
        if rd:
            ph["read"] += 1
            if rd["reading"] in ("worse", "better"):
                ph[rd["reading"]] += 1
    return {"runs": n, "falseMore": hit / n if n else None, "perRule": {r: c / n for r, c in sorted(per.items())}, "budget": ALPHA_TOTAL, "split": dict(ALPHA),
            "datePaired": {"read": ph["read"], "falseWorse": ph["worse"] / n if n else None, "falseBetter": ph["better"] / n if n else None, "level": 1 - PHL_Q},
            "guardA": gh / n if n else None, "falseMoreWithGuard": both / n if n else None,
            **({"verdicts": verdicts, "falseArm": verdicts.get("ARM", 0) / n, "falseArmWilson95": wilson(verdicts.get("ARM", 0), n),
                "falseWorse": verdicts.get("NO-ARM", 0) / n, "falseWorseWilson95": wilson(verdicts.get("NO-ARM", 0), n)} if device and n else {}),
            "k": k or len(pairs), "effect": effect,
            "grade": {r: c / n for r, c in sorted(gr.items())}}


def wilson(x, n, z=1.96):
    """the Wilson 95% interval of x successes in n"""
    if not n:
        return None
    p = x / n
    c, h = (p + z * z / (2 * n)) / (1 + z * z / n), z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return [round(max(0.0, c - h), 4), round(min(1.0, c + h), 4)]


def veto_cv(pairs, device, n=200, ks=(8, 16), effects=("", "date*0.9"), seed=1, draws=VETO_DRAWS):
    """THE CALIBRATED VETO, HELD OUT (2-fold): the A/A's pairs split in halves (by pair number, first half / second half: each half
    keeps both slots); the noise (run_aa's sd AND the veto) measured on one half alone, the full verdict (run_ab) read on n pseudo-A/Bs
    of k pairs drawn from the OTHER half, for each k and effect ("" = the same build: every NO-ARM a false WORSE, every ARM a false
    ARM). {"folds": [{"calibratedOn", "evaluatedOn", "rates": {"<effect>@<k>": {"verdicts", "noArm", "arm", "noArmWilson95",
    "armWilson95"}}}], "pooled": {...the two folds summed}, "summary": str}"""
    good = sorted([p for p in pairs if p["ok"]], key=lambda p: int(p["n"]) if str(p["n"]).isdigit() else 0)
    h = len(good) // 2
    halves = (good[:h], good[h:])
    folds, pooled = [], {}
    for i, (cal, ev) in enumerate((halves, halves[::-1])):
        aa = run_aa(cal, device, None)[2]
        if not aa.get("noise"):
            return {"folds": [], "pooled": {}, "summary": f"not held out: the half {[p['n'] for p in cal]} measured no noise ({aa.get('verdict')})"}
        e = {**aa["noise"], "veto": calibrate_veto(cal, draws=draws, seed=VETO_SEED + i)}
        noise = noise_of_entry(e, e["mix"], e["design"])
        rnd = random.Random(seed + i)
        rates = {}
        for k in ks:
            for eff in effects:
                vs = {}
                for _ in range(n):
                    run = apply_effect([swap_pair(p) if rnd.random() < 0.5 else p for p in (dict(rnd.choice(ev), n=str(j + 1)) for j in range(k))], eff)
                    v = run_ab(run, device, noise, 4, ci_on=False)[2]["verdict"]
                    vs[v] = vs.get(v, 0) + 1
                rates[f"{eff or 'same'}@{k}"] = vs
                acc = pooled.setdefault(f"{eff or 'same'}@{k}", {})
                for v, c in vs.items():
                    acc[v] = acc.get(v, 0) + c
        folds.append({"calibratedOn": [p["n"] for p in cal], "evaluatedOn": [p["n"] for p in ev], "verdicts": rates})
    out = {key: {"verdicts": vs, "runs": sum(vs.values()), "noArm": vs.get("NO-ARM", 0) / sum(vs.values()), "arm": vs.get("ARM", 0) / sum(vs.values()),
                 "noArmWilson95": wilson(vs.get("NO-ARM", 0), sum(vs.values())), "armWilson95": wilson(vs.get("ARM", 0), sum(vs.values()))} for key, vs in pooled.items()}
    summary = "; ".join(f"{key}: NO-ARM {x['noArm']:.1%} ({x['noArmWilson95'][0]:.1%}-{x['noArmWilson95'][1]:.1%}), ARM {x['arm']:.1%} "
                        f"({x['armWilson95'][0]:.1%}-{x['armWilson95'][1]:.1%}) of {x['runs']}" for key, x in out.items())
    return {"folds": folds, "pooled": out, "summary": f"2-fold (calibrated on one half of the pairs, read on the other): {summary}", "n": n, "seed": seed}


RANGES_SIM = ("3M", "1Y", "6M", "5Y", "YTD")


def sim_pairs(rnd, k, n, q_rate=0.035, t_rate=0.02, c_rate=0.1, base_second=1.0, cand_done=0.0, cand_slow_turns=0, ms_sd=0.35, design=5, w_rate=0.6, cand_warm=0.0,
              second_all=1.0, cand_mult=1.0, side_sd=0.15, wrong_rate=0.0, cand_wrong=1.0, cand_clean=1.0,
              wrong_steps=0.0, range_n=0, range_wrong=0.0, wrong_cost=1.0, discord=0.025, spike=0.1, wrong_spike=0.3):
    """(self-check) k synthetic design-3 pairs of one build with realistic event rates: per side a browser factor, heavy-tailed
    date jumps, settles capped at c_rate, overlaps (both sides at one step) and alone jumps (one side) at q_rate, timeouts at t_rate
    (one side waits out the other: both rows overlapped), a coin-flip stopped side at each of 2 window ends (rig-meta). Effects:
    base_second multiplies base's second-position jumps (cross-billing), cand_done adds to the candidate's settle-done,
    cand_slow_turns adds turns per pair that base waited out. Design 4 (round 5): one plan, both sides fresh, and a second-position
    jump finds a window the peer asked for first at w_rate (the c-d3 rows: ~59% of quiet date jumps fetch a window); cand_warm adds
    to the candidate's rate"""
    out = []
    for i in range(k):
        rows = {s: [] for s in SIDES}
        bf = {s: math.exp(rnd.gauss(0, side_sd)) for s in SIDES}
        step_ms = [150 * math.exp(rnd.gauss(0, 0.6)) for _ in range(n)]   # (design 5: one plan, so a step's ticker and date cost the same on both sides)
        sf = {s: math.exp(rnd.gauss(0, 0.2)) for s in SIDES}
        slow = set(rnd.sample(range(n), min(n, cand_slow_turns)))
        # (round 11) THE REAL WRONG-BAR PATTERN (c-d5n / c-d5w): a STEP draws wrong bars on both sides (its ticker and date), at
        # wrong_steps for date and range_wrong for range, each side differing at `discord`, such a step costing wrong_cost more; and
        # the real A/A's heavy side-to-side tail: a row 4x slower on one side at `spike` (c-d5n / c-d5w: 6-16% of matched steps
        # differ over 3x, a robust log sd of 0.2-0.6), a wrong-bar step's at spike * wrong_spike (their p90 / p50 was 2.2-3.5 where
        # the clean steps' was 2.8-5.4: THE CLEAN STEPS HOLD THE TAIL). Drawn only when asked: every other simulation draws as before
        real = wrong_steps > 0 or range_n > 0
        for j in range(n):
            sw = wrong_steps > 0 and rnd.random() < wrong_steps
            wr = {s: (sw != (rnd.random() < discord)) if wrong_steps > 0 else False for s in SIDES}
            ev = rnd.random()
            overlap = ev < q_rate / 2
            alone_side = rnd.choice(SIDES) if q_rate / 2 <= ev < q_rate else None
            waiter = rnd.choice(SIDES) if rnd.random() < t_rate else ("base" if j in slow else None)
            for s in SIDES:
                first = (j % 2 == 0) == (s == "base")
                ms = (step_ms[j] if design >= 5 else 150) * bf[s] * math.exp(rnd.gauss(0, ms_sd)) * (5 if rnd.random() < 0.03 else 1)
                if s == "base" and not first:
                    ms *= base_second
                if not first:
                    ms *= second_all
                if s == "cand":
                    ms *= cand_mult
                # (round 10, G1) wrong bars at wrong_rate a row, drawn only when asked (every other simulation draws as before);
                # the candidate's wrong-bar rows times cand_wrong, its clean ones times cand_clean
                wrong = (wrong_rate > 0 and rnd.random() < wrong_rate) or wr[s]
                if sw:
                    ms *= wrong_cost
                if real and rnd.random() < spike * (wrong_spike if sw else 1.0):
                    ms *= 4
                if s == "cand" and (wrong_rate > 0 or wrong_steps > 0):
                    ms *= cand_wrong if wrong else cand_clean
                st = {"arrive": round(min(SETTLE_CAP_MS, 1000 * sf[s] * math.exp(rnd.gauss(0, 0.4)))), "done": round(min(SETTLE_CAP_MS, 1500 * sf[s] * math.exp(rnd.gauss(0, 0.4)) + (cand_done if s == "cand" else 0)))}
                for key in ("arrive", "done"):
                    if rnd.random() < c_rate:
                        st[key] = SETTLE_CAP_MS
                quiet = not (overlap or waiter)
                t = {"design": design, "first": first, "quiet": quiet, "alone": alone_side == s, "overlapMs": 0 if quiet else 300, "settleMs": st, "waitedMs": 45000 if waiter == s else 900}
                if waiter == s:
                    t["why"] = "the other side did not answer in 45 s"
                row = {"surface": "charts", "trigger": "date", "board": "range", "ms": round(ms), "status": "shown", "charts": [], "turn": t,
                       **({"checks": {"c": not wrong}} if wrong_rate > 0 or real else {})}
                if design >= 4:
                    warm = (not first) and rnd.random() < w_rate + (cand_warm if s == "cand" else 0.0)
                    t["windows"] = {"asked": 2, "peerFirst": 1 if warm else 0}
                    row.update({"plan": j, "sym": f"S{j}", "date": f"2020-01-{j % 28 + 1:02d}"})
                rows[s].append(row)
        for j in range(range_n):   # (round 11) the range board's rows: one plan, each step's own cost, the real wrong-bar pattern
            cost = 60 * math.exp(rnd.gauss(0, 0.5))
            sw = rnd.random() < range_wrong
            for s in SIDES:
                wrong = sw != (rnd.random() < discord)
                ms = cost * bf[s] * math.exp(rnd.gauss(0, 0.2)) * (wrong_cost if sw else 1.0) * (4 if rnd.random() < spike * (wrong_spike if sw else 1.0) else 1)
                if s == "cand":
                    ms *= cand_mult * (cand_wrong if wrong else cand_clean)
                rows[s].append({"surface": "charts", "trigger": "range", "board": "range", "plan": n + j, "sym": f"R{j}", "range": RANGES_SIM[j % len(RANGES_SIM)],
                                "ms": round(ms), "status": "shown", "charts": [], "checks": {"c": not wrong}})
        stopped = {s: 0 for s in SIDES}
        for _end in range(2):
            u = rnd.random()
            if u < 0.8:
                stopped[rnd.choice(SIDES)] += 1
            elif u < 0.9:
                stopped["base"] += 1
                stopped["cand"] += 1
        state = {"accountState": "snapshot", "snapshotHash": "sim"} if design >= 5 else {"accountState": "fresh"}
        boot = {"bootCheck": {"surface": "charts", "dialogs": 0, "rows": 20, "covered": 0}} if design >= 5 else {}
        sm = {s: {"meta": {"turns": {"stopped": stopped[s]}, **({"rangePlan": {"hash": f"sim{i}", "miss": 0, "missWhy": {}}, "isolation": state, **boot} if design >= 4 else {})}} for s in SIDES}
        out.append({"n": str(i + 1), "base": rows["base"], "cand": rows["cand"], "ok": True, "why": [], "unreliable": {},
                    "meta": {"mix": "all", "triggers": ["date"], "design": design, "sides": sm, "slots": {"base": 1 + i % 2, "cand": 2 - i % 2}}})
    return out


def phl_self_check(seeds=200) -> int:
    """(design 5, review R5-4 item 9) THE PAIRED DATE ESTIMATOR on synthetic pairs: a same build reads WORSE / BETTER at about its
    level (each one-sided 5%); a +10% candidate is caught (a low-noise model: the mechanism, not a power claim); a +30% position
    effect on both sides' second jumps leaves E at 0; an asymmetric cross-warm is the MH tripwire's, not the estimator's"""
    fails = []
    w = b = 0
    for sd_ in range(seeds):
        r = random.Random(70000 + sd_)
        rd = phl_reading(sim_pairs(r, 8, 20, q_rate=0.0, t_rate=0.0), None)
        if rd:
            w += rd["reading"] == "worse"
            b += rd["reading"] == "better"
    if w / seeds > 0.09 or b / seeds > 0.09:
        fails.append(f"paired: a same build read worse {w / seeds:.1%} / better {b / seeds:.1%} of {seeds} runs, wanted about {1 - PHL_Q:.0%} each")
    low = dict(q_rate=0.0, t_rate=0.0, ms_sd=0.08, side_sd=0.02)
    caught = sum((phl_reading(sim_pairs(random.Random(80000 + i), 10, 20, cand_mult=1.10, **low), None) or {}).get("reading") == "worse" for i in range(40))
    if caught < 36:
        fails.append(f"paired: a +10% candidate caught in {caught} of 40 low-noise runs, wanted >= 36")
    es = [(phl_reading(sim_pairs(random.Random(90000 + i), 10, 20, second_all=1.3, **low), None) or {}).get("E") for i in range(20)]
    if any(e is None or abs(e) > 0.03 for e in es):
        fails.append(f"paired: a +30% position effect on both sides moved E: {[None if e is None else round(e, 3) for e in es][:6]}")
    aa = sim_noise(sim_pairs(random.Random(99), 8, 20))
    warm_hits = phl_hits = 0
    for i in range(30):
        ps = sim_pairs(random.Random(95000 + i), 10, 20, cand_warm=0.3)
        warm_hits += "warm" in tripwire_run(ps, aa)
        phl_hits += (phl_reading(ps, None) or {}).get("reading") in ("worse", "better")
    if warm_hits < 24 or phl_hits > 6:
        fails.append(f"paired: an asymmetric cross-warm: the MH tripwire {warm_hits} of 30, the estimator {phl_hits} of 30 (wanted the tripwire, not the estimator)")
    for f in fails:
        print("self-check FAILED:", f)
    print(f"verdict self-check (date, paired; design 5): a same build worse {w / seeds:.1%} / better {b / seeds:.1%}; +10% caught {caught}/40 (low-noise model); "
          f"+30% position effect |E| <= 0.03 in 20/20; asymmetric cross-warm: tripwire {warm_hits}/30, estimator {phl_hits}/30")
    return 1 if fails else 0


def veto_self_check() -> int:
    """THE CALIBRATED VETO (2026-12-27): the variance model, the family multiplier, the noise entry's format (old entries load, read
    the legacy tolerance and say so), and on a synthetic same-build A/A: same builds rarely veto, a real regression still does"""
    fails = []
    rnd = random.Random(29)
    m0, m1 = fit_var([(k, 100.0 / k) for k in VETO_KS]), fit_var([(k, 4.0 + 100.0 / k) for k in VETO_KS])
    if abs(m0["a"]) > 1e-6 or abs(m0["b"] - 100) > 1e-6 or abs(m1["a"] - 4) > 1e-6 or abs(m1["b"] - 100) > 1e-6 or abs(fit_var([(4, 9.0), (8, 9.0), (16, 9.0)])["a"] - 9.0) > 1e-6 or fit_var([(4, 9.0), (8, 9.0), (16, 9.0)])["b"] > 1e-6:
        fails.append(f"fit_var: v = 100/k gave {m0}, v = 4 + 100/k gave {m1}, wanted a 0 / 4 and b 100; a flat v must be all a")
    if abs(veto_scale(m1, 16) - math.sqrt(4 + 100 / 16)) > 1e-9 or not veto_scale(m1, 16) > veto_scale(m1, 8) / math.sqrt(2) + 0.1:
        fails.append("veto_scale: with a > 0 the spread at 16 pairs must stay above the sqrt(k) shrinkage of the spread at 8")
    cal0 = {"c": {4: 3.0, 8: 2.6, 16: 2.5}}
    if (veto_c(cal0, 2), veto_c(cal0, 8), round(veto_c(cal0, 12), 4), veto_c(cal0, 40)) != (3.0, 2.6, 2.55, 2.5):
        fails.append("veto_c: linear between the calibrated pair counts, the nearest outside them")
    X = {8: [({("a", "p50"): float(i), ("b", "p50"): 0.0}, {}) for i in range(100)]}
    cf = veto_family_c(X, {("a", "p50"): {"a": 1.0, "b": 0.0}, ("b", "p50"): {"a": 1.0, "b": 0.0}}, 0.10)
    if abs(cf[8] - pct([float(i) for i in range(100)], 90)) > 1e-9 or veto_family_c({8: [({("a", "p50"): 0.0}, {})] * 10}, {("a", "p50"): {"a": 1.0, "b": 0.0}})[8] != Z95 \
            or veto_family_c({8: [({("a", "p50"): float(i)}, {("a", "p50"): 2.0}) for i in range(100)]}, {("a", "p50"): {"a": 1.0, "b": 0.0}})[8] != max(Z95, cf[8] / 2):
        fails.append(f"veto_family_c: the (1 - fw) quantile of the run's max z (against the larger of the model and the run's own spread), at least {Z95}: {cf}")
    # the noise entry: an entry from before the veto loads and says so; another format or a malformed one too; a good one reads
    good_v = {"version": VETO_VERSION, "fw": 0.1, "c": {"8": 2.6}, "model": {"typed|p50": {"a": 0.0, "b": 800.0}}, "calibratedOn": {"run": "1", "pairs": ["1", "2"]}}
    for name, e, ok in (("no veto", {}, False), ("another format", {"veto": {**good_v, "version": 0}}, False), ("not a dict", {"veto": [1]}, False),
                        ("no calibratedOn pairs", {"veto": {**good_v, "calibratedOn": {"run": "1"}}}, False), ("a negative b", {"veto": {**good_v, "model": {"typed|p50": {"a": 0, "b": -1}}}}, False),
                        ("c of text", {"veto": {**good_v, "c": {"8": "x"}}}, False), ("a good one", {"veto": good_v}, True)):
        v, why = veto_of_entry(e)
        if bool(v) != ok or (not ok and not why):
            fails.append(f"veto_of_entry, {name}: {v} / {why}, wanted {'read' if ok else 'refused with a reason'}")

    def run(shift=0.0, n=60, typed_shift=0.0, slow_tail=0):
        rows = []
        for t in TRIGGERS:
            for i in range(n):
                ms = max(20, round(rnd.gauss(70 + shift + (typed_shift if t == "typed" else 0.0), 25)))
                if t == "click" and i < slow_tail:
                    ms += 900
                rows.append({"surface": "charts", "trigger": t, "sym": f"{t[0].upper()}{i}", "status": "shown", "ms": ms, "charts": [{"id": "a", "staged": [], "painted": "device"}], "checks": {"c": True}})
        return rows

    def mk(k=8, **kw):   # a same build in every pair, a per-run level (the between-run spread the veto calibrates on)
        out = []
        for i in range(k):
            lvl = rnd.gauss(0, 6)
            out.append({"n": str(i + 1), "base": run(lvl), "cand": run(lvl + rnd.gauss(0, 6), **kw), "meta": {"aa": True}, "ok": True, "why": []})
        return out
    aa_pairs = mk(10)
    _c, _l, aa = run_aa(aa_pairs, "slow", 12)
    e = {**aa["noise"], "veto": calibrate_veto(aa_pairs, ks=(4, 8, 16), draws=150, run="selfcheck")}
    noise = noise_of_entry(e, e["mix"], e["design"])
    legacy = noise_of_entry(aa["noise"], aa["noise"]["mix"], aa["noise"]["design"])
    if not noise.get("veto") or noise["veto"]["calibratedOn"]["pairs"] != [str(i) for i in range(1, 11)] or noise["veto"]["calibratedOn"]["run"] != "selfcheck" \
            or legacy.get("veto") is not None or not legacy.get("vetoWhy"):
        fails.append(f"calibrate_veto: the entry must record its run and pairs ({(noise.get('veto') or {}).get('calibratedOn')}); an entry without one loads as legacy ({legacy.get('vetoWhy')})")
    same = {"cal": 0, "legacy": 0}
    for _ in range(40):
        ps = mk(8)
        same["cal"] += run_ab(ps, "slow", noise, 4, ci_on=False)[2]["verdict"] == "NO-ARM"
        same["legacy"] += run_ab(ps, "slow", legacy, 4, ci_on=False)[2]["verdict"] == "NO-ARM"
    if same["cal"] > 10 or same["cal"] >= same["legacy"]:
        fails.append(f"the calibrated veto: fresh same builds of the model read NO-ARM {same['cal']} of 40 (legacy {same['legacy']}), wanted <= 10 (a 10% family on 40 runs: Wilson upper ~24%) and fewer than legacy")
    _c, L, o = run_ab(mk(8, typed_shift=60.0), "slow", noise, 4, ci_on=False)
    if o["verdict"] != "NO-ARM" or not any(w.startswith("typed") and "p50 worse" in w for w in o["worse"]) or not o["vetoCalibrated"] \
            or not any(x.startswith("THE CALIBRATED VETO:") and "calibrated on run selfcheck" in x for x in L):
        fails.append(f"the calibrated veto: typed 60 ms slower in every pair read {o['verdict']} {o['worse']} (calibrated {o.get('vetoCalibrated')}), wanted NO-ARM on typed p50")
    _c, L, o = run_ab(mk(8, typed_shift=60.0), "slow", legacy, 4, ci_on=False)
    if o["vetoCalibrated"] or o["verdict"] != "NO-ARM" or not any(x.startswith("VETO NOT CALIBRATED") for x in L):
        fails.append(f"an entry without a veto: {o['verdict']}, calibrated {o['vetoCalibrated']}, wanted the legacy veto and its VETO NOT CALIBRATED line")
    # (review #6616, finding 1) a regression in a quarter of the pairs widens the run's own spread by itself: past the A/A's
    # tolerance it is UNRESOLVED (or WORSE), never an ARM beside a real gain; the control (the gain alone) ARMs
    def quarter(spec):
        ps = mk(8)
        for i, p in enumerate(ps):
            p["cand"] = [dict(r, ms=max(20, r["ms"] - 30)) if r["trigger"] == "click" else
                         dict(r, ms=r["ms"] * 3) if r["trigger"] == "typed" and spec and i % 4 == 0 else r for r in p["cand"]]
        return run_ab(ps, "slow", noise, 4, ci_on=False)[2]
    q0, q = quarter(False), quarter(True)   # (seeded: the control is one same-build draw, which crosses cAA in ~10% of draws)
    if q["verdict"] == "ARM" or q0["verdict"] != "ARM" or (q["verdict"] == "MORE" and not q["unresolved"]):
        fails.append(f"a regression in 2 of 8 pairs (typed x3) beside a click gain read {q['verdict']} ({q['why'][:160]}); the gain alone {q0['verdict']} ({q0['why'][:200]}): wanted never ARM / ARM")
    tv8 = veto_table(noise, 8, (), (), (), None, None)
    tvo = veto_table(noise, 8, (), (), (), None, None, {("typed", "p50"): 1000.0})
    if not tvo or abs(tvo[("typed", "p50")] - veto_c(noise["veto"], 8) * 1000.0) > 1e-6:
        fails.append("veto_table: a run noisier than its A/A is read against its own spread (c * max(model, own))")
    tl8 = tol_of(noise["sd"], 8)
    if not tv8 or tv8[("typed", "p50")] <= tl8[("typed", "p50")] or tv8[("typed", "p50")] > 3 * tl8[("typed", "p50")]:
        fails.append(f"veto_table: the typed p50 veto at 8 pairs {tv8 and tv8.get(('typed', 'p50'))} vs the legacy {tl8.get(('typed', 'p50'))}: wanted wider (a family) and within 3x")
    # a count under the veto: the swap test alone no longer vetoes inside the calibrated tolerance; past it, it does
    sw = {"p": 0.01}
    if count_reading("staged", 1, 3.0, sw, 8, calibrated=True)[0] != "within noise" or count_reading("staged", 4, 3.0, sw, 8, calibrated=True)[0] != "worse" \
            or count_reading("staged", 1, 3.0, sw, 8)[0] != "worse":
        fails.append("count_reading: calibrated, a swap-confirmed excess inside its tolerance is within noise and past it worse; legacy, the swap test alone")
    for f in fails:
        print("self-check FAILED:", f)
    print(f"verdict self-check (THE CALIBRATED VETO): the variance model (a + b/k), c(k) by the max-statistic, the entry's format (old entries "
          f"legacy and say so), same builds NO-ARM {same['cal']}/40 calibrated vs {same['legacy']}/40 legacy, typed 60 ms slower vetoed, typed x3 in 2 of 8 pairs never ARMs ({q['verdict']}), counts need their tolerance"
          if not fails else f"{len(fails)} failure(s)")
    return 1 if fails else 0


def smoke_self_check() -> int:
    """(round 7) THE SMOKE can never produce ARM / NO-ARM or noise: an A/B, an A/A, --write-noise and --pseudo-ab of a folder holding
    one smoke pair all read SMOKE; and the same pairs without the stamp are graded (the control)"""
    import contextlib
    import io
    import tempfile
    fails = []
    ps = sim_pairs(random.Random(5), 2, 20)
    for p in ps:
        for s_ in SIDES:
            p[s_] += [{"surface": "charts", "trigger": t, "sym": f"{t}{i}", "status": "shown", "ms": 60, "charts": [], "checks": {"c": True}} for t in TRIGGERS for i in range(MIN_PER_TRIGGER)]
    smoke = [dict(p, meta={**p["meta"], "smoke": i == 0}) for i, p in enumerate(ps)]
    for name, fn in (("an A/B", lambda q: run_ab(q, "slow", None, 1)), ("an A/A", lambda q: run_aa(q, "slow", 12))):
        code, _l, o = fn(smoke)
        if o.get("verdict") != "SMOKE" or code != SMOKE_EXIT or "noise" in o or o.get("smokePairs") != ["1"]:
            fails.append(f"the smoke as {name}: {o.get('verdict')} exit {code}, noise {'noise' in o}")
        code_c, _l, oc = fn(ps)   # (the control: the same pairs unstamped are read)
        if oc.get("verdict") == "SMOKE":
            fails.append(f"the smoke's control ({name}): unstamped pairs read SMOKE")
    with tempfile.TemporaryDirectory() as d:
        for p in smoke:
            pd_ = os.path.join(d, f"pair-{p['n']}")
            for s_ in SIDES:
                os.makedirs(os.path.join(pd_, s_))
                with open(os.path.join(pd_, s_, "results.jsonl"), "w", encoding="utf-8") as f:
                    f.write("".join(json.dumps(r) + "\n" for r in p[s_]))
            with open(os.path.join(pd_, "pair.json"), "w", encoding="utf-8") as f:
                json.dump(p["meta"], f)
        book = os.path.join(d, "noise.json")
        argv = sys.argv
        try:
            for extra in (["--aa", "--write-noise", book, "--run", "1"], ["--pseudo-ab", "5"], []):
                sys.argv = ["verdict.py", d, "--json", os.path.join(d, "v.json"), *extra]
                with contextlib.redirect_stdout(io.StringIO()):
                    code = main()
                v = json.load(open(os.path.join(d, "v.json"), encoding="utf-8"))
                if code != SMOKE_EXIT or v.get("verdict") != "SMOKE" or os.path.exists(book):
                    fails.append(f"verdict.py {' '.join(extra) or '(an A/B)'} on a smoke folder: exit {code}, {v.get('verdict')}, noise written {os.path.exists(book)}")
        finally:
            sys.argv = argv
    for f in fails:
        print("self-check FAILED:", f)
    print("verdict self-check (the smoke): an A/B, an A/A, --write-noise and --pseudo-ab of a smoke folder read SMOKE and write no noise; unstamped pairs are read" if not fails else f"{len(fails)} failure(s)")
    return 1 if fails else 0


def sim_noise(pairs):
    """(self-check) the tripwires' A/A noise of synthetic same-build pairs, as run_aa keeps it"""
    mark_quiet(pairs)
    sdd = {("settle", m): rms(v) for m, v in settle_diffs(pairs).items() if len(v) >= 2}
    og = order_gaps(pairs)
    if len(og) >= 2:
        sdd[("dateorder", "hl")] = rms(og)
    es = [e for e in (phl_pair(p) for p in pairs) if e is not None]
    paired = {}
    if len(es) >= 2:
        sdd[("date", "phl")] = rms(es)
        paired[("date", "phl")] = {"sd": rms(es), "n": len(es)}
    ds = [d for d in (pos_pair(p) for p in pairs) if d is not None]
    if len(ds) >= 2:
        paired[("date", "pos")] = {"mean": sum(ds) / len(ds), "sd": sd(ds), "n": len(ds)}
    paired.update(clean_aa_entries(pairs))   # (round 12, H2) guard (a)'s clean spreads
    # (round 11) the date / range tails' sd_d, as run_aa keeps them (the per-pair cand - base p90 of the scored rows): the grade's
    # tail tolerance, which guard (a)'s tails read. Without it a simulated run had no tail tolerance and the tail guard never fired
    for t in ("date", "range"):
        tails = []
        for p in pairs:
            b, c = ([r["ms"] for r in p[s_] if scored(r) and r.get("trigger") == t] for s_ in ("base", "cand"))
            if b and c:
                tails.append(pct(c, 90) - pct(b, 90))
        if len(tails) >= 2:
            sdd[(t, "p90")] = rms(tails)
    return {"pairs": len(pairs), "mix": "all", "design": design_of(pairs) or 5, "sd": sdd, "paired": paired}


#: (round 10, review G1) guard (a)'s budget self-check: the same-build runs it reads, and the most of them it may call MORE
GUARD_SEEDS = 600
GUARD_MAX = 0.08
#: (round 12, review H1) the tripwires and the guard together, at most, over GUARD_SEEDS (about 1.2 points SE at 600): under the
#: 10% budget by a margin the rail can see, so it can fail
GUARD_EITHER_MAX = 0.09


def budget_self_check(seeds=300) -> int:
    """THE TRIPWIRES' ONE BUDGET held: over `seeds` seeded same-build A/Bs (k 8-12 pairs, 16-24 date jumps a side, alone/overlap
    2-5%, timeouts 1-3%, capped settles 2-30%, a coin-flip stopped side at each window end) the share that comes out MORE from any
    tripwire is <= ALPHA_TOTAL, read on the pairs' own spread and with an A/A of the same model; and a real regression is caught"""
    fails, rates = [], {}
    aa = sim_noise(sim_pairs(random.Random(99), 8, 20))   # (the power cases' A/A: their own rates)
    for mode in ("own spread", "an 8-pair A/A of the same rates"):
        hit, per = 0, {}
        for sd_ in range(seeds):
            r = random.Random(sd_ * 7919 + (1 if mode != "own spread" else 0))
            ev = {"q_rate": r.uniform(0.02, 0.05), "t_rate": r.uniform(0.01, 0.03), "c_rate": r.uniform(0.02, 0.30)}
            k, n = r.choice((8, 10, 12)), r.choice((16, 20, 24))   # (the A/A as long as the A/B: as many jumps a side)
            noise = None if mode == "own spread" else sim_noise(sim_pairs(random.Random(r.random()), 8, n, **ev))
            got = tripwire_run(sim_pairs(r, k, n, **ev), noise)
            hit += bool(got)
            for x in set(got):
                per[x] = per.get(x, 0) + 1
        rates[mode] = (hit / seeds, {x: round(c / seeds, 3) for x, c in sorted(per.items())})
        if hit / seeds > ALPHA_TOTAL:
            fails.append(f"same-build A/Bs ({mode}): {hit / seeds:.1%} MORE from the tripwires, over the budget {ALPHA_TOTAL:.0%} (per rule {rates[mode][1]})")
    power = {}
    # (design 5: one plan gives each step its own ticker / date cost, the same on both sides, log sd 0.6 as fitted on c-d3. The
    # unpaired order rule compared a side's second jumps with its FIRST ones, other steps, so it paid that spread: +40% caught 38%
    # of the time. Round 7 (R6-3): THE POSITION RULE reads the same asymmetry on the MATCHED steps (d_p), no step cost; it holds
    # the order's slice at design 5 and the unpaired order is printed)
    for name, kw, rule, want in (("cross-billing, base's second jumps 40% slower", {"base_second": 1.4}, "pos", 0.8),
                                 ("the candidate's settle-done 1500 ms longer", {"cand_done": 1500.0}, "settle", 0.9),
                                 ("base waited out 2 more of the candidate's turns a pair", {"cand_slow_turns": 2}, "timeouts", 0.8),
                                 ("the candidate cross-warmed on 30 points more of its second jumps", {"cand_warm": 0.3}, "warm", 0.8)):
        got = 0
        for sd_ in range(60):
            r = random.Random(50000 + sd_)
            got += rule in tripwire_run(sim_pairs(r, 10, 20, q_rate=0.035, t_rate=0.02, c_rate=0.1, **kw), aa)
        power[name] = got / 60
        if got / 60 < want:
            fails.append(f"power: {name}: {rule} tripped in {got / 60:.0%} of 60 runs, wanted >= {want:.0%}")
    # (round 10, review G1) GUARD (a), outside the budget: its same-build MORE rate with wrong bars unrelated to timing (15-45% of the
    # rows, as c-d5t / c-d5u: 37-43% of range, ~20% of all), and its power on wrong bars that HIDE a loss (the candidate's clean
    # steps 50% slower, its wrong-bar steps 50% faster: every run whose clean reading sees it is MORE)
    # ⛔ (round 11) ON THE REAL PATTERN, WITH ITS A/A: wrong bars on the same STEP on both sides (date 6-15%, range 35-50% of 50 range
    # steps a pair, as c-d5n / c-d5w), 8-12 pairs, read with an 8-pair A/A of the same pattern holding the tails' sd_d (design 5 is
    # never an ARM without its A/A). The round-10 model (independent wrong bars, no tail tolerance) read 3.5% while the real A/A
    # read 24-27%; this one reads the round-10 guard at 17% (the null loop below) and must hold the guard to GUARD_MAX
    gh = either = 0
    for i in range(GUARD_SEEDS):
        r = random.Random(i)
        real = {"wrong_steps": r.uniform(0.06, 0.15), "range_n": 50, "range_wrong": r.uniform(0.35, 0.5)}
        k_g, n_g = r.choice((8, 10, 12)), r.choice((16, 20, 24))   # (as the tripwires' budget draws them)
        aa_g = sim_noise(sim_pairs(random.Random(r.random()), 8, n_g, **real))
        ps = sim_pairs(random.Random(70000 + i), k_g, n_g, **real)
        g, t_ = bool(guard_run(ps, aa_g)), bool(tripwire_run(ps, aa_g))
        gh += g
        either += g or t_
    gh, either = gh / GUARD_SEEDS, either / GUARD_SEEDS
    gp, missed = 0, 0
    # (every run whose CLEAN paired reading is a CLEAR loss, worse past 1.5x its 95% tolerance, while the one with the wrong bars is
    # not worse, must be MORE; a clean reading just past its 95% tolerance may stand, the guard reads at its own quantile)
    for i in range(40):
        # (round 11) on the real pattern: wrong bars on a third of the date steps, both sides, the candidate's 2x faster, its clean 1.5x slower
        ps = sim_pairs(random.Random(71000 + i), 10, 20, wrong_steps=0.35, cand_wrong=0.5, cand_clean=1.5)
        fired = bool(guard_run(ps, None))
        gp += fired
        good_ = [q for q in ps if q["ok"]]
        mark_quiet(good_)
        c_ = phl_reading(good_, None, drop_wrong=True) or {}
        hidden = (c_.get("reading") == "worse" and len(c_.get("perPair") or []) >= GUARD_MIN_PAIRS and c_["E"] > 1.5 * (c_.get("tol") or 0)
                  and (phl_reading(good_, None) or {}).get("reading") != "worse")
        missed += hidden and not fired
    gp /= 40
    # (round 12, H2) the same hidden loss read with an A/A of the same pattern (the clean spreads from it, not from the A/B), k 8:
    # it must still be caught more often than not
    ga = sum(bool(guard_run(sim_pairs(random.Random(71000 + i), 8, 20, wrong_steps=0.35, cand_wrong=0.5, cand_clean=1.5),
                            sim_noise(sim_pairs(random.Random(900 + i), 8, 20, wrong_steps=0.35)))) for i in range(40)) / 40
    gr = sum(bool(guard_run(sim_pairs(random.Random(72000 + i), 10, 20, wrong_steps=0.35, cand_wrong=1.6), None)) for i in range(40)) / 40
    rates["guard (a), outside the budget"] = (gh, {"tripwires or guard": either, "hidden loss caught": gp, "hidden loss caught (an A/A's clean spread)": ga, "slow wrong bars (no MORE)": gr})
    if gh > GUARD_MAX:
        fails.append(f"guard (a): same-build MORE {gh:.1%} over {GUARD_MAX:.0%}")
    if either > GUARD_EITHER_MAX:
        fails.append(f"guard (a) with the tripwires: same-build MORE {either:.1%} over {GUARD_EITHER_MAX:.0%} (the budget {ALPHA_TOTAL:.0%}, its margin)")
    if missed or gp < 0.75:
        fails.append(f"guard (a): {missed} of 40 runs hid a clear loss behind fast wrong-bar steps and were not MORE (fired in {gp:.0%}, 75% needed)")
    if ga < 0.5:
        fails.append(f"guard (a): with an A/A's clean spreads the hidden loss was MORE in only {ga:.0%} of 40 runs (50% needed)")
    if gr > GUARD_MAX:
        fails.append(f"guard (a): slow wrong-bar steps (the clean reading BETTER) read MORE in {gr:.0%} of 40 runs: the class with them must stand")
    for f in fails:
        print("self-check FAILED:", f)
    print(f"verdict self-check (the tripwires' budget {ALPHA_TOTAL:.0%}): same-build false MORE "
          + "; ".join(f"{m} {v[0]:.1%} {v[1]}" for m, v in rates.items()) + "; MODEL power (the simulation's own spreads, several times smaller than a real A/A's: "
          "read the A/A's detectable effects in the verdict) " + "; ".join(f"{n_} {v:.0%}" for n_, v in power.items()))
    return 1 if fails else 0


def self_check() -> int:
    rnd = random.Random(3)

    def run(shift=0.0, stub=False, n=60):
        rows = []
        for t in TRIGGERS:
            for i in range(n):
                ms = max(20, round(rnd.gauss(70 + shift, 25)))
                c = {"id": "a", "staged": [], "painted": "device", "join": [{"why": "forming", "tail": None, "dev": 3}] if stub and i == 0 and t == "typed" else None}
                rows.append({"surface": "charts", "trigger": t, "sym": f"{t[0].upper()}{i}", "status": "shown", "ms": ms, "charts": [c], "checks": {"c": True}})
        return rows

    def mk(shift, stub=False, k=8):
        return [{"n": str(i + 1), "base": run(), "cand": run(shift, stub), "meta": {}, "ok": True, "why": []} for i in range(k)]

    fails = []
    code, _l, aa = run_aa(mk(0.0, k=10), "slow", 12)
    if code != 0 or not aa.get("noise"):
        fails.append("an A/A measured no noise")
    noise = {"sd": {tuple(k.split("|")): v for k, v in aa["noise"]["sd"].items()}, "pairs": 10}
    for name, pairs, want in (("the same build", mk(0.0), ("NO-ARM", "MORE")), ("a 30 ms faster build", mk(-30.0), ("ARM",)),
                              ("a 40 ms slower build", mk(40.0), ("NO-ARM",)), ("a faster build with a stub", mk(-30.0, stub=True), ("NO-ARM",)),
                              ("a faster build, 2 pairs", mk(-30.0, k=2), ("MORE",))):
        _c, _l, o = run_ab(pairs, "slow", noise, 4)
        if o["verdict"] not in want:
            fails.append(f"{name}: {o['verdict']} ({o.get('why')}), wanted {' or '.join(want)}")
    _c, _l, o = run_ab(mk(-30.0), "slow", None, 4)
    if o["verdict"] != "ARM" or o["noiseFrom"] != "pairs":
        fails.append(f"without an A/A the pairs' own spread must still see a 30 ms gain: {o['verdict']}")
    one = mk(-30.0)  # a faster build with slow switches on ONE side of ONE pair: past the tolerance, not across the pairs => MORE
    for r in one[1]["cand"]:
        if r["trigger"] == "click":
            r["ms"] += 1500
    _c, _l, o = run_ab(one, "slow", noise, 4)
    if o["tail"]["click"]["reading"] != "unresolved" or o["verdict"] != "MORE" or o["verdictTolOnly"] != "NO-ARM":
        fails.append(f"slow switches in one pair: tail {o['tail']['click']['reading']}, {o['verdict']} (tolerance alone {o['verdictTolOnly']}), wanted unresolved, MORE (NO-ARM)")
    every = mk(0.0)  # the same slow switches in EVERY pair: the swap test confirms the tail
    for p in every:
        for r in p["cand"]:
            if r["trigger"] == "click" and int(r["sym"][1:]) % 12 == 0:
                r["ms"] += 600
    _c, _l, o = run_ab(every, "slow", noise, 4)
    if o["tail"]["click"]["reading"] != "worse" or o["verdict"] != "NO-ARM":
        fails.append(f"slow switches in every pair: tail {o['tail']['click']['reading']}, {o['verdict']}, wanted worse, NO-ARM")
    # THE GAIN BUDGET (2026-12-27): a same build whose typed switches are 60 ms faster on the candidate in ONE pair crosses the
    # typed p50 tolerance, but the swap test sees it in one pair only (p ~ 1/2): never an ARM (MORE; the tolerance alone ARMed it).
    # The same gain in EVERY pair is confirmed (p = 2^-8 < 5% / 6, Holm's first step) and ARMs
    def faster_typed(pairs, which):
        for i, p in enumerate(pairs):
            if i in which:
                for r in p["cand"]:
                    if r["trigger"] == "typed":
                        r["ms"] = max(5, r["ms"] - 60)
        return pairs
    def twins(k=8):   # a same build read twice: the candidate's rows a copy of base's in every pair (every difference 0)
        ps = mk(0.0, k=k)
        for p in ps:
            p["cand"] = [dict(r) for r in p["base"]]
        return ps
    one = faster_typed(twins(), {0})
    _c, _l, o = run_ab(one, "slow", noise, 4)
    tp = o["gainBudget"]["p"].get("typed p50 better")
    if o["verdict"] != "MORE" or o["verdictTolOnly"] != "ARM" or not any(x.startswith("typed ") for x in o["gainBudget"]["unconfirmed"]) or tp is None or tp < 0.2:
        fails.append(f"the gain budget: a gain in ONE pair read {o['verdict']} (tolerance alone {o['verdictTolOnly']}; typed p50 swap p {tp}; {o['gainBudget']['unconfirmed']}), wanted MORE (ARM), unconfirmed")
    every = faster_typed(twins(), set(range(8)))
    _c, _l, o = run_ab(every, "slow", noise, 4)
    if o["verdict"] != "ARM" or not any(g.startswith("typed ") and "p50 better" in g for g in o["gain"]) or o["gainBudget"]["p"].get("typed p50 better") != round(1 / 256, 4):
        fails.append(f"the gain budget: a gain in EVERY pair read {o['verdict']} {o['gain']} (p {o['gainBudget']['p']}), wanted ARM on typed p50 at p 1/256")
    six = faster_typed(twins(6), set(range(6)))   # the same gain in all of 6 pairs: p = 1/64, above 5% / 6 (the family, not the 1 past
    _c, _l, o = run_ab(six, "slow", noise, 4)       # its tolerance): MORE, more pairs can confirm it
    if o["verdict"] != "MORE" or o["gainBudget"]["family"] != 6 or not o["gainBudget"]["unconfirmed"]:
        fails.append(f"the gain budget: a gain in all of 6 pairs read {o['verdict']} (family {o['gainBudget']['family']}, p {o['gainBudget']['p']}), wanted MORE: 1/64 is above 5% / 6")
    nd = {"paired": {("date", "phl"): {"sd": 0.085, "n": 8}}}   # the slow design-6 A/A's date|phl: a 10% date gain (E -0.105) over 8 pairs
    pg, pl = paired_gain_p({"E": -0.105, "pairs": 8, "perPair": [-0.105] * 8}, nd), paired_gain_p({"E": 0.105, "pairs": 8, "perPair": [0.105] * 8}, nd)
    if not (pg is not None and pg < 0.01 and pl > 0.99):
        fails.append(f"the gain budget: the paired date's gain p is {pg} for a 10% gain and {pl} for a 10% loss, wanted < 0.01 and > 0.99 (its lower tail)")
    if holm({"a": 0.004, "b": 0.03, "c": 0.5}) != {"a"} or holm({"a": 0.004, "b": 0.02}) != {"a", "b"} or holm({"a": None, "b": 0.001}) != {"b"} or holm({"a": 0.01, "b": 0.01, "c": 0.01, "d": 0.01, "e": 0.01, "f": 0.01}) != set():
        fails.append("holm: the step-down thresholds 5%/m, 5%/(m-1), ... are not held")
    # THE SHARE FLOOR (2026-12-27): a typed <=60 share near 0% whose A/A spread is 0 (slow/all@6: 0 of 209 vs 0 of 205 in every
    # pair, sd_d 0.0) must not let ONE switch read "<=60 worse" (#6571 slow: 3 of 219 vs 2 of 218); a real loss still vetoes, and near
    # 100% the floor is the binomial noise, tighter than 2 points. Typed medians stay put (70 ms): only <=60 can carry these cases
    def typed_ms(p, side, fast):   # the typed rows of a pair's side: `fast` of them at 50 ms (<=60), the rest at 70 ms
        rows = [r for r in p[side] if r["trigger"] == "typed"]
        for i, r in enumerate(rows):
            r["ms"] = 50 if i < fast else 70
    for (bs, cs, n), want in (((0.0, 0.0, 207), 1.37), ((99.5, 99.5, 300), 0.95), ((100.0, 98.0, 300), 1.34), ((50.0, 50.0, 300), 2.0)):
        got = round(share_floor({"n": n, "le60": bs}, {"n": n, "le60": cs}), 2)   # (0%: the rule of three; 100 vs 98: the POOLED 99%)
        if got != want:
            fails.append(f"the share floor of {bs}% vs {cs}% at {n} a side: {got}, wanted {want}")
    # (review #6593 r2 nit 2) UNEQUAL sides: 1/nb + 1/nc (not 2/n) and the clamp on the SMALLER side (0.38; 2/n gives 0.47, a clamp on the
    # larger 0.21); below 2 switches a side the clamp would cross: the cap, never a math domain error
    for (b, c), want in ((({"n": 2000, "le60": 0.0}, {"n": 600, "le60": 0.0}), 0.38), (({"n": 1, "le60": 0.0}, {"n": 1, "le60": 100.0}), FLOOR["le60"])):
        got = round(share_floor(b, c), 2)
        if got != want:
            fails.append(f"the share floor of {b} vs {c}: {got}, wanted {want}")
    nz = {**noise, "sd": {**noise["sd"], ("typed", "le60"): 0.0}}
    near0 = mk(0.0)   # same build, typed share 0-2%: base one fast switch more in two pairs (-0.4 points pooled)
    for i, p in enumerate(near0):
        typed_ms(p, "base", 1 if i in (0, 4) else 0)
        typed_ms(p, "cand", 0)
    _c, _l, o = run_ab(near0, "slow", nz, 4)
    B0, C0 = pooled_diff(near0)
    want_f = round(share_floor(B0["typed"], C0["typed"]), 2)
    if any(w.startswith("typed ") and "<=60" in w for w in o["worse"]) or o["tol"].get("typed|le60") != want_f or not 0 < want_f < FLOOR["le60"]:
        fails.append(f"the share floor: a 1-switch move of a near-0% typed share read {o['worse']} (tol {o['tol'].get('typed|le60')}), wanted no <=60 worse at the binomial floor {want_f}")
    tight = {**noise, "sd": {**noise["sd"], ("typed", "le60"): 0.5}}   # an A/A tolerance of 0.29 points: floored
    for base_fast, lost, want in ((20, 2, True), (20, 1, False), (60, 1, True)):
        # 20 of 60 fast on base (33%: floor 2): the candidate 2 fewer a pair (3.3 points) vetoes, 1 fewer (1.7) is under the floor;
        # 60 of 60 on base, 59 on the candidate (100% vs 98.3%: floor ~1.2): 1.7 points vetoes, where a flat 2 points would not
        loss = mk(0.0)
        for p in loss:
            typed_ms(p, "base", base_fast)
            typed_ms(p, "cand", base_fast - lost)
        _c, _l, o = run_ab(loss, "slow", tight, 4)
        tw = [w for w in o["worse"] if w.startswith("typed ")]
        if (tw == ["typed <=60 worse"]) != want or (want and o["verdict"] != "NO-ARM") or (not want and tw):
            fails.append(f"the share floor: a {100 * lost / 60:.1f}-point loss of a {100 * base_fast / 60:.0f}% typed share read {o['verdict']} {o['worse']} (tol {o['tol'].get('typed|le60')}), "
                         f"wanted {'typed <=60 worse alone, NO-ARM' if want else 'no typed worse (under the floor)'}")
    wb = mk(-30.0)  # a faster build that paints ONE more wrong bar in EVERY pair: the swap test confirms it => NO-ARM
    for p in wb:
        p["cand"][0]["checks"] = {"c": False}
    _c, _l, o = run_ab(wb, "slow", noise, 4)
    if o["counts"]["wrongBar"]["reading"] != "worse" or o["verdict"] != "NO-ARM" or o["verdictTolOnly"] != "ARM":
        fails.append(f"a wrong bar more in every pair: {o['counts']['wrongBar']['reading']}, {o['verdict']} (tolerance alone {o['verdictTolOnly']}), wanted worse, NO-ARM (ARM)")
    w1 = mk(-30.0)  # ...six more in ONE pair: past the tolerance, not across the pairs => MORE, never ARM
    for r in w1[2]["cand"][:6]:
        r["checks"] = {"c": False}
    _c, _l, o = run_ab(w1, "slow", noise, 4)
    if o["counts"]["wrongBar"]["reading"] != "unresolved" or o["verdict"] != "MORE":
        fails.append(f"six wrong bars more in one pair: {o['counts']['wrongBar']['reading']}, {o['verdict']}, wanted unresolved, MORE")
    kk = mk(0.0, k=2)  # the wrong bars' kinds: tallied per switch, once per kind, rounding never one
    kk[0]["cand"][0]["checks"] = {"c": False}
    kk[0]["cand"][0]["charts"] = [{"mism": {"kinds": {"behind the server by N bar(s)": 1, "rounding": 2}}}, {"mism": {"kinds": {"behind the server by N bar(s)": 1, "volume": 3}}}]
    kk[1]["cand"][1]["checks"] = {"c": False}
    _c, lk, o = run_ab(kk, "slow", noise, 4)
    if o["pooled"]["cand"]["wrongKinds"] != {"behind the server by N bar(s)": 1, "not recorded": 1, "volume": 1} or not any("wrong bars by kind" in x and "volume 1" in x for x in lk):
        fails.append(f"the wrong bars by kind: {o['pooled']['cand'].get('wrongKinds')}")
    bad = mk(-30.0)
    bad[0]["ok"] = False
    bad[0]["why"] = ["cand: ended by error"]
    _c, _l, o = run_ab(bad, "slow", noise, 4)
    if o["valid"] != 7:
        fails.append("a pair that is not valid was counted")
    for f in fails:
        print("self-check FAILED:", f)
    print("verdict self-check: A/A noise, ARM, NO-ARM (slower), NO-ARM (stub), MORE (2 pairs), tail: one pair unresolved / every pair worse, wrong bars: every pair worse / one pair unresolved / tallied by kind, the gain budget (one pair MORE, every pair ARM, Holm), the share floor (a ~0% share moved by one switch, a 3.3-point loss vetoes, 100% -> 98.3% vetoes), no-noise fallback, invalid pair dropped" if not fails else f"{len(fails)} failure(s)")
    return 1 if fails else 0


def extra_self_check() -> int:
    """THE OTHER TRIGGERS: they appear, can veto, gain only once an A/A of the device and mix measured them, a missing,
    unreliable or too coarse asked one is never an ARM, their counts can veto, the range board's rows stay off the core, and
    noise is kept per device and mix."""
    import tempfile
    rnd = random.Random(5)

    def run(shift=0.0, ext=None, n=30):
        rows = []
        for t in (*TRIGGERS, *(ext or {})):
            for i in range(n if t in TRIGGERS else (ext or {})[t][1]):
                ms = max(20, round(rnd.gauss(70 + (shift if t in TRIGGERS else (ext or {})[t][0]), 25)))
                rows.append({"surface": "charts", "trigger": t, "sym": f"{t[:2].upper()}{i}", "status": "shown", "ms": ms, "charts": [{"id": "a", "staged": []}], "checks": {"c": True},
                             **({"board": "range"} if t in DATED else {})})
        return rows

    U1 = (4, -4, 3, -3, 2, -2, 1, -1)

    def mk(shift=-30.0, date=0.0, rng_=0.0, tf=0.0, n_date=25, mix="all", unreliable=None, k=8, u=(0,) * 8, edit=None, same_core=False, core_shift=0.0):
        # the other triggers' candidate rows are the base's own, moved by the shift asked plus a per-pair offset u that cancels
        # over the pairs: u = 0 (the default) makes an unchanged trigger exactly unchanged, so a case proves the rule, not chance;
        # an A/A made with u != 0 gives a measured noise of a few ms (neither 0 nor infinite)
        asked = ["tf", "date", "range"] if mix == "all" else ["tf"]
        ext = {"tf": (tf, 30), **({"date": (date, n_date), "range": (rng_, 50)} if mix == "all" else {})}
        out = []
        for i in range(k):
            b = run(0.0, {t: (0.0, n) for t, (_d, n) in ext.items()})
            c = [({**r, "ms": r["ms"] + core_shift + u[i % 8]} if same_core and core_shift else r) for r in (b if same_core else run(shift)) if r["trigger"] in TRIGGERS] + [{**r, "ms": r["ms"] + ext[r["trigger"]][0] + u[i % 8]} for r in b if r["trigger"] in ext]
            p = {"n": str(i + 1), "base": b, "cand": c, "meta": {"mix": mix, "triggers": asked}, "ok": True, "why": [],
                 "unreliable": {"base": None, "cand": unreliable if i == 0 else None}}
            if edit:
                edit(p)
            out.append(p)
        return out

    def noise_of(pairs):
        _c, _l, aa = run_aa(pairs, "slow", 12)
        return noise_of_entry({**aa["noise"], "pairs": 10}, aa["noise"]["mix"], aa["noise"]["design"])

    def staged_date(p):  # one staged date jump more on the candidate in every pair
        r = next(r for r in p["cand"] if r["trigger"] == "date")
        r["charts"] = [{"id": "a", "staged": ["x"]}]

    def stub_date(p):
        r = next(r for r in p["cand"] if r["trigger"] == "date")
        r["charts"] = [{"id": "a", "staged": [], "join": [{"why": "forming", "tail": None, "dev": 3}]}]

    def slow_range_board_clicks(p):  # the range board's clicks, 500 ms slower on the candidate: never the core click's
        p["cand"] += [{"surface": "charts", "trigger": "click", "board": "range", "sym": f"RB{i}", "status": "shown", "ms": 560, "charts": [], "checks": {"c": True}} for i in range(10)]
        p["base"] += [{"surface": "charts", "trigger": "click", "board": "range", "sym": f"RB{i}", "status": "shown", "ms": 60, "charts": [], "checks": {"c": True}} for i in range(10)]

    fails = []
    aa_all = mk(0.0, k=10, u=U1)
    code, _l, aa = run_aa(aa_all, "slow", 12)
    if code != 0 or aa["noise"].get("mix") != "all" or "date|p50" not in aa["noise"]["sd"] or "other|staged" not in aa["noise"]["sd"]:
        fails.append(f"an A/A of the all mix kept no date / other-count noise, or no mix: {aa.get('noise', {}).get('mix')} {sorted(aa.get('noise', {}).get('sd', {}))[:6]}")
    n_all = noise_of(aa_all)
    n_core = noise_of([{**p, "meta": {"mix": "core", "triggers": ["tf"]}, "base": [r for r in p["base"] if r["trigger"] in TRIGGERS],
                        "cand": [r for r in p["cand"] if r["trigger"] in TRIGGERS]} for p in mk(0.0, k=10, mix="core")])
    n_core_tf = noise_of(mk(0.0, k=10, mix="core", u=U1))

    def has_row(L, t):
        return any(x.startswith(f"| {t} |") and "NOT GRADED" not in x for x in L)

    cases = (
        ("all mix, A/A on file, a faster build, dates unchanged", mk(), n_all, ("ARM",), lambda o, L: all(has_row(L, t) for t in ("date", "range", "tf"))),
        ("all mix, 60 ms slower date jumps", mk(date=60.0), n_all, ("NO-ARM",), lambda o, L: any(w.startswith("date ") for w in o["worse"])),
        ("all mix, 60 ms slower range presses", mk(rng_=60.0), n_all, ("NO-ARM",), lambda o, L: any(w.startswith("range ") for w in o["worse"])),
        ("core mix, 60 ms slower timeframe presses", mk(tf=60.0, mix="core"), n_core, ("NO-ARM",), lambda o, L: any(w.startswith("tf ") for w in o["worse"])),
        ("all mix, A/A on file, the SAME core rows and 40 ms faster dates", mk(date=-40.0, same_core=True), n_all, ("ARM",), lambda o, L: any(g.startswith("date ") for g in o["gain"])),
        ("all mix, NO A/A of it, the same core and 40 ms faster dates (veto-only)", mk(date=-40.0, u=U1, same_core=True), None, ("NO-ARM", "MORE"), lambda o, L: not o["gain"] and "date" in o["vetoOnly"]),
        ("core mix, core A/A (no tf in it), the same core and 5 ms faster tf (veto-only)", mk(tf=-5.0, mix="core", u=U1, same_core=True), n_core, ("NO-ARM", "MORE"), lambda o, L: not o["gain"]),
        ("core mix, NO A/A of tf, a faster build and tf 4 ms slower (past the 3 ms floor: a real slowdown vetoes)", mk(tf=4.0, mix="core", u=U1), n_core, ("NO-ARM",), lambda o, L: any(w.startswith("tf ") for w in o["worse"])),
        ("core mix, NO A/A at all, the core 1 ms slower on a tight spread (under the core's 3 ms / 2 point floor)", mk(mix="core", same_core=True, core_shift=1.0, u=tuple(x / 4 for x in U1)), None, ("NO-ARM", "MORE"),
         lambda o, L: not any(w.split()[0] in TRIGGERS for w in o["worse"]) and o["tol"].get("typed|p50") == FLOOR["p50"]),
        ("a pair with no pair.json", mk(edit=lambda p: p.update(noMeta=True) if p["n"] == "3" else None), n_all, ("MORE",), lambda o, L: any("pair.json missing on pair 3" in x for x in o["unresolved"])),
        ("core mix, tf measured, a faster build and tf 2 ms slower (under the 3 ms floor)", mk(tf=2.0, mix="core"), n_core_tf, ("ARM",), lambda o, L: not any(w.startswith("tf ") for w in o["worse"])),
        ("all mix, 3 date jumps a side", mk(n_date=3), n_all, ("MORE",), lambda o, L: "date" in o["notGraded"] and any(x.startswith("| date |") and "NOT GRADED" in x for x in L)),
        ("all mix, one side's dated rows unreliable", mk(unreliable="none of 4 charts sent to a date was seen back at the present"), n_all, ("MORE",), lambda o, L: "unreliable" in o["notGraded"].get("date", "")),
        ("all mix, date too coarse to grade (no A/A, a wide pair-to-pair spread)", mk(u=tuple(10 * x for x in U1)), None, ("MORE",), lambda o, L: any("too coarse" in x for x in o["unresolved"])),
        ("all mix, a staged date jump more in every pair", mk(edit=staged_date), n_all, ("NO-ARM",), lambda o, L: any("staged on the other switches" in w for w in o["worse"])),
        ("all mix, one stub on a date jump", mk(edit=lambda p: stub_date(p) if p["n"] == "1" else None), n_all, ("NO-ARM",), lambda o, L: any("stub on the other switches" in w for w in o["worse"])),
        ("all mix, 4 pairs", mk(k=4), n_all, ("MORE",), lambda o, L: "wanted 8" in o["why"]),
        ("all mix, read with the CORE noise", mk(), n_core, ("ARM", "NO-ARM", "MORE"), lambda o, L: o["noiseFrom"] == "pairs"),
        ("core mix, no date jump at all", mk(mix="core", u=U1), n_core, ("ARM",), lambda o, L: "date" not in o["graded"] and not any(x.startswith("| date |") for x in L)))
    for name, pairs, noise, want, check in cases:
        _c, L, o = run_ab(pairs, "slow", noise, 4)
        if o["verdict"] not in want or not check(o, L):
            fails.append(f"{name}: {o['verdict']} ({o.get('why')}), wanted {' or '.join(want)} and its rows")
    # the range board's clicks (board: range), 500 ms slower on the candidate, are never the core click's: neither its pooled
    # numbers (metrics_ext) nor its swap test and matched switches (scored / on_board) move
    plain = mk()
    edited = [{**p, "base": list(p["base"]), "cand": list(p["cand"])} for p in plain]
    for p in edited:
        slow_range_board_clicks(p)
    _c, _l, o0 = run_ab(plain, "slow", n_all, 4)
    _c, _l, o1 = run_ab(edited, "slow", n_all, 4)
    if o1["verdict"] != "ARM" or o1["pooled"]["cand"]["click"] != o0["pooled"]["cand"]["click"] or o1["tail"]["click"] != o0["tail"]["click"] or o1["matched"]["click"]["n"] != o0["matched"]["click"]["n"]:
        fails.append(f"the range board's clicks reached the core click: {o1['verdict']}, p90 {o1['pooled']['cand']['click']['p90']}, tail d {o1['tail']['click']['d']} vs {o0['tail']['click']['d']}, matched {o1['matched']['click']['n']} vs {o0['matched']['click']['n']}")
    for p in edited:  # ...and their staged charts are the OTHER switches' count, never the core's
        for r in p["cand"]:
            if r.get("board") == "range" and r["trigger"] == "click":
                r["charts"] = [{"id": "a", "staged": ["x"]}]
    _c, _l, o2 = run_ab(edited, "slow", n_all, 4)
    if o2["counts"]["staged"]["cand"] != o0["counts"]["staged"]["cand"] or o2["otherCounts"]["staged"]["d"] != 80 or o2["verdict"] != "NO-ARM":
        fails.append(f"the range board's staged clicks: core staged {o2['counts']['staged']['cand']} (was {o0['counts']['staged']['cand']}), other staged d {o2['otherCounts']['staged']['d']}, {o2['verdict']}")
    # noise.json per device AND mix: the old bare entry is core, an all-mix A/A never reads or replaces it
    with tempfile.TemporaryDirectory() as d:
        f = os.path.join(d, "noise.json")
        with open(f, "w", encoding="utf-8") as fh:
            json.dump({"device": {"slow": {"sd": {"typed|p50": 1.0}, "pairs": 8}, noise_key("slow", "all"): {"sd": {"typed|p50": 2.0}, "pairs": 8, "mix": "all"}}}, fh)
        c, al, nn = load_noise(f, "slow", "core"), load_noise(f, "slow", "all"), load_noise(f, "normal", "all")
        if not c or c["sd"][("typed", "p50")] != 1.0 or not al or al["sd"][("typed", "p50")] != 2.0 or nn is not None or noise_key("slow", "all") == "slow":
            fails.append("noise.json is not read per device and mix")
    # pair.py's mixes: the all mix must ask for every other trigger, drive the range board and BOX it by the clock (a deletion
    # there is silent otherwise); the core mix is neither
    sys.path.insert(0, HERE)
    import pair
    if set(pair.MIX_TRIGGERS.get("all", [])) != set(EXTRA) or "range" not in " ".join(pair.MIXES.get("all", [])) or pair.MIX_TRIGGERS.get("core") != ["tf"] \
            or getattr(pair, "MIX_DESIGN", None) != DESIGN \
            or "--timebox" not in pair.MIXES.get("all", []) or "--timebox" in pair.MIXES.get("core", []) or "--share" in pair.MIXES.get("all", []):
        fails.append(f"pair.py's mixes: all asks {pair.MIX_TRIGGERS.get('all')} with {pair.MIXES.get('all')}, core {pair.MIX_TRIGGERS.get('core')} with {pair.MIXES.get('core')}")
    # (the time box) a pair's two sides on one clock, or no pair: the same epoch pairs, another epoch or a side alone does not,
    # a pair from before the box is read as it was; and load() applies it to a pair's folder
    ep, ep2 = "2026-12-26T01:00:05.000Z", "2026-12-26T01:07:05.000Z"
    sides = lambda bb, cb: {"sides": {"base": {"meta": {"box": bb}}, "cand": {"meta": {"box": cb}}}}
    for name, meta, paired in (("one epoch", sides({"epoch": ep}, {"epoch": ep}), True), ("two epochs", sides({"epoch": ep}, {"epoch": ep2}), False),
                               ("a side alone", sides({"epoch": ep, "alone": True}, {"epoch": ep}), False), ("one side boxed", sides({"epoch": ep}, None), False),
                               ("before the box", sides(None, None), True), ("no sides", {}, True)):
        if (clock_why(meta) is None) != paired:
            fails.append(f"the time box, {name}: {clock_why(meta)!r}, wanted {'paired' if paired else 'not paired'}")
    with tempfile.TemporaryDirectory() as d:
        rows = run()
        for i, (bb, cb) in enumerate(((({"epoch": ep}, {"epoch": ep})), ({"epoch": ep}, {"epoch": ep2}))):
            for side in SIDES:
                os.makedirs(os.path.join(d, f"pair-{i + 1}", side))
                with open(os.path.join(d, f"pair-{i + 1}", side, "results.jsonl"), "w", encoding="utf-8") as fh:
                    fh.write("".join(json.dumps(r) + "\n" for r in rows))
            with open(os.path.join(d, f"pair-{i + 1}", "pair.json"), "w", encoding="utf-8") as fh:
                json.dump({"mix": "all", **sides(bb, cb)}, fh)
        got = load(d)
        if [p["ok"] for p in got] != [True, False] or not any("one clock" in w for w in got[1]["why"]):
            fails.append(f"load() and the time box: ok {[p['ok'] for p in got]}, why {got[1]['why'] if len(got) > 1 else '-'}, wanted the pair of two epochs refused")
    # (THE RIG DESIGN last: its rows draw from the same generator, so every case above keeps the draws it always had)
    # THE RIG DESIGN: a design-2 pair (the date jumps taken in turns), its date rows stamped as sweep.mjs does
    def turns(alone_every=0, stamp=True, only=None):
        def edit(p):
            p["meta"]["design"] = 2
            for side in SIDES:
                for j, r in enumerate(x for x in p[side] if x["trigger"] == "date"):
                    r.pop("quiet", None)
                    if stamp:
                        r["quiet"] = {"design": 2, "first": j % 2 == 0, "alone": bool(alone_every and (only in (None, (p["n"], side))) and j % alone_every == 0), "waitedMs": 900}
        return edit
    aa2 = mk(0.0, k=10, u=U1, edit=turns())
    _c, _l, aa2o = run_aa(aa2, "slow", 12)
    n_all2 = noise_of(aa2)
    if aa2o["noise"].get("design") != 2 or "date|p50" not in aa2o["noise"]["sd"] or n_all2["design"] != 2:
        fails.append(f"an A/A of design 2 did not keep design-2 date noise: {aa2o['noise'].get('design')} {sorted(aa2o['noise']['sd'])[:4]}")
    for name, pairs, noise, want, check in (
        ("design 2, its dates taken in turns, its own A/A on file", mk(edit=turns()), n_all2, ("ARM",), lambda o, L: o["design"] == 2 and o["noiseFrom"] == "aa" and has_row(L, "date")),
        ("design 2, 60 ms slower date jumps taken in turns", mk(date=60.0, edit=turns()), n_all2, ("NO-ARM",), lambda o, L: any(w.startswith("date ") for w in o["worse"])),
        ("design 2 read with the DESIGN-1 A/A of the all mix (never applied)", mk(edit=turns()), n_all, ("ARM", "NO-ARM", "MORE"), lambda o, L: o["noiseFrom"] == "pairs" and "date" in o["vetoOnly"]),
        ("design 1 read with the design-2 A/A (never applied)", mk(), n_all2, ("ARM", "NO-ARM", "MORE"), lambda o, L: o["noiseFrom"] == "pairs"),
        ("design 2, no turn stamped on the date rows", mk(edit=turns(stamp=False)), n_all2, ("MORE",), lambda o, L: "turns" in o["notGraded"].get("date", "")),
        ("design 2, a third of one side's date jumps alone", mk(edit=turns(alone_every=3, only=("2", "cand"))), n_all2, ("MORE",), lambda o, L: "2 cand" in o["notGraded"].get("date", "")),
        ("design 2, a fifth of every side's date jumps alone (under TURN_ALONE_MAX)", mk(edit=turns(alone_every=5)), n_all2, ("ARM",), lambda o, L: "date" not in o["notGraded"]),):
        _c, L, o = run_ab(pairs, "slow", noise, 4)
        if o["verdict"] not in want or not check(o, L):
            fails.append(f"{name}: {o['verdict']} ({o.get('why')}; not graded {o.get('notGraded')}), wanted {' or '.join(want)} and its rows")
    # DESIGN 3 (the stamp after the jump): date graded on quiet jumps only, MIN_EXTRA on them, the share and the order rules
    def turns3(notq_every=0, sides=SIDES, notq_slow=0.0, base_second=0.0, notq_first=False, settle=True, cand_done=0.0, cand_cap_every=0,
               alone_every=0, why_every=0, why_side="base", why="the other side did not answer in 45 s", peer_stopped=None, aa_settle=False):
        def edit(p):
            p["meta"]["design"] = 3
            srnd = random.Random(int(p["n"]) * 31)
            for side in SIDES:
                for j, r in enumerate(x for x in p[side] if x["trigger"] == "date"):
                    r.pop("quiet", None)
                    nq = bool(notq_every and side in sides and j % notq_every == (0 if notq_first else notq_every - 1))
                    r["turn"] = {"design": 3, "first": j % 2 == 0, "quiet": not nq, "alone": bool(alone_every and side == "cand" and j % alone_every == 0),
                                 "overlapMs": 400 if nq else 0, "waitedMs": 900}
                    if settle:   # (the same settles on both sides, unless asked: an A/A's a little apart, per pair)
                        sa = 1000 + (j * 37) % 400 + (srnd.uniform(-150, 150) if aa_settle else 0)
                        r["turn"]["settleMs"] = {"arrive": round(sa), "done": round(sa + 200 + (cand_done if side == "cand" else 0))}
                        if side == "cand" and cand_cap_every and j % cand_cap_every == 0:
                            r["turn"]["settleMs"]["arrive"] = SETTLE_CAP_MS
                    if why_every and side == why_side and j % why_every == 1:
                        r["turn"]["why"] = why
                    if nq and side == "cand":
                        r["ms"] += notq_slow
                    if side == "base" and j % 2 == 1:
                        r["ms"] += base_second
            if peer_stopped:
                p["meta"]["sides"] = {s_: {"meta": {"turns": {"stopped": n_}}} for s_, n_ in peer_stopped.items()}
        return edit
    aa3 = mk(0.0, k=10, u=U1, edit=turns3(aa_settle=True))
    _c, _l, aa3o = run_aa(aa3, "slow", 12)
    n_all3 = noise_of(aa3)
    if aa3o["noise"].get("design") != 3 or "date|p50" not in aa3o["noise"]["sd"] or "dateorder|hl" not in aa3o["noise"]["sd"] \
            or not all(f"settle|{m}" in aa3o["noise"]["sd"] for m in SETTLE_METRICS):
        fails.append(f"an A/A of design 3 did not keep design-3 date and date-order noise: {aa3o['noise'].get('design')} {sorted(aa3o['noise']['sd'])[:6]}")
    aa3q = mk(0.0, k=10, u=U1, edit=turns3(notq_every=5, notq_slow=900.0))   # (the not-quiet fifth 900 ms slower on one side: never in the noise)
    _c, _l, aa3qo = run_aa(aa3q, "slow", 12)
    if abs(aa3qo["noise"]["sd"].get("date|p90", 1e9) - aa3o["noise"]["sd"].get("date|p90", -1e9)) > 60:
        fails.append(f"the A/A's date noise holds jumps that were not quiet: p90 sd {aa3qo['noise']['sd'].get('date|p90')} vs {aa3o['noise']['sd'].get('date|p90')} without them")
    for name, pairs, noise, want, check in (
        ("design 3, its own A/A on file", mk(edit=turns3()), n_all3, ("ARM",), lambda o, L: o["design"] == 3 and o["noiseFrom"] == "aa" and has_row(L, "date") and o["dateOrder"] and o["dateOrder"]["d"] == 0 and o["dateOrder"]["from"] == "aa" and o["settle"]["p50"]["from"] == "aa"),
        ("design 3, 60 ms slower date jumps", mk(date=60.0, edit=turns3()), n_all3, ("NO-ARM",), lambda o, L: any(w.startswith("date ") for w in o["worse"])),
        ("design 3 read with the design-2 A/A (never applied)", mk(edit=turns3()), n_all2, ("ARM", "NO-ARM", "MORE"), lambda o, L: o["noiseFrom"] == "pairs" and "date" in o["vetoOnly"]),
        ("design 3, a fifth of each side NOT quiet and those 900 ms slower on the candidate (never graded)", mk(edit=turns3(notq_every=5, notq_slow=900.0)), n_all3, ("ARM",),
         lambda o, L: not any(w.startswith("date ") for w in o["worse"]) and "date" not in o["notGraded"]),
        ("design 3, the candidate's not-quiet share 20 points above base's (under the 25% gate)", mk(edit=turns3(notq_every=5, sides=("cand",))), n_all3, ("MORE",),
         lambda o, L: any("NOT quiet (overlapped or alone)" in x for x in o["unresolved"])),
        ("design 3, 8 quiet date jumps a side of 10 (MIN_EXTRA met)", mk(n_date=10, edit=turns3(notq_every=5)), n_all3, ("ARM", "NO-ARM", "MORE"), lambda o, L: "date" not in o["notGraded"]),
        ("design 3, 7 quiet date jumps a side of 9 (MIN_EXTRA counts quiet ones)", mk(n_date=9, edit=turns3(notq_every=5, notq_first=True)), n_all3, ("MORE",), lambda o, L: "fewer than" in o["notGraded"].get("date", "")),
        ("design 3, base's jumps in second position 40 ms slower (cross-billing)", mk(edit=turns3(base_second=40.0)), n_all3, ("MORE",), lambda o, L: any(x.startswith("date order") for x in o["unresolved"])),
        ("design 3, no stamp on the date rows", mk(edit=lambda p: (turns3()(p), [r.pop("turn") for s_ in SIDES for r in p[s_] if r["trigger"] == "date"])), n_all3, ("MORE",), lambda o, L: "turns" in o["notGraded"].get("date", "")),
        # (round 3) THE SETTLE, THE TIMEOUTS, the share rule's alone and stopped, the order tripwire's power
        ("design 3, the candidate's settle-done 1500 ms longer", mk(edit=turns3(cand_done=1500.0)), n_all3, ("MORE",),
         lambda o, L: any(x.startswith("settle done p50") for x in o["unresolved"]) and o["settle"]["p50"]["reading"] == "worse" and any(l.startswith("THE TURNS") for l in L)),
        ("design 3, the candidate's settle-done 1500 ms longer, no A/A (the pairs' own spread)", mk(edit=turns3(cand_done=1500.0)), None, ("MORE",),
         lambda o, L: any(x.startswith("settle done p50") for x in o["unresolved"]) and o["settle"]["p50"]["from"] == "pairs"),
        ("design 3, the candidate's settle-done 50 ms longer (under the floor)", mk(edit=turns3(cand_done=50.0)), n_all3, ("ARM",), lambda o, L: not any(x.startswith("settle") for x in o["unresolved"])),
        ("design 3, every 4th arrival settle of the candidate at the cap", mk(edit=turns3(cand_cap_every=4)), n_all3, ("MORE",), lambda o, L: any(x.startswith("settle capped share") for x in o["unresolved"])),
        ("design 3, one arrival settle of the candidate a pair at the cap (2 points: at the floor)", mk(edit=turns3(cand_cap_every=30)), n_all3, ("ARM",),
         lambda o, L: not any(x.startswith("settle") for x in o["unresolved"])),
        ("design 3, no settle recorded on the candidate", mk(edit=lambda p: (turns3()(p), [r["turn"].pop("settleMs") for r in p["cand"] if r["trigger"] == "date"])), n_all3, ("MORE",),
         lambda o, L: any("no settle recorded" in x and "1 cand" in x for x in o["unresolved"])),
        ("design 3, base waited out the candidate's turn on every 8th jump", mk(edit=turns3(why_every=8)), n_all3, ("MORE",), lambda o, L: any("waited the whole 45 s" in x for x in o["unresolved"])),
        ("design 3, the candidate waited out base's turn on every 8th jump (base's slowest censored: one-sided, never MORE)", mk(edit=turns3(why_every=8, why_side="cand")), n_all3, ("ARM",),
         lambda o, L: not any("waited the whole" in x for x in o["unresolved"])),
        ("design 3, base's one look of a lost side (in 0 s) on every 8th jump: no timeout", mk(edit=turns3(why_every=8, why="the other side did not answer in 0 s")), n_all3, ("ARM",),
         lambda o, L: not any("waited the whole" in x for x in o["unresolved"])),
        ("design 3, the candidate's every 5th jump taken alone (stamped quiet)", mk(edit=turns3(alone_every=5)), n_all3, ("MORE",), lambda o, L: any("NOT quiet (overlapped or alone)" in x for x in o["unresolved"])),
        ("design 3, base stopped at 4 turns (a coin flip at a window's end: not counted)", mk(edit=turns3(peer_stopped={"base": 4})), n_all3, ("ARM",), lambda o, L: not any("NOT quiet" in x for x in o["unresolved"])),
        ("design 3, base's 3 timeouts a pair only in rig-meta turns.why (their jumps wrote no row)",
         mk(edit=lambda p: (turns3()(p), p["meta"].setdefault("sides", {}).update({"base": {"meta": {"turns": {"why": {"the other side did not answer in 45 s": 3, "the other side has gone": 2}}}}}))),
         n_all3, ("MORE",), lambda o, L: any("waited the whole 45 s" in x for x in o["unresolved"])),
        ("design 3, both sides stopped at 4 turns (equal)", mk(edit=turns3(peer_stopped={"base": 4, "cand": 4})), n_all3, ("ARM",), lambda o, L: not any("shares" in x for x in o["unresolved"])),
        ("design 3, base's jumps in second position 15 ms slower (the order tripwire's power)", mk(edit=turns3(base_second=15.0)), n_all3, ("MORE",), lambda o, L: any(x.startswith("date order") for x in o["unresolved"])),
        ("design 3, an A/B of the same build (the order tripwire quiet)", mk(0.0, u=U1, edit=turns3(aa_settle=True)), n_all3, ("ARM", "NO-ARM", "MORE"), lambda o, L: not any(x.startswith(("date order", "settle", "date: one side")) for x in o["unresolved"]))):
        _c, L, o = run_ab(pairs, "slow", noise, 4)
        if o["verdict"] not in want or not check(o, L):
            fails.append(f"{name}: {o['verdict']} ({o.get('why')}; not graded {o.get('notGraded')}; unresolved {o.get('unresolved')}; order {o.get('dateOrder')}), wanted {' or '.join(want)} and its rows")
    # DESIGN 4 (THE RANGE PLAN): one ticker / date sequence on both sides, held by the plan hash and the matched rows
    def turns4(plan_cand="p1", shift_cand_plan=False, stale_cand=False, **kw):
        def edit(p):
            turns3(**kw)(p)
            p["meta"]["design"] = 4
            for side in SIDES:
                for j, r in enumerate(x for x in p[side] if x["trigger"] == "date"):
                    r["turn"]["design"] = 4
                    r["plan"] = j + (100 if (shift_cand_plan and side == "cand") else 0)
            sides = p["meta"].setdefault("sides", {})
            for side, h in (("base", "p1"), ("cand", plan_cand)):
                sm = sides.setdefault(side, {}).setdefault("meta", {})
                sm["rangePlan"] = {"design": 4, "hash": h} if h else None
                sm["isolation"] = {"mode": "browser", "accountState": "account" if (stale_cand and side == "cand") else "fresh", "dropped": {"n": 40, "keys": []}}
        return edit
    aa4 = mk(0.0, k=10, u=U1, edit=turns4(aa_settle=True))
    _c, _l, aa4o = run_aa(aa4, "slow", 12)
    n_all4 = noise_of(aa4)
    if aa4o["noise"].get("design") != 4 or "date|p50" not in aa4o["noise"]["sd"]:
        fails.append(f"an A/A of design 4 did not keep design-4 date noise: {aa4o['noise'].get('design')} {sorted(aa4o['noise']['sd'])[:4]}")
    for name, pairs, noise, want, check in (
        ("design 4, one plan on both sides, its own A/A on file", mk(edit=turns4()), n_all4, ("ARM",), lambda o, L: o["design"] == 4 and o["noiseFrom"] == "aa" and "date" not in o["notGraded"]),
        ("design 4, the two sides' plans differ", mk(edit=turns4(plan_cand="p2")), n_all4, ("MORE",), lambda o, L: "range plan" in o["notGraded"].get("date", "")),
        ("design 4, no plan on the candidate", mk(edit=turns4(plan_cand=None)), n_all4, ("MORE",), lambda o, L: "range plan" in o["notGraded"].get("date", "")),
        ("design 4, the candidate started from its account's own board", mk(edit=turns4(stale_cand=True)), n_all4, ("MORE",), lambda o, L: "account states" in o["notGraded"].get("date", "")),
        ("design 4, one plan but the candidate's jumps at other steps (not one sequence)", mk(edit=turns4(shift_cand_plan=True)), n_all4, ("MORE",), lambda o, L: "range plan" in o["notGraded"].get("date", "")),
        ("design 4 read with the design-3 A/A (never applied)", mk(edit=turns4()), n_all3, ("ARM", "NO-ARM", "MORE"), lambda o, L: o["noiseFrom"] == "pairs" and "date" in o["vetoOnly"]),
        ("design 3 read with the design-4 A/A (never applied)", mk(edit=turns3()), n_all4, ("ARM", "NO-ARM", "MORE"), lambda o, L: o["noiseFrom"] == "pairs")):
        _c, L, o = run_ab(pairs, "slow", noise, 4)
        if o["verdict"] not in want or not check(o, L):
            fails.append(f"{name}: {o['verdict']} ({o.get('why')}; not graded {o.get('notGraded')}; unresolved {o.get('unresolved')}), wanted {' or '.join(want)} and its rows")
    # DESIGN 5: the plan from the rig's universe by (seed, pair), the member snapshot on both sides, THE PAIRED DATE ESTIMATOR
    def turns5(snap_cand="s1", cand_mult=1.0, base_second=1.0, boot_cand=None, miss=(0, 0), miss_why_cand=None, **kw):
        def edit(p):
            turns4(**kw)(p)
            p["meta"]["design"] = 5
            for side in SIDES:
                for j, r in enumerate(x for x in p[side] if x["trigger"] == "date"):
                    r["turn"]["design"] = 5
                    r["turn"]["first"] = (j % 2 == 0) == (side == "base")   # (one first side a step, alternating)
                    if side == "cand" and cand_mult != 1.0 and r.get("ms") is not None:
                        r["ms"] = r["ms"] * cand_mult
                    if side == "base" and base_second != 1.0 and not r["turn"]["first"] and r.get("ms") is not None:
                        r["ms"] = r["ms"] * base_second   # (cross-billing: base's second jumps slower, the candidate's tail billed to them)
                sm = p["meta"]["sides"][side]["meta"]
                sm["isolation"] = {"mode": "browser", "accountState": "snapshot", "snapshotHash": "s1" if side == "base" else snap_cand, "dropped": {"n": 40, "keys": []}}
                sm["bootCheck"] = dict(boot_cand) if side == "cand" and boot_cand is not None else {"surface": "charts", "dialogs": 0, "dialogNames": [], "rows": 20, "covered": 0, "coveredBy": {}}
                n_miss = miss[0] if side == "base" else miss[1]
                sm["rangePlan"] = {**(sm.get("rangePlan") or {}), "miss": n_miss, "missWhy": dict(miss_why_cand) if side == "cand" and miss_why_cand else ({"not in the list": n_miss} if n_miss else {})}
        return edit
    aa5 = mk(0.0, k=10, u=U1, edit=turns5(aa_settle=True))
    _c, _l, aa5o = run_aa(aa5, "slow", 12)
    n_all5 = noise_of(aa5)
    if aa5o["noise"].get("design") != 5 or "date|phl" not in aa5o["noise"]["sd"] or not {"date|phl", "date|pos"} <= set((aa5o["noise"].get("paired") or {})) \
            or aa5o["noise"]["paired"]["date|phl"].get("n") != 10 or "mean" not in aa5o["noise"]["paired"]["date|pos"]:
        fails.append(f"an A/A of design 5 did not keep date|phl with its n_e and date|pos with its mean: {aa5o['noise'].get('design')} {aa5o['noise'].get('paired')}")
    n_all5_phl_only = {**n_all5, "paired": {k: v for k, v in n_all5["paired"].items() if k != ("date", "pos")}}
    n_all5_no_ne = {**n_all5, "paired": {**n_all5["paired"], ("date", "phl"): {"sd": n_all5["paired"][("date", "phl")]["sd"]}}}
    for name, pairs, noise, want, check in (
        ("design 5, its own A/A on file (date graded by the paired estimator)", mk(edit=turns5()), n_all5, ("ARM",), lambda o, L: o["design"] == 5 and o["datePaired"] and o["datePaired"]["from"] == "aa" and not o["datePaired"]["vetoOnly"]),
        ("design 5 with no A/A: veto-only, and MORE (needs its A/A)", mk(edit=turns5()), None, ("MORE",), lambda o, L: o["datePaired"] and o["datePaired"]["vetoOnly"] and not any(g.startswith("date") for g in o["gain"]) and any("needs its A/A" in u for u in o["unresolved"])),
        ("design 5 with an A/A of date|phl but no date|pos: MORE (needs its A/A)", mk(edit=turns5()), n_all5_phl_only, ("MORE",), lambda o, L: any("needs its A/A" in u and "date|pos" in u for u in o["unresolved"])),
        ("design 5 with a date|phl lacking its n_e: not read (veto-only, MORE)", mk(edit=turns5()), n_all5_no_ne, ("MORE",), lambda o, L: o["datePaired"]["vetoOnly"] and any("date|phl" in u for u in o["unresolved"])),
        ("design 5, a dialog open at the candidate's boot: date and range MORE", mk(edit=turns5(boot_cand={"dialogs": 1, "dialogNames": ["div.tour"], "rows": 20, "covered": 0})), n_all5, ("MORE",), lambda o, L: "dialog" in o["notGraded"].get("date", "") and "dialog" in o["notGraded"].get("range", "dialog")),
        ("design 5, the candidate's list rows covered at boot: MORE", mk(edit=turns5(boot_cand={"dialogs": 0, "rows": 20, "covered": 3})), n_all5, ("MORE",), lambda o, L: "3 of 20 list rows covered" in o["notGraded"].get("date", "")),
        ("design 5, the candidate's boot check failed: MORE", mk(edit=turns5(boot_cand={"err": "page gone"})), n_all5, ("MORE",), lambda o, L: "boot check failed" in o["notGraded"].get("date", "")),
        ("design 5, a planned ticker covered on the candidate: MORE", mk(edit=turns5(miss=(0, 1), miss_why_cand={"covered": 1})), n_all5, ("MORE",), lambda o, L: "plan misses covered 1" in o["notGraded"].get("date", "")),
        ("design 5, plan misses 0 vs 3: MORE", mk(edit=turns5(miss=(0, 3))), n_all5, ("MORE",), lambda o, L: "more than 2 apart" in o["notGraded"].get("date", "")),
        ("design 5, plan misses 0 vs 2 (not in the list): graded", mk(edit=turns5(miss=(0, 2))), n_all5, ("ARM",), lambda o, L: "date" not in o["notGraded"]),
        ("design 5, base's second jumps 40% slower (cross-billing): the position rule, MORE", mk(edit=turns5(base_second=1.4)), n_all5, ("MORE",), lambda o, L: "pos" in o["tripped"] and o["datePos"] and abs(o["datePos"]["d"]) > o["datePos"]["tol"]),
        ("design 5, the candidate's date jumps 40% slower: paired WORSE", mk(edit=turns5(cand_mult=1.4)), n_all5, ("NO-ARM",), lambda o, L: any("date" in w and "paired worse" in w for w in o["worse"])),
        ("design 5, the two sides' member snapshots differ", mk(edit=turns5(snap_cand="s2")), n_all5, ("MORE",), lambda o, L: "member snapshots" in o["notGraded"].get("date", "")),
        ("design 5 read with the design-4 A/A (never applied)", mk(edit=turns5()), n_all4, ("ARM", "NO-ARM", "MORE"), lambda o, L: o["noiseFrom"] == "pairs")):
        _c, L, o = run_ab(pairs, "slow", noise, 4)
        if o["verdict"] not in want or not check(o, L):
            fails.append(f"{name}: {o['verdict']} ({o.get('why')}; paired {o.get('datePaired')}; not graded {o.get('notGraded')}; unresolved {o.get('unresolved')}), wanted {' or '.join(want)} and its rows")
    # DESIGN 6: THE TYPED GAP, a gate (design 5: printed). Each typed row gets a switch time: base at 20 s steps, the candidate `off` s
    # after it (a matched typed ticker's two switches `off` s apart; design 5's median was 1.3 s on normal)
    def turns6(off=10.0, close_pairs=None, design=6, **kw):
        def edit(p):
            turns5(**kw)(p)
            p["meta"]["design"] = design
            for side in SIDES:
                for r in p[side]:
                    if r["trigger"] == "date":
                        r["turn"]["design"] = design
                for j, r in enumerate(x for x in p[side] if x["trigger"] == "typed"):
                    near = close_pairs is None or p["n"] in close_pairs
                    r["switchAt"] = 1798290000.0 + 20.0 * j + ((off if near else 10.0) if side == "cand" else 0.0)
        return edit
    aa6 = mk(0.0, k=10, u=U1, edit=turns6(aa_settle=True))
    _c, _l, aa6o = run_aa(aa6, "slow", 12)
    n_all6 = noise_of(aa6)
    if aa6o["noise"].get("design") != 6 or "date|phl" not in aa6o["noise"]["sd"] or aa6o.get("noiseRefused") or _c != 0:
        fails.append(f"an A/A of design 6 kept no date|phl of design 6 (or was refused): {aa6o['noise'].get('design')} {sorted(aa6o['noise']['sd'])[:4]} {aa6o.get('noiseRefused')}")
    # (review F1) an A/A whose typed gap did not hold: its noise is REFUSED (exit 2, never written)
    _c, _l, aa6c = run_aa(mk(0.0, k=10, u=U1, edit=turns6(off=1.0, aa_settle=True)), "slow", 12)
    if _c != 2 or aa6c.get("verdict") != "NOISE-REFUSED" or not aa6c.get("noiseRefused") or not any(x.startswith("NOISE REFUSED") for x in _l):
        fails.append(f"an A/A of design 6 whose typed gap did not hold was not refused: exit {_c}, {aa6c.get('verdict')}, {aa6c.get('noiseRefused')}")
    for name, pairs, noise, want, check in (
        ("design 6, its own A/A, every typed ticker 10 s apart on the two sides: ARM", mk(edit=turns6()), n_all6, ("ARM",),
         lambda o, L: o["design"] == 6 and o["typedGap"]["close"] == 0 and o["typedGap"]["matched"] > 0 and not any("TYPED GAP" in u for u in o["unresolved"])),
        ("design 6, every typed ticker 1 s apart: the typed gap did not hold, MORE", mk(edit=turns6(off=1.0)), n_all6, ("MORE",),
         lambda o, L: any("THE TYPED GAP did not hold" in u for u in o["unresolved"]) and o["typedGap"]["share"] == 1.0),
        ("design 6, base 1 s AFTER the candidate (either order counts): MORE", mk(edit=turns6(off=-1.0)), n_all6, ("MORE",),
         lambda o, L: any("THE TYPED GAP did not hold" in u for u in o["unresolved"])),
        ("design 6, 1 s apart in one pair of 8 (13%, past 5%): MORE", mk(edit=turns6(off=1.0, close_pairs={"1"})), n_all6, ("MORE",),
         lambda o, L: any("THE TYPED GAP did not hold" in u for u in o["unresolved"]) and 0.1 < o["typedGap"]["share"] < 0.15),
        ("design 6, 4.5 s apart (past TYPED_CLOSE_S): ARM", mk(edit=turns6(off=4.5)), n_all6, ("ARM",), lambda o, L: o["typedGap"]["close"] == 0),
        ("design 6, the candidate 10 s BEFORE base (|gap|, not cand - base): ARM", mk(edit=turns6(off=-10.0)), n_all6, ("ARM",),
         lambda o, L: o["typedGap"]["close"] == 0 and o["typedGap"]["matchedShare"] == 1.0),
        ("design 5, every typed ticker 1 s apart: printed, not a gate (ARM)", mk(edit=turns6(off=1.0, design=5)), n_all5, ("ARM",),
         lambda o, L: o["typedGap"]["share"] == 1.0 and not any("TYPED GAP" in u for u in o["unresolved"]) and any(x.startswith("THE TYPED GAP (design 5") for x in L))):
        _c, L, o = run_ab(pairs, "slow", noise, 4)
        if o["verdict"] not in want or not check(o, L):
            fails.append(f"{name}: {o['verdict']} ({o.get('why')}; typed gap {o.get('typedGap')}; unresolved {o.get('unresolved')}), wanted {' or '.join(want)} and its rows")
    # DESIGN 7: THE RANGE PRESS'S FIRST PAINT. Never an ARM without an A/A of design 7: design 6's noise is never read for it, and the
    # pairs' own spread does not stand in for it (MORE, named); with its own A/A it grades as design 6 did
    n_all7 = noise_of(mk(0.0, k=10, u=U1, edit=turns6(aa_settle=True, design=7)))
    own7 = lambda o: any(u.startswith("rig design 7 needs its own A/A") for u in o["unresolved"])  # noqa: E731
    if n_all7.get("design") != 7:
        fails.append(f"an A/A of design 7 kept design {n_all7.get('design')}")
    for name, pairs, noise, want, check in (
            ("design 7, its own A/A on file: ARM", mk(edit=turns6(design=7)), n_all7, ("ARM",), lambda o, L: o["design"] == 7 and o["noiseFrom"] == "aa" and not own7(o)),
            ("design 7 handed design 6's A/A: never read, MORE (needs its own)", mk(edit=turns6(design=7)), n_all6, ("MORE",),
             lambda o, L: o["noiseFrom"] == "pairs" and own7(o) and any(x.startswith("RIG DESIGN 7: NO A/A") for x in L)),
            ("design 7, no A/A on file: MORE (needs its own)", mk(edit=turns6(design=7)), None, ("MORE",), lambda o, L: own7(o)),
            ("design 6, no A/A on file: its own spread, as before (no design-7 gate)", mk(edit=turns6()), None, ("ARM", "MORE", "NO-ARM"), lambda o, L: not own7(o))):
        _c, L, o = run_ab(pairs, "slow", noise, 4)
        if o["verdict"] not in want or not check(o, L):
            fails.append(f"{name}: {o['verdict']} ({o.get('why')}; noise from {o.get('noiseFrom')}; unresolved {o.get('unresolved')}), wanted {' or '.join(want)} and its rows")
    # noise.json per rig design: an entry is read by an A/B of its own design alone, its key AND its field; a folder of two designs
    with tempfile.TemporaryDirectory() as d:
        f = os.path.join(d, "noise.json")
        with open(f, "w", encoding="utf-8") as fh:
            json.dump({"device": {noise_key("slow", "all"): {"sd": {"date|p50": 47.8}, "pairs": 8, "mix": "all"},
                                  noise_key("slow", "all", 2): {"sd": {"date|p50": 9.0}, "pairs": 8, "mix": "all", "design": 2},
                                  noise_key("normal", "all", 2): {"sd": {"date|p50": 9.0}, "pairs": 8, "mix": "all"}}}, fh)
        one, two, unfielded = load_noise(f, "slow", "all", 1), load_noise(f, "slow", "all", 2), load_noise(f, "normal", "all", 2)
        if not one or one["sd"][("date", "p50")] != 47.8 or not two or two["sd"][("date", "p50")] != 9.0 or unfielded is not None \
                or len({noise_key("slow", "all"), noise_key("slow", "all", 2), noise_key("slow", "core")}) != 3 or noise_key("slow", "core") != "slow":
            fails.append(f"noise.json is not read per rig design: design 1 {one and one['sd']}, design 2 {two and two['sd']}, an @2 entry without its field {unfielded}")
        with open(f, "w", encoding="utf-8") as fh:   # (design 7) a book holding design 6 only: nothing for design 7
            json.dump({"device": {noise_key("slow", "all", 6): {"sd": {"date|p50": 9.0}, "pairs": 8, "mix": "all", "design": 6}}}, fh)
        if load_noise(f, "slow", "all", 7) is not None or not load_noise(f, "slow", "all", 6):
            fails.append("noise.json: design 7 must read nothing from a book holding design 6 alone")
    # (design 7) pair.json's design against the sweep's stamp: equal reads None, a design-6 stamp under a design-7 pair.json is refused
    st7 = mk(k=2, edit=turns6(design=7))
    for p in st7:
        for s_ in SIDES:
            sm_ = p["meta"].setdefault("sides", {}).setdefault(s_, {}).setdefault("meta", {})
            sm_["turns"], sm_["rangePlan"] = {"design": 7}, {**(sm_.get("rangePlan") or {}), "design": 7}
    ok7 = design_stamp_why(st7)
    st7[1]["meta"]["sides"]["cand"]["meta"]["rangePlan"] = {"design": 6}
    bad7 = design_stamp_why(st7)
    if ok7 is not None or not bad7 or "pair 2 cand rangePlan 6" not in bad7:
        fails.append(f"design_stamp_why: matching stamps {ok7!r}, a design-6 stamp under design 7 {bad7!r}")
    if design_of(mk(k=2)) != 1 or design_of(mk(k=2, edit=turns())) != 2 or design_of(mk(k=2) + mk(k=2, edit=turns())) is not None:
        fails.append("design_of: one design per run, none = 1, two designs refused")
    for f in fails:
        print("self-check FAILED:", f)
    print("verdict self-check (other triggers): rows appear, veto, gain only with an A/A of the mix, floor, too few / unreliable / too coarse = MORE, "
          "other counts veto, the range board off the core, 8 pairs for all, noise per device and mix, pair.py's mixes, one clock per pair; "
          "the rig design: its own A/A noise only, dates not taken in turns = MORE, one design per folder; design 3: quiet jumps only (A/B, A/A, MIN_EXTRA), the share and order rules" if not fails else f"{len(fails)} failure(s)")
    return 1 if fails else 0


def calibrate_veto_cli(pairs, root, device, design, opt):
    """`<A/A dir> --calibrate-veto [--device D] [--run ID] [--cv N] [--cv-k 8,16] [--noise noise.json --write] [--json FILE]`:
    THE CALIBRATED VETO of an A/A folder (its c(k) and variance models printed); --cv N holds it out (veto_cv, N pseudo-A/Bs per
    half, k and effect); --write puts it (and the held-out result) into the noise entry of the folder's device, mix and design,
    only when that entry was measured on the same run (--run must equal the entry's `run`): the entry's sd is never touched"""
    if any(not p["meta"].get("aa") for p in pairs if not p.get("noMeta")):
        print(f"{root}: not an A/A (a pair.json without aa: true); THE CALIBRATED VETO is measured on same-build pairs only")
        return 2
    if "--write" in sys.argv[1:] and opt("--pairs"):   # (review #6616 nit: never a veto of a subset beside the noise of every pair)
        print(f"NOT WRITTEN: --pairs {opt('--pairs')} with --write: the veto is kept only beside the noise of the same pairs (all of the A/A's)")
        return 2
    mix = mix_of(pairs)
    cal = calibrate_veto(pairs, run=opt("--run"))
    print(f"THE CALIBRATED VETO of {root} ({device}, {mix} mix, rig design {design}; pairs {', '.join(cal['calibratedOn']['pairs'])}): c(k) {cal['c']} "
          f"for a family-wise {VETO_FW:.0%} (cAA(k), against the A/A's spread alone: {cal['cAA']}); per reading sqrt(a + b/k) at 8 / 16 / 24 pairs (and its share a / (a + b/8) that does NOT shrink with k):")
    for key, m in cal["model"].items():
        print(f"  {key}: " + " / ".join(f"{veto_scale(m, k):.4g}" for k in (8, 16, 24)) + f"  ({(m['a'] / (m['a'] + m['b'] / 8) if m['a'] + m['b'] else 0):.0%})")
    if opt("--cv"):
        cv = veto_cv(pairs, device, int(opt("--cv")), tuple(int(x) for x in opt("--cv-k", "8,16").split(",")), seed=int(opt("--seed", "1")))
        cal["heldOut"] = cv
        print(cv["summary"])
    if opt("--json"):
        with open(opt("--json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(cal, f, indent=1)
    if "--write" in sys.argv[1:]:
        path = opt("--noise", os.path.join(HERE, "noise.json"))
        with open(path, encoding="utf-8") as f:
            book = json.load(f)
        key = noise_key(device, mix, design)
        e = (book.get("device") or {}).get(key)
        if isinstance(e, dict) and isinstance(e.get("pairs"), int) and e["pairs"] != cal["calibratedOn"]["pairCount"]:
            print(f"NOT WRITTEN: {path} entry {key}: the veto is calibrated on {cal['calibratedOn']['pairCount']} valid pairs, the entry's noise on "
                  f"{e['pairs']}: it is kept only beside the noise of the same pairs")
            return 2
        if not e or not opt("--run") or str(e.get("run")) != str(opt("--run")):
            print(f"NOT WRITTEN: {path} entry {key} " + ("is missing" if not e else f"was measured on run {e.get('run')}, not --run {opt('--run')}")
                  + ": the veto is kept only beside the noise of the same A/A")
            return 2
        e["veto"] = cal
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(book, f, indent=1, sort_keys=True)
            f.write("\n")
        print(f"written: {path} entry {key} `veto` (calibrated on run {opt('--run')}, pairs {', '.join(cal['calibratedOn']['pairs'])})")
    return 0


def main() -> int:
    a = sys.argv[1:]
    if a == ["--self-check"]:
        return max(self_check(), extra_self_check(), budget_self_check(), phl_self_check(), smoke_self_check(), veto_self_check())
    if a == ["--self-check-veto"]:
        return veto_self_check()
    if not a or a[0].startswith("--"):
        print(__doc__)
        return 2
    opt = lambda k, d=None: a[a.index(k) + 1] if k in a and a.index(k) + 1 < len(a) else d  # noqa: E731
    root, device = a[0], opt("--device", "slow")
    pairs = load(root)
    if not pairs:
        print(f"no pair-* folder in {root}")
        return 2
    minutes = next((p["meta"].get("minutes") for p in pairs if p["meta"].get("minutes")), None)
    design = design_of(pairs)
    if design is None:
        print(f"the pairs of {root} are of two rig designs (pair.json design: {sorted({int(p['meta'].get('design') or 1) for p in pairs if not p.get('noMeta')})}): never read together")
        return 2
    stamp_why = design_stamp_why(pairs)
    if stamp_why:
        print(f"the pairs of {root}: {stamp_why}: never graded (exit 2)")
        return 2
    if smoke_pairs(pairs):
        code, lines, out = run_smoke(pairs, device)
        out.update(device=device, minutes=minutes)
        if opt("--write-noise") or "--pseudo-ab" in a or "--calibrate-veto" in a:
            lines.append(f"(asked for {'noise' if opt('--write-noise') or '--calibrate-veto' in a else 'pseudo-A/Bs'}: REFUSED, a smoke's pairs ({', '.join(smoke_pairs(pairs))}) are never noise)")
        text = "\n".join(lines) + "\n"
        print(text)
        if opt("--md"):
            with open(opt("--md"), "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        if opt("--json"):
            with open(opt("--json"), "w", encoding="utf-8", newline="\n") as f:
                json.dump(out, f, indent=1, default=str)
        return code
    if opt("--pairs"):   # (--pairs a-b: only those pair numbers, e.g. one half of an A/A)
        lo, hi = (int(x) for x in opt("--pairs").split("-"))
        pairs = [p for p in pairs if str(p["n"]).isdigit() and lo <= int(p["n"]) <= hi]
    if opt("--swap-draws") and ("--pseudo-ab" in a or "--calibrate-veto" in a):   # (the drawn swap test's resolution past
        globals()["SWAP_DRAWS"] = int(opt("--swap-draws"))                       # SWAP_EXACT_MAX pairs: a farm's speed, never a grade's)
    if "--calibrate-veto" in a:
        return calibrate_veto_cli(pairs, root, device, design, opt)
    if "--pseudo-ab" in a:
        nf = opt("--noise")
        noise = load_noise(nf, device, mix_of(pairs), design) if nf else None
        res = pseudo_ab(pairs, noise, int(opt("--pseudo-ab", "200")), int(opt("--seed", "1")), device, int(opt("--k", "0")), opt("--effect"))
        print(f"pseudo-A/Bs of {root} ({device}, rig design {design}, noise {'from ' + nf if noise else 'the pairs own spread'}): {res['runs']} runs, "
              f"false MORE from the tripwires {res['falseMore']:.1%} (budget {ALPHA_TOTAL:.0%}); per rule: "
              + (", ".join(f"{r} {v:.1%}" for r, v in res["perRule"].items()) or "none") + f"; split {res['split']}; "
              f"guard (a) (wrong bars, outside the budget) same-build MORE {res['guardA']:.1%}, tripwires or guard {res['falseMoreWithGuard']:.1%}"
              + ("" if not (res.get("datePaired") or {}).get("read") else f"; date paired (its own level {res['datePaired']['level']:.0%}) false worse "
                 f"{res['datePaired']['falseWorse']:.1%}, false better {res['datePaired']['falseBetter']:.1%} of {res['datePaired']['read']} read")
              + "; the grade's own readings (p50 and <=60, one-sided 95% each, every one false): "
              + (", ".join(f"{r} {v:.1%}" for r, v in res["grade"].items()) or "none")
              + ("" if "verdicts" not in res else f"; THE FULL VERDICT{' (every ARM a false one)' if not res['effect'] else ''} of {res['k']} pairs"
                 f"{', effect ' + res['effect'] if res['effect'] else ''}: {res['verdicts']}, {'' if not res['effect'] else 'NOT '}false ARM {res['falseArm']:.1%} "
                 f"(Wilson 95% {res['falseArmWilson95'][0]:.1%}-{res['falseArmWilson95'][1]:.1%}), {'' if not res['effect'] else 'NOT '}false WORSE (any NO-ARM) "
                 f"{res['falseWorse']:.1%} (Wilson 95% {res['falseWorseWilson95'][0]:.1%}-{res['falseWorseWilson95'][1]:.1%})"
                 + ("" if not noise else "; the veto " + ("calibrated" if noise.get("veto") else f"NOT CALIBRATED ({noise.get('vetoWhy')})"))))
        if opt("--json"):
            with open(opt("--json"), "w", encoding="utf-8", newline="\n") as f:
                json.dump(res, f, indent=1)
        return 0 if res["falseMore"] is not None and res["falseMore"] <= ALPHA_TOTAL else 4
    if "--aa" in a:
        code, lines, out = run_aa(pairs, device, minutes)
    else:
        noise = load_noise(opt("--noise", os.path.join(HERE, "noise.json")), device, mix_of(pairs), design)
        code, lines, out = run_ab(pairs, device, noise, int(opt("--min-pairs", "4")))
    out["device"] = device
    out["minutes"] = minutes
    if "--aa" in a and opt("--write-noise") and out.get("noise") and "--device" not in a:   # (review #6616 nit: never the default device's key)
        lines.append(f"(asked for --write-noise {opt('--write-noise')}: REFUSED, name the A/A's device with --device slow|normal; nothing written)")
        code = 2
    if "--aa" in a and opt("--write-noise") and out.get("noise") and out.get("noiseRefused"):
        lines.append(f"(asked for --write-noise {opt('--write-noise')}: REFUSED, the A/A's typed gap did not hold; nothing written)")
    if "--aa" in a and opt("--write-noise") and out.get("noise") and not out.get("noiseRefused") and "--device" in a:
        path = opt("--write-noise")
        try:
            with open(path, encoding="utf-8") as f:
                book = json.load(f)
        except (OSError, ValueError):
            book = {}
        import datetime
        out["noise"]["veto"] = calibrate_veto(pairs, run=opt("--run"))   # (THE CALIBRATED VETO, from the same A/A's pairs)
        lines.append(f"THE CALIBRATED VETO written with the noise: c(k) {out['noise']['veto']['c']} (family-wise {VETO_FW:.0%}); hold it out with --calibrate-veto --cv N")
        book.setdefault("device", {})[noise_key(device, out["noise"]["mix"], out["noise"]["design"])] = {"at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d"), "run": opt("--run"), **out["noise"]}
        book["what"] = ("sd_d per metric: the rms difference between the two sides of a same-build pair on one runner (verdict.py --aa). "
                        "verdict.py reads it as the A/B tolerance: 1.645 * sd_d / sqrt(valid pairs). Measure again after any change of runner image, Chrome pin or rig.")
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(book, f, indent=1, sort_keys=True)
            f.write("\n")
    lines += load_lines(out.get("load") or load_facts(pairs))
    text = "\n".join(lines) + "\n"
    print(text)
    if opt("--md"):
        with open(opt("--md"), "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    if opt("--json"):
        with open(opt("--json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(out, f, indent=1, default=str)
    return code


if __name__ == "__main__":
    sys.exit(main())
