// THE NEWS TAPE COSTS NOTHING AT REST (2026-12-02, speed rig 46922771273, the owner's /charts board at rest, 4x CPU,
// market hours: the tape took about 76 ms of every second with no press, in three parts: the end check's layout read
// (fixed by #3737), the rows' time formatting (#3739) and the two below).
//   Q1 (red first) a quote tick renders NO part of the widget: not the widget, not a row (it read the stream itself, so
//      every publish, about once a second, rendered the widget and every row naming a ticking symbol)
//   Q2 (red first) a tick that flips a ticker's tone renders only the headlines naming that symbol, and never the widget
//   Q3 CONTROL: the tone does change on screen, and the hover title names the newest price when the pointer arrives
//   L1 (red first) at the live edge, followed, an arriving headline reads no layout (scrollHeight and two boxes were a
//      forced layout of the whole board per arrival)
//   L2 CONTROL: scrolled away from the top, an arrival still reads the list and holds the reader's place (Jump to live);
//      back at the top, the count clears
//   Z1 (review of #3766) an edge with no box (the board hidden by CSS: every edge answers "not intersecting", width 0)
//      moves nothing: the reader is still at the top and the next arrival is followed
//   A1 (review of #3766) the board hidden and shown again (<Activity>, the keep-alive): the reader's place is kept (the
//      new-view reset ran on every reveal and sent them to the top), and where they are is asked afresh
//   T1 (review of #3768, F1) a headline committed together with its symbol's first pooled quote shows its tone in that
//      very commit (read from inside a layout effect, nothing flushed in between): no uncoloured frame
//   S1 (red first) a scroll event nobody made (rig 46967344880: a timeframe press relays the board, the list fires
//      `scroll`, and the handler read scrollTop / clientHeight / scrollHeight: 64 ms per press at 4x) reads no layout
//      and renders nothing: where the reader is comes from the browser's IntersectionObserver, not from a read
// The pool, the day server and the price stream are faked; synthetic headlines only. The stream fake re-renders only its
// own consumer, as the real hook does (useSyncExternalStore), so the counts are what a real tick costs.
import { Activity, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// One clock for the file, midday in New York and set before any import reads it: a run just after midnight there
// had the headlines on the day before (the same cure, and what it cost, in TradeExchangeNewsWidget.terminal.test.jsx).
vi.hoisted(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
  vi.setSystemTime(new Date('2026-11-24T17:00:00Z'))
})
afterAll(() => vi.useRealTimers())

const feed = vi.hoisted(() => {
  const listeners = new Set()
  let state = { status: 'idle', items: [], epoch: 'e', lastSeq: 0, firstSeq: 0, coverage: null, provisional: true }
  return {
    listeners,
    get: () => state,
    set(next) { state = { ...state, ...next }; for (const fn of [...listeners]) fn(state) },
    reset() { listeners.clear(); state = { status: 'idle', items: [], epoch: 'e', lastSeq: 0, firstSeq: 0, coverage: null, provisional: true } },
  }
})
vi.mock('../../../lib/tradeExchangeNewsStreamManager', async () => {
  const { fakeNewsDay, fakeNewsDays } = await import('../../../testing/tradeExchangeNews/fakeNewsDay')
  return {
    subscribe: (fn) => { feed.listeners.add(fn); return () => feed.listeners.delete(fn) },
    getSnapshot: () => feed.get(),
    retry: vi.fn(),
    fetchDay: async (body) => fakeNewsDay(feed.get().items, body, {}),
    fetchDays: async () => fakeNewsDays(feed.get().items, {}),
    claimAnnouncement: () => true,
  }
})
vi.mock('../WorkspaceContext', () => ({
  useLinkedSym: () => 'NVDA',
  useWorkspace: () => ({ groupSyms: { A: 'NVDA' }, setGroupSym: vi.fn(), applyThemeToAllWidgets: vi.fn() }),
}))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: vi.fn() }), parsePref: (_v, d) => d }))
vi.mock('../../../utils/alertSound', async (orig) => ({ ...(await orig()), playAlertSound: vi.fn(), previewSound: vi.fn() }))
vi.mock('swr', () => ({ default: () => ({ data: undefined, mutate: vi.fn() }) }))
vi.mock('../../watchlist/prebuiltDirectory', () => ({
  PICKER_MY_LISTS_URL: '/api/watchlists?include_items=0&include_prebuilt=0',
  PREBUILT_DIRECTORY_URL: '/api/watchlists/prebuilt?include_items=0',
  usePrebuiltMembership: () => ({}),
}))
// The shared price stream: one store; the hook re-renders ITS consumer on a publish, nothing else.
const stream = vi.hoisted(() => {
  const subs = new Set()
  let snap = { prices: {}, staleSymbols: new Set() }
  return {
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) },
    get: () => snap,
    tick(prices) { snap = { prices: { ...snap.prices, ...prices }, staleSymbols: snap.staleSymbols }; for (const fn of [...subs]) fn() },
    reset() { subs.clear(); snap = { prices: {}, staleSymbols: new Set() } },
  }
})
vi.mock('../../../hooks/useRealtimePrices', () => ({
  default: () => {
    const s = useSyncExternalStore(stream.subscribe, stream.get)
    return { prices: s.prices, staleSymbols: s.staleSymbols, isLoading: false, isStreaming: true }
  },
}))
// Counters: `liveStatus` runs once per render of the WIDGET; `tokenize` once per render of a HEADLINE (keyed by its text).
const count = vi.hoisted(() => ({ widget: 0, rows: new Map() }))
vi.mock('./tradeExchangeNewsModel', async (orig) => {
  const real = await orig()
  return {
    ...real,
    liveStatus: (...a) => { count.widget++; return real.liveStatus(...a) },
    tokenize: (content, ...rest) => { count.rows.set(content, (count.rows.get(content) || 0) + 1); return real.tokenize(content, ...rest) },
  }
})

