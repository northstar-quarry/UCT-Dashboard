// The widgets that draw a list, without the drawing: what each one asks, what a press leaves on the list, what the
// Create box sets one to, and where things go in the pictures.
import { describe, expect, test } from 'vitest'
import { GROUP_FIELDS } from '../../focus/itsGroup'
import { COMPARE, DAYS, GROUPS, HEAT, NUMBERS, PLOT, RESULTS, SPREAD, WHY } from '../widgetTypes'
import { dayNames, stretchesOf } from '../analysis/days'
import { askDays, askGroups, askPoints, barPart, barsLit, boxPart, fieldsWanted, groupPart, listAsked, namesPart, optionsFrom, rulesOf, sayMeasure, sayWidget, shownBy, yesPart } from '../analysis/asks'
import { isSigned, midLabel, readFields, sayTick, sayValue, wordOf } from '../analysis/fields'
import { axisOf, placeEnd, placeNames, squarify, ticksOf, wideOf, wordsWide } from '../analysis/geometry'

const F = (key, type, over = {}) => ({ key, column: key, label: key, type, category: 'tech', presets: [], ...over })
const CANDLES = F('candle_type', 'enum', { column: 'candle_matches', label: 'Candle', presets: [{ label: 'Hammer', op: 'contains', value: ',hammer,' }, { label: 'Doji', op: 'contains', value: ',doji,' }] })
const SECTOR = F('sector', 'enum', { label: 'Sector', presets: [{ label: 'Technology', op: 'eq', value: 'Technology' }] })
const META = { categories: [{ key: 'tech', label: 'Technical' }, { key: 'none', label: 'Nothing in it' }], filters: [
  F('rs_rank', 'range', { label: 'RS Rank' }), F('price', 'range', { unit: '$', label: 'Price' }), F('market_cap', 'range', { unit: '$', label: 'Market Cap' }), F('chg_pct_1d', 'range', { unit: '%' }),
  F('above_50sma', 'bool'), SECTOR, CANDLES, F('old_one', 'range', { picker_hidden: true }), F('group_name', 'enum', { picker_hidden: true, to_group_by: true }), F('last_date', 'range'), F('odd', 'text')] }
const fields = readFields(META)

/** Does a stock pass these filters, as the server reads them. */
const passes = (filters, row) => filters.every(f => {
  const v = row[f.key]
  return { gte: () => v >= f.min, lte: () => v <= f.max, lt: () => v < f.max, gt: () => v > f.min, between: () => v >= f.min && v <= f.max, eq: () => v === f.value, in: () => f.values.includes(v) }[f.op]()
})

