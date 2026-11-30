// UCT Agent — widget.mergeAsTab (owner 2026-11-30: "Float merge: YES. Allow the Agent to merge chart widgets as tabs without
// re-enabling floating windows. Preserve Undo."). Against the REAL registry, planner, runtime and Undo, the real host widget
// source (host.buildWidgetSource, through the board fixture) and the product's own merge (ChartsWorkspace
// mergeWidgetIntoTab, the board's `mergeTab` seam). No model, no network.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { registerBuiltins } from './builtins'
import { buildContext } from './capabilities'
import { planOps, collectTargets, prepareOps } from './executor'
import { commitPlan, undoEntry } from './runtime'
import { makeBoard } from './__fixtures__/board'
import { mergeWidgetIntoTab } from '../pages/charts/ChartsWorkspace'
import { chartEffects, movedIntoTabs } from './chartRail'
import { stateEffects } from './stateRail'

registerBuiltins()
const CTX = { surface: 'charts' }
beforeEach(() => { globalThis.fetch = vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })) })
afterEach(() => { vi.restoreAllMocks() })

async function plan(host, ops) {
  buildContext(host, CTX)
  const env = await prepareOps(ops)
  return { p: planOps(collectTargets(host, ['board']), ops, env, CTX), env }
}
async function run(host, ops) {
  const { p, env } = await plan(host, ops)
  expect(p.ok, JSON.stringify(p.refusals)).toBe(true)
  const res = await commitPlan(host, p, { env, ctx: CTX })
  expect(res.ok, JSON.stringify(res.failed)).toBe(true)
  return { p, res }
}
const merge = (widget, into) => [{ action: 'widget.mergeAsTab', target: 'board', args: { widget, into } }]
// every widget byte for byte (its own key order included), whatever its place in the array
const bytes = (ws) => JSON.stringify([...ws].sort((a, b) => (a.id < b.id ? -1 : 1)))

const WIDGETS = () => [
  { id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'A', opts: { tf: 'W', settings: { chartType: 'bars' } } },
  { id: 'news-1', type: 'news', x: 12, y: 0, w: 12, h: 10, color: 'B', opts: { filter: 'top' } },
  { id: 'wl-1', type: 'watchlist', x: 12, y: 10, w: 12, h: 10, color: 'A', opts: { watchKey: 'abc', watchName: 'Swing' } },
]
const board = (widgets = WIDGETS(), opts = {}) => makeBoard(widgets, { A: 'AAPL', B: 'MSFT' }, { mergeTab: mergeWidgetIntoTab, ...opts })

