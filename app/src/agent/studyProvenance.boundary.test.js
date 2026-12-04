// studyProvenance's study-value reader (studyTokenMatcher, used by redactStudyContext): the BOUNDARIES it reads a value at.
// It replaced a `(?<![A-Za-z0-9.-])` lookbehind (iOS 16 floor, agentNoLookbehindStrings) with a boundary checked in code; these
// cases pin that the reading is the lookbehind's own: a value at the string start, after a space / comma / "$", never inside
// "XZQD", "Z.ZQD" or "A-ZQD", dotted tickers (BRK.B, its "." literal), ISO date-times and the date words.
// (Synthetic tickers and a fixed past date only; the same table was checked against the old lookbehind regex in node.)
import { describe, it, expect } from 'vitest'
import { studyTokenMatcher, dateTextForms } from './studyProvenance'

// CASES-START
const CASES = [
  // [words, input, expected with each value replaced by '#']
  [['ZQD'], 'ZQD', '#'],
  [['ZQD'], 'ZQD up', '# up'],
  [['ZQD'], 'saw ZQD', 'saw #'],
  [['ZQD'], 'a,ZQD', 'a,#'],
  [['ZQD'], 'a, ZQD', 'a, #'],
  [['ZQD'], '$ZQD', '$#'],
  [['ZQD'], '(ZQD)', '(#)'],
  [['ZQD'], 'XZQD', 'XZQD'],
  [['ZQD'], 'Z.ZQD', 'Z.ZQD'],
  [['ZQD'], 'A-ZQD', 'A-ZQD'],
  [['ZQD'], '1ZQD', '1ZQD'],
  [['ZQD'], 'ZQDX', 'ZQDX'],
  [['ZQD'], 'ZQD-1', 'ZQD-1'],
  [['ZQD'], 'ZQD.', '#.'],
  [['ZQD'], 'ZQD ZQD,ZQD', '# #,#'],
  [['ZQD'], 'XZQD ZQD', 'XZQD #'],
  [['ZQD'], 'zqd', 'zqd'],
  [['BRK.B'], 'BRK.B', '#'],
  [['BRK.B'], 'BRK.B rose', '# rose'],
  [['BRK.B'], '$BRK.B,', '$#,'],
  [['BRK.B'], 'BRKXB', 'BRKXB'],
  [['BRK.B'], 'XBRK.B', 'XBRK.B'],
  [['BRK.B'], 'A.BRK.B', 'A.BRK.B'],
  [['BRK.B'], 'BRK.BX', 'BRK.BX'],
  [['BRK.B', 'ZQD'], 'BRK.B,ZQD', '#,#'],
  [['BRK', 'BRK.B'], 'BRK.B and BRK', '# and #'],
  // a rejected start resumes ONE char later (where a failed lookbehind resumes): no shorter value is read mid-word
  [['AB', 'B'], '-AB B', '-AB #'],
  [['AB', 'B'], 'XAB', 'XAB'],
  [['AB', 'B'], 'AB', '#'],
  // the ISO day, alone and as the head of an ISO date-time; its date words
  ['ISO', '2004-05-10', '#'],
  ['ISO', 'on 2004-05-10.', 'on #.'],
  ['ISO', 'at 2004-05-10T00:00:00.000Z', 'at #'],
  ['ISO', '2004-05-10T00:00:00+00:00 close', '# close'],
  ['ISO', 'X2004-05-10', 'X2004-05-10'],
  ['ISO', '12004-05-10', '12004-05-10'],
  ['ISO', '2004-05-101', '2004-05-101'],
  ['ISO', 'May 10, 2004 and Mon, May 10', '# and #'],
  // (AUDIT-1 P2) a longer value refused at its start: the search resumes ONE char later, so a shorter value inside it is still read
  [['Mon, Jan 5, 2026', 'Jan 5, 2026'], 'XMon, Jan 5, 2026', 'XMon, #'],
  [['Mon, Jan 5, 2026', 'Jan 5, 2026'], 'on Mon, Jan 5, 2026', 'on #'],
  [['Mon, Jan 5, 2026', 'Jan 5, 2026'], 'XJan 5, 2026', 'XJan 5, 2026'],
]
// CASES-END

const ISO_DAY = '2004-05-10'
const matcherFor = (words) => (words === 'ISO' ? studyTokenMatcher(dateTextForms(ISO_DAY), new Set([ISO_DAY])) : studyTokenMatcher(words))

describe('studyTokenMatcher: the boundaries a study value is read at (no lookbehind, same reading)', () => {
  it.each(CASES)('%j in %j → %j', (words, input, expected) => {
    const m = matcherFor(words)
    expect(m.replace(input, '#')).toBe(expected)
    expect(m.hits(input)).toBe(expected !== input)
    // repeatable: no state carried between calls
    expect(m.replace(input, '#')).toBe(expected)
    expect(m.hits(input)).toBe(expected !== input)
  })
  it('the mark is taken literally', () => {
    expect(studyTokenMatcher(['ZQD']).replace('ZQD', '$& $1 $$')).toBe('$& $1 $$')
  })
})
