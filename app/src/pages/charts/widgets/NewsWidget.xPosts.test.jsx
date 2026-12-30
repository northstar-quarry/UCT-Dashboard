// The News & Catalysts feed inside the phone apps (lib/xPosts.js). Its `breaking` rows are the curated wire: posts
// from X. Inside the app they are left out of the live feed (hooks/useNewsCatalysts.js), of the widget, of a saved
// capture drawn in a note, and of a new capture. The route has no way to ask for the feed without them, so they are
// dropped on the client. A browser is the control: every row, as before.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, renderHook, screen, waitFor, cleanup } from '@testing-library/react'
import { useState } from 'react'
import { SWRConfig } from 'swr'
import { WorkspaceContext } from '../WorkspaceContext'
import NewsWidget from './NewsWidget'
import useNewsCatalysts from '../../../hooks/useNewsCatalysts'
import { fetchNewsCaptureData, slashCapture } from './captures/newsCapture'

vi.mock('../../../hooks/usePreferences', async (importOriginal) => ({
  ...(await importOriginal()),
  default: () => ({ prefs: {}, setPref: vi.fn() }),
}))
vi.mock('./NewsSettingsPanel', () => ({ default: () => <div data-testid="news-settings" /> }))
vi.mock('../../../components/ui/UIcon', () => ({ default: ({ name }) => <span data-icon={name} /> }))
vi.mock('../../../components/chart/drawingsStore', async (importOriginal) => ({
  ...(await importOriginal()), addDrawing: vi.fn(() => 'id-1'),
}))

const IOS = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
const inApp = () => { window.uctNative = IOS }

const CATALYST = { date: '2026-10-14', type: 'catalyst', direction: 'up', title: 'Raised its full year guide', description: 'Data centre orders doubled.', move_pct: 8.8, source: 'Reuters', url: 'https://r.example/1' }
const EARNINGS = { date: '2026-09-02', type: 'earnings', direction: 'down', title: 'Q3 earnings, a miss', description: null, move_pct: -6.1, source: 'earnings' }
const WIRE = { date: '2026-10-20', type: 'breaking', direction: 'neutral', title: 'NVIDIA TO BUILD A PLANT IN TEXAS', description: null, move_pct: null, source: '@DeItaone', url: 'https://x.com/DeItaone/status/5' }
const FEED = [WIRE, CATALYST, EARNINGS]

let asked, feed
const realFetch = globalThis.fetch
beforeEach(() => {
  asked = []; feed = FEED
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url)
    asked.push(u)
    const ok = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body })
    if (u.startsWith('/api/news-catalysts/')) return ok({ symbol: 'NVDA', status: 'ready', events: feed })
    if (u.startsWith('/api/ticker-meta/')) return ok({ name: 'NVIDIA Corporation' })
    return ok({})
  })
})
afterEach(() => {
  cleanup()
  delete window.uctNative
  globalThis.fetch = realFetch
})

const fresh = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
function Board({ frozenEvents }) {
  const [groupSyms] = useState({ A: 'NVDA', B: null, C: null, D: null })
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <WorkspaceContext.Provider value={{ groupSyms, setGroupSym: vi.fn() }}>
        {frozenEvents
          ? <NewsWidget color="A" opts={{}} onOptsChange={null} frozenEvents={frozenEvents} readOnly journalDoor={false} />
          : <NewsWidget color="A" opts={{}} onOptsChange={vi.fn()} />}
      </WorkspaceContext.Provider>
    </SWRConfig>
  )
}
const text = () => document.body.textContent
const titles = (events) => events.map((e) => e.title)

