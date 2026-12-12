// (2026-12-12, lane V) A JavaScript indicator's text with no colour reads on what is under it, in a dark and a light
// chart; a Pine script's keeps TradingView's default (`objectDefaults.js`, witnessed by captures).
import { describe, it, expect } from 'vitest'
import { toRenderState } from '../objectRenderState.js'
import { contrastRatio } from '../oklab.js'
import { backdrop, drawnTexts, READABLE } from '../objectTextContrast.js'
import { scriptObjectsPayload } from '../jsLane/scriptDrawings.js'
import { CHART_DEFAULTS, CHART_LIGHT_DEFAULT } from '../../chartDefaults'
import { chartThemeOf } from '../objectTheme.js'
import { DEFAULT_THEME } from '../../builder/doorVerify/doorVerifyDrawings.js'
import { runtimeObjectsOf, withRuntimeObjects } from '../runtime/runtimeObjects.js'

const DARK = chartThemeOf(CHART_DEFAULTS)
const LIGHT = chartThemeOf({ ...CHART_DEFAULTS, ...CHART_LIGHT_DEFAULT })
const bars = [1, 2, 3].map((i) => ({ t: 86400 * i, o: 1, h: 2, l: 0.5, c: 1, v: 1 }))
const tableOf = (bg, cell = {}) => [{ id: 't', kind: 'table', born: 2, at: 2,
  props: { position: 'top_right', ...(bg ? { bgcolor: bg } : {}) },
  cells: [{ row: 0, col: 0, props: { text: 'Entry', ...cell } }] }]
/** the binder's own call for a run that drew objects */
const drawJs = (drawings, theme) => {
  const p = runtimeObjectsOf(withRuntimeObjects({}, scriptObjectsPayload(drawings, { barCount: 3, forming: false })))
  return toRenderState(p.live, { bars, tf: 'D', theme, pineVersion: p.pineVersion, readableText: p.readableText })
}

describe('a JavaScript indicator text with no colour', () => {
  for (const [name, theme] of [['dark', DARK], ['light', LIGHT], ['gradient', { fg: '#D1D4DC', bg: null }]]) {
    for (const bg of [null, '#1E222D', '#131722CC', '#FFFFFF', '#FFEB3B', '#2962FF']) {
      it(`reads on ${bg || 'the chart'} in a ${name} chart`, () => {
        const cell = drawJs(tableOf(bg), theme).tables[0].cells[0]
        expect(contrastRatio(cell.text_color, backdrop([bg], theme))).toBeGreaterThanOrEqual(READABLE)
      })
    }
  }
  it('a cell background is what its text sits on, over the table', () => {
    const cell = drawJs(tableOf('#1E222D', { bgcolor: '#FFEB3B' }), DARK).tables[0].cells[0]
    expect(contrastRatio(cell.text_color, '#FFEB3B')).toBeGreaterThanOrEqual(READABLE)
  })
  it('a label and a box text too', () => {
    const st = drawJs([
      { id: 'a', kind: 'label', born: 2, at: 2, props: { x: 1, y: 1, text: 'A', color: '#FFEB3B' } },
      { id: 'b', kind: 'label', born: 2, at: 2, props: { x: 1, y: 1, text: 'B', style: 'none' } },
      { id: 'c', kind: 'box', born: 2, at: 2, props: { left: 0, right: 1, top: 2, bottom: 1, text: 'C' } },
    ], LIGHT)
    const texts = drawnTexts(st, LIGHT)
    expect(texts.map((t) => t.text)).toEqual(['A', 'B', 'C'])
    for (const t of texts) expect(contrastRatio(t.color, t.bg), t.text).toBeGreaterThanOrEqual(READABLE)
  })
  it('a colour the script named is never changed', () => {
    const cell = drawJs(tableOf('#1E222D', { text_color: '#363A45' }), DARK).tables[0].cells[0]
    expect(cell.text_color).toBe('#363A45')
  })
})

describe('a Pine script', () => {
  it('keeps the default TradingView draws, in every version', () => {
    const live = [{ id: 1, family: 'table', createdBar: 0, props: { bgcolor: '#1E222D' },
      cells: [{ row: 0, col: 0, props: { text: 'x' } }] }]
    for (const pineVersion of [4, 5, 6, undefined]) {
      const st = toRenderState(live, { bars, tf: 'D', theme: DARK, pineVersion })
      expect(st.tables[0].cells[0].text_color).toBe('#363A45')
      expect(drawnTexts(st, DARK)).toEqual([{ kind: 'cell', text: 'x', color: '#363A45', bg: '#1E222D' }])
    }
  })
})

it('the theme a script is judged on is the one a member starts with', () => {
  expect(DEFAULT_THEME).toEqual({ fg: CHART_DEFAULTS.textColor, bg: CHART_DEFAULTS.background })
})
