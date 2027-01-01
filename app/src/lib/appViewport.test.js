// lib/appViewport.js: the iPad app maps every window wider than the touch tier onto it (app defect D1).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BP } from '../styles/breakpoints'
import { installAppViewport, viewportContentFor, windowWidthPt, kickScaleFor, TOUCH_MAX_WIDTH, KICK_MAX_MS } from './appViewport'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const INDEX_HTML = readFileSync(path.join(HERE, '..', '..', 'index.html'), 'utf8')
const BASE = INDEX_HTML.match(/<meta name="viewport" content="([^"]+)"/)[1]

let vv
let frames        // the frame callbacks asked for and not yet run
const saved = {}
const setWindow = (layoutWidth, scale) => { vv.width = layoutWidth; vv.scale = scale }
/** One painted frame: every callback asked for before it runs, in order. */
const frame = () => { frames.splice(0).forEach((cb) => cb(0)) }

beforeEach(() => {
  document.head.innerHTML = `<meta name="viewport" content="${BASE}">`
  vv = { width: 1032, scale: 1 }
  frames = []
  saved.raf = Object.getOwnPropertyDescriptor(window, 'requestAnimationFrame')
  saved.css = Object.getOwnPropertyDescriptor(window, 'CSS')
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv })
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value: 2 })
  Object.defineProperty(window, 'requestAnimationFrame', { configurable: true, writable: true, value: (cb) => frames.push(cb) })
  // jsdom is no iPhone: no engine here has WebKit's 1% rule until a test says so (iosWebKit below)
  Object.defineProperty(window, 'CSS', { configurable: true, writable: true, value: { supports: () => false } })
  delete window.__uctAppViewport
})
afterEach(() => {
  vi.useRealTimers()
  delete window.uctNative
  delete window.__uctAppViewport
  delete window.visualViewport
  for (const [k, d] of [['requestAnimationFrame', saved.raf], ['CSS', saved.css]]) {
    if (d) Object.defineProperty(window, k, d); else delete window[k]
  }
  document.head.innerHTML = ''
})
const meta = () => document.querySelector('meta[name="viewport"]').getAttribute('content')
const inApp = () => { window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [] } }
/** WebKit on iPhone / iPad: the one engine that knows this property, and the one with the 1% rule. */
const iosWebKit = () => { window.CSS = { supports: (p, v) => p === '-webkit-touch-callout' && v === 'none' } }

// The iPads sold today, in points: [short side, long side]. Upright the window is the short side wide.
const IPADS = [[744, 1133], [820, 1180], [834, 1194], [834, 1210], [1024, 1366], [1032, 1376]]
const PHONES = [320, 375, 390, 402, 430, 440]
/** What the app has always written for a window wider than the touch tier. */
const SCALED = viewportContentFor(BASE, 1376)
/** WebKit's own rule, as it stands in WKWebViewIOS.mm and MathExtras.h: the UI process shows a scale the page asks for
 *  only when it is not "essentially equal" (1%) to the zoom already on screen. */
const webKitShows = (zoom, asked) => {
  if (zoom === asked) return false
  const d = Math.abs(zoom - asked)
  return !(d / Math.abs(zoom) <= 0.01 && d / Math.abs(asked) <= 0.01)
}

describe('the tier boundary has ONE authority', () => {
  it('the cap IS styles/breakpoints.js BP.tablet, not a second literal', () => {
    expect(TOUCH_MAX_WIDTH).toBe(BP.tablet)
  })
  it("index.html's own viewport is the base the app returns to (device-width)", () => {
    expect(BASE).toMatch(/width=device-width/)
  })
})

describe('viewportContentFor', () => {
  it('leaves a window at or under the touch tier alone (iPhone, 11" portrait, Split View)', () => {
    expect(viewportContentFor(BASE, 390)).toBe(BASE)
    expect(viewportContentFor(BASE, BP.tablet)).toBe(BASE)
  })
  it('caps a wider window at the touch tier and keeps every other directive', () => {
    const c = viewportContentFor(BASE, 1032)
    expect(c.startsWith(`width=${BP.tablet},`)).toBe(true)
    expect(c).not.toMatch(/device-width|initial-scale/)
    expect(c).toMatch(/viewport-fit=cover/)
    expect(c).toMatch(/interactive-widget=resizes-content/)
  })
})

