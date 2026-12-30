/** A code or a tag as words. */
import { describe, expect, it } from 'vitest'
import tagWords from './tagWords'

describe('tagWords', () => {
  it.each([
    ['early_exit', 'Early exit'], ['moved-stop', 'Moved stop'], ['fomo', 'FOMO'], ['chased the entry', 'Chased the entry'],
    ['Chased the entry', 'Chased the entry'], ['held below vwap', 'Held below VWAP'], ['A+ set-up', 'A+ set-up'], ['patient', 'Patient'], ['constructor', 'Constructor'],
  ])('%s is %s', (tag, words) => expect(tagWords(tag)).toBe(words))

  it('nothing is nothing', () => {
    for (const none of [null, undefined, '', '  ', '_']) expect(tagWords(none)).toBe('')
  })
})
