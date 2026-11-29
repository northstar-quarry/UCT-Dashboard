// localSuggestions.js: the rows the universe gives at the keystroke, and the server answer merged without moving what
// is under the cursor or taking a row off the screen.
import { test, expect, beforeEach } from 'vitest'
import { localSuggestionRows, mergeServerRows, hasLocalRows } from './localSuggestions'
import { ensureTickerUniverse, __resetTickerUniverseForTests } from '../../lib/tickerUniverse'

const hold = async (symbols, pop) => {
  __resetTickerUniverseForTests()
  await ensureTickerUniverse({ fetchImpl: async () => ({ ok: true, json: async () => ({ v: 't', symbols, pop }) }) })
}
const tickers = (rows) => rows.map((r) => (r._typed ? `>${r.ticker}` : r.ticker))

beforeEach(() => { __resetTickerUniverseForTests() })

test('no universe held: null (the caller keeps its instant row and waits for the server)', () => {
  expect(localSuggestionRows('NV')).toBeNull()
})

test('the universe held: the tickers the text can become, exact first, the "Go to" row last when the text is no ticker', async () => {
  await hold(['NVDA', 'NVO', 'NVMI', 'NV', 'AAPL'], [1, 2, 3, 0, 4])
  expect(tickers(localSuggestionRows('nv'))).toEqual(['NV', 'NVDA', 'NVO', 'NVMI'])   // NV is a ticker: no "Go to" row
  expect(tickers(localSuggestionRows('nvd'))).toEqual(['NVDA', '>NVD'])
  expect(localSuggestionRows('nv').every((r) => r._local)).toBe(true)
})

test('only where the server would list them: no type filter, ticker-shaped text, something that starts with it', async () => {
  await hold(['NVDA', 'NVO'])
  expect(localSuggestionRows('nv', { typeParam: 'etf' })).toBeNull()
  expect(localSuggestionRows('nv', { typeParam: 'stock' })).toBeNull()
  expect(localSuggestionRows('novo nordisk')).toBeNull()                    // a name search is the server's alone
  expect(localSuggestionRows('ZZQ')).toBeNull()                             // nothing starts with it
  expect(localSuggestionRows('  ')).toBeNull()
})

test('merge: the highlighted row keeps its place and identity, the server only fills in its name', () => {
  const cur = [{ ticker: 'NVDA', name: null, _local: true }, { ticker: 'NVO', name: null, _local: true }, { ticker: 'NVD', name: null, _typed: true }]
  const srv = [{ ticker: 'NVO', name: 'Novo', type: 'stock' }, { ticker: 'NVDA', name: 'NVIDIA', type: 'stock' }, { ticker: 'NVDL', name: 'NVDA 2x', type: 'etf' }]
  const out = mergeServerRows(cur, srv, { keep: 0, typed: 'NVD' })
  expect(tickers(out)).toEqual(['NVDA', 'NVO', 'NVDL', '>NVD'])
  expect(out[0].name).toBe('NVIDIA')
  expect(hasLocalRows(out)).toBe(true)
})

test('merge: with the arrow keys on row 2, rows 0..2 do not move; below follows the server', () => {
  const cur = ['A1', 'A2', 'A3', 'A4', 'A5'].map((t) => ({ ticker: t, name: null, _local: true }))
  const srv = ['A5', 'A4', 'A3', 'A2', 'A1'].map((t) => ({ ticker: t, name: t.toLowerCase() }))
  const out = mergeServerRows(cur, srv, { keep: 2, typed: 'A' })
  expect(tickers(out).slice(0, 3)).toEqual(['A1', 'A2', 'A3'])
  expect(tickers(out).slice(3)).toEqual(['A5', 'A4', '>A'])
})

test('merge: a row the server did not list stays on screen; the "Go to" row on screen becomes the server\'s exact row', () => {
  const cur = [{ ticker: 'SPY', name: null, _typed: true }, { ticker: 'SPYG', name: null, _local: true }]
  const srv = [{ ticker: 'SPY', name: 'SPDR S&P 500', type: 'etf' }]
  const out = mergeServerRows(cur, srv, { keep: 0, typed: 'SPY' })
  expect(tickers(out)).toEqual(['SPY', 'SPYG'])          // SPY in place (now the server's row), SPYG kept
  expect(out[0]._typed).toBeUndefined()
  expect(out[0].name).toBe('SPDR S&P 500')
})

test('merge: an empty or failed-shape answer changes nothing on screen', () => {
  const cur = [{ ticker: 'NVDA', name: null, _local: true }, { ticker: 'NVD', name: null, _typed: true }]
  expect(tickers(mergeServerRows(cur, [], { keep: 0, typed: 'NVD' }))).toEqual(['NVDA', '>NVD'])
  expect(tickers(mergeServerRows(cur, null, { keep: 0, typed: 'NVD' }))).toEqual(['NVDA', '>NVD'])
})
