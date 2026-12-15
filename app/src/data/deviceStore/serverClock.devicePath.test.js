// @vitest-environment jsdom
// ⭐ THE DEVICE PATH READS THE SERVER'S CLOCK (2026-12-08). Measured: the bench PC's clock ran 48 s FAST against the
// servers' Date headers, and members' clocks drift too. The page's rules already read lib/serverClock.serverNow, but the
// device store's worker hears no Date header: its minute feed asked for minute files on the MEMBER'S clock (48 s fast:
// every minute asked ~41 s before it ended, then every 2 s until it existed; 48 s slow: each minute read 48 s late, so the
// copy's `through` lagged the server's buckets), and the freshness API defaulted to `Date.now()`.
//   SC1 the freshness API names no clock of its own: a caller that passes no time gets "not fresh", "not in session"
//   SC2 the page's client posts the server's skew (lib/serverClock.serverSkewMs) with every ask, and nothing when unknown
//   SC3 the leader's worker keeps the newest skew and its minute feed reads the server's time with it (before one is
//       known: the member's clock, as before; an absurd one is ignored; an ask without one keeps it)
//   SC4 END TO END, a real minute-frame consumer in the device's live feed against an edge that publishes each minute 5 s
//       after it ends: with the member's clock exact, 48 s FAST and 48 s SLOW, the minutes applied, when, the requests made,
//       and every device-copy verdict of the switch (deviceRefusalOf, 1m and 5m, every second of half an hour of the
//       session) are EXACTLY those of the exact clock.
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { deviceCopyFresh, inRegularSession } from './fresh'
import { createDeviceClient } from './client'
import { createWorkerCore } from './workerCore'
import { createLiveFeed } from './liveFeed'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'
import { hhmmOfSeq } from '../../lib/minuteFrames/codec'
import { DEFAULT_BASE } from '../../lib/minuteFrames/consumer'
import { deviceRefusalOf } from '../barStore/prefetch'
import { keyOf } from '../barStore/types'
import { serverSkewMs, serverNow, noteServerDate, __resetServerClockForTests, OFFSET_MAX_MS } from '../../lib/serverClock'
import { createDeviceEngine } from './engine'
import { etDateLabel } from '../../components/chart/barTime'
import { memPut, memPeekSavedAt, memClear } from '../../utils/barsMemCache'
import { isDailyTodayBarStaleForPaint } from '../../utils/marketSession'

afterEach(() => { vi.useRealTimers(); __resetServerClockForTests() })

/** ms of an ET wall-clock time on 2026-11-18 (EST in November: UTC-5). */
const at = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss)

describe('SC1 the freshness API takes the time from its caller', () => {
  it('no time named: never fresh, never in session (the server is waited for); named: as before', () => {
    const now = at(10, 3, 20)
    const through = Math.floor(at(10, 3, 0) / 1000)                // complete through 10:02, read at 10:03:20
    expect(deviceCopyFresh(through, '1', now)).toBe(true)
    expect(inRegularSession(now)).toBe(true)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)                                          // the member's clock says the same: still no default
    expect(deviceCopyFresh(through, '1')).toBe(false)
    expect(deviceCopyFresh(through, '1', undefined)).toBe(false)
    expect(deviceCopyFresh(through, '1', NaN)).toBe(false)
    expect(inRegularSession()).toBe(false)
    const snap = { key: keyOf({ sym: 'AAA', tf: '1' }), tf: '1', deviceRows: true, restSeen: false }
    expect(deviceRefusalOf(snap, { through, nowMs: now })).toBeNull()
    expect(deviceRefusalOf(snap, { through })).toBe('stale')
  })
})

