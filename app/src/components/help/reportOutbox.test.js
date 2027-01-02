// What leaves the report panel and what waits to (Release 3 spec B6, B7; rulings R3-3, R3-8): reportOutbox.js, and
// the panel while a report waits. Nothing here may touch storage, and a report that waited must arrive once.
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const shot = vi.hoisted(() => ({
  takePageShot: vi.fn(), preloadPageShot: vi.fn(), normalizeChosen: vi.fn(), flattenPicture: vi.fn(), shotErrors: vi.fn(),
}))
vi.mock('./shot/pageShot', () => shot)

import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { reloadHolds } from '../../lib/reloadHolds'
import { TOO_MANY_LINE } from '../../lib/supportLimits'
import ReportPanel from './ReportPanel'
import { getDraft, pictureRemoved, resetDrafts, sendSettler, setPictureRemoved, unseenReceipt } from './reportDraft'
import {
  MAX_TRIES, OPTIONS_URL, REPORTS_URL, RETRY_MS, askOptions, clearOutbox, deliver, isOffline, onOutbox, pictureSetting,
  queueReport, releaseUpload, resetOptions, retryUpload, sendReport, startUpload, takeBack, uploadState, waitingReport,
  watchUpload,
} from './reportOutbox'
import { restoreWindow, wide } from './testing/reportWindow'
import { PICTURES_OFF } from './reportCopy'

const FAILED = 'It didn’t send. Your words are still here. Try again.'
const OFFLINE = 'You’re offline. We’ll send it when you’re back online.'
const TOKEN = 'report-000000000000000000000001'   // plain on purpose: a random-looking value reads as a credential to the scanner
const UPLOAD_URL = '/api/auth/tickets/r_1/messages/m_1/attachments'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sentWords = () => json({ id: 'r_1', message_id: 'm_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1_766_500_000 })
const stored = () => json({ id: 'a_1', filename: 'picture.webp', width: 1440, height: 900, url: '/a', created: 1 })
function server({ options = () => json({ picture: 'button' }), words = () => sentWords(), upload = () => stored() } = {}) {
  const calls = { order: [], options: 0, words: [], uploads: [] }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    if (u === OPTIONS_URL) { calls.options += 1; return options(calls.options) }
    if (u === REPORTS_URL) { calls.words.push({ body: JSON.parse(init.body), init }); calls.order.push('words'); return words(calls.words.length) }
    if (u.startsWith(UPLOAD_URL)) { calls.uploads.push({ url: u, init }); calls.order.push('picture'); return upload(calls.uploads.length) }
    throw new Error(`a request nothing here should make: ${u}`)
  })
  return calls
}
let online = true
const goOffline = () => { online = false }
/** The connection is back, and the browser says so. */
const goOnline = async () => {
  online = true
  await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0) })
}
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await vi.advanceTimersByTimeAsync(0) })
const report = (more = {}) => ({ kind: 'problem', message: 'The chart froze', token: TOKEN, context: { v: 1, shot: 'none' }, picture: null, ...more })
const aPicture = (more = {}) => ({ flat: Promise.resolve(new Blob(['flat'], { type: 'image/webp' })), hidden: true, source: 'page', width: 1440, height: 900, ...more })
const listenersFor = (spy, type) => spy.mock.calls.filter(([t]) => t === type).length

beforeAll(async () => { await import('./shot/pageShot') })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  __resetSheetHistory()
  resetDrafts()
  resetOptions()
  wide()
  online = true
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online })
  shot.normalizeChosen.mockReset().mockResolvedValue({ blob: new Blob(['chosen'], { type: 'image/webp' }), type: 'image/webp', width: 800, height: 600 })
  shot.flattenPicture.mockReset().mockImplementation(async (blob) => blob)
  shot.preloadPageShot.mockReset().mockResolvedValue(undefined)
  URL.createObjectURL = vi.fn(() => 'blob:picture')
  URL.revokeObjectURL = vi.fn()
  server()
})
afterEach(() => {
  cleanup()
  resetDrafts()
  vi.useRealTimers()
  delete window.navigator.onLine
  delete URL.createObjectURL
  delete URL.revokeObjectURL
  restoreWindow()
  vi.restoreAllMocks()
})

describe('sendReport: one POST of the words', () => {
  it('posts the kind, the words, the token and the context, with the member\'s session, and answers with a receipt', async () => {
    const calls = server()
    const out = await sendReport(report({ context: { v: 1, shot: 'page' } }))
    expect(calls.words).toHaveLength(1)
    expect(calls.words[0].body).toEqual({ kind: 'problem', message: 'The chart froze', token: TOKEN, context: { v: 1, shot: 'page' } })
    expect(calls.words[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } })
    // the receipt carries where a picture would go: the report's id and its first message's
    expect(out).toEqual({ receipt: { kind: 'problem', no: 1042, words: 'The chart froze', id: 'r_1', messageId: 'm_1' } })
  })

  it('never throws; no answer, or a server that is not ready, is worth another try', async () => {
    server({ words: async () => { throw new TypeError('Failed to fetch') } })
    expect(await sendReport(report())).toEqual({ line: FAILED, again: true })
    server({ words: () => json({ detail: 'starting' }, 503) })
    expect(await sendReport(report())).toEqual({ line: FAILED, again: true })
  })

  it('a refusal is not: too many says to wait, too long says what the server said', async () => {
    server({ words: () => json({ detail: 'x' }, 429) })
    expect(await sendReport(report())).toEqual({ line: TOO_MANY_LINE })
    server({ words: () => json({ detail: 'That message is too long' }, 400) })
    expect(await sendReport(report())).toEqual({ line: 'That message is too long.' })
    server({ words: () => json({}, 403) })
    expect(await sendReport(report())).toEqual({ line: FAILED })
  })

  // 2026-12-26: "It didn’t send. Try again." sent a signed-out member to press Send over and over
  it('signed out (401): it says so, says the words are kept, and is not tried again by itself', async () => {
    const calls = server({ words: () => json({ detail: 'Not authenticated' }, 401) })
    expect(await sendReport(report())).toEqual({ line: 'You are signed out. Sign in again, then press Send. Your words are kept.' })
    expect(calls.words).toHaveLength(1)
  })
})

