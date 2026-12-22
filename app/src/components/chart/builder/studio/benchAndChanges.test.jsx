// Two things about the indicator being built (member-experience audit 2026-12-21):
//   item 23: after a follow-up, one line says what changed, read off the indicator before and after the turn;
//   item 22: a draft on the bench is asked about before a new indicator or Discard takes it, never lost silently.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch, applyTurn, openAuthoringState } from '../authoring/index'
import { definitionFromScript } from '../authoring/jsScriptAnswer'
import { whatChanged, changedLine, withWhatChanged, priorProgram, partsOf, CHANGED_MAX } from './whatChanged'
import { dockText, dockPlain } from './dockText'
import { benchChoice, startedOverNote, ASK_NEW, ASK_DISCARD } from './benchWords'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map((_, i) => (i % 40 === 0 ? 1 : 0)) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
const store = vi.hoisted(() => ({ saved: [] }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc, defId) => {
    store.saved.push(doc)
    return store.fail ? { ok: false, error: 'The store is not answering.' } : { ok: true, row: { def_id: defId || 'u_00000000b001', version: 1, rev: 1 } }
  }),
}))

import IndicatorStudio from './IndicatorStudio'

const C = 'uct.authoring.patch/1'
const GATE = { tf: 'D', symbol: 'AAPL' }
const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const env = (rev, ops) => ({ contract: C, baseRevision: rev, ops, assumptions: [] })
const built = (ops) => { const r = applyPatch(null, env(0, ops), { gateCtx: GATE }); expect(r.status, JSON.stringify(r.errors)).toBe('applied'); return r.definition }
const after = (def, ops) => {
  const st = openAuthoringState({ ...def, id: 'u_0a0b0c0d0e0f', version: 1 }, { defId: 'u_0a0b0c0d0e0f', version: 1 })
  const out = applyTurn(st, env(st.revision, ops), { gateCtx: GATE })
  expect(out.result.status, JSON.stringify(out.result.errors)).toBe('applied')
  return out.state.working
}
const ABOVE = built([{ op: 'create', name: 'Above the average', placement: 'price', outputs: [{ key: 'up', label: 'Above', tree: P('close > sma(close, 20)') }] }])
const JS = (inputs, outputs) => definitionFromScript({ source: 'indicator({})', name: 'Stop line' }, { name: 'Stop line', pane: 'price', inputs, outputs })

