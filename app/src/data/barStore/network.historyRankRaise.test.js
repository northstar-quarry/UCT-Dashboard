// ⛔⛔ (2026-12-02, cloud speed rig 46749004232, the same on the worker-off and worker-on builds; 46754062783 on master)
// A TIMEFRAME PRESS NEVER WAITS OUT ITS 4 s BOUND ON A HISTORY REQUEST THAT WAS ASKED AT A WORSE RANK.
// Measured: W -> 1M on FHB (125 monthly rows: every month since its 2016 listing) kept the weekly chart on screen for
// 4,141 / 4,067 ms, `T:FHB_M:rows125+short+answered:4002`. The monthly key was already answered; what the press waited for
// was "nothing more is coming" (network.deepPending), which only the deep history's answer gives.
//
// The cause, reproduced here over the real network module:
//   1. the double buffer's hidden layer (or a kept board) holds the key first. Its rows are short of the view, so its
//      chart asks the deep history itself, at the `background` rank (useBarSnapshotBars, follow-up of #3381);
//   2. the `background` rank waits: up to LIST_DEEP_YIELD_MAX_MS for a shown chart's first answer, then in the bars lane,
//      which holds EVERY background request while the bars pack is ingesting or the server sheds
//      (utils/prefetchBars `_holdBackgroundWarm`): a fresh profile, or the minutes after a deploy;
//   3. the press shows the key. The shown chart asks at `visible`, finds that request and JOINS it as it stood; the key's
//      history job takes the same request. Nothing raised it, so the join could only settle when the background lane
//      opened. A long history is released by the cover page (EDGE_FALLBACK_MS); a young listing can never cover the view,
//      so it ran to the bound every time.
// The rule (the tail's own, `_tail`): a request is raised to the best rank waiting on it.
//   R1 (red first) the hidden layer's ask is waiting in the lane; the press's ask raises it: the join settles at once
//   R2 (red first) the hidden layer's ask is still yielding to a shown chart's first answer: the press's ask ends the yield
//   R3 (red first) the history JOB already took the hidden layer's request: the press's ask raises the job's request
//   R4 (red first) the job runs on its own lane request (no prime) at a held rank: the press's ask raises it, and does not
//      send a second request whose answer nobody takes
//   R5 a display asks while the hidden layer's request waits and its own tail is still out: raised at the ask, so the
//      job that later takes that request finds it already on its way
//   G1 / G3 / G4 / G5 (red first; review of #3665): a grid joiner never ends a yield; a failed taken request is asked
//      again at the raised rank; a hand-off outlives the hidden layer's job; a prime every caller gave up is no prime
//   C1 CONTROL: no press: the hidden layer's ask stays at the background rank (it never competes with the charts on screen)
//   C2 CONTROL: a caller at the SAME or a worse rank raises nothing
//   R6 (red first) the yield's own caller gives up after a display joined: the display keeps the request
//   C3 CONTROL: the yield's own caller giving up still drops the request when nobody joined
// The lane is a fake with the real lane's contract: a `background` / `grid` request waits until it is promoted to a rank
// that is not held; `promote(url, priority)` moves a waiting request (utils/prefetchBars promoteLaneRequest).
// All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, LIST_DEEP_YIELD_MAX_MS } from './network'
import { keyOf } from './types'
import { fullBarsFor } from '../../utils/barsBackfill'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.setItem('uct.barsHistory.bucket', '5') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.removeItem('uct.barsHistory.bucket') })

/** first-of-month ISO dates, oldest first, ending at `last` (inclusive) */
function months(n, last) {
  const out = []
  const d = new Date(`${last}T00:00:00Z`)
  while (out.length < n) { out.push(d.toISOString().slice(0, 10)); d.setUTCMonth(d.getUTCMonth() - 1) }
  return out.reverse()
}
const bar = (t, c = 100) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10 })
const HELD = new Set(['background', 'grid'])   // the ranks the lane holds (the pack is ingesting)

