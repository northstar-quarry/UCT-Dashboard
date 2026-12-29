// The rules of the options widgets with nothing drawn: what they ask, how they say it, what one contract is worth, which
// columns a narrow list keeps, and which side of the page a board is on.
import { describe, expect, test } from 'vitest'
import {
  EVERY, FILTERS, LIST, NAMED, SETS, STOCK, cleanOptions, cleanRules, columnsThatFit, contractUrl, contractsUrl, firstSet, interestRows, interestUrl, leads, placeIn, rankRows, rankUrl, rulesOf,
  sayFilter, sayOptions, sayRules, sayStocks, scopeOf, sortAfter, sorted, stocksIn, usualUrl, volumeUrl,
} from '../options/asks'
import { askedOf } from '../options/useOptions'
import { bends, buyer, resultAt, span } from '../options/contractMath'
import { boardFromPreset, currentBoard, deleteBoard, deletedBoards, moveBoard, openSide, restoreBoard } from '../boardModel'
import { OPTION_PRESETS, PRESETS } from '../presets'
import { OPTIONS, STOCKS, onSide, sideFor, sideOf } from '../sides'
import { createScreenBus, readOnlyBus } from '../screenBus'
import { CONTRACT, CONTRACTS, INTEREST, IV_RANK, RESULTS, VOLUME, isOptionType } from '../widgetTypes'

const asked = url => Object.fromEntries(new URL(url, 'https://x').searchParams)

describe('which stocks', () => {
  test('a widget is about every stock until told otherwise, and only in the ways it has', () => {
    expect([scopeOf(CONTRACTS, null), scopeOf(CONTRACTS, { of: STOCK }), scopeOf(VOLUME, { of: STOCK }), scopeOf(INTEREST, { of: LIST }), scopeOf(CONTRACT, { of: LIST }), scopeOf(IV_RANK, { of: NAMED })]).toEqual([EVERY, STOCK, EVERY, EVERY, EVERY, NAMED])
    expect([[CONTRACTS], [CONTRACTS, { of: STOCK }], [CONTRACT], [INTEREST, { of: STOCK }], [VOLUME, { of: NAMED }], [RESULTS]].map(a => leads(...a))).toEqual([true, false, false, false, true, false])
  })
  test('typed symbols are read however they are written, each once', () => {
    expect(stocksIn(' nvda, $AMD  nvda;brk.b\n12X ?')).toEqual(['NVDA', 'AMD', 'BRK.B'])
    expect([stocksIn(null), stocksIn(['tsla', 5]), stocksIn(Array.from({ length: 80 }, (_, i) => `A${i}`)).length]).toEqual([[], ['TSLA'], 50])
    expect([sayStocks(['A', 'B', 'C']), sayStocks(['A', 'B', 'C', 'D', 'E'])]).toEqual(['A, B, C', 'A, B and 3 more'])
  })
})

