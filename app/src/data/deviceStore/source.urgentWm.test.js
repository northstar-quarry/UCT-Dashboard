// @vitest-environment node
// AN URGENT W / M READ ASKS THE D COPY BESIDE THE PACK COPY (source.read, 2026-12-18). The slow-PC rig's W / M daily holds waited
// 300-700 ms on two worker round trips in a row, each reply queued behind the page's tasks. Now both leave together and the
// join is made ONCE, from both, exactly as the read one after the other made it:
//   UW1 with a client whose reads answer only when released, both the W and the D read are out after one microtask flush,
//       and nothing is answered before both are released (never the pack alone, then the D copy)
//   UW2-UW4 the answer deep-equals the one-after-the-other read's: a whole pack on its as-of evening (the D copy not used), a
//       pack that is not whole, and a session begun since the pack's as-of session (the D copy joined)
//   UW5 a background read stays one after the other: no D read before the pack copy answered, none when it is not needed
//   UW6 a D read that fails fails the read only when the D copy is needed
//   UW7 no D read beside a pack copy that is not there: a browser holding no pack of the timeframe (packsHere false: the
//       client's dsOf) or a symbol the build proved absent at it (client.isAbsent) asks the pack copy alone
import { describe, it, expect, vi } from 'vitest'
import { STORED_TFS } from './tfs'
import { createDeviceSource, deviceReadFailures } from './source'

const DAY = 86400
const dayUnix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const et = (iso, hh, mm = 0) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5, mm)
function dailyCols(first, last) {
  const t = []
  for (let x = dayUnix(first); x <= dayUnix(last); x += DAY) { const wd = new Date(x * 1000).getUTCDay(); if (wd && wd !== 6) t.push(x) }
  const n = t.length
  const cols = { t: Float64Array.from(t), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) }
  for (let i = 0; i < n; i++) { cols.o[i] = 10 + i; cols.h[i] = 12 + i; cols.l[i] = 9 + i; cols.c[i] = 11 + i; cols.v[i] = 100 + i }
  cols.through = t[n - 1] + DAY
  cols.whole = true
  cols.build = '20261119T0130Z'   // (the pack's build: an exceptions pack joins only the D copy of its own build)
  return Object.freeze(cols)
}
function weekPack({ whole = true } = {}) {
  const n = 30
  const cols = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) }
  for (let i = 0; i < n; i++) {
    cols.t[i] = dayUnix('2026-11-20') - (n - 1 - i) * 7 * DAY
    cols.o[i] = 5000 + i; cols.h[i] = 5002 + i; cols.l[i] = 4999 + i; cols.c[i] = 5001 + i; cols.v[i] = 7e6 + i
  }
  // (not whole: an exceptions pack, its served series' start named: resample.composeExceptions)
  return Object.freeze({ ...cols, through: dayUnix('2026-11-18') + DAY, whole, pack: true, asof: '2026-11-18', build: '20261119T0130Z', ...(whole ? {} : { seriesFrom: dayUnix('2026-08-03') }) })
}
const WM_ON = new Set([...STORED_TFS, 'W', 'M'])
/** a client whose reads answer only when `release()`d (the worker's replies, queued) */
function heldClient(by, { failD = false, ...more } = {}) {
  const out = []
  const getBars = vi.fn((_s, tf) => new Promise((resolve, reject) => out.push(() => (tf === 'D' && failD ? reject(new Error('read failed')) : resolve(by[tf] ?? null)))))
  return { client: { getBars, peekBars: () => null, ...more }, release: () => { for (const r of out.splice(0)) r() } }
}
const nowClient = (by) => ({ getBars: vi.fn(async (_s, tf) => by[tf] ?? null), peekBars: () => null })
const src = (client, now) => createDeviceSource({ load: async () => client, current: () => client, now: () => now, tfs: WM_ON, wholePacks: true })
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
/** what a chart reads off an answer */
const view = (hit) => (hit ? { n: hit.n, through: hit.through, wholeFrom: hit.wholeFrom ?? null, formingT: hit.formingT ?? null, rows: hit.rows.map((r) => [r.t, r.o, r.h, r.l, r.c, r.v]) } : null)

const cases = [
  ['UW2 a whole pack on its as-of evening (the D copy not used)', () => weekPack(), et('2026-11-18', 18)],
  ['UW3 a pack that is not whole (the D copy joined)', () => weekPack({ whole: false }), et('2026-11-19', 11)],
  ['UW4 a session begun since the pack\'s as-of session (the D copy joined)', () => weekPack(), et('2026-11-19', 11)],
]

