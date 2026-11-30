// app/src/components/chart/proof/walkForward.test.js
//
// G9: optimise without fooling yourself, on hand-built fixtures whose answers are known by hand.
//
//   THE BARS     a 10-bar zigzag, close by phase = 100 101 102 103 104 105 104 103 102 101, 800 bars in 4 periods of
//                200 (each period's bars inside one calendar year, 2023 to 2026). 5 bars on, phases 0 1 2 8 9 rose and
//                3 4 5 6 7 fell. So a signal at phase 0 always rose, one at phase 3 never did.
//   THE BASE     every bar of a period that has 5 bars after it inside the period: 195 bars, 98 of them rose.
//   A COLUMN     one signal per 10-bar cycle (20 per period); in a period with rate r the first 20r cycles fire at
//                phase 0 and the rest at phase 3, so its hit rate there is exactly r.
import { describe, it, expect } from 'vitest'
import { newAuthoringState, applyTurn, openAuthoringState } from '../builder/authoring/authoringState'
import { PATCH_CONTRACT } from '../builder/authoring/patchValidate'
import { settingsOf } from '../builder/authoring/derivedSettings'
import { settingsTurn } from '../builder/authoring/authoringSession'
import { computeHeadless } from '../engine/headlessCompute'
import { proofOf } from '../engine/proofBadges'
import {
  parseGridValues, gridOf, foldsOf, foldStats, walkForward, runSearch, ordinal, periodLabel, branchCombos,
  MAX_COMBOS, VERDICT, SEARCH, FOLD_STATUS,
} from './walkForward'
import { firedSeries } from '../builder/inspect/expectations.js'
import { signalOnsets } from './backtestBaseRate'

const PHASE = [100, 101, 102, 103, 104, 105, 104, 103, 102, 101]
const PER = 200
const bars = Array.from({ length: PER * 4 }, (_, i) => {
  const f = Math.floor(i / PER)
  const c = PHASE[i % 10]
  return { t: Date.UTC(2023 + f, 0, 1) / 1000 + (i % PER) * 86400 * 1.8, o: c, h: c, l: c, c, v: 100 }
})
const BASE = 98 / 195
const H = 5

/** A column with hit rate `rates[f]` in period f. */
function column(rates) {
  const v = new Array(bars.length).fill(0)
  for (let f = 0; f < rates.length; f++) {
    for (let c = 0; c < PER / 10; c++) {
      const phase = c < Math.round(rates[f] * (PER / 10)) ? 0 : 3
      v[f * PER + c * 10 + phase] = 1
    }
  }
  return v
}
const col = (id, rates) => ({ id, label: id, values: column(rates) })
const wf = (columns) => walkForward({ bars, columns, folds: 4, horizon: H, minSignals: 10 })

describe('G9 the member’s values and the grid', () => {
  it('reads a list or a range, each value once', () => {
    expect(parseGridValues('10, 20, 30, 20')).toEqual({ values: [10, 20, 30], refusal: null })
    expect(parseGridValues('10 to 50 step 10').values).toEqual([10, 20, 30, 40, 50])
    expect(parseGridValues('1.5 to 2.5 by 0.5').values).toEqual([1.5, 2, 2.5])
    expect(parseGridValues('none').refusal).toMatch(/for example/)
    expect(parseGridValues('1 to 100 step 1').refusal).toBe(`That range names 100 values; up to ${MAX_COMBOS} at once.`)
  })
  it('the value it has now is always tried, first; past the cap is refused by name', () => {
    const a = { id: 'a', role: 'length', value: 14 }
    const b = { id: 'b', role: 'level', value: 70 }
    expect(gridOf([{ setting: a, values: [10, 14, 20] }]).combos.map((c) => c.values)).toEqual([[14], [10], [20]])
    const two = gridOf([{ setting: a, values: [10] }, { setting: b, values: [60, 80] }])
    expect(two.combos.map((c) => c.values)).toEqual([[14, 70], [14, 60], [14, 80], [10, 70], [10, 60], [10, 80]])
    const big = gridOf([{ setting: a, values: [1, 2, 3, 4, 5, 6] }, { setting: b, values: [1, 2, 3, 4, 5, 6] }])
    expect(big.refusal).toBe(`That is 49 combinations; up to ${MAX_COMBOS} at once. Name fewer values.`)
    expect(gridOf([{ setting: a, values: [14] }]).refusal).toMatch(/other than the one it has now/)
    expect(gridOf([{ setting: a, values: [1] }, { setting: a, values: [2] }]).refusal).toBe('Pick two different settings.')
  })
})

