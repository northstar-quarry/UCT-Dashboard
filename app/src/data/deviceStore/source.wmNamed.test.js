// @vitest-environment node
// W AND M FROM THE D COPY, FOR THE TICKERS THE BUILD NAMES (2026-12-10; manifest `wm_from_d`, api/services/wm_from_daily.py).
//   N1 (dark) no list: W / M are not the device's, nothing is asked of the client, exactly as before
//   N2 a named ticker's W / M are the resample of its whole D copy; one not named is null
//   N3 the device's resample IS THE SERVER'S: the fixture's daily gives the fixture's weekly and monthly, row for row
//      (tests/test_wm_from_daily.py holds the same fixture to bars_fetch's own resample)
//   N4 a D copy that is not whole, or whose period in progress is not known, answers null (the chart asks the server)
//   N5 the engine keeps the manifest's list, tells the page, and drops it when a manifest names none
//   N6 the page's client: the leader's list turns it on, uct.deviceWM = '0' keeps it off, a stopped client forgets it
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createDeviceSource } from './source'
import { createDeviceEngine } from './engine'
import { createDeviceClient } from './client'
import { memoryIO } from './io'
import { deviceServesTf, setDeviceWmNamed, DEVICE_WM_STORAGE_KEY } from './tfs'
import { periodKeyOf } from './resample'
// W / M reads OFF at load, whatever the app's default (deviceStore/tfs reads the key once): this file states the off half too.
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

const FIX = JSON.parse(readFileSync(fileURLToPath(new URL('./__fixtures__/wm_from_daily.json', import.meta.url)), 'utf8'))
const unix = (k) => Date.UTC(Math.floor(k / 10000), Math.floor(k / 100) % 100 - 1, k % 100) / 1000
const et = (iso, hh) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5)
function cols(rows, extra = { whole: true }) {
  const at = (j, f = (x) => x) => Float64Array.from(rows.map((r) => f(r[j])))
  return Object.freeze({ t: at(0, unix), o: at(1), h: at(2), l: at(3), c: at(4), v: at(5), through: unix(rows[rows.length - 1][0]) + 86400, ...extra })
}
const D = cols(FIX.D)
const NOW = () => et('2026-12-08', 18)                       // the fixture's last session, after its close
function page(d = D, names = ['AAA'], now = NOW) {
  const client = { peekBars: vi.fn((s, tf) => (tf === 'D' ? d : null)), getBars: vi.fn(async (s, tf) => (tf === 'D' ? d : null)), wmFromDaily: (s) => names.includes(s) }
  return { client, src: createDeviceSource({ load: async () => client, current: () => client, now }) }
}
const rowsOf = (hit) => hit.rows.map((r) => [r.t, r.o, r.h, r.l, r.c, r.v])
const want = (tf) => FIX[tf].map((r) => [unix(r[0]), ...r.slice(1)])

beforeEach(() => setDeviceWmNamed(false))
afterEach(() => setDeviceWmNamed(false))

