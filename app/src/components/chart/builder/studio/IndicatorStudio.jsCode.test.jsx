// ⭐⭐ (2026-12-27) A JAVASCRIPT INDICATOR, CHANGED BY HAND IN THE DOCK'S CODE TAB, in jsdom with the real studio and
// the REAL sandbox (nothing about the run is stubbed): the tab is there for a JavaScript indicator, an applied edit is
// drawn and saved as an answer's is, the next message and "undo" see it, and a program that does not run changes nothing.
// The door is a stub that must not be called by any of the hand-edit steps. The editor chunk is left out (the box is
// the textarea every member has until it arrives; `editor/CodeEditor.test.jsx` covers the editor).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = () => ({ outputs: [] })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
vi.mock('../editor/CodeEditor', () => ({ default: null }))
const store = vi.hoisted(() => ({ calls: [] }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc, defId, _x, opts) => {
    store.calls.push({ doc, defId, opts })
    return { ok: true, row: { def_id: defId || 'u_00000000n001', version: defId ? 2 : 1, rev: 2 } }
  }),
  fetchDefinitionHistory: vi.fn(async () => ({ ok: true, versions: [] })),
}))

import IndicatorStudio from './IndicatorStudio'
import { definitionFromScript, checkJs } from '../authoring/jsScriptAnswer'
import { HAND_EDIT_MEMBER_LINE } from '../authoring/handEdit'
import { CODE_WORDS } from './scriptCodeWords'
import { resetScriptLaneForTests } from './scriptLane'
import { STUDIO_PREVIEW_DEF_ID } from './chartPreview'

const jsSource = (n) => `indicator({
  name: 'Stop line', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { stop: { type: 'line', label: 'Stop', color: '#f23645' } },
  compute(bar) { return { stop: bar.low - ${n} } },
})`
const PINE = '//@version=5\nindicator("Sum")\nvar float s = 0.0\ns := s + close\nplot(s, title="Sum")\n'
const PINE_ROW = {
  def_id: 'u_00000000r001', version: 3,
  definition: { id: 'u_00000000r001', version: 3, schemaVersion: 1, meta: { name: 'Bar By Bar Sum', lane: 'runtime', runtimeLanguage: 'pine' },
    placement: { target: 'pane' }, compute: { kind: 'runtime', fn: 'runtime:u_00000000r001', rev: 1, source: PINE, outputs: { value: 0 } },
    plots: [{ key: 'value', label: 'Sum', style: 'line' }] },
}

function bars(n = 80) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
const CHART = { bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }
async function jsRow() {
  const check = await checkJs(jsSource(1), CHART)
  const def = definitionFromScript({ source: jsSource(1), name: 'Stop line' }, check.meta, { id: 'u_00000000j001' })
  return { def_id: 'u_00000000j001', version: 1, definition: { ...def, id: 'u_00000000j001', version: 1 } }
}
function mount(extra = {}) {
  const converse = vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'noop', reply: 'Nothing in the script changed.', notUnderstood: [], unavailable: [] }))
  const view = render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
      converse={converse} engineChart={CHART} {...extra} />,
  )
  return { converse, ...view }
}
const openCode = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-code')) })
  return screen.findByTestId('create-indicator-js-code')
}
const applyText = async (text) => {
  fireEvent.change(screen.getByTestId('create-indicator-js-code'), { target: { value: text } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-apply')) })
  await waitFor(() => expect(screen.getByTestId('create-indicator-js-status').textContent).not.toBe(CODE_WORDS.applying))
}
const say = async (words) => {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: words } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = ''; store.calls.length = 0; resetScriptLaneForTests(); vi.unstubAllEnvs() })

