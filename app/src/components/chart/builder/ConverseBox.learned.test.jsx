import { describe, expect, it } from 'vitest'
import { learnedLines } from './ConverseBox'

describe('learnedLines (learning loop P2)', () => {
  it('says each preference the door learned, in its own sentence', () => {
    expect(learnedLines({ learned: [{ question: 'average_kind', said: " I'll use Exponential (EMA) from now on. " }] }))
      .toEqual(["I'll use Exponential (EMA) from now on."])
  })
  it('says nothing when nothing was learned or the shape is wrong', () => {
    expect(learnedLines({})).toEqual([])
    expect(learnedLines(null)).toEqual([])
    expect(learnedLines({ learned: [{ said: 7 }, null, { said: '' }] })).toEqual([])
  })
})
