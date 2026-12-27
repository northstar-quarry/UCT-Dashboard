// A picture pasted into the report panel, or dropped on it (2026-12-26). It does exactly what "Choose a picture"
// does with the file: the same checks, the same words, the same keeper, and no picture is taken by itself after it.
// Pasted words go into the box as they always did. The capture is a stand-in, as in ReportPanel.picture.test.jsx.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const shot = vi.hoisted(() => ({
  takePageShot: vi.fn(), preloadPageShot: vi.fn(), normalizeChosen: vi.fn(), flattenPicture: vi.fn(), shotErrors: vi.fn(),
}))
const policy = vi.hoisted(() => ({ inputs: null }))
vi.mock('./shot/pageShot', () => shot)
vi.mock('./shot/shotPolicy', async (original) => ({ ...(await original()), noteShot: vi.fn(), shotInputs: () => policy.inputs }))
vi.mock('./PicturePreview', async () => {
  const { createElement } = await vi.importActual('react')
  return { default: () => createElement('div', { 'data-testid': 'preview' }) }
})

import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'
import ReportPanel, { REPORTS_URL } from './ReportPanel'
import { resetDrafts } from './reportDraft'
import { OPTIONS_URL, resetOptions } from './reportOutbox'
import { setReplyTime } from './replyTime'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

const CHROME = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', hardwareConcurrency: 8, deviceMemory: 8 }
const YOURS_ADDED = 'Your picture was added. You can view it or remove it.'
const BAD_FILE = 'That file isn’t a picture we can use. Choose a PNG, JPEG or WebP.'
const DROP_HERE = 'Drop the picture here'
const UPLOAD_URL = '/api/auth/tickets/r_1/messages/m_1/attachments'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
/** The server. `options` says whether a picture is taken by itself ('auto'), on a press ('button') or never ('off'). */
function server({ options = () => json({ picture: 'button' }), words = () => json({ id: 'r_1', message_id: 'm_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1_766_500_000 }) } = {}) {
  const calls = { words: [], uploads: [] }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    if (u === OPTIONS_URL) return options()
    if (u === REPORTS_URL) { calls.words.push(JSON.parse(init.body)); return words() }
    if (u.startsWith(UPLOAD_URL)) { calls.uploads.push({ url: u, init }); return json({ id: 'a_1', filename: 'picture.webp', width: 800, height: 600, url: '/api/auth/attachments/a_1', created: 1 }) }
    throw new Error(`a request the panel should not make: ${u}`)
  })
  return calls
}

const png = (name = 'mine.png') => new File(['raw'], name, { type: 'image/png' })
const clip = ({ text = '', files = [] } = {}) => ({
  getData: (kind) => (kind === 'text/plain' ? text : ''),
  items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
  files,
})
const carried = (files = [png()], types = ['Files']) => ({ types, files, dropEffect: 'none' })
function fire(el, type, extra = {}) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(e, extra)
  act(() => { el.dispatchEvent(e) })
  return e
}
const paste = (el, what) => fire(el, 'paste', { clipboardData: clip(what) })

const dialog = () => screen.getByRole('dialog')
const box = () => screen.getByRole('textbox')
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const row = () => document.querySelector('[data-picture-row]')
const rowState = () => row()?.getAttribute('data-state')
const rowSays = () => within(row()).getAllByRole('status').map((s) => s.textContent).filter(Boolean)
const dropLine = () => document.querySelector('[data-report-drop-line]')
const marked = () => dialog().hasAttribute('data-report-drop')
const open = (props = {}) => render(<ReportPanel kind="problem" onClose={() => {}} {...props} />)
const ready = () => waitFor(() => expect(rowState()).toBe('button'))
const hasPicture = () => waitFor(() => expect(rowState()).toBe('ready'))
const turn = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })

beforeAll(async () => {
  await import('./shot/pageShot')
  await import('./PicturePreview')
})
beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetOptions()
  resetTrail()
  setPlaceDetail(null)
  setReplyTime(null)
  wide()
  window.history.pushState({}, '', '/charts')
  policy.inputs = { pathname: '/charts', width: 1440, coarse: false, nav: CHROME, mem: { v: 1, runs: [] }, now: Date.now() }
  shot.takePageShot.mockReset().mockImplementation(async () => ({ ok: true, blob: new Blob(['page'], { type: 'image/webp' }), type: 'image/webp', width: 1440, height: 900, ms: 640, copyMs: 300, masked: { amounts: 2, always: 1 }, hideAmounts: true }))
  shot.preloadPageShot.mockReset().mockResolvedValue(undefined)
  shot.normalizeChosen.mockReset().mockResolvedValue({ blob: new Blob(['chosen'], { type: 'image/webp' }), type: 'image/webp', width: 800, height: 600 })
  shot.flattenPicture.mockReset().mockImplementation(async (blob) => blob)
  shot.shotErrors.mockReset().mockReturnValue(0)
  URL.createObjectURL = vi.fn(() => 'blob:picture')
  URL.revokeObjectURL = vi.fn()
  server()
})
afterEach(() => {
  cleanup()
  setPlaceDetail(null)
  restoreWindow()
  delete URL.createObjectURL
  delete URL.revokeObjectURL
  window.history.pushState({}, '', '/')
  vi.restoreAllMocks()
})

describe('a picture pasted while the panel is open', () => {
  it('is what "Choose a picture" does with the file: checked, shown as "Your picture", and sent as one the member chose', async () => {
    const calls = server()
    open()
    await ready()
    const file = png()
    const e = paste(box(), { files: [file] })
    expect(e.defaultPrevented).toBe(true)
    await hasPicture()
    expect(shot.normalizeChosen).toHaveBeenCalledWith(file)              // redrawn through a canvas, like a chosen one
    expect(within(row()).getByText('Your picture')).toBeTruthy()
    expect(within(row()).getByRole('button', { name: 'Remove the picture' })).toBeTruthy()
    type('See my picture')
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }))
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(calls.uploads[0].url).toBe(`${UPLOAD_URL}?report=1&hidden=0&source=chosen`)
    expect(await calls.uploads[0].init.body.get('file').text()).toBe('chosen')
    expect(calls.words[0].context.shot).toBe('chosen')
  })

  it('no button of the row was pressed: focus stays in the box, and a screen reader is told the picture is there', async () => {
    open()
    await ready()
    expect(document.activeElement).toBe(box())
    paste(box(), { files: [png()] })
    await hasPicture()
    expect(document.activeElement).toBe(box())
    expect(rowSays()).toEqual([YOURS_ADDED])
  })

  it('⛔ pasted words go into the box as before: the paste is not touched and no picture is looked for', async () => {
    open()
    await ready()
    const e = paste(box(), { text: 'The chart froze when I changed the timeframe.' })
    expect(e.defaultPrevented).toBe(false)
    // words copied with a picture of themselves (a spreadsheet does this) are words too
    expect(paste(box(), { text: 'AAPL 182.10', files: [png()] }).defaultPrevented).toBe(false)
    await turn()
    expect(shot.normalizeChosen).not.toHaveBeenCalled()
    expect(rowState()).toBe('button')
  })

  it('it takes the place of a picture of the page, and ⛔ no picture is taken by itself after it, also once it is removed', async () => {
    server({ options: () => json({ picture: 'auto' }) })
    open()
    await hasPicture()
    expect(within(row()).getByText('Picture of this page')).toBeTruthy()
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)
    paste(box(), { files: [png()] })
    await waitFor(() => expect(within(row()).getByText('Your picture')).toBeTruthy())
    fireEvent.click(within(row()).getByRole('button', { name: 'Remove the picture' }))
    await turn()
    expect(rowState()).toBe('button')
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)
  })

  it('a file that is not a picture gets the row\'s own sentence, and nothing is attached', async () => {
    shot.normalizeChosen.mockResolvedValue(null)
    open()
    await ready()
    paste(box(), { files: [new File(['%PDF'], 'statement.pdf', { type: 'application/pdf' })] })
    await waitFor(() => expect(rowSays()).toEqual([BAD_FILE]))
    expect(rowState()).toBe('button')
  })

  it('of several, the first picture is the one taken (a report carries one)', async () => {
    open()
    await ready()
    const first = png('first.png')
    paste(box(), { files: [new File(['%PDF'], 'statement.pdf', { type: 'application/pdf' }), first, png('second.png')] })
    await hasPicture()
    expect(shot.normalizeChosen).toHaveBeenCalledTimes(1)
    expect(shot.normalizeChosen).toHaveBeenCalledWith(first)
  })

  it('a paste somewhere else on the page is not the panel\'s', async () => {
    open()
    await ready()
    const field = document.createElement('input')
    document.body.appendChild(field)
    try {
      const e = paste(field, { files: [png()] })
      await turn()
      expect(e.defaultPrevented).toBe(false)
      expect(shot.normalizeChosen).not.toHaveBeenCalled()
    } finally { field.remove() }
  })
})

