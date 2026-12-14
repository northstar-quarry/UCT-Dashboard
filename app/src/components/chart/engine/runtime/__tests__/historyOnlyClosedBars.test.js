// @vitest-environment node
// app/src/components/chart/engine/runtime/__tests__/historyOnlyClosedBars.test.js
//
// ⭐⭐ OWNER RULING (2026-12-10, "count closed-bar drawings as served") — END TO END THROUGH THE REAL RUNTIME LANE.
// A history-only script (G6: it reads `barstate.*`) on a chart whose newest bar is forming is run on the closed bars
// before it, as closed history, and the forming bar is withheld by name. Hand-unrolled over five bars:
//   plot(barstate.isconfirmed ? close : -1)   closed history: every drawn bar is confirmed, so it is its close
//   plot(barstate.islast ? 1 : 0)             the last CLOSED bar (index 3) is the run's last bar
// The forming bar (index 4) carries nothing at all.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import { computeFor, registerRuntimeLane, columnErrors } from '../../nativeRegistry'
import { chartClockReport } from '../../astColumns'
import { runtimeColumnsFor } from '../runtimeColumns'
import { runtimeObjectsOf } from '../runtimeObjects'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../../runtimePaneGate'
import {
  setRuntimeKillList, __resetRuntimeAllowList, __resetRuntimeListsRecheck, setRuntimeCapabilityAdmission,
  latchRuntimeAdmission, __resetRuntimeAdmission, runtimeSourceHash, RUNTIME_FORMING_GUARD,
} from '../../runtimeKill'

const SRC = '//@version=5\nindicator("closed bars")\nplot(barstate.isconfirmed ? close : -1)\nplot(barstate.islast ? 1 : 0)\n'
const H = runtimeSourceHash(SRC)
const DEF = {
  id: 'u_00000000c1b5', version: 1,
  compute: { kind: 'runtime', source: SRC, outputs: { conf: 0, last: 1 } },
  plots: [{ key: 'conf' }, { key: 'last' }],
}
const BARS = [10, 11, 12, 13, 14].map((c, i) => ({ t: 1700006400 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 100 }))
const run = (newestBarIsForming) => computeFor(DEF, BARS, {}, { tf: 'D', newestBarIsForming })
const arr = (col) => Array.from(col)

beforeEach(() => {
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __resetRuntimePanePermission()
  __permitRuntimePaneForTests()
  __resetRuntimeAllowList()
  __resetRuntimeAdmission()
  setRuntimeKillList([])
  __resetRuntimeListsRecheck()
  setRuntimeCapabilityAdmission(true)
  registerRuntimeLane(runtimeColumnsFor)
})
afterEach(() => {
  registerRuntimeLane(null)
  __resetRuntimeAdmission()
  vi.unstubAllEnvs()
})

describe('a history-only script on a forming chart, through the real lane', () => {
  it('the four closed bars are drawn as closed history; the forming bar is withheld by name', () => {
    latchRuntimeAdmission(H, { admitted: true, historyOnly: true, historyOnlyIds: ['realtime-state'] })
    const out = run(true)
    expect(columnErrors(out)).toEqual({})
    expect(arr(out.conf)).toEqual([10, 11, 12, 13, NaN])
    expect(arr(out.last)).toEqual([0, 0, 0, 1, NaN])
    const held = chartClockReport(out).withheld
    expect(held.map((r) => r.code)).toEqual([RUNTIME_FORMING_GUARD])
  })

  it('CONTROL: the newest bar closed — all five bars drawn, the last is bar 4, nothing withheld', () => {
    latchRuntimeAdmission(H, { admitted: true, historyOnly: true, historyOnlyIds: ['realtime-state'] })
    const out = run(false)
    expect(arr(out.conf)).toEqual([10, 11, 12, 13, 14])
    expect(arr(out.last)).toEqual([0, 0, 0, 0, 1])
    expect(chartClockReport(out)).toBeNull()
  })

  it('CONTROL: admitted without the restriction, a forming chart is run whole and the forming bar is NOT confirmed', () => {
    latchRuntimeAdmission(H, { admitted: true })
    const out = run(true)
    expect(arr(out.conf)).toEqual([10, 11, 12, 13, -1])
    expect(arr(out.last)).toEqual([0, 0, 0, 0, 1])
  })
})

// The DRAWINGS (run-owned): a label made on the last bar stands on the last CLOSED bar, with that bar's close.
const DSRC = '//@version=5\nindicator("closed drawings", overlay = true)\nif barstate.islast\n    label.new(bar_index, high, str.tostring(close))\nplot(close)\n'
const DH = runtimeSourceHash(DSRC)
const DDEF = {
  id: 'u_00000000c1b6', version: 1,
  compute: { kind: 'runtime', source: DSRC, outputs: { c: 0 }, objects: true },
  plots: [{ key: 'c' }],
}
describe('its drawings, through the real lane', () => {
  const labels = (out) => (runtimeObjectsOf(out) || { live: [] }).live.filter((o) => o.family === 'label')

  it('the last-bar label is drawn on the last CLOSED bar (index 3, text "13"); nothing on the forming bar', () => {
    latchRuntimeAdmission(DH, { admitted: true, historyOnly: true, historyOnlyIds: ['realtime-state'] })
    const out = computeFor(DDEF, BARS, {}, { tf: 'D', newestBarIsForming: true })
    expect(columnErrors(out)).toEqual({})
    const l = labels(out)
    expect(l).toHaveLength(1)
    expect(JSON.stringify(l[0])).toContain('"13"')
    expect(JSON.stringify(l[0])).not.toContain('"14"')
  })

  it('CONTROL: the newest bar closed — the label stands on bar 4 with "14"', () => {
    latchRuntimeAdmission(DH, { admitted: true, historyOnly: true, historyOnlyIds: ['realtime-state'] })
    const out = computeFor(DDEF, BARS, {}, { tf: 'D', newestBarIsForming: false })
    const l = labels(out)
    expect(l).toHaveLength(1)
    expect(JSON.stringify(l[0])).toContain('"14"')
  })

  it('a tick that moves only the newest bar asks the run nothing new; a corrected finished bar, and `timenow`, do', () => {
    const asked = []
    registerRuntimeLane((def, bars, inputs, ctx) => { asked.push(bars); return runtimeColumnsFor(def, bars, inputs, ctx) })
    const ask = (def, bars) => computeFor(def, bars, {}, { tf: 'D', newestBarIsForming: true })
    latchRuntimeAdmission(H, { admitted: true, historyOnly: true, historyOnlyIds: ['realtime-state'] })
    const tick = (c) => BARS.map((b, i) => (i === 4 ? { ...b, c } : { ...b }))
    ask(DEF, tick(14)); ask(DEF, tick(15))
    expect(asked[1]).toBe(asked[0])
    const fixed = BARS.map((b, i) => (i === 1 ? { ...b, c: 11.5 } : { ...b }))
    expect(arr(ask(DEF, fixed).conf)).toEqual([10, 11.5, 12, 13, NaN])
    expect(asked[2]).not.toBe(asked[0])
    const volume = BARS.map((b, i) => (i === 1 ? { ...b, v: 7 } : { ...b }))
    ask(DEF, volume)
    expect(asked[3]).not.toBe(asked[0])
    const source = `${SRC}// timenow\n`
    latchRuntimeAdmission(runtimeSourceHash(source), { admitted: true, historyOnly: true, historyOnlyIds: ['realtime-state'] })
    const clock = { ...DEF, compute: { ...DEF.compute, source } }
    ask(clock, tick(14)); ask(clock, tick(15))
    expect(asked[5]).not.toBe(asked[4])
  })
})
