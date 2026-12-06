// app/src/components/chart/engine/__tests__/vendorHarness/strategyExitsX1X2.test.js
//
// ─── COVERAGE C (audit item 6, 2026-12-06): THE TRAILING STOP AND THE PARTIAL EXITS, PINNED ─────────────
//
// W9-X1 (`strategy.exit` trail_points / trail_offset) and W9-X2 (two `strategy.exit` commands with
// qty_percent on one trade) were captured with TradingView's Strategy Tester report on 2026-11-15 and
// refused by name until today (Q-S1l, Q-S1d). Four readings, each WITNESSED by its capture, now serve
// them (`runtime/brokerRules.js`: B-ROUND-TRAIL, B-TRAIL-PLACED, B-EXIT-GAP-ORDER, B-EXIT-QTY-BASE).
// This rail grades both captures at today's engine with the COMMITTED pins (not the harness's
// all-rules set): every trade, fill and value series must equal TradingView's.
//
// Mutants that turn it red (run by hand, 2026-12-06):
//   * the trailing stop's off-grid level rounded to the NEAREST tick (47.639 -> 47.64): X1 DIVERGE;
//   * B-TRAIL-PLACED removed (a stop waits for the path to reach its activation again): X1 DIVERGE;
//   * qty_percent of what is left, not of the entry size: X2 DIVERGE (46 trades against 40);
// NOT railed: the ORDER of two take-profits filled on one open (B-EXIT-GAP-ORDER). Both fill the same units at the
// same price on the same tick, and the grade does not tell the two trade rows apart by their order: the call-order
// mutant stays green. The order served is the one TradingView's own report lists (P2, then P1).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HARNESS_DIR } from './harness'
import { gradeStrategyCapture, runOurBroker } from './strategyHarness.js'
import RESOLVED from '../../runtime/brokerPins.resolved.json'

const load = (id) => JSON.parse(fs.readFileSync(path.join(HARNESS_DIR, `${id}.json`), 'utf8'))
const PINS = new Set(Object.keys(RESOLVED.rules))
const committedRun = (cap) => runOurBroker(cap, { pins: PINS })

describe('coverage C: W9-X1 / W9-X2 against TradingView, at the committed pins', () => {
  it.each([
    ['w9-x1-trail-rddt-1d-2026-11-15', ['B-TRAIL', 'B-ROUND-TRAIL', 'B-TRAIL-PLACED']],
    ['w9-x2-partial-rddt-1d-2026-11-15', ['B-EXIT-QTY', 'B-EXIT-GAP-ORDER', 'B-EXIT-QTY-BASE']],
  ])('%s MATCHes every trade, fill and value', (id, rules) => {
    for (const r of rules) expect(PINS.has(r), `${r} is pinned`).toBe(true)
    const g = gradeStrategyCapture(load(id), { run: committedRun })
    expect(g.verdict, g.reason).toBe('MATCH')
    expect(g.graded.fills).toBe(true)
    expect(g.graded.values).toBeGreaterThan(0)
    for (const r of rules) expect(g.rulesExercised).toContain(r)
  })
})
