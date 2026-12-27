// UCT Agent on the Screener's boards: screener.board / openBoard / addWidget / changeWidget / arrangeBoard / create over the
// page's host, through the registry, the planner, the runtime's commit (read-back ACK) and its Undo. The boards are the real
// ones (pages/screener/workspace/boardModel.js); only the React page around them is a stand-in.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerBuiltins } from './builtins'
import { MANIFEST_CONTRACT, buildContext, getCapability, getTargetKind, manifestFor, onSurface } from './capabilities'
import { approvalBinding, bindingDrift, planOps } from './executor'
import { preflightParts } from './useAgent'
import { fastParse } from './fastPath'
import { decideMode } from './policy'
import { quickReplies } from './quickReplies'
import { groupOfAction, groupOn, routeManifest, routingNames, selectGroups } from './routing'
import { routeManifestV2 } from './nlm1/routingV2'
import { buildNl1Request } from './nl1/interpreter'
import { commitPlan, undoEntry } from './runtime'
import { SCREENS, TWO_BOARDS, screenerStandIn, widget as W } from './qa/capabilityRegression/testing/screenerStandIn'
import { ARRANGE, CHANGES, offerName } from '../pages/screener/workspace/boardAgent'
import * as model from '../pages/screener/workspace/boardModel'
import { presetsFor } from '../pages/screener/workspace/presets'
import { MENU_TYPES, PHONE_TYPES, RESULTS, isOptionType, typeName, typesFor } from '../pages/screener/workspace/widgetTypes'

registerBuiltins()
const NAMES = ['screener.board', 'screener.openBoard', 'screener.addWidget', 'screener.changeWidget', 'screener.arrangeBoard', 'screener.create']
const WRITES = NAMES.slice(1)
const T = 'screenerBoard'
const STOCKS = MENU_TYPES.filter(t => !isOptionType(t))
let st
beforeEach(() => { st = world() })
function world(opts) {
  const s = screenerStandIn(opts)
  return Object.assign(s, {
    board: () => model.currentBoard(s.state), at: id => s.board().widgets.find(w => w.id === id),
    made: () => s.board().widgets.filter(w => !/^w-(list|chart|groups|news|days|1|2)$/.test(w.id)),
  })
}
const targets = host => new Map(getTargetKind(T).list(host).map(s => [s.ref, { kind: T, snap: s }]))
const plan = (...ops) => planOps(targets(st.host), ops.map(([action, args]) => ({ action: `screener.${action}`, target: T, args })))
const run = async (...ops) => { const p = plan(...ops); return p.ok ? { p, res: await commitPlan(st.host, p) } : { p, why: p.refusals[0].reason } }
const add = (widget, more = {}) => ['addWidget', { widget, screen: null, follow: null, tab_of: null, ...more }]
const change = (widget, how, other = null) => ['changeWidget', { widget, change: how, other }]
const box = w => [w.x, w.y, w.w, w.h]
const whole = () => { const ws = st.board().widgets; return !ws.some((a, i) => ws.some((b, j) => j > i && model.overlaps(a, b)) || a.x < 0 || a.y < 0 || a.x + a.w > model.COLS || a.y + a.h > model.ROWS) }

describe('where it is offered', () => {
  const on = ctx => manifestFor({ createIndicator: true, ...ctx }).map(c => c.name).filter(n => NAMES.includes(n))
  it('on the Screener while it has boards, and nowhere else', () => {
    expect(on({ surface: 'screener', boards: true }).sort()).toEqual([...NAMES].sort())
    expect(on({ surface: 'screener' })).toEqual([])
    for (const surface of ['charts', 'terminal', 'breadth', 'calendar', 'journal']) expect(on({ surface, boards: true }), surface).toEqual([])
  })
  it('a page host without boards has none', () => {
    st.gone = true
    expect(st.host.screenerBoard).toBe(null)
    expect(getTargetKind(T).list(st.host)).toEqual([])
    expect(routingNames(st.host).screenerBoard).toBeUndefined()
  })
  it('what may be asked for is what the boards can do', () => {
    const { change: how } = getCapability('screener.changeWidget').args.properties
    expect(how.enum).toEqual([...CHANGES])
    expect(getCapability('screener.arrangeBoard').args.properties.how.enum).toEqual([...ARRANGE, null])
    for (const to of Object.values(getCapability('screener.changeWidget').coerce.change)) expect(CHANGES).toContain(to)
  })
  it('“what can you do” tells of them where they are, and nowhere else', () => {
    const says = topic => getCapability('agent.capabilities').answer(getTargetKind('about').list(st.host)[0], { topic })
    for (const topic of ['screener', 'overview', 'other']) expect(says(topic), topic).toMatch(/on this page, say what is on your board, .*add, move, resize, .*and open Create with your words/)
    expect(says('watchlists')).not.toMatch(/your board/)
    st.gone = true
    for (const topic of ['screener', 'overview', 'other']) expect(says(topic), topic).not.toMatch(/what is on your board/)
    expect(says('screener')).toMatch(/on the Screener page, say what screen is on it/)
  })
  it('deleting a board is not among them', () => {
    expect(NAMES.map(n => JSON.stringify(getCapability(n))).join(' ')).not.toMatch(/delete (?:a|the|this) board/i)
    expect(plan(change(1, 'delete the board')).ok).toBe(false)
  })
})

