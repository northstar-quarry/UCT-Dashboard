// The preview of a report's picture (Release 3 spec B5, D): PicturePreview.jsx. A drag draws the tool that is on,
// the keyboard does the same without a pointer, and there are exactly four buttons.
import { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MQ } from '../../styles/breakpoints'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import PicturePreview from './PicturePreview'
import { addBox, emptyBoxes } from './pictureBoxes'
import { restoreWindow, wide } from './testing/reportWindow'

// the picture is drawn 600 x 400 on screen, its top left corner at (100, 50)
const STAGE = { left: 100, top: 50, width: 600, height: 400 }
const at = (fx, fy) => ({ clientX: STAGE.left + fx * STAGE.width, clientY: STAGE.top + fy * STAGE.height })
const seen = { state: null, changes: 0 }
const pageKeys = vi.fn()

function Page({ initial }) {
  const [state, setState] = useState(initial || emptyBoxes)
  const [open, setOpen] = useState(false)
  const view = useRef(null)
  return (
    <main onKeyDown={pageKeys}>
      <button ref={view} type="button" onClick={() => setOpen(true)}>View the picture</button>
      {open ? (
        <PicturePreview url="blob:picture-1" width={1200} height={800} state={state}
          onChange={(next) => { seen.changes += 1; seen.state = next; setState(next) }} onClose={() => setOpen(false)} returnFocusTo={view} />
      ) : null}
    </main>
  )
}
function openPreview(initial) {
  seen.state = initial || emptyBoxes()
  render(<Page initial={initial} />)
  const view = screen.getByRole('button', { name: 'View the picture' })
  view.focus()
  fireEvent.click(view)
  const stage = document.querySelector('[data-picture-stage]')
  stage.getBoundingClientRect = () => ({ ...STAGE, right: STAGE.left + STAGE.width, bottom: STAGE.top + STAGE.height, x: STAGE.left, y: STAGE.top })
  return view
}
const dialog = () => screen.getByRole('dialog', { name: 'Your picture' })
const stage = () => document.querySelector('[data-picture-stage]')
const tool = (name) => within(dialog()).getByRole('button', { name })
const boxes = () => seen.state.boxes
const boxEls = () => within(dialog()).queryAllByRole('group')
const said = () => within(dialog()).getByRole('status').textContent
/** A press that comes from the keyboard (Enter or Space on a button is a click with detail 0). */
const keyPress = (el) => fireEvent.click(el, { detail: 0 })
/** A press by mouse or finger. */
const press = (el) => fireEvent.click(el, { detail: 1 })
function drag(from, to, { id = 1, button = 0, end = 'pointerUp' } = {}) {
  fireEvent.pointerDown(stage(), { pointerId: id, button, ...at(...from) })
  fireEvent.pointerMove(stage(), { pointerId: id, ...at(...to) })
  fireEvent[end](stage(), { pointerId: id, ...at(...to) })
}

beforeEach(() => {
  __resetSheetHistory()
  wide()
  seen.state = null
  seen.changes = 0
  pageKeys.mockReset()
})
afterEach(() => {
  cleanup()
  restoreWindow()
  vi.restoreAllMocks()
})