describe('G9 periods', () => {
  it('k sequential periods covering every bar once, labelled by their years', () => {
    const f = foldsOf(bars, 4)
    expect(f.map((x) => [x.from, x.to, x.label])).toEqual([[0, 200, '2023'], [200, 400, '2024'], [400, 600, '2025'], [600, 800, '2026']])
    expect(periodLabel(bars, 100, 300)).toBe('Jun 2023 to Jun 2024')
    expect(ordinal(1) + ordinal(2) + ordinal(3) + ordinal(11) + ordinal(14) + ordinal(22)).toBe('1st2nd3rd11th14th22nd')
  })
  it('a period hit rate is the known rate, beside the known base rate', () => {
    const r = wf([col('A', [0.6, 0.6, 0.6, 0.6])])
    for (const cell of r.combos[0].perFold) {
      expect(cell.status).toBe(FOLD_STATUS.OK)
      expect(cell.count).toBe(20)
      expect(cell.signal.hitRate).toBeCloseTo(0.6, 9)
      expect(cell.base.hitRate).toBeCloseTo(BASE, 9)
      expect(cell.base.count).toBe(195)
    }
  })
})

describe('G9 no look-ahead across periods', () => {
  it('a signal whose outcome needs a bar of the next period is not counted in its own', () => {
    const v = column([1, 1, 1, 1])
    v[197] = 1                                  // phase 7: 5 bars on is bar 202, in 2024
    const fired = firedSeries(v)
    const cell = foldStats(bars, fired, signalOnsets(fired), foldsOf(bars, 4)[0], { horizon: H, minSignals: 10 })
    expect(cell.count).toBe(20)
    expect(cell.signal.hitRate).toBe(1)
  })
  it('changing every bar after a period changes nothing about the pick made on it', () => {
    const cols = [col('A', [1, 0.2, 0.2, 0.2]), col('B', [0.6, 0.6, 0.6, 0.6])]
    const before = wf(cols)
    const later = bars.map((b, i) => (i >= PER ? { ...b, c: b.c * (1 + ((i * 7) % 5) / 10), l: 1 } : b))
    const after = walkForward({ bars: later, columns: cols, folds: 4, horizon: H, minSignals: 10 })
    expect(after.steps[0].winner.id).toBe(before.steps[0].winner.id)
    expect(after.steps[0].inCell).toEqual(before.steps[0].inCell)
    expect(after.combos.map((c) => c.perFold[0])).toEqual(before.combos.map((c) => c.perFold[0]))
  })
})

