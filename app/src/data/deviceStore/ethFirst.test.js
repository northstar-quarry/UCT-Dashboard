// @vitest-environment node
// THE FIRST EXTENDED-HOURS DOWNLOAD (2026-12-10, ethFirst.js): one random moment per browser, 0 to 10 minutes after a page that
// wants the packs settled; kept across reloads; after the main packs and behind the member; never for one switched on by hand.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { ethFirstWait, noteEthHeld, _resetEthFirst, ETH_FIRST_KEY, ETH_FIRST_SPREAD_MS } from './ethFirst'
import { ETH_PACKS_KEY } from './ethSwitch'
import { createDeviceClient, ETH_QUIET_MS, ETH_QUIET_MAX_MS } from './client'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 11, 14, 30)
let box
beforeEach(() => {
  box = new Map()
  vi.stubGlobal('localStorage', { getItem: (k) => (box.has(k) ? box.get(k) : null), setItem: (k, v) => { box.set(k, String(v)) } })
  _resetEthFirst()
})
afterEach(() => { vi.unstubAllGlobals(); _resetEthFirst() })

describe('the moment', () => {
  it('is drawn once, 0 to 10 minutes ahead, and a reload goes on waiting for the same one', () => {
    const draw = vi.fn(() => 0.9)
    expect(ethFirstWait(T0, draw)).toBe(9 * MIN)
    expect(ethFirstWait(T0 + MIN, draw)).toBe(8 * MIN)
    _resetEthFirst()                                              // a reload
    expect(ethFirstWait(T0 + 4 * MIN, draw)).toBe(5 * MIN)
    _resetEthFirst()                                              // ...and one long after
    expect(ethFirstWait(T0 + 600 * MIN, draw)).toBe(0)
    expect(draw).toHaveBeenCalledTimes(1)
    for (const r of [0, 0.5, 0.999999, 1]) { box.clear(); _resetEthFirst(); const w = ethFirstWait(T0, () => r); expect(w).toBeGreaterThanOrEqual(0); expect(w).toBeLessThanOrEqual(ETH_FIRST_SPREAD_MS) }
    box.clear(); _resetEthFirst()
    expect(new Set(Array.from({ length: 20 }, () => { box.clear(); _resetEthFirst(); return ethFirstWait(T0) })).size, 'CONTROL: browsers draw apart').toBeGreaterThan(10)
  })
  it('nothing to wait for once a pack is held, or where they were switched on by hand', () => {
    ethFirstWait(T0, () => 0.9)
    noteEthHeld()
    _resetEthFirst()
    expect(ethFirstWait(T0)).toBe(null)
    box.clear(); _resetEthFirst()
    box.set(ETH_PACKS_KEY, '1')
    expect(ethFirstWait(T0, () => 0.9)).toBe(null)
    expect(box.has(ETH_FIRST_KEY), 'and no moment is left behind').toBe(false)
  })
  it('a clock set back, or a value that is no time, never makes it longer than ten minutes', () => {
    ethFirstWait(T0, () => 0.9)
    _resetEthFirst()
    expect(ethFirstWait(T0 - 600 * MIN, () => 0.5)).toBe(5 * MIN)
    for (const bad of ['x', '', 'NaN', 'Infinity']) { box.set(ETH_FIRST_KEY, bad); _resetEthFirst(); expect(ethFirstWait(T0, () => 0.5), bad).toBe(5 * MIN) }
  })
  it('storage blocked: one moment for the page', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
    const draw = vi.fn(() => 0.5)
    expect([ethFirstWait(T0, draw), ethFirstWait(T0 + MIN, draw)]).toEqual([5 * MIN, 4 * MIN])
    expect(draw).toHaveBeenCalledTimes(1)
    expect(() => noteEthHeld()).not.toThrow()
  })
})

/** One page load. The clock, the member and what this browser keeps outlive it. */
const member = { t: T0, input: -Infinity, shown: true, wants: true, draws: 0 }
function page({ rnd = 0.9 } = {}) {
  _resetEthFirst()
  const timers = new Map(), posted = []
  let n = 0, told = null
  const w = { postMessage: (m) => posted.push(m), terminate() {}, onmessage: null }
  const c = createDeviceClient({
    makeWorker: () => w, manifestUrl: () => 'https://x.test/m.json', now: () => member.t,
    afterPaint: (fn) => fn(), idle: (fn) => fn(), visible: () => member.shown, onVisibilityChange: () => {}, setIntervalFn: () => 1, clearIntervalFn: () => {},
    setTimer: (fn, ms) => { timers.set(++n, { at: member.t + ms, fn }); return n }, clearTimer: (h) => { timers.delete(h) },
    storage: null, noteFiles: () => {}, killed: () => false, keyNow: () => 'default',
    ethPacks: () => member.wants, onEthPacks: (cb) => { told = cb }, lastInput: () => member.input,
    ethFirst: (t) => ethFirstWait(t, () => { member.draws++; return rnd }),
  })
  c.start()
  const run = (ms, each = null) => { for (const end = member.t + ms; member.t < end;) { member.t += 500; each?.(); for (const [h, x] of [...timers]) if (x.at <= member.t && timers.has(h)) { timers.delete(h); x.fn() } } }
  return { c, w, run, timers, tell: () => told(), asks: () => posted.filter((m) => m.op === 'ingest').map((m) => m.eth === true), last: () => posted.filter((m) => m.op === 'ingest').at(-1) }
}
beforeEach(() => Object.assign(member, { t: T0, input: -Infinity, shown: true, wants: true, draws: 0 }))