describe('the seam: ChartsWorkspace mergeWidgetIntoTab (pure; any widget, floating or on the grid)', () => {
  it('moves the source\'s {type, color, opts} in as a new shown tab of the target, keeps the target\'s cell, removes the source', () => {
    const ws = WIDGETS()
    const before = JSON.stringify(ws)
    const out = mergeWidgetIntoTab(ws, 'wl-1', 'news-1')
    expect(JSON.stringify(ws)).toBe(before)                                         // pure: the input is untouched
    expect(out.map(w => w.id)).toEqual(['c1', 'news-1'])
    const t = out.find(w => w.id === 'news-1')
    expect({ x: t.x, y: t.y, w: t.w, h: t.h }).toEqual({ x: 12, y: 0, w: 12, h: 10 })
    expect(t.activeWtab).toBe(1)
    expect(t.wtabs).toHaveLength(1)
    expect(t.wtabs[0]).toMatchObject({ type: 'watchlist', color: 'A', opts: { watchKey: 'abc', watchName: 'Swing' } })
    expect(t.wtabs[0].opts).not.toBe(ws[2].opts)                                    // the tab's opts are a copy
    expect(out.find(w => w.id === 'c1')).toBe(ws[0])                                // every other widget is the same object
  })
  it('null for the same widget or a missing one', () => {
    expect(mergeWidgetIntoTab(WIDGETS(), 'news-1', 'news-1')).toBeNull()
    expect(mergeWidgetIntoTab(WIDGETS(), 'nope', 'news-1')).toBeNull()
    expect(mergeWidgetIntoTab(WIDGETS(), 'news-1', 'nope')).toBeNull()
  })
  it('the Agent\'s door does not depend on the Float switch, and Float itself stays unexposed (FLOAT_BUTTON_ON false)', () => {
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/pages/charts/ChartsWorkspace.jsx'), 'utf8')
    expect(src).toMatch(/^const FLOAT_BUTTON_ON = false$/m)
    const lines = src.split('\n').filter(l => /\bmergeTab:/.test(l))
    expect(lines).toHaveLength(2)                                                   // agentWidgetOpsRef + buildWorkspaceHost widgetOps
    for (const l of lines) expect(l).not.toMatch(/FLOAT_BUTTON_ON|handleFloatWidget\b/)
    // the float header's own handler is the same computation
    expect(src).toMatch(/const widgets = mergeWidgetIntoTab\(prev\.widgets, floatId, targetId\)/)
    // nothing exposes floating to the Agent
    const ops = src.slice(src.indexOf('agentWidgetOpsRef.current = {'), src.indexOf('const agentLayoutsRef = useRef(null)'))
    expect(ops).not.toMatch(/handleFloatWidget\b|handleDockFloatWidget|handlePopOutWidget/)
  })
})

describe('widget.mergeAsTab — a GRID widget into another widget\'s tabs, exact Undo', () => {
  it('merges (deterministic tab id, re-plan writes the same board), then Undo restores the board byte for byte', async () => {
    const b = board()
    const orig = bytes(b.state.widgets)
    const { p } = await plan(b.host, merge('wl-1', 'news-1'))
    expect(p.ok, JSON.stringify(p.refusals)).toBe(true)
    const again = await plan(b.host, merge('wl-1', 'news-1'))
    expect(JSON.stringify(again.p.plans[0].patch)).toBe(JSON.stringify(p.plans[0].patch))
    const { res } = await run(b.host, merge('wl-1', 'news-1'))
    expect(b.state.widgets.map(w => w.id)).toEqual(['c1', 'news-1'])
    const t = b.state.widgets.find(w => w.id === 'news-1')
    expect(t.wtabs).toEqual([{ id: 'wta1', type: 'watchlist', color: 'A', opts: { watchKey: 'abc', watchName: 'Swing' } }])
    expect(t.activeWtab).toBe(1)
    expect({ x: t.x, y: t.y, w: t.w, h: t.h }).toEqual({ x: 12, y: 0, w: 12, h: 10 })
    expect(res.lines[0]).toMatch(/Moved the Watchlist.* into the .* as a tab/)
    expect(res.undo).toBeTruthy()
    expect((await undoEntry(b.host, res.undo)).ok).toBe(true)
    expect(bytes(b.state.widgets)).toBe(orig)                                       // source whole (type, color, opts, cell); target without tab keys
    const back = b.state.widgets.find(w => w.id === 'news-1')
    expect('wtabs' in back || 'activeWtab' in back).toBe(false)
  })
  it('a target that already had tabs gets exactly those tabs (and its active tab) back', async () => {
    const ws = WIDGETS()
    ws[1] = { ...ws[1], wtabs: [{ id: 'wt0abc', type: 'fundamentals', color: 'B', opts: {} }], activeWtab: 0, mainTabName: 'Feed' }
    const b = board(ws)
    const orig = bytes(b.state.widgets)
    const { res } = await run(b.host, merge('wl-1', 'news-1'))
    const t = b.state.widgets.find(w => w.id === 'news-1')
    expect(t.wtabs.map(x => x.id)).toEqual(['wt0abc', 'wta2'])
    expect(t.activeWtab).toBe(2)
    expect((await undoEntry(b.host, res.undo)).ok).toBe(true)
    expect(bytes(b.state.widgets)).toBe(orig)
  })
  it('a chart merges into another widget\'s tabs and comes back whole (its settings and timeframe)', async () => {
    const b = board()
    const orig = bytes(b.state.widgets)
    const { res } = await run(b.host, merge('c1', 'wl-1'))
    const t = b.state.widgets.find(w => w.id === 'wl-1')
    expect(t.wtabs[0]).toMatchObject({ type: 'chart', color: 'A', opts: { tf: 'W', settings: { chartType: 'bars' } } })
    expect((await undoEntry(b.host, res.undo)).ok).toBe(true)
    expect(bytes(b.state.widgets)).toBe(orig)
  })
  it('Undo refuses once the merged widget has changed since (the stale-Undo rule)', async () => {
    const b = board()
    const { res } = await run(b.host, merge('wl-1', 'news-1'))
    b.state.widgets = b.state.widgets.map(w => (w.id === 'news-1' ? { ...w, activeWtab: 0 } : w))
    expect((await undoEntry(b.host, res.undo)).ok).toBe(false)
  })
})

