# Charts at 100%: plan and roadmap

Written 2026-12-12 (Sat). Owner goal: every chart switch fast, accurate and live, for every member, every
ticker, every session, every device, always. This page says what "100%" means in measurements, where we
stand, why misses remain, what infrastructure keeps it at 100% once reached, and the dated plan.

## 1. The bar (what "100%" means)

| # | Goal | Measured as |
|---|------|-------------|
| G1 | Fast | Press to pixels (the browser's Event Timing, RUM `input`) <= 60 ms for EVERY switch: arrow, typed, click, timeframe, linked 2/4/8, grid, Terminal, W/M. Our own press to chart drawn (`content`) <= 40 ms. |
| G2 | One paint | Nothing drawn changes after the first paint: no price, bar or volume change (sweep `staged` = 0). |
| G3 | Accurate | Every closed candle equals the vendor's settled bar (sweep `candles differ` = 0; pack reconcile flags after arbitration = 0). Rules follow TradingView where they differ (daily volume includes overnight; spin-off rule). |
| G4 | Live | A trade reaching our servers is on the pixel <= 40 ms. The vendor leg (exchange to us, ~200 ms) is reported separately, never hidden. |
| G5 | Everywhere | Browser and desktop app; every session (pre, regular, post, closed); popular and obscure tickers; members' real devices. |

How it is graded:
- **Sweeps** (`run-sweep.sh`): 10+ random tickers per source, a new random source each run (owner rule). Popular and
  wide lists, regular and extended hours, every surface.
- **Field numbers** from real members (`/api/admin/perf/field-switches`), the final authority.

Straight about the limit: a member's own machine can stall a frame (another tab, the OS, a full heap), and we
cannot fix that from our side. Those misses still count as misses. Each one is classified (device-bound vs ours),
and the device-bound share is driven down by device tiers (section 4, P5). "100%" below means: zero misses of
ours, and every other miss seen, explained and owned.

## 2. Where we stand (dated, with sources)

| Area | Number | Source |
|------|--------|--------|
| Regular hours, popular tickers, all surfaces, W/M on | 1862/1915 = **97.2%** <= 60 ms; staged 61; candles differ 39; pass-all 93.2% | sweep 12-12 night (wm-run1) |
| Extended hours mode | 1273/1607 = **79.2%** <= 60 ms; click 68% (p95 330 ms), typed 61% (p95 509 ms); staged 111; candles differ 63; **hang/blank/page error 10** | sweep 12-12 04:27Z (eth-p1) |
| Extended hours on repaired packs (build 20261212T1752Z) | 1561/1816 = **86.0%** <= 60 ms; click 83%, typed 64%; **hang/blank/page error 3**; staged switches 167, of which 92 changed only the Fri 12-11 16:00 ET bar (section 3, class 5); the other 75 = 4.1% of switches (was 111 = 6.9%) | sweep 12-12 18:45Z (eth-p1-post4) |
| Arrows / timeframe on /charts | 100% / 99.6% | same |
| 8 linked charts (after #4851) | arrows 0% -> 94% <= 60 ms (p50 79 -> 34 ms); typed p50 103 -> 59 ms, 18/32 <= 60 | ABBA 12-12 15:07-15:20Z |
| Real members | 93.7% <= 60 ms (12-11); was 48.9% on 12-05 | field-switches page |
| Data repair (pack vs bars-api) | first mode-1 run 12-12 17:02Z: 10,437 store bars corrected, 101 symbols arbitrated, ~386k flagged bars not yet arbitrated | bars-api `[pack-reconcile] published` |

## 3. Why misses remain: five root-cause classes

1. **Two bar stores disagree.** The worker's store builds the device packs; bars-api's store answers `/api/bars`.
   Where they differ, the chart paints the pack, then the server answer changes it (G2), or the pack is wrong (G3).
   Most staged charts are this class (94 of 126 in the 12-12 extended-hours sweep were volume alone).
   Now: pack reconcile + vendor arbitration (#5034, #5040) and settle share run every night and every weekend
   cycle. Structural fix: one writer for closed bars (Phase 4).
2. **Extended hours are not fully on the device path.** The 1m extended pack was refused (too few post-market
   rows), and extended-hours mode is still behind its flag (#4623). Switches fall back to the network, so p95 sits
   at 330-509 ms.
3. **Tickers outside the packs.** Intraday and daily packs hold about 3,500-3,600 symbols (W/M packs about 11,000);
   the universe is about 12,800. A typed or clicked obscure ticker goes to the network. Levers: pack shards at the
   edge (in build), prewarm (#4843), typed early-name (#4769).
   Read 12-12 (the sweep device's `packs.json`, build 20261212T2131Z): the EXT packs add ~9,000-9,300 symbols per
   intraday timeframe and D, so a desktop that has downloaded them holds ~12,600-12,900 symbols locally. What still
   goes to the network: (a) a device without the ext packs (a new member before the downloads finish, ext packs removed
   for room, phones and tablets where the store is off); (b) symbols in no pack (not proven by the build's gates);
   (c) extended-hours mode (1,482 symbols). For (a) on a device with the store on: one symbol's piece from the edge
   (`/api/seed/v1/<build>/<tf>/sym/<s-SYM>`, the same pack bytes), held by the device engine with every pack rule
   (app/src/data/deviceStore/piece.js, `localStorage uct.deviceStore.piece = 1`, default off). A piece is 18 ms warm
   at the edge and ~300 ms cold, against 60-990 ms for `/api/bars` on the same symbols, so a cold piece beats the
   network only sometimes: prewarming the pieces at the edge after each build is what makes it a <= 60 ms path.
   (12-12, stacked on #5122) The typed text's top name already reads the device urgently at every keystroke
   (typedLocal.js), so its piece is asked from the keystroke; at the 4-fetch cap the newest guess now takes the
   oldest other symbol's place, and background reads (list neighbours, a hovered row) start a low-priority piece
   without waiting for it (1 at a time, 24 per 5 min).
4. **Main-thread cost on multi-chart.** 8-linked typed switches are at p50 59 ms: React render, layout effects and
   `setData` scale with the rows held. Next lever: view-sized rows and coalesced commits (perf/linked8-view).
5. **Bars rewritten after the close.** Late prints and vendor aggregate replacements change closed live-built bars
   (`BARS_LATE_VOLUME` dry, stream-ingest post-close mark live).
   Measured 12-12 on the repaired packs: the **Fri 12-11 16:00 ET bar** (5m, 15m, 30m and the extended 60m) is
   missing the closing-auction print in every local copy (pack, IndexedDB, lake, memory), and `/api/bars` has it.
   CL's 1m bar is 12,091 on the device and 257,593 at the server; BBY's 5m is 3,820 and 15,818. That one bar is
   158 of the 219 staged charts, including 33 of the 45 price-or-bar ones: the auction's round-cent price replaces
   a 4-decimal one. Thursday's 16:00 bar agreed, and the 04:27Z run before the repair showed none of this. So the
   day's last session reached bars-api after the packs were built. Check after the next reconcile cycle. If
   every trading day's 16:00 bar arrives after the nightly build, the build must wait for the vendor's final
   16:00 bar, or the reconcile must carry it the same night.

Classified 12-12: of the 45 staged charts that changed by **price or bar count** on the repaired packs, 33 are the 16:00 bar
above. The other 12 fall into four groups:
- 5 weekly views shifted 8 bars off the left edge after the first paint (ESI, EGP, LKQ, VOD, WTFC).
- 2 daily views first drew empty and then filled 135 bars (CLF, SF).
- 4 half-cent rounding moves (0.006% or less), plus one 60m high off by 0.22% (AZO).
- 1 5m candle added inside the view (BEKE).

Traced 12-13 (three server-side data defects; each behind its own switch, default off, dry first):
- **2-decimal daily rows.** Stored D rows written before the store went 4-decimal (~2026-08-07/12) are 2-decimal, so a
  device's W / M resample differs from the server's 4-decimal W / M by a half-cent (CVX W 143.04 vs 143.045, DHR M
  232.34 vs 232.345). `BARS_D_PRECISION_HEAL` re-reads each ticker's dailies from the vendor (one call a ticker, the
  backfill share of the budget) into corrections-ledger SET rows; the ledger's one publisher publishes them.
  ⛔ `BARS_WM_FROM_D` stays off until that version is published: its 5% gate lets a half-cent through.
- **A 15m that is not its own 5m** (AZO 12-10 19:00 ET, the extended 60m's high 3162.05 over 5m highs of 3154.99):
  `BARS_15M_FROM_5M` rebuilds a settled 15m from its complete 5m and re-derives the 30m / 60m; `PACK_RECONCILE_HL`
  makes the pack reconcile compare high and low.
- **Bars the pack lacks**: `PACK_RECONCILE_MISSING` flags them; the vendor arbitrates; the worker inserts them.

**Hang/blank/page errors** fell from 10 to 3. These groups are traced in Phase 1.

## 4. The infrastructure that keeps it at 100% (pillars)

**P1. Measurement that never sleeps.**
- Scheduled sweeps on this PC under the heavy lock: closed market nightly and once in market hours daily, both
  sessions, popular and wide lists. Each run writes its ledger; `sumsweep.py` compares it with the last run.
- A daily field digest from real members; any day under target raises an alert with its slowest switches.
  Built 12-12 (flag `CHART_FIELD_DIGEST_ENABLED`, off): `api/services/chart_field_digest.py`, read at admin
  `GET /api/admin/charts/daily` (`field_digest`); a day under target is one WARNING in the ops alert feed
  (`GET /api/admin/bars/alerts`, never paged) and is kept in the stored digest.
- Every rig proves it can fail (`--inject staged|candle|blank`) before its numbers count.

**P2. Data correctness as an invariant, not a cleanup.**
- Every night: pack reconcile compares every packed key with bars-api, the vendor arbitrates the largest
  differences, and both stores take the vendor's bar (undo-logged). The daily flag count is published, and the
  target is 0 after arbitration.
  Built 12-12 (flag `CHART_DATA_INVARIANT_ENABLED`, off; bars-api): one row per as-of session in
  `chart_data_invariant.json` (unexplained after arbitration, one-writer totals, settle / spike counts), read at
  `GET /api/admin/charts/daily` (`data_invariant`).
- Breakers stay: a pack with too many flags publishes nothing rather than a wrong repair.
- End state: one writer for closed bars, so the two stores cannot disagree.

**P3. Every switch on the device path.**
- Done: /charts, linked, grid, Terminal, W/M (#4558).
- Next: extended hours (#4623 after eth-turn-on.md parts 1-5), the full universe through edge pack shards, and
  1m extended rows.

**P4. A regression cannot ship.**
- A CI speed rig on chart PRs (#5005; needs one line in `.github/workflows/speed-rig.yml`, owner: workflow scope).
- Merge nights are judged by sweeps, not A/Bs (deploys void A/Bs).

**P5. Platform stability and reach.**
- bars-api restarts on about half of all merges (watch paths `api/**`, whole-frontend build). Its stored build
  command is now Python deps only (12-12), but the shared `railway.json` overrides it until 2027-01-01. #5103 gives
  bars-api its own `railway.bars.json`, and bars-api's config path then moves to it. Later: split its import closure.
- ✅ DONE 12-12 (#5113): no-room devices re-measure at each recheck (estimate clears `headroom`; browser disk refusals back off 6/12/24/48/72 h), counted as `ds` `held:no-room`.
- Desktop app runs in the sweep (parity).
- A low-end device tier: a 4x CPU-throttled sweep and the `deviceMemory < 8` path checked.

## 5. Dated plan

**Phase 0: this weekend (12-12 / 12-13). Data repair to convergence.**
- [running] Repair loop: reconcile publish -> worker apply -> forced rebuild, repeated until Mon 06:00Z;
  6,000 vendor calls / 300 symbols per cycle.
- [done 12-12 18:45Z] Extended-hours sweep on rebuild #2 (1752Z): 79.2% -> 86.0% <= 60 ms, hang/blank 10 -> 3;
  the new staged cluster is one bar (Fri 16:00 ET, section 3 class 5). The #4851 A/B re-check is still to do.
  The sweep now refuses to time a device that holds an older main build than the server's.
- Count the distinct flagged symbols so the backlog has a finish date.
- [done 12-12] Classify the price/bar staged charts (section 3); hang/blank 3 left to trace.
- Exit: staged and candle-differ counts measured on repaired packs; backlog sized.

**Phase 1: Monday 12-14. The verdict.**
- 13:00Z pre-market check (`premarket.sh`); extended-hours parts 2/4/5 in pre-market.
- A market-hours sweep on the new build; field numbers for the day.
- EOD report: G1-G5 each met, or what is left with its cause and owner.

**Phase 2: week of 12-14. Close the known gaps.**
- Extended hours to the regular-hours level: 1m extended pack, post-market gaps, then flip #4623.
- Obscure tickers: edge pack shards live; typed/click on tickers outside the packs measured separately.
- 8-linked typed: view-sized rows and coalesced commits; ABBA to <= 60 ms.
- Fixes for whatever Phase 0 classified (price/bar staged, hang/blank).
- Reconcile backlog to 0 unarbitrated.

**Phase 3: week of 12-21. Make it permanent.**
- Scheduled sweeps and the daily field digest with alerts (P1).
- The CI speed gate live (P4).
- The daily data-invariant count reported (P2).

**Phase 4: January. Remove the classes for good.**
- One writer for closed bars (class 1 gone).
- bars-api import split and narrow watch paths.
- Low-end device tier and desktop parity in the rig.

## 6. Exit criteria: when we call it 100%

All three for five trading days in a row:
1. Sweeps (random sources, every session, every surface, browser and desktop): 100% <= 60 ms, staged 0, candles
   differ 0, hang/blank 0. The only allowed exception is a miss proven device-bound, listed with its evidence.
2. Real members: every day at target, every slow switch classified, none of ours left unfixed.
3. Data: 0 unexplained flags after arbitration in the nightly reconcile.

Then the pillars in section 4 keep it there: a drop is seen the same day and traced to its class.

## 7. Owner items

- bars-api build command: done 12-12 (stored setting). It takes effect with #5103 plus the config-path setting.
- `.github/workflows/speed-rig.yml`: the line for #5005 is done (#5088, merged 12-12).
- Field-numbers sign-in when the admin session expires.
