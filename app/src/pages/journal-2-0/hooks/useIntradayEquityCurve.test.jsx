// Today's curve of a broker account is put together from the holdings' own bars. One holding that could not be read would be
// drawn flat all session, so then there is no curve, the holding is named, and Try again reads the bars once more (2026-12-28).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { standAt } from '../../../testing/clock'
import useIntradayEquityCurve from './useIntradayEquityCurve'

standAt('2026-12-28T17:00:00Z')
const bar = (iso, c) => ({ t: Date.parse(iso) / 1000, o: c, h: c, l: c, c, v: 1 })
const BARS = [bar('2026-12-24T17:30:00Z', 90), bar('2026-12-28T14:35:00Z', 101), bar('2026-12-28T14:40:00Z', 103)]
const POSITIONS = [{ symbol: 'AAA', shares: 10 }, { symbol: 'BBB', shares: 5 }]
const PRICES = { AAA: { prev_close: 100 }, BBB: { prev_close: 100 } }
let broken
const reads = () => globalThis.fetch.mock.calls.map(([u]) => /bars\/(\w+)/.exec(u)[1])

beforeEach(() => {
  broken = new Set()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => (broken.has(/bars\/(\w+)/.exec(url)[1])
    ? { ok: false, status: 503 } : { ok: true, json: async () => ({ bars: BARS }) }))
})
afterEach(() => { vi.restoreAllMocks() })
const curve = (enabled = true) => renderHook(() => useIntradayEquityCurve({ positions: POSITIONS, prices: PRICES, enabled }))

it('draws the day from every holding, and asks for nothing until it is wanted', async () => {
  curve(false)
  expect(reads()).toEqual([])
  const { result } = curve()
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(reads()).toEqual(['AAA', 'BBB'])
  expect(result.current.failedSymbols).toEqual([])
  expect(result.current.series.at(-1)).toMatchObject({ value: 15 * 103 })
  expect(Math.abs(result.current.readAt - Date.parse('2026-12-28T17:00:00Z') / 1000)).toBeLessThan(60)
})

it('a new price of a stock reads nothing again', async () => {
  const { result, rerender } = renderHook(({ prices }) => useIntradayEquityCurve({ positions: POSITIONS, prices, enabled: true }), { initialProps: { prices: PRICES } })
  await waitFor(() => expect(result.current.series).not.toBeNull())
  rerender({ prices: { AAA: { price: 104, prev_close: 100 }, BBB: { price: 99, prev_close: 100 } } })
  await act(async () => {})
  expect(reads()).toEqual(['AAA', 'BBB'])
})

it('a close before that arrives after the bars draws the line anew, and reads nothing', async () => {
  const { result, rerender } = renderHook(({ prices }) => useIntradayEquityCurve({ positions: POSITIONS, prices, enabled: true }), { initialProps: { prices: {} } })
  await waitFor(() => expect(result.current.series?.[0]).toMatchObject({ value: 15 * 101 }))      // where the day began is not known yet
  rerender({ prices: PRICES })
  await waitFor(() => expect(result.current.series[0]).toMatchObject({ value: 1500, baseline: true }))
  expect(reads()).toEqual(['AAA', 'BBB'])
})

it('and one that arrives before the bars does not ask for them twice', async () => {
  const { result, rerender } = renderHook(({ prices }) => useIntradayEquityCurve({ positions: POSITIONS, prices, enabled: true }), { initialProps: { prices: {} } })
  rerender({ prices: PRICES })
  await waitFor(() => expect(result.current.series?.[0]).toMatchObject({ value: 1500, baseline: true }))
  expect(reads()).toEqual(['AAA', 'BBB'])
})

