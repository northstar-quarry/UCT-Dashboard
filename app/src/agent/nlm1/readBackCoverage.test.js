// READ-BACK COVERAGE (12-08, C:/w/pl-notes/V2-FUNDAMENTALS-1208.md): each verifier readBackStepPlan gained (stepPlans
// boardVerdict) reads ONLY what the board already holds, and says true (the change is on the board: STUCK), false (it is not:
// REVERTED) or null (no verdict, so no line). Real capabilities and target kinds over the board fixture; the "stuck" state
// is produced by the capability's own apply, the "reverted" state is the board as it was.
import { describe, it, expect, beforeAll } from 'vitest'
import { registerBuiltins } from '../builtins'
import { makeBoard } from '../__fixtures__/board'
import { getCapability, getTargetKind } from '../capabilities'
import { indicatorEditsRef } from '../capabilities/indicatorEdits'
import { ELIGIBLE_SETTINGS, settingDescriptor } from '../../components/chart/chartSettingsDescriptors'
import { boardVerdict, readBackStepPlan, REAPPLY_ACTIONS } from './stepPlans'

beforeAll(() => { registerBuiltins() })

const board1 = (settings = {}) => makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'N', opts: { settings } }], { 'N:c1': 'NVDA' })
const kindOf = (action) => getTargetKind(getCapability(action).target)
/** the board after the step STUCK: the capability's own apply, written where the chart keeps its settings */
function stick(board, action, args, ref = 'c1') {
  const k = kindOf(action)
  const snap = k.read(board.host, ref)
  const st = k.stateOf(snap)
  const next = getCapability(action).apply(st, args, { target: snap, peer: () => null })
  expect(next).not.toBe(st)                                    // the step is a real change on this board
  board.state.widgets.find(w => w.id === ref).opts.settings = next.cs
}
const step = (action, args, target = 'c1') => ({ action, target, args })
const boolSetting = () => [...ELIGIBLE_SETTINGS].map(d => d?.id ?? d).find(n => settingDescriptor(n)?.type === 'bool')

describe('read-back coverage: the re-apply verifiers (the capability\'s own apply returns the same state when it is there)', () => {
  const CASES = [
    ['chart.setScale', { scale: 'log' }],
    ['chart.setType', { type: 'line' }],
    ['chart.setSession', { mode: 'extended' }],
    ['chart.compare', { add: ['QQQ'], remove: null, clear: null }],
  ]
  for (const [action, args] of CASES) {
    it(`${action}: REVERTED → false, STUCK → true`, () => {
      const b = board1()
      expect(boardVerdict(b.host, step(action, args), 'c1')).toBe(false)
      stick(b, action, args)
      expect(boardVerdict(b.host, step(action, args), 'c1')).toBe(true)
    })
  }
  it('chart.setSetting: REVERTED → false, STUCK → true', () => {
    const name = boolSetting()
    expect(name).toBeTruthy()
    const b = board1()
    const cur = getCapability('chart.setSetting')
    const k = kindOf('chart.setSetting')
    const st = k.stateOf(k.read(b.host, 'c1'))
    // the value the chart does NOT have now
    const want = cur.apply(st, { setting: name, value: true }) === st ? false : true
    expect(boardVerdict(b.host, step('chart.setSetting', { setting: name, value: want }), 'c1')).toBe(false)
    stick(b, 'chart.setSetting', { setting: name, value: want })
    expect(boardVerdict(b.host, step('chart.setSetting', { setting: name, value: want }), 'c1')).toBe(true)
  })
  it('chart.compare with clear: no verdict (a clear re-applies as a fresh state)', () => {
    expect(boardVerdict(board1().host, step('chart.compare', { add: null, remove: null, clear: true }), 'c1')).toBeNull()
  })
  it('the covered set is exactly the vetted one', () => {
    expect([...REAPPLY_ACTIONS].sort()).toEqual(['chart.compare', 'chart.setScale', 'chart.setSession', 'chart.setSetting', 'chart.setType'])
  })
})

