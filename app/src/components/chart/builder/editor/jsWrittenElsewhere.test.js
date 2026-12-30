// (2026-12-30) What the Code tab says to a word from somewhere else, off the REAL sandbox's own refusals, and that every
// form it recommends runs.
import { describe, expect, it } from 'vitest'
import { WORDS } from './jsWrittenElsewhere'
import { nextStepHint } from './jsErrorHint'
import { checkJs } from '../authoring/jsScriptAnswer'
import { declarationNotes, readError } from '../authoring/handEdit'
import { unknownFieldNotes } from './jsUnknownFields'
import { settingNamesOf } from './programText'
import '../../engine/jsLane/install.js'

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10), o: 10, h: 11, l: 9, c: 10 + i / 10, v: 100 }))
const program = (body, head = "outputs: { x: { type: 'line' } },") => `indicator({\n  name: 'P', pane: 'price', ${head}\n  compute(bar) {\n    ${body}\n  },\n})`
const check = (source) => checkJs(source, { bars: BARS, symbol: 'AAPL' })
const hint = async (source) => {
  const r = await check(source)
  expect(r.ok, 'NON-VACUITY: the sandbox takes this program').toBe(false)
  return nextStepHint(readError(r.error), source)
}

describe('a word this lane writes another way', () => {
  it('WE1 a price', async () => {
    expect(await hint(program('return { x: close }'))).toBe("Prices are read from the bar: bar.close. To a helper, give the name: bar.ta.sma('close', 20).")
  })
  it('WE2 a helper by itself, and through ta', async () => {
    expect(await hint(program("return { x: ta.sma('close', 3) }"))).toContain("bar.ta.sma('close', 20)")
    expect(await hint(program("return { x: rsi('close', 3) }"))).toBe('The helpers are on the bar: bar.ta.rsi(...).')
  })
  it('WE3 a setting read by its bare name is named as that setting, before anything else that word could mean', async () => {
    const head = "outputs: { x: {} }, inputs: { length: { type: 'int', default: 3 }, session: { type: 'session', default: '0930-1600' } },"
    expect(await hint(program("return { x: bar.ta.sma('close', length) }", head))).toBe('length is a setting of this program: read it as bar.input.length.')
    expect(await hint(program('return { x: session ? 1 : 0 }', head))).toBe('session is a setting of this program: read it as bar.input.session.')
  })
  it('WE4 the page and the network', async () => {
    expect(await hint(program("fetch('/x'); return { x: 1 }"))).toMatch(/sealed box with no page, network or timers/)
  })
  it('WE5 the member’s own name, misspelled', async () => {
    expect(await hint(program('const average = 1; return { x: avarage }'))).toBe('Did you mean average?')
  })
  it('WE6 a Pine script is called one', async () => {
    expect(await hint("//@version=5\nindicator('My average')\nplot(ta.sma(close, 20))")).toMatch(/^This is Pine Script/)
  })
  it('WE7 ⛔ nothing is said of a word nobody knows, or of another error', async () => {
    expect(await hint(program('return { x: qqqqqqq }'))).toBe('')
    expect(await hint(program("throw new Error('mine')"))).toBe('')
  })
  it.each(Object.entries(WORDS))('WE8 “%s”: the sandbox does not know it, and every form named runs', async (word, [sentence, forms]) => {
    expect(await hint(program(`return { x: ${word} ? 1 : 0 }`))).toBe(sentence)
    for (const form of forms) {
      expect(sentence.includes(form) || word === 'array' || word === 'nz' || word === 'na' || word === 'matrix' || word === 'math' || word === 'console' || word === 'alertcondition' || word === 'last_bar_index', `${word}: “${form}” is in its sentence`).toBe(true)
      const r = await check(program(`const got = ${form}; return { x: 1 }`))
      expect(r.ok, `${form}: ${r.error}`).toBe(true)
    }
  })
})

