// withNumberMoved carries no regex lookbehind (Safari < 16.4 throws on one; see src/agent/agentNoLookbehindStrings.test.js).
// Each case below was checked to give the same output as the former `(?<![\d.])` version.
import { describe, it, expect } from 'vitest'
import { withNumberMoved } from './derivedName'

describe('withNumberMoved', () => {
  it.each([
    ['a number at the start', '50-Day MA', [50, 20], '20-Day MA'],
    ['the whole string', '50', [50, 20], '20'],
    ['at the end', 'SMA 50', [50, 20], 'SMA 20'],
    ['not after a digit', '150-Day', [50, 20], '150-Day'],
    ['not after a dot', 'x.50 and 50', [50, 20], 'x.50 and 20'],
    ['not before a digit', '500 and 50', [50, 20], '500 and 20'],
    ['not before a decimal part', '50.5 and 50.', [50, 20], '50.5 and 20.'],
    ['two occurrences one char apart', '50,50', [50, 20], '20,20'],
    ['two occurrences, spaced', '50 vs 50', [50, 20], '20 vs 20'],
    ['adjacent to letters', 'MA50x', [50, 20], 'MA20x'],
    ['a decimal moved', 'band 2.5x', [2.5, 3.5], 'band 3.5x'],
    ['a decimal inside a longer decimal', '12.5 and 2.5', [2.5, 3.5], '12.5 and 3.5'],
    ['a dotted from is literal, not any char', '2x5 and 2.5', [2.5, 3], '2x5 and 3'],
    ['an integer inside a decimal', '2.5x band', [2, 3], '2.5x band'],
    ['a number after a minus sign', 'x-50', [50, 20], 'x-20'],
    ['absent', 'no numbers', [50, 20], 'no numbers'],
  ])('%s', (_label, text, move, want) => {
    expect(withNumberMoved(text, move)).toBe(want)
  })

  it('leaves non-strings and a missing move alone', () => {
    expect(withNumberMoved(null, [50, 20])).toBeNull()
    expect(withNumberMoved('50-Day', null)).toBe('50-Day')
  })
})