// Wednesday evening; in London it is Thursday from 19:00 on.
it('the evening begins, a coin’s own day turns: the line is drawn anew from the bars that are there', async () => {
  const at = (clock) => `2026-12-16T${clock}:00-05:00`, BTC = [{ symbol: 'BTCUSD', shares: 1 }, { symbol: 'AAA', shares: 10 }]
  vi.setSystemTime(new Date(at('18:58')))
  globalThis.fetch.mockImplementation(async (url) => ({ ok: true, json: async () => ({ bars: /BTC/.test(url)
    ? [bar(at('09:30'), 1000), bar(at('18:00'), 1100)] : [bar(at('09:30'), 101), bar(at('18:00'), 103)] }) }))
  const coin = (prev_close) => ({ BTCUSD: { asset_class: 'crypto', price: 1100, day_close: 1100, prev_close }, AAA: { price: 101, day_close: 101, prev_close: 100 } })
  const { result, rerender } = renderHook((props) => useIntradayEquityCurve({ positions: BTC, enabled: true, ...props }), { initialProps: { prices: coin(950) } })
  const values = () => result.current.series?.map((p) => p.value)
  await waitFor(() => expect(values()).toEqual([1950, 2010]))                    // nothing is said of an evening
  rerender({ prices: coin(950), evening: true })
  await waitFor(() => expect(values()).toEqual([1950, 2010, 2030]))              // the stock has one, the coin has not
  vi.setSystemTime(new Date(at('19:01')))
  rerender({ prices: coin(1100), evening: true })
  await waitFor(() => expect(values()).toEqual([2100, 2110, 2130]))              // the coin stands at the price of London's midnight
  expect(reads()).toEqual(['AAA', 'BTCUSD'])
})

// Bought at 10:00 at 1,000, at 1,200 since noon.
it('at midnight in New York a coin bought in this session counts from London’s midnight like the others: the line is drawn anew, and nothing is read', async () => {
  const at = (clock, day = 16) => Date.parse(`2026-12-${day}T${clock}:00-05:00`), made = (...list) => list.map(([clock, c]) => ({ t: at(clock) / 1000, c, l: c, h: c }))
  vi.setSystemTime(at('21:00'))
  globalThis.fetch.mockImplementation(async (url) => ({ ok: true, json: async () => ({ bars: /BTC/.test(url) ? made(['12:00', 1200]) : made(['09:30', 103], ['18:00', 103]) }) }))
  const positions = [{ symbol: 'AAA', shares: 10 }, { symbol: 'BTCUSD', shares: 1, entryPrice: 1000, entryDate: new Date(at('10:00')).toISOString() }]
  const prices = { AAA: { price: 103, day_close: 103, prev_close: 100 }, BTCUSD: { asset_class: 'crypto', price: 1200, day_close: 1200, prev_close: 1200 } }
  const { result, rerender } = renderHook(() => useIntradayEquityCurve({ positions, prices, bell: at('16:00') / 1000, evening: true, enabled: true })), values = () => result.current.series?.map((p) => p.value)
  await waitFor(() => expect(values()).toEqual([2000, 2030, 2230, 2230]))
  for (let t = at('21:05'); t <= at('00:05', 17); t += 300_000) { vi.setSystemTime(t); rerender(); await act(async () => {}) }
  expect(values()).toEqual([2200, 2230, 2230])
  expect(reads()).toEqual(['AAA', 'BTCUSD'])
})

it('an account’s first purchase: the bars that are there end before its fill, and the line begins with the next ones', async () => {
  const from = Date.parse('2026-12-28T15:05:00Z')
  vi.setSystemTime(from + 40_000)
  globalThis.fetch.mockImplementation(async () => { const bars = []; for (let t = from - 35 * 60_000; t + 60_000 <= Date.now(); t += 300_000) bars.push({ t: t / 1000, l: 100, h: 102, c: 101 }); return { ok: true, json: async () => ({ bars }) } })
  const { result, rerender } = renderHook(() => useIntradayEquityCurve({ positions: [{ symbol: 'AAA', shares: 10, entryPrice: 101, entryDate: '2026-12-28T15:05:10+00:00' }], prices: PRICES, enabled: true }))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.series).toBeNull()
  vi.setSystemTime(from + 310_000); rerender()
  await waitFor(() => expect(result.current.series).not.toBeNull())
  expect(reads()).toHaveLength(2)
})

