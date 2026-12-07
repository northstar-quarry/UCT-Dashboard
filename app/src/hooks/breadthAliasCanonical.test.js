// ⛔⛔ (2026-12-06, owner on production: USAD / NSAD charts blank, UCTAD fine) A CHART FETCHES A BREADTH SERIES BY ITS
// CANONICAL ID. The bare A/D aliases (`USAD`, `NSAD`, `NYAD`) went to the stock-bars tier at the edge and came back
// `bars: []`. The edge-side backstop is pinned by tests/test_breadth_ad_edge_routing.py.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { canonicalBreadthSymbol } from './useBreadthSymbols'

const US_NA = { symbol: 'US:NA', universe: 'us', display_symbol: 'USAD' }
const UCTNA = { symbol: 'UCTNA', universe: 'uct', display_symbol: 'UCTAD' }

describe('canonicalBreadthSymbol', () => {
  it('turns a conventional A/D alias into the canonical id', () => {
    expect(canonicalBreadthSymbol('USAD', US_NA)).toBe('US:NA')
    expect(canonicalBreadthSymbol('usad', US_NA)).toBe('US:NA')
    expect(canonicalBreadthSymbol('$USAD', US_NA)).toBe('US:NA')
    expect(canonicalBreadthSymbol('UCTAD', UCTNA)).toBe('UCTNA')
  })

  it('leaves the canonical id, a stock and an unknown symbol exactly as given', () => {
    expect(canonicalBreadthSymbol('US:NA', US_NA)).toBe('US:NA')
    expect(canonicalBreadthSymbol('AAPL', null)).toBe('AAPL')
    expect(canonicalBreadthSymbol('USAD', null)).toBe('USAD')      // registry not loaded yet
    expect(canonicalBreadthSymbol('', US_NA)).toBe('')
    expect(canonicalBreadthSymbol(null, US_NA)).toBe(null)
  })
})

describe('ChartPane keys its chart on the canonical id (wiring)', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'src/components/chart/pane/ChartPane.jsx'), 'utf8')

  it('takes the host symbol as hostSym and derives chartSym through canonicalBreadthSymbol', () => {
    expect(src).toMatch(/\bsym:\s*hostSym\b/)
    expect(src).toMatch(/const chartSym = canonicalBreadthSymbol\(hostSym, breadth\.get\(hostSym\)\)/)
  })

  it('reads hostSym nowhere else: every reader sees the canonical id', () => {
    const uses = src.match(/\bhostSym\b/g) || []
    expect(uses.length).toBe(3)        // the prop, and the one derivation (twice)
  })
})
