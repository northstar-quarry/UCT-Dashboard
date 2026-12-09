// ⭐ Design A: "how I read your ask" readings, derived from the definition (readings.js).
// Each test names the mutant that must turn it red (PLAN-design-A-chips.md, T1/T2/T6/T7/T8).
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { READINGS_CATALOGUE, readingsOf, patternOf, fillShape, readingPatch } from './readings'
import { readingGroups, READING_CHIP_CAP } from '../studio/ruleChips'

const defOf = (formula) => {
  const r = parseFormula(formula)
  if (!r.ok) throw new Error(`fixture does not parse: ${formula}`)
  return { meta: { name: 't' }, compute: { kind: 'ast', ast: r.ast }, plots: [{ key: 'v', style: 'line' }] }
}
const defOfTree = (ast) => ({ meta: { name: 't' }, compute: { kind: 'ast', ast }, plots: [{ key: 'v', style: 'line' }] })
const SAMPLE = { X: { type: 'series', name: 'volume' }, A: { type: 'series', name: 'open' },
  B: { type: 'offset', value: 1, args: [{ type: 'series', name: 'close' }] }, F: 'sma', n: 20 }

// the A1 catalogue: removing any of these must turn this file red (T8: never skip a missing id)
const A1_IDS = ['gap_reference', 'avg_type', 'cross_vs_above', 'close_vs_touch', 'atr_type', 'bars_vs_days',
  'window_inclusive', 'new_high_basis', 'rising_basis', 'percent_base']

describe('readings catalogue', () => {
  it('T8: every A1 id is in the catalogue (mutant: delete an entry)', () => {
    const ids = READINGS_CATALOGUE.map((e) => e.id)
    for (const id of A1_IDS) expect(ids).toContain(id)
  })

  it('T1: every shape is read back as itself, and every patch choice is read back as its sibling (mutant: swap high[1]/close[1])', () => {
    for (const id of A1_IDS) {
      const entry = READINGS_CATALOGUE.find((e) => e.id === id)
      expect(entry, id).toBeTruthy()
      for (const v of entry.variants.filter((x) => x.shape)) {
        const tree = fillShape(patternOf(v.shape), SAMPLE)
        expect(tree, `${id}.${v.key}`).toBeTruthy()
        const mine = readingsOf(defOfTree(tree)).find((r) => r.id === id && r.site.path.length === 0 && r.current.key === v.key)
        expect(mine, `${id}.${v.key}`).toBeTruthy()
        for (const c of mine.choices.filter((x) => x.tree)) {
          const back = readingsOf(defOfTree(c.tree)).find((r) => r.id === id && r.site.path.length === 0)
          expect(back && back.current.key, `${id}.${v.key} -> ${c.key}`).toBe(c.key)
        }
      }
    }
    // a fixed formula, read by its meaning
    const gap = readingsOf(defOf('(open - close[1]) / close[1] * 100 > 3')).find((r) => r.id === 'gap_reference')
    expect(gap.says).toBe('gap = open vs prior close, as % of prior close')
    expect(gap.choices.map((c) => c.key)).toEqual(['prior_high', 'prior_low'])
  })

  it('T2: what a reading SAYS agrees with what it marks (mutant: the prior_high template saying "prior close")', () => {
    const priorWords = (sx) => (Array.isArray(sx) ? sx.slice(1) : [])
      .filter((a) => Array.isArray(a) && a[0] === 'off' && a[1] === 1 && Array.isArray(a[2]) && a[2][0] === 's')
      .map((a) => `prior ${a[2][1]}`)
    for (const id of A1_IDS) {
      const entry = READINGS_CATALOGUE.find((e) => e.id === id)
      for (const v of entry.variants.filter((x) => x.shape)) {
        const own = priorWords(v.shape)
        for (const w of own) expect(v.says, `${id}.${v.key}`).toContain(w)
        for (const s of entry.variants.filter((x) => x.shape && x.form === v.form && x.key !== v.key)) {
          for (const w of priorWords(s.shape)) if (!own.includes(w)) expect(v.says, `${id}.${v.key}`).not.toContain(w)
        }
      }
    }
  })
})

