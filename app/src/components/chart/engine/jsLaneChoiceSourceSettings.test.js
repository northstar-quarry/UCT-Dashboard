// ⭐⭐ (2026-12-13) A JAVASCRIPT INDICATOR'S CHOICE AND SOURCE SETTINGS.
//
// The proven-translation trial (census11 translate-run2: 34 of 96 scripts) and members' asks ("SMA or EMA", "a mode",
// "which price") needed a setting the member PICKS from a list. Until now a JavaScript program could only hard-code one
// arm: the panel held int / float / bool / colour / ticker. Held here:
//   * `{ type: 'choice', options, default }` is stored as the panel's list (an `enum` of its own texts) and the run reads
//     the member's pick: at 'SMA' the line equals the formula lane's sma, at the default 'EMA' its ema;
//   * `{ type: 'source', default: 'close' }` is stored as the list of series a run reads by name (never another
//     indicator's plot), and at 'hl2' the line equals the ema of hl2;
//   * a stored value outside the list (an old or hand-edited setting) runs at the default, never as an unknown series;
//   * a declaration the panel cannot hold is refused by name (a default outside its options, one option, a bad source).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeFor, columnErrors } from './nativeRegistry'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript, storedInputOf, SOURCE_OPTIONS } from '../builder/authoring/jsScriptAnswer.js'
import './jsLane/install.js'

const FX = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/ast/p5_cross_context_parity.json'), 'utf8'))
const CTX = () => ({ tf: FX.tf, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null })
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const differ = (a, b) => a.some((v, i) => v !== null && b[i] !== null && Math.abs(v - b[i]) > 1e-9)

const MA = `indicator({
  name: 'Pick an average', pane: 'price',
  inputs: {
    len: { type: 'int', default: 20, min: 2, max: 500, label: 'Length' },
    kind: { type: 'choice', options: ['SMA', 'EMA', 'WMA'], default: 'EMA', label: 'MA type' },
    src: { type: 'source', default: 'close', label: 'Source' },
  },
  outputs: { ma: { type: 'line', label: 'MA', color: '#2962ff' } },
  compute(bar) {
    const k = bar.input.kind, s = bar.input.src, n = bar.input.len
    return { ma: k === 'SMA' ? bar.ta.sma(s, n) : k === 'WMA' ? bar.ta.wma(s, n) : bar.ta.ema(s, n) }
  },
})`
// the same line with one arm hard-coded: the reference each pick must equal
const ONE = (fn, src) => `indicator({ name: 'ref', pane: 'price', inputs: {}, outputs: { ma: { type: 'line' } },
  compute(bar) { return { ma: bar.ta.${fn}('${src}', 20) } } })`

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

async function stored(source, id) {
  const ok = await checkJs(source, { bars: FX.bars })
  expect(ok).toMatchObject({ ok: true })
  return definitionFromScript({ source }, ok.meta, { id })
}

