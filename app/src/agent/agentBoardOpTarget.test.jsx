// W3 (C1 probe, 2026-12-05: C:/w/PREMUTANT-c1gen/probe2-table.txt) — a LIVE wrong-chart path, closed (tightening only):
//   A BOARD op that acts on one chart's widget (widget.resize / widget.move / widget.setLink — the chart in `args.widget`) passed
//   every chart-target screen unchecked: each screen read an op's chart from its target snapshot (`kind.list` + chartRefOf), and a
//   board op has none. So "link the AMD chart to group B", planned on the NVDA chart, linked NVDA. (probe2 rows: TWO · the second
//   chart · link/wrong → WRONG[0]; resize/wrong → WRONG[0, 1])
//   Now every screen reads an op's charts through ONE helper (deixis opCharts): a board op's widget args name its chart.
// Through the REAL panel (useAgent: routers, instant readers, context assembly, every rail); the model's reply is scripted.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { resolveResize } from '../pages/charts/ChartsWorkspace'
import { repackAroundMoved } from '../pages/charts/repackAroundMoved'
import { makeBoard } from './__fixtures__/board'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { getCapability, getTargetKind } from './capabilities'
import { screenUnnamedTargets, screenDeicticOps } from './deixis'
import { sanitizeChartTabs } from '../pages/charts/chartTabs'
import { fastParse } from './fastPath'
import { withoutExcludedCharts } from './spatialCheck'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
const GEOM = { repack: (w, id, rect) => repackAroundMoved(w, id, rect), resize: (w, id, rect, handle) => resolveResize(w, { i: id, ...rect }, handle) }

let p
beforeEach(() => { p = setupPanel() })
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const THREE = ['NVDA', 'AMD', 'TSLA']
const chartW = (id, i, n) => ({ id, x: i * Math.floor(24 / n), y: 0, w: Math.floor(24 / n), h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } })
const VERBS = {
  resize: { say: (np) => `make ${np} 4 columns wider`, op: (i, id) => ({ action: 'widget.resize', target: 'board', args: { widget: id, edge: i === 0 ? 'right' : 'left', by: 4 } }) },
  move: { say: (np) => `move ${np} to the far left`, op: (i, id) => ({ action: 'widget.move', target: 'board', args: { widget: id, x: 0, y: 0, w: null, h: null } }) },
  link: { say: (np) => `link ${np} to group B`, op: (i, id) => ({ action: 'widget.setLink', target: 'board', args: { widget: id, color: 'B' } }) },
}

async function run(say, verb, at) {
  const widgets = THREE.map((s, i) => chartW(`w${i}`, i, THREE.length))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, THREE[i]])), { geometry: GEOM })
  const snap = () => widgets.map(w => { const x = m.board.state.widgets.find(y => y.id === w.id) || null; return JSON.stringify([x, m.board.state.groupSyms[x && x.color !== 'N' ? x.color : `N:${w.id}`]]) })
  const before = snap()
  p.st.envelopes.push(() => p.env('apply', [VERBS[verb].op(at, `w${at}`)]))
  const out = String(await m.say(say) || '')
  const after = snap()
  return { out, text: screen.queryByTestId('agent-transcript')?.textContent || '', changed: after.map((x, i) => (x !== before[i] ? i : null)).filter(x => x != null) }
}