/** `listing`: the months the symbol has traded (every row it has). `tailGate`: holds the key's tail answers. */
function world({ listing = 125, tailGate = null, held = HELD, promoteReleases = true, failFirstHistory = false } = {}) {
  const calls = []
  let failed = false
  const waiting = new Map()   // url -> the lane's waiting requests of it
  const answer = (url) => {
    if (url.startsWith('/api/bars-history/')) {
      return { ticker: 'YNG', tf: 'M', sealed: true, last_sealed: '2026-10-01', bars: months(listing - 1, '2026-10-01').map((t) => bar(t)) }
    }
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    return { ticker: 'YNG', tf: 'M', bars: months(Math.min(n, listing), '2026-11-01').map((t) => bar(t)) }
  }
  const request = vi.fn(async (url, { priority, signal } = {}) => {
    calls.push({ url, priority })
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    if (url.startsWith('/api/bars/') && tailGate) await tailGate
    if (held.has(priority)) {
      await new Promise((resolve, reject) => {
        const list = waiting.get(url) || []
        list.push(resolve)
        waiting.set(url, list)
        signal?.addEventListener?.('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      })
    }
    if (failFirstHistory && !failed && url.startsWith('/api/bars-history/')) { failed = true; throw Object.assign(new Error('500'), { status: 500 }) }
    return answer(url)
  })
  const promote = vi.fn((url, priority) => {
    if (held.has(priority) || !promoteReleases) return 0
    const list = waiting.get(url) || []
    waiting.delete(url)
    for (const go of list) go()
    return list.length
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, promote, isHidden: () => false, onVisible: () => () => {} })
  const key = keyOf({ sym: 'YNG', tf: 'M' })
  const hist = () => calls.filter((c) => c.url.startsWith('/api/bars-history/'))
  return { calls, registry, net, key, promote, waiting, hist }
}
const tick = (ms = 20) => vi.advanceTimersByTimeAsync(ms)
/** what a chart short of its view asks (useBarSnapshotBars `_askDeepKey`): the deep prime beside a full-depth tail */
function chartAsks(w, { hidden }) {
  const priority = hidden ? 'background' : 'visible'
  w.net.deepPrime(w.key, { priority, want: !hidden })
  w.net.fetchOnce(w.key, { priority, depth: fullBarsFor('M') || 0, cover: 600 })
}

describe('a history request is raised to the best rank waiting on it', () => {
  it('R1 a hidden layer asked first and its request waits in the lane: the history job of the press takes it RAISED', async () => {
    const w = world()
    // the hidden layer's ask, before anything subscribes the key: the prime waits in the lane at `background`
    w.net.deepPrime(w.key, { priority: 'background', want: false })
    await tick()
    expect(w.hist().map((c) => c.priority)).toEqual(['background'])
    expect(w.waiting.size, 'the fake lane is not holding the background request').toBe(1)
    // the press: the shown chart subscribes and reads its tail (it has not asked the history itself yet); the tail
    // lands and the key's history job takes the waiting request
    w.net.start(w.key, { depth: 600, priority: 'visible' })
    w.net.fetchOnce(w.key, { priority: 'visible', depth: fullBarsFor('M') || 0, cover: 600 })
    await tick()
    expect(w.promote, 'the job took a background request and left it at that rank').toHaveBeenCalledWith(w.hist()[0].url, 'urgent')
    expect(w.net.deepPending(w.key), 'the press still waits for "nothing more is coming"').toBe(false)
    expect(w.net.historyComplete(w.key)).toBe(true)
    expect(w.hist().length, 'the history was asked twice').toBe(1)
  })

  it('R2 the hidden layer\'s ask is still yielding to a shown chart\'s first answer: the press ends the yield', async () => {
    let openTail = null
    const w = world({ tailGate: new Promise((resolve) => { openTail = resolve }) })
    // ANOTHER shown chart's first answer is out (what a list's deep read yields to)
    const other = keyOf({ sym: 'OTHR', tf: 'D' })
    w.net.start(other, { depth: 600, priority: 'visible' })
    await tick()
    // the young listing's rows are held (a kept entry), and a hidden layer asks its deep history: it yields
    w.registry.dispatch(w.key, { key: w.key, gen: w.registry.getSnapshot(w.key).gen, type: 'rest-full', payload: { ticker: 'YNG', tf: 'M', bars: months(125, '2026-11-01').map((t) => bar(t)) } })
    w.net.deepPrime(w.key, { priority: 'background', want: false })
    await tick()
    expect(w.hist().length, 'a background deep read did not yield to a shown chart\'s first answer').toBe(0)
    // the press's ask, at `visible`
    w.net.deepPrime(w.key, { priority: 'visible', want: true })
    await tick()
    expect(w.hist().map((c) => c.priority), 'the visible ask waited out the background yield').toEqual(['visible'])
    expect(LIST_DEEP_YIELD_MAX_MS).toBeGreaterThan(100)
    openTail()
  })

  it('R3 the history job already took the hidden layer\'s request: the press raises what the job waits on', async () => {
    const w = world()
    // the hidden layer holds the key and asks (its tail lands at the key's own rank; the job takes the background prime)
    const stopHidden = w.net.start(w.key, { depth: 600, priority: 'visible', hidden: true })
    await tick()
    chartAsks(w, { hidden: true })
    await tick()
    expect(w.hist().map((c) => c.priority)).toEqual(['background'])
    expect(w.net.deepPending(w.key), 'the background request was not held by the fake lane').toBe(true)
    expect(w.promote).not.toHaveBeenCalled()
    // the press: the shown chart
    w.net.start(w.key, { depth: 600, priority: 'visible' })
    chartAsks(w, { hidden: false })
    await tick()
    expect(w.promote).toHaveBeenCalledWith(w.hist()[0].url, 'visible')
    expect(w.net.deepPending(w.key), 'the press waits on a request only the background lane can release').toBe(false)
    expect(w.hist().length, 'a second history request was sent beside the job\'s').toBe(1)
    stopHidden()
  })

  it('R4 the job runs on its own lane request at a held rank: the press raises it, and asks nothing twice', async () => {
    const w = world()
    // nothing shows the key: a one-shot ask of a view's cover queues the history job at the `background` rank
    w.net.fetchOnce(w.key, { priority: 'visible', depth: fullBarsFor('M') || 0, cover: 600 })
    await tick()
    expect(w.hist().map((c) => c.priority)).toEqual(['background'])
    expect(w.net.deepPending(w.key)).toBe(true)
    w.net.start(w.key, { depth: 600, priority: 'visible' })
    w.net.deepPrime(w.key, { priority: 'visible', want: true })
    await tick()
    expect(w.promote).toHaveBeenCalledWith(w.hist()[0].url, 'visible')
    expect(w.hist().length, 'a second request, whose answer nobody takes').toBe(1)
    expect(w.net.deepPending(w.key)).toBe(false)
  })

  it('R5 a display asks while its own tail is still out: the request is raised at the ask, and the job takes it raised', async () => {
    let openTail = null
    const w = world({ tailGate: new Promise((resolve) => { openTail = resolve }) })
    w.registry.dispatch(w.key, { key: w.key, gen: w.registry.getSnapshot(w.key).gen, type: 'rest-full', payload: { ticker: 'YNG', tf: 'M', bars: months(125, '2026-11-01').map((t) => bar(t)) } })
    w.net.deepPrime(w.key, { priority: 'background', want: false })          // the hidden layer's
    await tick()
    expect(w.hist().map((c) => c.priority)).toEqual(['background'])
    // a display waits on the join (its want is noted), but its own prime was never made: the URL's request is the held one
    w.net.start(w.key, { depth: 600, priority: 'visible' })
    w.net.deepPrime(w.key, { priority: 'visible', want: true })
    w.net.fetchOnce(w.key, { priority: 'visible', depth: fullBarsFor('M') || 0, cover: 600 })
    openTail()
    await tick()
    expect(w.net.deepPending(w.key)).toBe(false)
    expect(w.hist().length).toBe(1)
  })

  it('G1 (review of #3665) a GRID list joins a yielding background read: it goes on yielding, and leaves at the grid rank', async () => {
    let openTail = null
    const w = world({ tailGate: new Promise((resolve) => { openTail = resolve }), held: new Set() })
    const other = keyOf({ sym: 'OTHR', tf: 'D' })
    w.net.start(other, { depth: 600, priority: 'visible' })
    await tick()
    w.registry.dispatch(w.key, { key: w.key, gen: w.registry.getSnapshot(w.key).gen, type: 'rest-full', payload: { ticker: 'YNG', tf: 'M', bars: months(125, '2026-11-01').map((t) => bar(t)) } })
    w.net.deepPrime(w.key, { priority: 'background', want: false })
    await tick()
    w.net.deepPrime(w.key, { priority: 'grid', want: false })
    await tick(LIST_DEEP_YIELD_MAX_MS - 200)
    expect(w.hist().length, 'a list\'s deep read ended another list\'s yield to a shown chart').toBe(0)
    await tick(400)
    expect(w.hist().map((c) => c.priority), 'the better list rank was not taken').toEqual(['grid'])
    openTail()
  })

  it('G3 (review of #3665) the request the job took FAILS after a press raised it: asked again at the raised rank', async () => {
    const w = world({ failFirstHistory: true })
    w.net.deepPrime(w.key, { priority: 'background', want: false })                       // the hidden layer's, held in the lane
    w.net.fetchOnce(w.key, { priority: 'visible', depth: fullBarsFor('M') || 0, cover: 600 })
    await tick()
    expect(w.hist().map((c) => c.priority)).toEqual(['background'])
    w.net.start(w.key, { depth: 600, priority: 'visible' })
    w.net.deepPrime(w.key, { priority: 'visible', want: true })                           // raised: the lane lets it go, and it fails
    await tick()
    expect(w.hist().map((c) => c.priority), 'the retry went back to the rank the lane holds').toEqual(['background', 'visible'])
    expect(w.net.deepPending(w.key)).toBe(false)
  })

  it('G4 (review of #3665) the key\'s only subscriber (a hidden layer) leaves while a hand-off waits on its job: the hand-off asks for itself', async () => {
    const w = world({ held: new Set(['background', 'grid', 'urgent']), promoteReleases: false })
    const stopHidden = w.net.start(w.key, { depth: 600, priority: 'visible', hidden: true })
    w.net.fetchOnce(w.key, { priority: 'visible', depth: fullBarsFor('M') || 0, cover: 600 })
    await tick()
    expect(w.hist().map((c) => c.priority), 'SCENE: the hidden layer\'s history job is out on its own request, held').toEqual(['urgent'])
    // the symbol hand-off's ask (prefetch.js): no subscription of its own
    const mine = w.net.deepPrime(w.key, { priority: 'visible', want: true })
    await tick()
    expect(w.hist().length).toBe(1)
    stopHidden()                                                                           // the layer is retargeted: the job is aborted
    await tick()
    expect(w.hist().map((c) => c.priority), 'the hand-off lost the answer it was promised').toEqual(['urgent', 'visible'])
    expect(await mine).toBe(true)
  })

  it('G5 (review of #3665) a list warm gives up during its yield, then a press asks inside the 1.5 s: the press is served', async () => {
    let openTail = null
    const w = world({ tailGate: new Promise((resolve) => { openTail = resolve }) })
    const other = keyOf({ sym: 'OTHR', tf: 'D' })
    w.net.start(other, { depth: 600, priority: 'visible' })
    await tick()
    w.registry.dispatch(w.key, { key: w.key, gen: w.registry.getSnapshot(w.key).gen, type: 'rest-full', payload: { ticker: 'YNG', tf: 'M', bars: months(125, '2026-11-01').map((t) => bar(t)) } })
    const ac = new AbortController()
    w.net.deepPrime(w.key, { priority: 'background', want: false, signal: ac.signal })
    await tick()
    ac.abort()                                                                             // the warm's text is gone: the prime is dead
    await tick()
    const press = w.net.deepPrime(w.key, { priority: 'visible', want: true })
    await tick()
    expect(w.hist().map((c) => c.priority), 'the press joined a prime nobody holds').toEqual(['visible'])
    expect(await press, 'the press was refused at once').toBe(true)
    openTail()
  })

  it('C1 CONTROL: with no press the hidden layer\'s ask stays at the background rank', async () => {
    const w = world()
    const stopHidden = w.net.start(w.key, { depth: 600, priority: 'visible', hidden: true })
    await tick()
    chartAsks(w, { hidden: true })
    await tick(3000)
    expect(w.hist().map((c) => c.priority)).toEqual(['background'])
    expect(w.promote, 'a hidden layer\'s deep read was raised with nobody waiting on it').not.toHaveBeenCalled()
    expect(w.net.deepPending(w.key)).toBe(true)
    stopHidden()
  })

  it('C2 CONTROL: a joiner at the same or a worse rank raises nothing', async () => {
    const w = world()
    w.net.deepPrime(w.key, { priority: 'grid', want: false })
    await tick()
    w.net.deepPrime(w.key, { priority: 'grid', want: false })          // the same rank
    w.net.deepPrime(w.key, { priority: 'background', want: false })    // a worse one
    await tick()
    expect(w.hist().map((c) => c.priority)).toEqual(['grid'])
    expect(w.promote, 'a joiner at no better rank raised the request').not.toHaveBeenCalled()
    expect(w.hist().length).toBe(1)
  })

  it('R6 the yielding caller gives up AFTER a display joined: the request still leaves, at the rank the display asked', async () => {
    let openTail = null
    const w = world({ tailGate: new Promise((resolve) => { openTail = resolve }) })
    const other = keyOf({ sym: 'OTHR', tf: 'D' })
    w.net.start(other, { depth: 600, priority: 'visible' })
    await tick()
    w.registry.dispatch(w.key, { key: w.key, gen: w.registry.getSnapshot(w.key).gen, type: 'rest-full', payload: { ticker: 'YNG', tf: 'M', bars: months(125, '2026-11-01').map((t) => bar(t)) } })
    const ac = new AbortController()
    w.net.deepPrime(w.key, { priority: 'background', want: false, signal: ac.signal })   // (a list warm's own signal)
    await tick()
    const shown = w.net.deepPrime(w.key, { priority: 'visible', want: true })              // the display joins; held for good
    ac.abort()                                                                              // the warm's text is gone
    await tick()
    expect(w.hist().map((c) => c.priority), 'the display lost the request it joined').toEqual(['visible'])
    expect(await shown).toBe(true)
    openTail()
  })

  it('C3 CONTROL: the yielding caller gives up and nobody joined: the request never leaves', async () => {
    let openTail = null
    const w = world({ tailGate: new Promise((resolve) => { openTail = resolve }) })
    const other = keyOf({ sym: 'OTHR', tf: 'D' })
    w.net.start(other, { depth: 600, priority: 'visible' })
    await tick()
    w.registry.dispatch(w.key, { key: w.key, gen: w.registry.getSnapshot(w.key).gen, type: 'rest-full', payload: { ticker: 'YNG', tf: 'M', bars: months(125, '2026-11-01').map((t) => bar(t)) } })
    const ac = new AbortController()
    w.net.deepPrime(w.key, { priority: 'background', want: false, signal: ac.signal })
    await tick()
    ac.abort()
    await tick(LIST_DEEP_YIELD_MAX_MS + 100)
    expect(w.hist().length, 'a deep read whose only caller gave up was still sent').toBe(0)
    openTail()
  })
})
