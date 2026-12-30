// A turn is not a keyboard, in the order the REAL app sends things (iPad app, 2026-12-29).
//
// 2026-12-27 kept one baseline per device orientation, checked in WebKit emulation where the new size and the new
// orientation value arrive together. In the app (a plain WKWebView) the page is resized at the START of a turn and the
// orientation value changes at the END, so the resize was read against the old orientation's baseline: portrait 1365
// against landscape 768, a 597px "keyboard". The top bar and the tab bar were gone for as long as the iPad stayed
// sideways, and from the second turn on landscape stayed wrong until a reload. hooks/useKeyboardVisible.js has the
// whole story. Every case here drives the visual viewport the way a device does; none of them needs the orientation
// value to be right, early, or there at all.
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import useKeyboardVisible, { canType, nextKeyboardState, NO_KEYBOARD, KEYBOARD_MIN, FOCUS_CHECK_MS } from './useKeyboardVisible'

let vv
let orient          // what screen.orientation says: 'portrait' | 'landscape' | null (the page has no such value)
let made = []
const saved = {}

/** The visual viewport's three numbers, set together as an engine sets them. Sizes are the WINDOW's, in points; a
 *  page laid out `cssWidth` wide is scaled to fit (the iPad app: always 1024, lib/appViewport.js). */
function shape(widthPt, heightPt, cssWidth = widthPt) {
  const scale = widthPt / cssWidth
  vv.width = cssWidth
  vv.scale = scale
  vv.height = heightPt / scale
}
/** window.innerHeight, given as the window's height in points at the current scale. */
function inner(heightPt) {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: heightPt / vv.scale })
}
const resized = () => act(() => { vv.dispatchEvent(new Event('resize')) })
/** A whole, consistent resize: what a browser shows a page once things have settled. */
function view(widthPt, heightPt, cssWidth = widthPt) {
  shape(widthPt, heightPt, cssWidth)
  inner(heightPt)
  resized()
}
function field(html = '<input type="text" />') {
  const host = document.createElement('div')
  host.innerHTML = html
  document.body.appendChild(host)
  made.push(host)
  const el = host.firstElementChild
  act(() => { el.focus() })
  return el
}

// The 13" iPad in the app: the window in points, the page always 1024 wide.
const PAD = { portrait: [1032, 1376], landscape: [1376, 1032] }
const pad = (o, heightPt = PAD[o][1]) => { shape(PAD[o][0], heightPt, 1024); inner(heightPt) }
const KEYS = 420 // an iPad keyboard, in points