describe('a picture dropped on the panel', () => {
  it('anywhere on it, not only on the box: it is the member\'s picture', async () => {
    open()
    await ready()
    const file = png()
    const title = within(dialog()).getByRole('heading', { name: 'Report a problem' })
    const e = fire(title, 'drop', { dataTransfer: carried([file]) })
    expect(e.defaultPrevented).toBe(true)
    await hasPicture()
    expect(shot.normalizeChosen).toHaveBeenCalledWith(file)
    expect(within(row()).getByText('Your picture')).toBeTruthy()
    expect(rowSays()).toEqual([YOURS_ADDED])
  })

  it('while a file is over it the panel wears a quiet outline and says "Drop the picture here"; both go when it leaves', async () => {
    open()
    await ready()
    expect(marked()).toBe(false)
    expect(dropLine()).toBeNull()
    const dt = carried()
    fire(dialog(), 'dragenter', { dataTransfer: dt })
    fire(box(), 'dragenter', { dataTransfer: dt })
    fire(dialog(), 'dragleave', { dataTransfer: dt })
    expect(marked()).toBe(true)
    expect(dropLine().textContent).toBe(DROP_HERE)
    expect(fire(box(), 'dragover', { dataTransfer: dt }).defaultPrevented).toBe(true)
    expect(dt.dropEffect).toBe('copy')
    fire(box(), 'dragleave', { dataTransfer: dt })
    expect(marked()).toBe(false)
    expect(dropLine()).toBeNull()
  })

  it('the line stands where the counter stands, and the counter is back when the file has gone', async () => {
    open()
    await ready()
    type('x'.repeat(box().maxLength - 50))
    const count = () => document.querySelector('[data-report-count]')
    expect(count().textContent).toBe('50 left')
    const dt = carried()
    fire(box(), 'dragenter', { dataTransfer: dt })
    expect(dropLine()).toBeTruthy()
    expect(count()).toBeNull()
    fire(box(), 'drop', { dataTransfer: dt })
    expect(dropLine()).toBeNull()
    expect(count().textContent).toBe('50 left')
    expect(marked()).toBe(false)
  })

  it('words or a link dragged over the panel are left to the page', async () => {
    open()
    await ready()
    const dt = carried([], ['text/plain'])
    expect(fire(box(), 'dragenter', { dataTransfer: dt }).defaultPrevented).toBe(false)
    expect(fire(box(), 'drop', { dataTransfer: dt }).defaultPrevented).toBe(false)
    expect(marked()).toBe(false)
  })
})