describe('what a follow-up changed, read off the indicator', () => {
  it('a number that changed is said with both values', () => {
    const d = whatChanged(ABOVE, after(ABOVE, [{ op: 'set_slot', slot: partsOf(ABOVE).settings[0].id, value: 50 }]))
    expect(d.settings.changed).toEqual([{ name: 'Days in the average', from: '20', to: '50' }])
    expect(d.settings.added).toEqual([])
    expect(d.outputs).toEqual({ added: [], removed: [] })
    expect(changedLine(d)).toBe('What changed: Days in the average is now 50 (it was 20).')
  })

  it('something new on the chart is named, with the setting it brought', () => {
    const d = whatChanged(ABOVE, after(ABOVE, [{ op: 'add_output', key: 'slow', label: 'Slow line', tree: P('sma(close, 200)') }]))
    expect(d.outputs.added).toEqual(['SMA 200'])                              // the engine's own name for what it draws
    expect(d.settings.added).toEqual([{ name: 'Days in the average', value: '200' }])
    expect(d.settings.changed).toEqual([])                                   // the 20 that was there is not "changed"
    expect(changedLine(d)).toBe('What changed: New setting: Days in the average (200). Now also draws SMA 200.')
  })

  it('something no longer drawn is named, with the setting that went with it', () => {
    const two = after(ABOVE, [{ op: 'add_output', key: 'slow', label: 'Slow line', tree: P('sma(close, 200)') }])
    const d = whatChanged(two, ABOVE)
    expect(d.outputs.removed).toEqual(['SMA 200'])
    expect(d.settings.removed).toEqual([{ name: 'Days in the average' }])
    expect(changedLine(d)).toBe('What changed: Setting removed: Days in the average. No longer draws SMA 200.')
  })

  it('a condition added beside the rule does not report the numbers it moved as changed', () => {
    const more = after(ABOVE, [{ op: 'add_clause', output: 'up', join: 'and', tree: P('volume > 2 * sma(volume, 50)') }])
    const d = whatChanged(ABOVE, more)
    expect(d.settings.changed).toEqual([])
    expect(d.settings.removed).toEqual([])
    expect(d.settings.added.map((s) => s.value).sort()).toEqual(['2', '50'])
    expect(changedLine(d)).not.toMatch(/it was 20/)
  })

  it('CONTROL nothing of these three kinds differs: nothing is said, never "nothing changed"', () => {
    expect(whatChanged(ABOVE, ABOVE)).toBeNull()
    const flipped = after(ABOVE, [{ op: 'set_output_tree', output: 'up', tree: P('close < sma(close, 20)') }])
    expect(whatChanged(ABOVE, flipped)).toBeNull()                             // the rule turned round: not ours to word
    expect(changedLine(null)).toBe('')
    expect(changedLine({ settings: { changed: [], added: [], removed: [] }, outputs: { added: [], removed: [] } })).toBe('')
    expect(changedLine('What changed: everything')).toBe('')
  })

  it('CONTROL two different kinds of indicator are not compared, and a missing one is not either', () => {
    const js = JS({ len: { type: 'int', label: 'Length', default: 14 } }, { stop: { type: 'line', label: 'Stop' } })
    expect(whatChanged(ABOVE, js)).toBeNull()
    expect(whatChanged(null, ABOVE)).toBeNull()
    expect(whatChanged(ABOVE, undefined)).toBeNull()
  })

  it('a JavaScript indicator written again: its declared settings and what it draws are compared by their own keys', () => {
    const was = JS({ len: { type: 'int', label: 'Length', default: 14 }, mult: { type: 'float', label: 'Multiple', default: 2 }, tint: { type: 'color', label: 'Colour', default: '#ff0000' } },
      { stop: { type: 'line', label: 'Stop' } })
    const now = JS({ len: { type: 'int', label: 'Length', default: 21 }, show: { type: 'bool', label: 'Show the label', default: true }, tint: { type: 'color', label: 'Colour', default: '#00ff00' } },
      { stop: { type: 'line', label: 'Stop' }, target: { type: 'line', label: 'Target' } })
    const d = whatChanged(was, now)
    expect(d.settings.changed).toEqual([{ name: 'Length', from: '14', to: '21' }])
    expect(d.settings.added).toEqual([{ name: 'Show the label', value: 'on' }])
    expect(d.settings.removed).toEqual([{ name: 'Multiple' }])
    expect(d.outputs).toEqual({ added: ['Target'], removed: [] })
    // a colour has no value a member reads: its change is not said
    expect(JSON.stringify(d)).not.toMatch(/Colour|#00ff00/)
    expect(changedLine(d)).toBe('What changed: Length is now 21 (it was 14). New setting: Show the label (on). Setting removed: Multiple. Now also draws Target.')
  })

  it('a long list names the first few and counts the rest', () => {
    const many = { settings: { changed: [], added: Array.from({ length: CHANGED_MAX + 3 }, (_, i) => ({ name: `S${i}`, value: String(i) })), removed: [] }, outputs: { added: [], removed: [] } }
    expect(changedLine(many)).toMatch(/New setting: S4 \(4\)\. And 3 more\.$/)
  })
})

describe('which turns carry the line', () => {
  const after50 = after(ABOVE, [{ op: 'set_slot', slot: partsOf(ABOVE).settings[0].id, value: 50 }])
  const turn = (entry, working = after50) => ({ ok: true, changed: true, state: { working }, entries: [entry] })

  it('a change made by asking carries it; the first build, a settings field and an answer do not', () => {
    const asked = withWhatChanged(turn({ role: 'uct', kind: 'patched', revision: 2 }), { before: ABOVE })
    expect(changedLine(asked.entries[0].changed)).toBe('What changed: Days in the average is now 50 (it was 20).')
    for (const e of [{ role: 'uct', kind: 'created' }, { role: 'uct', kind: 'patched', bySetting: true }, { role: 'uct', kind: 'answer' }, { role: 'member', text: 'x' }]) {
      expect(withWhatChanged(turn(e), { before: ABOVE }).entries[0]).toBe(e)
    }
    expect(withWhatChanged(turn({ role: 'uct', kind: 'patched' }), { before: null }).entries[0].changed).toBeUndefined()
    expect(withWhatChanged(null, {})).toBeNull()
  })

  it('a program written again from the one before it carries it; a companion beside the bench does not', () => {
    const was = JS({ len: { type: 'int', label: 'Length', default: 14 } }, { stop: { type: 'line', label: 'Stop' } })
    const now = JS({ len: { type: 'int', label: 'Length', default: 21 } }, { stop: { type: 'line', label: 'Stop' } })
    const e = (extra = {}) => ({ role: 'uct', kind: 'script-js', said: 'Done.', jsScript: { source: 'b', runs: true, definition: now, ...extra } })
    expect(changedLine(withWhatChanged(turn(e(), null), { priorJs: was }).entries[0].changed)).toBe('What changed: Length is now 21 (it was 14).')
    expect(withWhatChanged(turn(e({ companion: true }), null), { priorJs: was }).entries[0].changed).toBeUndefined()
    expect(withWhatChanged(turn(e({ runs: false }), null), { priorJs: was }).entries[0].changed).toBeUndefined()
    expect(withWhatChanged(turn(e(), null), { priorJs: null }).entries[0].changed).toBeUndefined()
  })

  it('the program before is the conversation\'s own entry for that very source, else the saved one that was opened', () => {
    const def = JS({}, { stop: { type: 'line', label: 'Stop' } })
    const list = [{ role: 'uct', kind: 'script-js', jsScript: { source: 'A', definition: def } }, { role: 'member', text: 'x' }]
    expect(priorProgram(list, { lane: 'js', source: 'A' })).toBe(def)
    expect(priorProgram(list, { lane: 'js', source: 'B' })).toBeNull()
    expect(priorProgram(list, { lane: 'pine', source: 'A' })).toBeNull()
    const saved = { ...def, compute: { ...def.compute, source: 'S' } }
    expect(priorProgram([], { lane: 'js', source: 'S' }, saved)).toBe(saved)
    expect(priorProgram([], null, saved)).toBeNull()
  })

  it('the dock text and the plain reading of an entry both carry the line, under the reply', () => {
    const diff = whatChanged(ABOVE, after50)
    const entry = { role: 'uct', kind: 'patched', said: 'It now uses the 50-day average.', lines: [], changed: diff }
    expect(dockText(entry).changed).toBe('What changed: Days in the average is now 50 (it was 20).')
    expect(dockPlain(entry).split('\n')).toEqual(['It now uses the 50-day average.', 'What changed: Days in the average is now 50 (it was 20).'])
    // CONTROL an entry with none, and a kind that never shows one
    expect(dockText({ role: 'uct', kind: 'patched', said: 'Done.', lines: [] }).changed).toBe('')
    expect(dockText({ role: 'uct', kind: 'answer', lines: ['x'], changed: diff }).changed).toBe('')
  })
})

describe('the words of the choice', () => {
  it('starting a new one over a draft: keep working is first, keeping it comes before throwing it away', () => {
    const c = benchChoice(ASK_NEW, { name: 'Above the average', canAdd: true, canSave: true })
    expect(c.question).toBe('“Above the average” is still a draft: it is not on your chart and not saved. A new indicator takes its place here. What should happen to this one?')
    expect(c.options.map((o) => [o.id, o.label])).toEqual([
      ['keep', 'Keep working on this one'],
      ['add', 'Add this one to my chart, then start a new one'],
      ['discard', 'Throw this one away and start a new one'],
    ])
    expect(c.options.filter((o) => !o.keeps).map((o) => o.id)).toEqual(['discard'])
  })

  it('where no chart can take it, it can still be saved; where it cannot be kept yet, the reason is said', () => {
    expect(benchChoice(ASK_NEW, { name: 'X', canAdd: false, canSave: true }).options.map((o) => o.id)).toEqual(['keep', 'save', 'discard'])
    const stuck = benchChoice(ASK_NEW, { name: 'X', canAdd: false, canSave: false, needsTick: true })
    expect(stuck.options.map((o) => o.id)).toEqual(['keep', 'discard'])
    expect(stuck.note).toBe('To keep this one, tick the box on its card first.')
    expect(benchChoice(ASK_NEW, { name: 'X', canAdd: true, canSave: true, needsTick: false }).note).toBe('')
  })

  it('Discard asks once, and keeping it is the first answer', () => {
    const c = benchChoice(ASK_DISCARD, { name: 'Above the average' })
    expect(c.question).toBe('Throw away “Above the average”? It is not saved, so it cannot be brought back.')
    expect(c.options.map((o) => [o.id, o.label])).toEqual([['keep', 'Keep it'], ['discard', 'Throw it away']])
    expect(benchChoice(ASK_DISCARD, {}).question).toBe('Throw away this indicator? It is not saved, so it cannot be brought back.')
  })

  it('the new conversation is told what became of the last indicator', () => {
    expect(startedOverNote('add', { name: 'A' })).toBe('“A” is on your chart and saved to My Indicators. This is a new indicator.')
    expect(startedOverNote('save', { name: 'A' })).toBe('“A” is saved to My Indicators. Add it to a chart from Indicators whenever you want it. This is a new indicator.')
    expect(startedOverNote('discard', { name: 'A' })).toBe('“A” was thrown away. This is a new indicator.')
    // a save that could not put it on the chart says so, in the receipt's own words
    expect(startedOverNote('add', { name: 'A', receipt: { items: [{ kind: 'definition', ok: true, text: 'Saved.' }, { kind: 'chart', ok: false, text: 'It could not be added to the chart.' }] } }))
      .toBe('“A” was saved to My Indicators. It could not be added to the chart. This is a new indicator.')
  })

  it('no emoji and no browser dialog words in any of it', () => {
    const all = [benchChoice(ASK_NEW, { name: 'A', canAdd: true }), benchChoice(ASK_NEW, { name: 'A', canSave: true }), benchChoice(ASK_DISCARD, { name: 'A' })]
      .flatMap((c) => [c.question, c.note, ...c.options.map((o) => o.label)]).join(' ')
    expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u)
    expect(all).not.toMatch(/\bOK\b|\bCancel\b/)
  })
})

