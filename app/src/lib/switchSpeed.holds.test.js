// (2026-12-09) THE DAILY HOLD'S RULE RIDES WITH ITS ROUTE (switchSpeed `holds`; hooks/useSymbolHandoff dailyHoldWhy).
// Members' field data said only `daily-hold` (2 of 24 within 60 ms). Each held switch is now counted under the rule(s)
// that held its charts, per trigger, as [switches, of them under 60 ms]:
//   W1 a typed switch held by `deep-device`, 120 ms: counted once, not under the goal; another at 30 ms: under it
//   W2 two charts of one group held by two rules: the switch counts under both
//   W3 a group whose slowest route is `prepare`: its sample is a prepare's, so no hold is counted
//   W4 no rule named (an older caller): no `holds` in the report at all (a report from before, to the server)
//   W5 the field passes the beacon's rebuild, and a non-integer in it drops the report
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  SWITCH_TRIGGER, SWITCH_ROUTE, SWITCH_HOLD_WHY, SWITCH_GOAL_MS,
  switchObserver, chartPainted, noteSwitchRoute, hintSwitchTrigger, setSwitchEnv, takeSwitchCounts,
  __resetSwitchSpeedForTests, __setSwitchClockForTests,
} from './switchSpeed'
import { switchesField } from './perfBeacon'

const G = 'charts:A'
const SCOPE = { board: 1 }
const HOLD = SWITCH_ROUTE.indexOf('daily-hold')
const TYPED = SWITCH_TRIGGER.indexOf('typed')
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

const member = (tf = 'D') => ({ key: {}, tf: () => tf })
const group = (...members) => new Map(members.map((m, i) => [i + 1, m]))
function typed(sym, members) {
  hintSwitchTrigger(TYPED)
  const ev = new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })
  let t0 = 0
  document.body.addEventListener('keydown', () => { switchObserver.press(SCOPE, G, sym, members); t0 = ev.timeStamp }, { once: true })
  document.body.dispatchEvent(ev)
  hintSwitchTrigger(-1)
  return t0
}
async function frame(at) {
  await Promise.resolve()
  await Promise.resolve()
  clock = at
  frames.splice(0).forEach((cb) => cb(at))
}
/** the pair [all, under60] of (trigger, rule) in a report's `holds` */
const pair = (holds, trig, why) => { const i = (trig * SWITCH_HOLD_WHY.length + SWITCH_HOLD_WHY.indexOf(why)) * 2; return [holds[i], holds[i + 1]] }

describe('the daily hold\'s rule in the switch report', () => {
  it('W1 a typed switch held by deep-device: counted, and under the goal only when it was', async () => {
    expect(SWITCH_GOAL_MS).toBe(60)
    const m = member()
    let t0 = typed('AAA', group(m))
    noteSwitchRoute(G, 'AAA', HOLD, SWITCH_HOLD_WHY.indexOf('deep-device'))
    chartPainted(m.key, 'AAA', 300, 'full')
    await frame(t0 + 120)
    t0 = typed('BBB', group(m))
    noteSwitchRoute(G, 'BBB', HOLD, SWITCH_HOLD_WHY.indexOf('deep-device'))
    chartPainted(m.key, 'BBB', 300, 'full')
    await frame(t0 + 30)
    const got = takeSwitchCounts()
    expect(got.cells.every((c) => c[3] === HOLD && c[2] === TYPED), 'NON-VACUITY: both are typed daily holds').toBe(true)
    expect(pair(got.holds, TYPED, 'deep-device')).toEqual([2, 1])
    expect(got.holds.reduce((a, b) => a + b, 0)).toBe(3)        // nothing filed under another rule or trigger
    expect(takeSwitchCounts(), 'forgotten with the rest').toBe(null)
  })

  it('W2 two charts held by two rules: the switch counts under both', async () => {
    const a = member('D')
    const b = member('W')
    const t0 = typed('AAA', group(a, b))
    noteSwitchRoute(G, 'AAA', HOLD, SWITCH_HOLD_WHY.indexOf('promote'))
    noteSwitchRoute(G, 'AAA', HOLD, SWITCH_HOLD_WHY.indexOf('deep-short'))
    chartPainted(a.key, 'AAA', 300, 'full')
    chartPainted(b.key, 'AAA', 300, 'full')
    await frame(t0 + 80)
    const got = takeSwitchCounts()
    expect(pair(got.holds, TYPED, 'promote')).toEqual([1, 0])
    expect(pair(got.holds, TYPED, 'deep-short')).toEqual([1, 0])
  })

  it('W3 a group whose slowest route is prepare: no hold counted', async () => {
    const a = member('D')
    const b = member('5')
    const t0 = typed('AAA', group(a, b))
    noteSwitchRoute(G, 'AAA', HOLD, SWITCH_HOLD_WHY.indexOf('deep-device'))
    noteSwitchRoute(G, 'AAA', SWITCH_ROUTE.indexOf('prepare'))
    chartPainted(a.key, 'AAA', 300, 'full')
    chartPainted(b.key, 'AAA', 300, 'full')
    await frame(t0 + 80)
    const got = takeSwitchCounts()
    expect(got.cells[0][3], 'NON-VACUITY: the sample is the prepare\'s').toBe(SWITCH_ROUTE.indexOf('prepare'))
    expect(got.holds).toBeUndefined()
  })

  it('W4 no rule named: the report carries no holds at all', async () => {
    const m = member()
    const t0 = typed('AAA', group(m))
    noteSwitchRoute(G, 'AAA', HOLD)
    chartPainted(m.key, 'AAA', 300, 'full')
    await frame(t0 + 80)
    const got = takeSwitchCounts()
    expect(got.cells).toHaveLength(1)
    expect(Object.keys(got).sort()).toEqual(['cells', 'counters', 'rest', 'scr', 'v'])
  })

  it('W5 the beacon\'s rebuild carries holds, and drops a report whose holds are not whole numbers', async () => {
    const m = member()
    const t0 = typed('AAA', group(m))
    noteSwitchRoute(G, 'AAA', HOLD, SWITCH_HOLD_WHY.indexOf('deep-device'))
    chartPainted(m.key, 'AAA', 300, 'full')
    await frame(t0 + 80)
    const raw = takeSwitchCounts()
    const field = switchesField(raw)
    expect(field.holds).toEqual(raw.holds)
    expect(field.holds).toHaveLength(SWITCH_TRIGGER.length * SWITCH_HOLD_WHY.length * 2)
    expect(switchesField({ ...raw, holds: [...raw.holds.slice(1), 0.5] })).toBeUndefined()
    expect(switchesField({ ...raw, holds: 'x' })).toBeUndefined()
    const { holds, ...old } = raw
    expect(Object.keys(switchesField(old)).sort(), 'a report with none sends none').toEqual(['cells', 'counters', 'rest', 'scr', 'v'])
  })
})
