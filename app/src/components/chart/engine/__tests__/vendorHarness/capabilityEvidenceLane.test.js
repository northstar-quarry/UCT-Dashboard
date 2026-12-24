// app/src/components/chart/engine/__tests__/vendorHarness/capabilityEvidenceLane.test.js
//
// ─── WS-I PART 2 (2026-11-13) — EVERY CAPABILITY'S EVIDENCE WAS DRAWN BY THE RUN ──
//
// An admitted capability (`api/data/pine_runtime_allowlist.json` `capabilities`) names
// captures graded MATCH with the runtime pane on. A capture the HOST lane drew says
// nothing about the runtime lane, so each evidence capture's script must take the
// RUNTIME lane through the member door (`memberPaneDefinition`, a permitted member,
// every script graded: the harness's runtime-on mode). `tests/test_pine_capability_
// admission.py` (A8) holds the same ids to the committed runtime-on verdicts.

import { describe, it, expect, vi, beforeAll } from 'vitest'
import { asMember } from '../../../../../testing/runtimeGate'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { loadCapture, gradeCapture, REPO } from './harness'
import { fixturePath, itNeedsHeld } from '../../ast/__tests__/licenceHeld'
import { __permitRuntimePaneForTests, runtimePaneEnabled } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, latchRuntimeAdmission, runtimeSourceHash } from '../../runtimeKill'
import { memberPaneDefinition, __forceRuntimeLaneForTests } from '../../../builder/memberPane/memberPaneDefinition'
import { strategyBrokerFlag } from './strategyLane'
import { heldHolds, heldPinsOf, heldReading } from './storeHeld.js'
import { loadPineLibraryStoreFromEnv } from '../../ast/__tests__/pineLibraryStoreLoader.js'

const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
  .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
// ⭐⭐ (strategy-decl admission) — the strategy broker's flag ON, as the production build arms it (`Dockerfile.web`) and
// as the reach run measured it (`capabilityAdmission.measure.test.js`): a strategy's door mints the broker document
vi.stubEnv(strategyBrokerFlag(), '1')

const registry = JSON.parse(fs.readFileSync(path.join(REPO, 'api/data/pine_runtime_allowlist.json'), 'utf8')).capabilities
const verdicts = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/pine/vendor-harness/runtime-on/verdicts.json'), 'utf8'))
const fileOf = Object.fromEntries(verdicts.results.map((r) => [r.id, r.file]))
// ⭐ STORE-HELD (libraries chain, coordinator ruling 2026-11-19): the snapshot is graded with production's library
// store, and each row that needed it names the versions (`storeHeld`, `./storeHeld.js`). Library code is never
// committed, so where the store is not loaded (CI) such a case is SKIPPED BY NAME, saying which versions it needs,
// exactly as a licence-held capture is; with `PINE_LIBRARY_STORE` set to production's store it runs.
loadPineLibraryStoreFromEnv()
// ⭐⭐ (2026-11-19) both kinds of held input: a row graded with a local supply record (`supplyHeld`) is skipped by name
// where that record is not held, exactly as a store-held row is (`./storeHeld.js::heldHolds`)
const pinsOf = Object.fromEntries(verdicts.results.map((r) => [r.id, heldPinsOf(r)]))
function itNeedsHeldAndStore(id, name, fn, timeout) {
  const pins = pinsOf[id] || []
  if (pins.length && !heldHolds(pins)) return it.skip(`${name} [${heldReading(pins)}]`, fn, timeout)
  return itNeedsHeld(fileOf[id] ? [fileOf[id]] : [], name, fn, timeout)
}
const evidence = [...new Set(Object.values(registry)
  .filter((r) => r && r.admitted === true)
  .flatMap((r) => r.evidence.filter((e) => e.runtimeLane !== 'forced').map((e) => e.capture)))].sort()