// ─── the real studio ───
// (the engine names a build after its maths: this is the name the card shows for `close > sma(close, 20)`)
const NAME = 'Close above SMA 20'
const CREATE = (n) => ({ ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [],
  reply: `Built it on the price chart: it marks days that close above the ${n}-day average.`,
  envelope: { contract: C, disposition: 'change', ops: [{ op: 'create', name: 'Above the average', placement: 'price', primary: 'up',
    outputs: [{ key: 'up', label: 'Above', tree: P(`close > sma(close, ${n})`) }] }], assumptions: [] } })
const EDIT = (state) => ({ ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [],
  reply: 'The average is now 50 days.',
  envelope: { contract: C, disposition: 'change', ops: [{ op: 'set_slot', slot: partsOf(state.working).settings[0].id, value: 50 }], assumptions: [] } })

function bars(n = 300) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10 + (i % 7), volume: 100 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
function mount(extra = {}) {
  const sent = []
  const converse = vi.fn(async ({ message, state }) => {
    sent.push(message)
    const r = /50/.test(message) ? EDIT(state) : CREATE(/second/.test(message) ? 10 : 20)
    return { ...r, envelope: { ...r.envelope, baseRevision: state ? state.revision : 0 } }
  })
  const onClose = vi.fn()
  const onChange = vi.fn()
  render(<IndicatorStudio settings={mergeChartSettings({})} onChange={onChange} sym="AAPL" tf="D" onPreview={() => {}} onClose={onClose}
    converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />)
  return { sent, converse, onClose, onChange }
}
async function say(text) {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}
const answer = async (id) => {
  const b = screen.getAllByTestId('create-indicator-bench-answer').find((x) => x.getAttribute('data-answer') === id)
  await act(async () => { fireEvent.click(b) })
  await act(async () => {})
}

