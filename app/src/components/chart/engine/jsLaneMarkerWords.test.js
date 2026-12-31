// (2026-12-16, capability K011: "the text set on a marker is not drawn, only its shape") `text: 'CHoCH'` on a diamond drew
// the diamond alone: a marker's text was read only as the NAME of another output. Words that name no output are the words.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import './jsLane/install.js'

const BARS = Array.from({ length: 30 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 101, l: 99, c: 100 + i, v: 1000 + i }))
let Q
beforeAll(async () => { Q = await loadSandbox() })
const markerOf = (outputs, id) => {
  const src = `indicator({ name: 'M', outputs: ${outputs}, compute(bar) { return { m: bar.index % 5 === 0, vol: bar.volume } } })`
  const def = definitionFromScript({ source: src }, runScript(Q, src, { bars: BARS }).meta, { id })
  const v = validateDefinition(def)
  if (v && v.ok === false) throw new Error(`the chart refuses it: ${JSON.stringify(v).slice(0, 300)}`)
  return def.plots.find((p) => p.key === 'm').marker
}

describe('a marker\'s text', () => {
  it('THE FINDING: words that name no output are written on the marker, beside its own shape', () => {
    const m = markerOf(`{ m: { type: 'marker', position: 'above', shape: 'diamond', text: 'CHoCH' }, vol: { type: 'value' } }`, 'u_jsmw00001')
    expect(m).toMatchObject({ shape: 'diamond', text: 'CHoCH' })
    expect(m.textFrom).toBeUndefined()
  })
  it('CONTROL: text naming an output still shows that output\'s value, not the name', () => {
    const m = markerOf(`{ m: { type: 'marker', position: 'above', text: 'vol' }, vol: { type: 'value' } }`, 'u_jsmw00002')
    expect(m.textFrom).toBe('vol')
    expect(m.text).toBeUndefined()
  })
  it('CONTROL: a marker with no text has none, and a character still wins over words', () => {
    expect(markerOf(`{ m: { type: 'marker', position: 'above' }, vol: { type: 'value' } }`, 'u_jsmw00003').text).toBeUndefined()
    expect(markerOf(`{ m: { type: 'marker', position: 'above', char: 'B', text: 'Buy' }, vol: { type: 'value' } }`, 'u_jsmw00004')).toMatchObject({ char: 'B' })
  })
  it('long words are cut at 24 characters, and blank text is no text', () => {
    expect(markerOf(`{ m: { type: 'marker', text: 'a very long piece of marker text indeed' }, vol: { type: 'value' } }`, 'u_jsmw00005').text).toHaveLength(24)
    expect(markerOf(`{ m: { type: 'marker', text: '  ' }, vol: { type: 'value' } }`, 'u_jsmw00006').text).toBeUndefined()
  })
})
