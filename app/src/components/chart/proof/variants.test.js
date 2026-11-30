// app/src/components/chart/proof/variants.test.js
//
// G8 + H12: variants side by side, on hand-built fixtures with known answers.
//
//   THE INDICATOR  "SMA 3" built through the ordinary authoring door (a `create` patch through `applyTurn`), so it is
//                  an ordinary member definition with formula text; its one setting is the length 3.
//   THE BARS       close = 1, 2, ... 10 (one bar a day). An SMA n of 1..10 is known by hand: n-1 bars with no value (NaN),
//                  then the mean of the n closes before and at the bar: SMA 3 = 2, 3, ... 9; SMA 5 = 3, 4, ... 8.
//   THE SIGNAL     "close > SMA n" on a zigzag (close = 100 + i % 10, 200 bars): its rates are G7's own.
//   REFUSALS       2.5 (not a whole number of bars), 100000 (past the lookback budget), 50 on 10 bars (no value on any
//                  bar), a computer that throws, a computer that refuses: each says why, by name, never a number.
import { describe, it, expect } from 'vitest'
import { newAuthoringState, applyTurn, openAuthoringState } from '../builder/authoring/authoringState'
import { PATCH_CONTRACT } from '../builder/authoring/patchValidate'
import { settingsOf } from '../builder/authoring/derivedSettings'
import { computeHeadless } from '../engine/headlessCompute'
import { proofOf } from '../engine/proofBadges'
import {
  parseTryValues, tryAskOf, branchVariants, measureVariants, variantChart, keepCheck, keptLine,
  VARIANT, MAX_VARIANTS, VARIANT_COLOURS, variantLabel,
} from './variants'

const close = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
const call = (name, ...args) => ({ type: 'call', name, args })

/** An ordinary member definition, made through the authoring door. */
function made(tree, name) {
  const out = applyTurn(newAuthoringState(), {
    contract: PATCH_CONTRACT, baseRevision: 0, disposition: 'change', assumptions: [],
    ops: [{ op: 'create', name, placement: 'price', outputs: [{ key: 'value', tree, label: name }] }],
  }, { gateCtx: { tf: 'D' } })
  if (out.result.status !== 'applied') throw new Error(JSON.stringify(out.result.errors))
  return { ...out.state.working, id: 'u_0123456789ab', version: 2 }
}
const SMA3 = made(call('sma', close, num(3)), 'SMA 3')
const ABOVE = made({ type: 'op', name: '>', args: [close, call('sma', close, num(3))] }, 'Above SMA 3')
const ramp = Array.from({ length: 10 }, (_, i) => ({ t: 1700000000 + i * 86400, o: i + 1, h: i + 1, l: i + 1, c: i + 1, v: 100 }))
const zigzag = Array.from({ length: 200 }, (_, i) => {
  const c = 100 + (i % 10)
  return { t: 1700000000 + i * 86400, o: c, h: c, l: c, c, v: 100 }
})
const ctx = { tf: 'D' }
const lengthOf = (def) => settingsOf(def)[0]

describe('the member’s words: "try 10, 20 and 50"', () => {
  it('reads every number once, in the order said', () => {
    expect(parseTryValues('try 10, 20 and 50')).toEqual({ values: [10, 20, 50], refusal: null })
    expect(parseTryValues('10 20 20 1.5')).toEqual({ values: [10, 20, 1.5], refusal: null })
    expect(parseTryValues('try -3 and -5').values).toEqual([-3, -5])
  })
  it('no number, or more than the most at once, is refused by name', () => {
    expect(parseTryValues('try some').values).toEqual([])
    expect(parseTryValues('try some').refusal).toMatch(/for example "try 10, 20 and 50"/)
    const many = parseTryValues(Array.from({ length: MAX_VARIANTS + 1 }, (_, i) => i + 1).join(' '))
    expect(many.values).toEqual([])
    expect(many.refusal).toBe(`Up to ${MAX_VARIANTS} values at once; that names ${MAX_VARIANTS + 1}.`)
  })
  it('a message is a "try" only when it starts by asking to try or compare numbers', () => {
    const settings = settingsOf(SMA3)
    expect(tryAskOf('try 10, 20 and 50', settings)).toEqual({ values: [10, 20, 50], settingId: settings[0].id })
    expect(tryAskOf('Compare 5 vs 8', settings).values).toEqual([5, 8])
    expect(tryAskOf('try a 50 EMA instead', settings)).toBeNull()
    expect(tryAskOf('make it 50', settings)).toBeNull()
    expect(tryAskOf('try 10 and 20', [])).toBeNull()
  })
})

