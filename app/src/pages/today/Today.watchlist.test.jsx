// Lane L1 (2026-12-20): "My watchlist" shows the member's own watchlist when nothing is flagged. It read only the flags,
// so the App Review account (a "Large Caps" list of 8, nothing flagged) saw an empty card telling it to flag a ticker.
import { waitFor, fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from '../../test-utils'
import Today, { primaryWatchlist, pickWatchlist, watchlistOptions, watchlistHref, FLAG_HINT_TOUCH, FLAG_HINT_KEYS } from './Today'
import { MQ } from '../../styles/breakpoints'
import { normalizeTodayLayout, setTodayWatchlist, DEFAULT_TODAY_LAYOUT } from './todayLayout'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))
// The flagged set is a local store (hooks/useFlagged); the switcher tests set it directly (`flagged` below).
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ flagged: globalThis.__todayFlagged || [] }) }))

let lists = []
let flagged = []
let storedPrefs = {}
const prefWrites = []
beforeEach(() => {
  lists = []
  flagged = []
  storedPrefs = {}
  prefWrites.length = 0
  globalThis.__todayFlagged = []
  localStorage.clear()
  global.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (u.includes('/api/auth/me')) return new Response(JSON.stringify({ user: { id: 7, email: 'm@t.test', role: 'user' } }), { status: 200 })
    if (u.includes('/api/auth/preferences') && init?.method === 'POST') { prefWrites.push(JSON.parse(init.body)); return new Response('{"ok":true}', { status: 200 }) }
    if (u.includes('/api/auth/preferences')) return new Response(JSON.stringify(storedPrefs), { status: 200 })
    if (u.includes('/api/watchlists/flagged')) return new Response(JSON.stringify({ items: flagged.map((sym) => ({ sym })) }), { status: 200 })
    if (u.includes('/api/watchlists?')) return new Response(JSON.stringify(lists), { status: 200 })
    if (u.includes('/api/live-prices')) return new Response('{}', { status: 200 })
    return new Response('[]', { status: 200 })
  })
})

const card = () => document.querySelector('[data-today-widget="watchlist"]')
const LARGE_CAPS = { id: 'wl1', name: 'Large Caps', items: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO'].map((sym) => ({ sym })) }

describe('Today "My watchlist"', () => {
  test('nothing flagged: the member\'s watchlist shows, by name, with its tickers', async () => {
    lists = [LARGE_CAPS]
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.querySelector('[data-today-watchlist="wl1"]')).toBeTruthy())
    expect(card().textContent).toMatch(/Large Caps/)
    for (const s of ['AAPL', 'NVDA', 'AVGO']) expect(card().textContent).toMatch(s)
    expect(card().querySelectorAll('li').length).toBe(8)
    expect(card().textContent).not.toMatch(/Flag a ticker/)
  })

  test('control: a member with no watchlists and nothing flagged is told to flag a ticker', async () => {
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.textContent).toMatch(/Flag a ticker/))
  })

  // Phone UX audit #16 (2026-12-29): the empty card said "(the flag button)", and no chart has a flag button: a phone
  // chart shows a star (the watchlist) and the desktop chart flags with a key.
  describe('the empty card names a control that is really there', () => {
    const realMatchMedia = window.matchMedia
    afterEach(() => { window.matchMedia = realMatchMedia })
    const width = (touch) => {
      window.matchMedia = (query) => ({
        matches: touch && query === MQ.touchDown, media: query, onchange: null,
        addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
      })
    }

    test('on touch: the star beside a ticker in search, and "tap"', async () => {
      width(true)
      renderWithProviders(<Today />)
      // ONE reading of the card, inside the wait: the card draws the hint, then a placeholder while the member's lists
      // are read, then the hint again, so a second look after the wait can land on the placeholder.
      await waitFor(() => {
        const text = card()?.textContent
        expect(text).toContain(FLAG_HINT_TOUCH)
        expect(text).not.toMatch(/flag button|Shift|click/i)
      })
      expect(FLAG_HINT_TOUCH).toMatch(/tap the star beside it in search/)
    })

    test('with a keyboard (desktop): the key that flags, as the Watchlists page says it', async () => {
      width(false)
      renderWithProviders(<Today />)
      await waitFor(() => {
        const text = card()?.textContent
        expect(text).toContain(FLAG_HINT_KEYS)
        expect(text).not.toMatch(/flag button|tap/i)
      })
      expect(FLAG_HINT_KEYS).toMatch(/Shift\+F/)
    })
  })

  test('primaryWatchlist: the first list holding tickers wins; an empty list is shown only when it is all there is', () => {
    expect(primaryWatchlist([])).toBeNull()
    expect(primaryWatchlist(undefined)).toBeNull()
    expect(primaryWatchlist([{ id: 'e', name: 'Empty', items: [] }, LARGE_CAPS]).id).toBe('wl1')
    expect(primaryWatchlist([{ id: 'e', name: 'Empty', items: [] }])).toEqual({ id: 'e', name: 'Empty', syms: [] })
    expect(primaryWatchlist({ body: [LARGE_CAPS] }).syms).toHaveLength(8)
    expect(primaryWatchlist([{ id: 'd', name: 'D', items: [{ sym: 'nvda' }, { ticker: 'NVDA' }] }]).syms).toEqual(['NVDA'])
  })
})

