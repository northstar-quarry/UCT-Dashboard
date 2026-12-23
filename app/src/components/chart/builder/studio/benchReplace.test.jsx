// ⭐⭐ (2026-12-22, rig idea M009) THE VISIBLE RESULT, in jsdom with the real studio: a formula on the bench, a change only a
// script can hold, and the door's script marked `replaces_bench`. ONE indicator is drawn (the script), "Keep the original"
// and Undo put the formula back, a script the chart cannot run leaves the formula drawn, and for a SAVED formula on the
// chart "Add to chart" ends with one indicator in its slot while the saved formula stays in the library.
// The door is a stub and the sandbox's verdict is given (`settleJs`); every fixture here is our own.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map(() => 0) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
const store = vi.hoisted(() => ({ calls: [], runs: true }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc, defId, _x, opts) => {
    store.calls.push({ doc, defId, opts })
    return { ok: true, row: { def_id: defId || 'u_00000000n001', version: defId ? 2 : 1, rev: 1 } }
  }),
  fetchDefinitionHistory: vi.fn(async () => ({ ok: true, versions: [] })),
}))
vi.mock('../authoring/jsScriptAnswer', async (orig) => {
  const real = await orig()
  return { ...real, settleJs: vi.fn(async (res) => {
    const s = res.script
    const marks = { ...(s.replacesBench ? { replacesBench: true } : {}), ...(s.companion ? { companion: true } : {}) }
    if (!store.runs) {
      return { definition: null, entry: { role: 'uct', kind: 'script-js', said: res.reply, lines: ['The chart could not run this indicator: boom'],
        jsScript: { source: s.source, name: s.name, runs: false, ...marks } } }
    }
    const definition = real.definitionFromScript({ source: s.source, name: s.name, reply: res.reply }, JS_META)
    return { definition, entry: { role: 'uct', kind: 'script-js', said: res.reply, lines: ['Runs on this chart.'],
      jsScript: { source: s.source, name: s.name, runs: true, definition, ...marks } } }
  }) }
})

import IndicatorStudio, { TOOK_PLACE_NOTE } from './IndicatorStudio'
import { STUDIO_PREVIEW_DEF_ID } from './chartPreview'
import { attachInPlaceOf, tookPlaceLine, BOTH_STAY_LINE } from './benchReplace'
import { installPreview } from './previewChannel'
import { newAuthoringState, applyTurn } from '../authoring'
import { ORIGINAL_BACK_LINE } from '../authoring/authoringSession'
import { definitionFromScript } from '../authoring/jsScriptAnswer'
import { storeConversation, attachConversation } from '../conversationSave'
import { addInstance } from '../../engine/instanceControls'

const JS_META = { name: 'ATR stop', pane: 'price', inputs: {}, outputs: { stop: { type: 'line', label: 'Stop', color: '#f23645' } } }
const SOURCE = "indicator({ name: 'ATR stop', pane: 'price', outputs: { stop: { type: 'line' } }, compute() { return { stop: 1 } } })"
const tree = { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 10 }] }
const CREATE = { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', ops: [
  { op: 'create', name: 'Trailing stop', placement: 'price', outputs: [{ key: 'stop', label: 'Stop', tree }] }] }
const FORMULA = { ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [], reply: 'Built a trailing stop.', envelope: CREATE }
const jsReply = (marks) => ({ ok: true, disposition: 'answer', turn: 'js', reply: 'Written again as a script, with the ATR stop.',
  script: { source: SOURCE, name: 'ATR stop', ...marks }, notUnderstood: [], unavailable: [] })

function bars(n = 60) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
/** The door: a formula for the first words on an empty bench, then the script (marked as `marks` says). */
const door = (marks) => vi.fn(async ({ state }) => (state && state.working ? jsReply(marks)
  : { ...FORMULA, envelope: { ...CREATE, baseRevision: state ? state.revision : 0 } }))
function mount(extra = {}) {
  const seen = { previews: [], changes: [], closed: [] }
  const view = render(
    <IndicatorStudio settings={mergeChartSettings({})} sym="AAPL" tf="D"
      onChange={(s) => seen.changes.push(s)} onPreview={(inst, opts) => seen.previews.push({ inst, opts })} onClose={(r) => seen.closed.push(r)}
      converse={door({ replacesBench: true })} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />,
  )
  return { seen, ...view }
}
async function say(words) {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: words } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
  await act(async () => {})
}
/** What the studio draws: the one preview definition the registry holds, by its kind. */
const previewKind = () => { const d = registry.getDefinition(STUDIO_PREVIEW_DEF_ID); return d ? d.compute.kind : null }
const live = (settings, defId) => (settings.indicatorInstances || []).filter((i) => i && i.defId === defId)

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = ''; store.calls.length = 0; store.runs = true })

