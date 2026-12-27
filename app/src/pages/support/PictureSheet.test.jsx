// A picture from a conversation, full size (PictureSheet.jsx): the app's Sheet, so it opens above the phone's top
// bar, its Close is clear of the notch, focus goes in and comes back, and Escape closes it.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import PictureSheet, {
  PICTURE_DELETE, PICTURE_DELETE_ASK, PICTURE_DELETE_FAILED, PICTURE_DELETE_NO, PICTURE_DELETE_YES, PICTURE_DELETING,
  PICTURE_DONE, PICTURE_TITLE,
} from './PictureSheet'

let phone
vi.mock('../../hooks/useBreakpoint', async (original) => ({ ...(await original()), useIsPhone: () => phone }))

beforeEach(() => { phone = false })

const ITEM = { id: 'a1', url: '/api/auth/tickets/t1/attachments/a1', filename: 'chart.png' }

/** A thumbnail that opens the picture, as a message's does, and a second control to tell "focus came back" apart. */
function Thread({ item = ITEM, onDelete }) {
  const [from, setFrom] = useState(null)
  return (
    <div data-testid="page">
      <button type="button" onClick={(e) => setFrom(e.currentTarget)}>Open picture chart.png</button>
      <button type="button">Something else</button>
      {from && <PictureSheet item={item} returnFocusTo={from} onClose={() => setFrom(null)} onDelete={onDelete} />}
    </div>
  )
}
const thumb = () => screen.getByRole('button', { name: 'Open picture chart.png' })
function openIt(props) {
  render(<Thread {...props} />)
  thumb().focus()
  fireEvent.click(thumb())
  return screen.getByRole('dialog', { name: PICTURE_TITLE })
}
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

describe('the picture, full size', () => {
  it('is a dialog named "Picture" holding the whole picture, named by its file', () => {
    const dialog = openIt()
    expect(PICTURE_TITLE).toBe('Picture')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const img = within(dialog).getByRole('img', { name: 'chart.png' })
    expect(img.getAttribute('src')).toBe(ITEM.url)
  })

  it('a picture with no file name is still named', () => {
    const dialog = openIt({ item: { id: 'a2', url: '/x' } })
    expect(within(dialog).getByRole('img', { name: 'Picture' })).toBeInTheDocument()
  })

  it('⛔ is drawn at the top of the document, not inside the page: nothing of the page (its fixed top bar) can sit over it', () => {
    const dialog = openIt()
    expect(screen.getByTestId('page').contains(dialog)).toBe(false)
    expect(document.body.contains(dialog)).toBe(true)
  })

  it('on a phone it takes the whole screen (the Sheet pads its head past the notch); wider, it is a window', () => {
    phone = true
    expect(openIt().className).toMatch(/panel_fullscreen/)
  })

  it('CONTROL: wider than a phone it is a window', () => {
    expect(openIt().className).toMatch(/panel_modal/)
  })

  it('focus goes into it when it opens', async () => {
    const dialog = openIt()
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
  })

  it.each([
    ['Close, in its head', (dialog) => fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))],
    ['Done, at its foot', (dialog) => fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DONE }))],
    ['Escape', (dialog) => fireEvent.keyDown(dialog.contains(document.activeElement) ? document.activeElement : dialog, { key: 'Escape' })],
  ])('%s closes it, and focus comes back to the thumbnail that opened it', async (_how, close) => {
    const dialog = openIt()
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    close(dialog)
    await closed()
    await waitFor(() => expect(document.activeElement).toBe(thumb()))
  })

  it('with no picture there is no dialog', () => {
    render(<PictureSheet item={null} onClose={() => {}} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

// 2026-12-27: the member's own picture can be deleted from here. The page decides whose it is (it passes onDelete
// only for a picture under a message the member wrote); this is the asking and the pressing.
describe('deleting it', () => {
  const del = (dialog) => within(dialog).getByRole('button', { name: PICTURE_DELETE })

  it('with no onDelete there is no Delete button (a picture of ours, or a place that cannot delete)', () => {
    const dialog = openIt()
    expect(within(dialog).queryByRole('button', { name: PICTURE_DELETE })).toBeNull()
  })

  it('the words: what is lost, and that it cannot come back', () => {
    expect(PICTURE_DELETE).toBe('Delete picture')
    expect(PICTURE_DELETE_ASK).toBe('Delete this picture? Support loses it too, and it can’t be brought back.')
    expect(PICTURE_DELETE_YES).toBe('Delete it')
    expect(PICTURE_DELETE_NO).toBe('Keep it')
  })

  it('⛔ the first press only asks: nothing is deleted, and "Keep it" has the focus', async () => {
    const onDelete = vi.fn(async () => true)
    const dialog = openIt({ onDelete })
    fireEvent.click(del(dialog))
    expect(onDelete).not.toHaveBeenCalled()
    expect(within(dialog).getByText(PICTURE_DELETE_ASK)).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: PICTURE_DONE })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: PICTURE_DELETE_NO })))
    // the picture is still there to look at while deciding
    expect(within(dialog).getByRole('img', { name: 'chart.png' })).toBeInTheDocument()
  })

  it('the question describes both buttons: a screen reader says it when focus lands on "Keep it"', () => {
    const dialog = openIt({ onDelete: vi.fn(async () => true) })
    fireEvent.click(del(dialog))
    const ask = within(dialog).getByText(PICTURE_DELETE_ASK)
    expect(ask.id).toBeTruthy()
    for (const name of [PICTURE_DELETE_NO, PICTURE_DELETE_YES]) {
      expect(within(dialog).getByRole('button', { name }).getAttribute('aria-describedby')).toBe(ask.id)
    }
  })

  it('⛔ while it is being deleted the sheet stays: Escape and Close wait for the answer, and a failure is said in it', async () => {
    let finish
    const onDelete = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    const dialog = openIt({ onDelete })
    fireEvent.click(del(dialog))
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_YES }))
    fireEvent.keyDown(dialog.contains(document.activeElement) ? document.activeElement : dialog, { key: 'Escape' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('dialog', { name: PICTURE_TITLE })).toBe(dialog)
    finish(false)
    expect((await within(dialog).findByRole('alert')).textContent).toBe(PICTURE_DELETE_FAILED)
    // CONTROL: it is not working any more, so Close closes it
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await closed()
  })

  it('"Keep it" goes back to the picture, with focus on Delete picture', async () => {
    const onDelete = vi.fn(async () => true)
    const dialog = openIt({ onDelete })
    fireEvent.click(del(dialog))
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_NO }))
    expect(onDelete).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(del(dialog)))
    expect(within(dialog).getByRole('button', { name: PICTURE_DONE })).toBeInTheDocument()
  })

  it('"Delete it" hands the picture to onDelete once, however many times it is pressed while it works', async () => {
    let finish
    const onDelete = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    const dialog = openIt({ onDelete })
    fireEvent.click(del(dialog))
    const yes = within(dialog).getByRole('button', { name: PICTURE_DELETE_YES })
    fireEvent.click(yes)
    const busy = within(dialog).getByRole('button', { name: PICTURE_DELETING })
    expect(busy.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(busy)
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_NO }))   // no way back mid-delete
    expect(within(dialog).getByRole('button', { name: PICTURE_DELETING })).toBeInTheDocument()
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onDelete).toHaveBeenCalledWith(ITEM)
    finish(true)
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1))
  })

  it.each([
    ['answers false', async () => false],
    ['throws', async () => { throw new Error('offline') }],
  ])('a delete that %s says so as an alert, and can be tried again or dropped', async (_how, answer) => {
    const onDelete = vi.fn(answer)
    const dialog = openIt({ onDelete })
    fireEvent.click(del(dialog))
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_YES }))
    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toBe(PICTURE_DELETE_FAILED)
    expect(within(dialog).getByRole('button', { name: PICTURE_DELETE_YES }).getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_YES }))
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(2))
    await within(dialog).findByRole('alert')
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_NO }))
    await waitFor(() => expect(del(dialog)).toBeInTheDocument())
  })
})

