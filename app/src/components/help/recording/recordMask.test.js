// What the page hides while the tab is recorded (recording/recordMask.js): the style sheet it puts on, the app's
// privacy mode held on for the length of it, and everything taken off again afterwards.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALWAYS_MASKED, AMOUNTS_MARK, CHART_PLOT, NUMBER_BLANK_PATHS, PRIVATE_MARK, PRIVATE_PANEL_CODES } from '../shot/shotMask'
import { BOOK_ATTR, RECORDING_ATTR, maskCss, startMask } from './recordMask'

const root = document.documentElement
const sheet = () => document.getElementById('uct-recording-mask')
/** The observer that keeps privacy mode on answers a turn later. */
const turn = () => new Promise((resolve) => { setTimeout(resolve, 0) })
const releases = []
const mask = (opts) => { const off = startMask(opts); releases.push(off); return off }

afterEach(() => {
  while (releases.length) releases.pop()()
  delete root.dataset.privacy
  vi.useRealTimers()
})

describe('the style sheet', () => {
  const css = maskCss()
  const rules = css.split('}').map((r) => r.trim()).filter(Boolean)

  it('⛔ one list with the picture: every place a picture always blanks is blurred whenever the tab is shared', () => {
    const always = ALWAYS_MASKED.split(',').map((s) => s.trim())
    expect(always.length).toBeGreaterThan(1)                     // CONTROL: the picture's list is not empty
    for (const sel of always) expect(css).toContain(`:root[${RECORDING_ATTR}] ${sel}`)
  })

  it('with "Hide my amounts": the private panels by code, the private mark, and a chart that draws the member\'s trades', () => {
    expect(PRIVATE_PANEL_CODES.length).toBeGreaterThan(5)        // CONTROL
    for (const code of PRIVATE_PANEL_CODES) expect(css).toContain(`:root[${RECORDING_ATTR}="hide"] section[data-code="${code}"]`)
    expect(css).toContain(`:root[${RECORDING_ATTR}="hide"] [${PRIVATE_MARK}]`)
    expect(css).toContain(`:root[${RECORDING_ATTR}="hide"] [${AMOUNTS_MARK}] ${CHART_PLOT}`)
    expect(css).toContain(`:root[${RECORDING_ATTR}="hide"][${BOOK_ATTR}] main`)
  })

  it('the chart behind an open position tool is a rule of its own (an engine without :has() drops only that rule)', () => {
    const has = rules.filter((r) => r.includes(':has('))
    expect(has).toHaveLength(1)
    expect(has[0]).toContain(`:root[${RECORDING_ATTR}="hide"]:has([${PRIVATE_MARK}]) ${CHART_PLOT}`)
    expect(has[0].split('{')[0]).not.toContain(',')
  })

  it('every rule blurs, and nothing in it is hidden without "hide" except the always list', () => {
    expect(rules).toHaveLength(3)
    for (const r of rules) expect(r).toMatch(/filter: blur\(14px\) !important;$/)
    expect(rules[1]).not.toContain(`:root[${RECORDING_ATTR}] `)
  })
})

describe('while the tab is shared', () => {
  it('with "Hide my amounts": the page is marked, the sheet is on, and privacy mode is on; afterwards all of it is gone', () => {
    const off = mask({ hide: true })
    expect(root.getAttribute(RECORDING_ATTR)).toBe('hide')
    expect(root.dataset.privacy).toBe('on')
    expect(sheet()?.textContent).toBe(maskCss())
    off()
    expect(root.hasAttribute(RECORDING_ATTR)).toBe(false)
    expect(root.dataset.privacy).toBeUndefined()
    expect(sheet()).toBeNull()
  })

  it('privacy mode that was on before stays on afterwards', () => {
    root.dataset.privacy = 'on'
    const off = mask({ hide: true })
    off()
    expect(root.dataset.privacy).toBe('on')
  })

  it('⛔ it is KEPT on: the app taking it off mid-recording does not show the amounts, and is honoured afterwards', async () => {
    root.dataset.privacy = 'on'
    const off = mask({ hide: true })
    delete root.dataset.privacy                                   // the member's setting changed (DisplayPrefsHost.jsx)
    await turn()
    expect(root.dataset.privacy).toBe('on')
    off()
    expect(root.dataset.privacy).toBeUndefined()                  // what the app last asked for
  })

  it('the app turning it ON mid-recording is honoured afterwards too', async () => {
    const off = mask({ hide: true })
    root.dataset.privacy = 'on'                                   // the app's own write
    await turn()
    off()
    expect(root.dataset.privacy).toBe('on')
  })

  it('a change made in the very turn the recording ends is not lost', () => {
    root.dataset.privacy = 'on'
    const off = mask({ hide: true })
    delete root.dataset.privacy
    off()                                                         // before the observer has answered
    expect(root.dataset.privacy).toBeUndefined()
  })

  it('without "Hide my amounts": marked as showing, the always list still applies, and privacy mode is left alone', () => {
    const off = mask({ hide: false })
    expect(root.getAttribute(RECORDING_ATTR)).toBe('show')
    expect(root.dataset.privacy).toBeUndefined()
    expect(sheet()).not.toBeNull()
    off()
    expect(root.hasAttribute(RECORDING_ATTR)).toBe(false)
  })

  it('taking it off twice does nothing the second time', () => {
    const off = mask({ hide: true })
    off()
    root.dataset.privacy = 'on'
    off()
    expect(root.dataset.privacy).toBe('on')
  })
})

