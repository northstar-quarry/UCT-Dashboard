// @vitest-environment node
// W / M FROM THE D COPY AND THE SERVER'S EXCEPTIONS (2026-12-10; api/services/ffseed_wm_exceptions.py, resample.composeServed).
// The exceptions pack holds only the completed bars the server serves and the daily does not give:
//   X1 daily + exceptions is the server's answer bar for bar: a bar replaced, one added before the daily, one added in a hole
//   X2 a ticker with no exception (its newest completed bar ships) is the daily's own weeks and months
//   X3 any doubt answers null: a D copy of another build, none, a shallow one, one missing today, one with a hole; a pack of
//      whole rows cut short (no history_rev); and the page asks both copies
//   X4 the copy says whole, names its forming bar and carries the server's history_rev to the bar store, where the server's
//      first answer of the SAME history keeps it and of ANOTHER history replaces it
//   X5 the server's own resample equals the device's (one fixture, api tests read it too)
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi } from 'vitest'
import { composeServed, periodKeyOf } from './resample'
import { createDeviceSource } from './source'
import { reduce, initialState } from '../barStore/reducer'
import { keyOf, ACTION } from '../barStore/types'

const FIX = JSON.parse(readFileSync(fileURLToPath(new URL('./__fixtures__/wm_from_daily.json', import.meta.url)), 'utf8'))
const unix = (k) => Date.UTC(Math.floor(k / 10000), Math.floor(k / 100) % 100 - 1, k % 100) / 1000
const et = (iso, hh) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5)
const NOW = et('2026-12-08', 18)                             // a Tuesday, the fixture's last session, after its close
const BUILD = '20261209T0130Z'
const REV = 1796322044598
const cols = (rows, extra) => {
  const at = (j, f = (x) => x) => Float64Array.from(rows.map((r) => f(r[j])))
  return Object.freeze({ t: at(0, unix), o: at(1), h: at(2), l: at(3), c: at(4), v: at(5), through: unix(20261208) + 86400, build: BUILD, ...extra })
}
const D = cols(FIX.D, { whole: true })
const pack = (rows, extra = {}) => cols(rows, { pack: true, asof: '2026-12-08', seriesFrom: REV, ...extra })
const rowsOf = (c) => [...c.t].map((t, i) => [t, c.o[i], c.h[i], c.l[i], c.c[i], c.v[i]])
const want = (rows) => rows.map((r) => [unix(r[0]), ...r.slice(1)])
const bump = (r) => [r[0], r[1] + 1, r[2] + 2, r[3] + 1, r[4] + 1, r[5] + 5]

