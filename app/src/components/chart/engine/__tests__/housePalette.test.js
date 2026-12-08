// ⭐⭐ VISUAL STEP 5 (2026-12-08): THE THEME-AWARE HOUSE PALETTE. A house slot colour is drawn in the variant of itself
// that clears 3:1 against the canvas it is on; every other colour is drawn as written.
import { describe, it, expect } from 'vitest'
import { HOUSE_SLOTS, HOUSE_MIN_CONTRAST, houseColourOn, isHouseColour } from '../housePalette'
import { LINE_COLORS } from '../../builder/authoring/applyPatch'
import { IND_TOKENS } from '../../designTokens'
import { contrastRatio, rgbToOklab, parseHex } from '../oklab'
import { withThemeColour, houseDocument } from '../pool'

const SURFACES = Object.fromEntries(Object.entries(IND_TOKENS).map(([k, v]) => [k, v.surface]))

describe('step 5: the house palette', () => {
  it('its slots are the builder\'s own line colours, in order', () => {
    expect([...HOUSE_SLOTS].map((c) => c.toLowerCase())).toEqual(LINE_COLORS.map((c) => c.toLowerCase()))
  })
  it('every slot clears the contrast floor on every preset\'s canvas', () => {
    for (const [preset, surface] of Object.entries(SURFACES)) {
      for (const slot of HOUSE_SLOTS) {
        expect(contrastRatio(houseColourOn(slot, surface), surface), `${slot} on ${preset}`).toBeGreaterThanOrEqual(HOUSE_MIN_CONTRAST)
      }
    }
  })
  it('a slot that already reads is unchanged (the dark canvases draw the house colours as they are)', () => {
    for (const slot of HOUSE_SLOTS) expect(houseColourOn(slot, '#131722')).toBe(slot.toLowerCase())
  })
  it('on white a pastel slot is darkened, its hue kept', () => {
    const g = houseColourOn('#4ade80', '#ffffff')
    expect(g).not.toBe('#4ade80')
    const a = rgbToOklab(parseHex('#4ade80'))
    const b = rgbToOklab(parseHex(g))
    expect(b.L).toBeLessThan(a.L)
    expect(Math.atan2(b.b, b.a)).toBeCloseTo(Math.atan2(a.b, a.a), 1)
  })
  it('⛔ a colour that is not a house slot is drawn as written, however faint', () => {
    expect(houseColourOn('#eeeeee', '#ffffff')).toBe('#eeeeee')
    expect(isHouseColour('#EEEEEE')).toBe(false)
  })
})

describe('step 5: the pool draws a house document theme-aware, an import as written', () => {
  const plot = { key: 'a', style: 'line', color: '#4ade80' }
  const light = { fg: '#131722', bg: '#ffffff' }
  it('a house document on a light canvas', () => {
    expect(withThemeColour(plot, light, true).color).toBe(houseColourOn('#4ade80', '#ffffff'))
  })
  it('an imported document keeps the script\'s colour', () => {
    expect(withThemeColour(plot, light, false).color).toBe('#4ade80')
    expect(houseDocument({ meta: { recurrenceOrigin: 'pine' } })).toBe(false)
    expect(houseDocument({ meta: {} })).toBe(true)
  })
})
