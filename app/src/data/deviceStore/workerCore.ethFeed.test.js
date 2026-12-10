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
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore, ETH_UNASKED_MS } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }

function page(disk) {
  const clock = { t: Date.UTC(2026, 10, 28, 2, 0) }
  const rows = synthBars(300, { step: 900, seed: 3, t0: Date.UTC(2026, 10, 27, 21, 0) / 1000 - 900 - 299 * 900 })
  const pack = (build) => seedPackOf({ AAA: rows }, { tf: '15', build, asof: '2026-11-27' })
  const files = { 'b1/15.ffs': pack('b1'), 'b2/15.ffs': pack('b2'), 'eth/h1/15.ffs': pack('h1') }
  const entry = (path, url) => ({ url, bytes: files[path].length, sha256: sha(files[path]), complete: { proven: true } })
  const json = {
    [MANIFEST]: { v: 1, kind: 'ffseed', build: 'b1', tfs: { 15: entry('b1/15.ffs', 'b1/15.ffs') } },
    [`${BASE}eth/latest.json`]: { v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs: { 15: entry('eth/h1/15.ffs', 'h1/15.ffs') } },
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
  const ask = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); await settle(); return posted.find((m) => m.id === id)?.res }
  const ingest = async (eth) => { await ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'], ...(eth ? { eth: true } : {}) }); await core.ingesting(); await settle() }
  /** a new regular build is out */
  const nextBuild = () => { json[MANIFEST] = { v: 1, kind: 'ffseed', build: 'b2', tfs: { 15: entry('b2/15.ffs', 'b2/15.ffs') } } }
  /** which of these the newest feed keeps the extended hours of */
  const keeps = (...syms) => { const r = feeds.at(-1).opts.rollup; return syms.map((x) => r.tfs.includes('60e') && r.only['60e'](x)) }
  /** the day's bars start (the consumer's sink) */
  const newDay = () => feeds.at(-1).opts.sink.reset({ day: '2026-11-30' })
  return { core, ask, ingest, feeds, clock, nextBuild, keeps, newDay }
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
})
