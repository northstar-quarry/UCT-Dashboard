// ⛔⛔ (2026-12-10, the market-hours sweeps: about ten charts in 1,800) AN ANSWER THAT LACKS TODAY'S CANDLES DOES NOT TAKE THEM
// AWAY. NPFD 5m lost its seven, NPKI 1m its whole session, SXC 60m its one, at the first server answer, and got them back at a
// later one. Synthetic prices. The reducer alone (persist's half: persist.keptBars.test.js).
//   K1 NPFD (5m, 7 bars): the branches that deleted them, one by one: a risen history, an unproven basis
//   K2 NPKI (1m, the whole session): the same
//   K3 SXC (60m): the device's forming bar, its stamp past the bar's start; CONTROL a stamp that is not
//   K4 the server wins on PROOF, at a later answer: complete_through or verified_through past the bar's end, and it still lacks
//      it; CONTROL an `unverified` answer proves nothing, nor does a proof short of the end, nor a delta that did not ask
//   K5 the server's own bar for the bucket replaces the kept one, and the entry is whole again
//   K6 CONTROL replaced as today: a split (no shared close agrees), another basis, no shared bar; bars nothing proved; D
//   K7 CONTROL no false alarm: after-hours bars under a regular-hours answer, an empty since= answer, a bar inside the range
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION, STATUS, DEV_SRC } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const TUE = '2026-11-17', WED = '2026-11-18'
const at = (day, m) => etUnix(day, m)
const hm = (h, m) => h * 60 + m
const NOW = (at(WED, hm(10, 46)) + 10) * 1000
const ctx = { nowMs: NOW, streamLive: true }
const px = (t, k = 1) => { const i = (t / 60) % 37; return { o: (100 + i) * k, h: (101.5 + i) * k, l: (99 + i) * k, c: (100.5 + i) * k, v: 100 + i } }
const row = (t, k = 1, over = {}) => ({ t, ...px(t, k), ...over })
const run = (day, from, to, step) => { const o = []; for (let m = from; m <= to; m += step) o.push(row(at(day, m))); return o }
const ENV = { contract: 1, grid: 'eth-clock', session: 'rth', series_rev: 1000, tail_status: 'unverified', developing: null }

/** a saved copy: yesterday and today's `mins`, the server's proof through the newest */
function saved(tf, mins, { vt = at(WED, hm(10, 45)) + 30, hist = 5, over = {} } = {}) {
  const K = keyOf({ sym: 'THIN', tf })
  const yest = run(TUE, hm(9, 30), hm(15, 55), Number(tf))
  const today = mins.map((m) => row(at(WED, m)))
  const s = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { sym: 'THIN', bars: [...yest, ...today], cache_key: `b1:THIN:${tf}:eth-clock`, history_rev: hist,
    series_rev: 900, verified_through: vt, saved_at: NOW - 5000, ...over } }, ctx)
  expect(s.restSeen).toBe(false)
  return { s, K, yest, today }
}
const full = (tf, bars, over = {}) => ({ type: ACTION.REST_FULL, neverShrink: true, payload: { ticker: 'THIN', tf, bars, ...ENV, cache_key: `b1:THIN:${tf}:eth-clock`, history_rev: 5, ...over } })
const delta = (tf, bars, since, over = {}) => ({ type: ACTION.REST_DELTA, payload: { ticker: 'THIN', tf, bars, since, ...ENV, cache_key: `b1:THIN:${tf}:eth-clock`, history_rev: 5, series_rev: 1100, ...over } })
const todays = (s) => s.bars.filter((b) => b.t >= at(WED, 0)).map((b) => b.t)

const NPFD = [hm(9, 35), hm(9, 40), hm(9, 50), hm(10, 5), hm(10, 15), hm(10, 20), hm(10, 40)]
const NPKI = Array.from({ length: 29 }, (_, i) => hm(9, 30) + i)

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