describe('a script the door wrote in the formula\'s place, in the studio', () => {
  it('THE CASE: the script is the one indicator drawn, and the reply says how to get the original back', async () => {
    const { seen } = mount()
    await say('a trailing stop')
    expect(previewKind()).not.toBe('script')
    expect(previewKind()).toBeTruthy()
    await say('make the stop two ATRs')
    expect(previewKind()).toBe('script')                                  // one preview id: the formula is no longer drawn
    expect(seen.previews[seen.previews.length - 1].inst.defId).toBe(STUDIO_PREVIEW_DEF_ID)
    expect(document.body.textContent).toContain(TOOK_PLACE_NOTE)
    expect(screen.getByTestId('create-indicator-standin-add').disabled).toBe(false)
    expect(screen.getByTestId('create-indicator-keep-original').disabled).toBe(false)
  })

  it('"Keep the original" puts the formula back and the script is no longer drawn', async () => {
    mount()
    await say('a trailing stop')
    await say('make the stop two ATRs')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-keep-original')) })
    expect(previewKind()).toBeTruthy()
    expect(previewKind()).not.toBe('script')
    expect(document.body.textContent).toContain(ORIGINAL_BACK_LINE)
    expect(screen.queryByTestId('create-indicator-standin-add')).toBeNull()
    expect(screen.queryByTestId('create-indicator-keep-original')).toBeNull()
  })

  it('the Undo link does the same', async () => {
    mount()
    await say('a trailing stop')
    await say('make the stop two ATRs')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-undo')) })
    expect(previewKind()).not.toBe('script')
    expect(document.body.textContent).toContain(ORIGINAL_BACK_LINE)
  })

  it('a replacement the chart could not run leaves the formula drawn', async () => {
    store.runs = false
    mount()
    await say('a trailing stop')
    await say('make the stop two ATRs')
    expect(previewKind()).toBeTruthy()
    expect(previewKind()).not.toBe('script')
    expect(screen.queryByTestId('create-indicator-standin-add')).toBeNull()
    expect(document.body.textContent).not.toContain(TOOK_PLACE_NOTE)
  })

  it('CONTROL: a script without the mark is not drawn over the formula, as before', async () => {
    mount({ converse: door({}) })
    await say('a trailing stop')
    await say('make the stop two ATRs')
    expect(previewKind()).not.toBe('script')
    expect(screen.queryByTestId('create-indicator-keep-original')).toBeNull()
    expect(document.body.textContent).not.toContain(TOOK_PLACE_NOTE)
  })

  it('"Add to chart" ends with ONE indicator on the chart: the script', async () => {
    const { seen } = mount()
    await say('a trailing stop')
    await say('make the stop two ATRs')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-standin-add')) })
    await act(async () => {})
    expect(store.calls).toHaveLength(1)
    expect(store.calls[0].doc.compute.kind).toBe('script')
    const added = seen.changes[seen.changes.length - 1]
    const mine = (added.indicatorInstances || []).filter((i) => i && typeof i.defId === 'string' && i.defId.startsWith('u_'))
    expect(mine.map((i) => i.defId)).toEqual(['u_00000000n001'])
  })
})

describe('a SAVED formula on the chart, changed the same way', () => {
  /** The formula saved and on the chart, as the save door leaves it. */
  async function saved() {
    const st = applyTurn(newAuthoringState(), CREATE, { gateCtx: { tf: 'D', symbol: 'AAPL' } }).state
    const res = await storeConversation(st, { save: async () => ({ ok: true, row: { def_id: 'u_00000000f001', version: 1, rev: 1 } }) })
    const attached = attachConversation({ storedDoc: res.storedDoc, created: true, requests: null, settings: mergeChartSettings({}) })
    return { settings: attached.settings, editRow: { def_id: 'u_00000000f001', version: 1, definition: res.storedDoc } }
  }

  it('its instances step aside for the script, and "Add to chart" puts the script in its slot; the library keeps it', async () => {
    const { settings, editRow } = await saved()
    expect(live(settings, 'u_00000000f001')).toHaveLength(1)
    const { seen } = mount({ settings, editRow, converse: vi.fn(async () => jsReply({ replacesBench: true })) })
    await say('make the stop two ATRs')
    expect(previewKind()).toBe('script')
    expect(seen.previews[seen.previews.length - 1].opts).toEqual({ replaces: 'u_00000000f001' })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-standin-add')) })
    await act(async () => {})
    expect(store.calls).toHaveLength(1)
    expect(store.calls[0].defId).toBeNull()                               // a new indicator: the saved formula is not written over
    const next = seen.changes[seen.changes.length - 1]
    expect(live(next, 'u_00000000f001')).toHaveLength(0)
    expect(live(next, 'u_00000000n001')).toHaveLength(1)
    expect(registry.getDefinition('u_00000000f001')).toBeTruthy()         // still in the library
    const items = seen.closed[0].receipt.items.map((i) => i.text)
    expect(editRow.definition.meta.name).toBeTruthy()
    expect(items).toContain(tookPlaceLine(editRow.definition.meta.name))
  })

  it('an edit of the rewrite (an ordinary script answer) still stands in the saved formula\'s place', async () => {
    const { settings, editRow } = await saved()
    const answers = [jsReply({ replacesBench: true }), { ...jsReply({}), script: { source: SOURCE.replace('stop: 1', 'stop: 2'), name: 'ATR stop' } }]
    const { seen } = mount({ settings, editRow, converse: vi.fn(async () => answers.shift()) })
    await say('make the stop two ATRs')
    await say('make it three')
    expect(registry.getDefinition(STUDIO_PREVIEW_DEF_ID).compute.source).toContain('stop: 2')
    expect(seen.previews[seen.previews.length - 1].opts).toEqual({ replaces: 'u_00000000f001' })
    expect(screen.getByTestId('create-indicator-keep-original')).toBeTruthy()
  })

  it('Undo first: the saved formula is drawn again as the edit preview and nothing on the chart changed', async () => {
    const { settings, editRow } = await saved()
    const { seen } = mount({ settings, editRow, converse: vi.fn(async () => jsReply({ replacesBench: true })) })
    await say('make the stop two ATRs')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-keep-original')) })
    expect(previewKind()).not.toBe('script')
    expect(seen.changes).toHaveLength(0)
    expect(store.calls).toHaveLength(0)
  })
})