// ⭐⭐ admit:request-other (coordinator ruling 2026-11-19) — an evidence entry marked `runtimeLane: "forced"` names a capture
// the member door draws on the HOST lane: its runtime-lane witness is the harness's forced lane
// (`memberPaneDefinition.js::__forceRuntimeLaneForTests`, #1985's REQ-B1). Each is held below to exactly that: the door
// draws it on the host lane (so the flag is true), forced it takes the runtime lane, and there it grades MATCH.
const forcedEvidence = [...new Set(Object.values(registry)
  .filter((r) => r && r.admitted === true)
  .flatMap((r) => r.evidence.filter((e) => e.runtimeLane === 'forced').map((e) => e.capture)))].sort()

// ⛔ A licence-held capture (docs/pine/vendor-harness/licence-held.json) is read from the local
// capture store when it is on this machine, and its case is SKIPPED BY NAME when it is not.
function sourceOfCapture(id) {
  return loadCapture(fixturePath(fileOf[id]) || path.join(REPO, fileOf[id])).capture.source.text
}

function laneOf(id) {
  const source = sourceOfCapture(id)
  const d = memberPaneDefinition({ source, id: 'u_capevidence', name: 'evidence lane' })
  return d.ok ? (d.lane || 'host') : `refused:${d.guard}`
}

describe('WS-I Part 2 — every admitted capability\'s evidence was drawn by the run', () => {
  beforeAll(() => {
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
  })

  it('there is evidence to check (a rail over nothing passes)', () => {
    expect(evidence.length).toBeGreaterThanOrEqual(10)
    expect(runtimePaneEnabled()).toBe(true)
  })

  for (const id of evidence) {
    itNeedsHeldAndStore(id, `${id} takes the runtime lane`, () => {
      expect(fileOf[id], id).toBeTruthy()
      expect(laneOf(id)).toBe('runtime')
    })
  }

  it('CONTROL: a capture the host draws reads host (the probe can say no)', () => {
    expect(laneOf('atr-bands-spy-1d-2026-10-03')).toBe('host')
  })

  for (const id of forcedEvidence) {
    itNeedsHeldAndStore(id, `${id}: the door draws it on the host lane; FORCED, the runtime lane MATCHES`, () => {
      expect(fileOf[id], id).toBeTruthy()
      expect(laneOf(id)).toBe('host')
      __forceRuntimeLaneForTests(true)
      try {
        expect(laneOf(id)).toBe('runtime')
        const capture = loadCapture(fixturePath(fileOf[id]) || path.join(REPO, fileOf[id])).capture
        expect(gradeCapture(capture).verdict.verdict).toBe('MATCH')
      } finally { __forceRuntimeLaneForTests(false) }
    }, 240000)
  }
})

// ─── THE REACH RUN'S LANES ARE THE DOOR'S (coordinator ruling 2026-11-13) ─────────
// `tests/test_pine_capability_admission.py` (REACH) reads the committed reach run
// (`runs/report.json`): no capture the RUNTIME lane draws under admission may DIVERGE.
// That is only true if the lanes it records are the door's, so each admitted capture
// is asked again here as the reach run asked it: the allowlist EMPTY, capability
// admission ON, the server's verdict (admitted) latched.
const report = JSON.parse(fs.readFileSync(path.join(REPO,
  'docs/pine/evidence/2026-11-16-draw1-drawing-objects/runs/report.json'), 'utf8'))
