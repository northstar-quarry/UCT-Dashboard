// ⭐ (2026-12-12) Pine's pivots for a JavaScript indicator (`bar.ta.pivothigh` / `pivotlow`) and the table-rows helper
// (`bar.rows`), from `jsLane/prelude.js::__parts`. The pivot rule is the engine's own (`ast/interpret.js::pivotCol`), checked
// here against a brute-force reading of it; `bar.rows` keeps only its newest call and draws once, after the last bar.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const run = (source, bars, inputs = {}) => { const r = runScript(Q, source, { bars, inputs }); if (r.error) throw new Error(JSON.stringify(r.error)); return r }
const bar = (t, c = 100, over = {}) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10, ...over })
const DAYS = Array.from({ length: 12 }, (_, i) => bar(`2026-06-${String(i + 1).padStart(2, '0')}`, 100 + i))
/** The texts and colours of the one table `rows` draws on the last bar. */
const table = (rows, opts = '') => {
  const r = run(`indicator({ outputs: { x: {} }, compute(bar) { if (bar.isLast) bar.rows('t', 'top_right', ${rows}${opts}); return { x: 1 } } })`, DAYS)
  const out = []
  for (const c of r.drawings[0].cells) (out[c.row] = out[c.row] || [])[c.col] = c.props
  return out
}
const texts = (rows) => table(rows).map((r) => r.map((c) => c.text))


// highs with a plateau (bars 6-7), a tie on the right (bars 14 and 16) and a hole
const HIGHS = [5, 6, 7, 6, 5, 6, 9, 9, 8, 7, 6, 7, 8, 7, 10, 9, 10, 8, 7, 6, 5, 6, 7, 8, 6]
const PB = HIGHS.map((h, i) => ({ t: `2026-03-${String(i + 1).padStart(2, '0')}`, o: h - 1, h, l: h - 2 - (i % 3), c: h - 1, v: 10 }))
/** The rule, read off `pivotCol`: on bar i the value of bar i - right, where it beats each bar after it and matches or beats
 *  each before it (a hole on the left skipped, on the right none), with `left` bars before it. */
const brute = (xs, left, right, up) => xs.map((_, i) => {
  const j = i - right
  if (j - left < 0) return null
  const v = xs[j]
  for (let k = j - left; k <= i; k++) {
    if (k === j) continue
    const w = xs[k]
    if (!(up ? v > w : v < w) && !(k < j && v === w)) return null
  }
  return v
})
const col = (r, k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))

describe('bar.ta.pivothigh / pivotlow', () => {
  it.each([[2, 2], [1, 3], [3, 1], [2, 0]])('left %i, right %i: the engine\'s rule on every bar', (l, r) => {
    const out = run(`indicator({ outputs: { h: {}, l: {} }, compute(bar) { return { h: bar.ta.pivothigh(${l}, ${r}), l: bar.ta.pivotlow(${l}, ${r}) } } })`, PB)
    expect(col(out, 'h')).toEqual(brute(PB.map((b) => b.h), l, r, true))
    expect(col(out, 'l')).toEqual(brute(PB.map((b) => b.l), l, r, false))
    expect(col(out, 'h').some((v) => v !== null)).toBe(true)
  })
  it('a plateau pivots once, on its last bar; a tie on the right is no pivot', () => {
    const h = col(run('indicator({ outputs: { h: {} }, compute(bar) { return { h: bar.ta.pivothigh(2, 2) } } })', PB), 'h')
    // pivots stand on bars 2, 7 and 16: bar 16's 10 ties bar 14's on its LEFT, which pivots; bar 14 is tied on its RIGHT, which does not
    expect(h.map((v, i) => (v === null ? null : i - 2)).filter((v) => v !== null)).toEqual([2, 7, 16])
    expect(h[8]).toBe(null)        // bar 6 (the plateau's first) is not a pivot
    expect(h[9]).toBe(9)           // bar 7 (its last) is
    expect(h[16]).toBe(null)       // bar 14 ties bar 16 on its right
  })
  it('a hole on the left is skipped, one on the right is no pivot (as the engine)', () => {
    const xs = PB.map((b, i) => (i === 5 || i === 18 ? null : b.h))
    const r = run("indicator({ outputs: { h: {} }, compute(bar) { bar.set('x', bar.index === 5 || bar.index === 18 ? null : bar.high); return { h: bar.ta.pivothigh(2, 2, 'x') } } })", PB)
    const want = xs.map((_, i) => {
      const j = i - 2
      if (j - 2 < 0 || xs[j] === null) return null
      for (let k = j - 2; k <= i; k++) {
        if (k === j) continue
        if (xs[k] === null) { if (k < j) continue; return null }
        if (!(xs[j] > xs[k] || (k < j && xs[j] === xs[k]))) return null
      }
      return xs[j]
    })
    expect(col(r, 'h')).toEqual(want)
    expect(want[9]).toBe(9)                      // bar 7 pivots over the hole at bar 5
  })
  it('one length is both sides; a named series works; a count that is not whole is said', () => {
    const r = run("indicator({ outputs: { a: {}, b: {} }, compute(bar) { return { a: bar.ta.pivothigh(2), b: bar.ta.pivothigh(2, 2, 'high') } } })", PB)
    expect(col(r, 'a')).toEqual(col(r, 'b'))
    expect(() => run('indicator({ outputs: { x: {} }, compute(bar) { return { x: bar.ta.pivotlow(1.5) } } })', PB)).toThrow(/whole numbers of bars/)
  })
})

