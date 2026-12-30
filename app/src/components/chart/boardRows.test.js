/**
 * What the charts of one Journal board share about the rows of its lists (boardRows.js). The lists, the card and the pointer: pages/journal-2-0/board/
 * journalRows.test.jsx; the real chart: journalRows.realChart.test.jsx beside it.
 *   A1 the marks of the last row of a ticker, for a layer on it; none for a ticker nobody was on; at most MARKS_KEPT
 *   A2 a layer is told to draw again only when what it drew has changed: another trade of its ticker, not the same one, nor another ticker's; and only once
 *      the mouse has stayed on that trade
 *   A3 one chart speaks for a security, the timeframes are those of every chart on it, and one that leaves is not counted
 *   A4 a pick: its press's drawing ended, then the marks, then the switch, all in the pick itself; the chart that goes keeps what it drew
 *   A6 rows only crossed tell nobody, however many of the ticker a layer is on; nor does one the mouse left before the rest
 *   A7 a ticker typed into the chart is drawn without the lines of the trade the mouse was on
 * Mutation proof: `cap(marks)` dropped -> A1 red; the comparison in tell dropped (always, or never told) -> A2 red; told in `offer` at once, the wait not
 * ended by the next row -> A2, A6 red; `typed` doing nothing -> A7 red; speaks always true, tfs of one chart
 * only -> A3 red; clickCame after show, show before keep, the outgoing marks not kept -> A4 red.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { MARKS_KEPT, boardRowsOf, createBoardRows } from './boardRows'
import { ROW_HOVER_REST_MS } from './useRowPress'

const trade = (sym, day, ...prices) => ({ sym, id: day, day, lines: prices.map((price, i) => ({ price, role: ['entry', 'exit'][i], title: ['In', 'Out'][i] })) })
const lane = (sym, tf, log = []) => ({ asked: () => sym, tf: () => tf, path: { clickCame: () => { log.push('click came') } } })
const storeOf = () => { let now = null; const subs = new Set(); return { get: () => now, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) }, pick: (p) => { now = p; for (const fn of [...subs]) fn() } } }

/** The mouse comes to a row, as the lane says it (an element of the row it was already on says it again). */
const over = (rows, pick) => { rows.offer(pick); rows.rest() }
afterEach(() => { vi.useRealTimers() })