describe('what it reads', () => {
  it('a widget may be asked for by the very name it was told, and one about a list says so', () => {
    const [s] = getTargetKind(T).list(st.host)
    for (const name of s.canAdd) expect(plan(add(name)).ok, name).toBe(true)
    expect(s.canAdd.filter(n => / \(of a whole list\)$/.test(n)).map(n => n.split(' (')[0]).sort()).toEqual(['Breakdown', 'Heat map', 'List scatter', 'Numbers', 'Spread'])
  })
  it('the board, in the order it is read, with what each widget is on and where it stands', () => {
    const [s] = getTargetKind(T).list(st.host)
    expect(s.widgets).toEqual([
      { n: 1, widget: 'Results', shows: 'Breakouts', inUse: true, place: 'left', link: 'gold' }, { n: 2, widget: 'Chart', place: 'top', link: 'gold' },
      { n: 3, widget: typeName('screenGroups'), place: 'bottom', link: 'gold' }, { n: 4, widget: typeName('news'), place: 'bottom right', link: 'gold' }])
    expect(s).toMatchObject({ name: 'Morning', boards: ['Morning', 'Swing'], writable: true })
    expect(s.canAdd).toEqual(STOCKS.map(offerName))
    expect(s.notHere).toContain('Fundamentals')
    expect(s.wider).toBeUndefined()
    expect(s.notHere.filter(l => s.canAdd.some(c => c === l || c.startsWith(`${l} (`))), 'never both').toEqual([])
    expect(new Set(s.canAdd).size, 'no two widgets by one name').toBe(STOCKS.length)
  })
  it('the widgets about options are offered, and added, only where the page has them', () => {
    const [without] = getTargetKind(T).list(st.host)
    for (const t of MENU_TYPES.filter(isOptionType)) {
      expect(without.canAdd, t).not.toContain(offerName(t))
      expect(plan(add(offerName(t))).ok, t).toBe(false)
    }
    st = world({ options: true })
    const [s] = getTargetKind(T).list(st.host)
    expect(s.canAdd).toEqual(MENU_TYPES.map(offerName))
    expect(new Set(s.canAdd).size, 'no two widgets by one name').toBe(MENU_TYPES.length)
    for (const t of MENU_TYPES.filter(isOptionType)) expect(plan(add(offerName(t))).ok, t).toBe(true)
  })
  it('says it in words, tabs included', () => {
    st.state.boards[0].widgets[1].wtabs = [{ id: 't-1', type: 'news', color: 'A', opts: {} }]
    const [s] = getTargetKind(T).list(st.host)
    expect(getCapability('screener.board').answer(s)).toMatch(/^“Morning” has 4 widgets:\n1\. Results: Breakouts \(left, linked gold\)\n2\. Chart \(top, linked gold, with tabs: .+\)\n[^]*Your boards: Morning, Swing\.$/)
  })
  it('the page hands it over in the context, with the names in full only when asked', () => {
    const text = JSON.stringify(buildContext(st.host, { surface: 'screener', boards: true, message: 'add a chart' }).context)
    expect(text).toContain('"board":"Morning"')
    expect(text).toContain('"myBoards":["Morning","Swing"]')
  })
})

describe('adding a widget', () => {
  it('goes where the menu would put it, on the list in use, and Undo takes it away exactly', async () => {
    const before = structuredClone(st.board().widgets)
    const { res } = await run(add('breadth'))
    expect(res.ok).toBe(true)
    const [made] = st.made()
    expect(made).toMatchObject({ type: 'breadth', color: 'A' })
    expect(whole()).toBe(true)
    expect(res.lines.join(' ')).toMatch(/Added a Breadth widget; \w+ widgets? made room for it/)
    expect((await undoEntry(st.host, res.undo)).ok).toBe(true)
    expect(st.board().widgets).toEqual(before)
  })
  it('a list opens on the screen that was named, by its name or by another it goes by', async () => {
    await run(add('results', { screen: 'breakouts' }), add('Results', { screen: 'TB' }))
    const [a, b] = st.made()
    expect(a.opts).toMatchObject({ rows: 'line', nth: 1, spec: SCREENS[0].spec, screen: { id: 's1', name: 'Breakouts', kind: 'saved' } })
    expect(b.opts).toMatchObject({ nth: 2, spec: { filters: [] }, screen: { id: 'u1', name: 'Tight bases', kind: 'starter' } })
  })
  it('follows the widget it is told to, or goes its own way', async () => {
    st.state.boards[0].widgets[3].color = 'C'
    await run(add('chart', { follow: 4 }), add('breadth', { follow: 0 }), add('results', { follow: 0 }))
    expect(st.made().map(w => w.color)).toEqual(['C', 'N', 'B']) // a list alone has the first color nothing is on
  })
  it('a list never goes without a color', async () => {
    st.state.boards[0].widgets[3].color = 'N'
    await run(add('results', { follow: 4 }))
    expect(st.made()[0].color).toBe('A')
  })
  it('in the tabs of another', async () => {
    const { res } = await run(add('notebook', { tab_of: 2 }))
    expect(res?.ok, 'in its tabs').toBe(true)
    expect(st.at('w-chart')).toMatchObject({ activeWtab: 1, wtabs: [{ type: 'notebook', color: 'A' }] })
    expect(st.board().widgets).toHaveLength(4)
  })
  it.each([
    [add('tape reader'), /^There is no widget called “tape reader”\. There are .*Chart/],
    [add('news', { screen: 'Breakouts' }), /Only a Results widget opens a screen/],
    [add('results', { screen: 'Nothing' }), /^There is no screen called “Nothing”/],
    [add('chart', { follow: 9 }), /^There is no widget 9 on “Morning”\. It has 1 Breakouts, 2 Chart/],
    [add('chart', { tab_of: 9 }), /^There is no widget 9/],
  ])('%j is refused in words, and nothing changes', async (op, why) => {
    expect((await run(op)).why).toMatch(why)
    expect(st.taken).toEqual([])
  })
  it('a full board says so', async () => {
    st = world({ boards: [{ ...TWO_BOARDS[0], widgets: Array.from({ length: model.MAX_WIDGETS }, (_, i) => W(`w-${i}x`, 'news', (i % 4) * 6, Math.floor(i / 4) * 5, 6, 5)) }] })
    expect((await run(add('chart'))).why).toMatch(/This board is full: 16 widgets is the most/)
    expect((await run(change(1, 'copy'))).why).toMatch(/This board is full/)
  })
})

