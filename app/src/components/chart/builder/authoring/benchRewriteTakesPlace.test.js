// ⭐⭐ (2026-12-22, rig idea M009: 5 of 8 runs graded "the old stop still draws" / "added as a second indicator")
// A SCRIPT THE DOOR WROTE IN THE FORMULA'S PLACE TAKES THAT PLACE. A member with a formula on the bench asks for a change
// a formula cannot hold; the door writes the whole indicator again as a script (`replaces_bench`). The flag only chose
// what later follow-ups edit, so the formula went on drawing beside its replacement. Now a script that RAN is the one
// indicator on the bench (one Undo step, the formula the step before); one that did not run changes nothing.
// The sandbox is the browser's: here `settleJs` says what it found (our own fixtures; the door is a stub).
import { describe, expect, it, vi } from 'vitest'

const sandbox = vi.hoisted(() => ({ runs: true }))
vi.mock('./jsScriptAnswer', async (orig) => {
  const real = await orig()
  return { ...real, settleJs: vi.fn(async (res) => {
    const s = res.script
    const marks = { ...(s.replacesBench ? { replacesBench: true } : {}), ...(s.companion ? { companion: true } : {}) }
    if (!sandbox.runs) {
      return { definition: null, entry: { role: 'uct', kind: 'script-js', said: res.reply, lines: ['The chart could not run this indicator: boom'],
        jsScript: { source: s.source, name: s.name, runs: false, ...marks } } }
    }
    const definition = real.definitionFromScript({ source: s.source, name: s.name, reply: res.reply },
      { name: s.name, pane: 'price', inputs: {}, outputs: { stop: { type: 'line', label: 'Stop' } } })
    return { definition, entry: { role: 'uct', kind: 'script-js', said: res.reply, lines: ['Runs on this chart.'],
      jsScript: { source: s.source, name: s.name, runs: true, definition, ...marks } } }
  }) }
})

import { newAuthoringState, applyTurn } from './index'
import { scriptTakesBench, steppedAside } from './authoringState'
import { modelTurn, undoTurn, localTurn, goBackToTurn, benchAfterScript, originalBehind, ORIGINAL_BACK_LINE } from './authoringSession'
import { converseBody } from './converseClient'
import { currentScriptOf } from './workingScript'
import { turnStepAction } from './turnSteps'

const SOURCE = "indicator({ name: 'ATR stop', pane: 'price', outputs: { stop: { type: 'line' } }, compute() { return { stop: 1 } } })"
const EDITED = SOURCE.replace('stop: 1', 'stop: 2')
const LINE = { op: 'create', name: 'Trailing stop', placement: 'price', outputs: [{ key: 'stop', tree: { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 10 }] } }] }
const ctx = { tf: 'D', symbol: 'AAPL', showsScripts: true }
const built = () => applyTurn(newAuthoringState(), { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: '', ops: [LINE] }, { gateCtx: ctx }).state
const jsAnswer = (marks = {}, source = SOURCE) => vi.fn(async () => ({ ok: true, turn: 'js', disposition: 'answer', reply: 'Written again as a script.',
  script: { source, name: 'ATR stop', ...marks }, notUnderstood: [], unavailable: [] }))
const created = (st) => ({ id: 0, role: 'uct', kind: 'created', revision: st.revision, lines: [] })
const asked = { id: 1, role: 'member', text: 'make the stop two ATRs' }
/** One turn on `before`, and the conversation after it (what the dock's `take` leaves). */
async function turn(before, transcript, converse, words = 'make the stop two ATRs') {
  const out = await modelTurn(before, () => before, words, { gateCtx: ctx, converse, script: before.working ? null : currentScriptOf(transcript) })
  return { out, state: out.state || before, transcript: [...transcript, { role: 'member', text: words }, ...out.entries].map((e, id) => ({ ...e, id })) }
}
/** What this conversation draws: the formula on the bench, else the newest script that runs (`IndicatorStudio`). */
function drawn(state, transcript) {
  if (state.working) return [state.working]
  const js = [...transcript].reverse().find((e) => e && e.kind === 'script-js')
  return js && js.jsScript.runs && js.jsScript.definition ? [js.jsScript.definition] : []
}