describe('deliver: the words, then the picture', () => {
  it('with no picture the receipt names no upload and nothing more is requested', async () => {
    const calls = server()
    const out = await deliver(report())
    expect(out.receipt.upload).toBeUndefined()
    expect(uploadState(TOKEN)).toBeNull()
    await tick()
    expect(calls.order).toEqual(['words'])
  })

  it('with a picture: uploaded once the words have answered, under the token as its key', async () => {
    const calls = server()
    const out = await deliver(report({ picture: aPicture() }))
    expect(out.receipt.upload).toBe(TOKEN)
    await tick()
    expect(calls.order).toEqual(['words', 'picture'])
    expect(calls.uploads[0].url).toBe(`${UPLOAD_URL}?report=1&hidden=1&source=page`)
    expect(uploadState(TOKEN)).toEqual({ state: 'sent', extra: '', canRetry: false })
  })

  it('words that did not send: no upload is started', async () => {
    const calls = server({ words: () => json({}, 503) })
    const out = await deliver(report({ picture: aPicture() }))
    expect(out).toEqual({ line: FAILED, again: true })
    await tick()
    expect(calls.uploads).toHaveLength(0)
    expect(uploadState(TOKEN)).toBeNull()
  })

  it('a report whose answer names no first message cannot carry a picture: it fails without a request', async () => {
    const calls = server({ words: () => json({ id: 'r_1', public_no: 1042 }) })     // a server from before this release
    const stop = onOutbox(() => {})                                                 // a panel is open
    await deliver(report({ picture: aPicture() }))
    await tick()
    stop()
    expect(calls.uploads).toHaveLength(0)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)          // the words, and no request of any kind after them
    expect(uploadState(TOKEN)).toMatchObject({ state: 'failed', canRetry: true })
  })
})

