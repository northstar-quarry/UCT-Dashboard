// (2026-12-08 audit) A breadth alias and its canonical id are ONE store entry: every key — and every URL built from
// it — uses the canonical id, so typing NSAD no longer fetches each series twice (once as the bare word, which the edge
// sends to the stock tier). Breadth series never ask the stock history lake.
import { describe, it, expect, afterEach } from 'vitest'
import { keyOf, parseKey, installSymbolIds, canonicalSymbolId, isBreadthSymbol } from './types'
import { createRegistry } from './registry'
import { createNetwork } from './network'

const ALIAS = { NSAD: 'NASDAQ:NA', NYAD: 'NYSE:NA', '$USAD': 'US:NA' }
const install = () => installSymbolIds({
  canonical: (s) => ALIAS[s] || s,
  isBreadth: (s) => Object.values(ALIAS).includes(s),
})
afterEach(() => installSymbolIds({}))

describe('canonical store keys', () => {
  it('an alias keys (and therefore fetches) its canonical id', () => {
    install()
    expect(keyOf({ sym: 'nsad', tf: '5' })).toBe(keyOf({ sym: 'NASDAQ:NA', tf: '5' }))
    expect(parseKey(keyOf({ sym: 'NYAD', tf: 'D' })).sym).toBe('NYSE:NA')
    expect(canonicalSymbolId('$usad')).toBe('US:NA')
  })
  it('a stock, and any symbol before the registry is installed, is its own id', () => {
    install()
    expect(keyOf({ sym: 'aapl', tf: '5' })).toBe('AAPL_5')
    installSymbolIds({})
    expect(parseKey(keyOf({ sym: 'NSAD', tf: 'D' })).sym).toBe('NSAD')
    expect(isBreadthSymbol('NASDAQ:NA')).toBe(false)
  })
  it('a mapping that throws never breaks a key', () => {
    installSymbolIds({ canonical: () => { throw new Error('x') } })
    expect(keyOf({ sym: 'MSFT', tf: '1' })).toBe('MSFT_1')
  })
})

describe('the stock history lake is never asked for a breadth series', () => {
  function net() {
    const seen = []
    const history = { prime: (k) => seen.push(['prime', k]), hasSymbol: (s) => { seen.push(['has', s]); return Promise.resolve(true) } }
    const n = createNetwork({ registry: createRegistry({ ctx: () => ({ nowMs: Date.now() }) }), history,
      isHidden: () => false, onVisible: () => () => {}, request: async () => ({ bars: [] }) })
    return { n, seen }
  }
  it('lakeHas / primeLake skip breadth; a stock still asks', async () => {
    install()
    const { n, seen } = net()
    expect(await n.lakeHas('NSAD')).toBe(false)
    n.primeLake(keyOf({ sym: 'NSAD', tf: '5' }))
    expect(seen).toEqual([])
    await n.lakeHas('AAPL')
    n.primeLake(keyOf({ sym: 'AAPL', tf: '5' }))
    expect(seen.map((x) => x[0])).toEqual(['has', 'prime'])
  })
})
