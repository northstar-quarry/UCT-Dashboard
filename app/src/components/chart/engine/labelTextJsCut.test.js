// ⭐⭐ (2026-12-13, set d multi_timeframe-D005 / session_seasonal-D005) A JAVASCRIPT INDICATOR'S NAME IS SHOWN WHOLE.
//
// The JavaScript lane stored `meta.shortName` as the name's first 20 characters, and the legend showed that cut:
// "Daily floor pivot + 15m 9 EMA" read "Daily floor pivot +", "Quarter first 5 vs last 5 days" read "Quarter first 5 vs l".
// Held here: a stored 20-character cut is recognised as a cut (the legend shows the whole name), a new build stores
// the same chip cut the formula lane stores, and a short label of the member's own is never replaced.
import { describe, it, expect } from 'vitest'
import { isChipCut, untruncatedLabel, chipName, JS_SHORT_NAME_CUT } from './labelText'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'

const def = (name, shortName) => ({ meta: { name, shortName } })

describe('a JavaScript indicator name in the legend', () => {
  it('⭐⭐ a stored 20-character cut shows the whole name', () => {
    for (const name of ['Daily floor pivot + 15m 9 EMA', 'Quarter first 5 vs last 5 days']) {
      const stored = name.slice(0, JS_SHORT_NAME_CUT)
      expect(isChipCut(name, stored)).toBe(true)
      expect(untruncatedLabel(def(name, stored), stored)).toBe(name)
    }
  })

  it('⭐ a new build stores the chip cut, which the legend also undoes', () => {
    const d = definitionFromScript({ source: 'x', name: 'Daily floor pivot + 15m 9 EMA' },
      { name: 'Daily floor pivot + 15m 9 EMA', inputs: {}, outputs: { v: { type: 'line' } } }, { id: 'u_name' })
    expect(d.meta.shortName).toBe(chipName('Daily floor pivot + 15m 9 EMA'))
    expect(untruncatedLabel(d, d.meta.shortName)).toBe('Daily floor pivot + 15m 9 EMA')
  })

  it('CONTROL: a label that is not a cut of the name is kept', () => {
    expect(isChipCut('Daily floor pivot + 15m 9 EMA', 'Pivots')).toBe(false)
    expect(isChipCut('Daily floor pivot + 15m 9 EMA', 'Daily floor pivot + 15m 9 EMA')).toBe(false)
    expect(isChipCut('Short name', 'Short name')).toBe(false)
    // a 20-character prefix of a name only 20 long is the whole name, not a cut
    expect(isChipCut('Exactly twenty chars', 'Exactly twenty chars')).toBe(false)
  })
})
