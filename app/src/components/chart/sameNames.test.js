// Same-named saved indicators are told apart (`sameNames.js`): by day, by minute, by order; a name of its own says nothing.
import { describe, it, expect } from 'vitest'
import { sameNameWords } from './sameNames'

const at = (iso) => Date.parse(iso) / 1000
const row = (def_id, name, created_at) => ({ def_id, created_at, definition: { meta: { name } } })

describe('sameNameWords', () => {
  it('two days: each says its day, in New York time, whatever the name\'s case', () => {
    expect(sameNameWords([row('a', 'Oops Reversal', at('2026-08-31T02:17:00Z')), row('b', 'oops reversal ', at('2026-09-04T15:00:00Z')),
      row('c', 'Flat Base', at('2026-09-04T15:00:00Z'))])).toEqual({ a: 'saved Aug 30, 2026', b: 'saved Sep 4, 2026' })
  })
  it('one day: the minute is added to both', () => {
    expect(sameNameWords([row('a', 'X', at('2026-08-30T14:05:00Z')), row('b', 'X', at('2026-08-30T20:17:00Z'))]))
      .toEqual({ a: 'saved Aug 30, 2026 10:05', b: 'saved Aug 30, 2026 16:17' })
  })
  it('one minute, or no date: their order', () => {
    const t = at('2026-08-30T14:05:00Z')
    expect(sameNameWords([row('a', 'X', t), row('b', 'X', t)])).toEqual({ a: '1 of 2', b: '2 of 2' })
    expect(sameNameWords([row('a', 'X', t), row('b', 'X', undefined)])).toEqual({ a: '1 of 2', b: '2 of 2' })
  })
  it('nothing for no rows, or rows with no name', () => {
    for (const v of [null, undefined, [], [row('a', '', 1), row('b', '', 2)]]) expect(sameNameWords(v)).toEqual({})
  })
})