describe('what a page asks', () => {
  it('the main packs at once, the first extended-hours ones at its moment, in an ask of their own, once', () => {
    const p = page()
    expect(p.asks()).toEqual([false])
    p.run(9 * MIN - 1000)
    expect(p.asks()).toEqual([false])
    p.run(2000)
    expect(p.asks()).toEqual([false, true])
    expect(p.last()).toMatchObject({ recheck: true, eth: true })
    p.run(30 * MIN)
    expect(p.asks(), 'asked once').toEqual([false, true])
    expect(p.timers.size).toBe(0)
  })
  it('one wait, however often the packs are asked for meanwhile', () => {
    const p = page()
    p.tell(); p.tell()
    expect([p.asks(), p.timers.size]).toEqual([[false, false, false], 1])
    p.run(20 * MIN)
    expect(p.asks().filter(Boolean)).toHaveLength(1)
  })
  it('a member who reloads every two minutes gets them in the page that is open when the moment comes', () => {
    const seen = []
    for (let i = 0; i < 6; i++) { const p = page(); p.run(2 * MIN); seen.push(p.asks().includes(true)); p.c.dispose() }
    expect(seen).toEqual([false, false, false, false, true, true])
    expect(member.draws, 'one draw').toBe(1)
  })
  it('a member who closes the page before it and comes back the next day: as soon as that page has settled', () => {
    page().c.dispose()
    member.t += 1440 * MIN
    const p = page()
    expect(p.asks()).toEqual([false])
    p.run(1000)
    expect(p.asks()).toEqual([false, true])
  })
  it('waits for the member to pause', () => {
    const p = page({ rnd: 0 })
    p.run(60_000, () => { member.input = member.t })               // clicking without a break
    expect(p.asks()).toEqual([false])
    p.run(ETH_QUIET_MS - 1000)
    expect(p.asks()).toEqual([false])
    p.run(2500)
    expect(p.asks()).toEqual([false, true])
  })
  it('...but two minutes at most, so one who never pauses gets them too', () => {
    const p = page({ rnd: 0 })
    p.run(ETH_QUIET_MAX_MS - 3000, () => { member.input = member.t })
    expect(p.asks()).toEqual([false])
    p.run(6000, () => { member.input = member.t })
    expect(p.asks()).toEqual([false, true])
  })
  it('never while the page is hidden', () => {
    const p = page({ rnd: 0 })
    member.shown = false
    p.run(20 * MIN)
    expect(p.asks()).toEqual([false])
    member.shown = true
    p.run(ETH_QUIET_MS + 1000)
    expect(p.asks()).toEqual([false, true])
  })
  it('once a pack is held, the next load asks for tonight\'s with the main ones; a main pack, or one dropped, is not it', () => {
    let p = page()
    p.w.onmessage({ data: { type: 'event', event: { type: 'gen', tf: '5', build: 'b' } } })
    p.w.onmessage({ data: { type: 'event', event: { type: 'gen', tf: 'e5', build: null } } })
    p.c.dispose(); p = page()
    expect(p.asks()).toEqual([false])
    p.w.onmessage({ data: { type: 'event', event: { type: 'gen', tf: 'e5', build: 'b' } } })
    p.c.dispose(); p = page()
    expect(p.asks()).toEqual([true])
    expect(p.timers.size).toBe(0)
  })
  it('a browser found already holding some waits for nothing from the next load on', () => {
    let p = page()
    p.w.onmessage({ data: { type: 'status', role: 'leader', supported: true, info: { tfs: { 5: {} } } } })
    p.c.dispose(); p = page()
    expect(p.asks(), 'CONTROL: main packs alone').toEqual([false])
    p.w.onmessage({ data: { type: 'status', role: 'leader', supported: true, info: { tfs: { 5: {} }, eth: { e5: {} } } } })
    p.c.dispose()
    expect(page().asks()).toEqual([true])
  })
  it('switched on by hand (the ticker sweep): at once, as before', () => {
    box.set(ETH_PACKS_KEY, '1')
    const p = page()
    expect(p.asks()).toEqual([true])
    expect(p.timers.size).toBe(0)
  })
  it('an account that does not want them draws no moment; one that stops wanting them asks for nothing', () => {
    member.wants = false
    let p = page()
    p.run(20 * MIN)
    expect([p.asks(), box.has(ETH_FIRST_KEY), member.draws]).toEqual([[false], false, 0])
    member.wants = true                                            // its hours turned on: the moment is drawn now
    p.tell()
    expect([p.asks(), member.draws]).toEqual([[false, false], 1])
    member.wants = false
    p.run(20 * MIN)
    expect(p.asks()).toEqual([false, false])
    member.wants = true
    p.tell()
    p.run(1000)
    expect(p.asks().at(-1), 'wanted again: its moment has come').toBe(true)
  })
  it('a page that is stopped leaves no timer', () => {
    const p = page()
    expect(p.timers.size).toBe(1)
    p.c.dispose()
    expect(p.timers.size).toBe(0)
  })
})

