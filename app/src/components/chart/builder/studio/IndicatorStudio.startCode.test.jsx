// ⭐⭐ (2026-12-28) "WRITE THE CODE MYSELF": a JavaScript indicator STARTED by hand, in jsdom with the real studio and the
// REAL sandbox. The door is a stub that must never be called: nothing about this start asks the UCT Agent. Harness as
// `IndicatorStudio.jsCode.test.jsx`.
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
import { applyHandEdit } from '../authoring/handEdit'
import { CODE_WORDS } from './scriptCodeWords'
import { resetScriptLaneForTests } from './scriptLane'
import { STUDIO_PREVIEW_DEF_ID } from './chartPreview'
import { STARTER_SCRIPT, START_CODE_MEMBER_LINE, START_CODE_SAID, START_CODE_LABEL, START_CODE_KEPT } from './starterScript'

function bars(n = 80) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10 + i, high: 11 + i, low: 9 + i, close: 10 + i, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
const CHART = { bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }
function mount(extra = {}) {
  const converse = vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'noop', reply: 'Nothing changed.', notUnderstood: [], unavailable: [] }))
  const view = render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
      converse={converse} engineChart={CHART} {...extra} />,
  )
  return { converse, ...view }
}
const codeBox = () => screen.findByTestId('create-indicator-js-code')
const pressStart = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-start-code')) })
  await waitFor(() => expect(screen.queryByTestId('create-indicator-view-tabs')).toBeTruthy())
}

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = ''; store.calls.length = 0; resetScriptLaneForTests(); vi.unstubAllEnvs() })

describe('the starting program', () => {
  it('runs in the real sandbox as it stands, and is the indicator it says it is', async () => {
    const check = await checkJs(STARTER_SCRIPT, CHART)
    expect(check.ok).toBe(true)
    expect(Object.keys(check.meta.outputs)).toEqual(['average'])
    expect(Object.keys(check.meta.inputs)).toEqual(['length'])
    const out = await applyHandEdit(STARTER_SCRIPT, { chart: CHART })
    expect(out.ok && out.changed).toBe(true)
    expect(out.notes).toEqual([])                                   // nothing in it is dropped or redrawn by the sandbox
    expect(out.definition.meta.name).toBe('My indicator')
    expect(out.definition.compute.kind).toBe('script')
    expect(out.definition.inputs.map((i) => i.key)).toEqual(['length'])
  })

  it('CONTROL: the same check refuses a program that does not run (so the check above can fail)', async () => {
    const broken = STARTER_SCRIPT.replace("bar.ta.sma('close'", "bar.ta.smaa('close'")
    expect(broken).not.toBe(STARTER_SCRIPT)
    expect((await checkJs(broken, CHART)).ok).toBe(false)
  })
})

