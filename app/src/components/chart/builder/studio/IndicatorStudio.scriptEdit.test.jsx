// ⭐⭐ (2026-12-02) A SAVED SCRIPT INDICATOR, CHANGED BY ASKING (gap 2 of the 36ca97db57 audit), in jsdom with the real
// studio: opened from its saved row, the composer is ENABLED (no "cannot edit" notice), the opened entry carries the
// script, and the member's words go to the door WITH that script, so its script lane edits it. The door is a stub.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'
import { addInstance } from '../../engine/instanceControls'

vi.mock('../inspect/markCompute', () => {
  const compute = () => ({ outputs: [] })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
const store = vi.hoisted(() => ({ calls: [] }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc, defId, _x, opts) => {
    store.calls.push({ doc, defId, opts })
    return { ok: true, row: { def_id: defId || 'u_00000000n001', version: defId ? 2 : 1, rev: 2 } }
  }),
  fetchDefinitionHistory: vi.fn(async () => ({ ok: true, versions: [] })),
}))

// the sandbox is the browser's; here it says the program runs (its definition is the real one built from it)
vi.mock('../authoring/jsScriptAnswer', async (orig) => {
  const real = await orig()
  return { ...real, settleJs: vi.fn(async (res) => {
    const definition = real.definitionFromScript({ source: res.script.source, name: res.script.name, reply: res.reply }, JS_META)
    return { definition, entry: { role: 'uct', kind: 'script-js', said: res.reply, lines: ['Runs on this chart.'],
      jsScript: { source: res.script.source, name: res.script.name, runs: true, definition,
        ...(res.script.companion ? { companion: true } : {}) } } }
  }) }
})

import IndicatorStudio from './IndicatorStudio'
import { saveUserDefinition } from '../../../../hooks/useUserDefinitions'
import { definitionFromScript } from '../authoring/jsScriptAnswer'
import { modelTurn, initialConversationState } from '../authoring/authoringSession'
import { NEW_INDICATOR_LINE } from '../authoring/workingScript'
import { resetScriptLaneForTests, SCRIPT_LANE_PATH, SCRIPT_LANE_CLOSED_NOTE } from './scriptLane'

const PINE = '//@version=5\nindicator("Sum")\nvar float s = 0.0\ns := s + close\nplot(s, title="Sum")\n'
const RUNTIME_ROW = {
  def_id: 'u_00000000r001', version: 3,
  definition: {
    id: 'u_00000000r001', version: 3, schemaVersion: 1,
    meta: { name: 'Bar By Bar Sum', lane: 'runtime', runtimeLanguage: 'pine' },
    placement: { target: 'pane' },
    compute: { kind: 'runtime', fn: 'runtime:u_00000000r001', rev: 1, source: PINE, outputs: { value: 0 } },
    plots: [{ key: 'value', label: 'Sum', style: 'line' }],
  },
}

const JS_META = { name: 'Stop line', pane: 'price', inputs: {}, outputs: { stop: { type: 'line', label: 'Stop', color: '#f23645' } } }
const jsSource = (n) => `indicator({ name: 'Stop line', pane: 'price', outputs: { stop: { type: 'line' } }, compute() { return { stop: ${n} } } })`

function bars(n = 60) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
function mount(extra = {}) {
  const converse = vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'noop', reply: 'Nothing in the script changed.', notUnderstood: [], unavailable: [] }))
  const view = render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
      converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />,
  )
  return { converse, ...view }
}

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = '' })