describe('SC2 the client posts the server skew with every ask', () => {
  function fakeWorker() { return { onmessage: null, onerror: null, posted: [], postMessage(m) { this.posted.push(m) }, terminate() {} } }

  it('a learned skew rides the ask; none learned: the message is what it was', () => {
    const w = fakeWorker()
    let k = null
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, skew: () => k })
    c.info()
    expect(w.posted).toHaveLength(1)
    expect('skew' in w.posted[0]).toBe(false)
    k = -48_000
    c.info()
    expect(w.posted[1].skew).toBe(-48_000)
  })

  it('the default is lib/serverClock: null with no sample, the server minus the member clock once learned', () => {
    let wall = at(10, 0, 0) + 48_000                               // the member's clock, 48 s fast
    __resetServerClockForTests({ wall: () => wall })
    expect(serverSkewMs()).toBeNull()
    const w = fakeWorker()
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {} })
    c.info()
    expect('skew' in w.posted[0]).toBe(false)
    for (let i = 0; i < 5; i++) {
      // the server's Date header (whole seconds) for an answer sent and received 40 ms apart on the member's clock
      const server = wall - 48_000
      noteServerDate(new Date(Math.floor(server / 1000) * 1000).toUTCString(), { sentAt: wall - 20, receivedAt: wall + 20 })
      wall += 1_337
    }
    // (review of #4330) the RAW estimate at once: the page's serverNow is held at the member clock it read before the
    // first sample (never backwards), and a held value posted would slide from 0 to -48 s on the leader's clock
    expect(Math.abs(serverSkewMs() + 48_000)).toBeLessThanOrEqual(520)
    c.info()
    expect(Math.abs(w.posted[1].skew + 48_000)).toBeLessThanOrEqual(520)
  })
})

describe('SC3 the leader keeps the newest skew; its feed reads the server time', () => {
  const sha = (b) => createHash('sha256').update(b).digest('hex')
  const MANIFEST = 'https://x.test/seed/latest.json'
  const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
  const fiveMinThrough = (n, seed) => synthBars(n, { step: 300, seed, t0: at(15, 55) / 1000 - (n - 1) * 300 })
  const PACK = seedPackOf({ AAA: fiveMinThrough(400, 3) }, { tf: '5', build: '20261119T0131Z', asof: '2026-11-18' })
  const SITE = { v: 1, kind: 'ffseed', build: '20261119T0131Z', tfs: { '5': { url: '20261119T0131Z/5.ffs', bytes: PACK.length, sha256: sha(PACK) } } }
  const edge = async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(SITE))
    return u.endsWith('20261119T0131Z/5.ffs') ? new Response(PACK) : new Response('nope', { status: 404 })
  }

  it('the consumer clock is the member clock until an ask names a skew, then the member clock plus it', async () => {
    const clock = { t: at(18, 0) }                                  // the seed's as-of day, after the close
    const posted = []
    const made = []
    const load = vi.fn(async () => ({
      createMinuteFrameConsumer: (opts) => { const c = { opts, start: vi.fn(), stop: vi.fn(), syncNow: vi.fn(async () => ({})), status: () => ({}) }; made.push(c); return c },
    }))
    const core = createWorkerCore({
      tabId: 'A', locks: null, makeChannel: null, makeIO: async () => memoryIO(new Map()), fetchFn: edge,
      post: (m) => posted.push(m), now: () => clock.t, liveOpts: { load }, engineOpts: { now: () => clock.t },
    })
    const ask = async (msg) => { const id = Math.random(); await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id)?.res }
    await ask({ op: 'ingest', manifestUrl: MANIFEST })
    await core.ingesting()
    await ask({ op: 'live', visible: true })
    await settle()
    expect(made).toHaveLength(1)
    const consumerNow = made[0].opts.now
    expect(typeof consumerNow).toBe('function')
    expect(consumerNow()).toBe(clock.t)                             // nothing known: the member's clock, as before
    const read = clock.t
    await ask({ op: 'live', visible: true, skew: -48_000 })          // the member's clock is 48 s fast
    expect(consumerNow()).toBe(read)                                // (review of #4330) never backwards: held where it was read
    clock.t += 50_000
    expect(consumerNow()).toBe(clock.t - 48_000)                    // ...until the server's time passes it; then it moves
    await ask({ op: 'info' })                                       // an ask that knows nothing keeps what was known
    expect(consumerNow()).toBe(clock.t - 48_000)
    await ask({ op: 'info', skew: OFFSET_MAX_MS + 1 })              // a broken one is no clock
    expect(consumerNow()).toBe(clock.t - 48_000)
    await ask({ op: 'info', skew: 48_000 })                         // 48 s slow (this one tab: the median is its own)
    expect(consumerNow()).toBe(clock.t + 48_000)
    core.close()
  })
})

