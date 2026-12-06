// ⭐ Design A2: a reading chip pressed is one ordinary, undoable edit with no model call (authoringSession.readingTurn).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch, openAuthoringState } from './index'
import { undo } from './authoringState'
import { readingTurn } from './authoringSession'
import { readingsOf } from './readings'

const GATE = { tf: 'D', symbol: 'AAPL' }
const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(src); return r.ast }
function stateOf(src) {
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'create', name: 'x',
    outputs: [{ key: 'gap', label: 'gap', tree: P(src) }] }] }, { gateCtx: GATE })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return openAuthoringState(r.definition)
}
const hashOf = (def) => JSON.stringify(def)

afterEach(() => vi.restoreAllMocks())

describe('readingTurn', () => {
  it('T4: applies the sibling with no network call, as one step that Undo takes back to the same definition (mutants: call the model, skip history)', () => {
    const fetchSpy = vi.fn(() => { throw new Error('no request may leave the browser') })
    vi.stubGlobal('fetch', fetchSpy)
    const before = stateOf('open > close[1]')
    const r = readingsOf(before.working).find((x) => x.id === 'gap_reference')
    const out = readingTurn(before, r, 'prior_high', { gateCtx: GATE })
    expect(out.ok, out.message).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(out.state.revision).toBe(before.revision + 1)
    expect(readingsOf(out.state.working).find((x) => x.id === 'gap_reference').current.key).toBe('prior_high')
    expect(out.entries[0].lines[0]).toBe('Changed: gap measured from is now prior high (gap above the whole prior bar).')
    expect(hashOf(undo(out.state).working)).toBe(hashOf(before.working))
    vi.unstubAllGlobals()
  })

  it('T5: a sibling the engine refuses changes nothing and says so (mutant: ok:true on a refusal)', () => {
    const before = stateOf('open > close[1]')
    const r = readingsOf(before.working).find((x) => x.id === 'gap_reference')
    const broken = { ...r, choices: [{ key: 'prior_high', label: 'x', tree: { type: 'call', name: 'no_such_function_xyz', args: [] } }] }
    const out = readingTurn(before, broken, 'prior_high', { gateCtx: GATE })
    expect(out.ok).toBe(false)
    expect(out.state).toBe(null)
    expect(out.message).toBe("I couldn't build that reading, so nothing changed.")
  })

  it('a stale reading is refused as stale, never applied to the moved node', () => {
    const first = stateOf('open > close[1]')
    const r = readingsOf(first.working).find((x) => x.id === 'gap_reference')
    const moved = stateOf('open > low[1]')
    expect(readingTurn(moved, r, 'prior_high', { gateCtx: GATE })).toMatchObject({ ok: false, stale: true })
  })
})
