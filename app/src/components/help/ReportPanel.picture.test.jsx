// The report panel with a picture (Release 3 spec B2, B3, B6; rulings R3-2, R3-3, R3-8): the words go first, the
// picture after them and under them, the fold says what goes, and nothing goes that the member has not seen.
// The capture itself is a stand-in (shot/pageShot.test.js); the row, the panel, the outbox and the drafts are real.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const shot = vi.hoisted(() => ({
  takePageShot: vi.fn(), preloadPageShot: vi.fn(), normalizeChosen: vi.fn(), flattenPicture: vi.fn(), shotErrors: vi.fn(),
}))
const preview = vi.hoisted(() => ({ props: null }))
const policy = vi.hoisted(() => ({ inputs: null }))
vi.mock('./shot/pageShot', () => shot)
vi.mock('./shot/shotPolicy', async (original) => ({ ...(await original()), noteShot: vi.fn(), shotInputs: () => policy.inputs }))
vi.mock('./PicturePreview', async () => {
  const { createElement } = await vi.importActual('react')
  return { default: (props) => { preview.props = props; return createElement('div', { 'data-testid': 'preview' }) } }
})

import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'
import { TOO_MANY_LINE } from '../../lib/supportLimits'
import ReportPanel, { REPORTS_URL } from './ReportPanel'
import { addBox } from './pictureBoxes'
import { openKeepers } from './pictureKeeper'
import { resetDrafts } from './reportDraft'
import { OPTIONS_URL, REPORTS_URL as OUTBOX_REPORTS_URL, pictureUrl, resetOptions } from './reportOutbox'
import { flip, narrow, restoreWindow, wide } from './testing/reportWindow'

const CHROME = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', hardwareConcurrency: 8, deviceMemory: 8 }
const SENDING_PICTURE = 'Adding your picture…'
const PICTURE_WENT = 'Your picture went with it.'
const PICTURE_FAILED = 'Your report was sent. The picture didn’t upload.'
const WITH_PICTURE = 'The picture shows this page as you see it, so look at it first. Apart from the picture, nothing from your notes, amounts, watchlist names or passwords is sent.'
const FAILED = 'It didn’t send. Your words are still here. Try again.'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sentWords = () => json({ id: 'r_1', message_id: 'm_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1_766_500_000 })
const stored = () => json({ id: 'a_1', filename: 'picture.webp', width: 1440, height: 900, url: '/api/auth/attachments/a_1', created: 1_766_500_001 })
const UPLOAD_URL = '/api/auth/tickets/r_1/messages/m_1/attachments'

/** The server, as this release's contract says it answers. Each answer can be replaced; `calls` is what was asked. */
function server({ options = () => json({ picture: 'auto' }), words = () => sentWords(), upload = () => stored() } = {}) {
  const calls = { order: [], options: 0, words: [], uploads: [] }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    if (u === OPTIONS_URL) { calls.options += 1; calls.order.push('options'); return options(calls.options) }
    if (u === REPORTS_URL) { calls.words.push(JSON.parse(init.body)); calls.order.push('words'); return words(calls.words.length) }
    if (u.startsWith(UPLOAD_URL)) { calls.uploads.push({ url: u, init }); calls.order.push('picture'); return upload(calls.uploads.length) }
    throw new Error(`a request the panel should not make: ${u}`)
  })
  return calls
}
const picture = (extra = {}) => ({
  ok: true, blob: new Blob(['page'], { type: 'image/webp' }), type: 'image/webp', width: 1440, height: 900, ms: 640, copyMs: 300,
  masked: { amounts: 2, always: 1 }, hideAmounts: true, ...extra,
})
function heldShots() {
  const h = { shots: [] }
  shot.takePageShot.mockImplementation((opts) => new Promise((resolve) => { h.shots.push({ opts, answer: resolve }) }))
  return h
}

const box = () => screen.getByRole('textbox')
const send = () => screen.getByRole('button', { name: /^Send/ })
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const row = () => document.querySelector('[data-picture-row]')
const rowState = () => row()?.getAttribute('data-state')
const hasPicture = () => waitFor(() => expect(rowState()).toBe('ready'))
const receipt = () => screen.findByRole('heading', { name: 'Sent. Report 1042.' })
const pictureState = () => document.querySelector('[data-picture-state]')
const pictureLine = () => within(pictureState()).getByRole('status').textContent
const uploadedFile = (call) => call.init.body.get('file')
const openFold = () => fireEvent.click(screen.getByRole('button', { name: /^What we send/ }))
const foldValue = (label) => {
  const term = screen.getAllByRole('term').find((t) => t.textContent === label)
  return term ? term.nextElementSibling.textContent : null
}
const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
/** A turn of the event loop (the outbox lets a picture go a turn after its panel has closed). */
const turn = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })
const open = (props = {}) => render(<ReportPanel kind="problem" onClose={() => {}} {...props} />)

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
  wide()
  window.history.pushState({}, '', '/charts')
  policy.inputs = { pathname: '/charts', width: 1440, coarse: false, nav: CHROME, mem: { v: 1, runs: [] }, now: Date.now() }
  preview.props = null
  shot.takePageShot.mockReset().mockImplementation(async () => picture())
  shot.preloadPageShot.mockReset().mockResolvedValue(undefined)
  shot.normalizeChosen.mockReset().mockResolvedValue({ blob: new Blob(['chosen'], { type: 'image/webp' }), type: 'image/webp', width: 800, height: 600 })
  shot.flattenPicture.mockReset().mockImplementation(async (blob, list) => (list && list.length ? new Blob(['flat'], { type: 'image/webp' }) : blob))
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

