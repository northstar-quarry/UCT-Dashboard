// ⭐ LEARNING LOOP P3 -- "Not what I meant" sits on a reply that BUILT something (never on a refusal), and one press
// posts the member's ask, the built summary, the lane and the chart to POST /api/indicator-demand/not-what-i-meant.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({
    outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map((_, i) => (i >= bars.length - 3 ? 1 : 0)) })),
  })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})

import IndicatorStudio from './IndicatorStudio'

const tree = {
  type: 'op', name: '<', args: [{ type: 'series', name: 'low' }, { type: 'offset', value: 1, args: [
    { type: 'call', name: 'lowest', args: [{ type: 'series', name: 'low' }, { type: 'num', value: 10 }] }] }],
}
const BUILT = {
  ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [],
  reply: 'Built it on the price chart: a green up arrow under any bar whose low breaks the prior 10-bar low.',
  envelope: {
    contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change',
    ops: [
      { op: 'create', name: 'Low Break', placement: 'price', primary: 'lb', outputs: [{ key: 'lb', label: 'Low Break', tree }] },
      { op: 'set_marker', output: 'lb', shape: 'arrowUp', position: 'belowBar', color: '#089981', text: 'LB' },
    ],
  },
}
const REPLIES = {
  'schaff trend cycle': { ok: false, gate: 'named:formula', notUnderstood: [], unavailable: [],
    reason: "the UCT Agent did not build that named indicator to UCT's checked formula, so nothing was changed -- Schaff Trend Cycle" },
  'low breaks the prior 10 bar low': BUILT,
}

function bars(n = 120) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}

function mount() {
  const converse = vi.fn(async ({ message, state }) => {
    const r = REPLIES[message]
    return r.envelope ? { ...r, envelope: { ...r.envelope, baseRevision: state ? state.revision : 0 } } : r
  })
  render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
      converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} />,
  )
}
async function say(text) {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}
function notMeantFetch() {
  const calls = []
  vi.stubGlobal('fetch', vi.fn((url, init) => {
    if (url === '/api/indicator-demand/not-what-i-meant') calls.push(JSON.parse(init.body))
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
  }))
  return calls
}

afterEach(() => { cleanup(); registry.clearUserDefinitions(); vi.unstubAllGlobals() })

describe('Not what I meant', () => {
  it('a build reply offers it; a press posts the ask, what was built and the chart, then says thanks', async () => {
    const calls = notMeantFetch()
    mount()
    await say('low breaks the prior 10 bar low')
    const btn = screen.getByRole('button', { name: /not what i meant/i })
    await act(async () => { fireEvent.click(btn) })
    await waitFor(() => expect(screen.getByTestId('create-indicator-not-meant-done').textContent).toBe('Thanks, noted'))
    expect(calls).toHaveLength(1)
    const [c] = calls
    expect(c.request).toBe('low breaks the prior 10 bar low')
    expect(c.lane).toBe('formula')
    expect(c.chart).toEqual({ sym: 'AAPL', tf: 'D' })
    expect(c.followup).toBe(false)
    expect(typeof c.built === 'string' && c.built.length > 0).toBe(true)
  })

  it('a refusal never offers it', async () => {
    notMeantFetch()
    mount()
    await say('schaff trend cycle')
    expect(screen.getByTestId('create-indicator-refusal')).toBeTruthy()
    expect(screen.queryByTestId('create-indicator-not-meant')).toBeNull()
  })

  it('a second ask that builds is sent as a follow-up', async () => {
    const calls = notMeantFetch()
    mount()
    await say('schaff trend cycle')
    await say('low breaks the prior 10 bar low')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-not-meant')) })
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].followup).toBe(true)
  })
})
