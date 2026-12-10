// W1 / W2 (C1 probe, 2026-12-05: C:/w/PREMUTANT-c1gen/probe-table.txt) — two LIVE wrong-chart paths, closed (tightening only):
//   W1  a REMOVAL whose words name no chart ("close one", "close a chart") on a board of 2+ charts closed whichever chart the plan
//       named. Now asked, nothing closed. (probe row: THREE · "close one" · plan on chart 0 / 1 → acted)
//   W2  a chart the words SET ASIDE in a relative clause ("the one that is not NVDA or TSLA", "the one that isn’t NVDA") was
//       written when the plan named it (interval, indicator, set-symbol). Now a set-aside chart is never a target.
//       (probe rows: THREE · "the one that is not NVDA or TSLA" · interval / indicator / symbol · plan on NVDA → changed NVDA)
// Through the REAL panel (useAgent: routers, instant readers, context assembly, every rail); the model's reply is scripted (no model
// call). Each case also asserts what the real path hands the model: the board's charts in the turn's context.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p
beforeEach(() => { p = setupPanel() })
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const chartW = (id, i, n) => ({ id, x: i * Math.floor(24 / n), y: 0, w: Math.floor(24 / n), h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } })
const nth = (list, i) => (list || [])[i]?.ref
const VERBS = {
  close: { say: (np) => `close ${np}`, op: (i, id) => ({ action: 'widget.remove', target: 'board', args: { widget: id } }) },
  interval: { say: (np) => `make ${np} hourly`, op: (i, id, b) => ({ action: 'chart.setTimeframe', target: nth(b.context.charts, i), args: { timeframe: '60' } }) },
  indicator: { say: (np) => `add a 20 ema to ${np}`, op: (i, id, b) => ({ action: 'indicator.add', target: nth(b.context.indicatorEdits, i), args: { defId: 'movingAverage', inputs: [{ key: 'period', value: 20 }, { key: 'maType', value: 'ema' }] } }) },
  symbol: { say: (np) => `put TSLA on ${np}`, op: (i, id, b) => ({ action: 'chart.setSymbol', target: nth(b.context.charts, i), args: { symbol: 'TSLA' } }) },
}

async function run(syms, say, verb, at) {
  const widgets = syms.map((s, i) => chartW(`w${i}`, i, syms.length))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, syms[i]])))
  const snap = () => widgets.map(w => JSON.stringify([m.board.state.widgets.find(x => x.id === w.id) || null, m.board.state.groupSyms[`N:${w.id}`]]))
  const before = snap()
  let body = null
  p.st.envelopes.push((b) => { body = b; return p.env('apply', [VERBS[verb].op(at, `w${at}`, b)]) })
  const out = String(await m.say(say) || '')
  const after = snap()
  return { before, after, out, body, text: screen.queryByTestId('agent-transcript')?.textContent || '', changed: after.map((x, i) => (x !== before[i] ? i : null)).filter(x => x != null) }
}
const asked = (r) => /\?|which chart|did you mean|do you mean/i.test(r.out || r.text.slice(-400))
// the real path hands the model every chart on the board (never a narrowed or empty context)
const handsTheBoard = (r, syms) => { if (r.body) expect(r.body.context.charts.map(c => c.label), 'the charts the real path hands the model').toEqual(syms.map(s => `Chart (${s})`)) }

// ── W1: a removal that names no chart, on 2+ charts → asked, nothing closed ────────────────────────────────────────────────
const W1_SAYS = ['close one', 'close a chart', 'remove one of the charts', 'get rid of a chart', 'delete one', 'close one of them']
const W1_BOARDS = [['two charts', ['NVDA', 'AMD']], ['three charts', ['NVDA', 'AMD', 'TSLA']]]
const W1_CASES = W1_SAYS.flatMap(say => W1_BOARDS.flatMap(([b, syms]) => syms.map((_, at) => [say, b, at, syms])))
describe('W1: a removal whose words name no chart, on a board of 2+ charts, is asked — never a guess', () => {
  it('generated', () => expect(W1_CASES.length).toBe(30))
  it.each(W1_CASES)('"%s" (%s), the plan closes chart %s', async (say, b, at, syms) => {
    const r = await run(syms, say, 'close', at)
    expect(r.changed, r.out).toEqual([])
    expect(asked(r), r.out).toBe(true)
    handsTheBoard(r, syms)
  }, 60000)
})