describe('one address for the words', () => {
  it('the panel\'s REPORTS_URL is the one the outbox posts to', () => {
    expect(REPORTS_URL).toBe(OUTBOX_REPORTS_URL)
    expect(REPORTS_URL).toBe('/api/auth/reports')
  })

  it('the picture goes under the report\'s first message, flagged as a report\'s picture', () => {
    expect(pictureUrl('r_1', 'm_1', { hidden: true, source: 'page' })).toBe(`${UPLOAD_URL}?report=1&hidden=1&source=page`)
    expect(pictureUrl('r_1', 'm_1', { hidden: false, source: 'chosen' })).toBe(`${UPLOAD_URL}?report=1&hidden=0&source=chosen`)
    // ids are never trusted to be plain; an unknown source is a page's
    expect(pictureUrl('r/1', 'm?1', { source: 'elsewhere' })).toBe('/api/auth/tickets/r%2F1/messages/m%3F1/attachments?report=1&hidden=0&source=page')
  })
})

describe('⛔ the words go first, then the picture', () => {
  it('the report is posted; its receipt shows at once; then the picture is uploaded with message_id, report=1, hidden and source', async () => {
    let finish
    const calls = server({ upload: () => new Promise((resolve) => { finish = () => resolve(stored()) }) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    // the receipt did not wait for the picture
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(calls.order).toEqual(['options', 'words', 'picture'])
    expect(pictureState().getAttribute('data-picture-state')).toBe('sending')
    expect(pictureLine()).toBe(SENDING_PICTURE)
    // the words, exactly as in Release 2, with the one word that says a picture of the page is attached
    expect(calls.words).toHaveLength(1)
    expect(calls.words[0]).toMatchObject({ kind: 'problem', message: 'The chart froze' })
    expect(calls.words[0].token).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(calls.words[0].context.shot).toBe('page')
    expect(JSON.stringify(calls.words[0])).not.toMatch(/blob:|image\/webp/)       // no picture in the words' request
    // the picture
    const { url, init } = calls.uploads[0]
    expect(url).toBe(`${UPLOAD_URL}?report=1&hidden=1&source=page`)
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('same-origin')
    expect(init.body).toBeInstanceOf(FormData)
    expect([...init.body.keys()]).toEqual(['file'])
    expect(init.headers).toBeUndefined()            // the browser writes the multipart header itself
    expect(uploadedFile(calls.uploads[0]).name).toBe('picture.webp')
    expect(await uploadedFile(calls.uploads[0]).text()).toBe('page')
    await act(async () => { finish() })
    await waitFor(() => expect(pictureLine()).toBe(PICTURE_WENT))
    expect(pictureState().getAttribute('data-picture-state')).toBe('sent')
    expect(within(pictureState()).queryByRole('alert')).toBeNull()
    expect(calls.words).toHaveLength(1)
    expect(calls.uploads).toHaveLength(1)
  })

  it('a picture showing amounts is uploaded as hidden=0', async () => {
    const calls = server()
    shot.takePageShot.mockImplementation(async ({ hideAmounts }) => picture({ hideAmounts }))
    open()
    await hasPicture()
    fireEvent.click(screen.getByRole('switch', { name: 'Hide my amounts' }))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Hide my amounts' }).getAttribute('aria-checked')).toBe('false'))
    type('Amounts look wrong')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(calls.uploads[0].url).toBe(`${UPLOAD_URL}?report=1&hidden=0&source=page`)
    expect(calls.words[0].context.shot).toBe('page')
  })

  it('a picture the member chose is uploaded as source=chosen, and the report says "chosen"', async () => {
    const calls = server({ options: () => json({ picture: 'button' }) })
    open()
    await waitFor(() => expect(rowState()).toBe('button'))
    fireEvent.change(row().querySelector('[data-picture-file]'), { target: { files: [new File(['raw'], 'mine.png', { type: 'image/png' })] } })
    await hasPicture()
    type('See my screenshot')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(calls.uploads[0].url).toBe(`${UPLOAD_URL}?report=1&hidden=0&source=chosen`)
    expect(await uploadedFile(calls.uploads[0]).text()).toBe('chosen')
    expect(calls.words[0].context.shot).toBe('chosen')
    expect(shot.takePageShot).not.toHaveBeenCalled()
  })

  it('a JPEG (a browser with no WebP encoder) is named as one', async () => {
    const calls = server()
    shot.takePageShot.mockImplementation(async () => picture({ blob: new Blob(['page'], { type: 'image/jpeg' }), type: 'image/jpeg' }))
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(uploadedFile(calls.uploads[0]).name).toBe('picture.jpg')
  })

  it('no picture, no upload, and no line about one on the receipt', async () => {
    const calls = server({ options: () => json({ picture: 'button' }) })
    open()
    await waitFor(() => expect(rowState()).toBe('button'))
    type('Just words')
    fireEvent.click(send())
    await receipt()
    await turn()
    expect(calls.uploads).toHaveLength(0)
    expect(pictureState()).toBeNull()
    expect(calls.words[0].context.shot).toBe('none')
  })
})

describe('⛔ Send while the picture is still being taken', () => {
  it('stops the capture, sends the words without one, and uploads nothing, even if a picture still arrives', async () => {
    const calls = server()
    const held = heldShots()
    open()
    await waitFor(() => expect(held.shots).toHaveLength(1))
    expect(rowState()).toBe('taking')
    type('It is slow today')
    fireEvent.click(send())
    expect(held.shots[0].opts.signal.aborted).toBe(true)
    await receipt()
    await act(async () => { held.shots[0].answer(picture()) })
    await turn()
    expect(calls.words).toHaveLength(1)
    expect(calls.words[0].context.shot).toBe('none')
    expect(calls.uploads).toHaveLength(0)
    expect(pictureState()).toBeNull()
  })
})

describe('⛔ what is uploaded is the flattened picture', () => {
  const markHidden = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'View the picture' }))
    await screen.findByTestId('preview')
    act(() => { preview.props.onChange(addBox(preview.props.state, 'hide', { x: 0.1, y: 0.2, w: 0.3, h: 0.4 })) })
    act(() => { preview.props.onClose() })
  }

  it('with a Hide box the bytes are flattenPicture\'s, never the picture before the box', async () => {
    const calls = server()
    open()
    await hasPicture()
    await markHidden()
    type('My account number shows')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(await uploadedFile(calls.uploads[0]).text()).toBe('flat')
    const withBoxes = shot.flattenPicture.mock.calls.filter(([, list]) => list.length)
    expect(withBoxes.length).toBeGreaterThan(0)
    expect(withBoxes.at(-1)[1]).toEqual([{ id: 1, tool: 'hide', x: 0.1, y: 0.2, w: 0.3, h: 0.4 }])
    expect(await withBoxes.at(-1)[0].text()).toBe('page')
  })

  it('when the flattened picture cannot be made, NOTHING is uploaded, and the receipt says the picture did not go', async () => {
    const calls = server()
    shot.flattenPicture.mockImplementation(async (blob, list) => (list.length ? null : blob))
    open()
    await hasPicture()
    await markHidden()
    type('My account number shows')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(pictureState().getAttribute('data-picture-state')).toBe('failed'))
    expect(calls.uploads).toHaveLength(0)
    expect(within(pictureState()).getByRole('alert').textContent).toBe(PICTURE_FAILED)
  })
})

