// The window of keyboard shortcuts: only keys that work, in the words of the member's own keyboard, a chord told from a sequence, the
// notes' keys first on the Notebook, and a window that keeps the keyboard and gives it back (components/mobile/Sheet.jsx does that part).
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ShortcutCheatSheet from './ShortcutCheatSheet'
import { SHORTCUTS } from '../../../components/chart/keyboardShortcuts'
import { HOTKEY_ROUTES } from '../JournalLayout'
import { pageSection } from '../lib/shortcutPage'

const setPlatform = (value) => Object.defineProperty(navigator, 'platform', { value, configurable: true })
afterEach(() => { delete navigator.platform })
const show = (props) => render(<ShortcutCheatSheet open onClose={vi.fn()} {...props} />)
const heads = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
const group = (title) => screen.getByRole('heading', { level: 3, name: title }).closest('section')
/** What stands beside a label: "Ctrl + Shift + H". */
const keys = (title, label) => within(group(title)).getByText(label).closest('li').textContent.slice(label.length)

describe('what it lists', () => {
  it('nothing while it is closed', () => {
    show({ open: false })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('five groups; the keys that work everywhere first', () => {
    show()
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument()
    expect(heads()).toEqual(['Go to', 'Anywhere', 'Writing a note', 'A list of notes', 'The graph of notes'])
  })
  it('on the Notebook the notes’ keys come first, and every group is still there', () => {
    show({ page: pageSection('/journal/notebook') })
    expect(heads()).toEqual(['Writing a note', 'A list of notes', 'The graph of notes', 'Go to', 'Anywhere'])
  })
  it.each(['/journal', '/journal/trades', '/journal/calendar', '/journal-2-0/trade/1', undefined])('%s has no keys of its own', (path) => {
    expect(pageSection(path)).toBeNull()
  })
  // The two that can drift apart: the shell's own list of chords, and what this window says about them.
  it('every "g, then a letter" the Journal answers is in it, and no other', () => {
    show()
    const listed = within(group('Go to')).getAllByRole('listitem').map((li) => within(li).getAllByText((_, el) => el.tagName === 'KBD').map((k) => k.textContent).join('>'))
    expect(listed.sort()).toEqual(Object.keys(HOTKEY_ROUTES).sort())
  })
  // "a" and "t" once added a position and a trade; they are the drawing tools of the chart a board may hold (2026-12-28).
  it('names no key that does nothing: no single letters', () => {
    show()
    const single = screen.getAllByRole('listitem').map((li) => within(li).getAllByText((_, el) => el.tagName === 'KBD').map((k) => k.textContent)).filter((k) => k.length === 1 && /^[a-z]$/i.test(k[0]))
    expect(single).toEqual([])
    expect(document.body.textContent).not.toMatch(/add (a )?(position|trade)/i)
  })
})

// The keys of the page's chart stand on a tab of the same window: `?` is answered by the page and by its chart (2026-12-28).
describe('the chart’s tab', () => {
  const tab = (name) => screen.getByRole('tab', { name })
  it('opens on the Journal’s keys; the chart’s are one press away, and back', () => {
    show()
    expect(tab('Journal')).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(tab('Chart'))
    expect(heads()).toEqual(['Timeframe', 'Drawing tools', 'Show and hide', 'Replay', 'Everything else'])
    expect(screen.getByRole('tabpanel', { name: 'Chart' })).toBeInTheDocument()
    fireEvent.click(tab('Journal'))
    expect(heads()[0]).toBe('Go to')
  })
  it('opens on the chart’s when the chart asked, and on the Journal’s again the next time', () => {
    const { rerender } = show({ first: 'chart' })
    expect(tab('Chart')).toHaveAttribute('aria-selected', 'true')
    rerender(<ShortcutCheatSheet open={false} onClose={vi.fn()} />)
    rerender(<ShortcutCheatSheet open first="journal" onClose={vi.fn()} />)
    expect(tab('Journal')).toHaveAttribute('aria-selected', 'true')
  })
  it('every key the chart lists but two: this window’s own, and the one for a board of several charts', () => {
    show({ first: 'chart' })
    expect(screen.getAllByRole('listitem')).toHaveLength(SHORTCUTS.length - 2)
    expect(screen.queryByText(/overlay|multi-chart/)).toBeNull()
  })
  it('a chord reads key by key, in the words of the member’s keyboard', () => {
    setPlatform('MacIntel')
    show({ first: 'chart' })
    expect(keys('Drawing tools', 'Price range')).toBe('Option + Shift + P')
    expect(keys('Timeframe', '1-minute')).toBe('Shift + 1')
    expect(keys('Everything else', 'Zoom in / out')).toBe('+ / -')
    expect(keys('Show and hide', 'Log scale')).toBe('Shift + L')
  })
})

// Wave 5 final round (review N9): keys pressed TOGETHER read "Ctrl + Shift + H"; "then" is kept for true sequences (g, then o). With
// "then" between every key a chord read as three presses. And N8: a Mac member reads Cmd and Option, never somebody else's keyboard.
describe('how a row reads', () => {
  it.each([
    ['Win32', { find: 'Ctrl + F', replace: 'Ctrl + H', mark: 'Ctrl + Shift + H', heading: 'Ctrl + Alt + 1–6', code: 'Ctrl + Alt + L', bar: 'Alt + F10', home: 'Home', end: 'End' }],
    ['MacIntel', { find: 'Cmd + F', replace: 'Cmd + Option + F', mark: 'Cmd + Shift + H', heading: 'Cmd + Option + 1–6', code: 'Cmd + Option + L', bar: 'Option + F10', home: 'Fn + ←', end: 'Fn + →' }],
  ])('on %s', (platform, want) => {
    setPlatform(platform)
    show()
    const note = (label) => keys('Writing a note', label)
    expect({
      find: note('Find in the note'), replace: note('Find and replace'), mark: note('Highlight what is selected'), heading: note('Make the line a heading of that level'),
      code: note('Choose the language, in a block of code'), bar: note('The table’s own bar (Esc goes back to the cell)'),
      home: keys('The graph of notes', 'First note by title'), end: keys('The graph of notes', 'Last note by title'),
    }).toEqual(want)
    expect(keys('Go to', 'Today')).toBe('g then o')
    expect(keys('Anywhere', 'Save the chart under the pointer to your Notebook')).toBe('Ctrl + Alt + J')
    expect(keys('A list of notes', 'Select every note between the last one checked and this one')).toBe('Shift + Click')
  })
  it('"then" stands only between the keys of a sequence', () => {
    show()
    const rows = screen.getAllByText('then').map((el) => el.closest('section'))
    expect(rows).toHaveLength(9)
    expect(new Set(rows)).toEqual(new Set([group('Go to')]))
  })
})

// A2R-04 (second accessibility review, 2026-10-01): the keyboard walked out of it into the page behind, and closing left it nowhere.
describe('the keyboard', () => {
  function Page() {
    const [open, setOpen] = useState(false)
    return <><button type="button" onClick={() => setOpen(true)}>Open shortcuts</button><button type="button">Something else</button><ShortcutCheatSheet open={open} onClose={() => setOpen(false)} /></>
  }
  const opened = async (how = '{Enter}') => {
    const user = userEvent.setup()
    render(<Page />)
    const opener = screen.getByRole('button', { name: 'Open shortcuts' })
    opener.focus()
    await user.keyboard(how)
    const box = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    await waitFor(() => expect(box.contains(document.activeElement)).toBe(true))
    return { user, opener, box }
  }
  it.each(['{Enter}', ' '])('%s opens it and the keyboard goes in, and stays in', async (how) => {
    const { user, box } = await opened(how)
    for (let i = 0; i < 3; i += 1) { await user.tab(); expect(box.contains(document.activeElement)).toBe(true) }
    for (let i = 0; i < 3; i += 1) { await user.tab({ shift: true }); expect(box.contains(document.activeElement)).toBe(true) }
  })
  it.each([['Escape', (user) => user.keyboard('{Escape}')], ['its close button', (user) => user.click(screen.getByRole('button', { name: 'Close' }))]])('%s closes it and gives the keyboard back', async (_, close) => {
    const { user, opener } = await opened()
    await close(user)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })
  it('a page that draws again behind it does not pull the keyboard back, and the newest onClose answers', async () => {
    const first = vi.fn(), last = vi.fn()
    const { rerender } = render(<ShortcutCheatSheet open onClose={first} />)
    const shut = await screen.findByRole('button', { name: 'Close' })
    shut.focus()
    rerender(<ShortcutCheatSheet open onClose={() => last()} />)
    expect(document.activeElement).toBe(shut)
    fireEvent.keyDown(shut, { key: 'Escape' })
    expect(last).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
  })
})
