// bd10 — symbolClauseBinding's own guards (deixis.js), with the kinds and capabilities injected. Fixture tickers only.
// { ok } = the plan is read per clause and stands; { ask } = asked; null = not read here (master's gates decide).
import { describe, it, expect } from 'vitest'
import { symbolClauseBinding } from './deixis'

const KINDS = {
  chart: { name: 'chart', list: (h) => h.charts.list() },
  board: { name: 'board', list: () => [{ ref: 'b1' }] },
  ind: { name: 'ind', list: (h) => h.charts.list().map(c => ({ ref: `x:${c.ref}`, chartRef: c.ref })) },
}
const CAPS = {
  'chart.setTimeframe': { target: 'chart' }, 'chart.addTab': { target: 'board' }, 'chart.read': { target: 'chart', query: true },
  'ind.add': { target: 'ind' }, 'widget.addCharts': { target: 'board' },
}
const host = (syms) => ({ charts: { list: () => syms.map((symbol, i) => ({ ref: `w${i + 1}`, symbol, label: `Chart (${symbol})` })) } })
// the instant reader: "hourly" / "weekly" alone read as a timeframe change
const parse = (t) => ({ hourly: '60', weekly: 'W', daily: 'D' }[String(t).trim().toLowerCase()]
  ? { kind: 'ops', target: null, ops: [{ action: 'chart.setTimeframe', args: { timeframe: { hourly: '60', weekly: 'W', daily: 'D' }[String(t).trim().toLowerCase()] } }] } : null)
const bind = (syms, text, ops, { withParse = true } = {}) => symbolClauseBinding({ host: host(syms), ops, text, getTargetKind: (k) => KINDS[k] || null, getCapability: (a) => CAPS[a] || null, parse: withParse ? parse : null })
const H = ['NVDA', 'AMD']
const tab = (w, name = 'Big Picture', timeframe = 'W') => ({ action: 'chart.addTab', target: 'b1', args: { widget: w, timeframe, name } })
const tf = (w, t = '60') => ({ action: 'chart.setTimeframe', target: w, args: { timeframe: t } })
const BD10 = 'add a weekly tab called Big Picture to the NVDA chart and switch the AMD chart to hourly'

describe('reads per clause: { ok }', () => {
  it('bd10, both orders', () => {
    expect(bind(H, BD10, [tab('w1'), tf('w2')])).toEqual({ ok: true })
    expect(bind(H, 'switch the AMD chart to hourly and add a weekly tab called Big Picture to the NVDA chart', [tf('w2'), tab('w1')])).toEqual({ ok: true })
  })
  it('the ops in another order than the clauses', () => {
    expect(bind(H, BD10, [tf('w2'), tab('w1')])).toEqual({ ok: true })
  })
  it('a $-written ticker, and a lower-case one', () => {
    expect(bind(H, 'add a weekly tab called Big Picture to $NVDA and switch the amd chart to hourly', [tab('w1'), tf('w2')])).toEqual({ ok: true })
  })
  it('a chart-backed op of another kind (its snapshot carries the chart)', () => {
    const add = (w) => ({ action: 'ind.add', target: `x:${w}`, args: { defId: 'rsi', name: 'Momentum Gauge' } })
    expect(bind(H, 'add Momentum Gauge to the NVDA chart and switch the AMD chart to hourly', [add('w1'), tf('w2')])).toEqual({ ok: true })
  })
})

describe('asks: an op said by one clause lands on another chart', () => {
  it.each([
    ['the AMD change on NVDA', [tab('w1'), tf('w1')]],
    ['the NVDA change on AMD', [tab('w2'), tf('w2')]],
    ['both swapped', [tab('w2'), tf('w1')]],
  ])('%s', (_n, ops) => {
    const r = bind(H, BD10, ops)
    expect(r?.ask?.text).toBe('Which chart do you mean for that change?')
  })
  it('on a 4-chart board, a change on a chart no clause names (choices: the named charts of that kind)', () => {
    const r = bind(['SPY', 'NVDA', 'QQQ', 'AMD'], BD10, [tab('w2'), tf('w1')])
    expect(r.ask.action).toBe('chart.setTimeframe')
    expect(r.ask.choices.map(c => c.ref)).toEqual(['w2', 'w4'])
  })
})

