// A recording that went with a report, where a conversation shows it (ClipChip.jsx), and the player it opens
// (ClipSheet.jsx).
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { __resetSheetHistory } from '../../mobile/useSheetHistory'
import { restoreWindow, wide } from '../testing/reportWindow'
import ClipChip from './ClipChip'

const URL_1 = '/api/auth/tickets/t1/recordings/one.webm'
const clip = (more = {}) => ({ id: 'v1', url: URL_1, seconds: 7, hidden: true, messageId: 'm1', ...more })
const chip = () => document.querySelector('[data-recording-chip]')

beforeEach(() => { __resetSheetHistory(); wide() })
afterEach(() => { cleanup(); restoreWindow(); document.body.style.overflow = '' })

describe('the chip', () => {
  it('one button: what it is, how long it is and whether amounts were hidden, named for what a press does', () => {
    render(<ClipChip recording={clip()} />)
    const button = screen.getByRole('button', { name: 'Watch the recording, 0:07, amounts hidden' })
    expect(button).toBe(chip())
    expect(button.getAttribute('type')).toBe('button')
    expect(within(button).getByText('Your recording')).toBeTruthy()
    expect(within(button).getByText('0:07')).toBeTruthy()
    expect(within(button).getByText('Amounts hidden')).toBeTruthy()
  })

  it('its first frame is the recording itself: muted, never played here, never a tab stop, and only its start is asked for', () => {
    render(<ClipChip recording={clip()} />)
    const frame = chip().querySelector('video')
    expect(frame.getAttribute('src')).toBe(URL_1)
    expect(frame.getAttribute('preload')).toBe('metadata')
    expect(frame.muted).toBe(true)
    expect(frame.hasAttribute('controls')).toBe(false)
    expect(frame.getAttribute('tabindex')).toBe('-1')
    expect(frame.closest('[aria-hidden="true"]')).not.toBeNull()
  })

  it('one made with amounts showing says so; one whose length the browser did not say leaves the length out', () => {
    render(<ClipChip recording={clip({ hidden: false, seconds: 0 })} />)
    expect(screen.getByRole('button', { name: 'Watch the recording, amounts showing' })).toBeTruthy()
    expect(within(chip()).getByText('Amounts showing')).toBeTruthy()
    expect(within(chip()).queryByText('0:00')).toBeNull()
  })

  it('the team reads it under their own words', () => {
    render(<ClipChip recording={clip()} label="Member’s recording" hint="Recorded by the member and sent with this report." />)
    expect(within(chip()).getByText('Member’s recording')).toBeTruthy()
    fireEvent.click(chip())
    const sheet = screen.getByRole('dialog', { name: 'Member’s recording' })
    expect(within(sheet).getByText('Recorded by the member and sent with this report.')).toBeTruthy()
  })

  it.each([[null], [undefined], [{}], [{ url: '' }]])('with no recording to show (%j) it draws nothing', (recording) => {
    const { container } = render(<ClipChip recording={recording} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('the player', () => {
  it('a press opens it: the browser’s own player on the same file, muted, with a line that says what it is', () => {
    render(<ClipChip recording={clip()} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(chip())
    const sheet = screen.getByRole('dialog', { name: 'Your recording' })
    const video = sheet.querySelector('video')
    expect(video.getAttribute('src')).toBe(URL_1)
    expect(video.hasAttribute('controls')).toBe(true)
    expect(video.muted).toBe(true)
    expect(video.hasAttribute('playsinline')).toBe(true)
    expect(within(sheet).getByText('This went with your report.')).toBeTruthy()
    // the picture of a page never takes a picture of a player
    expect(video.closest('[data-report-skip]')).not.toBeNull()
  })

  it('Done closes it, and focus is back on the chip', () => {
    render(<ClipChip recording={clip()} />)
    chip().focus()
    fireEvent.click(chip())
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(chip())
  })

  it('a browser that cannot play the file says so in words, as an alert, instead of showing a dead player', () => {
    render(<ClipChip recording={clip()} />)
    fireEvent.click(chip())
    const sheet = screen.getByRole('dialog', { name: 'Your recording' })
    fireEvent.error(sheet.querySelector('video'))
    expect(within(sheet).getByRole('alert').textContent).toBe('This browser can’t play the recording. Chrome or Edge on a computer can.')
    expect(sheet.querySelector('video')).toBeNull()
    expect(within(sheet).getByRole('button', { name: 'Done' })).toBeTruthy()
  })

  it('a recording with no length in its file is taken to its end once, so the player has a timeline', () => {
    render(<ClipChip recording={clip()} />)
    fireEvent.click(chip())
    const video = screen.getByRole('dialog').querySelector('video')
    let at = 0
    Object.defineProperty(video, 'duration', { configurable: true, get: () => Infinity })
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => at, set: (v) => { at = v } })
    fireEvent.loadedMetadata(video)
    expect(at).toBeGreaterThan(1e100)
    fireEvent.timeUpdate(video)
    expect(at).toBe(0)
  })
})
