// Posts from X inside the phone apps (lib/xPosts.js), surface by surface, against a fake network and on rendered text.
//
// Each surface is drawn twice. In a browser it is the CONTROL: the posts, their authors, their counts and their
// requests are all there, as before. Inside the app the same surface shows none of them, asks for none of them, and
// leaves nothing behind in their place: no heading, no "nothing yet" line, no skeleton, no error.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig, useSWRConfig } from 'swr'
import { renderWithProviders } from '../test-utils'

import MoversSidebar from '../components/MoversSidebar'
import TapeFeed from '../components/tiles/TapeFeed'
import PostsSection from '../pages/desk/PostsSection'
import { OnTheTape } from '../pages/MorningWire'
import TwtPanel, { PopularOnX, popularUrl, tweetsUrl, twitterUiEnabled } from '../pages/terminal/panels/TwtPanel'
import TweetsRender from '../pages/TweetsRender'
import MentionSeriesPanel from '../pages/research/depth/MentionSeriesPanel'
import DepthTab from '../pages/research/depth/DepthTab'
import CatalystsSection from '../components/research/sections/CatalystsSection'
import AbsenceReceipt from '../components/provenance/AbsenceReceipt'
import { __resetNotebookFlags, latchNotebookFlags } from '../pages/journal-2-0/lib/offline/notebookFlags'
import { tweetImportEnabled } from '../pages/journal-2-0/lib/tweetImport'

// a first render under a loaded runner can take longer than the library's one second
configure({ asyncUtilTimeout: 6000 })

const IOS = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
const inApp = () => { window.uctNative = IOS }

const realFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  delete window.uctNative
  globalThis.fetch = realFetch
  __resetNotebookFlags()
})

const JSON_HEAD = { 'Content-Type': 'application/json' }
/** A network: the longest address prefix in `routes` answers (a value, or a function of the address); anything else
 *  is a 404. Returns the list of every address asked for. */
function network(routes = {}) {
  const asked = []
  const keys = Object.keys(routes).sort((a, b) => b.length - a.length)
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url)
    asked.push(u)
    const key = keys.find((k) => u.startsWith(k))
    if (!key) return new Response('{"detail":"Not Found"}', { status: 404, headers: JSON_HEAD })
    const body = typeof routes[key] === 'function' ? routes[key](u) : routes[key]
    return new Response(JSON.stringify(body), { status: 200, headers: JSON_HEAD })
  })
  return asked
}
/** Every address that asks for posts (the posts routes and the picture page's twin), each once. */
const postReads = (asked) => [...new Set(asked.filter((u) => /\/api\/(?:r\/)?tweets\b/.test(u)))]
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)) })
const fresh = (ui) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{ui}</SWRConfig>
/** What a surface drew: the element under test alone, whatever the providers add around it. */
const Slot = ({ children }) => <div data-testid="slot">{children}</div>
const slot = () => screen.getByTestId('slot')

const NOW = Math.floor(Date.now() / 1000)
const POST = (id, text, extra = {}) => ({
  id, text, created_at: NOW - 600, author_handle: 'DeItaone', author_name: 'Walter Bloomberg', is_retweet: false,
  url: `https://x.com/DeItaone/status/${id}`, like_count: 12, retweet_count: 3, tickers: ['RNG'], ...extra,
})
const FEED = [POST('1', 'RingCentral raises its full year guide')]
const MOVERS = { ripping: [{ sym: 'RNG', pct: '+34.40%' }], drilling: [{ sym: 'GRND', pct: '-50.55%' }] }
const POSTS_API = {
  '/api/tweets/feed': FEED,
  '/api/tweets/has-tweets-batch': { RNG: 2 },
  '/api/tweets/ticker/': [POST('7', 'RNG beats on revenue')],
  '/api/tweets/popular/': { state: 'ok', posts: [POST('9', 'Everyone is talking about RNG', { author_handle: 'someone' })] },
}

