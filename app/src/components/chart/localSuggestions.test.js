// localSuggestions.js: the rows the universe gives at the keystroke, and the server answer merged without moving an
// arrowed row or taking a row off the screen; the typed text's own row (Go to / its exact ticker) is row 0.
import { test, expect, beforeEach } from 'vitest'
import { localSuggestionRows, mergeServerRows, hasLocalRows, typedFirst } from './localSuggestions'
import { ensureTickerUniverse, ensureEtfs, __resetTickerUniverseForTests } from '../../lib/tickerUniverse'

const hold = async (symbols, pop) => {
  __resetTickerUniverseForTests()
  await ensureTickerUniverse({ fetchImpl: async () => ({ ok: true, json: async () => ({ v: 't', symbols, pop }) }) })
}
const tickers = (rows) => rows.map((r) => (r._typed ? `>${r.ticker}` : r.ticker))

beforeEach(() => { __resetTickerUniverseForTests() })

test('no universe held: null (the caller keeps its instant row and waits for the server)', () => {
  expect(localSuggestionRows('NV')).toBeNull()
})

test('the universe held: an exact ticker first; text that is no ticker keeps "Go to" FIRST, its completions under it', async () => {
  await hold(['NVDA', 'NVO', 'NVMI', 'NV', 'AAPL'], [1, 2, 3, 0, 4])
  expect(tickers(localSuggestionRows('nv'))).toEqual(['NV', 'NVDA', 'NVO', 'NVMI'])   // NV is a ticker: no "Go to" row
  expect(tickers(localSuggestionRows('nvd'))).toEqual(['>NVD', 'NVDA'])
  expect(localSuggestionRows('nv').every((r) => r._local)).toBe(true)
})

test('ETF text: with the ETF list held, GLD is exact (first); without it, "Go to GLD" first, never GLDD', async () => {
  await hold(['GLDD', 'SLVM'])
  expect(tickers(localSuggestionRows('gld'))).toEqual(['>GLD', 'GLDD'])
  await ensureEtfs({ fetchImpl: async () => ({ ok: true, json: async () => ({ ready: true, rows: [['GLD', 'NYSE Arca'], ['SLV', 'NYSE Arca']] }) }) })
  expect(tickers(localSuggestionRows('gld'))).toEqual(['GLD', 'GLDD'])
  expect(tickers(localSuggestionRows('slv'))).toEqual(['SLV', 'SLVM'])
})

test('an ETF answer that is not ready is never kept', async () => {
  await hold(['GLDD'])
  await ensureEtfs({ fetchImpl: async () => ({ ok: true, json: async () => ({ ready: false, rows: [['GLD', 'NYSE Arca']] }) }) })
  expect(tickers(localSuggestionRows('gld'))).toEqual(['>GLD', 'GLDD'])
  // ...and not asked again on every search open: inside COMMON_RETRY_MS a second ensure sends nothing
  let asked = 0
  await ensureEtfs({ fetchImpl: async () => { asked++; return { ok: true, json: async () => ({ ready: true, rows: [['GLD', 'NYSE Arca']] }) } } })
  expect(asked).toBe(0)
})

test('only where the server would list them: no type filter, ticker-shaped text, something that starts with it', async () => {
  await hold(['NVDA', 'NVO'])
  expect(localSuggestionRows('nv', { typeParam: 'etf' })).toBeNull()
  expect(localSuggestionRows('nv', { typeParam: 'stock' })).toBeNull()
  expect(localSuggestionRows('novo nordisk')).toBeNull()                    // a name search is the server's alone
  expect(localSuggestionRows('ZZQ')).toBeNull()                             // nothing starts with it
  expect(localSuggestionRows('  ')).toBeNull()
})

test('merge, not arrowed: the server\'s exact row takes row 0 (GLD over "Go to GLD"); its names fill the rest', () => {
  const cur = [{ ticker: 'GLD', name: null, _typed: true }, { ticker: 'GLDD', name: null, _local: true }]
  const srv = [{ ticker: 'GLDD', name: 'Great Lakes Dredge', type: 'stock' }, { ticker: 'GLD', name: 'SPDR Gold', type: 'etf' }]
  const out = mergeServerRows(cur, srv, { typed: 'GLD' })
  expect(tickers(out)).toEqual(['GLD', 'GLDD'])
  expect(out[0].name).toBe('SPDR Gold')
  expect(out[1].name).toBe('Great Lakes Dredge')
})