describe('windowWidthPt reads POINTS, the same before and after the switch', () => {
  it('layout 1024 at page scale 1.34375 is the 1376 pt 13" landscape window', () => {
    expect(windowWidthPt({ visualViewport: { width: 1024, scale: 1.34375 }, innerWidth: 1024 })).toBe(1376)
  })
  it('falls back to innerWidth without a visualViewport', () => {
    expect(windowWidthPt({ innerWidth: 820 })).toBe(820)
  })
})

describe('installAppViewport', () => {
  it('does NOTHING in a browser (web and the desktop app look exactly as before)', () => {
    expect(installAppViewport(window)).toBe(false)
    expect(meta()).toBe(BASE)
    expect(window.devicePixelRatio).toBe(2)
  })

  it('13" iPad portrait (1032 pt): the layout viewport becomes the touch tier', () => {
    inApp()
    expect(installAppViewport(window)).toBe(true)
    expect(meta()).toMatch(new RegExp(`^width=${BP.tablet},`))
  })

  it('an iPhone-width window is left at device-width', () => {
    inApp()
    setWindow(440, 1)
    installAppViewport(window)
    expect(meta()).toBe(BASE)
  })

  it('rotation and Split View are re-decided on resize, and canvases follow the page scale', () => {
    inApp()
    setWindow(1376, 1)
    installAppViewport(window)
    expect(meta()).toMatch(/^width=1024,/)
    setWindow(1024, 1.34375) // what WebKit reports once the cap applies
    window.dispatchEvent(new Event('resize'))
    expect(meta(), 'stable: the same window decides the same way').toMatch(/^width=1024,/)
    expect(window.devicePixelRatio, 'canvas backing store at screen x page scale').toBeCloseTo(2 * 1.34375)

    setWindow(1024, 683 / 1024) // Split View half: 683 pt seen through the capped viewport
    window.dispatchEvent(new Event('resize'))
    expect(meta(), 'back to device-width under the tier').toBe(BASE)
    setWindow(683, 1)
    expect(window.devicePixelRatio).toBe(2)
  })
})

// 2027-01-01, the real app on the 13" iPad Pro held upright: every screen ended at 1024 pt in a 1032 pt window, with
// the shell's own background (#101012) as a strip 8 pt wide down the right edge. WebKit's UI process had never shown
// the 1.0078 the page asked for: it shows a scale only when it is more than 1% from the zoom on screen.
describe('the 1% rule: which windows WebKit would leave at zoom 1', () => {
  it('every iPad sold today, upright and sideways: only the 13" Pro upright is inside the 1%', () => {
    const inside = []
    for (const [short, long] of IPADS) {
      for (const w of [short, long]) {
        const content = viewportContentFor(BASE, w)
        if (w <= BP.tablet) {
          expect(content, `${w} pt: device-width, nothing asked of WebKit`).toBe(BASE)
          expect(kickScaleFor(w), `${w} pt`).toBe(0)
          continue
        }
        expect(content, `${w} pt: the layout is the touch tier, as always`).toBe(SCALED)
        if (webKitShows(1, w / BP.tablet)) expect(kickScaleFor(w), `${w} pt is shown as asked: one step`).toBe(0)
        else inside.push(w)
      }
    }
    expect(inside).toEqual([1032])
    // the strip in the pictures: the page stays 1024 pt wide at zoom 1
    expect(1032 - BP.tablet * 1).toBe(8)
    expect(webKitShows(1, 1032 / 1024), 'asked once, 1.0078 is never shown').toBe(false)
  })

  it('the two steps are each more than 1% from what is on screen, for every window the rule would drop', () => {
    const k = kickScaleFor(1032)
    expect(k).toBe(1.028)
    expect(webKitShows(1, k), 'zoom 1 to the first step').toBe(true)
    expect(webKitShows(k, 1032 / 1024), 'the first step to the wanted scale').toBe(true)
    for (let w = BP.tablet + 1; w <= 1700; w += 1) {
      const wanted = w / BP.tablet
      const kick = kickScaleFor(w)
      if (!kick) {
        expect(webKitShows(1, wanted), `${w} pt in one step`).toBe(true)
        continue
      }
      // twice the 1% on both steps, and the layout stays the touch tier (WebKit keeps `width` when width x scale
      // covers the window)
      expect(kick, `${w} pt: zoom 1 to the first step`).toBeGreaterThan(1.02)
      expect(kick / wanted, `${w} pt: the first step to the wanted scale`).toBeGreaterThan(1.0195)
      expect(BP.tablet * kick, `${w} pt: the first step keeps the layout width`).toBeGreaterThanOrEqual(w)
    }
  })

  it('no step at or under the touch tier, and none far past it', () => {
    for (const w of [...PHONES, 744, 820, 834, BP.tablet, 1037, 1133, 1366, 1376, 1920]) expect(kickScaleFor(w), `${w} pt`).toBe(0)
    for (const w of [1025, 1032, 1034, 1036]) expect(kickScaleFor(w), `${w} pt`).toBeGreaterThan(0)
  })
})