describe('the picture\'s upload', () => {
  const receipt = { id: 'r_1', messageId: 'm_1' }

  it('what a panel reads is a snapshot: the same object until something changes', async () => {
    let finish
    server({ upload: () => new Promise((resolve) => { finish = () => resolve(stored()) }) })
    startUpload(TOKEN, receipt, aPicture())
    const first = uploadState(TOKEN)
    expect(first).toEqual({ state: 'sending', extra: '', canRetry: false })
    expect(uploadState(TOKEN)).toBe(first)
    expect(Object.isFrozen(first)).toBe(true)
    const heard = vi.fn()
    const stop = watchUpload(TOKEN, heard)
    await tick()
    expect(uploadState(TOKEN)).toBe(first)
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0) })
    expect(uploadState(TOKEN)).toEqual({ state: 'sent', extra: '', canRetry: false })
    expect(uploadState(TOKEN)).not.toBe(first)
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
  })

  it('failed with a panel there: the picture is kept for "Try the picture again", which repeats the same upload', async () => {
    const calls = server({ upload: (n) => (n === 1 ? json({}, 503) : stored()) })
    const stop = onOutbox(() => {})               // a panel is open as the upload starts
    startUpload(TOKEN, receipt, aPicture({ hidden: false, source: 'chosen' }))
    await tick()
    expect(uploadState(TOKEN)).toEqual({ state: 'failed', extra: '', canRetry: true })
    retryUpload(TOKEN)
    expect(uploadState(TOKEN).state).toBe('sending')
    await tick()
    expect(uploadState(TOKEN)).toEqual({ state: 'sent', extra: '', canRetry: false })
    expect(calls.uploads.map((u) => u.url)).toEqual([`${UPLOAD_URL}?report=1&hidden=0&source=chosen`, `${UPLOAD_URL}?report=1&hidden=0&source=chosen`])
    expect(calls.words).toHaveLength(0)
    // a sent picture is not sent again, and stays sent
    retryUpload(TOKEN)
    await tick()
    expect(calls.uploads).toHaveLength(2)
    expect(uploadState(TOKEN)).toEqual({ state: 'sent', extra: '', canRetry: false })
    stop()
  })

  it('⛔ failed with NO panel there: the picture is dropped, and there is nothing to try again (R3-8)', async () => {
    const calls = server({ upload: () => json({}, 503) })
    startUpload(TOKEN, receipt, aPicture())
    await tick()
    expect(uploadState(TOKEN)).toEqual({ state: 'failed', extra: '', canRetry: false })
    retryUpload(TOKEN)
    await tick()
    expect(calls.uploads).toHaveLength(1)
  })

  it('a panel that opens while it uploads is there when it fails: the picture is kept for another try', async () => {
    let finish
    const calls = server({ upload: (n) => (n === 1 ? new Promise((resolve) => { finish = () => resolve(json({}, 503)) }) : stored()) })
    startUpload(TOKEN, receipt, aPicture())          // no panel open (a report that waited went by itself)
    await tick()
    const stop = watchUpload(TOKEN, () => {})        // the member opens the panel: the receipt follows the upload
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0) })
    expect(uploadState(TOKEN)).toEqual({ state: 'failed', extra: '', canRetry: true })
    retryUpload(TOKEN)
    await tick()
    expect(uploadState(TOKEN).state).toBe('sent')
    expect(calls.uploads).toHaveLength(2)
    stop()
  })

  it('pictures switched off at the server (403): it says so, and there is no second try even with a panel there', async () => {
    const calls = server({ upload: () => json({ detail: 'Pictures are turned off for now' }, 403) })
    const stop = onOutbox(() => {})               // a panel is open as the upload starts
    startUpload(TOKEN, receipt, aPicture())
    await tick()
    expect(uploadState(TOKEN)).toEqual({ state: 'failed', extra: PICTURES_OFF, canRetry: false })
    retryUpload(TOKEN)
    await tick()
    expect(calls.uploads).toHaveLength(1)
    stop()
  })

  it('a refusal says why beside the state', async () => {
    server({ upload: () => json({ detail: 'x' }, 429) })
    startUpload(TOKEN, receipt, aPicture())
    await tick()
    expect(uploadState(TOKEN).extra).toBe(TOO_MANY_LINE)
    server({ upload: () => json({ detail: 'That picture is too large' }, 413) })
    startUpload('other', receipt, aPicture())
    await tick()
    expect(uploadState('other').extra).toBe('That picture is too large.')
  })

  it('the panel closes: a failed one is let go, one still uploading is kept and its receipt handed back', async () => {
    let finish
    server({ upload: () => new Promise((resolve) => { finish = () => resolve(json({}, 503)) }) })
    startUpload(TOKEN, receipt, aPicture())
    const stop = watchUpload(TOKEN, () => {})
    stop()
    const keep = vi.fn()
    releaseUpload(TOKEN, keep)
    expect(keep).not.toHaveBeenCalled()             // decided a turn later (a panel being re-mounted is still there)
    await tick()
    expect(keep).toHaveBeenCalledTimes(1)
    expect(uploadState(TOKEN).state).toBe('sending')
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0) })
    expect(uploadState(TOKEN)).toEqual({ state: 'failed', extra: '', canRetry: false })
    // the next panel showed that, and closed
    const keepAgain = vi.fn()
    releaseUpload(TOKEN, keepAgain)
    await tick()
    expect(keepAgain).not.toHaveBeenCalled()
    expect(uploadState(TOKEN)).toBeNull()
  })

  it('a panel that is only re-mounted lets nothing go', async () => {
    server({ upload: () => new Promise(() => {}) })
    startUpload(TOKEN, receipt, aPicture())
    const stop = watchUpload(TOKEN, () => {})
    stop()
    const keep = vi.fn()
    releaseUpload(TOKEN, keep)
    const stopAgain = watchUpload(TOKEN, () => {})
    await tick()
    expect(keep).not.toHaveBeenCalled()
    expect(uploadState(TOKEN).state).toBe('sending')
    stopAgain()
  })
})

