// THE NEWS TAPE READS LAYOUT FOR ITS END CHECK ONLY WHEN THE LIST CAN HAVE MOVED (2026-12-02, speed rig 46922771273 at
// 4x CPU: 76 ms per timeframe press in the tape's scrollTop / scrollHeight read, with nothing scrolled and no headline).
// The check ("is the reader near an end? load the next step") was rebuilt on every render, because the day hook returns a
// new object every render, so its effect ran after EVERY render of the widget: a forced layout of the board each time.
//   E1 (red first) a render that changes nothing (a host re-render) reads no scroll geometry
//   E2 CONTROL: the mount reads it, and so does a scroll
//   E3 near the end a scroll still loads the next step
//   (E1-E3 run with no IntersectionObserver at all: the measured fallback. E4-E5 give the tape the browser's
//   IntersectionObserver, which is the path every member's browser takes since 2026-12-02.)
//   E4 (red first) the end edge in reach (the browser says so) loads the next step, and nothing reads geometry
//   E5 while the end stays in reach, step after step loads to the archive's start (the edge is asked afresh after
//      each step: an edge still in reach crosses nothing, so the browser would otherwise stay silent)
//   E6 (review of #3766) an edge with no box (a list squeezed to no width) loads nothing; asked afresh with a box
//      (the next arrival re-observes the edges), it loads
//   E7 (review of #3766) a board hidden and shown again (<Activity>) asks afresh: the end in reach on the show loads
// The pool, the day server and the library are faked; synthetic only (the linked test's harness).
import { Activity, useState } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const feed = vi.hoisted(() => {
  const listeners = new Set()
  let state = { status: 'idle', items: [], epoch: 'e', lastSeq: 0, firstSeq: 0, coverage: null, provisional: true }
  return {
    archive: null, dayCalls: [], fail: false, listeners,
    get: () => state,
    set(next) { state = { ...state, ...next }; for (const fn of [...listeners]) fn(state) },
    reset() { this.archive = null; this.dayCalls = []; this.fail = false; listeners.clear(); state = { status: 'idle', items: [], epoch: 'e', lastSeq: 0, firstSeq: 0, coverage: null, provisional: true } },
  }
})
vi.mock('../../../lib/tradeExchangeNewsStreamManager', async () => {
  const { fakeNewsDay, fakeNewsDays } = await import('../../../testing/tradeExchangeNews/fakeNewsDay')
  return {
    subscribe: (fn) => { feed.listeners.add(fn); return () => feed.listeners.delete(fn) },
    getSnapshot: () => feed.get(),
    retry: vi.fn(),
    fetchDay: async (body) => {
      feed.dayCalls.push(body)
      if (feed.fail) throw new Error('archive down')
      return fakeNewsDay(feed.archive || feed.get().items, body, {})
    },
    fetchDays: async () => fakeNewsDays(feed.archive || feed.get().items, {}),
    claimAnnouncement: () => true,
  }
})
const ws = vi.hoisted(() => ({ groupSyms: { A: 'NVDA' } }))
const setGroupSym = vi.fn()
vi.mock('../WorkspaceContext', () => ({
  useLinkedSym: (c) => (ws.groupSyms)?.[c] ?? null,
  useWorkspace: () => ({ groupSyms: ws.groupSyms, setGroupSym, applyThemeToAllWidgets: vi.fn() }),
}))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: vi.fn() }), parsePref: (_v, d) => d }))
vi.mock('../../../utils/alertSound', async (orig) => ({ ...(await orig()), playAlertSound: vi.fn(), previewSound: vi.fn() }))
vi.mock('swr', () => ({ default: () => ({ data: undefined, mutate: vi.fn() }) }))
vi.mock('../../watchlist/prebuiltDirectory', () => ({
  PICKER_MY_LISTS_URL: '/api/watchlists?include_items=0&include_prebuilt=0',
  PREBUILT_DIRECTORY_URL: '/api/watchlists/prebuilt?include_items=0',
  usePrebuiltMembership: () => ({}),
}))
vi.mock('../../../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: {}, staleSymbols: new Set(), isLoading: false, isStreaming: true }),
}))

import TradeExchangeNewsWidget from './TradeExchangeNewsWidget'
import { _resetLibraryForTests } from '../../../lib/tradeExchangeNewsLibrary'
import { fakeLibraryServer } from '../../../testing/tradeExchangeNews/fakeLibraryServer'
import { installFakeListEdges } from '../../../testing/tradeExchangeNews/fakeListEdges'

globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

// Late October 2026 is EDT (UTC-4): an ET wall time as an instant.
const ET = (d, h, m = 0) => Date.UTC(2026, 9, d, h + 4, m)
const H = (seq, content, tickers, received, extra = {}) => ({ type: 'headline', epoch: 'e', seq, id: `id${seq}`,
  source: 'TX-News', content, tickers, category: 'News', received_at_ms: received, repeat_count: 0, via: 'push',
  delayed: false, ...extra })
// Three archived days (Oct 24, 25, 26) with NVDA on 90 of their rows -- more than a page (60).
const PAST = []
for (const [d, base] of [[24, 100], [25, 300], [26, 500]]) {
  for (let i = 0; i < 40; i++) {
    const nv = i % 4 !== 3
    PAST.push(H(base + i, `SYNTHETIC: oct ${d} ${nv ? 'NVDA' : 'AMD'} update ${i}`, [nv ? 'NVDA' : 'AMD'], ET(d, 9, i),
      { category: i % 5 === 0 ? 'Earnings' : 'News' }))
  }
}
const NOW = Date.now()
const TODAY = [H(1, 'SYNTHETIC: AMD guidance raised', ['AMD'], NOW - 50_000),
  H(2, 'SYNTHETIC: NVDA rallies today', ['NVDA'], NOW - 40_000)]
const NVDA_ALL = [...TODAY, ...PAST].filter((it) => it.tickers.includes('NVDA'))
  .sort((a, b) => b.received_at_ms - a.received_at_ms || b.seq - a.seq)          // newest first


let rerenderHost = null
let setShown = null
// (the board keep-alive hides a board with <Activity mode="hidden">: its effects unmount, its state stays)
function Host({ initial = {} }) {
  const [opts, setOpts] = useState(initial)
  const [, bump] = useState(0)
  const [shown, set] = useState(true)
  rerenderHost = () => bump((n) => n + 1)
  setShown = set
  return (
    <Activity mode={shown ? 'visible' : 'hidden'}>
      <TradeExchangeNewsWidget color="A" opts={opts} onOptsChange={(o) => setOpts(o)} />
    </Activity>
  )
}
const READS = { n: 0 }
const list = (c) => c.querySelector('[aria-label^="Headlines,"]')
const settle = async () => { await act(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 5)) }) }

beforeEach(() => {
  feed.reset()
  ws.groupSyms = { A: 'NVDA' }
  READS.n = 0
  vi.stubGlobal('IntersectionObserver', undefined)                  // E1-E3: the measured fallback (E4-E5 install one)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function () {
    READS.n++
    return this.querySelectorAll ? this.querySelectorAll('[data-seq]').length * 30 : 16
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function () { return 300 })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); rerenderHost = null })

async function mountLinked(archive = PAST) {
  feed.archive = [...archive, ...TODAY]
  const utils = render(<Host initial={{ linked: true }} />)
  act(() => feed.set({ status: 'live', items: TODAY, lastSeq: 2, replayUntil: 2, lastHeadlineAt: NOW }))
  await waitFor(() => expect(utils.container.querySelectorAll('[data-seq]').length).toBeGreaterThan(20))
  await settle()
  return utils
}

