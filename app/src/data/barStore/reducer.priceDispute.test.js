// ⛔⛔ (2026-12-30, ZNB) TWO COPIES OF ONE CHART THAT DISAGREE ON THE PRICES: THE REDUCER'S HALF (reducer.js `copiesDisagree`,
// `_disputes`, `_disputed`). The device's copy of a chart and one saved in this browser meet on an entry no server answer holds, a
// split stands between them, and nothing here knows which of the two has the right prices. Neither is drawn: the entry is emptied and
// takes no local copy until the server has answered. On a chart a member already sees, what is drawn stays and the newcomer is
// refused. persist.js says which of the two it is (`_disputeOf`): prefetch.priceDispute.test.js, with the day's three real cases.
//   R1 every timeframe, both orders, each kind of saved copy, stamped or not: neither is left, and no local copy lands afterwards
//   R2 ...until the server answers: the rows are its own, and the entry is like any other again
//   R3 'keep' (a member sees the chart): the entry is not touched, in either order
//   R4 what the live feed brought stays, the forming bar too, and a request already on its way still lands
//   R5 a `since=` answer, asked on the strength of the copy that went, is no chart: the whole read is asked
//   R6 no dispute: the same prices; one shared bar; none; bars of zero; a payload that says nothing of one; an answered entry; the
//      lake's rows; the deep rows; a read of an earlier generation; the device's own newer copy
//   R7 a series mended halfway is told from either end
import { describe, it, expect } from 'vitest'
import { createRegistry } from './registry'
import { copiesDisagree } from './reducer'
import { keyOf, ACTION, STATUS, isDateTf } from './types'

const NOW = Date.UTC(2026, 11, 30, 18, 30, 10)                  // Wed 2026-12-30 13:30:10 ET, in session
const unix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const label = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const CLOSED = new Set(['2026-11-26', '2026-12-25'])
/** The newest `n` sessions up to `last` (weekdays; the two holidays of these weeks are left out). */
function days(n, last = '2026-12-29') {
  const out = []
  for (const d = new Date(`${last}T00:00:00Z`); out.length < n; d.setUTCDate(d.getUTCDate() - 1)) {
    const iso = d.toISOString().slice(0, 10)
    if (d.getUTCDay() % 6 && !CLOSED.has(iso)) out.unshift(iso)
  }
  return out
}
/** The start of the newest `n` finished candles of `tf` (W: its Monday, M: its first day). */
function times(tf, n = 48) {
  if (tf === 'D') return days(n).map(unix)
  if (tf === 'W') return Array.from({ length: n }, (_, i) => Date.UTC(2026, 11, 21) / 1000 - (n - 1 - i) * 7 * 86400)
  if (tf === 'M') return Array.from({ length: n }, (_, i) => Date.UTC(2026, 10 - (n - 1 - i), 1) / 1000)
  const per = Math.ceil(390 / Number(tf))
  return days(Math.ceil(n / per) + 1).flatMap((d) => Array.from({ length: per }, (_, i) => unix(d) + 14.5 * 3600 + i * Number(tf) * 60)).slice(-n)
}
/** One candle: its prices x `k`, its volume by 1 / `k`, as a split changes both. */
const row = (t, k = 1) => { const i = Math.round(t / 300) % 23, o = 20 + i / 4; return { t, o: o * k, h: (o + 0.5) * k, l: (o - 0.5) * k, c: (o + 0.25) * k, v: Math.round((900000 + (Math.round(t / 300) % 1000)) / k) } }
const rows = (tf, { n = 48, k = 1 } = {}) => times(tf, n).map((t) => row(t, typeof k === 'function' ? k(t) : k))
/** As a saved copy carries them: a day, a week and a month by their label. */
const wire = (tf, list) => (isDateTf(tf) ? list.map((b) => ({ ...b, t: label(b.t) })) : list)

