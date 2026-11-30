// M1 PR4 · V4 (AUDIT 11-29, NARROWED; the shadow diagnosis causes C and D): inside one row a landing may be rewritten by its
// own later work. Only that can stand in for it:
//  * a LATER landing of the SAME step on the SAME target that changed the SAME field — never another field, another target,
//    another step;
//  * a created chart's as-born check minus exactly the fields a later landing in the row wrote (taken at that later value).
// Pure over verifyRow with the real chart kind (stub host: no fetch, no store).
import { it, expect, vi } from 'vitest'
import { registerCatalog } from '../qa/capabilityRegression/testing/registry'
import { verifyRow, isMismatch } from './verify'

vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()

const DONE = { outcome: 'done', cause: 'applied', kinds: ['applied'] }
const row1 = { id: 'r-v4', mode: 'shadow', steps: [{ id: 's1', outcome: DONE }] }
const row2 = { id: 'r-v4b', mode: 'shadow', steps: [{ id: 's1', outcome: DONE }, { id: 's2', outcome: DONE }] }
/** A board whose charts are as given ({ref: {symbol, tf}}), read through the real chart kind. */
const hostOf = (charts) => ({
  charts: { list: () => Object.keys(charts).map(ref => ({ ref, ...charts[ref] })), read: (ref) => (charts[ref] ? { ref, ...charts[ref], stored: {} } : null) },
  widgets: { configOf: (ref) => (charts[ref] ? { color: 'N', ...charts[ref] } : null) },
})
let seq = 0
const landing = (o) => ({ seq: ++seq, kind: 'chart', group: o.ref, patch: null, born: null, virtual: false, effect: {}, strays: 0, identityOk: true, steps: ['s1'], ...o })
const tf = (v) => ({ timeframe: { '': v } })
const sym = (v) => ({ symbol: { '': v } })

it('(effect) a later landing of the SAME step on the SAME chart that rewrote the SAME field: in place (the later one judges)', () => {
  const host = hostOf({ c1: { symbol: 'AMD', tf: 'M' } })
  const vs = verifyRow(row1, host, [landing({ ref: 'c1', patch: { tf: 'W' }, effect: tf('W') }), landing({ ref: 'c1', patch: { tf: 'M' }, effect: tf('M') })])
  expect(vs[0]).toMatchObject({ step: 's1', checked: true, inPlace: true })
})

it('(effect) a DIFFERENT field rewritten later does not silence the earlier check', () => {
  const host = hostOf({ c1: { symbol: 'TSLA', tf: 'M' } })       // the earlier symbol (AMD) is NOT there
  const vs = verifyRow(row1, host, [landing({ ref: 'c1', patch: { symbol: 'AMD' }, effect: sym('AMD') }), landing({ ref: 'c1', patch: { tf: 'M' }, effect: tf('M') })])
  expect(isMismatch(vs[0])).toBe(true)
})

it('(effect) the same field on ANOTHER chart does not silence it', () => {
  const host = hostOf({ c1: { symbol: 'AMD', tf: 'D' }, c2: { symbol: 'NVDA', tf: 'M' } })
  const vs = verifyRow(row1, host, [landing({ ref: 'c1', patch: { tf: 'W' }, effect: tf('W') }), landing({ ref: 'c2', patch: { tf: 'M' }, effect: tf('M') })])
  expect(isMismatch(vs[0])).toBe(true)
})

it('(effect) the same field rewritten by ANOTHER step is that step’s supersession, never this step in place silently', () => {
  const host = hostOf({ c1: { symbol: 'AMD', tf: 'M' } })
  const vs = verifyRow(row2, host, [landing({ ref: 'c1', patch: { tf: 'W' }, effect: tf('W'), steps: ['s1'] }), landing({ ref: 'c1', patch: { tf: 'M' }, effect: tf('M'), steps: ['s2'] })])
  expect(vs.find(v => v.step === 's1')).toMatchObject({ supersededBy: 's2' })
})

it('(born) a created chart whose tf a later landing changed: checked as born with that field at its later value → in place', () => {
  const host = hostOf({ w1: { symbol: 'AMD', tf: 'W' } })
  const vs = verifyRow(row1, host, [landing({ ref: 'w1', virtual: true, born: { symbol: 'AMD', tf: 'D' }, steps: [] }), landing({ ref: 'w1', patch: { tf: 'W' }, effect: tf('W') })])
  expect(vs[0]).toMatchObject({ step: 's1', checked: true, inPlace: true })
})

it('(born) MUTANT GUARD: born wrong in a field NO later landing touched is still a mismatch', () => {
  const host = hostOf({ w1: { symbol: 'TSLA', tf: 'W' } })        // born AMD; nothing later set the symbol
  const vs = verifyRow(row1, host, [landing({ ref: 'w1', virtual: true, born: { symbol: 'AMD', tf: 'D' }, steps: [] }), landing({ ref: 'w1', patch: { tf: 'W' }, effect: tf('W') })])
  expect(isMismatch(vs[0])).toBe(true)
})