describe('contracts', () => {
  test('starts from a ready-made set, about one stock from the one near its price', () => {
    expect([firstSet(null), firstSet({ of: STOCK })]).toEqual(['high_iv_short_premium', 'near_the_money'])
    expect(rulesOf({ of: STOCK })).toMatchObject({ own: false, set: { key: 'near_the_money' } })
    expect(rulesOf({ set: 'protective_puts', rules: { type: 'put', dte_max: '30', bad: 1 } })).toMatchObject({ own: true, set: { key: 'protective_puts' }, rules: { type: 'put', dte_max: 30 } })
    expect(cleanRules({ type: 'both', iv_min: '', oi_min: 'x', ask_max: 0 })).toEqual({ ask_max: 0 })
  })
  test('asks the server with its own names', () => {
    expect(asked(contractsUrl({ rules: { type: 'call', dte_max: 30 }, sort: { key: 'ask', dir: 'asc' } }, ['NVDA', 'AMD']))).toEqual({ type: 'call', dte_max: '30', underlyings: 'NVDA,AMD', sort: 'ask', order: 'asc' })
    expect(asked(contractsUrl({ rules: {}, sort: { key: 'made_up', dir: 'asc' } }))).toEqual({ sort: 'open_interest', order: 'desc' })
    const url = contractsUrl({ rules: { iv_min: 60 }, sort: { key: 'ask', dir: 'asc' } })
    expect(askedOf(url)).toBe(askedOf(contractsUrl({ rules: { iv_min: 60 }, sort: { key: 'iv', dir: 'desc' } })))
    expect(askedOf(url)).not.toBe(askedOf(contractsUrl({ rules: { iv_min: 70 } })))
    expect(askedOf(null)).toBeNull()
  })
  test('says its filters in words', () => {
    expect([sayRules({ dte_min: 30 }), sayRules({ dte_max: 7 }), sayRules({ delta_min: 0.15, delta_max: 0.35 })]).toEqual([['30 days or more'], ['7 days or less'], ['delta 0.15 to 0.35']])
    expect(sayRules({ type: 'put', dte_min: 14, dte_max: 60, otm_min: 0, iv_min: 60, bid_min: 0.2, ask_max: 2, oi_min: 1500 })).toEqual(
      ['puts', '14 to 60 days', 'out of the money', 'IV 60% or more', 'bid $0.20 or more', 'ask $2 or less', 'open interest 1,500 or more'])
    const away = rules => sayFilter(FILTERS.find(f => f.key === 'otm'), rules)
    expect([{ otm_min: -10, otm_max: 10 }, { otm_min: -5, otm_max: 10 }, { otm_min: 0, otm_max: 15 }, { otm_min: 15, otm_max: 50 }, { otm_min: 5 }, { otm_max: 0 }, { otm_min: -20, otm_max: 0 }, { otm_max: 10 }, {}].map(away)).toEqual(
      ['within 10% of the price', '5% in to 10% out of the money', 'up to 15% out of the money', '15% to 50% out of the money', '5% or more out of the money', 'in the money', 'up to 20% in the money', 'no more than 10% out of the money', null])
    for (const s of SETS) expect(sayRules(s.rules).length).toBe(new Set(Object.keys(s.rules).map(k => k.replace(/_(min|max)$/, ''))).size)
  })
  test('a contract with no quote of its own is asked for by its stock, kind and day', () => {
    expect(asked(contractUrl({ underlying: 'NVDA', type: 'put', expiration: '2027-01-15', session: '2026-12-24' }))).toMatchObject({ underlyings: 'NVDA', type: 'put', dte_min: '22', dte_max: '22' })
    expect(asked(usualUrl('NVDA'))).toMatchObject({ underlyings: 'NVDA', sort: 'open_interest', limit: '1' })
  })
})

