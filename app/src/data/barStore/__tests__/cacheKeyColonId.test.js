// ⛔⛔ (2026-12-06, owner on production: NSAD daily blank while /api/bars answered 600 rows) A SERIES WHOSE ID CARRIES
// ITS OWN COLON IS NOT FOREIGN TO ITSELF. The server's `cache_key` is `<version>:<TICKER>:<tf>:<grid>`
// (`api/services/bar_contract.cache_key`); the old parser read `parts[1]` as the ticker, so `NASDAQ:NA` became `NASDAQ`
// and every answer was dropped as another series'. The stream side is pinned by tests/test_stream_pairs_colon_id.py.
import { describe, it, expect } from 'vitest'
import { _cacheKeyParts } from '../reducer'

// The server's format, spelled once here: `f"{_CACHE_KEY_VERSION}:{ticker.upper()}:{tf}:{grid_for(tf, session)}"`.
const serverKey = (ticker, tf, grid) => `b1:${ticker.toUpperCase()}:${tf}:${grid}`

describe('_cacheKeyParts reads the ticker as everything between the version and the last two parts', () => {
  const cases = [
    ['AAPL', 'D', 'plain'],
    ['UCTNA', 'D', 'plain'],
    ['NASDAQ:NA', 'D', 'plain'],
    ['US:NA', 'W', 'plain'],
    ['NYSE:NA', 'M', 'plain'],
    ['US:MCO', 'D', 'plain'],
    ['NASDAQ:NA', '5', 'eth-clock'],
    ['SPY', '60', 'rth-tv'],
  ]
  for (const [ticker, tf, grid] of cases) {
    it(`${ticker} ${tf}`, () => {
      expect(_cacheKeyParts(serverKey(ticker, tf, grid))).toEqual({ ticker, tf, grid })
    })
  }

  it('refuses what is not a key', () => {
    expect(_cacheKeyParts(null)).toBe(null)
    expect(_cacheKeyParts('b1:AAPL:D')).toBe(null)
  })
})