describe('choice and source settings of a JavaScript indicator', () => {
  it('⭐⭐ the stored document holds a list for each, and validates', async () => {
    const d = await stored(MA, 'u_pick_ma')
    const by = Object.fromEntries(d.inputs.map((i) => [i.key, i]))
    expect(by.kind).toEqual({ key: 'kind', label: 'MA type', type: 'enum', default: 'EMA',
      options: [['SMA', 'SMA'], ['EMA', 'EMA'], ['WMA', 'WMA']] })
    expect(by.src).toMatchObject({ key: 'src', label: 'Source', type: 'enum', default: 'close' })
    expect(by.src.options.map(([v]) => v)).toEqual(SOURCE_OPTIONS.map(([v]) => v))
    expect(by.len).toEqual({ key: 'len', label: 'Length', type: 'int', default: 20, min: 2, max: 500 })   // CONTROL: as before
    expect(validateDefinition(d).errors || []).toEqual([])
  })

  it('⭐⭐ the run reads the MEMBER\'S pick: each choice equals that average, each source that series', async () => {
    const d = await stored(MA, 'u_pick_ma')
    const at = (inputs) => { const c = computeFor(d, FX.bars, inputs, CTX()); expect(columnErrors(c)).toEqual({}); return vals(c.ma) }
    const ref = async (fn, src) => vals(computeFor(await stored(ONE(fn, src), `u_ref_${fn}_${src}`), FX.bars, {}, CTX()).ma)
    const dflt = at({})
    expect(dflt).toEqual(await ref('ema', 'close'))
    expect(at({ kind: 'SMA' })).toEqual(await ref('sma', 'close'))
    expect(at({ kind: 'WMA', src: 'hl2' })).toEqual(await ref('wma', 'hl2'))
    expect(differ(at({ kind: 'SMA' }), dflt)).toBe(true)           // the setting moved the answer
  })

  it('⭐ a stored value outside the list runs at the default, never as an unknown series', async () => {
    const d = await stored(MA, 'u_pick_ma')
    const base = vals(computeFor(d, FX.bars, {}, CTX()).ma)
    const odd = computeFor(d, FX.bars, { kind: 'HMA', src: 'u_other.plot' }, CTX())
    expect(columnErrors(odd)).toEqual({})
    expect(vals(odd.ma)).toEqual(base)
  })

  it('⛔ a declaration the panel cannot hold is refused by name', async () => {
    const bad = (inputs) => MA.replace(/inputs: \{[\s\S]*?\n {2}\},/, `inputs: { ${inputs} },`)
    const outside = await checkJs(bad("kind: { type: 'choice', options: ['SMA', 'EMA'], default: 'HMA' }, len: { type: 'int', default: 20 }, src: { type: 'source', default: 'close' }"), { bars: FX.bars })
    expect(outside.ok).toBe(false)
    expect(String(outside.error)).toMatch(/inputs\.kind: its default must be one of its options/)
    const single = await checkJs(bad("kind: { type: 'choice', options: ['EMA'], default: 'EMA' }, len: { type: 'int', default: 20 }, src: { type: 'source', default: 'close' }"), { bars: FX.bars })
    expect(String(single.error)).toMatch(/inputs\.kind: a choice setting needs options/)
    const src = await checkJs(bad("kind: { type: 'choice', options: ['SMA', 'EMA'], default: 'EMA' }, len: { type: 'int', default: 20 }, src: { type: 'source', default: 'typical' }"), { bars: FX.bars })
    expect(String(src.error)).toMatch(/inputs\.src: a source setting's default is one of/)
  })

  it('CONTROL: storedInputOf keeps the old kinds and refuses what the list cannot hold', () => {
    expect(storedInputOf('k', { type: 'choice', options: ['A', 'B'], default: 'C' })).toBe(null)
    expect(storedInputOf('s', { type: 'source', default: 'u_x.plot' })).toBe(null)
    expect(storedInputOf('n', { type: 'int', default: 5 })).toEqual({ key: 'n', label: 'n', type: 'int', default: 5 })
  })
})

// (2026-12-13) Pine's plot.style_circles: a line drawn as a dot on each bar (the translation trial: "UCT has no circles
// line style", so SARs were drawn joined)
const DOTS = `indicator({ name: 'Dots', pane: 'price', inputs: {},
  outputs: { sar: { type: 'line', label: 'SAR', color: '#2962ff', style: 'circles' }, l: { type: 'line', style: 'dotted' } },
  compute(bar) { return { sar: bar.low, l: bar.high } } })`

describe('a line drawn as circles', () => {
  it('⭐ is the chart\'s glyph-less markers plot (a plotted value, a dot per bar); dotted stays a line', async () => {
    const d = await stored(DOTS, 'u_dots')
    const sar = d.plots.find((p) => p.key === 'sar'), l = d.plots.find((p) => p.key === 'l')
    expect(sar).toMatchObject({ key: 'sar', style: 'markers', color: '#2962ff' })
    expect(sar.marker).toBeUndefined()
    expect(l).toMatchObject({ style: 'line', lineStyle: 'dotted' })
    expect(validateDefinition(d).errors || []).toEqual([])
    const c = computeFor(d, FX.bars, {}, CTX())
    expect(columnErrors(c)).toEqual({})
    expect(vals(c.sar)).toEqual(FX.bars.map((b) => b.l ?? b.low))
  })
})

// ⭐⭐ (2026-12-16, capability set K025 / K026: "Parabolic SAR dots coloured by trend" was drawn as a solid line) DOTS COLOURED
// BAR BY BAR ARE STILL DOTS: the dot plot's points carry their own colour like any line's.
const COLOURED_DOTS = `indicator({ name: 'Dots by trend', pane: 'price', inputs: {},
  outputs: { sar: { type: 'line', label: 'SAR', color: '#26a69a', style: 'circles', barColor: true } },
  compute(bar) { return { sar: { value: bar.low, color: bar.close >= bar.open ? '#26a69a' : '#ef5350' } } } })`

describe('a line drawn as circles and coloured bar by bar', () => {
  it('⭐ is the dot plot with a colour column, never a joined line', async () => {
    const d = await stored(COLOURED_DOTS, 'u_dotscol')
    const sar = d.plots.find((p) => p.key === 'sar')
    expect(sar).toMatchObject({ key: 'sar', style: 'markers', colorMode: 'column:sar__color' })
    expect(sar.marker).toBeUndefined(); expect(sar.lineStyle).toBeUndefined()
    expect(validateDefinition(d).errors || []).toEqual([])
    const c = computeFor(d, FX.bars, {}, CTX())
    expect(columnErrors(c)).toEqual({})
    expect(vals(c.sar)).toEqual(FX.bars.map((b) => b.l ?? b.low))
  })
})

// (2026-12-13) Pine's input.session + time(timeframe.period, session, tz): a session window the member sets
const SESS = `indicator({ name: 'In window', pane: 'own',
  inputs: { sess: { type: 'session', default: '0930-1000', label: 'Window' } },
  outputs: { inW: { type: 'line' }, night: { type: 'line' }, utc: { type: 'line' } },
  compute(bar) {
    const b = (x) => x === null ? null : (x ? 1 : 0)
    return { inW: b(bar.inSession(bar.input.sess)), night: b(bar.inSession('1800-0200')), utc: b(bar.inSession('1430-1500', 'UTC')) }
  } })`
const FIVE = []
for (const day of ['2025-12-01', '2025-12-02']) {               // EST (UTC-5): 09:30 New York is 14:30 UTC
  for (let k = 0; k < 288; k += 1) FIVE.push({ t: Date.parse(`${day}T00:00:00Z`) / 1000 + k * 300, o: 1, h: 1, l: 1, c: 1, v: 1 })
}
const nyMinute = (sec) => { const d = new Date(sec * 1000 - 5 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes() }

describe('a session window', () => {
  it('⭐⭐ in New York, past midnight, and in UTC; the setting moves it; stored as a session', async () => {
    const d = await stored(SESS, 'u_sess')
    expect(d.inputs.find((i) => i.key === 'sess')).toMatchObject({ key: 'sess', label: 'Window', type: 'string', default: '0930-1000',
      pattern: '^\\d{4}-\\d{4}(?::[1-7]{1,7})?$' })
    expect(validateDefinition(d).errors || []).toEqual([])
    const ctx = { tf: '5', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null }
    const run = (inputs) => { const c = computeFor(d, FIVE, inputs, ctx); expect(columnErrors(c)).toEqual({}); return c }
    const c = run({})
    const m = FIVE.map((b) => nyMinute(b.t))
    expect(vals(c.inW)).toEqual(m.map((x) => (x >= 570 && x < 600 ? 1 : 0)))
    expect(vals(c.night)).toEqual(m.map((x) => (x >= 1080 || x < 120 ? 1 : 0)))
    expect(vals(c.utc)).toEqual(vals(c.inW))                    // 14:30-15:00 UTC is 09:30-10:00 New York in December
    expect(vals(run({ sess: '1500-1600' }).inW)).toEqual(m.map((x) => (x >= 900 && x < 960 ? 1 : 0)))
    expect(vals(run({ sess: 'lunch' }).inW)).toEqual(vals(c.inW))   // a bad stored value runs at the default
  })

  it('⛔ a zone it cannot place is refused by name, never guessed', async () => {
    const bad = await checkJs(SESS.replace("'UTC'", "'Europe/London'"), { bars: FX.bars })
    expect(bad.ok).toBe(false)
    expect(String(bad.error)).toMatch(/the zone is New York \(the default\) or UTC/)
  })
})

// (2026-12-13, dev set A: 3 of 150) an output the script did not name is listed in settings under words, never its raw id
const GUIDES = `indicator({ name: 'Guides', pane: 'own',
  inputs: { th: { type: 'float', default: 95, label: 'Highlight above' } },
  outputs: { pr: { type: 'line' }, lvl: { type: 'hline', price: 'th' }, obLine: { type: 'hline', price: 70 },
    rsiAvg_line: { type: 'line', label: 'RSI average' } },
  compute(bar) { return { pr: bar.close, rsiAvg_line: bar.close } } })`

describe('an output with no name', () => {
  it("⭐ is named for a member: a setting's level by the setting, a fixed level by its price, else its key in words", async () => {
    const d = await stored(GUIDES, 'u_guides')
    const by = Object.fromEntries(d.plots.map((p) => [p.key, p.label]))
    expect(by).toMatchObject({ lvl: 'Highlight above', obLine: 'Level 70', pr: 'Pr', rsiAvg_line: 'RSI average' })
  })
})
