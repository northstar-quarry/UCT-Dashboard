// The notes list's AI window (NotebookAiPanel.jsx) and its part "Change notes". That part's code (AiActionsPanel) is held
// (`AiActionsSlot`), not `lazyChunk` + Suspense: with the chunk in hand it is drawn in the tab's own commit; before it lands
// a line says it is loading; a failed fetch says so with a Reload the member presses, and each opening of the tab asks again.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'

const auth = vi.hoisted(() => ({ value: { user: { id: 'u1' }, isPaid: true } }))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => auth.value, useIsPaid: () => auth.value.isPaid }))
const screenSize = vi.hoisted(() => ({ touch: false }))
vi.mock('../../../../hooks/useBreakpoint', async (original) => ({ ...(await original()), useIsTouch: () => screenSize.touch }))

import NotebookAiPanel, { AiActionsSlot, AI_ACTIONS_LOADING, AI_ACTIONS_UNAVAILABLE, aiActionsLoaders, aiActionsModule } from './NotebookAiPanel'
import { RELOAD_TO_RECOVER, pageReload } from '../../lib/heldModule'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { forgetOutliving } from '../../hooks/useOutliving'

const REAL = { ...aiActionsLoaders }
const wrap = (node) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{node}</SWRConfig>
const slot = (shown = true) => wrap(<AiActionsSlot shown={shown} />)
const request = () => screen.queryByRole('textbox', { name: 'What should Notebook do?' })
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

beforeEach(() => {
  forgetOutliving()
  aiActionsModule.resetForTests()
  screenSize.touch = false
  latchNotebookFlags({ notebook_ai_actions_enabled: true })
  global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
})
afterEach(() => {
  cleanup()
  Object.assign(aiActionsLoaders, REAL)
  aiActionsModule.resetForTests()
  __resetNotebookFlags()
  vi.restoreAllMocks()
})

