// chartSetup.copyLook — Undo byte-exact, and `to: 'all'` (Chart Settings → "Apply to all charts", AUDIT option 3, 11-29).
//   1. a card ALWAYS (risk confirm), naming every chart it changes, re-read from the live board when the member applies;
//   2. the source chart is never written;
//   3. Undo puts every chart's stored opts back byte for byte — a never-edited chart included (no `settings` key left);
//   the write is the product's own pages/charts/chartAppearanceAll.applyAppearanceToOtherCharts.
import { describe, it, expect } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability, shapeError } from './capabilities'
import { planOps, collectTargets, prepareOps, approvalBinding, bindingDrift } from './executor'
import { decideMode } from './policy'
import { commitPlan, undoEntry } from './runtime'
import { applyAppearanceToOtherCharts } from '../pages/charts/chartAppearanceAll'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { makeBoard } from './__fixtures__/board'
import { addWidgetTab } from '../pages/charts/widgetTabs'
import { addChartTab } from '../pages/charts/chartTabs'
import { parseLayout } from '../pages/charts/ChartsWorkspace'
import { WIDGET_REGISTRY } from '../widgets/registry'

registerBuiltins()
const CTX = { surface: 'charts' }
const LOOK = { chartType: 'line', bgMode: 'solid', background: '#101820' }
const boardOf = () => [
  { id: 'tl', type: 'chart', x: 0, y: 0, w: 12, h: 10, color: 'N', opts: { settings: { ...mergeChartSettings(null), ...LOOK }, tf: 'W' } },
  { id: 'tr', type: 'chart', x: 12, y: 0, w: 12, h: 10, color: 'N', opts: { tf: 'D' } },                                      // never edited
  { id: 'bl', type: 'chart', x: 0, y: 10, w: 12, h: 10, color: 'N', opts: { settings: { ...mergeChartSettings(null), logScale: true } } },
  { id: 'br', type: 'news', x: 12, y: 10, w: 12, h: 10, color: 'A', opts: {} },
]
function world(widgets = boardOf()) {
  const b = makeBoard(widgets, { 'N:tl': 'NVDA', 'N:tr': 'AMD', 'N:bl': 'MSFT' })
  b.host.prefs = { read: () => ({ chart_settings: null }) }
  return b
}
const looks = (state) => JSON.stringify(state.widgets.map(w => [w.id, w.opts, w.wtabs ?? null]))
const copy = (target, from, to = null) => ({ action: 'chartSetup.copyLook', target, args: { from, to } })
async function plan(host, ops) {
  const env = await prepareOps(ops)
  return { p: planOps(collectTargets(host, ['chart']), ops, env, CTX), env }
}

describe('Undo is byte-exact (the existing one-chart copy, the seam in ChartWidget mirrored by the fixture)', () => {
  it('N copyLooks onto charts that were never edited / edited: one Undo leaves every chart\'s stored look exactly as before', async () => {
    const { host, state } = world()
    const before = looks(state)
    const { p, env } = await plan(host, [copy('tr', 'tl'), copy('bl', 'tl')])
    expect(decideMode('apply', p)).toBe('propose')
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    expect(looks(state)).not.toBe(before)
    expect((await undoEntry(host, res.undo)).ok).toBe(true)
    expect(looks(state)).toBe(before)
    expect('settings' in state.widgets.find(w => w.id === 'tr').opts).toBe(false)     // not `settings: null`
  })
  it('a plan from before `to` existed (no key) is still the one-chart copy', () => {
    expect(shapeError('chartSetup.copyLook', { from: 'tl' })).toBe(null)
  })
})

