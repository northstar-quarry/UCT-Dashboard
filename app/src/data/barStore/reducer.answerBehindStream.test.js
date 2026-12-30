// ⛔ (2026-12-30) A SERVER ANSWER THAT IS BEHIND THE LIVE STREAM NEVER TAKES THE PRICE BACK. /api/bars builds a candle from the minutes
// that have closed and are stored, so its price is up to a minute old; its `rev` is when the row was written: for a name nobody asked
// for lately, the moment of the request itself. The chart about to open is on the live stream before its answer lands now
// (prefetch.liveAhead), so the older price took the live one's place until the next trade (production: AVGO 60m after hours 4.5 s,
// META 5m and 60m in session 0.3 s; ANET 60m: the answer 160 shares under the newer rev, the stream 180), and a frame that had waited
// for the answer was refused as the older one. Which of the two is older is read from what they count (reducer `_answerBehind`).
//   AB1 (red first) the frame, then the answer: price, volume and the stream's word stand; a print only the answer has widens the range
//   AB2 (red first) the answer, then a frame written before it: it lands, and so do the next ones, a price tick in between or not
//   AB3 CONTROLS the answer counts more, or the same; the stream fell silent before the answer's proof; no proof; a daily candle; two
//       answers: `rev` decides, as before
//   AB4 (red first) the candle that just closed: an answer read before its last minute was stored never replaces the stream's, in
//       either order; proven past its end, `rev` decides as before
//   AB5 (red first) every order of a day's frames and answers, at production's times: no candle ever counts less than it did, and the
//       newest one always shows the newest price that has arrived
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const T = (min) => etUnix('2026-11-10', min)
const NOW = T(612) * 1000 + 20_000                           // 10:12:20 ET, inside the 10:10 5m candle
const ctx = { nowMs: NOW, streamLive: true }
const K5 = keyOf({ sym: 'SIM', tf: '5' })
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

const bar = (t, o = {}) => ({ t, o: 100, h: 101, l: 99, c: 100.5, v: 500, ...o })
/** An answer whose forming candle is `dev`, proven to the last closed minute. */
const answer = (dev, extra = {}) => ({ type: 'rest-full', payload: {
  bars: [bar(T(600)), bar(T(605))], contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock',
  series_rev: NOW, history_rev: 5, verified_through: T(612), tail_status: 'verified', complete_through: T(605),
  developing: dev && { ...bar(T(610)), ...dev }, ...extra } })
/** A frame of the running candle. */
const frame = (o, t = T(610)) => ({ type: 'push-bar', event: { t, o: 100, h: 101, l: 99, c: 100.9, v: 180, rev: NOW - 300, trade_ts: NOW - 400, ...o } })
const run = (...actions) => actions.reduce((s, a) => reduce(s, a, a.ctx ?? ctx), initialState(K5, ctx))
const OLD = answer({ c: 100.1, v: 90, rev: NOW - 60_000 }, { series_rev: NOW - 60_000, verified_through: T(611) })

