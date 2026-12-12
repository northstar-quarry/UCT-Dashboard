// ⭐⭐ THE WORKING SCRIPT (2026-12-02): a follow-up after a script answer, and a SAVED script indicator opened in the
// conversation, carry the script to the door so its script lane EDITS it (gaps 1 and 2 of the 36ca97db57 audit).
// Pure units: the carrier read off the transcript, the wire body, the repair resends, "undo" with no call, the
// opened entry, the editability verdict, and the save as a new version of the same indicator.
import { describe, it, expect, vi } from 'vitest'
import {
  currentScriptOf, scriptOfDefinition, scriptCarrierBlock, scriptUndoEntry, isUndoAsk, asVersionOf,
  WENT_BACK_LINE, NO_EARLIER_SCRIPT_LINE, NEW_INDICATOR_KIND, NEW_INDICATOR_LINE, endsTheScript, editsSavedPine,
} from './workingScript'
import { converseBody, snippetOf, scriptRefusalBlock, transcriptSnippets } from './converseClient'
import { initialConversationState, initialTranscript, openedEntry, localTurn, modelTurn } from './authoringSession'
import { newAuthoringState } from '../authoring'
import { conversationEditability } from './memberWords'
import { storeScriptDefinition } from '../conversationSave'
import { definitionFromScript } from './jsScriptAnswer'

const PINE = '//@version=5\nindicator("Sum")\nvar float s = 0.0\ns := s + close\nplot(s, title="Sum")\n'
const PINE2 = PINE.replace('close', 'open')
const JS = 'export default function run(bars) { return bars.map((b) => b.close) }'
const pineEntry = (pine, extra = {}) => ({ id: 2, role: 'uct', kind: 'script', script: { pine, name: 'Sum' }, said: 'Wrote it.', ...extra })
const jsEntry = (source) => ({ id: 3, role: 'uct', kind: 'script-js', jsScript: { source, name: 'Closes' }, said: 'Wrote the JS.' })
const RUNTIME_DEF = {
  id: 'u_00000000r001', version: 3, schemaVersion: 1,
  meta: { name: 'Bar By Bar Sum', lane: 'runtime', runtimeLanguage: 'pine' },
  placement: { target: 'pane' },
  compute: { kind: 'runtime', fn: 'runtime:u_00000000r001', rev: 1, source: PINE, outputs: { value: 0 } },
  plots: [{ key: 'value', label: 'Sum', style: 'line' }],
}
const JS_DEF = { id: 'u_00000000j001', version: 1, meta: { name: 'Closes' }, compute: { kind: 'script', source: JS } }
const SHOWS = { showsScripts: true }

describe('the carrier: the working script of a conversation', () => {
  it('is the newest script entry (Pine or JS), with its lane, source and name', () => {
    expect(currentScriptOf([{ role: 'member', text: 'a zigzag' }, pineEntry(PINE)])).toEqual({ lane: 'pine', source: PINE, name: 'Sum' })
    expect(currentScriptOf([pineEntry(PINE), jsEntry(JS)])).toEqual({ lane: 'js', source: JS, name: 'Closes' })
  })
  it('ends when a formula is built, changed or undone after it', () => {
    for (const kind of ['created', 'patched', 'undo']) {
      expect(currentScriptOf([pineEntry(PINE), { role: 'uct', kind }])).toBeNull()
    }
    // an answer or a member line after it does not end it
    expect(currentScriptOf([pineEntry(PINE), { role: 'uct', kind: 'answer', reply: 'x' }, { role: 'member', text: 'y' }])).not.toBeNull()
  })
  it('a saved script definition is a carrier; a formula definition is not', () => {
    expect(scriptOfDefinition(RUNTIME_DEF)).toEqual({ lane: 'pine', source: PINE, name: 'Bar By Bar Sum' })
    expect(scriptOfDefinition(JS_DEF)).toEqual({ lane: 'js', source: JS, name: 'Closes' })
    expect(scriptOfDefinition({ compute: { kind: 'ast', source: 'sma(close, 20)' } })).toBeNull()
    expect(scriptCarrierBlock({ lane: 'python', source: 'x' })).toBeNull()
  })
})

