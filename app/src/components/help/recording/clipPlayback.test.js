// How long a recording really is (recording/clipPlayback.js lengthOf): read from the browser's own player, with a
// stand-in for it here (jsdom plays nothing; a real file is read on a real screen).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lengthOf } from './clipPlayback'

const blob = new Blob([new Uint8Array(64)], { type: 'video/webm' })
let video = null
let canPlay = 'probably'
let duration = NaN
const realCreate = document.createElement.bind(document)

beforeEach(() => {
  vi.useFakeTimers()
  canPlay = 'probably'
  duration = NaN
  video = null
  vi.spyOn(document, 'createElement').mockImplementation((tag, ...rest) => {
    const el = realCreate(tag, ...rest)
    if (tag !== 'video') return el
    video = el
    el.canPlayType = () => canPlay
    el.load = vi.fn()
    Object.defineProperty(el, 'duration', { configurable: true, get: () => duration })
    let at = 0
    Object.defineProperty(el, 'currentTime', { configurable: true, get: () => at, set: (v) => { at = v; el.sought = v } })
    return el
  })
  URL.createObjectURL = vi.fn(() => 'blob:length')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

const fire = (type) => video.dispatchEvent(new Event(type))

describe('lengthOf', () => {
  it('a browser that cannot play this kind of file: nothing is waited for, and nothing is loaded', () => {
    canPlay = ''
    expect(lengthOf(blob)).toBeNull()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('a file that carries its length: that length, and the file is let go of', async () => {
    const reading = lengthOf(blob)
    expect(video.getAttribute('src')).toBe('blob:length')
    expect(video.muted).toBe(true)
    duration = 7.31
    fire('loadedmetadata')
    await expect(reading).resolves.toBe(7.31)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:length')
    expect(video.hasAttribute('src')).toBe(false)
  })

  it('a file with no length written (what the recorder makes): it goes to the end once, and the browser then says', async () => {
    const reading = lengthOf(blob)
    duration = Infinity
    fire('durationchange')
    fire('loadedmetadata')
    expect(video.sought).toBeGreaterThan(1e9)
    duration = 4.79
    fire('durationchange')
    await expect(reading).resolves.toBe(4.79)
  })

  it('the browser does not say in time: 0, and the file is let go of', async () => {
    const reading = lengthOf(blob, 1500)
    duration = Infinity
    fire('loadedmetadata')
    vi.advanceTimersByTime(1499)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    await expect(reading).resolves.toBe(0)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:length')
    // what arrives afterwards changes nothing
    duration = 9
    fire('durationchange')
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('the file cannot be read: 0', async () => {
    const reading = lengthOf(blob)
    fire('error')
    await expect(reading).resolves.toBe(0)
  })
})
