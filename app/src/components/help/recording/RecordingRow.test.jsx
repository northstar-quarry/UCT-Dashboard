// The recording row of the report panel (recording/RecordingRow.jsx): the button, the card that asks, the recording
// once there is one, and where focus is at each step. The recorder itself is a stand-in (screenRecorder.test.js);
// the keeper is real.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const rec = vi.hoisted(() => ({ startRecording: vi.fn() }))
vi.mock('./screenRecorder', () => rec)

import { __resetSheetHistory } from '../../mobile/useSheetHistory'
import { restoreWindow, wide } from '../testing/reportWindow'
import RecordingRow from './RecordingRow'
import { createRecordingKeeper, makeClip } from './recordingKeeper'

const ABOUT = 'Up to 30 seconds of this tab, with no sound. It shows what you see, and you watch it before anything is sent.'
const row = () => document.querySelector('[data-recording-row]')
const state = () => row().getAttribute('data-state')
const add = () => screen.getByRole('button', { name: 'Record this tab' })
const start = () => screen.getByRole('button', { name: /Start recording|Waiting for your browser/ })
const hideSwitch = () => screen.getByRole('switch')
const clipOf = (seconds = 7, hidden = true, more) => makeClip(new Blob(['clip'], { type: 'video/webm' }), seconds, hidden, more)

const keepers = []
function mount(props = {}, patch = null) {
  const keeper = createRecordingKeeper()
  keepers.push(keeper)
  if (patch) keeper.set(patch)
  const onChange = vi.fn()
  const view = render(<RecordingRow keeper={keeper} onChange={onChange} {...props} />)
  return { keeper, onChange, ...view }
}
/** The chunk has arrived and Start has reached it. */
const started = () => waitFor(() => expect(rec.startRecording).toHaveBeenCalled())

beforeAll(async () => { await import('./screenRecorder') })
beforeEach(() => {
  __resetSheetHistory()
  wide()
  rec.startRecording.mockReset()
  URL.createObjectURL = vi.fn(() => 'blob:clip')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  cleanup()
  while (keepers.length) keepers.pop().release()
  restoreWindow()
  delete document.documentElement.dataset.privacy
  document.body.style.overflow = ''
})

