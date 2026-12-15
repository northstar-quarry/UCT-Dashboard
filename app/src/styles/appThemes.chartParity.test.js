// Every UCT Chart Theme is also an app theme (owner 2026-12-14). appThemes.js builds those
// app themes from CHART_THEME_SWATCHES, a compact copy of the chart catalog (so the always-
// loaded bundle does not carry the whole chart catalog). This test keeps the copy honest.
import { describe, expect, it } from 'vitest'
import { CHART_THEMES, THEME_FAMILIES } from '../components/chart/chartThemes'
import { APP_THEMES, APP_THEME_BY_ID, APP_THEME_FAMILIES, CHART_IDS_COVERED, CHART_THEME_SWATCHES } from './appThemes'

const isHex6 = (c) => /^#[0-9a-f]{6}$/i.test(c || '')

describe('app themes ⇄ UCT Chart Themes', () => {
  it('every chart theme has an app theme (hand-tuned, a basic, or built from it)', () => {
    const missing = CHART_THEMES.filter(ct => !CHART_IDS_COVERED.has(ct.id) && !APP_THEME_BY_ID[ct.id]).map(ct => ct.id)
    expect(missing).toEqual([])
  })

  it('the swatch copy matches the chart catalog exactly (name, family, canvas, text, accent)', () => {
    const byId = Object.fromEntries(CHART_THEMES.map(t => [t.id, t]))
    for (const [id, name, family, canvas, text, accent] of CHART_THEME_SWATCHES) {
      const ct = byId[id]
      expect(ct, id).toBeTruthy()
      expect([name, family, text], id).toEqual([ct.name, ct.family, ct.text])
      expect(canvas, id).toEqual(ct.bgGradient ? [ct.bgGradient.top, ct.bgGradient.bottom] : ct.bg)
      expect(accent, id).toBe([ct.ma?.[0], ct.up].find(isHex6))
    }
  })

  it('the swatch copy is exactly the chart themes the hand-tuned list lacks', () => {
    const handTuned = new Set(APP_THEMES.filter(t => !t.fromChart).map(t => t.id))
    const want = CHART_THEMES.filter(ct => !CHART_IDS_COVERED.has(ct.id) && !handTuned.has(ct.id)).map(ct => ct.id)
    expect(CHART_THEME_SWATCHES.map(r => r[0])).toEqual(want)
  })

  it('the picker pills are the chart gallery families', () => {
    expect(APP_THEME_FAMILIES).toEqual(THEME_FAMILIES)
  })
})