describe('a saved Pine-runtime indicator opened in the conversation', () => {
  it('the composer is enabled and there is no "cannot edit" notice', () => {
    mount({ editRow: RUNTIME_ROW })
    expect(screen.queryByTestId('create-indicator-not-editable')).toBeNull()
    expect(screen.getByTestId('create-indicator-input').disabled).toBe(false)
  })
  it('a follow-up goes to the door with the saved script as the working script', async () => {
    const { converse } = mount({ editRow: RUNTIME_ROW })
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'make the line orange' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    expect(converse).toHaveBeenCalledTimes(1)
    const args = converse.mock.calls[0][0]
    expect(args.message).toBe('make the line orange')
    expect(args.script).toEqual({ lane: 'pine', source: PINE, name: 'Bar By Bar Sum' })
    expect(args.state.working).toBeFalsy()
  })
  it('"undo" with no earlier version answers here, with no call', async () => {
    const { converse } = mount({ editRow: RUNTIME_ROW })
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'undo' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    expect(converse).not.toHaveBeenCalled()
    expect(document.body.textContent).toMatch(/no earlier version of this script/)
  })
})

// ⭐⭐ (2026-12-12, the real window) "write it in Pine" on a saved JavaScript indicator offered "save as version 2" and saved a second
// indicator over it. A Pine answer is the next version of a Pine indicator only.
describe('a Pine answer to a saved indicator', () => {
  const PINE_ANSWER = '//@version=5\nindicator("Stop line", overlay=true)\nplot(ta.sma(close, 20), "Stop")\n'
  let opened = []
  const answered = async (editRow) => {
    opened = []
    const converse = vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'script', reply: 'The same line in Pine.',
      script: { pine: PINE_ANSWER, name: 'Stop line', round: 1 }, notUnderstood: [], unavailable: [] }))
    mount({ editRow, converse, onOpenScript: (o) => { opened.push(o) } })
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'write it in Pine' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    return screen.findByTestId('create-indicator-open-script')
  }
  it('a JavaScript one: the window is told which indicator it can take the place of, and the code can be copied', async () => {
    const def = definitionFromScript({ source: jsSource(1), name: 'Stop line' }, JS_META, { id: 'u_00000000j001' })
    const button = await answered({ def_id: 'u_00000000j001', version: 1, definition: { ...def, id: 'u_00000000j001', version: 1 } })
    expect(button.textContent).toBe('Open it to put it on my chart')
    expect(screen.getByTestId('create-indicator-pine-beside').textContent).toMatch(/take your JavaScript indicator’s place, or be added as its own/)
    expect(screen.getByTestId('create-indicator-copy-script').textContent).toBe('Copy code')
    fireEvent.click(button)
    expect(opened).toEqual([{ pine: PINE_ANSWER, replaces: { defId: 'u_00000000j001', name: 'Stop line' } }])
  })
  it('CONTROL: a Pine one is saved as its next version, with no such line', async () => {
    const button = await answered(RUNTIME_ROW)
    expect(button.textContent).toMatch(/^Open it to save as version \d+$/)
    expect(screen.queryByTestId('create-indicator-pine-beside')).toBeNull()
    fireEvent.click(button)
    expect(opened[0].replaces).toBeUndefined()
  })
})

describe('a saved JavaScript indicator, reopened and changed by asking', () => {
  const jsRow = () => {
    const def = definitionFromScript({ source: jsSource(1), name: 'Stop line' }, JS_META, { id: 'u_00000000j001' })
    return { def_id: 'u_00000000j001', version: 1, definition: { ...def, id: 'u_00000000j001', version: 1 } }
  }
  it('opens editable, the follow-up carries its program, and the answer saves as version 2 of the SAME indicator', async () => {
    store.calls.length = 0
    const row = jsRow()
    const onClose = vi.fn()
    const converse = vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'js', reply: 'Moved the stop to 2.',
      script: { source: jsSource(2), name: 'Stop line' }, notUnderstood: [], unavailable: [] }))
    mount({ editRow: row, converse, onClose })
    expect(screen.queryByTestId('create-indicator-not-editable')).toBeNull()
    expect(screen.getByTestId('create-indicator-input').disabled).toBe(false)
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'move the stop to 2' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    expect(converse.mock.calls[0][0].script).toEqual({ lane: 'js', source: jsSource(1), name: 'Stop line' })
    const save = await screen.findByTestId('create-indicator-standin-save-version')
    expect(save.textContent).toBe('Save as version 2')
    await act(async () => { fireEvent.click(save) })
    expect(store.calls).toHaveLength(1)
    expect(store.calls[0].defId).toBe('u_00000000j001')
    expect(store.calls[0].opts).toEqual({ baseVersion: 1 })
    expect(store.calls[0].doc).toMatchObject({ id: 'u_00000000j001', compute: { kind: 'script', source: jsSource(2) } })
    expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ receipt: expect.anything() }))
  })
})