import TradeExchangeNewsWidget from './TradeExchangeNewsWidget'
import { __resetFirstSliceForTests } from './tradeExchangeNewsFirstSlice'
import { installFakeListEdges } from '../../../testing/tradeExchangeNews/fakeListEdges'

globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

const NOW = Date.now()
const H = (seq, content, tickers = []) => ({ type: 'headline', epoch: 'e', seq, id: `id${seq}`, source: 'TXNews1', content,
  tickers, category: 'News', received_at_ms: NOW - (100 - seq) * 1000, repeat_count: 0, via: 'push', delayed: false })
// 40 headlines, alternating NVDA / AMD
const ITEMS = Array.from({ length: 40 }, (_, i) => H(i + 1, `SYNTHETIC: row ${i + 1} about ${i % 2 ? 'NVDA' : 'AMD'}`, [i % 2 ? 'NVDA' : 'AMD']))
const rowsOf = (c) => [...c.querySelectorAll('[data-seq]')]
const listOf = (c) => c.querySelector('[aria-label^="Headlines,"]')
const settle = async () => { await act(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 5)) }) }

const LAYOUT = { n: 0 }
beforeEach(() => {
  feed.reset()
  stream.reset()
  __resetFirstSliceForTests()
  count.widget = 0
  count.rows.clear()
  LAYOUT.n = 0
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function () {
    LAYOUT.n++
    return this.querySelectorAll ? this.querySelectorAll('[data-seq]').length * 30 : 16
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => 300)
  // jsdom lays nothing out: a row's box sits 30 px per row down its list, less the list's scroll
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
    LAYOUT.n++
    const list = this.closest?.('[aria-label^="Headlines,"]')
    const top = this.dataset?.seq && list ? [...list.querySelectorAll('[data-seq]')].indexOf(this) * 30 - (list.scrollTop || 0) : 0
    return { top, bottom: top + 30, left: 0, right: 100, width: 100, height: 30, x: 0, y: top }
  })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

// the board keep-alive's hide: <Activity mode="hidden"> (its effects unmount; its state and refs stay)
let setShown = null
function Board({ opts }) {
  const [shown, set] = useState(true)
  setShown = set
  return (
    <Activity mode={shown ? 'visible' : 'hidden'}>
      <TradeExchangeNewsWidget color="A" opts={opts} onOptsChange={vi.fn()} />
    </Activity>
  )
}
async function mount(opts = {}) {
  stream.tick({ NVDA: { price: 100, change_pct: 1 }, AMD: { price: 50, change_pct: 1 } })
  const utils = render(<Board opts={opts} />)
  act(() => feed.set({ status: 'live', items: ITEMS, lastSeq: 40, lastHeadlineAt: NOW }))
  await settle()
  expect(rowsOf(utils.container).length, 'CONTROL: the day is on screen').toBe(40)
  return utils
}
const reset = () => { count.widget = 0; count.rows.clear(); LAYOUT.n = 0 }