// the same closes, with highs and lows that differ bar by bar, as a thin name's live and stored minutes do: the basis is not
// proved, and an answer that names its own drops every row of the copy
const uneven = (bars) => bars.map((b, i) => ({ ...b, o: b.o * (1 + (i % 5) * 0.004), h: b.h * (1.01 + (i % 3) * 0.02), l: b.l * (1 - (i % 4) * 0.02), c: i % 6 === 0 ? b.c : b.c * 1.02 }))
const BRANCHES = [
  ['a risen history (the answer replaces the copy)', (tf, yest) => full(tf, yest, { history_rev: 6 })],
  ['an unproven basis (every row of the copy goes)', (tf, yest) => full(tf, uneven(yest), { adj_basis: 'a2' })],
]
for (const [name, tf, mins] of [['K1 NPFD 5m, seven bars', '5', NPFD], ['K2 NPKI 1m, the whole session', '1', NPKI]]) {
  describe(name, () => {
    for (const [why, answer] of BRANCHES) {
      it(`kept under ${why}, as local rows, UPDATING`, () => {
        const w = saved(tf, mins)
        const s = reduce(w.s, answer(tf, w.yest), ctx)
        expect(s.restSeen, 'the answer is applied').toBe(true)
        expect(todays(s)).toEqual(w.today.map((b) => b.t))
        expect(s.bars.filter((b) => b.t >= at(WED, 0)).map((b) => [b.src, b.c])).toEqual(w.today.map((b) => ['local', b.c]))
        expect(s.keptFrom).toBe(w.today[0].t)
        expect(s.status).toBe(STATUS.UPDATING)
      })
    }
    it('kept under a plain answer (no branch deletes them), and marked', () => {
      const w = saved(tf, mins)
      const s = reduce(w.s, full(tf, w.yest), ctx)
      expect(todays(s)).toEqual(w.today.map((b) => b.t))
      expect([s.keptFrom, s.status]).toEqual([w.today[0].t, STATUS.UPDATING])
    })
  })
}

