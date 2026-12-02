// The margin arrows' ink (owner 2026-12-02: "standard easier to see and fit whatever color the user has as their
// canvas settings"). Every canvas must get an ink that clears WCAG 4.5:1 against it, in the canvas's own family.
import { describe, it, expect } from 'vitest'
import { contrastRatio, marginInkFor, canvasAt, hex6Of } from './marginArrowInk'
import { parseColor } from '../../utils/dividerColor'

const rgb = (c) => parseColor(c)
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b

describe('marginInkFor: auto ink clears 4.5:1 on any canvas', () => {
  const canvases = ['#ffffff', '#fdf6e3', '#bfe9e6', '#808080', '#0e0f0d', '#16233b', '#ff0000']
  for (const canvas of canvases) {
    it(`${canvas}: contrast >= 4.5, on the far side of the canvas, halo is the canvas`, () => {
      const { ink, halo } = marginInkFor(canvas)
      expect(contrastRatio(rgb(ink), rgb(canvas))).toBeGreaterThanOrEqual(4.5)
      // and 7:1 wherever black or white could reach it
      const best = Math.max(contrastRatio([0, 0, 0], rgb(canvas)), contrastRatio([255, 255, 255], rgb(canvas)))
      if (best >= 7) expect(contrastRatio(rgb(ink), rgb(canvas))).toBeGreaterThanOrEqual(7)
      expect(rgb(halo)).toEqual(rgb(canvas))
      // darken when black contrasts the canvas better than white does (pure red: white tops out at 4.0:1)
      const darken = contrastRatio([0, 0, 0], rgb(canvas)) >= contrastRatio([255, 255, 255], rgb(canvas))
      if (darken) expect(lum(rgb(ink))).toBeLessThan(lum(rgb(canvas)))
      else expect(lum(rgb(ink))).toBeGreaterThan(lum(rgb(canvas)))
    })
  }

  it('keeps the canvas family: a teal canvas gives a teal-ish ink, not plain black', () => {
    const [r, g, b] = rgb(marginInkFor('#bfe9e6').ink)
    expect(g).toBeGreaterThan(r)
    expect(b).toBeGreaterThan(r)
  })

  it('a custom color is used as is; the halo stays the canvas', () => {
    expect(marginInkFor('#fdf6e3', '#ff00aa')).toEqual({ ink: 'rgb(255, 0, 170)', halo: 'rgb(253, 246, 227)' })
  })

  it('fallback: an unreadable or transparent canvas still gets a readable ink', () => {
    const fb = { ink: 'rgb(216, 210, 194)', halo: 'rgb(14, 15, 13)' }
    expect(marginInkFor('transparent')).toEqual(fb)
    expect(marginInkFor('nonsense')).toEqual(fb)
    expect(marginInkFor(undefined)).toEqual(fb)
  })
})

describe('contrastRatio', () => {
  it('black on white is 21, a color on itself is 1', () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
    expect(contrastRatio([90, 90, 90], [90, 90, 90])).toBeCloseTo(1, 5)
  })
})

describe('canvasAt: the canvas at a height', () => {
  it('samples a gradient between its ends', () => {
    expect(canvasAt('#000000', '#ffffff', 0.5)).toBe('rgb(128, 128, 128)')
    expect(canvasAt('#000000', '#ffffff', 0)).toBe('rgb(0, 0, 0)')
  })
  it('a solid canvas is itself at every height; an unreadable end falls back to the top', () => {
    expect(canvasAt('#bfe9e6', '#bfe9e6', 0.7)).toBe('rgb(191, 233, 230)')
    expect(canvasAt('#bfe9e6', 'bogus', 0.7)).toBe('#bfe9e6')
  })
})

describe('hex6Of: what the saved field can hold', () => {
  it('normalizes the forms a color picker emits to #rrggbb; junk is null', () => {
    expect(hex6Of('#FF00AA')).toBe('#ff00aa')
    expect(hex6Of('#ff00aa80')).toBe('#ff00aa')
    expect(hex6Of('rgba(1, 2, 3, 0.5)')).toBe('#010203')
    expect(hex6Of('rgb(255, 255, 255)')).toBe('#ffffff')
    expect(hex6Of('nope')).toBe(null)
    expect(hex6Of(null)).toBe(null)
  })
})
