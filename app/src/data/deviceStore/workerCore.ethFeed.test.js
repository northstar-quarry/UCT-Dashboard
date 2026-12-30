// @vitest-environment node
// THE EXTENDED-HOURS PACKS AND THE MINUTE FEED (2026-12-10, workerCore _noteEth). The page learns that the account shows
// extended hours after its first charts are up, and told the worker then; the feed, already running, started over: today's
// bars cleared for every ticker and the whole day's file read again, every device copy behind until it was.
//   EF1 (red first) a browser that holds an extended pack: its feed keeps extended bars from its start, and the page saying
//       so later starts nothing over
//   EF2 (red first) one that holds none: the page saying so starts nothing over either
//   EF3 ...nor when the first pack lands: an extended chart waits for the server until the day next starts (CONTROL: a
//       regular pack's landing starts it over, as ever)
//   EF4 a pack held that no page wants (the switch, or the account's extended hours, went off): not kept past ETH_UNASKED_MS
//   EF5 (2026-12-29, red first) a page that says it does not know yet (`ethWait`: the account's word comes only after a chart
//       has painted there) is not one that wants none: kept for as long as it waits, and the yes finds the day whole
//       (CONTROL: a page that says nothing for as long, then yes: 'eth-off' until the day next starts)
//   EF6 its word is no: not kept past ETH_UNASKED_MS after the last wait
//   EF7 an ask made at open says nothing of it: a second page opened long after the first went quiet turns nothing off
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore, ETH_UNASKED_MS } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }

const MORNING = Date.UTC(2026, 10, 30, 9, 1)               // Monday 04:01 ET: the packs are Friday's
function page(disk, at = Date.UTC(2026, 10, 28, 2, 0)) {
  const clock = { t: at }
  const rows = synthBars(300, { step: 900, seed: 3, t0: Date.UTC(2026, 10, 27, 21, 0) / 1000 - 900 - 299 * 900 })
  const pack = (build) => seedPackOf({ AAA: rows }, { tf: '15', build, asof: '2026-11-27' })
  const files = { 'b1/15.ffs': pack('b1'), 'b2/15.ffs': pack('b2'), 'eth/h1/15.ffs': pack('h1') }
  const entry = (path, url) => ({ url, bytes: files[path].length, sha256: sha(files[path]), complete: { proven: true } })
  const splits = { session: '2026-11-30', symbols: {} }       // (a copy serves on the next session only beside its split list)
  const json = {
    [MANIFEST]: { v: 1, kind: 'ffseed', build: 'b1', tfs: { 15: entry('b1/15.ffs', 'b1/15.ffs') }, splits },
    [`${BASE}eth/latest.json`]: { v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs: { 15: entry('eth/h1/15.ffs', 'h1/15.ffs') }, splits },
  }
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (json[u]) return new Response(JSON.stringify(json[u]))
    const f = files[u.slice(BASE.length)]
    return f ? new Response(f) : new Response('nope', { status: 404 })
  })
  const posted = []
  const feeds = []                                        // every consumer made: one per start of the day
  const load = () => ({ createMinuteFrameConsumer: (opts) => {
    const c = { opts, start() {}, stop() {}, syncNow: async () => {}, status: () => ({ catchUps: [] }) }
    feeds.push(c)
    return c
  } })
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(disk), fetchFn, post: (m) => posted.push(m), now: () => clock.t,
    engineOpts: { now: () => clock.t }, liveOpts: { load }, jitterMs: 0, quietClock: () => 1e9, quietWait: async () => {},
  })
  let n = 0
  const ask = async (msg, turns) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); await settle(turns); return posted.find((m) => m.id === id)?.res }
  const ingest = async (eth) => { await ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'], ...(eth ? { eth: true } : {}) }); await core.ingesting(); await settle() }
  /** a new regular build is out */
  const nextBuild = () => { json[MANIFEST] = { v: 1, kind: 'ffseed', build: 'b2', tfs: { 15: entry('b2/15.ffs', 'b2/15.ffs') }, splits } }
  /** which of these the newest feed keeps the extended hours of */
  const keeps = (...syms) => { const r = feeds.at(-1).opts.rollup; return syms.map((x) => r.tfs.includes('60e') && r.only['60e'](x)) }
  /** the day's bars start (the consumer's sink) */
  const newDay = () => feeds.at(-1).opts.sink.reset({ day: '2026-11-30' })
  /** ...and their first minute is in: a copy of the session before can be joined with them, when they were kept from the start */
  const firstMinute = () => { newDay(); feeds.at(-1).opts.sink.frameDone({ day: '2026-11-30', seq: 1, minute: MORNING / 60_000 - 1, withAv: true }) }
  /** what decides an extended 15-minute read of a held ticker */
  const why = () => ask({ op: 'why', sym: 'AAA', tf: 'e15' })
  /** a report a minute, as an open page makes them, each saying `word` */
  const reports = async (n, word = {}) => { for (let i = 0; i < n; i++) { clock.t += 60_000; await ask({ op: 'live', visible: true, ...word }, 5) } }
  return { core, ask, ingest, feeds, clock, nextBuild, keeps, newDay, firstMinute, why, reports }
}
/** A browser that already holds an extended pack. */
async function holding() {
  const disk = new Map()
  const before = page(disk)
  await before.ingest(true)
  before.core.close()
  return disk
}