describe('what is asked', () => {
  test('about the list as the other widgets leave it, never this widget\'s own part', () => {
    const spec = { filters: [{ key: 'price' }], logic: null, sort: { key: 'rs_rank' }, rank: null, columns: ['price'], page: 3 }
    const parts = [{ by: 'w-g', filters: [{ key: 'sector' }] }, { by: 'w-s', filters: [{ key: 'rs_rank' }, { key: 'rs_rank' }] }]
    expect(listAsked(spec, parts, 'w-g')).toEqual({ filters: [{ key: 'price' }], sort: { key: 'rs_rank' }, only: [{ key: 'rs_rank' }, { key: 'rs_rank' }] })
    expect(listAsked(spec, [], 'w-g')).not.toHaveProperty('only')
    expect(listAsked(null, parts, 'w-g')).toBeNull()
  })
  test('saved options that cannot be read are the widget as it first is', () => {
    expect(shownBy(GROUPS, { by: 7, stat: 'mode' })).toEqual({ by: 'sector', stat: 'count', field: null })
    expect(shownBy(GROUPS, { stat: 'avg' })).toMatchObject({ stat: 'count' }) // an average of nothing
    expect(shownBy(NUMBERS, { figures: [] }).figures).toHaveLength(6)
    expect(shownBy(NUMBERS, { figures: Array(9).fill({ stat: 'count' }) }).figures).toHaveLength(6)
    expect(shownBy(HEAT, { by: 'none', size: 'none' })).toMatchObject({ by: null, size: null, tint: 'chg_pct_1d' })
    expect(shownBy(COMPARE, { with: 'x' })).toEqual({ with: null })
    expect(shownBy(DAYS, { look: 40, show: 'bars' })).toEqual({ look: 63, show: null })
    expect(shownBy(DAYS, { look: 252, show: 'moves' })).toEqual({ look: 252, show: 'moves' })
  })
  test('the past days of a screen: its rules and its cut, never its order or what is on show of it', () => {
    const spec = { filters: [{ key: 'price' }], logic: 'x', rank: { top_n: 50 }, sort: { key: 'price' }, columns: ['price'], only: [{ key: 'sector' }] }
    expect(askDays(spec, 21)).toEqual({ kind: 'days', spec: { filters: [{ key: 'price' }], logic: 'x', rank: { top_n: 50 } }, days: 21 })
    expect(Object.keys(askDays({ filters: [], logic: null, rank: null }, 21).spec)).toEqual(['filters'])
  })
  test('groups by a statistic come largest first; a picture that cannot hold all asks for the largest', () => {
    expect(askGroups({}, { by: 'sector', stat: 'avg', field: 'price' })).toMatchObject({ stat: 'avg', field: 'price', order: 'value' })
    expect(askGroups({}, { by: 'sector', stat: 'count' })).not.toHaveProperty('order')
    expect(askGroups({}, { by: 'sector', stat: 'of_all' })).toMatchObject({ of_all: true })
    expect(askPoints({}, ['price'], 9, 'market_cap')).toMatchObject({ largest: 'market_cap' })
    expect(askPoints({}, ['price'], 9)).not.toHaveProperty('largest')
  })
  test('the list on a colour is asked for what its spreads mark, tabs included', () => {
    expect(fieldsWanted([{ color: 'A', type: SPREAD, opts: { field: 'price' }, wtabs: [{ type: SPREAD, color: 'B' }, null, { type: SPREAD }] }, { color: 'A', type: GROUPS }]))
      .toEqual({ A: 'price,rs_rank', B: 'rs_rank' })
  })
  test('and for what the card of its stock says about its group', () => {
    const asked = fieldsWanted([{ color: 'A', type: WHY }, { color: 'A', type: SPREAD, opts: { field: 'price' } }, { color: 'B', type: RESULTS, wtabs: [{ type: WHY, color: 'B' }] }])
    expect(asked.A.split(',')).toEqual([...GROUP_FIELDS, 'price'].sort())
    expect(asked.B.split(',')).toEqual([...GROUP_FIELDS].sort())
  })
})

