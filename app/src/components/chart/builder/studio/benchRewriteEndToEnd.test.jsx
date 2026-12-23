// ⭐⭐ (2026-12-22, rig idea M009, review of #6033) END TO END IN THE REAL BUILDER: Create an Indicator (`IndicatorStudio`,
// `useIndicatorConversation`, `authoringSession`, `authoringState`) with the JavaScript sandbox itself (`settleJs`, real,
// on a small chart of our own). ONLY THE DOOR IS STUBBED (the network turn), plus the save door and the mark worker, which
// are network and a worker. A member with a formula on the chart sends an edit, and the door answers with the bench written
// again as a script marked `replaces_bench`, carrying the door's own line (read from the door's source).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map(() => 0) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
const store = vi.hoisted(() => ({ calls: [] }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc, defId) => {
    store.calls.push({ doc, defId })
    return { ok: true, row: { def_id: defId || 'u_00000000e001', version: defId ? 2 : 1, rev: 1 } }
  }),
  fetchDefinitionHistory: vi.fn(async () => ({ ok: true, versions: [] })),
}))

import IndicatorStudio, { TOOK_PLACE_NOTE } from './IndicatorStudio'
import { STUDIO_PREVIEW_DEF_ID } from './chartPreview'
import { ORIGINAL_BACK_LINE } from '../authoring/authoringSession'
import { newAuthoringState, applyTurn } from '../authoring'
import { storeConversation, attachConversation } from '../conversationSave'

/** The door's own line, read from the door, so this test follows any rewording of it. */
function benchRewrittenLine() {
  const src = fs.readFileSync(path.resolve(process.cwd(), '../api/services/definition_conversation.py'), 'utf8')
  const m = src.match(/\nBENCH_REWRITTEN_LINE = \(([\s\S]*?)\)\n/)
  if (!m) throw new Error('BENCH_REWRITTEN_LINE not found')
  return [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]).join('')
}
const LINE = benchRewrittenLine()

const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17, 18, 17, 19, 20, 21]
const CHART = { bars: closes.map((c, i) => ({ t: Date.UTC(2026, 0, 5 + i), o: c, h: c + 1, l: c - 1, c, v: 1000 })), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }
const script = (n) => `indicator({ name: 'ATR stop', pane: 'price',
  outputs: { stop: { type: 'line', label: 'Stop', color: '#f23645' } },
  compute(bar) { return { stop: bar.ta.sma('close', ${n}) } } })`
const tree = { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 10 }] }
const formula = (state) => ({ ok: true, disposition: 'change', turn: 'patch', reply: 'Built a trailing stop.', notUnderstood: [], unavailable: [],
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: state ? state.revision : 0, disposition: 'change', reply: '',
    ops: [{ op: 'create', name: 'Trailing stop', placement: 'price', outputs: [{ key: 'stop', label: 'Stop', tree }] }] } })
const js = (source, marks = {}, reply = `Written again as a script with the ATR stop. ${LINE}`) => ({ ok: true, disposition: 'answer', turn: 'js', reply,
  script: { source, name: 'ATR stop', ...marks }, notUnderstood: [], unavailable: [] })
/** The door: a formula for the first words (nothing on the bench, nothing carried), then the answers in order. */
function door(...answers) {
  return vi.fn(async (args) => (!(args.state && args.state.working) && !args.script ? formula(args.state) : answers.shift()))
}

function mount(converse, extra = {}) {
  const seen = { previews: [], changes: [] }
  render(<IndicatorStudio settings={mergeChartSettings({})} sym="AAPL" tf="D" engineChart={CHART} converse={converse}
    onChange={(s) => seen.changes.push(s)} onPreview={(inst, opts) => seen.previews.push({ inst, opts })} onClose={() => {}} {...extra} />)
  return seen
}
async function say(words) {
  const before = (document.body.textContent || '').length
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: words } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await waitFor(() => expect(screen.getByTestId('create-indicator-send').disabled || (document.body.textContent || '').length > before).toBe(true))
  for (let i = 0; i < 4; i += 1) await act(async () => {})
}
/** What the conversation draws on the chart: the one preview definition (the dock has one preview id). */
const drawn = () => registry.getDefinition(STUDIO_PREVIEW_DEF_ID)
/** How many times the member reads `needle` in the conversation (the screen reader's copy of the newest reply is not a second one). */
const count = (needle) => [...document.body.querySelectorAll('p, li, span, div')]
  .filter((e) => e.dataset.testid !== 'create-indicator-announce' && e.textContent.includes(needle)
    && ![...e.children].some((c) => c.textContent.includes(needle))).length
const mine = (settings) => (settings.indicatorInstances || []).filter((i) => i && typeof i.defId === 'string' && i.defId.startsWith('u_'))

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = ''; store.calls.length = 0 })

