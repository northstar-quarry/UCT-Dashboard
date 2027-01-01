// Every window of the Journal is one kind of window: the member's theme, a 12px panel with one outline, a square close button
// that lights up, and menus of the same theme (2026-12). It had been six, one of them dark in every theme.
import { afterEach, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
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

// Three kinds of tick box stood side by side, the browser's own white one on the dark pages among them.
it('tick boxes and radios are drawn, in the theme\'s colours, on every page and in every window; never gold', () => {
  for (const kind of ['checkbox', 'radio']) {
    const at = `:global(:where(:is(html[data-journal-page], [data-journal-window]) input[type='${kind}']))`
    const rule = css.split('}').find((r) => r.split('{')[0].trim() === at)?.split('{')[1] || ''
    expect([kind, /(?:^|\s)appearance: none;/.test(rule), /border: 0;/.test(rule)]).toEqual([kind, true, true])
  }
  const boxes = css.slice(css.indexOf("input[type='radio']"))
  expect(boxes).not.toMatch(/--ut-gold/)
  expect(boxes).toMatch(/:checked, :indeterminate\)\)\)::before \{ background: var\(--set-selected\); \}/)
  expect(boxes).toMatch(/background: var\(--set-bright\);[^}]*mask:/)
  // the ring of an empty one is the edge a field has
  expect(boxes.match(/inset 0 0 0 1\.5px var\(--field-edge\)/g)).toHaveLength(2)
})

// The stop on a trade's page had two rings, one round the other, and the browser's own little arrows on top of its figure (2026-12-28).
it('a field has one ring, on its own edge, and a number field no arrows', () => {
  const ruleWith = (...parts) => css.split('}').find((r) => parts.every((x) => r.split('{')[0].includes(x)))?.split('{')[1] || ''
  expect(ruleWith("input:not([type='checkbox'], [type='radio'], [type='range']), textarea", ':focus-visible')).toMatch(/outline-offset: -1px;/)
  expect(ruleWith("input[type='number'])")).toMatch(/appearance: textfield;/)
  expect(ruleWith('::-webkit-inner-spin-button', '::-webkit-outer-spin-button')).toMatch(/appearance: none; margin: 0;/)
})

// "Saved" was said behind the window it was about on a phone.
it('a message stands over every window and every list of the Journal', () => {
  const dir = join(globalThis.process.cwd(), 'src/pages/journal-2-0')
  const layers = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.css') && e.name !== 'Toast.module.css')
    .flatMap((e) => [...readFileSync(join(e.parentPath, e.name), 'utf8').matchAll(/z-index: *(\d+)/g)].map((m) => Number(m[1])))
  const form = Number(/zIndex=\{(\d+)\}/.exec(readFileSync(join(dir, 'components/FormWindow.jsx'), 'utf8'))[1])
  const toast = Number(/z-index: *(\d+)/.exec(readFileSync(join(dir, 'components/Toast.module.css'), 'utf8'))[1])
  expect(layers.length).toBeGreaterThan(20)
  expect(form).toBeGreaterThan(1000)
  expect(toast).toBeGreaterThan(Math.max(form, ...layers))
})