function world(tf) {
  const key = keyOf({ sym: 'ZNB', tf })
  const registry = createRegistry({ ctx: () => ({ nowMs: NOW }) })
  registry.acquire(key)
  const land = (type, payload, more = {}) => { registry.dispatch(key, { type, key, payload, ...more }); return registry.peek(key) }
  return {
    key, registry, land, now: () => registry.peek(key),
    device: (o = {}, more) => land(ACTION.DEVICE_HIT, { sym: 'ZNB', bars: rows(tf, o), through: Math.floor(NOW / 1000) - 30, saved_at: NOW - 30_000, on_dispute: 'wait', ...o.payload }, more),
    saved: (o = {}, more) => land(o.type ?? ACTION.IDB_HIT, { bars: wire(tf, rows(tf, { k: 8, ...o })), saved_at: NOW - 6 * 3600_000, on_dispute: 'wait',
      ...(o.stamped ? { cache_key: `b1:ZNB:${tf}:x`, history_rev: 1798025580092, series_rev: 9000 } : null), ...o.payload }, more),
    answer: (o = {}, more) => land(ACTION.REST_FULL, { ticker: 'ZNB', tf, bars: wire(tf, rows(tf, o)), cache_key: `b1:ZNB:${tf}:x`, history_rev: 1798025580093, series_rev: 9001, ...o.payload }, more),
  }
}
const TFS = ['5', '15', '30', '60', 'D', 'W', 'M']
const KINDS = [['the disk', ACTION.IDB_HIT], ["the page's memory", ACTION.MEM_HIT], ['the pack', ACTION.SEED_FROM_PACK]]
const EMPTIED = { rows: 0, forming: null, disputed: true, answered: false, device: false, lake: false, cacheKey: null, historyRev: null, through: null, wholeFrom: null, seals: 0, status: STATUS.EMPTY, why: 'price_dispute' }
const seen = (s) => ({ rows: s.bars.length, forming: s.developing, disputed: s.priceDispute === true, answered: s.restSeen, device: s.deviceRows === true, lake: s.lakeOnly === true,
  cacheKey: s.cacheKey, historyRev: s.historyRev, through: s.deviceThrough ?? null, wholeFrom: s.wholeFrom, seals: s.sealedSpans.length, status: s.status, why: s.invalidatedFor })

