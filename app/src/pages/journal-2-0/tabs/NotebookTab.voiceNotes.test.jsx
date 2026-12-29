// Wave 11 lane 11A — "Voice note" in the Notebook's New note window: the real NotebookTab
// with only the network faked (a11y/fixtures.jsx). One row; where the sound comes from (the
// microphone, a file, a Desk session) is the first choice of the window it opens.
//
// ⛔ THE GATE IS RAILED ON THE RENDERED DOM: "flag off ⇒ absent" means no button a
// member could press is in the document. Each absent case carries a control that
// the window itself rendered (its blank note), so absence is never vacuous.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AUTH, installFetch, latchWave8Flags, Providers } from '../a11y/fixtures'
import { __resetNotebookFlags } from '../lib/offline/notebookFlags'
import NotebookTab from './NotebookTab'
import { pressToolbar } from './__tests__/toolbarDoors'
import { choicesOf, choose, chosen } from './__tests__/menuDoors'

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })

beforeEach(() => {
  installFetch([[/^\/api\/j2\/voice-notes\/status$/, { cap: { usedSeconds: 0, capSeconds: 3600, remainingSeconds: 3600, unlimited: false } }]])
})
afterEach(() => { cleanup(); __resetNotebookFlags() })

async function openNewNoteSheet(auth = AUTH) {
  render(<Providers auth={auth} route="/journal/notebook?view=all"><NotebookTab /></Providers>)
  await settle()
  pressToolbar('Templates')
  const sheet = await screen.findByRole('dialog', { name: 'New note' })
  // control: the sheet's own gallery is there, so an absent row is really absent
  // Task 7.4: the sheet's picker is a lazy chunk, so the control waits for it
  expect((await within(sheet).findAllByText('Blank note', {}, { timeout: 10000 })).length).toBeGreaterThan(0)
  return sheet
}

describe('Voice note — who sees it', () => {
  it('nobody while no flag has latched', async () => {
    __resetNotebookFlags()
    const sheet = await openNewNoteSheet()
    expect(within(sheet).queryByRole('button', { name: /Voice note/ })).toBeNull()
  })

  it('nobody while the gate is latched OFF (every other flag on)', async () => {
    latchWave8Flags(true, { notebook_voice_notes_enabled: false })
    const sheet = await openNewNoteSheet()
    expect(within(sheet).queryByRole('button', { name: /Voice note/ })).toBeNull()
  })

  it('not a free member, gate on', async () => {
    latchWave8Flags(true, { notebook_voice_notes_enabled: true })
    const sheet = await openNewNoteSheet({ ...AUTH, isPaid: false, plan: 'free' })
    expect(within(sheet).queryByRole('button', { name: /Voice note/ })).toBeNull()
  })

  it('a paid member with the gate on: one row, and no second one for a file or a Desk session', async () => {
    latchWave8Flags(true, { notebook_voice_notes_enabled: true })
    const sheet = await openNewNoteSheet()
    expect(within(sheet).getAllByRole('button', { name: /voice|audio|recording|desk/i })).toEqual([
      within(sheet).getByRole('button', { name: 'Voice note' })])
  })

  it('it opens the voice-note window, which offers all three sources; "a file" is its upload step', async () => {
    latchWave8Flags(true, { notebook_voice_notes_enabled: true })
    const sheet = await openNewNoteSheet()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Voice note' }))
    const dialog = await screen.findByRole('dialog', { name: 'Voice note' })
    expect(screen.queryByRole('dialog', { name: 'New note' })).toBeNull()
    expect(choicesOf('From', within(dialog))).toEqual(['Your microphone', 'An audio file', 'A Desk session'])
    choose('From', 'An audio file', within(dialog))
    expect(chosen('From', within(dialog))).toBe('An audio file')
    expect(within(dialog).getByLabelText('Choose an audio file')).toBeInTheDocument()
  })
})