describe('the "Change notes" part, held', () => {
  it('with the chunk in hand, the request field is there in the first commit, with no waiting line', async () => {
    await act(async () => { await aiActionsModule.warm() })
    render(slot())
    expect(request()).not.toBeNull()
    expect(screen.queryByText(AI_ACTIONS_LOADING)).toBeNull()
  })

  it('before it lands one line says it is loading, then the field stands there; focus is not moved', async () => {
    let resolve
    aiActionsLoaders.box = () => new Promise((r) => { resolve = r })
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    render(slot())
    outside.focus()
    expect(AI_ACTIONS_LOADING).toBe('Loading…')
    expect(screen.getByRole('status')).toHaveTextContent(AI_ACTIONS_LOADING)
    expect(request()).toBeNull()
    await act(async () => { await Promise.resolve() })
    await act(async () => { resolve(await REAL.box()) })
    expect(request()).not.toBeNull()
    expect(screen.queryByText(AI_ACTIONS_LOADING)).toBeNull()
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })

  it('a failed fetch says so in plain words, with a Reload the member presses', async () => {
    aiActionsLoaders.box = () => Promise.reject(new Error('boom'))
    const reload = vi.spyOn(pageReload, 'run').mockImplementation(() => {})
    render(slot())
    const alert = await screen.findByRole('alert')
    expect(AI_ACTIONS_UNAVAILABLE).toBe('This could not be loaded.')
    expect(alert.textContent).toContain(`${AI_ACTIONS_UNAVAILABLE} ${RELOAD_TO_RECOVER}`)
    expect(alert.textContent).not.toMatch(/boom/)
    expect(reload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  // Final fix pass (E-AI): one offline blip used to leave the section unable to load until a page reload.
  it('after a failed fetch, each opening of the tab asks again, one attempt each, never a loop', async () => {
    let fail = true
    const box = vi.fn(() => (fail ? Promise.reject(new Error('offline blip')) : REAL.box()))
    aiActionsLoaders.box = box
    const { rerender } = render(slot(false))
    await settle()
    const afterMount = box.mock.calls.length
    expect(afterMount).toBeGreaterThan(0)
    rerender(slot(true))
    await settle()
    const afterOpening = box.mock.calls.length
    expect(afterOpening).toBeGreaterThan(afterMount)
    // Nothing asks again on its own.
    await settle(60)
    expect(box.mock.calls.length).toBe(afterOpening)
    // The network is back: going to the other tab and coming back is enough.
    fail = false
    rerender(slot(false))
    rerender(slot(true))
    await waitFor(() => expect(request()).not.toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('the panel mounts the slot, never a lazy wrapper', () => {
    const src = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/NotebookAiPanel.jsx'), 'utf8')
    expect(src).toContain('<AiActionsSlot ')
    expect(src).not.toMatch(/lazyChunk\(|<Suspense/)
  })
})

describe("the notes list's AI window", () => {
  const open = async (props = {}) => {
    await act(async () => { await aiActionsModule.warm() })
    const onClose = vi.fn()
    const view = render(wrap(<NotebookAiPanel id="ai" onClose={onClose} onOpenNote={vi.fn()} {...props} />))
    const ask = await screen.findByRole('textbox', { name: 'Your question about My Notebook' })
    return { ...view, onClose, ask }
  }
  const reads = () => screen.getByTestId('ai-reads').textContent

  it('has its two parts as tabs, says what the open one can see, and starts in the question', async () => {
    const { ask } = await open()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Ask all notes', 'Change notes'])
    expect(screen.getByRole('tab', { name: 'Ask all notes' })).toHaveAttribute('aria-selected', 'true')
    expect(reads()).toContain('Reads all your notes, their files and your saved passages.')
    await waitFor(() => expect(document.activeElement).toBe(ask))
    fireEvent.click(screen.getByRole('tab', { name: 'Change notes' }))
    expect(reads()).toBe('You see every change first. Nothing is written until you apply it.')
    expect(within(screen.getByRole('tabpanel', { name: 'Change notes' })).getByRole('textbox', { name: 'What should Notebook do?' })).toBeInTheDocument()
  })

  it('keeps the words of both parts while the member goes between them', async () => {
    const { ask } = await open()
    fireEvent.change(ask, { target: { value: 'What did I write about NVDA?' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Change notes' }))
    fireEvent.change(request(), { target: { value: 'tag my NVDA notes' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Ask all notes' }))
    expect(ask).toHaveValue('What did I write about NVDA?')
    fireEvent.click(screen.getByRole('tab', { name: 'Change notes' }))
    expect(request()).toHaveValue('tag my NVDA notes')
  })

  // ⚰️ Escape is one key away while typing here, and it threw away what both parts held.
  it.each([['a computer', false], ['a phone or tablet', true]])('closed and opened again, both parts are as they were, and the keyboard stands in the open one (%s)', async (_, touch) => {
    screenSize.touch = touch
    await act(async () => { await aiActionsModule.warm() })
    const panel = (open, asked = 0) => wrap(<NotebookAiPanel id="ai" open={open} asked={asked} onClose={vi.fn()} onOpenNote={vi.fn()} />)
    const { rerender, container } = render(panel(true))
    const ask = () => screen.getByRole('textbox', { name: 'Your question about My Notebook' })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Your question about My Notebook' }), { target: { value: 'What did I write about NVDA?' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Change notes' }))
    fireEvent.change(request(), { target: { value: 'tag my NVDA notes' } })

    rerender(panel(false))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(container.textContent).toBe('')

    rerender(panel(true))
    expect(screen.getByRole('tab', { name: 'Change notes' })).toHaveAttribute('aria-selected', 'true')
    expect(request()).toHaveValue('tag my NVDA notes')
    await waitFor(() => expect(document.activeElement).toBe(request()))
    // "Ask your Notebook" opens it on the question, whatever it showed last.
    rerender(panel(false, 1))
    rerender(panel(true, 1))
    expect(screen.getByRole('tab', { name: 'Ask all notes' })).toHaveAttribute('aria-selected', 'true')
    expect(ask()).toHaveValue('What did I write about NVDA?')
    await waitFor(() => expect(document.activeElement).toBe(ask()))
  })

  it('with "Change notes" switched off it is one part with its name, and nothing of the other is fetched', async () => {
    __resetNotebookFlags()
    const box = vi.fn(REAL.box)
    aiActionsLoaders.box = box
    aiActionsModule.resetForTests()
    render(wrap(<NotebookAiPanel id="ai" onClose={vi.fn()} onOpenNote={vi.fn()} />))
    expect(await screen.findByRole('heading', { name: 'Ask all notes' })).toBeInTheDocument()
    expect(screen.queryByRole('tab')).toBeNull()
    await settle()
    expect(box).not.toHaveBeenCalled()
  })

  it('on a phone or tablet it is a sheet from below, with both parts in reach', async () => {
    screenSize.touch = true
    await open()
    const sheet = screen.getByRole('dialog', { name: 'AI' })
    expect(within(sheet).getAllByRole('tab')).toHaveLength(2)
    fireEvent.click(within(sheet).getByRole('tab', { name: 'Change notes' }))
    expect(within(sheet).getByRole('textbox', { name: 'What should Notebook do?' })).toBeInTheDocument()
  })

  // The question field is drawn into the window from outside it, so its keys do not pass the window's own handler.
  it.each([['a computer', false], ['a phone or tablet', true]])('Escape in the question closes it, once, on %s', async (_, touch) => {
    screenSize.touch = touch
    const { onClose, ask } = await open()
    await waitFor(() => expect(document.activeElement).toBe(ask))
    fireEvent.keyDown(ask, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('its × closes it', async () => {
    const { onClose } = await open()
    fireEvent.click(screen.getByRole('button', { name: 'Close AI' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