describe('⛔ offline: a report waits, in memory, and goes once', () => {
  it('queued, it sends nothing while the browser is offline', async () => {
    const calls = server()
    goOffline()
    expect(isOffline()).toBe(true)
    const settle = vi.fn()
    queueReport(report(), settle)
    expect(waitingReport('problem')).toMatchObject({ kind: 'problem', message: 'The chart froze', token: TOKEN, tries: 0, flying: false })
    await tick(RETRY_MS * 3)
    expect(calls.words).toHaveLength(0)
    expect(settle).not.toHaveBeenCalled()
  })

  it('the online event sends it ONCE, with the same token, then the picture; the queue is then empty', async () => {
    const calls = server()
    goOffline()
    const settle = vi.fn()
    const heard = []
    const stop = onOutbox((event) => { heard.push(event) })
    queueReport(report({ picture: aPicture(), context: { v: 1, shot: 'page' } }), settle)
    online = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('online'))       // browsers can say it twice
      await vi.advanceTimersByTimeAsync(0)
    })
    await tick(RETRY_MS * 2)
    expect(calls.order).toEqual(['words', 'picture'])
    expect(calls.words[0].body).toEqual({ kind: 'problem', message: 'The chart froze', token: TOKEN, context: { v: 1, shot: 'page' } })
    expect(calls.uploads[0].url).toBe(`${UPLOAD_URL}?report=1&hidden=1&source=page`)
    expect(settle).toHaveBeenCalledTimes(1)
    expect(settle.mock.calls[0][0].receipt).toMatchObject({ no: 1042, id: 'r_1', messageId: 'm_1', upload: TOKEN })
    expect(waitingReport('problem')).toBeNull()
    // a panel that is open hears the answer itself
    expect(heard.filter(Boolean)).toEqual([{ kind: 'problem', result: settle.mock.calls[0][0] }])
    stop()
  })

  // (2027-01-01) the page must not reload itself over it (lib/quietReload.js)
  it('the page does not reload itself while a report waits, nor while its picture is on its way', async () => {
    const HELD = ['a report on its way']
    let stand
    server({ upload: () => new Promise((done) => { stand = () => done(stored()) }) })
    expect(reloadHolds()).toEqual([])
    goOffline()
    queueReport(report({ picture: aPicture() }), sendSettler('problem'))
    await tick()
    expect(reloadHolds()).toEqual(HELD)
    await goOnline()
    await tick()
    expect([waitingReport('problem'), uploadState(TOKEN).state, reloadHolds()]).toEqual([null, 'sending', HELD])
    stand(); await tick()
    expect([uploadState(TOKEN)?.state ?? null, reloadHolds()]).toEqual(['sent', []])
  })

  it('with no event it is tried every 30 s once the browser says it is online', async () => {
    const calls = server()
    goOffline()
    queueReport(report(), vi.fn())
    await tick(RETRY_MS)
    expect(calls.words).toHaveLength(0)
    online = true
    await tick(RETRY_MS - 1)
    expect(calls.words).toHaveLength(0)
    await tick(1)
    expect(calls.words).toHaveLength(1)
    expect(RETRY_MS).toBe(30000)
  })

  it('a try that gets no answer waits for the next; 20 tries, then it is given up with the failure line', async () => {
    const calls = server({ words: () => json({}, 503) })
    const settle = vi.fn()
    queueReport(report(), settle)
    for (let i = 1; i < MAX_TRIES; i += 1) {
      await tick(RETRY_MS)
      expect(calls.words).toHaveLength(i)
      expect(waitingReport('problem').tries).toBe(i)
      expect(settle).not.toHaveBeenCalled()
    }
    await tick(RETRY_MS)
    expect(MAX_TRIES).toBe(20)
    expect(calls.words).toHaveLength(20)
    expect(new Set(calls.words.map((w) => w.body.token))).toEqual(new Set([TOKEN]))
    expect(settle.mock.calls).toEqual([[{ line: FAILED }]])
    expect(waitingReport('problem')).toBeNull()
    await tick(RETRY_MS * 3)
    expect(calls.words).toHaveLength(20)              // and nothing is tried after that
  })

  it('a refusal ends the wait at once, with its own line', async () => {
    server({ words: () => json({ detail: 'x' }, 429) })
    const settle = vi.fn()
    queueReport(report(), settle)
    await tick(RETRY_MS)
    expect(settle.mock.calls).toEqual([[{ line: TOO_MANY_LINE }]])
    expect(waitingReport('problem')).toBeNull()
  })

  it('Edit takes it back out of the queue; not while a try is on its way', async () => {
    let answer
    const calls = server({ words: () => new Promise((resolve) => { answer = () => resolve(json({}, 503)) }) })
    goOffline()
    const settle = vi.fn()
    queueReport(report(), settle)
    const back = takeBack('problem')
    expect(back).toMatchObject({ message: 'The chart froze', token: TOKEN })
    expect(waitingReport('problem')).toBeNull()
    expect(takeBack('problem')).toBeNull()
    await goOnline()
    await tick(RETRY_MS)
    expect(calls.words).toHaveLength(0)               // taken back: it is not sent behind the member's back
    // a try on its way cannot be taken back (it may already be with the server)
    queueReport(report(), settle)
    await tick(RETRY_MS)
    expect(waitingReport('problem').flying).toBe(true)
    expect(takeBack('problem')).toBeNull()
    await act(async () => { answer(); await vi.advanceTimersByTimeAsync(0) })
    expect(waitingReport('problem').flying).toBe(false)
    expect(takeBack('problem')).not.toBeNull()
    expect(settle).not.toHaveBeenCalled()
  })

  it('one report waits per kind: a newer one of the same kind takes its place', async () => {
    const calls = server()
    goOffline()
    queueReport(report({ message: 'first words', token: 'tok_first_0000000000000000000000' }), vi.fn())
    queueReport(report({ kind: 'idea', message: 'an idea', token: 'tok_idea_00000000000000000000000' }), vi.fn())
    queueReport(report({ message: 'second words', token: 'tok_second_000000000000000000000' }), vi.fn())
    await goOnline()
    await tick()
    expect(calls.words.map((w) => w.body.message).sort()).toEqual(['an idea', 'second words'])
  })

  it('⛔ a change of member empties it: nothing is sent later, and a try already out settles nothing', async () => {
    let answer
    const calls = server({ words: () => new Promise((resolve) => { answer = () => resolve(sentWords()) }) })
    const settle = vi.fn()
    queueReport(report({ picture: aPicture() }), sendSettler('problem'))
    queueReport(report({ kind: 'idea' }), settle)
    await tick(RETRY_MS)
    expect(calls.words).toHaveLength(2)
    act(() => { resetDrafts() })
    expect(waitingReport('problem')).toBeNull()
    expect(waitingReport('idea')).toBeNull()
    await act(async () => { answer(); await vi.advanceTimersByTimeAsync(0) })
    await tick(RETRY_MS * 2)
    expect(settle).not.toHaveBeenCalled()
    expect(unseenReceipt()).toBeNull()
    expect(calls.words).toHaveLength(2)
    // ⛔ and the picture that waited with it never leaves: the words that answered after the change start no upload
    expect(calls.uploads).toHaveLength(0)
    expect(calls.order).toEqual(['words', 'words'])
    expect(uploadState(TOKEN)).toBeNull()
  })

  it('⛔ a change of member lets go of the waiting report\'s picture itself, not only of its place in the queue', async () => {
    goOffline()
    queueReport(report({ picture: aPicture() }), vi.fn())
    const waits = waitingReport('problem')                 // a panel that is open holds this very object
    expect(waits.picture).toBeTruthy()
    act(() => { resetDrafts() })
    expect(waits.picture).toBeNull()
  })

  it('⛔ a change of member while the words are on their way (the direct path): no picture request, nothing queued, nothing settled', async () => {
    let answer
    const calls = server({ words: () => new Promise((resolve) => { answer = () => resolve(sentWords()) }) })
    const settle = vi.fn()
    const out = deliver(report({ picture: aPicture() }), { waitWith: settle })
    await tick()
    expect(calls.words).toHaveLength(1)
    act(() => { resetDrafts() })
    await act(async () => { answer(); await vi.advanceTimersByTimeAsync(0) })
    expect(await out).toEqual({ gone: true })              // not a receipt: nobody here sent it
    await tick(RETRY_MS * 2)
    expect(calls.uploads).toHaveLength(0)
    expect(calls.order).toEqual(['words'])
    expect(uploadState(TOKEN)).toBeNull()
    expect(waitingReport('problem')).toBeNull()
    expect(settle).not.toHaveBeenCalled()
  })

  it('⛔ the connection goes AND the member changes while the words are out: the departed member\'s report is not put in the queue', async () => {
    let fail
    const calls = server({ words: () => new Promise((_resolve, reject) => { fail = () => reject(new TypeError('Failed to fetch')) }) })
    const settle = vi.fn()
    const out = deliver(report({ picture: aPicture() }), { waitWith: settle })
    await tick()
    goOffline()
    act(() => { resetDrafts() })
    await act(async () => { fail(); await vi.advanceTimersByTimeAsync(0) })
    expect(await out).toEqual({ gone: true })
    expect(waitingReport('problem')).toBeNull()
    await goOnline()
    await tick(RETRY_MS * 2)
    expect(calls.words).toHaveLength(1)                    // never sent again for whoever is here now
    expect(calls.uploads).toHaveLength(0)
    expect(settle).not.toHaveBeenCalled()
  })

  it('with the same member still here, that send waits in the queue with the settler made on the press', async () => {
    const calls = server({ words: (n) => { if (n === 1) { online = false; return Promise.reject(new TypeError('Failed to fetch')) } return sentWords() } })
    const settle = vi.fn()
    expect(await deliver(report({ picture: aPicture() }), { waitWith: settle })).toEqual({ queued: true })
    expect(waitingReport('problem')).toMatchObject({ token: TOKEN, settle })
    await goOnline()
    await tick()
    expect(settle).toHaveBeenCalledTimes(1)
    expect(settle.mock.calls[0][0].receipt).toMatchObject({ no: 1042, upload: TOKEN })
    expect(calls.order).toEqual(['words', 'words', 'picture'])
  })

  it('without a settler deliver queues nothing (the queue\'s own tries pass none)', async () => {
    server({ words: () => { online = false; return Promise.reject(new TypeError('Failed to fetch')) } })
    expect(await deliver(report())).toEqual({ line: FAILED, again: true })
    expect(waitingReport('problem')).toBeNull()
  })

  it('⛔ a change of member while the picture is being flattened: no attachment request leaves', async () => {
    let flat
    const calls = server()
    const picture = aPicture({ flat: new Promise((resolve) => { flat = () => resolve(new Blob(['flat'], { type: 'image/webp' })) }) })
    const out = await deliver(report({ picture }))
    expect(out.receipt.upload).toBe(TOKEN)                 // the words went; the picture waits for its flattened bytes
    act(() => { resetDrafts() })
    await act(async () => { flat(); await vi.advanceTimersByTimeAsync(0) })
    await tick(RETRY_MS)
    expect(calls.uploads).toHaveLength(0)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(uploadState(TOKEN)).toBeNull()
  })

  it('clearOutbox stops a picture that is on its way', async () => {
    const calls = server({ upload: () => new Promise(() => {}) })
    startUpload(TOKEN, { id: 'r_1', messageId: 'm_1' }, aPicture())
    await tick()
    expect(calls.uploads[0].init.signal.aborted).toBe(false)
    clearOutbox()
    expect(calls.uploads[0].init.signal.aborted).toBe(true)
    expect(uploadState(TOKEN)).toBeNull()
  })

  it('⛔ nothing is written to storage, or read from it: not the words, not the picture, not the queue', async () => {
    const touched = ['setItem', 'getItem', 'removeItem', 'clear', 'key'].map((m) => vi.spyOn(Storage.prototype, m))
    const opened = typeof indexedDB !== 'undefined' ? vi.spyOn(indexedDB, 'open') : null
    server({ upload: (n) => (n === 1 ? json({}, 503) : stored()) })
    const stop = onOutbox(() => {})
    goOffline()
    queueReport(report({ picture: aPicture() }), sendSettler('problem'))
    await tick(RETRY_MS)
    await goOnline()
    await tick()
    retryUpload(TOKEN)
    await tick()
    takeBack('problem')
    clearOutbox()
    stop()
    for (const spy of touched) expect(spy, spy.getMockName()).not.toHaveBeenCalled()
    if (opened) expect(opened).not.toHaveBeenCalled()
  })

  it('⛔ the browser is asked before leaving only while something waits', async () => {
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    const leaving = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented }
    expect(leaving()).toBe(false)
    server()
    goOffline()
    queueReport(report(), vi.fn())
    expect(listenersFor(added, 'beforeunload')).toBe(1)
    expect(listenersFor(added, 'online')).toBe(1)
    expect(leaving()).toBe(true)
    // a second report waiting adds no second listener
    queueReport(report({ kind: 'idea' }), vi.fn())
    expect(listenersFor(added, 'beforeunload')).toBe(1)
    takeBack('idea')
    expect(leaving()).toBe(true)                      // one still waits
    await goOnline()
    await tick()
    expect(waitingReport('problem')).toBeNull()
    expect(listenersFor(removed, 'beforeunload')).toBe(1)
    expect(listenersFor(removed, 'online')).toBe(1)
    expect(leaving()).toBe(false)
    // taken back, and a change of member, take it off too
    goOffline()
    queueReport(report(), vi.fn())
    expect(leaving()).toBe(true)
    takeBack('problem')
    expect(leaving()).toBe(false)
    queueReport(report(), vi.fn())
    clearOutbox()
    expect(leaving()).toBe(false)
    // and no timer is left running
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('what the server lets the panel do about pictures (ruling R3-3)', () => {
  it('asked once for the page session, however many ask at once', async () => {
    const calls = server({ options: () => json({ picture: 'auto' }) })
    expect(pictureSetting()).toBe('')
    const [a, b] = await Promise.all([askOptions(), askOptions()])
    expect([a, b]).toEqual(['auto', 'auto'])
    expect(await askOptions()).toBe('auto')
    expect(pictureSetting()).toBe('auto')
    expect(calls.options).toBe(1)
  })

  it.each([
    ['auto', 'auto'], ['off', 'off'], ['button', 'button'], ['AUTO', 'button'], ['always', 'button'], [null, 'button'], [1, 'button'],
  ])('"picture": %j reads as %s (a word this build does not know is the careful one)', async (value, want) => {
    server({ options: () => json({ picture: value }) })
    expect(await askOptions()).toBe(want)
    expect(pictureSetting()).toBe(want)
  })

  it('a failure is no answer: the next call asks again, and nothing is taken by itself meanwhile', async () => {
    const calls = server({ options: (n) => (n === 1 ? json({}, 500) : n === 2 ? Promise.reject(new TypeError('Failed to fetch')) : json({ picture: 'auto' })) })
    expect(await askOptions()).toBe('')
    expect(pictureSetting()).toBe('')
    expect(await askOptions()).toBe('')
    expect(await askOptions()).toBe('auto')
    expect(calls.options).toBe(3)
  })
})

describe('the panel while a report waits (B7)', () => {
  const open = (props = {}) => render(createElement(ReportPanel, { kind: 'problem', onClose: () => {}, ...props }))
  const box = () => screen.getByRole('textbox')
  const type = (text) => fireEvent.change(box(), { target: { value: text } })
  const sendBtn = () => document.querySelector('[data-report-form] button[class*="send"]')
  const said = () => screen.getAllByRole('status').map((s) => s.textContent).filter(Boolean)
  const heading = () => screen.queryByRole('heading', { name: 'Sent. Report 1042.' })

  it('Send while offline: nothing is posted; the line says it will go, Send reads "Waiting to send", and there is Edit', async () => {
    const calls = server()
    open()
    await tick()
    const hint = () => document.querySelector('[data-report-form] [class*="hint"]')
    expect(hint()).toBeTruthy()
    goOffline()
    type('The chart froze')
    sendBtn().focus()
    fireEvent.click(sendBtn())
    await tick()
    expect(calls.words).toHaveLength(0)
    expect(said()).toEqual([OFFLINE])
    expect(hint()).toBeNull()                          // Edit has its place beside Send
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sendBtn().textContent).toBe('Waiting to send')
    expect(sendBtn().getAttribute('aria-disabled')).toBe('true')
    expect(sendBtn().disabled).toBe(false)            // it keeps the focus it holds
    expect(document.activeElement).toBe(sendBtn())
    expect(box().readOnly).toBe(true)
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(waitingReport('problem')).toMatchObject({ message: 'The chart froze' })
    // pressing it again sends nothing and queues nothing new
    const waits = waitingReport('problem')
    fireEvent.click(sendBtn())
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true })
    expect(waitingReport('problem')).toBe(waits)      // the same one: not queued again, its tries not started over
    expect(calls.words).toHaveLength(0)
  })

  it('back online: it goes once, on the token it waited with, and the open panel shows the receipt', async () => {
    const calls = server()
    open()
    await tick()
    goOffline()
    type('The chart froze')
    fireEvent.click(sendBtn())
    const token = waitingReport('problem').token
    await goOnline()
    await tick()
    expect(calls.words).toHaveLength(1)
    expect(calls.words[0].body).toMatchObject({ kind: 'problem', message: 'The chart froze', token })
    expect(heading()).toBeTruthy()
    expect(document.activeElement).toBe(heading())
    expect(waitingReport('problem')).toBeNull()
    expect(getDraft('problem')).toBeNull()
    expect(unseenReceipt()).toBeNull()               // shown: not kept for the next panel
  })

  it('with a picture: the words, then the picture, and the receipt says how it went', async () => {
    const calls = server()
    open()
    await tick()
    fireEvent.change(document.querySelector('[data-picture-file]'), { target: { files: [new File(['raw'], 'mine.png', { type: 'image/png' })] } })
    await tick()
    expect(document.querySelector('[data-picture-row]').getAttribute('data-state')).toBe('ready')
    goOffline()
    type('See my screenshot')
    fireEvent.click(sendBtn())
    await tick()
    // while it waits the row shows what goes, and takes no press
    expect(screen.queryByRole('button', { name: 'Remove the picture' })).toBeNull()
    expect(calls.order).toEqual([])
    await goOnline()
    await tick()
    expect(calls.order).toEqual(['words', 'picture'])
    expect(calls.words[0].body.context.shot).toBe('chosen')
    expect(calls.uploads[0].url).toBe(`${UPLOAD_URL}?report=1&hidden=0&source=chosen`)
    expect(heading()).toBeTruthy()
    expect(said()).toEqual(['Your picture went with it.'])
  })

  it('Edit takes it back: the words can be changed, focus is in the text box, and nothing is sent behind the member\'s back', async () => {
    const calls = server()
    open()
    await tick()
    goOffline()
    type('The chart froze')
    fireEvent.click(sendBtn())
    const edit = screen.getByRole('button', { name: 'Edit' })
    edit.focus()
    fireEvent.click(edit)
    expect(waitingReport('problem')).toBeNull()
    expect(box().readOnly).toBe(false)
    expect(box().value).toBe('The chart froze')
    expect(document.activeElement).toBe(box())
    expect(sendBtn().textContent).toBe('Send')
    expect(sendBtn().hasAttribute('aria-disabled')).toBe(false)
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(said()).toEqual([])
    await goOnline()
    await tick(RETRY_MS)
    expect(calls.words).toHaveLength(0)
  })

  it('a send that fails because the connection went waits too, on the same token, instead of asking the member again', async () => {
    const calls = server({ words: (n) => { if (n === 1) { online = false; return Promise.reject(new TypeError('Failed to fetch')) } return sentWords() } })
    open()
    await tick()
    type('The chart froze')
    fireEvent.click(sendBtn())
    await tick()
    expect(calls.words).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(said()).toEqual([OFFLINE])
    expect(sendBtn().textContent).toBe('Waiting to send')
    await goOnline()
    await tick()
    expect(calls.words).toHaveLength(2)
    expect(calls.words[1].body.token).toBe(calls.words[0].body.token)
    expect(heading()).toBeTruthy()
  })

  it('a send that fails while the browser is online is Release 2\'s: the failure line, and nothing waits', async () => {
    server({ words: () => json({}, 503) })
    open()
    await tick()
    type('The chart froze')
    fireEvent.click(sendBtn())
    await tick()
    expect(screen.getByRole('alert').textContent).toBe(FAILED)
    expect(waitingReport('problem')).toBeNull()
    expect(sendBtn().textContent).toBe('Send')
  })

  it('the panel may be closed meanwhile: reopened, it shows the same waiting state', async () => {
    const calls = server()
    open()
    await tick()
    goOffline()
    type('The chart froze')
    fireEvent.click(sendBtn())
    cleanup()
    await tick()
    open()
    await tick()
    expect(box().value).toBe('The chart froze')
    expect(box().readOnly).toBe(true)
    expect(sendBtn().textContent).toBe('Waiting to send')
    expect(said()).toEqual([OFFLINE])
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(calls.words).toHaveLength(0)
  })

  it('reopened while a report with a picture waits: the row shows the picture that waits with it, and takes no press', async () => {
    const calls = server()
    open()
    await tick()
    fireEvent.change(document.querySelector('[data-picture-file]'), { target: { files: [new File(['raw'], 'mine.png', { type: 'image/png' })] } })
    await tick()
    goOffline()
    type('See my screenshot')
    fireEvent.click(sendBtn())
    await tick()
    cleanup()
    await tick()
    open()
    await tick()
    const row = document.querySelector('[data-picture-row]')
    expect(row.getAttribute('data-state')).toBe('ready')
    expect(within(row).getByText('Your picture')).toBeTruthy()
    expect(within(row).queryByRole('button', { name: 'Remove the picture' })).toBeNull()
    // it is the same report that goes, with the same picture
    await goOnline()
    await tick()
    expect(calls.order).toEqual(['words', 'picture'])
    expect(calls.words[0].body.context.shot).toBe('chosen')
  })

  it('⛔ another member arrives while that panel shows the picture that waits: the row lets go of it too, and nothing of it goes later', async () => {
    const calls = server()
    open()
    await tick()
    fireEvent.change(document.querySelector('[data-picture-file]'), { target: { files: [new File(['raw'], 'mine.png', { type: 'image/png' })] } })
    await tick()
    goOffline()
    type('See my screenshot')
    fireEvent.click(sendBtn())
    await tick()
    cleanup()
    await tick()
    open()
    await tick()
    const row = () => document.querySelector('[data-picture-row]')
    expect(row().getAttribute('data-state')).toBe('ready')          // the picture that waits, shown from the queue
    expect(row().querySelector('img')).not.toBeNull()
    act(() => { resetDrafts() })
    await tick()
    expect(row().getAttribute('data-state')).not.toBe('ready')
    expect(row().querySelector('img')).toBeNull()
    expect(within(row()).queryByText('Your picture')).toBeNull()
    await goOnline()
    await tick(RETRY_MS)
    expect(calls.words).toHaveLength(0)
    expect(calls.uploads).toHaveLength(0)
  })

  it('an answer for a member who has gone is dropped: no receipt is kept for whoever is on the page now', () => {
    const settle = sendSettler('problem')
    resetDrafts()                                     // another member, or nobody
    settle({ receipt: { kind: 'problem', no: 1042, words: 'The chart froze' } })
    expect(unseenReceipt()).toBeNull()
    // the same answer for the member who is still here is kept
    sendSettler('problem')({ receipt: { kind: 'problem', no: 1043, words: 'Again' } })
    expect(unseenReceipt()).toMatchObject({ no: 1043 })
  })

  it('"the picture was removed" lives with the draft: saying it was not, with nothing written, leaves no draft behind', () => {
    setPictureRemoved('problem', false)
    expect(getDraft('problem')).toBeNull()
    setPictureRemoved('problem', true)
    expect(pictureRemoved('problem')).toBe(true)
    expect(pictureRemoved('idea')).toBe(false)
    setPictureRemoved('problem', false)
    expect(pictureRemoved('problem')).toBe(false)
  })

  it('a report of another kind goes while this panel is open: the panel keeps its form, and the receipt waits for the next one', async () => {
    const calls = server()
    open()
    await tick()
    goOffline()
    type('The chart froze')
    fireEvent.click(sendBtn())
    cleanup()
    await tick()
    open({ kind: 'idea' })
    await tick()
    type('An idea')
    await goOnline()
    await tick()
    expect(calls.words).toHaveLength(1)
    expect(heading()).toBeNull()
    expect(box().value).toBe('An idea')
    expect(unseenReceipt()).toMatchObject({ kind: 'problem', no: 1042 })
  })

  it('it went while the panel was closed: the next panel to open shows its receipt', async () => {
    const calls = server()
    open()
    await tick()
    goOffline()
    type('The chart froze')
    fireEvent.click(sendBtn())
    cleanup()
    await tick()
    await goOnline()
    await tick()
    expect(calls.words).toHaveLength(1)
    open({ kind: 'question' })
    await tick()
    expect(heading()).toBeTruthy()
  })

  it('while a try is on its way Send reads "Sending…" and Edit says it is off, without leaving the page', async () => {
    let answer
    server({ words: () => new Promise((resolve) => { answer = () => resolve(json({}, 503)) }) })
    open()
    await tick()
    goOffline()
    type('The chart froze')
    fireEvent.click(sendBtn())
    const edit = screen.getByRole('button', { name: 'Edit' })
    edit.focus()
    await goOnline()
    expect(sendBtn().textContent).toBe('Sending…')
    expect(screen.getByRole('button', { name: 'Edit' })).toBe(edit)
    expect(edit.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(edit)
    fireEvent.click(edit)
    expect(waitingReport('problem')).not.toBeNull()
    await act(async () => { answer(); await vi.advanceTimersByTimeAsync(0) })
    expect(sendBtn().textContent).toBe('Waiting to send')
    expect(edit.hasAttribute('aria-disabled')).toBe(false)
  })

  it('given up after 20 tries: the failure line, the words still there, and Send works again', async () => {
    const calls = server({ words: () => json({}, 503) })
    open()
    await tick()
    goOffline()
    type('The chart froze')
    fireEvent.click(sendBtn())
    online = true
    await tick(RETRY_MS * MAX_TRIES)
    expect(calls.words).toHaveLength(20)
    expect(screen.getByRole('alert').textContent).toBe(FAILED)
    expect(box().value).toBe('The chart froze')
    expect(box().readOnly).toBe(false)
    expect(sendBtn().textContent).toBe('Send')
    expect(sendBtn().hasAttribute('aria-disabled')).toBe(false)
    expect(said()).toEqual([])
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  })

  it('⛔ another member arrives while this panel\'s words are out and the connection goes: nothing is queued for them, and the panel is a plain form again', async () => {
    let fail
    const calls = server({ words: () => new Promise((_resolve, reject) => { fail = () => reject(new TypeError('Failed to fetch')) }) })
    open()
    await tick()
    type('The chart froze')
    fireEvent.click(sendBtn())
    await tick()
    expect(calls.words).toHaveLength(1)
    goOffline()
    act(() => { resetDrafts() })
    await act(async () => { fail(); await vi.advanceTimersByTimeAsync(0) })
    await tick()
    expect(waitingReport('problem')).toBeNull()            // the old code re-queued it here, with a settler made after the change
    expect(sendBtn().textContent).toBe('Send')
    expect(said()).toEqual([])
    await goOnline()
    await tick(RETRY_MS * 2)
    expect(calls.words).toHaveLength(1)
    expect(calls.uploads).toHaveLength(0)
    expect(unseenReceipt()).toBeNull()
  })

  it('another member on the page: the waiting report is gone, and the panel says nothing waits', async () => {
    const calls = server()
    open()
    await tick()
    goOffline()
    type('The chart froze')
    fireEvent.click(sendBtn())
    act(() => { resetDrafts() })
    expect(sendBtn().textContent).toBe('Send')
    expect(said()).toEqual([])
    await goOnline()
    await tick(RETRY_MS)
    expect(calls.words).toHaveLength(0)
  })
})
