// lib/appViewport.js: the iPad app maps every window wider than the touch tier onto it (app defect D1).
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BP } from '../styles/breakpoints'
import { installAppViewport, viewportContentFor, windowWidthPt, TOUCH_MAX_WIDTH } from './appViewport'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const INDEX_HTML = readFileSync(path.join(HERE, '..', '..', 'index.html'), 'utf8')
const BASE = INDEX_HTML.match(/<meta name="viewport" content="([^"]+)"/)[1]

let vv
const setWindow = (layoutWidth, scale) => { vv.width = layoutWidth; vv.scale = scale }

beforeEach(() => {
  document.head.innerHTML = `<meta name="viewport" content="${BASE}">`
  vv = { width: 1032, scale: 1 }
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv })
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value: 2 })
  delete window.__uctAppViewport
})
afterEach(() => {
  delete window.uctNative
  delete window.__uctAppViewport
  delete window.visualViewport
  document.head.innerHTML = ''
})
const meta = () => document.querySelector('meta[name="viewport"]').getAttribute('content')
const inApp = () => { window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [] } }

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
