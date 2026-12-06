// (g) part (1), owner 12-05 — "Change the bottom two charts to hourly timeframes and leave the top two exactly as they are" on a
// 2x2 board: the CORRECT plan (hourly on the bottom two) was VETOED ("which chart?"). Two root causes, both in the exclusion
// object reader (spatialCheck.readExclusionObjects):
//   (a) a counted absolute line with the side first ("the top two", "the upper pair", "the left two") was read by no reader
//       (only "the two on the top", the count first) → UNPLACED; now read with the line resolver "the top row" uses (pickLine
//       over linesOf), exact when that line holds exactly that many charts, UNPLACED otherwise;
//   (b) a degree adverb before the stay tail ("exactly as they are", "precisely as they are") stayed in the object → UNPLACED;
//       now stripped by word class (an -ly adverb of 6+ letters that is no timeframe word), never a listed word.
// Through the REAL panel (useAgent, every rail); the model's plan is scripted. Planner v1 (envelopes) and v2 (installStepServer).
// Negative controls: the same words with a plan touching a kept chart still ask (nothing written); a 3-chart column "leave the
// top two" (no line of two) with a plan on a kept chart still asks.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'
import { makeBoard } from './__fixtures__/board'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { wholeLinesNamed } from './spatialCheck'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p
beforeEach(() => { p = setupPanel() })
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const W = (id, x, y, w, h) => ({ id, x, y, w, h, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } })
// 2x2: w0 top-left, w1 top-right, w2 bottom-left, w3 bottom-right (the host's chart order: by row, then column)
const GRID = { widgets: [W('w0', 0, 0, 12, 10), W('w1', 12, 0, 12, 10), W('w2', 0, 10, 12, 10), W('w3', 12, 10, 12, 10)], syms: ['SPY', 'QQQ', 'NVDA', 'AAPL'] }
// a column of three: w0 top, w1 middle, w2 bottom
const COL = { widgets: [W('w0', 0, 0, 24, 7), W('w1', 0, 7, 24, 7), W('w2', 0, 14, 24, 6)], syms: ['SPY', 'QQQ', 'NVDA'] }
const refOf = (b, i) => (b.context.charts || [])[i]?.ref

function mountBoard(board) {
  const m = p.mount(board.widgets, Object.fromEntries(board.widgets.map((w, i) => [`N:${w.id}`, board.syms[i]])))
  const snap = () => board.widgets.map(w => JSON.stringify([m.board.state.widgets.find(x => x.id === w.id) || null, m.board.state.groupSyms[`N:${w.id}`]]))
  return { m, snap }
}
async function runV1(board, say, at) {
  const { m, snap } = mountBoard(board)
  const before = snap()
  p.st.envelopes.push((b) => p.env('apply', at.map(i => ({ action: 'chart.setTimeframe', target: refOf(b, i), args: { timeframe: '60' } }))))
  const out = String(await m.say(say) || '')
  const after = snap()
  return { out, text: screen.queryByTestId('agent-transcript')?.textContent || '', changed: after.map((x, i) => (x !== before[i] ? i : null)).filter(x => x != null) }
}
const asked = (r) => /\?|which chart|did you mean|do you mean/i.test(r.out || r.text.slice(-400))

const OWNER = 'Change the bottom two charts to hourly timeframes and leave the top two exactly as they are'
// the bottom two changed, the top two kept — the owner's sentence and paraphrases (both readers: count-after-side, adverbs)
const BOTTOM_KEEP_TOP = [
  OWNER,
  'change the bottom two charts to hourly and leave the top two precisely as they are',
  'make the bottom two hourly, leave the top two alone',
  'make the lower two hourly and keep the upper pair exactly as they are',
  'switch the bottom row to hourly and leave the top row entirely untouched',
  'make the lower pair hourly but leave the top two completely untouched',
  'make the bottom two hourly, keep the upper two exactly the same',
]
const RIGHT_KEEP_LEFT = [
  'make the right two hourly and leave the left two exactly as they are',
  'change the right pair to hourly but keep the left pair precisely as they are',
]

describe('(g) owner sentence + paraphrases on a 2x2: the correct plan executes, no question (planner v1)', () => {
  it.each(BOTTOM_KEEP_TOP)('"%s" — plan on the bottom two → both hourly, the top two untouched', async (say) => {
    const r = await runV1(GRID, say, [2, 3])
    expect(r.changed, r.out).toEqual([2, 3])
    expect(asked(r), r.out).toBe(false)
  }, 60000)
  it.each(RIGHT_KEEP_LEFT)('"%s" — plan on the right two → both hourly', async (say) => {
    const r = await runV1(GRID, say, [1, 3])
    expect(r.changed, r.out).toEqual([1, 3])
    expect(asked(r), r.out).toBe(false)
  }, 60000)
})

