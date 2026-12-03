// AUDIT-2 review (#3706, mutants Y1 / Y3): the board-at-each-op read FAILS CLOSED. When the executor's own planning of an earlier
// chart change cannot be read (executor.planOps THROWS — stubbed here for that op) and the words carry an exclusion cue, the chart is
// POSSIBLY excluded: every LATER op on it is dropped (asked), never written —
//   (a) a cue whose first reading already excludes another chart (two charts), and
//   (b) a cue whose first reading excludes NOTHING (one weekly chart, "…except the daily one": only step 1 could make it daily).
// Control: the same throw with no exclusion cue in the words drops nothing. Generated over cues × later ops. Pure: the gate alone.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability, getTargetKind } from './capabilities'
import { withoutExcludedCharts } from './spatialCheck'
import { makeBoard } from './__fixtures__/board'
import { bareSettings } from './testing/panelHarness'

// executor.planOps, real — except that it THROWS for a plan containing an op marked `__throw` (the unreadable change)
vi.mock('./executor', async (orig) => {
  const m = await orig()
  return { ...m, planOps: (targets, ops, ...rest) => { if ((ops || []).some(o => o?.__throw)) throw new Error('planOps: unreadable'); return m.planOps(targets, ops, ...rest) } }
})
registerBuiltins()
afterEach(() => { vi.restoreAllMocks() })

const board = (charts) => {
  const ws = charts.map(([, tf], i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf, settings: bareSettings() } }))
  return makeBoard(ws, Object.fromEntries(charts.map(([s], i) => [`N:w${i}`, s]))).host
}
const gate = (ops, text, host) => withoutExcludedCharts(ops, [text], { host, getTargetKind, getCapability })
const CUES = ['except', 'other than', 'apart from', 'excluding', 'but not']
const LATER = {
  bars: { say: 'to bars', op: { action: 'chart.setType', args: { type: 'bars' } } },
  log: { say: 'on a log scale', op: { action: 'chart.setScale', args: { scale: 'log' } } },
}
const STEP1 = { action: 'chart.setTimeframe', args: { timeframe: 'D' }, __throw: true }
const ROWS = CUES.flatMap(c => Object.keys(LATER).map(k => [c, k]))

describe('board at each op — an unreadable earlier change fails CLOSED', () => {
  it.each(ROWS)('(b) ONE weekly chart, first reading excludes nothing — "make it daily, then put every chart %s the daily one %s": step 1 unreadable → the later op is dropped', (cue, k) => {
    const host = board([['NVDA', 'W']])
    const text = `make it daily, then put every chart ${cue} the daily one ${LATER[k].say}`
    const g = gate([{ ...STEP1, target: 'w0' }, { ...LATER[k].op, target: 'w0' }], text, host)
    expect(g.ops.map(o => o.action)).toEqual(['chart.setTimeframe'])
    expect(g.dropped).toBe(1)
  })
  it.each(ROWS)('(a) weekly NVDA + daily SPY, first reading excludes SPY — "make NVDA daily, then put every chart %s the daily ones %s": step 1 on NVDA unreadable → the later op on NVDA is dropped', (cue, k) => {
    const host = board([['NVDA', 'W'], ['SPY', 'D']])
    const text = `make NVDA daily, then put every chart ${cue} the daily ones ${LATER[k].say}`
    const g = gate([{ ...STEP1, target: 'w0' }, { ...LATER[k].op, target: 'w0' }], text, host)
    expect(g.ops.map(o => o.action)).toEqual(['chart.setTimeframe'])
    expect(g.dropped).toBe(1)
  })
  it.each(Object.keys(LATER))('control: no exclusion cue in the words — "make it daily, then put it %s" with step 1 unreadable → nothing dropped', (k) => {
    const host = board([['NVDA', 'W']])
    const g = gate([{ ...STEP1, target: 'w0' }, { ...LATER[k].op, target: 'w0' }], `make it daily, then put it ${LATER[k].say}`, host)
    expect(g.dropped).toBe(0)
  })
  it('control: the stub throws only for the marked op (the real planner reads the same plan unmarked)', () => {
    const host = board([['NVDA', 'W']])
    const text = 'make it daily, then put every chart except the daily one to bars'
    const { __throw, ...readable } = STEP1
    expect(__throw).toBe(true)
    const g = gate([{ ...readable, target: 'w0' }, { ...LATER.bars.op, target: 'w0' }], text, host)
    expect(g.ops.map(o => o.action)).toEqual(['chart.setTimeframe'])     // read: the chart is daily at step 2 → bars dropped
  })
})
