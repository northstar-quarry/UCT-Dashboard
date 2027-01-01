// The parts list under a finished program, in the real studio with the real sandbox: which card carries it, and what a tap
// does (`programParts.js` holds what is listed).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = () => ({ outputs: [] })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
vi.mock('../editor/CodeEditor', () => ({ default: null }))

import IndicatorStudio from './IndicatorStudio'
import { resetScriptLaneForTests } from './scriptLane'

const bars = Array.from({ length: 60 }, (_, i) => ({ time: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i, volume: 1 }))
const CHART = { bars, ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }
const program = (labels) => `indicator({ name: 'Three lines', pane: 'price', inputs: {},
  outputs: { ${labels.map((l, i) => `o${i}: { type: 'line', label: '${l}' }`).join(', ')} },
  compute(bar) { return { ${labels.map((_, i) => `o${i}: bar.close + ${i}`).join(', ')} } } })`
const answer = (labels) => ({ ok: true, turn: 'js', reply: 'Built.', script: { name: 'Three lines', source: program(labels), data: [] } })
const mount = (converse, props = {}) => render(
  <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
    converse={converse} engineChart={CHART} {...props} />,
)
const box = () => screen.getByTestId('create-indicator-input')
const say = async (words) => {
  await act(async () => { fireEvent.change(box(), { target: { value: words } }) })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
}
const names = () => screen.queryAllByTestId('create-indicator-part').map((b) => b.textContent)

afterEach(() => { vi.unstubAllGlobals(); cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = ''; resetScriptLaneForTests() })

describe('the parts of the program on the chart', () => {
  it('are listed by name, and a tap starts a message about one', async () => {
    mount(vi.fn(async () => answer(['Fast EMA', 'Slow EMA', 'Upper band'])))
    await say('two averages and a band')
    await waitFor(() => expect(names()).toEqual(['Fast EMA', 'Slow EMA', 'Upper band']), { timeout: 8000 })
    const part = screen.getAllByTestId('create-indicator-part')[1]
    part.focus()                                       // as a real press does: focus is on the part, not in the box
    await act(async () => { fireEvent.click(part) })
    expect(box().value).toBe('Change Slow EMA: ')
    expect(document.activeElement).toBe(box())
  }, 20000)
  it('follow the newest build, on one card only', async () => {
    const turns = [answer(['Fast EMA', 'Slow EMA', 'Upper band']), answer(['Fast EMA', 'Slow EMA', 'Lower band'])]
    mount(vi.fn(async () => turns.shift()))
    await say('two averages and a band')
    await waitFor(() => expect(names()).toHaveLength(3), { timeout: 8000 })
    await say('make it the lower band')
    await waitFor(() => expect(names()).toEqual(['Fast EMA', 'Slow EMA', 'Lower band']), { timeout: 8000 })
    expect(screen.getAllByTestId('create-indicator-parts')).toHaveLength(1)
  }, 20000)
  it('are only read, never offered as a change, on an account where asking cannot change a program', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).includes('script-lane')
      ? { ok: true, status: 200, json: async () => ({ open: false }) } : { ok: false, status: 404, json: async () => ({}) })))
    mount(vi.fn(async () => answer(['Fast EMA', 'Slow EMA', 'Upper band'])), { onOpenScript: () => {} })
    await say('two averages and a band')
    await waitFor(() => expect(screen.queryByTestId('create-indicator-script-lane-closed')).toBeTruthy(), { timeout: 8000 })
    expect(names()).toEqual(['Fast EMA', 'Slow EMA', 'Upper band'])
    const list = screen.getByTestId('create-indicator-parts')
    expect(list.querySelectorAll('button')).toHaveLength(0)
    expect(list.textContent).not.toContain('Tap')
  }, 20000)
  it('are not listed for a build of one line', async () => {
    mount(vi.fn(async () => answer(['Fast EMA'])))
    await say('an average')
    await waitFor(() => expect(screen.queryByTestId('create-indicator-standin')).toBeTruthy(), { timeout: 8000 })
    expect(screen.queryByTestId('create-indicator-parts')).toBeNull()
  }, 20000)
})