describe('the other lists', () => {
  test('a fund that trades three contracts a day is left out, unless the member asked for it by name', () => {
    expect([asked(volumeUrl(null)).min_volume, asked(volumeUrl({ floor: 0 })).min_volume, asked(volumeUrl({ floor: 7 })).min_volume]).toEqual(['5000', undefined, '5000'])
    expect(asked(volumeUrl(null, ['EUO']))).toEqual({ symbols: 'EUO', sort: 'ratio', order: 'desc' })
  })
  test('IV rank has one kind of row for both answers', () => {
    expect([rankUrl(null), rankUrl({ floor: 0 }), rankUrl({ floor: 1000 }), rankUrl({ floor: 7 }), rankUrl(null, ['A', 'B'])]).toEqual(['/api/options-screener/iv-rank?min_open_interest=25000',
      '/api/options-screener/iv-rank', '/api/options-screener/iv-rank?min_open_interest=1000', '/api/options-screener/iv-rank?min_open_interest=25000', '/api/options-screener/iv-percentile?symbols=A%2CB'])
    const data = { high: [{ symbol: 'A', atm_iv: 2, iv_rank: 100 }], low: [{ symbol: 'B', atm_iv: 0.1, iv_rank: 0 }], ranked: [{ underlying: 'C', atm_iv: 1, iv_rank: 40 }] }
    expect([rankRows(data, null), rankRows(data, { end: 'low' }), rankRows(data, null, true)].map(rows => rows.map(r => r.underlying))).toEqual([['A'], ['B'], ['C']])
    expect([placeIn({ iv: 0.5, low: 0.25, high: 0.75 }), placeIn({ iv: 9, low: 0, high: 1 }), placeIn({ iv: 1, low: 1, high: 1 })]).toEqual([0.5, 1, null])
  })
  test('open interest of a contract listed since is all new', () => {
    expect([interestUrl(null), interestUrl({ by: 'contracts', side: 'put' }), interestUrl({ by: 'contracts', side: 'call' }, 'BRK.B')]).toEqual(
      ['/api/options-screener/oi-change?view=stocks', '/api/options-screener/oi-change?view=contracts&side=put', '/api/options-screener/oi-change/BRK.B?side=call'])
    expect(interestRows({ session: 'd', rows: [{ symbol: 'A', contract: 'c', oi: 900, prior_oi: null }, { symbol: 'B', oi: 5, change: -2, change_pct: -28 }] })).toMatchObject(
      [{ underlying: 'A', isNew: true, change: 900, change_pct: null, session: 'd' }, { underlying: 'B', isNew: false, change: -2, change_pct: -28 }])
  })
  test('a row without the number goes last whichever way it is sorted', () => {
    const rows = [{ n: 2 }, { n: null }, { n: 9 }]
    expect([sorted(rows, { key: 'n', dir: 'asc' }), sorted(rows, { key: 'n', dir: 'desc' })].map(a => a.map(r => r.n))).toEqual([[2, 9, null], [9, 2, null]])
    expect([sortAfter({ key: 'iv', dir: 'desc' }, 'iv'), sortAfter({ key: 'iv', dir: 'desc' }, 'dte'), sortAfter({ key: 'iv', dir: 'desc' }, 'ask')]).toEqual([{ key: 'iv', dir: 'asc' }, { key: 'dte', dir: 'asc' }, { key: 'ask', dir: 'desc' }])
  })
})

test('a narrow list gives up whole columns, never the one it is sorted by', () => {
  const columns = [{ key: 'a', width: 100 }, { key: 'b', width: 50, spare: 2 }, { key: 'c', width: 50, spare: 1 }, { key: 'd', width: 50 }]
  const left = (...a) => columnsThatFit(columns, ...a).map(c => c.key).join('')
  expect([left(250), left(249), left(200, 'c'), left(199), left(10), left(10, 'b')]).toEqual(['abcd', 'abd', 'acd', 'ad', 'ad', 'abd'])
})
test('the first column has what its longest name takes, before any column that can go', () => {
  const columns = [{ key: 'a', width: 100 }, { key: 'b', width: 50, spare: 2 }, { key: 'c', width: 50, spare: 1 }, { key: 'd', width: 50 }]
  const wide = (room, name) => columnsThatFit(columns, room, null, name).map(c => `${c.key}${c.width}`).join(' ')
  expect([wide(250, 100), wide(250, 107), wide(170, 120), wide(10, 130)]).toEqual(['a100 b50 c50 d50', 'a107 b50 d50', 'a120 d50', 'a130 d50'])
  expect(columns[0].width).toBe(100) // the widget's own columns are everyone's
})
test('what is left takes the least it can do with, and only where the list would have to be scrolled sideways', () => {
  const columns = [{ key: 'a', width: 100, least: 88 }, { key: 'b', width: 50, spare: 1 }, { key: 'c', width: 60 }]
  const wide = room => columnsThatFit(columns, room).map(c => `${c.key}${c.width}`).join(' ')
  expect([wide(210), wide(160), wide(159), wide(10)]).toEqual(['a100 b50 c60', 'a100 c60', 'a88 c60', 'a88 c60'])
})