describe('a script written in the formula\'s place takes it', () => {
  it('THE CASE: one indicator is drawn, and it is the script; the formula is the step before', async () => {
    sandbox.runs = true
    const before = built()
    const after = await turn(before, [created(before)], jsAnswer({ replacesBench: true }))
    expect(after.out.ok).toBe(true)
    expect(after.out.changed).toBe(true)
    expect(after.state.working).toBeNull()
    expect(after.state.revision).toBe(before.revision + 1)
    expect(steppedAside(after.state)).toBe(before.working)               // the same object: nothing was thrown away
    const shown = drawn(after.state, after.transcript)
    expect(shown).toHaveLength(1)
    expect(shown[0].compute.kind).toBe('script')
    expect(shown[0].compute.source).toBe(SOURCE)
    expect(originalBehind(after.state, after.transcript)).toBe(true)
  })

  it('Undo brings the original back and the script is no longer drawn or changed', async () => {
    sandbox.runs = true
    const before = built()
    const after = await turn(before, [created(before)], jsAnswer({ replacesBench: true }))
    const back = undoTurn(after.state, ctx)
    expect(back.state.working).toBe(before.working)
    expect(back.entry.lines).toEqual([ORIGINAL_BACK_LINE])
    const transcript = [...after.transcript, back.entry]
    expect(drawn(back.state, transcript)).toEqual([before.working])
    expect(currentScriptOf(transcript)).toBeNull()
    expect(steppedAside(back.state)).toBeNull()
  })

  it('a typed "undo" does the same, here, with no call', async () => {
    sandbox.runs = true
    const before = built()
    const after = await turn(before, [created(before)], jsAnswer({ replacesBench: true }))
    const local = localTurn(after.state, 'undo', { gateCtx: ctx, transcript: after.transcript })
    expect(local.ok).toBe(true)
    expect(local.state.working).toBe(before.working)
    expect(local.entries[0].lines).toEqual([ORIGINAL_BACK_LINE])
  })

  it('"Go back to this" on the original\'s card and the History step reach it too', async () => {
    sandbox.runs = true
    const before = built()
    const after = await turn(before, [created(before)], jsAnswer({ replacesBench: true }))
    const act = turnStepAction(after.transcript, 0, after.state)
    expect(act && act.kind).toBe('formula')
    expect(goBackToTurn(after.state, act.historyIndex, ctx).state.working).toBe(before.working)
  })

  it('a replacement the chart could not run keeps the original, still drawn', async () => {
    sandbox.runs = false
    const before = built()
    const converse = jsAnswer({ replacesBench: true })
    const after = await turn(before, [created(before)], converse)
    expect(after.out.ok).toBe(false)
    expect(after.out.state).toBeNull()
    expect(after.out.changed).toBe(false)
    expect(drawn(after.state, after.transcript)).toEqual([before.working])
    expect(steppedAside(after.state)).toBeNull()
    sandbox.runs = true
  })

  it('CONTROL: a script without the mark stays beside the formula, as before', async () => {
    sandbox.runs = true
    const before = built()
    const plain = await turn(before, [created(before)], jsAnswer())
    expect(plain.out.state).toBeNull()
    expect(plain.out.changed).toBe(false)
    expect(plain.state.working).toBe(before.working)
    const companion = await turn(before, [created(before)], jsAnswer({ companion: true }))
    expect(companion.out.state).toBeNull()
    expect(companion.state.working).toBe(before.working)
  })

  it('CONTROL: an answer for a bench that moved on meanwhile takes nothing', async () => {
    sandbox.runs = true
    const before = built()
    const moved = scriptTakesBench(before)                                // any other revision
    const out = await modelTurn(before, () => ({ ...before, revision: before.revision + 3 }), 'x', { gateCtx: ctx, converse: jsAnswer({ replacesBench: true }) })
    expect(out.state).toBeNull()
    expect(benchAfterScript(before, moved, { definition: {}, entry: { jsScript: { runs: true, replacesBench: true } } })).toBeNull()
  })

  it('follow-ups still change the script: it goes with the next turn, and its edit stays the one drawn', async () => {
    sandbox.runs = true
    const before = built()
    const after = await turn(before, [created(before), asked], jsAnswer({ replacesBench: true }))
    const carried = currentScriptOf(after.transcript)
    expect(carried).toMatchObject({ lane: 'js', source: SOURCE, replacesBench: true })
    const body = converseBody({ message: 'make it 3 ATRs', state: after.state, gateCtx: ctx, script: carried })
    expect(body.script).toMatchObject({ lane: 'js', source: SOURCE, replaces_bench: true })
    expect('working' in body).toBe(false)                                 // no formula goes with it: the script is the indicator
    const converse = jsAnswer({}, EDITED)
    const next = await turn(after.state, after.transcript, converse, 'make it 3 ATRs')
    expect(converse.mock.calls[0][0].script).toMatchObject({ lane: 'js', source: SOURCE })
    expect(next.out.state).toBeNull()                                     // the bench was already the script's
    const shown = drawn(next.state, next.transcript)
    expect(shown).toHaveLength(1)
    expect(shown[0].compute.source).toBe(EDITED)
    // and "undo" then goes back one script version first, and to the formula after that
    expect(originalBehind(next.state, next.transcript)).toBe(true)        // read off the bench: the edit carries no mark
    const one = localTurn(next.state, 'undo', { gateCtx: ctx, transcript: next.transcript })
    expect(one.state).toBeNull()
    expect(one.entries[0].jsScript.source).toBe(SOURCE)
    const two = localTurn(next.state, 'undo', { gateCtx: ctx, transcript: [...next.transcript, one.entries[0]] })
    expect(two.state.working).toBe(before.working)
  })
})

describe('the state step itself', () => {
  it('is one applied step that Undo takes back exactly, and identity with nothing on the bench', () => {
    const before = built()
    const taken = scriptTakesBench(before)
    expect(taken.history).toHaveLength(before.history.length + 1)
    expect(taken.defId).toBe(before.defId)
    expect(taken.base).toBe(before.base)
    const empty = newAuthoringState()
    expect(scriptTakesBench(empty)).toBe(empty)
    expect(steppedAside(empty)).toBeNull()
    expect(steppedAside(before)).toBeNull()
    // an Undo past the first build empties the stack: no formula stands behind an empty bench then
    expect(steppedAside(undoTurn(before, ctx).state)).toBeNull()
  })
})
