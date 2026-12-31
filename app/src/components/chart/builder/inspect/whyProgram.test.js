// (2026-12-30) Why a program fired on a bar, or not (`whyProgram.js`, `whyInside.js`), run in the real sandbox.
import { describe, it, expect, beforeAll } from 'vitest'
import * as acorn from 'acorn'
import { loadSandbox, runScript } from '../../engine/jsLane/jsSandbox.js'
import { markProgram, sameRun, readNotes, whyLines, askable, ALERT_KEY } from './whyProgram.js'
import { askableIn, firedOn, recentFires, whyInside } from './whyInside.js'

const closes = [10, 11, 12, 11, 10, 9, 12, 14, 13, 15]
const BARS = closes.map((c, i) => ({ t: `2026-01-${String(5 + i).padStart(2, '0')}`, o: c, h: c + 1, l: c - 1, c, v: 1000 + i }))
let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = async (source) => {
  try {
    const r = runScript(Q, source, { bars: BARS, data: {}, inspect: true })
    return { ok: true, bars: BARS, columns: r.columns, alerts: r.alerts, logs: r.inspect.logs,
      outputs: Object.entries(r.meta.outputs).map(([key, o]) => ({ key, type: o.type, title: o.label || key })) }
  } catch (e) { return { ok: false, error: e, bars: BARS } }
}
const why = async (source, key, i) => {
  const look = await run(source)
  expect(look.ok, look.error && look.error.message).toBe(true)
  return whyInside(run, look, source, key, i)
}
const say = (w) => w.lines.map((l) => `${'  '.repeat(l.depth)}${l.held === null ? '?' : l.held ? '+' : '-'} ${l.text}`)

const program = (body, extra = '') => `indicator({
  name: 'T', pane: 'price',
  inputs: { len: { type: 'int', default: 3, label: 'Average length' }, lvl: { type: 'float', default: 11, label: 'Lowest close' } },
  outputs: { buy: { type: 'marker', label: 'Buy', color: '#26a69a' }${extra} },
  compute(bar) {
${body}
  },
})`
const BUY = program(`    const avg = bar.ta.sma('close', bar.input.len)
    if (avg === null) return { buy: false }
    const above = bar.close > avg
    const buy = above && bar.close > bar.input.lvl && !bar.trade.open
    return { buy }`)