describe('widget.mergeAsTab — refusals', () => {
  const reason = async (b, widget, into) => (await plan(b.host, merge(widget, into))).p.refusals[0]?.reason || null
  it('the source IS the target', async () => {
    expect(await reason(board(), 'news-1', 'news-1')).toMatch(/same widget/)
  })
  it('a widget that does not exist (either side)', async () => {
    expect(await reason(board(), 'ghost', 'news-1')).toMatch(/no widget “ghost”/)
    expect(await reason(board(), 'news-1', 'ghost')).toMatch(/no widget “ghost”/)
  })
  it('a board without the seam refuses rather than guessing', async () => {
    const b = makeBoard(WIDGETS(), { A: 'AAPL' })
    expect(await reason(b, 'wl-1', 'news-1')).toMatch(/isn't available/)
  })
  it('a source with tabs of its own (they would be lost)', async () => {
    const ws = WIDGETS()
    ws[2] = { ...ws[2], wtabs: [{ id: 'wtx', type: 'fundamentals', color: 'A', opts: {} }], activeWtab: 0 }
    expect(await reason(board(ws), 'wl-1', 'news-1')).toMatch(/tabs of its own/)
  })
  it('an unlinked source (its own ticker would not follow it)', async () => {
    const ws = WIDGETS()
    ws[0] = { ...ws[0], color: 'N' }
    expect(await reason(board(ws), 'c1', 'news-1')).toMatch(/isn't linked/)
  })
  it('a target already holding the most tabs', async () => {
    const ws = WIDGETS()
    ws[1] = { ...ws[1], wtabs: Array.from({ length: 7 }, (_, i) => ({ id: `wt${i}`, type: 'fundamentals', color: 'B', opts: {} })), activeWtab: 0 }
    expect(await reason(board(ws), 'wl-1', 'news-1')).toMatch(/already holds 8 tabs/)
  })
})

describe('the rails: a move into tabs is a move ONLY for the plan’s own widget.mergeAsTab (AUDIT-1 11-30: action identity + structure)', () => {
  const kinds = (plan, host) => ({ state: stateEffects(plan).map(e => e.type), chart: chartEffects(plan, host).map(e => e.type) })
  it('(c) a legitimate merge has no effect on either rail (a widget, and a chart)', async () => {
    const b = board()
    const p1 = (await plan(b.host, merge('wl-1', 'news-1'))).p
    expect(p1.ok).toBe(true)
    expect(kinds(p1, b.host)).toEqual({ state: [], chart: [] })
    const p2 = (await plan(b.host, merge('c1', 'wl-1'))).p
    expect(p2.ok).toBe(true)
    expect(kinds(p2, b.host)).toEqual({ state: [], chart: [] })
  })
  it('(a) widget.remove X + widget.addTab of an IDENTICAL tab to Y, with no mergeAsTab: both rails still report the removal', async () => {
    // X matches the tab widget.addTab makes exactly: the slot's colour (B) and empty settings
    const ws = [
      { id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'B', opts: {} },
      { id: 'news-1', type: 'news', x: 12, y: 0, w: 12, h: 10, color: 'B', opts: {} },
      { id: 'wl-1', type: 'watchlist', x: 12, y: 10, w: 12, h: 10, color: 'B', opts: {} },
    ]
    const b = board(ws)
    const widget = (await plan(b.host, [
      { action: 'widget.remove', target: 'board', args: { widget: 'wl-1' } },
      { action: 'widget.addTab', target: 'board', args: { widget: 'news-1', type: 'watchlist' } },
    ])).p
    expect(widget.ok, JSON.stringify(widget.refusals)).toBe(true)
    const tab = widget.plans[0].after.board.find(w => w.id === 'news-1').wtabs[0]
    expect({ type: tab.type, color: tab.color, opts: tab.opts }).toEqual({ type: 'watchlist', color: 'B', opts: {} })   // identical to the removed widget
    expect(kinds(widget, b.host).state).toEqual(['remove'])
    const chart = (await plan(b.host, [
      { action: 'widget.remove', target: 'board', args: { widget: 'c1' } },
      { action: 'widget.addTab', target: 'board', args: { widget: 'news-1', type: 'chart' } },
    ])).p
    expect(chart.ok, JSON.stringify(chart.refusals)).toBe(true)
    expect(kinds(chart, b.host).chart).toEqual(['remove'])
  })
  it('(b) a mergeAsTab naming X → Y whose tab lands on Z: the removal is reported by both rails', () => {
    const before = [
      { id: 'c1', type: 'chart', x: 0, y: 0, w: 8, h: 20, color: 'A', opts: {} },
      { id: 'wl-1', type: 'watchlist', x: 8, y: 0, w: 8, h: 20, color: 'A', opts: { watchKey: 'abc' } },
      { id: 'Y', type: 'news', x: 16, y: 0, w: 8, h: 10, color: 'A', opts: {} },
      { id: 'Z', type: 'news', x: 16, y: 10, w: 8, h: 10, color: 'A', opts: {} },
    ]
    for (const src of ['wl-1', 'c1']) {
      const w = before.find(x => x.id === src)
      const after = before.filter(x => x.id !== src).map(x => (x.id === 'Z' ? { ...x, wtabs: [{ id: 'wta1', type: w.type, color: w.color, opts: { ...w.opts } }], activeWtab: 1 } : x))
      const items = [{ op: { action: 'widget.mergeAsTab', target: 'board', args: { widget: src, into: 'Y' } }, index: 0 }]
      const pl = { ok: true, plans: [{ ref: 'board', kind: 'board', snap: { charts: new Map() }, before: { board: before }, after: { board: after }, items,
        patch: { remove: [src], set: { Z: { wtabs: after.find(x => x.id === 'Z').wtabs, activeWtab: 1 } } } }] }
      expect(movedIntoTabs(before, after, items).size).toBe(0)
      if (src === 'wl-1') expect(stateEffects(pl).map(e => e.type)).toEqual(['remove'])
      else expect(chartEffects(pl, { charts: { list: () => [] } }).map(e => e.type)).toEqual(['remove'])
      // the SAME change with the op naming Z is a move
      const ok = [{ ...items[0], op: { ...items[0].op, args: { widget: src, into: 'Z' } } }]
      expect([...movedIntoTabs(before, after, ok)]).toEqual([src])
    }
  })
  // a hand-built plan for the rails: `src` leaves the board and an exact copy of its base widget lands as a new tab of `into`
  const railCase = (src, into, items, before) => {
    const w = before.find(x => x.id === src)
    const tab = { id: 'wta9', type: w.type, color: w.color, opts: { ...w.opts } }
    const after = before.filter(x => x.id !== src).map(x => (x.id === into ? { ...x, wtabs: [...(x.wtabs || []), tab], activeWtab: (x.wtabs || []).length + 1 } : x))
    const t = after.find(x => x.id === into)
    return { before, after, items, plan: { ok: true, plans: [{ ref: 'board', kind: 'board', snap: { charts: new Map() }, before: { board: before }, after: { board: after }, items,
      patch: { remove: [src], set: { [into]: { wtabs: t.wtabs, activeWtab: t.activeWtab } } } }] } }
  }
  const NO_CHARTS = { charts: { list: () => [] } }
  const BASE = () => [
    { id: 'c1', type: 'chart', x: 0, y: 0, w: 8, h: 20, color: 'A', opts: {} },
    { id: 'wl-1', type: 'watchlist', x: 8, y: 0, w: 8, h: 20, color: 'A', opts: { watchKey: 'abc' } },
    { id: 'Y', type: 'news', x: 16, y: 0, w: 8, h: 20, color: 'A', opts: {} },
  ]
  it('G2: a source that HAD tabs of its own, merged, is reported as a removal by both rails (its other tabs would be lost)', () => {
    for (const src of ['wl-1', 'c1']) {
      const before = BASE().map(x => (x.id === src ? { ...x, wtabs: [{ id: 'own1', type: 'fundamentals', color: 'A', opts: {} }], activeWtab: 0 } : x))
      const items = [{ op: { action: 'widget.mergeAsTab', target: 'board', args: { widget: src, into: 'Y' } }, index: 0 }]
      const c = railCase(src, 'Y', items, before)
      expect(movedIntoTabs(c.before, c.after, items).size).toBe(0)
      if (src === 'wl-1') expect(stateEffects(c.plan).map(e => e.type)).toEqual(['remove'])
      else expect(chartEffects(c.plan, NO_CHARTS).map(e => e.type)).toEqual(['remove'])
      // control: the same change from a source WITHOUT tabs is a move
      const plain = railCase(src, 'Y', items, BASE())
      expect([...movedIntoTabs(plain.before, plain.after, items)]).toEqual([src])
    }
  })
  it('G3: a NON-merge op carrying { widget, into } is not a merge: both rails report the removal', () => {
    for (const src of ['wl-1', 'c1']) {
      for (const action of ['board.swap', 'widget.addTab', 'widget.remove']) {
        const items = [{ op: { action, target: 'board', args: { widget: src, into: 'Y' } }, index: 0 }]
        const c = railCase(src, 'Y', items, BASE())
        expect(movedIntoTabs(c.before, c.after, items).size, action).toBe(0)
        if (src === 'wl-1') expect(stateEffects(c.plan).map(e => e.type), action).toEqual(['remove'])
        else expect(chartEffects(c.plan, NO_CHARTS).map(e => e.type), action).toEqual(['remove'])
      }
    }
  })
  it('movedIntoTabs: exact match only; one tab per widget; no op, no move', () => {
    const before = WIDGETS()
    const after = mergeWidgetIntoTab(before, 'wl-1', 'news-1')
    const op = [{ op: { action: 'widget.mergeAsTab', args: { widget: 'wl-1', into: 'news-1' } } }]
    expect([...movedIntoTabs(before, after, op)]).toEqual(['wl-1'])
    expect([...movedIntoTabs(before, after, [])]).toEqual([])                        // the same change with no merge op
    const forged = after.map(w => (w.id === 'news-1' ? { ...w, wtabs: [{ ...w.wtabs[0], opts: { watchKey: 'other' } }] } : w))
    expect([...movedIntoTabs(before, forged, op)]).toEqual([])                       // the settings differ
    const twins = [...before, { ...before[2], id: 'wl-2' }]
    const twinOps = [...op, { op: { action: 'widget.mergeAsTab', args: { widget: 'wl-2', into: 'news-1' } } }]
    expect(movedIntoTabs(twins, after, twinOps).size).toBe(1)                       // one new tab accounts for one widget
  })
})