// Left open from 18:50 to 20:00. From 19:00 on the sale is of London's day before, and nothing of the day is left.
it('an account whose only piece was a coin that it sold by day: in the evening nothing is asked for again', async () => {
  const at = (clock) => Date.parse(`2026-12-16T${clock}:00-05:00`)
  vi.setSystemTime(at('18:50'))
  globalThis.fetch.mockImplementation(async () => ({ ok: true, json: async () => ({ bars: ['09:30', '12:00'].map((clock, i) => ({ t: at(clock) / 1000, l: 900, h: 1200, c: 1000 + 100 * i })) }) }))
  const props = { positions: [], sold: [sale('BTCUSD', { shares: 1, to: 1050, at: at('11:00') / 1000, day: '2026-12-16' })], bell: at('16:00') / 1000, enabled: true }, row = { asset_class: 'crypto', price: 1100, day_close: 1100 }
  const { result, rerender } = renderHook((p) => useIntradayEquityCurve({ ...props, ...p }), { initialProps: { prices: { BTCUSD: { ...row, prev_close: 1000 } } } })
  await waitFor(() => expect(result.current.series?.map((p) => p.value)).toEqual([1000, 1000, 1050, 1050]))
  for (let t = at('18:55'); t <= at('20:00'); t += 300_000) { vi.setSystemTime(t); rerender({ prices: { BTCUSD: { ...row, prev_close: t < at('19:00') ? 1000 : 1100 } } }); await act(async () => {}) }
  expect(reads()).toEqual(['BTCUSD'])
})

// Opened by day and left open until 19:20, every five minutes.
it.each([
  ['opened by day, with a coin', '15:57', true, 4], ['opened in the evening: its bars go to the bell already', '16:12', true, 2], ['without a coin', '15:57', false, 2],
])('at London’s midnight the bars are read once more only where they end by day: %s', async (_, from, coin, asked) => {
  const at = (clock) => Date.parse(`2026-12-16T${clock}:00-05:00`), row = { price: 1100, day_close: 1100, prev_close: 1000 }
  vi.setSystemTime(at(from))
  globalThis.fetch.mockImplementation(async () => ({ ok: true, json: async () => ({ bars: ['09:30', '12:00'].map((clock, i) => ({ t: at(clock) / 1000, c: 1000 + 100 * i })) }) }))
  const props = { positions: [{ symbol: 'BTCUSD', shares: 1 }, { symbol: 'AAA', shares: 10 }], prices: { AAA: row, BTCUSD: coin ? { ...row, asset_class: 'crypto' } : row }, bell: at('16:00') / 1000, enabled: true }
  const { rerender } = renderHook(() => useIntradayEquityCurve(props))
  await waitFor(() => expect(reads()).toHaveLength(2))
  for (let t = at(from); t <= at('19:20'); t += 300_000) { vi.setSystemTime(t); rerender(); await act(async () => {}) }
  expect(reads()).toHaveLength(asked)
})

it('a stock that traded only after the bell: without an evening beside "Today" there is no line, and nothing is asked for again', async () => {
  vi.setSystemTime(new Date('2026-12-19T17:00:00Z'))       // Saturday
  globalThis.fetch.mockImplementation(async () => ({ ok: true, json: async () => ({ bars: [bar('2026-12-18T22:00:00Z', 101)] }) }))
  const { result, rerender } = renderHook(() => useIntradayEquityCurve({ positions: POSITIONS, prices: PRICES, enabled: true }))
  await waitFor(() => expect(result.current.loading).toBe(false))
  for (const m of ['05', '10', '15', '20']) { vi.setSystemTime(new Date(`2026-12-19T17:${m}:10Z`)); rerender(); await act(async () => {}) }
  expect([result.current.series, reads().length]).toEqual([null, 2])
})

it('back from another period it reads the day as it is now', async () => {
  const { result, rerender } = renderHook(({ enabled }) => useIntradayEquityCurve({ positions: POSITIONS, prices: PRICES, enabled }), { initialProps: { enabled: true } })
  await waitFor(() => expect(result.current.series).not.toBeNull())
  rerender({ enabled: false })
  rerender({ enabled: true })
  await waitFor(() => expect(reads()).toHaveLength(4))
})

const sale = (symbol, o) => ({ symbol, side: 'Long', shares: 10, from: null, fromAt: null, fromDay: null, to: 102, at: Date.parse('2026-12-28T14:38:00Z') / 1000, day: '2026-12-28', ...o })
it('what was sold in the session is read too, and its line goes on at what it brought', async () => {
  const { result } = renderHook(() => useIntradayEquityCurve({ positions: [], sold: [sale('AAA')], prices: PRICES, enabled: true }))
  await waitFor(() => expect(result.current.series?.map((p) => p.value)).toEqual([1000, 1020, 1020]))
  expect(reads()).toEqual(['AAA'])
})
it('of a day trader’s stocks the twelve largest are read, and what was sold on a day before is not', async () => {
  const sold = Array.from({ length: 20 }, (_, i) => sale(`S${i}`, { shares: i + 1 }))
  renderHook(() => useIntradayEquityCurve({ positions: POSITIONS, sold: [...sold, sale('OLD', { day: '2026-12-24', shares: 999 })], prices: PRICES, enabled: true }))
  await waitFor(() => expect(reads()).toHaveLength(14))
  expect(reads()).toEqual(['AAA', 'BBB', ...sold.slice(8).map((c) => c.symbol)].sort())
})

