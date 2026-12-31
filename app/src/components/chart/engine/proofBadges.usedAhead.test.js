// (2026-12-30) A program that uses a saved formula settled by later bars: its proof says so, and no rate is given.
import { describe, it, expect } from 'vitest'
import { proofOf, PIT } from './proofBadges.js'
import { trustOf, TRUST } from '../proof/backtestBaseRate.js'

const pivot = { type: 'call', name: 'pivotlow', args: [{ type: 'series', name: 'low' }, { type: 'num', value: 2 }, { type: 'num', value: 2 }] }
const known = { type: 'offset', value: 2, args: [pivot] }
const formula = (tree) => ({ alias: 'Swing', name: 'Swing low', def_id: 'u_00000000f4a1', version: 1, output: 'value', tree_hash: 'sha256:x', tree, semantics: 2 })
const SRC = "indicator({ uses: ['Swing'], outputs: { hit: {} }, compute(bar) { return { hit: bar.use('Swing') !== null } } })"
const program = (uses) => ({ id: 'u_00000000f4a3', version: 1, meta: { name: 'P' }, inputs: [], plots: [{ key: 'hit', style: 'line' }],
  compute: { kind: 'script', source: SRC, data: [], uses } })
const wrapped = (tree) => ({ alias: 'Swing', name: 'Wrapped', def_id: 'u_00000000f4a2', version: 1, output: 'hit', tree_hash: 'sha256:y',
  source: SRC, settings: {}, uses: [formula(tree)] })

describe('a program that uses a formula reading later bars', () => {
  for (const [how, copy] of [['itself', formula], ['inside a program it uses', wrapped]]) {
    it(`is withheld, and names it: used ${how}`, () => {
      const proof = proofOf(program([copy(pivot)]))
      expect(proof.pointInTime.state).toBe(PIT.NO)
      expect(proof.pointInTime.why).toContain('Swing low, which it uses, reads up to 2 bars after it')
      expect(trustOf(proof).trust).toBe(TRUST.WITHHELD)
    })
    it(`CONTROL: read when it was known, it is computed as before: used ${how}`, () => {
      const proof = proofOf(program([copy(known)]))
      expect(proof.pointInTime.state).toBe(PIT.NOT_CHECKED)
      expect(trustOf(proof).trust).toBe(TRUST.CAUTION)
    })
  }
})
