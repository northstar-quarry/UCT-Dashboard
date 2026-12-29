// The preview of a report's picture, read by axe, plus what it promises a keyboard and a screen reader (spec B5):
// boxes have names and a description, the tools say which is on, lines are said politely, and nothing loops.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations } from '../../pages/journal-2-0/a11y/axeHarness'
import { MQ } from '../../styles/breakpoints'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import PicturePreview from './PicturePreview'
import { addBox, emptyBoxes } from './pictureBoxes'
import { restoreWindow, wide } from './testing/reportWindow'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CSS = fs.readFileSync(path.join(HERE, 'PicturePreview.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const HELP = 'Arrow keys move it. Shift and arrow keys resize it. Delete removes it.'
/** The declarations of the first rule whose selector list is exactly `selector`, outside any @media. */
const rule = (selector) => {
  const top = CSS.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
  const found = [...top.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === selector)
  return found ? found[2] : ''
}
/** The body of an @media block. */
const media = (query) => {
  const m = CSS.match(new RegExp(`@media ${query.replace(/[()]/g, '\\$&')}\\s*\\{((?:[^{}]*\\{[^{}]*\\})*)[^{}]*\\}`))
  return m ? m[1] : ''
}

function Page({ initial }) {
  const [state, setState] = useState(initial || emptyBoxes)
  const [open, setOpen] = useState(false)
  const view = useRef(null)
  return (
    <main>
      <h1>Charts</h1>
      <button ref={view} type="button" onClick={() => setOpen(true)}>View the picture</button>
      {open ? (
        <PicturePreview url="blob:picture-1" width={1200} height={800} state={state} onChange={setState}
          onClose={() => setOpen(false)} returnFocusTo={view} />
      ) : null}
    </main>
  )
}
function openPreview(initial) {
  render(<Page initial={initial} />)
  const view = screen.getByRole('button', { name: 'View the picture' })
  view.focus()
  fireEvent.click(view)
  return view
}
const marked = () => addBox(addBox(emptyBoxes(), 'highlight', { x: 0.1, y: 0.1, w: 0.3, h: 0.2 }), 'hide', { x: 0.5, y: 0.5, w: 0.2, h: 0.2 })
const dialog = () => screen.getByRole('dialog', { name: 'Your picture' })
const phone = () => {
  window.matchMedia = (q) => ({ matches: q === MQ.phone || q === MQ.touchDown, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
}

beforeEach(() => {
  __resetSheetHistory()
  wide()
})
afterEach(() => {
  cleanup()
  restoreWindow()
  vi.restoreAllMocks()
})

describe.each([
  ['the modal', () => wide()],
  ['the whole screen on a phone', () => phone()],
])('axe: %s', (_name, size) => {
  it('with no marks', async () => {
    size()
    openPreview()
    await expectNoAxeViolations(document.body)
  }, 30000)

  it('with a Highlight box and a Hide box, one of them focused', async () => {
    size()
    openPreview(marked())
    within(dialog()).getAllByRole('group')[1].focus()
    await expectNoAxeViolations(document.body)
  }, 30000)

  it('after a box was added from the keyboard, with Hide on and a line said', async () => {
    size()
    openPreview()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hide' }), { detail: 0 })
    expect(within(dialog()).getByRole('status').textContent).toBe('Hide box added.')
    await expectNoAxeViolations(document.body)
  }, 30000)
})

describe('names and descriptions', () => {
  it('the dialog is named by its title and is modal', () => {
    openPreview()
    expect(dialog().getAttribute('aria-modal')).toBe('true')
    const title = within(dialog()).getByRole('heading', { name: 'Your picture' })
    expect(dialog().getAttribute('aria-labelledby')).toBe(title.parentElement.id)
  })

  it('each box is a group named by its tool and its place in the order, and described by what the keys do', () => {
    openPreview(marked())
    const [first, second] = within(dialog()).getAllByRole('group')
    expect(first).toHaveAccessibleName('Highlight box 1')
    expect(second).toHaveAccessibleName('Hide box 2')
    expect(first).toHaveAccessibleDescription(HELP)
    expect(second).toHaveAccessibleDescription(HELP)
    // the description is one hidden line they share, not a line per box
    expect(first.getAttribute('aria-describedby')).toBe(second.getAttribute('aria-describedby'))
    expect(document.querySelectorAll(`[id="${first.getAttribute('aria-describedby')}"]`)).toHaveLength(1)
  })

  it('a box is named again when one before it goes (never two with one name)', () => {
    openPreview(marked())
    within(dialog()).getAllByRole('group')[0].focus()
    fireEvent.keyDown(document.activeElement, { key: 'Delete' })
    expect(within(dialog()).getAllByRole('group').map((b) => b.getAttribute('aria-label'))).toEqual(['Hide box 1'])
  })

  it('the two tools are toggle buttons that say which is on; the picture itself says nothing', () => {
    openPreview()
    const highlight = within(dialog()).getByRole('button', { name: 'Highlight' })
    const hide = within(dialog()).getByRole('button', { name: 'Hide' })
    expect([highlight.getAttribute('aria-pressed'), hide.getAttribute('aria-pressed')]).toEqual(['true', 'false'])
    fireEvent.click(hide, { detail: 1 })
    expect([highlight.getAttribute('aria-pressed'), hide.getAttribute('aria-pressed')]).toEqual(['false', 'true'])
    // the colour chips in the buttons are decoration
    for (const chip of dialog().querySelectorAll('button [data-tool]')) expect(chip.getAttribute('aria-hidden')).toBe('true')
    expect(within(dialog()).queryByRole('img')).toBeNull()
    expect(dialog().querySelector('img').getAttribute('alt')).toBe('')
  })

  it('what happened is said politely, in one status line, never as an alert', () => {
    openPreview()
    expect(within(dialog()).getAllByRole('status')).toHaveLength(1)
    expect(within(dialog()).getByRole('status').textContent).toBe('')
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Highlight' }), { detail: 0 })
    expect(within(dialog()).getByRole('status').textContent).toBe('Highlight box added.')
    fireEvent.keyDown(document.activeElement, { key: 'Delete' })
    expect(within(dialog()).getByRole('status').textContent).toBe('Box removed.')
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Undo' }), { detail: 1 })
    expect(within(dialog()).getByRole('status').textContent).toBe('Undone.')
    expect(within(dialog()).queryByRole('alert')).toBeNull()
  })

  it('Undo with nothing to undo says so and can still hold focus', () => {
    openPreview()
    const undo = within(dialog()).getByRole('button', { name: 'Undo' })
    expect(undo.getAttribute('aria-disabled')).toBe('true')
    undo.focus()
    expect(document.activeElement).toBe(undo)
    fireEvent.click(undo, { detail: 0 })
    expect(document.activeElement).toBe(undo)
  })
})

describe('focus', () => {
  it('returns to View when it closes, by Done, by Escape and by the Sheet\'s own Close', () => {
    const view = openPreview()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Done' }))
    expect(document.activeElement).toBe(view)
    fireEvent.click(view)
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(view)
    fireEvent.click(view)
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    expect(document.activeElement).toBe(view)
  })

  it('never falls to the page when the focused box is removed or undone away', () => {
    openPreview()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Highlight' }), { detail: 0 })
    fireEvent.keyDown(document.activeElement, { key: 'Delete' })
    expect(dialog().contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(document.body)
  })
})

describe('the stylesheet', () => {
  it('a finger on the picture draws and never scrolls; boxes take no pointer, so a new one can start over an old one', () => {
    expect(rule('.stage')).toMatch(/touch-action:\s*none/)
    expect(rule('.box')).toMatch(/pointer-events:\s*none/)
    expect(rule('.picture')).toMatch(/pointer-events:\s*none/)
  })

  it('Highlight is a 2 px #ffd60a line with a dark edge; Hide is solid #000 (what the file gets)', () => {
    expect(rule('.box[data-tool="highlight"]')).toMatch(/border:\s*2px solid #ffd60a/)
    expect(rule('.box[data-tool="highlight"]')).toMatch(/box-shadow:\s*0 0 0 1px rgba\(0, 0, 0/)
    expect(rule('.box[data-tool="hide"]')).toMatch(/background:\s*#000/)
  })

  it('a focused box and every button show the panel\'s ring', () => {
    expect(rule('.box:focus-visible')).toMatch(/outline:\s*2px solid/)
    expect(rule('.tool:focus-visible, .done:focus-visible')).toMatch(/outline:\s*2px solid var\(--pick-ring, rgba\(248, 247, 243, 0\.55\)\)/)
    expect(rule('.tool:focus-visible, .done:focus-visible')).toMatch(/outline-offset:\s*2px/)
  })

  it('the tool that is on is told by more than colour, and "off" is dimmed by its aria state', () => {
    expect(rule('.tool[aria-pressed="true"]')).toMatch(/border-color/)
    expect(rule('.tool[aria-disabled="true"]')).toMatch(/opacity/)
  })

  it('at 1024 or narrower, and under a coarse pointer, every button is a finger tall', () => {
    expect(media('(pointer: coarse)')).toMatch(/\.tool, \.done\s*\{[^}]*min-height:\s*var\(--tap-min\)/)
    expect(media('(max-width: 1024px)')).toMatch(/\.tool, \.done\s*\{[^}]*min-height:\s*var\(--tap-min\)/)
  })

  it('only the two breakpoints, and nothing that moves', () => {
    const widths = [...CSS.matchAll(/@media[^{]*?(\d+)px/g)].map((m) => Number(m[1]))
    expect([...new Set(widths)].sort((a, b) => a - b)).toEqual([640, 1024])
    expect(CSS).not.toMatch(/animation|@keyframes|infinite/)
    expect(CSS).not.toMatch(/transition/)
  })
})