describe('the forming candle', () => {
  it('AB1 (red first) the frame, then an answer that is behind it: price, volume and the stream\'s word stand, the range holds both', () => {
    const behind = answer({ c: 100.6, v: 160, h: 101.4, l: 98.8, rev: NOW })
    const s = run(OLD, frame({}), behind)
    expect(s.developing).toMatchObject({ t: T(610), c: 100.9, v: 180, h: 101.4, l: 98.8, src: 'push', rev: NOW - 300 })
    const again = reduce(s, answer({ c: 100.6, v: 160, rev: NOW + 50 }), ctx)          // ...and its next look the same
    expect(again.developing).toMatchObject({ c: 100.9, v: 180, src: 'push' })
    const next = reduce(again, frame({ c: 100.95, v: 181, rev: NOW - 100, trade_ts: NOW - 150 }), ctx)
    expect(next.developing).toMatchObject({ c: 100.95, v: 181, h: 101.4, l: 98.8 })
  })

  it('AB1b (red first) the same with a price tick on the live candle: its price stands', () => {
    const tick = { type: 'tick-fallback', event: { price: 100.97, ts: NOW - 200 }, ctx: { ...ctx, streamLive: false } }
    const s = run(OLD, frame({}), tick, answer({ c: 100.6, v: 160, rev: NOW }))
    expect(s.developing).toMatchObject({ c: 100.97, v: 180, src: 'push', ticked: true })
  })

  it('AB2 (red first) the answer, then a frame written before it and ahead of it: it lands, and so do the next ones', () => {
    const tick = { type: 'tick-fallback', event: { price: 100.62, ts: NOW - 350 }, ctx: { ...ctx, streamLive: false } }
    for (const between of [[], [tick]]) {
      const s = run(OLD, answer({ c: 100.6, v: 160, rev: NOW }), ...between, frame({}))
      expect(s.developing, String(between.length)).toMatchObject({ c: 100.9, v: 180 })
      const next = reduce(s, frame({ c: 100.95, v: 181, rev: NOW - 100, trade_ts: NOW - 150 }), ctx)
      expect(next.developing, String(between.length)).toMatchObject({ c: 100.95, v: 181 })
    }
  })

  it('AB3 CONTROL an answer that counts more, or as much, is the newer one: its price lands', () => {
    for (const v of [200, 180]) expect(run(OLD, frame({}), answer({ c: 100.6, v, rev: NOW })).developing, String(v)).toMatchObject({ c: 100.6, v, src: 'server' })
  })

  it('AB3b CONTROL a stream that fell silent before the moment the answer is proven to: the answer\'s price lands, whatever it counts', () => {
    const silent = { rev: T(612) * 1000 - 1, trade_ts: T(612) * 1000 - 100 }
    expect(run(OLD, frame(silent), answer({ c: 100.6, v: 160, rev: NOW })).developing.c).toBe(100.6)
    expect(run(OLD, answer({ c: 100.6, v: 160, rev: NOW }), frame(silent)).developing.c, 'and its old frame, late, is refused').toBe(100.6)
    const just = { ...silent, rev: T(612) * 1000 }
    expect(run(OLD, frame(just), answer({ c: 100.6, v: 160, rev: NOW })).developing.c, 'written at that very moment: ahead').toBe(100.9)
  })

  it('AB3c CONTROL without a proof, and for a daily candle, `rev` decides as before', () => {
    const bare = { verified_through: null }
    const old = answer({ c: 100.1, v: 90, rev: NOW - 60_000 }, { series_rev: NOW - 60_000, ...bare })
    expect(run(old, frame({}), answer({ c: 100.6, v: 160, rev: NOW }, bare)).developing.c).toBe(100.6)
    expect(run(old, answer({ c: 100.6, v: 160, rev: NOW }, bare), frame({})).developing.c).toBe(100.6)
    const KD = keyOf({ sym: 'SIM', tf: 'D' }), day = (d, o) => ({ ...bar(d), ...o })
    const daily = (dev) => ({ type: 'rest-full', payload: { bars: [day('2026-11-09')], contract: 1, series_rev: NOW, history_rev: 5, verified_through: T(612), tail_status: 'verified', complete_through: null, developing: day('2026-11-10', dev) } })
    const live = { type: 'push-bar', event: { t: '2026-11-10', o: 100, h: 101, l: 99, c: 100.9, v: 180, rev: NOW - 300 } }
    const d = [live, daily({ c: 100.6, v: 160, rev: NOW })].reduce((s, a) => reduce(s, a, ctx), initialState(KD, ctx))
    expect(d.developing).toMatchObject({ c: 100.6 })
  })

  it('AB3d CONTROL a frame written before the answer that counts no more than it is refused; one answer against another goes by `rev`', () => {
    for (const v of [159, 160]) expect(run(OLD, answer({ c: 100.6, v: 160, rev: NOW }), frame({ v })).developing, String(v)).toMatchObject({ c: 100.6, v: 160 })
    expect(run(OLD, answer({ c: 100.6, v: 160, rev: NOW }), answer({ c: 100.4, v: 150, rev: NOW + 1 })).developing.c).toBe(100.4)
    const s = run(OLD, frame({}))
    expect(reduce(s, answer({ c: 100.6, v: 160, h: 109, rev: NOW - 400 }), ctx).developing, 'an answer older by `rev` too changes nothing').toEqual(s.developing)
  })
})

