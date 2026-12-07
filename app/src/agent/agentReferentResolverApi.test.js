// S1 SHARED RESOLVER API (referentResolver.js; C:/w/S1-RESOLVER-API-1207.md): resolve / stateFromMemory / identifies, unit level, on
// the real memory, the real readers (referents.js) and a fixture board. The API adds no rule of its own: each status is referents.js'
// outcome, and `identifies` is the rails' one question ("never broaden" = an EXACT set for a referent). Invented symbols only.
import { describe, it, expect, beforeAll } from 'vitest'
import { registerBuiltins } from './builtins'
import { createMemory } from './memory'
import { makeBoard } from './__fixtures__/board'
import { resolve, stateFromMemory, identifies, onReferent, chartsWrittenBy } from './referentResolver'

beforeAll(() => { registerBuiltins() })

const four = () => makeBoard([
  { id: 'TL', type: 'chart', x: 0, y: 0, w: 12, h: 10, color: 'N' }, { id: 'TR', type: 'chart', x: 12, y: 0, w: 12, h: 10, color: 'N' },
  { id: 'BL', type: 'chart', x: 0, y: 10, w: 12, h: 10, color: 'N' }, { id: 'BR', type: 'chart', x: 12, y: 10, w: 12, h: 10, color: 'N' },
], { 'N:TL': 'SPY', 'N:TR': 'QQQ', 'N:BL': 'NVDA', 'N:BR': 'TSLA' })
const refs = (b) => b.host.charts.list().map(c => c.ref)
const LOG = (t) => ({ action: 'chart.setScale', target: t, args: { scale: 'log' } })
const TF = (t, tf = 'W') => ({ action: 'chart.setTimeframe', target: t, args: { timeframe: tf } })

/** Turn 1 changes `charts` (landed per `outcomes`); `between` adds an unrelated turn; then the turn being resolved opens. */
function setup({ charts = ['BL'], outcomes = [['applied', 'fast']], between = false, epoch = null } = {}) {
  const b = four()
  const m = createMemory()
  m.beginTurn()
  const symbols = Object.fromEntries(charts.map(c => [c, b.host.charts.read(c).symbol]))
  m.noteChange({ ops: charts.map(c => TF(c)), epoch, chartSymbol: charts.length === 1 ? symbols[charts[0]] : null, undoId: 'u1', board: refs(b), symbols })
  for (const [kind, path] of outcomes) m.noteOutcome({ kind, path })
  if (between) { m.beginTurn(); m.noteOutcome({ kind: 'answered', path: 'model' }) }
  m.beginTurn()
  return { b, m }
}
const R = ({ b, m }, words, plan, sel = null) => {
  b.host.charts.selected = () => sel
  return resolve({ slot: { kind: 'chart', role: 'target' }, words, plan, state: stateFromMemory({ memory: m, host: b.host, epoch: null }), host: b.host })
}

describe('stateFromMemory: S1\'s adapter (the shape P1 fills from the ConversationState)', () => {
  it('carries the previous turn (charts, landed, board), the live referent and a click with turn null', () => {
    const { b, m } = setup()
    b.host.charts.selected = () => 'TR'
    const s = stateFromMemory({ memory: m, host: b.host, epoch: null })
    expect(s.last).toMatchObject({ charts: ['BL'], landed: true })
    expect(s.last.board.sort()).toEqual(refs(b).sort())
    expect(s.live).toEqual(['BL'])
    expect(s.selection).toEqual({ ref: 'TR', turn: null })
  })
  it('an unrelated turn since: no live referent', () => {
    const { b, m } = setup({ between: true })
    expect(stateFromMemory({ memory: m, host: b.host, epoch: null }).live).toBeNull()
  })
})

