// ⭐⭐ VISUAL STEP 6 (2026-12-08): STYLE PRESETS BY PLAIN WORDS. A sentence names a look; the look is a pure map to
// `set_style` ops over the visible number lines; `set_style_preset` applies it through the one restyling op.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch } from './index'
import { validatePatchShape } from './patchValidate'
import { STYLE_PRESETS, STYLE_PRESET_NAMES, presetFromWords, presetOps, restyleFromWords } from './stylePresets'
import { contrastRatio } from '../../engine/oklab'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const env = (rev, ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: rev, ops, assumptions: [] })
const GATE = { tf: 'D', symbol: 'AAPL' }
// ⭐ (house palette, step 5) a created line's colour and width live in its inputs (`$fastColor`): the look a member
// sees is the input's default, so that is what a preset must have changed
const shown = (def, plot, field) => {
  const v = plot[field]
  if (typeof v !== 'string' || !v.startsWith('$')) return v
  const input = (def.inputs || []).find((i) => i.key === v.slice(1))
  return input ? input.default : undefined
}
const create = { op: 'create', name: 'Three averages', placement: 'price', outputs: [
  { key: 'fast', label: 'EMA 10', tree: P('ema(close, 10)') },
  { key: 'mid', label: 'EMA 30', tree: P('ema(close, 30)') },
  { key: 'slow', label: 'SMA 100', tree: P('sma(close, 100)') },
  { key: 'up', label: 'Above', tree: P('close > ema(close, 30)') }] }

describe('step 6: words to a look', () => {
  it.each([
    ['make it neon', 'neon'], ['Make this print friendly', 'print'], ['black and white please', 'print'],
    ['colour-blind safe colours', 'colourblind'], ['I am colorblind', 'colourblind'], ['give it a matrix terminal look', 'terminal'],
    ['keep it minimal', 'minimal'], ['clean and simple', 'minimal'],
  ])('"%s" is %s', (text, preset) => expect(presetFromWords(text)).toBe(preset))
  it('⛔ no look named, or two named at once, is no look (never a guess)', () => {
    expect(presetFromWords('make the line thicker')).toBe(null)
    expect(presetFromWords('neon but minimal')).toBe(null)
    expect(presetFromWords('reprint')).toBe(null)
  })
})

describe('step 6: a look is a pure map to set_style ops', () => {
  it('one op per line, palette and dash taken in line order', () => {
    const ops = presetOps('print', [{ key: 'a' }, { key: 'b' }, { key: 'h', histogram: true }])
    expect(ops).toEqual([
      { op: 'set_style', output: 'a', color: '#000000', width: 2, lineStyle: 'solid', glow: false },
      { op: 'set_style', output: 'b', color: '#444444', width: 2, lineStyle: 'dashed', glow: false },
      { op: 'set_style', output: 'h', color: '#000000', width: 2, glow: false },
    ])
    expect(restyleFromWords('neon please', [{ key: 'a' }]).ops[0].color).toBe(STYLE_PRESETS.neon.palette[0])
  })
  it('the colour-blind look is Okabe-Ito and the neon look reads on the dark canvas', () => {
    expect(STYLE_PRESETS.colourblind.palette.slice(0, 3)).toEqual(['#E69F00', '#56B4E9', '#009E73'])
    for (const c of STYLE_PRESETS.neon.palette) expect(contrastRatio(c, '#131722')).toBeGreaterThanOrEqual(3)
  })
})

describe('step 6: set_style_preset restyles the visible lines only', () => {
  it.each(STYLE_PRESET_NAMES)('%s', (preset) => {
    const ops = [create, { op: 'set_style_preset', preset }]
    expect(validatePatchShape(env(0, ops)).ok).toBe(true)
    const r = applyPatch(null, env(0, ops), { gateCtx: GATE })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    const d = r.definition
    const by = Object.fromEntries(d.plots.map((p) => [p.key, p]))
    const look = STYLE_PRESETS[preset]
    expect(['fast', 'mid', 'slow'].map((k) => shown(d, by[k], 'color'))).toEqual(look.palette.slice(0, 3))
    expect(shown(d, by.fast, 'width')).toBe(look.width)
    expect(shown(d, by.up, 'color')).not.toBe(look.palette[3])
  })
  it('⛔ an unknown look is refused by the shape', () => {
    expect(validatePatchShape(env(0, [create, { op: 'set_style_preset', preset: 'vaporwave' }])).ok).toBe(false)
  })
})
