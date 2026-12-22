import { describe, expect, it } from 'vitest'
import { foldReply, partsOf, referentOf } from './foldReply'

// ⭐⭐ (2026-12-21, set m ask M024) "All these numbers ... can be changed" was in view while the numbers it speaks of stood
// under "More about this", two sentences back: the sentence between them was shown, so the nearest-sentence rule saw nothing.
const squeeze = (s) => s.replace(/\s+/g, '')
const opens = 'This is a trend checklist in its own pane: a histogram counts how many of its seven conditions each bar passes, green when every one of them passes and grey otherwise, with a dashed guide across the top. '
const list = 'The conditions: close above the 150 and 200 averages, 150 above 200, the 200 higher than 21 bars ago, 50 above both, close above the 50, close at least 30% above the 252-bar low and within 25% of the 252-bar high, each of them judged on the close of the bar and on nothing inside the bar. '
const between = 'The strength ranking condition is left out. '
const points = 'All these numbers and both colours can be changed in the settings. '
const asks = 'Want triangles under the candles on the first day every condition passes? '
const padding = 'A wide spread between the three averages reads as a mature move, and a narrow one as a move that has only just begun to stretch. '

const shownIn = (r, s) => squeeze(r.text).includes(squeeze(s))
const whole = (r, reply) => expect(squeeze(r.text + r.more)).toHaveLength(squeeze(reply).length)

describe('a shown sentence that points at a list keeps the list in view', () => {
  it('the list stands two sentences back, and there is room: both are shown', () => {
    const reply = opens + list + between + points + asks + 'The ranking can be added as an eighth condition: ask for it.'
    const r = foldReply(reply)
    expect(shownIn(r, points)).toBe(true)
    expect(shownIn(r, list)).toBe(true)
    whole(r, reply)
  })
  it.each(['lengths', 'periods', 'percentages', 'values', 'thresholds'])('"All these %s ..." points the same way', (noun) => {
    const reply = opens + list + between + `All these ${noun} are adjustable. ` + asks + padding
    const r = foldReply(reply)
    expect(shownIn(r, `All these ${noun} are adjustable.`)).toBe(shownIn(r, list))
    whole(r, reply)
  })
  it('there is no room for the list: the pointing sentence is folded with it, never shown alone', () => {
    const longList = list.replace('. ', ', each of them measured on closes of 1 session and never on the 2 or 3 intraday bars inside it, and each one judged again on every new bar of the 5,000 the chart holds, so a rule that passed on bar 100 may fail on bar 101 and pass once more on bar 102 without any of the others moving, which is why the count can step down and up again inside one week. ')
    expect(longList.length).toBeGreaterThan(600)                                       // (longer than the room left beside what is shown)
    const reply = opens + longList + between + points + asks
    const r = foldReply(reply)
    expect(r.more).not.toBe('')
    expect(shownIn(r, longList)).toBe(false)
    expect(shownIn(r, points)).toBe(false)
    expect(squeeze(r.more)).toContain(squeeze(points))
    whole(r, reply)
  })
  it('⛔ CONTROL: the list is already in view, so nothing moves', () => {
    const reply = opens + between + list + points + asks + padding.repeat(3)
    const parts = partsOf(reply.trim())
    const at = parts.findIndex((s) => s.startsWith('All these'))
    expect(referentOf(parts, at)).toBe(at - 1)
    const r = foldReply(reply)
    expect(shownIn(r, list)).toBe(shownIn(r, points))
    whole(r, reply)
  })
  it('⛔ CONTROL: a sentence that points at nothing listed is no pointer', () => {
    const parts = partsOf(`${opens}${between}${points}${asks}`)
    expect(referentOf(parts, 2)).toBe(-1)                                              // no earlier sentence lists numbers
    for (const s of ['All seven rules must pass on the same bar.', 'All these bars are shaded green.', 'All those markers sit under the candles.', 'The settings hold all these numbers.', 'It draws all these levels as dotted lines.', 'All bars are counted.']) {
      expect(referentOf([list, between, s], 2), s).toBe(-1)
    }
  })
  it('⛔ CONTROL: a list further back than four sentences is not chased', () => {
    const far = [list, padding, padding, padding, padding, points]
    expect(referentOf(far, 5)).toBe(-1)
    expect(referentOf(far.slice(1), 4)).toBe(-1)
    expect(referentOf([list, padding, padding, padding, points], 4)).toBe(0)
  })
  it('⛔ CONTROL: a reply with no such sentence folds exactly as it did', () => {
    const reply = opens + list + between + 'Both colours can be changed in the settings. ' + asks + 'The ranking can be added as an eighth condition: ask for it.'
    const r = foldReply(reply)
    expect(shownIn(r, list)).toBe(false)                                               // the list is folded, as before
    expect(shownIn(r, between)).toBe(true)
    whole(r, reply)
  })
})