describe('an urgent W / M read', () => {
  it('UW1 asks W and D together, and answers only once both have', async () => {
    const { client, release } = heldClient({ W: weekPack(), D: dailyCols('2026-08-03', '2026-11-19') })
    let done = false
    const p = src(client, et('2026-11-19', 11)).read('AAA', 'W', { urgent: true }).then((r) => { done = true; return r })
    await flush()
    expect(client.getBars.mock.calls.map((c) => [c[1], c[2]])).toEqual([['W', { urgent: true }], ['D', { urgent: true }]])
    expect(done).toBe(false)
    release()
    const r = await p
    expect(r.n, 'NON-VACUITY: an answer').toBe(30)
  })

  for (const [name, pack, at] of cases) {
    it(`${name}: the same answer as the read one after the other`, async () => {
      const by = { W: pack(), D: dailyCols('2026-08-03', '2026-11-19') }
      const { client, release } = heldClient(by)
      const p = src(client, at).read('AAA', 'W', { urgent: true })
      await flush()
      release()
      const together = view(await p)
      const seq = view(await src(nowClient(by), at).read('AAA', 'W'))
      expect(seq, 'NON-VACUITY: the one-after-the-other read answers').not.toBeNull()
      expect(together).toEqual(seq)
    })
  }

  it('UW5 a background read stays one after the other', async () => {
    const by = { W: weekPack(), D: dailyCols('2026-08-03', '2026-11-19') }
    const { client, release } = heldClient(by)
    const p = src(client, et('2026-11-19', 11)).read('AAA', 'W')
    await flush()
    expect(client.getBars.mock.calls.map((c) => c[1])).toEqual(['W'])
    release(); await flush(); release()
    expect((await p).n).toBe(30)
    const quiet = nowClient(by)
    await src(quiet, et('2026-11-18', 18)).read('AAA', 'W')
    expect(quiet.getBars.mock.calls.map((c) => c[1]), 'no D read it does not need').toEqual(['W'])
  })

  it('UW6 a failed D read fails the read only when the D copy is needed', async () => {
    const before = deviceReadFailures()
    for (const [at, ok] of [[et('2026-11-18', 18), true], [et('2026-11-19', 11), false]]) {
      const { client, release } = heldClient({ W: weekPack(), D: dailyCols('2026-08-03', '2026-11-19') }, { failD: true })
      const p = src(client, at).read('AAA', 'W', { urgent: true })
      await flush()
      release()
      const r = await p
      if (ok) expect(r?.n).toBe(30); else expect(r).toBeNull()
    }
    expect(deviceReadFailures()).toBe(before + 1)
  })

  it('UW7 no D read beside a pack copy that is not there (no pack of the timeframe here, or a symbol proved absent)', async () => {
    const asks = async (more, by = { W: weekPack(), D: dailyCols('2026-08-03', '2026-11-19') }) => {
      const { client, release } = heldClient(by, more)
      const p = src(client, et('2026-11-19', 11)).read('AAA', 'W', { urgent: true })
      await flush()
      const first = client.getBars.mock.calls.map((c) => c[1])
      release(); await flush(); release()
      return { first, r: await p }
    }
    // CONTROL: the client says the pack is held (and the symbol is not absent): both leave together
    const held = await asks({ dsOf: () => 'ready', isAbsent: () => false })
    expect(held.first).toEqual(['W', 'D'])
    expect(held.r.n, 'NON-VACUITY: an answer').toBe(30)
    for (const ds of ['seeding', 'no-quota', 'no-opfs']) {
      const none = await asks({ dsOf: () => ds }, { D: dailyCols('2026-08-03', '2026-11-19') })
      expect(none.first, ds).toEqual(['W'])
      expect(none.r).toBeNull()
    }
    const absent = await asks({ dsOf: () => 'ready', isAbsent: (s, tf) => s === 'AAA' && tf === 'W' }, { D: dailyCols('2026-08-03', '2026-11-19') })
    expect(absent.first).toEqual(['W'])
    expect(absent.r).toBeNull()
    // ...and a pack copy that IS there after all still joins its D copy (one after the other, as before the change)
    const late = await asks({ dsOf: () => 'seeding' })
    expect(late.first).toEqual(['W'])
    expect(late.r.n).toBe(30)
  })
})