describe('installAppViewport at load, in a window inside the 1% (WebKit on the iPad)', () => {
  const FIRST = SCALED.replace('width=1024', 'width=1024, initial-scale=1.028')

  it('two steps, one painted frame apart, and the second is the viewport the app has always written', () => {
    inApp()
    iosWebKit()
    expect(installAppViewport(window)).toBe(true)
    expect(meta(), 'first step').toBe(FIRST)
    expect(FIRST.startsWith('width=1024,'), 'the same layout width in both steps').toBe(true)

    window.dispatchEvent(new Event('resize')) // the first step itself resizes the page
    expect(meta(), 'a resize between the steps does not end the first one early').toBe(FIRST)
    setWindow(1004, 1.028)
    expect(window.devicePixelRatio, 'canvases follow the page scale in between too').toBeCloseTo(2 * 1.028)

    frame()
    expect(meta(), 'the frame that paints the first step').toBe(FIRST)
    frame()
    expect(meta(), 'second step').toBe(SCALED)
    expect(SCALED).not.toMatch(/initial-scale/)

    setWindow(1024, 1032 / 1024)
    window.dispatchEvent(new Event('resize'))
    expect(meta(), 'and it stays').toBe(SCALED)
    expect(frames.length, 'one pair of frames, at load only').toBe(0)
    expect(window.devicePixelRatio).toBeCloseTo(2 * 1032 / 1024)
  })

  it('a page that is not being painted gets no frames: the second step comes by the clock', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) // the frames stay this file's own
    inApp()
    iosWebKit()
    installAppViewport(window)
    expect(meta()).toBe(FIRST)
    vi.advanceTimersByTime(KICK_MAX_MS - 1)
    expect(meta()).toBe(FIRST)
    vi.advanceTimersByTime(1)
    expect(meta()).toBe(SCALED)
    frame()
    frame()
    expect(meta(), 'late frames change nothing').toBe(SCALED)
  })

  it('turned or split between the steps: the second step is decided on the window as it is then', () => {
    inApp()
    iosWebKit()
    installAppViewport(window)
    setWindow(820, 1)
    frame()
    frame()
    expect(meta()).toBe(BASE)
    expect(window.devicePixelRatio).toBe(2)
  })
})

describe('everything else is written exactly as before', () => {
  it('a browser on the same iPad: nothing, and no frame is asked for', () => {
    iosWebKit()
    expect(installAppViewport(window)).toBe(false)
    expect(meta()).toBe(BASE)
    expect(frames.length).toBe(0)
    expect(window.devicePixelRatio).toBe(2)
  })

  it('the app on a phone and on an iPad at or under the touch tier: device-width, in one step', () => {
    for (const w of [...PHONES, 744, 820, 834, BP.tablet]) {
      document.head.innerHTML = `<meta name="viewport" content="${BASE}">`
      delete window.__uctAppViewport
      inApp()
      iosWebKit()
      setWindow(w, 1)
      expect(installAppViewport(window)).toBe(true)
      expect(meta(), `${w} pt`).toBe(BASE)
      expect(frames.length, `${w} pt`).toBe(0)
    }
  })

  it('the app on an iPad past the 1% (every iPad sideways): the touch tier, in one step', () => {
    for (const w of [1037, 1133, 1180, 1194, 1210, 1366, 1376]) {
      document.head.innerHTML = `<meta name="viewport" content="${BASE}">`
      delete window.__uctAppViewport
      inApp()
      iosWebKit()
      setWindow(w, 1)
      installAppViewport(window)
      expect(meta(), `${w} pt`).toBe(SCALED)
      expect(frames.length, `${w} pt`).toBe(0)
    }
  })

  it('an engine without the rule (the Android app, the emulation the checks run in) at 1032: the one step it always got', () => {
    inApp()
    installAppViewport(window)
    expect(meta()).toBe(SCALED)
    expect(frames.length).toBe(0)
  })
})
