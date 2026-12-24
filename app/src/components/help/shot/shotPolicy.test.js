// Who gets a picture with a report, and how (Release 3 spec B2, C1, C7; rulings R3-2, R3-3): shot/shotPolicy.js.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PRIVATE_PREFIXES, PROVEN_MS, RUN_MAX_AGE_MS, SHOT_MEMORY_KEY, isPrivatePath, noteShot, readShotMemory, shotInputs,
  shotMode,
} from './shotPolicy'

const NOW = 1_766_500_000_000
const DAY = 24 * 60 * 60 * 1000
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const CHROME = { userAgent: CHROME_UA, hardwareConcurrency: 8, deviceMemory: 8 }
const MAC_SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const SAFARI = { userAgent: MAC_SAFARI_UA, platform: 'MacIntel', maxTouchPoints: 0 }
const FIREFOX = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0' }
// Every browser on an iPhone or an iPad is WebKit: none of them says "Chrome/" (Chrome there says "CriOS").
const IPHONE_SAFARI = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', platform: 'iPhone', maxTouchPoints: 5 }
const IPHONE_CHROME = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1', platform: 'iPhone', maxTouchPoints: 5 }
const IPHONE_FIREFOX = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15', platform: 'iPhone', maxTouchPoints: 5 }
const IPAD_SAFARI = { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', platform: 'iPad', maxTouchPoints: 5 }
// an iPad asking for the desktop site says it is a Mac in Safari: the user agent of a Mac, five touch points
const IPAD_AS_MAC = { userAgent: MAC_SAFARI_UA, platform: 'MacIntel', maxTouchPoints: 5 }
// Chrome on that iPad keeps "CriOS" in the desktop-site user agent
const IPAD_CHROME_AS_MAC = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Version/17.5 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 }
// the iPhone app shows the site in a WebKit view: no browser name at all
const IPHONE_APP = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', platform: 'iPhone', maxTouchPoints: 5 }
const ANDROID_FIREFOX = { userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0', maxTouchPoints: 5 }
const ANDROID_CHROME = { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 5 }
// the Android app shows the site in a Chromium view ("; wv")
const ANDROID_APP = { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel Tablet; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Safari/537.36', hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 5 }
const DESKTOP_APP = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uct-desktop/1.0.0 Chrome/128.0.6613.186 Electron/32.2.0 Safari/537.36', hardwareConcurrency: 8, deviceMemory: 8 }
const MAC_CHROME = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', platform: 'MacIntel', maxTouchPoints: 0 }
const EDGE_BY_BRANDS = { userAgent: 'Mozilla/5.0', userAgentData: { brands: [{ brand: 'Not A(Brand' }, { brand: 'Chromium' }, { brand: 'Microsoft Edge' }] } }

const desktop = { kind: 'problem', crash: false, pathname: '/charts', width: 1440, coarse: false, nav: CHROME, mem: null, now: NOW, server: 'auto' }
const mode = (over = {}) => shotMode({ ...desktop, ...over })
const run = (ms, ok, ago = 60_000) => ({ ms, ok, at: NOW - ago })
const mem = (...runs) => ({ v: 1, runs })
const FAST_TWICE = mem(run(900, true), run(1100, true))
const STOPPED_TWICE = mem(run(2000, false), run(4000, false))

beforeEach(() => { localStorage.clear() })
afterEach(() => { vi.restoreAllMocks(); localStorage.clear() })

describe('private pages, by whole segment', () => {
  it.each(['/journal', '/journal/accounts', '/journal-2-0/trade/9', '/account/delete', '/portfolio-heat', '/settings', '/community/room/1', '/admin'])(
    '%s is private', (path) => { expect(isPrivatePath(path)).toBe(true) })
  it.each(['/journalism', '/settingsx', '/accounting', '/charts', '/', '', '/desk/journal'])(
    '%s is not', (path) => { expect(isPrivatePath(path)).toBe(false) })
  it('the list is the seven the spec names', () => {
    expect(PRIVATE_PREFIXES).toEqual(['/journal', '/journal-2-0', '/portfolio-heat', '/settings', '/community', '/admin', '/account'])
  })
})

describe('shotMode, row by row (first match wins)', () => {
  it('a problem on a desktop Chromium: automatic', () => {
    expect(mode()).toBe('auto')
  })
  it('a crash report gets no row, whatever the device', () => {
    expect(mode({ crash: true })).toBe('none')
    expect(mode({ crash: true, mem: FAST_TWICE })).toBe('none')
  })
  it('pictures switched off on the server: no row for any kind', () => {
    expect(mode({ server: 'off' })).toBe('none')
    expect(mode({ server: 'off', kind: 'idea' })).toBe('none')
    expect(mode({ server: 'off', kind: 'question' })).toBe('none')
  })
  it.each(['idea', 'question'])('%s: the button, never automatic, even on a device that has proved itself (R3-2)', (kind) => {
    expect(mode({ kind })).toBe('button')
    expect(mode({ kind, mem: FAST_TWICE })).toBe('button')
  })
  it('a private page: the button, also for a device that has proved itself', () => {
    expect(mode({ pathname: '/journal/accounts' })).toBe('button')
    expect(mode({ pathname: '/portfolio-heat', mem: FAST_TWICE })).toBe('button')
  })
  it.each(['button', '', 'pending', 'AUTO', 'something-new'])(
    'the server says %j: the button, never automatic (R3-3)', (server) => {
      expect(mode({ server })).toBe('button')
      expect(mode({ server, mem: FAST_TWICE })).toBe('button')
    })
  it('640 wide or narrower: the button; 641 with a strong device: automatic', () => {
    expect(mode({ width: 640 })).toBe('button')
    expect(mode({ width: 390, coarse: true })).toBe('button')
    expect(mode({ width: 641 })).toBe('auto')
  })
  it.each([['Safari', SAFARI], ['Firefox', FIREFOX], ['Chrome on an iPhone', IPHONE_CHROME], ['an iPad saying it is a Mac', IPAD_AS_MAC], ['no navigator', null]])(
    '%s: the button', (_name, nav) => { expect(mode({ nav })).toBe('button') })
  it('a Chromium known only by its brands (Edge): automatic', () => {
    expect(mode({ nav: EDGE_BY_BRANDS })).toBe('auto')
  })
  it('data saver on: the button', () => {
    expect(mode({ nav: { ...CHROME, connection: { saveData: true } } })).toBe('button')
    expect(mode({ nav: { ...CHROME, connection: { saveData: false } } })).toBe('auto')
  })
  it('a tablet, or any touch screen: needs more than 4 cores and more than 4 GB', () => {
    const tablet = { width: 1024, coarse: true }
    expect(mode({ ...tablet, nav: { ...CHROME, hardwareConcurrency: 4 } })).toBe('button')
    expect(mode({ ...tablet, nav: { ...CHROME, deviceMemory: 4 } })).toBe('button')
    expect(mode({ ...tablet, nav: { ...CHROME, hardwareConcurrency: 6, deviceMemory: 8 } })).toBe('auto')
    // a touch laptop wider than 1024 is held to the same
    expect(mode({ width: 1440, coarse: true, nav: { ...CHROME, hardwareConcurrency: 2 } })).toBe('button')
    // 1024 wide with a mouse is held to it too (the width alone makes it "small")
    expect(mode({ width: 1024, coarse: false, nav: { ...CHROME, deviceMemory: 2 } })).toBe('button')
  })
  it('a value the browser does not report counts as fine', () => {
    expect(mode({ width: 820, coarse: true, nav: { userAgent: CHROME_UA } })).toBe('auto')
  })
  it('a desktop with a mouse is not held to the cores and memory rule', () => {
    expect(mode({ nav: { ...CHROME, hardwareConcurrency: 2, deviceMemory: 2 } })).toBe('auto')
  })
})

describe('⛔ the engine decides, never the name of a device or an app', () => {
  // a wide window, a mouse, a strong device, the server saying "auto": nothing but the engine is left to say no
  const strong = (nav) => nav && { ...nav, hardwareConcurrency: 8, deviceMemory: 8 }
  const NOT_CHROMIUM = [
    ['Safari on an iPhone', IPHONE_SAFARI],
    ['Chrome on an iPhone (it says CriOS)', IPHONE_CHROME],
    ['Firefox on an iPhone (it says FxiOS)', IPHONE_FIREFOX],
    ['Safari on an iPad', IPAD_SAFARI],
    ['an iPad asking for the desktop site (a Mac\'s user agent, five touch points, Safari)', IPAD_AS_MAC],
    ['Chrome on an iPad asking for the desktop site', IPAD_CHROME_AS_MAC],
    ['the iPhone app (a WebKit view)', IPHONE_APP],
    ['Safari on a Mac', SAFARI],
    ['Firefox on a desktop', FIREFOX],
    ['Firefox on Android', ANDROID_FIREFOX],
  ]
  it.each(NOT_CHROMIUM)('%s: the button, by its engine alone', (_name, nav) => {
    expect(mode({ nav: strong(nav) })).toBe('button')
    // the same on a tablet-wide touch screen
    expect(mode({ nav: strong(nav), width: 1180, coarse: true })).toBe('button')
    // and none of them reports Chromium brands: one that did would be a Chromium
    expect(nav.userAgentData).toBeUndefined()
    expect(nav.userAgent).not.toMatch(/Chrome\//)
  })

  const CHROMIUM = [
    ['Chrome on Android (a tablet)', ANDROID_CHROME, { width: 1180, coarse: true }],
    ['the Android app (a Chromium view)', ANDROID_APP, { width: 1180, coarse: true }],
    ['the desktop app (Electron)', DESKTOP_APP, {}],
    ['Chrome on a desktop', CHROME, {}],
    ['Chrome on a Mac', MAC_CHROME, {}],
    ['Edge, known only by its brands', EDGE_BY_BRANDS, {}],
  ]
  it.each(CHROMIUM)('%s: automatic, when the other conditions allow', (_name, nav, win) => {
    expect(mode({ nav, ...win })).toBe('auto')
  })
  it.each(CHROMIUM)('%s: the other conditions still say the button', (_name, nav, win) => {
    expect(mode({ nav, ...win, width: 390, coarse: true })).toBe('button')                    // a phone-wide window
    expect(mode({ nav, ...win, pathname: '/journal/accounts' })).toBe('button')               // a private page
    expect(mode({ nav, ...win, server: 'button' })).toBe('button')                            // the server's answer
    expect(mode({ nav: { ...nav, connection: { saveData: true } }, ...win })).toBe('button')  // data saver
    expect(mode({ nav, ...win, mem: STOPPED_TWICE })).toBe('button')                          // stopped twice here
    expect(mode({ nav: { ...nav, hardwareConcurrency: 4 }, width: 1024, coarse: true })).toBe('button')   // a weak tablet
  })

  it('what a device calls itself changes nothing: the same engine, the same answer', () => {
    // a Chromium is automatic whatever platform and touch points it reports
    for (const extra of [{ platform: 'MacIntel', maxTouchPoints: 5 }, { platform: 'iPhone', maxTouchPoints: 5 }, { platform: 'Linux armv8l', maxTouchPoints: 10 }, { platform: 'Win32', maxTouchPoints: 0 }]) {
      expect(mode({ nav: { ...CHROME, ...extra } })).toBe('auto')
    }
    // and a WebKit is the button whatever it reports
    for (const extra of [{ platform: 'MacIntel', maxTouchPoints: 0 }, { platform: 'Win32', maxTouchPoints: 0 }, { platform: '', maxTouchPoints: undefined }]) {
      expect(mode({ nav: { ...strong(IPHONE_SAFARI), ...extra } })).toBe('button')
    }
  })

  it('the rule names no platform: the code of shotPolicy.js tests no device or app name', () => {
    const file = path.join(process.cwd(), 'src', 'components', 'help', 'shot', 'shotPolicy.js')
    const code = fs.readFileSync(file, 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
    expect(code.length).toBeGreaterThan(60)
    const named = code.filter((line) => /iPhone|iPad|iPod|Android|Electron|UCTApp|Macintosh|MacIntel|maxTouchPoints|\.platform\b|isDesktopApp|isMobileApp|isNativeApp|nativePlatform|uctDesktop/.test(line))
    expect(named).toEqual([])
    // the one thing asked of the navigator about what it is: is the engine a Chromium
    expect(code.filter((line) => /userAgent\b/.test(line)).map((line) => line.trim())).toEqual([
      "return /Chrome\\//.test(String(nav?.userAgent || ''))",
    ])
  })
})

describe('the device memory (C7)', () => {
  it('two fast runs in a row prove a device: automatic on a phone, in Safari, on a weak tablet', () => {
    expect(mode({ width: 390, coarse: true, mem: FAST_TWICE })).toBe('auto')
    expect(mode({ nav: SAFARI, mem: FAST_TWICE })).toBe('auto')
    expect(mode({ width: 820, coarse: true, nav: { ...CHROME, hardwareConcurrency: 2 }, mem: FAST_TWICE })).toBe('auto')
  })
  it('a run of exactly 2 s is not under 2 s', () => {
    expect(PROVEN_MS).toBe(2000)
    expect(mode({ width: 390, mem: mem(run(900, true), run(2000, true)) })).toBe('button')
    expect(mode({ width: 390, mem: mem(run(900, true), run(1999, true)) })).toBe('auto')
  })
  it('one fast run proves nothing', () => {
    expect(mode({ width: 390, mem: mem(run(900, true)) })).toBe('button')
  })
  it('a proven phone drops back after ONE stop', () => {
    expect(mode({ width: 390, coarse: true, mem: mem(run(900, true), run(2000, false)) })).toBe('button')
  })
  it('a desktop drops back only after TWO stops in a row', () => {
    expect(mode({ mem: mem(run(900, true), run(2000, false)) })).toBe('auto')
    expect(mode({ mem: mem(run(2000, false), run(900, true)) })).toBe('auto')
    expect(mode({ mem: STOPPED_TWICE })).toBe('button')
  })
  it('only the last two runs count', () => {
    expect(mode({ mem: mem(run(2000, false), run(2000, false), run(700, true)) })).toBe('auto')
    expect(mode({ width: 390, mem: mem(run(700, true), run(700, true), run(2000, false)) })).toBe('button')
  })
  it('runs older than 30 days say nothing any more', () => {
    const old = 31 * DAY
    expect(RUN_MAX_AGE_MS).toBe(30 * DAY)
    // two old stops no longer hold a desktop back
    expect(mode({ mem: mem(run(2000, false, old), run(2000, false, old)) })).toBe('auto')
    // two old fast runs no longer vouch for a phone
    expect(mode({ width: 390, mem: mem(run(700, true, old), run(700, true, old)) })).toBe('button')
    // one old and one new is one run: neither rule applies
    expect(mode({ mem: mem(run(2000, false, old), run(2000, false)) })).toBe('auto')
  })

  it('noteShot keeps two runs, newest last, and nothing but how long and whether', () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    noteShot({ ms: 812.6, ok: true })
    noteShot({ ms: 2000, ok: false })
    noteShot({ ms: 640, ok: true })
    const stored = JSON.parse(localStorage.getItem(SHOT_MEMORY_KEY))
    expect(stored).toEqual({ v: 1, runs: [{ ms: 2000, ok: false, at: NOW }, { ms: 640, ok: true, at: NOW }] })
    expect(readShotMemory()).toEqual(stored)
    expect(SHOT_MEMORY_KEY).toBe('uct.reportShot.v1')
  })
  it('through the store: two fast runs make a phone automatic, and one stop takes it back', () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const phone = () => mode({ width: 390, coarse: true, mem: readShotMemory() })
    expect(phone()).toBe('button')
    noteShot({ ms: 900, ok: true })
    expect(phone()).toBe('button')
    noteShot({ ms: 1200, ok: true })
    expect(phone()).toBe('auto')
    noteShot({ ms: 2000, ok: false })
    expect(phone()).toBe('button')
  })
  it('what is not a memory reads as none', () => {
    for (const raw of ['not json', '{"v":2,"runs":[{"ms":1,"ok":true,"at":5}]}', 'null', '[]', '{"v":1,"runs":"x"}']) {
      localStorage.setItem(SHOT_MEMORY_KEY, raw)
      expect(readShotMemory().runs).toEqual([])
    }
    localStorage.setItem(SHOT_MEMORY_KEY, JSON.stringify({ v: 1, runs: [{ ms: 'x', ok: true, at: 5 }, null, { ms: 5, ok: 1, at: 9, page: '/charts' }] }))
    // a run without a time is dropped; ok is true only when it IS true; nothing else is carried
    expect(readShotMemory().runs).toEqual([{ ms: 5, ok: false, at: 9 }])
  })
  it('⛔ a storage that throws changes nothing: no throw, no memory, the mode as without one', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
    expect(readShotMemory()).toEqual({ v: 1, runs: [] })
    expect(() => noteShot({ ms: 900, ok: true })).not.toThrow()
    expect(mode({ mem: readShotMemory() })).toBe('auto')
    expect(mode({ width: 390, mem: readShotMemory() })).toBe('button')
  })
})

describe('shotInputs: what shotMode reads from the window', () => {
  it('the path, the width, the pointer, the navigator and the memory', () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    noteShot({ ms: 700, ok: true })
    const win = {
      location: { pathname: '/breadth' }, innerWidth: 1280, navigator: CHROME,
      matchMedia: (q) => ({ matches: /coarse/.test(q) }),
    }
    expect(shotInputs(win)).toEqual({
      pathname: '/breadth', width: 1280, coarse: true, nav: CHROME, mem: { v: 1, runs: [{ ms: 700, ok: true, at: NOW }] }, now: NOW,
    })
  })
  it('never throws: no window, or a matchMedia that throws', () => {
    expect(shotInputs(null)).toMatchObject({ pathname: '', width: 0, coarse: false, nav: null })
    expect(shotInputs({ matchMedia: () => { throw new Error('no') } }).coarse).toBe(false)
  })
})
