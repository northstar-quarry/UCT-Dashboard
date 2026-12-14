// ⭐ (2026-11-23, the typed ticker) PIN: ENTER CHANGES THE SYMBOL IN THE KEY HANDLER, WITH THE DIALOG ALREADY OFF SCREEN,
// AND THE DIALOG'S REACT TEARDOWN RUNS AFTER THE CHARTS' FRAME (item 2, review of #2624 section 5; this pin was
// "onSymbolChange before the teardown, the dialog gone at the end of the event", rewritten on purpose). The board's
// same-task decision (hooks/handoffGroups) applies only to a setGroupSym called synchronously in the keydown. At that
// call the dialog is already hidden (display:none on the dialog, no dialog role; its backdrop stays, transparent, through the switch's frame): not in the accessibility tree,
// still in the document. It is still in the document when the event is over, and gone after the next frame.
import { render, screen, fireEvent, act } from '@testing-library/react'
import { test, expect, vi, beforeEach } from 'vitest'
import SymbolSearch from './SymbolSearch'

beforeEach(() => {
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ symbols: [], results: [] }) }))
})
const afterFrame = () => act(async () => { await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 5))) })
const inputEl = () => document.querySelector('input[aria-label="Search symbol or company"]')

test('Enter: onSymbolChange runs in the key handler with the dialog already off screen; the teardown waits for the frame', async () => {
  const seen = []
  const onSymbolChange = vi.fn((s) => {
    seen.push({ s, accessible: !!screen.queryByRole('dialog', { name: 'Symbol search' }), mounted: !!inputEl() })
  })
  render(<SymbolSearch sym="SPY" onSymbolChange={onSymbolChange} />)
  fireEvent.click(screen.getByRole('button', { name: /SPY/ }))
  const input = screen.getByRole('textbox', { name: 'Search symbol or company' })
  fireEvent.change(input, { target: { value: 'amd' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(seen).toEqual([{ s: 'AMD', accessible: false, mounted: true }])   // hidden BEFORE the symbol, not unmounted
  expect(screen.queryByRole('dialog', { name: 'Symbol search' })).toBeNull()
  expect(inputEl()).not.toBeNull()                                     // the React teardown has not run in the key task
  await afterFrame()
  expect(inputEl()).toBeNull()                                         // ...it runs after the frame
})

// ⚡ (2026-12-12, 8 linked charts, typed Enter) PIN: THE BACKDROP STAYS OVER THE BOARD THROUGH THE SWITCH'S FRAME, EMPTY,
// TRANSPARENT AND OUT OF THE ACCESSIBILITY TREE. Taken out of rendering in the key task (display:none on the portal root,
// the code before this pin), it uncovered the chart under the pointer in the switch's own frame: that frame's hover update
// sent the chart a mouseenter and its crosshair was drawn on every linked chart before the frame's paint. Red before the
// change (the portal root was display:none, the dialog itself still displayed).
test('Enter: the dialog is out of rendering, its backdrop still covers the board (transparent, aria-hidden) in the key task', async () => {
  let at = null
  const onSymbolChange = vi.fn(() => {
    const d = document.querySelector('[aria-label="Symbol search"]')
    const root = d?.parentElement
    at = { dialog: d?.style.display, root: root?.style.display, bg: root?.style.background, hidden: root?.getAttribute('aria-hidden'), inBody: !!root?.isConnected }
  })
  render(<SymbolSearch sym="SPY" onSymbolChange={onSymbolChange} />)
  fireEvent.click(screen.getByRole('button', { name: /SPY/ }))
  const input = screen.getByRole('textbox', { name: 'Search symbol or company' })
  fireEvent.change(input, { target: { value: 'amd' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(at).toEqual({ dialog: 'none', root: '', bg: 'transparent', hidden: 'true', inBody: true })
  expect(screen.queryByRole('dialog', { name: 'Symbol search' })).toBeNull()   // closed to every reader, as before
  await afterFrame()
  expect(document.querySelector('[aria-label="Symbol search"]')).toBeNull()     // the backdrop goes with the teardown
  expect(inputEl()).toBeNull()
})

test('a reopen inside the gap shows a fresh, opaque backdrop and the dialog again', async () => {
  const ref = { current: null }
  render(<SymbolSearch ref={ref} sym="SPY" onSymbolChange={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: /SPY/ }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Search symbol or company' }), { target: { value: 'amd' } })
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search symbol or company' }), { key: 'Enter' })
  act(() => { ref.current.openWith('N') })
  const d = await screen.findByRole('dialog', { name: 'Symbol search' })
  expect(d.style.display).toBe('')
  expect(d.parentElement.style.background).toBe('')
  expect(d.parentElement.getAttribute('aria-hidden')).toBeNull()
})

// ...and the cover ends IN THE SWITCH'S FRAME (its frame callbacks), whenever the React teardown runs: a teardown that is
// late (a hidden layer's update, a busy page) must not leave an invisible cover over the board that takes the member's
// clicks. Red under a cover that lasts until the teardown (the first cut of this change).
test('Enter: the backdrop leaves rendering in the next frame callback, before the teardown task', async () => {
  render(<SymbolSearch sym="SPY" onSymbolChange={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: /SPY/ }))
  const input = screen.getByRole('textbox', { name: 'Search symbol or company' })
  fireEvent.change(input, { target: { value: 'amd' } })
  const root = document.querySelector('[aria-label="Symbol search"]').parentElement
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(root.style.display).toBe('')                   // the key task: still a cover
  // read INSIDE a frame callback queued after the submit's own: the teardown task it schedules has not run yet
  let seen = null
  await act(async () => { await new Promise((r) => requestAnimationFrame(() => { seen = { connected: root.isConnected, display: root.style.display }; r() })) })
  expect(seen).toEqual({ connected: true, display: 'none' })   // still in the document, already out of rendering
  await afterFrame()
  expect(root.isConnected).toBe(false)
})
