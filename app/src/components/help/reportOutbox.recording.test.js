// A report's recording on its way out (reportOutbox.js, 2026-12-26): after the words, under the report's first
// message, with how far along it is; and everything that must stop it. The picture's own road is reportOutbox.test.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TOO_MANY_LINE } from '../../lib/supportLimits'
import { RECORDINGS_OFF } from './reportCopy'
import {
  OPTIONS_URL, REPORTS_URL, askOptions, clearOutbox, clipKey, deliver, onRecordingArrived, pictureSetting, recordingSetting,
  recordingUrl, resetOptions, retryUpload, uploadState, waitingReport, watchUpload,
} from './reportOutbox'

const TOKEN = 'report-000000000000000000000002'   // plain on purpose: a random-looking value reads as a credential to the scanner
const CLIP = clipKey(TOKEN)
const URL_7 = '/api/auth/tickets/r_1/messages/m_1/recording?hidden=1&seconds=7'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sentWords = () => json({ id: 'r_1', message_id: 'm_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1_766_500_000 })

// The recording goes by XMLHttpRequest (it can say how far along it is): a stand-in the test answers by hand.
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
const turn = () => new Promise((resolve) => { setTimeout(resolve, 0) })
const aClip = (more = {}) => ({ blob: new Blob(['clip'], { type: 'video/webm' }), seconds: 7, hidden: true, ...more })
const report = (more = {}) => ({ kind: 'problem', message: 'The chart froze', token: TOKEN, context: { v: 1, shot: 'none' }, picture: null, recording: aClip(), ...more })
let words = null
let pictureUploads = 0

beforeEach(() => {
  xhrs.length = 0
  pictureUploads = 0
  words = () => sentWords()
  globalThis.XMLHttpRequest = FakeXhr
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u === REPORTS_URL) return words()
    if (u.includes('/attachments?')) { pictureUploads += 1; return json({ id: 'a_1' }) }
    throw new Error(`a request nothing here should make: ${u}`)
  })
})
afterEach(() => {
  clearOutbox()
  resetOptions()
  vi.restoreAllMocks()
})

describe('where it goes', () => {
  it('under the report\'s first message, saying whether amounts were hidden and how long it is', () => {
    expect(recordingUrl('r_1', 'm_1', { hidden: true, seconds: 7 })).toBe(URL_7)
    expect(recordingUrl('r_1', 'm_1', { hidden: false, seconds: 29.6 })).toBe('/api/auth/tickets/r_1/messages/m_1/recording?hidden=0&seconds=30')
    expect(recordingUrl('r 1', 'm/1', { seconds: -4 })).toBe('/api/auth/tickets/r%201/messages/m%2F1/recording?hidden=1&seconds=0')
  })
})

describe('deliver: the words, then the recording', () => {
  it('⛔ nothing of the recording leaves before the words have answered', async () => {
    let answer
    words = () => new Promise((resolve) => { answer = resolve })
    const going = deliver(report())
    await turn()
    expect(xhrs).toHaveLength(0)
    answer(sentWords())
    const result = await going
    expect(xhrs).toHaveLength(1)
    expect(result.receipt.clip).toBe(CLIP)
    expect(result.receipt.upload).toBeUndefined()                  // no picture went: nothing to follow for one
  })

  it('one POST of the file, to the report\'s own address, named by what it is', async () => {
    await deliver(report())
    expect([xhrs[0].method, xhrs[0].url]).toEqual(['POST', URL_7])
    const file = xhrs[0].body.get('file')
    expect(file.name).toBe('recording.webm')
    expect(file.size).toBe(4)
    await deliver(report({ token: 'report-000000000000000000000003', recording: aClip({ blob: new Blob(['clip'], { type: 'video/mp4' }), hidden: false, seconds: 12 }) }))
    expect(xhrs[1].url).toBe('/api/auth/tickets/r_1/messages/m_1/recording?hidden=0&seconds=12')
    expect(xhrs[1].body.get('file').name).toBe('recording.mp4')
  })

  it('a report with a picture and a recording sends both, each followed under its own key', async () => {
    const picture = { flat: Promise.resolve(new Blob(['flat'], { type: 'image/webp' })), hidden: true, source: 'page', width: 1440, height: 900 }
    const { receipt } = await deliver(report({ picture }))
    await turn()
    expect(receipt.upload).toBe(TOKEN)
    expect(receipt.clip).toBe(CLIP)
    expect(pictureUploads).toBe(1)
    expect(xhrs).toHaveLength(1)
    expect(uploadState(TOKEN)).not.toHaveProperty('progress')      // a picture's state is as it always was
  })

  it('a report without one sends none', async () => {
    const { receipt } = await deliver(report({ recording: null }))
    expect(receipt.clip).toBeUndefined()
    expect(xhrs).toHaveLength(0)
  })

  it('the words refused: no recording goes', async () => {
    words = () => json({ detail: 'Too long' }, 400)
    const result = await deliver(report())
    expect(result.receipt).toBeUndefined()
    expect(xhrs).toHaveLength(0)
  })
})

