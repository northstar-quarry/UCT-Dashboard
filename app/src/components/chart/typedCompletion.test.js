// A coin named while its USD is still being typed (typedCompletion.js), for the search's typed lanes alone.
import { beforeEach, expect, it, vi } from 'vitest'
import { ensureTickerUniverse, rankedCompletions, __resetTickerUniverseForTests } from '../../lib/tickerUniverse'
import { pairNamed, typedCompletion, typedCompletions } from './typedCompletion'
import { typedDecided, typedLocalList } from './typedLocal'

const LIST = ['NVDA', 'ATOM', 'ABCUS', 'LMNUX', 'LMNUY']
const load = () => ensureTickerUniverse({ fetchImpl: vi.fn(async () => ({ ok: true, json: async () => ({ v: 't', symbols: LIST }) })) })
beforeEach(() => { __resetTickerUniverseForTests() })

// Mutation proof (local): pairBegun answering null -> red; its isKnownTicker test dropped -> red (no list held); its
// hasLongerCompletion test dropped -> red (LMNU).
it('a pair being typed is named at the U of USD, and never in place of a ticker', async () => {
  expect(typedCompletion('ATOMU'), 'no list held: nothing is ruled out').toBe(null)
  await load()
  for (const t of ['ATOMU', 'atomus']) {
    expect(typedCompletion(t)).toBe('ATOMUSD')
    expect(typedCompletions(t, 3)).toEqual(['ATOMUSD'])
    expect(rankedCompletions(t, 3), 'the visible list keeps its rows').toEqual([])
    expect(typedCompletions(t, 3, { exclude: 'atomusd' }), "the chart's own pair never").toEqual([])
    expect(typedLocalList(t), 'the device lane names it').toEqual(['ATOMUSD'])
    expect(typedDecided(t, 'ATOMUSD'), '...at once').toBe(true)
  }
  expect(['OPUS', 'OPU'].map(typedCompletion), 'a coin of two letters, at its S').toEqual(['OPUSD', null])
  expect(['OPUS', 'OPUSD', 'ATOMU', 'WUSD', 'NVDA'].map(pairNamed)).toEqual(['OPUSD', 'OPUSD', 'ATOMUSD', null, null])
  expect(typedCompletion('ABCUS'), 'a ticker').toBe('ABCUS')
  expect(typedCompletions('ABCUS', 3)).toEqual(['ABCUS'])
  expect(typedCompletion('LMNU'), 'two tickers start with it').toBe(null)
  expect(typedCompletions('LMNU', 3)).toEqual(['LMNUX', 'LMNUY'])
  expect(typedCompletion('NVD'), 'a stock as before').toBe('NVDA')
  expect(['ATOMX', 'XUS', 'ZZU', 'NVDAS'].map(typedCompletion), 'no pair begun').toEqual([null, null, null, null])
})
