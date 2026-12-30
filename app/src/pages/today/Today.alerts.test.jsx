// App defect D12 (2026-12-19): "My alerts" lists the price alerts being WATCHED, not only what fired, so a member with
// active alerts and nothing fired is never told "No alerts yet".
import { screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '../../test-utils'
import Today, { alertLevelText } from './Today'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))

let watching = []
let fired = []
beforeEach(() => {
  watching = []
  fired = []
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u.includes('/api/auth/me')) return new Response(JSON.stringify({ user: { id: 7, email: 'm@t.test', role: 'user' } }), { status: 200 })
    if (u.includes('/api/auth/preferences')) return new Response('{}', { status: 200 })
    if (u.includes('/api/watchlist-alerts')) return new Response(JSON.stringify(watching), { status: 200 })
    if (u.includes('/api/alerts')) return new Response(JSON.stringify(fired), { status: 200 })
    return new Response('[]', { status: 200 })
  })
})

const card = () => document.querySelector('[data-today-widget="alerts"]')

describe('Today "My alerts"', () => {
  test('active price alerts are listed when nothing has fired', async () => {
    watching = [
      { id: 1, sym: 'NVDA', target_price: 150, direction: 'above', is_active: 1 },
      { id: 2, sym: 'AAPL', target_price: 180.5, direction: 'below', is_active: 1 },
      { id: 3, sym: 'TSLA', target_price: 300, direction: 'above', is_active: 0 },
    ]
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.querySelector('[data-today-alerts-active]')).toBeTruthy())
    expect(card().textContent).toMatch(/Watching 2/)
    expect(card().textContent).toMatch(/NVDA/)
    expect(card().textContent).toMatch(/Crosses above \$150\.00/)
    expect(card().textContent, 'an inactive alert is not "watching"').not.toMatch(/TSLA/)
    expect(card().textContent).not.toMatch(/No alerts yet/)
  })

  test('control: with nothing watched and nothing fired it still says "No alerts yet"', async () => {
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.textContent).toMatch(/No alerts yet/))
  })

  test('a fired alert about a post on X is listed in a browser, and left out inside the phone app (lib/xPosts)', async () => {
    const at = new Date().toISOString()
    fired = [
      { id: 'a', type: 'news_match', title: 'Tweet: ZZQA', message: '@acct: words', read: false, timestamp: at, data: { tweet_url: 'https://x.com/acct/status/1' } },
      { id: 'b', type: 'news_match', title: 'News: ZZQB', message: 'words', read: false, timestamp: at, data: {} },
    ]
    const browser = renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.textContent).toMatch(/ZZQB/))
    expect(card().textContent).toMatch(/Tweet: ZZQA/)
    browser.unmount()
    window.uctNative = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
    try {
      renderWithProviders(<Today />)
      await waitFor(() => expect(card()?.textContent).toMatch(/ZZQB/))
      expect(card().textContent).not.toMatch(/ZZQA|@acct/)
    } finally { delete window.uctNative }
  })

  // Lane Y4: `safeInternalPath` was called without the origin, so it answered null for every row and every fired
  // alert was a disabled button. A catalyst alert's hub link and a price alert's chart link are both live now.
  test('a fired alert row opens its link (it was always disabled)', async () => {
    fired = [
      { id: 'a', title: 'NVDA catalyst', message: 'm', read: false, data: { research_url: '/today?hub=NVDA' } },
      { id: 'b', title: 'AKAM crossed', message: 'm', read: true, data: { research_url: '/charts?sym=AKAM&alert=a1' } },
      { id: 'c', title: 'Breadth shift', message: 'm', read: true, data: {} },
    ]
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.textContent).toMatch(/AKAM crossed/))
    const rows = [...card().querySelectorAll('li button')]
    const byText = (t) => rows.find((b) => b.textContent.includes(t))
    expect(byText('NVDA catalyst').disabled).toBe(false)
    expect(byText('AKAM crossed').disabled).toBe(false)
    expect(byText('Breadth shift').disabled, 'a row with no link stays inert').toBe(true)
  })

  test('alertLevelText', () => {
    expect(alertLevelText({ target_price: 5, direction: 'below' })).toBe('Crosses below $5.00')
  })
})
