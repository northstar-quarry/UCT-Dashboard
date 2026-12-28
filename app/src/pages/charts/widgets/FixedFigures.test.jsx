// (2026-11-29, zero shifts: the day change's width moved the row after it on every quote, and its arrival after the paint
// moved the timeframe strip) a live number lays out at its widest like shape, whatever the value, and before the first
// quote its room is already there. jsdom lays nothing out: the rails are the sizer's SHAPE (value-independent), the
// pending reservation, and the stylesheet wire that stacks the two in one cell.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('../../../hooks/useRealtimePrices', () => ({ default: vi.fn() }))
vi.mock('../../../hooks/useHeaderQuote', async () => { const { default: rt } = await import('../../../hooks/useRealtimePrices'); return { default: (s) => rt([s])?.prices?.[s] || null } })
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({ default: vi.fn(() => ({})), pickFreshPrice: (a, b) => a?.price ?? b?.price ?? null }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: 'dark' }) }))
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import ChartDayGain from './ChartDayGain'
import { DAY_GAIN_SHAPE_STORE_NAME, __resetStickyShapesForTests, rememberedShape, stickyShape, zeroShape } from './fixedFiguresShape'

// the sizer's shape, as it draws it (its pieces' data-sz, SizerText): it has no text of its own
const sizerText = (c) => [...c.querySelectorAll('[data-fixed-figures-sizer]')].map((e) => [...e.querySelectorAll('[data-sz]')].map((z) => z.getAttribute('data-sz')).join(''))

describe('zeroShape', () => {
  it('every digit 0, no sign, no padding (the shown width, not a wider one)', () => {
    expect(zeroShape(9.66)).toBe('0.00')
    expect(zeroShape(-1.2)).toBe('0.00')
    expect(zeroShape(12.3)).toBe('00.00')
    expect(zeroShape(123.456)).toBe('000.00')
    expect(zeroShape('-11.75')).toBe('00.00')
    expect(zeroShape(NaN)).toBe('0.00')
  })
})

describe('stickyShape', () => {
  beforeEach(() => { localStorage.clear(); __resetStickyShapesForTests() })
  it('keeps the widest shape a key has had: crossing 99.99 -> 100.00 widens once and never narrows back', () => {
    expect(stickyShape('X|abs', 99.99)).toBe('00.00')
    expect(stickyShape('X|abs', 100.0)).toBe('000.00')
    expect(stickyShape('X|abs', 99.99)).toBe('000.00')
    expect(stickyShape('X|abs', 1.5)).toBe('000.00')
    expect(stickyShape('Y|abs', 1.5)).toBe('0.00')   // per key
  })
  it('is remembered on the device (a repeat open reserves the last shape before its first quote)', () => {
    vi.useFakeTimers()
    try {
      stickyShape('X|pct', 12.5)
      vi.advanceTimersByTime(1500)
      expect(JSON.parse(localStorage.getItem(DAY_GAIN_SHAPE_STORE_NAME))).toEqual([['X|pct', '00.00']])
      __resetStickyShapesForTests()              // a new document
      expect(rememberedShape('X|pct')).toBe('00.00')
      expect(rememberedShape('Z|pct')).toBe('0.00')
    } finally { vi.useRealTimers() }
  })
})

// a time the MARKET CLOCK reads as regular hours, pre-market and post-market (Wed 2026-11-25, ET = UTC-5)
const REGULAR = () => new Date('2026-11-25T16:00:00Z')
const PRE = () => new Date('2026-11-25T12:00:00Z')
const POST = () => new Date('2026-11-25T22:00:00Z')

