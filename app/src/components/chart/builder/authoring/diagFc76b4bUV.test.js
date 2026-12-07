// app/src/components/chart/builder/authoring/diagFc76b4bUV.test.js
//
// Grader diagnostics fc76b4b (2026-12-06), the window's half of classes U and V.
// U: a typed "undo" about the formula on the bench restores the previous BUILD, here, with no call; never an empty bench.
// V: a companion split off beside the bench is carried back with the bench, so the door can route a follow-up to it.
// Mutants (source edits that turn these red) are run in the PR: typedUndoTurn off, the companion mark dropped.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyTurn, newAuthoringState } from './index'
import { localTurn, typedUndoTurn, NO_EARLIER_BUILD, NOTHING_CHANGED } from './authoringSession'
import { scriptOfEntry, scriptCarrierBlock, currentScriptOf } from './workingScript'
import { converseBody, jsScriptOf } from './converseClient'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const env = (rev, ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: rev, ops, assumptions: [] })
const GATE = { tf: 'D', symbol: 'AAPL' }

function built() {
  const first = applyTurn(newAuthoringState(), env(0, [{ op: 'create', name: 'Fast line', placement: 'price',
    outputs: [{ key: 'fast', label: 'EMA 10', tree: P('ema(close, 10)') }] }]), { gateCtx: GATE })
  expect(first.result.status, JSON.stringify(first.result.errors)).toBe('applied')
  const second = applyTurn(first.state, env(first.state.revision, [{ op: 'set_output_tree', output: 'fast', tree: P('ema(close, 21)') }]), { gateCtx: GATE })
  expect(second.result.status, JSON.stringify(second.result.errors)).toBe('applied')
  return { first: first.state, second: second.state }
}

describe('U: a typed undo restores the previous build', () => {
  for (const words of ['undo', 'undo that', 'go back to the previous version', 'revert it']) {
    it(`"${words}" goes back one build, with no call`, () => {
      const { first, second } = built()
      const out = localTurn(second, words, { gateCtx: GATE })
      expect(out).not.toBeNull()
      expect(out.ok).toBe(true)
      expect(out.changed).toBe(true)
      expect(out.state.working).toBe(first.working)          // the SAME build, never an empty preview
      expect(out.entries[0].lines.join(' ')).not.toMatch(/cleared/)
    })
  }
  it('with no earlier build the bench stays and that is said', () => {
    const { first } = built()
    const out = typedUndoTurn(first, 'undo', GATE)
    expect(out).toMatchObject({ ok: false, state: null, changed: false })
    expect(out.entries[0].lines).toEqual([NO_EARLIER_BUILD, NOTHING_CHANGED])
  })
  it('CONTROL: an ordinary edit is no undo; an empty bench is not this path', () => {
    const { second } = built()
    expect(typedUndoTurn(second, 'make it a 50 EMA', GATE)).toBeNull()
    expect(typedUndoTurn(newAuthoringState(), 'undo', GATE)).toBeNull()
  })
})

const SOURCE = "indicator({ name: 'Yield', outputs: { y: { title: 'Yield' } }, compute(bar) { return { y: bar.close } } })"

describe('V: a companion split off beside the bench rides back with it', () => {
  const entry = { role: 'uct', kind: 'script-js', jsScript: { source: SOURCE, name: 'Yield', runs: true, companion: true } }
  it('the wire mark is read, kept on the entry and sent back', () => {
    expect(jsScriptOf({ turn: 'js', script: { source: SOURCE, name: 'Yield', companion: true } }).script.companion).toBe(true)
    const script = currentScriptOf([entry])
    expect(script.companion).toBe(true)
    expect(scriptCarrierBlock(script).companion).toBe(true)
  })
  it('the body carries the companion while a formula is on the bench', () => {
    const { second } = built()
    const body = converseBody({ message: 'make the yield orange', state: second, gateCtx: { showsScripts: true }, script: scriptOfEntry(entry) })
    expect(body.script && body.script.companion).toBe(true)
  })
  it('CONTROL: a script without the mark is not carried over the bench', () => {
    const { second } = built()
    const plain = { ...entry, jsScript: { ...entry.jsScript, companion: undefined } }
    const body = converseBody({ message: 'make the yield orange', state: second, gateCtx: { showsScripts: true }, script: scriptOfEntry(plain) })
    expect(body.script).toBeUndefined()
  })
})