// ⭐ Q-HS2 WIRED (2026-12-11, feat/wire-hs2-sign-and-v4-candles) re-pinned one row, lane `null` -> `host`:
// `vw-hs2-v3-highestbars-spy-1d-2026-11-16`, refused until the v1-v3 bars sign was captured; it is now served, and the
// vendor harness grades it MATCH on every bar on both lanes (`hs2LegacyBarsSign.test.js`, the corpus harness).
// ⭐ CENSUS WAVE 1 (feat/census-wave1-state) re-pinned one row, lane `null` -> `runtime`:
// `vw-w34-i4-v2-selfref-seed-spy-1d-2026-11-16` (our v2 probe of bare self reads, the capture that pins the v1/v2
// seed to `na`): `v2SelfReferenceStatements` rewrites its bare reads now, and the run equals that capture on every
// plot and bar (`runtime/__tests__/censusW1V2SelfRef.test.js`).
// ⭐ HIST (Engine 64 (#1450), feat/pine-coverage-runtime-history) re-pinned one row of that report, lane
// `null` -> `runtime`: `kernel-channel-backquant-rddt-1d-2026-11-14` (a helper with history in a `?:` arm,
// now drawn while the arm runs every bar; runtime-on MATCH). `momentum-based-zigzag-rddt-1d-2026-11-14`
// left the report: the runtime lane reaches it too, its runtime-on grade is DIVERGE, so it is on the
// committed kill list and no longer admitted (docs/pine/evidence/2026-11-16-runtime-history/EVIDENCE.md).
// ⭐ TF-FOLD (request unit PR 1, engine 89) re-pinned the two cppivot-boss-floor-pivots rows (and its
// `admittedGraded` row), lane `null` -> `runtime`, runtime-on MATCH (27 / 27 on RDDT and SPY 1D): the runtime lane
// now reads its six-hop request timeframe (docs/pine/evidence/2026-11-19-request-unit/EVIDENCE.md); the
// population block re-derived (`capability_admission.py::populations_of`).
// ⭐ (request unit PR 2, engine 90) re-pinned one `admittedUngraded` row, lane `null` (`pine:request`) -> `runtime`:
// `reference:saty-atr-levels__99165984ef`. The runtime lane now reads its timeframe written as a call to its own function
// (`timeframe_func()`) and its extended-session own ticker at the chart's own "D" (EXT-OWN); asked as the reach run asks
// it (this file's member door), the door answers `runtime`. Its captures are licence-held (MATCH 32 / 32 on RDDT and SPY
// 1D, runtime-on: docs/pine/evidence/2026-11-20-request-unit-pr2/EVIDENCE.md); the population block re-derived.
// ⭐ DRAW-1 (engine 66, feat/pine-coverage-drawings): the reach run is RE-DERIVED on the engine-65 train
// tree (input, CAPADMIT_MODE=admission, report), so it carries HIST's rows above as the tool answers them.
// ⭐ ROUTE BY COST (Engine 73 (#1711), feat/route-by-cost) re-pinned 14 rows, lane `host` -> `runtime`: the
// door now moves a host document whose recurrences hold the main thread to the runtime lane when that lane
// draws the same picture (docs/pine/evidence/2026-11-17-host-lane-cost/EVIDENCE.md), and these 7 scripts'
// captures are the ones it moves (btc-charlie, pivot-point-supertrend, qqe-signals, trend-duration-forecast,
// trendlines, twin-range-filter, vw-ratchet-stops; RDDT and SPY each). Each was graded on the runtime lane
// after the change: 14 of 14 MATCH, every plot and object (and `runtimeOn` was MATCH in this report already).
// ⭐ PINE'S TOLERANT COMPARE (engine 78, feat/pine-tolerant-compare-engine, #1858) added 4 rows, lane `host`:
// contraction-box-doji-lines' RDDT and SPY captures. Its runtime kill entry was lifted on its own condition (both SPY
// captures re-grade MATCH runtime-on, run 44319610649), so the registry now admits it. The door answers `host` for
// all four, each MATCH on both lanes (docs/pine/evidence/2026-11-18-tolerant-compare/EVIDENCE.md).
// ⭐ U-STMT PR 1 (engine 82, feat/pine-statements, #1930) removed 3 rows, lane `null`:
// machine-learning-moving-average-backquant's RDDT and SPY captures. `ta.change(source, length)` on the runtime lane
// builds it, so this rail found the door answering `runtime` for all three; on that PR's run (44427583401) RDDT grades
// MATCH twice and SPY DIVERGE (the run stops at the array-operation limit). By the REACH stop rule the script is on
// the committed kill list, no longer admitted, and so no longer in the report
// (docs/pine/evidence/2026-11-18-ustmt-change-length/EVIDENCE.md).
// ⭐ PARITY UNIT LF step 1 (#1941, feat/parity-lf-run-owned) re-pinned 4 rows, lane `null` -> `runtime`: a runtime
// document whose host object program is clean now draws its RUN's drawings, so the door no longer refuses these probes
// (`pine:drawing` / `pine:collection`): rs-arm-label-last-bar RDDT and SPY 2026-11-15, and vw-object-gc-d SPY 1D and 1W
// (the 1W capture's id repeats the 1D one). Graded runtime-on in #1941's pine heavy run (44450876200): MATCH, MATCH,
// MATCH and INCONCLUSIVE (was INCONCLUSIVE, refused); none DIVERGES, so none is a REACH stop.
// ⭐ CO-2 (engine 84, feat/pine-theme-colours-runtime, #1984) removed 3 rows, lane `null`:
// volatility-coil-edge-bullbyte's RDDT (2026-11-14, 2026-11-17) and SPY captures. Theme colours on the runtime lane
// build it, so this rail found the door answering `runtime` for all three; on that PR's run (44482355116) all three
// grade DIVERGE (its "Signal Bar BG" background is not drawn). By the REACH stop rule the script is on the committed
// kill list, no longer admitted, and so no longer in the report
// (docs/pine/evidence/2026-11-18-co2-theme-colours-runtime/EVIDENCE.md).
// ⭐ A2 (engine 84, feat/pine-named-args-minmax, #1986) re-pinned 2 rows, lane `host` -> `runtime`:
// optimized-keltner-channels-sltp-strategy-for-btc's RDDT and SPY captures. A named argument on a served built-in
// (`color.new`, `array.new`) now builds it on the runtime lane, so this rail found the door answering `runtime`. On
// that PR's run (44482185005) every compared item agrees, but the runtime lane runs the strategy's broker and the
// captures hold no Strategy Tester report, so both grade INCONCLUSIVE (as seven committed strategy captures already
// do), not DIVERGE: no stop (docs/pine/evidence/2026-11-19-a2-named-builtin-args/EVIDENCE.md).
// ⭐ PARITY UNIT LF step 3 (feat/parity-lf3-admit-linefill-e84, engine 84): the reach run is RE-DERIVED (input,
// CAPADMIT_MODE=admission, report) after admitting obj:linefill. 25 rows join, none moves: the 16 captures of the
// scripts whose last unadmitted capability was obj:linefill (trend-targets x6 and FVG Finder x2 on the runtime lane;
// liquidity-pools, price-action-as-in-book, k-clustering and vdubus-pattern-gen-v2 x2 each on the host lane) and 9
// captures new since the report was last derived (vw-fcmp-arrays x2, macd-shortlong-strategy-is and
// supertrend-strategy-is on the runtime lane; vw-w4-max-bars-back-m1..m4 host, m5 runtime). Stops: vw-deadband only
// (named); MATCH -> DIVERGE: none (docs/pine/evidence/2026-11-18-admit-obj-linefill/EVIDENCE.md section 7).
// ⭐ U-BUILTIN (#2175, feat/pine-builtins-unit) re-pinned 3 rows, lane `null` -> drawn, and re-derived the population
// block from the rows (`capability_admission.py::populations_of`). The rows' `runtimeOn` / `production` stay the
// committed snapshots' (the train regrades those). screener-mean-reversion-channel RDDT and SPY 2026-11-14 -> `runtime`:
// v4 `asin` (B3) now builds it on the runtime lane, and #2175's pine heavy run (44737767098) grades both runtime-on
// MATCH ("all 1 items agree"), so neither is a REACH stop. vw-bt-toradians-spy-1d-2026-11-16 -> `host`:
// `math.toradians` (B2) builds the probe on the host lane. That run grades it DIVERGE on D3 only (`x * (math.pi /
// 180)` written by hand, 1 ulp from TradingView on 8,457 bars; D1, D2 and E1-E3 MATCH). It is a host-drawn DIVERGE,
// listed and not a stop, and that arithmetic is served the same way with or without this change
// (docs/pine/capture-queue-2026-11-19-builtins.md).

