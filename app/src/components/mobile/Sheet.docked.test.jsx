// Lane R2 (the iPad two-pane): Sheet variant="docked" is a MODELESS panel beside a live page. These rails hold the
// difference from a sheet (nothing inert, no scroll lock, no Tab trap, aria-modal false, focus left on the page) and
// what it keeps (Escape on the top-most panel, the html attribute the shell makes room by).
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Sheet from './Sheet'
import { __resetSheetHistory } from './useSheetHistory'

beforeEach(() => { __resetSheetHistory() })
afterEach(() => { cleanup(); document.body.style.overflow = '' })
const frame = () => act(() => new Promise((r) => requestAnimationFrame(() => r())))

function Page({ variant = 'docked', onClose = () => {}, open = true }) {
  return (
    <>
      <main><button>a list row</button><button>another row</button></main>
      <Sheet open={open} onClose={onClose} variant={variant} title="NVDA"><button>inside</button></Sheet>
    </>
  )
}

test('the page beside a docked panel stays live: nothing inert, no scroll lock, not modal', async () => {
  render(<Page />)
  await frame()
  const panel = document.querySelector('[data-sheet-panel]')
  expect(panel.getAttribute('aria-modal')).toBe('false')
  expect(document.querySelector('main').closest('[inert]')).toBeNull()
  expect(document.querySelector('main').parentElement.hasAttribute('inert')).toBe(false)
  expect(document.body.style.overflow).toBe('')
  expect(document.documentElement.hasAttribute('data-sheet-docked')).toBe(true)
})

test('control: the same panel as a bottom sheet IS modal, locks the scroll and inerts the page', async () => {
  render(<Page variant="bottom-sheet" />)
  await frame()
  expect(document.querySelector('[data-sheet-panel]').getAttribute('aria-modal')).toBe('true')
  expect(document.body.style.overflow).toBe('hidden')
  expect(document.querySelector('main').closest('[inert]')).not.toBeNull()
  expect(document.documentElement.hasAttribute('data-sheet-docked')).toBe(false)
})

test('focus stays on the row the member picked, and Tab is not trapped in the panel', async () => {
  render(<Page />)
  const row = screen.getByText('a list row')
  row.focus()
  await frame()
  expect(document.activeElement).toBe(row)
  // Tab from the last control in the panel is left to the browser (a trap would wrap it to the first and preventDefault)
  const inside = screen.getByText('inside')
  inside.focus()
  const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  inside.dispatchEvent(ev)
  expect(ev.defaultPrevented).toBe(false)
})

test('Escape inside it closes it; a press on the page beside it does not; closing takes the html attribute away', async () => {
  const onClose = vi.fn()
  const { rerender } = render(<Page onClose={onClose} />)
  fireEvent.mouseDown(document.querySelector('[data-sheet-panel]').parentElement)
  expect(onClose).not.toHaveBeenCalled()
  const inside = screen.getByText('inside')
  inside.focus()
  fireEvent.keyDown(inside, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(1)
  rerender(<Page onClose={onClose} open={false} />)
  expect(document.documentElement.hasAttribute('data-sheet-docked')).toBe(false)
})

// (Help fix round, 2026-12-23) The page beside a docked panel is live, so its keys are its own. The panel used to take
// every Escape in the document: Escape pressed in a search box or a menu of the page closed the panel instead, and the
// page's own Escape never ran.
test('⛔ docked: Escape pressed in the page is the page\'s own; the panel stays, and the key is not taken from it', () => {
  const onClose = vi.fn()
  const pageHeard = vi.fn()
  render(<Page onClose={onClose} />)
  const row = screen.getByText('a list row')
  row.addEventListener('keydown', (e) => { if (e.key === 'Escape') pageHeard(e.defaultPrevented) })
  row.focus()
  const notPrevented = fireEvent.keyDown(row, { key: 'Escape' })
  expect(onClose).not.toHaveBeenCalled()
  expect(pageHeard).toHaveBeenCalledTimes(1)        // the page's own handler ran (the sheet listens in the capture phase)
  expect(pageHeard).toHaveBeenCalledWith(false)
  expect(notPrevented).toBe(true)
  expect(document.querySelector('[data-sheet-panel]')).not.toBeNull()
})

test('docked: with focus nowhere (on the body) Escape is not the panel\'s either', () => {
  const onClose = vi.fn()
  render(<Page onClose={onClose} />)
  expect(document.activeElement).toBe(document.body)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(onClose).not.toHaveBeenCalled()
})

test('docked: focus on the panel itself, or on anything in it, is inside', () => {
  const onClose = vi.fn()
  render(<Page onClose={onClose} />)
  const panel = document.querySelector('[data-sheet-panel]')
  panel.focus()
  fireEvent.keyDown(panel, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(1)
  screen.getByRole('button', { name: 'Close' }).focus()
  fireEvent.keyDown(document.activeElement, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(2)
})

test.each(['bottom-sheet', 'modal', 'fullscreen'])('CONTROL: a %s still answers Escape wherever focus is (the page under it is inert)', (variant) => {
  const onClose = vi.fn()
  render(<Page variant={variant} onClose={onClose} />)
  screen.getByText('a list row').focus()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('a sheet opened over the docked panel answers Escape first', () => {
  const dock = vi.fn()
  const top = vi.fn()
  render(<>
    <Sheet open onClose={dock} variant="docked" title="NVDA"><p>dock</p></Sheet>
    <Sheet open onClose={top} variant="bottom-sheet" title="Menu"><p>menu</p></Sheet>
  </>)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(top).toHaveBeenCalledTimes(1)
  expect(dock).not.toHaveBeenCalled()
})

// One fact in three files: where a panel docks (MQ.dockPane), and the shell rule that makes room for it. If the CSS
// query drifts from the JS one, the panel docks over a page that did not move (or the page moves for no panel).
test('the shell narrows <main> under exactly the query the panel docks by', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { MQ } = await import('../../styles/breakpoints')
  const css = fs.readFileSync(path.resolve(__dirname, '../Layout.module.css'), 'utf8')
  const at = css.indexOf(`@media ${MQ.dockPane}`)
  expect(at).toBeGreaterThan(-1)
  expect(css.slice(at, at + 200)).toMatch(/html\[data-sheet-docked\]\) \.main \{\s*margin-right: var\(--sheet-dock-w\)/)
})