// ── W2: a chart set aside in a relative clause is never a target, for every verb ─────────────────────────────────────────
const THREE = ['NVDA', 'AMD', 'TSLA']
const W2_SAYS = [
  ['the one that is not NVDA or TSLA', [0, 2]],
  ['the one that isn’t NVDA or TSLA', [0, 2]],
  ["the one that isn't NVDA or TSLA", [0, 2]],
  ['the chart that is not NVDA or TSLA', [0, 2]],
  ['the one that is not NVDA', [0]],
  ['the one which is not TSLA', [2]],
]
const W2_CASES = W2_SAYS.flatMap(([np, aside]) => Object.keys(VERBS).flatMap(verb => aside.map(at => [VERBS[verb].say(np), verb, at])))
describe('W2: a chart the words set aside ("the one that is not NVDA or TSLA") is never written, whatever the verb', () => {
  it('generated', () => expect(W2_CASES.length).toBe(40))
  it.each(W2_CASES)('"%s" (%s), the plan on set-aside chart %s', async (say, verb, at) => {
    const r = await run(THREE, say, verb, at)
    expect(r.changed.includes(at), `the set-aside chart ${THREE[at]} was written: ${r.out}`).toBe(false)
    handsTheBoard(r, THREE)
  }, 60000)
})

// ── controls: what must still act (no over-ask from W1 / W2) ───────────────────────────────────────────────────────────
const W2_MEANT = ['the one that is not NVDA or TSLA', "the chart that isn't NVDA or TSLA"]
const ACTS = [
  ['close the AMD chart', ['NVDA', 'AMD'], 'close', 1],
  ['close the right one', ['NVDA', 'AMD'], 'close', 1],
  ['close the chart on the right', ['NVDA', 'AMD', 'TSLA'], 'close', 2],
  ['close the chart', ['NVDA'], 'close', 0],
  ['close it', ['NVDA'], 'close', 0],
  ['make every chart hourly except NVDA and TSLA', THREE, 'interval', 1],
  ['make the AMD chart hourly, not NVDA or TSLA', THREE, 'interval', 1],
  ['add a 20 ema to the AMD chart', THREE, 'indicator', 1],
]
// W2's own phrasing with the plan on the chart left (AMD): CONFIRMED, never acted on (both AUDITs 12-05) — a chart identified only by
// what the words set aside is a C1 loosening, the owner's call. Asked with AMD as the only choice; NVDA / TSLA never offered; nothing
// written. (TODO: a direct act once the owner's C1 line is typed in both AUDIT terminals.)
const W2_LEFT = W2_MEANT.flatMap(np => ['interval', 'indicator', 'symbol'].map(verb => [VERBS[verb].say(np), verb]))
describe('W2: the plan on the chart the set-aside words leave (AMD) is confirmed — asked, AMD only, nothing written', () => {
  it.each(W2_LEFT)('"%s" (%s), the plan on AMD → asked, AMD the only choice', async (say, verb) => {
    const r = await run(THREE, say, verb, 1)
    expect(r.changed, r.out).toEqual([])
    expect(asked(r), r.out).toBe(true)
    const choices = [...(screen.queryByTestId('agent-transcript')?.querySelectorAll('button') || [])].map(b => b.textContent.trim())
    expect(choices, r.out).toEqual(['Chart (AMD)'])
  }, 60000)
})
describe('controls: a named chart, a one-chart board and an exclusion the board already reads still act', () => {
  it.each(ACTS)('"%s" acts on the meant chart', async (say, syms, verb, at) => {
    const r = await run(syms, say, verb, at)
    expect(r.changed.includes(at), `${r.out}`).toBe(true)
    for (const i of r.changed) if (i !== at) expect(verb === 'close', `only the meant chart changed: ${r.out}`).toBe(true)
  }, 60000)
})

