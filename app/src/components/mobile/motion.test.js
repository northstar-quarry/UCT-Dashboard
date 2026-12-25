// motion.js: a sheet's exit animates a COPY drawn where the sheet was; the real sheet is already gone.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { crossFade, dragEnd, dragMove, dragStart, sheetEnter, sheetExit } from './motion'
import styles from './Sheet.module.css'

let anims
const realAnimate = Element.prototype.animate
const realGetAnimations = Element.prototype.getAnimations

beforeEach(() => {
  anims = []
  Element.prototype.animate = function animate(keyframes, opts) {
    let finish
    const a = { el: this, keyframes, opts, cancel: vi.fn(), finished: new Promise((r) => { finish = r }) }
    a.finish = () => finish(a)
    anims.push(a)
    return a
  }
  Element.prototype.getAnimations = function getAnimations() { return [] }
})
afterEach(() => {
  Element.prototype.animate = realAnimate
  Element.prototype.getAnimations = realGetAnimations
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function mountSheet(variant = 'bottom-sheet') {
  const backdrop = document.createElement('div')
  backdrop.className = `${styles.backdrop} ${styles[variant]}`
  backdrop.innerHTML = '<div role="dialog" aria-modal="true" data-sheet-panel=""><div data-sheet-body="">'
    + '<p>Rows</p></div></div>'
  document.body.appendChild(backdrop)
  return backdrop
}

const copies = () => [...document.body.querySelectorAll('[aria-hidden="true"]')]

test('a bottom sheet leaves as a copy that slides down while the scrim fades', () => {
  const backdrop = mountSheet('bottom-sheet')
  const above = document.body.appendChild(document.createElement('div')) // a sheet stacked over this one
  const key = {}
  const anim = sheetExit(backdrop, key)
  expect(anim).toBeTruthy()
  const [copy] = copies()
  expect(copy).toBeTruthy()
  // Drawn exactly where the sheet was in the stack: over the sheet, under the one above it.
  expect(copy.previousElementSibling).toBe(backdrop)
  expect(copy.nextElementSibling).toBe(above)
  // The copy is not a dialog, not a sheet and cannot be reached.
  expect(copy.inert).toBe(true)
  expect(copy.style.pointerEvents).toBe('none')
  expect(copy.querySelector('[role="dialog"],[data-sheet-panel],[data-sheet-body]')).toBeNull()
  expect(copy.firstElementChild.style.animation).toBe('none') // the open animation does not replay on it
  // The panel slides to off-screen, the scrim fades, both in 200 ms.
  expect(anims[0].el).toBe(copy.firstElementChild)
  expect(anims[0].keyframes).toEqual({ transform: 'translateY(100%)' })
  expect(anims[0].opts.duration).toBe(200)
  expect(anims[1].el).toBe(copy)
  expect(anims[1].keyframes).toEqual({ backgroundColor: 'transparent' })
})

test('the copy never takes a chosen radio circle away from the real sheet', () => {
  const backdrop = mountSheet()
  backdrop.firstElementChild.insertAdjacentHTML('beforeend', '<input type="radio" name="fmt" value="a"><input type="radio" name="fmt" value="b">')
  const [a, b] = backdrop.querySelectorAll('input')
  a.checked = true
  sheetExit(backdrop, {})
  const [copy] = copies()
  // jsdom does not play the group rule a browser does on insert, so the cause itself is pinned: no shared name.
  expect(copy.querySelector('input[name]')).toBeNull()
  expect([a.checked, b.checked]).toEqual([true, false])
  expect([...copy.querySelectorAll('input')].map((el) => el.checked)).toEqual([true, false]) // and it still looks chosen
})

test('a modal leaves the way it came in: fade and a slight scale', () => {
  sheetExit(mountSheet('modal'), {})
  expect(anims[0].keyframes).toEqual({ opacity: 0, transform: 'scale(0.97)' })
})

test('the copy is removed once its exit has played', async () => {
  sheetExit(mountSheet(), {})
  expect(copies()).toHaveLength(1)
  anims[0].finish()
  await anims[0].finished
  await Promise.resolve()
  expect(copies()).toHaveLength(0)
})

// A drag through the module's own API: [y, t] samples, released `upAfter` ms after the last move.
function fling(key, samples, upAfter = 8) {
  const el = document.createElement('div')
  dragStart({ target: el }, key)
  for (const [y, t] of samples) dragMove({ currentTarget: el, clientY: y, timeStamp: t, pointerId: 1 }, y - samples[0][0])
  const [y, t] = samples[samples.length - 1]
  return dragEnd({ timeStamp: t + upAfter }, y - samples[0][0], key)
}

test('a flick carries its speed: the exit is shorter than the plain 200 ms', () => {
  const backdrop = mountSheet()
  const key = {}
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400)
  expect(fling(key, [[100, 1000], [110, 1010], [150, 1020]])).toBe(true) // 4 px/ms on the last move
  sheetExit(backdrop, key)
  expect(anims[0].opts.duration).toBe(100)
  expect(anims[0].opts.easing).not.toBe('cubic-bezier(.4,0,1,1)')
})

test('CONTROL: no flick, the plain exit (and a flick is spent by the exit it carried)', () => {
  const key = {}
  fling(key, [[100, 1000], [110, 1010], [150, 1020]])
  sheetExit(mountSheet(), key)
  anims = []
  sheetExit(mountSheet(), key)
  expect(anims[0].opts.duration).toBe(200)
  expect(anims[0].opts.easing).toBe('cubic-bezier(.4,0,1,1)')
})

test('the release rule: far enough or a downward flick dismisses; slow, stopped or flung back up does not', () => {
  expect(fling({}, [[100, 1000], [110, 1008], [140, 1016]])).toBe(true)          // 40 px at 3.75 px/ms
  expect(fling({}, [[100, 1000], [120, 1200], [140, 1400]])).toBe(false)         // CONTROL: the same 40 px, slowly
  expect(fling({}, [[100, 1000], [110, 1008], [140, 1016]], 400)).toBe(false)    // the finger stopped first
  expect(fling({}, [[100, 1000], [300, 1100], [260, 1108]])).toBe(false)         // 160 px, then flung back up
  expect(fling({}, [[100, 1000], [200, 1500], [260, 2000]])).toBe(true)          // 160 px, slowly: far enough
  expect(fling({}, [[100, 1000], [300, 1100]])).toBe(true)                       // one move only: distance decides
})

test('a drag from a field never starts; anything else does, and catches a sheet still sliding in', () => {
  const input = document.createElement('input')
  expect(dragStart({ target: input }, {})).toBe(false)
  const finish = vi.fn()
  const panel = { getAnimations: () => [{ finish }] }
  expect(dragStart({ target: document.createElement('div') }, { current: panel })).toBe(true)
  expect(finish).toHaveBeenCalled()
})

test('the pointer is captured only once the finger has really moved (a tap on the header × stays a click)', () => {
  const el = document.createElement('div')
  let captured = false
  el.hasPointerCapture = () => captured
  el.setPointerCapture = vi.fn(() => { captured = true })
  dragStart({ target: el }, {})
  dragMove({ currentTarget: el, clientY: 102, timeStamp: 1, pointerId: 1 }, 2)
  expect(el.setPointerCapture).not.toHaveBeenCalled()
  dragMove({ currentTarget: el, clientY: 110, timeStamp: 2, pointerId: 1 }, 10)
  dragMove({ currentTarget: el, clientY: 120, timeStamp: 3, pointerId: 1 }, 20)
  expect(el.setPointerCapture).toHaveBeenCalledTimes(1)
})

test('the docked iPad panel closes at once (it opens at once too): no copy', () => {
  expect(sheetExit(mountSheet('docked'), {})).toBeNull()
  expect(copies()).toHaveLength(0)
  expect(anims).toHaveLength(0)
})

test('Reduce Motion: no copy, no animation', () => {
  vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({ matches: /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {} }))
  expect(sheetExit(mountSheet(), {})).toBeNull()
  expect(copies()).toHaveLength(0)
})