describe('the movers rail', () => {
  it('CONTROL, in a browser: the tape, its posts and the post count on a mover', async () => {
    const asked = network(POSTS_API)
    renderWithProviders(fresh(<MoversSidebar data={MOVERS} />))
    expect(await screen.findByText('RingCentral raises its full year guide')).toBeInTheDocument()
    expect(screen.getByText('ON THE TAPE')).toBeInTheDocument()
    const count = await screen.findByTitle('2 recent tweets')
    fireEvent.click(count)
    expect(await screen.findByText('RNG beats on revenue')).toBeInTheDocument()
    expect(screen.getByText('@DeItaone')).toBeInTheDocument()
    expect(postReads(asked).length).toBeGreaterThanOrEqual(3)
  })

  it('inside the app: the movers alone. No tape, no label, no "nothing yet", no count, nothing asked', async () => {
    inApp()
    const asked = network(POSTS_API)
    renderWithProviders(fresh(<MoversSidebar data={MOVERS} />))
    await settle()
    expect(screen.getByText('RNG')).toBeInTheDocument()
    expect(screen.getByText('+34.40%')).toBeInTheDocument()
    expect(screen.getByText('GRND')).toBeInTheDocument()
    expect(screen.queryByText('ON THE TAPE')).toBeNull()
    expect(screen.queryByText('Nothing on the tape yet')).toBeNull()
    expect(screen.queryByText(/couldn.t be read/)).toBeNull()
    expect(screen.queryByTitle(/recent tweet/)).toBeNull()
    expect(screen.queryByText('RingCentral raises its full year guide')).toBeNull()
    expect(postReads(asked)).toEqual([])
  })
})

describe('Morning Wire: On the tape', () => {
  it('CONTROL, in a browser: the label and each post with its author', async () => {
    const asked = network(POSTS_API)
    renderWithProviders(fresh(<Slot><OnTheTape /></Slot>))
    expect(await screen.findByText('RingCentral raises its full year guide')).toBeInTheDocument()
    expect(screen.getByText('ON THE TAPE')).toBeInTheDocument()
    expect(screen.getByText('@DeItaone')).toBeInTheDocument()
    expect(postReads(asked)).toEqual(['/api/tweets/feed?hours=12&limit=50'])
  })

  it('inside the app: nothing at all is drawn, and nothing is asked', async () => {
    inApp()
    const asked = network(POSTS_API)
    renderWithProviders(fresh(<Slot><OnTheTape /></Slot>))
    await settle()
    expect(slot().innerHTML).toBe('')
    expect(postReads(asked)).toEqual([])
  })

  // The page's pull to refresh re-reads the tape by its address (MorningWire.jsx handleRefresh).
  function PullToRefresh() {
    const { mutate } = useSWRConfig()
    return <button onClick={() => mutate('/api/tweets/feed?hours=12&limit=50')}>refresh</button>
  }
  const tapeReads = (asked) => asked.filter((u) => u.startsWith('/api/tweets/feed')).length

  it('CONTROL, in a browser: a pull to refresh reads the tape again', async () => {
    const asked = network(POSTS_API)
    renderWithProviders(fresh(<><OnTheTape /><PullToRefresh /></>))
    await screen.findByText('RingCentral raises its full year guide')
    const before = tapeReads(asked)
    fireEvent.click(screen.getByText('refresh'))
    await waitFor(() => expect(tapeReads(asked)).toBe(before + 1))
  })

  it('inside the app: a pull to refresh asks for no post either', async () => {
    inApp()
    const asked = network(POSTS_API)
    renderWithProviders(fresh(<><OnTheTape /><PullToRefresh /></>))
    await settle()
    fireEvent.click(screen.getByText('refresh'))
    await settle()
    expect(postReads(asked)).toEqual([])
  })
})

describe('the tape tile', () => {
  it('CONTROL, in a browser: the posts with their author', async () => {
    const asked = network(POSTS_API)
    renderWithProviders(fresh(<TapeFeed />))
    expect(await screen.findByText('RingCentral raises its full year guide')).toBeInTheDocument()
    expect(screen.getByText('Walter Bloomberg')).toBeInTheDocument()
    expect(postReads(asked)).toHaveLength(1)
  })

  it('inside the app: the headline feed instead, no post and no post request', async () => {
    inApp()
    const asked = network({ ...POSTS_API, '/api/news': [] })
    renderWithProviders(fresh(<TapeFeed />))
    await settle()
    expect(screen.queryByText('RingCentral raises its full year guide')).toBeNull()
    expect(screen.queryByText('Walter Bloomberg')).toBeNull()
    expect(screen.queryByText('Nothing on the tape yet')).toBeNull()
    expect(postReads(asked)).toEqual([])
    expect(asked.some((u) => u.startsWith('/api/news'))).toBe(true)
  })
})