describe('readingsOf', () => {
  it('reads the ask on the spec example, with defaults and limits', () => {
    const def = defOf('(open - close[1]) / close[1] * 100 > 3 && volume > sma(volume, 50)')
    const rs = readingsOf(def, { request: 'mark gap-ups over 3% on volume above average', tf: 'D' })
    const says = rs.map((r) => `${r.kind}:${r.says}`)
    expect(says).toContain('interpretation:gap = open vs prior close, as % of prior close')
    expect(says).toContain('interpretation:average volume = 50-bar SMA')
    expect(says).toContain('limit:daily bars only; intraday gaps not read')
    expect(rs.some((r) => r.kind === 'default' && r.setting && r.setting.value === 50)).toBe(true)
    // the member said 3: not a default
    expect(rs.some((r) => r.kind === 'default' && r.setting && r.setting.value === 3)).toBe(false)
  })

  it('T6: the assistant reply never makes a chip (mutant: read turn.reply)', () => {
    const def = defOf('volume > sma(volume, 50)')
    const a = readingsOf(def, { request: 'volume above average' })
    const b = readingsOf(def, { request: 'volume above average', reply: 'I used the 50-day average and the prior high.' })
    expect(b).toEqual(a)
    expect(b.some((r) => /prior high/.test(r.says))).toBe(false)
  })

  it('a reading of a calendar-day window is a message choice, never a fake patch', () => {
    const r = readingsOf(defOf('close > highest(high, 20)[1]')).find((x) => x.id === 'bars_vs_days')
    expect(r.choices).toEqual([{ key: 'days', label: 'calendar days', message: 'Count the 20 as calendar days, not bars.' }])
  })
})

describe('readingPatch', () => {
  it('T3: a stale reading patches nothing (mutant: drop the compare-and-set)', () => {
    const def = defOf('open > close[1]')
    const r = readingsOf(def).find((x) => x.id === 'gap_reference')
    const choice = r.choices.find((c) => c.key === 'prior_high')
    expect(readingPatch({ working: def, revision: 1 }, r, choice)).toBeTruthy()
    const moved = defOf('open > low[1]')
    expect(readingPatch({ working: moved, revision: 2 }, r, choice)).toBe(null)
  })
})

describe('reading chip groups', () => {
  const mk = (kind, n) => Array.from({ length: n }, (_, i) => ({ uid: `${kind}${i}`, id: kind, kind, says: `${kind} ${i}`, choices: [] }))
  it('T7: read-as and defaults share a cap of six with "+N more"; limits are never cut (mutant: cap limits)', () => {
    const g = readingGroups([...mk('interpretation', 4), ...mk('default', 5), ...mk('limit', 8)])
    expect(g.readAs).toHaveLength(4)
    expect(g.defaults).toHaveLength(READING_CHIP_CAP - 4)
    expect(g.more).toBe(3)
    expect(g.limits).toHaveLength(8)
    expect(readingGroups(mk('interpretation', 9)).readAs).toHaveLength(6)
  })
})

describe('A3 memory', () => {
  it('a reading backed by a remembered question carries it on each choice (mutant: drop choice.memory)', () => {
    const r = readingsOf(defOf('volume > sma(volume, 50)')).find((x) => x.id === 'avg_type')
    expect(r.choices.find((c) => c.key === 'ema').memory).toEqual({ question: 'average_kind', value: 'ema' })
    const g = readingsOf(defOf('open > close[1]')).find((x) => x.id === 'gap_reference')
    expect(g.choices.every((c) => !c.memory)).toBe(true)
  })
})

describe('the gap % base follows the reference (prod walk 2026-12-06)', () => {
  it('flipping a % gap to the prior high moves the base too, and offers one gap chip (mutants: base left on close[1]; inner reading kept)', () => {
    const def = defOf('(open - close[1]) / close[1] * 100 > 3')
    const gaps = readingsOf(def).filter((r) => r.id === 'gap_reference')
    expect(gaps).toHaveLength(1)
    const choice = gaps[0].choices.find((c) => c.key === 'prior_high')
    const p = readingPatch({ working: def, revision: 1 }, gaps[0], choice)
    const want = parseFormula('(open - high[1]) / high[1] * 100 > 3').ast
    expect(JSON.stringify(p.ops[0].tree)).toBe(JSON.stringify(want))
  })
})