// [the words' noun phrase, the chart it means]
const MEANS = [
  ['the AMD chart', 1], ['the AMD one', 1], ['the second chart', 1], ['the middle chart', 1],
  ['the TSLA chart', 2], ['the right chart', 2], ['the third one', 2],
]
// a move to the far left of the chart already there changes nothing: that plan is no write to test
const wrongs = (verb, means) => [0, 1, 2].filter(i => i !== means && !(verb === 'move' && i === 0))
const WRONG = MEANS.flatMap(([np, means]) => Object.keys(VERBS).flatMap(verb => wrongs(verb, means).map(at => [VERBS[verb].say(np), verb, at, THREE[means]])))
describe('W3: a board op on a chart the words did NOT name is asked, and nothing is written', () => {
  it('generated', () => expect(WRONG.length).toBe(7 * 2 + 7 * 2 + 7 * 1))
  it.each(WRONG)('"%s" (%s), the plan on chart %s, not the %s chart', async (say, verb, at) => {
    const r = await run(say, verb, at)
    expect(r.changed, `the board was written: ${r.out}`).toEqual([])
    expect(r.out || r.text.slice(-400), 'asked').toMatch(/\?/)
  }, 60000)
})

// ── controls (golden plans): the board op on the chart the words name still runs ──────────────────────────────────────
const RIGHT = MEANS.flatMap(([np, means]) => Object.keys(VERBS).map(verb => [VERBS[verb].say(np), verb, means]))
describe('W3 controls: the same words, the plan on the meant chart — it runs', () => {
  it('generated', () => expect(RIGHT.length).toBe(7 * 3))
  it.each(RIGHT)('"%s" (%s) on chart %s runs', async (say, verb, at) => {
    const r = await run(say, verb, at)
    expect(r.changed.includes(at), `the meant chart was not written: ${r.out}`).toBe(true)
  }, 60000)
})

// ── no needless ask: "<ordinal> one" + a BOARD op (master ran it; W3 keeps that for the one chart the ordinal places) ─────
// ("<ordinal> one" names no chart for a CHART op's model plan — deixis chartsNamedBy P1 — unchanged; a board op on another chart
//  than the ordinal's is asked: the W3 tightening)
const ORD = [['the first one', 0], ['the second one', 1], ['the third one', 2]]
// (a move of the leftmost chart to the far left changes nothing: no write to see)
const ORD_RIGHT = ORD.flatMap(([np, means]) => Object.keys(VERBS).filter(verb => !(verb === 'move' && means === 0)).map(verb => [VERBS[verb].say(np), verb, means]))
const ORD_WRONG = ORD.flatMap(([np, means]) => Object.keys(VERBS).flatMap(verb => wrongs(verb, means).map(at => [VERBS[verb].say(np), verb, at])))
describe('W3 ordinal: "<ordinal> one" with a board op runs on the chart it places (as on master), never on another', () => {
  it.each(ORD_RIGHT)('"%s" (%s) on chart %s runs, no question', async (say, verb, at) => {
    const r = await run(say, verb, at)
    expect(r.changed.includes(at), `needless ask: ${r.out}`).toBe(true)
  }, 60000)
  it.each(ORD_WRONG)('"%s" (%s), the plan on chart %s → asked, nothing written', async (say, verb, at) => {
    const r = await run(say, verb, at)
    expect(r.changed, `the board was written: ${r.out}`).toEqual([])
  }, 60000)
})

// ── the exclusion gate (spatialCheck withoutExcludedCharts): a board op on a chart the words set aside is dropped ───────────
const EXCL = [
  ['link the NVDA chart to group B, not the AMD chart', 'link', 1, 0],
  ['make the TSLA chart 4 columns wider but leave the AMD chart alone', 'resize', 1, 2],
  ['move the TSLA chart to the far left, not the AMD one', 'move', 1, 2],
]
describe('W3 exclusion: a board op on the chart the words set aside is never applied; the op on the chart meant runs', () => {
  it.each(EXCL)('"%s" (%s): the plan on set-aside chart %s → nothing written', async (say, verb, aside) => {
    const r = await run(say, verb, aside)
    expect(r.changed.includes(aside), `the set-aside chart was written: ${r.out}`).toBe(false)
  }, 60000)
  it.each(EXCL)('"%s" (%s): the plan on the meant chart (not %s, but %s) runs', async (say, verb, aside, meant) => {
    const r = await run(say, verb, meant)
    expect(r.changed.includes(meant), r.out).toBe(true)
  }, 60000)
})