describe('the news tape at rest: quote ticks', () => {
  it('Q1 (red first) ticks that move no tone render no part of the widget', async () => {
    await mount()
    reset()
    for (let i = 0; i < 10; i++) {
      act(() => stream.tick({ NVDA: { price: 100 + i, change_pct: 1 + i / 10, updated_at: NOW + i }, AMD: { price: 50 + i, change_pct: 2 } }))
    }
    expect(count.widget, 'widget renders for 10 ticks').toBe(0)
    expect(count.rows.size, 'rows rendered for 10 ticks that moved no tone').toBe(0)
  })

  it('Q2 (red first) a tick that flips a tone renders only the headlines naming that symbol, never the widget', async () => {
    const { container } = await mount()
    reset()
    act(() => stream.tick({ AMD: { price: 49, change_pct: -2 } }))
    const amdRows = rowsOf(container).filter((r) => Number(r.dataset.seq) % 2 === 1).length
    expect(amdRows, 'CONTROL: AMD rows on screen').toBe(20)
    expect(count.widget).toBe(0)
    expect(count.rows.size).toBe(amdRows)
    expect([...count.rows.keys()].every((c) => c.endsWith('AMD'))).toBe(true)
  })

  it('Q3 CONTROL: the tone changes on screen and the hover title names the newest price', async () => {
    const { container } = await mount()
    const amd = within(rowsOf(container).find((r) => r.dataset.seq === '1')).getByRole('button', { name: 'AMD' })
    expect(amd.className).toMatch(/symUp/)
    act(() => stream.tick({ AMD: { price: 51.5, change_pct: 3.25 } }))
    fireEvent.pointerEnter(amd)
    expect(amd.title).toMatch(/\$51\.50 · \+3\.25% vs prior close/)
    act(() => stream.tick({ AMD: { price: 48, change_pct: -0.5 } }))
    expect(amd.className).toMatch(/symDown/)
    fireEvent.focus(amd)
    expect(amd.title).toMatch(/\$48\.00 · -0\.50% vs prior close/)
  })
})

describe('the news tape at rest: arrivals', () => {
  it('L1 (red first) at the live edge, followed, an arriving headline reads no layout', async () => {
    const { container } = await mount()
    reset()
    act(() => feed.set({ items: [...ITEMS, H(41, 'SYNTHETIC: arrives at the top', ['NVDA'])], lastSeq: 41 }))
    expect(rowsOf(container)[0].dataset.seq, 'CONTROL: it landed on top').toBe('41')
    expect(LAYOUT.n, 'layout reads for one arrival at the followed live edge').toBe(0)
    expect(screen.queryByRole('button', { name: /Jump to live/ })).toBeNull()
  })

  it('L2 CONTROL: scrolled away (the browser says the top edge left), an arrival reads the list, holds the place and counts it; back at the top clears it', async () => {
    const world = installFakeListEdges()
    const { container } = await mount()
    const list = listOf(container)
    let top = 600
    Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => top, set: (v) => { top = v } })
    world.move({ top: { at: false, near: true } })                  // the reader is no longer at the top
    await settle()
    reset()
    act(() => feed.set({ items: [...ITEMS, H(41, 'SYNTHETIC: arrives while reading', ['NVDA'])], lastSeq: 41 }))
    expect(LAYOUT.n).toBeGreaterThan(0)
    expect(top, 'the place held by the new row height').toBe(630)
    expect(screen.getByRole('button', { name: /Jump to live · 1 new/ })).toBeInTheDocument()
    world.move({ top: { at: true } })                               // back at the top
    await settle()
    expect(screen.queryByRole('button', { name: /Jump to live/ })).toBeNull()
  })
})

