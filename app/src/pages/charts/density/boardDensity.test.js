import { describe, it, expect } from 'vitest'
import {
  SETTINGS, PRESETS, DEFAULT_DENSITY, resolveDensity, densityDiff, mergeDensity,
  densityAttrs, gapFor, GAP_PX, presetValues, matchPreset,
  savedLooksOf, saveLook, deleteLook, matchSavedLook, MAX_SAVED_LOOKS, widgetDensityAttrs,
} from './boardDensity'
import { MARGIN_Y, computeRowHeight, gridHeightFor, FIXED_ROWS, BODY_PAD } from '../rowHeight'
import { railPaneWidth } from '../widgets/railPaneWidth'

describe('Your looks (saved in the charts_density preference)', () => {
  it('saving keeps the board look, and a later look change keeps the saved looks', () => {
    const stored = { rows: 'dense' }
    const afterSave = saveLook('Scalping', { ...DEFAULT_DENSITY, rows: 'dense', text: 'small' }, 'l1')(stored)
    expect(afterSave).toEqual({ rows: 'dense', looks: [{ id: 'l1', name: 'Scalping', values: { rows: 'dense', text: 'small' } }] })
    expect(resolveDensity(afterSave)).toEqual({ ...DEFAULT_DENSITY, rows: 'dense' })   // `looks` never reaches the board
    const afterPick = mergeDensity({ rows: 'compact' })(JSON.stringify(afterSave))
    expect(afterPick.rows).toBe('compact')
    expect(savedLooksOf(afterPick).map(l => l.name)).toEqual(['Scalping'])
  })
  it('the same name replaces; delete removes; junk is dropped; capped', () => {
    let s = saveLook('A', DEFAULT_DENSITY, 'a')({})
    s = saveLook('a', { ...DEFAULT_DENSITY, rows: 'dense' }, 'b')(s)
    expect(savedLooksOf(s)).toEqual([{ id: 'a', name: 'a', values: { rows: 'dense' } }])
    expect(savedLooksOf(deleteLook('a')(s))).toEqual([])
    expect(savedLooksOf({ looks: [null, { id: 1 }, { id: 'x', name: '  ' }, { id: 'y', name: 'Y', values: { rows: 'huge' } }] }))
      .toEqual([{ id: 'y', name: 'Y', values: {} }])
    const many = { looks: Array.from({ length: 12 }, (_, i) => ({ id: `i${i}`, name: `L${i}`, values: {} })) }
    expect(savedLooksOf(many)).toHaveLength(MAX_SAVED_LOOKS)
    expect(matchSavedLook({ ...DEFAULT_DENSITY, rows: 'dense' }, savedLooksOf(s))).toBe('a')
  })
})

describe('setting names are stamped in lower case (React warned on data-dn-chartTools etc.)', () => {
  it('board and widget attributes', () => {
    expect(densityAttrs({ ...DEFAULT_DENSITY, chartTools: 'hover', headerIcon: 'hidden' }))
      .toEqual({ 'data-dn-charttools': 'hover', 'data-dn-headericon': 'hidden' })
    expect(widgetDensityAttrs({ headerIcon: 'hidden' })).toEqual({ 'data-dn-headericon': 'hidden' })
  })
})

describe('the library rail decides on the width drawn on screen', () => {
  it('a body zoomed by Small text does not read wider than it is', () => {
    expect(railPaneWidth({ clientWidth: 537, currentCSSZoom: 0.9 })).toBeCloseTo(483.3, 1)
    expect(railPaneWidth({ clientWidth: 500 })).toBe(500)
    expect(railPaneWidth(null)).toBe(0)
  })
})

describe('board density', () => {
  it('standard stamps nothing on the board (production look unchanged)', () => {
    expect(densityAttrs(DEFAULT_DENSITY)).toEqual({})
    expect(densityAttrs(resolveDensity(undefined))).toEqual({})
    // control: a changed setting DOES stamp, so the empty answer above is not vacuous
    expect(densityAttrs({ ...DEFAULT_DENSITY, footer: 'hidden' })).toEqual({ 'data-dn-footer': 'hidden' })
  })

  it('resolves junk, unknown settings and unknown values to standard, never throws', () => {
    for (const bad of [null, '', '{', '[]', 42, { header: 'huge', nope: 'x' }, JSON.stringify({ rows: 7 })]) {
      expect(resolveDensity(bad)).toEqual(DEFAULT_DENSITY)
    }
    expect(resolveDensity('{"rows":"dense"}').rows).toBe('dense')
    expect(resolveDensity({ rows: 'dense' }).rows).toBe('dense')
  })

  it('stores only what differs from standard', () => {
    expect(densityDiff(DEFAULT_DENSITY)).toEqual({})
    expect(densityDiff({ ...DEFAULT_DENSITY, gap: 'tight' })).toEqual({ gap: 'tight' })
  })

  it('a single pick merges over what is stored (another tab’s pick survives)', () => {
    const stored = { footer: 'hidden' }
    expect(mergeDensity({ rows: 'dense' })(stored)).toEqual({ footer: 'hidden', rows: 'dense' })
    expect(mergeDensity({ footer: 'standard' })(stored)).toEqual({})
    expect(mergeDensity({ footer: 'bogus' })(stored)).toEqual({ footer: 'hidden' })
  })

  it('every preset is valid, distinct, and recognised back', () => {
    const seen = new Set()
    for (const p of PRESETS) {
      for (const [k, v] of Object.entries(p.values)) {
        const s = SETTINGS.find(x => x.id === k)
        expect(s, `${p.id}.${k}`).toBeTruthy()
        expect(s.options.map(o => o[0])).toContain(v)
      }
      const vals = presetValues(p.id)
      const sig = JSON.stringify(vals)
      expect(seen.has(sig), `${p.id} duplicates another preset`).toBe(false)
      seen.add(sig)
      expect(matchPreset(vals)).toBe(p.id)
    }
    expect(matchPreset({ ...DEFAULT_DENSITY, rows: 'dense' })).toBe(null)
  })

  it('standard gap IS the board margin; merged stays flush', () => {
    expect(GAP_PX.standard).toBe(MARGIN_Y)
    expect(gapFor(DEFAULT_DENSITY, false)).toBe(MARGIN_Y)
    expect(gapFor({ ...DEFAULT_DENSITY, gap: 'roomy' }, true)).toBe(0)
  })

  it('every gap still fills the body exactly (viewport-lock fit)', () => {
    for (const g of Object.values(GAP_PX)) {
      const body = 917
      const rh = computeRowHeight(body, false, g)
      expect(gridHeightFor(rh, g, FIXED_ROWS) + BODY_PAD * 2).toBeCloseTo(body, 6)
    }
  })
})