describe('what a press leaves on the list', () => {
  const list = [0, 4.9, 5, 9.99, 10, 14, 15, 20].map(price => ({ price }))
  const spread = { bins: [[0, 5, 2], [5, 10, 2], [10, 15, 2], [15, 20, 2]], open: [false, false], whole: false, times: false }
  test('is exactly the stocks its bar counted, both ends included', () => {
    spread.bins.forEach(([, , n], i) => expect(list.filter(r => passes(barPart(fields.of('price'), spread, i, i).filters, r))).toHaveLength(n))
    expect(list.filter(r => passes(barPart(fields.of('price'), spread, 1, 2).filters, r))).toHaveLength(4)
  })
  test('an open bar takes everything beyond it, and all of them together are no part', () => {
    const open = { ...spread, open: [true, true] }
    expect(barPart(fields.of('price'), open, 0, 0)).toMatchObject({ text: 'Price under $5', filters: [{ op: 'lt', max: 5 }], mark: [-Infinity, 5], keep: { spec: { op: 'lt', max: 5 } } })
    expect(barPart(fields.of('price'), open, 3, 3)).toMatchObject({ text: 'Price $15 and up', filters: [{ op: 'gte', min: 15 }], keep: { spec: { op: 'gte', min: 15 } } })
    expect(barPart(fields.of('price'), open, 0, 3)).toBeNull()
  })
  test('whole numbers are said by the last one inside', () => {
    const ranks = { bins: [[80, 85, 1], [85, 90, 1], [90, 91, 1]], open: [false, false], whole: true, times: false }
    expect(barPart(fields.of('rs_rank'), ranks, 0, 0)).toMatchObject({ text: 'RS rank 80 to 84', filters: [{ min: 80 }, { op: 'lt', max: 85 }], keep: { spec: { op: 'between', min: 80, max: 84 } } })
    expect(barPart(fields.of('rs_rank'), ranks, 2, 2).text).toBe('RS rank 90')
  })
  test('the pressed bars are found again after the bars moved', () => {
    expect(barsLit([[0, 5], [5, 10]], null)).toBeNull()
    expect(barsLit([[0, 2], [2, 4], [4, 6]], [0, 5])).toEqual([true, true, false])
  })
  test('groups: the words of the field, and one rule for several', () => {
    expect(groupPart(SECTOR, ['Technology'])).toMatchObject({ text: 'Technology', filters: [{ key: 'sector', op: 'in', values: ['Technology'] }], keep: { spec: { op: 'eq', value: 'Technology' } } })
    expect(groupPart(SECTOR, ['Technology', 'Energy', 'Utilities'])).toMatchObject({ text: 'Technology and 2 more', keep: { spec: { op: 'in' } } })
    expect(groupPart(CANDLES, ['hammer'])).toMatchObject({ text: 'Hammer', keep: { spec: { op: 'contains', value: ',hammer,' }, several: true } })
    expect(groupPart(SECTOR, [])).toBeNull()
  })
  test('two yes-or-no fields are two parts: the second does not end the first', () => {
    expect(yesPart(fields.of('above_50sma')).mark).not.toEqual(yesPart({ key: 'optionable', label: 'Optionable' }).mark)
  })
  test('a box takes the stocks on its edges, and says a single value once', () => {
    const p = boxPart(fields.of('price'), fields.of('rs_rank'), [5, 14], [98, 98], { x: 5, y: 1 })
    expect(p.text).toBe('Price $5 to $14, RS rank 98')
    expect(list.map(r => ({ ...r, rs_rank: 98 })).filter(r => passes(p.filters, r))).toHaveLength(4)
    expect(p.keep).toBeNull()
  })
})

