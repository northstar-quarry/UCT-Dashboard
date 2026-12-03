// H14: an indicator's lesson is read from its own definition tree. Every expected sentence is taken from the shipped
// sentence writer (`describeTree`) or the readback, never retyped, and the lesson follows the formula when it changes.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../engine/ast/parse'
import { applyPatch } from '../builder/authoring/index'
import { describeTree } from '../builder/authoring/expansionWords'
import { readback } from '../builder/authoring/readback'
import { settingsOf } from '../builder/authoring/derivedSettings'
import { proofOf } from '../engine/proofBadges'
import { verifiedLine } from '../../../pages/formulas/libraryCredit'
import HOUSE from '../house/houseIndicators.json'
import CATALOG from '../engine/ast/starterScans.json'
import { lessonOf, lessonOfTree, partsOf, STEP, UNREAD } from './teachMe'

const GATE = { tf: 'D', symbol: 'AAPL' }
const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(r.error); return r.ast }
const build = (src) => {
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
    ops: [{ op: 'create', name: 'Trend and volume', outputs: [{ key: 'sig', label: 'Signal', tree: P(src) }] }] }, { gateCtx: GATE })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return r.definition
}
const SRC = 'close > sma(close, 20) && volume > sma(volume, 50)'

describe('H14 lessonOf', () => {
  it('the output line is the readback phrase, and each clause is its own part, said by the sentence writer', () => {
    const def = build(SRC)
    const lesson = lessonOf(def)
    expect(lesson.refusal).toBeNull()
    const out = lesson.steps.find((s) => s.kind === STEP.OUTPUT)
    expect(out.text).toBe(readback(def).outputs[0].phrase)
    const parts = lesson.steps.filter((s) => s.kind === STEP.PART).map((s) => s.text)
    expect(parts).toEqual([describeTree(P('close > sma(close, 20)'), {}), describeTree(P('volume > sma(volume, 50)'), {})])
  })

  it('each tunable number is a step, and the last step is what the proofs measured', () => {
    const def = build(SRC)
    const lesson = lessonOf(def)
    const settings = lesson.steps.filter((s) => s.kind === STEP.SETTING)
    expect(settings).toHaveLength(settingsOf(def).length)
    expect(settings.map((s) => s.text).join(' ')).toMatch(/length is 20.*length is 50/)
    expect(lesson.steps.at(-1)).toEqual({ kind: STEP.TRUST, text: verifiedLine(proofOf(def)) })
  })

  it('never drifts from the formula: change a number and the lesson says the new one', () => {
    const before = JSON.stringify(lessonOf(build(SRC)))
    const after = JSON.stringify(lessonOf(build(SRC.replace('20', '30'))))
    expect(before).toContain('20')
    expect(after).toContain('30')
    expect(after).not.toMatch(/\b20\b/)
  })

  it('a definition UCT cannot read is refused by name, with no steps', () => {
    const script = { id: 'x', compute: { kind: 'runtime', source: '//@version=5\nindicator("x")\nplot(close)' }, plots: [{ key: 'value' }], inputs: [], meta: { name: 'Script' } }
    const lesson = lessonOf(script)
    expect(lesson.steps).toEqual([])
    expect(lesson.refusal).toMatch(/cannot read this indicator's formula/)
    expect(lessonOf(null).refusal).toMatch(/no indicator/)
  })

  it('every house indicator with a definition has a lesson whose first step is one of its own outputs', () => {
    for (const h of HOUSE.indicators) {
      if (!h.definition) continue
      const lesson = lessonOf(h.definition)
      // ⭐ (2026-11-30, starter L14) a JavaScript document has no formula to put into words: refused by name, no steps
      if (h.definition.compute.kind === 'script') {
        expect(lesson.steps, h.slug).toEqual([])
        expect(lesson.refusal, h.slug).toMatch(/computed by code UCT does not put into words/)
        continue
      }
      expect(lesson.refusal, h.slug).toBeNull()
      expect(lesson.steps[0].kind, h.slug).toBe(STEP.OUTPUT)
      expect(JSON.stringify(lesson), h.slug).not.toContain(h.summary)
    }
  })
})

describe('H14 lessonOfTree (a firm starter scan)', () => {
  it('the whole sentence, then each clause of its "and"', () => {
    const [setup, spec] = Object.entries(CATALOG.starters)[0]
    const lesson = lessonOfTree(spec.ast, { name: setup })
    expect(lesson.steps[0].text).toBe(describeTree(spec.ast, {}))
    const parts = lesson.steps.filter((s) => s.kind === STEP.PART)
    expect(parts.length).toBe(Math.min(partsOf(spec.ast).length, 6))
    expect(parts.every((p) => p.text !== UNREAD)).toBe(true)
    expect(lessonOfTree(null).refusal).toMatch(/cannot put this formula into words/)
  })

  it('parts: an and-chain flattens; a comparison yields its compound sides only', () => {
    expect(partsOf(P('a > 1 && b > 2 && c > 3'))).toHaveLength(3)
    expect(partsOf(P('close > sma(close, 20)'))).toHaveLength(1)
    expect(partsOf(P('close'))).toEqual([])
    // the formula's own "no value" (0 / 0) reads nothing and is not a part to learn
    expect(partsOf(P('close > open ? close : 0 / 0'))).toEqual([P('close > open')])
  })
})