describe('read-back coverage: indicator.remove, watchlist.add, drawing.addLevel', () => {
  const withRsi = () => ({ indicatorInstances: [{ instanceId: 'inst:rsi:1', defId: 'rsi', inputs: {} }] })
  it('indicator.remove: the instance still there (REVERTED) → false; gone (STUCK) → true; no instance arg → null', () => {
    const b = board1(withRsi())
    const target = indicatorEditsRef('c1')
    const rows = kindOf('indicator.remove').read(b.host, target)?.rows || []
    expect(rows.some(r => r.instanceId === 'inst:rsi:1')).toBe(true)                // the fixture really has it
    expect(boardVerdict(b.host, step('indicator.remove', { instance: 'inst:rsi:1' }, target), 'c1')).toBe(false)
    b.state.widgets[0].opts.settings = { indicatorInstances: [] }
    expect(boardVerdict(b.host, step('indicator.remove', { instance: 'inst:rsi:1' }, target), 'c1')).toBe(true)
    expect(boardVerdict(b.host, step('indicator.remove', {}, target), 'c1')).toBeNull()
  })
  const listHost = (symbols) => ({ watchlists: { snapshot: () => [{ id: 'wl1', name: 'Swing', items: symbols.map((sym, i) => ({ id: `i${i}`, sym })) }] } })
  it('watchlist.add: a ticker missing (REVERTED) → false; all there (STUCK) → true; a non-ticker word or a reference → null', () => {
    expect(boardVerdict(listHost(['AAPL']), step('watchlist.add', { symbols: ['nvda'] }, 'wl1'), null)).toBe(false)
    expect(boardVerdict(listHost(['AAPL', 'NVDA']), step('watchlist.add', { symbols: ['nvda'] }, 'wl1'), null)).toBe(true)
    expect(boardVerdict(listHost(['AAPL', 'NVDA']), step('watchlist.add', { symbols: ['NVDA', 'AMD'] }, 'wl1'), null)).toBe(false)   // one of two missing
    expect(boardVerdict(listHost(['AAPL']), step('watchlist.add', { symbols: ['nvidia corp'] }, 'wl1'), null)).toBeNull()
    expect(boardVerdict(listHost(['AAPL']), step('watchlist.add', { symbols: { from: 'lastScreen', top: 5 } }, 'wl1'), null)).toBeNull()
    expect(boardVerdict(listHost(['AAPL']), step('watchlist.add', { symbols: ['NVDA'] }, 'wl9'), null)).toBeNull()   // list unreadable
  })
  const drawHost = (drawings) => ({ drawings: { read: () => ({ drawings, defaults: {}, symbol: 'NVDA' }) } })
  it('drawing.addLevel: no line at the price (REVERTED) → false; the line there (STUCK) → true; no price → null', () => {
    const line = (price) => ({ id: 'd1', type: 'horizontal', points: [{ price }] })
    expect(boardVerdict(drawHost([line(99)]), step('drawing.addLevel', { price: 100 }, 'dr:NVDA'), null)).toBe(false)
    expect(boardVerdict(drawHost([line(100)]), step('drawing.addLevel', { price: 100 }, 'dr:NVDA'), null)).toBe(true)
    expect(boardVerdict(drawHost([{ id: 'd2', type: 'trendline', points: [{ price: 100 }] }]), step('drawing.addLevel', { price: 100 }, 'dr:NVDA'), null)).toBe(false)
    expect(boardVerdict(drawHost([line(100)]), step('drawing.addLevel', { price: null }, 'dr:NVDA'), null)).toBeNull()
  })
})

describe('read-back coverage: never a false "not done"', () => {
  it('an action with no verifier, an unreadable target, or a reader that throws → null', () => {
    expect(boardVerdict(board1().host, step('chart.applyTheme', { theme: 'nord' }), 'c1')).toBeNull()
    expect(boardVerdict(board1().host, step('chart.setScale', { scale: 'log' }, 'c9'), 'c9')).toBeNull()
    const boom = { charts: { read: () => { throw new Error('x') }, list: () => [] } }
    expect(boardVerdict(boom, step('chart.setScale', { scale: 'log' }), 'c1')).toBeNull()
  })
  it('readBackStepPlan: a REVERTED covered step is missed; STUCK is in place; a relative timeframe step gets no verdict', async () => {
    const b = board1()
    const plan = (s) => ({ steps: [{ ...s, index: 0, id: null, alias: null, chart: null }], before: new Map() })
    let rb = await readBackStepPlan(plan(step('chart.setScale', { scale: 'log' })), b.host, { reached: true })
    expect(rb.missed.map(m => m.action)).toEqual(['chart.setScale'])
    stick(b, 'chart.setScale', { scale: 'log' })
    rb = await readBackStepPlan(plan(step('chart.setScale', { scale: 'log' })), b.host, { reached: true })
    expect(rb.missed).toEqual([])
    expect(rb.total).toBe(1)
    rb = await readBackStepPlan(plan(step('chart.setTimeframe', { timeframe: 'next' })), b.host, { reached: true })
    expect(rb.missed).toEqual([])
    expect(rb.total).toBe(0)
  })
})