describe('how it is doing', () => {
  it('sending, with how much has left in whole percent; the same snapshot until that changes; never 100 before the answer', async () => {
    await deliver(report())
    const first = uploadState(CLIP)
    expect(first).toEqual({ state: 'sending', extra: '', canRetry: false, progress: 0 })
    const heard = vi.fn()
    watchUpload(CLIP, heard)
    xhrs[0].progress(404, 1000)
    expect(uploadState(CLIP).progress).toBe(40)
    const at40 = uploadState(CLIP)
    xhrs[0].progress(409, 1000)                                     // still 40 percent: nobody is told
    expect(uploadState(CLIP)).toBe(at40)
    expect(heard).toHaveBeenCalledTimes(1)
    xhrs[0].progress(1000, 1000)
    expect(uploadState(CLIP).progress).toBe(99)
    xhrs[0].answer(200, { id: 'v_1' })
    await turn()
    expect(uploadState(CLIP)).toEqual({ state: 'sent', extra: '', canRetry: false, progress: 100 })
  })

  it('no answer, with a panel there: it is kept for "Try the recording again", which repeats the same upload and never the words', async () => {
    await deliver(report())
    watchUpload(CLIP, () => {})
    xhrs[0].lose()
    await turn()
    expect(uploadState(CLIP)).toEqual({ state: 'failed', extra: '', canRetry: true, progress: 0 })
    retryUpload(CLIP)
    expect(xhrs).toHaveLength(2)
    expect(xhrs[1].url).toBe(URL_7)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)               // the words went once
    xhrs[1].answer(200)
    await turn()
    expect(uploadState(CLIP).state).toBe('sent')
  })

  it('⛔ failed with NO panel there: the recording is dropped, and there is nothing to try again', async () => {
    await deliver(report())
    xhrs[0].lose()
    await turn()
    expect(uploadState(CLIP)).toMatchObject({ state: 'failed', canRetry: false })
    retryUpload(CLIP)
    expect(xhrs).toHaveLength(1)
  })

  it('recordings switched off at the server (403): it says so, and there is no second try even with a panel there', async () => {
    await deliver(report())
    watchUpload(CLIP, () => {})
    xhrs[0].answer(403, { detail: 'Recordings are turned off for now' })
    await turn()
    expect(uploadState(CLIP)).toEqual({ state: 'failed', extra: RECORDINGS_OFF, canRetry: false, progress: 0 })
  })

  it('too many in the hour (429) adds the wait line; too large (413) adds the server\'s own sentence', async () => {
    await deliver(report())
    watchUpload(CLIP, () => {})
    xhrs[0].answer(429)
    await turn()
    expect(uploadState(CLIP).extra).toBe(TOO_MANY_LINE)
    retryUpload(CLIP)
    xhrs[1].answer(413, { detail: 'Recording must be under 15 MB' })
    await turn()
    expect(uploadState(CLIP).extra).toBe('Recording must be under 15 MB.')
  })
})

