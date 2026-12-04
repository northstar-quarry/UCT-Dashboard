// EXCLUDE-SYMBOL reader (chartRail.symbolsSetAside), AUDIT-1 #3802 E9: a word that names a CHART ("AMD's chart", "the AMD charts",
// "the AMD one") is #988's excluded chart, never a symbol set aside; the same ticker as a bare item ("not AMD") IS set aside.
// Pure; made-up / plain tickers only.
import { describe, it, expect } from 'vitest'
import { symbolsSetAside } from './chartRail'

const aside = (t) => [...symbolsSetAside(t)].sort()

describe('symbolsSetAside: a chart named by its ticker is not a symbol set aside (E9)', () => {
  it.each([
    ["not AMD's chart"],
    ['not AMD’s chart'],
    ['except AMD charts please'],
    ['every chart except AMD chart'],
    ['all but ZQD panels'],
  ])('%j sets no symbol aside', (t) => {
    expect(aside(t)).toEqual([])
  })
  it.each([
    ['not AMD', ['AMD']],
    ['chart all except ZQD, ZQF', ['ZQD', 'ZQF']],
    ['make it SPY, not ZQD', ['ZQD']],
  ])('control: %j sets %j aside', (t, want) => {
    expect(aside(t)).toEqual(want)
  })
})