describe('Keep as a filter', () => {
  const part = (key, spec, over) => ({ keep: { key, spec, ...over } })
  const kept = (was, now, over) => rulesOf([part('price', now, over)], { filters: was ? { price: was } : {} })?.[0].spec ?? null
  test('joins the rule the screen has on that field, so the same stocks stay', () => {
    const rows = [1, 5, 8, 10, 12, 20, 30].map(price => ({ price }))
    for (const [was, now] of [[null, { op: 'gte', min: 10 }], [{ op: 'gte', min: 5 }, { op: 'gte', min: 10 }], [{ op: 'between', min: 5, max: 20 }, { op: 'gte', min: 10 }], [{ op: 'lte', max: 20 }, { op: 'gte', min: 10 }],
      [{ op: 'gte', min: 5 }, { op: 'lte', max: 10 }], [{ op: 'gt', min: 1 }, { op: 'gte', min: 10 }], [{ op: 'lt', max: 30 }, { op: 'lte', max: 10 }], [{ op: 'gte', min: 5 }, { op: 'between', min: 8, max: 12 }],
      // the bar at the edge of a list reaches past the screen's own rule; keeping it must not let more stocks in
      [{ op: 'gte', min: 10 }, { op: 'between', min: 8, max: 20 }], [{ op: 'between', min: 8, max: 12 }, { op: 'between', min: 5, max: 20 }], [{ op: 'lte', max: 12 }, { op: 'between', min: 10, max: 20 }],
      [{ op: 'gte', min: 10 }, { op: 'gte', min: 5 }], [{ op: 'gt', min: 10 }, { op: 'gte', min: 10 }], [{ op: 'lt', max: 12 }, { op: 'lte', max: 12 }], [{ op: 'gt', min: 5 }, { op: 'between', min: 8, max: 12 }]]) {
      const both = rows.filter(r => (!was || passes([{ key: 'price', ...was }], r)) && passes([{ key: 'price', ...now }], r))
      expect(rows.filter(r => passes([{ key: 'price', ...kept(was, now) }], r)), JSON.stringify([was, now])).toEqual(both)
    }
  })
  test('is not offered where one rule cannot say it', () => {
    expect(kept({ op: 'lt', max: 30 }, { op: 'gte', min: 10 })).toBeNull() // between would let 30 in
    expect(kept({ op: 'gt', min: 5 }, { op: 'lte', max: 10 })).toBeNull()
    expect(kept({ op: 'gte', min: 5 }, { op: 'lt', max: 10 })).toBeNull()
    expect(kept({ op: 'gt', min: 10 }, { op: 'between', min: 8, max: 20 })).toBeNull() // 10 itself is not on the list
    expect(kept({ op: 'gte', min: 20 }, { op: 'lte', max: 10 })).toBeNull()
    expect(kept({ op: 'gte_col', other: 'ema_21' }, { op: 'between', min: 1, max: 2 })).toBeNull()
    expect(kept({ op: 'contains', value: ',doji,' }, { op: 'contains', value: ',hammer,' }, { several: true })).toBeNull() // both candles, not the second alone
    expect(rulesOf([part('price', { op: 'gte', min: 1 })], { filters: {}, rank: { top_n: 20 } })).toBeNull() // the best 20 would be picked again
    expect(rulesOf([part('price', { op: 'gte', min: 1 }), part('price', { op: 'lte', max: 9 })], { filters: {} })).toBeNull()
    expect(rulesOf([namesPart('In both', ['NVDA'])], { filters: {} })).toBeNull()
    expect(rulesOf([], { filters: {} })).toBeNull()
  })
  test('a group stands for itself beside the groups the screen had', () => {
    expect(rulesOf([groupPart(SECTOR, ['Technology']), yesPart(fields.of('above_50sma'))], { filters: { sector: { op: 'in', values: ['Technology', 'Energy'] } } }))
      .toEqual([{ key: 'sector', spec: { op: 'eq', value: 'Technology' } }, { key: 'above_50sma', spec: { op: 'eq', value: 1 } }])
  })
})

