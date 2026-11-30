// (2026-11-29, the zero-shift trace 46325511210) the one-row ladder's fit memory: widths bucketed (the two double-buffer
// layers of one chart sit at 465 and 466 px and used to miss each other's entry, so a ladder started over from the full
// row), and kept per (chart, symbol, title mode) as well as per chart (a layer re-targeted to a symbol lands where it fitted).
import { describe, it, expect, beforeEach } from 'vitest'
import { __ladderFitsForTests, ladderClipSig, ladderLabelKeyOf, ladderWidthBucket, reserveNameFor } from './ChartPane'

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
  })  // (review of #3350, A1) only the START memory is bucketed: a clip answer is per EXACT width
  it('a fits answer cached at 466 px is never the answer for 465 (the row may clip by 1 px there: it is read)', () => {
    expect(ladderClipSig(466, 14, 'DXC', 'DXC', 'r', 't')).not.toBe(ladderClipSig(465, 14, 'DXC', 'DXC', 'r', 't'))
    expect(F.at('c1', 465)).toBe(0)
  })
  // (review of #3350, A2) the label re-fits where the mode shows a name and its room is not reserved
  it('the content key holds the label in company and both modes unless the name room is reserved; never in ticker mode', () => {
    expect(ladderLabelKeyOf('company', false, 'DXC Technology')).toBe('DXC Technology')
    expect(ladderLabelKeyOf('both', false, 'DXC (DXC Technology)')).toBe('DXC (DXC Technology)')
    expect(ladderLabelKeyOf('company', true, 'DXC Technology')).toBe('')
    expect(ladderLabelKeyOf('ticker', false, 'DXC')).toBe('')
  })  // (review of #3350, B1) no name room where no name is shown: the ticker levels and the title collapse
  it('the name room only where the label shows the name', () => {
    expect(reserveNameFor(true, false, false, 'both')).toBe('both')
    expect(reserveNameFor(true, false, false, 'company')).toBe('whole')
    expect(reserveNameFor(true, true, false, 'both')).toBe(false)       // level >= 2: the ticker alone
    expect(reserveNameFor(true, false, true, 'company')).toBe(false)    // collapsed title
    expect(reserveNameFor(false, false, false, 'both')).toBe(false)     // the name was known
  })
})

describe('(review of #3350, M1) a proved fit', () => {
  it('is per (chart, symbol, mode) and width bucket; a later unproved settle at the same level keeps it', () => {
    F.remember('c1', 466, 2, 'SPY', 'both', true)
    expect(F.provedAt('c1', 465, 'SPY', 'both')).toBe(true)
    expect(F.provedAt('c1', 480, 'SPY', 'both')).toBe(false)
    expect(F.provedAt('c1', 466, 'QQQ', 'both')).toBe(false)     // the chart fallback is never a proof for another symbol
    F.remember('c1', 466, 2, 'SPY', 'both', false)
    expect(F.provedAt('c1', 466, 'SPY', 'both')).toBe(true)
    F.remember('c1', 466, 1, 'SPY', 'both', false)               // another level, unproved: the proof is gone
    expect(F.provedAt('c1', 466, 'SPY', 'both')).toBe(false)
  })
})