describe('the wire: body.script and the snippets', () => {
  const state = newAuthoringState()
  it('goes with a turn from a window that shows scripts, while no formula is on the bench', () => {
    const script = { lane: 'pine', source: PINE, name: 'Sum' }
    expect(converseBody({ message: 'make it 8%', state, gateCtx: SHOWS, script }).script).toEqual(script)
    expect(converseBody({ message: 'make it 8%', state, gateCtx: {}, script }).script).toBeUndefined()
    expect(converseBody({ message: 'make it 8%', state: { ...state, working: { id: 'x' } }, gateCtx: SHOWS, script }).script).toBeUndefined()
    expect(converseBody({ message: 'make it 8%', state, gateCtx: SHOWS }).script).toBeUndefined()
  })
  it('the source is never shortened on the client (the server refuses an oversize one by name)', () => {
    const big = 'x'.repeat(70000)
    expect(converseBody({ message: 'm', state, gateCtx: SHOWS, script: { lane: 'js', source: big } }).script.source).toHaveLength(70000)
  })
  it('a script answer\'s own words (`said`) are its snippet; a formula change\'s `said` stays out', () => {
    expect(snippetOf(pineEntry(PINE)).text).toBe('Wrote it.')
    expect(snippetOf(jsEntry(JS)).text).toBe('Wrote the JS.')
    expect(snippetOf({ role: 'uct', kind: 'patched', said: 'Changed it.', lines: [] }).text).toBe('')
  })
  it('a JavaScript sandbox refusal goes back in its own shape', () => {
    expect(scriptRefusalBlock({ lane: 'js', source: JS, errors: ['boom'], round: 1 })).toEqual({ lane: 'js', source: JS, errors: ['boom'], round: 1 })
    expect(scriptRefusalBlock({ lane: 'js', source: JS, errors: [] })).toBeNull()
  })
})

describe('modelTurn sends the working script on the turn and on every repair', () => {
  it('the first call and the Pine repair both carry it', async () => {
    const script = { lane: 'pine', source: PINE, name: 'Sum' }
    const converse = vi.fn(async ({ scriptRefusal }) => (scriptRefusal
      ? { ok: true, disposition: 'answer', reply: 'gave up', turn: 'noop', notUnderstood: [], unavailable: [] }
      : { ok: true, disposition: 'answer', turn: 'script', reply: 'Changed it.', notUnderstood: [], unavailable: [],
        script: { pine: PINE2, name: 'Sum', errors: [] } }))
    const checkScript = vi.fn(async () => ({ runs: false, attaches: false, state: 'refused', lane: 'host', headline: 'Does not run', withheld: [], notes: [], errors: ['line 3: no'] }))
    await modelTurn(newAuthoringState(), () => newAuthoringState(), 'use the open', { gateCtx: SHOWS, converse, script, checkScript })
    expect(converse.mock.calls[0][0].script).toEqual(script)
    const repairs = converse.mock.calls.filter((c) => c[0].scriptRefusal)
    expect(repairs.length).toBeGreaterThan(0)
    for (const [args] of repairs) expect(args.script).toEqual(script)
  })
  it('with no working script nothing extra goes', async () => {
    const converse = vi.fn(async () => ({ ok: true, disposition: 'answer', reply: 'ok', notUnderstood: [], unavailable: [] }))
    await modelTurn(newAuthoringState(), () => newAuthoringState(), 'hi', { converse })
    expect('script' in converse.mock.calls[0][0]).toBe(false)
  })
})

describe('"undo" about a script: answered here, with no call', () => {
  it('goes back to the version before, which becomes the working script', () => {
    const t = [pineEntry(PINE), { role: 'member', text: 'use the open' }, pineEntry(PINE2, { id: 4 })]
    const r = localTurn(newAuthoringState(), 'undo', { transcript: t })
    expect(r.ok).toBe(true)
    expect(r.entries[0]).toMatchObject({ kind: 'script', said: WENT_BACK_LINE, wentBack: true })
    expect(currentScriptOf([...t, r.entries[0]]).source).toBe(PINE)
  })
  it('with no earlier version, says so and changes nothing', () => {
    const r = localTurn(newAuthoringState(), 'revert it', { transcript: [pineEntry(PINE)] })
    expect(r.ok).toBe(false)
    expect(r.entries[0]).toMatchObject({ kind: 'answer', reply: NO_EARLIER_SCRIPT_LINE })
  })
  it('"undo the 5% and use 8%" is an edit, not an undo; a formula on the bench is not a script undo', () => {
    expect(isUndoAsk('undo the 5% and use 8% instead')).toBe(false)
    expect(localTurn(newAuthoringState(), 'undo the 5% and use 8% instead', { transcript: [pineEntry(PINE)] })).toBeNull()
    expect(scriptUndoEntry([{ role: 'uct', kind: 'created' }])).toBeNull()
  })
})