describe('G9 the overfit warning is derived from the numbers', () => {
  it('a setting that wins only on the first period: "best on 2023 only", and its out-of-sample rank', () => {
    const r = wf([
      col('length 5', [1, 0.2, 0.2, 0.2]),
      col('length 10', [0.6, 0.6, 0.6, 0.6]),
      col('length 20', [0.5, 0.5, 0.5, 0.5]),
      col('length 30', [0.4, 0.4, 0.4, 0.4]),
      col('length 40', [0.3, 0.3, 0.3, 0.3]),
    ])
    expect(r.steps[0]).toMatchObject({ status: 'scored', rank: 5, of: 5, held: false })
    expect(r.steps[0].winner.id).toBe('length 5')
    expect(r.steps[1].winner.id).toBe('length 10')
    expect(r.verdict.kind).toBe(VERDICT.OVERFIT)
    expect(r.verdict.sentence).toBe('length 5 is best on 2023 only. The best in-sample setting, length 5 (picked on 2023), ranks 5th of 5 out of sample (2024).')
    expect(r.verdict.heldId).toBeNull()
  })

  it('the best in-sample setting of 20 ranks 14th of 20 out of sample', () => {
    const cols = [col('W', [1, 0.3, 0.3, 0.3])]
    for (let j = 0; j < 19; j++) {
      const rate = j < 13 ? 0.35 + j * 0.05 : (j - 13) * 0.05
      cols.push(col(`c${j}`, [rate, rate, rate, rate]))
    }
    const r = wf(cols)
    expect(r.steps[0]).toMatchObject({ rank: 14, of: 20 })
    expect(r.verdict.sentence).toMatch(/The best in-sample setting, W \(picked on 2023\), ranks 14th of 20 out of sample \(2024\)\./)
  })

  it('a pick above its base rate but in the bottom half out of sample is still a warning', () => {
    const r = wf([col('A', [1, 0.6, 0.6, 0.6]), col('B', [0.7, 0.7, 0.7, 0.7]), col('C', [0.8, 0.8, 0.8, 0.8]), col('D', [0.9, 0.9, 0.9, 0.9])])
    expect(r.steps[0].outCell.edge).toBeGreaterThan(0)
    expect(r.steps[0]).toMatchObject({ rank: 4, of: 4, held: false })
    expect(r.verdict.kind).toBe(VERDICT.OVERFIT)
    expect(r.verdict.sentence).toBe('A is best on 2023 only. The best in-sample setting, A (picked on 2023), ranks 4th of 4 out of sample (2024).')
  })

  it('a pick in the top half that does no better than the base rate is still a warning, said so', () => {
    const r = wf([col('A', [0.9, 0.45, 0.9, 0.9]), col('B', [0.3, 0.3, 0.3, 0.3])])
    expect(r.steps[0]).toMatchObject({ rank: 1, of: 2, held: false })
    expect(r.verdict.kind).toBe(VERDICT.OVERFIT)
    expect(r.verdict.sentence).toMatch(/ranks 1st of 2 out of sample \(2024\) but does no better than its base rate there/)
  })

  it('a truly stable setting held up, and no warning is raised', () => {
    const r = wf([col('A', [0.8, 0.8, 0.8, 0.8]), col('B', [0.6, 0.6, 0.6, 0.6]), col('C', [0.4, 0.4, 0.4, 0.4])])
    expect(r.steps.every((s) => s.held)).toBe(true)
    expect(r.verdict.kind).toBe(VERDICT.HELD)
    expect(r.verdict.heldId).toBe('A')
    expect(r.verdict.sentence).toBe('A held up out of sample: picked on each period, it ranked 1st of 3, 1st of 3, 1st of 3 on the next, above its base rate each time.')
    expect(r.verdict.sentence).not.toMatch(/in-sample|only|luck/)
  })

  it('picks that hold but keep changing prove no single setting', () => {
    const r = wf([col('A', [0.9, 0.8, 0.7, 0.7]), col('B', [0.7, 0.9, 0.8, 0.8]), col('C', [0.2, 0.2, 0.2, 0.2])])
    expect(r.verdict.kind).toBe(VERDICT.SHIFTING)
    expect(r.verdict.heldId).toBeNull()
    expect(r.verdict.sentence).toMatch(/the leading setting changed \(A, then B\)/)
  })
})

describe('G9 too few signals reads "too few" for that period, never a number', () => {
  it('a period with 5 signals has no rate and no rank there', () => {
    const v = column([0.8, 0.8, 0.8, 0.8])
    for (let i = PER; i < PER + 150; i++) v[i] = 0       // 2024 keeps its last 5 signals only
    const r = wf([{ id: 'A', label: 'A', values: v }, col('B', [0.5, 0.5, 0.9, 0.9])])
    const cell = r.combos[0].perFold[1]
    expect(cell).toEqual({ status: FOLD_STATUS.TOO_FEW, count: 5, reason: 'too few (5 of 10)' })
    expect(r.combos[0].ranks[1]).toBeNull()
    expect(r.combos[1].ranks[1]).toBe(1)
    expect(r.steps[0]).toMatchObject({ status: 'unscored' })
    expect(r.verdict.lines[0]).toMatch(/On 2024 it has too few \(5 of 10\) signals, so it could not be scored\./)
    expect(r.verdict.kind).toBe(VERDICT.UNPROVEN)
  })
  it('no period with enough signals: nothing can be called better', () => {
    const r = walkForward({ bars, columns: [col('A', [0.5, 0.5, 0.5, 0.5])], folds: 4, horizon: H, minSignals: 30 })
    expect(r.verdict.kind).toBe(VERDICT.TOO_FEW)
    expect(r.combos[0].perFold.every((c) => c.status === FOLD_STATUS.TOO_FEW && !('signal' in c))).toBe(true)
  })
})

// ─── the search through the G8 door and the ONE output path ──────────────────────────────────────────────────────────

const close = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
const sma = (n) => ({ type: 'call', name: 'sma', args: [close, num(n)] })
function made(tree, name) {
  const out = applyTurn(newAuthoringState(), {
    contract: PATCH_CONTRACT, baseRevision: 0, disposition: 'change', assumptions: [],
    ops: [{ op: 'create', name, placement: 'price', outputs: [{ key: 'value', tree, label: name }] }],
  }, { gateCtx: { tf: 'D' } })
  if (out.result.status !== 'applied') throw new Error(JSON.stringify(out.result.errors))
  return { ...out.state.working, id: 'u_0123456789ab', version: 2 }
}
const ABOVE = made({ type: 'op', name: '>', args: [close, sma(3)] }, 'Above SMA 3')
const CROSS = made({ type: 'op', name: '>', args: [sma(3), sma(8)] }, 'Fast over slow')
const ctx = { tf: 'D' }
const noTick = () => Promise.resolve()

