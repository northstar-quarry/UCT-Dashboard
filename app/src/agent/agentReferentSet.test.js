// REFERENT RESOLVER family 2 (C:/w/REFERENT-RESOLVER.md rev 2; C:/w/NEEDLESS-ASK-INVENTORY.md #2): the SET the immediately previous
// turn changed identifies a plan on exactly that set ("put those two on a log scale", "log scale as well", "switch them to line
// charts"). Every family-1 validity rule holds for the set, plus: a count that differs, a whole-board quantifier, the rest / others,
// a place, an exclusion, a superset or a subset → none. Unit level, real memory and readers, fixture board, invented symbols.
import { describe, it, expect, beforeAll } from 'vitest'
import { registerBuiltins } from './builtins'
import { createMemory } from './memory'
import { makeBoard } from './__fixtures__/board'
import { resolveReferent, liveReferent, liveSetReferent } from './referents'

beforeAll(() => { registerBuiltins() })

const four = () => makeBoard([
  { id: 'TL', type: 'chart', x: 0, y: 0, w: 12, h: 10, color: 'N' }, { id: 'TR', type: 'chart', x: 12, y: 0, w: 12, h: 10, color: 'N' },
  { id: 'BL', type: 'chart', x: 0, y: 10, w: 12, h: 10, color: 'N' }, { id: 'BR', type: 'chart', x: 12, y: 10, w: 12, h: 10, color: 'N' },
], { 'N:TL': 'SPY', 'N:TR': 'QQQ', 'N:BL': 'NVDA', 'N:BR': 'TSLA' })
const refs = (b) => b.host.charts.list().map(c => c.ref)
const symsOf = (b, rs) => Object.fromEntries(rs.map(r => [r, b.host.charts.read(r).symbol]))
const LOG = (t) => ({ action: 'chart.setScale', target: t, args: { scale: 'log' } })
const TF = (t, tf = 'W') => ({ action: 'chart.setTimeframe', target: t, args: { timeframe: tf } })

function setup({ charts = ['BL', 'BR'], outcomes = [['applied', 'model']], extraTurn = false } = {}) {
  const b = four()
  const m = createMemory()
  m.beginTurn()
  m.noteChange({ ops: charts.map(c => TF(c)), epoch: null, chartSymbol: null, undoId: 'u1', board: refs(b), symbols: symsOf(b, charts) })
  for (const [kind, path] of outcomes) m.noteOutcome({ kind, path })
  if (extraTurn) { m.beginTurn(); m.noteOutcome({ kind: 'answered', path: 'model' }) }
  m.beginTurn()
  return { b, m }
}
const resolve = ({ b, m }, text, ops, extra = {}) => resolveReferent({ host: b.host, text, ops, memory: m, epoch: null, selected: null, ...extra })
const BOTH = [LOG('BL'), LOG('BR')]

describe('family 2: the set just changed identifies a plan on exactly that set', () => {
  it.each(['put those two on a log scale', 'add RSI to those two', 'now make the two of them line charts and log scale', 'log scale as well',
    'switch them to line charts and hourly', 'make both of them hourly', 'those as candles again'])('"%s" → referent {BL, BR}', (t) => {
    const r = resolve(setup(), t, BOTH)
    expect(r.kind).toBe('referent')
    expect(r.from).toBe('set')
    expect([...r.charts].sort()).toEqual(['BL', 'BR'])
  })
  it('a set of three, "those three"', () => {
    const r = resolve(setup({ charts: ['TR', 'BL', 'BR'] }), 'put those three on a log scale', [LOG('TR'), LOG('BL'), LOG('BR')])
    expect(r.kind).toBe('referent')
  })
  it('ops of two kinds on the same set (two ops per chart) still EQUAL the set', () => {
    expect(resolve(setup(), 'switch them to line charts and hourly', [...BOTH, TF('BL', '60'), TF('BR', '60')]).kind).toBe('referent')
  })
})

