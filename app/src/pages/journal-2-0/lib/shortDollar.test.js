import { describe, expect, it } from 'vitest'
import { shortDollar } from './shortDollar'

describe('shortDollar', () => {
  it.each([
    [0, '$0'], [118.62, '+$119'], [-235.81, '−$236'], [999.4, '+$999'], [999.6, '+$1K'], [5216.3, '+$5.2K'], [-1536.3, '−$1.5K'],
    [99960, '+$100K'], [250400, '+$250K'], [999499, '+$999K'], [999500, '+$1M'], [-2340000, '−$2.3M'], [null, '$0'], [NaN, '$0'],
  ])('%s reads %s', (v, text) => expect(shortDollar(v)).toBe(text))
})
