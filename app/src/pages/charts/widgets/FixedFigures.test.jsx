// (2026-11-29, zero shifts: the day change's width moved the row after it on every quote, and its arrival after the paint
// moved the timeframe strip) a live number lays out at its widest like shape, whatever the value, and before the first
// quote its room is already there. jsdom lays nothing out: the rails are the sizer's SHAPE (value-independent), the
// pending reservation, and the stylesheet wire that stacks the two in one cell.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('../../../hooks/useRealtimePrices', () => ({ default: vi.fn() }))
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({ default: vi.fn(() => ({})), pickFreshPrice: (a, b) => a?.price ?? b?.price ?? null }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: 'dark' }) }))
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import ChartDayGain from './ChartDayGain'
import { __resetStickyShapesForTests, stickyShape, zeroShape } from './fixedFiguresShape'

// the sizer's shape, as it draws it (its pieces' data-sz, SizerText): it has no text of its own
const sizerText = (c) => [...c.querySelectorAll('[data-fixed-figures-sizer]')].map((e) => [...e.querySelectorAll('[data-sz]')].map((z) => z.getAttribute('data-sz')).join(''))

describe('zeroShape', () => {
  it('every digit 0, no sign, at least two integer digits', () => {
    expect(zeroShape(9.66)).toBe('00.00')
    expect(zeroShape(-1.2)).toBe('00.00')
    expect(zeroShape(123.456)).toBe('000.00')
    expect(zeroShape('-11.75')).toBe('00.00')
    expect(zeroShape(NaN)).toBe('00.00')
  })
})

describe('stickyShape', () => {
  beforeEach(() => __resetStickyShapesForTests())
  it('keeps the widest shape a key has had: crossing 99.99 -> 100.00 widens once and never narrows back', () => {
    expect(stickyShape('X|abs', 99.99)).toBe('00.00')
    expect(stickyShape('X|abs', 100.0)).toBe('000.00')
    expect(stickyShape('X|abs', 99.99)).toBe('000.00')
    expect(stickyShape('X|abs', 1.5)).toBe('000.00')
    expect(stickyShape('Y|abs', 1.5)).toBe('00.00')   // per key
  })
})

describe('ChartDayGain keeps its width', () => {
  beforeEach(() => { vi.clearAllMocks(); __resetStickyShapesForTests() })
  const at = (q, props = {}) => {
    useRealtimePrices.mockReturnValue({ prices: { AAA: q } })
    return render(<ChartDayGain sym="AAA" {...props} />)
  }

  it('the sizer is the same for an up tick, a down tick and a wider one: the width cannot move with the value', () => {
    const a = at({ price: 10, prev_close: 9, change: 0.12, change_pct: 1.2 })
    const b = at({ price: 10, prev_close: 9, change: -9.87, change_pct: -9.99 })
    const c = at({ price: 10, prev_close: 9, change: 1.0, change_pct: 10.01 })
    const shapes = [a, b, c].map((r) => sizerText(r.container))
    expect(shapes[0]).toEqual(['+00.00 (+00.00%)'])
    expect(shapes[1]).toEqual(shapes[0])
    expect(shapes[2]).toEqual(shapes[0])
  })

  it('split readout (the integrated header): the sizer carries the same markup as the shown figures', () => {
    const { container } = at({ price: 10, prev_close: 9, change: -0.5, change_pct: -5.26 }, { splitPct: true })
    const sizer = container.querySelector('[data-fixed-figures-sizer]')
    expect(sizer.querySelector('[data-dg-pct]')).not.toBeNull()
    expect(sizer.getAttribute('aria-hidden')).toBe('true')
    expect(sizer.closest('[data-day-gain]').getAttribute('data-day-gain')).toBe('down')
  })

  it('⛔ after a wider value, a narrower one keeps the wider sizer (the readout never narrows back)', () => {
    const wide = at({ price: 10, prev_close: 9, change: 100.0, change_pct: 1.2 })
    expect(sizerText(wide.container)).toEqual(['+000.00 (+00.00%)'])
    wide.unmount()
    const back = at({ price: 10, prev_close: 9, change: 99.99, change_pct: 1.2 })
    expect(sizerText(back.container)).toEqual(['+000.00 (+00.00%)'])
  })

  it('before the first quote: nothing (no reserved room a quote that never comes would hold open)', () => {
    const { container } = at({})
    expect(container.firstChild).toBeNull()
  })

  // ⛔ (review: copy, the agent and tests read the readout's text) the readout's text is ONLY the visible value
  it('textContent is the visible value only, never the hidden shape', () => {
    const a = at({ price: 10, prev_close: 9, change: 0.42, change_pct: 4.4 })
    expect(a.container.querySelector('[data-day-gain]').textContent).toBe('+0.42 (+4.40%)')
    a.unmount()
    const b = at({ price: 10, prev_close: 9, change: -0.5, change_pct: -5.26 }, { splitPct: true })
    expect(b.container.querySelector('[data-day-gain]').textContent).toBe('-0.50 (-5.26%)')
    expect(b.container.querySelector('[data-fixed-figures-sizer]').textContent).toBe('')
  })

  it('the stylesheet stacks the shown figures and the hidden sizer in ONE cell, in tabular figures', () => {
    const css = readFileSync(join(process.cwd(), 'src/pages/charts/ChartsWorkspace.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.fixedFigures\s*\{[^}]*display:\s*inline-grid;[^}]*font-variant-numeric:\s*tabular-nums;/)
    expect(css).toMatch(/\.fixedFigures > \*\s*\{[^}]*grid-area:\s*1 \/ 1;/)
    expect(css).toMatch(/\.fixedFiguresSizer\s*\{[^}]*visibility:\s*hidden;/)
    expect(css).toMatch(/\.fixedFiguresSizer \[data-sz\]::before\s*\{\s*content:\s*attr\(data-sz\);/)
  })
})