describe('what runs and draws nothing', () => {
  const notes = async (source) => { const r = await check(source); expect(r.ok, r.error).toBe(true); return declarationNotes(r.meta) }
  it('SN1 a value under a name that is no output, with the output it is near', async () => {
    expect(await notes(program('return { x: 1, ema: 2 }'))).toEqual(["compute returns “ema”, which is not one of its outputs, so it is not drawn. Add it to outputs: ema: { type: 'line' }."])
    expect(await notes(program('return { averge: 1, average: null }', 'outputs: { average: {} },'))).toEqual(['compute returns “averge”, which is not one of its outputs, so it is not drawn. Did you mean “average”?'])
  })
  it('SN2 text where a number belongs', async () => {
    expect(await notes(program('return { x: bar.close.toFixed(2) }'))).toEqual(['Output “x” is returned as text, so it draws nothing. Return a number.'])
  })
  it('SN3 a pane, a position and a shape there is none of', async () => {
    expect(await notes("indicator({ pane: 'below', outputs: { x: { type: 'marker', position: 'belowBar', shape: 'star' } }, compute(bar) { return { x: true } } })")).toEqual([
      "'below' is not a pane there is, so another is used: a pane is 'price' (on the candles) or 'own' (below them).",
      "Output “x”: 'belowBar' is not a position there is, so another is used: a marker's position is 'above', 'below', 'top', 'bottom' or 'value'.",
      "Output “x”: 'star' is not a shape there is, so another is used: a marker's shape is circle, square, arrowUp, arrowDown, triangleUp, triangleDown, diamond, cross, xcross, flag, labelUp or labelDown.",
    ])
  })
  it('SN4 Pine’s overlay', async () => {
    expect(await notes('indicator({ overlay: true, outputs: { x: {} }, compute(bar) { return { x: 1 } } })')).toEqual(["overlay is not used here: write pane: 'price' to draw on the candles."])
  })
  it('SN5 a list answered from compute is refused, an empty one is nothing', async () => {
    expect((await check(program('return [bar.close]'))).error).toMatch(/must return an object of outputs, \{ name: value \}, not a list/)
    expect((await check(program('return bar.isLast ? { x: 1 } : []'))).ok).toBe(true)
  })
  it('SN6 a setting that was never declared', () => {
    expect(unknownFieldNotes(program("return { x: bar.ta.sma('close', bar.input.lenght) }", "outputs: { x: {} }, inputs: { length: { type: 'int', default: 3 } },")))
      .toEqual(['Line 4: This program has no setting called lenght, so bar.input.lenght is always empty. Did you mean bar.input.length?'])
    expect(unknownFieldNotes(program('return { x: bar.input.k }'))).toEqual(['Line 4: This program has no setting called k, so bar.input.k is always empty. Declare it in inputs.'])
    // two one-letter names are one edit apart, and neither is the other misspelled
    expect(unknownFieldNotes(program('return { x: bar.input.k }', "outputs: { x: {} }, inputs: { n: { type: 'int', default: 3 } },")))
      .toEqual(['Line 4: This program has no setting called k, so bar.input.k is always empty. Declare it in inputs.'])
  })
  it('SN7 ⛔ settings built in code are not judged', () => {
    expect(unknownFieldNotes(`const inputs = {}\ninputs['k' + 1] = { type: 'int', default: 1 }\n${program('return { x: bar.input.k1 }', 'outputs: { x: {} }, inputs,')}`)).toEqual([])
  })
  it('SN9 the settings a program declares, however they are written; null where the text cannot say', () => {
    expect(settingNamesOf("indicator({ inputs: { a: { type: 'choice', options: ['x, y', '}'], default: '}' }, 'b c': {}, short, /* one */ d: {},\n // two\n e: {}, }, outputs: { z: {} } })"))
      .toEqual(['a', 'b c', 'short', 'd', 'e'])
    expect(settingNamesOf('indicator({ inputs: {}, outputs: {} })')).toEqual([])
    expect(settingNamesOf("indicator({ outputs: { z: {} } }) // inputs: { no: {} }")).toEqual([])
    for (const s of ['const inputs = {}; indicator({ inputs })', 'indicator({ inputs: { ...more, a: {} } })', "indicator({ inputs: { ['k' + 1]: {} } })", 'indicator({ inputs: { a: {}'])
      expect(settingNamesOf(s), s).toBeNull()
  })
  it('SN8 CONTROL: a program with nothing wrong is told nothing', async () => {
    const source = program('return { x: bar.input.on ? bar.close : null, m: true }', "outputs: { x: {}, m: { type: 'marker', position: 'above', shape: 'flag' } }, inputs: { on: { type: 'bool', default: true } },")
    const r = await check(source)
    expect(r.meta.said).toBeUndefined()
    expect([...declarationNotes(r.meta), ...unknownFieldNotes(source)]).toEqual([])
  })
})