describe('changing a widget', () => {
  it('removes one, and leaves the rest where they are', async () => {
    const { res } = await run(change(3, 'remove'))
    expect(res.lines.join()).toContain(`Removed “${typeName('screenGroups')}”`)
    expect(st.board().widgets.map(w => w.id)).toEqual(['w-list', 'w-chart', 'w-news'])
    expect(box(st.at('w-news'))).toEqual([15, 12, 9, 8])
  })
  it('two side by side trade sides, and two of different sizes trade places', async () => {
    await run(change(3, 'swap', 4))
    expect([box(st.at('w-groups')), box(st.at('w-news'))]).toEqual([[15, 12, 9, 8], [6, 12, 9, 8]])
    await run(change(1, 'swap', 2)) // the list and the chart, which are neither as wide nor as tall
    expect([box(st.at('w-list')), box(st.at('w-chart'))]).toEqual([[6, 0, 18, 12], [0, 0, 6, 20]])
    expect(whole()).toBe(true)
  })
  it('two side by side keep their widths when they trade sides', async () => {
    st = world({ boards: [{ ...TWO_BOARDS[1], widgets: [W('w-1', RESULTS, 0, 0, 7, 20), W('w-2', 'chart', 7, 0, 17, 20)] }] })
    await run(change(1, 'swap', 2))
    expect([box(st.at('w-1')), box(st.at('w-2'))]).toEqual([[17, 0, 7, 20], [0, 0, 17, 20]])
  })
  it('to a side: past the one beside it, or dropped there', async () => {
    await run(change(4, 'left'))
    expect(st.at('w-news').x).toBeLessThan(st.at('w-groups').x)
    await run(change(1, 'right'))
    expect(st.at('w-list').x + st.at('w-list').w).toBe(24)
    expect(whole()).toBe(true)
    expect(st.board().widgets).toHaveLength(4)
  })
  it.each([['wider', 'w', 1], ['narrower', 'w', -1], ['taller', 'h', 1], ['shorter', 'h', -1]])('%s: about a quarter, and the board stays whole and full', async (how, side, sign) => {
    const was = st.at('w-groups')[side]
    const { res } = await run(change(3, how))
    expect(res.ok).toBe(true)
    expect((st.at('w-groups')[side] - was) * sign).toBeGreaterThan(0)
    expect(whole()).toBe(true)
    expect(st.board().widgets.reduce((n, w) => n + w.w * w.h, 0)).toBe(model.COLS * model.ROWS)
  })
  it('as large as it can be is said, not half done', async () => {
    expect((await run(change(1, 'taller'))).why).toBe('“Breakouts” cannot be taller: nothing beside it has room to give or take.')
  })
  it('into tabs and out again: what it has written since comes along', async () => {
    const { res } = await run(change(1, 'into tabs', 2))
    const tab = st.at('w-chart').wtabs[0]
    expect(st.board().widgets.map(w => w.id)).toEqual(['w-chart', 'w-groups', 'w-news'])
    expect(tab).toMatchObject({ type: RESULTS, opts: { screen: { name: 'Breakouts' } } })
    expect(st.taken[0].moved).toEqual({ [`w-chart:${tab.id}`]: 'w-list' })
    st.state.boards[0].widgets[0].wtabs[0].opts = { screen: { name: 'Another' } } // the member opened another screen in the tab
    expect((await undoEntry(st.host, res.undo)).ok).toBe(true)
    expect(st.at('w-list')).toMatchObject({ x: 0, y: 0, w: 6, h: 20, opts: { screen: { name: 'Another' } } })
    expect(st.at('w-chart').wtabs).toBeUndefined()
    await run(change(1, 'into tabs', 2))
    await run(change(1, 'out of tabs'))
    expect(st.made()[0]).toMatchObject({ type: RESULTS, opts: { screen: { name: 'Another' } } })
  })
  it('in and out within one request: what it wrote while that was being worked out comes along too', async () => {
    const p = plan(change(1, 'into tabs', 2), change(2, 'out of tabs'))
    st.state = model.setWidget(st.state, 'w-list', { opts: { screen: { name: 'Newer' } } }, typesFor(null))
    const res = await commitPlan(st.host, p)
    expect(st.made()).toMatchObject([{ type: RESULTS, opts: { screen: { name: 'Newer' } } }])
    st.state = model.setWidget(st.state, st.made()[0].id, { opts: { screen: { name: 'Newest' } } }, typesFor(null))
    await undoEntry(st.host, res.undo)
    expect(st.at('w-list').opts.screen.name).toBe('Newest')
  })
  it('follow, alone, and a copy with what it is set to', async () => {
    st.state.boards[0].widgets[3].color = 'D'
    await run(change(2, 'follow', 4), change(3, 'alone'), change(1, 'alone'), change(1, 'copy'))
    expect(['w-chart', 'w-groups', 'w-list'].map(id => st.at(id).color)).toEqual(['D', 'N', 'A']) // the list is the last one on gold by then
    expect(st.made()[0]).toMatchObject({ type: RESULTS, color: 'A', opts: { screen: { name: 'Breakouts' } } })
  })
  it('a widget that changes color takes its tabs of the same color along', async () => {
    st.state.boards[0].widgets[0].wtabs = [{ id: 't-1', type: 'news', color: 'A', opts: {} }, { id: 't-2', type: 'chart', color: 'C', opts: {} }]
    await run(change(1, 'alone'))
    expect([st.at('w-list').color, ...st.at('w-list').wtabs.map(t => t.color)]).toEqual(['B', 'B', 'C']) // B: nothing is on it, not even a tab
    expect((await run(change(1, 'alone'))).res).toMatchObject({ ok: true, lines: [], undo: null })
    st.state.boards[0].widgets[0].color = 'D' // nothing else is on it, though there are free ones before it
    expect((await run(change(1, 'alone'))).res).toMatchObject({ ok: true, lines: [], undo: null })
    st.state.boards[0].widgets[1].wtabs = [{ id: 't-3', type: RESULTS, color: 'A', opts: {} }]
    await run(change(2, 'alone'))
    expect([st.at('w-chart').color, st.at('w-chart').wtabs[0].color]).toEqual(['N', 'A']) // a list never goes without a color
  })
  it('with every color in use a list is not quietly put on gold', async () => {
    st.state.boards[0].widgets[1].wtabs = ['B', 'C', 'D'].map((color, i) => ({ id: `t-${i}`, type: 'news', color, opts: {} }))
    for (const op of [change(1, 'alone'), add('results', { follow: 0 })]) expect((await run(op)).why).toBe('Every color is in use on this board, so a list cannot have one of its own.')
    expect(st.taken).toEqual([])
  })
  it('a copy has the tabs, and what each is set to', async () => {
    st.state.boards[0].widgets[1].wtabs = [{ id: 't-1', type: 'news', color: 'C', name: 'Wire', opts: { a: 1 } }]
    await run(change(2, 'copy'))
    expect(st.made()).toMatchObject([{ type: 'chart', wtabs: [{ type: 'news', color: 'C', name: 'Wire', opts: { a: 1 } }] }])
  })
  it('a side there is no room at is refused, never called done already', async () => {
    const boxes = [['chart', 8, 0, 12, 6], ['breadth', 0, 0, 8, 10], ['calendar', 0, 10, 8, 10], ['screenPlot', 8, 12, 8, 6], ['screenSpread', 16, 12, 7, 7], ['screenWhy', 8, 6, 12, 6]]
    st = world({ boards: [{ ...TWO_BOARDS[0], widgets: boxes.map(([type, ...b], i) => W(`w-${i}x`, type, ...b)) }] })
    const n = getTargetKind(T).list(st.host)[0].widgets.find(w => w.widget === 'Chart').n
    expect((await run(change(n, 'left'))).why).toBe('“Chart” cannot go to the left side: the widgets there have no room to give.')
    st = world()
    expect((await run(change(1, 'left'))).p.noops).toEqual(['It is already like that'])
  })
  it.each([
    [change(7, 'remove'), /^There is no widget 7/], [change(2, 'swap'), /^Which widget should “Chart” trade places with\?/], [change(2, 'follow', 2), /^Which widget should “Chart” follow\?/],
    [change(2, 'swap', 8), /^There is no widget 8/], [change(2, 'out of tabs'), /“Chart” has no tabs/],
  ])('%j is asked back or refused', async (op, why) => { expect((await run(op)).why).toMatch(why); expect(st.taken).toEqual([]) })
})

