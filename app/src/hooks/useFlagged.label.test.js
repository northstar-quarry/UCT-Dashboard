// (owner 2026-12-27) The Flagged list is "Flagged List" everywhere — never "Flagged (<the member's name>)".
import { describe, it, expect } from 'vitest'
import { FLAGGED_LIST_LABEL, isAutoFlaggedName } from './flaggedLabel'

describe('the Flagged list name', () => {
  it('is "Flagged List"', () => expect(FLAGGED_LIST_LABEL).toBe('Flagged List'))
  it('treats every name the app made as no custom name, whoever it names', () => {
    for (const n of ['Flagged', 'Flagged List', 'Flagged (Blake Bracco)', 'Flagged (You)', 'flagged (someone else)', ' Flagged ']) {
      expect(isAutoFlaggedName(n), n).toBe(true)
    }
  })
  it('keeps a name the member chose', () => {
    for (const n of ['Swing ideas', 'Flagged setups', 'My flagged']) expect(isAutoFlaggedName(n), n).toBe(false)
  })
})
