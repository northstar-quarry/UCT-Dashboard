// (2026-12-31, production in a session, clicks from far away: the picture there at once, the current candle 24-77 ms behind it) THE MOUSE HAS
// COME TO A LIST ROW: the row's live price and those of the rows beside it are asked for ROW_NEAR_MS later (useRowPress `near`, barsWarm
// rowsNear), its bars at the rest as before. The real hooks and warm door; the store's warmers recorded.
//   N1 (red first) 40 ms on a row: it and the two rows on either side, nearest first, on the linked charts' timeframes; the bars later
//   N2 (red first) a mouse on its way across the list names none; a press on the row, leaving it, or the list going ends the wait
//   N3 the charts' own row asks nothing and is named beside no other; no chart linked: nothing; a row with none beside it: itself alone
//   N4 a row an arrow walk moved under a still pointer asks nothing; one the mouse came to right after a key or a click does
//   N7 (red first) on another row right after a press: not before the press's chart stands (ROW_NEAR_AFTER_PRESS_MS); after a wheel turn at once
//   N5 (red first) a list heard on the element that holds it (useListPointer `rowSel`): the rows as they lie on the page, wrapped or not, one
//      ticker twice each in its own place
//   N6 CONTROL a list that does not say what its rows are: nothing; a ratio's row nothing, and it is named beside no other; a warmer without rowsNear breaks nothing
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, renderHook } from '@testing-library/react'
import { ROW_HOVER_WARM_MS, useListPointer, useRowPress } from './useRowPress'
import { ROW_NEAR_AFTER_PRESS_MS, ROW_NEAR_MS, rowsBeside } from './useRowAsk'
import { STORE_WARMERS_KEY } from '../../utils/barsWarm'
import { __resetPressClockForTests } from '../../lib/pressClock'

let near, bars, was
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(1_767_000_000_000)
  near = []; bars = []; was = globalThis[STORE_WARMERS_KEY]
  globalThis[STORE_WARMERS_KEY] = { rowsNear: (sym, beside, tfs) => near.push([sym, beside, tfs]), prefetchBarOnIntent: (sym, tf) => bars.push(`${sym} ${tf}`), prefetchBars: () => {} }
  __resetPressClockForTests()
})
afterEach(() => { cleanup(); globalThis[STORE_WARMERS_KEY] = was; vi.useRealTimers() })
const wait = (ms) => act(() => { vi.advanceTimersByTime(ms) })
const LIST = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG']
const hook = (o = {}) => renderHook(() => useRowPress({ center: () => 'AAA', tfs: () => ['5', '60'], ...o })).result.current
/** the mouse comes to row `s` of a list that holds `list` */
const come = (h, s, x, y, list = LIST) => h.onRowHoverRest(s, x, y, () => {
  const i = list.indexOf(s)
  return i < 0 ? [] : [list[i + 1], list[i - 1], list[i + 2], list[i - 2]].filter(Boolean)
})