describe('boards', () => {
  it('opens one of the member’s by name, which is nothing to undo on the boards themselves', async () => {
    const { res } = await run(['openBoard', { board: 'my swing board', start: null }])
    expect(res.lines.join()).toContain('Opened “Swing”')
    expect(st.board().id).toBe('b-2')
    expect(st.taken[0].set).toEqual({})
    await undoEntry(st.host, res.undo)
    expect(st.board().id).toBe('b-1')
  })
  it('adds a ready-made one, and Undo takes it off again and goes back', async () => {
    const ready = presetsFor(null)[0]
    const { res } = await run(['openBoard', { board: ready.name, start: 'ready' }])
    expect(st.board().widgets.map(w => w.type)).toEqual(ready.widgets.map(w => w.type))
    expect(st.state.boards).toHaveLength(3)
    await undoEntry(st.host, res.undo)
    expect(st.state.boards.map(b => b.id)).toEqual(['b-1', 'b-2'])
    expect(st.board().id).toBe('b-1')
    expect(model.deletedBoards(st.state)).toHaveLength(1) // still to be had from the menu
  })
  it('a whole board from nothing, in one plan and one Undo', async () => {
    const { res } = await run(['openBoard', { board: 'Earnings', start: 'blank' }], add('results', { screen: 'Breakouts' }), add('chart'), add('news'), change(2, 'wider'), ['arrangeBoard', { how: 'columns', name: null }])
    expect(res.ok).toBe(true)
    expect(st.taken).toHaveLength(1)
    expect(st.board()).toMatchObject({ name: 'Earnings', widgets: [{ type: RESULTS, w: 8, h: 20 }, { type: 'chart', w: 8, h: 20 }, { type: 'tradeExchangeNews', w: 8, h: 20 }] })
    expect(new Set(st.board().widgets.map(w => w.id)).size).toBe(3)
    await undoEntry(st.host, res.undo)
    expect(st.state.boards).toEqual(TWO_BOARDS)
  })
  it('a board made from nothing fills the screen; a widget they want smaller stays small, and a board they had keeps its empty space', async () => {
    const taken = b => b.widgets.reduce((n, w) => n + w.w * w.h, 0), all = model.COLS * model.ROWS
    const first = ['openBoard', { board: 'Earnings', start: 'blank' }]
    for (const more of [[add('chart')], [add('results', { screen: 'Breakouts' }), add('chart')], [add('results'), add('chart'), add('news'), change(2, 'right')]]) {
      const { res } = await run(first, ...more)
      expect(taken(st.board()), JSON.stringify(more)).toBe(all)
      expect(st.board().widgets.every((w, i, ws) => ws.every(o => o === w || !model.overlaps(w, o)))).toBe(true)
      await undoEntry(st.host, res.undo)
      expect(st.state.boards).toEqual(TWO_BOARDS)
    }
    await run(first, add('chart'), change(1, 'narrower'))
    expect(taken(st.board())).toBeLessThan(all)
    st.state = { ...st.state, boards: [{ ...TWO_BOARDS[0], widgets: [] }, TWO_BOARDS[1]], boardId: 'b-1' }
    await run(add('chart'))
    expect(taken(st.board())).toBeLessThan(all)
  })
  it('a name two boards could have is asked back; one nobody has is said with the ones there are', async () => {
    st.state.boards.push({ ...st.state.boards[1], id: 'b-3', name: 'Swing shorts' })
    st.state.boards[1].name = 'Swing longs'
    expect((await run(['openBoard', { board: 'swing', start: null }])).why).toMatch(/^More than one of your boards is called something like “swing”: Swing longs, Swing shorts/)
    expect((await run(['openBoard', { board: 'Nope', start: null }])).why).toMatch(/^There is no board called “Nope”\. Yours: Morning, .*Ready-made: /)
  })
  it('no more than there may be, blank or ready-made; one of theirs still opens', async () => {
    st.state.boards = Array.from({ length: model.MAX_BOARDS }, (_, i) => ({ ...TWO_BOARDS[0], id: `b-${i + 1}`, name: `Board ${i + 1}` }))
    for (const start of ['blank', 'ready']) expect((await run(['openBoard', { board: presetsFor(null)[0].name, start }])).why, start).toBe(`You have ${model.MAX_BOARDS} boards, which is the most. Delete one first.`)
    await run(['openBoard', { board: 'Board 7', start: null }])
    expect(st.board().id).toBe('b-7')
  })
  it('an arrangement they do not fit in is refused, not called done', async () => {
    st = world({ boards: [{ ...TWO_BOARDS[0], widgets: Array.from({ length: model.MAX_WIDGETS }, (_, i) => W(`w-${i}x`, 'news', (i % 4) * 6, Math.floor(i / 4) * 5, 6, 5)) }] })
    expect((await run(['arrangeBoard', { how: 'columns', name: null }])).why).toBe('There is not room to show 16 widgets as columns: one of them would be too small.')
    expect(st.taken).toEqual([])
  })
  it('arranges and names the open one', async () => {
    const { res } = await run(['arrangeBoard', { how: 'grid', name: 'Four up' }])
    expect(res.lines.join()).toMatch(/Arranged the board as a grid\. Named the board “Four up”/)
    expect(st.board().widgets.map(w => [w.w, w.h])).toEqual(Array(4).fill([12, 10]))
    await run(change(4, 'remove'))
    await run(['arrangeBoard', { how: 'fill', name: null }])
    expect(st.board().widgets.reduce((n, w) => n + w.w * w.h, 0)).toBe(480)
    expect((await run(['arrangeBoard', { how: null, name: null }])).why).toMatch(/^Say how/)
  })
})