describe('not read here (null): master decides', () => {
  it.each([
    ['a pronoun', 'add a weekly tab called Big Picture to the NVDA chart and switch it to hourly'],
    ['"the other one"', 'add a weekly tab called Big Picture to the NVDA chart and switch the other one to hourly'],
    ['a position word', 'add a weekly tab called Big Picture to the left NVDA chart and switch the AMD chart to hourly'],
    ['a set word', 'add a weekly tab called Big Picture to the NVDA chart and switch all the AMD charts to hourly'],
    ['an exclusion', 'add a weekly tab called Big Picture to the NVDA chart and switch the AMD chart to hourly, not SPY'],
    ['"this chart"', 'add a weekly tab called Big Picture to this NVDA chart and switch the AMD chart to hourly'],
    ['a corner word', 'add a weekly tab called Big Picture to the NVDA chart top-right and switch the AMD chart to hourly'],
    ['"both"', 'add a weekly tab called Big Picture to the NVDA chart and switch both AMD charts to hourly'],
    ['"every chart"', 'add a weekly tab called Big Picture to the NVDA chart and switch every chart with AMD to hourly'],
    ['"the rest"', 'add a weekly tab called Big Picture to the NVDA chart and switch AMD and the rest to hourly'],
    ['"other charts"', 'add a weekly tab called Big Picture to the NVDA chart and switch the other charts like AMD to hourly'],
    ['an ordinal chart word', 'add a weekly tab called Big Picture to the NVDA chart and switch the second chart, AMD, to hourly'],
    ['a clause without a ticker', 'add a weekly tab called Big Picture and switch the AMD chart to hourly'],
    ['two tickers in one clause', 'add a weekly tab called Big Picture to the NVDA chart with AMD and switch the AMD chart to hourly'],
    ['one sentence (one clause)', 'add a weekly tab called Big Picture to the NVDA chart'],
  ])('%s', (_n, text) => {
    expect(bind(H, text, [tab('w1'), tf('w2')])).toBeNull()
  })
  it('a ticker shown on two charts', () => {
    expect(bind(['NVDA', 'NVDA', 'AMD'], BD10, [tab('w1'), tf('w3')])).toBeNull()
  })
  it('two clauses naming the same chart', () => {
    expect(bind(H, 'add a weekly tab called Big Picture to the NVDA chart and switch the NVDA chart to hourly', [tab('w1'), tf('w1')])).toBeNull()
  })
  it('more or fewer ops than clauses', () => {
    expect(bind(H, BD10, [tab('w1')])).toBeNull()
    expect(bind(H, BD10, [tab('w1'), tf('w2'), tf('w2', 'D')])).toBeNull()
  })
  it('an op whose chart cannot be told (a board op without a chart widget, a query, an unknown action, a widget on no chart)', () => {
    expect(bind(H, BD10, [{ action: 'widget.addCharts', target: 'b1', args: { symbols: ['ZQA'] } }, tf('w2')])).toBeNull()
    expect(bind(H, BD10, [tab('w1'), { action: 'chart.read', target: 'w2', args: {} }])).toBeNull()
    expect(bind(H, BD10, [tab('w1'), { action: 'nope.nope', target: 'w2', args: {} }])).toBeNull()
    expect(bind(H, BD10, [tab('w9'), tf('w2')])).toBeNull()
  })
  it('an op no single clause says: no instant reader, or its words in both clauses, or in none', () => {
    expect(bind(H, BD10, [tab('w1'), tf('w2')], { withParse: false })).toBeNull()
    expect(bind(H, 'add a tab called Swing to the NVDA chart and a tab called Swing to the AMD chart', [tab('w1', 'Swing'), tab('w2', 'Swing')])).toBeNull()
    expect(bind(H, BD10, [tab('w1', 'Other Name'), tf('w2')])).toBeNull()
  })
  it('two ops said by the same clause', () => {
    expect(bind(H, 'add a tab called Big Picture to the NVDA chart and switch the AMD chart to hourly', [tab('w1'), tab('w2', 'Big Picture')])).toBeNull()
  })
  it('a widget id is matched to a tab-suffixed chart ref, never by prefix alone', () => {
    const h2 = { charts: { list: () => [{ ref: 'w1~t2', symbol: 'NVDA', label: 'Chart (NVDA)' }, { ref: 'w12', symbol: 'AMD', label: 'Chart (AMD)' }] } }
    const r = symbolClauseBinding({ host: h2, ops: [tab('w1'), tf('w12')], text: BD10, getTargetKind: (k) => KINDS[k] || null, getCapability: (a) => CAPS[a] || null, parse })
    expect(r).toEqual({ ok: true })
  })
})

