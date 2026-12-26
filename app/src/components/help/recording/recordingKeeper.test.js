// The recording a report panel holds (recording/recordingKeeper.js): what it keeps, what it lets go of, when the
// panel is out of the way, and which browsers are offered a recording at all. What the row and the recorder do with
// it is in RecordingRow.test.jsx and screenRecorder.test.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COUNTDOWN_SECONDS, MAX_SECONDS, canRecordTab, createRecordingKeeper, dropRecordings, isLive, makeClip, openRecorders,
  stopLiveRecording,
} from './recordingKeeper'

const made = []
const keeperOf = ({ attached = true } = {}) => {
  const k = createRecordingKeeper()
  if (attached) k.attach()
  made.push(k)
  return k
}
const blob = () => new Blob(['clip'], { type: 'video/webm' })
const session = () => ({ stop: vi.fn(), cancel: vi.fn() })
let urls = 0

beforeEach(() => {
  urls = 0
  URL.createObjectURL = vi.fn(() => { urls += 1; return `blob:clip-${urls}` })
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  while (made.length) made.pop().release()
  vi.restoreAllMocks()
})

describe('what it holds', () => {
  it('starts with nothing: no recording, nothing on its way, and "Hide my amounts" on', () => {
    const k = keeperOf()
    expect(k.get()).toEqual({ phase: 'idle', hide: true, left: 0, seconds: 0, clip: null, line: '', off: false, drops: 0 })
    expect(k.session).toBeNull()
  })

  it('get() is the same frozen object until something changes, and a change tells each listener once', () => {
    const k = keeperOf()
    const a = vi.fn()
    const b = vi.fn()
    k.subscribe(a)
    const stop = k.subscribe(b)
    const before = k.get()
    expect(Object.isFrozen(before)).toBe(true)
    k.set({ phase: 'idle', hide: true })            // nothing new: nobody is told, the snapshot is the same one
    expect(k.get()).toBe(before)
    expect(a).not.toHaveBeenCalled()
    k.set({ phase: 'ask' })
    expect(k.get()).not.toBe(before)
    expect(k.get().phase).toBe('ask')
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 1])
    stop()
    k.set({ line: 'Nothing was recorded.' })
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([2, 1])
  })

  it('the limits the member is told: thirty seconds, after a count of three', () => {
    expect([MAX_SECONDS, COUNTDOWN_SECONDS]).toEqual([30, 3])
  })
})

describe('the recording itself', () => {
  it('makeClip: the bytes, how long, whether amounts were hidden, and the address the row plays it from', () => {
    const bytes = blob()
    const clip = makeClip(bytes, 7, true)
    expect(clip).toEqual({ blob: bytes, seconds: 7, hidden: true, mime: 'video/webm', url: 'blob:clip-1', waited: false })
    expect(Object.isFrozen(clip)).toBe(true)
    expect(makeClip(blob(), 3, false, { waited: true })).toMatchObject({ hidden: false, waited: true })
  })

  it('⛔ its address never outlives it: replaced, removed, the panel closed or another member on the page', () => {
    const k = keeperOf()
    k.set({ clip: makeClip(blob(), 5, true) })
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    k.set({ clip: makeClip(blob(), 6, true) })                     // replaced
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith('blob:clip-1')
    k.set({ clip: null })                                          // removed
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith('blob:clip-2')

    k.set({ clip: makeClip(blob(), 7, true) })
    k.release()                                                    // the panel closed
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith('blob:clip-3')
    expect(k.get().clip).toBeNull()

    const other = keeperOf()
    other.set({ clip: makeClip(blob(), 8, true) })
    dropRecordings()                                               // another member
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith('blob:clip-4')
    expect(other.get().clip).toBeNull()
  })

  it('a change that does not touch the recording leaves its address alone', () => {
    const k = keeperOf()
    const clip = makeClip(blob(), 5, true)
    k.set({ clip })
    k.set({ line: 'a line', phase: 'ask' })
    k.set({ clip })                                                // the same one again
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })
})