it('before anything has traded it asks once, and begins the line with the first trade', async () => {
  vi.setSystemTime(new Date('2026-12-28T09:10:00Z'))      // 4:10 in New York
  globalThis.fetch.mockImplementation(async () => ({ ok: true, json: async () => ({ bars: [BARS[0]] }) }))
  const quiet = { price: 100, day_close: 100, prev_close: 90, market_closed: true, session_close_at: Date.parse('2026-12-24T18:00:00Z') / 1000 }
  const { result, rerender } = renderHook(({ prices }) => useIntradayEquityCurve({ positions: POSITIONS, prices, enabled: true }), { initialProps: { prices: { AAA: quiet, BBB: quiet } } })
  await waitFor(() => expect(result.current.loading).toBe(false))
  const later = async (iso, prices) => { vi.setSystemTime(new Date(iso)); rerender({ prices }); await act(async () => {}) }
  for (const m of ['15', '20', '25', '30', '35']) await later(`2026-12-28T09:${m}:10Z`, { AAA: quiet, BBB: quiet })
  expect(reads()).toHaveLength(2)
  await later('2026-12-28T09:40:10Z', { AAA: { ...PRICES.AAA, price: 101 }, BBB: quiet })
  expect(reads()).toHaveLength(4)
})

it('a stock bought in two goes is read once, and counted twice; a sale of some of it draws the line anew', async () => {
  const lots = [{ symbol: 'AAA', shares: 10 }, { symbol: 'AAA', shares: 5 }]
  const { result, rerender } = renderHook(({ positions }) => useIntradayEquityCurve({ positions, prices: PRICES, enabled: true }), { initialProps: { positions: lots } })
  await waitFor(() => expect(result.current.series?.at(-1).value).toBe(15 * 103))
  expect(reads()).toEqual(['AAA'])
  rerender({ positions: [lots[0], { symbol: 'AAA', shares: 2 }] })
  await waitFor(() => expect(result.current.series?.at(-1).value).toBe(12 * 103))
})

it('bought in this session it counts from its fill, and only since then', async () => {
  const line = async (p) => {
    const { result } = renderHook(() => useIntradayEquityCurve({ positions: [{ symbol: 'AAA', shares: 10, ...p }], prices: PRICES, enabled: true }))
    await waitFor(() => expect(result.current.series).not.toBeNull())
    return result.current.series.map((x) => x.value)
  }
  expect(await line({ entryPrice: 102, entryDate: '2026-12-28T14:41:00+00:00' })).toEqual([1020, 1030])     // in the second bar
  expect(await line({ entryPrice: 103, entryDate: '2026-12-28' })).toEqual([1030, 1030])                     // only the day is known: the first bar at its price
  expect(await line({ entryPrice: 99, entryDate: '2026-12-28' })).toEqual([990, 1010, 1030])                 // no bar at its price: all of them
  expect(await line({ entryPrice: 102, entryDate: '2026-12-24T18:00:00+00:00' })).toEqual([1000, 1010, 1030])
})

it('a page that slept reads the bars once more; when that fails the line stays, and five minutes later it asks again', async () => {
  const { result, rerender } = curve()
  await waitFor(() => expect(result.current.series).not.toBeNull())
  const before = result.current.series
  const later = async (iso) => { vi.setSystemTime(new Date(iso)); rerender(); await act(async () => {}) }
  await later('2026-12-28T17:06:00Z')                                    // awake: the chart notes the day itself
  expect(reads()).toHaveLength(2)
  broken.add('BBB')
  await later('2026-12-28T17:40:00Z')
  expect(reads()).toHaveLength(4)
  expect(result.current.series).toBe(before)
  broken.clear()
  await later('2026-12-28T17:42:00Z')
  expect(reads()).toHaveLength(4)
  await later('2026-12-28T17:46:00Z')
  expect(reads()).toHaveLength(6)
  expect(result.current.failedSymbols).toEqual([])
  await later('2026-12-28T17:51:00Z')
  expect(reads()).toHaveLength(6)
})