describe('a proposal, approved', () => {
  const ready = presetsFor(null)[0].name
  const reads = () => approvalBinding(plan(...ops), st.host)
  let ops
  it.each([
    ['a whole new board', ['openBoard', { board: 'Earnings', start: 'blank' }], add('results', { screen: 'Breakouts' }), add('chart'), change(1, 'into tabs', 2)],
    ['a ready-made one', ['openBoard', { board: ready, start: 'ready' }]], ['a widget', add('breadth')], ['a tab', add('news', { tab_of: 2 })],
    ['a copy', change(1, 'copy')], ['into tabs', change(3, 'into tabs', 2)], ['into tabs and out', change(3, 'into tabs', 2), change(2, 'out of tabs')],
    ['away', change(4, 'remove')], ['arranged', ['arrangeBoard', { how: 'grid', name: 'New name' }]],
  ])('%s: what was shown is what is done, whatever a widget wrote meanwhile', async (_, ...asked) => {
    ops = asked
    const shown = reads()
    st.state = model.setWidget(st.state, 'w-chart', { opts: { tf: 'W' } }, typesFor(null))
    expect(bindingDrift(shown, reads())).toBe(null)
    expect((await run(...ops)).res).toMatchObject({ ok: true })
  })
  it('not once the board, the list or the plan is another one', () => {
    ops = [add('results', { screen: 'Breakouts' })]
    const shown = reads()
    ops = [add('results', { screen: 'TB' })]
    expect(bindingDrift(shown, reads())).toBeTruthy()
    ops = [add('chart')]
    const chart = reads()
    ops = [add('news')]
    expect(bindingDrift(chart, reads())).toBeTruthy()
    ops = [add('chart')]
    st.state = model.removeWidget(st.state, 'w-news')
    expect(bindingDrift(chart, reads())).toBeTruthy()
  })
})