test('merge, not arrowed and no exact anywhere: "Go to" stays row 0; below follows the server, then the universe\'s own', () => {
  const cur = [{ ticker: 'NVD', name: null, _typed: true }, { ticker: 'NVDA', name: null, _local: true }, { ticker: 'NVDQ', name: null, _local: true }]
  const srv = [{ ticker: 'NVDL', name: 'x' }, { ticker: 'NVDA', name: 'NVIDIA' }]
  const out = mergeServerRows(cur, srv, { typed: 'NVD' })
  expect(tickers(out)).toEqual(['>NVD', 'NVDL', 'NVDA', 'NVDQ'])
  expect(hasLocalRows(out)).toBe(true)
})

test('merge, not arrowed: an exact row of the universe at row 0 keeps it, enriched', () => {
  const cur = [{ ticker: 'NV', name: null, _local: true }, { ticker: 'NVDA', name: null, _local: true }]
  const out = mergeServerRows(cur, [{ ticker: 'NVDA', name: 'NVIDIA' }, { ticker: 'NV', name: 'Envision' }], { typed: 'NV' })
  expect(tickers(out)).toEqual(['NV', 'NVDA'])
  expect(out[0].name).toBe('Envision')
})

test('merge, arrowed to row 2: rows 0..2 do not move; below follows the server', () => {
  const cur = ['A1', 'A2', 'A3', 'A4', 'A5'].map((t) => ({ ticker: t, name: null, _local: true }))
  const srv = ['A5', 'A4', 'A3', 'A2', 'A1'].map((t) => ({ ticker: t, name: t.toLowerCase() }))
  const out = mergeServerRows(cur, srv, { keep: 2, typed: 'A' })
  expect(tickers(out).slice(0, 3)).toEqual(['A1', 'A2', 'A3'])
  expect(tickers(out).slice(3)).toEqual(['A5', 'A4', '>A'])
})

test('merge: an empty or failed-shape answer changes nothing on screen', () => {
  const cur = [{ ticker: 'NVD', name: null, _typed: true }, { ticker: 'NVDA', name: null, _local: true }]
  expect(tickers(mergeServerRows(cur, [], { typed: 'NVD' }))).toEqual(['>NVD', 'NVDA'])
  expect(tickers(mergeServerRows(cur, null, { typed: 'NVD' }))).toEqual(['>NVD', 'NVDA'])
})

test("the non-local path: the typed text own row first (its exact ticker moved up, else Go to), then the answer", () => {
  expect(tickers(typedFirst([{ ticker: 'NVDA' }, { ticker: 'NVDL' }], 'nvd'))).toEqual(['>NVD', 'NVDA', 'NVDL'])
  expect(tickers(typedFirst([{ ticker: 'GLDD' }, { ticker: 'GLD' }, { ticker: 'GLDM' }], 'gld'))).toEqual(['GLD', 'GLDD', 'GLDM'])
  expect(tickers(typedFirst([], 'zzq'))).toEqual(['>ZZQ'])
})

// (review of #6108, typed T2) the device lane and the candidate pool list a unit / warrant / right / preferred typed exactly
// (lib/tickerUniverse rankedCompletions `exactOther`); THE VISIBLE LIST DOES NOT: it is exactly as before, "Go to IDACU" and
// then the server's answer (null here), OZ (a preferred) typed: "Go to OZ" first, the share under it.
// Mutation proof (remote runs): the `exactOther === true` gate dropped in rankedCompletions -> LS-T2 red.
test('LS-T2 an `other` symbol typed exactly: the suggestion list unchanged (the caller keeps "Go to", the shares under it)', async () => {
  const { ensureCommonShares, rankedCompletions } = await import('../../lib/tickerUniverse')
  await hold(['OZK', 'AAPL'])
  await ensureCommonShares({ fetchImpl: async () => ({ ok: true, json: async () => ({ ready: true, rows: [['ZZSM', 'NYSE']], other: ['IDACU', 'OZ'] }) }) })
  expect(rankedCompletions('IDACU', 3, { exactOther: true }), 'NON-VACUITY: the typed lanes list it').toEqual(['IDACU'])
  expect(localSuggestionRows('idacu'), 'as before: the instant "Go to" row, then the server').toBeNull()
  expect(tickers(localSuggestionRows('oz'))).toEqual(['>OZ', 'OZK'])
})
