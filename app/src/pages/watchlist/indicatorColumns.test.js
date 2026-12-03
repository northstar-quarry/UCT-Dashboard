// G11 - the indicator column's client half: the key shapes, and the server's cells turned into the Watchlist's
// scan-column cells. A refusal never becomes a number. Mutation-proved: ci/mutants/g11-h4-h9.json.
import { describe, test, expect, vi, afterEach } from 'vitest'
import { isIndicatorColumnKey, indicatorKeysOf, formatIndicatorValue, cellView, toScanColumns } from './indicatorColumns'
import { indicatorColumnsKey, indicatorColumnsFetcher } from '../../hooks/useIndicatorColumns'

describe('the key shapes', () => {
  test('a member indicator and a house one are columns; anything else is not', () => {
    expect(isIndicatorColumnKey('ind:u_0123456789ab.value')).toBe(true)
    expect(isIndicatorColumnKey('ind:h:macd.signal')).toBe(true)
    for (const k of ['price', 'rsexit', 'ind:u_xyz.value', 'ind:h:', 'ind:u_0123456789ab', 'u_0123456789ab.value', null]) {
      expect(isIndicatorColumnKey(k)).toBe(false)
    }
    expect(indicatorKeysOf(['flag', 'sym', 'ind:h:rsi', 'chg', 'ind:u_0123456789ab.value'])).toEqual(['ind:h:rsi', 'ind:u_0123456789ab.value'])
  })
})

describe('a cell', () => {
  test('a value shows its number and its bar date', () => {
    expect(cellView({ state: 'value', value: 198, t: '2025-05-30' })).toEqual({ v: 198, t: '198.0', title: 'On the 2025-05-30 close' })
    expect(formatIndicatorValue(-0.01234)).toBe('-0.0123')
    expect(formatIndicatorValue(12.345)).toBe('12.35')
    expect(formatIndicatorValue(1234.6)).toBe('1235')
  })

  test('a signal is Yes or No, sortable as 1 / 0', () => {
    expect(cellView({ state: 'signal', fired: true, t: '2025-05-30' })).toEqual({ v: 1, t: 'Yes', title: 'On the 2025-05-30 close' })
    expect(cellView({ state: 'signal', fired: false, t: '2025-05-30' })).toEqual({ v: 0, t: 'No', title: 'On the 2025-05-30 close' })
  })

  test('a refusal shows its word, carries the sentence, and has no number', () => {
    const c = cellView({ state: 'refused', reason: 'data-late', word: 'Late', why: 'the next session was due 2025-05-29', value: 5 })
    expect(c).toEqual({ v: null, t: 'Late', title: 'the next session was due 2025-05-29' })
  })

  test('a value that is not a finite number is never shown as one', () => {
    expect(cellView({ state: 'value', value: null, t: 'x' }).v).toBe(null)
    expect(cellView(undefined)).toEqual({ v: null, t: '-', title: 'Not computed yet' })
  })
})

describe('the columns', () => {
  test("a column refused as a whole refuses every row with its own sentence", () => {
    const out = toScanColumns({ 'ind:h:rsi': { label: 'RSI', refused: { state: 'refused', word: 'Off', why: 'switched off' }, cells: {} } },
      ['ind:h:rsi'], ['AAPL', 'MSFT'])
    expect(out['ind:h:rsi'].cells).toEqual({ AAPL: { v: null, t: 'Off', title: 'switched off' }, MSFT: { v: null, t: 'Off', title: 'switched off' } })
    expect(out['ind:h:rsi'].label).toBe('RSI')
  })

  test("the header's short label is the server's (cut at a word), never cut here mid-word", () => {
    const k = 'ind:u_0123456789ab.ext'
    const out = toScanColumns({ [k]: { label: 'ATR Extension: Extension %', short: 'ATR Extension…', cells: {} } }, [k], ['AAPL'])
    expect(out[k].short).toBe('ATR Extension…')
    expect(out[k].label).toBe('ATR Extension: Extension %')
    // an answer without one shows the whole label (it was `slice(0, 13)`: "ATR Extensio…")
    const old = toScanColumns({ [k]: { label: 'ATR Extension: Extension %', cells: {} } }, [k], ['AAPL'])
    expect(old[k].short).toBe('ATR Extension: Extension %')
  })
})

describe('the request', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  test('the key is null with nothing to compute, and the symbols are sorted', () => {
    expect(indicatorColumnsKey([], ['AAPL'])).toBe(null)
    expect(indicatorColumnsKey(['ind:h:rsi'], [])).toBe(null)
    expect(indicatorColumnsKey(['ind:h:rsi'], ['MSFT', 'AAPL', 'MSFT'])).toEqual(['/api/user-definitions/columns', 'ind:h:rsi', 'AAPL,MSFT'])
  })

  test('a failed request refuses every column by name, never an empty answer read as values', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 402, json: () => Promise.resolve({}) })))
    const out = await indicatorColumnsFetcher(['/api/user-definitions/columns', 'ind:h:rsi', 'AAPL'])
    expect(out.columns['ind:h:rsi'].refused.why).toBe('indicator columns are part of the paid plan')
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    const off = await indicatorColumnsFetcher(['/api/user-definitions/columns', 'ind:h:rsi', 'AAPL'])
    expect(off.columns['ind:h:rsi'].refused.why).toBe('the server could not be reached')
  })
})