describe('SC5 (review of #4330) two tabs, one reloads, a PC 48 s fast, at midnight ET: no step back, no day flip', () => {
  function fakeLocks() {
    const queues = new Map()
    const held = new Set()
    function next(name) {
      const q = queues.get(name)
      if (!q?.length || held.has(name)) return
      const { cb, resolve, reject } = q.shift()
      held.add(name)
      Promise.resolve().then(() => cb({ name })).then(
        (v) => { held.delete(name); resolve(v); next(name) },
        (e) => { held.delete(name); reject(e); next(name) },
      )
    }
    return {
      request(name, opts, cb) {
        if (typeof opts === 'function') { cb = opts; opts = {} }
        return new Promise((resolve, reject) => {
          if (!queues.has(name)) queues.set(name, [])
          if (opts.ifAvailable && (held.has(name) || queues.get(name).length)) { Promise.resolve().then(() => cb(null)).then(resolve, reject); return }
          queues.get(name).push({ cb, resolve, reject })
          next(name)
        })
      },
    }
  }
  function fakeBus() {
    const members = new Set()
    return (/* name */) => {
      const ch = {
        onmessage: null,
        postMessage(data) { for (const m of members) if (m !== ch) queueMicrotask(() => m.onmessage?.({ data: structuredClone(data) })) },
        close() { members.delete(ch) },
      }
      members.add(ch)
      return ch
    }
  }
  const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
  const AT_ASOF = () => at(18, 0)
  async function seededDisk() {
    const rows = { AAA: synthBars(600, { step: 300, seed: 3, t0: at(15, 55) / 1000 - 599 * 300 }) }
    const pack = seedPackOf(rows, { tf: '5', build: 'b1' })
    const disk = new Map()
    const eng = createDeviceEngine({ now: AT_ASOF, io: memoryIO(disk), fetchFn: async () => new Response(pack) })
    await eng.ingest({ tf: '5', url: 'u', bytes: pack.length, sha256: createHash('sha256').update(pack).digest('hex'), build: 'b1' })
    eng.close()
    return disk
  }

  it('the leader reads the median of the tabs, held: every read is >= the last and on the server day until midnight', async () => {
    const OFF = 48_000                                              // the member's clock runs 48 s fast
    let S = Date.UTC(2026, 10, 19, 4, 59, 0) + 300                  // the SERVER: 23:59:00.300 ET on 2026-11-18
    const wall = () => S + OFF
    const env = { disk: await seededDisk(), locks: fakeLocks(), bus: fakeBus() }
    const made = []
    const load = async () => ({
      createMinuteFrameConsumer: (opts) => { const c = { opts, start: vi.fn(), stop: vi.fn(), syncNow: vi.fn(async () => ({})), status: () => ({}) }; made.push(c); return c },
    })
    const tab = (id) => {
      const posted = []
      const core = createWorkerCore({
        tabId: id, locks: env.locks, makeChannel: env.bus, makeIO: async () => memoryIO(env.disk), fetchFn: vi.fn(),
        post: (m) => posted.push(m), timeoutMs: 500, now: wall, liveOpts: { load }, engineOpts: { now: AT_ASOF },
      })
      const ask = async (msg) => { const id2 = Math.random(); await core.onMessage({ ...msg, id: id2 }); return posted.find((m) => m.id === id2) }
      return { core, ask }
    }
    const A = tab('A')                                              // tab A learned its page's clock long ago
    await settle()
    const B = tab('B')
    await settle()
    expect(A.core.isLeader()).toBe(true)
    await A.ask({ op: 'live', visible: true, skew: -OFF })
    await settle()
    expect(made).toHaveLength(1)
    const workerNow = made[0].opts.now
    // tab B RELOADS: a fresh page (its lib/serverClock starts empty) reads its clock before its first answer, then learns
    // from the live-prices poll (one Date header per step) and posts what lib/serverClock.serverSkewMs says with every ask
    __resetServerClockForTests({ wall })
    serverNow()
    let last = -Infinity
    const seen = []
    while (S < Date.UTC(2026, 10, 19, 4, 59, 52)) {
      noteServerDate(new Date(S).toUTCString(), { sentAt: wall() - 20, receivedAt: wall() + 20 })
      const k = serverSkewMs()
      // (second review of #4330) then tab B posts a sample 900 ms LOW at the same instant (a Date header carries whole
      // seconds: one estimate can sit up to a second under the last): the median drops 450 ms and the worker clock must hold
      expect(Number.isFinite(k)).toBe(true)
      for (const [who, ask] of [['B', () => B.ask({ op: 'info', skew: k })], ['A', () => A.ask({ op: 'info', skew: -OFF })], ['B (a sample 900 ms low)', () => B.ask({ op: 'info', skew: k - 900 })]]) {
        await ask()
        await settle(4)
        const t = workerNow()                                       // read after EACH tab's ask
        seen.push({ S, t })
        const when = `after tab ${who} at server ${new Date(S).toISOString()}`
        expect(t, `the worker clock stepped back ${when}`).toBeGreaterThanOrEqual(last)
        expect(etDateLabel(Math.floor(t / 1000)), `the worker's day ${when}`).toBe('2026-11-18')
        expect(Math.abs(t - S), `the worker reads the server time (within the samples' noise) ${when}`).toBeLessThanOrEqual(1000)
        last = t
      }
      S += 1_700
    }
    expect(seen.some((x) => x.S >= Date.UTC(2026, 10, 19, 4, 59, 30))).toBe(true)   // 23:59:30 ET was read
    A.core.close(); B.core.close()
  })
})