describe('NV1 a saved program being changed', () => {
  it('is drawn in place of the saved one, with this chart\u2019s own settings', async () => {
    const LEN = { len: { type: 'int', default: 20, min: 1, max: 99, label: 'Length' }, wide: { type: 'float', default: 2, min: 0, max: 9, label: 'Width' } }
    const def = definitionFromScript({ source: jsSource(1), name: 'Stop line' }, { ...JS_META, inputs: LEN }, { id: 'u_00000000a001' })
    expect(registry.installUserDefinitions([def]).errors).toEqual([])
    const settings = addInstance(mergeChartSettings({}), def.id, registry)
    settings.indicatorInstances = settings.indicatorInstances.map((i) => (i.defId === def.id ? { ...i, inputs: { len: 50, wide: 2 } } : i))
    const was = { ...JS_META.inputs }; Object.assign(JS_META.inputs, { ...LEN, wide: { ...LEN.wide, default: 3 } })
    const onPreview = vi.fn()
    mount({ settings, onPreview, editRow: { def_id: def.id, version: 1, definition: { ...def, version: 1 } },
      converse: vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'js', reply: 'Moved.', script: { source: jsSource(2), name: 'Stop line' }, notUnderstood: [], unavailable: [] })) })
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'move the stop to 2' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) }); await act(async () => {})
    for (const k of Object.keys(JS_META.inputs)) delete JS_META.inputs[k]; Object.assign(JS_META.inputs, was)
    const [inst, opts] = onPreview.mock.calls.filter(([i]) => i).pop()
    expect(opts).toEqual({ replaces: def.id })
    expect(inst.inputs).toEqual({ len: 50, wide: 3 })
  })
})

describe('"Add to chart" on a new JavaScript indicator', () => {
  async function built(onClose = vi.fn(), extra = {}) {
    mount({ converse: vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'js', reply: 'Draws the stop.',
      script: { source: jsSource(1), name: 'Stop line' }, notUnderstood: [], unavailable: [] })), onClose, ...extra })
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'draw my stop' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    return screen.findByTestId('create-indicator-standin-add')
  }
  it('says it is adding while the save runs, and pressing again saves nothing more', async () => {
    let finish
    saveUserDefinition.mockImplementationOnce(() => new Promise((r) => { finish = r }))
    saveUserDefinition.mockClear()
    const onClose = vi.fn()
    const add = await built(onClose)
    await act(async () => { fireEvent.click(add); fireEvent.click(add) })
    expect(add.textContent).toBe('Adding...')
    expect(add.disabled).toBe(true)
    await act(async () => { fireEvent.click(add) })
    expect(saveUserDefinition).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ ok: true, row: { def_id: 'u_00000000n002', version: 1, rev: 1 } }) })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
  it('a save the store refuses says why, not "try again", and opens the list to delete from', async () => {
    saveUserDefinition.mockImplementationOnce(async () => ({ ok: false, status: 400,
      error: 'You have 50 saved indicators, and your plan keeps at most 50. Delete one under Your indicators, then save again.' }))
    const onOpenLibrary = vi.fn()
    const add = await built(vi.fn(), { onOpenLibrary })
    await act(async () => { fireEvent.click(add) })
    expect(screen.getByRole('alert').textContent).toBe('It was not saved: You have 50 saved indicators, and your plan keeps at most 50. Delete one under Your indicators, then save again.')
    fireEvent.click(screen.getByTestId('create-indicator-open-yours'))
    expect(onOpenLibrary).toHaveBeenCalledTimes(1)
  })
  it('a save that fails says so and can be pressed again', async () => {
    saveUserDefinition.mockImplementationOnce(async () => { throw new Error('offline') })
    const add = await built()
    await act(async () => { fireEvent.click(add) })
    expect(screen.getByRole('alert').textContent).toMatch(/could not be saved just now, so nothing was added/)
    expect([add.textContent, add.disabled]).toEqual(['Add to chart', false])
  })
})