describe('the rows of a board', () => {
  test('A1 what a layer on a ticker draws is what its last row would hand the chart', () => {
    const rows = createBoardRows()
    expect(rows.marksOf('AMD')).toBe(null)
    expect(rows.offer(trade('AMD', '2026-10-20', 88, 95))).toBe('AMD')
    rows.offer(trade('ARM', '2026-10-21', 70))
    const second = trade('AMD', '2026-11-02', 91, 86)
    rows.offer(second)
    expect(rows.marksOf('AMD')).toBe(second)
    for (let i = 0; i < MARKS_KEPT; i++) rows.offer(trade(`T${i}`, '2026-11-02', i))
    expect([rows.marksOf('AMD'), rows.marksOf('T0')?.sym]).toEqual([null, 'T0'])
  })

  test('A2 a layer draws again for other marks of its own ticker, and for nothing else', () => {
    const rows = createBoardRows(), told = vi.fn()
    const leave = rows.subscribe(told)
    vi.useFakeTimers()
    const stay = (...of) => { over(rows, trade(...of)); vi.advanceTimersByTime(ROW_HOVER_REST_MS) }
    stay('AMD', '2026-10-20', 88, 95)
    expect([told.mock.calls.length, rows.version()], 'nobody draws it').toEqual([0, 0])
    rows.marksOf('AMD')
    stay('ARM', '2026-10-21', 70)
    stay('AMD', '2026-10-20', 88, 95)
    expect(rows.version(), 'the same trade, or another ticker').toBe(0)
    over(rows, trade('AMD', '2026-11-02', 91, 86))
    vi.advanceTimersByTime(ROW_HOVER_REST_MS - 1)
    expect(rows.version(), 'another trade in it, not stayed on yet').toBe(0)
    over(rows, trade('AMD', '2026-11-02', 91, 86))      // (the next cell of the same row: the wait goes on)
    vi.advanceTimersByTime(1)
    expect([told.mock.calls.length, rows.version()], 'another trade in it').toEqual([1, 1])
    stay('AMD', '2026-10-20', 88, 95)
    expect(rows.version(), 'told once, until it has drawn').toBe(1)
    leave()
    rows.marksOf('AMD'); stay('AMD', '2026-11-02', 91, 86)
    expect([told.mock.calls.length, rows.version()]).toEqual([1, 2])
  })

  test('A3 one chart speaks for a security', () => {
    const rows = createBoardRows(), a = lane('NVDA', 'D'), b = lane('NVDA', '60'), c = lane('SPY', 'W'), none = lane(null, 'D')
    const [leaveA] = [a, b, c, none].map((l) => rows.register(l))
    expect([a, b, c, none].map(rows.speaks)).toEqual([true, false, true, false])
    expect([rows.tfs('NVDA'), rows.tfs('SPY'), rows.tfs('AMD'), rows.tfs(null)]).toEqual([['D', '60'], ['W'], [], []])
    leaveA()
    expect([rows.speaks(b), rows.tfs('NVDA')]).toEqual([true, ['60']])
  })

  test('A4 a pick is the switch, in the pick itself, and the chart that goes keeps its own marks', () => {
    const rows = createBoardRows(), store = storeOf(), log = []
    let shown = 'NVDA'
    rows.register(lane('NVDA', 'D', log))
    const leave = rows.follow(store, () => shown, (sym) => { log.push(`${sym} ${rows.marksOf(sym)?.day}, from ${shown} ${rows.marksOf(shown)?.day}`); shown = sym })
    const first = trade('AMD', '2026-10-20', 88, 95)
    rows.offer(trade('NVDA', '2026-09-01', 60))      // the mouse was on a trade of the stock shown, which was not picked
    store.pick(first)
    expect(log).toEqual(['click came', 'AMD 2026-10-20, from NVDA undefined'])
    rows.offer(trade('AMD', '2026-11-02', 91, 86))
    store.pick(trade('ARM', '2026-10-21', 70))
    expect(log.slice(2), 'AMD goes with the trade it was picked for').toEqual(['click came', 'ARM 2026-10-21, from AMD 2026-10-20'])
    leave(); store.pick(first)
    expect(log.length).toBe(4)
  })

  test('A6 rows only crossed tell nobody', () => {
    vi.useFakeTimers()
    const rows = createBoardRows()
    over(rows, trade('AMD', '2026-10-20', 88, 95)); rows.marksOf('AMD')
    const crossed = Array.from({ length: 15 }, (_, i) => trade('AMD', `2026-11-${10 + i}`, 60 + i))
    for (const t of crossed) { over(rows, t); vi.advanceTimersByTime(ROW_HOVER_REST_MS - 10) }
    expect(rows.version()).toBe(0)
    over(rows, null); vi.advanceTimersByTime(1000)
    expect(rows.version(), 'left before the rest').toBe(0)
    over(rows, crossed[14]); vi.advanceTimersByTime(ROW_HOVER_REST_MS)
    expect([rows.version(), rows.marksOf('AMD')], 'CONTROL: stayed on').toEqual([1, crossed[14]])
  })

  test('A7 a ticker typed into the chart is not the trade the mouse was on', () => {
    const rows = createBoardRows()
    over(rows, trade('AMD', '2026-10-20', 88, 95)); rows.marksOf('AMD')
    rows.typed(null); rows.typed('ARM')
    expect(rows.version()).toBe(0)
    rows.typed('AMD')
    expect([rows.version(), rows.marksOf('AMD')]).toEqual([1, null])
  })

  test('A5 a board has one set of them', () => {
    const one = storeOf(), two = storeOf()
    expect(boardRowsOf(one)).toBe(boardRowsOf(one))
    expect(boardRowsOf(one)).not.toBe(boardRowsOf(two))
  })
})
