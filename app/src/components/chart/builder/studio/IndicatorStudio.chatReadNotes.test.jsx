// ⭐ (2026-12-28) THE CHAT CARD OF THE PROGRAM ON THE CHART SAYS WHY ITS PANE IS EMPTY. In jsdom with the real studio and
// the real sandbox (harness as `IndicatorStudio.startCode.test.jsx`); the chart's answer about its reads is the one
// thing stood in for (jsdom has no chart run to ask), so this holds the WIRING: which card asks, about which program.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = () => ({ outputs: [] })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
vi.mock('../editor/CodeEditor', () => ({ default: null }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc, defId) => ({ ok: true, row: { def_id: defId || 'u_00000000n001', version: 1, rev: 1 } })),
  fetchDefinitionHistory: vi.fn(async () => ({ ok: true, versions: [] })),
}))
const asked = vi.hoisted(() => ({ calls: [], answer: () => ({ pending: false, notes: [] }) }))
vi.mock('../inspect/jsInspection', async (orig) => ({
  ...(await orig()),
  readNotesOf: vi.fn(async (source, chart, opts) => { asked.calls.push({ source, chart, opts }); return asked.answer(source) }),
}))

import IndicatorStudio from './IndicatorStudio'
import { resetScriptLaneForTests } from './scriptLane'
import { STARTER_SCRIPT } from './starterScript'

function bars(n = 80) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10 + i, high: 11 + i, low: 9 + i, close: 10 + i, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
const CHART = { bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }
const WHY = 'SCR:SHORT_FLOAT_PCT on AAPL holds no values yet. It reads empty here.'
const mount = () => render(
  <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
    converse={vi.fn()} engineChart={CHART} />,
)
const start = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-start-code')) })
  await waitFor(() => expect(screen.queryByTestId('create-indicator-view-tabs')).toBeTruthy())
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-tab-chat')) })
}
const note = () => screen.queryByTestId('create-indicator-standin-read-notes')

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = ''; asked.calls.length = 0; asked.answer = () => ({ pending: false, notes: [] }); resetScriptLaneForTests(); vi.unstubAllEnvs() })

describe('the Chat card of the program drawn on the chart', () => {
  it('says what the chart could not give it, inside that card, asked about THAT program on THIS chart', async () => {
    asked.answer = () => ({ pending: false, notes: [WHY] })
    mount()
    await start()
    await waitFor(() => expect(note()).toBeTruthy(), { timeout: 5000 })
    expect(note().textContent).toBe(WHY)
    const card = screen.getByTestId('create-indicator-standin')
    expect(card.contains(note())).toBe(true)
    expect(card.textContent).toContain('It is drawn on your chart now.')
    const chat = asked.calls.filter((c) => c.source === STARTER_SCRIPT)
    expect(chat.length).toBeGreaterThan(0)
    expect(chat[0].chart).toBe(CHART)
  })

  it('⭐ (2026-12-29) a program the chart did not draw: the card does not say "drawn", and gives the reason', async () => {
    const STOP = 'It is not drawn: it reads the 60-minute timeframe, and this chart\'s bars are a day or longer.'
    asked.answer = () => ({ pending: false, notes: [STOP], notDrawn: true })
    mount()
    await start()
    await waitFor(() => expect(note()).toBeTruthy(), { timeout: 5000 })
    const card = screen.getByTestId('create-indicator-standin')
    expect(note().textContent).toBe(STOP)
    expect(card.textContent).not.toContain('It is drawn on your chart now')
    expect(screen.getByTestId('create-indicator-standin-drawn').textContent).toBe('This chart does not draw it: the reason is below. Nothing is added until you say so.')
  })

  it('⛔ CONTROL: a program the chart reads in full has no such note', async () => {
    mount()
    await start()
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    expect(asked.calls.length).toBeGreaterThan(0)                    // it WAS asked; there was nothing to say
    expect(note()).toBeNull()
    expect(screen.getByTestId('create-indicator-standin').textContent).toContain('It is drawn on your chart now.')
  })
})
