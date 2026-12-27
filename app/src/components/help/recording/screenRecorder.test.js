// Recording this tab (recording/screenRecorder.js), against a stand-in browser: what it asks for, what it refuses,
// that nothing is recorded before the countdown ends, and that the tab is let go of on every road out.
// The browser's parts are stand-ins (a real capture is checked on a real screen); the keeper and the mask are real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RECORD_DECLINED, RECORD_FAILED, RECORD_TAB_ONLY, RECORD_TOO_BIG, RECORD_TOO_SHORT, RECORD_UNAVAILABLE,
} from '../reportCopy'
import { RECORDING_ATTR } from './recordMask'
import { createRecordingKeeper, dropRecordings } from './recordingKeeper'
import { LEAD_MS, MAX_BYTES, MIN_MS, SHARE_ASK, TYPES, VIDEO_BITS, isThisTab, pickType, startRecording } from './screenRecorder'

// How long the browser says a recording plays (clipPlayback.js lengthOf). null: a browser that cannot say (the clock
// is what there is), which is what the stand-in browser of these cases is unless a case says otherwise.
const playback = vi.hoisted(() => ({ lengthOf: vi.fn(() => null) }))
vi.mock('./clipPlayback', () => playback)

const root = document.documentElement
// The name this tab gives the browser, once for the page (a plain function: nothing resets it between cases).
let given = ''
const named = []
const nameTab = (config) => { given = config.handle; named.push(config) }

class Track {
  constructor({ surface = 'browser', handle = 'self' } = {}) {
    this.surface = surface
    this.handle = handle
    this.stopped = false
    this.listeners = new Set()
    if (handle === 'unknown') this.getCaptureHandle = undefined      // a browser that cannot say which tab
  }
  getSettings() { return { displaySurface: this.surface } }
  getCaptureHandle() { return this.handle === 'self' ? { handle: given } : this.handle === 'other' ? { handle: 'another-tab' } : null }
  stop() { this.stopped = true }
  addEventListener(type, fn) { if (type === 'ended') this.listeners.add(fn) }
  removeEventListener(type, fn) { this.listeners.delete(fn) }
  /** The browser's own "Stop sharing". */
  end() { for (const fn of [...this.listeners]) fn() }
}
const streamOf = (track) => ({ getTracks: () => [track], getVideoTracks: () => [track] })

const recorders = []
let supported = []
let chunkBytes = 1000
let throwOnStart = false
class Recorder {
  static isTypeSupported(type) { return supported.includes(type) }
  constructor(stream, options) {
    this.stream = stream
    this.options = options
    this.state = 'inactive'
    recorders.push(this)
  }
  start(slice) {
    if (throwOnStart) throw new Error('no encoder')
    this.slice = slice
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob([new Uint8Array(chunkBytes)]) })
    this.onstop?.()
  }
}

const keepers = []
let share = null
function keeperOf(patch = {}) {
  const k = createRecordingKeeper()
  k.attach()
  k.set({ phase: 'ask', ...patch })
  keepers.push(k)
  return k
}
/** Start pressed, and the browser's question answered with `track`. */
async function begin({ track = new Track(), ...patch } = {}) {
  share.mockResolvedValue(streamOf(track))
  const k = keeperOf(patch)
  await startRecording(k)
  return { k, track }
}
const pass = (ms) => vi.advanceTimersByTime(ms)
const notRecording = () => {
  expect(root.hasAttribute(RECORDING_ATTR)).toBe(false)
  expect(root.dataset.privacy).toBeUndefined()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  supported = ['video/webm;codecs=vp9', 'video/webm']
  chunkBytes = 1000
  throwOnStart = false
  recorders.length = 0
  playback.lengthOf.mockReset()
  playback.lengthOf.mockReturnValue(null)
  share = vi.fn()
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: share, setCaptureHandleConfig: nameTab } })
  globalThis.MediaRecorder = Recorder
  URL.createObjectURL = vi.fn(() => 'blob:clip')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  while (keepers.length) keepers.pop().release()
  vi.useRealTimers()
  delete navigator.mediaDevices
  delete globalThis.MediaRecorder
  delete root.dataset.privacy
})