// ⭐ A1 (feat/a1-series-param-offsets, engine 91) re-pinned 1 row, lane `null` -> `runtime`:
// vw-udt-fn-global-history-rddt-1d-2026-11-16. Its one wall (G04, `f4(int n) => g[n]` with `bar_index % 3`, a per-bar
// offset through a parameter) is read per bar now, and every plot, G04 included, equals TradingView's value on every bar
// (`runtime/__tests__/functionGlobalHistory.test.js`); its runtime-on row re-grades MATCH.
// ⭐ e98 E3 (feat/e98-plot-offset-setting) re-pinned 4 rows, lane `host` -> `runtime`, populations re-derived:
// opening-range-initial-balance-opening-price RDDT x2 and SPY x2. Its seven `plotshape(…, offset = OR_pos)` label
// positions are draw-time settings now, which the runtime lane draws (it withheld every rightward offset), so the
// host document's cost route (over the per-bar step budget: 4,250 steps a bar) no longer finds a different picture on
// the run and takes it ("cost-route:surface" was the only thing holding it on the host lane). Both lanes graded it
// INCONCLUSIVE before; the runtime-on grade on that PR's run is in its results comment.

// ⭐ RULING-0927 r3 (#4609, feat/ruling-0927-time-defaults) re-pinned 1 row, lane `null` -> `runtime`:
// machine-learning-knn-based-strategy-rddt-1d-2026-11-14. Its two `input.time` defaults are `timestamp('01 Jan 2000
// 00:00:00 GMT+10')` spellings, refused until r3 served the witnessed `GMT±h` form (`runtimeInputs.js::timeInputDefaultOf`);
// with them read, the door builds it on the runtime lane. Its grades are unchanged (INCONCLUSIVE on both lanes).

