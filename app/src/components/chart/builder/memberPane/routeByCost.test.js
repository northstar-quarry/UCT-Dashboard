// app/src/components/chart/builder/memberPane/routeByCost.test.js
//
// ⭐⭐ ROUTE BY COST (Engine 73 (#1711)) — the member door, on committed scripts measured in
// docs/pine/evidence/2026-11-17-host-lane-cost/EVIDENCE.md. A host document whose recurrences cost
// more than a long task moves to the runtime lane only when that lane builds it, admits it and draws
// the same picture; anything else keeps the host answer, and with the runtime pane off nothing moves.
// The moved script computes the same values on both lanes (the last block).
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { memberPaneDefinition } from './memberPaneDefinition'
import { COST_ROUTE_SURFACE } from './costRoute'
import { parityOf } from './costRouteParity'
import * as registry from '../../engine/nativeRegistry'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../../engine/runtimePaneGate'
import {
  __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList, __resetRuntimeAdmission,
  setRuntimeCapabilityAdmission, latchRuntimeAdmission, runtimeSourceHash,
} from '../../engine/runtimeKill'
import { setRuntimeDoorClock } from '../../engine/runtime/runtimeColumns'
import { setOffListingCurtainEnabled as __e102Curtain } from '../../engine/runtime/runtimeColumns.js'
import { beforeAll as __e102BeforeAll, afterAll as __e102AfterAll } from 'vitest'
// ⛔ (e102, 2026-11-27) the off-listing curtain is OFF in production (`runtimeCurtainOff.rail.test.js`): these rails
// test its machinery, so they turn it on for this file
__e102BeforeAll(() => { __e102Curtain(true) })
__e102AfterAll(() => { __e102Curtain(false) })

const REPO = path.resolve(__dirname, '../../../../../..')
const script = (slug) => fs.readFileSync(path.join(REPO, 'corpus', 'committed', `${slug}.pine`), 'utf8')
// measured (5,000 daily bars): host 13.8 s, runtime 4.9 ms; same picture
const TWIN_RANGE = 'twin-range-filter__xF3L2PeXm7'
// host 6.5 s; same picture since engine 129 (its bands were not drawn by the run before it)
const KELTNER = 'keltner-center-of-gravity-channel__e4a81d76f6'
// the run draws the same bands, without the member's "Fills" colour setting the host document offers
const SESSION_HILO = 'session-hilo__WM2g5GtC4h'
// host 17.0 s; the runtime lane declines it (`runtime:function-global-state`)
const PMAX = 'pmax-explorer__jN9HBNhynF'
// host 4.6 ms, no recurrence
const ATR_BANDS = 'atr-bands__ad60b125e6'
// host 82 ms, runtime 8.9 ms; same picture; cheap enough to compute in a rail
const TREND_DURATION = 'trend-duration-forecast-chartprime__2c5c233f31'

const memberView = () => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '0')
}
const runtimeView = () => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
}
const kindOf = (built) => built && built.ok && built.definition && built.definition.compute && built.definition.compute.kind

afterEach(() => {
  vi.unstubAllEnvs()
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
})