test('a sheet already detached, or a browser without Web Animations, closes at once', () => {
  const gone = mountSheet()
  gone.remove()
  expect(sheetExit(gone, {})).toBeNull()
  Element.prototype.animate = undefined
  expect(sheetExit(mountSheet(), {})).toBeNull()
  expect(copies()).toHaveLength(0)
})

test('the copy keeps the list where the member had scrolled it', () => {
  const backdrop = mountSheet()
  const body = backdrop.querySelector('[data-sheet-body]')
  body.scrollTop = 240
  sheetExit(backdrop, {})
  expect(copies()[0].firstElementChild.firstElementChild.scrollTop).toBe(240)
})

test('reopened while its copy is still leaving: the copy goes and the new panel starts from where it was', () => {
  const key = {}
  sheetExit(mountSheet(), key)
  expect(copies()).toHaveLength(1)
  const reopened = mountSheet()
  anims = []
  expect(sheetEnter(reopened, key)).toBe(true)
  expect(copies()).toHaveLength(0)
  expect(anims[0].el).toBe(reopened.firstElementChild)
  expect(anims[0].keyframes[1]).toEqual({ transform: 'none', opacity: 1 })
})

test('CONTROL: a sheet opening with no copy of its own leaving is left alone', () => {
  sheetExit(mountSheet(), {})
  anims = []
  expect(sheetEnter(mountSheet(), {})).toBe(false)
  expect(copies()).toHaveLength(1)
  expect(anims).toHaveLength(0)
})

// ── crossFade: the tab switch ──
function withViewTransitions() {
  const started = []
  document.startViewTransition = vi.fn((update) => { const p = update(); started.push(p); return {} })
  return started
}

test('crossFade navigates inside a View Transition, and its snapshot waits for the page to commit', async () => {
  const started = withViewTransitions()
  const main = document.body.appendChild(Object.assign(document.createElement('main'), { id: 'main-content' }))
  main.appendChild(document.createElement('section')) // the page it leaves
  const go = vi.fn()
  expect(crossFade(go)).toBe(true)
  expect(go).toHaveBeenCalledTimes(1)
  let settled = false
  started[0].then(() => { settled = true })
  await Promise.resolve()
  expect(settled).toBe(false) // the page has not committed yet
  main.replaceChildren(document.createElement('article')) // the new page commits
  await new Promise((r) => setTimeout(r, 0))
  expect(settled).toBe(true)
  delete document.startViewTransition
})

test('a page that does not commit in 250 ms: the fade runs anyway (never a longer frozen screen)', async () => {
  vi.useFakeTimers()
  try {
    const started = withViewTransitions()
    document.body.appendChild(Object.assign(document.createElement('main'), { id: 'main-content' }))
    let settled = false
    crossFade(() => {})
    started[0].then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(249)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    expect(settled).toBe(true)
  } finally { vi.useRealTimers(); delete document.startViewTransition }
})

test('no View Transitions, or Reduce Motion: crossFade does nothing and says so (the caller navigates)', () => {
  const go = vi.fn()
  expect(crossFade(go)).toBe(false)
  withViewTransitions()
  vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({ matches: /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {} }))
  expect(crossFade(go)).toBe(false)
  expect(go).not.toHaveBeenCalled()
  expect(document.startViewTransition).not.toHaveBeenCalled()
  delete document.startViewTransition
})
