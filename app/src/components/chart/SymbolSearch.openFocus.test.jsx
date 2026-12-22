// ⚡ (2026-12-21, the slow-PC rig's typed switches on production: the search's open effect was 20.7 ms of every typed open,
// inside `focus()`: the scroll into view lays the whole page out in the middle of the open keystroke's commit) THE SEARCH
// TAKES THE FOCUS WITHOUT A SCROLL INTO VIEW. Its dialog is a centered fixed layer, in view wherever the page is.
//   O1 (red first) opening the search focuses its input with `preventScroll`, and the input holds the focus
//   O2 the type-to-search door (openWith) does the same, the caret after the text typed
//   O3 CONTROL a coarse pointer (an on-screen keyboard may cover the dialog): the browser's own scroll is kept
import { createRef } from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch from './SymbolSearch'

const input = () => screen.getByRole('textbox', { name: 'Search symbol or company' })
let calls, focusSpy
const coarse = (on) => { window.matchMedia = vi.fn((q) => ({ matches: on && q === '(pointer: coarse)', media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) }
const realMatchMedia = window.matchMedia

beforeEach(() => {
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ symbols: [], results: [] }) }))
  calls = []
  const real = HTMLElement.prototype.focus
  focusSpy = vi.spyOn(HTMLInputElement.prototype, 'focus').mockImplementation(function focus(...args) { calls.push(args); return real.apply(this, args) })
  coarse(false)
})
afterEach(() => { focusSpy.mockRestore(); window.matchMedia = realMatchMedia })

test('O1 (red first) opening the search focuses its input without a scroll into view', () => {
  render(<SymbolSearch sym="SPY" onSymbolChange={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: /SPY/ }))
  expect(calls).toEqual([[{ preventScroll: true }]])
  expect(document.activeElement).toBe(input())
})

test('O2 the type-to-search door focuses the same way, the caret after the text', () => {
  const ref = createRef()
  render(<SymbolSearch ref={ref} sym="SPY" onSymbolChange={() => {}} />)
  act(() => { ref.current.openWith('NV') })
  expect(calls).toEqual([[{ preventScroll: true }]])
  expect(document.activeElement).toBe(input())
  expect(input().value).toBe('NV')
  expect(input().selectionStart).toBe(2)
})

test('O3 CONTROL: a coarse pointer keeps the plain focus', () => {
  coarse(true)
  render(<SymbolSearch sym="SPY" onSymbolChange={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: /SPY/ }))
  expect(calls).toEqual([[]])
  expect(document.activeElement).toBe(input())
})