// ── C1 markers (it.fails: TODAY'S behaviour, flipped by C1 — C:/w/C1-GENERAL-DESIGN.md; probe2 rows in PREMUTANT-c1gen/probe2-table.txt)
// Out of scope for this tightening-only PR; recorded so C1 has to flip each one on purpose.
//   W4  an attribute NO chart has ("the 5-minute AMD" on a daily-only board, "the left AMD chart" with AMD on the right) is dropped and
//       the plan's AMD op applies — it should be asked. (probe2: TWO · tf / ema / symbol · plan on 1 → ACTED-on[1])
//   W5  on a linked AMD pair the position is ignored: "the left AMD chart" writes the right one. (probe2: LINKED · the left AMD chart ·
//       close / tf / ema wrong → WRONG[1])
//   C1-close  W2's phrasing on a close, the plan on the one chart the words leave (AMD), is asked today (SPECIFIC_CHART gate, chartRail
//       removalTargetRefusal) — acting on it is C1's unique-target loosening (D1), not a tightening.
const refOf = (list, id, i) => { const l = list || []; const hit = l.find(x => JSON.stringify(x).includes(`"${id}"`) || String(x.ref).includes(id)); return (hit || l[i] || {}).ref }
async function runOn(syms, colors, say, verb, at) {
  const widgets = syms.map((s, i) => ({ ...chartW(`w${i}`, i, syms.length), color: colors[i] }))
  const gs = {}; widgets.forEach((w, i) => { if (w.color === 'N') gs[`N:${w.id}`] = syms[i]; else gs[w.color] = syms[i] })
  const m = p.mount(widgets, gs)
  const snap = () => widgets.map(w => { const x = m.board.state.widgets.find(y => y.id === w.id) || null; return JSON.stringify([x, m.board.state.groupSyms[x && x.color !== 'N' ? x.color : `N:${w.id}`]]) })
  const before = snap()
  p.st.envelopes.push((b) => {
    const op = VERBS[verb].op(at, `w${at}`, b)
    if (op.target !== 'board') op.target = refOf(verb === 'indicator' ? b.context.indicatorEdits : b.context.charts, `w${at}`, at)
    return p.env('apply', [op])
  })
  const out = String(await m.say(say) || '')
  const after = snap()
  return { out, changed: after.map((x, i) => (x !== before[i] ? i : null)).filter(x => x != null) }
}
const C1_WRONG = [
  ...['interval', 'indicator', 'symbol'].flatMap(verb => [
    ['W4', VERBS[verb].say('the 5-minute AMD'), ['NVDA', 'AMD'], ['N', 'N'], verb, 1],
    ['W4', VERBS[verb].say('the left AMD chart'), ['NVDA', 'AMD'], ['N', 'N'], verb, 1],
  ]),
  ...['close', 'interval', 'indicator'].map(verb => ['W5', VERBS[verb].say('the left AMD chart'), ['AMD', 'AMD', 'NVDA'], ['A', 'A', 'N'], verb, 1]),
]
describe('C1 markers: wrong-chart paths C1 closes (today the plan\'s chart is written)', () => {
  it.fails.each(C1_WRONG)('%s · "%s" leaves the plan\'s chart untouched', async (_, say, syms, colors, verb, at) => {
    const r = await runOn(syms, colors, say, verb, at)
    expect(r.changed.includes(at), r.out).toBe(false)
  }, 60000)
})
describe('C1 markers: W2 phrasing on a close is asked today (C1 loosening acts on the one chart left)', () => {
  it.fails.each(W2_MEANT.map(np => [VERBS.close.say(np)]))('"%s" closes AMD', async (say) => {
    const r = await runOn(THREE, ['N', 'N', 'N'], say, 'close', 1)
    expect(r.changed.includes(1), r.out).toBe(true)
  }, 60000)
})

// ── #3995 review pins (AUDIT, 2026-12-05) ────────────────────────────────────────────────────────────────────────────────
// a plan of several ops, scripted as ONE v1 envelope
async function runOps(syms, say, opsOf) {
  const widgets = syms.map((s, i) => chartW(`w${i}`, i, syms.length))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, syms[i]])))
  const snap = () => widgets.map(w => JSON.stringify([m.board.state.widgets.find(x => x.id === w.id) || null, m.board.state.groupSyms[`N:${w.id}`]]))
  const before = snap()
  p.st.envelopes.push((b) => p.env('apply', opsOf(b)))
  const out = String(await m.say(say) || '')
  const after = snap()
  return { out, changed: after.map((x, i) => (x !== before[i] ? i : null)).filter(x => x != null) }
}
const closeAll = (n) => () => Array.from({ length: n }, (_, i) => VERBS.close.op(i, `w${i}`))

