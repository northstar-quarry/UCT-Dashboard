// What a report carries besides the member's words (Release 2 spec E5, D4), and what the fold shows of it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { provideReportContext } from '../feedbackDoor'
import { setPlaceDetail } from '../../lib/places'
import { noteFailedRequest, notePage, resetTrail } from '../../lib/reportTrail'
import { noteDocumentTitle } from '../../surfaces/pageTitle.js'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import {
  CONTEXT_VERSION, NOT_SHOWN, ROW_OF, buildLabel, collectReportContext, contextLine, foldRows, foldSummary,
  foldSummaryList, pageNameFor, pagePath,
} from './reportContext'
import { FOLD_LABELS, NEVER_SENT } from './reportCopy'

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
      // Release 3: what became of the picture. The panel sets it at Send; a context on its own says none.
      shot: 'none',
    })
    expect(CONTEXT_VERSION).toBe(1)
  })

  it('a page with no symbol: the optional keys are absent, the fixed ones are always there', () => {
    goTo('/breadth')
    const ctx = collectReportContext()
    expect(Object.keys(ctx).sort()).toEqual(['build', 'crash', 'failed', 'page', 'screen', 'shot', 'trail', 'v'])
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

  it.each([
    // the brief's three, with the published page's real address (/p/:slug, pages/journal-2-0/lib/notePublishLink.js)
    ['/p/my-divorce-plan', '/p/:id'],
    ['/p/my-divorce-plan/n/why-i-left', '/p/:id/n/:id'],
    ['/journal-2-0/position/nvda', '/journal-2-0/position/:id'],
    ['/charts', '/charts'],
    // a word no route has is not kept, wherever it stands
    ['/published/my-divorce-plan', '/:id/:id'],
    ['/research/nvda/compare/amd', '/research/:id/compare/:id'],
    ['/community/how-i-lost-my-account', '/community/:id'],
    ['/journal/notebook/research/tsla', '/journal/notebook/research/:id'],
    ['/desk/article/the-week-i-blew-up', '/desk/article/:id'],
    ['/uct-20', '/uct-20'],
    ['/Charts', '/:id'],
    ['/screener?q=my%20private%20search#row-3', '/screener'],
    ['/', '/'],
  ])('⛔ pagePath keeps only the app\'s own route words: %s -> %s', (from, to) => { expect(pagePath(from)).toBe(to) })

  it('pagePath gives nothing for what is not a path', () => {
    for (const bad of ['', 'charts', '?q=1', null, undefined, 42]) expect(pagePath(bad)).toBe('')
  })

  it('⛔ words a member typed into an address reach neither the page, nor its name, nor the trail, nor a row', () => {
    notePage('/p/my-divorce-plan')
    notePage('/journal-2-0/position/nvda')
    notePage('/community/how-i-lost-my-account')
    goTo('/p/my-divorce-plan/n/why-i-left')
    const ctx = collectReportContext()
    expect(ctx.page.path).toBe('/p/:id/n/:id')
    expect(ctx.trail.map((r) => r.path)).toEqual(['/p/:id', '/journal-2-0/position/:id', '/community/:id'])
    const all = JSON.stringify(ctx) + JSON.stringify(foldRows(ctx))
    expect(all).not.toMatch(/divorce|why-i-left|why i left|nvda|lost/i)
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

  it('a page the route table does not name is called by its own route words, never by an id', () => {
    expect(pageNameFor('/journal-2-0/position/nvda')).toBe('Position')
    expect(pageNameFor('/journal-2-0/wrapped/2026')).toBe('Wrapped')
    expect(pageNameFor('/x9y8z7')).toBe('')
  })

  it('⛔ and never by words that are not a route of the app (an address a member chose)', () => {
    expect(pageNameFor('/p/my-divorce-plan')).toBe('P')
    expect(pageNameFor('/some-new-page/a1b2c3')).toBe('')
    expect(pageNameFor('/my-divorce-plan')).toBe('')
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
      'Page', 'Symbol', 'Timeframe', 'Indicators', 'Board', 'Screen', 'App version', 'Browser', 'Account', 'Recent pages',
      'Failed requests',
    ])
    const by = Object.fromEntries(rows.map((r) => [r.key, r.value]))
    expect(by.page).toBe('Charts')
    expect(by.symbol).toBe('NVDA')
    expect(by.timeframe).toBe('1D')
    expect(by.indicators).toBe('EMA 9, SMA 50, SMA 200, +2 more')
    expect(by.board).toBe('My board')
    expect(by.screen).toBe('1920 × 1080')
    expect(by.build).toBe('4f2a91c8')
    expect(by.browser).toBe('Name and version')
    expect(by.account).toBe('Your plan, and whether you use the web or the app')
    // all five pages go, each with its time: the newest two by name, then how many more
    expect(by.trail).toBe('Charts, Price alerts, +3 more, with times')
    expect(by.failed).toBe('1, with its address')
    expect(rows.find((r) => r.key === 'failed').note).toBe('and how many errors we logged for you in the last 24 hours')
  })

  it('a row with nothing to show is left out; no errors reads "None"', () => {
    const rows = foldRows({ page: { path: '/breadth', name: 'Breadth' }, screen: { w: 390, h: 844 }, build: '', trail: [], failed: [] })
    expect(rows.map((r) => r.key)).toEqual(['page', 'screen', 'browser', 'account', 'failed'])
    expect(rows.find((r) => r.key === 'failed').value).toBe('None')
    expect(foldRows(null).map((r) => r.key)).toEqual(['browser', 'account', 'failed'])
  })

  it('a Recording row only while the panel holds a recording: last, after the Picture row, in the member\'s words', () => {
    expect(foldRows(ctx).map((r) => r.key)).not.toContain('recording')
    expect(foldRows(ctx, null, { attached: false, seconds: 7, hidden: true }).map((r) => r.key)).not.toContain('recording')
    const rows = foldRows(ctx, { shot: 'page', hidden: true }, { attached: true, seconds: 18, hidden: true })
    expect(rows.slice(-2).map((r) => [r.label, r.value])).toEqual([
      ['Picture', 'This page, amounts hidden'], ['Recording', 'This tab, 0:18, amounts hidden'],
    ])
    const showing = foldRows(ctx, null, { attached: true, seconds: 5, hidden: false })
    expect(showing.find((r) => r.key === 'recording').value).toBe('This tab, 0:05, amounts showing')
  })

  it('failed requests are counted, and the row says their addresses go too', () => {
    const three = foldRows({ ...ctx, failed: [{ path: '/a', status: 500, at: 1 }, { path: '/b', status: 0, at: 2 }, { path: '/c', status: 404, at: 3 }] })
    expect(three.find((r) => r.key === 'failed').value).toBe('3, with their addresses')
    const two = foldRows({ ...ctx, failed: [{ path: '/a', status: 500, at: 1 }, { path: '/b', status: 0, at: 2 }] })
    expect(two.find((r) => r.key === 'failed').value).toBe('2, with their addresses')
  })

  it('the screen: its size with a real multiplication sign, then the pixel ratio when it is not 1, then touch', () => {
    const screenOf = (screen) => foldRows({ ...ctx, screen }).find((r) => r.key === 'screen')?.value
    expect(screenOf({ w: 1440, h: 900, dpr: 1, touch: false })).toBe('1440 × 900')
    expect(screenOf({ w: 1440, h: 900, dpr: 2, touch: false })).toBe('1440 × 900, 2x')
    expect(screenOf({ w: 390, h: 844, dpr: 3, touch: true })).toBe('390 × 844, 3x, touch')
    expect(screenOf({ w: 1280, h: 720, dpr: 1.25, touch: false })).toBe('1280 × 720, 1.25x')
    expect(screenOf({ w: 820, h: 1180, dpr: 1, touch: true })).toBe('820 × 1180, touch')
    expect(screenOf({ w: 0, h: 0, dpr: 2, touch: true })).toBeUndefined()
    expect('×'.codePointAt(0)).toBe(0xd7)   // U+00D7, not the letter x
  })

  it('recent pages: one page, two pages, and the same page many times', () => {
    const trailOf = (trail) => foldRows({ ...ctx, trail }).find((r) => r.key === 'trail')?.value
    expect(trailOf([{ path: '/charts', at: 1 }])).toBe('Charts, with times')
    expect(trailOf([{ path: '/screener', at: 1 }, { path: '/charts', at: 2 }])).toBe('Charts, Screener, with times')
    // three visits to two pages: both named, and the third visit is still counted (its time goes too)
    expect(trailOf([{ path: '/charts', at: 1 }, { path: '/screener', at: 2 }, { path: '/charts', at: 3 }])).toBe('Charts, Screener, +1 more, with times')
    expect(trailOf([{ path: '/screener', at: 1 }, { path: '/breadth', at: 2 }, { path: '/alerts', at: 3 }, { path: '/support', at: 4 }, { path: '/settings', at: 5 }, { path: '/screener', at: 6 }, { path: '/charts', at: 7 }]))
      .toBe('Charts, Screener, +5 more, with times')
    expect(trailOf([])).toBeUndefined()
  })

  it('the error screen has a row only when the panel was opened from it', () => {
    const crashOf = (crash) => foldRows({ ...ctx, crash }).find((r) => r.key === 'crash')
    expect(crashOf(true)).toEqual({ key: 'crash', label: 'Error screen', value: 'Yes' })
    expect(crashOf(false)).toBeUndefined()
    expect(crashOf('yes')).toBeUndefined()
  })

  it('a page with no name is shown by its path (it is sent either way)', () => {
    const rows = foldRows({ ...ctx, page: { path: '/journal-2-0/trade/:id', name: '' } })
    expect(rows.find((r) => r.key === 'page').value).toBe('/journal-2-0/trade/:id')
  })

  it('the summary names the first three and counts the rest', () => {
    const rows = foldRows(ctx)
    expect(foldSummary(rows)).toBe('What we send: Page, symbol, timeframe and 8 more')
    expect(foldSummaryList(rows)).toBe('Page, symbol, timeframe and 8 more')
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

// ── the reported bar (Release 4 spec C2, C7) ────────────────────────────────────────────────────────────────────
describe('the reported bar: copied key by key, or not at all', () => {
  const BAR = {
    v: 1, sym: 'NVDA', tf: '5', start: '2026-12-22T15:30:00Z', o: 134.2, h: 134.8, l: 133.9, c: 134.55, vol: 1200000,
    forming: false, ha: false, ext: true, style: 'candles', pick: 'pointed',
  }
  const DAILY_LINE = { v: 1, sym: 'NVDA', tf: 'D', start: '2026-12-22', c: 134.55, forming: false, ha: false, ext: false, style: 'line', pick: 'newest' }
  const barOf = (bar) => collectReportContext({ bar }).bar

  it('a whole bar is carried as it came, in the order the server keeps it', () => {
    const got = barOf(BAR)
    expect(got).toEqual(BAR)
    expect(got).not.toBe(BAR)                                    // a copy: the caller's object is never held
    expect(Object.keys(got)).toEqual(['v', 'sym', 'tf', 'start', 'o', 'h', 'l', 'c', 'vol', 'forming', 'ha', 'ext', 'style', 'pick'])
    expect(barOf(DAILY_LINE)).toEqual(DAILY_LINE)
  })

  it('no bar passed: the context has no bar key at all', () => {
    expect('bar' in collectReportContext()).toBe(false)
    expect('bar' in collectReportContext({ crash: true })).toBe(false)
    expect('bar' in collectReportContext({ bar: null })).toBe(false)
  })

  it('⛔ only the known keys: anything else on it stays in the browser', () => {
    expect(barOf({ ...BAR, shares: 100, pnl: -42.5, note: 'my stop', rows: [{ t: 1 }], returnTo: {} })).toEqual(BAR)
  })

  it('⛔ a bar is the caller\'s alone: a page\'s provider and its place cannot add one', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: '5', bar: BAR })
    provide(() => ({ board: 'My board', bar: BAR }))
    const ctx = collectReportContext()
    expect(ctx.board).toBe('My board')                           // CONTROL: the provider was read
    expect('bar' in ctx).toBe(false)
  })

  it.each([
    ['not an object', 'NVDA 5'],
    ['a list', [BAR]],
    ['another format number', { ...BAR, v: 2 }],
    ['no format number', (() => { const { v: _v, ...rest } = BAR; return rest })()],
    ['a symbol with a space', { ...BAR, sym: 'NV DA' }],
    ['a symbol that is markup', { ...BAR, sym: '<img src=x>' }],
    ['no symbol', { ...BAR, sym: '' }],
    ['a timeframe that is not a code', { ...BAR, tf: '5 min' }],
    ['a timeframe that is a number', { ...BAR, tf: 5 }],
    ['a start that is words', { ...BAR, start: 'Dec 22 10:30 ET' }],
    ['a start with an offset', { ...BAR, start: '2026-12-22T10:30:00-05:00' }],
    ['an intraday code with a date', { ...BAR, start: '2026-12-22' }],
    ['a daily code with a clock time', { ...DAILY_LINE, start: '2026-12-22T15:30:00Z' }],
    ['no close', (() => { const { c: _c, ...rest } = BAR; return rest })()],
    ['a close that is text', { ...BAR, c: '134.55' }],
    ['a close that is not finite', { ...BAR, c: Number.POSITIVE_INFINITY }],
    ['a close that is NaN', { ...BAR, c: Number.NaN }],
  ])('off its shape (%s): the WHOLE bar is dropped, and the rest of the context is as ever', (_name, bar) => {
    const ctx = collectReportContext({ crash: true, bar })
    expect('bar' in ctx).toBe(false)
    expect(ctx.crash).toBe(true)
    expect(ctx.page).toEqual({ path: '/charts', name: 'Charts' })
  })

  it('open, high and low come together or not at all (a line chart draws the close only)', () => {
    const { o: _o, ...noOpen } = BAR
    expect(barOf(noOpen)).toEqual((() => { const { o: _a, h: _b, l: _c, ...rest } = BAR; return rest })())
    expect('h' in barOf({ ...BAR, l: Number.NaN })).toBe(false)
    expect('o' in barOf({ ...BAR, h: '134.8' })).toBe(false)
    expect(barOf({ ...BAR, h: '134.8' }).c).toBe(134.55)
  })

  it('a volume that is not a count is dropped alone', () => {
    for (const vol of [-1, Number.NaN, '1200000', null, Number.POSITIVE_INFINITY]) {
      const got = barOf({ ...BAR, vol })
      expect('vol' in got, String(vol)).toBe(false)
      expect(got.c).toBe(134.55)
    }
    expect(barOf({ ...BAR, vol: 0 }).vol).toBe(0)
  })

  it('the three switches are true only for true, and always there', () => {
    expect(barOf({ ...BAR, forming: 1, ha: 'yes', ext: 'true' })).toMatchObject({ forming: false, ha: false, ext: false })
    expect(barOf({ ...BAR, forming: true, ha: true, ext: true })).toMatchObject({ forming: true, ha: true, ext: true })
    const { forming: _f, ha: _h, ext: _e, ...none } = BAR
    expect(barOf(none)).toMatchObject({ forming: false, ha: false, ext: false })
  })

  it('the style is one of the six words or absent; the pick is one of the four, else pointed', () => {
    for (const style of ['candles', 'hollow', 'hlc', 'bars', 'line', 'area']) expect(barOf({ ...BAR, style }).style).toBe(style)
    expect('style' in barOf({ ...BAR, style: 'renko' })).toBe(false)
    expect('style' in barOf({ ...BAR, style: 7 })).toBe(false)
    for (const pick of ['pointed', 'held', 'nearest', 'newest']) expect(barOf({ ...BAR, pick }).pick).toBe(pick)
    expect(barOf({ ...BAR, pick: 'guessed' }).pick).toBe('pointed')
    const { pick: _p, ...noPick } = BAR
    expect(barOf(noPick).pick).toBe('pointed')
  })

  it('the symbol is written as the Symbol row writes one', () => {
    expect(barOf({ ...BAR, sym: ' nvda ' }).sym).toBe('NVDA')
    expect(barOf({ ...BAR, sym: 'BRK-B' }).sym).toBe('BRK-B')
    expect(barOf({ ...BAR, sym: 'X:BTCUSD' }).sym).toBe('X:BTCUSD')
  })

  it('the fold: one "Bar" row, right after Timeframe, in the words of lib/barWords.js', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-23T17:00:00Z'))
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: '5' })
    const rows = foldRows(collectReportContext({ bar: BAR }))
    const keys = rows.map((r) => r.key)
    expect(keys.indexOf('bar')).toBe(keys.indexOf('timeframe') + 1)
    expect(rows.find((r) => r.key === 'bar')).toEqual({
      key: 'bar',
      label: 'Bar',
      value: 'NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M. Candles, Heikin-Ashi off, extended hours on, bar finished.',
    })
    expect(FOLD_LABELS.bar).toBe('Bar')
  })

  it('the fold: no bar, no row', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: '5' })
    expect(foldRows(collectReportContext()).map((r) => r.key)).not.toContain('bar')
    expect(foldRows(collectReportContext({ bar: { ...BAR, v: 2 } })).map((r) => r.key)).not.toContain('bar')
  })
})

