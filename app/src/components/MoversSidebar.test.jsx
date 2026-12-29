import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { act } from '@testing-library/react'
import { SWRConfig, useSWRConfig } from 'swr'
import { renderWithProviders, screen } from '../test-utils'
import MoversSidebar, { moversTitle } from './MoversSidebar'

// The session is the app's one market clock (hooks/useMarketOpen); the tests set it, so a run on a Sunday and a run
// at 10:00 ET read the same title. The list's own refresh reads the same hook through useMobileSWR.
const market = vi.hoisted(() => ({ now: { isOpen: true, isPremarket: false, isExtended: false, isHalfDay: false } }))
vi.mock('../hooks/useMarketOpen', () => ({ default: () => market.now }))
const session = (on = {}) => { market.now = { isOpen: false, isPremarket: false, isExtended: false, isHalfDay: false, ...on } }
beforeEach(() => session({ isOpen: true }))

const mockData = {
  ripping: [
    { sym: 'RNG', pct: '+34.40%' },
    { sym: 'TNDM', pct: '+32.67%' },
  ],
  drilling: [
    { sym: 'GRND', pct: '-50.55%' },
    { sym: 'CCOI', pct: '-29.36%' },
  ]
}

test('renders ripping and drilling sections with data', () => {
  renderWithProviders(<MoversSidebar data={mockData} />)
  // Title is now mixed-case "Movers at the Open" (previously all-caps).
  expect(screen.getByText(/movers at the open/i)).toBeInTheDocument()
  expect(screen.getByText(/ripping/i)).toBeInTheDocument()
  expect(screen.getByText(/drilling/i)).toBeInTheDocument()
  expect(screen.getByText('RNG')).toBeInTheDocument()
  expect(screen.getByText('+34.40%')).toBeInTheDocument()
  expect(screen.getByText('GRND')).toBeInTheDocument()
  expect(screen.getByText('-50.55%')).toBeInTheDocument()
})

test('renders skeleton (no crash) when no data', () => {
  // Loading state now renders SkeletonTable; no literal "loading" text.
  const { container } = renderWithProviders(<MoversSidebar data={null} />)
  expect(container).toBeTruthy()
})

test('each ticker sym is wrapped in a TickerPopup trigger', () => {
  const mockData = {
    ripping:  [{ sym: 'NVDA', pct: '+5.20%' }, { sym: 'TSLA', pct: '+3.10%' }],
    drilling: [{ sym: 'META', pct: '-4.10%' }],
  }
  renderWithProviders(<MoversSidebar data={mockData} />)
  // TickerPopup renders data-testid="ticker-{sym}" on each trigger span
  expect(screen.getByTestId('ticker-NVDA')).toBeInTheDocument()
  expect(screen.getByTestId('ticker-TSLA')).toBeInTheDocument()
  expect(screen.getByTestId('ticker-META')).toBeInTheDocument()
})

test('renders a crisp company logo beside each ticker row', () => {
  renderWithProviders(<MoversSidebar data={mockData} />)
  // CompanyLogo renders an <img alt="{SYM} logo"> in its default (pre-error) state.
  expect(screen.getByAltText('RNG logo')).toBeInTheDocument()
  expect(screen.getByAltText('GRND logo')).toBeInTheDocument()
})

test('renders an On the Tape section so TapeFeed has a home', async () => {
  // MoversSidebar's external prop is `data` (destructured internally as
  // `propData`) — not `propData` itself. Also: a case-insensitive REGEX match
  // (as the brief's own snippet used) is ambiguous here — the section's
  // wrapping <div> also carries the "Nothing on the tape yet" empty-state
  // text as a sibling, so its combined textContent contains "ON THE TAPE" as
  // a substring too, and findByText(/ON THE TAPE/i) fails with "Found
  // multiple elements". An exact string match targets only the label <span>.
  renderWithProviders(<MoversSidebar data={{ ripping: [], drilling: [] }} />)
  expect(await screen.findByText('ON THE TAPE')).toBeTruthy()
})

// Phone UX audit #16 (2026-12-29): the sheet said "Movers at the Open" on a Sunday.
describe('the title says which session the list is from', () => {
  const heading = () => screen.getByRole('button', { name: /movers/i }).textContent

  test('pre-market and the regular session: "Movers at the Open", as before', () => {
    session({ isPremarket: true })
    const first = renderWithProviders(<MoversSidebar data={mockData} />)
    expect(heading()).toMatch(/^Movers at the Open/)
    first.unmount()
    session({ isOpen: true })
    renderWithProviders(<MoversSidebar data={mockData} />)
    expect(heading()).toMatch(/^Movers at the Open/)
  })

  test('after the close, the same evening: they are today\u2019s movers, and the open is not named', () => {
    session({ isExtended: true })
    renderWithProviders(<MoversSidebar data={mockData} />)
    expect(heading()).toMatch(/^Today\u2019s movers/)
    expect(screen.queryByText(/at the open/i)).toBeNull()
  })

  test('the market is closed (a night, a weekend, a holiday): the last session\u2019s movers', () => {
    session()
    renderWithProviders(<MoversSidebar data={mockData} />)
    expect(heading()).toMatch(/^Last session\u2019s movers/)
    expect(screen.queryByText(/at the open/i)).toBeNull()
    // CONTROL: the list itself is the same list
    expect(screen.getByText('RNG')).toBeInTheDocument()
  })

  test('moversTitle: one name per session, and an unknown session never claims the open', () => {
    expect(moversTitle({ isOpen: true })).toBe('Movers at the Open')
    expect(moversTitle({ isPremarket: true })).toBe('Movers at the Open')
    expect(moversTitle({ isExtended: true })).toBe('Today\u2019s movers')
    expect(moversTitle({})).toBe('Last session\u2019s movers')
    expect(moversTitle()).toBe('Last session\u2019s movers')
  })

  test('on touch a short list starts at the top instead of being spread down the taller list\u2019s height', () => {
    const css = fs.readFileSync(fileURLToPath(import.meta.url).replace(/MoversSidebar\.test\.jsx$/, 'MoversSidebar.module.css'), 'utf8')
    const touch = [...css.matchAll(/@media \(max-width: 1024px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n')
    expect(touch).toMatch(/\.rows\s*\{\s*justify-content:\s*flex-start;\s*\}/)
    // CONTROL: the base rule (desktop) is untouched
    expect(/\n\.rows \{([^}]*)\}/.exec(css)?.[1]).toMatch(/justify-content:\s*space-between/)
  })
})

// Lane TF (2026-12-23): the card polls every 30 s and is a Today card. A failed re-read (a poll, a resume refresh, a
// pull) keeps the movers already on screen; the error block with Retry is for a card with nothing to show.
describe('a failed re-read keeps the movers on screen', () => {
  let grabbed = null
  function Grab() { grabbed = useSWRConfig().mutate; return null }
  const ui = () => renderWithProviders(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><Grab /><MoversSidebar /></SWRConfig>,
  )

  test('the last good movers stay after a failed re-read', async () => {
    global.fetch = vi.fn(async (url) => new Response(String(url).includes('/api/movers') ? JSON.stringify(mockData) : '[]', { status: 200 }))
    ui()
    expect(await screen.findByText('RNG')).toBeInTheDocument()
    global.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    await act(async () => { await grabbed('/api/movers') })
    expect(global.fetch).toHaveBeenCalled()
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.queryByText('Failed to load movers')).toBeNull()
    expect(screen.getByText('RNG')).toBeInTheDocument()
  })

  test('control: a failed first read is the error block', async () => {
    global.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    ui()
    expect(await screen.findByText('Failed to load movers')).toBeInTheDocument()
  })
})