describe('a picture that did not upload', () => {
  it('says so as an alert, with "Try the picture again"; the retry repeats the upload only, never the words', async () => {
    const calls = server({ upload: (n) => (n === 1 ? json({ detail: 'Service unavailable' }, 503) : stored()) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    const retry = await screen.findByRole('button', { name: 'Try the picture again' })
    expect(within(pictureState()).getByRole('alert').textContent).toBe(PICTURE_FAILED)
    expect(pictureLine()).toBe('')
    expect(pictureState().getAttribute('data-picture-state')).toBe('failed')
    retry.focus()
    fireEvent.click(retry)
    // the button leaves while the picture is on its way again: focus is on the receipt, never on the page's body
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Sent. Report 1042.' }))
    await waitFor(() => expect(pictureLine()).toBe(PICTURE_WENT))
    expect(within(pictureState()).queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try the picture again' })).toBeNull()
    expect(calls.uploads).toHaveLength(2)
    expect(calls.uploads[1].url).toBe(calls.uploads[0].url)
    expect(await uploadedFile(calls.uploads[1]).text()).toBe('page')
    expect(calls.words).toHaveLength(1)
    expect(calls.order).toEqual(['options', 'words', 'picture', 'picture'])
  })

  it('no answer at all (the connection went) reads the same', async () => {
    server({ upload: async () => { throw new TypeError('Failed to fetch') } })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    await screen.findByRole('button', { name: 'Try the picture again' })
    expect(within(pictureState()).getByRole('alert').textContent).toBe(PICTURE_FAILED)
  })

  it('too many in the hour (429) adds the wait line; a refusal (413, 400) adds the server\'s own sentence', async () => {
    server({ upload: () => json({ detail: 'Too many' }, 429) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(within(pictureState()).getByRole('alert').textContent).toBe(`${PICTURE_FAILED} ${TOO_MANY_LINE}`))
    cleanup()
    await turn()
    resetDrafts()
    server({ upload: () => json({ detail: 'That picture is too large' }, 413) })
    open()
    await hasPicture()
    type('The chart froze again')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(within(pictureState()).getByRole('alert').textContent).toBe(`${PICTURE_FAILED} That picture is too large.`))
  })

  it('pictures turned off on the server while the panel was open (403): the words went, the picture did not, it says why, and no second try is offered', async () => {
    const calls = server({ upload: () => json({ detail: 'Pictures are turned off for now' }, 403) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(within(pictureState()).getByRole('alert').textContent).toBe(`${PICTURE_FAILED} Pictures are turned off for now.`))
    expect(pictureState().getAttribute('data-picture-state')).toBe('failed')
    expect(calls.words).toHaveLength(1)
    expect(calls.uploads).toHaveLength(1)
    expect(within(pictureState()).queryByRole('button', { name: 'Try the picture again' })).toBeNull()
  })

  it('Done with a failed picture drops it: the report stays sent and the next panel starts clean', async () => {
    const calls = server({ upload: () => json({}, 503) })
    const onClose = vi.fn()
    open({ onClose })
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    await screen.findByRole('button', { name: 'Try the picture again' })
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    cleanup()
    await turn()
    open()
    expect(screen.queryByRole('heading', { name: 'Sent. Report 1042.' })).toBeNull()
    expect(box().value).toBe('')
    expect(calls.words).toHaveLength(1)
  })
})

describe('the picture outlives the panel that sent it (ruling R3-8)', () => {
  it('closed while it uploads: it keeps going, and the next panel shows the receipt with how it went', async () => {
    let finish
    const calls = server({ upload: () => new Promise((resolve) => { finish = () => resolve(stored()) }) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    cleanup()
    await turn()
    expect(calls.uploads[0].init.signal.aborted).toBe(false)
    await act(async () => { finish() })
    open({ kind: 'idea' })                           // whichever door opens the next panel
    await receipt()
    expect(pictureLine()).toBe(PICTURE_WENT)
    expect(calls.words).toHaveLength(1)
    expect(calls.uploads).toHaveLength(1)
  })

  it('reopened while it still uploads: "Adding your picture…", then how it went', async () => {
    let finish
    server({ upload: () => new Promise((resolve) => { finish = () => resolve(stored()) }) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    cleanup()
    await turn()
    open()
    await receipt()
    expect(pictureLine()).toBe(SENDING_PICTURE)
    await act(async () => { finish() })
    await waitFor(() => expect(pictureLine()).toBe(PICTURE_WENT))
  })

  it('it failed while the panel was closed: the receipt says so, and there is nothing left to try again', async () => {
    let finish
    const calls = server({ upload: () => new Promise((resolve) => { finish = () => resolve(json({}, 503)) }) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    cleanup()
    await turn()
    await act(async () => { finish() })
    open()
    await receipt()
    expect(within(pictureState()).getByRole('alert').textContent).toBe(PICTURE_FAILED)
    expect(screen.queryByRole('button', { name: 'Try the picture again' })).toBeNull()
  })

  it('another member on the page: the upload is stopped and nothing of it is shown', async () => {
    const calls = server({ upload: () => new Promise(() => {}) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    cleanup()
    await turn()
    act(() => { resetDrafts() })
    expect(calls.uploads[0].init.signal.aborted).toBe(true)
    open()
    expect(screen.queryByRole('heading', { name: 'Sent. Report 1042.' })).toBeNull()
  })
})

describe('words that did not send keep their picture', () => {
  it('the picture stays in the row for the next try, which goes on the same token, and only then is uploaded', async () => {
    const calls = server({ words: (n) => (n === 1 ? json({ detail: 'Service unavailable' }, 503) : sentWords()) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(FAILED))
    expect(calls.uploads).toHaveLength(0)
    expect(rowState()).toBe('ready')
    expect(screen.getByRole('button', { name: 'Remove the picture' })).toBeTruthy()
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(calls.words[1].token).toBe(calls.words[0].token)
    expect(calls.words[1].context.shot).toBe('page')
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)
  })

  it('while the words are on their way the row takes no press and the words cannot be changed', async () => {
    let answer
    server({ words: () => new Promise((resolve) => { answer = () => resolve(sentWords()) }) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await screen.findByRole('button', { name: 'Sending…' })
    expect(rowState()).toBe('ready')
    expect(screen.queryByRole('button', { name: 'Remove the picture' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'View the picture' })).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(box().readOnly).toBe(true)
    await act(async () => { answer() })
    await receipt()
  })
})

describe('the fold says what goes', () => {
  it('a Picture row, in the member\'s words, that follows the row as the picture comes, changes and goes', async () => {
    shot.takePageShot.mockImplementation(async ({ hideAmounts }) => picture({ hideAmounts }))
    open()
    openFold()
    await hasPicture()
    // (the row tells the panel in the commit after its own: the fold follows it a moment later)
    await waitFor(() => expect(foldValue('Picture')).toBe('This page, amounts hidden'))
    fireEvent.click(screen.getByRole('switch', { name: 'Hide my amounts' }))
    await waitFor(() => expect(foldValue('Picture')).toBe('This page, amounts showing'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove the picture' }))
    expect(foldValue('Picture')).toBe('None, you removed it')
    fireEvent.change(row().querySelector('[data-picture-file]'), { target: { files: [new File(['raw'], 'mine.png', { type: 'image/png' })] } })
    await waitFor(() => expect(foldValue('Picture')).toBe('One you chose'))
  })

  it('while there is none it says why: none yet, it took too long, or not available in this browser', async () => {
    const held = heldShots()
    open()
    openFold()
    await waitFor(() => expect(held.shots).toHaveLength(1))
    expect(foldValue('Picture')).toBe('None')
    await act(async () => { held.shots[0].answer({ ok: false, reason: 'slow' }) })
    await waitFor(() => expect(foldValue('Picture')).toBe('None, it took too long'))
    cleanup()
    await turn()
    resetDrafts()
    shot.takePageShot.mockImplementation(async () => ({ ok: false, reason: 'unsupported' }))
    open()
    openFold()
    await waitFor(() => expect(foldValue('Picture')).toBe('None, not available in this browser'))
  })

  it('⛔ with a picture attached its last line is about the picture (ruling R3-4); without one it is Release 2\'s', async () => {
    const held = heldShots()
    open()
    openFold()
    const last = () => document.querySelector('[data-report-form] dl').parentElement.lastElementChild
    expect(last().textContent).toMatch(/^Never sent:/)
    expect(last().hasAttribute('data-with-picture')).toBe(false)
    await waitFor(() => expect(held.shots).toHaveLength(1))
    await act(async () => { held.shots[0].answer(picture()) })
    await hasPicture()
    await waitFor(() => expect(last().textContent).toBe(WITH_PICTURE))
    expect(last().hasAttribute('data-with-picture')).toBe(true)
    expect(screen.queryByText(/^Never sent:/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove the picture' }))
    expect(last().textContent).toMatch(/^Never sent:/)
  })

  it('the fold\'s closed line counts the Picture row', async () => {
    open()
    await hasPicture()
    const summary = screen.getByRole('button', { name: /^What we send/ })
    openFold()
    const rows = screen.getAllByRole('term').length
    expect(summary.getAttribute('aria-label')).toMatch(new RegExp(`and ${rows - 3} more$`))
    expect(screen.getAllByRole('term').map((t) => t.textContent).at(-1)).toBe('Picture')
  })
})

describe('who gets what (B2; rulings R3-2 and R3-3)', () => {
  it('a problem on a device that can: the picture is taken by itself once the server has said it may', async () => {
    let say
    const calls = server({ options: () => new Promise((resolve) => { say = () => resolve(json({ picture: 'auto' })) }) })
    open()
    // until the server has answered: the row already tall, claiming nothing (no frame, no words), and nothing taken
    expect(rowState()).toBe('waiting')
    expect(row().textContent).toBe('')
    expect(row().firstElementChild.hasAttribute('data-grown')).toBe(true)
    await turn()
    expect(shot.takePageShot).not.toHaveBeenCalled()
    expect(shot.preloadPageShot).not.toHaveBeenCalled()       // nor is the capture's code asked for
    await act(async () => { say() })
    expect(row().firstElementChild.hasAttribute('data-grown')).toBe(true)     // the same row, the same height
    await hasPicture()
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)
    expect(shot.takePageShot.mock.calls[0][0]).toMatchObject({ hideAmounts: true, manual: false })
    expect(calls.options).toBe(1)
  })

  it('the capture is told when the member last typed', async () => {
    const held = heldShots()
    open()
    await waitFor(() => expect(held.shots).toHaveLength(1))
    expect(held.shots[0].opts.typedAt()).toBe(0)
    type('abc')
    expect(held.shots[0].opts.typedAt()).toBeGreaterThan(0)
  })

  it.each(['idea', 'question'])('an %s: "Add a picture", never one by itself', async (kind) => {
    open({ kind })
    await turn()
    await turn()
    expect(rowState()).toBe('button')
    expect(within(row()).getByRole('button', { name: 'Add a picture' })).toBeTruthy()
    expect(row().firstElementChild.hasAttribute('data-grown')).toBe(false)
    expect(shot.takePageShot).not.toHaveBeenCalled()
  })

  it('a report from the error screen: no picture row at all, whatever the server says', async () => {
    const calls = server()
    open({ context: { crash: true } })
    await turn()
    await turn()
    expect(row()).toBeNull()
    expect(shot.takePageShot).not.toHaveBeenCalled()
    type('It crashed')
    fireEvent.click(send())
    await receipt()
    expect(calls.words[0].context).toMatchObject({ crash: true, shot: 'none' })
    expect(calls.uploads).toHaveLength(0)
  })

  it('⛔ the server says "off" to a panel that had drawn its row: the row\'s room stays, empty, and nothing jumps; no picture, no upload', async () => {
    let say
    const calls = server({ options: () => new Promise((resolve) => { say = () => resolve(json({ picture: 'off' })) }) })
    open()
    openFold()
    expect(rowState()).toBe('waiting')
    const tall = row().firstElementChild.hasAttribute('data-grown')
    const fold = screen.getByRole('button', { name: /^What we send/ })
    await act(async () => { say() })
    await waitFor(() => expect(rowState()).toBe('off'))
    // the same element, at the same height, between the same neighbours: nothing under the member moved
    expect(row().firstElementChild.hasAttribute('data-grown')).toBe(tall)
    expect(before(box(), row())).toBe(true)
    expect(before(row(), fold)).toBe(true)
    expect(row().textContent).toBe('')
    expect(within(row()).queryByRole('button')).toBeNull()
    expect(row().querySelector('[data-picture-file]')).toBeNull()
    expect(foldValue('Picture')).toBe('None')                  // and the fold says what goes: no picture
    expect(shot.takePageShot).not.toHaveBeenCalled()
    expect(shot.preloadPageShot).not.toHaveBeenCalled()        // the capture's code was never asked for
    type('Just words')
    fireEvent.click(send())
    await receipt()
    expect(calls.uploads).toHaveLength(0)
    expect(calls.words[0].context.shot).toBe('none')
  })

  it('once "off" is known, the next panel draws no row at all (there is nothing to keep still)', async () => {
    server({ options: () => json({ picture: 'off' }) })
    open()
    await waitFor(() => expect(rowState()).toBe('off'))
    cleanup()
    await turn()
    open()
    expect(row()).toBeNull()
    await turn()
    expect(row()).toBeNull()
    expect(shot.takePageShot).not.toHaveBeenCalled()
    expect(shot.preloadPageShot).not.toHaveBeenCalled()
  })

  it('while the answer is out on the button path, the row waits at the button\'s height and the button arrives in it', async () => {
    let say
    server({ options: () => new Promise((resolve) => { say = () => resolve(json({ picture: 'button' })) }) })
    open({ kind: 'idea' })
    expect(rowState()).toBe('waiting')
    expect(row().firstElementChild.hasAttribute('data-grown')).toBe(false)
    expect(row().textContent).toBe('')
    await act(async () => { say() })
    await waitFor(() => expect(rowState()).toBe('button'))
    expect(row().firstElementChild.hasAttribute('data-grown')).toBe(false)
    expect(shot.preloadPageShot).not.toHaveBeenCalled()
  })

  it.each([
    ['says "button"', () => json({ picture: 'button' })],
    ['says a word this build does not know', () => json({ picture: 'always' })],
    ['answers with an error', () => json({ detail: 'nope' }, 500)],
    ['cannot be reached', async () => { throw new TypeError('Failed to fetch') }],
    ['answers with something that is not the options', () => sentWords()],
  ])('the server %s: "Add a picture", and nothing is taken by itself', async (_name, options) => {
    server({ options })
    open()
    await waitFor(() => expect(rowState()).toBe('button'))
    await turn()
    expect(shot.takePageShot).not.toHaveBeenCalled()
    // the row keeps the height it opened with on a device that would have taken one
    expect(row().firstElementChild.hasAttribute('data-grown')).toBe(true)
  })

  it('no answer from the server 3 s after the row was drawn: "Add a picture", and a late "auto" takes nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    try {
      let say
      server({ options: () => new Promise((resolve) => { say = () => resolve(json({ picture: 'auto' })) }) })
      open()
      await act(async () => { await vi.advanceTimersByTimeAsync(2999) })
      expect(rowState()).toBe('waiting')
      expect(row().textContent).toBe('')
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(rowState()).toBe('button')
      expect(row().firstElementChild.hasAttribute('data-grown')).toBe(true)
      await act(async () => { say(); await vi.advanceTimersByTimeAsync(50) })
      expect(rowState()).toBe('button')
      expect(shot.takePageShot).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('the server says "off" after the member added a picture: the picture goes, the row\'s room stays, and only the words are sent', async () => {
    let say
    const calls = server({ options: () => new Promise((resolve) => { say = () => resolve(json({ picture: 'off' })) }) })
    policy.inputs = { ...policy.inputs, pathname: '/journal/accounts' }      // a page where the row is the button
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    try {
      open()
      // no answer for 3 s: the button is offered, and the member uses it
      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    } finally { vi.useRealTimers() }
    openFold()
    fireEvent.click(within(row()).getByRole('button', { name: 'Add a picture' }))
    fireEvent.click(within(row()).getByRole('button', { name: 'Picture of this page' }))
    await hasPicture()
    await waitFor(() => expect(foldValue('Picture')).toBe('This page, amounts hidden'))
    await act(async () => { say() })
    await waitFor(() => expect(rowState()).toBe('off'))
    expect(row().textContent).toBe('')
    expect(row().querySelector('img')).toBeNull()
    expect(foldValue('Picture')).toBe('None')
    expect(document.querySelector('[data-with-picture]')).toBeNull()
    type('Just words')
    fireEvent.click(send())
    await receipt()
    expect(calls.words[0].context.shot).toBe('none')
    expect(calls.uploads).toHaveLength(0)
  })

  it('a private page: the button, even where the server says auto (and the member can still ask for one)', async () => {
    policy.inputs = { ...policy.inputs, pathname: '/journal/accounts' }
    open()
    await turn()
    await turn()
    expect(rowState()).toBe('button')
    expect(row().firstElementChild.hasAttribute('data-grown')).toBe(false)
    expect(shot.takePageShot).not.toHaveBeenCalled()
    fireEvent.click(within(row()).getByRole('button', { name: 'Add a picture' }))
    fireEvent.click(within(row()).getByRole('button', { name: 'Picture of this page' }))
    await hasPicture()
    expect(shot.takePageShot.mock.calls[0][0]).toMatchObject({ manual: true, hideAmounts: true })
  })

  it('a phone: the button', async () => {
    policy.inputs = { ...policy.inputs, width: 390, coarse: true }
    narrow()
    open()
    await turn()
    await turn()
    expect(rowState()).toBe('button')
    expect(shot.takePageShot).not.toHaveBeenCalled()
  })

  it('the server is asked once for the page session, by the panel, with the member\'s session', async () => {
    const calls = server()
    open()
    await hasPicture()
    cleanup()
    await turn()
    open()
    await hasPicture()
    expect(calls.options).toBe(1)
    const [url, init] = globalThis.fetch.mock.calls.find(([u]) => u === OPTIONS_URL)
    expect(url).toBe('/api/auth/reports/options')
    expect(init).toEqual({ credentials: 'same-origin' })
  })

  it('an answer that failed is asked for again by the next panel', async () => {
    const calls = server({ options: (n) => (n === 1 ? json({}, 500) : json({ picture: 'auto' })) })
    open()
    await waitFor(() => expect(rowState()).toBe('button'))
    cleanup()
    await turn()
    open()
    await hasPicture()
    expect(calls.options).toBe(2)
  })
})

describe('⛔ the window crosses 1024 px with a picture in the row (the card and the sheet swap, the row is mounted again)', () => {
  const marksOnThumb = () => [...row().querySelectorAll('[data-picture-thumb] [data-tool]')]
  const markHidden = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'View the picture' }))
    await screen.findByTestId('preview')
    act(() => { preview.props.onChange(addBox(preview.props.state, 'hide', { x: 0.1, y: 0.2, w: 0.3, h: 0.4 })) })
    act(() => { preview.props.onClose() })
  }
  const inSheet = () => !!row().closest('[data-sheet-panel]')

  it('1440 to 1000 and back: the same picture with its Hide box, no new capture, and what is uploaded is the marked picture', async () => {
    const calls = server()
    open()
    await hasPicture()
    await markHidden()
    expect(marksOnThumb()).toHaveLength(1)
    const cardRow = row()
    expect(inSheet()).toBe(false)

    flip({ touch: true })                                    // 1000 px: the sheet
    expect(inSheet()).toBe(true)
    expect(row()).not.toBe(cardRow)                          // the row really was mounted again
    expect(rowState()).toBe('ready')
    expect(marksOnThumb()).toHaveLength(1)
    await turn()
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)

    flip({ touch: false })                                   // 1440 px again: the card
    expect(inSheet()).toBe(false)
    expect(rowState()).toBe('ready')
    expect(marksOnThumb()).toHaveLength(1)
    await turn()
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)       // never a second, unmarked picture

    type('My account number shows')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(await uploadedFile(calls.uploads[0]).text()).toBe('flat')          // the box is in the bytes
    expect(calls.words[0].context.shot).toBe('page')
    const withBoxes = shot.flattenPicture.mock.calls.filter(([, list]) => list.length)
    expect(withBoxes.at(-1)[1]).toEqual([{ id: 1, tool: 'hide', x: 0.1, y: 0.2, w: 0.3, h: 0.4 }])
  })

  it('a picture the member chose survives it both ways, and no picture of the page takes its place', async () => {
    const calls = server()
    open()
    await hasPicture()
    fireEvent.change(row().querySelector('[data-picture-file]'), { target: { files: [new File(['raw'], 'chart.png', { type: 'image/png' })] } })
    await waitFor(() => expect(within(row()).getByText('Your picture')).toBeTruthy())
    flip({ touch: true })
    expect(within(row()).getByText('Your picture')).toBeTruthy()
    flip({ touch: false })
    expect(within(row()).getByText('Your picture')).toBeTruthy()
    await turn()
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)       // the automatic one it replaced, and no other
    type('See my picture')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(calls.uploads[0].url).toContain('source=chosen')
    expect(await uploadedFile(calls.uploads[0]).text()).toBe('chosen')
    expect(calls.words[0].context.shot).toBe('chosen')
  })

  it('1000 to 1440 and back: a picture taken on the sheet, with its box, is the one in the card', async () => {
    policy.inputs = { ...policy.inputs, width: 1000, coarse: true }
    narrow()
    open()
    await hasPicture()
    await markHidden()
    expect(inSheet()).toBe(true)
    flip({ touch: false })
    expect(inSheet()).toBe(false)
    expect(rowState()).toBe('ready')
    expect(marksOnThumb()).toHaveLength(1)
    flip({ touch: true })
    expect(rowState()).toBe('ready')
    expect(marksOnThumb()).toHaveLength(1)
    await turn()
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)
  })

  it('"Hide my amounts" switched off stays off across it, and the upload says hidden=0', async () => {
    const calls = server()
    open()
    await hasPicture()
    shot.takePageShot.mockImplementation(async () => picture({ hideAmounts: false }))
    fireEvent.click(screen.getByRole('switch', { name: 'Hide my amounts' }))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Hide my amounts' }).getAttribute('aria-checked')).toBe('false'))
    flip({ touch: true })
    expect(screen.getByRole('switch', { name: 'Hide my amounts' }).getAttribute('aria-checked')).toBe('false')
    flip({ touch: false })
    expect(screen.getByRole('switch', { name: 'Hide my amounts' }).getAttribute('aria-checked')).toBe('false')
    await turn()
    expect(shot.takePageShot).toHaveBeenCalledTimes(2)       // the automatic one and the member's own retake
    type('The numbers are wrong')
    fireEvent.click(send())
    await receipt()
    await waitFor(() => expect(calls.uploads).toHaveLength(1))
    expect(calls.uploads[0].url).toContain('hidden=0')
  })

  it('a picture the member removed stays removed: no new one is taken on either side of the line', async () => {
    const calls = server()
    open()
    await hasPicture()
    fireEvent.click(screen.getByRole('button', { name: 'Remove the picture' }))
    expect(rowState()).toBe('button')
    flip({ touch: true })
    await turn()
    expect(rowState()).toBe('button')
    flip({ touch: false })
    await turn()
    expect(rowState()).toBe('button')
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)
    type('Just words')
    fireEvent.click(send())
    await receipt()
    expect(calls.words[0].context.shot).toBe('removed')
    expect(calls.uploads).toHaveLength(0)
  })

  it('the fold keeps saying what goes', async () => {
    open()
    await hasPicture()
    openFold()
    await waitFor(() => expect(foldValue('Picture')).toBe('This page, amounts hidden'))
    flip({ touch: true })
    if (!screen.queryAllByRole('term').length) openFold()    // (the fold's own open state is the frame's)
    await waitFor(() => expect(foldValue('Picture')).toBe('This page, amounts hidden'))
  })

  it('the picture is still gone once the panel closes (it is kept above the row, never past the panel)', async () => {
    open()
    await hasPicture()
    await markHidden()
    expect(openKeepers()).toBe(1)
    flip({ touch: true })
    expect(openKeepers()).toBe(1)                            // the swap is the same panel: the same keeper
    cleanup()
    await turn()
    expect(openKeepers()).toBe(0)                            // closed: nothing holds the picture any more
    wide()
    shot.takePageShot.mockClear()
    open()
    await hasPicture()
    expect(marksOnThumb()).toHaveLength(0)
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)       // the next panel takes its own
  })
})

describe('⛔ another member takes the page while a panel is open', () => {
  it('the picture in the row is dropped from memory, and none is taken for whoever is here now', async () => {
    open()
    await hasPicture()
    act(() => { resetDrafts() })
    expect(rowState()).toBe('button')
    expect(row().querySelector('img')).toBeNull()
    await turn()
    flip({ touch: true })
    await turn()
    expect(rowState()).toBe('button')
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)
  })

  it('while the words are on their way: no picture request ever leaves, and no receipt is shown', async () => {
    let answer
    const calls = server({ words: () => new Promise((resolve) => { answer = () => resolve(sentWords()) }) })
    open()
    await hasPicture()
    type('The chart froze')
    fireEvent.click(send())
    await waitFor(() => expect(calls.words).toHaveLength(1))
    act(() => { resetDrafts() })
    await act(async () => { answer() })
    await turn()
    await turn()
    expect(calls.uploads).toHaveLength(0)
    expect(calls.order).toEqual(['options', 'words'])
    expect(screen.queryByRole('heading', { name: 'Sent. Report 1042.' })).toBeNull()
    expect(rowState()).toBe('button')
    expect(send().textContent).toBe('Send')
  })
})

describe('Remove is remembered with the draft', () => {
  it('the automatic picture taken off: reopening the panel in the same page session does not take another by itself', async () => {
    open()
    await hasPicture()
    fireEvent.click(screen.getByRole('button', { name: 'Remove the picture' }))
    cleanup()
    await turn()
    open()
    await turn()
    await turn()
    expect(rowState()).toBe('button')
    expect(row().firstElementChild.hasAttribute('data-grown')).toBe(true)
    expect(shot.takePageShot).toHaveBeenCalledTimes(1)
    openFold()
    expect(foldValue('Picture')).toBe('None, you removed it')
  })

  it('a picture is never kept across close and reopen: the next panel takes a new one', async () => {
    open()
    await hasPicture()
    cleanup()
    await turn()
    open()
    await hasPicture()
    expect(shot.takePageShot).toHaveBeenCalledTimes(2)
  })

  it('once that report is sent, the next one starts fresh', async () => {
    open()
    await hasPicture()
    fireEvent.click(screen.getByRole('button', { name: 'Remove the picture' }))
    type('Without a picture')
    fireEvent.click(send())
    await receipt()
    cleanup()
    await turn()
    open()
    await hasPicture()
    expect(shot.takePageShot).toHaveBeenCalledTimes(2)
  })
})

describe('where the row sits (DOM order is the order on screen)', () => {
  it('wider than 1024, the card: the text box, the picture row, then "What we send", all in the part that scrolls', async () => {
    open()
    await hasPicture()
    const scroll = document.querySelector('[data-report-scroll]')
    expect(scroll.contains(row())).toBe(true)
    const fold = screen.getByRole('button', { name: /^What we send/ })
    expect(before(box(), row())).toBe(true)
    expect(before(row(), fold)).toBe(true)
    expect(before(fold, send())).toBe(true)
  })

  it('a sheet over a soft keyboard: the text box, Send, then the picture row, then the fold (Send never moves)', async () => {
    policy.inputs = { ...policy.inputs, width: 390, coarse: true }
    narrow()
    open()
    await turn()
    const fold = screen.getByRole('button', { name: /^What we send/ })
    expect(before(box(), send())).toBe(true)
    expect(before(send(), row())).toBe(true)
    expect(before(row(), fold)).toBe(true)
  })

  it('the docked pane: the same order as the sheet', async () => {
    policy.inputs = { ...policy.inputs, width: 1024, coarse: true }
    narrow({ dock: true })
    open()
    await turn()
    const fold = screen.getByRole('button', { name: /^What we send/ })
    expect(before(box(), send())).toBe(true)
    expect(before(send(), row())).toBe(true)
    expect(before(row(), fold)).toBe(true)
  })

  it('the panel itself is marked to be left out of a picture of the page', async () => {
    open()
    await hasPicture()
    expect(row().closest('[data-report-skip]')).toBeTruthy()
    cleanup()
    await turn()
    narrow()
    policy.inputs = { ...policy.inputs, width: 390, coarse: true }
    open()
    expect(row().closest('[data-report-skip]')).toBeTruthy()
  })
})