describe('to: "all" — Apply to all charts', () => {
  it('a card listing every chart BY NAME; applied = the product\'s own result; the source untouched; Undo byte-exact', async () => {
    const { host, state } = world()
    const before = looks(state)
    const want = applyAppearanceToOtherCharts(state.widgets, { chartId: 'tl', tabId: null }, host.charts.read('tl').cs, mergeChartSettings(null))
    const { p, env } = await plan(host, [copy('tl', 'tl', 'all')])
    expect(p.ok).toBe(true)
    expect(decideMode('apply', p)).toBe('propose')
    expect(p.lines.join(' ')).toMatch(/to all 2 other charts \(Apply to all charts\): Chart tr, Chart bl$/)
    expect(looks(state)).toBe(before)
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    expect(state.widgets.map(w => w.opts)).toEqual(want.widgets.map(w => w.opts))
    expect(state.widgets[0].opts).toEqual(JSON.parse(before)[0][1])                      // the source is never written
    expect(state.widgets.find(w => w.id === 'tr').opts.tf).toBe('D')
    expect(state.widgets.find(w => w.id === 'bl').opts.settings.logScale).toBe(true)
    expect((await undoEntry(host, res.undo)).ok).toBe(true)
    expect(looks(state)).toBe(before)
  })
  it('the source is never a target: "all" with another chart as the target is refused', async () => {
    const { host } = world()
    const { p } = await plan(host, [copy('tr', 'tl', 'all')])
    expect(p.ok).toBe(false)
    expect(p.refusals[0].reason).toMatch(/never changed/)
  })
  it('resolved at CONFIRM: a chart added after the card → the approval drifts, and the write itself refuses; nothing changes', async () => {
    const { host, state } = world()
    const { p, env } = await plan(host, [copy('tl', 'tl', 'all')])
    const then = approvalBinding(p, host)
    state.widgets = [...state.widgets.filter(w => w.id !== 'br'), { id: 'n2', type: 'chart', x: 12, y: 10, w: 12, h: 10, color: 'N', opts: {} }]
    state.groupSyms['N:n2'] = 'TSLA'
    const after = looks(state)
    const { p: again } = await plan(host, [copy('tl', 'tl', 'all')])
    expect(bindingDrift(then, approvalBinding(again, host))).toBeTruthy()
    const res = await commitPlan(host, p, { env })                                         // even straight to the writer
    expect(res.ok).toBe(false)
    expect(looks(state)).toBe(after)
  })
  it('Undo is refused once a chart it changed was changed since, and changes nothing', async () => {
    const { host, state } = world()
    const { p, env } = await plan(host, [copy('tl', 'tl', 'all')])
    const res = await commitPlan(host, p, { env })
    state.widgets = state.widgets.map(w => (w.id === 'bl' ? { ...w, opts: { ...w.opts, tf: '60' } } : w))
    const after = looks(state)
    expect((await undoEntry(host, res.undo)).ok).toBe(false)
    expect(looks(state)).toBe(after)
  })
  it('is always a card (risk confirm), never applied silently', () => {
    expect(getCapability('chartSetup.copyLook').risk).toBe('confirm')
  })
})

// AUDIT (11-29): the board writer can SET a field, never remove one — so a chart widget with no `opts` key would come back
// from a to:'all' Undo as `opts: null`. Every widget the board model CREATES carries opts; a board LOADED as stored is kept
// as it was (parseLayout), so a legacy widget without opts is refused by to:'all' instead of being written un-undoably.
describe('every widget the board model creates has an `opts` key (the no-opts Undo edge stays out of reach)', () => {
  it('a widget tab of every registered type, made through the product’s addWidgetTab, carries an opts object', () => {
    const host = { id: 'w1', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 10, opts: {} }
    for (const type of Object.keys(WIDGET_REGISTRY)) {
      for (const opts of [undefined, null, {}, { a: 1 }]) {
        const t = addWidgetTab(host, { type, ...(opts === undefined ? {} : { opts }) }).wtabs.at(-1)
        expect(t.opts !== null && typeof t.opts === 'object' && !Array.isArray(t.opts), `${type} tab (${JSON.stringify(opts)})`).toBe(true)
      }
    }
  })
  it('a chart tab is born with its own settings (never a missing key)', () => {
    const t = addChartTab({}).chartTabs.at(-1)
    expect(t.settings && typeof t.settings === 'object').toBe(true)
  })
  it('a stored board is LOADED as it was — a widget saved without opts keeps no opts key (why to:all guards it)', () => {
    const l = parseLayout(JSON.stringify({ widgets: [{ id: 'old', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 10 }], cols: 24, version: 1 }))
    expect('opts' in l.widgets[0]).toBe(false)
  })
  it('to:all over a chart with no opts key is refused, and nothing is written', async () => {
    const { host, state } = world()
    // the board as the workspace holds it: `tr` was saved by an older writer with no opts key (the chart adapter still reads)
    const snap = host.widgets.snapshot
    host.widgets.snapshot = () => { const v = snap(); return { ...v, raw: v.raw.map(w => (w.id === 'tr' ? (({ opts: _o, ...rest }) => rest)(w) : w)) } }   // eslint-disable-line no-unused-vars
    const before = looks(state)
    const { p } = await plan(host, [copy('tl', 'tl', 'all')])
    expect(p.ok).toBe(false)
    expect(p.refusals[0].reason).toMatch(/could not undo this exactly/)
    expect(looks(state)).toBe(before)
  })
})