describe('a screen opened in the same request', () => {
  const SWING = { action: 'screener.openBoard', target: T, args: { board: 'Swing', start: null } }
  const SCREEN = { action: 'screener.openSaved', target: 'screenerPage', args: { screen: 'Breakouts', choose: null } }
  const CHART = { action: 'screener.addWidget', target: T, args: add('chart')[1] }
  const both = ops => {
    st.host.screenerPage = { snapshot: () => ({ current: null, total: 0, rows: [], filters: [] }), saved: () => ({ saved: SCREENS, starters: [] }), apply: () => {} }
    return planOps(new Map([...targets(st.host), ...getTargetKind('screenerPage').list(st.host).map(s => [s.ref, { kind: 'screenerPage', snap: s }])]), ops)
  }
  it('waits for the board step before it, for the list may be another one by then', () => {
    expect(preflightParts([SWING, SCREEN])).toMatchObject({ rest: [SWING], steps: [SCREEN] })
    expect(preflightParts([SWING, CHART, SCREEN])).toMatchObject({ rest: [SWING, CHART], steps: [SCREEN] })
    expect(preflightParts([SCREEN, CHART])).toMatchObject({ rest: [SCREEN, CHART], steps: [] })
    expect(preflightParts([SCREEN])).toMatchObject({ rest: [SCREEN], steps: [] })
  })
  it('and before a step that takes the list away it is refused, as Undo could not tell which list to put back', () => {
    for (const op of [SWING, { ...SWING, action: 'screener.changeWidget', args: change(1, 'remove')[1] }]) expect(both([SCREEN, op]).refusals?.[0].reason).toMatch(/^Do that in two steps: the change to the board first/)
    expect(both([SCREEN, CHART]).ok).toBe(true)
  })
  it('a board without a list says so', () => {
    st.host.screenerPage = { snapshot: () => ({ rows: [], filters: [] }), saved: () => ({ saved: SCREENS, starters: [] }), apply: null }
    const says = () => planOps(new Map(getTargetKind('screenerPage').list(st.host).map(s => [s.ref, { kind: 'screenerPage', snap: s }])), [SCREEN]).refusals[0].reason
    expect(says()).toBe('There is no list on this board to open a screen in. Ask me to add a Results widget with it.')
    st.gone = true
    expect(says()).toBe('This Screener layout has no door I can open a screen through.')
  })
})

describe('what it is not allowed to do quietly', () => {
  it('Undo holds when the board it goes back to was deleted since', async () => {
    const { res } = await run(['openBoard', { board: 'Earnings', start: 'blank' }], add('chart'))
    st.state = model.deleteBoard(st.state, 'b-1', 1)
    expect(await undoEntry(st.host, res.undo)).toMatchObject({ ok: true })
    expect(st.state.boards.map(b => b.name)).toEqual(['Swing'])
  })
  it('Undo leaves the tab the member brought to the front since', async () => {
    st.state.boards[0].widgets[1].wtabs = [{ id: 't-1', type: 'news', color: 'A', opts: {} }]
    const { res } = await run(change(4, 'remove'))
    st.state = model.setWidget(st.state, 'w-chart', { activeWtab: 1 }, typesFor(null))
    expect(await undoEntry(st.host, res.undo)).toMatchObject({ ok: true })
    expect(st.at('w-chart').activeWtab).toBe(1)
    expect(st.at('w-news')).toBeTruthy()
  })
  it('nothing, while the boards are loading or could not be read', async () => {
    st.writable = false
    for (const op of [add('chart'), change(1, 'remove'), ['openBoard', { board: 'Swing', start: null }]]) expect((await run(op)).why).toMatch(/still loading.* Nothing can be changed right now/)
    expect(getCapability('screener.board').answer(getTargetKind(T).list(st.host)[0])).toBe('Your boards are still loading, or could not be read.')
  })
  it('a plan made before the member moved something is not put over it', async () => {
    const p = plan(add('breadth'))
    st.state = model.removeWidget(st.state, 'w-news')
    expect((await commitPlan(st.host, p)).ok).toBe(false)
    expect(st.board().widgets).toHaveLength(3)
  })
  it('a widget that wrote its own options meanwhile keeps them, and does not stop the plan or its Undo', async () => {
    const p = plan(add('breadth'))
    st.state = model.setWidget(st.state, 'w-list', { opts: { screen: { name: 'Newer' } } }, typesFor(null))
    const res = await commitPlan(st.host, p)
    expect(st.at('w-list').opts.screen.name).toBe('Newer')
    st.state = model.setWidget(st.state, 'w-list', { opts: { screen: { name: 'Newest' } } }, typesFor(null))
    expect((await undoEntry(st.host, res.undo)).ok).toBe(true)
    expect(st.at('w-list').opts.screen.name).toBe('Newest')
  })
  it('Undo is refused once the member changed that board, not when they changed another', async () => {
    const { res } = await run(add('breadth'))
    st.state = model.renameBoard(st.state, 'b-2', 'Else')
    const kept = st.state
    st.state = model.removeWidget(st.state, 'w-news')
    expect((await undoEntry(st.host, res.undo)).ok).toBe(false)
    st.state = kept
    expect((await undoEntry(st.host, res.undo)).ok).toBe(true)
    expect(st.state.boards[1].name).toBe('Else')
  })
  it.each([
    ['moved a widget', s => model.acceptBoxes(s, model.currentBoard(s).widgets.map(w => ({ ...w, ...(w.id === 'w-list' ? { h: 10 } : {}) })), typesFor(null))],
    ['renamed the board', s => model.renameBoard(s, 'b-1', 'Else')],
  ])('Undo is refused once the member %s', async (_, by) => {
    const { res } = await run(add('breadth'))
    const was = st.state
    st.state = by(st.state)
    expect(st.state).not.toBe(was)
    expect((await undoEntry(st.host, res.undo)).ok).toBe(false)
  })
  it('a change that did not arrive is not called done', async () => {
    st.src.take = () => true
    const { res } = await run(add('breadth'))
    expect(res.ok).toBe(false)
    expect(st.board().widgets).toHaveLength(4)
  })
  it('all but Create are applied at once with a receipt', () => {
    for (const n of WRITES) expect(getCapability(n).risk, n).toBe('local')
    expect(decideMode('apply', plan(add('chart')))).toBe('apply')
  })
})