describe('what it is', () => {
  it('a dialog named by its title, "Your picture", with the hint and the picture as the row holds it', () => {
    openPreview()
    expect(within(dialog()).getByRole('heading', { name: 'Your picture' })).toBeTruthy()
    expect(within(dialog()).getByText('Drag on the picture to draw a box. Highlight points at something. Hide covers it in black.')).toBeTruthy()
    const img = stage().querySelector('img')
    expect(img.getAttribute('src')).toBe('blob:picture-1')
    expect(img.getAttribute('alt')).toBe('')
    expect(stage().style.aspectRatio).toBe('1200 / 800')
    // a modal no wider than 960 px on a wide window
    const panel = document.querySelector('[data-sheet-panel]')
    expect(panel.className).toMatch(/panel_modal/)
    expect(panel.style.maxWidth).toBe('960px')
  })

  it('640 or narrower: it takes the whole screen', () => {
    const real = window.matchMedia
    window.matchMedia = (q) => ({ matches: q === MQ.phone || q === MQ.touchDown, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
    openPreview()
    const panel = document.querySelector('[data-sheet-panel]')
    expect(panel.className).toMatch(/panel_fullscreen/)
    expect(panel.style.maxWidth).toBe('')
    window.matchMedia = real
  })

  it('⛔ exactly Highlight, Hide, Undo and Done, in that order; Highlight is on when it opens', () => {
    openPreview()
    const footer = tool('Highlight').parentElement
    expect(within(footer).getAllByRole('button').map((b) => b.textContent)).toEqual(['Highlight', 'Hide', 'Undo', 'Done'])
    // with the Sheet's own Close, that is every control there is: no colours, no text, no crop, no zoom
    expect(within(dialog()).getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent)).toEqual(['Close', 'Highlight', 'Hide', 'Undo', 'Done'])
    expect(dialog().querySelectorAll('input, select, textarea, [role="slider"], [contenteditable]')).toHaveLength(0)
    expect(tool('Highlight').getAttribute('aria-pressed')).toBe('true')
    expect(tool('Hide').getAttribute('aria-pressed')).toBe('false')
    expect(stage().getAttribute('data-tool')).toBe('highlight')
  })

  it('it is left out of a picture of the page (it shows the last one)', () => {
    openPreview()
    expect(document.querySelector('[data-picture-preview]').hasAttribute('data-report-skip')).toBe(true)
  })
})

describe('a drag on the picture draws a box of the tool that is on', () => {
  it('Highlight, from the press to the release, in fractions of the picture', () => {
    openPreview()
    fireEvent.pointerDown(stage(), { pointerId: 1, button: 0, ...at(0.1, 0.1) })
    fireEvent.pointerMove(stage(), { pointerId: 1, ...at(0.3, 0.25) })
    // while it is dragged out it shows, and is not yet a box
    const draft = stage().querySelector('[data-draft]')
    expect(draft.getAttribute('data-tool')).toBe('highlight')
    expect(draft.getAttribute('aria-hidden')).toBe('true')
    expect([draft.style.left, draft.style.top]).toEqual(['10%', '10%'])
    expect(boxes()).toHaveLength(0)
    fireEvent.pointerMove(stage(), { pointerId: 1, ...at(0.5, 0.6) })
    fireEvent.pointerUp(stage(), { pointerId: 1, ...at(0.5, 0.6) })
    expect(boxes()).toEqual([{ id: 1, tool: 'highlight', x: 0.1, y: 0.1, w: 0.4, h: 0.5 }])
    expect(stage().querySelector('[data-draft]')).toBeNull()
    const el = boxEls()[0]
    expect(el.getAttribute('data-tool')).toBe('highlight')
    expect([el.style.left, el.style.top, el.style.width, el.style.height]).toEqual(['10%', '10%', '40%', '50%'])
    expect(said()).toBe('Highlight box added.')
  })

  it('Hide, once Hide is on (a press by mouse or finger only arms it)', () => {
    openPreview()
    press(tool('Hide'))
    expect(tool('Hide').getAttribute('aria-pressed')).toBe('true')
    expect(tool('Highlight').getAttribute('aria-pressed')).toBe('false')
    expect(stage().getAttribute('data-tool')).toBe('hide')
    expect(boxes()).toHaveLength(0)
    drag([0.2, 0.2], [0.6, 0.4])
    expect(boxes()).toEqual([{ id: 1, tool: 'hide', x: 0.2, y: 0.2, w: 0.4, h: 0.2 }])
    expect(said()).toBe('Hide box added.')
  })

  it('in any direction, and never past the picture\'s edge', () => {
    openPreview()
    drag([0.8, 0.7], [0.5, 0.2])                  // up and to the left
    expect(boxes()[0]).toMatchObject({ x: 0.5, y: 0.2, w: 0.3, h: 0.5 })
    drag([0.9, 0.9], [1.4, 1.6])                  // released outside the picture
    expect(boxes()[1]).toMatchObject({ x: 0.9, y: 0.9, w: 0.1, h: 0.1 })
  })

  it('a new box can start over an old one, and they keep the order they were made in', () => {
    openPreview()
    drag([0.1, 0.1], [0.6, 0.6])
    press(tool('Hide'))
    drag([0.2, 0.2], [0.4, 0.4])
    expect(boxes().map((b) => [b.id, b.tool])).toEqual([[1, 'highlight'], [2, 'hide']])
    expect(boxEls().map((b) => b.getAttribute('aria-label'))).toEqual(['Highlight box 1', 'Hide box 2'])
  })

  it('a tap, or a slip under 8 px, is not a box', () => {
    openPreview()
    fireEvent.pointerDown(stage(), { pointerId: 1, button: 0, ...at(0.5, 0.5) })
    fireEvent.pointerUp(stage(), { pointerId: 1, ...at(0.5, 0.5) })
    expect(boxes()).toHaveLength(0)
    // 7 px across is a slip, however tall
    fireEvent.pointerDown(stage(), { pointerId: 1, button: 0, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(stage(), { pointerId: 1, clientX: 207, clientY: 300 })
    expect(boxes()).toHaveLength(0)
    expect(seen.changes).toBe(0)
    // 8 px each way is a box
    fireEvent.pointerDown(stage(), { pointerId: 1, button: 0, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(stage(), { pointerId: 1, clientX: 208, clientY: 108 })
    expect(boxes()).toHaveLength(1)
  })

  it('a drag the device takes back (pointercancel) draws nothing', () => {
    openPreview()
    drag([0.1, 0.1], [0.6, 0.6], { end: 'pointerCancel' })
    expect(boxes()).toHaveLength(0)
    expect(stage().querySelector('[data-draft]')).toBeNull()
  })

  it('⛔ a touch on the picture is cancelled, so a quick box is not a fling to the browser (which eats the next tap)', () => {
    openPreview()
    const picture = stage()
    const touch = (type, on) => {
      const e = new Event(type, { bubbles: true, cancelable: true })
      on.dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(touch('touchstart', picture)).toBe(true)
    expect(touch('touchmove', picture)).toBe(true)
    // only on the picture: a touch on a button stays the browser's, or the button would take no tap at all
    expect(touch('touchstart', tool('Hide'))).toBe(false)
    expect(touch('touchmove', tool('Done'))).toBe(false)
    // the pointer events that draw the box are not touched by it
    drag([0.1, 0.1], [0.4, 0.4])
    expect(boxes()).toHaveLength(1)
    // and nothing is left on the picture once the preview has gone
    press(tool('Done'))
    expect(screen.queryByRole('dialog', { name: 'Your picture' })).toBeNull()
    expect(touch('touchstart', picture)).toBe(false)
    expect(touch('touchmove', picture)).toBe(false)
  })

  it('a second finger during a drag is ignored; the right button never draws', () => {
    openPreview()
    fireEvent.pointerDown(stage(), { pointerId: 1, button: 0, ...at(0.1, 0.1) })
    fireEvent.pointerDown(stage(), { pointerId: 2, button: 0, ...at(0.7, 0.7) })
    fireEvent.pointerMove(stage(), { pointerId: 2, ...at(0.9, 0.9) })
    fireEvent.pointerUp(stage(), { pointerId: 2, ...at(0.9, 0.9) })
    expect(boxes()).toHaveLength(0)
    fireEvent.pointerUp(stage(), { pointerId: 1, ...at(0.4, 0.4) })
    expect(boxes()).toEqual([{ id: 1, tool: 'highlight', x: 0.1, y: 0.1, w: 0.3, h: 0.3 }])
    drag([0.5, 0.5], [0.9, 0.9], { id: 3, button: 2 })
    expect(boxes()).toHaveLength(1)
  })
})

describe('the keyboard', () => {
  it('Enter or Space on a tool adds a box of it in the middle, 30 by 20 percent, and focuses it', () => {
    openPreview()
    keyPress(tool('Highlight'))
    expect(boxes()).toEqual([{ id: 1, tool: 'highlight', x: 0.35, y: 0.4, w: 0.3, h: 0.2 }])
    expect(document.activeElement).toBe(boxEls()[0])
    expect(said()).toBe('Highlight box added.')
    keyPress(tool('Hide'))
    expect(tool('Hide').getAttribute('aria-pressed')).toBe('true')
    expect(boxes()[1]).toMatchObject({ id: 2, tool: 'hide', x: 0.35, y: 0.4, w: 0.3, h: 0.2 })
    expect(document.activeElement).toBe(boxEls()[1])
    expect(said()).toBe('Hide box added.')
  })

  it('the way in without a drag on a touch screen: a press on the tool that is already on adds one too', () => {
    openPreview()
    press(tool('Highlight'))
    expect(boxes()).toHaveLength(1)
    expect(document.activeElement).toBe(boxEls()[0])
  })

  it('the arrow keys move a focused box 1 percent a press', () => {
    openPreview()
    keyPress(tool('Highlight'))
    const key = (k, more = {}) => fireEvent.keyDown(document.activeElement, { key: k, ...more })
    key('ArrowRight')
    expect(boxes()[0]).toMatchObject({ x: 0.36, y: 0.4, w: 0.3, h: 0.2 })
    key('ArrowDown')
    expect(boxes()[0]).toMatchObject({ x: 0.36, y: 0.41 })
    key('ArrowLeft'); key('ArrowLeft')
    expect(boxes()[0]).toMatchObject({ x: 0.34, y: 0.41 })
    key('ArrowUp')
    expect(boxes()[0]).toMatchObject({ x: 0.34, y: 0.4, w: 0.3, h: 0.2 })
    // the box is still the same element, and still has focus
    expect(document.activeElement).toBe(boxEls()[0])
    expect(boxEls()[0].style.left).toBe('34%')
  })

  it('Shift and the arrow keys resize it', () => {
    openPreview()
    keyPress(tool('Hide'))
    const key = (k) => fireEvent.keyDown(document.activeElement, { key: k, shiftKey: true })
    key('ArrowRight')
    expect(boxes()[0]).toMatchObject({ x: 0.35, y: 0.4, w: 0.31, h: 0.2 })
    key('ArrowDown')
    expect(boxes()[0]).toMatchObject({ w: 0.31, h: 0.21 })
    key('ArrowLeft'); key('ArrowUp'); key('ArrowUp')
    expect(boxes()[0]).toMatchObject({ x: 0.35, y: 0.4, w: 0.3, h: 0.19 })
  })

  it('the keys a box uses are not passed on to the page', () => {
    openPreview()
    keyPress(tool('Highlight'))
    const seenByDocument = vi.fn()
    document.addEventListener('keydown', seenByDocument)
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement, { key: 'Backspace' })
    document.removeEventListener('keydown', seenByDocument)
    expect(seenByDocument).not.toHaveBeenCalled()
  })

  it('Delete or Backspace removes the focused box; focus goes to its neighbour, then to the tool, never to the body', () => {
    openPreview()
    keyPress(tool('Highlight'))
    keyPress(tool('Hide'))
    keyPress(tool('Hide'))
    expect(boxEls().map((b) => b.getAttribute('aria-label'))).toEqual(['Highlight box 1', 'Hide box 2', 'Hide box 3'])
    boxEls()[1].focus()
    fireEvent.keyDown(document.activeElement, { key: 'Delete' })
    expect(boxes().map((b) => b.id)).toEqual([1, 3])
    expect(said()).toBe('Box removed.')
    // the one that took its place in the order, which is now box 2
    expect(document.activeElement).toBe(boxEls()[1])
    expect(document.activeElement.getAttribute('aria-label')).toBe('Hide box 2')
    fireEvent.keyDown(document.activeElement, { key: 'Backspace' })
    expect(document.activeElement.getAttribute('aria-label')).toBe('Highlight box 1')
    fireEvent.keyDown(document.activeElement, { key: 'Delete' })
    expect(boxes()).toHaveLength(0)
    expect(document.activeElement).toBe(tool('Hide'))            // the tool that is on
  })

  it('Ctrl Z and Cmd Z undo, from a box and from the buttons', () => {
    openPreview()
    keyPress(tool('Highlight'))
    keyPress(tool('Hide'))
    fireEvent.keyDown(document.activeElement, { key: 'z', ctrlKey: true })
    expect(boxes().map((b) => b.id)).toEqual([1])
    expect(said()).toBe('Undone.')
    tool('Hide').focus()
    fireEvent.keyDown(tool('Hide'), { key: 'Z', metaKey: true })
    expect(boxes()).toHaveLength(0)
    // a plain z, or Ctrl Shift Z, is not Undo
    keyPress(tool('Highlight'))
    fireEvent.keyDown(document.activeElement, { key: 'z' })
    fireEvent.keyDown(document.activeElement, { key: 'z', ctrlKey: true, shiftKey: true })
    expect(boxes()).toHaveLength(1)
  })

  it('⛔ no window or document key listener is added by the preview (the Sheet\'s own is the only one)', () => {
    const onDocument = vi.spyOn(document, 'addEventListener')
    const onWindow = vi.spyOn(window, 'addEventListener')
    openPreview()
    keyPress(tool('Highlight'))
    const keyed = (spy) => spy.mock.calls.filter(([type]) => /^key/.test(type))
    expect(keyed(onWindow)).toHaveLength(0)
    expect(keyed(onDocument)).toHaveLength(1)                   // components/mobile/Sheet.jsx: Escape and the Tab trap
  })

  it('Tab order: the boxes in the order they were made, then the four buttons', () => {
    openPreview(addBox(addBox(emptyBoxes(), 'hide', { x: 0.6, y: 0.6, w: 0.2, h: 0.2 }), 'highlight', { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }))
    const stops = [...dialog().querySelectorAll('[tabindex="0"], button')].filter((el) => el.getAttribute('aria-label') !== 'Close')
    expect(stops.map((el) => el.getAttribute('aria-label') || el.textContent)).toEqual(['Hide box 1', 'Highlight box 2', 'Highlight', 'Hide', 'Undo', 'Done'])
    expect(boxEls().every((b) => b.tabIndex === 0)).toBe(true)
  })
})

describe('Undo', () => {
  it('says it is off with nothing to undo, without being disabled, and a press then does nothing', () => {
    openPreview()
    expect(tool('Undo').getAttribute('aria-disabled')).toBe('true')
    expect(tool('Undo').disabled).toBe(false)
    press(tool('Undo'))
    expect(seen.changes).toBe(0)
    expect(said()).toBe('')
  })

  it('takes back the last thing done, one step at a time', () => {
    openPreview()
    drag([0.1, 0.1], [0.3, 0.3])
    drag([0.5, 0.5], [0.8, 0.8])
    expect(tool('Undo').hasAttribute('aria-disabled')).toBe(false)
    press(tool('Undo'))
    expect(boxes().map((b) => b.id)).toEqual([1])
    expect(said()).toBe('Undone.')
    press(tool('Undo'))
    expect(boxes()).toHaveLength(0)
    expect(tool('Undo').getAttribute('aria-disabled')).toBe('true')
  })

  it('a removed box comes back', () => {
    openPreview()
    keyPress(tool('Highlight'))
    fireEvent.keyDown(document.activeElement, { key: 'Delete' })
    expect(boxes()).toHaveLength(0)
    press(tool('Undo'))
    expect(boxes()).toEqual([{ id: 1, tool: 'highlight', x: 0.35, y: 0.4, w: 0.3, h: 0.2 }])
  })
})

describe('closing', () => {
  it('Done closes it, keeps the marks, and puts focus back on View', () => {
    const view = openPreview()
    drag([0.1, 0.1], [0.3, 0.3])
    tool('Done').focus()
    press(tool('Done'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(boxes()).toHaveLength(1)
    expect(document.activeElement).toBe(view)
  })

  it('Escape does the same', () => {
    const view = openPreview()
    keyPress(tool('Hide'))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(boxes()).toEqual([{ id: 1, tool: 'hide', x: 0.35, y: 0.4, w: 0.3, h: 0.2 }])
    expect(document.activeElement).toBe(view)
  })

  it('opened again, the marks are there, by name and in place', () => {
    openPreview()
    drag([0.1, 0.1], [0.3, 0.3])
    press(tool('Done'))
    fireEvent.click(screen.getByRole('button', { name: 'View the picture' }))
    expect(boxEls().map((b) => b.getAttribute('aria-label'))).toEqual(['Highlight box 1'])
    expect(boxEls()[0].style.left).toBe('10%')
    expect(tool('Highlight').getAttribute('aria-pressed')).toBe('true')
    expect(tool('Undo').hasAttribute('aria-disabled')).toBe(false)     // and Undo still knows them
  })
})
