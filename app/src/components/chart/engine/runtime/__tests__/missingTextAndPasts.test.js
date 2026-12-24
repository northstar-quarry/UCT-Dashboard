// app/src/components/chart/engine/runtime/__tests__/missingTextAndPasts.test.js
//
// ⭐⭐ ENGINE 135 — three readings of our own scripts on TradingView (NYSE:RDDT 1D, 692 bars from the listing), every plot of each
// pasted at the member's door beside the whole script it was written in and held to TradingView's number on every bar:
//   · `hist-check-41` (v5): lengths that change from bar to bar; a global's past inside a function is its value at that
//     function's call before; `timeframe.change`; a `switch` that matches nothing.
//   · `hist-check-48` (v5) and `-49` (v6): a missing text is the empty text; `timeframe.change` of 2, 3, 4, 6 and 12 months.
// What is not held is refused by name, and listed here.
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor } from './memberDoorRun.js'

const DIR = path.resolve(process.cwd(), '../tests/fixtures/vendor/harness')
/** days and weeks by the block count from no bar the chart shows, and "24M" turns every January */
const REFUSED = { 41: ['t6'], 48: ['p30', 'p31', 'p32', 'p33', 'p34', 'p43'], 49: ['p30', 'p31', 'p32', 'p33', 'p34', 'p43'] }

const read = (n) => {
  const cap = JSON.parse(fs.readFileSync(path.join(DIR, `hist-check-${n}-rddt-1d-2026-12-22.json`), 'utf8'))
  const src = cap.source.text.replace(/\r/g, '').split('\n')
  const cut = src.findIndex((l) => /^if barstate\.islast/.test(l))
  return { cap, src: cut < 0 ? src : src.slice(0, cut), bars: cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })),
    titles: cap.study.plots.map((p) => p.title) }
}
const alone = (src, title) => src.filter((l) => !/^plot\(/.test(l) || l.includes(`"${title}"`)).join('\n')

beforeAll(openDoor)

for (const [n, count] of [[41, 46], [48, 46], [49, 46]]) {
  describe(`hist-check-${n}`, () => {
    const { cap, src, bars, titles } = read(n)
    const rows = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    it('holds every plot it was captured with', () => {
      expect(titles).toHaveLength(count)
      expect(bars).toHaveLength(692)
    })
    it.each(titles.map((t, k) => [t, k]))('%s', (title, k) => {
      const r = paste(alone(src, title), { bars, tf: 'D' })
      if (REFUSED[n].includes(title)) {
        expect(r.ok).toBe(false)
        expect(r.reason).toMatch(/timeframe\.change/)
        return
      }
      expect(r.reason || '').toBe('')
      expect(r.errors).toEqual({})
      const at = cap.plotValues.fields.indexOf(`plot_${k}`)
      const off = []
      bars.forEach((b, i) => {
        const want = (rows.get(b.t) || [])[at] ?? NaN
        const got = r.plots[0][i]
        if (Number.isNaN(want) ? Number.isFinite(got) : !(Math.abs(got - want) <= 1e-6 * Math.max(1, Math.abs(want)))) off.push([i, got, want])
      })
      expect(off.slice(0, 3)).toEqual([])
    })
  })
}

describe('a global\'s past in a function called on some bars', () => {
  const { bars } = read(41)
  const run = (lines) => {
    const r = paste(['//@version=5', 'indicator("t")', ...lines].join('\n'), { bars, tf: 'D' })
    expect(r.reason || '').toBe('')
    expect(r.errors).toEqual({})
    return r.plots[0]
  }
  const on = (call) => ['float c = na', 'if close > open', `    c := ${call}`, 'plot(c)']
  // the parameter form is `hist-check-1`'s own rule, so every spelling of the global is held to it
  let want
  beforeAll(() => { want = run(['g = close * 2', 'f(x) => x[2]', ...on('f(g)')]) })
  it.each([
    ['read by name', ['g = close * 2', 'f() => g[2]', ...on('f()')]],
    ['the offset a parameter', ['g = close * 2', 'f(k) => g[k]', ...on('f(2)')]],
    ['the offset an input', ['n = input.int(2)', 'g = close * 2', 'f() => g[n]', ...on('f()')]],
    ['through another function', ['g = close * 2', 'h() => g[2]', 'f() => h() + 0', ...on('f()')]],
    ['an expression of it', ['g = close', 'f() => (g * 2)[2]', ...on('f()')]],
    ['in an arm', ['g = close * 2', 'f() => g[2]', 'plot(close > open ? f() : na)']],
    ['with drawings', ['g = close * 2', 'f() => g[2]', ...on('f()'), 'if barstate.islast', '    label.new(bar_index, close, "x")']],
  ])('%s', (_, lines) => { expect(run(lines)).toEqual(want) })
  it('and the chart\'s own series keep the bar before', () => {
    const got = run(['f() => close[1]', ...on('f()')])
    bars.forEach((b, i) => { if (i > 0 && b.c > b.o) expect(got[i]).toBe(bars[i - 1].c) })
  })
})