describe('⛔ where "Choose a picture" would not take a file, neither do a paste and a drop', () => {
  it('while the server has not yet said whether pictures are on: a paste is left alone, a drop is refused', async () => {
    let say
    server({ options: () => new Promise((resolve) => { say = () => resolve(json({ picture: 'button' })) }) })
    open()
    await waitFor(() => expect(rowState()).toBe('waiting'))
    expect(paste(box(), { files: [png()] }).defaultPrevented).toBe(false)
    const dt = carried()
    fire(box(), 'dragenter', { dataTransfer: dt })
    expect(marked()).toBe(false)
    expect(dropLine()).toBeNull()
    fire(box(), 'dragover', { dataTransfer: dt })
    expect(dt.dropEffect).toBe('none')
    // refused, and still never left to the browser: it would open the file in this tab and the words would be gone
    expect(fire(box(), 'drop', { dataTransfer: dt }).defaultPrevented).toBe(true)
    await turn()
    expect(shot.normalizeChosen).not.toHaveBeenCalled()
    await act(async () => { say() })
    await ready()
    paste(box(), { files: [png()] })
    await hasPicture()
  })

  it('with pictures turned off', async () => {
    server({ options: () => json({ picture: 'off' }) })
    open()
    await waitFor(() => expect(rowState()).toBe('off'))
    expect(paste(box(), { files: [png()] }).defaultPrevented).toBe(false)
    const dt = carried()
    fire(box(), 'dragenter', { dataTransfer: dt })
    expect(marked()).toBe(false)
    expect(fire(box(), 'drop', { dataTransfer: dt }).defaultPrevented).toBe(true)
    await turn()
    expect(shot.normalizeChosen).not.toHaveBeenCalled()
  })

  it('while the report is being sent, and on its receipt', async () => {
    let answer
    server({ words: () => new Promise((resolve) => { answer = () => resolve(json({ id: 'r_1', message_id: 'm_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1 })) }) })
    open()
    await ready()
    type('The chart froze')
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }))
    await waitFor(() => expect(answer).toBeTruthy())
    expect(paste(box(), { files: [png()] }).defaultPrevented).toBe(false)
    const dt = carried()
    fire(box(), 'dragenter', { dataTransfer: dt })
    expect(marked()).toBe(false)
    expect(fire(box(), 'drop', { dataTransfer: dt }).defaultPrevented).toBe(true)
    await act(async () => { answer() })
    const heading = await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    fire(heading, 'dragenter', { dataTransfer: dt })
    expect(marked()).toBe(false)
    expect(fire(heading, 'drop', { dataTransfer: dt }).defaultPrevented).toBe(true)
    await turn()
    expect(shot.normalizeChosen).not.toHaveBeenCalled()
  })
})

describe('on a phone or a tablet (the sheet)', () => {
  it('a pasted picture and a dropped one are taken the same way', async () => {
    narrow()
    open()
    await ready()
    paste(box(), { files: [png()] })
    await hasPicture()
    expect(within(row()).getByText('Your picture')).toBeTruthy()
    fireEvent.click(within(row()).getByRole('button', { name: 'Remove the picture' }))
    await ready()
    const dt = carried()
    fire(box(), 'dragenter', { dataTransfer: dt })
    expect(marked()).toBe(true)
    expect(dropLine().textContent).toBe(DROP_HERE)
    fire(box(), 'drop', { dataTransfer: dt })
    await hasPicture()
    expect(marked()).toBe(false)
  })
})

describe('where it listens, and how a member finds out', () => {
  it('⛔ on the panel\'s own element: opening the panel adds no paste or drag listener to the document or the window', async () => {
    const onDocument = vi.spyOn(document, 'addEventListener')
    const onWindow = vi.spyOn(window, 'addEventListener')
    open()
    await ready()
    const ours = (spy) => spy.mock.calls.map((c) => c[0]).filter((t) => /^(paste|drop|drag)/.test(t))
    expect(ours(onDocument)).toEqual([])
    expect(ours(onWindow)).toEqual([])
  })

  it('closing the panel takes its outline with it', async () => {
    const view = open()
    await ready()
    const panel = dialog()
    fire(box(), 'dragenter', { dataTransfer: carried() })
    expect(panel.hasAttribute('data-report-drop')).toBe(true)
    view.unmount()
    expect(panel.hasAttribute('data-report-drop')).toBe(false)
  })

  it('"Add a picture" says it on hover, and the two buttons say it under them', async () => {
    open()
    await ready()
    const add = within(row()).getByRole('button', { name: 'Add a picture' })
    expect(add.getAttribute('title')).toBe('Choose a picture, or paste or drop one here')
    fireEvent.click(add)
    expect(within(row()).getByText('Or paste or drop one. You see it before it is sent.')).toBeTruthy()
  })
})