describe('route by cost — the door', () => {
  it('⭐ an expensive host document the runtime lane draws the same is MOVED there', () => {
    runtimeView()
    const built = memberPaneDefinition({ source: script(TWIN_RANGE), id: 'u_member-pane-cost' })
    expect(kindOf(built)).toBe('runtime')
    expect(built.costRoute).toMatchObject({ moved: true })
    expect(built.costRoute.cost.over).toBe(true)
    expect(built.costRoute.cost.stepsPerBar).toBeGreaterThan(540)
    // the member reads WHY it is drawn bar by bar: its cost, never "a formula cannot hold it"
    const drawn = (built.notes || []).find((n) => n && n.name === 'Drawn bar by bar')
    expect(drawn && drawn.note).toMatch(/hold the chart for a noticeable time on every update/)
    expect(drawn.note).not.toMatch(/single formula per line/)
  })

  it('⛔ with the runtime pane off (a viewer the stage does not reach) nothing moves and nothing is asked', () => {
    memberView()
    const built = memberPaneDefinition({ source: script(TWIN_RANGE), id: 'u_member-pane-cost' })
    expect(kindOf(built)).toBe('ast')
    expect(built.costRoute).toBeUndefined()
  })

  it('⭐ engine 129: keltner moves, because the run draws every band the formula lane draws', () => {
    runtimeView()
    const built = memberPaneDefinition({ source: script(KELTNER), id: 'u_member-pane-cost' })
    expect(kindOf(built)).toBe('runtime')
    expect(built.costRoute).toMatchObject({ moved: true })
    const bands = (def) => def.plots.filter((p) => p.fill).length
    expect(bands(built.definition)).toBe(12)
    expect(bands(built.costRoute.ordinary)).toBe(12)
  })

  it('⛔ a runtime document that draws a different picture keeps the host answer (session-hilo\'s fill colour setting)', () => {
    runtimeView()
    const built = memberPaneDefinition({ source: script(SESSION_HILO), id: 'u_member-pane-cost' })
    expect(kindOf(built)).toBe('ast')
    expect(built.costRoute).toMatchObject({ moved: false, code: COST_ROUTE_SURFACE })
    expect(built.costRoute.why).toMatch(/the colour setting of its fills/)
  })

  it('⭐⭐ engine 152: a drawing whose formula is past the size one may have here is the run\'s, and a shorter one stays', () => {
    runtimeView()
    const src = (n) => ['//@version=5', 'indicator("Highest of a list", overlay = true)', 'var w = array.new_float()', 'if close > open', '    w.unshift(high)',
      `if w.size() > ${n}`, '    w.pop()', 'if close < open', '    label.new(bar_index, w.max(), "top")', 'plot(close)'].join('\n')
    const long = memberPaneDefinition({ source: src(20), id: 'u_member-pane-cost' })
    expect(kindOf(long)).toBe('runtime')
    expect(long.costRoute).toMatchObject({ moved: true })
    expect(long.notes.find((n) => n && n.name === 'Drawn bar by bar').note).toMatch(/too long to be drawn as one formula/)
    expect(kindOf(memberPaneDefinition({ source: src(5), id: 'u_member-pane-cost' }))).toBe('ast')
  })

  it('⛔ a script the runtime lane declines keeps the host answer, with the decline\'s own code', () => {
    runtimeView()
    expect(memberPaneDefinition({ source: script(PMAX), id: 'u_member-pane-cost' }).costRoute.moved).toBe(true)
    // the same script with one line more, which asks for hours: the run does not read them on a daily chart
    const built = memberPaneDefinition({ source: `${script(PMAX)}\nplot(security(syminfo.tickerid, "60", rsi(close, 14)))\n`, id: 'u_member-pane-cost' })
    expect(kindOf(built)).toBe('ast')
    expect(built.costRoute).toMatchObject({ moved: false, code: 'pine:request' })
  })

  it('⛔ a script not graded for the runtime lane keeps the host answer', () => {
    runtimeView()
    __resetRuntimeAllowList()
    const built = memberPaneDefinition({ source: script(TWIN_RANGE), id: 'u_member-pane-cost' })
    expect(kindOf(built)).toBe('ast')
    expect(built.costRoute).toMatchObject({ moved: false, code: 'runtime:not-yet-graded' })
  })

  it('⭐ production\'s admission (no test grant): the server\'s latched verdict admits it, and it moves', () => {
    runtimeView()
    __resetRuntimeAllowList()
    __resetRuntimeAdmission()
    setRuntimeCapabilityAdmission(true)
    const source = script(TWIN_RANGE)
    // no verdict yet: the run declines ("still being checked") and the host answer stands
    const pending = memberPaneDefinition({ source, id: 'u_member-pane-cost' })
    expect(kindOf(pending)).toBe('ast')
    expect(pending.costRoute).toMatchObject({ moved: false, code: 'runtime:not-yet-graded' })
    latchRuntimeAdmission(runtimeSourceHash(source), { admitted: true })
    const built = memberPaneDefinition({ source, id: 'u_member-pane-cost' })
    expect(kindOf(built)).toBe('runtime')
    expect(built.costRoute).toMatchObject({ moved: true })
    __resetRuntimeAdmission()
  })

  it('a cheap host document is not offered at all (control: the route only reads cost)', () => {
    runtimeView()
    const built = memberPaneDefinition({ source: script(ATR_BANDS), id: 'u_member-pane-cost' })
    expect(kindOf(built)).toBe('ast')
    expect(built.costRoute).toBeUndefined()
  })
})