describe('a SAVED script indicator opens as the working script', () => {
  const open = { def: RUNTIME_DEF, defId: 'u_00000000r001', version: 3 }
  it('is editable by asking', () => {
    expect(conversationEditability(RUNTIME_DEF)).toMatchObject({ editable: true, script: true })
    expect(conversationEditability(JS_DEF)).toMatchObject({ editable: true, script: true })
  })
  it('nothing is on the bench, the ids say which indicator, and the opened entry carries the script', () => {
    const st = initialConversationState(null, open)
    expect(st.working).toBeFalsy()
    expect(st).toMatchObject({ defId: 'u_00000000r001', baseVersion: 3 })
    const entry = openedEntry(open)
    expect(entry.carried).toEqual({ lane: 'pine', source: PINE, name: 'Bar By Bar Sum' })
    expect(currentScriptOf(initialTranscript(null, open))).toEqual(entry.carried)
  })
  it('the changed program is the NEXT VERSION of the same indicator', () => {
    const v = asVersionOf({ id: 'u_new', version: 1, compute: { kind: 'script', fn: 'script:u_new', source: JS } }, { defId: 'u_00000000j001', version: 1 })
    expect(v).toMatchObject({ id: 'u_00000000j001', version: 2, compute: { fn: 'script:u_00000000j001', source: JS } })
  })
  it('saves as a revision of that id (with its base version), and a moved-on store is a conflict', async () => {
    const meta = { name: 'Stop line', pane: 'price', inputs: {}, outputs: { stop: { type: 'line', label: 'Stop', color: '#f23645' } } }
    const made = definitionFromScript({ source: "indicator({ name: 'x', pane: 'price', outputs: { stop: { type: 'line' } }, compute() { return { stop: 1 } } })", name: 'Stop line' }, meta, { id: 'u_aaaaaaaaaaaa' })
    const def = asVersionOf(made, { defId: 'u_00000000r001', version: 3 })
    const save = vi.fn(async () => ({ ok: true, row: { def_id: 'u_00000000r001', version: 4, rev: 2 } }))
    const r = await storeScriptDefinition(def, { save, defId: 'u_00000000r001', baseVersion: 3 })
    expect(r.ok).toBe(true)
    expect(r.created).toBe(false)
    expect(r.storedDoc).toMatchObject({ id: 'u_00000000r001', version: 4 })
    expect(save).toHaveBeenCalledWith(def, 'u_00000000r001', null, { baseVersion: 3 })
    const conflicted = await storeScriptDefinition(def, { save: async () => ({ ok: false, conflict: true, error: 'moved' }), defId: 'u_00000000r001', baseVersion: 3 })
    expect(conflicted).toMatchObject({ ok: false, stage: 'conflict' })
    const fresh = vi.fn(async () => ({ ok: true, row: { def_id: 'u_x', version: 1 } }))
    expect((await storeScriptDefinition(def, { save: fresh })).created).toBe(true)
    expect(fresh).toHaveBeenCalledWith(def, null, null, null)
  })
})

describe('the dev-set follow-ups (2026-12-02, paraphrased): the next turn carries the SAME script', () => {
  // (each reached the door as an empty view plus the check line alone, and was answered from its own words)
  const ZIGZAG = '//@version=5\nindicator("ZigZag 5%", overlay=true)\ndev = input.float(5.0, "Deviation %")\nplot(close)\n'
  const VWAP_JS = "indicator({ name: 'Session VWAP', pane: 'price', outputs: { vwap: { type: 'line' } }, compute(bar) { return { vwap: bar.close } } })"
  it('after a Pine zigzag answer, "make it 8 percent" goes with the zigzag and the answer\'s words', () => {
    const t = [{ role: 'member', text: 'draw a 5% zigzag' },
      { id: 1, role: 'uct', kind: 'script', script: { pine: ZIGZAG, name: 'ZigZag 5%' }, said: 'A zigzag turning on 5% moves.', lines: ['Passed the script check'] }]
    const body = converseBody({ message: 'make it 8 percent', state: newAuthoringState(), gateCtx: SHOWS,
      snippets: transcriptSnippets(t), script: currentScriptOf(t) })
    expect(body.script).toEqual({ lane: 'pine', source: ZIGZAG, name: 'ZigZag 5%' })
    expect(JSON.stringify(body.snippets)).toMatch(/A zigzag turning on 5% moves\./)
  })
  it('after a JavaScript answer, a band follow-up goes with that program', () => {
    const t = [{ role: 'member', text: 'a session vwap' },
      { id: 1, role: 'uct', kind: 'script-js', jsScript: { source: VWAP_JS, name: 'Session VWAP', runs: true }, said: 'A session VWAP.', lines: ['Runs on this chart.'] }]
    const body = converseBody({ message: 'add a band around the vwap', state: newAuthoringState(), gateCtx: SHOWS,
      snippets: transcriptSnippets(t), script: currentScriptOf(t) })
    expect(body.script).toEqual({ lane: 'js', source: VWAP_JS, name: 'Session VWAP' })
  })
})

// ─── review of #3762 ───

