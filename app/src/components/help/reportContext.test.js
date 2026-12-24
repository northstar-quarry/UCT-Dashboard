// What a report carries besides the member's words (Release 2 spec E5, D4), and what the fold shows of it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { provideReportContext } from '../feedbackDoor'
import { setPlaceDetail } from '../../lib/places'
import { noteFailedRequest, notePage, resetTrail } from '../../lib/reportTrail'
import { noteDocumentTitle } from '../../surfaces/pageTitle.js'
import {
  CONTEXT_VERSION, buildLabel, collectReportContext, contextLine, foldRows, foldSummary, foldSummaryList, pageNameFor,
} from './reportContext'
import { NEVER_SENT } from './reportCopy'

const releases = []
const provide = (getter) => { releases.push(provideReportContext(getter)) }
const goTo = (url) => { window.history.pushState({}, '', url) }
let script = null
const setBuild = (src) => {
  script?.remove()
  script = document.createElement('script')
  script.type = 'module'
  script.setAttribute('src', src)
  document.head.appendChild(script)
}

beforeEach(() => {
  resetTrail()
  setPlaceDetail(null)
  goTo('/charts')
  setBuild('/assets/index-4f2a91c8.js')
})
afterEach(() => {
  while (releases.length) releases.pop()()
  script?.remove()
  script = null
  setPlaceDetail(null)
  document.title = ''
  goTo('/')
  vi.restoreAllMocks()
})

describe('collectReportContext: the shape the server stores (spec D4)', () => {
  it('a chart page: page, symbol, timeframe, indicators, board, screen, build, trail, failed, crash', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_766_500_000_000)
    notePage('/screener')
    notePage('/charts')
    noteFailedRequest('/api/bars/NVDA?tf=D', 502)
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    provide(() => ({ board: 'My board', indicators: ['EMA 9', 'SMA 200', 'Volume'] }))
    const ctx = collectReportContext()
    expect(ctx).toEqual({
      v: 1,
      page: { path: '/charts', name: 'Charts' },
      symbol: 'NVDA',
      timeframe: '1D',
      indicators: ['EMA 9', 'SMA 200', 'Volume'],
      board: 'My board',
      screen: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1, touch: false },
      build: 'assets/index-4f2a91c8.js',
      trail: [{ path: '/screener', at: 1_766_500_000 }, { path: '/charts', at: 1_766_500_000 }],
      failed: [{ path: '/api/bars/:id', status: 502, at: 1_766_500_000 }],
      crash: false,
    })
    expect(CONTEXT_VERSION).toBe(1)
  })

  it('a page with no symbol: the optional keys are absent, the fixed ones are always there', () => {
    goTo('/breadth')
    const ctx = collectReportContext()
    expect(Object.keys(ctx).sort()).toEqual(['build', 'crash', 'failed', 'page', 'screen', 'trail', 'v'])
    expect(ctx.page).toEqual({ path: '/breadth', name: 'Breadth' })
    expect(ctx.trail).toEqual([])
    expect(ctx.failed).toEqual([])
  })

  it('survives JSON as it is (what Send posts)', () => {
    setPlaceDetail({ path: '/charts', sym: 'AMD', tf: '5' })
    const ctx = collectReportContext({ crash: true })
    expect(JSON.parse(JSON.stringify(ctx))).toEqual(ctx)
    expect(ctx.crash).toBe(true)
    expect(ctx.timeframe).toBe('5m')
  })

  it('touch follows the pointer, and the screen is whole numbers', () => {
    const real = window.matchMedia
    window.matchMedia = (q) => ({ matches: /pointer:\s*coarse/.test(q), media: q, addEventListener() {}, removeEventListener() {} })
    try { expect(collectReportContext().screen.touch).toBe(true) } finally { window.matchMedia = real }
    const s = collectReportContext().screen
    expect(Number.isInteger(s.w) && Number.isInteger(s.h)).toBe(true)
  })
})

