import { beforeEach, describe, it, expect, vi, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

let hook
const save = vi.fn()
vi.mock('../../hooks/useJ2TraderProfile', () => ({ default: () => hook }))
vi.mock('../../hooks/useJ2Accounts', () => ({ default: () => ({ accounts: [{ id: 'a1', name: 'Main' }, { id: 'a2', name: 'IRA', compassEnabled: false }, { id: 'a3', name: 'Swing' }] }) }))
let turned
vi.mock('../../hooks/useCompassOff', () => ({ default: () => turned }))
import KnowsYou from './KnowsYou'
import { forgetOutliving } from '../../hooks/useOutliving'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')); forgetOutliving() })
afterEach(() => { vi.useRealTimers() })

const NOTES = '# Trader Profile\n_Last updated: 2026-12-20_\n\n## What works\n- You **wait** for the retest'
beforeEach(() => {
  save.mockReset().mockResolvedValue({})
  turned = { off: false, openSettings: null }
  hook = { profile: NOTES, isLoading: false, error: null, refresh: vi.fn(), save }
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ profile: 'Notes of Swing' }) }))
})
const menu = () => { fireEvent.click(screen.getByRole('button', { name: 'Options for what Compass knows' })); return screen.getByRole('menu') }
const items = () => within(menu()).getAllByRole('menuitem').map((m) => m.textContent)
const choose = (name) => fireEvent.click(within(menu()).getByRole('menuitem', { name }))
const box = () => screen.queryByRole('textbox', { name: 'What Compass knows about you' })

