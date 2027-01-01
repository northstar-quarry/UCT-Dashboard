// The parts list of a program (`programParts.js`): what it holds, by the names a member sees, never the request's words.
import { describe, it, expect } from 'vitest'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import { definitionFromScript } from '../authoring/jsScriptAnswer'
import { programParts, partsShown, messageAbout, PARTS_MAX, PARTS_MIN } from './programParts'

const BARS = Array.from({ length: 40 }, (_, i) => ({ time: 1700000000 + i * 86400, open: 100 + i, high: 103 + i, low: 98 + i, close: 101 + i, volume: 1e6 }))
const built = async (source) => definitionFromScript({ source, name: 'Test' }, runScript(await loadSandbox(), source, { bars: BARS, data: {} }).meta)
const program = (outputs, body) => `// bar.box( in a comment is not a part\nindicator({ name: 'Test', pane: 'price', inputs: {}, outputs: ${outputs},
  compute(bar) { ${body} } })`
const DASH = program(`{ fast: { type: 'line', label: 'Fast EMA' }, buy: { type: 'marker', label: 'Buy' }, dot: { type: 'value', label: 'Close' } }`,
  `const note = 'bar.label('
   if (bar.isLast) bar.rows('t', null, [['Close', bar.close, 'price']])
   return { fast: bar.close, buy: false, dot: bar.close, alerts: { up: 'x' } }`)

describe('what a program holds', () => {
  it('names each drawn output, its table and its messages, and nothing else', async () => {
    expect(programParts(await built(DASH))).toEqual(['Fast EMA', 'Buy', 'Table', 'Alert messages'])
  })
  it('names the drawings it makes itself', async () => {
    const src = program(`{ mid: { type: 'line', label: 'Middle' } }`, `if (bar.isLast) {
      bar.line('a', 1, 100, 5, 104, {}); bar.box('b', 1, 104, 5, 100, {}); bar.label('c', 5, 104, 'hi'); bar.table('d', null, [['x']]) }
      return { mid: bar.close }`)
    expect(programParts(await built(src))).toEqual(['Middle', 'Table', 'Drawn lines', 'Boxes', 'Labels'])
  })
  it('is for programs only', () => {
    expect(programParts(null)).toEqual([])
    expect(programParts({ compute: { kind: 'ast' }, plots: [{ key: 'a', label: 'A' }] })).toEqual([])
  })
})

describe('what is listed', () => {
  const lines = (n) => program(`{ ${Array.from({ length: n }, (_, i) => `l${i}: { type: 'line', label: 'Line number ${i + 1}' }`).join(', ')} }`,
    `return { ${Array.from({ length: n }, (_, i) => `l${i}: bar.close`).join(', ')} }`)
  it('needs enough parts to be a list', async () => {
    expect(partsShown(await built(lines(PARTS_MIN - 1)))).toBe(null)
    expect(partsShown(await built(lines(PARTS_MIN))).shown).toHaveLength(PARTS_MIN)
  })
  it('counts the rest of a long one, and never leaves out just one', async () => {
    expect(partsShown(await built(lines(PARTS_MAX + 1)))).toMatchObject({ more: 0 })
    const long = partsShown(await built(lines(PARTS_MAX + 3)))
    expect(long.shown).toHaveLength(PARTS_MAX)
    expect(long.more).toBe(3)
  })
})

describe('a part, tapped', () => {
  it('starts a message about it, and another tap changes which', () => {
    expect(messageAbout('Fast EMA')).toBe('Change Fast EMA: ')
    expect(messageAbout('Buy', 'Change Fast EMA: ')).toBe('Change Buy: ')
  })
  it('keeps what the member has already written', () => {
    expect(messageAbout('Buy', 'make this green:')).toBe('make this green: Buy ')
    expect(messageAbout('Buy', 'Change Fast EMA: to blue and')).toBe('Change Fast EMA: to blue and Buy ')
  })
})