describe('the news tape end check', () => {
  it('E1 (red first) a host re-render that changes nothing reads no scroll geometry', async () => {
    const { container } = await mountLinked()
    expect(READS.n, 'CONTROL: the mount measured the list').toBeGreaterThan(0)
    const rows = container.querySelectorAll('[data-seq]').length
    const calls = feed.dayCalls.length
    READS.n = 0
    for (let i = 0; i < 5; i++) act(() => rerenderHost())
    await settle()
    expect(container.querySelectorAll('[data-seq]').length, 'CONTROL: nothing loaded meanwhile').toBe(rows)
    expect(feed.dayCalls.length).toBe(calls)
    expect(READS.n, 'scrollHeight read on a render that changed nothing').toBe(0)
  }, 20000)

  it('E2 CONTROL: without IntersectionObserver a scroll still checks the ends', async () => {
    const { container } = await mountLinked()
    READS.n = 0
    fireEvent.scroll(list(container))
    expect(READS.n).toBeGreaterThan(0)
  }, 20000)

  it('E3 near the end a scroll still loads the next step', async () => {
    const { container } = await mountLinked()
    const el = list(container)
    const before = container.querySelectorAll('[data-seq]').length
    const calls = feed.dayCalls.length
    // the reader at the bottom: scrollTop + clientHeight reaches scrollHeight
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => 1e7, set: () => {} })
    fireEvent.scroll(el)
    await waitFor(() => expect(feed.dayCalls.length).toBeGreaterThan(calls))
    await waitFor(() => expect(container.querySelectorAll('[data-seq]').length).toBeGreaterThan(before))
  }, 20000)

  it('E4 (red first) the end edge in reach loads the next step, and nothing reads geometry', async () => {
    const world = installFakeListEdges()
    const { container } = await mountLinked()
    const before = container.querySelectorAll('[data-seq]').length
    const calls = feed.dayCalls.length
    READS.n = 0
    world.move({ end: { near: true } })                             // the reader scrolled to within reach of the end
    await waitFor(() => expect(feed.dayCalls.length).toBeGreaterThan(calls))
    await waitFor(() => expect(container.querySelectorAll('[data-seq]').length).toBeGreaterThan(before))
    expect(READS.n, 'scrollHeight reads while the browser watched the edges').toBe(0)
  }, 20000)

  it('E5 while the end stays in reach, step after step loads to the start of the archive', async () => {
    // ten archived days, 30 NVDA rows each: the first page and SEVERAL further steps, so the list must ask again
    const LONG = []
    for (let d = 14; d < 24; d++) {
      for (let i = 0; i < 40; i++) {
        const nv = i % 4 !== 3
        LONG.push(H(d * 1000 + i, `SYNTHETIC: oct ${d} ${nv ? 'NVDA' : 'AMD'} item ${i}`, [nv ? 'NVDA' : 'AMD'], ET(d, 9, i)))
      }
    }
    const want = [...TODAY, ...LONG].filter((it) => it.tickers.includes('NVDA'))
      .sort((a, b) => b.received_at_ms - a.received_at_ms || b.seq - a.seq).map((it) => it.seq)
    const world = installFakeListEdges()
    const { container } = await mountLinked(LONG)
    const calls = feed.dayCalls.length
    world.move({ end: { near: true } })                             // what is loaded never fills the list
    await waitFor(() => expect([...container.querySelectorAll('[data-seq]')].map((r) => Number(r.dataset.seq)))
      .toEqual(want), { timeout: 15000 })
    expect(feed.dayCalls.length - calls, 'CONTROL: it took several steps').toBeGreaterThan(2)
    expect(await within(container).findByText(/^Start of the UCT News archive/)).toBeTruthy()
  }, 30000)

  it('E6 an edge with no box loads nothing; given a box, it loads', async () => {
    const world = installFakeListEdges()
    const { container } = await mountLinked()
    const before = container.querySelectorAll('[data-seq]').length
    const calls = feed.dayCalls.length
    world.move({ width: 0, end: { near: true } })                   // a list squeezed to no width: its edges still "touch"
    await settle()
    expect(feed.dayCalls.length, 'a step asked for by an edge with no box').toBe(calls)
    world.move({ width: 100 })                                      // widened: no answer changed, so no notice
    await settle()
    expect(feed.dayCalls.length, 'CONTROL: a box alone notifies nobody').toBe(calls)
    // a headline arrives: the list's length moved, its edges are observed afresh, and the answer now has a box
    act(() => feed.set({ items: [...TODAY, H(3, 'SYNTHETIC: NVDA arrives', ['NVDA'], NOW - 1000)], lastSeq: 3 }))
    await waitFor(() => expect(feed.dayCalls.length).toBeGreaterThan(calls))
    await waitFor(() => expect(container.querySelectorAll('[data-seq]').length).toBeGreaterThan(before))
  }, 20000)

  it('E7 hidden and shown again, the board asks afresh: the end in reach on the show loads the next step', async () => {
    const world = installFakeListEdges()
    const { container } = await mountLinked()
    const before = container.querySelectorAll('[data-seq]').length
    const calls = feed.dayCalls.length
    act(() => setShown(false))
    await settle()
    world.end = { near: true }                                      // while hidden the list changed; nobody observed it
    await settle()
    expect(feed.dayCalls.length, 'CONTROL: nothing loads while hidden').toBe(calls)
    act(() => setShown(true))
    await waitFor(() => expect(feed.dayCalls.length).toBeGreaterThan(calls))
    await waitFor(() => expect(container.querySelectorAll('[data-seq]').length).toBeGreaterThan(before))
  }, 20000)
})