describe('Create an Indicator, end to end: a formula written again as a script takes its place', () => {
  it('ONE indicator is drawn and it is the script; the door\'s line is said once; "Add to chart" leaves one indicator, the script', async () => {
    const seen = mount(door(js(script(5), { replacesBench: true })))
    await say('a trailing stop')
    expect(drawn().compute.kind).toBe('ast')
    await say('make the stop two ATRs')
    await waitFor(() => expect(drawn().compute.kind).toBe('script'))
    expect(drawn().compute.source).toBe(script(5))
    // one preview id on the chart: the formula is no longer drawn beside it, and nothing was added to the chart
    // (a null preview is the old one cleared before the next is drawn)
    expect(new Set(seen.previews.filter((p) => p.inst).map((p) => p.inst.defId))).toEqual(new Set([STUDIO_PREVIEW_DEF_ID]))
    expect(seen.previews[seen.previews.length - 1].inst.defId).toBe(STUDIO_PREVIEW_DEF_ID)
    expect(seen.changes).toHaveLength(0)
    expect(count(LINE)).toBe(1)
    expect(document.body.textContent).toContain(TOOK_PLACE_NOTE)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-standin-add')) })
    for (let i = 0; i < 4; i += 1) await act(async () => {})
    expect(store.calls).toHaveLength(1)
    expect(store.calls[0].doc.compute.kind).toBe('script')
    const added = mine(seen.changes[seen.changes.length - 1])
    expect(added).toHaveLength(1)
    expect(registry.getDefinition(added[0].defId).compute.kind).toBe('script')
  }, 60_000)

  it('Undo restores the formula and the script is no longer drawn', async () => {
    mount(door(js(script(5), { replacesBench: true })))
    await say('a trailing stop')
    const original = drawn().compute
    await say('make the stop two ATRs')
    await waitFor(() => expect(drawn().compute.kind).toBe('script'))
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-undo')) })
    expect(drawn().compute).toEqual(original)
    expect(document.body.textContent).toContain(ORIGINAL_BACK_LINE)
    expect(screen.queryByTestId('create-indicator-standin-add')).toBeNull()
  }, 60_000)

  it('"Keep the original" is that Undo: the formula is drawn again, the script is not drawn, and nothing was added', async () => {
    const seen = mount(door(js(script(5), { replacesBench: true })))
    await say('a trailing stop')
    const original = drawn().compute
    await say('make the stop two ATRs')
    await waitFor(() => expect(drawn().compute.kind).toBe('script'))
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-keep-original')) })
    expect(drawn().compute).toEqual(original)
    expect(document.body.textContent).toContain(ORIGINAL_BACK_LINE)
    expect(screen.queryByTestId('create-indicator-keep-original')).toBeNull()
    expect(screen.queryByTestId('create-indicator-standin-add')).toBeNull()
    expect(seen.changes).toHaveLength(0)
    expect(store.calls).toHaveLength(0)
  }, 60_000)

  it('a second edit after the replacement edits the script: it is carried, the edit is the one drawn, no second rewrite', async () => {
    const converse = door(js(script(5), { replacesBench: true }), js(script(7), {}, 'Changed the stop to three ATRs.'))
    mount(converse)
    await say('a trailing stop')
    await say('make the stop two ATRs')
    await waitFor(() => expect(drawn().compute.kind).toBe('script'))
    await say('make it three ATRs')
    await waitFor(() => expect(drawn().compute.source).toBe(script(7)))
    const third = converse.mock.calls[2][0]
    expect(third.state.working).toBeNull()                                 // no formula goes back to be written again
    expect(third.script).toMatchObject({ lane: 'js', source: script(5), replacesBench: true })
    expect(count(LINE)).toBe(1)
    expect(screen.getByTestId('create-indicator-keep-original')).toBeTruthy()
  }, 90_000)

  it('a SAVED formula on the chart: it steps aside while the script is drawn, and "Add to chart" leaves ONE instance, the script', async () => {
    const st = applyTurn(newAuthoringState(), formula(null).envelope, { gateCtx: { tf: 'D', symbol: 'AAPL' } }).state
    const res = await storeConversation(st, { save: async () => ({ ok: true, row: { def_id: 'u_00000000f001', version: 1, rev: 1 } }) })
    const settings = attachConversation({ storedDoc: res.storedDoc, created: true, requests: null, settings: mergeChartSettings({}) }).settings
    expect(mine(settings).map((i) => i.defId)).toEqual(['u_00000000f001'])
    const seen = mount(vi.fn(async () => js(script(5), { replacesBench: true })),
      { settings, editRow: { def_id: 'u_00000000f001', version: 1, definition: res.storedDoc } })
    await say('make the stop two ATRs')
    await waitFor(() => expect(drawn().compute.kind).toBe('script'))
    expect(seen.previews[seen.previews.length - 1].opts).toEqual({ replaces: 'u_00000000f001' })
    expect(count(LINE)).toBe(1)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-standin-add')) })
    for (let i = 0; i < 4; i += 1) await act(async () => {})
    const after = mine(seen.changes[seen.changes.length - 1])
    expect(after).toHaveLength(1)
    expect(after[0].defId).not.toBe('u_00000000f001')
    expect(registry.getDefinition(after[0].defId).compute.kind).toBe('script')
    expect(registry.getDefinition('u_00000000f001')).toBeTruthy()          // the saved formula stays in the library
  }, 60_000)

  it('CONTROL: a script answer WITHOUT the mark lands beside the formula, as on master', async () => {
    const seen = mount(door(js(script(5), {}, 'An indicator of its own.')))
    await say('a trailing stop')
    const original = drawn().compute
    await say('add the stop as an indicator of its own')
    for (let i = 0; i < 4; i += 1) await act(async () => {})
    expect(drawn().compute).toEqual(original)                              // the formula is still the one drawn
    expect(screen.queryByTestId('create-indicator-keep-original')).toBeNull()
    expect(document.body.textContent).not.toContain(TOOK_PLACE_NOTE)
    expect(seen.changes).toHaveLength(0)
  }, 60_000)
})
