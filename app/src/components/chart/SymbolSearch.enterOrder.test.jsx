// ⭐ (2026-11-23, the typed ticker) PIN: ENTER CHANGES THE SYMBOL IN THE KEY HANDLER, WITH THE DIALOG ALREADY OFF SCREEN,
// AND THE DIALOG'S REACT TEARDOWN RUNS AFTER THE CHARTS' FRAME (item 2, review of #2624 section 5; this pin was
// "onSymbolChange before the teardown, the dialog gone at the end of the event", rewritten on purpose). The board's
// same-task decision (hooks/handoffGroups) applies only to a setGroupSym called synchronously in the keydown. At that
// call the dialog is already hidden (opacity 0 on the portal root, aria-hidden, no dialog role): not in the accessibility tree,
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

// ⚡ (2026-12-17, the slow-PC typed sweeps: Enter's hide cost 100-160 ms, 70+ of it style, layout and paint, in the frame of
// the switch) ENTER HIDES THE DIALOG WITHOUT TAKING IT OUT OF THE LAYOUT: the portal root is its own compositing layer
// (`.backdrop` will-change) and is made `opacity: 0` (no layout, nothing under the scrim repainted), never `display: none`;
// out of the accessibility tree (`aria-hidden`), and the input lets the focus go in the key task (a hidden field keeps no keys).
// ⚡ (2026-12-17, the same sweeps: a chart canvas's `mouseenter`, 6-40 ms, ran in the frame of every typed switch and of no
// click or arrow) ...AND THE POINTER'S TARGET IS LEFT AS IT WAS: no `visibility: hidden`, no `pointer-events: none` (either
// moves the hit test onto the chart under the resting pointer, whose enter events the browser runs before the paint).
// Mutation proof (remote runs): `display = 'none'` restored in submit -> EO2 red; the will-change line removed -> EO2 red;
// `visibility = 'hidden'` / `pointerEvents = 'none'` restored -> EO2 red.
test('EO2 Enter hides the portal root with opacity on its own layer, never display:none, the pointer target kept; the input lets the focus go', async () => {
  const onSymbolChange = vi.fn()
  render(<SymbolSearch sym="SPY" onSymbolChange={onSymbolChange} />)
  fireEvent.click(screen.getByRole('button', { name: /SPY/ }))
  const input = screen.getByRole('textbox', { name: 'Search symbol or company' })
  input.focus()
  expect(document.activeElement).toBe(input)
  fireEvent.change(input, { target: { value: 'amd' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onSymbolChange).toHaveBeenCalledWith('AMD')
  const root = inputEl().closest('[aria-label="Symbol search"]').parentElement
  expect(root.parentElement, 'NON-VACUITY: the portal root').toBe(document.body)
  expect(root.style.display, 'taken out of the layout in the key task').not.toBe('none')
  expect(root.style.opacity, 'hidden in the key task').toBe('0')
  expect(root.getAttribute('aria-hidden'), 'out of the accessibility tree').toBe('true')
  expect(root.style.visibility, 'the hit test moved under the pointer in the frame').not.toBe('hidden')
  expect(root.style.pointerEvents, 'the hit test moved under the pointer in the frame').not.toBe('none')
  expect(document.activeElement, 'the hidden field kept the focus').not.toBe(inputEl())
  const { readFileSync } = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'SymbolSearch.module.css'), 'utf8')
  const block = /\.backdrop\s*\{([^}]*)\}/.exec(css)?.[1] || ''
  expect(block, 'the backdrop is its own compositing layer').toMatch(/will-change:\s*opacity/)
  await afterFrame()
  expect(inputEl()).toBeNull()
})
