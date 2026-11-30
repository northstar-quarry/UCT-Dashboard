// H11: a suggested refinement, from the backtest, against the base rate. The candidates are made through the one
// setting door (`settingTurn`) and measured through G7 (`backtestColumn`); the compute is handed in, so the series
// each candidate fires on are known. A gain on one half of the history only is said to be one period's.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../engine/ast/parse'
import { applyPatch } from '../builder/authoring/index'
import { settingsOf } from '../builder/authoring/derivedSettings'
import { proofOf } from '../engine/proofBadges'
import {
  suggestImprovement, candidateValues, heldWords, halves, edgeAt, beforeAfterLines, STATE, HELD, SUGGEST_HORIZON,
} from './improvement'
import { backtestColumn } from './backtestBaseRate'

const GATE = { tf: 'D', symbol: 'AAPL' }
const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(r.error); return r.ast }
const build = (src) => {
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
    ops: [{ op: 'create', name: 'x', outputs: [{ key: 'sig', label: 'Signal', tree: P(src) }] }] }, { gateCtx: GATE })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return r.definition
}
const DEF = build('close > sma(close, 20)')
const N = 400
const H = SUGGEST_HORIZON
// a seeded walk, so "rose" and "fell" are both common
let seed = 7
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const BARS = (() => {
  let c = 100
  return Array.from({ length: N }, (_, i) => { c *= 1 + (rnd() - 0.5) * 0.04; return { t: i, o: c, h: c * 1.01, l: c * 0.99, c } })
})()
const rose = (i) => i + H < N && BARS[i + H].c > BARS[i].c
/** Fires every third bar where `pick(i)` holds (a 1 between 0s, so each fire is an onset). */
const fires = (pick) => BARS.map((_, i) => (i % 3 === 0 && pick(i) ? 1 : 0))
const lengthOf = (d) => settingsOf(d).find((s) => s.role === 'length').value
/** The compute: the series each length of the average fires on. */
const computeBy = (table) => (d) => ({ outputs: [{ key: 'sig', title: 'Signal', values: (table[lengthOf(d)] || table.other)() }] })
const half = N / 2

const PLANTED = {
  20: () => fires((i) => i % 2 === 0 || rose(i)),                // now: a little edge
  30: () => fires(rose),                                         // better on both halves
  other: () => fires((i) => !rose(i)),                           // worse
}
const ONE_HALF = {
  20: () => fires((i) => i % 2 === 0 || rose(i)),
  40: () => fires((i) => (i < half ? rose(i) : i % 2 === 0)),     // far better early, no edge late
  other: () => fires((i) => !rose(i)),
}

describe('H11 candidate values', () => {
  it('a length tries whole nearby values, never its own; a level tries nearby decimals', () => {
    expect(candidateValues({ value: 20, whole: true })).toEqual([10, 15, 30, 40])
    expect(candidateValues({ value: 1, whole: true })).toEqual([2])
    expect(candidateValues({ value: 70, whole: false })).toEqual([56, 63, 77, 87.5])
    expect(candidateValues({ value: 0, whole: false })).toEqual([])
  })
})

describe('H11 suggestImprovement', () => {
  it('proposes the setting with the larger edge over the base rate, before and after each beside its base rate', () => {
    const s = suggestImprovement({ def: DEF, bars: BARS, compute: computeBy(PLANTED), proof: proofOf(DEF) })
    expect(s.state).toBe(STATE.SUGGEST)
    expect(s.value).toBe(30)
    expect(s.setting.value).toBe(20)
    expect(s.after.edge).toBeGreaterThan(s.before.edge)
    // "better" is the edge over the base rate, never the raw rate
    expect(s.after.edge).toBeCloseTo(s.after.signal.hitRate - s.after.base.hitRate, 12)
    expect(s.before.edge).toBeCloseTo(s.before.signal.hitRate - s.before.base.hitRate, 12)
    expect(s.held).toBe(HELD.BOTH)
    const lines = beforeAfterLines(s)
    expect(lines).toHaveLength(2)
    for (const l of lines) expect(l).toMatch(/rose \(every bar: \d+\.\d%\)/)
    expect(lines[1]).toContain('With length 30')
    // the variant it names is an ordinary definition with the one number changed
    expect(lengthOf(s.def)).toBe(30)
    expect(JSON.stringify(DEF)).toContain('20')
  })

  it('a gain on only one half says it is one period, not a better indicator', () => {
    const s = suggestImprovement({ def: DEF, bars: BARS, compute: computeBy(ONE_HALF), proof: proofOf(DEF) })
    expect(s.state).toBe(STATE.SUGGEST)
    expect(s.value).toBe(40)
    expect(s.held).toBe(HELD.ONE)
    expect(s.heldWords).toMatch(/only on the earlier half/)
    expect(s.heldWords).toMatch(/not a better indicator/)
  })

  it('nothing nearby beats it: no suggestion, and how many were tried', () => {
    const s = suggestImprovement({ def: DEF, bars: BARS, compute: computeBy({ 20: () => fires(rose), other: () => fires((i) => !rose(i)) }), proof: proofOf(DEF) })
    expect(s.state).toBe(STATE.NONE)
    expect(s.tried).toBe(4)
    expect(s.why).toMatch(/None of the 4 nearby settings/)
  })

  it('a repainting indicator is not tuned at all', () => {
    const rep = build('pivothigh(high, 5, 5) > 0')
    let calls = 0
    const s = suggestImprovement({ def: rep, bars: BARS, compute: () => { calls += 1; return { outputs: [] } }, proof: proofOf(rep) })
    expect(s.state).toBe(STATE.WITHHELD)
    expect(calls).toBe(0)
  })

  it('too few signals now: no comparison is made', () => {
    const s = suggestImprovement({ def: DEF, bars: BARS, compute: computeBy({ 20: () => BARS.map((_, i) => (i === 30 ? 1 : 0)), other: () => fires(rose) }), proof: proofOf(DEF) })
    expect(s.state).toBe(STATE.NONE)
    expect(s.why).toMatch(/Too few signals/)
  })

  it("takes G8's measured variants when handed in, and tries nothing else", () => {
    const v30 = { status: 'ready', setting: settingsOf(DEF)[0], value: 30, def: DEF, outputs: [{ key: 'sig', values: fires(rose) }] }
    const s = suggestImprovement({ def: DEF, bars: BARS, compute: computeBy(PLANTED), proof: proofOf(DEF), variants: [{ status: 'now' }, v30] })
    expect(s.state).toBe(STATE.SUGGEST)
    expect(s.tried).toBe(1)
    expect(s.value).toBe(30)
  })
})

describe('H11 halves', () => {
  it('the split is at the middle bar and each half is read on its own bars only', () => {
    const values = fires(rose)
    const [a, b] = halves(BARS, values, H)
    const first = edgeAt(backtestColumn({ bars: BARS.slice(0, half), values: values.slice(0, half), horizons: [H] }), H)
    expect(a.edge).toBeCloseTo(first.edge, 10)
    expect(b.signal.count).toBeGreaterThan(0)
  })

  it('held words: both, one (named), neither, and unknown', () => {
    const e = (x) => ({ edge: x })
    expect(heldWords([e(0), e(0)], [e(0.1), e(0.1)]).held).toBe(HELD.BOTH)
    expect(heldWords([e(0), e(0)], [e(-0.1), e(0.1)]).words).toMatch(/later half/)
    expect(heldWords([e(0), e(0)], [e(-0.1), e(-0.1)]).held).toBe(HELD.NEITHER)
    expect(heldWords([null, e(0)], [e(0.1), e(0.1)]).held).toBe(HELD.UNKNOWN)
  })
})
