// TRADINGVIEW'S OWN INTRADAY CAPTURES, ON A CHART THAT HOLDS OLDER BARS TOO. A capture's first row is TradingView's first
// bar; two weeks of other bars are put before it, the way our chart holds more history than TradingView runs on.
//   1. every deep capture of a US listing: the start found is the captured one, or refused; never another bar;
//   2. every bar-by-bar script captured on one: what we draw from that start equals TradingView's numbers on every bar.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'

// what stands between the chart and the bar-by-bar lane, when anything does
const LANE = vi.hoisted(() => ({ through: null }))
vi.mock('../../runtime/runtimeColumns.js', async (importOriginal) => {
  const own = await importOriginal()
  return { ...own, runtimeColumnsFor: (...a) => (LANE.through ? LANE.through(own.runtimeColumnsFor, ...a) : own.runtimeColumnsFor(...a)) }
})
import { runOurSide } from './ourSide'
import { loadCapture } from './harness'
import { compareCapture } from '../../../../../../../tools/vendor_harness/compare.mjs'
import { validateCapture } from '../../../../../../../tools/vendor_harness/schema.mjs'
import { tvRunStartStampOf } from '../../tvRunStartStamp'
import { tvRunStartOf } from '../../tvRunWindow'

const HARNESS = path.resolve(process.cwd(), '../tests/fixtures/vendor/harness')
const DAY = 86400
const EXCHANGE = { SPY: 'NYSE Arca', RDDT: 'NYSE' }
const older = (rows) => rows.filter((b) => b.t < rows[0].t + 14 * DAY)
  .map((b) => ({ t: b.t - 28 * DAY, o: b.o * 1.3, h: b.h * 1.3, l: b.l * 1.3, c: b.c * 1.3, v: b.v }))
const isExtended = (rows) => new Date((rows[0].t - 4 * 3600) * 1000).getUTCHours() < 8
const stampOf = (rows, chart, tf, sym) => tvRunStartStampOf({ bars: chart, tf, extended: isExtended(rows), sym, exchange: EXCHANGE[sym] })
const rowsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))

// one capture per symbol, timeframe, session and day (many scripts were captured on the same chart)
const DEEP = ['rolling-vwap-spy-5-2026-11-16', 'vw-udaily-expr-spy-5-2026-11-23', 'vw-lastbar-forming-spy-5-2026-11-20-insession',
  'vw-time-session-other-tf-spy-5-rth-2026-12-10', 'vw-udaily-expr-spy-15-2026-11-23', 'vw-ta-sar-spy-15-2026-12-10',
  'vw-udaily-expr-spy-60-2026-11-23', 'vw-time-session-other-tf-spy-60-rth-2026-12-10', 'vw-bool-cast-spy-60-2026-09-28',
  'vw-udaily-expr-rddt-5-2026-11-23', 'vw-lower-tf-bars-rddt-15-2026-11-16', 'vw-bar-origin-rddt-5-2026-10-02']
const REFUSED = new Set(['vw-udaily-expr-rddt-5-2026-11-23', 'vw-lower-tf-bars-rddt-15-2026-11-16'])

describe('the start found on TradingView\'s own bars', () => {
  it.each(DEEP)('%s', (name) => {
    const cap = JSON.parse(fs.readFileSync(path.join(HARNESS, `${name}.json`), 'utf8'))
    const rows = rowsOf(cap)
    const s = stampOf(rows, [...older(rows), ...rows], String(cap.timeframe), cap.symbol.name)
    if (s.proven) expect(s.t).toBe(rows[0].t)
    expect(s.proven, s.why).toBe(!REFUSED.has(name))
  })
})

describe('bar-by-bar scripts, held to what TradingView recorded', () => {
  afterEach(() => { LANE.through = null; vi.unstubAllEnvs() })
  it.each([
    ['vw-ta-sar-spy-15-2026-12-10', 20572],
    ['vw-w4-session-param-spy-5-2026-11-16', 20622],
    ['vw-w4-session-daymask-spy-60-2026-11-16', 23561],
    // (the product refuses a currency pair; the start is given here to compare the values)
    ['vw-w4-session-daymask-btcusd-60-2026-11-16', 25216],
  ])('%s: every value on every one of %i bars', (name, bars) => {
    for (const k of ['OBJECTS_ONLY_PANE', 'RUNTIME_PANE', 'MEMBER_PANE']) vi.stubEnv(`VITE_PINE_${k}_ENABLED`, '1')
    const { capture } = loadCapture(path.join(HARNESS, `${name}.json`))
    let started = 0
    LANE.through = (run, def, rows, inputs, ctx) => {
      if (rows.length < 1000) return run(def, rows, inputs, ctx)
      const before = older(rows)
      const chart = [...before, ...rows]
      const real = stampOf(rows, chart, ctx.tf, capture.symbol.name)
      const stamp = EXCHANGE[capture.symbol.name] ? real : { ...real, proven: true, t: rows[0].t }
      const cols = run(def, chart, inputs, { ...ctx, historyFromListing: false, tvRunStart: stamp })
      expect(tvRunStartOf(cols)).toEqual({ t: rows[0].t, cut: before.length })
      started += 1
      return Object.fromEntries(Object.entries(cols).map(([k, c]) => [k, c.slice(before.length)]))
    }
    const view = { ...capture, history: { startsAtBar0: true, why: 'the capture begins on the first bar of the run' } }
    const v = compareCapture(view, runOurSide(view), { integrity: validateCapture(capture) })
    expect(started).toBeGreaterThan(0)
    expect(capture.bars.rows).toHaveLength(bars)
    expect(v.plots.map((p) => p.verdict)).toEqual(v.plots.map(() => 'MATCH'))
    expect(v.verdict).toBe('MATCH')
  }, 60000)
})