describe('"Write the code myself" in the dock', () => {
  it('opens the Code tab on the starting program, drawn on the chart, with no call to the Agent', async () => {
    const onPreview = vi.fn()
    const { converse } = mount({ onPreview })
    expect(screen.getByTestId('create-indicator-start-code').textContent).toContain(START_CODE_LABEL)
    expect(screen.queryByTestId('create-indicator-view-tabs')).toBeNull()
    await pressStart()
    expect(screen.getByTestId('create-indicator-tab-code').getAttribute('aria-selected')).toBe('true')
    expect((await codeBox()).value).toBe(STARTER_SCRIPT)
    expect(screen.getByTestId('create-indicator-js-status').textContent).toBe(CODE_WORDS.same)
    expect(onPreview).toHaveBeenCalled()
    expect(registry.getDefinition(STUDIO_PREVIEW_DEF_ID).compute.source).toBe(STARTER_SCRIPT)
    expect(converse).not.toHaveBeenCalled()
    // the conversation says what happened, in both voices
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-chat')) })
    expect(document.body.textContent).toContain(START_CODE_MEMBER_LINE)
    expect(document.body.textContent).toContain(START_CODE_SAID)
    expect(screen.queryByTestId('create-indicator-start-code')).toBeNull()         // one start a conversation
  })

  it('what the member then types is applied in its place, and the next message carries THAT program to the door', async () => {
    const { converse } = mount()
    await pressStart()
    const mine = STARTER_SCRIPT.replace("name: 'My indicator'", "name: 'Slow average'").replace('default: 20', 'default: 50')
    fireEvent.change(await codeBox(), { target: { value: mine } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-apply')) })
    await waitFor(() => expect(screen.getByTestId('create-indicator-js-status').textContent).toContain(CODE_WORDS.applied))
    expect(registry.getDefinition(STUDIO_PREVIEW_DEF_ID).compute.source).toBe(mine)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-chat')) })
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'make the line orange' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    expect(converse).toHaveBeenCalledTimes(1)
    expect(converse.mock.calls[0][0].script).toEqual({ lane: 'js', source: mine, name: 'Slow average' })
  })

  it('the dock opened ON code (the Create indicator window’s link) starts there by itself, once, and hands the flag back', async () => {
    const taken = vi.fn()
    const { converse } = mount({ openOnCode: true, onOpenOnCodeTaken: taken })
    await waitFor(() => expect(screen.queryByTestId('create-indicator-view-tabs')).toBeTruthy())
    expect(screen.getByTestId('create-indicator-tab-code').getAttribute('aria-selected')).toBe('true')
    expect((await codeBox()).value).toBe(STARTER_SCRIPT)
    expect(taken).toHaveBeenCalledTimes(1)
    expect(converse).not.toHaveBeenCalled()
  })

  it('a draft kept from before is never written over: asked again, its own code opens and the dock says so', async () => {
    const first = mount({ sessionKey: 'create:kept' })
    await pressStart()
    const mine = STARTER_SCRIPT.replace('default: 20', 'default: 34')
    fireEvent.change(await codeBox(), { target: { value: mine } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-js-apply')) })
    await waitFor(() => expect(screen.getByTestId('create-indicator-js-status').textContent).toContain(CODE_WORDS.applied))
    first.unmount()
    // the dock opened again on code (the Create indicator window's link), with that draft still held
    const { converse } = mount({ sessionKey: 'create:kept', openOnCode: true })
    await waitFor(() => expect(screen.getByTestId('create-indicator-tab-code').getAttribute('aria-selected')).toBe('true'))
    expect((await codeBox()).value).toBe(mine)                       // the member's program, not the starting one
    expect(screen.getByTestId('create-indicator-code-start-note').textContent).toBe(START_CODE_KEPT)
    expect(converse).not.toHaveBeenCalled()
  })

  it('CONTROL: opened the ordinary way, nothing is started and the flag is never touched', async () => {
    const taken = vi.fn()
    mount({ onOpenOnCodeTaken: taken })
    await act(async () => {})
    expect(screen.queryByTestId('create-indicator-view-tabs')).toBeNull()
    expect(screen.getByTestId('create-indicator-start-code')).toBeTruthy()
    expect(taken).not.toHaveBeenCalled()
  })

  it('⛔ a saved indicator being changed is never replaced by a starting program: no link, and the flag does nothing', async () => {
    const src = STARTER_SCRIPT.replace("name: 'My indicator'", "name: 'Saved one'")
    const check = await checkJs(src, CHART)
    const def = definitionFromScript({ source: src, name: 'Saved one' }, check.meta, { id: 'u_00000000j001' })
    const taken = vi.fn()
    mount({ editRow: { def_id: 'u_00000000j001', version: 1, definition: { ...def, id: 'u_00000000j001', version: 1 } }, openOnCode: true, onOpenOnCodeTaken: taken })
    await act(async () => {})
    expect(screen.queryByTestId('create-indicator-start-code')).toBeNull()
    expect(taken).toHaveBeenCalledTimes(1)                           // the flag is still handed back
    // nothing was opened or said on its account: the dock is where an edit always opens, on Chat, with no note
    expect(screen.getByTestId('create-indicator-tab-chat').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByTestId('create-indicator-code-start-note')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-code')) })
    expect((await codeBox()).value).toBe(src)                        // its own program, untouched
  })

  it('⛔ with the Code tab switched off in the build, there is no such start', async () => {
    vi.stubEnv('VITE_JS_CODE_TAB', '0')
    const onPreview = vi.fn()
    mount({ openOnCode: true, onPreview })
    // (long enough for a start to have run, had one been made: the sandbox answers in well under this)
    await act(async () => { await new Promise((r) => setTimeout(r, 600)) })
    expect(screen.queryByTestId('create-indicator-start-code')).toBeNull()
    expect(screen.queryByTestId('create-indicator-view-tabs')).toBeNull()
    // and NOTHING WAS STARTED: the dock is still on its opening card, with no program said or drawn
    expect(screen.getByTestId('create-indicator-intro')).toBeTruthy()
    expect(document.body.textContent).not.toContain(START_CODE_MEMBER_LINE)
    expect(registry.getDefinition(STUDIO_PREVIEW_DEF_ID)).toBeFalsy()
  })

  it('“Add to chart” saves the start as a new JavaScript indicator holding the program', async () => {
    mount()
    await pressStart()
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-chat')) })
    const save = screen.getByTestId('create-indicator-standin-add')
    expect(save).toBeTruthy()
    await act(async () => { fireEvent.click(save) })
    await act(async () => {})
    await waitFor(() => expect(store.calls.length).toBeGreaterThan(0))
    expect(store.calls[0].defId == null).toBe(true)
    expect(store.calls[0].doc.compute.kind).toBe('script')
    expect(store.calls[0].doc.compute.source).toBe(STARTER_SCRIPT)
  })
})
