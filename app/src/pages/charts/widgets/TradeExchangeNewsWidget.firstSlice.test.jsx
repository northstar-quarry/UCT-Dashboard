// UCT News, linked to the chart: a view seen before is shown AT ONCE from memory under its own symbol, marked as being
// refreshed, and replaced by its own read; a refresh that fails leaves it marked; and NOTHING is read for the chart's
// next rows (review of #3726, F1: the day server's history walk is not cheap enough to read ahead). 2026-12-02,
// zero-network item 6. The pool, the day server and the chart's rows are faked; synthetic only.
import { useState } from 'react'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const feed = vi.hoisted(() => {
  const listeners = new Set()
  const fresh = () => ({ status: 'idle', items: [], epoch: 'e', lastSeq: 0, firstSeq: 0, coverage: null, provisional: true })
  let state = fresh()
  return {
    archive: null, dayCalls: [], hold: false, fail: false, waiting: [], listeners,
    get: () => state,
    set(next) { state = { ...state, ...next }; for (const fn of [...listeners]) fn(state) },
    release() { const w = this.waiting; this.waiting = []; this.hold = false; for (const go of w) go() },
    reset() { this.archive = null; this.dayCalls = []; this.hold = false; this.fail = false; this.waiting = []; listeners.clear(); state = fresh() },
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
      if (feed.hold) await new Promise((go) => feed.waiting.push(go))
      if (feed.fail) throw new Error('archive down')
      return fakeNewsDay(feed.archive || feed.get().items, body, {})
    },
    fetchDays: async () => fakeNewsDays(feed.archive || feed.get().items, {}),
    claimAnnouncement: () => true,
  }
})
const ws = vi.hoisted(() => ({ groupSyms: { A: 'NVDA' } }))
vi.mock('../WorkspaceContext', () => ({
  useLinkedSym: (c) => (ws.groupSyms)?.[c] ?? null,
  useWorkspace: () => ({ groupSyms: ws.groupSyms, setGroupSym: vi.fn(), applyThemeToAllWidgets: vi.fn() }),
}))
const rows = vi.hoisted(() => ({ next: {} }))
vi.mock('../../../components/chart/neighborFrames', async (orig) => ({
  ...(await orig()),
  scanNeighborsFor: (sym) => rows.next[String(sym || '').toUpperCase()] || [],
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
import { __resetFirstSliceForTests } from './tradeExchangeNewsFirstSlice'

globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

const NOW = Date.now()
const H = (seq, content, tickers, received) => ({ type: 'headline', epoch: 'e', seq, id: `id${seq}`, source: 'TX-News',
  content, tickers, category: 'News', received_at_ms: received, repeat_count: 0, via: 'push', delayed: false })
// seq 1 and 4 are AMD's, 2 and 3 NVDA's, 5 TSLA's; nothing names META or COIN.
const ARCHIVE = [H(1, 'SYNTHETIC: AMD guidance raised', ['AMD'], NOW - 90_000),
  H(2, 'SYNTHETIC: NVDA rallies today', ['NVDA'], NOW - 80_000),
  H(3, 'SYNTHETIC: NVDA second note', ['NVDA'], NOW - 70_000),
  H(4, 'SYNTHETIC: AMD second note', ['AMD'], NOW - 60_000),
  H(5, 'SYNTHETIC: TSLA deliveries', ['TSLA'], NOW - 50_000)]

function Host({ initial }) {
  const [opts, setOpts] = useState(initial)
  return <TradeExchangeNewsWidget color="A" opts={opts} onOptsChange={setOpts} />
}
function mount(initial = { linked: true }) {
  feed.archive = [...ARCHIVE]
  const utils = render(<Host initial={initial} />)
  act(() => feed.set({ status: 'live', items: [], lastSeq: 5, replayUntil: 5, lastHeadlineAt: NOW }))
  return utils
}
const move = (utils, sym) => { ws.groupSyms = { A: sym }; utils.rerender(<Host initial={{ linked: true }} />) }
const seqs = (c) => [...c.querySelectorAll('[data-seq]')].map((r) => Number(r.dataset.seq))
const list = (c) => c.querySelector('[aria-label^="Headlines,"]')
const asked = (sym) => feed.dayCalls.filter((b) => b.history && b.symbol === sym)
const rest = (ms) => new Promise((r) => setTimeout(r, ms))

beforeEach(() => {
  feed.reset()
  rows.next = {}
  ws.groupSyms = { A: 'NVDA' }
  __resetFirstSliceForTests()
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function () {
    return this.querySelectorAll ? this.querySelectorAll('[data-seq]').length * 30 : 16
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function () { return 300 })
})
afterEach(() => { vi.restoreAllMocks() })

describe('WS1 a view seen before', () => {
  it('is on screen in the same turn as the move, under its own symbol, marked, and its own read replaces it', async () => {
    const utils = mount()
    const { container } = utils
    await waitFor(() => expect(seqs(container)).toEqual([3, 2]))
    expect(list(container).getAttribute('data-from-memory')).toBeNull()      // a first read is not "from memory"
    move(utils, 'AMD')
    await waitFor(() => expect(seqs(container)).toEqual([4, 1]))
    feed.archive.push(H(6, 'SYNTHETIC: NVDA third note', ['NVDA'], NOW - 10_000))   // news since NVDA was last read
    feed.hold = true                                                          // the server has not answered yet
    const before = asked('NVDA').length
    move(utils, 'NVDA')
    expect(seqs(container), 'the seen view was not shown at once').toEqual([3, 2])
    expect(list(container).getAttribute('data-from-memory')).toBe('1')
    expect(list(container).getAttribute('aria-busy')).toBe('true')
    expect(asked('NVDA').length, 'the read did not go out').toBe(before + 1)
    await act(async () => { feed.release() })
    await waitFor(() => expect(seqs(container)).toEqual([6, 3, 2]))
    expect(list(container).getAttribute('data-from-memory')).toBeNull()
  })
  it('a symbol never seen shows none of the last symbol (CONTROL: the rail above shows a seen one at once)', async () => {
    const utils = mount()
    const { container } = utils
    await waitFor(() => expect(seqs(container)).toEqual([3, 2]))
    feed.hold = true
    move(utils, 'TSLA')
    expect(seqs(container), 'the last symbol stayed under the new one').toEqual([])
    expect(list(container)?.getAttribute('data-from-memory') ?? null).toBeNull()
    await act(async () => { feed.release() })
    await waitFor(() => expect(seqs(container)).toEqual([5]))
  })
})

describe('WS2 a refresh that fails; and no read for the rows ahead', () => {
  it('F4 the seen view stays on screen and stays marked when its refresh fails', async () => {
    const utils = mount()
    const { container } = utils
    await waitFor(() => expect(seqs(container)).toEqual([3, 2]))
    move(utils, 'AMD')
    await waitFor(() => expect(seqs(container)).toEqual([4, 1]))
    feed.hold = true
    move(utils, 'NVDA')
    feed.fail = true
    await act(async () => { feed.release() })
    await act(async () => { await rest(20) })
    expect(seqs(container)).toEqual([3, 2])
    expect(list(container).getAttribute('data-from-memory'), 'the mark was dropped').toBe('1')
  })
  it('F1 linked, with rows ahead on the chart list: only the shown symbol is ever asked of the day server', async () => {
    rows.next = { NVDA: ['AMD', 'TSLA', 'META'] }
    const { container } = mount()
    await waitFor(() => expect(seqs(container)).toEqual([3, 2]))
    await act(async () => { await rest(400) })
    expect([...new Set(feed.dayCalls.map((b) => b.symbol))]).toEqual(['NVDA'])
  })
})
