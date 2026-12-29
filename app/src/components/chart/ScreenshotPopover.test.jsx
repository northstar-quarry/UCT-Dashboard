// The chart's Share window (ScreenshotPopover.jsx): the keyboard, the two ways to close it, and what it says after each press.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../SendToPhone', () => ({ default: () => null }))
import ScreenshotPopover from './ScreenshotPopover'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); document.documentElement.removeAttribute('data-journal-page') })
const show = (props) => {
  const f = { onDownload: vi.fn(), onCopy: vi.fn(async () => true), onShare: vi.fn(), onClose: vi.fn(), ...props }
  const view = render(<ScreenshotPopover {...f} />)
  act(() => { vi.advanceTimersByTime(1) })
  return { ...f, ...view }
}

describe('the Share window', () => {
  it('takes the keyboard and gives it back to the button that opened it', () => {
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    const { unmount } = show()
    expect(screen.getByRole('button', { name: /Download PNG/ })).toHaveFocus()
    unmount()
    expect(opener).toHaveFocus()
    opener.remove()
  })
  it('closes on Escape and on a press beside it, never on one inside', () => {
    const { onClose } = show()
    fireEvent.pointerDown(screen.getByRole('dialog', { name: 'Share chart' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(document.body)
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })
  it('says what happened, and what to do when a copy did not work', async () => {
    const { onCopy } = show({ onCopy: vi.fn(async () => false) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy to Clipboard' })) })
    expect(onCopy).toHaveBeenCalledTimes(1)
    expect(screen.getByText("Couldn't copy the image. Download it instead.")).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(2100) })
    expect(screen.queryByText("Couldn't copy the image. Download it instead.")).toBeNull()
  })
  it('wears the page\'s theme inside the Journal and stays the chart\'s own dark one elsewhere', () => {
    const { unmount } = show()
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-menus')
    unmount()
    document.documentElement.setAttribute('data-journal-page', '')
    show()
    expect(screen.getByRole('dialog')).toHaveAttribute('data-menus', 'theme')
  })
})
