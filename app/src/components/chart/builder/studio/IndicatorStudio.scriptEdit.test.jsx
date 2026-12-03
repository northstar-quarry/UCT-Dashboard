// ⭐⭐ (2026-12-02) A SAVED SCRIPT INDICATOR, CHANGED BY ASKING (gap 2 of the 36ca97db57 audit), in jsdom with the real
// studio: opened from its saved row, the composer is ENABLED (no "cannot edit" notice), the opened entry carries the
// script, and the member's words go to the door WITH that script, so its script lane edits it. The door is a stub.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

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
      jsScript: { source: res.script.source, name: res.script.name, runs: true, definition } } }
  }) }
})

import IndicatorStudio from './IndicatorStudio'
import { definitionFromScript } from '../authoring/jsScriptAnswer'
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