describe('attachInPlaceOf', () => {
  const def = (id, name) => definitionFromScript({ source: SOURCE, name }, { ...JS_META, name }, { id })
  const mine = (cs) => (cs.indicatorInstances || []).filter((i) => i && typeof i.defId === 'string' && i.defId.startsWith('u_')).map((i) => i.defId)
  function chart() {
    registry.installUserDefinitions([def('u_00000000a001', 'Old one'), def('u_00000000b002', 'Other')])
    let cs = mergeChartSettings({})
    for (const id of ['u_00000000a001', 'u_00000000b002']) cs = addInstance(cs, id, registry)
    return cs
  }
  const NEW = def('u_00000000c003', 'New one')

  it('the new one takes the old one\'s place on this chart, and the old one stays in the library', () => {
    const cs = chart()
    const out = attachInPlaceOf({ storedDoc: NEW, fromDefId: 'u_00000000a001', name: 'Old one', settings: cs, registry })
    expect(mine(out.settings).sort()).toEqual(['u_00000000b002', 'u_00000000c003'])
    expect(out.outcomes).toEqual([{ kind: 'chart', ok: true, text: tookPlaceLine('Old one') }])
    expect(registry.getDefinition('u_00000000a001')).toBeTruthy()
    expect(mine(cs).sort()).toEqual(['u_00000000a001', 'u_00000000b002'])       // pure: the settings handed in are untouched
  })

  it('CONTROL: an old one another indicator reads stays, and that is said', () => {
    const cs = chart()
    const host = live(cs, 'u_00000000a001')[0].instanceId
    const guest = { ...cs, indicatorInstances: cs.indicatorInstances.map((i) => (i && i.defId === 'u_00000000b002'
      ? { ...i, inputs: { ...i.inputs, source: `@${host}::stop` } } : i)) }
    expect(attachInPlaceOf({ storedDoc: NEW, fromDefId: 'u_00000000a001', settings: guest, registry })).toEqual({ kept: 'guest' })
    expect(BOTH_STAY_LINE).toMatch(/still on this chart/)
  })

  it('CONTROL: nothing to take the place of here is the caller\'s ordinary add', () => {
    const cs = chart()
    expect(attachInPlaceOf({ storedDoc: NEW, fromDefId: 'u_00000000zzzz', settings: cs, registry })).toBeNull()
    expect(attachInPlaceOf({ storedDoc: NEW, fromDefId: 'u_00000000a001', settings: null, registry })).toBeNull()
  })
})

describe('installPreview', () => {
  it('names the saved definition a stand-in takes the place of, and nothing without one', () => {
    const calls = []
    const definition = { ...definitionFromScript({ source: SOURCE, name: 'New one' }, JS_META), id: STUDIO_PREVIEW_DEF_ID }
    installPreview({ definition, settings: mergeChartSettings({}), registry, onPreview: (...a) => calls.push(a), replaces: 'u_00000000f001' })
    installPreview({ definition, settings: mergeChartSettings({}), registry, onPreview: (...a) => calls.push(a) })
    expect(calls[0][1]).toEqual({ replaces: 'u_00000000f001' })
    expect(calls[1]).toHaveLength(1)
  })
})