describe('resolve: precedence words → click → previous turn → none', () => {
  it('referent: the one chart the previous turn changed, words saying nothing else', () => {
    expect(R(setup(), 'now log scale', [LOG('BL')])).toMatchObject({ status: 'referent', ids: ['BL'], why: 'previous-turn', alternatives: [] })
  })
  it.each(['make it log scale', 'switch that to log'])('"%s" is judged by the same rule (no `\\bit\\b` gate)', (w) => {
    expect(R(setup(), w, [LOG('BL')]).why).toBe('previous-turn')
  })
  it('referent set: the exact set the previous turn changed', () => {
    const r = R(setup({ charts: ['BL', 'BR'] }), 'log scale as well', [LOG('BL'), LOG('BR')])
    expect(r.status).toBe('referent')
    expect([...r.ids].sort()).toEqual(['BL', 'BR'])
    expect(r.why).toBe('previous-turn-set')
  })
  it('named: the words name a chart → the named charts, never the referent', () => {
    expect(R(setup(), 'now TSLA on a log scale', [LOG('BR')])).toMatchObject({ status: 'named', ids: ['BR'] })
  })
  it('click: a live click outranks the referent (click-first kept in S1)', () => {
    expect(R(setup(), 'now log scale', [LOG('BL')], 'TR')).toMatchObject({ status: 'click', ids: ['TR'] })
  })
  it.each([
    ['an unrelated turn since', { between: true }, 'now log scale', [LOG('BL')]],
    ['the previous turn did not land (a card)', { outcomes: [['proposed', 'model']] }, 'now log scale', [LOG('BL')]],
    ['the previous turn did not land (a failed step)', { outcomes: [['applied', 'model'], ['failed', 'model']] }, 'now log scale', [LOG('BL')]],
    ['a set word', {}, 'log scale on all of them', [LOG('BL')]],
    ['an indefinite chart', {}, 'put a chart on a log scale', [LOG('BL')]],
    ['a count that differs from the set', { charts: ['BL', 'BR'] }, 'put those three on a log scale', [LOG('BL'), LOG('BR')]],
    ['a superset plan (never broaden)', {}, 'now log scale', [LOG('BL'), LOG('BR')]],
    ['a different chart', {}, 'now log scale', [LOG('TL')]],
    ['a subset of the set', { charts: ['BL', 'BR'] }, 'log scale as well', [LOG('BL')]],
  ])('none: %s', (_, opt, w, plan) => {
    expect(R(setup(opt), w, plan).status).not.toBe('referent')
  })
  it('none: the board changed by hand (a chart removed)', () => {
    const s = setup()
    s.b.state.widgets = s.b.state.widgets.filter(w => w.id !== 'TR')
    expect(R(s, 'now log scale', [LOG('BL')]).status).toBe('none')
  })
  it('none: the referent chart re-symboled by hand', () => {
    const s = setup()
    s.b.host.charts.commit('BL', { symbol: 'AMD' })
    expect(R(s, 'now log scale', [LOG('BL')]).status).toBe('none')
  })
  it('none: a moved epoch (another layout opened)', () => {
    const s = setup({ epoch: 'layout-1' })
    expect(resolve({ words: 'now log scale', plan: [LOG('BL')], state: stateFromMemory({ memory: s.m, host: s.b.host, epoch: 'layout-1' }), host: s.b.host }).status).toBe('referent')
    const st = stateFromMemory({ memory: s.m, host: s.b.host, epoch: 'layout-2' })
    s.b.host.charts.selected = () => null
    expect(resolve({ words: 'now log scale', plan: [LOG('BL')], state: st, host: s.b.host }).status).toBe('none')
  })
  it('S1 is chart-only: another slot kind → none; no state → none', () => {
    const s = setup()
    expect(resolve({ slot: { kind: 'watchlist' }, words: 'now log scale', plan: [LOG('BL')], state: stateFromMemory({ memory: s.m, host: s.b.host }), host: s.b.host }).why).toBe('kind')
    expect(resolve({ words: 'now log scale', plan: [LOG('BL')], state: null, host: s.b.host }).why).toBe('no-state')
  })
})

describe('identifies: the rails\' one question (never broaden = an exact set)', () => {
  const ref = { status: 'referent', ids: ['BL', 'BR'] }
  it.each([
    [ref, ['BL', 'BR'], true], [ref, ['BL'], false], [ref, ['BL', 'BR', 'TL'], false], [ref, [], false], [ref, null, false],
    [{ status: 'named', ids: ['BL', 'BR'] }, ['BL'], true], [{ status: 'named', ids: ['BL'] }, ['BL', 'BR'], false],
    [{ status: 'click', ids: ['TR'] }, ['TR'], true], [{ status: 'none', ids: [] }, ['BL'], false],
  ])('%j × %j → %s', (r, charts, want) => { expect(identifies(r, charts)).toBe(want) })
  it('onReferent: true only for the live referent on an exact plan (named / click stay the rails\' own)', () => {
    const s = setup()
    s.b.host.charts.selected = () => null
    const st = stateFromMemory({ memory: s.m, host: s.b.host })
    expect(onReferent({ host: s.b.host, words: 'now log scale', ops: [LOG('BL')], state: st })).toBe(true)
    expect(onReferent({ host: s.b.host, words: 'now TSLA on a log scale', ops: [LOG('BR')], state: st })).toBe(false)
    expect(onReferent({ host: s.b.host, words: 'now log scale', ops: [LOG('BL'), LOG('BR')], state: st })).toBe(false)
    expect([...chartsWrittenBy(s.b.host, [LOG('BL'), TF('BR')])].sort()).toEqual(['BL', 'BR'])
  })
})