describe('a saved JavaScript indicator opened in the dock', () => {
  it('has a Code tab holding its program, and the composer gives way to it', async () => {
    mount({ editRow: await jsRow() })
    expect(screen.getByTestId('create-indicator-view-tabs')).toBeTruthy()
    const box = await openCode()
    expect(box.value).toBe(jsSource(1))
    expect(screen.queryByTestId('create-indicator-input')).toBeNull()
    expect(screen.getByTestId('create-indicator-js-status').textContent).toBe(CODE_WORDS.same)
  })

  it('an applied edit is drawn, said in the conversation, and saved as the next version with the edited program', async () => {
    const onPreview = vi.fn()
    const { converse } = mount({ editRow: await jsRow(), onPreview })
    await openCode()
    await applyText(jsSource(2))
    expect(screen.getByTestId('create-indicator-js-status').textContent).toContain(CODE_WORDS.applied)
    expect(screen.getByTestId('create-indicator-js-code').value).toBe(jsSource(2))
    expect(screen.getByTestId('create-indicator-js-apply').disabled).toBe(true)
    // drawn on the chart: the preview is the edited program
    expect(onPreview).toHaveBeenCalled()
    expect(registry.getDefinition(STUDIO_PREVIEW_DEF_ID).compute.source).toBe(jsSource(2))
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-show-chat')) })
    expect(document.body.textContent).toContain(HAND_EDIT_MEMBER_LINE)
    const save = screen.getByTestId('create-indicator-standin-save-version')
    expect(save.textContent).toBe('Save as version 2')
    await act(async () => { fireEvent.click(save) })
    await act(async () => {})
    expect(store.calls).toHaveLength(1)
    expect(store.calls[0].defId).toBe('u_00000000j001')
    expect(store.calls[0].doc.compute.source).toBe(jsSource(2))
    expect(store.calls[0].doc.compute.fn).toBe('script:u_00000000j001')
    expect(converse).not.toHaveBeenCalled()
  })

  it('the next message goes to the door with the EDITED program as the working script', async () => {
    const { converse } = mount({ editRow: await jsRow() })
    await openCode()
    await applyText(jsSource(3))
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-chat')) })
    await say('make the line orange')
    expect(converse).toHaveBeenCalledTimes(1)
    expect(converse.mock.calls[0][0].script).toEqual({ lane: 'js', source: jsSource(3), name: 'Stop line' })
  })

  it('"undo" after a hand edit goes back to the program before it, with no call', async () => {
    const { converse } = mount({ editRow: await jsRow() })
    await openCode()
    await applyText(jsSource(4))
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-chat')) })
    await say('undo')
    expect(converse).not.toHaveBeenCalled()
    expect((await openCode()).value).toBe(jsSource(1))
  })

  it('⛔ a program that does not run changes nothing: the sandbox’s words in the tab, no line in the conversation', async () => {
    const { converse } = mount({ editRow: await jsRow() })
    await openCode()
    const broken = jsSource(1).replace('bar.low - 1', 'bar.ta.smaa("close", 5)')
    await applyText(broken)
    const status = screen.getByTestId('create-indicator-js-status')
    expect(status.getAttribute('data-state')).toBe('invalid')
    expect(status.textContent).toContain('not a function, line 4')
    expect(status.textContent).toContain('Did you mean bar.ta.sma?')
    expect(screen.getByTestId('create-indicator-js-code').value).toBe(broken)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-chat')) })
    expect(document.body.textContent).not.toContain(HAND_EDIT_MEMBER_LINE)
    expect(screen.queryByTestId('create-indicator-standin-save-version')).toBeNull()
    expect(converse).not.toHaveBeenCalled()
    // and the draft is still there when the member comes back to it
    expect((await openCode()).value).toBe(broken)
  })

  it('what was typed and not applied is kept across Chat and back', async () => {
    mount({ editRow: await jsRow() })
    await openCode()
    fireEvent.change(screen.getByTestId('create-indicator-js-code'), { target: { value: jsSource(9) } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-chat')) })
    expect(screen.getByTestId('create-indicator-input')).toBeTruthy()
    expect((await openCode()).value).toBe(jsSource(9))
  })
})

describe('a JavaScript indicator the UCT Agent just wrote', () => {
  it('gets the Code tab once it stands in the conversation, and a hand edit of it can be added to the chart', async () => {
    const converse = vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'js', reply: 'A stop line one below the low.',
      script: { name: 'Stop line', source: jsSource(1), data: [], round: 1 }, notUnderstood: [], unavailable: [] }))
    mount({ converse })
    expect(screen.queryByTestId('create-indicator-view-tabs')).toBeNull()
    await say('a stop line one below the low')
    await screen.findByTestId('create-indicator-standin-add')
    await openCode()
    await applyText(jsSource(2))
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-show-chat')) })
    const adds = screen.getAllByTestId('create-indicator-standin-add')
    expect(adds).toHaveLength(1)                       // the edited program is the one offered, not the one it replaced
    expect(converse).toHaveBeenCalledTimes(1)
  })
})

describe('where there is no JavaScript Code tab', () => {
  it('a Pine script indicator (it has its own editor)', () => {
    mount({ editRow: PINE_ROW })
    expect(screen.queryByTestId('create-indicator-view-tabs')).toBeNull()
  })
  it('⛔ the kill switch: with VITE_JS_CODE_TAB=0 a JavaScript indicator is changed by asking only', async () => {
    vi.stubEnv('VITE_JS_CODE_TAB', '0')
    mount({ editRow: await jsRow() })
    expect(screen.queryByTestId('create-indicator-view-tabs')).toBeNull()
    expect(screen.getByTestId('create-indicator-input').disabled).toBe(false)
  })
})