describe('what the Create box sets a widget to', () => {
  const GAPS = { id: 'g', name: 'Gap Movers', kind: 'starter', spec: { filters: [] } }, FIFTY = { id: 'f', name: 'UCT 50', kind: 'starter', spec: { filters: [] } }
  const set = (type, plan, about = null) => { const o = optionsFrom(type, plan, about, fields); return [o, sayWidget(type, o, fields)] }
  test.each([
    [NUMBERS, { measures: [{ stat: 'avg', field: 'rs_rank' }, { stat: 'median', field: 'market_cap' }, { stat: 'share', field: 'above_50sma' }] },
      { figures: [{ stat: 'avg', field: 'rs_rank' }, { stat: 'median', field: 'market_cap' }, { stat: 'share', field: 'above_50sma' }] }, 'Average RS rank; Median market cap; Above 50-day avg, in percent'],
    [NUMBERS, { fields: ['price'] }, { figures: [{ stat: 'avg', field: 'price' }] }, 'Average price'],
    [GROUPS, { fields: ['sector'], measures: [{ stat: 'median', field: 'rs_rank' }] }, { by: 'sector', stat: 'median', field: 'rs_rank' }, 'Median RS rank by sector'],
    [GROUPS, { fields: ['sector', 'price'] }, { by: 'sector', stat: 'avg', field: 'price' }, 'Average price by sector'],
    [GROUPS, { fields: ['sector'], measures: [{ stat: 'count', field: null }] }, { by: 'sector', stat: 'count', field: null }, 'Stocks by sector'],
    [SPREAD, { fields: ['sector'], measures: [{ stat: 'avg', field: 'price' }] }, { field: 'price' }, 'Price'],
    [PLOT, { fields: ['market_cap', 'rs_rank', 'price'] }, { x: 'market_cap', y: 'rs_rank', size: 'price' }, 'Market cap across, RS rank up, sized by price'],
    [HEAT, { fields: ['sector', 'rs_rank', 'market_cap'] }, { by: 'sector', size: 'rs_rank', tint: 'market_cap' }, 'By sector, sized by RS rank, colored by market cap'], // in the order the box is told to name them
    [HEAT, { fields: ['sector', 'chg_pct_1d'] }, { by: 'sector', tint: 'chg_pct_1d' }, 'By sector, sized by market cap, colored by change today'],
    [HEAT, { fields: ['sector', 'market_cap'] }, { by: 'sector', size: 'market_cap' }, 'By sector, sized by market cap, colored by change today'],
  ])('%s %o', (type, plan, want, said) => { expect(set(type, plan)).toEqual([want, said]) })
  test('a screen of its own, and the ones to compare', () => {
    expect(optionsFrom(GROUPS, { fields: ['sector'] }, GAPS, fields)).toEqual({ by: 'sector', of: GAPS })
    expect(set(COMPARE, { named: [GAPS, FIFTY] })).toEqual([{ of: GAPS, with: FIFTY }, 'Next to UCT 50'])
    expect(set(COMPARE, { named: [FIFTY] }, FIFTY)).toEqual([{ with: FIFTY }, 'Next to UCT 50'])
  })
  test('past days: the length that holds the days asked for, and whether it is about the ones that moved', () => {
    const set = plan => optionsFrom(DAYS, plan, null, fields)
    expect([2, 21, 42, 63, 66, 75, 126, 245, 900].map(n => set({ past_days: n }).look)).toEqual([21, 21, 63, 63, 63, 126, 126, 252, 252])
    expect(set({ past_days: 0 })).toEqual({})
    expect(set({ past_days: 21, changes: true })).toEqual({ look: 21, show: 'moves' })
  })
  test('a statistic of a field it is not for is dropped, and another widget takes none', () => {
    expect(optionsFrom(NUMBERS, { measures: [{ stat: 'avg', field: 'sector' }, { stat: 'share', field: 'price' }, { stat: 'avg', field: 'gone' }] }, null, fields)).toEqual({})
    expect(optionsFrom('news', { fields: ['price'] }, GAPS, fields)).toBeNull()
  })
})