beforeEach(() => {
  saved.vv = Object.getOwnPropertyDescriptor(window, 'visualViewport')
  saved.h = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  saved.o = Object.getOwnPropertyDescriptor(window.screen, 'orientation')
  saved.wo = Object.getOwnPropertyDescriptor(window, 'orientation')
  made = []
  orient = 'portrait'
  vv = new EventTarget()
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
  Object.defineProperty(window.screen, 'orientation', {
    configurable: true, get: () => (orient ? { type: `${orient}-primary` } : undefined),
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  made.forEach((h) => h.remove())
  for (const [k, d, o] of [['visualViewport', saved.vv, window], ['innerHeight', saved.h, window],
    ['orientation', saved.o, window.screen], ['orientation', saved.wo, window]]) {
    if (d) Object.defineProperty(o, k, d); else delete o[k]
  }
})

describe('a turn is not a keyboard: the order the app sends', () => {
  it('the page is resized first and the orientation value changes afterwards: never a keyboard, turn after turn', () => {
    pad('portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    for (let turn = 1; turn <= 3; turn++) {
      // the START of the turn: the new size, the OLD orientation value
      pad('landscape'); resized()
      expect(result.current, `turn ${turn}: sideways read as a keyboard (no top bar, no tab bar)`).toBe(false)
      // the END of the turn: the value catches up, and nothing is resized again
      act(() => { orient = 'landscape'; window.dispatchEvent(new Event('orientationchange')) })
      expect(result.current, `turn ${turn}: still sideways`).toBe(false)
      // a small change while sideways (a bar of the system) is not one either
      pad('landscape', 1032 - 24); resized()
      expect(result.current, `turn ${turn}: a 24 point change while sideways`).toBe(false)
      pad('landscape'); resized()

      pad('portrait'); resized()
      expect(result.current, `turn ${turn}: upright again`).toBe(false)
      act(() => { orient = 'portrait'; window.dispatchEvent(new Event('orientationchange')) })
      expect(result.current).toBe(false)
    }
  })

  it('the orientation value never changes at all', () => {
    pad('portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    pad('landscape'); resized()
    expect(result.current).toBe(false)
    pad('portrait'); resized()
    pad('landscape'); resized()
    expect(result.current).toBe(false)
  })

  it('the page has no orientation value', () => {
    orient = null
    Object.defineProperty(window, 'orientation', { configurable: true, value: undefined })
    pad('portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    pad('landscape'); resized()
    expect(result.current).toBe(false)
  })

  it('the visual viewport resizes BEFORE the window height has changed, the orientation value already new', () => {
    pad('portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    orient = 'landscape'
    shape(...PAD.landscape, 1024); resized()          // innerHeight still says 1365
    expect(result.current, 'the old window height became the sideways baseline').toBe(false)
    inner(1032); resized()
    expect(result.current).toBe(false)
    pad('landscape', 1032 - 24); resized()
    expect(result.current).toBe(false)
  })

  it('the window height changes first and the visual viewport follows', () => {
    pad('portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    orient = 'landscape'
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 })
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(result.current).toBe(false)
    pad('landscape'); resized()
    expect(result.current).toBe(false)
  })
})

describe('a window that changes shape is not a keyboard', () => {
  it('Stage Manager: the window gets shorter at the same width, nothing focused', () => {
    orient = 'landscape'
    pad('landscape')
    const { result } = renderHook(() => useKeyboardVisible())
    pad('landscape', 700); resized()
    expect(result.current, 'a shorter window read as a keyboard').toBe(false)
    pad('landscape', 560); resized()
    expect(result.current).toBe(false)
    pad('landscape'); resized()
    expect(result.current).toBe(false)
  })

  it('Split View: the window gets narrower, then wide again', () => {
    orient = 'landscape'
    pad('landscape')
    const { result } = renderHook(() => useKeyboardVisible())
    view(683, 1032)                                   // half the screen: under 1024 the page is its own width again
    expect(result.current).toBe(false)
    pad('landscape'); resized()
    expect(result.current, 'the narrow window height was kept as the baseline of the wide one').toBe(false)
  })

  it('a turn and a Split View resize while a text field has focus and no soft keyboard comes (a hardware one)', () => {
    pad('portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    field()
    pad('landscape'); resized()                       // the value still says portrait
    expect(result.current, 'the turn read as a keyboard while typing').toBe(false)
    act(() => { orient = 'landscape'; window.dispatchEvent(new Event('orientationchange')) })
    view(683, 1032)
    expect(result.current).toBe(false)
    pad('landscape'); resized()
    expect(result.current).toBe(false)
    // and the detector still works afterwards: the hardware keyboard is put away and the soft one rises
    pad('landscape', 1032 - KEYS); resized()
    expect(result.current, 'a real keyboard after all that').toBe(true)
    pad('landscape'); resized()
    expect(result.current).toBe(false)
  })

  it('a page zoomed in on the field it focused (iOS does this) is not a keyboard', () => {
    view(390, 844)
    const { result } = renderHook(() => useKeyboardVisible())
    field()
    shape(390, 844, 300); inner(844); resized()       // x1.3: 195 fewer CSS px in view, the same window
    expect(result.current).toBe(false)
  })
})

describe('a real soft keyboard still moves the bars out of the way', () => {
  it('a phone browser where the keyboard lies over the page (the window height stays)', () => {
    view(390, 844)
    const { result } = renderHook(() => useKeyboardVisible())
    const el = field()
    shape(390, 844 - 336); resized()
    expect(result.current).toBe(true)
    act(() => { el.blur() })
    shape(390, 844); resized()
    expect(result.current).toBe(false)
  })

  it('a phone where the window shrinks with it (Android, the app)', () => {
    view(412, 915)
    const { result } = renderHook(() => useKeyboardVisible())
    const el = field('<textarea></textarea>')
    view(412, 915 - 300)
    expect(result.current).toBe(true)
    act(() => { el.blur() })
    view(412, 915)
    expect(result.current).toBe(false)
  })

  it('the iPad app, sideways, in a note (an editable region)', () => {
    orient = 'landscape'
    pad('landscape')
    const { result } = renderHook(() => useKeyboardVisible())
    const el = field('<div contenteditable="true" tabindex="0">note</div>')
    expect(canType(document), 'the note did not take focus').toBe(true)
    pad('landscape', 1032 - KEYS); resized()
    expect(result.current).toBe(true)
    act(() => { el.blur() })
    pad('landscape'); resized()
    expect(result.current).toBe(false)
  })

  it('the hook starts while a field already has focus: the page is read at once, and the drop after it is a keyboard', () => {
    shape(390, 844); inner(844)
    field()
    const { result } = renderHook(() => useKeyboardVisible())
    expect(result.current).toBe(false)
    view(390, 844 - 336)
    expect(result.current).toBe(true)
  })

  it('a visual viewport that gives no scale (older engines) reads as scale 1', () => {
    vv.width = 390
    vv.height = 844
    const { result } = renderHook(() => useKeyboardVisible())
    field()
    vv.height = 844 - 336
    resized()
    expect(result.current).toBe(true)
  })

  it('CONTROL: the short bar a hardware keyboard leaves on screen is under the line', () => {
    orient = 'landscape'
    pad('landscape')
    const { result } = renderHook(() => useKeyboardVisible())
    field()
    pad('landscape', 1032 - 69); resized()
    expect(result.current).toBe(false)
    expect(KEYBOARD_MIN).toBe(150)
  })

  it('a turn while typing with the keyboard up: still up after it, and gone when it leaves', () => {
    pad('portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    field()
    pad('portrait', 1376 - KEYS); resized()
    expect(result.current).toBe(true)
    pad('landscape', 1032 - KEYS); resized()          // the START of the turn
    expect(result.current, 'the keyboard is still up').toBe(true)
    act(() => { orient = 'landscape'; window.dispatchEvent(new Event('orientationchange')) })
    expect(result.current).toBe(true)
    // it is put away with the field still focused (Android Back; the iPad key)
    pad('landscape'); resized()
    expect(result.current, 'the view grew by a keyboard: it left').toBe(false)
    pad('landscape', 1032 - KEYS); resized()
    expect(result.current, 'and it is seen when it comes back').toBe(true)
  })

  it('focus in an embedded frame: the page cannot see inside, so the view alone decides (the hub relies on this)', () => {
    view(390, 844)
    const { result } = renderHook(() => useKeyboardVisible())
    const frame = document.createElement('iframe')
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => frame })
    try {
      expect(canType(document)).toBe(true)
      view(390, 844 - 336)
      expect(result.current).toBe(true)
    } finally {
      delete document.activeElement
    }
  })
})

describe('it cannot stay wrong', () => {
  it('nothing can type for two looks in a row: the answer goes back to no keyboard, with no resize at all', () => {
    vi.useFakeTimers()
    view(390, 844)
    const { result } = renderHook(() => useKeyboardVisible())
    const el = field()
    view(390, 844 - 336)
    expect(result.current).toBe(true)
    // the field is taken off the page (a form that closes): no blur is sent, and here no resize follows either
    act(() => { el.remove() })
    expect(canType(document)).toBe(false)
    expect(result.current).toBe(true)
    act(() => { vi.advanceTimersByTime(FOCUS_CHECK_MS) })
    expect(result.current, 'one look is not enough: a press that takes focus must be let finish').toBe(true)
    act(() => { vi.advanceTimersByTime(FOCUS_CHECK_MS) })
    expect(result.current, 'the bars stayed away with nothing left to type in').toBe(false)
    // and the height it was left at is the full height of this window now: typing here again is not a keyboard
    field()
    resized()
    expect(result.current).toBe(false)
  })

  it('a press that takes focus for a moment (the Send of a form) does not bring the bars back under the finger', () => {
    vi.useFakeTimers()
    view(390, 844)
    const { result } = renderHook(() => useKeyboardVisible())
    const el = field()
    view(390, 844 - 336)
    act(() => { el.blur() })
    act(() => { vi.advanceTimersByTime(FOCUS_CHECK_MS) })   // one look lands while focus is away
    expect(result.current).toBe(true)
    act(() => { el.focus() })
    act(() => { vi.advanceTimersByTime(FOCUS_CHECK_MS * 3) })
    expect(result.current).toBe(true)
  })

  it('the looks run only while a keyboard is up, and stop with the hook', () => {
    vi.useFakeTimers()
    const set = vi.spyOn(globalThis, 'setInterval')
    const clear = vi.spyOn(globalThis, 'clearInterval')
    const started = () => set.mock.calls.map(([, ms], i) => (ms === FOCUS_CHECK_MS ? set.mock.results[i].value : null))
      .filter((id) => id != null)
    const running = () => started().filter((id) => !clear.mock.calls.some(([gone]) => gone === id)).length
    view(390, 844)
    const { result, unmount } = renderHook(() => useKeyboardVisible())
    expect(started(), 'nothing runs while no keyboard is up').toHaveLength(0)
    const el = field()
    view(390, 844 - 336)
    expect(running()).toBe(1)
    view(390, 844 - 300)                              // the keyboard changes height: still one
    expect(started()).toHaveLength(1)
    act(() => { el.blur() })
    view(390, 844)
    expect(result.current).toBe(false)
    expect(running()).toBe(0)
    field()
    view(390, 844 - 336)
    expect(running()).toBe(1)
    unmount()
    expect(running()).toBe(0)
  })
})

describe('the parts', () => {
  it('canType: text fields, editable regions and frames; not buttons, checkboxes or the page itself', () => {
    const el = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild }
    const holds = (activeElement) => canType({ activeElement })
    expect(holds(el('<input />'))).toBe(true)
    expect(holds(el('<input type="search" />'))).toBe(true)
    expect(holds(el('<textarea></textarea>'))).toBe(true)
    expect(holds(el('<div contenteditable="true"></div>'))).toBe(true)
    expect(holds(el('<iframe title="embed"></iframe>'))).toBe(true)
    expect(holds(el('<input type="checkbox" />'))).toBe(false)
    expect(holds(el('<button type="button">Send</button>'))).toBe(false)
    expect(holds(document.body)).toBe(false)
    expect(holds(null)).toBe(false)
    // a field inside a component with its own shadow tree: the page is handed the host
    expect(holds({ nodeType: 1, tagName: 'X-HOST', shadowRoot: { activeElement: el('<input />') } })).toBe(true)
    expect(holds({ nodeType: 1, tagName: 'X-HOST', shadowRoot: { activeElement: null } })).toBe(false)
  })

  it('nextKeyboardState: the first reading is never a keyboard, and a point of width is the same window', () => {
    const first = nextKeyboardState(NO_KEYBOARD, { typing: true, w: 390, h: 508 })
    expect(first.up).toBe(false)
    const open = nextKeyboardState({ w: 390, free: 844, low: 844, up: false }, { typing: true, w: 390.9, h: 508 })
    expect(open.up).toBe(true)
    // a different window while typing with no keyboard: its height is the new full height, whatever it is
    const turned = nextKeyboardState({ w: 1032, free: 1376, low: 1376, up: false }, { typing: true, w: 1376, h: 1032 })
    expect(turned).toEqual({ w: 1376, free: 1032, low: 1032, up: false })
    // nothing typing: always no keyboard, and the height read is the full height
    expect(nextKeyboardState(open, { typing: false, w: 390, h: 508 })).toEqual({ w: 390, free: 508, low: 508, up: false })
  })

  it('no visual viewport: never reports a keyboard (as before)', () => {
    delete window.visualViewport
    const { result } = renderHook(() => useKeyboardVisible())
    field()
    expect(result.current).toBe(false)
  })
})
