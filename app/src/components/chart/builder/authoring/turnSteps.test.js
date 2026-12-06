// (2026-12-06, coordinator ruling (a)) each turn that changed the indicator is a transcript card with "Go back to
// this", stored nowhere: a formula turn goes back to the step it left, a script turn is said again as the working one.
import { describe, it, expect } from 'vitest'
import { turnStepAction, WENT_BACK_TO_THIS_LINE } from './turnSteps'
import { currentScriptOf } from './workingScript'

const js = (source, name) => ({ role: 'uct', kind: 'script-js', jsScript: { source, name, runs: true }, said: 'Built.' })
const pine = (src) => ({ role: 'uct', kind: 'script', script: { pine: src, name: 'Z' }, said: 'Built.' })

describe('formula turns', () => {
  const state = { revision: 3, history: [{ revision: 1, working: { n: 1 } }, { revision: 2, working: { n: 2 } }] }
  const transcript = [
    { role: 'member', text: '21 ema' },
    { role: 'uct', kind: 'created', revision: 1 },
    { role: 'uct', kind: 'patched', revision: 2 },
    { role: 'uct', kind: 'patched', revision: 3 },
  ]
  it('an earlier turn goes back to the step it left', () => {
    expect(turnStepAction(transcript, 1, state)).toEqual({ kind: 'formula', historyIndex: 0 })
    expect(turnStepAction(transcript, 2, state)).toEqual({ kind: 'formula', historyIndex: 1 })
  })
  it('the current turn, a member entry, and an undone turn have no button', () => {
    expect(turnStepAction(transcript, 3, state)).toBeNull()
    expect(turnStepAction(transcript, 0, state)).toBeNull()
    expect(turnStepAction(transcript, 2, { revision: 5, history: [{ revision: 1, working: { n: 1 } }] })).toBeNull()
    // a snapshot with no indicator yet (before the first build) is never a step to go back to
    expect(turnStepAction(transcript, 1, { revision: 3, history: [{ revision: 1, working: null }] })).toBeNull()
  })
})

describe('script turns (JavaScript and Pine)', () => {
  it('an earlier JavaScript version is said again and becomes the working script', () => {
    const t = [js('A', 'v1'), { role: 'member', text: 'x' }, js('B', 'v2')]
    const act = turnStepAction(t, 0, null)
    expect(act.kind).toBe('script')
    expect(act.entry).toMatchObject({ kind: 'script-js', wentBack: true, backOf: 0, said: WENT_BACK_TO_THIS_LINE })
    expect(currentScriptOf([...t, act.entry]).source).toBe('A')
    expect(turnStepAction(t, 2, null)).toBeNull()
  })
  it('a Pine turn gets a step too', () => {
    const t = [pine('P1'), pine('P2')]
    expect(turnStepAction(t, 0, null).entry.script.pine).toBe('P1')
    expect(turnStepAction(t, 1, null)).toBeNull()
  })
})
