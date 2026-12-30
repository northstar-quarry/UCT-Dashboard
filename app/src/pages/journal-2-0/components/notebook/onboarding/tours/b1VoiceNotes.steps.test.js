// P0.10: the voice-notes tour. "Voice note" is a row of the New note window. On a wide screen step 1 asks the member to
// open that window with the arrow beside "+ New" (`waitFor` the voice row); on a phone, where "+ New" is not drawn, the
// "…" of the Notebook carries "More ways to start a note", which opens the same window. The last steps point at the row,
// at every width. The anchors are railed generically by ../tourAnchors.test.js; the tiers by ../tourRegistry.test.js;
// this pins the tour's shape.
import { describe, it, expect } from 'vitest'
import { STEPS, COPY } from './b1VoiceNotes.steps'
import { stepsForScreen } from '../tourTiers'
import { MQ } from '../../../../../../styles/breakpoints'

const TAB = 'tabs/NotebookTab.jsx'
const PICKER = 'components/notebook/TemplatePicker.jsx'
const wide = stepsForScreen(STEPS, () => false)
const phone = stepsForScreen(STEPS, (q) => q === MQ.phone || q === MQ.tabletDown)
const inWindow = [{ anchor: 'new-note-voice', file: PICKER }, { anchor: 'new-note-voice', file: PICKER }]
const shape = (steps) => steps.map(({ anchor, file }) => ({ anchor, file }))

describe('voice-notes walks into the window it describes', () => {
  it('wide: step 1 points at the arrow beside "+ New" and waits for the voice row; later steps point at that row', () => {
    expect(wide[0]).toMatchObject({ anchor: 'templates', file: TAB, waitFor: 'new-note-voice' })
    expect(shape(wide.slice(1))).toEqual(inWindow)
  })

  it('phone: the "…", its "More ways to start a note" row, then the same voice row', () => {
    expect(phone[0]).toMatchObject({ anchor: 'styles-button', file: TAB, waitFor: 'new-from-template-phone' })
    expect(phone[1]).toMatchObject({ anchor: 'new-from-template-phone', file: TAB, waitFor: 'new-note-voice' })
    expect(shape(phone.slice(2))).toEqual(inWindow)
    expect(phone.map((s) => s.anchor)).not.toContain('templates')
    expect(wide.map((s) => s.anchor)).not.toContain('new-from-template-phone')   // CONTROL: the filter can say no
  })

  it('the words name the doors that are drawn on that screen', () => {
    expect(COPY.open.body).toMatch(/arrow next to \+ New/)
    expect(COPY['phone-open'].body).toMatch(/Options for the Notebook/)
    expect(COPY['phone-more'].body).toMatch(/More ways to start a note/)
  })

  it('stays inside the 3 to 6 step budget of a replayable tour', () => {
    expect(STEPS.length).toBeGreaterThanOrEqual(3)
    expect(STEPS.length).toBeLessThanOrEqual(6)
  })

  it('control: every step still has its copy', () => {
    for (const s of STEPS) expect(COPY[s.id]?.title, s.id).toBeTruthy()
  })
})
