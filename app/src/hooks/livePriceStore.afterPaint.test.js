// ⚡ (2026-12-23, R2b: the slow device's switches) A NEW TICKER'S FIRST POLL LEAVES AFTER THE PAINT, ONCE (livePriceStore
// `_pollSoon`). It left inside the registering effect, so inside the switch's input task, and once per registering chart (the
// first poll's union was taken before its siblings registered, and `_pollAgain` asked the whole union again).
//   LA1 (red first) a registration makes no request in its own task; the frame after it makes exactly one
//   LA2 (red first) three charts registering in one task are asked in ONE request holding all three, and nothing is asked
//       again once it answers
//   LA3 CONTROL a ticker already registered asks nothing new
//   LA4 a page with no frame coming (afterPaint runs at once) polls at once, and a later new ticker is still asked
//   LA5 the moved poll still delivers the prices (the work still happens)
//   LA6 a reset drops a poll still waiting for its frame
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
const frames = vi.hoisted(() => ({ queue: [], atOnce: false }))
vi.mock('../utils/afterPaint', () => ({
  afterPaint: (fn) => {
    if (frames.atOnce) { fn(); return () => false }
    frames.queue.push(fn)
    return () => { const i = frames.queue.indexOf(fn); if (i < 0) return false; frames.queue.splice(i, 1); return true }
  },
}))
const { registerTickers, getSnapshot, __resetForTest } = await import('./livePriceStore')

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const paint = () => { for (const f of frames.queue.splice(0)) f() }
const urls = () => global.fetch.mock.calls.map((c) => String(c[0]))

describe('livePriceStore: a new ticker is asked after the paint', () => {
  beforeEach(() => {
    __resetForTest()
    frames.queue.length = 0
    frames.atOnce = false
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ AAPL: { price: 1 }, MSFT: { price: 2 }, NVDA: { price: 3 } }) }))
  })
  afterEach(() => { __resetForTest(); vi.restoreAllMocks() })

  it('LA1 (red first) no request in the registering task; one in the frame after it', async () => {
    registerTickers(['AAPL'])
    await flush()
    expect(global.fetch, 'the poll left inside the registering task').not.toHaveBeenCalled()
    paint()
    await flush()
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(urls()[0]).toContain('AAPL')
  })

  it('LA2 (red first) three charts registering in one task: ONE request holding all three, none again after it answers', async () => {
    registerTickers(['AAPL'])
    registerTickers(['MSFT'])
    registerTickers(['NVDA'])
    expect(frames.queue.length, 'one poll waits for the frame, not one per chart').toBe(1)
    paint()
    await flush()
    await flush()
    expect(global.fetch).toHaveBeenCalledTimes(1)
    const u = urls()[0]
    expect(u.includes('AAPL') && u.includes('MSFT') && u.includes('NVDA'), u).toBe(true)
  })

  it('LA3 CONTROL a ticker already registered asks nothing new', async () => {
    registerTickers(['AAPL'])
    paint()
    await flush()
    const n = global.fetch.mock.calls.length
    registerTickers(['AAPL'])
    expect(frames.queue.length).toBe(0)
    paint()
    await flush()
    expect(global.fetch.mock.calls.length).toBe(n)
  })

  it('LA4 no frame coming (a hidden page): polled at once, and a later new ticker is still asked', async () => {
    frames.atOnce = true
    registerTickers(['AAPL'])
    await flush()
    expect(global.fetch).toHaveBeenCalledTimes(1)
    registerTickers(['MSFT'])
    await flush()
    expect(global.fetch, 'a poll that ran at once left the next new ticker unasked').toHaveBeenCalledTimes(2)
    expect(urls()[1]).toContain('MSFT')
  })

  it('LA5 the moved poll still delivers the prices', async () => {
    registerTickers(['AAPL', 'MSFT'])
    paint()
    await flush()
    expect(getSnapshot().AAPL).toEqual({ price: 1 })
    expect(getSnapshot().MSFT).toEqual({ price: 2 })
  })

  it('LA6 a reset drops a poll still waiting for its frame', async () => {
    registerTickers(['AAPL'])
    expect(frames.queue.length).toBe(1)
    __resetForTest()
    expect(frames.queue.length).toBe(0)
    registerTickers(['MSFT'])
    expect(frames.queue.length, 'the next new ticker schedules its own poll').toBe(1)
  })
})