describe('SC4 end to end: the device copy verdicts on a skewed member clock equal the exact clock', () => {
  const raw = new Uint8Array(fs.readFileSync(path.resolve(process.cwd(), '../tests/fixtures/minute_frames/day_regular.today.bin')))
  const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
  /** The fixture day's frames as published: seq -> raw bytes (seq 0 = 04:00 ET, 2026-11-18). */
  const FRAMES = (() => {
    const out = []
    let pos = 16
    while (pos < raw.length - 12) { const len = u32(raw, pos); out.push(raw.slice(pos + 4, pos + 4 + len)); pos += 4 + len }
    return out
  })()
  const DAY = '2026-11-18'
  const PUBLISH_LAG_MS = 5_000                                       // a minute's file exists 5 s after the minute ends
  const endOfSeq = (s) => at(4, 0) + (s + 1) * 60_000
  const START = at(10, 0, 3)
  const END = at(10, 31, 0)

  /** One run of the device's live feed (real consumer) with the member's clock `skewMs` off the server's, and the
   *  worker told the server's clock as the page would tell it (`skew` = server - member). Returns what it applied and
   *  asked, in server time. */
  async function run(memberOffMs) {
    vi.useFakeTimers({ toFake: ['Date'] })
    let S = START                                                    // the SERVER'S time
    const setS = (t) => { S = t; vi.setSystemTime(S + memberOffMs) }  // the member's clock (Date.now) is off by memberOffMs
    setS(START)
    const queue = []
    let seq = 0
    const setTimer = (fn, ms) => { const h = { at: S + Math.max(0, ms), fn, n: seq++, off: false }; queue.push(h); return h }
    const clearTimer = (h) => { if (h) h.off = true }
    const asked = []
    const applied = []
    const fetchImpl = async (url) => {
      asked.push({ S, url })
      const [d, file] = url.slice(DEFAULT_BASE.length + 1).split('/')
      const no = () => new Response('{"error":"not_published"}', { status: 404 })
      if (d !== DAY) return no()
      const published = FRAMES.findLastIndex((_, s) => endOfSeq(s) + PUBLISH_LAG_MS <= S)
      if (file === 'head.json') return new Response(JSON.stringify({ day: 20261118, seq: published, today_seq: null }))
      const s = FRAMES.findIndex((_, i) => `${hhmmOfSeq(i)}.bin` === file)
      return s >= 0 && s <= published ? new Response(FRAMES[s]) : no()
    }
    const nop = () => {}
    const overlay = {
      sink: { upsert: nop, stale: nop, reset: nop, gap: nop, daily: nop, frameDone: (info) => applied.push({ S, minute: info.minute }) },
      clear: nop, state: () => ({}),
    }
    const skew = -memberOffMs                                        // what the page posts: the server minus the member
    const feed = createLiveFeed({
      overlay, clock: () => Date.now() + skew,
      consumerOpts: { fetchImpl, setTimer, clearTimer, random: () => 0 },
    })
    feed.visible(true)
    await feed.start()
    const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)) }
    await flush()
    for (;;) {
      queue.sort((a, b) => a.at - b.at || a.n - b.n)
      const h = queue.shift()
      if (!h || h.at > END) break
      if (h.off) continue
      setS(h.at)
      feed.visible(true)                                             // a visible tab reports (the feed polls only then)
      h.fn()
      await flush()
    }
    feed.stop()
    vi.useRealTimers()
    return { applied, asked }
  }

  /** The switch's device verdict (prefetch.deviceRefusalOf) for a `tf` copy at every second of [from, to), given the
   *  minutes the device applied by then (`through` = the end of the newest one, live.js); the page's `nowMs` is the
   *  server's time (lib/serverClock.serverNow). */
  function verdicts(applied, tf, from, to) {
    const snap = { key: keyOf({ sym: 'AAA', tf }), tf, deviceRows: true, restSeen: false }
    const out = []
    let i = -1
    for (let t = from; t < to; t += 1000) {
      while (i + 1 < applied.length && applied[i + 1].S <= t) i++
      const through = i >= 0 ? (applied[i].minute + 1) * 60 : null
      // (2026-12-15) with the roll grace and without it (prefetch deviceLacksOnlyClosedMinute): both read the same clock
      out.push(`${deviceRefusalOf(snap, { through, nowMs: t }) ?? 'paints'}|${deviceRefusalOf(snap, { through, nowMs: t, rollGrace: false }) ?? 'paints'}`)
    }
    return out
  }

  it('48 s fast and 48 s slow: the same minutes, at the same server times, the same requests, the same verdicts', async () => {
    expect(FRAMES.length).toBeGreaterThan(420)                       // the fixture covers the window (10:00-10:31 = seq 360-391)
    const exact = await run(0)
    const fast = await run(48_000)
    const slow = await run(-48_000)
    // the control: the exact clock applies each minute 7 s after it ends (pollDelayMs), one request per minute
    expect(exact.applied.length).toBeGreaterThanOrEqual(30)
    const from = at(10, 2, 0)
    const to = at(10, 30, 0)
    const e1 = verdicts(exact.applied, '1', from, to)
    const e5 = verdicts(exact.applied, '5', from, to)
    expect(e1.filter((v) => v === 'paints|paints').length).toBeGreaterThan(e1.length * 0.8)   // the control can paint
    expect(e1.some((v) => v.endsWith('|stale')), '...and can refuse').toBe(true)
    expect(e1.some((v) => v === 'paints|stale'), '...and the roll grace passes what the bucket rule refuses').toBe(true)
    for (const [name, r] of [['fast', fast], ['slow', slow]]) {
      const d1 = verdicts(r.applied, '1', from, to)
      const d5 = verdicts(r.applied, '5', from, to)
      const diff = (a, b) => a.reduce((n, v, i) => n + (v !== b[i] ? 1 : 0), 0)
      expect(diff(d1, e1), `${name}: 1m verdicts that differ from the exact clock (of ${e1.length})`).toBe(0)
      expect(diff(d5, e5), `${name}: 5m verdicts that differ from the exact clock (of ${e5.length})`).toBe(0)
      expect(r.applied, `${name}: the minutes applied and when`).toEqual(exact.applied)
      expect(r.asked.length, `${name}: requests to the edge (exact ${exact.asked.length})`).toBe(exact.asked.length)
    }
  }, 30_000)
})