describe('K3 SXC 60m: the device\'s forming bar', () => {
  const K = keyOf({ sym: 'THIN', tf: '60' })
  const yest = run(TUE, hm(9, 30), hm(15, 30), 60)
  const device = (through) => reduce(initialState(K, ctx), { type: ACTION.DEVICE_HIT, payload: { sym: 'THIN', bars: [...yest, row(at(WED, hm(10, 30)))], saved_at: NOW, forming_t: at(WED, hm(10, 30)), through } }, ctx)
  const ans = (over = {}) => full('60', yest, { grid: 'rth-tv', cache_key: 'b1:THIN:60:rth-tv', tail_status: 'current', ...over })
  it('kept: the device is complete past its start', () => {
    const s0 = device(at(WED, hm(10, 45)))
    expect(s0.developing?.src, 'NON-VACUITY').toBe(DEV_SRC.LOCAL)
    const s = reduce(s0, ans(), ctx)
    expect(s.developing?.t).toBe(at(WED, hm(10, 30)))
    expect(s.developing.src).toBe(DEV_SRC.LOCAL)
    expect([s.keptFrom, s.status]).toEqual([at(WED, hm(10, 30)), STATUS.UPDATING])
  })
  it('an older forming bar of the answer becomes a closed row, never dropped for the kept one', () => {
    const w = saved('5', NPFD)
    const t40 = at(WED, hm(10, 40)), t45 = at(WED, hm(10, 45))
    const s1 = reduce(w.s, full('5', [...w.yest, ...w.today], { developing: row(t45) }), ctx)
    expect(s1.developing?.t, 'NON-VACUITY').toBe(t45)
    const a = full('5', [...w.yest, ...w.today.slice(0, -1)], { history_rev: 6, series_rev: 1001, developing: row(t40) })
    const s2 = reduce(s1, a, ctx)
    expect([s2.developing?.t, s2.developing?.src]).toEqual([t45, DEV_SRC.LOCAL])
    expect(todays(s2)).toContain(t40)
    expect(reduce(s2, a, ctx)).toBe(s2)
  })
  it('a live forming bar stays live: the next answer for it never brings its high down', () => {
    const w = saved('5', NPFD)
    const t = at(WED, hm(10, 45))
    const push = (over, rev) => ({ type: ACTION.PUSH_BAR, event: { sym: 'THIN', tf: '5', bar: { t: t * 1000, ...px(t), ...over }, rev } })
    const hi = px(t).h + 5
    let s = reduce(w.s, full('5', [...w.yest, ...w.today]), ctx)
    s = reduce(s, push({ h: hi, v: 500 }, 3000), ctx)
    expect([s.developing?.t, s.developing?.src, s.developing?.h], 'NON-VACUITY').toEqual([t, DEV_SRC.PUSH, hi])
    const a = full('5', [...w.yest, ...w.today], { history_rev: 6, series_rev: 1001 })
    s = reduce(s, a, ctx)
    expect([s.developing?.t, s.developing?.src]).toEqual([t, DEV_SRC.PUSH])
    expect(reduce(s, a, ctx)).toBe(s)
    s = reduce(s, full('5', [...w.yest, ...w.today], { history_rev: 6, series_rev: 2000, developing: { ...row(t), v: 120 } }), ctx)
    s = reduce(s, push({ v: 520 }, 2500), ctx)
    expect(s.developing?.h).toBe(hi)
  })
  it('a forming bar an earlier answer brought: the next answer for it, and the frame after, never bring its high down', () => {
    const w = saved('5', NPFD)
    const t = at(WED, hm(10, 45))
    const hi = px(t).h + 5
    let s = reduce(w.s, full('5', [...w.yest, ...w.today], { developing: row(t, 1, { h: hi, v: 500 }) }), ctx)
    s = reduce(s, full('5', [...w.yest, ...w.today], { history_rev: 6, series_rev: 1001 }), ctx)
    expect([s.developing?.t, s.developing?.src, s.developing?.h], 'NON-VACUITY: kept').toEqual([t, DEV_SRC.LOCAL, hi])
    s = reduce(s, full('5', [...w.yest, ...w.today], { history_rev: 6, series_rev: 2000, developing: row(t, 1, { v: 120 }) }), ctx)
    expect(s.developing?.h).toBe(hi)
    s = reduce(s, { type: ACTION.PUSH_BAR, event: { sym: 'THIN', tf: '5', bar: { ...row(t, 1, { v: 520 }), t: t * 1000 }, rev: 2500 } }, ctx)
    expect(s.developing?.h).toBe(hi)
  })
  for (const [tf, t] of [['D', '2026-11-18'], ['W', '2026-11-20'], ['M', '2026-11-30']]) {
    it(`CONTROL ${tf}: a saved bad wick, corrected since, goes at the server's next answer; it is not kept to the end of the ${tf}`, () => {
      const K = keyOf({ sym: 'THIN', tf })
      const b = (h, over = {}) => ({ t, o: 100, h, l: 99, c: 101, v: 500, ...over })
      const ans = (rev) => ({ type: ACTION.REST_FULL, payload: { ticker: 'THIN', tf, contract: 1, cache_key: `b1:THIN:${tf}:plain`, history_rev: 5, series_rev: rev, tail_status: 'current',
        bars: [{ t: '2026-10-30', o: 90, h: 95, l: 89, c: 94, v: 900 }], developing: b(102, { v: 510 }) } })
      let s = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { sym: 'THIN', bars: [{ t: '2026-10-30', o: 90, h: 95, l: 89, c: 94, v: 900 }, b(150)],
        cache_key: `b1:THIN:${tf}:plain`, history_rev: 5, saved_at: NOW - 60000 } }, ctx)
      expect([s.developing?.src, s.developing?.h], 'NON-VACUITY: the saved wick').toEqual([DEV_SRC.LOCAL, 150])
      s = reduce(s, ans(1000), ctx)
      expect(s.developing?.h, 'NON-VACUITY: the first answer, not proved past the save, still shows it').toBe(150)
      s = reduce(s, ans(2000), ctx)
      expect(s.developing?.h).toBe(102)
    })
  }
  it('CONTROL the stamp holds no minute of it, or there is none: it goes, as today', () => {
    for (const through of [at(WED, hm(10, 30)), null]) {
      const s = reduce(device(through), ans(), ctx)
      expect([s.developing, s.keptFrom ?? null]).toEqual([null, null])
    }
  })
  it('an `unverified` answer: kept whatever the stamp; CONTROL a killed copy loses it', () => {
    const s0 = device(at(WED, hm(10, 30)))
    expect(reduce(s0, ans({ tail_status: 'unverified' }), ctx).developing?.t).toBe(at(WED, hm(10, 30)))
    const killed = reduce(s0, { type: ACTION.DEVICE_KILLED }, ctx)
    expect(reduce(killed, ans({ tail_status: 'unverified' }), ctx).developing).toBe(null)
  })
})

