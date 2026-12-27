// A picture from a conversation, full size (PictureSheet.jsx): the app's Sheet, so it opens above the phone's top
// bar, its Close is clear of the notch, focus goes in and comes back, and Escape closes it.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import PictureSheet, { PICTURE_DONE, PICTURE_TITLE } from './PictureSheet'

let phone
vi.mock('../../hooks/useBreakpoint', async (original) => ({ ...(await original()), useIsPhone: () => phone }))

beforeEach(() => { phone = false })

const ITEM = { id: 'a1', url: '/api/auth/tickets/t1/attachments/a1', filename: 'chart.png' }

/** A thumbnail that opens the picture, as a message's does, and a second control to tell "focus came back" apart. */
function Thread({ item = ITEM }) {
  const [from, setFrom] = useState(null)
  return (
    <div data-testid="page">
      <button type="button" onClick={(e) => setFrom(e.currentTarget)}>Open picture chart.png</button>
      <button type="button">Something else</button>
      {from && <PictureSheet item={item} returnFocusTo={from} onClose={() => setFrom(null)} />}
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