describe('the fields and their words', () => {
  test('only what can be measured or grouped, by the server\'s categories; one that is hidden stays while it is chosen', () => {
    const keys = (type, chosen) => fields.groups(type, chosen).flatMap(g => g.items.map(i => i.key))
    expect(keys('range')).toEqual(['rs_rank', 'price', 'market_cap', 'chg_pct_1d'])
    expect(keys('range', ['old_one'])).toContain('old_one')
    expect(keys('enum')).toEqual(['sector', 'candle_type', 'group_name']) // no filter of its own, but something to draw a list by
    expect(fields.groups('enum').map(g => g.label)).toEqual(['Technical'])
    expect([fields.of('odd'), readFields(null).ready]).toEqual([null, false])
  })
  test('inside a sentence a label starts small, a name does not', () => {
    expect(['Change today', 'RS rank', 'Mansfield RS'].map(midLabel)).toEqual(['change today', 'RS rank', 'Mansfield RS'])
  })
  test('green and red are for a change, never for a price or a rank', () => {
    expect(['chg_pct_1d', 'price', 'rs_rank'].map(k => isSigned(fields.of(k)))).toEqual([true, false, false])
  })
  test('values', () => {
    expect([sayValue(fields.of('above_50sma'), 0.4, 'share'), sayValue(fields.of('above_50sma'), 98.4, 'share'), sayValue(fields.of('price'), null)]).toEqual(['0.4%', '98%', '—'])
    expect(wordOf(CANDLES, 'doji')).toBe('Doji')
    expect([sayTick(fields.of('market_cap'), 1.5e9, 5e8), sayTick(fields.of('market_cap'), 0, 1e9), sayTick(fields.of('chg_pct_1d'), -2.5, 0.5), sayTick(fields.of('chg_pct_1d'), -0.0001, 1)]).toEqual(['$1.5B', '$0', '−2.5%', '0%'])
    // the lists' own minus, on small numbers and on large ones, and no sign on what rounds to zero
    expect([-3.04, -0.04, 0.04].map(v => sayValue(fields.of('chg_pct_1d'), v))).toEqual(['−3.0%', '0.0%', '0.0%'])
    expect(sayTick({ key: 'fcf', unit: '$' }, -2e9, 1e9)).toBe('−$2B')
  })
  test('a number whose column says "%" in its header says it itself here, once (2026-12-26)', () => {
    const adr = { key: 'adr_pct', type: 'range', label: 'ADR %', unit: '%' }
    expect([sayValue(adr, 5.42, 'avg'), sayValue(adr, null), sayValue(fields.of('chg_pct_1d'), 2, 'avg')]).toEqual(['5.4%', '—', '+2.0%'])
    expect(sayMeasure(readFields({ filters: [adr] }), { stat: 'avg', field: 'adr_pct' })).toBe('Average daily range') // never "Average avg"
  })
})