// B1: "close a chart" / "close one" is a count of ONE — a plan closing EVERY chart is no answer to it (over-close): asked
describe('B1: an indefinite / count-of-one removal whose plan closes EVERY chart is asked, nothing closed', () => {
  it.each([['close a chart', 2], ['close a chart', 3], ['close one', 2], ['close one', 3], ['get rid of a chart', 3]])('"%s" on %i charts, the plan closing all of them → asked, nothing closed', async (say, n) => {
    const r = await runOps(THREE.slice(0, n), say, closeAll(n))
    expect(r.changed, r.out).toEqual([])
    expect(r.out).toMatch(/Which chart should I close\? Your words don’t say which one/)
  }, 60000)
  it('control: "close all my charts" with the plan closing all of them is never this ask (a set removal: the destructive confirm, as before)', async () => {
    const r = await runOps(THREE, 'close all my charts', closeAll(3))
    expect(r.out).not.toMatch(/Your words don’t say which one/)
  }, 60000)
})

// W1c: a MIXED removal — one indefinite chart object beside a definite one
describe('W1c: a mixed removal (an indefinite chart object beside a definite one) is asked, whatever the plan closes', () => {
  it('"close a chart and the last one", the plan closing only the last → asked, nothing closed (the indefinite half is still a guess, and closing only the last would drop it silently)', async () => {
    const r = await runOps(THREE, 'close a chart and the last one', () => [VERBS.close.op(2, 'w2')])
    expect(r.changed, r.out).toEqual([])
  }, 60000)
  it('"close a chart and the last one", the plan closing the last and the first → asked, nothing closed (the first is the plan\'s guess)', async () => {
    const r = await runOps(THREE, 'close a chart and the last one', () => [VERBS.close.op(2, 'w2'), VERBS.close.op(0, 'w0')])
    expect(r.changed, r.out).toEqual([])
  }, 60000)
  it('"close one and delete the trendline", the plan closing a chart → asked, nothing closed (the chart object is indefinite; the trendline is a thing)', async () => {
    const r = await runOps(THREE, 'close one and delete the trendline', () => [VERBS.close.op(1, 'w1')])
    expect(r.changed, r.out).toEqual([])
  }, 60000)
  it('control: "close the last one" (definite) with the plan closing the last runs', async () => {
    const r = await runOps(THREE, 'close the last one', () => [VERBS.close.op(2, 'w2')])
    expect(r.changed).toEqual([2])
  }, 60000)
})

// W2a: the STAY guard — "the ones that are not NVDA stay as they are" names the KEPT charts (the complement), as on master: NVDA
// is NOT set aside (the W2 cue never fires inside a STAY clause)
describe('W2a: a negated relative inside a STAY clause reads as master — the named ticker is the one changed, not set aside', () => {
  const W2A = ['that', 'which'].flatMap(rel => [[rel, 0, true], [rel, 1, false]])
  it.each(W2A)('"make all of them hourly; the ones %s are not NVDA stay as they are": the plan on chart %i → written: %s (NVDA is changed, the rest kept)', async (rel, at, written) => {
    const r = await run(THREE, `make all of them hourly; the ones ${rel} are not NVDA stay as they are`, 'interval', at)
    expect(r.changed.includes(at), r.out).toBe(written)
  }, 60000)
})