describe('its look (PictureSheet.module.css)', () => {
  const css = fs.readFileSync(fileURLToPath(import.meta.url).replace(/PictureSheet\.test\.jsx$/, 'PictureSheet.module.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const block = (query) => {
    const at = css.indexOf(query)
    return at < 0 ? '' : css.slice(at, css.indexOf('\n}', at))
  }

  it('Done is a full touch target on touch sizes and under any finger', () => {
    expect(block('@media (max-width: 1024px)')).toMatch(/\.done\s*\{[^}]*min-height:\s*var\(--tap-min\)/)
    expect(block('@media (pointer: coarse)')).toMatch(/\.done\s*\{[^}]*min-height:\s*var\(--tap-min\)/)
  })

  it('so are Delete picture and Delete it', () => {
    expect(block('@media (max-width: 1024px)')).toMatch(/\.quiet, \.danger\s*\{[^}]*min-height:\s*var\(--tap-min\)/)
    expect(block('@media (pointer: coarse)')).toMatch(/\.quiet, \.danger\s*\{[^}]*min-height:\s*var\(--tap-min\)/)
  })

  it('the whole picture stays in view: never wider than the sheet, never taller than the screen', () => {
    const img = /\.img\s*\{([^}]*)\}/.exec(css)?.[1] || ''
    expect(img).toMatch(/max-width:\s*100%/)
    expect(img).toMatch(/max-height:\s*calc\(100dvh - \d+px\)/)
    expect(img).toMatch(/object-fit:\s*contain/)
  })

  it('moves nothing and switches layout at the two house widths only', () => {
    expect(css).not.toMatch(/animation|@keyframes|transition/)
    const widths = [...css.matchAll(/(?:max|min)-width:\s*(\d+)px/g)].map((m) => m[1])
    expect(widths.every((w) => w === '640' || w === '1024')).toBe(true)
  })
})
