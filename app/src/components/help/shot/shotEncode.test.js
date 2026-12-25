// The bytes of a report's picture (Release 3 spec C4): shot/shotEncode.js. jsdom has no canvas encoder, so the
// canvas is a stand-in that records what was drawn and answers toBlob as each test says.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHOSEN_TYPES, ENCODE, HIDE_INK, HIGHLIGHT_INK, QUALITIES, encodeCanvas, fitScale, flattenPicture, normalizeChosen } from './shotEncode'

const KB = 1024
const blobOf = (size, type) => ({ size, type })
/** A canvas whose encoder answers as `answer(type, quality)` says, and remembers what it was asked. */
function canvasOf(answer, w = 1440, h = 900) {
  const calls = []
  return { width: w, height: h, calls, toBlob(cb, type, quality) { calls.push([type, quality]); cb(answer(type, quality)) } }
}

// what the real <canvas> elements made inside the module were asked to do
let drawn      // [{ canvas, op, args, ink }]
let encoded    // [[type, quality]]
let answerDom  // (type, quality, canvas) => blob
beforeEach(() => {
  drawn = []
  encoded = []
  answerDom = (type) => new Blob(['flat'], { type })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext() {
    const canvas = this
    if (!canvas.__ctx) {
      canvas.__ctx = {
        fillStyle: '',
        fillRect(...args) { drawn.push({ canvas, op: 'fillRect', args, ink: this.fillStyle }) },
        drawImage(...args) { drawn.push({ canvas, op: 'drawImage', args }) },
      }
    }
    return canvas.__ctx
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function toBlob(cb, type, quality) {
    encoded.push([type, quality])
    cb(answerDom(type, quality, this))
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  delete globalThis.createImageBitmap
})

describe('fitScale', () => {
  it.each([
    [1440, 900, 1, 1],
    [1920, 1080, 2, 1.04],
    [820, 1180, 2, 1.5],
    [2560, 1440, 1, 0.78],
  ])('%i x %i at %ix: %f', (w, h, dpr, want) => {
    expect(fitScale(w, h, dpr)).toBeCloseTo(want, 2)
  })
  it('never more than the screen has, than 1.5, than 2000 px on the long side, than 3 million pixels', () => {
    expect(ENCODE).toEqual({ MAX_BYTES: 900 * KB, MAX_EDGE: 2000, MAX_PIXELS: 3_000_000, MAX_SCALE: 1.5 })
    const s = fitScale(1920, 1200, 3)
    expect(Math.max(1920, 1200) * s).toBeLessThanOrEqual(2000.001)
    expect(1920 * 1200 * s * s).toBeLessThanOrEqual(3_000_000.001)
    expect(fitScale(390, 844, 3)).toBe(1.5)
    expect(fitScale(1440, 900, 0)).toBe(1)        // no ratio reported: 1
  })
})

describe('encodeCanvas: the ladder', () => {
  it('WebP at 0.82 when that fits: one step, no more', async () => {
    const first = blobOf(140 * KB, 'image/webp')
    const canvas = canvasOf(() => first)
    expect(await encodeCanvas(canvas)).toEqual({ blob: first, type: 'image/webp' })
    expect(canvas.calls).toEqual([['image/webp', 0.82]])
  })

  it('steps down 0.82, 0.7, 0.55, 0.4 and stops at the first that is 900 KB or less', async () => {
    expect(QUALITIES).toEqual([0.82, 0.7, 0.55, 0.4])
    const sizes = { 0.82: 1400 * KB, 0.7: 900 * KB + 1, 0.55: 900 * KB, 0.4: 300 * KB }
    const canvas = canvasOf((type, q) => blobOf(sizes[q], type))
    const out = await encodeCanvas(canvas)
    expect(out.blob.size).toBe(921600)              // exactly 900 KB fits; one byte more did not
    expect(canvas.calls).toEqual([['image/webp', 0.82], ['image/webp', 0.7], ['image/webp', 0.55]])
  })

  it('JPEG, down the same steps, when the browser answers in another type than asked (no WebP encoder)', async () => {
    const sizes = { 0.82: 1000 * KB, 0.7: 600 * KB }
    const canvas = canvasOf((type, q) => (type === 'image/webp' ? blobOf(50 * KB, 'image/png') : blobOf(sizes[q], 'image/jpeg')))
    const out = await encodeCanvas(canvas)
    expect(out).toEqual({ blob: blobOf(600 * KB, 'image/jpeg'), type: 'image/jpeg' })
    expect(canvas.calls).toEqual([['image/webp', 0.82], ['image/jpeg', 0.82], ['image/jpeg', 0.7]])
  })

  it('nothing fits: once more at three quarters of its size', async () => {
    const canvas = canvasOf((type) => blobOf(2000 * KB, type), 1600, 1000)
    answerDom = (type) => blobOf(500 * KB, type)
    const out = await encodeCanvas(canvas)
    expect(canvas.calls).toHaveLength(4)
    expect(out).toEqual({ blob: blobOf(500 * KB, 'image/webp'), type: 'image/webp' })
    const draw = drawn.find((d) => d.op === 'drawImage')
    expect([draw.canvas.width, draw.canvas.height]).toEqual([1200, 750])
    expect(draw.args).toEqual([canvas, 0, 0, 1200, 750])
    expect(encoded).toEqual([['image/webp', 0.82]])
  })

  it('still too big at three quarters: null, after both ladders and no third', async () => {
    const canvas = canvasOf((type) => blobOf(2000 * KB, type))
    answerDom = (type) => blobOf(1000 * KB, type)
    expect(await encodeCanvas(canvas)).toBeNull()
    expect(canvas.calls).toHaveLength(4)
    expect(encoded).toHaveLength(4)
  })

  it('no canvas, an empty one, or an encoder that gives nothing: null', async () => {
    expect(await encodeCanvas(null)).toBeNull()
    expect(await encodeCanvas({ width: 0, height: 10, toBlob() {} })).toBeNull()
    answerDom = () => null
    expect(await encodeCanvas(canvasOf(() => null))).toBeNull()
    expect(await encodeCanvas(canvasOf(() => { throw new Error('tainted') }))).toBeNull()
  })
})

describe('flattenPicture: the bytes that are uploaded', () => {
  const picture = new Blob(['page'], { type: 'image/webp' })
  let bitmap
  const decodeAs = (width, height) => {
    bitmap = { width, height, close: vi.fn() }
    globalThis.createImageBitmap = vi.fn(async () => bitmap)
  }
  const fills = () => drawn.filter((d) => d.op === 'fillRect')

  it('no boxes: the SAME blob comes back, nothing is decoded and nothing is encoded again', async () => {
    decodeAs(1200, 800)
    expect(await flattenPicture(picture, [])).toBe(picture)
    expect(await flattenPicture(picture, null)).toBe(picture)
    expect(globalThis.createImageBitmap).not.toHaveBeenCalled()
    expect(encoded).toEqual([])
  })

  it('no picture: null', async () => {
    expect(await flattenPicture(null, [{ tool: 'hide', x: 0, y: 0, w: 1, h: 1 }])).toBeNull()
  })

  it('⛔ a hide box is drawn #000 INTO the picture, at its place, and what comes back is the new encode', async () => {
    decodeAs(1200, 800)
    const out = await flattenPicture(picture, [{ id: 1, tool: 'hide', x: 0.1, y: 0.25, w: 0.5, h: 0.5 }])
    expect(drawn[0]).toMatchObject({ op: 'drawImage', args: [bitmap, 0, 0, 1200, 800] })
    expect([drawn[0].canvas.width, drawn[0].canvas.height]).toEqual([1200, 800])
    expect(HIDE_INK).toBe('#000')
    expect(fills()).toEqual([expect.objectContaining({ args: [120, 200, 600, 400], ink: '#000' })])
    expect(out).not.toBe(picture)
    expect(out).toBeInstanceOf(Blob)
    expect(encoded).toEqual([['image/webp', 0.82]])
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })

  it('a hide box is rounded OUT to whole pixels (never a sliver left showing)', async () => {
    decodeAs(1200, 800)
    await flattenPicture(picture, [{ id: 1, tool: 'hide', x: 0.3333, y: 0.3333, w: 0.3334, h: 0.3334 }])
    // 399.96 to 800.04 across, 266.64 to 533.36 down
    expect(fills()[0].args).toEqual([399, 266, 402, 268])
  })

  it('a hide box at the edge stays inside the picture', async () => {
    decodeAs(1000, 500)
    await flattenPicture(picture, [{ id: 1, tool: 'hide', x: 0.9, y: 0.9, w: 0.1, h: 0.1 }])
    expect(fills()[0].args).toEqual([900, 450, 100, 50])
  })

  it('a highlight is a yellow line with a 1 px black line outside it; 3 px, or more on a wide picture', async () => {
    decodeAs(1200, 800)
    await flattenPicture(picture, [{ id: 1, tool: 'highlight', x: 0.25, y: 0.25, w: 0.5, h: 0.5 }])
    expect(HIGHLIGHT_INK).toBe('#ffd60a')
    expect(fills().map((f) => f.ink)).toEqual(['#000', '#000', '#000', '#000', '#ffd60a', '#ffd60a', '#ffd60a', '#ffd60a'])
    // the black line: one pixel outside the box (300,200 to 900,600), 1 px thick
    expect(fills()[0].args).toEqual([299, 199, 602, 1])
    // the yellow line: just inside the box's edge, 3 px thick (1200 / 400)
    expect(fills()[4].args).toEqual([300, 200, 600, 3])
    expect(fills()[5].args).toEqual([300, 597, 600, 3])
    drawn.length = 0
    decodeAs(2000, 1000)
    await flattenPicture(picture, [{ id: 1, tool: 'highlight', x: 0.25, y: 0.25, w: 0.5, h: 0.5 }])
    expect(fills()[4].args).toEqual([500, 250, 1000, 5])
    // nothing inside the highlight is covered: no fill reaches its middle
    const mid = [1000, 500]
    expect(fills().some((f) => f.args[0] <= mid[0] && f.args[0] + f.args[2] > mid[0] && f.args[1] <= mid[1] && f.args[1] + f.args[3] > mid[1])).toBe(false)
  })

  it('boxes are drawn in the order they were made (a later hide covers an earlier highlight)', async () => {
    decodeAs(1200, 800)
    await flattenPicture(picture, [
      { id: 1, tool: 'highlight', x: 0.1, y: 0.1, w: 0.3, h: 0.3 },
      { id: 2, tool: 'hide', x: 0.2, y: 0.2, w: 0.3, h: 0.3 },
      { id: 3, tool: 'hide', x: 0.5, y: 0.5, w: 0.25, h: 0.25 },
    ])
    // not a list that reads the same backwards: the frame of the highlight (8 fills), then each hide, in turn
    const order = fills().map((f) => (f.ink === '#ffd60a' ? 'y' : 'k')).join('')
    expect(order).toBe('kkkkyyyy' + 'k' + 'k')
    expect(fills()[8].args).toEqual([240, 160, 360, 240])
    expect(fills()[9].args).toEqual([600, 400, 300, 200])
  })

  it('⛔ when the flattened picture cannot be made, NOTHING comes back (never the picture without its boxes)', async () => {
    decodeAs(1200, 800)
    answerDom = () => null
    expect(await flattenPicture(picture, [{ id: 1, tool: 'hide', x: 0, y: 0, w: 0.5, h: 0.5 }])).toBeNull()
    // a picture that will not decode
    globalThis.createImageBitmap = vi.fn(async () => { throw new Error('bad') })
    answerDom = (type) => new Blob(['x'], { type })
    expect(await flattenPicture(picture, [{ id: 1, tool: 'hide', x: 0, y: 0, w: 0.5, h: 0.5 }])).toBeNull()
  })
})

describe('normalizeChosen: a file the member chose is redrawn, never sent as it came', () => {
  const file = (type, name = 'shot') => new File(['bytes'], name, { type })
  const decodeAs = (width, height) => {
    const bitmap = { width, height, close: vi.fn() }
    globalThis.createImageBitmap = vi.fn(async () => bitmap)
    return bitmap
  }

  it('takes PNG, JPEG and WebP, and nothing else (nothing else is even decoded)', async () => {
    expect(CHOSEN_TYPES).toEqual(['image/png', 'image/jpeg', 'image/webp'])
    decodeAs(800, 600)
    for (const type of ['image/gif', 'image/svg+xml', 'application/pdf', 'image/heic', '']) {
      expect(await normalizeChosen(file(type))).toBeNull()
    }
    expect(await normalizeChosen(null)).toBeNull()
    expect(globalThis.createImageBitmap).not.toHaveBeenCalled()
    for (const type of CHOSEN_TYPES) expect(await normalizeChosen(file(type))).not.toBeNull()
  })

  it('is decoded the way up its EXIF says, drawn on white, and encoded anew', async () => {
    const bitmap = decodeAs(800, 600)
    const chosen = file('image/png')
    const out = await normalizeChosen(chosen)
    expect(globalThis.createImageBitmap).toHaveBeenCalledWith(chosen, { imageOrientation: 'from-image' })
    expect(drawn.map((d) => d.op)).toEqual(['fillRect', 'drawImage'])
    expect(drawn[0]).toMatchObject({ args: [0, 0, 800, 600], ink: '#fff' })
    expect(drawn[1].args).toEqual([bitmap, 0, 0, 800, 600])
    expect(out).toMatchObject({ type: 'image/webp', width: 800, height: 600 })
    expect(out.blob).not.toBe(chosen)
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })

  it('a big one is fitted to 2000 px and 3 million pixels; a small one is not enlarged', async () => {
    decodeAs(4000, 3000)
    expect(await normalizeChosen(file('image/jpeg'))).toMatchObject({ width: 2000, height: 1500 })
    decodeAs(3000, 3000)
    const square = await normalizeChosen(file('image/jpeg'))
    expect(square.width).toBe(1732)                  // 3 million pixels, not 2000 on a side
    expect(square.width * square.height).toBeLessThanOrEqual(3_000_000)
    decodeAs(320, 200)
    expect(await normalizeChosen(file('image/webp'))).toMatchObject({ width: 320, height: 200 })
  })

  it('a file that is not really a picture, or cannot be encoded: null, no throw', async () => {
    globalThis.createImageBitmap = vi.fn(async () => { throw new Error('not an image') })
    expect(await normalizeChosen(file('image/png'))).toBeNull()
    decodeAs(0, 0)
    expect(await normalizeChosen(file('image/png'))).toBeNull()
    decodeAs(800, 600)
    answerDom = () => null
    expect(await normalizeChosen(file('image/png'))).toBeNull()
  })
})
