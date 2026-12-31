// The switch report's `ethp` rows (2026-12-29): of the samples whose charts show extended hours, what those charts were
// drawn from: no extended-hours copy (none), the copy with a server answer on it by then (joined), the copy alone (copy).
// The page names it per chart (setSwitchEnv `ethp`, hooks/useSymbolHandoff extCopyOf). The server's list is pinned equal
// by tests/test_perf_beacon_ethp.py.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  SWITCH_ETHP, switchObserver, chartPainted, chartPress, viewMoved, setSwitchEnv, takeSwitchCounts, peekSwitchCounts,
  __resetSwitchSpeedForTests, __setSwitchClockForTests,
} from './switchSpeed'
import { switchesField, startPerfBeacon, SWITCH_SPEED_GLOBAL, MAX_BODY_BYTES } from './perfBeacon'

const G = 'charts:A'
let frames
let clock

beforeEach(() => {
  __resetSwitchSpeedForTests()
  frames = []
  clock = 0
  __setSwitchClockForTests(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
})
afterEach(() => { vi.unstubAllGlobals(); setSwitchEnv(); __resetSwitchSpeedForTests() })

const chart = (name, tf = '5') => ({ key: { name }, tf: () => tf })
function clicking(fn) {
  const ev = new MouseEvent('click', { bubbles: true })
  document.body.addEventListener('click', () => fn(ev), { once: true })
  document.body.dispatchEvent(ev)
  return ev.timeStamp
}
const press = (sym, ...charts) => clicking(() => switchObserver.press({}, G, sym, new Map(charts.map((c, i) => [i + 1, c]))))
async function frame(at) {
  await Promise.resolve()
  await Promise.resolve()
  clock = at
  frames.splice(0).forEach((cb) => cb(at))
}
/** One switch of `charts`, every one drawn, its frame `ms` after the press. */
async function switchOf(sym, ms, ...charts) {
  const t0 = press(sym, ...charts)
  for (const c of charts) chartPainted(c.key, sym, 300, 'full')
  await frame(t0 + ms)
}
const row = (from, rth, bucket, n = 1) => { const r = [SWITCH_ETHP.indexOf(from), rth, ...Array(11).fill(0)]; r[2 + bucket] = n; return r }

describe('the ethp rows', () => {
  it('the list stands weakest first', () => { expect(SWITCH_ETHP).toEqual(['none', 'joined', 'copy']) })

  it('each sample goes under what its chart was drawn from, by session; the page is told the chart, the symbol and the timeframe', async () => {
    const asked = []
    const from = { AAA: 'copy', BBB: 'joined', CCC: 'none', DDD: 'copy' }
    setSwitchEnv({ store: true, ethp: (key, sym, tf) => { asked.push([key.name, sym, tf]); return from[sym] } })
    await switchOf('AAA', 21, chart('x'))                       // 16-25
    await switchOf('BBB', 45, chart('x', '15'))                 // 40-50
    await switchOf('CCC', 130, chart('x'))                      // 100-150
    setSwitchEnv({ store: true, rth: () => true, ethp: () => from.DDD })
    await switchOf('DDD', 21, chart('x'))
    expect(asked).toEqual([['x', 'AAA', '5'], ['x', 'BBB', '15'], ['x', 'CCC', '5']])
    const got = takeSwitchCounts()
    expect(got.ethp).toEqual([row('none', 0, 7), row('joined', 0, 4), row('copy', 0, 1), row('copy', 1, 1)])
    // the same samples as the cells, session by session
    const sum = (rows, from1, rth) => rows.filter(rth).reduce((a, r) => a + r.slice(from1).reduce((x, y) => x + y, 0), 0)
    for (const s of [0, 1]) expect(sum(got.ethp, 2, (r) => r[1] === s)).toBe(sum(got.cells, 5, (r) => r[4] === s))
  })

  it('a group counts as its WEAKEST extended chart, whatever the order they draw in; a chart that says nothing does not count', async () => {
    const say = { one: 'copy', two: 'joined', three: 'none', daily: null }
    setSwitchEnv({ store: true, ethp: (key) => say[key.name] })
    const [one, two, three, daily] = [chart('one', '1'), chart('two'), chart('three', '60'), chart('daily', 'D')]
    await switchOf('AAA', 10, one, daily)                       // the daily chart is no extended one: the copy
    await switchOf('BBB', 10, daily, two, one)
    await switchOf('CCC', 10, one, two)
    await switchOf('DDD', 10, three, one)
    await switchOf('EEE', 10, one, three, two)
    await switchOf('FFF', 10, daily)                            // no extended chart at all: in no row
    const got = takeSwitchCounts()
    expect(got.ethp).toEqual([row('none', 0, 0, 2), row('joined', 0, 0, 2), row('copy', 0, 0)])
    expect(got.cells.reduce((a, c) => a + c.slice(5).reduce((x, y) => x + y, 0), 0)).toBe(6)
  })

  it('is what the chart was FIRST drawn from: an answer that lands before the frame, or repaints it, changes nothing', async () => {
    let now = 'copy'
    const ask = vi.fn(() => now)
    setSwitchEnv({ store: true, ethp: ask })
    const [a, b] = [chart('a'), chart('b')]
    const t0 = press('AAA', a, b)
    expect(ask, 'not at the press').not.toHaveBeenCalled()
    chartPainted(a.key, 'AAA', 0, 'full')                       // no bars: nothing drawn, nothing asked
    chartPainted(a.key, 'AAA', 300, 'incr')
    chartPainted(a.key, 'ZZZ', 300, 'full')                     // another symbol's pass
    expect(ask).not.toHaveBeenCalled()
    chartPainted(a.key, 'AAA', 300, 'full')
    now = 'none'                                                // (the server's answer)
    chartPainted(a.key, 'AAA', 300, 'full')                     // the same chart again: not asked twice
    now = 'copy'
    chartPainted(b.key, 'AAA', 300, 'flip')
    expect(ask).toHaveBeenCalledTimes(2)
    now = 'none'
    await frame(t0 + 30)
    expect(ask, 'not at the frame').toHaveBeenCalledTimes(2)
    expect(takeSwitchCounts().ethp).toEqual([row('copy', 0, 2)])
  })

  it("a timeframe press carries its own chart's; a range press answers from nothing and asks nothing", async () => {
    const asked = []
    setSwitchEnv({ store: true, ethp: (key, sym, tf) => { asked.push([key.name, sym, tf]); return 'copy' } })
    const own = { name: 'own' }
    const t0 = clicking(() => chartPress('tf', own, '15'))
    chartPainted(own, 'AAA', 300, 'full', '5')                  // the old timeframe's pass is not the answer
    expect(asked).toEqual([])
    chartPainted(own, 'AAA', 300, 'full', '15')
    await frame(t0 + 45)
    expect(asked).toEqual([['own', 'AAA', '15']])
    expect(takeSwitchCounts().ethp).toEqual([row('copy', 0, 4)])
    const t1 = clicking(() => chartPress('range', own, '15'))
    viewMoved(own)
    await frame(t1 + 10)
    expect(asked).toHaveLength(1)
    expect('ethp' in takeSwitchCounts()).toBe(false)
  })

  it('no function, no name, a name outside the list or a throw: the sample is counted as ever, in no ethp row', async () => {
    const boom = () => { throw new Error('x') }
    for (const ethp of [undefined, null, 'copy', () => null, () => undefined, () => 'device', () => 2, boom]) {
      setSwitchEnv({ store: true, ethp })
      await switchOf('AAA', 21, chart('x'))
      const got = takeSwitchCounts()
      expect(got.cells).toHaveLength(1)
      expect('ethp' in got).toBe(false)
    }
  })

  it('read by peek, forgotten by take', async () => {
    setSwitchEnv({ store: true, ethp: () => 'copy' })
    await switchOf('AAA', 21, chart('x'))
    const seen = peekSwitchCounts()
    expect(seen.ethp).toEqual([row('copy', 0, 1)])
    expect(takeSwitchCounts()).toEqual(seen)
    setSwitchEnv({ store: true })
    await switchOf('BBB', 21, chart('x'))
    expect('ethp' in takeSwitchCounts(), 'nothing carried over').toBe(false)
  })
})

describe('the beacon carries them', () => {
  const six = [0, 1, 2].flatMap((f) => [0, 1].map((s) => [f, s, ...Array(11).fill(1)]))
  const raw = (ethp) => ({ v: 1, cells: [[1, 1, 0, 2, 0, ...Array(11).fill(9)]], counters: [0, 0, 0, 0, 0, 0, 0], ...(ethp === undefined ? {} : { ethp }) })

  it('rebuilt from whole numbers; anything else sends nothing at all', () => {
    const field = switchesField(raw(six))
    expect(field).toEqual(raw(six))
    expect(field.ethp).not.toBe(six)
    expect(field.ethp[0]).not.toBe(six[0])
    expect('ethp' in switchesField(raw(undefined))).toBe(false)
    const one = six[0]
    for (const bad of ['NVDA', [one, 'NVDA'], [[...one.slice(0, -1), 0.5]], [[...one.slice(0, -1), 'NVDA']], [[...one.slice(0, -1), -1]], [...six, one], null]) {
      expect(switchesField(raw(bad)), JSON.stringify(bad)).toBeUndefined()
    }
  })

  it('and the last of the splits to give way under the body cap of the server, before any cell', async () => {
    const wide = (counts) => Array.from({ length: 64 }, (_, i) => [i % 3, 1, i % 6, i % 6, 1, ...Array(counts).fill(100000)])
    const rows = (n, head) => Array.from({ length: n }, (_, i) => [...head(i), ...Array(11).fill(100000)])
    /** What a page that is left sends for an instrument holding `counts`. */
    const sentBy = async (counts) => {
      const sent = []
      const listeners = {}
      const win = {
        location: { pathname: '/charts', origin: 'https://uctintelligence.com' },
        navigator: { sendBeacon: (url, blob) => { sent.push(blob); return true } },
        PerformanceObserver: class { observe() {} disconnect() {} },
        setTimeout: () => 0, clearTimeout: () => {},
        addEventListener: (t, fn) => { listeners[t] = fn }, removeEventListener: () => {},
        [SWITCH_SPEED_GLOBAL]: { peek: () => counts, take: () => counts },
      }
      const doc = { visibilityState: 'hidden', addEventListener: () => {}, removeEventListener: () => {} }
      startPerfBeacon({ win, doc, perf: { now: () => 1000, getEntriesByType: () => [] }, desktop: false })
      listeners.pagehide()
      const text = (await Promise.all(sent.map((blob) => blob.text()))).find((t) => t.includes('"kind":"switches"'))
      return { bytes: text.length, switches: JSON.parse(text).switches }
    }
    const splits = { ds: rows(60, (i) => [i % 3, i % 20]), scr: rows(11, (i) => [i]), rest: rows(4, (i) => [i]), ethp: six }
    // (cells wider than the instrument makes: the transport's own bound is looser; `holds` never gives way)
    const kept = await sentBy({ ...raw(undefined), ...splits, holds: Array(64).fill(1), cells: wide(15) })
    expect(Object.keys(kept.switches).sort(), 'ds, scr and rest made the room').toEqual(['cells', 'counters', 'ethp', 'holds', 'v'])
    expect(kept.switches.ethp).toEqual(six)
    expect(kept.bytes + JSON.stringify(splits.rest).length + 8, 'NON-VACUITY: no room for rest beside it').toBeGreaterThan(MAX_BODY_BYTES)
    const gone = await sentBy({ ...raw(undefined), ...splits, cells: wide(16) })
    expect(Object.keys(gone.switches).sort()).toEqual(['cells', 'counters', 'v'])
    expect(gone.switches.cells).toHaveLength(64)
    for (const r of [kept, gone]) expect(r.bytes).toBeLessThanOrEqual(MAX_BODY_BYTES)
    expect(gone.bytes + JSON.stringify(six).length + 8, 'NON-VACUITY: with them it would be refused').toBeGreaterThan(MAX_BODY_BYTES)
  })
})
