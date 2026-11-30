// ⭐⭐ G2 — draw what you mean: the rails, on hand-built bars whose setups are known by construction.
//   * marked setups on volume spikes give a rule that fires on exactly them, counted by the ENGINE;
//   * a "not this one" spike is excluded by a second condition;
//   * every count shown is read from the engine's column for the rule, never the search's own: a compute that
//     answers differently for the rule is what the member reads (misses, by name);
//   * each refusal, by name; rounding never moves a threshold past a setup.
import { describe, it, expect, vi } from 'vitest'
import { computeHeadless } from '../../engine/headlessCompute'
import { loadMarkCompute } from './markCompute'
import {
  proposeRule, verifyRule, searchRule, measureColumns, niceFloor, niceCeil, drawMarks, ruleSource, summaryLine,
  DRAW_REFUSALS, DRAW_STATE, DRAW_MEASURES, MIN_SETUPS, definitionOf, candidatesFor,
} from './drawRule'

/** The rule as the definition the engine computes, through the same door the proposal used. */
const proposeRuleDef = (source) => definitionOf(source).def

const SPIKES = [80, 130, 190, 240]
const DOWN_SPIKE = 150
function makeBars() {
  const out = []
  let prev = 100
  for (let i = 0; i < 260; i++) {
    let c = 100 + 0.05 * i + 3 * Math.sin(i / 7)
    if (SPIKES.includes(i)) c = prev * 1.03
    if (i === DOWN_SPIKE) c = prev * 0.97
    const v = (SPIKES.includes(i) || i === DOWN_SPIKE) ? 4000 : 1000 + ((i * 37) % 11) * 20
    const t = new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10)
    out.push({ t, o: prev, h: Math.max(prev, c) + 0.5, l: Math.min(prev, c) - 0.5, c, v })
    prev = c
  }
  return out
}
const BARS = makeBars()
const mark = (i, expectFire, extra = {}) => ({ t: BARS[i].t, symbol: 'AAPL', tf: 'D', output: 'value', expect: expectFire, ...extra })
const CHART = { bars: BARS, symbol: 'AAPL', tf: 'D', compute: computeHeadless }
const SETUP_MARKS = SPIKES.map((i) => mark(i, true))