describe('the rows near the mouse', () => {
  it('N1 (red first) the row it came to and the rows beside it, nearest first, on every linked timeframe', () => {
    const h = hook()
    come(h, 'DDD', 10, 100)
    wait(ROW_NEAR_MS - 1)
    expect(near).toEqual([])
    wait(1)
    expect(ROW_NEAR_MS).toBeLessThan(ROW_HOVER_WARM_MS)
    expect(near).toEqual([['DDD', ['EEE', 'CCC', 'FFF', 'BBB'], ['5', '60']]])
    expect(bars, 'its bars wait for the rest').toEqual([])
    come(h, 'GGG', 10, 200); wait(ROW_NEAR_MS)
    expect(near.at(-1), 'the last row').toEqual(['GGG', ['FFF', 'EEE'], ['5', '60']])
  })

  it('N2 (red first) on its way across the list it names none; a press, leaving the row, or the list going ends the wait', () => {
    const gone = renderHook(() => useRowPress({ center: () => 'AAA', tfs: () => ['5'] }))
    come(gone.result.current, 'BBB', 10, 40); wait(20); gone.unmount(); wait(200)
    expect(near, 'the list has gone').toEqual([])
    const h = hook()
    for (const [i, s] of ['BBB', 'CCC', 'DDD', 'EEE'].entries()) { come(h, s, 10, 100 + i * 25); wait(ROW_NEAR_MS - 5) }
    expect(near).toEqual([])
    h.onRowHoverRest(null); wait(200)
    expect(near, 'left').toEqual([])
    come(h, 'CCC', 10, 300); wait(20); act(() => h.onRowPress('CCC')); wait(200)
    expect(near, 'pressed').toEqual([])
    expect(bars, 'the press asks for the row itself').toEqual(['CCC 5', 'CCC 60'])
  })

  it('N3 the charts\' own row, a list with no chart, a row with none beside it', () => {
    const h = hook()
    come(h, 'AAA', 10, 10); wait(200)
    expect(near).toEqual([])
    come(h, 'BBB', 10, 40); wait(200)
    expect(near).toEqual([['BBB', ['CCC', 'DDD'], ['5', '60']]])
    near.length = 0
    come(h, 'ZZZ', 10, 70); wait(200)
    expect(near, 'alone').toEqual([['ZZZ', [], ['5', '60']]])
    near.length = 0
    come(hook({ center: () => null }), 'CCC', 10, 100); wait(200)
    expect(near).toEqual([])
  })

  it('N4 a row an arrow walk moved under a still pointer asks nothing; one the mouse came to after the key does', () => {
    const h = hook()
    come(h, 'BBB', 10, 40); wait(200); near.length = 0
    fireEvent.keyDown(window, { key: 'ArrowDown' }); wait(5)
    come(h, 'CCC', 10, 40); wait(500)
    expect(near, 'the list moved, not the mouse').toEqual([])
    come(h, 'EEE', 10, 90); wait(ROW_NEAR_MS)
    expect(near.map((x) => x[0])).toEqual(['EEE'])
  })

  it('N7 (red first) on another row right after a press it waits until that press\'s chart stands; after a wheel turn it does not', () => {
    const h = hook()
    come(h, 'BBB', 10, 40); wait(200); near.length = 0
    fireEvent.pointerDown(window); act(() => h.onRowPress('BBB')); wait(100)
    come(h, 'EEE', 10, 90); wait(ROW_NEAR_AFTER_PRESS_MS - 101)
    expect(near).toEqual([])
    wait(1)
    expect(near.map((x) => x[0])).toEqual(['EEE'])
    wait(2000); near.length = 0
    fireEvent.wheel(window); wait(5)
    come(h, 'CCC', 10, 130); wait(ROW_NEAR_MS)
    expect(near.map((x) => x[0])).toEqual(['CCC'])
  })

  it('N5 (red first) a list heard on its own element: the rows as they lie on the page', () => {
    function List({ path, sel }) {
      const heard = useListPointer(path, (el) => el?.closest?.('[data-row]')?.dataset.row || null, sel)
      return <div data-testid="list" {...heard}>{LIST.map((s) => (s === 'EEE' ? <div key={s}><p data-row={s}><b>{s}</b></p></div> : <p key={s} data-row={s}><b>{s}</b></p>))}</div>
    }
    const over = (view, s) => {
      const el = view.getByText(s), e = createEvent.pointerOver(el, { bubbles: true, clientX: 5, clientY: 5 })
      Object.defineProperty(e, 'pointerType', { value: 'mouse' }); fireEvent(el, e)
    }
    const path = hook()
    const v = render(<List path={path} sel="[data-row]" />)
    over(v, 'DDD'); wait(ROW_NEAR_MS)
    expect(near).toEqual([['DDD', ['EEE', 'CCC', 'FFF', 'BBB'], ['5', '60']]])
    v.unmount(); near.length = 0
    const w = render(<List path={path} />)
    over(w, 'DDD'); wait(200)
    expect(near, 'N6 a list that does not say what a row is').toEqual([])
    expect(bars, 'its bars at the rest, as before (the first list was gone before one)').toEqual(['DDD 5', 'DDD 60'])
    w.unmount(); near.length = 0
    const twice = render(<div>{['BBB', 'CCC', 'DDD', 'EEE', 'BBB', 'FFF', 'GGG'].map((s, i) => <p key={i} data-row={s} />)}</div>).container.firstChild
    expect(rowsBeside(twice, '[data-row]', twice.children[4]).map((el) => el.dataset.row), 'the second of two rows of a ticker').toEqual(['FFF', 'EEE', 'GGG', 'DDD'])
    expect(rowsBeside(twice, '[data-row]', document.createElement('p')), 'a row that has left the page').toEqual([])
  })

  it('N6 CONTROL a list that does not say its rows; a ratio; a warmer without rowsNear', () => {
    hook().onRowHoverRest('CCC', 10, 100); wait(200)
    expect(near).toEqual([])
    const h = hook(), list = ['BBB', 'QQQ/SPY', 'CCC']
    come(h, 'QQQ/SPY', 10, 130, list); wait(200)
    expect(near).toEqual([])
    come(h, 'CCC', 10, 160, list); wait(200)
    expect(near).toEqual([['CCC', ['BBB'], ['5', '60']]])
    globalThis[STORE_WARMERS_KEY] = { prefetchBarOnIntent: () => {} }
    come(h, 'BBB', 10, 190, list)
    expect(() => wait(200)).not.toThrow()
  })
})
