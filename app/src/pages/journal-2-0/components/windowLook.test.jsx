// Every window of the Journal is one kind of window: the member's theme, a 12px panel with one outline, a square close button
// that lights up, and menus of the same theme (2026-12). It had been six, one of them dark in every theme.
import { afterEach, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { FormWindow } from './formParts'
import LibraryWindow from './notebook/library/Window'
import { JOURNAL_WINDOW } from './windowLook'

afterEach(cleanup)
const css = readFileSync(join(globalThis.process.cwd(), 'src/pages/journal-2-0/components/window.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const ruleOf = (sel) => css.split('}').find((r) => r.split('{')[0].trim().endsWith(sel))?.split('{')[1] || ''

it.each([
  ['a form', () => <FormWindow title="Log it" onClose={() => {}}>x</FormWindow>],
  ['a window of the Notebook', () => <LibraryWindow open title="Log it" onClose={() => {}}>x</LibraryWindow>],
])('%s brings the look along, wherever it is opened from', (_, draw) => {
  render(<MemoryRouter>{draw()}</MemoryRouter>)
  const el = screen.getByRole('dialog').parentElement
  expect(el.classList.contains(JOURNAL_WINDOW.className)).toBe(true)
  expect(el.getAttribute('data-menus')).toBe('theme')
  expect(el.hasAttribute('data-journal-window')).toBe(true)
})

it('that look is made of the theme\'s own colours only, with a visible edge and a shadow', () => {
  expect(JOURNAL_WINDOW.className).toBeTruthy()
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  expect(css).not.toMatch(/--signature-|--menu-(?!s)/)
  expect(ruleOf('.window')).toMatch(/background: var\(--set-scrim\);/)
  const panel = ruleOf('.window > :global([data-sheet-panel]:not(.uctSunSheet))')
  expect(panel).toMatch(/background: var\(--set-panel\);/)
  expect(panel).toMatch(/border-color: var\(--set-outline\);/)
  expect(panel).toMatch(/color: var\(--set-text\);/)
  expect(css).toMatch(/data-sheet-variant='modal'\] > :global\(\[data-sheet-panel\]\) \{ border-radius: 12px; \}/)
  expect(css).toMatch(/box-shadow: var\(--set-shadow-window\);/)
})