describe('G9 runSearch', () => {
  it('every combination is a G8 variant computed by the one output path; a value it cannot take says why', async () => {
    const state = openAuthoringState(ABOVE)
    const [len] = settingsOf(ABOVE)
    const out = await runSearch({ state, picks: [{ setting: len, values: [5, 2.5, 8] }], bars, compute: computeHeadless, proofOf, ctx, tick: noTick, horizon: H })
    expect(out.status).toBe(SEARCH.DONE)
    expect(out.rows.map((r) => [r.label, r.status])).toEqual([['length 3 (now)', 'now'], ['length 5', 'ready'], ['length 2.5', 'refused'], ['length 8', 'ready']])
    expect(out.rows[2].reason).toBe('This is a count of bars: a whole number of at least 1.')
    expect(out.result.combos.map((c) => c.label)).toEqual(['length 3 (now)', 'length 5', 'length 8'])
    expect(out.rows[1].def.compute.ast).toEqual({ type: 'op', name: '>', args: [close, sma(5)] })
    expect(out.trust).toBe('trusted')
  })

  it('two settings move together as ONE step of the draft', () => {
    const state = openAuthoringState(CROSS)
    const [fast, slow] = settingsOf(CROSS)
    const out = settingsTurn(state, [{ setting: fast, value: 5 }, { setting: slow, value: 20 }], { gateCtx: ctx })
    expect(out.ok).toBe(true)
    expect(out.state.revision).toBe(state.revision + 1)
    expect(out.state.history.length).toBe(state.history.length + 1)
    expect(out.state.working.compute.ast).toEqual({ type: 'op', name: '>', args: [sma(5), sma(20)] })
    const rows = branchCombos(state, [fast, slow], gridOf([{ setting: fast, values: [5] }, { setting: slow, values: [20] }]).combos)
    expect(rows.map((r) => [r.label, r.status])).toEqual([
      ['length 3, length 8 (now)', 'now'], ['length 3, length 20', 'ready'], ['length 5, length 8', 'ready'], ['length 5, length 20', 'ready'],
    ])
    expect(rows[3].changes.map((c) => c.value)).toEqual([5, 20])
  })

  it('computes nothing for a repainting indicator: withheld with the proof’s own reason', async () => {
    const state = openAuthoringState(ABOVE)
    const [len] = settingsOf(ABOVE)
    let calls = 0
    const out = await runSearch({
      state, picks: [{ setting: len, values: [5] }], bars, ctx, tick: noTick,
      compute: (...a) => { calls += 1; return computeHeadless(...a) },
      proofOf: () => ({ repaint: { mode: 'repaints', why: 'it reads the forming bar' }, pointInTime: {} }),
    })
    expect(out.status).toBe(SEARCH.WITHHELD)
    expect(out.why).toMatch(/^Withheld: this indicator repaints/)
    expect(calls).toBe(0)
  })

  it('a moving average is not a signal: refused by name', async () => {
    const SMA = made(sma(3), 'SMA 3')
    const out = await runSearch({ state: openAuthoringState(SMA), picks: [{ setting: settingsOf(SMA)[0], values: [5] }], bars, compute: computeHeadless, proofOf, ctx, tick: noTick })
    expect(out).toEqual({ status: SEARCH.REFUSED, reason: 'This indicator has no signal to test (a yes/no output, markers, or your marked bars).' })
  })

  it('too short a history is refused, not searched', async () => {
    const out = await runSearch({ state: openAuthoringState(ABOVE), picks: [{ setting: settingsOf(ABOVE)[0], values: [5] }], bars: bars.slice(0, 50), compute: computeHeadless, proofOf, ctx, tick: noTick })
    expect(out.status).toBe(SEARCH.REFUSED)
    expect(out.reason).toBe('This chart holds 50 bars; 4 periods of at least 20 bars each are needed.')
  })

  it('cancelled mid-way: stops before the next combination, no result', async () => {
    const state = openAuthoringState(ABOVE)
    let calls = 0
    let stop = false
    const out = await runSearch({
      state, picks: [{ setting: settingsOf(ABOVE)[0], values: [4, 5, 6, 7] }], bars, proofOf, ctx, tick: noTick,
      compute: (...a) => { calls += 1; if (calls === 2) stop = true; return computeHeadless(...a) },
      isCancelled: () => stop,
    })
    expect(out).toEqual({ status: SEARCH.CANCELLED })
    expect(calls).toBe(2)
  })
})