describe('K4 the server wins on proof', () => {
  const start = () => { const w = saved('5', NPFD); return { ...w, s: reduce(w.s, full('5', w.yest), ctx) } }
  // (a later answer says what it proves: `current` or `verified`)
  const SAYS = { tail_status: 'current' }
  const from = at(WED, hm(9, 35))
  it('a later answer whose complete_through, or verified_through, passes a bar\'s end and still lacks it', () => {
    for (const over of [{ ...SAYS, complete_through: at(WED, hm(10, 46)) }, { tail_status: 'verified', verified_through: at(WED, hm(10, 46)) }]) {
      const w = start()
      const s = reduce(w.s, delta('5', [], from, over), ctx)
      expect(todays(s), JSON.stringify(over)).toEqual([])
      expect(s.keptFrom ?? null).toBe(null)
      expect(s.status).not.toBe(STATUS.PROVISIONAL)
    }
  })
  it('only the bars its proof passes', () => {
    const w = saved('5', NPFD, { vt: null })
    w.s = reduce(w.s, full('5', w.yest), ctx)
    expect(todays(w.s).length, 'NON-VACUITY').toBe(7)
    const s = reduce(w.s, delta('5', [], from, { tail_status: 'verified', verified_through: at(WED, hm(10, 30)) }), ctx)
    expect(todays(s)).toEqual([at(WED, hm(10, 40))])
    expect(s.keptFrom).toBe(at(WED, hm(10, 40)))
  })
  it('the same answer again changes nothing, whichever branch deleted them', () => {
    for (const [why, answer] of BRANCHES) {
      const w = saved('5', NPFD)
      const a = answer('5', w.yest)
      const s1 = reduce(w.s, a, ctx)
      expect(reduce(s1, a, ctx), why).toBe(s1)
      // ...and for live bars the copy's own proof does not reach
      const live = reduce(saved('5', NPFD, { vt: at(WED, hm(9, 45)) }).s, { type: ACTION.PUSH_FINAL, event: { sym: 'THIN', ...row(at(WED, hm(10, 40))), rev: 5000 } }, ctx)
      const verified = { ...a, payload: { ...a.payload, tail_status: 'current' } }
      const l1 = reduce(live, verified, ctx)
      expect(todays(l1), why).toContain(at(WED, hm(10, 40)))
      expect(reduce(l1, verified, ctx), why).toBe(l1)
    }
  })
  it('...nor where no shared bar vouches for the prices: what the merge leaves is marked the first time', () => {
    const w = saved('5', NPFD)
    const a = full('5', run('2026-11-16', hm(9, 30), hm(15, 55), 5), { tail_status: 'current' })
    const s1 = reduce(w.s, a, ctx)
    expect(todays(s1), 'NON-VACUITY: the merge leaves them').toEqual(w.today.map((b) => b.t))
    expect(s1.status).toBe(STATUS.UPDATING)
    expect(reduce(s1, a, ctx)).toBe(s1)
  })
  it('a bar kept above an earlier answer stays proved, though nothing else vouches for it', () => {
    const w = saved('5', NPFD, { vt: null })   // (no stamp: kept only because the first answer says it is not sure)
    const s1 = reduce(w.s, full('5', uneven(w.yest), { adj_basis: 'a2' }), ctx)
    expect(todays(s1), 'NON-VACUITY').toEqual(w.today.map((b) => b.t))
    // a sure answer, its proof short of them, that drops every row of the copy again (its basis is not proved)
    const s2 = reduce(s1, full('5', uneven(w.yest), { adj_basis: 'a2', series_rev: 1100, tail_status: 'current', complete_through: w.yest.at(-1).t + 300 }), ctx)
    expect(todays(s2)).toEqual(w.today.map((b) => b.t))
  })
  it('CONTROL the same answer again is no new proof', () => {
    // (on the branch that deletes them each time it is applied: the plain one is a no-op before the rule is read)
    const u = saved('5', NPFD)
    const ua = full('5', uneven(u.yest), { adj_basis: 'a2', tail_status: 'verified', verified_through: at(WED, hm(10, 46)) })
    const u1 = reduce(u.s, ua, ctx)
    expect(todays(u1)).toEqual(u.today.map((b) => b.t))
    expect(todays(reduce(u1, ua, ctx))).toEqual(u.today.map((b) => b.t))
    const w = saved('5', NPFD)
    const a = full('5', w.yest, { tail_status: 'verified', verified_through: at(WED, hm(10, 46)) })
    const s1 = reduce(w.s, a, ctx)
    expect(todays(s1), 'the first answer takes none').toEqual(w.today.map((b) => b.t))
    expect(reduce(s1, a, ctx)).toBe(s1)
  })
  it('CONTROL no proof: `unverified`, or a since= that did not ask for them', () => {
    const w = start()
    const all = w.today.map((b) => b.t)
    expect(todays(reduce(w.s, delta('5', [], from, { verified_through: at(WED, hm(10, 46)) }), ctx)), 'unverified').toEqual(all)
    expect(todays(reduce(w.s, delta('5', [], at(WED, hm(10, 45)), { tail_status: 'verified', verified_through: at(WED, hm(10, 46)) }), ctx)), 'not asked').toEqual(all)
  })
})

