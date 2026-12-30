// REVIEW SCRATCH (never merged). The harness of liveFeed.answerFirst.test.js with the stream the edge really is for a pair it already
// mirrors (api/services/remote_broadcaster.py subscribe): on connect the NEWEST bucket only, no finals; and each minute's own
// aggregate (the vendor's AM) as a second final `am` ms after the roll, to the connections open then.
import { vi, expect } from 'vitest'
import { fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, parseBarsUrl, intradayRows, OPEN } from './testing/fakeBarsServer'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { inExtendedSession } from './extendedSession'

export const at = (h, m, s = 0) => (OPEN + ((h * 60 + m) - (9 * 60 + 30)) * 60 + s) * 1000
export const hhmm = (t) => { const m = Math.round((t - OPEN) / 60 + 570); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` }
export const tick = (ms) => vi.advanceTimersByTimeAsync(ms)
const secs = () => Date.now() / 1000
export const CLOSED = { o: 10, h: 11, l: 9, c: 10.5, v: 100 }
/** The running candle of bucket `t` by its trades so far: the volume grows evenly to CLOSED's, the price moves every 0.1 s. */
export const forming = (t = null, tf = '1', ms = Date.now()) => ({ o: 10, h: 10.2, l: 9.9, c: 10.1 + (Math.floor(ms / 100) % 50) / 1000, v: t == null ? 40 : Math.max(1, Math.round(9900 * Math.min(1, (ms / 1000 - t) / (Number(tf) * 60))) / 100) })
/** The price of the last minute the server has stored of a bucket (never one of the stream's). */
export const STORED_C = 10.3
export class Stream {
  static all = []
  static rtt = 100
  static first = 'newest'
  static am = 700
  static lag = 100
  static lagOf = null
  static open = () => Stream.all.filter((e) => !e.closed)
  static most = 0
  static told = new Map()
  static just = false
  constructor(url) {
    this.url = url; this.listeners = {}; this.onopen = null; this.onerror = null; this.closed = false; this.at = Date.now()
    Stream.all.push(this)
    Stream.most = Math.max(Stream.most, Stream.open().length)
    setTimeout(() => { if (!this.closed) { this.up = Date.now(); this.onopen?.(); this._start() } }, Stream.rtt)
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  /** Every open connection breaks now (the pool opens new ones after its own wait). */
  static cut = () => { for (const e of Stream.open()) { e.closed = true; e.readyState = 2; e.onerror?.({ type: 'error' }) } }
  close() { this.closed = true }
  _emit(data) { if (!data.final) Stream.told.set(data.sym + data.tf, data.t_s); (this.listeners.bar || []).forEach((fn) => fn({ data: JSON.stringify(data) })) }
  /** One server for every connection: the first trade of a bucket comes `lag` ms after it opened (a quiet name's: seconds). With it the
   *  server sends the bucket before as final, then the new one, to ALL connections open then; the vendor's own minute bar sends the
   *  final once more at `am`. A connection that opens gets the newest candle the server knows at that instant, and nothing else. */
  _start() {
    const quiet = (sym, t) => Real.quiet?.(sym, t) === true
    const p = new URL(this.url, 'http://x').searchParams
    const session = p.get('session') === 'eth' ? 'eth' : 'rth'
    const grid = { session }
    const pairs = [p.get('bars'), p.get('ahead')].filter(Boolean).join(',').split(',').map((k) => k.split(':'))
    const sent = new Map(), am = new Map()
    let hello = Stream.first === 'newest'                     // (the first frame of a pair the edge mirrors has no rev: remote_broadcaster.subscribe)
    const send = (sym, tf, t, bar, final) => { if (inExtendedSession(t)) this._emit({ sym, tf, ...(hello ? {} : { rev: Math.round(Date.now()) }), final, t_s: t, ...(tf === '60' ? { session } : {}), bar: { t: t * 1000, ...bar, trade_ts: Math.min(Date.now() - 20, bucketEndUnix(t, tf, grid) * 1000 - 20), ...(final ? { final: true } : {}) } }) }
    const up = (ms) => Math.max(100, Math.ceil(ms / 100) * 100)
    const look = (first) => {
      if (this.closed) return
      for (const [sym, tf] of pairs) {
        const k = sym + tf
        const cur = bucketStartUnix(Math.floor(secs()), tf, grid)
        let prev = bucketStartUnix(cur - 1, tf, grid)
        const just = prev                                     // (the bucket that closed last; `prev`: the last one with a trade)
        for (let n = 0; n < 200 && quiet(sym, prev); n++) prev = bucketStartUnix(prev - 1, tf, grid)
        const traded = !quiet(sym, cur) && Date.now() >= cur * 1000 + up(Stream.lagOf ? Stream.lagOf(sym, cur) : Stream.lag)
        const amDone = prev !== just || Date.now() >= cur * 1000 + up(Stream.am)
        if (first) {
          if (Stream.first !== 'newest') {
            const done = []
            for (let t = cur; done.length < 20;) { t = bucketStartUnix(t - 1, tf, grid); if (bucketEndUnix(t, tf, grid) < secs() - 15 * 60) break; done.unshift(t) }
            for (const t of done) if (!quiet(sym, t) && (t !== prev || traded || amDone)) send(sym, tf, t, CLOSED, true)
          }
          // (`just`: the candle that closed at most 10 s ago comes first, where the edge holds it as final)
          if (Stream.just && hello && traded && Date.now() - cur * 1000 <= 10_000) send(sym, tf, prev, CLOSED, true)
          if (traded) send(sym, tf, cur, forming(cur, tf), false)
          else if (amDone) send(sym, tf, prev, CLOSED, true)
          else send(sym, tf, prev, forming(prev, tf), false)
          sent.set(k, traded ? cur : prev)
          if (amDone) am.set(k, prev)
          continue
        }
        if (traded && sent.get(k) !== cur) {
          for (let t = sent.get(k); t < cur; t = bucketEndUnix(t, tf, grid)) if (!quiet(sym, t)) send(sym, tf, t, CLOSED, true)
          sent.set(k, cur)
        }
        if (amDone && am.get(k) !== prev) { am.set(k, prev); send(sym, tf, prev, CLOSED, true) }
        if (traded) send(sym, tf, cur, forming(cur, tf), false)
      }
      hello = false
      setTimeout(() => look(false), 100 - (Date.now() % 100))
    }
    look(true)
  }
}

/**
 * What bars-api answers around a roll (bars_live_store.proven_through_s, bar_contract.compute, bars_fetch.intraday_tail_status), for a name its
 * live tier covers: a minute's row is stored `Real.lag` ms after it closed, the market's first ones `Real.market` ms after it (a 5m row grows by it: short of its last minute until then); the
 * proof reaches min(the market's newest stored minute, max(the end of the name's own newest row, now - 30 s)); a tail one bucket short
 * without that proof is `unverified`; the running candle comes from the live stream where that process has it (`Real.dev`).
 */
export const Real = { lag: 900, market: 300, dev: true, lagOf: null, quiet: null, from: OPEN, rev: 'store', seal: 2700, cold: false }
export function realBody(q, ms = Date.now()) {
  const tf = Number(q.tf), sec = ms / 1000, grid = {}
  const lag = (Real.lagOf ? Real.lagOf(q.sym) : Real.lag) / 1000
  const cur = bucketStartUnix(Math.floor(sec), String(q.tf), grid)
  const mine = Math.floor((sec - lag) / 60) * 60                         // the end of the newest minute stored for this name
  const market = Math.floor((sec - Math.min(lag, Real.market / 1000)) / 60) * 60   // ...and for the market: the first of the burst (bars_live_ingest FLUSH_SETTLE_S)
  const rows = []
  for (const b of intradayRows(tf, Math.floor(sec), { since: q.since, from: Real.from })) {
    if (Real.quiet?.(q.sym, b.t)) continue
    const end = bucketEndUnix(b.t, String(q.tf), grid)
    if (end <= mine) rows.push({ t: b.t, ...CLOSED })
    else if (tf >= 5 && b.t < mine) rows.push({ t: b.t, ...CLOSED, h: 10.6, c: STORED_C, v: Math.round(100 * (mine - b.t) / (end - b.t)) })
  }
  const all = intradayRows(tf, Math.floor(sec), { from: Real.from }).filter((b) => !Real.quiet?.(q.sym, b.t) && (tf >= 5 ? b.t < mine : bucketEndUnix(b.t, String(q.tf), grid) <= mine))
  const tail = all.length ? all.at(-1).t : null
  const own = tail == null ? null : tail + tf * 60
  const vt = Math.min(market, own == null ? sec - 30 : Math.max(own, Math.floor(sec - 30)))
  const F = bucketStartUnix(cur - 1, String(q.tf), grid), proven = vt >= cur
  const near = tail != null && tail >= F - tf * 60
  const status = near ? (tail < F && !proven ? 'unverified' : 'current') : proven ? 'verified' : 'unverified'
  // (a covered name's rows are sealed by a provider answer, not by the minute: bar_contract `complete_through`, so today's newest rows are read again by every ask)
  const sealed = all.filter((b) => b.t + tf * 60 <= sec - Real.seal).at(-1)
  let wrote = mine; for (let i = 0; i < 240 && Real.quiet?.(q.sym, wrote - 60); i++) wrote -= 60
  const rev = Real.rev === 'now' || Real.cold ? Math.round(ms) : Math.round((wrote + lag) * 1000)
  const traded = ms >= cur * 1000 + (Stream.lagOf ? Stream.lagOf(q.sym, cur) : Stream.lag) && !Real.quiet?.(q.sym, cur)
  const part = tf >= 5 ? rows.find((b) => b.t === cur) : null
  const stored = part ? { ...part, rev } : null
  return { ticker: q.sym, tf: q.tf, bars: rows, contract: 1, grid: tf === 60 ? 'rth-tv' : 'eth-clock', session: 'rth', cache_key: `b1:${q.sym}:${q.tf}:${tf === 60 ? 'rth-tv' : 'eth-clock'}`, series_rev: rev, history_rev: 1,
    verified_through: vt, complete_through: sealed ? sealed.t + tf * 60 : null, tail_status: status, ...(status === 'unverified' ? { retry_after: 3 } : {}),
    developing: stored ?? (Real.dev && traded ? { t: cur, ...forming(cur, tf, ms), rev: Math.round(ms) } : null) }
}

/** The requests of `sym` from the press on, in ms after it. */
const asksOf = (w, sym, p0) => w.log.filter((l) => l.url.startsWith(sym + '?') && l.at >= p0 && !/[?&](to|history|before)=/.test(l.url)).map((l) => l.at - p0)

let nth = 0
export const name = () => { const n = nth++; return 'T' + [n / 676, n / 26, n].map((x) => String.fromCharCode(65 + Math.floor(x) % 26)).join('') }

export function boot({ pool, createBarStore, createPrefetch, extended = false, modeFor, noDev = null, real = false, built = 0.5 } = {}) {
  const candle = fakeCandle()
  const server = installFakeBarsServer({ modeFor: modeFor ?? (() => 'ok') })
  const held = globalThis.fetch
  // (`real`: the answer is made `built` of its way there: what it holds is older than the moment it lands)
  const made = new Map()
  const log = []
  globalThis.fetch = (...a) => { const p = held(...a), c = server.calls.at(-1), l = { at: Date.now(), url: String(a[0]).replace('/api/bars/', '') }; log.push(l); return p.then((r) => { l.landed = Date.now()
    if (real && !c.q.history && !['D', 'W', 'M'].includes(c.q.tf)) { const body = made.get(c) ?? realBody(c.q); const o = { ...r, ok: true, status: 200, json: async () => body, clone: () => o }; return o }
    const json = r.json
    const part = (b, tf) => (b && typeof b.t === 'number' && bucketEndUnix(b.t, tf, {}) > secs() ? { ...b, ...forming(b.t, tf) } : b)
    const grid = (b) => (b.tf === '60' && b.contract && !/[?&]session=eth/.test(String(a[0])) ? { grid: 'rth-tv', cache_key: `b1:${b.ticker}:60:rth-tv` } : {})
    const out = { ...r, json: async () => { const b = await json(); const quiet = noDev?.() === true; return Array.isArray(b?.bars) ? { ...b, ...grid(b), bars: (quiet ? b.bars.filter((x) => bucketEndUnix(x.t, b.tf, {}) <= secs()) : b.bars).map((x) => part(x, b.tf)), developing: quiet ? null : part(b.developing, b.tf) } : b }, clone: () => out }
    return out
  }) }
  const store = createBarStore({ stream: pool, pushEnabled: () => true, candle, prices: fakePrices(), history: null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => extended, visible: () => true, random: () => 0, deepNeighbors: () => false })
  // each request is answered `lat` ms after it was made, with the server's rows as they are then
  const seen = new Map()
  const answer = async (lat) => { for (const c of server.open()) { if (!seen.has(c)) seen.set(c, Date.now()); if (real && !made.has(c) && Date.now() - seen.get(c) >= lat * built) made.set(c, realBody(c.q)); if (Date.now() - seen.get(c) >= lat) c.respond() } await server.flush() }
  const run = async (ms, lat, look) => { for (let t = 0; t < ms; t += 10) { await answer(lat); look?.(); await tick(10) } await answer(lat) }
  const session = extended ? 'eth' : 'rth'
  const make = (c) => { if (real && !made.has(c)) made.set(c, realBody(c.q)) }
  return { server, store, pf, run, make, session, candle, log, key: (sym, tf) => pf.keyFor(sym, tf) }
}

/** The closed candles of the copy that are missing, or that differ from the server's; `lacks`: those after its newest one. */
export function faults(w, key, tf) {
  const s = w.store.peek(key)
  const grid = { session: w.session }
  const rows = s?.bars || [], dev = s?.developing, now = secs()
  const have = new Map(rows.map((b) => [b.t, b]))
  const newest = Math.max(rows.length ? rows.at(-1).t : -Infinity, dev ? dev.t : -Infinity)
  const missing = [], wrong = [], lacks = []
  // (a running candle whose bucket has closed: the chart stands on it half-formed, or draws none for that bucket)
  const stale = dev && bucketEndUnix(dev.t, tf, grid) <= now ? `${hhmm(dev.t)} ${dev.src}` : null
  // (the running candle stands on the price of the last stored minute although the stream has said more)
  const old = !!dev && bucketEndUnix(dev.t, tf, grid) > now && dev.c === STORED_C && Stream.told.get(s.sym + tf) === dev.t
  if (!rows.length) return { missing, wrong, lacks, stale, old, rows: 0 }
  for (let t = rows[0].t; bucketEndUnix(t, tf, grid) <= now; t = bucketEndUnix(t, tf, grid)) {
    if (!inExtendedSession(t) || Real.quiet?.(s.sym, t)) continue
    if (t > newest) { lacks.push(hhmm(t)); continue }
    if (dev && dev.t === t) continue
    const b = have.get(t)
    if (!b) missing.push(hhmm(t))
    else if (b.c !== CLOSED.c || b.h !== CLOSED.h || b.l !== CLOSED.l || b.v !== CLOSED.v) wrong.push(`${hhmm(t)} c${b.c} v${b.v} ${b.src}`)
  }
  return { missing, wrong, lacks, stale, old, rows: rows.length }
}

/**
 * One press. `roll`: ms of a 1m (or tf) roll R. The copy was read before; the lane tells the name at R - ask; the server answers `lat` ms
 * later; the stream takes `rtt` to connect; `sweep`: names the pointer rested on before (ms before the ask, oldest first); the press comes
 * at R + press: the switch's own prepare, then the chart. Resolves what the switch painted first and how long it stood wrong.
 */
export async function press(V, { tf = '1', roll, ask = 250, lat = 60, rtt = 100, sweep = [], press: pressAt = 1300, visitedAgo = 80_000, extended = false, lane = 'hover', watch = 4000, am = null }) {
  const sym = name(), other = name()
  vi.setSystemTime(roll - visitedAgo)
  Stream.rtt = rtt
  if (am != null) Stream.am = am
  const w = boot({ ...V, extended })
  const key = w.key(sym, tf)
  w.store.subscribe(w.key(other, tf), () => {}, { session: w.session }); await w.run(600, 20)
  w.pf.prefetchBars([sym], tf, { urgent: true }); await w.run(300, 20)
  expect(w.store.peek(key)?.restSeen, 'NON-VACUITY: the server answered it before').toBe(true)
  const first = roll - ask - Math.max(0, ...sweep)
  vi.setSystemTime(first - 2600); await w.run(2600, 20)
  let left = Math.max(0, ...sweep)
  for (const s of sweep) { await w.run(left - s, lat); left = s; w.pf.tailAhead(name(), tf, { lane, priority: 'urgent' }) }
  await w.run(left, lat)
  const log = []
  const t0 = Date.now()
  w.pf.tailAhead(sym, tf, { lane, priority: 'urgent' })
  await w.run(roll + pressAt - Date.now(), lat)
  const atPress = { ...faults(w, key, tf), displayable: !!w.pf.peekDisplayable(sym, tf), dev: w.store.peek(key)?.developing ? hhmm(w.store.peek(key).developing.t) + ' ' + w.store.peek(key).developing.src : null }
  // the switch: its own prepare decides when it paints; then the chart is on the key
  const p0 = Date.now()
  let painted = null
  w.pf.prepareForDisplay(sym, tf, {}).then(() => { painted ??= { after: Date.now() - p0, ...faults(w, key, tf) } }, (e) => { painted ??= { after: Date.now() - p0, error: String(e?.message || e) } })
  let off = null, wrongFor = 0, missingFor = 0, lacksFor = 0, staleFor = 0, oldFor = 0
  await w.run(watch, lat, () => {
    if (!painted) return
    off ??= w.store.subscribe(key, () => {}, { session: w.session })
    const f = faults(w, key, tf)
    if (f.wrong.length) wrongFor += 10
    if (f.missing.length) missingFor += 10
    if (f.lacks.length) lacksFor += 10
    if (f.stale) staleFor += 10
    if (f.old) oldFor += 10
  })
  const mine = Stream.all.filter((e) => e.url.includes(`${sym}:${tf}`))
  const streamAt = mine[0]?.up != null ? mine[0].up - roll : null
  off?.(); w.store.dispose?.()
  return { asks: asksOf(w, sym, p0), atPress, painted, wrongFor, missingFor, lacksFor, staleFor, oldFor, askedAt: t0 - roll, streamAt, log }
}

/** The same for a ROW AHEAD (createNeighborHold): its urgent warm and its ahead pair told at R - ask; the arrow key at R + press. */
export async function arrow(V, { tf = '1', roll, ask = 300, lat = 60, rtt = 100, press: pressAt = 1300, visitedAgo = 80_000, watch = 3000 }) {
  const sym = name(), other = name()
  vi.setSystemTime(roll - visitedAgo)
  Stream.rtt = rtt
  const w = boot({ ...V })
  const key = w.key(sym, tf)
  w.store.subscribe(w.key(other, tf), () => {}, { session: w.session }); await w.run(600, 20)
  w.pf.prefetchBars([sym], tf, { urgent: true }); await w.run(300, 20)
  vi.setSystemTime(roll - ask - 2600); await w.run(2600, 20)
  const un = w.store.watchLive(key)
  w.pf.prefetchBars([sym], tf, { urgent: true })
  await w.run(roll + pressAt - Date.now(), lat)
  const atPress = { ...faults(w, key, tf), displayable: !!w.pf.peekDisplayable(sym, tf) }
  const p0 = Date.now()
  let painted = null, off = null, wrongFor = 0, missingFor = 0, lacksFor = 0, staleFor = 0, oldFor = 0
  w.pf.prepareForDisplay(sym, tf, {}).then(() => { painted ??= { after: Date.now() - p0, ...faults(w, key, tf) } }, (e) => { painted ??= { after: Date.now() - p0, error: String(e?.message || e) } })
  await w.run(watch, lat, () => { if (!painted) return; off ??= w.store.subscribe(key, () => {}, { session: w.session }); const f = faults(w, key, tf); if (f.wrong.length) wrongFor += 10; if (f.missing.length) missingFor += 10; if (f.lacks.length) lacksFor += 10; if (f.stale) staleFor += 10; if (f.old) oldFor += 10 })
  const mine = Stream.all.filter((e) => e.url.includes(`${sym}:${tf}`))
  un?.(); off?.(); w.store.dispose?.()
  return { asks: asksOf(w, sym, p0), atPress, painted, wrongFor, missingFor, lacksFor, staleFor, oldFor, streamAt: mine[0]?.up != null ? mine[0].up - roll : null, ...(V.trace ? { asks: w.log.filter((l) => l.url.startsWith(sym)).map((l) => ({ at: l.at - roll, landed: l.landed == null ? null : l.landed - roll, url: l.url })), streams: Stream.all.filter((e) => e.url.includes(`${sym}:${tf}`)).map((e) => ({ at: e.at - roll, up: e.up == null ? null : e.up - roll, url: e.url.slice(0, 160) })) } : {}) }
}

/** F1: a chart the member flicked past in the minute before the roll (left with a candle the TRADE FEED opened, before the stream's first
 *  frame), then rested on again: its early stream comes before the roll, the press after it. */
export async function flicked(V, { roll, lat = 60, rtt = 100, back = 50_000, stay = 130, ask = 300, press: pressAt = 600, am = 1200, watch = 3000 }) {
  const sym = name(), tf = '1'
  vi.setSystemTime(roll - 80_000); Stream.rtt = rtt; Stream.am = am
  let quiet = false
  const w = boot({ ...V, noDev: () => quiet })
  const key = w.key(sym, tf)
  w.store.subscribe(w.key(name(), tf), () => {}, { session: w.session }); await w.run(600, 20)
  vi.setSystemTime(roll - back); quiet = true
  const off0 = w.store.subscribe(key, () => {}, { session: w.session })
  await w.run(stay - 20, 40)
  w.candle.tick(sym, 10.15, Date.now()); await w.run(20, 40)
  const left = w.store.peek(key)
  off0(); quiet = false
  await w.run(1500, 40)
  vi.setSystemTime(roll - ask - 1500); await w.run(1500, 40)
  w.pf.tailAhead(sym, tf, { lane: 'hover', priority: 'urgent' })
  await w.run(roll + pressAt - Date.now(), lat)
  const atPress = { ...faults(w, key, tf), displayable: !!w.pf.peekDisplayable(sym, tf) }
  const p0 = Date.now()
  let painted = null, off = null, staleFor = 0, wrongFor = 0
  w.pf.prepareForDisplay(sym, tf, {}).then(() => { painted ??= { after: Date.now() - p0, ...faults(w, key, tf) } }, (e) => { painted ??= { after: Date.now() - p0, error: String(e?.message || e) } })
  await w.run(watch, lat, () => { if (!painted) return; off ??= w.store.subscribe(key, () => {}, { session: w.session }); const f = faults(w, key, tf); if (f.stale) staleFor += 10; if (f.wrong.length || f.missing.length || f.lacks.length) wrongFor += 10 })
  off?.(); w.store.dispose?.()
  return { left: left?.developing ? `${hhmm(left.developing.t)} ${left.developing.src}` : null, rowsTo: left?.bars?.length ? hhmm(left.bars.at(-1).t) : null, atPress, painted, staleFor, wrongFor }
}

/** S1: a name that trades every half minute or so is a ROW AHEAD (its push frames keep its copy); the pointer rests on it for a while and
 *  goes on to another row; a trade, the roll and the next trade fall in that time. Then the arrow key goes to it. */
export async function restedAhead(V, { roll, rest = 4000, leave = 1600, press: pressAt = 5000, lat = 60, rtt = 100, watch = 2500, pointer = true }) {
  const sym = name(), other = name(), tf = '1', S = { session: 'rth' }
  vi.setSystemTime(roll - 80_000); Stream.rtt = rtt; Stream.am = 700
  // (its first trade of the minute before the roll: 2 s before it; of the minute after it: 1 s after it; every other minute at once)
  Stream.lagOf = (x, t) => (x !== sym ? 100 : t * 1000 === roll - 60_000 ? 58_000 : t * 1000 === roll ? 1000 : 100)
  const w = boot({ ...V, noDev: () => Date.now() < roll - 2000 && Date.now() >= roll - 60_000 })
  const key = w.key(sym, tf)
  w.store.subscribe(w.key(other, tf), () => {}, S); await w.run(600, 20)
  vi.setSystemTime(roll - 40_000)
  const un = w.store.watchLive(key, S)
  w.pf.prefetchBars([sym], tf, { urgent: true }); await w.run(1500, lat)
  const held = w.store.peek(key), before = { rowsTo: held?.bars?.length ? hhmm(held.bars.at(-1).t) : null, dev: held?.developing ? hhmm(held.developing.t) : null }
  vi.setSystemTime(roll - rest - 500); await w.run(500, lat)
  const asks0 = w.server.calls?.length ?? 0
  if (pointer) w.pf.prefetchBarOnIntent(sym, tf)
  await w.run(rest + leave, lat)
  if (pointer) w.pf.prefetchBarOnIntent(name(), tf)                          // the pointer goes on to another row
  await w.run(pressAt - leave, lat)
  const s = w.store.peek(key)
  const atPress = { ...faults(w, key, tf), displayable: !!w.pf.peekDisplayable(sym, tf), dev: s?.developing ? `${hhmm(s.developing.t)} ${s.developing.src}` : null, rowsTo: hhmm(s.bars.at(-1).t), gap: s.liveGapFrom ?? null, status: s.status }
  const p0 = Date.now()
  let painted = null, off = null, badFor = 0
  w.pf.prepareForDisplay(sym, tf, {}).then(() => { painted ??= { after: Date.now() - p0, ...faults(w, key, tf) } }, (e) => { painted ??= { after: Date.now() - p0, error: String(e?.message || e) } })
  await w.run(watch, lat, () => { if (!painted) return; off ??= w.store.subscribe(key, () => {}, S); const f = faults(w, key, tf); if (f.missing.length || f.wrong.length || f.lacks.length) badFor += 10 })
  un?.(); off?.(); w.store.dispose?.(); Stream.lagOf = null
  return { before, atPress, painted, badFor, asks0 }
}

/**
 * A chart that is there already: on screen, or on a hidden board / layer shown at R + show with no prepare of its own (a kept board). `cut`: every
 * connection breaks at that moment (ms after the roll). Resolves how long its copy stood wrong, short or still: while it was on screen (`shown`),
 * and before (`hid`).
 */
export async function board(V, { tf = '1', roll, open = 400, lat = 100, rtt = 100, am = 700, hidden = false, show = null, cut = null, till = 6000, visited = true, extended = false }) {
  const sym = name(); Stream.rtt = rtt; Stream.am = am
  vi.setSystemTime(roll - 80_000)
  const w = boot({ ...V, extended })
  const key = w.key(sym, tf)
  if (visited) { w.pf.prefetchBars([sym], tf, { urgent: true }); await w.run(300, 20) }
  vi.setSystemTime(roll - open - 100); await w.run(100, 20)
  const sum = () => ({ wrong: 0, missing: 0, lacks: 0, stale: 0 }), shown = sum(), hid = sum()
  const un = w.store.subscribe(key, () => {}, { session: w.session, hidden })
  let vis = !hidden, wasCut = cut == null, atShow = null, first = null
  await w.run(open + till, lat, () => {
    const d = Date.now() - roll
    if (!wasCut && d >= cut) { wasCut = true; Stream.cut() }
    if (!vis && show != null && d >= show) { atShow = faults(w, key, tf); vis = true; un.setHidden(false); first = faults(w, key, tf) }
    const f = faults(w, key, tf), s = vis ? shown : hid
    if (f.wrong.length) s.wrong += 10
    if (f.missing.length) s.missing += 10
    if (f.lacks.length) s.lacks += 10
    if (f.stale) s.stale += 10
  })
  const end = faults(w, key, tf), dev = w.store.peek(key)?.developing
  un(); w.store.dispose?.()
  return { shown, hid, atShow, first, end, dev: dev ? `${hhmm(dev.t)} ${dev.src}` : null }
}
/** A row ahead of the arrow key for a while: its stream breaks at R + cut; the arrow key goes to it at R + press. */
export async function aheadCut(V, { tf = '1', roll, cut = -500, press: pressAt = 5000, lat = 60, rtt = 100, am = 200, watch = 2500 }) {
  const sym = name(), other = name(); Stream.rtt = rtt; Stream.am = am
  vi.setSystemTime(roll - 80_000)
  const w = boot({ ...V })
  const key = w.key(sym, tf)
  w.store.subscribe(w.key(other, tf), () => {}, { session: w.session }); await w.run(600, 20)
  const un = w.store.watchLive(key)
  w.pf.prefetchBars([sym], tf, { urgent: true }); await w.run(1500, 20)
  vi.setSystemTime(roll - 20_000); await w.run(20_000 + cut, lat)
  Stream.cut()
  await w.run(pressAt - cut, lat)
  const s = w.store.peek(key)
  const atPress = { ...faults(w, key, tf), displayable: !!w.pf.peekDisplayable(sym, tf), dev: s?.developing ? `${hhmm(s.developing.t)} ${s.developing.src}` : null, rowsTo: hhmm(s.bars.at(-1).t) }
  const p0 = Date.now()
  let painted = null, off = null
  const bad = { wrong: 0, missing: 0, lacks: 0, stale: 0 }
  w.pf.prepareForDisplay(sym, tf, {}).then(() => { painted ??= { after: Date.now() - p0, ...faults(w, key, tf) } }, (e) => { painted ??= { after: Date.now() - p0, error: String(e?.message || e) } })
  await w.run(watch, lat, () => { if (!painted) return; off ??= w.store.subscribe(key, () => {}, { session: w.session }); const f = faults(w, key, tf); for (const k of ['wrong', 'missing', 'lacks']) if (f[k].length) bad[k] += 10; if (f.stale) bad.stale += 10 })
  un?.(); off?.(); w.store.dispose?.()
  return { atPress, painted, bad }
}
