// @vitest-environment node
// THE EXTENDED-HOURS PACKS' SWITCH (2026-12-10, extHours.js): dark unless this browser turned it on AND the account shows
// extended hours. Who reads what, who downloads, and when an extended copy is fresh.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { deviceTfOf, noteChartSession, ethPacksWanted, ethSwitchOn, onEthPacksWanted, setAccountHours, accountHoursPending, _resetExtHours, ETH_PACKS_DEFAULT } from './extHours'
import { setViewShowExtended, holdOvernightView } from '../../utils/viewSession'
import { deviceCopyFresh } from './fresh'
import { createDeviceClient } from './client'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

let letGo = null
const reset = () => { _resetExtHours(); setViewShowExtended(false); letGo?.(); letGo = null }
beforeEach(reset)
afterEach(() => { reset(); vi.unstubAllGlobals() })

describe('the switch', () => {
  it('is off by default, and the account alone turns nothing on', () => {
    expect(ETH_PACKS_DEFAULT).toBe(false)
    vi.stubGlobal('localStorage', { getItem: () => null })
    setViewShowExtended(true)
    setAccountHours(true)
    expect([ethSwitchOn(), ethPacksWanted()]).toEqual([false, false])
    expect(['1', '5', '15', '30', '60', 'D', '60e'].map((t) => deviceTfOf(t))).toEqual(['1', '5', '15', '30', '60', 'D', null])
  })

  it('with it on, an account with extended hours off downloads and reads exactly what it did', () => {
    vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceStore.eth' ? '1' : null) })
    setViewShowExtended(true)                                     // (one chart of theirs on extended hours)
    expect([ethSwitchOn(), ethPacksWanted()]).toEqual([true, false])
    expect(['5', '60e'].map((t) => deviceTfOf(t))).toEqual(['5', null])
    const told = vi.fn()
    onEthPacksWanted(told)
    setAccountHours(false)
    expect(told).not.toHaveBeenCalled()
    setAccountHours(true)
    setAccountHours(true)
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('the account has not answered: awaited only while the switch is on, and until a yes or a no', () => {
    _resetExtHours({ on: false })
    expect(accountHoursPending(), 'the switch is off: nobody waits').toBe(false)
    for (const word of [true, false]) {
      _resetExtHours({ on: true })
      expect(accountHoursPending()).toBe(true)
      setAccountHours(false, false)                               // (its settings are being read, or could not be)
      expect([accountHoursPending(), ethPacksWanted()]).toEqual([true, false])
      setAccountHours(word)
      expect([accountHoursPending(), ethPacksWanted()]).toEqual([false, word])
    }
  })

  it('wanted: the extended chart reads both sessions, the regular one and every other key what they did', () => {
    _resetExtHours({ on: true, account: true })
    setViewShowExtended(true)
    expect(['1', '5', '15', '30', '60', '60e', 'D'].map((t) => deviceTfOf(t))).toEqual(['e1', 'e5', 'e15', 'e30', '60', 'e60', 'D'])
    setViewShowExtended(false)
    expect(['1', '5', '15', '30', '60', 'D'].map((t) => deviceTfOf(t))).toEqual(['1', '5', '15', '30', '60', 'D'])
    setViewShowExtended(true)
    letGo = holdOvernightView()
    expect(['5', '60e'].map((t) => deviceTfOf(t)), 'the 24-hour view: its night bars are in no pack').toEqual(['5', null])
    letGo(); letGo()
    expect(deviceTfOf('5'), 'once no chart shows it').toBe('e5')
  })

  it('each chart\'s read is its own session\'s, whichever chart the page heard from last', () => {
    _resetExtHours({ on: true, account: true })
    setViewShowExtended(true)
    noteChartSession('AAA_5', false)
    expect([deviceTfOf('5', 'AAA_5'), deviceTfOf('5', 'BBB_5')]).toEqual(['5', 'e5'])
    setViewShowExtended(false)
    noteChartSession('AAA_5', true)
    expect([deviceTfOf('5', 'AAA_5'), deviceTfOf('5', 'BBB_5')]).toEqual(['e5', '5'])
  })
})

describe('fresh at the extended clock', () => {
  const at = (h, m, d = 18) => Date.UTC(2026, 10, d, h + 5, m) // ET (EST)
  const ext = (through, now) => deviceCopyFresh(through / 1000, '5', now, { extended: true })
  it('pre-market and post-market run: the last two minutes', () => {
    expect(ext(at(7, 59), at(8, 0))).toBe(true)
    expect(ext(at(7, 57), at(8, 0))).toBe(false)
    expect(ext(at(16, 0), at(18, 0)), 'through the regular close, two hours into the post-market').toBe(false)
    expect(deviceCopyFresh(at(16, 0) / 1000, '5', at(18, 0)), 'CONTROL: the regular rule').toBe(true)
  })
  it('closed: through the last extended close', () => {
    expect(ext(at(20, 0), at(21, 0))).toBe(true)
    expect(ext(at(19, 59), at(21, 0))).toBe(false)
    expect(ext(at(20, 0), at(3, 59, 19)), 'and on until the next 04:00').toBe(true)
    expect(ext(at(20, 0), at(4, 3, 19))).toBe(false)
    expect(ext(Date.UTC(2026, 10, 27, 22, 0), Date.UTC(2026, 10, 28, 15, 0)), 'the half day: 17:00').toBe(true)
  })
})

describe('what a page asks', () => {
  const boot = (wanted) => {
    const posted = []
    let told = null
    const c = createDeviceClient({
      makeWorker: () => ({ postMessage: (m) => posted.push(m), terminate() {} }), manifestUrl: () => 'https://x.test/m.json',
      afterPaint: (fn) => fn(), idle: (fn) => fn(), visible: () => true, onVisibilityChange: () => {}, setIntervalFn: () => 1,
      clearIntervalFn: () => {}, storage: null, noteFiles: () => {}, killed: () => false, keyNow: () => 'default',
      ethPacks: () => wanted.v, onEthPacks: (cb) => { told = cb }, ethFirst: () => null,   // (the first download's turn: ethFirst.test.js)
    })
    c.start()
    return { c, posted, tell: () => told(), eth: (op) => posted.filter((m) => m.op === op).map((m) => m.eth === true) }
  }
  it('nothing of them while they are not wanted', () => {
    const p = boot({ v: false })
    expect(p.eth('ingest')).toEqual([false])
    expect(p.posted.some((m) => 'eth' in m)).toBe(false)
  })
  it('the ingest and the feed say so while they are; and the moment they become wanted', () => {
    expect(boot({ v: true }).eth('ingest')).toEqual([true])
    const wanted = { v: false }
    const p = boot(wanted)
    wanted.v = true
    p.tell()
    expect(p.eth('ingest')).toEqual([false, true])
    expect(p.posted.filter((m) => m.op === 'ingest')[1].recheck).toBe(true)
  })
})

// (2026-12-29) The account's word comes only after a chart has painted, so a page with none does not know for as long as it is
// open. It says so on its visibility reports, and nowhere else (workerCore.ethFeed EF5-EF7: what the leader makes of it).
describe('what a page says while the account has not answered', () => {
  function boot(more = {}) {
    const posted = []
    let paint = null, beat = null
    const c = createDeviceClient({
      makeWorker: () => ({ postMessage: (m) => posted.push(m), terminate() {} }), manifestUrl: () => 'https://x.test/m.json',
      afterPaint: (fn) => { paint = fn }, idle: (fn) => fn(), visible: () => true, onVisibilityChange: () => {}, setIntervalFn: (fn) => { beat = fn; return 1 },
      clearIntervalFn: () => {}, storage: null, noteFiles: () => {}, killed: () => false, keyNow: () => 'default', ethFirst: () => null, ...more,
    })
    c.start()
    const words = (op) => posted.filter((m) => m.op === op).map(({ eth, ethWait }) => ({ ...(eth !== undefined ? { eth } : {}), ...(ethWait !== undefined ? { ethWait } : {}) }))
    return { posted, words, paint: () => paint(), beat: () => beat() }
  }
  it('its reports say it waits, until the account says yes or no; its ingest asks never do', () => {
    for (const [word, then] of [[true, { eth: true }], [false, {}]]) {
      _resetExtHours({ on: true })
      const p = boot()                                                       // (the page's own switch and word: nothing stubbed)
      p.paint()
      p.beat()
      setAccountHours(false, false)
      p.beat()
      expect(p.words('live')).toEqual([{}, { ethWait: true }, { ethWait: true }, { ethWait: true }])
      setAccountHours(word)
      p.beat()
      expect([word, p.words('live').at(-1)]).toEqual([word, then])
      expect(p.words('ingest')).toEqual(word ? [{}, { eth: true }] : [{}])
    }
  })
  it('the ask at open says nothing, and does not look: the first look at the switch fixes its answer for the page load', () => {
    const ethPending = vi.fn(() => true)
    const p = boot({ ethPending })
    expect(p.posted.filter((m) => m.op === 'live').map((m) => m.atOpen)).toEqual([true])
    expect([p.words('live'), ethPending.mock.calls.length]).toEqual([[{}], 0])
    p.paint()
    expect([p.words('live'), ethPending.mock.calls.length]).toEqual([[{}, { ethWait: true }], 1])
  })
  it('the switch is off: not a word more than before', () => {
    _resetExtHours({ on: false })
    const p = boot()
    p.paint()
    p.beat()
    expect(p.posted.some((m) => 'ethWait' in m || 'eth' in m)).toBe(false)
  })
})

describe('what the leader downloads', () => {
  const sha = (b) => createHash('sha256').update(b).digest('hex')
  const BASE = 'https://x.test/api/seed/v1/'
  const pack = (tf, step, build) => seedPackOf({ AAA: synthBars(300, { step, seed: 3, t0: Date.UTC(2026, 10, 27, 21, 0) / 1000 - 300 * step }) }, { tf, build, asof: '2026-11-27' })
  function site({ eth = true } = {}) {
    const packs = { 'b1/5.ffs': pack('5', 300, '20261128T0131Z'), 'eth/h1/5.ffs': pack('5', 300, '20261128T0231Z') }
    const entry = (p, extra = {}) => ({ url: `/api/seed/v1/${p}`, bytes: packs[p].length, sha256: sha(packs[p]), ...extra })
    const manifests = { 'latest.json': { v: 1, kind: 'ffseed', build: '20261128T0131Z', tfs: { 5: entry('b1/5.ffs') } } }
    if (eth) manifests['eth/latest.json'] = { v: 1, kind: 'ffseed', session: 'eth', build: '20261128T0231Z', tfs: { 5: entry('eth/h1/5.ffs', { complete: { proven: true } }) } }
    const asked = []
    const fetchFn = async (url) => {
      const p = String(url).slice(BASE.length)
      asked.push(p)
      if (manifests[p]) return new Response(JSON.stringify(manifests[p]))
      return packs[p] ? new Response(packs[p]) : new Response('no', { status: 404 })
    }
    return { fetchFn, asked }
  }
  function leader(fetchFn) {
    const posted = []
    const core = createWorkerCore({ tabId: 'A', makeIO: async () => memoryIO(new Map()), fetchFn, post: (m) => posted.push(m), now: () => Date.UTC(2026, 10, 28, 2, 0), jitterMs: 0 })
    let n = 0
    const ask = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id)?.res }
    const ingest = async (extra) => { const r = await ask({ op: 'ingest', manifestUrl: `${BASE}latest.json`, ...extra }); await core.ingesting(); return r }
    return { ask, ingest }
  }
  it('a page that does not want them: their manifest is never asked', async () => {
    const s = site()
    await leader(s.fetchFn).ingest()
    expect(s.asked).toEqual(['latest.json', 'b1/5.ffs'])
  })
  it('a page that does: after the main packs, and read by their slot', async () => {
    const s = site()
    const L = leader(s.fetchFn)
    await L.ingest({ eth: true })
    expect(s.asked).toEqual(['latest.json', 'b1/5.ffs', 'eth/latest.json', 'eth/h1/5.ffs'])
    const c = await L.ask({ op: 'read', sym: 'AAA', tf: 'e5' })
    expect([c.t.length, c.build]).toEqual([300, '20261128T0231Z'])
  })
  it('wanted later in the same page: asked then, though the manifest was just read', async () => {
    const s = site()
    const L = leader(s.fetchFn)
    await L.ingest()
    expect((await L.ingest({ recheck: true })).status, 'CONTROL: a re-check this soon asks nothing').toBe('fresh')
    await L.ingest({ recheck: true, eth: true })
    expect(s.asked).toContain('eth/h1/5.ffs')
  })
  it('a server that publishes none: the main packs, and nothing said', async () => {
    const s = site({ eth: false })
    const L = leader(s.fetchFn)
    await L.ingest({ eth: true })
    expect((await L.ask({ op: 'info' })).lastIngest.map((r) => [r.tf, r.status])).toEqual([['5', 'ingested']])
  })
})