describe('bar.rows', () => {
  it('formats each kind', () => {
    expect(texts(`[['P', 1234.5, 'price'], ['Penny', 0.1234, 'price'], ['Minus', -3.456, 'price'], ['Pct', 12.345, 'pct'], ['Up', 1.5, 'signedPct'], ['Down', -1.5, 'signedPct'],
      ['Flat', -0.001, 'signedPct'], ['Sh', 1234567, 'shares'], ['Big', 1234567, 'big'], ['Bn', 4560000000, 'big'], ['Edge', 999999, 'big'], ['Small', 950, 'big'], ['Words', 'Uptrend'], ['Yes', true], ['Equity', 32010.4, 'money'], ['Lost', -1250, 'money'], ['Fee', 4.2, 'money'], ['Title']]`))
      .toEqual([['P', '1,234.50'], ['Penny', '0.1234'], ['Minus', '-3.46'], ['Pct', '12.35%'], ['Up', '+1.50%'], ['Down', '-1.50%'],
        ['Flat', '0.00%'], ['Sh', '1,234,567'], ['Big', '1.23M'], ['Bn', '4.56B'], ['Edge', '1.00M'], ['Small', '950'], ['Words', 'Uptrend'], ['Yes', 'Yes'], ['Equity', '$32,010'], ['Lost', '-$1,250'], ['Fee', '$4.20'], ['Title']])
  })
  it('a value there is none of is n/a, never 0', () => {
    expect(texts('[["A", null, "price"], ["B", undefined, "big"], ["C", bar.pct(1, 0), "pct"], ["D", bar.pct(null, 5), "signedPct"], ["E", null]]').map((r) => r[1])).toEqual(Array(5).fill('n/a'))
  })
  it('colours a signed percent by its sign, and leaves every other cell to the chart\'s own look', () => {
    const t = table('[["Up", 1, "signedPct"], ["Down", -1, "signedPct"], ["Flat", 0, "signedPct"], ["None", null, "signedPct"], ["P", 1, "price"]]')
    expect(t.map((r) => r[1].text_color)).toEqual(['#26A69A', '#EF5350', undefined, undefined, undefined])
    expect(t.flat().every((c) => c.bgcolor === undefined && c.text_size === undefined)).toBe(true)
    expect(t.every((r) => r[0].text_color === undefined)).toBe(true)
  })
  it('the script may still choose', () => {
    const t = table('[["Up", 1, "signedPct", { bg: "#112233" }], ["P", 1, "price", { color: "#FFFFFF" }]]', ', { up: "#00FF00", label: "#999999", size: "small" }')
    expect(t[0].map((c) => [c.text_color, c.bgcolor, c.text_size])).toEqual([['#999999', '#112233', 'small'], ['#00FF00', '#112233', 'small']])
    expect(t[1][1].text_color).toBe('#FFFFFF')
  })
  it('⛔ a format it does not know, or a word where a number goes, is said', () => {
    expect(() => table('[["A", 1, "dollars"]]')).toThrow(/one of price, pct, signedPct, shares, big, money/)
    expect(() => table('[["A", "1.2%", "pct"]]')).toThrow(/formats a number/)
  })
})


describe('bar.rows on every bar', () => {
  const every = (n, extra = '') => run(`indicator({ outputs: { x: {} }, compute(bar) { ${extra}bar.rows('t', 'top_right', [['Close', bar.close, 'price'], ['Bar', bar.index]]); return { x: 1 } } })`,
    Array.from({ length: n }, (_, i) => bar(1700000000 + i * 300, 100 + i)))
  it('draws one table, from the newest call', () => {
    const r = every(50)
    expect(r.drawings.filter((d) => d.kind === 'table' || d.cells)).toHaveLength(1)
    expect(r.drawings[0].cells.map((c) => c.props.text)).toEqual(['Close', '149.00', 'Bar', '49'])
  })
  it('is cheap: 5,000 bars well inside the server\'s 2 seconds', () => {
    const t = performance.now()
    every(5000)
    expect(performance.now() - t).toBeLessThan(1500)
  })
  it('a removed table is not drawn; a wrong format is still said, once', () => {
    const r = run("indicator({ outputs: { x: {} }, compute(bar) { bar.rows('t', 'top_right', [['A', 1]]); if (bar.isLast) bar.remove('t'); return { x: 1 } } })", DAYS)
    expect(r.drawings).toHaveLength(0)
    expect(() => run("indicator({ outputs: { x: {} }, compute(bar) { bar.rows('t', 'top_right', [['A', 1, 'dollars']]); return { x: 1 } } })", DAYS)).toThrow(/one of price, pct/)
  })
})

// ⭐ (2026-12-13, live check LC11) "{ label: 'Metric', value: 'Value' }" is the two columns' titles, never a refusal: the
// owner's ATR table was refused twice ("cell [0][0].color: 'Metric' is not a colour") and nothing was built
describe('bar.rows: a title row', () => {
  it('⭐ words in label / value are a title row above the rows; colours stay colours', () => {
    const t = table("[['ATR', 2.5, 'price'], ['Used', 40, 'pct']]", ", { label: 'Metric', value: 'Value' }")
    expect(t.map((r) => r.map((c) => c.text))).toEqual([['Metric', 'Value'], ['ATR', '2.50'], ['Used', '40.00%']])
    expect(t[1][0].text_color).toBe(undefined)
    const inked = table("[['ATR', 2.5, 'price']]", ", { label: '#FF0000' }")
    expect(inked.map((r) => r.map((c) => c.text))).toEqual([['ATR', '2.50']])
    expect(inked[0][0].text_color).toBe('#FF0000')
  })
  it('header: [left, right] is a title row too', () => {
    expect(texts("[['ATR', 2.5, 'price']]").length).toBe(1)
    const t = table("[['ATR', 2.5, 'price']]", ", { header: ['Metric', 'Value'] }")
    expect(t.map((r) => r.map((c) => c.text))).toEqual([['Metric', 'Value'], ['ATR', '2.50']])
  })
})