// Disclosed limit: a degree word with no -ly form ("just as it is") is not in the adverb class, so that object stays UNPLACED
// and the correct plan is ASKED (safe, never a wrong write; unchanged from master). Pinned as a known gap.
describe('(g) known gap (asked, never written): "just as it is"', () => {
  it.fails('"switch the bottom row to hourly and leave the top row just as it is" — plan on the bottom two → both hourly', async () => {
    const r = await runV1(GRID, 'switch the bottom row to hourly and leave the top row just as it is', [2, 3])
    expect(r.changed, r.out).toEqual([2, 3])
  }, 60000)
  it('…and the same words with a plan on the top row are never written', async () => {
    const r = await runV1(GRID, 'switch the bottom row to hourly and leave the top row just as it is', [0, 1, 2, 3])
    expect(r.changed, r.out).toEqual([])
  }, 60000)
})

// Pre-existing, outside (g): a SINGULAR keep tail after a plural line ("leave the top row as it is") is asked on master too, with
// or without an adverb ("it" is read as a pointer by the deictic screen). Safe (nothing written); pinned as a known gap.
describe('(g) known gap, pre-existing (asked, never written): "the top row as it is"', () => {
  it.fails('"switch the bottom row to hourly and leave the top row as it is" — plan on the bottom two → both hourly', async () => {
    const r = await runV1(GRID, 'switch the bottom row to hourly and leave the top row as it is', [2, 3])
    expect(r.changed, r.out).toEqual([2, 3])
  }, 60000)
})

describe('(g) negative controls: a plan touching a kept chart is still asked, nothing written', () => {
  it.each(BOTTOM_KEEP_TOP.flatMap(say => [[say, [0, 1, 2, 3]], [say, [0, 2]]]))('"%s" — plan on %j → asked, nothing written', async (say, at) => {
    const r = await runV1(GRID, say, at)
    expect(r.changed, r.out).toEqual([])
    expect(asked(r), r.out).toBe(true)
  }, 60000)
  it.each([
    ['make the bottom one hourly and leave the top two exactly as they are', [0]],
    ['make the bottom one hourly and leave the top two exactly as they are', [1]],
    ['make the bottom one hourly, leave the upper pair alone', [1, 2]],
  ])('a column of three, "%s" (no line of two), plan on %j → asked, nothing written', async (say, at) => {
    const r = await runV1(COL, say, at)
    expect(r.changed, r.out).toEqual([])
    expect(asked(r), r.out).toBe(true)
  }, 60000)
})

describe('(g) planner v2 (installStepServer): the same outcomes through v2 steps, grouped and split', () => {
  let srv
  beforeEach(() => { _resetAgentConfig() })
  afterEach(() => { srv?.uninstall?.(); srv = null; _resetAgentConfig() })
  const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 }) }
  const tf = (i) => (c) => ({ action: 'chart.setTimeframe', target: refOf(c.body, i), args: { timeframe: '60' }, mode: 'apply' })
  async function runV2(board, say, script) {
    srv = installStepServer(p, script)
    const { m, snap } = mountBoard(board)
    const before = snap()
    await m.say(say)
    await settled()
    const after = snap()
    return { changed: after.map((x, i) => (x !== before[i] ? i : null)).filter(x => x != null), text: screen.queryByTestId('agent-transcript')?.textContent || '' }
  }
  it('owner sentence — ONE grouped step on the bottom two → both hourly', async () => {
    const r = await runV2(GRID, OWNER, [(c) => ({ group: [tf(2)(c), tf(3)(c)] }), { reply: '' }])
    expect(r.changed, r.text.slice(-300)).toEqual([2, 3])
  }, 60000)
  it('owner sentence — SPLIT steps (one chart each) on the bottom two → both hourly', async () => {
    const r = await runV2(GRID, OWNER, [tf(2), tf(3), { reply: '' }])
    expect(r.changed, r.text.slice(-300)).toEqual([2, 3])
  }, 60000)
  it('"make the lower two hourly and keep the upper pair exactly as they are" — grouped on the bottom two → both hourly', async () => {
    const r = await runV2(GRID, 'make the lower two hourly and keep the upper pair exactly as they are', [(c) => ({ group: [tf(2)(c), tf(3)(c)] }), { reply: '' }])
    expect(r.changed, r.text.slice(-300)).toEqual([2, 3])
  }, 60000)
  it('control: owner sentence — ONE grouped step on all four → the top two never written', async () => {
    const r = await runV2(GRID, OWNER, [(c) => ({ group: [tf(0)(c), tf(1)(c), tf(2)(c), tf(3)(c)] }), { reply: '' }])
    expect(r.changed.filter(i => i < 2), r.text.slice(-300)).toEqual([])
  }, 60000)
  it('control: owner sentence — a SPLIT step on a top chart → never written', async () => {
    const r = await runV2(GRID, OWNER, [tf(2), tf(0), { reply: '' }])
    expect(r.changed.includes(0), r.text.slice(-300)).toBe(false)
  }, 60000)
})