describe('where things go', () => {
  test('ticks are numbers people count in', () => {
    expect(ticksOf(0, 97, 5)).toEqual({ ticks: [0, 20, 40, 60, 80], step: 20 })
    expect(ticksOf(0.1, 0.42, 4).ticks).toEqual([0.1, 0.2, 0.3, 0.4])
    expect(ticksOf(7, 7)).toEqual({ ticks: [7], step: 1 })
  })
  test('a long tail is laid out by how many times bigger; both ways of a place agree', () => {
    const caps = [1e8, 2e8, 3e8, 5e8, 8e8, 3e12], a = axisOf(caps, 0, 400, 4)
    expect(a.log).toBe(true)
    for (const v of caps) expect(a.off(a.at(v)) / v).toBeCloseTo(1, 6)
    const b = axisOf([80, 85, 90, 99], 300, 0, 4)
    expect(b.log).toBeFalsy()
    expect(b.at(80)).toBeGreaterThan(b.at(99)) // up the screen
    expect(b.off(b.at(90))).toBeCloseTo(90, 6)
  })
  test('a few far-out stocks stand on the edge and do not set the scale', () => {
    const a = axisOf([...Array.from({ length: 200 }, (_, i) => i - 100), 5000], 0, 100, 5)
    expect(a.at(5000)).toBe(100)
    expect(a.at(90)).toBeGreaterThan(80)
  })
  test('one value for every stock is one tick in the middle', () => {
    expect(axisOf([96, 96], 0, 100, 5)).toMatchObject({ ticks: [96] })
    expect(axisOf([97, 98, 99], 0, 400, 5).ticks).toEqual([97, 98, 99]) // no 97.5 for a rank
    expect(axisOf([97.2, 98, 99], 0, 400, 5).ticks).toContain(97.5)
    expect(axisOf([96, 96], 0, 100, 5).at(96)).toBeCloseTo(50, 6)
  })
  const on = (...dates) => dates.map(d => ({ d }))
  const labels = (days, over) => dayNames(days, { at: i => 40 * (i + 0.5), wide: t => t.length * 6, left: 0, right: 40 * days.length, ...over }).map(n => [n.i, n.text])
  test('days are named by the month they start, January by its year; a few of them by the week', () => {
    const long = [...Array(20)].map((_, i) => ({ d: `2026-11-${String(i + 5).padStart(2, '0')}` }))
    expect(labels([...long, ...on('2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-31', '2027-01-04', '2027-01-05')])).toEqual([[21, 'Dec'], [30, '2027']])
    expect(labels(on('2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-29'))).toEqual([[2, 'Dec 21'], [4, 'Dec 29']])
    // One that would touch the last one, or run over the edge, is left out.
    expect(labels(on('2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-29'), { at: i => 12 * (i + 0.5) + 20 })).toEqual([[2, 'Dec 21']])
    expect(labels(on('2026-12-18', '2026-12-21'), { right: 62 })).toEqual([])
  })
  test('days before the archive grew are never in one middle with the ones after', () => {
    const days = [10, 12, 14, 10, 12, 90, null, 91, 92, 93, 94].map((n, i) => ({ n, ...(i === 5 ? { cut: 3550 } : {}) }))
    expect(stretchesOf(days, d => d.n)).toEqual([{ from: 0, to: 4, median: 12 }, { from: 5, to: 10, median: 92 }])
    expect(stretchesOf(days.slice(0, 4), d => d.n)[0].median).toBeNull() // too few to have a middle
    expect(stretchesOf([{ n: 4 }, { n: 1 }, { n: 3 }, { n: 2 }, { n: 5 }, { n: 6 }], d => d.n)[0].median).toBe(3.5)
  })
  test('the name of a line stays inside the picture', () => {
    expect([placeEnd(100, 'Median 54', 200).anchor, placeEnd(5, 'Median 54', 200), placeEnd(198, 'Median 54', 200)]).toEqual(['middle', { x: 4, anchor: 'start' }, { x: 196, anchor: 'end' }])
    expect(wordsWide('Median 54', 11)).toBeGreaterThan(wordsWide('Median', 11))
  })
  test('tiles fill the box, in proportion, without one over another', () => {
    const got = squarify([6, 6, 4, 3, 2, 2, 1, 0].map(size => ({ size })), 10, 20, 600, 400)
    expect(got).toHaveLength(7)
    for (const t of got) expect(t.w * t.h).toBeCloseTo(t.item.size / 24 * 240000, 4)
    for (const [i, a] of got.entries()) for (const b of got.slice(i + 1)) expect(a.x + a.w <= b.x + 1e-6 || b.x + b.w <= a.x + 1e-6 || a.y + a.h <= b.y + 1e-6 || b.y + b.h <= a.y + 1e-6).toBe(true)
    expect([squarify([], 0, 0, 9, 9), squarify([{ size: 1 }], 0, 0, 0, 9)]).toEqual([[], []])
  })
  test('a name is drawn where nothing else is, the first asked for first', () => {
    const dots = [{ x: 50, y: 50, r: 3, text: 'NVDA' }, { x: 60, y: 50, r: 3, text: 'AMD' }, { x: 197, y: 50, r: 3, text: 'WIDE' }]
    const names = placeNames(dots, { width: 200, height: 100 })
    expect(names.map(n => n.i)).toEqual([0, 1, 2])
    expect(names[0].x).toBeLessThan(50) // the dot beside it has the place on its right
    expect(names[2].x + wideOf('WIDE', 11)).toBeLessThanOrEqual(197 - 3)
    // By its own letters: four wide ones do not fit where four narrow ones do, and larger text needs more room.
    const at = (text, px) => placeNames([{ x: 160, y: 50, r: 3, text }], { width: 200, height: 100, text: px })[0].x > 160
    expect([at('OOMA'), at('LILI'), at('LILI', 22)]).toEqual([false, true, false])
    // Many dots in one place: the names that fit, none over another, and never more than asked for.
    const heap = placeNames(Array.from({ length: 9 }, () => dots[0]), { width: 200, height: 100 })
    expect(heap.length).toBeGreaterThan(0)
    for (const [i, a] of heap.entries()) for (const b of heap.slice(i + 1)) expect(Math.abs(a.x - b.x) >= wideOf('NVDA', 11) || Math.abs(a.y - b.y) >= 13).toBe(true)
    expect(placeNames(dots, { width: 200, height: 100, most: 1 })).toHaveLength(1)
  })
})