describe('W / M from the D copy', () => {
  it('N1 dark: not the device\'s, nothing asked', async () => {
    const { src, client } = page()
    expect([deviceServesTf('W'), deviceServesTf('M'), deviceServesTf('D')]).toEqual([false, false, true])
    expect(src.peek('AAA', 'W')).toBeNull()
    expect(await src.read('AAA', 'M')).toBeNull()
    expect(client.peekBars).not.toHaveBeenCalled()
    expect(client.getBars).not.toHaveBeenCalled()
  })
  it('N2 + N3 a named ticker: the server\'s own weekly and monthly, row for row', async () => {
    setDeviceWmNamed(true)
    expect([deviceServesTf('W'), deviceServesTf('M'), deviceServesTf('60e')]).toEqual([true, true, false])
    const { src, client } = page()
    for (const tf of ['W', 'M']) {
      expect(rowsOf(src.peek('AAA', tf)), tf).toEqual(want(tf))
      expect(rowsOf(await src.read('AAA', tf, { urgent: true })), tf).toEqual(want(tf))
    }
    expect(FIX.W.length, 'non-vacuity').toBeGreaterThan(70)
    expect(client.getBars).toHaveBeenCalledWith('AAA', 'D', { urgent: true })
    const hit = src.peek('AAA', 'W')
    expect(hit.wholeFrom, 'whole: no history join is due').toBe(want('W')[0][0])
    expect(hit.formingT, 'the week in progress is the developing bar').toBe(periodKeyOf('2026-12-08', 'W'))
    expect(src.peek('BBB', 'W'), 'not named').toBeNull()
    expect(await src.read('BBB', 'W')).toBeNull()
  })
  it('N4 a shallow copy, or one missing today: null', async () => {
    setDeviceWmNamed(true)
    expect(page(cols(FIX.D, {})).src.peek('AAA', 'W')).toBeNull()
    expect(page(D, ['AAA'], () => et('2026-12-10', 11)).src.peek('AAA', 'W')).toBeNull()
    expect(page(null).src.peek('AAA', 'W')).toBeNull()
  })
  it('N5 the engine\'s list: kept, told, dropped', async () => {
    const events = []
    const io = memoryIO()
    const mk = () => createDeviceEngine({ io, now: NOW, estimate: async () => null, onEvent: (e) => events.push(e.type) })
    const eng = mk()
    await eng.open()
    expect(eng.wmNamed()).toBeNull()
    const m = (x) => ({ v: 1, kind: 'ffseed', build: 'b1', tfs: {}, ...x })
    await eng.ingestAll(m({ wm_from_d: { symbols: ['AAA', 'BBB'] } }))
    await eng.ingestAll(m({ wm_from_d: { symbols: ['AAA', 'BBB'] } }))
    expect(eng.wmNamed()).toEqual(['AAA', 'BBB'])
    expect(events.filter((e) => e === 'wm'), 'told once').toHaveLength(1)
    const again = mk()
    await again.open()
    expect(again.wmNamed(), 'a reload keeps it').toEqual(['AAA', 'BBB'])
    await again.ingestAll(m({}))
    expect(again.wmNamed(), 'a build that names none').toBeNull()
    for (const bad of [{ symbols: 'AAA' }, { symbols: [] }, { symbols: [1] }, null]) {
      await again.ingestAll(m({ wm_from_d: bad }))
      expect(again.wmNamed()).toBeNull()
    }
  })
  it('N6 the client takes the leader\'s list; this browser\'s 0 keeps it off; a stopped one forgets it', async () => {
    let worker = null
    const client = createDeviceClient({ makeWorker: () => { worker = { posted: [], postMessage(m) { this.posted.push(m) }, terminate() {} }; return worker },
      afterPaint: () => {}, idle: () => {}, manifestUrl: () => 'https://x.test/api/seed/v1/latest.json', now: NOW, serverClock: NOW,
      visible: () => true, onVisibilityChange: () => {}, setIntervalFn: () => 77, clearIntervalFn: () => {} })
    client.start()
    const tell = async (res) => {
      worker.onmessage({ data: { type: 'event', event: { type: 'wm' } } })
      const ask = worker.posted.filter((x) => x.op === 'wmNamed').at(-1)
      worker.onmessage({ data: { id: ask.id, ok: true, res } })
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await tell(['AAA'])
    expect([client.wmFromDaily('aaa'), client.wmFromDaily('BBB'), deviceServesTf('W')]).toEqual([true, false, true])
    await tell(null)
    expect([client.wmFromDaily('AAA'), deviceServesTf('W')]).toEqual([false, false])
    vi.stubGlobal('localStorage', { getItem: (k) => (k === DEVICE_WM_STORAGE_KEY ? '0' : null), setItem() {}, removeItem() {} })
    await tell(['AAA'])
    expect([client.wmFromDaily('AAA'), deviceServesTf('W')]).toEqual([false, false])
    vi.unstubAllGlobals()
    await tell(['AAA'])
    client.dispose()
    expect([client.wmFromDaily('AAA'), deviceServesTf('W')]).toEqual([false, false])
  })
})