// Lane AL (top-tier audit round 3, #10): the card switches lists, and the choice is part of today_layout, so it follows
// the member to every device.
describe('Today "My watchlist" switcher', () => {
  test('with flags and a list, the first line is a switcher; picking the list shows it and saves the choice', async () => {
    globalThis.__todayFlagged = ['TSLA']
    lists = [LARGE_CAPS]
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.querySelector('[data-today-watchlist="flagged"]')).toBeTruthy())
    const pick = await screen.findByRole('combobox', { name: 'Watchlist to show' })
    expect([...pick.options].map((o) => o.textContent)).toEqual(['Flagged', 'Large Caps'])
    fireEvent.change(pick, { target: { value: 'wl1' } })
    await waitFor(() => expect(card().querySelector('[data-today-watchlist="wl1"]')).toBeTruthy())
    expect(card().querySelectorAll('li').length).toBe(8)
    await waitFor(() => expect(prefWrites.some((w) => w.key === 'today_layout')).toBe(true))
    expect(JSON.parse(prefWrites.filter((w) => w.key === 'today_layout').at(-1).value).watchlist).toBe('wl1')
  })

  test('a stored choice is what opens, even with flags (it follows the member from another device)', async () => {
    globalThis.__todayFlagged = ['TSLA']
    lists = [LARGE_CAPS]
    storedPrefs = { today_layout: JSON.stringify({ ...DEFAULT_TODAY_LAYOUT, watchlist: 'wl1' }) }
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.querySelector('[data-today-watchlist="wl1"]')).toBeTruthy())
    expect(card().querySelector('[data-today-watchlist="flagged"]')).toBeNull()
  })

  test('one list only: its name, no switcher', async () => {
    lists = [LARGE_CAPS]
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.querySelector('[data-today-watchlist="wl1"]')).toBeTruthy())
    expect(screen.queryByRole('combobox', { name: 'Watchlist to show' })).toBeNull()
  })

  test('pickWatchlist / watchlistOptions / the stored value: a vanished list falls back, a bad value is no choice', () => {
    const OTHER = { id: 9, name: 'Semis', items: [{ sym: 'AMD' }] }
    expect(watchlistOptions(['TSLA'], [LARGE_CAPS, OTHER]).map((o) => o.value)).toEqual(['flagged', 'wl1', '9'])
    expect(watchlistOptions([], [OTHER]).map((o) => o.value)).toEqual(['9'])
    expect(pickWatchlist('9', ['TSLA'], [LARGE_CAPS, OTHER]).syms).toEqual(['AMD'])
    expect(pickWatchlist('gone', ['TSLA'], [LARGE_CAPS]).value).toBe('flagged')
    expect(pickWatchlist('flagged', [], [LARGE_CAPS]).value).toBe('wl1')
    expect(pickWatchlist(null, [], [])).toBeNull()
    expect(normalizeTodayLayout(JSON.stringify({ ...DEFAULT_TODAY_LAYOUT, watchlist: 'wl1' })).watchlist).toBe('wl1')
    expect('watchlist' in normalizeTodayLayout(JSON.stringify({ ...DEFAULT_TODAY_LAYOUT, watchlist: { x: 1 } }))).toBe(false)
    expect('watchlist' in setTodayWatchlist({ ...DEFAULT_TODAY_LAYOUT, watchlist: 'wl1' }, null)).toBe(false)
  })
})

// Lane FU (2026-12-23): the card's header "Open" goes to the list it shows (it went to bare /charts, "Charts").
describe('Today "My watchlist" Open link', () => {
  const openLink = () => card().querySelector('header a')
  test('follows the list on screen: the chosen list, then Flagged when switched back', async () => {
    globalThis.__todayFlagged = ['TSLA']
    lists = [LARGE_CAPS]
    renderWithProviders(<Today />)
    await waitFor(() => expect(openLink()?.getAttribute('href')).toBe('/charts?openWatchlist=flagged&ensure=watchlist'))
    expect(openLink().textContent).toBe('Open')
    expect(openLink()).toHaveAccessibleName('Open Flagged')
    fireEvent.change(await screen.findByRole('combobox', { name: 'Watchlist to show' }), { target: { value: 'wl1' } })
    await waitFor(() => expect(openLink().getAttribute('href')).toBe('/charts?openWatchlist=user:wl1&ensure=watchlist'))
    expect(openLink()).toHaveAccessibleName('Open Large Caps')
    expect(openLink().textContent).toBe('Open')
  })

  test('nothing to show yet, or no list at all: Open still goes to Charts (the text never changes, so nothing moves)', async () => {
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.textContent).toMatch(/Flag a ticker/))
    expect(openLink().getAttribute('href')).toBe('/charts')
    expect(openLink().textContent).toBe('Open')
  })

  test('watchlistHref: the Charts ?openWatchlist= door shape', () => {
    expect(watchlistHref(null)).toBe('/charts')
    expect(watchlistHref('flagged')).toBe('/charts?openWatchlist=flagged&ensure=watchlist')
    expect(watchlistHref(9)).toBe('/charts?openWatchlist=user:9&ensure=watchlist')
    // the key the door accepts (ChartsWorkspace WATCH_KEY_RE)
    expect(/^(flagged|user:[A-Za-z0-9_-]+)$/.test(new URL(watchlistHref('ab_1-x'), 'http://x').searchParams.get('openWatchlist'))).toBe(true)
  })
})