describe('privacy: paths', () => {
  it('the page path loses its query and fragment, and an id in it becomes :id', () => {
    goTo('/journal/notebook/8f3a91?note=77&q=my%20stop%20is%20120#para-2')
    const ctx = collectReportContext()
    expect(ctx.page.path).toBe('/journal/notebook/:id')
    expect(JSON.stringify(ctx)).not.toMatch(/8f3a91|my%20stop|note=|para-2/)
  })

  it('⛔ a query string never reaches the trail or the failed list, however it was noted', () => {
    notePage('/screener?q=my%20private%20search')
    notePage('/research/NVDA?from=alert-9912')
    noteFailedRequest('/api/j2/notes?search=margin%20call', 500)
    noteFailedRequest('https://uct.test/api/share/tok_AbC123xyz?key=s3cret', 404)
    const ctx = collectReportContext()
    expect(ctx.trail.map((r) => r.path)).toEqual(['/screener', '/research/:id'])
    expect(ctx.failed.map((r) => [r.path, r.status])).toEqual([['/api/:id/notes', 500], ['/api/share/:id', 404]])
    expect(JSON.stringify(ctx)).not.toMatch(/private|alert-9912|margin|s3cret|tok_AbC|[?#]/)
  })

  it('⛔ even a ring row that carries a query (a future caller writing one) is cut here before it leaves', async () => {
    vi.resetModules()
    vi.doMock('../../lib/reportTrail', () => ({
      readTrail: () => ({
        trail: [{ path: '/screener?q=secret-search#x', at: 10 }],
        failed: [{ path: '/api/quote?sym=TSLA&acct=998877', status: 500, at: 11 }],
      }),
    }))
    try {
      const fresh = await import('./reportContext')
      const ctx = fresh.collectReportContext()
      expect(ctx.trail).toEqual([{ path: '/screener', at: 10 }])
      expect(ctx.failed).toEqual([{ path: '/api/quote', status: 500, at: 11 }])
      expect(JSON.stringify(ctx)).not.toMatch(/secret|998877|TSLA/)
    } finally {
      vi.doUnmock('../../lib/reportTrail')
      vi.resetModules()
    }
  })

  it('keeps at most the last 8 of each ring', () => {
    for (let i = 0; i < 12; i += 1) { notePage(i % 2 ? '/charts' : '/breadth'); noteFailedRequest('/api/quote', 500) }
    const ctx = collectReportContext()
    expect(ctx.trail).toHaveLength(8)
    expect(ctx.failed).toHaveLength(8)
  })
})

describe('privacy: what is never read', () => {
  it("⛔ an open note's title is in the tab's title and never in the report", () => {
    goTo('/journal/notebook?note=41')
    document.title = noteDocumentTitle('Why I sold my 400 shares of ACME')
    const ctx = collectReportContext()
    expect(ctx.page).toEqual({ path: '/journal/notebook', name: 'Notebook' })
    expect(JSON.stringify(ctx)).not.toMatch(/ACME|400 shares|Why I sold/)
    expect(JSON.stringify(foldRows(ctx))).not.toMatch(/ACME|400 shares|Why I sold/)
  })

  it('⛔ reads no storage, no cookie and no page text', () => {
    localStorage.setItem('uct.watchlist.names', 'Retirement account')
    document.body.innerHTML = '<main><p>Position: 400 ACME at 12.50</p><textarea>my note</textarea></main>'
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    const key = vi.spyOn(Storage.prototype, 'key')
    const cookie = vi.spyOn(Document.prototype, 'cookie', 'get')
    const title = vi.spyOn(Document.prototype, 'title', 'get')
    const text = vi.spyOn(Node.prototype, 'textContent', 'get')
    const inner = vi.spyOn(Element.prototype, 'innerHTML', 'get')
    const ctx = collectReportContext()
    foldRows(ctx)
    expect(getItem).not.toHaveBeenCalled()
    expect(key).not.toHaveBeenCalled()
    expect(cookie).not.toHaveBeenCalled()
    expect(title).not.toHaveBeenCalled()
    expect(text).not.toHaveBeenCalled()
    expect(inner).not.toHaveBeenCalled()
    vi.restoreAllMocks()
    expect(JSON.stringify(ctx)).not.toMatch(/Retirement|ACME|12\.50|my note/)
    document.body.innerHTML = ''
    localStorage.removeItem('uct.watchlist.names')
  })

  it('a symbol, a timeframe, an indicator or a board that is not what it says is dropped or cut', () => {
    provide(() => ({
      symbol: 'my whole watchlist: NVDA AMD TSLA',
      timeframe: '<script>alert(1)</script>',
      indicators: ['EMA 9', '', 42, null, 'EMA 9', 'x'.repeat(90), ...Array.from({ length: 20 }, (_, i) => `I${i}`)],
      board: 'B'.repeat(200),
    }))
    const ctx = collectReportContext()
    expect(ctx.symbol).toBeUndefined()
    expect(ctx.timeframe).toBeUndefined()
    expect(ctx.indicators).toHaveLength(12)
    expect(ctx.indicators[0]).toBe('EMA 9')
    expect(ctx.indicators[1]).toHaveLength(40)
    expect(ctx.board).toHaveLength(60)
  })
})

describe('who wins: the place, then what the page provides, then what the caller passes', () => {
  it('provided context beats the place detail', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    provide(() => ({ symbol: 'amd', timeframe: '60' }))
    const ctx = collectReportContext()
    expect(ctx.symbol).toBe('AMD')
    expect(ctx.timeframe).toBe('1h')
  })

  it('what the caller passes beats both', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    provide(() => ({ symbol: 'AMD', board: 'Swing' }))
    const ctx = collectReportContext({ symbol: 'TSLA', crash: true })
    expect(ctx).toMatchObject({ symbol: 'TSLA', timeframe: '1D', board: 'Swing', crash: true })
  })

  it("a place published by ANOTHER page is not this page's symbol", () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
    goTo('/breadth')
    const ctx = collectReportContext()
    expect(ctx.symbol).toBeUndefined()
    expect(ctx.timeframe).toBeUndefined()
  })

  it('a provider that throws is skipped; a released one is gone', () => {
    provide(() => { throw new Error('page fault') })
    const off = provideReportContext(() => ({ board: 'Gone' }))
    off()
    provide(() => ({ board: 'Here' }))
    expect(collectReportContext().board).toBe('Here')
  })

  it('crash is true only when the caller says so', () => {
    expect(collectReportContext().crash).toBe(false)
    expect(collectReportContext({ crash: 'yes' }).crash).toBe(false)
    expect(collectReportContext({ crash: true }).crash).toBe(true)
  })
})