describe('SC6 (review of #4330) a PC 48 s SLOW after a wake keeps its last known skew', () => {
  it('a 5m copy missing the bucket that just closed is refused, not read as fresh on the bare wall clock', () => {
    let wall = at(9, 0)                                               // the member's clock; the server is 48 s ahead
    let mono = wall
    __resetServerClockForTests({ wall: () => wall, mono: () => mono })
    for (let i = 0; i < 5; i++) {
      noteServerDate(new Date(wall + 48_000).toUTCString(), { sentAt: mono - 20, receivedAt: mono + 20 })
      wall += 700; mono += 700
    }
    // asleep until 10:04:22 by the member's clock (the monotonic clock stood still): 10:05:10 by the server's
    wall = at(10, 4, 22)
    const B = Math.floor(at(10, 5) / 1000)                            // the 10:00-10:05 bucket closed 10 s ago
    const through = B - 60                                            // the device copy lacks its last minute
    // (2026-12-15) the copy carries that bucket in progress, one minute short: refused by the roll grace too (never a stale bar)
    const snap = { key: keyOf({ sym: 'AAA', tf: '5' }), tf: '5', deviceRows: true, restSeen: false, bars: [], developing: { t: B - 300 } }
    const now = serverNow()
    expect(Math.abs(now - at(10, 5, 10))).toBeLessThanOrEqual(1000)
    expect(deviceRefusalOf(snap, { through, nowMs: now })).toBe('stale')
    expect(deviceRefusalOf(snap, { through: B, nowMs: now })).toBeNull()          // (the control: a whole copy paints)
    expect(Math.abs(serverSkewMs() - 48_000)).toBeLessThanOrEqual(1000)           // and the worker is told the same
  })
})