describe('the carrier ends when the conversation moves on (review of #3762, H1)', () => {
  it('a built-in offered, an offer settled, a question, a reading flipped, a setting set, or "start a new indicator"', () => {
    for (const kind of ['offer', 'question', 'flip', 'setting', NEW_INDICATOR_KIND]) {
      expect(currentScriptOf([pineEntry(PINE), { role: 'uct', kind }])).toBeNull()
    }
    // an answer that OFFERED a built-in ends it too; a plain answer (a reply about the script) does not
    expect(currentScriptOf([pineEntry(PINE), { role: 'uct', kind: 'answer', reply: 'RSI is built in.', offer: { defId: 'rsi' } }])).toBeNull()
    expect(currentScriptOf([pineEntry(PINE), { role: 'uct', kind: 'answer', reply: 'It turns on a 5% move.' }]).source).toBe(PINE)
    expect(endsTheScript({ role: 'member', kind: 'offer' })).toBe(false)
  })
  it('a script written after the move is the carrier again', () => {
    expect(currentScriptOf([pineEntry(PINE), { role: 'uct', kind: NEW_INDICATOR_KIND }, pineEntry(PINE2, { id: 5 })]).source).toBe(PINE2)
  })
  it('the next turn after "start a new indicator" goes with no script', () => {
    const t = [pineEntry(PINE), { role: 'uct', kind: NEW_INDICATOR_KIND, lines: [NEW_INDICATOR_LINE] }]
    const body = converseBody({ message: 'now build an EMA 9/21 cross', state: newAuthoringState(), gateCtx: SHOWS,
      snippets: transcriptSnippets(t), script: currentScriptOf(t) })
    expect(body.script).toBeUndefined()
  })
})

describe('"undo" about a script is a stack, not a toggle (review of #3762, L4)', () => {
  const A = PINE
  const B = PINE.replace('close', 'open')
  const C = PINE.replace('close', 'high')
  const undoOnce = (t) => { const e = scriptUndoEntry(t); return [...t, { id: t.length, ...e }] }
  it('A, B, C then "undo" three times reaches A, then says there is nothing earlier', () => {
    let t = [pineEntry(A, { id: 0 }), pineEntry(B, { id: 1 }), pineEntry(C, { id: 2 })]
    t = undoOnce(t)
    expect(currentScriptOf(t).source).toBe(B)
    t = undoOnce(t)
    expect(currentScriptOf(t).source).toBe(A)
    const last = scriptUndoEntry(t)
    expect(last).toMatchObject({ kind: 'answer', reply: NO_EARLIER_SCRIPT_LINE })
    expect(currentScriptOf(t).source).toBe(A)
  })
  it('a change made after going back is undone to the version it changed', () => {
    let t = [pineEntry(A, { id: 0 }), pineEntry(B, { id: 1 }), pineEntry(C, { id: 2 })]
    t = undoOnce(t)                                           // back to B
    t = [...t, pineEntry(PINE.replace('close', 'low'), { id: t.length })]   // B changed to D
    t = undoOnce(t)
    expect(currentScriptOf(t).source).toBe(B)
    t = undoOnce(t)
    expect(currentScriptOf(t).source).toBe(A)
  })
})

describe('Pine written while changing a saved script opens as its next version only for a saved PINE script (L10)', () => {
  it('a runtime (Pine) row rides along; a JavaScript row, or no row, does not', () => {
    const row = { def_id: 'u_00000000r001' }
    expect(editsSavedPine({ def: RUNTIME_DEF }, row)).toBe(true)
    expect(editsSavedPine({ def: JS_DEF }, row)).toBe(false)
    expect(editsSavedPine({ def: RUNTIME_DEF }, null)).toBe(false)
    expect(editsSavedPine(null, row)).toBe(false)
  })
})

describe('(2026-12-12) a companion rides with the formula it was split from', () => {
  const comp = { role: 'uct', kind: 'script-js', said: 's', jsScript: { source: 'indicator({})', name: 'Slope', runs: true, companion: true } }
  const own = { role: 'uct', kind: 'script-js', said: 's', jsScript: { source: 'indicator({ a: 1 })', name: 'Old', runs: true } }
  const uct = (kind) => ({ role: 'uct', kind, lines: [] })
  it.each([
    ['right after the move', [uct('created'), uct('patched'), comp], 'Slope'],
    ['after an Undo', [uct('created'), uct('patched'), comp, uct('undo')], 'Slope'],
    ['after later edits of the formula', [uct('created'), uct('patched'), comp, uct('patched'), uct('setting')], 'Slope'],
    ['CONTROL: never into another indicator', [uct('created'), comp, uct('created'), uct('patched')], null],
    ['CONTROL: a script the formula replaced stays ended', [own, uct('created'), uct('patched')], null],
  ])('%s', (_n, entries, name) => {
    const s = currentScriptOf(entries)
    expect(s ? s.name : null).toBe(name)
  })
})