describe('G8 a variant is an ordinary definition with one setting changed', () => {
  const state = openAuthoringState(SMA3)
  const setting = lengthOf(SMA3)

  it('the indicator as it is now leads, then one variant per value, each its own colour, labelled by its value', () => {
    const rows = branchVariants(state, setting, [5, 10])
    expect(rows.map((r) => [r.value, r.status, r.colour])).toEqual([
      [3, VARIANT.NOW, VARIANT_COLOURS[0]], [5, VARIANT.READY, VARIANT_COLOURS[1]], [10, VARIANT.READY, VARIANT_COLOURS[2]],
    ])
    expect(rows.map((r) => r.label)).toEqual(['length 3 (now)', 'length 5', 'length 10'])
    expect(variantLabel(setting, 5, false)).toBe('length 5')
  })

  it('the variant differs from the original by that one number, and nothing else', () => {
    const [, five] = branchVariants(state, setting, [5])
    expect(five.def.compute.ast).toEqual(call('sma', close, num(5)))
    expect(five.def.compute.source).toBe('sma(close, 5)')
    expect(five.fromRevision).toBe(state.revision)
    expect(state.working.compute.ast).toEqual(call('sma', close, num(3)))   // the original is untouched
  })

  it('the value it already has is the "now" row, not a second copy of it', () => {
    const rows = branchVariants(state, setting, [3, 5])
    expect(rows.filter((r) => r.value === 3)).toHaveLength(1)
    expect(rows[0].status).toBe(VARIANT.NOW)
  })

  it('a value the setting cannot take says why, by name, and has no definition', () => {
    const rows = branchVariants(state, setting, [2.5, 100000])
    expect(rows[1]).toMatchObject({ value: 2.5, status: VARIANT.REFUSED, def: null, reason: 'This is a count of bars: a whole number of at least 1.' })
    expect(rows[2].status).toBe(VARIANT.REFUSED)
    expect(rows[2].reason).toMatch(/lookback budget/)
    expect(rows[2].def).toBeNull()
  })

  it('an indicator the authoring door cannot edit refuses every variant with the door’s own words', () => {
    const bare = { ...SMA3, compute: { ...SMA3.compute, source: undefined } }
    const rows = branchVariants(openAuthoringState(bare), setting, [5])
    expect(rows[1].status).toBe(VARIANT.REFUSED)
    expect(rows[1].reason).toMatch(/saved without its formula text/)
  })

  it('a setting that no longer matches the indicator is refused, never applied to another number', () => {
    const stale = { ...setting, value: 7 }
    const rows = branchVariants(state, stale, [5])
    expect(rows[1].status).toBe(VARIANT.REFUSED)
    expect(rows[1].reason).toBe('This number has changed since the list was read. Pick the setting again.')
  })
})

