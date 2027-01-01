// What a board does to a payload before a view draws it: a loss with its minus, thin rows out of the way, and one
// sentence where every figure would only say "too few".
import { describe, it, expect } from 'vitest'
import { boardFormats, boardNotes, boardSentence, setThinAside, WHY_NONE } from './boardPayload'
import { floatPosition, floatWidth, FLOAT_MAX_H } from '../components/notebook/widgets/builtViews/drillFloat'
import { fmtValue } from '../components/notebook/widgets/builtViews/builtModel'
import { fmtSignedDollar } from '../lib/calendar'

const P = (keys, over = {}) => ({
  sourceKey: 'closed_trades', scope: {}, coverage: [], ...over,
  def: { measures: keys.map(([key]) => ({ key })), ...over.def },
  measures: keys.map(([key, fmt, label = key, kind = 'average']) => ({ key, label, fmt, kind, unit: 'trades' })),
})
const row = (label, v, n, s = '') => ({ key: label, label, v1: v, n1: n, s1: s })

describe('how a figure is written', () => {
  it('an average loss, kept as a size, is written as the loss it is', () => {
    const p = P([['avg_loss', 'money_plain', 'Average loss']], { rows: [row('VCP', 844, 12), row('Flag', 0, 3)] })
    const out = boardFormats(p)
    expect(out.rows.map(r => fmtValue(r.v1, out.measures[0].fmt))).toEqual(['-$844.00', '$0.00'])
    expect(p.rows[0].v1).toBe(844)
  })
  it('CONTROL: a payload with nothing to rewrite comes back as it was', () => {
    const p = P([['net_pnl', 'money']], { rows: [row('VCP', 5, 12)] })
    expect(boardFormats(p)).toBe(p)
  })
  it('a streak is said in words, unless two periods stand side by side', () => {
    const streak = (v, over) => { const out = boardFormats(P([['current_streak', 'signed_count', 'Current streak']], { value: { v1: v, n1: 60, s1: '' }, ...over })); return fmtValue(out.value.v1, out.measures[0].fmt) }
    expect([3, 1, 0, -1, -4].map(v => streak(v))).toEqual(['3 wins', '1 win', 'None', '1 loss', '4 losses'])
    expect(streak(-4, { compare: { v1: 2, n1: 60, s1: '' } })).toBe('-4')
  })
  it('a widget named for the next 100 trades does not say "100 trades" again under its figure', () => {
    const p = P([['sim_loss_chance', 'pct', 'Chance of a losing 100 trades']], { value: { v1: 0.007, n1: 236, s1: '' } })
    expect(boardFormats(p, 'The next 100 trades').measures[0].label).toBe('Chance of a loss')
    expect(boardFormats(p, 'Odds').measures[0].label).toBe('Chance of a losing 100 trades')
    const bad = P([['sim_drawdown_bad', 'money', 'Drawdown in a bad stretch']], { value: { v1: -14328, n1: 236, s1: '' } })
    expect(boardFormats(bad, 'The next 100 trades').measures[0].label).toBe('In a bad stretch')
    expect(boardFormats(bad, 'Odds').measures[0].label).toBe('Drawdown in a bad stretch')
  })
  it('nor does "Drawdown to expect" say drawdown again, or "Streaks" streak', () => {
    const bad = P([['sim_drawdown_bad', 'money', 'Drawdown in a bad stretch']], { value: { v1: -14328, n1: 236, s1: '' } })
    expect(boardFormats(bad, 'Drawdown to expect').measures[0].label).toBe('In a bad stretch')
    const runs = P([['current_streak', 'signed_count', 'Current streak'], ['max_win_streak', 'count', 'Longest win streak'], ['max_loss_streak', 'count', 'Longest loss streak']], { value: { v1: -3, v2: 6, v3: 5, n1: 60, n2: 60, n3: 60 } })
    expect(boardFormats(runs, 'Streaks').measures.map(m => m.label)).toEqual(['Current', 'Longest win', 'Longest loss'])
    expect(boardFormats(runs, 'My week').measures.map(m => m.label)).toEqual(['Current streak', 'Longest win streak', 'Longest loss streak'])
    const ends = P([['expectancy_low', 'money', 'Expectancy, low end'], ['expectancy', 'money', 'Expectancy'], ['expectancy_high', 'money', 'Expectancy, high end']], { value: { v1: 1, v2: 2, v3: 3 } })
    expect(boardFormats(ends, 'Expectancy range by setup').measures.map(m => m.label)).toEqual(['Low end', 'Expectancy', 'High end'])
  })
})