describe('the button', () => {
  it('one quiet button, and nothing is asked of the browser by showing it', () => {
    const { onChange } = mount()
    expect(state()).toBe('button')
    expect(add()).toBeTruthy()
    expect(rec.startRecording).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenLastCalledWith({ attached: false, hidden: true, seconds: 0 })
  })

  it('while the report is being sent it takes no press', () => {
    const { keeper } = mount({ locked: true })
    expect(add().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(add())
    expect(keeper.get().phase).toBe('idle')
    expect(state()).toBe('button')
  })

  it('until the server has said whether a recording may be sent, and when it says no: nothing is shown or said', () => {
    const { rerender, keeper } = mount({ mode: 'pending' }, { line: 'a line that must not show' })
    expect(state()).toBe('waiting')
    expect(screen.queryByRole('button')).toBeNull()
    expect(row().textContent).toBe('')
    rerender(<RecordingRow keeper={keeper} mode="off" />)
    expect(state()).toBe('off')
    expect(screen.queryByRole('button')).toBeNull()
    expect(row().textContent).toBe('')
  })

  it('a browser that turned out not to record the tab: the button is gone and one line says why', () => {
    mount({}, { off: true, line: 'Recording isn’t available in this browser.' })
    expect(state()).toBe('gone')
    expect(screen.queryByRole('button')).toBeNull()
    expect(row().textContent).toBe('Recording isn’t available in this browser.')
  })
})

describe('the card that asks', () => {
  it('says what will be recorded, with "Hide my amounts" on, and Start has focus; still nothing is asked of the browser', () => {
    mount()
    fireEvent.click(add())
    expect(state()).toBe('ask')
    const card = screen.getByRole('group', { name: 'Record this tab' })
    expect(within(card).getByText(ABOUT)).toBeTruthy()
    expect(hideSwitch().getAttribute('aria-checked')).toBe('true')
    expect(within(card).getByText('Your amounts are covered while it records.')).toBeTruthy()
    expect(document.activeElement).toBe(start())
    expect(rec.startRecording).not.toHaveBeenCalled()
  })

  it('"Hide my amounts" can be switched off, and the card says what that means; it is on again for the next one', () => {
    const { keeper } = mount()
    fireEvent.click(add())
    fireEvent.click(hideSwitch())
    expect(keeper.get().hide).toBe(false)
    expect(hideSwitch().getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('Your amounts will be readable in the recording.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(add())
    expect(keeper.get().hide).toBe(true)
    expect(hideSwitch().getAttribute('aria-checked')).toBe('true')
  })

  it('with privacy mode on, the switch is on and locked, and says why', () => {
    document.documentElement.dataset.privacy = 'on'
    const { keeper } = mount()
    fireEvent.click(add())
    expect(hideSwitch().getAttribute('aria-checked')).toBe('true')
    expect(hideSwitch().disabled).toBe(true)
    expect(screen.getByText('On, as in your privacy setting.')).toBeTruthy()
    fireEvent.click(hideSwitch())
    expect(keeper.get().hide).toBe(true)
  })

  it('⛔ privacy mode turned on after the switch was set to off: what is recorded is what the switch shows (amounts hidden)', async () => {
    const { keeper } = mount()
    fireEvent.click(add())
    fireEvent.click(hideSwitch())
    expect(keeper.get().hide).toBe(false)                          // CONTROL: the member chose to show them
    document.documentElement.dataset.privacy = 'on'
    await waitFor(() => expect(hideSwitch().disabled).toBe(true))
    expect(hideSwitch().getAttribute('aria-checked')).toBe('true')
    let hiddenAtStart = null
    rec.startRecording.mockImplementation((k) => { hiddenAtStart = k.get().hide })
    fireEvent.click(start())
    await started()
    expect(hiddenAtStart).toBe(true)
  })

  it('Cancel, and Escape, go back to the button with focus on it; Escape goes no further (the panel stays)', () => {
    mount()
    fireEvent.click(add())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(state()).toBe('button')
    expect(document.activeElement).toBe(add())

    fireEvent.click(add())
    const outer = vi.fn()
    document.body.addEventListener('keydown', outer)
    fireEvent.keyDown(start(), { key: 'Escape' })
    document.body.removeEventListener('keydown', outer)
    expect(state()).toBe('button')
    expect(document.activeElement).toBe(add())
    expect(outer).not.toHaveBeenCalled()
  })

  it('Start hands the keeper to the recorder, once', async () => {
    const { keeper } = mount()
    fireEvent.click(add())
    fireEvent.click(start())
    await started()
    expect(rec.startRecording).toHaveBeenCalledTimes(1)
    expect(rec.startRecording).toHaveBeenCalledWith(keeper)
  })

  it('⛔ Start, then Cancel before the recorder\'s code has arrived: the browser is never asked', async () => {
    mount()
    fireEvent.click(add())
    fireEvent.click(start())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })
    expect(rec.startRecording).not.toHaveBeenCalled()
    expect(state()).toBe('button')
    // CONTROL: the next press of Start is its own, and does reach the recorder
    fireEvent.click(add())
    fireEvent.click(start())
    await started()
    expect(rec.startRecording).toHaveBeenCalledTimes(1)
  })

  it('⛔ Start, then the panel closes before the recorder\'s code has arrived: the same, the browser is never asked', async () => {
    const { unmount } = mount()
    fireEvent.click(add())
    fireEvent.click(start())
    unmount()
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })
    expect(rec.startRecording).not.toHaveBeenCalled()
  })

  it('⛔ the browser would not record the tab after Start: the line that says why has focus, never the page\'s body', async () => {
    const { keeper } = mount()
    fireEvent.click(add())
    fireEvent.click(start())
    await started()
    act(() => keeper.set({ phase: 'idle', off: true, line: 'Recording isn’t available in this browser.' }))
    expect(state()).toBe('gone')
    expect(screen.queryByRole('button')).toBeNull()
    const said = screen.getByText('Recording isn’t available in this browser.')
    expect(document.activeElement).toBe(said)
    expect(said.getAttribute('tabindex')).toBe('-1')              // reachable by the row, not a Tab stop
  })

  it('while the browser asks its own question Start says so, keeps focus, and takes no second press', async () => {
    const { keeper } = mount()
    fireEvent.click(add())
    fireEvent.click(start())
    await started()
    act(() => keeper.set({ phase: 'starting' }))
    expect(start().textContent).toBe('Waiting for your browser…')
    expect(start().getAttribute('aria-disabled')).toBe('true')
    expect(start().disabled).toBe(false)
    expect(document.activeElement).toBe(start())
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    fireEvent.click(start())
    expect(rec.startRecording).toHaveBeenCalledTimes(1)
  })

  it('the member said no to the browser: the card is still there, with one quiet line', async () => {
    const { keeper } = mount()
    fireEvent.click(add())
    fireEvent.click(start())
    await started()
    act(() => keeper.set({ phase: 'starting' }))
    act(() => keeper.set({ phase: 'ask', line: 'Nothing was recorded.' }))
    expect(state()).toBe('ask')
    expect(start().textContent).toBe('Start recording')
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain('Nothing was recorded.')
  })
})

