// @vitest-environment node
// THE WORKER'S `tails` (2026-12-29, tailWord.js): what the device's copies of a few names end on, asked by the bar store of
// names it holds from the server (barStore/heldVouch.js). A recorded day of the minute feed (tests/fixtures/minute_frames,
// 2026-11-18) over real packs, through the real worker; what the word must be is read off the SERVER's rows of that day.
//   WT1 at several minutes, before the open, in the session and after the close, on both sessions' packs: exactly the server's
//       closed candles so far, and the forming one apart; and the stamp of the copy a read hands out
//   WT2 where a read hands out no copy, or one of yesterday only, the word says so: a split day, a gap in the feed, a name the
//       packs lack, a timeframe the device does not serve
//   WT3 it is no read of the member's: nothing is fetched, and the download a member's read would pause goes on
//   WT4 a second tab's question is answered by the leader
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { todayFrames } from '../../lib/minuteFrames/codec'
import { createMinuteRollup } from '../../lib/minuteFrames/rollup'
import { isRthBar } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf } from './testing/fixtures'

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`../../../../tests/fixtures/minute_frames/${name}`, import.meta.url)))
const DAY = JSON.parse(Buffer.from(fixture('day_regular.json')).toString('utf8'))
const FRAMES = [...todayFrames(fixture('day_regular.today.bin'))]
const NAMES = Object.keys(DAY.expected)                                // DENSE, RTHONLY, THIN
const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const et = (hh, mm, day = 18) => Date.UTC(2026, 10, day, hh + 5, mm) / 1000

/** Yesterday's rows of a pack: every bucket of 04:00-20:00 ET (`both`) or of 09:30-16:00. */
function packRows(tf, both) {
  const out = []
  for (let t = et(4, 0, 17); t < et(20, 0, 17);) {
    const end = bucketEndUnix(t, Number(tf), { grid: both ? 'clock' : 'session' })
    if (both || isRthBar(t)) out.push({ t, o: 99, h: 99.5, l: 98.5, c: 99.25, v: 1000 })
    t = end
  }
  return out
}
const SLOTS = { 5: ['5', false], 60: ['60', false], e5: ['5', true], e60: ['60', true] }

