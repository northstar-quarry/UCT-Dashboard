// The report panel with a recording of the tab (2026-12-26): who is offered one, the panel getting out of the way
// while it records and coming back whole, what the fold says, and the recording going after the words.
// The recorder is a stand-in the test drives through the panel's own keeper (recording/screenRecorder.test.js holds
// the real one); the row, the bar, the frame, the outbox and the drafts are real.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const shot = vi.hoisted(() => ({
  takePageShot: vi.fn(), preloadPageShot: vi.fn(), normalizeChosen: vi.fn(), flattenPicture: vi.fn(), shotErrors: vi.fn(),
}))
const rec = vi.hoisted(() => ({ startRecording: vi.fn(), keeper: null }))
vi.mock('./shot/pageShot', () => shot)
vi.mock('./recording/screenRecorder', () => ({ startRecording: rec.startRecording }))

import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'
import ReportPanel from './ReportPanel'
import { makeClip, openRecorders } from './recording/recordingKeeper'
import { resetDrafts } from './reportDraft'
import { OPTIONS_URL, REPORTS_URL, resetOptions } from './reportOutbox'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const WITH_RECORDING = 'The recording shows this tab as you saw it, so watch it first. Apart from the recording, nothing from your notes, amounts, watchlist names or passwords is sent.'
const WITH_BOTH = 'The picture and the recording show the app as you saw it, so look at both first. Apart from them, nothing from your notes, amounts, watchlist names or passwords is sent.'
const RECORDING_FAILED = 'Your report was sent. The recording didn’t upload.'
const UPLOAD_URL = '/api/auth/tickets/r_1/messages/m_1/recording?hidden=1&seconds=7'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sentWords = () => json({ id: 'r_1', message_id: 'm_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1_766_500_000 })
function server({ options = () => json({ picture: 'button', recording: 'on' }), words = () => sentWords() } = {}) {
  const calls = { words: [] }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    if (u === OPTIONS_URL) return options()
    if (u === REPORTS_URL) { calls.words.push(JSON.parse(init.body)); return words(calls.words.length) }
    throw new Error(`a request the panel should not make: ${u}`)
  })
  return calls
}
// The recording goes by XMLHttpRequest: a stand-in the test answers by hand.
const xhrs = []
class FakeXhr {
  constructor() { this.upload = {}; this.status = 0; this.responseText = ''; xhrs.push(this) }
  open(method, url) { this.method = method; this.url = url }
  send(body) { this.body = body }
  abort() { this.aborted = true; this.onabort?.() }
  progress(loaded, total) { this.upload.onprogress?.({ lengthComputable: true, loaded, total }) }
  answer(status, body = {}) { this.status = status; this.responseText = JSON.stringify(body); this.onload?.() }
  lose() { this.onerror?.() }
}

/** A Chromium that can share a tab, or (`false`) the browser this test runs in, which cannot. */
function browser(can) {
  if (!can) return
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(CHROME)
  Object.defineProperty(window.navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: () => Promise.resolve() } })
  window.MediaRecorder = Object.assign(function MediaRecorder() {}, { isTypeSupported: () => true })
}

const box = () => screen.getByRole('textbox')
const send = () => screen.getByRole('button', { name: /^Send/ })
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const row = () => document.querySelector('[data-recording-row]')
const rowState = () => row()?.getAttribute('data-state')
const bar = () => document.querySelector('[data-recording-bar]')
const addButton = () => screen.findByRole('button', { name: 'Record this tab' })
const receipt = () => screen.findByRole('heading', { name: 'Sent. Report 1042.' })
const clipState = () => document.querySelector('[data-recording-state]')
const clipLine = () => within(clipState()).getByRole('status').textContent
const openFold = () => fireEvent.click(screen.getByRole('button', { name: /^What we send/ }))
const foldValue = (label) => {
  const term = screen.queryAllByRole('term').find((t) => t.textContent === label)
  return term ? term.nextElementSibling.textContent : null
}
const turn = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })
const open = (props = {}) => render(<ReportPanel kind="problem" onClose={() => {}} {...props} />)
const aClip = (seconds = 7, hidden = true) => makeClip(new Blob(['clip'], { type: 'video/webm' }), seconds, hidden)

/** Record this tab, Start, and the recorder has the panel's keeper. */
async function pressStart() {
  fireEvent.click(await addButton())
  fireEvent.click(screen.getByRole('button', { name: 'Start recording' }))
  await waitFor(() => expect(rec.keeper).not.toBeNull())
  rec.keeper.session = { stop: vi.fn(), cancel: vi.fn() }
  return rec.keeper
}
/** ... the tab is recorded, and the recording is back in the panel. */
async function record(clip = aClip()) {
  const keeper = await pressStart()
  act(() => keeper.set({ phase: 'countdown', left: 3 }))
  act(() => keeper.set({ phase: 'recording', seconds: 0 }))
  act(() => { keeper.session = null; keeper.set({ phase: 'idle', clip }) })
  return keeper
}