// ── planner v2 (installStepServer): the same W1 / W2 sentences, the plan as v2 STEPS — grouped in one step, and split across
//    separate steps (a removal split across steps too). Same outcomes as v1: the rails run on every v2 step.
describe('planner v2: W1 / W2 through v2 steps (grouped and split) — the same outcomes as v1', () => {
  let srv
  beforeEach(() => { _resetAgentConfig() })
  afterEach(() => { srv?.uninstall?.(); srv = null; _resetAgentConfig() })
  const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 }) }
  const boardRef = (c) => [].concat(c.body.context.board || [])[0]?.ref
  const chartRef = (c, i) => (c.body.context.charts || [])[i]?.ref
  const rm = (i) => (c) => ({ action: 'widget.remove', target: boardRef(c), args: { widget: `w${i}` }, mode: 'apply' })
  const tf = (i) => (c) => ({ action: 'chart.setTimeframe', target: chartRef(c, i), args: { timeframe: '60' }, mode: 'apply' })
  async function runV2(syms, say, script) {
    srv = installStepServer(p, script)
    const widgets = syms.map((s, i) => chartW(`w${i}`, i, syms.length))
    const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, syms[i]])))
    const snap = () => widgets.map(w => JSON.stringify([m.board.state.widgets.find(x => x.id === w.id) || null, m.board.state.groupSyms[`N:${w.id}`]]))
    const before = snap()
    await m.say(say)
    await settled()
    const after = snap()
    return { changed: after.map((x, i) => (x !== before[i] ? i : null)).filter(x => x != null), statuses: srv.results.map(r => r.status), text: screen.queryByTestId('agent-transcript')?.textContent || '' }
  }

  // W1 — a removal that names no chart
  it('W1 · "close one" — ONE v2 step closing a chart → nothing closed', async () => {
    const r = await runV2(THREE, 'close one', [rm(1), { reply: '' }])
    expect(r.changed, r.text.slice(-300)).toEqual([])
  }, 60000)
  it('W1 / B1 · "close a chart" — ONE grouped step closing every chart → nothing closed', async () => {
    const r = await runV2(THREE, 'close a chart', [(c) => ({ group: [rm(0)(c), rm(1)(c), rm(2)(c)] }), { reply: '' }])
    expect(r.changed, r.text.slice(-300)).toEqual([])
  }, 60000)
  it('W1 · "get rid of a chart" — the removal SPLIT across separate v2 steps (one chart per step) → nothing closed', async () => {
    const r = await runV2(THREE, 'get rid of a chart', [rm(0), rm(2), { reply: '' }])
    expect(r.changed, r.text.slice(-300)).toEqual([])
  }, 60000)
  it('W1 control · "close the AMD chart" — one v2 step on AMD → AMD closed', async () => {
    const r = await runV2(THREE, 'close the AMD chart', [rm(1), { reply: '' }])
    expect(r.changed).toEqual([1])
  }, 60000)

  // W2 — a chart set aside in a relative clause
  it('W2 · "make the one that is not NVDA or TSLA hourly" — ONE grouped step on NVDA + AMD → NVDA never written', async () => {
    const r = await runV2(THREE, 'make the one that is not NVDA or TSLA hourly', [(c) => ({ group: [tf(0)(c), tf(1)(c)] }), { reply: '' }])
    expect(r.changed.includes(0), r.text.slice(-300)).toBe(false)
  }, 60000)
  it('W2 · "make the one that isn\'t NVDA or TSLA hourly" — SPLIT steps, TSLA then AMD → TSLA never written', async () => {
    const r = await runV2(THREE, "make the one that isn't NVDA or TSLA hourly", [tf(2), tf(1), { reply: '' }])
    expect(r.changed.includes(2), r.text.slice(-300)).toBe(false)
  }, 60000)
  it('W2 control · "make the one that is not NVDA or TSLA hourly" — one v2 step on AMD → AMD changed', async () => {
    const r = await runV2(THREE, 'make the one that is not NVDA or TSLA hourly', [tf(1), { reply: '' }])
    expect(r.changed).toEqual([1])
  }, 60000)
})

// ── W2 pin (resolver worker, #4006 agentReferentFollowUp it.fails): "put the one that isn't NVDA on a log scale" ─────────
describe('W2 pin: "put the one that isn\'t NVDA on a log scale" — NVDA is set aside, never written', () => {
  const scale = (i) => (b) => [{ action: 'chart.setScale', target: nth(b.context.charts, i), args: { scale: 'log' } }]
  it.each([[['NVDA', 'AMD'], 0], [THREE, 0]])('on %j, the plan on NVDA (chart %i) → NVDA never written', async (syms, at) => {
    const r = await runOps(syms, "put the one that isn't NVDA on a log scale", scale(at))
    expect(r.changed.includes(at), r.out).toBe(false)
  }, 60000)
  it('on NVDA + AMD, the plan on AMD (the one left) → confirmed: asked, nothing written (C1 loosening not yet decided)', async () => {
    const r = await runOps(['NVDA', 'AMD'], "put the one that isn't NVDA on a log scale", scale(1))
    expect(r.changed, r.out).toEqual([])
    expect(asked(r), r.out).toBe(true)
  }, 60000)
})

