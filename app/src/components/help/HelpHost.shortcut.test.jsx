// The report shortcut against the REAL registry (pages/command/shortcutRegistry.js, read only here).
// HelpHost.test.jsx stands a stub in for the registry, so it proves what the host does with the chord and nothing
// about the chord itself: that it is declared, that nothing else in the app answers the same keys, and that a real
// keydown on the window reaches the host. This file is that proof, with the real panel behind it.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ACKNOWLEDGED_OVERLAPS, SHORTCUTS, chordMatches, findShortcutConflicts, registerShortcuts, shortcutById,
} from '../../pages/command/shortcutRegistry'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import HelpHost from './HelpHost'
import { resetDrafts } from './reportDraft'
import { restoreWindow, wide } from './testing/reportWindow'

vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'm1' } }) }))
vi.mock('../../hooks/useSupportUnread', () => ({ default: () => 0 }))
vi.mock('./HelpMenu', () => ({ default: () => null }))

const ID = 'help.report'
/** Ctrl+Shift+U as a browser sends it: the key is upper-case because Shift is down, the code is the physical key. */
const chord = (init = {}) => ({ key: 'U', code: 'KeyU', ctrlKey: true, shiftKey: true, ...init })
const press = (init) => fireEvent.keyDown(document.activeElement || document.body, chord(init))

function mount() {
  return render(
    <MemoryRouter initialEntries={['/charts']}>
      <button>a button of the page</button>
      <input aria-label="Symbol search" />
      <HelpHost />
    </MemoryRouter>,
  )
}
const pageButton = () => screen.getByText('a button of the page')
const box = () => screen.findByRole('textbox', { name: 'What went wrong?' })

beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  wide()
  globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 }))
})
afterEach(() => {
  cleanup()
  restoreWindow()
  vi.restoreAllMocks()
})

describe('⛔ the chord is declared, and it is free', () => {
  it('help.report is Ctrl or Cmd, Shift, U: by the physical key, from a text field too, and not on auto-repeat', () => {
    const d = shortcutById(ID)
    expect(d).not.toBeNull()
    expect(d.chord).toEqual({ code: 'KeyU', mod: 'platform', shift: true })
    expect(d).toMatchObject({ target: 'window', type: 'keydown', inEditable: true, repeat: false })
    expect(SHORTCUTS.filter((s) => s.id === ID)).toHaveLength(1)
  })

  it('Ctrl+Shift+U on Windows and Cmd+Shift+U on a Mac, and not the other way round', () => {
    const { chord: c } = shortcutById(ID)
    expect(chordMatches(c, chord(), { isMac: false })).toBe(true)
    expect(chordMatches(c, chord({ ctrlKey: false, metaKey: true }), { isMac: true })).toBe(true)
    expect(chordMatches(c, chord({ ctrlKey: false, metaKey: true }), { isMac: false })).toBe(false)
    expect(chordMatches(c, chord(), { isMac: true })).toBe(false)
    expect(chordMatches(c, chord({ shiftKey: false }), { isMac: false })).toBe(false)
    expect(chordMatches(c, chord({ code: 'KeyI', key: 'I' }), { isMac: false })).toBe(false)
  })

  it('no other shortcut of the app answers the same keys: not one overlap, acknowledged or not', () => {
    const all = findShortcutConflicts(SHORTCUTS)
    expect(all.length).toBeGreaterThan(0)            // CONTROL: the finder does find the app's known overlaps
    expect(all.filter((c) => c.ids.includes(ID))).toEqual([])
    expect(ACKNOWLEDGED_OVERLAPS.filter((o) => o.ids.includes(ID))).toEqual([])
  })

  it('CONTROL: the finder would name it if another shortcut took the chord', () => {
    const thief = { ...shortcutById(ID), id: 'someone.else' }
    const found = findShortcutConflicts([...SHORTCUTS, thief]).filter((c) => c.ids.includes(ID))
    expect(found.map((c) => c.ids)).toEqual([[ID, 'someone.else']])
  })

  it('the host is its one owner: while it is mounted nobody else can bind it, and it lets go when it unmounts', () => {
    const { unmount } = mount()
    expect(() => registerShortcuts({ 'help.report': () => {} })).toThrow(/already bound/)
    unmount()
    let off
    expect(() => { off = registerShortcuts({ 'help.report': () => {} }) }).not.toThrow()
    off()
  })
})

describe('a real key press on the window', () => {
  it('opens Report a problem, with focus in its text box, and the browser\'s own use of the chord is stopped', async () => {
    mount()
    pageButton().focus()
    const notPrevented = press()
    expect(notPrevented).toBe(false)
    expect(await screen.findByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
    const words = await box()
    await waitFor(() => expect(document.activeElement).toBe(words))
  })

  it('it fires from inside a text field of the page too', async () => {
    mount()
    screen.getByLabelText('Symbol search').focus()
    press()
    expect(await screen.findByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
  })

  it('a held chord (auto-repeat) does nothing: it neither opens the panel nor closes an open one', async () => {
    mount()
    pageButton().focus()
    press({ repeat: true })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('dialog')).toBeNull()
    press()
    const words = await box()
    await waitFor(() => expect(document.activeElement).toBe(words))
    press({ repeat: true })
    expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
  })

  it('other keys are not its: U alone, Ctrl+U, Ctrl+Shift+I', async () => {
    mount()
    pageButton().focus()
    press({ ctrlKey: false, shiftKey: false, key: 'u' })
    press({ shiftKey: false, key: 'u' })
    press({ code: 'KeyI', key: 'I' })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('⛔ panel open, focus elsewhere in the page: the chord brings focus to the text box and the panel stays; pressed there, it closes', async () => {
    mount()
    const opener = pageButton()
    opener.focus()
    press()
    const words = await box()
    await waitFor(() => expect(document.activeElement).toBe(words))
    fireEvent.change(words, { target: { value: 'half a thought' } })

    const search = screen.getByLabelText('Symbol search')
    search.focus()                                    // the card leaves the page live
    press()
    expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
    expect(document.activeElement).toBe(words)
    expect(words.value).toBe('half a thought')

    press()                                           // focus is inside now
    expect(screen.queryByRole('dialog')).toBeNull()
    // focus went down with the card: it goes back to where the report was opened from
    expect(document.activeElement).toBe(opener)
  })

  it('on a Mac it is Cmd, and Ctrl is left alone', async () => {
    const platform = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    try {
      mount()
      pageButton().focus()
      press()                                         // Ctrl+Shift+U
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByRole('dialog')).toBeNull()
      press({ ctrlKey: false, metaKey: true })
      expect(await screen.findByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
    } finally { platform.mockRestore() }
  })
})
