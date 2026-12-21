// Lane Y7: the visible ⋯ door opens THE SAME menu as the hold / right-click, through the same handler.
// (Touch-only visibility is CSS: tests/test_touch_menu_paths.py::test_the_door_is_touch_only_44px_and_named.)
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, test, expect, beforeEach, describe } from 'vitest'

vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ toggle: vi.fn(), isFlagged: () => false }) }))
vi.mock('../../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null, setTag: vi.fn(), removeTag: vi.fn() }) }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({
  default: () => ({ createAlert: vi.fn(), deleteAlert: vi.fn(), getAlertsForSym: () => [], hasAlert: () => false }),
}))
vi.mock('../../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
vi.mock('../../hooks/useBreakpoint', () => ({ useIsTouch: () => false, useIsPhone: () => false }))
vi.mock('../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../hooks/useTickerTweets', () => ({ default: () => ({ data: [] }) }))
vi.mock('../../hooks/useFilingWatch', () => ({
  default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING', getWatch: () => null, createOrReactivate: vi.fn(), suspend: vi.fn() }),
}))
vi.mock('../chart/pane/ChartPane', () => ({ default: () => <div data-testid="chart-pane" /> }))
vi.mock('../voice/CompassAssistButton', () => ({ default: () => null }))

import MoreDoor, { doorEvent } from './MoreDoor'
import TickerActionsMenu, { useTickerActions } from '../TickerActions'
import { TickerHubProvider, useTickerHub } from './TickerHubContext'
import TickerHubSheet from './TickerHubSheet'

beforeEach(() => {
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => [] }))
})

describe('MoreDoor', () => {
  test('is named "More actions for <thing>" and announces a menu', () => {
    render(<MoreDoor label="NVDA" onOpen={() => {}} />)
    const b = screen.getByRole('button', { name: 'More actions for NVDA' })
    expect(b).toHaveAttribute('aria-haspopup', 'menu')
    expect(b).toHaveAttribute('type', 'button')
  })

  test('hands its handler an event anchored on the button, the shape a hold hands it', () => {
    const onOpen = vi.fn()
    render(<MoreDoor label="X" onOpen={onOpen} />)
    const b = screen.getByRole('button', { name: 'More actions for X' })
    b.getBoundingClientRect = () => ({ left: 100, top: 20, right: 144, bottom: 64, width: 44, height: 44 })
    fireEvent.click(b)
    expect(onOpen).toHaveBeenCalledTimes(1)
    const e = onOpen.mock.calls[0][0]
    expect(e.clientX).toBe(122)
    expect(e.clientY).toBe(64)
    expect(e.currentTarget).toBe(b)
    expect(e.target).toBe(b)
    expect(e.currentTarget.ownerDocument).toBe(document)
    expect(() => { e.preventDefault(); e.stopPropagation() }).not.toThrow()
    expect(doorEvent(b).type).toBe('moredoor')
  })

  test("its press and tap never reach the row it sits in (the row's own hold, swipe and select)", () => {
    const rowDown = vi.fn(); const rowClick = vi.fn(); const rowCtx = vi.fn()
    render(
      <div onPointerDown={rowDown} onClick={rowClick} onContextMenu={rowCtx}>
        <MoreDoor label="R" onOpen={() => {}} />
      </div>,
    )
    const b = screen.getByRole('button', { name: 'More actions for R' })
    fireEvent.pointerDown(b)
    fireEvent.click(b)
    fireEvent.contextMenu(b)
    expect(rowDown).not.toHaveBeenCalled()
    expect(rowClick).not.toHaveBeenCalled()
    expect(rowCtx).not.toHaveBeenCalled()
  })
})

// The ticker menu (TickerActions) reached by a right-click / hold on a ticker, and by the ⋯ door: the same items.
function itemNames() {
  return [...document.querySelectorAll('button')]
    .map((b) => b.getAttribute('aria-label') || b.textContent.trim())
    .filter((n) => n && !/^More actions for|^hold NVDA$/.test(n))
}

function Both() {
  const ta = useTickerActions()
  return (
    <>
      <span {...ta.longPressProps('NVDA')}>hold NVDA</span>
      <MoreDoor label="NVDA" onOpen={(e) => ta.openMenu(e, 'NVDA')} />
      {ta.menu && <TickerActionsMenu menu={ta.menu} onClose={ta.closeMenu} />}
      <button type="button" onClick={ta.closeMenu}>close-menu</button>
    </>
  )
}

test('the door opens the very menu a right-click (and the hold) opens, item for item', () => {
  render(<MemoryRouter><Both /></MemoryRouter>)
  const baseline = itemNames()
  fireEvent.contextMenu(screen.getByText('hold NVDA'))
  const fromHold = itemNames().filter((n) => !baseline.includes(n))
  expect(fromHold.length).toBeGreaterThan(3)
  fireEvent.click(screen.getByText('close-menu'))
  expect(itemNames()).toEqual(baseline)
  fireEvent.click(screen.getByRole('button', { name: 'More actions for NVDA' }))
  const fromDoor = itemNames().filter((n) => !baseline.includes(n))
  expect(fromDoor).toEqual(fromHold)
})

test('a touch hold on the ticker opens that same menu too', () => {
  vi.useFakeTimers()
  try {
    render(<MemoryRouter><Both /></MemoryRouter>)
    const baseline = itemNames()
    fireEvent.pointerDown(screen.getByText('hold NVDA'), { pointerType: 'touch', clientX: 5, clientY: 5 })
    act(() => { vi.advanceTimersByTime(600) })
    const fromHold = itemNames().filter((n) => !baseline.includes(n))
    fireEvent.click(screen.getByText('close-menu'))
    fireEvent.click(screen.getByRole('button', { name: 'More actions for NVDA' }))
    expect(itemNames().filter((n) => !baseline.includes(n))).toEqual(fromHold)
  } finally { vi.useRealTimers() }
})

function OpenHub() {
  const { openTicker } = useTickerHub()
  return <button type="button" onClick={() => openTicker('AAPL')}>open AAPL</button>
}

test("the ticker hub sheet (what a tap on a ticker opens on touch) carries the ticker menu's ⋯ door", async () => {
  render(
    <MemoryRouter>
      <TickerHubProvider>
        <OpenHub />
        <TickerHubSheet />
      </TickerHubProvider>
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByText('open AAPL'))
  const door = await screen.findByRole('button', { name: 'More actions for AAPL' })
  expect(screen.queryByText('Set alert')).toBeNull()
  fireEvent.click(door)
  expect(await screen.findByText('Set alert')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /compare aapl with/i })).toBeInTheDocument()
})