// ─── review of #3762 ───

const jsAnswer = (n) => ({ ok: true, disposition: 'answer', turn: 'js', reply: `Draws the stop at ${n}.`,
  script: { source: jsSource(n), name: 'Stop line' }, notUnderstood: [], unavailable: [] })
async function send(words) {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: words } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}
function laneAnswers(open) {
  resetScriptLaneForTests()
  const fetchFn = vi.fn(async (url) => (String(url) === SCRIPT_LANE_PATH
    ? { ok: true, json: async () => ({ open }) } : { ok: true, json: async () => ({}) }))
  vi.stubGlobal('fetch', fetchFn)
  return fetchFn
}

describe('"Start a new indicator" drops the working script (H1)', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetScriptLaneForTests() })
  it('after a script answer the next turn carries it; after "Start a new indicator" it does not', async () => {
    laneAnswers(true)
    const converse = vi.fn(async () => jsAnswer(1))
    mount({ converse, onOpenScript: () => {} })
    expect(screen.queryByTestId('create-indicator-start-new')).toBeNull()        // no script yet
    await send('a stop line at 1')
    await send('move it to 2')
    expect(converse.mock.calls[1][0].script).toEqual({ lane: 'js', source: jsSource(1), name: 'Stop line' })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-start-new')) })
    expect(document.body.textContent).toContain(NEW_INDICATOR_LINE)
    expect(screen.queryByTestId('create-indicator-start-new')).toBeNull()        // nothing left to drop
    await send('now build an EMA 9/21 cross')
    expect(converse.mock.calls[2][0].script).toBeUndefined()
  })
  it('CONTROL: changing a SAVED script offers no "Start a new indicator" (its save is that indicator\'s version)', () => {
    laneAnswers(true)
    mount({ editRow: RUNTIME_ROW, onOpenScript: () => {} })
    expect(screen.queryByTestId('create-indicator-start-new')).toBeNull()
  })
})

describe('the script lane closed to this account is said up front (L11)', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetScriptLaneForTests() })
  it('closed: the note is beside the composer before the member asks', async () => {
    const fetchFn = laneAnswers(false)
    mount({ editRow: RUNTIME_ROW, onOpenScript: () => {} })
    const note = await screen.findByTestId('create-indicator-script-lane-closed')
    expect(note.textContent).toBe(SCRIPT_LANE_CLOSED_NOTE)
    expect(fetchFn).toHaveBeenCalledWith(SCRIPT_LANE_PATH, expect.objectContaining({ credentials: 'include' }))
  })
  it('CONTROLS: open, unreadable, or no script in the conversation: no note', async () => {
    laneAnswers(true)
    mount({ editRow: RUNTIME_ROW, onOpenScript: () => {} })
    await act(async () => {})
    expect(screen.queryByTestId('create-indicator-script-lane-closed')).toBeNull()
    cleanup()
    resetScriptLaneForTests()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })))
    mount({ editRow: RUNTIME_ROW, onOpenScript: () => {} })
    await act(async () => {})
    expect(screen.queryByTestId('create-indicator-script-lane-closed')).toBeNull()
    cleanup()
    const fetchFn = laneAnswers(false)
    mount({ onOpenScript: () => {} })
    await act(async () => {})
    expect(screen.queryByTestId('create-indicator-script-lane-closed')).toBeNull()
    expect(fetchFn).not.toHaveBeenCalledWith(SCRIPT_LANE_PATH, expect.anything())
  })
})

