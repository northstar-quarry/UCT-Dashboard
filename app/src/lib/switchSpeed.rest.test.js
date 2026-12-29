// The switch report's `rest` rows (2026-12-29): the same samples once more, split by how the chart a press showed had been
// waiting (switchSpeed SWITCH_REST). A chart drawn ahead can be at rest (`visibility: hidden`), and showing it then restyles its
// whole subtree in the press's frame. The server's list is pinned equal by tests/test_perf_beacon_rest.py; that the double
// buffer's two flips say it: pages/charts/widgets/ChartWidget.doubleBuffer.test.jsx W25.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  SWITCH_REST, switchObserver, chartPress, viewMoved, chartPainted, takeSwitchCounts, peekSwitchCounts, setSwitchEnv,
  __resetSwitchSpeedForTests, __setSwitchClockForTests,
} from './switchSpeed'
import { switchesField } from './perfBeacon'
import { recordPaint, onChartPaint } from '../components/chart/paintLog'
import { swapLayerDom, boardLayerProps, LAYER_REST_ATTR } from '../components/chart/boardLayer'

const G = 'charts:A'
const S = (name) => SWITCH_REST.indexOf(name)
let frames = [], clock = 0
beforeEach(() => {
  __resetSwitchSpeedForTests(); setSwitchEnv()
  frames = []; clock = 0
  __setSwitchClockForTests(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
})
afterEach(() => { vi.unstubAllGlobals(); __resetSwitchSpeedForTests(); onChartPaint(null) })

const chart = (tf = '5') => ({ key: {}, tf: () => tf })
/** `fn` inside a real click; its timeStamp. */
const click = (fn) => {
  const ev = new MouseEvent('click', { bubbles: true })
  document.body.addEventListener('click', () => fn(), { once: true })
  document.body.dispatchEvent(ev)
  return ev.timeStamp
}
const frame = async (at) => { await Promise.resolve(); await Promise.resolve(); clock = at; frames.splice(0).forEach((cb) => cb(at)) }
/** One press onto `sym` whose charts drew as `drawn` says ([mode, rested] each), its frame `ms` later. */
const press = async (sym, drawn, ms) => {
  const charts = drawn.map(() => chart())
  const t0 = click(() => switchObserver.press({}, G, sym, new Map(charts.map((c, i) => [i, c]))))
  drawn.forEach(([mode, rested], i) => chartPainted(charts[i].key, sym, 300, mode, '5', rested))
  await frame(t0 + ms)
}
const row = (state, ...buckets) => { const r = [S(state), ...Array(11).fill(0)]; for (const b of buckets) r[1 + b] += 1; return r }

describe('how the chart a press showed had been waiting', () => {
  it('the list is fixed names only, unknown first (never sent by a page)', () => {
    expect(SWITCH_REST).toEqual(['unknown', 'none', 'awake', 'resting'])
  })

  it('a chart drawn for the press is none, one shown from the hidden layer awake, one shown out of its rest resting', async () => {
    await press('AAA', [['full']], 21)                          // 16-25
    await press('BBB', [['flip', false]], 45)                   // 40-50
    await press('CCC', [['flip', true]], 80)                    // 60-100
    expect(takeSwitchCounts().rest).toEqual([row('none', 1), row('awake', 4), row('resting', 6)])
  })

  it('a press on several charts is filed under the worst of them, whatever their order; a caller that does not say is awake', async () => {
    await press('AAA', [['flip', true], ['flip', false]], 80)
    await press('BBB', [['flip', false], ['flip', true]], 80)
    await press('CCC', [['flip', true], ['full']], 80)
    expect(takeSwitchCounts().rest).toEqual([row('resting', 6, 6, 6)])
    await press('DDD', [['full'], ['flip', false]], 21)
    await press('EEE', [['flip']], 21)
    expect(takeSwitchCounts().rest).toEqual([row('awake', 1, 1)])
  })

  it("a chart's own timeframe press says it too; a range press shows no waiting chart", async () => {
    const a = {}, b = {}
    let t0 = click(() => chartPress('tf', a, '60'))
    chartPainted(a, 'AAA', 300, 'flip', '60', true)
    await frame(t0 + 45)
    t0 = click(() => chartPress('range', b, 'D'))
    viewMoved(b)
    await frame(t0 + 21)
    expect(takeSwitchCounts().rest).toEqual([row('none', 1), row('resting', 4)])
  })

  it('they are the same samples as the cells, bucket by bucket, read by peek and forgotten by take', async () => {
    await press('AAA', [['full']], 21)
    await press('BBB', [['flip', true]], 130)
    await press('CCC', [['flip', false]], 21)
    const seen = peekSwitchCounts()
    const perBucket = (rows, from) => Array.from({ length: 11 }, (_, b) => rows.reduce((n, r) => n + r[from + b], 0))
    expect(perBucket(seen.rest, 1)).toEqual(perBucket(seen.cells, 5))
    expect(takeSwitchCounts()).toEqual(seen)
    await press('DDD', [['flip', false]], 21)
    expect(takeSwitchCounts().rest, 'carried over a take').toEqual([row('awake', 1)])
  })

  it("the beacon rebuilds the rows, and sends nothing at all when they are not whole numbers in range", async () => {
    await press('AAA', [['flip', true]], 80)
    const raw = takeSwitchCounts()
    const field = switchesField(raw)
    expect(field.rest).toEqual([row('resting', 6)])
    expect(field.rest[0]).not.toBe(raw.rest[0])
    for (const bad of ['resting', [['resting', 1]], [[3, 0.5]], [[3, -1]], Array(9).fill(raw.rest[0]), [Array(33).fill(1)]]) {
      expect(switchesField({ ...raw, rest: bad })).toBeUndefined()
    }
    const { rest, ...old } = raw
    expect(rest).toHaveLength(1)
    expect('rest' in switchesField(old), 'a report with none sends none').toBe(false)
  })
})

describe('who says it', () => {
  it("the paint record hands a flip's `rested` to the listener, and the log keeps no trace of it", () => {
    delete window.__uctPaints
    const heard = []
    onChartPaint((member, sym, bars, mode, tf, rested) => { heard.push([sym, mode, rested]) })
    recordPaint('AAA', '5', 300, 'flip', {}, false, true)
    recordPaint('BBB', '5', 300, 'flip', {}, false, false)
    recordPaint('CCC', '5', 300, 'full', {})
    expect(heard).toEqual([['AAA', 'flip', true], ['BBB', 'flip', false], ['CCC', 'full', false]])
    expect(window.__uctPaints.every((x) => !('rested' in x) && !('hidden' in x))).toBe(true)
  })

  it('swapLayerDom answers whether the layer it shows was at rest, and takes the rest off it', () => {
    const shown = 'layer'
    for (const rested of [true, false]) {
      const a = document.createElement('div'), b = document.createElement('div')
      a.className = boardLayerProps(false, shown, { keepLayout: true }).className
      b.className = boardLayerProps(true, shown, { keepLayout: true }).className
      if (rested) b.setAttribute(LAYER_REST_ATTR, '')
      expect(swapLayerDom(a, b)).toBe(rested)
      expect(b.hasAttribute(LAYER_REST_ATTR)).toBe(false)
    }
  })
})