beforeAll(async () => { await import('./shot/pageShot') })
beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetOptions()
  resetTrail()
  setPlaceDetail(null)
  wide()
  window.history.pushState({}, '', '/charts')
  xhrs.length = 0
  globalThis.XMLHttpRequest = FakeXhr
  rec.keeper = null
  rec.startRecording.mockReset().mockImplementation((keeper) => { rec.keeper = keeper })
  shot.takePageShot.mockReset().mockResolvedValue({ ok: true, blob: new Blob(['page'], { type: 'image/webp' }), type: 'image/webp', width: 1440, height: 900, ms: 640, copyMs: 300, masked: { amounts: 0, always: 0 }, hideAmounts: true })
  shot.preloadPageShot.mockReset().mockResolvedValue(undefined)
  shot.flattenPicture.mockReset().mockImplementation(async (blob) => blob)
  shot.shotErrors.mockReset().mockReturnValue(0)
  URL.createObjectURL = vi.fn(() => 'blob:clip')
  URL.revokeObjectURL = vi.fn()
  browser(true)
  server()
})
afterEach(() => {
  cleanup()
  resetDrafts()
  restoreWindow()
  vi.restoreAllMocks()
  delete window.navigator.mediaDevices
  delete window.MediaRecorder
  delete document.documentElement.dataset.privacy
  document.body.style.overflow = ''
})

describe('who is offered a recording', () => {
  it('a browser that can record one tab, once the server has said recordings are on: one quiet button beside "Add a picture"', async () => {
    open()
    const button = await addButton()
    const place = document.querySelector('[data-report-attach]')
    expect(place.contains(button)).toBe(true)
    expect(place.contains(await screen.findByRole('button', { name: 'Add a picture' }))).toBe(true)
    expect(rowState()).toBe('button')
    expect(rec.startRecording).not.toHaveBeenCalled()
  })

  it('a browser that cannot record one tab is never shown the row', async () => {
    vi.restoreAllMocks()                                           // the browser this test runs in
    delete window.navigator.mediaDevices
    server()
    open()
    await screen.findByRole('button', { name: 'Add a picture' })
    expect(row()).toBeNull()
  })

  it.each([
    ['says nothing about recordings (an older server)', { picture: 'button' }],
    ['says they are off', { picture: 'button', recording: 'off' }],
  ])('a server that %s: no button, and nothing is said about one', async (_what, body) => {
    server({ options: () => json(body) })
    open()
    await screen.findByRole('button', { name: 'Add a picture' })
    expect(screen.queryByRole('button', { name: 'Record this tab' })).toBeNull()
    expect(row()?.textContent || '').toBe('')
  })

  it('never from the error screen: there is no app left to show', async () => {
    open({ standalone: true })
    await turn()
    expect(row()).toBeNull()
  })

  it('an idea and a question are offered it too', async () => {
    open({ kind: 'idea' })
    expect(await addButton()).toBeTruthy()
  })
})