describe('Create', () => {
  const create = words => ['create', { words }]
  it('is handed the words, changes no board and says it has no Undo', async () => {
    const { res } = await run(create('  median RS by sector  '))
    expect(st.words).toEqual(['median RS by sector'])
    expect(res.undo).toBe(null)
    expect(st.taken).toEqual([])
  })
  it('follows a list that is not there yet on an empty board, and no missing one on another', async () => {
    expect((await run(['openBoard', { board: 'Earnings', start: 'blank' }], add('chart', { follow: 1 }))).res.ok).toBe(true)
    expect(st.board().widgets).toMatchObject([{ type: 'chart', color: 'A' }])
    expect((await run(add('chart', { follow: 9 }))).why).toMatch(/^There is no widget 9 on “Earnings”/)
  })
  it('goes by itself, and is refused where it is switched off', async () => {
    expect((await run(add('chart'), create('a list'))).why).toMatch(/^Create opens by itself/)
    expect((await run(create('a list'), add('chart'))).why).toMatch(/^Create opens by itself/)
    st.canCreate = false
    expect((await run(create('a list'))).why).toMatch(/not available on your account/)
    expect(st.words).toEqual([])
  })
})

describe('on a phone: one widget at a time', () => {
  const COLUMN = [{ id: 'b-1', name: 'Pocket', preset: null, changed: false, widgets: ['list', 'groups', 'days'].map((k, i) => W(`w-${k}`, { list: RESULTS, groups: 'screenGroups', days: 'screenDays' }[k], 0, i, 24, 1)) }]
  beforeEach(() => { st = world({ tier: 'phone', boards: COLUMN }) })
  const turns = () => model.inOrder(st.board().widgets).map(w => w.id)
  it('reads as turns, adds as the last one, two lines to a row', async () => {
    const [s] = getTargetKind(T).list(st.host)
    expect(s).toMatchObject({ phone: true, canAdd: Object.keys(PHONE_TYPES).map(offerName) })
    expect(s.wider).toEqual(expect.arrayContaining(['Chart', 'Watchlist', 'News']))
    expect(s.notHere, 'on no menu').toContain('Fundamentals')
    expect(s.widgets[1]).toEqual({ n: 2, widget: typeName('screenGroups') })
    await run(add('results', { screen: 'Breakouts', follow: 0 }))
    expect(st.made()[0]).toMatchObject({ color: 'A', y: 3, w: 24, h: 1, opts: { rows: 'two', nth: 1 } })
  })
  it('left and right are turns; the rest is said to be for a wider screen', async () => {
    await run(change(3, 'left'), change(3, 'left'))
    expect(turns()).toEqual(['w-days', 'w-list', 'w-groups'])
    await run(change(1, 'bottom'))
    expect(turns()).toEqual(['w-list', 'w-groups', 'w-days'])
    expect((await run(change(3, 'top'))).p.lines).toEqual([expect.stringMatching(/to the first place$/)])
    expect(turns()).toEqual(['w-days', 'w-list', 'w-groups'])
    await run(change(1, 'swap', 3))
    expect(turns()).toEqual(['w-groups', 'w-list', 'w-days'])
    for (const how of ['wider', 'into tabs', 'follow', 'alone']) expect((await run(change(1, how, 2))).why, how).toMatch(/one at a time/)
    expect((await run(['arrangeBoard', { how: 'grid', name: null }])).why).toMatch(/one at a time/)
    expect((await run(add('spread', { tab_of: 1 }))).why).toMatch(/one at a time/)
    expect((await run(add('chart'))).why).toBe('Chart is for a board on a computer or a tablet. On a phone, press a stock to open its chart and news.')
    expect((await run(add('Fundamentals'))).why).toMatch(/^There is no widget called “Fundamentals”/)
  })
  it('offers a phone’s ready-made boards', async () => {
    await run(['openBoard', { board: presetsFor('phone')[0].name, start: 'ready' }])
    expect(st.board().widgets.every(w => w.w === 24 && w.h === 1)).toBe(true)
  })
})

