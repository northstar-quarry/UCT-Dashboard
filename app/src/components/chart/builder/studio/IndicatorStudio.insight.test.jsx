// ⭐ (2026-12-09) the dock offers the editor's readers: "Why did it fire?" on a built formula's card, "Inspect a bar"
// on a Pine script the conversation is about, and its outputs on a JavaScript script (2026-12-09). The real studio; the door is a stub.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map(() => 0) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
vi.mock('../inspect/InspectBarPanel', () => ({
  default: (props) => <div data-testid="inspect-stub" data-source={props.source} data-clicked={props.clickedBar ? String(props.clickedBar.index) : ''} />,
}))
vi.mock('../inspect/JsInspectBar', () => ({
  default: (props) => <div data-testid="js-inspect-stub" data-source={props.source} data-clicked={props.clickedBar ? String(props.clickedBar.index) : ''} />,
}))

import IndicatorStudio from './IndicatorStudio'
import { INSIGHT_LABEL } from './insightLane'
import { definitionFromScript } from '../authoring/jsScriptAnswer'
import { createBarClickChannel, barClickSubscriber } from '../../barClickChannel'

const tree = { type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 10 }] }
const REPLY = {
  ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [],
  reply: 'Built it on the price chart: an arrow on any bar that closes above 10.',
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', ops: [
    { op: 'create', name: 'Above ten', placement: 'price', primary: 'up', outputs: [{ key: 'up', label: 'Above ten', tree }] },
    { op: 'set_marker', output: 'up', shape: 'arrowUp', position: 'belowBar', color: '#089981', text: 'Up' },
  ] },
}
const PINE = '//@version=5\nindicator("Sum")\nvar float s = 0.0\ns := s + close\nplot(s, title="Sum")\n'
const PINE_ROW = {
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

function bars(n = 40) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { const c = 5 + (i % 10); out.push({ t: d.toISOString().slice(0, 10), o: c, h: c + 1, l: c - 1, c, v: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
function mount(extra = {}) {
  const converse = vi.fn(async ({ state }) => ({ ...REPLY, envelope: { ...REPLY.envelope, baseRevision: state ? state.revision : 0 } }))
  render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
      converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />,
  )
}

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = '' })

describe('the dock offers the readers for its lane', () => {
  it('⭐ a built formula: "Why did it fire?" on its card, which lists the bars it fired on when pressed', async () => {
    mount()
    expect(screen.queryByRole('button', { name: INSIGHT_LABEL.formula })).toBeNull()   // CONTROL: nothing built yet
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'arrow when it closes above 10' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await act(async () => {})
    const card = screen.getByTestId('create-indicator-readback')
    const toggle = within(card).getByRole('button', { name: INSIGHT_LABEL.formula })
    expect(screen.queryByTestId('why-fired')).toBeNull()
    fireEvent.click(toggle)
    const fired = await within(card).findAllByTestId('why-fired-bar')
    expect(fired.length).toBe(8)                                     // the newest eight fires (closes 11..14)
    expect(within(card).queryByRole('button', { name: INSIGHT_LABEL.pine })).toBeNull()
  })
  it('⭐ a saved Pine script opened in the conversation: "Inspect a bar" on that script', async () => {
    mount({ editRow: PINE_ROW })
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.pine }))
    expect((await screen.findByTestId('inspect-stub')).getAttribute('data-source')).toBe(PINE)
    expect(screen.queryByRole('button', { name: INSIGHT_LABEL.formula })).toBeNull()
  })
  it('⭐ (2026-12-09) a saved JavaScript script: "Inspect a bar" on its outputs, never the formula reader', async () => {
    const SRC = "indicator({ name: 'Stop line', pane: 'price', outputs: { stop: { type: 'line' } }, compute() { return { stop: 1 } } })"
    const def = definitionFromScript({ source: SRC, name: 'Stop line' }, JS_META, { id: 'u_00000000j001' })
    mount({ editRow: { def_id: 'u_00000000j001', version: 1, definition: { ...def, id: 'u_00000000j001', version: 1 } } })
    expect(screen.getByTestId('dock-insight').getAttribute('data-lane')).toBe('js')
    expect(screen.queryByTestId('js-inspect-stub')).toBeNull()                  // nothing runs before the press
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.js }))
    expect((await screen.findByTestId('js-inspect-stub')).getAttribute('data-source')).toBe(SRC)
    expect(screen.queryByRole('button', { name: INSIGHT_LABEL.formula })).toBeNull()
  })
  it('⭐ (2026-12-09) a bar clicked on the chart reaches the open inspector through `engineChart.onBarClick`', async () => {
    const ch = createBarClickChannel()
    const engineChart = { bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [], onBarClick: barClickSubscriber({ current: ch }) }
    mount({ editRow: PINE_ROW, engineChart })
    expect(ch.size()).toBe(0)                                                    // CONTROL: closed, nothing listens
    act(() => { ch.emit({ index: 5 }) })
    expect(screen.queryByTestId('inspect-stub')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.pine }))
    await screen.findByTestId('inspect-stub')
    expect(screen.getByTestId('dock-insight-hint').textContent).toBe('Click a bar on the chart, or pick a date')
    act(() => { ch.emit({ index: 7 }) })
    expect(screen.getByTestId('inspect-stub').getAttribute('data-clicked')).toBe('7')
  })
})
