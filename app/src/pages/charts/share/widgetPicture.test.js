import { afterEach, describe, expect, it, vi } from 'vitest'
import { DRAWN, brandLine, frameSize, frameStyles, pictureStamp, placeFrame, sharerOf, sharerTag, topLine } from './pictureFrame'
import { bareToTheEdge, columnWidths, pictureFilename, splitPanels } from './widgetPicture'
import { popoverSpot, markFoot } from './widgetShotContext'
import { tfWords } from './tfWords'

describe('widget share picture', () => {
  it('gives every number column one width, and never cuts a symbol', () => {
    const w = columnWidths([60, 48, 40, 52], ['sym', 'num', 'num', 'num'])
    expect(new Set(w.slice(1)).size).toBe(1)
    expect(w[0]).toBeGreaterThanOrEqual(86)
    expect(w.reduce((a, b) => a + b, 0)).toBeGreaterThan(430)
  })
  it('splits a long list into even side-by-side panels, in order', () => {
    const p = splitPanels(Array.from({ length: 90 }, (_, i) => i), 40)
    expect(p.map((x) => x.length)).toEqual([30, 30, 30])
    expect(p.flat()).toEqual(Array.from({ length: 90 }, (_, i) => i))
    expect(splitPanels(Array(100).fill(0), 40, 1)).toHaveLength(1)
  })
  it('names and stamps the file', () => {
    expect(pictureFilename('Watchlist', 'AI Leaders', new Date(2026, 11, 30, 14, 5))).toBe('uct-watchlist-ai-leaders-2026-12-30-1405.png')
    expect(pictureStamp(new Date('2026-12-30T19:13:00Z'))).toBe('Dec 30, 2026 · 2:13 PM ET')
  })
  it('says a timeframe in words', () => {
    expect(['D', 'W', '5', '60', '240'].map(tfWords)).toEqual(['Daily', 'Weekly', '5 min', '1 hour', '4 hours'])
  })
  it('opens over a footer camera and under a header one, on the screen', () => {
    const view = { innerWidth: 1000, innerHeight: 800 }
    expect(popoverSpot({ top: 780, bottom: 796, right: 60 }, view)).toEqual({ left: 8, bottom: 26 })
    expect(popoverSpot({ top: 10, bottom: 30, right: 999 }, view)).toEqual({ left: 760, top: 36 })
  })
  it('counts the footer cameras of a widget, so a tab swap leaves the header one hidden', () => {
    const el = document.createElement('div')
    const a = markFoot(el); const b = markFoot(el)
    a(); expect(el.dataset.shotFoot).toBe('1')
    b(); expect(el.dataset.shotFoot).toBeUndefined()
  })
})

describe('who a shared picture is from', () => {
  afterEach(() => vi.unstubAllGlobals())
  const answer = (type) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, headers: new Headers({ 'content-type': type }), blob: async () => new Blob(['x'], { type }) })))
  it('names a member only when the account has a name and an uploaded photo', async () => {
    answer('image/webp')
    expect(await sharerOf({ id: '7', display_name: ' Ada Lane ' })).toMatchObject({ name: 'Ada Lane', photo: expect.stringMatching(/^data:/) })
    expect(await sharerOf({ id: '7', display_name: '', email: 'a@b.co' })).toBeNull()
    expect(await sharerOf(null)).toBeNull()
    answer('image/png')   // the see-through placeholder: no photo
    expect(await sharerOf({ id: '7', display_name: 'Ada Lane' })).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await sharerOf({ id: '7', display_name: 'Ada Lane' })).toBeNull()
  })
  it('draws the name and photo as one tag; the bottom line is one row, with no one on it', () => {
    const tag = sharerTag(document, { name: 'Ada Lane', photo: 'data:image/webp;base64,AA' }, '#fff')
    expect(tag.textContent).toBe('Ada Lane')
    expect(tag.querySelectorAll('img')).toHaveLength(1)
    const b = brandLine(document, { label: 'Watchlist', stamp: 'Dec 30, 2026' })
    expect(b.strip.textContent).toBe('UCT Intelligence  ·  WatchlistDec 30, 2026')
    expect(b.strip.querySelector('img')).toBeNull()
    b.root?.unmount()
  })
})

describe("a chart's top line", () => {
  it('reads ticker, company, timeframe, then the member, and leaves out what is not there', () => {
    const sharer = { name: 'Ada Lane', photo: 'data:image/webp;base64,AA' }
    expect(topLine(document, { title: 'QQQ', name: 'Invesco QQQ Trust', note: 'Daily', sharer }).textContent).toBe('QQQ  ·  Invesco QQQ Trust  ·  DailyAda Lane')
    expect(topLine(document, { title: 'QQQ', note: 'Daily' }).textContent).toBe('QQQ  ·  Daily')
  })
})

describe('the frame', () => {
  it('lights its corners in the widget\'s own up and down colors', () => {
    const bg = frameStyles({ bg: '#000', dark: true }, { up: 'rgb(0, 180, 255)', down: 'rgb(255, 140, 26)' })['background-image']
    expect(bg).toMatch(/at 0% 0%, color-mix\(in srgb, rgb\(0, 180, 255\)/)
    expect(bg).toMatch(/at 100% 100%, color-mix\(in srgb, rgb\(255, 140, 26\)/)
  })
})

// (2026-12-31) Widget settings, Text size Small is `zoom: 0.9` on the widget's body, where the frame is laid out: it was measured
// at 90% and drawn whole, so every picture lost its right and bottom tenth.
describe('a widget whose text size is not Standard', () => {
  it.each([[0.9, 517], [1.1, 517], [1, 517]])('at %s the frame is measured at its own size, and drawn without the zoom', (z, own) => {
    const parent = document.createElement('div'), holder = document.createElement('div')
    const undone = () => Number(holder.style.zoom || 1)
    const real = Element.prototype.getBoundingClientRect
    // what a browser answers: a box's width times every zoom over it, its own included
    Element.prototype.getBoundingClientRect = function () { return this === holder ? { width: own * z * undone(), height: 250 * z * undone() } : { width: 1000 * z, height: 0 } }
    try {
      expect(placeFrame(holder, parent)).toBeCloseTo(z, 5)
      expect(frameSize(holder)).toEqual({ width: own, height: 250 })
    } finally { Element.prototype.getBoundingClientRect = real }
    expect(holder.parentElement).toBe(parent)
    expect(parent.children.length).toBe(1)      // the measuring box is gone
    expect(DRAWN.zoom).toBe('1')
  })
})

describe('a logo that needs air', () => {
  const S = 100
  const image = (ink, corner = 0) => { const data = new Uint8ClampedArray(S * S * 4); for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (corner || ink(x - 50, y - 50)) data[(y * S + x) * 4 + 3] = 255; return { data, width: S, height: S } }
  it('is a bare mark that runs to the edge, never a colored tile, a round badge or a small mark', () => {
    expect(bareToTheEdge(image((x, y) => Math.abs(x) < 12 && Math.abs(y) < 50))).toBe(true)
    expect(bareToTheEdge(image(() => true, 1))).toBe(false)
    expect(bareToTheEdge(image((x, y) => Math.hypot(x, y) < 49.9))).toBe(false)
    expect(bareToTheEdge(image((x, y) => Math.hypot(x, y) < 25))).toBe(false)
  })
})