describe('what the browser is asked for', () => {
  it('⛔ this tab, as a picture, and no sound: never a window, a screen or a microphone', async () => {
    await begin()
    expect(share).toHaveBeenCalledTimes(1)
    expect(share).toHaveBeenCalledWith(SHARE_ASK)
    expect(SHARE_ASK.audio).toBe(false)
    expect(SHARE_ASK.video.displaySurface).toBe('browser')
    expect(SHARE_ASK).toMatchObject({ preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude' })
    expect(SHARE_ASK.video.frameRate.max).toBeLessThanOrEqual(20)
  })

  it('while the browser asks, the row says so and nothing is hidden or recorded yet', async () => {
    let answer
    share.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const k = keeperOf()
    const going = startRecording(k)
    expect(k.get().phase).toBe('starting')
    notRecording()
    expect(recorders).toHaveLength(0)
    answer(streamOf(new Track()))
    await going
    expect(k.get().phase).toBe('countdown')
  })

  it('this tab is named to the browser once for the page, readable by this site only', async () => {
    await begin()
    await begin()
    expect(named).toHaveLength(1)
    expect(named[0]).toEqual({ handle: given, exposeOrigin: false, permittedOrigins: [window.location.origin] })
    expect(given).toMatch(/^uct-[a-z0-9]+$/)
  })

  it('a second Start while one is on its way asks nothing more', async () => {
    const { k } = await begin()
    await startRecording(k)
    expect(share).toHaveBeenCalledTimes(1)
  })
})

describe('the member, or the browser, says no', () => {
  it('the member says no: "Nothing was recorded.", the card is still there, and nothing was shared or hidden', async () => {
    share.mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    const k = keeperOf()
    await startRecording(k)
    expect(k.get()).toMatchObject({ phase: 'ask', line: RECORD_DECLINED, clip: null, off: false })
    expect(k.session).toBeNull()
    expect(recorders).toHaveLength(0)
    notRecording()
  })

  it('the browser cannot do it at all: the button is not offered again, and one line says why', async () => {
    share.mockRejectedValue(Object.assign(new Error('nope'), { name: 'NotSupportedError' }))
    const k = keeperOf()
    await startRecording(k)
    expect(k.get()).toMatchObject({ phase: 'idle', off: true, line: RECORD_UNAVAILABLE, clip: null })
    expect(k.session).toBeNull()
  })

  it('no kind of recording this browser can write: the tab is let go of at once', async () => {
    supported = []
    const { k, track } = await begin()
    expect(track.stopped).toBe(true)
    expect(k.get()).toMatchObject({ phase: 'idle', off: true, line: RECORD_UNAVAILABLE })
    notRecording()
  })
})

describe('⛔ this tab and nothing else', () => {
  it.each([
    ['a whole screen', { surface: 'monitor' }],
    ['a window', { surface: 'window' }],
    ['another tab', { surface: 'browser', handle: 'other' }],
    ['a tab the browser will not name', { surface: 'browser', handle: 'none' }],
  ])('%s was shared: it is let go of at once, nothing is recorded or hidden, and the row says to choose this tab', async (_what, shared) => {
    const { k, track } = await begin({ track: new Track(shared) })
    expect(track.stopped).toBe(true)
    expect(k.get()).toMatchObject({ phase: 'ask', line: RECORD_TAB_ONLY, clip: null })
    expect(k.session).toBeNull()
    pass(40000)
    expect(recorders).toHaveLength(0)
    notRecording()
  })

  it('isThisTab: a tab, and where the browser can say which, this one', () => {
    expect(isThisTab(new Track(), given)).toBe(true)
    expect(isThisTab(new Track({ surface: 'monitor' }), given)).toBe(false)
    expect(isThisTab(new Track({ handle: 'other' }), given)).toBe(false)
    expect(isThisTab(new Track({ handle: 'none' }), given)).toBe(false)
    // a browser with no way to say which tab: the kind of surface is all there is to go by
    expect(isThisTab(new Track({ handle: 'unknown' }), given)).toBe(true)
    expect(isThisTab(new Track({ handle: 'other' }), '')).toBe(true)
    expect(isThisTab({ getSettings() { throw new Error('gone') } }, given)).toBe(false)
  })
})

describe('the countdown', () => {
  it('⛔ nothing is recorded during it, and the page already hides what it must', async () => {
    const { k } = await begin()
    expect(k.get()).toMatchObject({ phase: 'countdown', left: 3, seconds: 0 })
    expect(root.getAttribute(RECORDING_ATTR)).toBe('hide')
    expect(root.dataset.privacy).toBe('on')
    pass(1000)
    expect(k.get().left).toBe(2)
    pass(1000)
    expect(k.get().left).toBe(1)
    pass(900)
    expect(recorders).toHaveLength(0)
    expect(k.get().phase).toBe('countdown')
    // the bar says "Recording" one beat before the first picture is taken, so that picture is never of the countdown
    pass(100)
    expect(k.get()).toMatchObject({ phase: 'recording', seconds: 0, left: 0 })
    expect(recorders).toHaveLength(0)
    pass(LEAD_MS)
    expect(recorders).toHaveLength(1)
    expect(recorders[0].options).toEqual({ mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: VIDEO_BITS })
    expect(recorders[0].state).toBe('recording')
    expect(k.get()).toMatchObject({ phase: 'recording', seconds: 0 })
  })

  it('Cancel during it: nothing was recorded, the tab is let go of, and the card is back', async () => {
    const { k, track } = await begin()
    pass(1500)
    k.stop()
    expect(k.get()).toMatchObject({ phase: 'ask', clip: null, line: '', left: 0 })
    expect(track.stopped).toBe(true)
    expect(k.session).toBeNull()
    pass(10000)
    expect(recorders).toHaveLength(0)
    notRecording()
  })

  it('the browser\'s own "Stop sharing" during it: the same', async () => {
    const { k, track } = await begin()
    pass(500)
    track.end()
    expect(k.get()).toMatchObject({ phase: 'ask', clip: null })
    expect(recorders).toHaveLength(0)
    notRecording()
  })

  it('Stop in the beat before the first picture: nothing was recorded, and the row says it was too short', async () => {
    const { k, track } = await begin()
    pass(3000)
    expect(k.get().phase).toBe('recording')
    k.stop()
    expect(k.get()).toMatchObject({ phase: 'ask', clip: null, line: RECORD_TOO_SHORT })
    expect(track.stopped).toBe(true)
    pass(10000)
    expect(recorders).toHaveLength(0)
    notRecording()
  })
})

describe('recording', () => {
  const recordFor = async (ms, opts) => {
    const started = await begin(opts)
    pass(3000 + LEAD_MS)
    pass(ms)
    return started
  }

  it('Stop keeps what was recorded: the bytes, how long, that amounts were hidden; and the tab is let go of', async () => {
    const { k, track } = await recordFor(7000)
    expect(k.get()).toMatchObject({ phase: 'recording', seconds: 7 })
    k.stop()
    const { clip } = k.get()
    expect(k.get()).toMatchObject({ phase: 'idle', line: '', seconds: 0 })
    expect(clip).toMatchObject({ seconds: 7, hidden: true, mime: 'video/webm', url: 'blob:clip', waited: false })
    expect(clip.blob.size).toBe(1000)
    expect(clip.blob.type).toBe('video/webm')
    expect(track.stopped).toBe(true)
    expect(k.session).toBeNull()
    notRecording()
  })

  it('it stops by itself at thirty seconds', async () => {
    const { k, track } = await recordFor(29900)
    expect(k.get().phase).toBe('recording')
    pass(200)
    expect(k.get().phase).toBe('idle')
    expect(k.get().clip.seconds).toBe(30)
    expect(track.stopped).toBe(true)
    notRecording()
  })

  it('the browser\'s own "Stop sharing" keeps what was recorded, like Stop', async () => {
    const { k, track } = await recordFor(4000)
    track.end()
    expect(k.get().clip).toMatchObject({ seconds: 4 })
    notRecording()
  })

  it('"Hide my amounts" switched off: privacy mode is left alone, and the recording says amounts are showing', async () => {
    const { k } = await begin({ hide: false })
    expect(root.getAttribute(RECORDING_ATTR)).toBe('show')
    expect(root.dataset.privacy).toBeUndefined()
    pass(3000 + 2000)
    k.stop()
    expect(k.get().clip.hidden).toBe(false)
  })

  it(`shorter than ${MIN_MS / 1000} second: not kept, and the row says so`, async () => {
    const { k } = await recordFor(400)
    k.stop()
    expect(k.get()).toMatchObject({ phase: 'ask', clip: null, line: RECORD_TOO_SHORT })
    notRecording()
  })

  it('larger than can be sent: not kept, and the row says so', async () => {
    expect(MAX_BYTES).toBeLessThan(15 * 1024 * 1024)               // under the server's own limit
    chunkBytes = MAX_BYTES + 1
    const { k } = await recordFor(5000)
    k.stop()
    expect(k.get()).toMatchObject({ phase: 'ask', clip: null, line: RECORD_TOO_BIG })
  })

  it('the recorder cannot start: the tab is let go of and the row says it could not be made', async () => {
    throwOnStart = true
    const { k, track } = await begin()
    pass(3000 + LEAD_MS)
    expect(k.get()).toMatchObject({ phase: 'idle', clip: null, line: RECORD_FAILED })
    expect(track.stopped).toBe(true)
    notRecording()
  })
})

describe('how long it says the recording is', () => {
  const recordAndStop = async (ms) => {
    const started = await begin()
    pass(3000 + LEAD_MS)
    pass(ms)
    started.k.stop()
    return started
  }

  it('what the browser will play, rounded down like a player shows it: never the clock when the two differ', async () => {
    let say
    playback.lengthOf.mockReturnValue(new Promise((resolve) => { say = resolve }))
    const { k, track } = await recordAndStop(6000)
    // while the length is read the tab is already let go of, the bar says it is saving, and nothing is kept yet
    expect(playback.lengthOf).toHaveBeenCalledTimes(1)
    expect(playback.lengthOf.mock.calls[0][0].size).toBe(1000)
    expect(k.get()).toMatchObject({ phase: 'saving', clip: null })
    expect(track.stopped).toBe(true)
    notRecording()
    say(4.79)
    await Promise.resolve()
    expect(k.get()).toMatchObject({ phase: 'idle', line: '' })
    expect(k.get().clip).toMatchObject({ seconds: 4, hidden: true })
    expect(k.session).toBeNull()
  })

  it.each([
    ['the browser did not say in time', () => Promise.resolve(0), 6],
    ['reading it failed', () => Promise.reject(new Error('no')), 6],
    ['under a second of picture', () => Promise.resolve(0.4), 1],
    ['more than the limit', () => Promise.resolve(61), 30],
  ])('%s: the recording is kept all the same', async (_what, answer, seconds) => {
    playback.lengthOf.mockImplementation(answer)
    const { k } = await recordAndStop(6000)
    await Promise.resolve()
    await Promise.resolve()
    expect(k.get().clip).toMatchObject({ seconds })
  })

  it('⛔ the panel closes while the length is read: nothing of it is kept', async () => {
    let say
    playback.lengthOf.mockReturnValue(new Promise((resolve) => { say = resolve }))
    const { k } = await recordAndStop(6000)
    k.release()
    say(5.2)
    await Promise.resolve()
    expect(k.get()).toMatchObject({ phase: 'idle', clip: null })
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('a recording too short or too large is refused without its length being read', async () => {
    const { k } = await recordAndStop(400)
    expect(k.get().line).toBe(RECORD_TOO_SHORT)
    expect(playback.lengthOf).not.toHaveBeenCalled()
  })
})

describe('⛔ one member\'s', () => {
  it('another member takes the page mid-recording: it stops, the tab is let go of, and nothing of it is kept', async () => {
    const { k, track } = await begin()
    pass(3000 + 5000)
    dropRecordings()
    expect(track.stopped).toBe(true)
    expect(k.get()).toMatchObject({ phase: 'idle', clip: null, drops: 1 })
    notRecording()
  })

  it('the panel closes while the browser is still asking: whatever is then shared is let go of at once', async () => {
    let answer
    share.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const k = keeperOf()
    const going = startRecording(k)
    k.release()
    const track = new Track()
    answer(streamOf(track))
    await going
    expect(track.stopped).toBe(true)
    expect(k.get().phase).toBe('idle')
    pass(10000)
    expect(recorders).toHaveLength(0)
    notRecording()
  })
})

describe('what it writes', () => {
  it('the first kind this browser knows, WebM before MP4; none when it knows none', () => {
    expect(TYPES[0]).toMatch(/^video\/webm/)
    expect(TYPES[TYPES.length - 1]).toBe('video/mp4')
    expect(pickType(Recorder)).toBe('video/webm;codecs=vp9')
    supported = ['video/mp4']
    expect(pickType(Recorder)).toBe('video/mp4')
    supported = []
    expect(pickType(Recorder)).toBe('')
    expect(pickType(undefined)).toBe('')
  })
})
