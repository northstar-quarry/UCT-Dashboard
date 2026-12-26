// The picture a report panel holds, above the row that shows it (Release 3 fix, finding 1): pictureKeeper.js.
// What the row and the panel do with it is in PictureRow.test.jsx and ReportPanel.picture.test.jsx; this file holds
// the keeper to its own contract.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPictureKeeper, dropPictures, openKeepers } from './pictureKeeper'
import { addBox, emptyBoxes } from './pictureBoxes'

const made = []
const keeperOf = (options) => { const k = createPictureKeeper(options); made.push(k); return k }
const PIC = { blob: new Blob(['picture'], { type: 'image/webp' }), width: 1440, height: 900, source: 'page', hidden: true, auto: true }
const flight = (kind, auto) => ({ ctrl: new AbortController(), kind, auto })
/** One box drawn on the picture. */
const MARKED = () => addBox(emptyBoxes(), 'hide', { x: 0.1, y: 0.1, w: 0.3, h: 0.2 })

afterEach(() => {
  while (made.length) made.pop().release()
  vi.restoreAllMocks()
})

describe('what it holds', () => {
  it('starts with no picture, no boxes, and the row at its small height', () => {
    const k = keeperOf()
    expect(k.get()).toEqual({ pic: null, boxes: emptyBoxes(), why: 'none', grown: false, line: '', pageOff: false, autoOver: false, drops: 0 })
    expect([k.touched, k.autoTried, k.paintedAt, k.saidOff, k.run, k.flat]).toEqual([false, false, null, false, null, null])
  })

  it('a picture the member took off earlier in this page session starts as removed; an automatic row starts tall', () => {
    expect(keeperOf({ removed: true }).get().why).toBe('removed')
    expect(keeperOf({ tall: true }).get().grown).toBe(true)
  })

  it('get() is the same frozen object until something changes, and a change tells each listener once', () => {
    const k = keeperOf()
    const first = k.get()
    expect(Object.isFrozen(first)).toBe(true)
    const heard = vi.fn()
    const off = k.subscribe(heard)
    k.set({ line: '' })                       // nothing changed
    expect(k.get()).toBe(first)
    expect(heard).not.toHaveBeenCalled()
    k.set({ pic: PIC, why: 'attached' })
    expect(heard).toHaveBeenCalledTimes(1)
    expect(k.get()).not.toBe(first)
    expect(k.get()).toMatchObject({ pic: PIC, why: 'attached', line: '' })
    off()
    k.set({ line: 'x' })
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('a listener that throws does not keep the others from hearing', () => {
    const k = keeperOf()
    const heard = vi.fn()
    k.subscribe(() => { throw new Error('mine') })
    k.subscribe(heard)
    expect(() => k.set({ line: 'x' })).not.toThrow()
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('⛔ nothing is written to storage, whatever is done with it', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem')
    const k = keeperOf()
    k.attach()
    k.set({ pic: PIC, why: 'attached', boxes: MARKED() })
    k.touched = true
    k.rowGone('line', true)
    dropPictures()
    k.release()
    expect(set).not.toHaveBeenCalled()
    expect(JSON.stringify({ ...localStorage })).toBe('{}')
    expect(JSON.stringify({ ...sessionStorage })).toBe('{}')
  })
})

describe('⛔ the row leaves the page (rowGone)', () => {
  it('nothing on its way: nothing changes', () => {
    const k = keeperOf()
    const before = k.get()
    k.rowGone('The picture could not be taken.', true)
    expect(k.get()).toBe(before)
  })

  it('a capture the member asked for is stopped, and the line says so under the next row', () => {
    const k = keeperOf()
    const f = flight('page', false)
    k.run = f
    k.rowGone('The picture could not be taken.', true)
    expect(f.ctrl.signal.aborted).toBe(true)
    expect(k.run).toBeNull()
    expect(k.get().line).toBe('The picture could not be taken.')
    expect(k.autoTried).toBe(false)
  })

  it('an automatic one nobody touched, inside its 3 s: stopped, and the next row may try once more', () => {
    const k = keeperOf()
    const f = flight('page', true)
    k.run = f
    k.autoTried = true
    k.set({ autoOver: true })
    k.rowGone('never said', true)
    expect(f.ctrl.signal.aborted).toBe(true)
    expect(k.autoTried).toBe(false)
    expect(k.get()).toMatchObject({ autoOver: false, line: '' })
  })

  it('an automatic one whose 3 s are over: stopped, and never tried again', () => {
    const k = keeperOf()
    k.run = flight('page', true)
    k.autoTried = true
    k.set({ autoOver: true })
    k.rowGone('never said', false)
    expect(k.run).toBeNull()
    expect(k.autoTried).toBe(true)
    expect(k.get()).toMatchObject({ autoOver: true, line: '' })
  })

  it('⛔ an automatic one after the member has used the row: never tried again', () => {
    const k = keeperOf()
    k.run = flight('page', true)
    k.autoTried = true
    k.touched = true
    k.rowGone('never said', true)
    expect(k.autoTried).toBe(true)
  })

  it('a file the member chose is left alone: it lands here when it is ready', () => {
    const k = keeperOf()
    const f = flight('file', false)
    k.run = f
    k.rowGone('The picture could not be taken.', true)
    expect(f.ctrl.signal.aborted).toBe(false)
    expect(k.run).toBe(f)
    expect(k.get().line).toBe('')
  })
})

describe('the panel closes (release)', () => {
  it('nothing of the picture is kept, and whatever was on its way is stopped', () => {
    const k = keeperOf()
    k.attach()
    const f = flight('file', false)
    k.run = f
    k.flat = { pic: PIC, list: [], promise: Promise.resolve(PIC.blob) }
    k.set({ pic: PIC, why: 'attached', line: 'x', boxes: MARKED() })
    expect(openKeepers()).toBe(1)
    k.release()
    expect(openKeepers()).toBe(0)
    expect(f.ctrl.signal.aborted).toBe(true)
    expect(k.run).toBeNull()
    expect(k.flat).toBeNull()
    expect(k.get()).toMatchObject({ pic: null, line: '' })
    expect(k.get().boxes).toEqual(emptyBoxes())
  })

  it('an automatic picture that the first of two mounts started is tried again (development mounts twice); a touched one is not', () => {
    const k = keeperOf()
    k.run = flight('page', true)
    k.autoTried = true
    k.release()
    expect(k.autoTried).toBe(false)
    const t = keeperOf()
    t.run = flight('page', true)
    t.autoTried = true
    t.touched = true
    t.release()
    expect(t.autoTried).toBe(true)
    const m = keeperOf()
    m.run = flight('page', false)
    m.autoTried = true
    m.release()
    expect(m.autoTried).toBe(true)
  })
})

describe('⛔ another member takes the page (dropPictures)', () => {
  it('every open panel lets go of its picture, its boxes and what was on its way, and takes nothing by itself again', () => {
    const a = keeperOf({ tall: true })
    const b = keeperOf()
    a.attach()
    b.attach()
    const fa = flight('page', true)
    const fb = flight('file', false)
    a.run = fa
    b.run = fb
    a.flat = { pic: PIC, list: [], promise: Promise.resolve(PIC.blob) }
    a.set({ pic: PIC, why: 'attached', line: 'x', boxes: MARKED() })
    expect(a.get().boxes.boxes).toHaveLength(1)
    const heard = vi.fn()
    a.subscribe(heard)
    dropPictures()
    for (const k of [a, b]) {
      expect(k.get()).toMatchObject({ pic: null, why: 'none', line: '', autoOver: true, drops: 1 })
      expect(k.get().boxes).toEqual(emptyBoxes())
      expect(k.touched).toBe(true)
      expect(k.run).toBeNull()
      expect(k.flat).toBeNull()
    }
    expect(fa.ctrl.signal.aborted).toBe(true)
    expect(fb.ctrl.signal.aborted).toBe(true)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(a.get().grown).toBe(true)            // the row keeps its height: nothing jumps
    dropPictures()
    expect(a.get().drops).toBe(2)
  })

  it('a keeper that is not on the page (never attached, or released) is not reached', () => {
    const never = keeperOf()
    const gone = keeperOf()
    gone.attach()
    gone.release()
    never.set({ pic: PIC })
    dropPictures()
    expect(never.get().pic).toBe(PIC)
    expect(never.get().drops).toBe(0)
    expect(gone.get().drops).toBe(0)
  })
})
