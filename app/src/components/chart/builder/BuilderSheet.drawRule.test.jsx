// ⭐⭐ G2 — DRAW WHAT YOU MEAN, IN THE SHEET: the start view's "Mark the bars I mean" opens the editor with the draw
// panel open; marks made there are the sheet's own H5 marks; the proposed rule lands in the formula field ONLY on
// "Use this rule", and then the marks are re-checked against the formula the field holds (H5's panel).
import { act, render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import { AuthContext } from '../../../context/AuthContext'
import BuilderSheet from './BuilderSheet'

const SPIKES = [80, 130, 190, 240]
const BARS = Array.from({ length: 260 }, (_, i) => {
  const c = 100 + 0.05 * i + 3 * Math.sin(i / 7)
  const v = SPIKES.includes(i) ? 4000 : 1000 + ((i * 37) % 11) * 20
  return { t: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10), o: c, h: c + 1, l: c - 1, c, v }
})

beforeEach(() => {
  vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '1')
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ definitions: [] }) })))
})
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

function mount() {
  return render(
    <AuthContext.Provider value={{ user: { id: 7 }, isPaid: true, loading: false }}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
        <BuilderSheet open onClose={() => {}} onSaved={() => {}} settings={null} onChange={() => {}}
          bars={BARS} sym="AAPL" tf="D" />
      </SWRConfig>
    </AuthContext.Provider>,
  )
}

describe('BuilderSheet — G2 draw what you mean', () => {
  it('⭐⭐ start → mark → propose → nothing applied until "Use this rule" → the field holds the rule', async () => {
    mount()
    await act(async () => { await Promise.resolve() })
    fireEvent.click(await screen.findByTestId('start-draw'))
    const panel = await screen.findByTestId('draw-rule')
    expect(panel.open).toBe(true)
    const box = screen.getByLabelText('Formula')
    expect(box.value || box.textContent || '').toBe('')
    for (const i of SPIKES) {
      fireEvent.change(screen.getByTestId('draw-date'), { target: { value: BARS[i].t } })
      fireEvent.click(screen.getByTestId('draw-date-go'))
      fireEvent.click(screen.getByTestId('draw-mark-setup'))
    }
    expect(screen.getAllByTestId('draw-mark-row')).toHaveLength(4)
    fireEvent.click(screen.getByTestId('draw-propose'))
    const summary = await screen.findByTestId('draw-summary')
    expect(summary.textContent).toContain('Catches 4 of your 4 marked setups')
    const source = screen.getByTestId('draw-source').textContent
    // ⛔ nothing in the field before the press
    expect(screen.getByLabelText('Formula').value || '').toBe('')
    fireEvent.click(screen.getByTestId('draw-apply'))
    await waitFor(() => expect(screen.getByLabelText('Formula').value).toBe(source))
    // ⭐ and the marks now answer for the formula the field holds (H5's panel, the engine's check)
    const marksSummary = await screen.findByTestId('marks-summary', {}, { timeout: 4000 })
    expect(marksSummary.textContent).toContain('4 pass · 0 fail')
  })
})