it('a tab in the background reads nothing; back in front it is a page that slept, for the options’ prices stood still there', async () => {
  const { rerender } = curve()
  await waitFor(() => expect(reads()).toHaveLength(2))
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const later = async (iso) => { vi.setSystemTime(new Date(iso)); rerender(); await act(async () => {}) }
  for (const m of ['05', '10', '15', '20']) await later(`2026-12-28T17:${m}:30Z`)
  expect(reads()).toHaveLength(2)
  hidden.mockReturnValue(false)
  await later('2026-12-28T17:21:00Z')
  expect(reads()).toHaveLength(4)
})

it('asleep into the next session, it reads that one once', async () => {
  vi.setSystemTime(new Date('2026-12-24T17:45:00Z'))
  const { result, rerender } = curve()
  await waitFor(() => expect(result.current.series?.at(-1).value).toBe(15 * 90))
  vi.setSystemTime(new Date('2026-12-28T15:02:00Z')); rerender()
  await waitFor(() => expect(result.current.series.at(-1).value).toBe(15 * 103))
  expect(reads()).toHaveLength(4)
})

it('a fill that becomes known, or an option sold, and the day is read once more: what was noted of it no longer fits', async () => {
  const start = { positions: POSITIONS, options: [{ id: 'o1', netEntry: 600 }] }
  const { rerender } = renderHook((p) => useIntradayEquityCurve({ ...p, prices: PRICES, enabled: true }), { initialProps: start })
  await waitFor(() => expect(reads()).toHaveLength(2))
  const filled = { ...start, positions: [{ ...POSITIONS[0], entryPrice: 101, entryDate: '2026-12-28' }, POSITIONS[1]] }
  rerender(filled)
  await waitFor(() => expect(reads()).toHaveLength(4))
  vi.setSystemTime(new Date('2026-12-28T17:06:00Z'))
  rerender({ ...filled, options: [] })
  await waitFor(() => expect(reads()).toHaveLength(6))
})

it('options that only arrive after the shares read nothing a second time', async () => {
  const { rerender } = renderHook((p) => useIntradayEquityCurve({ positions: POSITIONS, prices: PRICES, enabled: true, ...p }), { initialProps: { options: [] } })
  await waitFor(() => expect(reads()).toHaveLength(2))
  vi.setSystemTime(new Date('2026-12-28T17:02:00Z'))
  rerender({ options: [{ id: 'o1', netEntry: 600 }] })
  await act(async () => {})
  expect(reads()).toHaveLength(2)
})

it.each([['other shares', [{ symbol: 'AAA', shares: 2 }], 2 * 103], ['the same shares', POSITIONS, 15 * 103]])('another account with %s never wears the line of the one before it', async (_, positions, value) => {
  const { result, rerender } = renderHook((p) => useIntradayEquityCurve({ prices: PRICES, enabled: true, ...p }), { initialProps: { account: 'a', positions: POSITIONS } })
  await waitFor(() => expect(result.current.series?.at(-1).value).toBe(15 * 103))
  const waiting = []
  globalThis.fetch.mockImplementation(() => new Promise((ok) => { waiting.push(() => ok({ ok: true, json: async () => ({ bars: BARS }) })) }))
  rerender({ account: 'b', positions })
  expect(result.current).toMatchObject({ series: null, readAt: null, loading: true })
  await act(async () => { waiting.forEach((arrive) => arrive()) })
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.series.at(-1).value).toBe(value)
})

it('from an account whose bars are on their way to one without shares: nothing is waited for', () => {
  globalThis.fetch.mockImplementation(() => new Promise(() => {}))
  const { result, rerender } = renderHook(({ positions }) => useIntradayEquityCurve({ positions, prices: PRICES, enabled: true }), { initialProps: { positions: POSITIONS } })
  expect(result.current.loading).toBe(true)
  rerender({ positions: [] })
  expect(result.current.loading).toBe(false)
})

it('opened before the session has a bar, it begins the line by itself', async () => {
  let today = []
  globalThis.fetch.mockImplementation(async () => ({ ok: true, json: async () => ({ bars: [BARS[0], ...today] }) }))
  const { result, rerender } = curve()
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.series).toBeNull()
  today = BARS.slice(1)
  for (const [iso, asked] of [['2026-12-28T17:03:00Z', 2], ['2026-12-28T17:05:00Z', 4], ['2026-12-28T17:10:00Z', 4]]) {
    vi.setSystemTime(new Date(iso)); rerender(); await act(async () => {})
    expect(globalThis.fetch).toHaveBeenCalledTimes(asked)
  }
  expect(result.current.series.at(-1).value).toBe(15 * 103)
})