describe('a conversation that is open meanwhile', () => {
  it('is told which report its recording has arrived for, once, and only when it has arrived', async () => {
    const heard = vi.fn()
    const stop = onRecordingArrived(heard)
    await deliver(report())
    xhrs[0].progress(500, 1000)
    expect(heard).not.toHaveBeenCalled()
    xhrs[0].answer(200, { id: 'v_1' })
    await turn()
    expect(heard.mock.calls).toEqual([['r_1']])
    stop()
    await deliver(report({ token: 'report-000000000000000000000004' }))
    xhrs[1].answer(200)
    await turn()
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('one that did not upload tells nobody, and being told changes nothing about what is kept for another try', async () => {
    const heard = vi.fn()
    const stop = onRecordingArrived(heard)
    await deliver(report())
    xhrs[0].lose()
    await turn()
    expect(heard).not.toHaveBeenCalled()
    // (no panel followed it: listening for the arrival is not following the upload)
    expect(uploadState(CLIP)).toMatchObject({ state: 'failed', canRetry: false })
    stop()
  })
})

describe('⛔ one member\'s', () => {
  it('another member takes the page while the words are out: no recording is uploaded', async () => {
    let answer
    words = () => new Promise((resolve) => { answer = resolve })
    const going = deliver(report())
    await turn()
    clearOutbox()
    answer(sentWords())
    expect(await going).toEqual({ gone: true })
    expect(xhrs).toHaveLength(0)
  })

  it('another member takes the page while it uploads: the upload is stopped and nothing of it is left', async () => {
    await deliver(report())
    clearOutbox()
    expect(xhrs[0].aborted).toBe(true)
    await turn()
    expect(uploadState(CLIP)).toBeNull()
  })

  it('offline: it waits with its report, and a change of member takes it out of the entry a panel may still hold', async () => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    globalThis.fetch = vi.fn(async () => { throw new TypeError('offline') })
    const settle = vi.fn()
    const clip = aClip()
    expect(await deliver(report({ recording: clip }), { waitWith: settle })).toEqual({ queued: true })
    const entry = waitingReport('problem')
    expect(entry.recording).toBe(clip)
    clearOutbox()
    expect(entry.recording).toBeNull()
    expect(waitingReport('problem')).toBeNull()
  })
})

describe('leaving the tab while it uploads', () => {
  it('a desktop browser asks first, and stops asking once it has gone', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const guards = (spy) => spy.mock.calls.filter(([type]) => type === 'beforeunload').length
    await deliver(report())
    expect(guards(add)).toBe(1)
    expect(guards(remove)).toBe(0)
    xhrs[0].answer(200)
    await turn()
    expect(guards(remove)).toBe(1)
  })
})

describe('what the server lets the panel do', () => {
  const options = (body, status = 200) => { globalThis.fetch = vi.fn(async (url) => { if (String(url) === OPTIONS_URL) return json(body, status); throw new Error('no') }) }

  it('until it has answered there is no word, and the panel offers no recording', () => {
    expect(recordingSetting()).toBe('')
  })

  it('"on" is on', async () => {
    options({ picture: 'button', recording: 'on' })
    await askOptions()
    expect([pictureSetting(), recordingSetting()]).toEqual(['button', 'on'])
  })

  it.each([
    ['says nothing about recordings (an older server)', { picture: 'auto' }],
    ['says off', { picture: 'auto', recording: 'off' }],
    ['says a word this build does not know', { picture: 'auto', recording: 'maybe' }],
  ])('a server that %s: off', async (_what, body) => {
    options(body)
    await askOptions()
    expect(recordingSetting()).toBe('off')
  })

  it('no answer: still no word, and the next panel asks again', async () => {
    options({}, 500)
    await askOptions()
    expect(recordingSetting()).toBe('')
    options({ picture: 'button', recording: 'on' })
    await askOptions()
    expect(recordingSetting()).toBe('on')
  })
})
