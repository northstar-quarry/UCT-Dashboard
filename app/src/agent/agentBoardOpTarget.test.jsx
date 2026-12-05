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
