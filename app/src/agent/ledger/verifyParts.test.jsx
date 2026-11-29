// M1 PR4 · V2 + V3 (AUDIT 11-29; the shadow diagnosis cause B). V3: a step recorded applied with no landing of its own but
// with parts (its follow-ups ran its ops) is verified ONLY if ALL its parts are; a mismatching part makes it a mismatch, an
// unverified / not-done part makes it not verified. V2: a landing belongs to the step the loop entered AND the op's own step in
// this row — and is still ONE landing in the census (no double count).
import { it, expect, vi, beforeEach } from 'vitest'
import { registerCatalog } from '../qa/capabilityRegression/testing/registry'
import { STEP_TAG } from './types'
import { verifyRow, isMismatch, templateOf, VERIFIER, verifyCensus, _verifyBuffers, _resetVerify } from './verify'

vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
beforeEach(() => _resetVerify())

const DONE = { outcome: 'done', cause: 'applied', kinds: ['applied'] }
const REFUSED = { outcome: 'refused', cause: 'failed', kinds: ['failed'] }
const hostOf = (charts) => ({
  charts: { list: () => Object.keys(charts).map(ref => ({ ref, ...charts[ref] })), read: (ref) => (charts[ref] ? { ref, ...charts[ref], stored: {} } : null) },
  widgets: { configOf: (ref) => (charts[ref] ? { color: 'N', ...charts[ref] } : null) },
})
let seq = 0
const landing = (o) => ({ seq: ++seq, kind: 'chart', group: o.ref, patch: null, born: null, virtual: false, effect: {}, strays: 0, identityOk: true, ...o })
const tf = (v) => ({ timeframe: { '': v } })
const stepPlanRow = (kid = DONE) => ({ id: 'r-p', mode: 'shadow', steps: [{ id: 's1', outcome: DONE }, { id: 's3', outcome: DONE }, { id: 's4', parent: 's3', outcome: kid }] })

it('V3: the step-plan step whose op ran as its part: verified when its (only) part is verified', () => {
  const host = hostOf({ c1: { symbol: 'AMD', tf: 'W' } })
  const vs = verifyRow(stepPlanRow(), host, [landing({ ref: 'c1', steps: ['s1'], patch: { tf: 'W' }, effect: tf('W') }), landing({ ref: 'c1', steps: ['s4'], patch: { tf: 'W' }, effect: tf('W') })])
  expect(vs.find(v => v.step === 's3')).toEqual({ step: 's3', checked: true, inPlace: true, onTarget: true, saved: 'yes' })
})

it('V3: a MISMATCHING part makes the step a mismatch', () => {
  const host = hostOf({ c1: { symbol: 'AMD', tf: 'D' } })           // the part's W is not there
  const vs = verifyRow(stepPlanRow(), host, [landing({ ref: 'c1', steps: ['s4'], patch: { tf: 'W' }, effect: tf('W') })])
  const s3 = vs.find(v => v.step === 's3')
  expect(isMismatch(s3)).toBe(true)
  expect(templateOf(s3)).toBe('verify.mismatch')
})

it('V3: an UNVERIFIED part (a kind with no reader) makes the step not verified — never verified on it', () => {
  const vs = verifyRow(stepPlanRow(), {}, [landing({ kind: 'layouts', ref: 'layouts', steps: ['s4'], effect: null })])
  expect(vs.find(v => v.step === 's3')).toMatchObject({ checked: false })
  expect(templateOf(vs.find(v => v.step === 's3'))).toBe('verify.unverified')
})

it('V3: ONE verified part and one unverified part: the step is NOT verified (all parts, never some)', () => {
  const row = { id: 'r-p2', mode: 'shadow', steps: [{ id: 's3', outcome: DONE }, { id: 's4', parent: 's3', outcome: DONE }, { id: 's5', parent: 's3', outcome: DONE }] }
  const host = hostOf({ c1: { symbol: 'AMD', tf: 'W' } })
  const vs = verifyRow(row, host, [landing({ ref: 'c1', steps: ['s4'], patch: { tf: 'W' }, effect: tf('W') }), landing({ kind: 'layouts', ref: 'layouts', steps: ['s5'], effect: null })])
  expect(vs.find(v => v.step === 's4')).toMatchObject({ checked: true, inPlace: true })
  expect(vs.find(v => v.step === 's3')).toMatchObject({ checked: false })
})

// (AUDIT 11-29 rev 2) precedence, deepest first: a part that never LANDED → the noLanding mismatch > a part landed but not
// re-read → not verified > all verified → verified
const twoParts = (b, c) => ({ id: 'r-p3', mode: 'shadow', steps: [{ id: 's3', outcome: DONE }, { id: 's4', parent: 's3', outcome: b }, { id: 's5', parent: 's3', outcome: c }] })