describe('the candle that just closed', () => {
  // the 10:05 candle ended at 10:10:00; the store had its last minute only later
  const roll = T(610) * 1000
  const at = (ms) => ({ nowMs: roll + ms, streamLive: true })
  const final = { type: 'push-final', event: { t: T(605), o: 100, h: 101, l: 99, c: 100.9, v: 500, rev: roll + 200, final: true }, ctx: at(300) }
  const asked = (row, through, o = {}) => ({ type: 'rest-full', ctx: at(o.at ?? 700), payload: {
    bars: row ? [bar(T(600)), bar(T(605), row)] : [bar(T(600))], contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock',
    series_rev: roll + (o.rev ?? 600), history_rev: 5, verified_through: through, tail_status: 'verified', complete_through: T(605), developing: o.dev ?? null } })
  const before = asked(null, T(608), { rev: -90_000, at: -80_000, dev: { ...bar(T(605)), c: 100.1, v: 300, rev: roll - 90_000 } })
  const row = (s) => s.bars.find((b) => b.t === T(605))
  const short = { c: 100.4, v: 450 }

  it('AB4 (red first) an answer read before its last minute was stored never replaces it, whichever came first', () => {
    expect(row(run(before, final, asked(short, T(609))))).toMatchObject({ c: 100.9, v: 500, src: 'final' })
    expect(row(run(before, asked(short, T(609)), final))).toMatchObject({ c: 100.9, v: 500, src: 'final' })
    expect(row(run(before, final, asked(short, null))), 'an answer that proves nothing: the newest proof held').toMatchObject({ c: 100.9, v: 500 })
  })

  it('AB4b (red first) the same for a candle the stream\'s next one closed, and for one this very answer closes', () => {
    const running = { type: 'push-bar', event: { t: T(605), o: 100, h: 101, l: 99, c: 100.8, v: 490, rev: roll - 200, trade_ts: roll - 300 }, ctx: at(-150) }
    const next = { type: 'push-bar', event: { t: T(610), o: 100.8, h: 101, l: 100, c: 100.95, v: 5, rev: roll + 400, trade_ts: roll + 350 }, ctx: at(450) }
    expect(row(run(before, running, next, asked(short, T(609))))).toMatchObject({ c: 100.8, v: 490 })
    expect(row(run(before, running, asked(short, T(609), { dev: { ...bar(T(610)), v: 3, rev: roll + 600 } })))).toMatchObject({ c: 100.8, v: 490 })
  })

  it('AB4c CONTROL proven past its end `rev` decides, as before; so it does where neither side is proven', () => {
    const corrected = { c: 100.85, v: 498 }
    expect(row(run(before, final, asked(corrected, T(610), { rev: 2500, at: 2600 })))).toMatchObject({ c: 100.85, v: 498 })
    expect(row(run(before, asked(corrected, T(610), { rev: 2500, at: 2600 }), final))).toMatchObject({ c: 100.85, v: 498 })
    const nothing = (a) => ({ ...a, payload: { ...a.payload, verified_through: null } })
    expect(row(run(nothing(before), final, nothing(asked(short, null))))).toMatchObject({ c: 100.4, v: 450 })
    const more = { c: 100.7, v: 510 }
    expect(row(run(before, final, asked(more, T(609)))), 'an answer that counts more').toMatchObject(more)
  })
})