describe('SC7 (review of #4330) a saved daily bar is stamped on the server clock', () => {
  it('a PC 48 s FAST, in its first seconds (serverNow held ahead): the 90 s rule never passes a bar 138 s old', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const S = at(11, 0)                                               // the server: 11:00 ET, the session open
    vi.setSystemTime(S + 48_000)                                      // the member's clock, 48 s fast
    __resetServerClockForTests({ wall: () => Date.now() })
    serverNow()                                                       // a fresh page reads its clock before any answer
    for (let i = 0; i < 5; i++) {
      const m = Date.now()
      noteServerDate(new Date(m - 48_000).toUTCString(), { sentAt: m - 20, receivedAt: m + 20 })
    }
    memClear()
    memPut('AAA', 'D', [{ t: '2026-11-17', o: 1, h: 2, l: 0.5, c: 1.5, v: 1 }, { t: '2026-11-18', o: 1, h: 2, l: 0.5, c: 1.6, v: 1 }])
    const savedAt = memPeekSavedAt('AAA', 'D')
    expect(Math.abs(savedAt - S)).toBeLessThanOrEqual(1000)           // dated by the server, never 48 s in the future
    vi.setSystemTime(S + 48_000 + 60_000)                             // (the control: 60 s old is current)
    expect(isDailyTodayBarStaleForPaint('2026-11-18', savedAt, serverNow())).toBe(false)
    vi.setSystemTime(S + 48_000 + 138_000)                            // 138 s after it was written
    expect(isDailyTodayBarStaleForPaint('2026-11-18', savedAt, serverNow())).toBe(true)
  })
})