// ── #4004 review pins (combined list): each guards one structural line of W3; every pin's mutant is shown killed in the PR ─────
// a general runner: the board, the words, the scripted ops (each an op or a list), an optional click and an optional host wrap
async function runOps(say, opsOf, { select = null, wrap = null } = {}) {
  const widgets = THREE.map((s, i) => chartW(`w${i}`, i, THREE.length))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, THREE[i]])), { geometry: GEOM })
  if (wrap) wrap(m.h)
  if (select) p.select(select)
  const snap = () => widgets.map(w => { const x = m.board.state.widgets.find(y => y.id === w.id) || null; return JSON.stringify([x, m.board.state.groupSyms[x && x.color !== 'N' ? x.color : `N:${w.id}`]]) })
  const before = snap()
  p.st.envelopes.push((b) => p.env('apply', opsOf(b)))
  const out = String(await m.say(say) || '')
  const after = snap()
  return { out, text: screen.queryByTestId('agent-transcript')?.textContent || '', changed: after.map((x, i) => (x !== before[i] ? i : null)).filter(x => x != null) }
}
const askedR = (r) => /\?/.test(r.out || r.text.slice(-400))
const resizeOp = (i) => VERBS.resize.op(i, `w${i}`)
const linkOp = (i) => VERBS.link.op(i, `w${i}`)

