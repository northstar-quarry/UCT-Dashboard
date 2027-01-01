// app/src/components/chart/builder/authoring/undoCounted.test.js
//
// (2026-12-11, slice 9e23a7 edit_followup-007) "Undo the last two changes" went to the writer, which said "there's no
// undo step here" and changed nothing. A COUNTED undo goes back that many versions, here, with no call; never to an
// empty bench, and when fewer versions exist that is said. Mutants: ci/mutants/door-verify-thin-undo.json.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyTurn, newAuthoringState } from './index'
import { localTurn, typedUndoTurn } from './authoringSession'
import { undoStepsOf, isUndoAsk } from './workingScript'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const env = (rev, ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: rev, ops, assumptions: [] })
const GATE = { tf: 'D', symbol: 'AAPL' }

function three() {
  const a = applyTurn(newAuthoringState(), env(0, [{ op: 'create', name: 'Fast line', placement: 'price',
    outputs: [{ key: 'fast', label: 'EMA 10', tree: P('ema(close, 10)') }] }]), { gateCtx: GATE })
  const b = applyTurn(a.state, env(a.state.revision, [{ op: 'set_output_tree', output: 'fast', tree: P('ema(close, 21)') }]), { gateCtx: GATE })
  const c = applyTurn(b.state, env(b.state.revision, [{ op: 'set_output_tree', output: 'fast', tree: P('ema(close, 50)') }]), { gateCtx: GATE })
  for (const s of [a, b, c]) expect(s.result.status, JSON.stringify(s.result.errors)).toBe('applied')
  return { a: a.state, b: b.state, c: c.state }
}

describe('a counted undo', () => {
  it.each([
    ['Undo the last two changes', 2], ['undo 2 changes', 2], ['go back three steps', 3], ['revert the last 2 edits', 2],
    ['roll back two versions', 2], ['undo', 1], ['undo that', 1],
  ])('"%s" asks for %i', (words, n) => {
    expect(undoStepsOf(words)).toBe(n)
    expect(isUndoAsk(words)).toBe(true)
  })
  // (2026-12-11, REPORT-1200 edit_followup-001) "undo that last change" went to the writer, which rebuilt it from memory
  it.each(['undo that last change', 'undo my last edit', 'undo the change', 'revert the previous edit'])(
    '"%s" is an undo of one, restoring the exact previous version', (words) => {
      expect(undoStepsOf(words)).toBe(1)
      const { b, c } = three()
      const out = localTurn(c, words, { gateCtx: GATE })
      expect(out.ok).toBe(true)
      expect(out.state.working).toEqual(b.working)
    })
  it('CONTROL: an edit that names a number is no undo', () => {
    for (const w of ['undo the 5% and use 8% instead', 'change the two EMAs to SMAs', 'add two changes to the colours']) {
      expect(undoStepsOf(w)).toBe(0)
    }
  })
  it('"Undo the last two changes" restores the build two versions back, with no call', () => {
    const { a, c } = three()
    const out = localTurn(c, 'Undo the last two changes', { gateCtx: GATE })
    expect(out).toMatchObject({ ok: true, changed: true })
    expect(out.state.working).toBe(a.working)
    expect(out.entries[0].lines[0]).toMatch(/^Went back 2 changes: .+ as (?:it was|they were)/)
  })
  it('more than there are: back to the first build, never an empty bench, and that is said', () => {
    const { a, c } = three()
    const out = typedUndoTurn(c, 'undo the last 5 changes', GATE)
    expect(out.ok).toBe(true)
    expect(out.state.working).toBe(a.working)
    expect(out.entries[0].lines.join(' ')).toMatch(/only 2 earlier versions/)
  })
  it('CONTROL: a plain undo still goes back one', () => {
    const { b, c } = three()
    expect(typedUndoTurn(c, 'undo', GATE).state.working).toBe(b.working)
  })
  it('(2027-01-01) a script: what the member reads says both changes, not "the last change"', () => {
    const js = (n, id) => ({ id, role: 'uct', kind: 'script-js', said: `Version ${n}.`, lines: [`Version ${n}.`],
      jsScript: { name: 'Line', source: `indicator({ name: 'Line', outputs: { a: { type: 'line' } }, compute(bar) { return { a: ${n} } } })` } })
    const out = localTurn(newAuthoringState(), 'Undo the last two changes', { gateCtx: GATE, transcript: [js(1, 1), js(2, 2), js(3, 3)] })
    expect(out.entries[0].jsScript.source).toContain('a: 1')
    expect(out.entries[0].said).toBe('Went back 2 changes.')
    expect(out.entries[0].lines).toEqual(['Went back 2 changes.'])
  })
})