describe('AB5 (red first) every order of frames and answers, at production\'s times', () => {
  const rng = (seed) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 } }
  it.each(['1', '5', '60'])('no candle ever counts less than it did, and the newest shows the newest price there is: %sm', (tf) => {
    const key = keyOf({ sym: 'SIM', tf }), size = Number(tf) * 60, bad = []
    const start = T({ 1: 600, 5: 603, 60: 628 }[tf])           // (a roll of each within its four minutes)
    const bucket = (sec) => sec - ((sec - T(570)) % size)
    let taken = 0
    for (let seed = 1; seed <= 100; seed++) {
      const rnd = rng(seed * 7919 + size), pick = (a, b) => a + rnd() * (b - a)
      // the trades, one or none a second, from the open on
      const trades = []
      for (let s = T(570); s < start + 240; s++) if (rnd() < 0.7) trades.push({ s, p: Math.round((100 + 3 * Math.sin(s / 90) + rnd()) * 100) / 100, v: 1 + Math.floor(rnd() * 9) })
      /** The candle of `t` by the trades before `until` (s). */
      const candle = (t, until) => {
        const x = trades.filter((r) => r.s >= t && r.s < Math.min(t + size, until))
        return x.length ? { t, o: x[0].p, h: Math.max(...x.map((r) => r.p)), l: Math.min(...x.map((r) => r.p)), c: x.at(-1).p, v: x.reduce((n, r) => n + r.v, 0) } : null
      }
      const events = []
      // the stream: from `on`, the running candle about every second, a candle's final 0.2 s after its end; in order
      const on = start + pick(-30, 30)
      let lands = 0
      const say = (ms, e) => { lands = Math.max(lands + 1, ms + pick(20, 120)); events.push({ at: lands, e }) }
      for (let ms = Math.round(on * 1000); ms < (start + 200) * 1000; ms += Math.round(pick(400, 1600))) {
        const t = bucket(Math.floor(ms / 1000)), shut = bucket(Math.floor(ms / 1000) - 2)
        if (shut < t && ms - t * 1000 > 200 && !events.some((x) => x.shut === shut) && shut >= bucket(on)) {
          say(t * 1000 + 200, { type: 'push-final', event: { ...candle(shut, t), rev: t * 1000 + 200, final: true } }); events.at(-1).shut = shut
        }
        const c = candle(t, ms / 1000)
        if (c) say(ms, { type: 'push-bar', event: { ...c, rev: ms } })
      }
      // the answers: the minutes stored (1.4 .. 4.2 s after they closed), under the rev of the last write or of the ask itself
      const lag = pick(1.4, 4.2)
      let asked = on * 1000 + pick(-1500, 1500)
      for (let n = 0; n < 8; n++, asked += pick(200, 40_000)) {
        const through = Math.floor((asked / 1000 - lag) / 60) * 60, now = Math.floor(asked / 1000)
        const rev = Math.round(rnd() < 0.5 ? asked : (through + lag) * 1000)
        const rows = []
        for (let t = T(570); t <= bucket(now); t += size) { const c = candle(t, through); if (c) rows.push(c) }
        const dev = rows.at(-1)?.t === bucket(now) ? rows.at(-1) : null
        const sealed = rows.filter((r) => r.t + size <= through - 45).at(-1)
        events.push({ at: asked + pick(60, 900), e: { type: 'rest-full', payload: { bars: dev ? rows.slice(0, -1) : rows, contract: 1, grid: tf === '60' ? 'rth-tv' : 'eth-clock', session: 'rth', cache_key: `b1:SIM:${tf}`,
          series_rev: rev, history_rev: 5, verified_through: through, tail_status: 'verified', complete_through: sealed ? sealed.t + size : null, developing: dev ? { ...dev, rev } : null } } })
      }
      events.sort((a, b) => a.at - b.at)
      let s = initialState(key, { nowMs: events[0].at }), best = null
      const counted = new Map()
      for (const { at, e } of events) {
        s = reduce(s, { ...e, key }, { nowMs: at, streamLive: true })
        const f = e.type === 'rest-full' ? (e.payload.developing ?? e.payload.bars.at(-1)) : e.event
        if (f && (!best || f.t > best.t || (f.t === best.t && f.v > best.v))) best = { t: f.t, o: f.o, h: f.h, l: f.l, c: f.c, v: f.v }
        const newest = s.developing ?? s.bars.at(-1)
        if (!best || !newest) continue
        if (Object.keys(best).some((k) => newest[k] !== best[k])) { bad.push([seed, 'price', e.type, best, { t: newest.t, o: newest.o, h: newest.h, l: newest.l, c: newest.c, v: newest.v }]); break }
        const less = [...s.bars, ...(s.developing ? [s.developing] : [])].find((b) => b.v < (counted.get(b.t) ?? 0))
        if (less) { bad.push([seed, 'less', e.type, less.t, less.v, counted.get(less.t)]); break }
        for (const b of [...s.bars, ...(s.developing ? [s.developing] : [])]) counted.set(b.t, b.v)
        if (e.type !== 'rest-full' && s.developing?.v === f.v) taken++
      }
    }
    expect(taken, 'NON-VACUITY: frames land').toBeGreaterThan(5000)
    expect(bad.slice(0, 3)).toEqual([])
  })
})