// ── "What we send" is the WHOLE of what is sent ─────────────────────────────────────────────────────────────────
// The fold is a promise: a member opens it to see what leaves with their words. A key added to the context in a later
// release and left out of the fold breaks that promise without breaking anything else. So this walks the context the
// panel really builds, key by key, and each one must name its row (ROW_OF) and that row must be drawn.
/** Every leaf of a context: "page.path", "screen.dpr", "trail.at" (a list of rows is walked through its first row). */
function leafKeys(value, prefix = '') {
  if (Array.isArray(value)) {
    const first = value[0]
    return first && typeof first === 'object' ? leafKeys(first, prefix) : [prefix]
  }
  if (value && typeof value === 'object') {
    return Object.keys(value).flatMap((k) => leafKeys(value[k], prefix ? `${prefix}.${k}` : k))
  }
  return [prefix]
}

/** A reported bar with every key a bar can carry (Release 4: a chart menu's report row). */
const FULL_BAR = Object.freeze({
  v: 1, sym: 'NVDA', tf: '5', start: '2026-12-22T15:30:00Z', o: 134.2, h: 134.8, l: 133.9, c: 134.55, vol: 1200000,
  forming: false, ha: false, ext: true, style: 'candles', pick: 'pointed',
})

/** A context with every part present: a chart page with a board, a trail, a failed request, opened from the error
 *  screen, carrying a reported bar. */
