// motion.js: a sheet's exit animates a COPY drawn where the sheet was; the real sheet is already gone.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sheetEnter, sheetExit } from './motion'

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
  backdrop.dataset.sheetVariant = variant
  backdrop.innerHTML = '<div role="dialog" aria-modal="true" data-sheet-panel=""><div data-sheet-body="">'
    + '<p>Rows</p></div></div>'
  document.body.appendChild(backdrop)
  return backdrop
}

const copies = () => [...document.body.querySelectorAll('[aria-hidden="true"]')]

test('a bottom sheet leaves as a copy that slides down while the scrim fades', () => {
  const backdrop = mountSheet('bottom-sheet')
  const key = {}
  const anim = sheetExit(backdrop, key)
  expect(anim).toBeTruthy()
  const [copy] = copies()
  expect(copy).toBeTruthy()
  expect(copy.previousElementSibling).toBe(backdrop) // drawn exactly where the sheet was in the stack
  // The copy is not a dialog, not a sheet and cannot be reached.
  expect(copy.inert).toBe(true)
  expect(copy.style.pointerEvents).toBe('none')
  expect(copy.querySelector('[role="dialog"],[data-sheet-panel],[data-sheet-body]')).toBeNull()
  expect(copy.hasAttribute('data-sheet-variant')).toBe(false)
  expect(copy.firstElementChild.style.animation).toBe('none') // the open animation does not replay on it
  // The panel slides to off-screen, the scrim fades, both in 200 ms.
  expect(anims[0].el).toBe(copy.firstElementChild)
  expect(anims[0].keyframes).toEqual({ transform: 'translateY(100%)' })
  expect(anims[0].opts.duration).toBe(200)
  expect(anims[1].el).toBe(copy)
  expect(anims[1].keyframes).toEqual({ backgroundColor: 'transparent' })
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

test('a flick carries its speed: the exit is shorter than the plain 200 ms', () => {
  const backdrop = mountSheet()
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400)
  sheetExit(backdrop, {}, 4) // 4 px/ms
  expect(anims[0].opts.duration).toBe(100)
  expect(anims[0].opts.easing).not.toBe('cubic-bezier(.4,0,1,1)')
})

test('CONTROL: no speed, the plain exit', () => {
  sheetExit(mountSheet(), {}, 0)
  expect(anims[0].opts.duration).toBe(200)
  expect(anims[0].opts.easing).toBe('cubic-bezier(.4,0,1,1)')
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
