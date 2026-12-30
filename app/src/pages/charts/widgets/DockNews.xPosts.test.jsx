// The company news list inside the phone apps (lib/xPosts.js): the Charts dock's News and the phone stock page's News
// are this one component. The news store's `social` rows are posts from X, so inside the app the list is asked for
// without them, draws none of them, and reads "no news" (never an error) when nothing else is there.
// A browser is the control in each case: the same address as ever, and the posts in the list.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import DockNews from './DockNews'
import { NEWS_CLASSES_NO_POSTS, clearNewsPrefetch, newsClassFilter, newsKey, prefetchPanel } from './dockPrefetch'
import { feedQuery } from './newsFeedModel'

const IOS = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
const inApp = () => { window.uctNative = IOS }
const realFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  clearNewsPrefetch()
  delete window.uctNative
  globalThis.fetch = realFetch
})

const recent = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString()
const story = (over) => ({
  id: 1, headline: 'Micron raises fiscal Q4 revenue guidance', description: '', source: 'Reuters',
  source_class: 'journalism', url: 'https://reuters.com/a', published_at: recent(30), category: 'guidance',
  sentiment: '', sentiment_reason: '', image_url: '', media_type: '', embed_url: '', form_type: '', author: '',
  event_key: '', ...over,
})
const NEWS = story({ id: 1, event_key: 'ev-1' })
const FILING = story({ id: 3, headline: 'Micron files its quarterly report', source: 'SEC', source_class: 'primary', form_type: '10-Q', url: 'https://sec.gov/x', published_at: recent(90) })
const POST = story({ id: 2, headline: 'MICRON SHARES HALTED, NEWS PENDING', source: '@DeItaone', source_class: 'social', url: 'https://x.com/DeItaone/status/2', published_at: recent(10) })
const ALSO = [
  { source_display: 'Bloomberg', source_class: 'journalism', url: 'https://bloomberg.com/b', headline: 'Micron lifts outlook', published_at: recent(25) },
  { source_display: '@FirstSquawk', source_class: 'social', url: 'https://x.com/FirstSquawk/status/9', headline: 'MICRON LIFTS OUTLOOK', published_at: recent(28) },
]

/**
 * The company-news route as the server answers it (api/routers/company_news.py): a `source_class` list keeps only those
 * classes. `obeys: false` is a server that sends every row whatever it was asked: the list must still draw no post.
 * Returns every address asked for.
 */
function server(items, { obeys = true } = {}) {
  const asked = []
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url)
    asked.push(u)
    if (u.includes('/related/')) return { ok: true, status: 200, json: async () => ({ items: ALSO }) }
    const classes = new URL(u, 'http://x').searchParams.get('source_class')
    const sent = classes && obeys ? items.filter((i) => classes.split(',').includes(i.source_class)) : items
    return { ok: true, status: 200, json: async () => ({ items: sent, next_cursor: null, has_more: false }) }
  })
  return asked
}
const feedReads = (asked) => asked.filter((u) => u.startsWith('/api/company-news/MU?'))
const OLD_ADDRESS = `/api/company-news/MU?${feedQuery({ limit: 25 })}`
const text = () => document.body.textContent

describe('the address the list asks for', () => {
  it('CONTROL, in a browser: exactly the address it always was', async () => {
    const asked = server([POST, NEWS, FILING])
    render(<DockNews sym="MU" />)
    await screen.findByText('Micron raises fiscal Q4 revenue guidance')
    expect(feedReads(asked)).toEqual([OLD_ADDRESS])
    expect(newsClassFilter()).toBe('')
    expect(newsKey('MU')).toBe(OLD_ADDRESS)
  })

  it('inside the app: every class but the posts is named, so the server sends none', async () => {
    inApp()
    const asked = server([POST, NEWS, FILING])
    render(<DockNews sym="MU" />)
    await screen.findByText('Micron raises fiscal Q4 revenue guidance')
    expect(NEWS_CLASSES_NO_POSTS).toBe('primary,wire,journalism')
    expect(feedReads(asked)).toEqual([`${OLD_ADDRESS}&source_class=primary,wire,journalism`])
    expect(newsKey('MU')).toBe(`${OLD_ADDRESS}&source_class=primary,wire,journalism`)
  })

  it('inside the app: a search and a tone filter are asked for the same way', async () => {
    inApp()
    const asked = server([NEWS, FILING])
    render(<DockNews sym="MU" />)
    await screen.findByText('Micron raises fiscal Q4 revenue guidance')
    fireEvent.click(screen.getByRole('button', { name: 'Bullish' }))
    await waitFor(() => expect(feedReads(asked).length).toBeGreaterThan(1))
    expect(feedReads(asked).every((u) => u.endsWith('&source_class=primary,wire,journalism'))).toBe(true)
    expect(feedReads(asked).at(-1)).toContain('sentiment=bullish')
  })

  it('inside the app: the head start is asked for at the same address, so the list takes it and asks once', async () => {
    inApp()
    const asked = server([NEWS, FILING])
    prefetchPanel('MU', { fetcher: vi.fn() })
    render(<DockNews sym="MU" />)
    await screen.findByText('Micron raises fiscal Q4 revenue guidance')
    expect(feedReads(asked)).toEqual([`${OLD_ADDRESS}&source_class=primary,wire,journalism`])
  })
})

