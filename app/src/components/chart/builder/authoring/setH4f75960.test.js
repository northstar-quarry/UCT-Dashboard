// 2026-12-07 diag Set H 4f75960 (the browser half; the door half: tests/test_diag_seth_4f75960.py).
// 2. A JavaScript companion beside a change was dropped by the client, so the next request carried no `script`.
// 3. Undo never empties a non-empty build.
// 5. A companion (an own-pane add) never displaces the member's script as the working script.
import { describe, expect, it } from 'vitest'
import { converseBody, secondIndicatorOf } from './converseClient'
import { currentScriptOf, scriptOfEntry } from './workingScript'
import { newAuthoringState, applyTurn } from './index'
import { undoTurn, NO_EARLIER_BUILD } from './authoringSession'
import { carriedScriptOf } from '../agentAuthoring'

const SOURCE = 'export default { outputs: { avg: { type: "line" } }, run(bar) { return { avg: bar.close } } }'
const ORIGINAL = 'export default { outputs: { rsi: { type: "line" } }, run(bar) { return { rsi: bar.close } } }'
const jsEntry = (jsScript) => ({ role: 'uct', kind: 'script-js', said: '', lines: [], jsScript })
const ctx = { showsScripts: true }

describe('2. a JavaScript companion beside a change rides back with the next turn', () => {
  const body = { disposition: 'change', second_indicator: { ok: true, turn: 'js', reply: 'The average, in its own indicator.',
    script: { source: SOURCE, name: 'Average', companion: true } } }
  it('the client keeps the JS companion and its mark', () => {
    const second = secondIndicatorOf(body).secondIndicator
    expect(second.turn).toBe('js')
    expect(second.script.source).toBe(SOURCE)
    expect(second.script.companion).toBe(true)
  })
  it('its entry is carried with the formula on the bench, on the dock and the draft paths', () => {
    const e = jsEntry({ source: SOURCE, name: 'Average', runs: true, companion: true })
    const transcript = [{ role: 'uct', kind: 'patched', lines: [] }, e]
    const bench = { working: { compute: { kind: 'ast', source: 'close' } } }
    const sent = converseBody({ message: 'make the average 55', state: bench, gateCtx: ctx, script: currentScriptOf(transcript) })
    expect(sent.script && sent.script.companion).toBe(true)
    expect(carriedScriptOf(bench, transcript).script.companion).toBe(true)
  })
  it('CONTROL: a Pine second indicator is kept as before', () => {
    const pine = { disposition: 'change', second_indicator: { ok: true, reply: '', script: { pine: '//@version=5\nindicator("x")\nplot(close)', name: 'x' } } }
    expect(secondIndicatorOf(pine).secondIndicator.turn).toBe('script')
  })
})

describe('3. Undo never empties a non-empty build', () => {
  const LINE = { op: 'create', name: 'Average', placement: 'price', outputs: [{ key: 'ema', tree: { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 10 }] } }] }
  const built = () => applyTurn(newAuthoringState(), { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: '', ops: [LINE] }, { gateCtx: {} }).state
  it('with a companion beside the bench, the step that would leave nothing is not taken', () => {
    const st = built()
    expect(st.working).toBeTruthy()
    const out = undoTurn(st, {}, { keepFirstBuild: true })
    expect(out.state.working).toBeTruthy()
    expect(out.entry.lines[0]).toBe(NO_EARLIER_BUILD)
  })
  it('the dock asks for it while a companion rides beside the bench', async () => {
    const src = (await import('../studio/useIndicatorConversation.js?raw')).default
    expect(src).toMatch(/undoTurn\(cur, gateCtx, \{ keepFirstBuild: companionBesideBench\(transcriptRef\.current\) \}\)/)
  })
  it('CONTROL: with no companion, the second Undo still goes back to before the build', () => {
    expect(undoTurn(built()).state.working).toBeNull()
    expect(undoTurn(newAuthoringState())).toBeNull()
  })
})

describe('5. a companion never displaces the member\'s script', () => {
  it('after an own-pane add, the original script is still the working script', () => {
    const original = jsEntry({ source: ORIGINAL, name: 'RSI', runs: true })
    const added = jsEntry({ source: SOURCE, name: 'Volume pane', runs: true, companion: true })
    expect(currentScriptOf([original, { role: 'member', text: 'add volume in its own pane' }, added]).source).toBe(ORIGINAL)
  })
  it('CONTROL: with no script before it, the companion is the working script (a formula on the bench)', () => {
    const added = jsEntry({ source: SOURCE, name: 'Average', runs: true, companion: true })
    expect(scriptOfEntry(added).companion).toBe(true)
    expect(currentScriptOf([{ role: 'uct', kind: 'patched', lines: [] }, added]).source).toBe(SOURCE)
  })
})