// ONE guard at a time: each starts from a sentence and plan that bind ({ ok }) and adds exactly one thing that guard refuses.
// The trigger goes into the tab clause (said by the tab's NAME), so the rest of the reading is unchanged.
describe('each guard alone', () => {
  const AMD_HOURLY = 'switch the AMD chart to hourly'
  const tabClause = (extra) => `add a weekly tab called Big Picture to the NVDA chart${extra} and ${AMD_HOURLY}`
  const PLAN = [tab('w1'), tf('w2')]
  it('the base reads', () => {
    expect(bind(H, tabClause(''), PLAN)).toEqual({ ok: true })
    expect(bind(H, tabClause(' straight away'), PLAN)).toEqual({ ok: true })
  })
  it.each([
    ['an exclusion word (NEGATION)', ' without delay'],
    ['"the other" (OTHER_IN_CLAUSE)', ' like the other'],
    ['a set word (MANY_COUNT)', ' for both'],
    ['"other charts" (OTHER_CHARTS)', ' like my other charts'],
    ['"the rest" (REST_OF_BOARD)', ' before the rest'],
  ])('%s → not read here', (_n, extra) => {
    expect(bind(H, tabClause(extra), PLAN)).toBeNull()
  })
  it('another chart-naming word in the clause (an ordinal, read by chartsNamedBy) → not read here', () => {
    const placed = { charts: { list: () => [
      { ref: 'w1', symbol: 'NVDA', label: 'Chart (NVDA)', position: 'left', cell: { x: 0, y: 0, w: 12, h: 20 } },
      { ref: 'w2', symbol: 'AMD', label: 'Chart (AMD)', position: 'right', cell: { x: 12, y: 0, w: 12, h: 20 } }] } }
    const b = (extra) => symbolClauseBinding({ host: placed, ops: PLAN, text: tabClause(extra), getTargetKind: (k) => KINDS[k] || null, getCapability: (a) => CAPS[a] || null, parse })
    expect(b('')).toEqual({ ok: true })
    expect(b(' after the second chart')).toBeNull()
  })
  it('one clause and one op → not read here', () => {
    expect(bind(H, 'add a weekly tab called Big Picture to the NVDA chart', [tab('w1')])).toBeNull()
  })
  it('a ticker shown on two charts beside the clause ticker → not read here', () => {
    const syms = ['NVDA', 'NVDA', 'AMD', 'SPY']
    const text = 'add a weekly tab called Big Picture to the SPY chart with NVDA and switch the AMD chart to hourly'
    expect(bind(syms, text.replace(' with NVDA', ''), [tab('w4'), tf('w3')])).toEqual({ ok: true })
    expect(bind(syms, text, [tab('w4'), tf('w3')])).toBeNull()
  })
  it('a query op is never the change of a clause', () => {
    expect(bind(H, BD10, [tab('w1'), { action: 'chart.read', target: 'w2', args: { what: 'hourly' } }])).toBeNull()
  })
  it('a widget that two chart refs share (two tabs of one widget) is not one chart', () => {
    const h2 = { charts: { list: () => [{ ref: 'w1~t1', symbol: 'NVDA', label: 'Chart (NVDA)' }, { ref: 'w1~t2', symbol: 'ZQA', label: 'Chart (ZQA)' }, { ref: 'w2', symbol: 'AMD', label: 'Chart (AMD)' }] } }
    const r = symbolClauseBinding({ host: h2, ops: [tab('w1'), tf('w2')], text: BD10, getTargetKind: (k) => KINDS[k] || null, getCapability: (a) => CAPS[a] || null, parse })
    expect(r).toBeNull()
  })
  it('an instant read says the op only when it IS the op (same arguments, not just the same action)', () => {
    expect(bind(H, BD10, [tab('w1'), tf('w2', 'D')])).toBeNull()
  })
  it('the arguments that name a target (widget …) are never words of a clause', () => {
    const h3 = { charts: { list: () => [{ ref: 'nvda', symbol: 'NVDA', label: 'Chart (NVDA)' }, { ref: 'amd', symbol: 'AMD', label: 'Chart (AMD)' }] } }
    // the Big Picture tab planned on the AMD chart: its name says clause 1 (NVDA) → asked; never "said" by clause 2 through "amd"
    const r = symbolClauseBinding({ host: h3, ops: [tab('amd'), tf('amd')], text: BD10, getTargetKind: (k) => KINDS[k] || null, getCapability: (a) => CAPS[a] || null, parse })
    expect(r?.ask?.text).toBe('Which chart do you mean for that change?')
  })
})