describe('a page whose every number is the member\'s own', () => {
  const page = (pathname) => ({ location: { pathname }, setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (id) => clearInterval(id) })

  it('is blurred whole with "Hide my amounts", and the member changing page mid-recording is followed', () => {
    vi.useFakeTimers()
    expect(NUMBER_BLANK_PATHS).toContain('/portfolio-heat')       // CONTROL
    const win = page('/portfolio-heat')
    const off = mask({ hide: true, win })
    expect(root.hasAttribute(BOOK_ATTR)).toBe(true)
    win.location.pathname = '/charts'
    vi.advanceTimersByTime(300)
    expect(root.hasAttribute(BOOK_ATTR)).toBe(false)
    win.location.pathname = '/portfolio-heat'
    vi.advanceTimersByTime(300)
    expect(root.hasAttribute(BOOK_ATTR)).toBe(true)
    off()
    expect(root.hasAttribute(BOOK_ATTR)).toBe(false)
    win.location.pathname = '/portfolio-heat'
    vi.advanceTimersByTime(1000)
    expect(root.hasAttribute(BOOK_ATTR)).toBe(false)              // the timer went with it
  })

  it('⛔ the member goes to it mid-recording: it is covered as the browser says where it is going, before the page is drawn', () => {
    vi.useFakeTimers()
    const heard = new Set()
    const win = {
      ...page('/charts'),
      location: { pathname: '/charts', href: 'https://app.test/charts' },
      navigation: {
        addEventListener: (type, fn) => { if (type === 'navigate') heard.add(fn) },
        removeEventListener: (type, fn) => { if (type === 'navigate') heard.delete(fn) },
      },
    }
    const go = (url) => { for (const fn of [...heard]) fn({ destination: { url } }) }
    const off = mask({ hide: true, win })
    expect(heard.size).toBe(1)
    expect(root.hasAttribute(BOOK_ATTR)).toBe(false)
    go('https://app.test/portfolio-heat?tab=risk')
    expect(root.hasAttribute(BOOK_ATTR)).toBe(true)               // at once: no timer has run
    win.location.pathname = '/portfolio-heat'
    vi.advanceTimersByTime(300)
    expect(root.hasAttribute(BOOK_ATTR)).toBe(true)
    // away again: the page it covers is still drawn as the browser says so, and the cover goes once it has left
    go('/charts')
    expect(root.hasAttribute(BOOK_ATTR)).toBe(true)
    win.location.pathname = '/charts'
    vi.advanceTimersByTime(300)
    expect(root.hasAttribute(BOOK_ATTR)).toBe(false)
    // a move that did not happen (the address never changed) is uncovered by the same timer
    go('/portfolio-heat')
    expect(root.hasAttribute(BOOK_ATTR)).toBe(true)
    vi.advanceTimersByTime(300)
    expect(root.hasAttribute(BOOK_ATTR)).toBe(false)
    // an address that cannot be read is passed over, and never throws
    expect(() => go('http://[')).not.toThrow()
    off()
    expect(heard.size).toBe(0)                                     // it stopped listening
  })

  it('amounts showing: where the member goes is not listened to at all', () => {
    const heard = new Set()
    const win = { ...page('/charts'), navigation: { addEventListener: (_t, fn) => heard.add(fn), removeEventListener: (_t, fn) => heard.delete(fn) } }
    mask({ hide: false, win })
    expect(heard.size).toBe(0)
  })

  it('is not marked when the member chose to show their amounts, or on any other page', () => {
    mask({ hide: false, win: page('/portfolio-heat') })
    expect(root.hasAttribute(BOOK_ATTR)).toBe(false)
    releases.pop()()
    mask({ hide: true, win: page('/charts') })
    expect(root.hasAttribute(BOOK_ATTR)).toBe(false)
  })
})