it('V3: the ONLY part refused (never landed) — the P6 shape — the step is the noLanding mismatch', () => {
  const vs = verifyRow(stepPlanRow(REFUSED), hostOf({}), [])
  const s3 = vs.find(v => v.step === 's3')
  expect(s3).toMatchObject({ checked: true, inPlace: false, noLanding: true })
  expect(isMismatch(s3)).toBe(true)
})

it('V3: one verified part + one refused part — a mismatch', () => {
  const host = hostOf({ c1: { symbol: 'AMD', tf: 'W' } })
  const vs = verifyRow(twoParts(DONE, REFUSED), host, [landing({ ref: 'c1', steps: ['s4'], patch: { tf: 'W' }, effect: tf('W') })])
  expect(vs.find(v => v.step === 's4')).toMatchObject({ checked: true, inPlace: true })
  expect(isMismatch(vs.find(v => v.step === 's3'))).toBe(true)
})

it('V3: one landed-unchecked part + one part done with nothing landed — a mismatch', () => {
  const vs = verifyRow(twoParts(DONE, DONE), hostOf({}), [landing({ kind: 'layouts', ref: 'layouts', steps: ['s4'], effect: null })])
  expect(vs.find(v => v.step === 's5')).toMatchObject({ noLanding: true })
  expect(isMismatch(vs.find(v => v.step === 's3'))).toBe(true)
})

it('V3: ALL parts landed but unchecked (kinds with no reader) — not verified, never a mismatch', () => {
  const vs = verifyRow(twoParts(DONE, DONE), hostOf({}), [landing({ kind: 'layouts', ref: 'layouts', steps: ['s4'], effect: null }), landing({ kind: 'layouts', ref: 'layouts', steps: ['s5'], effect: null })])
  const s3 = vs.find(v => v.step === 's3')
  expect(s3).toMatchObject({ checked: false })
  expect(isMismatch(s3)).toBe(false)
  expect(templateOf(s3)).toBe('verify.unverified')
})

it('V3: ALL parts verified — verified', () => {
  const host = hostOf({ c1: { symbol: 'AMD', tf: 'W' }, c2: { symbol: 'NVDA', tf: 'M' } })
  const vs = verifyRow(twoParts(DONE, DONE), host, [landing({ ref: 'c1', steps: ['s4'], patch: { tf: 'W' }, effect: tf('W') }), landing({ ref: 'c2', steps: ['s5'], patch: { tf: 'M' }, effect: tf('M') })])
  expect(vs.find(v => v.step === 's3')).toEqual({ step: 's3', checked: true, inPlace: true, onTarget: true, saved: 'yes' })
})

it('V3 CONTROL: a step with no parts and nothing landed is still the noLanding mismatch', () => {
  const vs = verifyRow({ id: 'r-q', mode: 'shadow', steps: [{ id: 's1', outcome: DONE }, { id: 's2', outcome: DONE }] }, hostOf({}), [])
  expect(vs.every(v => v.noLanding && isMismatch(v))).toBe(true)
})

it('V2: a landing is the entered step’s AND the op’s own step’s; the census counts it ONCE', () => {
  const host = hostOf({ c1: { symbol: 'AMD', tf: 'W' } })
  const row = stepPlanRow()
  const op = { action: 'chart.setTimeframe', target: 'c1', args: { timeframe: 'W' } }
  op[STEP_TAG] = Object.freeze({ row: row.id, step: 's3' })
  const hooks = VERIFIER.commitHooks(row, { current: () => 's4' })
  hooks.onPlan(host, { plans: [{ kind: 'chart', ref: 'c1' }] })
  hooks.onLanded({ kind: 'chart', ref: 'c1', ops: [op], before: { ref: 'c1', symbol: 'AMD', tf: 'D', stored: {} }, patch: { tf: 'W' } })
  expect(_verifyBuffers().get(row.id).landings[0].steps).toEqual(['s4', 's3'])
  const c0 = verifyCensus()
  const vs = VERIFIER.verify(row, host)
  const c1 = verifyCensus()
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0)
  expect(sum(c1.landings) - sum(c0.landings), 'one landing, counted once').toBe(1)
  expect(c1.steps - c0.steps, 'one verdict per done step').toBe(vs.length)
  expect(vs.find(v => v.step === 's3')).toMatchObject({ checked: true, inPlace: true })
  expect(vs.find(v => v.step === 's4')).toMatchObject({ checked: true, inPlace: true })
})