function site({ splits = { session: DAY.day, symbols: {} } } = {}) {
  const files = {}
  const entry = (dir, tf, both) => {
    const pack = seedPackOf(Object.fromEntries(NAMES.map((s) => [s, packRows(tf, both)])), { tf, asof: '2026-11-17', build: dir })
    files[`${both ? 'eth/' : ''}${dir}/${tf}.ffs`] = pack
    return { url: `${dir}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack), complete: { proven: true } }
  }
  const json = {
    [MANIFEST]: { v: 1, kind: 'ffseed', build: 'b1', tfs: { 5: entry('b1', '5', false), 60: entry('b1', '60', false) }, splits },
    [`${BASE}eth/latest.json`]: { v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs: { 5: entry('h1', '5', true), 60: entry('h1', '60', true) } },
  }
  return vi.fn(async (url) => {
    const u = String(url)
    if (json[u]) return new Response(JSON.stringify(json[u]))
    const f = files[u.slice(BASE.length)]
    return f ? new Response(f) : new Response('nope', { status: 404 })
  })
}

/** One tab's worker on `disk`; `feed()` is the day's consumer it started (its sink, and the rollup the options ask for). */
function tab({ disk = new Map(), fetchFn, clock, tabId = 'A', locks = null, makeChannel = null }) {
  const posted = []
  const feeds = []
  const load = () => ({ createMinuteFrameConsumer: (opts) => {
    const c = { opts, start() {}, stop() {}, syncNow: async () => {}, status: () => ({ catchUps: [] }) }
    feeds.push(c)
    return c
  } })
  const core = createWorkerCore({
    tabId, locks, makeChannel, makeIO: async () => memoryIO(disk), fetchFn, post: (m) => posted.push(m), now: () => clock.t,
    engineOpts: { now: () => clock.t }, liveOpts: { load }, jitterMs: 0, quietClock: () => 1e9, quietWait: async () => {},
  })
  let n = 0
  const ask = async (msg) => { const id = `${tabId}${++n}`; await core.onMessage({ ...msg, id }); await settle(); return posted.find((m) => m.id === id)?.res }
  return { core, ask, feeds }
}

/** A browser that holds both sessions' packs, its feed at the start of the recorded day. `upto(sec)` applies every minute that
 *  ended by `sec`. */
async function browser(o = {}) {
  const disk = new Map()
  const clock = { t: et(3, 0) * 1000 }
  const fetchFn = site(o)
  const before = tab({ disk, fetchFn, clock })
  await before.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5', '60'], eth: true })
  await before.core.ingesting()
  await settle()
  before.core.close()
  await settle()
  const A = tab({ disk, fetchFn, clock, ...o.tab })
  await A.ask({ op: 'live', visible: true, atOpen: true, eth: true })
  const { sink, rollup: ro } = A.feeds[0].opts
  const rollup = createMinuteRollup({ sink, ...ro })
  sink.reset({ day: DAY.day })
  let i = 0
  const upto = (sec) => {
    for (; i < FRAMES.length && FRAMES[i].minute * 60 + 60 <= sec; i++) {
      rollup.applyFrame(FRAMES[i])
      sink.frameDone({ day: DAY.day, seq: FRAMES[i].seq, minute: FRAMES[i].minute })
    }
    clock.t = (sec + 9) * 1000
  }
  return { ...A, disk, fetchFn, clock, sink, upto }
}

/** What the server's rows of the day say `sym` ends on at `through` (every minute before it applied). */
function wantOf(sym, slot, through) {
  const [tf, both] = SLOTS[slot]
  const end = (t) => bucketEndUnix(t, Number(tf), { grid: both ? 'clock' : 'session' })
  const rows = DAY.expected[sym][both && tf === '60' ? '60e' : tf].filter((b) => both || isRthBar(b[0]))
  const minutes = DAY.expected[sym]['1'].map((b) => b[0]).filter((t) => t < through)
  const closed = rows.filter((b) => end(b[0]) <= through)
  const forming = rows.find((b) => b[0] < through && end(b[0]) > through && minutes.some((t) => t >= b[0]))
  const last = closed.at(-1) ?? (() => { const p = packRows(tf, both).at(-1); return [p.t, p.o, p.h, p.l, p.c] })()
  return { last: last[0], close: last[4], n: closed.length, forming: forming?.[0] ?? null }
}

describe('the worker\'s tails', () => {
  it('WT1 the server\'s candles so far, at every minute asked, on both sessions\' packs', async () => {
    const b = await browser()
    let forming = 0, quiet = 0
    for (const at of [et(7, 23), et(9, 37), et(10, 30), et(10, 33), et(12, 0), et(15, 59), et(16, 0), et(17, 7)]) {
      b.upto(at)
      for (const slot of Object.keys(SLOTS)) {
        const words = await b.ask({ op: 'tails', syms: NAMES, tf: slot })
        const copies = await b.ask({ op: 'readMany', syms: NAMES, tf: slot })
        NAMES.forEach((sym, i) => {
          const { through, ...word } = words[i]
          expect({ at, slot, sym, ...word }).toEqual({ at, slot, sym, ...wantOf(sym, slot, at) })
          expect(through, 'the stamp of the copy a read hands out').toBe(copies[i].through)
          if (word.forming != null) forming++
          if (word.forming == null && word.last < at - 600) quiet++
        })
      }
    }
    expect([forming > 20, quiet > 5], `NON-VACUITY: ${forming} forming, ${quiet} quiet`).toEqual([true, true])
    b.core.close()
  }, 60_000)

  it('WT2 no copy today, no word of today: a split, a gap in the feed, a name or a timeframe the device lacks', async () => {
    const b = await browser({ splits: { session: DAY.day, symbols: { THIN: 2 } } })
    b.upto(et(10, 33))
    const [dense, , thin, none] = await b.ask({ op: 'tails', syms: ['DENSE', 'RTHONLY', 'THIN', 'NOPE'], tf: '5' })
    expect([dense?.last, thin, none]).toEqual([et(10, 25), null, null])
    expect(await b.ask({ op: 'tails', syms: ['DENSE'], tf: '15' }), 'no pack of it held').toEqual([null])
    expect(await b.ask({ op: 'tails', syms: ['DENSE'], tf: '2' }), 'a timeframe no device serves').toBe(null)
    b.sink.gap({ fromMinute: et(10, 33) / 60, toMinute: et(10, 34) / 60 })
    b.upto(et(10, 46))
    const [cut] = await b.ask({ op: 'tails', syms: ['DENSE'], tf: '5' })
    expect(cut?.through ?? 0, 'after a gap a copy is complete to yesterday at most').toBeLessThan(et(4, 0))
    b.core.close()
  })

  it('WT3 it is no read of the member\'s: nothing is fetched, and no name is kept for the next morning', async () => {
    const b = await browser()
    b.upto(et(10, 33))
    const asked = b.fetchFn.mock.calls.length
    const files = () => JSON.stringify([...b.disk.keys()].sort())
    const held = files()
    await b.ask({ op: 'tails', syms: NAMES, tf: '5' })
    await settle()
    expect(b.fetchFn.mock.calls.length).toBe(asked)
    expect(files()).toBe(held)
    b.core.close()
  })

  it('WT4 a second tab asks, the leader answers', async () => {
    const locks = fakeLocks(), makeChannel = fakeBus()
    const A = await browser({ tab: { locks, makeChannel } })
    A.upto(et(10, 33))
    const fetchB = vi.fn()
    const B = tab({ fetchFn: fetchB, clock: A.clock, tabId: 'B', locks, makeChannel })
    await settle()
    expect([A.core.isLeader(), B.core.isLeader()]).toEqual([true, false])
    expect(await B.ask({ op: 'tails', syms: ['THIN'], tf: 'e5' })).toEqual(await A.ask({ op: 'tails', syms: ['THIN'], tf: 'e5' }))
    expect((await B.ask({ op: 'tails', syms: ['THIN'], tf: 'e5' }))[0]).toMatchObject({ through: et(10, 33) })
    expect(fetchB).not.toHaveBeenCalled()
    A.core.close(); B.core.close()
  })
})

/** Web Locks and a BroadcastChannel for two workers in one process (as in workerCore.firstSeed.test.js). */
function fakeLocks() {
  let held = false
  const queue = []
  const next = () => {
    if (held || !queue.length) return
    const { cb, resolve, reject } = queue.shift()
    held = true
    Promise.resolve().then(() => cb({})).then((v) => { held = false; resolve(v); next() }, (e) => { held = false; reject(e); next() })
  }
  return { request(name, opts, cb = opts) {
    return new Promise((resolve, reject) => {
      if (opts?.ifAvailable && (held || queue.length)) { Promise.resolve().then(() => cb(null)).then(resolve, reject); return }
      queue.push({ cb, resolve, reject })
      next()
    })
  } }
}
function fakeBus() {
  const all = new Set()
  return () => {
    const ch = {
      onmessage: null,
      postMessage(data) { const copy = structuredClone(data); for (const m of all) if (m !== ch) queueMicrotask(() => m.onmessage?.({ data: structuredClone(copy) })) },
      close() { all.delete(ch) },
    }
    all.add(ch)
    return ch
  }
}