describe('pageNameFor', () => {
  it.each([
    ['/charts', 'Charts'],
    ['/journal/notebook', 'Notebook'],
    ['/settings', 'Settings'],
    ['/support', 'Support'],
    ['/alerts', 'Price alerts'],
  ])('%s is "%s"', (path, name) => { expect(pageNameFor(path)).toBe(name) })

  it('a page the route table does not name is called by its own words, never by an id', () => {
    expect(pageNameFor('/some-new-page/a1b2c3')).toBe('Some new page')
    expect(pageNameFor('/x9y8z7')).toBe('')
  })
})

describe('contextLine', () => {
  it('"Charts, NVDA, 1D", leaving out what is absent', () => {
    expect(contextLine({ page: { name: 'Charts' }, symbol: 'NVDA', timeframe: '1D' })).toBe('Charts, NVDA, 1D')
    expect(contextLine({ page: { name: 'Breadth' } })).toBe('Breadth')
    expect(contextLine({ page: { name: 'Research' }, symbol: 'AMD' })).toBe('Research, AMD')
    expect(contextLine(null)).toBe('')
  })
})

describe('the fold', () => {
  const ctx = {
    v: 1, page: { path: '/charts', name: 'Charts' }, symbol: 'NVDA', timeframe: '1D',
    indicators: ['EMA 9', 'SMA 50', 'SMA 200', 'Volume', 'RSI'], board: 'My board',
    screen: { w: 1920, h: 1080, dpr: 1, touch: false }, build: 'assets/index-4f2a91c8.js',
    trail: [{ path: '/screener', at: 1 }, { path: '/breadth', at: 2 }, { path: '/screener', at: 3 }, { path: '/alerts', at: 4 }, { path: '/charts', at: 5 }],
    failed: [{ path: '/api/bars/:id', status: 502, at: 1_766_500_000 }], crash: false,
  }

  it('one row per fact, in the order the member reads them', () => {
    const rows = foldRows(ctx)
    expect(rows.map((r) => r.label)).toEqual([
      'Page', 'Symbol', 'Timeframe', 'Indicators', 'Board', 'Screen size', 'App version', 'Browser', 'Recent pages', 'Recent errors',
    ])
    const by = Object.fromEntries(rows.map((r) => [r.key, r.value]))
    expect(by.page).toBe('Charts')
    expect(by.symbol).toBe('NVDA')
    expect(by.timeframe).toBe('1D')
    expect(by.indicators).toBe('EMA 9, SMA 50, SMA 200, +2 more')
    expect(by.board).toBe('My board')
    expect(by.screen).toBe('1920 × 1080')
    expect(by.build).toBe('4f2a91c8')
    expect(by.browser).toBe('As your browser reports it')
    // newest first, each page once, and not the page the member is on
    expect(by.trail).toBe('Price alerts, Screener, Breadth')
    expect(by.failed).toMatch(/^1 failed request, \d{1,2}:\d{2}/)
    expect(rows.find((r) => r.key === 'failed').note).toBe('plus a count of errors we already recorded for you')
  })

  it('a row with nothing to show is left out; no errors reads "None"', () => {
    const rows = foldRows({ page: { path: '/breadth', name: 'Breadth' }, screen: { w: 390, h: 844 }, build: '', trail: [], failed: [] })
    expect(rows.map((r) => r.key)).toEqual(['page', 'screen', 'browser', 'failed'])
    expect(rows.find((r) => r.key === 'failed').value).toBe('None')
    expect(foldRows(null).map((r) => r.key)).toEqual(['browser', 'failed'])
  })

  it('several failed requests are counted', () => {
    const rows = foldRows({ ...ctx, failed: [{ path: '/a', status: 500, at: 1 }, { path: '/b', status: 0, at: 2 }, { path: '/c', status: 404, at: 3 }] })
    expect(rows.find((r) => r.key === 'failed').value).toMatch(/^3 failed requests/)
  })

  it('the summary names the first three and counts the rest', () => {
    const rows = foldRows(ctx)
    expect(foldSummary(rows)).toBe('What we send: Page, symbol, timeframe and 7 more')
    expect(foldSummaryList(rows)).toBe('Page, symbol, timeframe and 7 more')
    expect(foldSummaryList([{ label: 'Page' }])).toBe('Page')
    expect(foldSummaryList([{ label: 'Page' }, { label: 'Browser' }])).toBe('Page and browser')
    expect(foldSummaryList([{ label: 'Page' }, { label: 'Screen size' }, { label: 'Browser' }])).toBe('Page, screen size and browser')
    expect(foldSummary([])).toBe('What we send')
  })

  it('buildLabel shows the real build id, short', () => {
    expect(buildLabel('assets/index-4f2a91c8.js')).toBe('4f2a91c8')
    expect(buildLabel('assets/index-Dk3_xQ9a.js')).toBe('Dk3_xQ9a')
    expect(buildLabel('assets/main.js')).toBe('main')
    expect(buildLabel('')).toBe('')
  })

  it("the never-sent line is the spec's own", () => {
    expect(NEVER_SENT).toBe('Never sent: notes, amounts, watchlist names, passwords.')
  })
})