describe('the leader', () => {
  const BASE = 'https://x.test/api/seed/v1/'
  const sha = (b) => createHash('sha256').update(b).digest('hex')
  const pack = (build) => seedPackOf({ AAA: synthBars(300, { step: 300, seed: 3, t0: Date.UTC(2026, 10, 27, 21, 0) / 1000 - 300 * 300 }) }, { tf: '5', build, asof: '2026-11-27' })
  const settle = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 0)) }
  /** `hold`: the file whose download waits for `open()`. */
  function leader(hold) {
    const packs = { 'b1/5.ffs': pack('20261128T0131Z'), 'eth/h1/5.ffs': pack('20261128T0231Z') }
    const entry = (p, extra = {}) => ({ url: `/api/seed/v1/${p}`, bytes: packs[p].length, sha256: sha(packs[p]), ...extra })
    const manifests = { 'latest.json': { v: 1, kind: 'ffseed', build: '20261128T0131Z', tfs: { 5: entry('b1/5.ffs') } },
      'eth/latest.json': { v: 1, kind: 'ffseed', session: 'eth', build: '20261128T0231Z', tfs: { 5: entry('eth/h1/5.ffs', { complete: { proven: true } }) } } }
    const asked = [], posted = []
    let open = null
    const gate = new Promise((r) => { open = r })
    const fetchFn = async (url) => {
      const p = String(url).slice(BASE.length)
      asked.push(p)
      if (p === hold) await gate
      return manifests[p] ? new Response(JSON.stringify(manifests[p])) : new Response(packs[p])
    }
    const load = () => ({ createMinuteFrameConsumer: () => ({ start() {}, stop() {}, syncNow: async () => {}, status: () => ({ catchUps: [] }) }) })
    const core = createWorkerCore({ tabId: 'A', makeIO: async () => memoryIO(new Map()), fetchFn, post: (m) => posted.push(m), now: () => Date.UTC(2026, 10, 28, 2, 0), jitterMs: 0, liveOpts: { load } })
    let n = 0
    const ask = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id)?.res }
    return { core, asked, open, ask, ingest: (extra = {}) => ask({ op: 'ingest', manifestUrl: `${BASE}latest.json`, ...extra }), live: async () => (await ask({ op: 'info' })).live }
  }
  it('asked for them while the main packs download: after those, not half an hour later', async () => {
    const L = leader('b1/5.ffs')
    await L.ingest()
    const main = L.core.ingesting()
    expect((await L.ingest({ recheck: true, eth: true })).status).toBe('running')
    await new Promise((r) => setTimeout(r, 20))
    expect(L.asked).toEqual(['latest.json', 'b1/5.ffs'])
    L.open()
    await main
    await L.core.ingesting()
    expect(L.asked).toEqual(['latest.json', 'b1/5.ffs', 'latest.json', 'eth/latest.json', 'eth/h1/5.ffs'])
    expect(L.core.ingesting(), 'once').toBe(null)
    L.core.close()
  })
  it('today\'s minute feed starts while they download, and reads the day again once one has landed', async () => {
    const L = leader('eth/h1/5.ffs')
    await L.ingest()
    await L.core.ingesting()
    await L.ingest({ recheck: true, eth: true })
    await settle()
    expect(L.asked.at(-1), 'CONTROL: the download is in flight').toBe('eth/h1/5.ffs')
    await L.ask({ op: 'live', visible: true })
    await settle()
    expect((await L.live()).running, 'not held up by them').toBe(true)
    const before = (await L.live()).resyncs.reasons.length
    L.open()
    await L.core.ingesting()
    await settle()
    expect((await L.live()).resyncs.reasons.slice(before)).toEqual(['seed'])
    L.core.close()
  })
})