describe('rows with too little behind them', () => {
  const rows = (...few) => [row('VCP', 1, 12), ...few.map(n => row(n, null, 2, 'hide'))]
  const split = { def: { split: { by: 'setup' } } }
  const setup = list => { const p = P([['expectancy', 'money']], { rows: list }); return { ...p, def: { ...p.def, ...split.def } } }
  it('two or more are one line under the rest', () => {
    const out = setThinAside(setup(rows('Flag', 'Wedge', 'Base', 'Shelf', 'Coil')))
    expect(out.payload.rows.map(r => r.label)).toEqual(['VCP'])
    expect(out.note).toBe('Too few trades yet: Flag, Wedge, Base and 2 more.')
  })
  it('one keeps its row, last', () => {
    const out = setThinAside(setup([row('Flag', null, 2, 'hide'), row('VCP', 1, 12)]))
    expect([out.payload.rows.map(r => r.label), out.note]).toEqual([['VCP', 'Flag'], null])
  })
  it('nothing but such rows is one sentence', () => {
    expect(setThinAside(setup([row('Flag', null, 2, 'hide'), row('Wedge', null, 1, 'hide')])).empty).toBe('No setup has enough trades yet.')
  })
  it('a weekday keeps its place: its order means something', () => {
    const p = setup(rows('Monday', 'Tuesday')); p.def.split.by = 'weekday'
    expect(setThinAside(p).payload).toBe(p)
    p.def.split.by = 'setup'
  })
  it('a figure no trade has says why, not "not enough yet"', () => {
    const p = P([['avg_mfe_r', 'r']], { value: { v1: null, n1: 0, s1: '' }, coverage: [{ have: 0, total: 63 }] })
    expect(setThinAside(p).empty).toBe(WHY_NONE.avg_mfe_r)
  })
  it('a simulated figure that came back empty for want of trades says "too few", not a blank', () => {
    const p = setup([row('VCP', 0.2, 31), row('Flag', null, 29)])
    p.measures[0].key = p.def.measures[0].key = 'sim_loss_chance'
    expect(setThinAside(p).payload.rows[1].s1).toBe('hide')
  })
})

describe('the engine\'s sentences, as a board says them', () => {
  it('no value yet, no notes yet, and a rolling line that has started', () => {
    expect(boardSentence('None of these days have a value for Check-in mood yet.')).toBe('These days have no check-in mood yet.')
    expect(boardSentence('No notes match.')).toBe('No notes here yet.')
    expect(boardSentence('Anything else.')).toBe('Anything else.')
    expect(boardNotes({ footnotes: ['Each point covers your last 20 trades up to that day. The line starts at trade 20.'] }).footnotes)
      .toEqual(['Each point covers your last 20 trades up to that day.'])
    const p = { footnotes: ['2 trades dated on a weekend or holiday are counted on the session before.', 'Something else.'] }
    expect(boardNotes(p, true).footnotes).toEqual(['Something else.'])     // not under a single figure
    expect(boardNotes(p)).toBe(p)                                          // where days are listed it stands
  })
})

describe('where the trades behind a figure open', () => {
  const mark = (left, top, h = 24) => ({ left, top, bottom: top + h })
  it('under the figure where there is room, over it at the foot of the window', () => {
    expect(floatPosition(mark(100, 100), 1440, 900)).toEqual({ left: 100, top: 128, width: 400, maxHeight: FLOAT_MAX_H })
    expect(floatPosition(mark(100, 800), 1440, 900)).toMatchObject({ above: true, bottom: 104 })
  })
  it('is whole inside the window at its right edge and in a narrow one', () => {
    expect(floatPosition(mark(1400, 100), 1440, 900).left).toBe(1440 - 8 - 400)
    const small = floatPosition(mark(300, 100), 360, 640)
    expect([small.left, small.width]).toEqual([8, 344])
  })
  it('is wider when a row says what an option trade was, so its setup is still read whole', () => {
    const [long, short, spread] = ['Long', 'Short', 'Call credit spread'].map((tag) => ({ name: 'NVDA', tag }))
    expect([floatWidth([]), floatWidth([long, short]), floatWidth([{ name: 'Dec 24' }])]).toEqual([400, 400, 400])
    expect(floatWidth([long, spread])).toBe(500)
    expect(floatPosition(mark(1400, 100), 1440, 900, floatWidth([spread]))).toMatchObject({ left: 1440 - 8 - 500, width: 500 })
  })
})

it('a day of the week strip is whole dollars; the default keeps the cents', () => {
  expect([fmtSignedDollar(5009.91, 0), fmtSignedDollar(-5009.91), fmtSignedDollar(0, 0)]).toEqual(['+$5,010', '-$5,009.91', '$0'])
})
