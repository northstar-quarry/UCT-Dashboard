// (2026-12-28) Which names a program may list in `data: [ ]`, and what is said of one that is not one.
import { describe, it, expect } from 'vitest'
import { isScriptDataRead, unknownDataReads, nearDataReads, unknownDataSentence, UNKNOWN_DATA_GUARD } from './scriptDataNames.js'
import { scriptDataReadsOf } from '../otherSymbols.js'
import { FORMULA_DATA_READS } from '../ast/parse.js'
import { REGISTRY_CODES } from '../dataRegistry.js'

describe('isScriptDataRead', () => {
  it('holds for a vocabulary read, in any case, and for the member\'s own series', () => {
    expect(isScriptDataRead('SCR:RS_RATING_3M')).toBe(true)
    expect(isScriptDataRead(' scr:rs_rating_3m ')).toBe(true)
    expect(isScriptDataRead('MY:OWN_ENTRIES')).toBe(true)
  })
  it('⛔ does not hold for a name the vocabulary does not carry', () => {
    expect(isScriptDataRead('SCR:RS_RATING')).toBe(false)
    expect(isScriptDataRead('')).toBe(false)
    expect(isScriptDataRead(null)).toBe(false)
  })
  it('⭐ is the chart\'s own rule: the chart keeps exactly the names it passes', () => {
    const def = { compute: { kind: 'script', data: ['SCR:RS_RATING', 'SCR:RS_RATING_3M', 'NOPE:X'] } }
    expect(scriptDataReadsOf(def)).toEqual(['SCR:RS_RATING_3M'])
    expect(unknownDataReads(def.compute.data)).toEqual(['SCR:RS_RATING', 'NOPE:X'])
  })
  it('every name of the vocabulary passes (none is refused by its own check)', () => {
    expect(Object.keys(FORMULA_DATA_READS).filter((t) => !isScriptDataRead(t))).toEqual([])
  })
})

describe('unknownDataReads', () => {
  it('names each unknown once, as typed, and nothing else', () => {
    expect(unknownDataReads(['SCR:RS_RATING', ' SCR:RS_RATING ', 'SCR:RS_RATING_1M', 7, ''])).toEqual(['SCR:RS_RATING'])
    expect(unknownDataReads(null)).toEqual([])
  })
})

describe('nearDataReads', () => {
  it('⭐ THE CASE: a name one part short is answered with the names that begin as it does', () => {
    expect(nearDataReads('SCR:RS_RATING')).toEqual(['SCR:RS_RATING_1M', 'SCR:RS_RATING_3M', 'SCR:RS_RATING_6M', 'SCR:RS_RATING_9M'])
  })
  it('a misspelt name is answered from its own family, by the words it shares', () => {
    const near = nearDataReads('SCR:SHORT_FLOAT')
    expect(near).toContain('SCR:SHORT_FLOAT_PCT')
    expect(near.every((n) => n.startsWith('SCR:'))).toBe(true)
  })
  it('⛔ a typed family is never answered with another family\'s names, and nothing near is nothing', () => {
    expect(nearDataReads('ZZZ:RATING')).toEqual([])
    expect(nearDataReads('')).toEqual([])
  })
  it('answers only names the vocabulary holds, at most the limit', () => {
    const near = nearDataReads('SCR:RATING', 3)
    expect(near.length).toBeGreaterThan(0)
    expect(near.length).toBeLessThanOrEqual(3)
    for (const n of near) expect(Object.prototype.hasOwnProperty.call(FORMULA_DATA_READS, n)).toBe(true)
  })
})

describe('unknownDataSentence', () => {
  it('names the read, the nearest names, and where every read is listed', () => {
    const s = unknownDataSentence(['SCR:RS_RATING'])
    expect(s).toContain('`SCR:RS_RATING` is not a UCT data read')
    expect(s).toContain('SCR:RS_RATING_3M')
    expect(s).toContain('What a program can use')
  })
  it('says a name with nothing near plainly, and counts the rest past three', () => {
    expect(unknownDataSentence(['ZZZ:Q'])).toContain('`ZZZ:Q` is not a UCT data read.')
    expect(unknownDataSentence(['ZZZ:A', 'ZZZ:B', 'ZZZ:C', 'ZZZ:D', 'ZZZ:E'])).toContain('and 2 more')
  })
  it('its guard is the registry\'s own code for an unknown read', () => {
    expect(UNKNOWN_DATA_GUARD).toBe(REGISTRY_CODES.UNKNOWN_READ)
  })
})