describe('what a widget is set to', () => {
  test('is only what it knows', () => {
    expect(cleanOptions(CONTRACTS, { of: 'named', stocks: ['nvda'], set: 'nope', rules: { type: 'call', x: 1 }, sort: { key: 'ask', dir: 'up' }, sym: 'A' })).toEqual({ of: 'named', stocks: ['NVDA'], rules: { type: 'call' }, sort: { key: 'ask', dir: 'desc' } })
    expect([cleanOptions(VOLUME, { floor: 3, of: 'list' }), cleanOptions(IV_RANK, { end: 'low', by: 'contracts', floor: 1000 }), cleanOptions(IV_RANK, { floor: 3 }), cleanOptions(INTEREST, { by: 'contracts', side: 'put', end: 'low' }), cleanOptions(CONTRACT, { of: 'stock' }), cleanOptions(RESULTS, { of: 'list' })]).toEqual(
      [{ of: 'list' }, { end: 'low', floor: 1000 }, {}, { by: 'contracts', side: 'put' }, {}, {}])
  })
  test('is said in a line', () => {
    expect(sayOptions(CONTRACTS, { of: 'stock', rules: { type: 'call', dte_max: 45 }, sort: { key: 'ask', dir: 'asc' } }, 'NVDA')).toBe('NVDA · calls · 45 days or less · by ask, lowest first')
    expect([sayOptions(CONTRACTS, {}), sayOptions(VOLUME, {}), sayOptions(IV_RANK, { end: 'low' }), sayOptions(IV_RANK, { floor: 0 }), sayOptions(INTEREST, { by: 'contracts', side: 'put' }), sayOptions(CONTRACTS, { of: 'list', set: 'deep_calls' }, null, 'Leaders'), sayOptions(CONTRACT, {}, 'TSLA')]).toEqual(
      ['Every stock · High IV, short premium', 'Every stock · at least 5,000 contracts', 'Every stock · lowest in their range · at least 25,000 contracts open', 'Every stock · highest in their range', 'Every stock · by contract · puts', 'Leaders · Calls that move like stock', 'TSLA, and any contract you select'])
  })
})

describe('one contract', () => {
  const call = { type: 'call', strike: 100, ask: 5, underlying_price: 100, iv: 0.5, dte: 73 }, put = { ...call, type: 'put' }
  test('a call loses what was paid and no more, and has no most', () => {
    const b = buyer(call)
    expect(b).toMatchObject({ cost: 500, even: 105, most: null })
    expect(b.move).toBeCloseTo(5)
    expect(b.expected).toBeCloseTo(100 * 0.5 * Math.sqrt(0.2))
    expect([80, 100, 105, 120].map(at => resultAt(b, at))).toEqual([-500, -500, 0, 1500])
  })
  test('a put makes the most with the stock at nothing', () => {
    const b = buyer(put)
    expect(b).toMatchObject({ even: 95, most: 9500 })
    expect([0, 95, 100, 130].map(at => resultAt(b, at))).toEqual([9500, 0, -500, -500])
  })
  test('the line of a gain ends where it leaves the picture, never level along its edge', () => {
    expect(bends(buyer(put), 60, 120, 2000)).toEqual({ area: [60, 75, 95, 100, 120], line: [75, 95, 100, 120] })
    expect(bends(buyer(call), 80, 140, 2000)).toEqual({ area: [80, 100, 105, 125, 140], line: [80, 100, 105, 125] })
    expect(bends(buyer(call), 80, 120, 2000).line).toEqual([80, 100, 105, 120])
  })
  test('with no price to buy at there is nothing to work out', () => {
    expect([buyer({ ...call, ask: 0 }), buyer({ ...call, ask: null }), buyer(null), buyer({ ...call, type: 'x' })]).toEqual([null, null, null, null])
    expect(buyer({ ...call, underlying_price: null, iv: null })).toMatchObject({ move: null, expected: null })
  })
  test('the picture has the price, the strike and the breakeven in it, and never a price below nothing', () => {
    for (const r of [call, put, { ...put, strike: 3, ask: 1, underlying_price: 2, iv: 3 }]) { const b = buyer(r), [lo, hi] = span(b); expect(lo).toBeGreaterThanOrEqual(0); for (const v of [b.strike, b.even, b.price]) { expect(v).toBeGreaterThan(lo - 1e-9); expect(v).toBeLessThan(hi) } }
  })
})