describe('from a message to the action', () => {
  // docs/agent/PHRASE_FREEZE.md: no phrase of theirs is read without the model, and no words of theirs route
  it('every phrase is the model’s to understand', () => {
    for (const n of NAMES) expect(Object.keys(getCapability(n)), n).not.toContain('fast')
    for (const said of ['What is on my board?', 'Add a breakdown', 'remove the news widget', 'open my swing board', 'add a chart']) expect(fastParse(said, { host: st.host })?.kind || 'model', said).not.toBe('ops')
  })
  it('a screen on UCT’s ratings is refused at once everywhere but here, where Create can make it', () => {
    const SAY = ['show me my strongest stocks', 'rank them by rs', 'now only the ones with rs rank over 90', 'find stocks with a uct composite over 90']
    for (const said of SAY) expect(fastParse(said, { host: st.host })?.kind, said).not.toBe('ops')
    st.gone = true
    for (const said of SAY) expect(fastParse(said, { host: st.host })?.ops?.[0]?.action, said).toBe('screener.run')
  })
  const offered = manifestFor({ surface: 'screener', boards: true, createIndicator: true })
  const SAID = [
    ['add a chart next to the list', 'screener.addWidget'], ['put the breakdown in the chart’s tabs', 'screener.changeWidget'], ['make the news wider', 'screener.changeWidget'],
    ['close the watchlist', 'screener.changeWidget'], ['take off breakouts', 'screener.changeWidget'], ['build me a board for earnings season', 'screener.openBoard'], ['show the widgets as a grid', 'screener.arrangeBoard'],
    ['create a screen of tight semis near their highs', 'screener.create'], ['make me a list of profitable growers', 'screener.create'], ['open swing', 'screener.openBoard'], ['what is on my board', 'screener.board'],
    ['hmm, tidy this up', 'screener.arrangeBoard'], ['same thing but for banks', 'screener.create'],
  ]
  it.each(SAID)('“%s” brings %s, within the budget', (text, action) => {
    expect(groupOfAction(action)).toBe('workspace')
    for (const route of [routeManifest, routeManifestV2]) {
      const names = route(offered, text, { names: routingNames(st.host), surface: 'screener', limit: MANIFEST_CONTRACT.limits.maxCapabilities, budget: MANIFEST_CONTRACT.routingThreshold }).manifest.map(c => c.name)
      for (const n of [...NAMES, 'screener.openSaved']) expect(names, `${route.name}: ${text} -> ${n}`).toContain(n)
    }
    const { body, selection } = buildNl1Request({ host: st.host, text, capCtx: { surface: 'screener', boards: true, createIndicator: true } })
    expect(body.capabilities.map(c => c.name), `NL-1: ${text}`).toEqual(expect.arrayContaining([...NAMES, 'screener.openSaved']))
    expect(selection.wordsNotSent, `NL-1: ${text}`).not.toContain('workspace')
  })
  it('they come with the page, not with the words: on any other page nothing is routed differently', () => {
    const names = routingNames(st.host), { screenerBoard: _b, ...bare } = names
    st.gone = true
    expect(routingNames(st.host)).toEqual(bare)
    expect([groupOn(names)('screener.openSaved'), groupOn(names)('screener.run'), groupOn(bare)('screener.openSaved'), groupOn(undefined)('screener.openSaved')]).toEqual(['workspace', 'screener', 'screener', 'screener'])
    for (const text of ['how is breadth today', 'create a screen of tight semis', 'why is NVDA up']) {
      const here = selectGroups(text, { names }), there = selectGroups(text, { names: bare })
      expect(there.matched && there.selected.includes('workspace'), text).toBe(false)
      expect(here.matched, text).toBe(there.matched)
      expect(here.selected.filter(id => id !== 'workspace'), text).toEqual(there.selected.filter(id => id !== 'workspace'))
      expect(here.selected, text).toContain('workspace')
    }
    expect(selectGroups('hmm', { names }).soft, 'what nothing recognises: theirs before the filling').toEqual(['workspace'])
  })
  it('the quick replies are this page’s', () => {
    const mine = quickReplies([], 'screener', { boards: true })
    expect(mine).toHaveLength(3)
    for (const said of mine.slice(0, 2)) expect(quickReplies([], 'screener')).not.toContain(said)
  })
  it('every line it is given fits what the server prints', () => {
    for (const n of NAMES) {
      const c = getCapability(n)
      expect(onSurface(c, 'screener')).toBe(true)
      expect(c.summary.length, n).toBeLessThanOrEqual(MANIFEST_CONTRACT.limits.maxSummary || 400)
      expect(c.hints.length, n).toBeLessThanOrEqual(MANIFEST_CONTRACT.limits.maxHints || 1000)
    }
  })
})
vi.setConfig({ testTimeout: 20000 })