describe('⛔ the panel gets out of the way while the tab records, and comes back whole', () => {
  it('Start: the panel is gone from the page and a bar with Stop stands in its place; nothing is locked or inert', async () => {
    open()
    type('The chart froze when I changed the timeframe')
    const keeper = await pressStart()
    expect(screen.getByRole('dialog')).toBeTruthy()                 // the browser is asking: the panel is still up
    act(() => keeper.set({ phase: 'countdown', left: 3 }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bar()).not.toBeNull()
    expect(bar().textContent).toContain('Recording starts in 3')
    expect(document.querySelector('[inert]')).toBeNull()
    act(() => keeper.set({ phase: 'recording', seconds: 4 }))
    expect(bar().textContent).toContain('0:04')
    fireEvent.click(within(bar()).getByRole('button', { name: 'Stop' }))
    expect(keeper.session.stop).toHaveBeenCalledTimes(1)
  })

  it('back with the recording: the same text box with the same words, the bar gone, and focus on Watch', async () => {
    open()
    type('The chart froze when I changed the timeframe')
    const before = box()
    await record()
    expect(bar()).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
    expect(box()).toBe(before)
    expect(box().value).toBe('The chart froze when I changed the timeframe')
    expect(rowState()).toBe('ready')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Watch the recording' }))
  })

  it('⛔ the panel that comes back still takes a dropped picture: the file never opens in the tab over the report', async () => {
    shot.normalizeChosen.mockResolvedValue({ blob: new Blob(['chosen'], { type: 'image/webp' }), type: 'image/webp', width: 800, height: 600 })
    open()
    type('The chart froze when I changed the timeframe')
    const first = screen.getByRole('dialog', { name: 'Report a problem' })
    await record()
    const back = screen.getByRole('dialog', { name: 'Report a problem' })
    expect(back).not.toBe(first)                              // non-vacuity: the frame really is a new element
    const file = new File(['raw'], 'mine.png', { type: 'image/png' })
    const e = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(e, { dataTransfer: { types: ['Files'], files: [file], dropEffect: 'none' } })
    act(() => { within(back).getByRole('heading', { name: 'Report a problem' }).dispatchEvent(e) })
    expect(e.defaultPrevented).toBe(true)
    await waitFor(() => expect(document.querySelector('[data-picture-row]').getAttribute('data-state')).toBe('ready'))
    expect(shot.normalizeChosen).toHaveBeenCalledWith(file)
    expect(box().value).toBe('The chart froze when I changed the timeframe')
  })

  it('in a narrow window (the sheet) too: back with focus on Watch, and the sheet does not take it for itself', async () => {
    narrow()
    open()
    type('The chart froze')
    await record()
    const watch = screen.getByRole('button', { name: 'Watch the recording' })
    expect(screen.getByRole('dialog', { name: 'Report a problem' }).hasAttribute('data-sheet-panel')).toBe(true)
    expect(document.activeElement).toBe(watch)
    // the sheet looks at focus one frame after it opens (Sheet.jsx): it finds it inside and leaves it
    await turn()
    await act(async () => { await new Promise((resolve) => { requestAnimationFrame(() => resolve()) }) })
    expect(document.activeElement).toBe(watch)
  })

  it('while the recording is saved the bar stays, and the panel is back only once it is there', async () => {
    open()
    const keeper = await pressStart()
    act(() => keeper.set({ phase: 'recording', seconds: 9 }))
    act(() => keeper.set({ phase: 'saving' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bar().textContent).toContain('Saving your recording…')
    act(() => keeper.set({ phase: 'idle', clip: aClip(9) }))
    expect(bar()).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('the shortcut, or a Help door, pressed meanwhile stops the recording (what it has is kept) instead of closing the panel', async () => {
    open()
    const keeper = await pressStart()
    expect(ReportPanel.stopRecording()).toBe(false)                // CONTROL: nothing is live yet
    act(() => keeper.set({ phase: 'recording', seconds: 3 }))
    expect(ReportPanel.stopRecording()).toBe(true)
    expect(ReportPanel.takeFocus()).toBe(true)                     // true: the host must not close the panel
    expect(keeper.session.stop).toHaveBeenCalledTimes(2)
    expect(keeper.session.cancel).not.toHaveBeenCalled()
  })

  it('the panel closed while the tab records: the recording stops and nothing of it is kept', async () => {
    const { unmount } = open()
    const keeper = await pressStart()
    const session = keeper.session
    act(() => keeper.set({ phase: 'recording', seconds: 3 }))
    expect(openRecorders()).toBe(1)
    unmount()
    expect(session.cancel).toHaveBeenCalledTimes(1)
    expect(openRecorders()).toBe(0)
    expect(bar()).toBeNull()
  })

  it('⛔ another member takes the page while it records: it stops, the panel is back, and it holds no recording', async () => {
    open()
    const keeper = await pressStart()
    const session = keeper.session
    act(() => keeper.set({ phase: 'recording', seconds: 3 }))
    act(() => resetDrafts())
    expect(session.cancel).toHaveBeenCalledTimes(1)
    expect(bar()).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(keeper.get().clip).toBeNull()
    expect(rowState()).toBe('button')
  })
})

describe('"What we send"', () => {
  it('a Recording row in the member\'s words while there is one, and the last line is about the recording', async () => {
    open()
    await addButton()
    openFold()
    expect(foldValue('Recording')).toBeNull()
    await record()
    expect(foldValue('Recording')).toBe('This tab, 0:07, amounts hidden')
    expect(document.querySelector('[data-with-recording]').textContent).toBe(WITH_RECORDING)
    fireEvent.click(screen.getByRole('button', { name: 'Remove the recording' }))
    expect(foldValue('Recording')).toBeNull()
    expect(document.querySelector('[data-with-recording]')).toBeNull()
  })

  it('one made with amounts showing says so', async () => {
    open()
    await record(aClip(12, false))
    openFold()
    expect(foldValue('Recording')).toBe('This tab, 0:12, amounts showing')
  })

  it('with a picture as well, the last line is about both', async () => {
    open()
    await record()
    fireEvent.click(screen.getByRole('button', { name: 'Add a picture' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Picture of this page' }))
    await waitFor(() => expect(document.querySelector('[data-picture-row]').getAttribute('data-state')).toBe('ready'))
    openFold()
    expect(document.querySelector('[data-with-recording]').textContent).toBe(WITH_BOTH)
  })
})

describe('Send', () => {
  it('⛔ the words go first; the recording goes after them, under the report, and the receipt does not wait for it', async () => {
    const calls = server()
    open()
    type('The chart froze')
    await record()
    expect(xhrs).toHaveLength(0)
    fireEvent.click(send())
    await receipt()
    expect(calls.words).toHaveLength(1)
    expect(calls.words[0]).not.toHaveProperty('recording')         // the words carry no bytes
    expect(xhrs).toHaveLength(1)
    expect([xhrs[0].method, xhrs[0].url]).toEqual(['POST', UPLOAD_URL])
    expect(xhrs[0].body.get('file').name).toBe('recording.webm')
    expect(clipState().getAttribute('data-recording-state')).toBe('sending')
    expect(clipLine()).toBe('Adding your recording…')
  })

  it('the receipt shows how far along it is, then that it went', async () => {
    open()
    type('The chart froze')
    await record()
    fireEvent.click(send())
    await receipt()
    const fill = () => clipState().querySelector('span > span')
    act(() => xhrs[0].progress(500, 1000))
    expect(fill().style.transform).toBe('scaleX(0.5)')
    await act(async () => { xhrs[0].answer(200, { id: 'v_1' }); await Promise.resolve() })
    await waitFor(() => expect(clipLine()).toBe('Your recording went with it.'))
    expect(clipState().querySelector('span > span')).toBeNull()
  })

  it('once it is sent the panel holds no recording: its address is taken back', async () => {
    open()
    type('The chart froze')
    const keeper = await record()
    fireEvent.click(send())
    await receipt()
    expect(keeper.get().clip).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip')
  })

  it('it did not upload: the report stays sent, it says so as an alert, and "Try the recording again" repeats the upload only', async () => {
    const calls = server()
    open()
    type('The chart froze')
    await record()
    fireEvent.click(send())
    await receipt()
    await act(async () => { xhrs[0].lose(); await Promise.resolve() })
    expect((await screen.findByRole('alert')).textContent).toBe(RECORDING_FAILED)
    fireEvent.click(screen.getByRole('button', { name: 'Try the recording again' }))
    expect(xhrs).toHaveLength(2)
    expect(xhrs[1].url).toBe(UPLOAD_URL)
    expect(calls.words).toHaveLength(1)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Sent. Report 1042.' }))
    await act(async () => { xhrs[1].answer(200); await Promise.resolve() })
    await waitFor(() => expect(clipLine()).toBe('Your recording went with it.'))
  })

  it('recordings turned off on the server meanwhile (403): it says why, and no second try is offered', async () => {
    open()
    type('The chart froze')
    await record()
    fireEvent.click(send())
    await receipt()
    await act(async () => { xhrs[0].answer(403, { detail: 'Recordings are turned off for now' }); await Promise.resolve() })
    expect((await screen.findByRole('alert')).textContent).toBe(`${RECORDING_FAILED} Recordings are turned off for now.`)
    expect(screen.queryByRole('button', { name: 'Try the recording again' })).toBeNull()
  })

  it('the words did not send: the recording stays in the row for the next try, and nothing of it has left', async () => {
    server({ words: () => json({}, 500) })
    open()
    type('The chart froze')
    await record()
    fireEvent.click(send())
    expect((await screen.findByRole('alert')).textContent).toBe('It didn’t send. Your words are still here. Try again.')
    expect(rowState()).toBe('ready')
    expect(xhrs).toHaveLength(0)
  })

  it('a recording the member removed is not sent', async () => {
    open()
    type('The chart froze')
    await record()
    fireEvent.click(screen.getByRole('button', { name: 'Remove the recording' }))
    fireEvent.click(send())
    await receipt()
    expect(xhrs).toHaveLength(0)
    expect(clipState()).toBeNull()
  })

  it('while the words are on their way the row takes no press', async () => {
    let answer
    server({ words: () => new Promise((resolve) => { answer = resolve }) })
    open()
    type('The chart froze')
    await record()
    fireEvent.click(send())
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove the recording' })).toBeNull())
    expect(rowState()).toBe('ready')
    await act(async () => { answer(sentWords()) })
    await receipt()
  })
})

describe('the member changes their mind about the kind', () => {
  it('the recording goes with them to an idea or a question', async () => {
    open()
    await record()
    fireEvent.click(screen.getByRole('radio', { name: 'Idea' }))
    expect(await screen.findByRole('dialog', { name: 'Share an idea' })).toBeTruthy()
    expect(rowState()).toBe('ready')
    expect(row().textContent).toContain('0:07')
  })
})
