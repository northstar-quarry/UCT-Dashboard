// (2026-12-21, rig P5782 on sets m and n) THE FOLLOW-UP CHECK'S ONE SENTENCE STANDS ON ITS OWN IN THE DOCK.
// The dock takes UCT's count sentence out of a reply (`withoutCountLine`). The first cut of the follow-up check opened its
// sentence "Checked on the same bars for this change: ...", which the dock then showed with nothing before it. The door
// now says a changed part only when it is NOT working, in a sentence that names its own bars
// (`api/services/door_selfcheck_followup.py::changed_line`; `tests/test_door_selfcheck_followup.py` holds the same text).
import { describe, expect, it } from 'vitest'
import { dockPlain, withoutCountLine } from './dockText'

const COUNT = 'On the last 1500 daily bars, ending 11 Dec, `Buy` fired 4 times, most recently 3 Dec; `Sell` fired 5 times, most recently 1 Dec.'
const SILENT = 'On the last 1500 daily bars, ending 11 Dec, from this change: `Stop out` has not fired.'
const SAID = 'A red arrow now marks a stop-out.'
const OFFER = 'Want an alert on it?'
const shown = (said) => dockPlain({ kind: 'script-js', said, lines: [''], jsScript: { runs: true } }, { current: true, words: 'add a stop-out arrow' })

describe("the follow-up check's sentence in the dock", () => {
  it('is kept whole, with its bars, when the count sentence before it is taken out', () => {
    const text = withoutCountLine(`${SAID} ${COUNT} ${SILENT} ${OFFER}`)
    expect(text).toBe(`${SAID} ${SILENT} ${OFFER}`)
    const dock = shown(`${SAID} ${COUNT} ${SILENT} ${OFFER}`)
    expect(dock).toContain('On the last 1500 daily bars, ending 11 Dec, from this change: Stop out has not fired.')
    expect(dock).not.toMatch(/fired \d+ times|same bars|`/)
  })

  it('is kept when it is the only line of the check', () => {
    expect(withoutCountLine(`${SAID} ${SILENT}`)).toBe(`${SAID} ${SILENT}`)
  })

  it('CONTROL: a follow-up whose parts all work adds nothing, and the count sentence still goes', () => {
    expect(withoutCountLine(`${SAID} ${COUNT} ${OFFER}`)).toBe(`${SAID} ${OFFER}`)
    expect(shown(`${SAID} ${COUNT} ${OFFER}`)).not.toMatch(/On the last|bars/)
  })

  it('CONTROL: the count sentence that itself says a marker has not fired is kept as before', () => {
    const own = 'On the last 1500 daily bars, ending 11 Dec, `Stop out` has not fired; `Buy` fired 4 times, most recently 3 Dec.'
    expect(withoutCountLine(`${SAID} ${own} ${OFFER}`)).toBe(`${SAID} ${own} ${OFFER}`)
  })
})