describe('K5 the server sends them', () => {
  it('its own bars replace the kept ones; nothing is marked any more', () => {
    const w = saved('5', NPFD)
    const s1 = reduce(w.s, full('5', w.yest), ctx)
    const fixed = w.today.map((b) => ({ ...b, c: b.c + 0.3 }))
    const s = reduce(s1, delta('5', fixed, at(WED, hm(9, 35)), { tail_status: 'current' }), ctx)
    expect(s.bars.filter((b) => b.t >= at(WED, 0)).map((b) => [b.src, b.c])).toEqual(fixed.map((b) => ['rest', b.c]))
    expect(s.keptFrom ?? null).toBe(null)
    expect(s.status).not.toBe(STATUS.UPDATING)
  })
})

describe('K5b a closed live bar', () => {
  it('stays live: an answer for it from before its last frame does not replace it', () => {
    const w = saved('5', NPFD)
    const t = at(WED, hm(10, 40))
    const hi = px(t).h + 5
    let s = reduce(w.s, full('5', [...w.yest, ...w.today.slice(0, -1)]), ctx)
    s = reduce(s, { type: 'push-final', event: { sym: 'THIN', tf: '5', bar: { ...row(t, 1, { h: hi, v: 500 }), t: t * 1000, final: true }, rev: 3000 } }, ctx)
    const held = () => { const b = s.bars.find((x) => x.t === t); return b && [b.src, b.h] }
    expect(held(), 'NON-VACUITY').toEqual(['final', hi])
    s = reduce(s, full('5', [...w.yest, ...w.today.slice(0, -1)], { history_rev: 6, series_rev: 1001 }), ctx)
    expect(held()).toEqual(['final', hi])
    s = reduce(s, full('5', [...w.yest, ...w.today.slice(0, -1), row(t)], { history_rev: 6, series_rev: 2000 }), ctx)
    expect(held()).toEqual(['final', hi])
  })
})
describe('K6 CONTROL replaced as today', () => {
  const gone = (s0, a) => { const s = reduce(s0, a, ctx); expect(todays(s)).toEqual([]); expect(s.keptFrom ?? null).toBe(null) }
  it('a split: no shared close agrees', () => { const w = saved('5', NPFD); gone(w.s, full('5', w.yest.map((b) => row(b.t, 0.5, { v: b.v * 2 })), { history_rev: 6 })) })
  it('another price basis', () => { const w = saved('5', NPFD, { over: { adj_basis: 'a1' } }); gone(w.s, full('5', w.yest, { adj_basis: 'a2' })) })
  it('no shared bar', () => { const w = saved('5', NPFD); gone(w.s, full('5', run('2026-11-16', hm(9, 30), hm(15, 55), 5), { history_rev: 6 })) })
  it('bars nothing proved: no stamp on the saved copy', () => { const w = saved('5', NPFD, { vt: null }); gone(w.s, full('5', w.yest, { history_rev: 6, tail_status: 'current' })) })
  it('...but an `unverified` answer takes none away, proved or not', () => {
    const w = saved('5', NPFD, { vt: null })
    const s = reduce(w.s, full('5', w.yest, { history_rev: 6 }), ctx)
    expect(todays(s)).toEqual(w.today.map((b) => b.t))
  })
  it('D: as before', () => {
    const K = keyOf({ sym: 'THIN', tf: 'D' })
    const s0 = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { bars: [row('2026-11-16'), row('2026-11-17')].map((b, i) => ({ ...b, t: ['2026-11-16', '2026-11-17'][i], o: 10, h: 11, l: 9, c: 10, v: 5 })), cache_key: 'x', history_rev: 5, verified_through: at(WED, 600) } }, ctx)
    const s = reduce(s0, { type: ACTION.REST_FULL, payload: { ticker: 'THIN', tf: 'D', contract: 1, cache_key: 'x', history_rev: 6, series_rev: 2, bars: [{ t: '2026-11-16', o: 10, h: 11, l: 9, c: 10, v: 5 }] } }, ctx)
    expect(s.keptFrom ?? null).toBe(null)
    expect(s.bars.length).toBe(1)
  })
})