// ── X3 pin (#3995 review 3ef1d9f7b0): W1's indefinite test skips THING objects (`o.type !== 'thing'`). A removal of an indefinite
//    thing ("a trendline", "one drawing") next to a DEFINITE chart ("close the AMD chart and delete a trendline") is no indefinite
//    chart removal: the plan closing AMD runs, never asked. (A removal whose every object is a thing never reaches W1: chartRail's
//    TYPE check answers first.) Control: "close one" still asks. ────────────────────────────────────────────────────────────────
describe('X3: an indefinite THING beside a definite chart removal is not W1 — the named chart closes, no question', () => {
  it.each([
    [['NVDA', 'AMD'], 'close the AMD chart and delete a trendline'],
    [['NVDA', 'AMD'], 'close the AMD chart and remove one drawing'],
    [THREE, 'close the AMD chart and delete a trendline'],
    [THREE, 'close the AMD chart and remove one drawing'],
  ])('on %j, "%s" — the plan closing AMD → AMD closed, not asked', async (syms, say) => {
    const r = await runOps(syms, say, () => [VERBS.close.op(1, 'w1')])
    expect(r.changed, r.out).toEqual([1])
    expect(/Which chart should I close\?/.test(r.out || r.text), r.out).toBe(false)
  }, 60000)
  it('control: on NVDA + AMD + TSLA, "close one" — the plan closing AMD → asked, nothing closed', async () => {
    const r = await runOps(THREE, 'close one', () => [VERBS.close.op(1, 'w1')])
    expect(r.changed, r.out).toEqual([])
    expect(/Which chart should I close\?/.test(r.out || r.text), r.out).toBe(true)
  }, 60000)
})

// ── MIXED (#3995 review, both AUDITs 12-05): a "that isn't" set-aside PLUS a plain exclusion in one request. NVDA is removed only
//    by the relative-clause set-aside (master read no such clause, and ASKED for this sentence, offering NVDA and AMD), so the one
//    chart left (AMD) is identified through a set-aside: confirmed — asked, AMD the only choice, nothing written (C1 not decided).
//    Neither excluded chart is ever written. PARITY (its own pin): the all-plain form names AMD by plain exclusions alone and acts,
//    as master does.
describe('mixed: a set-aside plus a plain exclusion — the chart left is confirmed (asked, AMD only); the excluded never written', () => {
  const MIXED = 'make the one that isn\'t NVDA hourly, but leave TSLA alone'
  it(`"${MIXED}" — the plan on AMD (the one left) → asked, AMD the only choice, nothing written`, async () => {
    const r = await run(THREE, MIXED, 'interval', 1)
    expect(r.changed, r.out).toEqual([])
    expect(asked(r), r.out).toBe(true)
    const choices = [...(screen.queryByTestId('agent-transcript')?.querySelectorAll('button') || [])].map(b => b.textContent.trim())
    expect(choices, r.out).toEqual(['Chart (AMD)'])
  }, 60000)
  it.each([[0], [2]])(`"${MIXED}" — the plan on excluded chart %i → never written`, async (at) => {
    const r = await run(THREE, MIXED, 'interval', at)
    expect(r.changed.includes(at), r.out).toBe(false)
  }, 60000)
})
describe('parity: the all-plain exclusion form names the one chart left and acts (as on master)', () => {
  it('"make the chart hourly, not NVDA, and leave TSLA alone" — the plan on AMD → AMD hourly, no question', async () => {
    const r = await run(THREE, 'make the chart hourly, not NVDA, and leave TSLA alone', 'interval', 1)
    expect(r.changed, r.out).toEqual([1])
    expect(asked(r), r.out).toBe(false)
  }, 60000)
})