describe('two copies of one chart on two price bases', () => {
  it.each(TFS)('R1 %s: whichever lands first, neither is left, and no local copy lands after them', (tf) => {
    for (const order of ['device first', 'saved first']) {
      for (const [kind, type] of KINDS) {
        for (const stamped of [false, true]) {
          for (const k of [8, 1 / 3, 1.03]) {
            const what = `${order}, saved in ${kind}, ${stamped ? 'stamped' : 'no stamp'}, prices x ${k}`
            const w = world(tf)
            const device = () => w.device()
            const saved = () => w.saved({ type, stamped, k })
            const [first, second] = order === 'device first' ? [device, saved] : [saved, device]
            const held = first()
            expect(held.bars.length, `NON-VACUITY: the first is held (${what})`).toBe(48)
            const s = second()
            expect(seen(s), what).toEqual(EMPTIED)
            device(); saved()
            w.land(ACTION.LAKE_HIT, { bars: rows(tf) })
            w.land(ACTION.IDB_HIT, { bars: wire(tf, rows(tf)), history: true })
            expect(w.now(), `a local copy landed on it (${what})`).toBe(s)
          }
        }
      }
    }
  })

  it.each(TFS)('R2 %s: the answer ends it: its rows alone, and a saved copy on its prices lands again', (tf) => {
    const w = world(tf)
    w.device({ k: 8 })
    w.saved({ k: 1 })
    expect(w.now().priceDispute, 'NON-VACUITY').toBe(true)
    const s = w.answer({ n: 30 })
    expect([s.restSeen, s.priceDispute, s.bars.length], 'the server has answered').toEqual([true, false, 30])
    expect(s.bars.map((b) => b.c)).toEqual(rows(tf, { n: 30 }).map((b) => b.c))
    if (!isDateTf(tf)) return
    const deep = w.land(ACTION.IDB_HIT, { bars: wire(tf, rows(tf)), history: true })
    expect(deep.bars.length, 'older rows on the same prices join as on any answered entry').toBe(48)
  })

  it.each(TFS)("R3 %s, 'keep' (a member sees the chart): what is drawn stays, the newcomer is refused", (tf) => {
    const a = world(tf)
    const first = a.device()
    expect(a.saved({ stamped: true, payload: { on_dispute: 'keep' } })).toBe(first)
    const b = world(tf)
    const saved = b.saved()
    expect(b.device({ payload: { on_dispute: 'keep' } })).toBe(saved)
  })

  it('R4 what the live feed brought stays, and a request already on its way still lands', () => {
    const w = world('5')
    const t0 = unix('2026-12-30') + 14.5 * 3600                 // today's 09:30 bar; the minute now: 13:30
    w.device({ payload: { bars: [...rows('5'), ...Array.from({ length: 47 }, (_, i) => row(t0 + i * 300))] } })
    const push = (type, t, rev) => w.registry.dispatch(w.key, { type, key: w.key, event: { sym: 'ZNB', ...row(t), rev } })
    push(ACTION.PUSH_FINAL, t0 + 47 * 300, 9e12)
    push(ACTION.PUSH_BAR, t0 + 48 * 300, 9e12 + 1)
    const before = w.now()
    expect([before.bars.at(-1).t, before.developing?.t], 'NON-VACUITY: the feed ended one bar and opened the next').toEqual([t0 + 47 * 300, t0 + 48 * 300])
    const s = w.saved()
    expect(s.priceDispute).toBe(true)
    expect(s.bars.map((b) => b.t), 'the bar the feed ended, alone').toEqual([t0 + 47 * 300])
    expect(s.developing, 'the forming bar, as the feed has it').toMatchObject({ t: t0 + 48 * 300, c: row(t0 + 48 * 300).c })
    expect(s.gen, 'the generation a request on its way was asked in').toBe(before.gen)
    const done = w.answer({ payload: { bars: [...rows('5'), ...Array.from({ length: 48 }, (_, i) => row(t0 + i * 300))] } }, { gen: before.gen })
    expect([done.restSeen, done.bars.length]).toEqual([true, 48 + 48])
  })

  it('R5 a delta asked on the copy that went lands no few rows: the whole read is asked', () => {
    const w = world('D')
    w.saved({ stamped: true, k: 1 })
    const asked = w.now().gen
    w.device({ k: 8 })
    const s = w.land(ACTION.REST_DELTA, { ticker: 'ZNB', tf: 'D', delta: true, contract: 1, cache_key: 'b1:ZNB:D:x', history_rev: 1798025580092, series_rev: 9001, bars: wire('D', rows('D', { n: 3 })) }, { gen: asked })
    expect([s.bars.length, s.restSeen, s.needsFull, s.invalidatedFor, s.priceDispute]).toEqual([0, false, true, 'restored_seal', true])
    expect(s.gen, 'what was asked before is an earlier generation').toBe(asked + 1)
    // the read that follows is the chart
    expect(w.answer({ n: 30 }, { gen: s.gen }).bars.length).toBe(30)
  })
})