describe('K7 CONTROL no false alarm', () => {
  it('after-hours bars held under a regular-hours answer are not missing candles', () => {
    const w = saved('5', [])
    const K = w.K
    const s0 = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { sym: 'THIN', bars: [...w.yest, ...run(TUE, hm(16, 0), hm(19, 55), 5)], cache_key: 'b1:THIN:5:eth-clock', history_rev: 5, verified_through: at(WED, hm(9, 0)) } }, ctx)
    const s = reduce(s0, full('5', w.yest), ctx)
    expect(s.bars.some((b) => b.t >= at(TUE, hm(16, 0))), 'NON-VACUITY: still held').toBe(true)
    expect(s.keptFrom ?? null).toBe(null)
  })
  it('an empty since= answer marks nothing', () => {
    const w = saved('5', NPFD)
    const s1 = reduce(w.s, full('5', [...w.yest, ...w.today], { tail_status: 'current' }), ctx)
    const s = reduce(s1, delta('5', [], at(WED, hm(10, 40)), { tail_status: 'current' }), ctx)
    expect(s.keptFrom ?? null).toBe(null)
    expect(todays(s)).toEqual(w.today.map((b) => b.t))
  })
  it('a bar inside the answer\'s range that it seals without is still removed', () => {
    const w = saved('5', NPFD)
    const less = [...w.yest, ...w.today.filter((b) => b.t !== at(WED, hm(10, 5)))]
    const s = reduce(w.s, full('5', less, { complete_through: at(WED, hm(10, 45)), tail_status: 'current' }), ctx)
    expect(todays(s)).toEqual(less.filter((b) => b.t >= at(WED, 0)).map((b) => b.t))
    expect(s.keptFrom ?? null).toBe(null)
  })
})