function fullContext() {
  notePage('/screener')
  notePage('/charts')
  noteFailedRequest('/api/bars/NVDA?tf=D', 502)
  setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
  provide(() => ({ board: 'My board', indicators: ['EMA 9', 'SMA 200'] }))
  return collectReportContext({ crash: true, bar: FULL_BAR })
}

/** The keys of the dict server_context() returns, read from the server's own file (never retyped here). */
function serverContextKeys() {
  let dir = process.cwd()
  let file = ''
  for (let i = 0; i < 8 && !file; i += 1) {
    const at = path.join(dir, 'api', 'services', 'report_context.py')
    if (fs.existsSync(at)) file = at
    dir = path.dirname(dir)
  }
  if (!file) throw new Error('reportContext.test: api/services/report_context.py not found from ' + process.cwd())
  const src = fs.readFileSync(file, 'utf8')
  const fn = src.slice(src.indexOf('def server_context('))
  const ret = /\n {4}return \{([\s\S]*?)\n {4}\}/.exec(fn)
  if (!ret) throw new Error('reportContext.test: server_context() no longer returns a dict literal')
  return [...ret[1].matchAll(/^\s*"([a-z0-9_]+)":/gm)].map((m) => m[1])
}

describe('⛔ "What we send" shows everything that is sent', () => {
  it('CONTROL: the walk sees every part of a full context', () => {
    expect(leafKeys(fullContext()).sort()).toEqual([
      'bar.c', 'bar.ext', 'bar.forming', 'bar.h', 'bar.ha', 'bar.l', 'bar.o', 'bar.pick', 'bar.start', 'bar.style', 'bar.sym',
      'bar.tf', 'bar.v', 'bar.vol',
      'board', 'build', 'crash', 'failed.at', 'failed.path', 'failed.status', 'indicators', 'page.name', 'page.path',
      'screen.dpr', 'screen.h', 'screen.touch', 'screen.w', 'shot', 'symbol', 'timeframe', 'trail.at', 'trail.path', 'v',
    ])
  })

  it('every key of the context has a row, and that row is on screen', () => {
    const ctx = fullContext()
    const drawn = foldRows(ctx).map((r) => r.key)
    for (const key of leafKeys(ctx)) {
      if (NOT_SHOWN.includes(key)) continue
      expect(Object.keys(ROW_OF), `"${key}" is sent with a report and no row of "What we send" says so`).toContain(key)
      expect(drawn, `"${key}" names the row "${ROW_OF[key]}", which is not drawn`).toContain(ROW_OF[key])
    }
  })

  it('what is sent and not shown is only the number of the format', () => {
    expect([...NOT_SHOWN]).toEqual(['v'])
    expect(fullContext().v).toBe(CONTEXT_VERSION)
  })

  it('every row the map names is a real row with a label, and no key in it is left over from a part that is gone', () => {
    const sent = [...leafKeys(fullContext()), ...serverContextKeys()]
    for (const [key, row] of Object.entries(ROW_OF)) {
      expect(FOLD_LABELS[row], `"${key}" names a row with no label: ${row}`).toBeTruthy()
      expect(sent, `"${key}" is in ROW_OF and nothing sends it`).toContain(key)
    }
  })

  it('what the server adds from the request has a row too (api/services/report_context.py server_context)', () => {
    const keys = serverContextKeys()
    expect([...keys].sort()).toEqual(['client', 'errors_24h', 'plan', 'ua'])   // CONTROL: the reader found the dict
    const drawn = foldRows(fullContext()).map((r) => r.key)
    for (const key of keys) {
      expect(Object.keys(ROW_OF), `the server adds "${key}" to a report and no row of "What we send" says so`).toContain(key)
      expect(drawn).toContain(ROW_OF[key])
    }
  })
})