describe('why a program fired', () => {
  it('WP1 every condition behind it is said with what it read, a setting by its own label', async () => {
    const w = await why(BUY, 'buy', 9)
    expect(w).toMatchObject({ ok: true, held: true, agrees: true })
    expect(say(w)).toEqual(['+ buy, all of these', '  + above', '    + close (15) is above avg (14)',
      '  + close (15) is above Lowest close (11)', '  + no trade is open'])
  })
  it('WP2 a bar it did not fire on says which condition was missing, and what was never looked at', async () => {
    const w = await why(BUY, 'buy', 5)
    expect(w).toMatchObject({ ok: true, held: false, agrees: true })
    expect(say(w)).toEqual(['- buy, all of these', '  - above', '    - close (9) is not above avg (10)',
      '  ? close above Lowest close', '  ? no trade is open'])
  })
  it('WP3 a bar the program left early on says what sent it away', async () => {
    const w = await why(BUY, 'buy', 1)
    expect(w).toMatchObject({ ok: true, held: false })
    expect(say(w)).toEqual(['? the program stopped here on this bar, because', '  + avg has no value yet'])
  })
  it('WP4 a value set along the way is explained by the ifs it stood behind, braces or none', async () => {
    const src = program(`    let mark = null   // drawn in its own colour
    if (bar.close > bar.open - 1) {
      if (bar.past('close', 1) < 12) mark = bar.low
    }
    return { buy: mark === null ? null : { value: true, color: '#ffffff' } }`).replace("color: '#26a69a' }", "color: '#26a69a', barColor: true }")
    const w = await why(src, 'buy', 6)
    expect(w).toMatchObject({ ok: true, held: true, agrees: true })
    expect(say(w).join('\n')).toContain('close on the bar before (9) is below 12')
    const not = await why(src, 'buy', 7)
    expect(not).toMatchObject({ held: false, agrees: true })
    expect(say(not).join('\n')).toContain('close on the bar before (12) is not below 12')
  })
  it('WP4b of two ifs with no braces, only the one that set the value is the reason', async () => {
    const src = program(`    let on = false
    if (bar.close > 11) on = true
    if (bar.close > 14) on = true
    return { buy: on }`)
    expect(say(await why(src, 'buy', 8))).toEqual(['+ on', '  + close (13) is above 11'])
    expect(say(await why(src, 'buy', 9))).toEqual(['+ on', '  + close (15) is above 14'])
  })
  it('WP4c a count kept from bar to bar is said by its name, and a group of one is that one', async () => {
    const src = "indicator({ name: 'Run', pane: 'price', outputs: { buy: { type: 'marker', label: 'Run' } }, compute(bar) { const s = bar.state; const long = (s.run || 0) >= 2; s.run = bar.close > 11 ? (s.run || 0) + 1 : 0; return { buy: long && bar.close > 11 } } })"
    const text = say(await why(src, 'buy', 9))
    expect(text[0]).toBe('+ all of these')
    expect(text).toContain('  + long')
    expect(text.join('|')).toMatch(/\+ run \(\d+\) is at or above 2/)
    expect(text.join(' ')).not.toMatch(/\|\||s\.run/)
  }, 30000)
  it('WP5 an alert the program sends is explained by what it is sent under', async () => {
    const src = program(`    if (bar.close > 14 && bar.volume > 1000) bar.alert('up')
    return { buy: false }`)
    const look = await run(src)
    expect((await askableIn(src, look)).map((a) => a.key)).toEqual(['buy', ALERT_KEY])
    expect(recentFires(look, ALERT_KEY, 5)).toEqual([9])
    const w = await whyInside(run, look, src, ALERT_KEY, 9)
    expect(w).toMatchObject({ held: true, agrees: true })
    expect(say(w)).toEqual(['+ all of these', '  + close (15) is above 14', '  + volume (1,009) is above 1000'])
    expect(await whyInside(run, look, src, ALERT_KEY, 8)).toMatchObject({ held: false, agrees: true })
  })
  it('WP6 the marked program is the same program: squeezed onto a line, chained, bracketed, destructured', async () => {
    const forms = [
      `indicator({name:'T',outputs:{buy:{type:'marker'}},compute(bar){const s=bar.state;if(!s.n)s.n=0;const n=s.n=(s.n||0)+1;return{buy:(n>3)&&((bar.close+1)>(bar.open-1))}}})`,
      `indicator({ name: 'T', outputs: { buy: { type: 'marker' } }, compute: ({ close, ta }) => {\n  const a = ta.sma('close', 2)\n  const up = close\n    > a // a > b\n  return { buy: a !== null && up }\n} })`,
      `indicator({ name: 'T', outputs: { buy: { type: 'marker' } }, compute: function (b) { let x = false; for (let i = 0; i < 2; i++) { if (i > 0) x = b.close > 11 } return { buy: x } } })`,
      program(`    const LEN = 3, x = bar.ta.sma('close', LEN)
    const seq = [1, 2].filter((v) => v > 1).length
    return { buy: x !== null && bar.ta.crossover('close', x) && seq === 1 }`),
    ]
    for (const src of forms) {
      const plain = await run(src)
      expect(plain.ok, plain.error && plain.error.message).toBe(true)
      for (const i of [0, 6, 9]) {
        const m = markProgram(src, i, acorn)
        const seen = await run(m.source)
        expect(seen.ok, seen.error && seen.error.message).toBe(true)
        expect(sameRun(plain.columns, seen.columns)).toBe(true)
        const w = whyLines(m.plan, readNotes(seen.logs[i]), 'buy')
        expect([firedOn(plain, 'buy', i), null]).toContain(w.held)
      }
    }
  })
  it('WP7 the author\'s own notes and lines are left as they were', async () => {
    const src = program(`    bar.log('mine', bar.close)
    return { buy: bar.close > 14 }`)
    const m = markProgram(src, 9, acorn)
    expect(m.source.split('\n').length).toBe(src.split('\n').length)
    const seen = await run(m.source)
    expect(seen.logs[9][0]).toBe('mine 15')
    expect(seen.logs[8]).toEqual(['mine 13'])
  })
})

describe('what it does not claim', () => {
  it('WP8 a marked run that draws anything else explains nothing', async () => {
    const look = await run(BUY)
    const other = { ...look, columns: { ...look.columns, buy: look.columns.buy.map((v, i) => (i === 2 ? 1 - v : v)) } }
    expect(await whyInside(run, look, BUY, 'buy', 9)).toMatchObject({ ok: true })            // CONTROL
    expect(await whyInside(run, other, BUY, 'buy', 9)).toEqual({ ok: false })
    expect(sameRun({ a: [1, NaN] }, { a: [1, NaN] })).toBe(true)
    expect(sameRun({ a: [1, 2] }, { a: [1, NaN] })).toBe(false)
    expect(sameRun({ a: [1] }, { b: [1] })).toBe(false)
  })
  it('WP9 where the conditions do not add up to the chart\'s answer, it says so', async () => {
    const src = program(`    const got = { yes: bar.close > 14 }
    let buy = false
    if (bar.close > 100) buy = true
    ;['yes'].forEach((k) => { if (got[k]) buy = true })
    return { buy }`)
    expect(await why(src, 'buy', 9)).toMatchObject({ ok: true, held: true, agrees: false })
    expect(await why(src, 'buy', 8)).toMatchObject({ ok: true, held: false, agrees: true })       // CONTROL
    // set in a loop, with no braces: followed like any other
    const loop = program(`    const got = { yes: bar.close > 14 }
    let buy = false
    for (const k of ['yes']) buy = buy || got[k]
    return { buy }`)
    expect(await why(loop, 'buy', 9)).toMatchObject({ held: true, agrees: true })
  })
  it('WP10 a program not written in place, or that does not parse, is not read; one that only draws values has nothing to ask', async () => {
    expect(markProgram('const f = (bar) => ({ a: 1 }); indicator({ name: "T", outputs: { a: { type: "line" } }, compute: f })', 3, acorn)).toBeNull()
    expect(markProgram('indicator({', 3, acorn)).toBeNull()
    expect(askable([{ key: 'a', type: 'line', title: 'A' }], { alerts: [] })).toEqual([])
  })
})