describe('what the list draws', () => {
  it('CONTROL, in a browser: the post is a row like any other, with its account and "View post"', async () => {
    server([POST, NEWS, FILING])
    render(<DockNews sym="MU" />)
    const post = await screen.findByText('MICRON SHARES HALTED, NEWS PENDING')
    expect(screen.getByText('@DeItaone')).toBeInTheDocument()
    expect(screen.getByText('Micron raises fiscal Q4 revenue guidance')).toBeInTheDocument()
    fireEvent.click(post.closest('button'))
    await waitFor(() => expect(screen.getByRole('link', { name: /View post/ })).toBeInTheDocument())
  })

  it('inside the app: the news and the filing, and no post', async () => {
    inApp()
    server([POST, NEWS, FILING])
    render(<DockNews sym="MU" />)
    expect(await screen.findByText('Micron raises fiscal Q4 revenue guidance')).toBeInTheDocument()
    expect(screen.getByText('Micron files its quarterly report')).toBeInTheDocument()
    expect(screen.getByText('SEC · 10-Q')).toBeInTheDocument()
    expect(text()).not.toContain('MICRON SHARES HALTED')
    expect(text()).not.toContain('@DeItaone')
    expect(text()).not.toMatch(/View post|on X\b/)
  })

  it('inside the app: a server that sends the posts anyway still has none of them drawn', async () => {
    inApp()
    server([POST, NEWS, FILING], { obeys: false })
    render(<DockNews sym="MU" />)
    expect(await screen.findByText('Micron raises fiscal Q4 revenue guidance')).toBeInTheDocument()
    expect(text()).not.toContain('MICRON SHARES HALTED')
    expect(text()).not.toContain('@DeItaone')
  })

  it('inside the app: a stock with nothing but posts reads as no news, never as an error', async () => {
    inApp()
    server([POST])
    render(<DockNews sym="MU" />)
    expect(await screen.findByText('No recent high-quality news for MU.')).toBeInTheDocument()
    expect(text()).not.toMatch(/temporarily unavailable/)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(text()).not.toContain('MICRON SHARES HALTED')
  })

  it('CONTROL, in a browser: the same stock shows its post', async () => {
    server([POST])
    render(<DockNews sym="MU" />)
    expect(await screen.findByText('MICRON SHARES HALTED, NEWS PENDING')).toBeInTheDocument()
  })
})

describe('"Also covered by", under an open story', () => {
  const openStory = async () => {
    server([NEWS])
    render(<DockNews sym="MU" />)
    fireEvent.click((await screen.findByText('Micron raises fiscal Q4 revenue guidance')).closest('button'))
    await screen.findByText('Also covered by')
    await screen.findByText('Micron lifts outlook')
  }

  it('CONTROL, in a browser: the other outlet and the post', async () => {
    await openStory()
    expect(screen.getByText('@FirstSquawk')).toBeInTheDocument()
    expect(screen.getByText('MICRON LIFTS OUTLOOK')).toBeInTheDocument()
  })

  it('inside the app: the other outlet only', async () => {
    inApp()
    await openStory()
    expect(screen.getByText('Bloomberg')).toBeInTheDocument()
    expect(text()).not.toContain('@FirstSquawk')
    expect(text()).not.toContain('MICRON LIFTS OUTLOOK')
  })
})
