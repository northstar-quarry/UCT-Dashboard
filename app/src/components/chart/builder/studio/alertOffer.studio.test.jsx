// The one-press alert in the real studio: shown under the newest reply, it saves once and closes with the signal named
// (`ChartToolbar.alertAfterSave.test.jsx` holds what the toolbar then does).
import { useRef, useState } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = () => ({ outputs: [] })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
vi.mock('../editor/CodeEditor', () => ({ default: null }))
const H = vi.hoisted(() => ({ saves: [] }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc) => { H.saves.push(doc); return { ok: true, row: { def_id: 'u_00000000a001', version: 1, rev: 1 } } }),
}))

import IndicatorStudio from './IndicatorStudio'
import { resetScriptLaneForTests } from './scriptLane'
import { definitionFromScript } from '../authoring/jsScriptAnswer'

const bars = Array.from({ length: 60 }, (_, i) => ({ time: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i, volume: 1 }))
const CHART = { bars, ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }
const SOURCE = `indicator({ name: 'Two marks', pane: 'price', inputs: {},
  outputs: { up: { type: 'marker', label: 'Push up' }, dn: { type: 'marker', label: 'Push down' } },
  compute(bar) { return { up: bar.index % 9 === 0, dn: bar.index % 7 === 0 } } })`
const turns = () => [
  { ok: true, turn: 'js', reply: 'Built.', script: { name: 'Two marks', source: SOURCE, data: [] } },
  { ok: true, disposition: 'answer', turn: 'answer', reply: 'Push down is already a signal of its own.', notUnderstood: [], unavailable: [] }]
const mount = (props = {}) => {
  const list = turns()
  return render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
    converse={vi.fn(async () => list.shift())} engineChart={CHART} {...props} />)
}
const say = async (words) => {
  await act(async () => { fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: words } }) })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
}
const offer = () => screen.queryByTestId('create-indicator-alert-offer')

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = ''; resetScriptLaneForTests(); H.saves.length = 0 })

describe('an alert asked for on a mark that is already drawn', () => {
  it('is one press: saved once, and closed with the signal to open the form on', async () => {
    const onClose = vi.fn()
    mount({ onClose })
    await say('two marks')
    await waitFor(() => expect(screen.queryByTestId('create-indicator-standin-add')).toBeTruthy(), { timeout: 8000 })
    expect(offer(), 'CONTROL: no alert was asked for').toBeNull()
    await say('now an alert for the down one')
    await waitFor(() => expect(offer()).toBeTruthy(), { timeout: 8000 })
    expect(offer().textContent).toBe('Add to chart and set an alert on Push down')
    await act(async () => { fireEvent.click(offer()) })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(H.saves).toHaveLength(1)
    expect(onClose.mock.calls[0][0]).toMatchObject({ alertOn: { plotKey: 'dn' }, receipt: { insight: { defId: 'u_00000000a001' } } })
  }, 30000)
  it('⭐ (2027-01-02) a formula build offers it under its own reply, and the save closes with the signal', async () => {
    const onClose = vi.fn(), tree = { type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 40 }] }
    mount({ onClose, converse: vi.fn(async ({ state }) => ({ ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [], reply: 'An arrow on any bar that closes above 40.',
      envelope: { contract: 'uct.authoring.patch/1', baseRevision: state ? state.revision : 0, disposition: 'change', ops: [
        { op: 'create', name: 'Above forty', placement: 'price', primary: 'up', outputs: [{ key: 'up', label: 'Above forty', tree }] },
        { op: 'set_marker', output: 'up', shape: 'arrowUp', position: 'belowBar', color: '#089981', text: 'Up' }] } })) })
    await say('mark closes above 40 and alert me')
    await waitFor(() => expect(offer()).toBeTruthy(), { timeout: 8000 })
    expect(offer().textContent).toBe('Add to chart and set an alert on Close above 40')
    await act(async () => { fireEvent.click(offer()) })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 8000 })
    expect(H.saves).toHaveLength(1)
    expect(onClose.mock.calls[0][0]).toMatchObject({ alertOn: { plotKey: 'up' }, receipt: { insight: { defId: 'u_00000000a001' } } })
  }, 30000)
  it('⭐ (2027-01-02) a saved program changed by asking is saved as its next version, then the form opens', async () => {
    const onClose = vi.fn(), made = definitionFromScript({ source: SOURCE, name: 'Two marks', reply: '' }, { name: 'Two marks', pane: 'price', inputs: {}, outputs: { up: { type: 'marker', label: 'Push up' }, dn: { type: 'marker', label: 'Push down' } } })
    const row = { def_id: 'u_00000000a009', version: 3, definition: { ...made, id: 'u_00000000a009', version: 3 } }
    mount({ onClose, editRow: row, converse: vi.fn(async () => ({ ...turns()[0], reply: 'Push down is every 5 bars now.', script: { name: 'Two marks', source: SOURCE.replace('% 7', '% 5'), data: [] } })) })
    await say('make the down one every 5 bars and alert me on it')
    await waitFor(() => expect(offer()).toBeTruthy(), { timeout: 8000 })
    expect(offer().textContent).toBe('Save changes and set an alert on Push down')
    await act(async () => { fireEvent.click(offer()) })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 8000 })
    expect(H.saves).toHaveLength(1)
    expect(onClose.mock.calls[0][0]).toMatchObject({ alertOn: { plotKey: 'dn' } })
  }, 30000)
  it('CONTROL: "Add to chart" itself opens no alert form', async () => {
    const onClose = vi.fn()
    mount({ onClose })
    await say('two marks')
    await waitFor(() => expect(screen.queryByTestId('create-indicator-standin-add')).toBeTruthy(), { timeout: 8000 })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-standin-add')) })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onClose.mock.calls[0][0].alertOn).toBeUndefined()
  }, 30000)
})