describe('the panel closes, or another member takes the page', () => {
  it('closing stops whatever records, keeps nothing, and the keeper is no longer followed', () => {
    const k = keeperOf()
    const s = session()
    k.session = s
    k.set({ phase: 'recording', seconds: 4 })
    expect(openRecorders()).toBe(1)
    k.release()
    expect(s.cancel).toHaveBeenCalledTimes(1)
    expect(s.stop).not.toHaveBeenCalled()                          // cancel, never stop: nothing of it is kept
    expect(k.session).toBeNull()
    expect(k.get()).toMatchObject({ phase: 'idle', seconds: 0, clip: null })
    expect(openRecorders()).toBe(0)
  })

  it('⛔ another member: every open panel stops recording, drops its recording, and starts again for whoever is here', () => {
    const a = keeperOf()
    const b = keeperOf()
    const apart = keeperOf({ attached: false })                    // CONTROL: a keeper no panel has on the page
    const sa = session()
    a.session = sa
    a.set({ phase: 'countdown', left: 2, hide: false })
    b.set({ clip: makeClip(blob(), 9, false), off: true, line: 'Recording is not available in this browser.' })
    apart.set({ clip: makeClip(blob(), 2, true) })

    dropRecordings()
    expect(sa.cancel).toHaveBeenCalledTimes(1)
    expect(a.get()).toEqual({ phase: 'idle', hide: true, left: 0, seconds: 0, clip: null, line: '', off: false, drops: 1 })
    expect(b.get()).toEqual({ phase: 'idle', hide: true, left: 0, seconds: 0, clip: null, line: '', off: false, drops: 1 })
    expect(apart.get().clip).not.toBeNull()
    expect(apart.get().drops).toBe(0)
  })
})

describe('out of the way', () => {
  it('the panel is away for the countdown, the recording and the moment it is saved, and at no other time', () => {
    expect(['idle', 'ask', 'starting', 'countdown', 'recording', 'saving'].filter(isLive)).toEqual(['countdown', 'recording', 'saving'])
  })

  it('stopLiveRecording stops the one that is live (what it has is kept) and says so; with none it says no', () => {
    const idle = keeperOf()
    const live = keeperOf()
    const si = session()
    const sl = session()
    idle.session = si
    idle.set({ phase: 'ask' })
    expect(stopLiveRecording()).toBe(false)
    live.session = sl
    live.set({ phase: 'recording' })
    expect(stopLiveRecording()).toBe(true)
    expect(sl.stop).toHaveBeenCalledTimes(1)
    expect(sl.cancel).not.toHaveBeenCalled()
    expect(si.stop).not.toHaveBeenCalled()
  })
})

describe('who is offered a recording: a Chromium engine that can share one tab', () => {
  const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'
  const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
  const Recorder = Object.assign(function Recorder() {}, { isTypeSupported: () => true })
  const share = { getDisplayMedia: () => Promise.resolve() }
  // (a part named in `opts` is taken as given, undefined included: that is the browser that has none)
  const win = (userAgent, opts = {}) => ({
    navigator: {
      userAgent,
      mediaDevices: 'mediaDevices' in opts ? opts.mediaDevices : share,
      ...(opts.brands ? { userAgentData: { brands: opts.brands } } : {}),
    },
    MediaRecorder: 'MediaRecorder' in opts ? opts.MediaRecorder : Recorder,
  })

  it('yes: Chrome, and any other Chromium by its brands', () => {
    expect(canRecordTab(win(CHROME))).toBe(true)
    expect(canRecordTab(win('Mozilla/5.0 Something', { brands: [{ brand: 'Chromium', version: '131' }] }))).toBe(true)
  })

  it('no: an engine that shares a whole window or screen instead (Firefox, Safari), whatever else it can do', () => {
    expect(canRecordTab(win(FIREFOX))).toBe(false)
    expect(canRecordTab(win(SAFARI))).toBe(false)
  })

  it('no: a Chromium with no screen sharing (a phone), or with no recorder', () => {
    expect(canRecordTab(win(CHROME, { mediaDevices: {} }))).toBe(false)
    expect(canRecordTab(win(CHROME, { mediaDevices: undefined }))).toBe(false)
    expect(canRecordTab(win(CHROME, { MediaRecorder: undefined }))).toBe(false)
    expect(canRecordTab(win(CHROME, { MediaRecorder: function NoTypes() {} }))).toBe(false)
  })

  it('no: the desktop app (the same engine in its own shell, where sharing one tab has not been tried)', () => {
    window.uctDesktop = { bridgeVersion: 1, capabilities: [] }
    try {
      expect(canRecordTab(win(CHROME))).toBe(false)
    } finally { delete window.uctDesktop }
    expect(canRecordTab(win(CHROME))).toBe(true)                   // CONTROL: the same browser outside it
  })

  it('no window, or one that throws when asked: no, and never an error', () => {
    expect(canRecordTab(null)).toBe(false)
    const angry = { get navigator() { throw new Error('no') } }
    expect(canRecordTab(angry)).toBe(false)
  })

  it('this test window (jsdom) is not offered one: the panel tests elsewhere run without a recording row', () => {
    expect(canRecordTab()).toBe(false)
  })
})