describe('The Desk: Posts', () => {
  const OURS = [POST('3', 'Our read on the open', { author_handle: 'tsdr_trading', author_name: 'TSDR' })]

  it('CONTROL, in a browser: the heading and a column for each account', async () => {
    const asked = network({ '/api/tweets/feed': OURS, '/api/desk/team': { team: [] } })
    renderWithProviders(fresh(<Slot><PostsSection /></Slot>))
    expect(await screen.findByText('Our read on the open')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Posts' })).toBeInTheDocument()
    expect(screen.getByText('@tsdr_trading')).toBeInTheDocument()
    expect(postReads(asked)).toEqual(['/api/tweets/feed?hours=168&limit=150&official=1'])
  })

  it('inside the app: no heading, no "No posts yet" box, nothing asked', async () => {
    inApp()
    const asked = network({ '/api/tweets/feed': OURS, '/api/desk/team': { team: [] } })
    renderWithProviders(fresh(<Slot><PostsSection /></Slot>))
    await settle()
    expect(slot().innerHTML).toBe('')
    expect(postReads(asked)).toEqual([])
  })
})

describe('the terminal posts panel', () => {
  const panel = (ui) => render(fresh(<Slot>{ui}</Slot>))

  it('CONTROL, in a browser: the posts, then Popular on X', async () => {
    const asked = network(POSTS_API)
    panel(<TwtPanel sym="RNG" />)
    expect(await screen.findByText('RNG beats on revenue')).toBeInTheDocument()
    expect(await screen.findByText('Popular on X, last 24 hours')).toBeInTheDocument()
    expect(screen.getByText('Everyone is talking about RNG')).toBeInTheDocument()
    expect(twitterUiEnabled()).toBe(true)
    expect(postReads(asked).sort()).toEqual([popularUrl('RNG'), tweetsUrl('RNG')].sort())
  })

  it('inside the app: it reads nothing, neither the posts nor the paid search', async () => {
    inApp()
    const asked = network(POSTS_API)
    panel(<TwtPanel sym="RNG" />)
    await settle()
    expect(twitterUiEnabled()).toBe(false)
    expect(screen.queryByText('RNG beats on revenue')).toBeNull()
    expect(screen.queryByText(/Popular on X/)).toBeNull()
    expect(screen.queryByTestId('terminal-twt-loading')).toBeNull()
    expect(screen.queryByTestId('terminal-twt-error')).toBeNull()
    expect(asked).toEqual([])
  })

  it('inside the app Popular on X draws nothing and asks nothing, even mounted by itself', async () => {
    inApp()
    const asked = network(POSTS_API)
    panel(<PopularOnX sym="RNG" shownIds={new Set()} />)
    await settle()
    expect(slot().innerHTML).toBe('')
    expect(asked).toEqual([])
  })
})

describe('the newsletter picture page (/r/tweets)', () => {
  const page = () => render(
    <MemoryRouter initialEntries={['/r/tweets?token=t&n=3']}>
      <Routes>
        <Route path="/r/tweets" element={<TweetsRender />} />
        <Route path="/" element={<div>HOME</div>} />
      </Routes>
    </MemoryRouter>,
  )

  it('CONTROL, in a browser: it reads the posts and draws the board', async () => {
    const asked = network({ '/api/r/tweets': { tweets: [POST('5', 'A top post')] } })
    page()
    expect(await screen.findByText('ON THE TAPE — TOP TWEETS')).toBeInTheDocument()
    expect(postReads(asked)).toEqual(['/api/r/tweets?token=t&n=3'])
  })

  it('inside the app: the address goes home and no post is asked for', async () => {
    inApp()
    const asked = network({ '/api/r/tweets': { tweets: [POST('5', 'A top post')] } })
    page()
    await settle()
    expect(screen.getByText('HOME')).toBeInTheDocument()
    expect(screen.queryByText(/TOP TWEETS/)).toBeNull()
    expect(asked).toEqual([])
  })
})

describe('the Notebook: Import a tweet', () => {
  it('CONTROL, in a browser: on when its flag is on', () => {
    latchNotebookFlags({ notebook_tweet_import_enabled: true })
    expect(tweetImportEnabled()).toBe(true)
  })

  it('inside the app: off, whatever the flag says (the button, /tweet and the sheet all ask this)', () => {
    latchNotebookFlags({ notebook_tweet_import_enabled: true })
    inApp()
    expect(tweetImportEnabled()).toBe(false)
  })
})

describe('Research: the bullish / bearish split', () => {
  const ROUTE = '/api/research/mention-series/NVDA/polarity'
  const SERIES = {
    ticker: 'NVDA', state: 'ok', source: '#main-chat ticker-mention store',
    polarity: { state: 'available', auto_labelled: true, route: ROUTE, windows: ['1w', '1m', '3m'], method: 'm' },
    window: { from: '2026-10-04', through: '2026-10-10', store_from: '2026-09-01', timezone: 'America/New_York' },
    points: [{ date: '2026-10-09', state: 'ok', mentions: 4, people: 3, room_mentions: 40, share_pct: 10 }],
    summary: { days_measured: 1, mentions_total: 4, last7_avg_mentions: 4, prior30_avg_mentions: null,
      last7_avg_share_pct: 10, prior30_avg_share_pct: null, last7_days: 1, prior30_days: 0 },
  }
  const ROOM = { source: 'room', id: 'r1', ts: 1, date: '2026-10-09', label: 'bullish', score: 0.8, text: 'calls loaded', text_state: 'kept', link: null, author: null }
  const X = { source: 'x', id: 't1', ts: 2, date: '2026-10-09', label: 'bearish', score: -0.6, text: 'downgrade incoming', text_state: 'kept', link: 'https://x.com/a/status/1', author: 'Benzinga' }
  /** The server's own rule (api/services/social_polarity.py view): `source=room` leaves the X rows out of everything. */
  const polarity = (u) => {
    const posts = /[?&]source=room\b/.test(u) ? [ROOM] : [ROOM, X]
    const n = (label) => posts.filter((p) => p.label === label).length
    return {
      ticker: 'NVDA', state: 'ok', auto_labelled: true, window_key: '1m', sort: 'newest', label_filter: 'all',
      retention_days: 90, method: 'auto-labelled by a word-and-emoji rule',
      window: { from: '2026-09-11', through: '2026-10-10', covered_from: '2026-09-11', timezone: 'America/New_York' },
      days: [{ date: '2026-10-09', state: 'ok', bullish: n('bullish'), bearish: n('bearish'), neutral: 0 }],
      totals: { bullish: n('bullish'), bearish: n('bearish'), neutral: 0, posts: posts.length, bull_share_pct: 50 },
      posts, posts_matching: posts.length,
    }
  }
  const routes = { [ROUTE]: polarity, '/api/research/mention-series/NVDA': SERIES }

  it('CONTROL, in a browser: the room and the X posts, as before', async () => {
    const asked = network(routes)
    render(fresh(<MentionSeriesPanel sym="nvda" />))
    expect(await screen.findByText('downgrade incoming')).toBeInTheDocument()
    expect(screen.getByText('calls loaded')).toBeInTheDocument()
    expect(screen.getByTestId('polarity-posts').textContent).toContain('X @Benzinga')
    const reads = asked.filter((u) => u.startsWith(ROUTE))
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every((u) => !u.includes('source='))).toBe(true)
  })

  it('inside the app: the room only. The request itself leaves the X posts out', async () => {
    inApp()
    const asked = network(routes)
    render(fresh(<MentionSeriesPanel sym="nvda" />))
    expect(await screen.findByText('calls loaded')).toBeInTheDocument()
    expect(screen.queryByText('downgrade incoming')).toBeNull()
    expect(screen.getByTestId('polarity-posts').textContent).not.toMatch(/\bX\b|Benzinga/)
    expect(screen.getByTestId('polarity-summary').textContent).toContain('of 1 posts')
    const reads = asked.filter((u) => u.startsWith(ROUTE))
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every((u) => /[?&]source=room\b/.test(u))).toBe(true)
  })
})

