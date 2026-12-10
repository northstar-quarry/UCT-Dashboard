// REFERENT RESOLVER (C:/w/REFERENT-RESOLVER.md rev 2), family 1 — the live referent, unit level: every validity rule and every
// mandatory safety boundary, on the real memory, the real readers and a fixture board. Invented symbols only.
import { describe, it, expect, beforeAll } from 'vitest'
import { registerBuiltins } from './builtins'
import { createMemory } from './memory'
import { makeBoard } from './__fixtures__/board'
import { resolveReferent, liveChartReferent, indefiniteChart, opCharts, planCharts } from './referents'

beforeAll(() => { registerBuiltins() })

const four = () => makeBoard([
  { id: 'TL', type: 'chart', x: 0, y: 0, w: 12, h: 10, color: 'N' }, { id: 'TR', type: 'chart', x: 12, y: 0, w: 12, h: 10, color: 'N' },
  { id: 'BL', type: 'chart', x: 0, y: 10, w: 12, h: 10, color: 'N' }, { id: 'BR', type: 'chart', x: 12, y: 10, w: 12, h: 10, color: 'N' },
], { 'N:TL': 'SPY', 'N:TR': 'QQQ', 'N:BL': 'NVDA', 'N:BR': 'TSLA' })
const refs = (b) => b.host.charts.list().map(c => c.ref)
const LOG = (t) => ({ action: 'chart.setScale', target: t, args: { scale: 'log' } })
const TF = (t, tf = 'W') => ({ action: 'chart.setTimeframe', target: t, args: { timeframe: tf } })

/** Turn 1 changes `charts` (landed per `outcomes`); turn 2 is the message being resolved. */
function setup({ charts = ['BL'], outcomes = [['applied', 'fast']], extraTurn = false } = {}) {
  const b = four()
  const m = createMemory()
  m.beginTurn()
  m.noteChange({ ops: charts.map(c => TF(c)), epoch: null, chartSymbol: charts.length === 1 ? b.host.charts.read(charts[0]).symbol : null, undoId: 'u1', board: refs(b) })
  for (const [kind, path] of outcomes) m.noteOutcome({ kind, path })
  if (extraTurn) { m.beginTurn(); m.noteOutcome({ kind: 'answered', path: 'model' }) }
  m.beginTurn()
  return { b, m }
}
const resolve = ({ b, m }, text, ops, extra = {}) => resolveReferent({ host: b.host, text, ops, memory: m, epoch: null, selected: null, ...extra })

describe('the live referent identifies a follow-up whose words pick no chart (family 1)', () => {
  it.each(['now log scale', 'also switch to a line chart please', 'line chart too', 'and weekly', 'hmm, go back to daily and add a log scale'])('"%s" → referent BL', (t) => {
    const r = resolve(setup(), t, [LOG('BL')])
    expect(r.kind).toBe('referent')
    expect([...r.charts]).toEqual(['BL'])
  })
  it('a change landed on the model path or a follow-up path counts too', () => {
    expect(resolve(setup({ outcomes: [['applied', 'model']] }), 'now log scale', [LOG('BL')]).kind).toBe('referent')
    expect(resolve(setup({ outcomes: [['applied', 'followup']] }), 'now log scale', [LOG('BL')]).kind).toBe('referent')
  })
})

describe('SAFETY: no referent → none (ask as today)', () => {
  it('no previous change at all', () => {
    const b = four(); const m = createMemory(); m.beginTurn()
    expect(resolve({ b, m }, 'now log scale', [LOG('BL')]).kind).toBe('none')
  })
  it('an unrelated message in between (not the IMMEDIATELY previous turn)', () => {
    expect(resolve(setup({ extraTurn: true }), 'now log scale', [LOG('BL')])).toEqual({ kind: 'none', why: 'no-previous-change' })
  })
})

describe('SAFETY (AUDIT R1): recorded only from a change that LANDED', () => {
  it.each([
    ['a proposed card', [['proposed', 'model']]],
    ['a card applied later', [['applied', 'approved']]],
    ['a dismissed card', [['dismissed', 'card']]],
    ['a failed / compensated step', [['failed', 'fast']]],
    ['a partial failure (applied, then a stop)', [['applied', 'model'], ['failed', 'model'], ['compound-stopped', 'model']]],
    ['a failure FIRST, then an applied row (the failure is never forgotten)', [['failed', 'model'], ['applied', 'model']]],
    ['follow-ups stopped', [['applied', 'model'], ['followups-stopped', 'model']]],
    ['a chart fault after the receipt', [['applied', 'fast'], ['failed', undefined]]],
    ['a question', [['clarify-unnamed-chart', 'model']]],
    ['no outcome row at all', []],
  ])('%s → none', (_, outcomes) => {
    expect(resolve(setup({ outcomes }), 'now log scale', [LOG('BL')])).toEqual({ kind: 'none', why: 'not-landed' })
  })
})