describe('family 2 SAFETY: never broadened, never narrowed, never a different count', () => {
  it('a SUPERSET (a third chart) → none', () => {
    expect(resolve(setup(), 'put those two on a log scale', [...BOTH, LOG('TL')])).toEqual({ kind: 'none', why: 'plan-not-referent' })
  })
  it('a SUBSET (one of the two) → none', () => {
    expect(resolve(setup(), 'put those two on a log scale', [LOG('BL')]).kind).toBe('none')
  })
  it.each(['put those three on a log scale', 'the four of them on log'])('a count that differs from the set: "%s" → none', (t) => {
    expect(resolve(setup(), t, BOTH).kind).toBe('none')
  })
  it.each(['put all of them on log', 'every chart on log scale', 'the others on log too', 'the rest on log', 'my other charts on log'])('a whole-board quantifier, the rest, the others: "%s" → none', (t) => {
    expect(resolve(setup(), t, BOTH).kind).toBe('none')
  })
  it.each(['put the bottom two on log', 'those two on the left on log'])('a place: "%s" → never referent', (t) => {
    expect(resolve(setup(), t, BOTH).kind).not.toBe('referent')
  })
  it.each(['those two on log but not TSLA', 'log on those except NVDA'])('an exclusion or a name: "%s" → never referent', (t) => {
    expect(resolve(setup(), t, BOTH).kind).not.toBe('referent')
  })
  it.each(['put another chart on log', 'make a chart log scale'])('an indefinite chart: "%s" → none', (t) => {
    expect(resolve(setup(), t, BOTH).kind).toBe('none')
  })
  it('a live click → click', () => {
    expect(resolve(setup(), 'put those two on log', BOTH, { selected: 'TL' }).kind).toBe('click')
  })
})

describe('family 2 SAFETY: the family-1 validity rules hold for the set (R1, R2)', () => {
  it('an unrelated message in between → none', () => {
    expect(resolve(setup({ extraTurn: true }), 'put those two on log', BOTH).kind).toBe('none')
  })
  it.each([[[['proposed', 'model']]], [[['applied', 'approved']]], [[['applied', 'model'], ['failed', 'model']]], [[]]])('not landed %j → none', (outcomes) => {
    expect(resolve(setup({ outcomes }), 'put those two on log', BOTH).kind).toBe('none')
  })
  it('ONE chart of the set re-symboled by hand → none', () => {
    const s = setup()
    s.b.host.charts.commit('BR', { symbol: 'AMD' })
    expect(resolve(s, 'put those two on log', BOTH)).toEqual({ kind: 'none', why: 'board-changed' })
  })
  it('a chart of the set removed by hand, or another added → none', () => {
    const s = setup()
    s.b.state.widgets = s.b.state.widgets.filter(w => w.id !== 'BR')
    expect(resolve(s, 'put those two on log', BOTH).kind).toBe('none')
    const s2 = setup()
    s2.b.state.widgets = [...s2.b.state.widgets, { id: 'X', type: 'chart', x: 0, y: 20, w: 4, h: 4, color: 'A', opts: {} }]
    expect(resolve(s2, 'put those two on log', BOTH)).toEqual({ kind: 'none', why: 'board-changed' })
  })
  it('Undo of that change → none', () => {
    const s = setup()
    s.m.noteUndone('u1')
    expect(resolve(s, 'put those two on log', BOTH).kind).toBe('none')
  })
  it('a set change recorded without its symbols (an older caller) → none', () => {
    const b = four(); const m = createMemory(); m.beginTurn()
    m.noteChange({ ops: [TF('BL'), TF('BR')], undoId: 'u1', board: refs(b) }); m.noteOutcome({ kind: 'applied', path: 'model' }); m.beginTurn()
    expect(resolve({ b, m }, 'put those two on log', BOTH)).toEqual({ kind: 'none', why: 'board-unknown' })
  })
})

describe('liveReferent: what the prompt\'s `subject_charts` carries (only while valid)', () => {
  it('a set → its refs; a single chart → that ref', () => {
    const s = setup()
    expect([...liveReferent({ host: s.b.host, memory: s.m, epoch: null }).refs].sort()).toEqual(['BL', 'BR'])
    const s1 = setup({ charts: ['BL'] })
    expect([...liveReferent({ host: s1.b.host, memory: s1.m, epoch: null }).refs]).toEqual(['BL'])
  })
  it('invalid (an intervening turn, not landed, the board changed) → no refs', () => {
    expect(liveReferent({ host: setup({ extraTurn: true }).b.host, memory: setup({ extraTurn: true }).m, epoch: null }).refs).toBe(undefined)
    const s = setup({ outcomes: [['proposed', 'model']] })
    expect(liveReferent({ host: s.b.host, memory: s.m, epoch: null }).refs).toBe(undefined)
    const s2 = setup()
    s2.b.host.charts.commit('BL', { symbol: 'AMD' })
    expect(liveReferent({ host: s2.b.host, memory: s2.m, epoch: null }).refs).toBe(undefined)
  })
})

