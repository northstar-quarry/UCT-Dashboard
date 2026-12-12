// (2026-12-12, canary edit_followup-001, both reps: "a run-on machine description of each output") an undo answers in ONE
// sentence naming what came back, read off the two versions.
import { describe, expect, it } from 'vitest'
import { applyTurn, newAuthoringState } from './authoringState'
import { goBackToTurn, undoTurn } from './authoringSession'

const CLOSE = { type: 'series', name: 'close' }
const ema = (n) => ({ type: 'call', name: 'ema', args: [CLOSE, { type: 'num', value: n }] })
const gateCtx = { symbol: 'AAPL', tf: 'D' }
function turn(state, ops) {
  const out = applyTurn(state, { contract: 'uct.authoring.patch/1', baseRevision: state.revision, disposition: 'change', ops, assumptions: [] }, { gateCtx })
  expect(out.result.status, JSON.stringify(out.result.errors)).toBe('applied')
  return out.state
}
const built = () => turn(newAuthoringState(), [{ op: 'create', name: 'Ribbon', placement: 'price', primary: 'a', outputs: [
  { key: 'a', label: 'EMA 10', tree: ema(10) }, { key: 'b', label: 'EMA 21', tree: ema(21) }, { key: 'c', label: 'EMA 34', tree: ema(34) }] }])
const said = (state) => { const e = undoTurn(state, gateCtx).entry; expect(e.lines).toHaveLength(1); return e.lines[0] }

describe('what an undo says', () => {
  it('THE FINDING: three lines edited, one sentence, no formula read aloud', () => {
    const s = turn(built(), [['a', 9], ['b', 20], ['c', 50]].map(([output, n]) => ({ op: 'set_output_tree', output, tree: ema(n) })))
    expect(said(s)).toBe('Undid the last change: EMA 10, EMA 21 and EMA 34 are back as they were, colours and settings included.')
  })
  it('only the line that changed is named, a colour alone counts', () => {
    expect(said(turn(built(), [{ op: 'set_style', output: 'c', color: '#ffffff' }])))
      .toBe('Undid the last change: EMA 34 is back as it was, colour and settings included.')
  })
  it('a line the change had added is gone, one it had removed is back', () => {
    const added = turn(built(), [{ op: 'add_output', key: 'd', label: 'EMA 100', tree: ema(100) }])
    expect(said(added)).toBe('Undid the last change: EMA 100 is gone again.')
    expect(said(turn(built(), [{ op: 'remove_output', output: 'b' }]))).toContain('EMA 21 is back as it was')
  })
  it('a change to no one line, and more than one step', () => {
    const s = turn(built(), [{ op: 'rename_definition', name: 'My ribbon' }])
    expect(said(s)).toBe('Undid the last change: the name “EMA 10 · EMA 21 +1” is back.')
    expect(said(turn(built(), [{ op: 'set_levels', values: [100] }]))).toBe('Undid the last change: the indicator is back as it was before.')
    const two = turn(s, [{ op: 'set_output_tree', output: 'a', tree: ema(5) }])
    expect(goBackToTurn(two, 1, gateCtx).entry.lines).toEqual(['Went back 2 changes: EMA 10 is back as it was, colour and settings included.'])
  })
  it('CONTROL: an undo to before the first build says the preview is cleared', () => {
    expect(undoTurn(built(), gateCtx).entry.lines).toEqual(['Undid the last change. The chart preview is cleared.'])
  })
})