describe('(2026-12-12, canary multi_part-008) an indicator written beside the one being built', () => {
  const PATCH = 'uct.authoring.patch/1'
  const sma = (n) => ({ type: 'call', name: 'sma', args: [{ type: 'series', name: 'close' }, { type: 'num', value: n }] })
  const answer = (rev, ops, reply, more = {}) => ({ ok: true, disposition: 'change', turn: 'patch', reply, notUnderstood: [], unavailable: [],
    envelope: { contract: PATCH, baseRevision: rev, disposition: 'change', ops, reply }, ...more })
  const built = answer(0, [{ op: 'create', name: 'Two lines', placement: 'pane', primary: 'a',
    outputs: [{ key: 'a', label: 'Fast', tree: sma(5) }, { key: 'b', label: 'Slow', tree: sma(20) }] }], 'Two averages.')
  const moved = (companion) => answer(1, [{ op: 'remove_output', output: 'b' }], 'I took "Slow" out.', { secondIndicator: {
    ok: true, turn: 'js', disposition: 'answer', reply: 'Slow, on its own scale.',
    script: { source: jsSource(3), name: 'Stop line', ...(companion ? { companion: true } : {}) } } })
  const send = async (words) => {
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: words } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
  }

  it('can be added while the bench stays open, once, and the next turn still carries it', async () => {
    store.calls.length = 0
    const onClose = vi.fn()
    const onChange = vi.fn()
    const converse = vi.fn().mockResolvedValueOnce(built).mockResolvedValueOnce(moved(true))
      .mockResolvedValue({ ok: true, disposition: 'answer', turn: 'noop', reply: 'Nothing changed.', notUnderstood: [], unavailable: [] })
    mount({ converse, onClose, onChange })
    await send('two averages')
    await send('put the slow one on its own scale')
    const add = await screen.findByTestId('create-indicator-beside-add')
    await act(async () => { fireEvent.click(add) })
    await act(async () => {})
    expect(store.calls).toHaveLength(1)
    expect(store.calls[0].doc).toMatchObject({ compute: { kind: 'script', source: jsSource(3) } })
    expect(onChange).toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()                                   // the draft and the chat stay
    expect(screen.queryByTestId('create-indicator-beside-add')).toBeNull()   // never added twice
    expect(screen.getByTestId('create-indicator-standin').textContent).toContain('It is on your chart now')
    await send('make the slow line red')
    expect(converse.mock.calls[2][0].script).toMatchObject({ lane: 'js', source: jsSource(3), companion: true })
  })

  it('CONTROL: a script that is no companion is not offered beside the bench', async () => {
    const converse = vi.fn().mockResolvedValueOnce(built).mockResolvedValueOnce(moved(false))
    mount({ converse })
    await send('two averages')
    await send('put the slow one on its own scale')
    expect(await screen.findByTestId('create-indicator-standin')).toBeTruthy()
    expect(screen.queryByTestId('create-indicator-beside-add')).toBeNull()
  })
})