describe('SAFETY (AUDIT R2): the LIVE board, read at resolve time', () => {
  it('the referent chart re-symboled by hand between turns → none', () => {
    const s = setup()
    s.b.host.charts.commit('BL', { symbol: 'AMD' })
    expect(resolve(s, 'now log scale', [LOG('BL')])).toEqual({ kind: 'none', why: 'board-changed' })
  })
  it('the referent chart removed by hand → none (the referent itself says the board changed)', () => {
    const s = setup()
    s.b.state.widgets = s.b.state.widgets.filter(w => w.id !== 'BL')
    expect(resolve(s, 'now log scale', [LOG('BL')]).kind).toBe('none')
    expect(liveChartReferent({ host: s.b.host, memory: s.m, epoch: null })).toEqual({ why: 'board-changed' })
  })
  it('another chart removed, or one added, by hand → none', () => {
    const s = setup()
    s.b.state.widgets = s.b.state.widgets.filter(w => w.id !== 'TR')
    expect(resolve(s, 'now log scale', [LOG('BL')])).toEqual({ kind: 'none', why: 'board-changed' })
    const s2 = setup()
    s2.b.state.widgets = [...s2.b.state.widgets, { id: 'X', type: 'chart', x: 0, y: 20, w: 4, h: 4, color: 'A', opts: {} }]
    expect(resolve(s2, 'now log scale', [LOG('BL')])).toEqual({ kind: 'none', why: 'board-changed' })
  })
  it('Undo of that change → none', () => {
    const s = setup()
    s.m.noteUndone('u1')
    expect(resolve(s, 'now log scale', [LOG('BL')]).kind).toBe('none')
  })
  it('a change recorded without its board (an older caller) → none', () => {
    const b = four(); const m = createMemory(); m.beginTurn()
    m.noteChange({ ops: [TF('BL')], chartSymbol: 'NVDA', undoId: 'u1' }); m.noteOutcome({ kind: 'applied', path: 'fast' }); m.beginTurn()
    expect(resolve({ b, m }, 'now log scale', [LOG('BL')])).toEqual({ kind: 'none', why: 'board-unknown' })
  })
})

describe('SAFETY: ambiguity, broadening, competitors', () => {
  it('one turn of two STEPS on two different charts (the subject is the chart of the last step) → none', () => {
    const b = four(); const m = createMemory(); m.beginTurn()
    m.noteChange({ ops: [TF('BL')], chartSymbol: 'NVDA', undoId: 'u1', board: refs(b) })
    m.noteChange({ ops: [TF('BR')], chartSymbol: 'TSLA', undoId: 'u2', board: refs(b) })
    m.noteOutcome({ kind: 'applied', path: 'model' }); m.beginTurn()
    expect(resolve({ b, m }, 'now log scale', [LOG('BR')])).toEqual({ kind: 'none', why: 'several-charts' })
  })
  it('the previous turn changed TWO charts (two subjects) → none', () => {
    expect(resolve(setup({ charts: ['BL', 'BR'] }), 'now log scale', [LOG('BL')]).kind).toBe('none')
  })
  it('NEVER BROADEN: a one-chart referent and a plan on two charts → none', () => {
    expect(resolve(setup(), 'now log scale', [LOG('BL'), LOG('BR')])).toEqual({ kind: 'none', why: 'plan-not-referent' })
  })
  it('a plan on a different chart than the referent → none', () => {
    expect(resolve(setup(), 'now log scale', [LOG('TL')]).kind).toBe('none')
  })
  it('a live click → click (today\'s rule), never the referent', () => {
    expect(resolve(setup(), 'now log scale', [LOG('BL')], { selected: 'TR' }).kind).toBe('click')
  })
  it.each(['now TSLA on log scale', 'put the bottom right one on log', 'make the one that isn\'t NVDA weekly'])('words naming a chart (an excluded one included): "%s" → never referent', (t) => {
    expect(resolve(setup(), t, [LOG('BL')]).kind).not.toBe('referent')
  })
  it.each(['now all of them on log scale', 'the others on log scale too', 'every chart except this one', 'put the top two on log'])('a set, pointer or place: "%s" → never referent', (t) => {
    expect(resolve(setup(), t, [LOG('BL')]).kind).not.toBe('referent')
  })
})

describe('SAFETY (Charts review 1): an INDEFINITE chart object never turns a W1 question into an action', () => {
  it('"my other chart" (the other-chart reader of deixis) → never the referent', () => {
    expect(indefiniteChart('now my other chart on log')).toBe(true)
    expect(resolve(setup(), 'now my other chart on log', [LOG('BL')]).kind).not.toBe('referent')
  })
  it.each(['make a chart weekly', 'close one', 'add another one', 'put RSI on a different chart', 'now another chart on log'])('"%s" → none', (t) => {
    expect(indefiniteChart(t)).toBe(true)
    expect(resolve(setup(), t, [LOG('BL')]).kind).toBe('none')
  })
  it.each(['also switch to a line chart please', 'now log scale', 'make it a weekly chart'])('a chart TYPE / value is not an indefinite chart: "%s"', (t) => {
    expect(indefiniteChart(t)).toBe(false)
  })
})

describe('opCharts STUB (until W3): board ops are unreadable, so never identified', () => {
  it('a chart op reads its chart; an unknown or board op reads null', () => {
    const b = four()
    expect([...opCharts(b.host, LOG('BL'))]).toEqual(['BL'])
    expect(opCharts(b.host, { action: 'nope.nothing', target: 'BL', args: {} })).toBe(null)
    expect(planCharts(b.host, [LOG('BL'), { action: 'nope.nothing', target: 'BL' }])).toBe(null)
  })
  it('a query op beside the change reads no chart and does not block the referent', () => {
    const b = four()
    expect([...opCharts(b.host, { action: 'agent.capabilities', target: 'x', args: {} })]).toEqual([])
    expect(resolve(setup(), 'now log scale', [LOG('BL'), { action: 'agent.capabilities', target: 'x', args: {} }]).kind).toBe('referent')
  })
  it('an injected opCharts (the W3 signature) is honoured', () => {
    const s = setup()
    expect(resolve(s, 'now log scale', [LOG('BL')], { opCharts: () => null })).toEqual({ kind: 'none', why: 'plan-unreadable' })
    expect(resolve(s, 'now log scale', [LOG('BL')], { opCharts: () => new Set(['BL', 'BR']) }).kind).toBe('none')
  })
  it('liveChartReferent names the chart and nothing else', () => {
    const s = setup()
    expect(liveChartReferent({ host: s.b.host, memory: s.m, epoch: null })).toEqual({ ref: 'BL' })
  })
})