it.each([
  ['after midnight', '2026-12-29T06:00:00Z'], ['in the evening', '2026-12-29T00:30:00Z'],
])('the line stays the session’s %s', async (_, now) => {
  vi.setSystemTime(new Date(now))
  const { result } = curve()
  await waitFor(() => expect(result.current.series).not.toBeNull())
  expect(result.current.series.at(-1).value).toBe(15 * 103)
})

it.each([['on Christmas Day', '2026-12-25T17:00:00Z'], ['on Sunday', '2026-12-27T17:00:00Z'], ['on Monday at 3:59', '2026-12-28T08:59:00Z']])('%s it is the line of December 24', async (_, now) => {
  vi.setSystemTime(new Date(now))
  const { result } = curve()
  await waitFor(() => expect(result.current.series).not.toBeNull())
  expect(result.current.series.at(-1).value).toBe(15 * 90)
})

it('a stock without a trade yet stands at its last close, and one without a known close is not drawn at nothing', async () => {
  const quiet = { price: 98, day_close: 98, prev_close: 80, change_pct: 22.5, market_closed: true, session_close_at: Date.parse('2026-12-24T18:00:00Z') / 1000 }
  globalThis.fetch.mockImplementation(async (url) => ({ ok: true, json: async () => ({ bars: url.includes('AAA') ? BARS : [] }) }))
  const line = async (row) => {
    const { result } = renderHook(() => useIntradayEquityCurve({ positions: POSITIONS, prices: { AAA: { prev_close: 100 }, BBB: row }, enabled: true }))
    await waitFor(() => expect(result.current.series).not.toBeNull())
    return result.current.series.at(-1).value
  }
  expect(await line(quiet)).toBe(10 * 103 + 5 * 98)
  expect(await line({ price: 110, prev_close: 0, change_pct: 10 })).toBeCloseTo(10 * 103 + 5 * 100, 6)
})

it.each([
  ['when the closes before arrive', {}, '2026-12-28T17:00:30Z'], ['five minutes later', PRICES, '2026-12-28T17:05:10Z'],
])('bars that could not be read are asked for once more by themselves %s', async (_, first, then) => {
  broken.add('BBB')
  const { result, rerender } = renderHook(({ prices }) => useIntradayEquityCurve({ positions: POSITIONS, prices, enabled: true }), { initialProps: { prices: first } })
  await waitFor(() => expect(result.current.failedSymbols).toEqual(['BBB']))
  broken.clear()
  vi.setSystemTime(new Date(then))
  rerender({ prices: PRICES })
  await waitFor(() => expect(result.current.series?.[0]).toMatchObject({ value: 1500, baseline: true }))
  expect(result.current.failedSymbols).toEqual([])
  expect(reads()).toHaveLength(4)
})

it('back from another period, a day that cannot be read is said: the line of before is no longer there', async () => {
  const { result, rerender } = renderHook(({ enabled }) => useIntradayEquityCurve({ positions: POSITIONS, prices: PRICES, enabled }), { initialProps: { enabled: true } })
  await waitFor(() => expect(result.current.series).not.toBeNull())
  rerender({ enabled: false })
  broken.add('AAA')
  rerender({ enabled: true })
  await waitFor(() => expect(result.current.failedSymbols).toEqual(['AAA']))
  expect(result.current).toMatchObject({ series: null, loading: false })
})

it('a holding that could not be read: no curve, its name, and Try again reads the bars once more', async () => {
  broken.add('BBB')
  const { result } = curve()
  await waitFor(() => expect(result.current.failedSymbols).toEqual(['BBB']))
  expect(result.current.series).toBeNull()

  act(() => { result.current.retry() })                                  // still down
  await waitFor(() => expect(reads()).toHaveLength(4))
  expect(result.current.series).toBeNull()

  broken.clear()
  act(() => { result.current.retry() })
  await waitFor(() => expect(result.current.series).not.toBeNull())
  expect(result.current.failedSymbols).toEqual([])
  expect(reads()).toHaveLength(6)
})