afterEach(() => { cleanup(); registry.clearUserDefinitions(); store.saved.length = 0; store.fail = false; window.sessionStorage.clear() })

describe('in the studio: after a follow-up', () => {
  it('the reply is followed by what changed; the first build has no such line', async () => {
    mount()
    await say('mark days above the average')
    expect(screen.queryByTestId('create-indicator-what-changed')).toBeNull()
    await say('make it 50')
    const lines = screen.getAllByTestId('create-indicator-what-changed')
    expect(lines).toHaveLength(1)
    expect(lines[0].textContent).toBe('What changed: Days in the average is now 50 (it was 20).')
    expect(lines[0].closest('li').textContent).toContain('The average is now 50 days.')
  })
})

describe('in the studio: a second indicator while one is on the bench', () => {
  it('nothing is offered before anything is built, and nothing is asked', () => {
    mount()
    expect(screen.queryByTestId('create-indicator-start-new')).toBeNull()
    expect(screen.queryByTestId('create-indicator-bench-choice')).toBeNull()
  })

  it('"Start a new indicator" asks first; keep working changes nothing', async () => {
    const { onClose } = mount()
    await say('mark days above the average')
    fireEvent.click(screen.getByTestId('create-indicator-start-new'))
    const q = screen.getByTestId('create-indicator-bench-choice')
    expect(q.getAttribute('role')).toBe('alertdialog')
    expect(within(q).getByTestId('create-indicator-bench-question').textContent).toMatch(/^“Close above SMA 20” is still a draft/)
    expect(document.activeElement.getAttribute('data-answer')).toBe('keep')
    await answer('keep')
    expect(screen.queryByTestId('create-indicator-bench-choice')).toBeNull()
    expect(screen.getByTestId('create-indicator-name').textContent).toBe(NAME)
    expect(store.saved).toHaveLength(0)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('"Add this one to my chart, then start a new one" saves it, adds it, and the dock is a new conversation that says so', async () => {
    const { onClose, onChange, sent } = mount()
    await say('mark days above the average')
    const lineage = screen.getByTestId('create-indicator').getAttribute('data-lineage')
    fireEvent.click(screen.getByTestId('create-indicator-start-new'))
    await answer('add')
    expect(store.saved).toHaveLength(1)
    expect(store.saved[0].meta.name).toBe(NAME)
    expect(onChange).toHaveBeenCalled()                                         // the chart got it
    expect(onClose).not.toHaveBeenCalled()                                      // and the dock stayed open
    expect(screen.getByTestId('create-indicator-started-over').textContent).toBe('“Close above SMA 20” is on your chart and saved to My Indicators. This is a new indicator.')
    expect(screen.queryByTestId('create-indicator-readback')).toBeNull()
    expect(screen.queryByTestId('create-indicator-log')).toBeNull()
    expect(screen.getByTestId('create-indicator-intro')).toBeTruthy()
    expect(screen.getByTestId('create-indicator').getAttribute('data-lineage')).not.toBe(lineage)
    // the next message builds a NEW indicator: nothing of the first is on the bench it is sent with
    await say('a second one')
    expect(sent.at(-1)).toBe('a second one')
    expect(screen.getByTestId('create-indicator').getAttribute('data-revision')).toBe('1')
  })

  it('a save that does not happen starts nothing over: the draft stays and the conversation says why', async () => {
    store.fail = true
    mount()
    await say('mark days above the average')
    fireEvent.click(screen.getByTestId('create-indicator-start-new'))
    await answer('add')
    expect(screen.queryByTestId('create-indicator-started-over')).toBeNull()
    expect(screen.getByTestId('create-indicator-name').textContent).toBe(NAME)
    expect(screen.queryByTestId('create-indicator-bench-choice')).toBeNull()
  })

  it('"Throw this one away and start a new one" saves nothing and says what happened', async () => {
    const { onClose } = mount()
    await say('mark days above the average')
    fireEvent.click(screen.getByTestId('create-indicator-start-new'))
    await answer('discard')
    expect(store.saved).toHaveLength(0)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('create-indicator-started-over').textContent).toBe('“Close above SMA 20” was thrown away. This is a new indicator.')
    expect(screen.queryByTestId('create-indicator-readback')).toBeNull()
  })

  it('where no chart can be changed, the draft can be saved to My Indicators instead', async () => {
    mount({ onChange: null })
    await say('mark days above the average')
    fireEvent.click(screen.getByTestId('create-indicator-start-new'))
    expect(screen.getAllByTestId('create-indicator-bench-answer').map((b) => b.getAttribute('data-answer'))).toEqual(['keep', 'save', 'discard'])
    await answer('save')
    expect(store.saved).toHaveLength(1)
    expect(screen.getByTestId('create-indicator-started-over').textContent).toMatch(/^“Close above SMA 20” is saved to My Indicators\./)
  })
})

describe('in the studio: Discard', () => {
  it('with something built it asks; "Keep it" keeps the draft and the dock', async () => {
    const { onClose } = mount()
    await say('mark days above the average')
    fireEvent.click(screen.getByTestId('create-indicator-cancel'))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('create-indicator-bench-question').textContent).toBe('Throw away “Close above SMA 20”? It is not saved, so it cannot be brought back.')
    await answer('keep')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('create-indicator-name').textContent).toBe(NAME)
  })

  it('"Throw it away" discards and closes, as Discard always did', async () => {
    const { onClose } = mount()
    await say('mark days above the average')
    fireEvent.click(screen.getByTestId('create-indicator-cancel'))
    await answer('discard')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(store.saved).toHaveLength(0)
  })

  it('CONTROL with nothing built it closes at once, with no question', () => {
    const { onClose } = mount()
    fireEvent.click(screen.getByTestId('create-indicator-cancel'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('create-indicator-bench-choice')).toBeNull()
  })

  it('Escape on the question is "keep"', async () => {
    const { onClose } = mount()
    await say('mark days above the average')
    fireEvent.click(screen.getByTestId('create-indicator-cancel'))
    fireEvent.keyDown(screen.getByTestId('create-indicator-bench-choice'), { key: 'Escape' })
    expect(screen.queryByTestId('create-indicator-bench-choice')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})
