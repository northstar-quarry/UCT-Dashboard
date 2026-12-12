// app/src/components/chart/engine/__tests__/vendorHarness/strategyOffGrid.test.js
//
// ─── ORDINARY STRATEGIES ON A STOCK WHOSE OLDER PRICES FALL BETWEEN TICKS ────────
//
// docs/pine/evidence/2026-12-12-ordinary-strategies-aapl/EVIDENCE.md. Each rule the 2026-12-12 captures settled is held by the
// capture that shows it: our broker run on the capture's script and bars must equal TradingView's every trade, fill and value.
// `strategyGrading.test.js` re-grades every committed capture; this file names which rule each one is for, so a rule that
// breaks says so, and checks the one thing a MATCH cannot: that the rule was really asked.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { REPO, HARNESS_DIR } from './harness'
import { gradeStrategyCapture } from './strategyHarness.js'
import { valuesAgree } from '../../../../../../../tools/vendor_harness/compare.mjs'

const SLOT_MAP = JSON.parse(fs.readFileSync(path.join(REPO, 'tools/vendor_harness/strategy_report_slots.json'), 'utf8'))
const load = (id) => JSON.parse(fs.readFileSync(path.join(HARNESS_DIR, `${id}.json`), 'utf8'))

const CASES = [
  ['a breakout stop entry: sized and filled at its level, waiting when the open falls back', 's2-breakout-stop-aapl-1d-2026-12-12', 267,
    ['B-QTY-LEVEL', 'B-ROUND-ENTRY', 'B-IMMEDIATE-MISS', 'B-MODIFY', 'B-TICK-PRICES', 'B-ROUND-MARK', 'B-ROUND-QTY']],
  ['a stop and a target placed with the entry, long and short', 's2-exit-with-entry-aapl-1d-2026-12-12', 247,
    ['B-PAST-AT-ENTRY', 'B-ROUND-LONG', 'B-ROUND-LEVEL', 'B-QTY-OPEN', 'B-LEVEL-TICK']],
  ['slippage with a percent size and a stop', 's2-slippage-aapl-1d-2026-12-12', 85, ['B-QTY-SLIP', 'B-SLIP-PRICE']],
  ['orders filled on the close', 's2-on-close-aapl-1d-2026-12-12', 123, ['B-POC', 'B-TICK-PRICES']],
  ['adding to a position', 's2-pyramid-aapl-1d-2026-12-12', 533, ['B-QTY-OPEN', 'B-PYR']],
  ['a percent size that leaves room for a percent commission', 's1q-q-s1a-pyr-pct-comm-rddt-1d-2026-12-10', 42, ['B-QTY-COMM']],
  ['a reversal at half of the equity', 's1q-q-s1a-reverse-pct50-rddt-1d-2026-12-10', 41, ['B-QTY-OPEN', 'B-REVERSE']],
  ['a close and an opposite entry at one open', 's1q-q-s1d-close-and-enter-rddt-1d-2026-12-10', 41, ['B-CLOSE-ENTER']],
  ['a limit beyond the market, and a take-profit at an off-grid open', 's1q-b-immediate-rddt-1d-2026-12-10', 21,
    ['B-IMMEDIATE', 'B-IMMEDIATE-MISS', 'B-ROUND-LIMIT']],
  ['a stop slips and a limit does not', 'opt-slippage-price-orders-rddt-1d-2026-12-10', 19, ['B-SLIP-PRICE', 'B-SLIPPAGE']],
]

describe('every trade, fill and value as TradingView', () => {
  it.each(CASES)('%s', (_, id, trades, rules) => {
    const g = gradeStrategyCapture(load(id), { slotMap: SLOT_MAP })
    expect(g.reason).toMatch(/^every trade, fill and stated report slot equal/)
    expect(g.verdict).toBe('MATCH')
    expect(g.referenceTrades).toBe(trades)
    expect(rules.filter((r) => !g.rulesExercised.includes(r)), 'a rule this capture is here for was never asked').toEqual([])
  })
})

describe('the grade still sees a difference', () => {
  const id = 's1q-q-s1d-close-and-enter-rddt-1d-2026-12-10'
  const nudged = (by) => {
    const c = load(id)
    const k = 1 + c.study.plots.findIndex((p) => /_equity/i.test(p.title))
    const row = c.plotValues.rows[300]
    row[k] += by
    return gradeStrategyCapture(c, { slotMap: SLOT_MAP })
  }
  it('a hundredth of a cent on one bar\'s equity is a difference; a float\'s leftover is not', () => {
    // the equity is near 100,000 here: past the relative 1e-9 is 1e-4
    expect(nudged(0.001).verdict).toBe('DIVERGE')
    expect(nudged(1e-9).verdict).toBe('MATCH')
    expect(valuesAgree(0, -1.5736578706793125e-12, { rel: 1e-9, abs: 1e-8 })).toBe(true)
    expect(valuesAgree(0, 1e-7, { rel: 1e-9, abs: 1e-8 })).toBe(false)
  })
})