describe('the live feed (hooks/useNewsCatalysts.js)', () => {
  it('CONTROL, in a browser: every row the server sent, the wire included', async () => {
    const { result } = renderHook(() => useNewsCatalysts('NVDA'), { wrapper: fresh })
    await waitFor(() => expect(result.current.events).toHaveLength(3))
    expect(titles(result.current.events)).toEqual(titles(FEED))
    expect(asked).toContain('/api/news-catalysts/NVDA')
  })

  it('inside the app: the wire rows are gone before any caller sees them', async () => {
    inApp()
    const { result } = renderHook(() => useNewsCatalysts('NVDA'), { wrapper: fresh })
    await waitFor(() => expect(result.current.events).toHaveLength(2))
    expect(titles(result.current.events)).toEqual([CATALYST.title, EARNINGS.title])
    expect(result.current.status).toBe('ready')
  })

  it('inside the app: the list handed out is the same one from render to render (nothing downstream re-runs)', async () => {
    inApp()
    const { result, rerender } = renderHook(() => useNewsCatalysts('NVDA'), { wrapper: fresh })
    await waitFor(() => expect(result.current.events).toHaveLength(2))
    const first = result.current.events
    rerender()
    expect(result.current.events).toBe(first)
  })
})

describe('the widget', () => {
  it('CONTROL, in a browser: the wire row is drawn with its account', async () => {
    render(<Board />)
    expect(await screen.findByText('NVIDIA TO BUILD A PLANT IN TEXAS')).toBeInTheDocument()
    expect(screen.getByText('@DeItaone')).toBeInTheDocument()
    expect(screen.getByText('Raised its full year guide')).toBeInTheDocument()
  })

  it('inside the app: the catalysts and the earnings, and no wire row', async () => {
    inApp()
    render(<Board />)
    expect(await screen.findByText('Raised its full year guide')).toBeInTheDocument()
    expect(screen.getByText('Q3 earnings, a miss')).toBeInTheDocument()
    expect(text()).not.toContain('NVIDIA TO BUILD A PLANT IN TEXAS')
    expect(text()).not.toContain('@DeItaone')
  })

  it('inside the app: a stock with nothing but wire rows reads as no catalysts yet, never as an error', async () => {
    inApp()
    feed = [WIRE]
    render(<Board />)
    expect(await screen.findByText('No catalysts yet for NVDA.')).toBeInTheDocument()
    expect(text()).not.toContain('NVIDIA TO BUILD A PLANT IN TEXAS')
  })
})

describe('a capture saved in a note (drawn from what was saved, never read again)', () => {
  it('CONTROL, in a browser: drawn as it was saved, the wire row included', () => {
    render(<Board frozenEvents={FEED} />)
    expect(screen.getByText('NVIDIA TO BUILD A PLANT IN TEXAS')).toBeInTheDocument()
    expect(screen.getByText('Raised its full year guide')).toBeInTheDocument()
    expect(asked.filter((u) => u.startsWith('/api/news-catalysts/'))).toEqual([])
  })

  it('inside the app: the wire row it holds is not drawn; the rest is', () => {
    inApp()
    render(<Board frozenEvents={FEED} />)
    expect(screen.getByText('Raised its full year guide')).toBeInTheDocument()
    expect(screen.getByText('Q3 earnings, a miss')).toBeInTheDocument()
    expect(text()).not.toContain('NVIDIA TO BUILD A PLANT IN TEXAS')
    expect(text()).not.toContain('@DeItaone')
  })
})

describe('a new capture (the Notebook\u2019s /news insert)', () => {
  it('CONTROL, in a browser: holds every row', async () => {
    const res = await fetchNewsCaptureData({ symbol: 'nvda' })
    expect(res.ok).toBe(true)
    expect(titles(res.data.events)).toEqual(titles(FEED))
  })

  it('inside the app: never takes in a wire row', async () => {
    inApp()
    const res = await fetchNewsCaptureData({ symbol: 'nvda' })
    expect(res.ok).toBe(true)
    expect(titles(res.data.events)).toEqual([CATALYST.title, EARNINGS.title])
    const made = await slashCapture({ symbol: 'nvda' })
    expect(titles(made.payload.events)).toEqual([CATALYST.title, EARNINGS.title])
  })

  it('inside the app: a feed of wire rows only inserts nothing and says there is no feed yet', async () => {
    inApp()
    feed = [WIRE]
    const res = await fetchNewsCaptureData({ symbol: 'nvda' })
    expect(res).toMatchObject({ ok: false, reason: 'uncovered' })
    expect(res.message).toBe('No news feed for NVDA yet. Open NVDA on Charts to build it, then try again.')
  })
})