describe('Research: the catalysts feed', () => {
  const EVENTS = [
    { type: 'catalyst', title: 'Raised FY guide on AI demand', date: '2026-05-21', direction: 'up', move_pct: 12.4, source: 'Reuters', url: 'https://r.example/1' },
    { type: 'earnings', title: 'Q1 print, a beat', date: '2026-02-26', direction: 'down', move_pct: -3.46, source: 'Earnings' },
    { type: 'breaking', title: 'Partnership with Megacorp announced', date: '2026-08-20', direction: 'up', move_pct: 4, source: '@FinancialJuice', url: 'https://x.com/FinancialJuice/status/1' },
  ]
  const routes = { '/api/news-catalysts/NVDA': { symbol: 'NVDA', status: 'ready', events: EVENTS } }

  it('CONTROL, in a browser: the wire rows are in the feed', async () => {
    network(routes)
    render(fresh(<CatalystsSection sym="NVDA" />))
    expect(await screen.findByText('Partnership with Megacorp announced')).toBeInTheDocument()
    expect(screen.getByText('@FinancialJuice')).toBeInTheDocument()
    expect(screen.getByText('Wire')).toBeInTheDocument()
    expect(screen.getByTestId('catalysts-provenance').textContent).toContain('the curated wire')
  })

  it('inside the app: the wire rows are left out, the catalysts and the earnings stay', async () => {
    inApp()
    network(routes)
    render(fresh(<CatalystsSection sym="NVDA" />))
    expect(await screen.findByText('Raised FY guide on AI demand')).toBeInTheDocument()
    expect(screen.getByText('Q1 print, a beat')).toBeInTheDocument()
    expect(screen.queryByText('Partnership with Megacorp announced')).toBeNull()
    expect(screen.queryByText('@FinancialJuice')).toBeNull()
    expect(screen.queryByText('Wire')).toBeNull()
    expect(screen.getByTestId('catalysts-provenance').textContent).toBe('AI · generated catalysts and earnings reactions')
    expect(within(screen.getByTestId('catalysts-list')).getAllByRole('listitem')).toHaveLength(2)
  })
})