describe('the extended-hours packs and the minute feed', () => {
  it('EF1 an extended pack is held: kept from the start, and nothing starts over when the page says so', async () => {
    const disk = new Map()
    const before = page(disk)
    await before.ingest(true)
    expect(Object.keys((await before.ask({ op: 'info' })).eth ?? {}), 'NON-VACUITY: an extended pack on the disk').toEqual(['e15'])
    before.core.close()

    const p = page(disk)
    await p.ask({ op: 'live', visible: true, atOpen: true })
    expect(p.feeds.length).toBe(1)
    expect(p.keeps('AAA', 'ZZZ'), 'the feed, from the start, with the extended hours').toEqual([true, false])
    await p.ask({ op: 'live', visible: true, eth: true })
    expect(p.feeds.length, 'the day started over').toBe(1)
    p.core.close()
  })

  it('EF2 + EF3 none held: nothing starts over when the page says so, nor when the first pack lands; the next day has it', async () => {
    const p = page(new Map())
    await p.ingest(false)
    await p.ask({ op: 'live', visible: true, atOpen: true })
    await p.ask({ op: 'live', visible: true, eth: true })
    expect(p.feeds.length, 'the day started over with no pack to keep bars for').toBe(1)
    await p.ingest(true)
    expect(Object.keys((await p.ask({ op: 'info' })).eth ?? {}), 'NON-VACUITY: the pack landed').toEqual(['e15'])
    expect(p.feeds.length, 'the pack started the day over').toBe(1)
    expect(p.keeps('AAA'), 'it joined mid-day').toEqual([false])
    p.newDay()
    expect(p.keeps('AAA')).toEqual([true])

    p.nextBuild()
    await p.ingest(true)
    expect(p.feeds.length, 'CONTROL: a regular pack starts it over').toBe(2)
    expect(p.keeps('AAA')).toEqual([true])
    p.core.close()
  })

  it('EF4 a pack held that no page wants: its tickers are not kept for long; one that a page wants is', async () => {
    const disk = new Map()
    const before = page(disk)
    await before.ingest(true)
    before.core.close()
    for (const [eth, kept] of [[false, false], [true, true]]) {
      const p = page(disk)
      await p.ask({ op: 'live', visible: true, atOpen: true })
      if (eth) await p.ask({ op: 'live', visible: true, eth: true })
      p.clock.t += ETH_UNASKED_MS + 1000
      await p.ask({ op: 'live', visible: true })
      expect([eth, ...p.keeps('AAA')]).toEqual([eth, kept])
      p.core.close()
    }
  })

  it('EF5 a page that does not know yet: the day is kept for as long as it waits, and the yes finds it whole', async () => {
    const disk = await holding()
    for (const [word, then] of [[{ ethWait: true }, 'ok'], [{}, 'seed-only:eth-off']]) {
      const p = page(disk, MORNING)
      await p.ask({ op: 'live', visible: true, atOpen: true })
      p.firstMinute()
      expect(await p.why(), 'NON-VACUITY: kept from the start').toBe('ok')
      await p.reports(10, word)                                              // ten minutes on a page with no chart
      expect(p.keeps('AAA')).toEqual([then === 'ok'])
      await p.ask({ op: 'live', visible: true, eth: true })                  // its first chart is up, and the account says yes
      expect([word, await p.why()]).toEqual([word, then])
      expect(p.feeds.length, 'nothing starts over').toBe(1)
      p.core.close()
    }
  })

  it('EF6 the word is no: not kept for long after the last wait', async () => {
    const p = page(await holding())
    await p.ask({ op: 'live', visible: true, atOpen: true })
    await p.reports(5, { ethWait: true })
    await p.reports(ETH_UNASKED_MS / 60_000)
    expect(p.keeps('AAA'), 'the two minutes count from the last wait').toEqual([true])
    await p.reports(1)
    expect(p.keeps('AAA')).toEqual([false])
    p.core.close()
  })

  it('EF7 a second page opened after a long quiet turns nothing off by opening; what it then says decides', async () => {
    const disk = await holding()
    for (const [word, kept] of [[{ ethWait: true }, true], [{}, false]]) {
      const p = page(disk)
      await p.ask({ op: 'live', visible: true, atOpen: true })
      p.clock.t += 30 * 60_000                                               // the first page: in the background since
      await p.ask({ op: 'live', visible: true, atOpen: true })
      expect(p.keeps('AAA'), 'no page knows its account at open').toEqual([true])
      await p.ask({ op: 'live', visible: true, ...word })
      expect([word, ...p.keeps('AAA')]).toEqual([word, kept])
      p.core.close()
    }
  })
})