describe('KnowsYou', () => {
  it('reads the notes as text, without the document’s own title, and says when they were changed', () => {
    render(<KnowsYou accountId="a1" />)
    expect(screen.getByRole('heading', { name: 'What works' })).toBeInTheDocument()
    expect(screen.getByText('wait')).toBeInTheDocument()
    expect(screen.getByText('Updated Dec 20')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/Trader Profile|Last updated|\*|#/)
  })

  it('while they load: no sentence that there are none, and nothing to press', () => {
    hook = { ...hook, profile: '', isLoading: true }
    render(<KnowsYou accountId="a1" />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(document.body.textContent).not.toMatch(/no notes/)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('notes that did not load cannot be written over', () => {
    hook = { ...hook, profile: '', error: new Error('500') }
    render(<KnowsYou accountId="a1" />)
    expect(screen.getByText("Couldn't load what Compass knows about you.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/no notes|500/)
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Try again'])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(hook.refresh).toHaveBeenCalledTimes(1)
  })

  it('a later read that fails leaves the notes to read, not to change', () => {
    hook = { ...hook, error: new Error('500') }
    render(<KnowsYou accountId="a1" />)
    expect(screen.getByText('wait')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Options for what Compass knows' })).toBeNull()
  })

  it('no notes yet: says where they come from, and they can be written by hand', async () => {
    hook = { ...hook, profile: '' }
    render(<KnowsYou accountId="a1" />)
    expect(screen.getByText('Compass has no notes on you yet. It starts them with your first weekly review.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Write them yourself' }))
    fireEvent.change(box(), { target: { value: 'I trade breakouts.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith('I trade breakouts.'))
    await waitFor(() => expect(box()).toBeNull())
  })

  it('Compass turned off: no notes says that and leads to its switch; notes there are can still be read, changed and cleared', () => {
    turned = { off: true, openSettings: vi.fn() }
    hook = { ...hook, profile: '' }
    const { unmount } = render(<KnowsYou accountId="a1" />)
    expect(document.body.textContent).toBe('Compass is turned off for this account.Open Account settings')
    fireEvent.click(screen.getByRole('button', { name: 'Open Account settings' }))
    expect(turned.openSettings).toHaveBeenCalledTimes(1)
    unmount()
    hook = { ...hook, profile: NOTES }
    render(<KnowsYou accountId="a1" />)
    expect(screen.getByText('wait')).toBeInTheDocument()
    expect(items()).toEqual(['Change what it says', 'Clear it'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear it' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Its notes go for good.')
    expect(screen.getByRole('dialog')).not.toHaveTextContent('next weekly review')
  })

  it('they are changed as they are stored; Cancel changes nothing; what did not save stays in the box', async () => {
    render(<KnowsYou accountId="a1" />)
    choose('Change what it says')
    expect(box()).toHaveValue(NOTES)
    fireEvent.change(box(), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(save).not.toHaveBeenCalled()
    save.mockRejectedValueOnce(new Error('500'))
    choose('Change what it says')
    fireEvent.change(box(), { target: { value: 'My words' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This could not be saved. Your words are still here: try again.')
    expect(box()).toHaveValue('My words')
  })

  it('what is being typed is still there after another part was looked at, in its own account, and does not take the focus', () => {
    const first = render(<KnowsYou accountId="a1" />)
    choose('Change what it says')
    expect(box()).toHaveFocus()
    fireEvent.change(box(), { target: { value: 'Half a sen' } })
    first.unmount()
    const other = render(<KnowsYou accountId="a3" />)
    expect(box()).toBeNull()
    other.unmount()
    render(<KnowsYou accountId="a1" />)
    expect(box()).toHaveValue('Half a sen')
    expect(box()).not.toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(box()).toBeNull()
  })

  it.each([
    ['opened and not changed', NOTES, () => choose('Change what it says')],
    ['opened with nothing written yet', '', () => fireEvent.click(screen.getByRole('button', { name: 'Write them yourself' }))],
  ])('Compass wrote in the notes meanwhile: a box that was %s closes, and they are shown', (_, notes, press) => {
    hook = { ...hook, profile: notes }
    const first = render(<KnowsYou accountId="a1" />)
    press()
    expect(box()).toHaveValue(notes)
    first.unmount()
    hook = { ...hook, profile: '## What works\n- You wait for the close' }
    render(<KnowsYou accountId="a1" />)
    expect(box()).toBeNull()
    expect(screen.getByText('You wait for the close')).toBeInTheDocument()
  })

  it('and over words that were typed it is said, because Save puts them in the place of what is there now', async () => {
    const { rerender } = render(<KnowsYou accountId="a1" />)
    choose('Change what it says')
    fireEvent.change(box(), { target: { value: 'My words' } })
    expect(screen.queryByRole('status')).toBeNull()
    hook = { ...hook, profile: 'What Compass added' }
    rerender(<KnowsYou accountId="a1" />)
    expect(box()).toHaveValue('My words')
    expect(screen.getByRole('status')).toHaveTextContent('These notes were changed while you were writing. Save puts yours in their place, Cancel shows them.')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('What Compass added')).toBeInTheDocument()
  })

  it('a save that ends while another part is open is done when the member comes back; the words can not be changed under it', async () => {
    let done
    save.mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
    const first = render(<KnowsYou accountId="a1" />)
    choose('Change what it says')
    fireEvent.change(box(), { target: { value: 'My words' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(box()).toHaveAttribute('readonly')
    first.unmount()
    await act(async () => done({}))
    render(<KnowsYou accountId="a1" />)
    expect(box()).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Clear asks first, and says when it did not work', async () => {
    render(<KnowsYou accountId="a1" />)
    choose('Clear it')
    expect(screen.getByRole('dialog', { name: 'Clear what Compass knows about you?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(save).not.toHaveBeenCalled()
    save.mockRejectedValueOnce(new Error('500'))
    choose('Clear it')
    fireEvent.click(screen.getByRole('button', { name: 'Clear the notes' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith(''))
    expect(await screen.findByRole('alert')).toHaveTextContent('The notes could not be cleared. Try again.')
  })

  it('one account has nothing to start from; All accounts can take the notes of one that Compass coaches', async () => {
    const { unmount } = render(<KnowsYou accountId="a1" />)
    expect(items()).toEqual(['Change what it says', 'Clear it'])
    unmount()
    render(<KnowsYou accountId={null} />)
    expect(items()).toEqual(['Change what it says', 'Start from an account', 'Clear it'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start from an account' }))
    expect(screen.getByRole('dialog', { name: 'Start from an account' })).toHaveTextContent('They take the place of what is written here now.')
    fireEvent.click(screen.getByRole('button', { name: /^Account/ }))
    expect(screen.getAllByRole('option').map((o) => o.textContent.replace('✓', ''))).toEqual(['Main', 'Swing'])      // IRA is off
    fireEvent.click(screen.getByRole('option', { name: 'Swing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy the notes' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith('Notes of Swing'))
    expect(fetch.mock.calls[0][0]).toBe('/api/j2/accounts/a3/coach/profile')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it.each([
    [async () => ({ ok: true, json: async () => ({ profile: '' }) }), 'Compass has no notes for this account yet.'],
    [async () => ({ ok: false, status: 500 }), 'The notes could not be copied. Nothing was changed: try again.'],
  ])('an account without notes, or one that did not load, changes nothing and says so', async (answer, words) => {
    globalThis.fetch = vi.fn(answer)
    render(<KnowsYou accountId={null} />)
    choose('Start from an account')
    fireEvent.click(screen.getByRole('button', { name: 'Copy the notes' }))
    expect(await screen.findByText(words)).toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
  })
})