describe('Research: the news desk', () => {
  const ROW = (over) => ({
    id: 7, headline: 'Acme reports Q3 results', description: '', source: 'Reuters', source_class: 'journalism',
    url: 'https://example.test/a', published_at: '2026-09-30T12:00:00+00:00', category: 'earnings', relevance: 'direct',
    read_at: null, ...over,
  })
  const desk = {
    symbol: 'ACME', annotations: ['read'],
    source: 'UCT company-news store (FMP news, SEC EDGAR, curated X); no provider is called to answer this',
    items: [ROW(), ROW({ id: 8, headline: 'ACME halted, news pending', source: '@DeItaone', source_class: 'social', url: 'https://x.com/DeItaone/status/8' })],
  }
  const routes = { '/api/research/news-desk/ACME': desk }
  const tab = () => render(fresh(<DepthTab sym="acme" flags={{ news_read_state_enabled: true }} />))

  it('CONTROL, in a browser: the news and the X posts, and X named as a source', async () => {
    network(routes)
    tab()
    expect(await screen.findByText('ACME halted, news pending')).toBeInTheDocument()
    expect(screen.getAllByTestId('news-desk-row')).toHaveLength(2)
    expect(screen.getByTestId('news-desk').textContent).toContain('@DeItaone')
    expect(screen.getByTestId('news-desk').textContent).toContain('curated X')
    expect(screen.getByTestId('news-mark-all').textContent).toBe('Mark 2 read')
  })

  it('inside the app: the news stays, the X posts and their name are left out', async () => {
    inApp()
    network(routes)
    tab()
    expect(await screen.findByText('Acme reports Q3 results')).toBeInTheDocument()
    expect(screen.queryByText('ACME halted, news pending')).toBeNull()
    expect(screen.getAllByTestId('news-desk-row')).toHaveLength(1)
    const text = screen.getByTestId('news-desk').textContent
    expect(text).not.toContain('@DeItaone')
    expect(text).not.toMatch(/curated X/)
    expect(text).toContain('UCT company-news store (FMP news, SEC EDGAR); no provider is called to answer this.')
    expect(screen.getByTestId('news-mark-all').textContent).toBe('Mark 1 read')
  })
})

describe('"why isn\u2019t it on the list": the signals', () => {
  const body = {
    ticker: 'PENY', found: true, excluded_by_gate: true, verdict: 'excluded_by_gate', gate: 'quality',
    gate_reason: 'price $1.20 below $3 floor', market_date: '2026-09-29',
    signal_summary: { price: 1.2, gap_pct: 12.5, tweet_mention_count: 3, rss_headline_count: 2 },
  }
  const open = async () => {
    network({ '/api/catalysts/explain/': body })
    render(<AbsenceReceipt ticker="PENY" />)
    await act(async () => { fireEvent.click(screen.getByRole('button')) })
    await waitFor(() => expect(screen.getByTestId('absence-receipt-signals')).toBeInTheDocument())
    return screen.getByTestId('absence-receipt-signals').textContent
  }

  it('CONTROL, in a browser: the count of posts is one of the signals', async () => {
    const text = await open()
    expect(text).toContain('Social mentions')
    expect(text).toContain('News headlines')
  })

  it('inside the app: the count of posts is left out, the other signals stay', async () => {
    inApp()
    const text = await open()
    expect(text).not.toContain('Social mentions')
    expect(text).toContain('News headlines')
    expect(text).toContain('Gap %')
  })
})