describe('W / M from the D copy and the exceptions', () => {
  it('X1 replaced, added before the daily, added in a hole: the server\'s answer, bar for bar', () => {
    for (const [tf, before] of [['W', [20250418, 20250502]], ['M', [20250301, 20250401]]]) {
      const base = FIX[tf]
      const changed = [bump(base[0]), bump(base[7]), bump(base[8]), bump(base[base.length - 2])]
      const old = before.map((k) => [k, 1, 2, 0.5, 1.5, 9])
      const server = [...old, ...base.map((r) => changed.find((x) => x[0] === r[0]) || r)]
      const { cols: got, why } = composeServed(pack([...old, ...changed]), D, tf, NOW)
      expect(why, tf).toBe('ok')
      expect(rowsOf(got), tf).toEqual(want(server))
    }
    const hole = pack([[20261205, 7, 8, 6, 7, 3]])           // (a label between two weeks)
    const { cols: got } = composeServed(hole, D, 'W', NOW)
    expect(rowsOf(got).length).toBe(FIX.W.length + 1)
    expect([...got.t]).toEqual([...got.t].sort((a, b) => a - b))
  })
  it('X2 + X5 no exception: the daily\'s own weeks and months, the server\'s resample', () => {
    for (const tf of ['W', 'M']) {
      const w = pack([FIX[tf][FIX[tf].length - 2]])
      expect(rowsOf(composeServed(w, D, tf, NOW).cols), tf).toEqual(want(FIX[tf]))
    }
  })
  it('X3 any doubt answers null', () => {
    const w = pack([FIX.W[3]])
    const cut = (f) => cols(FIX.D.filter((r) => f(r[0])), { whole: true })
    for (const [name, a, b, why, now] of [
      ['no pack', null, D, 'no-pack'],
      ['no D copy', w, null, 'no-daily'],
      ['another build', w, { ...D, build: '20261208T0130Z' }, 'wm-other-build'],
      ['a build unknown', pack([FIX.W[3]], { build: undefined }), { ...D, build: undefined }, 'wm-other-build'],
      ['a shallow D copy', w, { ...D, whole: undefined }, 'wm-shallow'],
      ['today missing', w, D, 'wm-period', et('2026-12-10', 11)],
      ['a hole after the build', w, { ...cut((k) => k !== 20261208), ...{} }, 'wm-period'],
      ['a session missing since the build', pack([FIX.W[3]], { asof: '2026-12-04' }), cut((k) => k !== 20261207), 'wm-daily-hole'],
      ['whole rows cut short', pack(FIX.W.slice(3), { seriesFrom: undefined }), D, 'wm-shallow'],
    ]) {
      expect(composeServed(a, b, 'W', now ?? NOW), name).toEqual({ cols: null, why })
    }
    expect(composeServed(w, D, 'W', NOW).why, 'CONTROL').toBe('ok')
  })
  it('X3 a pack of whole series, the kind before these, is never served (it held rows of the worker)', async () => {
    const byTf = { W: pack(FIX.W, { whole: true, seriesFrom: undefined, asof: '2026-12-08' }), D }
    const client = { peekBars: (s, tf) => byTf[tf], getBars: async (s, tf) => byTf[tf], why: async () => 'ok' }
    const o = { load: async () => client, current: () => client, now: () => NOW, tfs: new Set(['W']) }
    const src = createDeviceSource(o)
    expect([src.peek('AAA', 'W'), await src.read('AAA', 'W', { urgent: true }), await src.why('AAA', 'W')]).toEqual([null, null, 'wm-old-pack'])
    expect(createDeviceSource({ ...o, wholePacks: true }).peek('AAA', 'W').n, 'NON-VACUITY').toBe(FIX.W.length)
  })
  it('X3 + X4 the page asks both copies; the hit is whole, forming, and carries the history', async () => {
    const byTf = { W: pack([FIX.W[3]]), M: pack([FIX.M[3]]), D }
    const client = { peekBars: vi.fn((s, tf) => byTf[tf]), getBars: vi.fn(async (s, tf) => byTf[tf]) }
    const on = { load: async () => client, current: () => client, now: () => NOW, tfs: new Set(['D', 'W', 'M']) }
    const src = createDeviceSource(on)
    for (const hit of [src.peek('AAA', 'W'), await src.read('AAA', 'W', { urgent: true })]) {
      expect(hit.rows.length).toBe(FIX.W.length)
      expect([hit.wholeFrom, hit.formingT, hit.historyRev]).toEqual([unix(FIX.W[0][0]), periodKeyOf('2026-12-08', 'W'), REV])
      expect(hit.seriesFrom, 'never an intraday claim').toBeNull()
    }
    expect(src.peek('AAA', 'D').historyRev).toBeNull()
    expect(client.getBars).toHaveBeenCalledWith('AAA', 'D', { urgent: true })
  })
})

describe('X4 the bar store', () => {
  const ctx = { nowMs: NOW }
  const K = keyOf({ sym: 'AAA', tf: 'W' })
  const bar = (r) => ({ t: unix(r[0]), o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] })
  const iso = (r) => ({ ...bar(r), t: new Date(unix(r[0]) * 1000).toISOString().slice(0, 10) })
  const held = () => reduce(initialState(K, ctx), { type: ACTION.DEVICE_HIT, payload: { sym: 'AAA', bars: FIX.W.map(bar), through: NOW / 1000, forming_t: unix(FIX.W.at(-1)[0]), history_rev: REV } }, ctx)
  const answer = (rev, rows) => ({ type: ACTION.REST_FULL, payload: { ticker: 'AAA', tf: 'W', contract: 2, cache_key: 'k', history_rev: rev, series_rev: 1, bars: rows.map(iso) } })
  const tail = FIX.W.slice(-30)
  it('the same history: the older weeks stay', () => {
    const s = held()
    expect([s.source, s.historyRev]).toEqual(['device', REV])
    const after = reduce(s, answer(REV, tail), ctx)
    expect([after.bars[0].t, after.restSeen]).toEqual([unix(FIX.W[0][0]), true])
  })
  it('another history, newer or older: none of the copy\'s weeks is left', () => {
    for (const rev of [REV + 1, REV - 1]) {
      const after = reduce(held(), answer(rev, tail.map(bump)), ctx)
      expect([after.bars[0].t, after.historyRev], String(rev)).toEqual([unix(tail[0][0]), rev])
      expect(after.bars[0].o).toBe(tail[0][1] + 1)
    }
  })
  it('CONTROL a copy that names no history keeps its weeks under any answer', () => {
    const s = reduce(initialState(K, ctx), { type: ACTION.DEVICE_HIT, payload: { sym: 'AAA', bars: FIX.W.map(bar), through: NOW / 1000 } }, ctx)
    expect(reduce(s, answer(REV + 1, tail), ctx).bars[0].t).toBe(unix(FIX.W[0][0]))
  })
})