describe('ChartDayGain keeps its width', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); __resetStickyShapesForTests() })
  const at = (q, props = {}) => {
    useRealtimePrices.mockReturnValue({ prices: { AAA: q } })
    return render(<ChartDayGain sym="AAA" now={REGULAR} {...props} />)
  }

  it('the sizer is the same for an up tick and a down tick of the same shape', () => {
    const a = at({ price: 10, prev_close: 9, change: 0.12, change_pct: 1.2 })
    const b = at({ price: 10, prev_close: 9, change: -9.87, change_pct: -9.99 })
    expect(sizerText(a.container)).toEqual(['+0.00 (+0.00%)'])
    expect(sizerText(b.container)).toEqual(sizerText(a.container))
  })

  it('split readout (the integrated header): the sizer carries the same markup, with no leading space in its % piece', () => {
    const { container } = at({ price: 10, prev_close: 9, change: -0.5, change_pct: -5.26 }, { splitPct: true })
    const sizer = container.querySelector('[data-fixed-figures-sizer]')
    expect(sizer.querySelector('[data-dg-pct]')).not.toBeNull()
    expect(sizer.querySelector('[data-dg-pct] [data-sz]').getAttribute('data-sz')).toBe('(+0.00%)')
    expect(sizer.getAttribute('aria-hidden')).toBe('true')
    expect(sizer.closest('[data-day-gain]').getAttribute('data-day-gain')).toBe('down')
  })

  it('⛔ after a wider value, a narrower one keeps the wider sizer (the readout never narrows back)', () => {
    const wide = at({ price: 10, prev_close: 9, change: 100.0, change_pct: 1.2 })
    expect(sizerText(wide.container)).toEqual(['+000.00 (+0.00%)'])
    wide.unmount()
    const back = at({ price: 10, prev_close: 9, change: 99.99, change_pct: 1.2 })
    expect(sizerText(back.container)).toEqual(['+000.00 (+0.00%)'])
  })

  // ⭐ reserve-for-fit (the lead's ruling): the room before the quote IS the room after it, so the one-row header's fit
  // (its ladder level) cannot change when the quote lands. The sizer is the only thing that sizes the readout.
  it('before the first quote the room is laid out, empty and unreadable, at the shape the readout will have', () => {
    const pending = at({})
    const p = pending.container.querySelector('[data-day-gain-pending]')
    expect(p).not.toBeNull()
    expect(p.getAttribute('aria-hidden')).toBe('true')
    expect(pending.container.querySelectorAll('[data-day-gain]')).toHaveLength(0)
    expect(pending.container.textContent).toBe('')
    const before = sizerText(pending.container)
    pending.unmount()
    const landed = at({ price: 10, prev_close: 9, change: 0.42, change_pct: 4.4 })
    expect(sizerText(landed.container)).toEqual(before)   // the same room: the fit cannot change
  })

  it('a repeat open: the remembered shape is reserved before the quote, and the quote lands in it', () => {
    const first = at({ price: 10, prev_close: 9, change: 12.5, change_pct: 11.1 })
    const shape = sizerText(first.container)
    first.unmount()
    const pending = at({})
    expect(sizerText(pending.container)).toEqual(shape)
    pending.unmount()
    expect(sizerText(at({ price: 10, prev_close: 9, change: 10.25, change_pct: 10.5 }).container)).toEqual(shape)
  })

  // ⛔ (review of #3327) THE UNION of the quote's session and the clock, around the bell (the feed lags the clock)
  it('09:29:59: a first quote with ext_session null keeps the room the clock reserved', () => {
    const r = at({ price: 10, prev_close: 9, change: 0.42, change_pct: 4.4, ext_session: null }, { now: () => new Date('2026-11-25T14:29:59Z') })
    expect(r.container.querySelectorAll('[data-day-gain-pending][style*="hidden"]')).toHaveLength(1)
  })
  it('09:30:05: a quote still saying pre_market (no ext price yet) lands in the room it already had', () => {
    const r = at({ price: 10, prev_close: 9, prev_change: 0.42, prev_change_pct: 4.4, ext_session: 'pre_market' }, { now: () => new Date('2026-11-25T14:30:05Z') })
    const pill = r.container.querySelector('[data-day-gain-pending][style*="hidden"]')
    expect(pill).not.toBeNull()
    expect(pill.textContent).toBe('Pre')
  })
  it('16:00:xx: the room stays reserved through the null gap of the feed (the clock says post)', () => {
    const r = at({ price: 10, prev_close: 9, change: 0.42, change_pct: 4.4, ext_session: null }, { now: () => new Date('2026-11-25T21:00:20Z') })
    const pill = r.container.querySelector('[data-day-gain-pending][style*="hidden"]')
    expect(pill).not.toBeNull()
    expect(pill.textContent).toBe('Post')
  })

  it('pre- and post-market: the extended pill\'s room is reserved (hidden) before its quote, at the remembered shape; not in regular hours', () => {
    // a quote in, without its ext price yet: the quote's session says pre / post
    for (const [sess, label] of [['pre_market', 'Pre'], ['post_market', 'Post']]) {
      const r = at({ price: 10, prev_close: 9, change: 0.42, change_pct: 4.4, prev_change: 0.42, prev_change_pct: 4.4, ext_session: sess })
      const pills = r.container.querySelectorAll('[data-day-gain-pending][aria-hidden="true"]')
      expect(pills).toHaveLength(1)
      expect(pills[0].style.visibility).toBe('hidden')
      expect(pills[0].textContent).toBe(label)
      r.unmount()
    }
    const reg = at({ price: 10, prev_close: 9, change: 0.42, change_pct: 4.4 })   // both regular: no room
    expect(reg.container.querySelectorAll('[data-day-gain-pending]')).toHaveLength(0)
    reg.unmount()
    // no quote at all: the market clock decides
    for (const [now, n] of [[PRE, 2], [POST, 2], [REGULAR, 1]]) {
      const r = at({}, { now })
      expect(r.container.querySelectorAll('[data-day-gain-pending]')).toHaveLength(n)
      r.unmount()
    }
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