describe('which side a board is on', () => {
  const types = {}, stock = (id = 'b-1') => boardFromPreset(PRESETS[0], id, types)
  const state = (...boards) => ({ v: 1, boards, boardId: boards[0].id, settings: {} })
  test('is said by its id; a board from before there were two is a Stocks board', () => {
    expect([sideOf({ id: 'b-1' }), sideOf({ id: 'b-opt-x' }), sideOf(null)]).toEqual([STOCKS, OPTIONS, STOCKS])
    for (const p of OPTION_PRESETS) { expect(p.id.startsWith('opt-')).toBe(true); expect(sideFor(p, STOCKS)).toBe(OPTIONS); expect(p.widgets.some(w => isOptionType(w.type))).toBe(true) }
    for (const p of PRESETS) expect(sideFor(p, OPTIONS)).toBe(STOCKS)
    expect([sideFor({ widgets: [{ type: 'chart' }] }, OPTIONS), sideFor({ widgets: [{ type: RESULTS }, { type: CONTRACTS }] }, OPTIONS), sideFor({ widgets: [{ type: 'chart', wtabs: [{ type: VOLUME }] }] }, STOCKS)]).toEqual([OPTIONS, OPTIONS, OPTIONS])
  })
  test('the options side gets its ready-made boards the first time, and each side opens where it was left', () => {
    const one = openSide(state(stock()), OPTIONS, OPTION_PRESETS, types)
    expect(onSide(one.boards, OPTIONS).map(b => b.name)).toEqual(OPTION_PRESETS.map(p => p.name))
    expect(currentBoard(one).name).toBe('Contracts')
    const third = onSide(one.boards, OPTIONS)[2].id
    const back = openSide({ ...one, boardId: third }, STOCKS, PRESETS, types)
    expect(currentBoard(back).id).toBe('b-1')
    const again = openSide(back, OPTIONS, OPTION_PRESETS, types)
    expect([currentBoard(again).id, again.boards.length]).toEqual([third, 4])
    expect(openSide(again, OPTIONS, OPTION_PRESETS, types)).toBe(again)
  })
  test('with every board in use there is no room for it, and nothing changes', () => {
    const full = state(...Array.from({ length: 40 }, (_, i) => ({ ...stock(`b-${i + 1}`), name: `B${i}` })))
    expect(openSide(full, OPTIONS, OPTION_PRESETS, types)).toBe(full)
  })
  test('the last board of a side stays, a deleted one comes back to its own side, and a move is among its own', () => {
    let s = openSide(state(stock()), OPTIONS, OPTION_PRESETS, types)
    expect(deleteBoard(s, 'b-1')).toBe(s)
    const [a, b, c] = onSide(s.boards, OPTIONS).map(x => x.id)
    s = moveBoard(s, c, 0)
    expect([onSide(s.boards, OPTIONS).map(x => x.id), s.boards[0].id]).toEqual([[c, a, b], 'b-1'])
    s = deleteBoard({ ...s, boardId: a }, a)
    expect([sideOf(currentBoard(s)), deletedBoards(s).length]).toEqual([OPTIONS, 1])
    expect(onSide(restoreBoard(s, a, types).boards, OPTIONS).map(x => x.id)).toContain(a)
  })
})

describe('who may put a stock on a colour by itself', () => {
  test('a Results list first, else the options list that came first; when that one goes, the next', () => {
    const bus = createScreenBus(), off = bus.join('A', 'one')
    bus.join('A', 'two')
    expect([bus.leader('A'), bus.leader('B')]).toEqual(['one', null])
    bus.say('list', { color: 'A' })
    expect(bus.leader('A')).toBe('list')
    bus.drop('list'); off()
    expect(bus.leader('A')).toBe('two')
    readOnlyBus(bus).join('B', 'a copy')
    expect(bus.leader('B')).toBeNull()
  })
  test('the contract pressed on a colour is told once', () => {
    const bus = createScreenBus()
    let told = 0
    bus.subscribe(() => { told += 1 })
    bus.pick('A', { contract: 'x' }); bus.pick('A', { contract: 'x' }); readOnlyBus(bus).pick('A', { contract: 'y' })
    expect([told, bus.picked('A').contract, bus.picked('B')]).toEqual([1, 'x', null])
    bus.pick('A', null)
    expect([told, bus.picked('A')]).toEqual([2, null])
  })
})
