// (2026-11-29, the zero-shift trace 46325511210) the one-row ladder's fit memory: widths bucketed (the two double-buffer
// layers of one chart sit at 465 and 466 px and used to miss each other's entry, so a ladder started over from the full
// row), and kept per (chart, symbol, title mode) as well as per chart (a layer re-targeted to a symbol lands where it fitted).
import { describe, it, expect, beforeEach } from 'vitest'
import { __ladderFitsForTests, ladderWidthBucket } from './ChartPane'

const F = __ladderFitsForTests()
beforeEach(() => F.clear())

describe('the ladder fit memory', () => {
  it('a 1 px difference is the same width', () => {
    expect(ladderWidthBucket(465)).toBe(ladderWidthBucket(466))
    F.remember('c1', 466, 14, 'SPY', 'both')
    expect(F.at('c1', 465, 'SPY', 'both')).toBe(14)
    expect(F.at('c1', 470, 'SPY', 'both')).toBe(0)        // a real width change is not
  })
  it('per symbol and title mode, with the chart’s last fit as the fallback', () => {
    F.remember('c1', 466, 14, 'DXC', 'both')
    F.remember('c1', 466, 3, 'SPY', 'both')
    expect(F.at('c1', 466, 'DXC', 'both')).toBe(14)
    expect(F.at('c1', 466, 'SPY', 'both')).toBe(3)
    expect(F.at('c1', 466, 'NVDA', 'both')).toBe(3)         // never seen: the chart's newest fit
    expect(F.at('c1', 466, 'DXC', 'ticker')).toBe(3)        // another title mode is another row
  })
  it('a futile re-fit is remembered per (chart, content, width bucket)', () => {
    F.futile('c1', 'DXC|both|x|8', 466, 14)
    expect(F.futileAt('c1', 'DXC|both|x|8', 465)).toBe(14)
    expect(F.futileAt('c1', 'DXC|both|y|8', 466)).toBeUndefined()
    expect(F.futileAt('c1', 'DXC|both|x|8', 480)).toBeUndefined()
  })
})
