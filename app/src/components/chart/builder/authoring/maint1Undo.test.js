// 2026-12-08 maint1 (1): consecutive Undo presses with a companion beside the bench agree with each other.
// The flag that keeps the first build is held from the conversation, never re-read from the latest script per press.
import { describe, expect, it } from 'vitest'
import { companionBesideBench, currentScriptOf } from './workingScript'
import { newAuthoringState, applyTurn } from './index'
import { undoTurn, NO_EARLIER_BUILD } from './authoringSession'

const SOURCE = 'export default { outputs: { avg: { type: "line" } }, run(bar) { return { avg: bar.close } } }'
const LINE = { op: 'create', name: 'Average', placement: 'price', outputs: [{ key: 'ema', tree: { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 10 }] } }] }
const built = () => applyTurn(newAuthoringState(), { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: '', ops: [LINE] }, { gateCtx: {} }).state
const companion = { role: 'uct', kind: 'script-js', said: '', lines: [], jsScript: { source: SOURCE, name: 'Average', runs: true, companion: true } }

/** The dock's press, as `useIndicatorConversation.undo` does it: the flag from the conversation, the entry appended. */
function press(st, transcript) {
  const out = undoTurn(st, {}, { keepFirstBuild: companionBesideBench(transcript) })
  return { st: out.state, transcript: [...transcript, out.entry], out }
}

describe('maint1 1. two Undo presses with a companion beside the bench agree', () => {
  it('press 2 refuses the same step press 1 refused: the preview is never emptied', () => {
    let st = built()
    let transcript = [{ role: 'uct', kind: 'patched', lines: [] }, companion]
    const a = press(st, transcript)
    const b = press(a.st, [...a.transcript, { role: 'uct', kind: 'answer', lines: ['ok'] }])
    expect(a.out.entry.lines[0]).toBe(NO_EARLIER_BUILD)
    expect(b.out.entry.lines[0]).toBe(NO_EARLIER_BUILD)
    expect(b.st.working).toBeTruthy()
  })
  it('the flag holds after the companion is no longer the latest script', () => {
    const transcript = [companion, { role: 'uct', kind: 'undo', lines: [NO_EARLIER_BUILD] }, { role: 'uct', kind: 'answer', lines: [] }]
    expect(companionBesideBench(transcript)).toBe(true)
  })
  it('CONTROL: no companion, the build is emptied and the reply SAYS the preview is cleared', () => {
    const out = undoTurn(built(), {}, { keepFirstBuild: companionBesideBench([{ role: 'uct', kind: 'patched', lines: [] }]) })
    expect(out.state.working).toBeNull()
    expect(out.entry.lines.join(' ')).toMatch(/preview is cleared/)
    expect(currentScriptOf([])).toBeNull()
  })
})
