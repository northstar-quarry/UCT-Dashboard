// ⭐ (2027-01-01) "Show it" under a program: its newest mark is read by the engine the chart draws with, and the chart is asked to
// move there. Ten builds of 117 worked and looked empty, their newest signal being further back than the screen shows.
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import { resetScriptColumns, warmScriptLane } from '../../engine/scriptColumns'
import { definitionFromScript } from '../authoring/jsScriptAnswer.js'
import { mergeChartSettings } from '../../chartDefaults'
import { newestMark, lastWords } from './fireCount'
import '../../engine/jsLane/install.js'

vi.mock('../inspect/markCompute', () => {
  const compute = () => ({ outputs: [] })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
vi.mock('../editor/CodeEditor', () => ({ default: null }))
import IndicatorStudio from './IndicatorStudio'
import { resetScriptLaneForTests } from './scriptLane'

const BARS = Array.from({ length: 400 }, (_, i) => ({ t: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), o: 10 + i, h: 12 + i, l: 9 + i, c: 11 + i, v: 1000 }))
const SRC = `indicator({ name: 'Two marks', pane: 'price', inputs: {}, outputs: { line: { type: 'line', label: 'Close' },
  up: { type: 'marker', label: 'Up', position: 'below', shape: 'triangleUp' }, down: { type: 'marker', label: 'Down', position: 'above', shape: 'triangleDown' } },
  compute(bar) { return { line: bar.close, up: bar.index === 30 || bar.index === 120, down: bar.index === 200 } } })`
beforeAll(async () => { await warmScriptLane() })
afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); resetScriptColumns(); resetScriptLaneForTests() })

describe('the newest mark of a program', () => {
  it('is the newest of ALL its signals, read by the chart\'s own engine', async () => {
    const r = runScript(await loadSandbox(), SRC, { bars: BARS })
    const def = definitionFromScript({ source: SRC }, r.meta, { id: 'u_0000newmark1' })
    const f = newestMark(registry.computeFor, def, BARS, { sym: 'AAPL', tf: 'D' })
    expect(f && f.lastBar).toBe(BARS[200].t)
    expect(lastWords(f)).toBe('Last on Jul 20')
  })
  it('moves the chart from the finished card', async () => {
    const onShowBar = vi.fn()
    const converse = vi.fn(async () => ({ ok: true, turn: 'js', reply: 'Built.', script: { name: 'Two marks', source: SRC, data: [] } }))
    render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
      converse={converse} onShowBar={onShowBar} engineChart={{ bars: BARS, ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} />)
    await act(async () => { fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'two marks' } }) })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    await waitFor(() => expect(screen.queryByTestId('create-indicator-show-last')).toBeTruthy(), { timeout: 8000 })
    expect(screen.getByTestId('create-indicator-standin').textContent).toContain('Newest mark: Jul 20')
    fireEvent.click(screen.getByTestId('create-indicator-show-last'))
    expect(onShowBar).toHaveBeenCalledWith(BARS[200].t)
  }, 20000)
})