describe('#4004 pins', () => {
  // 1 (`!board` in screenDeicticOps): a board op is never RE-AIMED onto the click — its chart is an arg, not its target
  it('1 · a board op with a click elsewhere ("make this one 4 columns wider", AMD clicked, plan on NVDA) → asked, nothing written', async () => {
    const r = await runOps('make this one 4 columns wider', () => [resizeOp(0)], { select: 'w1' })
    expect(r.changed, r.out).toEqual([])
    expect(askedR(r), r.out).toBe(true)
  }, 60000)
  // 2 (spatialCheck withoutExcludedCharts' board drop): "…everything except the AMD chart" never touches AMD
  it('2 · "link everything to group B except the AMD chart" — a plan linking all three → AMD never linked', async () => {
    const r = await runOps('link everything to group B except the AMD chart', () => [linkOp(0), linkOp(1), linkOp(2)])
    expect(r.changed.includes(1), r.out).toBe(false)
  }, 60000)
  // …and at the GATE itself (withoutExcludedCharts: the applied path's last screen — after an Apply, the only one): the board op on
  // AMD is dropped, the others kept (the panel's question above comes first, so the panel alone cannot show the gate's drop)
  it('2 · the gate: "link everything to group B except the AMD chart" — the op linking AMD is dropped, NVDA / TSLA kept', () => {
    const fb = makeBoard(THREE.map((s, i) => ({ id: `w${i}`, type: 'chart', x: i * 8, y: 0, w: 8, h: 20, color: 'N', opts: { settings: mergeChartSettings(null), tf: 'D' } })), Object.fromEntries(THREE.map((s, i) => [`N:w${i}`, s])))
    const host = { ...fb.host, charts: { ...fb.host.charts, selected: () => null } }
    const g = withoutExcludedCharts([linkOp(0), linkOp(1), linkOp(2)], ['link everything to group B except the AMD chart'], { host, getCapability, getTargetKind })
    expect(g.dropped).toBe(1)
    expect(g.ops.map(o => o.args.widget)).toEqual(['w0', 'w2'])
  })
  it('2 · "resize everything except the AMD chart" — a plan resizing AMD → AMD never resized', async () => {
    const r = await runOps('make everything 4 columns wider except the AMD chart', () => [resizeOp(1)])
    expect(r.changed.includes(1), r.out).toBe(false)
  }, 60000)
  // 3 (opCharts `split('~')[0]`): an EXTRA TAB's chart ref is "<widget>~<tab>" — a board op on that widget maps to it and is screened
  it('3 · AMD\'s widget showing an extra tab (ref w1~t2): "link the NVDA chart to group B", plan linking w1 → asked, nothing written', async () => {
    const tab = (h) => {
      const base = h.charts
      const re = (s) => (s && s.ref === 'w1' ? { ...s, ref: 'w1~t2' } : s)
      h.charts = { ...base, list: () => base.list().map(re), read: (ref) => re(base.read(ref === 'w1~t2' ? 'w1' : ref)) }
    }
    const r = await runOps('link the NVDA chart to group B', () => [linkOp(1)], { wrap: tab })
    expect(r.changed, r.out).toEqual([])
    expect(askedR(r), r.out).toBe(true)
  }, 60000)
  // 4 (screenUnnamedTargets' ordinal keep is for BOARD ops only): "<ordinal> one" on a CHART op still asks
  // (asserted at the screen itself: in the panel an instant reader settles "<ordinal> one" chart requests before any model plan, so
  //  the panel cannot show which screen decided; the screen's own verdict is the line under test)
  it('4 · "<ordinal> one" + a CHART op on the chart it places → screenUnnamedTargets asks; + a BOARD op there → passes', () => {
    const fb = makeBoard(THREE.map((s, i) => ({ id: `w${i}`, type: 'chart', x: i * 8, y: 0, w: 8, h: 20, color: 'N', opts: { settings: mergeChartSettings(null), tf: 'D' } })), Object.fromEntries(THREE.map((s, i) => [`N:w${i}`, s])))
    const host = { ...fb.host, charts: { ...fb.host.charts, selected: () => null } }
    const chartOp = screenUnnamedTargets({ host, ops: [{ action: 'chart.setScale', target: 'w2', args: { scale: 'log' } }], text: 'put the third one on a log scale', getCapability, getTargetKind })
    expect(chartOp?.ask, 'a chart op on "the third one" is asked').toBeTruthy()
    const boardOp = screenUnnamedTargets({ host, ops: [linkOp(2)], text: 'link the third one to group B', getCapability, getTargetKind })
    expect(boardOp).toBeNull()
  })
  // 5 (clauseTargets `on.size > 1 → null`): a swap's two charts are never read as its first chart
  it('5 · "put the TSLA chart where the NVDA chart is" — a board.swap of NVDA and TSLA → both move, no question', async () => {
    const r = await runOps('put the TSLA chart where the NVDA chart is', () => [{ action: 'board.swap', target: 'board', args: { a: 'w0', b: 'w2' } }])
    expect(r.changed.sort(), r.out).toEqual([0, 2])
    expect(askedR(r), r.out).toBe(false)
  }, 60000)
  // 5 at the screen (screenDeicticOps, exported): a swap whose FIRST chart is the set-aside one is not read as "an op on the set-aside
  // chart" — the per-clause reader steps aside (on.size > 1 → null) and the later screens decide; read as one chart it would answer
  // "You asked me to leave that chart alone" about the swap. (The panel asks either way, nothing written; the screen's verdict is the
  // line under test.)
  it.each([[1, 2], [1, 0]])(`5 · the screen: a swap of w%i and w%i beside "…but don't touch the AMD chart" is never read as one op on AMD`, (a, b) => {
    const fb = makeBoard(THREE.map((s, i) => ({ id: `w${i}`, type: 'chart', x: i * 8, y: 0, w: 8, h: 20, color: 'N', opts: { settings: mergeChartSettings(null), tf: 'D' } })), Object.fromEntries(THREE.map((s, i) => [`N:w${i}`, s])))
    const host = { ...fb.host, charts: { ...fb.host.charts, selected: () => 'w0' } }
    const tf = (i) => ({ action: 'chart.setTimeframe', target: `w${i}`, args: { timeframe: 'W' } })
    const r = screenDeicticOps({ host, ops: [tf(0), tf(2), { action: 'board.swap', target: 'board', args: { a: `w${a}`, b: `w${b}` } }], text: "make this one weekly, make the TSLA chart weekly, but don't touch the AMD chart", getCapability, getTargetKind, parse: fastParse })
    expect(r?.ask, 'the plan is still asked about').toBeTruthy()
    expect(r.ask.action).not.toBe('board.swap')
    expect(r.ask.text).not.toMatch(/leave that chart alone/)
  })
  // 6 (RAIL_OWNED): a chart REMOVAL is screened only by the chart rail (its own target identity), never by the deixis screens
  it.each(['close the rightmost chart', 'remove the chart on the right'])('6 · "%s" — a plan closing chart 2 → closed, no question (the chart rail reads the place; the deixis screens would ask)', async (say) => {
    const r = await runOps(say, () => [{ action: 'widget.remove', target: 'board', args: { widget: 'w2' } }])
    expect(r.changed, r.out).toEqual([2])
    expect(askedR(r), r.out).toBe(false)
  }, 60000)
})