describe('the recording', () => {
  /** Start pressed, the tab recorded, and the recording back in the keeper. */
  async function recorded(clip = clipOf()) {
    const mounted = mount()
    fireEvent.click(add())
    fireEvent.click(start())
    await started()
    act(() => mounted.keeper.set({ phase: 'countdown', left: 3 }))
    act(() => mounted.keeper.set({ phase: 'recording' }))
    act(() => mounted.keeper.set({ phase: 'idle', clip }))
    return mounted
  }

  it('shows its first frame, how long it is and that amounts are hidden, with Watch and Remove', async () => {
    const { onChange } = await recorded()
    expect(state()).toBe('ready')
    expect(row().textContent).toContain('Your recording')
    expect(row().textContent).toContain('0:07')
    expect(row().textContent).toContain('Amounts hidden')
    expect(row().querySelector('video').getAttribute('src')).toBe('blob:clip')
    expect(screen.getByRole('button', { name: 'Watch the recording' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove the recording' })).toBeTruthy()
    expect(onChange).toHaveBeenLastCalledWith({ attached: true, hidden: true, seconds: 7 })
  })

  it('one made with amounts showing says so', async () => {
    const { onChange } = await recorded(clipOf(12, false))
    expect(row().textContent).toContain('0:12')
    expect(row().textContent).toContain('Amounts showing')
    expect(onChange).toHaveBeenLastCalledWith({ attached: true, hidden: false, seconds: 12 })
  })

  it('⛔ when it arrives, focus is on Watch and a screen reader is told (the bar that held focus has gone)', async () => {
    await recorded()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Watch the recording' }))
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain('Your recording was added. You can watch it or remove it.')
  })

  it('one that was already there when the row mounted (it waits with its report) takes no focus and says nothing', () => {
    mount({}, { clip: clipOf(5, true, { waited: true }) })
    expect(state()).toBe('ready')
    expect(document.activeElement).toBe(document.body)
    expect(screen.getAllByRole('status').map((s) => s.textContent).join('')).toBe('')
  })

  it('Watch opens it large, with the browser\'s own player and no sound; closing puts focus back on Watch', async () => {
    await recorded()
    const watch = screen.getByRole('button', { name: 'Watch the recording' })
    fireEvent.click(watch)
    const dialog = await screen.findByRole('dialog', { name: 'Your recording' })
    const video = dialog.querySelector('video')
    expect(video.getAttribute('src')).toBe('blob:clip')
    expect(video.controls).toBe(true)
    expect(video.muted).toBe(true)
    expect(within(dialog).getByText('This is what goes with your report.')).toBeTruthy()
    expect(dialog.querySelector('[data-report-skip]')).not.toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(watch))
  })

  it('the first frame is a way to Watch too, for a pointer only', async () => {
    await recorded()
    const thumb = row().querySelector('[data-recording-thumb]')
    expect(thumb.getAttribute('aria-hidden')).toBe('true')
    expect(thumb.tabIndex).toBe(-1)
    fireEvent.click(thumb)
    expect(await screen.findByRole('dialog', { name: 'Your recording' })).toBeTruthy()
  })

  it('Remove takes it out: the button is back with focus on it, and nothing is said about a recording any more', async () => {
    const { keeper, onChange } = await recorded()
    fireEvent.click(screen.getByRole('button', { name: 'Remove the recording' }))
    expect(keeper.get().clip).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip')
    expect(state()).toBe('button')
    expect(document.activeElement).toBe(add())
    expect(onChange).toHaveBeenLastCalledWith({ attached: false, hidden: true, seconds: 0 })
    expect(screen.getAllByRole('status').map((s) => s.textContent).join('')).toBe('')
  })

  it('while the report is being sent it shows what goes and takes no press', async () => {
    const { keeper, rerender } = await recorded()
    rerender(<RecordingRow keeper={keeper} locked />)
    expect(state()).toBe('ready')
    expect(screen.queryByRole('button', { name: 'Watch the recording' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove the recording' })).toBeNull()
    expect(row().textContent).toContain('0:07')
  })

  it('nothing was kept (too short): the card is back with why, and focus on Start', async () => {
    const { keeper } = mount()
    fireEvent.click(add())
    fireEvent.click(start())
    await started()
    act(() => keeper.set({ phase: 'countdown', left: 3 }))
    act(() => { document.activeElement?.blur?.() })                // the panel was away: focus went with the bar
    act(() => keeper.set({ phase: 'ask', line: 'That was too short to keep. Try again.' }))
    expect(state()).toBe('ask')
    expect(document.activeElement).toBe(start())
  })
})