describe('R6 where there is no dispute, everything is as it was', () => {
  const D = (n, k) => rows('D', { n, k })
  it('the comparison itself', () => {
    const held = D(48)
    expect(copiesDisagree(D(48, 8), held, 'D'), 'NON-VACUITY').toBe(true)
    expect(copiesDisagree(wire('D', D(48, 8)), held, 'D'), 'by its labels').toBe(true)
    expect(copiesDisagree(D(48), held, 'D'), 'the same prices').toBe(false)
    expect(copiesDisagree(D(48).map((b) => ({ ...b, v: b.v * 3 })), held, 'D'), 'another volume alone').toBe(false)
    expect(copiesDisagree(D(48).map((b, i) => (i === 47 ? { ...b, h: b.h * 1.4, c: b.c * 1.4 } : b)), held, 'D'), 'a bar caught while it formed').toBe(false)
    expect(copiesDisagree(D(48).map((b, i) => (i < 3 ? { ...b, o: 0, l: 0 } : b)), held, 'D'), 'prices of zero').toBe(false)
    expect(copiesDisagree(D(48).map((b) => ({ ...b, o: 0, h: 0, l: 0, c: 0 })), held, 'D'), 'nothing but zeros').toBe(false)
    expect(copiesDisagree(D(48, 8).slice(-1), held, 'D'), 'one shared bar').toBe(false)
    expect(copiesDisagree(D(48, 8).slice(-2), held, 'D'), 'two').toBe(true)
    expect(copiesDisagree(D(48, 8).slice(0, 20), held.slice(20), 'D'), 'none').toBe(false)
    expect(copiesDisagree(D(48).map((b, i) => { const k = 1.1 + i / 50; return { ...b, o: b.o * k, h: b.h * k, l: b.l * k, c: b.c * k } }), held, 'D'), 'not one bar alike, by no one factor').toBe(true)
    expect(copiesDisagree(D(48, 8), held.map((b) => ({ ...b, src: 'push' })), 'D'), "the live feed's own bars").toBe(false)
    for (const nothing of [null, undefined, []]) {
      expect(copiesDisagree(nothing, held, 'D')).toBe(false)
      expect(copiesDisagree(D(48, 8), nothing, 'D')).toBe(false)
    }
  })

  it('the same prices join; a payload that says nothing of a dispute lands as before', () => {
    const a = world('D')
    a.device({ n: 48 })
    expect(a.saved({ n: 60, k: 1 }).bars.length, 'one basis: the older rows join').toBe(60)
    const b = world('D')
    b.device()
    const s = b.saved({ payload: { on_dispute: undefined } })
    expect([s.source, s.bars.length, s.bars[0].c, !!s.priceDispute]).toEqual(['idb', 48, row(times('D')[0], 8).c, false])
  })

  it("an answered entry, the lake's rows, the deep rows, an earlier generation, the device's own newer copy: no dispute", () => {
    const answered = world('D')
    answered.answer({ n: 30 })
    const s1 = answered.now()
    answered.saved()
    answered.device({ k: 8 })
    expect(answered.now().bars.slice(-30).map((b) => b.c), 'the server\'s rows stand').toEqual(s1.bars.map((b) => b.c))
    expect(!!answered.now().priceDispute).toBe(false)
    const lake = world('5')
    lake.land(ACTION.LAKE_HIT, { bars: rows('5', { k: 8 }) })
    expect(lake.now().lakeOnly, 'NON-VACUITY').toBe(true)
    expect(!!lake.device().priceDispute, "the device's copy onto the lake's rows").toBe(false)
    const deep = world('D')
    deep.device()
    expect(!!deep.saved({ payload: { history: true } }).priceDispute, 'the deep rows, which have a rule of their own').toBe(false)
    const early = world('D')
    const at = early.device()
    expect(early.saved({}, { gen: at.gen - 1 }), 'a read begun in an earlier generation').toBe(at)
    const own = world('D')
    own.device({ k: 8 })
    expect(!!own.device({ k: 1 }).priceDispute, "the device's copy onto its own rows").toBe(false)
  })
})

describe('R7 a series mended halfway', () => {
  it.each([['the older half', (cut) => (t) => (t < cut ? 8 : 1)], ['the newer half', (cut) => (t) => (t < cut ? 1 : 8)]])('%s is on other prices: told from that end', (_, kAt) => {
    const cut = unix('2026-06-30')
    const w = world('D')
    const held = w.device({ n: 400 })
    expect(held.bars.filter((b) => b.t < cut).length, 'NON-VACUITY: more than one look on each side').toBeGreaterThan(64)
    expect(held.bars.filter((b) => b.t >= cut).length, 'NON-VACUITY').toBeGreaterThan(64)
    expect(seen(w.saved({ n: 400, k: kAt(cut) }))).toEqual(EMPTIED)
  })
})
