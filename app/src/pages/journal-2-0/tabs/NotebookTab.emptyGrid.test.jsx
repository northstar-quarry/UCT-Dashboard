// Simplify pass 2 (C5): a brand-new member's empty list. While the Get started card is up its steps are the ways to
// begin and nothing else is offered beside them; with the card hidden or absent the list says what belongs here and
// offers New note, Choose a template (the New note window) and Import notes; while the preferences read (which decides
// the card) is in flight, neither is drawn, so nothing flashes.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTH, installFetch, Providers } from '../a11y/fixtures'
import { __resetNotebookFlags, latchNotebookFlags } from '../lib/offline/notebookFlags'
import { CHECKLIST_PREF, CHECKLIST_STATES, closedAs } from '../components/notebook/onboarding/gettingStartedPref'
import NotebookTab from './NotebookTab'
import { preloadNewNoteWindow } from './__tests__/toolbarDoors'

preloadNewNoteWindow()

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
afterEach(() => { cleanup(); __resetNotebookFlags(); vi.restoreAllMocks() })

const EMPTY = [/^\/api\/j2\/notes$/, { notes: [], total: 0 }]
const GET_STARTED = { notebook_onboarding_enabled: true, notebook_getting_started_enabled: true }
const NOTHING = 'No notes yet'
const empty = () => screen.findByText('No notes yet')
const box = () => document.querySelector('[data-empty="none"]')
const ways = () => ['New note', 'Choose a template', 'Import notes'].filter((name) => within(box()).queryByRole('button', { name }))

async function renderTab(routes = []) {
  const spy = installFetch([[/mapping-offer$/, { offer: null }], ...routes])
  render(<Providers auth={AUTH} route="/journal/notebook?view=all"><NotebookTab /></Providers>)
  await settle()
  return spy
}

describe('C5: the empty list and the Get started card', () => {
  it('card up: the card is drawn and no second set of ways to begin', async () => {
    latchNotebookFlags(GET_STARTED)
    await renderTab([EMPTY])
    expect(await empty()).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Get started' })).toBeInTheDocument()
    await settle()
    expect([...box().querySelectorAll('p')].map((p) => p.textContent)).toContain(NOTHING)
    expect([...box().querySelectorAll('.btn-primary, .btn-secondary')].map((b) => b.textContent)).toEqual([])
    // "+ New"'s arrow still opens the New note window
    expect(screen.getByRole('button', { name: 'More ways to start a note' })).toBeInTheDocument()
  })

  it('card hidden: three words say what is here, then the ways to begin and nothing else', async () => {
    latchNotebookFlags(GET_STARTED)
    await renderTab([EMPTY, [/^\/api\/auth\/preferences$/, { [CHECKLIST_PREF]: closedAs(null, CHECKLIST_STATES.dismissed) }]])
    expect(await empty()).toBeInTheDocument()
    await waitFor(() => expect(ways()).toEqual(['New note', 'Choose a template', 'Import notes']), { timeout: 5000 })
    expect(box().textContent.trim()).toBe(`${NOTHING}${['New note', 'Choose a template', 'Import notes', 'Add a sample notebook'].join('')}`)
    expect(screen.queryByRole('heading', { name: 'Get started' })).toBeNull()
  })

  it('"Choose a template" opens the New note window; "Import notes" the import', async () => {
    latchNotebookFlags(GET_STARTED)
    await renderTab([EMPTY, [/^\/api\/auth\/preferences$/, { [CHECKLIST_PREF]: closedAs(null, CHECKLIST_STATES.dismissed) }]])
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a template' }))
    expect(await screen.findByRole('dialog', { name: 'New note' }, { timeout: 5000 })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(within(box()).getByRole('button', { name: 'Import notes' }))
    expect(await screen.findByRole('dialog', { name: 'Import notes' }, { timeout: 5000 })).toBeInTheDocument()
  }, 20000)

  it('CONTROL: no card at all (its switch off): the three ways are offered', async () => {
    latchNotebookFlags({ notebook_onboarding_enabled: true, notebook_getting_started_enabled: false })
    await renderTab([EMPTY])
    await empty()
    await waitFor(() => expect(ways()).toHaveLength(3), { timeout: 5000 })
  })

  it('while the preferences read is in flight: neither the card nor the three ways', async () => {
    latchNotebookFlags(GET_STARTED)
    const spy = installFetch([[/mapping-offer$/, { offer: null }], EMPTY])
    const real = spy.getMockImplementation()
    let release
    const held = new Promise((r) => { release = r })
    spy.mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input?.url || ''
      if (url.split('?')[0] === '/api/auth/preferences') return held.then(() => real(input, init))
      return real(input, init)
    })
    render(<Providers auth={AUTH} route="/journal/notebook?view=all"><NotebookTab /></Providers>)
    expect(await empty()).toBeInTheDocument()
    await settle()
    expect(ways()).toEqual([])
    expect(screen.queryByRole('heading', { name: 'Get started' })).toBeNull()
    await act(async () => { release() })
    expect(await screen.findByRole('heading', { name: 'Get started' })).toBeInTheDocument()
    expect([...box().querySelectorAll('p')].map((p) => p.textContent)).toContain(NOTHING)
  })

  it('CONTROL: with the card switched off the three ways do not wait for that read (no card can come)', async () => {
    latchNotebookFlags({ notebook_onboarding_enabled: true, notebook_getting_started_enabled: false })
    const spy = installFetch([[/mapping-offer$/, { offer: null }], EMPTY])
    const real = spy.getMockImplementation()
    spy.mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input?.url || ''
      if (url.split('?')[0] === '/api/auth/preferences') return new Promise(() => {})
      return real(input, init)
    })
    render(<Providers auth={AUTH} route="/journal/notebook?view=all"><NotebookTab /></Providers>)
    expect(await empty()).toBeInTheDocument()
    await waitFor(() => expect(ways()).toHaveLength(3), { timeout: 5000 })
  })
})
