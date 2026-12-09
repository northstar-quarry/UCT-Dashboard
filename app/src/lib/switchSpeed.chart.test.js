// ONE CHART'S OWN PRESS (2026-12-09): a timeframe press timed to that chart's first paint of the timeframe pressed, and a
// range press timed to the frame after its view moved (switchSpeed chartPress / viewMoved, SWITCH_TRIGGER tf / range).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  SWITCH_TRIGGER, SWITCH_COUNTERS, SWITCH_SPEED_GLOBAL, TRIGGER_TF, TRIGGER_RANGE, ROUTE_OTHER,
  chartPress, viewMoved, chartPainted, switchObserver, setSwitchEnv, takeSwitchCounts,
  __resetSwitchSpeedForTests, __setSwitchClockForTests,
} from './switchSpeed'

let frames
beforeEach(() => {
  __resetSwitchSpeedForTests()
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
})
afterEach(() => { vi.unstubAllGlobals(); setSwitchEnv(); __resetSwitchSpeedForTests() })

/** `fn` inside the dispatch of a real click (the event in flight); returns its timeStamp. */
function clicking(fn) {
  const ev = new MouseEvent('click', { bubbles: true })
  document.body.addEventListener('click', () => fn(ev), { once: true })
  document.body.dispatchEvent(ev)
  return ev.timeStamp
}
async function frame(at) {
  await Promise.resolve()
  await Promise.resolve()
  __setSwitchClockForTests(() => at)
  const run = frames.splice(0)
  run.forEach((cb) => cb(at))
  return run.length
}
const C = (name) => SWITCH_COUNTERS.indexOf(name)

describe('a timeframe press', () => {
  it('is timed to the chart\'s first paint OF THE TIMEFRAME PRESSED, with bars: a pass of the old one is not the answer', async () => {
    expect([SWITCH_TRIGGER[TRIGGER_TF], SWITCH_TRIGGER[TRIGGER_RANGE]]).toEqual(['tf', 'range'])
    const member = {}
    const t0 = clicking(() => chartPress('tf', member, '60'))
    chartPainted(member, 'AAA', 300, 'full', '5')          // the old timeframe's pass (a re-render)
    chartPainted(member, 'AAA', 0, 'full', '60')           // the new one with no bars has drawn nothing
    chartPainted({}, 'AAA', 300, 'full', '60')             // another chart
    expect(await frame(t0 + 5)).toBe(0)
    chartPainted(member, 'AAA', 300, 'incr', '60')         // not a full pass
    expect(await frame(t0 + 6)).toBe(0)
    chartPainted(member, 'AAA', 300, 'full', '60')
    expect(await frame(t0 + 45)).toBe(1)
    const got = takeSwitchCounts()
    //       tf 'intraday-other' (60), store off, trigger tf, route other, outside the session; 45 ms -> bucket 40-50
    expect(got.cells).toEqual([[1, 0, TRIGGER_TF, ROUTE_OTHER, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]])
  })

  it('a double-buffer flip to the timeframe counts as its paint; a newer press on the same chart supersedes it', async () => {
    const member = {}
    clicking(() => chartPress('tf', member, '15'))
    const t1 = clicking(() => chartPress('tf', member, 'D'))
    chartPainted(member, 'AAA', 300, 'full', '15')         // the superseded press's timeframe: nothing
    expect(await frame(t1 + 5)).toBe(0)
    chartPainted(member, 'AAA', 600, 'flip', 'D')
    expect(await frame(t1 + 12)).toBe(1)
    const got = takeSwitchCounts()
    expect(got.cells).toEqual([[2, 0, TRIGGER_TF, ROUTE_OTHER, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]])
    expect(got.counters[C('superseded')]).toBe(1)
  })

  it('a CUSTOM code is the code the chart paints under (StockChart resolvedTf, verbatim): its native base is not the answer', async () => {
    const member = {}
    const t0 = clicking(() => chartPress('tf', member, '240'))
    chartPainted(member, 'AAA', 300, 'full', '60')         // the 60m base key's rows, a pass of the base: not 4h
    expect(await frame(t0 + 5)).toBe(0)
    chartPainted(member, 'AAA', 300, 'full', 240)          // the same code, whatever its type
    expect(await frame(t0 + 25)).toBe(1)
    expect(takeSwitchCounts().cells.map((c) => SWITCH_TRIGGER[c[2]])).toEqual(['tf'])
  })

  it('an EMPTY paint of the timeframe pressed is not its answer (bars > 0, the paint rule of every switch)', async () => {
    const member = {}
    const t0 = clicking(() => chartPress('tf', member, '15'))
    chartPainted(member, 'AAA', 0, 'full', '15')
    chartPainted(member, 'AAA', 0, 'flip', '15')
    expect(await frame(t0 + 5)).toBe(0)
    chartPainted(member, 'AAA', 1, 'full', '15')
    expect(await frame(t0 + 9)).toBe(1)
  })

  it('a chart with no identity is untracked; no input event in flight is unpressed; nothing waits', () => {
    clicking(() => chartPress('tf', null, '5'))
    chartPress('tf', {}, '5')
    expect(takeSwitchCounts().counters.slice(C('unpressed'), C('untracked') + 1)).toEqual([1, 1])
  })

  it('a symbol switch of the same chart in flight is not met by it, nor it by the switch', async () => {
    const member = { }
    const m = { key: member, tf: () => '5' }
    const t0 = clicking(() => switchObserver.press({}, 'G', 'BBB', new Map([[1, m]])))
    clicking(() => chartPress('tf', member, '15'))
    chartPainted(member, 'BBB', 300, 'full', '5')          // the symbol switch's paint (old timeframe)
    expect(await frame(t0 + 20)).toBe(1)
    let got = takeSwitchCounts()
    expect(got.cells.map((c) => SWITCH_TRIGGER[c[2]])).toEqual(['click'])
    chartPainted(member, 'BBB', 300, 'full', '15')
    expect(await frame(t0 + 40)).toBe(1)
    got = takeSwitchCounts()
    expect(got.cells.map((c) => SWITCH_TRIGGER[c[2]])).toEqual(['tf'])
  })
})

describe('a range press', () => {
  it('is timed to the frame after the chart\'s view moved, under the chart\'s own timeframe', async () => {
    const member = {}
    const t0 = clicking(() => chartPress('range', member, '5'))
    viewMoved({})                                           // another chart's view
    chartPainted(member, 'AAA', 300, 'full', '5')           // a paint is not a range's answer
    expect(await frame(t0 + 3)).toBe(0)
    viewMoved(member)
    expect(await frame(t0 + 30)).toBe(1)
    expect(takeSwitchCounts().cells).toEqual([[1, 0, TRIGGER_RANGE, ROUTE_OTHER, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]])
  })

  it('the page reaches both through the global (ChartPane, StockChart hold the literal)', () => {
    expect(typeof window[SWITCH_SPEED_GLOBAL].chart).toBe('function')
    expect(typeof window[SWITCH_SPEED_GLOBAL].moved).toBe('function')
  })
})