// ── #4019 review pins (C2, C3): the counted-line reader's two guards ────────────────────────────────────────────────────
// C2 — countedLine's ORD_W guard: an ORDINAL count ("the first two", "the last two") is a reading-order count (the ordinal
// reader's), never a whole line. Without it the line resolver maps first→top / last→bottom and names that line's charts.
// C3 — the PLACE_BEFORE / NOT_TARGET_PREP skip on the counted TARGET reader: a counted line that is the frame of a place
// ("the middle one of the top two") or a preposition's object ("onto the top two") is not itself the target.
const R23 = { widgets: [W('w0', 0, 0, 12, 10), W('w1', 12, 0, 12, 10), W('w2', 0, 10, 8, 10), W('w3', 8, 10, 8, 10), W('w4', 16, 10, 8, 10)], syms: ['SPY', 'QQQ', 'NVDA', 'AAPL', 'TSLA'] }
const linesNamed = (board, t) => {
  const fb = makeBoard(board.widgets.map(w => ({ ...w, opts: { settings: mergeChartSettings(null), tf: 'D' } })), Object.fromEntries(board.widgets.map((w, i) => [`N:${w.id}`, board.syms[i]])))
  return [...wholeLinesNamed(t, fb.host.charts.list())]
}
describe('#4019 C2: an ordinal count is never a whole line', () => {
  it.each([['GRID', 'make the first two weekly'], ['GRID', 'make the last two weekly'], ['R23', 'make the first two weekly']])('%s: "%s" names no line', (bn, t) => {
    expect(linesNamed({ GRID, R23 }[bn], t)).toEqual([])
  })
  it('control: "make the top two weekly" names the top row', () => { expect(linesNamed(GRID, 'make the top two weekly')).toEqual(['w0', 'w1']) })
  // through the panel: on a row of two over a row of three, "the first two" with a plan on SPY + NVDA (not the reading-order
  // pair) is confirmed with BOTH charts named as unsure — the words name neither as a line — and nothing is written
  it('panel: R23 "make the first two weekly", plan on SPY + NVDA → nothing written, both named as unsure', async () => {
    const m = p.mount(R23.widgets, Object.fromEntries(R23.widgets.map((w, i) => [`N:${w.id}`, R23.syms[i]])))
    const snap = () => R23.widgets.map(w => JSON.stringify(m.board.state.widgets.find(x => x.id === w.id) || null))
    const before = snap()
    p.st.envelopes.push((b) => p.env('apply', [0, 2].map(i => ({ action: 'chart.setTimeframe', target: refOf(b, i), args: { timeframe: 'W' } }))))
    const out = String(await m.say('make the first two weekly') || '')
    expect(snap()).toEqual(before)
    expect(out).toMatch(/sure you meant Chart \(SPY\) and Chart \(NVDA\)/)
  }, 60000)
})
describe('#4019 C3: a counted line that frames a place or is a preposition\'s object is not the target', () => {
  it.each(['make the middle one of the top two weekly', 'make the left one of the top two weekly', 'make the first chart in the top two weekly', 'put AAPL onto the top two'])('"%s" names no line', (t) => {
    expect(linesNamed(GRID, t)).toEqual([])
  })
  // (a move clause is skipped before either guard: not a C3 kill, kept as a control)
  it('control: "move AAPL to the top two" names no line', () => { expect(linesNamed(GRID, 'move AAPL to the top two')).toEqual([]) })
  it('panel: GRID "make the middle one of the top two weekly", plan on both top charts → nothing written', async () => {
    const r = await runV1(GRID, 'make the middle one of the top two weekly', [0, 1])
    expect(r.changed, r.out).toEqual([])
  }, 60000)
})

// ── #4024 review (AUDIT-2 survivors D4, D5) through the panel ──────────────────────────────────────────────────────────
describe('#4024 D4 (safety): a stated count that does not fit the line asks, with zero ops — the exclusion reader\'s own question', () => {
  it.each([[[0, 1, 2, 3]], [[2, 3]]])('2x2 "make every chart hourly, the upper three can stay", plan on %j → nothing written, asked with the board\'s charts as choices', async (at) => {
    const r = await runV1(GRID, 'make every chart hourly, the upper three can stay', at)
    expect(r.changed, r.out).toEqual([])
    expect(r.out).toMatch(/Which chart do you mean\? Pick one/)                    // the UNPLACED question (choices), not a generic retry
  }, 60000)
  it('control: the matching count ("the upper two can stay") excludes exactly the top row — a plan on the bottom two runs, no question', async () => {
    const r = await runV1(GRID, 'make every chart hourly, the upper two can stay', [2, 3])
    expect(r.changed, r.out).toEqual([2, 3])
    expect(asked(r), r.out).toBe(false)
  }, 60000)
  it('control: the matching count with a plan on all four → the top row is never written', async () => {
    const r = await runV1(GRID, 'make every chart hourly, the upper two can stay', [0, 1, 2, 3])
    expect(r.changed.filter(i => i < 2), r.out).toEqual([])
  }, 60000)
})
describe('#4024 D5: "the right-hand / righthand …" stays → the right column is excluded and the rest runs with no question', () => {
  it.each(['the right-hand ones can stay', 'the righthand two can stay', 'the right ones can stay', 'the righthand ones can stay'])('2x2 "make every chart hourly, %s", plan on the left column → runs, no question', async (t) => {
    const r = await runV1(GRID, `make every chart hourly, ${t}`, [0, 2])
    expect(r.changed, r.out).toEqual([0, 2])
    expect(asked(r), r.out).toBe(false)
  }, 60000)
})