describe('route by cost — the moved script computes the same values on both lanes', () => {
  const cap = JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'vendor', 'harness',
    'vw-deadband-ticks-aapl-1d-2026-09-28.json'), 'utf8'))
  const barsOf = (rows) => rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const symbol = { ticker: 'AAPL', exchange: 'NASDAQ' }

  const columnsOf = (built, bars, ctx) => {
    const { installed } = registry.installUserDefinitions([built.definition])
    expect(installed).toHaveLength(1)
    try {
      return registry.computeFor(installed[0], bars, undefined, ctx)
    } finally {
      registry.uninstallUserDefinition(installed[0].id)
    }
  }

  it.each([
    ['from the listing (a member\'s deep daily chart)', cap.bars.rows, true],
    ['over the newest 5,000 bars', cap.bars.rows.slice(-5000), false],
  ])('%s: every bar both lanes draw is equal, and no output is lost', (_name, rows, fromListing) => {
    const source = script(TREND_DURATION)
    memberView()
    const host = memberPaneDefinition({ source, id: 'u_member-pane-cost' })
    vi.unstubAllEnvs()
    runtimeView()
    const run = memberPaneDefinition({ source, id: 'u_member-pane-cost' })
    expect(kindOf(host)).toBe('ast')
    expect(kindOf(run)).toBe('runtime')
    const ctx = { tf: 'D', newestBarIsForming: false, historyFromListing: fromListing, symbol }
    setRuntimeDoorClock(() => 0)
    let rows2
    let control
    try {
      const runCols = columnsOf(run, barsOf(rows), ctx)
      vi.unstubAllEnvs()
      memberView()
      const hostCols = columnsOf(host, barsOf(rows), ctx)
      rows2 = parityOf(host, hostCols, run, runCols)
      // ⛔ CONTROL — the comparison can fail: one run value moved by 0.1% is reported as a difference
      const perturbed = { ...runCols }
      const k = Object.keys(perturbed).find((key) => {
        const c = perturbed[key]
        return c && typeof c.length === 'number' && Number.isFinite(c[c.length - 1]) && c[c.length - 1] !== 0
      })
      expect(k).toBeTruthy()
      const col = Float64Array.from(perturbed[k])
      col[col.length - 1] *= 1.001
      perturbed[k] = col
      control = parityOf(host, hostCols, run, perturbed)
    } finally {
      setRuntimeDoorClock(null)
    }
    expect(control.reduce((n, r) => n + (r.differ || 0), 0)).toBe(1)
    const compared = rows2.filter((r) => Number.isInteger(r.bars))
    expect(compared.length).toBeGreaterThan(0)                  // non-vacuity: something was compared
    expect(rows2.filter((r) => r.runtime === 'absent' || r.host === 'absent')).toEqual([])
    for (const r of compared) {
      expect({ output: r.output, differ: r.differ }).toEqual({ output: r.output, differ: 0 })
      expect(r.equal).toBeGreaterThan(0)
    }
    if (fromListing) {
      // from the listing both lanes compute every bar: equal everywhere, nothing withheld on one side only
      for (const r of compared) expect([r.hostOnly, r.runOnly]).toEqual([0, 0])
    }
  }, 120000)
})

// ⭐⭐ ENGINE 133 — the other reason a host document moves: a call in code that runs on some bars only. The formula lane
// refuses such a plot on every chart whose bars skip its block (`pine:block`); the run counts it as TradingView does.
describe('a calculation in code that skips bars — the door', () => {
  const v6 = (...body) => ['//@version=6', 'indicator("t")', ...body].join('\n')
  const SKIPS = v6('float a = na', 'if close > open', '    a := ta.sma(close, 5)', 'plot(a, "A")', 'plot(close, "C")')
  const door = (source) => memberPaneDefinition({ source, id: 'u_member-pane-skips' })

  it('⭐ an average in an `if` on the price is drawn bar by bar, and says why', () => {
    runtimeView()
    const built = door(SKIPS)
    expect(kindOf(built)).toBe('runtime')
    expect(built.costRoute).toMatchObject({ moved: true })
    expect(built.costRoute.cost.over).toBe(false)
    // (a chart that does not start at the listing still draws the formula lane's form)
    expect(built.costRoute.ordinary.meta.blockRuns.keys).toHaveLength(1)
    const drawn = (built.notes || []).find((n) => n && n.name === 'Drawn bar by bar')
    expect(drawn && drawn.note).toMatch(/sits in code that runs on some bars only, and is counted over those bars/)
  })

  it('⛔ an `if` on the timeframe alone never skips a bar and runs again: it stays on the formula lane', () => {
    runtimeView()
    const built = door(SKIPS.replace('close > open', 'timeframe.isdaily'))
    expect(kindOf(built)).toBe('ast')
    expect(built.costRoute).toBeUndefined()
  })

  it('⛔ nor does an `if` on the script\'s own setting (the built-in VWAP\'s "Hide VWAP on 1D or Above")', () => {
    runtimeView()
    const built = door(v6('hide = input(false, "Hide on 1D")', 'float a = na', 'if not (hide and timeframe.isdwm)', '    a := ta.sma(close, 5)', 'plot(a, "A")'))
    expect(kindOf(built)).toBe('ast')
    expect(built.definition.meta.blockRuns.keys).toHaveLength(1)
    expect(built.costRoute).toBeUndefined()
  })

  it('⛔ with the runtime pane off nothing moves', () => {
    memberView()
    const built = door(SKIPS)
    expect(kindOf(built)).toBe('ast')
    expect(built.costRoute).toBeUndefined()
  })
})