// ── #4004 CI (ac4cbddcb1 red): W3 screened board ops with every chart-target screen, so words that identify NO chart (or are
// unsure among charts) asked / proposed about a board op master ran. A board op keeps the WRONG-chart screens (words that
// identify another chart, an excluded chart, the click, an ordinal); words naming no chart never ask about it, as on master.
describe('#4004 CI: a board op the words do not mis-aim runs as on master', () => {
  const TWO = () => [{ id: 'c1', x: 0, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }, { id: 'c2', x: 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }]
  async function two(say, ops) {
    const m = p.mount(TWO(), { 'N:c1': 'NVDA', 'N:c2': 'AMD' }, { geometry: GEOM })
    p.st.envelopes.push(() => p.env('apply', ops))
    const out = String(await m.say(say) || '')
    return { out, w: (id) => m.board.state.widgets.find(x => x.id === id), syms: m.board.state.groupSyms }
  }
  it('"swap the two charts" (board.swap of both) → swapped, no question, no card', async () => {
    const r = await two('swap the two charts', [{ action: 'board.swap', target: 'board', args: { a: 'c1', b: 'c2' } }])
    expect(r.w('c1').x, r.out).toBe(12)
    expect(r.w('c2').x, r.out).toBe(0)
    expect(r.out).not.toMatch(/\?|wasn.t sure/)
  }, 60000)
  it('"put the right chart on the left side, 8 cells across" (widget.move of the right chart) → moved, no question', async () => {
    const r = await two('put the right chart on the left side, 8 cells across', [{ action: 'widget.move', target: 'board', args: { widget: 'c2', x: 0, y: 0, w: 8, h: 20 } }])
    expect(r.w('c2').x, r.out).toBe(0)
    expect(r.w('c2').w, r.out).toBe(8)
    expect(r.out).not.toMatch(/\?/)
  }, 60000)
  it('"and a weekly tab" (chart.addTab on the left chart, no chart words) → the tab is added, no question', async () => {
    const r = await two('and a weekly tab', [{ action: 'chart.addTab', target: 'board', args: { widget: 'c1', timeframe: 'W', name: null } }])
    expect(sanitizeChartTabs(r.w('c1').opts).tabs.length, r.out).toBe(1)
    expect(r.out).not.toMatch(/\?/)
  }, 60000)
  // controls (the W3 screens kept): words that identify ANOTHER chart still ask about the board op, nothing written
  it('control: "make the NVDA chart 8 columns wide" — a plan resizing the AMD chart → asked, nothing written', async () => {
    const r = await two('make the NVDA chart 8 columns wide', [{ action: 'widget.move', target: 'board', args: { widget: 'c2', x: 12, y: 0, w: 8, h: 20 } }])
    expect(r.w('c2').w, r.out).toBe(12)
    expect(r.out).toMatch(/\?/)
  }, 60000)
})