describe('G2 proposeRule', () => {
  it('⭐⭐ marked volume spikes give a rule that fires on exactly them, counted by the engine', () => {
    const p = proposeRule({ ...CHART, marks: SETUP_MARKS })
    expect(p.state).toBe(DRAW_STATE.PROPOSAL)
    expect(p.check.ok).toBe(true)
    expect(p.check.hits.map((h) => h.index).sort((a, b) => a - b)).toEqual(SPIKES)
    expect(p.check.misses).toEqual([])
    // the down spike is the one other bar a volume rule alone can fire on; whatever it picked, the engine counted it
    const fired = computeHeadless(
      { ...proposeRuleDef(p.source) }, BARS, { tf: 'D', symbol: { ticker: 'AAPL' } },
    ).outputs[0].values.map((v, i) => (v === 1 ? i : -1)).filter((i) => i >= 0)
    expect(p.check.fired).toBe(fired.length)
    expect(p.check.extra.map((x) => x.index).sort((a, b) => a - b))
      .toEqual(fired.filter((i) => !SPIKES.includes(i)))
    expect(p.words.length).toBe(p.clauses.length)
    expect(summaryLine(p)).toContain(`Catches 4 of your 4 marked setups`)
  })

  it('⭐ a "not this one" spike is excluded, and the rule is exact on this chart', () => {
    const p = proposeRule({ ...CHART, marks: [...SETUP_MARKS, mark(DOWN_SPIKE, false)] })
    expect(p.state).toBe(DRAW_STATE.PROPOSAL)
    expect(p.check.wrongNots).toEqual([])
    expect(p.check.misses).toEqual([])
    expect(p.check.extra).toEqual([])
    expect(p.check.exact).toBe(true)
    expect(summaryLine(p)).toContain('fires on 0 of your 1 "not this one" bars')
  })

  it('⭐⭐ the counts are the ENGINE\'s: a compute that answers differently for the rule is what is shown', () => {
    // the measures compute truly; the composed rule (the only formula with a comparison) answers "never fires"
    const lying = (def, bars, ctx) => {
      const src = def && def.compute ? String(def.compute.source || '') : ''
      if (src.includes('>=') || src.includes('<=')) {
        return { outputs: [{ key: 'value', values: bars.map(() => 0) }] }
      }
      return computeHeadless(def, bars, ctx)
    }
    const p = proposeRule({ ...CHART, compute: lying, marks: SETUP_MARKS })
    expect(p.state).toBe(DRAW_STATE.PROPOSAL)
    expect(p.check.hits).toEqual([])
    expect(p.check.misses.map((m) => m.index).sort((a, b) => a - b)).toEqual(SPIKES)
    expect(p.check.misses[0].reason).toBe('the rule does not fire on it')
    expect(p.check.exact).toBe(false)
    expect(summaryLine(p)).toContain('Catches 0 of your 4')
  })

  it('a rule the engine cannot compute is NOT offered: refused by name', () => {
    const refusing = (def, bars, ctx) => {
      const src = def && def.compute ? String(def.compute.source || '') : ''
      if (src.includes('>=') || src.includes('<=')) return { outputs: null, refusal: { message: 'probe refusal' } }
      return computeHeadless(def, bars, ctx)
    }
    const p = proposeRule({ ...CHART, compute: refusing, marks: SETUP_MARKS })
    expect(p.state).toBe(DRAW_STATE.REFUSED)
    expect(p.code).toBe(DRAW_REFUSALS.NOT_CHECKED)
    expect(p.message).toContain('probe refusal')
    expect(p.source).toBeUndefined()
  })

  it('refusals by name: no bars, no symbol, too few setups, nothing narrows', () => {
    expect(proposeRule({ ...CHART, bars: [], marks: SETUP_MARKS }).code).toBe(DRAW_REFUSALS.NO_BARS)
    expect(proposeRule({ ...CHART, symbol: null, marks: SETUP_MARKS }).code).toBe(DRAW_REFUSALS.NO_CHART)
    const few = proposeRule({ ...CHART, marks: [mark(80, true), mark(150, false)] })
    expect(few.code).toBe(DRAW_REFUSALS.TOO_FEW)
    expect(few.message).toContain(`at least ${MIN_SETUPS}`)
    const none = proposeRule({ ...CHART, marks: SETUP_MARKS, exclude: DRAW_MEASURES.map((m) => m.id) })
    expect(none.code).toBe(DRAW_REFUSALS.NO_RULE)
    expect(none.message).toContain('set aside')
  })

  it('marks on another symbol, timeframe, output or a bar the chart does not hold are left out, by name', () => {
    const r = drawMarks([mark(80, true, { symbol: 'MSFT' }), mark(80, true, { tf: '60' }), mark(80, true, { output: 'p2' }),
      { ...mark(80, true), t: '1999-01-04' }, mark(130, true)], { bars: BARS, symbol: 'AAPL', tf: 'D', output: 'value' })
    expect(r.setups.map((s) => s.index)).toEqual([130])
    expect(r.leftOut.map((x) => x.reason)).toEqual([
      'marked on MSFT D, and this chart is AAPL D',
      'marked on AAPL 60, and this chart is AAPL D',
      'this chart does not hold the bar 1999-01-04',
    ])
  })

  it('while the check loads nothing is proposed', () => {
    expect(proposeRule({ ...CHART, compute: null, marks: SETUP_MARKS }).state).toBe(DRAW_STATE.LOADING)
  })

  it('⭐ where the member-script engine is not switched on, every measure is refused and so is the rule, by name', async () => {
    vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '0')
    try {
      const compute = await loadMarkCompute()
      const p = proposeRule({ ...CHART, compute, marks: SETUP_MARKS })
      expect(p.code).toBe(DRAW_REFUSALS.CANNOT_MEASURE)
      expect(p.message).toContain('not switched on here')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('setting a measure aside re-proposes without it', () => {
    const first = proposeRule({ ...CHART, marks: SETUP_MARKS })
    const used = first.clauses[0].id
    const again = proposeRule({ ...CHART, marks: SETUP_MARKS, exclude: [used] })
    if (again.state === DRAW_STATE.PROPOSAL) expect(again.clauses.some((c) => c.id === used)).toBe(false)
    else expect(again.code).toBe(DRAW_REFUSALS.NO_RULE)
  })
})

describe('G2 the parts', () => {
  it('rounding never moves a threshold past the value it came from', () => {
    for (let k = 0; k < 2000; k++) {
      const x = (Math.sin(k * 12.9898) * 43758.5453 % 1) * 10 ** ((k % 9) - 4)
      expect(niceFloor(x)).toBeLessThanOrEqual(x)
      expect(niceCeil(x)).toBeGreaterThanOrEqual(x)
    }
    expect(niceFloor(3.456)).toBe(3.4)
    expect(niceCeil(3.456)).toBe(3.5)
    expect(niceFloor(-2.31)).toBe(-2.4)
    expect(niceCeil(-2.31)).toBe(-2.3)
  })

  it('each measure is its own column (no two measures read the same values)', () => {
    const { cols, refusedWhy } = measureColumns(BARS, computeHeadless, { tf: 'D', symbol: { ticker: 'AAPL' } })
    expect(refusedWhy).toEqual({})
    const ids = Object.keys(cols)
    expect(ids).toEqual(DRAW_MEASURES.map((m) => m.id))
    const sig = ids.map((id) => cols[id].slice(220, 225).map((v) => (Number.isFinite(v) ? v.toFixed(6) : 'x')).join(','))
    expect(new Set(sig).size).toBe(ids.length)
  })

  it('the search keeps every setup selected, and stops when nothing narrows', () => {
    const { cols } = measureColumns(BARS, computeHeadless, { tf: 'D', symbol: { ticker: 'AAPL' } })
    const clauses = searchRule({ cols, setupIdx: SPIKES, notIdx: [], n: BARS.length })
    for (const c of clauses) {
      for (const i of SPIKES) expect(c.op === '>=' ? cols[c.id][i] >= c.value : cols[c.id][i] <= c.value).toBe(true)
    }
    expect(ruleSource(clauses)).toContain(' >= ')
  })

  it('a measure with no value on one of the setups offers no condition (it would miss that setup)', () => {
    const m = DRAW_MEASURES[0]
    expect(candidatesFor(m, [1, NaN, 3], [0, 1, 2])).toEqual([])
    expect(candidatesFor(m, [1, 2, 3], [0, 2])).toEqual([
      { id: m.id, op: '>=', value: 1 }, { id: m.id, op: '<=', value: 3 }])
  })

  it('a setup on a bar the rule has no value for is a miss that says so', () => {
    const r = verifyRule('(close / sma(close, 200) - 1) * 100 >= -100', {
      bars: BARS, compute: computeHeadless, ctx: { tf: 'D' }, setups: [{ index: 10, mark: mark(10, true) }], notThese: [],
    })
    expect(r.ok).toBe(true)
    expect(r.misses).toHaveLength(1)
    expect(r.misses[0].date).toBe(BARS[10].t)
  })
})
