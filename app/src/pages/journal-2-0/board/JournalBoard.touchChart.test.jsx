// A board's chart on every touch screen is the one Charts itself has there. On a tablet it was the computer's: its row of drawing
// tools lay over the day's prices and under the chart's own "…" (2026-12-28). The other widgets of a tablet's board stay as they are.
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const screenKind = vi.hoisted(() => ({ touch: false }))
vi.mock('../../../hooks/useBreakpoint', async (real) => ({ ...(await real()), useIsTouch: () => screenKind.touch }))
vi.mock('react-grid-layout', () => ({ default: ({ children }) => <div>{children}</div>, WidthProvider: C => C }))
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('./PartWidget', () => ({ default: ({ part, phone }) => <div data-part={part} data-phone={String(Boolean(phone))} />, BOUND_PARTS: [] }))
import JournalBoard from './JournalBoard'
import { boardFromPreset } from './boardModel'
import { PRESETS } from './presets'
import { TYPES } from './widgetRegistry'

const BOARD = boardFromPreset(PRESETS.find(p => p.id === 'trades'), 'b-1', TYPES)
const VIEW = { range: { kind: 'all' }, accountId: 'acc-1', scope: null }
/** { chart: true, 'open-book': false }: which parts were asked for in the shape for a finger */
function shapes({ touch, phone }) {
  screenKind.touch = touch
  render(<MemoryRouter><JournalBoard board={BOARD} cards={{}} view={VIEW} phone={phone} api={{}} onSettings={() => {}} /></MemoryRouter>)
  const out = Object.fromEntries([...screen.getByTestId('journal-board').querySelectorAll('[data-part]')].map(e => [e.dataset.part, e.dataset.phone === 'true']))
  cleanup()
  return out
}
afterEach(cleanup)

it('a computer has the computer\'s chart, a tablet and a phone the one for a finger', () => {
  const desk = shapes({ touch: false, phone: false }), tablet = shapes({ touch: true, phone: false }), hand = shapes({ touch: true, phone: true })
  const others = Object.keys(desk).filter(k => k !== 'chart')
  expect(others.length).toBeGreaterThan(0)
  expect([desk.chart, tablet.chart, hand.chart]).toEqual([false, true, true])
  for (const k of others) expect([k, desk[k], tablet[k]]).toEqual([k, false, false])
})
