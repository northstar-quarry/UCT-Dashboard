// ⭐⭐ G2 — the panel: marks made here are H5 marks; a proposal shows the engine's counts; a listed bar can be marked
// "not this one" (and the proposal is re-made); nothing is applied before "Use this rule"; refusals by name.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import DrawRulePanel from './DrawRulePanel'
import { addMark, markFor, removeMark } from './expectations'

const SPIKES = [80, 130, 190, 240]
const BARS = Array.from({ length: 260 }, (_, i) => {
  const c = 100 + 0.05 * i + 3 * Math.sin(i / 7)
  const v = SPIKES.includes(i) || i === 150 ? 4000 : 1000 + ((i * 37) % 11) * 20
  return { t: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10), o: c, h: c + 1, l: c - 1, c, v }
})

function Host({ onApply, initial = [], sym = 'AAPL', tf = 'D' }) {
  const [marks, setMarks] = useState(initial)
  const onMark = (index, expect) => {
    const m = markFor({ bars: BARS, index, symbol: sym, tf, output: 'value', expect })
    if (m) setMarks((prev) => addMark(prev, m))
  }
  return (
    <DrawRulePanel bars={BARS} sym={sym} tf={tf} marks={marks} output="value" defaultOpen
      onMark={sym && tf ? onMark : null} onRemoveMark={(m) => setMarks((prev) => removeMark(prev, m))} onApply={onApply} />
  )
}
const setupMarks = SPIKES.map((i) => ({ t: BARS[i].t, symbol: 'AAPL', tf: 'D', output: 'value', expect: true }))

afterEach(() => { cleanup(); vi.unstubAllEnvs() })

describe('DrawRulePanel', () => {
  it('⭐⭐ marks a bar by date, proposes a rule with the engine\'s counts, and applies only on the press', async () => {
    vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '1')
    const onApply = vi.fn()
    render(<Host onApply={onApply} initial={setupMarks.slice(1)} />)
    fireEvent.change(screen.getByTestId('draw-date'), { target: { value: BARS[80].t } })
    fireEvent.click(screen.getByTestId('draw-date-go'))
    expect(screen.getByTestId('draw-picked').textContent).toContain(BARS[80].t)
    fireEvent.click(screen.getByTestId('draw-mark-setup'))
    expect(screen.getAllByTestId('draw-mark-row')).toHaveLength(4)
    fireEvent.click(screen.getByTestId('draw-propose'))
    const summary = await screen.findByTestId('draw-summary')
    expect(summary.textContent).toContain('Catches 4 of your 4 marked setups')
    expect(summary.textContent).toContain('Counted by the engine')
    expect(onApply).not.toHaveBeenCalled()
    const source = screen.getByTestId('draw-source').textContent
    fireEvent.click(screen.getByTestId('draw-apply'))
    expect(onApply).toHaveBeenCalledWith({ source })
    expect(screen.getByTestId('draw-applied')).toBeTruthy()
  })

  it('⭐ a listed bar marked "not this one" re-makes the proposal, and says where it still fires', async () => {
    vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '1')
    render(<Host onApply={vi.fn()} initial={setupMarks} />)
    fireEvent.click(screen.getByTestId('draw-propose'))
    await screen.findByTestId('draw-summary')
    const rows = screen.queryAllByTestId('draw-extra-row')
    if (rows.length) {
      const first = rows[0].textContent.slice(0, 10)
      fireEvent.click(screen.getAllByTestId('draw-extra-not')[0])
      const summary = await screen.findByTestId('draw-summary')
      expect(summary.textContent).toContain('"not this one" bars')
      expect(screen.queryAllByTestId('draw-extra-row').map((r) => r.textContent.slice(0, 10))).not.toContain(first)
      // either the new proposal excludes it, or it says plainly that it still fires there
      const still = screen.queryAllByTestId('draw-wrong-not').map((r) => r.textContent)
      expect(still.length === 0 || still.includes(first)).toBe(true)
    } else {
      expect(screen.getByTestId('draw-exact')).toBeTruthy()
    }
  })

  it('one mark is refused by name, and a chart with no symbol cannot be marked', async () => {
    vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '1')
    render(<Host onApply={vi.fn()} initial={setupMarks.slice(0, 1)} />)
    fireEvent.click(screen.getByTestId('draw-propose'))
    const r = await screen.findByTestId('draw-refusal')
    expect(r.getAttribute('data-code')).toBe('draw:too-few-setups')
    cleanup()
    render(<Host onApply={vi.fn()} sym={null} />)
    expect(screen.getByTestId('draw-cannot-mark').textContent).toContain('names no symbol or timeframe')
  })

  it('where the member-script engine is off, the proposal is refused by name, never shown', async () => {
    vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '0')
    render(<Host onApply={vi.fn()} initial={setupMarks} />)
    fireEvent.click(screen.getByTestId('draw-propose'))
    const r = await screen.findByTestId('draw-refusal')
    expect(r.getAttribute('data-code')).toBe('draw:cannot-measure')
    expect(screen.queryByTestId('draw-proposal')).toBeNull()
  })
})