describe('the news tape at rest: a scroll nobody made', () => {
  it('S1 (red first) a scroll event the reader did not make reads no layout and renders nothing', async () => {
    installFakeListEdges()
    const { container } = await mount()
    const list = listOf(container)
    const reads = { n: 0 }
    Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => { reads.n++; return 0 }, set: () => {} })
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => { reads.n++; return 300 } })
    await settle()
    reset()
    for (let i = 0; i < 5; i++) fireEvent.scroll(list)                // what a press's relayout fires on the list
    // counted as the events return (fireEvent flushes what they caused): a late timer of the mount is not theirs
    const renders = count.widget
    await settle()
    expect(reads.n + LAYOUT.n, 'layout reads for 5 scroll events nobody made').toBe(0)
    expect(renders, 'widget renders for 5 scroll events nobody made').toBe(0)
  })
})

describe('the news tape at rest: a board hidden and shown', () => {
  const arrive = (seq, text) => act(() => feed.set({ items: [...ITEMS, H(seq, text, ['NVDA'])], lastSeq: seq }))

  it('Z1 an edge with no box moves nothing: the reader stays at the top and the next arrival is followed', async () => {
    const world = installFakeListEdges()
    const { container } = await mount()
    world.move({ shown: false })                                     // its board hidden by CSS: no box, nothing intersects
    await settle()
    reset()
    arrive(41, 'SYNTHETIC: arrives while hidden')
    expect(rowsOf(container)[0].dataset.seq, 'CONTROL: it landed on top').toBe('41')
    expect(screen.queryByRole('button', { name: /Jump to live/ }), 'an arrival held as if the reader had scrolled away').toBeNull()
    expect(LAYOUT.n).toBe(0)
  })

  it('A1 shown again, the reader keeps their place, and where they are is asked afresh', async () => {
    const world = installFakeListEdges()
    const { container } = await mount()
    const list = listOf(container)
    let top = 600
    Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => top, set: (v) => { top = v } })
    world.move({ top: { at: false, near: true } })                  // the reader scrolled 600 px down
    await settle()
    act(() => setShown(false))
    await settle()
    act(() => setShown(true))
    await settle()
    expect(top, 'the reader sent back to the top by a reveal').toBe(600)
    const asked = world.observed
    expect(asked, 'CONTROL: the edges were observed').toBeGreaterThan(0)
    // asked afresh: hidden again, the reader is (say) back at the top when shown; the answer is taken on the show
    act(() => setShown(false))
    await settle()
    world.top = { at: true, near: true }
    act(() => setShown(true))
    await settle()
    expect(world.observed, 'the edges observed again on the show').toBeGreaterThan(asked)
    reset()
    arrive(41, 'SYNTHETIC: arrives after the show')
    expect(screen.queryByRole('button', { name: /Jump to live/ }), 'at the top again, yet an arrival was held').toBeNull()
  })
})

describe('the news tape: a headline paints with its tone', () => {
  it('T1 committed with its quote already pooled, a headline has its tone in that commit', async () => {
    installFakeListEdges()
    stream.tick({ NVDA: { price: 100, change_pct: 1 }, AMD: { price: 50, change_pct: 1 } })   // pooled before the mount
    const seen = []
    // after the widget in the tree, subscribed to the same feed: its layout effect runs in every commit the feed
    // causes, after the widget's own, before React flushes anything else (no act() between)
    function Probe() {
      useSyncExternalStore((fn) => { feed.listeners.add(fn); return () => feed.listeners.delete(fn) }, feed.get)
      useLayoutEffect(() => {
        const row = document.querySelector('[data-seq="1"]')
        const amd = row && [...row.querySelectorAll('button')].find((b) => b.textContent === 'AMD')
        if (amd) seen.push(amd.className)
      })
      return null
    }
    feed.set({ status: 'live', items: ITEMS, lastSeq: 40, lastHeadlineAt: NOW })   // the day already pooled
    render(<><TradeExchangeNewsWidget color="A" opts={{}} onOptsChange={vi.fn()} /><Probe /></>)
    await settle()
    expect(seen.length, 'CONTROL: the headline was seen in a commit').toBeGreaterThan(0)
    expect(seen[0], 'the first commit with the headline painted it with no tone').toMatch(/symUp/)
  })
})
