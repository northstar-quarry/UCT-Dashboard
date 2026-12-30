// REVIEW SCRATCH (never merged): one world of trades, seen through the stream and through /api/bars as production sends them, fed to several
// reducers in the same order. Which one shows an older price, or a wrong closed candle, and for how long?
import { keyOf } from './types'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { etUnix } from './__fixtures__/seededSeries'

export const rng = (seed) => { let a = (seed * 2654435761) >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const T = (min) => etUnix('2026-11-10', min)
const PLACES = { mid: 640, open: 570, close: 960, pre: 480, post: 1020 }

/** The events one page receives: [{ at, a: action, ctx }], in the order they arrive; and what the truth is. `just`: the edge sends the
 *  candle that closed at most 10 s ago first, on a connection to a name it mirrors. */
export function world(seed, tf, { bad = true, ticks = true, just = false } = {}) {
  const r = rng(seed), u = (a, b) => a + r() * (b - a), pick = (a) => a[Math.floor(r() * a.length)], chance = (p) => r() < p
  const place = pick(Object.keys(PLACES)), session = tf === '60' ? pick(['rth', 'eth']) : 'rth'
  const grid = tf === '60' ? (session === 'eth' ? 'eth-clock' : 'rth-tv') : 'eth-clock'
  const g = { grid }
  const start = (s) => bucketStartUnix(Math.floor(s), tf, g), end = (s) => bucketEndUnix(Math.floor(s), tf, g)
  // the page opens within 20 s after a minute's roll (half the time a roll of its own candle)
  const roll = chance(0.5) ? end(T(PLACES[place]) + Math.floor(u(-90, 90))) : Math.floor(T(PLACES[place]) / 60) * 60 + 60 * Math.floor(u(-4, 5))
  const mid = roll + u(-3, 20)
  const from = start(roll - 7 * 60), to = Math.floor(mid + 170)
  const liq = pick([1.5, 0.6, 0.15, 0.04])
  // ── the trades: ms, price (each one once), size; `bad`: a print the vendor's own minute leaves out
  const trades = []
  let p = 100, n = 0
  const halt = chance(0.1) ? [mid + u(-60, 60), mid + u(60, 140)] : null
  for (let s = from; s < to; s++) {
    if (halt && s >= halt[0] && s < halt[1]) continue
    for (let k = liq > 1 ? 1 + Math.floor(u(0, 3)) : chance(liq) ? 1 : 0; k > 0; k--) {
      p += u(-0.05, 0.05)
      const spike = bad && chance(0.01)
      trades.push({ ms: Math.floor(s * 1000 + u(0, 999)), p: Math.round((spike ? p * pick([1.04, 0.96]) : p) * 1000) / 1000 + (++n) * 1e-7, v: 1 + Math.floor(u(0, 200)), spike })
    }
  }
  trades.sort((a, b) => a.ms - b.ms)
  const asOf = new Map()                                       // price -> when it traded (a bad print: the trade before it)
  let good = null
  for (const x of trades) { if (!x.spike) good = x.ms; asOf.set(x.p, x.spike ? (good ?? x.ms) : x.ms) }
  const cb = (xs, t, dv = 0) => (xs.length ? { t, o: xs[0].p, h: Math.max(...xs.map((x) => x.p)), l: Math.min(...xs.map((x) => x.p)), c: xs.at(-1).p, v: Math.max(1, xs.reduce((q, x) => q + x.v, 0) + dv), last: xs.at(-1).ms } : null)
  // ── each minute: the vendor's own bar (no bad print; now and then another volume), when the stream has it, when the store has it
  const am = u(500, 1600)
  const minutes = new Map()
  const lagOwn = u(300, 2600), marketLag = u(850, 1200)
  for (let m = Math.floor(from / 60) * 60; m < to; m += 60) {
    const xs = trades.filter((x) => x.ms >= m * 1000 && x.ms < (m + 60) * 1000)
    if (!xs.length) continue
    const ok = xs.filter((x) => !x.spike)
    const own = cb(ok.length ? ok : xs, m, bad && chance(0.12) ? Math.round(u(-30, 30)) : 0)
    const at = (m + 60) * 1000 + am + u(-100, 200)
    minutes.set(m, { xs, own, amAt: at, storeAt: Math.max((m + 60) * 1000 + marketLag, at + lagOwn + u(0, 200)) })
  }
  const join = (xs, t) => { const a = xs.filter(Boolean); return a.length ? { t, o: a[0].o, h: Math.max(...a.map((x) => x.h)), l: Math.min(...a.map((x) => x.l)), c: a.at(-1).c, v: a.reduce((q, x) => q + x.v, 0), last: a.at(-1).last } : null }
  const minutesOf = (t) => { const out = []; for (let m = Math.floor(t / 60) * 60; m < end(t); m += 60) if (minutes.has(m)) out.push([m, minutes.get(m)]); return out }
  /** The stream's candle of `t` at `ms`; its server restarted at `restart` and lost the trades of the running minute before it. */
  const restart = chance(0.1) ? mid * 1000 + u(-60_000, 60_000) : null
  const streamed = (t, ms) => join(minutesOf(t).map(([m, x]) => {
    if (x.amAt <= ms) return x.own
    const lost = restart != null && ms >= restart && restart >= m * 1000 && restart < (m + 60) * 1000
    return cb(x.xs.filter((y) => y.ms <= ms && !(lost && y.ms < restart)), m)
  }), t)
  const stored = (t, ms) => join(minutesOf(t).filter(([, x]) => x.storeAt <= ms).map(([, x]) => x.own), t)
  const truths = new Map()
  const truth = (t) => { if (!truths.has(t)) truths.set(t, join(minutesOf(t).map(([, x]) => x.own), t)); return truths.get(t) }
  const strip = ({ last, ...b }) => b
  // ── what the stream's server sends, in its order: { ms, rev, t, bar, final }
  const sent = []
  let rev = 0, lastAt = -Infinity, seen = null
  const closed = new Set()
  const say = (ms, t, final) => { const b = streamed(t, ms); if (!b) return; rev = Math.max(rev + 1, Math.floor(ms)); sent.push({ ms, rev, t, final, bar: strip(b), trade: b.last }) }
  const moments = [...trades.map((x) => ({ ms: x.ms, k: 'trade' })), ...[...minutes].map(([m, x]) => ({ ms: x.amAt, k: 'am', m }))].sort((a, b) => a.ms - b.ms)
  let pending = null
  for (const { ms, k, m } of moments) {
    if (pending != null && ms >= pending) { say(pending, seen, false); lastAt = pending; pending = null }
    if (k === 'am') {
      const t = start(m), over = end(t) <= m + 60 || closed.has(t)
      if (over) { say(ms, t, true); closed.add(t) } else say(ms, t, false)
      continue
    }
    const t = start(ms / 1000)
    if (seen != null && t > seen) { pending = null; if (!closed.has(seen)) { say(ms, seen, true); closed.add(seen) } }
    if (t !== seen || ms - lastAt >= 100) { say(ms, t, false); lastAt = ms; pending = null } else pending ??= lastAt + 100
    seen = t
  }
  // ── the page: its copy (read a while ago, or none), its stream (connects, breaks, two at once on a regroup), its answers
  const out = []
  const put = (at, a, ctx = {}) => out.push({ at, a, ctx })
  const cold = chance(0.35), covered = !chance(0.1)
  let write = 0
  const open = mid * 1000
  const answer = (read, land) => {
    const now = Math.floor(read / 1000)
    const mineRows = []
    for (let t = start(from); t <= now; t = end(t)) { const b = stored(t, read); if (b) mineRows.push(b) }
    const newestMinute = [...minutes].filter(([, x]) => x.storeAt <= read).at(-1)
    const wrote = newestMinute ? newestMinute[1].storeAt : read - 60_000
    if (cold && !write && read > open - 5000) write = read
    const srev = Math.floor(Math.max(wrote, write))
    const market = Math.floor((read - marketLag) / 60_000) * 60
    const ownEnd = !newestMinute ? null : tf === '1' ? newestMinute[0] + 60 : bucketStartUnix(newestMinute[0], 5) + 300
    const quiet = Math.floor(read / 1000 - 30)
    const through = covered ? Math.min(market, ownEnd == null ? quiet : Math.max(ownEnd, quiet)) : null
    const cur = start(now)
    const dev = mineRows.at(-1)?.t === cur ? mineRows.pop() : null
    put(land, { type: 'rest-full', payload: { bars: mineRows.map(strip), contract: 1, grid, session, cache_key: `b1:SIM:${tf}:${grid}`, series_rev: srev, history_rev: 5, verified_through: through,
      tail_status: 'current', complete_through: null, developing: dev ? { ...strip(dev), rev: srev } : null } })
  }
  if (chance(0.7)) { const read = open - pick([20_000, 80_000, 200_000]); answer(read, read + 100) }
  const upAt = open + u(-400, 700)
  const breaks = chance(0.35) ? [[open + u(3000, 90_000)]] : []
  for (const b of breaks) b.push(b[0] + u(700, 9000))
  if (chance(0.15) && !breaks.length) breaks.push([open + 5000, to * 1000])                  // (it stays down)
  const mirrored = !chance(0.3)                                                             // (another page has the name open)
  const since = Math.floor(open)
  const ev = (x, more) => ({ type: x.final ? 'push-final' : 'push-bar', since, event: { ...x.bar, ...more, trade_ts: x.trade, ...(x.final ? { final: true } : {}) } })
  const connect = (a, b, lat) => {
    const before = sent.filter((x) => x.ms <= a)
    const held = new Map(); for (const x of before) held.set(x.t, x)
    const newest = before.length ? held.get(Math.max(...held.keys())) : null
    let at = a + 5
    if (newest) {
      const last = [...held.keys()].filter((t) => t < newest.t).sort((x, y) => x - y).at(-1)
      const shut = last != null ? held.get(last) : null
      if (just && mirrored && shut?.final && end(shut.t) * 1000 >= a - 10_000) { at = a + 14; put(at, ev(shut, {}), { live: true }) }
      at = a + 15
      put(at, ev(newest, mirrored ? {} : { rev: Math.max(newest.rev, Math.floor(a)) }), { live: true })
    }
    for (const x of sent) if (x.ms > a && x.ms < b) { at = Math.max(at + 0.01, x.ms + lat()); put(at, ev(x, { rev: x.rev }), { live: true }) }
  }
  const spans = []
  { let a = upAt; for (const [x, y] of breaks) { spans.push([a, x]); a = y } if (a < to * 1000) spans.push([a, to * 1000]) }
  const lats = (a, b) => { const q = rng(seed * 7 + Math.floor(a)); return () => a + q() * (b - a) }      // (the same with `just` and without)
  for (const [a, b] of spans) connect(a, b, lats(20, 90))
  if (chance(0.3)) { const a = open + u(2000, 60_000); if (spans.some(([x, y]) => a > x && a + 1500 < y)) connect(a, a + 1500, lats(40, 160)) }     // (two at once, a regroup)
  const isLive = (ms) => spans.some(([a, b]) => ms >= a && ms < b)
  // the answers: the ask of the press (sent up to 0.3 s before), the second ~1 s later, then every 30 s or the 3 s of Retry-After, now and then a slow one
  let ask = open + u(-300, 100)
  for (let i = 0; ask < (to - 20) * 1000 && i < 12; i++) { const lat = chance(0.06) ? u(900, 4000) : u(60, 400); answer(ask + lat * u(0.2, 0.7), ask + lat); ask += i === 0 ? (chance(0.8) ? 1000 : 3000) : i === 1 && chance(0.3) ? 3000 : 30_000 + u(0, 500) }
  for (const [, b] of breaks) if (b < to * 1000) { const lat = u(60, 400); answer(b + 1000 + lat / 2, b + 1000 + lat) }
  // the trade feed, while the stream is down
  if (ticks) for (const x of trades) if (x.ms > open && !isLive(x.ms) && !x.spike && chance(0.7)) put(x.ms + u(100, 400), { type: 'tick-fallback', event: { price: x.p, ts: x.ms } }, { live: false })
  // the end: an answer of everything, proven past the last candle, twice
  const z = to * 1000 + 100_000
  answer(z, z + 100); answer(z + 30_000, z + 30_100)
  out.sort((a, b) => a.at - b.at)
  return { events: out, asOf, truth, start, end, open, to, z, key: keyOf({ sym: 'SIM', tf, session }), info: { seed, tf, place, session, liq, cold, covered, mirrored, restart: restart != null, breaks: breaks.length, halt: !!halt, lagOwn: Math.round(lagOwn), openAfterRoll: Math.round((mid - roll) * 1000) }, isLive }
}

const FIELDS = ['o', 'h', 'l', 'c', 'v']
const same = (a, b) => !!a && !!b && FIELDS.every((k) => Math.abs(a[k] - b[k]) < 1e-9)
/** Runs one version over a world. `back`: ms the newest candle stood on an older price than one that had arrived; `wrong`: ms a closed candle
 *  differed from the truth (over 20% of its volume short: `short`) after some event had brought it right; `missing`: ms one was absent although
 *  one had brought it; `end`: what is wrong when the last answers are in. `hash`: the state's rows at the end. */
export function play(V, W) {
  let s = V.initialState(W.key, { nowMs: W.events[0].at })
  let best = null
  const brought = new Set()
  const x = { back: 0, wrong: 0, px: 0, short: 0, missing: 0, first: null, firstWrong: null, firstPx: null, end: [] }
  for (let i = 0; i < W.events.length; i++) {
    const { at, a, ctx } = W.events[i]
    s = V.reduce(s, { ...a, key: W.key }, { nowMs: Math.floor(at), streamLive: ctx.live === true || (ctx.live !== false && W.isLive(at)) })
    const p = a.payload
    const cs = p ? [...p.bars, ...(p.developing ? [p.developing] : [])] : a.type === 'tick-fallback' ? [{ t: W.start(a.event.ts / 1000), c: a.event.price }] : [a.event]
    for (const c of cs) {
      const ms = W.asOf.get(c.c)
      if (ms != null && (!best || ms > best.ms)) best = { ms, c: c.c }
      if (!brought.has(c.t) && W.end(c.t) * 1000 <= at && same(c, W.truth(c.t))) brought.add(c.t)
    }
    const next = Math.min(W.events[i + 1]?.at ?? at, W.to * 1000)
    const dt = Math.max(0, next - Math.max(at, W.open))
    if (!dt) continue
    const newest = s.developing ?? s.bars.at(-1)
    if (best && newest) {
      const ms = W.asOf.get(newest.c)
      if (ms != null && ms < best.ms - 1) { x.back += dt; x.first ??= { at: Math.round(at - W.open), type: a.type, shown: newest.c, src: newest.src, rev: newest.rev, v: newest.v, best: best.c, lag: best.ms - ms } }
    }
    let w = false, m = false, q = false, px = false
    for (const t of brought) {
      const b = s.bars.find((y) => y.t === t)
      if (!b) { if (s.bars.length && t > s.bars[0].t && s.developing?.t !== t) m = true } else if (!same(b, W.truth(t))) { w = true; if (b.v < 0.97 * W.truth(t).v) q = true; if (['o', 'h', 'l', 'c'].some((k) => Math.abs(b[k] - W.truth(t)[k]) > 1e-9)) { px = true; x.firstPx ??= { at: Math.round(at - W.open), type: a.type, src: b.src, rev: b.rev, held: FIELDS.map((k) => b[k]), truth: FIELDS.map((k) => W.truth(t)[k]) } } x.firstWrong ??= { at: Math.round(at - W.open), type: a.type, src: b.src, v: b.v, truth: W.truth(t).v, rev: b.rev } }
    }
    if (w) x.wrong += dt
    if (q) x.short += dt
    if (px) x.px += dt
    if (m) x.missing += dt
  }
  const last = W.events.at(-1).a.payload.bars
  for (const b of last) { const h = s.bars.find((y) => y.t === b.t); if (!same(h, b)) x.end.push({ t: b.t, held: h ? { src: h.src, rev: h.rev, v: h.v, c: h.c } : null, answer: { v: b.v, c: b.c } }) }
  return x
}