// ⭐⭐ (2026-12-12) the door takes "mark the gaps" as a change of the member's script, and they could have meant a new one: one quiet way
// out that keeps BOTH. The old script comes back first, so nothing is lost whatever the new build answers.
describe('"Make this a separate indicator instead"', () => {
  const js = (n, extra = {}, script = {}) => ({ ok: true, disposition: 'answer', turn: 'js', reply: `Version ${n}.`,
    script: { source: jsSource(n), name: 'Stop line', ...script }, notUnderstood: [], unavailable: [], ...extra })
  const say = async (text) => {
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
  }
  const press = async () => { await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-make-separate')) }); await act(async () => {}) }
  const answers = (...list) => { let i = 0; return vi.fn(async () => list[Math.min(i++, list.length - 1)]) }

  it('puts the script back, sends the same words with nothing carried, and offers the new one beside it', async () => {
    const converse = answers(js(1), js(2, { couldBeNew: true }), js(9, {}, { companion: true }))
    mount({ converse })
    await say('draw my stop'); await say('mark the gaps')
    expect(converse.mock.calls[1][0].script.source).toBe(jsSource(1))
    await press()
    const sent = converse.mock.calls[2][0]
    expect(sent).toMatchObject({ message: 'mark the gaps', asNew: true, snippets: [] })
    expect(sent.script).toBeUndefined()
    // both stand: the old script drawn and addable, the new one addable on its own
    expect(screen.getAllByTestId('create-indicator-standin-add')).toHaveLength(1)
    expect(screen.getByTestId('create-indicator-beside-add').textContent).toBe('Add to chart')
    // and the next message is about the old one, as it was, with its first request (by now older than the recent turns)
    await say('make it dashed')
    expect(converse.mock.calls[3][0].script).toEqual({ lane: 'js', source: jsSource(1), name: 'Stop line', asked: ['draw my stop'] })
  })
  it('on a saved indicator the new one is stored as its own, never as the next version', async () => {
    store.calls.length = 0
    const def = definitionFromScript({ source: jsSource(1), name: 'Stop line' }, JS_META, { id: 'u_00000000j001' })
    mount({ editRow: { def_id: 'u_00000000j001', version: 1, definition: { ...def, id: 'u_00000000j001', version: 1 } },
      converse: answers(js(2, { couldBeNew: true }), js(9, {}, { companion: true })) })
    await say('mark the gaps'); await press()
    expect(screen.queryByTestId('create-indicator-standin-save-version')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-beside-add')) })
    expect(store.calls).toHaveLength(1)
    expect(store.calls[0].defId).toBeFalsy()
    expect(store.calls[0].doc.compute.source).toBe(jsSource(9))
  })
  it('NV2 ⛔ a separate indicator never takes the saved one\u2019s place on the chart', async () => {
    const def = definitionFromScript({ source: jsSource(1), name: 'Stop line' }, JS_META, { id: 'u_00000000j001' })
    const onPreview = vi.fn()
    mount({ onPreview, editRow: { def_id: 'u_00000000j001', version: 1, definition: { ...def, id: 'u_00000000j001', version: 1 } },
      converse: answers(js(9, {}, { companion: true })) })
    await say('a second one')
    expect(onPreview.mock.calls.filter(([, o]) => o && o.replaces)).toEqual([])
  })
  it('a new build that fails leaves the old script as it was', async () => {
    const converse = answers(js(1), js(2, { couldBeNew: true }), { ok: false, gate: 'converse:js-rounds', reason: 'It could not be built.', notUnderstood: [], unavailable: [] }, js(3))
    mount({ converse })
    await say('draw my stop'); await say('mark the gaps'); await press(); await say('make it dashed')
    expect(converse.mock.calls[3][0].script.source).toBe(jsSource(1))
  })
  it('a turn that came with a picture is never offered it: the words alone say nothing', async () => {
    const st = initialConversationState()
    const turn = (image) => modelTurn(st, () => st, 'recreate this', { converse: answers(js(2, { couldBeNew: true })), ...(image ? { image } : {}) })
    expect((await turn({ media_type: 'image/png', data: 'x' })).entries[0].couldBeNew).toBeUndefined()
    expect((await turn(null)).entries[0].couldBeNew).toBe(true)
  })
  it('CONTROL: no flag, or an older answer, offers nothing', async () => {
    mount({ converse: answers(js(1), js(2, { couldBeNew: true }), js(3)) })
    await say('draw my stop')
    expect(screen.queryByTestId('create-indicator-make-separate')).toBeNull()
    await say('mark the gaps')
    expect(screen.getByTestId('create-indicator-make-separate').textContent).toBe('Make this a separate indicator instead')
    await say('make it dashed')
    expect(screen.queryByTestId('create-indicator-make-separate')).toBeNull()
  })
})