describe('family 2 pins (mutant pass): each set rule on its own', () => {
  const live = (s) => liveSetReferent({ host: s.b.host, memory: s.m, epoch: null })
  it('liveSetReferent alone: an intervening turn → no-previous-change; not landed → not-landed (never refs)', () => {
    expect(live(setup({ extraTurn: true }))).toEqual({ why: 'no-previous-change' })
    expect(live(setup({ outcomes: [['proposed', 'model']] }))).toEqual({ why: 'not-landed' })
  })
  it('liveSetReferent alone: a chart of the set removed → board-changed', () => {
    const s = setup()
    s.b.host.charts.list = ((list) => () => list().filter(c => c.ref !== 'BR'))(s.b.host.charts.list.bind(s.b.host.charts))
    expect(live(s)).toEqual({ why: 'board-changed' })
  })
  it('liveSetReferent alone: the symbol of one chart of the set not recorded → board-unknown', () => {
    const b = four(); const m = createMemory(); m.beginTurn()
    m.noteChange({ ops: [TF('BL'), TF('BR')], undoId: 'u1', board: refs(b), symbols: symsOf(b, ['BL']) })
    m.noteOutcome({ kind: 'applied', path: 'model' }); m.beginTurn()
    expect(live({ b, m })).toEqual({ why: 'board-unknown' })
  })
  it('a set built over two steps of ONE turn keeps both steps\' symbols → referent', () => {
    const b = four(); const m = createMemory(); m.beginTurn()
    m.noteChange({ ops: [TF('BL')], undoId: 'u1', board: refs(b), symbols: symsOf(b, ['BL']) })
    m.noteChange({ ops: [TF('BR')], undoId: 'u2', board: refs(b), symbols: symsOf(b, ['BR']) })
    m.noteOutcome({ kind: 'applied', path: 'model' }); m.noteOutcome({ kind: 'applied', path: 'model' }); m.beginTurn()
    expect(resolve({ b, m }, 'put those two on log', BOTH).kind).toBe('referent')
  })
  it('"both" against a set of THREE → none (count)', () => {
    expect(resolve(setup({ charts: ['TR', 'BL', 'BR'] }), 'make both of them hourly', [TF('TR', '60'), TF('BL', '60'), TF('BR', '60')]))
      .toEqual({ kind: 'none', why: 'count' })
  })
  it('a place the spatial reader resolves ("the second row") → none (spatial), even when the plan equals the set', () => {
    expect(resolve(setup(), 'the second row on log', BOTH)).toEqual({ kind: 'none', why: 'spatial' })
  })
  it('a plan of the same SIZE on different charts → none (plan-not-referent)', () => {
    expect(resolve(setup(), 'put those two on a log scale', [LOG('TL'), LOG('BR')])).toEqual({ kind: 'none', why: 'plan-not-referent' })
  })
  it('a plan whose charts cannot be read → none (plan-unreadable)', () => {
    expect(resolve(setup(), 'put those two on a log scale', BOTH, { opCharts: () => null })).toEqual({ kind: 'none', why: 'plan-unreadable' })
  })
  it('liveReferent: a single chart made invalid says why (never falls through to the set reader)', () => {
    const s = setup({ charts: ['BL'] })
    s.b.host.charts.list = ((list) => () => list().filter(c => c.ref !== 'TL'))(s.b.host.charts.list.bind(s.b.host.charts))
    expect(liveReferent({ host: s.b.host, memory: s.m, epoch: null })).toEqual({ why: 'board-changed' })
  })
})

describe('family 2 SAFETY: any exclusion or keep cue, placed or not, stops the set authorising the plan', () => {
  it.each(['log on those but leave the first one', 'log on those except the first', 'log on those, not the top one'])('"%s" + a plan on both → none', (t) => {
    expect(resolve(setup(), t, BOTH).kind).toBe('none')
  })
  // "…leave the first one" is none today only because "first one" reads as an indefinite chart; these three reached the set
  // referent with nothing to stop them (a plan on both → written), the readers knowing the cue but unable to place its chart
  it.each(['log on those but leave the first', 'log on those but leave the original', 'log on those but the first is fine'])(
    'a cue the readers cannot place: "%s" → none (exclusion-cue)', (t) => {
      expect(resolve(setup(), t, BOTH)).toEqual({ kind: 'none', why: 'exclusion-cue' })
    })
})

describe('(AUDIT #4010 F7) a bare "both" against a set of THREE', () => {
  it('"put both on a log scale" → none (count), never the three', () => {
    expect(resolve(setup({ charts: ['TL', 'TR', 'BL'] }), 'put both on a log scale', [LOG('TL'), LOG('TR'), LOG('BL')])).toEqual({ kind: 'none', why: 'count' })
  })
})