// ⭐ syminfo-type (ENGINE NUMBER PENDING, feat/time-session-iana-zone) re-pinned 44 rows, lane `null` -> `host`: every
// `rs-syminfo-industry-*` capture (Q-RS4's probe prints `TYPE=<syminfo.type>`), refused `pine:builtin` on the unserved
// roster before; `syminfo.type` is a symbol-scoped name now, settled by witnessed instrument class. Populations
// re-derived (`capability_admission.populations_of`).
// ⭐ RULING-ISNEW-CLOSED (#4873, 2026-12-11) re-pinned 2 rows, lane `null` -> `host`: both
// `liquidity-engulfing-displacement-msf-*` captures, refused `pine:builtin` (`barstate.isnew`) before; the name is a
// clock column now and their paints agree on every bar (`vendorHarness.b1Paints.test.js`). Populations re-derived
// (`capability_admission.populations_of`).
// ⭐ W3N-D1d (#4949, 2026-12-12) re-pinned 1 row, lane `null` -> `runtime`: `vw-rt5-arm-draw-block-history-rddt-1d-2026-10-03`,
// refused for its block local's `bx[1]` before; it is served as the value one RUN of the block back and all 4 of the
// capture's items agree (`vendorHarness.coverageAudit.test.js`). Populations re-derived (`capability_admission.populations_of`).
// ⭐ CALL-RUN (engine 120, pine/call-run-comma-line) re-pinned 1 capture row (and its `admittedGraded` row), lane `null` ->
// `runtime`: nonlinear-regression-zero-lag-moving-average-loxx-rddt-1d-2026-11-14. Its plots sit on comma lines of whole
// calls, which the host walk read by their first word, so the two lanes disagreed on what the script draws and the run
// was declined (`runtime:output-map`). Read as its statements, the door builds it on the runtime lane, and the vendor
// harness run on that branch grades it runtime-on MATCH (all 5 items, 666 bars). And 1 `admittedUngraded` row, lane
// `null` (`pine:statement`) -> `host`: committed:atr-trailing-stoploss-strategy__oayb1wVXkZ, whose `x = f(…), g(…)` line
// is two statements. Populations re-derived (`capability_admission.populations_of`).
// ⭐ OUTPUT DRAW ARGUMENTS (engine 122, then engine 125): opening-range-initial-balance-opening-price (RDDT and SPY, two
// dates each) is on lane `runtime`. Seven of its markers are written with `show_last = 1`. At engine 122 the per-bar lane
// withheld those rows by name, its document no longer drew what the host one drew, and the cost route kept the host
// answer (`costRoute.js::sameDrawnSurface`): the 4 rows were re-pinned `runtime` -> `host`. At engine 125 both lanes
// carry the window (`plots[].showLast`, `builder/memberPane/outputDrawArgs.js` withholds only a window it cannot read),
// the two documents draw the same rows again, and the 4 rows are back on `runtime`. Each marker is drawn on the last
// bar only, as TradingView draws it.
// ⭐ CONSTANT-ONLY (engine 122, pine/constant-only-asks-runtime) re-pinned 12 capture rows, lane `null` ->
// `runtime`: syminfo-mincontract (AAPL, RDDT, SPY), syminfo-roster (AAPL, BITSTAMP:BTCUSD, BRK.B, F, SPY), vw-cs1-palette
// v1 and v2 (RDDT), vw-input-time-forms ms and str (SPY). Every plot of these probes is one number on every bar, so the
// host lane offered no row and the door said "declares nothing a chart can draw" without asking the per-bar lane, which
// draws a constant (`paneGate.js::runtimeConstantOf`). Graded runtime-on with the vendor harness on that branch: 5 MATCH
// (syminfo-mincontract RDDT, both palettes, both time forms: every plot, every bar), 7 INCONCLUSIVE (the run starts
// after those captures' first bar, `runtime:history-start`, so nothing is compared), 0 DIVERGE: no REACH stop. The
// rows' `runtimeOn` / `production` stay the committed snapshots' (the train regrades those). And 2 `admittedUngraded`
// rows: builtin:chop-zone__Chop1Zone, lane `null` -> `runtime`; committed:camarilla-screener__UsBJPF3MkA stays `null`
// and now records the lane's decline (`runtime:request`). Populations re-derived (`capability_admission.populations_of`).
// ⭐ RUN FILLS (engine 129, pine/biggest-causes-129) re-pinned 5 capture rows and their 3 `admittedGraded` rows, lane `host`
// -> `runtime`: atr-trailing-stop-by-ceyhun (RDDT, SPY), keltner-center-of-gravity-channel (RDDT, SPY) and
// support-and-resistance-5f95e90f (RDDT). The cost route kept each on the host lane because the run drew none of its bands;
// it draws them now (`runFills.js`), so the two pictures are the same and the script moves. Graded on the runtime lane with
// the vendor harness on that branch: 5 of 5 MATCH, the values of the bands' hidden edges included (`bandEdges`). The
// `runtimeOn` / `production` fields stay the committed snapshots' (the train regrades those). Populations re-derived
// (`capability_admission.populations_of`).
describe('WS-I Part 2 — the reach run records the lanes the door itself answers', () => {
  // ⭐⭐ THE MEMBER'S DOOR, EXACTLY (GATE-BLIND follow-up (a), 2026-11-19): the allowlist EMPTY, capability admission
  // ON (each script's verdict latched admitted below) and the host lane's KNOWN-DIVERGENCE LIST APPLIED, as the
  // committed reach run is now derived (`capabilityAdmission.measure.test.js` under asMember). With the list applied,
  // 25 rows that read `host` take the runtime lane and 3 are refused by name (`pine:known-divergence`); the runtime-on
  // record grades those on the lane the member gets (`vendorHarness.corpus.test.js`, `memberDoorsAtCollection`).
  // ⚰️ Until 2026-11-19 it narrowed these doors in a beforeAll, so every case ran under the test grant (every script
  // graded, the list ignored): the admission verdicts it latched were never consulted, and 31 rows answered `host`.
  asMember({ allow: true, hkd: true, admission: true })

  it('records captures, some drawn by the run (a rail over nothing passes)', () => {
    expect(report.captures.length).toBeGreaterThanOrEqual(100)
    expect(report.captures.filter((c) => c.lane === 'runtime').length).toBeGreaterThanOrEqual(10)
  })

  for (const { capture: id, lane } of report.captures) {
    itNeedsHeldAndStore(id, `${id}: ${lane}`, () => {
      const source = sourceOfCapture(id)
      latchRuntimeAdmission(runtimeSourceHash(source), { admitted: true })
      const d = memberPaneDefinition({ source, id: 'u_capreach', name: 'reach lane' })
      expect(d.ok ? (d.lane || 'host') : null).toBe(lane)
    })
  }
})