describe('G8 every variant is computed through the ONE output path, beside its proofs and backtest', () => {
  const state = openAuthoringState(SMA3)
  const setting = lengthOf(SMA3)

  it('the known values of SMA 3 and SMA 5 on 1..10', () => {
    const rows = measureVariants(branchVariants(state, setting, [5]), { bars: ramp, compute: computeHeadless, ctx, proofOf })
    expect(rows[0].outputs[0].values).toEqual([NaN, NaN, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(rows[1].outputs[0].values).toEqual([NaN, NaN, NaN, NaN, 3, 4, 5, 6, 7, 8])
    expect(rows[1].proof.repaint.mode).toBe('non-repainting')
    expect(rows[1].backtest.columns).toEqual([])                 // a moving average is not a signal
  })

  it('a variant with no value on any bar of this chart says so; it never draws a line of nothing', () => {
    const rows = measureVariants(branchVariants(state, setting, [50]), { bars: ramp, compute: computeHeadless, ctx, proofOf })
    expect(rows[1].status).toBe(VARIANT.EMPTY)
    expect(rows[1].reason).toBe('It has no value on any of the 10 bars this chart holds.')
    expect(rows[1].backtest).toBeNull()
  })

  it('a computer that throws, or refuses, gives the reason by name and no numbers', () => {
    const rows = branchVariants(state, setting, [5])
    const threw = measureVariants(rows, { bars: ramp, compute: () => { throw new Error('the engine stopped') }, ctx, proofOf })
    expect(threw.map((r) => [r.status, r.reason])).toEqual([[VARIANT.REFUSED, 'the engine stopped'], [VARIANT.REFUSED, 'the engine stopped']])
    expect(threw[1].outputs).toBeNull()
    const refused = measureVariants(rows, { bars: ramp, compute: () => ({ outputs: null, refusal: { message: 'not switched on here' } }), ctx, proofOf })
    expect(refused[1]).toMatchObject({ status: VARIANT.REFUSED, reason: 'not switched on here', outputs: null, backtest: null })
  })

  it('a refused variant is not computed at all', () => {
    let calls = 0
    const rows = measureVariants(branchVariants(state, setting, [2.5]), { bars: ramp, compute: (d, b, c) => { calls += 1; return computeHeadless(d, b, c) }, ctx, proofOf })
    expect(calls).toBe(1)
    expect(rows[1].outputs).toBeUndefined()
  })

  it('a signal’s variants each carry G7’s backtest against its base rate', () => {
    const st = openAuthoringState(ABOVE)
    const rows = measureVariants(branchVariants(st, lengthOf(ABOVE), [5]), { bars: zigzag, compute: computeHeadless, ctx, proofOf })
    for (const r of rows) {
      expect(r.status === VARIANT.NOW || r.status === VARIANT.READY).toBe(true)
      expect(r.backtest.trust).toBe('trusted')
      expect(r.backtest.columns).toHaveLength(1)
      const h5 = r.backtest.columns[0].horizons.find((h) => h.h === 5)
      expect(h5.base).toBeTruthy()                          // never a rate without its base rate
    }
    // close > SMA n on a 10-bar zigzag: it turns on at the first rising bar of each cycle (20 onsets either way)
    expect(rows[0].backtest.columns[0].signals).toBe(20)
    expect(rows[1].backtest.columns[0].signals).toBe(20)
  })
})

describe('G8 the chart of the versions together', () => {
  const state = openAuthoringState(SMA3)
  const setting = lengthOf(SMA3)

  it('one line per drawable version, its colour, its label, the known values, on one shared scale', () => {
    const rows = measureVariants(branchVariants(state, setting, [5, 2.5, 50]), { bars: ramp, compute: computeHeadless, ctx, proofOf })
    const ch = variantChart(rows, ramp)
    expect(ch.key).toBe('value')
    expect(ch.lines.map((l) => [l.label, l.colour])).toEqual([['length 3 (now)', VARIANT_COLOURS[0]], ['length 5', VARIANT_COLOURS[1]]])
    expect(ch.lines[1].points).toEqual([[4, 3], [5, 4], [6, 5], [7, 6], [8, 7], [9, 8]])
    expect([ch.min, ch.max]).toEqual([2, 9])
    expect([ch.from, ch.to]).toEqual([0, 9])
  })

  it('nothing to draw is null, never an empty frame', () => {
    expect(variantChart([], ramp)).toBeNull()
  })
})

describe('H12 keep the winner: only the version that was compared', () => {
  const state = openAuthoringState(SMA3)
  const setting = lengthOf(SMA3)
  const rows = branchVariants(state, setting, [5])

  it('a variant compared on this revision can be kept', () => {
    expect(keepCheck(state, rows[1])).toBeNull()
  })
  it('after any other change it is refused by name', () => {
    const moved = { ...state, revision: state.revision + 1 }
    expect(keepCheck(moved, rows[1])).toBe('The indicator changed after these were compared. Compare again before keeping one.')
  })
  it('the "now" row and a refused row are nothing to keep', () => {
    expect(keepCheck(state, rows[0])).toBe('That is the indicator as it is now.')
    expect(keepCheck(state, branchVariants(state, setting, [2.5])[1])).toBe('That version could not be made, so it cannot be kept.')
  })
  it('the kept line says what was compared, and where the earlier version still is', () => {
    expect(keptLine(rows[1], [3, 5, 10], { saved: true }))
      .toBe('Kept length 5 after comparing 3, 5 and 10. Undo takes it back, and the saved version stays in History after you save.')
    expect(keptLine(rows[1], [3, 5], { saved: false })).toBe('Kept length 5 after comparing 3 and 5. Undo takes it back.')
  })
})
